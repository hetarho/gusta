// The control plane: the web client, the event stream and every service's routes, for paired devices only.
// Every request passes `answer`, which checks the host, the origin and the caller before any handler runs.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import nodeFs from 'node:fs'
import http from 'node:http'
import { isIP } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { IMAGE_LIMIT } from './editor-chat.mjs'
import { ENV, readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { CLIENT_DIST, clientBuild, CONTRACT, INSTANCE_ENV, loadModule, LOCAL_TOKEN_HEADER, PROJECT_TOKEN_HEADER, serverFile, SERVICES, webStateDir } from './web-contract.mjs'
import { createDevOwner, DEV_ROUTES, DEV_SERVICES, devLiveRoutes, devRefusal, forwardDevRead, PROTOCOL, validateHostPorts } from './host-dev.mjs'
import { createJournal } from './web-journal.mjs'
import { createExternalListener } from './publish-external-listener.mjs'
import { serveHttps } from './host-network.mjs'
import { isHiddenNotice, withoutReport } from './web-notices.mjs'
import * as pairingModule from './web-pairing.mjs'
import { previewHosts } from './publish-preview-server.mjs'
import { renewRuntime } from './host-users.mjs'
import { processAlive } from './loop-control.mjs'
import { effectiveSettings, globalSettingsFile, readGlobalSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

export const SERVER = {
  heartbeatMs: 15_000,
  stallMs: 60_000, // a stream that takes no data for this long is cut; the client resumes from its last id
  maxBodyBytes: Math.ceil(IMAGE_LIMIT.bytes / 3) * 4 + 64 * 1024, // one base64 image and the frame around it
}

// `frames`: the sources a page of the plane may frame. No page of any plane is framed itself.
export const securityHeaders = (frames = []) => ({
  'content-security-policy': `default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src ${frames.join(' ') || "'none'"}; frame-ancestors 'none'`,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
})

/**
 * The sources the control plane's pages may frame (WEB-53): every label of the preview channel and nothing else.
 * `base` is the connected preview base, `-` for none: then the preview listener's hosts on the private network.
 */
export function frameSources(settings, base = settings['publish-preview-base'] ?? '-') {
  if (base !== '-') return [`https://*.${base.toLowerCase()}`]
  const hosts = previewHosts({ ...settings, 'web-hostnames': settings['web-hostnames'] ?? '-', 'publish-preview-base': '-' })
  return hosts.map(host => `http://*.${host}:${settings['publish-preview-port']}`)
}
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webp': 'image/webp',
}
const NOT_BUILT = 'The web client is not built. Run npm run build:web in the GUSTA package, then reload.\n'
// The only /api/ routes a device may call before it is paired.
const OPEN = new Set([CONTRACT.routes.session, CONTRACT.routes.pair].map(({ method, path }) => `${method} ${path}`))

export const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const digest = value => createHash('sha256').update(value).digest()
export const under = (pathname, folder) => pathname === folder || pathname.startsWith(`${folder}/`)
const ASSETS = new Set(Object.values(CONTRACT.assets))

// One spelling per host, as in a URL: lower case, IPv6 shortened and in brackets.
export const canonicalHost = host => new URL(`http://${isIP(host) === 6 ? `[${host.split('%')[0]}]` : host}`).hostname
const isAllInterfaces = address => ['0.0.0.0', '[::]', '[::ffff:0:0]'].includes(canonicalHost(address))

export function requestHost(header = '') {
  if (!/^(?:\[[\da-f:.]+\]|[a-z\d.-]+)(?::\d{1,5})?$/i.test(header)) return null
  try { return new URL(`http://${header}`).hostname } catch { return null }
}

// The scheme is the browser's: HTTPS may end in front of this server. `Origin: null` is no URL.
function sameOrigin(origin, host) {
  try {
    const { protocol, host: from } = new URL(origin)
    return ['http:', 'https:'].includes(protocol) && new URL(`${protocol}//${host}`).host === from
  } catch { return false }
}

async function resolveBind(bind, lookup, t) {
  const address = isIP(bind) ? bind : (await lookup(bind)).address
  if (isAllInterfaces(address)) {
    throw new SkillPackageError(t(
      `web-bind ${bind} means every network interface (${address}). Set one address: gusta config set --global web-bind <address>`,
      `web-bind ${bind}은(는) 모든 네트워크 인터페이스(${address})를 뜻합니다. 주소 하나를 정하세요: gusta config set --global web-bind <주소>`,
    ))
  }
  return address
}

// A `raw` route stands in for a client file: GET on one of CONTRACT.assets, open before pairing.
// Its handler returns {type, body}, which is sent as it is.
function addRoutes(table, list, own = false) {
  for (const { method, path: pattern, local = false, project = false, raw = false, stream = false, handler } of list) {
    const family = raw ? 'the client assets' : local ? '/local/' : project ? '/project/' : '/api/'
    const inside = raw ? method === 'GET' && !local && !project && ASSETS.has(pattern) : pattern.startsWith(family)
    if (!inside) throw new Error(`Route ${pattern} is outside ${family}`)
    if (table.some(route => route.method === method && route.pattern === pattern)) throw new Error(`Route ${method} ${pattern} is defined twice`)
    table.push({ method, pattern, handler, own, raw, stream, segments: pattern.split('/') })
  }
}

// The path parameters when the route matches, else null.
function matchRoute({ segments }, pathname) {
  const parts = pathname.split('/')
  if (parts.length !== segments.length) return null
  const params = {}
  for (const [index, segment] of segments.entries()) {
    if (!segment.startsWith(':')) {
      if (segment !== parts[index]) return null
      continue
    }
    if (!parts[index]) return null
    try { params[segment.slice(1)] = decodeURIComponent(parts[index]) } catch { throw refuse(400, 'The path is not valid.') }
  }
  return params
}

export async function readBody(req, limit = SERVER.maxBodyBytes) {
  const tooLarge = () => refuse(413, 'The request is too large.')
  if (Number(req.headers['content-length']) > limit) throw tooLarge()
  const chunks = []
  let size = 0
  // Leaving this loop early would destroy the socket before the refusal is sent.
  await new Promise((resolve, reject) => {
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        req.pause()
        reject(tooLarge())
      } else chunks.push(chunk)
    }).on('end', resolve).on('error', reject)
  })
  if (!size) return undefined
  if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw refuse(415, 'Send JSON.')
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw refuse(400, 'The body is not valid JSON.') }
}

const requestTimers = { set: setTimeout, clear: clearTimeout }

// A listener-wide requestTimeout cannot distinguish JSON from a streaming upload. The control listener
// gives ordinary requests the same body deadline and retains Node's header deadline.
function bodyDeadline(req, res, ms, timers) {
  if (!ms || req.complete) return () => {}
  const timer = timers.set(() => {
    clear()
    if (req.complete || req.socket.destroyed) return
    if (res.headersSent || res.destroyed) req.socket.destroy()
    else send(res, 408, undefined, { connection: 'close' })
  }, ms)
  timer.unref?.()
  const clear = () => {
    timers.clear(timer)
    req.off('end', clear).off('close', clear)
    req.socket.off('close', clear)
  }
  req.once('end', clear).once('close', clear)
  req.socket.once('close', clear)
  return clear
}

export function send(res, status, body, headers = {}) {
  if (res.destroyed || res.headersSent) return
  res.writeHead(status, { 'cache-control': 'no-store', ...headers })
  res.end(body)
}
export const sendJSON = (res, status, value) => send(res, status, JSON.stringify(value), { 'content-type': TYPES['.json'] })

// Any path that names no file gets index.html, so the client can route it.
export async function sendStatic(res, pathname, dist, fs) {
  const read = async file => {
    try { return await fs.promises.readFile(file) } catch (error) {
      if (['ENOENT', 'EISDIR', 'ENOTDIR', 'ENAMETOOLONG'].includes(error.code)) return null
      throw error
    }
  }
  const index = path.join(dist, 'index.html')
  let file = index
  try {
    const named = path.join(dist, decodeURIComponent(pathname))
    if (named.startsWith(dist + path.sep) && !named.includes('\0')) file = named
  } catch { /* Not a file name. */ }
  let bytes = await read(file)
  if (!bytes && file !== index) bytes = await read(file = index)
  if (!bytes) return send(res, 503, NOT_BUILT, { 'content-type': 'text/plain; charset=utf-8' })
  // The names under assets/ (put by the build) and walls/ (the client's own) carry a hash of the content.
  const hashed = ['assets', 'walls'].some(folder => file.startsWith(path.join(dist, folder) + path.sep))
  // The first page names those files: a stored one would open an earlier client (WEB-47).
  const cache = hashed ? 'public, max-age=31536000, immutable' : file === index ? 'no-store' : 'no-cache'
  send(res, 200, bytes, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': cache })
}

// Returns the function that ends the stream. `filter` maps each event, replayed or live, to what is sent; null sends nothing.
// A notice that the notice list leaves out is not sent either, and one is sent as the list shows it.
export function startStream(req, res, query, { journal, clock }, { streams = query.get('streams')?.split(','), filter = event => event } = {}) {
  const from = req.headers['last-event-id'] || query.get('after') || '0'
  if (!/^\d{1,15}$/.test(from)) throw refuse(400, 'The event id is not valid.')
  // Nothing can append between these two calls, so no event is lost or sent twice.
  const show = event => isHiddenNotice(event) ? null : filter(withoutReport(event))
  const queue = journal.since(Number(from), streams).map(show).filter(Boolean)
  const unsubscribe = journal.subscribe(event => {
    if (streams && !streams.includes(event.stream)) return
    const shown = show(event)
    if (!shown) return
    queue.push(shown)
    flush()
  })
  let blockedAt = null
  function flush() {
    while (queue.length && blockedAt === null) {
      const event = queue.shift()
      if (!res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`)) blockedAt = clock()
    }
  }
  const heartbeat = setInterval(() => {
    if (blockedAt === null) res.write(':\n\n')
    else if (clock() - blockedAt >= SERVER.stallMs) res.destroy()
  }, SERVER.heartbeatMs)
  res.on('drain', () => { blockedAt = null; flush() })
  const stop = () => {
    clearInterval(heartbeat)
    unsubscribe()
    res.destroy()
  }
  res.on('close', stop)
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  res.flushHeaders()
  flush()
  return stop
}

// Runs a route's handler. Only a refusal it chose reaches the caller.
export async function runHandler(call, label, log) {
  try { return await call() } catch (error) {
    if (error?.statusCode === 507 || Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 499) throw error
    // The message can quote the request, so only the kind and the place are logged.
    const frames = String(error?.stack).split('\n').filter(line => /^\s+at /.test(line)).join('\n')
    log(`${label} failed: ${error?.name} ${error?.code ?? ''}\n${frames}\n`)
    throw refuse(500, 'The server could not finish the request.')
  }
}

// The request listener of a plane: the security headers, then `answer`, whose refusals become JSON.
// `frames` is asked for each response: the sources its pages may frame, none unless the plane names them.
export const requestListener = (answer, log, frames = () => []) => (req, res) => {
  for (const [name, value] of Object.entries(securityHeaders(frames()))) res.setHeader(name, value)
  // A client that leaves is not an error of the server.
  res.on('error', () => {})
  answer(req, res).catch(error => {
    if (res.destroyed) return
    if (!error?.statusCode) log(`${req.method} request failed: ${error?.name} ${error?.code ?? ''}\n`)
    const status = error?.statusCode ?? 500
    // The rest of a refused body is not read.
    if (status === 413 && !res.headersSent) res.setHeader('connection', 'close')
    sendJSON(res, status, { ...error?.data, error: error?.statusCode ? error.message : 'The server could not finish the request.' })
  })
}

// `portKey` is the setting that chose the port, for the refusal of one in use.
export async function listenOn(server, { host, port }, portKey, t) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host, port }, () => { server.off('error', reject); resolve() })
  }).catch(error => {
    if (error.code !== 'EADDRINUSE') throw error
    throw new SkillPackageError(t(
      `Port ${port} on ${host} is in use. Choose another: gusta config set --global ${portKey} <port>`,
      `${host}의 포트 ${port}을(를) 이미 쓰고 있습니다. 다른 포트를 정하세요: gusta config set --global ${portKey} <포트>`,
    ))
  })
}

export async function closeListener(server) {
  if (!server?.listening) return
  const closed = new Promise(resolve => server.close(resolve))
  server.closeAllConnections()
  await closed
}

// A process recorded before the last boot is gone, even when its pid is in use again.
function refuseSecondServer(file, { fs, clock, uptime, alive, t }) {
  let recorded
  try { recorded = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return
    if (!(error instanceof SyntaxError)) throw error
  }
  const booted = clock() - uptime() * 1000
  if (alive(recorded?.pid) && !(Date.parse(recorded.startedAt) < booted)) throw alreadyRunning(file, recorded.pid, t)
  fs.rmSync(file, { force: true })
}

const alreadyRunning = (file, pid, t) => new SkillPackageError(t(
  `The server is already running (pid ${pid}). Stop it first. If that process is something else, delete ${file}.`,
  `서버가 이미 실행 중입니다 (pid ${pid}). 먼저 중지하세요. 그 프로세스가 다른 프로그램이면 ${file} 파일을 지우세요.`,
))

// A link fails when the file exists, so of two servers that start together only one records itself.
function record(file, server, fs, t) {
  const draft = `${file}.${server.pid}.tmp`
  fs.rmSync(draft, { force: true })
  try {
    fs.writeFileSync(draft, JSON.stringify(server) + '\n', { flag: 'wx', mode: 0o600 })
    fs.linkSync(draft, file)
  } catch (error) {
    if (error.code === 'EEXIST') throw alreadyRunning(file, JSON.parse(fs.readFileSync(file, 'utf8')).pid, t)
    throw error
  } finally { fs.rmSync(draft, { force: true }) }
}

/**
 * Starts the control server and returns once it accepts requests and its server file is written.
 * `settings` maps each setting key to its value.
 * Of `deps` the server itself reads: fs, clock, randomBytes, lookup, createServer, loadModule, clientDist, uptime, alive, log,
 * renewRuntime, which prod awaits before it creates a service, dailyUsageRead, which starts the accounts' daily read,
 * keepStrengths, which starts the renewal and the sharing of the table of model strengths, and updateProjects, which lets
 * prod update the projects with an older GUSTA.
 */
export async function createWebServer({ env = process.env, root, settings, instance = readEnv(env, INSTANCE_ENV) ?? 'prod', deps = {} }) {
  const {
    fs = nodeFs, clock = Date.now, randomBytes: random = randomBytes, lookup = dnsLookup, createServer = http.createServer,
    loadModule: load = loadModule, clientDist = CLIENT_DIST, uptime = os.uptime, alive = processAlive,
    log = text => process.stderr.write(text),
  } = deps
  const t = translator(await readUiLanguage())
  if (!CONTRACT.instances.includes(instance)) throw new SkillPackageError(`Unknown server instance: ${instance}`)
  validateHostPorts(settings)
  const file = instance === 'dev' ? path.join(webStateDir(env), 'server-dev.json') : serverFile(env)
  const bind = await resolveBind(settings['web-bind'], lookup, t)
  refuseSecondServer(file, { fs, clock, uptime, alive, t })
  // Not earlier: a second server must not replace the copy that the running one uses.
  if (instance === 'prod') await deps.renewRuntime?.()

  const journal = instance === 'prod' ? createJournal({ dir: path.join(webStateDir(env), 'events'), clock, fs }) : undefined
  const context = { env, root, settings, journal, services: {}, clock, deps, instance, protocol: PROTOCOL,
    // Read when asked: the files are served from the disk too.
    clientBuild: async () => {
      const build = await clientBuild(path.resolve(clientDist), fs)
      return build ? { build } : {}
    } }
  const identity = random(32).toString('base64url')
  const localToken = instance === 'prod' ? identity : null
  const localDigest = localToken && digest(localToken)
  const names = settings['web-hostnames'] ?? '-'
  const hosts = new Set([bind, 'localhost', ...(names === '-' ? [] : names.split(',').map(name => name.trim()))].map(canonicalHost))
  const routes = []
  const streams = new Set() // {device, stop} of each open event stream
  const started = []
  let pairing
  let server
  let loopback
  let closing
  let controlBodyMs = 0
  let interval // The interval of Yammy as a timer, where the talk of its runs is served.

  async function answer(req, res) {
    const stopDeadline = bodyDeadline(req, res, controlBodyMs, deps.requestTimers ?? requestTimers)
    const { method, headers } = req
    const [pathname, search = ''] = req.url.split(/\?(.*)/s)
    if (!hosts.has(requestHost(headers.host))) throw refuse(403, 'This host name is not allowed. Add it to the web-hostnames setting.')
    const reads = method === 'GET' || method === 'HEAD'
    if (!reads && headers.origin !== undefined && !sameOrigin(headers.origin, headers.host)) throw refuse(403, 'Requests from another site are refused.')
    if (!pathname.startsWith('/')) throw refuse(400, 'The path is not valid.')

    const api = under(pathname, '/api')
    const channel = under(pathname, '/project')
    let devRoute
    if (instance === 'dev' && (api || channel || under(pathname, '/local'))) {
      devRoute = Object.entries(CONTRACT.routes).find(([name, route]) => DEV_ROUTES[name] && route.method === method && matchRoute({ segments: route.path.split('/') }, pathname))?.[0]
      if (!devRoute) throw devRefusal()
    }
    if (!api && !channel && !under(pathname, '/local')) {
      if (!reads) throw instance === 'dev' ? devRefusal() : refuse(405, 'Only GET is allowed here.')
      const asset = method === 'GET' && routes.find(route => route.raw && route.pattern === pathname)
      if (!asset) return sendStatic(res, pathname, path.resolve(clientDist), fs)
      const { type, body } = await asset.handler({ params: {}, query: new URLSearchParams(search), body: undefined })
      return send(res, 200, body, { 'content-type': type, 'cache-control': 'no-cache' })
    }

    let device = null
    let project
    if (!api) {
      // Something in front can connect from loopback for a remote caller, so the address proves nothing.
      if (Object.keys(headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'))) throw refuse(403, 'Local and project routes take no forwarded request.')
    }
    if (channel) {
      project = context.services.rooms?.projectOfToken?.(headers[PROJECT_TOKEN_HEADER] ?? '')
      if (!project) throw refuse(401, 'The project token is missing or wrong.')
    } else if (!api) {
      if (!timingSafeEqual(digest(headers[LOCAL_TOKEN_HEADER] ?? ''), localDigest)) throw refuse(401, 'The local token is missing or wrong.')
    } else if (!OPEN.has(`${method} ${pathname}`)) {
      device = pairing.authenticate(headers)
      if (!device) throw refuse(401, 'This device is not paired.')
    }

    const query = new URLSearchParams(search)
    const { events } = CONTRACT.routes
    if (instance === 'dev' && DEV_ROUTES[devRoute] === 'prod') {
      return (deps.forwardDevRead ?? forwardDevRead)(req, res, { env, request: deps.prodRequest, readFile: deps.readProdFile })
    }
    if (method === events.method && pathname === events.path) {
      const stream = { device, stop: startStream(req, res, query, context) }
      streams.add(stream)
      res.on('close', () => streams.delete(stream))
      return
    }
    const matches = routes.map(route => ({ route, params: matchRoute(route, pathname) })).filter(({ params }) => params)
    if (!matches.length) throw refuse(404, 'There is no such route.')
    const match = matches.find(({ route }) => route.method === method)
    if (!match) throw refuse(405, 'The route does not take this method.')
    const { route, params } = match
    if (route.stream) stopDeadline()
    const body = route.stream ? req : method === 'GET' ? undefined : await readBody(req)
    const request = { params, query, body, ...(channel && { project }), ...(device && { device }) }
    const own = { headers, setHeader: (name, value) => res.setHeader(name, value) }
    const result = await runHandler(() => route.own ? route.handler(request, own) : route.handler(request), `${method} ${route.pattern}`, log).catch(error => {
      if (route.stream && !req.complete && !res.destroyed) res.setHeader('connection', 'close')
      throw error
    })
    if (result === undefined) send(res, 204)
    // A picture: {type, body}.
    else if (result?.body instanceof Uint8Array) send(res, 200, result.body, { 'content-type': result.type })
    // The client frames an option only under these, so it shows no frame that the header refuses.
    else sendJSON(res, 200, route.pattern === CONTRACT.routes.roomExhibits.path ? { ...result, frames: frames() } : result)
  }

  // The previews service holds the connected base and follows a connection without a restart. It tells the base only
  // in a product's address, which is null without one.
  function previewBase() {
    const { previews } = context.services
    if (!previews?.productAddress) return settings['publish-preview-base'] ?? '-'
    return previews.productAddress('x')?.slice('https://x.'.length) ?? '-'
  }
  const frames = () => frameSources(settings, previewBase())
  // The external plane frames the public previews alone: a private-network address is not reached from outside.
  const publicFrames = () => previewBase() === '-' ? [] : frames()
  const handle = requestListener(answer, log, frames)

  async function shutdown() {
    for (const { stop } of streams) stop()
    await context.externalListener?.close()
    for (const listener of [loopback, server]) await closeListener(listener)
    for (const service of started.reverse()) {
      try { await service?.dispose?.() } catch (error) { log(`A service of the server did not stop cleanly: ${error?.name} ${error?.code ?? ''}\n`) }
    }
    try {
      // Another server's file stays.
      const recorded = JSON.parse(fs.readFileSync(file, 'utf8'))
      if ((instance === 'dev' ? recorded.serverId : recorded.localToken) === identity) fs.rmSync(file, { force: true })
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
  }
  const close = () => closing ??= shutdown()
  // The services read the whole log one after the other as they are created. The parsed events are let go once the last
  // one has, or once the start fails.
  const release = journal?.hold()

  try {
    pairing = await pairingModule.create(context)
    context.pairedDevices = () => pairing.list().map(({ id }) => id)
    pairing.onRevoke(id => { for (const { device, stop } of streams) if (device === id) stop() })
    const pairingRoutes = pairingModule.routes(context, pairing)
    addRoutes(routes, instance === 'dev' ? pairingRoutes.filter(route => route.path === CONTRACT.routes.session.path) : pairingRoutes, true)
    if (instance === 'dev') {
      for (const name of Object.keys(SERVICES)) if (!DEV_SERVICES[name]) throw new Error(`No dev service policy for ${name}`)
      const owner = await (deps.createDevOwner ?? createDevOwner)(context)
      context.services.owner = owner
      addRoutes(routes, [
        { method: 'GET', path: CONTRACT.assets.ownerTheme, raw: true, handler: async () => ({ type: 'text/css; charset=utf-8', body: await owner.theme() }) },
        { ...CONTRACT.routes.ownerScreens, handler: () => owner.screens() },
        { ...CONTRACT.routes.additions, handler: () => owner.additions() },
        ...devLiveRoutes,
      ])
      fs.mkdirSync(webStateDir(env), { recursive: true, mode: 0o700 })
    } else {
      for (const [name, specifier] of Object.entries(SERVICES)) {
        const module = await load(specifier)
        if (!module) continue
        const service = await module.create(context)
        started.push(service)
        // Before the next service listens: the end of a turn that the last stop cut is no news.
        await service?.cutShown
        context.services[name] = service
        addRoutes(routes, await module.routes?.(context, service) ?? [])
      }
      // After every service it uses, so that it ends before them: the talk of a Yammy run (ARCH-50).
      const yammy = context.services.projects && context.services.rooms && context.services.conversations && await load('./web-yammy.mjs')
      if (yammy) {
        started.push(context.services.yammy = await yammy.create(context))
        addRoutes(routes, yammy.routes(context, context.services.yammy))
        // After the talk, which makes its proposals, so that it ends before it (ARCH-59).
        const omakase = await load('./web-omakase.mjs')
        if (omakase) {
          started.push(context.services.omakase = await omakase.create(context))
          addRoutes(routes, omakase.routes(context, context.services.omakase))
          // Same preview proxy and request restrictions, without registering a trial as an exhibit.
          const { previews, omakase: host } = context.services
          if (previews?.route && host.trialRoute) {
            const route = previews.route.bind(previews)
            previews.route = label => route(label) ?? host.trialRoute(label)
          }
        }
        // After the talk, which starts its runs, so that it ends before it (ARCH-50).
        const timed = await load('./host-yammy.mjs')
        if (timed) started.push(interval = await timed.create({ ...context, log }))
      }
      // After every service: a pass sweeps the rooms' workspaces and tells the rooms (ARCH-33).
      const sweep = context.services.projects && context.services.rooms && await load('./host-sweep.mjs')
      if (sweep) started.push(await sweep.create({ ...context, log }))
      release()
    }
    server = createServer(handle)
    if (routes.some(route => route.stream)) {
      controlBodyMs = server.requestTimeout
      server.requestTimeout = 0
    }
    const portKey = instance === 'dev' ? 'host-dev-port' : 'web-port'
    const port = Number(settings[portKey])
    await listenOn(server, { host: bind, port }, portKey, t)
    const { address, port: bound } = server.address()
    // The private-network HTTPS helper targets IPv4 loopback even if web-bind is another address.
    if (instance === 'dev' && address !== '127.0.0.1') {
      loopback = createServer(handle)
      await new Promise((resolve, reject) => {
        loopback.once('error', reject)
        loopback.listen({ host: '127.0.0.1', port: bound }, () => { loopback.off('error', reject); resolve() })
      })
    }
    const control = { host: address, port: bound }
    context.controlUrl = `http://${canonicalHost(address)}:${bound}`
    if (instance === 'dev') await deps.beforeDevRecord?.(control)
    else if (context.services.external) {
      // On the context, so a service can open and close it while the server runs.
      context.externalListener = createExternalListener(context, { external: context.services.external, routes, clientDist, createServer, fs, log, t, frames: publicFrames })
      await context.externalListener.listen()
    }
    record(file, {
      pid: process.pid, root, control, protocol: PROTOCOL, ...(instance === 'prod' ? { preview: { port: Number(settings['publish-preview-port']) }, localToken } : { instance, serverId: identity }),
      startedAt: new Date(clock()).toISOString(),
    }, fs, t)
    const { rooms, lobby, owner, accounts, kit, yammy } = context.services
    const told = what => error => log(`${what}: ${error?.name} ${error?.code ?? ''}\n`)
    rooms?.resume?.().catch(told('The rooms with a working run did not open'))
    // A Yammy run that the last stop interrupted goes on. It waits for the start check of a move by itself.
    const resumed = yammy?.resume().catch(told('The Yammy runs of the projects do not go on'))
    // The server starts the daily read of every account's usage (ARCH-16) and never waits for it. `gusta vps serve`
    // asks for it: a server that a test creates asks no tool of the machine.
    if (deps.dailyUsageRead) Promise.resolve().then(() => accounts?.readDaily?.()).catch(told('The daily usage read did not start'))
    // Beside it, whatever the day: the projects' records get the figures the server already holds.
    if (deps.dailyUsageRead) Promise.resolve().then(() => accounts?.shareHeld?.()).catch(told('The usage figures did not reach the projects'))
    // The table of model strengths (ARCH-45): a due renewal starts and the project user gets the table.
    if (deps.keepStrengths) Promise.resolve().then(() => accounts?.keepStrengths?.()).catch(told('The model strengths are not kept up to date'))
    // The projects with an older GUSTA are updated first (WEB-46). `gusta vps serve` asks for it, and dev has no part in it.
    const updating = async () => {
      if (instance !== 'prod' || !deps.updateProjects) return undefined
      try { return await kit?.updateOlder?.() } catch (error) { told('The GUSTA of the projects is not updated')(error) }
    }
    // Both start work that a move that still can go back would cut (WEB-20).
    Promise.resolve(owner?.moveOver?.()).then(() => closing || Promise.all([
      updating().then(tries => {
        if (closing) return undefined
        // A run that is due starts once the runs of before go on, or one would be followed twice. It is not waited for here.
        Promise.resolve(resumed).then(() => interval?.begin(tries)).catch(told('The interval of Yammy did not start'))
        return rooms?.deliverKept?.(tries)
      }),
      lobby?.deliverKept?.(),
    ])).catch(told('What waited over the restart is not delivered yet'))
    return { context, control, close }
  } catch (error) {
    release?.()
    await close()
    throw error
  }
}

export async function serveCLI(command, args, deps = {}) {
  if (args.length && (args.length !== 2 || args[0] !== '--instance' || !CONTRACT.instances.includes(args[1]))) throw new SkillPackageError('gusta vps serve [--instance prod|dev]')
  const t = translator(await readUiLanguage())
  // The server belongs to the machine, so a project's settings do not count.
  const { settings, errors } = effectiveSettings(null, null, await (deps.readGlobalSettings ?? readGlobalSettings)())
  if (errors.length) throw new SkillPackageError(t(`${globalSettingsFile()} has invalid values.`, `${globalSettingsFile()} 값이 잘못됐습니다.`), errors)
  const env = deps.env ?? process.env
  // A declared development run, such as one that a test starts, renews no table and asks no ranking. It has no second user.
  const serverDeps = { dailyUsageRead: true, updateProjects: true, keepStrengths: readEnv(env, ENV.dev) !== '1', ...deps, renewRuntime: deps.renewRuntime ?? (() => renewRuntime({ env })), beforeDevRecord: async ({ port }) => {
    const result = await (deps.serveHttps ?? serveHttps)({ port, httpsPort: port })
    if (result.state !== 'serving') throw new SkillPackageError(`Private HTTPS could not start: ${result.message ?? result.state}`)
  } }
  const server = await createWebServer({
    env, instance: args[1] ?? readEnv(env, INSTANCE_ENV) ?? 'prod',
    root: nodeFs.realpathSync(process.cwd()), settings: Object.fromEntries(settings.map(({ key, value }) => [key, value])), deps: serverDeps,
  })
  const stopped = deps.waitForStop ? deps.waitForStop() : new Promise(resolve => { for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, resolve) })
  const address = server.context.controlUrl
  const write = deps.write ?? (text => process.stdout.write(text))
  write(server.context.instance === 'dev' ? `The dev control plane is running at ${address} (view-only).\n` : t(
    `The server is running at ${address}\nPair a device: run gusta vps pair in another terminal.\n`,
    `서버 실행 중: ${address}\n기기 연결: 다른 터미널에서 gusta vps pair를 실행하세요.\n`,
  ))
  await stopped
  await server.close()
  // Project work that keeps running may hold this process open.
  if (deps.exit) deps.exit(0)
  else process.exit(0)
}
