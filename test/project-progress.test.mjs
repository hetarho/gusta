import assert from 'node:assert/strict'
import test from 'node:test'
import { projectProgress } from '../src/project-progress.mjs'

const NOW = '2026-10-13T07:44Z'
const state = (rows, next = '') => `# STATE\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n${rows.map(([id, st = 'todo', dep = '-', title = `Title ${id}`]) => `| ${id} | ${title} | ARCH | ${dep} | ${st} |`).join('\n')}\n\n## next\n${next}`
const quotes = (tasks) => new Map(Object.entries(tasks).map(([id, [lane, files = `src/${id}.js`]]) => [id, `st:todo | touches:${files}${lane ? ` | lane:${lane}` : ''}`]))
// One word a task: its state, and the session it waits on for files.
const listed = (progress) => progress.lanes.map((row) => [row.lane, row.tasks.map((task) => [task.id, task.state, ...(task.tag ? [task.tag] : [])].join(' '))])
const session = (tag, doing = '-') => ({ tag, doing, at: NOW })
const reserved = (tag, tasks, lanes = []) => ({ tag, at: NOW, lanes, tasks })

test('with nothing reserved and no session every open task is listed, in the usual order and by lane', () => {
  const progress = projectProgress({ now: NOW, state: state([['T001', 'todo', '-', 'x'.repeat(130)], ['T002'], ['T003', 'todo', 'T002'], ['T004', 'blocked@261101'], ['T005', 'doing@261101.gone'], ['T006', 'todo', 'T000'], ['T007']], '- gusta-implement-task T005\n'),
    quotes: quotes({ T001: [null], T002: ['core'], T003: ['core'], T004: ['web'], T005: ['web'], T006: ['core'], T007: [null] }), done: new Set(['T000']), parked: ['T007'] })
  assert.deepEqual(listed(progress), [['web', ['T005 ready', 'T004 blocked']], ['core', ['T002 ready', 'T003 waiting', 'T006 ready']], [null, ['T001 ready', 'T007 blocked']]])
  assert.deepEqual([progress.remaining, progress.free, progress.ready, progress.reservations], [7, 7, 4, []])
  assert.deepEqual(progress.lanes.map(({ lane, free, ready }) => [lane, free, ready]), [['web', 2, 1], ['core', 3, 2], [null, 2, 1]])
  assert.equal(progress.lanes[2].tasks[0].title, 'x'.repeat(120))
  assert.deepEqual(projectProgress({ now: NOW, state: state([]) }), { remaining: 0, free: 0, ready: 0, lanes: [], reservations: [] })
})

test('held and finished tasks are not listed, a file waits for a named session, and each reservation is counted', () => {
  const progress = projectProgress({ now: NOW, state: state([['T001'], ['T002'], ['T003'], ['T004'], ['T005'], ['T006']]),
    quotes: quotes({ T001: ['a'], T002: ['a'], T003: ['b'], T004: ['b', 'src/T001.js'], T005: [null, 'lib/x.js'], T006: [null] }),
    sessions: [session('aaaa', 'T001'), session('bbbb')], reservations: [reserved('aaaa', ['T001', 'T008', 'T009'], ['a']), reserved('gone', ['T003'])],
    unlanded: [{ id: 'T006', tag: 'work' }, { id: 'T009', tag: 'aaaa' }], done: new Set(['T008']), elsewhere: [{ id: 'T007', files: ['lib/'] }] })
  // T001 is at work and T002 is held with its reserved lane. The reservation of a session that is not there holds nothing.
  assert.deepEqual(listed(progress), [['b', ['T003 ready', 'T004 files aaaa']], [null, ['T005 ready']]])
  assert.deepEqual([progress.remaining, progress.free, progress.ready], [6, 3, 2])
  // T001, T008, T009 and T002 of the lane: T008 is archived and T009 waits to land.
  assert.deepEqual(progress.reservations, [{ tag: 'aaaa', reserved: 4, finished: 2 }])
})

test('a task another session holds outside this list keeps its files, and an attempt of another lane does not count', () => {
  const given = { now: NOW, state: state([['T001'], ['T002']]), quotes: quotes({ T001: ['a', 'lib/x.js'], T002: ['b'] }) }
  const progress = projectProgress({ ...given, sessions: [session('cccc', 'T009')], elsewhere: [{ id: 'T009', files: ['lib/'] }] })
  assert.deepEqual(listed(progress), [['a', ['T001 files cccc']], ['b', ['T002 ready']]])
  const attempts = projectProgress({ ...given, sessions: [{ ...session('grp', 'T001'), lane: 'old' }, { ...session('grp', 'T002'), lane: 'b' }] })
  assert.deepEqual(listed(attempts), [['a', ['T001 ready']]])
})
