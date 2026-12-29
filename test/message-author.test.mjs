import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { webStateDir } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { endCutTurns, goingOn, goOnText, openTurns } from '../src/web-turns.mjs'
import { keptMessages, leaveAsCut, waitingFile } from '../src/web-waiting.mjs'

// The store takes its folder from the environment of the process.
function place(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-author-')), root = path.join(base, 'project'), state = path.join(base, 'state')
  mkdirSync(root)
  const previous = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previous
    rmSync(base, { recursive: true, force: true })
  })
  const file = id => {
    const folder = path.join(state, 'gusta', 'conversations')
    return path.join(folder, readdirSync(folder, { withFileTypes: true }).find(entry => entry.isDirectory()).name, id + '.jsonl')
  }
  return { root, env: { XDG_STATE_HOME: state }, file }
}
const add = async (conversation, root, parts) => {
  const request = parts.flatMap(({ messages }) => messages).join('\n\n'), answer = parts.map(({ text }) => text).join('\n\n')
  await conversation.append({ user: request, answer, provider: 'claude',
    history: { id: randomUUID(), previous: (await conversation.context(root)).last, provider: 'claude', request, answer, parts } })
}
const mixed = [{ messages: ['plan it', 'and this'], authors: ['planner', 'planner'], text: 'Planned.' }, { messages: ['stop that'], authors: ['owner'], text: 'Stopped.' },
  { messages: ['go on', 'my way'], authors: ['planner', 'owner'], text: 'Done.' }]

test('a turn of several authors gives each message back with its own after saving, reading a page and opening the store again', async t => {
  const { root, file } = place(t)
  const conversation = await openConversation(root, 'new')
  await add(conversation, root, [{ messages: ['hello'], text: 'Hi.' }])
  await add(conversation, root, mixed)
  await conversation.appendEnded({ request: 'one', ended: 'stopped', written: 'So', parts: [{ messages: ['one'], authors: ['planner'], text: 'So' }] })
  const saved = readFileSync(file(conversation.id), 'utf8')
  const expected = [[undefined], [['planner', 'planner'], undefined, ['planner', 'owner']], [['planner']]]
  for (const store of [conversation, await openConversation(root, conversation.id)]) {
    const { turns } = await store.read(conversation.id)
    assert.deepEqual(turns.map(({ parts }) => parts?.map(({ authors }) => authors)), expected)
    assert.deepEqual(turns[1].parts.map(({ messages }) => messages), mixed.map(({ messages }) => messages))
    const page = await store.read(conversation.id, { limit: 1, before: turns[2].id })
    assert.deepEqual(page.turns, [turns[1]])
    // A client that shows whole turns gets each author's words apart, still on the side of the user.
    assert.deepEqual((await store.snapshot()).messages.slice(2), [{ who: 'user', text: 'plan it\n\nand this', author: 'planner' }, { who: 'user', text: 'stop that' },
      { who: 'user', text: 'go on', author: 'planner' }, { who: 'user', text: 'my way' }, { who: 'claude', text: 'Planned.\n\nStopped.\n\nDone.' }])
  }
  // The messages stay texts, and an owner's part has no field, so an earlier version reads the line.
  assert.deepEqual(saved.trim().split('\n').map(line => JSON.parse(line).parts?.map(part => 'authors' in part)), [[false], [true, false, true], [true]])
})

test('a turn whose parts cannot be saved stays the planning agent\'s when it wrote in it', async t => {
  const { root } = place(t), conversation = await openConversation(root, 'new')
  // A frame can hold a message as it was typed, with a character that the store leaves out.
  const parts = [{ messages: ['plan\u202e it'], authors: ['planner'], text: 'So' }, { messages: ['my way'] }]
  await conversation.appendEnded({ request: 'plan\u202e it\n\nmy way', ended: 'cut', written: 'So', parts })
  await conversation.appendEnded({ request: 'mine\u202e', ended: 'cut', parts: [{ messages: ['mine\u202e'] }] })
  assert.deepEqual((await conversation.read(conversation.id)).turns.map(({ parts }) => parts),
    [[{ messages: ['plan it\n\nmy way'], authors: ['planner'], text: 'So' }], undefined])
})

test('a record without an author is the owner\'s, and one of an unknown author the planning agent\'s', async t => {
  const { root, env, file } = place(t)
  const conversation = await openConversation(root, 'new')
  await add(conversation, root, [{ messages: ['a', 'b'], text: 'Yes.' }])
  const line = JSON.parse(readFileSync(file(conversation.id), 'utf8'))
  const read = async authors => {
    writeFileSync(file(conversation.id), JSON.stringify({ ...line, parts: [{ messages: ['a', 'b'], ...(authors === undefined ? {} : { authors }), text: 'Yes.' }] }) + '\n')
    return (await conversation.read(conversation.id)).turns[0].parts[0].authors
  }
  assert.equal(await read(undefined), undefined)
  assert.equal(await read(['owner', 'owner']), undefined)
  assert.deepEqual(await read(['owner', 'someone']), ['owner', 'planner'])
  for (const unknown of [['owner'], [null, 'Owner'], null, 'owner', 7]) assert.equal((await read(unknown)).at(-1), 'planner', JSON.stringify(unknown))
  const journal = author => ({ since: () => [{ stream: 'room:p', kind: 'frame', at: '2026-01-01T10:00:00.000Z', conversation: 'c', data: { type: 'start', text: 'x', speaker: 'claude', ...(author === undefined ? {} : { author }) } }] })
  assert.deepEqual([undefined, 'owner', 'planner', 'someone', null].map(author => openTurns(journal(author), () => true)[0].authors[0]), ['owner', 'owner', 'planner', 'planner', 'planner'])
  mkdirSync(webStateDir(env), { recursive: true })
  writeFileSync(waitingFile(env, 'rooms'), JSON.stringify({ 'p/c': [undefined, 'owner', 'planner', 'someone'].map((author, id) => ({ id: String(id), text: 'x', images: [], author })) }))
  assert.deepEqual(keptMessages({ env, name: 'rooms' }).frames('p/c').map(({ author }) => author), [undefined, undefined, 'planner', 'planner'])
})

test('the history a session continues from names the author of each message once the planning agent wrote, within the limits', async t => {
  const { root } = place(t)
  const conversation = await openConversation(root, 'new'), history = async () => (await conversation.context(root)).history
  await add(conversation, root, [{ messages: ['hello'], text: 'Hi.' }])
  assert.deepEqual(await history(), [{ provider: 'claude', request: 'hello', answer: 'Hi.' }], 'as before without a planning agent')
  await add(conversation, root, mixed)
  assert.deepEqual(await history(), [
    { provider: 'claude', author: 'owner', request: 'hello', answer: 'Hi.' },
    { author: 'planning agent', request: 'plan it\n\nand this' }, { author: 'owner', request: 'stop that' }, { author: 'planning agent', request: 'go on' },
    { provider: 'claude', author: 'owner', request: 'my way', answer: 'Planned.\n\nStopped.\n\nDone.' }])
  // The window counts turns, so no turn loses its first messages.
  for (const text of ['3', '4', '5', '6', '7']) await add(conversation, root, [{ messages: [text], text: 'Yes.' }])
  assert.deepEqual((await history()).map(({ request }) => request), ['plan it\n\nand this', 'stop that', 'go on', 'my way', '3', '4', '5', '6', '7'])
  // So does the cap, and a newest turn too long for it keeps the words of both.
  await add(conversation, root, [{ messages: ['가'.repeat(12000), '나'.repeat(11000)], authors: ['planner', 'owner'], text: '답'.repeat(20000) }])
  const long = await history()
  assert.deepEqual(long.map(({ author, request, answer }) => [author, request[0], Boolean(answer)]), [['planning agent', '가', false], ['owner', '나', true]])
  assert.ok(Buffer.byteLength(JSON.stringify(long)) <= 48000)
})

const cutFrames = [
  { type: 'start', text: 'plan it', speaker: 'claude', author: 'planner' },
  { type: 'progress', text: 'Planning' },
  { type: 'passed', id: 'm', text: 'my way' },
  { type: 'passed', id: 'm', read: true, written: 'Planning.' },
  { type: 'progress', text: 'Changed' },
]

test('a cut turn is saved with its authors, and goes on with them', async t => {
  const { root, env } = place(t), id = randomUUID()
  const dir = path.join(webStateDir(env), 'events'), journal = createJournal({ dir })
  const only = randomUUID()
  for (const frame of cutFrames) journal.append('room:p', 'frame', frame, id)
  journal.append('room:p', 'frame', cutFrames[0], only)
  const next = createJournal({ dir })
  const cut = endCutTurns(next, () => true, { env, conversationOf: () => null, foldersOf: async () => [root] })
  await cut.saved
  const parts = [{ messages: ['plan it'], authors: ['planner'], text: 'Planning.' }, { messages: ['my way'], text: 'Changed' }]
  const saved = async wanted => (await (await openConversation(root, wanted)).read(wanted)).turns[0].parts
  assert.deepEqual(await saved(id), parts)
  assert.deepEqual(await saved(only), [{ messages: ['plan it'], authors: ['planner'] }])
  const ends = next.since(0).filter(({ data }) => data.type === 'answer')
  assert.deepEqual(ends.find(({ conversation }) => conversation === id).data.parts, parts, 'the frame has the same form')
  // The turn goes on with the messages of each author apart, so a second restart finds them too.
  const going = goingOn(cut.goesOn.find(({ conversation }) => conversation === id), { resumes: true }), { entry } = going
  assert.equal(entry.author, 'planner')
  going.shown({ type: 'waiting', id: entry.id, delivered: true })
  const frames = going.shown({ type: 'start', text: entry.text, speaker: 'claude' })
  for (const frame of frames) next.append('room:p', 'frame', frame, id)
  const [again] = openTurns(next, () => true).filter(({ conversation }) => conversation === id)
  assert.deepEqual([again.messages, again.authors, again.again], [['plan it', 'my way'], ['planner', 'owner'], true])
})

test('a turn that goes on keeps each message of its own in the journal, also of one author in a row, and when it is cut again', async t => {
  const { root, env } = place(t), id = randomUUID(), dir = path.join(webStateDir(env), 'events'), journal = createJournal({ dir })
  const messages = ['plan it', 'my way', 'and this'], authors = ['planner', 'owner', 'owner']
  journal.append('room:p', 'frame', { type: 'start', text: messages[0], speaker: 'claude', author: 'planner' }, id)
  for (const text of messages.slice(1)) {
    journal.append('room:p', 'frame', { type: 'passed', id: text, text }, id)
    journal.append('room:p', 'frame', { type: 'passed', id: text, read: true }, id)
  }
  const next = createJournal({ dir }), context = { env, conversationOf: () => null, foldersOf: async () => [root] }
  const cut = endCutTurns(next, () => true, context)
  await cut.saved
  const going = goingOn(cut.goesOn[0], { resumes: true }), { entry } = going
  going.shown({ type: 'waiting', id: entry.id, delivered: true })
  for (const frame of going.shown({ type: 'start', text: entry.text, speaker: 'claude' })) next.append('room:p', 'frame', frame, id)
  const last = createJournal({ dir }), [again] = openTurns(last, () => true)
  assert.deepEqual([again.messages, again.authors], [messages, authors])
  await endCutTurns(last, () => true, context).saved
  const { turns } = await (await openConversation(root, id)).read(id)
  assert.deepEqual(turns.map(({ parts }) => parts), [[{ messages, authors }], [{ messages, authors }]])
})

test('the text of a turn that goes on names the planning agent as the writer of its messages', () => {
  const planned = { authors: ['planner'] }, both = { messages: ['plan "it"', 'my way'], authors: ['planner', 'owner'] }
  assert.equal(goOnText('x', { authors: ['owner'], messages: ['x'] }), 'x')
  assert.equal(goOnText('a\n\nb', { resumes: true, messages: ['a', 'b'], authors: ['owner', 'owner'] }), goOnText('a\n\nb', { resumes: true }))
  for (const resumes of [true, false]) {
    const text = goOnText('plan it', { ...planned, resumes })
    assert.match(text, /planning agent of a Yammy run, not of the owner.*: "plan it"/)
    const told = goOnText('plan "it"\n\nmy way', { ...both, resumes })
    assert.ok(told.includes('[{"author":"planning agent","message":"plan \\"it\\""},{"author":"owner","message":"my way"}]'))
    assert.match(told, /each with its author/)
  }
  const { entry } = goingOn({ request: 'plan it', messages: ['plan it'], ...planned, session: { tool: 'claude', id: 's' } }, { resumes: true })
  assert.equal(entry.resume.plain, goOnText('plan it', planned), 'also where the tool refuses the session')
})

test('a waiting message keeps its author over a restart, from the caller alone, and an earlier version never gets it as the owner\'s', t => {
  const { env } = place(t), open = () => keptMessages({ env, name: 'rooms' })
  const kept = open()
  kept.take('p/c', { text: 'mine', author: 'planner' })
  assert.equal(kept.take('p/c', { text: 'plan it' }, { author: 'planner' }).author, 'planner')
  kept.take('p/other', { text: 'plan that' }, { author: 'planner' })
  assert.deepEqual(open().frames('p/c').map(({ text, author }) => [text, author]), [['mine', undefined], ['plan it', 'planner']])
  assert.deepEqual(open().due('p/c').map(({ author }) => author), [undefined, 'planner'])
  leaveAsCut({ env })
  const frames = createJournal({ dir: path.join(webStateDir(env), 'events') }).since(0).map(({ data, conversation }) => [conversation, data.text])
  assert.deepEqual(frames, [['c', 'mine']])
  assert.deepEqual(open().frames('p/other').map(({ text }) => text)[0], 'plan that')
})
