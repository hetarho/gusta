import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { callLocal } from '../src/web-cli.mjs'
import { CONTRACT, SERVICES, webStateDir } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { openOwner } from '../src/web-owner.mjs'
import * as view from '../src/web-owner-view.mjs'
import { CATALOG } from '../src/web-screens.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { create as createTools } from '../src/host-tools-service.mjs'

const screen = (id, part = 'text') => ({
  format: 1, catalog: CATALOG.catalog, id, title: `Title of ${id}`,
  parts: [{ id: 'root', part, text: id }],
})

async function folder(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-owner-view-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = { XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state') }
  const owner = await openOwner({ env })
  const write = (file, value) => writeFile(path.join(owner.dir, file), typeof value === 'string' ? value : JSON.stringify(value))
  const promote = async () => { await owner.commitCandidate(); await owner.promote() }
  return { root, env, owner, write, promote }
}

// A fresh service on the same folders, as after a restart.
async function serviceOf({ env }, instance = 'prod') {
  const journal = createJournal({ dir: path.join(webStateDir(env), `events-${instance}`) })
  const service = await view.create({ env, instance, journal })
  return { service, journal, notices: () => journal.since(0, ['lobby']).map(event => event.data) }
}

test('the stylesheet sets checked values only and is empty without a theme', async t => {
  const made = await folder(t)
  const { service, notices } = await serviceOf(made, 'dev')
  assert.equal(await service.theme(), '')
  await made.write('theme.json', { format: 1, values: { 'color-canvas': '#123', 'color-ink': 'rgb(1 2 3 / 0.5)', 'text-body': '1rem' } })
  assert.equal(await service.theme(), ':root {\n  --color-canvas: #123;\n  --color-ink: rgb(1 2 3 / 0.5);\n  --text-body: 1rem;\n}\n')
  for (const values of [
    { 'color-canvas': '#123', 'color-ink': 'red;} body{display:none' },
    { 'color-canvas;} body{x': '#123' },
  ]) {
    await made.write('theme.json', { format: 1, values })
    assert.equal(await service.theme(), '')
  }
  await made.write('theme.json', '{ } body { display: none }')
  assert.equal(await service.theme(), '')
  assert.deepEqual(notices(), [])
})

test('prod serves its commit, dev serves the working tree, and additions show name, purpose and switch', async t => {
  const made = await folder(t)
  await made.write('screens/daily.json', screen('daily'))
  await made.owner.noteAddition({ name: 'daily', purpose: 'A daily view', files: ['screens/daily.json'] })
  const prod = await serviceOf(made), dev = await serviceOf(made, 'dev')
  assert.deepEqual(await prod.service.screens(), { screens: [], skipped: [] })
  assert.deepEqual(await prod.service.additions(), { additions: [] })
  assert.deepEqual((await dev.service.screens()).screens, [{ id: 'daily', title: 'Title of daily', definition: screen('daily') }])
  await made.promote()
  assert.deepEqual((await prod.service.screens()).screens.map(({ id }) => id), ['daily'])
  await made.owner.switchOff('daily', 'not on this version')
  assert.deepEqual(await dev.service.additions(), { additions: [{ name: 'daily', purpose: 'A daily view', off: true }] })
  assert.deepEqual(await prod.service.additions(), { additions: [{ name: 'daily', purpose: 'A daily view', off: false }] })
})

test('a definition that cannot be drawn is left out and reported once while it stays the same', async t => {
  const made = await folder(t)
  await made.write('screens/broken.json', screen('broken', 'chart'))
  await made.write('screens/daily.json', screen('daily'))
  await made.promote()
  const first = await serviceOf(made)
  const [listed] = await Promise.all([first.service.screens(), first.service.theme(), first.service.screens()])
  assert.deepEqual(listed.screens.map(({ id }) => id), ['daily'])
  assert.deepEqual(listed.skipped.map(({ id }) => id), ['broken'])
  assert.equal(first.notices().length, 1)
  const [notice] = first.notices()
  assert.equal(notice.kind, 'screen-skipped')
  assert.match(notice.summary, /^broken: part "chart" at \/parts\/0\/part: expected one of: /)

  // A restart reads the record. The journal keeps the first notice only.
  const again = await serviceOf(made)
  await again.service.screens()
  assert.equal(again.notices().length, 1)

  await made.write('screens/broken.json', screen('broken', 'graph'))
  await made.promote()
  await again.service.screens()
  assert.match(again.notices()[1].summary, /"graph"/)
  assert.equal(again.notices().length, 2)

  // A torn record does not keep the service from starting.
  await mkdir(webStateDir(made.env), { recursive: true })
  await writeFile(path.join(webStateDir(made.env), 'owner-skipped.json'), '{"bro')
  const torn = await serviceOf(made)
  await torn.service.screens()
  assert.ok(JSON.parse(await readFile(path.join(webStateDir(made.env), 'owner-skipped.json'), 'utf8')).broken)
})

test('a running server serves a changed reference after the local route says so', async t => {
  const made = await folder(t)
  const server = await createWebServer({
    env: made.env, root: made.root,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' },
    deps: { loadModule: async specifier => specifier === SERVICES.owner ? view : null, clientDist: path.join(made.root, 'dist'), log: text => assert.fail(text) },
  })
  t.after(() => server.close())
  const call = async (target, options) => fetch(server.context.controlUrl + target, options)
  const { code } = await callLocal('/local/pair-code', {}, { env: made.env })
  const paired = await call('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })
  const headers = { cookie: paired.headers.getSetCookie()[0].split(';')[0] }
  const screens = async () => (await (await call(CONTRACT.routes.ownerScreens.path, { headers })).json()).screens.map(({ id }) => id)

  assert.equal((await call(CONTRACT.routes.ownerScreens.path)).status, 401)
  assert.equal((await call(CONTRACT.routes.additions.path)).status, 401)
  assert.deepEqual(await screens(), [])
  await made.write('screens/daily.json', screen('daily'))
  await made.write('theme.json', { format: 1, values: { 'color-canvas': '#123' } })
  await made.promote()
  await callLocal(CONTRACT.localRoutes.owner, { changed: true }, { env: made.env })
  assert.deepEqual(server.context.journal.since(0, ['system']).map(({ kind }) => kind), ['owner'])
  assert.deepEqual(await screens(), ['daily'])
  const sheet = await call(CONTRACT.assets.ownerTheme)
  assert.deepEqual([sheet.status, sheet.headers.get('content-type'), sheet.headers.get('cache-control')], [200, 'text/css; charset=utf-8', 'no-cache'])
  assert.equal(await sheet.text(), ':root {\n  --color-canvas: #123;\n}\n')
  assert.deepEqual(await (await call(CONTRACT.routes.additions.path, { headers })).json(), { additions: [] })
})

test('the hold of the agent tools and the hold of a move are released apart, and what waited goes on after the last one', async t => {
  const made = await folder(t), delivered = []
  const { transactionFile } = await import('../src/host-promote.mjs')
  await mkdir(path.dirname(transactionFile(made.env)), { recursive: true })
  await writeFile(transactionFile(made.env), '{}')
  const services = { lobby: { answering: () => [], deliverKept: async () => delivered.push('lobby') }, rooms: { answering: () => [], deliverKept: async () => delivered.push('rooms') } }
  const journal = createJournal({ dir: path.join(webStateDir(made.env), 'events-prod') })
  const service = await view.create({ env: made.env, instance: 'prod', journal, services, deps: { sleep: async () => {} } })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  // The start check of a move still runs.
  assert.deepEqual([service.paused(), service.holding('tools')], [true, false])
  const first = service.hold('tools')
  assert.deepEqual([service.paused(), service.holding('tools')], [true, true])
  first()
  await service.released('tools')
  await tick()
  assert.deepEqual([service.paused(), service.holding('tools'), delivered], [true, false, []], 'the move still holds')
  // The move is over while the tools are held.
  const second = service.hold('tools')
  await rm(transactionFile(made.env))
  await service.moveOver()
  assert.deepEqual([service.paused(), delivered], [true, []], 'the tools still hold')
  // A go for a move that ends without a restart delivers nothing under the other hold either.
  // The end of that move is the event the service tells. Event loop turns say nothing of it: the service asks the
  // file system first, and that answer comes late on a busy machine.
  const idle = new Promise(resolve => {
    const off = journal.subscribe(({ kind, data }) => { if (kind === 'move' && data.state === 'idle') { off(); resolve() } })
  })
  assert.deepEqual(service.restarting({ from: '1.0.0', to: '2.0.0' }), { changing: false })
  await idle
  assert.equal(service.move().state, 'idle')
  assert.deepEqual([service.paused(), delivered], [true, []])
  let waited = false
  service.released('tools').then(() => { waited = true })
  // Set again, the earlier release ends nothing.
  const third = service.hold('tools')
  second()
  await tick()
  assert.deepEqual([service.paused(), waited], [true, false])
  third()
  third()
  await tick()
  assert.deepEqual([service.paused(), waited, delivered.sort()], [false, true, ['lobby', 'rooms']])
  assert.equal(await Promise.race([service.pausing().then(() => 'held'), tick().then(() => 'free')]), 'free')
})

test('one question names every turn, stored run and sign-in that works on the server, and nothing when none does', async t => {
  const made = await folder(t)
  const work = { lobby: [], rooms: [], accounts: [] }
  const services = {
    lobby: { answering: () => work.lobby }, rooms: { answering: () => [], working: async () => work.rooms }, accounts: { working: () => work.accounts },
    conversations: { list: async place => ({ conversations: place === 'lobby' ? [{ id: 'l1', title: 'Server' }] : [{ id: 'r1', title: 'Plan' }, { id: 'r2', title: '' }] }) },
  }
  const journal = createJournal({ dir: path.join(webStateDir(made.env), 'events-prod') })
  const service = await view.create({ env: made.env, instance: 'prod', journal, services })
  assert.deepEqual(await service.working(), [])
  const project = { id: 'p1', name: 'Shop' }
  work.lobby = ['l1']
  work.rooms = [{ kind: 'turn', project, conversation: 'r1' }, { kind: 'run', project, conversation: 'r2' }]
  work.accounts = [{ tool: 'claude', account: 'default', side: 'lobby' }, { tool: 'codex', account: 'work', side: 'rooms' }]
  assert.deepEqual(await service.working(), [
    { kind: 'turn', project: null, conversation: 'l1', title: 'Server', name: 'Lobby: a turn of Server' },
    { kind: 'turn', project, conversation: 'r1', title: 'Plan', name: 'Shop: a turn of Plan' },
    { kind: 'run', project, conversation: 'r2', title: '', name: 'Shop: the run of a conversation' },
    { kind: 'sign-in', project: null, conversation: null, tool: 'claude', account: 'default', side: 'lobby', name: 'Sign-in to claude, account default' },
    { kind: 'sign-in', project: null, conversation: null, tool: 'codex', account: 'work', side: 'rooms', name: 'Sign-in to codex, account work, for the rooms' },
  ])
  // The refusal of an update of the agent tools names that work in the owner's language (WEB-51).
  const korean = ['로비: Server의 턴', 'Shop: Plan의 턴', 'Shop: 대화 실행', 'claude 로그인, 계정 default', 'codex 로그인, 계정 work, 방용']
  const tools = await createTools({ env: made.env, services: { owner: service }, deps: { tools: {
    timers: { set: () => null, clear() {} }, setting: async () => 'on', words: async () => (_english, ko) => ko,
    update: async () => assert.fail('nothing is updated while work goes on'),
  } } })
  t.after(() => tools.dispose())
  await assert.rejects(tools.start(), error => {
    assert.equal(error.message, `작업이 진행 중이라 에이전트 도구를 업데이트하지 않습니다:\n${korean.map(name => `- ${name}`).join('\n')}`)
    assert.deepEqual(error.data, { working: korean })
    return true
  })
  assert.equal(service.holding(view.TOOLS_HOLD), false)
})

test('from the first question of a move on nothing begins, what is sent is delivered when the move is over, and the wait for a change does not end the hold', async t => {
  const made = await folder(t), delivered = [], { transactionFile } = await import('../src/host-promote.mjs')
  await mkdir(path.dirname(transactionFile(made.env)), { recursive: true })
  let clock = 0, changes = true
  const services = { lobby: { deliverKept: async () => delivered.push('lobby') }, rooms: { deliverKept: async () => delivered.push('rooms') }, kit: { changing: () => changes } }
  const journal = createJournal({ dir: path.join(webStateDir(made.env), 'events-prod') })
  let over
  const idle = new Promise(resolve => { over = resolve })
  const context = { env: made.env, instance: 'prod', journal, services }
  const asks = () => view.routes(context, service).find(route => route.path === CONTRACT.localRoutes.owner).handler({ body: { answering: true, move: { from: '1.0.0', to: '2.0.0', undo: false } } })
  context.deps = { sleep: async ms => {
    clock += ms
    // The watcher asks on while the change works, longer than the limit of a stuck move. Then it stops without a restart.
    if (clock <= 500_000) assert.deepEqual([await asks(), service.paused(), delivered], [{ changing: true }, true, []])
  } }
  const service = await view.create(context)
  journal.subscribe(({ kind, data }) => { if (kind === 'move' && data.state === 'idle') over() })
  let told = false
  service.pausing().then(() => { told = true })
  assert.deepEqual([service.paused(), service.moving()], [false, false])
  await writeFile(transactionFile(made.env), '{}')
  assert.deepEqual(await asks(), { changing: true })
  assert.deepEqual([service.paused(), service.moving()], [true, true])
  await idle
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([clock, told, service.paused(), service.moving(), delivered.sort()], [500_000 + 119_000, true, false, false, ['lobby', 'rooms']])
  // Without a move in it the question holds nothing.
  await view.routes(context, service).find(route => route.path === CONTRACT.localRoutes.owner).handler({ body: { answering: true } })
  assert.equal(service.paused(), false)
})
