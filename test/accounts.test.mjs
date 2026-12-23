import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { accounts, accountArguments, accountEnvironment } from '../src/accounts.mjs'
import { accountsCLI } from '../src/accounts-cli.mjs'
import { machineFile } from '../src/project-registry.mjs'

async function isolate(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "gusta account's "))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = root
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(root, { recursive: true, force: true })
  })
}

test('accounts CLI registers an empty private profile, lists status and keeps the folder on removal', async t => {
  await isolate(t)
  const output = [], calls = []
  const cli = (...args) => accountsCLI(args, {
    write: line => output.push(line),
    identity: async () => "person@example.test",
    probe: async (tool, label) => { calls.push([tool, label]); return label === 'team' ? true : null },
  })
  await cli('add', 'codex', 'team')
  const [entry] = accounts('codex')
  assert.deepEqual([entry.tool, entry.label], ['codex', 'team'])
  assert.deepEqual(await readdir(entry.dir), [])
  if (process.platform !== 'win32') {
    assert.equal((await stat(machineFile('accounts'))).mode & 0o777, 0o600)
    assert.equal((await stat(entry.dir)).mode & 0o777, 0o700)
    assert.match(output[0], /^CODEX_HOME='.*' codex login\n$/)
    assert.ok(output[0].includes("'\\''"))
  } else assert.match(output[0], /^\$env:CODEX_HOME = '.*'; codex login\n$/)
  assert.deepEqual(calls, [])
  await cli('add', 'claude', 'team')
  await assert.rejects(cli('add', 'codex', 'team'), /already registered/)
  await assert.rejects(cli('add', 'codex', 'bad/label'), /label/)
  await assert.rejects(cli('add', 'claude', 'default'), /regular sign-in/)
  await cli('add', 'agy', 'team')
  assert.deepEqual(accountArguments('agy', 'team'), [`--gemini_dir=${accounts('agy')[0].dir}`])
  assert.equal(accountEnvironment('agy', 'team', {}).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  await cli('list')
  assert.match(output.at(-1), /^codex\tteam\tsigned in\tperson@example.test$/m)
  assert.match(output.at(-1), /^agy\tdefault\tunknown\tperson@example.test$/m)
  await writeFile(path.join(entry.dir, 'fixture'), 'retained')
  await cli('remove', 'codex', 'team')
  assert.deepEqual(accounts('codex'), [])
  assert.deepEqual(await readdir(entry.dir), ['fixture'])
  await cli('add', 'codex', 'team')
  assert.notEqual(accounts('codex')[0].dir, entry.dir)
  assert.deepEqual(await readdir(accounts('codex')[0].dir), [])
})

test('the default account preserves the inherited environment on an unconfigured machine', async t => {
  await isolate(t)
  const env = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/local/claude', CODEX_HOME: '/local/codex' }
  const child = accountEnvironment('codex', undefined, env)
  assert.deepEqual(child, env)
  assert.notEqual(child, env)
})

test('the default account keeps owner profile paths and drops even removed managed profiles', async t => {
  await isolate(t)
  await accountsCLI(['add', 'claude', 'team'], { write() {} })
  const [profile] = accounts('claude')
  const env = { CLAUDE_CONFIG_DIR: '/owner/claude', CODEX_HOME: '/owner/codex' }
  assert.deepEqual(accountEnvironment('claude', 'default', env), env)
  assert.deepEqual(accountEnvironment('codex', 'default', env), env)
  await accountsCLI(['remove', 'claude', 'team'], { write() {} })
  assert.deepEqual(accountEnvironment('codex', 'default', { ...env, CLAUDE_CONFIG_DIR: profile.dir }), { CODEX_HOME: env.CODEX_HOME })
})

test('a labeled account drops the credential variables that replace its sign-in; default keeps them', () => {
  const variables = { claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'], codex: ['CODEX_ACCESS_TOKEN', 'CODEX_API_KEY'] }
  const env = Object.fromEntries(Object.values(variables).flat().map(key => [key, 'made-up']))
  const entries = Object.keys(variables).map(tool => ({ tool, label: 'team', dir: `/profiles/${tool}` }))
  for (const [tool, keys] of Object.entries(variables)) {
    const labeled = accountEnvironment(tool, 'team', env, entries)
    assert.deepEqual(Object.keys(env).filter(key => !(key in labeled)), keys)
    assert.deepEqual(accountEnvironment(tool, 'default', env, entries), env)
  }
})
