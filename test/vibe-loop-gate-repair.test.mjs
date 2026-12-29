// A loop unit runs this file with node --test too: its own run scope must not reach the gates under test.
import './helpers/hermetic-env.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { failedGateChecks } from '../src/loop-integration.mjs'
import { openSessionWorkspace, vibeIntegration } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { runVibeCheck } from '../src/vibe-check.mjs'
import { readVerification } from '../src/vibe-brief.mjs'
import { recordTiming, timingKey } from '../src/check-cache.mjs'
import { fixture, git, archiveTask, runEnd } from './helpers/vibe-fixture.mjs'

test('only the owner queues repairable failures, even though the failed gate is waiting', () => {
  const entry = { command: 'run suite', ok: false }
  const gate = { token: 'token', owner: 'owner', phase: 'failed', candidate: 'a'.repeat(40), checks: [entry] }
  const receipt = { ok: false, reason: 'integration-failed', waiting: true, gate }
  const failed = (receipt) => failedGateChecks(receipt, 'owner')
  assert.deepEqual(failed(receipt), [entry])
  assert.deepEqual(failedGateChecks(receipt, 'peer'), [])
  for (const reason of ['waiting-agent', 'integration-owned', 'others-work']) assert.deepEqual(failed({ ...receipt, reason }), [])
  for (const fact of [{ cancelled: true }, { environment: true }, { stale: true }, { timedOut: true }, { failure: 'timeout' }, { status: 'not-run' }, { error: 'candidate preflight' }]) {
    assert.deepEqual(failed({ ...receipt, gate: { ...gate, checks: [{ ...entry, ...fact }] } }), [])
  }
})

for (const repaired of [true, 'observation']) test(`a shared gate repair runs in a new unit and reuses the original candidate worktree (fixed=${repaired})`, async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const counter = path.join(temporary, 'runs')
  const command = (id, test = '') => `node -e "require('node:fs').appendFileSync('${counter}','${id}');${test}"`
  const checks = [
    { id: 'stable', tier: 'batch', inputs: ['stable.txt'], command: command('A') },
    { id: 'broken', tier: 'batch', inputs: ['value.txt'], command: command('B', "if(require('node:fs').readFileSync('value.txt','utf8')!=='good')process.exit(1)") },
  ]
  // The task before the gate has a run:, which the repair of the gate does not take.
  const planned = path.join(root, 'spec/tasks/T001.example.md')
  await writeFile(planned, (await readFile(planned, 'utf8')).replace('touches:src/', 'touches:src/ | run:codex/sol@high'))
  await writeFile(path.join(root, 'stable.txt'), 'stable')
  await writeFile(path.join(root, 'checks.json'), JSON.stringify({ schemaVersion: 1, checks }))
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - plan: `checks.json`\n\n## chg\n- r1 261101 initial\n')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'configure checks')
  await git(root, 'branch', 'delivery')
  const options = { targetRoot: root, tag: 'fix01', provider: 'codex', maxUnits: 4, integrationWait: false, tasks: ['T001'] }
  const units = []
  const deps = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, execute: async (opt, job) => {
    const id = job.brief.taskId, work = job.workspace
    units.push(id)
    await archiveTask(work, id)
    await writeFile(path.join(work, 'value.txt'), id === 'T001' ? 'start' : 'good')
    await git(work, 'add', '-A'); await git(work, 'commit', '-qm', 'finish task')
    const agentChecks = repaired === 'observation' && id === 'T002' ? [{ id: 'repair-view', scenario: 'Observe the change', steps: ['Open the view'], expected: 'The view renders', status: 'not-run', reason: 'No observation tool' }] : []
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '', agentChecks } }
  } }
  const first = await vibeLoop(options, deps)
  assert.deepEqual([first.reason, first.continuation.kind, first.gate.pendingRepairTasks], ['gate-failed', 'run', ['T002']], JSON.stringify([first.error, first.continuation, first.integration]))
  assert.match(first.continuation.command, /--tasks T002/)
  const task = await readFile(path.join(first.cwd, 'spec/tasks/T002.fix-gate.md'), 'utf8')
  assert.ok(task.includes(checks[1].command) && !task.includes(checks[0].command))
  assert.match(task, /^> st:todo .*run:-$/m)
  assert.equal(await readFile(counter, 'utf8'), 'AB')
  const second = await vibeLoop({ ...options, tasks: ['T002'], maxUnits: 3, deadline: first.deadline }, deps)
  assert.deepEqual(units, ['T001', 'T002'], JSON.stringify([second.error, second.continuation]))
  assert.equal(second.continuation.kind, repaired === true ? 'done' : 'user', JSON.stringify([second.error, second.continuation, second.integration]))
  assert.equal(await readFile(counter, 'utf8'), 'ABB')
  const gate = second.integration.gate
  for (const field of ['token', 'base', 'deadline', 'path']) assert.equal(gate[field], first.integration.gate[field])
  assert.equal(gate.rounds.length, 2)
  assert.equal(gate.checks[0].checks[0].status, 'cached')
  assert.deepEqual(second.gate.pendingRepairTasks, [])
  if (repaired === true) {
    assert.equal(await git(root, 'show', 'delivery:value.txt'), 'good')
    return
  }
  assert.equal(second.integration.reason, 'waiting-agent')
  assert.equal(gate.agentChecks[0].id, 'repair-view')
  // A same-tag restart with nothing left to implement must still see the held gate.
  const third = await vibeLoop({ ...options, tasks: ['T002'], deadline: first.deadline }, deps)
  assert.deepEqual([third.objectiveComplete, third.continuation.kind, third.integration?.reason], [false, 'user', second.integration.reason], JSON.stringify([third.error, third.continuation]))
  assert.deepEqual(units, ['T001', 'T002'])
  assert.equal(await readFile(counter, 'utf8'), 'ABB')
  assert.equal(await git(root, 'show', 'delivery:value.txt').catch(() => ''), '')
})

// A project whose full check is one named check per file: it passes once the file says good.
const files = (...names) => names.map((name) => `${name}.txt`)
async function closing(t, names, settings = {}) {
  const { root, temporary } = await fixture(t, 1), counter = path.join(temporary, 'runs')
  const command = (name) => `node -e "const fs=require('node:fs');fs.appendFileSync('${counter}','${name}');if(fs.readFileSync('${name}.txt','utf8')!=='good')process.exit(1)"`
  await writeFile(path.join(root, 'checks.json'), JSON.stringify({ schemaVersion: 1, checks: names.map((name) => ({ id: name, tier: 'batch', inputs: files(name), command: command(name) })) }))
  for (const file of files(...names)) await writeFile(path.join(root, file), 'good')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - plan: `checks.json`\n\n## chg\n- r1 261101 initial\n')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'configure checks'); await git(root, 'branch', 'delivery')
  const units = [], work = {}, options = { targetRoot: root, tag: 'fix01', provider: 'codex', maxUnits: 9, integrationWait: false, tasks: ['T001'], ...settings }
  const deps = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, execute: async (opt, job) => {
    const id = job.brief.taskId
    units.push(id); await archiveTask(job.workspace, id)
    await work[id]?.(job.workspace)
    await writeFile(path.join(job.workspace, `${id}.log`), id)
    await git(job.workspace, 'add', '-A'); await git(job.workspace, 'commit', '-qm', `finish ${id}`)
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
  } }
  const edit = (values) => async (cwd) => { for (const [name, value] of Object.entries(values)) await writeFile(path.join(cwd, `${name}.txt`), value) }
  const rerun = (run) => vibeLoop({ ...options, tasks: run.gate.pendingRepairTasks, maxUnits: run.continuation.remainingUnits, deadline: run.deadline }, deps)
  return { root, units, work, edit, options, deps, rerun, runs: () => readFile(counter, 'utf8'), shows: (ref) => git(root, 'show', ref).catch(() => null), record: async () => (await (await openIntegration(await vibeSession({ targetRoot: root }))).read()).state }
}
const peer = async (root, tag, edit) => {
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
  await edit(session.root); await git(session.root, 'add', '-A'); await git(session.root, 'commit', '-qm', `work of ${tag}`)
  const merged = await vibeIntegration({ targetRoot: session.root, tag, step: 'merge' })
  assert.equal(merged.ok, true, JSON.stringify(merged))
  return session.root
}

for (const live of [true, false]) test(`the closing session repairs what an ended session broke, on its candidate; newer work ${live ? 'waits for the session that works' : 'is closed next'}`, async (t) => {
  const { root, units, work, edit, options, deps, runs, shows } = await closing(t, ['a', 'b'])
  const ended = await peer(root, 'peer0001', edit({ b: 'broken' }))
  assert.equal((await vibeIntegration({ targetRoot: ended, tag: 'peer0001', step: 'close' })).ok, true)
  const first = await vibeLoop(options, deps)
  assert.deepEqual([first.reason, first.continuation.kind, first.gate.pendingRepairTasks, await runs()], ['gate-failed', 'run', ['T002'], 'ab'], JSON.stringify([first.error, first.continuation, first.integration]))
  let going
  work.T002 = async (cwd) => {
    // Newer work reaches the integration branch while the repair is being made.
    going = await peer(root, 'newer001', async (dir) => { await writeFile(path.join(dir, 'newer.txt'), 'newer') })
    if (!live) await vibeIntegration({ targetRoot: going, tag: 'newer001', step: 'close' })
    await edit({ b: 'good' })(cwd)
  }
  const seen = []
  const second = await vibeLoop({ ...options, tasks: ['T002'], deadline: first.deadline }, { ...deps, check: async (opt, command) => {
    if (!seen.length) seen.push(await shows('delivery-next:b.txt'), await shows('delivery-next:newer.txt'), await git(opt.targetRoot, 'ls-files', 'newer.txt'), await shows('delivery:T001.log'))
    return runVibeCheck(opt, command)
  } })
  assert.deepEqual([second.error, second.integration.ok, units], [null, true, ['T001', 'T002']], JSON.stringify([second.continuation, second.integration]))
  assert.deepEqual(seen, ['good', 'newer', '', null], 'the repair is on the integration branch before the landing, and the candidate has no newer work')
  assert.deepEqual([await shows('delivery:b.txt'), await shows('delivery:T001.log'), await shows('delivery:newer.txt')], ['good', 'T001', live ? null : 'newer'])
  // Only the failed check ran again; a next closing is a full check of its own.
  assert.match(await runs(), live ? /^abb$/ : /^abb(ab)?$/)
})

test('repairs go on as long as each one leaves fewer failed checks', async (t) => {
  const { units, work, edit, options, deps, rerun, runs, shows } = await closing(t, ['a', 'b', 'c'])
  work.T001 = edit({ a: 'bad', b: 'bad', c: 'bad' }); work.T002 = edit({ a: 'good' }); work.T003 = edit({ b: 'good' }); work.T004 = edit({ c: 'good' })
  let run = await vibeLoop(options, deps)
  for (const task of ['T002', 'T003', 'T004']) {
    assert.deepEqual([run.reason, run.continuation.kind, run.gate.pendingRepairTasks], ['gate-failed', 'run', [task]], JSON.stringify([run.error, run.continuation, run.integration]))
    run = await rerun(run)
  }
  assert.deepEqual([run.continuation.kind, units, await runs()], ['done', ['T001', 'T002', 'T003', 'T004'], 'abcabcbcc'], JSON.stringify([run.error, run.continuation]))
  assert.equal(await shows('delivery:c.txt'), 'good')
})

test('two repairs without progress end the closing: the gate is free, land has not moved, and the summary names the check and its log', async (t) => {
  const { root, units, work, edit, options, deps, rerun, shows, record } = await closing(t, ['a'])
  work.T001 = edit({ a: 'bad' })
  const land = await git(root, 'rev-parse', 'delivery')
  const second = await rerun(await vibeLoop(options, deps))
  assert.deepEqual([second.reason, second.continuation.kind, second.gate.pendingRepairTasks], ['gate-failed', 'run', ['T003']], JSON.stringify([second.error, second.continuation, second.integration]))
  const last = await rerun(second), { gate, history } = await record()
  assert.deepEqual([last.reason, last.continuation.kind, last.gate.pendingRepairTasks, units], ['gate-failed', 'user', [], ['T001', 'T002', 'T003']], JSON.stringify([last.error, last.continuation]))
  assert.deepEqual([last.integration.ended, gate, history[0].reason, await git(root, 'rev-parse', 'delivery')], ['no-progress', null, 'closing-no-progress', land])
  assert.deepEqual([await shows('delivery-next:T001.log'), await shows('delivery-next:T002.log'), await shows('delivery-next:T003.log')], ['T001', 'T002', 'T003'])
  const [failed] = last.integration.gate.checks[0].checks, { checks } = await runEnd(last)
  assert.ok(failed.log && checks.some((line) => line.startsWith(`final gate ${failed.command}: fail`) && line.includes(`(log ${failed.log}`)), checks.join('\n'))
  assert.match(last.continuation.next, /closing ended without a landing/)
})

test('a failure no unit is left to repair frees the gate at once', async (t) => {
  const { work, edit, options, deps, record } = await closing(t, ['a'], { maxUnits: 1 })
  work.T001 = edit({ a: 'bad' })
  const run = await vibeLoop(options, deps)
  assert.deepEqual([run.integration.ended, run.gate.pendingRepairTasks, (await record()).gate], ['no-units', [], null], JSON.stringify([run.error, run.continuation, run.integration]))
})

test('a repair starts inside the closing window, where a whole new closing would not fit', async (t) => {
  const start = Date.now()
  let now = start
  const value = await closing(t, ['a'], { maxHours: 4 }), { root, units, work, edit, options, shows } = value
  const { batch } = await readVerification(root), deps = { ...value.deps, now: () => now }
  for (const command of batch) await recordTiming((await vibeSession({ targetRoot: root })).runtime, timingKey('final', command), 3600000)
  work.T001 = async (cwd) => { now = start + 1.5 * 3600000; await edit({ a: 'bad' })(cwd) }
  work.T002 = edit({ a: 'good' })
  const first = await vibeLoop(options, deps)
  assert.ok(first.reserve.ms > first.continuation.remainingMs)
  assert.deepEqual([first.continuation.kind, first.gate.pendingRepairTasks], ['run', ['T002']], JSON.stringify([first.error, first.continuation, first.integration]))
  const second = await vibeLoop({ ...options, maxHours: undefined, tasks: ['T002'], deadline: first.deadline }, deps)
  assert.deepEqual([units, second.integration?.ok, await shows('delivery:a.txt')], [['T001', 'T002'], true, 'good'], JSON.stringify([second.error, second.continuation, second.integration]))
})
