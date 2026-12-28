// The preview plane: a public reverse proxy that picks a registered preview, or the hosted product of a project
// (ARCH-32), by host name.
// It must never import the control server. Whatever it does not recognise is a 404.
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import { BlockList, connect as dial, isIP } from 'node:net'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { SkillPackageError } from './errors.mjs'

const LOOPBACK = '127.0.0.1'
const NO_PREVIEW = 'There is no preview at this address.\n'
const NO_ANSWER = 'The preview does not answer.\n'
const PRODUCT_STOPPED = 'This product is stopped.\n'
const PRODUCT_UNPUBLISHED = 'Nothing is published at this address yet.\n'
const PRODUCT_NO_ANSWER = 'The product does not answer.\n'
// What the label of a hosted product starts with under the public base. No preview gets such a label.
export const PRODUCT_LABEL = 'live--'
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']
// Every name the control plane may give its device cookie starts with `gusta`.
const DEVICE_COOKIE = /^\s*(?:__host-|__secure-)?gusta/i

const isIn = (list, address) => Boolean(isIP(address)) && list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
const allInterfaces = new BlockList()
allInterfaces.addAddress('0.0.0.0')
allInterfaces.addAddress('::', 'ipv6')
const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8)
loopback.addAddress('::1', 'ipv6')

const publicBase = settings => settings['publish-preview-base'] === '-' ? null : settings['publish-preview-base'].toLowerCase()

// The hosts a preview label is served under. New addresses use the first. Empty = no host name is set.
export function previewHosts(settings) {
  const base = publicBase(settings)
  if (base) return [base]
  const bind = settings['web-bind']
  const extra = settings['web-hostnames'] === '-' ? [] : settings['web-hostnames'].split(',')
  const names = [...extra, bind].map(host => host.trim().toLowerCase()).filter(host => !isIP(host))
  // Browsers resolve every name under localhost to this machine.
  return isIn(loopback, bind) ? [...names, 'localhost'] : names
}

// null when no host name can carry the label. `port` is the one the listener got.
export function previewAddress(settings, label, port) {
  const [host] = previewHosts(settings)
  if (!host) return null
  return publicBase(settings) ? `https://${label}.${host}` : `http://${label}.${host}:${port}`
}

// null without a public base: a product has no address then (HYPER-48).
export const productAddress = (settings, label) => publicBase(settings) ? previewAddress(settings, label) : null

const hostOf = req => (req.headers.host ?? '').toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '')

// `/api/` and `/local/` belong to the control plane, in any spelling. An unreadable path counts as one of them.
function reserved(url) {
  try {
    const decoded = decodeURIComponent(url.split(/[?#]/)[0]).replaceAll('\\', '/')
    return /^\/(?:api|local)\//i.test(path.posix.normalize(decoded))
  } catch { return true }
}

function endToEnd(headers) {
  const kept = { ...headers }
  const named = (headers.connection ?? '').split(',').map(name => name.trim().toLowerCase())
  // Dropping content-length would let a body pass as a second request.
  for (const name of [...HOP_BY_HOP, ...named]) if (name !== 'content-length') delete kept[name]
  return kept
}

// What a visitor's request keeps on its way to a preview or a product: no word of its own about where it came from,
// and no device cookie.
function visitorHeaders(req) {
  const headers = endToEnd(req.headers)
  for (const name of Object.keys(headers)) if (name === 'forwarded' || name.startsWith('x-forwarded-')) delete headers[name]
  delete headers.expect // The listener has already answered it.
  const cookies = (headers.cookie ?? '').split(';').filter(cookie => cookie.trim() && !DEVICE_COOKIE.test(cookie))
  delete headers.cookie
  if (cookies.length) headers.cookie = cookies.map(cookie => cookie.trim()).join('; ')
  if (req.headers['transfer-encoding']) headers['transfer-encoding'] = 'chunked'
  return headers
}

function requestHeaders(req, port, proto) {
  const headers = visitorHeaders(req)
  if (headers.origin) headers.origin = `http://localhost:${port}`
  return {
    ...headers,
    host: `localhost:${port}`,
    'x-forwarded-for': req.socket.remoteAddress ?? '',
    'x-forwarded-host': req.headers.host,
    'x-forwarded-proto': proto,
  }
}

// A product sees the host, the origin and the address of its visitor. They are read from the request as it came: a
// `Connection` header that names one of them must not take it away. The proxy in front replaces x-forwarded-for,
// so its value is the proxy's word. Another header that states an address would be the visitor's own.
function productHeaders(req) {
  const headers = visitorHeaders(req)
  delete headers['x-real-ip']
  if (req.headers.origin !== undefined) headers.origin = req.headers.origin
  return {
    ...headers,
    host: req.headers.host,
    'x-forwarded-for': req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '',
    'x-forwarded-host': req.headers.host,
    'x-forwarded-proto': 'https',
  }
}

function responseHeaders(answer, { port, ownHost }) {
  const headers = endToEnd(answer.headers)
  // A Domain attribute could reach the control plane's host, another preview or a product. A host name of the owner's
  // is not under the public base, and its cookies are the product's own business.
  if (headers['set-cookie'] && !ownHost) headers['set-cookie'] = headers['set-cookie'].map(cookie => cookie.replace(/;\s*domain\s*=[^;]*/gi, ''))
  // The upstream sees `Host: localhost:<port>`, which means nothing on the visitor's device. All leading
  // slashes go: `//name` would name another host.
  if (headers.location) headers.location = headers.location.replace(new RegExp(`^http://(?:localhost|127\\.0\\.0\\.1):${port}(?=[/?#]|$)[/\\\\\\s]*`, 'i'), '/')
  return headers
}

function rawHead(status, message, headers) {
  const lines = Object.entries(headers).flatMap(([name, value]) => [value].flat().map(one => `${name}: ${one}`))
  return Buffer.from([`HTTP/1.1 ${status} ${message}`, ...lines, '', ''].join('\r\n'), 'latin1')
}

function refuse(res, status, text) {
  if (res.headersSent || res.destroyed) return
  // The reason is explicit: a failed writeHead leaves its own behind.
  res.writeHead(status, http.STATUS_CODES[status], { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

// An upgraded socket has no server timeout and stays half-open after `end`, so a client that sends no FIN
// would hold it for good. Every way out of an upgrade destroys the socket once its bytes are out.
function refuseSocket(socket, status, text) {
  if (socket.destroyed) return
  socket.end(Buffer.concat([rawHead(status, http.STATUS_CODES[status], { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text), connection: 'close' }), Buffer.from(text)]), () => socket.destroy())
}

/**
 * @param {object} options
 * @param {object} options.settings its `publish-preview-base` may be a getter; `rebind` follows a change
 * @param {{route: (label: string) => {id: string, port: number} | undefined, touch: (id: string) => void}} options.previews
 * @param {(asked: {label: string} | {host: string}) => Promise<{project: string, port?: number, stopped?: boolean, holds?: (from: number) => Promise<boolean>} | undefined>} [options.product]
 *   the product with that label under the public base, or with that host name of the owner's. Without a port nothing
 *   is published or the owner stopped it (`stopped`). `holds` tells whether the connection to the port that has this
 *   local port is the product's own.
 */
export function createPreviewServer({ previews, product, settings, deps = {} }) {
  // `settings` is read at each use: the public base can change while the listener runs.
  const proto = () => publicBase(settings) ? 'https' : 'http'
  const live = new Map() // preview id -> open responses and tunnels

  function track(id, stream) {
    if (!live.has(id)) live.set(id, new Set())
    const streams = live.get(id).add(stream)
    stream.once('close', () => {
      streams.delete(stream)
      if (!streams.size && live.get(id) === streams) live.delete(id)
    })
  }

  function findPreview(req) {
    if (!req.url.startsWith('/') || reserved(req.url)) return undefined
    const host = hostOf(req)
    const dot = host.indexOf('.')
    const preview = dot > 0 && previewHosts(settings).includes(host.slice(dot + 1)) ? previews.route(host.slice(0, dot)) : undefined
    return preview && { ...preview, headers: requestHeaders(req, preview.port, proto()), noAnswer: NO_ANSWER, touch: () => previews.touch(preview.id) }
  }

  // Every path of a product is its own, `/api/` and `/local/` included.
  async function findProduct(req) {
    const base = publicBase(settings)
    if (!product || !base || !req.url.startsWith('/')) return undefined
    const host = hostOf(req)
    const label = host.endsWith(`.${base}`) ? host.slice(0, -base.length - 1) : null
    if (label !== null && !label.startsWith(PRODUCT_LABEL)) return undefined
    const found = await product(label === null ? { host } : { label })
    if (!found) return undefined
    if (found.stopped) return { refusal: [503, PRODUCT_STOPPED] }
    if (!found.port) return { refusal: [404, PRODUCT_UNPUBLISHED] }
    return { id: `product:${found.project}`, port: found.port, holds: async from => found.holds(from), ownHost: label === null, headers: productHeaders(req), noAnswer: PRODUCT_NO_ANSWER, touch() {} }
  }

  // Where a request goes: {id, port, headers, …}, or {refusal: [status, text]}. A product comes first.
  const find = async req => await findProduct(req).catch(() => undefined) ?? findPreview(req) ?? { refusal: [404, NO_PREVIEW] }

  // An open connection to a product that is the product's own, or null. Checked on the connection itself and before a
  // byte is sent: another program can take the port at any time, but not this connection.
  async function dialProduct({ port, holds }) {
    const socket = dial({ host: LOOPBACK, port })
    const connected = await new Promise(resolve => socket.on('connect', () => resolve(true)).on('error', () => resolve(false)))
    const held = connected && await holds(socket.localPort).catch(() => false)
    if (held && !socket.destroyed) return socket
    socket.destroy()
    return null
  }

  // The request to a preview or a product that is not sent yet, or null when a product does not answer or the visitor
  // left. One connection per request, so nothing a visitor sends can reach the next visitor's request.
  async function connect(req, visitor, target, headers) {
    const options = { host: LOOPBACK, port: target.port, method: req.method, path: req.url, headers }
    if (!target.holds) return http.request({ ...options, agent: false })
    const socket = await dialProduct(target)
    if (socket && !visitor.destroyed) return http.request({ ...options, createConnection: () => socket })
    socket?.destroy()
    return null
  }

  async function onRequest(req, res) {
    const target = await find(req)
    if (target.refusal) return refuse(res, ...target.refusal)
    // The visitor left meanwhile.
    if (res.destroyed) return
    target.touch()
    track(target.id, res)
    const upstream = await connect(req, res, target, target.headers)
    if (!upstream) return refuse(res, 502, target.noAnswer)
    upstream.on('response', answer => {
      // A status such as 099 parses but cannot be sent on. Nor can every reason phrase, so it stays behind.
      try { res.writeHead(answer.statusCode, responseHeaders(answer, target)) }
      catch { return upstream.destroy() }
      pipeline(answer, res, () => {})
    })
    upstream.on('error', () => {})
    upstream.on('close', () => refuse(res, 502, target.noAnswer))
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }

  async function onUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    const isWebSocket = req.method === 'GET' && req.headers.upgrade?.toLowerCase() === 'websocket'
    const target = isWebSocket ? await find(req) : { refusal: [404, NO_PREVIEW] }
    if (target.refusal) return refuseSocket(socket, ...target.refusal)
    if (socket.destroyed) return
    target.touch()
    track(target.id, socket)
    const headers = { ...target.headers, connection: 'Upgrade', upgrade: 'websocket' }
    delete headers['content-length']
    delete headers['transfer-encoding']
    const upstream = await connect(req, socket, target, headers)
    if (!upstream) return refuseSocket(socket, 502, target.noAnswer)
    let answered = false
    // The bytes are joined only after a 101. Before that they could carry requests past `find`.
    upstream.on('upgrade', (answer, peer, first) => {
      answered = true
      socket.setKeepAlive(true, 60_000)
      socket.write(rawHead(101, 'Switching Protocols', { ...responseHeaders(answer, target), connection: 'Upgrade', upgrade: 'websocket' }))
      if (first.length) socket.write(first)
      if (head.length) peer.write(head)
      pipeline(socket, peer, () => {})
      pipeline(peer, socket, () => socket.destroy())
      socket.on('data', () => target.touch())
    })
    upstream.on('response', answer => {
      answered = true
      socket.write(rawHead(answer.statusCode, http.STATUS_CODES[answer.statusCode] ?? '', { ...responseHeaders(answer, target), connection: 'close' }))
      pipeline(answer, socket, () => socket.destroy())
    })
    upstream.on('error', () => {})
    upstream.on('close', () => { if (!answered) refuseSocket(socket, 502, target.noAnswer) })
    socket.on('close', () => upstream.destroy())
    upstream.end()
  }

  let current // {server, host} that accepts visitors

  // With a public base the owner's channel forwards to loopback.
  async function bindHost() {
    const host = publicBase(settings) ? LOOPBACK : (await (deps.lookup ?? lookup)(settings['web-bind'])).address
    if (isIn(allInterfaces, host)) throw new SkillPackageError(`web-bind resolves to ${host}, which is every interface. Set one address: gusta config --global`)
    return host
  }

  async function start(host, port) {
    const server = http.createServer(onRequest).on('upgrade', onUpgrade)
    // Past the default count Node drops headers silently. The size limit still bounds a request.
    server.maxHeadersCount = 0
    await new Promise((resolve, reject) => {
      server.once('error', reject).listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    return { server, host }
  }

  async function stop({ server }) {
    const closed = new Promise(resolve => server.close(resolve))
    dropAll()
    server.closeAllConnections()
    await closed
  }

  // Ends what a visitor still has open on a preview that is closed.
  function drop(id) {
    for (const stream of live.get(id) ?? []) stream.destroy()
  }
  const dropAll = () => { for (const id of [...live.keys()]) drop(id) }

  return {
    drop,
    // Resolves to the port.
    async listen() {
      current = await start(await bindHost(), Number(settings['publish-preview-port']))
      return current.server.address().port
    },
    // After the public base changed: ends what visitors have open and moves to the address the base needs,
    // on the same port. When that fails the listener stays where it is.
    async rebind() {
      dropAll()
      const host = await bindHost()
      if (host === current.host) return
      const old = current
      current = await start(host, old.server.address().port)
      await stop(old)
    },
    async close() { if (current) await stop(current) },
  }
}
