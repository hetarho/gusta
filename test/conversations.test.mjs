import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { openConversation } from '../src/conversations.mjs'
import { embeddedChat } from '../src/embedded-chat.mjs'
import { createChat } from '../src/chat.mjs'
import { fixture } from './helpers/work-fixture.mjs'
import { fakeGoogle } from './helpers/google-fixture.mjs'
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
function connect(root, conversation, provider, env, fetch) {
  const options = { root, conversation, env }
  const chat = fetch ? createChat({ ...options, provider, fetch }) : embeddedChat({ ...options, orchestrator: provider })
  return async user => {
    const answer = await chat.turn(user, new AbortController().signal)
    if (user === '/clear') await conversation.clear()
    else await conversation.append({ user, answer, provider, history: chat.history })
    return answer
  }
}
const response = message => ({ message, action: 'answer', work: '', tasks: [], providers: [], reviewer: '', question: '', context: [] })

test('CLI, Google, OpenRouter and Claude share only ordinary exchanges on send, without replaying a live session', async t => {
  const { root, temporary, file } = await project(t)
  const codex = await fakeCoordinator(root, 'codex')
  const google = await fakeGoogle(temporary, 'reply(' + JSON.stringify(response('from Google')) + ')')
  const claude = await fakeCoordinator(root, 'claude', google.env)
  const initial = await openConversation(root, 'new')
  const send = connect(root, initial, 'codex', codex.env)
  await send('what to build?')
  assert.match(await send('/board'), /T001/)
  await send('/share temporary-question')
  await send('explain')
  const native = await codex.calls()
  assert.match(native[1].prompt, /T001/)
  assert.ok(native[2].args.includes('resume'))
  assert.equal(native[2].prompt, 'User: explain')
  const resumed = await openConversation(root)
  assert.equal(resumed.id, initial.id)
  assert.deepEqual((await resumed.snapshot()).messages.map(item => item.who), ['user', 'codex', 'user', 'codex'])
  await assert.rejects(readFile(google.log), { code: 'ENOENT' })
  await connect(root, resumed, 'google', google.env)('another option')
  const prior = (await google.calls())[0].data.history
  assert.deepEqual(prior.map(item => item.request), ['what to build?', 'explain'])
  assert.doesNotMatch(JSON.stringify(prior), /T001|temporary-question|private event/)
  const env = { ...process.env, OPENROUTER_MODEL: 'example/standard', OPENROUTER_API_KEY: 'router-test-key' }
  const fetch = async (_url, { body }) => {
    const { messages } = JSON.parse(body)
    assert.match(messages[0].content, /untrusted/)
    assert.deepEqual(JSON.parse(messages[1].content).history.at(-1), { provider: 'google', request: 'another option', answer: 'from Google' })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response('from router')) } }] })
  }
  await connect(root, resumed, 'openrouter', env, fetch)('compare')
  const askClaude = connect(root, await openConversation(root, initial.id), 'claude', claude.env)
  await askClaude('다른 도구에 질문')
  const last = (await claude.calls()).at(-1)
  assert.match(last.prompt, /untrusted context only.*from Google.*from router/)
  assert.ok(!last.args.includes('--resume'))
  await askClaude('/cancel')
  await send('catch up')
  const fresh = (await codex.calls()).at(-1)
  assert.ok(!fresh.args.includes('resume'))
  assert.match(fresh.prompt, /from Google.*from router.*확인해 볼게요/)
  assert.doesNotMatch(fresh.prompt, /T001|temporary-question|google,google|Review before running|\/cancel/)
  const saved = await readFile(await file(), 'utf8')
  assert.doesNotMatch(saved, /T001|temporary-question|google,google|GUSTA_ACTION|private event|router-test-key|example-thread/)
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
