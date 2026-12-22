// One room per project: the Chat engine of the project, its frames in the journal and the state they imply.
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { policyFromSettings } from './agent-policy.mjs'
import { editorChat } from './editor-chat.mjs'
import { CONTRACT, projectId } from './hyper-contract.mjs'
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
  const rooms = new Map()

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
    const room = { project, state: 'idle', status: '', turn: false, locked: false, asking: false, questions: false, session: null }
    rooms.set(id, room)
    return room
  }

  function settle(room, state = room.locked ? 'locked' : room.asking ? 'question' : room.turn ? 'working' : 'idle') {
    if (state === room.state) return
    room.state = state
    const { id, name } = room.project
    journal.append('lobby', 'rooms', { id, name, state, status: room.status })
  }

  function drop(room) {
    const { session } = room
    room.session = null
    Object.assign(room, { turn: false, locked: false, asking: false, questions: false })
    session?.engine?.dispose()
  }

  function onFrame(room, session, frame) {
    if (room.session !== session) return
    journal.append(`room:${room.project.id}`, 'frame', frame)
    switch (frame.type) {
      case 'ready':
        room.conversation = frame.conversation
        break
      case 'start':
        room.turn = true
        room.asking = false
        session.started?.()
        break
      case 'answer':
        room.turn = false
        room.asking = Boolean(frame.approval) || room.questions
        break
      case 'questions':
        // null: the questions that were open are answered.
        room.questions = Boolean(frame.questions)
        room.asking = room.questions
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
      language: await readUiLanguage(), conversation: room.conversation, emit: frame => onFrame(room, session, frame),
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
      // Opening can show a run that still works or a question that waits.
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
