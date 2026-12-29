import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { turnProgress } from '../src/chat-frames.mjs'
import { reportIntegrated, watchTurn } from '../src/chat-progress.mjs'
import { vibeTurnPlan } from '../src/turn-plan.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

async function turn(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'gusta-turn-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const events = []
  const tracker = await watchTurn({ root, env: {}, signal: new AbortController().signal, notify: event => events.push(event), interval: 60000 })
  t.after(() => tracker.close())
  const env = { GUSTA_CHAT_PROGRESS: tracker.directory }
  const run = (options) => vibeTurnPlan({ targetRoot: root, ...options }, env)
  const snapshot = async () => { await tracker.refresh(); return events.at(-1)?.plan }
  return { root, tracker, env, run, snapshot, events }
}

test('the command in a turn gives the watcher a plan with the tasks of each step', async t => {
  const { tracker, snapshot, root } = await turn(t)
  const env = { ...process.env, GUSTA_CHAT_PROGRESS: tracker.directory }
  delete env.GUSTA_CHAT_TASK
  const { stdout } = await promisify(execFile)(process.execPath,
    [cli, 'vibe', 'turn-plan', '--step', 'a=b=T001, T002', '--step', 'Report'], { cwd: root, env })
  const plan = { steps: ['a=b', 'Report'], completed: 0, tasks: [2, 0], done: 0 }
  assert.deepEqual(JSON.parse(stdout), { schemaVersion: 1, ok: true, shown: true, plan })
  assert.deepEqual(await snapshot(), plan)
})

test('outside a turn and in a delegated session the command succeeds and writes nothing', async t => {
  const { tracker, root } = await turn(t)
  const hidden = { schemaVersion: 1, ok: true, shown: false }
  const options = { step: ['one', 'two'], targetRoot: root }
  assert.deepEqual(await vibeTurnPlan(options, {}), hidden)
  assert.deepEqual(await vibeTurnPlan(options, { GUSTA_CHAT_PROGRESS: path.join(root, 'elsewhere') }), hidden)
  assert.deepEqual(await vibeTurnPlan(options, { GUSTA_CHAT_PROGRESS: path.join(root, 'gusta-turn-gone') }), hidden)
  assert.deepEqual(await vibeTurnPlan(options, { GUSTA_CHAT_PROGRESS: tracker.directory, GUSTA_CHAT_TASK: 'T001' }), hidden)
  assert.deepEqual(await readdir(tracker.directory), [])
})

test('a plan outside its limits is refused with the limit named, and leaves the present one', async t => {
  const { run, snapshot } = await turn(t)
  await run({ step: ['one', 'two'] })
  const ids = (from, count, digits = 3) => Array.from({ length: count }, (_, index) => 'T' + String(from + index).padStart(digits, '0')).join(',')
  const long = '가'.repeat(100)
  for (const [step, message] of [
    [['alone'], /2~12/], [Array(13).fill('step'), /2~12/],
    [['a=b', 'two'], /태스크 ID 목록/], [['a=T1', 'two'], /태스크 ID 목록/], [['a=T001,', 'two'], /태스크 ID 목록/],
    [['=T001', 'two'], /1~100자/], [['a'.repeat(101), 'two'], /1~100자/], [['two\nlines', 'two'], /1~100자/],
    [['a=T001', 'b=T001'], /한 단계에만 속합니다: T001/], [['a=' + ids(1, 33), 'two'], /32개까지/],
    [Array.from({ length: 12 }, (_, index) => long + '=' + ids(index * 32, 32, 11)), /8192바이트/],
  ]) await assert.rejects(run({ step }), message, step[0])
  for (const options of [{}, { step: ['one', 'two'], finish: '1' }]) await assert.rejects(run(options), /--finish/)
  assert.deepEqual((await snapshot()).steps, ['one', 'two'])
})

test('the coordinator finishes only a step without tasks, after every step ahead of it', async t => {
  const { run, snapshot, env, tracker } = await turn(t)
  await assert.rejects(run({ finish: '1' }), /계획이 없습니다/)
  await run({ step: ['first', 'second', 'build=T001', 'last'] })
  await assert.rejects(run({ finish: '0' }), /1부터/)
  await assert.rejects(run({ finish: '5' }), /5번 단계가 없습니다/)
  await assert.rejects(run({ finish: '2' }), /2번 앞의 1번 단계가 끝나지 않았습니다/)
  await assert.rejects(run({ finish: '3' }), /태스크를 담고 있습니다/)
  assert.equal((await run({ finish: '1' })).plan.completed, 1)
  assert.equal((await run({ finish: '1' })).plan.completed, 1)
  assert.equal((await run({ finish: '2' })).plan.completed, 2)
  await assert.rejects(run({ finish: '4' }), /3번 단계가 끝나지 않았습니다/)
  await reportIntegrated('T001', env)
  assert.equal((await run({ finish: '4' })).plan.completed, 4)
  assert.equal((await snapshot()).completed, 4)
  // A step with tasks that the CLI finished succeeds without change.
  const before = await readFile(path.join(tracker.directory, 'turn-plan.json'), 'utf8')
  assert.equal((await run({ finish: '3' })).plan.completed, 4)
  assert.equal(await readFile(path.join(tracker.directory, 'turn-plan.json'), 'utf8'), before)
  // A new plan clears the finishes. What was integrated still counts.
  assert.deepEqual((await run({ step: ['build=T001', 'first', 'last'] })).plan, { steps: ['build', 'first', 'last'], completed: 1, tasks: [1, 0, 0], done: 0 })
})

test('a task whose archive cannot be read counts as not finished', async t => {
  const { run, root } = await turn(t)
  await mkdir(path.join(root, 'spec/tasks/done/T001.folder.md'), { recursive: true })
  await writeFile(path.join(root, 'spec/tasks/done/T002.done.md'), '# T002 Done\n> st:done@261220\n')
  assert.deepEqual((await run({ step: ['one=T002', 'two=T001'] })).plan, { steps: ['one', 'two'], completed: 1, tasks: [1, 1], done: 0 })
})

test('a snapshot drops invalid amounts and keeps the steps', () => {
  const plan = { steps: ['one', 'two'], completed: 1 }
  const pass = value => turnProgress({ plan: { ...plan, ...value } }).plan
  assert.deepEqual(pass({}), plan)
  assert.deepEqual(pass({ tasks: [1, 2], done: 2 }), { ...plan, tasks: [1, 2], done: 2 })
  assert.deepEqual(pass({ completed: 2, tasks: [1, 2], done: 0 }), { ...plan, completed: 2, tasks: [1, 2], done: 0 })
  for (const value of [{ tasks: [1], done: 0 }, { tasks: [1, 33], done: 0 }, { tasks: [1, -1], done: 0 }, { tasks: [1, 2], done: 3 },
    { tasks: [1, 2] }, { done: 0 }, { completed: 2, tasks: [1, 2], done: 1 }]) {
    assert.deepEqual(pass(value), { ...plan, ...(value.completed !== undefined && { completed: value.completed }) }, JSON.stringify(value))
  }
})
