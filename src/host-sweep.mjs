// The removal a server that stays up runs by itself (ARCH-33, ARCH-34): at its start and every SWEEP_INTERVAL_MS, for
// every project, what has landed goes. At its start the temporary folders of agent runs whose process was killed go too.
// A pass calls no model and starts no session: it runs Git and file removals as the project user and tells each room
// in one line what went.
import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { projectAccess } from './host-users.mjs'
import { processAlive } from './loop-control.mjs'
import { vibePrune } from './prune.mjs'
import { sweepFiles } from './chat-files.mjs'
import { webStateDir } from './web-contract.mjs'

export const SWEEP_INTERVAL_MS = 60 * 60 * 1000
// The folder of one agent run (agent-adapter.mjs) and the file in it that names the process it belongs to.
export const AGENT_FOLDER = 'gusta-agent-'
export const OWNER_FILE = 'owner.pid'
// A folder without that file was made by an earlier version: it counts as left behind once it is this old.
export const UNOWNED_KEEP_MS = 24 * 60 * 60 * 1000

// Removes the agent run folders in `dir` whose owning process no longer runs. Answers how many went. A folder that
// cannot be read or removed (another user's) stays. `deps.alive(pid)` and `deps.now` replace the process table and the clock.
export async function removeDeadFolders(dir = os.tmpdir(), deps = {}) {
  const alive = deps.alive ?? processAlive, now = deps.now ?? Date.now
  let removed = 0
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !entry.name.startsWith(AGENT_FOLDER)) continue
    const folder = path.join(dir, entry.name)
    try {
      const info = await lstat(folder)
      if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) continue
      const owner = path.join(folder, OWNER_FILE)
      const marker = await lstat(owner).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (marker) {
        if (!marker.isFile()) continue
        const pid = Number(await readFile(owner, 'utf8'))
        if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) continue
      } else if (now() - info.mtimeMs <= UNOWNED_KEEP_MS) continue
      await rm(folder, { recursive: true })
      removed += 1
    } catch { /* not this user's, or gone meanwhile */ }
  }
  return removed
}

const LABELS = { workspace: 'conversation workspaces', session: 'sessions', candidate: 'integration candidates', yammy: 'Yammy candidates', variant: 'comparison variants', records: 'run records', files: 'attached files' }
const sized = bytes => bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`

// What one pass took from a project, as the room reads it: counts by kind, the space freed and how many stay for work
// not landed. Null when nothing went.
export function sweepLine({ removed, freedBytes, keptUnlanded }) {
  const counts = Object.entries(removed).filter(([kind, count]) => kind !== 'files' && count > 0)
  const files = removed.files > 0 ? `attached files kept 7 days without use: ${removed.files}` : null
  if (!counts.length && !files) return null
  const landing = counts.length ? `Removed after landing: ${counts.map(([kind, count]) => `${LABELS[kind] ?? kind} ${count}`).join(', ')}` : null
  return `${landing ?? 'Removed '}${landing && files ? ' · ' : ''}${files ?? ''} · ${sized(freedBytes)} freed${landing ? ` · ${keptUnlanded} kept for work not landed` : ''}.`
}

// The room serializes workspace removal with incoming messages and runs it as the project user.
// vibePrune removes both landed worktrees and expired records, including records when pruning branches is off.
function removals({ services, users, env, log }) {
  async function busy(place) {
    try {
      const ids = await services.conversations.busy(place)
      if (!Array.isArray(ids)) throw new Error('unavailable')
      return ids
    } catch { log('The removal could not read busy conversations.\n'); return undefined }
  }
  return {
    async lobby() {
      const result = await sweepFiles({ folder: path.join(webStateDir(env), 'lobby', 'files'), busy: () => busy('lobby') })
      return { removed: { files: result.removed }, freedBytes: result.freedBytes, keptUnlanded: 0 }
    },
    async workspaces({ id }) {
      const swept = await services.rooms.sweepWorkspaces(id)
      return { removed: { workspace: swept.removed }, freedBytes: swept.freed, keptUnlanded: swept.kept.filter(({ why }) => why === 'ahead' || why === 'dirty').length }
    },
    async removal({ root, id }) {
      const other = await users()
      const readBusy = () => busy(`room:${id}`)
      const busyConversations = other ? await readBusy() : readBusy
      const options = { targetRoot: root, ...(busyConversations && { busyConversations }) }
      const pruned = await (other ? other.invoke('./prune.mjs', 'vibePrune', options) : vibePrune(options))
      return { removed: { ...pruned.removed, records: pruned.records ?? 0, files: pruned.files ?? 0 }, freedBytes: pruned.freedBytes, keptUnlanded: pruned.keptUnlanded }
    },
  }
}

/** @param {import('./web-contract.mjs').WebContext} context */
export async function create({ env, services, deps: injected, log = text => process.stderr.write(text) }) {
  const given = injected?.sweep ?? {}
  const users = () => (injected?.projectAccess ?? projectAccess)({ env })
  const steps = { ...removals({ services, users, env, log }), ...given }
  const timers = { set: setInterval, clear: clearInterval, ...given.timers }
  let running = null, stopped = false

  async function sweepProject(project) {
    const total = { removed: {}, freedBytes: 0, keptUnlanded: 0 }
    for (const name of ['workspaces', 'removal', 'records']) {
      if (stopped) return
      if (!steps[name]) continue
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
      try { await sweepProject(project) } catch { log(`The removal skipped project ${project.id}.\n`) }
    }
  }

  // Each user scans its own temporary directory once, even if the two directories differ.
  async function leftovers() {
    const removed = await removeDeadFolders(given.tmpdir)
    const other = await users()
    const total = removed + (other ? await other.invoke('./host-sweep.mjs', 'removeDeadFolders') : 0)
    return total
  }

  // Share the active pass with any tick that arrives before it completes, including during startup.
  async function run(starting) {
    if (starting) {
      try {
        const count = await (given.removeDeadFolders ?? leftovers)(given.tmpdir)
        if (count) log(`Removed ${count} temporary agent folder(s).\n`)
      } catch { log('Could not finish removing temporary agent folders.\n') }
    }
    if (!stopped) {
      try {
        const line = sweepLine(await steps.lobby())
        if (line) log(`${line}\n`)
      } catch { log('The removal skipped the lobby.\n') }
      await everyProject()
    }
  }

  function pass(starting = false) {
    return running ??= run(starting).catch(() => log('The removal did not run.\n')).finally(() => { running = null })
  }

  const started = pass(true)
  const timer = timers.set(() => pass(), SWEEP_INTERVAL_MS)
  timer?.unref?.()
  return { started, dispose() { stopped = true; timers.clear(timer) } }
}
