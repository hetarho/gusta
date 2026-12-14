import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startWork, configureWork, claimWork, submitWork, integrateWork, finishWork, inspectWork, workBrief, workInternals } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { nextWork } from '../src/work-wait.mjs'
import { renderBrief } from '../src/spec-context.mjs'
import { E2ePolicyError } from '../src/e2e-policy.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot, transaction } from '../src/work-runtime.mjs'
import { git, commit, checks, fixture, implement, approve, providerStubs } from './helpers/work-fixture.mjs'

const E2E = 'playwright test'
const MIXED = `node --version && ${E2E}`
const refused = (tier, stage) => (error) => {
  assert.ok(error instanceof E2ePolicyError, error.stack)
  assert.deepEqual([error.reason, error.tier, error.stage, error.runner], ['e2e-policy', tier, stage, 'playwright'])
  assert.ok(error.details.some((line) => line.includes('work configure --work <name>')))
  return true
}

async function staged(t, stage) {
  const setup = await fixture(t)
  const file = path.join(setup.root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('\n## chg', `- ARCH-2 [o] Product support\n  - product-stage: ${stage}\n\n## chg`))
  await commit(setup.root, 'product stage')
  return setup
}

test('refused work configuration reserves nothing, workers keep their reviews and old background gates do not repeat', async (t) => {
  const setup = await staged(t, 'production')
  await assert.rejects(startWork({ ...setup, name: 'feature', taskVerify: [E2E] }), refused('task', 'production'))
  await assert.rejects(startWork({ ...setup, name: 'feature', verify: ['node --version', MIXED] }), refused('unit', 'production'))
  assert.deepEqual([(await inspectWork(setup)).groups.length, (await git(setup.root, 'branch', '--list', 'work/*')).stdout], [0, ''])
  const group = await startWork({ ...setup, name: 'feature', tasks: 'T001', verify: checks, groupVerify: [E2E] })
  const options = { ...setup, work: group.id }
  await assert.rejects(configureWork({ ...options, taskVerify: [E2E] }), refused('task', 'production'))
  await assert.rejects(configureWork({ ...options, verify: [MIXED] }), refused('unit', 'production'))
  const attempt = await claimWork({ ...options, task: 'T001', owner: 'worker' })
  const command = { ...setup, attempt: attempt.id }
  const current = async () => (await inspectWork(setup)).attempts.find((entry) => entry.id === attempt.id)
  await implement(attempt)
  await assert.rejects(submitWork({ ...command, verify: [E2E] }), refused('task', 'production'))
  assert.equal((await current()).status, 'doing')
  await submitWork({ ...command, verify: checks })
  await approve(setup, attempt)
  await assert.rejects(integrateWork({ ...command, verify: [E2E], autoCorrect: true }), refused('unit', 'production'))
  assert.equal((await current()).status, 'approved')

  // Simulate the configuration of a group created before this policy.
  await transaction(runtimeRoot(await inspectWorkspace(setup)), (state) => { state.groups[group.id].verify.unit = [E2E] })
  const env = await providerStubs(setup, 'throw new Error("dry run must not dispatch")')
  await assert.rejects(runWork({ ...options, dryRun: true, provider: 'codex', env }), refused('unit', 'production'))
  const next = await nextWork({ ...options, owner: 'observer', wait: 0 })
  assert.deepEqual([next.action, next.policy?.tier, next.policy?.command], ['stalled', 'unit', E2E], JSON.stringify(next))
  const [stored] = (await inspectWork(setup)).groups
  assert.deepEqual([stored.gate, stored.operation, stored.runner, (await current()).status], [undefined, undefined, undefined, 'approved'])
  await configureWork({ ...options, verify: checks })
  assert.equal((await integrateWork(command)).status, 'integrated')
})

test('a work brief uses the committed group stage and the group gate records skips and warnings without counting passes', async (t) => {
  const setup = await staged(t, 'beta')
  const group = await startWork({ ...setup, name: 'feature', tasks: 'T001', taskVerify: checks, verify: checks, groupVerify: [E2E] })
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const command = { ...setup, attempt: attempt.id }
  const arch = path.join(group.path, 'spec/ssot/ARCH.md'), text = await readFile(arch, 'utf8')
  await writeFile(arch, text.replace('beta', 'production'))
  const brief = await workBrief(command)
  assert.deepEqual(brief.verify, { stage: 'beta', task: checks, unit: checks })
  assert.match(renderBrief(brief), /## verify\n- stage: beta — no automated E2E before production/)
  await writeFile(arch, text)
  await implement(attempt)
  await submitWork(command)
  await approve(setup, attempt)
  await integrateWork(command)

  const calls = [], deps = { integration: null, check: async (line) => { calls.push(line); return { stdout: '', stderr: '' } } }
  const options = { ...setup, work: group.id }
  const empty = await finishWork(options, deps)
  assert.deepEqual([empty.verified, empty.ready.verified, empty.ready.status, empty.ready.checks, empty.ready.skipped[0].reason], [undefined, false, 'skipped', [], 'e2e-policy'])
  assert.deepEqual(calls, [])
  const partial = await finishWork({ ...options, verify: [E2E, MIXED] }, deps)
  assert.deepEqual(calls, [MIXED])
  assert.deepEqual(partial.verified.checks.map(({ command }) => command), [MIXED])
  assert.deepEqual(partial.verified.skipped.map(({ command, rule }) => [command, rule]), [[E2E, 'stage']])
  assert.match(partial.verified.warnings[0].hint, /split E2E out of/)
  const production = await finishWork(options, { ...deps, e2ePolicy: async () => ({ stage: 'production', scripts: {} }) })
  assert.deepEqual(calls, [MIXED, E2E])
  assert.match(production.verified.warnings[0].hint, /belongs to CI/)
})

test('the shared work command runner checks every command before running any and never treats heavy locking as a reproduction', async (t) => {
  const { root, initial } = await fixture(t)
  const injected = { e2ePolicy: async () => ({ stage: 'production', scripts: { smoke: E2E } }), check: () => assert.fail('no command should have run') }
  for (const tier of ['task', 'unit']) {
    await assert.rejects(workInternals.verify(root, ['node --version', 'npm run smoke'], initial, null, 500, { TIER: tier }, { heavy: true, injected }), refused(tier, 'production'))
  }
})
