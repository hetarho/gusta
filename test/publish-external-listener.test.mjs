import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { callLocal } from '../src/web-cli.mjs'
import { CONTRACT, SERVICES } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { PROTOCOL } from '../src/host-dev.mjs'
import * as externalModule from '../src/publish-external.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { readUiLanguage } from '../src/ui-language.mjs'

const { EXTERNAL } = externalModule
const EXTERNAL_COOKIE = '__Host-gusta-external', EXTERNAL_MARK_COOKIE = '__Host-gusta-reconnect'
const HOST = 'remote.example.com'
const ORIGIN = `https://${HOST}`
const MINUTE = 60_000
const PHONE = { 'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36' }
const PROJECTS = [{ id: 'a', name: 'One' }, { id: 'b', name: 'Two' }]
const BUILD = 'gusta 1.2.0 aaaaaaaaaaaa'
const SECRET = 'hidden-value'
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const refusal = (statusCode, data) => Object.assign(new Error('refused'), { statusCode, data })

// prod with the real external service and stub modules for the rest. `made` lists every listener that was asked for.
// `saved`: place → the ids of its stored conversations, for the real conversations service. Without it there is none.
async function start(t, { settings, instance, rooms = {}, saved } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-external-listener-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'dist/assets'), { recursive: true })
  for (const [name, text] of [['index.html', 'index'], ['assets/a.js', 'script'], ['manifest.webmanifest', 'manifest'], ['build.json', JSON.stringify({ build: BUILD })]]) writeFileSync(path.join(dir, 'dist', name), text)
  const env = { XDG_STATE_HOME: dir }
  const time = { now: Date.now() }, calls = [], logs = [], made = []
  const note = (name, answer) => (...args) => { calls.push([name, ...args]); return answer?.(...args) }
  const { rooms: list, roomFrame, newRoomConversation, notices, previews, rights, lobbyConversations, lobbyConversation, roomConversations, roomConversation, roomProgress, roomWork, roomExhibits, roomReleases } = CONTRACT.routes
  // Every route of the contract that no stub names answers a secret, so one that is mounted by mistake shows.
  const named = new Set([list, roomFrame, newRoomConversation, notices, previews, rights, roomProgress, roomWork, roomExhibits, roomReleases,
    ...(saved ? [lobbyConversations, lobbyConversation, roomConversations, roomConversation] : [])])
  const store = async place => saved[place] && {
    list: async () => ({ conversations: saved[place].map(id => ({ id, title: `title ${id}`, at: '2026-01-01T00:00:00.000Z', provider: SECRET })), next: null }),
    read: async id => saved[place].includes(id) ? { turns: [{ id: 'turn', request: 'q', provider: SECRET, answer: `answer ${id}` }], next: null } : null,
  }
  const reads = new Set([lobbyConversations, lobbyConversation, roomConversations, roomConversation].map(({ path }) => path))
  const own = new Set([CONTRACT.routes.events, CONTRACT.routes.session, CONTRACT.routes.pair, CONTRACT.routes.pairCode])
  const rest = Object.entries(CONTRACT.routes).filter(([name, route]) => !named.has(route) && !own.has(route) && !/external/i.test(name) && !(rooms.startYammy && ['startYammy', 'stopYammy'].includes(name))).map(([, route]) => route)
  const stubs = {
    conversations: saved && {
      create: ({ journal, clock }) => conversationsModule.createConversations({ dir: path.join(dir, 'conversations'), journal, clock, store }),
      routes: (context, service) => conversationsModule.routes(context, service).filter(route => route.method === 'GET' && reads.has(route.path)),
    },
    projects: { create: () => ({ list: async () => PROJECTS }), routes: () => rest.map(route => ({ ...route, handler: note('closed', () => ({ secret: SECRET })) })) },
    rooms: {
      create: () => ({ newConversation: note('newConversation', () => ({ id: 'new', title: '', open: true, root: SECRET })), receive: note('receive', rooms.receive ?? (() => ({ state: 'working', status: 'now', account: SECRET }))) }),
      routes: (context, service) => [
        { ...list, handler: () => PROJECTS.map(project => ({ ...project, state: 'idle', status: '', root: SECRET })) },
        { ...roomFrame, handler: ({ params, body }) => service.receive(params.id, body) },
        { ...newRoomConversation, handler: note('control newConversation') },
        { ...roomProgress, handler: async ({ params }) => (await rooms.progress?.(), { at: 'now', previews: [{ id: 'p', branch: 'feature', url: `https://${params.id}.example`, openedAt: 'now', port: SECRET }], proposals: [{ kind: 'yammy', id: 'yammy:a', title: 'A', secret: SECRET }], running: { count: 1, sessions: [{ kind: 'loop', tag: 'night', secret: SECRET }] }, waiting: { count: 1, parked: [{ id: 'p', text: SECRET }] }, inbox: { decided: 1 }, secret: SECRET }) },
        { ...roomWork, handler: () => ({ at: 'now', secret: SECRET, work: [{ conversation: 'c', title: 'T', finished: 1, total: 2, phase: 'review', startedAt: 'then', tags: [SECRET] }] }) },
        { ...roomExhibits, handler: () => ({
          sketch: { waiting: [{ slug: 's', title: 'S', day: '2026-01-01', pick: 'a', secret: SECRET, options: [{ name: 'a', address: 'https://s.example/a.html', approach: 'plain', secret: SECRET }] }], past: [],
            unsaved: [{ slug: 'u', address: 'https://u.example', day: '2026-01-02', conversation: 'c', port: SECRET }] },
          showcase: { waiting: [{ slug: 'feature', title: 'feature', day: null, single: true, port: SECRET, options: [{ name: 'feature', address: 'https://feature.example' }] }], past: [{ slug: 'v', title: 'V', day: null, chosen: 'a', dropped: false, secret: SECRET }] }, secret: SECRET,
        }) },
        { ...roomReleases, handler: ({ query }) => ({
          record: true, newest: { name: '1.1.0', date: '260102', commit: SECRET }, published: { name: '1.0.0', date: '260101', branch: SECRET }, publishedAt: SECRET, secret: SECRET,
          waiting: [{ task: 'T002', text: 'waits', commit: SECRET }], next: query.get('before'),
          releases: [{ name: '1.1.0', date: '260102', commit: SECRET, entries: [{ task: null, text: 'held', secret: SECRET }] }],
        }) },
      ],
    },
    notices: { create: () => ({}), routes: ({ journal }) => [{ ...notices, handler: () => journal.since(0).filter(({ kind }) => kind === 'notice') }] },
    previews: { create: () => ({}), routes: () => [{ ...previews, handler: () => PROJECTS.map(({ id }) => ({ id: `p-${id}`, project: id, url: `https://${id}.example`, port: SECRET })) }] },
    rights: {
      create: () => ({}),
      routes: () => [{ ...rights, handler: ({ params }) => ({ always: [SECRET], requests: [{ id: 'r', project: params.id, kind: 'other', reason: 'why', state: 'waiting', words: SECRET }] }) }],
    },
    owner: { create: () => ({}), routes: () => [{ method: 'GET', path: CONTRACT.assets.ownerTheme, raw: true, handler: () => ({ type: 'text/css', body: SECRET }) }] },
    external: externalModule,
  }
  // The talk of the Yammy runs, where a test starts one.
  const talk = rooms.startYammy ? { create: () => ({ start: note('startYammy', rooms.startYammy), resume: async () => {} }), routes: () => [{ ...CONTRACT.routes.startYammy, handler: note('control startYammy') },
    { ...CONTRACT.routes.stopYammy, handler: ({ params }) => note('stopYammy', rooms.stopYammy)(params.id) }] } : null
  const server = await createWebServer({
    env, root: dir, instance,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'host-dev-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601', 'publish-external-hostname': HOST, 'publish-external-port': '0', ...settings },
    deps: {
      clock: () => time.now, clientDist: path.join(dir, 'dist'), log: text => logs.push(text),
      loadModule: async specifier => specifier === './web-yammy.mjs' ? talk : stubs[Object.keys(SERVICES).find(name => SERVICES[name] === specifier)] ?? null,
      createDevOwner: async () => ({}),
      createServer: handler => {
        const listener = http.createServer(handler), { listen } = listener
        // A fixed port is recorded and replaced, so no test takes a real one.
        listener.listen = (options, done) => { made.push(options); return listen.call(listener, { ...options, port: 0 }, done) }
        return listener
      },
    },
  })
  t.after(() => server.close())
  const { context } = server
  const open = (method, target, { headers = {}, body, port = context.externalListener.port } = {}) => new Promise((resolve, reject) => {
    const sent = { host: HOST, ...(method === 'GET' ? {} : { origin: ORIGIN }), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }
    for (const name of Object.keys(sent)) if (sent[name] === undefined) delete sent[name]
    http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: sent }, resolve).on('error', reject).end(body === undefined ? undefined : JSON.stringify(body))
  })
  const call = async (...args) => {
    const response = await open(...args)
    let text = ''
    for await (const chunk of response) text += chunk
    return { status: response.statusCode, headers: response.headers, text, json: () => JSON.parse(text) }
  }
  const { external } = context.services
  // Enters a code issued with `scope`. The returned cookie waits until `approve`.
  const enter = async scope => {
    const { code } = await external.issue({ projects: ['a'], lobby: false, minutes: 30, ...scope })
    const entered = await call('POST', '/api/external/enter', { body: { code }, headers: PHONE })
    assert.equal(entered.status, 200)
    const { id } = external.view().request
    const [cookie, mark] = entered.headers['set-cookie'].map(text => text.split(';')[0])
    return { entered, id, headers: { cookie }, mark, approve: () => external.answer(id, true) }
  }
  const session = async scope => {
    const { id, headers, mark, approve } = await enter(scope)
    await approve()
    return { id, headers, mark }
  }
  return { server, context, external, env, time, calls, logs, made, open, call, enter, session }
}

// Reads events until `count` have come.
async function events(response, count) {
  let text = ''
  for await (const chunk of response) {
    text += chunk
    const found = [...text.matchAll(/^id: (\d+)\ndata: (.*)\n\n/gm)]
    if (found.length >= count) return found.map(([, , data]) => JSON.parse(data))
  }
  throw new Error('the stream ended early')
}
const cut = response => new Promise(resolve => { response.on('error', () => {}).on('close', resolve).resume() })

test('prod opens a loopback listener while a host name is set, and dev never does', async t => {
  const on = await start(t, { settings: { 'publish-external-port': '4703' } })
  assert.deepEqual(on.made, [{ host: '127.0.0.1', port: 0 }, { host: '127.0.0.1', port: 4703 }])
  const usual = await start(t, { settings: { 'publish-external-port': undefined } })
  assert.equal(usual.made[1].port, 4603)
  const off = await start(t, { settings: { 'publish-external-hostname': '-' } })
  assert.equal(off.made.length, 1)
  assert.equal(off.context.externalListener.port, null)
  const dev = await start(t, { instance: 'dev' })
  assert.equal(dev.made.length, 1)
  assert.equal(dev.context.externalListener, undefined)

  // The host name is connected and disconnected while the server runs.
  const { context, call, made } = off, { externalListener: listener } = context
  context.settings['publish-external-hostname'] = HOST
  await listener.listen()
  await listener.listen()
  assert.equal(made.length, 2)
  assert.equal((await call('GET', '/')).text, 'index')
  const { port } = listener
  await listener.close()
  assert.equal(listener.port, null)
  await assert.rejects(call('GET', '/', { port }), { code: 'ECONNREFUSED' })
  await listener.listen()
  assert.equal((await call('GET', '/')).text, 'index')
})

test('only the external host name and its own origin are accepted', async t => {
  const { call, context, session } = await start(t)
  const { headers } = await session()
  for (const host of ['127.0.0.1', 'localhost', 'evil.example', `x.${HOST}`, `${HOST}.`, `${HOST}@evil.example`]) {
    assert.equal((await call('GET', '/', { headers: { host } })).status, 403, host)
  }
  assert.equal((await call('GET', '/', { headers: { host: '127.0.0.1', 'x-forwarded-host': HOST } })).status, 403)
  assert.equal((await call('GET', '/', { headers: { host: 'Remote.Example.com' } })).status, 200)
  const send = origin => call('POST', '/api/rooms/a/frame', { headers: { ...headers, origin }, body: { type: 'send', text: 'hi' } })
  for (const origin of [undefined, 'null', `http://${HOST}`, `${ORIGIN}:8443`, 'https://evil.example']) assert.equal((await send(origin)).status, 403, String(origin))
  for (const target of ['/api/external/enter', '/api/external/touch', '/api/external/logout']) {
    assert.equal((await call('POST', target, { headers: { ...headers, origin: undefined } })).status, 403)
  }
  assert.equal((await send(ORIGIN)).status, 200)
  context.settings['publish-external-hostname'] = '-'
  assert.equal((await call('GET', '/')).status, 403)
})

test('before a session only the client files, the session state and the entry answer', async t => {
  const { call, calls, env } = await start(t)
  for (const target of ['/', '/rooms/a']) {
    const page = await call('GET', target)
    assert.deepEqual([page.text, page.headers['cache-control']], ['index', 'no-store'])
  }
  const script = await call('GET', '/assets/a.js')
  assert.equal(script.text, 'script')
  assert.match(script.headers['content-security-policy'], /default-src 'self'/)
  assert.equal((await call('POST', '/')).status, 405)
  const state = await call('GET', '/api/session')
  assert.deepEqual(state.json(), { plane: 'external', state: 'none', reconnect: false, language: await readUiLanguage(), protocol: PROTOCOL })
  assert.equal(state.headers['cache-control'], 'no-store')

  const { externalRoutes: { session, enter, reconnect, ...own } } = CONTRACT
  // A reconnect request needs no session, and without a mark it is refused.
  assert.equal((await call(reconnect.method, reconnect.path)).status, 403)
  assert.equal((await call(reconnect.method, reconnect.path, { headers: { origin: undefined } })).status, 403)
  const targets = [...Object.values(CONTRACT.routes).filter(({ path }) => path !== session.path), ...Object.values(own),
    { method: 'GET', path: '/api' }, { method: 'GET', path: '/api/none' }, { method: 'HEAD', path: session.path }, { method: 'GET', path: enter.path }]
  for (const { method, path: target } of targets) assert.equal((await call(method, target.replace(/:\w+/g, 'a'))).status, 401, `${method} ${target}`)

  // The right local token opens nothing here either.
  const { localToken } = JSON.parse(readFileSync(path.join(env.XDG_STATE_HOME, 'gusta/hyper/server.json'), 'utf8'))
  const closed = [...Object.values(CONTRACT.localRoutes), ...Object.values(CONTRACT.projectRoutes), '/local', '/project', '//local/status', '/%6cocal/status',
    '/manifest.webmanifest', '/%6danifest.webmanifest', '/assets/..%2fmanifest.webmanifest', '//manifest.webmanifest', CONTRACT.assets.ownerTheme]
  for (const target of closed) for (const method of ['GET', 'POST']) for (const origin of [ORIGIN, undefined]) {
    const response = await call(method, target, { headers: { origin, 'x-gusta-local': localToken, 'x-gusta-project': 'x' } })
    assert.equal(response.status, 404, `${method} ${target}`)
    assert.ok(!/manifest|hidden-value/.test(response.text))
  }
  assert.deepEqual(calls, [])
})

test('a right code waits with the confirmation number and becomes active on approval', async t => {
  const { call, enter, external, time } = await start(t)
  assert.equal((await call('POST', '/api/external/enter', { body: { code: '1' } })).status, 400)
  assert.equal((await call('POST', '/api/external/enter', { body: { code: '1'.repeat(5000) } })).status, 413)
  const { entered, headers, approve } = await enter()
  const [cookie, mark, ...more] = entered.headers['set-cookie']
  assert.equal(more.length, 0)
  // The session cookie lives for the session's idle time, so a closed browser keeps it (ARCH-22).
  assert.match(cookie, new RegExp(`^${EXTERNAL_COOKIE}=[\\w-]{43}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * 60}$`))
  // The mark outlasts the longest idle time and the reconnect period after it.
  const [, lifetime] = mark.match(new RegExp(`^${EXTERNAL_MARK_COOKIE}=[\\w-]{43}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=(\\d+)$`))
  assert.ok(lifetime * 1000 > EXTERNAL.reconnectMs + Math.max(...EXTERNAL.lengths) * MINUTE)
  assert.ok(lifetime * 1000 > EXTERNAL.reconnectMs + 24 * 60 * MINUTE)
  const { confirm } = external.view().request
  assert.deepEqual(entered.json(), { confirm, expiresAt: new Date(time.now + EXTERNAL.approvalMs).toISOString() })
  const shown = { plane: 'external', device: 'Chrome on Android', minutes: 30, lobby: false, reconnect: false, projects: [{ id: 'a', name: 'One' }], language: await readUiLanguage(), protocol: PROTOCOL }
  assert.deepEqual((await call('GET', '/api/session', { headers })).json(), { ...shown, state: 'waiting', confirm })
  const early = await call('GET', '/api/rooms', { headers })
  // The cookie of a waiting request stays.
  assert.deepEqual([early.status, early.headers['set-cookie']], [401, undefined])
  await approve()
  const active = await call('GET', '/api/session', { headers })
  // The served client build is told with the session, and not before it (WEB-47).
  assert.deepEqual(active.json(), { ...shown, state: 'active', build: BUILD })
  assert.equal(active.headers['set-cookie'], undefined)

  const all = await enter({ projects: 'all' })
  assert.equal((await call('GET', '/api/session', { headers: all.headers })).json().projects, 'all')
  // Leaving ends the waiting request too.
  assert.equal((await call('POST', '/api/external/logout', { headers: all.headers })).status, 204)
  assert.equal(external.view().request, null)
})

test('the device cookie opens nothing here', async t => {
  const { server, env, call } = await start(t)
  const { code } = await callLocal('/local/pair-code', {}, { env })
  const { host, port } = server.control
  const paired = await call('POST', '/api/pair', { port, headers: { host, origin: undefined }, body: { code } })
  const device = { cookie: paired.headers['set-cookie'].map(text => text.split(';')[0]).join('; ') }
  assert.equal((await call('GET', '/api/rooms', { port, headers: { host, ...device } })).status, 200)
  assert.equal((await call('GET', '/api/rooms', { headers: device })).status, 401)
  const state = await call('GET', '/api/session', { headers: device })
  assert.deepEqual([state.json().state, state.headers['set-cookie']], ['none', undefined])
})

test('an active session reaches the allowed routes of its rooms only, with reduced answers', async t => {
  const { call, calls, context, session } = await start(t)
  const { headers } = await session()
  for (const [id, name] of [['a', 'One'], ['b', 'Two']]) context.journal.append('lobby', 'notice', { kind: 'done', summary: id, at: 'now', project: { id, name }, account: SECRET })
  const get = target => call('GET', target, { headers })
  assert.deepEqual((await get('/api/rooms')).json(), [{ id: 'a', name: 'One', state: 'idle', status: '' }])
  assert.deepEqual((await get('/api/previews')).json(), [{ id: 'p-a', project: 'a', url: 'https://a.example' }])
  assert.deepEqual((await get('/api/notices')).json().map(({ data }) => data), [{ kind: 'done', summary: 'a', at: 'now', project: { id: 'a', name: 'One' }, links: {} }])
  assert.deepEqual((await get('/api/rooms/a/rights')).json(), { requests: [{ id: 'r', project: 'a', kind: 'other', reason: 'why', state: 'waiting' }] })

  const allowed = new Set(['events', 'session', 'rooms', 'roomFrame', 'newRoomConversation', 'startYammy', 'stopYammy', 'notices', 'previews', 'rights', 'roomConversations', 'roomConversation', 'roomProgress', 'roomWork', 'roomExhibits', 'roomReleases', 'theme', 'liveRequests',
    'roomOmakase', 'omakasePicture', 'stopOmakase', 'goOnOmakase', 'takeOmakase'])
  for (const [name, { method, path: target }] of Object.entries(CONTRACT.routes)) {
    const inside = target.replace(/:\w+/g, 'a')
    if (!allowed.has(name)) assert.equal((await call(method, inside, { headers })).status, 404, name)
    if (target.startsWith('/api/rooms/:id')) assert.equal((await call(method, target.replace(':id', 'b').replace(/:\w+/g, 'a'), { headers })).status, 404, name)
  }
  assert.deepEqual(calls, [])
  // An act on an omakase project names no device, by which its service knows an external session (WEB-68).
  const stopped = await call('POST', CONTRACT.routes.stopOmakase.path.replace(':id', 'a'), { headers })
  assert.deepEqual([stopped.status, stopped.text.includes(SECRET), calls.map(([, { params, device }]) => [params, device])], [200, false, [[{ id: 'a' }, undefined]]])
  assert.equal((await call('HEAD', '/api/rooms', { headers })).status, 404)
})

test('a read answers nothing to a session that ended while the project was read', async t => {
  let during
  const { call, external, session, time } = await start(t, { rooms: { progress: () => during?.() } })
  for (const end of [id => external.end(id), () => { time.now += 31 * MINUTE }]) {
    const { id, headers } = await session()
    during = () => end(id)
    const late = await call('GET', '/api/rooms/a/progress', { headers })
    assert.equal(late.status, 401)
    assert.equal(/feature|yammy|night/.test(late.text), false)
  }
})

test('progress, exhibit and release answers are scoped to the rooms of the session and carry named fields only', async t => {
  const { call, session } = await start(t, { saved: { 'room:a': [uuid(1)], 'room:b': [uuid(2)] } })
  const { headers } = await session()
  const get = target => call('GET', target, { headers })
  const progress = await get('/api/rooms/a/progress')
  assert.equal(progress.status, 200)
  assert.deepEqual(progress.json(), { at: 'now', proposals: [{ kind: 'yammy', id: 'yammy:a', title: 'A' }], running: { count: 1, sessions: [{ kind: 'loop', tag: 'night' }] } })
  assert.equal(progress.text.includes(SECRET), false)
  const unknown = await get('/api/unknown')
  const exhibits = await get('/api/rooms/a/exhibits')
  assert.deepEqual([exhibits.status, exhibits.json()], [200, {
    sketch: { waiting: [{ slug: 's', title: 'S', day: '2026-01-01', pick: 'a', options: [{ name: 'a', address: 'https://s.example/a.html', approach: 'plain' }] }], past: [],
      unsaved: [{ slug: 'u', address: 'https://u.example', day: '2026-01-02', conversation: 'c' }] },
    // A branch's working screen stays a showcase of one option outside too.
    showcase: { waiting: [{ slug: 'feature', title: 'feature', day: null, single: true, options: [{ name: 'feature', address: 'https://feature.example' }] }], past: [{ slug: 'v', title: 'V', day: null, chosen: 'a', dropped: false }] },
    frames: [],
  }])
  // Without a connected preview base nothing is framed outside, not the private-network previews either.
  assert.match(exhibits.headers['content-security-policy'], /frame-src 'none'; frame-ancestors 'none'/)
  const work = await get('/api/rooms/a/work')
  assert.deepEqual([work.status, work.json()], [200, { at: 'now', work: [{ conversation: 'c', title: 'T', finished: 1, total: 2, phase: 'review', startedAt: 'then' }] }])
  const releases = await get('/api/rooms/a/releases?before=1.2.0')
  assert.deepEqual([releases.status, releases.json()], [200, {
    record: true, next: '1.2.0', newest: { name: '1.1.0', date: '260102' }, published: { name: '1.0.0', date: '260101' }, waiting: [{ task: 'T002', text: 'waits' }],
    releases: [{ name: '1.1.0', date: '260102', entries: [{ task: null, text: 'held' }] }],
  }])
  for (const target of ['/api/rooms/b/progress', '/api/rooms/b/work', '/api/rooms/b/exhibits', '/api/rooms/b/releases']) {
    const denied = await get(target)
    assert.equal(denied.status, unknown.status)
    assert.deepEqual(denied.json(), unknown.json())
  }
})

test('the pages frame the public preview base alone, in the header and in the exhibits answer alike', async t => {
  const { call, session } = await start(t, { settings: { 'publish-preview-base': 'Preview.Example' } })
  const { headers } = await session()
  const sources = ['https://*.preview.example']
  const exhibits = await call('GET', '/api/rooms/a/exhibits', { headers })
  assert.deepEqual(exhibits.json().frames, sources)
  for (const answer of [exhibits, await call('GET', '/')]) {
    assert.match(answer.headers['content-security-policy'], /; frame-src https:\/\/\*\.preview\.example; frame-ancestors 'none'$/)
  }
  // No other answer names the sources.
  assert.equal((await call('GET', '/api/rooms/a/progress', { headers })).json().frames, undefined)
})

test('a frame is checked before the room receives it, and a command reaches the room as external', async t => {
  const answers = [() => ({ state: 'working', status: 'now', account: SECRET }), () => { throw refusal(409, { state: 'working', status: 's', account: SECRET }) }, () => { throw new Error(SECRET) }]
  const { call, calls, context, session, logs } = await start(t, { rooms: { receive: () => answers.shift()() } })
  const { headers } = await session()
  const send = body => call('POST', '/api/rooms/a/frame', { headers, body })
  for (const body of [{ type: 'models' }, { type: 'send', text: 'hi', access: 'bypass' }, { type: 'send', text: '/config' }, { type: 'decision', id: 'x', approve: true }, undefined]) {
    assert.equal((await send(body)).status, 403)
  }
  assert.deepEqual(calls, [])
  const message = { type: 'send', text: 'hi' }
  assert.deepEqual((await send(message)).json(), { state: 'working', status: 'now' })
  // The room marks the conversation that the message goes into, and itself.
  assert.deepEqual(calls.splice(0), [['receive', 'a', message, { external: true }]])
  const refused = await send(message)
  assert.deepEqual([refused.status, refused.json()], [409, { state: 'working', status: 's', error: 'refused' }])
  const failed = await send(message)
  assert.equal(failed.status, 500)
  assert.ok(!(failed.text + logs.join('')).includes(SECRET))
  calls.length = 0

  assert.deepEqual((await call('POST', '/api/rooms/a/conversation', { headers })).json(), { id: 'new', title: '', open: true })
  assert.deepEqual(calls.splice(0), [['newConversation', 'a', { external: true }]])

  // Only the proposal that the room asks about now can be decided, and a Stop marks nothing.
  answers.push(() => ({}), () => ({}))
  const ask = approval => context.journal.append('room:a', 'frame', { type: 'answer', text: '', approval })
  const decide = id => send({ type: 'decision', id, approve: true })
  ask({ id: 'one', action: 'settings' })
  assert.equal((await decide('one')).status, 403)
  ask({ id: 'two', action: 'reply' })
  assert.equal((await decide('two')).status, 200)
  ask(null)
  assert.equal((await decide('two')).status, 403)
  calls.length = 0
  assert.equal((await send({ type: 'interrupt' })).status, 200)
  assert.deepEqual(calls, [['receive', 'a', { type: 'interrupt' }]])
})

test('the stream replays and sends only what the session may read', { timeout: 10_000 }, async t => {
  const { context: { journal, services }, open, session } = await start(t, { saved: { lobby: [], 'room:a': [], 'room:b': [] } })
  const { headers } = await session()
  const { id: tab } = await services.conversations.create('lobby')
  const write = mark => {
    const text = `${mark}`
    for (const stream of ['lobby', 'room:a']) journal.append(stream, 'frame', { type: 'notice', text: SECRET, private: true })
    for (const stream of ['room:b', 'lobby', 'room:a']) journal.append(stream, 'frame', { type: 'notice', text, account: SECRET }, stream === 'lobby' ? tab : undefined)
    journal.append('system', 'accounts', { signIn: SECRET })
    for (const stream of ['lobby', 'room:a']) journal.append(stream, 'model', { tool: 'claude', model: SECRET })
    journal.append('lobby', 'rooms', { id: 'b', name: 'Two', state: 'idle' })
    return journal.append('lobby', 'rooms', { id: 'a', name: 'One', state: 'idle', root: SECRET })
  }
  const summary = list => list.map(({ stream, kind, data }) => [stream, kind, data.text ?? data.id])
  const of = mark => [['room:a', 'frame', mark], ['lobby', 'rooms', 'a']]
  const from = write('old')
  write('tail')
  for (const [query, last, expected] of [
    ['', undefined, [...of('old'), ...of('tail')]],
    [`after=${from}`, undefined, of('tail')],
    ['', from, of('tail')],
    ['streams=lobby,room:b,system,room:a', from, of('tail')],
    [`after=${from}&streams=room:a,room:b`, undefined, of('tail').slice(0, 1)],
  ]) {
    const response = await open('GET', `/api/events?${query}`, { headers: { ...headers, 'last-event-id': last } })
    assert.equal(response.headers['content-type'], 'text/event-stream')
    const got = await events(response, expected.length)
    assert.deepEqual(summary(got), expected, `${query} ${last}`)
    assert.ok(!JSON.stringify(got).includes(SECRET))
  }

  // Live events pass the same filter. The replay is empty here.
  const live = events(await open('GET', `/api/events?after=${write('gap')}&streams=lobby,room:b,system,room:a`, { headers }), 2)
  write('live')
  const got = await live
  assert.deepEqual(summary(got), of('live'))
  assert.ok(!JSON.stringify(got).includes(SECRET))

  // A session that reads the lobby's conversation gets no private frame there either.
  const reader = await session({ lobby: true })
  const seen = [['lobby', 'frame', 'read'], ...of('read')], last = write('gap')
  const stream = events(await open('GET', `/api/events?after=${last}`, { headers: reader.headers }), 2 * seen.length)
  write('read')
  write('read')
  const read = await stream
  assert.deepEqual(summary(read), [...seen, ...seen])
  assert.ok(!JSON.stringify(read).includes(SECRET))
  assert.equal((await open('GET', '/api/events?after=x', { headers })).statusCode, 400)
})

test('a question that takes several keeps its mark in the replay and live', { timeout: 10_000 }, async t => {
  const { context: { journal }, open, session } = await start(t, { saved: { lobby: [], 'room:a': [] } })
  const { headers } = await session()
  const asked = { type: 'answer', text: 'Which?', choices: ['one', 'two'], several: true, error: false, approval: null }
  const write = () => journal.append('room:a', 'frame', { ...asked, account: SECRET })
  write()
  const [replayed] = await events(await open('GET', '/api/events?', { headers }), 1)
  assert.deepEqual(replayed.data, asked)
  const live = events(await open('GET', `/api/events?after=${replayed.id}`, { headers }), 1)
  write()
  assert.deepEqual((await live)[0].data, asked)
})

test('a session lists, reads and commands every conversation of its rooms', async t => {
  const [first, past, foreign] = [1, 2, 3].map(uuid)
  const { call, calls, context, session } = await start(t, { saved: { lobby: [], 'room:a': [first, past], 'room:b': [foreign] } })
  const { conversations } = context.services
  await conversations.setOpen('room:a', first, true)
  const { headers } = await session()
  const get = target => call('GET', target, { headers })
  const list = await get('/api/rooms/a/conversations')
  assert.deepEqual(list.json().conversations.map(({ id, open }) => [id, open]).sort(), [[first, true], [past, false]])
  assert.deepEqual((await get('/api/rooms/a/conversations?open=1')).json().conversations.map(({ id }) => id), [first])
  const paged = (await get('/api/rooms/a/conversations?limit=1')).json()
  assert.equal(paged.conversations.length, 1)
  assert.ok(paged.next)
  const page = await get(`/api/rooms/a/conversations/${past}`)
  assert.deepEqual(page.json().turns, [{ id: 'turn', request: 'q', answer: `answer ${past}` }])
  assert.ok(!(list.text + page.text).includes(SECRET))
  const unknown = await get('/api/none')
  for (const target of ['/api/rooms/b/conversations', `/api/rooms/b/conversations/${foreign}`, '/api/lobby/conversations', `/api/lobby/conversations/${first}`]) {
    const answer = await get(target)
    assert.deepEqual([answer.status, answer.text], [unknown.status, unknown.text], target)
  }
  assert.equal((await get(`/api/rooms/a/conversations/${foreign}`)).status, 404)

  const send = body => call('POST', '/api/rooms/a/frame', { headers, body })
  for (const conversation of [first, past]) assert.equal((await send({ type: 'send', text: 'hi', conversation })).status, 200)
  // Without an id the one used last is meant, and the room gets it by name.
  assert.equal((await send({ type: 'send', text: 'hi' })).status, 200)
  assert.deepEqual(calls.splice(0), [first, past, first].map(conversation => ['receive', 'a', { type: 'send', text: 'hi', conversation }, { external: true }]))
  for (const conversation of [foreign, uuid(9), 'x', '', 5]) assert.equal((await send({ type: 'send', text: 'hi', conversation })).status, 404, String(conversation))
  assert.equal((await send({ type: 'send', text: 'hi', conversation: null })).status, 403)
  assert.equal((await call('POST', '/api/rooms/b/frame', { headers, body: { type: 'send', text: 'hi', conversation: foreign } })).status, 404)

  // Written by hand: closing a tab, choosing a model and /clear.
  for (const open of [false, true]) assert.equal((await call('POST', `/api/rooms/a/conversations/${first}`, { headers, body: { open } })).status, 404)
  assert.equal((await call('POST', '/api/rooms/a/model', { headers, body: { model: 'm', conversation: first } })).status, 404)
  assert.equal((await send({ type: 'send', text: '/clear', conversation: past })).status, 403)
  assert.deepEqual(calls, [])

  // A proposal belongs to its conversation.
  context.journal.append('room:a', 'frame', { type: 'answer', text: '', approval: { id: 'p', action: 'reply' } }, first)
  context.journal.append('room:a', 'frame', { type: 'answer', text: '', approval: null }, past)
  const decide = conversation => send({ type: 'decision', id: 'p', approve: true, conversation })
  assert.equal((await decide(past)).status, 403)
  assert.equal((await decide(first)).status, 200)
})

test('a reader of the lobby gets its open conversations and nothing of a closed one', { timeout: 10_000 }, async t => {
  const [kept, closing, past] = [1, 2, 3].map(uuid)
  const { call, context, open, session } = await start(t, { saved: { lobby: [kept, closing, past], 'room:a': [], 'room:b': [] } })
  const { journal, services: { conversations } } = context
  for (const id of [kept, closing]) await conversations.setOpen('lobby', id, true)
  const say = (id, text) => journal.append('lobby', 'frame', { type: 'notice', text }, id)
  const { headers } = await session({ lobby: true })
  const get = target => call('GET', target, { headers })
  const listed = async query => (await get(`/api/lobby/conversations${query}`)).json().conversations.map(({ id }) => id)
  // The query cannot ask for the closed ones.
  for (const query of ['', '?open=0', '?limit=100&open=']) assert.deepEqual(await listed(query), [kept, closing])
  const unknown = await get(`/api/lobby/conversations/${uuid(9)}`), closed = await get(`/api/lobby/conversations/${past}`)
  assert.equal(closed.status, 404)
  assert.equal(closed.text, unknown.text)
  assert.equal((await get(`/api/lobby/conversations/${closing}`)).status, 200)

  const texts = list => list.filter(({ kind }) => kind === 'frame').map(({ data }) => data.text)
  const from = journal.append('lobby', 'rooms', null)
  say(past, 'never')
  say(closing, 'before')
  const response = await open('GET', `/api/events?after=${from}&streams=lobby`, { headers })
  const live = events(response, 3)
  const gone = new Promise(resolve => journal.subscribe(({ kind, data }) => { if (kind === 'conversations' && data.id === closing && !data.open) resolve() }))
  await conversations.setOpen('lobby', closing, false)
  await gone
  // One that is closed already tells nothing more.
  journal.append('lobby', 'conversations', { id: closing, title: SECRET, open: false }, closing)
  say(closing, 'after')
  say(kept, 'kept')
  const got = await live
  assert.deepEqual(texts(got), ['before', 'kept'])
  // The page learns that the tab closed, so it reads the list again. Nothing else of it is told.
  assert.deepEqual(got.filter(({ kind }) => kind === 'conversations').map(({ data }) => data), [{ id: closing, open: false }])
  assert.equal(got.length, 3)
  // Nor in a replay, by id or in the list.
  assert.deepEqual(texts(await events(await open('GET', `/api/events?after=${from}&streams=lobby`, { headers }), 1)), ['kept'])
  assert.equal((await get(`/api/lobby/conversations/${closing}`)).status, 404)
  assert.deepEqual(await listed(''), [kept])
  // The lobby takes nothing.
  for (const target of ['/api/lobby/frame', '/api/lobby/conversation', `/api/lobby/conversations/${kept}`]) {
    assert.equal((await call('POST', target, { headers, body: { type: 'send', text: 'hi', open: false } })).status, 404, target)
  }
})

test('every end of a session cuts its stream and clears its cookie, and stops no work', { timeout: 10_000 }, async t => {
  const { call, calls, external, open, session, time } = await start(t)
  const ends = {
    idle: () => { time.now += 30 * MINUTE },
    'log-out': () => call('POST', '/api/external/logout', { headers: current.headers }),
    device: () => external.end(current.id),
    all: () => external.endAll(),
  }
  let current
  for (const [name, end] of Object.entries(ends)) {
    current = await session()
    const other = name === 'log-out' || name === 'device' ? await session() : null
    const stream = await open('GET', '/api/events', { headers: current.headers })
    const closed = cut(stream)
    await end()
    // A timer finds the end by itself; with a stub clock any call does.
    external.view()
    await closed
    const next = await call('GET', '/api/rooms', { headers: current.headers })
    assert.equal(next.status, 401, name)
    assert.deepEqual(next.headers['set-cookie'], [`${EXTERNAL_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`])
    assert.equal((await call('GET', '/api/session', { headers: current.headers })).json().state, 'none')
    if (other) assert.equal((await call('GET', '/api/rooms', { headers: other.headers })).status, 200)
  }
  assert.deepEqual(calls, [])
})

test('a session that ends while a body arrives sends nothing to the room', { timeout: 10_000 }, async t => {
  const { calls, context, external, session } = await start(t)
  const { id, headers } = await session()
  const status = await new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port: context.externalListener.port, method: 'POST', path: '/api/rooms/a/frame', agent: false,
      headers: { ...headers, host: HOST, origin: ORIGIN, 'content-type': 'application/json', expect: '100-continue' },
    }, response => resolve(response.resume().statusCode)).on('error', reject)
    // The server has the request now and waits for its body.
    request.on('continue', () => {
      external.end(id)
      request.end(JSON.stringify({ type: 'send', text: 'hi' }))
    }).flushHeaders()
  })
  assert.equal(status, 401)
  assert.deepEqual(calls, [])
})

test('only an action of the owner starts the idle time again', { timeout: 10_000 }, async t => {
  const { call, open, session, time } = await start(t)
  // Asks once near the end of the idle time and says whether the session outlives it.
  const outlives = async (method, target, body) => {
    const { headers } = await session()
    time.now += 30 * MINUTE - 1000
    const response = await open(method, target, { headers, body })
    assert.ok(response.statusCode < 300, target)
    response.destroy()
    time.now += 2000
    return (await call('GET', '/api/session', { headers })).json().state === 'active'
  }
  for (const [method, target, body] of [
    ['POST', '/api/external/touch'], ['POST', '/api/rooms/a/frame', { type: 'send', text: 'hi' }], ['POST', '/api/rooms/a/frame', { type: 'interrupt' }],
    ['POST', '/api/rooms/a/conversation'],
  ]) assert.equal(await outlives(method, target, body), true, target)
  for (const [method, target, body] of [
    ['GET', '/api/events'], ['GET', '/api/session'], ['GET', '/api/rooms'], ['GET', '/api/notices'], ['GET', '/api/previews'], ['GET', '/api/rooms/a/rights'],
    ['POST', '/api/rooms/a/frame', { type: 'runStatus' }],
  ]) assert.equal(await outlives(method, target, body), false, target)
  const { headers } = await session()
  time.now += 30 * MINUTE - 1000
  assert.equal((await call('POST', '/api/rooms/a/frame', { headers, body: { type: 'models' } })).status, 403)
  time.now += 2000
  assert.equal((await call('GET', '/api/session', { headers })).json().state, 'none')
})

test('a device whose session ended by its idle time reconnects with its mark alone', { timeout: 10_000 }, async t => {
  const { call, calls, external, session, time } = await start(t)
  const { reconnect, logout, touch } = CONTRACT.externalRoutes
  const cleared = name => `${name}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
  const ask = cookie => call(reconnect.method, reconnect.path, { headers: { cookie } })
  const valueOf = text => text.split(';')[0]

  const old = await session()
  const both = `${old.headers.cookie}; ${old.mark}`
  // The owner's action sets the mark again with a whole lifetime. A reconnect request during the session is refused and keeps it.
  const touched = await call(touch.method, touch.path, { headers: { cookie: both } })
  assert.deepEqual([touched.status, touched.headers['set-cookie'].map(valueOf)], [204, [old.headers.cookie, old.mark]])
  // The session cookie comes again with the same value and a whole idle time.
  assert.equal(touched.headers['set-cookie'][0], `${old.headers.cookie}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * 60}`)
  const none = await call(touch.method, touch.path, { headers: { cookie: old.mark } })
  assert.deepEqual([none.status, none.headers['set-cookie']], [401, undefined])
  const early = await ask(both)
  assert.deepEqual([early.status, early.headers['set-cookie']], [403, undefined])
  const refusal = early.json()

  time.now += 30 * MINUTE
  const ended = await call('GET', '/api/session', { headers: { cookie: both } })
  assert.deepEqual([ended.json().state, ended.json().reconnect], ['none', true])
  assert.deepEqual(Object.keys(ended.json()).sort(), ['language', 'plane', 'protocol', 'reconnect', 'state'])
  assert.deepEqual(ended.headers['set-cookie'], [cleared(EXTERNAL_COOKIE)])
  // A request from another site, and one with a mark that never was, start nothing.
  assert.equal((await call(reconnect.method, reconnect.path, { headers: { cookie: old.mark, origin: 'https://other.example' } })).status, 403)
  const unknown = await ask(`${EXTERNAL_MARK_COOKIE}=${'x'.repeat(43)}`)
  assert.deepEqual([unknown.status, unknown.json(), unknown.headers['set-cookie']], [403, refusal, [cleared(EXTERNAL_MARK_COOKIE)]])
  assert.deepEqual(external.view().reconnects, [])

  const asked = await ask(old.mark)
  assert.equal(asked.status, 200)
  const [waiting] = external.view().reconnects
  assert.deepEqual(asked.json(), { confirm: waiting.confirm, expiresAt: waiting.expiresAt })
  const [cookie, mark] = asked.headers['set-cookie'].map(valueOf)
  assert.ok(asked.headers['set-cookie'][0].endsWith(`; Max-Age=${30 * 60}`))
  assert.ok(cookie.startsWith(`${EXTERNAL_COOKIE}=`) && mark.startsWith(`${EXTERNAL_MARK_COOKIE}=`) && mark !== old.mark)
  const headers = { cookie: `${cookie}; ${mark}` }
  assert.equal((await call('GET', '/api/session', { headers })).json().confirm, waiting.confirm)
  assert.equal((await call('GET', '/api/rooms', { headers })).status, 401)
  await external.answer(waiting.id, true)
  assert.equal((await call('GET', '/api/session', { headers })).json().state, 'active')
  assert.deepEqual((await call('GET', '/api/rooms', { headers })).json().map(({ id }) => id), ['a'])
  // The earlier cookie and mark open nothing, and the same refusal answers them.
  const stale = await ask(both)
  assert.deepEqual([stale.status, stale.json(), stale.headers['set-cookie']], [403, refusal, [cleared(EXTERNAL_MARK_COOKIE)]])

  // Log-out with the mark alone ends the right and clears both cookies.
  time.now += 30 * MINUTE
  assert.equal(external.view().rights.length, 1)
  const out = await call(logout.method, logout.path, { headers: { cookie: mark } })
  assert.deepEqual([out.status, out.headers['set-cookie']], [204, [cleared(EXTERNAL_COOKIE), cleared(EXTERNAL_MARK_COOKIE)]])
  assert.deepEqual(external.view().rights, [])
  assert.equal((await call(logout.method, logout.path, { headers: { cookie: mark } })).status, 401)
  assert.deepEqual(calls, [])
})

test('a session starts a Yammy run in a room of its scope, and one without the room is refused', async t => {
  const conversation = { id: uuid(9), title: '', state: 'working', status: '', open: true, at: 'T', result: null, mark: 'yammy', root: SECRET }
  const answers = [() => ({ conversation, turns: [], next: null, at: 4, standing: [], frames: [], secret: SECRET }),
    () => { throw refusal(409, { reason: 'working', conversation: uuid(9), account: SECRET }) }]
  const { call, calls, session } = await start(t, { saved: { 'room:a': [uuid(1)], 'room:b': [uuid(2)] }, rooms: { startYammy: () => answers.shift()() } })
  const { headers } = await session()
  const body = { hours: 2, level: 'ux', text: 'speed' }
  const ask = id => call('POST', `/api/rooms/${id}/yammy`, { headers, body })
  assert.equal((await ask('b')).status, 404)
  assert.deepEqual(calls, [])
  const { root: _, ...shown } = conversation
  const begun = await ask('a')
  assert.deepEqual([begun.status, begun.json().conversation], [200, shown])
  assert.ok(!begun.text.includes(SECRET))
  // As external, so that the conversation and the room are marked (WEB-33).
  assert.deepEqual(calls.splice(0), [['startYammy', 'a', body, { external: true }]])
  const refused = await ask('a')
  assert.deepEqual([refused.status, refused.json()], [409, { reason: 'working', conversation: uuid(9), error: 'refused' }])
})

test('a session stops the Yammy run of a room in its scope and gets the state of the room alone', async t => {
  const answers = [() => ({ state: 'idle', status: '', yammy: null, account: SECRET }), () => { throw refusal(409, { state: 'idle', status: '', yammy: null, reason: 'no-run', account: SECRET }) }]
  const { call, calls, session } = await start(t, { saved: { 'room:a': [uuid(1)] }, rooms: { startYammy: () => {}, stopYammy: () => answers.shift()() } })
  const { headers } = await session(), ask = id => call('POST', `/api/rooms/${id}/yammy/stop`, { headers })
  assert.equal((await ask('b')).status, 404)
  assert.deepEqual(calls, [])
  const ended = await ask('a'), refused = await ask('a')
  assert.deepEqual([ended.status, ended.json()], [200, { state: 'idle', status: '', yammy: null }])
  assert.deepEqual([refused.status, refused.json()], [409, { state: 'idle', status: '', reason: 'no-run', error: 'refused' }])
  assert.deepEqual(calls, [['stopYammy', 'a'], ['stopYammy', 'a']])
})

test('a session of 24 hours keeps its cookie for 24 hours of idle time and ends on the server then', async t => {
  const { call, enter, external, time } = await start(t)
  const { touch } = CONTRACT.externalRoutes
  const DAY = 24 * 60
  const { entered, headers, approve } = await enter({ minutes: DAY })
  await approve()
  assert.ok(entered.headers['set-cookie'][0].endsWith(`; Max-Age=${DAY * 60}`))
  time.now += DAY * MINUTE - 1
  const touched = await call(touch.method, touch.path, { headers })
  assert.deepEqual([touched.status, touched.headers['set-cookie']], [204, [`${headers.cookie}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAY * 60}`]])
  time.now += DAY * MINUTE - 1
  assert.equal((await call('GET', '/api/session', { headers })).json().state, 'active')
  // The cookie's lifetime decides nothing: the server's record ended, so the cookie that still arrives is cleared.
  time.now += 1
  const ended = await call('GET', '/api/session', { headers })
  assert.deepEqual([ended.json().state, ended.headers['set-cookie']], ['none', [`${EXTERNAL_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`]])
  assert.equal((await call(touch.method, touch.path, { headers })).status, 401)
  assert.deepEqual(external.view().sessions, [])
})
