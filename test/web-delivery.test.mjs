import assert from 'node:assert/strict'
import test from 'node:test'
import { createDelivery } from '../src/web-delivery.mjs'

const MINUTE = 60_000
const rest = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

// A room whose conversations take what is sent. `state` is the caller's, so it outlives a restart.
function setup(t, { items, open = ['c1'], state = { items }, events = [] }) {
  const listeners = new Set(), sent = []
  const journal = {
    since: (id, streams) => events.filter(event => streams.includes(event.stream)),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const emit = (kind, data, conversation) => {
    const event = { at: new Date().toISOString(), stream: 'room:a', kind, data, conversation }
    events.push(event)
    for (const fn of listeners) fn(event)
  }
  const services = {
    conversations: {
      async resolve(stream, id) { if (!open.includes(id)) throw Object.assign(new Error('gone'), { statusCode: 404 }); return id },
      last: () => open.at(-1) ?? null,
      folder: () => null,
    },
    rooms: { async send(project, text, conversation, options) {
      sent.push([conversation, text])
      assert.deepEqual([project, options], ['a', { fromServer: true }])
      emit('frame', { type: 'start', text: text.trim() }, conversation)
    } },
  }
  const delivery = createDelivery({
    journal, services, retryMs: [MINUTE, 10 * MINUTE],
    due: (project, conversation) => state.items.filter(item => item.project === project && item.conversation === conversation),
    heard: ({ id }) => { state.items = state.items.filter(item => item.id !== id) },
    move: (moving, conversation) => {
      const ids = moving.map(({ id }) => id)
      state.items = state.items.map(item => ids.includes(item.id) ? { ...item, conversation } : item)
    },
  })
  t.after(() => delivery.dispose())
  const idle = async (conversation = 'c1', turnState = 'idle') => { emit('conversations', { id: conversation, state: turnState }); await rest() }
  const end = async (answer = {}, conversation = 'c1') => { emit('frame', { type: 'answer', ...answer }, conversation); await idle(conversation) }
  return { delivery, state, events, sent, listeners, emit, idle, end, left: () => state.items.map(({ id }) => id) }
}

const item = (id, conversation = 'c1') => ({ id, project: 'a', conversation, text: ` message ${id}\n` })
const mockTime = t => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-01-01T00:00:00Z') })

test('messages go one at a time, as given, and each is heard once its turn ended well', async t => {
  const { delivery, sent, end, left } = setup(t, { items: [item('1'), item('2')] })
  await Promise.all([delivery.tell('a', 'c1'), delivery.tell('a', 'c1')])
  assert.deepEqual([sent, left()], [[['c1', ' message 1\n']], ['1', '2']])
  await end()
  assert.deepEqual([sent.length, left()], [2, ['2']])
  await end({ error: true, stopped: true })
  assert.deepEqual([sent.length, left()], [2, []])
})

test('a failed turn is tried again after each pause, and then only a good turn brings it back', async t => {
  mockTime(t)
  const { delivery, sent, end, left } = setup(t, { items: [item('1')] })
  await delivery.tell('a', 'c1')
  for (const [index, ms] of [MINUTE, 10 * MINUTE].entries()) {
    await end({ error: true })
    t.mock.timers.tick(ms - 1)
    await rest()
    assert.equal(sent.length, index + 1)
    t.mock.timers.tick(1)
    await rest()
    assert.equal(sent.length, index + 2)
  }
  await end({ error: true })
  t.mock.timers.tick(100 * MINUTE)
  await rest()
  assert.deepEqual([sent.length, left()], [3, ['1']])
  await end()
  assert.deepEqual([sent.length, left()], [4, ['1']])
})

test('a cut turn is sent again at once, also by a restarted server', async t => {
  const first = setup(t, { items: [item('1')] })
  await first.delivery.tell('a', 'c1')
  await first.idle()
  assert.equal(first.sent.length, 2)
  first.delivery.dispose()
  assert.equal(first.listeners.size, 0)
  const second = setup(t, { state: first.state, events: first.events })
  await second.delivery.tell('a', 'c1')
  assert.equal(second.sent.length, 1)
  await second.end()
  assert.deepEqual(second.left(), [])
})

test('messages of a conversation that is gone go on in the one used last', async t => {
  const { delivery, state, sent } = setup(t, { items: [item('1', 'gone'), item('2', 'gone')], open: ['c1', 'c2'] })
  await delivery.tell('a', 'gone')
  await rest()
  assert.deepEqual(sent, [['c2', ' message 1\n']])
  assert.deepEqual(state.items.map(({ conversation }) => conversation), ['c2', 'c2'])
})

test('a conversation that asks takes a message only behind option buttons', async t => {
  const { sent, emit, idle } = setup(t, { items: [item('1')] })
  await idle('c1', 'question')
  assert.equal(sent.length, 0)
  emit('frame', { type: 'answer', choices: ['x'] }, 'c1')
  await idle('c1', 'question')
  assert.equal(sent.length, 1)
})
