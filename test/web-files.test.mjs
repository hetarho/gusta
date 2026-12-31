import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, realpath, rm, stat, truncate } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { FILE_LIMITS, saveFile, sweepFiles, useFiles } from '../src/chat-files.mjs'
import { create as createHostSweep } from '../src/host-sweep.mjs'
import * as externalModule from '../src/publish-external.mjs'
import { callLocal } from '../src/web-cli.mjs'
import { CONTRACT, SERVICES, webStateDir } from '../src/web-contract.mjs'
import * as files from '../src/web-files.mjs'
import { createWebServer, SERVER } from '../src/web-server.mjs'

const LOBBY = '/api/lobby/files', ROOM = '/api/rooms/a/files'
const HOST = 'files.example.com'

async function setup(t, { twoUsers = false, external = false, instance, busy = () => [], timers, writeStarted, requestTimers } = {}) {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'gusta-web-files-'))
  const env = { XDG_STATE_HOME: dir }
  const lobbyFolder = path.join(webStateDir(env), 'lobby', 'files')
  const argv = [], calls = []
  const project = { id: 'a', name: 'A', root: dir }
  const copy = path.join(dir, 'running')
  let server, listener
  t.after(async () => { await server?.close(); await rm(dir, { recursive: true, force: true }) })
  if (twoUsers) execFileSync('git', ['init', '-q', dir])
  const stubs = {
    [SERVICES.files]: files,
    [SERVICES.projects]: { create: () => ({ find: id => id === 'a' ? project : null, list: () => [project] }) },
    [SERVICES.conversations]: { create: () => ({ busy }) },
    [SERVICES.notices]: {
      create: () => ({}),
      routes: () => [{ ...CONTRACT.routes.roomFrame, handler: ({ body }) => ({ body }) }],
    },
    ...(external && { [SERVICES.external]: externalModule }),
  }
  server = await createWebServer({
    env, root: dir, instance,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'host-dev-port': '0', 'publish-external-port': '0', 'publish-external-hostname': external ? HOST : '-' },
    deps: {
      loadModule: async name => stubs[name],
      createServer(handler) {
        const created = http.createServer(handler)
        listener ??= created
        return created
      },
      requestTimers,
      createDevOwner: () => ({}),
      projectAccess: async () => twoUsers ? {
        copy,
        invoke: async (name, fn, ...args) => {
          calls.push([name, fn])
          return (await import(new URL(name, new URL('../src/', import.meta.url))))[fn](...args)
        },
      } : null,
      files: {
        timers,
        asProjectUser: command => {
          argv.push(command)
          assert.deepEqual(command, [path.join(copy, 'bin', 'node'), path.join(copy, 'gusta', 'src', 'web-files.mjs'), '--write'])
          return [process.execPath, fileURLToPath(new URL('../src/web-files.mjs', import.meta.url)), '--write']
        },
        spawn: (...args) => {
          const child = spawn(...args)
          writeStarted?.(child)
          return child
        },
      },
      log: () => {},
    },
  })
  function open(method, target, { headers, port = server.control.port } = {}) {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers })
    const response = once(req, 'response').then(async ([res]) => {
      let text = ''
      for await (const chunk of res) text += chunk
      return { status: res.statusCode, headers: res.headers, body: text ? JSON.parse(text) : undefined }
    })
    response.catch(() => {}) // A test may deliberately close before receiving a response.
    return { req, response }
  }
  async function call(method, target, { body, ...options } = {}) {
    const { req, response } = open(method, target, options)
    if (body instanceof Readable) await pipeline(body, req)
    else req.end(body)
    return response
  }
  async function pair() {
    const { code } = await callLocal('/local/pair-code', {}, { env })
    const response = await call('POST', '/api/pair', { body: JSON.stringify({ code }), headers: { 'content-type': 'application/json' } })
    assert.equal(response.status, 200)
    return { cookie: response.headers['set-cookie'][0].split(';')[0] }
  }
  async function externalSession() {
    const service = server.context.services.external
    const { code } = await service.issue({ projects: ['a'], lobby: true, minutes: 30 })
    const { token } = service.enter(code)
    service.answer(service.view().request.id, true)
    return { port: server.context.externalListener.port, headers: { host: HOST, origin: `https://${HOST}`, cookie: `__Host-gusta-external=${token}` } }
  }
  return { lobbyFolder, projectFolder: path.join(dir, '.git', 'gusta', 'v1', 'files'), call, open, pair, externalSession, argv, calls, write: server.context.services.files?.write, listener }
}

const block = Buffer.from(Array.from({ length: 64 * 1024 }, (_, i) => i % 251))
function* chunks(size) {
  for (let sent = 0; sent < size; sent += block.length) yield block.subarray(0, Math.min(block.length, size - sent))
}
const entries = async folder => (await readdir(folder).catch(error => {
  if (error.code === 'ENOENT') return []
  throw error
})).sort()

test('the size limit accepts a complete streamed file and refuses a byte more with no partial file', async t => {
  const { call, pair, lobbyFolder } = await setup(t)
  const headers = { ...await pair(), 'content-type': 'application/octet-stream' }
  const exact = await call('POST', LOBBY + '?name=fixture.bin', {
    headers: { ...headers, 'content-length': FILE_LIMITS.bytes }, body: Readable.from(chunks(FILE_LIMITS.bytes)),
  })
  assert.equal(exact.status, 200)
  assert.equal(exact.body.bytes, FILE_LIMITS.bytes)
  const file = path.join(lobbyFolder, exact.body.id, 'fixture.bin')
  const expected = createHash('sha256'), actual = createHash('sha256')
  for (const chunk of chunks(FILE_LIMITS.bytes)) expected.update(chunk)
  for await (const chunk of createReadStream(file)) actual.update(chunk)
  assert.equal(actual.digest('hex'), expected.digest('hex'))
  const tooBig = await call('POST', LOBBY, {
    headers, body: Readable.from(chunks(FILE_LIMITS.bytes + 1)),
  })
  assert.equal(tooBig.status, 413)
  assert.match(tooBig.body.reason, /at most/)
  assert.equal((await call('POST', LOBBY, { headers: { ...headers, 'content-length': FILE_LIMITS.bytes + 1 } })).status, 413)
  assert.deepEqual(await entries(lobbyFolder), [exact.body.id])
})

test('only a paired control device can upload or list attachments', async t => {
  const { call, pair, externalSession, lobbyFolder } = await setup(t, { external: true })
  const device = await pair(), remote = await externalSession()
  for (const place of [LOBBY, ROOM]) {
    assert.equal((await call('POST', place, { body: 'x' })).status, 401)
    assert.equal((await call('GET', place)).status, 401)
    assert.equal((await call('POST', place, { headers: { ...device, origin: 'https://other.example.com' }, body: 'x' })).status, 403)
    assert.equal((await call('POST', place, { ...remote, body: 'x' })).status, 404)
    assert.equal((await call('GET', place, remote)).status, 404)
  }
  assert.deepEqual(await entries(lobbyFolder), [])
})

test('dev refuses all six file routes and JSON routes retain the shared body limit', async t => {
  const prod = await setup(t)
  const headers = { ...await prod.pair(), 'content-type': 'application/json' }
  assert.deepEqual((await prod.call('POST', '/api/rooms/a/frame', { headers, body: '{"ok":true}' })).body, { body: { ok: true } })
  assert.equal((await prod.call('POST', '/api/rooms/a/frame', { headers: { ...headers, 'content-length': SERVER.maxBodyBytes + 1 } })).status, 413)
  const dev = await setup(t, { instance: 'dev' })
  for (const place of [LOBBY, ROOM]) {
    for (const [method, target] of [['GET', place], ['POST', place], ['DELETE', place + '/f']]) {
      assert.equal((await dev.call(method, target)).status, 409)
    }
  }
})

test('room uploads stream through the project runner and an interrupted transfer is discarded', async t => {
  let release
  const { call, open, pair, projectFolder, argv, calls } = await setup(t, { twoUsers: true, writeStarted: child => release?.(child) })
  const headers = { ...await pair(), 'content-type': 'application/octet-stream' }
  const name = 'owner line.zip', content = Buffer.from([0, 5, 10, 13, 255])
  const uploaded = await call('POST', ROOM + '?name=' + encodeURIComponent(name), { headers, body: content })
  assert.equal(uploaded.status, 200)
  assert.equal(uploaded.body.name, name)
  assert.equal(uploaded.body.label, `[File ${name} · ${path.join(projectFolder, uploaded.body.id, name)}]`)
  const saved = await stat(path.join(projectFolder, uploaded.body.id, name))
  if (process.getuid) assert.equal(saved.uid, process.getuid()) // The injected runner's account owns the file.
  if (process.platform !== 'win32') assert.equal(saved.mode & 0o777, 0o600)
  assert.equal(saved.size, content.length)
  assert.deepEqual(await readFile(path.join(projectFolder, uploaded.body.id, name)), content)
  assert.ok(argv.flat().every(arg => !arg.includes(name)))
  assert.ok(argv.flat().every(arg => !arg.includes(content.toString())))
  assert.deepEqual((await call('GET', ROOM, { headers })).body.files.map(({ id }) => id), [uploaded.body.id])
  assert.deepEqual(calls, [['./web-files.mjs', 'projectFilesFolder'], ['./web-files.mjs', 'projectFilesFolder'], ['./chat-files.mjs', 'listFiles']])

  const started = new Promise(resolve => { release = resolve })
  const broken = open('POST', ROOM, { headers })
  broken.req.write('partial')
  const child = await started
  const finished = once(child, 'close')
  broken.req.destroy()
  await assert.rejects(broken.response)
  await finished
  assert.deepEqual(await entries(projectFolder), [uploaded.body.id])
  assert.equal((await call('DELETE', ROOM + '/' + uploaded.body.id, { headers })).status, 204)
  assert.deepEqual(calls.at(-1), ['./web-files.mjs', 'removeDraftFile'])
})

test('a stalled upload releases its place slot and removes its partial file', async t => {
  const timeouts = new Set()
  let opened
  const bothOpen = new Promise(resolve => { opened = resolve })
  const timers = {
    set(expire, ms) {
      assert.equal(ms, 60_000)
      const timer = { expire, refresh() {} }
      timeouts.add(timer)
      if (timeouts.size === 2) opened()
      return timer
    },
    clear: timer => timeouts.delete(timer),
  }
  const { call, open, pair, lobbyFolder } = await setup(t, { timers })
  const headers = { ...await pair(), 'content-type': 'application/octet-stream' }
  const first = open('POST', LOBBY, { headers })
  const second = open('POST', LOBBY, { headers })
  first.req.write('partial')
  second.req.write('partial')
  await bothOpen
  assert.equal((await call('POST', LOBBY, { headers, body: 'extra' })).status, 429)
  for (const timer of timeouts) timer.expire()
  assert.equal((await first.response).status, 408)
  assert.equal((await second.response).status, 408)
  assert.deepEqual(await entries(lobbyFolder), [])
  const empty = await call('POST', LOBBY, { headers })
  assert.equal(empty.status, 200)
  assert.equal(empty.body.name, 'file')
  assert.equal(empty.body.bytes, 0)
})

test('the list gives retention and limits, and only an unsent file can be removed', async t => {
  const { call, pair, lobbyFolder } = await setup(t, { busy() { throw new Error('unavailable') } })
  const headers = await pair()
  const upload = async name => (await call('POST', LOBBY + '?name=' + name, { headers, body: 'x' })).body
  const sent = await upload('sent')
  const draft = await upload('draft')
  const now = Date.parse('2026-01-01T00:00:00Z')
  await useFiles({ folder: lobbyFolder, ids: [sent.id], conversation: 'c', now: () => now })
  const remove = id => call('DELETE', LOBBY + '/' + id, { headers })
  assert.equal((await remove(sent.id)).status, 409)
  assert.equal((await remove(draft.id)).status, 204)
  assert.equal((await remove(draft.id)).status, 204)
  assert.equal((await remove('unknown')).status, 404)
  const { files: listed, limits } = (await call('GET', LOBBY, { headers })).body
  assert.deepEqual(limits, { bytes: FILE_LIMITS.bytes, count: FILE_LIMITS.count })
  assert.deepEqual(listed.find(file => file.id === sent.id), {
    id: sent.id, name: 'sent', bytes: 1, removesAt: new Date(now + FILE_LIMITS.keepMs).toISOString(), removed: false,
  })
  assert.deepEqual(listed.find(file => file.id === draft.id), {
    id: draft.id, name: 'draft', bytes: 1, removesAt: null, removed: true,
  })
  // A sparse file makes the store full without a large fixture. A failed busy read protects it once sent.
  await truncate(path.join(lobbyFolder, sent.id, sent.name), FILE_LIMITS.total)
  const full = await call('POST', LOBBY, { headers, body: 'x' })
  assert.equal(full.status, 507)
  assert.match(full.body.reason, /no room/i)
  assert.equal((await stat(path.join(lobbyFolder, sent.id, sent.name))).size, FILE_LIMITS.total)
  assert.deepEqual(await entries(lobbyFolder), [sent.id, draft.id].sort())
})

test('quota eviction reads busy for its capacity check and again before removal under the store lock', async t => {
  for (const twoUsers of [false, true]) {
    await t.test(twoUsers ? 'project worker' : 'lobby', async t => {
      let lock
      const reads = []
      const states = [['c'], [], null, [], []]
      const { write, lobbyFolder, projectFolder } = await setup(t, { twoUsers, async busy() {
        const locked = await stat(lock).then(() => true, error => {
          if (error.code === 'ENOENT') return false
          throw error
        })
        reads.push(locked)
        return states.shift()
      } })
      const place = twoUsers ? 'room:a' : 'lobby'
      const folder = twoUsers ? projectFolder : lobbyFolder
      lock = path.join(folder, '.store.lock')
      const old = await write(place, { name: 'old', stream: Readable.from([Buffer.from('old')]) })
      await useFiles({ folder, ids: [old.id], conversation: 'c' })
      const saved = path.join(folder, old.id, old.name)
      await truncate(saved, FILE_LIMITS.total)
      const upload = () => write(place, { name: 'new', stream: Readable.from([Buffer.from('new')]) })
      await assert.rejects(upload(), { statusCode: 507 })
      assert.equal((await stat(saved)).size, FILE_LIMITS.total)
      assert.deepEqual(await entries(folder), [old.id])
      await assert.rejects(upload(), { statusCode: 507 }) // The last read is unavailable.
      assert.equal((await stat(saved)).size, FILE_LIMITS.total)
      assert.deepEqual(await entries(folder), [old.id])
      assert.equal((await upload()).bytes, 3)
      await assert.rejects(stat(saved), { code: 'ENOENT' })
      assert.deepEqual(reads, [true, true, true, true, true])
    })
  }
})

test('quota eviction keeps a file whose conversation becomes busy during the previous removal', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-quota-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const save = (name, at) => saveFile({ folder, name, stream: Readable.from([Buffer.from('x')]), now: () => at })
  const first = await save('first', 0)
  const next = await save('next', 1)
  const spare = await save('spare', 2)
  const filler = await save('filler', 3)
  await useFiles({ folder, ids: [next.id], conversation: 'starts', now: () => 1 })
  await useFiles({ folder, ids: [filler.id], conversation: 'running', now: () => 3 })
  await truncate(filler.path, FILE_LIMITS.total - 3)
  let started = false
  await saveFile({
    folder, name: 'incoming', stream: Readable.from([Buffer.from('xx')]),
    busy: () => started ? ['running', 'starts'] : ['running'],
    now() {
      // The first file's contents are gone and its removal record has yet to be written.
      if (!existsSync(first.path) && existsSync(next.path)) started = true
      return 4
    },
  })
  assert.equal(started, true)
  await assert.rejects(stat(first.path), { code: 'ENOENT' })
  assert.equal(await readFile(next.path, 'utf8'), 'x')
  await assert.rejects(stat(spare.path), { code: 'ENOENT' })
})

test('expiry keeps remaining attachments when their conversation becomes busy during the sweep', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-expiry-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const save = name => saveFile({ folder, name, stream: Readable.from([Buffer.from('x')]), now: () => 0 })
  const sent = [await save('first'), await save('second')]
  await useFiles({ folder, ids: sent.map(file => file.id), conversation: 'c', now: () => 0 })
  const busy = () => sent.every(file => existsSync(file.path)) ? [] : ['c']
  assert.deepEqual(await sweepFiles({ folder, busy, now: () => FILE_LIMITS.keepMs }), { removed: 1, freedBytes: 1 })
  assert.equal(sent.filter(file => existsSync(file.path)).length, 1)
})

test('the scheduled lobby sweep keeps attachments when their conversation becomes busy mid-pass', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-scheduled-expiry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = { XDG_STATE_HOME: dir }
  const folder = path.join(webStateDir(env), 'lobby', 'files')
  const sent = []
  let tick, reads = 0
  const sweep = await createHostSweep({
    env,
    services: {
      projects: { list: () => [] },
      conversations: { busy() {
        reads++
        return sent.every(file => existsSync(file.path)) ? [] : ['c']
      } },
    },
    deps: { sweep: { removeDeadFolders: () => 0, timers: { set: run => { tick = run }, clear: () => {} } } },
    log: () => {},
  })
  t.after(() => sweep.dispose())
  await sweep.started
  reads = 0
  for (const name of ['first', 'second']) {
    sent.push(await saveFile({ folder, name, stream: Readable.from(['x']), now: () => 0 }))
  }
  await useFiles({ folder, ids: sent.map(file => file.id), conversation: 'c', now: () => 0 })
  await tick()
  assert.equal(sent.filter(file => existsSync(file.path)).length, 1, `scheduled sweep read busy ${reads} time(s)`)
})

test('expiry reads busy under the store lock and keeps sent attachments when the read fails', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-expiry-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const save = name => saveFile({ folder, name, stream: Readable.from([Buffer.from('x')]), now: () => 0 })
  const sent = await save('sent'), unsent = await save('unsent')
  await useFiles({ folder, ids: [sent.id], conversation: 'c', now: () => 0 })
  let checkedLock = false
  const busy = async () => {
    await stat(path.join(folder, '.store.lock'))
    checkedLock = true
    throw new Error('unavailable')
  }
  assert.deepEqual(await sweepFiles({ folder, busy, now: () => FILE_LIMITS.keepMs }), { removed: 1, freedBytes: 1 })
  assert.equal(checkedLock, true)
  assert.equal((await stat(sent.path)).size, 1)
  await assert.rejects(stat(unsent.path), { code: 'ENOENT' })
})

test('JSON keeps an absolute body deadline and uploads use the idle deadline', async t => {
  const deadlines = new Set()
  let armed
  const requestTimers = {
    set(expire, ms) {
      assert.equal(ms, 300_000)
      deadlines.add(expire)
      armed?.(expire)
      return expire
    },
    clear: timer => deadlines.delete(timer),
  }
  let received
  const uploadStarted = new Promise(resolve => { received = resolve })
  const timers = {
    set(expire, ms) {
      assert.equal(ms, 60_000)
      return { refresh: received }
    },
    clear() {},
  }
  const { listener, open, pair } = await setup(t, { requestTimers, timers })
  assert.equal(listener.requestTimeout, 0)
  assert.equal(listener.headersTimeout, 60_000)
  const device = await pair()
  const jsonStarted = new Promise(resolve => { armed = resolve })
  const json = open('POST', '/api/rooms/a/frame', { headers: { ...device, 'content-type': 'application/json' } })
  t.after(() => json.req.destroy())
  json.req.write('{')
  const expire = await jsonStarted
  expire()
  assert.equal((await json.response).status, 408)
  const upload = open('POST', LOBBY, { headers: device })
  t.after(() => upload.req.destroy())
  upload.req.write('more')
  await uploadStarted
  assert.equal(deadlines.size, 0)
  upload.req.end(' data')
  assert.equal((await upload.response).body.bytes, 9)
})

test('the body deadline closes an incomplete connection after an early refusal', async t => {
  let expire
  const requestTimers = { set: run => { expire = run; return run }, clear() {} }
  const { listener, open } = await setup(t, { requestTimers })
  const receiving = once(listener, 'request')
  const refused = open('POST', '/api/rooms/a/frame', { headers: { connection: 'keep-alive', 'content-type': 'application/json' } })
  t.after(() => refused.req.destroy())
  refused.req.write('{')
  const [request] = await receiving
  assert.equal((await refused.response).status, 401)
  assert.equal(request.complete, false)
  assert.equal(request.socket.destroyed, false)
  expire()
  assert.equal(request.socket.destroyed, true)
})
