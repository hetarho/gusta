// One room per project: its conversations, each with a Chat engine of its own (WEB-39), their frames in the journal and
// the state they imply.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import nodeFs from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util'
import { accounts, DEFAULT_ACCOUNT, sharedSignIn } from './accounts.mjs'
import { accountSignIn, agentCatalog, NOT_INSTALLED } from './agent-catalog.mjs'
import { minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { filesIn, useFiles } from './chat-files.mjs'
import { framed, guardText } from './chat.mjs'
import { openConversation, OWNER, PLANNER, SERVER } from './conversations.mjs'
import { asSent, editorChat, fileCountRefusal, waitingFrame } from './editor-chat.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { CONTRACT, PROJECT_ENV, projectId, topicAddress, webStateDir } from './web-contract.mjs'
import { askedCard } from './web-defaults.mjs'
import { projectFilesFolder } from './web-files.mjs'
import { waitsForTools } from './web-owner-view.mjs'
import { heldReason, isHeld, lacksTool, oneLine, readKit, toolKits, unfitOutside, unfitReason } from './web-kit.mjs'
import { closedToProjects, projectLauncher, refuseLobbyTool } from './host-launch.mjs'
import { allowedLabels, chosenRefusal, modelChoices, toolCatalog } from './web-models.mjs'
import { ownSetting } from './own-model.mjs'
import { endCutTurns, goingOn, openFrames, saveCutTurn, showRoomsIdle } from './web-turns.mjs'
import { projectAccess } from './host-users.mjs'
import { heldDecision, heldFrames, keptMessages, proposalGone } from './web-waiting.mjs'
import { sweepLine } from './host-sweep.mjs'
import { changeYammyRun, heldByPlanner, readYammyRun } from './yammy-run.mjs'
import { findWorkspace, followLand, hasStart, removeWorkspace, sweepWorkspaces, takeKit, workFolderHome } from './web-workspaces.mjs'
import { coordinatorSkill } from './orchestrator.mjs'
import { getPackageInfo } from './package-info.mjs'
import { registeredProjects } from './project-registry.mjs'
import { conversationTools, scoreConversation } from './orchestrator-tool.mjs'
import { readRanking } from './route-score.mjs'
import { activeLimits, latestLimits, limitHolds, limitsRuntime, limitStore, limitTimes, projectLimits, readLimits } from './provider-limits.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { agentGuard } from './secret-guard.mjs'
import { readSettings, vibeSettings } from './settings.mjs'
import { RESUMES_ANYWHERE } from './tui-coordinator.mjs'
import { languageFile, readUiLanguage, translator } from './ui-language.mjs'

const CLIENT_FRAMES = new Set(['send', 'attach', 'decision', 'interrupt', 'stopRun', 'runStatus', 'dismissRun', 'withdraw', 'language', 'setup', 'saveSetup', 'models'])
// The parts of a message.
const MESSAGE_FRAMES = ['attach', 'send']
// What puts something into the conversation.
const COMMAND_FRAMES = [...MESSAGE_FRAMES, 'decision']
// What a held room without an open engine still does: it opens one for a run that works, and answers no setting sheet.
const RUN_FRAMES = ['runStatus', 'stopRun', 'dismissRun']
const SHEET_FRAMES = ['setup', 'saveSetup', 'models']
// The most urgent first (WEB-10). `locked`: a run works.
// A room's messages start a sweep of its workspaces at most this often: each one asks Git about every workspace.
const SWEEP_EVERY_MS = 10 * 60 * 1000
const URGENCY = ['question', 'stopped', 'locked', 'working', 'idle']
const STATUS_CHARS = 200
// How long a stop waits for the coordinators of open turns to end. Each is a systemd unit that is told to stop.
const STOP_MS = 10_000
// The longest a message of the owner waits for the read of the other work (WEB-71).
const OTHER_WORK_MS = 2000

const placeOf = id => `room:${id}`
const digest = value => createHash('sha256').update(value).digest()
const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// Progress carries the text so far, so its last line is the newest.
function progressLine(text) {
  const line = String(text ?? '').split(/\r?\n/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  return line.length > STATUS_CHARS ? line.slice(0, STATUS_CHARS - 1) + '…' : line
}
// The UI language without a wait, for a line that stands before whatever starts next.
function uiLanguageNow() {
  try { return nodeFs.readFileSync(languageFile(), 'utf8').trim() === 'ko' ? 'ko' : 'en' } catch { return 'en' }
}
// Only the fields the engine put in the band (ARCH-13).
function runLine({ status, summary }) {
  if (summary) return [`saved ${summary.saved?.length ?? 0}`, `held ${summary.held?.length ?? 0}`, summary.limit && `usage limit until ${summary.limit}`].filter(Boolean).join(' · ')
  return status ? [status.step, `saved ${status.saved ?? 0}`, `held ${status.held ?? 0}`].filter(Boolean).join(' · ') : ''
}

export function create(context) {
  const { env, journal, deps, clock = Date.now } = context
  const { conversations } = context.services
  const openChat = deps.editorChat ?? editorChat
  const fs = deps.fs ?? nodeFs
  const resumesAnywhere = deps.resumesAnywhere ?? RESUMES_ANYWHERE
  const workspaces = { findWorkspace, followLand, hasStart, removeWorkspace, sweepWorkspaces, takeKit, workFolderHome, ...deps.workspaces }
  // On a server with the two users a project's sessions, Git and private files are the project user's (ARCH-18).
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const rooms = new Map()
  // Project id → the conversations with something waiting outside their engine. It outlasts the engines and the room.
  // The key is the conversation the caller named, or null. The value is the one it stands in, null while the room has none.
  // `yammy`: the request of a Yammy run to the owner (ARCH-50). `omakase`: that of an omakase project (WEB-70).
  // `letter`: the letters of other projects (WEB-75).
  const flags = { rights: new Map(), live: new Map(), letter: new Map(), yammy: new Map(), omakase: new Map() }
  // Project id → the state of its GUSTA as read last (WEB-46), null while it is not known. It outlasts the room too.
  const kits = new Map()
  // The version whose code runs. The file on disk can be another one after an update that waits for a restart.
  const serverVersion = Promise.resolve().then(deps.getPackageInfo ?? getPackageInfo).then(({ version }) => version)
  serverVersion.catch(() => { /* Each read of a project's GUSTA fails with it. */ })
  // Project id → the number of the read it came from, so that a slow earlier one does not replace it.
  const kitRead = new Map()
  let kitReads = 0
  // Project id → its latest read while that is on its way.
  const kitReading = new Map()
  // Project id → the end of what the engines of its closed room still did: a disposed engine ends its turn later.
  const closing = new Map()
  // Project id → the end of the install or update of its GUSTA that works. Until then its state stays as it was.
  const kitChanging = new Map()
  let disposed = false
  // Whether a restart is about to cut what starts now (WEB-20).
  const paused = () => Boolean(context.services.owner?.paused?.())
  // What waited when the server stopped, by the `key` of a conversation, until an engine has delivered it.
  const kept = keptMessages({ env, name: 'rooms', fs })
  conversations.waitingSource?.('rooms', () => kept.keys())
  // Project id → its conversations whose option buttons waited for the owner when the server stopped (WEB-39), until the
  // room is made and its conversations hold that themselves. A kept message is the answer already.
  const asking = new Map()
  for (const { place, id } of conversations.asking()) {
    const project = place.startsWith('room:') && place.slice(5)
    if (!project || kept.keys().includes(`${project}/${id}`)) continue
    asking.set(project, [...asking.get(project) ?? [], id])
    conversations.setState(place, id, { state: 'question' })
  }
  // What is about to start something in a conversation: { room, talk, text }. `talk` is null while it is not known.
  // `text`: of messages that left their engine for another one. `writes`: the conversation that a message of the owner is
  // on its way to, until it is taken or refused.
  const onWay = new Set()
  async function underway(way, work) {
    onWay.add(way)
    try { return await work(way) } finally { onWay.delete(way) }
  }
  const frames = openFrames()
  // `key` of a conversation → the topics opened in the turn that works there, in the order of opening (WEB-6):
  // `kind:slug` → { kind, slug, title, previews: the open ones }.
  const shown = new Map()
  // An earlier version named no conversation in its events. It had the one in the project folder.
  const cut = endCutTurns(journal, stream => stream.startsWith('room:'), { env, conversationOf: conversations.folder,
    async foldersOf({ stream, conversation }) {
      const project = (await projects()).find(({ id }) => placeOf(id) === stream)
      return project ? foldersOf(project, conversation) : null
    } })
  const swept = closeCut()
  // `key` of a conversation → its cut turn that goes on, until an engine has it (WEB-9).
  const goesOn = new Map(cut.goesOn.map(turn => [`${turn.stream.slice(5)}/${turn.conversation}`, turn]))
  // The clients dropped them with the earlier server.
  for (const key of kept.keys()) showKept(key)
  // Project id → digests of its tokens. Only the session holds a token, so a restarted server mints another,
  // and a run that outlived an earlier one keeps its own (WEB-9). All stay until the project is removed:
  // the server cannot tell which session still holds one.
  const tokenFile = path.join(webStateDir(env), 'project-tokens.json')
  let digests = new Map(Object.entries(loadTokens()))
  // Outside every project, as the launcher's `outside`: a tool that ran in one would read the project's settings.
  const outside = webStateDir(env)
  // Where the limits of the rooms' coordinators are kept on a server with the two users: it cannot write in a project.
  const limitsDirectory = path.join(outside, 'lobby')
  // The limits a room chooses its tool and account by, null without a record. With the two users the sessions that a
  // coordinator starts write the project's record, so the later of both counts (ARCH-16).
  async function limitsOf(root, users) {
    if (!users) return projectLimits(root).catch(() => null)
    const [own, project] = await Promise.all([readLimits(limitsDirectory), users.invoke('./provider-limits.mjs', 'projectLimits', root).catch(() => null)])
    // The answer is project data: `limitStore` drops what is no figure and no limit.
    return latestLimits([own, limitStore(JSON.stringify(project))])
  }
  const signIn = (tool, label) => (deps.accountSignIn ?? accountSignIn)(tool, label, { env, cwd: outside, tellMissing: true })
  const toolbox = toolCatalog({ clock, signIn, read: () => (deps.agentCatalog ?? agentCatalog)({ targetRoot: outside, env }, { limits: () => null }) })
  const policyOf = async root => policyFromSettings((await readSettings({ root })).settings)
  const launcherOf = (users, variables = env) => projectLauncher({ users, env: { ...variables, ...underBothNames({ [ENV.mark]: '1' }) }, shared: deps.sharedSignIns })
  async function toolStates({ root }) {
    // Without its two users the room says what is wrong when it opens.
    const [users, policy] = await Promise.all([access().catch(() => null), policyOf(root)])
    const launcher = launcherOf(users)
    const [states, kits] = await Promise.all([
      toolbox.states(policy, launcher ? (tool, labels) => closedToProjects(tool, labels, launcher.signedIn) : undefined),
      (users ? users.invoke('./web-kit.mjs', 'toolKits', root, AGENT_TOOLS) : toolKits(root, AGENT_TOOLS)).catch(() => ({})),
    ])
    // Whether the project has GUSTA for the tool. One without it can still be chosen, and its message says what is missing.
    return states.map(state => ({ ...state, kit: Boolean(kits?.[state.tool]) }))
  }
  // The own setting as a session of the project has it. With the two users only the project user runs a tool there.
  async function ownOf(key, tool) {
    const [{ root }, users] = await Promise.all([projectOf(key.split('/')[0]), access()])
    const launcher = launcherOf(users)
    return (deps.ownModel ?? ownSetting)({ tool, cwd: root, env, launcher })
  }
  const ownerModels = modelChoices({
    file: path.join(webStateDir(env), 'models.json'), clock, fs, own: ownOf,
    catalog: toolbox.list, tools: async key => toolStates(await projectOf(key.split('/')[0])),
    announce: (key, now) => {
      const [id, conversation] = key.split('/')
      if (!disposed) journal.append(placeOf(id), 'model', now, conversation)
    },
  })
  // The tool each automatic conversation runs on, the one of the setting too (ARCH-52).
  const automaticTools = conversationTools({ file: path.join(webStateDir(env), 'conversation-tools.json'), fs })
  const tokens = new Map() // project id → the token this server minted

  function closeCut() {
    if (!cut.streams.size) return
    showRoomsIdle(journal, cut.streams, id => asking.has(id))
    return Promise.all([
      // A server that was killed stopped no unit. Stopping one ends its coordinator only: detached project work goes on.
      // The names are those src/host-launch.mjs gives.
      access().then(users => users?.admin(['systemctl', 'stop', 'gusta-room-*.service'])).catch(() => { /* Opening a room says what is wrong. */ }),
      cut.saved,
    ])
  }

  // What waits outside an engine shows as waiting too.
  function showKept(key) {
    const [id, conversation] = key.split('/')
    for (const frame of kept.frames(key)) journal.append(placeOf(id), 'frame', frame, conversation)
  }

  // The folders of a conversation whose kits can hold a secret: its project and its workspace, if it has one (WEB-41).
  async function foldersOf({ root }, conversation) {
    const found = conversation && await workspaces.findWorkspace(root, conversation)
    return found?.folder ? [root, found.folder] : [root]
  }

  // A missing or damaged file only loses the channel of a run that outlived the server.
  function loadTokens() {
    try { return JSON.parse(fs.readFileSync(tokenFile, 'utf8')) ?? {} } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return {}
      throw error
    }
  }

  // A change counts only once it is stored.
  function saveDigests(next) {
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(`${tokenFile}.tmp`, JSON.stringify(Object.fromEntries(next)) + '\n', { mode: 0o600 })
    fs.renameSync(`${tokenFile}.tmp`, tokenFile)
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
    // `talks`: conversation id → its state here. An engine stays until the server stops, also with its tab closed: its
    // native session is the context of the conversation.
    // `ready`: what an engine said it can do, for the frames of a new conversation.
    // `unknown`: run of an unknown conversation → the conversation its question was put in.
    const room = { project, place: placeOf(id), state: 'idle', talks: new Map(), unknown: new Map(), ready: { type: 'ready' }, finding: Promise.resolve(), swept: Promise.resolve(), sweptAt: -Infinity, sweeping: null }
    rooms.set(id, room)
    for (const conversation of asking.get(id) ?? []) talkOf(room, conversation).choices = true
    asking.delete(id)
    settle(room)
    return room
  }

  // False once the project was removed or the server stops.
  const alive = room => !disposed && rooms.get(room.project.id) === room
  const gone = () => refuse(409, 'The room was closed.', { state: 'idle', status: '' })

  function talkOf(room, id) {
    if (!room.talks.has(id)) room.talks.set(id, {
      id, key: `${room.project.id}/${id}`, status: '', session: null,
      turn: false, locked: false, approval: false, choices: false, questions: false, seen: false, stopped: false, interrupted: false,
      // The number of turns that began since the room was opened.
      began: 0,
    })
    return room.talks.get(id)
  }

  // In the order asked, so that a message sent before a new conversation stays in the earlier one.
  function inOrder(room, find) {
    const found = room.finding.then(find).then(value => {
      if (!alive(room)) throw gone()
      return value
    })
    room.finding = found.catch(() => {})
    return found
  }

  // The conversation an id from outside names, or the one used last. A room without one gets one.
  // `admit(talk)` belongs to the same step: what comes later sees the conversation as it leaves it.
  const target = (room, asked, admit) => inOrder(room, async () => {
    let known = room.talks.get(asked)?.id ?? await conversations.resolve(room.place, asked)
    // A room without a conversation gets one. `made` says so to who asked.
    const made = !known
    known ??= (await conversations.create(room.place)).id
    const talk = talkOf(room, known)
    await admit?.(talk, made)
    return talk
  })

  const flagged = id => Object.values(flags).some(waiting => waiting.has(id))

  // What a client is told of the Yammy run that works in the room (WEB-64), or null: a YammyNow of web-contract.mjs, and of
  // its omakase project (WEB-68), an OmakaseRoom.
  const yammyFields = id => ({ yammy: context.services.yammy?.now(id) ?? null, ...(context.services.omakase && { omakase: context.services.omakase.now(id) }) })
  // Whether sessions of an omakase project write what is about to stand in the conversation.
  const discussing = (id, conversation) => Boolean(context.services.omakase?.writes(id).includes(conversation))
  // Whether a proposal of the run works in the conversation. Between two proposals none does.
  const proposing = (id, conversation) => Boolean(yammyFields(id).yammy?.proposals.some(proposal => proposal.conversation === conversation && proposal.state === 'working'))

  // Between two messages of a Yammy proposal its conversation works too, whatever the last answer asked: the planning agent answers it.
  // One that waits in a held room is idle: a client offers the update by this state, as `changeKit` allows it (WEB-46).
  function stateOf(room, talk) {
    const state = ownState(room, talk), { id } = room.project
    if (state === 'idle' && discussing(id, talk.id)) return 'working'
    if (!proposing(id, talk.id) || flaggedIn(room, talk)) return state
    return context.services.yammy.waits(id, talk.id) && !['working', 'locked'].includes(state) ? 'idle' : 'working'
  }

  // The owner's answer is needed even while a turn or a run works: its session waits for it (WEB-18).
  const flaggedIn = (room, talk) => Object.values(flags).some(waiting =>
    [...waiting.get(room.project.id)?.values() ?? []].some(id => (id ?? conversations.last(room.place)) === talk.id))

  function ownState(room, talk) {
    if (flaggedIn(room, talk)) return 'question'
    if (talk.stopped) return 'stopped'
    if (talk.locked) return 'locked'
    if ((talk.approval || talk.choices || talk.questions) && !talk.seen) return 'question'
    return talk.turn ? 'working' : 'idle'
  }

  const view = (room, talk) => ({ state: stateOf(room, talk), status: talk.status })

  // The most urgent state of all conversations, closed ones included, with the status of one that has it (WEB-10).
  // Among equals the one used last speaks for the room. A room that is not open has only what waits outside its engines.
  function roomView(id) {
    const room = rooms.get(id), last = conversations.last(placeOf(id))
    const views = [...room?.talks.values() ?? []].sort((a, b) => Number(b.id === last) - Number(a.id === last)).map(talk => view(room, talk))
    const state = flagged(id) || asking.has(id) ? 'question' : URGENCY.find(state => views.some(view => view.state === state)) ?? 'idle'
    return { state, status: views.find(view => view.state === state)?.status ?? '' }
  }

  const shownOf = id => ({ ...roomView(id), ...yammyFields(id) })

  // `always`: something else than the state changed too.
  function settle(room, talk, always = false) {
    if (talk) conversations.setState(room.place, talk.id, view(room, talk))
    const { id, name } = room.project, { state, status } = roomView(id)
    if (state === room.state && !always) return
    room.state = state
    journal.append('lobby', 'rooms', { id, name, state, status, kit: kits.get(id) ?? null, ...yammyFields(id) })
  }

  // Reads the state of a project's GUSTA and tells every client when it changed. A read that fails leaves what was known:
  // what is wrong shows when the room opens.
  function refreshKit(project) {
    const reading = readKitOf(project).finally(() => { if (kitReading.get(project.id) === reading) kitReading.delete(project.id) })
    kitReading.set(project.id, reading)
    return reading
  }

  async function readKitOf({ id, name, root }) {
    if (!kits.has(id)) kits.set(id, null)
    const read = ++kitReads
    try {
      const kit = await readKit({ root, users: await access(), server: await serverVersion })
      // The project was removed meanwhile, or a later read was faster, or the files are being changed.
      if (disposed || !kits.has(id) || kitRead.get(id) > read || kitChanging.has(id)) return kits.get(id) ?? null
      const changed = !isDeepStrictEqual(kits.get(id), kit)
      kitRead.set(id, read)
      kits.set(id, kit)
      if (changed) journal.append('lobby', 'rooms', { id, name, ...roomView(id), kit, ...yammyFields(id) })
      if (changed && delivering && !trying.has(id) && !isHeld(kit)) deliverKept(id)
    } catch { /* As above. */ }
    return kits.get(id) ?? null
  }

  // The state that counts for what comes in now. While a room is held it is read again, because the owner can have updated
  // the project elsewhere. `keeps`: a known state that does not hold it is enough, unless the room was just opened.
  // Without it a read on its way is not enough either: it can have begun before the end of a turn that changed the files.
  function kitNow({ project }, keeps) {
    const known = kits.get(project.id)
    if (keeps && kitReading.has(project.id)) return kitReading.get(project.id)
    return keeps && known && !isHeld(known) ? known : refreshKit(project)
  }

  // `held` tells the caller here why: the update can have ended when it looks.
  const refuseHeld = async (room, talk, kit) => { throw Object.assign(refuse(409, heldReason(translator(await readUiLanguage()), kit), view(room, talk)), { held: true }) }

  // A held room takes no message, from whoever it comes (WEB-46). A turn can have changed the project's folder, so each
  // new one needs another read. `goes`: the message goes on with what an open engine began.
  // Returns what `stands` asks for: the turn count the check was made at, or null when it was not made for a new turn.
  async function checkKit(room, talk, goes = false) {
    const keeps = Boolean(talk.session) && (goes || talk.turn), at = keeps ? null : talk.began
    const known = kits.get(room.project.id)
    // A message into a turn that works does not wait for a read that another device began.
    if (keeps && talk.turn && known && !isHeld(known)) return at
    const kit = await kitNow(room, keeps)
    if (isHeld(kit)) await refuseHeld(room, talk, kit)
    return at
  }

  // Whether the checks of a message count for what it does now: a turn that works takes it, or it starts one and no other
  // turn began since. Ask right before the engine gets it: an `await` in between can end the turn (WEB-46).
  const stands = (talk, checked) => talk.turn || checked === talk.began

  // For a message whose check no longer stands. In order, so that the removal of the project waits for it as for the first.
  async function checkAgain(room, talk) {
    if (!alive(room)) throw gone()
    return inOrder(room, () => checkKit(room, talk))
  }

  // For an error of opening. When the folder does not fit and the check of the message no longer stands, there is no session
  // yet: the project is checked again first, because its state is the reason that counts and the room shows it (WEB-46).
  function unlessStale(error, stale) {
    if (error.outside && stale) return null
    throw error
  }

  // Whether a run of the conversation is stored. It works on without an engine.
  const hasRun = async (room, talk) => Boolean(await (await (deps.openConversation ?? openConversation)(room.project.root)).runs(talk.id))

  // Whether a frame starts something. The stop of a run is a proposal too: what works can always be stopped and cancelled.
  const starts = (talk, frame) => MESSAGE_FRAMES.includes(frame.type) || frame.type === 'decision' && frame.approve === true && talk.approval?.action !== 'stop'

  // Whether a held room answers a frame that starts nothing without an engine, because it would only open one. A stored
  // run gets its engine, so that it is watched and stopped.
  async function restsHeld(room, talk, { type }) {
    if (talk.session) return false
    const kit = await kitNow(room, true)
    if (!isHeld(kit)) return false
    if (SHEET_FRAMES.includes(type)) await refuseHeld(room, talk, kit)
    return !(RUN_FRAMES.includes(type) && await hasRun(room, talk))
  }

  // Every engine reports the questions of all work runs of the project. Each stands once, in the conversation that
  // started its run (WEB-39). One of an unknown conversation stays where it was first put.
  // A question that the coordinator of its run answers is only named, in `handled`: it is none to the owner. An older
  // engine does not say who answers, so its questions are the owner's.
  // `asked`: what the conversation was told last, undefined before the first report of its engine.
  async function placeQuestions(room, reporter, runs) {
    const last = conversations.last(room.place), unknown = new Map(), asked = new Map()
    for (const { work, conversation, count, coordinator } of runs) {
      const known = conversation && await conversations.resolve(room.place, conversation).catch(() => null)
      const id = known || (room.unknown.get(work) ?? last)
      if (!known) unknown.set(work, id)
      const there = asked.get(id) ?? { count: 0 }
      asked.set(id, coordinator === true ? { ...there, handled: [...there.handled ?? [], work] }
        : { ...there, count: there.count + count, work: there.work ?? work })
    }
    if (!alive(room)) return
    room.unknown = unknown
    const before = [...room.talks.values()].filter(talk => talk.asked).map(talk => talk.id)
    for (const id of new Set([reporter, ...before, ...asked.keys()])) {
      const talk = talkOf(room, id), questions = asked.get(id) ?? null
      const report = questions && JSON.stringify(questions), owners = Boolean(questions?.count)
      if (talk.asked === report && talk.questions === owners) continue
      Object.assign(talk, { asked: report, questions: owners, seen: false })
      journal.append(room.place, 'frame', { type: 'questions', questions }, id)
      settle(room, talk)
    }
  }

  function drop(talk) {
    const { session, next } = talk
    talk.session = talk.next = null
    Object.assign(talk, { turn: false, locked: false, approval: false, questions: false, seen: false, going: null })
    session?.engine?.dispose()
    next?.engine?.dispose()
  }

  function onFrame(room, talk, session, frame) {
    // It has not taken over yet: see `handOver`.
    if (session.held) return void session.held.push(frame)
    if (talk.session !== session) return
    const { id, name } = room.project
    if (frame.type === 'questions' && frame.runs) {
      // One report at a time: a later one must not be overtaken.
      inOrder(room, () => placeQuestions(room, talk.id, frame.runs)).catch(() => { /* The room was closed. */ })
      return
    }
    // A turn the owner stopped ends as a failed one does. The mark tells the two apart.
    const shows = talk.going?.shown(frame) ?? [frame]
    if (talk.going?.began()) talk.going = null
    for (const shown of shows) {
      journal.append(room.place, 'frame', shown.type === 'answer' && shown.error && talk.interrupted ? { ...shown, stopped: true } : shown, talk.id)
    }
    if (frame.type === 'answer') ownerModels.finished(talk.key, session.provider, frame.model)
    switch (frame.type) {
      case 'ready':
        room.ready = frame
        // It empties what the client shows: the next report puts the questions back.
        Object.assign(talk, { asked: undefined, questions: false })
        showKept(talk.key)
        break
      case 'start':
        talk.turn = true
        talk.began++
        talk.interrupted = false
        // The engine reports a run again only when its status changes.
        if (!talk.locked) talk.status = ''
        talk.approval = talk.choices = false
        // Open questions wait behind the new turn and count again after it.
        talk.seen = true
        // Only the coordinator speaks for an account. A local command has no speaker.
        session.asked = frame.speaker ? clock() : null
        session.taken?.()
        break
      case 'waiting':
      case 'passed':
        // Only the frame that first takes a message carries its text. It opens no turn now.
        if (frame.text !== undefined) session.taken?.()
        if (frame.type === 'waiting') {
          if (frame.text === undefined) {
            session.waiting.delete(frame.id)
            kept.gone(talk.key, frame.id)
          } else session.waiting.set(frame.id, { text: frame.text, photos: frame.images > 0 })
        }
        break
      case 'answer':
        talk.turn = false
        if (frame.error && session.confirming) session.notice = frame.text
        // Before the engine starts its next turn with what waits.
        tellShown(id, talk.id)
        workEnded(room, talk)
        // It looks later: what starts at once keeps the folder.
        sweepAfter(room, talk)
        // Not now: the engine first starts the turn of what waits in it.
        if (held.first(talk.key)) setImmediate(() => giveHeld(talk.key))
        talk.approval = frame.approval || false
        // Its option buttons ask the owner (WEB-34) until the next turn. No engine is needed for them, so `drop` keeps them.
        talk.choices = !frame.error && Boolean(frame.choices?.length)
        talk.seen = false
        // Now, before the engine starts its next turn with what waits.
        carryWaiting(room, talk, session)
        // The list shows why the turn failed, with the reset time of a limit.
        if (frame.error) talk.status = progressLine(frame.text)
        if (!frame.error && session.asked) {
          // Unknown while the tool has several accounts and the engine has named none yet.
          const account = session.account ?? (accounts(session.provider).length ? null : DEFAULT_ACCOUNT)
          if (account) context.services.notices?.worked?.({ tool: session.provider, account, startedAt: session.asked, project: id })
        }
        if (frame.failure?.kind === 'auth') {
          toolbox.outdate()
          session.account = frame.failure.account
          journal.append('system', 'accounts', { signIn: { tool: frame.failure.tool, account: frame.failure.account, project: { id, name } } }, talk.id)
        }
        break
      case 'questions':
        // null: the questions that were open are answered.
        talk.questions = Boolean(frame.questions)
        talk.seen = false
        break
      case 'run':
        // An engine can tell the end of the same run again.
        if (frame.state !== 'working' && [undefined, 'working'].includes(session.run)) workEnded(room, talk)
        session.run = frame.state
        talk.locked = frame.state === 'working'
        talk.status = runLine(frame)
        break
      case 'progress':
        talk.status = progressLine(frame.text)
        break
      case 'notice':
        session.notice = frame.text
        break
      case 'fatal':
        if (talk.turn) {
          sweepAfter(room, talk)
          workEnded(room, talk)
        }
        tellShown(id, talk.id)
        drop(talk)
        talk.stopped = true
        break
    }
    settle(room, talk)
  }

  const failed = (room, talk, session, error) => onFrame(room, talk, session, { type: 'fatal', text: String(error?.message ?? error).slice(0, 1000) })

  // The tool the project's coordinator opens with, and what was read to know it. It throws when none can run.
  // `chosen`: the tool the owner chose, null for automatic. `route` in the answer: the record of the score for automatic.
  async function toolOf(root, talk, chosen) {
    const users = await access()
    const { settings, values } = await readSettings({ root })
    const policy = policyFromSettings(settings), launcher = launcherOf(users), entries = accounts()
    const { tool: provider, ...route } = chosen ? { tool: chosen } : await automaticTool(root, talk, { policy, minPace: minPaceFromSettings(settings), configured: values.orchestrator, users, entries })
    if (launcher) await refuseLobbyTool(provider, allowedLabels(policy, provider, entries), launcher.signedIn)
    return { provider, route: chosen ? null : route, users, values }
  }

  // Whose sign-in a session of the tool runs on: the project user's own, or the one the server has too.
  const signInOf = (tool, users) => users && !sharedSignIn(tool) ? launcherOf(users).signedIn : signIn

  // The tool an automatic conversation goes on with, by the score (ARCH-52), as { tool, kind, scores }. An account that is
  // signed out, and a tool that is not installed or that the project has no GUSTA for, drop out before it.
  async function automaticTool(root, talk, { policy, minPace, configured, users, entries }) {
    const current = automaticTools.get(talk.key)
    const [limits, ranking, models] = await Promise.all([limitsOf(root, users), readRanking(deps.readStrengths), ownerModels.turn(talk.key)]), now = clock()
    let tools = policy.tools.map(tool => ({ tool, labels: allowedLabels(policy, tool, entries) })).filter(({ labels }) => labels.length)
    const all = tools.map(({ tool }) => tool), scored = () => scoreConversation({ tools, limits, models, switchAt: policy.switchAt, minPace, ranking, current, preferred: configured, now })
    const first = scored(), out = [], kits = new Map(), bare = new Set(), absent = new Set()
    const answer = (tool, { kind, scores } = first) => ({ tool, kind, scores: [...scores, ...out] })
    const hasKit = async tool => {
      if (!kits.has(tool)) kits.set(tool, (await (users ? users.invoke('./web-kit.mjs', 'toolKits', root, [tool]) : toolKits(root, [tool])).catch(() => ({})))?.[tool])
      return kits.get(tool)
    }
    let unsaid = null
    // Only the best one is asked for its sign-in and its kit, and the next one when it drops out: each question can start a
    // process. So nothing that scores below the current tool is asked while that one can run.
    for (let record = first; record.scores.length; record = scored()) {
      const [{ tool, account }] = record.scores
      const state = await signInOf(tool, users)(tool, account).catch(() => null)
      let reason = state === false ? 'not-logged-in' : state === NOT_INSTALLED ? state : null
      if (state === NOT_INSTALLED) absent.add(tool)
      if (!reason && !await hasKit(tool)) {
        bare.add(tool)
        reason = 'tool-kit'
      }
      if (!reason) {
        // A tool that does not say runs. It only gives way to one that is signed in while neither the conversation nor the
        // owner's setting names it.
        if (state || current || tool === configured) return answer(tool, record)
        unsaid ??= answer(tool, record)
      } else out.push({ tool, account, reasons: [reason] })
      tools = tools.map(entry => entry.tool === tool ? { tool, labels: bare.has(tool) || absent.has(tool) ? [] : entry.labels.filter(label => label !== account) } : entry)
    }
    if (unsaid) return unsaid
    // Nothing can run. The turn, or the check of the folder, shows what is wrong with the tool that stands nearest,
    // an installed one first.
    const present = all.filter(tool => !absent.has(tool)), near = present.length ? present : all
    const home = [current, configured].find(tool => near.includes(tool)), [unfit] = bare
    return { ...answer(bare.has(home) ? home : unfit ?? home ?? near.find(tool => signInOf(tool, users) === signIn) ?? near[0] ?? policy.tools[0]), scores: out }
  }

  // Keeps the tool that the conversation runs on now. With another choice since, that one decides.
  function remember(talk, { chosen, provider }) {
    if (chosen === ownerModels.chosen(talk.key)) automaticTools.set(talk.key, chosen ? null : provider)
  }

  // For `ownerModels`, which asks for automatic only: the tool of the conversation's open engine, else the one the next
  // opening takes. An engine opened for a choice says nothing about automatic. It opens no engine.
  const toolNow = (room, talk) => ({
    known: () => talk.session?.chosen === null ? talk.session.provider : undefined,
    // The room says what is wrong when it opens.
    find: () => toolOf(room.project.root, talk, null).then(({ provider }) => provider, () => null),
  })

  // Whether the next turn belongs to another tool than the engine's, which has one for good.
  async function outmoded(room, talk, session) {
    const chosen = ownerModels.chosen(talk.key), same = session.chosen === chosen
    if (chosen && same) return false
    // Automatic follows the score (ARCH-52).
    const now = chosen ? { provider: chosen, route: null } : await toolOf(room.project.root, talk, null).catch(() => null)
    // An engine opened for another choice ends, and the next one says what is wrong.
    if (!now) return !same
    if (now.provider !== session.provider) return true
    Object.assign(session, { chosen, route: now.route })
    remember(talk, session)
    return false
  }

  // What the engine works on or keeps for itself: a turn, a run, a message on its way or waiting, or an open proposal.
  const inUse = talk => busy(talk) || talk.approval || Boolean(talk.session?.waiting.size)

  // Whether the conversation goes on in a new engine, with the tool chosen since. Nothing that works is stopped.
  async function leaves(room, talk, session) {
    if (inUse(talk) || !await outmoded(room, talk, session)) return false
    // A turn that just ended can still store the run it started, and a message can be about to reach the engine.
    await Promise.all([...session.turns, new Promise(resolve => setImmediate(resolve))])
    return !inUse(talk)
  }

  // The owner's tool is never left for another one, so a message for it is refused with the reason (WEB-38).
  // `leaving`: what waits is about to go to that tool.
  async function checkChosen(room, talk, leaving = false) {
    const chosen = ownerModels.chosen(talk.key), { root } = room.project
    // A message into a working engine goes to its tool.
    if (!chosen || !leaving && inUse(talk) && !(talk.locked && !talk.turn && talk.session?.provider === chosen)) return
    const [users, policy, t] = [await access(), await policyOf(root), translator(await readUiLanguage())]
    const refuseFor = (reason, until) => { throw refuse(409, chosenRefusal(t, chosen, reason, until), view(room, talk)) }
    const labels = allowedLabels(policy, chosen, accounts())
    if (!policy.tools.includes(chosen) || !labels.length) refuseFor('not-allowed')
    const asks = signInOf(chosen, users)
    const stored = await limitsOf(root, users), now = clock()
    const limits = (stored ? activeLimits(stored, now) : [])
      .filter(({ tool, account = DEFAULT_ACCOUNT }) => tool === chosen && labels.includes(account))
    // A limit of one model family is left to the tool. One of a group of models counts when the model of the turn is in it.
    const model = limits.some(({ families }) => families) ? (await ownerModels.turn(talk.key))?.[chosen] : null
    const held = limits.filter(limit => limit.families ? limitHolds(limit, { tool: chosen, model }) : !limit.family)
    for (const label of labels) {
      if (held.some(({ account = DEFAULT_ACCOUNT }) => account === label)) continue
      // null: the tool does not say. The turn then shows it.
      if (await asks(chosen, label).catch(() => null) !== false) return
    }
    if (held.length) refuseFor('limit', limitTimes(held, now))
    toolbox.outdate()
    refuseFor((await toolStates(room.project)).find(({ tool }) => tool === chosen).reason ?? 'signed-out')
  }

  // The choice changed during the turn that ends here: what still waits in its engine is a next turn, so it goes to the
  // new tool. Called while the engine sends its `answer`, before it takes the waiting messages itself.
  // `left`: automatic goes on with another tool.
  function carryWaiting(room, talk, session, left = false) {
    // During a run and before an open proposal the engine goes on, and what waits stays with it.
    if (!session.waiting.size || talk.locked || talk.approval || !left && session.chosen === ownerModels.chosen(talk.key)) return
    // Photos leave only after the checks. The engine asks for them next.
    if (hasPhotos(session)) return
    const { text, attached } = takeWaiting(room, talk, session)
    underway({ room, talk, text, attached }, async way => {
      await checkKit(room, talk)
      const next = await arrive(room, talk)
      way.text = undefined
      await forward(room, talk, next, { type: 'send', text }, attached ? { attached } : undefined)
    }).catch(error => keepRefused(room, talk, text, error))
  }

  const hasPhotos = session => [...session.waiting.values()].some(({ photos }) => photos)

  // Photos are only in the engine, so what waits with them stays there until nothing refuses it (ARCH-13).
  async function carryPhotos(room, talk, session) {
    // They go with the others that wait.
    if (talk.next) return
    await checkChosen(room, talk, true)
    const { provider, users } = await toolOf(room.project.root, talk, ownerModels.chosen(talk.key))
    await fit(room, talk, { folder: session.folder, provider }, users)
    // A command can have begun meanwhile. Its end asks again.
    if (talk.session !== session || talk.turn || talk.next || !session.waiting.size) return
    // Not awaited: the engine that asks has to end its own turn first.
    handOver(room, talk, session).catch(error => process.emitWarning(`What waits stays with its tool: ${error.code ?? error.name}`))
  }

  // Opens the engine of the chosen tool beside `old`, which stays the conversation's until the other one is ready. So an
  // opening that fails loses nothing, and what waits can be read and taken back all the while.
  async function handOver(room, talk, old) {
    const next = talk.next = newSession(talk)
    // Its frames count once it has taken over.
    next.held = []
    // As in `leaves`: the turn that just ended can still store the run it started.
    const opening = Promise.all([...old.turns, new Promise(resolve => setImmediate(resolve))]).then(() => start(room, talk, next, true))
    next.ready = opening
    const error = await opening.then(() => null, error => error)
    // The conversation left both.
    if (talk.next !== next) return next.engine?.dispose()
    talk.next = null
    const again = next.chosen !== ownerModels.chosen(talk.key) || talk.locked || talk.approval
    if (error || again || talk.turn || !old.waiting.size) {
      next.engine?.dispose()
      // The end of a turn asks by itself.
      if (talk.turn || !old.waiting.size) return
      return again ? track(room, talk, old, old.engine.carry(), true) : tellHeld(room, talk, error)
    }
    const given = old.engine.release(), { held } = next, { going } = talk
    drop(talk)
    Object.assign(talk, { session: next, going })
    remember(talk, next)
    next.held = null
    for (const frame of held) onFrame(room, talk, next, frame)
    track(room, talk, next, next.engine.carry(given), true)
  }

  // What waits keeps waiting, and the conversation says why. The next message asks again.
  // `restarted`: it waited over a restart of the server.
  async function tellHeld(room, talk, error, restarted = false) {
    if (!alive(room)) return
    const t = translator(await readUiLanguage())
    const stays = restarted
      ? t('What waited over the restart stays here. It goes out when the project is updated or with your next message, or you can take it back.',
        '재시작 전에 대기하던 메시지는 여기에 남아 있습니다. 프로젝트를 업데이트하거나 다음 메시지를 보내면 전달되며, 철회할 수도 있습니다.')
      : t('What waits stays here with its photos. It goes out with your next message, or you can take it back.',
        '대기 중인 메시지는 사진과 함께 여기에 남아 있습니다. 다음 메시지와 함께 전달되며, 철회할 수도 있습니다.')
    const { outside } = error
    for (const frame of [{ type: 'notice', text: `${error.message}\n\n${stays}`, ...(outside && { private: true }) }, ...(outside ? [{ type: 'notice', text: outside }] : [])]) {
      journal.append(room.place, 'frame', frame, talk.id)
    }
  }

  // Set once the server delivers what waited over its restart: then the update of a held project delivers it too.
  let delivering = false
  // The projects whose first update by the server itself has not ended yet (WEB-46). What waits there waits for that.
  const trying = new Set()
  // Opens the engine of each conversation of the project that has such messages. It takes them, and asks `mayDeliver`.
  async function deliverKept(id) {
    const waits = () => [...new Set([...goesOn.keys(), ...kept.keys().filter(key => kept.due(key).length)])].filter(key => key.startsWith(`${id}/`))
    if (!waits().length) return
    const room = await roomOf(id).catch(() => null)
    if (!room) return
    // A cut turn needs no current GUSTA, so nothing else keeps it from beginning while the files change.
    while (kitChanging.has(id)) await kitChanging.get(id)
    // All in one step: no update may begin between the end of one cut turn and the begin of the next.
    const talks = waits().map(key => talkOf(room, key.split('/')[1]))
    for (const talk of talks) talk.begins = goesOn.has(talk.key)
    await Promise.all(talks.map(async talk => {
      try { await underway({ room, talk }, () => deliverTo(room, talk)) } catch (error) { await tellHeld(room, talk, error, true) } finally { talk.begins = false }
    })).catch(error => process.emitWarning(`What waited over the restart is not delivered yet: ${error.code ?? error.name}`))
  }

  // An older GUSTA of the project, or a folder that does not fit, holds back what waited and never the cut turn: that one
  // began there before (WEB-46). It goes on alone then, and the rest stays kept.
  async function deliverTo(room, talk) {
    try {
      await checkKit(room, talk)
      markFor(room, talk)
      await arrive(room, talk)
    } catch (error) {
      const state = kits.get(room.project.id)?.state
      if (!goesOn.has(talk.key) || state === 'missing' || state !== 'older' && !error.outside) throw error
      if (kept.due(talk.key).length) await tellHeld(room, talk, error, true)
      markFor(room, talk)
      await arrive(room, talk, true)
    }
  }
  // Called for an engine that may work. One that already has them is given none.
  // A cut turn that goes on stands before them: the engine makes it a turn of its own (WEB-9). `alone`: it is given alone.
  function giveKept(room, talk, session, alone) {
    const turn = goesOn.get(talk.key), first = []
    if (turn) {
      goesOn.delete(talk.key)
      const interrupted = (context.services.rights?.list(room.project.id).requests ?? [])
        .filter(({ state, conversation, at }) => state === 'interrupted' && (conversation ?? talk.id) === talk.id && at >= turn.at).map(({ kind }) => kind)
      talk.going = goingOn(turn, { resumes: turn.session?.tool === session.provider, interrupted })
      first.push(talk.going.entry)
    }
    const entries = alone ? first : [...first, ...kept.due(talk.key).filter(({ id }) => !session.waiting.has(id))]
    const images = alone ? [] : kept.release(talk.key)
    if (entries.length || images.length) track(room, talk, session, session.engine.carry({ entries, images }), true)
  }

  const keeps = talk => !talk.session?.engine && !disposed && paused()
  // Keeps a message or its image for the next server when a restart is near and no engine is open: one that opens could
  // outlast this server. Returns whether it did.
  // `photos`: what `secure` gave for the message. `accepted` runs when a message is kept.
  function keep(room, talk, frame, photos, accepted) {
    if (!keeps(talk)) return false
    if (frame.type === 'attach') {
      kept.attach(talk.key, frame)
      return true
    }
    const entry = frame.type === 'send' && kept.take(talk.key, frame, { photos })
    if (!entry) return false
    journal.append(room.place, 'frame', waitingFrame(entry), talk.id)
    accepted()
    return true
  }

  // The frames that wait for the end of an update of the agent tools, in the order sent, by the `key` of their
  // conversation: { id, body, options }. They outlast a restart of the server.
  const held = heldFrames({ env, name: 'rooms', fs })
  const HELD = Symbol('held')
  const giving = new Set()
  // Gives a conversation what waited for the tools, each as it arrived and only while it takes a command: a turn that
  // works would refuse one. The rest stays for the end of that turn, the end of a hold or the next server. One that is
  // refused says so in its conversation, and only the trusted devices read why (WEB-46).
  async function giveHeld(key) {
    if (giving.has(key)) return
    giving.add(key)
    try {
      for (;;) {
        const entry = held.first(key), [id, conversation] = key.split('/'), talk = rooms.get(id)?.talks.get(conversation)
        if (!entry || disposed || paused() || talk && turning(talk)) return
        try {
          if (await take(id, entry.body, { ...entry.options, again: true }) === HELD) return
        } catch (error) {
          if (disposed) return
          const { outside } = error
          for (const frame of [{ type: 'notice', text: error.message, ...(outside && { private: true }) }, ...(outside ? [{ type: 'notice', text: outside }] : [])]) {
            journal.append(placeOf(id), 'frame', frame, conversation)
          }
        }
        held.remove(entry)
      }
    } finally { giving.delete(key) }
  }

  function takeWaiting(room, talk, session) {
    const messages = [...session.waiting.values()].map(({ text }) => text)
    const attached = messages.some(text => filesIn(text).length > 0)
    for (const id of [...session.waiting.keys()]) forward(room, talk, session, { type: 'withdraw', id })
    return { text: messages.join('\n\n'), attached }
  }

  // The message was taken before, so it stays in the conversation with the reason.
  async function keepRefused(room, talk, text, error) {
    if (!alive(room)) return
    const at = new Date(clock()).toISOString()
    for (const frame of [{ type: 'start', text, speaker: null }, ...(error.outside ? [{ type: 'notice', text: error.message, private: true }] : []),
      { type: 'answer', text: error.outside ?? error.message, error: true, approval: null, canShare: false }]) {
      journal.append(room.place, 'frame', frame, talk.id)
    }
    // The message stands after the question, whose buttons have gone.
    talk.choices = false
    settle(room, talk)
    await foldersOf(room.project, talk.id).then(folders => saveCutTurn(folders, env, { conversation: talk.id, at, request: text }))
      .catch(error => process.emitWarning(`A waiting message could not be saved: ${error.code ?? error.name}`))
  }

  // The engine asks before it starts a turn with what waited. Such a turn is checked like one of a new message (WEB-46).
  // The cut turn that goes on is not: it stands first and is a turn of its own.
  async function mayDeliver(room, talk, session) {
    if (talk.going && session.waiting.keys().next().value === talk.going.entry.id) return talk.session === session
    let left = false
    try {
      await checkKit(room, talk)
      // During a run the engine goes on, as in `carryWaiting`.
      left = !talk.locked && await outmoded(room, talk, session)
      if (left && hasPhotos(session)) {
        await carryPhotos(room, talk, session)
        return false
      }
      await fit(room, talk, session, await access())
    } catch (error) {
      if (talk.session !== session || !session.waiting.size) return false
      if (hasPhotos(session)) await tellHeld(room, talk, error)
      else await keepRefused(room, talk, takeWaiting(room, talk, session).text, error)
      return false
    }
    if (talk.session !== session) return false
    // The tool can have been chosen meanwhile, or automatic leaves this one.
    carryWaiting(room, talk, session, left)
    return session.waiting.size > 0
  }

  // The live session for a message that starts something new. `alone`: for the cut turn alone, see `deliverTo`.
  async function arrive(room, talk, alone = false) {
    await checkChosen(room, talk)
    return open(room, talk, true, true, alone)
  }

  // Whether the conversation was the first of its room (WEB-41), or becomes it with the message that it takes now.
  const first = (room, talk) => [null, talk.id].includes(conversations.folder(room.place))

  // Sets `session.folder`, where the engine opens: the project's folder. A cut turn goes on in the workspace where an
  // earlier version started its native session, while that is there and the tool goes on nowhere else.
  async function place(room, talk, session) {
    const { root } = room.project, native = goesOn.get(talk.key)?.session
    const stays = native && !native.folder && native.tool === session.provider && !resumesAnywhere.includes(native.tool)
    session.folder = stays && (await workspaces.findWorkspace(root, talk.id))?.folder || root
  }

  // Whether an open engine stands in a workspace that is gone, or whose native session has ended: a new one is the
  // project's folder's.
  async function misplaced(room, { folder, moved }) {
    if (folder === room.project.root) return false
    return moved || fs.promises.stat(folder).then(() => false, error => error.code === 'ENOENT')
  }

  // Without a commit there is no work folder, so the project's folder has one conversation that may change it.
  async function mayWork(room, talk) {
    if (first(room, talk) || await workspaces.hasStart(room.project.root)) return
    throw new Error(translator(await readUiLanguage())('This project has no commit yet, and only one conversation can work until the first commit. Make it in the first conversation, then send the message again.',
      '이 프로젝트에는 아직 커밋이 없어 첫 커밋까지는 대화 하나만 작업할 수 있습니다. 첫 대화에서 첫 커밋을 만든 뒤 다시 보내세요.'))
  }

  const hasSkill = async ({ folder, provider }) => Boolean((await coordinatorSkill(folder, provider)).skill)

  // Conversation → what brings its workspace GUSTA right now, so that two checks at once make one commit.
  const bringing = new Map()

  // Moves the workspace on to the land branch, or else takes GUSTA's files from it. Answers as `takeKit` does.
  function fromLand(root, talk, users) {
    const call = name => users ? users.invoke('./web-workspaces.mjs', name, root, talk.id) : workspaces[name](root, talk.id)
    if (!bringing.has(talk.id)) bringing.set(talk.id, (async () => {
      if (await call('followLand').catch(() => false)) return false
      return call('takeKit').catch(error => ({ refused: 'failed', detail: oneLine(error) }))
    })().finally(() => bringing.delete(talk.id)))
    return bringing.get(talk.id)
  }

  // Throws unless the conversation may work, and the folder its turns run in has GUSTA for its tool, and one that is not
  // older than the server's (WEB-46). A workspace of an earlier version can hold the files of an earlier commit. The server
  // installs nothing: a workspace gets them from the land branch, or the message returns to its writer.
  // `outside` of the error is what an external session reads: it names no tool and no command.
  async function fit(room, talk, session, users) {
    await mayWork(room, talk)
    const { folder, provider } = session, { root } = room.project, shared = folder === root
    // The state of the project's folder was read just before.
    const look = async () => {
      const kit = shared ? null : await readKit({ root: folder, users, server: await serverVersion }).catch(() => null)
      const bare = !await hasSkill(session)
      return { kit, bare, fits: !isHeld(kit) && !bare }
    }
    let now = await look()
    // A run in the workspace keeps the files it began with.
    const busy = !now.fits && !shared && await hasRun(room, talk)
    let taken
    if (!now.fits && !shared && !busy) {
      taken = await fromLand(root, talk, users)
      now = await look()
    }
    if (now.fits) return
    const t = translator(await readUiLanguage())
    const facts = { kit: now.kit, bare: now.bare, provider, shared, busy, files: taken?.files, detail: taken?.detail }
    throw Object.assign(new Error(unfitReason(t, facts)), { outside: unfitOutside(t), ...lacksTool(facts) && { lacks: { reason: 'tool-kit', tool: provider } } })
  }

  // `turns`: frames that can run a turn, until the engine is done with them. `waiting`: id → { text, photos } of a
  // message. `photosAt`: what the check of a message's first image returned. `held`: see `handOver`.
  const newSession = talk => ({ chosen: ownerModels.chosen(talk.key), turns: new Set(), waiting: new Map() })
  // `next`: the session of the engine that opens to take over.
  const owns = (talk, session) => talk.session === session || talk.next === session

  async function start(room, talk, session, works) {
    const { id, root } = room.project
    // It would stop this conversation's first turn too.
    await swept
    const { provider, route, users, values } = await toolOf(root, talk, session.chosen)
    Object.assign(session, { provider, route })
    await place(room, talk, session)
    // With another choice since, the devices already know the tool of the next turn.
    if (owns(talk, session) && session.chosen === ownerModels.chosen(talk.key)) ownerModels.ran(talk.key, provider)
    if (works) {
      try { await fit(room, talk, session, users) } catch (error) {
        // The conversation stays as it was: the message returns to its writer with the reason (WEB-35).
        session.refused = true
        throw error
      }
      session.fits = true
    }
    session.bare = !await hasSkill(session)
    const { GUSTA_ORCHESTRATOR, GUSTA_VIBE_UNIT, GUSTA_ROLE, ...rest } = env
    const language = await readUiLanguage()
    // The project can have been removed meanwhile. It gets no token then.
    if (!owns(talk, session)) throw new Error('The room was closed.')
    const channel = { [PROJECT_ENV.token]: tokenOf(id), [PROJECT_ENV.project]: id, [PROJECT_ENV.control]: context.controlUrl,
      [PROJECT_ENV.conversation]: talk.id }
    const roomEnv = { ...rest, ...underBothNames({ [ENV.mark]: '1', ...channel }) }
    const launcher = launcherOf(users, roomEnv)
    await launcher?.ensure(provider)
    // Where the tool may write besides (WEB-41). With Bypass access it needs no such place.
    if (values['permission-mode'] === 'acceptEdits') {
      await Promise.resolve(users ? users.invoke('./web-workspaces.mjs', 'workFolderHome', root) : workspaces.workFolderHome(root))
        .catch(error => process.emitWarning(`The folder for the work folders of ${root} could not be made: ${error.message}`))
    }
    // The records and processes of a run are the project user's. Its environment holds the token and stays here.
    const run = name => ({ env: _, ...options }) => users.invoke('./chat-yammy.mjs', name, options)
    // So are its files. The settings for every project are the server's own.
    const saveSettings = options => options.global ? vibeSettings(options) : users.invoke('./settings.mjs', 'vibeSettings', options)
    session.engine = await openChat({
      targetRoot: session.folder, project: root, env: roomEnv, provider, access: values['permission-mode'],
      // The web client shows option buttons and ticks several of them (ARCH-23), passed messages (ARCH-13) and the model of a turn (WEB-38).
      // The room places the questions of work runs (WEB-39).
      language, conversation: talk.id, keepId: true, whole: true, accepts: ['choices', 'several', 'passed', 'model', 'runs'],
      // Its work folder can hold a kit that the project's folder lacks (WEB-41).
      guarded: () => foldersOf(room.project, talk.id),
      learned: () => askedCard({ root, conversation: talk.id, users }),
      modelChoice: () => ownerModels.turn(talk.key), otherWork: () => otherWork(id, talk.id), mayDeliver: () => mayDeliver(room, talk, session), paused, emit: frame => onFrame(room, talk, session, frame),
      // The journal keeps the native session for the server after this one (WEB-9). A stop of this server clears none.
      // A session it names is a new one, and that starts in the project's folder.
      onSession: named => {
        session.moved = true
        if (!disposed) journal.append(room.place, 'session', { ...named, ...(named.id && { folder: root }) }, talk.id)
      },
      ...(users && {
        launcher,
        deps: { runState: run('runState'), stopRun: run('stopRun'), runSummary: run('runSummary'), saveSettings },
        limitsDirectory,
        // The account is chosen by the figures that the tool was chosen by (ARCH-52).
        storedLimits: () => limitsOf(root, users),
      }),
    })
    // The room was closed meanwhile.
    if (!owns(talk, session)) session.engine.dispose()
    else {
      // One that opens beside another has not taken over yet, and one without a message has run nothing.
      if (works && talk.session === session) remember(talk, session)
      settle(room, talk)
    }
  }

  // The running work of the other conversations of the room, as the coordinator is told it (WEB-71), the newest first.
  // A read that fails or takes too long gives none: an older list would say that finished work still runs.
  async function otherWork(id, conversation) {
    let timer
    try {
      const late = new Promise(resolve => { timer = setTimeout(resolve, OTHER_WORK_MS) })
      const read = await Promise.race([context.services.progress?.work(id), late])
      const room = `/rooms/${id}`
      return (read?.work ?? []).filter(row => row.conversation !== conversation).map(({ conversation, title, tags, phase, finished, total }) => ({
        title, link: conversation ? `${room}?view=chat&conversation=${conversation}` : `${room}?view=status&tab=progress`, tags, phase, finished, total }))
    } catch { return [] } finally { clearTimeout(timer) }
  }

  // `lacks`: the reason `tool-kit` and the tool, which an external session does not read.
  const refused = (room, talk, error) => Object.assign(refuse(409, error.message, { ...view(room, talk), ...error.lacks }), { outside: error.outside })

  // Looks at the folder of an open engine before something new starts in it.
  async function refit(room, talk, session) {
    try { await fit(room, talk, session, await access()) } catch (error) { throw refused(room, talk, error) }
  }

  // Resolves to the conversation's live session. Callers that arrive during the start share it.
  // `works`: a message is there. An engine that stands in the wrong place for it is opened again in the right one.
  // So is one that opened before GUSTA was there: it would work without the entry skill.
  // `follows`: the message is the first part of a new one, so an engine of another tool than the chosen one ends too, and
  // the folder is looked at again. The turn before can have changed it.
  // `alone`: the cut turn alone goes on there, and nobody looks at the folder. The next message finds no `fits`.
  async function open(room, talk, works = false, follows = false, alone = false) {
    for (;;) {
      if (works && room.sweeping?.free.has(talk.id)) await room.sweeping.done
      const opened = !talk.session
      if (opened) {
        if (!alive(room)) throw gone()
        const session = talk.session = newSession(talk)
        talk.stopped = false
        session.ready = start(room, talk, session, works && !alone)
        session.ready.catch(error => {
          if (!session.refused) return failed(room, talk, session, error)
          if (talk.session !== session) return
          drop(talk)
          settle(room, talk)
        })
      }
      const { session } = talk
      try { await session.ready } catch (error) { throw refused(room, talk, error) }
      if (works && !opened) {
        let ends = !talk.turn && await misplaced(room, session) || follows && await leaves(room, talk, session)
        // Without `fits` it opened without a message, so nobody has looked yet. A turn that works takes the message as it is.
        if (!ends && !alone && (!session.fits || follows && !talk.turn)) {
          await refit(room, talk, session)
          if (session.bare) ends = !inUse(talk)
          else session.fits = true
        }
        if (ends) {
          // Another message can have opened it again meanwhile.
          if (talk.session === session) drop(talk)
          continue
        }
      }
      if (talk.session !== session) throw refuse(409, 'The room was closed.', view(room, talk))
      if (works) giveKept(room, talk, session, alone)
      return session
    }
  }

  // `own`: what the server adds to a frame, see `receive` in src/editor-chat.mjs.
  const forward = (room, talk, session, frame, own) =>
    track(room, talk, session, session.engine.receive(frame, ...(own ? [own] : [])), ['send', 'decision'].includes(frame.type))

  // `turns`: what the engine does can run a turn.
  function track(room, talk, session, work, turns) {
    const done = Promise.resolve(work)
    done.catch(error => failed(room, talk, session, error))
    frames.add(done)
    if (turns) {
      const over = done.catch(() => {}).then(() => { session.turns.delete(over) })
      session.turns.add(over)
    }
    return done
  }

  // A turn works or a message is on its way to start one: the engine refuses a command until its end. A run refuses none.
  const turning = talk => talk.turn || Boolean(talk.session?.taken)
  // A turn or a run works, or a message is on its way to start one.
  const busy = talk => turning(talk) || talk.locked
  // Whether a hand-over reaches the conversation: nothing works in it and it waits for no answer.
  const admits = (room, talk) => ['idle', 'stopped'].includes(ownState(room, talk)) && !busy(talk)

  // Whether the conversation answers a message or is about to. The server's restart would cut it, and no run (WEB-9).
  // `turns` also holds the pause between a turn and the next one, of what waited for its end.
  const answers = talk => talk.turn || Boolean(talk.session?.taken || talk.session?.turns.size)

  // Whether nothing answers in the conversation and nothing is about to: no turn, no cut one that goes on and no message
  // that is on its way or waits. A Yammy run takes its next step then.
  function rests(id, conversation) {
    const key = `${id}/${conversation}`, talk = rooms.get(id)?.talks.get(conversation)
    return !(talk && (answers(talk) || talk.going || talk.begins)) && !goesOn.has(key) && !held.first(key) && !kept.due(key).length &&
      ![...onWay].some(way => way.talk?.id === conversation)
  }

  // Ends the turn that works in the conversation, as the owner's Stop does.
  function halt(id, conversation) {
    const room = rooms.get(id), talk = room?.talks.get(conversation)
    if (!talk?.turn || !talk.session?.engine) return
    talk.interrupted = true
    forward(room, talk, talk.session, { type: 'interrupt' })
  }

  // Cancels the proposal that is open in the conversation: the planning agent approves none (ARCH-51), and none waits for it.
  async function decline(id, conversation) {
    const room = rooms.get(id), talk = room?.talks.get(conversation), { session, approval } = talk ?? {}
    if (approval && session?.engine && !turning(talk)) await forward(room, talk, session, { type: 'decision', id: approval.id, approve: false })
  }

  // Whether an allowed tool can run in the project now: it is installed and has an account that no usage limit holds and that
  // is not signed out. The tool of the project's coordinator comes first. null: none can.
  async function runnable({ root }) {
    const [users, { settings, values }] = await Promise.all([access(), readSettings({ root })]), policy = policyFromSettings(settings), entries = accounts()
    const limits = await limitsOf(root, users)
    const stopped = (limits ? activeLimits(limits, clock()) : []).filter(limit => limit.families ? limitHolds(limit, { tool: limit.tool }) : !limit.family)
    for (const tool of [...policy.tools].sort((a, b) => Number(b === values.orchestrator) - Number(a === values.orchestrator))) {
      for (const label of allowedLabels(policy, tool, entries)) {
        if (stopped.some(({ tool: name, account = DEFAULT_ACCOUNT }) => name === tool && account === label)) continue
        // null: the tool does not say. The session then shows it.
        if (![false, NOT_INSTALLED].includes(await signInOf(tool, users)(tool, label).catch(() => null))) return tool
      }
    }
    return null
  }

  // Removes the workspaces of the room whose work has landed (WEB-41) and answers as `sweepWorkspaces` does, one sweep
  // of a room at a time. `sender`: a conversation whose message is on its way. `only`: the one conversation whose folder
  // is looked at. A message into a conversation the sweep found at rest waits in `open` until it has ended: its folder
  // may be going.
  function sweep(room, { sender = null, only, remove = true, sizes = true } = {}) {
    return inTurn(room, async () => {
      const { root } = room.project
      const [all, users] = await atWork(room, sender)
      const states = only ? all.filter(({ id }) => id === only) : all
      const args = { root, conversations: states.map(({ id, busy: works }) => ({ id, busy: works })), ...(only && { only }), remove, sizes }
      const done = Promise.resolve(users ? users.invoke('./web-workspaces.mjs', 'sweepWorkspaces', args) : workspaces.sweepWorkspaces(args, { now: clock }))
      return going(room, remove ? states.filter(({ busy: works }) => !works).map(state => state.id) : [], done)
    })
  }

  // One sweep or removal of a room at a time.
  function inTurn(room, run) {
    const result = room.swept.then(run)
    room.swept = result.catch(() => {})
    frames.add(room.swept)
    return result
  }

  // [[{ id, busy, asks }] of the room's conversations, the project user]. `busy`: a turn or a run works in it, or a
  // message is on its way or waits to start a turn. `asks`: it waits for an answer or has stopped, which keeps no folder
  // from the sweep and holds back the owner's removal. No wait between its answer and `going`: what begins later finds that.
  async function atWork(room, sender) {
    const { id, root } = room.project
    const { conversations: all } = await conversations.list(room.place, { limit: Infinity })
    const store = await (deps.openConversation ?? openConversation)(root)
    const runs = new Set()
    for (const entry of all) if (await store.runs(entry.id)) runs.add(entry.id)
    const users = await access()
    return [all.map(({ id: talkId, state }) => {
      const talk = room.talks.get(talkId), key = `${id}/${talkId}`
      const busyNow = talkId === sender?.id || runs.has(talkId) || kept.due(key).length > 0 || goesOn.has(key) || Boolean(held.first(key))
        || Boolean(talk && (busy(talk) || answers(talk) || talk.session?.waiting.size))
        || [...onWay].some(way => way.room === room && way.talk?.id === talkId)
      return { id: talkId, busy: busyNow, asks: state !== 'idle' || Boolean(talk && !admits(room, talk)) }
    }), users]
  }

  // Holds the messages into the conversations `free` until `done`: their folders may be going.
  async function going(room, free, done) {
    room.sweeping = { free: new Set(free), done: done.catch(() => {}) }
    try { return await done } finally { room.sweeping = null }
  }

  // The workspaces of the room that hold work not landed (WEB-41): [{ conversation, bytes, age, commits, dirty }].
  // `dirty` is null when Git could not count the changed files. One whose conversation is not known is left out, and
  // one the owner switched to another branch: what is there is not the conversation's, and is never removed here.
  async function unlanded(room) {
    const { kept: staying } = await sweep(room, { remove: false })
    return staying.filter(({ conversation, commits, dirty, own }) => conversation && own && (commits > 0 || dirty !== 0))
      .map(({ conversation, bytes, age, commits, dirty }) => ({ conversation, bytes, age, commits, dirty }))
  }

  // Removes the workspace of the conversation with the work it holds: the owner said yes (WEB-41).
  function removeUnlanded(room, conversation) {
    return inTurn(room, async () => {
      const t = translator(await readUiLanguage())
      const [states, users] = await atWork(room, null)
      const state = states.find(({ id }) => id === conversation)
      if (!state) throw refuse(404, 'Unknown conversation.')
      if (state.busy || state.asks) throw refuse(409, t('This conversation is working in its work folder or waits for an answer. Remove it when the work has ended.',
        '이 대화가 작업 폴더에서 작업 중이거나 답을 기다리고 있습니다. 작업이 끝난 뒤 지우세요.'))
      const args = { root: room.project.root, conversation }
      const done = Promise.resolve(users ? users.invoke('./web-workspaces.mjs', 'removeWorkspace', args) : workspaces.removeWorkspace(args))
      try {
        const { removed } = await going(room, [conversation], done)
        if (!removed) throw refuse(404, t('This conversation has no work folder.', '이 대화에는 작업 폴더가 없습니다.'))
      } catch (error) {
        if (error.statusCode) throw error
        if (error.code === 'NOT_OWN') throw refuse(409, t('This work folder was switched to another branch. It is kept: remove it with Git when its work is no longer wanted.',
          '이 작업 폴더는 다른 브랜치로 전환되어 있어 지우지 않았습니다. 그 작업이 필요 없으면 Git으로 직접 지우세요.'))
        throw refuse(424, error.code === 'REMOTE_KEPT'
          ? t(`The work folder and its branch are removed here, but the remote ${error.remote} kept the branch.`, `작업 폴더와 브랜치는 여기서 지웠지만 원격 ${error.remote}에는 브랜치가 남았습니다.`)
          : t('Git could not remove the work folder.', 'Git이 작업 폴더를 지우지 못했습니다.'))
      }
      return { removed: true }
    })
  }

  // The removal at the end of a turn (WEB-41): of this conversation's work folder alone, told in the conversation when it
  // went. No turn waits for it and none fails by it: what stays is left to the next sweep.
  function sweepAfter(room, talk) {
    const turns = [...talk.session?.turns ?? []]
    frames.add((async () => {
      // A turn that just ended can still store the run it started, and a message can be about to reach the engine.
      await Promise.all([...turns, new Promise(resolve => setImmediate(resolve))])
      const { id, root } = room.project
      if (!alive(room) || !(await workspaces.findWorkspace(root, talk.id))?.folder) return
      const { removed, freed } = await sweep(room, { only: talk.id })
      const line = sweepLine({ removed: { workspace: removed }, freedBytes: freed, keptUnlanded: 0 })
      if (line && alive(room)) await tell(id, line, talk.id)
    })())
  }

  // A turn or a run of the conversation ends here: an update of the project's GUSTA can have waited for it (WEB-46).
  function workEnded(room, talk) {
    const turns = [...talk.session?.turns ?? []], end = talk.end = {}
    // As in `sweepAfter`. A later end of the conversation stands for this one.
    Promise.all([...turns, new Promise(resolve => setImmediate(resolve))]).then(() => {
      if (talk.end === end && alive(room)) context.services.kit?.workEnded?.(room.project.id)
    })
  }

  // A proposal whose engine stands in a workspace that went has ended (WEB-41): the next message starts in the project's
  // folder.
  async function proposalStands(room, talk) {
    if (room.sweeping?.free.has(talk.id)) await room.sweeping.done
    const { session } = talk
    if (!talk.approval || !session?.engine || talk.turn || session.folder === room.project.root) return
    if (!await misplaced(room, { folder: session.folder })) return
    if (talk.session === session) drop(talk)
    settle(room, talk)
    const t = translator(await readUiLanguage())
    throw refuse(409, t('This proposal has ended: the work folder it was made in is removed. Send your request again.',
      '이 제안은 끝났습니다. 제안을 만든 작업 폴더가 지워졌습니다. 다시 요청해 주세요.'), view(room, talk))
  }

  // One line with a link to each topic opened in the turn (WEB-6), none in the conversation of a Yammy run (WEB-64).
  function tellShown(id, conversation) {
    const key = `${id}/${conversation}`, topics = shown.get(key)
    if (!topics) return
    shown.delete(key)
    if (conversations.marked(placeOf(id), conversation)) return
    const t = translator(uiLanguageNow()), words = { sketch: t('sketch', '스케치'), showcase: t('showcase', '쇼케이스') }
    const links = [...topics.values()]
      .map(({ kind, slug, title }) => `${words[kind]} [${title.replace(/[[\]]/g, '')}](${topicAddress(id, kind, slug)})`).join(', ')
    // The same topic served in a later turn gives the same line, which that turn has to keep too.
    frames.add(tell(id, t(`Opened: ${links}.`, `열림: ${links}.`), conversation, { again: true }))
  }

  // A line in a conversation from the server itself. It opens no engine. The history keeps it for the pages read later
  // and for the next turn (WEB-48). `again`: see `tell` of the store.
  async function tell(id, text, conversation, { again = false } = {}) {
    const to = conversation ?? conversations.last(placeOf(id)) ?? undefined, at = new Date().toISOString()
    journal.append(placeOf(id), 'frame', { type: 'notice', text }, to)
    if (!to) return
    try {
      const { root } = await projectOf(id)
      await (await (deps.openConversation ?? openConversation)(root, to, { keepId: true })).tell(text, { at, again })
    } catch (error) {
      // The project was removed meanwhile.
      if (error.statusCode !== 404) process.emitWarning(`A line of the server is not in the history: ${error.code ?? error.message}`)
    }
  }

  // A whole turn that agents wrote outside the conversation, for an omakase project (ARCH-59): `messages` in the place of the
  // planning agent, each naming its writer in its text, and `answer` as `provider`'s. It opens no engine. `message`: its id,
  // by which it stands once, also over a restart. False: something works there, and nothing was written.
  // `author`: OWNER for the one message of the owner that no coordinator answers (WEB-70), with `advice` as its mark in the
  // frames. That one is written beside a turn that works too, which never gets it: its frame says nothing of a read.
  // `language`: that of the words in the place of a secret value, the display language of the server without it.
  async function write(id, conversation, { message, messages, answer, provider, author = PLANNER, advice = false, language }) {
    const room = await roomOf(id), { root } = room.project, guard = await agentGuard([root], env), t = translator(language ?? await readUiLanguage())
    const fit = text => {
      // A request that begins with `/` would be a command.
      const line = framed(stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')).replace(/^[\s/]+/u, '') || '-'
      try { guardText(line, guard) } catch { return t('(This text held a secret value and is not shown.)', '(비밀 값이 들어 있어 표시하지 않습니다.)') }
      return line
    }
    const texts = messages.map(fit), text = fit(answer), request = texts.join('\n\n'), at = new Date().toISOString()
    const store = await (deps.openConversation ?? openConversation)(root, conversation, { keepId: true })
    const stands = async () => (await store.read(conversation, { limit: Infinity }))?.turns.some(turn => turn.message === message)
    if (await stands()) return true
    const beside = author === OWNER && !rests(id, conversation), marks = { ...(author === OWNER ? {} : { author }), ...(advice && { advice }) }
    if (!beside && !rests(id, conversation)) return false
    // The frames come first: a page that is read meanwhile shows them, and leaves them out once the turn is saved.
    const frames = journal.since(0, [placeOf(id)]).some(({ kind, data }) => kind === 'frame' && data.type === 'start' && data.message === message)
    const show = frame => journal.append(placeOf(id), 'frame', frame, conversation)
    if (beside) show({ type: 'passed', id: message, text: texts[0], ...marks })
    else if (!frames) {
      show({ type: 'start', text: texts[0], speaker: provider, ...marks, message })
      for (const text of texts.slice(1)) {
        const passed = { type: 'passed', id: randomUUID() }
        show({ ...passed, text, ...marks })
        show({ ...passed, read: true })
      }
      show({ type: 'answer', text, error: false, approval: null, canShare: false })
    }
    const parts = author === OWNER ? undefined : [{ messages: texts, authors: texts.map(() => author), text }]
    await store.append({ user: request, answer: text, provider, history: { id: randomUUID(), provider, request, answer: text, previous: (await store.context(root)).last, ...(parts && { parts }) }, at, message })
    if (!await stands()) throw new Error('The turn is not in the history.')
    if (author !== OWNER) renewFiles(room, { id: conversation }, '', false)
    return true
  }

  // A message of the owner in the room of an omakase project at work is advice for its orchestrator (WEB-70): it is kept where
  // it was written, starts no turn, reaches none that works and takes nothing over. While a proposal waits it is part of the
  // talk about it, which stands in the omakase record alone (WEB-73). null: the owner was asked at the end meanwhile or has the
  // project, so it is an ordinary message.
  async function advise(id, conversation, { type, text, images }, { external = false, attachments } = {}) {
    const { omakase } = context.services, room = await roomOf(id), line = String(text ?? '').trim()
    const no = async (english, korean) => { throw refuse(409, translator(await readUiLanguage())(english, korean), roomView(id)) }
    if (omakase.now(id)?.state === 'proposing') {
      if (type === 'attach' || images > 0) await no('A message about the proposal takes no photos.', '제안에 대한 메시지는 사진을 받지 않습니다.')
      if (!line || line.startsWith('/')) await no('A message about the proposal is in words. Take the project over for a command.', '제안에 대한 메시지는 글로 씁니다. 명령은 넘겨받은 뒤에 쓸 수 있습니다.')
    }
    if (type === 'attach' || images > 0) await no('While Yammy Omakase works here, a message is advice and takes no photos.', '오마카세가 진행하는 동안 메시지는 조언으로 전하며, 사진은 받지 않습니다.')
    if (!line || line.startsWith('/')) await no('While Yammy Omakase works here, a message is advice in words. Take the project over for a command.', '오마카세가 진행하는 동안 메시지는 조언으로 전합니다. 명령은 넘겨받은 뒤에 쓸 수 있습니다.')
    const talk = await target(room, conversation, talk => markFor(room, talk, external)), advised = await omakase.advise(id, line)
    if (!advised) return null
    await renewFiles(room, talk, line, !external, attachments)
    const at = conversations.coming(room.place, talk.id), { provider, rests, language } = advised, t = translator(language ?? 'en')
    // The record has it already, so a history that cannot be written refuses nothing.
    if (!advised.talk) await write(id, talk.id, { message: randomUUID(), messages: [line], author: OWNER, advice: true, provider, language,
      answer: rests ? t('Taken as advice. The orchestrator reads it once the work goes on.', '조언으로 전했습니다. 작업이 다시 이어지면 오케스트레이터가 읽습니다.')
        : t('Taken as advice. The orchestrator reads it before its next message, and the work goes on.', '조언으로 전했습니다. 오케스트레이터가 다음 메시지를 쓰기 전에 읽고, 작업은 계속됩니다.') })
      .catch(error => process.emitWarning(`The owner's advice is not in the conversation: ${oneLine(error)}`))
    // What names no conversation never goes to one of the work.
    if (!conversations.marked(room.place, talk.id)) conversations.used(room.place, talk.id, at)
    return { ...view(room, talk), ...(advised.talk && { proposalTalk: true }) }
  }

  // The sweep a message causes. Nothing waits for it.
  function sweepFor(room, talk) {
    if (clock() - room.sweptAt < SWEEP_EVERY_MS) return
    room.sweptAt = clock()
    sweep(room, { sender: talk, sizes: false }).catch(() => { /* The next sweep finds the same workspaces. */ })
  }

  // The Yammy run of the project (src/yammy-run.mjs), whose file is the project user's (ARCH-18): `read` answers its state and
  // `take` gives a conversation to the owner. null: the folder is no Git project, so there is none.
  async function yammyRun(room) {
    const users = await access(), { root } = room.project
    const call = (work, module, ...args) => users ? users.invoke(module, work.name, ...args) : work(...args)
    const runtime = room.runtime ??= await call(limitsRuntime, './provider-limits.mjs', root)
    return runtime && {
      read: () => call(readYammyRun, './yammy-run.mjs', runtime),
      take: conversation => call(changeYammyRun, './yammy-run.mjs', runtime, 'take', { conversation }),
    }
  }

  // The take-over by the owner and the delivery of a message of the planning agent, one at a time in each conversation: no
  // message of the planning agent follows a take-over (ARCH-51).
  function inWriting(talk, step) {
    const done = (talk.writing ?? Promise.resolve()).then(step)
    talk.writing = done.catch(() => {})
    return done
  }

  // Just before the owner's message is accepted, never for one that is refused: the conversation is the owner's from here
  // on, and a Yammy proposal there has ended. The run goes on with its next one in another conversation (ARCH-50).
  // Its tab loses the mark of the run in the same step (WEB-64). Answers { takeOver }, the line that tells the coordinator so,
  // or undefined where the planning agent holds nothing. A failure refuses the message, because the planning agent could still write.
  const takeOver = (room, talk) => inWriting(talk, async () => {
    const t = translator(await readUiLanguage())
    let run, planned
    try {
      const yammy = await yammyRun(room)
      planned = Boolean(yammy) && heldByPlanner(await yammy.read(), talk.id)
      if (planned) ({ run } = await yammy.take(talk.id))
    } catch (error) {
      throw refuse(409, t(`The message was not taken: the Yammy run could not be ended. ${oneLine(error)}`, `Yammy 실행을 끝내지 못해 메시지를 받지 않았습니다. ${oneLine(error)}`), view(room, talk))
    }
    conversations.unmark(room.place, talk.id)
    if (!planned) return undefined
    const { yammy } = context.services
    yammy?.taken(room.project.id, talk.id, run)
    const goesOn = await yammy?.goesOn(room.project.id, talk.id).catch(() => false)
    // The start tells two runs of one conversation apart: the same line is kept once.
    const began = run ? ` (${run.startedAt.slice(0, 16).replace('T', ' ')} UTC)` : ''
    const line = goesOn ? t(`The owner took over this conversation. The Yammy proposal${began} ended here, and Yammy goes on in another conversation. Work runs it started here go on until the owner stops them.`,
      `소유자가 이 대화를 넘겨받아 Yammy의 제안${began}은 여기서 끝났고, Yammy는 다른 대화에서 이어 갑니다. 여기서 이미 시작한 작업 실행은 소유자가 멈출 때까지 계속됩니다.`)
      : t(`The owner took over this conversation and its Yammy run${began} has ended. Work runs it started go on until the owner stops them.`,
      `소유자가 이 대화를 넘겨받아 Yammy 실행${began}이 끝났습니다. 이미 시작한 작업 실행은 소유자가 멈출 때까지 계속됩니다.`)
    await tell(room.project.id, line, talk.id)
    return { takeOver: line }
  })

  // What goes to the engine beside the message: the line of the take-over and the images secured for it.
  const withPhotos = (told, photos) => photos ? { ...told, photos } : told

  function renewFiles(room, talk, text, labels, attachments) {
    if (String(text ?? '').trimStart().startsWith('/')) return
    const { root } = room.project, at = clock()
    // Preserve intake order for two messages that name the same draft. The session can work during these writes.
    const done = (room.fileUse ?? Promise.resolve()).then(async () => {
      const users = await access()
      const folder = users ? await users.invoke('./web-files.mjs', 'projectFilesFolder', root) : await projectFilesFolder(root)
      const ids = labels ? filesIn(text, { folder }).map(({ id }) => id) : []
      const args = { folder, ids, conversation: talk.id }
      if (attachments) {
        if (ids.length !== attachments.ids.length || !attachments.ids.every(id => ids.includes(id))) {
          throw new Error('The hand-over attachment labels do not match the copied files.')
        }
        args.reservation = attachments.reservation
      }
      if (users) await users.invoke('./chat-files.mjs', 'useFiles', args)
      else await useFiles({ ...args, now: () => at })
    })
    room.fileUse = done.catch(error => {
      if (!attachments) process.emitWarning(`The room could not renew its attached files: ${oneLine(error)}`)
    })
    frames.add(done)
    if (attachments) return done
  }

  // Gives the conversation a message of the planning agent of its Yammy run (ARCH-51). It starts a turn, or it is refused to
  // the caller alone with a `reason`: `text`: it is a command, too long or empty. `ended`: the run is over or the owner took the
  // conversation over, so the message is dropped. `busy`: a turn works, a message waits or a proposal is open.
  // An owner's message on its way counts as one that waits. `paused`: the server is about to restart. A held room and a
  // folder that does not fit refuse it as any message.
  // `author`: SERVER for the server's own line to the coordinator: of a run that is complete, which asks for the request to
  // the owner, or of one that works, whose `build.id` is the `message`: it begins a new native session (ARCH-75).
  // `message`: the id by which the caller finds the message in the journal and in the history.
  const plan = (id, text, conversation, { author = PLANNER, message } = {}) => underway({ talk: null }, async way => {
    const room = way.room = await roomOf(id), refused = (talk, reason) => ({ ok: false, reason, ...view(room, talk) })
    if (!conversation) throw refuse(404, 'There is no such conversation.')
    let checked
    const talk = await target(room, conversation, async talk => {
      checked = await checkKit(room, talk)
      way.talk = talk
    })
    if (!text.trim() || text.trim().startsWith('/')) return refused(talk, 'text')
    const holds = () => paused() ? 'paused' : turning(talk) || talk.approval || talk.session?.waiting.size || [...onWay].some(({ writes }) => writes === talk) ? 'busy' : null
    for (;;) {
      if (holds()) return refused(talk, holds())
      const session = await arrive(room, talk).catch(error => unlessStale(error, !stands(talk, checked)))
      const answer = await inWriting(talk, async () => {
        const state = await (await yammyRun(room))?.read()
        const line = author === SERVER
        // The newest run of the conversation. The one that works can be the earlier of two.
        const mine = state && heldByPlanner(state, talk.id) && [state.run, ...state.earlier].find(run => run?.conversation === talk.id)
        const afresh = line && Boolean(message) && mine?.build?.id === message
        if (!mine || mine.state !== (line && !afresh ? 'complete' : 'working')) return refused(talk, 'ended')
        if (holds()) return refused(talk, holds())
        // As in `send`: a turn can have begun and ended while it opened.
        if (!session || talk.session !== session || !stands(talk, checked)) return null
        markFor(room, talk)
        const { ok, ...now } = await deliver(room, talk, session, { type: 'send', text }, {
          author, message, afresh, onAccepted: () => renewFiles(room, talk, text, false),
        })
        return ok ? { ok, ...now } : { ok, reason: holds() ?? 'text', ...now }
      })
      if (answer) return answer
      checked = await checkAgain(room, talk)
    }
  })

  // Whether the engine took the message: it opens a turn with `start`, keeps it with `waiting` or hands it
  // to the working session with `passed`, or returns without any of them.
  // Hand-overs with copied files wait for checked input and binding before acknowledging delivery.
  async function deliver(room, talk, session, frame, own, accepted, confirm = false) {
    session.notice = null
    let accept
    const taken = await new Promise(resolve => {
      const complete = () => {
        if (session.taken === accept) session.taken = null
        accepted?.()
        resolve(true)
      }
      if (confirm) {
        const onAccepted = own?.onAccepted
        own = { ...own, async onAccepted() {
          await onAccepted?.()
          complete()
        } }
        session.confirming = true
      }
      accept = session.taken = confirm ? () => {} : complete
      forward(room, talk, session, frame, own).then(() => resolve(false), () => resolve(false))
    })
    if (confirm) session.confirming = false
    if (session.taken === accept) session.taken = null
    const now = view(room, talk)
    return taken ? { ok: true, ...now } : { ok: false, ...(confirm && { refused: true }), state: now.state, status: session.notice ?? now.status }
  }

  // Something goes into the conversation. From an external session it marks the conversation and its room, and into a
  // marked conversation it marks the room again, whoever sends it (WEB-33). A mark that is not stored stops it.
  function markFor(room, talk, external = false) {
    const { rights } = context.services
    if (external) rights?.markExternal(room.project.id, talk.id)
    else rights?.remark(room.project.id, talk.id)
  }

  // The conversations of a project with a stored run that works, with or without an engine and an open room.
  async function runsOf({ id, root }) {
    const { conversations: all } = await conversations.list(placeOf(id), { limit: Infinity })
    const store = await (deps.openConversation ?? openConversation)(root), talks = rooms.get(id)?.talks, found = []
    // A run that ended stays stored until the coordinator has heard of it, and one that was closed for a moment.
    for (const { id: conversation } of all) if (!['ended', 'dismissed'].includes(talks?.get(conversation)?.session?.run) && await store.runs(conversation)) found.push(conversation)
    return found
  }
  // Whether a turn or a run works in any conversation of the room, or a cut turn is about to go on. One that waits for the
  // first update of the project does not count: each would wait for the other. The planning agent of a Yammy run counts while
  // it writes, and not while its run waits for that update.
  const worksIn = async room => [...room.talks.values()].some(talk => busy(talk) || talk.begins || talk.going) || (await runsOf(room.project)).length > 0
    || Boolean(context.services.yammy?.writes(room.project.id).length || context.services.omakase?.writes(room.project.id).length)

  // Reads once what tells whether a commanded conversation keeps the mark of the room from ending now. The judgement it
  // answers gives `{id, title, state}` of one that does, and null of one that does not. It does not wait, so the end of
  // the mark and the list of who holds it are one look (WEB-33).
  async function markHolder(room) {
    const { id, root } = room.project
    const store = await (deps.openConversation ?? openConversation)(root), stored = new Set()
    for (const conversation of context.services.rights.commanded(id)) if (await store.runs(conversation)) stored.add(conversation)
    const records = new Map((await conversations.list(room.place, { limit: Infinity })).conversations.map(record => [record.id, record]))
    return conversation => {
      const talk = room.talks.get(conversation), record = records.get(conversation)
      const state = talk ? stateOf(room, talk) : record?.state ?? 'idle', rests = ['idle', 'stopped'].includes(state)
      const holder = { id: conversation, title: record?.title ?? '', state }
      // A stored run works until its engine says that it ended. It stays stored until the coordinator has heard of it.
      if (talk && (busy(talk) || !rests) || proposing(id, conversation) || talk?.session && !talk.session.engine
        || stored.has(conversation) && talk?.session?.run !== 'ended') return rests ? { ...holder, state: 'working' } : holder
      // An open tab holds, unless a trusted device's new conversation takes its place.
      return record?.open && !conversations.replaceable(room.place, conversation) ? holder : null
    }
  }

  // A trusted device started a new conversation: the mark of the room ends unless a commanded one holds it.
  async function endMark(room) {
    const { id } = room.project, { rights } = context.services
    if (!rights?.isExternal(id)) return
    const holder = await markHolder(room)
    rights.endExternal(id, conversation => !holder(conversation))
  }

  // `again`: the frame waited for the tools before and is still stored.
  const take = (id, body, { external = false, again = false } = {}) => underway({ talk: null }, async way => {
    const { conversation, replaceEmpty, ...frame } = body ?? {}
    if (!CLIENT_FRAMES.has(frame.type)) throw refuse(400, 'The room does not take this frame.')
    if (Object.hasOwn(frame, 'author')) throw refuse(400, 'A frame cannot name the author of a message.')
    if (frame.type === 'send') {
      const reason = fileCountRefusal(frame.text)
      if (reason) throw refuse(400, reason)
    }
    const { yammy } = context.services
    // `/gusta-yammy` does what Yammy now does (WEB-28), in a conversation of its own: nothing goes into this one.
    if (frame.type === 'send' && yammy?.starts(frame.text)) {
      if (typeof replaceEmpty === 'string' && replaceEmpty === conversation) frame.replaceEmpty = replaceEmpty
      const { replaced } = await yammy.typed(id, frame, { external })
      return { ...shownOf(id), ...(replaced && { replaced }) }
    }
    // The Stop of a proposal ends it, not only the turn that works in it (ARCH-13).
    if (frame.type === 'stopRun' && conversation && await yammy?.stop(id, conversation)) return roomView(id)
    if (MESSAGE_FRAMES.includes(frame.type) && context.services.omakase?.works(id)) {
      const advised = await advise(id, conversation, frame, { external })
      if (advised) return advised
    }
    const room = way.room = await roomOf(id), works = MESSAGE_FRAMES.includes(frame.type)
    const mark = talk => { if (external || COMMAND_FRAMES.includes(frame.type)) markFor(room, talk, external) }
    // Images stay in the engine that got the first of them, and so does their message, which was checked with it. When
    // a turn that worked then has ended, that check does not count for the turn the message starts now (WEB-46).
    const begins = talk => frame.type === 'send' ? !(frame.images > 0) || !stands(talk, talk.session?.photosAt)
      : frame.type === 'attach' && frame.index === 0
    const writes = frame.type === 'send' && Boolean(String(frame.text ?? '').trim() || frame.images > 0)
    let begun = false, checked, at
    const talk = await target(room, conversation, async talk => {
      if (writes) way.writes = talk
      begun = starts(talk, frame)
      if (begun) checked = await checkKit(room, talk, works && !begins(talk))
      mark(talk)
      // A closed conversation is a tab again before its engine opens.
      if (works) at = conversations.coming(room.place, talk.id)
      if (begun) way.talk = talk
    })
    if (works) sweepFor(room, talk)
    // Called where the message is about to be taken: a refused one leaves the Yammy run and its mark. An image is no message yet.
    // `photos`: the images secured for it, which another device can no longer change while the run ends.
    let own, photos, claimed = !writes
    const claim = async secured => {
      if (claimed) return
      photos = secured
      own = withPhotos(await takeOver(room, talk), photos)
      claimed = true
    }
    const used = () => { if (writes) conversations.used(room.place, talk.id, at) }
    const onAccepted = () => renewFiles(room, talk, frame.text, !external)
    const keepFrame = async () => {
      if (frame.type === 'send' && typeof frame.text === 'string' && keeps(talk)) {
        try { guardText(frame.text, await agentGuard(await foldersOf(room.project, talk.id), env)) }
        catch (error) { throw refuse(409, oneLine(error), view(room, talk)) }
      }
      const secured = !claimed && keeps(talk) && kept.secure(talk.key, frame)
      if (secured) await claim(secured)
      return keep(room, talk, frame, photos, () => { used(); onAccepted() })
    }
    // No engine has it yet, and a held room opens none.
    if (frame.type === 'withdraw' && !talk.session?.waiting.has(frame.id) && kept.find(talk.key, frame.id)) {
      kept.gone(talk.key, frame.id)
      journal.append(room.place, 'frame', { type: 'waiting', id: frame.id, withdrawn: true }, talk.id)
      return view(room, talk)
    }
    // Not in the step above: the removal of a project waits for that one, and a slow read must not hold it.
    if (!begun && await restsHeld(room, talk, frame)) return view(room, talk)
    // A command into a turn that works waits in its engine.
    const waitsNow = () => !(works && busy(talk)) && waitsForTools(context.services.owner, frame)
    if (waitsNow()) {
      if (again) return HELD
      await claim()
    }
    // The hold can have ended during the take-over.
    if (!again && waitsNow()) {
      held.add(talk.key, { id, body: { ...frame, conversation: talk.id }, options: { external } })
      used()
      return view(room, talk)
    }
    // The engine would drop it without a word: the proposal ended with a turn or with the server that had it.
    if (again && frame.type === 'decision' && talk.approval?.id !== frame.id) throw refuse(409, proposalGone())
    if (await keepFrame()) return view(room, talk)
    const ready = async () => {
      if (begins(talk)) return arrive(room, talk)
      if (frame.type === 'decision') await proposalStands(room, talk)
      const session = await open(room, talk, works)
      // An approval starts work in the folder too.
      if (begun && !works) await refit(room, talk, session)
      return session
    }
    // The turn it was meant for can have ended.
    const stale = () => starts(talk, frame) && (!works || begins(talk)) && !stands(talk, checked)
    let session
    for (;;) {
      const opening = ready().catch(error => unlessStale(error, stale())).catch(error => {
        if (!external || !error.outside) throw error
        const { reason, tool, ...shown } = error.data ?? {}
        throw refuse(409, error.outside, shown)
      })
      // The move can begin while the engine opens. The engine takes what is kept if it still comes to that.
      if (works) {
        await Promise.race([opening, context.services.owner?.pausing?.() ?? opening])
        if (await keepFrame()) return view(room, talk)
      }
      session = await opening
      // While it opened, a trusted device can have closed it and ended the mark with a new conversation.
      mark(talk)
      if (session && !stale()) {
        // One that the engine refuses goes there too: the engine says why.
        const secured = claimed ? null : session.engine.secure?.(frame)
        if (secured === null) break
        await claim(secured)
        if (talk.session === session && !stale()) break
      }
      checked = await checkAgain(room, talk)
    }
    if (frame.type === 'attach' && frame.index === 0) session.photosAt = checked
    // The engine that opened for it can have begun the turn of what waited longer, and would refuse a command into it.
    if (again && turning(talk)) return HELD
    // A working conversation answers at once: the engine keeps the message waiting or starts its turn (ARCH-13).
    if (frame.type === 'send') own = { ...own, onAccepted }
    if (frame.type === 'send' && !busy(talk)) {
      const { ok, ...now } = await deliver(room, talk, session, frame, own, used)
      if (!ok) throw refuse(409, now.status || 'The room did not take the message.', now)
      return now
    }
    if (talk.turn && ['interrupt', 'stopRun'].includes(frame.type)) talk.interrupted = true
    if (claimed) used()
    // A decision runs a whole turn. Its frames report the result.
    forward(room, talk, session, frame, own)
    return view(room, talk)
  })

  return {
    cutShown: cut.shown,
    fileRenewals: id => rooms.get(id)?.fileUse,
    async list() {
      const all = await projects()
      // All at once, and before the rest, so that states and kits are those at the time of the answer.
      const chats = await Promise.all(all.map(({ id }) => conversations.lastChat(placeOf(id)).catch(() => null)))
      // One that was added since the start. Its state follows as an event.
      for (const project of all) if (!kits.has(project.id)) refreshKit(project)
      // What the agents of an omakase project wrote among themselves is no result for its owner (WEB-68).
      const resultOf = id => {
        const place = placeOf(id), omakase = context.services.omakase?.now(id)
        return conversations.lastResult(place, omakase ? talk => talk === omakase.conversation || conversations.marked(place, talk) : undefined)
      }
      return all.map(({ id, name }, index) => ({ id, name, ...roomView(id), kit: kits.get(id) ?? null, ...yammyFields(id), lastChat: chats[index], result: resultOf(id) }))
    },
    async kit(id) { return refreshKit(await projectOf(id)) },
    // A held room starts nothing, so what does not work now does not begin to before `change` has ended.
    // `tool`: a room that is not held is let through, for the install of GUSTA for that tool. A held one ignores it.
    async changeKit(id, change, tool) {
      const room = await roomOf(id), refused = reason => Object.assign(new Error(`The GUSTA of the project is not changed: ${reason}`), { refused: reason })
      const kit = await refreshKit(room.project), held = isHeld(kit)
      if (!held && tool === undefined) throw refused('not-held')
      let ended
      kitChanging.set(id, new Promise(resolve => { ended = resolve }))
      try {
        if (await worksIn(room)) throw refused('working')
        return await change(kit, held ? undefined : tool)
      } finally {
        kitChanging.delete(id)
        ended()
        await refreshKit(room.project)
      }
    },
    state: id => roomView(id).state,
    // The state of the room with its Yammy run: { state, status, yammy }.
    shown: shownOf,
    // What a Yammy run asks of its conversation (src/web-yammy.mjs), see `plan` and the functions of these names.
    rests, halt, decline, write,
    lineOfRun: (id, text, conversation, message) => plan(id, text, conversation, { author: SERVER, message }),
    // Whether the files of the project's GUSTA are being changed: no session begins meanwhile.
    changesKit: id => kitChanging.has(id),
    // The branch of the conversation's work folder (WEB-41), or null when all of its work has landed. One that the session
    // switched to another branch counts with that one.
    async branchOf(id, conversation) {
      const { kept: [found] } = await sweep(await roomOf(id), { only: conversation, remove: false, sizes: false })
      return found && (!found.own || found.commits > 0 || found.dirty !== 0) ? found.branch : null
    },
    // Refuses a run in a held room as a message (WEB-46), and answers the tool that can run now, or null.
    async startable(id) {
      const { project } = await roomOf(id), kit = await refreshKit(project)
      if (isHeld(kit)) throw refuse(409, heldReason(translator(await readUiLanguage()), kit), { ...roomView(id), reason: 'held' })
      return runnable(project)
    },
    // Something goes into the conversation from an external session (WEB-33).
    markExternal: async (id, conversation) => { const room = await roomOf(id); markFor(room, talkOf(room, conversation), true) },
    // The run in the conversation began, took a step or ended: every device is told, also when the state stays as it was.
    async yammyChanged(id, conversation) {
      const room = await roomOf(id)
      settle(room, talkOf(room, conversation), true)
    },
    // The omakase project of the room took a step: every device is told, and the name that its plan settled is the room's.
    async omakaseChanged(id, conversation) {
      const room = await roomOf(id), found = (await projects()).find(project => project.id === id)
      if (found) room.project = { ...room.project, name: found.name }
      settle(room, talkOf(room, conversation), true)
    },
    // The owner took the omakase project of the room over: every conversation of its work is theirs, as after a message there.
    // A turn that works ends by itself.
    async takeTabs(id) {
      const room = await roomOf(id), { conversations: all } = await conversations.list(room.place, { limit: Infinity })
      for (const { id: conversation, mark } of all) if (mark) {
        await takeOver(room, talkOf(room, conversation)).catch(error => process.emitWarning(`A conversation was not taken over: ${oneLine(error)}`))
      }
    },
    // Resolves when the turns that the last server cut are saved.
    cutSaved: () => cut.saved,
    // Resolves when what runs now has ended, the removal at the end of a turn included, or after STOP_MS for each.
    async settled() {
      await frames.ended(STOP_MS)
      // A turn that ended meanwhile has added its removal.
      await frames.ended(STOP_MS)
    },
    // `decided`: with those where an answer to an open proposal waits for the agent tools. The proposal would end with the server.
    answering(decided = true) {
      const waits = new Set(decided ? held.keys(heldDecision) : [])
      const open = [...rooms.values()].flatMap(room => [...room.talks.values()].filter(talk => answers(talk) || talk.approval && waits.has(talk.key)).map(talk => ({ room, talk })))
      const found = new Map([...open, ...[...onWay].filter(({ talk }) => talk)].map(({ room, talk }) => [talk.key, { room, talk }]))
      return [...found.values()].map(({ room, talk }) => ({ project: { id: room.project.id, name: room.project.name }, conversation: talk.id }))
    },
    // The turns, the stored runs and the Yammy runs whose planning agent writes, of all projects (WEB-51):
    // [{ kind: 'turn' | 'run', project: { id, name }, conversation }].
    async working() {
      const turns = this.answering(false).map(turn => ({ kind: 'turn', ...turn }))
      const runs = await Promise.all((await projects()).map(async project => {
        const found = await runsOf(project).catch(() => [])
        for (const planned of [...context.services.yammy?.writes(project.id) ?? [], ...context.services.omakase?.writes(project.id) ?? []]) if (!found.includes(planned)) found.push(planned)
        return found.map(conversation => ({ kind: 'run', project: { id: project.id, name: project.name }, conversation }))
      }))
      return [...turns, ...runs.flat()]
    },
    // What a hand-over asks first (WEB-2): the conversation used last, and whether it would take a request now.
    // `opened`: the room had none, so this one was made for the hand-over.
    async admission(id) {
      const room = await roomOf(id)
      let opened = false
      const talk = await target(room, undefined, (_, made) => { opened = made })
      // Advice needs no conversation that rests.
      return { conversation: talk.id, opened, admitted: admits(room, talk) || Boolean(context.services.omakase?.works(id)), ...view(room, talk) }
    },
    // A hand-over (WEB-2). Only its own conversation holds it back. One that stopped opens again. It counts as the owner's.
    // `author`: PLANNER for a message of the planning agent, with its id as `message`, see `plan`.
    // `fromServer`: the server's own message, such as how a rights request ended. The owner wrote nothing, so a Yammy run there goes on (ARCH-51). No route takes them from a client.
    // With `author`: SERVER it is stored as the server's. It starts a turn or is refused, and never waits.
    send: (id, text, conversation, { author, message, fromServer = false, handover = false, attachments } = {}) => author === PLANNER ? plan(id, text, conversation, { message }) : underway({ talk: null }, async way => {
      const command = text.trimStart().startsWith('/')
      if (attachments && command) return { ok: false, refused: true, status: 'Send attachments with a message.' }
      let advised
      if (!fromServer && context.services.omakase?.works(id)) {
        try { advised = await advise(id, conversation, { text }, { attachments }) }
        catch (error) {
          if (handover) return { ok: false, refused: true, status: oneLine(error) }
          throw error
        }
      }
      if (advised) return { ok: true, ...advised }
      const room = way.room = await roomOf(id), isFree = talk => admits(room, talk)
      let admitted = false, checked, at
      const talk = await target(room, conversation, async talk => {
        if (!isFree(talk)) return
        checked = await checkKit(room, talk)
        markFor(room, talk)
        at = conversations.coming(room.place, talk.id, { fromServer })
        if (!fromServer) way.writes = talk
        admitted = true
        way.talk = talk
      })
      const free = () => admitted && isFree(talk)
      if (!free()) return { ok: false, ...view(room, talk) }
      let own, claimed = fromServer
      for (;;) {
        const session = await arrive(room, talk).catch(error => unlessStale(error, !stands(talk, checked)))
        // Opening can show a question. A run that still works shows when the engine refuses.
        if (!free()) return { ok: false, ...view(room, talk) }
        markFor(room, talk)
        // A turn of another message can have begun and ended while it opened.
        const ready = () => session && talk.session === session && stands(talk, checked)
        const photos = ready() && !claimed ? session.engine.secure?.({ type: 'send', text }) : null
        if (photos !== null) {
          own = withPhotos(await takeOver(room, talk), photos)
          claimed = true
          if (!free()) return { ok: false, ...view(room, talk) }
        }
        if (ready()) return deliver(room, talk, session, { type: 'send', text }, {
          ...own, ...(author === SERVER && { author }), onAccepted: () => renewFiles(room, talk, text, !fromServer, attachments),
        }, fromServer ? undefined : () => conversations.used(room.place, talk.id, at), handover && Boolean(attachments))
        checked = await checkAgain(room, talk)
      }
    }),
    receive: (id, body, { external = false } = {}) => take(id, body, { external }),
    async waiting(id, conversation, waiting) {
      const talk = await target(await roomOf(id), conversation), entry = kept.find(talk.key, waiting)
      const message = talk.session?.engine?.waits(waiting) ?? (entry && asSent(entry))
      if (!message) throw refuse(404, 'This message does not wait any more.')
      return message
    },
    // The commanded conversations that keep the mark of the room from ending now, in the order they were commanded.
    async externalHolders(id) {
      const { rights } = context.services
      if (!rights?.isExternal(id)) return []
      const holder = await markHolder(await roomOf(id))
      return rights.commanded(id).map(holder).filter(Boolean)
    },
    // A new, empty conversation beside the others, or the open empty one (WEB-27). Its first message opens an engine.
    // One from an external session is marked. One from a trusted device can end the mark of the room, so it closes an
    // open empty conversation that is marked and never answers it (WEB-33).
    // `handover`: the lobby opened it for a hand-over, not a trusted device, so the mark of the room stays.
    async newConversation(id, { external = false, handover = false } = {}) {
      const room = await roomOf(id), trusted = !external && !handover
      // Marked before the change, so a failure in between leaves the mark on.
      if (external) context.services.rights?.markExternal(id)
      const passOver = conversation => Boolean(context.services.rights?.commanded(id).includes(conversation))
      const record = await inOrder(room, () => conversations.create(room.place, trusted ? { passOver } : {}))
      if (external) context.services.rights?.markExternal(id, record.id)
      const talk = room.talks.get(record.id)
      // An engine that opened without a message keeps the tool of that time. The message opens one with the settings of now.
      if (talk?.session?.engine && !busy(talk) && stateOf(room, talk) === 'idle') drop(talk)
      // An open page of an earlier client shows one conversation. These frames empty it. Beside an open engine, another
      // `ready` would hide its questions.
      if (!talk?.session) journal.append(room.place, 'frame', { ...room.ready, conversation: record.id }, record.id)
      journal.append(room.place, 'frame', { type: 'history', messages: [] }, record.id)
      // The conversation is there. A mark that cannot be ended now stays.
      if (trusted) await endMark(room).catch(error => process.emitWarning(`The external mark of a room stays: ${error.code ?? error.message}`))
      return record
    },
    // The tool and the model the owner chose for the coordinator of a conversation (WEB-38): a ModelState.
    async model(id, conversation) {
      const room = await roomOf(id), talk = await target(room, conversation)
      return ownerModels.state(talk.key, toolNow(room, talk))
    },
    async chooseModel(id, body) {
      const { conversation, ...choice } = body ?? {}
      const room = await roomOf(id), talk = await target(room, conversation)
      const { conversations: all } = await conversations.list(room.place, { limit: Infinity })
      const now = await ownerModels.choose(talk.key, toolNow(room, talk), choice, all.map(entry => `${id}/${entry.id}`))
      // Automatic starts afresh, without a tool to keep.
      if (choice.choice) automaticTools.set(talk.key, null)
      return now
    },
    // The engine of a conversation went on with another account of its tool.
    routed(id, account, conversation) {
      const session = rooms.get(id)?.talks.get(conversation ?? conversations.last(placeOf(id)))?.session
      if (session) session.account = account
    },
    // Whether something of this name waits for the owner in a conversation. It opens no engine.
    // Without a conversation it stands in the one used last at that time, until it is taken away the same way.
    async flag(id, name, on, conversation = null) {
      const waiting = flags[name], before = waiting.get(id) ?? new Map()
      const stands = before.get(conversation) ?? conversation ?? conversations.last(placeOf(id))
      const now = new Map(before)
      if (on) now.set(conversation, stands)
      else now.delete(conversation)
      if (now.size) waiting.set(id, now)
      else waiting.delete(id)
      try {
        const room = await roomOf(id)
        settle(room, stands ? talkOf(room, stands) : undefined)
      } catch (error) {
        // The project is not registered now. The flag counts when it is again.
        if (error.statusCode !== 404) throw error
      }
    },
    tell: (id, text, conversation) => tell(id, text, conversation),
    // ID → title, of those of `ids` that are conversations of the room, closed ones included (WEB-71).
    async titles(id, ids) {
      const { conversations: all } = await conversations.list(placeOf(id), { limit: Infinity })
      return new Map(all.filter(entry => ids.includes(entry.id)).map(entry => [entry.id, entry.title]))
    },
    shows(id, conversation, preview, { kind, slug, title }) {
      const key = `${id}/${conversation}`, topics = shown.get(key) ?? new Map(), name = `${kind}:${slug}`
      if (!topics.has(name)) topics.set(name, { kind, slug, title, previews: new Set() })
      topics.get(name).previews.add(preview)
      shown.set(key, topics)
      if (!rooms.get(id)?.talks.get(conversation)?.turn) tellShown(id, conversation)
    },
    unshows(id, preview) {
      for (const [key, topics] of shown) {
        if (!key.startsWith(`${id}/`)) continue
        for (const [name, { previews }] of topics) if (previews.delete(preview) && !previews.size) topics.delete(name)
        if (!topics.size) shown.delete(key)
      }
    },
    // An engine watches a run it finds stored, so its end is noticed without a visit. No model is called.
    // It stores the run while the turn still works. The frames show a run only after the turn.
    async resume() {
      const all = await projects()
      for (const project of all) refreshKit(project)
      await Promise.all(all.map(async ({ id, root }) => {
        const { conversations: all } = await conversations.list(placeOf(id), { limit: Infinity })
        if (!all.length) return
        const store = await openConversation(root), running = []
        for (const entry of all) if (await store.runs(entry.id)) running.push(entry.id)
        if (!running.length) return
        const room = await roomOf(id)
        await Promise.allSettled(running.map(conversation => open(room, talkOf(room, conversation))))
      }).map(done => done.catch(() => { /* A conversation that fails to open says so in its own frames. */ })))
    },
    // What waited when the server stopped becomes the next turn of its conversation. In a held room it waits for the update,
    // and the cut turns go on without it. `tries`: project id → the end of the first try to update its older GUSTA.
    async deliverKept(tries = new Map()) {
      if (disposed) return
      delivering = true
      for (const id of tries.keys()) trying.add(id)
      const ids = new Set([...tries.keys(), ...rooms.keys(), ...[...held.keys(), ...goesOn.keys(), ...kept.keys()].map(key => key.split('/')[0])])
      await Promise.all([...ids].map(async id => {
        await tries.get(id)
        trying.delete(id)
        if (disposed) return
        await Promise.all(held.keys(({ key }) => key.startsWith(`${id}/`)).map(giveHeld))
        // What an engine got while no turn could start.
        for (const talk of rooms.get(id)?.talks.values() ?? []) {
          const { session } = talk
          if (session?.engine && session.waiting.size) track(rooms.get(id), talk, session, session.engine.carry(), true)
        }
        await deliverKept(id)
      }))
    },
    // The id of the project whose session holds this token, or undefined.
    projectOfToken(token) {
      const given = digest(token)
      return [...digests].find(([, known]) => known.some(hex => timingSafeEqual(Buffer.from(hex, 'hex'), given)))?.[0]
    },
    // The project is removed, so its sessions, tokens, tabs, model choices, grants and open requests end too. Its history stays.
    async close(id) {
      // First, so that no further proposal of an omakase project begins.
      await context.services.omakase?.leave(id)
      await context.services.yammy?.forget(id)
      const room = rooms.get(id)
      rooms.delete(id)
      const working = [closing.get(id)]
      for (const talk of room?.talks.values() ?? []) {
        for (const session of [talk.session, talk.next]) if (session) working.push(session.ready, ...session.turns)
        drop(talk)
      }
      closing.set(id, Promise.allSettled(working))
      // A request that is on its way makes no tab after this.
      await room?.finding
      endTokens(id)
      ownerModels.forget(id)
      automaticTools.forget(id)
      kept.forget(`${id}/`)
      for (const key of [...goesOn.keys()]) if (key.startsWith(`${id}/`)) goesOn.delete(key)
      held.forget(`${id}/`)
      for (const key of [...shown.keys()]) if (key.startsWith(`${id}/`)) shown.delete(key)
      asking.delete(id)
      for (const known of [kits, kitRead]) known.delete(id)
      for (const name of ['live', 'omakase', 'letter']) flags[name].delete(id)
      // Before the mark of the room ends, which an ending letter keeps (WEB-74).
      context.services.letters?.forget(id)
      await context.services.rights?.forget(id)
      // Ending a waiting request looks the still listed project up again.
      rooms.delete(id)
      conversations.forget(placeOf(id))
    },
    // Resolves once no turn of a closed room of the project works, so that nothing writes its conversations anymore.
    ended: async id => { await closing.get(id) },
    // The workspaces of the room that stay and why, after removing those whose work has landed unless `remove` is false.
    sweepWorkspaces: async (id, options) => sweep(await roomOf(id), options),
    workspaces: async id => unlanded(await roomOf(id)),
    removeWorkspace: async (id, conversation) => removeUnlanded(await roomOf(id), conversation),
    async dispose() {
      const stopped = new Map()
      const add = (talk, entries) => stopped.set(talk.key, [...stopped.get(talk.key) ?? [], ...entries])
      for (const { talk, text, attached } of onWay) {
        if (text) add(talk, [{ id: randomUUID(), text, images: [], ...(attached && { attached }) }])
      }
      for (const { talks } of rooms.values()) for (const talk of talks.values()) add(talk, (talk.session?.engine?.park?.() ?? []).filter(({ again }) => !again))
      kept.stop(stopped)
      disposed = true
      for (const { talks } of rooms.values()) for (const talk of talks.values()) drop(talk)
      rooms.clear()
      await Promise.all([frames.ended(STOP_MS), cut.saved])
    },
  }
}

export function routes(context, service) {
  const { rooms, roomFrame, newRoomConversation, roomWaiting, roomModel, chooseRoomModel, roomWorkspaces, removeRoomWorkspace } = CONTRACT.routes
  return [
    { ...rooms, handler: () => service.list() },
    { ...roomFrame, handler: ({ params, body }) => service.receive(params.id, body) },
    { ...newRoomConversation, handler: ({ params }) => service.newConversation(params.id) },
    { ...roomWaiting, handler: ({ params }) => service.waiting(params.id, params.conversation, params.waiting) },
    { ...roomModel, handler: ({ params, query }) => service.model(params.id, query.get('conversation') ?? undefined) },
    { ...chooseRoomModel, handler: ({ params, body }) => service.chooseModel(params.id, body) },
    { ...roomWorkspaces, handler: ({ params }) => service.workspaces(params.id) },
    { ...removeRoomWorkspace, handler: ({ params }) => service.removeWorkspace(params.id, params.conversation) },
  ]
}
