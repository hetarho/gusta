import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, ownerDir } from '../src/web-contract.mjs'
import { create, domainCLI, publicAddresses, routes } from '../src/publish-domain.mjs'
import { createLiveHosts } from '../src/publish-live-hostnames.mjs'
import { create as createPreviews } from '../src/publish-previews.mjs'
import { connectedSites, openHosts } from '../src/publish-sites.mjs'
import { machineFile } from '../src/project-registry.mjs'
import { vibeSettings } from '../src/settings.mjs'

const TOKEN = 'secret-token-0123456789-abcdefghijklmnopqrstu'
const BASE = 'preview.example.com'
const ZONE = { id: 'z1', name: 'example.com' }
const TOKEN_FILE = machineFile('hyper-dns-token')
const STEPS = ['token', 'address', 'record', 'proxy', 'certificate', 'base']

// A server whose files, settings, DNS provider, proxy and previews are in memory. `answers` replaces a call.
function machine({ base = '-', answers = {} } = {}) {
  const world = { base, files: new Map(), writes: [], calls: [], events: [], listening: base, answers }
  const call = (name, fallback = { ok: true }) => async (...args) => {
    world.calls.push([name, ...args])
    return world.answers[name] ? world.answers[name](...args) : fallback
  }
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  const fs = {
    mkdir: async () => {},
    readFile: async file => { if (!world.files.has(file)) throw missing(); return world.files.get(file).text },
    writeFile: async (file, text, { mode } = {}) => { world.writes.push({ file, text, mode }); world.files.set(file, { text, mode }) },
    rename: async (from, to) => { world.files.set(to, world.files.get(from)); world.files.delete(from); world.writes.find(write => write.file === from).file = to },
    rm: async file => { world.files.delete(file) },
  }
  const context = {
    env: { XDG_STATE_HOME: '/state', XDG_DATA_HOME: '/data' },
    settings: { 'publish-preview-port': '4601' },
    journal: { append: (stream, kind, data) => world.events.push({ stream, kind, data }), since: () => world.events },
    services: { previews: { port: 4601, rebase: async next => { await world.answers.rebase?.(next); world.listening = next } } },
    deps: { domain: {
      fs,
      settings: { read: async () => world.base, write: async next => { await world.answers.write?.(next); world.base = next } },
      networkInterfaces: () => { world.calls.push(['networkInterfaces']); return { eth0: [{ address: '203.0.113.7' }], tailscale0: [{ address: '100.101.102.103' }] } },
      networkAddresses: call('networkAddresses', []),
      publicAddresses: () => world.answers.addresses ?? ['203.0.113.7'],
      checkToken: call('checkToken', { ok: true, zone: ZONE }),
      putWildcard: call('putWildcard'), removeWildcard: call('removeWildcard'),
      ensureProxy: call('ensureProxy'), configure: call('configure', { ok: true, ownerOnly: 'Open TCP 443.' }),
      refresh: call('refresh', { ok: true, changed: false }),
      waitCertificate: call('waitCertificate'), remove: call('remove'),
      connectedSites: async context => ({
        ...await connectedSites(context, { fs, readSettings: async () => ({ 'publish-preview-base': world.base, 'publish-external-hostname': '-' }), readHosts: () => openHosts({ hosts: world.hosts ?? [], hostStates: world.hostStates }) }),
        ...(world.external && { external: world.external }),
      }),
      writtenAddresses: async () => world.written ?? null,
    } },
  }
  const start = () => context.services.domain = create(context)
  return { world, context, start }
}
const called = world => world.calls.map(([name]) => name)
const said = world => world.events.map(({ data: { step, state } }) => `${step} ${state}`)
const settled = async service => {
  for (let n = 0; n < 5000; n++) {
    const status = await service.status()
    if (status.state !== 'connecting') return status
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail('the run did not end')
}
const connected = async (options) => {
  const all = machine(options)
  const service = all.start()
  await service.connect({ base: BASE, token: TOKEN })
  assert.deepEqual(await settled(service), { base: BASE, state: 'connected' })
  return { ...all, service }
}

test('connecting runs the steps in order, reports each and gives previews their public address', async t => {
  const { world, context, start } = machine()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-domain-'))
  const previews = await createPreviews({
    ...context, env: { XDG_STATE_HOME: dir }, root: '/srv', clock: Date.now, services: {},
    settings: { 'web-bind': '127.0.0.1', 'web-hostnames': '-', 'web-port': '4600', 'publish-preview-port': '0', 'publish-preview-base': '-' },
    deps: { previews: { connects: async () => true } },
  })
  t.after(async () => { await previews.dispose(); rmSync(dir, { recursive: true, force: true }) })
  context.services.previews = previews
  const service = start()
  assert.deepEqual(await service.status(), { base: '-', state: 'none' })
  assert.equal((await service.connect({ base: 'Preview.Example.com.', token: ` ${TOKEN}\n` })).state, 'connecting')
  await assert.rejects(service.connect({ base: BASE, token: TOKEN }), { statusCode: 409 })
  assert.deepEqual(await settled(service), { base: BASE, state: 'connected' })
  assert.deepEqual(said(world), STEPS.flatMap(step => [`${step} started`, `${step} done`]))
  assert.ok(world.events.every(({ stream, kind, data }) => stream === 'system' && kind === 'domain' && data.action === 'connect'))
  assert.equal(world.events.find(({ data }) => data.step === 'proxy' && data.state === 'done').data.ownerOnly, 'Open TCP 443.')
  assert.deepEqual(called(world), ['checkToken', 'networkInterfaces', 'putWildcard', 'ensureProxy', 'networkAddresses', 'configure', 'waitCertificate'])
  const input = name => world.calls.find(call => call[0] === name)[1]
  assert.deepEqual(input('putWildcard'), { token: TOKEN, zone: ZONE, base: BASE, addresses: ['203.0.113.7'] })
  assert.deepEqual(input('configure'), { preview: { base: BASE, port: previews.port, tokenFile: TOKEN_FILE }, bind: [] })
  assert.deepEqual(input('waitCertificate'), { name: `check.${BASE}` })
  assert.equal(world.base, BASE)
  const { url } = await previews.open({ project: 'shop', kind: 'branch', name: 'one', port: 5001 })
  assert.equal(url, `https://one--shop.${BASE}`)
  await assert.rejects(service.connect({ base: 'other.example.com', token: TOKEN, replace: true }), { statusCode: 409 }, 'a connected domain is disconnected first')
})

test('on a private network the proxy gets the other addresses, from one question to the client and one to the interfaces', async () => {
  const { world } = await connected({ answers: { networkAddresses: () => ['100.101.102.103'] } })
  assert.deepEqual(world.calls.find(([name]) => name === 'configure')[1].bind, ['127.0.0.1', '203.0.113.7'])
  // Every call of the run: none of them touches the control address.
  assert.deepEqual(called(world), ['checkToken', 'networkInterfaces', 'putWildcard', 'ensureProxy', 'networkAddresses', 'configure', 'waitCertificate'])
})

// The next server start on the same machine, after `connected`.
async function restarted(all) {
  all.world.calls.length = 0
  all.world.events.length = 0
  all.world.writes.length = 0
  const service = all.start()
  await service.dispose()
  return service
}

test('a server start with a connected domain refreshes the proxy, and other runs wait for it', async () => {
  const all = await connected({ answers: { networkAddresses: () => ['100.101.102.103'] } })
  let finish
  all.world.answers.refresh = async ({ bind }) => {
    assert.deepEqual(await bind(), ['127.0.0.1', '203.0.113.7'])
    await new Promise(resolve => { finish = resolve })
    return { ok: true, changed: true }
  }
  all.world.calls.length = 0
  all.world.events.length = 0
  const service = all.start()
  while (!finish) await new Promise(resolve => setImmediate(resolve))
  const [, input] = all.world.calls.find(([name]) => name === 'refresh')
  assert.deepEqual(input.preview, { base: BASE, port: 4601, tokenFile: TOKEN_FILE })
  const disconnecting = service.disconnect()
  for (let n = 0; n < 20; n++) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(called(all.world), ['refresh', 'networkInterfaces', 'networkAddresses'])
  finish()
  assert.deepEqual(await disconnecting, { base: '-', state: 'none' })
  assert.ok(all.world.events.every(({ kind }) => kind === 'domain'), 'a successful refresh reports nothing')
})

test('a server start without a connected domain or with a base set by hand reads and writes nothing', async () => {
  for (const base of ['-', 'old.example.net']) {
    const all = machine({ base })
    await restarted(all)
    assert.deepEqual([all.world.calls, all.world.writes, all.world.events], [[], [], []], base)
  }
  // A connection whose base was since changed by hand is not this server's to refresh.
  const all = await connected()
  all.world.base = 'old.example.net'
  await restarted(all)
  assert.deepEqual([all.world.calls, all.world.writes, all.world.events], [[], [], []])
})

test('a refresh that fails keeps the connection and reports one event', async () => {
  const boom = () => { throw Object.assign(new Error(`leaks ${TOKEN}`), { code: 'EIO' }) }
  for (const [refresh, expected] of [[() => ({ ok: false, reason: 'No sudo.' }), /^No sudo\.$/], [boom, /EIO/]]) {
    const all = await connected()
    all.world.answers.refresh = refresh
    const files = [...all.world.files]
    const service = await restarted(all)
    assert.deepEqual(all.world.events.map(({ stream, kind }) => [stream, kind]), [['system', 'domain-refresh']])
    const { reason, ...event } = all.world.events[0].data
    assert.deepEqual(event, { action: 'refresh', step: 'proxy', state: 'failed' })
    assert.ok(expected.test(reason) && !reason.includes(TOKEN), reason)
    assert.deepEqual(called(all.world), ['refresh'])
    assert.deepEqual([[...all.world.files], all.world.writes, all.world.base], [files, [], BASE])
    assert.deepEqual(await service.status(), { base: BASE, state: 'connected' })
  }
})

test('a failing step stops the run, undoes the steps before it and keeps the previous base', async () => {
  const no = () => ({ ok: false, reason: 'It said no.' })
  const boom = () => { throw Object.assign(new Error(`leaks ${TOKEN}`), { code: 'EIO' }) }
  const cases = [
    ['token', { checkToken: no }, []],
    ['address', { addresses: [] }, []],
    ['record', { putWildcard: no }, ['removeWildcard']],
    ['proxy', { ensureProxy: no }, ['removeWildcard']],
    ['proxy', { configure: no }, ['remove', 'removeWildcard']],
    ['certificate', { waitCertificate: boom }, ['remove', 'removeWildcard']],
    ['base', { write: next => next === BASE && boom() }, ['remove', 'removeWildcard']],
    ['base', { rebase: boom }, ['remove', 'removeWildcard']],
  ]
  for (const [step, answers, undone] of cases) {
    const { world, start } = machine({ base: 'old.example.net', answers })
    const service = start()
    await service.connect({ base: BASE, token: TOKEN, replace: true })
    assert.deepEqual(await settled(service), { base: 'old.example.net', state: 'failed' }, step)
    const { data } = world.events.at(-1)
    assert.deepEqual([data.step, data.state], [step, 'failed'])
    assert.ok(data.reason.length > 5 && !data.reason.includes(TOKEN), data.reason)
    assert.deepEqual(called(world).filter(name => name.startsWith('remove')), undone, step)
    assert.deepEqual([world.files.size, world.listening], [0, 'old.example.net'], step)
    assert.equal((await start().status()).state, 'manual', 'after a restart')
  }
})

test('what could not be undone is named, and a new connect is still possible', async () => {
  const { world, start } = machine({ answers: { configure: () => ({ ok: false, reason: 'No.' }), remove: () => ({ ok: false, reason: 'No sudo.' }), removeWildcard: () => ({ ok: false, reason: 'No DNS.' }) } })
  const service = start()
  await service.connect({ base: BASE, token: TOKEN })
  await settled(service)
  const { reason } = world.events.at(-1).data
  for (const part of ['No.', 'No sudo.', 'No DNS.', `*.${BASE}`]) assert.ok(reason.includes(part), reason)
  assert.equal(world.files.has(TOKEN_FILE), false)
  assert.equal((await start().status()).state, 'failed', 'the proxy is still there after a restart')
  world.answers = {}
  await service.connect({ base: BASE, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
})

test('the token is written to its private file only and is in no event or answer', async () => {
  const { world, context, start, service } = await connected()
  const table = routes(context, service)
  const ask = (method, route, body) => table.find(entry => entry.method === method && entry.path === route).handler({ body })
  const { steps, ...answer } = await ask('GET', '/api/domain')
  assert.deepEqual(answer, { base: BASE, state: 'connected' })
  // A page that opens after the run, or after a restart, reads what the events told.
  assert.deepEqual(steps, world.events.map(({ data }) => data))
  assert.deepEqual((await routes(context, start())[0].handler({})).steps, steps)
  const answers = [await ask('GET', CONTRACT.localRoutes.domain), await service.status(), await ask('DELETE', '/api/domain')]
  answers.push(await ask('POST', '/api/domain', { base: BASE, token: TOKEN }), await settled(service), await ask('POST', CONTRACT.localRoutes.domain, { disconnect: true }))
  const holding = world.writes.filter(({ text }) => text.includes(TOKEN))
  assert.equal(holding.length, 2)
  // What the proxy reads.
  for (const { file, text, mode } of holding) assert.deepEqual([file, text, mode], [TOKEN_FILE, `CF_API_TOKEN=${TOKEN}\n`, 0o600])
  assert.ok(world.writes.every(({ file }) => !file.startsWith(ownerDir(context.env))))
  assert.ok(!JSON.stringify([world.events, answers, world.base]).includes(TOKEN))
  assert.deepEqual(table.map(({ local }) => Boolean(local)), [false, false, false, true, true])
})

test('disconnecting closes the previews first and removes the record, the site and the token', async () => {
  const { world, service, start } = await connected()
  world.calls.length = world.events.length = 0
  world.answers.removeWildcard = () => { assert.equal(world.listening, '-'); return { ok: true } }
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'none' })
  assert.deepEqual(world.calls.map(([name, input]) => [name, input.base]), [['removeWildcard', BASE], ['remove', undefined]])
  assert.deepEqual([world.files.size, world.base, world.listening], [0, '-', '-'])
  assert.deepEqual(said(world), ['base', 'record', 'proxy', 'token'].flatMap(step => [`${step} started`, `${step} done`]))
  assert.deepEqual(await start().disconnect(), { base: '-', state: 'none' }, 'nothing left to do')
})

test('a disconnect that fails partway goes on, deletes the token and can be repeated', async () => {
  const { world, service } = await connected()
  world.answers = { removeWildcard: () => ({ ok: false, reason: 'Token revoked.' }), remove: () => ({ ok: false, reason: 'No sudo.' }) }
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'failed' })
  assert.equal(world.files.has(TOKEN_FILE), false)
  assert.ok(world.events.some(({ data }) => data.step === 'record' && data.state === 'failed' && data.reason.includes(`*.${BASE}`)))
  world.answers = {}
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'none' })
  assert.equal(world.files.size, 0)
})

const EXTERNAL = { host: 'home.example.net', port: 4603, tokenFile: '/private/external-token' }
const sent = (world, name) => world.calls.find(call => call[0] === name)?.[1]

test('connecting, refreshing and disconnecting the preview domain keep a connected external site', async () => {
  const all = machine({ answers: { networkAddresses: () => ['100.101.102.103'] } })
  const { world, start } = all
  world.external = EXTERNAL
  const first = start()
  await first.connect({ base: BASE, token: TOKEN })
  await settled(first)
  const preview = { base: BASE, port: 4601, tokenFile: TOKEN_FILE }
  assert.deepEqual(sent(world, 'configure'), { preview, external: EXTERNAL, bind: ['127.0.0.1', '203.0.113.7'] })

  await restarted(all)
  const { bind, ...sites } = sent(world, 'refresh')
  assert.deepEqual(sites, { preview, external: EXTERNAL })

  const service = start()
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'none' })
  const { bind: rebind, ...left } = sent(world, 'remove')
  assert.deepEqual(left, { external: EXTERNAL, written: undefined })
  assert.deepEqual(await rebind(), ['127.0.0.1', '203.0.113.7'])

  // The external site alone is refreshed too.
  await restarted(all)
  assert.deepEqual(sent(world, 'refresh').external, EXTERNAL)
  assert.equal('preview' in sent(world, 'refresh'), false)
})

test('a refresh and a connect keep the product sites, and a disconnect takes them away with their token', async () => {
  const all = await connected()
  const { world, start } = all
  const products = [{ host: 'shop.example.com', port: 4601, tokenFile: TOKEN_FILE }]
  const preview = { base: BASE, port: 4601, tokenFile: TOKEN_FILE }
  Object.assign(world, { external: EXTERNAL, hosts: ['shop.example.com'] })
  await restarted(all)
  const { bind, ...sites } = sent(world, 'refresh')
  assert.deepEqual(sites, { preview, external: EXTERNAL, products })

  // The token was lost: the domain is connected again while its names are served.
  world.files.delete(TOKEN_FILE)
  const service = start()
  await service.connect({ base: BASE, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
  assert.deepEqual(sent(world, 'configure'), { preview, external: EXTERNAL, products, bind: [] })

  await service.disconnect()
  const { external, products: left } = sent(world, 'remove')
  assert.deepEqual([external, left], [EXTERNAL, undefined])
})

test('a domain connected again after a disconnect serves the saved product names of its zone', async () => {
  const { world, service } = await connected()
  world.hosts = ['shop.example.com', 'shop.example.org']
  await service.disconnect()
  const products = [{ host: 'shop.example.com', port: 4601, tokenFile: TOKEN_FILE }]
  // Until the last step the setting names no base, or one set by hand.
  for (const base of ['-', 'old.example.net']) {
    Object.assign(world, { base })
    world.calls.length = 0
    await service.connect({ base: BASE, token: TOKEN, replace: true })
    assert.deepEqual(await settled(service), { base: BASE, state: 'connected' })
    assert.deepEqual(sent(world, 'configure'), { preview: { base: BASE, port: 4601, tokenFile: TOKEN_FILE }, products, bind: [] }, base)
    await service.disconnect()
  }
})

// Gives the server the host names of one product. The record is in memory, and the calls are those of the server.
function withHosts({ world, context }, hosts, hostStates = {}) {
  let record = { hosts, hostStates }
  const call = name => async (...args) => { world.calls.push([name, ...args]); return world.answers[name]?.(...args) ?? { ok: true } }
  const deps = context.deps.domain
  const names = createLiveHosts({
    env: context.env, settings: context.settings, services: context.services, unavailable: null, tell: (project, data) => world.told.push(data),
    store: { projects: () => ['app'], read: () => record, write: (_project, next) => { record = next; Object.assign(world, next) } },
    deps: { settings: async () => ({}), networkInterfaces: deps.networkInterfaces, networkAddresses: deps.networkAddresses, publicAddresses: deps.publicAddresses, connectedSites: deps.connectedSites,
      writtenAddresses: deps.writtenAddresses, configure: deps.configure, waitCertificate: deps.waitCertificate, putRecord: call('putRecord'), removeRecord: call('removeRecord'), dropCertificate: call('dropCertificate') },
  })
  Object.assign(world, { hosts, hostStates, told: [] })
  context.services.live = { hosts: names }
  const settledNames = async () => {
    for (let n = 0; n < 500; n++) {
      const { names: list } = await names.list('app')
      if (!list.some(({ state }) => state === 'connecting')) return list
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.fail('the names were not settled')
  }
  // The names are connected again after the run of the domain has ended. Each of the `count` tells its own end.
  const reconnected = async count => {
    for (let n = 0; n < 5000 && world.told.length < count; n++) await new Promise(resolve => setImmediate(resolve))
    assert.equal(world.told.length, count, 'the names were not connected again')
    return settledNames()
  }
  return { names, settledNames, reconnected, record: () => record }
}
const inputs = (world, name) => world.calls.filter(call => call[0] === name).map(([, input]) => input)

test('a disconnect cleans every product name before the token goes, and a connect connects those of its zone again', async () => {
  const all = await connected()
  const { world, service } = all
  const { settledNames, reconnected, record } = withHosts(all, ['shop.example.com', 'shop.example.org', 'www.example.com'], { 'shop.example.com': { connected: true }, 'www.example.com': { connected: true } })
  world.calls.length = world.events.length = 0
  world.answers.removeRecord = world.answers.dropCertificate = () => { assert.ok(world.files.has(TOKEN_FILE)); return { ok: true } }
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'none' })
  assert.deepEqual(called(world).filter(name => !name.startsWith('network')), ['removeWildcard', 'remove', 'removeRecord', 'dropCertificate', 'removeRecord', 'dropCertificate'])
  assert.deepEqual(inputs(world, 'removeRecord'), ['shop.example.com', 'www.example.com'].map(host => ({ token: TOKEN, zone: ZONE, host })))
  assert.deepEqual(record(), { hosts: ['shop.example.com', 'shop.example.org', 'www.example.com'], hostStates: {} })
  assert.ok((await settledNames()).every(({ state, reason }) => state === 'unconnected' && /No preview domain/.test(reason)))

  world.calls.length = world.told.length = 0
  world.answers = { putRecord: ({ host }) => host === 'www.example.com' ? { ok: false, reason: 'In the way.' } : { ok: true } }
  await service.connect({ base: BASE, token: TOKEN })
  assert.deepEqual(await settled(service), { base: BASE, state: 'connected' }, 'a name that fails does not undo the domain')
  const [shop, outside, www] = await reconnected(2)
  assert.deepEqual(shop, { host: 'shop.example.com', state: 'connected' })
  assert.deepEqual([outside.state, www.state], ['unconnected', 'unconnected'])
  assert.match(outside.reason, /zone example\.com/)
  assert.match(www.reason, /In the way/)
  assert.deepEqual(inputs(world, 'putRecord').map(({ host }) => host), ['shop.example.com', 'www.example.com'])
  assert.deepEqual(inputs(world, 'waitCertificate').map(({ name }) => name), [`check.${BASE}`, 'shop.example.com'])
  assert.deepEqual(world.told.slice(-2).map(({ host }) => host).sort(), ['shop.example.com', 'www.example.com'])
})

test('a kept name that fails while the domain connects again has no site and no certificate, and the others keep theirs', async () => {
  const shop = 'shop.example.com', www = 'www.example.com', blog = 'blog.example.com'
  for (const [answers, configured] of [
    [{ putRecord: ({ host }) => host === www ? { ok: false, reason: 'In the way.' } : { ok: true } }, 2],
    [{ waitCertificate: ({ name }) => name === www ? { ok: false, reason: 'No certificate.' } : { ok: true } }, 3],
    // Names that fail together are closed by one rewrite.
    [{ putRecord: ({ host }) => host === shop ? { ok: true } : { ok: false, reason: 'In the way.' } }, 2],
    // Every failure ends in a rewrite, one for each step.
    [{ putRecord: ({ host }) => host === www ? { ok: false, reason: 'In the way.' } : { ok: true }, waitCertificate: ({ name }) => name === blog ? { ok: false, reason: 'No certificate.' } : { ok: true } }, 3],
  ]) {
    // `www` failed before too. It is tried again and gets a site only after its record is made.
    const all = machine({ answers }), { world, start } = all
    const { reconnected, record } = withHosts(all, [blog, shop, www], { [www]: { reason: 'Earlier.' } })
    const service = start()
    await service.connect({ base: BASE, token: TOKEN })
    await settled(service)
    const list = await reconnected(3)
    const failed = list.filter(({ state }) => state === 'unconnected').map(({ host }) => host)
    const open = [blog, shop, www].filter(host => !failed.includes(host))
    assert.ok(failed.includes(www) && open.includes(shop))
    const configs = inputs(world, 'configure').map(({ preview, products = [] }) => [preview.base, products.map(({ host }) => host)])
    assert.equal(configs.length, configured)
    assert.deepEqual([configs[0], configs.at(-1)], [[BASE, [blog, shop]], [BASE, open]])
    assert.equal(configs.some(([, hosts]) => hosts.includes(www)), !answers.putRecord)
    assert.deepEqual(inputs(world, 'removeRecord').map(({ host }) => host).sort(), failed)
    assert.deepEqual(inputs(world, 'dropCertificate').map(({ name }) => name).sort(), failed)
    // The certificate goes after the site, else the proxy would issue another.
    assert.ok(called(world).lastIndexOf('dropCertificate') > called(world).lastIndexOf('configure'))
    assert.deepEqual(open.map(host => record().hostStates[host]), open.map(() => ({ connected: true })))
    assert.ok(!record().hostStates[www].reason.includes('Earlier'))
    await service.dispose()
  }
})

test('a name that failed before stays closed until the domain that connects again has connected it', async () => {
  const shop = 'shop.example.com', www = 'www.example.com'
  const start = answers => {
    const all = machine({ answers })
    return { ...all, ...withHosts(all, [shop, www], { [www]: { reason: 'Earlier.' } }) }
  }
  const sites = world => inputs(world, 'configure').map(({ products = [] }) => products.map(({ host }) => host))
  const isOpen = record => openHosts(record()).includes(www)
  // At each step the name is no public one, and its site comes after its record.
  const one = start({})
  const closed = []
  one.world.answers.putRecord = ({ host }) => { if (host === www) closed.push([isOpen(one.record), sites(one.world)]); return { ok: true } }
  one.world.answers.waitCertificate = ({ name }) => { if (name === www) closed.push([isOpen(one.record), sites(one.world)]); return { ok: true } }
  await one.start().connect({ base: BASE, token: TOKEN })
  assert.ok((await one.reconnected(2)).every(({ state }) => state === 'connected'))
  assert.deepEqual(closed, [[false, [[shop]]], [false, [[shop], [shop, www]]]])
  assert.ok(isOpen(one.record))

  // The conflict goes on over a disconnect and the next connect: no configuration has the site.
  const three = start({ putRecord: ({ host }) => host === www ? { ok: false, reason: 'In the way.' } : { ok: true } })
  const service = three.start()
  for (let n = 0; n < 2; n++) {
    three.world.calls.length = three.world.told.length = 0
    await service.connect({ base: BASE, token: TOKEN })
    assert.deepEqual((await three.reconnected(2)).map(({ state }) => state), ['connected', 'unconnected'])
    assert.deepEqual([sites(three.world), isOpen(three.record)], [[[shop], [shop]], false])
    // The run that connected the names has ended with the next turn.
    await new Promise(resolve => setImmediate(resolve))
    await service.disconnect()
    assert.ok(!isOpen(three.record))
  }

  // The proxy refuses its site: it is not waited for, and the other name connects.
  const two = start({ configure: ({ products }) => products.some(({ host }) => host === www) ? { ok: false, reason: 'No proxy.' } : { ok: true } })
  await two.start().connect({ base: BASE, token: TOKEN })
  const [first, second] = await two.reconnected(2)
  assert.deepEqual([first.state, second], ['connected', { host: www, state: 'unconnected', reason: 'No proxy.' }])
  assert.ok(!inputs(two.world, 'waitCertificate').some(({ name }) => name === www))
  assert.ok(!isOpen(two.record))
})

test('a name that failed before and is cut by a stop stays closed, and the next start tries it again', async () => {
  const www = 'www.example.com', all = machine(), { world } = all
  const { names, record } = withHosts(all, [www], { [www]: { reason: 'Earlier.' } })
  world.answers.waitCertificate = ({ name }, { sleep }) => name === www ? sleep(60_000) : { ok: true }
  const service = all.start()
  await service.connect({ base: BASE, token: TOKEN })
  for (let n = 0; n < 5000 && inputs(world, 'waitCertificate').length < 2; n++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(inputs(world, 'waitCertificate').length, 2)
  await service.dispose()
  await names.dispose()
  assert.deepEqual(openHosts(record()), [])

  world.answers = {}
  const next = withHosts(all, [www], record().hostStates)
  const again = all.start()
  assert.deepEqual(await next.reconnected(1), [{ host: www, state: 'connected' }])
  assert.deepEqual(next.record().hostStates, { [www]: { connected: true } })
  await again.dispose()
})

test('a site that cannot be closed is told with the name that failed', async () => {
  let writes = 0
  const all = machine({ answers: { putRecord: () => ({ ok: false, reason: 'In the way.' }), configure: () => writes++ ? { ok: false, reason: 'No proxy.' } : { ok: true } } })
  const { reconnected, record } = withHosts(all, ['shop.example.com'])
  const service = all.start()
  await service.connect({ base: BASE, token: TOKEN })
  await settled(service)
  assert.match((await reconnected(1))[0].reason, /In the way\. No proxy\./)
  assert.match(all.world.told.at(-1).reason, /No proxy/)
  assert.deepEqual(openHosts(record()), [], 'the preview listener refuses it')
})

test('a disconnect goes on past a name it cannot clean and names it in its answer', async () => {
  const all = await connected()
  const { world, service, start } = all
  const { record } = withHosts(all, ['shop.example.com', 'www.example.com'], { 'shop.example.com': { connected: true }, 'www.example.com': { connected: true } })
  world.answers.removeRecord = ({ host }) => host === 'shop.example.com' ? { ok: false, reason: 'No DNS.' } : { ok: true }
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'failed', uncleaned: ['shop.example.com'] })
  assert.match(world.events.find(({ data }) => data.step === 'names' && data.state === 'failed').data.reason, /No DNS\..*shop\.example\.com/)
  assert.deepEqual([world.files.size, record().hosts.length, inputs(world, 'dropCertificate').length], [0, 2, 2])
  assert.deepEqual(await start().disconnect(), { base: '-', state: 'none' })
})

test('while the names are connected again nothing else changes the proxy, and the next start goes on with the rest', async () => {
  const all = machine()
  const { world, start } = all
  const { names, record } = withHosts(all, ['shop.example.com'])
  world.answers.waitCertificate = ({ name }, { sleep }) => name === 'shop.example.com' ? sleep(60_000) : { ok: true }
  const service = start()
  await service.connect({ base: BASE, token: TOKEN })
  for (let n = 0; n < 5000 && inputs(world, 'waitCertificate').length < 2; n++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(inputs(world, 'waitCertificate').length, 2)
  assert.deepEqual(await service.status(), { base: BASE, state: 'connected' })
  await assert.rejects(service.disconnect(), { statusCode: 409, message: /host name of a product/ })
  await service.dispose()
  await names.dispose()
  assert.deepEqual(record().hostStates, {})

  world.answers = {}
  const next = withHosts(all, ['shop.example.com'])
  const again = start()
  assert.deepEqual(await next.reconnected(1), [{ host: 'shop.example.com', state: 'connected' }])
  await again.dispose()
})

test('a base that is or lies above a product name is refused', async () => {
  const all = machine()
  withHosts(all, ['shop.example.com'])
  const service = all.start()
  for (const base of ['shop.example.com', 'example.com']) await assert.rejects(service.connect({ base, token: TOKEN }), { statusCode: 409, message: /shop\.example\.com/ })
  assert.deepEqual([all.world.calls, all.world.writes], [[], []])
})

test('a failed connection gives the proxy back to the external site with the addresses it had', async () => {
  const { world, start } = machine({ answers: { waitCertificate: () => ({ ok: false, reason: 'No.' }) } })
  Object.assign(world, { external: EXTERNAL, written: ['127.0.0.1', '203.0.113.7'] })
  const service = start()
  await service.connect({ base: BASE, token: TOKEN })
  assert.equal((await settled(service)).state, 'failed')
  const { external, written, preview } = sent(world, 'remove')
  assert.deepEqual([external, written, preview], [EXTERNAL, ['127.0.0.1', '203.0.113.7'], undefined])
})

test('without an external site the disconnect leaves no site to the proxy', async () => {
  const { world, service } = await connected()
  await service.disconnect()
  const { external, preview } = sent(world, 'remove')
  assert.deepEqual([external, preview], [undefined, undefined])
})

test('a base set by hand is manual and is replaced only with the confirmation', async () => {
  const { world, start } = machine({ base: 'old.example.net' })
  const service = start()
  assert.deepEqual(await service.status(), { base: 'old.example.net', state: 'manual' })
  for (const replace of [undefined, false, 'yes']) {
    await assert.rejects(service.connect({ base: BASE, token: TOKEN, replace }), { statusCode: 409, data: { base: 'old.example.net', state: 'manual' } })
  }
  await assert.rejects(service.disconnect(), { statusCode: 409 })
  assert.deepEqual([world.calls, world.events, world.writes, world.base], [[], [], [], 'old.example.net'])
  await service.connect({ base: BASE, token: TOKEN, replace: true })
  assert.deepEqual(await settled(service), { base: BASE, state: 'connected' })
})

test('turning the base off closes the previews at once, for a base set by hand too', async () => {
  const { world, start } = machine({ base: 'old.example.net' })
  assert.deepEqual(await start().turnOff(), { base: '-', state: 'none' })
  assert.deepEqual([world.base, world.listening, said(world)], ['-', '-', ['base started', 'base done']])
})

test('the base is kept in the global settings, and a change made there counts at once', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-domain-')), before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = dir
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
    rmSync(dir, { recursive: true, force: true })
  })
  const { context, start } = machine()
  delete context.deps.domain.settings
  const service = start()
  await service.connect({ base: BASE, token: TOKEN })
  assert.deepEqual(await settled(service), { base: BASE, state: 'connected' })
  const text = readFileSync(path.join(dir, 'gusta', 'SETTINGS.md'), 'utf8')
  assert.ok(text.includes(`- hyper-preview-base: ${BASE} `) && !text.includes(TOKEN))
  assert.deepEqual(await service.disconnect(), { base: '-', state: 'none' })
  await vibeSettings({ global: true, set: ['publish-preview-base=old.example.net'] })
  assert.deepEqual(await service.status(), { base: 'old.example.net', state: 'manual' })
})

test('bad input is refused before anything runs', async () => {
  const { world, start } = machine()
  const service = start()
  for (const input of [undefined, { base: BASE }, { base: '-', token: TOKEN }, { base: 'localhost', token: TOKEN }, { base: 'a b.example.com', token: TOKEN }, { base: BASE, token: `${TOKEN}\nX=1` }]) {
    await assert.rejects(service.connect(input), error => error.statusCode === 400 && !error.message.includes(TOKEN))
  }
  assert.deepEqual([world.calls, world.writes], [[], []])
})

test('a server that stops undoes a connection in progress', async () => {
  const { world, start } = machine({ answers: { waitCertificate: (input, { sleep }) => sleep(60_000) } })
  const service = start()
  await service.connect({ base: BASE, token: TOKEN })
  while (!called(world).includes('waitCertificate')) await new Promise(resolve => setImmediate(resolve))
  await service.dispose()
  assert.deepEqual([world.files.size, world.base], [0, '-'])
  assert.deepEqual(called(world).slice(-2), ['remove', 'removeWildcard'])
})

test('only a public address of an own interface is used', () => {
  const on = (...addresses) => publicAddresses({ lo: [{ address: '127.0.0.1', internal: true }], eth0: addresses.map(address => ({ address, internal: false })) })
  assert.deepEqual(on('10.0.0.4', '100.64.0.9', '172.17.0.1', '192.168.1.2', '169.254.1.1', 'fe80::1', 'fd7a::1'), [])
  assert.deepEqual(on('10.0.0.4', '203.0.113.7', '2001:db8::7'), ['203.0.113.7'])
  assert.deepEqual(on('10.0.0.4', '2001:db8::7'), ['2001:db8::7'])
})

// Runs the command against a service through its local routes.
async function command(args, { world, context, start }, deps = {}) {
  const service = context.running ??= start()
  const table = routes(context, service).filter(({ local }) => local)
  const requests = []
  let out = ''
  const run = domainCLI('domain', args, {
    callLocal: async (route, body) => {
      requests.push([route, body])
      return structuredClone(await table.find(({ method }) => method === (body === undefined ? 'GET' : 'POST')).handler({ body }))
    },
    readFile: async file => { assert.equal(file, '/tmp/token'); return `${TOKEN}\n` },
    sleep: () => new Promise(resolve => setImmediate(resolve)),
    write: text => { out += text },
    ...deps,
  })
  const error = await run.then(() => null, error => error)
  assert.ok(!`${out}${error?.message}`.includes(TOKEN))
  return { out, error, requests, world }
}

test('the command connects, shows the state and disconnects through the running server', async () => {
  const server = machine()
  const { out, error, requests } = await command(['connect', BASE, '--token-file', '/tmp/token'], server)
  assert.equal(error, null)
  assert.deepEqual(requests[0], ['/local/domain', { base: BASE, token: TOKEN }])
  for (const text of [...STEPS.map(step => `${step}: `), 'Open TCP 443.', 'Edit zone DNS', `${BASE}  connected`]) assert.ok(out.includes(text), text)
  assert.equal(out.match(/^token: /gm).length, 1)
  assert.equal((await command(['status'], server)).out, `${BASE}  connected\n`)
  const ended = await command(['disconnect'], server)
  assert.deepEqual([ended.error, ended.requests], [null, [['/local/domain', { disconnect: true }]]])
  assert.match(ended.out, /  none\n$/)

  const piped = await command(['connect', BASE, '--token-file', '-', '--replace'], server, { stdin: async () => TOKEN })
  assert.deepEqual(piped.requests[0][1], { base: BASE, token: TOKEN, replace: true })
})

test('the command ends with an error when a step fails', async () => {
  const { out, error } = await command(['connect', BASE, '--token-file', '/tmp/token'], machine({ answers: { checkToken: () => ({ ok: false, reason: 'Not active.' }) } }))
  assert.match(out, /^token: .*Not active\./m)
  assert.ok(error)
})

test('a failed step drops the firewall notice an earlier step sent, in its event and in the command output', async () => {
  const held = 'Port 443 is already in use on this server: 203.0.113.7:443.'
  const server = machine({ answers: { waitCertificate: () => ({ ok: false, inUse: true, reason: held }) } })
  const { out, error } = await command(['connect', BASE, '--token-file', '/tmp/token'], server)
  assert.ok(error)
  assert.ok(out.includes(held), out)
  assert.equal(out.includes('Open TCP 443.'), false, out)
  const failed = server.world.events.at(-1).data
  assert.deepEqual(failed, { action: 'connect', step: 'certificate', state: 'failed', reason: held })

  // What the failing step itself leaves to the owner is shown.
  const own = machine({ answers: { ensureProxy: () => ({ ok: false, reason: 'No proxy.', ownerOnly: 'Place a binary.' }) } })
  assert.match((await command(['connect', BASE, '--token-file', '/tmp/token'], own)).out, /^proxy: .*No proxy\.\n  Place a binary\.$/m)
})

test('the command takes no token as an argument and does not repeat what was typed', async () => {
  const wrong = [[], ['open'], ['connect'], ['connect', BASE], ['connect', BASE, TOKEN], ['connect', BASE, '--token', TOKEN], ['connect', BASE, `--token=${TOKEN}`, '--token-file', '/tmp/token'],
    ['connect', BASE, TOKEN, '--token-file', '/tmp/token'], ['status', TOKEN], ['disconnect', '--token-file', '/tmp/token']]
  for (const args of wrong) {
    const { error, requests } = await command(args, machine())
    assert.match(error.message, /gusta vps domain connect <base> --token-file[\s\S]*Edit zone DNS/, args.join(' '))
    assert.deepEqual(requests, [])
  }
})
