import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { failedGateChecks } from '../src/loop-integration.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'

test('only the owner queues repairable failures, even though the failed gate is waiting', () => {
  const entry = { command: 'run suite', ok: false }
  const gate = { token: 'token', owner: 'owner', phase: 'failed', candidate: 'a'.repeat(40), checks: [entry] }
  const receipt = { ok: false, reason: 'integration-failed', waiting: true, gate }
  const failed = (receipt) => failedGateChecks(receipt, 'owner')
  assert.deepEqual(failed(receipt), [entry])
  assert.deepEqual(failedGateChecks(receipt, 'peer'), [])
  for (const reason of ['waiting-agent', 'integration-owned', 'sessions-working']) assert.deepEqual(failed({ ...receipt, reason }), [])
  for (const fact of [{ cancelled: true }, { environment: true }, { stale: true }, { timedOut: true }, { failure: 'timeout' }, { status: 'not-run' }, { error: 'candidate preflight' }]) {
    assert.deepEqual(failed({ ...receipt, gate: { ...gate, checks: [{ ...entry, ...fact }] } }), [])
  }
})

for (const repaired of [true, false, 'observation']) test(`a shared gate repair runs in a new unit and reuses the original candidate worktree (fixed=${repaired})`, async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const counter = path.join(temporary, 'runs')
  const command = (id, test = '') => `node -e "require('node:fs').appendFileSync('${counter}','${id}');${test}"`
  const checks = [
    { id: 'stable', tier: 'batch', inputs: ['stable.txt'], command: command('A') },
    { id: 'broken', tier: 'batch', inputs: ['value.txt'], command: command('B', "if(require('node:fs').readFileSync('value.txt','utf8')!=='good')process.exit(1)") },
  ]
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
    await writeFile(path.join(work, 'value.txt'), id === 'T001' ? 'start' : repaired ? 'good' : 'still broken')
    await git(work, 'add', '-A'); await git(work, 'commit', '-qm', 'finish task')
    const agentChecks = repaired === 'observation' && id === 'T002' ? [{ id: 'repair-view', scenario: 'Observe the change', steps: ['Open the view'], expected: 'The view renders', status: 'not-run', reason: 'No observation tool' }] : []
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '', agentChecks } }
  } }
  const first = await vibeLoop(options, deps)
  assert.deepEqual([first.reason, first.continuation.kind, first.gate.pendingRepairTasks], ['gate-failed', 'run', ['T002']], JSON.stringify([first.error, first.continuation, first.integration]))
  assert.match(first.continuation.command, /--tasks T002/)
  const task = await readFile(path.join(first.cwd, 'spec/tasks/T002.fix-gate.md'), 'utf8')
  assert.ok(task.includes(checks[1].command) && !task.includes(checks[0].command))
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
  if (repaired === 'observation') {
    assert.equal(second.integration.reason, 'waiting-agent')
    assert.equal(gate.agentChecks[0].id, 'repair-view')
  } else {
    assert.match(second.continuation.next, /failed again after one repair/)
    assert.equal(second.continuation.command, undefined)
  }
  // A same-tag restart with nothing left to implement must still see the held or failed gate.
  const third = await vibeLoop({ ...options, tasks: ['T002'], deadline: first.deadline }, deps)
  assert.deepEqual([third.objectiveComplete, third.continuation.kind, third.integration?.reason], [false, 'user', second.integration.reason], JSON.stringify([third.error, third.continuation]))
  assert.deepEqual(units, ['T001', 'T002'])
  assert.equal(await readFile(counter, 'utf8'), 'ABB')
  assert.equal(await git(root, 'show', 'delivery:value.txt').catch(() => ''), '')
})
