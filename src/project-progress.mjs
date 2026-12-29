import { quoteFields, sections, tableRows, TASK_ID } from './spec-format.mjs'
import { declaredFiles, usualOrder } from './task-choice.mjs'
import { laneValue } from './task-graph.mjs'
import { taskHolds } from './task-holds.mjs'

// What is left of a project that no session holds, and what each session reserved (ARCH-43, ARCH-53, WEB-54), from
// what the caller read. It reads nothing itself.
// state: STATE.md. quotes: the quote line of each open task file by ID. done, landed, parked: as taskHolds takes them.
// sessions: the live session rows, a work-group attempt of this machine among them as a session at work (one row a task,
// `lane` of the attempt). reservations, unlanded: the rows of the coordination record. elsewhere: { id, files } of the
// held tasks this checkout does not list. now: ISO UTC.
export function projectProgress({ state, quotes = new Map(), done = new Set(), landed = [], parked = [], sessions = [], reservations = [], unlanded = [], elsewhere = [], now }) {
  const fields = (id) => quoteFields(quotes.get(id) ?? '')
  const map = sections(state)
  const rows = new Map(tableRows(map.get('tasks')).map(([id, title, , dep, st]) => [id, { id, title, st,
    dep: (dep ?? '').split(/[\s,]+/).filter((entry) => TASK_ID.test(entry)), lane: laneValue(fields(id).get('lane')), files: declaredFiles(fields(id).get('touches')) }]))
  const next = (map.get('next') ?? []).filter((line) => line.startsWith('- '))
  const tasks = usualOrder([...rows.keys()], next).map((id) => rows.get(id))
  // An attempt belongs to the lane it was made for: a reused task ID of another plan does not match it.
  const atWork = sessions.filter((row) => row.lane === undefined || !rows.has(row.doing) || rows.get(row.doing).lane === row.lane)
  const holds = taskHolds({ sessions: atWork, reservations, unlanded, tasks: [...tasks, ...elsewhere.map((entry) => ({ dep: [], ...entry }))], done, landed, parked, now, live: () => true })
  const lanes = new Map()
  for (const hold of holds) {
    const task = rows.get(hold.id)
    if (!task || hold.state === 'held') continue
    const listed = { id: task.id, title: task.title.slice(0, 120), state: hold.state === 'dep' ? 'waiting' : hold.state, ...(hold.state === 'files' ? { tag: hold.files[0].tag } : {}) }
    lanes.set(task.lane, [...(lanes.get(task.lane) ?? []), listed])
  }
  const ready = (list) => list.filter((task) => task.state === 'ready').length
  const listed = [...lanes].map(([lane, own]) => ({ lane, free: own.length, ready: ready(own), tasks: own })).sort((a, b) => (a.lane === null) - (b.lane === null))
  const archived = new Set(done), finished = new Set(unlanded.map((row) => row.id))
  const alive = new Set(atWork.map((row) => row.tag))
  return { remaining: rows.size, free: listed.reduce((sum, lane) => sum + lane.free, 0), ready: listed.reduce((sum, lane) => sum + lane.ready, 0), lanes: listed,
    reservations: reservations.filter((row) => alive.has(row.tag)).map((row) => {
      const reserved = [...new Set([...row.tasks, ...tasks.filter((task) => task.lane && row.lanes.includes(task.lane)).map((task) => task.id)])]
      return { tag: row.tag, reserved: reserved.length, finished: reserved.filter((id) => finished.has(id) || archived.has(id) && !rows.has(id)).length }
    }) }
}
