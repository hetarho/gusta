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

function setup(t, settings = { 'hyper-external-host': 'remote.example.com' }) {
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
    const { token } = service.enter(code, PHONE)
    const { id } = service.view().request
    await service.answer(id, true)
    return { id, token }
  }
  return { context, service, time, projects, events, ended, touchedFiles, start }
}
const wrongFor = code => String((Number(code) + 1) % 10 ** EXTERNAL.codeLength).padStart(EXTERNAL.codeLength, '0')

test('a code is issued for a chosen scope, lobby reading and length only', async t => {
  const { service, time } = setup(t)
  for (const bad of [{ projects: [] }, { projects: undefined }, { projects: 'a' }, { projects: ['a', 'x'] }, { projects: [null] }, { lobby: undefined }, { minutes: 31 }, { minutes: '30' }, { minutes: undefined }]) {
    await assert.rejects(service.issue({ ...DEFAULT, ...bad }), { statusCode: 400 }, JSON.stringify(bad))
  }
  assert.equal(service.view().code, null)
  assert.deepEqual(EXTERNAL.lengths, [30, 60, 240, 480])
  const made = await service.issue({ projects: ['a', 'a'], lobby: true, minutes: 60 })
  assert.match(made.code, /^\d{8}$/)
  const expiresAt = new Date(time.now + EXTERNAL.codeTtlMs).toISOString()
  assert.equal(made.expiresAt, expiresAt)
  assert.deepEqual(service.view(), { host: 'remote.example.com', code: { expiresAt, projects: ['a'], lobby: true, minutes: 60 }, request: null, sessions: [] })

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
  assert.deepEqual(request, { id: request.id, confirm, device: 'Chrome on Android', projects: ['a'], lobby: false, minutes: 30, expiresAt })
  assert.deepEqual(service.state(token), { state: 'waiting', confirm, device: 'Chrome on Android', minutes: 30, scope: ['a'], lobby: false })
  assert.throws(() => service.enter(code, PHONE), { statusCode: 403 })
  assert.equal(service.view().request.id, request.id)

  // A new code takes the unanswered request of the earlier one with it.
  const late = await service.issue(DEFAULT)
  assert.deepEqual(service.state(token), { state: 'none' })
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
    assert.deepEqual(service.state(token), { state: 'none' })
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
  assert.equal(service.state(active.token).endsAt, new Date(end).toISOString())
  assert.equal(service.view().sessions[0].minutes, 30)
  assert.equal(service.view().sessions[0].endsAt, new Date(end).toISOString())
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

  const settings = { 'hyper-external-host': 'remote.example.com' }
  const { service } = setup(t, settings)
  const { code } = await service.issue(DEFAULT)
  settings['hyper-external-host'] = '-'
  assert.throws(() => service.enter(code), { statusCode: 403 })
  assert.equal(service.view().code, null)
})

test('the trusted routes serve paired devices only, and dev has none of them', async t => {
  const names = ['external', 'issueExternalCode', 'cancelExternalCode', 'answerExternal', 'endExternalSession', 'endExternalSessions']
  assert.deepEqual(routes({}, {}).map(({ method, path }) => ({ method, path })), names.map(name => CONTRACT.routes[name]))
  assert.ok(routes({}, {}).every(route => !route.local && !route.project && !route.raw))
  assert.ok(DEV_SERVICES.external)
  for (const name of names) assert.equal(DEV_ROUTES[name], undefined)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-external-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const server = await createHyperServer({
    env: { XDG_STATE_HOME: dir }, root: dir,
    settings: { 'hyper-bind': '127.0.0.1', 'hyper-port': '0', 'hyper-hosts': '-', 'hyper-preview-port': '4601', 'hyper-external-host': 'remote.example.com', 'hyper-external-port': '0' },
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
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], body: text ? JSON.parse(text) : undefined }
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

  const written = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
  assert.ok(written.some(text => text.includes('"kind":"external"')))
  for (const secret of [token, issued.body.code, request.id]) assert.ok(written.every(text => !text.includes(secret)))
})

test('the external port differs from the other hyper ports', () => {
  assert.doesNotThrow(() => validateHyperPorts({}))
  for (const key of ['hyper-port', 'hyper-dev-port', 'hyper-preview-port']) {
    assert.throws(() => validateHyperPorts({ [key]: '4700', 'hyper-external-port': '4700' }), /hyper-external-port and .* must differ/)
  }
})
