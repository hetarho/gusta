import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { openConversation } from '../src/conversations.mjs'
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
  const file = async () => path.join(directory, (await readdir(directory))[0])
  return { ...setup, directory, file }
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
  const { root, file } = await project(t)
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
  const saved = await readFile(await file(), 'utf8')
  assert.doesNotMatch(saved, /T001|temporary-question|private event|example-thread|example-conversation/)
})

test('a version 1 store reads agy chats saved as google and drops OpenRouter turns', async t => {
  const { root, file } = await project(t)
  const { env } = await fakeCoordinator(root, 'codex')
  await connect(root, await openConversation(root), 'codex', env)('seed')
  const turn = (provider, request) => ({ id: randomUUID(), provider, request, answer: 'answer' })
  const chat = (title, turns) => ({ id: randomUUID(), title, at: new Date().toISOString(), turns })
  await writeFile(await file(), JSON.stringify({ version: 1, chats: [
    chat('mixed', [turn('google', 'from agy'), turn('openrouter', 'from router')]), chat('router', [turn('openrouter', 'router only')]),
  ] }), { mode: 0o600 })
  const upgraded = (await (await openConversation(root)).snapshot()).conversations
  assert.deepEqual(upgraded.map(item => [item.title, item.provider, item.count]), [['mixed', 'agy', 1]])
})

test('history remains private, isolated by folder and chat, and clear removes only the active conversation', async t => {
  const { root, temporary, file, directory } = await project(t)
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
    assert.equal((await stat(await file())).mode & 0o777, 0o600)
  }
  await (await openConversation(root, first.id)).clear()
  assert.deepEqual((await first.snapshot()).messages, [])
  assert.equal((await openConversation(root)).id, second.id)
  await send('after clearing')
  const last = (await calls()).at(-1)
  assert.ok(!last.args.includes('resume'))
  assert.doesNotMatch(last.prompt, /first chat|second chat/)
  await send('/clear')
  assert.doesNotMatch(await readFile(await file(), 'utf8'), /first chat|after clearing/)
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
  const store = await file()
  await writeFile(store, '{incomplete')
  const transient = await openConversation(root)
  assert.equal((await transient.snapshot()).historyUnavailable, true)
  await connect(root, transient, 'codex', env)('still works')
  assert.equal((await transient.snapshot()).messages.length, 2)
  assert.equal(await readFile(store, 'utf8'), '{incomplete')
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

test('a waited run lives in its own private file and leaves the store readable by older clients', async t => {
  const { root, file, directory } = await project(t)
  const { env } = await fakeCoordinator(root, 'codex')
  const conversation = await openConversation(root)
  await connect(root, conversation, 'codex', env)('seed')
  const store = await file()
  const before = await readFile(store, 'utf8')
  assert.equal(await conversation.runs(conversation.id), null)
  const run = { tag: 'run01', works: ['fast'] }
  await conversation.runs(conversation.id, { ...run, status: { deadline: 'now' }, summary: 'not kept' })
  assert.deepEqual(await conversation.runs(conversation.id), run)
  assert.deepEqual(await (await openConversation(root)).runs(conversation.id), run)

  const runsFile = store.replace(/\.json$/, '.runs.json')
  assert.deepEqual((await readdir(directory)).sort(), [path.basename(store), path.basename(runsFile)].sort())
  assert.deepEqual(JSON.parse(await readFile(runsFile, 'utf8')), { version: 1, runs: [{ chat: conversation.id, ...run }] })
  if (process.getuid) assert.equal((await stat(runsFile)).mode & 0o777, 0o600)
  // The previous validator accepts exactly version 2 and these fields: a run adds none of them.
  assert.equal(await readFile(store, 'utf8'), before)
  await connect(root, conversation, 'codex', env)('after the run was kept')
  const saved = JSON.parse(await readFile(store, 'utf8'))
  assert.deepEqual([saved.version, Object.keys(saved), saved.chats.map(chat => Object.keys(chat))], [2, ['version', 'chats'], [['id', 'title', 'at', 'turns']]])
  assert.deepEqual(saved.chats[0].turns.map(turn => Object.keys(turn)), Array(2).fill(['id', 'provider', 'request', 'answer']))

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
