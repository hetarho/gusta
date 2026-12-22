import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { create, DEVICE_COOKIE, PAIRING, pairingCLI } from '../src/hyper-pairing.mjs'

const PHONE = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36'

async function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-pairing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const time = { now: 1_000_000 }
  const open = () => create({ env: { XDG_STATE_HOME: dir }, clock: () => time.now, deps: {} })
  return { time, open, pairing: await open(), file: path.join(dir, 'gusta/hyper/devices.json') }
}
const cookieOf = setCookie => ({ cookie: `other=1; ${setCookie.split(';')[0]}` })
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
  for (const cookie of [undefined, '', `${DEVICE_COOKIE}=`, `${DEVICE_COOKIE}=x`]) assert.equal(pairing.authenticate({ cookie }), null)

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
  const setCookie = pairing.pair(pairing.mint().code, { 'user-agent': PHONE })
  const headers = cookieOf(setCookie)
  const stored = readFileSync(file, 'utf8')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!stored.includes(setCookie.split(/[=;]/)[1]))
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

test('the cookie is closed to scripts and other sites, and Secure behind HTTPS', async t => {
  const { pairing } = await setup(t)
  const plain = pairing.pair(pairing.mint().code, {})
  assert.match(plain, /; HttpOnly; SameSite=Strict$/)
  assert.equal(Buffer.from(plain.split(/[=;]/)[1], 'base64url').length, 32)
  assert.match(pairing.renew({ ...cookieOf(plain), 'x-forwarded-proto': 'https' }), /; Secure$/)
  assert.equal(pairing.renew({}), null)
})

test('the label never repeats text of the device', async t => {
  const { pairing } = await setup(t)
  pairing.pair(pairing.mint().code, { 'user-agent': '\u009b31m evil' })
  assert.equal(pairing.list()[0].label, 'Unknown browser')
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
