import { quoteFields, sections, tableRows } from './spec-format.mjs'
import { laneValue } from './task-graph.mjs'
import { unitTasks, workerBusy } from './work-policy.mjs'

// What is left of a project and the state of each lane (ARCH-43, WEB-54), from texts the caller read. It reads nothing itself.
// state: STATE.md. quotes: the quote line of each open task file by ID. done: the same of tasks/done.
// claims: the tasks live sessions hold. attempts: the work-group attempts of this machine, the busy ones with a live worker only.
// The states of a lane and of its tasks are the same four. A `doing` row alone is not work: its session may be gone.
export function projectProgress({ state, quotes = new Map(), done = new Map(), claims = [], attempts = [] }) {
  const laneOf = (quote) => laneValue(quoteFields(quote ?? '').get('lane'))
  const open = tableRows(sections(state).get('tasks')).map(([id, title, , , st]) => ({ id, title, st, lane: laneOf(quotes.get(id)) }))
  const isOpen = new Set(open.map(({ id }) => id)), lanes = new Map()
  for (const task of open) lanes.set(task.lane, [...(lanes.get(task.lane) ?? []), task])
  const finished = new Map()
  for (const [id, quote] of done) if (!isOpen.has(id)) finished.set(laneOf(quote), (finished.get(laneOf(quote)) ?? 0) + 1)
  // An attempt belongs to the lane it was made for: a reused task ID or lane name of another plan does not match both.
  const held = (task, ids, wanted) => attempts.some((attempt) => wanted(attempt) && (attempt.lane ?? null) === task.lane && ids(attempt).includes(task.id))
  const claimed = new Set(claims)
  const stateOf = (task) => task.st?.startsWith('blocked') ? 'blocked' : held(task, unitTasks, (attempt) => ['ready', 'reviewing'].includes(attempt.status)) ? 'review'
    : claimed.has(task.id) || held(task, (attempt) => [attempt.taskId], workerBusy) ? 'working' : 'waiting'
  const rows = [...lanes].map(([lane, own]) => {
    const tasks = own.map((task) => ({ id: task.id, title: task.title.slice(0, 120), state: stateOf(task) }))
    const count = lane === null ? null : finished.get(lane) ?? 0
    return { lane, state: ['blocked', 'review', 'working'].find((name) => tasks.some((task) => task.state === name)) ?? 'waiting',
      done: count, total: lane === null ? null : count + tasks.length, left: tasks.length, tasks }
  }).sort((a, b) => (a.lane === null) - (b.lane === null))
  const counted = (name) => rows.filter((row) => row.lane !== null && row.state === name).length
  return { remaining: open.length, lanes: rows, working: counted('working'), waiting: counted('waiting') }
}
