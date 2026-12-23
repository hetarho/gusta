// A project's requests for administrator rights: what it asked, what the owner answered and how it ended.
// The reason is text from a project. It is stored and shown, never acted on (ARCH-18).
import { randomBytes } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'

// `keep`: finished requests that stay for display, per project.
export const RIGHTS = { reasonChars: 500, wordsChars: 500, keep: 50 }

const FINISHED = new Set(['refused', 'done', 'failed'])

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

function checkKind(kind) {
  if (!CONTRACT.rightsKinds.includes(kind)) throw refuse(400, `The kind must be one of: ${CONTRACT.rightsKinds.join(', ')}.`)
}

/**
 * @typedef {object} RightsRequest
 * @property {string} id
 * @property {string} project the project id
 * @property {string} kind one of CONTRACT.rightsKinds
 * @property {string} reason exactly as the project wrote it
 * @property {string} at ISO time of the request
 * @property {'waiting' | 'allowed' | 'refused' | 'done' | 'failed'} state
 * @property {'once' | 'always' | 'refuse' | null} answer
 * @property {string | null} words the owner's words
 * @property {string | null} result the administrator's result, or why it failed
 */
export async function create(context) {
  const { env, journal, services, clock = Date.now, deps = {} } = context
  const fs = deps.fs ?? nodeFs
  const random = deps.randomBytes ?? randomBytes
  const file = path.join(hyperStateDir(env), 'rights.json')
  // Neither value is changed in place: `commit` replaces them once the new ones are stored.
  let { always, requests } = load()
  const waiters = new Map() // request id → the resolvers of `settled`

  function load() {
    try {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
      return { always: new Map(Object.entries(stored.always)), requests: [...stored.requests] }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
        // Without the lists every request waits for the owner, which is the safe side.
        process.emitWarning(`${file} is damaged. Rights requests and the always-allowed lists start empty.`)
      }
      return { always: new Map(), requests: [] }
    }
  }

  function commit(next) {
    const state = { always, requests, ...next }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const draft = `${file}.tmp`
    fs.rmSync(draft, { force: true })
    fs.writeFileSync(draft, JSON.stringify({ always: Object.fromEntries(state.always), requests: state.requests }) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(draft, file)
    always = state.always
    requests = state.requests
  }

  // Stores a new or changed request and tells the room.
  async function put(request, lists = always) {
    const others = requests.filter(({ id }) => id !== request.id)
    // The latest to finish is last, so the oldest results go first.
    const finished = [...others, request].filter(({ project, state }) => project === request.project && FINISHED.has(state))
    const dropped = new Set(finished.slice(0, -RIGHTS.keep))
    commit({ always: lists, requests: [...others, request].filter(entry => !dropped.has(entry)) })
    journal.append(`room:${request.project}`, 'rights', request)
    if (FINISHED.has(request.state)) {
      for (const resolve of waiters.get(request.id) ?? []) resolve(request)
      waiters.delete(request.id)
    }
    await flag(request.project)
    return request
  }

  const flag = project => services.rooms?.flag(project, 'rights', requests.some(entry => entry.project === project && entry.state === 'waiting'))

  function find(id, project) {
    const request = requests.find(entry => entry.id === id && (project === undefined || entry.project === project))
    if (!request) throw refuse(404, 'There is no such rights request.')
    return request
  }

  const list = project => ({
    // Oldest first.
    requests: requests.filter(entry => entry.project === project).sort((a, b) => a.at.localeCompare(b.at)),
    always: [...always.get(project) ?? []],
  })

  // Requests that waited when the server stopped.
  for (const project of new Set(requests.filter(({ state }) => state === 'waiting').map(entry => entry.project))) await flag(project)

  return {
    list,
    get: (project, id) => find(id, project),
    /** @returns {Promise<RightsRequest>} `allowed` at once when the owner always allows the kind for this project */
    async request({ project, kind, reason }) {
      checkKind(kind)
      if (typeof reason !== 'string' || !reason.trim()) throw refuse(400, 'Give a reason.')
      if (reason.length > RIGHTS.reasonChars) throw refuse(400, `The reason is longer than ${RIGHTS.reasonChars} characters.`)
      const allowed = Boolean(always.get(project)?.includes(kind))
      return put({
        id: random(8).toString('hex'), project, kind, reason, at: new Date(clock()).toISOString(),
        state: allowed ? 'allowed' : 'waiting', answer: allowed ? 'always' : null, words: null, result: null,
      })
    },
    async answer(project, id, { answer, words = null } = {}) {
      if (!CONTRACT.rightsAnswers.includes(answer)) throw refuse(400, `The answer must be one of: ${CONTRACT.rightsAnswers.join(', ')}.`)
      if (words !== null && typeof words !== 'string') throw refuse(400, 'The words must be text.')
      if (words?.length > RIGHTS.wordsChars) throw refuse(400, `The words are longer than ${RIGHTS.wordsChars} characters.`)
      const request = find(id, project)
      if (request.state !== 'waiting') throw refuse(409, 'The request is already answered.', { state: request.state })
      const kinds = always.get(project) ?? []
      const lists = answer === 'always' && !kinds.includes(request.kind) ? new Map(always).set(project, [...kinds, request.kind]) : always
      return put({ ...request, state: answer === 'refuse' ? 'refused' : 'allowed', answer, words }, lists)
    },
    // Later requests of this kind wait for the owner again.
    async withdraw(project, kind) {
      checkKind(kind)
      const kinds = always.get(project) ?? []
      if (kinds.includes(kind)) {
        const lists = new Map(always)
        if (kinds.length > 1) lists.set(project, kinds.filter(entry => entry !== kind))
        else lists.delete(project)
        commit({ always: lists })
      }
      return list(project)
    },
    /** @returns {Promise<RightsRequest>} resolves once the request is `refused`, `done` or `failed` */
    async settled(id) {
      const request = find(id)
      if (FINISHED.has(request.state)) return request
      return new Promise(resolve => waiters.set(id, [...waiters.get(id) ?? [], resolve]))
    },
    // The administrator finished an allowed request.
    async settle(id, { ok, text = null }) {
      const request = find(id)
      if (request.state !== 'allowed') throw refuse(409, 'The request is not waiting for the administrator.', { state: request.state })
      return put({ ...request, state: ok ? 'done' : 'failed', result: text })
    },
  }
}

export function routes(context, service) {
  const { rights, answerRights, withdrawRights } = CONTRACT.routes
  // The project is the token's. One that the body names is not read.
  const channel = { path: CONTRACT.projectRoutes.rights, project: true }
  return [
    { ...rights, handler: ({ params }) => service.list(params.id) },
    { ...answerRights, handler: ({ params, body }) => service.answer(params.id, params.request, { answer: body?.answer, words: body?.words }) },
    { ...withdrawRights, handler: ({ params }) => service.withdraw(params.id, params.kind) },
    { ...channel, method: 'POST', handler: ({ project, body }) => service.request({ project, kind: body?.kind, reason: body?.reason }) },
    { ...channel, method: 'GET', handler: ({ project, query }) => service.get(project, query.get('id')) },
  ]
}
