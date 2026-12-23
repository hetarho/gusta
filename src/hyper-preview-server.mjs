// The preview plane: a public reverse proxy that picks a registered preview by host name.
// It must never import the control server. Whatever it does not recognise is a 404.
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import { BlockList, isIP } from 'node:net'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { SkillPackageError } from './errors.mjs'

const LOOPBACK = '127.0.0.1'
const NO_PREVIEW = 'There is no preview at this address.\n'
const NO_ANSWER = 'The preview does not answer.\n'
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

const publicBase = settings => settings['hyper-preview-base'] === '-' ? null : settings['hyper-preview-base'].toLowerCase()

// The hosts a preview label is served under. New addresses use the first. Empty = no host name is set.
export function previewHosts(settings) {
  const base = publicBase(settings)
  if (base) return [base]
  const bind = settings['hyper-bind']
  const extra = settings['hyper-hosts'] === '-' ? [] : settings['hyper-hosts'].split(',')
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

function requestHeaders(req, port, proto) {
  const headers = endToEnd(req.headers)
  for (const name of Object.keys(headers)) if (name === 'forwarded' || name.startsWith('x-forwarded-')) delete headers[name]
  delete headers.expect // The listener has already answered it.
  const cookies = (headers.cookie ?? '').split(';').filter(cookie => cookie.trim() && !DEVICE_COOKIE.test(cookie))
  delete headers.cookie
  if (cookies.length) headers.cookie = cookies.map(cookie => cookie.trim()).join('; ')
  if (headers.origin) headers.origin = `http://localhost:${port}`
  if (req.headers['transfer-encoding']) headers['transfer-encoding'] = 'chunked'
  return {
    ...headers,
    host: `localhost:${port}`,
    'x-forwarded-for': req.socket.remoteAddress ?? '',
    'x-forwarded-host': req.headers.host,
    'x-forwarded-proto': proto,
  }
}

function responseHeaders(answer, port) {
  const headers = endToEnd(answer.headers)
  // A Domain attribute could reach the control plane's host or another preview.
  if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].map(cookie => cookie.replace(/;\s*domain\s*=[^;]*/gi, ''))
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
 * @param {object} options.settings its `hyper-preview-base` may be a getter; `rebind` follows a change
 * @param {{route: (label: string) => {id: string, port: number} | undefined, touch: (id: string) => void}} options.previews
 */
export function createPreviewServer({ previews, settings, deps = {} }) {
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

  function find(req) {
    if (!req.url.startsWith('/') || reserved(req.url)) return undefined
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '')
    const dot = host.indexOf('.')
    return dot > 0 && previewHosts(settings).includes(host.slice(dot + 1)) ? previews.route(host.slice(0, dot)) : undefined
  }

  // One connection per request, so nothing a visitor sends can reach the next visitor's request.
  const connect = (req, port, headers) => http.request({ host: LOOPBACK, port, method: req.method, path: req.url, headers, agent: false })

  function onRequest(req, res) {
    const preview = find(req)
    if (!preview) return refuse(res, 404, NO_PREVIEW)
    previews.touch(preview.id)
    track(preview.id, res)
    const upstream = connect(req, preview.port, requestHeaders(req, preview.port, proto()))
    upstream.on('response', answer => {
      // A status such as 099 parses but cannot be sent on. Nor can every reason phrase, so it stays behind.
      try { res.writeHead(answer.statusCode, responseHeaders(answer, preview.port)) }
      catch { return upstream.destroy() }
      pipeline(answer, res, () => {})
    })
    upstream.on('error', () => {})
    upstream.on('close', () => refuse(res, 502, NO_ANSWER))
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }

  function onUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    const preview = req.method === 'GET' && req.headers.upgrade?.toLowerCase() === 'websocket' ? find(req) : undefined
    if (!preview) return refuseSocket(socket, 404, NO_PREVIEW)
    previews.touch(preview.id)
    track(preview.id, socket)
    const headers = { ...requestHeaders(req, preview.port, proto()), connection: 'Upgrade', upgrade: 'websocket' }
    delete headers['content-length']
    delete headers['transfer-encoding']
    const upstream = connect(req, preview.port, headers)
    let answered = false
    // The bytes are joined only after a 101. Before that they could carry requests past `find`.
    upstream.on('upgrade', (answer, peer, first) => {
      answered = true
      socket.setKeepAlive(true, 60_000)
      socket.write(rawHead(101, 'Switching Protocols', { ...responseHeaders(answer, preview.port), connection: 'Upgrade', upgrade: 'websocket' }))
      if (first.length) socket.write(first)
      if (head.length) peer.write(head)
      pipeline(socket, peer, () => {})
      pipeline(peer, socket, () => socket.destroy())
      socket.on('data', () => previews.touch(preview.id))
    })
    upstream.on('response', answer => {
      answered = true
      socket.write(rawHead(answer.statusCode, http.STATUS_CODES[answer.statusCode] ?? '', { ...responseHeaders(answer, preview.port), connection: 'close' }))
      pipeline(answer, socket, () => socket.destroy())
    })
    upstream.on('error', () => {})
    upstream.on('close', () => { if (!answered) refuseSocket(socket, 502, NO_ANSWER) })
    socket.on('close', () => upstream.destroy())
    upstream.end()
  }

  let current // {server, host} that accepts visitors

  // With a public base the owner's channel forwards to loopback.
  async function bindHost() {
    const host = publicBase(settings) ? LOOPBACK : (await (deps.lookup ?? lookup)(settings['hyper-bind'])).address
    if (isIn(allInterfaces, host)) throw new SkillPackageError(`hyper-bind resolves to ${host}, which is every interface. Set one address: gusta config --global`)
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
      current = await start(await bindHost(), Number(settings['hyper-preview-port']))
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
