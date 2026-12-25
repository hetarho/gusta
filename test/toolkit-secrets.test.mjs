import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { secretsHome, projectKey, secretsFile, parseEnv, storedSecrets, writeKitSecrets, removeKitSecrets, readKitSecrets, findSecretLeaks, redactSecrets, secretSpans, settledText, spendStatus, SECRET_MIN_LENGTH } from '../src/toolkit-secrets.mjs'
import { renderIntake, renderKit } from '../src/toolkit-doc.mjs'
import { git, machines, fixture } from './helpers/vibe-fixture.mjs'

async function scratch(t) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-secrets-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  return { temporary, env: { GUSTA_SECRETS_HOME: path.join(temporary, 'config-home') } }
}
// The records `gusta toolkit add` leaves for one kit, written directly.
async function record(root, name, secrets) {
  await mkdir(path.join(root, 'spec/kits', name), { recursive: true })
  await writeFile(path.join(root, 'spec/kits', name, 'KIT.md'), renderKit({ name, version: '1.0.0', st: 'installed@261210', source: name, ssot: null, tasks: [], outputs: [], verify: [] }))
  await writeFile(path.join(root, 'spec/kits', name, 'INTAKE.md'), renderIntake({ name, version: '1.0.0', answers: [{ id: 'label', value: 'weekly' }], secrets }))
}
const CAP = { amount: 5, currency: 'USD', meter: 'out/meter.json' }

test('the config home is GUSTA_SECRETS_HOME, then XDG_CONFIG_HOME, then ~/.config', () => {
  assert.equal(secretsHome({ GUSTA_SECRETS_HOME: '/a', XDG_CONFIG_HOME: '/b' }), path.join('/a', 'gusta', 'secrets'))
  assert.equal(secretsHome({ XDG_CONFIG_HOME: '/b' }), path.join('/b', 'gusta', 'secrets'))
  assert.equal(secretsHome({}), path.join(os.homedir(), '.config', 'gusta', 'secrets'))
})

test('the secrets file sits outside the repository, one folder per project and one file per kit', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const env = { GUSTA_SECRETS_HOME: path.join(temporary, 'config-home') }
  const file = await secretsFile(root, 'sample-kit', { env })
  assert.match(path.relative(env.GUSTA_SECRETS_HOME, file), /^gusta[\\/]secrets[\\/][0-9a-f]{16}[\\/]sample-kit\.env$/)
  assert.ok(path.relative(root, file).startsWith('..'))
  assert.notEqual(await secretsFile(root, 'other-kit', { env }), file)
  await assert.rejects(secretsFile(root, '../escape', { env }), /툴킷 이름/)
  await assert.rejects(secretsFile(root, 'Sample', { env }), /툴킷 이름/)
})

test('the project key is the same in every worktree of a clone, and differs between repositories', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const linked = path.join(temporary, 'linked')
  await git(root, 'worktree', 'add', '-q', '-b', 'side', linked)
  await mkdir(path.join(root, 'nested'))
  const key = await projectKey(root)
  assert.equal(await projectKey(linked), key)
  assert.equal(await projectKey(path.join(root, 'nested')), key)
  const other = await fixture(t, 1)
  assert.notEqual(await projectKey(other.root), key)
  // A folder that is no repository still has a stable key of its own.
  const plain = path.join(temporary, 'plain')
  await mkdir(plain)
  assert.equal(await projectKey(plain), await projectKey(plain)); assert.notEqual(await projectKey(plain), key)
})

test('clones of one remote share the key: the remote URL names the project', async (t) => {
  const { a, b } = await machines(t)
  assert.equal(await projectKey(a), await projectKey(b))
  const linked = path.join(path.dirname(a), 'a linked')
  await git(a, 'worktree', 'add', '-q', '-b', 'side', linked)
  assert.equal(await projectKey(linked), await projectKey(a))
})

test('values are written 0600 under a 0700 folder, merged by name, and removed with null', async (t) => {
  const { temporary, env } = await scratch(t)
  const file = await writeKitSecrets(temporary, 'sample-kit', { ALPHA_KEY: 'alpha-value-0001' }, { env })
  assert.equal(file, await secretsFile(temporary, 'sample-kit', { env }))
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o700)
  }
  await writeKitSecrets(temporary, 'sample-kit', { BETA_KEY: 'beta value "quoted" #1\nsecond line' }, { env })
  assert.deepEqual(await storedSecrets(temporary, 'sample-kit', { env }), { ALPHA_KEY: 'alpha-value-0001', BETA_KEY: 'beta value "quoted" #1\nsecond line' })
  await writeKitSecrets(temporary, 'sample-kit', { ALPHA_KEY: null, BETA_KEY: 'beta-value-0002' }, { env })
  assert.deepEqual(await storedSecrets(temporary, 'sample-kit', { env }), { BETA_KEY: 'beta-value-0002' })
  assert.equal(await readFile(file, 'utf8'), 'BETA_KEY=beta-value-0002\n')
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  await assert.rejects(writeKitSecrets(temporary, 'sample-kit', { lower_case: 'x' }, { env }), /UPPER_SNAKE/)
  await assert.rejects(writeKitSecrets(temporary, 'sample-kit', { ALPHA_KEY: '' }, { env }), /비어 있지 않은/)
  await assert.rejects(writeKitSecrets(temporary, 'sample-kit', { ALPHA_KEY: 42 }, { env }), /비어 있지 않은/)
  assert.deepEqual(await storedSecrets(temporary, 'other-kit', { env }), {})
  assert.deepEqual(await removeKitSecrets(temporary, 'sample-kit', { env }), { file, removed: true })
  assert.deepEqual(await storedSecrets(temporary, 'sample-kit', { env }), {})
  assert.equal((await removeKitSecrets(temporary, 'sample-kit', { env })).removed, false)
})

test('an env file reads KEY=value lines, quoted values as JSON strings, and skips the rest', () => {
  assert.deepEqual(parseEnv('# note\nALPHA=one\nBETA="two words"\nbad line\nlower=x\nGAMMA=\nDELTA="unterminated\n'), { ALPHA: 'one', BETA: 'two words', GAMMA: '' })
})

test('readKitSecrets lists every secret the installed kits declare with this device\'s value or null', async (t) => {
  const { temporary, env } = await scratch(t)
  await record(temporary, 'alpha-kit', [{ id: 'api', env: 'ALPHA_API_KEY', state: 'provided', spendCap: CAP }, { id: 'extra', env: 'ALPHA_EXTRA', state: 'missing', spendCap: null }])
  await record(temporary, 'beta-kit', [{ id: 'token', env: 'BETA_TOKEN', state: 'provided', spendCap: null }])
  await record(temporary, 'gamma-kit', [])
  await writeKitSecrets(temporary, 'alpha-kit', { ALPHA_API_KEY: 'alpha-api-value-1' }, { env })
  await writeKitSecrets(temporary, 'beta-kit', { BETA_TOKEN: 'beta-token-value-2', UNDECLARED: 'never-listed-value' }, { env })
  assert.deepEqual(await readKitSecrets(temporary, { env }), [
    { kit: 'alpha-kit', id: 'api', env: 'ALPHA_API_KEY', value: 'alpha-api-value-1', spendCap: CAP },
    { kit: 'alpha-kit', id: 'extra', env: 'ALPHA_EXTRA', value: null, spendCap: null },
    { kit: 'beta-kit', id: 'token', env: 'BETA_TOKEN', value: 'beta-token-value-2', spendCap: null },
  ])
  // Another device (another config home) has the records and no value.
  assert.deepEqual((await readKitSecrets(temporary, { env: { GUSTA_SECRETS_HOME: path.join(temporary, 'elsewhere') } })).map((secret) => secret.value), [null, null, null])
  assert.deepEqual(await readKitSecrets(path.join(temporary, 'config-home'), { env }), [])
})

const SECRETS = [
  { kit: 'alpha-kit', id: 'api', value: 'alpha-api-value-1' },
  { kit: 'alpha-kit', id: 'long', value: 'alpha-api-value-1-with-suffix' },
  { kit: 'beta-kit', id: 'short', value: 'abc1234' },
  { kit: 'beta-kit', id: 'unset', value: null },
]

test('findSecretLeaks names the secrets whose value appears, never a short or missing one', () => {
  assert.equal(SECRET_MIN_LENGTH, 8)
  assert.deepEqual(findSecretLeaks('nothing to see', SECRETS), [])
  assert.deepEqual(findSecretLeaks('log: sent alpha-api-value-1 to the service', SECRETS), ['api'])
  assert.deepEqual(findSecretLeaks('alpha-api-value-1-with-suffix abc1234 null', SECRETS), ['api', 'long'])
  assert.deepEqual(findSecretLeaks('x'.repeat(50) + 'abc1234', SECRETS), [])
  assert.deepEqual(findSecretLeaks('alpha-api-value-1 alpha-api-value-1', [SECRETS[0], { ...SECRETS[0] }]), ['api'])
  assert.deepEqual(findSecretLeaks('', []), [])
})

test('redactSecrets replaces each value with its id, the longest value first', () => {
  assert.equal(redactSecrets('key=alpha-api-value-1-with-suffix; again alpha-api-value-1. short abc1234', SECRETS), 'key=[secret:long]; again [secret:api]. short abc1234')
  assert.equal(redactSecrets('clean text', SECRETS), 'clean text')
  const redacted = redactSecrets('a alpha-api-value-1 b alpha-api-value-1 c', SECRETS)
  assert.equal(redacted, 'a [secret:api] b [secret:api] c')
  assert.deepEqual(findSecretLeaks(redacted, SECRETS), [])
})

test('spendStatus reads each capped secret\'s meter against its cap and fails closed on a meter it cannot read', async (t) => {
  const { temporary, env } = await scratch(t)
  await record(temporary, 'alpha-kit', [{ id: 'api', env: 'ALPHA_API_KEY', state: 'provided', spendCap: CAP }, { id: 'extra', env: 'ALPHA_EXTRA', state: 'missing', spendCap: null }])
  await record(temporary, 'beta-kit', [{ id: 'token', env: 'BETA_TOKEN', state: 'missing', spendCap: { amount: 2.5, currency: 'EUR', meter: 'out/beta.json' } }])
  const status = async () => Object.fromEntries((await spendStatus(temporary, { env })).map((entry) => [`${entry.kit}/${entry.id}`, entry]))
  // No meter yet: nothing was spent. A secret without a cap is not listed.
  assert.deepEqual(await status(), {
    'alpha-kit/api': { kit: 'alpha-kit', id: 'api', cap: { amount: 5, currency: 'USD' }, meter: 'out/meter.json', spent: 0, exceeded: false },
    'beta-kit/token': { kit: 'beta-kit', id: 'token', cap: { amount: 2.5, currency: 'EUR' }, meter: 'out/beta.json', spent: 0, exceeded: false },
  })
  await mkdir(path.join(temporary, 'out'))
  await writeFile(path.join(temporary, 'out/meter.json'), JSON.stringify({ spent: 4.99, calls: 12 }))
  await writeFile(path.join(temporary, 'out/beta.json'), JSON.stringify({ spent: 2.5 }))
  let now = await status()
  assert.equal(now['alpha-kit/api'].spent, 4.99); assert.equal(now['alpha-kit/api'].exceeded, false)
  assert.equal(now['beta-kit/token'].spent, 2.5); assert.equal(now['beta-kit/token'].exceeded, true)
  await writeFile(path.join(temporary, 'out/meter.json'), JSON.stringify({ spent: 7 }))
  assert.equal((await status())['alpha-kit/api'].exceeded, true)
  for (const broken of ['{ "spent": ', JSON.stringify({ total: 3 }), JSON.stringify({ spent: '3' }), JSON.stringify({ spent: -1 }), 'null']) {
    await writeFile(path.join(temporary, 'out/meter.json'), broken)
    now = await status()
    assert.equal(now['alpha-kit/api'].spent, null, broken); assert.equal(now['alpha-kit/api'].exceeded, true, broken); assert.match(now['alpha-kit/api'].error, /spent/)
  }
})

test('missing or invalid protection records of an installed kit stop checks without echoing contents', async (t) => {
  const { temporary, env } = await scratch(t)
  await record(temporary, 'sample-kit', [])
  const file = path.join(temporary, 'spec/kits/sample-kit/INTAKE.md')
  await writeFile(file, '- secret api: invalid declaration\n')
  await assert.rejects(readKitSecrets(temporary, { env }), (error) => /INTAKE.md/.test(error.message) && !error.message.includes('invalid declaration'))
  await rm(file)
  await assert.rejects(spendStatus(temporary, { env }), /INTAKE.md/)
})

test('a meter with a non-directory parent is unreadable, not an unused budget', async (t) => {
  const { temporary, env } = await scratch(t)
  await record(temporary, 'sample-kit', [{ id: 'api', env: 'SAMPLE_API', state: 'missing', spendCap: CAP }])
  await writeFile(path.join(temporary, 'out'), 'invalid directory')
  const [entry] = await spendStatus(temporary, { env })
  assert.deepEqual([entry.spent, entry.exceeded], [null, true])
})

test('text still being written goes on without a value that began at its end', () => {
  const value = 'sample-value-"0123"', secrets = [{ id: 'one', value }]
  const base64 = Buffer.from(value).toString('base64')
  for (const begun of [value.slice(0, SECRET_MIN_LENGTH), value.slice(0, -1), base64.slice(0, 12)]) assert.equal(settledText('It is ' + begun, secrets), 'It is ')
  // Too little to tell from ordinary text, a beginning that went on otherwise, and a whole value, which the check itself finds.
  for (const text of ['', 'It is sample', 'It is sample-value-x', 'It is ' + value]) assert.equal(settledText(text, secrets), text)
  assert.equal(settledText('It is ' + value, []), 'It is ' + value)
})

test('whole values are found where they are, also in a text without its blanks', () => {
  const value = 'sample value 0123', secrets = [{ id: 'one', value }], bare = (text) => text.replaceAll(' ', '')
  assert.deepEqual(secretSpans(`${value}, ${value}`, secrets), [[0, 17], [19, 36]])
  assert.deepEqual(secretSpans(bare('It is ' + value), secrets), [])
  assert.deepEqual(secretSpans(bare('It is ' + value), secrets, bare), [[4, 19]])
  // As many letters count as the beginning as the text with blanks has in it.
  assert.equal(settledText('Itissampleva', secrets, bare), 'Itis')
  assert.equal(settledText('Itissamplev', secrets, bare), 'Itis')
  assert.equal(settledText('Itissample', secrets, bare), 'Itissample')
})
