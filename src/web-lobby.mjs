import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { accountSignIn, agentCatalog, chatAccountCache } from './agent-catalog.mjs'
import { routeAgent } from './agent-route.mjs'
import { minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { readStrengths } from './agent-strengths.mjs'
// The lobby: the owner's conversations with the administrator (WEB-2, WEB-3), each with an engine of its own
// (WEB-39).
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { skillBody } from './agent-adapter.mjs'
import { filesIn, useFiles } from './chat-files.mjs'
import { readSetup } from './chat-setup.mjs'
import { ownSetting } from './own-model.mjs'
import { asSent, editorChat, fileCountRefusal, waitingFrame } from './editor-chat.mjs'
import { guardText } from './chat.mjs'
import { ENV, envNames, underBothNames } from './env-names.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { waitsForTools } from './web-owner-view.mjs'
import { routes as handoverRoutes } from './web-handover.mjs'
import { chosenRefusal, modelChoices, toolCatalog } from './web-models.mjs'
import { CONVERSATION_ENV, endCutTurns, goingOn, openFrames } from './web-turns.mjs'
import { asProjectUser, projectAccess } from './host-users.mjs'
import { heldDecision, heldFrames, keptMessages, proposalGone } from './web-waiting.mjs'
import { conversationTools, runnableLabels, scoreConversation, toolOrder } from './orchestrator-tool.mjs'
import { readRanking } from './route-score.mjs'
import { accountKey, earliestReset, latestLimits, limitBlocks, limitHolds, limitsRuntime, limitTimes, readLimits, routingLimits } from './provider-limits.mjs'
import { readSettings } from './settings.mjs'
import { agentGuard } from './secret-guard.mjs'
import { shareUsage } from './usage-read.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const STREAM = 'lobby'
// How long a stop waits for the agent of an open turn to end. The engine kills it after 1.5 seconds.
const STOP_MS = 5000
// A nested session refuses to open. The server's mark is that of a project's room, which the lobby is not.
const NOT_INHERITED = ['GUSTA_ORCHESTRATOR', 'GUSTA_VIBE_UNIT', 'GUSTA_ROLE', ...envNames(ENV.mark)]
const CLIENT_FRAMES = ['send', 'attach', 'decision', 'interrupt', 'stopRun', 'runStatus', 'withdraw', 'language', 'setup', 'saveSetup', 'models']

// `route`: for the server only, the tool a refused turn would have run on.
const refuse = (statusCode, message, data, route = null) => { throw Object.assign(new Error(message), { statusCode, data, route }) }

// The `orchestrator` setting first, then the policy's order, within the tools the `agents` policy allows (ARCH-15).
// A tool that is not ready here or is past the switch rule goes behind the others. The lobby asks it when no tool can run.
export function lobbyProvider(configured, { policy, tools }) {
  const known = new Map(tools.map(entry => [entry.tool, entry]))
  const order = [...policy.tools].sort((a, b) => Number(b === configured) - Number(a === configured))
  const ready = order.filter(tool => known.get(tool)?.available)
  return ready.find(tool => policy.switchAt === null || !(known.get(tool).usage?.percent >= policy.switchAt)) ?? ready[0] ?? order[0]
}

// How an automatic conversation goes on by the stored figures (ARCH-52), as { order, record }: the tools with the best
// first, and what scoreConversation says of them. null: no tool can run.
// `runnable`: [{ tool, labels }] in the order of the policy, the accounts of each that can run.
function automaticTool({ runnable, ...figures }) {
  if (!runnable.some(({ labels }) => labels.length)) return null
  const record = scoreConversation({ tools: runnable, ...figures })
  return { order: toolOrder(record), record }
}

export const lobbyDirectory = env => path.join(webStateDir(env), 'lobby')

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
  return latestLimits(stores)
}

// How long the write of one project's limits record may take.
export const SHARE_MS = 15_000

// Runs `argv` in `cwd` with `input` on its standard input. The time limit ends the process.
const fed = (argv, { cwd, input, timeout }) => new Promise((resolve, reject) => {
  const child = execFile(argv[0], argv.slice(1), { cwd, env: { PATH: process.env.PATH }, timeout, windowsHide: true }, error => error ? reject(error) : resolve())
  // A command that ends early closes the pipe. Its exit code tells.
  child.stdin?.on('error', () => {}).end(input)
})
function within(promise, ms) {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('not in time')), ms) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}
// The figures of a limits record as a list of { tool, account, percent, resetAt, at, windows }, one per account.
function figuresOf(store) {
  const latest = new Map()
  for (const [key, seen] of Object.entries(store?.usage ?? {})) {
    const id = key.includes('/') ? key : accountKey(key), [tool, account] = id.split('/')
    if (!(Date.parse(latest.get(id)?.at) > Date.parse(seen.at))) latest.set(id, { tool, account, ...seen })
  }
  return [...latest.values()]
}

// Writes usage figures the server read into the limits record of the projects it hosts, where their routing reads
// them (ARCH-16). `figures`: [{ tool, account, percent, resetAt, at, windows }], by default what the server's own
// record holds. `projects`: [{ name, root }], by default every hosted one. No tool is asked for it.
// With the two users `gusta accounts record` of the copy the rooms run writes as the project user (ARCH-18).
// It never throws: a project whose write fails or is late keeps its record and is named in one warning.
// Answers the names of the projects it wrote. deps: shareUsage(project, figures) replaces the write, shareMs the
// time limit, projectAccess, asProjectUser and feed (the process with standard input) their defaults.
export async function shareAccountUsage({ env = process.env, services, deps = {} }, figures = null, projects = null) {
  const { readLimits: read = readLimits, shareMs = SHARE_MS, projectAccess: access = projectAccess, asProjectUser: command = asProjectUser, feed = fed } = deps
  const written = []
  try {
    const list = figures ?? figuresOf(await read(lobbyDirectory(env)))
    if (!list.length) return written
    const hosted = projects ?? await services?.projects?.list() ?? []
    if (!hosted.length) return written
    let write = deps.shareUsage
    if (!write) {
      const users = await access({ env })
      const input = JSON.stringify({ figures: list })
      write = users
        ? async ({ root }) => {
          const argv = await command([path.join(users.copy, 'bin/node'), path.join(users.copy, 'gusta/bin/gusta.mjs'), 'accounts', 'record'])
          if (!argv) throw new Error('no project user')
          return feed(argv, { cwd: root, input, timeout: shareMs })
        }
        : ({ root }) => shareUsage({ cwd: root }, list)
    }
    // One after another: each is a process or a read and a write of a file.
    for (const project of hosted) {
      try {
        await within(Promise.resolve().then(() => write(project, list)), shareMs)
        written.push(project.name)
      } catch { process.emitWarning(`The usage figures were not written into the limits record of the project ${project.name}.`) }
    }
  } catch (error) { process.emitWarning(`The usage figures were not written into the projects' limits records: ${error?.name ?? 'Error'} ${error?.code ?? ''}`) }
  return written
}

// Hands the table of model strengths to the project user of a server with the two users, whose sessions read a file of
// that user (ARCH-45). It goes alone and once, not per project, to `gusta agents strengths take` of the copy the rooms
// run, which checks it again. Without the two users every session reads the server's own file.
// It never throws: a failure is one warning, and the project user keeps the table it has.
// Answers whether the table was handed over. deps: projectAccess and shareMs replace the defaults.
export async function shareStrengths({ env = process.env, deps = {} }) {
  const { projectAccess: access = projectAccess, shareMs = SHARE_MS } = deps
  try {
    const users = await access({ env })
    if (!users) return false
    const { schemaVersion, date, entries, ranking } = await readStrengths()
    const { code } = await within(users.as([path.join(users.copy, 'bin/node'), path.join(users.copy, 'gusta/bin/gusta.mjs'), 'agents', 'strengths', 'take'],
      { input: JSON.stringify({ schemaVersion, date, entries, ranking }), timeout: shareMs }), shareMs)
    if (code !== 0) throw new Error(`exit code ${code}`)
    return true
  } catch (error) {
    process.emitWarning(`The table of model strengths did not reach the project sessions: ${String(error?.message ?? error).split('\n')[0]}`)
    return false
  }
}

export function create({ env, root, journal, services, clock = Date.now, deps = {} }) {
  const { editorChat: openChat = editorChat, readSetup: setup = readSetup, accountSignIn: signIn = accountSignIn, ownModel = ownSetting } = deps
  const { conversations } = services
  const cleaned = { ...env }
  for (const key of NOT_INHERITED) delete cleaned[key]
  // Conversation id → its state here. An engine stays until the server stops, also with its tab closed: its native
  // session is the context of the conversation.
  const talks = new Map()
  let disposed = false
  // Whether a restart is about to cut what starts now (WEB-20).
  const paused = () => Boolean(services.owner?.paused?.())
  // Messages that wait for their conversation or its engine, as { id } of the conversation, null while it is not known.
  const arriving = new Set()
  // What waited when the server stopped, by conversation, until its engine has delivered it.
  const kept = keptMessages({ env, name: STREAM })
  conversations.waitingSource?.('lobby', () => kept.keys())
  const showKept = id => { for (const frame of kept.frames(id)) journal.append(STREAM, 'frame', frame, id) }
  // What an engine said it can do, for the frames of a new conversation.
  let lastReady = { type: 'ready' }
  const frames = openFrames()
  const filesFolder = path.join(lobbyDirectory(env), 'files')
  let fileUse = Promise.resolve()
  function renewFiles(talk, text) {
    if (String(text ?? '').trimStart().startsWith('/')) return
    const ids = filesIn(text, { folder: filesFolder }).map(({ id }) => id), at = clock()
    fileUse = fileUse.then(() => useFiles({ folder: filesFolder, ids, conversation: talk.id, now: () => at }))
      .catch(error => process.emitWarning(`The lobby could not renew its attached files: ${String(error.message).split('\n')[0]}`))
    frames.add(fileUse)
  }
  // An earlier version named no conversation in its events. It had the one in the project folder.
  const cut = endCutTurns(journal, stream => stream === STREAM, { env: cleaned, conversationOf: conversations.folder, foldersOf: async () => [root] })
  // Conversation id → its cut turn that goes on, until an engine has it (WEB-9).
  const goesOn = new Map(cut.goesOn.map(turn => [turn.conversation, turn]))

  function talkOf(id) {
    if (!talks.has(id)) talks.set(id, {
      id, key: `${STREAM}/${id}`, opening: null, engine: null,
      working: false, failed: false, approval: false,
      // When the turn began and the route it took. A local command takes none.
      startedAt: undefined, used: null,
      // The route of the last turn, null when no tool could run, and a route that is being worked out before a turn.
      current: null, routing: null,
      // The tool the owner had chosen as the turn started, null for automatic, and the one that `current` was found for.
      picked: null, currentFor: null,
      // `began`: tells `administer` that its turn started. `attached`: images wait for the owner's message.
      began: null, attached: false,
      // The cut turn that goes on here, as `goingOn` gives it.
      going: null,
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

  function emit(talk, given) {
    const shown = talk.going?.shown(given) ?? [given]
    if (talk.going?.began()) talk.going = null
    // A line of the server stands before the start of a turn that goes on.
    for (const line of shown.slice(0, -1)) journal.append(STREAM, 'frame', line, talk.id)
    const frame = shown.at(-1)
    if (!frame) return
    if (frame.type === 'ready') {
      lastReady = frame
      talk.failed = false
    }
    if (frame.type === 'waiting' && frame.text === undefined) kept.gone(talk.id, frame.id)
    // Waiting messages are the owner's, also one that was passed on and came back unread: the next turn is theirs.
    if (frame.type === 'waiting' && frame.delivered) talk.owned = true
    if (frame.type === 'start') {
      Object.assign(talk, { working: true, failed: false, approval: false, startedAt: clock(), used: null })
      talk.began?.()
    }
    if (frame.type === 'answer' && !frame.error && talk.used) services.notices?.worked?.({ tool: talk.used.tool, account: talk.used.account, startedAt: talk.startedAt })
    if (frame.type === 'answer' && talk.used) ownerModels.finished(talk.key, talk.used.tool, frame.model)
    if (['answer', 'fatal'].includes(frame.type)) {
      const done = talk.ends
      Object.assign(talk, { working: false, failed: frame.type === 'fatal', approval: frame.approval ? frame.approval.id ?? true : false, ends: null, turn: null })
      done?.(frame.type === 'answer' && !frame.error)
      // Not now: the engine first starts the turn of what waits in it.
      if (held.first(talk.id)) setImmediate(() => giveHeld(talk.id))
    }
    const id = journal.append(STREAM, 'frame', frame, talk.id)
    // A `ready` empties the client's waiting list, and what waits outside the engine stays in it.
    if (frame.type === 'ready') showKept(talk.id)
    // A turn the server starts for itself is not the owner's, whatever their message is doing (WEB-22).
    if (frame.type === 'start') {
      talk.turn = talk.owned && !talk.began ? { id } : null
      talk.owned = false
    }
    if (['ready', 'start', 'answer', 'fatal'].includes(frame.type)) settle(talk)
    if (frame.failure?.kind === 'auth') toolbox.outdate()
    // The lobby belongs to no project.
    if (frame.failure?.kind === 'auth') journal.append('system', 'accounts', { signIn: { tool: frame.failure.tool, account: frame.failure.account, project: null } })
  }
  let setupRead, checkSignIn = false
  const chooseAccount = chatAccountCache(() => (deps.agentCatalog ?? agentCatalog)({ targetRoot: root, env: cleaned }))
  const toolbox = toolCatalog({ clock, read: () => (deps.agentCatalog ?? agentCatalog)({ targetRoot: root, env: cleaned }, { limits: () => null }),
    signIn: (tool, label) => signIn(tool, label, { env: cleaned, cwd: root }) })
  const toolStates = async () => toolbox.states(policyFromSettings((await readSettings({ root })).settings))
  // The owner's tool is never left for another one, so its turn ends here with the reason.
  async function refuseChosen(tool) {
    toolbox.outdate()
    const { reason } = (await toolStates()).find(entry => entry.tool === tool)
    refuse(409, chosenRefusal(translator(await readUiLanguage()), tool, reason))
  }
  const ownerModels = modelChoices({
    file: path.join(lobbyDirectory(env), 'models.json'), clock, catalog: toolbox.list, tools: toolStates,
    own: (_, tool) => ownModel({ tool, cwd: root, env: cleaned }),
    announce: (key, now) => { if (!disposed) journal.append(STREAM, 'model', now, key.slice(STREAM.length + 1)) },
  })
  // The tool each automatic conversation runs on, the one of the setting too (ARCH-52).
  const automaticTools = conversationTools({ file: path.join(lobbyDirectory(env), 'conversation-tools.json') })
  // `models`: the owner's choices as the turn started. A limit of one's family counts against its tool.
  // `chosen`: the tool the owner chose, null for automatic. No other tool then runs.
  // `current`: the tool an automatic conversation runs on.
  // The route has the record of the score beside the tool and the account.
  async function select(failed, models, chosen, current) {
    const env = cleaned
    const [{ values, settings }, limits, ranking] = await Promise.all([readSettings({ root }), accountUsage({ env, services, deps }), readRanking(deps.readStrengths)])
    const now = clock()
    const policy = policyFromSettings(settings)
    const entries = accounts()
    const { held, ...figures } = routingLimits(limits, policy.tools, now), minPace = minPaceFromSettings(settings)
    if (failed) checkSignIn = true
    const automatic = (runnable, switchAt) => automaticTool({ runnable, limits, models, switchAt, minPace, ranking, now, ...(chosen ? {} : { current, preferred: values.orchestrator }) })
    if (chosen && !policy.tools.includes(chosen)) await refuseChosen(chosen)
    if (entries.length || policy.excludedAccounts?.length || held.length || checkSignIn) {
      const tools = chosen ? [chosen] : [...policy.tools].sort((a, b) => Number(b === values.orchestrator) - Number(a === values.orchestrator))
      const scopedPolicy = { ...policy, tools }
      const blocked = limitBlocks(held)
      let limited = null, record = null
      const route = await chooseAccount({ entries, policy: scopedPolicy, failed }, (catalog, signedOut) => {
        const routed = (order, blocks) => routeAgent({ role: 'coordinator', policy: { ...policy, tools: order }, catalog, ...figures, minPace, ranking, models, blocked: [...blocks, ...signedOut] }).chosen
        const runnable = policy.tools.filter(tool => tools.includes(tool) && routed([tool], []))
          .map(tool => ({ tool, labels: runnableLabels(catalog, tool, { excludedAccounts: policy.excludedAccounts, signedOut }) }))
        const next = automatic(runnable, policy.switchAt)
        record = next?.record
        const order = [...new Set([...next?.order ?? [], ...tools])]
        const pick = blocks => routed(order, blocks)
        const picked = pick(blocked)
        // First a tool that a limit holds for some models only: the owner can go on with another of them.
        limited = picked ? null : pick(blocked.filter(({ family, families }) => !family && !families)) ?? pick([])
        return picked
      })
      if (!route && limited) {
        const onTools = held.filter(({ tool, account }) => tools.includes(tool) && !policy.excludedAccounts?.includes(accountKey(tool, account)))
        // Those of the models that would run. A choice whose tool could not be read may leave none.
        const running = onTools.filter(limit => limitHolds(limit, { tool: limit.tool, model: models?.[limit.tool] }))
        const allowed = running.length ? running : onTools
        const until = limitTimes(allowed, now), t = translator(await readUiLanguage())
        refuse(409, chosen
          ? chosenRefusal(t, chosen, 'limit', until)
          : t(`Every allowed account is at its usage limit until ${until}.`, `허용된 모든 계정이 사용량 한도입니다. ${until}까지 쓸 수 없습니다.`),
          { resetAt: new Date(earliestReset(allowed)).toISOString() }, limited)
      }
      if (!route && chosen) await refuseChosen(chosen)
      if (!route) {
        toolbox.outdate()
        refuse(409, 'No signed-in account is available under the agents policy.')
      }
      return { route: { ...route, ...record } }
    }
    const kept = setupRead
    const readTools = () => setupRead ??= setup({ root, env }).catch(error => { setupRead = null; throw error })
    if (chosen) {
      const canRun = async () => (await readTools()).tools.some(entry => entry.tool === chosen && entry.available)
      if (!await canRun()) {
        // The owner can have signed in since the kept answer.
        setupRead = null
        if (!kept || !await canRun()) await refuseChosen(chosen)
      }
      return { route: { tool: chosen, ...automatic([{ tool: chosen, labels: [DEFAULT_ACCOUNT] }], policy.switchAt).record } }
    }
    const choices = await readTools()
    const allowed = choices.policy.source ? policy : choices.policy
    const ready = allowed.tools.filter(tool => choices.tools.some(entry => entry.tool === tool && entry.available))
    const next = automatic(ready.map(tool => ({ tool, labels: [DEFAULT_ACCOUNT] })), allowed.switchAt)
    if (next) return { route: { tool: next.order[0], ...next.record } }
    // The owner can sign in or install a tool at any time, so this answer is not kept.
    setupRead = null
    return { route: { tool: lobbyProvider(values.orchestrator, { tools: choices.tools, policy: allowed }) }, unready: true }
  }
  // The route a turn would take now. `unready`: no tool can run, and a turn on this route lets the tool say why.
  function nextRoute(talk, chosen = ownerModels.chosen(talk.key)) {
    if (talk.routing?.chosen !== chosen) {
      const routing = talk.routing = { chosen, route: ownerModels.turn(talk.key).then(models => select(undefined, models, chosen, automaticTools.get(talk.key)))
        .finally(() => { if (talk.routing === routing) talk.routing = null }) }
    }
    return talk.routing.route
  }
  // A usage limit leaves the tool in place: it can hold for one model only, and the owner then chooses another (WEB-38).
  const usableRoute = (talk, chosen) => nextRoute(talk, chosen).then(({ route, unready }) => unready ? null : route, error => {
    if (error.statusCode) return error.route ?? null
    throw error
  })
  // The route of the last turn says nothing about the next one once the owner chose another tool or automatic.
  const currentRoute = talk => talk.currentFor === ownerModels.chosen(talk.key) ? talk.current : null
  // Both are asked for automatic only: a chosen tool comes before them.
  const toolNow = talk => ({ known: () => talk.currentFor === null ? talk.current?.tool : undefined,
    find: async () => (await usableRoute(talk, null))?.tool ?? null })
  function runsOn(talk, route) {
    Object.assign(talk, { current: route, currentFor: talk.picked })
    // With another choice since the turn started, the devices already know the tool of the next turn.
    if (talk.picked === ownerModels.chosen(talk.key)) ownerModels.ran(talk.key, route?.tool ?? null)
  }
  // The owner can sign out of the tool outside a turn. What was read while it was signed in then no longer counts.
  // Only this tool is asked: reading every tool again takes seconds.
  async function checkSignedIn(talk) {
    if (talk.working) return
    const before = currentRoute(talk), route = before ?? await usableRoute(talk)
    if (!route) return
    const signedIn = await signIn(route.tool, route.account ?? DEFAULT_ACCOUNT, { env: cleaned, cwd: root }).catch(() => null)
    if (signedIn !== false) return
    setupRead = talk.routing = null
    toolbox.outdate()
    chooseAccount.outdate()
    // A turn can have taken another route meanwhile.
    if (currentRoute(talk) === before) talk.current = null
  }
  async function open(talk) {
    const [{ route }, skill, language] = await Promise.all([nextRoute(talk),
      readFile(new URL('../skills/gusta-lobby/SKILL.md', import.meta.url), 'utf8'), readUiLanguage(), cut.saved])
    const opened = await openChat({ targetRoot: root, env: { ...cleaned, ...underBothNames({ [CONVERSATION_ENV]: talk.id }) }, emit: frame => emit(talk, frame), language, instructions: skillBody(skill),
      // The journal keeps the native session for the server after this one (WEB-9). A stop of this server clears none.
      onSession: named => { if (!disposed) journal.append(STREAM, 'session', named, talk.id) },
      provider: route.tool, account: route.account,
      // Called as a turn starts, before its route: a later choice is for the next turn (WEB-38).
      modelChoice() {
        talk.picked = ownerModels.chosen(talk.key)
        return ownerModels.turn(talk.key)
      },
      async selectRoute(failed, models) {
        const { route, unready } = await select(failed, models, talk.picked, automaticTools.get(talk.key)).catch(error => {
          if (error.statusCode) runsOn(talk, error.route ?? null)
          throw error
        })
        // A refused or unready turn leaves it.
        if (!unready && talk.picked === ownerModels.chosen(talk.key)) automaticTools.set(talk.key, talk.picked ? null : route.tool)
        talk.used = route
        runsOn(talk, unready ? null : route)
        return route
      },
      // The administrator works with commands, and nobody can answer a permission prompt from the phone (WEB-17).
      // The web client shows option buttons (ARCH-23), passed messages (ARCH-13) and the model of a turn (WEB-38).
      conversation: talk.id, keepId: true, whole: true, lobby: true, paused, limitsDirectory: lobbyDirectory(cleaned), access: 'bypass', accepts: ['choices', 'several', 'passed', 'model'] })
    if (disposed) opened.dispose()
    talk.engine = opened
    // A cut turn that goes on stands before what waited: the engine makes it a turn of its own (WEB-9).
    const turn = goesOn.get(talk.id)
    goesOn.delete(talk.id)
    if (turn) talk.going = goingOn(turn, { resumes: turn.session?.tool === route.tool })
    const entries = [...turn ? [talk.going.entry] : [], ...kept.due(talk.id)], images = kept.release(talk.id)
    if ((entries.length || images.length) && !disposed) work(talk, opened.carry({ entries, images }))
    return opened
  }
  // A failed opening is tried again with the next message.
  const ready = talk => talk.opening ??= open(talk).catch(error => {
    talk.opening = null
    emit(talk, { type: 'fatal', text: error.message.slice(0, 1000) })
    throw error
  })
  function forward(talk, frame) {
    const own = frame.type === 'send' ? { onAccepted: () => renewFiles(talk, frame.text) } : undefined
    return work(talk, talk.engine.receive(frame, own))
  }
  function work(talk, working) {
    const done = working.catch(error => emit(talk, { type: 'fatal', text: error.message.slice(0, 1000) }))
    frames.add(done)
    return done
  }
  // Keeps a message or its image for the next server when a restart is near and no engine is open: one that opens could
  // outlast this server. Returns whether it did.
  async function keep(talk, frame) {
    if (talk.engine || disposed || !paused()) return false
    if (frame.type === 'attach') kept.attach(talk.id, frame)
    else {
      if (frame.type !== 'send' || typeof frame.text !== 'string') return false
      try { guardText(frame.text, await agentGuard([root], cleaned)) }
      catch (error) { refuse(409, error.message) }
      if (talk.engine || disposed || !paused()) return false
      const entry = kept.take(talk.id, frame)
      if (!entry) return false
      journal.append(STREAM, 'frame', waitingFrame(entry), talk.id)
      renewFiles(talk, entry.text)
    }
    talk.attached = frame.type === 'attach'
    return true
  }
  // The frames that wait for the end of an update of the agent tools, in the order sent, by conversation: { body }.
  // They outlast a restart of the server.
  const held = heldFrames({ env, name: STREAM })
  const HELD = Symbol('held')
  const giving = new Set()
  // Gives a conversation what waited for the tools, each as it arrived and only while it takes a command: a turn that
  // works would refuse one. The rest stays for the end of that turn, the end of a hold or the next server. One that is
  // refused says so in its conversation.
  async function giveHeld(id) {
    if (giving.has(id)) return
    giving.add(id)
    try {
      for (;;) {
        const entry = held.first(id)
        if (!entry || disposed || paused() || talks.get(id)?.working) return
        try {
          if (await take(entry.body, true) === HELD) return
        } catch (error) {
          if (disposed) return
          journal.append(STREAM, 'frame', { type: 'notice', text: error.message }, id)
        }
        held.remove(entry)
      }
    } finally { giving.delete(id) }
  }
  // The clients dropped them with the earlier server.
  kept.keys().forEach(showKept)

  // `again`: the frame waited for the tools before and is still stored.
  async function take(body, again = false) {
    const { conversation, ...frame } = body ?? {}
    if (!CLIENT_FRAMES.includes(frame.type)) refuse(400, 'The lobby does not take this frame.')
    if (frame.type === 'send') {
      const reason = fileCountRefusal(frame.text)
      if (reason) refuse(400, reason)
    }
    // The root folder is not a project: it has no settings file of its own.
    if (frame.type === 'saveSetup' && frame.global !== true) refuse(400, 'The lobby saves settings for all projects only.')
    const message = frame.type === 'send', way = { id: null }
    let talk
    if (message) arriving.add(way)
    try {
      talk = await target(conversation)
      way.id = talk.id
      // A closed conversation is a tab again before its engine opens.
      if (message) conversations.used(STREAM, talk.id)
      // No engine has these, and none is opened for them.
      const waits = frame.type === 'withdraw' && kept.find(talk.id, frame.id)
      if (waits && !disposed && (waits.left || !talk.engine)) {
        kept.gone(talk.id, frame.id)
        return void journal.append(STREAM, 'frame', { type: 'waiting', id: frame.id, withdrawn: true }, talk.id)
      }
      // A command into a turn that works waits in its engine.
      if (!(message && talk.working) && waitsForTools(services.owner, frame)) {
        if (!again) held.add(talk.id, { body: { ...frame, conversation: talk.id } })
        return HELD
      }
      // The engine would drop it without a word: the proposal ended with a turn or with the server that had it.
      if (again && frame.type === 'decision' && talk.approval !== frame.id) refuse(409, proposalGone())
      if (await keep(talk, frame)) return
      // The move can begin while the engine opens.
      if (message || frame.type === 'attach') {
        await Promise.race([ready(talk), services.owner?.pausing?.() ?? ready(talk)])
        if (await keep(talk, frame)) return
      }
      await ready(talk)
    } finally { arriving.delete(way) }
    if (disposed) refuse(409, 'The server is stopping.')
    // The engine that opened for it has begun the turn of what waited longer, and would refuse a command into it.
    if (again && talk.working) return HELD
    if (['send', 'attach'].includes(frame.type)) talk.attached = frame.type === 'attach'
    // A button on the owner's screens arrives as `send` too (ARCH-17). A message the engine drops starts no turn.
    // A message sent mid-turn waits in the engine and starts its turn later (ARCH-13).
    if (frame.type !== 'send' || talk.working) return void forward(talk, frame)
    talk.owned = true
    forward(talk, frame).then(() => { talk.owned = false })
  }

  return {
    cutShown: cut.shown,
    fileRenewals: () => fileUse,
    // Resolves when the engine has taken the frame. The turn it starts reports through the journal.
    async receive(body) { await take(body) },
    // A WaitingMessage. It opens no engine.
    async waiting(conversation, id) {
      const talk = await target(conversation), entry = kept.find(talk.id, id)
      return talk.engine?.waits(id) ?? (entry ? asSent(entry) : refuse(404, 'This message does not wait any more.'))
    },
    // The tool and the model the owner chose for the administrator in a conversation (WEB-38): a ModelState.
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
      const now = await ownerModels.choose(talk.key, toolNow(talk), choice, all.map(({ id }) => `${STREAM}/${id}`))
      // Automatic starts afresh, without a tool to keep.
      if (choice.choice) automaticTools.set(talk.key, null)
      return now
    },
    // {id} while a turn the owner started is open in this conversation, else null.
    turn: conversation => talks.get(conversation)?.turn ?? null,
    // The conversations where a turn runs or a message for one is on its way: an update of the agent tools waits for them
    // (WEB-51).
    // `decided`: with those where an answer to an open proposal waits for the agent tools. The proposal would end with the server.
    answering: (decided = true) => [...new Set([...[...arriving, ...[...talks.values()].filter(({ working, owned, began }) => working || owned || began)].map(({ id }) => id),
      ...decided ? held.keys(heldDecision).filter(id => talks.get(id)?.approval) : []])],
    // What waited when the server stopped becomes the next turn of its conversation. An engine that fails to open says why.
    // So does what an engine got while no turn could start.
    async deliverKept() {
      if (disposed) return
      await Promise.all(held.keys().map(giveHeld))
      for (const talk of talks.values()) if (talk.engine) work(talk, Promise.resolve(talk.engine.carry?.()))
      await Promise.allSettled([...new Set([...goesOn.keys(), ...kept.keys().filter(id => kept.due(id).length)])].map(id => ready(talkOf(id))))
    },
    // Work the server hands to the administrator, in the conversation used last. It is not the owner's message.
    // Resolves to whether the lobby took it: false while that conversation answers another message, or the lobby stops.
    // `ended` then hears once whether that turn went through.
    async administer(text, ended) {
      if (disposed) return false
      const talk = await target()
      const free = () => !disposed && !paused() && !talk.working && !talk.attached
      if (!free()) return false
      await ready(talk)
      if (!free()) return false
      try {
        return await new Promise(resolve => {
          talk.began = () => {
            talk.ends = ended
            resolve(true)
          }
          work(talk, talk.engine.receive({ type: 'send', text }, { onAccepted: () => renewFiles(talk) })).then(() => resolve(false))
        })
      } finally { talk.began = null }
    },
    // A new, empty conversation beside the others, or the open empty one (WEB-24). Its first message opens an engine.
    async newConversation() {
      if (disposed) refuse(409, 'The server is stopping.')
      const record = await conversations.create(STREAM)
      // An open page of an earlier client shows one conversation. These frames empty it.
      journal.append(STREAM, 'frame', { ...lastReady, conversation: record.id }, record.id)
      journal.append(STREAM, 'frame', { type: 'history', messages: [] }, record.id)
      return record
    },
    async dispose() {
      // A turn that goes on and has not started is no message of the owner.
      kept.stop([...talks.values()].map(({ id, engine }) => [id, (engine?.park?.() ?? []).filter(({ again }) => !again)]))
      disposed = true
      for (const { engine } of talks.values()) engine?.dispose()
      await Promise.all([frames.ended(STOP_MS), cut.saved])
    },
  }
}

// The hand-over routes have no service of their own, so the lobby mounts them.
export const routes = (context, lobby) => [
  { ...CONTRACT.routes.lobbyFrame, handler: ({ body }) => lobby.receive(body) },
  { ...CONTRACT.routes.newLobbyConversation, handler: () => lobby.newConversation() },
  { ...CONTRACT.routes.lobbyWaiting, handler: ({ params }) => lobby.waiting(params.conversation, params.waiting) },
  { ...CONTRACT.routes.lobbyModel, handler: ({ query }) => lobby.model(query.get('conversation') ?? undefined) },
  { ...CONTRACT.routes.chooseLobbyModel, handler: ({ body }) => lobby.chooseModel(body) },
  ...handoverRoutes(context),
]
