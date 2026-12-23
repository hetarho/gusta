import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HYPER_USERS, asProjectUser, asServiceUser, ensureUsers, handToServiceUser, servicePath, serveRefusal } from '../src/hyper-users.mjs'

const line = 'gusta ALL=(ALL) NOPASSWD:ALL'
const no = (stderr = '', code = 1) => ({ code, stdout: '', stderr })
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

// A machine that remembers what the commands changed. No command runs.
function machine({ users = [], sudo = true, badSudoers = false, records = users, groups = 'gusta-work', projectId = 991, rules = 'User gusta-work is not allowed to run sudo on box.', broken = false, root = null, sudoers = null, paths = {}, copy = null, open = '', tools = true } = {}) {
  const state = { users: new Set(users), modes: {}, records: new Set(records), sudoers, linger: false, root, copy, tools, files: {}, removed: [] }
  const commands = []
  const ids = { gusta: 990, 'gusta-work': projectId }
  // Owner id and raw mode of a path, undefined when it is missing.
  const at = file => {
    const name = file.split('/').at(-1)
    if (file in paths) return paths[file]
    if (['/', '/etc', '/opt', '/usr', '/usr/local', '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/home'].includes(file)) return '0 41ed'
    if (['/bin', '/sbin'].includes(file)) return '0 a1ff'
    if (file === '/etc/gusta-hyper') return state.records.size ? '0 41ed' : undefined
    if (file.startsWith('/etc/gusta-hyper/')) return state.records.has(name) ? '0 81a4' : undefined
    if (file === '/opt/gusta-hyper') return state.copy ? '0 41ed' : undefined
    if (file === HYPER_USERS.root) return state.root ?? undefined
    return state.users.has(name) ? `${ids[name]} ${state.modes[file] ?? '41ed'}` : undefined
  }
  const call = async (command, args) => {
    commands.push([command, ...args].join(' '))
    if (command === 'sudo') {
      if (!sudo) return no('sudo: a password is required')
      ;[command, ...args] = args.includes('--') ? args.slice(args.indexOf('--') + 1) : args.slice(1)
    }
    if (args[1]?.startsWith('command -v')) return state.tools ? ok() : no()
    if (args[1]?.includes('install -y sudo')) { state.tools = true; return ok() }
    if (command === 'env' && args.includes('-l')) return state.tools ? ok(rules) : no('env: sudo: No such file')
    if (args.at(-1) === '--version') return broken ? no('no such library') : ok('1\n')
    if (command === 'sh' && args.length === 2) { state.records.add(args[1].split('/').at(-1)); return ok() }
    if (command === 'sh') { state.copy = args[6]; state.copyArgs = args; return ok() }
    const last = args.at(-1)
    if (command === 'id' && last === '-u') return ok(`${projectId}\n`)
    if (command === 'id') return ok(`${groups}\n`)
    if (command === 'getent') return state.users.has(last) ? ok(`${last}:x:${ids[last]}:${ids[last]}:Someone:/home/${last}:/bin/bash\n`) : no('', 2)
    if (command === 'useradd') state.users.add(last)
    if (command === 'chmod') state.modes[last] = '41c0'
    if (command === 'stat') { const found = args.slice(2).map(at); return found.includes(undefined) ? no('No such file') : ok(`${found.join('\n')}\n`) }
    if (command === 'find') return ok(open)
    if (command === 'cat' && last.startsWith('/etc/gusta-hyper/')) { const name = last.split('/').at(-1); return state.records.has(name) ? ok(`${ids[name]}\n`) : no() }
    if (command === 'cat' && last === '/opt/gusta-hyper/version') return state.copy ? ok(`${state.copy}\n`) : no()
    if (command === 'cat') return state.sudoers ? ok(state.sudoers) : no()
    if (command === 'visudo' && badSudoers) return no('syntax error near line 1')
    if (command === 'install' && last === HYPER_USERS.root) state.root = '990 41ed'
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
const changing = commands => commands.filter(command => /^(sudo -n )?(useradd|usermod|chmod|visudo|install|loginctl enable-linger|sh -c)\b/.test(command) && !command.includes('sh -c command -v'))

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
    [{ root: '1000 41c0' }, /\/srv\/gusta exists and is not a folder of GUSTA/],
    [{ users: [], root: '990 41c0' }, /\/srv\/gusta exists/],
    [{ users: [], paths: { '/home/gusta': '1000 41ed' } }, /\/home\/gusta exists without/],
    [{ paths: { '/home/gusta-work': '1000 41ed' } }, /\/home\/gusta-work, the home of gusta-work, is not a folder of that user/],
    [{ paths: { '/home/gusta': '990 a1ff' } }, /\/home\/gusta, the home of gusta, is not/],
    // A record or a copy that someone else can change proves nothing.
    [{ paths: { '/etc/gusta-hyper': '0 41ff' } }, /Others than root can change \/etc\/gusta-hyper/],
    [{ users: [], paths: { '/etc/gusta-hyper': '1000 41ed' } }, /Others than root can change \/etc\/gusta-hyper/],
    [{ paths: { '/etc/gusta-hyper/gusta': '1000 81a4' } }, /gusta exists and GUSTA did not create it/],
    [{ paths: { '/opt': '0 41fd' } }, /Others than root can change \/opt/],
    [{ copy: 'one', paths: { '/opt/gusta-hyper': '991 41ed' } }, /\/opt\/gusta-hyper exists and is not GUSTA's copy/],
    [{ copy: 'one', open: '/opt/gusta-hyper/gusta/src/index.mjs' }, /\/opt\/gusta-hyper exists and is not GUSTA's copy/],
    [{ paths: { '/opt/gusta-hyper': '0 41ed' } , open: '/opt/gusta-hyper/version' }, /\/opt\/gusta-hyper exists and is not GUSTA's copy/],
  ]) {
    const m = machine({ users, ...options })
    const result = await ensureUsers({ ...m, uid: 0 })
    assert.match(result.failed, text)
    assert.deepEqual(changing(m.commands), [])
  }
  const sudoless = await ensureUsers({ call: async () => ({ ...no(), missing: true }), uid: 1000 })
  assert.match(sudoless.failed, /Run this once as root/)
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

test('root on a server without sudo installs it before anything else', async () => {
  const m = machine({ tools: false })
  assert.deepEqual(await ensureUsers({ ...m, uid: 0 }), { ran: ['install sudo', ...created] })
  const again = machine({ tools: false, users: ['gusta', 'gusta-work'], rules: 'User gusta-work may run the following commands on box:' })
  const result = await ensureUsers({ ...again, uid: 0 })
  assert.match(result.failed, /gusta-work has sudo rights/)
  assert.equal(again.state.sudoers, null)
})

test('a private root folder of the service user is opened and a copy that cannot run is reported', async () => {
  const m = machine({ users: ['gusta', 'gusta-work'], root: '990 41c0', broken: true })
  const result = await ensureUsers({ ...m, uid: 0 })
  assert.ok(result.ran.includes('chmod 0755 /srv/gusta'))
  assert.match(result.failed, /gusta cannot run \/opt\/gusta-hyper\/bin\/gusta: no such library/)
})

test('the copy script replaces the copy only from a source that the project user cannot change', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gusta-copy-')), umask = process.umask(0o022)
  t.after(() => { process.umask(umask); rmSync(dir, { recursive: true, force: true }) })
  const from = path.join(dir, '.nvm', 'package'), copy = path.join(dir, 'copy'), node = path.join(dir, 'fake node'), tools = path.join(dir, 'tools')
  for (const folder of [tools, path.join(from, 'bin'), path.join(from, 'hyper', 'dist')]) mkdirSync(folder, { recursive: true })
  const cli = path.join(from, 'bin', 'gusta.mjs')
  for (const file of ['bin/gusta.mjs', 'hyper/dist/index.html', 'bin/.env', 'bin/notes.txt']) { writeFileSync(path.join(from, file), ''); chmodSync(path.join(from, file), 0o644) }
  const executable = (file, text) => { writeFileSync(file, `#!/bin/sh\n${text}\n`); chmodSync(file, 0o700) }
  executable(node, 'echo "$@"')
  // Only root may give files away. The accounts do not exist here, so `id` answers for them.
  executable(path.join(tools, 'chown'), 'echo "$2" >> "' + dir + '/owners"')
  const accounts = (uid, gid) => executable(path.join(tools, 'id'), `case "$1 $2" in "-u gusta-work") echo ${uid};; "-G gusta-work") echo ${gid};; *) echo 990;; esac`)
  // Notes what is checked and leaves out the folders above this test, such as a temporary folder that everyone may write.
  executable(path.join(tools, 'find'), `for a; do shift; echo "$a" >> "${dir}/checked"; case "${dir}" in "$a"/*) ;; *) set -- "$@" "$a";; esac; done; exec /usr/bin/find "$@"`)
  const m = machine()
  await ensureUsers({ ...m, uid: 0 })
  const [flag, script, name, , , launcher] = m.state.copyArgs.map(arg => arg.replaceAll('/opt/gusta-hyper', copy))
  const make = version => execFileSync('sh', [flag, script, name, node, from, launcher, version, 'bin', 'hyper/dist', 'absent'], { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, stdio: 'pipe' })
  const { uid, gid } = statSync(cli)
  accounts(uid + 1, gid + 1)
  // Folders of someone else beside the copy stay.
  for (const suffix of ['new', 'old']) mkdirSync(`${copy}.${suffix}`)
  for (const version of ['one', 'two']) make(version)
  const checked = readFileSync(path.join(dir, 'checked'), 'utf8').split('\n')
  for (const file of ['/', dir, node, from, `${from}/hyper`, `${from}/bin`, cli, `${from}/hyper/dist/index.html`]) assert.ok(checked.includes(file), file)
  assert.equal(execFileSync(path.join(copy, 'bin', 'gusta'), ['hyper', 'a b'], { encoding: 'utf8' }), `${copy}/gusta/bin/gusta.mjs hyper a b\n`)
  assert.deepEqual([readdirSync(path.join(copy, 'gusta')).sort(), readdirSync(path.join(copy, 'gusta', 'bin')).sort()], [['bin', 'hyper'], ['gusta.mjs', 'notes.txt']])
  // A file nobody else could reach where it was installed is open to the service user's group alone.
  assert.equal(execFileSync('find', [path.join(copy, 'gusta'), '-perm', '/027'], { encoding: 'utf8' }), '')
  assert.equal(statSync(path.join(copy, 'gusta', 'bin', 'notes.txt')).mode & 0o777, 0o640)
  assert.match(readFileSync(path.join(dir, 'owners'), 'utf8'), /^0:0\n0:990\n/)
  assert.deepEqual([copy, path.join(copy, 'bin'), path.join(copy, 'version')].map(file => statSync(file).mode & 0o777), [0o755, 0o755, 0o644])

  const refused = text => { assert.throws(() => make('three'), text); assert.equal(readFileSync(path.join(copy, 'version'), 'utf8'), 'two\n') }
  accounts(uid, gid + 1)
  refused(/gusta-work can change the installed Node\.js or GUSTA: .*fake node/)
  accounts(uid + 1, gid + 1)
  // A closed folder above it does not help: the same file may have another name elsewhere.
  linkSync(cli, path.join(dir, 'other name'))
  chmodSync(path.join(dir, '.nvm'), 0o700)
  chmodSync(cli, 0o646)
  refused(/gusta-work can change .*bin\/gusta\.mjs/)
  chmodSync(cli, 0o664)
  make('two')
  accounts(uid + 1, `${gid + 1} ${gid}`)
  refused(/gusta-work can change .*bin\/gusta\.mjs/)
  accounts(uid + 1, gid + 1)
  // `ls` marks an access list, which may name the project user.
  executable(path.join(tools, 'ls'), 'shift; for file; do echo "-rw-rw-r--+ 1 owner owner 0 $file"; done')
  refused(/gusta-work can change .*-rw-rw-r--\+/)
  rmSync(path.join(tools, 'ls'))
  executable(path.join(tools, 'xargs'), 'exit 123')
  refused(/Could not check who can change/)
  rmSync(path.join(tools, 'xargs'))
  symlinkSync(node, path.join(from, 'bin', 'secret'))
  refused(/contains a link: .*secret/)
  rmSync(path.join(from, 'bin', 'secret'))
  executable(path.join(tools, 'mv'), 'case "$2" in */new) exit 1;; esac; PATH=/usr/bin:/bin exec mv "$@"')
  refused(/Could not put the new copy in place/)
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('copy')), ['copy', 'copy.new', 'copy.old'])
})

test('another build of the same version replaces the copy', async () => {
  const m = machine()
  await ensureUsers({ ...m, uid: 0, build: async () => 'one' })
  assert.deepEqual(await ensureUsers({ ...m, uid: 0, build: async () => 'one' }), { ran: [] })
  assert.deepEqual(await ensureUsers({ ...m, uid: 0, build: async () => 'two' }), { ran: ['copy Node.js and GUSTA to /opt/gusta-hyper'] })
})

test('the server runs only as the service user and only with project sessions of their own user', async () => {
  const users = ['gusta', 'gusta-work'], launcher = async () => ({ projectLauncher() {} })
  const refusal = (uid, options = {}, load = launcher) => serveRefusal({ call: machine({ users, ...options }).call, uid, platform: 'linux', load })
  assert.equal(await refusal(990), null)
  for (const uid of [0, 1000]) assert.match(await refusal(uid), /runs only as gusta/)
  assert.match(await refusal(0, { users: [] }), /runs only as gusta/)
  for (const load of [async () => null, async () => ({})]) assert.match(await refusal(990, {}, load), /cannot run project sessions as gusta-work yet/)
  // The launcher is there, but nothing can become the project user.
  assert.match(await refusal(990, { users: ['gusta'] }), /Project sessions cannot run as gusta-work/)
  assert.match(await refusal(990, { sudo: false }), /cannot run as gusta-work: sudo: a password is required/)
  assert.match(await refusal(990, { groups: 'gusta-work docker' }), /Remove it from: docker/)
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
  const { call } = machine({ users: ['gusta', 'gusta-work'] }), fs = folders({ '/usr': [0, 0o755], '/usr/bin': [0, 0o755], '/home': [0, 0o755], '/home/gusta': [990, 0o700] })
  const argv = ['gh', 'auth', 'status']
  // runuser and sudo -H both set HOME to the target user's home.
  const root = await asProjectUser(argv, { call, uid: 0 })
  assert.deepEqual(root.slice(0, 5), ['runuser', '-u', 'gusta-work', '--', 'env'])
  assert.deepEqual(root.slice(-3), argv)
  for (const key of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'XDG_CONFIG_HOME']) assert.equal(root[root.indexOf(key) - 1], '-u')
  assert.deepEqual(await asProjectUser(argv, { call, uid: 990 }), ['sudo', '-n', '-H', '-u', 'gusta-work', '--', ...argv])
  assert.deepEqual(await asProjectUser(argv, { call, uid: 1000, interactive: true }), ['sudo', '-H', '-u', 'gusta-work', '--', ...argv])
  assert.equal(await asProjectUser(argv, { call: machine().call, uid: 0 }), null)

  const servicePATH = `PATH=${await servicePath({ uid: 990, home: '/home/gusta' }, { call, fs })}`
  const service = await asServiceUser(['node', 'cli'], { call, fs, uid: 0 })
  assert.deepEqual([service[2], ...service.slice(-4)], ['gusta', 'XDG_RUNTIME_DIR=/run/user/990', servicePATH, 'node', 'cli'])
  assert.deepEqual(await asServiceUser(['node'], { call, fs, uid: 1000 }), ['sudo', '-n', '-H', '-u', 'gusta', '--', 'env', 'XDG_RUNTIME_DIR=/run/user/990', servicePATH, 'node'])
  assert.deepEqual(await asServiceUser(['node'], { call, uid: 990 }), ['node'])
})

// `tree`: path → [owner, mode, link target], where the group has the owner's id. A folder is any path with something below it.
function folders(tree) {
  const missing = () => Object.assign(new Error('none'), { code: 'ENOENT' })
  const all = { '/': [0, 0o755], ...tree }
  return {
    lstat: async file => { if (!all[file]) throw missing(); if (all[file] === 'closed') throw Object.assign(new Error('closed'), { code: 'EACCES' }); const [uid, mode, target] = all[file]; return { uid, gid: uid, mode, isSymbolicLink: () => Boolean(target) } },
    readlink: async file => all[file][2],
    readdir: async file => { if (!all[file]) throw missing(); return Object.keys(all).filter(name => name !== '/' && path.dirname(name) === file).map(name => path.basename(name)) },
  }
}

test('the PATH of the service user holds only folders and programs that nobody else can change', async () => {
  const base = { '/usr': [0, 0o755], '/usr/bin': [0, 0o755], '/usr/sbin': [0, 0o755], '/usr/local': [0, 0o755], '/usr/local/bin': [0, 0o755], '/usr/local/sbin': [0, 0o755],
    '/bin': [0, 0o777, 'usr/bin'], '/sbin': [0, 0o777, 'usr/sbin'], '/home': [0, 0o755], '/home/gusta': [990, 0o700], '/home/gusta-work': [991, 0o700], '/srv': [0, 0o755], '/srv/work': [991, 0o755] }
  const home = '/home/gusta', local = `${home}/.local`, bin = `${local}/bin`
  const own = { [local]: [990, 0o755], [bin]: [990, 0o755] }
  const pathOf = async (tree, group = 'gusta:x:990:') => (await servicePath({ uid: 990, home }, { call: async () => ok(group), fs: folders({ ...base, ...tree }) })).split(':').slice(1)
  const system = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin'], all = [bin, ...system]
  assert.deepEqual(await pathOf({}), all)
  const claude = { ...own, [`${local}/share`]: [990, 0o755], [`${local}/share/claude`]: [990, 0o755], [`${bin}/claude`]: [990, 0o777, '../share/claude'] }
  assert.deepEqual(await pathOf(claude), all)
  // The user's own group may write, as long as nobody else is in it.
  const shared = { ...claude, [local]: [990, 0o775], [bin]: [990, 0o775] }
  assert.deepEqual(await pathOf(shared), all)
  for (const group of ['gusta:x:990:gusta-work', '']) assert.deepEqual(await pathOf(shared, group), system)
  for (const [tree, left] of [
    [{ [home]: [991, 0o755] }, bin],
    [{ ...own, [local]: [990, 0o777] }, bin],
    [{ [local]: [990, 0o755], [bin]: [990, 0o777, '/srv/work'] }, bin],
    [{ ...own, [`${bin}/git`]: [990, 0o777, '/srv/work/git'], '/srv/work/git': [0, 0o755] }, bin],
    // The link that is there now is safe, but the project user could put another one in its place or fill the empty name.
    [{ ...own, [`${bin}/git`]: [990, 0o777, '/srv/work/git'], '/srv/work/git': [0, 0o777, '/usr/bin/git'], '/usr/bin/git': [0, 0o755] }, bin],
    [{ ...own, [`${bin}/git`]: [990, 0o777, '/srv/work/none'] }, bin],
    [{ ...own, [`${bin}/git`]: [991, 0o755] }, bin],
    [{ ...own, [`${bin}/git`]: [990, 0o777, 'git'] }, bin],
    [{ [local]: 'closed' }, bin],
    [{ '/usr/local/bin/git': [0, 0o777, '/srv/work/git'] }, '/usr/local/bin'],
    [{ '/usr/local/bin': [0, 0o777] }, '/usr/local/bin'],
    [{ '/usr/sbin': [991, 0o755] }, '/usr/sbin'],
  ]) assert.deepEqual(await pathOf(tree), all.filter(folder => folder !== left), JSON.stringify(tree))
})
