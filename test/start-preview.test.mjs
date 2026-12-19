import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { compactStatus, compactPlan } from '../src/start-preview.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeStatus } from '../src/vibe.mjs'
import { fixture, execute, git } from './helpers/vibe-fixture.mjs'

test('compact status preserves eligibility, flags and ordered task fields with no duplicate ID lists', () => {
  const status = {
    remaining: [
      { id: 'T001', title: 'One | 한글', dep: '-', st: 'todo', run: 'codex/demo@high' },
      { id: 'T002', title: 'Two', dep: 'T001', st: 'todo' },
      { id: 'T003', title: 'Three', dep: '-', st: 'doing@261001.ab' },
      { id: 'T004', title: 'Four', dep: '-', st: 'blocked@261001' },
    ],
    runnable: ['T003'], counts: { inbox: 7, remaining: 4 },
    implementation: { todo: ['T001','T002'], blocked: ['T004'], resume: ['T003'], explore: [{id:'T002', timebox:'1h'}] },
    attention: [{ command: 'check' }], held: [{ id: 'T001', reason: 'claimed' }], planAhead: 'plan',
    coordination: { error: 'offline' }, issues: [{ id: 'T004' }], others: [{ pushed: false }],
  }
  const input = structuredClone(status)
  const preview = compactStatus(input)
  assert.deepEqual(input, status)
  assert.deepEqual(preview.remaining.columns, ['id', 'title', 'dep', 'st', 'runnable', 'run'])
  assert.deepEqual(preview.remaining.rows.map(([id, title, dep, st, , run]) => ({ id, title, dep, st, ...(run ? { run } : {}) })), status.remaining)
  assert.deepEqual(preview.remaining.rows.filter(row => row[4]).map(row => row[0]), status.runnable)
  assert.deepEqual(preview.remaining.rows.filter(row => row[3] === 'todo').map(row => row[0]), status.implementation.todo)
  assert.deepEqual(preview.counts, { inbox: 7, remaining: 4, runnable: 1, todo: 2 })
  assert.deepEqual({ ...preview.implementation, todo: status.implementation.todo }, status.implementation)
  for (const key of ['attention', 'held', 'planAhead', 'coordination', 'issues', 'others']) assert.deepEqual(preview[key], status[key])
  for (const unusual of [{ route: 'architecture' }, { ...status, remaining: [{ id: 'T001' }] }, { ...status, remaining: [...status.remaining, status.remaining[0]] }]) {
    assert.deepEqual(compactStatus(unusual), unusual)
  }
})

test('compact routing only combines adjacent identical choices and preserves skipped reasons', () => {
  const choice = { recommended: null, run: 'codex', source: 'default' }
  const plan = { routing: [
    { task: 'T003', ...choice }, { task: 'T001', ...choice },
    { task: 'T002', ...choice, skipped: [{reason: 'rate-limit'}] },
    { task: 'T004', ...choice, skipped: [{reason: 'usage-limit'}] },
    { task: 'T005', ...choice }, { task: 'T006', ...choice, recommended: 'codex' },
  ], notification: { transport: 'command', userDelivery: 'unconfirmed', externalDelivered: false, directory: 'events', terminalEvent: 'event' },
    launch: { command: 'start', wait: 'block' }, manifest: 'loop.json', stopFile: 'STOP', directory: 'runtime', modelRequests: 0 }
  const preview = compactPlan(plan)
  assert.deepEqual(preview.routing.map(r => r.tasks), [['T003','T001'], ['T002'], ['T004'], ['T005'], ['T006']])
  assert.deepEqual(preview.routing.flatMap(({ tasks, ...route }) => tasks.map(task => ({ task, ...route }))), plan.routing)
  assert.deepEqual(preview.launch, plan.launch)
  assert.deepEqual(preview.notification, { transport: 'command', userDelivery: 'unconfirmed', externalDelivered: false })
  assert.equal(preview.directory, plan.directory)
  assert.ok(!('stopFile' in preview || 'manifest' in preview))
  const failed = { ok: false, reason: 'needs-init', modelRequests: 0 }
  assert.deepEqual(compactPlan(failed), failed)
})

test('a loop preview shares its initial STATE but the next view sees edits', async t => {
  const { root, state } = await fixture(t, 1)
  const opts = { tag: 'ab', targetRoot: root, dryRun: true, provider: 'codex' }
  let snapshot
  const titles = []
  const status = async (options, deps) => {
    snapshot ??= deps
    await writeFile(path.join(root, 'spec/STATE.md'), state.replace('| example |', '| updated |'))
    const view = await vibeStatus(options, deps)
    titles.push(view.remaining[0].title)
    return view
  }
  await vibeLoop(opts, { status })
  await vibeLoop(opts, { status })
  assert.deepEqual(titles, ['example', 'updated'])
  const latest = await vibeStatus({ targetRoot: root }, snapshot)
  assert.equal(latest.remaining[0].title, 'updated')
})

test('one preview uses a single limit snapshot, and a new preview takes a fresh one', async t => {
  const { root } = await fixture(t)
  let reads = 0
  const opts = { tag: 'ab', targetRoot: root, dryRun: true, provider: 'codex' }
  const deps = { status: async () => ({ remaining: [
    { id: 'T001', run: 'codex/first@high' }, { id: 'T002' }, { id: 'T001', run: 'codex/last@high' },
  ] }), readLimits: async () => { reads++; return { entries: [] } } }
  const plan = await vibeLoop(opts, deps)
  assert.equal(reads, 1)
  assert.deepEqual(plan.routing.map(r => r.recommended), ['codex/first@high', null, 'codex/first@high'])
  const selected = await vibeLoop({ ...opts, tasks: 'T002' }, deps)
  assert.deepEqual(selected.routing.map(r => r.task), ['T002'])
  assert.equal(reads, 2)
})

test('CLI compact views are opt-in and cannot start a loop or alter the launch command', async t => {
  const { root, initial } = await fixture(t, 16)
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const call = async (args, code = 0) => {
    const result = await execute(process.execPath, [cli, 'vibe', ...args, '--target', root, '--json']).catch(error => error)
    assert.equal(result.code ?? 0, code, result.stderr)
    return JSON.parse(result.stdout)
  }
  const status = ['status', '--no-fetch', '--tag', 'ab']
  const full = await call(status)
  const view = await call([...status, '--compact'])
  assert.deepEqual(view, compactStatus(full))
  assert.ok(JSON.stringify(view).length < JSON.stringify(full).length)
  const loop = ['loop', '--tag', 'ab', '--dry-run', '--provider', 'codex']
  const plan = await call(loop)
  const preview = await call([...loop, '--compact'])
  assert.equal(preview.modelRequests, 0)
  assert.deepEqual(preview.launch, plan.launch)
  assert.deepEqual(preview.routing[0].tasks, full.runnable)
  assert.deepEqual(preview.verify, plan.verify)
  assert.ok(JSON.stringify(preview).length < JSON.stringify(plan).length)
  assert.equal((await call(['loop', '--tag', 'ab', '--dry-run', '--compact'], 1)).reason, 'needs-init')
  assert.match((await call(['loop', '--tag', 'ab', '--compact'], 1)).error, /--dry-run/)
  assert.match((await call([...status, '--compact', '--section', 'summary'], 1)).error, /--section/)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), initial)
  assert.equal(await git(root, 'status', '--porcelain'), '')
})
