import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { accountSignIn, agentCatalog, chatAccountCache } from './agent-catalog.mjs'
import { routeAgent } from './agent-route.mjs'
import { policyFromSettings } from './agent-policy.mjs'
// The lobby: the owner's conversations with the hyper orchestrator (HYPER-2, HYPER-3), each with an engine of its own
// (HYPER-39).
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { skillBody } from './agent-adapter.mjs'
import { readSetup } from './chat-setup.mjs'
import { openConversation } from './conversations.mjs'
import { editorChat } from './editor-chat.mjs'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { routes as handoverRoutes } from './hyper-handover.mjs'
import { modelChoices } from './hyper-models.mjs'
import { CONVERSATION_ENV, endCutTurns, openFrames } from './hyper-turns.mjs'
import { accountKey, activeLimits, earliestReset, limitBlocks, limitKey, limitsRuntime, limitTimes, readLimits, routingUsage, usageShare } from './provider-limits.mjs'
import { agentGuard } from './secret-guard.mjs'
import { readSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const STREAM = 'lobby'
// How long a stop waits for the agent of an open turn to end. The engine kills it after 1.5 seconds.
const STOP_MS = 5000
// A nested session refuses to open. GUSTA_HYPER marks a project's room, which the lobby is not.
const NOT_INHERITED = ['GUSTA_ORCHESTRATOR', 'GUSTA_VIBE_UNIT', 'GUSTA_ROLE', 'GUSTA_HYPER']
const CLIENT_FRAMES = ['send', 'attach', 'decision', 'interrupt', 'stopRun', 'runStatus', 'withdraw', 'language', 'setup', 'saveSetup', 'models']

// `route`: for the server only, the tool a refused turn would have run on.
const refuse = (statusCode, message, data, route = null) => { throw Object.assign(new Error(message), { statusCode, data, route }) }

// The `orchestrator` setting first, then the policy's order, within the tools the `agents` policy allows (ARCH-15).
// A tool that is not ready here or is past the switch rule goes behind the others.
export function lobbyProvider(configured, { policy, tools }) {
  const known = new Map(tools.map(entry => [entry.tool, entry]))
  const order = [...policy.tools].sort((a, b) => Number(b === configured) - Number(a === configured))
  const ready = order.filter(tool => known.get(tool)?.available)
  return ready.find(tool => policy.switchAt === null || !(known.get(tool).usage?.percent >= policy.switchAt)) ?? ready[0] ?? order[0]
}

export const lobbyDirectory = env => path.join(hyperStateDir(env), 'lobby')

export async function accountUsage({ env = process.env, services, deps = {} }) {
  const { limitsRuntime: runtime = limitsRuntime, readLimits: read = readLimits } = deps
  const projects = await services?.projects?.list() ?? []
  const stores = await Promise.all([
    ...projects.map(async ({ root }) => {
      const directory = await runtime(root)
      return directory ? read(directory) : null
    }),
    read(lobbyDirectory(env)),
  ])
  const usage = Object.create(null), limits = new Map()
  const time = entry => Date.parse(entry.at ?? entry.since ?? entry.resetAt)
  for (const store of stores) {
    for (const [key, entry] of Object.entries(store?.usage ?? {})) {
      const id = key.includes('/') ? key : accountKey(key)
      if (!usage[id] || time(entry) >= time(usage[id])) usage[id] = entry
    }
    for (const entry of store?.entries ?? []) {
      const id = limitKey(entry), previous = limits.get(id)
      if (!previous || time(entry) >= time(previous)) limits.set(id, entry)
    }
  }
  return { usage, entries: [...limits.values()] }
}

export function create({ env, root, journal, services, clock = Date.now, deps = {} }) {
  const { editorChat: openChat = editorChat, readSetup: setup = readSetup, accountSignIn: signIn = accountSignIn } = deps
  const { conversations } = services
  const cleaned = { ...env }
  for (const key of NOT_INHERITED) delete cleaned[key]
  // Conversation id → its state here. An engine stays until the server stops, also with its tab closed: its native
  // session is the context of the conversation.
  const talks = new Map()
  let disposed = false
  // Messages that wait for their conversation or its engine.
  let arriving = 0
  // What an engine said it can do, for the frames of a new conversation.
  let lastReady = { type: 'ready' }
  const frames = openFrames()
  const saved = Promise.all(endCutTurns(journal, stream => stream === STREAM).map(turn => saveCut(turn)
    .catch(error => process.emitWarning(`The hyper orchestrator cannot save a cut turn: ${error.code ?? error.name}`))))

  // The engine leaves a turn that ended with its server to this one (HYPER-25).
  async function saveCut({ conversation, at, request }) {
    // An earlier version named no conversation in its events. It had the one in the project folder.
    const id = conversation ?? conversations.folder(STREAM)
    if (!id || request === null) return
    // A message that holds a secret is never kept. The engine may not have come to refuse it.
    try { (await agentGuard(root, cleaned))(request) } catch { return }
    const chat = await openConversation(root, id, { keepId: true })
    const last = (await chat.read(id))?.turns.at(-1)
    // Its answer was saved just before the server ended.
    if (last && !last.ended && last.at >= at) return
    await chat.appendEnded({ request, at, ended: 'cut' })
  }

  function talkOf(id) {
    if (!talks.has(id)) talks.set(id, {
      id, key: `${STREAM}/${id}`, opening: null, engine: null,
      working: false, failed: false, approval: false,
      // When the turn began and the route it took. A local command takes none.
      startedAt: undefined, used: null,
      // The route of the last turn, null when no tool could run, and a route that is being worked out before a turn.
      current: null, routing: null,
      // `began`: tells `administer` that its turn started. `attached`: images wait for the owner's message.
      began: null, attached: false,
      // Tells the caller of `administer` how the turn it started ended.
      ends: null,
      // The open turn the owner started, as the journal id of their message. `owned`: that message is on its way.
      turn: null, owned: false,
    })
    return talks.get(id)
  }

  // The conversation an id from outside names, or the one used last. In the order asked, so that the frames of one
  // conversation keep theirs.
  let finding = Promise.resolve()
  function target(asked) {
    const found = finding.then(async () => talks.get(asked) ??
      talkOf(await conversations.resolve(STREAM, asked) ?? (await conversations.create(STREAM)).id))
    finding = found.catch(() => {})
    return found
  }

  function settle(talk) {
    const state = talk.failed ? 'stopped' : talk.working ? 'working' : talk.approval ? 'question' : 'idle'
    conversations.setState(STREAM, talk.id, { state })
  }

  function emit(talk, frame) {
    if (frame.type === 'ready') {
      lastReady = frame
      talk.failed = false
    }
    // Waiting messages are the owner's, also one that was passed on and came back unread: the next turn is theirs.
    if (frame.type === 'waiting' && frame.delivered) talk.owned = true
    if (frame.type === 'start') {
      Object.assign(talk, { working: true, failed: false, approval: false, startedAt: clock(), used: null })
      talk.began?.()
    }
    if (frame.type === 'answer' && !frame.error && talk.used) services.notices?.worked?.({ tool: talk.used.tool, account: talk.used.account, startedAt: talk.startedAt })
    if (['answer', 'fatal'].includes(frame.type)) {
      const done = talk.ends
      Object.assign(talk, { working: false, failed: frame.type === 'fatal', approval: Boolean(frame.approval), ends: null, turn: null })
      done?.(frame.type === 'answer' && !frame.error)
    }
    const id = journal.append(STREAM, 'frame', frame, talk.id)
    // A turn the server starts for itself is not the owner's, whatever their message is doing (HYPER-22).
    if (frame.type === 'start') {
      talk.turn = talk.owned && !talk.began ? { id } : null
      talk.owned = false
    }
    if (['ready', 'start', 'answer', 'fatal'].includes(frame.type)) settle(talk)
    // The lobby belongs to no project.
    if (frame.failure?.kind === 'auth') journal.append('system', 'accounts', { signIn: { tool: frame.failure.tool, account: frame.failure.account, project: null } })
  }
  let setupRead, checkSignIn = false
  const chooseAccount = chatAccountCache(() => (deps.agentCatalog ?? agentCatalog)({ targetRoot: root, env: cleaned }))
  const ownerModels = modelChoices({
    file: path.join(lobbyDirectory(env), 'models.json'), clock,
    catalog: () => (deps.agentCatalog ?? agentCatalog)({ targetRoot: root, env: cleaned }, { limits: () => null }),
    announce: (key, now) => { if (!disposed) journal.append(STREAM, 'model', now, key.slice(STREAM.length + 1)) },
  })
  // `models`: the owner's choices as the turn started. A limit of one's family counts against its tool.
  async function select(failed, models) {
    const env = cleaned
    const [{ values, settings }, limits] = await Promise.all([readSettings({ root }), accountUsage({ env, services, deps })])
    const now = clock()
    const policy = policyFromSettings(settings)
    const entries = accounts()
    const held = activeLimits(limits, now)
    if (failed) checkSignIn = true
    if (entries.length || policy.excludedAccounts?.length || held.length || checkSignIn) {
      const tools = [...policy.tools].sort((a, b) => Number(b === values.orchestrator) - Number(a === values.orchestrator))
      const scopedPolicy = { ...policy, tools }
      const usage = routingUsage(limits, tools, now), blocked = limitBlocks(held)
      let limited = null
      const route = await chooseAccount({ entries, policy: scopedPolicy, failed }, (catalog, signedOut) => {
        const pick = blocks => routeAgent({ role: 'coordinator', policy: scopedPolicy, catalog, usage, models, blocked: [...blocks, ...signedOut] }).chosen
        const chosen = pick(blocked)
        // First a tool that a limit holds for some models only: the owner can go on with another of them.
        limited = chosen ? null : pick(blocked.filter(({ family }) => !family)) ?? pick([])
        return chosen
      })
      if (!route && limited) {
        const allowed = held.filter(({ tool, account }) => tools.includes(tool) && !policy.excludedAccounts?.includes(accountKey(tool, account)))
        const until = limitTimes(allowed, now), t = translator(await readUiLanguage())
        refuse(409, t(`Every allowed account is at its usage limit until ${until}.`, `허용된 모든 계정이 사용량 한도입니다. ${until}까지 쓸 수 없습니다.`),
          { resetAt: new Date(earliestReset(allowed)).toISOString() }, limited)
      }
      if (!route) refuse(409, 'No signed-in account is available under the agents policy.')
      return { route }
    }
    const choices = await (setupRead ??= setup({ root, env }).catch(error => { setupRead = null; throw error }))
    const tools = choices.tools.map(entry => {
      const percent = usageShare(limits, entry.tool, now)
      return { ...entry, usage: percent === null ? null : { percent } }
    })
    const allowed = choices.policy.source ? policy : choices.policy
    const unready = !tools.some(entry => entry.available && allowed.tools.includes(entry.tool))
    // The owner can sign in or install a tool at any time, so this answer is not kept.
    if (unready) setupRead = null
    return { route: { tool: lobbyProvider(values.orchestrator, { tools, policy: allowed }) }, unready }
  }
  // The route a turn would take now. `unready`: no tool can run, and a turn on this route lets the tool say why.
  const nextRoute = talk => talk.routing ??= ownerModels.turn(talk.key).then(models => select(undefined, models))
    .finally(() => { talk.routing = null })
  // A usage limit leaves the tool in place: it can hold for one model only, and the owner then chooses another (HYPER-38).
  const usableRoute = talk => nextRoute(talk).then(({ route, unready }) => unready ? null : route, error => {
    if (error.statusCode) return error.route ?? null
    throw error
  })
  const toolNow = talk => ({ known: () => talk.current?.tool, find: async () => (await usableRoute(talk))?.tool ?? null })
  function runsOn(talk, route) {
    talk.current = route
    ownerModels.ran(talk.key, route?.tool ?? null)
  }
  // The owner can sign out of the tool outside a turn. What was read while it was signed in then no longer counts.
  // Only this tool is asked: reading every tool again takes seconds.
  async function checkSignedIn(talk) {
    if (talk.working) return
    const before = talk.current, route = before ?? await usableRoute(talk)
    if (!route) return
    const signedIn = await signIn(route.tool, route.account ?? DEFAULT_ACCOUNT, { env: cleaned, cwd: root }).catch(() => null)
    if (signedIn !== false) return
    setupRead = talk.routing = null
    chooseAccount.outdate()
    // A turn can have taken another route meanwhile.
    if (talk.current === before) talk.current = null
  }
  async function open(talk) {
    const [{ route }, skill, language] = await Promise.all([nextRoute(talk),
      readFile(new URL('../skills/gusta-hyper/SKILL.md', import.meta.url), 'utf8'), readUiLanguage(), saved])
    const opened = await openChat({ targetRoot: root, env: { ...cleaned, [CONVERSATION_ENV]: talk.id }, emit: frame => emit(talk, frame), language, instructions: skillBody(skill),
      provider: route.tool, account: route.account, modelChoice: () => ownerModels.turn(talk.key),
      async selectRoute(failed, models) {
        const { route, unready } = await select(failed, models).catch(error => {
          if (error.statusCode) runsOn(talk, error.route ?? null)
          throw error
        })
        talk.used = route
        runsOn(talk, unready ? null : route)
        return route
      },
      // The administrator works with commands, and nobody can answer a permission prompt from the phone (HYPER-17).
      // The web client shows option buttons (ARCH-23), passed messages (ARCH-13) and the model of a turn (HYPER-38).
      conversation: talk.id, keepId: true, whole: true, lobby: true, limitsDirectory: lobbyDirectory(cleaned), access: 'bypass', accepts: ['choices', 'passed', 'model'] })
    if (disposed) opened.dispose()
    return talk.engine = opened
  }
  // A failed opening is tried again with the next message.
  const ready = talk => talk.opening ??= open(talk).catch(error => {
    talk.opening = null
    emit(talk, { type: 'fatal', text: error.message.slice(0, 1000) })
    throw error
  })
  function forward(talk, frame) {
    const done = talk.engine.receive(frame).catch(error => emit(talk, { type: 'fatal', text: error.message.slice(0, 1000) }))
    frames.add(done)
    return done
  }

  return {
    // Resolves when the engine has taken the frame. The turn it starts reports through the journal.
    async receive(body) {
      const { conversation, ...frame } = body ?? {}
      if (!CLIENT_FRAMES.includes(frame.type)) refuse(400, 'The lobby does not take this frame.')
      // The root folder is not a project: it has no settings file of its own.
      if (frame.type === 'saveSetup' && frame.global !== true) refuse(400, 'The lobby saves settings for all projects only.')
      const message = frame.type === 'send' ? 1 : 0
      let talk
      arriving += message
      try {
        talk = await target(conversation)
        // A closed conversation is a tab again before its engine opens.
        if (message) conversations.used(STREAM, talk.id)
        await ready(talk)
      } finally { arriving -= message }
      if (disposed) refuse(409, 'The hyper orchestrator is stopping.')
      if (['send', 'attach'].includes(frame.type)) talk.attached = frame.type === 'attach'
      // A button on the owner's screens arrives as `send` too (ARCH-17). A message the engine drops starts no turn.
      // A message sent mid-turn waits in the engine and starts its turn later (ARCH-13).
      if (frame.type !== 'send' || talk.working) return void forward(talk, frame)
      talk.owned = true
      forward(talk, frame).then(() => { talk.owned = false })
    },
    // The model the owner chose for the administrator in a conversation (HYPER-38): { tool, model, models }.
    async model(conversation) {
      const talk = await target(conversation)
      await checkSignedIn(talk)
      return ownerModels.state(talk.key, toolNow(talk))
    },
    async chooseModel(body) {
      const { conversation, ...choice } = body ?? {}
      const talk = await target(conversation)
      await checkSignedIn(talk)
      const { conversations: all } = await conversations.list(STREAM, { limit: Infinity })
      return ownerModels.choose(talk.key, toolNow(talk), choice, all.map(({ id }) => `${STREAM}/${id}`))
    },
    // {id} while a turn the owner started is open in this conversation, else null.
    turn: conversation => talks.get(conversation)?.turn ?? null,
    // Whether a turn runs or a message for one is on its way: a move that restarts the server waits for it (HYPER-20).
    answering: () => arriving > 0 || [...talks.values()].some(({ working, owned, began }) => working || owned || began),
    // Work the server hands to the administrator, in the conversation used last. It is not the owner's message.
    // Resolves to whether the lobby took it: false while that conversation answers another message, or the lobby stops.
    // `ended` then hears once whether that turn went through.
    async administer(text, ended) {
      if (disposed) return false
      const talk = await target()
      const free = () => !disposed && !talk.working && !talk.attached
      if (!free()) return false
      await ready(talk)
      if (!free()) return false
      try {
        return await new Promise(resolve => {
          talk.began = () => {
            talk.ends = ended
            resolve(true)
          }
          forward(talk, { type: 'send', text }).then(() => resolve(false))
        })
      } finally { talk.began = null }
    },
    // A new, empty conversation beside the others, or the open empty one (HYPER-24). Its first message opens an engine.
    async newConversation() {
      if (disposed) refuse(409, 'The hyper orchestrator is stopping.')
      const record = await conversations.create(STREAM)
      // An open page of an earlier client shows one conversation. These frames empty it.
      journal.append(STREAM, 'frame', { ...lastReady, conversation: record.id }, record.id)
      journal.append(STREAM, 'frame', { type: 'history', messages: [] }, record.id)
      return record
    },
    async dispose() {
      disposed = true
      for (const { engine } of talks.values()) engine?.dispose()
      await Promise.all([frames.ended(STOP_MS), saved])
    },
  }
}

// The hand-over routes have no service of their own, so the lobby mounts them.
export const routes = (context, lobby) => [
  { ...CONTRACT.routes.lobbyFrame, handler: ({ body }) => lobby.receive(body) },
  { ...CONTRACT.routes.newLobbyConversation, handler: () => lobby.newConversation() },
  { ...CONTRACT.routes.lobbyModel, handler: ({ query }) => lobby.model(query.get('conversation') ?? undefined) },
  { ...CONTRACT.routes.chooseLobbyModel, handler: ({ body }) => lobby.chooseModel(body) },
  ...handoverRoutes(context),
]
