import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SkillPackageError } from '../src/errors.mjs'
import { CONTRACT, SERVICES } from '../src/web-contract.mjs'
import * as domainModule from '../src/publish-domain.mjs'
import * as externalModule from '../src/publish-external.mjs'
import * as hostModule from '../src/publish-external-hostname.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { connectedSites, siteFiles } from '../src/publish-sites.mjs'

const { create, externalCLI, routes } = hostModule
const TOKEN = 'secret-token-0123456789-abcdefghijklmnopqrstu'
const PREVIEW_TOKEN = 'preview-token-0123456789-abcdefghijklmnopqrs'
const HOST = 'remote.example.net', BASE = 'preview.example.com'
const ZONE = { id: 'z1', name: 'example.net' }
const ENV = { XDG_STATE_HOME: '/state', XDG_DATA_HOME: '/data' }
const FILES = siteFiles(ENV)
const STEPS = ['token', 'address', 'record', 'proxy', 'certificate', 'host', 'listener']
const EXTERNAL_SITE = { host: HOST, port: 4603, tokenFile: FILES.externalToken }
const PREVIEW_SITE = { base: BASE, port: 4601, tokenFile: FILES.previewToken }
const tick = () => new Promise(resolve => setImmediate(resolve))

// A server whose files, settings, DNS provider, proxy and listener are in memory. The site reader and the external
// sessions are the real ones. `answers` replaces a call. `log` holds every call in order, `sites` what the proxy serves.
function machine({ host = '-', base = '-', hosts = '-', answers = {} } = {}) {
  const world = { host, base, hosts, files: new Map(), writes: [], log: [], events: [], sites: null, open: host !== '-', answers }
  const call = (name, fallback = { ok: true }, effect = () => {}) => async (...args) => {
    world.log.push([name, ...args])
    const answer = await (world.answers[name] ? world.answers[name](...args) : fallback)
    if (answer?.ok) effect(...args)
    return answer
  }
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  const fs = {
    mkdir: async () => {},
    readFile: async file => { if (!world.files.has(file)) throw missing(); return world.files.get(file) },
    writeFile: async (file, text, { mode } = {}) => { world.writes.push({ file, text, mode }); world.files.set(file, text) },
    rename: async (from, to) => { world.files.set(to, world.files.get(from)); world.files.delete(from); world.writes.find(write => write.file === from).file = to },
    rm: async file => { world.files.delete(file) },
  }
  const settings = { 'publish-external-hostname': host, 'publish-external-port': '4603', 'publish-preview-port': '4601', 'web-hostnames': '-' }
  const sitesOf = ({ preview, external, products }) => ({ ...(preview && { preview }), ...(external && { external }), ...(products && { products }) })
  const proxy = {
    fs, networkInterfaces: () => ({ eth0: [{ address: '203.0.113.7' }], tailscale0: [{ address: '100.101.102.103' }] }),
    networkAddresses: async () => ['100.101.102.103'],
    publicAddresses: () => world.answers.addresses ?? ['203.0.113.7'],
    checkToken: call('checkToken', { ok: true, zone: ZONE }),
    ensureProxy: call('ensureProxy'),
    configure: call('configure', { ok: true, ownerOnly: 'Open TCP 443.' }, input => { world.sites = sitesOf(input) }),
    remove: call('remove', { ok: true }, input => { const left = sitesOf(input); world.sites = Object.keys(left).length ? left : null }),
    waitCertificate: call('waitCertificate'),
    writtenAddresses: async () => ['127.0.0.1', '203.0.113.7'],
    connectedSites: context => connectedSites(context, { fs, readSettings: async () => ({ 'publish-preview-base': world.base, 'publish-external-hostname': world.host }), readHosts: () => world.products ?? [] }),
  }
  const context = {
    env: ENV, settings, clock: Date.now,
    journal: { append: (stream, kind, data) => world.events.push({ stream, kind, data }) },
    services: { projects: { list: async () => [{ id: 'a', name: 'One' }] }, previews: { port: 4601, rebase: async () => {} } },
    externalListener: {
      listen: async () => { world.log.push(['listen']); await world.answers.listen?.(); world.open = true },
      close: async () => { if (world.open) world.log.push(['close']); world.open = false },
    },
    deps: {
      externalHost: {
        ...proxy, putRecord: call('putRecord'), removeRecord: call('removeRecord'),
        settings: { read: async () => ({ host: world.host, base: world.base, hosts: world.hosts }), write: async next => { world.log.push(['write', next]); await world.answers.write?.(next); world.host = next } },
      },
      domain: {
        ...proxy, putWildcard: call('putWildcard'), removeWildcard: call('removeWildcard'), refresh: call('refresh', { ok: true, changed: false }),
        settings: { read: async () => world.base, write: async next => { world.base = next } },
      },
    },
  }
  context.services.external = externalModule.create(context)
  return { world, context, start: () => create(context) }
}
const called = world => world.log.map(([name]) => name)
const sent = (world, name) => world.log.findLast(call => call[0] === name)?.[1]
const progress = world => world.events.flatMap(({ data }) => data?.host ? [data.host] : [])
const said = world => progress(world).map(({ step, state }) => `${step} ${state}`)
const settled = async service => {
  for (let n = 0; n < 500; n++) {
    const status = await service.status()
    if (status.state !== 'connecting') return status
    await tick()
  }
  assert.fail('the run did not end')
}
const connected = async options => {
  const all = machine(options)
  const service = all.start()
  await service.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
  return { ...all, service }
}
// The preview domain, connected through its own service on the same machine.
async function withPreview(all) {
  const domain = domainModule.create(all.context)
  await domain.connect({ base: BASE, token: PREVIEW_TOKEN })
  assert.deepEqual(await settled(domain), { base: BASE, state: 'connected' })
  return domain
}
const previewFiles = world => [FILES.previewToken, FILES.previewSaved].map(file => world.files.get(file))
async function session({ services: { external } }) {
  const { code } = await external.issue({ projects: 'all', lobby: false, minutes: 30 })
  const { token } = external.enter(code)
  await external.answer(external.view().request.id, true)
  assert.equal(external.state(token).state, 'active')
  return token
}

test('connecting runs the steps in order, reports each and opens the listener last', async () => {
  const { world, context, start } = machine()
  const service = start()
  assert.deepEqual(await service.status(), { host: '-', state: 'none', steps: [] })
  assert.equal((await service.connect({ host: 'Remote.Example.net.', token: ` ${TOKEN}\n` })).state, 'connecting')
  await assert.rejects(service.connect({ host: HOST, token: TOKEN }), { statusCode: 409 })
  const { steps, ...status } = await settled(service)
  assert.deepEqual(status, { host: HOST, state: 'connected' })
  assert.deepEqual(said(world), STEPS.flatMap(step => [`${step} started`, `${step} done`]))
  assert.deepEqual(progress(world), steps)
  assert.ok(world.events.every(({ stream, kind }) => stream === 'system' && kind === 'external'))
  assert.equal(steps.find(({ step, state }) => step === 'proxy' && state === 'done').ownerOnly, 'Open TCP 443.')
  assert.deepEqual(called(world), ['checkToken', 'putRecord', 'ensureProxy', 'configure', 'waitCertificate', 'write', 'listen'])
  assert.deepEqual(sent(world, 'putRecord'), { token: TOKEN, zone: ZONE, host: HOST, addresses: ['203.0.113.7'] })
  assert.deepEqual(sent(world, 'configure'), { external: EXTERNAL_SITE, bind: ['127.0.0.1', '203.0.113.7'] })
  assert.deepEqual(sent(world, 'waitCertificate'), { name: HOST })
  assert.deepEqual([world.host, context.services.external.host(), world.open], [HOST, HOST, true])
  await assert.rejects(service.connect({ host: 'other.example.net', token: TOKEN }), { statusCode: 409 }, 'a connected name is disconnected first')
  assert.equal((await start().status()).state, 'connected', 'after a restart')
})

test('a failing step undoes the steps before it and keeps a connected preview domain as it was', async () => {
  const no = () => ({ ok: false, reason: 'It said no.' })
  const held = 'Port 443 is already in use on this server: 203.0.113.7:443.'
  const boom = () => { throw Object.assign(new Error(`leaks ${TOKEN}`), { code: 'EIO' }) }
  const cases = [
    ['token', { checkToken: no }, []],
    ['address', { addresses: [] }, []],
    ['record', { putRecord: no }, ['removeRecord']],
    ['proxy', { ensureProxy: no }, ['removeRecord']],
    ['proxy', { configure: () => ({ ok: false, inUse: true, reason: held }) }, ['remove', 'removeRecord'], held],
    ['certificate', { waitCertificate: () => ({ ok: false, inUse: true, reason: held }) }, ['remove', 'removeRecord'], held],
    ['certificate', { waitCertificate: boom }, ['remove', 'removeRecord']],
    ['host', { write: next => next === HOST && boom() }, ['remove', 'removeRecord']],
    ['listener', { listen: () => { throw new SkillPackageError('Port 4603 is in use.') } }, ['remove', 'removeRecord'], 'Port 4603 is in use.'],
    ['listener', { listen: boom }, ['remove', 'removeRecord']],
  ]
  for (const preview of [false, true]) for (const [step, answers, undone, reason] of cases) {
    const all = machine(), { world, context } = all
    if (preview) await withPreview(all)
    const before = [world.base, previewFiles(world), world.sites]
    world.log.length = 0
    world.answers = answers
    const service = all.start()
    await service.connect({ host: HOST, token: TOKEN })
    const { steps, ...status } = await settled(service)
    assert.deepEqual(status, { host: '-', state: 'failed' }, step)
    const last = steps.at(-1)
    assert.deepEqual([last.step, last.state], [step, 'failed'])
    if (reason) assert.equal(last.reason, reason)
    assert.ok(last.reason.length > 5 && !last.reason.includes(TOKEN), last.reason)
    assert.deepEqual(called(world).filter(name => name.startsWith('remove')), undone, step)
    assert.deepEqual([world.host, context.services.external.host(), world.open], ['-', null, false], step)
    assert.deepEqual([FILES.externalToken, FILES.externalSaved].filter(file => world.files.has(file)), [], step)
    assert.deepEqual([world.base, previewFiles(world), world.sites], before, step)
    if (preview && undone.includes('remove')) assert.deepEqual(sent(world, 'remove').written, ['127.0.0.1', '203.0.113.7'])
    assert.equal((await all.start().status()).state, 'none', 'after a restart')
  }
})

test('what could not be undone is named, and a new connect is still possible', async () => {
  const { world, start } = machine({ answers: { configure: () => ({ ok: false, reason: 'No.' }), remove: () => ({ ok: false, reason: 'No sudo.' }), removeRecord: () => ({ ok: false, reason: 'No DNS.' }) } })
  const service = start()
  await service.connect({ host: HOST, token: TOKEN })
  const { steps } = await settled(service)
  for (const part of ['No.', 'No sudo.', 'No DNS.', HOST]) assert.ok(steps.at(-1).reason.includes(part), steps.at(-1).reason)
  assert.equal(world.files.has(FILES.externalToken), false)
  assert.equal((await start().status()).state, 'failed', 'the proxy is still there after a restart')
  world.answers = {}
  await service.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
})

test('disconnecting ends the sessions first, closes the listener and removes everything of the external host name', async () => {
  const { world, context, service, start } = await connected()
  const { external } = context.services
  const token = await session(context)
  external.onEnd(() => world.log.push(['ended']))
  world.log.length = 0
  const { steps, ...status } = await service.disconnect()
  assert.deepEqual(status, { host: '-', state: 'none' })
  assert.deepEqual(called(world), ['ended', 'close', 'write', 'remove', 'removeRecord'])
  assert.deepEqual(steps.map(({ action, step, state }) => `${action} ${step} ${state}`),
    ['sessions', 'listener', 'host', 'proxy', 'record', 'token'].flatMap(step => [`disconnect ${step} started`, `disconnect ${step} done`]))
  assert.equal(external.state(token).state, 'none')
  await assert.rejects(external.issue({ projects: 'all', lobby: false, minutes: 30 }), { statusCode: 409 })
  assert.deepEqual([world.files.size, world.host, world.sites], [0, '-', null], 'without a preview domain no site is left to the proxy')
  assert.equal((await start().disconnect()).state, 'none', 'nothing left to do')
})

test('a request approved while the host name is disconnected starts no session', async () => {
  const { world, context, service } = await connected()
  const { external } = context.services
  const { code } = await external.issue({ projects: 'all', lobby: false, minutes: 30 })
  const { token } = external.enter(code), { id } = external.view().request
  world.answers.remove = async () => { await assert.rejects(external.answer(id, true), { statusCode: 404 }); return { ok: true } }
  assert.equal((await service.disconnect()).state, 'none')
  assert.equal(external.state(token).state, 'none')
})

test('a disconnect that fails partway stays closed, deletes the token and can be repeated', async () => {
  const { world, context, service } = await connected()
  world.answers = { removeRecord: () => ({ ok: false, reason: 'Token revoked.' }), remove: () => ({ ok: false, reason: 'No sudo.' }) }
  const { steps, ...status } = await service.disconnect()
  assert.deepEqual(status, { host: '-', state: 'failed' })
  assert.deepEqual([world.open, context.services.external.host(), world.files.has(FILES.externalToken)], [false, null, false])
  assert.ok(steps.some(({ step, state, reason }) => step === 'record' && state === 'failed' && reason.includes(HOST)))
  world.answers = {}
  assert.equal((await service.disconnect()).state, 'none')
  assert.equal(world.files.size, 0)
})

test('the external host name and the preview domain come and go without touching each other', async () => {
  const all = machine(), { world, context } = all
  const service = all.start(), domain = await withPreview(all)
  const kept = previewFiles(world)
  await service.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
  assert.deepEqual(world.sites, { preview: PREVIEW_SITE, external: EXTERNAL_SITE })
  const token = await session(context)

  // The preview goes and comes back: external access goes on.
  await domain.disconnect()
  assert.deepEqual(world.sites, { external: EXTERNAL_SITE })
  await domain.connect({ base: BASE, token: PREVIEW_TOKEN })
  await settled(domain)
  assert.deepEqual(world.sites, { preview: PREVIEW_SITE, external: EXTERNAL_SITE })
  assert.deepEqual([world.host, world.open, context.services.external.state(token).state, (await service.status()).state], [HOST, true, 'active', 'connected'])

  world.log.length = 0
  await service.disconnect()
  assert.deepEqual(world.sites, { preview: PREVIEW_SITE })
  assert.equal(called(world).includes('removeWildcard'), false)
  assert.deepEqual([world.base, previewFiles(world), await domain.status()], [BASE, kept, { base: BASE, state: 'connected' }])
})

test('connecting, failing to connect and disconnecting the external host name keep the product sites', async () => {
  const all = machine(), { world } = all
  await withPreview(all)
  world.products = ['shop.example.net']
  const kept = { preview: PREVIEW_SITE, products: [{ host: 'shop.example.net', port: 4601, tokenFile: FILES.previewToken }] }
  const service = all.start()
  world.answers.waitCertificate = () => ({ ok: false, reason: 'No.' })
  await service.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(service)).state, 'failed')
  assert.deepEqual(world.sites, kept)
  world.answers = {}
  await service.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
  assert.deepEqual(world.sites, { ...kept, external: EXTERNAL_SITE })
  await service.disconnect()
  assert.deepEqual(world.sites, kept)
})

test('one of the two connections changes at a time', async () => {
  let finish
  const all = machine({ answers: { waitCertificate: () => new Promise(resolve => { finish = () => resolve({ ok: true }) }) } })
  const service = all.start(), domain = domainModule.create(all.context)
  await service.connect({ host: HOST, token: TOKEN })
  while (!finish) await tick()
  await assert.rejects(domain.connect({ base: BASE, token: PREVIEW_TOKEN }), { statusCode: 409, message: /external host name is being changed/ })
  finish()
  assert.equal((await settled(service)).state, 'connected')
  finish = null
  await domain.connect({ base: BASE, token: PREVIEW_TOKEN })
  await assert.rejects(service.disconnect(), { statusCode: 409, message: /preview domain is being changed/ })
  while (!finish) await tick()
  finish()
  assert.equal((await settled(domain)).state, 'connected')
})

test('a status read that the end of a connection overtakes still says connected', async () => {
  for (const part of ['externalHost', 'domain']) {
    let finish, answerRead
    const all = machine({ answers: { waitCertificate: () => new Promise(resolve => { finish = () => resolve({ ok: true }) }) } })
    const service = part === 'domain' ? domainModule.create(all.context) : all.start()
    await service.connect(part === 'domain' ? { base: BASE, token: PREVIEW_TOKEN } : { host: HOST, token: TOKEN })
    while (!finish) await tick()
    // The settings are read before the run writes the name, and the answer arrives after the run.
    const { settings } = all.context.deps[part], read = settings.read
    settings.read = async () => { settings.read = read; const early = await read(); await new Promise(resolve => { answerRead = resolve }); return early }
    const status = service.status()
    while (!answerRead) await tick()
    finish()
    await settled(service)
    answerRead()
    assert.equal((await status).state, 'connected', part)
  }
})

test('a server that stops undoes a connection in progress and leaves the listener closed', async () => {
  const { world, start } = machine({ answers: { waitCertificate: (input, { sleep }) => sleep(60_000) } })
  const service = start()
  await service.connect({ host: HOST, token: TOKEN })
  while (!called(world).includes('waitCertificate')) await tick()
  await service.dispose()
  assert.deepEqual([world.files.size, world.host, world.open], [0, '-', false])
  assert.deepEqual(called(world).slice(-2), ['remove', 'removeRecord'])
})

test('a preview name, a control host name and bad input are refused before anything runs', async () => {
  const { world, context, start } = machine({ base: 'example.org', hosts: 'box.tail.example.net, Control.example.net' })
  context.settings['web-hostnames'] = 'started.example.net'
  const service = start(), TAKEN = /(preview base|기준 이름) example\.org/
  for (const [host, words] of [['example.org', TAKEN], ['a.b.example.org', TAKEN], ['control.example.net', /web-hostnames/], ['started.example.net', /web-hostnames/]]) {
    await assert.rejects(service.connect({ host, token: TOKEN }), { statusCode: 409, message: words })
  }
  for (const input of [undefined, { host: HOST }, { host: '-', token: TOKEN }, { host: 'localhost', token: TOKEN }, { host: '*.example.net', token: TOKEN }, { host: HOST, token: `${TOKEN}\nX=1` }]) {
    await assert.rejects(service.connect(input), error => error.statusCode === 400 && !error.message.includes(TOKEN))
  }
  assert.deepEqual([world.log, world.writes, world.events], [[], [], []])
})

test('a name set by hand is the owner\'s own: nothing is installed, recorded or removed', async () => {
  const all = machine({ host: 'own.example.org' }), { world } = all
  const service = all.start()
  assert.deepEqual(await service.status(), { host: 'own.example.org', state: 'manual', steps: [] })
  for (const change of [() => service.connect({ host: HOST, token: TOKEN }), () => service.disconnect()]) {
    await assert.rejects(change(), error => error.statusCode === 409 && error.message.includes('gusta config set --global publish-external-hostname -'))
  }
  const domain = domainModule.create(all.context) // The refresh of a start.
  await domain.dispose()
  assert.deepEqual([world.log, world.writes, world.events, world.host], [[], [], [], 'own.example.org'])
  assert.match((await command(['status'], all)).out, /^own\.example\.org {2}manual — /)

  // One that replaces a connected name keeps that connection's leftovers apart until they are removed.
  const next = await connected()
  next.world.host = 'own.example.org'
  assert.equal((await next.service.status()).state, 'manual')
  assert.equal((await next.service.disconnect()).state, 'manual')
  assert.deepEqual([next.world.host, next.world.open, next.world.files.size, next.world.sites], ['own.example.org', false, 0, null])
})

test('turning external access off ends the sessions and the listener at once, for a name set by hand too', async () => {
  const { world, context, service } = await connected()
  const token = await session(context)
  world.log.length = 0
  assert.equal((await service.turnOff()).host, '-')
  assert.deepEqual(called(world), ['close', 'write', 'remove', 'removeRecord'])
  assert.deepEqual([context.services.external.state(token).state, world.open, world.files.size], ['none', false, 0])

  // The name was set by hand since: the channel is the owner's and only the access ends.
  const next = await connected(), other = await session(next.context)
  next.world.host = 'own.example.org'
  next.world.log.length = 0
  assert.equal((await next.service.turnOff()).host, '-')
  assert.deepEqual(called(next.world), ['close', 'write'])
  assert.deepEqual([next.context.services.external.state(other).state, next.world.open, next.world.host], ['none', false, '-'])
})

test('the name is kept in the global settings', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-external-host-')), before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = dir
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
    rmSync(dir, { recursive: true, force: true })
  })
  const { context, start } = machine()
  delete context.deps.externalHost.settings
  const service = start()
  await service.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(service)).state, 'connected')
  const text = readFileSync(path.join(dir, 'gusta', 'SETTINGS.md'), 'utf8')
  assert.ok(text.includes(`- hyper-external-host: ${HOST} `) && !text.includes(TOKEN))
  assert.equal((await service.disconnect()).host, '-')
})

test('the token is written to its private file only and is in no event or answer of the routes', async () => {
  const { world, context, start } = machine()
  const service = start(), table = routes(context, service)
  const ask = (method, route, body) => table.find(entry => entry.method === method && entry.path === route).handler({ body })
  const PATH = '/api/external/host', LOCAL = CONTRACT.localRoutes.external
  const answers = [await ask('GET', PATH), await ask('POST', PATH, { host: HOST, token: TOKEN }), await settled(service), await ask('GET', PATH), await ask('GET', LOCAL)]
  assert.deepEqual(answers[3], answers[4])
  answers.push(await ask('DELETE', PATH), await ask('POST', LOCAL, { host: HOST, token: TOKEN }), await settled(service), await ask('POST', LOCAL, { disconnect: true }))
  world.answers.checkToken = () => { throw new Error(TOKEN) }
  answers.push(await ask('POST', PATH, { host: HOST, token: TOKEN }), await settled(service))
  for (const answer of answers) assert.deepEqual(Object.keys(answer), ['host', 'state', 'steps'])
  const holding = world.writes.filter(({ text }) => text.includes(TOKEN))
  assert.equal(holding.length, 2)
  // What the proxy reads.
  for (const { file, text, mode } of holding) assert.deepEqual([file, text, mode], [FILES.externalToken, `CF_EXTERNAL_API_TOKEN=${TOKEN}\n`, 0o600])
  assert.ok(!JSON.stringify([world.events, answers, world.host, context.settings]).includes(TOKEN))
  assert.deepEqual(table.map(({ local }) => Boolean(local)), [false, false, false, true, true])
})

// Runs the command against a service through its local routes.
async function command(args, { context, start }, deps = {}) {
  const service = context.running ??= start()
  const table = routes(context, service).filter(({ local }) => local)
  const requests = []
  let out = ''
  const error = await externalCLI('external', args, {
    callLocal: async (route, body) => {
      requests.push([route, body])
      return structuredClone(await table.find(({ method }) => method === (body === undefined ? 'GET' : 'POST')).handler({ body }))
    },
    readFile: async file => { assert.equal(file, '/tmp/token'); return `${TOKEN}\n` },
    sleep: tick, write: text => { out += text }, ...deps,
  }).then(() => null, error => error)
  assert.ok(!`${out}${error?.message}`.includes(TOKEN))
  return { out, error, requests }
}

test('the command connects, shows the state and the steps, and disconnects', async () => {
  const server = machine()
  const { out, error, requests } = await command(['connect', HOST, '--token-file', '/tmp/token'], server)
  assert.equal(error, null)
  assert.deepEqual(requests[0], ['/local/external', { host: HOST, token: TOKEN }])
  for (const text of [...STEPS.map(step => `${step}: `), 'Open TCP 443.', 'Edit zone DNS', `${HOST}  connected`]) assert.ok(out.includes(text), text)
  const status = await command(['status'], server)
  for (const text of [...STEPS.map(step => `${step}: `), `${HOST}  connected\n`]) assert.ok(status.out.includes(text), text)
  assert.match((await command(['disconnect'], server)).out, /  none\n$/)
  const piped = await command(['connect', HOST, '--token-file', '-'], server, { stdin: async () => TOKEN })
  assert.deepEqual(piped.requests[0][1], { host: HOST, token: TOKEN })

  const failed = await command(['connect', HOST, '--token-file', '/tmp/token'], machine({ answers: { checkToken: () => ({ ok: false, reason: 'Not active.' }) } }))
  assert.match(failed.out, /^token: .*Not active\./m)
  assert.ok(failed.error)
  for (const args of [[], ['connect', HOST], ['connect', HOST, TOKEN], ['connect', HOST, '--token-file', '/tmp/token', '--replace'], ['status', TOKEN]]) {
    const wrong = await command(args, machine())
    assert.match(wrong.error.message, /gusta vps external connect <host> --token-file/)
    assert.deepEqual(wrong.requests, [])
  }
})

// The control server with the real external modules and nothing else.
async function serve(t, settings, instance) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-external-host-'))
  const { world, context } = machine({ host: settings['publish-external-hostname'] })
  const modules = { [SERVICES.external]: externalModule, [SERVICES.externalHost]: hostModule }
  const server = await createWebServer({
    env: { XDG_STATE_HOME: dir }, root: dir, instance,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'host-dev-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601', 'publish-external-port': '0', ...settings },
    deps: { loadModule: async specifier => modules[specifier] ?? null, createDevOwner: async () => ({}), externalHost: context.deps.externalHost, log: () => {} },
  })
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }) })
  const ask = method => new Promise((resolve, reject) => {
    const { host, port } = server.control
    http.request({ host, port, method, path: '/api/external/host', agent: false }, response => { response.resume(); resolve(response.statusCode) }).on('error', reject).end()
  })
  return { world, server, ask }
}

test('a server that starts with a name set by hand opens the listener alone, and one without a name opens it on connect', async t => {
  const own = await serve(t, { 'publish-external-hostname': 'own.example.org' })
  assert.ok(own.server.context.externalListener.port)
  assert.equal((await own.server.context.services.externalHost.status()).state, 'manual')
  assert.deepEqual([own.world.log, own.world.writes], [[], []])

  const { server: { context } } = await serve(t, { 'publish-external-hostname': '-' })
  const { externalListener: listener, services: { externalHost } } = context
  assert.equal(listener.port, null)
  await externalHost.connect({ host: HOST, token: TOKEN })
  assert.equal((await settled(externalHost)).state, 'connected')
  assert.ok(listener.port)
  await externalHost.disconnect()
  assert.equal(listener.port, null)
})

test('the routes need a paired device and are refused on dev', async t => {
  const prod = await serve(t, { 'publish-external-hostname': '-' }), dev = await serve(t, { 'publish-external-hostname': '-' }, 'dev')
  for (const method of ['GET', 'POST', 'DELETE']) assert.deepEqual([await prod.ask(method), await dev.ask(method)], [401, 409], method)
})
