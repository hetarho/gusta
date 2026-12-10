import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { finalizeIntegration, openSessionWorkspace, vibeIntegration } from '../src/integration-run.mjs'
import { integrationAttention } from '../src/integration-gate.mjs'
import { failureEvidence, failureKind } from '../src/vibe-check.mjs'
import { runPhaseGate } from '../src/loop-phase.mjs'
import { checkOutcome } from '../src/vibe-loop.mjs'

// A suite whose behavior under load is scripted from outside the candidate tree: each run appends
// what it saw (its GUSTA_RERUN) and prints what the script for that run says.
const SUITE = `import { readFileSync, appendFileSync, existsSync } from 'node:fs'
const file = process.env.SUITE_SCRIPT, runs = existsSync(file + '.runs') ? readFileSync(file + '.runs', 'utf8').split('\\n').filter(Boolean).length : 0
appendFileSync(file + '.runs', (process.env.GUSTA_RERUN ?? 'first') + ' ' + JSON.stringify(process.env.GUSTA_FAILED_TESTS ?? '') + '\\n')
const step = JSON.parse(readFileSync(file, 'utf8'))[runs] ?? 'pass'
const output = { pass: ' Test Files  3 passed (3)',
  timeout: ' FAIL  src/slow.test.ts > renders under load\\nError: Test timed out in 5000ms.\\nIf this is a long-running test, pass a timeout value as the last argument.',
  assertion: ' FAIL  src/sum.test.ts > adds\\nAssertionError: expected 3 to be 4 // Object.is equality' }[step]
console.log(output); process.exit(step === 'pass' ? 0 : 1)
`
async function project(t, script) {
  const value = await fixture(t, 0), { root, temporary } = value, file = path.join(temporary, 'suite-script.json')
  await writeFile(file, JSON.stringify(script))
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n- coord: session-ledger\n')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node tools/suite.mjs`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n')
  await mkdir(path.join(root, 'tools')); await writeFile(path.join(root, 'tools/suite.mjs'), SUITE)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  const work = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'load0001' })
  await writeFile(path.join(work.root, 'feature.txt'), 'feature\n'); await git(work.root, 'add', '.'); await git(work.root, 'commit', '-qm', 'feature')
  process.env.SUITE_SCRIPT = file
  t.after(() => { delete process.env.SUITE_SCRIPT })
  return { ...value, work: work.root, runs: async () => (await readFile(`${file}.runs`, 'utf8')).trim().split('\n') }
}

test('a gate whose tests only time out runs the command once more alone, lands on the pass and records it flaky', async (t) => {
  const { work, runs } = await project(t, ['timeout', 'pass'])
  const landed = await finalizeIntegration({ targetRoot: work, tag: 'load0001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  const [check] = landed.gate.checks
  assert.equal(check.ok, true)
  assert.deepEqual(check.flaky.map(({ kind, failedTests }) => [kind, failedTests]), [['timeout', ['FAIL  src/slow.test.ts > renders under load']]])
  // The second run knew it was a rerun and which lines failed: a project may narrow it.
  assert.deepEqual(await runs(), ['first ""', 'timeout "FAIL  src/slow.test.ts > renders under load"'])
  assert.match(checkOutcome(check), /^pass \(flaky: 1 timed-out test\(s\) passed when run again alone/)
})

test('an assertion failure is never rerun: the gate fails on the first run', async (t) => {
  const { work, runs } = await project(t, ['assertion', 'pass'])
  const failed = await finalizeIntegration({ targetRoot: work, tag: 'load0001' })
  assert.equal(failed.reason, 'integration-failed', JSON.stringify(failed))
  assert.deepEqual([failed.gate.checks[0].failure, failed.gate.checks[0].reran ?? false], ['assertion', false])
  assert.equal((await runs()).length, 1)
  assert.equal(checkOutcome(failed.gate.checks[0]), 'fail (assertion or error)')
})

test('timeouts that repeat alone fail the gate as timeouts, with a retry that needs no code change', async (t) => {
  const { work, runs, root } = await project(t, ['timeout', 'timeout', 'pass'])
  const failed = await finalizeIntegration({ targetRoot: work, tag: 'load0001' })
  assert.equal(failed.reason, 'integration-failed', JSON.stringify(failed))
  assert.deepEqual([failed.gate.checks[0].failure, failed.gate.checks[0].reran], ['timeout', true])
  assert.equal((await runs()).length, 2)
  assert.match(failed.nextAction, /^Only test timeouts failed, again when the command ran once more alone \(no assertion failed\)/)
  assert.equal(checkOutcome(failed.gate.checks[0]), 'fail (test timeouts only, again when run alone; no assertion failed)')
  const status = await vibeIntegration({ targetRoot: root, step: 'status' })
  assert.deepEqual(status.attention[0].failed, ['node tools/suite.mjs (test timeouts only)'])
  // The quiet-machine retry: an empty commit on the candidate, repair, and only the failed command runs.
  await git(failed.gate.path, 'commit', '-q', '--allow-empty', '-m', 'retry on a quiet machine')
  const repaired = await vibeIntegration({ targetRoot: failed.gate.path, step: 'repair', token: failed.gate.token })
  assert.equal(repaired.ok, true, JSON.stringify(repaired))
  const landed = await finalizeIntegration({ targetRoot: work, tag: 'load0001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.equal((await runs()).length, 3)
})

test('failure evidence: a runner\'s timeout wording is a timeout; an error or a compared value is not', () => {
  const kind = (text) => failureKind(failureEvidence(text))
  for (const text of ['Error: Test timed out in 5000ms.', 'thrown: "Exceeded timeout of 5000 ms for a test.', 'Error: Timeout of 2000ms exceeded.', 'Test timeout of 30000ms exceeded.',
    'TimeoutError: locator.click: Timeout 30000ms exceeded.', "  error: 'test timed out after 100ms'", 'E   Failed: Timeout >5.0s', 'panic: test timed out after 10m0s']) assert.equal(kind(text), 'timeout', text)
  for (const text of ['AssertionError: expected 1 to be 2', '    Expected: 2\n    Received: 1', 'TypeError: x is not a function', "  code: 'ERR_ASSERTION'", 'E   assert 1 == 2',
    'Error: Test timed out in 5000ms.\nAssertionError: expected 1 to be 2']) assert.equal(kind(text), 'assertion', text)
  assert.equal(kind('exit 1'), 'unclassified')
})

test('a phase gate that fails twice by timeouts alone is the load\'s, not a failure to repair', async (t) => {
  const { root, temporary } = await fixture(t, 0), sha = await git(root, 'rev-parse', 'HEAD')
  const run = (script) => { let call = 0; return runPhaseGate({ root, directory: path.join(temporary, `phase-${Math.random().toString(16).slice(2)}`), sha, runs: [{ command: 'suite' }], deadline: Date.now() + 60000,
    check: async (options) => { assert.equal(options.rerun, false); const step = script[call++]; return step === 'pass' ? { ok: true, exitCode: 0 } : { ok: false, exitCode: 1, status: 'failed', failure: step } } }) }
  assert.deepEqual((({ ok, outcome, timeoutOnly }) => [ok, outcome, timeoutOnly])(await run(['timeout', 'timeout'])), [false, 'timeouts', true])
  assert.deepEqual((({ ok, outcome, timeoutOnly }) => [ok, outcome, timeoutOnly])(await run(['timeout', 'pass'])), [true, 'flaky', true])
  assert.deepEqual((({ ok, outcome, timeoutOnly }) => [ok, outcome, timeoutOnly])(await run(['assertion', 'assertion'])), [false, 'fail', undefined])
  assert.deepEqual((({ ok, outcome }) => [ok, outcome])(await run(['timeout', 'assertion'])), [false, 'fail'])
})
