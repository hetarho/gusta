// What an external session may call and receive (HYPER-32, ARCH-22). Pure: the external listener applies it.
// Everything is an allow-list. A route, frame, field, command, stream or kind that is not named here is refused,
// so one that is added elsewhere stays closed until this module names it.
import { WRITTEN } from './conversations.mjs'
import { CONTRACT } from './hyper-contract.mjs'

/**
 * @typedef {{id: string, projects: Set<string>, lobby: boolean}} Grant what `authenticate` of the external service answers
 * @typedef {object} Entry
 * @property {string} name the key in CONTRACT.routes, or the type of a frame
 * @property {boolean} action the owner acted, so the session's idle time starts again
 * @property {boolean} marks the room is marked external (HYPER-33)
 * @property {{[name: string]: string}} [params] of a route: its URL-decoded `:name` segments. `id` is a room in scope.
 * @property {boolean} [frame] of a route: its body is a frame, and `allowFrame` decides it, its `action` and its `marks`
 */

const quiet = { action: false, marks: false }
const acts = { action: true, marks: false }
const commands = { action: true, marks: true }

// `/api/rooms/:id…` routes need the room in scope, and `lobby` ones a session issued with the lobby readable. `answer`
// reduces what the handler returned. null: there is no such thing for the session.
const ROUTES = {
  events: quiet,
  theme: { ...quiet, answer: now => pick(now, ['theme']) },
  rooms: { ...quiet, answer: (rooms, grant) => rooms.filter(({ id }) => inScope(grant, id)).map(room) },
  roomFrame: { ...quiet, frame: true, answer: now => pick(now, ['state', 'status']) },
  newRoomConversation: { ...commands, answer: record => conversation(record) },
  roomConversations: { ...quiet, answer: list => conversationList(list) },
  roomConversation: { ...quiet, answer: page => conversationPage(page) },
  roomProgress: { ...quiet, answer: (progress, grant, readable) => roomProgress(progress, readable) },
  roomExhibits: { ...quiet, answer: exhibits => roomExhibits(exhibits) },
  roomReports: { ...quiet, answer: page => ({ reports: page.reports.map(row => pick(row, ['name', 'title', 'at', 'summary'])), next: page.next }) },
  lobbyConversations: { ...quiet, lobby: true, answer: list => openOnly(conversationList(list)) },
  lobbyConversation: { ...quiet, lobby: true, answer: page => page.conversation.open ? conversationPage(page) : null },
  report: { ...acts, answer: report => pick(report, ['name', 'text']) },
  notices: { ...quiet, answer: (events, grant) => events.filter(({ kind }) => kind === 'notice').map(event => filterEvent(event, grant)).filter(Boolean) },
  previews: { ...quiet, answer: (previews, grant) => previews.filter(({ project }) => inScope(grant, project)).map(preview) },
  rights: { ...quiet, answer: ({ requests }, grant) => ({
    requests: requests.filter(({ project, state }) => state === 'waiting' && inScope(grant, project)).map(rightsRequest),
  }) },
  // The publish cards, ended ones too (HYPER-48). Their answer route is not named.
  liveRequests: { ...quiet, answer: ({ requests }, grant) => ({ requests: requests.filter(({ project }) => inScope(grant, project)).map(liveRequest) }) },
}

// The external listener's own routes, by their key in CONTRACT.externalRoutes. `session: false`: the route is answered
// without a session. A reconnect request is one of those: its mark alone is asked, and it never renews a session.
const OWN = {
  session: { ...quiet, session: false },
  enter: { ...quiet, session: false },
  reconnect: { ...quiet, session: false },
  logout: { ...quiet, session: false }, // also ends a request that waits, and a right to reconnect
  touch: { ...acts, session: true },
}

// Client frame → the fields it may carry besides `type` and `conversation`. Another field, such as an access mode,
// refuses the frame.
const FRAMES = {
  send: { ...commands, fields: ['text', 'images'] },
  attach: { ...commands, fields: ['index', 'mediaType', 'data'] },
  decision: { ...commands, fields: ['id', 'approve'] },
  interrupt: { ...acts, fields: [] },
  stopRun: { ...acts, fields: [] },
  runStatus: { ...quiet, fields: [] },
  dismissRun: { ...acts, fields: [] },
  withdraw: { ...acts, fields: ['id'] },
}
// The Chat commands of a message. `/config` and `/agents` are not named: they print the server's settings and tools.
// Neither is `/clear`: it deletes a conversation, and an external session reaches the past ones too.
const COMMANDS = new Set(['/gusta-yammy', '/reply', '/stop', '/cancel', '/choices', '/board', '/status', '/monitor', '/share', '/help', '/usage'])
// The proposals of src/chat-actions.mjs: an answer to a worker's question and the stop of a plan's run.
const PROPOSALS = new Set(['reply', 'stop'])

// Engine frame → the fields shown. Accounts, tools, models, access modes and settings are left out.
const SHOWN = {
  ready: ['images', 'waiting'],
  history: ['messages', 'updated'],
  start: ['text', 'speaker'],
  waiting: ['id', 'text', 'withdrawn', 'delivered'],
  passed: ['id', 'text', 'read', 'returned', WRITTEN],
  progress: ['text', 'activity'],
  answered: ['text', 'at'],
  plan: ['snapshot'],
  answer: ['text', 'choices', 'error', 'stopped', 'approval', WRITTEN, 'parts'],
  questions: ['questions'],
  run: ['state', 'status', 'unreadable', 'stopFailed', 'stopReason', 'summary'],
  notice: ['text'],
  fatal: ['text'],
}
const NOTICES = new Set(['done', 'question', 'stopped', 'preview-failed', 'rights', 'publish-request', 'publish-failed', 'keeps-ending'])

const ROOM = 'room:'
const named = (table, name) => typeof name === 'string' && Object.hasOwn(table, name) ? table[name] : null
const inScope = (grant, id) => typeof id === 'string' && grant.projects.has(id)
const pick = (value, fields) => Object.fromEntries(fields.filter(field => value?.[field] !== undefined).map(field => [field, value[field]]))

const room = value => ({
  ...pick(value, ['id', 'name', 'state', 'status']),
  ...(value?.kit !== undefined && { kit: value.kit && pick(value.kit, ['state', 'installed', 'server']) }),
  // As `kit`: the list has them, the `rooms` event does not.
  ...pick(value, ['lastChat', 'result']),
})
const preview = value => pick(value, ['id', 'project', 'kind', 'name', 'url', 'openedAt', 'lastSeenAt'])
// Without the owner's answer, their words and the administrator's result.
const rightsRequest = value => pick(value, ['id', 'project', 'kind', 'reason', 'at', 'state', 'conversation'])
// Without the build and serve commands, which only a trusted device reads.
const liveRequest = value => pick(value, ['id', 'project', 'conversation', 'commit', 'subject', 'ahead', 'at', 'state', 'reason'])
const conversation = value => pick(value, ['id', 'title', 'state', 'status', 'open', 'at', 'result', 'removed'])
// Only the named fields of a topic and of an option.
function roomExhibits(value) {
  const view = ({ waiting, past }) => ({
    waiting: waiting.map(topic => ({ ...pick(topic, ['slug', 'title', 'day', 'conversation']),
      options: topic.options.map(option => pick(option, ['name', 'address', 'title', 'approach', 'strengths', 'weaknesses', 'recommended'])) })),
    past: past.map(topic => pick(topic, ['slug', 'title', 'day', 'chosen', 'dropped', 'showcase'])),
  })
  return { sketch: view(value.sketch), showcase: view(value.showcase) }
}

function roomProgress(value, readable = new Set()) {
  const waiting = value.waiting
  const questions = waiting.questions.filter(row => readable.has(row.conversation))
    .map(row => pick(row, ['conversation', 'title', 'status', 'at', 'count', 'work']))
  const rights = waiting.rights.filter(row => readable.has(row.conversation))
    .map(row => pick(row, ['id', 'conversation', 'kind', 'reason', 'at']))
  const entry = row => ({ ...pick(row, ['id', 'date', 'text']), refs: row.refs.filter(ref => typeof ref === 'string') })
  const parked = waiting.parked.map(entry), count = questions.length + rights.length + parked.length
  const task = row => pick(row, ['id', 'title'])
  // An older production server, asked by a development one, answers without these.
  const added = value.proposals !== undefined
  const entries = added && waiting.entries.map(entry), proposals = added && value.proposals.map(row => pick(row, ['kind', 'id', 'title']))
  return {
    ...pick(value, ['at']),
    ...(added && { holding: count + entries.length + proposals.length, proposals, inbox: pick(value.inbox, ['decided', 'suggest']) }),
    waiting: { count, questions, rights, parked, ...(added && { entries }) },
    running: { ...pick(value.running, ['count']), sessions: value.running.sessions.map(row => ({
      ...pick(row, ['kind', 'tag', 'task', 'question', 'tool', 'model', 'startedAt', 'seenAt']),
      ...(typeof row.account === 'string' || row.account === null ? { account: row.account } : {}),
    })) },
    tasks: { ...pick(value.tasks, ['count']), working: value.tasks.working.map(task), done: value.tasks.done.map(task), left: value.tasks.left.map(task),
      ...(added && { ready: value.tasks.ready.map(task), blocked: value.tasks.blocked.map(row => pick(row, ['id', 'title', 'tasks', 'entries', 'session', 'marked', 'reason'])) }) },
    landing: { ...pick(value.landing, ['count', 'running', 'tag']), holds: value.landing.holds.map(row => pick(row, ['reason', 'tag', 'detail'])) },
  }
}
const conversationList = ({ conversations, next, last, at }) => ({
  conversations: conversations.map(conversation), next, last, at,
})
function openOnly({ conversations, last, at }) {
  const open = conversations.filter(entry => entry.open)
  return { conversations: open, next: null, last: open.some(({ id }) => id === last) ? last : null, at }
}
// A saved turn names its tool, which is left out as in the frames.
const turn = value => pick(value, ['id', 'at', 'request', 'answer', 'ended', WRITTEN, 'parts', 'told'])
function conversationPage(page) {
  const { id } = page.conversation
  const frames = events => events.flatMap(event => {
    const data = event.kind === 'frame' && shownFrame(event.data)
    // An event of an earlier version names no conversation. The page knows it.
    return data ? [{ id: event.id, at: event.at, stream: event.stream, kind: event.kind, data, conversation: id }] : []
  })
  return {
    conversation: conversation(page.conversation), turns: page.turns.map(turn), ...pick(page, ['told']), next: page.next, at: page.at,
    standing: frames(page.standing), frames: frames(page.frames),
  }
}

function paramsOf(pattern, pathname) {
  const names = pattern.split('/'), parts = pathname.split('/')
  if (names.length !== parts.length) return null
  const params = {}
  for (const [index, name] of names.entries()) {
    if (!name.startsWith(':')) {
      if (name !== parts[index]) return null
      continue
    }
    try { params[name.slice(1)] = decodeURIComponent(parts[index]) } catch { return null }
    if (!params[name.slice(1)]) return null
  }
  return params
}

/** @returns {Entry | null} null refuses: the route is not named here, its room is out of scope or the lobby is not readable */
export function allowRoute(method, pathname, grant) {
  for (const [name, { action, marks, frame = false, lobby = false }] of Object.entries(ROUTES)) {
    const route = CONTRACT.routes[name]
    const params = route.method === method && paramsOf(route.path, pathname)
    if (!params) continue
    return 'id' in params && !inScope(grant, params.id) || lobby && !grant.lobby ? null : { name, action, marks, frame, params }
  }
  return null
}

/** @returns {{name: string, action: boolean, session: boolean} | null} null: the listener has no such route of its own */
export function allowOwn(method, pathname) {
  for (const [name, { action, session }] of Object.entries(OWN)) {
    const route = CONTRACT.externalRoutes[name]
    if (route.method === method && route.path === pathname) return { name, action, session }
  }
  return null
}

/**
 * @param {any} body what the client sent to `roomFrame`. The caller has found its `conversation` in the room.
 * @param {{id: string, action: string} | null} [proposal] the `approval` of the conversation's last `answer` frame. A decision
 *   frame says only yes or no to an id, so without the proposal it is refused.
 * @returns {Entry | null} null refuses
 */
export function allowFrame(body, proposal = null) {
  const entry = named(FRAMES, body?.type)
  if (!entry || !Object.keys(body).every(field => ['type', 'conversation'].includes(field) || entry.fields.includes(field))) return null
  if (body.conversation !== undefined && typeof body.conversation !== 'string') return null
  if (body.type === 'send' && !sendable(body.text)) return null
  if (body.type === 'decision' && !decidable(body, proposal)) return null
  return { name: body.type, action: entry.action, marks: entry.marks }
}

function sendable(text) {
  if (typeof text !== 'string') return false
  const [first] = text.trim().split(/\s/, 1)
  return !first.startsWith('/') || COMMANDS.has(first)
}

function decidable({ id, approve }, proposal) {
  if (typeof id !== 'string' || typeof approve !== 'boolean') return false
  // The client's way to drop the images of an unfinished send. No proposal has an empty id, so it decides nothing.
  if (!id) return !approve
  return proposal?.id === id && PROPOSALS.has(proposal.action)
}

// Reduces the answer of an allowed route. It throws for a route without a filter, so its answer is never sent whole.
export function filterAnswer(name, value, grant, readable) {
  const answer = named(ROUTES, name)?.answer
  if (!answer) throw new Error(`The external allow-list has no filter for the answer of ${name}.`)
  return answer(value, grant, readable)
}

/**
 * @param {import('./hyper-contract.mjs').HyperEvent} event replayed or live
 * @param {Set<string>} [openLobby] the ids of the lobby conversations that are tabs now. Another one gives nothing.
 * @returns {import('./hyper-contract.mjs').HyperEvent | null} the event with the data an external session may read
 */
export function filterEvent(event, grant, openLobby = new Set()) {
  const data = eventData(event, grant, openLobby)
  return data && { id: event.id, at: event.at, stream: event.stream, kind: event.kind, data, ...pick(event, ['conversation']) }
}

function eventData({ stream, kind, data, conversation: id }, grant, openLobby) {
  if (stream.startsWith(ROOM)) {
    if (!inScope(grant, stream.slice(ROOM.length))) return null
    if (kind === 'frame') return shownFrame(data)
    if (kind === 'conversations') return conversation(data)
    if (kind === 'publish') return liveRequest(data)
    return kind === 'rights' ? rightsRequest(data) : null
  }
  if (stream !== 'lobby' && stream !== 'system') return null
  // An event without a room says only that the list of projects changed, which can be one out of scope.
  if (kind === 'rooms') return inScope(grant, data?.id) ? room(data) : null
  if (stream === 'system') {
    if (kind === 'theme') return typeof data?.theme === 'string' ? pick(data, ['theme']) : null
    return kind === 'previews' ? previewChange(data, grant) : null
  }
  if (kind === 'frame') return grant.lobby && openLobby.has(id) ? shownFrame(data) : null
  if (kind === 'conversations') return grant.lobby && openLobby.has(data?.id) ? conversation(data) : null
  return kind === 'notice' ? notice(data, grant) : null
}

function shownFrame(frame) {
  // The engine marks a frame whose text names a setting, such as the model.
  if (frame?.private) return null
  const fields = named(SHOWN, frame?.type)
  if (!fields) return null
  const shown = { type: frame.type, ...pick(frame, fields) }
  // A plan can carry the coordinator's suggestion to change a setting.
  if (shown.snapshot) shown.snapshot = pick(shown.snapshot, ['plan', 'work', 'check'])
  return shown
}

function notice(data, grant) {
  if (!NOTICES.has(data?.kind) || !inScope(grant, data.project?.id)) return null
  return {
    ...pick(data, ['kind', 'summary', 'at']),
    project: pick(data.project, ['id', 'name']),
    links: pick(data.links, ['room', 'report', 'previews']),
    ...(data.conversation && { conversation: pick(data.conversation, ['id', 'title']) }),
  }
}

function previewChange(data, grant) {
  const { opened, closed, failed } = data ?? {}
  if (inScope(grant, opened?.project)) return { opened: preview(opened) }
  if (inScope(grant, closed?.project)) return { closed: pick(closed, ['id', 'project', 'kind', 'name', 'reason']) }
  if (inScope(grant, failed?.project)) return { failed: pick(failed, ['project', 'name', 'reason']) }
  return null
}

/**
 * The journal streams of a session, for a replay and for live events. Each event still goes through `filterEvent`.
 * @param {string} [requested] the comma-separated `streams` of the query. It narrows the answer and never widens it.
 */
export function streamsFor(grant, requested) {
  const streams = ['lobby', 'system', ...[...grant.projects].map(id => ROOM + id)]
  if (requested === undefined || requested === null) return streams
  const wanted = new Set(requested.split(','))
  return streams.filter(stream => wanted.has(stream))
}
