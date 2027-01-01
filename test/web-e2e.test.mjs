// The composed server: every real service module behind one loopback listener.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { addAccount } from '../src/accounts.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { callLocal, webCLI } from '../src/web-cli.mjs'
import { openConversation } from '../src/conversations.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { CLIENT_DIST, CONTRACT, SERVICES, projectId, serverFile, webStateDir } from '../src/web-contract.mjs'
import { PROTOCOL } from '../src/host-dev.mjs'
import { announce, announceFailure, withdraw } from '../src/publish-preview-sources.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { inspectUsers } from '../src/host-users.mjs'
import { announceAccountSwitch, announceSignedIn } from '../src/loop-control.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { recordLimit, recordUsage, resetLabel } from '../src/provider-limits.mjs'
import { startWork } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { archiveTask, fixture as loopFixture, git } from './helpers/vibe-fixture.mjs'
import { lockKit } from './helpers/kit.mjs'
import { checks, fixture as workFixture, providerStubs } from './helpers/work-fixture.mjs'

const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const INDEX = path.join(CLIENT_DIST, 'index.html')
const SETTINGS = {
  'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '0', 'publish-preview-base': '-',
  orchestrator: 'claude', 'permission-mode': 'bypass',
}

// The project registry and the local calls read this machine's folders, so the test gets its own.
// A fixture process stays until the test process is gone, then ends by itself (ARCH-34): a killed test runs no hook.
// The detached one has another parent, so both read the test's pid from the environment.
const ENDS_WITH_THE_TEST = `const startedBy = Number(process.env.GUSTA_TEST_PID) || process.ppid
setInterval(() => { try { process.kill(startedBy, 0) } catch { process.exit() } }, 1000)`

function machine(t) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-web-')))
  const saved = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME'].map(key => [key, process.env[key]])
  for (const [key] of saved) process.env[key] = path.join(base, key)
  t.after(() => {
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'projects'), app = path.join(root, 'app')
  mkdirSync(path.join(app, '.claude/skills/gusta'), { recursive: true })
  mkdirSync(path.join(app, 'spec'))
  writeFileSync(path.join(app, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(app)
  writeFileSync(path.join(app, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n')
  execFileSync('git', ['init', '-q', app])
  return { base, root }
}

// The state of the project's GUSTA is read after the start, so a list can come before it.
const withoutKit = rooms => rooms.map(({ kit, ...room }) => room)

// A Chat engine without a model. It answers each message, and `run` starts a run that outlives it.
// It keeps the run where the real engine does.
function fakeEngine() {
  const world = { opened: [], received: [], working: false, end: null }
  world.editorChat = async ({ targetRoot, emit, conversation, keepId, lobby }) => {
    const chat = await openConversation(targetRoot, conversation, { keepId })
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
        // Option buttons: an ordinary answer posts no notice (WEB-4). `plain` gets one, which asks nothing.
        send({ type: 'answer', text: `Finished: ${text}`, ...(text !== 'plain' && { choices: ['Go on', 'Enough'] }), error: false, approval: null })
        if (text === 'run') { world.working = true; await chat.runs(chat.id, { tag: 'run01', works: [] }); send({ type: 'run', state: 'working', status: { step: '#1' } }) }
      },
      dispose() { live = false },
    }
  }
  return world
}

// These servers hold project folders that are not Git checkouts, and their tests are not about the removal: its pass is replaced, so it reads no project and no real temporary folder.
const NO_SWEEP = { workspaces: async () => null, removal: async () => null, removeDeadFolders: async () => 0 }
// Nor are they about the interval of Yammy, which reads a project's commits: this project has none (WEB-41).
const NO_INTERVAL = { due: async () => ({ due: false, reason: 'off', dueAt: null }) }

// The projects run under this account, as in a declared development run. `projectAccess` replaces that.
async function serve(t, { root, deps, cookie, env = process.env }) {
  const server = await createWebServer({ env, root, settings: SETTINGS, deps: { log: text => assert.fail(text), sweep: NO_SWEEP, yammyTimer: NO_INTERVAL, accountIdentity: async () => null, accountUsageReport: async () => null, projectAccess: async () => null, ...deps } })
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
  // Every service module this build has is loaded, in SERVICES order, and the talk of Yammy and omakase after them.
  const built = Object.keys(SERVICES).filter(name => existsSync(new URL(`../src/${SERVICES[name]}`, import.meta.url)))
  assert.deepEqual(Object.keys(first.server.context.services), [...built, 'yammy', 'omakase'])
  assert.equal((await first.call('GET', '/api/rooms')).status, 401)
  const cookie = await first.pair()
  const { body: { id } } = await first.call('POST', '/api/projects', { name: 'app' })
  assert.deepEqual(withoutKit((await first.call('GET', '/api/rooms')).body), [{ id, name: 'app', state: 'idle', status: '', yammy: null, omakase: null, lastChat: null, result: null }])

  const stream = `room:${id}`
  const { seen, until } = await first.follow(0)
  assert.equal((await first.call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'hello' })).status, 200)
  await until(frame(stream, 'answer', 'Finished: hello'))
  const { data } = await until(notice('done', 'Finished: hello'))
  assert.deepEqual([data.project, data.links], [{ id, name: 'app' }, { room: `/rooms/${id}` }])
  const inRoom = kind => seen.filter(event => event.stream === stream && event.kind === kind).map(event => event.data)
  assert.deepEqual(inRoom('frame').map(data => data.type), ['ready', 'start', 'progress', 'answer'])
  // The room's stream also carries the record of its conversation, here with the result of the turn. Its answer has option
  // buttons, so it asks the owner (WEB-39).
  const asked = await until(event => event.stream === stream && event.kind === 'conversations' && event.data.id === engine.conversation && event.data.state === 'question' && event.data.result)
  // While it asks, a hand-over would go to a new conversation (WEB-2). The owner's next message ends that.
  assert.equal((await first.call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'plain' })).status, 200)
  await until(event => event.stream === stream && event.kind === 'conversations' && event.data.id === engine.conversation && event.data.state === 'idle' && event.data.result > asked.data.result)

  const file = path.join(base, 'request.md')
  let output = ''
  const handover = text => {
    writeFileSync(file, text)
    // No hand-over to the service user of the machine that runs this: the server is this process.
    return webCLI(['handover', '--project', 'app', '--request-file', file], { output: { write: line => { output += line } }, serviceUser: { platform: 'darwin' } })
  }
  await handover('run')
  assert.equal(output, `Handed over to app: conversation ${engine.conversation}, the one used last, took it. opened: false\n`)
  await until(frame(stream, 'start', 'run'))
  await until(notice('done', 'Finished: run'))
  await until(frame(stream, 'run'))
  // The run holds that conversation, so the hand-over goes to a new one, which is refused in this
  // project without a commit (WEB-41). The working conversation gets nothing.
  await assert.rejects(handover('more'), /This project has no commit yet, and only one conversation can work until the first commit\./)
  assert.deepEqual([engine.received, engine.opened.length], [['hello', 'plain', 'run'], 1])

  const before = (await first.call('GET', '/api/notices')).body
  assert.equal(before.length, 2)
  const last = first.server.context.journal.since(0).at(-1).id
  const { conversation } = engine // The next open replaces it.
  await first.server.close()

  const second = await serve(t, { root, deps, cookie })
  assert.equal((await second.call('GET', '/api/session')).body.paired, true)
  assert.deepEqual((await second.call('GET', '/api/notices')).body, before)
  const resumed = await second.follow(last)
  // The run is shown, and its end is noticed, although nobody has opened the room.
  await resumed.until(frame(stream, 'run'))
  assert.equal(resumed.seen[0].id, last + 1)
  // The turn that ended before the restart is still the room's last result.
  const ended = second.server.context.journal.since(0).filter(frame(stream, 'answer')).at(-1).id
  assert.deepEqual(withoutKit((await second.call('GET', '/api/rooms')).body), [{ id, name: 'app', state: 'locked', status: '#1 · saved 0 · held 0', yammy: null, omakase: null, lastChat: null, result: ended }])
  assert.deepEqual(engine.opened.at(-1), { lobby: undefined, conversation })
  engine.end()
  await resumed.until(notice('done', 'Saved: 1 (Faster start). Held: 0.'))
  assert.deepEqual(engine.received, ['hello', 'plain', 'run'])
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
  // The last chat has the time of the newest past conversation (WEB-10).
  const { at: lastChat, result } = (await second.call('GET', `/api/rooms/${id}/conversations`)).body.conversations[0]
  assert.deepEqual(withoutKit((await second.call('GET', '/api/rooms')).body), [{ id, name: 'app', state: 'locked', status: '#1 · saved 0 · held 0', yammy: null, omakase: null, lastChat, result }])
  working = false
  const { data: { project } } = await resumed.until(notice('done', 'Saved: 0. Held: 0.'))
  assert.deepEqual(project, { id, name: 'app' })
})

test('stopping the server ends the coordinator but not the work it detached', { timeout: 20000, skip: process.platform === 'win32' }, async t => {
  // Registered before the folder's removal and before anything starts, and read here: a failure in between still ends both.
  let pids
  t.after(() => {
    let started = []
    try { started = JSON.parse(readFileSync(pids, 'utf8')) } catch { /* Neither started. */ }
    for (const pid of started) try { process.kill(pid, 'SIGKILL') } catch { /* It is gone. */ }
  })
  const { base, root } = machine(t)
  const bin = path.join(base, 'bin')
  pids = path.join(base, 'pids')
  mkdirSync(bin)
  // The real engine starts this coordinator, which starts work of its own and stays in its turn.
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const { spawn } = require('node:child_process')
const ends = ${JSON.stringify(ENDS_WITH_THE_TEST)}
const work = spawn(process.execPath, ['-e', ends], { detached: true, stdio: 'ignore' })
require('node:fs').writeFileSync(${JSON.stringify(pids)} + '.tmp', JSON.stringify([process.pid, work.pid]))
require('node:fs').renameSync(${JSON.stringify(pids)} + '.tmp', ${JSON.stringify(pids)})
eval(ends)
`, { mode: 0o755 })
  const { server, call, pair } = await serve(t, { root, env: { ...process.env, GUSTA_TEST_PID: String(process.pid), PATH: bin + path.delimiter + process.env.PATH } })
  await pair()
  const { body: { id } } = await call('POST', '/api/projects', { name: 'app' })
  assert.equal((await call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'go' })).body.state, 'working')
  while (!existsSync(pids)) await delay(20)
  const [coordinator, work] = JSON.parse(readFileSync(pids, 'utf8'))
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  await server.close()
  while (alive(coordinator)) await delay(20)
  assert.equal(alive(work), true)
})

// A development run is refused where the server's own users exist (ARCH-18), and this one is a process of its own.
const serverMachine = process.platform === 'linux' && !(await inspectUsers()).absent
test('gusta vps serve, called by its alias, serves the built client and the session', { timeout: 20000, skip: !existsSync(INDEX) ? 'The web client is not built. Run npm run build:web first.' : serverMachine && 'This machine runs the server: it refuses a development run.' }, async t => {
  const { root } = machine(t)
  const free = await Promise.all([0, 1].map(() => new Promise(resolve => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
  })))
  mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta'), { recursive: true })
  writeFileSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta/SETTINGS.md'), `# SETTINGS\n\n- hyper-port: ${free[0]}\n- hyper-preview-port: ${free[1]}\n`)
  const child = spawn(process.execPath, [CLI, 'hyper', 'serve'], { cwd: root, env: { ...process.env, GUSTA_HOST_DEV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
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
  assert.deepEqual(await (await fetch(`${address}/api/session`)).json(), { plane: 'control', paired: false, language: 'en', instance: 'prod', protocol: PROTOCOL, theme: 'walnut' })
  child.kill('SIGTERM')
  assert.equal(await ended, 0, output)
  assert.equal(existsSync(serverFile()), false)
})

// GET with a Host header of its own, which fetch does not send.
const get = (port, target, host) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: target, headers: { host }, agent: false }, async res => resolve({ status: res.statusCode, text: String(Buffer.concat(await res.toArray())) })).on('error', reject)
})
// Two signed-in accounts of one tool, without probing the CLIs of this machine.
const twoAccounts = async () => buildCatalog({
  claude: { installed: true, loggedIn: true, models: [], accounts: [{ label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true }] },
  codex: { installed: false, accounts: [{ label: 'default', loggedIn: false }] },
  agy: { installed: true, loggedIn: null, models: [], accounts: [{ label: 'default', loggedIn: null }] },
})

const FIXTURE = fileURLToPath(new URL('../web/src/api/__fixtures__/server.json', import.meta.url))
// The client's spec reads what the server answered here. Ids, ports and times differ on every run.
function capture(answers, replacements) {
  let text = JSON.stringify(answers, null, 2) + '\n'
  for (const [value, stable] of replacements) text = text.replaceAll(value, stable)
  text = text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '2030-01-01T00:00:00.000Z')
  const before = existsSync(FIXTURE) ? readFileSync(FIXTURE, 'utf8') : ''
  if (text === before) return
  mkdirSync(path.dirname(FIXTURE), { recursive: true })
  writeFileSync(FIXTURE, text)
  assert.equal(before, text, 'The server answers changed. The client fixture is rewritten: check the client against it and run again.')
}

test('previews and an account switch cross the local routes to the client, and the two listeners stay apart', { timeout: 20000 }, async t => {
  const { root } = machine(t)
  const app = path.join(root, 'app')
  const { server, call, pair, follow } = await serve(t, { root, deps: { editorChat: fakeEngine().editorChat, agentCatalog: twoAccounts } })
  await pair()
  const { body: { id } } = await call('POST', '/api/projects', { name: 'app' })
  const { at: usageAt } = await recordUsage(path.join(webStateDir(), 'lobby'), { tool: 'claude', account: 'backup', percent: 41.6 })
  const { until } = await follow(0)
  const screen = http.createServer((req, res) => res.end('the screen'))
  await new Promise(resolve => screen.listen(0, '127.0.0.1', resolve))
  t.after(() => { screen.closeAllConnections(); screen.close() })
  const { port } = screen.address(), previewPort = server.context.services.previews.port, controlPort = server.control.port

  const opened = await announce({ root: app, kind: 'variant', name: 'cart-a', port })
  const previews = (await call('GET', `/api/previews?project=${id}`)).body
  assert.deepEqual(previews, [{ ...opened, landing: 'not-applicable', closesOn: 'settlement', replaceable: false }])
  assert.deepEqual((await call('GET', '/api/previews')).body, previews)
  const { hostname, host } = new URL(opened.url)
  assert.equal(opened.url, `http://cart-a--app.localhost:${previewPort}`)
  assert.deepEqual(await get(previewPort, '/', host), { status: 200, text: 'the screen' })
  // No label resolves on the control port, and no control path is served on the preview port.
  for (const target of ['/', '/api/session']) assert.equal((await get(controlPort, target, `${hostname}:${controlPort}`)).status, 403)
  const { routes, localRoutes, projectRoutes, assets } = CONTRACT
  const others = [`127.0.0.1:${previewPort}`, `localhost:${previewPort}`]
  for (const target of [...Object.values(routes).map(route => route.path.replace(/:\w+/g, id)), ...Object.values(localRoutes)]) {
    for (const name of [host, ...others]) assert.equal((await get(previewPort, target, name)).status, 404, `${name}${target}`)
  }
  // These paths are the previewed app's own under its host name, so the app answers and the control plane does not.
  for (const target of [...Object.values(projectRoutes), ...Object.values(assets)]) {
    assert.deepEqual(await get(previewPort, target, host), { status: 200, text: 'the screen' })
    for (const name of others) assert.equal((await get(previewPort, target, name)).status, 404, `${name}${target}`)
  }
  assert.equal((await get(previewPort, '/', `127.0.0.1:${controlPort}`)).status, 404)

  await announceFailure({ root: app, name: 'cart-b', reason: 'The server exited.' })
  const { data: failure } = await until(notice('preview-failed', 'cart-b: The sketch or showcase did not open: The server exited.'))
  assert.deepEqual([failure.project, failure.links], [{ id, name: 'app' }, { room: `/rooms/${id}` }])

  await announceAccountSwitch({ tool: 'claude' }, { tool: 'claude', account: 'backup' }, { root: app, env: { ...process.env, GUSTA_WEB: '1' } })
  const { data: switched } = await until(notice('account-switch', 'claude: default → backup'))
  assert.deepEqual(switched.project, { id, name: 'app' })
  const accounts = (await call('GET', '/api/accounts')).body
  assert.deepEqual(accounts.filter(({ tool }) => tool === 'claude'), [
    { tool: 'claude', label: 'default', loggedIn: true, identifier: null, sides: null, usage: null, usageReason: 'no-report-yet' },
    { tool: 'claude', label: 'backup', loggedIn: true, identifier: null, sides: null, usage: 41.6, usageAt },
  ])

  await withdraw({ root: app, id: opened.id })
  assert.equal((await get(previewPort, '/', host)).status, 404)
  const events = kind => server.context.journal.since(0, ['system']).filter(event => event.kind === kind).map(event => event.data)
  capture({ project: id, previews, previewEvents: events('previews'), accounts, accountEvents: events('accounts') },
    [[id, '0123456789ab'], [opened.id, 'ba9876543210'], [`:${previewPort}`, ':4601'], [`"port": ${port}`, '"port": 5173']])
})

// Every place a sign-in can be rejected, against one server. The engine, the unit and the worker fail as their
// adapters report it. `signedIn` is what the tool's status command would say.
test('a rejected sign-in is one notice for its account, wherever it is met, until the account signs in again', { timeout: 60000, skip: process.platform === 'win32' }, async t => {
  machine(t)
  const env = { ...process.env, GUSTA_WEB: '1' }
  const loop = await loopFixture(t), work = await workFixture(t)
  const root = path.dirname(loop.temporary)
  assert.equal(path.dirname(work.temporary), root)
  mkdirSync(path.join(loop.root, '.claude/skills/gusta'), { recursive: true })
  writeFileSync(path.join(loop.root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(loop.root)
  writeFileSync(path.join(loop.root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n- orchestrator: claude\n')
  await git(loop.root, 'add', '-A'); await git(loop.root, 'commit', '-q', '-m', 'settings')
  for (const targetRoot of [loop.root, work.root]) await registerProject({ targetRoot, exact: true, mark: false })
  const id = projectId(loop.root)

  let signedIn = true
  const editorChat = async ({ emit }) => ({ dispose() {}, async receive({ text }) {
    emit({ type: 'start', text })
    emit({ type: 'answer', text: 'claude could not finish.', error: true, failure: { kind: 'auth', tool: 'claude', account: 'default' } })
  } })
  const readSetup = async () => ({ policy: { tools: ['claude'], switchAt: null }, tools: [{ tool: 'claude', available: true, usage: null }] })
  const { server, call, pair } = await serve(t, { root, deps: { editorChat, readSetup, agentCatalog: twoAccounts, accountSignIn: async () => signedIn } })
  await pair()
  const { journal, services } = server.context
  const rejections = () => journal.since(0, ['system']).filter(({ kind, data }) => kind === 'accounts' && data.signIn).length
  const signIns = async () => (await services.notices.list()).filter(({ data }) => data.kind === 'sign-in').map(({ data }) => [data.project?.id ?? null, data.summary])
  const room = () => call('POST', `/api/rooms/${id}/frame`, { type: 'send', text: 'hello' })
  const told = [id, 'claude: default — sign in again from the accounts view']

  assert.equal((await room()).status, 200)
  assert.equal((await call('POST', '/api/lobby/frame', { type: 'send', text: 'hello' })).status, 204)
  assert.equal(rejections(), 2)

  const execute = async (_options, job) => {
    if (job.route.account === 'default') return { exitCode: 75, stopped: null, error: 'auth', result: null, failure: { kind: 'auth', tool: 'claude', scope: 'tool', message: 'private detail' } }
    await archiveTask(loop.root, job.brief.taskId)
    await git(loop.root, 'add', '-A'); await git(loop.root, 'commit', '-q', '-m', 'done')
    return { exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'completed', pushed: false, next: 'implementation' } }
  }
  const looped = await vibeLoop({ targetRoot: loop.root, tag: 'sign', maxUnits: 1, env }, {
    execute, catalog: twoAccounts, preflight: async () => ({ ok: true, checks: [] }), checkpoint: async () => ({}),
  })
  assert.equal(looped.ok, true, looped.error)
  assert.equal(rejections(), 3)
  // The loop went on with the tool's other account.
  assert.deepEqual((await services.notices.list()).filter(({ data }) => data.kind === 'account-switch').map(({ data }) => [data.project.id, data.summary]), [[id, 'claude: default → backup']])
  assert.deepEqual((await call('GET', '/api/accounts')).body.filter(({ tool }) => tool === 'claude').map(({ label }) => label), ['default', 'backup'])

  const group = await startWork({ ...work, name: 'sign', workers: 1 })
  const adapter = path.join(work.temporary, 'adapter.json')
  const line = JSON.stringify({ failure: { kind: 'auth', tool: 'claude', message: 'private detail' } })
  writeFileSync(adapter, JSON.stringify({ command: process.execPath, args: ['-e', `process.stdin.resume().on('end', () => { console.log(${JSON.stringify(line)}); process.exitCode = 75 })`], maxDispatches: 1 }))
  await runWork({ ...work, work: group.id, adapter, verify: checks, env })
  assert.equal(rejections(), 4)
  // The status command called the account signed in all along, so nothing shows a new sign-in.
  assert.deepEqual(await signIns(), [told])

  signedIn = false
  await room()
  assert.deepEqual(await signIns(), [told])
  signedIn = true
  await room()
  assert.deepEqual(await signIns(), [told, told])
  // Usage that a session reported since then shows it too.
  await delay(5)
  await recordUsage(path.join(webStateDir(), 'lobby'), { tool: 'claude', percent: 10 })
  await delay(5)
  await room()
  assert.deepEqual(await signIns(), [told, told, told])
  assert.doesNotMatch(JSON.stringify(journal.since(0)), /private detail/)
})

// Codex reports no usage, and its status calls a rejected sign-in valid. Only a session that works shows a new one.
test('a session that works after a rejection ends its notice, so the next rejection is told', { timeout: 60000, skip: process.platform === 'win32' }, async t => {
  machine(t)
  const loop = await loopFixture(t), work = await workFixture(t)
  const env = { ...await providerStubs(work, "fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({outcome:'blocked',summary:'stop here'}));"), GUSTA_WEB: '1' }
  mkdirSync(path.join(loop.root, '.agents/skills/gusta'), { recursive: true })
  writeFileSync(path.join(loop.root, '.agents/skills/gusta/SKILL.md'), '')
  lockKit(loop.root)
  writeFileSync(path.join(loop.root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: codex\n- orchestrator: codex\n')
  await git(loop.root, 'add', '-A'); await git(loop.root, 'commit', '-q', '-m', 'settings')
  for (const targetRoot of [loop.root, work.root]) await registerProject({ targetRoot, exact: true, mark: false })
  const id = projectId(loop.root)

  let works = false
  const editorChat = async ({ emit, selectRoute }) => ({ dispose() {}, async receive({ text }) {
    const isLocal = text === '/help'
    emit({ type: 'start', text, speaker: isLocal ? null : 'codex' })
    if (!isLocal) await selectRoute?.()
    emit(works || isLocal ? { type: 'answer', text: 'Done.', error: false }
      : { type: 'answer', text: 'codex could not finish.', error: true, failure: { kind: 'auth', tool: 'codex', account: 'default' } })
  } })
  const codex = async () => buildCatalog({ codex: { installed: true, loggedIn: true, models: [], accounts: [{ label: 'default', loggedIn: true }] } }, ['codex'])
  const readSetup = async () => ({ policy: { tools: ['codex'], switchAt: null }, tools: [{ tool: 'codex', available: true, usage: null }] })
  const { server, call, pair } = await serve(t, { root: path.dirname(loop.temporary), deps: { editorChat, readSetup, agentCatalog: codex, accountSignIn: async () => true } })
  await pair()
  const { services, journal } = server.context
  const signIns = async () => (await services.notices.list()).filter(({ data }) => data.kind === 'sign-in').length
  const say = async (target, text = 'hello') => {
    const seen = journal.since(0).at(-1)?.id ?? 0, stream = target === '/api/lobby/frame' ? 'lobby' : `room:${id}`
    assert.ok((await call('POST', target, { type: 'send', text })).status < 300)
    while (!journal.since(seen, [stream]).some(({ kind, data }) => kind === 'frame' && data.type === 'answer')) await delay(5)
  }
  const room = `/api/rooms/${id}/frame`, lobby = '/api/lobby/frame'
  const reject = async () => { works = false; await say(room); return signIns() }

  // A notice that could not be posted does not count as told.
  const { list } = services.previews
  services.previews.list = async () => { throw new Error('The registry was not saved.') }
  assert.equal(await reject(), 0)
  services.previews.list = list
  assert.equal(await reject(), 1)
  assert.equal(await reject(), 1)

  // Neither a local command nor a session that began before the rejection ran on a new sign-in.
  for (const target of [room, lobby]) await say(target, '/help')
  await announceSignedIn({ tool: 'codex', startedAt: 0 }, { root: loop.root, env })
  assert.equal(await reject(), 1)

  const sessions = {
    room: async () => { works = true; await say(room) },
    lobby: async () => { works = true; await say(lobby) },
    async loop() {
      const execute = async (_options, job) => {
        await archiveTask(loop.root, job.brief.taskId)
        await git(loop.root, 'add', '-A'); await git(loop.root, 'commit', '-q', '-m', 'done')
        return { exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'completed', pushed: false, next: 'implementation' } }
      }
      const result = await vibeLoop({ targetRoot: loop.root, tag: 'back', maxUnits: 1, env }, { execute, catalog: codex, preflight: async () => ({ ok: true, checks: [] }), checkpoint: async () => ({}) })
      assert.equal(result.ok, true, result.error)
    },
    async 'work group'() {
      const group = await startWork({ ...work, name: 'back', workers: 1 })
      const result = await runWork({ ...work, work: group.id, provider: 'codex', reviewerProvider: 'codex', verify: checks, env })
      assert.ok(result.failures.length && result.failures.every(({ error }) => error === 'stop here'), JSON.stringify(result.failures))
    },
  }
  let told = 1
  for (const [name, session] of Object.entries(sessions)) {
    await session()
    assert.equal(await reject(), ++told, name)
    assert.equal(await reject(), told, name)
  }

  // After the room's own engine moved to another account, its turns say nothing about the rejected one.
  await addAccount('codex', 'backup')
  await announceAccountSwitch({ tool: 'codex' }, { tool: 'codex', account: 'backup' }, { root: loop.root, env })
  works = true
  await say(room)
  assert.equal(await reject(), told)
})

test('the lobby at the limit of every allowed account names the limit and its reset, not a sign-in', { timeout: 20000 }, async t => {
  const { root } = machine(t)
  await addAccount('claude', 'backup')
  mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta'), { recursive: true })
  writeFileSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta/SETTINGS.md'), '# SETTINGS\n\n- agents: claude\n')
  const engine = fakeEngine()
  const { call, pair } = await serve(t, { root, deps: { editorChat: engine.editorChat, agentCatalog: twoAccounts } })
  await pair()
  const at = hours => new Date(Date.now() + hours * 3600000).toISOString()
  const [first, second] = [at(1), at(2)], limits = path.join(webStateDir(), 'lobby')
  await recordLimit(limits, { kind: 'usage-limit', tool: 'claude', account: 'backup', resetAt: first })
  await recordLimit(limits, { kind: 'usage-limit', tool: 'claude', account: 'default', resetAt: second })
  const { status, body } = await call('POST', '/api/lobby/frame', { type: 'send', text: 'hello' })
  assert.equal(status, 409)
  assert.deepEqual(body, { resetAt: first, error: `Every allowed account is at its usage limit until claude/backup ${resetLabel(first)}·claude ${resetLabel(second)}.` })
  assert.equal(engine.opened.length, 0)
})
