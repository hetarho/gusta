import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { EventEmitter } from 'node:events'
import channel from '../vscode/chat/channel.cjs'
import runtime from '../vscode/chat/runtime.cjs'
import host from '../vscode/chat/host.cjs'
import * as protocol from '../src/chat-frames.mjs'
import { composer } from './helpers/webview-composer.mjs'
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
  for (const name of ['picker', 'localization', 'gallery', 'menus']) {
    assert.ok(page.includes(name + '.js'))
    const code = readFileSync(new URL('../vscode/chat/view/' + name + '.js', import.meta.url), 'utf8')
    assert.doesNotMatch(code, /innerHTML|outerHTML|eval\(|document\.write/)
  }
  assert.match(page, /id="galleryTab"/)
  assert.match(page, /<dialog id="confirm"/)
  for (const id of ['actions', 'history', 'newChat', 'share', 'yammy']) {
    assert.equal(page.split('id="' + id + '"').length, 2)
    assert.ok(page.includes('<button id="' + id + '"'))
  }
  for (const id of ['team', 'invite', 'retry', 'crosscheck', 'participants']) assert.doesNotMatch(page, new RegExp('id="' + id + '"'))
  assert.match(page, /lang="en"/)
})

const hello = { type: 'hello', version: 1, cli: runtime.minimumCli }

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
    onDidStartTerminalShellExecution: listen('start'), onDidEndTerminalShellExecution: listen('end'),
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
  t.emit(hello)
  await tick()
  assert.deepEqual(decode(t.sent[0]), { type: 'open', cwd: remote.uri.path, provider, accepts: ['choices', 'several', 'passed'] })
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
  t.emit(hello)
  await tick()
  assert.equal(decode(t.sent[0]).model, 'test-model')
  t.emit({ type: 'ready', provider })
  await tick()
  assert.equal(t.events.at(-1).type, 'fatal')
  assert.match(t.events.at(-1).text, /selected model/)
})

test('the selected access mode is bound to the opening frame and must match the CLI response', async () => {
  for (const access of ['plan', 'bypass', undefined]) {
    const t = transport()
    const c = t.connect({ provider: 'claude', access: 'bypass' })
    t.launch()
    t.emit(hello)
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

test('a CLI older than the extension needs is offered an update before the conversation opens', async () => {
  for (const cli of [undefined, '0.24.2', '0.9.99']) {
    const t = transport()
    const connection = t.connect()
    t.launch()
    t.emit({ type: 'hello', version: 1, ...(cli ? { cli } : {}) })
    await tick()
    assert.deepEqual([t.sent.length, t.events.length, t.events[0].type, t.events[0].cli], [0, 1, 'fatal', 'outdated'], String(cli))
    assert.match(t.events[0].text, new RegExp(`needs ${runtime.minimumCli.replaceAll('.', '\\.')} or later.*older gusta on PATH`))
    connection.dispose()
  }
})

test('a remote shell without gusta is offered the install; any other early end is not', async () => {
  for (const [exitCode, cli] of [[127, 'missing'], [1, undefined]]) {
    const t = transport()
    const connection = t.connect()
    t.launch()
    t.hub.emit('end', { terminal: t.terminal, exitCode })
    t.stream.end()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual([t.events.length, t.events[0].type, t.events[0].cli], [1, 'fatal', cli])
    if (cli) assert.match(t.events[0].text, /not installed on the remote host/)
    assert.equal(t.hub.eventNames().length, 0)
    connection.dispose()
  }
})

test('the chat state says when the CLI is missing or outdated, and a reconnect clears it', async () => {
  const states = []
  let attempt = 0
  const folder = { name: 'project', uri: { scheme: 'file', fsPath: '/project' } }
  const vscode = { workspace: { workspaceFolders: [folder], isTrusted: true }, window: {}, commands: { executeCommand() {} } }
  const chat = host.chatController({ vscode, protocol, post: event => states.push(structuredClone(event)), refresh() {},
    connect({ receive }) {
      attempt++
      if (attempt === 1) throw Object.assign(new Error('Install the global GUSTA CLI to start chat.'), { cli: 'missing' })
      if (attempt === 2) receive({ type: 'fatal', text: 'older', cli: 'outdated' })
      else receive({ type: 'ready', provider: 'claude' })
      return { send() {}, dispose() {} }
    },
  })
  for (const cli of ['missing', 'outdated', null]) {
    await chat.receive(cli === 'missing' ? { type: 'ready' } : { type: 'reconnect', generation: states.at(-1).generation })
    await tick()
    assert.equal(states.at(-1).cli, cli)
    assert.equal(states.at(-1).connection, cli ? 'offline' : 'ready')
  }
  chat.dispose()
})

test('the local channel uses the global CLI in the selected folder without a shell', { timeout: 15000 }, async t => {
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
  const state = [], handlers = [], sent = [], closed = [], actions = [], notices = [], openings = []
  const workspace = { workspaceFolders: folders, isTrusted: true }
  const window = { showWorkspaceFolderPick: async () => workspace.workspaceFolders.at(-1) }
  const vscode = { workspace, window, commands: { executeCommand: name => actions.push(name) } }
  const chat = host.chatController({ vscode, protocol, post: event => state.push(structuredClone(event)), refresh() {},
    onQuestions(questions) { notices.push(questions) },
    connect({ folder, provider, model, conversation, receive }) {
      handlers.push(receive)
      openings.push({ folder: folder.name, provider, model, conversation })
      receive({ type: 'ready', provider: provider || 'claude', name: folder.name })
      return { send(message) { sent.push([folder.name, message]) }, dispose() { closed.push(folder.name) } }
    },
  })
  const current = () => state.at(-1)
  const send = (type, extra) => chat.receive({ type, generation: current().generation, ...extra })
  return { chat, states: state, handlers, sent, closed, actions, current, send, workspace, notices, vscode, openings }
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

test('the Tasks tab proposes no assignment and orders remaining tasks by what can start now', async () => {
  const source = readFileSync(new URL('../vscode/chat/view/board.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /innerHTML|outerHTML|eval\(|document\.write/)
  assert.doesNotMatch(source, /'\/(?:delegate|start|run|check)\b/)
  const { runInNewContext } = await import('node:vm')
  const order = runInNewContext(source + '\ntaskOrder')
  const task = (id, extra = {}) => ({ id, st: 'todo', waitingOn: [], conflicts: [], ...extra })
  const ids = list => Array.from(list, entry => entry.id)
  const result = order([
    task('T001'),
    task('T002', { waitingOn: ['T001'], ready: false }),
    task('T003', { waitingOn: ['T002', 'T006'] }),
    task('T004', { st: 'doing@261221.ab', ready: false }),
    task('T005', { conflicts: ['T004'], ready: false }),
    task('T006', { assignment: { group: 'plan', taskId: 'T006', status: 'reviewing' }, ready: false }),
    task('T007', { covered: { work: 'plan', integrated: true }, ready: true }),
    task('T008', { st: 'blocked@261220', ready: false }),
    task('T009', { waitingOn: ['T099'] }),
    task('T010', { lane: 'auth' }),
    task('T011', { mainSession: true }), // Legacy monitors may omit ready.
    task('T012', { lane: 'auth' }),
    task('T013', { ready: false }),
    task('T014', { covered: { work: 'plan' }, ready: false }),
  ])
  assert.deepEqual(ids(result.ready), ['T001', 'T010', 'T012', 'T011'])
  assert.deepEqual(ids(result.active), ['T004', 'T006', 'T007', 'T014'])
  assert.deepEqual(ids(result.held), ['T013'])
  assert.deepEqual(Array.from(result.waiting, ids), [['T002', 'T005', 'T009'], ['T003']])
  assert.deepEqual(ids(result.blocked), ['T008'])
  assert.deepEqual(['T001', 'T002', 'T006', 'T008', 'T099'].map(id => result.kinds.get(id)), ['ready', 'waiting', 'active', 'blocked', undefined])
  const cycle = order([task('T001', { waitingOn: ['T002'] }), task('T002', { waitingOn: ['T001'] }), task('T003', { waitingOn: ['T001'] })])
  assert.deepEqual(ids(cycle.waiting.flat()).sort(), ['T001', 'T002', 'T003'])
  const empty = order([])
  assert.deepEqual([empty.ready, empty.active, empty.held, empty.waiting, empty.blocked].map(list => list.length), [0, 0, 0, 0, 0])
})

test('choices stay provider-independent and revision-bound, with no chat turns, commands or paths', async () => {
  const c = controller([remote])
  await c.send('ready')
  const list = { request: 1, action: 'list' }
  await c.send('choices', list)
  assert.equal(c.sent.length, 0, 'older CLI has no Choices channel')
  const emit = c.handlers[0]
  emit({ type: 'ready', choices: true })
  assert.equal(c.current().provider, undefined)
  await c.send('choices', { ...list, command: 'ignored', cwd: '/outside' })
  assert.deepEqual(c.sent.at(-1), [remote.name, { type: 'choices', ...list }])
  const id = 'yammy:demo', revision = 'a'.repeat(64)
  const options = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }]
  const group = { kind: 'yammy', title: 'demo', id, revision, options, selected: [] }
  const showcase = { ...group, kind: 'showcase', id: 'showcase:one' }
  emit({ type: 'choices', request: 1, result: { groups: [group, showcase] } })
  const select = { request: 2, action: 'select', id, revision, selected: ['one', 'two'] }
  for (const extra of [
    { id: 'yammy:other' }, { revision: 'b'.repeat(64) }, { selected: ['one', 'one'] },
    { selected: ['unknown'] }, { selected: [] }, { selected: 'one' }, { id: showcase.id },
    { action: 'prepare' }, { action: 'finish' }, { generation: -1 },
  ]) await c.send('choices', { ...select, ...extra })
  assert.equal(c.sent.length, 1)
  // The gallery asks the person in the panel. The host passes only a reason the CLI accepts.
  c.vscode.window.showWarningMessage = c.vscode.window.showInputBox = () => assert.fail('Choices never opens a native prompt')
  for (const why of ['a|b', 'x'.repeat(141), 'line\nbreak', 7]) {
    await c.send('choices', { ...select, why })
    assert.match(c.current().error, /140/)
  }
  assert.equal(c.sent.length, 1)
  await c.send('choices', { ...select, command: 'ignored', prompt: 'ignored', targetRoot: '/', why: ' Clear grouping ' })
  assert.deepEqual(c.sent.at(-1), [remote.name, { type: 'choices', ...select, why: 'Clear grouping' }])
  const saved = { ...group, selected: select.selected, revision: 'c'.repeat(64) }
  emit({ type: 'choices', request: 2, result: { groups: [saved] } })
  const prepare = { request: 3, action: 'prepare', id, revision: saved.revision }
  await c.send('choices', { ...prepare, selected: ['unknown'], command: 'ignored', why: 'ignored' })
  assert.deepEqual(c.sent.at(-1), [remote.name, { type: 'choices', ...prepare }])
  emit({ type: 'choices', request: 3, result: { groups: [saved] } })
  await c.send('ready')
  assert.deepEqual(c.current().messages, [])
  c.workspace.isTrusted = false
  await c.send('choices', { ...prepare, request: 4, action: 'dismiss' })
  assert.equal(c.sent.length, 3)
  c.chat.dispose()
})

test('discarding every option sends only the set and its current revision', async () => {
  const c = controller([remote])
  await c.send('ready')
  c.handlers[0]({ type: 'ready', choices: true })
  await c.send('choices', { request: 1, action: 'list' })
  const options = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }]
  const group = { kind: 'sketch', title: 'demo', id: 'sketch:demo', revision: 'a'.repeat(64), options, selected: [] }
  c.handlers[0]({ type: 'choices', request: 1, result: { groups: [group] } })
  const discard = { request: 2, action: 'discard', id: group.id, revision: group.revision }
  c.vscode.window.showWarningMessage = () => assert.fail('Choices never opens a native prompt')
  await c.send('choices', { ...discard, revision: 'b'.repeat(64) })
  assert.equal(c.sent.length, 1)
  await c.send('choices', { ...discard, selected: ['one'], why: 'ignored', command: 'ignored' })
  assert.deepEqual(c.sent.at(-1), [remote.name, { type: 'choices', ...discard }])
  c.chat.dispose()
})

test('pasted images go ahead of their message, one frame each, only to a CLI that takes them', async () => {
  const c = controller([remote])
  await c.send('ready')
  const png = 'iVBORw0KGgo' + 'A'.repeat(40)
  const image = { mediaType: 'image/png', data: png }
  // The CLI here predates images: nothing is sent and the composer says to update it.
  await c.send('submit', { text: 'look', images: [image] })
  assert.deepEqual(c.sent, [])
  assert.match(c.current().error, /Update GUSTA/)
  c.handlers[0]({ type: 'ready', provider: 'claude', images: { count: 2, bytes: 1000 } })
  assert.deepEqual(c.current().images, { count: 2, bytes: 1000 })
  for (const images of [[image, image, image], [{ ...image, mediaType: 'image/svg+xml' }], [{ ...image, data: png + '$' }],
    [{ ...image, data: 'A'.repeat(1400) }], 'image', [null]]) await c.send('submit', { text: 'look', images })
  assert.deepEqual(c.sent, [])
  assert.match(c.current().error, /Paste them again/)
  await c.send('submit', { text: '\tlook ', images: [{ ...image, path: '/etc/passwd' }, image] })
  assert.deepEqual(c.sent.map(([, frame]) => frame), [
    { type: 'attach', index: 0, ...image }, { type: 'attach', index: 1, ...image }, { type: 'send', text: '\tlook', images: 2 }])
  c.handlers[0]({ type: 'answer', text: 'done' })
  await c.send('submit', { text: '', images: [image] })
  assert.deepEqual(c.sent.at(-1), [remote.name, { type: 'send', text: '', images: 1 }])
  c.handlers[0]({ type: 'answer', text: 'done' })
  await c.send('submit', { text: ' ', images: [] })
  assert.equal(c.sent.length, 5)
  c.chat.dispose()
})

test('the gallery opens only a requested loopback preview and never leaks its token into webview messages', async () => {
  const c = controller([remote])
  const opened = []
  c.vscode.Uri = { parse: url => ({ authority: new URL(url).host, url }) }
  c.vscode.env = { openExternal: async uri => { opened.push(uri.url); return true } }
  await c.send('ready')
  const emit = c.handlers[0]
  emit({ type: 'ready', choices: true })
  const token = 'a'.repeat(48)
  const valid = 'http://127.0.0.1:4100/' + token + '/'
  const reply = (request, url) => emit({ type: 'choices', request, result: { url } })
  reply(1, valid)
  assert.deepEqual(opened, [])
  let request = 1
  for (const invalid of ['command:test', 'https://example.org/', 'http://127.0.0.1:4000/', valid + '?next=bad', valid.replace('4100', '99999')]) {
    await c.send('choices', { request, action: 'preview' })
    reply(request++, invalid)
    assert.deepEqual(opened, [])
    assert.ok(c.current().error)
  }
  await c.send('choices', { request, action: 'preview', url: 'https://example.org/' })
  reply(request, valid)
  await tick()
  assert.deepEqual(opened, [valid])
  assert.equal(c.current().opened, true)
  assert.equal(c.current().port, '4100')
  assert.ok(!JSON.stringify(c.current()).includes(token))
  reply(request, valid)
  assert.deepEqual(opened, [valid])
  await c.send('choices', { request: ++request, action: 'preview' })
  await c.send('new')
  reply(request, valid)
  assert.deepEqual(opened, [valid])
  c.chat.dispose()
})

test('a local gallery opens in the integrated browser when VS Code has one and otherwise in the default browser', async () => {
  const c = controller([local])
  const browser = 'workbench.action.browser.open'
  const opened = [], browsed = []
  let commands = [browser], broken = false
  c.vscode.Uri = { parse: url => ({ authority: new URL(url).host, url }) }
  c.vscode.env = { openExternal: async uri => { opened.push(uri.url); return true } }
  c.vscode.commands = {
    getCommands: async () => commands,
    executeCommand: async (name, options) => { if (broken) throw new Error('unavailable'); browsed.push([name, options]) },
  }
  await c.send('ready')
  const emit = c.handlers[0]
  emit({ type: 'ready', choices: true })
  const valid = 'http://127.0.0.1:4100/' + 'b'.repeat(48) + '/'
  let request = 1
  const preview = async () => {
    await c.send('choices', { request, action: 'preview' })
    emit({ type: 'choices', request: request++, result: { url: valid } })
    await tick()
    assert.equal(c.current().opened, true)
  }
  await preview()
  assert.deepEqual(browsed, [[browser, { url: valid, reuseUrlFilter: valid }]])
  assert.deepEqual(opened, [])
  commands = []
  await preview()
  commands = [browser]
  broken = true
  await preview()
  assert.equal(browsed.length, 1)
  assert.deepEqual(opened, [valid, valid])
  c.chat.dispose()
})

test('a remote gallery opens in the integrated browser only when its forwarded port reaches it from both machines', async () => {
  const browser = 'workbench.action.browser.open'
  const valid = 'http://127.0.0.1:4100/' + 'c'.repeat(48) + '/'
  // A workspace extension host sees a remote folder as a file URI.
  for (const folder of [remote, local]) {
    const c = controller([folder])
    const opened = [], browsed = [], forwarded = []
    let commands = [browser], address = { scheme: 'http', authority: 'localhost:4100' }
    c.vscode.Uri = { parse: url => ({ scheme: 'http', authority: new URL(url).host, url }) }
    c.vscode.env = {
      remoteName: 'ssh-remote',
      openExternal: async uri => { opened.push(uri.url); return true },
      asExternalUri: async uri => { forwarded.push(uri.url); if (!address) throw new Error('no tunnel'); return address },
    }
    c.vscode.commands = { getCommands: async () => commands, executeCommand: async (name, options) => { browsed.push([name, options]) } }
    await c.send('ready')
    const emit = c.handlers[0]
    emit({ type: 'ready', choices: true })
    let request = 1
    const preview = async () => {
      await c.send('choices', { request, action: 'preview' })
      emit({ type: 'choices', request: request++, result: { url: valid } })
      await tick()
      assert.equal(c.current().opened, true)
      assert.equal(c.current().port, '4100')
    }
    await preview()
    address = { scheme: 'http', authority: '127.0.0.1:4100' }
    await preview()
    // The browser gets the gallery's own address, which both machines resolve.
    assert.deepEqual(browsed, [[browser, { url: valid, reuseUrlFilter: valid }], [browser, { url: valid, reuseUrlFilter: valid }]])
    assert.deepEqual(opened, [])
    for (const other of [{ scheme: 'http', authority: '127.0.0.1:4101' }, { scheme: 'http', authority: 'example.org:4100' },
      { scheme: 'https', authority: 'localhost:4100' }, { scheme: 'http', authority: 'localhost' }, null]) {
      address = other
      await preview()
    }
    assert.deepEqual(forwarded, Array(7).fill(valid))
    // Without an integrated browser the port is still forwarded for the default browser.
    commands = []
    address = { scheme: 'http', authority: 'localhost:4100' }
    await preview()
    assert.equal(forwarded.length, 8)
    assert.equal(browsed.length, 2)
    // The default browser always gets the original URI, never a forwarded one.
    assert.deepEqual(opened, Array(6).fill(valid))
    c.chat.dispose()
  }
})

test('a showcase opens its prototype hub and a remote window forwards the ports its page frames', async () => {
  const browser = 'workbench.action.browser.open'
  const hub = 'http://localhost:4200'
  for (const folder of [remote, local]) {
    const c = controller([folder])
    const opened = [], browsed = [], forwarded = []
    c.vscode.Uri = { parse: url => ({ scheme: 'http', authority: new URL(url).host, url }) }
    c.vscode.env = {
      remoteName: folder === remote ? 'ssh-remote' : undefined,
      openExternal: async uri => { opened.push(uri.url); return true },
      // A frame's port that cannot keep its number does not stop the hub from opening.
      asExternalUri: async uri => { forwarded.push(uri.url); if (uri.authority.endsWith(':5174')) throw new Error('no tunnel'); return uri },
    }
    c.vscode.commands = { getCommands: async () => [browser], executeCommand: async (name, options) => { browsed.push([name, options]) } }
    await c.send('ready')
    const emit = c.handlers[0]
    emit({ type: 'ready', choices: true })
    let request = 1
    const preview = async result => {
      await c.send('choices', { request, action: 'preview' })
      emit({ type: 'choices', request: request++, result })
      await tick()
    }
    await preview({ url: hub, forward: [5173, 5174, 5173, 80, 70000, '5175', 5.5] })
    assert.deepEqual(browsed, [[browser, { url: hub, reuseUrlFilter: hub }]])
    assert.deepEqual(opened, [])
    assert.deepEqual(forwarded, folder === remote ? [hub, 'http://localhost:5173/', 'http://localhost:5174/'] : [])
    assert.deepEqual([c.current().opened, c.current().hub, c.current().port], [true, true, '4200, 5173, 5174'])
    // Only a bare loopback origin is a hub. Any other address is refused.
    for (const url of [hub + '/', hub + '/x', 'http://localhost', 'https://localhost:4200', 'http://example.org:4200', 'http://127.0.0.1:4200']) {
      await preview({ url })
      assert.ok(c.current().error, url)
    }
    assert.equal(browsed.length, 1)
    c.chat.dispose()
  }
})

test('language switches without replacing the live channel or approving a pending action', async () => {
  const c = controller()
  await c.send('ready')
  assert.equal(c.current().language, 'en')
  c.handlers[0]({ type: 'answer', text: 'plan', approval: { id: 'held' } })
  await c.send('language', { language: 'invalid' })
  assert.equal(c.sent.length, 0)
  await c.send('language', { language: 'ko' })
  assert.deepEqual(c.sent, [[local.name, { type: 'language', language: 'ko' }]])
  assert.equal(c.current().language, 'ko')
  assert.equal(c.current().approval.id, 'held')
  assert.equal(c.handlers.length, 1)
  c.chat.dispose()
})

test('every coordinator, agy included, takes model IDs from one project lookup and may choose its access', async t => {
  const c = controller()
  t.after(() => c.chat.dispose())
  await c.send('ready')
  c.handlers[0]({ type: 'ready', provider: 'agy', modelSelection: true, defaultAccess: 'bypass' })
  await c.send('models', { provider: 'agy' })
  assert.equal(c.sent.length, 0)
  await c.send('models')
  assert.deepEqual(c.sent, [[local.name, { type: 'models' }]])
  c.handlers[0]({ type: 'models', models: { agy: ['example-a'], claude: ['sonnet'] } })
  assert.deepEqual([c.current().type, c.current().models], ['models', { agy: ['example-a'], claude: ['sonnet'] }])
  await c.send('provider', { provider: 'agy', model: 'example-a', access: 'acceptEdits' })
  assert.deepEqual([c.openings.length, c.openings[1].provider, c.openings[1].model], [2, 'agy', 'example-a'])
  c.handlers[1]({ type: 'ready', provider: 'agy', modelSelection: true, defaultAccess: 'bypass' })
  for (const provider of ['google', 'openrouter']) await c.send('provider', { provider })
  assert.equal(c.openings.length, 2)
})

test('provider switches retain the chat and live reports without replaying stored messages', async () => {
  const c = controller()
  await c.send('ready')
  const first = '12345678-1122-1122-1122-112233445566'
  const second = '11223344-1122-1122-1122-112233445566'
  const welcome = { type: 'ready', history: true, conversation: first, provider: 'claude', modelSelection: true }
  const conversations = [first, second].map(id => ({ id, title: 'Hello', provider: 'claude', count: 1, at: new Date().toISOString() }))
  const messages = [{ who: 'user', text: 'Hello' }, { who: 'claude', text: 'Hi!' }]
  const snapshot = { type: 'history', conversation: first, conversations, messages }
  const texts = () => c.current().messages.map(item => item.text)
  const emit = c.handlers[0]
  assert.equal(c.openings[0].conversation, undefined)
  emit(welcome)
  emit(snapshot)
  assert.deepEqual(texts(), ['Hello', 'Hi!'])
  emit({ type: 'start', text: '/board' })
  await c.send('conversation', { id: second })
  await c.send('provider', { provider: 'codex' })
  assert.equal(c.openings.length, 1)
  emit({ type: 'answer', text: 'Report' })
  emit({ type: 'start', speaker: 'claude', text: 'Next' })
  emit({ ...snapshot, updated: true, messages: [...messages, { who: 'user', text: 'Next' }, { who: 'claude', text: 'Reply' }] })
  emit({ type: 'answer', text: 'Reply' })
  const live = ['Hello', 'Hi!', '/board', 'Report', 'Next', 'Reply']
  assert.deepEqual(texts(), live)
  await c.send('provider', { provider: 'codex', model: 'example' })
  assert.deepEqual(c.openings[1], { folder: local.name, conversation: first, provider: 'codex', model: 'example' })
  const next = c.handlers[1]
  next({ ...welcome, provider: 'codex', model: 'example' })
  next(snapshot)
  assert.deepEqual(texts(), live)
  assert.deepEqual(c.current().conversations, conversations)
  await c.send('conversation', { id: '../other' })
  await c.send('conversation', { id: first.replace('123', 'abc') })
  await c.send('conversation', { id: first })
  assert.equal(c.openings.length, 2)
  await c.send('conversation', { id: second })
  assert.deepEqual(c.openings[2], { folder: local.name, provider: 'codex', model: 'example', conversation: second })
  assert.deepEqual(texts(), [])
  c.handlers[2]({ ...welcome, conversation: second, provider: 'codex' })
  c.handlers[2](snapshot)
  assert.deepEqual(texts(), [])
  c.handlers[2]({ ...snapshot, conversation: second, messages: [{ who: 'codex', text: 'Older reply', approval: { id: 'old' } }] })
  assert.deepEqual(texts(), ['Older reply'])
  assert.equal(c.current().approval, null)
  await c.send('new')
  assert.equal(c.openings[3].conversation, 'new')
  assert.deepEqual(texts(), [])
  assert.equal(c.sent.length, 0)
  c.chat.dispose()
})

test('Actions are restricted to fixed extension commands', async () => {
  const c = controller()
  await c.send('ready')
  await c.send('project', { action: 'workbench.action.closeWindow' })
  await c.send('project', { action: 'settings', path: '/other', command: 'workbench.action.closeWindow' })
  assert.deepEqual(c.actions, ['gusta.editConfig'])
  const installs = []
  c.vscode.commands.executeCommand = (...args) => installs.push(args)
  await c.send('project', { action: 'install', path: '/other', provider: 'agy' })
  assert.deepEqual(installs, [['gusta.install', local.uri.fsPath, 'claude', false]])
  c.workspace.isTrusted = false
  await c.send('project', { action: 'install' })
  assert.equal(installs.length, 1)
  assert.deepEqual(c.actions, ['gusta.editConfig'])
  assert.equal(c.sent.length, 0)
  c.chat.dispose()
})

test('trusted empty windows can use only fixed global Actions without starting a chat', async () => {
  const c = controller([])
  await c.send('ready')
  for (const action of ['installGlobal', 'setup', 'create', 'projects', 'install', 'unknown']) await c.send('project', { action, path: '/other' })
  assert.deepEqual(c.actions, ['gusta.installGlobal', 'gusta.setup', 'gusta.newProject', 'gusta.projects'])
  assert.equal(c.openings.length, 0)
  c.chat.dispose()
})

test('setup replies keep only the sheet fields, and only a bounded scope save leaves an idle view', async () => {
  const c = controller()
  await c.send('ready')
  await c.send('setup', { request: 1 })
  assert.equal(c.sent.length, 0)
  c.handlers[0]({ type: 'ready', provider: 'claude', setup: true })
  assert.equal(c.current().setup, true)
  await c.send('setup', { request: 1, root: '/' })
  await c.send('saveSetup', { request: 2, agents: 'claude,codex', yammyLevel: 'ux', global: false, push: 'true', path: '/other' })
  await c.send('saveSetup', { request: 3, yammyLevel: 'ux', global: true })
  const valid = [{ type: 'setup', request: 1 }, { type: 'saveSetup', request: 2, yammyLevel: 'ux', global: false },
    { type: 'saveSetup', request: 3, yammyLevel: 'ux', global: true }]
  assert.deepEqual(c.sent.map(([, message]) => message), valid)
  for (const change of [{ request: 1.5 }, { request: '1' }, { yammyLevel: 'a'.repeat(41) }, { yammyLevel: ['ux'] }, { global: 'yes' },
    { global: undefined }, { yammyLevel: undefined, agents: 'claude' }]) {
    await c.send('saveSetup', { request: 4, yammyLevel: 'ux', global: false, ...change })
  }
  const policy = { text: 'x'.repeat(protocol.MAX_POLICY_LENGTH), tools: ['codex', 'claude'], switchAt: 90, source: 'route', warning: null }
  const usage = { percent: 34.5, resetAt: null, at: '2026-01-02T03:04:05.000Z' }
  const result = { policy, yammyLevel: 'performance', tools: [{ tool: 'claude', available: true, usage }, { tool: 'codex', available: false, usage: null }],
    levels: ['performance', 'ux'] }
  const relay = event => {
    c.handlers[0]({ type: 'setup', request: 1, private: 'x', ...event })
    const { generation, ...relayed } = c.current()
    return relayed
  }
  const dirty = { ...result, path: '/private', land: 'main', policy: { ...policy, route: '/private' },
    tools: [{ ...result.tools[0], version: '/private', usage: { ...usage, log: '/private' } }, result.tools[1], { tool: '/private', available: true }] }
  assert.deepEqual(relay({ result: dirty, saved: true }), { type: 'setup', request: 1, result, saved: true, error: undefined })
  for (const change of [{ policy: undefined }, { policy: { ...policy, text: policy.text + 'x' } }, { policy: { ...policy, tools: ['/private'] } },
    { policy: { ...policy, source: '/private' } }, { policy: { ...policy, switchAt: '/private' } }, { yammyLevel: ['ux'] }, { tools: 'claude' }, { levels: [{}] }]) {
    const refused = relay({ result: { ...result, ...change } })
    assert.equal(refused.result, undefined, JSON.stringify(change))
    assert.match(refused.error, /Update GUSTA/)
    assert.doesNotMatch(JSON.stringify(refused), /private/)
  }
  assert.deepEqual(relay({ error: 'cannot write' }), { type: 'setup', request: 1, result: undefined, saved: false, error: 'cannot write' })
  const chosen = { ...result, tools: [{ ...result.tools[0], models: ['opus'], model: 'opus' }, { ...result.tools[1], models: [], model: null }] }
  assert.deepEqual(relay({ result: chosen }).result, chosen)
  // The names with a version and the model of the tool's own setting reach the sheet, and nothing beside them.
  const own = { model: 'claude-opus-5-6', name: 'opus 5.6' }
  const named = { ...result, tools: [{ ...result.tools[0], models: ['opus'], model: 'difficulty', names: { opus: 'opus 5.6' }, own },
    { ...result.tools[1], models: [], model: null, names: {}, own: null }] }
  assert.deepEqual(relay({ result: named }).result, named)
  assert.deepEqual(relay({ result: { ...named, tools: [{ ...named.tools[0], names: { opus: 'opus 5.6', other: '/private', sonnet: 1 },
    own: { ...own, path: '/private' } }, named.tools[1]] } }).result, named)
  // A saved model that is no longer listed keeps its name too.
  const gone = { ...named, tools: [{ ...named.tools[0], model: 'old', names: { opus: 'opus 5.6', old: 'old 4.0' } }, named.tools[1]] }
  assert.deepEqual(relay({ result: gone }).result, gone)
  c.handlers[0]({ type: 'start', text: 'hello', speaker: 'claude' })
  await c.send('setup', { request: 5 })
  await c.send('saveSetup', { request: 6, yammyLevel: 'ux', global: false })
  assert.equal(c.sent.length, valid.length)
  c.handlers[0]({ type: 'answer', text: 'done' })
  await c.send('saveSetup', { request: 7, yammyLevel: 'ux', global: false, models: { claude: 'opus', codex: null } })
  for (const models of [null, [], 'opus', { other: 'opus' }, { claude: 1 }, { claude: 'a'.repeat(201) }]) {
    await c.send('saveSetup', { request: 8, yammyLevel: 'ux', global: false, models })
  }
  assert.deepEqual(c.sent.slice(valid.length).map(([, message]) => message),
    [{ type: 'saveSetup', request: 7, yammyLevel: 'ux', global: false, models: { claude: 'opus', codex: null } }])
  c.chat.dispose()
})

test('a setting suggestion is checked again, belongs to its request and goes away on the next start or new chat', async () => {
  const c = controller()
  await c.send('ready')
  const setting = { key: 'yammy-level', value: 'ux', why: 'This changes a flow', current: 'performance' }
  const turn = (text, value, speaker = 'claude') => {
    c.handlers.at(-1)({ type: 'start', text, speaker })
    assert.equal(c.current().suggestion, null)
    c.handlers.at(-1)({ type: 'answer', text: 'answer', setting: value })
    return c.current().suggestion
  }
  const shown = { ...setting, request: '/gusta-yammy flows' }
  assert.deepEqual(turn('/gusta-yammy flows', { ...setting, command: 'private' }), shown)
  await c.send('ready')
  assert.deepEqual(c.current().suggestion, shown)
  assert.equal(turn('next', undefined), null)
  for (const change of [{ key: 'push' }, { value: 'everything' }, { why: '' }, { current: undefined }, { current: 'a'.repeat(protocol.MAX_POLICY_LENGTH + 1) }]) {
    assert.equal(turn('again', { ...setting, ...change }), null)
  }
  const policy = { key: 'agents', value: 'Use codex for reviews and claude for the rest.', why: 'Cost', current: 'a'.repeat(protocol.MAX_POLICY_LENGTH) }
  assert.deepEqual(turn('plan it', policy), { ...policy, request: 'plan it' })
  for (const value of ['one\ntwo', 'a\u202eb', '?', 'x'.repeat(protocol.MAX_POLICY_LENGTH + 1)]) assert.equal(turn('again', { ...policy, value }), null, value)
  assert.equal(turn('/board', setting, null), null)
  assert.ok(turn('again', setting))
  c.handlers[0]({ type: 'start', text: '/clear', speaker: null })
  assert.equal(c.current().suggestion, null)
  c.handlers[0]({ type: 'answer', text: 'cleared' })
  assert.ok(turn('again', setting))
  await c.send('new')
  assert.equal(c.current().suggestion, null)
  c.chat.dispose()
})

const working = { deadline: '2026-01-02T03:04:00.000Z', saved: 2, held: 1, step: '#4 T001 review' }
const summary = { choice: 'yammy:demo', saved: [{ title: 'Faster start', level: 'performance', commit: 'a' }, { title: '', level: 'ux', commit: 'b' }],
  held: [{ item: 3, reason: 'no gain' }] }

test('a working Yammy run keeps only bounded status, takes Stop and refuses messages until it ends', async () => {
  const c = controller()
  await c.send('ready')
  const emit = event => c.handlers.at(-1)(event)
  await c.send('stopRun')
  assert.equal(c.sent.length, 0)
  emit({ type: 'run', state: 'working', status: null })
  assert.deepEqual(c.current().run, { state: 'working', status: null })
  emit({ type: 'run', state: 'working', status: { ...working, log: '/private' } })
  assert.deepEqual(c.current().run, { state: 'working', status: working })
  for (const change of [{ saved: 1.5 }, { held: '1' }, { saved: -1 }, { step: 'x'.repeat(201) }]) {
    emit({ type: 'run', state: 'working', status: { ...working, ...change } })
    assert.deepEqual(c.current().run, { state: 'working', status: null }, JSON.stringify(change))
  }
  emit({ type: 'run', state: 'working', status: { ...working, deadline: 'x'.repeat(201) } })
  assert.equal(c.current().run.status.deadline, null)
  emit({ type: 'run', state: 'paused' })
  assert.equal(c.current().run.state, 'working')
  await c.send('ready')
  assert.equal(c.current().run.state, 'working')
  await c.send('submit', { text: 'hello' })
  emit({ type: 'answer', text: 'plan', approval: { id: 'held' } })
  await c.send('decision', { id: 'held', approve: true })
  assert.deepEqual(c.sent, [])
  await c.send('stopRun')
  assert.deepEqual(c.sent.map(([, message]) => message), [{ type: 'stopRun' }])
  emit({ type: 'run', state: 'ended', summary: { ...summary, saved: [...summary.saved, { title: 'x'.repeat(201) }], path: '/private' } })
  assert.deepEqual(c.current().run, { state: 'ended', summary: { saved: ['Faster start', '', ''], held: 1, unavailable: false } })
  await c.send('ready')
  assert.equal(c.current().run.state, 'ended')
  await c.send('submit', { text: 'next' })
  assert.deepEqual(c.sent.at(-1)[1], { type: 'send', text: 'next' })
  emit({ type: 'start', text: 'next', speaker: 'claude' })
  assert.equal(c.current().run, null)
  emit({ type: 'run', state: 'working', status: null })
  emit({ type: 'fatal', text: 'gone' })
  assert.equal(c.current().run, null)
  c.chat.dispose()
})

const content = node => typeof node === 'string' ? node : [node.textContent, ...node.children.map(content)].filter(Boolean).join(' ')

const plain = value => JSON.parse(JSON.stringify(value))
const first = '00000000-0000-4000-8000-000000000001', second = '00000000-0000-4000-8000-000000000002'
// A host whose CLI announces that it keeps messages waiting.
async function waitingController() {
  const c = controller()
  await c.send('ready')
  c.emit = event => c.handlers.at(-1)(event)
  c.emit({ type: 'ready', provider: 'claude', waiting: true })
  return c
}

test('during a turn the host sends a message, tracks the waiting ones and takes a withdraw', async () => {
  const c = await waitingController()
  c.emit({ type: 'start', text: 'question', speaker: 'claude' })
  await c.send('submit', { text: 'and this' })
  assert.deepEqual(c.sent.at(-1)[1], { type: 'send', text: 'and this' })
  c.emit({ type: 'waiting', id: first, text: 'and this' })
  c.emit({ type: 'waiting', id: second, text: 'then that' })
  for (const bad of [{ id: 'x', text: 'no id' }, { id: first, text: 'x'.repeat(24001) }]) c.emit({ type: 'waiting', ...bad })
  assert.deepEqual(c.current().waiting, [{ id: first, text: 'and this' }, { id: second, text: 'then that' }])
  await c.send('withdraw', { id: 'unknown' })
  await c.send('withdraw', { id: first, extra: '/private' })
  assert.deepEqual(c.sent.at(-1)[1], { type: 'withdraw', id: first })
  assert.equal(c.sent.length, 2)
  await c.send('decision', { id: 'held', approve: true })
  assert.equal(c.sent.length, 2)
  c.emit({ type: 'waiting', id: first, withdrawn: true })
  assert.deepEqual(c.current().waiting, [{ id: second, text: 'then that' }])
  c.emit({ type: 'answer', text: 'answer' })
  c.emit({ type: 'waiting', id: second, delivered: true })
  c.emit({ type: 'start', text: 'then that', speaker: 'claude' })
  assert.deepEqual(c.current().waiting, [])
  assert.equal(c.current().messages.at(-1).text, 'then that')
  c.emit({ type: 'waiting', id: first, text: 'left over' })
  c.emit({ type: 'fatal', text: 'gone' })
  assert.deepEqual(c.current().waiting, [])
  c.chat.dispose()
})

test('a message with images waits when the CLI keeps them, and a withdraw gives its text and images back once', async () => {
  const c = await waitingController(), image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }, other = { ...image, data: 'iVBORw0KGgoA' }
  const limits = { count: 4, bytes: 1000 }
  const restored = () => c.states.filter(({ type }) => type === 'restore')
  // An older CLI keeps text alone: its messages carry no key.
  c.emit({ type: 'ready', provider: 'claude', waiting: true, images: limits })
  assert.equal(c.current().canWaitImages, false)
  await c.send('submit', { text: 'old', images: [image] })
  assert.deepEqual(c.sent.at(-1)[1], { type: 'send', text: 'old', images: 1 })
  c.emit({ type: 'ready', provider: 'claude', waiting: true, waitingImages: true, images: limits })
  assert.equal(c.current().canWaitImages, true)
  c.emit({ type: 'start', text: 'question', speaker: 'claude' })
  const keys = []
  for (const [text, images] of [['look', [image, other]], ['look', [other]]]) {
    await c.send('submit', { text, images })
    const { key, ...frame } = c.sent.at(-1)[1]
    assert.deepEqual(frame, { type: 'send', text, images: images.length })
    keys.push(key)
  }
  assert.notEqual(keys[0], keys[1])
  c.emit({ type: 'waiting', id: first, text: 'look\n[Image 1] [Image 2]', images: 2, key: keys[0] })
  c.emit({ type: 'waiting', id: second, text: 'x'.repeat(24000) + '\n[Image 1]', images: 1, key: keys[1] })
  assert.deepEqual(c.current().waiting.map(({ id }) => id), [first, second])
  assert.equal(JSON.stringify(c.current()).includes(image.data), false, 'no render posts the images again')
  await c.send('withdraw', { id: first })
  assert.equal(restored().length, 0, 'not before the engine gave it up')
  c.emit({ type: 'waiting', id: first, withdrawn: true })
  c.emit({ type: 'waiting', id: first, withdrawn: true })
  c.emit({ type: 'waiting', id: second, delivered: true })
  assert.deepEqual(restored(), [{ type: 'restore', generation: c.states.at(-1).generation, text: 'look', images: [image, other] }])
  c.chat.dispose()
})

test('during a run the host keeps the band across turns, takes messages and closes an unreadable run', async () => {
  const c = await waitingController()
  c.emit({ type: 'run', state: 'working', status: working })
  await c.send('dismissRun')
  assert.equal(c.sent.length, 0)
  await c.send('submit', { text: 'how is it going?' })
  assert.deepEqual(c.sent.at(-1)[1], { type: 'send', text: 'how is it going?' })
  c.emit({ type: 'start', text: 'how is it going?', speaker: 'claude' })
  assert.deepEqual(c.current().run, { state: 'working', status: working })
  c.emit({ type: 'answer', text: 'still working', approval: { id: 'held' } })
  await c.send('decision', { id: 'held', approve: false })
  assert.deepEqual(c.sent.at(-1)[1], { type: 'decision', id: 'held', approve: false })
  c.emit({ type: 'run', state: 'working', unreadable: { reason: 'EACCES', path: '/private' } })
  assert.deepEqual(c.current().run, { state: 'working', status: null, unreadable: { reason: 'EACCES' } })
  await c.send('dismissRun')
  assert.deepEqual(c.sent.at(-1)[1], { type: 'dismissRun' })
  c.emit({ type: 'run', state: 'working', status: working, stopFailed: true })
  assert.equal(c.current().run.stopFailed, true)
  c.emit({ type: 'run', state: 'dismissed' })
  assert.equal(c.current().run, null)
  c.chat.dispose()
})

test('where messages can wait, the composer sends during a turn beside Stop and shows each one with Withdraw', () => {
  const view = composer(), { $ } = view
  const turn = { canWait: true, active: true, messages: [{ who: 'user', text: 'question' }], partial: '' }
  view.render(turn)
  assert.deepEqual([$('#composer').hidden, $('#stop').hidden, $('#submit').disabled], [false, false, true])
  $('#stop').onclick()
  assert.equal(view.sent.at(-1).type, 'interrupt')
  view.type('and this')
  assert.deepEqual([$('#submit').disabled, $('#submit').title], [false, 'Send (Enter)'])
  $('#submit').click()
  assert.deepEqual(view.requests(), ['and this'])
  assert.equal(view.input.value, '')

  view.render({ ...turn, waiting: [{ id: first, text: 'and this' }] })
  const rows = $('#queued').children
  assert.equal(rows.length, 1)
  assert.match(content(rows[0]), /^and this Waiting Withdraw$/)
  rows[0].children[1].children[1].click()
  assert.deepEqual(plain(view.sent.at(-1)), { type: 'withdraw', generation: 1, id: first })
  view.render({ ...turn, waiting: [] })
  assert.equal($('#queued').children.length, 0)

  // What the engine cannot hold stays in the composer with the reason.
  view.type('/clear')
  view.enter()
  assert.deepEqual([view.input.value, view.requests().length], ['/clear', 1])
  assert.match($('#notice').textContent, /Commands cannot wait/)
  view.render({ ...turn, waiting: [{ id: second, text: 'x'.repeat(23999) }] })
  view.type('too long')
  view.enter()
  assert.deepEqual([view.input.value, view.requests().length], ['too long', 1])
  assert.match($('#notice').textContent, /in total/)

  view.render({ canWait: true, active: false })
  assert.equal($('#stop').hidden, true)
})

test('where messages can wait, the run band stands above the composer and offers Close for an unreadable run', () => {
  const view = composer(), { $ } = view
  view.render({ canWait: true, run: { state: 'working', status: working } })
  assert.deepEqual([$('#composer').hidden, $('#runBand').hidden, $('#runClose').hidden], [false, false, true])
  view.type('how is it going?')
  view.enter()
  assert.deepEqual(view.requests(), ['how is it going?'])
  view.render({ canWait: true, run: { state: 'working', status: null, unreadable: { reason: 'EACCES' } } })
  assert.deepEqual([$('#runStatus').textContent, $('#runClose').hidden], ['Yammy · EACCES', false])
  $('#runClose').onclick()
  assert.deepEqual(plain(view.sent.at(-1)), { type: 'dismissRun', generation: 1 })
  view.render({ canWait: true, run: { state: 'working', status: working, stopFailed: true } })
  assert.equal($('#runClose').hidden, false)
  view.render({ canWait: true, run: { state: 'working', status: working }, approval: { id: 'held', preview: 'plan' } })
  assert.deepEqual([$('#approval').hidden, $('#runBand').hidden], [false, false])
})

test('without the waiting capability a turn keeps the single send and Stop button', async () => {
  const c = controller()
  await c.send('ready')
  c.handlers[0]({ type: 'start', text: 'question', speaker: 'claude' })
  c.handlers[0]({ type: 'waiting', id: first, text: 'ignored' })
  await c.send('submit', { text: 'more' })
  assert.deepEqual([c.sent.length, c.current().waiting], [0, []])
  c.chat.dispose()

  const view = composer(), { $ } = view
  view.render({ active: true, partial: '' })
  view.type('more')
  view.enter()
  assert.deepEqual(view.requests(), [])
  assert.deepEqual([$('#stop').hidden, $('#submit').disabled, $('#submit').title], [true, false, 'Stop (Esc)'])
  $('#submit').click()
  assert.equal(view.sent.at(-1).type, 'interrupt')
})

test('the run band replaces the composer and the summary card follows, also after a view reload', () => {
  const view = composer(), { $ } = view
  const run = { state: 'working', status: working }
  view.render({ run })
  assert.deepEqual([$('#composer').hidden, $('#runBand').hidden, $('#runSummary').hidden], [true, false, true])
  assert.match($('#runStatus').textContent, /^Yammy · until .+ · saved 2 · held 1 · #4 T001 review$/)
  $('#runStop').onclick()
  assert.deepEqual(JSON.parse(JSON.stringify(view.sent.at(-1))), { type: 'stopRun', generation: 1 })
  view.type('hello')
  view.enter()
  assert.deepEqual(view.requests(), [])
  assert.match($('#notice').textContent, /Yammy is still working/)
  view.render({ run: { state: 'working', status: null } })
  assert.equal($('#runStatus').textContent, 'Yammy · working')

  let opened = 0
  $('#galleryTab').onclick = () => opened++
  const ended = { state: 'ended', summary: { saved: ['Faster start', ''], held: 1, unavailable: false } }
  view.render({ run: ended })
  assert.deepEqual([$('#composer').hidden, $('#runBand').hidden, $('#runSummary').hidden], [false, true, false])
  const card = $('#runSummary')
  assert.match(content(card), /Saved candidates: 2 Faster start Untitled candidate Held: 1 Open Choices$/)
  card.children.at(-1).children[0].click()
  assert.equal(opened, 1)
  view.enter()
  assert.deepEqual(view.requests(), ['hello'])

  for (const [state, shown] of [[run, '#runBand'], [ended, '#runSummary']]) {
    const reloaded = composer()
    reloaded.render({ run: state })
    assert.equal(reloaded.$(shown).hidden, false, shown)
  }
  view.render({ run: null })
  assert.deepEqual([card.hidden, $('#runBand').hidden, card.children.length], [true, true, 0])
})

const options = ['Keep the draft', 'Start over']
const marks = messages => messages.map(({ text, passed }) => text + (passed ? passed.read ? ' (read)' : ' (passed)' : ''))

test('the host checks the options again and shows refused ones as a plain list, live and from the history', async () => {
  const c = await waitingController()
  const ask = choices => {
    c.emit({ type: 'start', text: 'ask', speaker: 'claude' })
    c.emit({ type: 'answer', text: 'Which one?', choices })
    return c.current().messages.at(-1)
  }
  assert.deepEqual(ask(options), { who: 'claude', text: 'Which one?', error: false, choices: options })
  assert.equal(ask(undefined).choices, undefined)
  for (const bad of [['one'], Array(7).fill('x'), ['a', '/clear'], ['a', 'x'.repeat(81)], ['a', 'b\u202e'], ['a', 'b\nc'], ['a', 3], ['a', '```']]) {
    const message = ask(bad)
    assert.equal(message.choices, undefined, JSON.stringify(bad))
    assert.ok(message.text.startsWith('Which one?\n\n- '), message.text)
  }
  c.emit({ type: 'start', text: 'ask', speaker: 'claude' })
  c.emit({ type: 'answer', text: '', choices: options })
  assert.deepEqual(c.current().messages.at(-1).choices, options)
  // The mark of a question that takes several stays with checked options only.
  const some = several => {
    c.emit({ type: 'start', text: 'ask', speaker: 'claude' })
    c.emit({ type: 'answer', text: 'Which ones?', choices: options, several })
    return c.current().messages.at(-1).several
  }
  assert.deepEqual([some(true), some(false), some('yes')], [true, undefined, undefined])
  c.emit({ type: 'start', text: 'ask', speaker: 'claude' })
  c.emit({ type: 'answer', text: 'Which ones?', choices: ['a', '/clear'], several: true })
  assert.equal('several' in c.current().messages.at(-1), false)

  await c.send('new')
  c.emit({ type: 'ready', provider: 'claude', history: true, conversation: first })
  c.emit({ type: 'history', conversation: first, conversations: [], messages: [
    { who: 'claude', text: 'Which one?', choices: options }, { who: 'user', text: 'Start over', choices: options },
    { who: 'claude', text: 'Which ones?', choices: options, several: true },
    { who: 'claude', text: 'And now?', choices: ['a', '/clear'] }] })
  assert.deepEqual(c.current().messages, [
    { who: 'claude', text: 'Which one?', error: false, choices: options }, { who: 'user', text: 'Start over', error: false },
    { who: 'claude', text: 'Which ones?', error: false, choices: options, several: true },
    { who: 'claude', text: 'And now?\n\n- a\n- /clear', error: false }])
  c.chat.dispose()
})

test('a GUSTA without the check of the options gets them as a plain list', () => {
  const states = [], { splitChoices, ...older } = protocol
  let emit
  const chat = host.chatController({ vscode: { workspace: { workspaceFolders: [local], isTrusted: true } }, protocol: older, refresh() {},
    post: event => states.push(event), connect: ({ receive }) => { emit = receive; return { send() {}, dispose() {} } } })
  chat.newChat()
  emit({ type: 'answer', text: 'Which one?', choices: options })
  assert.deepEqual(states.at(-1).messages.map(({ text, choices }) => [text, choices]), [['Which one?\n\n- Keep the draft\n- Start over', undefined]])
  chat.dispose()
})

test('the host marks a passed message, then as read, and lets a returned one wait ahead of the others', async () => {
  const c = await waitingController()
  c.emit({ type: 'start', text: 'question', speaker: 'claude' })
  const third = first.replace(/1$/, '3')
  c.emit({ type: 'passed', id: first, text: 'one' })
  c.emit({ type: 'passed', id: second, text: 'two' })
  for (const bad of [{ id: 'x', text: 'no id' }, { id: third, read: true }, { id: third, text: 'x'.repeat(24001) }]) c.emit({ type: 'passed', ...bad })
  assert.deepEqual(marks(c.current().messages), ['question', 'one (passed)', 'two (passed)'])
  c.emit({ type: 'passed', id: first, read: true })
  assert.deepEqual(marks(c.current().messages), ['question', 'one (read)', 'two (passed)'])
  c.emit({ type: 'waiting', id: third, text: 'three' })
  c.emit({ type: 'passed', id: second, returned: true })
  c.emit({ type: 'waiting', id: second, text: 'two' })
  c.emit({ type: 'answer', text: 'done' })
  assert.deepEqual(marks(c.current().messages), ['question', 'one', 'done'])
  assert.deepEqual(c.current().waiting.map(entry => entry.text), ['two', 'three'])

  c.emit({ type: 'start', text: 'next', speaker: 'claude' })
  c.emit({ type: 'passed', id: first, text: 'read' })
  c.emit({ type: 'passed', id: first, read: true })
  c.emit({ type: 'passed', id: second, text: 'unread' })
  c.emit({ type: 'fatal', text: 'gone' })
  assert.deepEqual(marks(c.current().messages), ['question', 'one', 'done', 'next', 'read'])
  c.chat.dispose()
})

const optionButtons = view => view.$('#thread').children.flatMap(row => row.children)
  .filter(child => child.className === 'options').flatMap(box => box.children)

test('an option button sends its text beside the draft, only in a free conversation', () => {
  const view = composer()
  const asked = { canWait: true, revision: 1, messages: [{ who: 'claude', text: 'Which one?', choices: options }] }
  const pressable = extra => {
    view.render({ ...asked, ...extra })
    return optionButtons(view).map(button => !button.disabled)
  }
  assert.deepEqual(pressable(), [true, true])
  for (const extra of [{ active: true }, { connection: 'offline' }, { approval: { id: 'held', preview: 'plan' } },
    { waiting: [{ id: first, text: 'later' }] }, { canWait: false, run: { state: 'working', status: null } }]) {
    assert.deepEqual(pressable(extra), [false, false], JSON.stringify(extra))
  }
  assert.deepEqual(pressable({ run: { state: 'working', status: null } }), [true, true])
  view.type('Half a sentence')
  optionButtons(view)[1].click()
  assert.deepEqual([view.requests(), view.input.value], [['Start over'], 'Half a sentence'])
  assert.deepEqual(optionButtons(view).map(button => button.disabled), [true, true])
})

test('answered options stay without being pressable and mark the chosen one, also in a reloaded view', () => {
  const messages = [{ who: 'claude', text: 'First?', choices: options }, { who: 'user', text: 'Start over' },
    { who: 'claude', text: 'Second?', choices: ['Yes', 'No'] }, { who: 'user', text: 'Neither' }]
  const view = composer()
  view.render({ revision: 1, messages: messages.slice(0, 1) })
  for (const shown of [view, composer()]) {
    shown.render({ revision: 2, messages })
    assert.deepEqual(optionButtons(shown).map(({ textContent, className, disabled }) => [textContent, className ?? '', disabled]),
      [['Keep the draft', '', true], ['✓ Start over', 'chosen', true], ['Yes', '', true], ['No', '', true]])
    assert.equal(optionButtons(shown)[1]['aria-label'], 'Start over (chosen)')
  }
})

const sendButton = view => view.$('#thread').children.flatMap(row => row.children).find(child => child.className === 'primary')
const shownOptions = view => optionButtons(view).map(({ textContent, className, disabled }) => [textContent, className, disabled])

test('a question that takes several ticks its options and sends them with one Send, in the order of the question', () => {
  const view = composer(), three = ['Red', 'Green', 'Blue']
  const asked = { canWait: true, revision: 1, messages: [{ who: 'claude', text: 'Which ones?', choices: three, several: true }] }
  view.render(asked)
  assert.deepEqual([optionButtons(view).map(button => button.disabled), sendButton(view).disabled], [[false, false, false], true])
  optionButtons(view)[2].click()
  optionButtons(view)[0].click()
  optionButtons(view)[1].click()
  optionButtons(view)[1].click()
  assert.deepEqual(shownOptions(view), [['✓ Red', 'chosen', false], ['Green', '', false], ['✓ Blue', 'chosen', false]])
  assert.deepEqual(optionButtons(view).map(button => button['aria-pressed']), ['true', 'false', 'true'])
  assert.deepEqual([view.requests(), sendButton(view).disabled], [[], false])
  // A turn holds the options and Send. The ticks stay.
  view.render({ ...asked, active: true })
  assert.deepEqual([optionButtons(view).map(button => button.disabled), sendButton(view).disabled], [[true, true, true], true])
  view.render(asked)
  assert.equal(sendButton(view).disabled, false)
  sendButton(view).click()
  assert.deepEqual(view.requests(), ['Red\nBlue'])
  assert.deepEqual([optionButtons(view).map(button => button.disabled), sendButton(view).disabled], [[true, true, true], true])

  // Clearing the last tick disables Send again.
  const other = composer()
  other.render(asked)
  optionButtons(other)[0].click()
  optionButtons(other)[0].click()
  assert.deepEqual([sendButton(other).disabled, shownOptions(other)[0]], [true, ['Red', '', false]])

  // After the answer every option that equals a line of it is marked, and Send is gone. A reloaded view shows the same.
  const answered = [...asked.messages, { who: 'user', text: 'Blue\n Red \nPurple' }, { who: 'claude', text: 'And?', choices: three, several: true }]
  for (const shown of [view, composer()]) {
    shown.render({ revision: 2, messages: answered.slice(0, 2) })
    assert.deepEqual(shownOptions(shown), [['✓ Red', 'chosen', true], ['Green', '', true], ['✓ Blue', 'chosen', true]])
    assert.equal(sendButton(shown), undefined)
    // A new question starts with none ticked.
    shown.render({ canWait: true, revision: 3, messages: answered })
    assert.deepEqual([shownOptions(shown).slice(3), sendButton(shown).disabled], [[['Red', '', false], ['Green', '', false], ['Blue', '', false]], true])
  }
  // A question that takes one marks only a whole answer.
  const one = composer()
  one.render({ revision: 1, messages: [{ who: 'claude', text: 'Which?', choices: three }, { who: 'user', text: 'Red\nBlue' }] })
  assert.deepEqual([shownOptions(one).map(([text]) => text), sendButton(one)], [three, undefined])
})

test('a passed message shows its mark without a withdraw button and counts toward the limit until it is read', () => {
  const view = composer()
  const turn = (read, revision) => view.render({ canWait: true, active: true, partial: '', revision,
    messages: [{ who: 'user', text: 'question' }, { who: 'user', text: 'x'.repeat(23999), passed: { id: first, read } }] })
  const mark = () => view.$('#thread').children[1].children.at(-1).textContent
  turn(false, 1)
  assert.equal(mark(), 'Passed on')
  assert.equal(view.$('#thread').children[1].children.length, 2)
  view.type('more')
  view.enter()
  assert.deepEqual([view.requests(), view.input.value], [[], 'more'])
  turn(true, 2)
  assert.equal(mark(), 'Read')
  view.enter()
  assert.deepEqual(view.requests(), ['more'])
})

test('saved messages keep their author, and a refused take-over gives the message back (ARCH-51)', async () => {
  const c = controller()
  await c.send('ready')
  const engine = c.handlers[0], restored = () => c.states.filter(event => event.type === 'restore').map(({ text, images }) => ({ text, images }))
  const conversation = '123e4567-e89b-42d3-a456-426614174000'
  engine({ type: 'ready', provider: 'claude', history: true, conversation, waiting: true })
  engine({ type: 'history', conversation, conversations: [], messages: [{ who: 'user', text: 'Planned', author: 'planner' }, { who: 'user', text: 'Asked', author: 'server' }, { who: 'user', text: 'Mine' }] })
  assert.deepEqual(c.current().messages.map(({ author }) => author), ['planner', 'server', undefined])

  const refused = () => engine({ type: 'answer', text: 'Not sent', error: true, failure: { kind: 'take-over' } })
  await c.send('submit', { text: 'Stop there' })
  engine({ type: 'start', text: 'Stop there', speaker: 'claude' })
  refused()
  assert.deepEqual(restored(), [{ text: 'Stop there', images: [] }])

  // Waiting messages that start the next turn come back together.
  const ids = ['223e4567-e89b-42d3-a456-426614174000', '323e4567-e89b-42d3-a456-426614174000']
  for (const [index, id] of ids.entries()) engine({ type: 'waiting', id, text: 'Waited ' + index })
  for (const id of ids) engine({ type: 'waiting', id, delivered: true })
  engine({ type: 'start', text: 'Waited 0\n\nWaited 1', speaker: 'claude' })
  refused()
  assert.equal(restored().at(-1).text, 'Waited 0\n\nWaited 1')
  engine({ type: 'start', text: '/approve', speaker: null })
  engine({ type: 'answer', text: 'Failed', error: true })
  assert.equal(restored().length, 2)
  // A message refused during a turn comes back also without images.
  engine({ type: 'waiting', id: ids[0], text: 'Kept back' })
  engine({ type: 'waiting', id: ids[0], withdrawn: true, refused: true })
  assert.deepEqual(restored().at(-1), { text: 'Kept back', images: [] })
  assert.equal(restored().length, 3)
})
