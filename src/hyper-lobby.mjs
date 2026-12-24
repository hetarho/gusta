import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { accountSignIn, agentCatalog, chatAccountCache } from './agent-catalog.mjs'
import { routeAgent } from './agent-route.mjs'
import { policyFromSettings } from './agent-policy.mjs'
// The lobby: the owner's current conversation with the hyper orchestrator (HYPER-2, HYPER-3).
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { skillBody } from './agent-adapter.mjs'
import { readSetup } from './chat-setup.mjs'
import { editorChat } from './editor-chat.mjs'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { routes as handoverRoutes } from './hyper-handover.mjs'
import { modelChoices } from './hyper-models.mjs'
import { closeCutTurns, openFrames } from './hyper-turns.mjs'
import { accountKey, activeLimits, earliestReset, limitBlocks, limitKey, limitsRuntime, limitTimes, readLimits, routingUsage, usageShare } from './provider-limits.mjs'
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
  let opening = null, engine = null, working = false, disposed = false
  // When the turn began and the route it took. A local command takes none.
  let startedAt, used
  // The route of the last turn, null when no tool could run, and a route that is being worked out before a turn.
  let current = null, routing = null
  // `began`: tells `administer` that its turn started. `attached`: images wait for the owner's message.
  let began = null, attached = false
  // Tells the caller of `administer` how the turn it started ended.
  let ends = null
  // The open turn the owner started, as the journal id of their message. `owned`: that message is on its way.
  let turn = null, owned = false
  // Messages that wait for the engine to open.
  let arriving = 0
  // The conversation the lobby is on. Without one the engine takes the newest of the root folder.
  const choiceFile = path.join(lobbyDirectory(env), 'conversation.json')
  let conversation = storedChoice()
  // What the engine said it can do, for the frames of a new conversation.
  let lastReady = { type: 'ready' }
  const frames = openFrames()
  closeCutTurns(journal, stream => stream === STREAM)

  // A missing or damaged file only loses the choice.
  function storedChoice() {
    try {
      const id = JSON.parse(readFileSync(choiceFile, 'utf8'))?.conversation
      return typeof id === 'string' ? id : undefined
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined
      throw error
    }
  }

  function remember(id) {
    if (!id || id === conversation) return
    conversation = id
    try {
      mkdirSync(path.dirname(choiceFile), { recursive: true, mode: 0o700 })
      writeFileSync(`${choiceFile}.tmp`, JSON.stringify({ conversation }) + '\n', { mode: 0o600 })
      renameSync(`${choiceFile}.tmp`, choiceFile)
    } catch (error) { process.emitWarning(`The hyper orchestrator cannot write ${choiceFile}: ${error.code}`) }
  }

  function emit(frame) {
    if (frame.type === 'ready') {
      const { conversation: id, ...rest } = frame
      // The engine opens a blank conversation under an id of its own when the store does not hold the one asked for.
      remember(id)
      lastReady = rest
    }
    // Waiting messages are the owner's, also one that was passed on and came back unread: the next turn is theirs.
    if (frame.type === 'waiting' && frame.delivered) owned = true
    if (frame.type === 'start') { working = true; startedAt = clock(); used = null; began?.() }
    if (frame.type === 'answer' && !frame.error && used) services?.notices?.worked?.({ tool: used.tool, account: used.account, startedAt })
    if (['answer', 'fatal'].includes(frame.type)) {
      working = false
      const done = ends
      ends = null
      done?.(frame.type === 'answer' && !frame.error)
      turn = null
    }
    const id = journal.append(STREAM, 'frame', frame)
    // A turn the server starts for itself is not the owner's, whatever their message is doing (HYPER-22).
    if (frame.type === 'start') {
      turn = owned && !began ? { id } : null
      owned = false
    }
    // The lobby belongs to no project.
    if (frame.failure?.kind === 'auth') journal.append('system', 'accounts', { signIn: { tool: frame.failure.tool, account: frame.failure.account, project: null } })
  }
  let setupRead, checkSignIn = false
  const chooseAccount = chatAccountCache(() => (deps.agentCatalog ?? agentCatalog)({ targetRoot: root, env: cleaned }))
  const cleaned = { ...env }
  for (const key of NOT_INHERITED) delete cleaned[key]
  const ownerModels = modelChoices({
    file: path.join(lobbyDirectory(env), 'models.json'), clock,
    catalog: () => (deps.agentCatalog ?? agentCatalog)({ targetRoot: root, env: cleaned }, { limits: () => null }),
    announce: (_, now) => { if (!disposed) journal.append(STREAM, 'model', now) },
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
  const nextRoute = () => routing ??= ownerModels.turn(STREAM).then(models => select(undefined, models))
    .finally(() => { routing = null })
  // A usage limit leaves the tool in place: it can hold for one model only, and the owner then chooses another (HYPER-38).
  const usableRoute = () => nextRoute().then(({ route, unready }) => unready ? null : route, error => {
    if (error.statusCode) return error.route ?? null
    throw error
  })
  const toolNow = { known: () => current?.tool, find: async () => (await usableRoute())?.tool ?? null }
  function runsOn(route) {
    current = route
    ownerModels.ran(STREAM, route?.tool ?? null)
  }
  // The owner can sign out of the tool outside a turn. What was read while it was signed in then no longer counts.
  // Only this tool is asked: reading every tool again takes seconds.
  async function checkSignedIn() {
    if (working) return
    const before = current, route = before ?? await usableRoute()
    if (!route) return
    const signedIn = await signIn(route.tool, route.account ?? DEFAULT_ACCOUNT, { env: cleaned, cwd: root }).catch(() => null)
    if (signedIn !== false) return
    setupRead = routing = null
    chooseAccount.outdate()
    // A turn can have taken another route meanwhile.
    if (current === before) current = null
  }
  async function open() {
    const [{ route }, skill, language] = await Promise.all([nextRoute(),
      readFile(new URL('../skills/gusta-hyper/SKILL.md', import.meta.url), 'utf8'), readUiLanguage()])
    const opened = await openChat({ targetRoot: root, env: cleaned, emit, language, instructions: skillBody(skill),
      provider: route.tool, account: route.account, modelChoice: () => ownerModels.turn(STREAM),
      async selectRoute(failed, models) {
        const { route, unready } = await select(failed, models).catch(error => {
          if (error.statusCode) runsOn(error.route ?? null)
          throw error
        })
        used = route
        runsOn(unready ? null : route)
        return used
      },
      // The administrator works with commands, and nobody can answer a permission prompt from the phone (HYPER-17).
      // The web client shows option buttons (ARCH-23), passed messages (ARCH-13) and the model of a turn (HYPER-38).
      conversation, lobby: true, limitsDirectory: lobbyDirectory(cleaned), access: 'bypass', accepts: ['choices', 'passed', 'model'] })
    if (disposed) opened.dispose()
    return engine = opened
  }
  // A failed opening is tried again with the next message.
  const ready = () => opening ??= open().catch(error => {
    opening = null
    emit({ type: 'fatal', text: error.message.slice(0, 1000) })
    throw error
  })
  function forward(chat, frame) {
    const done = chat.receive(frame).catch(error => emit({ type: 'fatal', text: error.message.slice(0, 1000) }))
    frames.add(done)
    return done
  }

  return {
    // Resolves when the engine has taken the frame. The turn it starts reports through the journal.
    async receive(frame) {
      if (!CLIENT_FRAMES.includes(frame?.type)) refuse(400, 'The lobby does not take this frame.')
      // The root folder is not a project: it has no settings file of its own.
      if (frame.type === 'saveSetup' && frame.global !== true) refuse(400, 'The lobby saves settings for all projects only.')
      const message = frame.type === 'send' ? 1 : 0
      let chat
      arriving += message
      // A new conversation can drop the engine while this waits for it.
      try { do chat = await ready(); while (chat !== engine && !disposed) }
      finally { arriving -= message }
      if (disposed) refuse(409, 'The hyper orchestrator is stopping.')
      if (['send', 'attach'].includes(frame.type)) attached = frame.type === 'attach'
      // A button on the owner's screens arrives as `send` too (ARCH-17). A message the engine drops starts no turn.
      // A message sent mid-turn waits in the engine and starts its turn later (ARCH-13).
      if (frame.type !== 'send' || working) return void forward(chat, frame)
      owned = true
      forward(chat, frame).then(() => { owned = false })
    },
    // The model the owner chose for the administrator (HYPER-38): { tool, model, models }.
    model: () => checkSignedIn().then(() => ownerModels.state(STREAM, toolNow)),
    chooseModel: body => checkSignedIn().then(() => ownerModels.choose(STREAM, toolNow, body)),
    // {id} while a turn the owner started is open, else null.
    turn: () => turn,
    // Whether a turn runs or a message for one is on its way: a move that restarts the server waits for it (HYPER-20).
    answering: () => Boolean(working || owned || began || arriving),
    // Work the server hands to the administrator. It is not the owner's message.
    // Resolves to whether the lobby took it: false while it answers another message or stops.
    // `ended` then hears once whether that turn went through.
    async administer(text, ended) {
      const free = () => !disposed && !working && !attached
      if (!free()) return false
      let chat
      do chat = await ready()
      while (chat !== engine && !disposed)
      if (!free()) return false
      try {
        return await new Promise(resolve => {
          began = () => {
            ends = ended
            resolve(true)
          }
          forward(chat, { type: 'send', text }).then(() => resolve(false))
        })
      } finally { began = null }
    },
    // Puts the lobby on a new, empty conversation. The earlier one stays in the store (HYPER-24).
    // No engine opens here: the next message opens it.
    async newConversation() {
      const busy = () => working || owned || began || attached
      while (!busy() && opening && !engine) await opening.catch(() => {})
      if (disposed) refuse(409, 'The hyper orchestrator is stopping.')
      if (busy()) {
        const t = translator(await readUiLanguage())
        refuse(409, t('The lobby is answering a message. Start a new conversation when it is done.', '로비가 메시지에 답하고 있습니다. 답변이 끝난 뒤 새 대화를 시작하세요.'), { state: 'working' })
      }
      engine?.dispose()
      engine = opening = null
      remember(randomUUID())
      emit(lastReady)
      emit({ type: 'history', messages: [] })
    },
    async dispose() {
      disposed = true
      engine?.dispose()
      await frames.ended(STOP_MS)
    },
  }
}

// The hand-over routes have no service of their own, so the lobby mounts them.
export const routes = (context, lobby) => [
  { ...CONTRACT.routes.lobbyFrame, handler: ({ body }) => lobby.receive(body) },
  { ...CONTRACT.routes.newLobbyConversation, handler: () => lobby.newConversation() },
  { ...CONTRACT.routes.lobbyModel, handler: () => lobby.model() },
  { ...CONTRACT.routes.chooseLobbyModel, handler: ({ body }) => lobby.chooseModel(body) },
  ...handoverRoutes(context),
]
