// External access: a one-time code, a trusted device's approval and the temporary session it starts (HYPER-31), and the
// right of a device whose session ended by its idle time to ask for a new one without a code (HYPER-52).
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
  reconnectMs: 24 * 60 * 60_000, // counted from the idle end
  reconnectMisses: 3, // reconnect requests in a row without an answer
}
export const EXTERNAL_COOKIE = '__Host-gusta-hyper-external'
export const EXTERNAL_MARK_COOKIE = '__Host-gusta-hyper-reconnect'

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
  // id → the right of a device to reconnect: {id, markDigest, device, projects, lobby, minutes, endedAt, missed, request}.
  // `projects` are the ids the ended session reached, and `request` is its one waiting reconnect request or null.
  const rights = new Map()
  let code = null // the one unused code: {digest, triesLeft, expiresAt, projects, lobby, minutes}
  let request = null // the one entry that waits for the owner: {id, tokenDigest, confirm, device, expiresAt, projects, lobby, minutes}
  let entries = [] // when each entry of the last minute came
  let timer

  // Read at each call: the host name is connected and disconnected while the server runs.
  const host = () => {
    const name = settings['publish-external-hostname'] ?? '-'
    return name === '-' ? null : name
  }
  const endOf = session => session.usedAt + session.minutes * 60_000
  const untilOf = right => right.endedAt + EXTERNAL.reconnectMs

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
    let lapsed = false
    for (const right of [...rights.values()]) {
      const unanswered = right.request && now >= right.request.expiresAt
      if (unanswered) {
        right.request = null
        right.missed += 1
      }
      const over = !connected || now >= untilOf(right) || right.missed >= EXTERNAL.reconnectMisses
      if (over) rights.delete(right.id)
      lapsed ||= unanswered || over
    }
    // Only the idle end leaves a right. The 24 hours count from that end, also when this runs late.
    if (connected) for (const session of ended) {
      const { id, markDigest, device, allowed, lobby, minutes } = session
      const right = { id, markDigest, device, projects: [...allowed], lobby, minutes, endedAt: endOf(session), missed: 0, request: null }
      if (now < untilOf(right)) rights.set(id, right)
    }
    if (ended.length || lapsed || before[0] !== code || before[1] !== request) changed()
  }

  // One timer for the earliest end, so an open stream closes without waiting for a request.
  function schedule() {
    clearTimeout(timer)
    const times = [
      code?.expiresAt, request?.expiresAt, ...[...sessions.values()].map(endOf),
      ...[...rights.values()].flatMap(right => [untilOf(right), right.request?.expiresAt]),
    ].filter(time => time !== undefined)
    if (!times.length) return
    timer = setTimeout(() => { expire(); schedule() }, Math.max(1, Math.min(...times) - clock()))
    timer.unref?.()
  }

  function byToken(token) {
    if (typeof token !== 'string' || !token) return {}
    const hash = digest(token)
    const matches = entry => timingSafeEqual(entry.tokenDigest, hash)
    // `right`: the one whose reconnect request the token waits for.
    const right = [...rights.values()].find(right => right.request && matches(right.request))
    return { waiting: request && matches(request) ? request : right?.request ?? null, right, session: [...sessions.values()].find(matches) }
  }

  function rightOf(mark) {
    if (typeof mark !== 'string' || !mark) return undefined
    const hash = digest(mark)
    return [...rights.values()].find(right => timingSafeEqual(right.markDigest, hash))
  }

  // Code entries and reconnect requests share one limit (HYPER-52).
  function countEntry() {
    const now = clock()
    entries = entries.filter(at => now - at < 60_000)
    if (entries.length >= EXTERNAL.entriesPerMinute) throw refuse(429, 'Too many entries. Try again in a minute.')
    entries.push(now)
  }

  const secret = () => random(32).toString('base64url')
  const forget = removed => {
    if (!removed.length) return
    for (const { id } of removed) rights.delete(id)
    changed()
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
      countEntry()
      const now = clock()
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
      const token = secret(), mark = secret()
      request = {
        id: random(8).toString('hex'), tokenDigest: digest(token), markDigest: digest(mark), confirm: randomDigits(random, EXTERNAL.confirmLength),
        device: deviceLabel(headers['user-agent']), expiresAt: now + EXTERNAL.approvalMs, projects, lobby, minutes,
      }
      code = null
      changed()
      return { token, mark, minutes, confirm: request.confirm, expiresAt: iso(request.expiresAt) }
    },

    // From the external page, without a code. Every refusal is the one of a device that never had a mark.
    reconnect(mark) {
      expire()
      countEntry()
      const right = rightOf(mark)
      if (!right) throw refuse(403, 'This device cannot reconnect. Enter a code.')
      // The device gets a new token and a new mark at each request, so an earlier copy of either opens nothing.
      const token = secret(), next = secret()
      const fresh = !right.request
      right.request ??= {
        id: random(8).toString('hex'), confirm: randomDigits(random, EXTERNAL.confirmLength), device: right.device,
        expiresAt: clock() + EXTERNAL.approvalMs, projects: right.projects, lobby: right.lobby, minutes: right.minutes,
      }
      right.request.tokenDigest = digest(token)
      right.markDigest = digest(next)
      if (fresh) {
        changed()
        // The owner sits at this device, away from the trusted ones (HYPER-52). The request waits all the same.
        try { services.push?.reconnectAsked() }
        catch (error) { process.emitWarning(`The hyper orchestrator cannot send the reconnect notification: ${error?.code}`) }
      }
      return { token, mark: next, minutes: right.minutes, confirm: right.request.confirm, expiresAt: iso(right.request.expiresAt) }
    },

    async answer(id, approve) {
      if (typeof approve !== 'boolean') throw refuse(400, 'Approve or refuse the request.')
      const waiting = () => {
        expire()
        if (request?.id === id) return { asked: request }
        const right = [...rights.values()].find(right => right.request?.id === id)
        if (!right) throw refuse(404, 'The request is no longer waiting.')
        return { asked: right.request, right }
      }
      const { asked, right } = waiting()
      if (approve) {
        const registered = asked.projects === 'all' || right ? (await services.projects.list()).map(project => project.id) : null
        // A reconnection keeps the projects of the ended session that are still registered (HYPER-52).
        const allowed = right ? right.projects.filter(project => registered.includes(project)) : registered ?? asked.projects
        // The request can end, or be answered on another device, while the projects are read.
        if (waiting().asked !== asked) throw refuse(404, 'The request is no longer waiting.')
        const now = clock()
        const { tokenDigest, device, lobby, minutes } = asked
        const projects = right ? allowed : asked.projects
        const markDigest = right ? right.markDigest : asked.markDigest
        sessions.set(id, { id, tokenDigest, markDigest, device, projects, allowed: new Set(allowed), lobby, minutes, startedAt: now, usedAt: now })
      }
      // An answered reconnect request ends the right: approved it became a session, refused the device starts with a code.
      if (right) rights.delete(right.id)
      else request = null
      changed()
    },

    // What the external page may know about its own token.
    // `reconnect`: whether the page offers Reconnect. It never says why not.
    state(token, mark) {
      expire()
      const { waiting, session } = byToken(token)
      const found = waiting ?? session
      if (!found) return { state: 'none', reconnect: Boolean(rightOf(mark)) }
      const { device, minutes, projects, lobby } = found
      const shown = { device, minutes, scope: copyScope(projects), lobby, reconnect: false }
      return waiting ? { state: 'waiting', confirm: waiting.confirm, ...shown } : { state: 'active', ...shown }
    },

    // Whether a mark still belongs to a waiting request, a session or a right. Another one is cleared from the device.
    marks(mark) {
      expire()
      if (typeof mark !== 'string' || !mark) return false
      const hash = digest(mark)
      return [request, ...sessions.values(), ...rights.values()].some(entry => entry?.markDigest && timingSafeEqual(entry.markDigest, hash))
    },

    // Never extends the session: only `touch` does.
    authenticate(token) {
      expire()
      const { session } = byToken(token)
      return session ? { id: session.id, projects: new Set(session.allowed), lobby: session.lobby, minutes: session.minutes } : null
    },

    // The owner acted in the session.
    touch(id) {
      expire()
      const session = sessions.get(id)
      if (!session) return
      session.usedAt = clock()
      schedule()
    },

    // Ends what the token opens or waits for, and the right of the device to reconnect.
    logout(token, mark) {
      expire()
      const { waiting, right, session } = byToken(token)
      const own = new Set([right, rightOf(mark)].filter(Boolean))
      if (waiting && !right) request = null
      for (const { id } of own) rights.delete(id)
      if (session) drop([session])
      if (waiting || session || own.size) changed()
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

    // A trusted device removes a device from those that may reconnect.
    removeRight(id) {
      expire()
      const right = rights.get(id)
      if (!right) throw refuse(404, 'The device can no longer reconnect.')
      forget([right])
    },

    removeRights() {
      expire()
      forget([...rights.values()])
    },

    onEnd(fn) { listeners.add(fn) },

    // For trusted devices. The code's digits are shown once, by `issue`.
    view() {
      expire()
      const asked = ({ id, confirm, device, projects, lobby, minutes, expiresAt }, kind) => (
        { kind, id, confirm, device, projects: copyScope(projects), lobby, minutes, expiresAt: iso(expiresAt) }
      )
      return {
        host: host(),
        code: code && { expiresAt: iso(code.expiresAt), projects: copyScope(code.projects), lobby: code.lobby, minutes: code.minutes },
        request: request && asked(request, 'code'),
        reconnects: [...rights.values()].filter(right => right.request).map(right => asked(right.request, 'reconnect')),
        rights: [...rights.values()].map(right => {
          const { id, device, projects, lobby, minutes } = right
          return { id, device, projects: copyScope(projects), lobby, minutes, until: iso(untilOf(right)) }
        }),
        sessions: [...sessions.values()].map(session => {
          const { id, device, projects, lobby, minutes, startedAt } = session
          return { id, device, projects: copyScope(projects), lobby, minutes, startedAt: iso(startedAt) }
        }),
      }
    },

    dispose() {
      clearTimeout(timer)
      // A stop ends every session and leaves no right behind (HYPER-52).
      sessions.clear()
      rights.clear()
    },
  }
}

// For paired devices: the control server's pairing check applies to every /api/ route.
export function routes(context, service) {
  const {
    external, issueExternalCode, cancelExternalCode, answerExternal, endExternalSession, endExternalSessions, removeExternalRight, removeExternalRights,
  } = CONTRACT.routes
  return [
    { ...external, handler: () => service.view() },
    { ...issueExternalCode, handler: ({ body }) => service.issue({ projects: body?.projects, lobby: body?.lobby, minutes: body?.minutes }) },
    { ...cancelExternalCode, handler: () => service.cancel() },
    { ...answerExternal, handler: ({ params, body }) => service.answer(params.id, body?.approve) },
    { ...endExternalSession, handler: ({ params }) => service.end(params.id) },
    { ...endExternalSessions, handler: () => service.endAll() },
    { ...removeExternalRight, handler: ({ params }) => service.removeRight(params.id) },
    { ...removeExternalRights, handler: () => service.removeRights() },
  ]
}

const cookie = (value, more = '', name = EXTERNAL_COOKIE) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict${more}`
// The session cookie lives for the session's idle time and is set again at each report of the owner's action (ARCH-22),
// so a closed browser keeps it. The server's record decides, never this lifetime.
const sessionCookie = (token, minutes) => cookie(token, `; Max-Age=${minutes * 60}`)
const CLEARED = cookie('', '; Max-Age=0')
// The reconnect mark (ARCH-22). It is set again at each report of the owner's action, so it outlasts the longest idle
// time and the reconnect period after it. The server's record decides, never this lifetime.
const MARK_SECONDS = Math.ceil((Math.max(...EXTERNAL.lengths) * 60_000 + EXTERNAL.reconnectMs + EXTERNAL.approvalMs) / 1000)
const markCookie = value => cookie(value, `; Max-Age=${MARK_SECONDS}`, EXTERNAL_MARK_COOKIE)
const MARK_CLEARED = cookie('', '; Max-Age=0', EXTERNAL_MARK_COOKIE)
const externalToken = headers => cookieValues(headers.cookie, EXTERNAL_COOKIE)[0]
const externalMark = headers => cookieValues(headers.cookie, EXTERNAL_MARK_COOKIE)[0]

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
  const { session, enter, reconnect, logout, touch } = CONTRACT.externalRoutes
  // A mark that opens nothing any more is cleared, like such a session cookie.
  const deadMark = headers => externalMark(headers) !== undefined && !service.marks(externalMark(headers))
  // Names for the page: an id says nothing to the owner.
  const named = async scope => scope === 'all' ? 'all'
    : (await services.projects.list()).filter(({ id }) => scope.includes(id)).map(({ id, name }) => ({ id, name }))
  return [
    { ...session, handler: async (request, { headers, setHeader }) => {
      const token = externalToken(headers)
      const { scope, ...found } = service.state(token, externalMark(headers))
      const cleared = [...(token !== undefined && found.state === 'none' ? [CLEARED] : []), ...(deadMark(headers) ? [MARK_CLEARED] : [])]
      if (cleared.length) setHeader('set-cookie', cleared)
      return { plane: 'external', ...found, ...(scope && { projects: await named(scope) }), language: await readUiLanguage(), protocol,
        // Before a session the page is told nothing else of the server (HYPER-31).
        ...(found.state === 'active' && await clientBuild()) }
    } },
    { ...enter, handler: ({ body }, { headers, setHeader }) => {
      const { token, mark, minutes, ...shown } = service.enter(body?.code, headers)
      setHeader('set-cookie', [sessionCookie(token, minutes), markCookie(mark)])
      return shown
    } },
    // Needs no session: the mark alone is asked (ARCH-22).
    { ...reconnect, handler: (request, { headers, setHeader }) => {
      if (deadMark(headers)) setHeader('set-cookie', MARK_CLEARED)
      const { token, mark, minutes, ...shown } = service.reconnect(externalMark(headers))
      setHeader('set-cookie', [sessionCookie(token, minutes), markCookie(mark)])
      return shown
    } },
    // Also ends a request that still waits for the owner.
    { ...logout, handler: (request, own) => {
      const token = externalToken(own.headers), mark = externalMark(own.headers)
      const { state, reconnect } = service.state(token, mark)
      if (state === 'none' && !reconnect) requireSession(service, own)
      service.logout(token, mark)
      own.setHeader('set-cookie', [CLEARED, MARK_CLEARED])
    } },
    { ...touch, handler: (request, own) => {
      const { id, minutes } = requireSession(service, own)
      service.touch(id)
      const mark = externalMark(own.headers)
      own.setHeader('set-cookie', [sessionCookie(externalToken(own.headers), minutes), ...(service.marks(mark) ? [markCookie(mark)] : [])])
    } },
  ]
}
