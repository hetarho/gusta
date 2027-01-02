// What an external session may call and receive (WEB-32, ARCH-22). Pure: the external listener applies it.
// Everything is an allow-list. A route, frame, field, command, stream or kind that is not named here is refused,
// so one that is added elsewhere stays closed until this module names it.
import { WRITTEN } from './conversations.mjs'
import { AGENT_TOOLS, toolLabel } from './providers.mjs'
import { CONTRACT } from './web-contract.mjs'

/**
 * @typedef {{id: string, projects: Set<string>, lobby: boolean}} Grant what `authenticate` of the external service answers
 * @typedef {object} Entry
 * @property {string} name the key in CONTRACT.routes, or the type of a frame
 * @property {boolean} action the owner acted, so the session's idle time starts again
 * @property {boolean} marks the room is marked external (WEB-33)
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
  // `yammy` is there when the message started a run (WEB-28).
  roomFrame: { ...quiet, frame: true, answer: now => ({ ...roomNow(now), ...(now?.proposalTalk === true && { proposalTalk: true }) }) },
  startYammy: { ...commands, answer: page => conversationPage(page) },
  stopYammy: { ...acts, answer: now => roomNow(now) },
  // Reading, stopping, going on and taking over (WEB-68). The start, the approval, another idea, more and
  // putting away are a trusted device's and are not named.
  // Each act marks the room by itself: it has no frame that the room would mark.
  roomOmakase: { ...quiet, answer: record => omakaseRecord(record) },
  omakasePicture: { ...quiet, answer: picture => picture },
  stopOmakase: { ...acts, answer: record => omakaseRecord(record) },
  goOnOmakase: { ...acts, answer: record => omakaseRecord(record) },
  takeOmakase: { ...acts, answer: record => omakaseRecord(record) },
  newRoomConversation: { ...commands, answer: record => conversation(record) },
  roomConversations: { ...quiet, answer: list => conversationList(list) },
  roomConversation: { ...quiet, answer: page => conversationPage(page) },
  roomProgress: { ...quiet, answer: progress => roomProgress(progress) },
  roomWork: { ...quiet, answer: work => roomWork(work) },
  roomExhibits: { ...quiet, answer: exhibits => roomExhibits(exhibits) },
  roomReleases: { ...quiet, answer: releases => roomReleases(releases) },
  lobbyConversations: { ...quiet, lobby: true, answer: list => openOnly(conversationList(list)) },
  lobbyConversation: { ...quiet, lobby: true, answer: page => page.conversation.open ? conversationPage(page) : null },
  notices: { ...quiet, answer: (events, grant) => events.filter(({ kind }) => kind === 'notice').map(event => filterEvent(event, grant)).filter(Boolean) },
  previews: { ...quiet, answer: (previews, grant) => previews.filter(({ project }) => inScope(grant, project)).map(preview) },
  rights: { ...quiet, answer: ({ requests }, grant) => ({
    requests: requests.filter(({ project, state }) => state === 'waiting' && inScope(grant, project)).map(rightsRequest),
  }) },
  // The publish cards, ended ones too (WEB-48). Their answer route is not named.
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

// Engine frame → the fields shown. Accounts, tools, models, access modes, settings and the card of a learned default
// (`learned`, WEB-56) are left out: its routes `roomDefaults` and `changeRoomDefault` are not named above either.
// So is the lifetime of the prompt cache (`cache`, WEB-65).
const SHOWN = {
  ready: ['images', 'waiting'],
  history: ['messages', 'updated'],
  start: ['text', 'speaker', 'author', 'advice'],
  waiting: ['id', 'text', 'withdrawn', 'delivered', 'author'],
  passed: ['id', 'text', 'author', 'read', 'returned', WRITTEN, 'advice'],
  progress: ['text', 'activity'],
  answered: ['text', 'at'],
  plan: ['snapshot'],
  answer: ['text', 'choices', 'several', 'error', 'stopped', 'approval', WRITTEN, 'parts'],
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

// The Yammy run that works in a room with its proposals, or null. An older production server names no proposals.
const yammyRun = value => ({ ...pick(value, ['conversation', 'deadline', 'step', 'focus']), 
  ...(value.proposals && { proposals: value.proposals.map(proposal => pick(proposal, ['conversation', 'number', 'title', 'state'])) }) })
// An omakase project that works in a room beside its run, or null.
const omakaseRoom = value => pick(value, ['step', 'landed', 'planned', 'deadline', 'state', 'named', 'waitUntil', 'conversation'])
const run = value => ({ ...(value?.yammy !== undefined && { yammy: value.yammy && yammyRun(value.yammy) }), ...(value?.omakase !== undefined && { omakase: value.omakase && omakaseRoom(value.omakase) }) })
const omakaseReport = report => Object.fromEntries(['what', 'why', 'value', 'appeal', 'audience'].map(key => [key, pick(report[key], ['line', 'detail'])]))
// Its record without what tells the participants' tools, accounts, models and efforts (WEB-68). An event leaves out the text of
// messages that the client has.
function omakaseRecord(value) {
  const rows = (part, fields) => (Array.isArray(part) ? part : []).map(row => pick(row, fields))
  return {
    ...pick(value, ['state', 'step', 'deadline', 'hours', 'direction', 'cycle', 'waitUntil', 'orchestrator', 'conversation']),
    participants: rows(value.participants, ['id', 'replaces']),
    messages: (Array.isArray(value.messages) ? value.messages : []).map(message => ({ ...pick(message, ['id', 'round', 'participant', 'line', 'text', 'points', 'at']),
      ...(message.objections && { objections: rows(message.objections, ['idea', 'text']) }) })),
    ideas: rows(value.ideas, ['id', 'name', 'purpose', 'message', 'points', 'barred', 'withdrawn', 'rejected']).map(idea => ({ ...idea, ...(idea.rejected && { rejected: pick(idea.rejected, ['reason', 'message']) }) })),
    product: pick(value.product, ['name', 'purpose']),
    proposals: (Array.isArray(value.proposals) ? value.proposals : []).map(proposal => ({ ...pick(proposal, ['version', 'at', 'cycle', 'discussion', 'approvedAt']),
      ...(Array.isArray(proposal.questions) && {
        questions: rows(proposal.questions, ['question', 'mark', 'state', 'value', 'how', 'limits', 'judges', 'missed', 'change']),
        objection: proposal.objection ? pick(proposal.objection, ['text', 'answer']) : null,
        departure: proposal.departure ? pick(proposal.departure, ['what', 'why', 'better']) : null,
        beforeCore: proposal.beforeCore === true, canOpen: false,
      }),
      plan: { ...pick(proposal.plan, ['name', 'purpose', 'who', 'instead', 'better', 'without']), features: rows(proposal.plan?.features, ['title', 'want']) },
      changes: rows(proposal.changes, ['part', 'kind', 'text']), turnedDown: proposal.turnedDown ? pick(proposal.turnedDown, ['at', 'text']) : null })),
    // A writer is `owner` or the id of a participant.
    talk: rows(value.talk, ['id', 'at', 'cycle', 'discussion', 'by', 'text', 'answers', 'version']),
    answering: value.answering === true,
    features: rows(value.features, ['id', 'title', 'want', 'state', 'reason']),
    looks: (Array.isArray(value.looks) ? value.looks : []).map(look => ({ ...pick(look, ['id', 'feature', 'at', 'seen', 'state']),
      pictures: rows(look.pictures, ['path', 'width']), changes: rows(look.changes, ['kind', 'feature', 'reason', 'decision']) })),
    decisions: rows(value.decisions, ['id', 'at', 'about', 'choice', 'reason']),
    advice: rows(value.advice, ['id', 'at', 'text', 'readAt']),
    end: value.end && pick(value.end, ['reason', 'at']),
    ask: value.ask && { ...pick(value.ask, ['deployed', 'reason', 'address', 'purpose', 'landed', 'missing']), left: rows(value.ask.left, ['title', 'reason']),
      ...(value.ask.report && { report: omakaseReport(value.ask.report) }) },
  }
}
// In the conversation of an omakase discussion each message begins with its writer, such as "Claude (opus) · Ideas".
const WRITER = new RegExp(`^(?:${AGENT_TOOLS.map(toolLabel).join('|')})(?: \\([^()\\n]*\\))? · `, 'gm')
const unnamed = text => typeof text === 'string' ? text.replace(WRITER, '') : text
const roomNow = value => ({ ...pick(value, ['state', 'status']), ...run(value) })
const room = value => ({
  ...pick(value, ['id', 'name', 'state', 'status']),
  ...(value?.kit !== undefined && { kit: value.kit && pick(value.kit, ['state', 'installed', 'server']) }),
  // As `kit`: the list has them, the `rooms` event does not.
  ...pick(value, ['lastChat', 'result']),
  ...run(value),
})
const preview = value => pick(value, ['id', 'project', 'kind', 'name', 'url', 'openedAt', 'lastSeenAt'])
// Without the owner's answer, their words and the administrator's result.
const rightsRequest = value => pick(value, ['id', 'project', 'kind', 'reason', 'at', 'state', 'conversation'])
// Without the build and serve commands, which only a trusted device reads.
const liveRequest = value => pick(value, ['id', 'project', 'conversation', 'commit', 'subject', 'ahead', 'at', 'state', 'reason'])
const conversation = value => ({ ...pick(value, ['id', 'title', 'state', 'status', 'open', 'at', 'result', 'mark', 'removed']), ...(value?.title !== undefined && { title: unnamed(value.title) }) })
// Only the named fields of a topic, of an option and of an unsaved sketch. An older production server lists no unsaved one.
function roomExhibits(value) {
  const view = ({ waiting, past }) => ({
    waiting: waiting.map(topic => ({ ...pick(topic, ['slug', 'title', 'day', 'conversation', 'single', 'pick']),
      options: topic.options.map(option => pick(option, ['name', 'address', 'title', 'approach', 'strengths', 'weaknesses', 'recommended'])) })),
    past: past.map(topic => pick(topic, ['slug', 'title', 'day', 'chosen', 'dropped', 'showcase'])),
  })
  const unsaved = value.sketch.unsaved?.map(sketch => pick(sketch, ['slug', 'address', 'day', 'conversation']))
  return { sketch: { ...view(value.sketch), ...(unsaved && { unsaved }) }, showcase: view(value.showcase) }
}

// Only the named fields of the line, of a release and of an entry (WEB-55).
function roomReleases(value) {
  const name = release => release ? pick(release, ['name', 'date']) : null
  const entries = list => list.map(entry => pick(entry, ['task', 'text']))
  return {
    ...pick(value, ['record', 'next']), newest: name(value.newest), published: name(value.published), waiting: entries(value.waiting),
    releases: value.releases.map(release => ({ ...name(release), entries: entries(release.entries) })),
  }
}

// Without the tags of the runs (WEB-71).
const roomWork = value => ({ ...pick(value, ['at']),
  work: (Array.isArray(value.work) ? value.work : []).map(row => pick(row, ['conversation', 'title', 'finished', 'total', 'phase', 'startedAt'])) })

// Only the named fields. A part that an older production server, asked by a development one, leaves out is empty.
function roomProgress(value) {
  const rows = (part, fields) => (Array.isArray(part) ? part : []).map(row => pick(row, fields))
  // A count is a number, or null where the core gives none.
  const counted = (value, fields) => Object.fromEntries(Object.entries(pick(value, fields)).filter(([, count]) => count === null || typeof count === 'number'))
  const sessions = (Array.isArray(value.running?.sessions) ? value.running.sessions : []).map(row => {
    const { account, ...shown } = pick(row, ['kind', 'tag', 'task', 'question', 'tool', 'model', 'account', 'startedAt', 'seenAt'])
    return { ...shown, ...((typeof account === 'string' || account === null) && { account }), ...counted(row, ['reserved', 'finished']) }
  })
  const lanes = Array.isArray(value.lanes) && value.lanes.map(lane => ({
    ...pick(lane, ['lane']), ...counted(lane, ['free', 'ready']), tasks: rows(lane.tasks, ['id', 'title', 'state', 'tag']),
  }))
  return {
    ...pick(value, ['at']), ...counted(value, ['remaining', 'free', 'ready']),
    ...(lanes && { lanes }),
    proposals: rows(value.proposals, ['kind', 'id', 'title']).filter(({ kind }) => kind === 'yammy'),
    running: { count: sessions.length, sessions },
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
const turn = value => ({ ...pick(value, ['id', 'at', 'request', 'answer', 'ended', WRITTEN, 'parts', 'told']), request: unnamed(value.request),
  ...(Array.isArray(value.parts) && { parts: value.parts.map(part => ({ ...part, messages: part.messages?.map(unnamed) })) }) })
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

// What a refusal tells besides its message: the state of the room, for a Yammy run also the reason, and for one that does not
// start the conversation of the run at work.
const REFUSALS = { startYammy: ['reason', 'conversation'], stopYammy: ['state', 'status', 'reason'], stopOmakase: ['reason'], goOnOmakase: ['reason'], takeOmakase: ['reason'] }
export const filterRefusal = (name, data) => pick(data, named(REFUSALS, name) ?? ['state', 'status'])

// Reduces the answer of an allowed route. It throws for a route without a filter, so its answer is never sent whole.
export function filterAnswer(name, value, grant) {
  const answer = named(ROUTES, name)?.answer
  if (!answer) throw new Error(`The external allow-list has no filter for the answer of ${name}.`)
  return answer(value, grant)
}

/**
 * @param {import('./web-contract.mjs').ServerEvent} event replayed or live
 * @param {Set<string>} [openLobby] the ids of the lobby conversations that are tabs now. Another one gives nothing.
 * @param {boolean} [closing] this live event closes a tab that the session could read. Only that it closed is told.
 * @returns {import('./web-contract.mjs').ServerEvent | null} the event with the data an external session may read
 */
export function filterEvent(event, grant, openLobby = new Set(), closing = false) {
  const data = eventData(event, grant, openLobby, closing)
  return data && { id: event.id, at: event.at, stream: event.stream, kind: event.kind, data, ...pick(event, ['conversation']) }
}

function eventData({ stream, kind, data, conversation: id }, grant, openLobby, closing) {
  if (stream.startsWith(ROOM)) {
    if (!inScope(grant, stream.slice(ROOM.length))) return null
    if (kind === 'frame') return shownFrame(data)
    if (kind === 'conversations') return conversation(data)
    if (kind === 'publish') return liveRequest(data)
    if (kind === 'omakase') return omakaseRecord(data)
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
  if (kind === 'conversations') {
    if (!grant.lobby) return null
    if (closing) return { id: data.id, open: false }
    return openLobby.has(data?.id) ? conversation(data) : null
  }
  return kind === 'notice' ? notice(data, grant) : null
}

function shownFrame(frame) {
  // The engine marks a frame whose text names a setting, such as the model.
  if (frame?.private) return null
  const fields = named(SHOWN, frame?.type)
  if (!fields) return null
  const shown = { type: frame.type, ...pick(frame, fields) }
  if (['start', 'passed'].includes(frame.type) && shown.text !== undefined) shown.text = unnamed(shown.text)
  // A plan can carry the coordinator's suggestion to change a setting.
  if (shown.snapshot) shown.snapshot = pick(shown.snapshot, ['plan', 'work', 'check'])
  return shown
}

function notice(data, grant) {
  if (!NOTICES.has(data?.kind) || !inScope(grant, data.project?.id)) return null
  return {
    ...pick(data, ['kind', 'summary', 'at']),
    project: pick(data.project, ['id', 'name']),
    links: pick(data.links, ['room', 'previews']),
    ...(data.conversation && { conversation: conversation({ id: data.conversation.id, title: data.conversation.title }) }),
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
