import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openConversation, PLANNER } from '../src/conversations.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { REQUEST } from '../src/host-request-cli.mjs'
import { create as createRights } from '../src/host-rights.mjs'
import { allowFrame, filterEvent } from '../src/publish-external-allow.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { projectId, webStateDir } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { create as createLetters, endMessage } from '../src/web-letters.mjs'
import { create } from '../src/web-rooms.mjs'
import { changeYammyRun, readYammyRun } from '../src/yammy-run.mjs'
import { claudeLine } from './helpers/fake-coordinator.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'

const RULE = /It never approves a proposal, a rights request/g
const said = (author, message) => 'Message: ' + JSON.stringify({ author, message })

// A room with the real engine. Its Claude logs each text it reads. A prompt with `work on` answers once it has read `finish`.
function setup(t, { gate, projectAccess = async () => null } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-planner-'))), root = path.join(base, 'app'), bin = path.join(base, 'bin')
  const log = path.join(base, 'prompts'), services = [], before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(base, 'state')
  t.after(async () => {
    for (const service of services) await service.dispose()
    before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before
    rmSync(base, { recursive: true, force: true })
  })
  for (const folder of [path.join(root, 'spec'), path.join(root, '.claude/skills/gusta'), bin]) mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: acceptEdits\n')
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root, SERVER_VERSION)
  execFileSync('git', ['init', '-q', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2)
if (args.includes('--help') || args.includes('--version') || args[0] === 'auth') process.exit(0)
const keep = text => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(text) + '\\n')
const seen = text => console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, isReplay: true }))
const answer = () => console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'example-session', result: 'Done.' }))
const prompt = ${claudeLine}[0].text
keep(prompt)
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'example-session' }))
seen(prompt)
if (prompt.includes('fail now')) process.exit(1)
if (!prompt.includes('work on')) answer()
else {
  const lines = require('node:readline').createInterface({ input: process.stdin })
  lines.on('line', line => {
    const { text } = JSON.parse(line).message.content[0]
    keep(text)
    seen(text)
    if (text.includes('finish')) { answer(); lines.close() }
  })
}
`, { mode: 0o755 })
  const id = projectId(root), journal = createJournal({ dir: path.join(base, 'state/gusta/web/events') }), project = { id, name: 'app', root }
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600',
    env: { PATH: bin + path.delimiter + process.env.PATH, HOME: base, XDG_STATE_HOME: path.join(base, 'state') },
    services: { projects: { list: async () => [project], find: async key => key === id ? project : undefined } },
    deps: { projectAccess, accountSignIn: async () => true, agentCatalog: async () => ({ tools: [] }), ownModel: async () => null,
      editorChat: async options => { await gate?.(); return editorChat(options) } },
  }
  function start() {
    const conversations = context.services.conversations = conversationsModule.create(context), rooms = create(context)
    services.push(rooms, conversations)
    return rooms
  }
  const runtime = path.join(root, '.git/gusta/v1')
  const lines = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  const until = async found => {
    for (let n = 0; !await found(); n++) {
      assert.ok(n < 500, 'it never happened')
      await delay(10)
    }
  }
  const frames = (...types) => journal.since(0, [`room:${id}`]).filter(({ kind, data }) => kind === 'frame' && types.includes(data.type)).map(({ data }) => data)
  return {
    id, root, context, start, lines, until, frames, runtime, runFile: path.join(runtime, 'yammy-run.json'),
    run: async conversation => (await changeYammyRun(runtime, 'start', { conversation, hours: 1, level: 'large' }, { facts: { landTip: async () => null } })).run,
    state: () => readYammyRun(runtime),
    answers: count => until(() => frames('answer').length === count),
    turns: async conversation => (await (await openConversation(root, conversation)).read(conversation)).turns,
  }
}
// A room whose new conversation the planning agent holds.
async function talk(t, options) {
  const room = setup(t, options), rooms = room.start(), { id: conversation } = await rooms.newConversation(room.id)
  await room.run(conversation)
  return { ...room, rooms, conversation,
    plan: text => rooms.send(room.id, text, conversation, { author: PLANNER }),
    say: (text, more = {}) => rooms.receive(room.id, { type: 'send', text, conversation, ...more }) }
}

test('a client\'s frame that names an author is refused whole, by the room, by the external listener and by an engine', async t => {
  const { id, rooms, conversation, say, frames, lines, state } = await talk(t)
  for (const author of [PLANNER, 'owner', undefined]) await assert.rejects(say('go on', { author }), { statusCode: 400 })
  await assert.rejects(rooms.receive(id, { type: 'interrupt', conversation, author: 'owner' }), { statusCode: 400 })
  assert.deepEqual([frames('start', 'waiting', 'passed', 'notice'), lines()], [[], []])
  assert.equal((await state()).run.state, 'working')
  assert.equal(allowFrame({ type: 'send', text: 'go on', conversation, author: PLANNER }), null)
  // An engine of another client, such as an editor.
  const root = mkdtempSync(path.join(os.tmpdir(), 'gusta-planner-plain-')), events = []
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const engine = await editorChat({ targetRoot: root, env: {}, emit: event => events.push(event) })
  t.after(() => engine.dispose())
  await engine.receive({ type: 'send', text: '/help', author: PLANNER })
  assert.deepEqual(events.filter(({ type }) => ['start', 'notice'].includes(type)).map(({ type, text }) => [type, text]), [['notice', 'A message cannot name its author.']])
})

test('a message of the planning agent runs no command and is refused to its caller alone', async t => {
  const { id, rooms, conversation, plan, frames, answers, lines, context, state } = await talk(t)
  for (const text of ['/approve', ' /help', '\u202e/approve', '', '  ', 'x'.repeat(24001)]) assert.equal((await plan(text)).reason, 'text')
  await assert.rejects(rooms.send(id, 'plan it', undefined, { author: PLANNER }), { statusCode: 404 })
  context.services.owner = { paused: () => true }
  assert.deepEqual(await plan('plan it'), { ok: false, reason: 'paused', state: 'idle', status: '' })
  delete context.services.owner
  assert.deepEqual([frames('start', 'waiting', 'passed', 'notice', 'answer'), lines()], [[], []])
  assert.equal((await plan('work on it')).ok, true)
  assert.equal((await plan('and more')).reason, 'busy')
  assert.equal((await state()).run.state, 'working')
  await rooms.receive(id, { type: 'interrupt', conversation })
  await answers(1)
  // It writes in the conversation of its run alone.
  const { id: other } = await rooms.newConversation(id)
  assert.notEqual(other, conversation)
  assert.equal((await rooms.send(id, 'plan it', other, { author: PLANNER })).reason, 'ended')
  assert.equal(frames('start').length, 1)
})

test('an engine takes nothing but an ordinary message from the planning agent', async t => {
  const { root } = setup(t), events = []
  const engine = await editorChat({ targetRoot: root, env: { PATH: process.env.PATH }, emit: event => events.push(event) })
  t.after(() => engine.dispose())
  for (const frame of [{ type: 'decision', id: 'x', approve: true }, { type: 'interrupt' }, { type: 'send' }, { type: 'send', text: '/cancel' }]) {
    assert.equal(await engine.receive(frame, { author: PLANNER }), false)
  }
  assert.deepEqual(events.filter(({ type }) => !['ready', 'history', 'questions'].includes(type)), [])
})

test('the coordinator reads who wrote each message, and what the word of the planning agent is worth', async t => {
  const { id, conversation, plan, say, frames, answers, lines, turns, context } = await talk(t)
  assert.equal((await plan('Plan a \u202e"login".')).ok, true)
  await answers(1)
  assert.equal((await plan('Build it.')).ok, true)
  await answers(2)
  await say('Use one page.')
  await answers(3)
  await say('And now?')
  await answers(4)
  const read = lines()
  assert.deepEqual([[0, 'planning agent', 'Plan a "login".'], [1, 'planning agent', 'Build it.'], [2, 'owner', 'Use one page.'], [3, 'owner', 'And now?']]
    .filter(([index, author, message]) => !read[index].includes(said(author, message))), [])
  assert.deepEqual(read.map(prompt => prompt.match(RULE)?.length ?? 0), [1, 1, 0, 0])
  assert.match(read[0], /enough for one thing: the showcase of its own run.*A setting it names is no ask.*no standing instruction/)
  assert.ok(read.every(prompt => !prompt.includes('User: ')))
  // The frames, the saved turns and what an external session sees name it too. The owner's stay as they were.
  assert.deepEqual(frames('start').map(({ author }) => author), [PLANNER, PLANNER, undefined, undefined])
  assert.deepEqual((await turns(conversation)).map(({ parts }) => parts?.[0].authors), [[PLANNER], [PLANNER], undefined, undefined])
  assert.deepEqual(frames('history').at(-1).messages.filter(({ who }) => who === 'user').map(({ text, author }) => [text, author]),
    [['Plan a "login".', PLANNER], ['Build it.', PLANNER], ['Use one page.', undefined], ['And now?', undefined]])
  const grant = { projects: new Set([id]) }
  const shown = context.journal.since(0, [`room:${id}`]).map(event => filterEvent(event, grant)).filter(event => event?.data?.type === 'start')
  assert.deepEqual(shown.map(({ data }) => data.author), [PLANNER, PLANNER, undefined, undefined])
})

test('the owner\'s message during a turn of the planning agent is passed after the run is taken over', async t => {
  const { conversation, plan, say, frames, answers, lines, turns, state, until } = await talk(t)
  await plan('work on it')
  await until(() => lines().length === 1)
  await say('stop that')
  assert.equal((await state()).run.state, 'taken')
  assert.deepEqual((await state()).held, [])
  assert.equal((await plan('go on')).reason, 'busy')
  await say('finish')
  await answers(1)
  const [, first, second] = lines(), [{ text: line }] = frames('notice')
  assert.match(line, /^The owner took over this conversation and its Yammy run \(.* UTC\) has ended\. Work runs it started go on/)
  assert.ok(first.startsWith(said('owner', 'stop that') + '\n\nTold in this conversation by the server') && first.endsWith(JSON.stringify([line])), first)
  assert.equal(second, said('owner', 'finish'))
  assert.deepEqual(frames('passed').filter(({ text }) => text).map(({ text, author }) => [text, author]), [['stop that', undefined], ['finish', undefined]])
  const [{ parts }] = await turns(conversation)
  assert.deepEqual(parts.flatMap(({ messages, authors }) => messages.map((message, index) => [message, authors?.[index] ?? 'owner'])), [['work on it', PLANNER], ['stop that', 'owner'], ['finish', 'owner']])
  // The planning agent does not come back, and the line was told once.
  assert.equal((await plan('go on')).reason, 'ended')
  await say('and now')
  await answers(2)
  assert.equal(frames('notice').length, 1)
  // It stands in the history of the turn, never again as something new.
  assert.ok(!lines()[3].includes('since your last turn'), lines()[3])
})

test('the owner\'s message while the conversation opens for the planning agent takes the run over, and that message is dropped', async t => {
  const opens = Promise.withResolvers(), opening = Promise.withResolvers()
  const { conversation, plan, say, frames, answers, lines, state, turns } = await talk(t, { gate: () => { opening.resolve(); return opens.promise } })
  const planned = plan('plan it')
  await opening.promise
  const mine = say('mine')
  await delay(50)
  // Nothing is accepted before the conversation is open, so the run is not over yet.
  assert.deepEqual([frames('start'), (await state()).run.state], [[], 'working'])
  opens.resolve()
  await mine
  assert.equal((await state()).run.state, 'taken')
  assert.match((await planned).reason, /^(ended|busy)$/)
  await answers(1)
  assert.deepEqual(frames('start').map(({ text, author }) => [text, author]), [['mine', undefined]])
  assert.deepEqual((await turns(conversation)).map(({ request }) => request), ['mine'])
  assert.match(lines()[0], /User: mine\n\nTold in this conversation by the server.*took over this conversation/)
})

for (const first of ['the owner', 'the planning agent']) {
  test(`of two messages at the same moment, with that of ${first} in front, none of the planning agent follows the owner's`, async t => {
    const { plan, say, frames, answers, state } = await talk(t)
    await plan('look around')
    await answers(1)
    const both = { 'the owner': () => [say('finish mine'), plan('work on it')], 'the planning agent': () => [plan('work on it'), say('finish mine')] }[first]()
    await Promise.all(both)
    await answers(2)
    assert.equal((await state()).run.state, 'taken')
    const order = frames('start', 'passed').filter(({ text }) => text).slice(1).map(({ type, text }) => [type, text])
    // The owner's message starts a turn of its own, or is passed into the one that the planning agent had started.
    assert.deepEqual(order.at(-1)[1], 'finish mine')
    assert.ok(order.length === 1 || order.length === 2 && order[0][1] === 'work on it' && order[1][0] === 'passed', JSON.stringify(order))
  })
}

test('a take-over that fails refuses the message with the reason, and an ended run is none', async t => {
  const { say, frames, answers, lines, runFile, state, rooms, id, conversation } = await talk(t)
  const good = readFileSync(runFile, 'utf8')
  writeFileSync(runFile, '{')
  await assert.rejects(say('mine'), error => error.statusCode === 409 && /^The message was not taken: the Yammy run could not be ended\. ./.test(error.message))
  assert.deepEqual([frames('start', 'waiting', 'notice'), lines()], [[], []])
  writeFileSync(runFile, good)
  await changeYammyRun(path.dirname(runFile), 'finish', { id: JSON.parse(good).run.id, state: 'complete', title: 'Login' })
  assert.equal((await rooms.send(id, 'more', conversation, { author: PLANNER })).reason, 'ended')
  await say('mine')
  await answers(1)
  const { run, held } = await state()
  assert.deepEqual([run.state, Boolean(run.takenAt), held], ['complete', true, []])
})

test('a message that is refused leaves the run and its mark, and the next accepted one ends both', async t => {
  const room = setup(t), rooms = room.start(), { conversations } = room.context.services, place = `room:${room.id}`
  const { id: conversation } = await conversations.startRun(place)
  await room.run(conversation)
  const say = frame => rooms.receive(room.id, { type: 'send', conversation, ...frame })
  const now = async () => [(await room.state()).run.state, (await conversations.read(place, conversation)).conversation.mark]
  // The engine did not get the photo, the text is too long, or it is an approval by hand.
  for (const frame of [{ text: 'look', images: 1 }, { text: 'x'.repeat(24001) }, { text: '/approve' }]) await assert.rejects(say(frame), { statusCode: 409 })
  assert.deepEqual([await now(), room.frames('start')], [['working', 'yammy'], []])
  // The engine cannot open.
  const open = room.context.deps.editorChat
  await rooms.dispose()
  let broken = true
  room.context.deps.editorChat = async options => {
    if (broken) throw new Error('no tool')
    return open(options)
  }
  const next = room.start(), again = room.context.services.conversations
  await assert.rejects(next.receive(room.id, { type: 'send', conversation, text: 'mine' }))
  assert.deepEqual([(await room.state()).run.state, (await again.read(place, conversation)).conversation.mark], ['working', 'yammy'])
  broken = false
  // The planning agent still writes there. A command into its turn is refused, and a message is taken.
  assert.equal((await next.send(room.id, 'work on it', conversation, { author: PLANNER })).ok, true)
  await next.receive(room.id, { type: 'send', conversation, text: '/help' })
  assert.equal((await room.state()).run.state, 'working')
  await next.receive(room.id, { type: 'send', conversation, text: 'finish' })
  assert.deepEqual([(await room.state()).run.state, (await again.read(place, conversation)).conversation.mark], ['taken', null])
  await room.answers(1)
})

const PHOTO = { type: 'attach', index: 0, mediaType: 'image/png', data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, ...Array(8).fill(0)]).toString('base64') }

for (const [name, photos] of [['with a photo', 1], ['without one', 0]]) {
  test(`a photo that another device attaches while a message ${name} ends the run belongs to neither that message nor its refusal`, async t => {
    let meanwhile
    const room = setup(t, { projectAccess: async () => {
      const act = meanwhile
      meanwhile = null
      await act?.()
      return null
    } }), open = room.context.deps.editorChat, got = []
    // The other device comes between the promise of the engine to take the message and the end of the run.
    let attached = 0
    room.context.deps.editorChat = async options => {
      const engine = await open(options)
      return { ...engine, secure(message) {
        const secured = engine.secure(message)
        got.push(secured?.length ?? null)
        if (got.length === 1) meanwhile = async () => { await attach(); attached++ }
        return secured
      } }
    }
    const rooms = room.start(), { conversations } = room.context.services, place = `room:${room.id}`
    const { id: conversation } = await conversations.startRun(place)
    await room.run(conversation)
    const attach = () => rooms.receive(room.id, { ...PHOTO, conversation })
    if (photos) await attach()
    await rooms.receive(room.id, { type: 'send', text: 'look', conversation, ...(photos && { images: photos }) })
    await room.answers(1)
    assert.deepEqual([got, attached, (await room.state()).run.state], [[photos], 1, 'taken'])
    assert.equal(room.frames('start').length, 1)
    assert.equal(/\[/.test(room.frames('start')[0].text), Boolean(photos))
    // The photo of the other device still waits for its own message.
    await rooms.receive(room.id, { type: 'send', text: 'mine too', conversation, images: 1 })
    await room.answers(2)
  })
}

test('only an accepted message makes a conversation the one used last and that of the project folder', async t => {
  const room = setup(t), rooms = room.start(), { conversations } = room.context.services, place = `room:${room.id}`
  const { id: conversation } = await conversations.startRun(place)
  await room.run(conversation)
  const now = () => [conversations.last(place), conversations.folder(place)], say = frame => rooms.receive(room.id, { type: 'send', conversation, ...frame })
  await rooms.receive(room.id, { ...PHOTO, conversation })
  assert.deepEqual(now(), [null, null])
  // Its photo count is wrong, or it is too long.
  await assert.rejects(say({ text: 'look', images: 2 }), { statusCode: 409 })
  await assert.rejects(say({ text: 'x'.repeat(24001) }), { statusCode: 409 })
  assert.deepEqual([now(), (await room.state()).run.state], [[null, null], 'working'])
  await say({ text: 'work on it' })
  assert.deepEqual(now(), [conversation, conversation])
  // Beside another one: a command that the working turn refuses moves nothing, and a message passed to it does.
  const { id: other } = await rooms.newConversation(room.id)
  await say({ text: '/help' })
  assert.deepEqual(now(), [other, conversation])
  await say({ text: 'finish' })
  assert.deepEqual(now(), [conversation, conversation])
  await room.answers(1)
})

test('a message with a photo that is kept for a restart ends the run and is the one used last', async t => {
  const room = setup(t), rooms = room.start(), { conversations } = room.context.services, place = `room:${room.id}`
  const { id: conversation } = await conversations.startRun(place)
  await room.run(conversation)
  room.context.services.owner = { paused: () => true }
  await rooms.receive(room.id, { ...PHOTO, conversation })
  assert.equal(conversations.last(place), null)
  await rooms.receive(room.id, { type: 'send', text: 'look', images: 1, conversation })
  assert.deepEqual(room.frames('waiting').map(({ images }) => images), [1])
  assert.deepEqual([conversations.last(place), (await room.state()).run.state], [conversation, 'taken'])
})

test('in a project without a commit the first message of a marked conversation works there', async t => {
  const room = setup(t)
  rmSync(path.join(room.root, '.git'), { recursive: true })
  execFileSync('git', ['init', '-q', room.root])
  const rooms = room.start(), { conversations } = room.context.services, place = `room:${room.id}`
  const { id: conversation } = await conversations.startRun(place)
  await rooms.receive(room.id, { type: 'send', text: 'mine', conversation })
  await room.answers(1)
  assert.equal(conversations.folder(place), conversation)
})

for (const external of [false, true]) {
  test(`the first accepted message of the owner from ${external ? 'an external' : 'a trusted'} device ends the mark of the tab`, async t => {
    const room = setup(t), rooms = room.start(), { conversations } = room.context.services, place = `room:${room.id}`
    const { id: conversation } = await conversations.startRun(place)
    await room.run(conversation)
    const mark = async () => (await conversations.read(place, conversation)).conversation.mark
    assert.equal((await rooms.send(room.id, 'Plan it.', conversation, { author: PLANNER })).ok, true)
    await room.answers(1)
    await rooms.send(room.id, 'The server says so.', conversation, { fromServer: true })
    await room.answers(2)
    assert.equal(await mark(), 'yammy')
    // The server's message made it neither the one used last nor that of the project folder.
    assert.deepEqual([conversations.last(place), conversations.folder(place)], [null, null])
    const say = () => rooms.receive(room.id, { type: 'send', text: 'mine', conversation }, { external })
    const good = readFileSync(room.runFile, 'utf8')
    writeFileSync(room.runFile, '{')
    await assert.rejects(say(), { statusCode: 409 })
    assert.equal(await mark(), 'yammy')
    writeFileSync(room.runFile, good)
    await say()
    await room.answers(3)
    assert.equal(await mark(), null)
    await conversations.dispose()
    assert.equal(room.context.journal.since(0, [place]).findLast(({ kind, data }) => kind === 'conversations' && data.id === conversation).data.mark, null)
  })
}

test('the end of a rights request reaches the conversation without taking the run over', async t => {
  const poll = REQUEST.pollMs
  REQUEST.pollMs = 5
  t.after(() => { REQUEST.pollMs = poll })
  const { id, conversation, context, rooms, plan, say, frames, answers, state } = await talk(t)
  context.services.rooms = rooms
  const rights = await createRights(context)
  t.after(() => rights.dispose())
  const ask = () => rights.request({ project: id, kind: 'containers', reason: 'Tests need a database.', conversation })
  // The owner allows the kind for good. The next request passes without the owner.
  await rights.settle((await rights.answer(id, (await ask()).id, { answer: 'always' })).id, { ok: true, text: 'Ready.' })
  await answers(1)
  assert.equal((await plan('Plan it.')).ok, true)
  await answers(2)
  const passed = await ask()
  assert.deepEqual([passed.state, passed.answer], ['allowed', null])
  await rights.settle(passed.id, { ok: true, text: 'Ready again.' })
  await answers(3)
  assert.match(frames('start').at(-1).text, new RegExp(`^Rights request ${passed.id} .*: done`))
  const { run, held } = await state()
  assert.deepEqual([run.state, held, frames('notice')], ['working', [conversation], []])
  // The planning agent still writes there, until the owner does.
  assert.equal((await plan('Go on.')).ok, true)
  await answers(4)
  await say('mine')
  await answers(5)
  assert.equal((await state()).run.state, 'taken')
})

test('a letter and its end reach the engines once, as the server\'s messages and never as the owner\'s', async t => {
  const room = setup(t), { context, id } = room, { projects } = context.services
  // The one project of the fixture stands on both sides: the sender is another name of it.
  const sender = { id: 'other', name: 'other', root: room.root }, [own] = await projects.list()
  projects.list = async () => [own, sender]
  projects.find = async key => [own, sender].find(project => project.id === key)
  context.deps = { ...context.deps, heldSecrets: async () => [], liveStore: { holdsSecret: () => false } }
  const rooms = context.services.rooms = room.start(), letters = context.services.letters = createLetters(context)
  t.after(() => letters.dispose())
  const { id: asking } = await rooms.newConversation('other')
  const sent = await letters.send('other', { to: id, what: 'Add it.', why: 'Needed.', done: 'It opens.', conversation: asking })
  assert.equal(rooms.state(id), 'question')
  const { letters: [allowed] } = await letters.answer(id, sent.id, { answer: 'allow' })
  await room.answers(1)
  assert.equal(room.frames('start')[0].author, 'server')
  // Carriage returns and terminal codes do not reach the journal, and the end is still found there.
  await letters.end(id, sent.id, { ok: false, text: 'First.\r\n\u001b[31mSecond.\u202e' })
  const ofSender = type => context.journal.since(0, ['room:other']).filter(({ kind, data }) => kind === 'frame' && data.type === type)
  await room.until(() => ofSender('answer').length === 1)
  await delay(200)
  assert.deepEqual([ofSender('start').length, ofSender('start')[0].data.author, ofSender('start')[0].conversation], [1, 'server', asking])
  const ended = JSON.parse(readFileSync(path.join(webStateDir(context.env), 'letters.json'), 'utf8')).letters[0]
  assert.deepEqual([ended.heard, ofSender('start')[0].data.text], [true, endMessage(ended)])
  assert.ok(room.lines().every(line => !line.includes('User: Letter')) && room.lines().some(line => line.includes('Server: Letter')))
  assert.deepEqual((await room.turns(allowed.to.work))[0].parts[0].authors, ['server'])
})

test('without a run the owner\'s message reaches the engine and the coordinator as before', async t => {
  const room = setup(t), given = [], open = room.context.deps.editorChat
  room.context.deps.editorChat = async options => {
    const engine = await open(options)
    return { ...engine, receive: (...all) => { given.push(all); return engine.receive(...all) } }
  }
  const rooms = room.start(), { id: conversation } = await rooms.newConversation(room.id)
  await rooms.receive(room.id, { type: 'send', text: 'hello', conversation })
  await room.answers(1)
  // Beside the message the engine gets only the room's call for an accepted one.
  const [[frame, { onAccepted, ...rest }]] = given
  assert.equal(given.length, 1)
  assert.deepEqual([frame, rest, typeof onAccepted], [{ type: 'send', text: 'hello' }, { photos: [] }, 'function'])
  assert.ok(room.lines()[0].endsWith('User: hello'))
  assert.deepEqual(room.frames('start'), [{ type: 'start', text: 'hello', speaker: 'claude' }])
  assert.equal('parts' in room.frames('answer')[0], false)
  assert.equal(existsSync(room.runFile), false)
})

test('a turn of the planning agent that fails, and one that a restart cuts, stay its own', async t => {
  const { id, rooms, conversation, plan, start, answers, lines, frames, turns, until, state, context } = await talk(t)
  await plan('fail now')
  await answers(1)
  assert.deepEqual((await turns(conversation)).map(({ ended, parts }) => [ended, parts]), [['failed', [{ messages: ['fail now'], authors: [PLANNER] }]]])
  await plan('work on it')
  // The tool has named its session, so the turn goes on in it.
  await until(() => lines().length === 2 && context.journal.since(0, [`room:${id}`]).findLast(({ kind }) => kind === 'session')?.data.id)
  await rooms.dispose()
  const next = start()
  await next.deliverKept()
  await until(() => lines().length === 3)
  // The server's own text is told as such, with the author of what it quotes and the rule.
  assert.match(lines()[2], /\nServer: The server restarted[^]*this message of the planning agent of a Yammy run, not of the owner/)
  assert.equal(lines()[2].match(RULE).length, 1)
  assert.deepEqual(frames('start').map(({ text, author, again }) => [text, author, again]), [['fail now', PLANNER, undefined], ['work on it', PLANNER, undefined], ['work on it', PLANNER, true]])
  // The owner's message still takes the run over and is passed into the turn that goes on.
  await next.receive(id, { type: 'send', text: 'finish', conversation })
  assert.equal((await state()).run.state, 'taken')
  await until(async () => (await turns(conversation)).length === 3)
  const saved = await turns(conversation)
  assert.deepEqual(saved.map(({ ended }) => ended), ['failed', 'cut', undefined])
  assert.deepEqual(saved.map(({ parts }) => parts.flatMap(({ messages, authors }) => messages.map((_, index) => authors?.[index] ?? 'owner'))), [[PLANNER], [PLANNER], [PLANNER, 'owner']])
})
