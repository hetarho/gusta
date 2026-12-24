// One Web Push message: signed (VAPID, RFC 8292), encrypted (RFC 8291) and posted to the browser's push service.
// The endpoint, the keys and the payload are secrets, so no error and no result of this module carries one.
import nodeCrypto from 'node:crypto'

export const WEB_PUSH = {
  hosts: ['fcm.googleapis.com'], // the push service of a supported browser
  subject: 'https://github.com/hetarho/gusta', // the contact a push service sees: the project, never the owner
  ttlSeconds: 24 * 60 * 60, // how long the push service keeps a message for an unreachable device
  timeoutMs: 10_000,
  tokenSeconds: 12 * 60 * 60, // RFC 8292 allows at most 24 hours
  maxPlaintextBytes: 3993, // fills the 4096-byte body every push service must accept
}
const CURVE = 'prime256v1'
const RECORD_SIZE = 4096
const URGENCIES = ['very-low', 'low', 'normal', 'high']

const encode = bytes => Buffer.from(bytes).toString('base64url')
const encodeJson = value => encode(JSON.stringify(value))
const derive = (secret, salt, info, length) => Buffer.from(nodeCrypto.hkdfSync('sha256', secret, salt, info, length))

function readKey(value, length) {
  if (typeof value !== 'string') return null
  const bytes = Buffer.from(value, 'base64url')
  return bytes.length === length && encode(bytes) === value ? bytes : null
}

function readPoint(value) {
  const bytes = readKey(value, 65)
  if (bytes?.[0] !== 4) return null
  try { nodeCrypto.ECDH.convertKey(bytes, CURVE) } catch { return null } // not on the curve
  return bytes
}

/** The server's signing pair: the raw public point, which a browser takes as `applicationServerKey`, and the raw scalar. */
export function createVapidKeys() {
  const { x, y, d } = nodeCrypto.generateKeyPairSync('ec', { namedCurve: CURVE }).privateKey.export({ format: 'jwk' })
  const point = Buffer.concat([Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')])
  return { publicKey: encode(point), privateKey: d }
}

/** A validated copy of what a browser's `PushSubscription` serializes to, or null. */
export function readSubscription(value) {
  const { endpoint, keys } = value ?? {}
  if (typeof endpoint !== 'string' || !URL.canParse(endpoint)) return null
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !WEB_PUSH.hosts.includes(url.hostname)) return null
  if (!readPoint(keys?.p256dh) || !readKey(keys?.auth, 16)) return null
  return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

/** The `aes128gcm` body (RFC 8188) of one record that only the subscribed browser can open. */
export function encryptMessage(plaintext, { p256dh, auth }, { randomBytes = nodeCrypto.randomBytes, createECDH = nodeCrypto.createECDH } = {}) {
  if (plaintext.length > WEB_PUSH.maxPlaintextBytes) throw new Error('The push message is too large')
  const receiver = Buffer.from(p256dh, 'base64url')
  const pair = createECDH(CURVE)
  const sender = pair.generateKeys()
  const salt = randomBytes(16)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender])
  const secret = derive(pair.computeSecret(receiver), Buffer.from(auth, 'base64url'), info, 32)
  const key = derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16)
  const nonce = derive(secret, salt, 'Content-Encoding: nonce\0', 12)
  const cipher = nodeCrypto.createCipheriv('aes-128-gcm', key, nonce)
  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(RECORD_SIZE)
  return Buffer.concat([
    salt, recordSize, Buffer.of(sender.length), sender,
    cipher.update(plaintext), cipher.update(Buffer.of(2)), cipher.final(), cipher.getAuthTag(), // 2 marks the last record
  ])
}

function vapidHeader(endpoint, { publicKey, privateKey }, now) {
  const point = readPoint(publicKey)
  const key = nodeCrypto.createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: encode(point.subarray(1, 33)), y: encode(point.subarray(33)), d: privateKey },
  })
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + WEB_PUSH.tokenSeconds, sub: WEB_PUSH.subject }
  const unsigned = `${encodeJson({ typ: 'JWT', alg: 'ES256' })}.${encodeJson(claims)}`
  const signature = nodeCrypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${encode(signature)}, k=${publicKey}`
}

const optionsAreValid = ({ topic, ttl, urgency }) =>
  (topic === undefined || /^[\w-]{1,32}$/.test(topic)) && Number.isSafeInteger(ttl) && ttl >= 0 && URGENCIES.includes(urgency)

/**
 * Sends one JSON value. A later message replaces a waiting one of the same `topic`. Never throws.
 * @returns {Promise<'sent' | 'gone' | 'failed'>} `gone`: the subscription no longer exists and can be deleted
 */
export async function sendPush(
  { subscription, keys, payload, topic, ttl = WEB_PUSH.ttlSeconds, urgency = 'normal' },
  { request = globalThis.fetch, clock = Date.now, randomBytes, createECDH } = {},
) {
  const abort = new AbortController()
  let timer
  try {
    const target = readSubscription(subscription)
    if (!target || !optionsAreValid({ topic, ttl, urgency })) return 'failed'
    const body = encryptMessage(Buffer.from(JSON.stringify(payload)), target.keys, { randomBytes, createECDH })
    const headers = {
      authorization: vapidHeader(target.endpoint, keys, clock()),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(ttl),
      urgency,
      ...(topic === undefined ? {} : { topic }),
    }
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { abort.abort(); reject(new Error('timeout')) }, WEB_PUSH.timeoutMs)
    })
    const response = await Promise.race([
      request(target.endpoint, { method: 'POST', headers, body, redirect: 'manual', signal: abort.signal }), timeout,
    ])
    response.body?.cancel().catch(() => {}) // the status is the whole answer; an unread body would hold the connection
    if (response.status === 404 || response.status === 410) return 'gone'
    return response.status >= 200 && response.status < 300 ? 'sent' : 'failed'
  } catch {
    return 'failed' // the reason could quote the endpoint
  } finally {
    clearTimeout(timer)
  }
}
