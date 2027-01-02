import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_USERS, PROJECT_CODE, asProjectUser, asServiceUser, developmentRun, ensureProfiles, ensureUsers, handToServiceUser, inspectUsers, profilesProblem, projectAccess, projectCodeRefusal, renewRuntime, run, servicePath, serveRefusal } from '../src/host-users.mjs'
import { projectId } from '../src/web-contract.mjs'
import { projectLauncher } from '../src/host-launch.mjs'

const line = 'gusta ALL=(ALL) NOPASSWD:ALL'
const no = (stderr = '', code = 1) => ({ code, stdout: '', stderr })
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

// A machine that remembers what the commands changed. No command runs.
function machine({ users = [], sudo = true, badSudoers = false, records = users, groups = 'gusta-work', projectId = 991, rules = 'User gusta-work is not allowed to run sudo on box.', broken = false, root = null, sudoers = null, paths = {}, copy = null, running = null, copyFails = '', open = '', tools = true, unmapped = false, stranger = '', registry = null, unusable = '' } = {}) {
  const state = { users: new Set(users), modes: {}, records: new Set(records), sudoers, linger: false, root, copy, running, tools, files: {}, removed: [], shared: false }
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
    if (file === '/opt/gusta-hyper-running') return state.running ? '0 41ed' : undefined
    if (file.startsWith('/var/lib/gusta-accounts')) return state.shared ? { 'gusta-accounts': '0 41ed', profiles: '990 41c0', work: '991 41c0' }[name] : undefined
    if (file === HOST_USERS.root) return state.root ?? undefined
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
    if (args.includes('service-check')) { state.serviceCheck = args[args.indexOf('service-check') - 1]; return stranger ? no(`${stranger} is not a sign-in file`) : state.unlinked ? no('auth.json does not lead to the shared sign-in.') : ok() }
    if (args.includes('check')) { state.checked = args.slice(args.indexOf('check') + 2); return unusable ? no(unusable) : ok() }
    if (args[3] === '/var/lib/gusta-accounts') { state.shareArgs = args; if (unmapped || stranger) return no(unmapped ? 'This server cannot map' : `${stranger} is not a sign-in file`); state.shared = true; state.unlinked = false; return ok() }
    if (args.at(-1)?.endsWith('/gusta/accounts')) return registry ? ok(JSON.stringify(registry)) : no()
    if (command === 'sh' && args.length === 2) { state.records.add(args[1].split('/').at(-1)); return ok() }
    if (command === 'sh' && copyFails) return no(copyFails)
    if (command === 'sh') { state[args[1].includes('/opt/gusta-hyper-running') ? 'running' : 'copy'] = args[6]; state.copyArgs = args; return ok() }
    const last = args.at(-1)
    if (command === 'id' && last === '-u') return ok(`${projectId}\n`)
    if (command === 'id') return ok(`${groups}\n`)
    if (command === 'getent') return state.users.has(last) ? ok(`${last}:x:${ids[last]}:${ids[last]}:Someone:/home/${last}:/bin/bash\n`) : no('', 2)
    if (command === 'useradd') state.users.add(last)
    if (command === 'chmod') state.modes[last] = '41c0'
    if (command === 'stat' && args[1].endsWith('%n')) return ok(args.slice(2).filter(at).map(file => `${at(file)} ${file}`).join('\n'))
    if (command === 'stat') { const found = args.slice(2).map(at); return found.includes(undefined) ? no('No such file') : ok(`${found.join('\n')}\n`) }
    if (command === 'find') return ok(open)
    if (command === 'cat' && last.startsWith('/etc/gusta-hyper/')) { const name = last.split('/').at(-1); return state.records.has(name) ? ok(`${ids[name]}\n`) : no() }
    if (command === 'cat' && last === '/opt/gusta-hyper/version') return state.copy ? ok(`${state.copy}\n`) : no()
    if (command === 'cat' && last === '/opt/gusta-hyper-running/version') return state.running ? ok(`${state.running}\n`) : no()
    if (command === 'cat') return state.sudoers ? ok(state.sudoers) : no()
    if (command === 'visudo' && badSudoers) return no('syntax error near line 1')
    if (command === 'install' && last === HOST_USERS.root) state.root = '990 41ed'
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
  'visudo -cf /tmp/draft/sudoers',
  'install -m 0440 /tmp/draft/sudoers /etc/sudoers.d/gusta-hyper',
  'loginctl enable-linger gusta',
  'install -d -o gusta -g gusta -m 0755 /srv/gusta',
  'copy Node.js and GUSTA to /opt/gusta-hyper',
]
const share = 'share the sign-ins in /var/lib/gusta-accounts'
const changing = commands => commands.filter(command => /^(sudo -n )?(useradd|usermod|chmod|visudo|install|loginctl enable-linger|sh -c)\b/.test(command) && !/sh -c (command -v|find )/.test(command))

test('ensureUsers creates everything once, as root and through sudo', async () => {
  for (const [uid, prefix] of [[0, ''], [1000, 'sudo -n ']]) {
    const m = machine()
    assert.deepEqual(await ensureUsers({ ...m, uid }), { ran: [...created, share] })
    const plain = command => command.replaceAll("'", '')
    assert.deepEqual(changing(m.commands).slice(0, -2), created.slice(0, -1).map(command => prefix + plain(command)))
    for (const command of changing(m.commands).slice(-2)) assert.ok(command.startsWith(`${prefix}sh -c set -e`))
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
  assert.deepEqual(ownerOnly.slice(0, -2), [
    ...created.slice(0, 6).map(command => `sudo ${command}`),
    "sudo env LC_ALL=C sudo -l -U gusta-work | grep 'is not allowed to run sudo'",
    `sudo test -e /etc/sudoers.d/gusta-hyper || { echo '${line}' | sudo visudo -cf - && echo '${line}' | sudo install -m 0440 /dev/stdin /etc/sudoers.d/gusta-hyper; }`,
    ...created.slice(8, -1).map(command => `sudo ${command}`),
  ])
  // Pasted into a shell, the line gives sudo the same words as the command GUSTA would run.
  const words = execFileSync('sh', ['-c', `sudo() { printf '%s\\0' "$@"; }\n${ownerOnly.at(-2)}`], { encoding: 'utf8' }).split('\0').slice(0, -1)
  const own = machine()
  await ensureUsers({ ...own, uid: 0 })
  assert.deepEqual(words, ['sh', ...own.state.copyArgs])
  assert.ok(ownerOnly.at(-1).startsWith("sudo sh -c 'set -e"))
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
  assert.deepEqual(await ensureUsers({ ...m, uid: 0 }), { ran: ['install sudo', ...created, share] })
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
  const dir = mkdtempSync(path.join(tmpdir(), 'gusta-copy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const from = path.join(dir, '.nvm', 'package'), copy = path.join(dir, 'copy'), node = path.join(dir, 'fake node'), tools = path.join(dir, 'tools')
  // The installed package is readable for everyone, whatever the umask of the session that runs this.
  for (const folder of [tools, path.join(from, 'bin'), path.join(from, 'web', 'dist')]) { mkdirSync(folder, { recursive: true }); chmodSync(folder, 0o755) }
  for (const file of ['bin/gusta.mjs', 'web/dist/index.html', 'bin/.env']) { writeFileSync(path.join(from, file), ''); chmodSync(path.join(from, file), 0o644) }
  const executable = (file, text) => { writeFileSync(file, `#!/bin/sh\n${text}\n`); chmodSync(file, 0o700) }
  executable(node, 'echo "$@"')
  // Only root may give files to root or become another user.
  executable(path.join(tools, 'chown'), '')
  const probed = answer => executable(path.join(tools, 'runuser'), answer)
  const m = machine()
  await ensureUsers({ ...m, uid: 0 })
  const [flag, script, name, , , launcher, , probe] = m.state.copyArgs.map(arg => arg.replaceAll('/opt/gusta-hyper', copy))
  const make = version => execFileSync('sh', [flag, script, name, node, from, launcher, version, probe, 'bin', 'web/dist', 'absent'], { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, stdio: 'pipe' })
  // Root names every file and folder for the probe, whatever the project user may list.
  probed(`cat > "${dir}/list"; echo checked`)
  // Folders of someone else beside the copy stay.
  for (const suffix of ['new', 'old']) mkdirSync(`${copy}.${suffix}`)
  for (const version of ['one', 'two']) make(version)
  const listed = readFileSync(path.join(dir, 'list'), 'utf8').split('\0')
  for (const file of ['/', dir, node, from, `${from}/web`, `${from}/bin`, `${from}/bin/gusta.mjs`, `${from}/web/dist/index.html`]) assert.ok(listed.includes(file), file)
  assert.equal(execFileSync(path.join(copy, 'bin', 'gusta'), ['hyper', 'a b'], { encoding: 'utf8' }), `${copy}/gusta/bin/gusta.mjs hyper a b\n`)
  assert.deepEqual([readdirSync(path.join(copy, 'gusta')).sort(), readdirSync(path.join(copy, 'gusta', 'bin'))], [['bin', 'web'], ['gusta.mjs']])
  assert.equal(execFileSync('find', [copy, '-perm', '/022', '-o', '!', '-perm', '-044'], { encoding: 'utf8' }), '')

  // The probe runs here as the user who owns the source, so it finds something to change.
  probed('shift 3; exec "$@"')
  assert.throws(() => make('three'), /gusta-work can change the installed Node\.js or GUSTA: .*fake node/s)
  probed('exit 1')
  assert.throws(() => make('three'), /could not be checked for/)
  probed('echo checked')
  chmodSync(path.join(from, 'bin', 'gusta.mjs'), 0o600)
  assert.throws(() => make('three'), /Others may not read .*bin\/gusta\.mjs/)
  chmodSync(path.join(from, 'bin', 'gusta.mjs'), 0o644)
  symlinkSync(node, path.join(from, 'bin', 'secret'))
  assert.throws(() => make('three'), /contains a link: .*secret/)
  rmSync(path.join(from, 'bin', 'secret'))
  executable(path.join(tools, 'mv'), 'case "$2" in */new) exit 1;; esac; PATH=/usr/bin:/bin exec mv "$@"')
  assert.throws(() => make('three'), /Could not put the new copy in place/)
  assert.equal(readFileSync(path.join(copy, 'version'), 'utf8'), 'two\n')
  assert.deepEqual(readdirSync(dir).sort(), ['.nvm', 'copy', 'copy.new', 'copy.old', 'fake node', 'list', 'tools'])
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

// Who may run project code, by machine. Each row: the machine, the answers of single commands on it that differ, the first line
// of the refusal for the project user, the service user, an owner's account and root (null: it may), and the lines below it.
const { noUser: { en: NO_USER }, notIts: { en: NOT_ITS } } = PROJECT_CODE
const both = ['gusta', 'gusta-work'], records = '/etc/gusta-hyper', onlyProject = [null, NOT_ITS, NOT_ITS, NOT_ITS], none = Array(4).fill(NO_USER)
const denied = what => no(`cannot read ${what}: Permission denied`)
const HOSTS = [
  ['both accounts', { users: both }, {}, onlyProject],
  // The project user is told the problem alone: the project's own session is what it is.
  ["both accounts, the project account's groups not read", { users: both }, { 'id -Gn gusta-work': no() }, ['', NOT_ITS, NOT_ITS, NOT_ITS], /^gusta-work must be in no group but its own, and its groups could not be read\.$/],
  ['both accounts, the project account in another group', { users: both, groups: 'gusta-work docker' }, {}, ['', NOT_ITS, NOT_ITS, NOT_ITS], /Remove it from: docker/],
  ['both accounts with one id', { users: both, projectId: 990 }, {}, ['', '', NOT_ITS, NOT_ITS], /user ids of their own, other than 0/],
  ['both accounts, the project account with the id 0', { users: both, projectId: 0 }, {}, Array(4).fill(NOT_ITS), /user ids of their own, other than 0/],
  ['the service account alone', { users: ['gusta'] }, {}, Array(4).fill(NOT_ITS)],
  ['the project account alone', { users: ['gusta-work'] }, {}, none],
  ['both accounts, GUSTA created neither', { users: both, records: [] }, {}, none, /The account gusta exists and GUSTA did not create it.*\n.*The account gusta-work exists and GUSTA did not create it/],
  ['both accounts, GUSTA did not create the service account', { users: both, records: ['gusta-work'] }, {}, none, /^The account gusta exists and GUSTA did not create it/],
  ['both accounts, GUSTA did not create the project account', { users: both, records: ['gusta'] }, {}, Array(4).fill(NOT_ITS), /^The account gusta-work exists and GUSTA did not create it/],
  ['both accounts, others than root can change the records folder', { users: both, paths: { [records]: '0 41ff' } }, {}, none, /^Others than root can change \/etc\/gusta-hyper/],
  ['neither account, others than root can change the records folder', { paths: { [records]: '1000 41ed' } }, {}, none, /^Others than root can change \/etc\/gusta-hyper/],
  ["a service account's record that does not hold its id", { users: both }, { 'cat /etc/gusta-hyper/gusta': ok('12\n') }, none, /^The account gusta exists/],
  ["a project account's record that does not hold its id", { users: both }, { 'cat /etc/gusta-hyper/gusta-work': ok('\n') }, Array(4).fill(NOT_ITS), /^The account gusta-work exists/],
  ["a service account's record that cannot be read", { users: both }, { 'cat /etc/gusta-hyper/gusta': denied('the record') }, none, /^The account gusta exists/],
  ["a project account's record that cannot be read", { users: both }, { 'cat /etc/gusta-hyper/gusta-work': denied('the record') }, Array(4).fill(NOT_ITS), /^The account gusta-work exists/],
]
// Machines that the inspection takes for one without a server, with nothing it reports as a problem.
const UNESTABLISHED = [
  ['getent is missing', {}, Object.fromEntries(both.map(name => [`getent passwd ${name}`, { ...no('spawn getent ENOENT'), missing: true }])), /the lookup of the account gusta failed \(spawn getent ENOENT\)/],
  ['an account lookup that ended with another code', {}, { 'getent passwd gusta-work': no('', 3) }, /the lookup of the account gusta-work failed \(exit code 3\)/],
  ['an account lookup answered with another name', {}, { 'getent passwd gusta': ok('someone:x:990:990::/home/someone:/bin/sh\n') }, /answered for the account gusta, but not with that account/],
  ['an account lookup answered without a numeric id', {}, { 'getent passwd gusta-work': ok('gusta-work:x:::/home/gusta-work:/bin/sh\n') }, /answered for the account gusta-work, but not with that account/],
  ['/ cannot be read', { paths: { '/': undefined } }, {}, /\/ or \/etc could not be read/],
  ['/etc cannot be read', { paths: { '/etc': undefined } }, {}, /\/ or \/etc could not be read/],
  ['the records folder cannot be read', {}, { [`stat -c %u %f ${records}`]: denied(records) }, /\/etc\/gusta-hyper could not be read \(cannot read \/etc\/gusta-hyper: Permission denied\)/],
  ['a records folder while neither account exists', { records: ['gusta'] }, {}, /\/etc\/gusta-hyper exists, but neither gusta nor gusta-work does/],
]
const answering = (options, answers) => { const { call } = machine(options); return async (command, args, more) => answers[[command, ...args].join(' ')] ?? call(command, args, more) }

test('project code runs as the project user of a host, and where there is no host as anyone but root', async () => {
  const asked = async (name, call, { projectId = 991 }, expected, below = /^$/) => {
    for (const [index, uid] of [projectId, 990, 1000, 0].entries()) {
      const refusal = await projectCodeRefusal({ call, uid, platform: 'linux' }), first = expected[index], text = `${name}, user id ${uid}`
      if (first === null) { assert.equal(refusal, null, text); continue }
      const lines = refusal.en.split('\n')
      if (first) assert.equal(lines.shift(), first, text)
      assert.match(lines.join('\n'), below, text)
      assert.equal(refusal.ko.split('\n').length, refusal.en.split('\n').length, text)
    }
  }
  for (const [name, options, answers, expected, below] of HOSTS) await asked(name, answering(options, answers), options, expected, below)
  for (const [name, options, answers, below] of UNESTABLISHED) await asked(name, answering(options, answers), options, none, below)
  await asked('an inspection that fails', async () => no('no such program'), {}, none, /the lookup of the account gusta failed \(no such program\)/)
  await asked('neither account and no records folder', answering({}, {}), {}, [null, null, null, NO_USER])
  // No account is inspected where no machine has a host.
  for (const platform of ['darwin', 'win32']) for (const uid of [undefined, 0, 990, 991, 1000]) {
    assert.equal(await projectCodeRefusal({ call: () => assert.fail('an account was inspected'), uid, platform }), null)
  }
})

test('what the inspection could not establish stays no problem for a server start, a development run and the first run', async () => {
  for (const [name, options, answers] of UNESTABLISHED) {
    const accounts = await inspectUsers({ call: answering(options, answers) })
    assert.deepEqual(accounts, { service: null, project: null, problems: [], absent: true }, name)
    assert.equal(developmentRun({ dev: true, uid: 1000, accounts }), true, name)
  }
})

test('only the service user of a complete server reaches projects as the project user', async () => {
  const users = ['gusta', 'gusta-work'], seen = []
  const access = (uid, options = {}, env = {}) => {
    const { call } = machine({ users, ...options })
    return projectAccess({ env, uid, platform: 'linux', call: (command, args, options) => { seen.push({ argv: [command, ...args], env: options?.env }); return call(command, args) } })
  }
  const dev = { GUSTA_HOST_DEV: '1' }
  for (const [uid, options, env] of [[0], [1000], [1000, {}, dev], [990, { users: ['gusta'] }], [990, { groups: 'gusta-work docker' }], [1000, { users: [] }], [0, { users: [] }, dev]]) {
    await assert.rejects(access(uid, options, env), /No project session starts/)
  }
  assert.equal(await access(1000, { users: [] }, dev), null)
  assert.equal(await projectAccess({ platform: 'darwin' }), null)
  const { project, as, admin } = await access(990)
  assert.deepEqual([project.uid, project.home], [991, '/home/gusta-work'])
  await as(['kill', '-s', 'TERM', '--', '-7'])
  await admin(['systemctl', 'stop', 'x.service'])
  const env = { PATH: process.env.PATH }
  assert.deepEqual(seen.at(-1), { argv: ['sudo', '-n', 'systemctl', 'stop', 'x.service'], env })
  assert.deepEqual(seen.at(-2), { argv: ['sudo', '-n', '-H', '-u', 'gusta-work', '--', 'kill', '-s', 'TERM', '--', '-7'], env })
})

// The project user of this machine can load the package only from `copy`, as when the package is in a private home.
function closedPackage(copy, folder = path.resolve('src')) {
  const { call } = machine({ users: ['gusta', 'gusta-work'] }), addresses = []
  const source = pathToFileURL(folder).href
  return { addresses, call: (command, args, options) => {
    const [program, ...rest] = args.slice(args.indexOf('--') + 1), at = rest.findIndex(arg => arg.startsWith('file:'))
    if (at < 0) return call(command, args)
    addresses.push([program, rest[at]])
    if (program !== `${copy}/bin/node` || !rest[at].startsWith(`file://${copy}/gusta/src/`)) return no('ERR_MODULE_NOT_FOUND')
    rest[at] = rest[at].replace(`file://${copy}/gusta/src`, source)
    // `sudo -H` sets the home of the project user, whatever account runs this test.
    return run(process.execPath, rest, { ...options, env: { ...options.env, HOME: '/home/gusta-work' } })
  } }
}
const upgraded = '/home/gusta/.local/share/gusta/versions/0.2.0/node_modules/@haeram/gusta/'

test('the project user loads a function from the root-owned copy, where it answers or fails as it does here', { skip: process.platform === 'win32' }, async () => {
  // A source folder with one function that refuses as a service does.
  const refusing = mkdtempSync(path.join(tmpdir(), 'gusta-refusing-'))
  writeFileSync(path.join(refusing, 'refusing.mjs'), "export function fail(what) { throw Object.assign(new Error(`There is no such ${what}.`), { statusCode: 404 }) }\n")
  try {
    for (const [from, copy] of [[upgraded, '/opt/gusta-hyper-running'], ['/opt/gusta-hyper/gusta/', '/opt/gusta-hyper']]) {
      const real = closedPackage(copy), made = closedPackage(copy, refusing)
      const load = async ({ call }) => (await projectAccess({ env: {}, uid: 990, platform: 'linux', from, call })).invoke
      assert.equal(await (await load(real))('./web-contract.mjs', 'projectId', '/'), projectId('/'))
      await assert.rejects((await load(made))('./refusing.mjs', 'fail', 'thing'), { statusCode: 404, message: 'There is no such thing.' })
      assert.deepEqual([...real.addresses, ...made.addresses], ['web-contract', 'refusing'].map(name => [`${copy}/bin/node`, `file://${copy}/gusta/src/${name}.mjs`]))
    }
  } finally { rmSync(refusing, { recursive: true, force: true }) }
})

test('what the project user\'s function is handed stays out of the argument list', { skip: process.platform === 'win32' }, async () => {
  const config = mkdtempSync(path.join(tmpdir(), 'gusta-invoke-')), before = process.env.XDG_CONFIG_HOME
  mkdirSync(path.join(config, 'gusta'))
  writeFileSync(path.join(config, 'gusta', 'LEARNED.json'), JSON.stringify({ schemaVersion: 1, defaults: [{ id: 'g1', line: 'Every project line', at: new Date().toISOString(), conversations: 3 }], candidates: [] }))
  process.env.XDG_CONFIG_HOME = config
  try {
    const { call } = closedPackage('/opt/gusta-hyper'), lists = []
    const { invoke } = await projectAccess({ env: {}, uid: 990, platform: 'linux', from: '/opt/gusta-hyper/gusta/', call: (command, args, options) => { lists.push([command, ...args].join(' ')); return call(command, args, options) } })
    // The function runs with the server's lines, as a project session does.
    assert.deepEqual(await invoke('./learned-defaults.mjs', 'handedDefaults'), ['Every project line'])
    assert.ok(lists.some(list => list.includes('learned-defaults.mjs')))
    assert.ok(lists.every(list => !list.includes('Every project line')))
    // Nor do the arguments: one can be a folder that a secret value names.
    const folder = path.join(config, 'hidden-data')
    mkdirSync(folder)
    assert.equal(await invoke('./web-contract.mjs', 'projectId', folder), projectId(folder))
    assert.ok(lists.every(list => !list.includes('hidden-data')))
  } finally {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
    rmSync(config, { recursive: true, force: true })
  }
})

test('project sessions find the programs of the copy first', async () => {
  for (const [from, copy] of [[upgraded, '/opt/gusta-hyper-running'], ['/opt/gusta-hyper/gusta/', '/opt/gusta-hyper']]) {
    const m = machine({ users: ['gusta', 'gusta-work'] })
    const users = await projectAccess({ env: {}, uid: 990, platform: 'linux', from, call: m.call })
    await projectLauncher({ users, env: {} }).ensure('claude')
    assert.equal(users.copy, copy)
    assert.match(m.commands.at(-1), new RegExp(`-u gusta-work -- env PATH=${copy}/bin:`))
  }
})

test('a start renews the copy of an upgraded version once and leaves the first version for a return', async () => {
  const m = machine({ users: ['gusta', 'gusta-work'], copy: 'first' })
  const renew = (build, options = {}) => { m.commands.length = 0; return renewRuntime({ env: {}, call: m.call, uid: 990, platform: 'linux', from: upgraded, build: async () => build, ...options }) }
  const copies = () => m.commands.filter(command => command.startsWith('sudo -n sh -c set -e'))
  for (const build of ['one', 'two']) {
    assert.equal(await renew(build), true)
    assert.equal(copies().length, 1)
    assert.ok(m.state.copyArgs[1].includes('mv -T "$new" /opt/gusta-hyper-running;'))
    assert.equal(m.state.copyArgs[4], upgraded)
    assert.match(m.state.running, new RegExp(`^gusta \\S+ ${build} node v`))
    assert.equal(await renew(build), false)
    assert.deepEqual(copies(), [])
  }
  assert.equal(m.state.copy, 'first')
  // The first version runs from its own copy, which is then the one that counts.
  m.state.copy = m.state.running
  assert.equal(await renew('two', { from: '/opt/gusta-hyper/gusta/' }), false)
  assert.deepEqual(copies(), [])
  // A development run and another platform have no project user and no copy.
  const none = machine()
  for (const options of [{ env: { GUSTA_HOST_DEV: '1' }, uid: 1000 }, { platform: 'darwin' }]) assert.equal(await renew('three', { call: none.call, ...options }), false)
  assert.equal(none.state.running, null)
})

test('a copy that cannot be renewed stops the start and says why', async () => {
  const users = ['gusta', 'gusta-work'], named = /project sessions need \/opt\/gusta-hyper-running to be a copy/
  for (const [options, why] of [
    [{ copyFails: 'No space left on device' }, /could not be renewed: No space left on device/],
    [{ running: 'one', open: '/opt/gusta-hyper-running/version' }, /not GUSTA's copy/],
    [{ paths: { '/opt': '0 41ff' } }, /Others than root can change \/opt/],
  ]) {
    const m = machine({ users, ...options })
    const failed = await renewRuntime({ env: {}, call: m.call, uid: 990, platform: 'linux', from: upgraded, build: async () => 'two' }).catch(error => error)
    assert.match(failed.message, named)
    assert.match(failed.message, why)
  }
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

  const servicePATH = 'PATH=/opt/gusta-hyper/bin:/home/gusta/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin'
  const service = await asServiceUser(['node', 'cli'], { call, uid: 0 })
  assert.deepEqual([service[2], ...service.slice(-4)], ['gusta', 'XDG_RUNTIME_DIR=/run/user/990', servicePATH, 'node', 'cli'])
  assert.deepEqual(await asServiceUser(['node'], { call, uid: 1000 }), ['sudo', '-n', '-H', '-u', 'gusta', '--', 'env', 'XDG_RUNTIME_DIR=/run/user/990', servicePATH, 'node'])
  assert.deepEqual(await asServiceUser(['node'], { call, uid: 990 }), ['node'])
  // A folder that someone else can change, itself or from above, is not on the PATH.
  for (const [paths, expected] of [
    [{ '/usr/local/bin': '0 41ff', '/usr/sbin': '991 41ed' }, '/opt/gusta-hyper/bin:/home/gusta/.local/bin:/usr/local/sbin:/usr/bin'],
    [{ '/usr/local': '0 41fd', '/home/gusta': '991 41ed' }, '/opt/gusta-hyper/bin:/usr/sbin:/usr/bin'],
  ]) assert.equal(await servicePath({ uid: 990, home: '/home/gusta' }, { call: machine({ users: ['gusta'], paths }).call }), expected)
})

test('accounts are shared when both users exist, and a server that cannot share them keeps its lobby', async () => {
  const users = ['gusta', 'gusta-work'], defaults = ['claude', 'default', '', 'codex', 'default', '']
  const registry = [{ tool: 'codex', label: 'team', dir: '/home/gusta/team' }, { tool: 'agy', label: 'team', dir: '/home/gusta/agy' }]
  const m = machine({ users, registry })
  assert.deepEqual(await ensureProfiles({ call: m.call, uid: 990 }), { ran: [share] })
  // agy keeps its sign-in in its profile, so it is not among the shared accounts.
  assert.deepEqual(m.state.shareArgs.slice(-9), [...defaults, 'codex', 'team', '/home/gusta/team'])
  assert.deepEqual(await ensureProfiles({ call: m.call, uid: 990 }), { ran: [] })
  assert.equal(await profilesProblem({ call: m.call, uid: 990 }), null)
  assert.deepEqual(m.state.checked, m.state.shareArgs.slice(-9))

  // A sign-out and a new sign-in of codex on the server leave a private file instead of the link.
  m.state.unlinked = true
  assert.match((await profilesProblem({ call: m.call, uid: 990 })).en, /does not lead to the shared sign-in/)
  assert.deepEqual(await ensureProfiles({ call: m.call, uid: 990 }), { ran: [share] })

  const old = machine({ unmapped: true })
  assert.deepEqual(await ensureUsers({ ...old, uid: 0 }), { ran: created, unshared: 'This server cannot map' })
  assert.match((await profilesProblem({ call: old.call, uid: 0 })).en, /work is not mounted for gusta-work\. Stop the server/)
  // Found later in a location that is set up.
  const planted = machine({ users, stranger: '/var/lib/gusta-accounts/profiles/claude-default/settings.json' })
  planted.state.shared = true
  assert.match((await ensureProfiles({ call: planted.call, uid: 0 })).failed, /settings\.json is not a sign-in file/)
  assert.match((await profilesProblem({ call: planted.call, uid: 0 })).en, /settings\.json is not a sign-in file/)
})

test('the share script moves each sign-in once and undoes a mount that maps nothing', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gusta-share-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = path.join(dir, 'shared'), tools = path.join(dir, 'tools'), team = path.join(dir, 'team profile'), unit = path.join(dir, 'gusta-accounts.service')
  const [service, project] = ['gusta', 'gusta-work'].map(name => path.join(dir, name))
  for (const folder of [tools, team, path.join(service, '.claude'), path.join(service, '.codex'), project]) mkdirSync(folder, { recursive: true })
  const tool = (name, text) => { writeFileSync(path.join(tools, name), `#!/bin/sh\n${text}\n`); chmodSync(path.join(tools, name), 0o700) }
  // Stands in for root, the two users and the mount: `mounted` is a link to the folder behind it.
  tool('chown', ''); tool('systemctl', `echo "$@" >> "${dir}/systemctl"`)
  tool('id', 'case $2 in gusta) echo 990;; *) echo 991;; esac')
  tool('getent', `echo "$2:x:1:1::${dir}/$2:/bin/sh"`)
  tool('runuser', 'shift 3; exec "$@"')
  tool('mountpoint', '[ -L "$2" ]')
  tool('mount', `echo "$3" > "${dir}/options"; rmdir "$5"; ln -s "$4" "$5"`)
  tool('umount', 'rm "$1"; mkdir "$1"')
  const mapping = answer => tool('stat', `case "$2 $3" in *%d*) echo 1:1;; */work) ${answer};; *) echo 990:990;; esac`)
  const m = machine({ users: ['gusta', 'gusta-work'] })
  await ensureProfiles({ call: m.call, uid: 0 })
  const [flag, script, name, , , forService, forProject] = m.state.shareArgs
  await profilesProblem({ call: m.call, uid: 990 })
  const accounts = ['claude', 'default', '', 'codex', 'default', '', 'codex', 'team', team]
  const share = () => execFileSync('sh', [flag, script, name, base, unit, forService, forProject, ...accounts], { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, stdio: 'pipe' })
  const reboot = () => execFileSync(path.join(tools, 'umount'), [path.join(base, 'work')])
  writeFileSync(path.join(service, '.claude', '.credentials.json'), 'one')
  writeFileSync(path.join(service, '.claude', 'settings.json'), '{}')
  writeFileSync(path.join(team, 'auth.json'), 'two')

  mapping('echo 990:990')
  assert.throws(share, /cannot map the owner of a mount/)
  assert.deepEqual([existsSync(base), existsSync(unit), readFileSync(path.join(service, '.claude', '.credentials.json'), 'utf8')], [false, false, 'one'])

  mapping(`[ -L "${base}/work" ] && echo 991:991 || echo 0:0`)
  share()
  const shared = file => readFileSync(path.join(base, 'profiles', file), 'utf8')
  assert.deepEqual([shared('claude-default/.credentials.json'), shared('codex-team/auth.json')], ['one', 'two'])
  assert.deepEqual(readdirSync(path.join(service, '.claude')), ['settings.json'])
  assert.deepEqual(readdirSync(path.join(base, 'profiles', 'claude-default')), ['.credentials.json'])
  // Each user reaches the same sign-in through a profile of its own, also before the first sign-in.
  assert.equal(readFileSync(path.join(team, 'auth.json'), 'utf8'), 'two')
  assert.equal(readFileSync(path.join(project, '.config/gusta/account-profiles/codex-team/auth.json'), 'utf8'), 'two')
  for (const home of [service, project]) assert.ok(lstatSync(path.join(home, '.codex', 'auth.json')).isSymbolicLink())
  assert.equal(readFileSync(path.join(dir, 'options'), 'utf8'), 'nosuid,nodev,X-mount.idmap=u:990:991:1 g:990:991:1\n')
  assert.match(readFileSync(unit, 'utf8'), /ExecStart=mount --bind -o "nosuid,nodev,X-mount\.idmap=u:990:991:1 g:990:991:1" \S+\/profiles \S+\/work\n/)
  assert.match(readFileSync(path.join(dir, 'systemctl'), 'utf8'), /enable gusta-accounts\.service/)

  const check = () => execFileSync('sh', ['-c', forProject, 'sh', 'check', path.join(base, 'work'), ...accounts], { env: { ...process.env, HOME: project }, stdio: 'pipe' })
  check()
  rmSync(path.join(project, '.codex', 'auth.json'))
  assert.throws(check, /does not lead to the shared sign-in/)
  reboot()
  assert.throws(check, /claude-default cannot be used by/)
  share()
  check()
  assert.equal(shared('claude-default/.credentials.json'), 'one')

  const serviceCheck = () => execFileSync('sh', ['-c', m.state.serviceCheck, 'service-check', path.join(base, 'profiles'), ...accounts], { env: { ...process.env, HOME: service }, stdio: 'pipe' })
  serviceCheck()
  rmSync(path.join(team, 'auth.json'))
  writeFileSync(path.join(team, 'auth.json'), 'newer')
  assert.throws(serviceCheck, /team profile\/auth\.json does not lead to the shared sign-in/)
  reboot(); share(); serviceCheck()
  assert.equal(shared('codex-team/auth.json'), 'newer')

  const planted = path.join(base, 'profiles', 'claude-default')
  for (const [plant, file] of [[() => writeFileSync(path.join(planted, 'settings.json'), '{}'), 'settings.json'], [() => symlinkSync(team, path.join(planted, 'link.lock')), 'link.lock']]) {
    reboot(); plant()
    for (const refused of [share, serviceCheck]) assert.throws(refused, new RegExp(`${file} is not a sign-in file`))
    rmSync(path.join(planted, file))
    share()
  }
})
