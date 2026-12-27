// What Live lists of a room's project (HYPER-54): its branch previews, its Yammy candidates without a choice, the sessions
// at work and its reports. It only reads: no model, no session, no remote and no write. It reads no task and no inbox entry.
import { createHash } from 'node:crypto'
import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { CONTRACT } from './hyper-contract.mjs'
import { projectAccess } from './hyper-users.mjs'
import { openReport, REPORT, reportConversations } from './hyper-rooms.mjs'
import { findWorkspace } from './hyper-workspaces.mjs'

// `readMs`: how long a read may take. `keepMs`: how long its result is answered again.
export const PROGRESS = { readMs: 20_000, keepMs: 2_000, summaryChars: 240, pageSize: 30 }
const REASON_CHARS = 300
const JOB = '.job.json'

const placeOf = id => `room:${id}`
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const list = value => Array.isArray(value) ? value : []
const text = value => typeof value === 'string' && value && value !== '-' ? value : null
const iso = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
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
async function readWorkers(runtime) {
  const [{ readRuntime }, { runnerHealth }, { workerBusy }, { STALE_MINUTES }] = await Promise.all([
    import('./work-runtime.mjs'), import('./work-runner.mjs'), import('./work-policy.mjs'), import('./coord-doc.mjs')])
  const { groups, attempts } = await readRuntime(runtime)
  const fresh = at => Date.now() - Date.parse(at) < STALE_MINUTES * 60_000
  const runs = runner => Boolean(runner) && ['running', 'heartbeat-stale'].includes(runnerHealth(runner))
  return Object.values(attempts).flatMap(({ group, taskId, status, createdAt, heartbeatAt, dispatch, review }) => {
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
}

// The sessions the coordination record holds, with their last sign of life. Nothing is fetched.
// Only the session rows are read: no inbox entry, no unlanded task and no history of the record (HYPER-54).
export async function readRegistered(inspection, injected) {
  const [{ vibeSession }, { coordActive, sessionActivity }] = await Promise.all([import('./vibe-session.mjs'), import('./vibe-coord.mjs')])
  const context = await vibeSession({ targetRoot: inspection.targetRoot, inspection }, { unborn: true })
  return (await sessionActivity(context, { active: await coordActive(context, injected), unlanded: [] }, { fetched: false })).others
}

// The sessions at work, from the project's records. It runs as the project user when there is one.
export async function readSessions(root) {
  const [{ inspectWorkspace }, { runtimeRoot }, { runningScouts }] = await Promise.all([
    import('./workspace.mjs'), import('./work-runtime.mjs'), import('./work-scout.mjs')])
  const inspection = await inspectWorkspace({ targetRoot: root })
  // Without Git there is no record of a session.
  if (!inspection.git) return runningSessions({})
  const runtime = runtimeRoot(inspection)
  const [others, loops, workers, scouts] = await Promise.all([readRegistered(inspection), readLoops(runtime), readWorkers(runtime), runningScouts(runtime)])
  return runningSessions({ others, loops, workers, scouts, now: new Date().toISOString() })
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

// Pure: only the named fields leave the project's records.
export function runningSessions({ others = [], loops = [], workers = [], scouts = [], now }) {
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

export function create({ env, journal, services, clock = Date.now, deps = {} }) {
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  // Project id → its read: `reading` until it ends, then `kept` for a while.
  const reads = new Map()

  // Only the named fields of a preview, and none of another kind (HYPER-6).
  const branchPreviews = id => list(services.previews?.standing(id)).filter(({ kind }) => kind === 'branch')
    .map(({ id, name, url, openedAt }) => ({ id, branch: name, url, openedAt }))

  async function project(root) {
    const users = await access()
    return Promise.all(Object.entries({ readSessions, readProposals }).map(([name, own]) =>
      users ? users.invoke('./hyper-progress.mjs', name, root) : (deps[name] ?? own)(root)))
  }

  async function read({ id, root }) {
    const at = new Date(clock()).toISOString()
    const [sessions, proposals] = await project(root)
    // A sketch and a comparison stand in the exhibits read (HYPER-53).
    return { at, previews: branchPreviews(id), proposals: proposals.filter(({ kind }) => kind === 'yammy'), running: { count: sessions.length, sessions } }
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

  // A preview opened or closed, so the next request reads again. Requests that already wait keep their read.
  const unsubscribe = journal.subscribe(({ stream, kind }) => {
    if (stream !== 'system' || kind !== 'previews') return
    for (const [id, current] of reads) {
      if (current.kept) reads.delete(id)
      else current.outdated = true
    }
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
      return { count: rows.length, reports, next: rest.length > reports.length ? reportCursor(reports.at(-1)) : null }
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
