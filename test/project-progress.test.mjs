import assert from 'node:assert/strict'
import test from 'node:test'
import { projectProgress } from '../src/project-progress.mjs'

const state = (...rows) => `# STATE\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n${rows.map(([id, st, title = `Title ${id}`]) => `| ${id} | ${title} | ARCH | - | ${st} |`).join('\n')}\n\n## next\n`
const quotes = (lanes) => new Map(Object.entries(lanes).map(([id, lane]) => [id, `st:todo | touches:src/${lane ? ` | lane:${lane}` : ''}`]))
const states = (progress) => progress.lanes.map((row) => [row.lane, row.state])

test('a lane counts its open and its done tasks, and tasks without a lane share one last row without a share', () => {
  const progress = projectProgress({ state: state(['T001', 'todo', 'x'.repeat(130)], ['T002', 'todo'], ['T003', 'todo'], ['T004', 'todo'], ['T005', 'todo']),
    // T003 has no lane and T005 no file. T002 is open and archived at once: open.
    quotes: quotes({ T001: '-', T002: 'core', T003: null, T004: 'web' }), done: quotes({ T000: 'core', T002: 'core', T006: 'core', T007: '-', T008: 'finished' }) })
  assert.deepEqual(progress, { remaining: 5, lanes: [
    { lane: 'core', state: 'waiting', done: 2, total: 3, left: 1, tasks: [{ id: 'T002', title: 'Title T002', state: 'waiting' }] },
    { lane: 'web', state: 'waiting', done: 0, total: 1, left: 1, tasks: [{ id: 'T004', title: 'Title T004', state: 'waiting' }] },
    { lane: null, state: 'waiting', done: null, total: null, left: 3, tasks: [{ id: 'T001', title: 'x'.repeat(120), state: 'waiting' }, { id: 'T003', title: 'Title T003', state: 'waiting' }, { id: 'T005', title: 'Title T005', state: 'waiting' }] },
  ], working: 0, waiting: 2 })
  assert.deepEqual(projectProgress({ state: state() }), { remaining: 0, lanes: [], working: 0, waiting: 0 })
})

test('the state of a lane is the first of blocked, review and working that holds, and a doing row without a live claim waits', () => {
  const tasks = state(['T001', 'todo'], ['T002', 'blocked@261101'], ['T003', 'todo'], ['T004', 'todo'], ['T005', 'todo'], ['T006', 'doing@261101.gone'], ['T007', 'todo'])
  const lanes = quotes({ T001: 'a', T002: 'a', T003: 'b', T004: 'b', T005: 'c', T006: 'd', T007: 'e' })
  const attempts = [{ taskId: 'T001', lane: 'a', status: 'ready' }, { taskId: 'T003', tasks: ['T003'], lane: 'b', status: 'reviewing' }]
  const progress = projectProgress({ state: tasks, quotes: lanes, claims: ['T001', 'T004', 'T005'], attempts })
  assert.deepEqual(states(progress), [['a', 'blocked'], ['b', 'review'], ['c', 'working'], ['d', 'waiting'], ['e', 'waiting']])
  assert.deepEqual(progress.lanes.flatMap((row) => row.tasks.map((task) => task.state)), ['review', 'blocked', 'review', 'working', 'working', 'waiting', 'waiting'])
  assert.deepEqual([progress.working, progress.waiting], [1, 2])
})

test('a busy attempt is work on its current task; an approved one and one of another lane say nothing', () => {
  const tasks = state(['T001', 'todo'], ['T002', 'todo'], ['T003', 'todo'], ['T004', 'todo'])
  const at = (...attempts) => projectProgress({ state: tasks, quotes: quotes({ T001: 'a', T002: 'a', T003: 'b', T004: null }), attempts })
  const busy = at({ taskId: 'T002', tasks: ['T001', 'T002'], lane: 'a', status: 'doing' }, { taskId: 'T004', status: 'verifying' })
  assert.deepEqual([states(busy), busy.lanes[0].tasks.map((task) => task.state)], [[['a', 'working'], ['b', 'waiting'], [null, 'working']], ['waiting', 'working']])
  // The row without a lane is no lane: it is not counted.
  assert.deepEqual([busy.working, busy.waiting], [1, 1])
  assert.deepEqual(states(at({ taskId: 'T001', lane: 'a', status: 'approved' }, { taskId: 'T003', lane: 'old', status: 'ready' }, { taskId: 'T002', lane: 'a', status: 'changes_requested' })), [['a', 'waiting'], ['b', 'waiting'], [null, 'waiting']])
})
