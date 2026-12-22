// The composed hyper orchestrator: every real service module behind one loopback server.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { callLocal, hyperCLI } from '../src/hyper-cli.mjs'
import { openConversation } from '../src/conversations.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { CLIENT_DIST, serverFile } from '../src/hyper-contract.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'

const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const INDEX = path.join(CLIENT_DIST, 'index.html')
const SETTINGS = {
  'hyper-bind': '127.0.0.1', 'hyper-port': '0', 'hyper-hosts': '-', 'hyper-preview-port': '0', 'hyper-preview-base': '-',
  'hyper-preview-limit': '6', orchestrator: 'claude', 'permission-mode': 'bypass',
}

// The project registry and the local calls read this machine's folders, so the test gets its own.
function machine(t) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-hyper-')))
  const saved = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME'].map(key => [key, process.env[key]])
  for (const [key] of saved) process.env[key] = path.join(base, key)
  t.after(() => {
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'projects'), app = path.join(root, 'app')
  mkdirSync(path.join(app, '.claude/skills/gusta'), { recursive: true })
  mkdirSync(path.join(app, 'spec'))
  writeFileSync(path.join(app, '.claude/skills/gusta/SKILL.md'), '')
  writeFileSync(path.join(app, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n')
  execFileSync('git', ['init', '-q', app])
  return { base, root }
}

// A Chat engine without a model. It answers each message, and `run` starts a run that outlives it.
// It keeps the run where the real engine does.
function fakeEngine() {
  const world = { opened: [], received: [], working: false, end: null }
  world.editorChat = async ({ targetRoot, emit, conversation, lobby }) => {
    const chat = await openConversation(targetRoot, conversation)
    let live = true
    const send = frame => { if (live) emit(frame) }
    world.opened.push({ lobby, conversation })
    world.end = () => { world.working = false; send({ type: 'run', state: 'ended', summary: { choice: 'yammy:one', saved: [{ title: 'Faster start' }], held: [] } }) }
    send({ type: 'ready', conversation: world.conversation = chat.id })
    if (world.working) send({ type: 'run', state: 'working', status: { step: '#1' } })
    return {
      async receive({ type, text }) {
        if (type !== 'send') return
        world.received.push(text)
        send({ type: 'start', text })
        if (text === 'wait') return
        send({ type: 'progress', text: 'reading' })
        send({ type: 'answer', text: `Finished: ${text}`, error: false, approval: null })
        if (text === 'run') { world.working = true; await chat.runs(chat.id, { tag: 'run01', works: [] }); send({ type: 'run', state: 'working', status: { step: '#1' } }) }
      },
      dispose() { live = false },
    }
  }
  return world
}

async function serve(t, { root, deps, cookie, env = process.env }) {
  const server = await createHyperServer({ env, root, settings: SETTINGS, deps: { log: text => assert.fail(text), ...deps } })
  t.after(() => server.close())
  const address = `http://127.0.0.1:${server.control.port}`
  const call = async (method, target, body) => {
    const response = await fetch(address + target, {
      method, headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, cookie: response.headers.getSetCookie()[0], body: text ? JSON.parse(text) : undefined }
  }
  const pair = async () => {
    const { code } = await callLocal('/local/pair-code', {})
    cookie = (await call('POST', '/api/pair', { code })).cookie.split(';')[0]
    return cookie
  }
  // Collects the stream. `until` resolves to the first event, seen or still to come, that passes the check.
  const follow = async after => {
    const response = await fetch(`${address}/api/events`, { headers: { cookie, 'last-event-id': String(after) } })
    assert.equal(response.status, 200)
    const seen = [], waiting = new Set()
    const read = async () => {
      let text = ''
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const parts = (text + chunk).split('\n\n')
        text = parts.pop()
        for (const data of parts.map(part => /^data: (.*)$/m.exec(part)?.[1]).filter(Boolean)) seen.push(JSON.parse(data))
        for (const look of waiting) look()
      }
    }
    read().catch(() => {}) // The server ends the stream when it stops.
    const until = check => new Promise(resolve => {
      const look = () => {
        const found = seen.find(check)
        if (found) { waiting.delete(look); resolve(found) }
      }
      waiting.add(look)
      look()
    })
    return { seen, until }
  }
  return { server, call, pair, follow }
}

const frame = (stream, type, text) => event => event.stream === stream && event.kind === 'frame' && event.data.type === type && (text === undefined || event.data.text === text)
const notice = (kind, summary) => event => event.stream === 'lobby' && event.kind === 'notice' && event.data.kind === kind && event.data.summary === summary

test('a paired device works in a room, a hand-over reaches it, and a restart brings everything back', { timeout: 20000 }, async t => {
  const { base, root } = machine(t)
  const engine = fakeEngine()
  const deps = { editorChat: engine.editorChat }
  const first = await serve(t, { root, deps })
  assert.deepEqual(Object.keys(first.server.context.services), ['projects', 'rooms', 'notices', 'lobby', 'previews', 'accounts'])
  assert.equal((await first.call('GET', '/api/rooms')).status, 401)
  const cookie = await first.pair()
  const { body: { id } } = await first.call('POST', '/api/projects', { name: 'app' })
  assert.deepEqual((await first.call('GET', '/api/rooms')).body, [{ id, name: 'app', state: 'idle', status: '' }])

  const stream = `room:${id}`
  const { seen, until } = await first.follow(0)
  assert.equal((await first.call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'hello' })).status, 200)
  await until(frame(stream, 'answer', 'Finished: hello'))
  const { data } = await until(notice('done', 'Finished: hello'))
  assert.deepEqual([data.project, data.links], [{ id, name: 'app' }, { room: `/rooms/${id}` }])
  assert.deepEqual(seen.filter(event => event.stream === stream).map(event => event.data.type), ['ready', 'start', 'progress', 'answer'])

  const file = path.join(base, 'request.md')
  let output = ''
  const handover = text => {
    writeFileSync(file, text)
    return hyperCLI(['handover', '--project', 'app', '--request-file', file], { output: { write: line => { output += line } } })
  }
  await handover('run')
  assert.equal(output, 'Handed over to app.\n')
  await until(frame(stream, 'start', 'run'))
  await until(notice('done', 'Finished: run'))
  await until(frame(stream, 'run'))
  await assert.rejects(handover('more'), /app is locked: #1/)
  assert.deepEqual([engine.received, engine.opened.length], [['hello', 'run'], 1])

  const before = (await first.call('GET', '/api/notices')).body
  assert.equal(before.length, 2)
  const last = first.server.context.journal.since(0).at(-1).id
  await first.server.close()

  const second = await serve(t, { root, deps, cookie })
  assert.equal((await second.call('GET', '/api/session')).body.paired, true)
  assert.deepEqual((await second.call('GET', '/api/notices')).body, before)
  const resumed = await second.follow(last)
  // The run is shown, and its end is noticed, although nobody has opened the room.
  await resumed.until(frame(stream, 'run'))
  assert.equal(resumed.seen[0].id, last + 1)
  assert.deepEqual((await second.call('GET', '/api/rooms')).body, [{ id, name: 'app', state: 'locked', status: '#1 · saved 0 · held 0' }])
  assert.deepEqual(engine.opened.at(-1), { lobby: undefined, conversation: engine.conversation })
  engine.end()
  await resumed.until(notice('done', 'Saved: 1 (Faster start). Held: 0.'))
  assert.deepEqual(engine.received, ['hello', 'run'])
})

test('a run whose turn the stop cut short is locked again after the start, and its end is noticed', { timeout: 20000, skip: process.platform === 'win32' }, async t => {
  const { base, root } = machine(t)
  const bin = path.join(base, 'bin')
  mkdirSync(bin)
  // The coordinator reports its Yammy run as the CLI does and stays in its turn.
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
require('node:fs').writeFileSync(process.env.GUSTA_CHAT_PROGRESS + '/yammy.json', JSON.stringify({ tag: 'run01' }))
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  let working = true
  // The real engine. Only the records of the run are replaced.
  const deps = { editorChat: options => editorChat({ ...options, deps: {
    pollMs: 20, runState: async () => ({ working, saved: 0, held: 0, step: '#1' }), runSummary: async () => ({ choice: 'yammy:run01', saved: [], held: [] }),
  } }) }
  const first = await serve(t, { root, env, deps })
  const cookie = await first.pair()
  const { body: { id } } = await first.call('POST', '/api/projects', { name: 'app' })
  const stream = `room:${id}`
  const { seen, until } = await first.follow(0)
  await first.call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'improve it' })
  const { data: { conversation } } = await until(frame(stream, 'ready'))
  const stored = async () => (await openConversation(path.join(root, 'app'), conversation)).runs(conversation)
  while (!await stored()) await delay(20)
  assert.ok(!seen.some(event => event.stream === stream && ['run', 'answer'].includes(event.data.type)))
  const last = first.server.context.journal.since(0).at(-1).id
  await first.server.close()

  const second = await serve(t, { root, env, deps, cookie })
  const resumed = await second.follow(last)
  await resumed.until(frame(stream, 'run'))
  assert.deepEqual((await second.call('GET', '/api/rooms')).body, [{ id, name: 'app', state: 'locked', status: '#1 · saved 0 · held 0' }])
  working = false
  const { data: { project } } = await resumed.until(notice('done', 'Saved: 0. Held: 0.'))
  assert.deepEqual(project, { id, name: 'app' })
})

test('stopping the server ends the coordinator but not the work it detached', { timeout: 20000, skip: process.platform === 'win32' }, async t => {
  const { base, root } = machine(t)
  const bin = path.join(base, 'bin'), pids = path.join(base, 'pids')
  mkdirSync(bin)
  // The real engine starts this coordinator, which starts work of its own and stays in its turn.
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const { spawn } = require('node:child_process')
const work = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
require('node:fs').writeFileSync(${JSON.stringify(pids)} + '.tmp', JSON.stringify([process.pid, work.pid]))
require('node:fs').renameSync(${JSON.stringify(pids)} + '.tmp', ${JSON.stringify(pids)})
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  const { server, call, pair } = await serve(t, { root, env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } })
  await pair()
  const { body: { id } } = await call('POST', '/api/projects', { name: 'app' })
  assert.equal((await call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'go' })).body.state, 'working')
  while (!existsSync(pids)) await delay(20)
  const [coordinator, work] = JSON.parse(readFileSync(pids, 'utf8'))
  t.after(() => { try { process.kill(work, 'SIGKILL') } catch { /* It is gone. */ } })
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  await server.close()
  while (alive(coordinator)) await delay(20)
  assert.equal(alive(work), true)
})

test('gusta hyper serve serves the built client and the session', { timeout: 20000, skip: !existsSync(INDEX) && 'The web client is not built. Run npm run build:hyper first.' }, async t => {
  const { root } = machine(t)
  const free = await Promise.all([0, 1].map(() => new Promise(resolve => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
  })))
  mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta'), { recursive: true })
  writeFileSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta/SETTINGS.md'), `# SETTINGS\n\n- hyper-port: ${free[0]}\n- hyper-preview-port: ${free[1]}\n`)
  const child = spawn(process.execPath, [CLI, 'hyper', 'serve'], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
  const ended = new Promise(resolve => child.once('exit', resolve))
  t.after(async () => { child.kill('SIGKILL'); await ended })
  let output = ''
  const address = await new Promise((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', chunk => {
        output += chunk
        const found = /http:\/\/127\.0\.0\.1:\d+/.exec(output)
        if (found) resolve(found[0])
      })
    }
    ended.then(code => reject(new Error(`serve ended with ${code}: ${output}`)))
  })
  assert.equal(address, `http://127.0.0.1:${free[0]}`)
  const page = await fetch(address)
  assert.deepEqual([page.status, await page.text()], [200, readFileSync(INDEX, 'utf8')])
  assert.deepEqual(await (await fetch(`${address}/api/session`)).json(), { paired: false, language: 'en' })
  child.kill('SIGTERM')
  assert.equal(await ended, 0, output)
  assert.equal(existsSync(serverFile()), false)
})
