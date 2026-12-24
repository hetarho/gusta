import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { skillBody } from '../src/agent-adapter.mjs'
import { accounts, addAccount } from '../src/accounts.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { openConversation } from '../src/conversations.mjs'
import { embeddedChat } from '../src/embedded-chat.mjs'
import { CONTRACT, hyperStateDir } from '../src/hyper-contract.mjs'
import { limitsFile, readLimits, recordLimit, recordUsage } from '../src/provider-limits.mjs'
import { readSetup } from '../src/chat-setup.mjs'
import { globalSettingsFile, readSettings } from '../src/settings.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { createJournal } from '../src/hyper-journal.mjs'
import { create, lobbyProvider, routes } from '../src/hyper-lobby.mjs'
import { claudeLine, fakeCoordinator } from './helpers/fake-coordinator.mjs'

const role = skillBody(await readFile(new URL('../skills/gusta-hyper/SKILL.md', import.meta.url), 'utf8')).trimEnd()
const ready = (...names) => names.map(tool => ({ tool, available: true, usage: null }))
const setup = { policy: { tools: ['claude', 'codex', 'agy'], switchAt: 90 }, tools: ready('claude', 'codex', 'agy') }

async function lobby(t, deps = {}) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-lobby-')))
  const saved = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME'].map(key => [key, process.env[key]])
  for (const [key] of saved) process.env[key] = path.join(temporary, key)
  const root = path.join(temporary, 'projects')
  await mkdir(root)
  const frames = []
  const context = { root, env: process.env, services: {}, deps: { readSetup: async () => setup, accountSignIn: async () => true, ...deps },
    journal: { append: (stream, kind, data) => frames.push({ stream, kind, data }), since: () => frames } }
  t.after(async () => {
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    await rm(temporary, { recursive: true, force: true })
  })
  function start(env = process.env) {
    const service = create({ ...context, env })
    t.after(() => service.dispose())
    const mounted = name => {
      const { method, path } = CONTRACT.routes[name]
      const route = routes(context, service).find(entry => entry.path === path)
      assert.equal(route.method, method)
      return body => route.handler({ body })
    }
    return { service, post: mounted('lobbyFrame'), startOver: mounted('newLobbyConversation') }
  }
  return { root, frames, start }
}

// Sends a message to the real engine and waits for its answer.
async function ask(frames, post, text) {
  const answers = () => frames.filter(({ data }) => data.type === 'answer').map(({ data }) => data)
  const count = answers().length
  await post({ type: 'send', text })
  for (let attempt = 0; answers().length === count; attempt++) {
    assert.ok(attempt < 400, 'no answer')
    await delay(25)
  }
  assert.equal(answers().at(-1).error, false, answers().at(-1).text)
}

// An engine that reports the conversation it is on, as the real one does: an id the store lacks gets another one.
function fakeEngine(saved = []) {
  const opened = [], received = []
  let disposals = 0, emit
  return { opened, received, disposals: () => disposals, answer: () => emit({ type: 'answer', text: 'done' }),
    async editorChat(options) {
      ({ emit } = options)
      const conversation = saved.includes(options.conversation) ? options.conversation : `blank-${opened.length}`
      opened.push(options.conversation)
      emit({ type: 'ready', provider: 'claude', images: { count: 2 }, conversation })
      emit({ type: 'history', conversation, messages: [] })
      return { dispose() { disposals++ }, async receive(frame) {
        received.push(frame)
        if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
      } }
    } }
}

test('a posted frame reaches one engine with the hyper role on the root folder, and its frames go to stream lobby', async t => {
  const opened = [], received = []
  const engine = async options => {
    opened.push(options)
    let working = false
    return { dispose() {}, async receive(frame) {
      received.push(frame)
      if (frame.type === 'send' && working) options.emit({ type: 'waiting', id: 'w1', text: frame.text })
      else if (frame.type === 'send') { working = true; options.emit({ type: 'start', text: frame.text }) }
      if (frame.type === 'interrupt') { working = false; options.emit({ type: 'answer', text: 'done' }) }
    } }
  }
  const { root, frames, start } = await lobby(t, { editorChat: engine })
  const { post } = start({ PATH: 'x', GUSTA_ORCHESTRATOR: 'claude', GUSTA_ROLE: 'worker', GUSTA_VIBE_UNIT: '1', GUSTA_HYPER: '1' })
  const send = { type: 'send', text: 'hello' }
  // Two messages at once: the engine starts a turn with one and keeps the other waiting.
  await Promise.all([post(send), post(send)])
  await post({ type: 'withdraw', id: 'w1' })
  await post({ type: 'interrupt' })
  await post(send)
  assert.equal(opened.length, 1)
  const { targetRoot, env, provider, access, accepts, instructions } = opened[0]
  assert.deepEqual(accepts, ['choices', 'passed', 'model'])
  assert.deepEqual({ targetRoot, env, provider, access }, { targetRoot: root, env: { PATH: 'x' }, provider: 'claude', access: 'bypass' })
  assert.equal(instructions.trimEnd(), role)
  assert.deepEqual(received.map(({ type }) => type), ['send', 'send', 'withdraw', 'interrupt', 'send'])
  assert.deepEqual(frames.map(({ stream, kind, data }) => [stream, kind, data.type]),
    ['start', 'waiting', 'answer', 'start'].map(type => ['lobby', 'frame', type]))
  for (const frame of [undefined, { type: 'open' }, { type: 'close' }, { type: 'saveSetup', yammyLevel: 'design' }]) {
    await assert.rejects(post(frame), { statusCode: 400 })
  }
})

test('the lobby opens with access to commands whatever permission-mode says', async t => {
  const opened = []
  const { start } = await lobby(t, { editorChat: async options => { opened.push(options.access); return { dispose() {}, async receive() {} } } })
  await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
  await writeFile(globalSettingsFile(), '# SETTINGS\n\n- permission-mode: acceptEdits\n')
  assert.equal((await readSettings({ root: os.tmpdir() })).values['permission-mode'], 'acceptEdits')
  await start().post({ type: 'models' })
  assert.deepEqual(opened, ['bypass'])
})

test('the administrator gets a message only while the lobby is free', async t => {
  const received = []
  let emit, starts = true
  const { start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    return { dispose() {}, async receive(frame) { received.push(frame); if (starts && frame.type === 'send') emit({ type: 'start', text: frame.text }) } }
  } })
  const { service, post } = start()
  const answer = () => emit({ type: 'answer', text: 'done' })
  assert.equal(await service.administer('one'), true)
  assert.deepEqual(received, [{ type: 'send', text: 'one' }])
  assert.equal(await service.administer('two'), false)
  // The owner's message is forwarded to wait. The open turn stays the server's.
  await post({ type: 'send', text: 'meanwhile' })
  assert.equal(service.turn(), null)
  answer()
  // Images that wait for the owner's message are not taken by another one.
  await post({ type: 'attach', index: 0 })
  assert.equal(await service.administer('two'), false)
  await post({ type: 'send', text: 'owner', images: 1 })
  answer()
  starts = false
  assert.equal(await service.administer('two'), false)
  starts = true
  assert.equal(await service.administer('three'), true)
  answer()
  service.dispose()
  assert.equal(await service.administer('four'), false)
  assert.deepEqual(received.map(({ type, text }) => text ?? type), ['one', 'meanwhile', 'attach', 'owner', 'two', 'three'])
})

test('the caller of administer hears once how that turn ended', async t => {
  let emit
  const { start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    return { dispose() {}, async receive(frame) { if (frame.type === 'send') emit({ type: 'start', text: frame.text }) } }
  } })
  const { service, post } = start()
  const heard = []
  for (const [name, end] of [['ok', { type: 'answer', text: 'done' }], ['failed', { type: 'answer', text: 'x', error: true }], ['broken', { type: 'fatal', text: 'x' }]]) {
    assert.equal(await service.administer(name, ok => heard.push([name, ok])), true)
    emit(end)
  }
  // The owner's turn is not the caller's.
  await post({ type: 'send', text: 'owner' })
  emit({ type: 'answer', text: 'x', error: true })
  assert.deepEqual(heard, [['ok', true], ['failed', false], ['broken', false]])
})

test('a turn is open for memory only from the owner\'s own message to its answer', async t => {
  let emit, takes = true
  const { frames, start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    return { dispose() {}, async receive(frame) {
      if (takes && ['send', 'decision'].includes(frame.type)) emit({ type: 'start', text: frame.text })
    } }
  } })
  const { service, post } = start()
  const answer = () => emit({ type: 'answer', text: 'done' })
  assert.equal(service.turn(), null)
  await post({ type: 'send', text: 'hello' })
  assert.deepEqual(service.turn(), { id: frames.length })
  assert.equal(frames.at(-1).data.text, 'hello')
  answer()
  assert.equal(service.turn(), null)
  // A rights request the server carries out is not the owner's turn, even after a message the engine dropped.
  takes = false
  await post({ type: 'send', text: 'dropped' })
  await delay(0)
  takes = true
  assert.equal(await service.administer('Approved rights request'), true)
  assert.equal(service.turn(), null)
  answer()
  await post({ type: 'decision', id: 'a', approve: true })
  await delay(0)
  assert.equal(service.turn(), null)
})

test('the lobby is answering from the arrival of a message to its answer', async t => {
  let emit, open, takes = true
  const opened = new Promise(resolve => { open = resolve })
  const { start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    await opened
    return { dispose() {}, async receive(frame) {
      if (frame.type !== 'send' || !takes) return
      await delay(10)
      emit({ type: 'start', text: frame.text })
    } }
  } })
  const { service, post } = start()
  const answer = () => emit({ type: 'answer', text: 'done' })
  assert.equal(service.answering(), false)
  const models = post({ type: 'models' })
  await delay(0)
  assert.equal(service.answering(), false)
  const sent = post({ type: 'send', text: 'hello' })
  await delay(0)
  assert.equal(service.answering(), true, 'the engine opens')
  open()
  await Promise.all([models, sent])
  assert.equal(service.answering(), true, 'the engine has the message')
  await delay(30)
  assert.equal(service.answering(), true, 'the turn runs')
  answer()
  assert.equal(service.answering(), false)
  // A message the engine drops starts no turn.
  takes = false
  await post({ type: 'send', text: 'dropped' })
  await delay(0)
  assert.equal(service.answering(), false)
  takes = true
  assert.equal(await service.administer('Approved rights request'), true)
  assert.equal(service.answering(), true)
  answer()
  assert.equal(service.answering(), false)
})

test('a turn that starts with waiting messages is the owner\'s own', async t => {
  let emit
  const { frames, start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    return { dispose() {}, async receive() {} }
  } })
  const { service } = start()
  assert.equal(await service.administer('work'), false)
  emit({ type: 'start', text: 'server work' })
  assert.equal(service.turn(), null)
  emit({ type: 'waiting', id: 'w1', text: 'hello' })
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'waiting', id: 'w1', delivered: true })
  emit({ type: 'start', text: 'hello' })
  assert.deepEqual(service.turn(), { id: frames.length })
  emit({ type: 'answer', text: 'done' })
  // A message passed into a turn of the server comes back unread and waits.
  emit({ type: 'start', text: 'more server work' })
  emit({ type: 'passed', id: 'p1', text: 'also this' })
  assert.equal(service.turn(), null)
  emit({ type: 'passed', id: 'p1', returned: true })
  emit({ type: 'waiting', id: 'p1', text: 'also this' })
  emit({ type: 'answer', text: 'stopped', error: true })
  emit({ type: 'waiting', id: 'p1', delivered: true })
  emit({ type: 'start', text: 'also this' })
  assert.deepEqual(service.turn(), { id: frames.length })
})

test('a failed opening is reported on the stream and tried again', async t => {
  let attempts = 0
  const { frames, start } = await lobby(t, { editorChat: async () => {
    if (!attempts++) throw new Error('no tool')
    return { dispose() {}, async receive() {} }
  } })
  const { post } = start()
  await assert.rejects(post({ type: 'models' }), /no tool/)
  assert.deepEqual(frames.map(({ data }) => data), [{ type: 'fatal', text: 'no tool' }])
  await post({ type: 'models' })
  assert.equal(attempts, 2)
})

test('the orchestrator setting picks the tool within the agents policy, the ready tools and the switch rule', () => {
  const pick = (configured, { tools = setup.tools, policy = {} } = {}) => lobbyProvider(configured, { tools, policy: { ...setup.policy, ...policy } })
  assert.equal(pick('off'), 'claude')
  assert.equal(pick('codex'), 'codex')
  assert.equal(pick('codex', { policy: { tools: ['agy', 'claude'] } }), 'agy')
  assert.equal(pick('codex', { tools: ready('agy') }), 'agy')
  assert.equal(pick('off', { tools: [] }), 'claude')
})

test('a tool past the switch rule goes behind the others, with usage as the setup reads it', async () => {
  const probe = { installed: true, loggedIn: true }
  async function pick(percent, route = {}) {
    const limits = { usage: { claude: { percent, at: new Date().toISOString(), resetAt: new Date(Date.now() + 3600000).toISOString() } } }
    const { policy, tools } = await readSetup({ root: '/', env: {} }, {
      settings: async () => ({ settings: [], values: {} }),
      inspect: async () => ({ providers: ['claude', 'codex'].map(provider => ({ provider, compatible: true })) }),
      catalog: async () => buildCatalog({ claude: probe, codex: probe }, null, { limits }),
    })
    assert.equal(tools[0].usage.percent, percent)
    return lobbyProvider('claude', { tools, policy: { ...policy, ...route } })
  }
  assert.equal(await pick(89), 'claude')
  assert.equal(await pick(99), 'codex')
  assert.equal(await pick(99, { switchAt: null }), 'claude')
})

test('the real engine opens on a folder that is not a Git repository, gives the role once and keeps the conversation', async t => {
  const { root, frames, start } = await lobby(t)
  const { env, calls } = await fakeCoordinator(root, 'claude')
  const { post } = start(env)
  await ask(frames, post, 'add login to shop')
  await ask(frames, post, '/gusta-yammy shop')
  const [first, second] = await calls()
  assert.ok(first.prompt.startsWith(role))
  assert.doesNotMatch(first.prompt, /You coordinate GUSTA inside a chat|GUSTA_CHAT_PROGRESS|hyper preview start/)
  assert.equal(first.args[first.args.indexOf('--permission-mode') + 1], 'bypassPermissions')
  assert.equal(second.prompt, 'User: /gusta-yammy shop')
  assert.ok(second.args.includes('--resume'))
})

test('a new conversation empties the lobby without opening an engine, and the next message opens another one', async t => {
  const engine = fakeEngine()
  const { frames, start } = await lobby(t, { editorChat: engine.editorChat, agentCatalog: () => assert.fail('an account was selected') })
  const { service, post, startOver } = start()
  await startOver()
  assert.deepEqual(frames.splice(0).map(({ stream, kind, data }) => [stream, kind, data]),
    [['lobby', 'frame', { type: 'ready' }], ['lobby', 'frame', { type: 'history', messages: [] }]])
  assert.equal(engine.opened.length, 0)
  await post({ type: 'send', text: 'one' })
  engine.answer()
  const count = frames.length
  assert.equal(await startOver(), undefined)
  assert.deepEqual(frames.slice(count).map(({ data }) => data),
    [{ type: 'ready', provider: 'claude', images: { count: 2 } }, { type: 'history', messages: [] }])
  assert.deepEqual([engine.opened.length, engine.disposals(), engine.received.length], [1, 1, 1])
  await post({ type: 'send', text: 'two' })
  assert.equal(engine.opened.length, 2)
  assert.ok(engine.opened[1])
  assert.notEqual(engine.opened[1], 'blank-0')
  engine.answer()
  await startOver()
  assert.equal(await service.administer('work'), true)
  assert.equal(engine.opened.length, 3)
  assert.equal(service.turn(), null)
  assert.deepEqual(engine.received.map(({ text }) => text), ['one', 'two', 'work'])
})

test('no new conversation starts while a turn runs or images wait for their message', async t => {
  const engine = fakeEngine()
  const { frames, start } = await lobby(t, { editorChat: engine.editorChat })
  const { service, post, startOver } = start()
  const file = path.join(hyperStateDir(process.env), 'lobby', 'conversation.json')
  async function refused(reason) {
    const count = frames.length, stored = await readFile(file, 'utf8')
    await assert.rejects(startOver(), error => {
      assert.deepEqual([error.statusCode, error.data], [409, { state: 'working' }])
      assert.match(error.message, reason)
      return true
    })
    assert.deepEqual([frames.length, engine.disposals(), await readFile(file, 'utf8')], [count, 0, stored])
  }
  await setUiLanguage('en')
  await post({ type: 'send', text: 'owner' })
  await refused(/^The lobby is answering/)
  engine.answer()
  await setUiLanguage('ko')
  assert.equal(await service.administer('work'), true)
  await refused(/^로비가 메시지에 답하고/)
  engine.answer()
  await post({ type: 'attach', index: 0 })
  await refused(/./)
  await post({ type: 'send', text: 'owner', images: 1 })
  engine.answer()
  await startOver()
  assert.equal(engine.disposals(), 1)
})

test('a message sent together with a new conversation is never lost', async t => {
  for (const order of ['message first', 'new conversation first']) {
    const engine = fakeEngine()
    const { start } = await lobby(t, { editorChat: engine.editorChat })
    const { post, startOver } = start()
    await post({ type: 'models' })
    const calls = [() => post({ type: 'send', text: 'hello' }), startOver]
    if (order !== 'message first') calls.reverse()
    const results = await Promise.allSettled(calls.map(call => call()))
    const [message, fresh] = order === 'message first' ? results : results.reverse()
    assert.equal(message.status, 'fulfilled', order)
    // Either the message took the earlier engine and the new conversation was refused, or it opened the next one.
    assert.equal(engine.received.filter(({ type }) => type === 'send').length, 1, order)
    assert.deepEqual([engine.opened.length, engine.disposals()], fresh.status === 'fulfilled' ? [2, 1] : [1, 0], order)
  }
})

test('a restarted server stays on the new conversation, before and after its first message', async t => {
  const engine = fakeEngine(['blank-1'])
  const { start } = await lobby(t, { editorChat: engine.editorChat })
  const first = start()
  await first.post({ type: 'send', text: 'one' })
  engine.answer()
  await first.startOver()
  first.service.dispose()
  const second = start()
  await second.post({ type: 'send', text: 'two' })
  engine.answer()
  second.service.dispose()
  await start().post({ type: 'send', text: 'three' })
  const [before, unsaved, saved] = engine.opened
  assert.equal(before, undefined)
  assert.match(unsaved, /^[0-9a-f-]{36}$/)
  assert.equal(saved, 'blank-1')
})

test('the real engine carries nothing into a new conversation and keeps the earlier one in the store', async t => {
  const { root, frames, start } = await lobby(t)
  const { env, calls } = await fakeCoordinator(root, 'claude')
  const first = start(env)
  const conversations = () => frames.filter(({ data }) => data.type === 'ready' && data.conversation).map(({ data }) => data.conversation)
  await ask(frames, first.post, 'add login to shop')
  await first.startOver()
  assert.equal((await calls()).length, 1)
  await ask(frames, first.post, 'what is running')
  const [earlier, current] = conversations()
  assert.notEqual(current, earlier)
  const [, fresh] = await calls()
  assert.ok(fresh.prompt.startsWith(role))
  assert.ok(!fresh.args.includes('--resume'))
  assert.doesNotMatch(fresh.prompt, /add login to shop|Prior conversation/)
  const texts = async id => (await (await openConversation(root, id)).snapshot()).messages.filter(({ who }) => who === 'user').map(({ text }) => text)
  assert.deepEqual(await texts(earlier), ['add login to shop'])
  assert.deepEqual(await texts(current), ['what is running'])
  first.service.dispose()
  await ask(frames, start(env).post, 'and now')
  assert.equal(conversations().at(-1), current)
  assert.deepEqual(await texts(current), ['what is running', 'and now'])
})

test('lobby uses the newest project observation and an unobserved tool stays eligible', async t => {
  const now = Date.now(), opened = []
  const { root } = await lobby(t)
  const projects = [{ root: path.join(root, 'older') }, { root: path.join(root, 'newer') }]
  for (const [{ root: project }, percent, at] of [[projects[0], 10, now - 1000], [projects[1], 95, now]]) {
    await mkdir(project)
    await writeFile(path.join(project, 'limits.json'), JSON.stringify({
      schemaVersion: 1, entries: [], usage: { 'claude/default': { percent, at: new Date(at).toISOString() } },
    }))
  }
  const service = create({
    root, clock: () => now, journal: { append() {}, since: () => [] }, services: { projects: { list: async () => projects } },
    deps: { limitsRuntime: async root => root, readSetup: async () => setup,
      editorChat: async ({ provider }) => { opened.push(provider); return { async receive() {}, dispose() {} } } },
  })
  t.after(() => service.dispose())
  await service.receive({ type: 'send', text: 'hello' })
  assert.deepEqual(opened, ['codex'])
})

test('lobby starts a fresh native session with saved history when its account switches', async t => {
  const { root } = await lobby(t)
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await addAccount('claude', 'backup')
  let percent = 10, catalogs = 0
  let answer
  const answered = () => new Promise(resolve => { answer = resolve })
  const service = create({
    root, env,
    journal: { append(stream, kind, data) { if (data.type === 'answer') answer(data) }, since: () => [] },
    services: { projects: { list: async () => [{ root }] } },
    deps: {
      limitsRuntime: async () => root,
      readLimits: async () => ({ entries: [], usage: { 'claude/default': { percent, at: new Date().toISOString() } } }),
      readSetup: async () => setup,
      agentCatalog: async () => { catalogs++; return buildCatalog({
        claude: { installed: true, loggedIn: true, accounts: [{ label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true }] },
      }) },
    },
  })
  t.after(() => service.dispose())
  for (const text of ['first turn', 'second turn', 'third turn']) {
    const done = answered()
    await service.receive({ type: 'send', text })
    assert.equal((await done).error, false)
    percent = 95
  }
  assert.equal(catalogs, 1)
  const [first, second, third] = await calls()
  assert.ok(!first.args.includes('--resume'))
  assert.ok(!second.args.includes('--resume'))
  assert.match(second.prompt, /Prior conversation.*first turn/)
  assert.ok(third.args.includes('--resume'))
  assert.equal(third.prompt, 'User: third turn')
})

test('lobby records a provider limit in its own state and routes around it after restart', { timeout: 5000 }, async t => {
  const { root } = await lobby(t)
  const backup = await addAccount('claude', 'backup')
  const bin = path.join(root, 'bin'), project = path.join(root, 'project')
  await mkdir(bin)
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CLAUDE_CONFIG_DIR: '/fixture/owner' }
  await recordUsage(project, { tool: 'claude', percent: 15, at: '2020-01-01T00:00:00.000Z' })
  const original = await readFile(limitsFile(project), 'utf8')
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
${claudeLine}
if (process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(backup.dir)}) {
  console.log(JSON.stringify({ type:'result', subtype:'success', session_id:'fixture', result:'backup answered' }))
} else {
  console.log(JSON.stringify({ type:'rate_limit_event', rate_limit_info:{status:'rejected',rateLimitType:'five_hour',unifiedWindows:{five_hour:{utilization:1}}} }))
  process.exitCode = 1
}
`, { mode: 0o755 })
  let answer
  const context = {
    root, env, services: { projects: { list: async () => [{ root: project }] } },
    journal: { append(stream, kind, data) { if (data.type === 'answer') answer(data) }, since: () => [] },
    deps: {
      limitsRuntime: async directory => directory,
      agentCatalog: async () => buildCatalog({ claude: { installed: true, loggedIn: true, accounts: [
        { label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true },
      ] } }),
    },
  }
  async function turn() {
    const service = create(context)
    try {
      const finished = new Promise(resolve => { answer = resolve })
      await service.receive({ type: 'send', text: 'Go' })
      return await finished
    } finally { service.dispose() }
  }
  assert.equal((await turn()).error, true)
  const stored = await readLimits(path.join(hyperStateDir(env), 'lobby'))
  assert.deepEqual(stored.entries.map(({ tool, account, reason }) => [tool, account, reason]), [['claude', 'default', 'usage-limit']])
  assert.equal(stored.usage['claude/default'].percent, 100)
  assert.equal((await turn()).text, 'backup answered')
  assert.equal(await readFile(limitsFile(project), 'utf8'), original)
})

function accountTurn(t, kind, { root, env, directory }, agentCatalog) {
  if (kind === 'room') {
    const chat = embeddedChat({ root, env, orchestrator: 'claude', limitsDirectory: directory })
    return () => chat.turn('Go', new AbortController().signal)
  }
  let answer
  const service = create({
    root, env,
    journal: { append(stream, event, data) { if (data.type === 'answer' || data.type === 'fatal') answer(data) }, since: () => [] },
    deps: { readSetup: async () => setup, agentCatalog },
  })
  t.after(() => service.dispose())
  return async () => {
    const finished = new Promise(resolve => { answer = resolve })
    await service.receive({ type: 'send', text: 'Go' })
    const result = await finished
    if (result.error || result.type === 'fatal') throw new Error(result.text)
    return result.text
  }
}

test('fixed room chat applies family limits to the selected model and leaves family-only refusals to the CLI', async t => {
  const { root } = await lobby(t)
  const backup = await addAccount('claude', 'backup')
  const directory = path.join(root, 'limits')
  const bin = path.join(root, 'bin')
  await mkdir(bin)
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CLAUDE_CONFIG_DIR: '/fixture/owner' }
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true }))
else {
  const account = process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(backup.dir)} ? 'backup' : 'default'
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'configured'
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture', result: account + '/' + model }))
}
`, { mode: 0o755 })
  const turn = model => embeddedChat({ root, env, orchestrator: 'claude', limitsDirectory: directory, model })
    .turn('Go', new AbortController().signal)
  const limit = (account, family) => recordLimit(directory, { kind: 'usage-limit', tool: 'claude', account, family })

  await limit('default', 'opus')
  assert.equal(await turn('sonnet'), 'default/sonnet')
  assert.equal(await turn('opus'), 'backup/opus')
  // A choice that is asked for at each turn counts as the selected model too.
  const chosen = embeddedChat({ root, env, orchestrator: 'claude', limitsDirectory: directory, modelChoice: async () => ({ claude: 'opus', codex: 'model-c' }) })
  assert.equal(await chosen.turn('Go', new AbortController().signal), 'backup/opus')
  await limit('backup', 'opus')
  assert.equal(await turn('opus'), 'default/opus')
  assert.equal(await turn(), 'default/configured')
  await limit('default')
  assert.equal(await turn(), 'backup/configured')
  await limit('backup')
  await assert.rejects(turn(), /No account is available/)
})

test('a changed model alone goes on in the same coordinator, a changed tool or account opens a new one', async t => {
  const { root } = await lobby(t)
  await addAccount('claude', 'backup')
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  let route = { tool: 'claude' }, choice = null, asked = 0
  const offered = []
  const chat = embeddedChat({ root, env, orchestrator: 'claude', lobby: true, limitsDirectory: path.join(root, 'limits'), instructions: 'Role.',
    selectRoute: async (failed, models) => { offered.push(models); return route }, modelChoice: async () => { asked++; return { claude: choice, codex: 'model-c' } } })
  async function turn(next, model) {
    route = next
    choice = model
    await chat.turn('Go', new AbortController().signal)
    const { tool, args, prompt } = (await calls()).at(-1)
    return [tool, args.includes('--model') ? args[args.indexOf('--model') + 1] : null, args.includes('--resume') || args.includes('resume'), prompt.startsWith('Role.')]
  }
  assert.deepEqual(await turn({ tool: 'claude' }, null), ['claude', null, false, true])
  assert.deepEqual(await turn({ tool: 'claude' }, 'model-a'), ['claude', 'model-a', true, false])
  assert.deepEqual(await turn({ tool: 'claude', account: 'default' }, 'model-b'), ['claude', 'model-b', true, false])
  assert.deepEqual(await turn({ tool: 'claude', account: 'backup' }, 'model-b'), ['claude', 'model-b', false, true])
  assert.deepEqual(await turn({ tool: 'codex' }, 'model-c'), ['codex', 'model-c', false, true])
  assert.equal(asked, 5, 'once per turn')
  assert.deepEqual(offered[1], { claude: 'model-a', codex: 'model-c' }, 'the route gets the choices of the turn')
})

for (const kind of ['lobby', 'room']) {
  test(`${kind} rechecks sign-in between turns and routes away from authentication failures`, { timeout: 5000 }, async t => {
    const { root } = await lobby(t)
    const backup = await addAccount('claude', 'backup')
    const state = path.join(root, 'backup-status')
    const directory = path.join(hyperStateDir(process.env), 'lobby')
    const bin = path.join(root, 'bin')
    await mkdir(bin)
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CLAUDE_CONFIG_DIR: '/fixture/owner' }
    await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs')
const backup = process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(backup.dir)}
const status = fs.readFileSync(${JSON.stringify(state)}, 'utf8')
if (process.argv[2] === 'auth') {
  console.log(JSON.stringify({ loggedIn: !backup || status !== 'signed-out' }))
} else if (backup && status !== 'signed-in') {
  console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, api_error_status: 401 }))
  process.exitCode = 1
} else {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture', result: backup ? 'backup' : 'default' }))
}
`, { mode: 0o755 })

    const turn = accountTurn(t, kind, { root, env, directory }, async () => {
      const status = await readFile(state, 'utf8')
      return buildCatalog({ claude: { installed: true, loggedIn: true, accounts: [
        { label: 'default', loggedIn: true }, { label: 'backup', loggedIn: status !== 'signed-out' },
      ] } })
    })

    await writeFile(state, 'signed-out')
    assert.equal(await turn(), 'default')
    await recordUsage(directory, { tool: 'claude', percent: 95 })
    await writeFile(state, 'signed-in')
    assert.equal(await turn(), 'backup')
    // The status command still reports signed-in when the provider rejects the credential.
    await writeFile(state, 'expired')
    await assert.rejects(turn(), /could not finish/)
    assert.equal(await turn(), 'default')
    assert.equal(await turn(), 'default')
    await writeFile(state, 'signed-out')
    assert.equal(await turn(), 'default')
    await writeFile(state, 'signed-in')
    assert.equal(await turn(), 'backup')
    assert.deepEqual((await readLimits(directory)).entries, [])
  })

  test(`${kind} leaves a single default CLI usable after authentication failure with unreadable status`, { timeout: 5000 }, async t => {
    const { root } = await lobby(t)
    const state = path.join(root, 'status')
    const directory = path.join(hyperStateDir(process.env), 'lobby')
    const bin = path.join(root, 'bin')
    await mkdir(bin)
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
    await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs')
if (process.argv[2] === 'auth') console.log('{}')
else if (fs.readFileSync(${JSON.stringify(state)}, 'utf8') === 'expired') {
  console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, api_error_status: 401 }))
  process.exitCode = 1
} else {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture', result: 'default' }))
}
`, { mode: 0o755 })
    const turn = accountTurn(t, kind, { root, env, directory }, async () =>
      buildCatalog({ claude: { installed: true, loggedIn: null, accounts: [{ label: 'default', loggedIn: null }] } }))
    await writeFile(state, 'expired')
    await assert.rejects(turn(), /could not finish/)
    await assert.rejects(turn(), /could not finish/)
    await writeFile(state, 'signed-in')
    assert.equal(await turn(), 'default')
    assert.equal(await turn(), 'default')
  })
}

// Its own setting may be any family, so a limit on one family moves the turn to the other account. A model by
// difficulty (Opus here) would stay on the limited account.
for (const kind of ['lobby', 'room']) {
  test(`${kind} with several accounts runs the tool at its own setting`, { timeout: 5000 }, async t => {
    const { root } = await lobby(t)
    const backup = await addAccount('claude', 'backup')
    const directory = path.join(hyperStateDir(process.env), 'lobby')
    const bin = path.join(root, 'bin')
    await mkdir(bin)
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CLAUDE_CONFIG_DIR: '/fixture/owner' }
    await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true }))
else if (args.includes('--version')) console.log('test')
else if (args.includes('--help')) console.log("Options:\\n  --effort <level>  Effort (low, medium, high)\\n  --model <model>  Model ('sonnet', 'opus')")
else console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture',
  result: (process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(backup.dir)} ? 'backup' : 'default') + (args.some(arg => ['--model', '--effort'].includes(arg)) ? ' leveled' : '') }))
`, { mode: 0o755 })
    await recordLimit(directory, { kind: 'usage-limit', tool: 'claude', account: 'default', family: 'sonnet' })
    const turn = accountTurn(t, kind, { root, env, directory }, async () => buildCatalog({ claude: { installed: true, loggedIn: true,
      models: ['sonnet', 'opus'].map(model => ({ model, efforts: ['medium', 'high'], context: null })),
      accounts: ['default', 'backup'].map(label => ({ label, loggedIn: true })) } }))
    assert.equal(await turn(), 'backup')
  })
}

// A server that starts on the frames an earlier one left in the lobby's stream.
async function restarted(t, left, editorChat) {
  const { root } = await lobby(t)
  const journal = createJournal({ dir: path.join(root, 'events') })
  for (const frame of left) journal.append('lobby', 'frame', frame)
  const start = () => {
    const service = create({ root, env: process.env, journal, services: {}, deps: { readSetup: async () => setup, editorChat } })
    t.after(() => service.dispose())
    return service
  }
  return { start, frames: () => journal.since(0, ['lobby']).map(({ data }) => data) }
}

test('a lobby turn a stop cut ends once at the next start, says why, and the next message is a new turn', async t => {
  const engine = fakeEngine()
  const left = [{ type: 'start', text: 'one' }, { type: 'answer', text: 'done', error: false }, { type: 'start', text: 'two' }, { type: 'progress', text: 'Half' }]
  const { start, frames } = await restarted(t, left, engine.editorChat)
  start()
  const cut = { type: 'answer', error: true, cut: true, text: 'This turn was cut because the server restarted. Send a message to go on.' }
  assert.deepEqual(frames(), [...left, cut])
  const service = start()
  assert.deepEqual(frames(), [...left, cut])
  assert.equal(engine.opened.length, 0, 'no engine opens for it')
  await service.receive({ type: 'send', text: 'three' })
  assert.deepEqual(frames().at(-1), { type: 'start', text: 'three' })
  assert.ok(service.turn())
  await setUiLanguage('ko')
  start()
  assert.match(frames().at(-1).text, /서버가 재시작되어/)
})

test('the web client ends a cut turn and shows its text', { skip: !process.features.typescript }, async t => {
  const { start, frames } = await restarted(t, [{ type: 'start', text: 'one', speaker: 'claude' }, { type: 'progress', text: 'Half' }])
  const { reduceConversation } = await import('../hyper/src/chat/reduce.ts')
  const shown = () => frames().reduce((state, frame) => reduceConversation(state, frame), { messages: [], active: false, partial: '' })
  assert.equal(shown().active, true)
  start()
  const { active, turn, partial, error } = shown()
  assert.deepEqual([active, turn, partial, error], [false, undefined, '', frames().at(-1).text])
})

test('a lobby stream without an open turn gets no frame at a start', async t => {
  for (const left of [[], [{ type: 'ready' }], [{ type: 'start', text: 'one' }, { type: 'answer', text: 'done' }, { type: 'progress', text: 'late' }], [{ type: 'start', text: 'one' }, { type: 'fatal', text: 'gone' }]]) {
    const { start, frames } = await restarted(t, left)
    start()
    assert.deepEqual(frames(), left)
  }
})

test('stopping the lobby ends the agent of its turn, also one that ignores the signal', { skip: process.platform === 'win32', timeout: 20000 }, async t => {
  const { root, frames, start } = await lobby(t)
  const bin = path.join(root, 'bin'), started = path.join(root, 'pid')
  await mkdir(bin)
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
process.on('SIGTERM', () => {})
require('node:fs').writeFileSync(${JSON.stringify(started)}, String(process.pid))
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  const { service, post } = start({ ...process.env, PATH: bin + path.delimiter + process.env.PATH })
  await post({ type: 'send', text: 'hello' })
  let pid
  for (let n = 0; !pid; n++) {
    assert.ok(n < 400, `no agent: ${JSON.stringify(frames)}`)
    await delay(25)
    pid = Number(await readFile(started, 'utf8').catch(() => 0))
  }
  process.kill(pid, 0)
  await service.dispose()
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.notEqual(frames.at(-1).data.type, 'answer', 'the stopped server writes no end')
  start()
  assert.equal(frames.at(-1).data.cut, true)
})

test('the lobby\'s model choice opens no engine, reaches every device and holds from the next turn on', async t => {
  const engine = fakeEngine(), opened = []
  const catalog = async () => buildCatalog({ claude: { installed: true, loggedIn: true, models: ['opus', 'sonnet'].map(model => ({ model, efforts: ['high'], context: null })) } })
  const { frames, start } = await lobby(t, { agentCatalog: catalog, editorChat: options => { opened.push(options); return engine.editorChat(options) } })
  const { service, post, startOver } = start()
  const models = (await service.model()).models
  assert.deepEqual([...models].sort(), ['opus', 'sonnet'])
  assert.deepEqual(await service.chooseModel({ tool: 'claude', model: 'opus' }), { tool: 'claude', model: 'opus', models })
  assert.deepEqual(frames, [{ stream: 'lobby', kind: 'model', data: { tool: 'claude', model: 'opus' } }])
  assert.equal(opened.length, 0)
  await assert.rejects(service.chooseModel({ tool: 'claude', model: 'terra' }), { statusCode: 409, data: { tool: 'claude', model: 'opus', models } })

  await post({ type: 'send', text: 'hi' })
  const turn = opened[0].modelChoice()
  await service.chooseModel({ tool: 'claude', model: 'sonnet' })
  assert.deepEqual([await turn, await opened[0].modelChoice()], [{ claude: 'opus' }, { claude: 'sonnet' }])
  assert.equal(service.answering(), true)
  engine.answer()
  await startOver()
  assert.equal((await service.model()).model, 'sonnet')
  await service.dispose()
  assert.equal((await start().service.model()).model, 'sonnet')
})

test('no tool that can run leaves the lobby without a model to choose', async t => {
  const { start } = await lobby(t, { agentCatalog: async () => buildCatalog({ claude: { installed: false }, codex: { installed: false }, agy: { installed: false } }) })
  await recordLimit(path.join(hyperStateDir(process.env), 'lobby'), { kind: 'usage-limit', tool: 'claude' })
  const { service } = start()
  assert.deepEqual(await service.model(), { tool: null, model: null, models: [] })
  await assert.rejects(service.chooseModel({ tool: 'claude', model: null }), { statusCode: 409 })
})

test('a lobby whose tools are all signed out has no tool until one is signed in', async t => {
  const none = { tool: null, model: null, models: [] }
  const tools = ready('claude', 'codex')
  for (const entry of tools) entry.available = false
  const catalog = async () => buildCatalog({ claude: { installed: true, loggedIn: false, models: [{ model: 'opus', efforts: ['high'], context: null }] } })
  const engine = fakeEngine(), opened = []
  const { frames, start } = await lobby(t, { agentCatalog: catalog, readSetup: async () => ({ ...setup, tools: structuredClone(tools) }),
    editorChat: options => { opened.push(options); return engine.editorChat(options) } })
  const { service, post } = start()
  const refused = () => assert.rejects(service.chooseModel({ tool: 'claude', model: 'opus' }), { statusCode: 409, data: none })
  assert.deepEqual(await service.model(), none)
  await refused()

  // A turn still goes to a tool, which says that it is signed out. That makes it no tool that can run.
  await post({ type: 'send', text: 'hi' })
  assert.deepEqual(await opened[0].selectRoute(undefined, {}), { tool: 'claude' })
  assert.deepEqual(await service.model(), none)
  await refused()
  assert.equal(frames.some(({ kind }) => kind === 'model'), false)

  // A tool outside the agents policy does not count.
  tools.push({ tool: 'other', available: true, usage: null })
  assert.deepEqual(await service.model(), none)
  tools[0].available = true
  assert.deepEqual(await service.model(), { tool: 'claude', model: null, models: ['opus'] })
  assert.equal((await service.chooseModel({ tool: 'claude', model: 'opus' })).model, 'opus')
})

// Claude and Codex as the tools themselves answer: `signedIn` holds those that are signed in.
function signIns(...names) {
  const signedIn = new Set(names), asked = []
  const models = { claude: 'opus', codex: 'terra' }
  return { signedIn, asked, deps: {
    readSetup: async () => ({ ...setup, tools: Object.keys(models).map(tool => ({ tool, available: signedIn.has(tool), usage: null })) }),
    agentCatalog: async () => buildCatalog(Object.fromEntries(Object.entries(models).map(([tool, model]) => {
      const loggedIn = signedIn.has(tool)
      return [tool, { installed: true, loggedIn, models: [{ model, efforts: ['high'], context: null }],
        accounts: accounts(tool).concat({ label: 'default' }).map(({ label }) => ({ label, loggedIn })) }]
    }))),
    accountSignIn: async (tool, account) => { asked.push([tool, account]); return signedIn.has(tool) },
  } }
}
const noTool = { tool: null, model: null, models: [] }

for (const [name, prepare] of [['one account', async () => {}], ['several accounts', () => addAccount('claude', 'backup')]]) {
  test(`with ${name} a sign-out of every tool after the lobby read them leaves no model to choose`, async t => {
    const { signedIn, deps } = signIns('claude', 'codex')
    const { start } = await lobby(t, deps)
    await prepare()
    const { service } = start()
    assert.deepEqual(await service.model(), { tool: 'claude', model: null, models: ['opus'] })
    signedIn.delete('claude')
    assert.deepEqual(await service.model(), { tool: 'codex', model: null, models: ['terra'] })
    signedIn.clear()
    // The choice comes first, with nothing that read the state before it.
    await assert.rejects(service.chooseModel({ tool: 'codex', model: 'terra' }), { statusCode: 409, data: noTool })
    assert.deepEqual(await service.model(), noTool)
    signedIn.add('codex')
    assert.deepEqual(await service.model(), { tool: 'codex', model: null, models: ['terra'] }, 'nothing was stored')
  })
}

test('a sign-out after a turn takes the tool of that turn away on every device', async t => {
  const { signedIn, asked, deps } = signIns('claude')
  const engine = fakeEngine(), opened = []
  const { frames, start } = await lobby(t, { ...deps, editorChat: options => { opened.push(options); return engine.editorChat(options) } })
  const { service, post } = start()
  await post({ type: 'send', text: 'hi' })
  await opened[0].selectRoute(undefined, {})
  signedIn.clear()
  assert.equal((await service.model()).tool, 'claude', 'the turn that works keeps its tool')
  assert.deepEqual(asked, [])
  engine.answer()
  assert.deepEqual(await service.model(), noTool)
  assert.deepEqual(asked, [['claude', 'default']])
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').map(({ data }) => data), [{ tool: null, model: null }])
  await assert.rejects(service.chooseModel({ tool: 'claude', model: 'opus' }), { statusCode: 409, data: noTool })
})

test('a refused route leaves the lobby without the tool of the turn before', async t => {
  const { signedIn, deps } = signIns('claude')
  const engine = fakeEngine(), opened = []
  // The tool's own status cannot be read, so only the refusal tells.
  const { frames, start } = await lobby(t, { ...deps, accountSignIn: async () => null,
    editorChat: options => { opened.push(options); return engine.editorChat(options) } })
  const { service, post } = start()
  await post({ type: 'send', text: 'hi' })
  await opened[0].selectRoute(undefined, {})
  assert.equal((await service.model()).tool, 'claude')
  signedIn.clear()
  await assert.rejects(opened[0].selectRoute({ tool: 'claude', account: 'default', reason: 'auth' }, {}), { statusCode: 409 })
  engine.answer()
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').map(({ data }) => data), [{ tool: null, model: null }])
  assert.deepEqual(await service.model(), noTool)
  await assert.rejects(service.chooseModel({ tool: 'claude', model: 'opus' }), { statusCode: 409, data: noTool })
  signedIn.add('claude')
  assert.equal((await service.chooseModel({ tool: 'claude', model: 'opus' })).model, 'opus')
})

test('a limit of the chosen model\'s family moves the lobby to another account, then to another tool', async t => {
  const { root, frames, start } = await lobby(t, { agentCatalog: async () => buildCatalog({
    claude: { installed: true, loggedIn: true, models: ['opus', 'sonnet'].map(model => ({ model, efforts: ['high'], context: null })), accounts: ['default', 'backup'].map(label => ({ label, loggedIn: true })) },
    codex: { installed: true, loggedIn: true, models: [{ model: 'terra', efforts: ['high'], context: null }] },
  }) })
  await addAccount('claude', 'backup')
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  const directory = path.join(hyperStateDir(process.env), 'lobby')
  await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
  await writeFile(globalSettingsFile(), '# SETTINGS\n\n- agents: claude,codex\n')
  const { service, post } = start(env)
  const turn = async () => {
    await ask(frames, post, 'Go')
    const { tool, args } = (await calls()).at(-1)
    return [tool, args.includes('--model') ? args[args.indexOf('--model') + 1] : null]
  }
  const limit = account => recordLimit(directory, { kind: 'usage-limit', tool: 'claude', account, family: 'opus' })
  await service.chooseModel({ tool: 'claude', model: 'opus' })
  await limit('default')
  assert.deepEqual(await turn(), ['claude', 'opus'])
  assert.equal(frames.some(({ kind }) => kind === 'accounts'), false)
  await limit('backup')
  assert.deepEqual(await turn(), ['codex', null])
  await delay(0)
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').at(-1).data, { tool: 'codex', model: null })
  assert.deepEqual(await service.model(), { tool: 'codex', model: null, models: ['terra'] })
  await assert.rejects(service.chooseModel({ tool: 'claude', model: 'sonnet' }), { statusCode: 409 })
})

test('a limit of the chosen model leaves the lobby its tool, so the owner can go on with another model', async t => {
  const { root, frames, start } = await lobby(t, { agentCatalog: async () => buildCatalog({
    claude: { installed: true, loggedIn: true, models: ['opus', 'sonnet'].map(model => ({ model, efforts: ['high'], context: null })) },
  }) })
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
  await writeFile(globalSettingsFile(), '# SETTINGS\n\n- agents: claude\n')
  const { service, post } = start(env)
  const { models } = await service.chooseModel({ tool: 'claude', model: 'opus' })
  await ask(frames, post, 'Go')
  await recordLimit(path.join(hyperStateDir(process.env), 'lobby'), { kind: 'usage-limit', tool: 'claude', account: 'default', family: 'opus' })
  const ran = (await calls()).length
  await assert.rejects(ask(frames, post, 'Go on'), /usage limit|사용량 한도/)
  assert.equal((await calls()).length, ran, 'the limited model did not run')
  const limited = { tool: 'claude', model: 'opus', models }
  assert.deepEqual(await service.model(), limited)
  assert.equal(frames.some(({ kind, data }) => kind === 'model' && data.tool === null), false, 'no device lost the tool')
  // A lobby that has not run a turn since its start finds the tool too.
  assert.deepEqual(await start(env).service.model(), limited)

  assert.equal((await service.chooseModel({ tool: 'claude', model: 'sonnet' })).model, 'sonnet')
  await ask(frames, post, 'Go on')
  const { args } = (await calls()).at(-1)
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet')
})

test('with every tool limited the lobby shows the one that a limit holds for one model only', async t => {
  const { root, frames, start } = await lobby(t, { agentCatalog: async () => buildCatalog({
    claude: { installed: true, loggedIn: true, models: ['opus', 'sonnet'].map(model => ({ model, efforts: ['high'], context: null })) },
    codex: { installed: true, loggedIn: true, models: [{ model: 'terra', efforts: ['high'], context: null }] },
  }) })
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
  await writeFile(globalSettingsFile(), '# SETTINGS\n\n- agents: codex,claude\n')
  const limit = entry => recordLimit(path.join(hyperStateDir(process.env), 'lobby'), { kind: 'usage-limit', account: 'default', ...entry })
  await limit({ tool: 'codex' })
  const { service, post } = start(env)
  const { models } = await service.chooseModel({ tool: 'claude', model: 'opus' })
  await ask(frames, post, 'Go')
  await limit({ tool: 'claude', family: 'opus' })
  await assert.rejects(ask(frames, post, 'Go on'), /usage limit|사용량 한도/)
  const limited = { tool: 'claude', model: 'opus', models }
  assert.deepEqual(await service.model(), limited)
  assert.deepEqual(await start(env).service.model(), limited)
  await service.chooseModel({ tool: 'claude', model: 'sonnet' })
  await ask(frames, post, 'Go on')
  const { tool, args } = (await calls()).at(-1)
  assert.deepEqual([tool, args[args.indexOf('--model') + 1]], ['claude', 'sonnet'])
})
