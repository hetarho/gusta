// The start of the server reads the journal once for all of its services, and lets it go afterwards.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import nodeFs, { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SERVICES, webStateDir } from '../src/web-contract.mjs'
import { createConversations } from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as notices from '../src/web-notices.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { endCutTurns, showRoomsIdle } from '../src/web-turns.mjs'

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-server-journal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// `services`: a `create` for each name. `reads()`: how often a file of the journal was read so far.
function machine(t) {
  const dir = folder(t), env = { XDG_STATE_HOME: dir }, events = path.join(webStateDir(env), 'events')
  let reads = 0
  const fs = { ...nodeFs, readFileSync: (file, ...rest) => { if (path.dirname(String(file)) === events) reads++; return nodeFs.readFileSync(file, ...rest) } }
  const start = services => createWebServer({
    env, root: dir, settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' },
    deps: {
      fs, clientDist: path.join(dir, 'dist'), log: () => {},
      loadModule: async specifier => { const create = services[Object.keys(SERVICES).find(name => SERVICES[name] === specifier)]; return create ? { create } : null },
    },
  })
  return { events, start, reads: () => reads }
}

test('more services that read the journal at the start read no file again, and see what an earlier one appended', async t => {
  const { events, start, reads } = machine(t)
  createJournal({ dir: events }).append('lobby', 'frame', { type: 'start' })
  const counts = []
  for (const names of [['conversations'], ['conversations', 'notices', 'lobby', 'accounts', 'owner']]) {
    const before = reads(), seen = []
    const server = await start(Object.fromEntries(names.map(name => [name, async ({ journal }) => {
      seen.push(journal.since(0).map(({ id }) => id))
      journal.append('system', 'test', name)
      return {}
    }])))
    t.after(() => server.close())
    counts.push(reads() - before)
    const first = seen[0].at(-1)
    assert.deepEqual(seen.map(list => list.at(-1)), names.map((_, index) => first + index))
    // The start is over: the next call reads the file.
    const after = reads()
    server.context.journal.since(0)
    assert.equal(reads(), after + 1)
    await server.close()
  }
  assert.equal(counts[0], counts[1])
})

test('a start that fails lets the read journal go', async t => {
  const { events, start, reads } = machine(t)
  createJournal({ dir: events }).append('lobby', 'frame', { type: 'start' })
  let journal
  await assert.rejects(start({
    conversations: context => { ({ journal } = context); journal.since(0); return {} },
    notices: () => { throw new Error('no start') },
  }), /no start/)
  const before = reads()
  assert.equal(journal.since(0).length, 1)
  assert.equal(reads(), before + 1)
})

// What the real readers of the start make of one log, with and without a hold.
test('cut turns, notices and the state of the conversations are the same with a held journal', async t => {
  const talk = randomUUID(), other = randomUUID(), clock = () => Date.parse('2026-12-31T00:00:00.000Z')
  const result = async hold => {
    const dir = folder(t), env = { XDG_STATE_HOME: dir }, options = { dir: path.join(webStateDir(env), 'events'), clock }
    const old = createJournal(options)
    old.append('system', 'accounts', { signIn: { tool: 'claude', account: 'work', project: null } })
    old.append('lobby', 'rooms', { id: 'app', name: 'app', state: 'working', status: 'busy', kit: null })
    old.append('room:app', 'frame', { type: 'start', text: 'first', speaker: 'claude' }, other)
    old.append('room:app', 'frame', { type: 'answer', text: 'done', choices: ['a', 'b'] }, other)
    old.append('room:app', 'frame', { type: 'start', text: 'second', speaker: 'claude' }, talk)
    old.append('room:app', 'frame', { type: 'progress', text: 'half' }, talk)
    old.append('lobby', 'frame', { type: 'start', text: 'hello', speaker: 'claude' }, talk)
    const journal = createJournal(options), context = { env, root: dir, settings: {}, journal, clock, deps: {}, services: {} }
    if (hold) journal.hold()
    const conversations = context.services.conversations = createConversations({ dir: webStateDir(env), journal, clock, store: async () => null })
    const cut = []
    for (const belongs of [stream => stream.startsWith('room:'), stream => stream === 'lobby']) {
      const { streams, goesOn, shown, saved } = endCutTurns(journal, belongs, { env, conversationOf: () => null, foldersOf: async () => null })
      showRoomsIdle(journal, streams)
      cut.push([...streams], goesOn)
      await Promise.all([shown, saved])
      if (belongs('room:app')) {
        const service = notices.create(context)
        t.after(() => service.dispose?.())
      }
    }
    return { cut, asking: conversations.asking(), events: journal.since(0) }
  }
  const [plain, held] = [await result(false), await result(true)]
  assert.deepEqual(held, plain)
  assert.deepEqual(plain.cut.map(list => list.length), [1, 1, 1, 1])
  assert.deepEqual(plain.asking.map(({ id }) => id), [other])
  assert.equal(plain.events.filter(({ data }) => data?.cut).length, 2)
})
