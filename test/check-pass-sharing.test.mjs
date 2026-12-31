import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { checkEnvironment, fingerprintVerificationCheck, parseVerificationPlan } from '../src/verification-plan.mjs'
import { runCheck } from '../src/vibe-check.mjs'

const probe = 'node -e "const e=process.env; console.log(JSON.stringify([e.GUSTA_DIFF_BASE,e.EXTRA_PROBE,e.DECLARED_PROBE]))"'
const plan = (env, command = probe) => ({ schemaVersion: 1, checks: [{ id: 'probe', tier: 'task', command, inputs: ['input'], env }] })

test('environment names are normalized and only effective stable values count', async () => {
  for (const env of [null, 'A', ['1A'], ['A-B'], [42]]) assert.throws(() => parseVerificationPlan(plan(env)), /\.env/)
  const parsed = parseVerificationPlan(plan(['Z', '_A1', 'Z']))
  assert.deepEqual(parsed.checks[0].env, ['Z', '_A1'])
  const env = { LC_ALL: 'C', TERM: 'x', TMP: 'tmp', Z: 'yes', GUSTA_RERUN: 'timeout', GUSTA_FAILED_TESTS: 'a' }
  assert.deepEqual(checkEnvironment(parsed.checks[0], env), { LC_ALL: 'C', TERM: 'x', TMP: 'tmp', Z: 'yes' })
  assert.deepEqual(checkEnvironment({ env: ['GUSTA_RERUN'] }, { Path: 'p', SystemRoot: 'r', GUSTA_RERUN: 'timeout' }, 'win32'),
    { Path: 'p', SystemRoot: 'r', GUSTA_RERUN: 'timeout' })
  const key = async (values, node = '20') => (await fingerprintVerificationCheck('.', parsed, { ...parsed.checks[0], inputs: ['.'] },
    { env: values, runtime: { node }, deps: { workingInputs: async () => [] } })).key
  const original = await key(env)
  assert.equal(await key({ LC_ALL: 'C', Z: 'yes' }), original)
  assert.notEqual(await key({ ...env, LC_ALL: 'other' }), original)
  assert.notEqual(await key(env, '24'), original)
})

async function run(targetRoot, definition, env = {}, diffBase = 'HEAD') {
  await writeFile(path.join(targetRoot, 'plan.json'), JSON.stringify(definition))
  const { result } = await runCheck({ targetRoot, plan: 'plan.json', tier: 'task', env, diffBase })
  return result.checks[0]
}

test('only declared checks share passes across linked worktrees and name the original commit', async (t) => {
  const { root, temporary, initial } = await fixture(t, 0)
  const other = path.join(temporary, 'other')
  await git(root, 'worktree', 'add', '-q', '--detach', other)
  await git(other, 'commit', '-qm', 'unrelated', '--allow-empty')
  const next = await git(other, 'rev-parse', 'HEAD')
  const first = await run(root, plan([]), { GUSTA_VIBE_TAG: 'one' }, initial)
  assert.equal(first.status, 'passed')
  const second = await run(other, plan([]), { GUSTA_VIBE_TAG: 'two' }, next)
  assert.equal(second.status, 'cached')
  assert.equal(second.provenCommit, initial)
  assert.equal((await run(root, plan(), {}, initial)).status, 'passed')
  assert.equal((await run(other, plan(), {}, initial)).status, 'passed')
})

test('the command sees only declared extras and changes to values, inputs and definitions invalidate passes', async (t) => {
  const { root } = await fixture(t, 0)
  const check = (value, definition = plan(['DECLARED_PROBE'])) => run(root, definition, { EXTRA_PROBE: 'hidden', DECLARED_PROBE: value })
  assert.deepEqual((await check('one')).tail, ['[null,null,"one"]'])
  assert.equal((await check('one')).status, 'cached')
  assert.deepEqual((await check('two')).tail, ['[null,null,"two"]'])
  await writeFile(path.join(root, 'input'), 'changed')
  assert.equal((await check('two')).status, 'passed')
  assert.equal((await check('two', plan(['DECLARED_PROBE', 'MISSING_PROBE']))).status, 'passed')
})

test('failures and passes that changed an input never supply a cache hit', async (t) => {
  const { root } = await fixture(t, 0)
  for (const command of ['node -e "process.exit(1)"', `node -e "require('fs').writeFileSync('input','changed')"`]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      await writeFile(path.join(root, 'input'), 'original')
      const result = await run(root, plan([], command))
      assert.equal(result.status, 'failed')
      assert.equal(result.stale, command.includes('writeFileSync'))
    }
  }
})
