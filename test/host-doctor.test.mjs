import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, symlink, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { agentRows, blockingRows, inspect, openOwnerRows } from '../src/host-doctor.mjs'
import { versionRoot } from '../src/host-service.mjs'
import * as realUsers from '../src/host-users.mjs'

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const no = (code = 1) => ({ code, stdout: '', stderr: '' })
const settings = { agents: 'claude,codex,agy', 'agents-route': '-', 'web-hostnames': '-' }
const asProject = 'runuser -u gusta-work --'
const clean = 'env -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN -u GH_CONFIG_DIR -u XDG_CONFIG_HOME'
const ghProbe = `${asProject} ${clean} gh auth status`
const clientProbe = `${asProject} ${clean} gh --version`
const sshProbe = `${asProject} sh -c ls "$HOME"/.ssh/*.pub`
const usersWhen = exists => ({ ...realUsers, profilesProblem: async () => null, asProjectUser: async argv => exists ? ['runuser', '-u', 'gusta-work', '--', ...argv] : null })
const chrome = '/usr/bin/google-chrome-stable'
const fontList = 'fc-list :lang=ko'
const answers = { [`${chrome} --version`]: ok('Google Chrome 140'), [fontList]: ok('/usr/share/fonts/NotoSansCJK.ttc: Noto Sans CJK KR'), 'git --version': ok(), 'ss -H -tan --cgroup sport = :1': ok(), 'docker --version': ok(), 'which dockerd-rootless-setuptool.sh': ok(), 'claude --version': ok('1'), 'claude --help': ok(), 'claude auth status --json': ok('{"loggedIn":false}'), 'codex --version': ok('1'), 'codex debug models --bundled': ok('{"models":[]}'), 'codex login status': { code: 1, stdout: '', stderr: 'Not logged in' }, 'agy --version': ok('1'), 'agy models': ok(), 'agy login --status': no(), 'systemctl --user show-environment': ok(), 'loginctl show-user 42 --property=Linger --value': ok('yes\n'), 'getent passwd gusta': ok('gusta:x:990:990::/home/gusta:/bin/bash'), 'getent passwd gusta-work': ok('gusta-work:x:991:991::/home/gusta-work:/bin/bash'), 'stat -c %u %f / /etc /etc/gusta-hyper': ok('0 41ed\n0 41ed\n0 41ed'), 'stat -c %u %f / /etc /etc/gusta-hyper /etc/gusta-hyper/gusta': ok('0 41ed\n0 81a4'), 'stat -c %u %f / /etc /etc/gusta-hyper /etc/gusta-hyper/gusta-work': ok('0 41ed\n0 81a4'), 'cat /etc/gusta-hyper/gusta': ok('990'), 'cat /etc/gusta-hyper/gusta-work': ok('991'), 'id -Gn gusta-work': ok('gusta-work'), 'tailscale status --json': ok('{"BackendState":"Running","Self":{"DNSName":"box.tail-example.ts.net."}}'), [ghProbe]: no(), [sshProbe]: no(2), [clientProbe]: ok('gh version 2.83.0') }
const commands = []
const probe = (more = {}) => async (cmd, args) => {
  const key = [cmd, ...args].join(' ')
  commands.push(key)
  assert.ok(Object.hasOwn(answers, key) || Object.hasOwn(more, key), `unexpected probe ${key}`)
  return more[key] ?? answers[key]
}
const deps = { containerStatus: async () => ({ ready: true, missing: [] }), settings, language: 'en', platform: 'linux', uid: 42, nodeVersion: '20.0.0', root: '/tmp', access: async () => {}, call: probe(), users: usersWhen(true), findBrowser: async () => chrome }
const tool = (name, installed, loggedIn = false) => ({ tool: name, installed, loggedIn })
const catalogOf = (...tools) => async () => ({ tools })
const rowsWith = async (more = {}, answered = {}) => Object.fromEntries((await inspect({ deps: { ...deps, call: probe(answered), ...more } })).map(row => [row.id, row]))

test('status probes are local commands, start no session and owner steps do not block', async () => {
  commands.length = 0
  const rows = await inspect({ deps })
  assert.ok(rows.every(row => ['ready', 'missing', 'owner-only'].includes(row.status) && !row.next.includes('\n')))
  assert.equal(rows.some(row => row.status === 'missing'), false)
  for (const id of ['agent-sign-in', 'git-auth', 'web-hostnames']) assert.equal(rows.find(row => row.id === id).status, 'owner-only')
  assert.equal(rows.some(row => row.id === 'publish-preview-base' || /preview/i.test(row.next)), false)
  assert.deepEqual([...commands].sort(), Object.keys(answers).sort())
})

test('external access is off, connected or set by hand, and never missing', async () => {
  const env = { ...settings, 'publish-external-hostname': 'remote.example.com' }
  for (const [more, text] of [
    [{}, /is off/],
    [{ settings: env, connectedSites: async () => ({ external: { host: 'remote.example.com' } }) }, /connected under remote\.example\.com/],
    [{ settings: env, connectedSites: async () => ({}) }, /remote\.example\.com, set by hand/],
  ]) {
    const row = (await rowsWith(more))['external-access']
    assert.equal(row.status, 'ready')
    assert.match(row.next, text)
  }
})

test('one installed and signed-in agent tool is enough', async () => {
  const one = await rowsWith({ catalog: catalogOf(tool('claude', true, true), tool('codex', false), tool('agy', false)) })
  assert.deepEqual([one['agent-tool'].status, one['agent-sign-in'].status, one['agent-claude'].status], ['ready', 'ready', 'ready'])
  assert.deepEqual(Object.keys(one).filter(id => id.startsWith('agent-')), ['agent-tool', 'agent-sign-in', 'agent-claude'])
  assert.equal((await rowsWith({ catalog: catalogOf(tool('claude', false), tool('codex', false)) }))['agent-tool'].status, 'missing')
  const signedOut = await rowsWith({ catalog: catalogOf(tool('claude', true), tool('codex', false)) })
  assert.deepEqual([signedOut['agent-tool'].status, signedOut['agent-sign-in'].status], ['ready', 'owner-only'])
  const account = { ...tool('claude', true), accounts: [{ label: 'default', loggedIn: false }, { label: 'second', loggedIn: true }] }
  assert.equal((await rowsWith({ catalog: catalogOf(account) }))['agent-sign-in'].status, 'ready')
})

test('user rows are ready only with both users and are Linux only', async () => {
  const both = await rowsWith()
  assert.deepEqual([both['service-user'].status, both['project-user'].status], ['ready', 'ready'])
  for (const name of ['gusta', 'gusta-work']) {
    const rows = await rowsWith({}, { [`getent passwd ${name}`]: no(2) })
    assert.deepEqual([rows['service-user'].status, rows['project-user'].status], ['missing', 'missing'])
    assert.ok(rows['project-user'].next.includes(`(${name})`))
  }
  for (const [key, answer, text] of [
    ['getent passwd gusta', ok('gusta:x:1000:1000:Someone:/home/gusta:/bin/bash'), /GUSTA did not create it/],
    ['id -Gn gusta-work', ok('gusta-work docker'), /Remove it from: docker/],
  ]) {
    const rows = await rowsWith({}, { [key]: answer })
    assert.equal(rows['project-user'].status, 'missing')
    assert.match(rows['project-user'].next, text)
  }
  const unbuilt = await rowsWith({ users: null }, { 'gh --version': ok() })
  assert.deepEqual([unbuilt['service-user'].status, unbuilt['project-user'].status, unbuilt['git-auth'].status], ['missing', 'missing', 'owner-only'])
  const mac = await inspect({ deps: { ...deps, platform: 'darwin', call: async () => no() } })
  assert.equal(mac.some(row => ['service-user', 'project-user'].includes(row.id)), false)
})

test('account-profiles tells why project sessions cannot use the accounts and what settles it', async t => {
  assert.equal((await rowsWith())['account-profiles'].status, 'ready')
  const shared = 'stat -c %u %f /var/lib/gusta-accounts /var/lib/gusta-accounts/profiles /var/lib/gusta-accounts/work'
  const rowWhen = async (stat, { mount = 'mount from util-linux 2.41', stranger = '', project = ok(), place } = {}) => {
    const call = async (cmd, args) => {
      const key = [cmd, ...args].join(' ')
      if (key === shared) return stat
      if (key === 'mount --version') return ok(mount)
      if (key.includes('service-check /var/lib/gusta-accounts/profiles claude default')) return stranger ? { ...no(), stderr: `${stranger} is not a sign-in file` } : ok()
      if (key.includes('sh check /var/lib/gusta-accounts/work claude default')) return project
      return cmd === 'sudo' || key.startsWith('stat -c %u %f %n') ? no() : probe()(cmd, args)
    }
    return (await rowsWith({ call, place, users: { ...usersWhen(true), profilesProblem: realUsers.profilesProblem } }))['account-profiles']
  }
  const good = ok('0 41ed\n990 41c0\n991 41c0')
  assert.equal((await rowWhen(good)).status, 'ready')
  for (const [answer, text] of [
    [[no()], /work is not mounted for gusta-work\./],
    [[ok('0 41ed\n990 41c0\n0 41ed')], /is not mounted/],
    [[no(), { mount: 'mount from util-linux 2.37.2 (libmount)' }], /util-linux 2\.37 cannot map .* Update it first\./],
    [[good, { stranger: '/x/settings.json' }], /settings\.json is not a sign-in file/],
    [[good, { project: { ...no(), stderr: 'codex-team cannot be used by gusta-work.' } }], /codex-team cannot be used by gusta-work\./],
  ]) {
    const row = await rowWhen(...answer)
    assert.equal(row.status, 'missing')
    assert.match(row.next, text)
    assert.ok(row.next.endsWith('Stop the server with gusta vps stop, then run gusta vps from your own account or as root.'))
  }
  assert.equal((await rowsWith({}, { 'getent passwd gusta-work': no(2) }))['account-profiles'], undefined)

  // The real catalog meets a link that a project session planted, and the check still answers.
  const profiles = await mkdtemp(path.join(tmpdir(), 'doctor-shared-'))
  t.after(() => rm(profiles, { recursive: true, force: true }))
  const planted = path.join(profiles, 'claude-default', '.credentials.json')
  await mkdir(path.dirname(planted))
  await symlink('/elsewhere', planted)
  const row = await rowWhen(good, { stranger: planted, place: { role: 'service', folder: profiles, look: profiles, profiles } })
  assert.equal(row.status, 'missing')
  assert.ok(row.next.includes(planted))
})

test('private network and container rows follow their probes', async () => {
  const link = 'https://login.tailscale.com/a/0123456789abcdef'
  const status = answer => rowsWith({}, { 'tailscale status --json': answer }).then(rows => rows['private-network'])
  assert.equal((await status({ ...no(), missing: true })).status, 'missing')
  const interfaces = () => ({ lo: [{ address: '127.0.0.1', internal: true }], wg0: [{ address: '10.8.0.1', internal: false }, { address: 'fd00::1', internal: false }] })
  const addresses = { 'box.example.test': '10.8.0.1', 'six.example.test': 'fd00::1', 'old.example.test': '10.9.9.9', localhost: '127.0.0.1' }
  const resolve = async name => { if (!addresses[name]) throw new Error('ENOTFOUND'); return [{ address: addresses[name] }] }
  for (const [names, expected, text] of [
    ['box.example.test', 'ready', /own private network/],
    ['gone.example.test, six.example.test', 'ready', /own private network/],
    ['old.example.test,gone.example.test', 'owner-only', /\(old\.example\.test, gone\.example\.test\)/],
    ['localhost', 'owner-only', /Check the names/],
  ]) {
    const own = (await rowsWith({ settings: { ...settings, 'web-hostnames': names }, resolve, interfaces }, { 'tailscale status --json': { ...no(), missing: true } }))['private-network']
    assert.equal(own.status, expected, names)
    assert.match(own.next, text)
  }
  // The server's first copy can be of a version that knows the former key alone. The caller's own CLI is of this one.
  assert.ok((await rowsWith())['web-hostnames'].next.includes('run sudo -H -u gusta -- /opt/gusta-hyper/bin/gusta config set --global hyper-hosts <name>'))
  assert.ok((await rowsWith({ users: null }, { 'gh --version': ok() }))['web-hostnames'].next.includes('run gusta config set --global web-hostnames <name>'))
  const named = async language => (await rowsWith({ language, settings: { ...settings, 'web-hostnames': 'box.example.test' } }))['web-hostnames']
  assert.deepEqual([(await named('en')).next, (await named('ko')).next], ['web-hostnames is configured.', 'web-hostnames 설정됨.'])
  const waiting = await status(ok(JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: link })))
  assert.equal(waiting.status, 'owner-only')
  assert.ok(waiting.next.includes(link))
  assert.equal((await status(ok('{"BackendState":"NeedsLogin"}'))).status, 'owner-only')
  assert.equal((await status(ok('{"BackendState":"Stopped"}'))).status, 'missing')
  const down = await status({ code: 1, stdout: '', stderr: 'failed to connect\nto tailscaled' })
  assert.equal(down.status, 'missing')
  assert.ok(down.next.endsWith('failed to connect to tailscaled'))
  assert.equal((await rowsWith())['private-network'].status, 'ready')
  assert.equal((await rowsWith()).containers.status, 'ready')
  assert.equal((await rowsWith({ containerStatus: async () => ({ ready: false, missing: ['rootless Docker daemon'] }) })).containers.status, 'owner-only')
})

test('a missing container runtime is installed by the first run, unprepared containers are not', async () => {
  const unprepared = { containerStatus: async () => ({ ready: false, missing: ['rootless Docker daemon'] }) }
  const ids = async answered => blockingRows(Object.values(await rowsWith(unprepared, answered))).map(row => row.id)
  assert.deepEqual(await ids({}), [])
  for (const key of ['docker --version', 'which dockerd-rootless-setuptool.sh']) assert.deepEqual(await ids({ [key]: no() }), ['container-runtime'])
  const mac = await rowsWith({ ...unprepared, platform: 'darwin', call: async cmd => cmd === 'docker' ? ok() : no(), catalog: catalogOf() })
  assert.equal(mac['container-runtime'].status, 'ready')
})

test('a server that cannot tell whose a port is starts, says what to install, and the first run installs it', async () => {
  const listing = 'ss -H -tan --cgroup sport = :1'
  assert.equal((await rowsWith())['port-owner'].status, 'ready')
  for (const answer of [{ ...no(), stderr: 'spawn ss ENOENT' }, { ...no(255), stderr: "ss: unrecognized option '--cgroup'" }]) {
    const rows = Object.values(await rowsWith({}, { [listing]: answer }))
    assert.deepEqual([agentRows(rows).map(row => row.id), blockingRows(rows)], [['port-owner'], []])
    assert.match(agentRows(rows)[0].next, /iproute2.*--cgroup/)
  }
  assert.equal((await rowsWith({ platform: 'darwin', call: async () => no(), catalog: catalogOf() }))['port-owner'], undefined)
})

test('a server without a browser or a Korean font starts, says what to install, and the first run installs it', async () => {
  const ready = await rowsWith()
  assert.deepEqual([ready['page-browser'].status, ready['korean-font'].status], ['ready', 'ready'])
  // findBrowser answers null where there is none or only a snap launcher.
  for (const [more, answered] of [
    [{ findBrowser: async () => null }, {}],
    [{}, { [`${chrome} --version`]: no() }],
  ]) {
    const rows = Object.values(await rowsWith(more, answered))
    assert.deepEqual([agentRows(rows).map(row => row.id), blockingRows(rows)], [['page-browser'], []])
    assert.match(agentRows(rows)[0].next, /google-chrome-stable.*dl\.google\.com/)
  }
  for (const answer of [ok(), no(127)]) {
    const rows = Object.values(await rowsWith({}, { [fontList]: answer }))
    assert.deepEqual([agentRows(rows).map(row => row.id), blockingRows(rows)], [['korean-font'], []])
    assert.match(agentRows(rows)[0].next, /fonts-noto-cjk/)
  }
  const korean = await rowsWith({ language: 'ko', findBrowser: async () => null }, { [fontList]: ok() })
  assert.match(korean['page-browser'].next, /google-chrome-stable을 설치/)
  assert.match(korean['korean-font'].next, /fonts-noto-cjk.*설치/)
  const mac = await rowsWith({ platform: 'darwin', call: async () => no(), catalog: catalogOf() })
  assert.deepEqual([mac['page-browser'], mac['korean-font']], [undefined, undefined])
})

test('unprepared containers are marked as not due, and only the JSON output shows the mark', async t => {
  const { doctorCLI } = await import('../src/host-doctor.mjs')
  const unprepared = { ...deps, containerStatus: async () => ({ ready: false, missing: ['rootless Docker daemon'] }) }
  const rows = await inspect({ deps: unprepared })
  const containers = rows.find(row => row.id === 'containers')
  assert.deepEqual([containers.status, containers.later], ['owner-only', true])
  assert.equal(Object.hasOwn((await rowsWith()).containers, 'later'), false)
  // Open for the owner: the other owner-only rows, and the missing row the agent never gets.
  const open = openOwnerRows(rows).map(row => row.id)
  assert.deepEqual([open.includes('containers'), open.includes('git-auth'), open.includes('web-hostnames')], [false, true, true])
  assert.deepEqual(openOwnerRows([{ id: 'account-profiles', status: 'missing' }, { id: 'git', status: 'missing' }, { id: 'node', status: 'ready' }]).map(row => row.id), ['account-profiles'])
  const previous = process.exitCode
  let output = ''
  const write = t.mock.method(process.stdout, 'write', chunk => { output += chunk; return true })
  try {
    await doctorCLI('doctor', [], unprepared)
    assert.ok(output.includes(`owner-only: containers — ${containers.next}\n`))
    assert.doesNotMatch(output, /later:|not due/)
    output = ''
    await doctorCLI('doctor', ['--json'], unprepared)
    assert.equal(JSON.parse(output).find(row => row.id === 'containers').later, true)
  } finally { write.mock.restore(); process.exitCode = previous }
})

test('git-auth is ready only by a probe run as the project user', async () => {
  for (const answered of [{ [ghProbe]: ok() }, { [sshProbe]: ok('/home/gusta-work/.ssh/id_ed25519.pub') }]) assert.equal((await rowsWith({}, answered))['git-auth'].status, 'ready')
  commands.length = 0
  const signedOut = (await rowsWith())['git-auth']
  assert.equal(signedOut.status, 'owner-only')
  assert.ok(signedOut.next.includes(`${asProject} gh auth login`))
  assert.deepEqual(commands.filter(command => /\bgh\b|\.ssh/.test(command)), [ghProbe, sshProbe, clientProbe])

  // An owner whom sudo asks for a password: the probes as the project user do not run, and the caller finds the client.
  const asked = { ...no(), stderr: 'sudo: a password is required' }
  const typed = await inspect({ deps: { ...deps, users: { ...realUsers, profilesProblem: async () => null }, call: async (cmd, args) => cmd === 'sudo' ? asked : cmd === 'gh' ? ok() : probe()(cmd, args) } })
  assert.equal(typed.find(row => row.id === 'git-client').status, 'ready')
  assert.ok(typed.find(row => row.id === 'git-auth').next.includes('with sudo -H -u gusta-work -- gh auth login,'))

  commands.length = 0
  const noUser = (await rowsWith({ users: usersWhen(false) }, { 'gh --version': ok() }))['git-auth']
  assert.equal(noUser.status, 'owner-only')
  assert.ok(noUser.next.includes('sudo -H -u gusta-work -- gh auth login'))
  assert.deepEqual(commands.filter(command => /\bgh\b|\.ssh/.test(command)), ['gh --version'])

  const seen = []
  const mac = await inspect({ deps: { ...deps, platform: 'darwin', call: async (cmd, args) => { seen.push([cmd, ...args].join(' ')); return cmd === 'gh' ? ok() : no() }, catalog: catalogOf() } })
  assert.equal(mac.find(row => row.id === 'git-auth').status, 'ready')
  assert.ok(seen.includes('gh auth status'))
})

test('git-client is missing only without the client and without a ready sign-in', async () => {
  const absent = { [clientProbe]: no(127) }
  const rows = Object.values(await rowsWith({}, absent))
  const ids = rows.map(row => row.id)
  assert.equal(ids.indexOf('git-client'), ids.indexOf('git-auth') - 1)
  const client = rows.find(row => row.id === 'git-client')
  assert.equal(client.status, 'missing')
  assert.match(client.next, /Install the GitHub client gh from the system package/)
  // The server starts without it, and the first run has the agent install it.
  assert.deepEqual([blockingRows(rows), agentRows(rows).map(row => row.id)], [[], ['git-client']])
  assert.deepEqual(agentRows([{ id: 'account-profiles', status: 'missing' }, { id: 'git', status: 'missing' }]).map(row => row.id), ['git'])

  assert.equal((await rowsWith())['git-client'].status, 'ready')
  const keyed = await rowsWith({}, { ...absent, [sshProbe]: ok('/home/gusta-work/.ssh/id_ed25519.pub') })
  assert.deepEqual([keyed['git-client'].status, keyed['git-auth'].status], ['ready', 'ready'])
  assert.match(keyed['git-client'].next, /SSH key/)
})

test('without the client git-auth names what can be done and no command of the client', async () => {
  const auth = (await rowsWith({}, { [clientProbe]: no(127) }))['git-auth']
  assert.equal(auth.status, 'owner-only')
  assert.match(auth.next, /install the GitHub client \(gh\).*give the user gusta-work an SSH key/)
  assert.doesNotMatch(auth.next, /gh auth|sudo/)
  const korean = (await rowsWith({ language: 'ko' }, { [clientProbe]: no(127) }))['git-auth']
  assert.match(korean.next, /gusta-work 사용자에게 SSH 키/)
  assert.doesNotMatch(korean.next, /gh auth|sudo/)
  const mac = await inspect({ deps: { ...deps, platform: 'darwin', call: async () => no(), catalog: catalogOf() } })
  assert.match(mac.find(row => row.id === 'git-auth').next, /give this user an SSH key/)
  // With the client the sign-in command is named as before.
  assert.ok((await rowsWith())['git-auth'].next.includes(`with ${asProject} gh auth login, or give that user an SSH key.`))
})

test('project-runtime is missing when the project user cannot load the running version', async () => {
  const asked = [], installed = path.join(versionRoot(process.env), '2.0.0', 'node_modules', 'gusta')
  const access = invoke => async ({ from }) => ({ copy: '/opt/gusta-hyper-running', invoke: async (module, name) => { asked.push([from, module, name]); return invoke() } })
  const rowsAs = async (projectAccess, readlink) => Object.values(await rowsWith({ uid: 990, projectAccess, readlink, users: usersWhen(true) },
    { 'loginctl show-user 990 --property=Linger --value': ok('yes\n') }))
  const none = async () => { throw Object.assign(new Error('no link'), { code: 'ENOENT' }) }
  const upgraded = async () => path.join(installed, 'bin', 'gusta.mjs')
  const row = rows => rows.find(row => row.id === 'project-runtime')
  const good = await rowsAs(access(() => ({ version: '2.0.0' })), upgraded)
  assert.equal(row(good).status, 'ready')
  assert.deepEqual(asked.pop(), [installed, './package-info.mjs', 'getPackageInfo'])
  const refused = await rowsAs(access(() => { throw new Error('Cannot find module') }), none)
  assert.equal(row(refused).status, 'missing')
  assert.match(row(refused).next, /gusta-work cannot load the running version from \/opt\/gusta-hyper-running: Cannot find module/)
  assert.deepEqual(asked.pop(), ['/opt/gusta-hyper/gusta', './package-info.mjs', 'getPackageInfo'])
  // The start of the server renews the copy, so this row neither stops it nor goes to the agent, and the owner sees it.
  assert.deepEqual([blockingRows(refused).includes(row(refused)), agentRows(refused).includes(row(refused)), openOwnerRows(refused).includes(row(refused))], [false, false, true])
  assert.equal(row(await rowsAs(async () => null, none)), undefined)
  // Another account cannot ask as the server does.
  assert.equal((await rowsWith({ projectAccess: () => assert.fail('not the service user') }))['project-runtime'], undefined)
})

test('missing prerequisites are reported', async () => {
  const rows = await inspect({ deps: { ...deps, nodeVersion: '18.0.0', access: async () => { throw new Error('unavailable') } } })
  for (const id of ['node', 'client', 'root']) assert.equal(rows.find(row => row.id === id).status, 'missing')
})

test('CLI JSON and exit status follow missing rows', async () => {
  const { doctorCLI } = await import('../src/host-doctor.mjs')
  const write = process.stdout.write, previous = process.exitCode
  let output = ''
  process.stdout.write = chunk => { output += chunk; return true }
  try {
    process.exitCode = 0
    await doctorCLI('doctor', ['--json'], deps)
    assert.equal(process.exitCode, 0)
    assert.ok(Array.isArray(JSON.parse(output)))
    output = ''
    await doctorCLI('doctor', ['--json'], { ...deps, nodeVersion: '18' })
    assert.equal(process.exitCode, 1)
    assert.equal(JSON.parse(output).find(row => row.id === 'node').status, 'missing')
  } finally { process.stdout.write = write; process.exitCode = previous }
})

test('catalog retains its default runner unless a probe runner is injected', async () => {
  let options
  const catalog = async (_scope, supplied) => { options = supplied; return { tools: [] } }
  await inspect({ deps: { ...deps, call: undefined, run: async () => no(), catalog, platform: 'darwin' } })
  assert.equal(Object.hasOwn(options, 'call'), false)
  await inspect({ deps: { ...deps, catalog } })
  assert.equal(options.call, deps.call)
})


test('server settings ignore project values and use global values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'doctor-settings-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(dir, 'config')
  try {
    await mkdir(path.join(dir, 'project', 'spec'), { recursive: true })
    await mkdir(path.join(dir, 'config', 'gusta'), { recursive: true })
    await writeFile(path.join(dir, 'project', 'spec', 'SETTINGS.md'), '- hyper-hosts: local.example.test\n')
    const options = { ...deps, root: path.join(dir, 'project'), settings: undefined }
    let rows = await inspect({ deps: options })
    assert.equal(rows.find(row => row.id === 'web-hostnames').status, 'owner-only')
    await writeFile(path.join(dir, 'config', 'gusta', 'SETTINGS.md'), '- hyper-hosts: global.example.test\n')
    rows = await inspect({ deps: options })
    assert.equal(rows.find(row => row.id === 'web-hostnames').status, 'ready')
    assert.equal(rows.some(row => row.id.startsWith('setting-')), false)
    // A line under a new name is told, read or not, and stops neither the server nor the first run.
    const file = path.join(dir, 'config', 'gusta', 'SETTINGS.md')
    await writeFile(file, '# SETTINGS\n- web-hostnames: global.example.test\n- web-port: 4700\n- hyper-port: 4800\n')
    rows = await inspect({ deps: options })
    assert.equal(rows.find(row => row.id === 'web-hostnames').status, 'ready')
    assert.deepEqual(rows.filter(row => row.id.startsWith('setting-')).map(({ id, status, next }) => [id, status, next.split('. ')[0]]), [
      ['setting-web-hostnames', 'owner-only', `${file}: the line web-hostnames is read, but an older version does not read such a line`],
      ['setting-web-port', 'owner-only', `${file}: the line web-port is not read`],
    ])
    assert.deepEqual([blockingRows(rows), agentRows(rows), openOwnerRows(rows).filter(row => row.id.startsWith('setting-')).length], [[], [], 2])
    const korean = await inspect({ deps: { ...options, language: 'ko' } })
    assert.match(korean.find(row => row.id === 'setting-web-port').next, /web-port 줄은 읽지 않습니다.*hyper-port 줄/)
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(dir, { recursive: true, force: true })
  }
})
