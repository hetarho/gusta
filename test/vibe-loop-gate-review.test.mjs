// A loop unit runs this file with node --test too: its own run scope must not reach the gates under test.
import './helpers/hermetic-env.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { runVibeCheck } from '../src/vibe-check.mjs'
import { git } from './helpers/vibe-fixture.mjs'
import { closing } from './helpers/gate-closing.mjs'

for (const [name, answer, held] of [
  ['without a verdict', () => ({ exitCode: 1, result: null, error: 'reviewer crashed' }), 'review-missing'],
  ['with findings no unit is left to fix', () => ({ exitCode: 0, result: { verdict: 'changes_requested', summary: 'wrong', findings: [{ priority: 'P1', where: 'a.txt:1', message: 'Wrong.' }] } }), 'review-repair'],
]) test(`a closing repair ${name} reaches neither the integration branch nor land, and frees the gate; a verdict lets it land`, async (t) => {
  const { root, units, work, edit, options, deps, shows, record } = await closing(t, ['a'], { review: 'all' })
  const approved = () => ({ exitCode: 0, result: { verdict: 'approved', summary: 'fine', findings: [] } })
  let verdict = approved
  const reviewing = { ...deps, execute: (opt, job) => job.role === 'reviewer' ? verdict(job) : deps.execute(opt, job) }
  work.T001 = edit({ a: 'bad' }); work.T002 = edit({ a: 'good' })
  const land = await git(root, 'rev-parse', 'delivery'), first = await vibeLoop(options, reviewing)
  assert.deepEqual([first.reason, first.gate.pendingRepairTasks], ['gate-failed', ['T002']], JSON.stringify([first.error, first.continuation]))
  verdict = answer
  const second = await vibeLoop({ ...options, tasks: ['T002'], maxUnits: 1, deadline: first.deadline }, reviewing)
  assert.deepEqual([second.error, units, second.integration.held?.reason, second.integration.ended], [null, ['T001', 'T002'], held, 'unreviewed'], JSON.stringify([second.continuation, second.integration]))
  assert.deepEqual([await shows('delivery-next:a.txt'), await shows('delivery-next:T002.log'), await git(root, 'rev-parse', 'delivery'), (await record()).gate], ['bad', null, land, null])
  assert.notEqual(second.continuation.kind, 'done')
  verdict = approved
  const third = await vibeLoop({ ...options, tasks: held === 'review-repair' ? ['T003'] : ['T002'], maxUnits: 2 }, reviewing)
  assert.deepEqual([third.error, third.integration?.ok, await shows('delivery:a.txt'), await shows('delivery:T002.log')], [null, true, 'good', 'T002'], JSON.stringify([third.continuation, third.integration]))
})

test('the fix of what a review found in a closing repair goes with it, in the same closing', async (t) => {
  const { root, units, work, edit, options, deps, shows } = await closing(t, ['a'], { review: 'all' })
  const verdicts = [['approved', []], ['changes_requested', [{ priority: 'P1', where: 'a.txt:1', message: 'Wrong.' }]], ['approved', []]], merged = []
  const reviewing = { ...deps, execute: async (opt, job) => {
    if (job.role !== 'reviewer') { if (job.brief.taskId === 'T003') merged.push(await shows('delivery-next:T002.log')); return deps.execute(opt, job) }
    const [verdict, findings] = verdicts.shift()
    return { exitCode: 0, result: { verdict, summary: verdict, findings } }
  } }
  work.T001 = edit({ a: 'bad' }); work.T002 = edit({ a: 'good' })
  const first = await vibeLoop(options, reviewing)
  const second = await vibeLoop({ ...options, tasks: ['T002'], maxUnits: 3, deadline: first.deadline }, { ...reviewing, check: async (opt, command) => { merged.push(await shows('delivery-next:T003.log')); return runVibeCheck(opt, command) } })
  assert.deepEqual([second.error, second.integration.ok, units, second.integration.gate.token], [null, true, ['T001', 'T002', 'T003'], first.integration.gate.token], JSON.stringify([second.continuation, second.integration]))
  assert.deepEqual([merged, await shows('delivery:T002.log'), await shows('delivery:T003.log')], [[null, 'T003'], 'T002', 'T003'])
})
