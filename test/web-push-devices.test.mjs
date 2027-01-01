import assert from 'node:assert/strict'
import nodeCrypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { callLocal } from '../src/web-cli.mjs'
import { CONTRACT, SERVICES, webStateDir } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import * as pushModule from '../src/web-push-devices.mjs'
import { createWebServer } from '../src/web-server.mjs'

const SECRET = 'hidden-value'

// A browser's side of a subscription: what it hands out, and how it opens a message (RFC 8291).
function browser(name) {
  const pair = nodeCrypto.createECDH('prime256v1')
  const receiver = pair.generateKeys(), auth = nodeCrypto.randomBytes(16)
  const derive = (secret, salt, info, length) => Buffer.from(nodeCrypto.hkdfSync('sha256', secret, salt, info, length))
  return {
    subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: receiver.toString('base64url'), auth: auth.toString('base64url') } },
    read(body) {
      const salt = body.subarray(0, 16), sender = body.subarray(21, 86), sealed = body.subarray(86)
      const secret = derive(pair.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]), 32)
      const open = nodeCrypto.createDecipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12))
      open.setAuthTag(sealed.subarray(-16))
      const text = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()])
      return JSON.parse(text.subarray(0, -1).toString())
    },
  }
}

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-push-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const fileIn = dir => path.join(webStateDir({ XDG_STATE_HOME: dir }), 'push.json')
const stored = dir => JSON.parse(readFileSync(fileIn(dir), 'utf8'))
const settle = () => new Promise(resolve => setImmediate(resolve))

// The real notice and push services over one real journal, without a server.
function open(t, { dir = folder(t), paired = ['one', 'two'], answer = () => ({ status: 201 }) } = {}) {
  const calls = []
  const project = { id: '0123456789ab', name: 'Sample', root: path.join(dir, 'none') }
  const context = {
    env: { XDG_STATE_HOME: dir }, clock: Date.now, journal: createJournal({ dir: path.join(dir, 'events') }), pairedDevices: () => paired,
    services: { projects: { find: async id => id === project.id ? project : undefined } },
    deps: { pushRequest: async (url, options) => { calls.push({ url, ...options }); return answer(url, options) } },
  }
  const notices = noticesModule.create(context), push = pushModule.create(context)
  let closed
  const close = () => closed ??= push.dispose().then(() => notices.dispose())
  t.after(close)
  const frame = data => context.journal.append(`room:${project.id}`, 'frame', data)
  // Resolves to the names of the endpoints called since the last time.
  const sent = async () => {
    await notices.list()
    await settle()
    return calls.splice(0).map(({ url }) => url.split('/').at(-1))
  }
  return { dir, context, project, notices, push, calls, frame, sent, close, paired, room: `room:${project.id}` }
}

test('a paired device turns its own notifications on and off through the three routes', { timeout: 10000 }, async t => {
  const dir = folder(t), env = { XDG_STATE_HOME: dir }
  const server = await createWebServer({
    env, root: dir, settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' },
    deps: { loadModule: async specifier => specifier === SERVICES.push ? pushModule : null, clientDist: path.join(dir, 'dist'), log: () => {} },
  })
  t.after(() => server.close())
  const call = (route, cookie, body) => new Promise((resolve, reject) => {
    http.request({ ...server.control, ...route, agent: false, headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) } }, async response => {
      let text = ''
      for await (const chunk of response) text += chunk
      resolve({ status: response.statusCode, headers: response.headers, body: text && JSON.parse(text) })
    }).on('error', reject).end(body && JSON.stringify(body))
  })
  const pair = async () => (await call(CONTRACT.routes.pair, null, await callLocal('/local/pair-code', {}, { env }))).headers['set-cookie'][0].split(';')[0]
  const { push, subscribePush, unsubscribePush } = CONTRACT.routes
  const one = await pair(), two = await pair()
  const { publicKey } = stored(dir).keys
  const on = async cookie => { const { body } = await call(push, cookie); assert.equal(body.publicKey, publicKey); assert.deepEqual(Object.keys(body), ['publicKey', 'on']); return body.on }
  assert.deepEqual([await on(one), await on(two)], [false, false])

  const { subscription } = browser('one')
  assert.equal((await call(subscribePush, one, { subscription, language: 'en', device: 'other' })).status, 204)
  assert.deepEqual([await on(one), await on(two)], [true, false])
  assert.equal((await call(subscribePush, one, { subscription, language: 'ko' })).status, 204)
  assert.deepEqual(stored(dir).subscriptions.map(({ language }) => language), ['ko'], 'a second one replaces the first')
  assert.equal((await call(unsubscribePush, two)).status, 204)
  assert.deepEqual([await on(one), await on(two)], [true, false], 'another device changes nothing')

  const elsewhere = { ...subscription, endpoint: 'https://example.com/x' }
  for (const body of [undefined, {}, { subscription: elsewhere, language: 'en' }, { subscription }, { subscription, language: 'constructor' }]) {
    assert.equal((await call(subscribePush, two, body)).status, 400)
  }
  for (const route of [push, subscribePush, unsubscribePush]) assert.equal((await call(route)).status, 401)
  assert.equal((await call(unsubscribePush, one)).status, 204)
  assert.deepEqual([await on(one), stored(dir).subscriptions], [false, []])
})

test('each event the owner must know of is sent once, in the language of the device', async t => {
  const { context, push, calls, frame, notices, project, room } = open(t)
  const devices = { one: browser('one'), two: browser('two') }
  push.subscribe('one', { subscription: devices.one.subscription, language: 'en' })
  push.subscribe('two', { subscription: devices.two.subscription, language: 'ko' })
  const cases = [
    ['Asks you a question', '질문이 있습니다', () => frame({ type: 'questions', questions: { count: 1, work: SECRET } })],
    ['Asks you a question', '질문이 있습니다', () => { frame({ type: 'start' }); frame({ type: 'answer', approval: { summary: SECRET }, text: SECRET }) }],
    ['Asks you a question', '질문이 있습니다', () => { frame({ type: 'start' }); frame({ type: 'answer', choices: [SECRET, 'B'], text: SECRET }) }],
    ['Asks for administrator rights', '관리자 권한을 요청했습니다', () => context.journal.append(room, 'rights', { id: 'r', kind: 'other', reason: SECRET, state: 'waiting' })],
    ['A letter of another project waits', '다른 프로젝트의 편지가 기다립니다', () => {
      context.services.letters = { get: () => ({ from: { name: SECRET }, to: { project: project.id, conversation: null }, what: SECRET, state: 'waiting' }) }
      context.journal.append(room, 'letter', { project: project.id, id: 'l' })
    }],
    ['A run ended', '실행이 끝났습니다', () => frame({ type: 'run', state: 'ended', summary: { choice: 'c', saved: [{ title: SECRET }] } })],
    ['A turn failed', '턴이 실패했습니다', () => { frame({ type: 'start' }); frame({ type: 'answer', error: true, text: SECRET }) }],
  ]
  for (const [en, ko, happen] of cases) {
    happen()
    await notices.list()
    await settle()
    const got = calls.splice(0)
    assert.equal(got.length, 2, en)
    for (const [index, name, body] of [[0, 'one', en], [1, 'two', ko]]) {
      assert.equal(got[index].url, devices[name].subscription.endpoint)
      assert.equal(got[index].headers.topic, project.id)
      // Nothing else: not the question, the reason or the answer.
      assert.deepEqual(devices[name].read(got[index].body), { title: 'Sample', body, room: project.id })
    }
  }
  const { keys } = stored(context.env.XDG_STATE_HOME)
  const journal = JSON.stringify(context.journal.since(0))
  for (const secret of [keys.privateKey, 'fcm.googleapis.com', devices.one.subscription.keys.auth]) assert.ok(!journal.includes(secret))
})

test('the request of an omakase project is sent in its recorded language, once for each cycle, and nothing else is', async t => {
  const conversation = '11111111-1111-4111-8111-111111111111', { push, calls, notices, project, frame, dir } = open(t)
  const devices = { one: browser('one'), two: browser('two') }
  push.subscribe('one', { subscription: devices.one.subscription, language: 'en' })
  push.subscribe('two', { subscription: devices.two.subscription, language: 'ko' })
  const bodies = async () => {
    await notices.list()
    await settle()
    return calls.splice(0).map(({ body }, index) => devices[['one', 'two'][index]].read(body))
  }
  const ask = (run, fields) => notices.yammy(project.id, { run, conversation, text: `${SECRET} https://tea.preview.example`, asks: true, ...fields })
  const payload = body => ({ title: project.name, body, room: project.id, conversation })
  for (const [run, language, words] of [['o/1', 'ko', ['질문이 있습니다', '질문이 있습니다']], ['o/2', 'en', ['Asks you a question', 'Asks you a question']],
    ['o/3', undefined, ['Asks you a question', '질문이 있습니다']], ['o/4', 'fr', ['Asks you a question', '질문이 있습니다']]]) {
    await ask(run, { language })
    assert.deepEqual(await bodies(), words.map(payload), run)
    await ask(run, { language: 'en' })
    assert.deepEqual(await bodies(), [], 'a cycle is told once')
  }
  // A proposal has a word of its own, and a project without a name the words in its place.
  await ask('o/proposal', { language: 'ko', alert: 'proposal', name: '이름을 정하는 중' })
  assert.deepEqual(await bodies(), Array(2).fill({ ...payload('만들 것을 제안했습니다'), title: '이름을 정하는 중' }))
  // Any other notice is in the language of the device, and so is what follows.
  await ask('o/5', { asks: false, language: 'ko' })
  assert.deepEqual((await bodies()).map(({ body }) => body), ['A run ended', '실행이 끝났습니다'])
  frame({ type: 'questions', questions: { count: 1, work: SECRET } })
  assert.deepEqual((await bodies()).map(({ body }) => body), ['Asks you a question', '질문이 있습니다'])
  assert.deepEqual(stored(dir).subscriptions.map(({ device, language }) => [device, language]), [['one', 'en'], ['two', 'ko']])
})

test('a notification carries the conversation id and never its title, and replaces only one of the same conversation', async t => {
  const first = '11111111-1111-4111-8111-111111111111', second = '22222222-2222-4222-8222-222222222222'
  const { context, push, calls, notices, project, room } = open(t)
  context.services.conversations = { list: async () => ({ conversations: [{ id: first, title: SECRET }, { id: second, title: SECRET }] }), folder: () => first }
  const device = browser('one')
  push.subscribe('one', { subscription: device.subscription, language: 'en' })
  const fail = conversation => {
    context.journal.append(room, 'frame', { type: 'start' }, conversation)
    context.journal.append(room, 'frame', { type: 'answer', error: true, text: 'x' }, conversation)
  }
  for (const conversation of [first, second, first]) fail(conversation)
  assert.deepEqual((await notices.list()).map(({ data }) => data.conversation.title), [SECRET, SECRET, SECRET])
  await settle()
  assert.deepEqual(calls.map(({ headers }) => headers.topic), [first, second, first].map(id => id.replaceAll('-', '')))
  assert.deepEqual(calls.map(({ body }) => device.read(body)), [first, second, first].map(conversation => (
    { title: project.name, body: 'A turn failed', room: project.id, conversation })))
})

test('a reconnect request is sent once to every device in its language, with nothing of the request', async t => {
  const { context, push, calls } = open(t)
  const devices = { one: browser('one'), two: browser('two') }
  push.subscribe('one', { subscription: devices.one.subscription, language: 'en' })
  push.subscribe('two', { subscription: devices.two.subscription, language: 'ko' })
  const before = context.journal.since(0).length
  push.reconnectAsked()
  await settle()
  assert.deepEqual(calls.map(({ url }) => url), [devices.one.subscription.endpoint, devices.two.subscription.endpoint])
  // One topic and one place: a later one replaces the earlier one. No project, number, label or scope.
  assert.deepEqual(calls.map(({ headers }) => headers.topic), ['external', 'external'])
  assert.deepEqual(devices.one.read(calls[0].body), { title: 'External access', body: 'An external device asks to reconnect', open: 'external' })
  assert.deepEqual(devices.two.read(calls[1].body), { title: '외부 접속', body: '외부 기기가 다시 연결을 요청합니다', open: 'external' })
  assert.equal(context.journal.since(0).length, before, 'no event enters the journal')
})

test('nothing else is sent', async t => {
  const { context, push, frame, sent, notices, project, room } = open(t)
  push.subscribe('one', { subscription: browser('one').subscription, language: 'en' })
  const { journal } = context
  frame({ type: 'start' }); frame({ type: 'answer', text: 'Which one do you want?' })
  frame({ type: 'start' }); frame({ type: 'answer', error: true, stopped: true, text: 'Request stopped.' })
  journal.append('lobby', 'frame', { type: 'start' }); journal.append('lobby', 'frame', { type: 'answer', choices: ['A', 'B'], text: 'Pick' })
  for (const state of ['allowed', 'done']) journal.append(room, 'rights', { id: 'r', kind: 'other', reason: 'why', state })
  journal.append('system', 'accounts', { switch: { tool: 'claude', from: 'one', to: 'two', project } })
  journal.append('system', 'accounts', { signIn: { tool: 'claude', account: 'two', project } })
  journal.append('system', 'previews', { failed: { project, name: 'p', reason: 'port' } })
  assert.deepEqual(await sent(), [])
  assert.equal((await notices.list()).length, 3, 'the account and preview notices are posted all the same')
})

test('a revoked device gets nothing from the next event on and leaves the file', async t => {
  const { dir, push, frame, sent, paired } = open(t)
  for (const name of ['one', 'two']) push.subscribe(name, { subscription: browser(name).subscription, language: 'en' })
  paired.splice(0, 1)
  frame({ type: 'start' }); frame({ type: 'answer', error: true, text: 'x' })
  assert.deepEqual(await sent(), ['two'])
  assert.deepEqual(stored(dir).subscriptions.map(({ device }) => device), ['two'])
})

test('a gone subscription is deleted, and a failed send changes nothing else', async t => {
  const answer = async url => {
    if (url.endsWith('three')) throw new Error('unreachable')
    return { status: url.endsWith('one') ? 410 : 201 }
  }
  const { dir, push, frame, sent, notices } = open(t, { paired: ['one', 'two', 'three'], answer })
  for (const name of ['one', 'three', 'two']) push.subscribe(name, { subscription: browser(name).subscription, language: 'en' })
  const fail = () => { frame({ type: 'start' }); frame({ type: 'answer', error: true, text: 'x' }) }
  fail()
  assert.deepEqual(await sent(), ['one', 'three', 'two'])
  assert.deepEqual(stored(dir).subscriptions.map(({ device }) => device), ['three', 'two'])
  fail()
  assert.deepEqual(await sent(), ['three', 'two'])
  assert.equal((await notices.list()).length, 2)
})

test('a subscription that replaces a gone one during the send stays', async t => {
  let release
  const { push, frame, sent } = open(t, { answer: () => new Promise(resolve => { release = () => resolve({ status: 410 }) }) })
  push.subscribe('one', { subscription: browser('old').subscription, language: 'en' })
  frame({ type: 'start' }); frame({ type: 'answer', error: true, text: 'x' })
  assert.deepEqual(await sent(), ['old'])
  push.subscribe('one', { subscription: browser('new').subscription, language: 'en' })
  release()
  await settle()
  assert.equal(push.state('one').on, true)
})

test('a restart keeps the keys and subscriptions and sends nothing for replayed events', async t => {
  const first = open(t)
  first.push.subscribe('one', { subscription: browser('one').subscription, language: 'en' })
  first.frame({ type: 'questions', questions: { count: 1, work: 'w' } })
  assert.deepEqual(await first.sent(), ['one'])
  await first.close()
  const before = stored(first.dir)
  assert.equal(statSync(fileIn(first.dir)).mode & 0o777, 0o600)

  const second = open(t, { dir: first.dir })
  assert.deepEqual(await second.sent(), [])
  assert.deepEqual(stored(first.dir), before)
  assert.deepEqual(second.push.state('one'), { publicKey: before.keys.publicKey, on: true })
  second.frame({ type: 'start' }); second.frame({ type: 'answer', error: true, text: 'x' })
  assert.deepEqual(await second.sent(), ['one'])
})

test('a damaged file is replaced by a new one', async t => {
  const warn = t.mock.method(process, 'emitWarning', () => {})
  const first = open(t)
  first.push.subscribe('one', { subscription: browser('one').subscription, language: 'en' })
  await first.close()
  const { keys, subscriptions } = stored(first.dir)
  for (const text of ['{', 'null', JSON.stringify({ keys: { ...keys, publicKey: 'x' }, subscriptions }), JSON.stringify({ keys })]) {
    writeFileSync(fileIn(first.dir), text)
    const next = open(t, { dir: first.dir })
    assert.equal(next.push.state('one').on, false)
    assert.notEqual(next.push.state('one').publicKey, keys.publicKey)
    assert.deepEqual(stored(first.dir).subscriptions, [])
    await next.close()
  }
  assert.equal(warn.mock.callCount(), 4)
})

test('closing ends an open send', { timeout: 5000 }, async t => {
  const { push, frame, sent, close } = open(t, { answer: (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))) })
  push.subscribe('one', { subscription: browser('one').subscription, language: 'en' })
  frame({ type: 'start' }); frame({ type: 'answer', error: true, text: 'x' })
  assert.deepEqual(await sent(), ['one'])
  await close()
  assert.equal(push.state('one').on, true)
})
