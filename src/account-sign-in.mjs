import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import path from 'node:path'
import { accountArguments, accountEnvironment, DEFAULT_ACCOUNT, SIGN_IN_ARGUMENTS } from './accounts.mjs'
import { accountSignIn } from './agent-catalog.mjs'
import { agyEnvironment } from './agy.mjs'
import { SkillPackageError } from './errors.mjs'

export const SIGN_IN = Object.freeze({ idleMs: 10 * 60_000, maxLines: 200 })
// A prompt has no newline: text that stays quiet this long is passed on as a line.
const QUIET_MS = 150
// `script` passes SIGTERM on, waits 2 s and ends what is left. Killing it earlier would cut that short.
const KILL_MS = 5000
const MAX_LINE = 8192
// Wide enough that a tool does not break its sign-in link over several lines.
const TERMINAL = 'cols 1000 rows 50'

const PYTHON_PTY = 'import pty,sys; sys.exit(1 if pty.spawn(sys.argv[1:]) else 0)'
// The fallback order of docs/design-notes.md "Web sign-in pseudo-terminal relay exploration".
const WRAPPERS = [
  // Only util-linux `script` takes a command this way. /dev/null: no typescript is kept.
  { name: 'script', platform: 'linux', args: line => ['-q', '-e', '-c', line, '/dev/null'], env: { SHELL: '/bin/sh' } },
  { name: 'python3', args: line => ['-c', PYTHON_PTY, '/bin/sh', '-c', line] },
  // socat parses quotes and commas in an address itself, so the command travels in a variable.
  { name: 'socat', args: () => ['-', 'SYSTEM:set -f;IFS=;eval $GUSTA_SIGN_IN_COMMAND,pty,setsid,ctty,stderr'], env: line => ({ GUSTA_SIGN_IN_COMMAND: line }) },
  { name: 'unbuffer', args: line => ['-p', '/bin/sh', '-c', line] },
]

function onPath(name, env) {
  for (const folder of String(env.PATH ?? process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)) {
    const file = path.join(folder, name)
    try { accessSync(file, constants.X_OK); return file } catch {}
  }
  return null
}

const quote = word => `'${word.replaceAll("'", "'\\''")}'`

function wrap({ argv, env }, find) {
  for (const wrapper of process.platform === 'win32' ? [] : WRAPPERS) {
    if (wrapper.platform && wrapper.platform !== process.platform) continue
    const file = find(wrapper.name, env)
    if (!file) continue
    const line = `stty -echo ${TERMINAL}; exec ${argv.map(quote).join(' ')}`
    const extra = typeof wrapper.env === 'function' ? wrapper.env(line) : wrapper.env
    return { file, args: wrapper.args(line), env: { ...env, TERM: env.TERM ?? 'xterm', ...extra } }
  }
  throw new SkillPackageError('This machine has no program that provides a terminal for the relay (script, python3, socat or unbuffer). Sign in from the terminal: open `gusta` there.')
}

export function signInArguments({ tool, label = DEFAULT_ACCOUNT }) {
  const record = Object.hasOwn(SIGN_IN_ARGUMENTS, tool) ? SIGN_IN_ARGUMENTS[tool] : null
  if (!record) throw new SkillPackageError('Unknown agent tool.')
  const env = accountEnvironment(tool, label)
  return {
    argv: [tool, ...accountArguments(tool, label), ...record.args, ...record.remote],
    env: tool === 'agy' ? agyEnvironment(env) : env,
  }
}

// An account of an agent tool, or a prepared `{ command: { argv, env }, probe }`.
function prepare(request, accountProbe) {
  if (request.command) {
    const { argv, env = process.env } = request.command
    return { argv, env, key: JSON.stringify(argv), signedIn: async () => await request.probe() === true }
  }
  const { tool, label = DEFAULT_ACCOUNT } = request
  return { ...signInArguments({ tool, label }), key: `${tool}/${label}`, signedIn: async () => await accountProbe(tool, label) === true }
}

export async function signInTerminal(request, { spawn = nodeSpawn, probe = accountSignIn } = {}) {
  const { argv, env, signedIn } = prepare(request, probe)
  // Ctrl-C reaches the tool through the terminal and must not end this process with it.
  const ignore = () => {}
  process.on('SIGINT', ignore)
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), { stdio: 'inherit', env })
      child.once('error', error => reject(new SkillPackageError(`${argv[0]} could not be started (${error.code ?? 'error'}).`)))
      child.once('close', resolve)
    })
  } finally { process.off('SIGINT', ignore) }
  return signedIn()
}

// Terminal output → plain text, across chunk borders. `line` is the text since the last newline.
// `redraw` tells that the tool started the line over.
function terminalText(newline, redraw) {
  let mode = 'text', params = '', restart = false
  const screen = { line: '', feed }
  function control(final) {
    if (final === 'C') screen.line += ' '.repeat(Math.min(Number(params) || 1, 80)) // Some tools draw spaces as cursor moves.
    else if (final === 'G' && (params === '' || params === '1')) restart = true
    else if ('ABEFHf'.includes(final)) newline()
  }
  function feed(text) {
    for (const char of text) {
      const code = char.codePointAt(0)
      if (char === '\x1b') mode = mode === 'string' ? 'string-escape' : 'escape'
      else if (mode === 'string' || mode === 'string-escape') {
        if (char === '\x07' || char === '\x9c' || (mode === 'string-escape' && char === '\\')) mode = 'text'
        else mode = 'string'
      } else if (mode === 'escape') {
        if (char === '[') { mode = 'control'; params = '' }
        else if (']PX^_'.includes(char)) mode = 'string'
        else if (code < 0x20 || code > 0x2f) mode = 'text'
      } else if (mode === 'control') {
        if (code >= 0x40 && code <= 0x7e) { mode = 'text'; control(char) }
        else params += char
      } else if (char === '\x9b') { mode = 'control'; params = '' }
      else if ('\x90\x98\x9d\x9e\x9f'.includes(char)) mode = 'string'
      else if (char === '\n') { restart = false; newline() }
      else if (char === '\r') restart = true
      else if (char === '\b') screen.line = screen.line.slice(0, -1)
      else if (char === '\t' || (code >= 0x20 && (code < 0x7f || code > 0x9f))) {
        if (restart) { screen.line = ''; restart = false; redraw() }
        screen.line += char === '\t' ? ' ' : char
        if (screen.line.length >= MAX_LINE) newline()
      }
    }
  }
  return screen
}

// Removes what the owner typed when a tool echoes it itself. A short answer is removed only
// where an echo stands, so that ordinary text keeps its letters.
const LONG = 4
const escaped = text => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
function withoutTyped(text, typed) {
  for (const value of typed) {
    text = value.length >= LONG ? text.replaceAll(value, '') : text.replace(new RegExp(`(^|[>?:]\\s*)${escaped(value)}\\s*$`), '$1')
  }
  return text
}
// Length of a tail that can be the start of an echo still arriving.
function echoTail(text, typed) {
  let length = 0
  for (const value of typed) {
    for (let size = Math.min(value.length, text.length); size > length; size--) if (text.endsWith(value.slice(0, size))) length = size
  }
  return length
}

// A tool can print the credential it just received. Its value never enters the relay (ARCH-16): the owner needs
// the link and the prompts only. A link keeps its query, which is how the tool's own sign-in page is reached.
// The value of a label is a quoted text up to its closing quote (the rest of the line when it is not closed) or
// one word, with or without an auth scheme word before it. A label can stand in quotes of its own.
const QUOTED = n => `(["'])(?:(?!\\${n}).)*\\${n}?`
const LABELLED = new RegExp('(^|[\\s"\'(\\[])((?:[a-z]+[ _-])?(?:token|key|secret|password|passphrase|credential|authorization)s?["\']?)(\\s*[:=]\\s*|\\s+is\\s+)'
  + `(?!["']?https?:\\/\\/)(?:${QUOTED(4)}|(?:(?:bearer|basic|digest|token)\\s+)?(?:${QUOTED(5)}|\\S+))`, 'gi')
const SHAPED = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bgithub_pat_[A-Za-z0-9_]{20,}/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bya29\.[A-Za-z0-9._-]{20,}/g, /\bAIza[A-Za-z0-9_-]{30,}/g, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
]
// A long word of mixed letters and digits outside a link is taken for a credential.
const OPAQUE = /^[A-Za-z0-9_+=.~-]{40,}$/
const opaque = word => OPAQUE.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word)
export function withoutCredentials(text) {
  text = text.replace(LABELLED, '$1$2$3')
  return text.split(/(\s+)/).map(word => {
    if (/^\W*https?:\/\//.test(word)) return word
    for (const shape of SHAPED) word = word.replace(shape, '')
    return opaque(word) ? '' : word
  }).join('')
}

const running = new Set()

// Everything the tool prints and the owner types stays in this closure: no file, journal or log.
export function startSignIn(request, { spawn = nodeSpawn, clock = globalThis, probe = accountSignIn, find = onPath } = {}) {
  const prepared = prepare(request, probe), { key } = prepared
  if (running.has(key)) throw new SkillPackageError('A sign-in for this account is already running.', [{ code: 'sign-in-running' }])
  const { file, args, env } = wrap(prepared, find)

  const lines = [], typed = []
  // A line can arrive in pieces. `before` is what arrived of it so far and `sent` what was relayed of that, so a
  // label and its value are read together even when they arrive apart.
  // `hiding`: a credential stood in that line, so the rest of it is not relayed either.
  let first = 0, state = 'running', exited = false, hiding = false, before = '', sent = '', idle, quiet, kill, resolveDone
  const done = new Promise(resolve => { resolveDone = resolve })

  const add = text => {
    text = text.trimEnd()
    if (!text || text === lines.at(-1)) return
    lines.push(text)
    if (lines.length > SIGN_IN.maxLines) { lines.shift(); first++ }
  }
  const screen = terminalText(() => flush(true), () => { before = sent = '' })
  function flush(complete) {
    const text = withoutTyped(screen.line, typed), tail = echoTail(text, typed)
    screen.line = complete ? '' : text.slice(text.length - tail)
    const whole = (before + (complete && tail < LONG ? text : text.slice(0, text.length - tail))).slice(-MAX_LINE), open = withoutCredentials(whole)
    // What was relayed can turn out to be the start of a credential: nothing more of that line follows it.
    if (!open.startsWith(sent)) hiding = true
    if (!hiding) add(open.slice(sent.length))
    hiding = !complete && (hiding || open !== whole)
    before = complete ? '' : whole
    sent = complete ? '' : open
  }
  const touch = () => { clock.clearTimeout(idle); idle = clock.setTimeout(() => stop('failed'), SIGN_IN.idleMs) }
  const release = () => { if (exited && state !== 'running') { running.delete(key); resolveDone(state) } }
  function finish(next) {
    if (state !== 'running') return
    clock.clearTimeout(idle); clock.clearTimeout(quiet)
    flush(true)
    state = next
    typed.length = 0
    release()
  }
  function stop(next) {
    if (state !== 'running') return
    finish(next)
    if (exited) return
    child.kill('SIGTERM')
    kill = clock.setTimeout(() => child.kill('SIGKILL'), KILL_MS)
  }
  async function ended() {
    if (exited) return
    exited = true
    clock.clearTimeout(kill)
    if (state !== 'running') return release()
    let signedIn = false
    try { signedIn = await prepared.signedIn() } catch {}
    finish(signedIn ? 'signed-in' : 'failed')
  }
  const output = text => {
    if (state !== 'running') return
    touch()
    screen.feed(text)
    clock.clearTimeout(quiet)
    quiet = clock.setTimeout(() => flush(false), QUIET_MS)
  }

  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], env })
  running.add(key)
  touch()
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', output)
  child.stdin.on('error', () => {}) // The tool may exit before it reads.
  child.once('error', ended)
  child.once('close', ended)

  return {
    id: randomUUID(),
    read(after = 0) { return { lines: lines.slice(Math.max(after - first, 0)), next: first + lines.length, state } },
    write(text) {
      if (state !== 'running' || exited) throw new SkillPackageError('This sign-in has ended.')
      const line = String(text).replace(/\r?\n$/, '')
      if (/[\x00-\x1f\x7f-\x9f]/.test(line)) throw new SkillPackageError('Enter one line of text without control characters.')
      touch()
      flush(false)
      const value = line.trim()
      if (value && !typed.includes(value)) { typed.push(value); typed.sort((a, b) => b.length - a.length) }
      child.stdin.write(line + '\r')
    },
    cancel() { stop('cancelled'); return done },
    done,
  }
}
