import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { callLocal } from '../src/hyper-cli.mjs'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { create, PAIRING, pairingCLI } from '../src/hyper-pairing.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'

const PHONE = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36'
// The device cookie's name, and its former one, which an older version alone sets and reads (HYPER-59).
const NAME = 'gusta-web-device', FORMER = 'gusta-hyper-device'
// What a device gets with a token. The names alone differ from what an older version wrote.
const setCookies = (token, secure = '') => [NAME, FORMER].map(name => `${name}=${token}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict${secure}`)
const tokenOf = cookies => cookies[0].split(/[=;]/)[1]

async function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-pairing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const time = { now: 1_000_000 }
  const open = () => create({ env: { XDG_STATE_HOME: dir }, clock: () => time.now, deps: {} })
  return { time, open, pairing: await open(), file: path.join(dir, 'gusta/hyper/devices.json') }
}
// The request of a browser that took those cookies.
const cookieOf = cookies => ({ cookie: ['other=1', ...cookies.map(text => text.split(';')[0])].join('; ') })
const wrongFor = code => String((Number(code) + 1) % 10 ** PAIRING.codeLength).padStart(PAIRING.codeLength, '0')

test('a code pairs one device once and a new code replaces the old one', async t => {
  const { pairing } = await setup(t)
  assert.throws(() => pairing.pair('123456', {}), { statusCode: 403, data: { triesLeft: 0 } })
  const { code } = pairing.mint()
  assert.match(code, new RegExp(`^\\d{${PAIRING.codeLength}}$`))
  for (const value of [undefined, Number(code), code + '0', '']) assert.throws(() => pairing.pair(value, {}), { statusCode: 400 })
  const headers = cookieOf(pairing.pair(code, {}))
  assert.equal(pairing.authenticate(headers), pairing.list()[0].id)
  assert.throws(() => pairing.pair(code, {}), { statusCode: 403 })

  let old = pairing.mint().code
  let fresh = pairing.mint().code
  while (fresh === old) fresh = pairing.mint().code
  assert.throws(() => pairing.pair(old, {}), { statusCode: 403 })
  pairing.pair(fresh, {})
  assert.equal(pairing.list().length, 2)
})

test('a code expires after its lifetime and after too many wrong tries', async t => {
  const { pairing, time } = await setup(t)
  const late = pairing.mint().code
  time.now += PAIRING.codeTtlMs
  assert.throws(() => pairing.pair(late, {}), { statusCode: 403, data: { triesLeft: 0 } })

  const { code } = pairing.mint()
  time.now += PAIRING.codeTtlMs - 1
  for (let left = PAIRING.maxAttempts - 1; left >= 0; left--) {
    assert.throws(() => pairing.pair(wrongFor(code), {}), { statusCode: 403, data: { triesLeft: left } })
  }
  assert.throws(() => pairing.pair(code, {}), { statusCode: 403, data: { triesLeft: 0 } })
  assert.deepEqual(pairing.list(), [])
})

test('a device stays paired after a restart until it is revoked, and its token is not stored', async t => {
  const { pairing, open, file, time } = await setup(t)
  const cookies = pairing.pair(pairing.mint().code, { 'user-agent': PHONE })
  const headers = cookieOf(cookies)
  const stored = readFileSync(file, 'utf8')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!stored.includes(tokenOf(cookies)))
  assert.equal(JSON.parse(stored).devices[0].label, 'Chrome on Android')

  const again = await open()
  const id = again.authenticate(headers)
  assert.ok(id)
  time.now += PAIRING.touchMs
  again.authenticate(headers)
  assert.equal(again.list()[0].lastSeenAt, new Date(time.now).toISOString())

  const revoked = []
  again.onRevoke(device => revoked.push(device))
  assert.throws(() => again.revoke('nobody'), { statusCode: 404 })
  again.revoke(id)
  assert.deepEqual(revoked, [id])
  assert.equal(again.authenticate(headers), null)
  assert.equal((await open()).authenticate(headers), null)

  writeFileSync(file, '{"devices":[{}]}')
  await assert.rejects(open(), /devices\.json/)
})

test('a token is set under both names, closed to scripts and other sites, and Secure behind HTTPS', async t => {
  const { pairing } = await setup(t)
  const plain = pairing.pair(pairing.mint().code, {})
  const token = tokenOf(plain)
  assert.equal(Buffer.from(token, 'base64url').length, 32)
  assert.deepEqual(plain, setCookies(token))
  assert.deepEqual(pairing.renew(cookieOf(plain)), plain)
  const https = { 'x-forwarded-proto': 'https' }
  assert.deepEqual(pairing.renew({ ...cookieOf(plain), ...https }), setCookies(token, '; Secure'))
  const secure = pairing.pair(pairing.mint().code, https)
  assert.deepEqual(secure, setCookies(tokenOf(secure), '; Secure'))
})

test('a paired token under either name is accepted and renewed under both, and nothing stored changes', async t => {
  const { pairing, file } = await setup(t)
  const pair = () => tokenOf(pairing.pair(pairing.mint().code, {}))
  const revoked = pair()
  pairing.revoke(pairing.list()[0].id)
  const token = pair(), other = pair()
  const [{ id }] = pairing.list()
  const stored = readFileSync(file, 'utf8')
  for (const cookie of [
    `${FORMER}=${token}`, // paired by an older version
    `${NAME}=${token}`,
    `${NAME}=${token}; ${FORMER}=${token}`,
    `${NAME}=${revoked}; ${FORMER}=${token}`, // revoked and paired again by an older version during a return
    `${NAME}=${token}; ${FORMER}=${revoked}`,
    `${FORMER}=${revoked}; ${FORMER}=${token}`,
    `${FORMER}=${other}; ${NAME}=${token}`, // two paired devices: the present name decides
  ]) {
    assert.equal(pairing.authenticate({ cookie }), id, cookie)
    assert.deepEqual(pairing.renew({ cookie }), setCookies(token), cookie)
  }
  for (const cookie of [undefined, '', `${NAME}=`, `${FORMER}=`, `${NAME}=x; ${FORMER}=x`, `${NAME}=${revoked}; ${FORMER}=${revoked}`, `other=${token}`]) {
    assert.equal(pairing.authenticate({ cookie }), null, cookie)
    assert.equal(pairing.renew({ cookie }), null, cookie)
  }
  assert.equal(readFileSync(file, 'utf8'), stored)
})

test('dev reads prod devices afresh without touching, renewing, pairing or revoking', async t => {
  const { pairing, file, time } = await setup(t)
  const env = { XDG_STATE_HOME: path.dirname(path.dirname(path.dirname(file))) }
  const dev = await create({ env, clock: () => time.now, deps: {}, instance: 'dev' })
  const cookies = pairing.pair(pairing.mint().code, {}), headers = cookieOf(cookies)
  const before = readFileSync(file, 'utf8')
  time.now += PAIRING.touchMs * 2
  const id = dev.authenticate(headers)
  assert.ok(id)
  for (const one of cookies) assert.equal(dev.authenticate(cookieOf([one])), id)
  assert.equal(dev.renew(headers), null)
  assert.throws(() => dev.mint(), { statusCode: 409 })
  assert.throws(() => dev.pair('000000', {}), { statusCode: 409 })
  assert.throws(() => dev.revoke(id), { statusCode: 409 })
  assert.equal(readFileSync(file, 'utf8'), before)
  pairing.revoke(id)
  const revoked = readFileSync(file, 'utf8')
  assert.equal(dev.authenticate(headers), null)
  assert.equal(readFileSync(file, 'utf8'), revoked)
  const next = cookieOf(pairing.pair(pairing.mint().code, {}))
  const paired = readFileSync(file, 'utf8')
  assert.ok(dev.authenticate(next))
  assert.equal(readFileSync(file, 'utf8'), paired)
})

test('the label never repeats text of the device', async t => {
  const { pairing } = await setup(t)
  pairing.pair(pairing.mint().code, { 'user-agent': '\u009b31m evil' })
  assert.equal(pairing.list()[0].label, 'Unknown browser')
})

test('a paired device gets a code for one more device, and no code is written down', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-pairing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { XDG_STATE_HOME: dir }
  const time = { now: 1_000_000 }
  const logs = []
  const server = await createHyperServer({
    env, root: dir,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' },
    deps: { loadModule: async () => null, clientDist: path.join(dir, 'dist'), clock: () => time.now, log: text => logs.push(text) },
  })
  t.after(() => server.close())
  const { host, port } = server.control
  const post = async (route, body, headers = {}) => {
    const response = await fetch(`http://${host}:${port}${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    })
    return { status: response.status, cookies: response.headers.getSetCookie(), body: await response.json() }
  }
  const { pairCode, pair, session } = CONTRACT.routes
  assert.equal((await post(pairCode.path, {})).status, 401)

  const terminal = await callLocal(CONTRACT.localRoutes.pairCode, {}, { env })
  const first = await post(pair.path, { code: terminal.code })
  // Each name comes in a line of its own, from pairing and from the session check that renews it.
  assert.deepEqual(first.cookies, setCookies(tokenOf(first.cookies)))
  const headers = cookieOf(first.cookies)
  assert.deepEqual((await fetch(`http://${host}:${port}${session.path}`, { headers })).headers.getSetCookie(), first.cookies)
  const made = await post(pairCode.path, {}, headers)
  assert.equal(made.status, 200)
  assert.equal(made.body.expiresAt, new Date(time.now + PAIRING.codeTtlMs).toISOString())
  assert.equal((await post(pair.path, { code: made.body.code })).status, 200)
  assert.equal((await post(pair.path, { code: made.body.code })).status, 403)

  const waiting = (await post(pairCode.path, {}, headers)).body.code
  let replacing = (await post(pairCode.path, {}, headers)).body.code
  while (replacing === waiting) replacing = (await post(pairCode.path, {}, headers)).body.code
  assert.equal((await post(pair.path, { code: waiting })).status, 403)
  time.now += PAIRING.codeTtlMs
  assert.equal((await post(pair.path, { code: replacing })).status, 403)

  // Every file of the state folder but the server's own record, whose token is random text.
  const written = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name !== 'server.json')
    .map(entry => readFileSync(path.join(entry.parentPath, entry.name), 'utf8')
      .replace(/"(tokenHash|id|pairedAt|lastSeenAt|at)":("[^"]*"|\d+)/g, ''))
  for (const code of [terminal.code, made.body.code, waiting, replacing]) {
    assert.ok([...written, ...logs].every(text => !text.includes(code)), 'a code was written down')
  }
})

test('gusta hyper devices lists, revokes and refuses other arguments', async () => {
  const calls = []
  const device = { id: 'ab', label: 'Chrome on Android', pairedAt: 'then', lastSeenAt: 'now' }
  let out = ''
  const deps = { env: {}, write: text => { out += text }, call: async (route, body) => { calls.push([route, body]); return body ? { revoked: device } : { devices: [device] } } }
  await pairingCLI('devices', [], deps)
  await pairingCLI('devices', ['revoke', 'ab'], deps)
  assert.deepEqual(calls, [['/local/devices', undefined], ['/local/devices', { revoke: 'ab' }]])
  assert.match(out, /ab {2}Chrome on Android/)
  await assert.rejects(pairingCLI('devices', ['revoke'], deps), /devices \[revoke <id>\]/)
  await assert.rejects(pairingCLI('pair', ['x'], deps), /gusta hyper pair/)
})
