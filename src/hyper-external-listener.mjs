// The external plane (ARCH-22): the web client and the allow-listed routes for the external host name and an external
// session. A proxy forwards to it, so neither the address nor a forwarding header of a request proves anything.
import path from 'node:path'
import { CONTRACT } from './hyper-contract.mjs'
import { allowFrame, allowRoute, filterAnswer, filterEvent, streamsFor } from './hyper-external-allow.mjs'
import { externalRoutes, requireSession } from './hyper-external.mjs'
import {
  canonicalHost, closeListener, listenOn, readBody, refuse, requestHost, requestListener, runHandler, send, sendJSON, sendStatic, startStream, under,
} from './hyper-server.mjs'
import { SETTINGS } from './settings.mjs'

const OWN_BODY_BYTES = 4096 // the listener's own routes take a code at most, and one is open to anyone
const PORT_KEY = 'hyper-external-port'
const ROOM = 'room:'
// The owner's look and the home-screen install are not offered outside (HYPER-31, HYPER-32).
const HIDDEN = new Set(['/manifest.webmanifest', ...Object.values(CONTRACT.assets)])

const noRoute = () => refuse(404, 'There is no such route.')

// The file a path names once it is decoded, as `sendStatic` reads it.
function fileOf(pathname) {
  try { return path.posix.normalize(`/${decodeURIComponent(pathname)}`) } catch { return pathname }
}

/**
 * @param {import('./hyper-contract.mjs').HyperContext} context
 * @param {object} options
 * @param {any} options.external the service of hyper-external.mjs
 * @param {{method: string, pattern: string, handler: Function}[]} options.routes the control server's route table
 */
export function createExternalListener(context, { external, routes, clientDist, createServer, fs, log, t }) {
  const { settings, services, journal, instance } = context
  const own = externalRoutes(context, external)
  const streams = new Set() // {session, stop} of each open event stream
  // Project id → the proposal its room asks about, for `allowFrame`. An engine's proposal does not outlive the server.
  const proposals = new Map()
  let server = null

  external.onEnd(id => { for (const { session, stop } of streams) if (session === id) stop() })
  journal.subscribe(({ stream, kind, data }) => {
    if (kind === 'frame' && data?.type === 'answer' && stream.startsWith(ROOM)) proposals.set(stream.slice(ROOM.length), data.approval ?? null)
  })

  async function answer(req, res) {
    const { method, headers } = req
    const [pathname, search = ''] = req.url.split(/\?(.*)/s)
    const name = external.host()
    const host = name && canonicalHost(name)
    if (!host || requestHost(headers.host) !== host) throw refuse(403, 'This host name is not allowed.')
    if (!pathname.startsWith('/')) throw refuse(400, 'The path is not valid.')
    const file = fileOf(pathname)
    if (HIDDEN.has(file) || under(file, '/local') || under(file, '/project')) throw noRoute()
    const reads = method === 'GET' || method === 'HEAD'
    if (!reads && headers.origin !== `https://${host}`) throw refuse(403, 'Requests from another site are refused.')
    if (!under(pathname, '/api')) {
      if (!reads) throw refuse(405, 'Only GET is allowed here.')
      return sendStatic(res, pathname, path.resolve(clientDist), fs)
    }

    const caller = { headers, setHeader: (key, value) => res.setHeader(key, value) }
    const route = own.find(route => route.method === method && route.path === pathname)
    const result = route
      ? await runHandler(async () => route.handler({ body: reads ? undefined : await readBody(req, OWN_BODY_BYTES) }, caller), `external ${method} ${route.path}`, log)
      : await answerAllowed(req, res, pathname, new URLSearchParams(search), caller)
    if (res.headersSent) return // An event stream.
    if (result === undefined) send(res, 204)
    else sendJSON(res, 200, result)
  }

  async function answerAllowed(req, res, pathname, query, caller) {
    const { method } = req
    let grant = requireSession(external, caller)
    const entry = allowRoute(method, pathname, grant)
    if (!entry) throw noRoute()
    const { name, params, frame } = entry
    if (name === 'events') return openStream(req, res, query, grant)
    const { path: pattern } = CONTRACT.routes[name]
    const route = routes.find(route => route.method === method && route.pattern === pattern)
    if (!route) throw noRoute()

    const body = method === 'GET' ? undefined : await readBody(req)
    // The session can end while a body arrives.
    grant = requireSession(external, caller)
    const { action, marks } = (frame ? allowFrame(body, proposals.get(params.id)) : entry) ?? {}
    if (action === undefined) throw refuse(403, 'An external session cannot do this.')
    if (action) external.touch(grant.id)
    const value = await runHandler(async () => {
      if (marks) services.rights.markExternal(params.id)
      if (name === 'newRoomConversation') return services.rooms.newConversation(params.id, { external: true })
      const value = await route.handler({ params, query, body })
      // While the room opened, a trusted device can have started a new conversation, which ends the mark.
      // The message went into that one.
      if (marks) services.rights.markExternal(params.id)
      return value
    }, `external ${method} ${pattern}`, log).catch(error => {
      // A room's refusal carries the room's state. Nothing else of it is for an external session.
      throw refuse(error.statusCode, error.message, filterAnswer('roomFrame', error.data, grant))
    })
    return filterAnswer(name, value, grant)
  }

  function openStream(req, res, query, grant) {
    const stop = startStream(req, res, query, context, {
      streams: streamsFor(grant, query.get('streams')), filter: event => filterEvent(event, grant),
    })
    const stream = { session: grant.id, stop }
    streams.add(stream)
    res.on('close', () => streams.delete(stream))
  }

  return {
    // Opens the listener when a host name is connected. It can be called again after `close`.
    async listen() {
      if (instance === 'dev' || !external.host() || server) return
      const next = server = createServer(requestListener(answer, log))
      try {
        await listenOn(next, { host: '127.0.0.1', port: Number(settings[PORT_KEY] ?? SETTINGS[PORT_KEY].default) }, PORT_KEY, t)
      } catch (error) {
        if (server === next) server = null
        throw error
      }
    },
    async close() {
      const old = server
      server = null
      for (const { stop } of streams) stop()
      await closeListener(old)
    },
    // The bound port, or null while the listener is closed.
    get port() { return server?.address()?.port ?? null },
  }
}
