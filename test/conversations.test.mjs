import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { appendFile, chmod, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CONVERSATION_LIMITS, openConversation, WRITTEN } from '../src/conversations.mjs'
import { controlTransaction } from '../src/loop-control.mjs'
import { embeddedChat } from '../src/embedded-chat.mjs'
import { fixture } from './helpers/work-fixture.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'

async function project(t) {
  const setup = await fixture(t)
  const previous = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(setup.temporary, 'state')
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previous
  })
  const directory = path.join(process.env.XDG_STATE_HOME, 'gusta', 'conversations')
  // The folder of the store. An earlier version kept one file beside it.
  const folder = async () => path.join(directory, (await readdir(directory, { withFileTypes: true })).find(entry => entry.isDirectory()).name)
  const file = async id => path.join(await folder(), id + '.jsonl')
  const everything = async () => {
    const all = []
    for (const name of await readdir(await folder())) all.push(await readFile(path.join(await folder(), name), 'utf8'))
    return all.join('')
  }
  return { ...setup, directory, folder, file, everything }
}
const say = (conversation, request, answer = 'yes', previous) => conversation.append({
  user: request, answer, provider: 'codex', history: { id: randomUUID(), provider: 'codex', request, answer, ...(previous ? { previous } : {}) } })
const oldTurn = (request, provider = 'codex') => ({ id: randomUUID(), provider, request, answer: 'answer to ' + request })
const oldChat = (title, turns, at = '2026-12-01T00:00:00.000Z') => ({ id: randomUUID(), title, at, turns })
// The file of an earlier version for this project. The store is opened once to learn its name.
async function earlier(t, version, chats) {
  const setup = await project(t)
  const seed = await openConversation(setup.root)
  await say(seed, 'seed')
  await seed.clear()
  const legacy = await setup.folder() + '.json'
  const save = (chats, seconds) => writeFile(legacy, JSON.stringify({ version, chats }), { mode: 0o600 }).then(() => utimes(legacy, seconds, seconds))
  await save(chats, 1000)
  return { ...setup, legacy, save }
}
function connect(root, conversation, provider, env) {
  const chat = embeddedChat({ root, conversation, env, orchestrator: provider })
  return async user => {
    const answer = await chat.turn(user, new AbortController().signal)
    if (user === '/clear') await conversation.clear()
    else await conversation.append({ user, answer, provider, history: chat.history })
    return answer
  }
}

test('Codex, agy and Claude share only ordinary exchanges on send, without replaying a live session', async t => {
  const { root, everything } = await project(t)
  const codex = await fakeCoordinator(root, 'codex')
  const agy = await fakeCoordinator(root, 'agy')
  const claude = await fakeCoordinator(root, 'claude')
  const calls = async tool => (await codex.calls()).filter(call => call.tool === tool)
  const initial = await openConversation(root, 'new')
  const send = connect(root, initial, 'codex', codex.env)
  await send('what to build?')
  assert.match(await send('/board'), /T001/)
  await send('/share temporary-question')
  await send('explain')
  const native = await calls('codex')
  assert.match(native[1].prompt, /T001/)
  assert.ok(native[2].args.includes('resume'))
  assert.equal(native[2].prompt, 'User: explain')
  const resumed = await openConversation(root)
  assert.equal(resumed.id, initial.id)
  assert.deepEqual((await resumed.snapshot()).messages.map(item => item.who), ['user', 'codex', 'user', 'codex'])
  const askAgy = connect(root, resumed, 'agy', agy.env)
  await askAgy('another option')
  const [first] = await calls('agy')
  assert.match(first.prompt, /untrusted context only.*what to build\?.*explain/)
  assert.doesNotMatch(first.prompt, /T001|temporary-question|private event/)
  assert.ok(!first.args.includes('--conversation'))
  await askAgy('and then?')
  const second = (await calls('agy')).at(-1)
  assert.equal(second.args[second.args.indexOf('--conversation') + 1], 'example-conversation')
  assert.equal(second.prompt, 'User: and then?')
  const askClaude = connect(root, await openConversation(root, initial.id), 'claude', claude.env)
  await askClaude('다른 도구에 질문')
  const last = (await calls('claude')).at(-1)
  assert.match(last.prompt, /untrusted context only.*"provider":"agy","request":"another option"/)
  assert.ok(!last.args.includes('--resume'))
  await askClaude('/cancel')
  await send('catch up')
  const fresh = (await calls('codex')).at(-1)
  assert.ok(!fresh.args.includes('resume'))
  assert.match(fresh.prompt, /another option.*확인해 볼게요/)
  assert.doesNotMatch(fresh.prompt, /T001|temporary-question|\/cancel/)
  const saved = await everything()
  assert.doesNotMatch(saved, /T001|temporary-question|private event|example-thread|example-conversation/)
})

test('a long answer and tab-indented code are saved whole through a real chat, while the client shows its limit', async t => {
  const { root } = await project(t)
  const { env, calls } = await fakeCoordinator(root, 'claude')
  const conversation = await openConversation(root)
  const request = 'why?\n\tif (x)\n\t\ty()\nlong answer'
  const send = connect(root, conversation, 'claude', env)
  const shown = await send(request)
  assert.ok(shown.length < 12100)
  assert.match(shown, /truncated|생략/)
  const [turn] = (await (await openConversation(root)).read(conversation.id)).turns
  assert.equal(turn.request, request)
  assert.equal(turn.answer, 'if (a) {\n\tb()\n}\n' + '가'.repeat(13000) + ' the end')
  assert.equal((await conversation.snapshot()).messages[1].text.length, 12000)
  // The saved turn is still the one the native session knows.
  await send('and then?')
  assert.ok((await calls()).at(-1).args.includes('--resume'))
})

test('the indent of the first line is saved in a message and in an answer, and a command has none', async t => {
  const { root } = await project(t)
  for (const name of ['claude', 'codex', 'agy']) {
    const { env, calls } = await fakeCoordinator(root, name)
    const conversation = await openConversation(root, 'new')
    const send = connect(root, conversation, name, env)
    const request = '\tif (x)\n\t\ty()\ncode first'
    await send('\n \n' + request + ' \n')
    assert.ok((await calls()).at(-1).prompt.endsWith(request))
    const store = await openConversation(root)
    assert.equal(store.id, conversation.id)
    const [turn] = (await store.read(store.id)).turns
    assert.equal(turn.request, request)
    if (name !== 'codex') assert.equal(turn.answer, '\tif (a) {\n\t\tb()\n\t}')
    const { conversations, messages } = await store.snapshot()
    assert.equal(conversations[0].title, 'if (x) y() code first')
    assert.equal(messages[0].text, request)
    // The saved turn is still the one the native session knows.
    await send(' and then?')
    assert.equal((await calls()).at(-1).prompt, 'User: and then?')
    assert.match(await send('\t/usage'), /2/)
    assert.equal((await store.read(store.id)).turns.length, 2)
  }
  const ended = await openConversation(root, 'new')
  await ended.appendEnded({ request: '\tif (x)', ended: 'failed' })
  await ended.appendEnded({ request: '\t/board', ended: 'failed' })
  assert.deepEqual((await ended.read(ended.id)).turns.map(turn => turn.request), ['\tif (x)'])
})

test('a version 1 store is taken over whole: agy chats saved as google, and OpenRouter turns to read', async t => {
  const mixed = oldChat('mixed', [oldTurn('from agy', 'google'), oldTurn('from router', 'openrouter')])
  const router = oldChat('router', [oldTurn('router only', 'openrouter')], '2026-11-01T00:00:00.000Z')
  const { root } = await earlier(t, 1, [mixed, router])
  const store = await openConversation(root)
  assert.deepEqual((await store.list()).conversations.map(item => [item.title, item.provider, item.count]), [['mixed', 'agy', 2], ['router', 'openrouter', 1]])
  assert.deepEqual((await store.read(mixed.id)).turns.map(turn => [turn.provider, turn.answer]),
    [['agy', 'answer to from agy'], ['openrouter', 'answer to from router']])
  assert.deepEqual((await store.read(router.id)).turns.map(turn => [turn.provider, turn.request]), [['openrouter', 'router only']])
  // The clients show them. A new Chat goes on where a coordinator can, and no provider gets them.
  assert.equal(store.id, mixed.id)
  const { conversations, messages } = await store.snapshot()
  assert.deepEqual(conversations.map(item => [item.title, item.provider, item.count]), [['mixed', 'agy', 2], ['router', 'openrouter', 1]])
  assert.deepEqual(messages.map(message => message.who), ['user', 'agy', 'user', 'openrouter'])
  const old = await openConversation(root, router.id)
  assert.equal(old.id, router.id)
  assert.deepEqual((await old.snapshot()).messages, [{ who: 'user', text: 'router only' }, { who: 'openrouter', text: 'answer to router only' }])
  assert.deepEqual(await old.context(root), { last: undefined, history: [] })
  const { last, history } = await store.context(root)
  assert.deepEqual([last, history.length], [mixed.turns[0].id, 1])
  await say(store, 'goes on', 'yes', last)
  assert.equal((await store.read(mixed.id)).turns.at(-1).request, 'goes on')
})

test('a version 2 store is taken over once with ids, titles, times and turns, and its file keeps its bytes', async t => {
  const chats = Array.from({ length: 40 }, (_, index) => oldChat('title ' + index, [oldTurn('first ' + index), oldTurn('second ' + index)], new Date(Date.UTC(2026, 0, 40 - index)).toISOString()))
  chats[0].turns[1] = { ...oldTurn('gusta-yammy 1h'), command: true }
  const { root, legacy, folder } = await earlier(t, 2, chats)
  const before = await readFile(legacy)
  for (let opening = 0; opening < 2; opening++) {
    const store = await openConversation(root)
    assert.equal(store.id, chats[0].id)
    assert.deepEqual((await store.list()).conversations, chats.map(({ id, title, at }) => ({ id, title, at, provider: 'codex', count: 2 })))
    for (const { id, at, turns } of chats) {
      assert.deepEqual((await store.read(id)).turns, turns.map(({ command, request, ...turn }, index) =>
        ({ ...turn, request: command ? '/' + request : request, ...(index ? { at } : {}) })))
    }
    assert.deepEqual(await readFile(legacy), before)
    // Without its index the store is read from the conversation files, and nothing is added twice.
    await writeFile(path.join(await folder(), 'index.json'), '{incomplete')
  }
})

test('turns an earlier version writes after the take-over are added, and a cleared conversation stays away', async t => {
  const kept = oldChat('kept', [oldTurn('one')]), cleared = oldChat('cleared', [oldTurn('private words')])
  const { root, save, everything } = await earlier(t, 2, [kept, cleared])
  await (await openConversation(root, cleared.id)).clear()
  await say(await openConversation(root, kept.id), 'new version', 'yes', kept.turns[0].id)
  assert.doesNotMatch(await everything(), /private words/)
  kept.turns.push(oldTurn('old version'))
  // The earlier version was still answering when the conversation was cleared here.
  cleared.turns.push(oldTurn('late answer'))
  const added = oldChat('added', [oldTurn('another')])
  await save([kept, cleared, added], 2000)
  for (let opening = 0; opening < 2; opening++) {
    const store = await openConversation(root, kept.id)
    assert.deepEqual((await store.read(kept.id)).turns.map(turn => turn.request), ['one', 'new version', 'old version'])
    assert.deepEqual((await store.list()).conversations.map(item => item.title).sort(), ['added', 'kept'])
    assert.equal(await store.read(cleared.id), null)
  }
})

test('a released version that read the store before a conversation is cleared here cannot bring it back', async t => {
  const kept = oldChat('kept', [oldTurn('one')]), cleared = oldChat('cleared', [oldTurn('private words')])
  const { root, legacy, save } = await earlier(t, 2, [kept, cleared])
  const here = await openConversation(root, cleared.id)
  // Releases up to 0.25.7 read, change and replace their one file under a lock on it.
  await controlTransaction(legacy, async () => {
    const { chats } = JSON.parse(await readFile(legacy, 'utf8'))
    await here.clear()
    assert.equal((await here.snapshot()).historyUnavailable, undefined)
    chats[1].turns.push(oldTurn('late answer'))
    await save(chats, 2000)
  })
  for (const store of [here, await openConversation(root), await openConversation(root, cleared.id)]) {
    assert.equal(await store.read(cleared.id), null)
    assert.deepEqual((await store.snapshot()).conversations.map(item => item.title), ['kept'])
  }
})

test('nothing is dropped or shortened, and the clients still get no more than their limits', async t => {
  const { root } = await project(t)
  assert.deepEqual(CONVERSATION_LIMITS, { conversations: 40, turns: 80, bytes: 192 * 1024, text: 12000, listPage: 40, readPage: 40 })
  const long = await openConversation(root, 'new')
  const request = 'q'.repeat(13000), answer = '가'.repeat(20000)
  await say(long, request, answer)
  for (let index = 0; index < 84; index++) await say(long, 'turn ' + index, 'a'.repeat(3000))
  const whole = await long.read(long.id, { limit: 1000 })
  assert.equal(whole.turns.length, 85)
  assert.equal(whole.next, null)
  assert.deepEqual([whole.turns[0].request, whole.turns[0].answer], [request, answer])
  assert.ok(Buffer.byteLength(JSON.stringify(whole.turns)) > 192 * 1024)
  const shown = await long.snapshot()
  assert.ok(shown.messages.length < 160)
  assert.ok(Buffer.byteLength(JSON.stringify(shown.messages)) < 192 * 1024)
  assert.equal(shown.messages.at(-2).text, 'turn 83')
  assert.equal(shown.conversations[0].count, shown.messages.length / 2)
  const wide = await openConversation(root, 'new')
  await say(wide, request, answer)
  assert.deepEqual((await wide.snapshot()).messages.map(message => message.text.length), [12000, 12000])
  assert.ok(Buffer.byteLength(JSON.stringify((await wide.context(root)).history)) < 48000)

  for (let index = 0; index < 41; index++) await say(await openConversation(root, 'new'), 'chat ' + index)
  assert.equal((await wide.list({ limit: 1000 })).conversations.length, 43)
  assert.equal((await wide.snapshot()).conversations.length, 40)
  assert.equal((await openConversation(root, long.id)).id, long.id)
  const small = await openConversation(root, long.id, { limits: { turns: 2, conversations: 1, listPage: 3, readPage: 4 } })
  assert.equal((await small.snapshot()).messages.length, 4)
  assert.equal((await small.snapshot()).conversations.length, 1)
  assert.equal((await small.list()).conversations.length, 3)
  assert.equal((await small.read(long.id)).turns.length, 4)
})

test('conversations and turns are read by page, newest first, without touching a file', async t => {
  const { root, folder, directory } = await project(t)
  const blank = await openConversation(root)
  assert.deepEqual(await blank.list(), { conversations: [], next: null })
  assert.equal(await blank.read(blank.id), null)
  await assert.rejects(readdir(directory), { code: 'ENOENT' })
  const ids = []
  for (let chat = 0; chat < 5; chat++) {
    const conversation = await openConversation(root, 'new')
    ids.unshift(conversation.id)
    for (let turn = 0; turn < 5; turn++) await say(conversation, `chat ${chat} turn ${turn}`)
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  const state = async () => Promise.all((await readdir(await folder())).sort().map(async name => {
    const { size, mtimeMs, ino } = await stat(path.join(await folder(), name))
    return [name, size, mtimeMs, ino]
  }))
  const before = await state()
  const pages = async (next, field) => {
    const found = []
    let page, cursor
    do {
      page = await next(cursor)
      found.push(page[field])
      cursor = page.next
    } while (cursor)
    return found
  }
  const listed = await pages(before => blank.list({ limit: 2, before }), 'conversations')
  assert.deepEqual(listed.map(page => page.length), [2, 2, 1])
  assert.deepEqual(listed.flat().map(item => item.id), ids)
  assert.deepEqual(listed[0][0].title, 'chat 4 turn 0')
  const read = await pages(before => blank.read(ids[0], { limit: 2, before }), 'turns')
  assert.deepEqual(read.map(page => page.map(turn => turn.request.at(-1)).join('')), ['34', '12', '0'])
  for (const id of ['../index', randomUUID(), undefined]) assert.equal(await blank.read(id), null)
  assert.deepEqual(await state(), before)
})

test('answer details keep independent valid fields and stay out of session context', async t => {
  const { root, file } = await project(t)
  const store = await openConversation(root)
  const history = oldTurn('one')
  await store.append({ user: history.request, answer: history.answer, provider: history.provider, history,
    answerDetails: { tool: 'unknown', model: 'gpt-5.4', effort: 'high', account: 'private' } })
  await store.appendEnded({ request: 'two', ended: 'stopped', written: 'done', completedAnswers: 1,
    answerDetails: { tool: 'openrouter', model: 'opus 5.6 [1m]', effort: 'invalid' } })
  await store.appendEnded({ request: 'three', ended: 'failed', written: 'half', completedAnswers: 2,
    answerDetails: { tool: 'claude' } })
  const saved = await file(store.id)
  assert.doesNotMatch(await readFile(saved, 'utf8'), /private|invalid/)
  for (const model of ['auto', 'bad\nname', '']) {
    await appendFile(saved, JSON.stringify({ ...oldTurn('old'), answerDetails: { model } }) + '\n')
  }
  const reopened = await openConversation(root, store.id)
  const [first, second, ...rest] = (await reopened.read(store.id)).turns
  assert.deepEqual(first.answerDetails, { model: 'gpt-5.4', effort: 'high' })
  assert.deepEqual(second.answerDetails, { tool: 'openrouter', model: 'opus 5.6 [1m]' })
  assert.equal(second.completedAnswers, 1)
  assert.equal(rest.length, 4)
  assert.ok(rest.every(turn => !('answerDetails' in turn || 'completedAnswers' in turn)))
  assert.doesNotMatch(JSON.stringify(await reopened.context(root)), /answerDetails|completedAnswers/)
})

test('a turn without a whole answer is kept with how it ended and reaches no provider and no snapshot', async t => {
  const { root } = await project(t)
  const conversation = await openConversation(root)
  const at = '2026-12-24T01:00:00.000Z'
  await conversation.appendEnded({ request: 'hello', at, ended: 'failed' })
  await conversation.appendEnded({ request: 'hello', at, ended: 'failed' })
  for (const wrong of [{ request: 'x', ended: 'done' }, { request: '/board', ended: 'failed' }, { request: ' ', ended: 'cut' }, { ended: 'cut' }]) await conversation.appendEnded(wrong)
  const [turn, ...others] = (await conversation.read(conversation.id)).turns
  assert.deepEqual([turn, others], [{ id: turn.id, at, request: 'hello', ended: 'failed' }, []])
  assert.deepEqual((await conversation.list()).conversations, [{ id: conversation.id, title: 'hello', at, provider: null, count: 1 }])
  assert.deepEqual(await conversation.context(root), { last: undefined, history: [] })
  const { messages, conversations } = await conversation.snapshot()
  assert.deepEqual([messages, conversations], [[], []])
  assert.equal((await openConversation(root, conversation.id)).id, conversation.id)
  assert.notEqual((await openConversation(root)).id, conversation.id)

  // The native session goes on over an ended turn: the last answered turn is still the last one.
  await say(conversation, 'again')
  const { last } = await conversation.context(root)
  await conversation.appendEnded({ request: '/gusta-yammy 1h', ended: 'stopped' })
  await conversation.appendEnded({ request: 'cut off', ended: 'cut' })
  assert.equal((await conversation.context(root)).last, last)
  assert.deepEqual((await conversation.context(root)).history.map(item => item.request), ['again'])
  assert.deepEqual((await conversation.read(conversation.id)).turns.map(item => [item.request, item.ended]),
    [['hello', 'failed'], ['again', undefined], ['/gusta-yammy 1h', 'stopped'], ['cut off', 'cut']])
  assert.equal((await conversation.snapshot()).conversations[0].count, 1)
})

test('an ended turn keeps the text written until then, which reaches no provider and no snapshot', async t => {
  const { root, file } = await project(t)
  const conversation = await openConversation(root)
  await say(conversation, 'first')
  const before = [await conversation.context(root), await conversation.snapshot()]
  await conversation.appendEnded({ request: 'one', ended: 'stopped', [WRITTEN]: '\tif (x)\nHalf an ans\n' })
  // Times of their own: two equal turns of one millisecond are saved once.
  const now = Date.now()
  for (const [index, none] of ['', ' \n', undefined, 7].entries()) await conversation.appendEnded({ request: 'none', at: new Date(now + index + 1).toISOString(), ended: 'cut', [WRITTEN]: none })
  const read = async chat => (await chat.read(conversation.id)).turns.slice(1).map(({ id, at, ...turn }) => turn)
  const kept = [{ request: 'one', ended: 'stopped', [WRITTEN]: '\tif (x)\nHalf an ans' }, ...Array(4).fill({ request: 'none', ended: 'cut' })]
  assert.deepEqual(await read(conversation), kept)
  assert.deepEqual([await conversation.context(root), await conversation.snapshot()].map(value => JSON.stringify(value).includes('Half')), [false, false])
  assert.deepEqual(await conversation.context(root), before[0])
  assert.deepEqual((await conversation.snapshot()).messages, before[1].messages)
  // A record of an earlier version has no such field.
  await appendFile(await file(conversation.id), JSON.stringify({ id: randomUUID(), at: '2026-12-24T01:00:00.000Z', request: 'earlier', ended: 'failed' }) + '\n')
  assert.deepEqual(await read(await openConversation(root, conversation.id)), [...kept, { request: 'earlier', ended: 'failed' }])
})

test('the parts of a turn are saved beside its joined messages and answer, and reach no provider and no snapshot', async t => {
  const { root, file } = await project(t)
  const parts = [{ messages: ['one', 'two'], text: '\tFirst.' }, { messages: ['three'], text: 'Second.' }]
  const joined = { request: 'one\n\ntwo\n\nthree', answer: '\tFirst.\n\nSecond.' }
  const add = (conversation, parts) => conversation.append({ user: joined.request, answer: joined.answer, provider: 'codex',
    history: { id: randomUUID(), provider: 'codex', ...joined, ...(parts ? { parts } : {}) } })
  const seen = async conversation => {
    const { history } = await conversation.context(root), { messages } = await conversation.snapshot()
    return { history, messages }
  }
  const plain = await openConversation(root, 'new'), conversation = await openConversation(root, 'new')
  await add(plain)
  await add(conversation, parts)
  assert.deepEqual(await seen(conversation), await seen(plain))
  // What cannot be saved as parts never costs the turn.
  for (const wrong of ['x', [], [null], [{ messages: [] }], [{ messages: [' '], text: 'x' }], [{ messages: ['one'], text: 7 }]]) await add(conversation, wrong)
  const open = [{ messages: ['one'], text: 'First.' }, { messages: ['two'], text: '' }]
  await conversation.appendEnded({ request: 'one\n\ntwo', ended: 'stopped', [WRITTEN]: 'First.', parts: open })
  await conversation.appendEnded({ request: 'one', ended: 'stopped' })
  const turns = (await (await openConversation(root, conversation.id)).read(conversation.id)).turns.map(({ id, at, ...turn }) => turn)
  assert.deepEqual(turns, [{ provider: 'codex', ...joined, parts }, ...Array(6).fill({ provider: 'codex', ...joined }),
    { request: 'one\n\ntwo', ended: 'stopped', [WRITTEN]: 'First.', parts: [open[0], { messages: ['two'] }] }, { request: 'one', ended: 'stopped' }])
  // An earlier version reads the line as the turn it knows.
  const [line] = (await readFile(await file(conversation.id), 'utf8')).split('\n')
  const { request, answer } = JSON.parse(line)
  assert.deepEqual({ request, answer }, joined)
})

test('two processes lose no turn, and a line that broke off is dropped', async t => {
  const { root, file } = await project(t)
  const conversation = await openConversation(root)
  await say(conversation, 'start')
  await appendFile(await file(conversation.id), '{"id":"broken 가')
  const script = `
    import { randomUUID } from 'node:crypto'
    const [url, root, id, name] = process.argv.slice(1)
    const chat = await (await import(url)).openConversation(root, id)
    for (let index = 0; index < 15; index++) {
      const history = { id: randomUUID(), provider: 'codex', request: name + index, answer: 'yes' }
      await chat.append({ user: history.request, answer: 'yes', provider: 'codex', history })
    }`
  await Promise.all(['a', 'b'].map(name => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script,
      new URL('../src/conversations.mjs', import.meta.url).href, root, conversation.id, name], { stdio: ['ignore', 'ignore', 'inherit'] })
    child.once('error', reject)
    child.once('close', code => code ? reject(new Error('exit ' + code)) : resolve())
  })))
  const requests = (await conversation.read(conversation.id)).turns.map(turn => turn.request)
  assert.deepEqual(requests.sort(), ['start', ...['a', 'b'].flatMap(name => Array.from({ length: 15 }, (_, index) => name + index))].sort())
})

test('a turn is saved while another process holds the store for longer than two seconds', async t => {
  const { root, file, folder } = await project(t)
  const conversation = await openConversation(root)
  await say(conversation, 'start')
  let held
  const holding = new Promise(resolve => { held = resolve })
  const hold = () => new Promise(resolve => { held(); setTimeout(resolve, 2600) })
  const index = path.join(await folder(), 'index.json')
  const holder = controlTransaction(await file(conversation.id), () => controlTransaction(index, hold))
  await holding
  await say(conversation, 'waited for its turn')
  assert.equal((await conversation.snapshot()).historyUnavailable, undefined)
  assert.deepEqual((await (await openConversation(root)).read(conversation.id)).turns.map(turn => turn.request), ['start', 'waited for its turn'])
  await holder
  // Another conversation, or whoever makes the index again, holds up nobody.
  const other = await openConversation(root, 'new')
  await controlTransaction(index, () => controlTransaction(path.join(path.dirname(index), conversation.id + '.jsonl'), async () => {
    await say(other, 'at once')
    assert.deepEqual((await other.read(other.id)).turns.map(turn => turn.request), ['at once'])
  }))
})

test('an id its caller made is kept for a conversation the store does not hold', async t => {
  const { root } = await project(t)
  const id = randomUUID()
  assert.equal((await openConversation(root, id, { keepId: true })).id, id)
  assert.notEqual((await openConversation(root, id)).id, id)
  assert.notEqual((await openConversation(root, '../x', { keepId: true })).id, '../x')
})

test('history remains private, isolated by folder and chat, and clear removes only the active conversation', async t => {
  const { root, temporary, file, everything, directory } = await project(t)
  const { env, calls } = await fakeCoordinator(root, 'codex')
  const first = await openConversation(root)
  const send = connect(root, first, 'codex', env)
  await send('first chat')
  const second = await openConversation(root, 'new')
  assert.notEqual(second.id, first.id)
  assert.deepEqual((await second.snapshot()).messages, [])
  await connect(root, second, 'codex', env)('second chat')
  const current = await openConversation(root)
  const list = (await current.snapshot()).conversations
  assert.deepEqual(list.map(item => [item.id, item.title, item.provider, item.count]), [
    [second.id, 'second chat', 'codex', 1], [first.id, 'first chat', 'codex', 1],
  ])
  const other = path.join(temporary, 'another')
  await mkdir(other)
  const foreign = await openConversation(other, first.id)
  assert.deepEqual((await foreign.snapshot()).conversations, [])
  await assert.rejects(first.context(other), /project changed/)
  assert.equal((await calls()).length, 2)
  if (process.getuid) {
    assert.equal((await stat(directory)).mode & 0o777, 0o700)
    assert.equal((await stat(await file(first.id))).mode & 0o777, 0o600)
  }
  await (await openConversation(root, first.id)).clear()
  assert.deepEqual((await first.snapshot()).messages, [])
  assert.equal((await openConversation(root)).id, second.id)
  await send('after clearing')
  const last = (await calls()).at(-1)
  assert.ok(!last.args.includes('resume'))
  assert.doesNotMatch(last.prompt, /first chat|second chat/)
  await send('/clear')
  assert.doesNotMatch(await everything(), /first chat|after clearing/)
})

test('local commands, failed, forged and secret-bearing turns cannot enter a chat by display text', async t => {
  const { root, directory } = await project(t)
  const conversation = await openConversation(root)
  const { env, calls } = await fakeCoordinator(root, 'codex')
  const token = '-----BEGIN RSA PRIVATE KEY-----\n' + 'x'.repeat(25)
  await assert.rejects(connect(root, conversation, 'codex', env)(token), /비밀/)
  const provider = 'codex'
  const valid = { id: randomUUID(), request: 'hello', answer: 'response', provider }
  for (const values of [
    { history: undefined },
    { history: { ...valid, request: '/approve' }, user: '/approve' },
    { history: valid, error: true },
    { history: valid, answer: 'local data' },
    { history: valid, provider: 'GUSTA' },
  ]) await conversation.append({ user: valid.request, answer: valid.answer, provider, ...values })
  assert.deepEqual((await conversation.snapshot()).messages, [])
  await assert.rejects(readdir(directory), { code: 'ENOENT' })
  await assert.rejects(calls(), { code: 'ENOENT' })
  await connect(root, conversation, 'codex', env)('a value later protected')
  const newEnv = { ...env, GOOGLE_API_KEY: 'a value later protected' }
  await assert.rejects(connect(root, conversation, 'codex', newEnv)('follow up'), /비밀/)
  assert.equal((await calls()).length, 1)
})

test('concurrent writes preserve both turns, context is bounded and corrupt history stays untouched', async t => {
  const { root, file } = await project(t)
  const first = await openConversation(root)
  const { env } = await fakeCoordinator(root, 'codex')
  await connect(root, first, 'codex', env)('start')
  const second = await openConversation(root, first.id)
  await Promise.all([first, second].map((chat, index) => connect(root, chat, 'codex', env)('parallel ' + index)))
  const snapshot = await first.snapshot()
  assert.deepEqual(snapshot.messages.filter(m => m.who === 'user').map(m => m.text).sort(), ['parallel 0', 'parallel 1', 'start'])
  for (let index = 0; index < 10; index++) {
    const history = { id: randomUUID(), provider: 'codex', request: 'turn ' + index, answer: 'yes' }
    await first.append({ history, user: history.request, answer: history.answer, provider: history.provider })
  }
  assert.equal((await first.context(root)).history.length, 6)
  const large = { id: randomUUID(), provider: 'codex', request: '가'.repeat(11000), answer: '나'.repeat(11000) }
  await first.append({ history: large, user: large.request, answer: large.answer, provider: large.provider })
  const context = await first.context(root)
  assert.ok(Buffer.byteLength(JSON.stringify(context.history)) < 48000)
  assert.equal(context.history.length, 1)

  // A damaged file hides its own conversation only and is never written to.
  const other = await openConversation(root, 'new')
  await say(other, 'unharmed')
  const store = await file(first.id)
  await writeFile(store, '{incomplete\n')
  await connect(root, first, 'codex', env)('still works')
  const transient = await first.snapshot()
  assert.equal(transient.historyUnavailable, true)
  assert.equal(transient.messages.at(-2).text, 'still works')
  assert.equal(await readFile(store, 'utf8'), '{incomplete\n')
  const reopened = await openConversation(root)
  assert.equal(reopened.id, other.id)
  assert.equal((await reopened.snapshot()).historyUnavailable, undefined)
  assert.deepEqual((await reopened.list()).conversations.map(item => item.title), ['unharmed'])
  assert.notEqual((await openConversation(root, first.id)).id, first.id)
  // Once the file can be written again, a turn that waited in memory is saved with the next one. One that
  // continued the lost turns is not: it looks like an answer to a cleared conversation.
  await say(first, 'waited')
  await writeFile(store, '')
  await say(first, 'saved again')
  assert.deepEqual((await first.read(first.id)).turns.map(turn => turn.request), ['waited', 'saved again'])
})

// A handle that only lists, while others write: the server keeps one like it per folder.
async function lister(t) {
  const setup = await project(t)
  const writer = await openConversation(setup.root)
  await say(writer, 'first')
  const chat = await openConversation(setup.root, writer.id)
  await chat.list()
  // The list is the first to see this turn: neither `snapshot()` nor `read()` came between.
  await say(writer, 'second')
  const seen = await chat.list()
  assert.deepEqual(seen.conversations.map(({ title, count }) => [title, count]), [['first', 2]])
  const other = async title => say(await openConversation(setup.root, 'new'), title)
  return { ...setup, writer, chat, seen, other, store: await setup.file(chat.id) }
}
const titles = async chat => (await chat.list()).conversations.map(({ title, count }) => `${title} ${count}`)

test('a list stays as it was last read while the file of the held conversation is damaged', async t => {
  const { root, chat, seen, other, store } = await lister(t)
  const whole = await readFile(store)
  await writeFile(store, '{incomplete\n')
  await other('later')
  assert.deepEqual(await chat.list(), seen)
  // What the list saw last is still there to read.
  assert.deepEqual((await chat.read(chat.id)).turns.map(turn => turn.request), ['first', 'second'])
  assert.deepEqual((await chat.context(root)).history.map(turn => turn.request), ['first', 'second'])
  const { messages, historyUnavailable } = await chat.snapshot()
  assert.deepEqual([messages.length, historyUnavailable], [4, true])
  // A turn that cannot be saved counts in the list.
  await say(chat, 'waits')
  assert.deepEqual(await titles(chat), ['first 3'])
  await writeFile(store, whole)
  await say(chat, 'saved')
  assert.deepEqual(await titles(chat), ['first 4', 'later 1'])
})

test('a list stays as it was last read while the held file or the store cannot be used, with its size and time unchanged', async t => {
  const { chat, seen, other, store, folder } = await lister(t)
  await other('later')
  // Root reads a file without any rights.
  for (const mode of process.getuid?.() ? [0o644, 0o000] : [0o644]) {
    await chmod(store, mode)
    assert.deepEqual(await chat.list(), seen, mode.toString(8))
    await chmod(store, 0o600)
  }
  await chmod(await folder(), 0o755)
  assert.deepEqual(await chat.list(), seen)
  await chmod(await folder(), 0o700)
  assert.deepEqual(await titles(chat), ['later 1', 'first 2'])
})

test('a list reads no turns of the held conversation while the size and time of its file match', async t => {
  const { chat, other, store } = await lister(t)
  await utimes(store, 1000, 1000)
  // Saves the index with that time.
  await other('later')
  await chat.list()
  // Only a read of the file could tell that it is damaged.
  await writeFile(store, 'x'.repeat((await stat(store)).size - 1) + '\n')
  await utimes(store, 1000, 1000)
  await other('last')
  assert.deepEqual(await titles(chat), ['last 1', 'later 1', 'first 2'])
  // Reading the conversation itself still does.
  assert.equal((await chat.snapshot()).historyUnavailable, true)
})

test('a held conversation whose file is gone leaves the list, and its lost turns do not come back', async t => {
  const { chat, other, store } = await lister(t)
  await other('later')
  await rm(store)
  assert.deepEqual(await titles(chat), ['later 1'])
  await writeFile(store, '{incomplete\n', { mode: 0o600 })
  assert.deepEqual(await titles(chat), ['later 1'])
})

test('a state path routed into the checkout cannot create files there', async t => {
  const { root, directory } = await project(t)
  await symlink(root, process.env.XDG_STATE_HOME, 'junction')
  const chat = await openConversation(root)
  const { env } = await fakeCoordinator(root, 'codex')
  await connect(root, chat, 'codex', env)('memory only')
  const snapshot = await chat.snapshot()
  assert.equal(snapshot.historyUnavailable, true)
  assert.equal(snapshot.messages[0].text, 'memory only')
  await assert.rejects(stat(directory), { code: 'ENOENT' })
})

test('a waited run lives in its own private file beside the store', async t => {
  const { root, folder, everything, directory } = await project(t)
  const conversation = await openConversation(root)
  await say(conversation, 'seed')
  const before = await everything()
  assert.equal(await conversation.runs(conversation.id), null)
  const run = { tag: 'run01', works: ['fast'] }
  await conversation.runs(conversation.id, { ...run, status: { deadline: 'now' }, summary: 'not kept' })
  assert.deepEqual(await conversation.runs(conversation.id), run)
  assert.deepEqual(await (await openConversation(root)).runs(conversation.id), run)

  const runsFile = await folder() + '.runs.json'
  assert.deepEqual((await readdir(directory)).sort(), [path.basename(await folder()), path.basename(runsFile)].sort())
  assert.deepEqual(JSON.parse(await readFile(runsFile, 'utf8')), { version: 1, runs: [{ chat: conversation.id, ...run }] })
  if (process.getuid) assert.equal((await stat(runsFile)).mode & 0o777, 0o600)
  assert.equal(await everything(), before)
  await say(conversation, 'after the run was kept')

  // Every run is remembered, however many conversations wait.
  const many = Array.from({ length: 45 }, () => randomUUID())
  for (const id of many) await conversation.runs(id, run)
  assert.deepEqual(await (await openConversation(root)).runs(conversation.id), run)
  for (const id of many) await conversation.runs(id, null)

  // A chat whose first answer never arrived is not in the store but keeps its id while its run is kept.
  const unsaved = await openConversation(root, 'new')
  await unsaved.runs(unsaved.id, run)
  assert.equal((await openConversation(root, unsaved.id)).id, unsaved.id)
  await unsaved.runs(unsaved.id, null)
  assert.notEqual((await openConversation(root, unsaved.id)).id, unsaved.id)
  assert.deepEqual(await conversation.runs(conversation.id), run)

  // A damaged run file forgets locks and is replaced; the history is untouched.
  await writeFile(runsFile, '{incomplete')
  const reopened = await openConversation(root, conversation.id)
  assert.equal(await reopened.runs(conversation.id), null)
  await reopened.runs(conversation.id, run)
  assert.deepEqual(await (await openConversation(root)).runs(conversation.id), run)
  assert.equal((await reopened.snapshot()).messages.length, 4)
})

test('a line the server told stands between the turns, waits for one session and leaves with /clear', async t => {
  const { root, file } = await project(t)
  const conversation = await openConversation(root)
  await conversation.tell('before any turn')
  assert.deepEqual(await conversation.read(conversation.id), { turns: [], next: null, told: ['before any turn'] })
  await say(conversation, 'one')
  const turns = await readFile(await file(conversation.id), 'utf8')
  // Another process tells it, and a restart tells it again.
  const server = await openConversation(root, conversation.id)
  await server.tell('Publish request 1: failed\nwhy')
  await server.tell('Publish request 1: failed\nwhy')
  // The file of the turns stays as every earlier version reads it.
  assert.equal(await readFile(await file(conversation.id), 'utf8'), turns)
  assert.deepEqual((await conversation.list()).conversations.map(({ count }) => count), [1])
  const { told, history, last } = await conversation.context(root)
  assert.deepEqual([told.map(({ text }) => text), history.length], [['before any turn', 'Publish request 1: failed\nwhy'], 1])
  await conversation.hear([told[0].id])
  assert.deepEqual((await server.context(root)).told, [told[1]])
  await conversation.hear([told[1].id])
  assert.equal((await server.context(root)).told, undefined)

  assert.deepEqual((await conversation.read(conversation.id)).told, ['Publish request 1: failed\nwhy'])
  await say(conversation, 'two', 'yes', last)
  const page = await (await openConversation(root, conversation.id)).read(conversation.id)
  assert.deepEqual([page.turns.map(({ request, told }) => [request, told]), page.told],
    [[['one', ['before any turn']], ['two', ['Publish request 1: failed\nwhy']]], undefined])
  // A page of earlier turns has no lines after its last one.
  const [, second] = page.turns
  assert.deepEqual(Object.keys(await conversation.read(conversation.id, { before: second.id })), ['turns', 'next'])
  await conversation.clear()
  assert.deepEqual([await conversation.read(conversation.id), (await conversation.context(root)).told], [null, undefined])
})

test('a line told while a turn worked is read in the part of the turn it was told in', async t => {
  const { root, file } = await project(t)
  const conversation = await openConversation(root), at = second => `2026-12-01T00:00:0${second}.000Z`
  const turn = async (request, began, more) => conversation.append({ user: request, answer: 'yes', provider: 'codex', at: at(began),
    history: { id: randomUUID(), provider: 'codex', request, answer: 'yes', previous: (await conversation.context(root)).last, ...more } })
  const turns = async () => (await conversation.read(conversation.id)).turns.map(({ parts, told }) => ({ parts, told }))
  await conversation.tell('before', { at: at(1) })
  await conversation.tell('during', { at: at(3) })
  assert.deepEqual((await conversation.read(conversation.id)).told, ['before', 'during'], 'its turn is not saved yet')
  await turn('one', 2)
  // One turn that read a second message, one that was stopped and one that was cut before it wrote anything.
  const parts = [{ messages: ['two'], text: 'half' }, { messages: ['more'], text: 'rest' }]
  await conversation.tell('to the first', { at: at(5) })
  await conversation.tell('to the second', { at: at(7) })
  await turn('two\n\nmore', 4, { parts, starts: [at(6)] })
  await conversation.tell('stopped', { at: at(9) })
  await conversation.appendEnded({ request: 'three', at: at(8), ended: 'stopped', written: 'so far' })
  const read = await turns()
  assert.deepEqual(read, [
    { told: ['before'], parts: [{ messages: ['one'], text: 'yes', told: ['during'] }] },
    { told: undefined, parts: [{ ...parts[0], told: ['to the first'] }, { ...parts[1], told: ['to the second'] }] },
    { told: undefined, parts: [{ messages: ['three'], text: 'so far', told: ['stopped'] }] }])
  assert.doesNotMatch(JSON.stringify(await conversation.read(conversation.id)), /starts/)

  // A turn of an earlier version names no start, nor does its line: the line stands between the turns.
  const { told } = await conversation.context(root)
  assert.equal(told.length, 5)
  const name = (await file(conversation.id)).replace('.jsonl', '.told.json'), kept = JSON.parse(await readFile(name, 'utf8'))
  await writeFile(name, JSON.stringify({ ...kept, told: kept.told.map(({ at, ...line }) => line) }))
  assert.deepEqual((await turns()).map(({ told }) => told), [['before', 'during'], ['to the first', 'to the second'], ['stopped']])
})

test('a line told at the time a turn or a later part began stands before it', async t => {
  const { root } = await project(t)
  const conversation = await openConversation(root), at = second => `2026-12-01T00:00:0${second}.000Z`
  const turn = async (request, began, more) => conversation.append({ user: request, answer: 'yes', provider: 'codex', at: at(began),
    history: { id: randomUUID(), provider: 'codex', request, answer: 'yes', previous: (await conversation.context(root)).last, ...more } })
  await turn('one', 1)
  const parts = [{ messages: ['two'], text: 'half' }, { messages: ['more'], text: 'rest' }]
  await conversation.tell('as two began', { at: at(2) })
  await conversation.tell('as more began', { at: at(3) })
  await turn('two\n\nmore', 2, { parts, starts: [at(3)] })
  await conversation.tell('as three began', { at: at(4) })
  await conversation.appendEnded({ request: 'three', at: at(4), ended: 'stopped', written: 'so far' })
  assert.deepEqual((await conversation.read(conversation.id)).turns.map(({ parts, told }) => ({ parts, told })), [
    { told: undefined, parts: undefined },
    { told: ['as two began'], parts: [{ ...parts[0], told: ['as more began'] }, parts[1]] },
    { told: ['as three began'], parts: undefined }])
  await conversation.hear((await conversation.context(root)).told.map(({ id }) => id))
  assert.deepEqual((await conversation.context(root)).history.map(({ server, request }) => server ?? request),
    ['one', 'as two began', 'two\n\nmore', 'as more began', 'as three began'])
})

test('the saved history has the lines a session got, each where it was told, within the limits', async t => {
  const { root } = await project(t)
  const conversation = await openConversation(root)
  const context = () => conversation.context(root)
  const hear = async () => conversation.hear((await context()).told.map(({ id }) => id))
  const names = ({ history }) => history.map(({ server, request }) => server ?? request)
  await conversation.tell('first line')
  assert.deepEqual((await context()).history, [], 'the next message brings it')
  await hear()
  assert.deepEqual((await context()).history, [{ server: 'first line' }])
  await say(conversation, 'one')
  await conversation.tell('second line')
  await hear()
  // Neither an ended turn nor one that is not saved loses the line.
  await conversation.appendEnded({ request: 'failed', ended: 'failed' })
  await conversation.tell('third line')
  await hear()
  assert.deepEqual(names(await context()), ['first line', 'one', 'second line', 'third line'])
  for (const request of ['two', '3', '4', '5', '6']) await say(conversation, request, 'yes', (await context()).last)
  assert.deepEqual(names(await context()), ['first line', 'one', 'second line', 'third line', 'two', '3', '4', '5', '6'])
  await say(conversation, '7', '답'.repeat(20000), (await context()).last)
  await conversation.tell('last line')
  await hear()
  // The long newest turn is shortened for the limit and keeps the line after it.
  const { history } = await context()
  assert.deepEqual(names({ history }).slice(-2), ['7', 'last line'])
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 48000)
  assert.ok(!names({ history }).includes('one'), 'six turns at most')
})
