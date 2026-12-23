import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HYPER_USERS, asProjectUser, asServiceUser, ensureUsers, handToServiceUser, sharedRights } from '../src/hyper-users.mjs'

const line = 'gusta ALL=(ALL) NOPASSWD:ALL'
const no = (stderr = '', code = 1) => ({ code, stdout: '', stderr })
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

// A machine that remembers what the commands changed. No command runs.
function machine({ users = [], sudo = true, badSudoers = false, records = users, groups = 'gusta-work', projectId = 991, rules = 'User gusta-work is not allowed to run sudo on box.', broken = false, root = null, sudoers = null, foreign = [] } = {}) {
  const state = { users: new Set(users), modes: {}, records: new Set(records), sudoers, linger: false, root, copy: null, files: {}, removed: [] }
  const commands = []
  const ids = { gusta: 990, 'gusta-work': projectId }
  const call = async (command, args) => {
    commands.push([command, ...args].join(' '))
    if (command === 'sudo') {
      if (!sudo) return no('sudo: a password is required')
      ;[command, ...args] = args.slice(1)
    }
    if (command === 'env' && args.includes('-l')) return ok(rules)
    if (args.at(-1) === '--version') return broken ? no('no such library') : ok('1\n')
    if (command === 'sh' && args.length === 2) { state.records.add(args[1].split('/').at(-1)); return ok() }
    if (command === 'sh') { state.copy = args[6]; state.copyArgs = args; return ok() }
    if (command === 'id') return ok(`${groups}\n`)
    const last = args.at(-1)
    if (command === 'getent') return state.users.has(last) ? ok(`${last}:x:${ids[last]}:${ids[last]}:Someone:/home/${last}:/bin/bash\n`) : no('', 2)
    if (command === 'useradd') state.users.add(last)
    if (command === 'chmod') state.modes[last] = '700'
    if (command === 'stat') {
      if (last === HYPER_USERS.root) return state.root ? ok(state.root) : no()
      return state.users.has(last.split('/').at(-1)) || foreign.includes(last) ? ok(`${state.modes[last] ?? '755'}\n`) : no()
    }
    if (command === 'cat' && last.startsWith('/etc/gusta-hyper/')) { const name = last.split('/').at(-1); return state.records.has(name) ? ok(`${ids[name]}\n`) : no() }
    if (command === 'cat' && last === '/opt/gusta-hyper/version') return state.copy ? ok(`${state.copy}\n`) : no()
    if (command === 'cat') return state.sudoers ? ok(state.sudoers) : no()
    if (command === 'visudo' && badSudoers) return no('syntax error near line 1')
    if (command === 'install' && last === HYPER_USERS.root) state.root = '990 41ed\n'
    else if (command === 'install') state.sudoers = state.files[args.at(-2)]
    if (command === 'loginctl') { if (args[0] === 'show-user') return state.linger ? ok('yes\n') : no(); state.linger = true }
    return ok()
  }
  const fs = { mkdtemp: async () => '/tmp/draft', writeFile: async (file, text) => { state.files[file] = text }, rm: async folder => { state.removed.push(folder) } }
  return { state, commands, call, fs }
}
const recorded = name => `sh -c 'umask 022; mkdir -p /etc/gusta-hyper && id -u ${name} > /etc/gusta-hyper/${name}'`
const created = [
  'useradd --create-home --home-dir /home/gusta --user-group --shell /bin/bash gusta',
  recorded('gusta'),
  'chmod 0700 /home/gusta',
  'useradd --create-home --home-dir /home/gusta-work --user-group --shell /bin/bash gusta-work',
  recorded('gusta-work'),
  'chmod 0700 /home/gusta-work',
  'visudo -cf /tmp/draft/gusta-hyper',
  'install -m 0440 /tmp/draft/gusta-hyper /etc/sudoers.d/gusta-hyper',
  'loginctl enable-linger gusta',
  'install -d -o gusta -g gusta -m 0755 /srv/gusta',
  'copy Node.js and GUSTA to /opt/gusta-hyper',
]
const changing = commands => commands.filter(command => /^(sudo -n )?(useradd|usermod|chmod|visudo|install|loginctl enable-linger|sh -c)\b/.test(command) && !command.includes('gusta.mjs --version'))

test('ensureUsers creates everything once, as root and through sudo', async () => {
  for (const [uid, prefix] of [[0, ''], [1000, 'sudo -n ']]) {
    const m = machine()
    assert.deepEqual(await ensureUsers({ ...m, uid }), { ran: created })
    const plain = command => command.replaceAll("'", '')
    assert.deepEqual(changing(m.commands).slice(0, -1), created.slice(0, -1).map(command => prefix + plain(command)))
    assert.ok(changing(m.commands).at(-1).startsWith(`${prefix}sh -c set -e`))
    assert.equal(m.state.sudoers, `${line}\n`)
    assert.deepEqual(m.state.removed, ['/tmp/draft'])
    m.commands.length = 0
    assert.deepEqual(await ensureUsers({ ...m, uid }), { ran: [] })
    assert.deepEqual(changing(m.commands), [])
  }
})

test('a sudoers text that fails its check is never installed', async () => {
  const m = machine({ badSudoers: true })
  const result = await ensureUsers({ ...m, uid: 0 })
  assert.match(result.failed, /visudo -cf .*syntax error near line 1/)
  assert.equal(m.commands.some(command => command.startsWith('install')), false)
  assert.equal(m.state.sudoers, null)
  assert.deepEqual(m.state.removed, ['/tmp/draft'])
})

test('without administrator rights the owner gets the commands and nothing changes', async () => {
  const m = machine({ sudo: false })
  const { ownerOnly } = await ensureUsers({ ...m, uid: 1000 })
  assert.deepEqual(changing(m.commands), [])
  assert.deepEqual(m.state.files, {})
  assert.deepEqual(ownerOnly.slice(0, -1), [
    ...created.slice(0, 6).map(command => `sudo ${command}`),
    "sudo env LC_ALL=C sudo -l -U gusta-work | grep 'is not allowed to run sudo'",
    `sudo test -e /etc/sudoers.d/gusta-hyper || { echo '${line}' | sudo visudo -cf - && echo '${line}' | sudo install -m 0440 /dev/stdin /etc/sudoers.d/gusta-hyper; }`,
    ...created.slice(8, -1).map(command => `sudo ${command}`),
  ])
  // Pasted into a shell, the line gives sudo the same words as the command GUSTA would run.
  const words = execFileSync('sh', ['-c', `sudo() { printf '%s\\0' "$@"; }\n${ownerOnly.at(-1)}`], { encoding: 'utf8' }).split('\0').slice(0, -1)
  const own = machine()
  await ensureUsers({ ...own, uid: 0 })
  assert.deepEqual(words, ['sh', ...own.state.copyArgs])
})

test('an account GUSTA did not create or that has rights is reported and never changed', async () => {
  const users = ['gusta', 'gusta-work']
  for (const [options, text] of [
    [{ records: ['gusta-work'] }, /gusta exists and GUSTA did not create it/],
    [{ records: ['gusta'] }, /gusta-work exists and GUSTA did not create it/],
    [{ groups: 'gusta-work sudo docker' }, /Remove it from: sudo, docker/],
    [{ projectId: 990 }, /user ids of their own/],
    [{ rules: 'User gusta-work may run the following commands on box:\n    (ALL) ALL\n' }, /gusta-work has sudo rights/],
    [{ rules: '' }, /Could not confirm that gusta-work has no sudo rights/],
    [{ sudoers: 'admin ALL=(ALL) ALL\n' }, /gusta-hyper exists with other rules/],
    [{ root: '1000 41c0\n' }, /\/srv\/gusta exists and is not a folder of GUSTA/],
    [{ users: [], root: '990 41c0\n' }, /\/srv\/gusta exists/],
    [{ users: [], foreign: ['/home/gusta'] }, /\/home\/gusta exists without/],
    [{ foreign: ['/opt/gusta-hyper'] }, /\/opt\/gusta-hyper exists and is not GUSTA's copy/],
  ]) {
    const m = machine({ users, ...options })
    const result = await ensureUsers({ ...m, uid: 0 })
    assert.match(result.failed, text)
    assert.deepEqual(changing(m.commands), [])
  }
  const foreign = machine({ users, records: [] })
  assert.equal(await asServiceUser(['node'], { call: foreign.call, uid: 0 }), null)
})

test('rights that wait for a new project user stop the preparation before the service user gets any', async () => {
  for (const [options, text] of [[{ rules: 'User gusta-work may run the following commands on box:' }, /has sudo rights/], [{ rules: '' }, /Could not confirm/], [{ groups: 'gusta-work docker' }, /Remove it from: docker/]]) {
    const m = machine(options)
    const result = await ensureUsers({ ...m, uid: 0 })
    assert.match(result.failed, text)
    assert.deepEqual(result.ran, created.slice(0, 6))
    assert.equal(m.state.sudoers, null)
  }
})

test('a private root folder of the service user is opened and a copy that cannot run is reported', async () => {
  const m = machine({ users: ['gusta', 'gusta-work'], root: '990 41c0\n', broken: true })
  const result = await ensureUsers({ ...m, uid: 0 })
  assert.ok(result.ran.includes('chmod 0755 /srv/gusta'))
  assert.match(result.failed, /gusta cannot run \/opt\/gusta-hyper\/bin\/gusta: no such library/)
})

test('the copy script replaces the copy with one only its owner can change', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gusta-copy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const from = path.join(dir, 'package'), copy = path.join(dir, 'copy'), node = path.join(dir, 'fake node')
  mkdirSync(path.join(from, 'bin'), { recursive: true })
  mkdirSync(path.join(from, 'hyper', 'dist'), { recursive: true })
  writeFileSync(path.join(from, 'bin', 'gusta.mjs'), '', { mode: 0o600 })
  writeFileSync(path.join(from, 'hyper', 'dist', 'index.html'), '')
  writeFileSync(node, '#!/bin/sh\necho "$@"\n')
  chmodSync(node, 0o700)
  return (async () => {
    const m = machine()
    await ensureUsers({ ...m, uid: 0 })
    // Only root may give files to root.
    const [flag, script, name, , , launcher] = m.state.copyArgs.map(arg => arg.replaceAll('/opt/gusta-hyper', copy).replace(/^chown .*?; /m, ''))
    for (const version of ['one', 'two']) execFileSync('sh', [flag, script, name, node, from, launcher, version, 'bin', 'hyper/dist', 'absent'])
    assert.equal(readFileSync(path.join(copy, 'version'), 'utf8'), 'two\n')
    assert.deepEqual(readdirSync(dir).sort(), ['copy', 'fake node', 'package'])
    assert.equal(execFileSync(path.join(copy, 'bin', 'gusta'), ['hyper', 'a b'], { encoding: 'utf8' }), `${copy}/gusta/bin/gusta.mjs hyper a b\n`)
    assert.deepEqual(readdirSync(path.join(copy, 'gusta')).sort(), ['bin', 'hyper'])
    assert.equal(execFileSync('find', [copy, '-perm', '/022', '-o', '!', '-perm', '-044'], { encoding: 'utf8' }), '')
  })()
})

test('the server does not start with its own rights in project sessions', async () => {
  const users = ['gusta', 'gusta-work'], { call } = machine({ users }), load = async () => null
  for (const uid of [0, 990]) assert.match(await sharedRights({ call, uid, platform: 'linux', load }), /would get administrator rights/)
  assert.equal(await sharedRights({ call, uid: 990, platform: 'linux', load: async () => ({}) }), null)
  assert.equal(await sharedRights({ call, uid: 1000, platform: 'linux', load }), null)
  assert.equal(await sharedRights({ call: machine().call, uid: 0, platform: 'linux', load }), null)
})

test('a private file of the caller reaches the service user through a pipe', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gusta-request-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'request.md'), m = machine({ users: ['gusta', 'gusta-work'] })
  writeFileSync(file, 'do this', { mode: 0o600 })
  m.state.copy = 'one'
  for (const given of [['--request-file', file], [`--request-file=${file}`]]) {
    let sent
    await handToServiceUser(['handover', ...given, '--project', 'x'], { call: m.call, uid: 1000, platform: 'linux', fileOption: '--request-file', inTerminal: async (_program, args, { input }) => { sent = [args, String(input)]; return 0 } })
    assert.equal(sent[1], 'do this')
    assert.deepEqual(sent[0].slice(-9), ['-c', 'cat | "$@"', 'sh', '/opt/gusta-hyper/bin/gusta', 'hyper', 'handover', '--request-file=/dev/stdin', '--project', 'x'])
  }
  await assert.rejects(handToServiceUser(['handover', '--request-file', path.join(dir, 'none')], { call: m.call, uid: 1000, platform: 'linux', fileOption: '--request-file' }), /Cannot read the request file/)
})

test('commands run as the other user with that user\'s home and none of the caller\'s settings', async () => {
  const { call } = machine({ users: ['gusta', 'gusta-work'] })
  const argv = ['gh', 'auth', 'status']
  // runuser and sudo -H both set HOME to the target user's home.
  const root = await asProjectUser(argv, { call, uid: 0 })
  assert.deepEqual(root.slice(0, 5), ['runuser', '-u', 'gusta-work', '--', 'env'])
  assert.deepEqual(root.slice(-3), argv)
  for (const key of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'XDG_CONFIG_HOME']) assert.equal(root[root.indexOf(key) - 1], '-u')
  assert.deepEqual(await asProjectUser(argv, { call, uid: 990 }), ['sudo', '-n', '-H', '-u', 'gusta-work', '--', ...argv])
  assert.deepEqual(await asProjectUser(argv, { call, uid: 1000, interactive: true }), ['sudo', '-H', '-u', 'gusta-work', '--', ...argv])
  assert.equal(await asProjectUser(argv, { call: machine().call, uid: 0 }), null)

  const service = await asServiceUser(['node', 'cli'], { call, uid: 0 })
  assert.deepEqual([service[2], ...service.slice(-3)], ['gusta', 'XDG_RUNTIME_DIR=/run/user/990', 'node', 'cli'])
  assert.deepEqual(await asServiceUser(['node'], { call, uid: 1000 }), ['sudo', '-n', '-H', '-u', 'gusta', '--', 'env', 'XDG_RUNTIME_DIR=/run/user/990', 'node'])
  assert.deepEqual(await asServiceUser(['node'], { call, uid: 990 }), ['node'])
})
