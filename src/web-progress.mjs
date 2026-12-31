// What Progress shows of a room's project (WEB-54): the tasks no session holds, by lane, the sessions at work or with a
// reservation and the Yammy candidates without a choice. It only reads: no model, no session, no remote and no write.
// It shows no inbox entry.
// And the light read of the running work of a room by conversation (WEB-71): it reads no lane and no proposal.
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { openProposals } from './exhibits.mjs'
import { CONTRACT } from './web-contract.mjs'
import { projectAccess } from './host-users.mjs'
import { taskRow } from './state-doc.mjs'

// `readMs`: how long a read may take. `keepMs`: how long its result is answered again.
export const PROGRESS = { readMs: 20_000, keepMs: 2_000 }
const REASON_CHARS = 300
const JOB = '.job.json'
// The phases of a run (ARCH-8), and the role of a loop's job that stands for one.
const PHASES = new Set(['implementation', 'review', 'integration', 'verification'])
const ROLE_PHASES = { unit: 'implementation', reviewer: 'review' }

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const list = value => Array.isArray(value) ? value : []
const text = value => typeof value === 'string' && value && value !== '-' ? value : null
const iso = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const latest = (...times) => times.map(iso).filter(Boolean).sort().at(-1) ?? null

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
      const { startedAt, heartbeatAt, conversation, status, step, scope, finished } = state
      return { tag, startedAt, heartbeatAt, conversation, status, step, scope, finished, job: await currentJob(directory, state, readJSON) }
    } catch { return null /* A damaged record hides its loop alone. */ }
  }))
  return loops.filter(Boolean)
}

const runnerAlive = (runner, runnerHealth) => Boolean(runner) && ['running', 'heartbeat-stale'].includes(runnerHealth(runner))

// Workers and reviewers of the work groups. One without a runner was started by a person's session and shows its life itself.
async function readWorkers(runtime, record) {
  const [{ readRuntime }, { runnerHealth }, { workerBusy }, { STALE_MINUTES }] = await Promise.all([
    import('./work-runtime.mjs'), import('./work-runner.mjs'), import('./work-policy.mjs'), import('./coord-doc.mjs')])
  const { groups, attempts } = record ?? await readRuntime(runtime)
  const fresh = at => Date.now() - Date.parse(at) < STALE_MINUTES * 60_000
  const runs = runner => runnerAlive(runner, runnerHealth)
  return Object.values(attempts).flatMap(({ group, taskId, status, createdAt, heartbeatAt, dispatch, review }) => {
    // A group reserves under its integration tag (ARCH-53), not under its own name.
    const owner = groups[group]?.integrationTag
    const entry = { tag: group, task: taskId, ...(owner && { owner }) }
    if (['starting', 'running'].includes(dispatch?.status)) {
      const runner = groups[group]?.runner
      if (runner?.id !== dispatch.runner || !runs(runner)) return []
      const { role, provider, model, route, startedAt } = dispatch
      return [{ ...entry, kind: role, tool: provider, model, account: route?.account, startedAt, seenAt: latest(runner.heartbeatAt, startedAt) }]
    }
    if (review?.status === 'reviewing' && fresh(review.heartbeatAt)) return [{ ...entry, kind: 'reviewer', startedAt: review.createdAt, seenAt: review.heartbeatAt }]
    return workerBusy({ status }) && fresh(heartbeatAt) ? [{ ...entry, kind: 'worker', startedAt: createdAt, seenAt: heartbeatAt }] : []
  })
}

// The sessions the coordination record holds, with their last sign of life. Nothing is fetched.
// Only the session rows are read: no inbox entry, no unlanded task and no history of the record (WEB-54).
export async function readRegistered(inspection, injected) {
  const [{ vibeSession }, { coordActive, sessionActivity }] = await Promise.all([import('./vibe-session.mjs'), import('./vibe-coord.mjs')])
  const context = await vibeSession({ targetRoot: inspection.targetRoot, inspection }, { unborn: true })
  return (await sessionActivity(context, { active: await coordActive(context, injected), unlanded: [] }, { fetched: false })).others
}

const inspect = async root => (await import('./workspace.mjs')).inspectWorkspace({ targetRoot: root })

// All that Progress reads of a project. It runs as the project user when there is one, in one process: the reads
// share its start and one inspection of the checkout. The first that fails refuses the whole.
export async function readProject(root) {
  // Not awaited here: each read loads its modules meanwhile.
  const inspection = inspect(root)
  const [sessions, proposals, lanes] = await Promise.all([readSessions, readProposals, readLanes].map(read => read(root, inspection)))
  return { sessions, proposals, lanes }
}

// The sessions at work, from the project's records.
export async function readSessions(root, known) {
  const [{ runtimeRoot }, { runningScouts }, inspection] = await Promise.all([
    import('./work-runtime.mjs'), import('./work-scout.mjs'), known ?? inspect(root)])
  // Without Git there is no record of a session.
  if (!inspection.git) return runningSessions({})
  const runtime = runtimeRoot(inspection)
  const [others, loops, workers, scouts] = await Promise.all([readRegistered(inspection), readLoops(runtime), readWorkers(runtime), runningScouts(runtime)])
  return runningSessions({ others, loops, workers, scouts, now: new Date().toISOString() })
}

// The proposals without a choice, as this clone knows them without its remote.
export async function readProposals(root, known) {
  const [{ choices }, inspection] = await Promise.all([import('./choices.mjs'), known])
  return openProposals((await choices({ targetRoot: root, action: 'list', localOnly: true, inspection })).groups)
}

// The tasks no session holds and the reservations, as `vibe status --section progress` reads them (ARCH-43), without
// the remote.
export async function readLanes(root, known) {
  const [{ vibeStatus }, inspection] = await Promise.all([import('./vibe.mjs'), known])
  // A project without spec/STATE.md gets no reading: its counts are unknown, not 0.
  const { remaining = null, free = null, ready = null, lanes = [], reservations = [] } = await vibeStatus({ targetRoot: root, section: 'progress', inspection })
  return { remaining, free, ready, lanes, reservations }
}

// A loop as a run of work. A wait stands over the step it was at, and a loop without a step has the role of its job.
function loopRun({ tag, startedAt, conversation, status, step, scope, finished, job }) {
  const within = Array.isArray(scope) ? new Set(scope) : null
  const done = new Set(list(finished).filter(id => !within || within.has(id)))
  const phase = String(status).endsWith('-wait') ? 'waiting' : step ? (PHASES.has(step.phase) ? step.phase : null) : ROLE_PHASES[job?.role] ?? null
  return { tag, conversation, startedAt, phase, task: step?.task ?? job?.task ?? scope?.[0], finished: done.size, total: within?.size ?? null }
}

// The work groups that run now: one with a busy attempt, and one whose runner is alive while it integrates, runs its
// final check or only waits.
async function readGroups(runtime) {
  const [{ readRuntime }, { runnerHealth }, { unitTasks }] = await Promise.all([
    import('./work-runtime.mjs'), import('./work-runner.mjs'), import('./work-policy.mjs')])
  const record = await readRuntime(runtime)
  const busy = await readWorkers(runtime, record)
  return Object.entries(record.groups).flatMap(([id, group]) => {
    const rows = busy.filter(row => row.tag === id), attempts = Object.values(record.attempts).filter(entry => entry.group === id)
    const runner = runnerAlive(group.runner, runnerHealth) ? group.runner : null
    const operation = runner && group.operation
    const phase = rows.some(({ kind }) => kind === 'reviewer') ? 'review'
      : rows.length ? 'implementation'
      : operation?.kind === 'finishing' ? 'verification'
      : operation?.kind === 'integrating' ? 'integration'
      : runner && (runner.decisionWait || runner.limitWait || runner.holdWait) ? 'waiting' : null
    if (!phase) return []
    const scope = Array.isArray(group.taskScope) ? new Set(group.taskScope) : null
    const integrated = new Set(attempts.filter(({ status }) => status === 'integrated').flatMap(unitTasks).filter(task => !scope || scope.has(task)))
    const task = rows[0]?.task ?? attempts.find(entry => entry.id === operation?.attempt)?.taskId ?? group.taskScope?.[0]
    const startedAt = runner?.startedAt ?? rows.map(row => row.startedAt).sort()[0]
    return [{ tag: id, conversation: group.conversation, startedAt, phase, task, finished: integrated.size, total: scope?.size ?? null }]
  })
}

// Task ID → its title: of its row in STATE of the checkout, else of the title line of its archived file.
async function taskTitles(root, ids) {
  const titles = new Map()
  if (!ids.length) return titles
  const absent = empty => error => { if (error.code === 'ENOENT') return empty; throw error }
  const state = await readFile(path.join(root, 'spec/STATE.md'), 'utf8').catch(absent(''))
  for (const id of ids) {
    const title = taskRow(state, id)?.title
    if (title) titles.set(id, title)
  }
  const done = ids.filter(id => !titles.has(id))
  if (!done.length) return titles
  const folder = path.join(root, 'spec/tasks/done')
  const names = await readdir(folder).catch(absent([]))
  await Promise.all(done.map(async id => {
    const name = names.find(entry => entry.startsWith(`${id}.`) && entry.endsWith('.md'))
    const title = name && (await readFile(path.join(folder, name), 'utf8')).match(/^# (?:T\d+ +)?(.+?)\s*$/m)?.[1]
    if (title) titles.set(id, title)
  }))
  return titles
}

// The runs of `vibe loop`, `work run` and `work scout` that are alive on this machine (WEB-71), from their records
// alone: a session of another machine or of a person is none. It runs as the project user when there is one.
export async function readWork(root) {
  const [{ runtimeRoot }, { runningScouts }, inspection] = await Promise.all([
    import('./work-runtime.mjs'), import('./work-scout.mjs'), inspect(root)])
  if (!inspection.git) return []
  const runtime = runtimeRoot(inspection)
  const [loops, groups, scouts] = await Promise.all([readLoops(runtime), readGroups(runtime), runningScouts(runtime)])
  const runs = [
    ...loops.filter(({ lost }) => !lost).map(loopRun),
    ...groups,
    ...scouts.map(({ conversation, startedAt }) => ({ conversation, startedAt, phase: 'search', finished: null, total: null })),
  ]
  const titles = await taskTitles(root, [...new Set(runs.map(({ task }) => text(task)).filter(Boolean))])
  return runs.map(run => ({ ...run, task: text(run.task), taskTitle: titles.get(run.task) ?? null }))
}

// Pure: one row for each conversation of `titles`, and one for each run whose conversation is not in it. The newest
// first: a row has the phase and the start of its run that started last. `tags`: of its runs, a scout has none.
export function workByConversation(runs, titles) {
  const rows = new Map()
  const sum = (a, b) => a === null || b === null ? null : a + b
  const newest = [...runs].sort((a, b) => (iso(b.startedAt) ?? '').localeCompare(iso(a.startedAt) ?? ''))
  for (const run of newest) {
    const conversation = titles.has(run.conversation) ? run.conversation : null
    const key = conversation ?? run, row = rows.get(key)
    const tags = text(run.tag) ? [run.tag] : []
    if (!row) {
      rows.set(key, { conversation, title: conversation ? titles.get(conversation) : run.taskTitle, finished: run.finished, total: run.total,
        phase: run.phase, startedAt: iso(run.startedAt), tags })
      continue
    }
    // A scout counts no task, so it takes nothing from what the others finished.
    row.finished = row.finished === null ? run.finished : row.finished + (run.finished ?? 0)
    row.total = sum(row.total, run.total)
    row.tags.push(...tags)
  }
  return [...rows.values()]
}

const session = ({ kind, tag, task, question, tool, model, account, startedAt, seenAt }) => ({
  kind, tag: text(tag), task: text(task), question: text(question), tool: text(tool), model: text(model), account: text(account),
  startedAt: iso(startedAt), seenAt: iso(seenAt),
})

// Pure: only the named fields leave the project's records. It adds marks that `reservedSessions` takes off again:
// `owner`, the tag a work group reserves under; `registered`, a row the coordination record alone gives; `lost`,
// such a row that is listed only with a reservation.
export function runningSessions({ others = [], loops = [], workers = [], scouts = [], now }) {
  const known = new Map(loops.map(loop => [loop.tag, loop])), rows = new Map(others.map(row => [row.tag, row]))
  const own = loops.filter(({ lost }) => !lost).flatMap(({ tag, startedAt, heartbeatAt, job }) => {
    const row = rows.get(tag), unit = job?.role === 'unit' ? job : null
    const loop = session({ ...unit?.route, kind: 'loop', tag, task: unit?.task ?? row?.doing, startedAt, seenAt: latest(heartbeatAt, row?.lastSeen) })
    return job?.role === 'reviewer' ? [loop, session({ ...job.route, kind: 'reviewer', tag, task: job.task, startedAt: job.startedAt, seenAt: heartbeatAt })] : [loop]
  })
  // Sessions of other machines, and those a person talks to. A row outlives a loop whose host is gone. The record tells
  // of a session, not of a running loop, so whatever its mode and its reservation the kind is `session`.
  const registered = others.filter(({ tag, stale }) => !stale && (!known.has(tag) || known.get(tag).lost))
    .map(row => {
      const { tag, doing, since, at, lastSeen } = row
      const lost = known.has(tag) && known.get(tag).host === row.host
      return { ...session({ kind: 'session', tag, task: doing, startedAt: since, seenAt: lastSeen ?? at }),
        registered: true, ...(lost && { lost: true }) }
    })
  const grouped = workers.map(({ owner, ...worker }) => ({ ...session(worker), ...(owner && { owner }) }))
  // Its process was alive during this read.
  return [...own, ...registered, ...grouped, ...scouts.map(scout => session({ ...scout, kind: 'scout', tag: null, seenAt: now }))]
}

const count = value => Number.isInteger(value) ? value : null

// Pure: the sessions of `runningSessions`, each with what it reserved (ARCH-53). The reservations are the core's, which
// leaves out those of a session that is gone. Of the rows of one tag the loop takes the counts, else the first.
export function reservedSessions(rows, reservations = []) {
  const counts = new Map(reservations.map(row => [row.tag, row]))
  const tagOf = ({ owner, tag }) => owner ?? tag
  const working = new Set(rows.filter(({ registered }) => !registered).map(tagOf))
  // A row of the record stands for its session only when no loop or worker of it is listed.
  const listed = rows.filter(row => !row.registered || (counts.has(row.tag) ? !working.has(row.tag) : !row.lost))
  const takers = new Map()
  for (const row of listed) {
    const taker = takers.get(tagOf(row))
    if (!taker || row.kind === 'loop' && taker.kind !== 'loop') takers.set(tagOf(row), row)
  }
  return listed.map(row => {
    const { owner, registered, lost, ...shown } = row
    const held = takers.get(tagOf(row)) === row ? counts.get(tagOf(row)) : undefined
    return { ...shown, reserved: count(held?.reserved), finished: count(held?.finished) }
  })
}

export function create({ env, journal, services, clock = Date.now, deps = {} }) {
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  // Project id → its read: `reading` until it ends, then `kept` for a while.
  const reads = new Map(), workReads = new Map()

  async function asProject(name, fallback, root) {
    const users = await access()
    return users ? users.invoke('./web-progress.mjs', name, root) : (deps[name] ?? fallback)(root)
  }

  async function read({ id, root }) {
    const at = new Date(clock()).toISOString()
    const { sessions: rows, proposals, lanes: { reservations, ...tasks } } = await asProject('readProject', readProject, root)
    const sessions = reservedSessions(rows, reservations)
    // A sketch, a comparison and a branch's working screen stand in the exhibits read (WEB-53).
    return { at, ...tasks, proposals: proposals.filter(({ kind }) => kind === 'yammy'), running: { count: sessions.length, sessions } }
  }

  async function work({ id, root }) {
    const at = new Date(clock()).toISOString()
    const runs = await asProject('readWork', readWork, root)
    // The server knows the titles of conversations, the project user's records their IDs alone.
    const ids = [...new Set(runs.map(({ conversation }) => conversation).filter(Boolean))]
    const titles = ids.length ? await services.rooms.titles(id, ids) : new Map()
    return { at, work: workByConversation(runs, titles) }
  }

  async function limited(reading, what) {
    let timer
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(refuse(424, `Reading the ${what} took too long. Try again.`, { reason: 'timeout' })), PROGRESS.readMs)
    })
    try { return await Promise.race([reading(), late]) } catch (error) {
      if (error.data?.reason) throw error
      throw refuse(424, `The ${what} could not be read: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, { reason: 'failed' })
    } finally { clearTimeout(timer) }
  }

  // A preview opened or closed, so the next request reads again. Requests that already wait keep their read.
  const unsubscribe = journal.subscribe(({ stream, kind }) => {
    if (stream !== 'system' || kind !== 'previews') return
    for (const [id, current] of reads) {
      if (current.kept) reads.delete(id)
      else current.outdated = true
    }
  })

  // Requests share the read of a room, and its result is answered again for a while.
  async function shared(cache, id, reading, what) {
    const entry = await services.projects.find(id)
    if (!entry) throw refuse(404, 'There is no such room.')
    const known = cache.get(entry.id)
    if (known?.reading) return known.reading
    if (known && clock() - known.endedAt < PROGRESS.keepMs) return known.kept
    const current = {}
    cache.set(entry.id, current)
    current.reading = limited(() => reading(entry), what)
    try {
      const kept = await current.reading
      if (current.outdated) cache.delete(entry.id)
      else cache.set(entry.id, { kept, endedAt: clock() })
      return kept
    } catch (error) {
      cache.delete(entry.id)
      throw error
    }
  }

  return {
    /** @returns {Promise<import('./web-contract.mjs').RoomProgress>} */
    progress: id => shared(reads, id, read, 'progress'),
    // With the tags of the runs, which the route leaves out.
    work: id => shared(workReads, id, work, 'running work'),
    dispose: () => unsubscribe(),
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomProgress, handler: ({ params }) => service.progress(params.id) },
    { ...CONTRACT.routes.roomWork, handler: async ({ params }) => {
      const { at, work } = await service.work(params.id)
      /** @type {import('./web-contract.mjs').RoomWork} */
      const answer = { at, work: work.map(({ tags, ...row }) => row) }
      return answer
    } },
  ]
}
