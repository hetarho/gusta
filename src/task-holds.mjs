// Which open tasks are free for a session and what the others wait for (ARCH-53). Text and files are
// the caller's to read: everything here is data in, data out.
import { isStale } from './coord-doc.mjs'
import { sharedFiles } from './task-choice.mjs'
import { laneValue } from './task-graph.mjs'

// How often a run that has only waiting tasks left looks at the coordination branch again.
export const HOLD_WAIT = { pollMs: 60000 }

// Holds rank by these: a task at work before a reserved one, the earlier reservation, then the tag.
const AT_WORK = 0, RESERVED = 1, FREE = 2
const before = (a, b) => a.rank - b.rank || (a.at < b.at ? -1 : a.at > b.at ? 1 : a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)

// tag: the asking session, whose own holds do not stop it; without one, every hold counts.
// sessions, reservations, unlanded: the rows of readSessions; `working` of a reservation is at work like `doing` of a
// session, and its `files` come before what `tasks` says of its tasks. tasks: the open tasks in the usual order,
// { id, st, lane, dep: IDs, files: declared files or null }. done, landed, parked: IDs archived here,
// archived on land, and named by an entry that waits for the owner or for outside work.
// → per task, in the same order, the first that applies:
//   { id, state: 'held', tag, how }   how: claimed, unlanded, landed (tag null) or reserved
//   { id, state: 'blocked' }
//   { id, state: 'dep', dep }         every unmet dependency
//   { id, state: 'files', files }     { tag, task, file } for each file, with its first holder
//   { id, state: 'ready' }
export function taskHolds({ tag = null, sessions = [], reservations = [], unlanded = [], tasks = [], done = [], landed = [], parked = [], now, live = (row) => !isStale(row, now) }) {
  const [isDone, onLand, isParked] = [done, landed, parked].map((ids) => new Set(ids))
  const open = new Map(tasks.map((task) => [task.id, task]))
  const alive = sessions.filter((row) => row.tag === tag || live(row))
  const standing = reservations.filter((row) => row.tag === tag || alive.some((session) => session.tag === row.tag))

  // The one session at work on a task: the asking one when it is, else the smaller tag.
  const worker = (id) => [...alive.filter((row) => row.doing === id), ...standing.filter((row) => row.working?.includes(id))].map((row) => ({ tag: row.tag, rank: AT_WORK, at: '', files: row.files?.[id] }))
    .sort((a, b) => (b.tag === tag) - (a.tag === tag) || before(a, b))[0]
  // The one session that reserved it. Its ID in a row comes before the name of its lane: a session that
  // lost a task to another keeps the lane's name.
  const reserver = (id) => {
    const lane = laneValue(open.get(id)?.lane)
    const byName = standing.filter((row) => row.tasks.includes(id))
    return (byName.length ? byName : standing.filter((row) => lane && row.lanes.includes(lane)))
      .map((row) => ({ tag: row.tag, rank: RESERVED, at: row.at, files: row.files?.[id] })).sort(before)[0]
  }
  const finished = (id) => isDone.has(id) || onLand.has(id) || unlanded.some((row) => row.id === id)
  // Who has it unfinished. A finished task that a session took up again is at work.
  const holder = (id) => worker(id) ?? (finished(id) ? undefined : reserver(id))
  const unmet = (id) => (open.get(id)?.dep ?? []).filter((dep) => !isDone.has(dep))
  // Whether a session's task waits, through its own tasks too, for an unfinished task of another session.
  const waitsForOther = (id, owner, seen = new Set([id])) => unmet(id).some((dep) => {
    if (seen.has(dep)) return false
    seen.add(dep)
    const other = holder(dep)
    return (other && other.tag !== owner) || (!finished(dep) && waitsForOther(dep, owner, seen))
  })

  const holders = new Map(tasks.map(({ id }) => [id, holder(id)]))
  // The tasks of the other sessions that hold their files, the first holder first.
  const holding = tasks.flatMap(({ id, files: declared }) => {
    const hold = holders.get(id), files = hold?.files ?? declared
    if (!hold || hold.tag === tag || !files?.length || (hold.rank === RESERVED && waitsForOther(id, hold.tag))) return []
    return [{ ...hold, task: id, files }]
  }).sort(before)

  const heldBy = (id) => {
    const work = worker(id)
    if (work) return work.tag === tag ? null : { tag: work.tag, how: 'claimed' }
    const row = unlanded.find((entry) => entry.id === id && entry.tag !== tag)
    if (row) return { tag: row.tag, how: 'unlanded' }
    if (onLand.has(id)) return { tag: null, how: 'landed' }
    const reserved = holder(id)
    return reserved && reserved.tag !== tag ? { tag: reserved.tag, how: 'reserved' } : null
  }
  const waitedFiles = ({ id, files }) => {
    // Not held by another session here: what holds it is the asking session, or nobody.
    const mine = holders.get(id) ?? { rank: FREE }
    const waited = new Map()
    for (const hold of holding.filter((entry) => before(entry, mine) < 0)) {
      for (const file of sharedFiles(files, hold.files)) if (!waited.has(file)) waited.set(file, { tag: hold.tag, task: hold.task, file })
    }
    return [...waited.values()]
  }
  return tasks.map((task) => {
    const { id } = task, held = heldBy(id)
    if (held) return { id, state: 'held', ...held }
    if (task.st?.startsWith('blocked') || isParked.has(id)) return { id, state: 'blocked' }
    const dep = unmet(id)
    if (dep.length) return { id, state: 'dep', dep }
    const files = waitedFiles(task)
    return files.length ? { id, state: 'files', files } : { id, state: 'ready' }
  })
}
