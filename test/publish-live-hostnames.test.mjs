import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { createRuns } from '../src/publish-domain.mjs'
import { allowRoute } from '../src/publish-external-allow.mjs'
import { create as createExternalHost } from '../src/publish-external-hostname.mjs'
import { create, routes } from '../src/publish-live.mjs'
import { createLiveStore } from '../src/publish-live-store.mjs'
import { openHosts } from '../src/publish-sites.mjs'

const HOST = 'shop.example.com', KEPT = 'www.example.com', TOKEN = 'secret-token-0123456789-abcdefghijklmnopqrstu'
const ZONE = { id: 'z1', name: 'example.com' }, BASE = 'preview.example.com'
const PREVIEW = { base: BASE, port: 4601, tokenFile: '/private/token' }, EXTERNAL = { host: 'home.example.net', port: 4603, tokenFile: '/private/external' }
const site = host => ({ host, port: 4601, tokenFile: '/private/token' })
const no = reason => () => ({ ok: false, reason })
const tick = () => new Promise(resolve => setImmediate(resolve))
async function until(holds) {
  for (let n = 0; n < 500; n++) { if (holds()) return; await tick() }
  assert.fail('it did not happen')
}

// The live service of a server with two projects. The store is a real one in a temporary folder; the DNS provider, the
// proxy and the preview domain are in memory. `answers` replaces a call, and `sites` is what the proxy serves.
async function machine(t, { connected = true, names = {}, answers = {}, hosting = true } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-hosts-'))
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  const project = (id, hosts = []) => store.write(id, { ...store.read(id), hosts, hostStates: Object.fromEntries(hosts.map(host => [host, { connected: true }])) })
  project('app', [KEPT])
  project('blog', ['blog.example.com'])
  const world = { answers, calls: [], events: [], records: new Set([KEPT, 'blog.example.com']), certificates: new Set([KEPT, 'blog.example.com']), connection: connected ? { base: BASE, zone: ZONE, token: TOKEN } : null,
    sites: [KEPT, 'blog.example.com'] }
  const call = (name, effect = () => {}) => async (input, ...rest) => {
    world.calls.push([name, input])
    const answer = await (world.answers[name]?.(input, ...rest) ?? { ok: true })
    if (answer.ok) effect(input)
    return answer
  }
  // As src/publish-sites.mjs: a name that failed is no site.
  const saved = () => store.projects().flatMap(id => openHosts(store.read(id)))
  const context = {
    env: {}, clock: Date.now, settings: { 'web-hostnames': 'control.example.com', 'publish-external-hostname': '-' },
    journal: { append: (stream, kind, data) => world.events.push({ stream, kind, data }) },
    services: {
      projects: { find: async id => ['app', 'blog'].includes(id) && !world.removed ? { id, name: id, root: '/srv' } : undefined },
      domain: { connection: async () => world.connection },
    },
    deps: {
      projectAccess: async () => { if (!hosting) throw new Error('no users'); return {} },
      live: { store, every: () => () => {}, units: { list: async () => ({ ok: true, units: [] }), running: async () => ({ ok: true, running: true }) } },
      liveHosts: {
        settings: async () => ({ 'publish-external-hostname': 'remote.example.com', 'web-hostnames': '-', ...names }),
        networkInterfaces: () => ({ eth0: [{ address: '203.0.113.7' }] }), networkAddresses: async () => [], publicAddresses: () => world.addresses ?? ['203.0.113.7'],
        writtenAddresses: async () => ['127.0.0.1', '203.0.113.7'],
        connectedSites: async () => world.connection ? { preview: PREVIEW, external: EXTERNAL, products: saved().map(site) } : { external: EXTERNAL },
        putRecord: call('putRecord', ({ host }) => world.records.add(host)),
        removeRecord: call('removeRecord', ({ host }) => world.records.delete(host)),
        configure: call('configure', ({ products = [] }) => { world.sites = products.map(({ host }) => host) }),
        waitCertificate: call('waitCertificate', ({ name }) => world.certificates.add(name)),
        dropCertificate: call('dropCertificate', ({ name }) => world.certificates.delete(name)),
      },
    },
  }
  const live = context.services.live = await create(context)
  t.after(async () => { await live.dispose(); rmSync(base, { recursive: true, force: true }) })
  const table = routes(context, live)
  // Answers {status, error} for a refusal.
  const ask = (name, params = {}, body) => {
    const { method, path: at } = CONTRACT.routes[name]
    return table.find(route => route.method === method && route.path === at).handler({ params: { id: 'app', ...params }, body })
      .catch(({ statusCode, message }) => ({ status: statusCode, error: message }))
  }
  const settled = async () => {
    for (let n = 0; n < 500; n++) {
      const state = await live.hosts.list('app')
      if (!state.names.some(({ state }) => state === 'connecting')) return state
      await tick()
    }
    assert.fail('the change did not end')
  }
  return { world, store, live, context, ask, settled, called: () => world.calls.map(([name]) => name), hosts: () => store.read('app').hosts }
}

test('a name is kept only after its record, its site and its certificate', async t => {
  const { world, ask, settled, called, hosts, live } = await machine(t)
  let ready
  world.answers.waitCertificate = () => { assert.deepEqual(hosts(), [KEPT]); return new Promise(resolve => { ready = () => resolve({ ok: true }) }) }
  const answer = await ask('addLiveHost', {}, { host: ' Shop.Example.com. ' })
  assert.deepEqual(answer, { zone: 'example.com', names: [{ host: HOST, state: 'connecting' }, { host: KEPT, state: 'connected' }], failed: null })
  await until(() => ready)
  assert.deepEqual([hosts(), world.events], [[KEPT], []])
  ready()
  assert.deepEqual((await settled()).names, [{ host: HOST, state: 'connected' }, { host: KEPT, state: 'connected' }])
  assert.deepEqual(called(), ['putRecord', 'configure', 'waitCertificate'])
  assert.deepEqual(world.calls[0][1], { token: TOKEN, zone: ZONE, host: HOST, addresses: ['203.0.113.7'] })
  // Every other site stays, and no address is widened.
  assert.deepEqual(world.calls[1][1], { preview: PREVIEW, external: EXTERNAL, products: [site(KEPT), site('blog.example.com'), site(HOST)], bind: ['127.0.0.1', '203.0.113.7'] })
  assert.deepEqual(hosts(), [HOST, KEPT])
  assert.deepEqual(world.events, [{ stream: 'room:app', kind: 'live', data: { change: 'hosts', host: HOST } }])
  assert.ok(CONTRACT.liveChanges.includes('hosts'))
  assert.deepEqual(await live.hosts.addresses('app'), [`https://${HOST}`, `https://${KEPT}`])
})

test('a name that cannot be the product\'s is refused with the reason and nothing is written', async t => {
  const { world, ask, called, store, context } = await machine(t)
  const before = JSON.stringify([store.read('app'), store.read('blog')])
  for (const [host, reason] of [
    ['shop.example.org', /zone example\.com/], ['notexample.com', /zone example\.com/],
    [BASE, /preview base/], [`a.${BASE}`, /preview base/],
    ['remote.example.com', /external host name/], ['a.remote.example.com', /external host name/],
    ['control.example.com', /control address/], ['a.control.example.com', /control address/],
    ['blog.example.com', /Another project/], [KEPT, /already/],
  ]) {
    const { status, error } = await ask('addLiveHost', {}, { host })
    assert.equal(status, 409, host)
    assert.match(error, reason)
  }
  for (const host of [undefined, 5, '', '-', 'shop', '*.example.com', 'a b.example.com', '203.0.113.7']) assert.equal((await ask('addLiveHost', {}, { host })).status, 400, String(host))
  world.connection = null
  const { status, error } = await ask('addLiveHost', {}, { host: HOST })
  assert.equal(status, 409)
  assert.match(error, /No preview domain/)
  assert.deepEqual([called(), world.events, JSON.stringify([store.read('app'), store.read('blog')])], [[], [], before])
  // The refusal ended, so the next change of the proxy may begin.
  await createRuns({ services: context.services, subject: 'other', publish: () => {} }).begin('connect', async () => async () => {})
})

test('a server that hosts nothing adds no name', async t => {
  const { ask, called } = await machine(t, { hosting: false })
  assert.equal((await ask('addLiveHost', {}, { host: HOST })).status, 409)
  assert.deepEqual(called(), [])
})

test('a name that fails at any step is not kept, its record goes and the other sites still answer', async t => {
  const boom = () => { throw Object.assign(new Error(`leaks ${TOKEN}`), { code: 'EIO' }) }
  for (const [answers, undone] of [
    [{ putRecord: no('No DNS.') }, ['removeRecord', 'dropCertificate']],
    [{ configure: no('No proxy.') }, ['removeRecord', 'dropCertificate']],
    [{ waitCertificate: no('No certificate.') }, ['configure', 'removeRecord', 'dropCertificate']],
    [{ waitCertificate: boom }, ['configure', 'removeRecord', 'dropCertificate']],
  ]) {
    const { world, ask, settled, called, hosts } = await machine(t, { answers })
    await ask('addLiveHost', {}, { host: HOST })
    const { names, failed } = await settled()
    const [step] = Object.keys(answers)
    assert.deepEqual([names, hosts()], [[{ host: KEPT, state: 'connected' }], [KEPT]], step)
    assert.equal(failed.host, HOST)
    assert.ok(failed.reason && !failed.reason.includes(TOKEN), failed.reason)
    assert.deepEqual(world.events.map(({ data }) => data), [{ change: 'hosts', ...failed }])
    assert.deepEqual(called().slice(called().indexOf(step) + 1), undone, step)
    assert.deepEqual([[...world.records], [...world.certificates], world.sites], Array(3).fill([KEPT, 'blog.example.com']), step)
    // The next try begins without the old reason.
    world.answers = {}
    assert.equal((await ask('addLiveHost', {}, { host: HOST })).failed, null)
    assert.equal((await settled()).names[0].state, 'connected')
  }
})

test('a name of a project that was removed meanwhile is not kept, and a server without a public address says so', async t => {
  const gone = await machine(t)
  gone.world.answers.waitCertificate = () => { gone.world.removed = true; return { ok: true } }
  await gone.ask('addLiveHost', {}, { host: HOST })
  await gone.settled()
  assert.deepEqual([gone.hosts(), gone.world.records.has(HOST)], [[KEPT], false])
  const inside = await machine(t)
  inside.world.addresses = []
  await inside.ask('addLiveHost', {}, { host: HOST })
  assert.match((await inside.settled()).failed.reason, /public address/)
  assert.deepEqual(inside.called(), [])
})

test('a server that stops takes back a name in progress', async t => {
  const { world, live, ask, hosts, called } = await machine(t, { answers: { waitCertificate: (_input, { sleep }) => sleep(60_000) } })
  await ask('addLiveHost', {}, { host: HOST })
  await until(() => called().includes('waitCertificate'))
  await live.dispose()
  assert.deepEqual([hosts(), world.records.has(HOST), world.sites.includes(HOST)], [[KEPT], false, false])
})

test('removing a name removes its record, its site and its certificate', async t => {
  const { world, ask, called, hosts, live } = await machine(t)
  world.answers.removeRecord = () => { assert.deepEqual(hosts(), [], 'the name does not answer any more'); return { ok: true } }
  assert.deepEqual(await ask('removeLiveHost', { host: KEPT }), { zone: 'example.com', names: [], failed: null })
  assert.deepEqual(called(), ['removeRecord', 'configure', 'dropCertificate'])
  assert.deepEqual([[...world.records], world.sites, [...world.certificates]], Array(3).fill(['blog.example.com']))
  assert.deepEqual(await live.hosts.addresses('app'), [])
  for (const host of [KEPT, 'blog.example.com']) assert.equal((await ask('removeLiveHost', { host })).status, 404, host)
  assert.equal(world.calls.length, 3)
})

test('what is left of a removed name is told, and without the token the saved name is removed alone', async t => {
  const left = await machine(t, { answers: { removeRecord: no('No DNS.') } })
  const { names, failed } = await left.ask('removeLiveHost', { host: KEPT })
  assert.deepEqual([names, failed.host, left.world.sites], [[], KEPT, ['blog.example.com']])
  assert.match(failed.reason, /No DNS\..*www\.example\.com/)
  assert.deepEqual(left.called(), ['removeRecord', 'configure', 'dropCertificate'])

  const without = await machine(t, { connected: false })
  without.store.write('app', { ...without.store.read('app'), hostStates: {} })
  assert.match((await without.ask('liveHosts')).names[0].reason, /No preview domain/)
  assert.deepEqual(await without.live.hosts.remove('app', KEPT), { ok: true })
  assert.deepEqual([without.called(), without.hosts()], [[], []])
})

test('one change of the proxy runs at a time, whoever began it', async t => {
  const { world, context, ask, settled, called } = await machine(t)
  const other = createRuns({ services: context.services, subject: 'preview domain', publish: () => {} })
  let end
  await other.begin('connect', async () => () => new Promise(resolve => { end = resolve }))
  for (const [name, params, body] of [['addLiveHost', {}, { host: HOST }], ['removeLiveHost', { host: KEPT }]]) {
    const { status, error } = await ask(name, params, body)
    assert.equal(status, 409)
    assert.match(error, /preview domain is being changed/)
  }
  assert.deepEqual(called(), [])
  await until(() => end)
  end()
  await other.ended()
  await tick()
  let ready
  world.answers.waitCertificate = () => new Promise(resolve => { ready = () => resolve({ ok: true }) })
  await ask('addLiveHost', {}, { host: HOST })
  await until(() => ready)
  await assert.rejects(other.begin('connect', async () => async () => {}), { statusCode: 409, message: /host name of a product is being changed/ })
  ready()
  await settled()
})

test('a kept name that is not connected says why and can be tried again', async t => {
  const { store, ask, settled, hosts } = await machine(t, { answers: { putRecord: no('A record is in the way.') } })
  store.write('app', { ...store.read('app'), hosts: ['old.example.org', KEPT], hostStates: {} })
  const { names } = await ask('liveHosts')
  assert.deepEqual(names.map(({ state }) => state), ['unconnected', 'unconnected'])
  assert.match(names[0].reason, /zone example\.com/)
  assert.match(names[1].reason, /Add it again/)
  await ask('addLiveHost', {}, { host: KEPT })
  assert.match((await settled()).names[1].reason, /in the way/)
  assert.deepEqual(hosts(), ['old.example.org', KEPT])
})

test('a kept name that fails again does not answer, also after the next change of the proxy', async t => {
  for (const [answers, hostStates] of [[{ putRecord: no('No DNS.') }, {}], [{ waitCertificate: no('No certificate.') }, {}], [{ waitCertificate: no('No certificate.') }, { [KEPT]: { reason: 'Earlier.' } }]]) {
    const { world, store, ask, settled } = await machine(t, { answers })
    store.write('app', { ...store.read('app'), hostStates })
    await ask('addLiveHost', {}, { host: KEPT })
    assert.equal((await settled()).names[0].state, 'unconnected')
    assert.deepEqual([world.sites, [...world.records], [...world.certificates]], Array(3).fill(['blog.example.com']))
    world.answers = {}
    await ask('addLiveHost', {}, { host: HOST })
    await settled()
    assert.deepEqual(world.sites, ['blog.example.com', HOST])
    await ask('addLiveHost', {}, { host: KEPT })
    assert.ok((await settled()).names.every(({ state }) => state === 'connected'))
    assert.ok(world.sites.includes(KEPT))
  }
})

test('a name that failed reaches no product even when the proxy keeps its site, and the other names still do', async t => {
  const { world, store, live, ask, settled } = await machine(t, { answers: { putRecord: no('No DNS.'), configure: no('No proxy.') } })
  store.write('app', { ...store.read('app'), hosts: [HOST, KEPT], hostStates: { [HOST]: { connected: true } } })
  assert.equal((await live.route({ host: KEPT })).project, 'app')
  await ask('addLiveHost', {}, { host: KEPT })
  assert.match((await settled()).names.find(({ host }) => host === KEPT).reason, /No DNS\..*No proxy\./)
  assert.ok(world.sites.includes(KEPT), 'the proxy went back to the configuration with its site')
  assert.equal(await live.route({ host: KEPT }), undefined)
  assert.deepEqual([(await live.route({ host: HOST })).project, (await live.route({ host: 'blog.example.com' })).project], ['app', 'blog'])
  // It answers again once it is connected.
  world.answers = {}
  await ask('addLiveHost', {}, { host: KEPT })
  await settled()
  assert.equal((await live.route({ host: KEPT })).project, 'app')
})

test('an external host name that is or lies above a product\'s name is refused', async t => {
  const { context, called } = await machine(t)
  const external = createExternalHost({ ...context, externalListener: {}, deps: { externalHost: {
    settings: { read: async () => ({ host: '-', base: '-', hosts: '-' }) }, fs: { readFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) } },
  } } })
  for (const host of [KEPT, 'example.com']) await assert.rejects(external.connect({ host, token: TOKEN }), { statusCode: 409, message: /www\.example\.com|blog\.example\.com/ })
  assert.deepEqual(called(), [])
})

test('an external session reaches no route of the host names', () => {
  const grant = { id: 'x', projects: new Set(['app']), lobby: true }
  for (const name of ['liveHosts', 'addLiveHost', 'removeLiveHost']) {
    const { method, path: at } = CONTRACT.routes[name]
    assert.ok(!allowRoute(method, at.replace(':id', 'app').replace(':host', KEPT), grant), name)
  }
})
