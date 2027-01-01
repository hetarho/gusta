import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLiveStore, LIVE } from '../src/publish-live-store.mjs'
import { createLiveUnits, UNIT_PREFIX, unitName, unitParts, unitPrefix } from '../src/publish-live-units.mjs'

const linux = { skip: process.platform === 'win32' }
const SECRET = 'sk-live-4f9a "quoted" value'
const COPY = '/opt/gusta-hyper-running'
const PATHS = `${COPY}/bin:/usr/bin`

// A server with the two users. No command runs: `calls` keeps what the administrator was asked, and `reply` answers
// it ({ code, stdout, stderr }, or nothing for a plain success).
function machine(t, { reply = () => {}, projectAccess, run } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-units-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const calls = [], waits = []
  const users = {
    copy: COPY, path: async () => PATHS,
    admin: async argv => { calls.push(argv); return { code: 0, stdout: '', stderr: '', ...await reply(argv) } },
  }
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  store.setValue('app', 'API_KEY', SECRET)
  const units = createLiveUnits({ deps: { projectAccess: projectAccess ?? (async () => users), folder: store.folder, run, sleep: async ms => { waits.push(ms) } } })
  const request = version => ({ project: 'app', version, cwd: `/srv/gusta/app-live/${version}`, port: 4710, command: 'npm start -- "$PORT"', envFile: store.copyValues('app', version), dataDir: '/srv/gusta/app/.git/gusta/v1/live-data' })
  return { base, calls, waits, store, units, request }
}

// What `systemctl show` prints for a unit.
const shown = state => ({ stdout: Object.entries({ LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', ExecMainStatus: 0, NRestarts: 0, ...state }).map(([name, value]) => `${name}=${value}\n`).join('') })
const asked = (argv, ...words) => words.every((word, at) => argv[at] === word)
const servedOf = argv => argv[argv.indexOf('-p') + 2]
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
    '--setenv=DATA_DIR=/srv/gusta/app/.git/gusta/v1/live-data', '--property=Restart=always', `--property=StartLimitBurst=${LIVE.restartLimit}`, `--property=StartLimitIntervalSec=${LIVE.restartWindowMs}ms`,
    '--', '/usr/bin/env', 'PORT=4710', '/bin/bash', '-p', '-c', servedOf(calls[1]), 'npm start -- "$PORT"',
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
  for (const wrong of [{ port: 0 }, { port: '4710' }, { command: ' ' }, { cwd: 'relative' }, { envFile: undefined }, { dataDir: undefined }, { dataDir: 'live-data' }, { version: 'a.b' }, { project: '../x' }]) {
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
  try { return spawnSync(process.execPath, ['-e', script, String(cap)], { input, stdio: ['pipe', output, 'pipe', 'pipe'], encoding: 'utf8' }) } finally { closeSync(output) }
}

// Runs the command line of a product unit as systemd does: the values in its environment, its output in a file. The
// administrator's copy of node is this one. `ended` is the exit of the unit's main process, which ends the run.
// `more` is the stdio of the unit from descriptor 3 on.
async function serve(t, { command, env = {}, more = [] }) {
  const { base, calls, units, request } = machine(t)
  await units.start({ ...request('v1'), command })
  const argv = calls[1].slice(calls[1].indexOf('--') + 1).map(word => word === `${COPY}/bin/node` ? process.execPath : word)
  const file = path.join(base, 'unit.log'), output = openSync(file, 'a')
  const unit = spawn(argv[0], argv.slice(1), { cwd: base, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', output, output, ...more], detached: true })
  closeSync(output)
  // As the end of a control group: whatever still runs goes with it.
  const end = signal => { try { process.kill(-unit.pid, signal) } catch {} }
  t.after(() => end('SIGKILL'))
  const ended = new Promise(resolve => unit.on('exit', (code, signal) => resolve({ code, signal })))
  const printed = async wanted => {
    for (let tries = 0; tries < 200 && !readFileSync(file, 'utf8').includes(wanted); tries++) await new Promise(resolve => setTimeout(resolve, 25))
    return readFileSync(file, 'utf8')
  }
  return { base, end, ended, printed }
}
const served = { skip: process.platform !== 'linux', timeout: 20_000 }

test('the end of the serve command ends the unit while a process it left holds the output', served, async t => {
  const { base, end, ended, printed } = await serve(t, { command: '(trap "" TERM; : > ready; while [ ! -e go ]; do sleep 0.05; done; echo late) & while [ ! -e ready ]; do sleep 0.01; done; echo up; echo wrong >&2; exit 7' })
  // The command ends only once the left process ignores TERM (`ready`): a TERM before its trap would end it too.
  // The left process ends only after `go`, so this wait would not end if the unit waited for it.
  assert.deepEqual(await ended, { code: 7, signal: null })
  // systemd now asks what is left to end. What it still prints is kept.
  end('SIGTERM')
  writeFileSync(path.join(base, 'go'), '')
  assert.equal(await printed('late\n'), 'up\nwrong\nlate\n')
})

test('the output of a serve command that ends at once is kept', served, async t => {
  const { end, ended, printed } = await serve(t, { command: 'echo no such script >&2; exit 127' })
  assert.equal((await ended).code, 127)
  end('SIGTERM')
  assert.equal(await printed('script\n'), 'no such script\n')
})

test('the saved values reach the product and leave the keeping of its output alone', served, async t => {
  const env = { NODE_OPTIONS: '--input-type=module', BASH_ENV: './absent', UID: '1234', API_KEY: SECRET, PORT: '1' }
  const script = `import process from 'node:process'; const { NODE_OPTIONS, BASH_ENV, UID, API_KEY, PORT } = process.env; console.log(JSON.stringify({ NODE_OPTIONS, BASH_ENV, UID, API_KEY, PORT }))`
  // Whoever runs the tests may have left descriptors open, which a plain child gets too. One more, far above those of
  // the start, makes that so in every run.
  const left = openSync('/dev/null', 'r'), more = [...Array(97).fill('ignore'), left]
  const plain = spawnSync('ls', ['/proc/self/fd'], { stdio: ['ignore', 'pipe', 'pipe', ...more], encoding: 'utf8' }).stdout.trim().split('\n')
  const { ended, printed } = await serve(t, { command: `'${process.execPath}' -e "$SCRIPT"; ls /proc/self/fd | tr '\\n' ' '; echo end`, env: { ...env, SCRIPT: script }, more })
  closeSync(left)
  assert.equal((await ended).code, 0)
  const [values, open] = (await printed('end\n')).split('\n')
  assert.deepEqual(JSON.parse(values), { ...env, PORT: '4710' })
  // The product holds the keeper's pipe as its output alone: the start leaves it no descriptor that a plain child
  // does not have. It may have fewer, because the start uses 4 itself and closes it.
  const held = open.split(' ')
  assert.equal(held.pop(), 'end')
  assert.ok(plain.includes('100'))
  assert.deepEqual(['0', '1', '2'].filter(fd => !held.includes(fd)), [])
  assert.deepEqual(held.filter(fd => !plain.includes(fd)), [])
})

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

test('a build whose unit the administrator does not stop fails with that reason', linux, async t => {
  let state
  const { base, units, request } = machine(t, {
    reply: argv => {
      if (asked(argv, 'systemd-run')) writeFileSync(argv.find(word => word.startsWith('--property=StandardOutput=append:')).split(':')[1], 'built\n', { flag: 'a' })
      if (asked(argv, 'systemctl', 'show')) return state ? shown(state) : { code: 1, stderr: 'no answer' }
      if (asked(argv, 'systemctl', 'stop')) return { code: 1, stderr: 'Access denied\n' }
    },
  })
  const left = 'The unit of the build could not be stopped: systemctl stop failed: Access denied'
  state = { SubState: 'exited' }
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: left, code: 0, result: 'success', output: 'built\n' })
  state = { ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', ExecMainStatus: 2 }
  assert.deepEqual(await units.build(request('v1')), { ok: false, reason: `The build ended with exit status 2. ${left}`, code: 2, result: 'exit-code', output: 'built\n' })
  state = undefined
  const { ok, reason } = await units.build(request('v1'))
  assert.equal(ok, false)
  assert.match(reason, /^systemctl show failed: no answer The unit of the build could not be stopped: /)
  // A unit that is gone needs no stop.
  state = { LoadState: 'not-found', ActiveState: 'inactive', SubState: 'dead' }
  assert.equal((await units.build(request('v1'))).reason, 'The build was stopped before its end.')
  assert.equal(existsSync(path.join(base, 'live/app/output/v1.build.log')), false)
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
  // So it does while a process the ended run left behind is being ended.
  reply = () => shown({ ActiveState: 'deactivating', SubState: 'stop-sigterm', NRestarts: 2 })
  assert.equal((await units.running(unit)).running, true)
  reply = () => shown({ ActiveState: 'failed', SubState: 'failed', Result: 'start-limit-hit', NRestarts: 5 })
  assert.deepEqual(await units.running(unit), { ok: true, running: false, keepsEnding: true, state: 'failed', restarts: 5 })
  // systemd keeps the result of a last run that did not end with 0. A build that failed is no such unit.
  reply = () => shown({ ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', ExecMainStatus: 3, NRestarts: 5 })
  assert.equal((await units.running(unit)).keepsEnding, true)
  assert.equal((await units.running(unitName('app', 'v1', { build: true }))).keepsEnding, false)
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

test('a unit holds a port while every socket that listens there was opened in it', async t => {
  let listing = '', code = 0
  const asked = []
  const { calls, units } = machine(t, { run: async (command, args) => { asked.push([command, ...args]); return { code, stdout: listing, stderr: code ? `ss: no such option\nUsage: ss [ OPTIONS ]\n${'       --more\n'.repeat(99)}` : '' } } })
  const unit = unitName('app', 'v1'), own = `/system.slice/${unit}`
  const listed = (...groups) => groups.map(group => `LISTEN 0      511    127.0.0.1:4710 0.0.0.0:* ${group && `cgroup:${group}`}\n`).join('')
  for (const [held, ...groups] of [
    [true, own], [true, own, `${own}/worker`], [false],
    // Another version, a project session, and a unit of that name in the project user's own manager.
    [false, `/system.slice/${unitName('app', 'v2')}`], [false, '/system.slice/gusta-room-0a.service'], [false, `/user.slice/user-1001.slice/user@1001.service/app.slice/${unit}`],
    // A second program that shares the port, and one whose control group is gone or not told.
    [false, own, '/system.slice/gusta-room-0a.service'], [false, 'unreachable:1a2b'], [false, own, ''],
  ]) {
    listing = listed(...groups)
    assert.deepEqual(await units.holds(unit, 4710), { ok: true, held }, listing)
  }
  assert.deepEqual(asked[0], ['ss', '-H', '-tan', '--cgroup', 'sport = :4710'])
  // Requests that come together share a listing. A later one gets a new one.
  asked.length = 0
  listing = listed(own)
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => units.holds(unit, 4710))), Array(3).fill({ ok: true, held: true }))
  assert.equal(asked.length, 1)
  await units.holds(unit, 4710)
  assert.equal(asked.length, 2)
  code = 1
  const refused = await units.holds(unit, 4710)
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /^ss failed: ss: no such option\. The server needs .*--cgroup.*iproute2.*gusta vps doctor/)
  assert.equal((await units.holds('ssh.service', 22)).ok, false)
  // The administrator is not asked.
  assert.deepEqual(calls, [])
})

test('an open connection is the unit\'s when it was accepted in the unit, whoever has the port by then', async t => {
  let listing = ''
  const { units } = machine(t, { run: async () => ({ code: 0, stdout: listing, stderr: '' }) })
  const unit = unitName('app', 'v1'), own = `cgroup:/system.slice/${unit}`, other = 'cgroup:/system.slice/gusta-room-0a.service'
  const listener = group => `LISTEN 0      511    127.0.0.1:4710 0.0.0.0:* ${group}\n`
  const connection = (from, group, state = 'ESTAB') => `${state}  0      0      127.0.0.1:4710 127.0.0.1:${from} ${group}\n`
  for (const [held, ...lines] of [
    [true, listener(own), connection(50001, own)], [true, listener(own), connection(50002, other), connection(50001, own)],
    [true, `LISTEN 0 511 *:4710 *:* ${own}\n`, `ESTAB 0 0 [::ffff:127.0.0.1]:4710 [::ffff:127.0.0.1]:50001 ${own}\n`],
    // Another program took the connection, and the unit has the port again. Or the other way round.
    [false, listener(own), connection(50001, other)], [false, listener(other), connection(50001, own)],
    // The connection is gone, another visitor's is there, or nobody listens any more.
    [false, listener(own)], [false, listener(own), connection(50002, own)], [false, connection(50001, own)],
    // A listener that waits for the first data.
    [true, listener(own), connection(50001, '', 'SYN-RECV')], [false, listener(own), listener(other), connection(50001, '', 'SYN-RECV')],
    [false, listener(own), connection(50001, '', 'TIME-WAIT')],
  ]) {
    listing = lines.join('')
    assert.deepEqual(await units.holds(unit, 4710, 50001), { ok: true, held }, listing)
  }
})

test('a listing that began before a connection was opened does not answer for it', async t => {
  const running = [], own = `cgroup:/system.slice/${unitName('app', 'v1')}`
  const { units } = machine(t, { run: () => new Promise(resolve => running.push(lines => resolve({ code: 0, stdout: [`LISTEN 0 1 127.0.0.1:4710 0.0.0.0:* ${own}`, ...lines].join('\n'), stderr: '' }))) })
  const line = from => `ESTAB 0 0 127.0.0.1:4710 127.0.0.1:${from} ${own}`
  const ask = from => units.holds(unitName('app', 'v1'), 4710, from), settle = () => new Promise(resolve => setImmediate(resolve))
  const first = ask(50001)
  await settle()
  const later = [ask(50002), ask(50003)]
  await settle()
  assert.equal(running.length, 1)
  running[0]([line(50001)])
  assert.deepEqual(await first, { ok: true, held: true })
  await settle()
  // Those that waited share the next one.
  assert.equal(running.length, 2)
  running[1]([line(50002), line(50003)])
  assert.deepEqual(await Promise.all(later), Array(2).fill({ ok: true, held: true }))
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
