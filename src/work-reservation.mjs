// The reservation of a running work group (ARCH-53). While its runner lives the group is one session on the
// coordination branch: its row and its open tasks stand there under its integrationTag, so no other session takes
// them or their files, and what the others hold is read here before a unit starts. It is written from the group's
// planning checkout. Coordination never stops a group but in one case: a start that finds a part held.
import { git } from './workspace.mjs'
import { vibeSession } from './vibe-session.mjs'
import { coordFor, coordView, coordWrite, heldTasks, landedTasks, sessionActivity, assertCoordinator, hostName } from './vibe-coord.mjs'
import { applyEvent, isoMinute, isStale, readSessions, GROUP_TAG, REFRESH_MINUTES } from './coord-doc.mjs'
import { readTaskBoard } from './task-board.mjs'
import { planUnits } from './task-graph.mjs'
import { activeAttempt, scopedBoard, unitTasks } from './work-policy.mjs'
import { SkillPackageError } from './errors.mjs'

const REFRESH_MS = REFRESH_MINUTES * 60000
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
  return { ...doc, active: doc.active.map(own), reserved: doc.reserved.map(own), unlanded: doc.unlanded.map(own) }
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
// task is judged as if it started now: a lane starts as a whole, so a step inside it waits for files too.
async function judge(session, group, doc, { ids, atWork = [], now, live, landed }) {
  const tag = tagOf(group), own = ownView(doc, group), wanted = new Set(ids)
  const sessions = [...own.active, ...atWork.map((doing) => ({ tag, doing, at: now }))]
  const held = await heldTasks(session, { tag, doc: own, sessions, landed, now, live, starting: ids })
  return held.filter(({ id, reason }) => wanted.has(id) && reason !== 'landed')
    .map((hold) => hold.reason === 'unlanded' ? { ...hold, branch: doc.unlanded.find(({ id }) => id === hold.id)?.branch } : hold)
}

// The open tasks that are the group's to do. Those of the main session never are.
async function openTasks(session, group, added = []) {
  const board = await readTaskBoard({ targetRoot: session.root, inspection: session.workspace, ref: `refs/heads/${group.branch}` })
  const scope = new Set([...scopedBoard(board, group).tasks.map(({ id }) => id), ...added])
  return planUnits(board.tasks, board.doneIds).filter((unit) => !unit.mainSession).flatMap((unit) => unit.tasks)
    .filter((task) => task.st === 'todo' && scope.has(task.id))
}

// What keeps tasks of the group from starting → { holds: Map by task ID, error }. A record that cannot be read holds nothing.
export async function groupHolds(group, { atWork = [], fetch = false, added } = {}, injected = {}) {
  try {
    const session = await vibeSession({ targetRoot: group.path })
    const view = await coordView(session, { fetch, tag: tagOf(group), injected })
    if (view.error) return { holds: new Map(), error: view.error }
    const { doc } = view, own = ownView(doc, group), tag = tagOf(group)
    const others = own.active.some((row) => row.tag !== tag && row.doing !== '-') || [...own.reserved, ...own.unlanded].some((row) => row.tag !== tag)
    if (!others) return { holds: new Map(), error: view.sync.error ?? null }
    const now = isoMinute(), ids = (await openTasks(session, group, added)).map(({ id }) => id)
    const held = await judge(session, group, doc, { ids, atWork, now, live: (await liveness(session, doc, tag))(now), landed: await landedOf(session) })
    return { holds: new Map(held.map((hold) => [hold.id, hold])), error: view.sync.error ?? null }
  } catch (error) { return { holds: new Map(), error: errorText(error) } }
}
// The same for a command outside a run: every live attempt of the group is at work, and nothing is fetched.
export const holdsNow = async (group, attempts) => (await groupHolds(group, { atWork: attempts.filter((entry) => entry.group === group.id && activeAttempt(entry)).flatMap(unitTasks) })).holds

// The session of the group ends: its row and its reservation go. `session` stands in the shared Git directory, since
// the planning checkout may be gone by now.
async function release(session, tag, injected) {
  const shared = { ...session, root: session.workspace.git.commonDir }
  return coordWrite(shared, (text, { now }) => applyEvent(text, { type: 'release', tag, now }), { tag, message: `gusta ${tag}: work group end`, flush: true, injected })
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
// start() throws only when another session holds a part. Every other call reports its failure in `error`.
export function openReservation(group, { live = async () => group, now = Date.now, injected = {} } = {}) {
  const tag = tagOf(group), added = new Set()
  let error = null, session = null, ended = false, queue = Promise.resolve()
  // What the last write saw: the commit and scope it read, its tasks, when, and how often it failed since.
  let stamp = null, known = new Set(), lost = [], wroteAt = 0, failed = 0, retryAt = 0
  const report = (message) => { if (message) error = message }
  const serial = (run) => { const next = queue.then(run); queue = next.catch(() => {}); return next }

  async function look() {
    const current = await live() ?? group
    const tip = (await git(session?.workspace.git.commonDir ?? group.path, ['rev-parse', '--verify', `refs/heads/${group.branch}`])).trim()
    return { current, key: JSON.stringify([tip, current.taskScope ?? null, [...added]]) }
  }

  async function write({ first = false } = {}) {
    const { current, key } = await look()
    session = await vibeSession({ targetRoot: group.path })
    await assertCoordinator(session, 'work')
    const tasks = await openTasks(session, current, added), ids = tasks.map(({ id }) => id)
    const coord = await coordFor(session, injected)
    // What the remote has is known before the group asks for anything.
    report((await coord.store.sync()).error)
    const lives = await liveness(session, readSessions((await coord.store.read()).text), tag), landed = await landedOf(session)
    const written = await coordWrite(session, async (text, { now }) => {
      // A start makes the reservation anew: one a dead runner left does not keep its time.
      const base = first ? applyEvent(text, { type: 'unreserve', tag }).text : text
      const doc = readSessions(base), alive = lives(now)
      const held = (await judge(session, group, doc, { ids, now, live: alive, landed })).filter(({ reason }) => reason !== 'files')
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
      let next = applyEvent(base, { type: 'beat', tag, now, host: hostName(), mode: 'autopilot', doing: '-', branch: group.branch, commit: session.workspace.git.head.slice(0, 12) })
      const { released = [], text: reserved } = free.length ? applyEvent(next.text, { type: 'reserve', tag, lanes, tasks: free.map(({ id }) => id), now, live: alive }) : next
      return { text: reserved, changed: reserved !== text, released }
    }, { tag, message: `gusta ${tag}: work group ${group.id}`, publish: 'always', injected, coord })
    const { push, unpublished } = written.coordination
    if (unpublished) report(push.error ?? (push.reason === 'backoff' ? `원격 조정 브랜치에 올리지 못했습니다(${push.backoff.reason})` : null))
    known = new Set(ids); stamp = key; wroteAt = now(); failed = 0
  }
  // A failed write is tried again at the next heartbeat, then ever less often.
  const attempt = async (options) => {
    try { await write(options) } catch (problem) {
      if (problem.held) throw problem
      report(errorText(problem))
      retryAt = failed ? now() + Math.min(REFRESH_MS, 10000 * 2 ** failed) : 0
      failed += 1
    }
  }

  return {
    get error() { return error },
    start: () => serial(() => attempt({ first: true })),
    // A task the run itself adds, whatever its approved scope.
    add: (id) => { added.add(id) },
    // Called at every heartbeat. It writes for a task that is not reserved yet and for a sign of life that is due.
    tick: () => serial(async () => {
      if (ended) return
      try {
        if (failed ? now() < retryAt : now() - wroteAt < REFRESH_MS) {
          if (failed) return
          const { current, key } = await look()
          if (key === stamp) return
          if ((await openTasks(await vibeSession({ targetRoot: group.path }), current, added)).every(({ id }) => known.has(id))) { stamp = key; return }
        }
      } catch (problem) { report(errorText(problem)); return }
      await attempt()
    }),
    // What keeps the group's tasks from starting now, with the remote's record taken in.
    async holds(atWork) {
      const read = await groupHolds(await live().catch(() => null) ?? group, { atWork, fetch: true, added }, injected)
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
