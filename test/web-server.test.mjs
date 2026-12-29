import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { callLocal } from '../src/web-cli.mjs'
import { CONTRACT, serverFile, SERVICES } from '../src/web-contract.mjs'
import { createConversations, routes as conversationRoutes } from '../src/web-conversations.mjs'
import * as externalModule from '../src/publish-external.mjs'
import { pairingCLI } from '../src/web-pairing.mjs'
import { createPreviewServer } from '../src/publish-preview-server.mjs'
import { transactionFile } from '../src/host-promote.mjs'
import * as ownerView from '../src/web-owner-view.mjs'
import { createWebServer, frameSources, securityHeaders, SERVER } from '../src/web-server.mjs'
import { PROTOCOL } from '../src/host-dev.mjs'

const refusal = (statusCode, data) => Object.assign(new Error('refused'), { statusCode, data })

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-server-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// `services` maps a SERVICES name to a fake module. No real service module is loaded.
async function start(t, { dir = folder(t), settings, services = {}, deps, instance } = {}) {
  const env = { XDG_STATE_HOME: dir }
  const logs = []
  const server = await createWebServer({
    env, root: dir, instance,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601', ...settings },
    deps: {
      loadModule: async specifier => services[Object.keys(SERVICES).find(name => SERVICES[name] === specifier)] ?? null,
      clientDist: path.join(dir, 'dist'), log: text => logs.push(text), ...deps,
    },
  })
  t.after(() => server.close())
  const recorded = () => JSON.parse(readFileSync(serverFile(env), 'utf8'))
  // node:http, because fetch does not let a caller choose Host.
  const open = (method, target, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
    http.request({ ...server.control, method, path: target, agent: false, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, resolve)
      .on('error', reject).end(body === undefined || typeof body === 'string' ? body : JSON.stringify(body))
  })
  const call = async (...args) => {
    const response = await open(...args)
    let text = ''
    for await (const chunk of response) text += chunk
    return { status: response.statusCode, headers: response.headers, text, json: () => JSON.parse(text) }
  }
  const pair = async () => {
    const { code } = await callLocal('/local/pair-code', {}, { env })
    const response = await call('POST', '/api/pair', { body: { code } })
    assert.equal(response.status, 200)
    return { cookie: response.headers['set-cookie'][0].split(';')[0] }
  }
  return { server, env, dir, logs, recorded, open, call, pair }
}

// Reads a stream until it holds `count` events.
async function events(response, count) {
  let text = ''
  for await (const chunk of response) {
    text += chunk
    const found = [...text.matchAll(/^id: (\d+)\ndata: (.*)\n\n/gm)]
    if (found.length >= count) return found.map(([, id, data]) => ({ id: Number(id), event: JSON.parse(data) }))
  }
  throw new Error('the stream ended early')
}

test('an unpaired device gets 401 from every route but session and pair', async t => {
  let calls = 0
  const { events, session, pair: pairRoute, ...rest } = CONTRACT.routes
  const projects = { create: () => ({}), routes: () => Object.values(rest).filter(route => route !== CONTRACT.routes.pairCode).map(route => ({ ...route, handler: () => { calls++; return { secret: true } } })) }
  const { call, pair } = await start(t, { services: { projects } })
  for (const { method, path: route } of [...Object.values(rest), events, { method: 'GET', path: '/api/none' }, { method: 'GET', path: '/api' }, { method: 'HEAD', path: session.path }]) {
    const response = await call(method, route.replace(':id', 'x'))
    assert.equal(response.status, 401, `${method} ${route}`)
    assert.ok(!response.text.includes('secret'))
  }
  assert.equal(calls, 0)
  assert.deepEqual((await call('GET', session.path)).json(), { plane: 'control', paired: false, language: 'en', instance: 'prod', protocol: PROTOCOL })
  assert.equal((await call(pairRoute.method, pairRoute.path, { body: { code: '000000' } })).status, 403)

  const headers = await pair()
  assert.deepEqual((await call('GET', '/api/rooms', { headers })).json(), { secret: true })
  assert.equal((await call('GET', session.path, { headers })).json().paired, true)
  assert.equal((await call('GET', '/api/none', { headers })).status, 404)
  assert.equal((await call('DELETE', '/api/rooms', { headers })).status, 405)
})

test('handlers get decoded input, and their refusals and failures answer as the contract says', async t => {
  const rooms = {
    create: ({ services }) => ({ first: services.projects }),
    routes: (context, service) => [
      { ...CONTRACT.routes.roomFrame, handler: ({ params, query, body }) => {
        if (body?.refuse) throw refusal(409, { state: 'working' })
        if (body?.fail) throw new Error('body text')
        return { params, q: query.get('q'), body: body ?? null, first: service.first }
      } },
      { ...CONTRACT.routes.rooms, handler: () => undefined },
    ],
  }
  const { call, pair, logs } = await start(t, { services: { rooms, projects: { create: async () => 'projects' } } })
  const headers = await pair()
  const post = (body, more) => call('POST', '/api/rooms/a%2Fb/frame?q=1', { headers: { ...headers, ...more }, body })
  assert.deepEqual((await post({ a: 1 })).json(), { params: { id: 'a/b' }, q: '1', body: { a: 1 }, first: 'projects' })
  assert.equal((await post()).json().body, null)
  assert.equal((await call('GET', '/api/rooms', { headers })).status, 204)
  const refused = await post({ refuse: true })
  assert.deepEqual([refused.status, refused.json()], [409, { state: 'working', error: 'refused' }])
  const failed = await post({ fail: true })
  assert.equal(failed.status, 500)
  assert.ok(!(failed.text + logs.join('')).includes('body text'))
  assert.match(logs.join(''), /POST \/api\/rooms\/:id\/frame failed: Error/)
  assert.equal((await post('{')).status, 400)
  assert.equal((await post('a=1', { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post('x', { 'content-length': SERVER.maxBodyBytes + 1 })).status, 413)
  assert.equal((await call('POST', '/api/rooms/%zz/frame', { headers, body: {} })).status, 400)
})

test('the server starts the accounts\' daily usage read where its caller asks for it, and does not wait for it', async t => {
  const started = []
  const accounts = name => ({ create: () => ({ readDaily: () => { started.push(name); return new Promise(() => {}) }, shareHeld: () => { started.push(`${name} shares`); return new Promise(() => {}) } }) })
  await start(t, { services: { accounts: accounts('asked') }, deps: { dailyUsageRead: true } })
  await start(t, { services: { accounts: accounts('silent') } })
  await new Promise(resolve => setImmediate(resolve))
  // Beside it the projects' records get the figures the server holds, whatever the read decides.
  assert.deepEqual(started, ['asked', 'asked shares'])
})

test('a service is created with the prod instance', async t => {
  let instance
  await start(t, { services: { owner: { create: context => { instance = context.instance; return {} } } } })
  assert.equal(instance, 'prod')
})

test('prod renews the copy for project sessions before any service, and a failure starts none', async t => {
  const order = [], services = { rooms: { create: () => { order.push('rooms'); return {} } } }
  const { dir } = await start(t, { services, deps: { renewRuntime: async () => { await null; order.push('copy') } } })
  assert.deepEqual(order, ['copy', 'rooms'])
  const renewRuntime = async () => { order.push('failed'); throw new Error('/opt/copy: no space') }
  // The running server keeps its copy.
  await assert.rejects(start(t, { dir, services, deps: { renewRuntime } }), /already running/)
  assert.deepEqual(order, ['copy', 'rooms'])
  const other = folder(t)
  await assert.rejects(start(t, { dir: other, services, deps: { renewRuntime } }), /\/opt\/copy: no space/)
  assert.deepEqual(order, ['copy', 'rooms', 'failed'])
  assert.equal(existsSync(serverFile({ XDG_STATE_HOME: other })), false)
})

test('the dev instance never renews the copy', async t => {
  const { server } = await start(t, { settings: { 'host-dev-port': '0' }, instance: 'dev', deps: {
    renewRuntime: async () => assert.fail('dev renewed the copy'), createDevOwner: async () => ({}),
  } })
  assert.equal(server.context.instance, 'dev')
})

test('a service cannot mount outside its plane or replace a route, and a failed start leaves nothing', async t => {
  for (const route of [{ method: 'GET', path: '/local/x' }, { method: 'GET', path: '/api/x', local: true }, { method: 'GET', path: '/project/x' }, { method: 'GET', path: '/api/x', project: true }, CONTRACT.routes.pair, { method: 'GET', path: '/x.css', raw: true }, { method: 'POST', path: CONTRACT.assets.ownerTheme, raw: true }]) {
    const dir = folder(t)
    let disposed = 0
    const previews = { create: () => ({ dispose: () => { disposed++ } }), routes: () => [{ ...route, handler() {} }] }
    await assert.rejects(start(t, { dir, services: { previews } }), /Route/)
    assert.equal(disposed, 1)
    assert.ok(!existsSync(serverFile({ XDG_STATE_HOME: dir })))
  }
})

test('the stream replays after Last-Event-ID and then follows live events in order', { timeout: 10000 }, async t => {
  const { server, open, call, pair } = await start(t)
  const { journal } = server.context
  const headers = await pair()
  for (const [stream, text] of [['lobby', 1], ['lobby', 2], ['room:a', 3], ['system', 4]]) journal.append(stream, 'frame', { text })
  const all = await open('GET', '/api/events?after=3', { headers: { ...headers, 'last-event-id': '1' } })
  assert.equal(all.headers['content-type'], 'text/event-stream')
  const some = await open('GET', '/api/events?streams=lobby,room:a&after=1', { headers })
  journal.append('system', 'frame', { text: 5 })
  journal.append('lobby', 'frame', { text: 'x\ny' })
  const seen = await events(all, 5)
  assert.deepEqual(seen.map(({ id }) => id), [2, 3, 4, 5, 6])
  assert.deepEqual(seen.map(({ event }) => event), journal.since(1))
  assert.deepEqual((await events(some, 3)).map(({ id }) => id), [2, 3, 6])
  assert.equal((await call('GET', '/api/events?after=x', { headers })).status, 400)
})

test('a stream opened from the place the tabs were read at sends no earlier event and misses no later one', { timeout: 10000 }, async t => {
  const conversations = {
    create: ({ journal }) => createConversations({ dir: folder(t), journal, store: async () => ({ list: async () => ({ conversations: [] }) }) }),
    routes: conversationRoutes,
  }
  const { server, open, call, pair } = await start(t, { services: { conversations } })
  const { journal } = server.context
  const headers = await pair()
  const id = '00000000-0000-4000-8000-000000000001', count = 3000
  for (let turn = 0; turn < count / 2; turn++) {
    journal.append('lobby', 'frame', { type: 'start', text: 'x' }, id)
    journal.append('lobby', 'frame', { type: 'progress', text: 'y' }, id)
  }
  const { at } = (await call('GET', '/api/lobby/conversations?open=1', { headers })).json()
  assert.ok(at >= count)
  // One falls between the read and the opening, and one comes live.
  const between = journal.append('system', 'owner', {})
  const stream = await open('GET', `/api/events?after=${at}`, { headers })
  const live = journal.append('lobby', 'notice', { summary: 'z' })
  const sent = await events(stream, live - at)
  assert.deepEqual(sent.map(({ event }) => event), journal.since(at))
  assert.ok(sent.length < 5 && sent.some(event => event.id === between), 'none of the many')
  // The client comes back after the last event it had.
  const again = await open('GET', `/api/events?after=${between}`, { headers })
  assert.deepEqual((await events(again, live - between)).map(event => event.id), journal.since(between).map(event => event.id))
})

test('a stream sends no earlier notice of an ordinary answer after a reconnect', { timeout: 10000 }, async t => {
  const { server, open, pair } = await start(t)
  const { journal } = server.context
  const headers = await pair()
  const notice = data => journal.append('lobby', 'notice', { summary: 'x', links: { room: '/rooms/a' }, ...data })
  const last = notice({ kind: 'question', alert: 'question' })
  // An earlier version recorded these while the device was away.
  const hidden = notice({ kind: 'done' })
  const linked = { room: '/rooms/a', report: 'spec/reports/r.md' }
  const kept = [notice({ kind: 'done', alert: 'ended', links: linked }), notice({ kind: 'stopped' })]
  const stream = await open('GET', '/api/events', { headers: { ...headers, 'last-event-id': String(last) } })
  const live = notice({ kind: 'question', alert: 'question', links: linked })
  const sent = await events(stream, kept.length + 1)
  assert.deepEqual(sent.map(({ id }) => id), [...kept, live])
  // Neither a replayed nor a live notice links a report. The journal stays as it is.
  assert.deepEqual(sent.map(({ event }) => event.data.links), [{ room: '/rooms/a' }, { room: '/rooms/a' }, { room: '/rooms/a' }])
  assert.deepEqual(journal.since(last).filter(({ id }) => id === kept[0] || id === live).map(({ data }) => data.links), [linked, linked])
  assert.ok(journal.since(last).some(({ id }) => id === hidden), 'nothing is deleted')
})

test('a client that stops reading loses no event', { timeout: 10000 }, async t => {
  const { server, open, pair } = await start(t)
  const headers = await pair()
  const response = await open('GET', '/api/events', { headers })
  const count = 8
  for (let i = 0; i < count; i++) server.context.journal.append('lobby', 'frame', 'x'.repeat(300_000))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual((await events(response, count)).map(({ id }) => id), Array.from({ length: count }, (_, i) => i + 1))
})

test('an open stream gets heartbeats, and one that takes no data is cut', { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let now = Date.now()
  const { server, open, pair } = await start(t, { deps: { clock: () => now } })
  const headers = await pair()
  const response = await open('GET', '/api/events', { headers })
  t.mock.timers.tick(SERVER.heartbeatMs)
  assert.equal(String(await new Promise(resolve => response.once('data', resolve))), ':\n\n')

  response.pause()
  const cut = new Promise(resolve => response.on('error', resolve))
  for (let i = 0; i < 4; i++) server.context.journal.append('lobby', 'frame', 'x'.repeat(10_000_000))
  await new Promise(resolve => setTimeout(resolve, 50))
  now += SERVER.stallMs
  t.mock.timers.tick(SERVER.heartbeatMs)
  response.resume()
  assert.equal((await cut).code, 'ECONNRESET')
})

test('a paired device survives a restart, and revoking it cuts its stream and its access', { timeout: 10000 }, async t => {
  const first = await start(t)
  const headers = await first.pair()
  await first.server.close()
  const { call, open, env } = await start(t, { dir: first.dir })
  assert.equal((await call('GET', '/api/session', { headers })).json().paired, true)
  const stream = await open('GET', '/api/events', { headers })
  const ended = new Promise(resolve => stream.on('error', () => {}).on('close', resolve).resume())
  const { devices } = await callLocal('/local/devices', undefined, { env })
  assert.equal(devices.length, 1)
  await callLocal('/local/devices', { revoke: devices[0].id }, { env })
  await ended
  assert.equal((await call('GET', '/api/events', { headers })).status, 401)
  await assert.rejects(callLocal('/local/devices', { revoke: devices[0].id }, { env }), /No paired device/)
})

test('only the listener address, localhost and the listed names are accepted as host', async t => {
  const { call, server } = await start(t, { settings: { 'web-hostnames': 'Box.example, 100.64.0.1' } })
  const { port } = server.control
  const status = async (host, target = '/api/session') => (await call('GET', target, { headers: { host } })).status
  for (const host of [`127.0.0.1:${port}`, 'localhost', `LOCALHOST:${port}`, 'box.example', 'box.example:443', '100.64.0.1']) assert.equal(await status(host), 200, host)
  for (const host of ['evil.example', '127.0.0.2', 'x.box.example', 'box.example.', 'evil@localhost', 'localhost/x', '[::1]']) {
    assert.equal(await status(host), 403, host)
    assert.equal(await status(host, '/'), 403, host)
  }
  assert.equal((await call('GET', 'http://evil.example/api/session')).status, 400)
})

test('a request that changes something is refused from another origin', async t => {
  const { call } = await start(t, { settings: { 'web-hostnames': 'box.example' } })
  const post = async (host, origin, method = 'POST') => (await call(method, '/api/pair', { headers: { host, origin }, body: method === 'POST' ? { code: '000000' } : undefined })).text
  for (const [host, origin] of [['box.example', 'https://box.example'], ['box.example:443', 'https://box.example'], ['localhost:4600', 'http://localhost:4600']]) {
    assert.match(await post(host, origin), /No code is active/, origin)
  }
  for (const origin of ['https://evil.example', 'https://box.example:4601', 'http://box.example:4601', 'null', '', 'file://box.example']) {
    assert.match(await post('box.example', origin), /another site/, origin)
    assert.match(await post('box.example', origin, 'DELETE'), /another site/, origin)
  }
})

test('the server file holds the bound address, also when web-bind is a name', async t => {
  for (const [bind, deps] of [['127.0.0.1'], ['localhost'], ['box.example', { lookup: async () => ({ address: '127.0.0.1', family: 4 }) }]]) {
    const { server, env, recorded } = await start(t, { settings: { 'web-bind': bind }, deps })
    const { control, pid, localToken, preview } = recorded()
    assert.deepEqual(control, server.control)
    assert.match(control.host, /^(127\.0\.0\.1|::1)$/)
    assert.ok(control.port > 0)
    assert.deepEqual([pid, preview, localToken.length], [process.pid, { port: 4601 }, 43])
    assert.equal(statSync(serverFile(env)).mode & 0o777, 0o600)
    assert.deepEqual(await callLocal('/local/devices', undefined, { env }), { devices: [] })
    await server.close()
    assert.ok(!existsSync(serverFile(env)))
  }
})

test('an address that means every interface is refused before anything listens', async t => {
  const createServer = () => assert.fail('must not listen')
  for (const address of ['0.0.0.0', '::', '0:0::0', '::ffff:0.0.0.0', '::%lo']) {
    for (const [bind, lookup] of [['every.example', async () => ({ address })], [address]]) {
      await assert.rejects(start(t, { settings: { 'web-bind': bind }, deps: { createServer, lookup } }), /web-bind/, `${bind} ${address}`)
    }
  }
})

test('a second server is refused while the first one lives', async t => {
  const { server, dir, env, recorded } = await start(t)
  const before = recorded()
  await assert.rejects(start(t, { dir }), /already running/)
  assert.deepEqual(recorded(), before)
  await server.close()

  // Left behind by a killed server, or by one from before a reboot whose pid is in use again.
  const leave = startedAt => writeFileSync(serverFile(env), JSON.stringify({ ...before, startedAt }))
  leave(before.startedAt)
  await (await start(t, { dir, deps: { alive: () => false } })).server.close()
  leave(new Date(Date.now() - 60_000).toISOString())
  await (await start(t, { dir, deps: { uptime: () => 30 } })).server.close()
})

test('a local route needs the token of the server file and no forwarding header', async t => {
  const { call, recorded, env, pair } = await start(t)
  const token = { 'x-gusta-local': recorded().localToken }
  const status = async headers => (await call('POST', '/local/pair-code', { headers, body: {} })).status
  assert.equal(await status(token), 200)
  for (const headers of [{}, { 'x-gusta-local': 'wrong' }, { 'x-gusta-local': '' }, await pair()]) assert.equal(await status(headers), 401)
  for (const name of ['Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto']) {
    for (const value of ['127.0.0.1', '']) assert.equal(await status({ ...token, [name]: value }), 403, name)
  }
  assert.equal((await call('GET', '/local/none', { headers: token })).status, 404)

  let out = ''
  await pairingCLI('pair', [], { env, write: text => { out += text } })
  assert.match(out, new RegExp(`\\d{6}[^]*http://127\\.0\\.0\\.1:${recorded().control.port}`))
})

// A room service that knows one token, and one route in each family that says which project called it.
const channel = {
  rooms: { create: () => ({ projectOfToken: token => token === 'token-a' ? 'a' : undefined }) },
  rights: { create: () => ({}), routes: () => [{ path: '/api/x' }, { path: '/local/x', local: true }, { path: '/project/x', project: true }].map(route => (
    { ...route, method: 'POST', handler: ({ project, body }) => ({ project: project ?? null, body }) })) },
}

test('a project token opens the project routes and nothing else does', async t => {
  const { call, recorded, pair, logs } = await start(t, { services: channel })
  const token = { 'x-gusta-project': 'token-a' }, cookie = await pair(), local = { 'x-gusta-local': recorded().localToken }
  const post = (target, headers) => call('POST', target, { headers, body: { project: 'b' } })
  assert.deepEqual((await post('/project/x', token)).json(), { project: 'a', body: { project: 'b' } })
  assert.equal((await call('GET', '/project/none', { headers: token })).status, 404)
  assert.equal((await call('GET', '/project/x', { headers: token })).status, 405)
  for (const headers of [{}, cookie, local, { 'x-gusta-project': '' }, { 'x-gusta-project': 'wrong' }, { 'x-gusta-local': 'token-a' }]) {
    for (const target of ['/project/x', '/project/none', '/project']) assert.equal((await post(target, headers)).status, 401, target)
  }
  for (const target of ['/api/x', '/local/x', '/api/events', '/project/../api/x']) assert.notEqual((await post(target, token)).status, 200, target)
  assert.deepEqual([(await post('/api/x', token)).status, (await post('/local/x', token)).status], [401, 401])
  // The other families never see a project.
  assert.equal((await post('/api/x', { ...cookie, ...token })).json().project, null)
  assert.equal((await post('/local/x', { ...local, ...token })).json().project, null)
  for (const name of ['Forwarded', 'X-Forwarded-For']) assert.equal((await post('/project/x', { ...token, [name]: '' })).status, 403, name)
  assert.ok(!logs.join('').includes('token-a'))
})

test('without the rooms service no token opens a project route', async t => {
  const { call } = await start(t, { services: { rights: channel.rights } })
  assert.equal((await call('POST', '/project/x', { headers: { 'x-gusta-project': 'token-a' }, body: {} })).status, 401)
})

test('the preview listener sends a project path to the preview and never to the control plane', async t => {
  await start(t, { services: channel })
  const upstream = http.createServer((req, res) => res.end(`preview ${req.url}`))
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const plane = createPreviewServer({
    settings: { 'web-bind': '127.0.0.1', 'web-hostnames': '-', 'publish-preview-port': '0', 'publish-preview-base': 'preview.example.com' },
    previews: { route: label => label === 'shop' ? { id: 'p', port: upstream.address().port } : undefined, touch() {} },
  })
  const port = await plane.listen()
  t.after(async () => { await plane.close(); upstream.closeAllConnections(); upstream.close() })
  const get = host => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/project/x', agent: false, headers: { host, 'x-gusta-project': 'token-a' } }, async response => {
      let text = ''
      for await (const chunk of response) text += chunk
      resolve([response.statusCode, text])
    }).on('error', reject)
  })
  assert.deepEqual(await get('shop.preview.example.com'), [200, 'preview /project/x'])
  assert.equal((await get('127.0.0.1'))[0], 404)
})

test('client files are served without pairing, with the security headers and nothing outside the folder', async t => {
  const { call, dir } = await start(t)
  const missing = await call('GET', '/')
  assert.equal(missing.status, 503)
  assert.match(missing.text, /npm run build:web/)
  mkdirSync(path.join(dir, 'dist/assets'), { recursive: true })
  writeFileSync(path.join(dir, 'dist/index.html'), 'index')
  writeFileSync(path.join(dir, 'dist/assets/a.js'), 'script')
  writeFileSync(path.join(dir, 'secret.txt'), 'secret')
  mkdirSync(path.join(dir, 'dist/walls'), { recursive: true })
  writeFileSync(path.join(dir, 'dist/walls/hall-walnut.0a1b2c3d.webp'), 'photo')
  const script = await call('GET', '/assets/a.js')
  assert.deepEqual([script.text, script.headers['content-type']], ['script', 'text/javascript; charset=utf-8'])
  // A photograph of the client is cached like the other files whose names carry a hash.
  const photo = await call('GET', '/walls/hall-walnut.0a1b2c3d.webp')
  assert.deepEqual([photo.text, photo.headers['content-type'], photo.headers['cache-control']],
    ['photo', 'image/webp', script.headers['cache-control']])
  assert.match(photo.headers['cache-control'], /immutable/)
  // One that is not there answers with the page. The browser never stores that one, whatever path it answers (WEB-47).
  for (const target of ['/', '/index.html', '/rooms/x', '/walls/gone.webp', '/assets/gone.js']) {
    const page = await call('GET', target)
    assert.deepEqual([page.text, page.headers['cache-control']], ['index', 'no-store'], target)
  }
  assert.match(script.headers['cache-control'], /immutable/)
  writeFileSync(path.join(dir, 'dist/sw.js'), 'worker')
  assert.equal((await call('GET', '/sw.js')).headers['cache-control'], 'no-cache')
  for (const target of ['/', '/rooms/x', '/assets', '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%00', '/%zz', '//api/session']) {
    assert.equal((await call('GET', target)).text, 'index', target)
  }
  assert.equal((await call('POST', '/', { body: {} })).status, 405)
  for (const response of [missing, script, await call('GET', '/api/rooms'), await call('GET', '/', { headers: { host: 'evil.example' } })]) {
    assert.match(response.headers['content-security-policy'], /default-src 'self'.*frame-ancestors 'none'/)
    assert.equal(response.headers['x-content-type-options'], 'nosniff')
    assert.equal(response.headers['referrer-policy'], 'no-referrer')
    assert.equal(response.headers['access-control-allow-origin'], undefined)
  }
})

test('the server serves the built client from web/dist of its own package', async t => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  // A client file answers with its own path here, so nothing has to be built.
  const readFile = (file, ...rest) => file.startsWith(root) ? Promise.resolve(path.relative(root, file)) : fs.promises.readFile(file, ...rest)
  const { call } = await start(t, { deps: { clientDist: undefined, fs: { ...fs, promises: { ...fs.promises, readFile } } } })
  for (const file of ['index.html', 'sw.js']) assert.equal((await call('GET', `/${file}`)).text, path.join('web', 'dist', file))
})

test('the session names the served client build to a paired device only', async t => {
  const { call, dir, pair } = await start(t)
  const headers = await pair()
  const build = async sent => (await call('GET', CONTRACT.routes.session.path, { headers: sent })).json().build
  mkdirSync(path.join(dir, 'dist'), { recursive: true })
  assert.equal(await build(headers), undefined)
  writeFileSync(path.join(dir, 'dist/build.json'), JSON.stringify({ build: 'gusta 1.2.0 aaaaaaaaaaaa' }))
  assert.equal(await build(headers), 'gusta 1.2.0 aaaaaaaaaaaa')
  assert.equal(await build({}), undefined)
  writeFileSync(path.join(dir, 'dist/build.json'), 'not json')
  assert.equal(await build(headers), undefined)
})

test('a raw route answers a client asset before pairing, with the host check and the security headers', async t => {
  const path = CONTRACT.assets.ownerTheme
  const owner = { create: () => ({}), routes: () => [{ method: 'GET', path, raw: true, handler: () => ({ type: 'text/css; charset=utf-8', body: 'a{}' }) }] }
  const { call } = await start(t, { services: { owner } })
  const sheet = await call('GET', path)
  assert.deepEqual([sheet.status, sheet.text, sheet.headers['content-type'], sheet.headers['cache-control']], [200, 'a{}', 'text/css; charset=utf-8', 'no-cache'])
  assert.match(sheet.headers['content-security-policy'], /default-src 'self'/)
  assert.equal(sheet.headers['x-content-type-options'], 'nosniff')
  assert.equal((await call('GET', path, { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await call('POST', path, { body: {} })).status, 405)
  // Without the route the path is a client file like any other.
  assert.equal((await (await start(t)).call('GET', path)).status, 503)
})

test('no later service hears the end of a turn that the last stop cut', async t => {
  const heard = []
  const rooms = { create: ({ journal }) => ({
    cutShown: new Promise(resolve => setTimeout(resolve, 20)).then(() => { journal.append('room:a', 'frame', { type: 'answer', cut: true }) }),
  }) }
  const notices = { create: ({ journal }) => { journal.subscribe(({ data }) => heard.push(data)) } }
  const { server } = await start(t, { services: { rooms, notices } })
  assert.deepEqual(server.context.journal.since(0).map(({ data }) => data), [{ type: 'answer', cut: true }])
  assert.deepEqual(heard, [])
})

test('closing disposes the services once, last first', async t => {
  const order = []
  const fake = name => ({ create: () => ({ dispose: async () => { order.push(name) } }) })
  const { server } = await start(t, { services: { rooms: fake('rooms'), previews: fake('previews'), projects: { create: () => undefined } } })
  await Promise.all([server.close(), server.close()])
  assert.deepEqual(order, ['previews', 'rooms'])
})

test('the external cookie opens nothing on the control listener, and closing ends the external listener with its streams', { timeout: 10000 }, async t => {
  const projects = { create: () => ({ list: async () => [{ id: 'a', name: 'One' }] }), routes: () => [{ ...CONTRACT.routes.rooms, handler: () => [] }] }
  const { server, call } = await start(t, {
    services: { projects, external: externalModule }, settings: { 'publish-external-hostname': 'remote.example.com', 'publish-external-port': '0' },
  })
  const { services: { external }, externalListener: { port } } = server.context
  const { code } = await external.issue({ projects: 'all', lobby: false, minutes: 30 })
  const { token } = external.enter(code)
  await external.answer(external.view().request.id, true)
  const headers = { cookie: `${externalModule.EXTERNAL_COOKIE}=${token}` }
  const outside = target => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: target, agent: false, headers: { ...headers, host: 'remote.example.com' } }, resolve).on('error', reject)
  })
  assert.equal((await outside('/api/rooms')).resume().statusCode, 200)
  assert.equal((await call('GET', '/api/rooms', { headers })).status, 401)
  const state = await call('GET', '/api/session', { headers })
  assert.deepEqual([state.json().plane, state.json().paired, state.headers['set-cookie']], ['control', false, undefined])

  const stream = await outside('/api/events')
  assert.equal(stream.statusCode, 200)
  const cut = new Promise(resolve => { stream.on('error', () => {}).on('close', resolve).resume() })
  await server.close()
  await cut
  await assert.rejects(outside('/'), { code: 'ECONNREFUSED' })
})

test('a move is told to a paired device, and no request of a device starts one', async t => {
  const { env, call, pair } = await start(t, { services: { owner: ownerView }, deps: { openOwner: async () => ({ dir: '/owner' }) } })
  const versions = { from: '1.0.0', to: '2.0.0', undo: false }, trusted = { headers: await pair() }
  assert.deepEqual((await call('GET', '/api/move', trusted)).json(), { state: 'idle' })
  writeFileSync(transactionFile(env), '{}')
  assert.deepEqual(await callLocal('/local/owner', { answering: true, move: versions }, { env }), { changing: false })
  assert.equal((await call('GET', '/api/move')).status, 401)
  assert.equal((await call('GET', '/api/move', { headers: { 'x-gusta-local': 'x', 'x-gusta-project': 'x' } })).status, 401)
  assert.deepEqual((await call('GET', '/api/move', trusted)).json(), { state: 'starting', ...versions })
  assert.ok((await call('POST', '/api/move', trusted)).status >= 400)
})

test('what waited over a restart is delivered once the move is over, and not by a server that stops', async t => {
  for (const stops of [false, true]) {
    const steps = []
    let over
    const service = name => ({ create: () => ({ answering: () => [], resume: async () => { steps.push(`${name} resumes`) }, deliverKept: async () => { steps.push(`${name} delivers`) } }) })
    const owner = { create: () => ({ moveOver: () => new Promise(resolve => { over = resolve }) }) }
    const { server } = await start(t, { services: { rooms: service('rooms'), lobby: service('lobby'), owner } })
    assert.deepEqual(steps, ['rooms resumes'])
    if (stops) await server.close()
    over()
    await new Promise(resolve => setImmediate(resolve))
    // Neither waits for the other.
    assert.deepEqual(steps.toSorted(), [...(stops ? [] : ['lobby delivers', 'rooms delivers']), 'rooms resumes'])
  }
})

test('prod updates the projects once the move is over, before the rooms deliver, and only where its caller asks for it', async t => {
  const tries = new Map([['a', new Promise(() => {})]])
  for (const [deps, instance, stops, expected] of [
    [{ updateProjects: true }, 'prod', false, ['lobby delivers', 'rooms deliver', 'updates']],
    [{ updateProjects: true }, 'prod', true, []],
    [{}, 'prod', false, ['lobby delivers', 'rooms deliver']],
    [{ updateProjects: true }, 'dev', false, []],
  ]) {
    const steps = [], given = []
    let over
    const services = {
      rooms: { create: () => ({ answering: () => [], deliverKept: async found => { steps.push('rooms deliver'); given.push(found) } }) },
      lobby: { create: () => ({ answering: () => [], deliverKept: async () => { steps.push('lobby delivers') } }) },
      kit: { create: () => ({ updateOlder: async () => { steps.push('updates'); return tries } }) },
      owner: { create: () => ({ moveOver: () => new Promise(resolve => { over = resolve }) }) },
    }
    const createDevOwner = async () => ({ moveOver: () => new Promise(resolve => { over = resolve }) })
    const { server } = await start(t, { services, instance, deps: { createDevOwner, ...deps }, settings: { 'host-dev-port': '0' } })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(steps, [], 'the start check can still fail')
    if (stops) await server.close()
    over()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(steps.toSorted(), expected)
    if (steps.includes('updates')) assert.ok(steps.indexOf('updates') < steps.indexOf('rooms deliver') && given[0] === tries)
  }
})

test('the interval of Yammy begins in prod alone, after the runs of before and the updates, and ends with the server', async t => {
  for (const instance of ['prod', 'dev']) {
    const steps = [], tries = new Map()
    let resumed
    const services = {
      projects: { create: () => ({}) }, conversations: { create: () => ({}) },
      rooms: { create: () => ({ answering: () => [], deliverKept: async () => {} }) },
      kit: { create: () => ({ updateOlder: async () => tries }) },
    }
    const modules = {
      './web-yammy.mjs': { routes: () => [], create: () => ({ resume: () => new Promise(resolve => { resumed = resolve }), dispose: () => { steps.push('talk ends') } }) },
      './host-yammy.mjs': { create: () => ({ begin: async given => { steps.push(given === tries ? 'checks begin' : 'checks without the updates') }, dispose: () => { steps.push('timer ends') } }) },
    }
    const loadModule = async specifier => modules[specifier] ?? services[Object.keys(SERVICES).find(name => SERVICES[name] === specifier)] ?? null
    const { server } = await start(t, { instance, settings: { 'host-dev-port': '0' }, deps: { loadModule, updateProjects: true, createDevOwner: async () => ({}) } })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(steps, [])
    resumed?.()
    await new Promise(resolve => setImmediate(resolve))
    await server.close()
    assert.deepEqual(steps, instance === 'prod' ? ['checks begin', 'timer ends', 'talk ends'] : [])
  }
})

test('a start where the projects cannot be updated still delivers what waited', async t => {
  const steps = []
  const rooms = { create: () => ({ answering: () => [], deliverKept: async tries => { steps.push(tries) } }) }
  const { logs } = await start(t, { services: { rooms, kit: { create: () => ({ updateOlder: async () => { throw new Error('no list') } }) } }, deps: { updateProjects: true } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(steps, [undefined])
  assert.match(logs.join(''), /GUSTA of the projects is not updated: Error/)
})

test('the control plane frames the preview channel alone, and its header follows the connected domain', async t => {
  const policy = sources => `default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src ${sources}; frame-ancestors 'none'`
  let base = null
  const previews = { create: () => ({ productAddress: label => base && `https://${label}.${base}` }) }
  const exhibits = { create: () => ({}), routes: () => [{ ...CONTRACT.routes.roomExhibits, handler: () => ({ sketch: {}, showcase: {} }) }] }
  const { call, pair } = await start(t, { settings: { 'web-hostnames': 'Box.Net.Example', 'publish-preview-base': 'stale.example' }, services: { previews, exhibits } })
  const page = async () => (await call('GET', '/')).headers
  const local = 'http://*.box.net.example:4601 http://*.localhost:4601'
  // The base the server started with is not the one that counts: the previews service holds the connected one.
  assert.equal((await page())['content-security-policy'], policy(local))
  assert.equal((await page())['x-frame-options'], undefined)
  const trusted = { headers: await pair() }
  assert.deepEqual((await call('GET', '/api/rooms/x/exhibits', trusted)).json().frames, local.split(' '))
  base = 'Preview.Example'
  assert.equal((await page())['content-security-policy'], policy('https://*.preview.example'))
  assert.deepEqual((await call('GET', '/api/rooms/x/exhibits', trusted)).json(), { sketch: {}, showcase: {}, frames: ['https://*.preview.example'] })
  base = null
  assert.equal((await page())['content-security-policy'], policy(local))

  // Without the service the setting counts, and an address that carries no label frames nothing.
  assert.deepEqual(frameSources({ 'web-bind': '192.0.2.7', 'publish-preview-port': '4601', 'publish-preview-base': 'p.example' }), ['https://*.p.example'])
  assert.deepEqual(frameSources({ 'web-bind': '192.0.2.7', 'publish-preview-port': '4601' }), [])
  assert.equal(securityHeaders([])['content-security-policy'], policy("'none'"))
  assert.equal(securityHeaders()['content-security-policy'], policy("'none'"))
})
