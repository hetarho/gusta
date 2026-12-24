// One room per project: the Chat engine of the project, its frames in the journal and the state they imply.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import nodeFs from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { openConversation } from './conversations.mjs'
import { editorChat } from './editor-chat.mjs'
import { CONTRACT, hyperStateDir, PROJECT_ENV, projectId } from './hyper-contract.mjs'
import { projectLauncher, projectTools, refuseLobbyTool } from './hyper-launch.mjs'
import { modelChoices } from './hyper-models.mjs'
import { closeCutTurns, openFrames } from './hyper-turns.mjs'
import { projectAccess } from './hyper-users.mjs'
import { installSkills } from './installer.mjs'
import { coordinatorSkill } from './orchestrator.mjs'
import { registeredProjects } from './project-registry.mjs'
import { AGENT_TOOLS, PROVIDERS } from './providers.mjs'
import { readSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const CLIENT_FRAMES = new Set(['send', 'attach', 'decision', 'interrupt', 'stopRun', 'runStatus', 'dismissRun', 'withdraw', 'language', 'setup', 'saveSetup', 'models'])
const STATUS_CHARS = 200
// How long a stop waits for the coordinators of open turns to end. Each is a systemd unit that is told to stop.
const STOP_MS = 10_000
export const REPORT = { maxBytes: 1024 * 1024 }

const digest = value => createHash('sha256').update(value).digest()
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// Progress carries the text so far, so its last line is the newest.
function progressLine(text) {
  const line = String(text ?? '').split(/\r?\n/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  return line.length > STATUS_CHARS ? line.slice(0, STATUS_CHARS - 1) + '…' : line
}
// Only the fields the engine put in the band (ARCH-13).
function runLine({ status, summary }) {
  if (summary) return [`saved ${summary.saved?.length ?? 0}`, `held ${summary.held?.length ?? 0}`, summary.limit && `usage limit until ${summary.limit}`].filter(Boolean).join(' · ')
  return status ? [status.step, `saved ${status.saved ?? 0}`, `held ${status.held ?? 0}`].filter(Boolean).join(' · ') : ''
}

// The text of one Markdown file that lies directly in the project's own `spec/reports/`, links resolved.
export async function readReport(root, name, fs = nodeFs.promises) {
  const missing = () => refuse(404, 'There is no such report.')
  const folder = path.join(root, 'spec', 'reports')
  let handle
  try {
    const file = await fs.realpath(path.join(folder, name))
    // `root` is a real path, so a linked `spec` or `reports` fails here too.
    if (path.dirname(file) !== folder || !file.endsWith('.md')) throw refuse(400, 'The report is outside the reports folder.')
    // Neither a link put there meanwhile nor a pipe is followed or waited for.
    handle = await fs.open(file, nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NOFOLLOW ?? 0) | (nodeFs.constants.O_NONBLOCK ?? 0))
    const stat = await handle.stat()
    if (!stat.isFile()) throw missing()
    if (stat.size > REPORT.maxBytes) throw refuse(413, 'The report is too large to show.')
    return await handle.readFile('utf8')
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG'].includes(error.code)) throw missing()
    throw error
  } finally { await handle?.close() }
}

export function create(context) {
  const { env, journal, deps, clock = Date.now } = context
  const openChat = deps.editorChat ?? editorChat
  const install = deps.installSkills ?? installSkills
  const fs = deps.fs ?? nodeFs
  // On a server with the two users a project's sessions, Git and private files are the project user's (ARCH-18).
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const rooms = new Map()
  // Ids of the projects with something waiting outside the engine. It outlasts the engine and the open room.
  const flags = { rights: new Set() }
  let disposed = false
  const frames = openFrames()
  const swept = closeCut()
  // Project id → the room's conversation. A run's lock belongs to its conversation, and the engine's own
  // choice after a restart, the newest one, can be another client's.
  const file = path.join(hyperStateDir(env), 'rooms.json')
  const conversations = new Map(Object.entries(load(file)))
  // Project id → digests of its tokens. Only the session holds a token, so a restarted server mints another,
  // and a run that outlived an earlier one keeps its own (HYPER-9). All stay until the project is removed:
  // the server cannot tell which session still holds one.
  const tokenFile = path.join(hyperStateDir(env), 'project-tokens.json')
  let digests = new Map(Object.entries(load(tokenFile)))
  const ownerModels = modelChoices({
    file: path.join(hyperStateDir(env), 'models.json'), clock, fs,
    // Outside every project, as the launcher's `outside`: a tool that ran in one would read the project's settings.
    catalog: () => (deps.agentCatalog ?? agentCatalog)({ targetRoot: hyperStateDir(env), env }, { limits: () => null }),
    announce: (id, now) => { if (!disposed) journal.append(`room:${id}`, 'model', now) },
  })
  const tokens = new Map() // project id → the token this server minted

  function closeCut() {
    const cut = closeCutTurns(journal, stream => stream.startsWith('room:')).map(stream => stream.slice(5))
    if (!cut.length) return
    const shown = new Map(journal.since(0, ['lobby']).filter(({ kind, data }) => kind === 'rooms' && data).map(({ data }) => [data.id, data]))
    for (const id of cut) {
      const last = shown.get(id)
      if (last && last.state !== 'idle') journal.append('lobby', 'rooms', { ...last, state: 'idle', status: '' })
    }
    // A server that was killed stopped no unit. Stopping one ends its coordinator only: detached project work goes on.
    // The names are those src/hyper-launch.mjs gives.
    return access().then(users => users?.admin(['systemctl', 'stop', 'gusta-room-*.service'])).catch(() => { /* Opening a room says what is wrong. */ })
  }

  // A missing or damaged file only loses the choice of conversation, or the channel of a run that outlived the server.
  function load(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {} } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return {}
      throw error
    }
  }

  function save(file, entries) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(entries)) + '\n', { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  }

  // A change counts only once it is stored.
  function saveDigests(next) {
    save(tokenFile, next)
    digests = next
  }

  function tokenOf(id) {
    if (!tokens.has(id)) {
      const token = (deps.randomBytes ?? randomBytes)(32).toString('base64url')
      saveDigests(new Map(digests).set(id, [...digests.get(id) ?? [], digest(token).toString('hex')]))
      tokens.set(id, token)
    }
    return tokens.get(id)
  }

  function endTokens(id) {
    if (digests.has(id)) saveDigests(new Map([...digests].filter(([project]) => project !== id)))
    tokens.delete(id)
  }

  function remember(id, conversation) {
    if (!conversation || conversations.get(id) === conversation) return
    conversations.set(id, conversation)
    try { save(file, conversations) } catch (error) { process.emitWarning(`The hyper orchestrator cannot write ${file}: ${error.code}`) }
  }

  async function projects() {
    if (context.services.projects) return context.services.projects.list()
    const base = await realpath(context.root)
    const found = []
    for (const { root, available } of await registeredProjects()) {
      const real = available ? await realpath(root).catch(() => null) : null
      if (real?.startsWith(base + path.sep)) found.push({ id: projectId(real), name: path.basename(real), root: real })
    }
    return found
  }

  async function projectOf(id) {
    const project = rooms.get(id)?.project ?? (await projects()).find(entry => entry.id === id)
    if (!project) throw refuse(404, 'There is no such room.')
    return project
  }

  async function roomOf(id) {
    const project = await projectOf(id)
    // Another request can have made the room during the lookup.
    if (rooms.has(id)) return rooms.get(id)
    const room = { project, state: 'idle', status: '', turn: false, locked: false, approval: false, questions: false, seen: false, stopped: false, session: null, ready: { type: 'ready' } }
    rooms.set(id, room)
    settle(room)
    return room
  }

  function stateOf(room) {
    // The owner's answer is needed even while a turn or a run works: its session waits for it (HYPER-18).
    if (flags.rights.has(room.project.id)) return 'question'
    if (room.stopped) return 'stopped'
    if (room.locked) return 'locked'
    if ((room.approval || room.questions) && !room.seen) return 'question'
    return room.turn ? 'working' : 'idle'
  }

  function settle(room) {
    const state = stateOf(room)
    if (state === room.state) return
    room.state = state
    const { id, name } = room.project
    journal.append('lobby', 'rooms', { id, name, state, status: room.status })
  }

  function drop(room) {
    const { session } = room
    room.session = null
    Object.assign(room, { turn: false, locked: false, approval: false, questions: false, seen: false })
    session?.engine?.dispose()
  }

  function onFrame(room, session, frame) {
    if (room.session !== session) return
    const { id, name } = room.project
    // A turn the owner stopped ends as a failed one does. The mark tells the two apart.
    journal.append(`room:${id}`, 'frame', frame.type === 'answer' && frame.error && room.interrupted ? { ...frame, stopped: true } : frame)
    switch (frame.type) {
      case 'ready': {
        // What the engine said it can do, for the frames of a new conversation.
        const { conversation, ...rest } = frame
        room.ready = rest
        remember(id, conversation)
        break
      }
      case 'start':
        room.turn = true
        room.interrupted = false
        room.status = ''
        room.approval = false
        // Open questions wait behind the new turn and count again after it.
        room.seen = true
        // Only the coordinator speaks for an account. A local command has no speaker.
        session.asked = frame.speaker ? clock() : null
        session.taken?.()
        break
      case 'waiting':
      case 'passed':
        // Only the frame that first takes a message carries its text. It opens no turn now.
        if (frame.text !== undefined) session.taken?.()
        break
      case 'answer':
        room.turn = false
        room.approval = Boolean(frame.approval)
        room.seen = false
        // The list shows why the turn failed, with the reset time of a limit.
        if (frame.error) room.status = progressLine(frame.text)
        if (!frame.error && session.asked) {
          // Unknown while the tool has several accounts and the engine has named none yet.
          const account = session.account ?? (accounts(session.provider).length ? null : DEFAULT_ACCOUNT)
          if (account) context.services.notices?.worked?.({ tool: session.provider, account, startedAt: session.asked })
        }
        if (frame.failure?.kind === 'auth') {
          session.account = frame.failure.account
          journal.append('system', 'accounts', { signIn: { tool: frame.failure.tool, account: frame.failure.account, project: { id, name } } })
        }
        break
      case 'questions':
        // null: the questions that were open are answered.
        room.questions = Boolean(frame.questions)
        room.seen = false
        break
      case 'run':
        room.locked = frame.state === 'working'
        room.status = runLine(frame)
        break
      case 'progress':
        room.status = progressLine(frame.text)
        break
      case 'notice':
        session.notice = frame.text
        break
      case 'fatal':
        drop(room)
        room.stopped = true
        break
    }
    settle(room)
  }

  const failed = (room, session, error) => onFrame(room, session, { type: 'fatal', text: String(error?.message ?? error).slice(0, 1000) })

  // The tool the project's coordinator opens with, and what was read to know it. It throws when none can run.
  async function toolOf(root) {
    const users = await access()
    const { settings, values } = await readSettings({ root })
    const { tools } = policyFromSettings(settings)
    // Without an explicit tool the engine opens read-only.
    const provider = AGENT_TOOLS.includes(values.orchestrator) ? values.orchestrator : (users && tools.find(tool => projectTools.includes(tool))) ?? tools[0]
    if (users) refuseLobbyTool(provider)
    return { provider, users, values }
  }

  // For `ownerModels`: the tool of the open engine, else the one the next opening takes. It opens no engine.
  async function toolNow(id) {
    const { root } = await projectOf(id)
    return {
      known: () => rooms.get(id)?.session?.provider,
      // The room says what is wrong when it opens.
      find: () => toolOf(root).then(({ provider }) => provider, () => null),
    }
  }

  async function start(room, session) {
    const { id, root } = room.project
    // It would stop this room's first turn too.
    await swept
    const { provider, users, values } = await toolOf(root)
    session.provider = provider
    if (room.session === session) ownerModels.ran(id, provider)
    if (!(await coordinatorSkill(root, provider)).skill) {
      const options = { targetRoot: root, agents: [PROVIDERS[provider].layout ?? provider] }
      await (users ? users.invoke('./installer.mjs', 'installSkills', options) : install(options))
    }
    const { GUSTA_ORCHESTRATOR, GUSTA_VIBE_UNIT, GUSTA_ROLE, ...rest } = env
    const language = await readUiLanguage()
    // The project can have been removed meanwhile. It gets no token then.
    if (room.session !== session) throw new Error('The room was closed.')
    const channel = { [PROJECT_ENV.token]: tokenOf(id), [PROJECT_ENV.project]: id, [PROJECT_ENV.control]: context.controlUrl }
    const roomEnv = { ...rest, GUSTA_HYPER: '1', ...channel }
    const launcher = projectLauncher({ users, env: roomEnv, shared: deps.sharedSignIns })
    await launcher?.ensure(provider)
    // The records and processes of a run are the project user's. Its environment holds the token and stays here.
    const run = name => ({ env: _, ...options }) => users.invoke('./chat-yammy.mjs', name, options)
    session.engine = await openChat({
      targetRoot: root, env: roomEnv, provider, access: values['permission-mode'],
      // The web client shows option buttons (ARCH-23), passed messages (ARCH-13) and the model of a turn (HYPER-38).
      language, conversation: conversations.get(id), accepts: ['choices', 'passed', 'model'], modelChoice: () => ownerModels.turn(id), emit: frame => onFrame(room, session, frame),
      ...(users && {
        launcher,
        deps: { runState: run('runState'), stopRun: run('stopRun'), runSummary: run('runSummary') },
        // The server cannot write in the project, so the limits go where the lobby keeps its own.
        limitsDirectory: path.join(hyperStateDir(env), 'lobby'),
      }),
    })
    // The room was closed meanwhile.
    if (room.session !== session) session.engine.dispose()
    else settle(room)
  }

  // Resolves to the room's live session. Callers that arrive during the start share it.
  // A new conversation can replace it before the caller goes on: `replaced` says to open again.
  async function open(room) {
    if (!room.session) {
      const session = room.session = {}
      room.stopped = false
      session.ready = start(room, session)
      session.ready.catch(error => failed(room, session, error))
    }
    const { session } = room
    try { await session.ready } catch (error) { throw refuse(409, error.message, view(room)) }
    if (room.session !== session && !session.replaced) throw refuse(409, 'The room was closed.', view(room))
    return session
  }

  // A room that is not open has only what waits outside the engine.
  const closed = id => ({ state: flags.rights.has(id) ? 'question' : 'idle', status: '' })
  const view = ({ state, status }) => ({ state, status })

  function forward(room, session, frame) {
    const done = Promise.resolve(session.engine.receive(frame))
    done.catch(error => failed(room, session, error))
    frames.add(done)
    return done
  }

  // A turn or a run works, or a message is on its way to start one.
  const works = (room, session) => room.turn || room.locked || Boolean(session.taken)

  // Whether the engine took the message: it opens a turn with `start`, keeps it with `waiting` or hands it
  // to the working session with `passed`, or returns without any of them.
  async function deliver(room, session, frame) {
    session.notice = null
    const taken = await new Promise(resolve => {
      session.taken = () => resolve(true)
      forward(room, session, frame).then(() => resolve(false), () => resolve(false))
    })
    session.taken = null
    return taken ? { ok: true, ...view(room) } : { ok: false, state: room.state, status: session.notice ?? room.status }
  }

  return {
    async list() {
      return (await projects()).map(({ id, name }) => ({ id, name, ...view(rooms.get(id) ?? closed(id)) }))
    },
    state: id => (rooms.get(id) ?? closed(id)).state,
    async send(id, text) {
      const room = await roomOf(id)
      if (room.state !== 'idle') return { ok: false, ...view(room) }
      let session
      do session = await open(room)
      while (session.replaced)
      // Opening can stop the room or show a question. A run that still works shows when the engine refuses.
      if (room.state !== 'idle' || works(room, session)) return { ok: false, ...view(room) }
      return deliver(room, session, { type: 'send', text })
    },
    async receive(id, frame) {
      if (!CLIENT_FRAMES.has(frame?.type)) throw refuse(400, 'The room does not take this frame.')
      const room = await roomOf(id)
      let session
      do session = await open(room)
      while (session.replaced)
      // A working room answers at once: the engine keeps the message waiting or starts its turn (ARCH-13).
      if (frame.type === 'send' && !works(room, session)) {
        const { ok, ...now } = await deliver(room, session, frame)
        if (!ok) throw refuse(409, 'The room did not take the message.', now)
        return now
      }
      if (room.turn && ['interrupt', 'stopRun'].includes(frame.type)) room.interrupted = true
      // A decision runs a whole turn. Its frames report the result.
      forward(room, session, frame)
      return view(room)
    },
    // Puts the room on a new, empty conversation. The earlier one stays in the store (HYPER-27).
    // One that a trusted device starts ends the room's external mark. One from an external session sets it (HYPER-33).
    async newConversation(id, { external = false } = {}) {
      const room = await roomOf(id)
      let session
      do {
        // A room that cannot open does not work: a new conversation is the way out of it.
        session = await open(room).catch(() => null)
        // The first state of a run follows the opening, or the turn that started the run. This frame is answered after it.
        if (session && !works(room, session)) await forward(room, session, { type: 'runStatus' }).catch(() => {})
        if (rooms.get(id) !== room) throw refuse(404, 'There is no such room.')
      } while (room.session && room.session !== session)
      if (room.session && works(room, session)) {
        const now = view(room), t = translator(await readUiLanguage())
        throw refuse(409, t('The room is working. Start a new conversation when it is done.', '작업방이 작업 중입니다. 작업이 끝난 뒤 새 대화를 시작하세요.'), now)
      }
      // Marked before the change and cleared after it, so a failure in between leaves the mark on.
      if (external) context.services.rights?.markExternal(id)
      if (session) session.replaced = true
      drop(room)
      Object.assign(room, { stopped: false, status: '' })
      remember(id, randomUUID())
      // The frames an opening engine sends first. The next message opens it.
      for (const frame of [room.ready, { type: 'history', messages: [] }]) journal.append(`room:${id}`, 'frame', frame)
      settle(room)
      if (!external) context.services.rights?.clearExternal(id)
    },
    // The model the owner chose for the room's coordinator (HYPER-38): { tool, model, models }.
    model: async id => ownerModels.state(id, await toolNow(id)),
    chooseModel: async (id, body) => ownerModels.choose(id, await toolNow(id), body),
    // The room's engine went on with another account of its tool.
    routed(id, account) {
      const session = rooms.get(id)?.session
      if (session) session.account = account
    },
    // Whether something of this name waits for the owner in the room. It opens no engine.
    async flag(id, name, on) {
      flags[name][on ? 'add' : 'delete'](id)
      try { settle(await roomOf(id)) } catch (error) {
        // The project is not registered now. The flag counts when it is again.
        if (error.statusCode !== 404) throw error
      }
    },
    // A line in the room from the server itself. It opens no engine.
    tell(id, text) { journal.append(`room:${id}`, 'frame', { type: 'notice', text }) },
    async report(id, name) {
      if (!/^[^/\\\x00-\x1f\x7f]+\.md$/u.test(name) || name.includes('..')) throw refuse(400, 'The report name is not valid.')
      const { root } = await projectOf(id)
      const text = await readReport(root, name, fs.promises).catch(async error => {
        const users = error.code === 'EACCES' ? await access() : null
        if (!users) throw error
        return users.invoke('./hyper-rooms.mjs', 'readReport', root, name)
      })
      return { name, text }
    },
    // The engine watches a run it finds stored, so its end is noticed without a visit. No model is called.
    // It stores the run while the turn still works. The frames show a run only after the turn.
    async resume() {
      await Promise.all((await projects()).map(async ({ id, root }) => {
        const conversation = conversations.get(id)
        if (!conversation) return
        const chat = await openConversation(root, conversation)
        if (!await chat.runs(chat.id)) return
        const room = await roomOf(id)
        if (!disposed) await open(room)
      }).map(done => done.catch(() => { /* A room that fails to open says so on its own stream. */ })))
    },
    // The id of the project whose session holds this token, or undefined.
    projectOfToken(token) {
      const given = digest(token)
      return [...digests].find(([, known]) => known.some(hex => timingSafeEqual(Buffer.from(hex, 'hex'), given)))?.[0]
    },
    // The project is removed, so its tokens, model choice, grants and open requests end too.
    async close(id) {
      const room = rooms.get(id)
      rooms.delete(id)
      if (room) drop(room)
      endTokens(id)
      ownerModels.forget(id)
      await context.services.rights?.forget(id)
      // Ending a waiting request looks the still listed project up again.
      rooms.delete(id)
    },
    async dispose() {
      disposed = true
      for (const room of rooms.values()) drop(room)
      rooms.clear()
      await frames.ended(STOP_MS)
    },
  }
}

export function routes(context, service) {
  const { rooms, roomFrame, newRoomConversation, roomModel, chooseRoomModel, report } = CONTRACT.routes
  return [
    { ...rooms, handler: () => service.list() },
    { ...roomFrame, handler: ({ params, body }) => service.receive(params.id, body) },
    { ...newRoomConversation, handler: ({ params }) => service.newConversation(params.id) },
    { ...roomModel, handler: ({ params }) => service.model(params.id) },
    { ...chooseRoomModel, handler: ({ params, body }) => service.chooseModel(params.id, body) },
    { ...report, handler: ({ params }) => service.report(params.id, params.name) },
  ]
}
