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
import { CONTRACT, serverFile, webStateDir } from '../src/web-contract.mjs'
import { limitsFile, limitsRuntime, readLimits, recordLimit, recordUsage, routingPace } from '../src/provider-limits.mjs'
import { readSetup } from '../src/chat-setup.mjs'
import { globalSettingsFile, readSettings } from '../src/settings.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { waitingFrame } from '../src/editor-chat.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { heldFile, leaveAsCut, waitingFile } from '../src/web-waiting.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { create as createLobby, lobbyDirectory, lobbyProvider, routes, shareAccountUsage } from '../src/web-lobby.mjs'
import { goOnText } from '../src/web-turns.mjs'
import { claudeLine, fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { modelEvent, modelState as runningState } from './helpers/model-state.mjs'
import { runningPlan } from './helpers/running-plan.mjs'

const role = skillBody(await readFile(new URL('../skills/gusta-lobby/SKILL.md', import.meta.url), 'utf8')).trimEnd()
const ready = (...names) => names.map(tool => ({ tool, available: true, usage: null }))
const setup = { policy: { tools: ['claude', 'codex', 'agy'], switchAt: 90 }, tools: ready('claude', 'codex', 'agy') }

// The lobby lists every tool. `usable`: those that can run. `reasons`: why another one cannot, else it is not installed.
const toolStates = (usable, reasons = {}) => ['claude', 'codex', 'agy'].map(tool => usable.includes(tool)
  ? { tool, available: true, reason: null } : { tool, available: false, reason: reasons[tool] ?? 'not-installed' })
const modelState = (tool, model, models, usable = tool ? [tool] : [], reasons) => ({ ...runningState(tool, model, models), tools: toolStates(usable, reasons) })

// No test starts a tool of the machine to read its own setting: the answer would differ by machine.
const ownModel = async () => null
// No test depends on the shipped ranking. Without one all models count the same.
const noRanking = async () => ({ ranking: null })

// The lobby with the conversations service of the same server.
function create({ services, ...rest }) {
  const context = { env: process.env, clock: Date.now, ...rest, deps: { ownModel, ...rest.deps }, journal: { subscribe: () => () => {}, ...rest.journal } }
  const conversations = conversationsModule.create({ ...context, services: {} })
  const service = createLobby({ ...context, services: { conversations, ...services } })
  return { ...service, dispose: () => stop(service, conversations) }
}

// The conversations save what the lobby last told them, so they end after it.
async function stop(service, conversations) {
  await service.dispose()
  await conversations.dispose()
}

// A fixture process stays until the test process is gone, then ends by itself (ARCH-34): a killed test runs no hook.
const ENDS_WITH_THE_TEST = `const startedBy = Number(process.env.GUSTA_TEST_PID) || process.ppid
setInterval(() => { try { process.kill(startedBy, 0) } catch { process.exit() } }, 1000)`

async function lobby(t, deps = {}) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-lobby-')))
  const saved = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'PATH'].map(key => [key, process.env[key]])
  for (const key of ['XDG_CONFIG_HOME', 'XDG_STATE_HOME']) process.env[key] = path.join(temporary, key)
  // A process that the code under test starts takes no injected answer: it finds these before a tool of the machine.
  // A tool that a test brings goes before them on PATH.
  const noTools = path.join(temporary, 'no-tools')
  await mkdir(noTools)
  for (const tool of ['claude', 'codex', 'agy']) await writeFile(path.join(noTools, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  process.env.PATH = noTools + path.delimiter + process.env.PATH
  const root = path.join(temporary, 'projects')
  await mkdir(root)
  const frames = [], records = []
  const journal = createJournal({ dir: path.join(temporary, 'events') })
  journal.subscribe(({ stream, kind, data, conversation }) => kind === 'conversations' ? records.push(data) : frames.push({ stream, kind, data, conversation }))
  // A tool gives its sign-in as the test's catalog says, and no answer when it is not installed.
  async function accountSignIn(tool) {
    if (!deps.agentCatalog) return true
    const { installed, loggedIn } = (await deps.agentCatalog()).tools.find(entry => entry.tool === tool)
    return installed ? loggedIn : null
  }
  const context = { root, env: process.env, journal, clock: Date.now, deps: { readSetup: async () => setup, accountSignIn, ownModel, readStrengths: noRanking, ...deps } }
  // Hooks run in the order they were added. A service still writes until it is disposed, so the folder goes last.
  const stops = []
  t.after(async () => {
    // Every stop ends before the folder goes, also when one throws: a service that still writes would make it again (ARCH-34).
    const failed = (await Promise.allSettled(stops.map(stop => stop()))).find(({ status }) => status === 'rejected')
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    // A child of the real engine can still write as it ends, so a folder that is not empty yet is tried again.
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    if (failed) throw failed.reason
  })
  function start(env = process.env, others) {
    const conversations = conversationsModule.create({ ...context, env, services: {} })
    const service = createLobby({ ...context, env, services: { conversations, ...others } })
    stops.push(() => stop(service, conversations))
    const mounted = name => {
      const { method, path } = CONTRACT.routes[name]
      const route = routes(context, service).find(entry => entry.path === path)
      assert.equal(route.method, method)
      return (body, query = '', params = {}) => route.handler({ body, params, query: new URLSearchParams(query) })
    }
    // `turn`: of the conversation used last.
    return { service, conversations, turn: () => service.turn(conversations.last('lobby')),
      post: mounted('lobbyFrame'), startOver: mounted('newLobbyConversation'), model: mounted('lobbyModel'), waiting: (conversation, waiting) => mounted('lobbyWaiting')(undefined, '', { conversation, waiting }) }
  }
  const started = () => journal.since(0, ['lobby']).findLast(({ data }) => data.type === 'start').id
  return { root, journal, frames, records, started, start, stops }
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

// Engines whose turns the test ends, one per conversation.
function fakeEngine() {
  const opened = [], received = []
  let disposals = 0
  const last = conversation => opened.findLast(options => !conversation || options.conversation === conversation)
  return { opened, received, disposals: () => disposals,
    answer: (conversation, fields) => last(conversation).emit({ type: 'answer', text: 'done', ...fields }),
    async editorChat(options) {
      const { conversation, emit } = options
      opened.push(options)
      emit({ type: 'ready', provider: 'claude', images: { count: 2 }, conversation })
      emit({ type: 'history', conversation, messages: [] })
      let working = false
      const end = options.emit
      options.emit = frame => { if (frame.type === 'answer') working = false; end(frame) }
      return { dispose() { disposals++ }, async carry() {}, waits: id => id === 'w-later' ? { text: 'later', photos: [] } : undefined, async receive(frame) {
        received.push([conversation, frame])
        if (frame.type === 'send' && working) emit({ type: 'waiting', id: `w-${frame.text}`, text: frame.text })
        else if (frame.type === 'send') { working = true; emit({ type: 'start', text: frame.text, speaker: 'claude' }) }
        if (frame.type === 'interrupt') options.emit({ type: 'answer', text: 'stopped', error: true })
      } }
    } }
}

test('a posted frame reaches one engine with the role of the lobby on the root folder, and its frames go to stream lobby', async t => {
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
  const { post, conversations } = start({ PATH: 'x', GUSTA_ORCHESTRATOR: 'claude', GUSTA_ROLE: 'worker', GUSTA_VIBE_UNIT: '1', GUSTA_WEB: '1', GUSTA_HYPER: '1' })
  const send = { type: 'send', text: 'hello' }
  // Two messages at once: the engine starts a turn with one and keeps the other waiting.
  await Promise.all([post(send), post(send)])
  await post({ type: 'withdraw', id: 'w1' })
  await post({ type: 'interrupt' })
  await post(send)
  assert.equal(opened.length, 1)
  const { targetRoot, env, provider, access, accepts, instructions } = opened[0]
  assert.deepEqual(accepts, ['choices', 'several', 'passed', 'model'])
  // Neither name of the server's mark, and both of its conversation (ARCH-42).
  const own = { GUSTA_WEB_CONVERSATION: conversations.last('lobby'), GUSTA_HYPER_CONVERSATION: conversations.last('lobby') }
  assert.deepEqual({ targetRoot, env, provider, access }, { targetRoot: root, env: { PATH: 'x', ...own }, provider: 'claude', access: 'bypass' })
  assert.deepEqual([opened[0].conversation, opened[0].keepId, opened[0].whole], [conversations.last('lobby'), true, true])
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
  const { service, post, turn } = start()
  const answer = () => emit({ type: 'answer', text: 'done' })
  assert.equal(await service.administer('one'), true)
  assert.deepEqual(received, [{ type: 'send', text: 'one' }])
  assert.equal(await service.administer('two'), false)
  // The owner's message is forwarded to wait. The open turn stays the server's.
  await post({ type: 'send', text: 'meanwhile' })
  assert.equal(turn(), null)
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
  const { frames, started, start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    return { dispose() {}, async receive(frame) {
      if (takes && ['send', 'decision'].includes(frame.type)) emit({ type: 'start', text: frame.text })
    } }
  } })
  const { service, post, turn } = start()
  const answer = () => emit({ type: 'answer', text: 'done' })
  assert.equal(turn(), null)
  await post({ type: 'send', text: 'hello' })
  assert.deepEqual(turn(), { id: started() })
  assert.equal(frames.at(-1).data.text, 'hello')
  answer()
  assert.equal(turn(), null)
  // A rights request the server carries out is not the owner's turn, even after a message the engine dropped.
  takes = false
  await post({ type: 'send', text: 'dropped' })
  await delay(0)
  takes = true
  assert.equal(await service.administer('Approved rights request'), true)
  assert.equal(turn(), null)
  answer()
  await post({ type: 'decision', id: 'a', approve: true })
  await delay(0)
  assert.equal(turn(), null)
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
  assert.deepEqual(service.answering(), [])
  const models = post({ type: 'models' })
  await delay(0)
  assert.deepEqual(service.answering(), [])
  const sent = post({ type: 'send', text: 'hello' })
  await delay(0)
  assert.equal(service.answering().length, 1, 'the engine opens')
  open()
  await Promise.all([models, sent])
  assert.equal(service.answering().length, 1, 'the engine has the message')
  await delay(30)
  assert.equal(service.answering().length, 1, 'the turn runs')
  answer()
  assert.deepEqual(service.answering(), [])
  // A message the engine drops starts no turn.
  takes = false
  await post({ type: 'send', text: 'dropped' })
  await delay(0)
  assert.deepEqual(service.answering(), [])
  takes = true
  assert.equal(await service.administer('Approved rights request'), true)
  assert.equal(service.answering().length, 1)
  answer()
  assert.deepEqual(service.answering(), [])
})

test('what waits in the lobby when the server stops is the next turn of its conversation after the restart, as the owner\'s own', async t => {
  const turns = [], resumed = []
  const { frames, start } = await lobby(t, { editorChat: async ({ emit, conversation, provider, onSession }) => {
    let works = false, waiting = []
    const begin = entries => {
      works = true
      turns.push([conversation, entries.map(({ text, images }) => [text, images.length])])
      resumed.push(entries[0].resume)
      // The tool names its native session as the turn begins.
      onSession({ tool: provider, id: `native-${turns.length}` })
      emit({ type: 'start', text: 'x', speaker: 'claude' })
    }
    emit({ type: 'ready', conversation })
    // A stop of the server ends the turn, and the engine clears its session: the journal keeps it.
    return { dispose() { onSession({ tool: provider }) }, waits: () => undefined, park: () => waiting.splice(0),
      async receive({ type, text }) {
        if (type !== 'send') return
        const entry = { id: `w-${text}`, text, images: text === 'look' ? [{ mediaType: 'image/png', bytes: Buffer.from('photo') }] : [] }
        if (!works) return begin([entry])
        waiting.push(entry)
        emit(waitingFrame(entry))
      },
      async carry({ entries }) {
        for (const { id } of entries) emit({ type: 'waiting', id, delivered: true })
        begin(entries)
      } }
  } })
  const first = start(), file = waitingFile(process.env, 'lobby')
  for (const text of ['one', 'look', 'and this']) await first.post({ type: 'send', text })
  const id = first.conversations.last('lobby')
  await stop(first.service, first.conversations)
  const from = frames.length, next = start()
  assert.deepEqual(frames.slice(from).filter(({ data }) => data.type === 'waiting').map(({ data, conversation }) => [conversation, data.id, data.text]),
    [[id, 'w-look', 'look\n[Image 1]'], [id, 'w-and this', 'and this']])
  assert.deepEqual(await next.waiting(id, 'w-look'), { text: 'look', photos: [{ mediaType: 'image/png', data: Buffer.from('photo').toString('base64') }] })
  assert.equal(turns.length, 1)
  await next.service.deliverKept()
  // The turn that was cut stands first. The engine makes it a turn of its own, and this one does not.
  assert.deepEqual(turns.slice(1), [[id, [[goOnText('x', { resumes: true }), 0], ['look', 1], ['and this', 0]]]])
  // It goes on in the native session the cut turn used, and has the owner's message for a tool that refuses it.
  const { tool } = resumed[1]
  assert.deepEqual(resumed, [undefined, { tool, id: 'native-1', plain: 'x' }])
  assert.deepEqual(frames.filter(({ kind }) => kind === 'session').map(({ data, conversation }) => [conversation, data]),
    [[id, { tool, id: 'native-1' }], [id, { tool, id: 'native-2' }]])
  const after = frames.slice(from).map(({ data }) => data)
  assert.equal(after.find(({ cut }) => cut).text, 'This turn was cut because the server restarted. It goes on by itself.')
  assert.deepEqual(after.filter(({ type }) => ['notice', 'start'].includes(type)),
    [{ type: 'notice', text: 'The answer goes on after a restart of the server.' }, { type: 'start', text: 'x', speaker: 'claude', again: true }])
  assert.ok(after.every(({ type, id }) => type !== 'waiting' || id.startsWith('w-')), 'the turn that goes on never shows as waiting')
  assert.ok(next.turn(), 'it is the owner\'s turn')
  assert.deepEqual(next.service.answering(), [id])
  await assert.rejects(readFile(file), { code: 'ENOENT' })
})

test('before a restart the lobby starts no turn, opens no engine and keeps what is sent for the next server', async t => {
  const { opened, editorChat: open } = fakeEngine(), carried = [], owner = { on: true, paused: () => owner.on }
  const editorChat = async options => ({ ...await open(options), carry: async ({ entries = [] } = {}) => { carried.push(entries.map(({ text }) => text)) } })
  const { frames, start } = await lobby(t, { editorChat })
  const first = start(process.env, { owner })
  await first.post({ type: 'send', text: 'one', key: 7 })
  await first.post({ type: 'send', text: 'two' })
  assert.equal(await first.service.administer('work'), false)
  assert.equal(opened.length, 0)
  const shown = frames.filter(({ data }) => data.type === 'waiting')
  assert.deepEqual(shown.map(({ data: { id, ...rest } }) => rest), [{ type: 'waiting', text: 'one', key: 7 }, { type: 'waiting', text: 'two' }])
  assert.deepEqual(first.service.answering(), [], 'what waits holds no move')
  const id = first.conversations.last('lobby')
  await stop(first.service, first.conversations)

  // Taken back on the next server, while its start check still runs.
  const next = start(process.env, { owner })
  await next.post({ type: 'withdraw', id: shown[0].data.id, conversation: id })
  assert.deepEqual(frames.at(-1).data, { type: 'waiting', id: shown[0].data.id, withdrawn: true })
  assert.equal(opened.length, 0)
  await assert.rejects(next.waiting(id, shown[0].data.id), { statusCode: 404 })
  // Any other way to open the engine leaves the rest with the same check.
  await next.post({ type: 'models', conversation: id })
  assert.equal(opened.length, 1)
  assert.deepEqual([opened[0].paused(), carried], [true, [['two']]])
  owner.on = false
  assert.equal(opened[0].paused(), false)
  await stop(next.service, next.conversations)
})

test('the lobby keeps a message with photos that meets the start of a move while its engine opens, and hands it to that engine', async t => {
  const { opened, editorChat: open } = fakeEngine(), carried = []
  let finish, begin
  const begins = new Promise(resolve => { begin = resolve }), owner = { on: false, paused: () => owner.on, pausing: () => begins }
  const { frames, start } = await lobby(t, { editorChat: async options => {
    await new Promise(resolve => { finish = resolve })
    return { ...await open(options), carry: async ({ entries = [], images = [] } = {}) => { carried.push([entries.map(({ text, images }) => [text, images.length]), images.length]) } }
  } })
  const { service, post, waiting, conversations } = start(process.env, { owner })
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a photo')])
  const photo = { type: 'attach', mediaType: 'image/png', data: bytes.toString('base64') }
  const first = post({ ...photo, index: 0 })
  for (let n = 0; !finish; n++) { assert.ok(n < 200); await delay(5) }
  owner.on = true
  begin()
  await first
  await post({ type: 'send', text: 'look', images: 1 })
  const { data: { id, images } } = frames.findLast(({ data }) => data.type === 'waiting')
  assert.deepEqual([images, opened.length, service.answering()], [1, 0, []])
  assert.deepEqual((await waiting(conversations.last('lobby'), id)).photos, [{ mediaType: 'image/png', data: photo.data }])
  // The photo of a message that is still to come goes along.
  await post({ ...photo, index: 0 })
  finish()
  for (let n = 0; !carried.length; n++) { assert.ok(n < 200); await delay(5) }
  assert.deepEqual(carried, [[[['look', 1]], 1]])
})

test('the lobby shows what an earlier version left as cut, gives it to no engine and lets the owner take it back beside one', async t => {
  const { opened, editorChat: open } = fakeEngine(), carried = [], owner = { on: true, paused: () => owner.on }
  const { frames, start } = await lobby(t, { editorChat: async options => ({ ...await open(options), carry: async given => { carried.push(given) } }) })
  const first = start(process.env, { owner })
  await first.post({ type: 'send', text: 'one' })
  const conversation = first.conversations.last('lobby')
  await stop(first.service, first.conversations)
  leaveAsCut({ env: process.env })
  owner.on = false
  const next = start(process.env, { owner }), { id } = frames.findLast(({ data }) => data.type === 'waiting').data
  assert.match(frames.findLast(({ data }) => data.type === 'notice').data.text, /not sent by themselves/)
  await next.service.deliverKept()
  assert.equal(opened.length, 0)
  await next.post({ type: 'models', conversation })
  assert.deepEqual([opened.length, carried], [1, []])
  assert.equal((await next.waiting(conversation, id)).text, 'one')
  await next.post({ type: 'withdraw', id, conversation })
  assert.deepEqual(frames.at(-1).data, { type: 'waiting', id, withdrawn: true })
  await assert.rejects(readFile(waitingFile(process.env, 'lobby')), { code: 'ENOENT' })
})

test('an engine that opens leaves what an earlier version left in the client\'s waiting list', { skip: !process.features.typescript }, async t => {
  const { reduceConversation } = await import('../web/src/chat/reduce.ts')
  const { opened, editorChat: open } = fakeEngine(), carried = [], owner = { on: true, paused: () => owner.on }
  const { frames, start } = await lobby(t, { editorChat: async options => ({ ...await open(options), carry: async ({ entries = [] } = {}) => {
    carried.push(entries.map(({ text }) => text))
    for (const { id } of entries) options.emit({ type: 'waiting', id, delivered: true })
  } }) })
  const first = start(process.env, { owner })
  const data = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a photo')]).toString('base64')
  await first.post({ type: 'attach', index: 0, mediaType: 'image/png', data })
  await first.post({ type: 'send', text: 'one', images: 1 })
  const conversation = first.conversations.last('lobby')
  await stop(first.service, first.conversations)
  leaveAsCut({ env: process.env })
  const next = start(process.env, { owner })
  // This one is kept for the engine, which takes it as it opens.
  await next.post({ type: 'send', text: 'two', conversation })
  owner.on = false
  const shown = () => frames.filter(frame => frame.kind === 'frame' && frame.conversation === conversation)
    .reduce((state, { data }) => reduceConversation(state, data), { messages: [], active: false, partial: '' })
  const waiting = () => (shown().waiting ?? []).map(({ text }) => text)
  await next.post({ type: 'models', conversation })
  assert.deepEqual([opened.length, carried], [1, [['two']]])
  assert.deepEqual(waiting(), ['one\n[Image 1]'])
  assert.ok(shown().messages.filter(({ text }) => /not sent by themselves/.test(text)).length <= 1)
  opened[0].emit({ type: 'ready', waiting: true, conversation })
  assert.deepEqual(waiting(), ['one\n[Image 1]'])
  const [{ id }] = shown().waiting
  assert.deepEqual(await next.waiting(conversation, id), { text: 'one', photos: [{ mediaType: 'image/png', data }] })
  await next.post({ type: 'withdraw', id, conversation })
  assert.deepEqual(waiting(), [])
  await assert.rejects(readFile(waitingFile(process.env, 'lobby')), { code: 'ENOENT' })
})

test('a turn that starts with waiting messages is the owner\'s own', async t => {
  let emit
  const { started, start } = await lobby(t, { editorChat: async options => {
    ({ emit } = options)
    return { dispose() {}, async receive() {} }
  } })
  const { service, turn } = start()
  assert.equal(await service.administer('work'), false)
  emit({ type: 'start', text: 'server work' })
  assert.equal(turn(), null)
  emit({ type: 'waiting', id: 'w1', text: 'hello' })
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'waiting', id: 'w1', delivered: true })
  emit({ type: 'start', text: 'hello' })
  assert.deepEqual(turn(), { id: started() })
  emit({ type: 'answer', text: 'done' })
  // A message passed into a turn of the server comes back unread and waits.
  emit({ type: 'start', text: 'more server work' })
  emit({ type: 'passed', id: 'p1', text: 'also this' })
  assert.equal(turn(), null)
  emit({ type: 'passed', id: 'p1', returned: true })
  emit({ type: 'waiting', id: 'p1', text: 'also this' })
  emit({ type: 'answer', text: 'stopped', error: true })
  emit({ type: 'waiting', id: 'p1', delivered: true })
  emit({ type: 'start', text: 'also this' })
  assert.deepEqual(turn(), { id: started() })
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
  assert.doesNotMatch(first.prompt, /You coordinate GUSTA inside a chat|GUSTA_CHAT_PROGRESS|web preview start/)
  assert.equal(first.args[first.args.indexOf('--permission-mode') + 1], 'bypassPermissions')
  assert.equal(second.prompt, 'User: /gusta-yammy shop')
  assert.ok(second.args.includes('--resume'))
})

const until = async (holds, what) => { for (let n = 0; !holds(); n++) { assert.ok(n < 400, what); await delay(10) } }

test('while one conversation answers a new one starts, and each keeps its frames, waiting messages, proposal and Stop', async t => {
  const engine = fakeEngine()
  const { frames, records, start } = await lobby(t, { editorChat: engine.editorChat })
  const { service, conversations, post, startOver, waiting } = start()
  await post({ type: 'send', text: 'one' })
  const first = conversations.last('lobby')
  const second = (await startOver()).id
  await assert.rejects(waiting(second, 'w-later'), { statusCode: 404 })
  assert.equal(engine.opened.length, 1, 'a read opens no engine')
  assert.notEqual(second, first)
  assert.deepEqual([(await startOver()).id, engine.opened.length], [second, 1], 'the empty one is used again and opens no engine')
  await post({ type: 'send', text: 'two' })
  assert.deepEqual(engine.opened.map(({ conversation }) => conversation), [first, second])
  await post({ type: 'send', text: 'later', conversation: first })
  assert.deepEqual(engine.received.map(([id, { conversation, text }]) => [id, conversation, text]),
    [[first, undefined, 'one'], [second, undefined, 'two'], [first, undefined, 'later']])
  assert.deepEqual(await waiting(first, 'w-later'), { text: 'later', photos: [] })
  await assert.rejects(waiting(first, 'w-other'), { statusCode: 404 })
  const turns = [first, second].map(id => service.turn(id))
  assert.ok(turns[0].id < turns[1].id)

  engine.answer(second, { approval: { id: 'p1', action: 'work' } })
  assert.deepEqual([service.turn(first), service.turn(second), service.answering()], [turns[0], null, [first]])
  await post({ type: 'interrupt', conversation: first })
  assert.deepEqual([service.answering(), engine.disposals()], [[], 0])
  const seen = id => frames.filter(({ kind, conversation, data }) => kind === 'frame' && conversation === id && !['ready', 'history'].includes(data.type))
    .map(({ data: { type, text, approval } }) => [type, text, approval?.id])
  assert.deepEqual(seen(first), [['start', 'one', undefined], ['waiting', 'later', undefined], ['answer', 'stopped', undefined]])
  assert.deepEqual(seen(second), [['start', 'two', undefined], ['answer', 'done', 'p1']])
  assert.equal(frames.some(({ kind, conversation }) => kind === 'frame' && !conversation), false)
  await conversations.dispose()
  const states = id => records.filter(record => record.id === id).map(({ state }) => state).filter((state, n, all) => state !== all[n - 1])
  assert.deepEqual([states(first).slice(-2), states(second).slice(-2)], [['working', 'idle'], ['working', 'question']])
})

test('closing a tab ends no session and no turn, and a message opens the tab again', async t => {
  const engine = fakeEngine()
  const { start } = await lobby(t, { editorChat: engine.editorChat })
  const { service, conversations, post, startOver } = start()
  const tabs = async () => (await conversations.list('lobby', { open: true })).conversations.map(({ id }) => id)
  await post({ type: 'send', text: 'one' })
  const first = conversations.last('lobby')
  const second = (await startOver()).id
  await conversations.setOpen('lobby', first, false)
  assert.deepEqual(await tabs(), [second])
  assert.ok(service.turn(first))
  assert.deepEqual([service.answering().length, engine.disposals()], [1, 0])
  await post({ type: 'send', text: 'more', conversation: first })
  assert.deepEqual([await tabs(), conversations.last('lobby')], [[second, first], first])
  assert.equal(engine.opened.length, 1, 'the same session')
  for (const id of ['00000000-0000-4000-8000-000000000000', '../x', 7]) {
    await assert.rejects(post({ type: 'send', text: 'x', conversation: id }), { statusCode: 404 })
  }
  assert.equal(engine.received.length, 2)
})

test('messages sent together on a lobby without a conversation go into one, in order', async t => {
  const engine = fakeEngine()
  const { start } = await lobby(t, { editorChat: engine.editorChat })
  const { post } = start()
  await Promise.all([post({ type: 'attach', index: 0 }), post({ type: 'send', text: 'one', images: 1 }), post({ type: 'send', text: 'two' })])
  assert.equal(engine.opened.length, 1)
  assert.deepEqual(engine.received.map(([, { type, text }]) => text ?? type), ['attach', 'one', 'two'])
})

test('work for the administrator goes to the conversation used last and waits until that one is free', async t => {
  const engine = fakeEngine()
  const { start } = await lobby(t, { editorChat: engine.editorChat })
  const { service, conversations, post, startOver } = start()
  await post({ type: 'send', text: 'one' })
  const first = conversations.last('lobby')
  await startOver()
  await post({ type: 'send', text: 'two' })
  const second = conversations.last('lobby')
  engine.answer(first)
  assert.equal(await service.administer('work'), false, 'another conversation is free')
  engine.answer(second)
  const heard = []
  assert.equal(await service.administer('work', ok => heard.push(ok)), true)
  assert.equal(engine.received.at(-1)[0], second)
  // A turn that ends elsewhere is not the caller's.
  await post({ type: 'send', text: 'three', conversation: first })
  engine.answer(first, { error: true })
  assert.deepEqual([heard, service.turn(second)], [[], null])
  engine.answer(second)
  assert.deepEqual(heard, [true])
})

test('the real engine runs two new conversations at once under the ids of their tabs, and each goes on after a restart', async t => {
  const { root, frames, start } = await lobby(t)
  const { env, calls } = await fakeCoordinator(root, 'claude')
  const first = start(env)
  const answers = id => frames.filter(({ data, conversation }) => data.type === 'answer' && conversation === id).length
  const one = (await first.startOver()).id
  await first.post({ type: 'send', text: 'add login to shop' })
  const two = (await first.startOver()).id
  await first.post({ type: 'send', text: 'what is running' })
  await until(() => answers(one) && answers(two), 'no answers')
  assert.equal((await calls()).length, 2)
  for (const { prompt, args } of await calls()) {
    assert.ok(prompt.startsWith(role))
    assert.ok(!args.includes('--resume'))
    assert.ok(!/add login to shop/.test(prompt) || !/what is running/.test(prompt))
  }
  const texts = async id => (await (await openConversation(root, id)).read(id)).turns.map(({ request }) => request)
  assert.deepEqual([await texts(one), await texts(two)], [['add login to shop'], ['what is running']])
  await first.post({ type: 'send', text: 'go on', conversation: one })
  await until(() => answers(one) === 2, 'no answer')
  assert.ok((await calls()).at(-1).args.includes('--resume'))
  await first.conversations.setOpen('lobby', two, false)
  await first.service.dispose()
  await first.conversations.dispose()

  const again = start(env)
  await again.post({ type: 'send', text: 'and now', conversation: two })
  await until(() => answers(two) === 2, 'no answer')
  assert.match((await calls()).at(-1).prompt, /what is running/)
  assert.deepEqual([await texts(one), await texts(two)], [['add login to shop', 'go on'], ['what is running', 'and now']])
})

test('a cut turn is saved with the last text the server holds of it, unless that holds a secret', async t => {
  const engine = fakeEngine()
  const { root, frames, start } = await lobby(t, { editorChat: engine.editorChat })
  const secret = 'gemini-test-secret-0123456789abcdef', env = { GEMINI_API_KEY: secret }
  const first = start(env), ids = []
  // The last ones hold the secret as no view shows it.
  const split = secret.slice(0, 9) + '\t' + secret.slice(9)
  for (const texts of [['Half', 'Half an ans'], ['The key is ' + secret], [], ['The key is ' + split]]) {
    if (ids.length) await first.startOver()
    await first.post({ type: 'send', text: 'go' })
    ids.push(first.conversations.last('lobby'))
    // Another turn of this conversation ended before.
    engine.opened.at(-1).emit({ type: 'progress', text: 'earlier' })
    engine.answer(ids.at(-1))
    await first.post({ type: 'send', text: 'on' })
    for (const text of texts) engine.opened.at(-1).emit({ type: 'progress', text })
  }
  await first.service.dispose()
  await first.conversations.dispose()
  const second = start(env)
  await second.service.cutShown
  assert.deepEqual(ids.map(id => frames.filter(({ conversation, data }) => conversation === id && data.cut).map(({ data }) => data.written)),
    [['Half an ans'], [undefined], [undefined], [undefined]])
  await second.service.dispose()
  const turns = await Promise.all(ids.map(async id => (await (await openConversation(root, id)).read(id)).turns.map(({ id, at, ...turn }) => turn)))
  assert.deepEqual(turns, [[{ request: 'on', ended: 'cut', written: 'Half an ans' }], ...Array(3).fill([{ request: 'on', ended: 'cut' }])])
})

test('a cut turn keeps the text of each part: that told with a read and the last progress after it', async t => {
  const engine = fakeEngine()
  const { root, frames, start } = await lobby(t, { editorChat: engine.editorChat })
  const secret = 'gemini-test-secret-0123456789abcdef', env = { ...process.env, GEMINI_API_KEY: secret }
  const first = start(env), ids = []
  for (const open of ['Then ha', 'It is ' + secret]) {
    if (ids.length) await first.startOver()
    await first.post({ type: 'send', text: 'one' })
    ids.push(first.conversations.last('lobby'))
    const { emit } = engine.opened.at(-1)
    for (const id of ['two', 'three']) emit({ type: 'passed', id, text: id })
    emit({ type: 'progress', text: 'Fir' })
    emit({ type: 'passed', id: 'two', read: true, written: 'First.' })
    emit({ type: 'passed', id: 'three', read: true })
    emit({ type: 'progress', text: open })
  }
  await first.service.dispose()
  await first.conversations.dispose()
  const second = start(env)
  await second.service.cutShown
  const messages = [['one'], ['two', 'three']]
  const kept = [{ written: 'First.\n\nThen ha', parts: [{ messages: messages[0], text: 'First.' }, { messages: messages[1], text: 'Then ha' }] },
    { parts: [{ messages: messages[0], text: 'First.' }, { messages: messages[1] }] }]
  const cut = ids.map(id => frames.filter(({ conversation, data }) => conversation === id && data.cut).map(({ data: { type, error, cut, goesOn, text, ...rest } }) => rest))
  assert.deepEqual(cut, kept.map(rest => [rest]))
  await second.service.dispose()
  const turns = await Promise.all(ids.map(async id => (await (await openConversation(root, id)).read(id)).turns.map(({ id, at, ...turn }) => turn)))
  assert.deepEqual(turns, kept.map(rest => [{ request: 'one\n\ntwo\n\nthree', ended: 'cut', ...rest }]))
})

test('a cut turn keeps no secret whose letters are in more than one of its parts', async t => {
  const engine = fakeEngine()
  const { root, frames, start } = await lobby(t, { editorChat: engine.editorChat })
  const secret = 'gemini-test-secret-0123456789abcdef', env = { ...process.env, GEMINI_API_KEY: secret }
  const first = start(env)
  await first.post({ type: 'send', text: 'one' })
  const id = first.conversations.last('lobby'), { emit } = engine.opened.at(-1)
  // As the frames of an earlier version left them in the journal.
  emit({ type: 'passed', id: 'two', text: 'two' })
  emit({ type: 'passed', id: 'two', read: true, written: 'It is ' + secret.slice(0, 7) })
  emit({ type: 'progress', text: secret.slice(7) })
  await first.service.dispose()
  await first.conversations.dispose()
  const second = start(env)
  await second.service.cutShown
  const parts = [{ messages: ['one'] }, { messages: ['two'] }], [{ data }] = frames.filter(({ data }) => data.cut)
  assert.deepEqual([data.written, data.parts], [undefined, parts])
  await second.service.dispose()
  const [turn] = (await (await openConversation(root, id)).read(id)).turns
  assert.deepEqual([turn.ended, turn.written, turn.parts], ['cut', undefined, parts])
})

test('a restart shows every open turn as cut in its own conversation and saves it so', async t => {
  const engine = fakeEngine()
  const { root, frames, journal, start } = await lobby(t, { editorChat: engine.editorChat })
  const first = start()
  await first.post({ type: 'send', text: 'one' })
  const one = first.conversations.last('lobby')
  engine.opened[0].emit({ type: 'passed', id: 'm1', text: 'and this' })
  engine.opened[0].emit({ type: 'passed', id: 'm1', read: true })
  engine.opened[0].emit({ type: 'passed', id: 'm2', text: 'unread' })
  await first.startOver()
  await first.post({ type: 'send', text: '-----BEGIN OPENSSH PRIVATE KEY-----' })
  const two = first.conversations.last('lobby')
  await first.startOver()
  await first.post({ type: 'send', text: 'three' })
  const three = first.conversations.last('lobby')
  engine.answer(three)
  await first.service.dispose()
  await first.conversations.dispose()
  assert.deepEqual(frames.filter(({ data }) => data.cut), [])

  const second = start()
  await second.service.cutShown
  // The turn that read two messages without writing keeps them apart.
  const parts = [{ messages: ['one', 'and this'] }]
  assert.deepEqual(new Map(frames.filter(({ data }) => data.cut).map(({ conversation, data }) => [conversation, data.parts])), new Map([[one, parts], [two, undefined]]))
  assert.deepEqual(second.service.answering(), [])
  await second.service.dispose()
  const { turns, frames: later } = await second.conversations.read('lobby', one)
  const at = journal.since(0, ['lobby']).find(({ conversation, data }) => conversation === one && data.type === 'start').at
  assert.deepEqual(turns.map(({ id, ...turn }) => turn), [{ at, request: 'one\n\nand this', ended: 'cut', parts }])
  assert.deepEqual(later, [], 'the saved turn is not shown twice')
  assert.equal(await (await openConversation(root, two)).read(two), null, 'a message with a secret is not kept')
  await start().service.dispose()
  assert.equal(frames.filter(({ data }) => data.cut).length, 2, 'once')
})

test('each conversation has its own model, and a new one starts with the choice made last', async t => {
  const engine = fakeEngine()
  const catalog = async () => buildCatalog({ claude: { installed: true, loggedIn: true, models: ['opus', 'sonnet'].map(model => ({ model, efforts: ['high'], context: null })) } })
  const { frames, start } = await lobby(t, { agentCatalog: catalog, editorChat: engine.editorChat })
  // What the earlier version stored for the whole lobby.
  const file = path.join(webStateDir(process.env), 'lobby', 'models.json')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, '{"lobby":{"claude":"opus"}}\n')
  const { service, conversations, post, startOver, model } = start()
  await post({ type: 'send', text: 'one' })
  const one = conversations.last('lobby')
  const two = (await startOver()).id
  const chosen = async id => (await model(undefined, `conversation=${id}`)).model
  assert.deepEqual([await chosen(one), await chosen(two)], ['opus', 'opus'])
  await service.chooseModel({ tool: 'claude', model: 'sonnet', conversation: two })
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model'), [{ stream: 'lobby', kind: 'model', data: modelEvent('claude', 'sonnet'), conversation: two }])
  assert.deepEqual([await chosen(one), await chosen(two), await engine.opened[0].modelChoice()], ['opus', 'sonnet', { claude: 'opus' }])
  await post({ type: 'send', text: 'two' })
  assert.deepEqual(await engine.opened[1].modelChoice(), { claude: 'sonnet' })
  const three = (await startOver()).id
  assert.equal(await chosen(three), 'sonnet')
  await service.chooseModel({ tool: 'claude', model: null, conversation: one })
  assert.deepEqual([await chosen(one), await chosen(two), await chosen(three)], [null, 'sonnet', 'sonnet'])
  await assert.rejects(model(undefined, 'conversation=x'), { statusCode: 404 })
})

test('lobby uses the newest project observation and an unobserved tool stays eligible', async t => {
  const now = Date.now(), opened = []
  const { root, stops } = await lobby(t)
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
  stops.push(() => service.dispose())
  await service.receive({ type: 'send', text: 'hello' })
  assert.deepEqual(opened, ['codex'])
})

test('lobby starts a fresh native session with saved history when its account switches', async t => {
  const { root, stops } = await lobby(t)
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
  stops.push(() => service.dispose())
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
    } finally { await service.dispose() }
  }
  assert.equal((await turn()).error, true)
  const stored = await readLimits(path.join(webStateDir(env), 'lobby'))
  assert.deepEqual(stored.entries.map(({ tool, account, reason }) => [tool, account, reason]), [['claude', 'default', 'usage-limit']])
  assert.equal(stored.usage['claude/default'].percent, 100)
  assert.equal((await turn()).text, 'backup answered')
  assert.equal(await readFile(limitsFile(project), 'utf8'), original)
})

function accountTurn(kind, { root, env, directory, stops }, agentCatalog) {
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
  stops.push(() => service.dispose())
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

test('a turn of a fixed-tool chat takes the account to use by the figures of now, also with an older catalog', async t => {
  const { root } = await lobby(t)
  const backup = await addAccount('claude', 'backup')
  const directory = path.join(root, 'limits'), bin = path.join(root, 'bin')
  await mkdir(bin)
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CLAUDE_CONFIG_DIR: '/fixture/owner' }
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
if (process.argv[2] === 'auth') console.log(JSON.stringify({ loggedIn: true }))
else console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture',
  result: process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(backup.dir)} ? 'backup' : 'default' }))
`, { mode: 0o755 })
  const chat = embeddedChat({ root, env, orchestrator: 'claude', limitsDirectory: directory })
  const day = 86_400_000, resetAt = new Date(Date.now() + 2 * day).toISOString(), soon = new Date(Date.now() + 3_600_000).toISOString()
  const figure = (account, percent, fiveHour = 0) => recordUsage(directory, { tool: 'claude', account, percent, resetAt,
    windows: [{ spanMs: 7 * day, percent, resetAt }, { spanMs: 5 * 3_600_000, percent: fiveHour, resetAt: soon }] })
  const turn = () => chat.turn('Go', new AbortController().signal)
  // No figures: the order of registration. The catalog is read here.
  assert.equal(await turn(), 'default')
  await figure('default', 60)
  await figure('backup', 20)
  assert.equal(await turn(), 'backup')
  await figure('backup', 80)
  assert.equal(await turn(), 'default')
  await figure('backup', 20, 90)
  assert.equal(await turn(), 'default')
})

test('a fixed chat is refused with the reset when the group of its selected model is full, and goes on with the other group', async t => {
  const { root } = await lobby(t)
  await addAccount('agy', 'backup')
  const directory = path.join(root, 'limits'), { env, calls } = await fakeCoordinator(root, 'agy')
  const resetAt = new Date(Date.now() + 3600000).toISOString()
  for (const account of ['default', 'backup']) await recordUsage(directory, { tool: 'agy', account, percent: 0, resetAt, groups: [{ id: '3p', percent: 100, resetAt }] })
  const turn = model => embeddedChat({ root, env, orchestrator: 'agy', limitsDirectory: directory, model }).turn('Go', new AbortController().signal)
  await assert.rejects(turn('claude-opus-5-5'), /No account is available for agy.*\d\d:\d\d/)
  await turn('gemini-neon')
  assert.deepEqual((await calls()).map(({ args }) => args[args.indexOf('--model') + 1]), ['gemini-neon'])
})

test('a fixed chat with one sign-in is refused at a full window of its selected model, and leaves a guessed reset to the tool', async t => {
  const { root } = await lobby(t)
  const directory = path.join(root, 'limits'), { env, calls } = await fakeCoordinator(root, 'agy')
  const resetAt = new Date(Date.now() + 3600000).toISOString()
  const full = (own, group) => recordUsage(directory, { tool: 'agy', percent: own, resetAt, groups: [{ id: '3p', percent: group, resetAt }] })
  const turn = model => embeddedChat({ root, env, orchestrator: 'agy', limitsDirectory: directory, model }).turn('Go', new AbortController().signal)
  const refused = /No account is available for agy.*\d\d:\d\d/
  await full(0, 100)
  await assert.rejects(turn('claude-opus-5-5'), refused)
  await turn('gemini-neon')
  await turn()
  await full(100, 0)
  await assert.rejects(turn('gemini-neon'), refused)
  await assert.rejects(turn(), refused)
  await turn('claude-opus-5-5')
  await full(0, 0)
  await recordLimit(directory, { kind: 'rate-limit', tool: 'agy' })
  await turn()
  assert.deepEqual((await calls()).map(({ args }) => args.includes('--model') ? args[args.indexOf('--model') + 1] : null), ['gemini-neon', null, 'claude-opus-5-5', null])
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
    const { root, stops } = await lobby(t)
    const backup = await addAccount('claude', 'backup')
    const state = path.join(root, 'backup-status')
    const directory = path.join(webStateDir(process.env), 'lobby')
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

    const turn = accountTurn(kind, { root, env, directory, stops }, async () => {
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
    const { root, stops } = await lobby(t)
    const state = path.join(root, 'status')
    const directory = path.join(webStateDir(process.env), 'lobby')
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
    const turn = accountTurn(kind, { root, env, directory, stops }, async () =>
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
    const { root, stops } = await lobby(t)
    const backup = await addAccount('claude', 'backup')
    const directory = path.join(webStateDir(process.env), 'lobby')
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
    const turn = accountTurn(kind, { root, env, directory, stops }, async () => buildCatalog({ claude: { installed: true, loggedIn: true,
      models: ['sonnet', 'opus'].map(model => ({ model, efforts: ['medium', 'high'], context: null })),
      accounts: ['default', 'backup'].map(label => ({ label, loggedIn: true })) } }))
    assert.equal(await turn(), 'backup')
  })
}

// A server that starts on the frames an earlier one left in the lobby's stream.
async function restarted(t, left, editorChat) {
  const { root, stops } = await lobby(t)
  const journal = createJournal({ dir: path.join(root, 'events') })
  for (const frame of left) journal.append('lobby', 'frame', frame)
  const start = () => {
    const service = create({ root, env: process.env, journal, services: {}, deps: { readSetup: async () => setup, editorChat } })
    stops.push(() => service.dispose())
    return service
  }
  return { start, frames: () => journal.since(0, ['lobby']).filter(({ kind }) => kind === 'frame').map(({ data }) => data) }
}

test('a lobby turn a stop cut ends once at the next start, says why, and the next message is a new turn', async t => {
  const engine = fakeEngine()
  const left = [{ type: 'start', text: 'one' }, { type: 'answer', text: 'done', error: false }, { type: 'start', text: 'two', speaker: 'claude' }, { type: 'progress', text: 'Half' }]
  const { start, frames } = await restarted(t, left, engine.editorChat)
  await start().cutShown
  const cut = { type: 'answer', error: true, cut: true, text: 'This turn was cut because the server restarted. Send a message to go on.', written: 'Half' }
  assert.deepEqual(frames(), [...left, cut])
  const service = start()
  await service.cutShown
  assert.deepEqual(frames(), [...left, cut])
  assert.equal(engine.opened.length, 0, 'no engine opens for it')
  await service.receive({ type: 'send', text: 'three' })
  assert.equal(frames().at(-1).text, 'three')
  await setUiLanguage('ko')
  start()
  assert.match(frames().at(-1).text, /서버가 재시작되어/)
})

test('the web client ends a cut turn and shows its text', { skip: !process.features.typescript }, async t => {
  const { start, frames } = await restarted(t, [{ type: 'start', text: 'one', speaker: 'claude' }, { type: 'progress', text: 'Half' }])
  const { reduceConversation } = await import('../web/src/chat/reduce.ts')
  const shown = () => frames().reduce((state, frame) => reduceConversation(state, frame), { messages: [], active: false, partial: '' })
  assert.equal(shown().active, true)
  await start().cutShown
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
${ENDS_WITH_THE_TEST}
`, { mode: 0o755 })
  const { service, post } = start({ ...process.env, GUSTA_TEST_PID: String(process.pid), PATH: bin + path.delimiter + process.env.PATH })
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
  assert.deepEqual(await service.chooseModel({ tool: 'claude', model: 'opus' }), modelState('claude', 'opus', models))
  assert.deepEqual(frames.map(({ kind, data }) => [kind, data]), [['model', modelEvent('claude', 'opus')]])
  assert.equal(opened.length, 0)
  await assert.rejects(service.chooseModel({ tool: 'claude', model: 'terra' }), { statusCode: 409, data: modelState('claude', 'opus', models) })

  await post({ type: 'send', text: 'hi' })
  const turn = opened[0].modelChoice()
  await service.chooseModel({ tool: 'claude', model: 'sonnet' })
  assert.deepEqual([await turn, await opened[0].modelChoice()], [{ claude: 'opus' }, { claude: 'sonnet' }])
  assert.equal(service.answering().length, 1)
  engine.answer()
  await startOver()
  assert.equal((await service.model()).model, 'sonnet')
  await service.dispose()
  assert.equal((await start().service.model()).model, 'sonnet')
})

test('no tool that can run leaves the lobby without a model to choose', async t => {
  const { start } = await lobby(t, { agentCatalog: async () => buildCatalog({ claude: { installed: false }, codex: { installed: false }, agy: { installed: false } }) })
  await recordLimit(path.join(webStateDir(process.env), 'lobby'), { kind: 'usage-limit', tool: 'claude' })
  const { service } = start()
  assert.deepEqual(await service.model(), modelState(null, null, []))
  await assert.rejects(service.chooseModel({ tool: 'claude', model: null }), { statusCode: 409 })
})

test('a lobby whose tools are all signed out has no tool until one is signed in', async t => {
  const none = modelState(null, null, [], [], { claude: 'signed-out' })
  const tools = ready('claude', 'codex')
  for (const entry of tools) entry.available = false
  const catalog = async () => buildCatalog({ claude: { installed: true, loggedIn: tools[0].available, models: [{ model: 'opus', efforts: ['high'], context: null }] } })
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
  assert.deepEqual(await service.model(), modelState('claude', null, ['opus']))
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
const noTool = modelState(null, null, [], [], { claude: 'signed-out', codex: 'signed-out' })

for (const [name, prepare] of [['one account', async () => {}], ['several accounts', () => addAccount('claude', 'backup')]]) {
  test(`with ${name} a sign-out of every tool after the lobby read them leaves no model to choose`, async t => {
    const { signedIn, deps } = signIns('claude', 'codex')
    const { start } = await lobby(t, deps)
    await prepare()
    const { service } = start()
    assert.deepEqual(await service.model(), modelState('claude', null, ['opus'], ['claude', 'codex']))
    signedIn.delete('claude')
    assert.deepEqual(await service.model(), modelState('codex', null, ['terra'], ['codex'], { claude: 'signed-out' }))
    signedIn.clear()
    // The choice comes first, with nothing that read the state before it.
    await assert.rejects(service.chooseModel({ tool: 'codex', model: 'terra' }), { statusCode: 409, data: noTool })
    assert.deepEqual(await service.model(), noTool)
    signedIn.add('codex')
    assert.deepEqual(await service.model(), modelState('codex', null, ['terra'], ['codex'], { claude: 'signed-out' }), 'nothing was stored')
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
  asked.length = 0
  engine.answer()
  assert.deepEqual(await service.model(), noTool)
  assert.ok(asked.some(([tool, account]) => tool === 'claude' && account === 'default'))
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').map(({ data }) => data), [modelEvent(null, null)])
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
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').map(({ data }) => data), [modelEvent(null, null)])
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
  const directory = path.join(webStateDir(process.env), 'lobby')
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
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').at(-1).data, modelEvent('codex', null))
  assert.deepEqual(await service.model(), modelState('codex', null, ['terra'], ['claude', 'codex'], { agy: 'not-installed' }))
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
  await recordLimit(path.join(webStateDir(process.env), 'lobby'), { kind: 'usage-limit', tool: 'claude', account: 'default', family: 'opus' })
  const ran = (await calls()).length
  await assert.rejects(ask(frames, post, 'Go on'), /usage limit|사용량 한도/)
  assert.equal((await calls()).length, ran, 'the limited model did not run')
  const limited = modelState('claude', 'opus', models)
  // The last turn's model is known until the server stops.
  assert.deepEqual(await service.model(), { ...limited, ran: { model: 'opus', name: 'opus' } })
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
  const limit = entry => recordLimit(path.join(webStateDir(process.env), 'lobby'), { kind: 'usage-limit', account: 'default', ...entry })
  await limit({ tool: 'codex' })
  const { service, post } = start(env)
  const { models } = await service.chooseModel({ tool: 'claude', model: 'opus' })
  await ask(frames, post, 'Go')
  await limit({ tool: 'claude', family: 'opus' })
  await assert.rejects(ask(frames, post, 'Go on'), /usage limit|사용량 한도/)
  const limited = modelState('claude', 'opus', models, ['claude', 'codex'])
  assert.deepEqual(await service.model(), { ...limited, ran: { model: 'opus', name: 'opus' } })
  assert.deepEqual(await start(env).service.model(), limited)
  await service.chooseModel({ tool: 'claude', model: 'sonnet' })
  await ask(frames, post, 'Go on')
  const { tool, args } = (await calls()).at(-1)
  assert.deepEqual([tool, args[args.indexOf('--model') + 1]], ['claude', 'sonnet'])
})

test('the lobby counts agy by the group of the model it would run, with the whole catalog at hand', async t => {
  const { root, frames, start } = await lobby(t, { agentCatalog: async () => buildCatalog({
    agy: { installed: true, loggedIn: true, models: ['gemini-neon', 'claude-opus-5-5'].map(model => ({ model, efforts: ['high'], context: null })) },
    claude: { installed: true, loggedIn: true, models: [{ model: 'sonnet', efforts: ['high'], context: null }] },
  }) })
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'agy')
  await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
  await writeFile(globalSettingsFile(), '# SETTINGS\n\n- agents: agy,claude\n')
  const { service, post } = start(env)
  const at = hours => new Date(Date.now() + hours * 3600000).toISOString()
  const full = (own, group) => recordUsage(path.join(webStateDir(process.env), 'lobby'), { tool: 'agy', percent: own, resetAt: at(2), groups: [{ id: '3p', percent: group, resetAt: at(1) }] })
  const turn = async () => {
    await ask(frames, post, 'Go')
    const { tool, args } = (await calls()).at(-1)
    return [tool, args.includes('--model') ? args[args.indexOf('--model') + 1] : null]
  }
  // Automatic: the own setting of agy is full, whatever room its other group has.
  await full(100, 0)
  assert.deepEqual(await turn(), ['claude', null])
  // Chosen: refused until its own group resets, also when the other one resets earlier. Another model goes on.
  await service.chooseModel({ choice: { tool: 'agy' } })
  await full(100, 100)
  await assert.rejects(turn(), error => /agy.*(usage limit|사용량 한도)/.test(error.message) && !error.message.includes('opus'))
  await full(100, 0)
  await service.chooseModel({ tool: 'agy', model: 'claude-opus-5-5' })
  assert.deepEqual(await turn(), ['agy', 'claude-opus-5-5'])
  await full(0, 100)
  await assert.rejects(turn(), /agy\/[a-z+]*opus/)
  assert.deepEqual((await calls()).map(({ tool }) => tool).filter((tool, index, all) => tool !== all[index - 1]), ['claude', 'agy'])
})

test('with one sign-in for each tool the automatic lobby reads the switch rule by the group of the model it would run', async t => {
  const engine = fakeEngine()
  const agy = ['gemini-neon', 'claude-opus-5-5']
  const { start } = await lobby(t, { editorChat: engine.editorChat, readSetup: async () => ({ ...setup, policy: { ...setup.policy, tools: ['agy', 'claude'], switchAt: 90 }, tools: ready('agy', 'claude') }),
    agentCatalog: async () => buildCatalog({ agy: { installed: true, loggedIn: true, models: agy.map(model => ({ model, efforts: ['high'], context: null })) } }) })
  const { service, post } = start()
  await post({ type: 'send', text: 'hi' })
  const resetAt = new Date(Date.now() + 3600000).toISOString()
  const route = async (own, group, model) => {
    await recordUsage(path.join(webStateDir(process.env), 'lobby'), { tool: 'agy', percent: own, resetAt, groups: [{ id: '3p', percent: group, resetAt }] })
    // Each time as a conversation that keeps no tool yet.
    await service.chooseModel({ choice: { tool: null } })
    return (await engine.opened[0].selectRoute(undefined, model ? { agy: model } : {})).tool
  }
  const [mine, other] = agy
  assert.deepEqual([await route(10, 95, other), await route(10, 95, mine), await route(10, 95)], ['claude', 'agy', 'agy'])
  assert.deepEqual([await route(95, 10, other), await route(95, 10, mine), await route(95, 10)], ['agy', 'claude', 'claude'])
  await service.dispose()
})

// Claude, Codex and their accounts as a catalog, both with fake programs that note their calls.
async function twoTools(t, { agents = 'claude,codex', orchestrator, backup = false, ...deps } = {}) {
  const models = { claude: ['opus', 'sonnet'], codex: ['terra'] }
  const { root, frames, start } = await lobby(t, { readSetup: async () => ({ ...setup, policy: { ...setup.policy, tools: agents.split(',') } }), ...deps, agentCatalog: async () => buildCatalog(Object.fromEntries(Object.entries(models).map(([tool, names]) =>
    [tool, { installed: true, loggedIn: true, models: names.map(model => ({ model, efforts: ['high'], context: null })),
      accounts: accounts(tool).concat({ label: 'default' }).reverse().map(({ label }) => ({ label, loggedIn: true })) }]))) })
  if (backup) await addAccount('claude', 'backup')
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
  await writeFile(globalSettingsFile(), `# SETTINGS\n\n- agents: ${agents}\n${orchestrator ? `- orchestrator: ${orchestrator}\n` : ''}`)
  const { service, post } = start(env)
  const directory = path.join(webStateDir(process.env), 'lobby')
  return { frames, start: () => start(env), service, post, calls, directory, choose: tool => service.chooseModel({ choice: { tool } }),
    async turn(text = 'Go') {
      await ask(frames, post, text)
      return (await calls()).at(-1)
    } }
}

for (const backup of [false, true]) {
  test(`with ${backup ? 'several accounts' : 'one account'} the chosen tool runs before the orchestrator setting, the policy's order and its switch rule`, async t => {
    const { service, choose, turn, directory } = await twoTools(t, { orchestrator: 'claude', backup })
    await recordUsage(directory, { tool: 'codex', percent: 95 })
    assert.equal((await turn('first words')).tool, 'claude')
    await choose('codex')
    const moved = await turn()
    assert.equal(moved.tool, 'codex')
    assert.ok(!moved.args.includes('resume'), 'a new session')
    assert.match(moved.prompt, /Prior conversation.*first words/)
    assert.ok((await turn()).args.includes('resume'), 'the session of the chosen tool goes on')

    const automatic = await choose(null)
    assert.deepEqual([automatic.choice, automatic.tool], [{ tool: null }, 'claude'], 'not the tool of the last turn')
    assert.equal((await turn()).tool, 'claude')
    assert.equal((await service.model()).tool, 'claude')
  })
}

// Records the pace of accounts in percent a day, by a weekly window that resets in five days.
function paces(directory) {
  const day = 86_400_000
  return async figures => {
    const resetAt = new Date(Date.now() + 5 * day).toISOString(), soon = new Date(Date.now() + 3_600_000).toISOString()
    for (const [key, [pace, fiveHour = 0]] of Object.entries(figures)) {
      const [tool, account = 'default'] = key.split('/'), percent = 100 - pace * 5
      await recordUsage(directory, { tool, account, percent, resetAt, windows: [{ spanMs: 7 * day, percent, resetAt }, { spanMs: 5 * 3_600_000, percent: fiveHour, resetAt: soon }] })
    }
  }
}

for (const backup of [false, true]) {
  const named = `with ${backup ? 'several accounts' : 'one sign-in for each tool'}`
  // The pace of the default tool, on its best account.
  const claude = pace => ({ claude: [pace], ...backup && { 'claude/backup': [pace - 1] } })

  test(`${named} an automatic conversation takes the highest score and leaves its tool only for one beyond the keeping factor`, async t => {
    const { start, service, turn, directory } = await twoTools(t, { backup }), record = paces(directory)
    await record({ ...claude(14), codex: [18] })
    assert.equal((await turn('first words')).tool, 'codex')
    await record({ ...claude(18), codex: [14] })
    const stayed = await turn()
    assert.deepEqual([stayed.tool, stayed.args.includes('resume')], ['codex', true], '1.086 against 1.1')
    await record(claude(20))
    assert.equal((await service.model()).tool, 'codex', 'the tool of the last turn')
    const moved = await turn()
    assert.equal(moved.tool, 'claude')
    assert.match(moved.prompt, /Prior conversation.*first words/)
    await record({ codex: [20], ...claude(18) })
    assert.equal((await turn()).tool, 'claude')
    await service.dispose()
    assert.equal((await start().service.model()).tool, 'claude', 'it is kept over a restart')
  })

  test(`${named} the orchestrator setting raises its tool, and the ranking and the usage can outweigh it`, async t => {
    let ranking = null
    const { service, choose, turn, directory } = await twoTools(t, { backup, orchestrator: 'codex', readStrengths: async () => ({ ranking: ranking && { scores: { orchestrate: ranking } } }) }), record = paces(directory)
    assert.equal((await service.model()).tool, 'codex', 'without any figure the setting names the tool')
    await record({ ...claude(18), codex: [14] })
    assert.equal((await turn()).tool, 'codex')
    await choose(null)
    await record(claude(20))
    assert.equal((await turn()).tool, 'claude')
    await choose(null)
    await record({ ...claude(14), codex: [14] })
    ranking = { 'fable@5.2': 100, 'astra@6.3': 80 }
    assert.equal((await turn()).tool, 'claude')
    // Neither figures nor a ranking: the conversation stays, also beside the tool of the setting.
    ranking = null
    await rm(limitsFile(directory))
    assert.equal((await turn()).tool, 'claude')
  })

  test(`${named} reading the state remembers no tool`, async t => {
    const { service, turn, directory } = await twoTools(t, { backup }), record = paces(directory)
    await record({ ...claude(5), codex: [14] })
    assert.equal((await service.model()).tool, 'codex')
    await record(claude(16))
    assert.equal((await turn()).tool, 'claude')
  })

  test(`${named} a chosen tool stays at any pace, and automatic then starts afresh`, async t => {
    const { choose, turn, directory } = await twoTools(t, { backup }), record = paces(directory)
    await record({ ...claude(5), codex: [12] })
    await choose('claude')
    assert.equal((await turn()).tool, 'claude')
    await choose(null)
    assert.equal((await turn()).tool, 'codex')
    await record(claude(14))
    assert.equal((await turn()).tool, 'codex')
    await choose(null)
    assert.equal((await turn()).tool, 'claude')
  })

  test(`${named} a refused turn leaves the tool that the conversation runs on`, async t => {
    const { frames, post, turn, directory } = await twoTools(t, { backup }), record = paces(directory)
    await record({ ...claude(5), codex: [12] })
    assert.equal((await turn()).tool, 'codex')
    const resetAt = new Date(Date.now() + 3_600_000).toISOString()
    for (const [tool, account] of [['claude', 'default'], ['claude', 'backup'], ['codex', 'default']]) await recordLimit(directory, { kind: 'usage-limit', tool, account, resetAt })
    await assert.rejects(ask(frames, post, 'Go on'), /Every allowed account|허용된 모든 계정/)
    await rm(limitsFile(directory))
    await record({ ...claude(14), codex: [12] })
    assert.equal((await turn()).tool, 'codex')
  })
}

test('a changed orchestrator setting moves a conversation only with more usage left, the route has the score, and a chosen tool takes its account by the figures of now', async t => {
  const engine = fakeEngine(), { deps } = signIns('claude', 'codex')
  const { start } = await lobby(t, { ...deps, editorChat: engine.editorChat })
  await addAccount('claude', 'backup')
  const record = paces(path.join(webStateDir(process.env), 'lobby'))
  const orchestrator = async tool => {
    await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
    await writeFile(globalSettingsFile(), `# SETTINGS\n\n- agents: claude,codex\n- orchestrator: ${tool}\n`)
  }
  await orchestrator('claude')
  await record({ claude: [14], 'claude/backup': [6], codex: [14] })
  const { service, post } = start()
  await post({ type: 'send', text: 'hi' })
  const route = async () => engine.opened[0].selectRoute(undefined, await engine.opened[0].modelChoice())
  const { tool, account, kind, scores } = await route()
  assert.deepEqual([tool, account, kind], ['claude', 'default', 'orchestrate'])
  assert.deepEqual(scores.map(({ tool, account, parts, reasons }) => [tool, account, parts.preference, reasons]),
    [['claude', 'default', 1.1, undefined], ['codex', 'default', 1, undefined], ['claude', 'backup', 1.1, ['low-pace']]])
  await orchestrator('codex')
  assert.equal((await route()).tool, 'claude')
  await record({ codex: [16] })
  assert.equal((await route()).tool, 'codex')
  engine.answer()
  await service.chooseModel({ choice: { tool: 'claude' } })
  await record({ claude: [14, 95], 'claude/backup': [8] })
  assert.deepEqual((({ tool, account }) => [tool, account])(await route()), ['claude', 'backup'])
})

test('a chosen tool counts for the first turn of a conversation, and after a restart', async t => {
  const engine = fakeEngine()
  const { deps } = signIns('claude', 'codex')
  const { start } = await lobby(t, { ...deps, editorChat: engine.editorChat })
  const { service, post } = start()
  await service.chooseModel({ choice: { tool: 'codex' } })
  await post({ type: 'send', text: 'hi' })
  assert.equal(engine.opened[0].provider, 'codex')
  await service.dispose()
  await start().post({ type: 'send', text: 'hi' })
  assert.equal(engine.opened[1].provider, 'codex')
})

test('a turn that works keeps its tool when the choice changes, and the next one takes the new tool', async t => {
  const engine = fakeEngine()
  const { deps } = signIns('claude', 'codex')
  const { frames, start } = await lobby(t, { ...deps, editorChat: engine.editorChat })
  const { service, post } = start()
  // As the engine starts a turn: first the choices, then the route.
  const begin = () => engine.opened[0].modelChoice()
  const route = async models => (await engine.opened[0].selectRoute(undefined, await models)).tool
  await post({ type: 'send', text: 'one' })
  const first = begin()
  await service.chooseModel({ choice: { tool: 'codex' } })
  assert.equal(await route(first), 'claude', 'the choice came before the route was found')
  assert.equal((await service.model()).tool, 'codex')
  engine.answer()
  const second = begin()
  await service.chooseModel({ choice: { tool: null } })
  assert.equal(await route(second), 'codex')
  assert.equal((await service.model()).tool, 'claude')
  engine.answer()
  assert.equal(await route(begin()), 'claude')
  assert.deepEqual(frames.filter(({ kind }) => kind === 'model').map(({ data }) => data),
    [{ choice: { tool: 'codex' }, tool: 'codex', model: null }, modelEvent('claude', null)], 'no device heard of the tool of a turn before')
})

test('a chosen tool moves to another account of its own at a limit and is refused when every one is, while automatic goes on', async t => {
  const { frames, service, post, choose, turn, calls, directory } = await twoTools(t, { backup: true })
  const limit = account => recordLimit(directory, { kind: 'usage-limit', tool: 'claude', account })
  await choose('claude')
  await turn()
  await limit('default')
  const other = await turn()
  assert.equal(other.tool, 'claude')
  assert.ok(!other.args.includes('--resume'), 'another account has a session of its own')
  await limit('backup')
  const ran = (await calls()).length
  await assert.rejects(ask(frames, post, 'Go on'), /claude.*(usage limit|사용량 한도)/)
  assert.equal((await calls()).length, ran, 'no tool ran')
  const refused = frames.at(-1).data
  assert.deepEqual([refused.type, refused.error], ['answer', true])
  assert.deepEqual((({ choice, tool }) => ({ choice, tool }))(await service.model()), { choice: { tool: 'claude' }, tool: 'claude' })
  await choose(null)
  assert.equal((await turn()).tool, 'codex')
})

for (const [name, prepare] of [['one account', async () => {}], ['several accounts', () => addAccount('claude', 'backup')]]) {
  test(`with ${name} a chosen tool whose sign-in ended is refused with that reason until it is signed in again`, async t => {
    const engine = fakeEngine()
    const { signedIn, deps } = signIns('claude', 'codex')
    const { start } = await lobby(t, { ...deps, editorChat: engine.editorChat })
    await prepare()
    const { service, post } = start()
    await service.chooseModel({ choice: { tool: 'claude' } })
    await post({ type: 'send', text: 'hi' })
    const route = async failed => engine.opened[0].selectRoute(failed, await engine.opened[0].modelChoice())
    assert.equal((await route()).tool, 'claude')
    engine.answer()
    signedIn.delete('claude')
    await service.model()
    await assert.rejects(route(), { statusCode: 409, message: /claude.*(not signed in|로그인되어 있지)/ })
    await assert.rejects(route({ tool: 'claude', account: 'default', reason: 'auth' }), { statusCode: 409, message: /claude.*(not signed in|로그인되어 있지)/ })
    const now = await service.model()
    assert.deepEqual([now.choice, now.tool, now.tools], [{ tool: 'claude' }, 'claude', toolStates(['codex'], { claude: 'signed-out' })])
    signedIn.add('claude')
    assert.equal((await route()).tool, 'claude')
    assert.deepEqual((await service.model()).tools, toolStates(['claude', 'codex']))
  })
}

test('the state lists every tool with the reason of one that cannot run, and a tool the policy drops is refused', async t => {
  const { signedIn, deps } = signIns('claude', 'codex')
  const engine = fakeEngine()
  const { start } = await lobby(t, { ...deps, editorChat: engine.editorChat })
  const agents = async names => {
    await mkdir(path.dirname(globalSettingsFile()), { recursive: true })
    await writeFile(globalSettingsFile(), `# SETTINGS\n\n- agents: ${names}\n`)
  }
  const { service, post } = start()
  signedIn.delete('codex')
  assert.deepEqual((await service.model()).tools, toolStates(['claude'], { codex: 'signed-out', agy: 'not-installed' }))
  await assert.rejects(service.chooseModel({ choice: { tool: 'codex' } }), { statusCode: 409, data: { ...await service.model(), reason: 'signed-out' } })
  await assert.rejects(service.chooseModel({ choice: { tool: 'agy' } }), { statusCode: 409, data: { ...await service.model(), reason: 'not-installed' } })
  // The owner signs in: the next look shows it.
  signedIn.add('codex')
  assert.deepEqual((await service.model()).tools, toolStates(['claude', 'codex']))
  await service.chooseModel({ choice: { tool: 'codex' } })
  await agents('claude')
  assert.deepEqual((await service.model()).tools, toolStates(['claude'], { codex: 'not-allowed' }))
  await assert.rejects(post({ type: 'send', text: 'hi' }), { statusCode: 409, message: /agents.*codex|codex.*agents/ })
  assert.equal(engine.opened.length, 0)
})

test('during an update of the agent tools the lobby keeps a message and a command, and each goes on by itself after it', async t => {
  const { opened, received, editorChat: open } = fakeEngine(), carried = []
  const owner = { on: true, paused: () => owner.on, holding: name => owner.on && name === 'tools' }
  const editorChat = async options => ({ ...await open(options), carry: async ({ entries = [] } = {}) => { carried.push(entries.map(({ text }) => text)) } })
  const { frames, start } = await lobby(t, { editorChat })
  const { post, service, conversations } = start(process.env, { owner })
  await post({ type: 'send', text: 'one' })
  await post({ type: 'send', text: '/status' })
  assert.deepEqual([opened.length, frames.filter(({ data }) => data.type === 'waiting').map(({ data }) => data.text), service.answering()], [0, ['one'], []])
  owner.on = false
  await service.deliverKept()
  assert.deepEqual(received.map(([, { type, text }]) => [type, text]), [['send', '/status']])
  assert.deepEqual(carried.filter(texts => texts.length), [['one']])
  await stop(service, conversations)
})

test('commands that waited for the agent tools outlast a restart and a move, and each reaches its conversation only after the turn before it', async t => {
  const { opened, received, answer, editorChat } = fakeEngine()
  const owner = { tools: true, move: false, paused: () => owner.tools || owner.move, holding: name => owner.tools && name === 'tools' }
  const { frames, start } = await lobby(t, { editorChat })
  const first = start(process.env, { owner })
  await first.post({ type: 'send', text: '/status' })
  await first.post({ type: 'send', text: '/yammy go' })
  // The owner's move begins before the update has ended, and restarts the server.
  owner.move = true
  owner.tools = false
  await first.service.deliverKept()
  assert.equal(opened.length, 0)
  await stop(first.service, first.conversations)
  const { service, conversations } = start(process.env, { owner })
  owner.move = false
  await service.deliverKept()
  const texts = () => received.map(([, { text }]) => text)
  assert.deepEqual(texts(), ['/status'])
  answer()
  for (let n = 0; texts().length < 2; n++) { assert.ok(n < 100); await delay(10) }
  assert.deepEqual(texts(), ['/status', '/yammy go'])
  assert.equal(frames.some(({ data }) => ['notice', 'waiting'].includes(data.type)), false)
  // Nothing is given twice.
  answer()
  await service.deliverKept()
  await stop(service, conversations)
  const again = start(process.env, { owner })
  await again.service.deliverKept()
  assert.equal(received.length, 2)
})

test('the real engine runs two commands that waited for the agent tools one after the other and refuses neither', async t => {
  const { root, frames, start } = await lobby(t)
  const { env } = await fakeCoordinator(root, 'claude')
  const owner = { on: true, paused: () => owner.on, holding: name => owner.on && name === 'tools' }
  const { post, service } = start(env, { owner })
  await post({ type: 'send', text: '/status' })
  await post({ type: 'send', text: '/status' })
  owner.on = false
  await service.deliverKept()
  const of = type => frames.filter(({ data }) => data.type === type).map(({ data }) => data)
  for (let n = 0; of('answer').length < 2; n++) { assert.ok(n < 400, JSON.stringify(frames.map(({ data }) => data))); await delay(25) }
  assert.deepEqual([of('start').map(({ text }) => text), of('notice')], [['/status', '/status'], []])
})

test('an earlier version gets no command that waited for the agent tools: its conversation says that it did not run', async t => {
  const { received, editorChat } = fakeEngine(), owner = { on: true, paused: () => owner.on, holding: name => owner.on && name === 'tools' }
  const { start } = await lobby(t, { editorChat })
  const first = start(process.env, { owner })
  await first.post({ type: 'send', text: '/status' })
  const conversation = first.conversations.last('lobby'), file = heldFile(process.env, 'lobby')
  await stop(first.service, first.conversations)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).length, 1)
  leaveAsCut({ env: process.env })
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  const told = createJournal({ dir: path.join(webStateDir(process.env), 'events') }).since(0, ['lobby']).filter(({ data }) => data.type === 'notice')
  assert.deepEqual(told.map(event => [event.conversation, /did not run|실행되지 않았습니다/.test(event.data.text)]), [[conversation, true]])
  owner.on = false
  await start(process.env, { owner }).service.deliverKept()
  assert.equal(received.length, 0)
})

test('the real engine runs a message and a command that waited for the agent tools without an engine, the message first, and refuses neither', async t => {
  const { root, frames, start } = await lobby(t)
  const { env } = await fakeCoordinator(root, 'claude')
  const owner = { on: true, paused: () => owner.on, holding: name => owner.on && name === 'tools' }
  const { post, service } = start(env, { owner })
  await post({ type: 'send', text: 'hello' })
  await post({ type: 'send', text: '/status' })
  owner.on = false
  await service.deliverKept()
  const of = type => frames.filter(({ data }) => data.type === type).map(({ data }) => data)
  for (let n = 0; of('answer').length < 2; n++) { assert.ok(n < 400, JSON.stringify(frames.map(({ data }) => data))); await delay(25) }
  assert.deepEqual([of('start').map(({ text }) => text), of('notice')], [['hello', '/status'], []])
  await assert.rejects(readFile(heldFile(env, 'lobby')), { code: 'ENOENT' })
})

test('an answer to an open proposal that waits for the agent tools holds a move and runs once, and one whose proposal a restart ended says that it did not run', async t => {
  const { received, answer, editorChat } = fakeEngine()
  const owner = { on: false, paused: () => owner.on, holding: name => owner.on && name === 'tools' }
  const { frames, start } = await lobby(t, { editorChat })
  const first = start(process.env, { owner })
  await first.post({ type: 'send', text: 'plan' })
  const conversation = first.conversations.last('lobby'), decisions = () => received.filter(([, { type }]) => type === 'decision').map(([, { id }]) => id)
  answer(conversation, { approval: { id: 'p1', action: 'work' } })
  assert.deepEqual(first.service.answering(), [])
  owner.on = true
  await first.post({ type: 'decision', id: 'p1', approve: true })
  // A move that asks now waits: its restart would end the proposal.
  assert.deepEqual([decisions(), first.service.answering()], [[], [conversation]])
  owner.on = false
  await first.service.deliverKept()
  assert.deepEqual([decisions(), first.service.answering()], [['p1'], []])
  await first.service.deliverKept()
  assert.deepEqual(decisions(), ['p1'])
  // The owner lets the move cut it, or the server ends another way.
  owner.on = true
  await first.post({ type: 'decision', id: 'p1', approve: true })
  await stop(first.service, first.conversations)
  owner.on = false
  const again = start(process.env, { owner })
  assert.deepEqual(again.service.answering(), [])
  await again.service.deliverKept()
  assert.deepEqual(decisions(), ['p1'])
  assert.deepEqual(frames.filter(({ data }) => data.type === 'notice').map(({ conversation: id, data }) => [id, /no longer open|열려 있지 않습니다/.test(data.text)]), [[conversation, true]])
  await assert.rejects(readFile(heldFile(process.env, 'lobby')), { code: 'ENOENT' })
})

test('the real engine starts an approved proposal that waited for the agent tools once and a move waits for that, and the command sent after it runs by itself', { skip: process.platform === 'win32' }, async t => {
  const { root, frames, journal, start, stops } = await lobby(t)
  const { env: found } = await fakeCoordinator(root, 'claude')
  // The server of the lobby reads the usage of the accounts each day. Without its record the run of the plan starts that read,
  // a process that outlives the test and asks the tools of the machine.
  await mkdir(path.dirname(serverFile(process.env)), { recursive: true })
  await writeFile(serverFile(process.env), '{}')
  const { env, running, ended } = await runningPlan(t, root, path.dirname(root))
  stops.push(ended)
  const owner = { on: false, paused: () => owner.on, holding: name => owner.on && name === 'tools' }
  const { post, service, conversations } = start({ ...env, PATH: found.PATH }, { owner })
  const of = type => frames.filter(({ data }) => data.type === type).map(({ data }) => data)
  const until = async met => { for (let n = 0; !met(); n++) { assert.ok(n < 800, JSON.stringify(frames.map(({ data }) => data))); await delay(25) } }
  await post({ type: 'send', text: '/stop sample' })
  await until(() => of('answer').length)
  const { approval } = of('answer')[0], conversation = conversations.last('lobby')
  assert.equal(approval.action, 'stop')
  owner.on = true
  await post({ type: 'decision', id: approval.id, approve: true })
  await post({ type: 'send', text: '/status sample' })
  assert.deepEqual([of('start').length, service.answering(), await running()], [1, [conversation], true])
  // What a move sees as the turn of the approval starts, and that the work it approved has not ended before.
  const atStart = []
  journal.subscribe(({ data }) => { if (data.type === 'start') atStart.push([data.text, service.answering(), of('answer').filter(({ completed }) => completed).length]) })
  owner.on = false
  await service.deliverKept()
  await until(() => of('answer').length === 3)
  assert.deepEqual(atStart[0], ['/approve', [conversation], 0])
  assert.deepEqual([of('start').map(({ text }) => text), of('notice')], [['/stop sample', '/approve', '/status sample'], []])
  assert.deepEqual(of('answer').map(({ completed, error }) => [completed ?? null, error]), [[null, false], [{ action: 'stop', work: 'sample' }, false], [null, false]])
  assert.deepEqual(service.answering(), [])
  await assert.rejects(readFile(heldFile(env, 'lobby')), { code: 'ENOENT' })
  // Nothing is given twice.
  await service.deliverKept()
  await delay(50)
  assert.equal(of('start').length, 3)
})

function warningsOf(t) {
  const warnings = []
  const warned = warning => warnings.push(warning.message)
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))
  return warnings
}

test('a figure that only the server\'s record held gives the account a pace in the project\'s routing', async t => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-share-usage-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const env = { XDG_STATE_HOME: path.join(temporary, 'state') }, root = path.join(temporary, 'sample'), now = Date.now()
  await mkdir(root)
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['init', '--quiet', root])
  const runtime = await limitsRuntime(root), resetAt = new Date(now + 3 * 86400000).toISOString()
  const held = { tool: 'codex', account: 'backup', percent: 30, resetAt, at: new Date(now).toISOString(), windows: [{ percent: 30, resetAt, spanMs: 7 * 86400000 }] }
  await recordUsage(lobbyDirectory(env), held)
  // What a session of the project reported later than the server read stands.
  const later = { tool: 'claude', account: 'default', percent: 60, resetAt: null, at: new Date(now + 1000).toISOString() }
  await recordUsage(runtime, later)
  await recordUsage(lobbyDirectory(env), { ...later, percent: 10, at: new Date(now - 1000).toISOString() })
  assert.equal(routingPace(await readLimits(runtime), ['claude', 'codex'], now)['codex/backup'], undefined)
  const context = { env, services: { projects: { list: async () => [{ name: 'sample', root }] } }, deps: { projectAccess: async () => null } }
  assert.deepEqual(await shareAccountUsage(context), ['sample'])
  const store = await readLimits(runtime)
  assert.ok(routingPace(store, ['claude', 'codex'], now)['codex/backup'] > 0)
  assert.equal(store.usage['claude/default'].percent, 60)
})

test('a project whose write fails or is late keeps its record, the others are written and one warning names it', async t => {
  const warnings = warningsOf(t), written = []
  const projects = ['closed', 'slow', 'open'].map(name => ({ name, root: `/srv/secret/${name}` }))
  const figures = [{ tool: 'claude', account: 'default', percent: 40, resetAt: null, at: new Date().toISOString() }]
  const context = { env: {}, services: { projects: { list: async () => projects } }, deps: { shareMs: 20,
    readLimits: async () => { throw new Error('the server\'s record is not read for figures that are given') },
    shareUsage: ({ name, root }, given) => name === 'closed' ? Promise.reject(new Error(`EACCES ${root}`)) : name === 'slow' ? new Promise(() => {}) : written.push([name, given]) } }
  assert.deepEqual(await shareAccountUsage(context, figures), ['open'])
  assert.deepEqual(written, [['open', figures]])
  await delay(10)
  assert.deepEqual(warnings, ['closed', 'slow'].map(name => `The usage figures were not written into the limits record of the project ${name}.`))
  // Without a figure nothing is written, and one named project is written alone.
  assert.deepEqual(await shareAccountUsage(context, []), [])
  assert.deepEqual(await shareAccountUsage(context, figures, [projects[2]]), ['open'])
  assert.equal(written.length, 2)
})

test('with the two users the record is written by the project user through the copy the rooms run', async t => {
  const fed = [], figures = [{ tool: 'claude', account: 'default', percent: 40, resetAt: null, at: new Date().toISOString() }]
  const projects = [{ name: 'one', root: '/srv/one' }, { name: 'two', root: '/srv/two' }]
  const context = { env: {}, services: { projects: { list: async () => projects } }, deps: {
    projectAccess: async () => ({ copy: '/opt/copy' }), asProjectUser: async argv => ['sudo', '-n', '-u', 'work', '--', ...argv],
    feed: async (argv, options) => { fed.push([argv, options.cwd, JSON.parse(options.input), options.timeout > 0]) } } }
  assert.deepEqual(await shareAccountUsage(context, figures), ['one', 'two'])
  const argv = ['sudo', '-n', '-u', 'work', '--', '/opt/copy/bin/node', '/opt/copy/gusta/bin/gusta.mjs', 'accounts', 'record']
  // One command per project and nothing else: no tool is asked.
  assert.deepEqual(fed, projects.map(({ root }) => [argv, root, { figures }, true]))
})
