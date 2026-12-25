// What waits, what runs, the tasks and the landing of a room's project (HYPER-42). It only reads: no model, no session,
// no remote and no write.
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CONTRACT } from './hyper-contract.mjs'
import { inboxPage } from './hyper-inbox.mjs'
import { projectAccess } from './hyper-users.mjs'
import { openReport, REPORT, reportConversations } from './hyper-rooms.mjs'
import { findWorkspace } from './hyper-workspaces.mjs'

// `readMs`: how long a read may take. `keepMs`: how long its result is answered again.
export const PROGRESS = { readMs: 20_000, keepMs: 2_000, summaryChars: 240, blockChars: 600, pageSize: 30 }
const REASON_CHARS = 300
const JOB = '.job.json'

const placeOf = id => `room:${id}`
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const list = value => Array.isArray(value) ? value : []
const text = value => typeof value === 'string' && value && value !== '-' ? value : null
const iso = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const isMarked = ({ st }) => Boolean(st?.startsWith('blocked@'))
const latest = (...times) => times.map(iso).filter(Boolean).sort().at(-1) ?? null

// Plain text for a short row, retaining the words of links and images.
const plain = value => value.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
  .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/gm, '')
  .replace(/[*_~`\\]/g, '').replace(/\s+/g, ' ').trim()

function reportText(name, content) {
  const lines = content.split(/\r?\n/)
  const heading = lines.findIndex(line => /^\s{0,3}#{1,6}\s+\S/.test(line))
  const title = heading < 0 ? name : plain(lines[heading].replace(/\s+#+\s*$/, ''))
  return { title, summary: plain(lines.slice(heading + 1).join('\n')).slice(0, PROGRESS.summaryChars) }
}

// The caller gives folders in precedence order: workspaces before the project. The first copy of a name is the row. Git
// writes the reports it tracks anew into each worktree, so the earliest change time of the copies with the same content counts.
export async function readReportRows(folders) {
  const rows = new Map()
  for (const root of new Set(folders)) {
    const folder = path.join(root, 'spec', 'reports')
    let names
    try {
      if (await realpath(folder) !== folder) continue
      names = await readdir(folder)
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) continue
      throw error
    }
    for (const name of names) {
      if (!/^[^/\\\x00-\x1f\x7f]+\.md$/u.test(name) || name.includes('..')) continue
      const known = rows.get(name)
      let opened
      try {
        opened = await openReport(root, name)
        const { size, mtime } = opened.stat, at = mtime.toISOString()
        if (known && (known.size !== size || known.row.at <= at)) continue
        const buffer = Buffer.alloc(Math.min(size, REPORT.maxBytes))
        const { bytesRead } = await opened.handle.read(buffer, 0, buffer.length, 0)
        const content = buffer.subarray(0, bytesRead), hash = createHash('sha256').update(content).digest('hex')
        if (!known) rows.set(name, { size, hash, row: { name, ...reportText(name, content.toString('utf8')), at } })
        else if (known.hash === hash) known.row.at = at
      } catch (error) {
        if (![400, 404].includes(error.statusCode)) throw error
      } finally { await opened?.handle.close() }
    }
  }
  return [...rows.values()].map(({ row }) => row)
}

// Git knows the folders; it and all report reads run as the project user.
export async function readReports(root, conversations) {
  const workspaces = await Promise.all(conversations.map(id => findWorkspace(root, id)))
  return readReportRows([...workspaces.map(entry => entry?.folder).filter(Boolean), root])
}

const reportCursor = row => `${row.at}~${row.name}`

// What a loop runs now: the newest job it wrote, unless that one has ended.
async function currentJob(directory, state, readJSON) {
  if (state.status !== 'unit') return null
  const names = (await readdir(directory)).filter(name => name.endsWith(JOB))
  const files = await Promise.all(names.map(async name => ({ name, at: (await stat(path.join(directory, name))).mtimeMs })))
  const newest = files.sort((a, b) => b.at - a.at)[0]
  if (!newest || newest.at < Date.parse(state.startedAt)) return null
  if (list(state.dispatches).some(({ dispatch }) => dispatch === newest.name.slice(0, -JOB.length))) return null
  const { role, attempt, taskId, brief, route } = await readJSON(path.join(directory, newest.name)) ?? {}
  if (role === 'reviewer' && list(state.reviews).some(review => review.task === taskId && attempt?.endsWith(`-${review.unit}`))) return null
  return { role, task: taskId ?? brief?.taskId, route, startedAt: new Date(newest.at).toISOString() }
}

// The loops this clone recorded as running. `lost`: the host of the loop is gone.
async function readLoops(runtime) {
  const { inspectLoop, readJSON } = await import('./loop-control.mjs')
  const folder = path.join(runtime, 'loops')
  const tags = await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  const loops = await Promise.all(tags.map(async tag => {
    const directory = path.join(folder, tag)
    try {
      const state = await readJSON(path.join(directory, 'loop.json'))
      if (!state?.running) return null
      const { health, running } = await inspectLoop(directory, state.cwd)
      if (health === 'host-lost') return { tag, host: state.host, lost: true }
      if (!running || health === 'unknown-host') return null
      return { tag, startedAt: state.startedAt, heartbeatAt: state.heartbeatAt, job: await currentJob(directory, state, readJSON) }
    } catch { return null /* A damaged record hides its loop alone. */ }
  }))
  return loops.filter(Boolean)
}

// Workers and reviewers of the work groups. One without a runner was started by a person's session and shows its life itself.
// `groups`: those at work, which also integrate and check between two workers. `owner`: the tag a group lands with.
// `held`: every task of an open attempt, with its group. A submission stays held while it waits for its review and integration.
async function readGroups(runtime) {
  const [{ readRuntime }, { runnerHealth }, { activeAttempt, unitTasks, workerBusy }, { STALE_MINUTES }] = await Promise.all([
    import('./work-runtime.mjs'), import('./work-runner.mjs'), import('./work-policy.mjs'), import('./coord-doc.mjs')])
  const { groups, attempts } = await readRuntime(runtime)
  const fresh = at => Date.now() - Date.parse(at) < STALE_MINUTES * 60_000
  const runs = runner => Boolean(runner) && ['running', 'heartbeat-stale'].includes(runnerHealth(runner))
  const workers = Object.values(attempts).flatMap(({ group, taskId, status, createdAt, heartbeatAt, dispatch, review }) => {
    const entry = { tag: group, task: taskId }
    if (['starting', 'running'].includes(dispatch?.status)) {
      const runner = groups[group]?.runner
      if (runner?.id !== dispatch.runner || !runs(runner)) return []
      const { role, provider, model, route, startedAt } = dispatch
      return [{ ...entry, kind: role, tool: provider, model, account: route?.account, startedAt, seenAt: latest(runner.heartbeatAt, startedAt) }]
    }
    if (review?.status === 'reviewing' && fresh(review.heartbeatAt)) return [{ ...entry, kind: 'reviewer', startedAt: review.createdAt, seenAt: review.heartbeatAt }]
    return workerBusy({ status }) && fresh(heartbeatAt) ? [{ ...entry, kind: 'worker', startedAt: createdAt, seenAt: heartbeatAt }] : []
  })
  const busy = new Set(workers.map(({ tag }) => tag))
  const held = Object.values(attempts).filter(attempt => groups[attempt.group]?.status !== 'pruned' && activeAttempt(attempt))
    .flatMap(attempt => unitTasks(attempt).map(id => ({ id, tag: attempt.group })))
  return { workers, held, groups: Object.values(groups).filter(({ id, runner }) => busy.has(id) || runs(runner)).map(({ id, branch, integrationTag }) => ({ id, branch, owner: integrationTag })) }
}

// Task id → title, from the task files of the commits that sessions stand on. This checkout can lack those tasks.
async function readTitles(root, { others, unlanded }) {
  const { git } = await import('./workspace.mjs')
  // The last row of a branch is its newest commit, which holds the earlier tasks too.
  const tips = new Map([...list(unlanded), ...list(others)].filter(({ commit }) => /^[0-9a-f]{7,64}$/.test(commit)).map(({ branch, commit }) => [branch, commit]))
  const titles = {}
  await Promise.all([...new Set(tips.values())].map(async commit => {
    // 1: no such line. 128: this clone lacks the commit.
    const found = await git(root, ['grep', '-h', '-E', '^# T[0-9]{3,} ', commit, '--', 'spec/tasks'], [1, 128])
    for (const [, id, title] of (found ?? '').matchAll(/^# (T\d{3,}) (.+)$/gm)) titles[id] ??= title.trim()
  }))
  return titles
}

// Task id → why it is blocked: the filled lines of the result in its file.
async function readReasons(root, remaining) {
  const ids = new Set(remaining.filter(isMarked).map(({ id }) => id))
  if (!ids.size) return {}
  const { resultLines } = await import('./spec-format.mjs')
  const folder = path.join(root, 'spec', 'tasks')
  const names = (await readdir(folder).catch(() => [])).filter(name => name.endsWith('.md') && ids.has(name.split('.')[0]))
  return Object.fromEntries(await Promise.all(names.map(async name => {
    const lines = resultLines(await readFile(path.join(folder, name), 'utf8').catch(() => ''))
    return [name.split('.')[0], lines.map(line => line.replace(/^- /, '')).join(' ').slice(0, PROGRESS.blockChars)]
  })))
}

// The part of the answer that the project's files and records hold. It runs as the project user when there is one.
export async function readProject(root) {
  const [{ vibeStatus }, { inspectWorkspace }, { runtimeRoot }, { runningScouts }] = await Promise.all([
    import('./vibe.mjs'), import('./workspace.mjs'), import('./work-runtime.mjs'), import('./work-scout.mjs')])
  const options = { targetRoot: root, fetch: false }
  const status = await vibeStatus(options)
  // Without spec/ the status has no task list.
  if (!status.remaining) return projectParts({})
  const { git } = await inspectWorkspace({ targetRoot: root })
  const runtime = git && runtimeRoot({ git })
  const [{ inbox }, loops, { workers, groups, held }, scouts, titles, reasons] = await Promise.all([
    // The status itself carries only the first entries.
    vibeStatus({ ...options, section: 'inbox' }),
    ...git ? [readLoops(runtime), readGroups(runtime), runningScouts(runtime), readTitles(root, status)] : [[], {}, [], {}],
    readReasons(root, status.remaining),
  ])
  return projectParts({ status, inbox, loops, workers, groups, held, scouts, titles, reasons, now: new Date().toISOString() })
}

// The proposals without a choice, as this clone knows them without its remote. It runs as the project user when there is one.
export async function readProposals(root) {
  const { choices } = await import('./choices.mjs')
  return openProposals((await choices({ targetRoot: root, action: 'list', localOnly: true })).groups)
}

// Pure.
export const openProposals = groups => groups.filter(({ selected, discarded }) => !selected.length && !discarded)
  .map(({ kind, id, title }) => ({ kind, id, title }))

const session = ({ kind, tag, task, question, tool, model, account, startedAt, seenAt }) => ({
  kind, tag: text(tag), task: text(task), question: text(question), tool: text(tool), model: text(model), account: text(account),
  startedAt: iso(startedAt), seenAt: iso(seenAt),
})

function runningSessions({ others, loops, workers, scouts, now }) {
  const known = new Map(loops.map(loop => [loop.tag, loop])), rows = new Map(others.map(row => [row.tag, row]))
  const own = loops.filter(({ lost }) => !lost).flatMap(({ tag, startedAt, heartbeatAt, job }) => {
    const row = rows.get(tag), unit = job?.role === 'unit' ? job : null
    const loop = session({ ...unit?.route, kind: 'loop', tag, task: unit?.task ?? row?.doing, startedAt, seenAt: latest(heartbeatAt, row?.lastSeen) })
    return job?.role === 'reviewer' ? [loop, session({ ...job.route, kind: 'reviewer', tag, task: job.task, startedAt: job.startedAt, seenAt: heartbeatAt })] : [loop]
  })
  // Sessions of other machines, and those a person talks to. A row outlives a loop whose host is gone.
  const registered = others.filter(({ tag, host, stale }) => !stale && (!known.has(tag) || known.get(tag).lost && known.get(tag).host !== host))
    .map(({ tag, mode, doing, since, at, lastSeen }) => session({ kind: mode === 'autopilot' ? 'loop' : 'session', tag, task: doing, startedAt: since, seenAt: lastSeen ?? at }))
  // Its process was alive during this read.
  return [...own, ...registered, ...workers.map(session), ...scouts.map(scout => session({ ...scout, kind: 'scout', tag: null, seenAt: now }))]
}

function taskGroups({ status, sessions, held, titles, reasons, entries }) {
  const rows = list(status.remaining), landed = new Set(list(status.held).filter(({ reason }) => reason === 'landed').map(({ id }) => id))
  const named = new Map(rows.map(({ id, title }) => [id, title]))
  const task = id => ({ id, title: text(named.get(id)) ?? text(titles[id]) })
  const done = new Set(list(status.unlanded).map(({ id }) => id).filter(text))
  const working = new Set([...sessions.filter(({ kind }) => kind !== 'reviewer').map(entry => entry.task),
    ...rows.filter(({ st }) => st?.startsWith('doing@')).map(({ id }) => id)].filter(id => id && !done.has(id) && !landed.has(id)))
  const left = rows.map(({ id }) => id).filter(id => !done.has(id) && !working.has(id) && !landed.has(id))
  const known = new Map(rows.map(row => [row.id, row]))
  // A task that nothing here knows any more was archived, so it is landed.
  const unlanded = id => done.has(id) || working.has(id) || known.has(id) && !landed.has(id)
  const claims = new Map([...held, ...list(status.held).filter(({ reason }) => reason === 'claimed')].map(({ id, tag }) => [id, tag]))
  const blocks = id => ({
    tasks: (text(known.get(id).dep) ?? '').split(/[\s,]+/).filter(dep => dep && unlanded(dep)),
    entries: entries.filter(({ refs }) => refs.includes(id)).map(entry => entry.id),
    session: text(claims.get(id)),
    marked: isMarked(known.get(id)),
    reason: isMarked(known.get(id)) ? text(reasons[id]) : null,
  })
  const ready = [], blocked = []
  for (const id of left) {
    const by = blocks(id)
    if (by.tasks.length || by.entries.length || by.session || by.marked) blocked.push({ ...task(id), ...by })
    else ready.push(task(id))
  }
  return { count: working.size + done.size + left.length, working: [...working].map(task), done: [...done].map(task), left: left.map(task), ready, blocked }
}

const CHECKING = ['preparing', 'checking']
const GATE_HOLDS = { failed: 'checks-failed', conflict: 'conflict', 'waiting-agent': 'acceptance' }

// A verified candidate that nobody lands: the settings say what it waits for.
const landingWait = ({ landVia, push } = {}) => landVia === 'pr' ? 'waiting-pr' : push === false ? 'waiting-push' : 'not-started'

function landingState({ status, sessions, groups, count }) {
  const { phase = null, owner = null, reason, participants } = status.integration ?? {}
  const hold = (reason, tag, detail) => ({ reason, tag: text(tag), detail: text(detail) })
  // The gate stays verified after its owner stopped, so only an owner that still runs is landing it.
  const lands = phase === 'verified' && (sessions.some(({ kind, tag }) => kind === 'loop' && tag === owner) || groups.some(group => group.owner === owner))
  const running = CHECKING.includes(phase) ? 'check' : lands ? 'landing' : null
  const attention = list(status.attention)
  // Work held back by a check that nobody observed waits beside whatever else lands.
  const holds = attention.filter(({ kind }) => kind === 'acceptance-held').map(({ tag, checks }) => hold('acceptance', tag, list(checks).join(', ')))
  if (GATE_HOLDS[phase]) {
    const gate = attention.find(({ kind }) => kind === 'gate-failed' || kind === 'gate-waiting-agent')
    const detail = gate?.error ?? [...list(gate?.failed), ...list(gate?.checks).map(({ scenario, id }) => scenario ?? id)].join(', ')
    holds.unshift(hold(GATE_HOLDS[phase], owner, detail))
  } else if (phase === 'verified') {
    if (!lands) holds.unshift(hold(landingWait(status.settings), owner))
  } else if (!running && count) {
    if (reason) holds.unshift(hold('unknown', null, status.integration.error ?? reason))
    else holds.push(...waitingFor({ participants: list(participants), sessions, groups, unlanded: list(status.unlanded), held: holds.map(({ tag }) => tag), hold }))
  }
  return { count, running, tag: text(owner), holds }
}

// No check runs, so finished work waits for the live sessions and work groups that still work, or else for someone to land it.
function waitingFor({ participants, sessions, groups, unlanded, held, hold }) {
  const live = new Set(sessions.filter(({ kind }) => kind === 'loop' || kind === 'session').map(({ tag }) => tag))
  // A group started outside a session has a participant and no session row. Its name is the one its workers show.
  const atWork = new Map(groups.map(({ branch, id }) => [branch, id]))
  const working = [...new Set(participants.filter(({ status }) => status === 'working').map(({ tag, branch }) => live.has(tag) ? tag : atWork.get(branch)).filter(Boolean))]
  if (working.length) return working.map(tag => hold('session-working', tag))
  return [...new Map(unlanded.map(({ tag, branch }) => [tag, branch]))].filter(([tag]) => !held.includes(tag)).map(([tag, branch]) => {
    const ready = participants.some(entry => entry.tag === tag && entry.branch === branch && entry.status === 'ready')
    return hold(ready || live.has(tag) ? 'not-started' : 'session-ended', tag)
  })
}

// Pure: only the named fields leave the project's records, and a missing one is an empty part.
export function projectParts({ status = {}, inbox, loops = [], workers = [], groups = [], held = [], scouts = [], titles = {}, reasons = {}, now }) {
  const ofKind = name => list(inbox).filter(({ kind }) => kind === name).map(({ id, date, refs, text }) => ({ id, date, refs: list(refs), text }))
  const parked = ofKind('parked'), entries = ofKind('waiting')
  const { decided, suggest } = inboxPage(list(inbox)).counts
  const sessions = runningSessions({ others: list(status.others), loops, workers, scouts, now })
  const tasks = taskGroups({ status, sessions, held, titles, reasons, entries: [...parked, ...entries] })
  return { parked, entries, inbox: { decided, suggest }, running: { count: sessions.length, sessions }, tasks, landing: landingState({ status, sessions, groups, count: tasks.done.length }) }
}

export function create({ env, journal, services, clock = Date.now, deps = {} }) {
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  // Project id → its read: `reading` until it ends, then `kept` for a while.
  const reads = new Map()

  async function project(root) {
    const users = await access()
    return Promise.all(Object.entries({ readProject, readProposals }).map(([name, own]) =>
      users ? users.invoke('./hyper-progress.mjs', name, root) : (deps[name] ?? own)(root)))
  }

  async function openQuestions(id, rights) {
    const { conversations } = await services.conversations.list(placeOf(id), { limit: Infinity })
    const asking = conversations.filter(({ state }) => state === 'question')
    const found = await Promise.all(asking.map(async ({ id: conversation, title, status, at }) => {
      const page = await services.conversations.read(placeOf(id), conversation)
      const frames = [...page.standing, ...page.frames].map(({ data }) => data)
      const asked = frames.findLast(frame => frame?.type === 'questions')?.questions ?? null
      const approval = frames.findLast(frame => frame?.type === 'answer')?.approval
      // This one waits for the answer to its rights request alone, which is listed by itself.
      if (!asked && !approval && rights.some(request => request.conversation === conversation)) return null
      return { conversation, title, status, at, count: asked?.count ?? 1, work: asked?.work ?? null }
    }))
    return found.filter(Boolean)
  }

  async function read({ id, root }) {
    const at = new Date(clock()).toISOString()
    const rights = (services.rights?.list(id).requests ?? []).filter(({ state }) => state === 'waiting')
      .map(({ id, conversation, kind, reason, at }) => ({ id, conversation, kind, reason, at }))
    const [questions, [{ parked, entries, ...parts }, proposals]] = await Promise.all([services.conversations ? openQuestions(id, rights) : [], project(root)])
    // An older client shows this count, and it has no rows for what was added later.
    const count = questions.length + rights.length + parked.length
    return { at, holding: count + entries.length + proposals.length, waiting: { count, questions, rights, parked, entries }, proposals, ...parts }
  }

  async function limited(entry) {
    let timer
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(refuse(424, 'Reading the progress took too long. Try again.', { reason: 'timeout' })), PROGRESS.readMs)
    })
    try { return await Promise.race([read(entry), late]) } catch (error) {
      if (error.data?.reason) throw error
      throw refuse(424, `The progress could not be read: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, { reason: 'failed' })
    } finally { clearTimeout(timer) }
  }

  // What the owner sees changed, so the next request reads again. Requests that already wait keep their read.
  const unsubscribe = journal.subscribe(({ stream, kind }) => {
    if (!stream.startsWith('room:') || !['conversations', 'rights'].includes(kind)) return
    const id = stream.slice(5), current = reads.get(id)
    if (current?.kept) reads.delete(id)
    else if (current) current.outdated = true
  })

  return {
    /** @returns {Promise<import('./hyper-contract.mjs').RoomProgress>} */
    async progress(id) {
      const entry = await services.projects.find(id)
      if (!entry) throw refuse(404, 'There is no such room.')
      const known = reads.get(entry.id)
      if (known?.reading) return known.reading
      if (known && clock() - known.endedAt < PROGRESS.keepMs) return known.kept
      const current = {}
      reads.set(entry.id, current)
      current.reading = limited(entry)
      try {
        const kept = await current.reading
        if (current.outdated) reads.delete(entry.id)
        else reads.set(entry.id, { kept, endedAt: clock() })
        return kept
      } catch (error) {
        reads.delete(entry.id)
        throw error
      }
    },
    /** @returns {Promise<import('./hyper-contract.mjs').ReportPage>} */
    async reports(id, before) {
      const entry = await services.projects.find(id)
      if (!entry) throw refuse(404, 'There is no such room.')
      const ids = services.conversations ? await reportConversations(services.conversations, placeOf(id)) : []
      const users = await access()
      const rows = await (users ? users.invoke('./hyper-progress.mjs', 'readReports', entry.root, ids) : (deps.readReports ?? readReports)(entry.root, ids))
      const rest = rows.sort((a, b) => reportCursor(a) < reportCursor(b) ? 1 : reportCursor(a) > reportCursor(b) ? -1 : 0)
        .filter(row => before === undefined || reportCursor(row) < before)
      const reports = rest.slice(0, PROGRESS.pageSize)
      return { reports, next: rest.length > reports.length ? reportCursor(reports.at(-1)) : null }
    },
    dispose: () => unsubscribe(),
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomProgress, handler: ({ params }) => service.progress(params.id) },
    { ...CONTRACT.routes.roomReports, handler: ({ params, query }) => service.reports(params.id, query?.get('before') ?? undefined) },
  ]
}
