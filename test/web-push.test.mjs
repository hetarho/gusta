import assert from 'node:assert/strict'
import nodeCrypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createVapidKeys, encryptMessage, readSubscription, sendPush, WEB_PUSH } from '../src/web-push.mjs'

// RFC 8291 section 5 and appendix A
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  receiverPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}
const bytes = text => Buffer.from(text, 'base64url')
const json = text => JSON.parse(bytes(text).toString())
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-secret'
const subscription = { endpoint: ENDPOINT, keys: { p256dh: RFC.p256dh, auth: RFC.auth } }
const keys = createVapidKeys()
const NOW = 1_800_000_000_000

async function send(answer, message = {}) {
  const calls = []
  const request = async (url, options) => { calls.push({ url, options }); return answer(options) }
  const result = await sendPush({ subscription, keys, payload: { title: 'payload-secret' }, ...message }, { request, clock: () => NOW })
  return { result, calls }
}
const status = code => () => new Response(null, { status: code, headers: { location: 'https://example.com/' } })

function decrypt(body) {
  const receiver = nodeCrypto.createECDH('prime256v1')
  receiver.setPrivateKey(bytes(RFC.receiverPrivate))
  const salt = body.subarray(0, 16), sender = body.subarray(21, 86)
  const derive = (secret, from, info, length) => Buffer.from(nodeCrypto.hkdfSync('sha256', secret, from, info, length))
  const secret = derive(receiver.computeSecret(sender), bytes(RFC.auth), Buffer.concat([Buffer.from('WebPush: info\0'), bytes(RFC.p256dh), sender]), 32)
  const decipher = nodeCrypto.createDecipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12))
  decipher.setAuthTag(body.subarray(-16))
  const plain = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()])
  assert.equal(plain.at(-1), 2)
  return plain.subarray(0, -1).toString()
}

test('encryption reproduces the example of RFC 8291', () => {
  const createECDH = curve => {
    const pair = nodeCrypto.createECDH(curve)
    pair.setPrivateKey(bytes(RFC.senderPrivate))
    return { generateKeys: () => pair.getPublicKey(), computeSecret: other => pair.computeSecret(other) }
  }
  const body = encryptMessage(Buffer.from(RFC.plaintext), RFC, { createECDH, randomBytes: () => bytes(RFC.salt) })
  assert.equal(body.toString('base64url'), RFC.body)
  assert.equal(decrypt(body), RFC.plaintext)
})

test('a message is posted with a verifiable VAPID token and opens on the device', async () => {
  const { result, calls: [{ url, options }] } = await send(status(201), { topic: '0123456789ab', urgency: 'high' })
  assert.equal(result, 'sent')
  assert.equal(url, ENDPOINT)
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'manual')
  assert.equal(decrypt(options.body), '{"title":"payload-secret"}')
  const { authorization, ...headers } = options.headers
  assert.deepEqual(headers, {
    'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(WEB_PUSH.ttlSeconds), urgency: 'high', topic: '0123456789ab',
  })

  const [, head, claims, signature, k] = authorization.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/)
  assert.equal(k, keys.publicKey)
  assert.deepEqual(json(head), { typ: 'JWT', alg: 'ES256' })
  const point = bytes(k)
  const key = nodeCrypto.createPublicKey({
    format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  })
  assert.ok(nodeCrypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, bytes(signature)))
  const { aud, exp, sub } = json(claims)
  assert.equal(aud, 'https://fcm.googleapis.com')
  assert.ok(exp > NOW / 1000 && exp <= NOW / 1000 + 24 * 60 * 60)
  const { repository } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(`git+${sub}.git`, repository.url)
})

test('only a well-formed subscription of the supported push service is read', async () => {
  assert.deepEqual(readSubscription({ ...subscription, expirationTime: null }), subscription)
  assert.ok(readSubscription({ ...subscription, endpoint: 'https://fcm.googleapis.com:443/x' }))
  const offCurve = bytes(RFC.p256dh)
  offCurve[64] ^= 1
  const refused = [
    null, 'text', {}, { endpoint: ENDPOINT },
    ...[
      undefined, 'fcm.googleapis.com/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://user@fcm.googleapis.com/x',
      'https://:word@fcm.googleapis.com/x', 'https://fcm.googleapis.com.example.com/x', 'https://a.fcm.googleapis.com/x', 'https://127.0.0.1/x',
    ].map(endpoint => ({ ...subscription, endpoint })),
    ...[undefined, 7, '', RFC.auth, `${RFC.p256dh}=`, offCurve.toString('base64url')].map(p256dh => ({ ...subscription, keys: { p256dh, auth: RFC.auth } })),
    ...[undefined, 7, '', RFC.p256dh, `${RFC.auth}==`, '!'.repeat(22)].map(auth => ({ ...subscription, keys: { p256dh: RFC.p256dh, auth } })),
  ]
  for (const value of refused) assert.equal(readSubscription(value), null, JSON.stringify(value))
  const { result, calls } = await send(status(201), { subscription: { ...subscription, endpoint: 'https://example.com/x' } })
  assert.deepEqual([result, calls.length], ['failed', 0])
})

test('the push service answer becomes sent, gone or failed', async () => {
  for (const [code, expected] of [[200, 'sent'], [201, 'sent'], [404, 'gone'], [410, 'gone'], [301, 'failed'], [307, 'failed'], [400, 'failed'], [403, 'failed'], [429, 'failed'], [500, 'failed']]) {
    const { result, calls } = await send(status(code))
    assert.deepEqual([code, result, calls.length], [code, expected, 1])
  }
})

test('a failure never throws and names no secret', async () => {
  assert.equal((await send(() => { throw new Error(`cannot reach ${ENDPOINT}`) })).result, 'failed')
  for (const message of [{ keys: undefined }, { keys: { ...keys, privateKey: 'x' } }, { payload: undefined }, { payload: 'x'.repeat(4000) }, { topic: 'a b' }, { topic: 'a'.repeat(33) }, { ttl: -1 }, { urgency: 'now' }]) {
    const { result, calls } = await send(status(201), message)
    assert.deepEqual([result, calls.length], ['failed', 0], Object.keys(message)[0])
  }
})

test('a request without an answer is aborted and failed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let signal
  const pending = send(options => { signal = options.signal; return new Promise(() => {}) })
  t.mock.timers.tick(WEB_PUSH.timeoutMs - 1)
  assert.equal(signal.aborted, false)
  t.mock.timers.tick(1)
  assert.equal((await pending).result, 'failed')
  assert.equal(signal.aborted, true)
})
