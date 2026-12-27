import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { signInTerminal } from '../src/account-sign-in.mjs'
import { accounts, accountArguments, accountEnvironment, addAccount, handOverAccounts, projectSignInPlace, removeAccount, sharedSignIn, signInPlace } from '../src/accounts.mjs'
import { accountsCLI } from '../src/accounts-cli.mjs'
import { accountIdentity, accountSignIn } from '../src/agent-catalog.mjs'
import { resetLabel } from '../src/provider-limits.mjs'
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
  const output = [], calls = [], offers = []
  const cli = (...args) => accountsCLI(args, {
    write: line => output.push(line),
    confirm: async question => { offers.push(question); return false },
    identity: async () => "person@example.test",
    probe: async (tool, label) => { calls.push([tool, label]); return label === 'team' ? true : null },
    usage: async () => ({ schemaVersion: 1, entries: [], usage: { 'codex/team': { percent: 42, resetAt: '2099-01-02T03:04:00.000Z', at: new Date().toISOString() } } }),
    refresh: async () => [{ tool: 'codex', label: 'team', state: 'read', usage: 42, usageResetAt: '2099-01-02T03:04:00.000Z' },
      { tool: 'codex', label: 'default', state: 'failed', usage: 7, usageResetAt: null }, { tool: 'claude', label: 'default', state: 'failed', usage: null, usageReason: 'no-report-yet' },
      { tool: 'agy', label: 'default', state: 'none', usage: null, usageReason: 'tool-reports-none' }, { tool: 'agy', label: 'team', state: 'signed-out', usage: null, usageReason: 'tool-reports-none' }],
  })
  await cli('add', 'codex', 'team')
  const [entry] = accounts('codex')
  assert.deepEqual([entry.tool, entry.label], ['codex', 'team'])
  assert.deepEqual(await readdir(entry.dir), [])
  if (process.platform !== 'win32') {
    assert.equal((await stat(machineFile('accounts'))).mode & 0o777, 0o600)
    assert.equal((await stat(entry.dir)).mode & 0o777, 0o700)
  }
  assert.deepEqual(output, ['Added codex/team.\n', 'Sign in with: gusta agents accounts sign-in codex team\n'])
  assert.deepEqual(offers, ['Sign in to codex/team now? [y/N] '])
  assert.deepEqual(calls, [])
  await cli('add', 'claude', 'team')
  await assert.rejects(cli('add', 'codex', 'team'), /already registered/)
  await assert.rejects(cli('add', 'codex', 'bad/label'), /label/)
  await assert.rejects(cli('add', 'claude', 'default'), /regular sign-in/)
  await cli('add', 'agy', 'team')
  assert.deepEqual(accountArguments('agy', 'team'), [`--gemini_dir=${accounts('agy')[0].dir}`])
  assert.equal(accountEnvironment('agy', 'team', {}).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  await cli('list')
  const reset = `resets ${resetLabel('2099-01-02T03:04:00.000Z')}`
  assert.ok(output.at(-1).split('\n').includes(`codex\tteam\tsigned in\tperson@example.test\t42%\t${reset}`))
  assert.match(output.at(-1), /^agy\tdefault\tunknown\tperson@example.test\t-\tthe tool reports no usage$/m)
  // refresh prints one line per account: tool, label, usage, reset time or the reason in words. --json gives the rows.
  await cli('refresh')
  assert.deepEqual(output.at(-1).trimEnd().split('\n'), [`codex\tteam\t42%\t${reset}`, 'codex\tdefault\t7%\treset unknown, read failed, earlier figure kept',
    'claude\tdefault\t-\tread failed', 'agy\tdefault\t-\tthe tool reports no usage', 'agy\tteam\t-\tsigned out'])
  await cli('refresh', '--json')
  assert.deepEqual(JSON.parse(output.at(-1)).map(row => [row.tool, row.label, row.state]), [['codex', 'team', 'read'], ['codex', 'default', 'failed'], ['claude', 'default', 'failed'], ['agy', 'default', 'none'], ['agy', 'team', 'signed-out']])
  await assert.rejects(cli('refresh', 'now'), /refresh \[--json\]/)
  for (const { dir } of accounts()) assert.ok(!output.join('').includes(dir))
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
  await accountsCLI(['add', 'claude', 'team'], { write() {}, confirm: async () => false })
  const [profile] = accounts('claude')
  const env = { CLAUDE_CONFIG_DIR: '/owner/claude', CODEX_HOME: '/owner/codex' }
  assert.deepEqual(accountEnvironment('claude', 'default', env), env)
  assert.deepEqual(accountEnvironment('codex', 'default', env), env)
  await accountsCLI(['remove', 'claude', 'team'], { write() {}, confirm: async () => false })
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

test('accounts CLI sign-in runs the tool’s sign-in, fails while signed out and add offers it', async t => {
  await isolate(t)
  const output = [], spawned = []
  let signedIn = true, accept = true
  const spawn = (command, args, options) => {
    spawned.push({ command, args, env: options.env, stdio: options.stdio })
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('close', 0))
    return child
  }
  const cli = (...args) => accountsCLI(args, {
    write: line => output.push(line),
    probe: async () => signedIn,
    confirm: async () => accept,
    signIn: (request, deps) => signInTerminal(request, { ...deps, spawn }),
  })

  await cli('sign-in', 'codex')
  assert.deepEqual([spawned[0].command, spawned[0].args, spawned[0].stdio], ['codex', ['login', '--device-auth'], 'inherit'])
  assert.equal(output.at(-1), 'codex/default: signed in\n')

  await cli('add', 'agy', 'team')
  const [{ dir }] = accounts('agy')
  assert.equal(spawned[1].args[0], `--gemini_dir=${dir}`)
  assert.equal(output.at(-1), 'agy/team: signed in\n')

  signedIn = false
  await assert.rejects(cli('sign-in', 'agy', 'team'), { message: 'agy/team is not signed in.' })
  await assert.rejects(cli('add', 'claude', 'team'), /claude\/team is not signed in/)
  assert.equal(accounts('claude').length, 1)
  accept = false
  await cli('add', 'codex', 'team')
  assert.equal(spawned.length, 4)

  await assert.rejects(cli('sign-in', 'codex', 'absent'), /not registered: codex\/absent/)
  await assert.rejects(cli('sign-in', 'nothing'), /Unknown agent tool/)
  await assert.rejects(cli('sign-in'), /sign-in <tool> \[label\]/)
  for (const entry of accounts()) assert.ok(!output.join('').includes(entry.dir))

  await writeFile(machineFile('accounts'), `[{"dir":"${dir}",`)
  await assert.rejects(cli('list'), error => !error.message.includes(dir) && /could not be read/.test(error.message))
})

// A shared location as each user meets it. The mapped mount shows the same folders, so `work` is a link to them here.
async function sharedLocation(t) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gusta-shared-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(path.join(base, 'profiles'))
  await symlink('profiles', path.join(base, 'work'))
  const owners = { [base]: 0, [path.join(base, 'profiles')]: 990, [path.join(base, 'work')]: 991 }
  const place = (uid, mounted = true) => signInPlace({ uid, base, stat: file => ({ uid: file.endsWith('work') && !mounted ? 0 : owners[file], isDirectory: () => true }) })
  const share = async (...names) => { for (const name of names) await mkdir(path.join(base, 'profiles', name), { recursive: true }) }
  return { base, place, share }
}

test('both users of a server select the same sign-in and keep profiles of their own', { skip: process.platform === 'win32' }, async t => {
  await isolate(t)
  const { base, place, share } = await sharedLocation(t)
  const service = place(990), project = place(991)
  assert.deepEqual([place(1000), place(0), place(991, false)], [null, null, null])
  const added = async (tool, label) => { let shared = 0; const entry = await addAccount(tool, label, { place: service, share: async () => { shared++; await share(`${tool}-${label}`) } }); return [entry, shared] }
  await share('claude-default', 'codex-default')
  const [claude, first] = await added('claude', 'team'), [codex] = await added('codex', 'team')
  assert.equal(first, 1)
  assert.equal((await added('agy', 'team'))[1], 0)

  const env = { PATH: '/bin', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/of/the/parent' }
  const select = (tool, label, from) => { const { PATH, ...rest } = accountEnvironment(tool, label, env, accounts(undefined, from), from); return rest }
  assert.deepEqual(select('claude', 'default', service), { CLAUDE_SECURESTORAGE_CONFIG_DIR: `${base}/profiles/claude-default` })
  assert.deepEqual(select('claude', 'default', project), { CLAUDE_SECURESTORAGE_CONFIG_DIR: `${base}/work/claude-default` })
  assert.deepEqual(select('claude', 'team', service), { CLAUDE_CONFIG_DIR: claude.dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: `${base}/profiles/claude-team` })
  assert.deepEqual(select('codex', 'team', service), { CODEX_HOME: codex.dir })
  // The project user has no registry: the account folders name its accounts, and agy is not among them.
  assert.deepEqual(accounts(undefined, project).map(({ tool, label }) => `${tool}/${label}`).sort(), ['claude/team', 'codex/team'])
  const own = machineFile('account-profiles')
  assert.deepEqual(select('claude', 'team', project), { CLAUDE_CONFIG_DIR: `${own}/claude-team`, CLAUDE_SECURESTORAGE_CONFIG_DIR: `${base}/work/claude-team` })
  assert.deepEqual(select('codex', 'team', project), { CODEX_HOME: `${own}/codex-team` })
  assert.throws(() => select('agy', 'team', project), /not registered/)
  // The server names the accounts with a sign-in for each user in the session's environment. Only such labels count.
  const handed = handOverAccounts()
  assert.deepEqual(handed, { GUSTA_OWN_ACCOUNTS: 'agy/team' })
  t.after(() => { delete process.env.GUSTA_OWN_ACCOUNTS })
  process.env.GUSTA_OWN_ACCOUNTS = `${handed.GUSTA_OWN_ACCOUNTS},claude/other,agy/../x,agy/default,agy`
  assert.deepEqual(accounts('agy', project), [{ tool: 'agy', label: 'team', dir: `${own}/agy-team` }])
  assert.deepEqual(accounts('claude', project).map(({ label }) => label), ['team'])
  assert.deepEqual(accountArguments('agy', 'team', accounts('agy', project), project), [`--gemini_dir=${own}/agy-team`])
  delete process.env.GUSTA_OWN_ACCOUNTS
  await assert.rejects(addAccount('codex', 'other', { place: project }), /by the owner/)
  await assert.rejects(removeAccount('codex', 'team', { place: project }), /by the owner/)

  // The service user prepares the same selection for a project session that it starts.
  const stat = uid => () => ({ uid })
  const prepared = projectSignInPlace({ uid: 991, home: '/home/gusta-work' }, { base, stat: stat(991) })
  assert.deepEqual(accountEnvironment('claude', 'team', {}, accounts(undefined, service), prepared), { CLAUDE_CONFIG_DIR: '/home/gusta-work/.config/gusta/account-profiles/claude-team', CLAUDE_SECURESTORAGE_CONFIG_DIR: `${base}/work/claude-team` })
  assert.equal(projectSignInPlace({ uid: 991, home: '/home/gusta-work' }, { base, stat: stat(0) }), null)

  // The project user can write there, and the lobby must not follow a link of its making.
  await symlink('/elsewhere', path.join(base, 'profiles', 'claude-team', '.credentials.json'))
  assert.throws(() => select('claude', 'team', service), /holds a link/)
  // That account alone counts as signed out, and its tool is not asked.
  const asked = [], scope = { env: {}, entries: accounts(undefined, service), place: service, call: async (command, args, { env }) => { asked.push(env.CLAUDE_SECURESTORAGE_CONFIG_DIR); return { code: 0, stdout: '{"loggedIn":true}', stderr: '' } } }
  assert.deepEqual([await accountSignIn('claude', 'team', scope), await accountIdentity('claude', 'team', scope), await accountSignIn('claude', 'default', scope)], [false, null, true])
  assert.deepEqual(asked, [`${base}/profiles/claude-default`])

  // A removed account leaves nothing that a project session can read. Its sign-in stays in the kept profile.
  const shared = path.join(base, 'profiles', 'codex-team', 'auth.json')
  await writeFile(shared, 'kept')
  await symlink(shared, path.join(codex.dir, 'auth.json'))
  await removeAccount('codex', 'team', { place: service })
  await removeAccount('claude', 'team', { place: service })
  assert.deepEqual(accounts(undefined, project), [])
  assert.deepEqual((await readdir(path.join(base, 'profiles'))).sort(), ['claude-default', 'codex-default'])
  assert.ok((await lstat(path.join(codex.dir, 'auth.json'))).isFile())
  assert.equal(await readFile(path.join(codex.dir, 'auth.json'), 'utf8'), 'kept')
  assert.deepEqual(await readdir(claude.dir), [])
})

test('an account without a shared folder signs in through its profile, and agy lists a sign-in for the lobby and one for project sessions', async t => {
  await isolate(t)
  const { place } = await sharedLocation(t)
  assert.deepEqual(accountEnvironment('claude', 'default', { PATH: '/bin' }, [], place(990)), { PATH: '/bin' })
  assert.deepEqual(['claude', 'codex', 'agy'].map(sharedSignIn), [true, true, false])
  const asked = []
  const rooms = async (tool, label) => { asked.push(`${tool}/${label}`); return { signedIn: false, identifier: null } }
  const list = async (from, args = ['list']) => { let output = ''; await accountsCLI(args, { write: text => { output += text }, probe: async () => true, identity: async () => 'owner@example.com', place: from, rooms, usage: async () => null }); return output }
  const service = await list(place(990))
  assert.match(service, /^agy\tdefault\tsigned in\towner@example\.com\t-\tthe tool reports no usage\tlobby\nagy\tdefault\tsigned out\t\t-\tthe tool reports no usage\tproject sessions$/m)
  assert.match(service, /^claude\tdefault\tsigned in\towner@example\.com\t-\tno figure reported since sign-in$/m)
  assert.doesNotMatch(service, /lobby only/)
  assert.deepEqual(asked, ['agy/default'])
  // `gusta accounts` hands over no argument and lists the same.
  assert.equal(await list(place(990), []), service)
  asked.length = 1
  // The project user, and a machine without the two users, list the one sign-in they have.
  for (const from of [place(991), null]) assert.match(await list(from), /^agy\tdefault\tsigned in\towner@example\.com\t-\tthe tool reports no usage$/m)
  assert.deepEqual(asked, ['agy/default'])
})

test('gusta accounts reaches the accounts command, as gusta agents accounts does', async () => {
  const run = (...args) => new Promise(resolve => execFile(process.execPath, [path.join(import.meta.dirname, '../bin/gusta.mjs'), ...args],
    { env: { ...process.env, GUSTA_NO_UPDATE_CHECK: '1' } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stderr })))
  for (const args of [['accounts', 'bogus'], ['agents', 'accounts', 'bogus']]) {
    const { code, stderr } = await run(...args)
    assert.notEqual(code, 0)
    assert.match(stderr, /Usage: gusta accounts \[list\] \| add <tool> <label>/)
    assert.doesNotMatch(stderr, /Unknown|알 수 없는/)
  }
})

test('the suite reads its own shared location, not that of the machine it runs on', { skip: !process.getuid?.() && 'needs a user id other than root' }, async t => {
  const preloaded = process.env.GUSTA_SHARED_SIGN_INS
  t.after(() => { process.env.GUSTA_SHARED_SIGN_INS = preloaded })
  // test/helpers/hermetic-env.mjs names a location that does not exist: every default place is that of no server.
  assert.equal(signInPlace(), null)
  assert.deepEqual(accounts(), [])
  const base = await mkdtemp(path.join(os.tmpdir(), 'gusta-shared-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(path.join(base, 'work'))
  process.env.GUSTA_SHARED_SIGN_INS = base
  assert.deepEqual(signInPlace(), { role: 'project', folder: path.join(base, 'work'), look: path.join(base, 'work'), profiles: machineFile('account-profiles') })
  assert.equal(projectSignInPlace({ uid: process.getuid(), home: '/home/x' }).look, path.join(base, 'profiles'))
})
