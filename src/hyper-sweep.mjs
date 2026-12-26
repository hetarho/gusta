// The removal a server that stays up runs by itself (ARCH-33, ARCH-34): at its start and every SWEEP_INTERVAL_MS, for
// every project, what has landed goes. At its start the temporary folders of agent runs whose process was killed go too.
// A pass calls no model and starts no session: it runs Git and file removals as the project user and tells each room
// in one line what went.
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { projectAccess } from './hyper-users.mjs'
import { vibePrune } from './prune.mjs'

export const SWEEP_INTERVAL_MS = 60 * 60 * 1000
// The folder of one agent run (agent-adapter.mjs) and the file in it that names the process it belongs to.
export const AGENT_FOLDER = 'gusta-agent-'
export const OWNER_FILE = 'owner.pid'
// A folder without that file was made by an earlier version: it counts as left behind once it is this old.
export const UNOWNED_KEEP_MS = 24 * 60 * 60 * 1000

const pidAlive = pid => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }

// Removes the agent run folders in `dir` whose owning process no longer runs. Answers how many went. A folder that
// cannot be read or removed (another user's) stays. `deps.alive(pid)` and `deps.now` replace the process table and the clock.
export async function removeDeadFolders(dir = os.tmpdir(), deps = {}) {
  const alive = deps.alive ?? pidAlive, now = deps.now ?? Date.now
  let removed = 0
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !entry.name.startsWith(AGENT_FOLDER)) continue
    const folder = path.join(dir, entry.name)
    try {
      const pid = Number((await readFile(path.join(folder, OWNER_FILE), 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return '' })).trim())
      const dead = pid > 0 ? !alive(pid) : now() - (await stat(folder)).mtimeMs > UNOWNED_KEEP_MS
      if (!dead) continue
      await rm(folder, { recursive: true })
      removed += 1
    } catch { /* not this user's, or gone meanwhile */ }
  }
  return removed
}

const LABELS = { workspace: 'conversation workspaces', session: 'sessions', candidate: 'integration candidates', yammy: 'Yammy candidates', variant: 'comparison variants', records: 'run records' }
const sized = bytes => bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`

// What one pass took from a project, as the room reads it: counts by kind, the space freed and how many stay for work
// not landed. Null when nothing went.
export function sweepLine({ removed, freedBytes, keptUnlanded }) {
  const counts = Object.entries(removed).filter(([, count]) => count > 0)
  if (!counts.length) return null
  return `Removed after landing: ${counts.map(([kind, count]) => `${LABELS[kind] ?? kind} ${count}`).join(', ')} · ${sized(freedBytes)} freed · ${keptUnlanded} kept for work not landed.`
}

// The three removals of a project, each answering { removed: { kind: count }, freedBytes, keptUnlanded }.
// `removal` is `vibe prune` (T498), which removes the run records too: `records` is a further step only when one is given.
function removals({ services, users }) {
  return {
    async workspaces({ id }) {
      const swept = await services.rooms.sweepWorkspaces(id)
      return { removed: { workspace: swept.removed }, freedBytes: swept.freed, keptUnlanded: swept.kept.filter(({ why }) => why === 'ahead' || why === 'dirty').length }
    },
    async removal({ root }) {
      const other = await users()
      const pruned = await (other ? other.invoke('./prune.mjs', 'vibePrune', { targetRoot: root }) : vibePrune({ targetRoot: root }))
      return { removed: { ...pruned.removed, records: pruned.records ?? 0 }, freedBytes: pruned.freedBytes ?? 0, keptUnlanded: pruned.keptUnlanded ?? 0 }
    },
    records: null,
  }
}

/** @param {import('./hyper-contract.mjs').HyperContext} context */
export async function create({ env, services, deps: injected, log = text => process.stderr.write(text) }) {
  const given = injected?.sweep ?? {}
  let access
  const users = () => access ??= (injected?.projectAccess ?? projectAccess)({ env }).catch(() => undefined)
  const steps = { ...removals({ services, users }), ...given }
  const timers = { set: setInterval, clear: clearInterval, ...given.timers }
  const tmp = given.tmpdir ?? os.tmpdir()
  let running = null, stopped = false

  async function sweepProject(project) {
    const total = { removed: {}, freedBytes: 0, keptUnlanded: 0 }
    for (const name of ['workspaces', 'removal', 'records']) {
      if (!steps[name] || stopped) continue
      const part = await steps[name](project)
      for (const [kind, count] of Object.entries(part?.removed ?? {})) total.removed[kind] = (total.removed[kind] ?? 0) + count
      total.freedBytes += part?.freedBytes ?? 0
      total.keptUnlanded += part?.keptUnlanded ?? 0
    }
    const line = sweepLine(total)
    if (line && !stopped) await services.rooms.tell(project.id, line)
  }

  async function everyProject() {
    for (const project of await services.projects.list()) {
      if (stopped) return
      // One line for a project that fails. No path and no message of Git: the log is not the project user's.
      try { await sweepProject(project) } catch (error) { if (process.env.DBG) console.error(error); log(`The removal skipped project ${project.id}: ${error?.name} ${error?.code ?? ''}\n`) }
    }
  }

  // One pass at a time: a pass asked for while one runs is that one.
  const pass = () => running ??= everyProject().catch(error => log(`The removal did not run: ${error?.name} ${error?.code ?? ''}\n`)).finally(() => { running = null })

  // The server's own folders, then the project user's: neither can remove the other's.
  async function leftovers() {
    const removed = given.removeDeadFolders ? await given.removeDeadFolders(tmp) : await removeDeadFolders(tmp) + (await (await users())?.invoke('./hyper-sweep.mjs', 'removeDeadFolders', tmp).catch(() => 0) ?? 0)
    if (removed) log(`Removed ${removed} temporary folder(s) of agent runs that no longer run.\n`)
  }

  // Not awaited: the server listens while its first pass runs.
  const started = leftovers().catch(() => {}).then(pass)
  const timer = timers.set(pass, SWEEP_INTERVAL_MS)
  timer?.unref?.()

  return {
    pass,
    // Settles when the pass of the start has ended.
    started,
    // A pass that still runs ends after its current step and tells nothing.
    dispose() { stopped = true; timers.clear(timer) },
  }
}
