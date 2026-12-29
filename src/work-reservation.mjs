// The reservation of a running work group (ARCH-53). While its runner lives the group is one session on the
// coordination branch: its row and its open tasks stand there under its integrationTag, so no other session takes
// them or their files, and what the others hold is read here before a unit starts. It is written from the group's
// planning checkout. Coordination never stops a group but in one case: a start that finds a part held.
import { git } from './workspace.mjs'
import { vibeSession } from './vibe-session.mjs'
import { coordFor, coordView, coordWrite, heldTasks, landedTasks, sessionActivity, assertCoordinator, hostName } from './vibe-coord.mjs'
import { applyEvent, isoMinute, isStale, readSessions, GROUP_TAG, REFRESH_MINUTES } from './coord-doc.mjs'
import { readInOrder } from './read-in-order.mjs'
import { readTaskBoard } from './task-board.mjs'
import { declaredTouches } from './task-choice.mjs'
import { planUnits } from './task-graph.mjs'
import { activeAttempt, scopedBoard, unitTasks } from './work-policy.mjs'
import { SkillPackageError } from './errors.mjs'

const REFRESH_MS = REFRESH_MINUTES * 60000
// The longest pause between two tries of a write or a publication that failed.
const RETRY_MS = 60000
const tagOf = (group) => group.integrationTag ?? GROUP_TAG
const errorText = (error) => [error.message, ...(error.details ?? [])].join(' ').slice(-1000)
const shown = ({ tag, branch }) => tag === GROUP_TAG && branch ? `${tag}(${branch})` : tag

// One hold as a person reads it.
export const holdText = ({ id, tag, branch, reason, lane, file, with: other }) => reason === 'files'
  ? `${id}: ${file}을(를) ${shown({ tag, branch })} 세션의 ${other}가 쥐고 있습니다`
  : `${id}${lane ? `(lane ${lane})` : ''}: ${shown({ tag, branch })} 세션이 ${{ claimed: '진행 중입니다', unlanded: '끝냈고 아직 반영되지 않았습니다' }[reason] ?? '예약했습니다'}`
// What holds a unit back: a task of another session first, then its files. undefined when it is free.
export const unitHold = (holds, ids) => {
  const found = ids.flatMap((id) => holds.get(id) ?? [])
  return found.find(({ reason }) => reason !== 'files') ?? found[0]
}

// The record with what is the group's own under its tag: the finished tasks of its branch, which stand under the
// reserved tag `work`, and the holds of the session the group belongs to.
function ownView(doc, group) {
  const tag = tagOf(group), owner = group.ownerSession?.tag
  const own = (row) => (owner && row.tag === owner) || (row.tag === GROUP_TAG && row.branch === group.branch) ? { ...row, tag } : row
  // What the group has at work is the caller's to say: the record can lag behind it.
  const reserved = doc.reserved.map((row) => row.tag === tag ? { ...row, working: [] } : own(row))
  return { ...doc, active: doc.active.map(own), reserved, unlanded: doc.unlanded.map(own) }
}

// Whether a session lives, as every claim judges it: its row, or a snapshot it left since.
async function liveness(session, doc, tag) {
  const { others } = await sessionActivity(session, { active: doc.active, unlanded: [] }, { tag, fetched: false }, { check: async () => null })
  const fresh = new Set(others.filter((row) => !row.stale).map((row) => row.tag))
  return (now) => (row) => !isStale(row, now) || fresh.has(row.tag)
}
const landedOf = ({ root, remote, target, branch, branches }) =>
  landedTasks(root, [remote && `refs/remotes/${remote}/${target ?? branch}`, branches.land && `refs/heads/${branches.land}`]).catch(() => new Set())

// Which of `ids` another session holds, or holds the files of. atWork: the group's tasks a worker has already. Each
// task is judged as if it started now: a lane starts as a whole, so a step inside it waits for files too. A task the
// record gives to another session is not the group's at work any more, although a worker had it here.
async function judge(session, group, doc, { ids, atWork = [], now, live, landed }) {
  const tag = tagOf(group), own = ownView(doc, group), wanted = new Set(ids)
  const read = (sessions) => heldTasks(session, { tag, doc: own, sessions, landed, now, live, starting: ids })
  let held = await read(own.active)
  const taken = new Set(held.filter(({ reason }) => reason !== 'files').map(({ id }) => id)), working = atWork.filter((id) => !taken.has(id))
  if (working.length && held.length) held = await read([...own.active, ...working.map((doing) => ({ tag, doing, at: now }))])
  return held.filter(({ id, reason }) => wanted.has(id) && reason !== 'landed')
    .map((hold) => hold.reason === 'unlanded' ? { ...hold, branch: doc.unlanded.find(({ id }) => id === hold.id)?.branch } : hold)
}

// What these tasks declare in the planning checkout, by ID.
const filesOf = async (session, ids) => Object.fromEntries(await readInOrder(ids, async (id) => [id, await declaredTouches(session, id).catch(() => null)], 4))

// The open tasks that are the group's to do. Those of the main session never are.
async function openTasks(session, group, added = []) {
  const board = await readTaskBoard({ targetRoot: session.root, inspection: session.workspace, ref: `refs/heads/${group.branch}` })
  const scope = new Set([...scopedBoard(board, group).tasks.map(({ id }) => id), ...added])
  return planUnits(board.tasks, board.doneIds).filter((unit) => !unit.mainSession).flatMap((unit) => unit.tasks)
    .filter((task) => task.st === 'todo' && scope.has(task.id))
}

// Which of these tasks wait, through one another too, for an unfinished task of another live session.
function waitingForOthers(tasks, { active, reserved, unlanded }, { tag, alive, landed }) {
  const others = active.filter((row) => row.tag !== tag && alive(row))
  const theirs = new Set([...others.map((row) => row.doing), ...reserved.filter((row) => others.some((other) => other.tag === row.tag)).flatMap((row) => [...row.tasks, ...row.working ?? []])])
  for (const id of [...landed, ...unlanded.map((row) => row.id)]) theirs.delete(id)
  const waiting = new Set()
  for (let grown = true; grown;) {
    grown = false
    for (const { id, waitingOn } of tasks) if (!waiting.has(id) && waitingOn.some((dep) => theirs.has(dep) || waiting.has(dep))) { waiting.add(id); grown = true }
  }
  return waiting
}

// What keeps tasks of the group from starting → { holds: Map by task ID, error }. A record that cannot be read holds nothing.
// ids: tasks to judge beside the open ones of the group's scope.
export async function groupHolds(group, { atWork = [], fetch = false, ids: asked = [], added } = {}, injected = {}) {
  try {
    const session = await vibeSession({ targetRoot: group.path })
    const view = await coordView(session, { fetch, tag: tagOf(group), injected })
    if (view.error) return { holds: new Map(), error: view.error }
    const { doc } = view, own = ownView(doc, group), tag = tagOf(group)
    const others = own.active.some((row) => row.tag !== tag && row.doing !== '-') || [...own.reserved, ...own.unlanded].some((row) => row.tag !== tag)
    if (!others) return { holds: new Map(), error: view.sync.error ?? null }
    const now = isoMinute(), ids = [...new Set([...asked, ...(await openTasks(session, group, added)).map(({ id }) => id)])]
    const held = await judge(session, group, doc, { ids, atWork, now, live: (await liveness(session, doc, tag))(now), landed: await landedOf(session) })
    return { holds: new Map(held.map((hold) => [hold.id, hold])), error: view.sync.error ?? null }
  } catch (error) { return { holds: new Map(), error: errorText(error) } }
}
// The same for a command outside a run: every live attempt of the group is at work. A view fetches nothing.
export const holdsNow = async (group, attempts, options) => (await groupHolds(group, { ...options, atWork: attempts.filter((entry) => entry.group === group.id && activeAttempt(entry)).flatMap(unitTasks) })).holds

// Why the remote lacks what this clone holds, or null: it has it, or this project publishes nothing.
const unsentReason = ({ push, unpublished }) => unpublished && (push.error || push.reason === 'backoff')
  ? `조정 기록이 이 기기에만 있습니다(${push.reason}${push.error ? `: ${push.error}` : ''}).` : null

// The session of the group ends: its row and its reservation go. `session` stands in the shared Git directory, since
// the planning checkout may be gone by now.
async function release(session, tag, injected) {
  const shared = { ...session, root: session.workspace.git.commonDir }
  const { coordination } = await coordWrite(shared, (text, { now }) => applyEvent(text, { type: 'release', tag, now }), { tag, message: `gusta ${tag}: work group end`, flush: true, injected })
  const unsent = unsentReason(coordination)
  if (unsent) throw new SkillPackageError(`예약 해제가 원격에 반영되지 않아 다른 기기에는 아직 예약으로 보입니다. 원격이 답하면 다음 조정 기록과 함께 올라갑니다. ${unsent}`)
}
// For a runner that died without ending its reservation → why it could not be ended, or null.
export async function endReservation(group, root, injected = {}) {
  if (!group.integrationTag) return null
  try {
    const session = await vibeSession({ targetRoot: group.path }).catch(() => vibeSession({ targetRoot: root }))
    await release(session, group.integrationTag, injected)
    return null
  } catch (error) { return errorText(error) }
}

// group: the record at the start, with its integrationTag. live(): the record now, whose approved tasks can change.
// working(begun): the tasks at work of the attempts whose IDs `begun` holds.
// start() throws only when another session holds a part. Every other call reports its failure in `error`.
export function openReservation(group, { live = async () => group, working = async () => [], now = Date.now, injected = {} } = {}) {
  const tag = tagOf(group), added = new Set(), begun = new Set()
  let error = null, session = null, ended = false, queue = Promise.resolve()
  // What the last write saw: the commit and scope it read, its tasks and when. unsent: the remote did not take it.
  let stamp = null, known = new Set(), lost = [], wroteAt = 0, unsent = false
  // The tasks at work that the last write put on the record, and what kept the unit it was to begin from starting.
  let marked = [], refused = []
  // What the tasks declared at the last write, and whether it left out the files of one that waits for another session.
  let declared = {}, waited = false
  const atWork = async () => [...new Set(await working(begun))].sort()
  // Tries in a row that failed, and when the next one is.
  let failed = 0, retryAt = 0
  const report = (message) => { if (message) error = message }
  const serial = (run) => { const next = queue.then(run); queue = next.catch(() => {}); return next }

  async function look() {
    const current = await live() ?? group
    const tip = (await git(session?.workspace.git.commonDir ?? group.path, ['rev-parse', '--verify', `refs/heads/${group.branch}`])).trim()
    return { current, key: JSON.stringify([tip, current.taskScope ?? null, [...added]]) }
  }

  function published(coordination) {
    const reason = unsentReason(coordination)
    unsent = Boolean(reason)
    if (reason) throw new SkillPackageError(reason)
  }
  // The record here is right and only the remote lacks it. The first try after a write asks the remote even while the
  // clone leaves it alone after a failure (REMOTE_BACKOFF_MINUTES): the others cannot see the new reservation yet.
  const publish = async () => published((await coordWrite(session, (text) => ({ text, changed: false }), { tag, publish: 'always', flush: failed === 1, injected })).coordination)

  // starting: the tasks of a unit that is about to begin. They go on the record as at work, or `refused` says why not.
  async function write({ first = false, starting = [] } = {}) {
    unsent = false
    const { current, key } = await look()
    session = await vibeSession({ targetRoot: group.path })
    await assertCoordinator(session, 'work')
    const tasks = await openTasks(session, current, added), ids = tasks.map(({ id }) => id)
    const busy = (await atWork()).filter((id) => !starting.includes(id)), asked = [...new Set([...ids, ...starting])]
    const coord = await coordFor(session, injected)
    // What the remote has is known before the group asks for anything.
    report((await coord.store.sync()).error)
    const lives = await liveness(session, readSessions((await coord.store.read()).text), tag), landed = await landedOf(session)
    const heldIn = (doc, at) => judge(session, group, doc, { ids: asked, atWork: busy, now: at, live: lives(at), landed })
    const stops = (held) => held.filter(({ id }) => starting.includes(id))
    const files = await filesOf(session, [...new Set([...asked, ...busy])])
    let marks = []
    const written = await coordWrite(session, async (text, { now }) => {
      // A start makes the reservation anew: one a dead runner left does not keep its time.
      const base = first ? applyEvent(text, { type: 'unreserve', tag }).text : text
      const doc = readSessions(base), alive = lives(now)
      const judged = await heldIn(doc, now), held = judged.filter(({ reason }) => reason !== 'files')
      refused = stops(judged)
      marks = [...busy, ...(refused.length ? [] : starting)].sort()
      if (first && held.length) {
        throw Object.assign(new SkillPackageError(`다른 세션이 쥔 태스크가 있어 묶음 ${group.id}의 실행을 시작하지 않았습니다. ${held.map(holdText).join(', ')}.`, held.map(({ id, tag: owner }) => `${id} ${owner}`)), { held })
      }
      const taken = new Set(held.map(({ id }) => id))
      lost = [...taken]
      // Its finished tasks and those of its own session are held against the others already, under those tags.
      const kept = new Set([...doc.unlanded.map(({ id }) => id), ...doc.active.filter((row) => row.tag === group.ownerSession?.tag).map(({ doing }) => doing),
        ...doc.reserved.filter((row) => row.tag === group.ownerSession?.tag).flatMap((row) => row.tasks)])
      const free = tasks.filter(({ id }) => !taken.has(id) && !kept.has(id))
      const lanes = [...new Set(free.map(({ lane }) => lane).filter(Boolean))].filter((lane) => !tasks.some((task) => task.lane === lane && taken.has(task.id)))
      // A task that waits for one of another session holds no file until then, or the two would wait for each other. Without
      // its files here a device that does not know the task counts none.
      const waiting = waitingForOthers(free, ownView(doc, group), { tag, alive, landed })
      waited = waiting.size > 0
      const pick = (ids, of) => Object.fromEntries(ids.map((id) => [id, of(id)]))
      let next = applyEvent(base, { type: 'beat', tag, now, host: hostName(), mode: 'autopilot', doing: '-', branch: group.branch, commit: session.workspace.git.head.slice(0, 12) })
      const { released = [], text: reserved } = free.length ? applyEvent(next.text, { type: 'reserve', tag, lanes, tasks: free.map(({ id }) => id), files: pick(free.map(({ id }) => id), (id) => waiting.has(id) ? null : files[id]), now, live: alive }) : next
      const mine = marks.filter((id) => !taken.has(id))
      const marking = applyEvent(reserved, { type: 'at-work', tag, tasks: mine, files: pick(mine, (id) => files[id]), now }).text
      return { text: marking, changed: marking !== text, released }
    }, { tag, message: `gusta ${tag}: work group ${group.id}`, publish: 'always', injected, coord })
    known = new Set(ids); stamp = key; marked = marks; declared = files; wroteAt = now(); failed = 0
    // Another device can have begun a unit on the same files in between. The remote takes one push after the other, so
    // the later of the two finds the other's here.
    if (starting.length && !refused.length) refused = stops(await heldIn(readSessions((await coord.store.read()).text), isoMinute()))
    published(written.coordination)
  }
  // What failed is tried again at the next heartbeat, then ever less often.
  const attempt = async (run) => {
    try { await run(); failed = 0; retryAt = 0 } catch (problem) {
      if (problem.held) throw problem
      report(errorText(problem))
      retryAt = failed ? now() + Math.min(RETRY_MS, 10000 * 2 ** failed) : 0
      failed += 1
    }
  }
  // Whether the record lacks a task of the group, its files, what is at work or a sign of life.
  async function due() {
    if (now() - wroteAt >= REFRESH_MS || JSON.stringify(await atWork()) !== JSON.stringify(marked)) return true
    const { current, key } = await look()
    if (key === stamp) return false
    const planned = await vibeSession({ targetRoot: group.path })
    if (waited || JSON.stringify(await filesOf(planned, Object.keys(declared))) !== JSON.stringify(declared)) return true
    if ((await openTasks(planned, current, added)).some(({ id }) => !known.has(id))) return true
    stamp = key
    return false
  }

  return {
    get error() { return error },
    start: () => serial(() => attempt(() => write({ first: true }))),
    // A task the run itself adds, whatever its approved scope.
    add: (id) => { added.add(id) },
    // Called at every heartbeat. It writes for a task that is not reserved yet and for a sign of life that is due, and
    // publishes what the remote did not take. A new task does not wait for the next try of a publication.
    tick: () => serial(async () => {
      if (ended || (now() < retryAt && !unsent)) return
      let writes
      try { writes = await due() } catch (problem) { report(errorText(problem)); return }
      if (writes) await attempt(write)
      else if (unsent && now() >= retryAt) await attempt(publish)
    }),
    // Whether a worker of this run had the attempt already.
    begun: (attemptId) => begun.has(attemptId),
    // Called right before a worker starts, once it has a tool to run on: its unit stands as at work on the record of
    // every device until it is integrated or released (ARCH-53). → the holds that keep it from starting; none when the
    // record cannot be used.
    begin: (attemptId, tasks) => serial(async () => {
      if (ended || begun.has(attemptId)) return []
      refused = []
      await attempt(() => write({ starting: tasks }))
      const stopped = refused
      if (!stopped.length) begun.add(attemptId)
      else if (tasks.some((id) => marked.includes(id))) await attempt(write)
      return stopped
    }),
    // The worker `begin` was called for did not start after all: its unit holds no file.
    cancel: (attemptId) => serial(async () => { if (begun.delete(attemptId) && !ended) await attempt(write) }),
    // What keeps the group's tasks, and `ids` whatever its scope, from starting now, with the remote's record taken in.
    async holds(ids) {
      const read = await groupHolds(await live().catch(() => null) ?? group, { atWork: await atWork().catch(() => []), ids, fetch: true, added }, injected)
      report(read.error)
      // A task the other session let go of is reserved at the next heartbeat.
      if (!read.error && lost.some((id) => [undefined, 'files'].includes(read.holds.get(id)?.reason))) { stamp = null; known = new Set(); lost = [] }
      return read.holds
    },
    end: () => serial(async () => {
      if (ended) return
      ended = true
      // Without a session nothing was ever written.
      if (session) try { await release(session, tag, injected) } catch (problem) { report(errorText(problem)) }
    }),
  }
}
