// Session coordination for the vibe commands. Who is working on what, the owner's inbox, the log
// and the finished tasks not landed yet live in SESSIONS.md on the coordination branch
// (src/coord-branch.mjs): written there by compare-and-swap, never in the working tree, and
// pushed at every event so another machine sees work that has not been pushed yet. A project that
// still keeps the old STATE sections is read with them merged in; writes go to the branch only.
// Every function takes the session context vibe.mjs builds (vibeSession).
import { readFile, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git } from './workspace.mjs'
import { readInOrder } from './read-in-order.mjs'
import { readRuntime } from './work-runtime.mjs'
import { readJSON, atomicJSON } from './loop-control.mjs'
import { openCoord } from './coord-branch.mjs'
import { readSessions, readActive, applyEvent, claimTask, sweepStale, refreshDue, mergeLegacy, legacySections, isStale, isoMinute, ClaimError, RESERVED_TAGS, STALE_MINUTES } from './coord-doc.mjs'
import { delegatedCheckout } from './work-policy.mjs'
import { activeRows, taskRow } from './state-doc.mjs'
import { headerReader } from './document-headers.mjs'
import { declaredFiles, declaredTouches } from './task-choice.mjs'
import { laneValue } from './task-graph.mjs'
import { taskHolds } from './task-holds.mjs'
import { quoteLine, quoteFields, sections, tableRows, TASK_ID } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'
import { openIntegration, participantSummary } from './integration-gate.mjs'
import { sessionWorkspacePolicy } from './session-workspace.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
export const hostName = () => os.hostname().replace(/\.local$/, '').replace(/[|\s]/g, '-') || 'host'
const RECORD = 'coord.json'
const compact = (result) => ({ pushed: result.pushed, ...(result.reason ? { reason: result.reason } : {}), ...(result.backoff ? { backoff: result.backoff } : {}), ...(result.error ? { error: result.error } : {}) })
// How many sessions' registrations (host·mode) the clone remembers.
const REGISTRATIONS = 50
// A new session row with no mode given and none remembered is a person's session.
const DEFAULT_MODE = 'pair'

async function registerIntegration(context, options, injected) {
  if (context.yammy) return { registered: false, reason: 'yammy-isolated' }
  const policy = await sessionWorkspacePolicy({ targetRoot: context.root, workspace: context.workspace })
  if (!policy.allowed) return { registered: false, reason: policy.reason }
  const store = await openIntegration(context, injected.integration)
  return store.register({ tag: options.tag, ...(options.host ? { host: options.host } : {}) })
}

async function endIntegration(context, tag, injected) {
  if (context.yammy) return { closed: false, reason: 'yammy-isolated' }
  const policy = await sessionWorkspacePolicy({ targetRoot: context.root, workspace: context.workspace })
  if (!policy.allowed) return { closed: false, reason: policy.reason }
  return (await openIntegration(context, injected.integration)).end({ tag, reason: 'session-ended' })
}

// Tags no session may take: `work` names the unlanded rows a work group leaves.
export function assertSessionTag(tag) {
  if (RESERVED_TAGS.includes(tag)) fail(`세션 tag ${tag}는 예약어입니다(작업 묶음이 통합한 태스크의 unlanded 행 tag). 다른 tag를 쓰세요.`, [tag])
}

// The coordination store of this clone. SETTINGS lives in the tree, so two branches can name two
// coordination branches: the name this clone first wrote under is kept in the shared runtime, and
// while that branch still serves (it exists here and is a coordination branch) a checkout that
// says otherwise stops instead of splitting the sessions over two branches.
export async function coordFor(context, injected = {}) {
  // `tag task` of a start that is never refused: the merge judges every other one the remote has not seen.
  const keep = new Set()
  const judge = (sides) => giveUpLate(context, { ...sides, keep })
  const { coord: branch, coordPush: push } = context.branches
  // A name the settings give to code is refused before any branch exists; a branch that already
  // holds code under this name is refused by the store itself.
  const code = [context.branches.land, context.branches.integration, context.branches.deploy, context.branches.plan].filter(Boolean)
  if (code.includes(branch)) fail(`조정 브랜치 이름 ${branch}은(는) land·deploy·plan 브랜치와 같습니다 (integration 포함). spec/SETTINGS.md coord를 다른 이름으로 고치세요(/gusta config).`, code)
  const file = context.yammy ? path.join(context.runtime, 'yammy', branch, RECORD) : path.join(context.runtime, RECORD)
  const record = (await readJSON(file)) ?? {}
  const open = (name) => openCoord({ cwd: context.root, branch: name, push, remote: context.remote, record: file }, { judge, ...injected.coord })
  if (record.branch && record.branch !== branch) {
    const serving = await (await open(record.branch)).read().then((state) => state.commit !== null, () => false)
    if (serving) fail(`이 clone의 조정 브랜치는 ${record.branch}인데 이 checkout의 spec/SETTINGS.md coord는 ${branch}입니다. 어느 쪽인지 추측하지 않습니다 — SETTINGS coord를 ${record.branch}로 맞추세요(이름을 바꾸려면 모든 브랜치의 SETTINGS를 고친 뒤 ${record.branch} 브랜치를 지웁니다).`, [file])
  }
  return { store: await open(branch), branch, push, file, keep }
}

// Keep the branch name (from the first write on), the last publish result and the sessions this
// clone registered (session: { tag, row } remembers its host and mode, { tag, forget } drops them).
async function remember(coord, { publish, session } = {}) {
  const current = (await readJSON(coord.file)) ?? {}
  const sessions = { ...current.sessions }
  const known = session && sessions[session.tag]
  if (session?.row && (known?.host !== session.row.host || known?.mode !== session.row.mode)) sessions[session.tag] = { host: session.row.host, mode: session.row.mode, at: isoMinute() }
  else if (session?.forget) delete sessions[session.tag]
  const kept = Object.entries(sessions).sort(([, x], [, y]) => `${y.at}`.localeCompare(`${x.at}`)).slice(0, REGISTRATIONS)
  const next = { schemaVersion: 1, ...current, branch: coord.branch, since: current.since ?? isoMinute(), ...(publish ? { publish } : {}), sessions: Object.fromEntries(kept) }
  if (!kept.length) delete next.sessions
  if (JSON.stringify(next) !== JSON.stringify({ schemaVersion: 1, ...current })) await atomicJSON(coord.file, next)
}
// The host and mode this clone last registered `tag` with, or null.
const registration = async (coord, tag) => ((await readJSON(coord.file)) ?? {}).sessions?.[tag] ?? null

// A hold the remote had first, as its session is told: `file` when it was given up for one.
const lostEntry = ({ task, owner, reason, file }) => ({ task, owner, reason, ...(file ? { file } : {}) })

// One coordination event: applied to SESSIONS.md by compare-and-swap, the rows of sessions long
// gone swept with it, then published. mutate(text, { now }) → { text, changed?, released?, ... };
// an event that changed nothing (a heartbeat that only moved `at`) leaves no commit.
// Only a writer that knows its own tag sweeps: a write without one (an inbox line, the landed
// record of vibe push) could take its own session's row. The sessions whose hold this write
// released stay too, so the row naming who had the task outlives the write.
// publish: 'changed' pushes what this event committed; 'always' also when it committed nothing
// (a claim must learn what the remote holds); false leaves it for the next event. Publishing
// never throws: `unpublished` says the remote still lacks what this clone holds.
// flush: an event its writer may stop at — true for a session end, a handoff or a line left for the
// person, 'unregistered' for a line whose writer has no session row (no later event of its own would
// carry it). It publishes whatever this clone still holds unpublished (an earlier log line, a write
// made during the remote backoff) and does not wait the backoff out: the remote is tried once.
export async function coordWrite(context, mutate, { tag = null, message, publish = 'changed', flush = false, injected = {}, coord: opened } = {}) {
  const coord = opened ?? await coordFor(context, injected)
  const written = await coord.store.update(async (text, at) => {
    const value = await mutate(text, at)
    if (value.changed === false || value.text === text || !tag) return { ...value, text: value.changed === false ? text : value.text }
    const swept = sweepStale(value.text, { now: at.now, keep: [tag, ...(value.released ?? [])] })
    return { ...value, text: swept.text, swept: swept.removed }
  }, { message })
  const row = tag ? rowOf(written.text, tag) : null
  const last = flush === true || (flush === 'unregistered' && !row)
  const due = publish === 'always' || (publish === 'changed' && written.changed) || (last && (written.changed || await coord.store.unpublished()))
  const pushed = due ? await coord.store.publish({ force: last }) : null
  await remember(coord, { ...(pushed ? { publish: { at: isoMinute(), ...compact(pushed) } } : {}), ...(row ? { session: { tag, row } } : {}) })
  const lost = tag ? (pushed?.lost ?? []).filter((entry) => entry.tag === tag).map(lostEntry) : []
  const unpublished = await coord.store.unpublished()
  return { value: written.value, changed: written.changed, store: coord.store,
    coordination: { branch: coord.branch, changed: written.changed, push: pushed ? compact(pushed) : { pushed: false, reason: written.changed ? 'deferred' : 'unchanged' },
      lost, unpublished, ...(written.value.swept?.length ? { swept: written.value.swept } : {}),
      // The remote did not take it and no event of this writer may follow: what brings it there.
      ...(last && unpublished ? { next: `The coordination branch is on this device only (${pushed?.reason ?? 'unpublished'}). Once the remote answers: vibe beat --tag ${tag ?? '<tag>'} --end publishes it.` } : {}) } }
}

// Work-group workers and reviewers do not write coordination: their progress is the runtime's,
// and what the owner must see goes through the coordinator.
export async function assertCoordinator(context, command) {
  if (delegatedCheckout(await readRuntime(context.runtime), context.root)) {
    fail(`작업 묶음의 워커·리뷰어 checkout에서는 vibe ${command}를 쓰지 않습니다. 진행은 work update로 남기고, 결정·주차는 조정자가 기록합니다.`, [context.root])
  }
}
export const isDelegated = async (context) => delegatedCheckout(await readRuntime(context.runtime), context.root)

// Where the session works: its branch and the commit it stands on (`-` before the first commit).
async function place(context) {
  return { branch: context.branch ?? '-', commit: (await git(context.root, ['rev-parse', '--verify', '--quiet', '--short=12', 'HEAD^{commit}'], [1, 128]))?.trim() || '-' }
}
const rowOf = (text, tag) => readSessions(text).active.find((row) => row.tag === tag) ?? null
// A new row's host and mode: what the call says, else the row this tag has in STATE's old active
// table (a project that has not moved it yet), else what this clone registered it with before
// (`known`: its row was swept while it sat idle, and it comes back as what it was).
function identity(context, text, options, known = null) {
  const row = rowOf(text, options.tag) ?? activeRows(context.state ?? '').find((entry) => entry.tag === options.tag)
  return { host: options.host ?? row?.host ?? known?.host ?? hostName(), mode: options.mode ?? row?.mode ?? known?.mode }
}
const commitTime = async (root, ref) => (await git(root, ['log', '-1', '--format=%cI', ref, '--'], [128]))?.trim() || null
// The newest snapshot a session left on wip/<tag>, here or on the remote as last fetched.
export async function wipTime(context, tag) {
  const times = await Promise.all([`refs/heads/wip/${tag}`, ...(context.remote ? [`refs/remotes/${context.remote}/wip/${tag}`] : [])].map((ref) => commitTime(context.root, ref)))
  return times.filter(Boolean).map((value) => new Date(Date.parse(value)).toISOString()).sort().at(-1) ?? null
}

// A beat or a repeated claim that moved nothing but `at`: left uncommitted while the row is
// fresh, committed once it is old enough to be a sign of life (coord-doc REFRESH_MINUTES).
const heartbeat = (result, text, tag, now) => result.changed ? result : { ...result, changed: refreshDue(text, tag, now) }

// The quote line of each task file in a folder, by ID. A file is read no further than that line.
export async function taskQuotes(dir) {
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.md') && /^T\d+\./.test(name))
  const header = await headerReader(dir, names)
  return new Map(await readInOrder(names, async (name) => {
    const id = name.split('.')[0]
    try { return [id, quoteLine(await header(name) ?? '') ?? ''] }
    catch { return [id, ''] }
  }))
}
// Read active task quote fields once. Archived history stays filename-only; an active file without
// a STATE row remains visible as a repair issue instead of silently becoming settled work.
export const taskFields = async (root) => new Map([...await taskQuotes(path.join(root, 'spec/tasks'))].map(([id, quote]) => [id, quoteFields(quote)]))
const archivedIds = (names) => new Set(names.map((name) => path.basename(name)).filter((name) => /^T\d{3,}\./.test(name)).map((name) => name.split('.')[0]))
export const doneTasks = async (root) => archivedIds(await readdir(path.join(root, 'spec/tasks/done')).catch(() => []))
// The tasks these refs have archived. A ref that is not there has none.
export async function landedTasks(root, refs) {
  const lists = await Promise.all([...new Set(refs.filter(Boolean))].map((ref) => git(root, ['ls-tree', '--name-only', '-z', `${ref}:spec/tasks/done`], [128])))
  return archivedIds(lists.flatMap((names) => names?.split('\0') ?? []))
}

const openRows = (context) => tableRows(sections(context.state ?? '').get('tasks')).map(([id, , , dep, st]) => ({ id, st, dep: (dep ?? '').split(/[\s,]+/).filter((entry) => TASK_ID.test(entry)) }))
const isOwn = (st, tag) => Boolean(tag && st?.startsWith('doing@') && st.split('.')[1] === tag)

// The tasks of this checkout that `tag` must not start now, by ARCH-53 → { id, tag, reason } with the holder, and
// `lane` for a reservation by lane or `file` for the first file it waits for (`with`: the task that holds it).
// What the record says the session has at work, or finished itself, waits for no file; a `doing` st of this checkout
// alone does not, since a claim given up leaves it behind. starting: a task asked for by name, or a list of them, whose
// own prerequisites and st are not judged here. A declaration that cannot be read counts as none.
export async function heldTasks(context, { tag = null, doc, sessions = doc.active, landed = [], parked = [], now, live, starting = null, fields, done }) {
  if (!sessions.some((row) => row.tag !== tag && row.doing !== '-') && !doc.reserved.some((row) => row.tag !== tag) && !doc.unlanded.length && ![...landed].length) return []
  fields ??= await taskFields(context.root)
  done ??= await doneTasks(context.root)
  const rows = openRows(context), listed = new Set(rows.map(({ id }) => id))
  const tasks = rows.map((row) => ({ ...row, ...([starting].flat().includes(row.id) ? { st: 'todo', dep: [] } : {}), lane: fields.get(row.id)?.get('lane'), files: declaredFiles(fields.get(row.id)?.get('touches')) }))
  // A task another session holds and this checkout does not list still holds its files.
  const elsewhere = [...new Set([...sessions.map((row) => row.doing), ...doc.reserved.flatMap((row) => [...row.tasks, ...row.working ?? []])])].filter((id) => TASK_ID.test(id) && !listed.has(id) && !done.has(id))
  tasks.push(...await readInOrder(elsewhere, async (id) => ({ id, dep: [], files: await declaredTouches(context, id).catch(() => null) }), 4))
  const mine = new Set([...sessions.filter((row) => row.tag === tag).map((row) => row.doing), ...doc.unlanded.filter((row) => row.tag === tag).map(({ id }) => id)])
  return taskHolds({ tag, sessions, reservations: doc.reserved, unlanded: doc.unlanded, tasks, done, landed, parked, now, ...(live ? { live } : {}) }).flatMap((hold) => {
    if (!listed.has(hold.id)) return []
    if (hold.state === 'files') return mine.has(hold.id) ? [] : [{ id: hold.id, tag: hold.files[0].tag, reason: 'files', file: hold.files[0].file, with: hold.files[0].task }]
    if (hold.state !== 'held') return []
    const lane = hold.how === 'reserved' && laneValue(fields.get(hold.id)?.get('lane'))
    return [{ id: hold.id, tag: hold.tag, reason: hold.how, ...(lane && doc.reserved.some((row) => row.tag === hold.tag && row.lanes.includes(lane)) ? { lane } : {}) }]
  })
}

// Alive as a start judges it: by the row's `at`, or by a snapshot the session left since. Read before the write, for
// the sessions of `text` that hold something and the `legacy` STATE rows. → (now) → (row) → alive
async function lifeSigns(context, text, { tag, legacy = [] }) {
  const doc = readSessions(text)
  const holders = [...doc.active.filter((row) => row.tag !== tag && (row.doing !== '-' || doc.reserved.some((entry) => entry.tag === row.tag))), ...legacy]
  const snapshots = new Map(await readInOrder(holders, async (row) => [row.tag, await wipTime(context, row.tag)], 4))
  return (now) => (row) => !isStale(row, now) || (snapshots.get(row.tag) ? !isStale({ at: snapshots.get(row.tag) }, now) : false)
}

// The lanes a task inherits a reservation from are in the task files, which the merge of the record does not read.
// So what `remote` reserved by lane is judged here: a reservation or start of another session that it has not seen
// loses the tasks of those lanes, and a late reservation the lane name too. → { text, lost }
async function giveUpLanes(context, { theirs, remote, text, now, keep }) {
  const byLane = remote.reserved.filter((row) => row.lanes.length).sort((a, b) => a.at < b.at ? -1 : 1)
  if (!byLane.length) return { text, lost: [] }
  const fields = await taskFields(context.root), ours = readSessions(text), lost = []
  const holders = async (tag) => {
    const live = (await lifeSigns(context, theirs, { tag }))(now)
    return byLane.filter((row) => row.tag !== tag && remote.active.some((other) => other.tag === row.tag && live(other)))
  }
  for (const tag of new Set([...ours.reserved, ...ours.active].map((row) => row.tag))) {
    const held = await holders(tag)
    if (!held.length) continue
    const seen = remote.reserved.find((row) => row.tag === tag)
    const inherited = (task) => {
      const lane = !seen?.tasks.includes(task) && laneValue(fields.get(task)?.get('lane'))
      return lane ? held.find((row) => row.lanes.includes(lane)) : undefined
    }
    const lose = (task, owner) => { if (!lost.some((entry) => entry.tag === tag && entry.task === task)) lost.push({ task, owner: owner.tag, tag, reason: 'reserved' }) }
    const reserved = ours.reserved.find((row) => row.tag === tag)
    if (reserved) {
      const tasks = reserved.tasks.filter((task) => { const owner = inherited(task); if (owner) lose(task, owner); return !owner })
      const lanes = reserved.lanes.filter((lane) => seen?.lanes.includes(lane) || !held.some((row) => row.lanes.includes(lane)))
      if (tasks.length < reserved.tasks.length || lanes.length < reserved.lanes.length) text = applyEvent(text, { type: 'reserved-keep', tag, lanes, tasks }).text
    }
    const row = ours.active.find((entry) => entry.tag === tag)
    if (!row || !late(remote, ours, row, keep)) continue
    const owner = inherited(row.doing)
    if (!owner) continue
    lose(row.doing, owner)
    text = applyEvent(text, { type: 'release', tag, task: row.doing }).text
  }
  return { text, lost }
}

// A start the remote has not seen. A repair is never given up, nor a finished task taken up again.
const late = (remote, ours, row, keep) => TASK_ID.test(row.doing) && !keep.has(`${row.tag} ${row.doing}`)
  && !remote.active.some((other) => other.tag === row.tag && other.doing === row.doing)
  && !ours.unlanded.some((entry) => entry.tag === row.tag && entry.id === row.doing)

// Two devices can each pass the check before either sees the other's start or reservation, or act while the remote is
// out of reach. What the remote has was there first (ARCH-53): as it is merged in, what it has not seen is judged once
// more against it, and given up when another session holds its lane or its files.
async function giveUpLate(context, { theirs, merged, now, keep }) {
  const remote = readSessions(theirs)
  let { text, lost } = await giveUpLanes(context, { theirs, remote, text: merged, now, keep })
  const ours = readSessions(text)
  for (const row of ours.active.filter((entry) => late(remote, ours, entry, keep))) {
    const sessions = [...remote.active.filter((other) => other.tag !== row.tag), { ...row, doing: '-' }]
    const doc = { unlanded: remote.unlanded, reserved: [...remote.reserved.filter((entry) => entry.tag !== row.tag), ...ours.reserved.filter((entry) => entry.tag === row.tag)] }
    const live = (await lifeSigns(context, theirs, { tag: row.tag }))(now)
    const first = (await heldTasks(context, { tag: row.tag, doc, sessions, now, live, starting: row.doing }))
      .find((entry) => entry.id === row.doing && entry.reason === 'files')
    if (!first) continue
    text = applyEvent(text, { type: 'release', tag: row.tag, task: row.doing }).text
    lost.push({ task: row.doing, owner: first.tag, tag: row.tag, reason: 'files', file: first.file })
  }
  return { text, lost }
}

// What claimTask and `reserve` cannot tell from the record alone: a task reserved with its lane, and for a start the
// files of another session and a task the land branch has archived. Refused with a ClaimError; the claims and the
// unlanded tasks are theirs to refuse.
async function assertFree(context, text, { tag, tasks, starting = null, now, live }) {
  const { target, branch, remote, branches } = context, land = target ?? branch
  const landed = await landedTasks(context.root, [remote && land && `refs/remotes/${remote}/${land}`, branches.land && `refs/heads/${branches.land}`]).catch(() => new Set())
  const held = await heldTasks(context, { tag, doc: readSessions(text), landed, now, live, starting })
  for (const { id, tag: owner, reason, lane, file, with: other } of held.filter((entry) => tasks.includes(entry.id))) {
    if (reason === 'landed' && id === starting) throw new ClaimError(`${id}는 land 브랜치에 이미 반영됐습니다. 먼저 가져오세요(vibe sync).`, { task: id, owner: null, reason })
    if (reason === 'reserved') throw new ClaimError(`${id}는 ${owner} 세션이 예약했습니다${lane ? `(lane ${lane})` : ''}.`, { task: id, owner, reason, lane })
    if (reason === 'files' && id === starting) throw new ClaimError(`${id}가 선언한 파일 ${file}을 ${owner} 세션의 ${other}가 쥐고 있습니다.`, { task: id, owner, reason, file })
  }
}

// The lanes and tasks a session asks for as open tasks of this checkout: todo, or already its own. A lane without one
// and a task that is not open are refused by name.
async function openWork(context, { tag, lanes, tasks }) {
  const fields = await taskFields(context.root)
  const open = openRows(context).filter(({ st }) => st === 'todo' || isOwn(st, tag)).map(({ id }) => ({ id, lane: laneValue(fields.get(id)?.get('lane')) }))
  const empty = lanes.filter((lane) => !open.some((task) => task.lane === lane)), closed = tasks.filter((id) => !open.some((task) => task.id === id))
  if (empty.length || closed.length) fail(`이 checkout에서 예약할 수 없습니다 — ${[empty.length && `열린 태스크가 없는 lane: ${empty.join(' ')}`, closed.length && `열려 있지 않은 태스크: ${closed.join(' ')}`].filter(Boolean).join(', ')}`, [...empty, ...closed])
  return [...new Set([...open.filter((task) => lanes.includes(task.lane)).map(({ id }) => id), ...tasks])]
}

function lostClaim(coordination, task) {
  const lost = coordination.lost.find((entry) => entry.task === task)
  if (!lost) return
  const what = lost.file ? `${task}가 선언한 파일 ${lost.file}을` : `${task}는`
  throw new ClaimError(`${what} ${lost.owner} 세션이 원격에 먼저 올렸습니다. 이 세션의 선점은 풀렸습니다.`, { ...lost, lost: true })
}

// vibe beat: this session's row — created, moved or (end) removed. `--doing T###` takes the task
// like a claim; a beat that only moves `at` is not committed until the row needs refreshing.
export async function beatSession(context, options, injected = {}) {
  const { tag } = options
  assertSessionTag(tag)
  const coord = await coordFor(context, injected)
  if (options.end) {
    const ended = await coordWrite(context, (text, { now }) => applyEvent(text, { type: 'release', tag, now }), { tag, message: `gusta ${tag}: session end`, flush: true, injected, coord })
    await remember(coord, { session: { tag, forget: true } })
    // The shared participant ends with the session, or it would hold every later gate as working.
    const integration = participantSummary(await endIntegration(context, tag, injected).catch((error) => ({ ok: false, reason: 'integration-error', error: error.message })))
    return { schemaVersion: 1, tag, removed: ended.changed, coordination: ended.coordination, integration }
  }
  const task = TASK_ID.test(options.doing ?? '') ? options.doing : null
  const known = await registration(coord, tag)
  const before = (await coord.store.read()).text
  const who = identity(context, before, options, known)
  const lives = task ? await lifeSigns(context, before, { tag }) : null
  const integration = await registerIntegration(context, { ...options, host: who.host }, injected)
  const where = { ...await place(context), ...(integration.participant ? { session: integration.participant } : {}) }
  const written = await coordWrite(context, async (text, { now }) => {
    const who = identity(context, text, options, known)
    if (!rowOf(text, tag) && !who.mode) fail('새 세션 행에는 --mode가 필요합니다.')
    const live = lives?.(now)
    const starting = task && rowOf(text, tag)?.doing !== task
    if (starting) await assertFree(context, text, { tag, tasks: [task], starting: task, now, live })
    return heartbeat(task ? claimTask(text, { tag, task, now, live, ...who, ...where })
      : applyEvent(text, { type: 'beat', tag, now, ...who, doing: options.doing, ...where }), text, tag, now)
  }, { tag, message: `gusta ${tag}: ${task ? `claim ${task}` : 'beat'}`, injected, coord })
  if (task) lostClaim(written.coordination, task)
  return { schemaVersion: 1, row: rowOf((await written.store.read()).text, tag), changed: written.changed, coordination: written.coordination,
    integration: participantSummary(integration) }
}

// The task's own st — this checkout's row and file, and the land branch's row as last fetched: a
// doing tag that is not ours means another session owns it there, whatever SESSIONS says.
async function foreignOwner(context, task, tag, landState) {
  const names = (await readdir(path.join(context.root, 'spec/tasks')).catch(() => [])).filter((name) => name.startsWith(`${task}.`) && name.endsWith('.md'))
  const files = await Promise.all(names.map((name) => readFile(path.join(context.root, 'spec/tasks', name), 'utf8')))
  const statuses = [taskRow(context.state ?? '', task)?.st, taskRow(landState ?? '', task)?.st, ...files.map((text) => quoteFields(quoteLine(text) ?? '').get('st'))]
  return statuses.find((st) => st?.startsWith('doing@') && st.split('.')[1] !== tag) ?? null
}

// vibe claim: take a task for this session — one compare-and-swap on the coordination branch, so
// of two worktrees exactly one wins, with no push and no clean tree needed. The task's
// `doing@date.tag` st stays the working tree's (vibe task start writes it; the caller commits).
// check: also refuse what the task's own st says (off for a caller that checked it).
// A session without a row — never registered, or swept while it sat idle — is registered first
// (its remembered host and mode, else this host and `pair`): a claim is never skipped, or two
// worktrees could both start the task.
// lanes, tasks: reserve them all, or nothing (ARCH-53); the tasks the remote had first come back in
// `lost` and the rest stays reserved. release: the reservation ends and the session goes on.
export async function claimSession(context, options, { landState = null, check = true, injected = {} } = {}) {
  const { tag, task, lanes = [], tasks = [] } = options
  assertSessionTag(tag)
  if (options.release) {
    // The release applies to what the remote holds now: the reservation may have been made on another device.
    const coord = await coordFor(context, injected)
    const synced = await coord.store.sync({ force: true })
    const freed = await coordWrite(context, (text, { now }) => applyEvent(text, { type: 'unreserve', tag, now }), { tag, message: `gusta ${tag}: release reservation`, publish: 'always', injected, coord })
    freed.coordination.lost.unshift(...synced.lost.filter((entry) => entry.tag === tag).map(lostEntry))
    return claimResult(freed, (await freed.store.read()).text, tag)
  }
  const wanted = lanes.length || tasks.length ? await openWork(context, { tag, lanes, tasks }) : []
  if (task && check) {
    const row = taskRow(context.state ?? '', task)
    if (!options.repairTask) {
      if (!row) fail('이 checkout의 STATE tasks 표에 선점할 태스크가 없습니다. 기획 기준을 먼저 가져오세요(vibe plan-sync).', [task])
      if (row.st !== 'todo' && !row.st?.endsWith(`.${tag}`)) fail('다른 세션이 선점했거나 실행할 수 없는 태스크입니다.', [task, row.st])
    }
    const owner = await foreignOwner(context, task, tag, landState)
    if (owner) throw new ClaimError('다른 세션이 선점했거나 소유자를 확인해야 하는 태스크입니다.', { task, owner: owner.split('.')[1] ?? owner, reason: 'claimed' })
  }
  const coord = await coordFor(context, injected)
  const before = (await coord.store.read()).text
  const known = await registration(coord, tag)
  const taking = task ? [task] : wanted
  const legacy = taking.length ? mergeLegacy(readSessions(''), context.state, { activeFrom: [landState] }).active.filter((row) => row.tag !== tag && taking.includes(row.doing)) : []
  const lives = taking.length ? await lifeSigns(context, before, { tag, legacy }) : null
  const who = identity(context, before, options, known)
  const integration = await registerIntegration(context, { ...options, host: who.host }, injected)
  const where = { ...await place(context), ...(integration.participant ? { session: integration.participant } : {}) }
  const written = await coordWrite(context, async (text, { now }) => {
    const who = identity(context, text, options, known)
    who.mode ??= DEFAULT_MODE
    if (!taking.length) return heartbeat(applyEvent(text, { type: 'beat', tag, now, ...who, ...where }), text, tag, now)
    const live = lives(now)
    // A project that has not moved its active table yet: a live row there holds the task too.
    const old = legacy.find((row) => !rowOf(text, row.tag) && live(row))
    if (old) throw new ClaimError(`${old.doing}는 ${old.tag} 세션이 선점했습니다.`, { task: old.doing, owner: old.tag, reason: 'claimed', row: old })
    // A repair is never refused.
    if (task && options.repairTask) coord.keep.add(`${tag} ${task}`)
    if (!options.repairTask) await assertFree(context, text, { tag, tasks: taking, starting: task ?? null, now, live })
    if (task) return heartbeat(claimTask(text, { tag, task, now, live, ...who, ...where }), text, tag, now)
    const beat = applyEvent(text, { type: 'beat', tag, now, ...who, ...where })
    const reserved = applyEvent(beat.text, { type: 'reserve', tag, lanes, tasks: wanted, now, live })
    return heartbeat({ ...reserved, changed: beat.changed || reserved.changed }, text, tag, now)
  }, { tag, message: `gusta ${tag}: ${wanted.length ? `reserve ${[...lanes, ...tasks].join(' ')}` : `claim ${task ?? 'session'}`}`, publish: 'always', injected, coord })
  if (task) lostClaim(written.coordination, task)
  return { ...claimResult(written, (await written.store.read()).text, tag, task), integration: participantSummary(integration) }
}
// reserved: what the session has reserved after this write, or null. lost: what the remote had first.
const claimResult = ({ value, coordination }, text, tag, task = null) => ({ schemaVersion: 1, ok: true, tag, task: task ?? null, claimed: Boolean(task), released: value.released ?? [],
  row: rowOf(text, tag), reserved: readSessions(text).reserved.find((row) => row.tag === tag) ?? null, lost: coordination.lost, unpublished: coordination.unpublished, coordination })

// vibe task done: the finished task waits in unlanded until the land branch holds it (so no other
// session picks it up again from a branch that still shows it todo), and the log gets its line.
export async function recordTaskDone(context, { tag, task, commit, log }, injected = {}) {
  const where = await place(context)
  return (await coordWrite(context, (text, { now }) => {
    const done = applyEvent(text, { type: 'task-done', tag, task, branch: where.branch, commit: commit ?? where.commit, now })
    return log ? { text: applyEvent(done.text, { type: 'log', line: log }).text, changed: true } : done
  }, { tag, message: `gusta ${tag}: ${task} done`, injected })).coordination
}

// vibe push · vibe deploy: `commit` is on the land branch now. The unlanded tasks whose archived
// file its tree holds have landed. null when nothing was waiting (no write, no branch created).
export async function recordLanded(context, commit, injected = {}) {
  const coord = await coordFor(context, injected)
  const waiting = readSessions((await coord.store.read()).text).unlanded
  if (!waiting.length) return null
  const names = (await git(context.root, ['ls-tree', '--name-only', '-z', `${commit}:spec/tasks/done`], [128]))?.split('\0').map((name) => path.basename(name)) ?? []
  const tasks = waiting.map((row) => row.id).filter((id) => names.some((name) => name.startsWith(`${id}.`)))
  if (!tasks.length) return { branch: coord.branch, landed: [], waiting: waiting.map((row) => row.id) }
  const written = await coordWrite(context, (text) => applyEvent(text, { type: 'landed', tasks }), { message: `gusta: landed ${tasks.join(' ')}`, injected, coord })
  return { ...written.coordination, landed: tasks, waiting: waiting.map((row) => row.id).filter((id) => !tasks.includes(id)) }
}

// vibe checkpoint: an event of its own — the row's commit and `at` move even when nothing else
// did, so a long task does not read as a dead session elsewhere. A session without a row here is
// registered as vibe claim registers it: a snapshot is a sign of life. handoff: the session stops
// here for another device, so the event is flushed like a session end.
export async function recordCheckpoint(context, tag, injected = {}, { handoff = false } = {}) {
  assertSessionTag(tag)
  const coord = await coordFor(context, injected)
  const known = await registration(coord, tag)
  const where = await place(context)
  const written = await coordWrite(context, (text, { now }) => {
    const who = rowOf(text, tag) ? {} : { ...identity(context, text, { tag }, known) }
    if (!rowOf(text, tag)) who.mode ??= DEFAULT_MODE
    const beat = applyEvent(text, { type: 'beat', tag, now, ...who, ...where })
    return { text: beat.text, changed: beat.text !== text }
  }, { tag, message: `gusta ${tag}: checkpoint`, flush: handoff, injected, coord })
  return written.coordination
}

// What a session reads of the coordination: SESSIONS — synced with the remote first unless fetch
// is off — merged with the old sections this checkout's STATE still has (legacy names them;
// `sessions` is SESSIONS alone). activeFrom: other copies of STATE whose old active rows count
// too (the remote's).
// A coordination branch that cannot be used (its name is taken by a code branch, or SETTINGS
// coord disagrees with the clone's) does not stop a read: `error` says why, and the view is what
// STATE alone says. Writes are what stop.
// settled(lines): those of a STATE's old inbox lines that the branch held once and lacks now, so they
// were resolved there. Unread history settles nothing. A brief asks it about the STATE of its own source.
// backoff: the remote is left alone until `until` after an auth, timeout or network failure.
// writable: also check that a write would succeed here (ref name free, branch not checked out,
// a Git identity) — preflight asks, so a loop does not die at its first coordination write.
export async function coordView(context, { fetch = true, force = false, tag = null, activeFrom = [], writable = false, injected = {} } = {}) {
  const legacy = legacySections(context.state)
  try {
    const coord = await coordFor(context, injected)
    const synced = fetch ? await coord.store.sync({ force }).catch((error) => ({ action: 'none', reason: 'error', error: error.message, lost: [] })) : { action: 'none', reason: 'no-fetch', lost: [] }
    if (synced.action !== 'none') await remember(coord)
    const { text, commit, unpublished } = await coord.store.read({ publication: true })
    const record = (await readJSON(coord.file)) ?? {}
    const { remote } = coord.store
    const sessions = readSessions(text)
    const backoff = await coord.store.backoff()
    let held
    const settled = async (lines) => {
      const gone = commit ? lines.filter((line) => !sessions.inbox.includes(line)) : []
      if (!gone.length) return []
      held ??= coord.store.history().then((history) => new Set(history.lines), () => new Set())
      const once = await held
      return gone.filter((line) => once.has(line))
    }
    return { doc: mergeLegacy(sessions, context.state, { activeFrom, settled: await settled(readSessions(context.state).inbox) }), sessions, settled, commit, branch: coord.branch, legacy,
      lost: tag ? synced.lost.filter((entry) => entry.tag === tag).map(lostEntry) : [],
      sync: { action: synced.action, ...(synced.reason ? { reason: synced.reason } : {}), ...(synced.error ? { error: synced.error } : {}) },
      push: { enabled: coord.push && Boolean(remote), remote, ...(!coord.push ? { reason: 'disabled' } : !remote ? { reason: 'no-remote' } : {}), unpublished, last: record.publish ?? null, ...(backoff ? { backoff } : {}) },
      ...(writable ? { writable: await coord.store.writable() } : {}) }
  } catch (error) {
    if (!(error instanceof SkillPackageError)) throw error
    const sessions = readSessions('')
    return { doc: mergeLegacy(sessions, context.state, { activeFrom }), sessions, commit: null, branch: context.branches.coord, legacy, lost: [],
      sync: { action: 'none', reason: 'error' }, push: { enabled: false, remote: context.remote ?? null, reason: 'error', unpublished: false, last: null },
      error: [error.message, ...(error.details ?? [])].join(' ') }
  }
}

// Whether a commit another session stands on is on the remote, as far as this clone knows:
// true, false ("not pushed yet"), or null when that cannot be told (no remote, no commit named,
// or a commit this clone lacks with nothing fetched to compare).
// The session rows alone, for a reader that may see nothing else: no inbox entry, no unlanded task and no history of the
// branch is read, and nothing is fetched. A row only STATE still holds is marked legacy, as in `coordView`.
export async function coordActive(context, injected = {}) {
  let rows = []
  try {
    rows = readActive((await (await coordFor(context, injected)).store.read()).text)
  } catch (error) {
    if (!(error instanceof SkillPackageError)) throw error
  }
  return [...rows, ...readActive(context.state).filter((row) => !rows.some((entry) => entry.tag === row.tag)).map((row) => ({ ...row, legacy: true }))]
}

export async function commitOnRemote(context, commit, fetched) {
  if (!context.remote || !commit || commit === '-') return null
  const full = (await git(context.root, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], [1, 128]))?.trim()
  if (!full) return fetched ? false : null
  return Boolean((await git(context.root, ['for-each-ref', '--count=1', '--format=%(refname)', '--contains', full, `refs/remotes/${context.remote}`], [1, 128, 129]))?.trim())
}

// One status read often sees the same tip across sessions and finished tasks.
// Share its in-flight lookup only for this view. Each tag has its own WIP clock.
export async function sessionActivity(context, doc, { tag, fetched }, { check = commitOnRemote, latest = wipTime, now = Date.now } = {}) {
  const lookup = new Map()
  const pushed = commit => {
    if (!lookup.has(commit)) lookup.set(commit, check(context, commit, fetched))
    return lookup.get(commit)
  }
  const others = await readInOrder(doc.active.filter(row => row.tag !== tag), async row => {
    const wipAt = await latest(context, row.tag)
    const lastSeen = [row.at, wipAt].filter(Boolean).map(value => new Date(Date.parse(value)).toISOString()).sort().at(-1) ?? null
    const minutes = lastSeen ? (now() - Date.parse(lastSeen)) / 60000 : Infinity
    return { ...row, pushed: await pushed(row.commit), wipAt, lastSeen, minutesAgo: Number.isFinite(minutes) ? Math.round(minutes) : null, stale: minutes > STALE_MINUTES }
  }, 4)
  const unlanded = await readInOrder(doc.unlanded, async row => ({ ...row, pushed: await pushed(row.commit) }), 4)
  return { others, unlanded }
}
