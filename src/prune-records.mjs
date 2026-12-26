import { lstat, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Run records under the project's Git directory (ARCH-33): loop folders, check logs, run logs and preview
// logs. They go RECORD_KEEP_MS after their work landed or, without a branch of their own, after they were
// written. Git does not date a landing, so the first run that finds a loop's branch landed writes LANDED_MARK
// into its folder and the folder's age counts from there. checks.json, timings.json, choices/, scouts/ and a
// unit's dispatch log folder are not records.
export const RECORD_KEEP_MS = 14 * 24 * 60 * 60 * 1000

export const LANDED_MARK = 'landed.json'

const AGED_LOG = /^(check-.+\.log|run-.+\.(log|json))$/
const entries = (folder) => readdir(folder, { withFileTypes: true }).catch(() => [])

// { bytes, newest }: the size of everything under `target` and its latest modification time.
async function measure(target) {
  const stat = await lstat(target)
  if (!stat.isDirectory()) return { bytes: stat.size, newest: stat.mtimeMs }
  let bytes = 0, newest = stat.mtimeMs
  for (const entry of await entries(target)) {
    const inner = await measure(path.join(target, entry.name)).catch(() => null)
    if (inner) { bytes += inner.bytes; newest = Math.max(newest, inner.newest) }
  }
  return { bytes, newest }
}

// runtime: `<git common dir>/gusta/v1` — a linked worktree shares the main clone's.
// The caller answers what only the clone knows:
//   live(tag, manifest)   whether a session of that tag still works
//   branchState(branch)   'landed' | 'missing' | anything else: it holds work not landed
//   groupActive(id)       whether the work group that writes logs/<id>.log is still open
// Returns { removed, freedBytes, keptUnlanded, pruned: [<path>] }.
export async function pruneRecords({ runtime, now = Date.now, live = async () => false, branchState = async () => 'missing', groupActive = async () => false }) {
  const result = { removed: 0, freedBytes: 0, keptUnlanded: 0, pruned: [] }
  const old = (size) => now() - size.newest > RECORD_KEEP_MS
  const drop = async (target, size) => {
    await rm(target, { recursive: true, force: true })
    result.removed++; result.freedBytes += size.bytes; result.pruned.push(target)
  }

  const loops = path.join(runtime, 'loops')
  for (const entry of await entries(loops)) {
    if (!entry.isDirectory()) continue
    const folder = path.join(loops, entry.name)
    const size = await measure(folder).catch(() => null)
    if (!size) continue
    const manifest = JSON.parse(await readFile(path.join(folder, 'loop.json'), 'utf8').catch(() => '{}'))
    // A loop in the owner's own checkout has no branch of its own: its age decides.
    const branch = manifest.sessionWorkspace?.branch ?? manifest.sessionBranch?.branch ?? null
    const mark = path.join(folder, LANDED_MARK)
    const marked = branch ? await lstat(mark).then(() => true, () => false) : false
    if (!old(size)) {
      if (!branch) continue
      if (marked) {
        // A folder dated by its landing waits out its days. Work resumed within them ends that date here,
        // so a landing inside the same days dates the folder again instead of leaving the first mark.
        if (!['landed', 'missing'].includes(await branchState(branch))) await rm(mark, { force: true })
        continue
      }
    }
    if (await live(entry.name, manifest)) continue
    if (branch) {
      if (!['landed', 'missing'].includes(await branchState(branch))) {
        // Work resumed after a landing: the next landing dates the folder again.
        if (marked) await rm(mark, { force: true })
        if (old(size)) result.keptUnlanded++
        continue
      }
      if (!marked) {
        // The mark and the folder take the injected clock's time, so the age above counts from the landing.
        const at = new Date(now())
        await writeFile(mark, `${JSON.stringify({ at: at.toISOString() })}\n`)
        await utimes(mark, at, at); await utimes(folder, at, at)
        continue
      }
    }
    await drop(folder, size)
  }

  const logs = path.join(runtime, 'logs')
  for (const entry of await entries(logs)) {
    if (!entry.isFile() || !(AGED_LOG.test(entry.name) || entry.name.endsWith('.log'))) continue
    const file = path.join(logs, entry.name)
    const size = await measure(file).catch(() => null)
    if (!size || !old(size)) continue
    if (!AGED_LOG.test(entry.name) && await groupActive(entry.name.slice(0, -'.log'.length))) continue
    await drop(file, size)
  }

  const previews = path.join(runtime, 'previews')
  const present = new Set((await entries(previews)).map((entry) => entry.name))
  for (const name of present) {
    const record = `${name.slice(0, -'.log'.length)}.json`
    // A preview that is starting holds its lock and writes the record after the log.
    if (!name.endsWith('.log') || present.has(record) || present.has(`${record}.lock`)) continue
    const file = path.join(previews, name)
    const size = await measure(file).catch(() => null)
    if (size && !(await lstat(file)).isDirectory()) await drop(file, size)
  }
  return result
}

// Git's own maintenance after a removal that freed something: stale worktree entries go and unreachable
// objects are packed when Git finds packing due. Never `--prune=now`: another session's objects without
// a reference can be in use, and `gc --auto` leaves alone what is younger than two weeks.
// git(cwd, args) is the caller's runner. Returns whether it ran.
export async function maintainClone({ root, removed, git }) {
  if (!removed) return false
  await git(root, ['worktree', 'prune'])
  await git(root, ['gc', '--auto', '--quiet'])
  return true
}
