import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, SERVICES } from '../src/hyper-contract.mjs'
import { DEV_ROUTES, DEV_SERVICES, validateHyperPorts } from '../src/hyper-dev.mjs'
import * as externalModule from '../src/hyper-external.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'

const { create, EXTERNAL, routes } = externalModule
const PHONE = { 'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36' }
const MINUTE = 60_000
const DEFAULT = { projects: ['a'], lobby: false, minutes: 30 }

function setup(t, settings = { 'publish-external-hostname': 'remote.example.com' }) {
  const time = { now: 1_000_000 }
  const projects = [{ id: 'a' }, { id: 'b' }]
  const events = [], ended = [], touchedFiles = []
  // Bytes that never repeat, so every code, number and token is distinct and known.
  let seed = 0
  const randomBytes = length => Buffer.from(Array.from({ length }, () => (seed = (seed * 73 + 41) % 251)))
  const context = {
    settings, clock: () => time.now,
    services: { projects: { list: async () => [...projects] } },
    journal: { append: (...event) => { events.push(event) } },
    deps: { randomBytes, fs: new Proxy({}, { get: (_, name) => { touchedFiles.push(name); return () => {} } }) },
  }
  const service = create(context)
  service.onEnd(id => ended.push(id))
  t.after(() => service.dispose())
  const start = async (scope = {}) => {
    const { code } = await service.issue({ ...DEFAULT, ...scope })
    const { token, mark } = service.enter(code, PHONE)
    const { id } = service.view().request
    await service.answer(id, true)
    return { id, token, mark }
  }
  // Starts a session and lets it end by its idle time, which leaves the right to reconnect.
  const idle = async scope => {
    const started = await start(scope)
    time.now += ({ ...DEFAULT, ...scope }).minutes * MINUTE
    return started
  }
  // Asks to reconnect and answers the request on a trusted device.
  const reconnect = async (mark, approve = true) => {
    const asked = service.reconnect(mark)
    const { id } = service.view().reconnects.at(-1)
    await service.answer(id, approve)
    return { id, ...asked }
  }
  return { context, service, time, projects, events, ended, touchedFiles, start, idle, reconnect }
}
const wrongFor = code => String((Number(code) + 1) % 10 ** EXTERNAL.codeLength).padStart(EXTERNAL.codeLength, '0')

test('a code is issued for a chosen scope, lobby reading and length only', async t => {
  const { service, time } = setup(t)
  for (const bad of [{ projects: [] }, { projects: undefined }, { projects: 'a' }, { projects: ['a', 'x'] }, { projects: [null] }, { lobby: undefined }, { minutes: 31 }, { minutes: '30' }, { minutes: undefined }]) {
    await assert.rejects(service.issue({ ...DEFAULT, ...bad }), { statusCode: 400 }, JSON.stringify(bad))
  }
  assert.equal(service.view().code, null)
  assert.deepEqual(EXTERNAL.lengths, [30, 60, 240, 480, 1440])
  const made = await service.issue({ projects: ['a', 'a'], lobby: true, minutes: 60 })
  assert.match(made.code, /^\d{8}$/)
  const expiresAt = new Date(time.now + EXTERNAL.codeTtlMs).toISOString()
  assert.equal(made.expiresAt, expiresAt)
  assert.deepEqual(service.view(), { host: 'remote.example.com', code: { expiresAt, projects: ['a'], lobby: true, minutes: 60 }, request: null, reconnects: [], rights: [], sessions: [] })

  const next = await service.issue(DEFAULT)
  assert.throws(() => service.enter(made.code), { statusCode: 403 })
  service.cancel()
  assert.throws(() => service.enter(next.code), { statusCode: 403, data: { triesLeft: 0 } })
})

test('a right code opens one waiting request and works once', async t => {
  const { service, time } = setup(t)
  const { code } = await service.issue(DEFAULT)
  time.now += EXTERNAL.codeTtlMs - 1
  const { token, confirm, expiresAt } = service.enter(code, PHONE)
  assert.match(confirm, /^\d{6}$/)
  assert.equal(expiresAt, new Date(time.now + EXTERNAL.approvalMs).toISOString())
  const { request } = service.view()
  assert.deepEqual(request, { kind: 'code', id: request.id, confirm, device: 'Chrome on Android', projects: ['a'], lobby: false, minutes: 30, expiresAt })
  assert.deepEqual(service.state(token), { state: 'waiting', confirm, device: 'Chrome on Android', minutes: 30, scope: ['a'], lobby: false, reconnect: false })
  assert.throws(() => service.enter(code, PHONE), { statusCode: 403 })
  assert.equal(service.view().request.id, request.id)

  // A new code takes the unanswered request of the earlier one with it.
  const late = await service.issue(DEFAULT)
  assert.deepEqual(service.state(token), { state: 'none', reconnect: false })
  await assert.rejects(service.answer(request.id, true), { statusCode: 404 })
  time.now += EXTERNAL.codeTtlMs
  assert.throws(() => service.enter(late.code), { statusCode: 403, data: { triesLeft: 0 } })
})

test('wrong entries discard the code, and a flood is refused without being compared', async t => {
  const { service, time } = setup(t)
  const { code } = await service.issue(DEFAULT)
  for (let left = EXTERNAL.maxAttempts - 1; left >= 0; left--) assert.throws(() => service.enter(wrongFor(code)), { statusCode: 403, data: { triesLeft: left } })
  assert.throws(() => service.enter(code), { statusCode: 403, data: { triesLeft: 0 } })

  time.now += MINUTE
  for (let entry = 0; entry < EXTERNAL.entriesPerMinute; entry++) assert.throws(() => service.enter(entry ? 'x' : undefined), { statusCode: 400 })
  const fresh = await service.issue(DEFAULT)
  // Neither a wrong nor the right code is looked at.
  for (let entry = 0; entry <= EXTERNAL.maxAttempts; entry++) assert.throws(() => service.enter(wrongFor(fresh.code)), { statusCode: 429 })
  assert.throws(() => service.enter(fresh.code), { statusCode: 429 })
  time.now += MINUTE
  assert.ok(service.enter(fresh.code).token)
})

test('only an approval in time starts a session', async t => {
  const { service, time } = setup(t)
  const ask = async () => {
    const { token } = service.enter((await service.issue(DEFAULT)).code)
    return { token, id: service.view().request.id }
  }
  const refused = await ask()
  assert.equal(service.authenticate(refused.token), null)
  await assert.rejects(service.answer(refused.id, undefined), { statusCode: 400 })
  await assert.rejects(service.answer('other', true), { statusCode: 404 })
  await service.answer(refused.id, false)
  const late = await ask()
  time.now += EXTERNAL.approvalMs
  await assert.rejects(service.answer(late.id, true), { statusCode: 404 })
  const left = await ask()
  service.logout(left.token)
  await assert.rejects(service.answer(left.id, true), { statusCode: 404 })
  for (const { token } of [refused, late, left]) {
    assert.equal(service.authenticate(token), null)
    assert.deepEqual(service.state(token), { state: 'none', reconnect: false })
  }

  const good = await ask()
  await service.answer(good.id, true)
  await assert.rejects(service.answer(good.id, true), { statusCode: 404 })
  assert.equal(service.authenticate(good.token).id, good.id)
  for (const token of [undefined, '', 'x', good.id]) assert.equal(service.authenticate(token), null)
})

test('a request that ends while the projects are read does not become a session', async t => {
  const { context, service } = setup(t)
  const { token } = service.enter((await service.issue({ ...DEFAULT, projects: 'all' })).code)
  const { id } = service.view().request
  let release
  context.services.projects.list = () => new Promise(resolve => { release = () => resolve([{ id: 'a' }]) })
  const approving = service.answer(id, true)
  await service.answer(id, false)
  release()
  await assert.rejects(approving, { statusCode: 404 })
  assert.equal(service.authenticate(token), null)
})

test('every project means those registered at the approval, and a grant cannot be widened', async t => {
  const { service, projects, start } = setup(t)
  const { code } = await service.issue({ projects: 'all', lobby: true, minutes: 240 })
  projects.push({ id: 'c' })
  const { token } = service.enter(code)
  await service.answer(service.view().request.id, true)
  projects.push({ id: 'd' })
  const grant = service.authenticate(token)
  assert.deepEqual([[...grant.projects], grant.lobby], [['a', 'b', 'c'], true])
  grant.projects.add('d')
  service.view().sessions[0].projects = []
  assert.deepEqual([...service.authenticate(token).projects], ['a', 'b', 'c'])
  assert.equal(service.state(token).scope, 'all')

  const one = await start()
  service.state(one.token).scope.push('b')
  service.view().sessions[1].projects.push('b')
  await service.issue({ projects: 'all', lobby: true, minutes: 480 })
  assert.deepEqual([...service.authenticate(one.token).projects], ['a'])
  assert.deepEqual(service.state(one.token).scope, ['a'])
  assert.equal(service.authenticate(one.token).lobby, false)
})

test('sessions end at the chosen idle time and cannot be revived', async t => {
  const { service, time, ended, start, events } = setup(t)
  const active = await start()
  const began = time.now
  time.now += 25 * MINUTE
  const count = events.length
  service.touch(active.id)
  assert.equal(events.length, count)
  const end = began + 55 * MINUTE
  assert.equal(service.state(active.token).minutes, 30)
  assert.equal(service.view().sessions[0].minutes, 30)
  time.now = began + 30 * MINUTE
  assert.ok(service.authenticate(active.token))
  time.now = end - 1
  assert.ok(service.authenticate(active.token))
  time.now = end
  service.touch(active.id)
  assert.equal(service.authenticate(active.token), null)
  for (const minutes of EXTERNAL.lengths) {
    const item = await start({ minutes })
    const at = time.now
    for (const elapsed of [15, 30]) if (elapsed < minutes) {
      time.now = at + elapsed * MINUTE
      assert.ok(service.authenticate(item.token))
      service.state(item.token); service.view()
    }
    time.now = at + minutes * MINUTE - 1
    assert.ok(service.authenticate(item.token))
    time.now++
    assert.equal(service.authenticate(item.token), null)
    service.touch(item.id)
    assert.equal(service.authenticate(item.token), null)
  }
  const repeated = await start()
  for (let i = 0; i < 12; i++) { time.now += 25 * MINUTE; service.touch(repeated.id) }
  assert.ok(service.authenticate(repeated.token))
  const left = await start(), cut = await start(), all = await start()
  service.logout(left.token); service.end(cut.id); service.endAll()
  for (const item of [repeated, left, cut, all]) {
    service.touch(item.id)
    assert.equal(service.authenticate(item.token), null)
    assert.equal(ended.filter(id => id === item.id).length, 1)
  }
})

test('a timer ends an idle session without a request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { service, time, ended, start } = setup(t)
  const pass = ms => { time.now += ms; t.mock.timers.tick(ms) }
  const { id } = await start()
  pass(10 * MINUTE)
  service.touch(id)
  pass(30 * MINUTE - 1)
  assert.deepEqual(ended, [])
  pass(1)
  assert.deepEqual(ended, [id])
  await start()
  service.dispose()
  pass(60 * MINUTE)
  assert.deepEqual(ended, [id])
})

test('nothing of a code, a request or a session is written, and an event that cannot be stored changes nothing', async t => {
  const { context, service, events, touchedFiles, start } = setup(t)
  const { token, id } = await start()
  service.touch(id)
  service.logout(token)
  const waiting = service.enter((await service.issue(DEFAULT)).code)
  await service.answer(service.view().request.id, false)
  service.cancel()
  service.endAll()
  assert.ok(!JSON.stringify(service.view()).includes(waiting.token))
  assert.deepEqual(touchedFiles, [])
  assert.ok(events.length)
  for (const event of events) assert.deepEqual(event, ['system', 'external'])

  const last = await start()
  context.journal.append = () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) }
  t.mock.method(process, 'emitWarning', () => {})
  service.end(last.id)
  assert.equal(service.authenticate(last.token), null)
})

test('without a host name no code is issued, and a code or request in flight dies with it', async t => {
  const off = setup(t, {})
  await assert.rejects(off.service.issue(DEFAULT), error => error.statusCode === 409 && /Connect an external host name/.test(error.message))
  assert.equal(off.service.view().host, null)

  const settings = { 'publish-external-hostname': 'remote.example.com' }
  const { service } = setup(t, settings)
  const { code } = await service.issue(DEFAULT)
  settings['publish-external-hostname'] = '-'
  assert.throws(() => service.enter(code), { statusCode: 403 })
  assert.equal(service.view().code, null)
})

test('the trusted routes serve paired devices only, and dev has none of them', async t => {
  const names = ['external', 'issueExternalCode', 'cancelExternalCode', 'answerExternal', 'endExternalSession', 'endExternalSessions', 'removeExternalRight', 'removeExternalRights']
  assert.deepEqual(routes({}, {}).map(({ method, path }) => ({ method, path })), names.map(name => CONTRACT.routes[name]))
  assert.ok(routes({}, {}).every(route => !route.local && !route.project && !route.raw))
  assert.ok(DEV_SERVICES.external)
  for (const name of names) assert.equal(DEV_ROUTES[name], undefined)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-external-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const server = await createHyperServer({
    env: { XDG_STATE_HOME: dir }, root: dir,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601', 'publish-external-hostname': 'remote.example.com', 'publish-external-port': '0' },
    deps: {
      loadModule: async specifier => specifier === SERVICES.external ? externalModule
        : specifier === SERVICES.projects ? { create: () => ({ list: async () => [{ id: 'a' }] }) } : null,
      clientDist: path.join(dir, 'dist'), log: text => assert.fail(text),
    },
  })
  t.after(() => server.close())
  const { host, port } = server.control
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`http://${host}:${port}${route}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, cookie: response.headers.getSetCookie()[0]?.split(';')[0], body: text ? JSON.parse(text) : undefined }
  }
  for (const name of names) assert.equal((await call(CONTRACT.routes[name].method, CONTRACT.routes[name].path.replace(':id', 'x'))).status, 401)

  const { localToken } = JSON.parse(readFileSync(path.join(dir, 'gusta/hyper/server.json'), 'utf8'))
  const { code: pairCode } = (await call('POST', CONTRACT.localRoutes.pairCode, {}, { 'x-gusta-local': localToken })).body
  const device = { cookie: (await call('POST', CONTRACT.routes.pair.path, { code: pairCode })).cookie }
  const { external } = server.context.services
  const issued = await call('POST', '/api/external/code', DEFAULT, device)
  assert.equal(issued.status, 200)
  const { token, confirm } = external.enter(issued.body.code)
  const { request } = (await call('GET', '/api/external', undefined, device)).body
  assert.equal(request.confirm, confirm)
  assert.equal((await call('POST', `/api/external/requests/${request.id}`, {}, device)).status, 400)
  assert.equal((await call('POST', `/api/external/requests/${request.id}`, { approve: true }, device)).status, 204)
  assert.ok(external.authenticate(token))
  assert.equal((await call('DELETE', `/api/external/sessions/${request.id}`, undefined, device)).status, 204)
  assert.equal(external.authenticate(token), null)
  assert.equal((await call('DELETE', '/api/external/code', undefined, device)).status, 204)
  assert.equal((await call('DELETE', '/api/external/sessions', undefined, device)).status, 204)
  assert.equal((await call('DELETE', '/api/external/rights/x', undefined, device)).status, 404)
  assert.equal((await call('DELETE', '/api/external/rights', undefined, device)).status, 204)
  // The control listener answers no reconnect request, with a mark or a paired device or neither.
  const { mark } = external.enter((await external.issue(DEFAULT)).code)
  const { method, path: reconnect } = CONTRACT.externalRoutes.reconnect
  assert.equal((await call(method, reconnect, {}, { cookie: `${externalModule.EXTERNAL_MARK_COOKIE}=${mark}` })).status, 401)
  assert.equal((await call(method, reconnect, {}, device)).status, 404)

  const written = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
  assert.ok(written.some(text => text.includes('"kind":"external"')))
  for (const secret of [token, issued.body.code, request.id]) assert.ok(written.every(text => !text.includes(secret)))
})

test('the session and the mark are set, read and cleared under one name each', async t => {
  const { context, service, time } = setup(t)
  const own = externalModule.externalRoutes({ ...context, protocol: 1, clientBuild: async () => ({}) }, service)
  // Asks a route of the external listener with the cookies of a browser.
  const call = async (name, cookie, body) => {
    const { method, path: target } = CONTRACT.externalRoutes[name], answer = {}
    const { handler } = own.find(route => route.method === method && route.path === target)
    try { answer.body = await handler({ body }, { headers: { ...PHONE, cookie }, setHeader: (header, value) => { answer[header] = value } }) }
    catch (error) { answer.status = error.statusCode }
    return answer
  }
  const cookies = (token, mark, tokenSeconds, markSeconds) => [
    `__Host-gusta-external=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${tokenSeconds}`,
    `__Host-gusta-reconnect=${mark}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${markSeconds}`,
  ]
  const { code } = await service.issue(DEFAULT)
  const entered = await call('enter', undefined, { code })
  const [token, mark] = entered['set-cookie'].map(text => text.split(/[=;]/)[1])
  // 30 minutes, and two days with the two minutes of an approval.
  assert.deepEqual(entered['set-cookie'], cookies(token, mark, 1800, 172920))
  await service.answer(service.view().request.id, true)
  const browser = `__Host-gusta-external=${token}; __Host-gusta-reconnect=${mark}`
  assert.equal((await call('session', browser)).body.state, 'active')
  assert.deepEqual((await call('touch', browser))['set-cookie'], entered['set-cookie'])

  // The same values under the names of an older version open nothing, and no answer sets or clears a cookie.
  const older = `__Host-gusta-hyper-external=${token}; __Host-gusta-hyper-reconnect=${mark}`
  const unread = async () => {
    const { body: { state, reconnect }, ...headers } = await call('session', older)
    assert.deepEqual([state, reconnect, headers], ['none', false, {}])
    for (const [name, status] of [['touch', 401], ['logout', 401], ['reconnect', 403]]) assert.deepEqual(await call(name, older), { status }, name)
  }
  await unread()
  // The token works until the idle end, and the mark after it.
  time.now += 30 * MINUTE
  await unread()
  const ended = await call('session', browser)
  assert.deepEqual([ended.body.reconnect, ended['set-cookie']], [true, cookies('', '', 0, 0).slice(0, 1)])

  assert.deepEqual((await call('logout', browser))['set-cookie'], cookies('', '', 0, 0))
  assert.deepEqual((await call('session', browser))['set-cookie'], cookies('', '', 0, 0))
})

test('the external port differs from the other hyper ports', () => {
  assert.doesNotThrow(() => validateHyperPorts({}))
  for (const key of ['web-port', 'host-dev-port', 'publish-preview-port']) {
    assert.throws(() => validateHyperPorts({ [key]: '4700', 'publish-external-port': '4700' }), /publish-external-port and .* must differ/)
  }
})

test('an approved session has a reconnect mark of which the server keeps the hash, in memory', async t => {
  const { service, events, touchedFiles, start, time } = setup(t)
  const { token, mark } = await start()
  assert.match(mark, /^[\w-]{43}$/)
  assert.notEqual(mark, token)
  assert.equal(service.marks(mark), true)
  assert.equal(service.marks(token), false)
  // The mark opens no session, and offers nothing while its session is active.
  assert.equal(service.authenticate(mark), null)
  assert.deepEqual(service.state(undefined, mark), { state: 'none', reconnect: false })
  assert.throws(() => service.reconnect(mark), { statusCode: 403 })
  time.now += 30 * MINUTE
  assert.deepEqual(service.state(token, mark), { state: 'none', reconnect: true })
  const kept = JSON.stringify([service.view(), events])
  for (const secret of [mark, token]) assert.ok(!kept.includes(secret))
  assert.ok(events.every(event => event.length === 2 && event[1] === 'external'))
  assert.deepEqual(touchedFiles, [])
})

test('a reconnect request with the mark waits for an approval and starts a new session with the scope of the ended one', async t => {
  const { service, time, projects, idle } = setup(t)
  const old = await idle({ projects: 'all', lobby: true, minutes: 60 })
  projects.push({ id: 'c' })
  const until = new Date(time.now + EXTERNAL.reconnectMs).toISOString()
  assert.deepEqual(service.view().rights, [{ id: old.id, device: 'Chrome on Android', projects: ['a', 'b'], lobby: true, minutes: 60, until }])

  const asked = service.reconnect(old.mark)
  assert.match(asked.confirm, /^\d{6}$/)
  const expiresAt = new Date(time.now + EXTERNAL.approvalMs).toISOString()
  assert.equal(asked.expiresAt, expiresAt)
  const [waiting, ...more] = service.view().reconnects
  assert.equal(more.length, 0)
  assert.deepEqual(waiting, { kind: 'reconnect', id: waiting.id, confirm: asked.confirm, device: 'Chrome on Android', projects: ['a', 'b'], lobby: true, minutes: 60, expiresAt })
  assert.deepEqual(service.state(asked.token, asked.mark), { state: 'waiting', confirm: asked.confirm, device: 'Chrome on Android', minutes: 60, scope: ['a', 'b'], lobby: true, reconnect: false })
  assert.equal(service.authenticate(asked.token), null)

  // A project that left since is out, and one added since never comes in.
  projects.splice(1, 1)
  await service.answer(waiting.id, true)
  const grant = service.authenticate(asked.token)
  assert.deepEqual([grant.id, [...grant.projects], grant.lobby], [waiting.id, ['a'], true])
  const [session] = service.view().sessions
  assert.deepEqual([session.id, session.projects, session.lobby, session.minutes], [waiting.id, ['a'], true, 60])
  assert.deepEqual([service.view().rights, service.view().reconnects], [[], []])
  // The earlier cookie and mark open nothing, and the ended session stays ended.
  assert.equal(service.authenticate(old.token), null)
  assert.equal(service.marks(old.mark), false)
  assert.throws(() => service.reconnect(old.mark), { statusCode: 403 })
  assert.notEqual(asked.mark, old.mark)

  // The new session ends by its idle time and starts the period again.
  time.now += 60 * MINUTE
  assert.equal(service.authenticate(asked.token), null)
  assert.equal(service.view().rights[0].until, new Date(time.now + EXTERNAL.reconnectMs).toISOString())
  assert.deepEqual(service.state(undefined, asked.mark), { state: 'none', reconnect: true })
})

test('the right to reconnect ends with its period and with each way of losing it', async t => {
  const { service, time, context, idle, start, reconnect } = setup(t)
  const refusal = error => {
    assert.deepEqual([error.statusCode, error.message, error.data], [403, 'This device cannot reconnect. Enter a code.', undefined])
    return true
  }
  const lost = mark => {
    assert.throws(() => service.reconnect(mark), refusal)
    assert.deepEqual(service.state(undefined, mark), { state: 'none', reconnect: false })
    assert.equal(service.marks(mark), false)
    time.now += MINUTE // the entries of this minute
  }
  assert.throws(() => service.reconnect(undefined), refusal)

  const late = await idle()
  time.now += EXTERNAL.reconnectMs - 1
  assert.equal(service.state(undefined, late.mark).reconnect, true)
  time.now += 1
  lost(late.mark)

  const left = await idle()
  service.logout(undefined, left.mark)
  lost(left.mark)
  const out = await start()
  service.logout(out.token, out.mark)
  time.now += 30 * MINUTE
  lost(out.mark)

  const cut = await start()
  service.end(cut.id)
  lost(cut.mark)
  const cutAll = await start()
  service.endAll()
  lost(cutAll.mark)

  const removed = await idle(), other = await idle()
  service.removeRight(removed.id)
  assert.throws(() => service.removeRight(removed.id), { statusCode: 404 })
  lost(removed.mark)
  assert.equal(service.state(undefined, other.mark).reconnect, true)
  service.removeRights()
  lost(other.mark)

  const refused = await idle()
  const no = await reconnect(refused.mark, false)
  assert.equal(service.authenticate(no.token), null)
  lost(no.mark)

  const silent = await idle()
  let mark = silent.mark
  for (let missed = 1; missed <= EXTERNAL.reconnectMisses; missed++) {
    assert.equal(service.state(undefined, mark).reconnect, true, `before request ${missed}`)
    ;({ mark } = service.reconnect(mark))
    time.now += EXTERNAL.approvalMs
  }
  assert.deepEqual(service.view().rights, [])
  lost(mark)

  const unplugged = await idle()
  context.settings['publish-external-hostname'] = '-'
  lost(unplugged.mark)
  context.settings['publish-external-hostname'] = 'remote.example.com'
  lost(unplugged.mark)

  const stopped = await idle()
  service.dispose()
  lost(stopped.mark)
})

test('a reconnect request without a valid mark opens nothing, counts as an entry, and one device waits once', async t => {
  const { service, time, events, idle } = setup(t)
  const device = await idle()
  service.view()
  const before = events.length
  for (const mark of [undefined, '', 'x'.repeat(43), device.token, 7]) assert.throws(() => service.reconnect(mark), { statusCode: 403 })
  assert.deepEqual([service.view().reconnects, events.length], [[], before])

  // A code request and a reconnect request wait side by side.
  const { code } = await service.issue(DEFAULT)
  const first = service.reconnect(device.mark)
  const entered = service.enter(code, PHONE)
  assert.deepEqual([service.view().request.kind, service.view().reconnects.length], ['code', 1])
  // The second request of the device is the first one, with a new cookie and a new mark.
  const second = service.reconnect(first.mark)
  assert.deepEqual([second.confirm, second.expiresAt], [first.confirm, first.expiresAt])
  assert.equal(service.view().reconnects.length, 1)
  assert.equal(service.state(first.token).state, 'none')
  assert.equal(service.state(second.token).state, 'waiting')
  assert.throws(() => service.reconnect(first.mark), { statusCode: 403 })
  assert.equal(service.state(entered.token).state, 'waiting')
  // 5 refused requests, 3 reconnect requests and the code make 9 entries of this minute.
  assert.throws(() => service.reconnect(device.mark), { statusCode: 403 })
  assert.throws(() => service.reconnect(second.mark), { statusCode: 429 })
  assert.throws(() => service.enter(code, PHONE), { statusCode: 429 })

  const [{ id }] = service.view().reconnects
  await service.answer(service.view().request.id, false)
  assert.equal(service.view().reconnects.length, 1)
  const again = await service.issue(DEFAULT)
  assert.equal(service.view().reconnects.length, 1)
  time.now += MINUTE
  service.enter(again.code, PHONE)
  await service.answer(id, true)
  assert.ok(service.authenticate(second.token))
  assert.equal(service.view().request.kind, 'code')
})

test('a new waiting reconnect request tells the push service once, a code never, and a failed send stops nothing', async t => {
  const { context, service, idle, start } = setup(t)
  let told = 0
  context.services.push = { reconnectAsked: () => { told++ } }
  // A code's waiting approval is on the owner's own screen.
  await start()
  assert.equal(told, 0)
  const { mark } = await idle()
  assert.equal(told, 0)
  const first = service.reconnect(mark)
  assert.equal(told, 1)
  // The same device asks again while its request waits: the same approval, no second notification.
  service.reconnect(first.mark)
  assert.equal(told, 1)
  assert.throws(() => service.reconnect('unknown'), error => error.statusCode === 403)
  assert.equal(told, 1)

  const warn = t.mock.method(process, 'emitWarning', () => {})
  context.services.push = { reconnectAsked: () => { throw Object.assign(new Error('x'), { code: 'EIO' }) } }
  const other = await idle()
  assert.match(service.reconnect(other.mark).confirm, /^\d+$/)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(service.view().reconnects.length, 1, 'the request waits all the same')
})
