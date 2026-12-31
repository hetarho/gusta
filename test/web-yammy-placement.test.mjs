import assert from 'node:assert/strict'
import test from 'node:test'
import { createConversations } from '../src/web-conversations.mjs'

const room = 'room:one', at = '2026-01-01T00:00:00Z'
const [a, blank, b, missing] = [1, 2, 3, 4].map(n => `00000000-0000-4000-8000-00000000000${n}`)

function setup(ids = [a, blank, b]) {
  const tabs = ids.map(id => ({ id, at }))
  let file = JSON.stringify({ places: { [room]: { tabs, last: blank, folder: blank } } }), pending, receive
  const changes = [], writes = []
  const fs = {
    readFileSync: name => name.endsWith('conversations.json') ? file : '{}',
    statSync: () => ({ mtimeMs: Date.parse(at) }),
    mkdirSync() {},
    writeFileSync(name, text) { pending = text },
    renameSync() { file = pending; writes.push(JSON.parse(file).places[room].tabs.map(tab => tab.id)) },
  }
  const journal = {
    since: () => [],
    subscribe(listener) { receive = listener; return () => {} },
    append(stream, kind, record) { changes.push([record.id, record.open, record.mark]) },
  }
  const store = async () => ({ list: async () => ({ conversations: [{ id: a, title: 'Saved', at }] }) })
  const open = () => createConversations({ dir: '/state', fs, journal, store, clock: () => Date.parse(at) })
  const service = open()
  const frame = data => receive({ stream: room, conversation: blank, kind: 'frame', id: 1, at, data })
  const order = async (reader = service) => (await reader.list(room, { open: true })).conversations.map(tab => tab.id)
  return { service, frame, changes, writes, order, open }
}

for (const ids of [[a, blank, b], [blank]]) test(`accepted proposal replaces one of ${ids.length} tabs in one write`, async () => {
  const { service, changes, writes, order, open } = setup(ids)
  let allocated
  const run = await service.startRun(room, { replaceEmpty: blank, async accept(id) {
    allocated = id
    assert.deepEqual(await order(), ids)
    assert.deepEqual(writes, [])
    return true
  } })
  assert.ok(!ids.includes(run.id))
  assert.deepEqual([run.id, run.mark, run.replaced], [allocated, 'yammy', blank])
  const expected = ids.map(id => id === blank ? run.id : id)
  assert.deepEqual(writes, [expected])
  assert.deepEqual(await order(), expected)
  await service.dispose()
  assert.deepEqual(changes, [[blank, false, null], [run.id, true, 'yammy']])
  const restored = open()
  assert.deepEqual(await order(restored), expected)
  assert.equal(restored.marked(room, run.id), true)
  assert.equal(restored.last(room), ids.includes(b) ? b : null)
  assert.equal(restored.folder(room), null)
  await restored.dispose()
})

test('refused or failed starts never publish a tab', async () => {
  const { service, writes, changes, order } = setup()
  assert.equal(await service.startRun(room, { replaceEmpty: blank, accept: async () => false }), null)
  await assert.rejects(service.startRun(room, { replaceEmpty: blank, accept: async () => { throw Error('failed') } }), /failed/)
  assert.deepEqual(await order(), [a, blank, b])
  await service.dispose()
  assert.deepEqual([writes, changes], [[], []])
})

test('a message arriving before acceptance keeps its tab and the proposal opens last', async () => {
  const { service, frame, order } = setup()
  const run = await service.startRun(room, { replaceEmpty: blank, async accept() {
    frame({ type: 'start', speaker: 'owner', text: 'Keep this' })
    return true
  } })
  assert.ok(!('replaced' in run))
  assert.deepEqual(await order(), [a, blank, b, run.id])
  assert.equal((await service.list(room, { open: true })).conversations[1].title, 'Keep this')
  await service.dispose()
})

test('only the named open, idle, unmarked empty tab without waiting messages can be replaced', async () => {
  const { service, frame, order } = setup()
  async function appended(replaceEmpty) {
    const before = await order()
    const run = await service.startRun(room, { replaceEmpty })
    assert.ok(!('replaced' in run))
    assert.deepEqual(await order(), [...before, run.id])
    return run.id
  }
  const marked = await appended()
  await appended(marked)
  await appended(missing)
  await appended(a)
  service.setState(room, blank, { state: 'working' })
  await appended(blank)
  service.setState(room, blank, { state: 'idle' })
  frame({ type: 'waiting', id: 'one', text: 'Queued' })
  await appended(blank)
  frame({ type: 'waiting', id: 'one' })
  service.coming(room, blank)
  await appended(blank)
  await service.setOpen(room, b, false)
  await appended(b)
  await service.dispose()
})
