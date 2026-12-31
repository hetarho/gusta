import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { readVerificationPlan } from '../src/verification-plan.mjs'
import { git } from '../src/workspace.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const settings = 'XDG_CONFIG_HOME="$PWD/node_modules/.gusta-check/config" XDG_STATE_HOME="$PWD/node_modules/.gusta-check/state"'

test('the batch plan covers the unchanged manual and CI check in order', async () => {
  const { scripts, files } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const plan = await readVerificationPlan(root, 'spec/checks.json')
  const arch = await readFile(new URL('../spec/ssot/ARCH.md', import.meta.url), 'utf8')
  const task = plan.checks.filter(check => check.tier === 'task').map(check => check.command)
  assert.equal(plan.source, 'spec/checks.json')
  assert.ok(arch.includes('  - prepare: `node ./bin/gusta.mjs check`'))
  assert.deepEqual(task, ['node ./bin/gusta.mjs lint'])
  const checks = plan.checks.filter(check => check.tier === 'batch')
  assert.deepEqual(checks.map(check => check.id), ['web', 'tests', 'validate', 'package'])
  const batch = checks.map(check => check.command)
  for (const check of checks) assert.deepEqual(check.env, [])

  assert.equal(scripts.check, 'npm run build:web && npm test && npm run validate && npm run pack:check')
  const [web, tests, validate, pack] = scripts.check.split(' && ')
  assert.equal(tests, 'npm test')
  assert.deepEqual(batch.slice(0, 3), [web, scripts.test + ' test/*.test.mjs', validate].map(command => settings + ' ' + command))
  const install = scripts['build:web'].split(' && ')[0]
  assert.equal(batch[3], `export ${settings} && (test -s web/dist/index.html && test -s web/dist/build.json || (${install} && npm --prefix web run build)) && ${pack}`)
  for (const file of [...files, 'scripts/assert-pack.mjs', 'scripts/native-pack.mjs']) {
    assert.ok(checks[3].inputs.some(input => file === input || (input.endsWith('/') && (file + '/').startsWith(input))), file)
  }
})

test('the batch glob covers every test file under test/', async () => {
  const files = await readdir(new URL('../test/', import.meta.url), { recursive: true })
  const expected = files.filter(file => /\.test\.[cm]?js$/.test(file)).map(file => 'test/' + file.replaceAll('\\', '/'))
  assert.ok(expected.length > 0)
  const selected = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(glob)test/*.test.mjs'])
  assert.deepEqual(selected.split('\0').filter(Boolean).sort(), expected.sort())
})

test('tests declare every tracked root entry and only the check plan under spec/', async () => {
  const plan = await readVerificationPlan(root, 'spec/checks.json')
  const tests = plan.checks.find(check => check.id === 'tests')
  assert.equal(tests.files, undefined)
  assert.equal(tests.trace, undefined)

  const tracked = await git(root, ['ls-files', '-z'])
  const inputs = new Set(['spec/checks.json'])
  for (const file of tracked.split('\0')) {
    if (!file || file.startsWith('spec/')) continue
    const slash = file.indexOf('/')
    inputs.add(slash === -1 ? file : file.slice(0, slash + 1))
  }
  assert.deepEqual(tests.inputs, [...inputs].sort())
})
