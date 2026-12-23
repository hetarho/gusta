import { accounts } from './accounts.mjs'
import { agentCatalog, chatAccountCache } from './agent-catalog.mjs'
import { routeAgent } from './agent-route.mjs'
import { policyFromSettings } from './agent-policy.mjs'
// The lobby: the owner's one conversation with the hyper orchestrator (HYPER-2, HYPER-3).
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { skillBody } from './agent-adapter.mjs'
import { readSetup } from './chat-setup.mjs'
import { editorChat } from './editor-chat.mjs'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { routes as handoverRoutes } from './hyper-handover.mjs'
import { accountKey, activeLimits, earliestReset, limitBlocks, limitKey, limitsRuntime, limitTimes, readLimits, routingUsage, usageShare } from './provider-limits.mjs'
import { readSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const STREAM = 'lobby'
// A nested session refuses to open. GUSTA_HYPER marks a project's room, which the lobby is not.
const NOT_INHERITED = ['GUSTA_ORCHESTRATOR', 'GUSTA_VIBE_UNIT', 'GUSTA_ROLE', 'GUSTA_HYPER']
const CLIENT_FRAMES = ['send', 'attach', 'decision', 'interrupt', 'stopRun', 'runStatus', 'language', 'setup', 'saveSetup', 'models']

const refuse = (statusCode, message, data) => { throw Object.assign(new Error(message), { statusCode, data }) }

// The `orchestrator` setting first, then the policy's order, within the tools the `agents` policy allows (ARCH-15).
// A tool that is not ready here or is past the switch rule goes behind the others.
export function lobbyProvider(configured, { policy, tools }) {
  const known = new Map(tools.map(entry => [entry.tool, entry]))
  const order = [...policy.tools].sort((a, b) => Number(b === configured) - Number(a === configured))
  const ready = order.filter(tool => known.get(tool)?.available)
  return ready.find(tool => policy.switchAt === null || !(known.get(tool).usage?.percent >= policy.switchAt)) ?? ready[0] ?? order[0]
}

const lobbyLimitsDirectory = env => path.join(hyperStateDir(env), 'lobby')

export async function accountUsage({ env = process.env, services, deps = {} }) {
  const { limitsRuntime: runtime = limitsRuntime, readLimits: read = readLimits } = deps
  const projects = await services?.projects?.list() ?? []
  const stores = await Promise.all([
    ...projects.map(async ({ root }) => {
      const directory = await runtime(root)
      return directory ? read(directory) : null
    }),
    read(lobbyLimitsDirectory(env)),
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
  const { editorChat: openChat = editorChat, readSetup: setup = readSetup } = deps
  let opening = null, engine = null, working = false, disposed = false
  // When the turn began and the route it took. A local command takes none.
  let startedAt, used
  // `began`: tells `administer` that its turn started. `attached`: images wait for the owner's message.
  let began = null, attached = false
  // Tells the caller of `administer` how the turn it started ended.
  let ends = null
  // The open turn the owner started, as the journal id of their message. `owned`: that message is on its way.
  let turn = null, owned = false

  function emit(frame) {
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
  async function select(failed) {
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
      let limited = false
      const route = await chooseAccount({ entries, policy: scopedPolicy, failed }, (catalog, signedOut) => {
        const pick = blocks => routeAgent({ policy: scopedPolicy, catalog, usage, blocked: [...blocks, ...signedOut] }).chosen
        const chosen = pick(blocked)
        limited = !chosen && Boolean(pick([]))
        return chosen
      })
      if (!route && limited) {
        const allowed = held.filter(({ tool, account }) => tools.includes(tool) && !policy.excludedAccounts?.includes(accountKey(tool, account)))
        const until = limitTimes(allowed, now), t = translator(await readUiLanguage())
        refuse(409, t(`Every allowed account is at its usage limit until ${until}.`, `허용된 모든 계정이 사용량 한도입니다. ${until}까지 쓸 수 없습니다.`),
          { resetAt: new Date(earliestReset(allowed)).toISOString() })
      }
      if (!route) refuse(409, 'No signed-in account is available under the agents policy.')
      return { route }
    }
    const choices = await (setupRead ??= setup({ root, env }).catch(error => { setupRead = null; throw error }))
    const tools = choices.tools.map(entry => {
      const percent = usageShare(limits, entry.tool, now)
      return { ...entry, usage: percent === null ? null : { percent } }
    })
    return { route: { tool: lobbyProvider(values.orchestrator, { tools, policy: choices.policy.source ? policy : choices.policy }) } }
  }
  async function open() {
    const [{ route }, skill, language] = await Promise.all([select(),
      readFile(new URL('../skills/gusta-hyper/SKILL.md', import.meta.url), 'utf8'), readUiLanguage()])
    const opened = await openChat({ targetRoot: root, env: cleaned, emit, language, instructions: skillBody(skill),
      provider: route.tool, account: route.account, selectRoute: async failed => used = (await select(failed)).route,
      // The administrator works with commands, and nobody can answer a permission prompt from the phone (HYPER-17).
      lobby: true, limitsDirectory: lobbyLimitsDirectory(cleaned), access: 'bypass' })
    if (disposed) opened.dispose()
    return engine = opened
  }
  // A failed opening is tried again with the next message.
  const ready = () => opening ??= open().catch(error => {
    opening = null
    emit({ type: 'fatal', text: error.message.slice(0, 1000) })
    throw error
  })
  const forward = (chat, frame) => chat.receive(frame).catch(error => emit({ type: 'fatal', text: error.message.slice(0, 1000) }))

  return {
    // Resolves when the engine has taken the frame. The turn it starts reports through the journal.
    async receive(frame) {
      if (!CLIENT_FRAMES.includes(frame?.type)) refuse(400, 'The lobby does not take this frame.')
      // The root folder is not a project: it has no settings file of its own.
      if (frame.type === 'saveSetup' && frame.global !== true) refuse(400, 'The lobby saves settings for all projects only.')
      const chat = await ready()
      if (disposed) refuse(409, 'The hyper orchestrator is stopping.')
      // The engine drops a message that arrives mid-turn, so say it was not taken.
      if (frame.type === 'send' && working) refuse(409, 'The lobby is answering another message.', { state: 'working' })
      if (['send', 'attach'].includes(frame.type)) attached = frame.type === 'attach'
      // A button on the owner's screens arrives as `send` too (ARCH-17). A message the engine drops starts no turn.
      if (frame.type !== 'send') return void forward(chat, frame)
      owned = true
      forward(chat, frame).then(() => { owned = false })
    },
    // {id} while a turn the owner started is open, else null.
    turn: () => turn,
    // Work the server hands to the administrator. It is not the owner's message.
    // Resolves to whether the lobby took it: false while it answers another message or stops.
    // `ended` then hears once whether that turn went through.
    async administer(text, ended) {
      const free = () => !disposed && !working && !attached
      if (!free()) return false
      const chat = await ready()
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
    dispose() {
      disposed = true
      engine?.dispose()
    },
  }
}

// The hand-over routes have no service of their own, so the lobby mounts them.
export const routes = (context, lobby) => [
  { ...CONTRACT.routes.lobbyFrame, handler: ({ body }) => lobby.receive(body) },
  ...handoverRoutes(context),
]
