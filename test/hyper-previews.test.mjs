import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { create, PREVIEW, routes } from '../src/hyper-previews.mjs'

const PROJECTS = [{ id: 'aaa', name: 'Shop', root: '/srv/shop' }, { id: 'bbb', name: 'notes', root: '/srv/notes' }]

// A machine where `ports` answer and `pids` lead process groups. A signal ends its pid.
function machine(t, settings = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-previews-'))
  const running = new Set()
  t.after(async () => {
    for (const service of running) await service.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const world = { ports: new Set([5001, 5002, 5003, 5004]), pids: new Set(), signals: [], commands: [], events: [], time: 0 }
  const context = {
    env: { XDG_STATE_HOME: dir },
    root: '/srv',
    settings: { 'hyper-bind': '127.0.0.1', 'hyper-hosts': '-', 'hyper-port': '4600', 'hyper-preview-port': '0', 'hyper-preview-base': 'preview.example.com', 'hyper-preview-limit': '2', ...settings },
    journal: { append: (stream, kind, data) => world.events.push({ stream, kind, data }) },
    services: { projects: { find: async key => PROJECTS.find(({ id, name }) => [id, name].includes(key)) } },
    clock: () => world.time,
    deps: { previews: {
      connects: async port => world.ports.has(port),
      kill(pid, signal) {
        if (!world.pids.has(-pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
        if (signal) { world.signals.push([pid, signal]); world.pids.delete(-pid) }
      },
      run: async (command, { cwd }) => { world.commands.push([command, cwd]) },
    } },
  }
  const start = async () => {
    const service = await create(context)
    running.add(service)
    return { service, dispose: () => { running.delete(service); return service.dispose() } }
  }
  return { world, context, start }
}
const branch = (name, port, extra) => ({ project: 'aaa', kind: 'branch', name, port, ...extra })
const names = async service => (await service.list()).map(({ name }) => name)
const closed = world => world.events.filter(({ data }) => data.closed).map(({ data: { closed: { project, name, reason } } }) => [project, name, reason])

test('an address is built from the name and project and survives a restart and a new port', async t => {
  const { start } = machine(t)
  const first = await start()
  const opened = await first.service.open(branch('feat/New Cart', 5001))
  assert.equal(opened.url, 'https://feat-new-cart--shop.preview.example.com')
  await first.dispose()
  const { service } = await start()
  assert.deepEqual(await service.list('aaa'), [opened])
  assert.deepEqual(service.route('feat-new-cart--shop'), { id: opened.id, port: 5001 })
  const again = await service.open(branch('feat/New Cart', 5002))
  assert.deepEqual([again.id, again.url, again.port], [opened.id, opened.url, 5002])
  assert.deepEqual(await service.list('bbb'), [])
})

test('a restarted server keeps its id and address although its old process is gone', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.pids.add(71).add(72)
  const other = await service.open(branch('a/b', 5001))
  const first = await service.open(branch('a.b', 5002, { stop: { pid: 71 } }))
  assert.match(first.url, /a-b--shop-2/)
  await service.close(other.id)
  world.pids.delete(71)
  world.ports.delete(5002)
  const again = await service.open(branch('a.b', 5003, { stop: { pid: 72 } }))
  assert.deepEqual([again.id, again.url], [first.id, first.url])
  assert.deepEqual(closed(world), [['aaa', 'a/b', 'closed']])
})

test('labels stay unique and within one DNS label', async t => {
  const { start } = machine(t, { 'hyper-preview-limit': '6' })
  const { service } = await start()
  const label = async (...args) => new URL((await service.open(branch(...args))).url).hostname.split('.')[0]
  const long = 'x'.repeat(80)
  assert.equal(await label('a/b', 5001), 'a-b--shop')
  assert.equal(await label('a.b', 5002), 'a-b--shop-2')
  assert.equal(await label('장바구니', 5003), 'branch--shop')
  assert.equal(await label(long, 5004), 'x'.repeat(63))
})

test('past the limit the longest-idle preview stops first and its project is named', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.pids.add(71)
  await service.open({ project: 'notes', kind: 'variant', name: 'cart-a', port: 5001, stop: { command: 'stop it' } })
  world.time += 1
  const second = await service.open(branch('two', 5002, { stop: { pid: 71 } }))
  world.time += PREVIEW.touchMs
  service.touch((await service.list('bbb'))[0].id)
  await service.open(branch('three', 5003))
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
  assert.deepEqual(closed(world), [['aaa', 'two', 'limit']])
  assert.ok(world.events.every(({ stream, kind }) => stream === 'system' && kind === 'previews'))
  assert.equal(service.route('two--shop'), undefined)
  assert.deepEqual(await names(service), ['cart-a', 'three'])
  await service.open(branch('three', 5004))
  assert.deepEqual(await names(service), ['cart-a', 'three'], 'opening the same preview again takes no room')
  world.time += 1
  await service.open(branch('four', 5002))
  assert.deepEqual(world.commands, [['stop it', '/srv/notes']])
  await service.close(second.id)
})

test('opens at the same time cannot pass the limit together', async t => {
  const { start } = machine(t)
  const { service } = await start()
  await Promise.all([5001, 5002, 5003, 5004].map(port => service.open(branch(`b${port}`, port))))
  assert.equal((await service.list()).length, 2)
})

test('lastSeenAt moves at most once per PREVIEW.touchMs', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  const { id } = await service.open(branch('one', 5001))
  const seen = async () => Date.parse((await service.list())[0].lastSeenAt)
  world.time = PREVIEW.touchMs - 1
  service.touch(id)
  assert.equal(await seen(), 0)
  world.time = PREVIEW.touchMs
  service.touch(id)
  assert.equal(await seen(), PREVIEW.touchMs)
})

test('a preview whose server ended is dropped without a signal and never exposes the next owner of its port', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.pids.add(71)
  await service.open(branch('one', 5001, { stop: { pid: 71 } }))
  world.pids.delete(71)
  assert.equal(service.route('one--shop'), undefined)
  assert.deepEqual(await service.list(), [])
  await service.open(branch('two', 5002))
  await service.open(branch('three', 5002))
  assert.deepEqual(await names(service), ['three'])
  world.ports.delete(5002)
  assert.deepEqual(await service.list(), [])
  assert.deepEqual(closed(world).map(([, name, reason]) => [name, reason]), [['one', 'gone'], ['two', 'gone'], ['three', 'gone']])
  assert.deepEqual(world.signals, [])
})

test('ports of the orchestrator, silent ports, unknown projects and bad input are refused', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.ports.add(4600).add(service.port).add(22)
  const cases = [[400, branch('a', 4600)], [400, branch('a', service.port)], [400, branch('a', 22)], [400, branch('a', '5001')], [409, branch('a', 5999)], [404, { ...branch('a', 5001), project: 'other' }],
    [400, branch('', 5001)], [400, { ...branch('a', 5001), kind: 'page' }], [400, branch('a', 5001, { stop: { pid: process.pid } })], [400, branch('a', 5001, { stop: {} })], [400, undefined]]
  for (const [statusCode, input] of cases) await assert.rejects(service.open(input), { statusCode }, JSON.stringify(input))
  assert.deepEqual([await service.list(), world.events], [[], []])
})

test('a paired device cannot set a stop descriptor; the local route opens, closes and reports a failure', async t => {
  const { world, context, start } = machine(t)
  const { service } = await start()
  world.pids.add(71)
  const table = routes(context, service)
  const call = (method, route, request) => table.find(entry => entry.method === method && entry.path === route).handler({ params: {}, query: new URLSearchParams(), ...request })
  const { id } = await call('POST', '/api/previews', { body: branch('one', 5001, { stop: { pid: 71 } }) })
  assert.equal(await call('DELETE', '/api/previews/:id', { params: { id } }), undefined)
  assert.deepEqual(world.signals, [])
  await call('POST', '/local/preview', { body: { open: branch('two', 5002, { stop: { pid: 71 } }) } })
  const [listed] = await call('GET', '/api/previews', { query: new URLSearchParams({ project: 'aaa' }) })
  assert.deepEqual([listed.name, 'stop' in listed], ['two', false])
  assert.deepEqual(await call('POST', '/local/preview', { body: { close: { project: 'aaa', name: 'two' } } }), { closed: [listed.id] })
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
  const failed = { project: 'aaa', name: 'three', reason: 'no answer' }
  await call('POST', '/local/preview', { body: { failed } })
  assert.deepEqual(world.events.at(-1), { stream: 'system', kind: 'previews', data: { failed } })
  await assert.rejects(call('POST', '/local/preview', { body: { failed: { ...failed, project: 'other' } } }), { statusCode: 404 })
  assert.throws(() => call('POST', '/local/preview', {}), { statusCode: 400 })
  assert.deepEqual(table.map(({ local }) => Boolean(local)), [false, false, false, true, true])
})

test('without a public base the address opens through the private listener', async t => {
  const { world, start } = machine(t, { 'hyper-preview-base': '-' })
  const upstream = http.createServer((req, res) => res.end('screen'))
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => { upstream.closeAllConnections(); upstream.close() })
  const { service } = await start()
  const { port } = upstream.address()
  world.ports.add(port)
  const { url } = await service.open(branch('one', port))
  assert.equal(url, `http://one--shop.localhost:${service.port}`)
  const text = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: service.port, headers: { host: new URL(url).host }, agent: false }, async res => resolve(String(Buffer.concat(await res.toArray())))).on('error', reject)
  })
  assert.equal(text, 'screen')
})
