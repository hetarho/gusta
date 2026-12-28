import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import { CONTRACT, hyperStateDir, ownerDir, serverFile, SERVICES } from '../src/hyper-contract.mjs'
import { DEV_ROUTES, DEV_SERVICES, forwardDevRead, PROTOCOL, SUPPORTED_PROTOCOLS } from '../src/hyper-dev.mjs'
import { CATALOG } from '../src/hyper-screens.mjs'
import { createHyperServer, serveCLI } from '../src/hyper-server.mjs'
import * as themeModule from '../src/hyper-theme.mjs'

// These listeners exercise the request handler in process; they never open a socket.
class Reply extends Writable {
  constructor() { super(); this.headers = {}; this.parts = []; this.headersSent = false }
  setHeader(name, value) { this.headers[name.toLowerCase()] = value }
  writeHead(status, headers = {}) { this.statusCode = status; this.headersSent = true; for (const [k, v] of Object.entries(headers)) this.setHeader(k, v) }
  _write(chunk, _encoding, done) { this.parts.push(Buffer.from(chunk)); done() }
  text() { return Buffer.concat(this.parts).toString() }
  json() { return JSON.parse(this.text()) }
}

function listeners() {
  const made = []
  const createServer = handler => {
    const server = new EventEmitter()
    server.listen = (address, done) => { server.bound = address; server.listening = true; queueMicrotask(done) }
    server.address = () => ({ address: server.bound.host, port: server.bound.port })
    server.close = done => { server.listening = false; queueMicrotask(done) }
    server.closeAllConnections = () => {}
    server.call = (method, url, { headers = {}, body } = {}) => {
      const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
      Object.assign(request, { method, url, headers: { host: 'phone.example:4602', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } })
      const response = new Reply()
      const finished = new Promise((resolve, reject) => response.once('finish', () => resolve(response)).once('error', reject))
      handler(request, response)
      return finished
    }
    made.push(server)
    return server
  }
  return { createServer, made }
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-dev-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = { XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state') }
  const owner = ownerDir(env)
  for (const dir of ['screens', 'memory', 'procedures', '.git/refs/gusta']) await mkdir(path.join(owner, dir), { recursive: true })
  await writeFile(path.join(owner, '.git/refs/gusta/prod'), `${'a'.repeat(40)}\n`)
  await writeFile(path.join(owner, 'theme.json'), JSON.stringify({ format: 1, values: { 'color-canvas': '#123' } }))
  await writeFile(path.join(owner, 'additions.json'), JSON.stringify({ format: 1, additions: [] }))
  const screen = { format: 1, catalog: CATALOG.catalog, id: 'sample', title: 'Sample', parts: [{ id: 'root', part: 'text', text: 'Hello' }] }
  await writeFile(path.join(owner, 'screens/sample.json'), JSON.stringify(screen))
  await writeFile(path.join(owner, 'screens/broken.json'), JSON.stringify({ ...screen, id: 'broken', parts: [{ id: 'root', part: 'missing' }] }))
  const settings = { 'web-bind': '127.0.0.1', 'web-port': '4600', 'host-dev-port': '4602', 'publish-preview-port': '4601', 'web-hostnames': 'phone.example' }
  return { root, env, owner, settings }
}

test('dev serves working-tree data, shares prod devices, forwards reads and refuses every other route', async t => {
  const f = await fixture(t), prodListeners = listeners(), devListeners = listeners()
  // Each instance serves a client of its own, and names that one.
  const dist = async name => {
    const dir = path.join(f.root, name)
    await mkdir(dir)
    await writeFile(path.join(dir, 'build.json'), JSON.stringify({ build: `gusta 1.2.0 ${name}` }))
    return dir
  }
  const data = { rooms: [{ id: 'one', name: 'One', state: 'idle' }], report: { name: 'note', text: 'history' }, model: { tool: 'claude', model: 'opus', models: ['opus'] } }
  const prod = await createHyperServer({ ...f, deps: { clientDist: await dist('prod'), createServer: prodListeners.createServer, loadModule: async specifier => specifier === SERVICES.theme ? themeModule : specifier === SERVICES.rooms ? {
    create: () => ({}), routes: () => [
      { ...CONTRACT.routes.rooms, handler: () => data.rooms },
      { ...CONTRACT.routes.report, handler: () => data.report },
      ...['lobbyModel', 'roomModel'].map(name => ({ ...CONTRACT.routes[name], handler: () => data.model })),
      ...['lobbyConversations', 'lobbyConversation', 'roomConversations', 'roomConversation'].map(name => ({ ...CONTRACT.routes[name], handler: ({ query }) => ({ name, before: query.get('before') }) })),
      ...['openLobbyConversation', 'openRoomConversation'].map(name => ({ ...CONTRACT.routes[name], handler: () => assert.fail('dev opens and closes no tab') })),
      ...['chooseLobbyModel', 'chooseRoomModel'].map(name => ({ ...CONTRACT.routes[name], handler: () => assert.fail('dev changes no choice') })),
    ],
  } : null } })
  t.after(() => prod.close())
  const record = JSON.parse(await readFile(serverFile(f.env), 'utf8'))
  assert.equal(record.protocol, PROTOCOL)
  const prodCall = prodListeners.made[0].call
  const code = (await prodCall('POST', CONTRACT.localRoutes.pairCode, { headers: { 'x-gusta-local': record.localToken }, body: {} })).json().code
  const pair = await prodCall('POST', CONTRACT.routes.pair.path, { body: { code } })
  const cookie = pair.headers['set-cookie'].map(text => text.split(';')[0]).join('; ')
  const beforeDevices = await readFile(path.join(hyperStateDir(f.env), 'devices.json'), 'utf8')
  const forwarded = []
  const prodRequest = (options, callback) => {
    const request = new EventEmitter()
    request.destroy = () => {}
    request.end = async () => {
      forwarded.push(options)
      const response = await prodCall(options.method, options.path, { headers: options.headers })
      const incoming = Readable.from([response.text()])
      incoming.statusCode = response.statusCode
      incoming.headers = response.headers
      callback(incoming)
    }
    return request
  }
  const dev = await createHyperServer({ ...f, env: { ...f.env, GUSTA_HOST_INSTANCE: 'dev' }, deps: {
    clientDist: await dist('dev'), createServer: devListeners.createServer, prodRequest, loadModule: async () => assert.fail('dev must not create a service'),
  } })
  t.after(() => dev.close())
  const call = devListeners.made[0].call
  assert.equal(JSON.parse(await readFile(path.join(hyperStateDir(f.env), 'server-dev.json'), 'utf8')).protocol, PROTOCOL)
  assert.deepEqual(dev.control, { host: '127.0.0.1', port: 4602 })
  assert.equal(dev.context.instance, 'dev')
  assert.equal(dev.context.journal, undefined)
  assert.deepEqual(Object.keys(DEV_SERVICES), Object.keys(SERVICES))
  assert.deepEqual((await prodCall('GET', '/api/session', { headers: { cookie } })).json(), { plane: 'control', paired: true, language: 'en', instance: 'prod', protocol: PROTOCOL, build: 'gusta 1.2.0 prod' })
  assert.deepEqual((await call('GET', '/api/session', { headers: { cookie } })).json(), { plane: 'control', paired: true, language: 'en', instance: 'dev', protocol: PROTOCOL, build: 'gusta 1.2.0 dev' })
  assert.equal((await call('GET', '/api/session', { headers: { cookie } })).headers['set-cookie'], undefined)
  assert.equal((await call('GET', '/owner/theme.css')).text(), ':root {\n  --color-canvas: #123;\n}\n')
  const screens = (await call('GET', '/api/owner/screens', { headers: { cookie } })).json()
  assert.deepEqual(screens.screens.map(screen => screen.id), ['sample'])
  assert.deepEqual(screens.skipped.map(screen => screen.id), ['broken'])
  assert.deepEqual((await call('GET', '/api/rooms', { headers: { cookie } })).json(), data.rooms)
  assert.deepEqual((await call('GET', '/api/rooms/one/reports/note', { headers: { cookie } })).json(), data.report)
  for (const url of ['/api/lobby/model', '/api/rooms/one/model']) {
    assert.deepEqual((await call('GET', url, { headers: { cookie } })).json(), data.model)
    assert.equal((await call('POST', url, { headers: { cookie }, body: { tool: 'claude', model: null } })).statusCode, 409)
  }
  for (const [url, name] of [['/api/lobby/conversations', 'lobbyConversation'], ['/api/rooms/one/conversations', 'roomConversation']]) {
    assert.deepEqual((await call('GET', `${url}?before=x`, { headers: { cookie } })).json(), { name: `${name}s`, before: 'x' })
    assert.deepEqual((await call('GET', `${url}/two?before=y`, { headers: { cookie } })).json(), { name, before: 'y' })
    assert.equal((await call('POST', `${url}/two`, { headers: { cookie }, body: { open: false } })).statusCode, 409)
  }
  const { theme, chooseTheme } = CONTRACT.routes
  const readTheme = async () => (await call(theme.method, theme.path, { headers: { cookie } })).json()
  assert.deepEqual(await readTheme(), { theme: 'walnut' })
  assert.equal((await prodCall(chooseTheme.method, chooseTheme.path, { headers: { cookie }, body: { theme: 'forest' } })).statusCode, 200)
  assert.equal((await call(chooseTheme.method, chooseTheme.path, { headers: { cookie }, body: { theme: 'ebony' } })).statusCode, 409)
  assert.deepEqual(await readTheme(), { theme: 'forest' }, 'dev reads the present choice of prod and does not change it')
  assert.ok(forwarded.every(request => request.method === 'GET' && request.headers.cookie === cookie))
  const unsupported = Math.max(...SUPPORTED_PROTOCOLS) + 1
  for (const protocol of [unsupported, undefined, '1']) {
    await writeFile(serverFile(f.env), JSON.stringify({ ...record, protocol }))
    const count = forwarded.length
    for (const url of ['/api/rooms', '/api/events']) {
      const response = await call('GET', url, { headers: { cookie } })
      assert.equal(response.statusCode, 409)
      assert.match(response.json().error, new RegExp(`Production protocol ${protocol === unsupported ? unsupported : 'unknown'}.*dev protocol ${PROTOCOL}`))
    }
    assert.equal(forwarded.length, count, 'an incompatible prod received no request')
    assert.equal((await call('GET', '/api/session', { headers: { cookie } })).json().protocol, PROTOCOL)
  }
  await writeFile(serverFile(f.env), JSON.stringify(record))
  for (const [name, route] of Object.entries(CONTRACT.routes)) {
    if (DEV_ROUTES[name]) continue
    const url = route.path.replaceAll(/:[^/]+/g, 'one')
    const response = await call(route.method, url, { headers: { cookie }, ...(route.method === 'GET' ? {} : { body: {} }) })
    assert.equal(response.statusCode, 409, name)
    assert.match(response.json().error, /view-only/, name)
  }
  // Dev holds no product and does not show prod's as its own (ARCH-32).
  const live = Object.entries(CONTRACT.routes).filter(([, { path }]) => path.startsWith('/api/rooms/:id/live')), before = forwarded.length
  assert.equal(live.length, 15)
  for (const [name, route] of live) {
    const response = await call(route.method, route.path.replaceAll(/:[^/]+/g, 'one'), { headers: { cookie }, ...(route.method === 'GET' ? {} : { body: {} }) })
    const { hosting, state, reason, error } = response.json()
    if (name === 'live') assert.deepEqual([response.statusCode, hosting, state], [200, false, 'not set up'])
    else assert.equal(response.statusCode, 409, name)
    assert.match(name === 'live' ? reason : error, /^Nothing is hosted here/, name)
  }
  assert.equal((await call('GET', '/api/rooms/one/live')).statusCode, 401)
  assert.equal(forwarded.length, before, 'prod is not asked')
  for (const name of ['push', 'subscribePush', 'unsubscribePush']) assert.ok(CONTRACT.routes[name] && !DEV_ROUTES[name], name)
  await assert.rejects(readFile(path.join(hyperStateDir(f.env), 'push.json')), { code: 'ENOENT' })
  for (const url of ['/local/status', '/project/rights', '/api/unknown']) assert.equal((await call('GET', url, { headers: { cookie } })).statusCode, 409)
  assert.equal((await call('GET', '/api/rooms')).statusCode, 401)
  assert.equal((await call('GET', '/api/session', { headers: { host: 'other.example' } })).statusCode, 403)
  assert.equal((await call('POST', '/api/rooms/one/frame', { headers: { cookie, origin: 'https://other.example' }, body: {} })).statusCode, 403)
  assert.equal(await readFile(path.join(hyperStateDir(f.env), 'devices.json'), 'utf8'), beforeDevices)
  await assert.rejects(readFile(path.join(hyperStateDir(f.env), 'owner-skipped.json')), { code: 'ENOENT' })
  assert.deepEqual(prod.context.journal.since(0).map(({ kind, data }) => ({ kind, data })), [{ kind: 'theme', data: { theme: 'forest' } }], 'dev adds no event')
  assert.deepEqual(JSON.parse(await readFile(serverFile(f.env), 'utf8')), record)
  await dev.close()
  assert.equal(prodListeners.made[0].listening, true)
  assert.equal((await prodCall('GET', '/api/rooms', { headers: { cookie } })).statusCode, 200)
})

test('the event relay preserves reconnect information and disconnects its upstream', async () => {
  const response = new Reply(), incoming = new Readable({ read() {} })
  incoming.statusCode = 200
  incoming.headers = { 'content-type': 'text/event-stream' }
  let options, destroyed = false
  const upstream = new EventEmitter()
  upstream.end = () => queueMicrotask(() => callback(incoming))
  upstream.destroy = () => { destroyed = true; incoming.destroy() }
  let callback
  const request = (sent, onResponse) => { options = sent; callback = onResponse; return upstream }
  await forwardDevRead({ url: '/api/events?after=7', headers: { host: 'phone.example:4602', cookie: 'paired=1', 'last-event-id': '8', 'x-gusta-local': 'never-forward' } }, response, {
    env: {}, request, readFile: async () => JSON.stringify({ protocol: PROTOCOL, control: { host: '127.0.0.1', port: 4600 } }),
  })
  assert.deepEqual(options.headers, { host: 'phone.example:4602', cookie: 'paired=1', 'last-event-id': '8' })
  incoming.push('id: 9\ndata: {"kind":"frame"}\n\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.match(response.text(), /id: 9/)
  response.destroy()
  await new Promise(resolve => response.once('close', resolve))
  assert.equal(destroyed, true)
})

test('a non-loopback dev bind also has a loopback target for private HTTPS', async t => {
  const f = await fixture(t), fake = listeners()
  const server = await createHyperServer({ ...f, instance: 'dev', settings: { ...f.settings, 'web-bind': '192.0.2.1' }, deps: { createServer: fake.createServer } })
  t.after(() => server.close())
  assert.deepEqual(fake.made.map(listener => listener.bound), [{ host: '192.0.2.1', port: 4602 }, { host: '127.0.0.1', port: 4602 }])
})

test('dev serve CLI selects the instance and configures private HTTPS without touching prod', async t => {
  const f = await fixture(t), fake = listeners(), calls = []
  const deps = { env: f.env, createServer: fake.createServer, readGlobalSettings: async () => null,
    serveHttps: async args => { calls.push(args); return { state: 'serving' } },
    loadModule: async () => assert.fail('dev must not create a service'),
    waitForStop: async () => {}, write: () => {}, exit: code => assert.equal(code, 0),
  }
  await serveCLI('serve', ['--instance', 'dev'], deps)
  assert.deepEqual(calls, [{ port: 4602, httpsPort: 4602 }])
  assert.equal(fake.made[0].listening, false)
  await assert.rejects(readFile(serverFile(f.env)), { code: 'ENOENT' })
  await assert.rejects(serveCLI('serve', ['--instance', 'unknown'], deps), /--instance prod\|dev/)
})
