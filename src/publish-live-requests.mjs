// A project session's requests to publish what its project hosts (WEB-48): what it asked, what the owner pressed and
// how it ended. A request publishes nothing by itself. Its commit goes to the engine of src/publish-live.mjs by `answer`, which
// a trusted device reaches, or by the consent that the server keeps from the press that approved the proposal of an omakase project. The
// commands are the session's text: they are stored and shown here and never run.
import { randomBytes } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { CONTRACT } from './web-contract.mjs'

// `keep`: ended requests that stay for display, per project. `reasonChars`: how much of a reason the told line carries.
export const LIVE_REQUESTS = { keep: 50, commandChars: 2000, reasonChars: 500 }
// The line that tells an end begins with this and the request's id. The web client finds the place of the ended card by it.
export const LIVE_REQUEST_PREFIX = 'Publish request '
const OPEN = new Set(['waiting', 'publishing'])
const REPLACED = 'A newer request of the project replaced it.'
const OVERTAKEN = 'A publishing started from Live came first.'
const INTERRUPTED = 'A server restart cut the publishing off, so its outcome is not known.'
const GIVE_BOTH = "Give both commands: gusta web live publish --build '<command>' --serve '<command>'."
const ROOM = 'room:'

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const isCommand = value => typeof value === 'string' && value.trim() !== ''
const warn = (what, error) => process.emitWarning(`${what}: ${error.code ?? error.message}`)

export const liveRequestEnded = ({ state }) => !OPEN.has(state)

// How a request stands, in the one line that the command and the conversation use.
export function liveRequestMessage({ id, commit, state, reason }) {
  const why = reason?.trim().replace(/\s+/g, ' ').slice(0, LIVE_REQUESTS.reasonChars)
  return `${LIVE_REQUEST_PREFIX}${id} (${commit.slice(0, 12)}): ${state.replace('-', ' ')}${why ? ` — ${why}` : ''}`
}

/**
 * @typedef {object} LiveRequest `GET /api/rooms/:id/live/requests` answers `{requests}`, oldest first. A `publish` event on the
 *   project's `room:` stream, in the conversation of the request, carries one after each change. No text of it holds a saved
 *   value: each is masked.
 * @property {string} id
 * @property {string} project the project id
 * @property {string | null} conversation where its card stands and its end is told. It gives no right (WEB-18).
 * @property {string} commit the tip of the release branch when it was asked, and what a press publishes
 * @property {string} subject
 * @property {number | null} ahead commits that the published one lacks, null when nothing was published or Git could not tell
 * @property {{build: string, serve: string} | null} commands as the session wrote them, null when they are the kept ones
 * @property {string} at ISO time of the request
 * @property {string} state one of CONTRACT.liveRequestStates. `overtaken`: a newer request or a publishing from Live took its
 *   place, which `reason` tells. `interrupted`: a server restart cut its publishing.
 * @property {string | null} reason why it failed, was overtaken or was interrupted
 * @property {number} neededEmpty the needed values of the project that are empty when the request is read, not when it was made
 *
 * `POST …/live/requests/:request` takes `{answer}`, one of CONTRACT.liveRequestAnswers, and answers the request: for `publish`
 * once the build begins. A refusal is 409 and leaves the request as it was.
 * `POST /project/live` takes `{build?, serve?, conversation?, values?}` and answers the new request. `values` is the list of
 * `PUT /project/live/values`, kept before the request is made. `GET /project/live?request=<id>`
 * answers one.
 */

/**
 * The engine gives: `unavailable`, the reason why this server hosts nothing, or null. `release(project)`, the commit to ask
 * for with its subject and count. `publishing(project)`, the reason why no publishing can start now, or null. `publish`, its
 * own. `mask(project, text)` and `neededEmpty(project)`, which do not throw. `consent(project, commit)`: null where the owner's
 * press is needed, `{ refusal }` for a request that is refused, or `{ stands(), follows(result) }` for one that is carried out
 * now. `stands` tells without a wait whether the consent still covers it, and `follows` gets the promise of its end.
 */
export function createLiveRequests({ store, services, journal, clock, unavailable, release, publishing, publish, mask, neededEmpty = () => 0, consent = async () => null, deps: { fs = nodeFs, random = randomBytes } = {} }) {
  // In the project's folder of the store, so it goes with the project.
  const fileOf = project => path.join(store.folder(project), 'requests.json')
  let disposed = false

  // A stored request has one field more, `told`: whether its conversation has heard the end.
  function read(project) {
    const file = fileOf(project)
    try {
      const { requests } = JSON.parse(fs.readFileSync(file, 'utf8'))
      return [...requests]
    } catch (error) {
      if (error.code === 'ENOENT') return []
      if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
      process.emitWarning(`${file} is damaged. The publish requests of the project start empty.`)
      return []
    }
  }

  // Stores `request` as the one changed last. The ended ones beyond the limit go, oldest first.
  function put(project, request) {
    const all = [...read(project).filter(({ id }) => id !== request.id), request]
    const dropped = new Set(all.filter(entry => liveRequestEnded(entry) && entry.told).slice(0, -LIVE_REQUESTS.keep))
    const file = fileOf(project), draft = `${file}.tmp`
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.rmSync(draft, { force: true })
    fs.writeFileSync(draft, JSON.stringify({ requests: all.filter(entry => !dropped.has(entry)) }) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(draft, file)
  }

  /** @returns {LiveRequest} */
  function shown({ told, ...request }) {
    const masked = text => text && mask(request.project, text), { commands } = request
    return { ...request, neededEmpty: neededEmpty(request.project), subject: masked(request.subject), reason: masked(request.reason),
      commands: commands && { build: masked(commands.build), serve: masked(commands.serve) } }
  }

  function find(project, id) {
    const request = read(project).find(entry => entry.id === id)
    if (!request) throw refuse(404, 'There is no such publish request.')
    return request
  }

  // The conversation needs an answer while a request waits in it (WEB-18, WEB-10).
  async function flag(project, conversation) {
    try {
      await services.rooms?.flag(project, 'live', read(project).some(entry => entry.state === 'waiting' && entry.conversation === conversation), conversation)
    } catch (error) { warn('A waiting publish request was not marked in its room', error) }
  }

  // Stores a new or changed request and shows it in its conversation.
  function show(project, request) {
    put(project, request)
    flag(project, request.conversation)
    try { journal.append(ROOM + project, 'publish', shown(request), request.conversation ?? undefined) } catch (error) { warn('A change of a publish request was not told', error) }
    return request
  }

  function end(project, request, state, reason = null) {
    const ended = show(project, { ...request, state, reason })
    tell(project, ended.id)
    return ended
  }

  // The project's conversation of this id, or else the one used last, as for a rights request. A session can name any (ARCH-18).
  async function standing(project, asked) {
    const { conversations } = services
    if (!conversations) return null
    const found = await conversations.resolve(ROOM + project, asked).catch(error => { if (error.statusCode !== 404) throw error })
    return found ?? conversations.last(ROOM + project)
  }

  // One line from the server in the conversation: no engine opens and no model is called. What a server that stops here
  // left untold is told by the next one.
  async function tell(project, id) {
    try {
      const to = await standing(project, find(project, id).conversation)
      if (disposed || !services.rooms) return
      let request = find(project, id)
      // Its conversation is gone, or the room had none before.
      if (to !== request.conversation) request = show(project, { ...request, conversation: to })
      await services.rooms.tell(project, liveRequestMessage(shown(request)), to ?? undefined)
      // The project can have been removed meanwhile.
      put(project, { ...find(project, id), told: true })
    } catch (error) {
      // The project was removed with its requests.
      if (error.statusCode !== 404) warn('The end of a publish request was not told', error)
    }
  }

  const waiting = project => read(project).find(({ state }) => state === 'waiting') ?? null

  // The engine took the pressed request, or refused it before it changed anything.
  function settle(project, id, { ok, refused, reason }) {
    const request = find(project, id)
    if (!refused) return end(project, request, ok ? 'published' : 'failed', reason)
    // One that came meanwhile has its place.
    if (waiting(project)) end(project, request, 'overtaken', REPLACED)
    else show(project, { ...request, state: 'waiting' })
    throw refuse(409, reason)
  }

  // Hands the commit of a stored request to the engine, and answers the request once its build begins or it has ended: a
  // build can take longer than a phone keeps a request open. `over` gets the engine's result.
  function carryOut(project, { id, commit, commands }, over, follows) {
    return new Promise((resolve, reject) => {
      const now = () => resolve(shown(find(project, id)))
      const result = publish(project, { commit, pinned: true, commands: commands ?? undefined, onStep: now })
      follows?.(result)
      // The next server ends one that this server's stop cut.
      result.then(ended => { if (!disposed) over(ended); now() })
        .catch(error => { if (!error.statusCode) warn('The end of a publish request was not stored', error); reject(error) })
    })
  }

  return {
    // Oldest first.
    list: project => read(project).sort((a, b) => a.at.localeCompare(b.at)).map(shown),
    get: (project, id) => shown(find(project, id)),
    /** The id of the request that waits for the owner, or null. */
    waiting: project => waiting(project)?.id ?? null,

    /** @returns {Promise<LiveRequest>} */
    async request(project, { build, serve, conversation } = {}) {
      if (unavailable) throw refuse(409, unavailable)
      const given = build !== undefined || serve !== undefined
      if (given && !(isCommand(build) && isCommand(serve))) throw refuse(400, GIVE_BOTH)
      if (given && Math.max(build.length, serve.length) > LIVE_REQUESTS.commandChars) throw refuse(400, `A command is longer than ${LIVE_REQUESTS.commandChars} characters.`)
      const before = store.read(project)
      if (!given && !(isCommand(before.build) && isCommand(before.serve))) throw refuse(409, `The project has no build and serve command yet. ${GIVE_BOTH}`)
      const found = await release(project)
      const place = await standing(project, conversation), covered = await consent(project, found.commit)
      if (covered?.refusal) throw refuse(409, covered.refusal)
      const running = covered && publishing(project)
      if (running) throw refuse(409, running)
      // Nothing waits from here until the request is stored.
      const kept = store.read(project), older = waiting(project)
      // A publishing that runs can still change the kept ones.
      const differ = given && (publishing(project) || build !== kept.build || serve !== kept.serve)
      if (older) end(project, older, 'overtaken', REPLACED)
      // One under the consent never waits, so it asks nobody.
      const now = Boolean(covered?.stands())
      const request = show(project, {
        id: random(8).toString('hex'), project, conversation: place, ...found, commands: differ ? { build, serve } : null,
        at: new Date(clock()).toISOString(), state: now ? 'publishing' : 'waiting', reason: null, told: false,
      })
      return now ? carryOut(project, request, ({ ok, reason }) => end(project, find(project, request.id), ok ? 'published' : 'failed', reason), covered.follows) : shown(request)
    },

    /** @returns {Promise<LiveRequest>} */
    async answer(project, id, answer) {
      if (!CONTRACT.liveRequestAnswers.includes(answer)) throw refuse(400, `The answer must be one of: ${CONTRACT.liveRequestAnswers.join(', ')}.`)
      const request = find(project, id)
      if (request.state !== 'waiting') throw refuse(409, 'The request does not wait for an answer any more.', { state: request.state })
      if (answer === 'not-now') return shown(end(project, request, 'not-now'))
      const running = publishing(project)
      if (running) throw refuse(409, running)
      return carryOut(project, show(project, { ...request, state: 'publishing' }), result => settle(project, id, result))
    },

    /** A publishing that began in Live has started its build or its version, so this request is over if it still waits. */
    overtake(project, id) {
      const request = read(project).find(entry => entry.id === id && entry.state === 'waiting')
      if (request) end(project, request, 'overtaken', OVERTAKEN)
    },

    /** At the server's start: marks what still waits, ends what the last one was publishing, and tells the ends it left untold. */
    restore() {
      for (const project of store.projects()) {
        try {
          for (const request of read(project)) {
            if (request.state === 'waiting') flag(project, request.conversation)
            else if (request.state === 'publishing') end(project, request, 'interrupted', INTERRUPTED)
            else if (liveRequestEnded(request) && !request.told) tell(project, request.id)
          }
        } catch (error) { warn(`The publish requests of project ${project} were not restored`, error) }
      }
    },
    dispose() { disposed = true },
  }
}
