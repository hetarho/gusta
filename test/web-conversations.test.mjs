import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openConversation } from '../src/conversations.mjs'
import { CONTRACT, webStateDir } from '../src/web-contract.mjs'
import { create, routes } from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { endCutTurns } from '../src/web-turns.mjs'

const ROOM = 'room:a'

// The real store and the real journal in a temporary state folder. No engine: the tests append its frames.
async function server(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-conversations-')))
  const previous = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(base, 'state')
  t.after(async () => {
    previous === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = previous
    await rm(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'projects'), project = path.join(root, 'shop')
  mkdirSync(project, { recursive: true })
  const dir = webStateDir(process.env)
  const services = { projects: { find: async id => ['a', 'shop'].includes(id) ? { id: 'a', name: 'shop', root: project } : undefined } }
  const write = (name, text) => {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), text)
  }
  function start() {
    const journal = createJournal({ dir: path.join(dir, 'events') })
    const context = { env: process.env, root, journal, services, clock: Date.now, deps: {} }
    const service = create(context)
    t.after(() => service.dispose())
    const frame = (place, data, conversation) => journal.append(place, 'frame', data, conversation)
    const announced = async () => {
      await service.dispose()
      return journal.since(0).filter(({ kind }) => kind === 'conversations')
    }
    const call = (name, { params = {}, query = '', body } = {}) =>
      routes(context, service).find(route => route.path === CONTRACT.routes[name].path && route.method === CONTRACT.routes[name].method)
        .handler({ params, query: new URLSearchParams(query), body })
    return { journal, service, frame, announced, call }
  }
  return { dir, root, project, write, start }
}

const say = (saved, request, answer = 'yes') => saved.append({ user: request, answer, provider: 'claude', history: { id: randomUUID(), provider: 'claude', request, answer } })
// A conversation with these messages in the store of the folder.
async function stored(folder, ...requests) {
  // Its run entry makes the store keep an id that has no turn yet.
  const id = randomUUID()
  const first = await openConversation(folder)
  await first.runs(id, { tag: 'seed', works: [] })
  const saved = await openConversation(folder, id)
  assert.equal(saved.id, id)
  for (const request of requests) await say(saved, request)
  await saved.runs(id, null)
  return { id, saved }
}
const start = text => ({ type: 'start', text, speaker: 'claude' })
const answer = (text = 'yes') => ({ type: 'answer', text, error: false })
const types = events => events.map(({ data }) => data.type)
const notFound = { statusCode: 404 }

test('tabs keep their order per place, survive a new start, and each change is announced once', async t => {
  const { start: serve, dir } = await server(t)
  const { service, frame, announced } = serve()
  assert.deepEqual(await service.list('lobby', { open: true }), { conversations: [], next: null, last: null, at: 0 })
  const first = await service.create('lobby')
  assert.deepEqual([first.title, first.state, first.open, first.result], ['', 'idle', true, null])
  assert.equal((await service.create('lobby')).id, first.id, 'the open empty one is taken again')
  service.used('lobby', first.id)
  frame('lobby', start('Look at   the logs'), first.id)
  service.setState('lobby', first.id, { state: 'working' })
  service.setState('lobby', first.id, { state: 'working', status: 'reading' })
  const [second, same] = await Promise.all([service.create('lobby'), service.create('lobby')])
  assert.equal(second.id, same.id)
  const room = await service.create(ROOM)
  assert.deepEqual([service.last('lobby'), service.folder('lobby'), service.folder(ROOM)], [second.id, first.id, room.id])
  const end = frame('lobby', answer(), first.id)
  service.setState('lobby', first.id, { state: 'idle' })
  const events = await announced()
  assert.ok(events.every(({ conversation, data }) => conversation === data.id))
  assert.equal(new Set(events.map(({ data }) => JSON.stringify(data))).size, events.length, 'no record is sent twice')
  const last = events.filter(({ data }) => data.id === first.id).at(-1)
  assert.deepEqual([last.stream, last.data.title, last.data.state, last.data.result], ['lobby', 'Look at the logs', 'idle', end])
  assert.equal(events.filter(({ stream }) => stream === ROOM).length, 1)

  const again = serve()
  const { conversations, last: used } = await again.service.list('lobby', { open: true })
  assert.deepEqual(conversations.map(({ id }) => id), [first.id, second.id])
  assert.deepEqual([conversations[0].title, conversations[0].result, used], ['Look at the logs', end, second.id])
  assert.deepEqual((await again.service.list(ROOM, { open: true })).conversations.map(({ id }) => id), [room.id])
  assert.equal((await again.announced()).length, events.length)
  assert.ok(!readFileSync(path.join(dir, 'conversations.json'), 'utf8').includes('state'))
})

test('closing a tab keeps the conversation, and the last one leaves an empty tab', async t => {
  const { start: serve, root } = await server(t)
  const { id } = await stored(root, 'one')
  const { service, call } = serve()
  const opened = await call('openLobbyConversation', { params: { conversation: id }, body: { open: true } })
  assert.deepEqual([opened.id, opened.title, opened.open], [id, 'one', true])
  assert.equal(service.last('lobby'), id)
  assert.equal((await service.setOpen('lobby', id, false)).open, false)
  const { conversations: [blank], last } = await service.list('lobby', { open: true })
  assert.deepEqual([blank.title, last], ['', blank.id])
  assert.equal((await service.setOpen('lobby', blank.id, false)).open, true, 'the empty last tab stays')
  assert.deepEqual((await service.list('lobby')).conversations.map(entry => entry.id).sort(), [id, blank.id].sort())
  // A message opens the tab again.
  service.used('lobby', id)
  assert.deepEqual((await service.list('lobby', { open: true })).conversations.map(entry => entry.id), [blank.id, id])
  assert.equal(service.last('lobby'), id)
  await assert.rejects(call('openLobbyConversation', { params: { conversation: id }, body: {} }), { statusCode: 400 })
})

test('an unused first conversation gives the project folder back, and a removed project keeps its history', async t => {
  const { start: serve, project } = await server(t)
  const { id } = await stored(project, 'old')
  const { service, announced } = serve()
  const blank = await service.create(ROOM)
  await service.setOpen(ROOM, id, true)
  await service.setOpen(ROOM, blank.id, false)
  assert.equal(service.folder(ROOM), null)
  const next = await service.create(ROOM)
  assert.equal(service.folder(ROOM), next.id)
  service.forget(ROOM)
  const events = await announced()
  assert.deepEqual(events.filter(({ data }) => data.removed).map(({ data }) => data.id).sort(), [id, next.id].sort())
  const again = serve().service
  assert.deepEqual((await again.list(ROOM, { open: true })).conversations, [])
  assert.deepEqual((await again.list(ROOM)).conversations.map(entry => entry.id), [id])
})

test('a new conversation replaces an empty tab it passes over, with its project folder, and announces each once', async t => {
  const { start: serve } = await server(t)
  const { service, frame, announced } = serve()
  const first = await service.create(ROOM)
  assert.equal((await service.create(ROOM, { passOver: () => false })).id, first.id)
  const passOver = id => id === first.id
  const [second, same] = await Promise.all([service.create(ROOM, { passOver }), service.create(ROOM, { passOver })])
  const tabs = async () => (await service.list(ROOM, { open: true })).conversations.map(({ id }) => id)
  assert.equal(second.id, same.id)
  assert.deepEqual([await tabs(), service.last(ROOM), service.folder(ROOM)], [[second.id], second.id, second.id])

  // One with a message is not touched, whatever is passed over.
  service.used(ROOM, second.id)
  frame(ROOM, start('one'), second.id)
  frame(ROOM, answer(), second.id)
  const third = await service.create(ROOM, { passOver: () => true })
  assert.deepEqual([await tabs(), service.folder(ROOM)], [[second.id, third.id], second.id])

  // Cleared, it is empty again. The open empty one that is not passed over is answered, and gets the folder too.
  frame(ROOM, { type: 'history', messages: [] }, second.id)
  service.used(ROOM, second.id)
  frame(ROOM, answer(), second.id)
  frame(ROOM, { type: 'history', messages: [] }, second.id)
  assert.equal(service.last(ROOM), second.id)
  assert.equal((await service.create(ROOM, { passOver: id => id === second.id })).id, third.id)
  assert.deepEqual([await tabs(), service.last(ROOM), service.folder(ROOM)], [[third.id], third.id, third.id])
  const told = (await announced()).map(({ data }) => [data.id, data.open])
  const count = (id, open) => told.filter(entry => entry[0] === id && entry[1] === open).length
  assert.deepEqual([count(first.id, false), count(second.id, false), count(third.id, true)], [1, 1, 1])
})

test('a run gets a marked conversation of its own beside an open empty one, and moves nothing else', async t => {
  const { start: serve } = await server(t)
  const { service, announced } = serve(), tabs = async () => (await service.list(ROOM, { open: true })).conversations.map(({ id }) => id)
  const blank = await service.create(ROOM), run = await service.startRun(ROOM), next = await service.startRun(ROOM)
  assert.deepEqual([blank.mark, run.mark, run.open, run.title], [null, 'yammy', true, ''])
  assert.deepEqual([await tabs(), service.last(ROOM), service.folder(ROOM)], [[blank.id, run.id, next.id], blank.id, blank.id])
  // An ordinary press takes the empty one again. Without one it opens another, and the marked ones stay tabs.
  assert.equal((await service.create(ROOM)).id, blank.id)
  const other = await service.create(ROOM, { passOver: () => true })
  assert.deepEqual([await tabs(), other.mark, service.last(ROOM), service.folder(ROOM)], [[run.id, next.id, other.id], null, other.id, other.id])
  // With the tabs of runs alone, a message that names no conversation goes to none of them.
  await service.setOpen(ROOM, other.id, false)
  assert.deepEqual([await tabs(), service.last(ROOM), service.folder(ROOM)], [[run.id, next.id], null, null])
  await assert.rejects(service.startRun('room:gone'), notFound)
  assert.equal((await announced()).filter(({ data }) => data.id === run.id && data.mark === 'yammy').length, 1)
})

test('the server\'s own message reopens no tab and moves neither the conversation used last nor the project folder', async t => {
  const { start: serve } = await server(t)
  const { service } = serve(), run = await service.startRun(ROOM), closed = await service.startRun(ROOM)
  await service.setOpen(ROOM, closed.id, false)
  for (const { id } of [run, closed]) service.coming(ROOM, id, { fromServer: true })
  assert.deepEqual([(await service.list(ROOM, { open: true })).conversations.map(({ id }) => id), service.last(ROOM), service.folder(ROOM)], [[run.id], null, null])
  // One of the owner on its way opens the tab, and only an accepted one moves the two.
  service.coming(ROOM, closed.id)
  assert.deepEqual([(await service.list(ROOM, { open: true })).conversations.map(({ id }) => id), service.last(ROOM), service.folder(ROOM)], [[run.id, closed.id], null, null])
  service.used(ROOM, closed.id)
  assert.deepEqual([service.last(ROOM), service.folder(ROOM)], [closed.id, closed.id])
})

test('a message that is accepted late does not take the place of what was asked for after it', async t => {
  const { start: serve } = await server(t)
  const { service } = serve(), first = await service.create(ROOM), early = service.coming(ROOM, first.id)
  const second = await service.create(ROOM), later = service.coming(ROOM, second.id)
  service.used(ROOM, first.id, early)
  assert.equal(service.last(ROOM), second.id)
  service.used(ROOM, second.id, later)
  service.used(ROOM, first.id, early)
  assert.equal(service.last(ROOM), second.id)
  service.used(ROOM, first.id, service.coming(ROOM, first.id))
  assert.equal(service.last(ROOM), first.id)
})

test('the mark of a run stays through reading, closing and a new start, and ends once for every device', async t => {
  const { start: serve } = await server(t)
  const first = serve(), { id, at } = await first.service.startRun(ROOM)
  await first.service.read(ROOM, id)
  // Closed before its first message, as the only tab: the run goes on, and an ordinary empty tab opens.
  assert.deepEqual([await first.service.setOpen(ROOM, id, false)].map(({ open, mark }) => [open, mark]), [[false, 'yammy']])
  const [blank] = (await first.service.list(ROOM, { open: true })).conversations
  assert.deepEqual([blank.mark, first.service.last(ROOM)], [null, blank.id])
  await first.service.dispose()

  const second = serve()
  // The owner finds it among the past ones, with the time it was opened, and opens it from there.
  const past = async () => (await second.service.list(ROOM)).conversations.filter(record => !record.open)
  assert.deepEqual((await past()).map(record => [record.id, record.mark, record.at]), [[id, 'yammy', at]])
  await delay(5)
  assert.equal((await past())[0].at, at)
  assert.equal((await second.service.read(ROOM, id)).conversation.mark, 'yammy')
  assert.deepEqual([(await second.service.setOpen(ROOM, id, true)).mark, second.service.last(ROOM)], ['yammy', blank.id])
  const before = second.journal.since(0).at(-1).id
  second.service.unmark(ROOM, id)
  second.service.unmark(ROOM, id)
  assert.deepEqual((await second.announced()).filter(event => event.id > before && event.data.id === id).map(({ data }) => [data.state, data.mark]).at(-1), ['idle', null])

  const { service } = serve()
  assert.deepEqual((await service.list(ROOM, { open: true })).conversations.map(record => [record.id, record.mark]), [[blank.id, null], [id, null]])
})

test('the first start takes the conversation of each place from the earlier files and leaves them unchanged', async t => {
  const { start: serve, write, dir, root } = await server(t)
  const { id: lobby } = await stored(root, 'hello')
  const room = randomUUID()
  const files = { 'rooms.json': JSON.stringify({ a: room, b: 'not-an-id' }), 'lobby/conversation.json': JSON.stringify({ conversation: lobby }) }
  for (const [name, text] of Object.entries(files)) write(name, text)
  const { service } = serve()
  const tabs = async (from, place) => (await from.list(place, { open: true })).conversations.map(({ id, title }) => [id, title])
  assert.deepEqual(await tabs(service, 'lobby'), [[lobby, 'hello']])
  assert.deepEqual(await tabs(service, ROOM), [[room, '']])
  assert.deepEqual([service.folder('lobby'), service.last('lobby'), service.folder(ROOM), service.folder('room:b')], [lobby, lobby, room, null])
  service.used('lobby', lobby)
  service.used(ROOM, room)
  const second = await service.create(ROOM)
  // A change is what counts from then on. The room keeps what the file said until its own first change.
  assert.deepEqual((await tabs(serve().service, ROOM)).map(([id]) => id), [room, second.id])
  for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(path.join(dir, name), 'utf8'), text)
})

test('a missing or damaged file gives a place without tabs', async t => {
  const { start: serve, write } = await server(t)
  write('rooms.json', '{"a":')
  write('conversations.json', '[')
  const { service } = serve()
  for (const place of ['lobby', ROOM]) assert.deepEqual(await service.list(place), { conversations: [], next: null, last: null, at: 0 })
})

test('the list has every conversation, newest first and by page', async t => {
  const { start: serve, root } = await server(t)
  const ids = []
  for (const text of ['one', 'two', 'three']) {
    ids.unshift((await stored(root, text)).id)
    await delay(5)
  }
  const { service, frame, call } = serve()
  // This one works in a closed tab and has nothing saved. The oldest one is used again.
  const working = randomUUID()
  await delay(5)
  frame('lobby', start('four'), working)
  service.setState('lobby', working, { state: 'working', status: 'busy' })
  await delay(5)
  frame('lobby', start('again'), ids[2])
  const first = await call('lobbyConversations', { query: 'limit=2' })
  assert.deepEqual(first.conversations.map(({ id, title, state, open }) => [id, title, state, open]), [[ids[2], 'one', 'idle', false], [working, 'four', 'working', false]])
  const rest = await call('lobbyConversations', { query: `limit=2&before=${encodeURIComponent(first.next)}` })
  assert.deepEqual([rest.conversations.map(({ id }) => id), rest.next], [[ids[0], ids[1]], null])
  // Every closed one that is not idle or has a result, on one page, whatever was used later.
  const end = frame('lobby', answer(), ids[2])
  await service.setOpen('lobby', ids[0], true)
  const closed = await call('lobbyConversations', { query: 'closed=1&limit=1' })
  assert.deepEqual(closed.conversations.map(({ id, state, result }) => [id, state, result]).sort(), [[ids[2], 'idle', end], [working, 'working', null]].sort())
  assert.deepEqual([closed.next, closed.at >= end], [null, true])
  frame('lobby', answer(), ids[0])
  assert.equal((await call('lobbyConversations', { query: 'closed=1' })).conversations.length, 2, 'a tab is not in it')
  for (const limit of ['0', '101', 'x', '']) assert.throws(() => call('lobbyConversations', { query: `limit=${limit}` }), { statusCode: 400 })
  await assert.rejects(service.list('room:none'), notFound)
  await assert.rejects(service.list('room:shop'), notFound, 'the name of a project is not a place')
})

test('a page has the saved turns and the frames since the last of them, never a turn twice', async t => {
  const { start: serve, root } = await server(t)
  const { id, saved } = await stored(root)
  const { service, frame } = serve()
  await service.create('lobby')
  const read = (...args) => service.read('lobby', id, ...args)
  const say_ = async text => {
    frame('lobby', start(text), id)
    await delay(3)
    await say(saved, text)
    return frame('lobby', { ...answer(), choices: ['a', 'b'] }, id)
  }
  frame('lobby', { type: 'ready', conversation: id }, id)
  for (let turn = 0; turn < 42; turn++) await say_(`message ${turn}`)
  frame('lobby', { type: 'plan', snapshot: {} }, id)
  const end = await say_('message 42')
  frame('lobby', { type: 'history', messages: [{}] }, id)
  let page = await read()
  assert.deepEqual([page.turns.length, page.turns.at(-1).request, page.frames, types(page.standing)], [40, 'message 42', [], ['ready', 'plan', 'answer']])
  assert.deepEqual([page.standing.at(-1).id, page.conversation.id, page.conversation.result], [end, id, end])
  const earlier = await read({ before: page.next })
  assert.deepEqual([earlier.turns.map(({ request }) => request), earlier.next, earlier.frames], [['message 0', 'message 1', 'message 2'], null, []])

  // A local command is not saved, a running turn not yet.
  frame('lobby', { type: 'start', text: '/status', speaker: null }, id)
  frame('lobby', answer('fine'), id)
  frame('lobby', start('running'), id)
  const head = frame('lobby', { type: 'progress', text: 'x' }, id)
  frame('lobby', start('elsewhere'), randomUUID())
  page = await read()
  assert.deepEqual([page.turns.at(-1).request, types(page.frames)], ['message 42', ['start', 'answer', 'start', 'progress']])
  assert.ok(page.at > head, 'the page was read after every event so far')

  // Saved, and its end not in the journal yet: the turn is in the frames only.
  await delay(3)
  await say(saved, 'running')
  page = await read()
  assert.deepEqual([page.turns.at(-1).request, types(page.frames)], ['message 42', ['start', 'answer', 'start', 'progress']])
  frame('lobby', answer(), id)
  page = await read()
  assert.deepEqual([page.turns.at(-1).request, page.frames], ['running', []])

  // A failed turn is saved with the time it began.
  const at = new Date().toISOString()
  frame('lobby', start('fails'), id)
  await delay(3)
  await saved.appendEnded({ request: 'fails', at, ended: 'failed' })
  frame('lobby', { type: 'answer', text: 'no', error: true }, id)
  frame('lobby', { type: 'notice', text: 'later' }, id)
  page = await read()
  assert.deepEqual([page.turns.at(-1).ended, types(page.frames)], ['failed', ['notice']])

  // Two messages came in during a saved turn. One still waits after it.
  frame('lobby', start('last'), id)
  for (const wait of ['w1', 'w2']) frame('lobby', { type: 'waiting', id: wait, text: wait }, id)
  frame('lobby', { type: 'waiting', id: 'w1', withdrawn: true }, id)
  await delay(3)
  await say(saved, 'last')
  frame('lobby', answer(), id)
  page = await read()
  assert.deepEqual([page.frames, page.standing.filter(({ data }) => data.type === 'waiting').map(({ data }) => data.text)], [[], ['w2']])
})

test('a list tells the last event it holds, and a page what still holds from before its last turn', async t => {
  const { start: serve, root } = await server(t)
  const { id, saved } = await stored(root)
  const { service, frame } = serve()
  frame('lobby', { type: 'ready', conversation: id }, id)
  frame('lobby', start('Go'), id)
  frame('lobby', { type: 'run', state: 'working', status: { step: 'check' } }, id)
  frame('lobby', { type: 'questions', questions: { count: 1 } }, id)
  await delay(3)
  await say(saved, 'Go')
  const end = frame('lobby', { ...answer('Stop it?'), approval: { id: 'p' } }, id)
  const list = await service.list('lobby')
  assert.ok(list.at >= end)
  assert.equal(list.conversations[0].result, end)
  const page = await service.read('lobby', id)
  assert.deepEqual([types(page.standing), page.frames], [['ready', 'run', 'questions', 'answer'], []])
  assert.deepEqual(page.standing.at(-1).data.approval, { id: 'p' })
  const later = frame('lobby', { type: 'notice', text: 'x' }, id)
  assert.equal((await service.list('lobby', { open: true })).at, later)
})

test('a turn that ends while its page is read is in the turns or in the frames, not lost', async t => {
  const { start: serve, root } = await server(t)
  const { id, saved } = await stored(root, 'before')
  const { service, frame } = serve()
  frame('lobby', start('late'), id)
  await delay(3)
  const reading = service.read('lobby', id)
  await say(saved, 'late')
  frame('lobby', answer(), id)
  const page = await reading
  const shown = page.turns.filter(({ request }) => request === 'late').length + page.frames.filter(({ data }) => data.text === 'late').length
  assert.equal(shown, 1)
})

test('/clear empties the page and the title', async t => {
  const { start: serve, root } = await server(t)
  const { id, saved } = await stored(root)
  const { service, frame } = serve()
  frame('lobby', start('secret plan'), id)
  await say(saved, 'secret plan')
  frame('lobby', answer(), id)
  await service.setOpen('lobby', id, true)
  frame('lobby', { type: 'start', text: '/clear', speaker: null }, id)
  await saved.clear()
  frame('lobby', { type: 'history', messages: [] }, id)
  frame('lobby', answer('cleared'), id)
  const page = await service.read('lobby', id)
  assert.deepEqual([page.conversation.title, page.turns, types(page.frames)], ['', [], ['answer']])
  assert.equal((await service.create('lobby')).id, id, 'it is the open empty one')
})

test('events of the earlier version count to the conversation of their time', async t => {
  const { start: serve, write, root } = await server(t)
  const { id: old } = await stored(root, 'a'), { id: current } = await stored(root, 'b')
  const pending = randomUUID()
  write('lobby/conversation.json', JSON.stringify({ conversation: current }))
  write('rooms.json', JSON.stringify({ a: pending }))
  const { journal, service: before } = serve()
  await before.dispose()
  const put = (stream, data) => journal.append(stream, 'frame', data)
  put('lobby', { type: 'notice', text: 'of the old one, before its engine named it' })
  put('lobby', { type: 'ready', conversation: old })
  put('lobby', start('failed in the old one'))
  put('lobby', { type: 'answer', text: 'no', error: true })
  // The earlier version began a new conversation with a `ready` that names none.
  put('lobby', { type: 'ready' })
  put('lobby', { type: 'history', messages: [] })
  put('lobby', { type: 'notice', text: 'of the new one' })
  put('lobby', { type: 'ready', conversation: current })
  put('lobby', start('running in the new one'))
  // Nobody can tell whose this is: a new conversation followed before any engine named one.
  put(ROOM, { type: 'notice', text: 'nobody knows' })
  put(ROOM, { type: 'ready' })
  put(ROOM, { type: 'notice', text: 'of the one in the file' })

  const { service } = serve()
  const texts = async (place, id) => (await service.read(place, id)).frames.map(({ data }) => data.text ?? data.type)
  assert.deepEqual(await texts('lobby', current), ['of the new one', 'ready', 'running in the new one'])
  const page = await texts('lobby', old)
  assert.ok(page.includes('failed in the old one') && !page.some(text => /new one/.test(text)), String(page))
  assert.deepEqual(await texts(ROOM, pending), ['ready', 'of the one in the file'])
})

test('an id that is no conversation of the place is refused with 404 and reads no file', async t => {
  const { start: serve, root, project, write, dir } = await server(t)
  const { id } = await stored(root, 'lobby only')
  await stored(project, 'room')
  write('outside.jsonl', 'x')
  const { service, call } = serve()
  const folder = path.join(process.env.XDG_STATE_HOME, 'gusta', 'conversations')
  const files = () => readdirSync(folder, { recursive: true }).sort()
  const before = files()
  for (const bad of ['', 'x', '../outside', `../../${path.basename(dir)}/outside`, `${id}/`, id.toUpperCase(), '__proto__', undefined, id, randomUUID()]) {
    await assert.rejects(call('roomConversation', { params: { id: 'a', conversation: bad } }), notFound, String(bad))
    await assert.rejects(call('openRoomConversation', { params: { id: 'a', conversation: bad }, body: { open: true } }), notFound)
    if (bad !== undefined) await assert.rejects(service.resolve(ROOM, bad), notFound)
  }
  assert.deepEqual(files(), before)
  assert.equal(existsSync(path.join(dir, 'conversations.json')), false)
  assert.equal(await service.resolve('lobby', id), id)
  assert.equal(await service.resolve('lobby'), null)
})

test('a line the server told is on every later page once, where it was told', async t => {
  const { start: serve, project } = await server(t)
  const { id } = await stored(project)
  const saved = await openConversation(project, id, { keepId: true })
  const { service, frame } = serve()
  await service.setOpen(ROOM, (await service.create(ROOM)).id, true)
  const lines = page => [page.turns.map(turn => turn.told), page.frames.filter(({ data }) => data.type === 'notice').map(({ data }) => data.text), page.told]
  const tell = async text => {
    frame(ROOM, { type: 'notice', text }, id)
    await saved.tell(text)
  }
  const turn = async (text, meanwhile) => {
    frame(ROOM, start(text), id)
    const { last } = await saved.context(project)
    await saved.append({ user: text, answer: 'yes', provider: 'claude', history: { id: randomUUID(), provider: 'claude', request: text, answer: 'yes', previous: last } })
    await meanwhile?.()
    frame(ROOM, answer(), id)
  }
  await turn('one')
  await tell('first end')
  assert.deepEqual(lines(await service.read(ROOM, id)), [[undefined], ['first end'], undefined])
  // Told after the turn was saved and before its end: no frame of the page has it.
  await turn('two', () => tell('second end'))
  assert.deepEqual(lines(await service.read(ROOM, id)), [[undefined, ['first end']], [], ['second end']])
  await turn('three')
  assert.deepEqual(lines(await service.read(ROOM, id)), [[undefined, ['first end'], ['second end']], [], undefined])
})

test('a line the server told while a turn worked stays in that turn on every later page', async t => {
  const { start: serve, project } = await server(t)
  const { id } = await stored(project, 'before')
  const { journal, service, frame } = serve()
  await service.setOpen(ROOM, (await service.create(ROOM)).id, true)
  const saved = await openConversation(project, id, { keepId: true })
  // As the room tells it. The steps are apart, so that each has a time of its own.
  const step = async data => { await delay(5); frame(ROOM, data, id); await delay(5) }
  const tell = async text => {
    const at = new Date().toISOString()
    frame(ROOM, { type: 'notice', text }, id)
    await saved.tell(text, { at })
  }
  const last = page => { const { request, ended, told, parts } = page.turns.at(-1); return { request, ended, told, parts } }
  const at = new Date().toISOString()
  await step(start('one'))
  await tell('published')
  const working = await service.read(ROOM, id)
  assert.deepEqual([types(working.frames), working.told, last(working).request], [['start', 'notice'], undefined, 'before'])
  const { last: previous } = await saved.context(project)
  await saved.append({ user: 'one', answer: 'yes', provider: 'claude', at, history: { id: randomUUID(), provider: 'claude', request: 'one', answer: 'yes', previous } })
  const ending = await service.read(ROOM, id)
  assert.deepEqual([types(ending.frames), ending.told, last(ending).request], [['start', 'notice'], undefined, 'before'], 'saved, but its end is still to come')
  await step(answer())
  const parts = [{ messages: ['one'], text: 'yes', told: ['published'] }], page = await service.read(ROOM, id)
  assert.deepEqual([last(page), page.told, types(page.frames)], [{ request: 'one', ended: undefined, told: undefined, parts }, undefined, []])

  // A turn that a restart cuts after its session read a second message.
  await step(start('two'))
  await step({ type: 'passed', id: 'p', text: 'more' })
  await step({ type: 'passed', id: 'p', read: true, written: 'half' })
  await tell('stopped')
  const cut = endCutTurns(journal, stream => stream === ROOM, { env: process.env, conversationOf: () => id, foldersOf: async () => [project] })
  await Promise.all([cut.shown, cut.saved])
  assert.deepEqual(last(await service.read(ROOM, id)), { request: 'two\n\nmore', ended: 'cut', told: undefined,
    parts: [{ messages: ['two'], text: 'half' }, { messages: ['more'], told: ['stopped'] }] })
})

const atOf = (journal, id) => journal.since(id - 1)[0].at

test('the last chat of a place is its newest message, of closed conversations too, and no opening or cleared one', async t => {
  const { start: serve, root } = await server(t)
  const { id: older, saved } = await stored(root, 'older')
  await delay(3)
  await stored(root, 'newer')
  const { service, journal, frame } = serve()
  const newest = (await (await openConversation(root)).list()).conversations[0].at
  assert.equal(await service.lastChat('lobby'), newest, 'both are closed')
  assert.equal(await service.lastChat(ROOM), null, 'none')
  await delay(3)
  await service.create('lobby')
  await service.create(ROOM)
  assert.deepEqual([await service.lastChat('lobby'), await service.lastChat(ROOM)], [newest, null], 'opening is no chat')

  const asked = frame('lobby', start('again'), older)
  assert.equal(await service.lastChat('lobby'), atOf(journal, asked), 'the message of the owner')
  await delay(3)
  const answered = frame('lobby', answer(), older)
  assert.equal(await service.lastChat('lobby'), atOf(journal, answered), 'the answer')

  await delay(3)
  frame('lobby', { type: 'start', text: '/clear', speaker: null }, older)
  await saved.clear()
  frame('lobby', { type: 'history', messages: [] }, older)
  frame('lobby', answer('cleared'), older)
  assert.equal(await service.lastChat('lobby'), newest, 'the cleared one does not count')

  const only = (await service.create(ROOM)).id
  frame(ROOM, start('forget this'), only)
  frame(ROOM, { type: 'start', text: '/clear', speaker: null }, only)
  frame(ROOM, { type: 'history', messages: [] }, only)
  frame(ROOM, answer('cleared'), only)
  assert.equal(await service.lastChat(ROOM), null, 'a cleared one alone')
})

test('the last result of a place is its newest ended turn or run, of closed conversations too, and stays after a restart', async t => {
  const { start: serve, root } = await server(t)
  const { id: closed } = await stored(root, 'closed')
  const { service, frame } = serve()
  const { id: open } = await service.create('lobby')
  assert.deepEqual([service.lastResult('lobby'), service.lastResult(ROOM)], [null, null])
  frame('lobby', start('one'), open)
  assert.equal(service.lastResult('lobby'), null, 'a turn that works')
  const first = frame('lobby', answer(), open)
  assert.equal(service.lastResult('lobby'), first)
  frame('lobby', start('two'), closed)
  const second = frame('lobby', answer(), closed)
  assert.equal(service.lastResult('lobby'), second, 'a closed one')
  const ended = frame('lobby', { type: 'run', state: 'ended' }, open)
  assert.deepEqual([service.lastResult('lobby'), service.lastResult(ROOM)], [ended, null])
  const restarted = serve().service
  assert.equal(restarted.lastResult('lobby'), ended)
  assert.equal(restarted.lastResult('lobby', id => id === open), second, 'without a left out one')
  assert.equal(restarted.lastResult('lobby', () => true), null)
  // Both write what they announce, so they end before the folder is removed.
  await Promise.all([service.dispose(), restarted.dispose()])
})

test('the last chat is there after a restart from the saved conversations alone', async t => {
  const { start: serve, root, project } = await server(t)
  await stored(root, 'one')
  await stored(project, 'in the room')
  await delay(3)
  await stored(root, 'two')
  const { service, journal } = serve()
  assert.deepEqual(journal.since(0), [])
  for (const [place, folder] of [['lobby', root], [ROOM, project]]) {
    const [newest] = (await (await openConversation(folder)).list()).conversations
    assert.equal(await service.lastChat(place), newest.at)
  }
})
