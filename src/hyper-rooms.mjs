// One room per project: the Chat engine of the project, its frames in the journal and the state they imply.
import nodeFs from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { policyFromSettings } from './agent-policy.mjs'
import { editorChat } from './editor-chat.mjs'
import { CONTRACT, hyperStateDir, projectId } from './hyper-contract.mjs'
import { installSkills } from './installer.mjs'
import { coordinatorSkill } from './orchestrator.mjs'
import { registeredProjects } from './project-registry.mjs'
import { AGENT_TOOLS, PROVIDERS } from './providers.mjs'
import { readSettings } from './settings.mjs'
import { readUiLanguage } from './ui-language.mjs'

const CLIENT_FRAMES = new Set(['send', 'attach', 'decision', 'interrupt', 'stopRun', 'runStatus', 'language', 'setup', 'saveSetup', 'models'])
const STATUS_CHARS = 200

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// Progress carries the text so far, so its last line is the newest.
function progressLine(text) {
  const line = String(text ?? '').split(/\r?\n/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  return line.length > STATUS_CHARS ? line.slice(0, STATUS_CHARS - 1) + '…' : line
}
// Only the fields the engine put in the band (ARCH-13).
function runLine({ status, summary }) {
  if (summary) return `saved ${summary.saved?.length ?? 0} · held ${summary.held?.length ?? 0}`
  return status ? [status.step, `saved ${status.saved ?? 0}`, `held ${status.held ?? 0}`].filter(Boolean).join(' · ') : ''
}

export function create(context) {
  const { env, journal, deps } = context
  const openChat = deps.editorChat ?? editorChat
  const install = deps.installSkills ?? installSkills
  const fs = deps.fs ?? nodeFs
  const rooms = new Map()
  // Project id → the room's conversation. A run's lock belongs to its conversation, and the engine's own
  // choice after a restart, the newest one, can be another client's.
  const file = path.join(hyperStateDir(env), 'rooms.json')
  const conversations = new Map(Object.entries(load()))

  // A missing or damaged file only loses the choice of conversation.
  function load() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {} } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return {}
      throw error
    }
  }

  function remember(id, conversation) {
    if (!conversation || conversations.get(id) === conversation) return
    conversations.set(id, conversation)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(conversations)) + '\n', { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    } catch (error) { process.emitWarning(`The hyper orchestrator cannot write ${file}: ${error.code}`) }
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

  async function roomOf(id) {
    const project = rooms.has(id) ? null : (await projects()).find(entry => entry.id === id)
    // Another request can have made the room during the lookup.
    if (rooms.has(id)) return rooms.get(id)
    if (!project) throw refuse(404, 'There is no such room.')
    const room = { project, state: 'idle', status: '', turn: false, locked: false, approval: false, questions: false, seen: false, session: null }
    rooms.set(id, room)
    return room
  }

  function settle(room, state = room.locked ? 'locked' : (room.approval || room.questions) && !room.seen ? 'question' : room.turn ? 'working' : 'idle') {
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
    journal.append(`room:${room.project.id}`, 'frame', frame)
    switch (frame.type) {
      case 'ready':
        remember(room.project.id, frame.conversation)
        break
      case 'start':
        room.turn = true
        room.approval = false
        // Open questions wait behind the new turn and count again after it.
        room.seen = true
        session.started?.()
        break
      case 'answer':
        room.turn = false
        room.approval = Boolean(frame.approval)
        room.seen = false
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
        return settle(room, 'stopped')
    }
    settle(room)
  }

  const failed = (room, session, error) => onFrame(room, session, { type: 'fatal', text: String(error?.message ?? error).slice(0, 1000) })

  async function start(room, session) {
    const { root } = room.project
    const { settings, values } = await readSettings({ root })
    // Without an explicit tool the engine opens read-only.
    const provider = AGENT_TOOLS.includes(values.orchestrator) ? values.orchestrator : policyFromSettings(settings).tools[0]
    if (!(await coordinatorSkill(root, provider)).skill) {
      await install({ targetRoot: root, agents: [PROVIDERS[provider].layout ?? provider] })
    }
    const { GUSTA_ORCHESTRATOR, GUSTA_VIBE_UNIT, GUSTA_ROLE, ...rest } = env
    session.engine = await openChat({
      targetRoot: root, env: { ...rest, GUSTA_HYPER: '1' }, provider, access: values['permission-mode'],
      language: await readUiLanguage(), conversation: conversations.get(room.project.id), emit: frame => onFrame(room, session, frame),
    })
    // The room was closed meanwhile.
    if (room.session !== session) session.engine.dispose()
    else settle(room)
  }

  // Resolves to the room's live session. Callers that arrive during the start share it.
  async function open(room) {
    if (!room.session) {
      const session = room.session = {}
      session.ready = start(room, session)
      session.ready.catch(error => failed(room, session, error))
    }
    const { session } = room
    try { await session.ready } catch (error) { throw refuse(409, error.message, view(room)) }
    if (room.session !== session) throw refuse(409, 'The room was closed.', view(room))
    return session
  }

  const view = ({ state, status }) => ({ state, status })

  function forward(room, session, frame) {
    const done = Promise.resolve(session.engine.receive(frame))
    done.catch(error => failed(room, session, error))
    return done
  }

  // Whether the engine took the message. It opens a turn with `start`, or returns without one.
  async function deliver(room, frame) {
    const session = await open(room)
    if (room.turn || room.locked || session.started) return { ok: false, ...view(room) }
    session.notice = null
    const taken = await new Promise(resolve => {
      session.started = () => resolve(true)
      forward(room, session, frame).then(() => resolve(false), () => resolve(false))
    })
    session.started = null
    return taken ? { ok: true, ...view(room) } : { ok: false, state: room.state, status: session.notice ?? room.status }
  }

  return {
    async list() {
      return (await projects()).map(({ id, name }) => ({ id, name, ...view(rooms.get(id) ?? { state: 'idle', status: '' }) }))
    },
    state: id => rooms.get(id)?.state ?? 'idle',
    async send(id, text) {
      const room = await roomOf(id)
      if (room.state === 'idle') await open(room)
      // Opening can stop the room or show a question. A run that still works shows when the engine refuses.
      if (room.state !== 'idle') return { ok: false, ...view(room) }
      return deliver(room, { type: 'send', text })
    },
    async receive(id, frame) {
      if (!CLIENT_FRAMES.has(frame?.type)) throw refuse(400, 'The room does not take this frame.')
      const room = await roomOf(id)
      if (frame.type === 'send') {
        const { ok, ...now } = await deliver(room, frame)
        if (!ok) throw refuse(409, 'The room did not take the message.', now)
        return now
      }
      // A decision runs a whole turn. Its frames report the result.
      forward(room, await open(room), frame)
      return view(room)
    },
    async close(id) {
      const room = rooms.get(id)
      rooms.delete(id)
      if (room) drop(room)
    },
    dispose() {
      for (const room of rooms.values()) drop(room)
      rooms.clear()
    },
  }
}

export function routes(context, service) {
  const { rooms, roomFrame } = CONTRACT.routes
  return [
    { ...rooms, handler: () => service.list() },
    { ...roomFrame, handler: ({ params, body }) => service.receive(params.id, body) },
  ]
}
