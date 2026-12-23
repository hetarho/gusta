import test from 'node:test'
import assert from 'node:assert/strict'
import { HYPER_USERS, asProjectUser, asServiceUser, ensureUsers } from '../src/hyper-users.mjs'

const line = 'gusta ALL=(ALL) NOPASSWD:ALL'
const no = (stderr = '', code = 1) => ({ code, stdout: '', stderr })
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

// A machine that remembers what the commands changed. No command runs.
function machine({ users = [], sudo = true, badSudoers = false, comments = {}, groups = 'gusta-work', projectId = 991, rules = '', unreachable = false } = {}) {
  const state = { users: new Set(users), modes: {}, sudoers: null, linger: false, root: null, files: {}, removed: [] }
  const commands = []
  const ids = { gusta: 990, 'gusta-work': projectId }
  const marks = { gusta: 'gusta-hyper-service', 'gusta-work': 'gusta-hyper-project', ...comments }
  const call = async (command, args) => {
    commands.push([command, ...args].join(' '))
    if (command === 'sudo') {
      if (!sudo) return no('sudo: a password is required')
      ;[command, ...args] = args.slice(1)
    }
    if (command === 'env' && args.includes('-l')) return ok(rules)
    if (args.includes('sh')) return ok(unreachable ? 'unreachable\n' : '')
    if (command === 'id') return ok(`${groups}\n`)
    const last = args.at(-1)
    if (command === 'getent') return state.users.has(last) ? ok(`${last}:x:${ids[last]}:${ids[last]}:${marks[last]}:/home/${last}:/bin/bash\n`) : no('', 2)
    if (command === 'useradd') state.users.add(last)
    if (command === 'chmod') state.modes[last] = '700'
    if (command === 'stat') return last === HYPER_USERS.root ? (state.root ? ok(state.root) : no()) : ok(`${state.modes[last] ?? '755'}\n`)
    if (command === 'cat') return state.sudoers ? ok(state.sudoers) : no()
    if (command === 'visudo' && badSudoers) return no('syntax error near line 1')
    if (command === 'install' && last === HYPER_USERS.root) state.root = 'gusta 755\n'
    else if (command === 'install') state.sudoers = state.files[args.at(-2)]
    if (command === 'loginctl') { if (args[0] === 'show-user') return state.linger ? ok('yes\n') : no(); state.linger = true }
    return ok()
  }
  const fs = { mkdtemp: async () => '/tmp/draft', writeFile: async (file, text) => { state.files[file] = text }, rm: async folder => { state.removed.push(folder) } }
  return { state, commands, call, fs }
}
const created = [
  'useradd --create-home --home-dir /home/gusta --user-group --shell /bin/bash --comment gusta-hyper-service gusta',
  'chmod 0700 /home/gusta',
  'useradd --create-home --home-dir /home/gusta-work --user-group --shell /bin/bash --comment gusta-hyper-project gusta-work',
  'chmod 0700 /home/gusta-work',
  'visudo -cf /tmp/draft/gusta-hyper',
  'install -m 0440 /tmp/draft/gusta-hyper /etc/sudoers.d/gusta-hyper',
  'loginctl enable-linger gusta',
  'install -d -o gusta -g gusta -m 0755 /srv/gusta',
]
const changing = commands => commands.filter(command => /^(sudo -n )?(useradd|usermod|chmod|visudo|install|loginctl enable-linger)\b/.test(command))

test('ensureUsers creates everything once, as root and through sudo', async () => {
  for (const [uid, prefix] of [[0, ''], [1000, 'sudo -n ']]) {
    const m = machine()
    assert.deepEqual(await ensureUsers({ ...m, uid }), { ran: created })
    assert.deepEqual(changing(m.commands), created.map(command => prefix + command))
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
  assert.deepEqual(ownerOnly, [
    ...created.slice(0, 4).map(command => `sudo ${command}`),
    `echo '${line}' | sudo visudo -cf - && echo '${line}' | sudo install -m 0440 /dev/stdin /etc/sudoers.d/gusta-hyper`,
    ...created.slice(6).map(command => `sudo ${command}`),
  ])
})

test('an account GUSTA did not create or that has rights is reported and never changed', async () => {
  const users = ['gusta', 'gusta-work']
  for (const [options, text] of [
    [{ comments: { gusta: 'Someone' } }, /gusta exists and GUSTA did not create it/],
    [{ comments: { 'gusta-work': '' } }, /gusta-work exists and GUSTA did not create it/],
    [{ groups: 'gusta-work sudo docker' }, /Remove it from: sudo, docker/],
    [{ projectId: 990 }, /user ids of their own/],
    [{ rules: 'User gusta-work may run the following commands on box:\n    (ALL) ALL\n' }, /gusta-work has sudo rights/],
  ]) {
    const m = machine({ users, ...options })
    const result = await ensureUsers({ ...m, uid: 0 })
    assert.match(result.failed, text)
    assert.deepEqual(changing(m.commands), [])
  }
  const foreign = machine({ users, comments: { gusta: 'Someone' } })
  assert.equal(await asServiceUser(['node'], { call: foreign.call, uid: 0 }), null)
})

test('an install the service user cannot reach fails the preparation', async () => {
  const result = await ensureUsers({ ...machine({ unreachable: true }), uid: 0 })
  assert.match(result.failed, /Install Node\.js and GUSTA for every user/)
  assert.deepEqual(result.ran, created)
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
