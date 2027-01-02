import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, stat, truncate, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FILE_LIMITS, filesIn, labelOf, listFiles, useFiles } from '../src/chat-files.mjs'
import { openConversation } from '../src/conversations.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { planPrompt } from '../src/omakase-talk.mjs'
import { webStateDir } from '../src/web-contract.mjs'
import { createConversations } from '../src/web-conversations.mjs'
import { create as createFiles, projectFilesFolder } from '../src/web-files.mjs'
import { routes } from '../src/web-handover.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { create as createLobby } from '../src/web-lobby.mjs'
import { create as createRooms } from '../src/web-rooms.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { lockKit } from './helpers/kit.mjs'
import { git } from './helpers/work-fixture.mjs'

const message = text => ({ type: 'send', text })
const contents = text => Readable.from([Buffer.from(text)])
const provider = 'claude'
const place = 'room:sample'
const time = value => new Date(value).toISOString()

async function setup(t, projectAccess = async () => null) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-file-messages-')))
  const stops = [], previousState = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(dir, 'state')
  t.after(async () => {
    try { for (const service of stops) await service.dispose() }
    finally {
      if (previousState === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = previousState
      await rm(dir, { recursive: true, force: true })
    }
  })
  const env = { ...process.env }, root = path.join(dir, 'project')
  await mkdir(path.join(root, 'spec'), { recursive: true })
  await git(root, 'init', '-q')
  lockKit(root)
  await mkdir(path.join(root, '.claude/skills/gusta'), { recursive: true })
  await writeFile(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: bypass\n')
  let now = 10000
  const record = { id: 'sample', name: 'Sample', root }
  const journal = createJournal({ dir: path.join(dir, 'journal') })
  const services = { projects: { find: async id => id === record.id ? record : undefined, list: async () => [record] } }
  const conversations = services.conversations = createConversations({ dir, journal, store: () => openConversation(root), clock: () => now })
  const received = []
  const context = {
    env, root, journal, services, clock: () => now, controlUrl: 'http://127.0.0.1:4600',
    deps: {
      projectAccess, accountSignIn: async () => true, ownModel: async () => null,
      workspaces: { hasStart: async () => true, findWorkspace: async () => null, sweepWorkspaces: async () => [] },
      editorChat: async ({ emit }) => {
        let running = false
        return { dispose() {}, async receive(frame, { onAccepted } = {}) {
          received.push(frame)
          if (frame.type !== 'send') return
          if (frame.text.startsWith('Refuse ')) return emit({ type: 'notice', text: 'Message refused.' })
          await onAccepted?.()
          if (running) return emit({ type: 'waiting', id: 'wait-' + received.length, text: frame.text })
          emit({ type: 'start', text: frame.text, speaker: frame.text.startsWith('/') ? null : provider })
          running = !frame.text.startsWith('/')
          if (!running) emit({ type: 'answer', text: 'Shown.' })
        } }
      },
    },
  }
  const start = create => {
    const service = create(context)
    stops.unshift(service)
    return service
  }
  stops.push(conversations)
  const files = services.files = createFiles(context)
  const upload = (target, name, text = name) => files.write(target, { name, stream: contents(text) })
  return { context, services, received, start, upload, advance: () => (now += 10000),
    roomFolder: await projectFilesFolder(root), lobbyFolder: path.join(webStateDir(env), 'lobby', 'files') }
}

test('room intake binds owner labels even when waiting, renews on plain text, and ignores external and refused labels', async t => {
  const { services, start, upload, advance, roomFolder } = await setup(t)
  const rooms = start(createRooms)
  const external = await upload(place, 'external.txt'), refused = await upload(place, 'refused.txt')
  const first = await upload(place, 'first.txt'), later = await upload(place, 'later.txt')
  const { id } = await services.conversations.create(place)
  const send = (text, options) => rooms.receive('sample', { ...message(text), conversation: id }, options)
  advance()
  await send(external.label, { external: true })
  advance()
  await send(first.label)
  advance()
  await send(later.label)
  const renewedAt = time(advance())
  await send('A later message without a file')
  advance()
  await send('Refuse this\n' + refused.label)
  await rooms.dispose()
  const records = new Map((await listFiles({ folder: roomFolder })).map(file => [file.id, file]))
  for (const file of [first, later]) assert.deepEqual([records.get(file.id).conversation, records.get(file.id).usedAt], [id, renewedAt])
  for (const file of [external, refused]) assert.deepEqual([records.get(file.id).conversation, records.get(file.id).usedAt], [null, records.get(file.id).at])
})

test('a room file list requested from an accepted event waits for the pending renewal', async t => {
  let users
  const { context, services, start, upload, advance, roomFolder } = await setup(t, async () => users ?? null)
  const file = await upload(place, 'prior.txt')
  const { id } = await services.conversations.create(place)
  await useFiles({ folder: roomFolder, conversation: id, ids: [file.id], now: advance })
  const before = await listFiles({ folder: roomFolder })
  const now = advance()
  const readFolder = Promise.withResolvers()
  const write = Promise.withResolvers()
  let renewed = false
  let listing
  const unsubscribe = context.journal.subscribe(event => {
    if (event.conversation !== id || event.data?.text !== 'Another message') return
    users = { async invoke(_module, operation, options) {
      if (operation === 'projectFilesFolder') {
        readFolder.resolve()
        return roomFolder
      }
      if (operation === 'listFiles') return renewed ? listFiles(options) : before
      assert.equal(operation, 'useFiles')
      await write.promise
      await useFiles({ ...options, now: () => now })
      renewed = true
    } }
    listing = services.files.list(place)
  })
  t.after(unsubscribe)
  context.deps.editorChat = async ({ emit }) => ({
    dispose() {},
    async receive(frame, { onAccepted }) {
      emit({ type: 'waiting', id: 'waiting', text: frame.text })
      onAccepted()
    },
  })
  const rooms = services.rooms = start(createRooms)
  try {
    await rooms.receive('sample', { ...message('Another message'), conversation: id })
    assert.ok(listing, 'The waiting event requested the file list')
    await readFolder.promise
    // Give the list route a turn while the metadata writer is still held.
    await new Promise(resolve => setImmediate(resolve))
  } finally { write.resolve() }
  assert.equal((await listing).files[0].removesAt, time(now + FILE_LIMITS.keepMs))
})

test('the lobby renews an attached file on a waiting message and skips a refused message and a command', async t => {
  const { services, start, upload, advance, lobbyFolder } = await setup(t)
  const lobby = start(createLobby)
  const file = await upload('lobby', 'first.txt')
  const { id } = await services.conversations.create('lobby')
  const send = text => lobby.receive({ ...message(text), conversation: id })
  advance()
  await send(file.label)
  const renewedAt = time(advance())
  await send('A waiting message without a file')
  advance()
  await send('Refuse this one')
  await send('/status')
  await lobby.dispose()
  const [record] = await listFiles({ folder: lobbyFolder })
  assert.deepEqual([record.conversation, record.usedAt], [id, renewedAt])
})

test('waiting files carry one rule paragraph to the newly selected tool with their labels intact', { timeout: 5000 }, async t => {
  const { context, services, start, upload } = await setup(t)
  const { root, journal, deps } = context, tool = await fakeCoordinator(root, 'codex', context.env)
  await mkdir(path.join(root, '.agents/skills/gusta'), { recursive: true })
  await writeFile(path.join(root, '.agents/skills/gusta/SKILL.md'), '')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude,codex\n- permission-mode: bypass\n')
  deps.agentCatalog = async () => ({ tools: [
    { tool: 'claude', status: 'ok', installed: true, loggedIn: true, models: [{ model: 'opus' }] },
    { tool: 'codex', status: 'ok', installed: true, loggedIn: true, models: [{ model: 'terra' }] },
  ] })
  let oldFrame, waiting = 0
  deps.editorChat = async options => {
    if (options.provider === 'codex') return editorChat({ ...options, env: { ...options.env, PATH: tool.env.PATH },
      instructions: 'Answer the message.', selectRoute: () => ({ tool: 'codex' }) })
    oldFrame = options.emit
    return { dispose() {}, async receive(frame, { onAccepted } = {}) {
      if (frame.type === 'withdraw') return oldFrame({ type: 'waiting', id: frame.id, withdrawn: true })
      onAccepted?.()
      if (frame.text === 'First turn') oldFrame({ type: 'start', text: frame.text, speaker: 'claude' })
      else oldFrame({ type: 'waiting', text: frame.text, id: 'waiting-' + ++waiting })
    } }
  }
  const rooms = start(createRooms), { id } = await services.conversations.create(place)
  const file = await upload(place, 'notes.zip')
  const send = text => rooms.receive('sample', { ...message(text), conversation: id })
  await send('First turn')
  await send(file.label)
  await send('Details follow.')
  await rooms.chooseModel('sample', { conversation: id, choice: { tool: 'codex' } })
  const answered = new Promise(resolve => {
    const off = journal.subscribe(({ conversation, data }) => {
      if (conversation === id && data?.type === 'answer' && data.text !== 'Done.') { off(); resolve(data) }
    })
  })
  oldFrame({ type: 'answer', text: 'Done.' })
  assert.equal((await answered).error, false)
  const [{ prompt }] = await tool.calls()
  assert.equal(prompt.match(/Attachment rules\./g)?.length ?? 0, 1)
  const joined = `${file.label}\n\nDetails follow.`
  assert.ok(prompt.includes(JSON.stringify(joined)))
  assert.equal((await (await openConversation(root, id)).read(id)).turns.at(-1).request, joined)
  assert.equal(journal.since(0, [place]).findLast(({ data }) => data.type === 'start').data.text, joined)
})

test('a text-only hand-over is acknowledged by the room start frame', async t => {
  const { context, services, start } = await setup(t)
  context.deps.editorChat = async ({ emit }) => ({
    dispose() {},
    async receive({ type, text }) {
      if (type !== 'send') return
      emit({ type: 'start', text })
      emit({ type: 'answer', text: `Finished: ${text}`, error: false })
    },
  })
  services.rooms = start(createRooms)
  const { id } = await services.conversations.create(place)
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  const result = await handler({ body: { project: 'sample', text: 'run' } })
  assert.deepEqual([result.conversation, result.opened], [id, false])
  const sent = context.journal.since(0, [place]).filter(({ kind }) => kind === 'frame')
  assert.deepEqual(sent.map(({ data }) => [data.type, data.text]), [['start', 'run'], ['answer', 'Finished: run']])
})

test('a hand-over copies each lobby file once through the project writer and sends its new label', async t => {
  const { context, services, received, start, upload, roomFolder } = await setup(t)
  const file = await upload('lobby', 'reading.txt', 'attached contents')
  services.rooms = start(createRooms)
  // Use the real streaming worker with a stand-in for the project-account switch.
  let switched = 0
  const { deps } = context
  const writer = fileURLToPath(new URL('../src/web-files.mjs', import.meta.url))
  services.files = createFiles({ ...context, deps: { ...deps,
    projectAccess: async () => ({ copy: '/package', invoke: async (module, name, ...args) =>
      (await import(new URL(module, new URL('../src/', import.meta.url))))[name](...args) }),
    files: { asProjectUser: () => { switched++; return [process.execPath, writer, '--write'] } },
  } })
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  const result = await handler({ body: { project: 'sample', text: `Please read\n${file.label}\n${file.label}\nMore detail follows.` } })
  assert.equal(switched, 1)
  const [{ text }] = received
  const [copied] = filesIn(text, { folder: roomFolder })
  assert.ok(copied)
  assert.notEqual(copied.id, file.id)
  assert.equal(text, `Please read\nMore detail follows.\n${labelOf(copied)}`)
  assert.equal(await readFile(copied.path, 'utf8'), 'attached contents')
  assert.equal((await stat(copied.path)).mode & 0o777, 0o600)
  await services.rooms.dispose()
  assert.equal((await listFiles({ folder: roomFolder }))[0].conversation, result.conversation)
})

test('a hand-over rolls back earlier copies if a later file exceeds the protected quota', async t => {
  const { context, services, upload, roomFolder } = await setup(t)
  const filler = await upload(place, 'kept.txt')
  await useFiles({ folder: roomFolder, ids: [filler.id], conversation: 'busy' })
  await truncate(path.join(roomFolder, filler.id, filler.name), FILE_LIMITS.total - 2)
  services.conversations.busy = () => ['busy']
  services.rooms = { admission: () => assert.fail('A copy failure must precede room admission') }
  const first = await upload('lobby', 'first.txt', 'a'), second = await upload('lobby', 'second.txt', 'bbb')
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  await assert.rejects(handler({ body: { project: 'sample', text: `${first.label}\n${second.label}` } }),
    { statusCode: 409, message: 'Not handed over. There is no room for this file.' })
  const records = await listFiles({ folder: roomFolder })
  assert.deepEqual(records.filter(file => !file.removedAt).map(file => file.id), [filler.id])
  assert.ok(records.some(file => file.name === 'first.txt' && file.removedAt))
})

test('a route failure saved by the real engine binds the draft and renews prior attachments', async t => {
  const { context, services, start, upload, advance, roomFolder } = await setup(t)
  context.deps.editorChat = options => editorChat({ ...options, instructions: 'Answer the message.', selectRoute() {
    throw Object.assign(new Error('No account has quota.'), { failure: { kind: 'usage-limit' } })
  } })
  const rooms = start(createRooms)
  const prior = await upload(place, 'prior.txt'), draft = await upload(place, 'new.txt')
  const { id } = await services.conversations.create(place)
  await useFiles({ folder: roomFolder, conversation: id, ids: [prior.id], now: advance })
  const now = time(advance())
  const answer = new Promise(resolve => {
    const unlisten = context.journal.subscribe(({ conversation, data }) => {
      if (conversation === id && data?.type === 'answer') { unlisten(); resolve(data) }
    })
  })
  await rooms.receive('sample', { ...message(draft.label), conversation: id })
  assert.equal((await answer).text, 'No account has quota.')
  const store = await openConversation(context.root, id)
  assert.equal((await store.read(id)).turns[0].request, draft.label)
  await rooms.dispose()
  const entries = await listFiles({ folder: roomFolder })
  for (const item of entries) assert.deepEqual([item.conversation, item.usedAt], [id, now])
})

test('a secret refused by the room engine fails the hand-over and removes the copy', async t => {
  const { context, services, start, upload, roomFolder } = await setup(t)
  context.deps.editorChat = options => editorChat({ ...options, instructions: 'Answer the message.' })
  services.rooms = start(createRooms)
  const file = await upload('lobby', 'refused.txt')
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  await assert.rejects(handler({ body: { project: 'sample', text: `-----BEGIN TEST PRIVATE KEY-----\n${file.label}` } }),
    { statusCode: 409, message: /Not handed over\. .*비밀 값/s })
  const [copy] = await listFiles({ folder: roomFolder })
  assert.ok(copy.removedAt)
})

test('a competing upload cannot evict a hand-over copy between the copy and room admission', async t => {
  const { context, services, start, upload, roomFolder } = await setup(t)
  const filler = await upload(place, 'busy.txt')
  await useFiles({ folder: roomFolder, ids: [filler.id], conversation: 'busy' })
  await truncate(path.join(roomFolder, filler.id, filler.name), FILE_LIMITS.total - 1)
  services.conversations.busy = () => ['busy']
  const rooms = start(createRooms)
  let competingError
  services.rooms = { ...rooms, async admission(id) {
    await upload(place, 'competing.txt', 'a').catch(error => { competingError = error })
    return rooms.admission(id)
  } }
  const file = await upload('lobby', 'protected.txt', 'a')
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  const result = await handler({ body: { project: 'sample', text: file.label } })
  await rooms.dispose()
  assert.equal(competingError?.statusCode, 507)
  const copy = (await listFiles({ folder: roomFolder })).find(({ name }) => name === file.name)
  assert.equal(copy.conversation, result.conversation)
  assert.equal(await readFile(copy.path, 'utf8'), 'a')
})

test('an agent-written turn renews existing attachments without claiming its labels', async t => {
  const { services, start, upload, advance, roomFolder } = await setup(t)
  const rooms = start(createRooms)
  const prior = await upload(place, 'prior.txt'), draft = await upload(place, 'draft.txt')
  const { id } = await services.conversations.create(place)
  await useFiles({ folder: roomFolder, conversation: id, ids: [prior.id], now: advance })
  const now = time(advance())
  assert.equal(await rooms.write('sample', id, { message: '00000000-0000-4000-8000-000000000001', messages: [draft.label], answer: 'Done.', provider }), true)
  await rooms.dispose()
  const files = new Map((await listFiles({ folder: roomFolder })).map(file => [file.id, file]))
  assert.equal(files.get(prior.id).usedAt, now)
  assert.equal(files.get(draft.id).conversation, null)
})

for (const channel of ['room', 'lobby']) {
  const stream = channel === 'room' ? place : 'lobby'
  const create = channel === 'room' ? createRooms : createLobby
  const send = (service, frame) => channel === 'room' ? service.receive('sample', frame) : service.receive(frame)
  test(`a real ${channel} engine's secret refusal leaves the draft and earlier expiry unchanged`, { timeout: 5000 }, async t => {
    const { context, services, start, upload, advance, roomFolder, lobbyFolder } = await setup(t)
    context.deps.editorChat = options => editorChat({ ...options, instructions: 'Answer the message.' })
    const service = start(create), folder = channel === 'room' ? roomFolder : lobbyFolder
    const prior = await upload(stream, 'prior.txt'), draft = await upload(stream, 'draft.txt')
    const { id } = await services.conversations.create(stream)
    const priorUse = advance()
    await useFiles({ folder, conversation: id, ids: [prior.id], now: () => priorUse })
    advance()
    let unsubscribe
    const answered = new Promise(resolve => {
      unsubscribe = context.journal.subscribe(event => {
        if (event.conversation === id && event.data?.type === 'answer') resolve(event.data)
      })
    })
    try {
      await send(service, { ...message(`-----BEGIN TEST PRIVATE KEY-----\n${draft.label}`), conversation: id })
      const answer = await answered
      assert.equal(answer.error, true)
      assert.match(answer.text, /비밀 값/)
    } finally { unsubscribe() }
    await service.dispose()
    const records = new Map((await listFiles({ folder })).map(file => [file.id, file]))
    assert.equal(records.get(prior.id).usedAt, time(priorUse))
    assert.equal(records.get(draft.id).conversation, null)
    assert.equal(records.get(draft.id).usedAt, records.get(draft.id).at)
  })

  test(`the ${channel} refuses an eleventh file both before opening and while pausing`, async t => {
    const { services, received, start, upload, roomFolder, lobbyFolder } = await setup(t)
    const folder = channel === 'room' ? roomFolder : lobbyFolder, service = start(create)
    const draft = await upload(stream, 'draft.txt')
    const labels = Array.from({ length: FILE_LIMITS.count }, (_, index) => labelOf({
      name: 'note.txt', path: path.join(folder, `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, 'note.txt'),
    }))
    const frame = message([...labels, draft.label].join('\n'))
    const error = { statusCode: 400, message: `A message can have at most ${FILE_LIMITS.count} files.` }
    await assert.rejects(send(service, frame), error)
    services.owner = { paused: () => true }
    await assert.rejects(send(service, frame), error)
    assert.deepEqual(received, [])
    assert.equal((await listFiles({ folder }))[0].conversation, null)
  })
}

test('unread omakase advice with attachments carries one copy of the rules in the orchestrator prompt', () => {
  const file = labelOf({ name: 'notes.zip', path: path.resolve('00000000-0000-4000-8000-000000000001', 'notes.zip') })
  const advice = [{ text: `First note\n${file}`, readAt: null }, { text: `Second note\n${file}`, readAt: null }]
  const record = { advice, participants: [{ id: 'p1' }, { id: 'p2' }], orchestrator: 'p1', messages: [], proposals: [], features: [], reviews: [], cycle: 1 }
  const facts = { record, me: 'p1', principles: [], language: 'en', at: 0 }
  const prompt = planPrompt(facts)
  assert.ok(prompt.includes(JSON.stringify(advice[0].text)))
  assert.equal(prompt.match(/Attachment rules\./g)?.length, 1)
  assert.ok(prompt.includes(`${FILE_LIMITS.unpacked} bytes`))
  assert.doesNotMatch(planPrompt({ ...facts, me: 'p2' }), /Attachment rules\.|First note/)
  assert.doesNotMatch(JSON.stringify(record.advice), /Attachment rules\./)
})
