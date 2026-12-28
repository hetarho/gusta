// Which devices may use the control plane. A one-time code, from the server's terminal or a paired device, pairs one,
// and the device then proves itself with a random token in a cookie. Only the token's hash is stored.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT, hyperStateDir, serverFile } from './hyper-contract.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

export const PAIRING = {
  codeLength: 6,
  codeTtlMs: 10 * 60_000,
  maxAttempts: 5,
  touchMs: 60 * 60_000, // how stale a stored lastSeenAt may get
  cookieSeconds: 400 * 24 * 60 * 60, // the longest Chrome keeps a cookie; each session check renews it
}
export const DEVICE_COOKIE = 'gusta-web-device'
// With its former name, the only one that an older version sets and reads. While a return to such a version is supported
// (HYPER-59), a token is set under both names and accepted under either. Of two that are paired the present name's counts.
const DEVICE_COOKIES = [DEVICE_COOKIE, 'gusta-hyper-device']

const digest = value => createHash('sha256').update(value).digest()
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// Fixed words only: the header is the device's own text and the list is printed in a terminal.
export function deviceLabel(agent = '') {
  const find = names => names.find(([pattern]) => pattern.test(agent))?.[1]
  const browser = find([[/Edg/, 'Edge'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox/, 'Firefox'], [/Chrome/, 'Chrome'], [/Safari/, 'Safari']])
  const system = find([[/Android/, 'Android'], [/iPhone|iPad/, 'iOS'], [/Windows/, 'Windows'], [/Mac OS X/, 'macOS'], [/Linux/, 'Linux']])
  return [browser ?? 'Unknown browser', system].filter(Boolean).join(' on ')
}

export function randomDigits(random, length) {
  let digits = ''
  while (digits.length < length) {
    // 250 and up would make the low digits more likely.
    for (const byte of random(length)) if (byte < 250 && digits.length < length) digits += byte % 10
  }
  return digits
}

// Every value a `Cookie` header gives for `name`.
export function cookieValues(header = '', name) {
  return header.split(';').map(part => part.trim()).filter(part => part.startsWith(`${name}=`)).map(part => part.slice(name.length + 1))
}

// The Set-Cookie values that give a device its token, one for each name.
function deviceCookies(token, headers) {
  const secure = headers['x-forwarded-proto']?.split(',')[0].trim() === 'https'
  return DEVICE_COOKIES.map(name => `${name}=${token}; Path=/; Max-Age=${PAIRING.cookieSeconds}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`)
}

export async function create({ env, clock, deps, instance = 'prod' }) {
  const fs = deps.fs ?? nodeFs
  const random = deps.randomBytes ?? randomBytes
  const t = translator(await readUiLanguage())
  const file = path.join(hyperStateDir(env), 'devices.json')
  const revocations = new Set()
  let devices = load()
  let pending = null // the one active code: {digest, expiresAt, triesLeft}

  // A damaged list stops the start. Reading it as empty would drop every device at the next write.
  function load() {
    let text
    try { text = fs.readFileSync(file, 'utf8') } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    try {
      const { devices } = JSON.parse(text)
      if (devices.every(device => typeof device.id === 'string' && /^[\da-f]{64}$/.test(device.tokenHash))) return devices
    } catch { /* Not a device list. */ }
    throw new SkillPackageError(t(`${file} is damaged. Delete it and pair your devices again.`, `${file} 파일이 손상됐습니다. 지우고 기기를 다시 연결하세요.`))
  }

  // The new list counts only once it is stored.
  function save(next) {
    const draft = `${file}.tmp`
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.rmSync(draft, { force: true })
    fs.writeFileSync(draft, JSON.stringify({ devices: next }) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(draft, file)
    devices = next
  }

  const now = () => new Date(clock()).toISOString()
  const shown = ({ id, label, pairedAt, lastSeenAt }) => ({ id, label, pairedAt, lastSeenAt })

  // The device and the token that a request's cookies name, or null.
  function find(headers) {
    // A separate dev process must see pairings and revocations made by prod immediately.
    if (instance === 'dev') devices = load()
    for (const token of DEVICE_COOKIES.flatMap(name => cookieValues(headers.cookie, name))) {
      const hash = digest(token)
      const device = devices.find(({ tokenHash }) => timingSafeEqual(Buffer.from(tokenHash, 'hex'), hash))
      if (device) return { device, token }
    }
    return null
  }

  return {
    mint() {
      if (instance === 'dev') throw refuse(409, 'The dev instance is view-only.')
      const code = randomDigits(random, PAIRING.codeLength)
      pending = { digest: digest(code), expiresAt: clock() + PAIRING.codeTtlMs, triesLeft: PAIRING.maxAttempts }
      return { code, expiresAt: new Date(pending.expiresAt).toISOString() }
    },
    // Returns the Set-Cookie values of the new device.
    pair(code, headers) {
      if (instance === 'dev') throw refuse(409, 'The dev instance is view-only.')
      if (typeof code !== 'string' || !/^\d+$/.test(code) || code.length !== PAIRING.codeLength) {
        throw refuse(400, `Enter the ${PAIRING.codeLength}-digit code.`)
      }
      if (pending && clock() >= pending.expiresAt) pending = null
      if (!pending) throw refuse(403, 'No code is active. Run gusta hyper pair on the server for a new one.', { triesLeft: 0 })
      if (!timingSafeEqual(digest(code), pending.digest)) {
        const triesLeft = pending.triesLeft -= 1
        if (!triesLeft) pending = null
        throw refuse(403, 'The code is wrong.', { triesLeft })
      }
      pending = null
      const token = random(32).toString('base64url')
      const at = now()
      save([...devices, { id: random(4).toString('hex'), tokenHash: digest(token).toString('hex'), label: deviceLabel(headers['user-agent']), pairedAt: at, lastSeenAt: at }])
      return deviceCookies(token, headers)
    },
    // The id of the paired device a request comes from, or null.
    authenticate(headers) {
      const { device } = find(headers) ?? {}
      if (!device) return null
      if (instance !== 'dev' && clock() - Date.parse(device.lastSeenAt) >= PAIRING.touchMs) {
        try { save(devices.map(other => other === device ? { ...device, lastSeenAt: now() } : other)) }
        catch (error) { process.emitWarning(`The hyper orchestrator cannot update ${file}: ${error.code}`) }
      }
      return device.id
    },
    // The same token with a new lifetime, as `pair` returns it, or null when the device is not paired.
    renew(headers) {
      if (instance === 'dev') return null
      const { token } = find(headers) ?? {}
      return token ? deviceCookies(token, headers) : null
    },
    list: () => devices.map(shown),
    revoke(id) {
      if (instance === 'dev') throw refuse(409, 'The dev instance is view-only.')
      const device = devices.find(other => other.id === id)
      if (!device) throw refuse(404, `No paired device has the id ${id}.`)
      save(devices.filter(other => other !== device))
      for (const fn of revocations) fn(id)
      return shown(device)
    },
    onRevoke(fn) { revocations.add(fn) },
  }
}

// Unlike a service's handlers, these get the request headers and `setHeader` as a second argument.
export function routes(context, pairing) {
  const { session, pair, pairCode: ownCode } = CONTRACT.routes
  const { pairCode, devices } = CONTRACT.localRoutes
  return [
    { ...session, handler: async (request, { headers, setHeader }) => {
      if (context.instance === 'dev') {
        const paired = Boolean(pairing.authenticate(headers))
        return { plane: 'control', paired, language: await readUiLanguage(), instance: 'dev', protocol: context.protocol, ...(paired && await context.clientBuild()) }
      }
      const cookies = pairing.renew(headers)
      if (cookies) setHeader('set-cookie', cookies)
      // The pairing page shows the chosen theme too (HYPER-15). A paired device reads it from the theme route.
      return { plane: 'control', paired: Boolean(cookies), language: await readUiLanguage(), instance: 'prod', protocol: context.protocol, ...(cookies ? await context.clientBuild() : context.services.theme?.read()) }
    } },
    { ...pair, handler: ({ body }, { headers, setHeader }) => {
      setHeader('set-cookie', pairing.pair(body?.code, headers))
      return { paired: true }
    } },
    // For a paired device: the server's pairing check applies.
    { ...ownCode, handler: () => pairing.mint() },
    { method: 'POST', path: pairCode, local: true, handler: () => pairing.mint() },
    { method: 'GET', path: devices, local: true, handler: () => ({ devices: pairing.list() }) },
    { method: 'POST', path: devices, local: true, handler: ({ body }) => ({ revoked: pairing.revoke(body?.revoke) }) },
  ]
}

export async function pairingCLI(command, args, { env = process.env, call = callLocal, write = text => process.stdout.write(text) } = {}) {
  const t = translator(await readUiLanguage())
  const { pairCode, devices } = CONTRACT.localRoutes
  if (command === 'pair') {
    if (args.length) throw new SkillPackageError('gusta hyper pair')
    const { code } = await call(pairCode, {}, { env })
    const { host, port } = JSON.parse(nodeFs.readFileSync(serverFile(env), 'utf8')).control
    const address = `http://${host.includes(':') ? `[${host}]` : host}:${port}`
    const minutes = PAIRING.codeTtlMs / 60_000
    write(t(
      `Code: ${code}\nControl address: ${address}\nOpen the address, or your private network's name for it, on the device and enter the code. It works once, for ${minutes} minutes.\n`,
      `코드: ${code}\n제어 주소: ${address}\n기기에서 이 주소나 사설망에서 쓰는 이름으로 열고 코드를 입력하세요. 한 번만 쓸 수 있고 ${minutes}분 뒤 만료됩니다.\n`,
    ))
    return
  }
  if (!args.length) {
    const { devices: list } = await call(devices, undefined, { env })
    if (!list.length) return write(t('No paired devices. Pair one with gusta hyper pair.\n', '연결된 기기가 없습니다. gusta hyper pair로 연결하세요.\n'))
    for (const { id, label, pairedAt, lastSeenAt } of list) {
      write(t(`${id}  ${label}  paired ${pairedAt}  last seen ${lastSeenAt}\n`, `${id}  ${label}  연결 ${pairedAt}  마지막 사용 ${lastSeenAt}\n`))
    }
    return
  }
  if (args.length !== 2 || args[0] !== 'revoke') throw new SkillPackageError('gusta hyper devices [revoke <id>]')
  const { revoked } = await call(devices, { revoke: args[1] }, { env })
  write(t(`Revoked ${revoked.id} (${revoked.label}).\n`, `${revoked.id} (${revoked.label}) 연결을 해제했습니다.\n`))
}
