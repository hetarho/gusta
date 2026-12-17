import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { EventEmitter } from 'node:events'
import channel from '../vscode/chat/channel.cjs'
import host from '../vscode/chat/host.cjs'
import * as protocol from '../src/chat-frames.mjs'
import { fixture, cli } from './helpers/work-fixture.mjs'

const manifest = JSON.parse(readFileSync(new URL('../vscode/package.json', import.meta.url)))
const remote = {
  name: 'Remote',
  uri: { scheme: 'vscode-remote', path: '/work/space with $character', get fsPath() { throw new Error('no remote fsPath') } },
}
const provider = 'codex'
const decode = frame => {
  let result
  protocol.chatDecoder(value => { result = value })(frame + '\n')
  return result
}
const local = { name: 'Local', uri: { scheme: 'file', fsPath: '/work' } }

test('right-hand Chat has a dedicated view and a strict webview policy', () => {
  const [{ id }] = manifest.contributes.viewsContainers.secondarySidebar
  assert.equal(manifest.contributes.views[id][0].type, 'webview')
  assert.equal(manifest.contributes.views[id][0].id, 'gusta.chat')
  const webview = { cspSource: 'test://assets', asWebviewUri: file => 'test://assets' + file }
  const page = host.chatPage(webview, { Uri: { file: value => value } })
  assert.equal(webview.options.enableScripts, true)
  assert.equal(webview.options.localResourceRoots.length, 1)
  assert.match(webview.options.localResourceRoots[0], /chat[/\\]view$/)
  assert.match(page, /default-src 'none'/)
  const mark = readFileSync(new URL('../vscode/gusta.svg', import.meta.url), 'utf8')
  assert.ok(page.includes(mark))
  const nonce = page.match(/script-src 'nonce-([a-f0-9]+)'/)[1]
  assert.ok(page.includes('script nonce="' + nonce + '"'))
  assert.doesNotMatch(page, /unsafe-inline|unsafe-eval|\{\{|https?:\/\/(?!www\.w3\.org)/)
  const script = readFileSync(new URL('../vscode/chat/view/main.js', import.meta.url), 'utf8')
  assert.doesNotMatch(script, /innerHTML|outerHTML|eval\(|document\.write/)
  assert.doesNotMatch(readFileSync(new URL('../vscode/chat/view/picker.js', import.meta.url), 'utf8'), /innerHTML|outerHTML|eval\(|document\.write/)
  assert.match(page, /picker\.js/)
})

function transport() {
  const calls = [], events = [], sent = [], stream = new PassThrough()
  const hub = new EventEmitter()
  const listen = kind => callback => {
    hub.on(kind, callback)
    return { dispose: () => hub.off(kind, callback) }
  }
  const terminal = {
    sendText(text, newline) { assert.equal(newline, true); sent.push(text) },
    dispose() { calls.push('dispose'); stream.end() },
  }
  const window = {
    createTerminal(options) { calls.push(options); return terminal },
    onDidCloseTerminal: listen('close'), onDidChangeTerminalShellIntegration: listen('shell'),
    onDidStartTerminalShellExecution: listen('start'),
  }
  const shellIntegration = { executeCommand: text => calls.push(text) }
  const connect = (options = {}) => channel.connectChat({ vscode: { window }, folder: remote, protocol, provider,
    receive: event => events.push(event), ...options })
  const emit = msg => stream.write(protocol.chatFrame(msg) + '\r\n')
  function launch() {
    hub.emit('shell', { terminal: {}, shellIntegration })
    hub.emit('shell', { terminal, shellIntegration })
    hub.emit('shell', { terminal, shellIntegration })
    hub.emit('start', { terminal, execution: { read: () => stream } })
  }
  return { connect, launch, calls, events, sent, stream, hub, terminal, emit }
}

test('a dedicated remote shell exchanges only framed data after the CLI handshake', async () => {
  const t = transport()
  const connection = t.connect()
  assert.equal(connection.send({ type: 'send', text: 'too early' }), false)
  assert.equal(t.calls[0].cwd, remote.uri)
  assert.equal(t.calls[0].hideFromUser, true)
  assert.equal(t.calls[0].isTransient, true)
  t.launch()
  assert.deepEqual(t.calls.slice(1), ['gusta chat --stdio'])
  t.stream.write('shell start\r\n\x1b]633;C\x07')
  t.emit({ type: 'hello', version: 1 })
  await tick()
  assert.deepEqual(decode(t.sent[0]), { type: 'open', cwd: remote.uri.path, provider })
  t.emit({ type: 'ready', provider })
  await tick()
  assert.deepEqual(t.events, [{ type: 'ready', provider }])
  const message = { type: 'send', text: '$(touch sentinel)\n\x03\x1b\r\n안녕' }
  assert.ok(connection.send(message))
  assert.match(t.sent[1], /^GUSTA1_[\w-]+$/)
  assert.deepEqual(decode(t.sent[1]), message)
  t.stream.end()
  await tick()
  assert.equal(t.events.at(-1).type, 'fatal')
  assert.equal(connection.send(message), false)
  assert.equal(t.hub.eventNames().length, 0)
  assert.deepEqual(t.calls.slice(1), ['gusta chat --stdio', 'dispose'])
  connection.dispose()
})

test('an explicit coordinator model reaches the remote host and must be acknowledged', async () => {
  const t = transport()
  t.connect({ model: 'test-model' })
  t.launch()
  t.emit({ type: 'hello', version: 1 })
  await tick()
  assert.equal(decode(t.sent[0]).model, 'test-model')
  t.emit({ type: 'ready', provider })
  await tick()
  assert.equal(t.events.at(-1).type, 'fatal')
  assert.match(t.events.at(-1).text, /모델/)
})

test('the selected access mode is bound to the opening frame and must match the CLI response', async () => {
  for (const access of ['plan', 'bypass', undefined]) {
    const t = transport()
    const c = t.connect({ provider: 'claude', access: 'bypass' })
    t.launch()
    t.emit({ type: 'hello', version: 1 })
    await tick()
    assert.equal(decode(t.sent[0]).access, 'bypass')
    t.emit({ type: 'ready', provider: 'claude', access })
    await tick()
    assert.equal(t.events.at(-1).type, access === 'bypass' ? 'ready' : 'fatal')
    c.dispose()
  }
})

test('remote startup, incompatible CLI and malformed output fail closed without replaying a request', async () => {
  for (const step of ['close', 'outdated', 'broken']) {
    const t = transport()
    const connection = t.connect()
    t.launch()
    if (step === 'close') t.hub.emit('close', t.terminal)
    if (step === 'outdated') t.emit({ type: 'hello', version: 2 })
    if (step === 'broken') t.stream.write('GUSTA1_whatever!\n')
    await tick()
    assert.equal(connection.send({ type: 'send', text: 'never' }), false)
    assert.equal(t.events.length, 1)
    assert.equal(t.events[0].type, 'fatal')
    assert.equal(t.sent.length, 0)
    connection.dispose()
  }
})

test('the local channel uses the bundled CLI in the selected folder without a shell', { timeout: 15000 }, async t => {
  const { root, temporary } = await fixture(t)
  const answer = {}
  answer.promise = new Promise((resolve, reject) => { answer.resolve = resolve; answer.reject = reject })
  const connection = channel.connectChat({
    folder: { uri: { scheme: 'file', fsPath: root } }, cli, protocol, provider,
    async receive(event) {
      if (event.type === 'ready') connection.send({ type: 'send', text: '/board' })
      if (event.type === 'answer') answer.resolve(event.text)
      if (event.type === 'fatal') answer.reject(new Error(event.text))
    },
    spawnChild(command, args, options) {
      assert.equal(command, 'node')
      assert.deepEqual(args, [cli, 'chat', '--stdio'])
      assert.equal(options.shell, false)
      assert.equal(options.cwd, root)
      const env = { PATH: process.env.PATH, HOME: temporary, XDG_CONFIG_HOME: temporary }
      return spawn(command, args, { ...options, env })
    },
  })
  t.after(() => connection.dispose())
  assert.match(await answer.promise, /T001/)
})

function controller(folders = [local]) {
  const state = [], handlers = [], sent = [], closed = [], actions = [], notices = []
  const workspace = { workspaceFolders: folders, isTrusted: true }
  const window = { showWorkspaceFolderPick: async () => workspace.workspaceFolders.at(-1) }
  const vscode = { workspace, window, commands: { executeCommand: name => actions.push(name) } }
  const chat = host.chatController({ vscode, protocol, post: event => state.push(structuredClone(event)), refresh() {},
    onQuestions(questions) { notices.push(questions) },
    connect({ folder, provider, receive }) {
      handlers.push(receive)
      receive({ type: 'ready', provider: provider || 'claude', name: folder.name })
      return { send(message) { sent.push([folder.name, message]) }, dispose() { closed.push(folder.name) } }
    },
  })
  const current = () => state.at(-1)
  const send = (type, extra) => chat.receive({ type, generation: current().generation, ...extra })
  return { chat, handlers, sent, closed, actions, current, send, workspace, notices }
}

test('decision indicators survive hidden views, hide question text and reset with the connection', async () => {
  const c = controller()
  await c.send('ready')
  c.handlers[0]({ type: 'questions', questions: { count: 2, work: 'pair', question: 'private' } })
  assert.deepEqual(c.notices.at(-1), { count: 2, work: 'pair' })
  await c.send('ready')
  assert.deepEqual(c.current().questions, { count: 2, work: 'pair' })
  c.chat.showQuestions()
  assert.equal(c.current().type, 'showQuestions')
  assert.equal(c.current().work, 'pair')
  assert.equal(c.sent.length, 0)
  await c.send('new')
  assert.equal(c.notices.at(-1), null)
  c.handlers[0]({ type: 'questions', questions: { count: 2, work: 'old' } })
  assert.equal(c.notices.at(-1), null)
  c.handlers[1]({ type: 'questions', questions: { count: 1, work: '../outside' } })
  assert.equal(c.notices.at(-1), null)
  c.handlers[1]({ type: 'questions', questions: { count: 1, work: 'next' } })
  c.handlers[1]({ type: 'fatal', text: 'offline' })
  assert.equal(c.notices.at(-1), null)
  c.chat.dispose()
})

test('a webview cannot launch in restricted mode, change its root, execute commands or transfer pending approval', async () => {
  const c = controller([local, remote])
  c.workspace.isTrusted = false
  for (const type of ['ready', 'folder', 'new', 'submit', 'decision']) await c.send(type, { text: 'hello' })
  assert.equal(c.handlers.length, 0)
  await c.send('trust')
  assert.deepEqual(c.actions, ['workbench.trust.manage'])
  c.workspace.isTrusted = true
  await c.send('ready')
  assert.equal(c.current().folder, null)
  await c.send('folder')
  assert.equal(c.current().folder, remote.name)
  assert.ok(c.current().remote)
  await c.send('executeCommand', { command: 'workbench.action.closeWindow' })
  await c.send('provider', { provider: 'shell' })
  await c.send('submit', { text: 'hello', cwd: '/etc', command: 'rm', env: { x: 'y' } })
  assert.deepEqual(c.sent, [[remote.name, { type: 'send', text: 'hello' }]])
  assert.equal(c.handlers.length, 1)
  c.handlers[0]({ type: 'start', text: 'hello', speaker: 'claude' })
  await c.send('submit', { text: 'another' })
  assert.equal(c.sent.length, 1)
  c.handlers[0]({ type: 'answer', text: 'idea', approval: { id: 'first', preview: 'plan' } })
  await c.send('decision', { id: 'stale', approve: true })
  assert.equal(c.sent.length, 1)
  const generation = c.current().generation
  await c.send('ready')
  assert.equal(c.handlers.length, 1)
  assert.equal(c.current().messages.length, 2)
  await c.send('new')
  assert.deepEqual(c.closed, [remote.name])
  assert.equal(c.current().approval, null)
  assert.deepEqual(c.current().messages, [])
  c.handlers[0]({ type: 'answer', text: 'late result' })
  await c.send('decision', { id: 'first', approve: true, generation })
  assert.equal(c.sent.length, 1)
  assert.deepEqual(c.current().messages, [])
  c.workspace.workspaceFolders = []
  c.chat.resetFolders()
  assert.equal(c.current().folder, null)
  await c.send('folder')
  assert.deepEqual(c.actions, ['workbench.trust.manage', 'workbench.action.files.openFolder'])
  c.chat.dispose()
})

test('the board can poll in a running conversation without sending chat text, a shell command or an arbitrary path', async () => {
  const c = controller()
  await c.send('ready')
  c.handlers[0]({ type: 'start', text: 'question', speaker: 'claude' })
  await c.send('monitor', { work: '../outside', request: 1 })
  await c.send('monitor', { work: 'demo', request: 2, command: 'echo', targetRoot: '/', fingerprint: 'bad' })
  assert.deepEqual(c.sent, [[local.name, { type: 'monitor', work: 'demo', request: 2 }]])
  c.handlers[0]({ type: 'monitor', request: 2, result: { tasks: [] } })
  assert.equal(c.current().type, 'monitor')
  await c.send('ready')
  assert.equal(c.current().active, true)
  assert.equal(c.current().messages.length, 1)
  c.handlers[0]({ type: 'answer', text: 'ok' })
  await c.send('submit', { text: '/reply demo T001 answer', expectedDecision: 'bad' })
  assert.equal(c.sent.length, 1)
  const fingerprint = 'a'.repeat(64)
  await c.send('monitor', { work: 'demo', request: 3, fingerprint })
  assert.equal(c.sent.at(-1)[1].fingerprint, fingerprint)
  c.handlers[0]({ type: 'monitor', request: 3, fingerprint, unchanged: true })
  assert.equal(c.current().unchanged, true)
  assert.equal(c.current().fingerprint, fingerprint)
  c.workspace.isTrusted = false
  await c.send('monitor', { work: 'demo', request: 4 })
  assert.equal(c.sent.length, 2)
  c.chat.dispose()
})

test('the work picker closes over transitive dependencies and lanes and flags unavailable tasks', async () => {
  const source = readFileSync(new URL('../vscode/chat/view/board.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /innerHTML|outerHTML|eval\(|document\.write/)
  const { runInNewContext } = await import('node:vm')
  const select = runInNewContext(source + '\nselection')
  const tasks = ['T001', 'T002', 'T003', 'T004'].map(id => ({ id, st: 'todo', waitingOn: [] }))
  tasks[1].lane = tasks[2].lane = 'sequence'
  tasks[1].waitingOn = ['T001']
  tasks[3].waitingOn = ['T003']
  const picked = select(tasks, new Set(['T004']))
  assert.deepEqual([...picked.ids].sort(), tasks.map(t => t.id))
  assert.equal(picked.blocked.length, 0)
  tasks[0].assignment = { group: 'other' }
  assert.deepEqual([...select(tasks, ['T003']).blocked], ['T001'])
  assert.deepEqual([...select(tasks, ['T099']).blocked], ['T099'])
})

test('new model sources require CLI support and a valid ID, and only Pi accepts a permission mode', async () => {
  const c = controller()
  await c.send('ready')
  const ready = { type: 'ready', provider: 'claude', modelSelection: true, defaultAccess: 'acceptEdits' }
  c.handlers[0]({ ...ready, googleModels: true })
  const selection = { provider: 'pi', model: 'vendor/model', access: 'bypass' }
  await c.send('provider', selection)
  await c.send('models', { provider: 'ollama' })
  assert.equal(c.handlers.length, 1)
  assert.deepEqual(c.sent, [])
  c.handlers[0]({ ...ready, modelTools: ['pi', 'ollama', 'shell'] })
  for (const provider of ['pi', 'ollama', 'shell']) await c.send('models', { provider })
  assert.deepEqual(c.sent.map(([, msg]) => msg.provider), ['pi', 'ollama'])
  await c.send('provider', { provider: 'pi' })
  await c.send('provider', { provider: 'ollama', model: 'test:cloud' })
  await c.send('provider', { provider: 'ollama', model: 'test:8b', access: 'bypass' })
  assert.equal(c.handlers.length, 1)
  await c.send('provider', selection)
  assert.equal(c.current().provider, 'pi')
  c.chat.dispose()
})
