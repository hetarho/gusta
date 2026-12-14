import test from 'node:test'
import { runVibeCheck } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { readTimings, timingKey } from '../src/check-cache.mjs'
import { E2ePolicyError, NOTHING_RAN } from '../src/e2e-policy.mjs'
import { finalizeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { runPhaseGate, phaseFailures } from '../src/loop-phase.mjs'

// A project whose `playwright` is a stand-in on PATH that only records that it ran (and, when told
// to, prints what a suite prints when its tests run out of time). The policy is judged on the command
// text: a refused or skipped run must leave that record empty. No browser, no model.
const E2E = 'playwright test'
const planFile = 'verification.json'
const BEFORE = ['prototype', 'alpha', 'beta', 'undeclared']
const withStage = (arch, stage) => stage === 'undeclared' ? arch : arch.replace('\n## chg', `- ARCH-3 [o] Product stage and support scope\n  - product-stage: ${stage}\n\n## chg`)
const STAND_IN = '#!/bin/sh\necho "$@" >> "$E2E_RUNS"\nif [ "$E2E_MODE" = timeout ]; then echo " FAIL  tests/login.spec.ts > signs in"; echo "Error: Test timed out in 5000ms."; exit 1; fi\n'

async function project(t, stage, { checks, scripts, batch } = {}) {
  const context = await fixture(t, 1)
  const bin = path.join(context.temporary, 'bin'), runs = path.join(context.temporary, 'e2e-runs.txt')
  await mkdir(bin); await writeFile(runs, '')
  await writeFile(path.join(bin, 'playwright'), STAND_IN); await chmod(path.join(bin, 'playwright'), 0o755)
  let arch = withStage(context.arch, stage)
  if (checks) {
    await writeFile(path.join(context.root, planFile), JSON.stringify({ schemaVersion: 1, checks }))
    arch = arch.replace(/  - task,[\s\S]*?CI, after push: GitHub Actions\.\n/, `  - plan: \`${planFile}\`.\n`)
  }
  if (batch) arch = arch.replace('batch, before code push: `node --version`.', `batch, before code push: ${batch.map((command) => `\`${command}\``).join(', ')}.`)
  await writeFile(path.join(context.root, 'spec/ssot/ARCH.md'), arch)
  if (scripts) await writeFile(path.join(context.root, 'package.json'), JSON.stringify({ scripts }))
  await git(context.root, 'add', '-A'); await git(context.root, 'commit', '-q', '--allow-empty', '-m', `stage ${stage}`)
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, E2E_RUNS: runs }
  return { ...context, env, check: (options = {}, command) => runVibeCheck({ targetRoot: context.root, env: { ...env, ...options.env }, ...Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'env')) }, command),
    ran: async () => (await readFile(runs, 'utf8')).split('\n').filter(Boolean) }
}
const refusal = (expected) => (error) => {
  assert.ok(error instanceof E2ePolicyError, error.message)
  assert.equal(error.reason, 'e2e-policy')
  for (const [key, value] of Object.entries(expected)) assert.equal(error[key], value, key)
  return true
}
const samples = async (root) => Object.keys((await readTimings(path.join(root, '.git/gusta/v1'))).entries)
const node = (code) => `'${process.execPath}' -e '${code}'`
const counted = (name) => node(`require("fs").appendFileSync(process.env.E2E_RUNS,"${name}\\n")`)

test('outside the final gate an E2E command is refused at every stage: nothing runs, nothing is recorded', async (t) => {
  for (const stage of ['undeclared', 'beta', 'production']) {
    const { check, ran, root } = await project(t, stage)
    await assert.rejects(check({ tier: 'task' }, E2E), refusal({ stage, tier: 'task', rule: 'task', runner: 'playwright', command: E2E }))
    await assert.rejects(check({}, `npx ${E2E} tests/login.spec.ts`), refusal({ stage, tier: 'task' }), 'one affected spec is still E2E, and task is the default tier')
    for (const tier of ['unit', 'ci']) await assert.rejects(check({ tier }, E2E), refusal({ stage, tier, rule: 'task' }))
    await assert.rejects(check({ tier: 'task', allowFinal: true }, E2E), refusal({ stage }), '--allow-final is not an E2E exception')
    await assert.rejects(check({ tier: 'task' }, `node --version && ${E2E}`), refusal({ stage, pure: false }), 'mixed with other work, it is refused whole')
    await assert.rejects(check({ tier: 'task' }, E2E), new RegExp(`E2ePolicyError: E2E 검사는 task 단계에서 실행하지 않습니다 \\(제품 단계 ${stage}, 감지: playwright\\).*영향받은 단위 테스트만 실행하세요`))
    assert.deepEqual(await ran(), []); assert.deepEqual(await samples(root), [])
  }
})

test('a refusal is not a failed check: it leaves cached passes reusable, and a script is judged by its body', async (t) => {
  const { check, ran, root } = await project(t, 'beta', { scripts: { 'test:browser': E2E, verify: 'node --version && npm run test:browser', 'test:e2e': 'node --version' } })
  const unit = 'node -e "process.exit(0)"'
  const first = await check({ tier: 'task' }, unit)
  assert.deepEqual([first.ok, first.cached, first.stage, first.status, first.skipped, first.warnings, first.hint], [true, false, 'beta', undefined, undefined, undefined, undefined])
  await assert.rejects(check({ tier: 'task' }, 'npm run verify'), refusal({ runner: 'playwright', via: 'script', script: 'verify', pure: false }))
  await assert.rejects(check({ tier: 'task' }, 'npm run test:browser'), refusal({ rule: 'task', script: 'test:browser', pure: true }))
  assert.equal((await check({ tier: 'task' }, unit)).cached, true, 'the refusals did not touch the pass')
  assert.deepEqual(await samples(root), [timingKey('task', unit)], 'a refusal is not a timed run')
  // A readable script decides by its body, whatever it is called.
  assert.equal((await check({ tier: 'task' }, 'npm run test:e2e')).ok, true)
  assert.deepEqual(await ran(), [])
})

test('--heavy reproduces a failed CI E2E job only at product stage production', async (t) => {
  for (const stage of ['undeclared', 'alpha', 'beta']) {
    const { check, ran } = await project(t, stage)
    await assert.rejects(check({ tier: 'task', heavy: true }, E2E), refusal({ stage, tier: 'task', rule: 'heavy' }))
    await assert.rejects(check({ tier: 'task', heavy: true }, E2E), /--heavy 재현은 제품 단계가 production일 때만 허용합니다/)
    assert.deepEqual(await ran(), [])
  }
  const { check, ran, root } = await project(t, 'production', { batch: [`${E2E} tests/login.spec.ts`] })
  const result = await check({ tier: 'task', heavy: true }, `${E2E} tests/login.spec.ts`)
  assert.deepEqual(await samples(root), [], 'a CI reproduction is not a task-tier timing sample')
  assert.deepEqual([result.ok, result.stage, result.skipped], [true, 'production', undefined])
  assert.deepEqual(result.warnings.map(({ command, reason, rule, runner }) => [command, reason, rule, runner]), [[`${E2E} tests/login.spec.ts`, 'e2e-policy', 'reproduce', 'playwright']])
  assert.match(result.warnings[0].hint, /--heavy reproduction of a failed CI E2E job/)
  assert.deepEqual(await ran(), ['test tests/login.spec.ts'])
})

test('the final gate before production skips a purely E2E command: recorded, never passed, and the result says nothing ran', async (t) => {
  for (const stage of BEFORE) {
    const { check, ran, root } = await project(t, stage, { scripts: { e2e: `npx ${E2E}` } })
    for (const [tier, command, runner] of [['batch', E2E, 'playwright'], ['group', 'npm run e2e', 'playwright']]) {
      const result = await check({ tier }, command)
      // ok: nothing failed, so no gate repairs it. status skipped: nothing was verified either.
      assert.deepEqual([result.ok, result.exitCode, result.status, result.reason, result.cached, result.stage, result.hint], [true, 0, 'skipped', 'e2e-policy', false, stage, NOTHING_RAN], `${stage} ${tier}`)
      assert.deepEqual(result.checks.map(({ status, reason }) => [status, reason]), [['skipped', 'e2e-policy']])
      assert.deepEqual(result.skipped.map(({ command: skipped, reason, rule, runner: by }) => [skipped, reason, rule, by]), [[command, 'e2e-policy', 'stage', runner]])
      assert.match(result.skipped[0].hint, /^Skipped, not passed: .* has no automated E2E \(playwright.*\)\. Fix: remove it from the ARCH verification decision and the verification plan \(\/gusta update\)\./)
      assert.equal(/The owner declares the stage/.test(result.skipped[0].hint), stage === 'undeclared')
      assert.deepEqual([result.warnings, result.log, result.failedTests], [undefined, null, []])
    }
    // Asked again, it is skipped again: a skip is never a cached pass, a timing sample or a run.
    assert.deepEqual((({ status, cached }) => [status, cached])(await check({ tier: 'batch' }, E2E)), ['skipped', false])
    assert.deepEqual(await ran(), []); assert.deepEqual(await samples(root), [])
  }
})

test('a command that mixes E2E with other work cannot be split: it runs whole and the result warns with the fix', async (t) => {
  for (const stage of ['beta', 'undeclared']) {
    const { check, ran } = await project(t, stage, { scripts: { unit: 'node --version', e2e: E2E, check: 'npm run unit && npm run e2e' } })
    const mixed = `${counted('unit')} && ${E2E}`
    const result = await check({ tier: 'batch' }, mixed)
    assert.deepEqual([result.ok, result.status, result.skipped, result.stage], [true, undefined, undefined, stage])
    assert.deepEqual(result.warnings.map(({ command, reason, rule, runner }) => [command, reason, rule, runner]), [[mixed, 'e2e-policy', 'mixed', 'playwright']])
    assert.ok(result.warnings[0].hint.startsWith('Ran whole: this command mixes E2E (playwright) with other work and cannot be split here'), result.warnings[0].hint)
    assert.ok(result.warnings[0].hint.includes(`Fix: split E2E out of \`${mixed}\``))
    assert.deepEqual(await ran(), ['unit', 'test'])
    const again = await check({ tier: 'batch' }, mixed)
    assert.deepEqual([again.cached, again.warnings.length], [true, 1], 'a cached pass still carries the warning')
    // Through a package script: the script that mixes is the one to split.
    assert.match((await check({ tier: 'batch' }, 'npm run check')).warnings[0].hint, /mixes E2E \(playwright via script check\).*split E2E out of `npm run check`/)
  }
})

test('at production the final gate runs declared E2E with a hint, and never reruns it on a timeout-only failure', async (t) => {
  const { check, ran, root } = await project(t, 'production')
  const passed = await check({ tier: 'batch' }, E2E)
  assert.deepEqual([passed.ok, passed.stage, passed.skipped, passed.status], [true, 'production', undefined, undefined])
  assert.deepEqual(passed.warnings.map(({ rule, runner }) => [rule, runner]), [['final-gate', 'playwright']])
  assert.equal(passed.warnings[0].hint, 'E2E (playwright) ran at the final gate, but at product stage production automated E2E belongs to CI: move this command to the CI tier of the ARCH verification decision or plan (/gusta update). A timeout-only failure of it is not rerun here.')
  assert.deepEqual(await ran(), ['test'])
  assert.deepEqual(await samples(root), [timingKey('final', E2E)], 'a run that happened is measured as before')
  // Tests that only ran out of time: any other command runs once more alone, an E2E command does not.
  await writeFile(path.join(root, 'app.js'), 'export const changed = true\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'change')
  const late = await check({ tier: 'batch', env: { E2E_MODE: 'timeout' } }, E2E)
  assert.deepEqual([late.ok, late.failure, late.reran, late.flaky], [false, 'timeout', undefined, undefined])
  assert.deepEqual(await ran(), ['test', 'test'], 'one more run for the new commit, no rerun')
  const other = node('require("fs").appendFileSync(process.env.E2E_RUNS,"suite\\n");console.log("Error: Test timed out in 5000ms.");process.exit(1)')
  assert.deepEqual((({ failure, reran }) => [failure, reran])(await check({ tier: 'batch' }, other)), ['timeout', true])
  assert.deepEqual((await ran()).slice(2), ['suite', 'suite'])
})

test('a phase gate skips purely E2E commands at every stage and runs a mixed one with a warning', async (t) => {
  const phase = { tier: 'batch', phase: true, allowFinal: true, heavy: true, host: true }
  for (const stage of ['beta', 'undeclared', 'production']) {
    const { check, ran } = await project(t, stage)
    const skipped = await check(phase, E2E)
    assert.deepEqual([skipped.ok, skipped.status, skipped.stage, skipped.skipped[0].rule], [true, 'skipped', stage, 'phase'], stage)
    assert.match(skipped.skipped[0].hint, stage === 'production' ? /^Skipped, not passed: a phase gate never runs E2E \(playwright\), at any product stage\. Fix: move this command to the CI tier/ : /^Skipped, not passed: a phase gate never runs E2E \(playwright\), at any product stage\. Fix: remove it/)
    assert.deepEqual(await ran(), [])
    const mixed = `${counted('unit')} && ${E2E}`, whole = await check(phase, mixed)
    assert.deepEqual([whole.ok, whole.status, whole.warnings[0].rule], [true, undefined, stage === 'production' ? 'phase-mixed' : 'mixed'])
    if (stage === 'production') assert.match(whole.warnings[0].hint, /^Ran whole, E2E included: .*a phase gate cannot split it\. Fix: split E2E out of/)
    assert.deepEqual(await ran(), ['unit', 'test'])
  }
})

const planned = (tier) => [{ id: 'unit', tier, command: counted('unit') }, { id: 'browser', tier, command: E2E }, { id: 'build', tier, command: counted('build') }]

test('a plan run skips the E2E check with its reason and still runs the others; the skip is no pass', async (t) => {
  const { check, ran } = await project(t, 'beta', { checks: planned('batch') })
  const result = await check({ tier: 'batch' })
  assert.deepEqual([result.ok, result.exitCode, result.stage, result.cached, result.status], [true, 0, 'beta', false, undefined])
  assert.deepEqual(result.checks.map(({ id, command, status, ok, cached }) => [id, command === E2E, status, ok, cached]), [['unit', false, 'passed', true, false], ['browser', true, 'skipped', true, false], ['build', false, 'passed', true, false]])
  assert.deepEqual(result.failedCheckIds, []); assert.deepEqual(result.plan.checks, ['unit', 'browser', 'build'])
  const [skipped] = result.skipped
  assert.deepEqual([result.skipped.length, skipped.id, skipped.command, skipped.reason, skipped.rule, skipped.runner], [1, 'browser', E2E, 'e2e-policy', 'stage', 'playwright'])
  assert.equal(skipped.hint, 'Skipped, not passed: product stage beta has no automated E2E (playwright). Fix: remove it from the ARCH verification decision and the verification plan (/gusta update).')
  assert.equal(result.checks[1].hint, skipped.hint)
  assert.deepEqual(await ran(), ['unit', 'build'])
  const again = await check({ tier: 'batch' })
  assert.equal(again.cached, true, 'the receipt of the checks that ran is reused')
  assert.deepEqual(again.checks.map(({ status }) => status), ['cached', 'skipped', 'cached'])
  assert.deepEqual(await ran(), ['unit', 'build'])
})

test('a plan follows the same rules per tier and stage; a tier with nothing but E2E is refused or says nothing ran', async (t) => {
  const production = await project(t, 'production', { checks: planned('batch') })
  const ranAll = await production.check({ tier: 'batch' })
  assert.deepEqual(ranAll.checks.map(({ id, status, e2e }) => [id, status, e2e]), [['unit', 'passed', undefined], ['browser', 'passed', 'playwright'], ['build', 'passed', undefined]])
  assert.deepEqual([ranAll.skipped, ranAll.warnings.map(({ id, rule }) => [id, rule])], [undefined, [['browser', 'final-gate']]])
  assert.deepEqual(await production.ran(), ['unit', 'test', 'build'])
  // Reject the whole task plan before recording passes for unrelated commands.
  const task = await project(t, 'production', { checks: planned('task') })
  await assert.rejects(task.check({ tier: 'task' }), refusal({ stage: 'production', tier: 'task', command: E2E }))
  assert.deepEqual(await task.ran(), [])
  const only = await project(t, 'alpha', { checks: [{ id: 'smoke', tier: 'task', command: `${E2E} --grep @smoke` }, { id: 'browser', tier: 'batch', command: E2E }, { id: 'remote', tier: 'ci', command: E2E }] })
  await assert.rejects(only.check({ tier: 'task' }), refusal({ stage: 'alpha', tier: 'task', rule: 'task' }))
  const nothing = await only.check({ tier: 'batch' })
  assert.deepEqual([nothing.ok, nothing.status, nothing.reason, nothing.cached, nothing.hint], [true, 'skipped', 'e2e-policy', false, NOTHING_RAN])
  assert.deepEqual([nothing.checks.map(({ id, status }) => [id, status]), nothing.skipped.map(({ id }) => id), nothing.failedCheckIds], [[['browser', 'skipped']], ['browser'], []])
  assert.deepEqual(await only.ran(), [])
})

// The seams to the gates that receive these results (their modules belong to the loop): what this
// runner returns must neither fail a gate nor leave it retrying.
test('the shared final gate receives an all-skipped result without failing, and a mixed command with its warning', async (t) => {
  const setup = async (stage, batch) => {
    const value = await project(t, stage, { batch })
    await git(value.root, 'branch', 'delivery'); await git(value.root, 'switch', '-qc', 'feature-work')
    await writeFile(path.join(value.root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n- coord: session-ledger\n')
    await git(value.root, 'add', '-A'); await git(value.root, 'commit', '-qm', 'settings')
    const work = await openSessionWorkspace({ targetRoot: value.root, kind: 'start', tag: 'e2e00001' })
    await writeFile(path.join(work.root, 'feature.txt'), 'feature\n'); await git(work.root, 'add', '.'); await git(work.root, 'commit', '-qm', 'feature')
    return { ...value, work: work.root, finish: () => finalizeIntegration({ targetRoot: work.root, tag: 'e2e00001' }, { check: (options, command) => runVibeCheck({ ...options, env: value.env }, command) }) }
  }
  const skipped = await setup('beta', [E2E])
  const landed = await skipped.finish()
  assert.equal(landed.ok, true, JSON.stringify(landed))
  const [check] = landed.gate.checks
  assert.deepEqual([check.command, check.ok, check.status, check.reason, check.stage, check.skipped.map(({ rule }) => rule)], [E2E, true, 'skipped', 'e2e-policy', 'beta', ['stage']])
  assert.deepEqual(await skipped.ran(), [], 'the gate started no E2E')
  const mixed = await setup('alpha', [`node --version && ${E2E}`])
  const whole = await mixed.finish()
  assert.equal(whole.ok, true, JSON.stringify(whole))
  assert.deepEqual([whole.gate.checks[0].status, whole.gate.checks[0].warnings.map(({ rule }) => rule)], [undefined, ['mixed']])
  assert.deepEqual(await mixed.ran(), ['test'])
})

test('a phase gate that receives only skipped checks fails nothing and repeats nothing', async (t) => {
  const { root, temporary, env, ran } = await project(t, 'production')
  const sha = await git(root, 'rev-parse', 'HEAD'), calls = []
  const gate = (runs) => runPhaseGate({ root, directory: path.join(temporary, `phase-${calls.length}`), sha, runs, deadline: Date.now() + 60000,
    check: async (extra, command) => { calls.push(command); return runVibeCheck({ tier: 'batch', tag: 'e2e01', host: true, heavy: true, allowFinal: true, phase: true, ...extra, env }, command) } })
  const result = await gate([{ command: E2E }, { command: 'node --version' }])
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(result.round.map(({ checked }) => [checked.ok, checked.status ?? 'ran']), [[true, 'skipped'], [true, 'ran']])
  assert.deepEqual([phaseFailures(result.round), calls], [[], [E2E, 'node --version']], 'one round: nothing to run again')
  const none = await gate([{ command: E2E }])
  assert.deepEqual([none.ok, none.round[0].checked.status, phaseFailures(none.round)], [true, 'skipped', []])
  assert.deepEqual(await ran(), [])
})
