import test from 'node:test'
import assert from 'node:assert/strict'
import { taskHolds } from '../src/task-holds.mjs'

const NOW = '2026-10-13T07:44Z', OLD = '2026-10-13T01:00Z'
const session = (tag, doing = '-', at = NOW) => ({ tag, doing, at })
const reserved = (tag, tasks, { at = '2026-10-13T07:00Z', lanes = [] } = {}) => ({ tag, at, lanes, tasks })
const task = (id, files = null, more = {}) => ({ id, st: 'todo', lane: '-', dep: [], files, ...more })
// One line a task: the state and what goes with it.
const holds = (input) => taskHolds({ now: NOW, ...input }).map(({ id, state, tag, how, dep, files }) => [id, state,
  ...(how ? [`${tag} ${how}`] : []), ...(dep ?? []), ...(files ?? []).map((entry) => `${entry.tag} ${entry.task} ${entry.file}`)].join(' '))

test('each open task gets one state, in the order the caller gave', () => {
  const input = {
    tag: 'aaaa', sessions: [session('aaaa', 'T001'), session('bbbb', 'T002')], reservations: [reserved('bbbb', ['T002', 'T003'])],
    unlanded: [{ id: 'T004', tag: 'cccc' }, { id: 'T011', tag: 'aaaa' }], done: ['T000'], landed: ['T005'], parked: ['T007'],
    tasks: [task('T010', ['src/x.mjs'], { dep: ['T000'] }), task('T001'), task('T002', ['src/a.mjs']), task('T003', ['src/b/']), task('T004'), task('T005'),
      task('T006', null, { st: 'blocked@261013' }), task('T007'), task('T008', ['src/a.mjs'], { dep: ['T000', 'T003', 'T010'] }), task('T009', ['src/a.mjs', 'src/b/c.mjs']), task('T011')],
  }
  assert.deepEqual(holds(input), ['T010 ready', 'T001 ready', 'T002 held bbbb claimed', 'T003 held bbbb reserved', 'T004 held cccc unlanded', 'T005 held null landed',
    'T006 blocked', 'T007 blocked', 'T008 dep T003 T010', 'T009 files bbbb T002 src/a.mjs bbbb T003 src/b/c.mjs', 'T011 ready'])
  // Without an asking session its own tasks are held too.
  assert.deepEqual(holds({ ...input, tag: undefined }).filter((line) => /T001|T011/.test(line)), ['T001 held aaaa claimed', 'T011 held aaaa unlanded'])
  // Nothing reserved and no session: only the tasks themselves count.
  assert.deepEqual(holds({ tasks: [task('T001', ['src/a.mjs']), task('T002', ['src/a.mjs'])] }), ['T001 ready', 'T002 ready'])
})

test('a task at work holds its files before a reserved one, then the earlier reservation, then the smaller tag', () => {
  const tasks = [task('T001', ['src/a.mjs']), task('T002', ['src/'])]
  const asked = (tag, sessions, reservations) => holds({ tag, tasks, sessions, reservations })
  const both = [session('aaaa'), session('bbbb')]
  const early = reserved('bbbb', ['T002'], { at: '2026-10-13T06:00Z' })
  assert.deepEqual(asked('aaaa', both, [reserved('aaaa', ['T001']), early]), ['T001 files bbbb T002 src/a.mjs', 'T002 held bbbb reserved'])
  assert.deepEqual(asked('bbbb', both, [reserved('aaaa', ['T001']), early]), ['T001 held aaaa reserved', 'T002 ready'])
  // At work beats an earlier reservation.
  const working = [session('aaaa', 'T001'), session('bbbb')]
  assert.deepEqual(asked('bbbb', working, [reserved('aaaa', ['T001']), early]), ['T001 held aaaa claimed', 'T002 files aaaa T001 src/a.mjs'])
  assert.deepEqual(asked('aaaa', working, [reserved('aaaa', ['T001']), early]), ['T001 ready', 'T002 held bbbb reserved'])
  // So does a task at work of a session with several workers, which stands on its reservation.
  const several = [{ ...reserved('aaaa', ['T001']), working: ['T001'] }, early]
  assert.deepEqual(asked('bbbb', both, several), ['T001 held aaaa claimed', 'T002 files aaaa T001 src/a.mjs'])
  assert.deepEqual(asked('bbbb', [session('aaaa', '-', OLD), session('bbbb')], several), ['T001 ready', 'T002 ready'])
  // The files it stands there with count, also for a task no planning copy here knows.
  assert.deepEqual(holds({ tag: 'bbbb', tasks: [task('T002', ['src/']), task('T009')], sessions: both, reservations: [{ ...reserved('aaaa', []), working: ['T009'], files: { T009: ['src/n.mjs'] } }, early] }),
    ['T002 files aaaa T009 src/n.mjs', 'T009 held aaaa claimed'])
  assert.deepEqual(holds({ tag: 'bbbb', tasks: [task('T002', ['src/']), task('T009')], sessions: both, reservations: [{ ...reserved('aaaa', ['T009']), files: { T009: ['src/n.mjs'] } }] }),
    ['T002 files aaaa T009 src/n.mjs', 'T009 held aaaa reserved'])
  // Equal times, and two tasks at work: the smaller tag.
  for (const [sessions, reservations] of [[both, [reserved('bbbb', ['T002']), reserved('aaaa', ['T001'])]], [[session('bbbb', 'T002'), session('aaaa', 'T001')], []]]) {
    assert.match(asked('aaaa', sessions, reservations)[0], /T001 ready/)
    assert.match(asked('bbbb', sessions, reservations)[1], /T002 files aaaa T001 src\/a\.mjs/)
  }
  // A file two sessions hold is named once, with the first holder.
  assert.deepEqual(holds({ tag: 'cccc', sessions: both, reservations: [reserved('aaaa', ['T001']), reserved('bbbb', ['T003'], { at: '2026-10-13T06:00Z' })],
    tasks: [task('T001', ['src/a.mjs']), task('T003', ['src/a.mjs']), task('T004', ['src/a.mjs'])] })[2], 'T004 files bbbb T003 src/a.mjs')
})

test('two sessions never wait for each other: a reserved task that waits for a task of another session holds no file', () => {
  const sessions = [session('aaaa'), session('bbbb')]
  const reservations = [reserved('aaaa', ['T001', 'T003'], { at: '2026-10-13T06:00Z' }), reserved('bbbb', ['T002'])]
  const asked = (tag, tasks, more = {}) => holds({ tag, sessions, reservations, tasks, ...more })
  const direct = [task('T001', ['src/a.mjs'], { dep: ['T002'] }), task('T002', ['src/a.mjs'])]
  assert.deepEqual(asked('bbbb', direct), ['T001 held aaaa reserved', 'T002 ready'])
  assert.deepEqual(asked('aaaa', direct), ['T001 dep T002', 'T002 held bbbb reserved'])
  // The same through a task of its own that waits.
  const through = [task('T001', ['src/a.mjs'], { dep: ['T003'] }), task('T003', null, { dep: ['T002'] }), task('T002', ['src/a.mjs'])]
  assert.equal(asked('bbbb', through)[2], 'T002 ready')
  // A dependency nobody else has, a finished one and a parked task leave the files where they are.
  const later = task('T002', ['src/a.mjs']), waiting = 'T002 files aaaa T001 src/a.mjs'
  assert.equal(asked('bbbb', [task('T001', ['src/a.mjs'], { dep: ['T009'] }), task('T009'), later])[2], waiting)
  assert.equal(asked('bbbb', [task('T001', ['src/a.mjs'], { dep: ['T008'] }), later], { unlanded: [{ id: 'T008', tag: 'bbbb' }] })[1], waiting)
  assert.equal(asked('bbbb', [task('T001', ['src/a.mjs']), later], { parked: ['T001'] })[1], waiting)
  // A dependency circle is lint's to report, not a loop here.
  assert.equal(asked('bbbb', [task('T001', ['src/a.mjs'], { dep: ['T003'] }), task('T003', null, { dep: ['T001'] }), later])[2], waiting)
})

test('a finished task, one without declared files, the shared records and a stale session hold no file', () => {
  const sessions = [session('aaaa'), session('bbbb')], reservations = [reserved('bbbb', ['T001'])]
  const second = (files, more = {}) => holds({ tag: 'aaaa', sessions, reservations, tasks: [task('T001', files), task('T002', ['src/a.mjs', 'spec/STATE.md'])], ...more })[1]
  assert.equal(second(['src/a.mjs']), 'T002 files bbbb T001 src/a.mjs')
  assert.equal(second(['src/a.mjs'], { unlanded: [{ id: 'T001', tag: 'bbbb' }] }), 'T002 ready')
  assert.equal(second(['src/a.mjs'], { landed: ['T001'] }), 'T002 ready')
  assert.equal(second(null), 'T002 ready')
  assert.equal(second(['spec/STATE.md', 'spec/reports/']), 'T002 ready')
  // A session that shows no sign of life, or has no row, holds nothing; its finished task still counts.
  for (const gone of [[session('aaaa')], [session('aaaa'), session('bbbb', 'T001', OLD)]]) {
    assert.deepEqual(holds({ tag: 'aaaa', sessions: gone, reservations, tasks: [task('T001', ['src/a.mjs']), task('T002', ['src/a.mjs'])] }), ['T001 ready', 'T002 ready'])
    assert.deepEqual(holds({ tag: 'aaaa', sessions: gone, unlanded: [{ id: 'T001', tag: 'bbbb' }], tasks: [task('T001')] }), ['T001 held bbbb unlanded'])
  }
  // The caller may know better who is alive.
  assert.equal(second(['src/a.mjs'], { sessions: [session('aaaa'), session('bbbb', '-', OLD)], live: () => true }), 'T002 files bbbb T001 src/a.mjs')
})

test('a task added to a reserved lane is held with it, and a listed task counts before the lane name', () => {
  const sessions = [session('aaaa'), session('bbbb')], tasks = [task('T001', null, { lane: 'core' }), task('T002', ['src/a.mjs'], { lane: 'core' }), task('T003', ['src/a.mjs'])]
  const reservations = [reserved('bbbb', ['T001'], { lanes: ['core'] })]
  assert.deepEqual(holds({ tag: 'aaaa', sessions, reservations, tasks }), ['T001 held bbbb reserved', 'T002 held bbbb reserved', 'T003 files bbbb T002 src/a.mjs'])
  // aaaa lost T001 to bbbb and kept the name of the lane.
  const shared = [reserved('aaaa', [], { lanes: ['core'], at: '2026-10-13T06:00Z' }), ...reservations]
  assert.deepEqual(holds({ tag: 'bbbb', sessions, reservations: shared, tasks }).slice(0, 2), ['T001 ready', 'T002 held aaaa reserved'])
  assert.deepEqual(holds({ tag: 'aaaa', sessions, reservations: shared, tasks }).slice(0, 2), ['T001 held bbbb reserved', 'T002 ready'])
  // What a session finished itself is not held from it by a later reservation of the lane.
  assert.equal(holds({ tag: 'aaaa', sessions, reservations, unlanded: [{ id: 'T002', tag: 'aaaa' }], tasks })[1], 'T002 ready')
})
