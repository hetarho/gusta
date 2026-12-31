// The external plane (ARCH-22): the web client and the allow-listed routes for the external host name and an external
// session. A proxy forwards to it, so neither the address nor a forwarding header of a request proves anything.
import path from 'node:path'
import { CONTRACT } from './web-contract.mjs'
import { allowFrame, allowOwn, allowRoute, filterAnswer, filterEvent, filterRefusal, streamsFor } from './publish-external-allow.mjs'
import { externalRoutes, requireSession } from './publish-external.mjs'
import {
  canonicalHost, closeListener, listenOn, readBody, refuse, requestHost, requestListener, runHandler, send, sendJSON, sendStatic, startStream, under,
} from './web-server.mjs'
import { SETTINGS } from './settings.mjs'

const OWN_BODY_BYTES = 4096 // the listener's own routes take a code at most, and one is open to anyone
const PORT_KEY = 'publish-external-port'
const LOBBY = 'lobby'
const ROOM = 'room:'
// The owner's look and the home-screen install are not offered outside (WEB-31, WEB-32).
const HIDDEN = new Set(['/manifest.webmanifest', ...Object.values(CONTRACT.assets)])

const noRoute = () => refuse(404, 'There is no such route.')

// The file a path names once it is decoded, as `sendStatic` reads it.
function fileOf(pathname) {
  try { return path.posix.normalize(`/${decodeURIComponent(pathname)}`) } catch { return pathname }
}

/**
 * @param {import('./web-contract.mjs').WebContext} context
 * @param {object} options
 * @param {any} options.external the service of publish-external.mjs
 * @param {{method: string, pattern: string, handler: Function}[]} options.routes the control server's route table
 * @param {() => string[]} [options.frames] the sources a page of this plane may frame (WEB-53), asked for each response
 */
export function createExternalListener(context, { external, routes, clientDist, createServer, fs, log, t, frames = () => [] }) {
  const { settings, services, journal, instance } = context
  const own = externalRoutes(context, external)
  const streams = new Set() // {session, stop} of each open event stream
  // `<project id>/<conversation id>` → the proposal the conversation asks about, for `allowFrame`. An engine's proposal
  // does not outlive the server.
  const proposals = new Map()
  // The ids of the lobby's tabs, for `filterEvent`. Read when a stream opens and kept by the events after it.
  let openLobby = new Set()
  let closing = null // the event being delivered, when it closes one of these tabs
  let server = null

  external.onEnd(id => { for (const { session, stop } of streams) if (session === id) stop() })
  // Before every stream, so its filter already knows of a tab that this event closes.
  journal.subscribe(event => {
    const { stream, kind, data, conversation } = event
    closing = null
    if (kind === 'frame' && data?.type === 'answer' && stream.startsWith(ROOM)) {
      const key = `${stream.slice(ROOM.length)}/${conversation}`
      if (data.approval) proposals.set(key, data.approval)
      else proposals.delete(key)
    }
    if (kind === 'conversations' && stream === LOBBY) {
      if (data.open) openLobby.add(data.id)
      else if (openLobby.delete(data.id)) closing = event
    }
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
    // Only what the allow-list names is mounted, the listener's own routes too.
    const named = allowOwn(method, pathname)
    const route = named && own.find(route => route.method === method && route.path === pathname)
    if (named?.session) requireSession(external, caller)
    const result = route
      ? await runHandler(async () => route.handler({ body: reads ? undefined : await readBody(req, OWN_BODY_BYTES) }, caller), `external ${method} ${route.path}`, log)
      : await answerAllowed(req, res, pathname, new URLSearchParams(search), caller)
    if (res.headersSent) return // An event stream.
    if (result === undefined) send(res, 204)
    else if (result?.body instanceof Uint8Array) send(res, 200, result.body, { 'content-type': result.type })
    else sendJSON(res, 200, result)
  }

  async function answerAllowed(req, res, pathname, query, caller) {
    const { method } = req
    let grant = requireSession(external, caller)
    const entry = allowRoute(method, pathname, grant)
    if (!entry) throw noRoute()
    const { name, params, frame } = entry
    if (name === 'events') return openStream(req, res, query, caller)
    const { path: pattern } = CONTRACT.routes[name]
    const route = routes.find(route => route.method === method && route.pattern === pattern)
    if (!route) throw noRoute()

    let body = method === 'GET' ? undefined : await readBody(req)
    // Any id but one of a conversation of this room is refused. Without one the conversation used last is meant.
    const conversation = frame ? await runHandler(async () => services.conversations?.resolve(ROOM + params.id, body?.conversation), `external ${method} ${pattern}`, log) : null
    // The session can end while a body arrives.
    grant = requireSession(external, caller)
    const { action, marks } = (frame ? allowFrame(body, proposals.get(`${params.id}/${conversation}`)) : entry) ?? {}
    if (action === undefined) throw refuse(403, 'An external session cannot do this.')
    // The room gets the conversation that was checked, also when another one is used meanwhile.
    if (conversation) body = { ...body, conversation }
    if (action) external.touch(grant.id)
    const value = await runHandler(async () => {
      // The room knows the conversation a command goes into, so it sets the marks (WEB-33).
      if (name === 'newRoomConversation') return services.rooms.newConversation(params.id, { external: true })
      if (name === 'startYammy') return services.yammy.start(params.id, body ?? {}, { external: true })
      if (marks) return services.rooms.receive(params.id, body, { external: true })
      return route.handler({ params, query: name === 'lobbyConversations' ? new URLSearchParams({ open: '1' }) : query, body })
    }, `external ${method} ${pattern}`, log).catch(error => {
      // Nothing else of a refusal is for an external session.
      throw refuse(error.statusCode, error.message, filterRefusal(name, error.data))
    })
    // The session can end while a read waits for the project, and nothing is answered to one that ended.
    if (method === 'GET') grant = requireSession(external, caller)
    const shown = filterAnswer(name, value, grant)
    // The words for an id that does not exist: a closed conversation of the lobby is not told apart from it.
    if (shown === null) throw refuse(404, 'There is no such conversation.')
    // As on the control plane: the client frames an option only under the sources the header allows.
    return name === 'roomExhibits' ? { ...shown, frames: frames() } : shown
  }

  async function openStream(req, res, query, caller) {
    if (requireSession(external, caller).lobby) {
      const tabs = await runHandler(async () => services.conversations?.list(LOBBY, { open: true }), 'external lobby tabs', log)
      openLobby = new Set(tabs?.conversations.map(({ id }) => id))
    }
    // The session or the connection can end while the tabs are read.
    const grant = requireSession(external, caller)
    if (res.destroyed) return
    const stop = startStream(req, res, query, context, {
      streams: streamsFor(grant, query.get('streams')), filter: event => filterEvent(event, grant, openLobby, event === closing),
    })
    const stream = { session: grant.id, stop }
    streams.add(stream)
    res.on('close', () => streams.delete(stream))
  }

  return {
    // Opens the listener when a host name is connected. It can be called again after `close`.
    async listen() {
      if (instance === 'dev' || !external.host() || server) return
      const next = server = createServer(requestListener(answer, log, frames))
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
