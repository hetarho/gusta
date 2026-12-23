import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/hyper-contract.mjs'
import * as notices from '../src/hyper-notices.mjs'
import { create, RIGHTS, routes } from '../src/hyper-rights.mjs'
import { REQUEST } from '../src/hyper-request-cli.mjs'
import * as roomsModule from '../src/hyper-rooms.mjs'

const STATE = path.resolve('/state')
const FILE = path.join(STATE, 'gusta/hyper/rights.json')
const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })

function memoryFs() {
  const files = new Map()
  return {
    files,
    failing: false,
    mkdirSync() {},
    readFileSync(file) { if (!files.has(file)) throw missing(); return files.get(file).text },
    writeFileSync(file, text, { mode }) { if (this.failing) throw Object.assign(new Error('full'), { code: 'ENOSPC' }); files.set(file, { text, mode }) },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from) },
    rmSync(file) { files.delete(file) },
  }
}

function memoryJournal() {
  const events = [], listeners = new Set()
  return {
    append(stream, kind, data = null) {
      const event = { id: events.length + 1, at: 'now', stream, kind, data }
      events.push(event)
      for (const fn of listeners) fn(event)
      return event.id
    },
    since: (id, streams) => events.filter(event => event.id > id && (!streams || streams.includes(event.stream))),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

// The real rooms and notices around the service. Anything that would run a command fails the test.
async function setup(t, fs = memoryFs()) {
  const projects = ['a', 'b'].map(id => ({ id, name: `app-${id}`, root: `/srv/${id}` }))
  const run = () => assert.fail('a command runner was called')
  let time = Date.parse('2026-01-01T00:00:00Z')
  const context = {
    env: { XDG_STATE_HOME: STATE }, root: '/srv', settings: {}, clock: () => time += 1000, journal: memoryJournal(),
    services: { projects: { list: async () => projects, find: async id => projects.find(project => project.id === id) } },
    deps: { fs, spawn: run, exec: run, git: run, editorChat: run, installSkills: run },
  }
  const rooms = context.services.rooms = roomsModule.create(context)
  const posted = context.services.notices = notices.create(context)
  t.after(async () => { rooms.dispose(); await posted.dispose() })
  const rights = await create(context)
  t.after(() => rights.dispose())
  const events = project => context.journal.since(0, [`room:${project}`]).filter(({ kind }) => kind === 'rights').map(({ data }) => data)
  return { fs, context, rooms, rights, events, notices: async () => (await posted.list()).map(({ data }) => data) }
}

test('a request is stored, shown in the room, noticed once and waits for the owner', async t => {
  const { fs, rooms, rights, events, notices } = await setup(t)
  const reason = '\n  Tests need Postgres 16.\nIt runs in a container.  '
  const request = await rights.request({ project: 'a', kind: 'containers', reason })
  assert.deepEqual(request, { id: request.id, project: 'a', kind: 'containers', reason, at: '2026-01-01T00:00:01.000Z', state: 'waiting', answer: null, words: null, result: null })
  assert.deepEqual(events('a'), [request])
  assert.deepEqual(JSON.parse(fs.files.get(FILE).text), { always: {}, requests: [request], untold: [] })
  assert.equal(rooms.state('a'), 'question')
  assert.equal(rooms.state('b'), 'idle')
  assert.deepEqual(await notices(), [{ project: { id: 'a', name: 'app-a' }, kind: 'rights', summary: 'containers: Tests need Postgres 16.', links: { room: '/rooms/a' }, at: 'now' }])
})

test('an unknown kind and a missing or long reason are refused and leave nothing behind', async t => {
  const { fs, rooms, rights, events } = await setup(t)
  const refused = [['root', 'x'], [undefined, 'x'], ['other', undefined], ['other', ' \n'], ['other', ['x']], ['other', 'x'.repeat(RIGHTS.reasonChars + 1)]]
  for (const [kind, reason] of refused) await assert.rejects(rights.request({ project: 'a', kind, reason }), { statusCode: 400 })
  assert.deepEqual([events('a'), fs.files.size, rooms.state('a')], [[], 0, 'idle'])
  for (const kind of CONTRACT.rightsKinds) await rights.request({ project: 'a', kind, reason: 'x'.repeat(RIGHTS.reasonChars) })
})

test('the answers once, always and refuse', async t => {
  const { rooms, rights, events } = await setup(t)
  const ask = kind => rights.request({ project: 'a', kind, reason: 'why' })
  const [once, always, refused] = [await ask('containers'), await ask('network-port'), await ask('other')]

  assert.equal((await rights.answer('a', once.id, { answer: 'once' })).state, 'allowed')
  assert.deepEqual(rights.list('a').always, [])
  assert.equal(rooms.state('a'), 'question')

  assert.equal((await rights.answer('a', always.id, { answer: 'always' })).state, 'allowed')
  assert.deepEqual(rights.list('a').always, ['network-port'])
  assert.equal(rooms.state('a'), 'question')

  const last = await rights.answer('a', refused.id, { answer: 'refuse', words: 'Use SQLite.' })
  assert.deepEqual(last, { ...refused, state: 'refused', answer: 'refuse', words: 'Use SQLite.' })
  assert.equal(rooms.state('a'), 'idle')
  assert.deepEqual(events('a').map(({ state }) => state), ['waiting', 'waiting', 'waiting', 'allowed', 'allowed', 'refused'])
})

test('an answer that does not fit is refused and changes nothing', async t => {
  const { rights, rooms, events } = await setup(t)
  const { id } = await rights.request({ project: 'a', kind: 'other', reason: 'why' })
  await assert.rejects(rights.answer('a', id, { answer: 'yes' }), { statusCode: 400 })
  await assert.rejects(rights.answer('a', id, { answer: 'refuse', words: 1 }), { statusCode: 400 })
  await assert.rejects(rights.answer('a', id, { answer: 'refuse', words: 'x'.repeat(RIGHTS.wordsChars + 1) }), { statusCode: 400 })
  await assert.rejects(rights.answer('a', 'nope', { answer: 'once' }), { statusCode: 404 })
  await assert.rejects(rights.answer('b', id, { answer: 'once' }), { statusCode: 404 })
  assert.deepEqual([events('a').length, rooms.state('a')], [1, 'question'])
  await rights.answer('a', id, { answer: 'once' })
  await assert.rejects(rights.answer('a', id, { answer: 'refuse' }), { statusCode: 409, data: { state: 'allowed' } })
})

test('an always-allowed kind passes for its own project until the owner withdraws it', async t => {
  const { context, rights, rooms, notices } = await setup(t)
  const ask = (project, kind = 'containers') => rights.request({ project, kind, reason: 'why' })
  await rights.answer('a', (await ask('a')).id, { answer: 'always' })
  const before = context.journal.since(0, ['lobby']).length

  const passed = await ask('a')
  assert.deepEqual([passed.state, passed.answer], ['allowed', 'always'])
  assert.equal(rooms.state('a'), 'idle')
  assert.equal((await notices()).length, 1)
  assert.equal(context.journal.since(0, ['lobby']).length, before)

  assert.equal((await ask('a', 'other')).state, 'waiting')
  assert.equal((await ask('b')).state, 'waiting')
  assert.deepEqual(rights.list('b').always, [])

  assert.deepEqual((await rights.withdraw('a', 'containers')).always, [])
  assert.equal((await ask('a')).state, 'waiting')
  await rights.withdraw('a', 'containers')
  await assert.rejects(rights.withdraw('a', 'root'), { statusCode: 400 })
})

test('waiting requests and the always-allowed lists survive a restart in a file of the owner only', async t => {
  const first = await setup(t)
  await first.rights.answer('b', (await first.rights.request({ project: 'b', kind: 'containers', reason: 'why' })).id, { answer: 'always' })
  const waiting = await first.rights.request({ project: 'a', kind: 'other', reason: 'why' })
  assert.deepEqual([...first.fs.files].map(([file, { mode }]) => [file, mode]), [[FILE, 0o600]])

  const again = await setup(t, first.fs)
  assert.deepEqual(again.rights.list('a').requests, [waiting])
  assert.equal(again.rooms.state('a'), 'question')
  assert.equal((await again.rights.request({ project: 'b', kind: 'containers', reason: 'why' })).state, 'allowed')
  assert.deepEqual(await again.notices(), [])
  await again.rights.answer('a', waiting.id, { answer: 'once' })
  assert.equal(again.rooms.state('a'), 'idle')
})

test('a change that cannot be stored does not count', async t => {
  const { fs, rights, events, rooms } = await setup(t)
  const { id } = await rights.request({ project: 'a', kind: 'other', reason: 'why' })
  fs.failing = true
  await assert.rejects(rights.answer('a', id, { answer: 'always' }), { code: 'ENOSPC' })
  assert.deepEqual([rights.list('a').always, rights.list('a').requests[0].state, events('a').length, rooms.state('a')], [[], 'waiting', 1, 'question'])
})

test('the text of a request is stored and emitted unchanged and starts nothing', async t => {
  const { fs, rights, events } = await setup(t)
  for (const reason of ['$(touch /tmp/x); `id` && rm -rf ~ | sh > "$HOME" \'\\', '--kind containers --always\n-y', '<b>${process.exit()}</b>\u202e']) {
    const { id } = await rights.request({ project: 'a', kind: 'other', reason })
    assert.equal(events('a').at(-1).reason, reason)
    assert.equal(events('a').at(-1).kind, 'other')
    await rights.answer('a', id, { answer: 'once' })
    assert.equal(events('a').at(-1).reason, reason)
    assert.equal(JSON.parse(fs.files.get(FILE).text).requests.at(-1).reason, reason)
  }
})

test('settled resolves when the request ends, and only an allowed request can be settled', async t => {
  const { rights, events } = await setup(t)
  const ask = async () => (await rights.request({ project: 'a', kind: 'other', reason: 'why' })).id
  const id = await ask()
  let ended = false
  const settled = rights.settled(id).then(request => { ended = true; return request })
  await assert.rejects(rights.settle(id, { ok: true }), { statusCode: 409 })
  await rights.answer('a', id, { answer: 'once' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ended, false)
  await rights.settle(id, { ok: true, text: 'Installed.' })
  assert.deepEqual(await settled, events('a').at(-1))
  assert.deepEqual([(await settled).state, (await settled).result], ['done', 'Installed.'])
  assert.equal((await rights.settled(id)).state, 'done')
  await assert.rejects(rights.settle(id, { ok: false }), { statusCode: 409 })

  const failing = await ask()
  await rights.answer('a', failing, { answer: 'once' })
  assert.equal((await rights.settle(failing, { ok: false, text: 'No space.' })).state, 'failed')
  const refused = await ask(), waiting = rights.settled(refused)
  await rights.answer('a', refused, { answer: 'refuse' })
  assert.equal((await waiting).state, 'refused')
  await assert.rejects(rights.settled('nope'), { statusCode: 404 })
})

test('only finished requests past the limit are dropped, per project', async t => {
  const { rights } = await setup(t)
  const ask = async project => (await rights.request({ project, kind: 'other', reason: 'why' })).id
  const open = await ask('a'), late = await ask('a'), other = await ask('b')
  await rights.answer('b', other, { answer: 'refuse' })
  const ids = []
  for (let index = 0; index < RIGHTS.keep; index += 1) {
    ids.push(await ask('a'))
    await rights.answer('a', ids.at(-1), { answer: 'refuse' })
  }
  // The request asked long ago ends last, so the first refusal goes and not this one.
  await rights.answer('a', late, { answer: 'refuse' })
  assert.deepEqual(rights.list('a').requests.map(({ id }) => id), [open, late, ...ids.slice(1)])
  assert.equal(rights.list('b').requests.length, 1)
})

test('the routes list, answer and withdraw', async t => {
  const { context, rights } = await setup(t)
  const [list, answer, withdraw] = routes(context, rights)
  assert.deepEqual([list, answer, withdraw].map(({ method, path: route }) => `${method} ${route}`), ['rights', 'answerRights', 'withdrawRights'].map(name => `${CONTRACT.routes[name].method} ${CONTRACT.routes[name].path}`))
  const { id } = await rights.request({ project: 'a', kind: 'containers', reason: 'why' })
  await assert.rejects(answer.handler({ params: { id: 'a', request: id } }), { statusCode: 400 })
  assert.equal((await answer.handler({ params: { id: 'a', request: id }, body: { answer: 'always' } })).state, 'allowed')
  assert.deepEqual((await list.handler({ params: { id: 'a' } })).always, ['containers'])
  assert.deepEqual((await withdraw.handler({ params: { id: 'a', kind: 'containers' } })).always, [])
})

test('over the project channel a session asks for its own project and reads its own requests', async t => {
  const { context, rights } = await setup(t)
  const [post, get] = ['POST', 'GET'].map(method => routes(context, rights).find(route => route.project && route.method === method))
  assert.deepEqual([post.path, get.path], [CONTRACT.projectRoutes.rights, CONTRACT.projectRoutes.rights])
  const request = await post.handler({ project: 'a', body: { project: 'b', kind: 'other', reason: 'why', state: 'allowed', answer: 'always' } })
  assert.deepEqual([request.project, request.state, request.answer], ['a', 'waiting', null])
  assert.deepEqual(rights.list('b').requests, [])
  const read = async (project, id) => get.handler({ project, query: new URLSearchParams(id && { id }) })
  await rights.answer('a', request.id, { answer: 'refuse', words: 'No.' })
  assert.deepEqual(await read('a', request.id), { ...request, state: 'refused', answer: 'refuse', words: 'No.' })
  await assert.rejects(read('b', request.id), { statusCode: 404 })
  await assert.rejects(read('a'), { statusCode: 404 })
  await assert.rejects(post.handler({ project: 'a' }), { statusCode: 400 })
})

// A rooms service that refuses while `busy`, and a clock the test moves.
async function channel(t, fs = memoryFs()) {
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = [], journal = memoryJournal()
  const rooms = { busy: false, failure: null, flag() {}, async send(id, text) {
    if (this.failure) throw this.failure
    if (this.busy) return { ok: false, state: 'working' }
    sent.push([id, text])
    return { ok: true, state: 'working' }
  } }
  const rights = await create({ env: { XDG_STATE_HOME: STATE }, journal, services: { rooms }, deps: { fs } })
  t.after(() => rights.dispose())
  const settleAll = () => new Promise(resolve => setImmediate(resolve))
  const pass = async (ms = 2 * REQUEST.pollMs) => { t.mock.timers.tick(ms); await settleAll() }
  const idle = async (id = 'a') => { journal.append('lobby', 'rooms', { id, state: 'idle' }); await settleAll() }
  const ask = async (project = 'a') => (await rights.request({ project, kind: 'containers', reason: 'why' })).id
  const finish = async (id, state, text) => {
    await rights.answer('a', id, state === 'refused' ? { answer: 'refuse', words: text } : { answer: 'once' })
    if (state !== 'refused') await rights.settle(id, { ok: state === 'done', text })
  }
  return { fs, rights, rooms, sent, journal, pass, idle, ask, finish }
}

test('a room is told how a request ended when no command read the end in time', async t => {
  const { sent, pass, idle, ask, finish } = await channel(t)
  const cases = [['done', 'Installed.'], ['failed', 'No space.'], ['refused', 'Use SQLite.'], ['refused', undefined]]
  const expected = []
  for (const [state, text] of cases) {
    const id = await ask()
    await finish(id, state, text)
    await pass(2 * REQUEST.pollMs - 1)
    assert.equal(sent.length, expected.length)
    await pass(1)
    expected.push(['a', `Rights request ${id} (containers): ${state}${text ? ` — ${text}` : ''}`])
    assert.deepEqual(sent, expected)
  }
  await idle()
  await pass()
  assert.deepEqual(sent, expected)
})

test('a command that still waits reads the end and the room gets no message', async t => {
  const { rights, sent, pass, idle, ask, finish } = await channel(t)
  const id = await ask()
  await finish(id, 'done', 'Installed.')
  await pass(REQUEST.pollMs)
  assert.equal(rights.get('a', id).state, 'done')
  await pass()
  await idle()
  assert.deepEqual(sent, [])
})

test('a read before the end, or of another project, does not count as hearing it', async t => {
  const { rights, sent, pass, ask, finish } = await channel(t)
  const id = await ask()
  assert.equal(rights.get('a', id).state, 'waiting')
  await rights.answer('a', id, { answer: 'once' })
  assert.equal(rights.get('a', id).state, 'allowed')
  await rights.settle(id, { ok: true, text: 'Installed.' })
  assert.throws(() => rights.get('b', id), { statusCode: 404 })
  await pass()
  assert.equal(sent.length, 1)
})

test('a busy room is told once it is idle, one answer at a time', async t => {
  const { rooms, sent, pass, idle, ask, finish } = await channel(t)
  const ids = [await ask(), await ask()]
  rooms.busy = true
  for (const id of ids) await finish(id, 'done')
  await pass()
  await idle()
  rooms.busy = false
  await idle('b')
  assert.deepEqual(sent, [])
  await idle()
  assert.equal(sent.length, 1)
  await idle()
  await idle()
  assert.deepEqual(sent.map(([, text]) => text), ids.map(id => `Rights request ${id} (containers): done`))
})

test('an answer nobody heard outlives a restart and is sent once', async t => {
  const first = await channel(t)
  const id = await first.ask()
  await first.finish(id, 'done', 'Installed.')
  first.rights.dispose()
  await first.pass()
  assert.deepEqual(first.sent, [])
  const second = await channel(t, first.fs)
  await second.pass()
  assert.equal(second.sent.length, 1)
  second.rights.dispose()
  const third = await channel(t, first.fs)
  await third.pass()
  assert.deepEqual(third.sent, [])
})

test('a room that cannot open keeps the message, and a removed project drops it', async t => {
  const { rooms, sent, pass, idle, ask, finish } = await channel(t)
  rooms.failure = Object.assign(new Error('no engine'), { statusCode: 409 })
  const kept = await ask()
  await finish(kept, 'done')
  await pass()
  rooms.failure = null
  await idle()
  assert.equal(sent.length, 1)

  rooms.failure = Object.assign(new Error('no room'), { statusCode: 404 })
  await finish(await ask(), 'done')
  await pass()
  rooms.failure = null
  await idle()
  assert.equal(sent.length, 1)
})

