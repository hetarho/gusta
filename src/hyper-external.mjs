// External access: a one-time code, a trusted device's approval and the temporary session it starts (HYPER-31).
// All of it lives in this process's memory. Nothing here writes a file, and the journal learns only that something changed.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { CONTRACT } from './hyper-contract.mjs'
import { cookieValues, deviceLabel, randomDigits } from './hyper-pairing.mjs'
import { readUiLanguage } from './ui-language.mjs'

export const EXTERNAL = {
  codeLength: CONTRACT.externalCodeLength,
  codeTtlMs: 2 * 60_000,
  maxAttempts: 5,
  entriesPerMinute: 10, // for the whole server: an address behind the proxy is only a header's word
  approvalMs: 2 * 60_000,
  confirmLength: 6,
  lengths: CONTRACT.externalLengths, // idle time in minutes
}
export const EXTERNAL_COOKIE = '__Host-gusta-hyper-external'

const digest = value => createHash('sha256').update(value).digest()
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const iso = ms => new Date(ms).toISOString()
// 'all', or the project ids as a copy that a caller may keep.
const copyScope = projects => projects === 'all' ? 'all' : [...projects]

/** @param {import('./hyper-contract.mjs').HyperContext} context */
export function create({ settings, journal, services, clock, deps = {} }) {
  const random = deps.randomBytes ?? randomBytes
  const listeners = new Set()
  const sessions = new Map()
  let code = null // the one unused code: {digest, triesLeft, expiresAt, projects, lobby, minutes}
  let request = null // the one entry that waits for the owner: {id, tokenDigest, confirm, device, expiresAt, projects, lobby, minutes}
  let entries = [] // when each entry of the last minute came
  let timer

  // Read at each call: the host name is connected and disconnected while the server runs.
  const host = () => {
    const name = settings['hyper-external-host'] ?? '-'
    return name === '-' ? null : name
  }
  const endOf = session => session.usedAt + session.minutes * 60_000

  // The change already stands in memory, so an event that cannot be stored must not undo it.
  function changed() {
    schedule()
    try { journal.append('system', 'external') }
    catch (error) { process.emitWarning(`The hyper orchestrator cannot record an external access event: ${error?.code}`) }
  }

  function drop(ended) {
    for (const { id } of ended) sessions.delete(id)
    for (const { id } of ended) for (const fn of listeners) fn(id)
  }

  // Every entry point calls this first, so nothing past its time is used even when the timer is late.
  function expire() {
    const now = clock(), connected = host() !== null
    const before = [code, request]
    if (code && (!connected || now >= code.expiresAt)) code = null
    if (request && (!connected || now >= request.expiresAt)) request = null
    const ended = [...sessions.values()].filter(session => now >= endOf(session))
    drop(ended)
    if (ended.length || before[0] !== code || before[1] !== request) changed()
  }

  // One timer for the earliest end, so an open stream closes without waiting for a request.
  function schedule() {
    clearTimeout(timer)
    const times = [code?.expiresAt, request?.expiresAt, ...[...sessions.values()].map(endOf)].filter(time => time !== undefined)
    if (!times.length) return
    timer = setTimeout(() => { expire(); schedule() }, Math.max(1, Math.min(...times) - clock()))
    timer.unref?.()
  }

  function byToken(token) {
    if (typeof token !== 'string' || !token) return {}
    const hash = digest(token)
    const matches = entry => timingSafeEqual(entry.tokenDigest, hash)
    return { waiting: request && matches(request) ? request : null, session: [...sessions.values()].find(matches) }
  }

  function requireHost() {
    if (!host()) throw refuse(409, 'External access is off. Connect an external host name first.')
  }

  return {
    // The connected external host name, or null.
    host,

    async issue({ projects, lobby, minutes } = {}) {
      requireHost()
      if (projects !== 'all' && !(Array.isArray(projects) && projects.length)) throw refuse(400, 'Choose every project or at least one project.')
      if (typeof lobby !== 'boolean') throw refuse(400, 'Choose whether the lobby is readable.')
      if (!EXTERNAL.lengths.includes(minutes)) throw refuse(400, `The idle time is one of ${EXTERNAL.lengths.join(', ')} minutes.`)
      const chosen = projects === 'all' ? 'all' : [...new Set(projects)]
      if (chosen !== 'all') {
        const known = new Set((await services.projects.list()).map(({ id }) => id))
        if (!chosen.every(id => known.has(id))) throw refuse(400, 'The scope names a project that is not registered.')
        requireHost()
      }
      const value = randomDigits(random, EXTERNAL.codeLength)
      const expiresAt = clock() + EXTERNAL.codeTtlMs
      code = { digest: digest(value), triesLeft: EXTERNAL.maxAttempts, expiresAt, projects: chosen, lobby, minutes }
      // An unanswered request belongs to the earlier code and goes with it.
      request = null
      changed()
      return { code: value, expiresAt: iso(expiresAt) }
    },

    cancel() {
      if (!code && !request) return
      code = request = null
      changed()
    },

    // From the external page. The token opens nothing until the owner approves the request.
    enter(value, headers = {}) {
      expire()
      const now = clock()
      entries = entries.filter(at => now - at < 60_000)
      if (entries.length >= EXTERNAL.entriesPerMinute) throw refuse(429, 'Too many entries. Try again in a minute.')
      entries.push(now)
      if (typeof value !== 'string' || !/^\d+$/.test(value) || value.length !== EXTERNAL.codeLength) {
        throw refuse(400, `Enter the ${EXTERNAL.codeLength}-digit code.`)
      }
      if (!code) throw refuse(403, 'No code is active. Issue a new one on a trusted device.', { triesLeft: 0 })
      if (!timingSafeEqual(digest(value), code.digest)) {
        const triesLeft = code.triesLeft -= 1
        if (!triesLeft) {
          code = null
          changed()
        }
        throw refuse(403, 'The code is wrong.', { triesLeft })
      }
      const { projects, lobby, minutes } = code
      const token = random(32).toString('base64url')
      request = {
        id: random(8).toString('hex'), tokenDigest: digest(token), confirm: randomDigits(random, EXTERNAL.confirmLength),
        device: deviceLabel(headers['user-agent']), expiresAt: now + EXTERNAL.approvalMs, projects, lobby, minutes,
      }
      code = null
      changed()
      return { token, confirm: request.confirm, expiresAt: iso(request.expiresAt) }
    },

    async answer(id, approve) {
      if (typeof approve !== 'boolean') throw refuse(400, 'Approve or refuse the request.')
      const waiting = () => {
        expire()
        if (request?.id !== id) throw refuse(404, 'The request is no longer waiting.')
        return request
      }
      const asked = waiting()
      if (approve) {
        const allowed = asked.projects === 'all' ? (await services.projects.list()).map(project => project.id) : asked.projects
        // The request can end, or be answered on another device, while the projects are read.
        waiting()
        const now = clock()
        const { tokenDigest, device, projects, lobby, minutes } = asked
        sessions.set(id, { id, tokenDigest, device, projects, allowed: new Set(allowed), lobby, minutes, startedAt: now, usedAt: now })
      }
      request = null
      changed()
    },

    // What the external page may know about its own token.
    state(token) {
      expire()
      const { waiting, session } = byToken(token)
      const found = waiting ?? session
      if (!found) return { state: 'none' }
      const { device, minutes, projects, lobby } = found
      const shown = { device, minutes, scope: copyScope(projects), lobby }
      return waiting ? { state: 'waiting', confirm: waiting.confirm, ...shown } : { state: 'active', ...shown }
    },

    // Never extends the session: only `touch` does.
    authenticate(token) {
      expire()
      const { session } = byToken(token)
      return session ? { id: session.id, projects: new Set(session.allowed), lobby: session.lobby } : null
    },

    // The owner acted in the session.
    touch(id) {
      expire()
      const session = sessions.get(id)
      if (!session) return
      session.usedAt = clock()
      schedule()
    },

    logout(token) {
      expire()
      const { waiting, session } = byToken(token)
      if (waiting) request = null
      if (session) drop([session])
      if (waiting || session) changed()
    },

    end(id) {
      expire()
      const session = sessions.get(id)
      if (!session) throw refuse(404, 'The external session has already ended.')
      drop([session])
      changed()
    },

    endAll() {
      expire()
      if (!sessions.size) return
      drop([...sessions.values()])
      changed()
    },

    onEnd(fn) { listeners.add(fn) },

    // For trusted devices. The code's digits are shown once, by `issue`.
    view() {
      expire()
      return {
        host: host(),
        code: code && { expiresAt: iso(code.expiresAt), projects: copyScope(code.projects), lobby: code.lobby, minutes: code.minutes },
        request: request && {
          id: request.id, confirm: request.confirm, device: request.device, projects: copyScope(request.projects),
          lobby: request.lobby, minutes: request.minutes, expiresAt: iso(request.expiresAt),
        },
        sessions: [...sessions.values()].map(session => {
          const { id, device, projects, lobby, minutes, startedAt } = session
          return { id, device, projects: copyScope(projects), lobby, minutes, startedAt: iso(startedAt) }
        }),
      }
    },

    dispose() { clearTimeout(timer) },
  }
}

// For paired devices: the control server's pairing check applies to every /api/ route.
export function routes(context, service) {
  const { external, issueExternalCode, cancelExternalCode, answerExternal, endExternalSession, endExternalSessions } = CONTRACT.routes
  return [
    { ...external, handler: () => service.view() },
    { ...issueExternalCode, handler: ({ body }) => service.issue({ projects: body?.projects, lobby: body?.lobby, minutes: body?.minutes }) },
    { ...cancelExternalCode, handler: () => service.cancel() },
    { ...answerExternal, handler: ({ params, body }) => service.answer(params.id, body?.approve) },
    { ...endExternalSession, handler: ({ params }) => service.end(params.id) },
    { ...endExternalSessions, handler: () => service.endAll() },
  ]
}

// A session cookie: the browser forgets it when it closes, and the server's own end comes first.
const cookie = (value, more = '') => `${EXTERNAL_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict${more}`
const CLEARED = cookie('', '; Max-Age=0')
const externalToken = headers => cookieValues(headers.cookie, EXTERNAL_COOKIE)[0]

// The session of a request to the external listener. Without one it refuses, and clears a cookie that opens nothing any more.
export function requireSession(service, { headers, setHeader }) {
  const token = externalToken(headers)
  const session = service.authenticate(token)
  if (session) return session
  if (token !== undefined && service.state(token).state === 'none') setHeader('set-cookie', CLEARED)
  throw refuse(401, 'There is no external session.')
}

// The external listener's own routes. Like the pairing routes, they get the request headers and `setHeader`.
export function externalRoutes({ services, protocol, clientBuild }, service) {
  const { session, enter, logout, touch } = CONTRACT.externalRoutes
  // Names for the page: an id says nothing to the owner.
  const named = async scope => scope === 'all' ? 'all'
    : (await services.projects.list()).filter(({ id }) => scope.includes(id)).map(({ id, name }) => ({ id, name }))
  return [
    { ...session, handler: async (request, { headers, setHeader }) => {
      const token = externalToken(headers)
      const { scope, ...found } = service.state(token)
      if (token !== undefined && found.state === 'none') setHeader('set-cookie', CLEARED)
      return { plane: 'external', ...found, ...(scope && { projects: await named(scope) }), language: await readUiLanguage(), protocol,
        // Before a session the page is told nothing else of the server (HYPER-31).
        ...(found.state === 'active' && await clientBuild()) }
    } },
    { ...enter, handler: ({ body }, { headers, setHeader }) => {
      const { token, ...shown } = service.enter(body?.code, headers)
      setHeader('set-cookie', cookie(token))
      return shown
    } },
    // Also ends a request that still waits for the owner.
    { ...logout, handler: (request, own) => {
      const token = externalToken(own.headers)
      if (service.state(token).state === 'none') requireSession(service, own)
      service.logout(token)
      own.setHeader('set-cookie', CLEARED)
    } },
    { ...touch, handler: (request, own) => service.touch(requireSession(service, own).id) },
  ]
}
