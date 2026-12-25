import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLiveStore, LIVE } from '../src/hyper-live-store.mjs'
import { createLiveUnits, UNIT_PREFIX, unitName, unitParts, unitPrefix } from '../src/hyper-live-units.mjs'

const linux = { skip: process.platform === 'win32' }
const SECRET = 'sk-live-4f9a "quoted" value'
const COPY = '/opt/gusta-hyper-running'
const PATHS = `${COPY}/bin:/usr/bin`

// A server with the two users. No command runs: `calls` keeps what the administrator was asked, and `reply` answers
// it ({ code, stdout, stderr }, or nothing for a plain success).
function machine(t, { reply = () => {}, projectAccess } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-units-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const calls = [], waits = []
  const users = {
    copy: COPY, path: async () => PATHS,
    admin: async argv => { calls.push(argv); return { code: 0, stdout: '', stderr: '', ...await reply(argv) } },
  }
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  store.setValue('app', 'API_KEY', SECRET)
  const units = createLiveUnits({ deps: { projectAccess: projectAccess ?? (async () => users), folder: store.folder, sleep: async ms => { waits.push(ms) } } })
  const request = version => ({ project: 'app', version, cwd: `/srv/gusta/app-live/${version}`, port: 4710, command: 'npm start -- "$PORT"', envFile: store.copyValues('app', version) })
  return { base, calls, waits, store, units, request }
}

// What `systemctl show` prints for a unit.
const shown = state => ({ stdout: Object.entries({ LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', ExecMainStatus: 0, NRestarts: 0, ...state }).map(([name, value]) => `${name}=${value}\n`).join('') })
const asked = (argv, ...words) => words.every((word, at) => argv[at] === word)
const keeperOf = argv => ({ script: argv[argv.indexOf('-e') + 1], cap: argv.at(-1) })

test('a product unit is named by its project and its version', () => {
  assert.equal(unitName('app', 'v-1'), 'gusta-live-app.v-1.service')
  assert.equal(unitName('app', 'v-1', { build: true }), 'gusta-live-app.v-1.build.service')
  assert.equal(unitPrefix(), UNIT_PREFIX)
  assert.ok(unitName('app', 'v-1').startsWith(unitPrefix('app')) && unitName('app', 'v-1', { build: true }).startsWith(unitPrefix('app')))
  // A project whose id starts like another's is not found under the other's prefix.
  assert.equal(unitName('app-2', 'v1').startsWith(unitPrefix('app')), false)
  assert.deepEqual(unitParts(unitName('my-app', 'a_1')), { project: 'my-app', version: 'a_1', build: false })
  assert.deepEqual(unitParts(unitName('my-app', 'a_1', { build: true })), { project: 'my-app', version: 'a_1', build: true })
  for (const other of ['ssh.service', 'gusta-room-0a.service', 'gusta-live-app.service', 'gusta-live-app.v1.timer', 'gusta-live-a.b.c.service', undefined]) assert.equal(unitParts(other), null)
  for (const bad of ['', 'a.b', 'a/b', '../x', 'a b', 7]) {
    assert.throws(() => unitName(bad, 'v1'), /id of a project/)
    assert.throws(() => unitName('app', bad), /id of a version/)
  }
})

test('a process unit starts as the project user with its port, its environment file, a restart and an end for its whole control group', linux, async t => {
  const { base, calls, store, units, request } = machine(t)
  const asking = request('v1'), envFile = path.join(base, 'live/app/env/v1.env'), output = path.join(base, 'live/app/output/v1.log')
  assert.deepEqual(await units.start(asking), { ok: true, unit: 'gusta-live-app.v1.service', output })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ['systemctl', 'reset-failed', 'gusta-live-app.v1.service'])
  const { script, cap } = keeperOf(calls[1])
  assert.deepEqual(calls[1], ['systemd-run', '--unit=gusta-live-app.v1.service', '--uid=gusta-work',
    '--property=KillMode=control-group', '--property=TimeoutStopSec=10', '--property=UMask=0027',
    `--property=EnvironmentFile=${envFile}`, `--property=StandardOutput=append:${output}`,
    `--setenv=PATH=${PATHS}`, '--working-directory=/srv/gusta/app-live/v1', '--expand-environment=no', '--quiet',
    '--property=Restart=always', `--property=StartLimitBurst=${LIVE.restartLimit}`, `--property=StartLimitIntervalSec=${LIVE.restartWindowMs}ms`,
    '--', '/usr/bin/env', 'PORT=4710', '/bin/sh', '-c', '/bin/sh -c "$0" 2>&1 | exec "$@"', 'npm start -- "$PORT"',
    `${COPY}/bin/node`, '-e', script, String(LIVE.outputBytes)])
  assert.equal(cap, String(LIVE.outputBytes))
  // The unit goes on by itself: nothing waits for it and nothing collects it.
  for (const absent of ['--wait', '--pipe', '--collect']) assert.equal(calls[1].includes(absent), false)
  // The values are in the file alone, which stays for the unit's next start.
  const lines = readFileSync(envFile, 'utf8').trimEnd().split('\n')
  assert.deepEqual(lines, ['API_KEY="sk-live-4f9a \\"quoted\\" value"'])
  const told = JSON.stringify(calls)
  for (const hidden of [SECRET, JSON.stringify(SECRET), lines[0], JSON.stringify(lines[0]).slice(1, -1), 'API_KEY']) assert.equal(told.includes(hidden), false)
  assert.equal(store.copyIsCurrent('app', 'v1'), true)
  // The output file is the service user's before systemd opens it.
  assert.deepEqual([statSync(path.dirname(output)).mode & 0o777, statSync(output).mode & 0o777, statSync(output).size], [0o700, 0o600, 0])
})

test('each version has an output file of its own, and a new start keeps what the file holds', linux, async t => {
  const { calls, units, request } = machine(t)
  const first = await units.start(request('v1'))
  writeFileSync(first.output, 'earlier\n', { flag: 'a' })
  const again = await units.start(request('v1')), second = await units.start(request('v2'))
  assert.equal(again.output, first.output)
  assert.notEqual(second.output, first.output)
  assert.equal(units.outputFile('app', 'v2'), second.output)
  assert.equal(readFileSync(first.output, 'utf8'), 'earlier\n')
  assert.ok(calls.at(-1).includes(`--property=StandardOutput=append:${second.output}`))
})

test('a start with a part missing or a wrong id is refused before the administrator is asked', async t => {
  const { calls, units, request } = machine(t)
  const good = request('v1')
  for (const wrong of [{ port: 0 }, { port: '4710' }, { command: ' ' }, { cwd: 'relative' }, { envFile: undefined }, { version: 'a.b' }, { project: '../x' }]) {
    const answer = await units.start({ ...good, ...wrong })
    assert.equal(answer.ok, false)
    assert.equal(typeof answer.reason, 'string')
  }
  assert.equal((await units.build({ ...good, command: '' })).ok, false)
  assert.deepEqual(calls, [])
})

// Runs the script a unit would run, with `file` as its output as systemd opens it.
function keep(script, cap, file, input) {
  const output = openSync(file, 'a')
  try { return spawnSync(process.execPath, ['-e', script, String(cap)], { input, stdio: ['pipe', output, 'pipe'], encoding: 'utf8' }) } finally { closeSync(output) }
}

test('the output file never passes its cap and keeps the newest whole lines', linux, async t => {
  const { base, calls, units, request } = machine(t)
  await units.start(request('v1'))
  const { script } = keeperOf(calls[1]), file = path.join(base, 'out.log'), cap = 400_000
  writeFileSync(file, 'earlier\n')
  // Below the cap the output is added to what the file holds.
  assert.equal(keep(script, cap, file, 'one\ntwo\n').status, 0)
  assert.equal(readFileSync(file, 'utf8'), 'earlier\none\ntwo\n')
  // Far more than the cap: the file holds the end of it, from the start of a line.
  const total = 60_000, text = Array.from({ length: total }, (_, n) => `line ${n} of the output of a product\n`).join('')
  assert.equal(keep(script, cap, file, text).status, 0)
  const held = readFileSync(file, 'utf8'), numbers = held.trimEnd().split('\n').map(entry => Number(/^line (\d+) of the output of a product$/.exec(entry)?.[1]))
  assert.ok(statSync(file).size <= cap && statSync(file).size > cap / 4, `size ${statSync(file).size}`)
  assert.equal(numbers.at(-1), total - 1)
  assert.deepEqual(numbers, Array.from({ length: numbers.length }, (_, n) => total - numbers.length + n))
  // A line longer than what is kept is dropped whole, never cut: a saved value inside it would lose its mask.
  const small = path.join(base, 'small.log')
  assert.equal(keep(script, 1000, small, `${'x'.repeat(5000)}${SECRET}${'y'.repeat(5000)}\nafter\n`).status, 0)
  assert.equal(readFileSync(small, 'utf8'), 'after\n')
})

test('a build unit runs to its end and returns its exit state and its output', linux, async t => {
  let states, printed
  const { base, calls, waits, units, request } = machine(t, {
    reply: argv => {
      if (asked(argv, 'systemd-run')) writeFileSync(argv.find(word => word.startsWith('--property=StandardOutput=append:')).split(':')[1], printed, { flag: 'a' })
      if (asked(argv, 'systemctl', 'show')) return shown(states.shift())
    },
  })
  const envFile = path.join(base, 'live/app/env/v1.env'), output = path.join(base, 'live/app/output/v1.build.log'), unit = 'gusta-live-app.v1.build.service'
  states = [{}, {}, { SubState: 'exited' }]
  printed = 'installing\nbuilt in 2s\n'
  assert.deepEqual(await units.build({ ...request('v1'), command: 'npm ci && npm run build' }), { ok: true, code: 0, result: 'success', output: printed })
  assert.deepEqual(calls[0], ['systemctl', 'reset-failed', unit])
  assert.deepEqual(calls[1], ['systemd-run', `--unit=${unit}`, '--uid=gusta-work',
    '--property=KillMode=control-group', '--property=TimeoutStopSec=10', '--property=UMask=0027',
    `--property=EnvironmentFile=${envFile}`, `--property=StandardOutput=append:${output}`,
    `--setenv=PATH=${PATHS}`, '--working-directory=/srv/gusta/app-live/v1', '--expand-environment=no', '--quiet',
    '--property=RemainAfterExit=yes', '--property=RuntimeMaxSec=1800000ms', '--', '/bin/sh', '-c', 'npm ci && npm run build'])
  // It asks until the unit has ended, then lets systemd forget the unit.
  assert.deepEqual(calls.slice(2).map(argv => argv.slice(0, 3).join(' ')), [`systemctl show ${unit}`, `systemctl show ${unit}`, `systemctl show ${unit}`, `systemctl stop ${unit}`, `systemctl reset-failed ${unit}`])
  assert.deepEqual(waits, [1000, 1000, 1000])
  assert.equal(JSON.stringify(calls).includes(SECRET), false)
  // The output is not masked yet, so its file does not stay.
  assert.equal(existsSync(output), false)
  assert.equal(existsSync(envFile), true)

  states = [{ ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', ExecMainStatus: 2 }]
  printed = 'error: no such script\n'
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: 'The build ended with exit status 2.', code: 2, result: 'exit-code', output: printed })
  states = [{ ActiveState: 'failed', SubState: 'failed', Result: 'timeout', ExecMainStatus: 15 }]
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: 'The build was ended after 30 minutes.', code: null, result: 'timeout', output: printed })
  states = [{ LoadState: 'not-found', ActiveState: 'inactive', SubState: 'dead' }]
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: 'The build was stopped before its end.', output: printed })

  // A long output comes back as its end, from the start of a line.
  states = [{ SubState: 'exited' }]
  printed = `${'a'.repeat(LIVE.recordBytes)}\n${'b'.repeat(100)}\nlast\n`
  assert.equal((await units.build(request('v1'))).output, `${'b'.repeat(100)}\nlast\n`)
  assert.equal(existsSync(output), false)
})

test('a build that cannot start or cannot be asked returns the reason and leaves no output file', linux, async t => {
  let refuse = 'systemd-run'
  const { base, calls, units, request } = machine(t, { reply: argv => argv[0] === refuse || argv[1] === refuse ? { code: 1, stderr: 'Failed to start transient service unit: no\n' } : undefined })
  const output = path.join(base, 'live/app/output/v1.build.log')
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: 'systemd-run failed: Failed to start transient service unit: no' })
  assert.equal(existsSync(output), false)
  refuse = 'show'
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: 'systemctl show failed: Failed to start transient service unit: no' })
  // The unit it started is stopped all the same.
  assert.ok(calls.some(argv => asked(argv, 'systemctl', 'stop', 'gusta-live-app.v1.build.service')))
  assert.equal(existsSync(output), false)
})

test('running, stop and list answer from what the administrator replies', async t => {
  let reply = () => {}
  const { calls, units } = machine(t, { reply: argv => reply(argv) })
  const unit = unitName('app', 'v1')

  reply = () => shown({})
  assert.deepEqual(await units.running(unit), { ok: true, running: true, keepsEnding: false, state: 'active', restarts: 0 })
  assert.deepEqual(calls.at(-1), ['systemctl', 'show', unit, '--property=LoadState,ActiveState,SubState,Result,ExecMainStatus,NRestarts'])
  // Between two runs systemd still holds the unit up.
  reply = () => shown({ ActiveState: 'activating', SubState: 'auto-restart', Result: 'exit-code', NRestarts: 2 })
  assert.deepEqual(await units.running(unit), { ok: true, running: true, keepsEnding: false, state: 'activating', restarts: 2 })
  reply = () => shown({ ActiveState: 'failed', SubState: 'failed', Result: 'start-limit-hit', NRestarts: 5 })
  assert.deepEqual(await units.running(unit), { ok: true, running: false, keepsEnding: true, state: 'failed', restarts: 5 })
  reply = () => shown({ LoadState: 'not-found', ActiveState: 'inactive', SubState: 'dead' })
  assert.deepEqual(await units.running(unit), { ok: true, running: false, keepsEnding: false, state: 'inactive', restarts: 0 })
  reply = () => ({ stdout: '' })
  assert.deepEqual(await units.running(unit), { ok: false, reason: `systemctl show told no state of ${unit}.` })

  calls.length = 0
  reply = () => {}
  assert.deepEqual(await units.stop(unit), { ok: true })
  assert.deepEqual(calls, [['systemctl', 'stop', unit], ['systemctl', 'reset-failed', unit]])
  // A unit that is gone is stopped. One that systemd still holds is not.
  reply = argv => asked(argv, 'systemctl', 'stop') ? { code: 5, stderr: `Failed to stop ${unit}: Unit ${unit} not loaded.\n` } : asked(argv, 'systemctl', 'show') ? shown({ LoadState: 'not-found', ActiveState: 'inactive', SubState: 'dead' }) : undefined
  assert.deepEqual(await units.stop(unit), { ok: true })
  reply = argv => asked(argv, 'systemctl', 'stop') ? { code: 1, stderr: 'Job failed.\n' } : asked(argv, 'systemctl', 'show') ? shown({}) : undefined
  assert.deepEqual(await units.stop(unit), { ok: false, reason: 'systemctl stop failed: Job failed.' })

  calls.length = 0
  reply = () => ({ stdout: [
    'gusta-live-app.v2.service       loaded active   running /usr/bin/env PORT=4711 /bin/sh -c …',
    'gusta-live-app.v1.service       loaded failed   failed  /usr/bin/env PORT=4710 /bin/sh -c gusta-live-x.y.service',
    '● gusta-live-app.v3.build.service loaded active exited  /bin/sh -c npm run build',
    'gusta-live-other.v1.service     loaded active   running /usr/bin/env',
    'gusta-live-broken.service       loaded active   running not a product unit', '',
  ].join('\n') })
  assert.deepEqual(await units.list(), { ok: true, units: ['gusta-live-app.v1.service', 'gusta-live-app.v2.service', 'gusta-live-app.v3.build.service', 'gusta-live-other.v1.service'] })
  assert.deepEqual(calls, [['systemctl', 'list-units', '--all', '--plain', '--no-legend', '--type=service', 'gusta-live-*']])
  assert.deepEqual((await units.list(unitPrefix('app'))).units, ['gusta-live-app.v1.service', 'gusta-live-app.v2.service', 'gusta-live-app.v3.build.service'])
  assert.deepEqual(calls.at(-1).at(-1), 'gusta-live-app.*')
})

test('a failing administrator call returns a reason and throws nothing', async t => {
  const refused = { code: 1, stdout: '', stderr: 'sudo: a password is required\n' }
  const { units, request } = machine(t, { reply: () => refused })
  const unit = unitName('app', 'v1')
  assert.deepEqual(await units.start(request('v1')), { ok: false, reason: 'systemd-run failed: sudo: a password is required' })
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: 'systemd-run failed: sudo: a password is required' })
  assert.deepEqual(await units.running(unit), { ok: false, reason: 'systemctl show failed: sudo: a password is required' })
  assert.deepEqual(await units.stop(unit), { ok: false, reason: 'systemctl show failed: sudo: a password is required' })
  assert.deepEqual(await units.list(), { ok: false, reason: 'systemctl list-units failed: sudo: a password is required' })

  // An administrator that cannot be called at all.
  const broken = machine(t, { projectAccess: async () => ({ copy: COPY, path: async () => PATHS, admin: async () => { throw new Error('spawn sudo ENOENT') } }) })
  for (const answer of [await broken.units.start(broken.request('v1')), await broken.units.build(broken.request('v1')), await broken.units.running(unit), await broken.units.stop(unit), await broken.units.list()]) {
    assert.deepEqual(answer, { ok: false, reason: 'spawn sudo ENOENT' })
  }
})

test('without the two users no unit is started and the reason says so', async t => {
  const none = machine(t, { projectAccess: async () => null }), unit = unitName('app', 'v1')
  for (const answer of [await none.units.start(none.request('v1')), await none.units.build(none.request('v1')), await none.units.running(unit), await none.units.stop(unit), await none.units.list()]) {
    assert.equal(answer.ok, false)
    assert.match(answer.reason, /no gusta-work user, so it hosts nothing/)
  }
  const half = machine(t, { projectAccess: async () => { throw new Error('No project session starts: it needs the server\'s own users.') } })
  assert.deepEqual(await half.units.list(), { ok: false, reason: 'No project session starts: it needs the server\'s own users.' })
})

test('only a product unit is asked about or stopped', async t => {
  const { calls, units } = machine(t)
  for (const other of ['ssh.service', 'gusta-hyper.service', 'gusta-room-0a1b.service', 'gusta-live-app.service', 'gusta-live-*', '', undefined]) {
    assert.equal((await units.stop(other)).ok, false)
    assert.equal((await units.running(other)).ok, false)
  }
  for (const prefix of ['', 'gusta-', 'ssh', 'gusta-live-*', 'gusta-live-a b', null]) assert.equal((await units.list(prefix)).ok, false)
  assert.deepEqual(calls, [])
})
