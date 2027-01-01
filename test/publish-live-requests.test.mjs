import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { createConversations } from '../src/web-conversations.mjs'
import { create, routes } from '../src/publish-live.mjs'
import { LIVE_REQUEST_PREFIX, LIVE_REQUESTS } from '../src/publish-live-requests.mjs'
import { createLiveStore, MASK } from '../src/publish-live-store.mjs'
import { unitName } from '../src/publish-live-units.mjs'

const SECRET = 'sk-live-4f9a', PLACE = 'room:app'
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40)
const KEPT = { build: 'npm run build', serve: 'npm start' }, NEW = { build: 'make', serve: 'make serve' }
const turn = () => new Promise(resolve => setImmediate(resolve))

// The engine of hosted products over a real store and real conversations. Its units and Git are in memory, and the room
// only writes its lines. `world` holds what they answer. `boot` starts the next server over the same state.
async function machine(t, { kept = KEPT, access = async () => ({ as: async () => ({ code: 0 }) }) } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-requests-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  const world = { time: Date.parse('2026-12-25T10:00:00Z'), tip: A, up: new Set(), built: [], git: [], port: 4700, build: async () => ({ ok: true, output: '' }) }
  const events = []
  const journal = {
    append(stream, kind, data, conversation) { events.push({ id: events.length + 1, stream, kind, data, conversation }); return events.length },
    since: () => [], subscribe: () => () => {},
  }
  const units = {
    outputFile: (project, version) => path.join(store.folder(project), 'output', `${version}.log`),
    build: async request => { world.built.push(request); return world.build(request) },
    start: async ({ project, version }) => { world.up.add(unitName(project, version)); return { ok: true } },
    running: async name => ({ ok: true, running: world.up.has(name), keepsEnding: false }),
    holds: async name => ({ ok: true, held: world.up.has(name) }),
    stop: async name => { world.up.delete(name); return { ok: true } },
    list: async () => ({ ok: true, units: [...world.up] }),
  }
  const git = async (cwd, [command, ...rest]) => {
    world.git.push(command)
    if (command === 'remote') return 'origin\n'
    if (command === 'fetch' && world.offline) throw new Error('fatal: https://token@host/')
    if (command === 'rev-parse') return `${rest.at(-1).startsWith('refs/') ? world.tip : rest.at(-1).replace('^{commit}', '')}\n`
    // After a rewrite of the branch no earlier commit is on it.
    if (command === 'merge-base') return rest[1] === world.tip ? '' : null
    if (command === 'show') return rest.includes('--format=%s') ? `${world.subject ?? 'Add the cart'}\n` : `${rest.at(-1)}\n2026-12-24T09:00:00Z\nAdd the cart\n`
    if (command === 'rev-list') return '3\n'
    return ''
  }
  const projects = { find: async id => id === 'app' ? { id: 'app', name: 'App', root: '/srv/app' } : undefined }
  const saved = async () => ({ list: async () => ({ conversations: [], next: null }), read: async () => null })
  const conversations = createConversations({ dir: base, journal, store: saved })
  // The conversations that need an answer, as the room was told.
  const marked = new Set()
  const rooms = {
    tell: async (project, text, conversation) => { journal.append(`room:${project}`, 'frame', { type: 'notice', text }, conversation) },
    flag: async (_project, name, on, conversation) => {
      assert.equal(name, 'live')
      on ? marked.add(conversation) : marked.delete(conversation)
    },
  }
  let live
  async function boot() {
    live?.dispose()
    const context = {
      env: {}, clock: () => world.time += 1000, journal, services: { projects, conversations, rooms },
      deps: { projectAccess: access, live: {
        store, units, git, settings: async () => ({ land: 'main' }), treeHome: async () => '/srv/trees', dataDir: async () => '/srv/data', freePort: async () => world.port++,
        every: () => () => {}, sleep: async () => {}, probe: async () => true,
      } },
    }
    live = await create(context)
    const table = routes(context, live)
    const call = (found, request) => Promise.resolve(found.handler(request)).catch(error => ({ status: error.statusCode, error: error.message }))
    const press = async (name, { body, ...params } = {}) => {
      const { method, path } = CONTRACT.routes[name]
      return call(table.find(route => route.method === method && route.path === path), { params: { id: 'app', ...params }, body })
    }
    const channel = (method, { body, query = '' }) => call(table.find(route => route.project && route.method === method), { project: 'app', body, query: new URLSearchParams(query) })
    return {
      live, press,
      ask: (body = {}) => channel('POST', { body }),
      read: query => channel('GET', { query }),
      answer: (request, answer) => press('answerLiveRequest', { request, body: { answer } }),
      cards: async () => (await press('liveRequests')).requests,
      settled: async () => { while ((await live.state('app')).publishing) await turn(); await turn(); await turn() },
    }
  }
  store.write('app', { ...store.read('app'), ...kept })
  store.setValue('app', 'API_KEY', SECRET)
  const changes = () => events.filter(({ kind }) => kind === 'publish').map(({ data }) => data.state)
  const lines = () => events.filter(({ kind }) => kind === 'frame').map(({ data, conversation }) => [data.text, conversation])
  const keptNow = () => { const { build, serve } = store.read('app'); return { build, serve } }
  return { store, world, events, conversations, boot, changes, lines, keptNow, marked }
}

test('a request stores the release commit of that moment and publishes nothing', async t => {
  const { store, world, events, boot, keptNow } = await machine(t)
  const { ask, read, cards, live } = await boot()
  const before = store.read('app')
  const first = await ask()
  assert.deepEqual(first, { id: first.id, project: 'app', conversation: null, commit: A, subject: 'Add the cart', ahead: null, commands: null,
    at: first.at, state: 'waiting', reason: null, neededEmpty: 0 })
  // The branch was asked at that moment.
  assert.ok(world.git.includes('fetch'))
  assert.deepEqual(events, [{ id: 1, stream: PLACE, kind: 'publish', data: first, conversation: undefined }])
  assert.deepEqual([await cards(), await read(`request=${first.id}`), (await read()).request], [[first], first, first])
  // The kept commands are no change. Others are shown and not kept.
  assert.equal((await ask(KEPT)).commands, null)
  assert.deepEqual((await ask(NEW)).commands, NEW)
  assert.deepEqual([store.read('app'), world.built, keptNow()], [before, [], KEPT])

  assert.equal((await live.publish('app')).ok, true)
  world.tip = B
  const next = await ask()
  assert.deepEqual([next.commit, next.ahead], [B, 3])
  world.offline = true
  assert.deepEqual(await ask(), { status: 409, error: 'The release branch main could not be fetched from origin.' })
  assert.equal((await cards()).at(-1).id, next.id)
})

test('a project without commands is told to give both, and a server that hosts nothing says so', async t => {
  const { boot, events } = await machine(t, { kept: {} })
  const { ask, cards } = await boot()
  const none = await ask()
  assert.equal(none.status, 409)
  assert.match(none.error, /no build and serve command yet\. Give both commands: gusta web live publish --build '<command>' --serve '<command>'\.$/)
  for (const body of [{ build: 'make' }, { serve: 'make serve' }, { build: ' ', serve: 'x' }, { build: ['x'], serve: 'x' }]) {
    const refused = await ask(body)
    assert.equal(refused.status, 400)
    assert.match(refused.error, /^Give both commands: gusta web live publish /)
  }
  assert.equal((await ask({ build: 'x'.repeat(LIVE_REQUESTS.commandChars + 1), serve: 'x' })).status, 400)
  assert.deepEqual([await cards(), events], [[], []])
  assert.deepEqual((await ask(NEW)).commands, NEW)
  const plain = await machine(t, { access: async () => null })
  assert.match((await (await plain.boot()).ask()).error, /hosts nothing/)
})

test('a request stands in the conversation whose session asked, or else in the one used last', async t => {
  const { events, conversations, boot, lines } = await machine(t)
  const { ask, answer } = await boot()
  const { id: older } = await conversations.create(PLACE)
  conversations.used(PLACE, older)
  const { id: last } = await conversations.create(PLACE)
  conversations.used(PLACE, last)
  assert.notEqual(older, last)
  const named = await ask({ conversation: older })
  assert.equal(named.conversation, older)
  assert.equal(events.at(-1).conversation, older)
  await answer(named.id, 'not-now')
  await turn()
  // The end is told where the card stands.
  assert.deepEqual(lines(), [[`${LIVE_REQUEST_PREFIX}${named.id} (${A.slice(0, 12)}): not now`, older]])
  assert.equal((await ask()).conversation, last)
  assert.equal((await ask({ conversation: '0f8fad5b-d9cb-469f-a165-70867728950e' })).conversation, last)
})

test('publish publishes the stored commit after the branch was rewritten and keeps the commands of the request', async t => {
  const { store, world, boot, changes, lines, keptNow } = await machine(t)
  const { ask, answer, cards, settled } = await boot()
  const { id } = await ask(NEW)
  world.tip = B
  // The press needs neither the branch nor the remote.
  world.offline = true
  let built
  world.build = () => new Promise(resolve => { built = resolve })
  const pressed = await answer(id, 'publish')
  assert.deepEqual([pressed.state, pressed.commit, keptNow()], ['publishing', A, KEPT])
  built({ ok: true, output: '' })
  await settled()
  const { versions, published } = store.read('app')
  assert.deepEqual(versions.map(version => [version.id === published, version.commit, version.serve]), [[true, A, NEW.serve]])
  assert.deepEqual([world.built.map(({ command }) => command), keptNow()], [[NEW.build], NEW])
  assert.deepEqual(changes(), ['waiting', 'publishing', 'published'])
  assert.deepEqual(lines().map(([text]) => text), [`Publish request ${id} (${A.slice(0, 12)}): published`])
  assert.equal((await cards())[0].state, 'published')
  assert.deepEqual(await answer(id, 'publish'), { status: 409, error: 'The request does not wait for an answer any more.' })
})

test('not now publishes nothing and keeps no command, and no other answer is taken', async t => {
  const { store, world, boot, keptNow } = await machine(t)
  const { ask, answer } = await boot()
  const { id } = await ask(NEW)
  for (const wrong of ['always', 'yes', undefined]) assert.equal((await answer(id, wrong)).status, 400)
  assert.equal((await answer('nope', 'publish')).status, 404)
  assert.equal((await answer(id, 'not-now')).state, 'not-now')
  assert.deepEqual([store.read('app').versions, world.built, keptNow()], [[], [], KEPT])
  assert.equal((await answer(id, 'publish')).status, 409)
})

test('a publishing that fails says why in one line and keeps no command', async t => {
  const { world, boot, lines, keptNow, events } = await machine(t)
  const { ask, answer, cards, settled } = await boot()
  world.subject = `Use ${SECRET}`
  const { id, subject, commands } = await ask({ build: `KEY=${SECRET} make`, serve: 'make serve' })
  assert.deepEqual([subject, commands.build], [`Use ${MASK}`, `KEY=${MASK} make`])
  world.build = async () => ({ ok: false, reason: `The build ended.\n  ${SECRET}`, output: '' })
  await answer(id, 'publish')
  await settled()
  const [card] = await cards()
  assert.deepEqual([card.state, card.reason, keptNow()], ['failed', `The build ended.\n  ${MASK}`, KEPT])
  // The command ran as the session wrote it.
  assert.equal(world.built[0].command, `KEY=${SECRET} make`)
  assert.deepEqual(lines().map(([text]) => text), [`Publish request ${id} (${A.slice(0, 12)}): failed — The build ended. ${MASK}`])
  assert.equal(JSON.stringify(events).includes(SECRET), false)
})

test('a newer request replaces a waiting one, and a publishing from Live overtakes one', async t => {
  const { store, world, boot, lines } = await machine(t)
  const { ask, press, answer, cards, settled } = await boot()
  const first = await ask(), second = await ask()
  assert.deepEqual((await cards()).map(({ id, state }) => [id, state]), [[first.id, 'overtaken'], [second.id, 'waiting']])
  // One that is refused before its build ends nothing.
  world.offline = true
  assert.equal((await press('publishLive')).status, 409)
  assert.equal((await cards())[1].state, 'waiting')
  world.offline = false
  let built
  world.build = () => new Promise(resolve => { built = resolve })
  await press('publishLive')
  assert.deepEqual((await cards()).map(({ state, reason }) => [state, reason]),
    [['overtaken', 'A newer request of the project replaced it.'], ['overtaken', 'A publishing started from Live came first.']])

  // One asked during that publishing waits for its end.
  const third = await ask()
  assert.deepEqual(await answer(third.id, 'publish'), { status: 409, error: 'The product is being published now. Try again when that has ended.' })
  assert.equal((await cards()).at(-1).state, 'waiting')
  built({ ok: true, output: '' })
  await settled()
  world.build = async () => ({ ok: true, output: '' })
  await answer(third.id, 'publish')
  await settled()
  assert.deepEqual([(await cards()).at(-1).state, store.read('app').versions.length], ['published', 2])
  assert.equal(lines().length, 3)
})

test('requests survive a restart, and a publishing that it cut ends as interrupted', async t => {
  const { world, boot, changes, lines } = await machine(t)
  const { ask, answer } = await boot()
  const waits = await ask(NEW)
  const after = await boot()
  assert.deepEqual(await after.cards(), [waits])
  let built
  world.build = () => new Promise(resolve => { built = resolve })
  await after.answer(waits.id, 'publish')
  const next = await boot()
  // The end of a build that the stop of the earlier server ended changes nothing any more.
  built({ ok: false, reason: 'killed', output: '' })
  await after.settled()
  await next.settled()
  const [card] = await next.cards()
  assert.equal(card.state, 'interrupted')
  assert.match(card.reason, /outcome is not known/)
  assert.deepEqual(changes(), ['waiting', 'publishing', 'interrupted'])
  // Told once, and no more by the next start.
  await (await boot()).settled()
  assert.deepEqual(lines().map(([text]) => text.split(' — ')[0]), [`Publish request ${waits.id} (${A.slice(0, 12)}): interrupted`])
  assert.equal((await answer(waits.id, 'publish')).status, 409)
  for (const state of changes()) assert.ok(CONTRACT.liveRequestStates.includes(state))
})

test('the ended requests beyond the limit go, oldest first', async t => {
  const { boot } = await machine(t)
  const { ask, cards } = await boot(), ids = []
  for (let n = 0; n < LIVE_REQUESTS.keep + 3; n += 1) {
    ids.push((await ask()).id)
    await turn()
  }
  await ask()
  await turn()
  assert.deepEqual((await cards()).slice(0, -1).map(({ id }) => id), ids.slice(-LIVE_REQUESTS.keep))
})

test('the conversation of a waiting request needs an answer until it is answered, replaced or overtaken, also after a restart', async t => {
  const { world, conversations, boot, marked } = await machine(t)
  const { ask, answer, press, settled } = await boot()
  const { id: a } = await conversations.create(PLACE)
  conversations.used(PLACE, a)
  const { id: b } = await conversations.create(PLACE)
  await ask({ conversation: a })
  assert.deepEqual([...marked], [a])
  const second = await ask({ conversation: b })
  assert.deepEqual([...marked], [b], 'a newer request replaced it')
  await answer(second.id, 'not-now')
  assert.deepEqual([...marked], [])

  let built
  world.build = () => new Promise(resolve => { built = resolve })
  await ask({ conversation: a })
  await press('publishLive')
  assert.deepEqual([...marked], [], 'a publishing from Live overtook it')
  const third = await ask({ conversation: a })
  assert.equal((await answer(third.id, 'publish')).status, 409)
  assert.deepEqual([...marked], [a], 'a refused press leaves it waiting')
  built({ ok: true, output: '' })
  await settled()

  marked.clear()
  const next = await boot()
  assert.deepEqual([...marked], [a])
  await next.answer(third.id, 'publish')
  assert.deepEqual([...marked], [])
  built({ ok: true, output: '' })
  await next.settled()
})

test('a request carries the count of needed values that are empty as it is when it is read, and its publishing is not refused', async t => {
  const { store, boot, events } = await machine(t)
  const { ask, read, answer, cards, settled } = await boot()
  const named = (name, needed = true) => ({ name, needed, about: `What ${name} is` })
  // The list that comes with the request is kept before the request is made.
  const first = await ask({ values: [named('STRIPE_KEY'), named('MAIL_FROM'), named('API_KEY'), named('OPTIONAL', false)] })
  assert.deepEqual([first.state, first.neededEmpty, store.needs('app').map(({ name }) => name)], ['waiting', 2, ['STRIPE_KEY', 'MAIL_FROM', 'API_KEY', 'OPTIONAL']])
  assert.equal(events.find(({ kind }) => kind === 'publish').data.neededEmpty, 2)
  // The owner enters one while the card waits.
  store.setValue('app', 'MAIL_FROM', 'shop@example.com')
  assert.deepEqual([(await read(`request=${first.id}`)).neededEmpty, (await cards())[0].neededEmpty, (await read()).neededEmpty], [1, 1, 1])
  // A refused list makes no request and keeps the earlier list.
  const refused = await ask({ values: [named('A'), named('A')] })
  assert.deepEqual([refused.status, (await cards()).length, store.needs('app').length], [400, 1, 4])
  // A request without a list leaves the kept one.
  const second = await ask()
  assert.deepEqual([second.neededEmpty, store.needs('app').length], [1, 4])
  assert.equal((await answer(second.id, 'publish')).state, 'publishing')
  await settled()
  assert.deepEqual((await cards()).map(({ state, neededEmpty }) => [state, neededEmpty]), [['overtaken', 1], ['published', 1]])
  assert.doesNotMatch(JSON.stringify([await cards(), events]), /shop@example\.com/)
})
