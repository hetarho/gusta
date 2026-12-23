import test from 'node:test'
import assert from 'node:assert/strict'
import { serviceCLI, SERVICE } from '../src/hyper-service.mjs'
import { inspect } from '../src/hyper-doctor.mjs'
import * as users from '../src/hyper-users.mjs'

function fixture() {
  let output = '', file = '', active = false, clock = 0
  const calls = []
  const deps = { root: '/work space', home: '/home/test', platform: 'linux', uid: 990, env: { PATH: '/bin:/home/test/my bin', XDG_STATE_HOME: '/state path', XDG_CONFIG_HOME: '/config%path' },
    inspect: async () => [], output: text => { output += text }, now: () => clock, sleep: async ms => { clock += ms },
    call: async (cmd, args) => { calls.push([cmd, ...args]); if (cmd === 'getent') return { code: 0, stdout: 'gusta:x:990:990:gusta-hyper-service:/home/gusta:/bin/bash\n', stderr: '' }; if (args.includes('is-active')) return { code: active ? 0 : 1, stdout: active ? 'active' : 'inactive' }; if (args.includes('--now')) active = true; if (args.includes('stop')) active = false; return { code: 0, stdout: '', stderr: '' } },
    fs: { mkdir: async () => {}, writeFile: async (_path, text) => { file = text }, readFile: async () => JSON.stringify({ control: { host: '127.0.0.1', port: 4600 } }) },
    callLocal: async route => { assert.equal(route, '/local/devices'); if (!active) throw Error('not running'); return route === '/local/devices' ? { devices: [{}, {}] } : {} } }
  return { deps, calls, output: () => output, file: () => file }
}

test('start installs a persistent unit, reports address and does not reinstall on second start', async () => {
  const f = fixture()
  await serviceCLI('start', [], f.deps)
  assert.match(f.file(), /WorkingDirectory=\/work space\n/)
  assert.match(f.file(), /Environment="PATH=\/bin:\/home\/test\/my bin"/)
  assert.match(f.file(), /Environment="XDG_STATE_HOME=\/state path"/)
  assert.match(f.file(), /Environment="XDG_CONFIG_HOME=\/config%%path"/)
  assert.match(f.file(), /ExecStart=.* hyper serve/)
  assert.match(f.file(), /Restart=on-failure\nKillMode=process/)
  assert.match(f.file(), /WantedBy=default.target/)
  assert.match(f.output(), /127\.0\.0\.1:4600[\s\S]*Pair a device: sudo -H -u gusta \S+ \S+gusta\.mjs hyper pair/)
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
    settings: { agents: 'claude', 'agents-route': '-', 'hyper-hosts': '-', 'hyper-preview-base': '-' },
    catalog: async () => ({ tools: [{ tool: 'claude', installed: true, loggedIn: true }] }),
    users: { ...users, inspectUsers: async () => ({ service: {}, project: {}, problems: [] }), asProjectUser: async () => null },
    call: async (cmd, args) => ({ code: 0, stderr: '', stdout: cmd === 'tailscale' ? '{"BackendState":"Running","Self":{"DNSName":"box.example."}}' : args.includes('--property=Linger') ? 'yes' : '' }) }
  await serviceCLI('start', [], { ...f.deps, inspect: ({ deps }) => inspect({ deps: { ...probes, ...deps } }) })
  assert.equal(f.calls.filter(call => call.includes('--now')).length, 1)
  assert.match(f.output(), /Control: /)
})

test('a private network set up by hand does not block start', async () => {
  const before = process.exitCode
  const network = { id: 'private-network', status: 'missing', next: 'Install Tailscale.' }
  try {
    for (const [status, starts] of [['ready', 1], ['owner-only', 0]]) {
      const f = fixture()
      await serviceCLI('start', [], { ...f.deps, inspect: async () => [network, { id: 'hyper-hosts', status, next: '' }] })
      assert.equal(f.calls.filter(call => call.includes('--now')).length, starts)
    }
  } finally { process.exitCode = before }
})

test('a hand-over that fails names an install the service user cannot reach', async () => {
  const f = fixture(), before = process.exitCode
  const call = async (cmd, args) => cmd === 'sudo' ? { code: 0, stdout: 'unreachable\n', stderr: '' } : f.deps.call(cmd, args)
  try {
    await serviceCLI('start', [], { ...f.deps, call, uid: 1000, inTerminal: async () => 126 })
    assert.equal(process.exitCode, 126)
    assert.match(f.output(), /gusta cannot run .* Install Node\.js and GUSTA for every user/)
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
      assert.deepEqual([args[args.indexOf('--') - 1], args.at(-5), args.at(-4), ...args.slice(-2)], ['gusta', 'XDG_RUNTIME_DIR=/run/user/990', process.execPath, 'hyper', command])
      assert.equal(f.calls.some(call => call[0] === 'systemctl'), false)
    }
  } finally { process.exitCode = before }
})

test('without the service user start points to the first run and stop still works', async () => {
  const f = fixture(), before = process.exitCode
  const call = async (cmd, args) => cmd === 'getent' ? { code: 2, stdout: '', stderr: '' } : f.deps.call(cmd, args)
  try {
    await serviceCLI('start', [], { ...f.deps, call })
    assert.match(f.output(), /gusta does not exist\. Run gusta hyper first/)
    assert.equal(process.exitCode, 1)
    assert.deepEqual(f.calls, [])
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
