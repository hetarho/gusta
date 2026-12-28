import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { SIGN_IN, signInArguments, signInTerminal, startSignIn, withoutCredentials } from '../src/account-sign-in.mjs'
import { accounts, accountSignInCommand, addAccount } from '../src/accounts.mjs'

const CODE = 'made-up#code-1234'
// Prints a coloured link inside a terminal's own link escape and a prompt without a newline, then repeats what it read.
const STAND_IN = `#!/bin/sh
[ -t 0 ] && [ -t 1 ] && echo "on a terminal"
echo "arguments: $*"
[ -n "$STAND_IN_PID" ] && echo "process $$"
printf '\\033[1mOpen\\033[0m \\033]8;;https://example.test/hidden\\033\\\\https://example.test/sign-in\\033]8;;\\033\\\\\\r\\n'
printf 'Paste code here > '
read -r code
echo "$code"
echo "checked $code"
[ "$code" = '${CODE}' ] && : > "$STAND_IN_STATE"
exit 0
`

async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "gusta sign-in's "))
  const state = path.join(root, 'signed-in')
  const values = { XDG_CONFIG_HOME: path.join(root, 'config'), STAND_IN_STATE: state, PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH }
  const previous = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]))
  Object.assign(process.env, values)
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(path.join(root, 'bin'))
  const program = path.join(root, 'bin', 'claude')
  await writeFile(program, STAND_IN)
  await chmod(program, 0o755)
  return { root, program, probe: async () => fs.existsSync(state) }
}

async function until(relay, pattern) {
  for (let tries = 0; tries < 500; tries++) {
    const { lines, state } = relay.read()
    if (lines.some(line => pattern.test(line))) return lines
    if (state !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`no line matches ${pattern}: ${JSON.stringify(relay.read())}`)
}

// The wrapper ends what is left of the program as it exits, so the program can be seen a moment longer.
async function gone(pid) {
  for (let tries = 0; tries < 500; tries++) {
    try { process.kill(pid, 0) } catch (error) { return assert.equal(error.code, 'ESRCH') }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`the program ${pid} is still running`)
}

function fakeChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), signals: [] })
  child.kill = signal => { child.signals.push(signal) }
  return child
}

function fakeClock() {
  let now = 0
  const timers = new Set()
  return {
    setTimeout(run, ms) { const timer = { run, at: now + ms }; timers.add(timer); return timer },
    clearTimeout(timer) { timers.delete(timer) },
    advance(ms) {
      now += ms
      for (const timer of [...timers]) if (timer.at <= now && timers.delete(timer)) timer.run()
    },
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve))
const fakeRelay = (request = { tool: 'claude' }, probe = async () => true) => {
  const child = fakeChild(), clock = fakeClock()
  const start = () => startSignIn(request, { spawn: () => child, clock, probe, find: name => name })
  return { child, clock, start, relay: start() }
}
const posix = { skip: process.platform === 'win32' && 'the relay needs a POSIX terminal wrapper' }

test('sign-in arguments select the profile, and the printed command uses the same table', async t => {
  await setup(t)
  for (const tool of ['claude', 'codex', 'agy']) await addAccount(tool, 'team')
  const dir = tool => accounts(tool)[0].dir
  assert.deepEqual(signInArguments({ tool: 'claude' }).argv, ['claude', 'auth', 'login'])
  assert.deepEqual(signInArguments({ tool: 'codex', label: 'default' }).argv, ['codex', 'login', '--device-auth'])
  const agy = signInArguments({ tool: 'agy', label: 'team' })
  assert.deepEqual(agy.argv, ['agy', `--gemini_dir=${dir('agy')}`, 'login', '--no-browser'])
  assert.equal(agy.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  assert.equal(signInArguments({ tool: 'claude', label: 'team' }).env.CLAUDE_CONFIG_DIR, dir('claude'))
  assert.throws(() => signInArguments({ tool: 'claude', label: 'missing' }), /not registered/)
  assert.throws(() => signInArguments({ tool: 'other' }), /Unknown agent tool/)
  assert.equal(accountSignInCommand({ tool: 'claude', dir: "/a'b" }, 'linux'), "CLAUDE_CONFIG_DIR='/a'\\''b' claude auth login")
  assert.equal(accountSignInCommand({ tool: 'codex', dir: "C:\\a'b" }, 'win32'), "$env:CODEX_HOME = 'C:\\a''b'; codex login")
  assert.equal(accountSignInCommand({ tool: 'agy', dir: '/a' }, 'linux'), "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy --gemini_dir='/a' login --no-browser")
  assert.equal(accountSignInCommand({ tool: 'agy', dir: 'C:\\a' }, 'win32'), "$env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'; agy --gemini_dir='C:\\a' login --no-browser")
})

test('the terminal form hands the terminal over and reports by the probe', async t => {
  await setup(t)
  await addAccount('claude', 'team')
  const calls = [], order = []
  const spawn = (...call) => {
    calls.push(call)
    const child = new EventEmitter()
    setImmediate(() => { order.push('closed'); child.emit('close', 0) })
    return child
  }
  for (const answer of [true, false, null]) {
    const probe = async (tool, label) => { order.push(`${tool}/${label}`); return answer }
    assert.equal(await signInTerminal({ tool: 'claude', label: 'team' }, { spawn, probe }), answer === true)
  }
  assert.deepEqual(order.slice(0, 2), ['closed', 'claude/team'])
  const [command, args, options] = calls[0]
  assert.deepEqual([command, args, options.stdio], ['claude', ['auth', 'login'], 'inherit'])
  assert.equal(options.env.CLAUDE_CONFIG_DIR, accounts('claude')[0].dir)

  const command2 = { argv: ['host-client', 'sign in'], env: { ONLY: '1' } }
  assert.equal(await signInTerminal({ command: command2, probe: async () => true }, { spawn }), true)
  assert.deepEqual(calls.at(-1), ['host-client', ['sign in'], { stdio: 'inherit', env: { ONLY: '1' } }])
  const missing = () => { const child = new EventEmitter(); setImmediate(() => child.emit('error', Object.assign(new Error(), { code: 'ENOENT' }))); return child }
  await assert.rejects(signInTerminal({ tool: 'claude' }, { spawn: missing }), /claude could not be started \(ENOENT\)/)
})

test('a relay carries plain text out and a typed line in, and stores neither', posix, async t => {
  const { root, probe } = await setup(t)
  const written = []
  for (const target of [fs, fs.promises]) {
    for (const name of ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'open', 'openSync', 'write', 'writeSync']) {
      if (typeof target[name] === 'function') t.mock.method(target, name, (...args) => { written.push([name, ...args]); throw new Error('no write') })
    }
  }
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, name, (...args) => { written.push([name, ...args]) })
  syncBuiltinESMExports()
  let relay
  try {
    relay = startSignIn({ tool: 'claude' }, { probe })
    const before = await until(relay, /Paste code/)
    assert.deepEqual(before, ['on a terminal', 'arguments: auth login', 'Open https://example.test/sign-in', 'Paste code here >'])
    const { next } = relay.read()
    assert.throws(() => relay.write('two\nlines'), /one line/)
    relay.write(CODE)
    assert.equal(await relay.done, 'signed-in')
    assert.deepEqual(relay.read(next), { lines: ['checked'], next: next + 1, state: 'signed-in' })
    assert.throws(() => relay.write('late'), /has ended/)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual(written, [])
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'claude') continue
    assert.doesNotMatch(await readFile(path.join(entry.parentPath ?? entry.path, entry.name), 'utf8'), /made-up|example\.test/)
  }
})

test('a prepared command runs through the relay and ends by its own probe', posix, async t => {
  const { program, probe } = await setup(t)
  const command = { argv: [program, "it's", '$HOME'], env: { ...process.env } }
  const other = () => assert.fail('the account probe is not used')
  for (const [code, state] of [['wrong-code', 'failed'], [CODE, 'signed-in']]) {
    const relay = startSignIn({ command, probe }, { probe: other })
    assert.ok((await until(relay, /Paste code/)).includes("arguments: it's $HOME"))
    relay.write(code)
    assert.equal(await relay.done, state)
  }
})

test('without util-linux script the relay uses the next wrapper, and without any it names the terminal', posix, async t => {
  const { probe } = await setup(t)
  assert.throws(() => startSignIn({ tool: 'claude' }, { find: () => null }), /Sign in from the terminal/)
  const python = process.env.PATH.split(path.delimiter).map(folder => path.join(folder, 'python3')).find(file => fs.existsSync(file))
  if (!python) return t.diagnostic('python3 is not installed; its wrapper was not run')
  const relay = startSignIn({ tool: 'claude' }, { probe, find: name => name === 'python3' ? python : null })
  assert.ok((await until(relay, /Paste code/)).includes('on a terminal'))
  relay.write(CODE)
  assert.equal(await relay.done, 'signed-in')
  assert.ok(!relay.read().lines.some(line => line.includes(CODE)))
})

test('a cancelled relay ends the program and frees the account', posix, async t => {
  const { probe } = await setup(t)
  process.env.STAND_IN_PID = '1'
  t.after(() => { delete process.env.STAND_IN_PID })
  const relay = startSignIn({ tool: 'claude' }, { probe })
  const lines = await until(relay, /Paste code/)
  const pid = Number(lines.find(line => line.startsWith('process ')).slice(8))
  process.kill(pid, 0)
  assert.throws(() => startSignIn({ tool: 'claude' }, { probe }), /already running/)
  assert.equal(await relay.cancel(), 'cancelled')
  await gone(pid)
  const again = startSignIn({ tool: 'claude' }, { probe })
  assert.notEqual(again.id, relay.id)
  again.write('wrong-code')
  assert.equal(await again.done, 'failed')
})

test('a relay without output or input ends by itself', async () => {
  const { child, clock, start, relay } = fakeRelay()
  clock.advance(SIGN_IN.idleMs - 1)
  child.stdout.write('still here\n')
  await settle()
  clock.advance(SIGN_IN.idleMs - 1)
  relay.write('answer')
  clock.advance(SIGN_IN.idleMs - 1)
  assert.equal(relay.read().state, 'running')
  clock.advance(1)
  assert.equal(relay.read().state, 'failed')
  assert.deepEqual(child.signals, ['SIGTERM'])
  assert.throws(start, /already running/)
  clock.advance(5000)
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL'])
  child.emit('close', null)
  assert.equal(await relay.done, 'failed')
})

test('a tool that echoes by itself does not bring the typed line back', async () => {
  const { child, clock, relay } = fakeRelay()
  child.stdout.write('Code: ')
  await settle(); clock.advance(200)
  relay.write(CODE)
  // Redraws the prompt after each key, pauses in the middle and splits an escape sequence.
  for (const chunk of ['\r\x1b[KCode: made', '\r\x1b[KCode: made-up#c', '', 'ode-12\x1b[', '0m34\r\n', `rejected ${CODE}\n`, 'Try again? ']) {
    child.stdout.write(chunk)
    await settle(); clock.advance(200)
  }
  relay.write('y')
  child.stdout.write('y\r\nyes, retrying\n')
  await settle()
  assert.deepEqual(relay.read().lines, ['Code:', 'rejected', 'Try again?', 'yes, retrying'])
  child.emit('close', 0)
  assert.equal(await relay.done, 'signed-in')
})

test('a credential the tool prints never enters the relayed lines', async () => {
  const { child, clock, relay } = fakeRelay()
  const jwt = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJtYWRlLXVwIn0.c2lnbmF0dXJl'
  child.stdout.write(`Open https://example.test/auth?token=link-part&code=1\nToken: made-up-token-1\nSaved api_key=made-up-key-2 for you\nBearer ${jwt} ok\n`)
  await settle()
  // A line that pauses after its label keeps the rest of that line out too.
  child.stdout.write('Your secret is made-')
  await settle(); clock.advance(200)
  child.stdout.write('up-rest-3\nSigned in as someone@example.test\n')
  await settle()
  const { lines } = relay.read()
  assert.deepEqual(lines, ['Open https://example.test/auth?token=link-part&code=1', 'Token:', 'Saved api_key= for you', 'Bearer  ok', 'Your secret is', 'Signed in as someone@example.test'])
  assert.doesNotMatch(JSON.stringify(lines), /made-up|eyJ/)
  assert.equal(withoutCredentials('Enter the key: '), 'Enter the key: ')
  child.emit('close', 0)
  await relay.done
})

test('a credential that arrives apart from its label never enters the relayed lines', async () => {
  const { child, clock, relay } = fakeRelay()
  const seen = []
  const pieces = ['Token: ', 'private-token-value\n', 'Token: Bearer private-token-value\n', 'Token: Bearer ', 'private-token-value\n',
    'Your password', ' is private-token-value\n', 'API key', ': private-', 'token-value and more\n', 'Signed in\n']
  for (const piece of pieces) {
    child.stdout.write(piece)
    await settle(); clock.advance(200)
    seen.push(...relay.read().lines)
  }
  assert.doesNotMatch(JSON.stringify(seen), /private|value|Bearer/)
  assert.deepEqual(relay.read().lines, ['Token:', 'Your password', ' is', 'API key', ':', 'Signed in'])
  assert.equal(withoutCredentials('Authorization token: Bearer private-token-value sent'), 'Authorization token:  sent')
  child.emit('close', 0)
  await relay.done
})

test('a quoted credential never enters the relayed lines', async () => {
  const leak = /private|value|Bearer|Basic|several|words/
  const texts = ['Token: "Bearer private-token-value"', "Token: 'Bearer private-token-value'", 'Token: "private-token-value"', "token='Basic private several words'",
    'Token: "private several words" kept', 'Token: "Bearer private-token-value', '"token": "Bearer private-token-value",', "'token': 'private-token-value'",
    'Authorization: Bearer private-token-value', 'Authorization: Bearer "private several words"']
  for (const text of texts) assert.doesNotMatch(withoutCredentials(text), leak, text)
  assert.equal(withoutCredentials('Token: "Bearer private-token-value"'), 'Token: ')
  assert.equal(withoutCredentials('Token: "private several words" kept'), 'Token:  kept')
  assert.equal(withoutCredentials('"token": "Bearer private-token-value",'), '"token": ,')
  assert.equal(withoutCredentials('Authorization: Bearer private-token-value'), 'Authorization: ')
  // What the relay shows today stays.
  assert.equal(withoutCredentials('Token: "https://example.test/auth?token=link-part&code=1"'), 'Token: "https://example.test/auth?token=link-part&code=1"')
  assert.equal(withoutCredentials('Open https://example.test/auth?token=link-part&code=1'), 'Open https://example.test/auth?token=link-part&code=1')
  assert.equal(withoutCredentials('Enter the key: '), 'Enter the key: ')
})

test('a quoted credential that arrives in pieces never enters the relayed lines', async () => {
  const leak = /private|value|Bearer/
  const { child, clock, relay } = fakeRelay()
  const seen = []
  const splits = [['Token: "Bearer private-token-value"\n'], ['Token:', ' "Bearer private-token-value"\n'], ['Token: ', '"Bearer private-token-value"\n'],
    ['Token: "', 'Bearer private-token-value"\n'], ['Token: "Bearer ', 'private-token-value"\n'], ['Token: "Bearer private-', 'token-value"\n'],
    ['"token": "Bearer private-', 'token-value",\n'], ['Authorization:', ' Bearer ', 'private-token-value\n']]
  for (const pieces of splits) {
    for (const piece of [...pieces, 'next line\n']) {
      child.stdout.write(piece)
      await settle(); clock.advance(200)
      seen.push(...relay.read().lines)
    }
  }
  assert.doesNotMatch(JSON.stringify(seen), leak)
  assert.ok(seen.includes('Token:') && seen.includes('Authorization:') && seen.includes('next line'))
  child.emit('close', 0)
  await relay.done
})

test('a relay keeps the last lines and their positions', async () => {
  const { child, relay } = fakeRelay()
  child.stdout.write(Array.from({ length: SIGN_IN.maxLines + 5 }, (_, i) => `line ${i}\n`).join(''))
  await settle()
  const { lines, next } = relay.read()
  assert.deepEqual([lines.length, lines[0], next], [SIGN_IN.maxLines, 'line 5', SIGN_IN.maxLines + 5])
  assert.deepEqual(relay.read(next - 1).lines, [`line ${next - 1}`])
  child.emit('error', new Error('gone'))
  await relay.done
})
