import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { GAPS_PARALLEL, GAPS_TIMEOUT_MS, taskGaps } from '../src/task-gaps.mjs'
import { commit, fixture, git, task } from './helpers/work-fixture.mjs'

const model = name => ({ model: name, efforts: ['low', 'high'], context: null })
const TOOL = { installed: true, loggedIn: true, models: ['haiku', 'sonnet', 'opus'].map(model) }
const FILES = { T001: 'first', T002: 'second', T003: 'after', T004: 'fourth', T005: 'fifth' }
const answer = id => ({ open: [{ what: `${id} order`, options: ['a', 'b'], pick: 'a', observer: 'a user' }], conflicts: [{ what: 'name', task: 'x', decision: 'y' }], narrowed: [] })
const idOf = job => path.basename(job.task).split('.')[0]

// respond: what a stand-in session does with its input; it returns the answer of its task unless told otherwise.
async function setup(t, respond = async ({ job }) => answer(idOf(job))) {
  const { root } = await fixture(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:difficulty\n')
  for (const id of ['T004', 'T005']) await writeFile(path.join(root, `spec/tasks/${id}.${FILES[id]}.md`), task(id))
  await mkdir(path.join(root, 'spec/tasks/done'), { recursive: true })
  await writeFile(path.join(root, 'spec/tasks/done/T000.old.md'), task('T000').replace('st:todo', 'st:done@261001'))
  await commit(root, 'tasks')
  const calls = []
  const deps = {
    flags: async () => ['--flag'], now: () => 5000,
    catalog: async () => buildCatalog({ claude: TOOL }, ['claude']),
    inspect: async () => ({ providers: [{ provider: 'claude', compatible: true }] }),
    execute: async input => { calls.push(input); return respond(input) },
  }
  return { root, calls, gaps: (tasks, extra = {}, injected = {}) => taskGaps({ targetRoot: root, tasks, ...extra }, { ...deps, ...injected }) }
}

test('one gap reading per task, in the order of the arguments, with its route and usage', async t => {
  let clock = 0
  const { root, calls, gaps } = await setup(t, async ({ job }) => {
    // The first task answers last.
    if (idOf(job) === 'T002') await new Promise(resolve => setTimeout(resolve, 30))
    return { ...answer(idOf(job)), usage: { input_tokens: 3, output_tokens: 4 }, ...(idOf(job) === 'T001' ? { reportedUsd: 0.03 } : {}) }
  })
  const result = await gaps(['T002', 'T001', 'T002'], {}, { now: () => clock += 10 })
  assert.deepEqual([result.schemaVersion, result.ok, Object.keys(result)], [1, true, ['schemaVersion', 'ok', 'request', 'tasks']])
  const [second, { ms, ...first }] = result.tasks
  assert.deepEqual(first, { id: 'T001', ok: true, ...answer('T001'), provider: 'claude', model: 'haiku', effort: 'high', usage: { input: 3, cacheWrite: 0, cacheRead: 0, output: 4 }, reportedUsd: 0.03 })
  assert.ok(ms > 0)
  assert.deepEqual([second.id, second.open[0].what, second.reportedUsd, result.tasks.length], ['T002', 'T002 order', undefined, 2])
  for (const { provider, model, effort, flags, job } of calls) {
    assert.deepEqual([provider, model, effort, flags], ['claude', 'haiku', 'high', ['--flag']])
    assert.deepEqual([job.role, job.workspace, job.timeoutMs, job.headlessMcp], ['gaps', root, GAPS_TIMEOUT_MS, 'isolate'])
  }
  assert.deepEqual(calls.map(({ job }) => job.task).sort(), ['spec/tasks/T001.first.md', 'spec/tasks/T002.second.md'])
  assert.equal(result.request, false)
  assert.ok(calls.every(({ job }) => !('request' in job) && !('siblings' in job)))
  assert.equal((await git(root, 'status', '--porcelain')).stdout, '')
})

test('a request file gives each reading the request and the other tasks, and its narrowed words are returned', async t => {
  const narrowed = [{ request: 'values', plan: 'datetimes', lost: 'a plain date' }]
  const { root, calls, gaps } = await setup(t, async ({ job }) => ({ ...answer(idOf(job)), narrowed }))
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'gusta-gaps-request-')), 'request.md')
  t.after(() => rm(path.dirname(file), { recursive: true, force: true }))
  await writeFile(file, '\n  Accept all values.\n\n')
  // A relative path is taken from the current directory.
  const result = await gaps(['T002', 'T001', 'T003'], { requestFile: path.relative(process.cwd(), file) })
  assert.equal(result.request, true)
  for (const task of result.tasks) assert.deepEqual([task.open, task.conflicts, task.narrowed], [answer(task.id).open, answer(task.id).conflicts, narrowed])
  assert.ok(!JSON.stringify(result).includes('Accept all'))
  const jobs = new Map(calls.map(({ job }) => [idOf(job), job]))
  assert.equal(jobs.get('T001').request, 'Accept all values.')
  assert.deepEqual(jobs.get('T001').siblings, ['spec/tasks/T002.second.md', 'spec/tasks/T003.after.md'])
  assert.equal((await gaps(['T001'], { requestFile: file, dryRun: true })).request, true)
  assert.equal((await gaps(['T001'], { dryRun: true })).request, false)
  // A list nobody asked for is not returned.
  assert.deepEqual((await gaps(['T001'])).tasks[0].narrowed, [])

  await writeFile(file, ' \n')
  for (const dryRun of [false, true]) {
    const before = calls.length
    for (const [requestFile, reason] of [[file, /비어 있습니다/], [`${file}.none`, /ENOENT/], [path.dirname(file), /EISDIR/], ['', /EISDIR/]]) {
      await assert.rejects(gaps(['T001'], { requestFile, dryRun }), error => reason.test(error.message) && error.message.includes(path.resolve(requestFile)))
    }
    await assert.rejects(gaps(['T099'], { requestFile: `${file}.none`, dryRun }), /열린 태스크가 없습니다/)
    assert.equal(calls.length, before)
  }
  assert.equal((await git(root, 'status', '--porcelain')).stdout, '')
})

test('no more than GAPS_PARALLEL readings run at once', async t => {
  let active = 0, peak = 0
  const { gaps } = await setup(t, async ({ job }) => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 100))
    active--
    return answer(idOf(job))
  })
  const all = Object.keys(FILES)
  assert.deepEqual((await gaps(all)).tasks.map(({ id }) => id), all)
  assert.ok(peak > 1 && peak <= GAPS_PARALLEL, `peak ${peak}`)
  peak = 0
  await gaps(['T001', 'T002'], { parallel: '1' })
  assert.equal(peak, 1)
})

test('a reading that fails or gives no valid answer is reported for its task and not repeated', async t => {
  const { calls, gaps } = await setup(t, async ({ job }) => {
    if (idOf(job) === 'T001') throw new Error('time is over')
    return idOf(job) === 'T002' ? { open: [] } : answer(idOf(job))
  })
  const { ok, tasks } = await gaps(['T001', 'T002', 'T003'], { timeoutMs: '1500' })
  assert.equal(ok, true)
  assert.deepEqual(tasks[0], { id: 'T001', ok: false, error: 'time is over' })
  assert.deepEqual([Object.keys(tasks[1]), tasks[1].ok], [['id', 'ok', 'error'], false])
  assert.match(tasks[1].error, /open\/conflicts/)
  assert.equal(tasks[2].ok, true)
  assert.deepEqual([calls.length, calls[0].job.timeoutMs], [3, 1500])
})

test('an ID that names no open task, no ID and a bad option are refused before any session', async t => {
  const { calls, gaps } = await setup(t)
  for (const id of ['T000', 'T099', 'T1', 'first', '../T001']) await assert.rejects(gaps(['T001', id]), error => error.message.includes(`열린 태스크가 없습니다: ${id}`))
  await assert.rejects(gaps([]), /vibe task gaps <T###>/)
  await assert.rejects(gaps(undefined), /vibe task gaps <T###>/)
  for (const extra of [{ parallel: '9' }, { parallel: '0' }, { timeoutMs: '0' }, { effort: 'most' }]) await assert.rejects(gaps(['T001'], extra), /--parallel|timeout-ms|--effort/)
  assert.equal(calls.length, 0)
})

test('a change of the checkout during a reading is named, for a failed one too, and stays', async t => {
  let during = async () => {}
  const { root, gaps } = await setup(t, async ({ job }) => { await during(); return answer(idOf(job)) })
  assert.equal((await gaps(['T001'])).tasks[0].checkoutChanged, undefined)
  during = () => writeFile(path.join(root, 'shared.txt'), 'edited\n')
  const [edited] = (await gaps(['T001'])).tasks
  assert.deepEqual([edited.ok, edited.checkoutChanged.paths], [true, ['shared.txt']])
  assert.match((await git(root, 'status', '--porcelain')).stdout, /shared\.txt/)
  during = async () => { await commit(root, 'during'); throw new Error('boom') }
  const [failed] = (await gaps(['T001'])).tasks
  assert.deepEqual([failed.ok, failed.error], [false, 'boom'])
  assert.notEqual(failed.checkoutChanged.head.before, failed.checkoutChanged.head.after)
  // The task files are found once: a task closed meanwhile does not disturb the others.
  during = () => rename(path.join(root, 'spec/tasks/T002.second.md'), path.join(root, 'spec/tasks/done/T002.second.md'))
  assert.equal((await gaps(['T001'])).tasks[0].ok, true)
})

test('--dry-run shows the route of every task and starts none; a pin wins and an effort runs exactly or is refused', async t => {
  const { calls, gaps } = await setup(t)
  const route = async extra => {
    const { modelRequests, dryRun, tasks } = await gaps(['T002', 'T001'], { dryRun: true, ...extra })
    assert.deepEqual([modelRequests, dryRun, tasks.map(({ id }) => id)], [0, true, ['T002', 'T001']])
    assert.deepEqual({ ...tasks[0], id: 'T001' }, tasks[1])
    return [tasks[0].provider, tasks[0].model, tasks[0].effort]
  }
  assert.deepEqual(await route({}), ['claude', 'haiku', 'high'])
  assert.deepEqual(await route({ provider: 'claude', effort: 'low' }), ['claude', 'haiku', 'low'])
  assert.deepEqual(await route({ model: 'opus' }), ['claude', 'opus', 'high'])
  await assert.rejects(route({ effort: 'max' }), /--effort max.*claude\/haiku의 effort는 low\|high/)
  assert.equal(calls.length, 0)
})

test('a stop ends the running readings and starts no further one', async t => {
  const stop = new AbortController()
  const { calls, gaps } = await setup(t, ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
    if (calls.length === 2) stop.abort()
  }))
  const { ok, tasks } = await gaps(['T001', 'T002', 'T003', 'T004'], { parallel: 2, signal: stop.signal })
  assert.equal(ok, false)
  assert.equal(calls.length, 2)
  assert.deepEqual(tasks.map(({ id, ok }) => [id, ok]), ['T001', 'T002', 'T003', 'T004'].map(id => [id, false]))
  assert.deepEqual(tasks.map(({ error }) => /중단/.test(error)), [false, false, true, true])
})
