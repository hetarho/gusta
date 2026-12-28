import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { ENV, underBothNames } from '../src/env-names.mjs'
import { hyperCLI } from '../src/hyper-cli.mjs'
import { serviceCLI, SERVICE, writeHyperUnit } from '../src/hyper-service.mjs'
import { devAddress, startDev, stopDev } from '../src/hyper-dev.mjs'
import { inspect } from '../src/hyper-doctor.mjs'
import * as users from '../src/hyper-users.mjs'

function fixture() {
  let output = '', file = '', active = false, clock = 0
  const calls = []
  const deps = { root: '/work space', home: '/home/test', platform: 'linux', uid: 990, load: async () => ({ projectLauncher() {} }), env: { PATH: '/bin:/home/test/my bin', XDG_DATA_HOME: '/data path', XDG_STATE_HOME: '/state path', XDG_CONFIG_HOME: '/config%path' },
    inspect: async () => [], output: text => { output += text }, now: () => clock, sleep: async ms => { clock += ms },
    call: async (cmd, args) => { calls.push([cmd, ...args]); const last = args.at(-1), ok = stdout => ({ code: 0, stdout, stderr: '' })
      if (cmd === 'getent') return ok(last === 'gusta' ? 'gusta:x:990:990::/home/gusta:/bin/bash' : 'gusta-work:x:991:991::/home/gusta-work:/bin/bash')
      if (cmd === 'stat') return ok(args[1].endsWith('%n') ? args.slice(2).map(file => `${file === '/home/test' ? 990 : 0} 41ed ${file}`).join('\n') : '0 41ed')
      if (cmd === 'cat') return ok(last.endsWith('/version') ? 'one' : last.endsWith('-work') ? '991' : '990')
      if (cmd === 'id') return ok('gusta-work')
      if (cmd === 'sudo') return ok('991')
      if (args.includes('is-active')) return { code: active ? 0 : 1, stdout: active ? 'active' : 'inactive' }; if (args.includes('--now')) active = true; if (args.includes('stop')) active = false; return { code: 0, stdout: '', stderr: '' } },
    fs: { mkdir: async () => {}, writeFile: async (_path, text) => { file = text }, readFile: async () => JSON.stringify({ control: { host: '127.0.0.1', port: 4600 } }) },
    callLocal: async route => { assert.equal(route, '/local/devices'); if (!active) throw Error('not running'); return route === '/local/devices' ? { devices: [{}, {}] } : {} } }
  return { deps, calls, output: () => output, file: () => file }
}

test('dev uses its own temporary unit and refuses collisions before starting', async () => {
  const writes = [], calls = []
  const settings = { 'web-bind': '127.0.0.1', 'web-hostnames': 'phone.example', 'web-port': '4600', 'host-dev-port': '4602', 'publish-preview-port': '4601' }
  const deps = { settings, root: '/work', home: '/home/test', env: { XDG_DATA_HOME: '/data' }, PATH: '/bin', executable: '/candidate/bin/gusta.mjs', waitForDev: async () => true,
    fs: { mkdir: async () => {}, writeFile: async (...args) => writes.push(args) },
    call: async (command, args) => { calls.push([command, ...args]); return { code: 0, stdout: '', stderr: '' } },
  }
  assert.equal(devAddress(settings), 'https://phone.example:4602')
  assert.deepEqual(await startDev(deps), { address: 'https://phone.example:4602' })
  assert.match(writes[0][0], /gusta-hyper-dev\.service$/)
  assert.match(writes[0][1], /ExecStart="\/candidate\/bin\/gusta.mjs" hyper serve --instance dev/)
  assert.match(writes[0][1], /Environment="XDG_DATA_HOME=\/data"/)
  await writeHyperUnit({ name: 'gusta-hyper-promote.service', root: '/work', home: '/home/test', env: {}, PATH: '/bin', executable: '/gusta', instance: 'watcher', fs: deps.fs })
  for (const [, unit] of writes) assert.match(unit, /Restart=on-failure\nKillMode=process\n\n\[Install\]/)
  assert.deepEqual(calls, [['systemctl', '--user', 'daemon-reload'], ['systemctl', '--user', 'start', 'gusta-hyper-dev.service']])
  await stopDev(deps)
  assert.deepEqual(calls.at(-1), ['systemctl', '--user', 'stop', 'gusta-hyper-dev.service'])
  // The private HTTPS mapping goes before the server does.
  assert.ok(calls.at(-2).join(' ').endsWith('tailscale serve --https=4602 off'))
  await stopDev({ ...deps, call: async () => ({ code: 5, stderr: 'not loaded' }) })
  await assert.rejects(stopDev({ ...deps, call: async (command) => ({ code: command === 'systemctl' ? 1 : 0, stderr: 'refused' }) }), /Could not stop dev/)
  await assert.rejects(startDev({ ...deps, waitForDev: async () => false }), /did not become ready/)
  assert.deepEqual(calls.at(-1), ['systemctl', '--user', 'stop', 'gusta-hyper-dev.service'])
  for (const [a, b] of [['web-port', 'host-dev-port'], ['web-port', 'publish-preview-port'], ['host-dev-port', 'publish-preview-port']]) {
    const prior = calls.length
    await assert.rejects(startDev({ ...deps, settings: { ...settings, [a]: settings[b] } }), /(?:web|host-dev|publish-preview)-port and .* must differ/)
    assert.equal(calls.length, prior)
  }
})

const ACCOUNTS_UNIT = [
  '[Unit]',
  'Description=Shared agent sign-ins of the GUSTA hyper server',
  'ConditionPathIsMountPoint=!/var/lib/gusta-accounts/work',
  'RequiresMountsFor=/var/lib/gusta-accounts',
  'Before=user@990.service',
  '',
  '[Service]',
  'Type=oneshot',
  'RemainAfterExit=yes',
  'ExecStart=mount --bind -o "nosuid,nodev,X-mount.idmap=u:990:991:1 g:980:981:1" /var/lib/gusta-accounts/profiles /var/lib/gusta-accounts/work',
  '',
  '[Install]',
  'WantedBy=multi-user.target',
  '',
].join('\n')

// The text of each unit as versions before the rename of the variables wrote it (HYPER-59). Nothing the caller has enters it.
test('the text of every unit file is unchanged, and no variable of the caller gets into one', { skip: process.platform === 'win32' }, async () => {
  const variables = underBothNames(Object.fromEntries(Object.values(ENV).map(name => [name, 'dev'])))
  const env = { XDG_CONFIG_HOME: '/config%path', XDG_STATE_HOME: '/state path', XDG_DATA_HOME: '/data path', ...variables }
  const text = (description, type, args, stopping) => `[Unit]\nDescription=${description}\n\n[Service]\n${type}WorkingDirectory=/work space\nEnvironment="PATH=/usr/bin:/bin"\nEnvironment="XDG_CONFIG_HOME=/config%%path"\nEnvironment="XDG_STATE_HOME=/state path"\nEnvironment="XDG_DATA_HOME=/data path"\nExecStart="/opt/gusta-hyper/bin/gusta" hyper ${args}\nRestart=on-failure\n${stopping}\n[Install]\nWantedBy=default.target\n`
  const expected = {
    prod: text('GUSTA hyper orchestrator', '', 'serve', 'KillMode=mixed\nTimeoutStopSec=30\n'),
    dev: text('GUSTA hyper dev control plane', '', 'serve --instance dev', 'KillMode=process\n'),
    watcher: text('GUSTA hyper promotion recovery', 'Type=oneshot\n', 'owner _watch', 'KillMode=process\n'),
  }
  for (const [instance, unit] of Object.entries(expected)) {
    let written
    await writeHyperUnit({ name: 'x.service', root: '/work space', home: '/home/test', env, PATH: '/usr/bin:/bin', executable: '/opt/gusta-hyper/bin/gusta', instance, fs: { mkdir: async () => {}, writeFile: async (_file, text) => { written = text } } })
    assert.equal(written, unit, instance)
  }

  // The unit of the shared sign-ins: the statement of the users script that prints it, run alone.
  const { deps } = fixture()
  let script
  await users.ensureProfiles({ uid: 0, call: async (command, args) => {
    if (args[3] === '/var/lib/gusta-accounts') script = args[1]
    return args.at(-1).endsWith('/gusta/accounts') ? { code: 1, stdout: '', stderr: '' } : deps.call(command, args)
  } })
  const [map] = script.match(/^map=.*$/m), [, print] = script.match(/^(printf [^]*?) > "\$unit"$/m)
  const accounts = execFileSync('sh', ['-c', `inner=990:980 outer=991:981 base=/var/lib/gusta-accounts\nprofiles=$base/profiles work=$base/work\n${map}\n${print}`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...variables } })
  assert.equal(accounts, ACCOUNTS_UNIT)
})

test('start installs a persistent unit, reports address and does not reinstall on second start', async () => {
  const f = fixture()
  await serviceCLI('start', [], f.deps)
  assert.match(f.file(), /WorkingDirectory=\/work space\n/)
  assert.match(f.file(), /Environment="PATH=\/opt\/gusta-hyper\/bin:\/home\/test\/.local\/bin:\/usr\/local\/sbin:[^"]*:\/bin"\n/)
  assert.match(f.file(), /Environment="XDG_STATE_HOME=\/state path"/)
  assert.match(f.file(), /Environment="XDG_CONFIG_HOME=\/config%%path"/)
  assert.match(f.file(), /ExecStart="\/opt\/gusta-hyper\/bin\/gusta" hyper serve\n/)
  // Nothing of a lobby turn outlives the server. Project sessions are not in this unit.
  assert.match(f.file(), /Restart=on-failure\nKillMode=mixed\nTimeoutStopSec=30\n\n\[Install\]/)
  assert.match(f.file(), /WantedBy=default.target/)
  assert.doesNotMatch(f.file(), /my bin/)
  assert.match(f.output(), /127\.0\.0\.1:4600[\s\S]*gusta hyper pair/)
  await serviceCLI('start', [], f.deps)
  assert.match(f.output(), /Already running/)
  assert.equal(f.calls.filter(call => call.includes('--now')).length, 1)
  await serviceCLI('status', [], f.deps)
  assert.match(f.output(), /Paired devices: 2/)
  await serviceCLI('stop', [], f.deps)
  assert.ok(f.calls.some(call => call.includes('stop')))
})

test('missing prerequisites refuse start and readiness has a deadline', async () => {
  const f = fixture(), before = process.exitCode
  try {
    await serviceCLI('start', [], { ...f.deps, inspect: async () => [{ id: 'linger', status: 'missing', next: 'loginctl enable-linger' }] })
    assert.match(f.output(), /loginctl enable-linger/)
    assert.equal(f.calls.some(call => call.includes('--now')), false)
    assert.equal(process.exitCode, 1)
    process.exitCode = 0
    await serviceCLI('start', [], { ...f.deps, callLocal: async () => { throw Error('not ready') } })
    assert.match(f.output(), /did not become ready/)
    assert.equal(process.exitCode, 1)
    assert.equal(SERVICE.readyMs, 15000)
  } finally { process.exitCode = before }
})

test('a server without a preview base passes the start check', async () => {
  const f = fixture()
  const probes = { language: 'en', platform: 'linux', uid: 42, nodeVersion: '20.0.0', access: async () => {},
    settings: { agents: 'claude', 'agents-route': '-', 'web-hostnames': '-', 'publish-preview-base': '-' },
    catalog: async () => ({ tools: [{ tool: 'claude', installed: true, loggedIn: true }] }),
    users: { ...users, inspectUsers: async () => ({ service: {}, project: {}, problems: [] }), asProjectUser: async () => null },
    call: async (cmd, args) => ({ code: 0, stderr: '', stdout: cmd === 'tailscale' ? '{"BackendState":"Running","Self":{"DNSName":"box.example."}}' : args.includes('--property=Linger') ? 'yes' : '' }) }
  await serviceCLI('start', [], { ...f.deps, inspect: ({ deps }) => inspect({ deps: { ...probes, ...deps } }) })
  assert.equal(f.calls.filter(call => call.includes('--now')).length, 1)
  assert.match(f.output(), /Control: /)
})

test('start is refused without the copy of GUSTA or while project sessions would share its rights', async () => {
  const before = process.exitCode
  try {
    for (const uid of [990, 1000]) {
      const f = fixture()
      const call = async (cmd, args) => args.at(-1).endsWith('/version') ? { code: 1, stdout: '', stderr: '' } : f.deps.call(cmd, args)
      await serviceCLI('start', [], { ...f.deps, call, uid, inTerminal: () => assert.fail('nothing to hand to') })
      assert.match(f.output(), /no copy of GUSTA of its own\. Run gusta hyper first/)
      assert.equal(f.file(), '')
    }
    const f = fixture()
    await serviceCLI('start', [], { ...f.deps, load: async () => null })
    assert.match(f.output(), /would get administrator rights/)
    assert.equal(f.file(), '')
    assert.equal(process.exitCode, 1)
  } finally { process.exitCode = before }
})

test('root and other users hand the command to the service user', async () => {
  const before = process.exitCode
  try {
    for (const [uid, program] of [[0, 'runuser'], [1000, 'sudo']]) for (const command of ['start', 'stop', 'status']) {
      const f = fixture(), handed = []
      process.exitCode = 0
      await serviceCLI(command, [], { ...f.deps, uid, inTerminal: async (cmd, args, options) => { handed.push([cmd, args, options.cwd]); return 3 } })
      assert.equal(process.exitCode, 3)
      const [[cmd, args, cwd]] = handed
      assert.equal(args.includes('-n'), false, 'sudo may ask for the password in this terminal')
      assert.deepEqual([handed.length, cmd, cwd], [1, program, '/work space'])
      assert.deepEqual([args[args.indexOf('--') - 1], args.at(-5), ...args.slice(-3)], ['gusta', 'XDG_RUNTIME_DIR=/run/user/990', '/opt/gusta-hyper/bin/gusta', 'hyper', command])
      assert.equal(f.calls.some(call => call[0] === 'systemctl'), false)
    }
  } finally { process.exitCode = before }
})

test('serve on Linux without the two users needs a declared development run and never runs as root', async () => {
  const known = (...names) => async (cmd, args) => {
    const name = args.at(-1).split('/').at(-1), id = { gusta: 990, 'gusta-work': 991 }[name]
    if (cmd === 'getent' && names.includes(name)) return { code: 0, stdout: `${name}:x:${id}:${id}::/home/${name}:/bin/bash`, stderr: '' }
    if (cmd === 'stat') return { code: 0, stdout: '0 41ed', stderr: '' }
    return cmd === 'cat' && names.includes(name) ? { code: 0, stdout: String(id), stderr: '' } : { code: 2, stdout: '', stderr: '' }
  }
  const serve = (uid, env, call = known()) => hyperCLI(['serve'], { env, load: async () => ({ serveCLI: () => 'served' }), serviceUser: { call, uid, platform: 'linux' } })
  for (const uid of [0, 1000]) for (const env of [{}, { GUSTA_HOST_DEV: '0' }]) await assert.rejects(serve(uid, env), /Run gusta hyper, then/)
  const dev = { GUSTA_HOST_DEV: '1' }
  assert.equal(await serve(1000, dev), 'served')
  await assert.rejects(serve(0, dev), /Run gusta hyper, then/)
  // A server set up in part or in full is no development machine.
  for (const names of [['gusta'], ['gusta-work'], ['gusta', 'gusta-work']]) await assert.rejects(serve(1000, dev, known(...names)), /Run gusta hyper, then/)
  // Neither is one with an account of that name that GUSTA has no record of.
  for (const name of ['gusta', 'gusta-work']) {
    const foreign = async (cmd, args) => cmd === 'cat' ? { code: 1, stdout: '', stderr: '' } : known(name)(cmd, args)
    await assert.rejects(serve(1000, dev, foreign), new RegExp(`Run gusta hyper, then[^]*${name} exists and GUSTA did not create it`))
  }
})

test('without the service user start points to the first run and stop still works', async () => {
  const f = fixture(), before = process.exitCode
  const call = async (cmd, args) => cmd === 'getent' ? { code: 2, stdout: '', stderr: '' } : f.deps.call(cmd, args)
  try {
    await serviceCLI('start', [], { ...f.deps, call })
    assert.match(f.output(), /gusta does not exist\. Run gusta hyper first/)
    assert.equal(process.exitCode, 1)
    assert.equal(f.calls.some(([command]) => command === 'systemctl'), false)
    await serviceCLI('stop', [], { ...f.deps, call })
    assert.match(f.output(), /Service stopped/)
  } finally { process.exitCode = before }
})

test('foreground server prevents unit creation and newline root is rejected', async () => {
  const f = fixture(), before = process.exitCode
  try {
    await serviceCLI('start', [], { ...f.deps, callLocal: async route => { assert.equal(route, '/local/devices'); return {} } })
    assert.match(f.output(), /Already running in the foreground/)
    assert.equal(f.calls.some(call => call.includes('--now')), false)
    await serviceCLI('start', [], { ...f.deps, root: '/bad\npath' })
    assert.match(f.output(), /cannot contain a newline/)
    assert.equal(process.exitCode, 1)
  } finally { process.exitCode = before }
})

test('start keeps the version an upgrade selected', async () => {
  const f = fixture(), selected = '/data path/gusta/versions/2.0.0/bin/gusta.mjs'
  await serviceCLI('start', [], { ...f.deps, readlink: async link => { assert.equal(link, '/data path/gusta/bin/gusta'); return selected } })
  assert.match(f.file(), /ExecStart="\/data path\/gusta\/versions\/2\.0\.0\/bin\/gusta\.mjs" hyper serve\n/)
  assert.match(f.file(), /Environment="PATH=\/data path\/gusta\/bin:\/opt\/gusta-hyper\/bin:/)
})
