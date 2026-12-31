import { createChat } from './chat.mjs'
import { cliCoordinator } from './tui-coordinator.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { accounts, DEFAULT_ACCOUNT, sharedSignIn } from './accounts.mjs'
import { accountSignIn, agentCatalog, chatAccountCache } from './agent-catalog.mjs'
import { coordinatorEffort, fitCoordinatorEffort } from './orchestrator.mjs'
import { minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { routeAgent } from './agent-route.mjs'
import { runnableLabels, scoreConversation } from './orchestrator-tool.mjs'
import { readRanking } from './route-score.mjs'
import { activeLimits, limitBlocks, limitHolds, limitsRuntime, limitTimes, readLimits, recordLimit, recordUsage, routingLimits } from './provider-limits.mjs'
import { readSettings } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'
import { announceAccountSwitch } from './loop-control.mjs'
import { translator } from './ui-language.mjs'

// A new provider or account owns a fresh native session. Chat supplies the saved
// history to its first turn, as it does when another client has moved the conversation on.
// `modelChoice()` is called once as a turn starts and resolves to the owner's models at that moment, { [tool]: model }.
// A tool without one runs on its own setting. It replaces `model`, which stays for the whole conversation.
// `selectRoute(failed, models)` gets the same models.
// `effortChoice()` is called once as a turn starts too and resolves to the owner's effort for coordinators (ARCH-15), null for
// none: the lobby's from the global settings, any other chat's from its project's. `modelCatalog()` reads the tools' model
// lists that effort is fitted to, once per chat and only when an effort is set. Under a launcher the tools are asked
// outside the project, as for the sign-in: there they run as the service user and must not read the project's settings (ARCH-18).
// `project`, `guarded` and `whole`: see createChat in src/chat.mjs. The coordinator runs in `root`.
// `storedLimits()` resolves to the limits an account is chosen by, where more than the record of `limitsDirectory` counts.
// What a turn observes is still written to that record alone.
// `onSession({ tool, id })` hears the native session of the conversation as its tool names it, without `id` when it is cleared.
export function embeddedChat({ root, project = root, guarded, whole, orchestrator: provider, model, modelChoice, effortChoice = () => coordinatorEffort({ root: project, global: lobby }), modelCatalog,
  account, selectRoute, lobby = false, limitsDirectory, storedLimits, launcher, access, skill, instructions, env, progress = () => {}, onPlan, onModel, onReportedModel, onCache, onTurn, onSession, notify, inlinePreview, language, conversation }) {
  const options = { root, project, guarded, whole, provider, model, language, conversation, env: { ...env, GUSTA_ORCHESTRATOR: provider } }
  modelCatalog ??= () => launcher ? agentCatalog({ targetRoot: launcher.outside, env }, { limits: () => null }) : agentCatalog({ targetRoot: root, env })
  let current = { tool: provider, account }
  let directory, failed, checkSignIn = false
  const chooseAccount = chatAccountCache(async entries => {
    const profiles = await Promise.all([DEFAULT_ACCOUNT, ...entries.map(entry => entry.label)].map(async label => ({
      label,
      // Under a launcher the project user has a sign-in of its own for a tool that cannot share it (ARCH-18).
      loggedIn: launcher && !sharedSignIn(provider) ? await launcher.signedIn(provider, label)
        : await accountSignIn(provider, label, { env, cwd: launcher?.outside ?? root, entries }),
    })))
    return { tools: [{ tool: provider, installed: true, status: 'ok', accounts: profiles }], options: [] }
  })
  const runtime = () => limitsDirectory ?? (lobby ? null : (directory ??= limitsRuntime(root)))
  async function ownLimits() {
    const dir = await runtime()
    return dir ? readLimits(dir) : null
  }
  // Returns the failure with its account and the reset that was recorded.
  async function observe(route, usage, failure) {
    if (failure) failure = { ...failure, account: route.account ?? DEFAULT_ACCOUNT }
    if (failure?.kind === 'auth') {
      failed = { tool: route.tool, account: failure.account, reason: 'auth' }
      checkSignIn = true
      if (!usage) return failure
    }
    const dir = await runtime()
    if (!dir) return failure
    if (usage) await recordUsage(dir, { tool: route.tool, account: route.account, ...usage })
    if (!failure || failure.kind === 'auth') return failure
    const { resetAt } = await recordLimit(dir, failure)
    return { ...failure, resetAt }
  }
  // The tool stays, and the score chooses its account (ARCH-52). The route has the record of the score beside them.
  async function fixedTool(failed, models) {
    const entries = accounts(provider)
    const { settings } = await readSettings({ root: project })
    const policy = policyFromSettings(settings)
    const exclusions = policy.excludedAccounts?.filter(id => id.startsWith(provider + '/'))
    const several = Boolean(entries.length || exclusions?.length || checkSignIn)
    const limits = await (storedLimits ?? ownLimits)() ?? { entries: [] }, now = Date.now()
    const selected = modelChoice ? models?.[provider] ?? undefined : model
    // What stops the tool or a group of its models, not one model family alone.
    const wide = limit => !limit.family || limit.families
    const holding = active => active.filter(limit => limitHolds(limit, { tool: provider, model: selected }))
    const minPace = minPaceFromSettings(settings), ranking = await readRanking()
    const recordOf = labels => scoreConversation({ tools: [{ tool: provider, labels }], limits, models: { [provider]: selected }, switchAt: policy.switchAt, minPace, ranking, now })
    const none = held => {
      const until = limitTimes(held, now)
      return new SkillPackageError(`No account is available for ${provider}.` +
        (until && translator(language)(` Usage limit until ${until}.`, ` ${until}까지 사용량 한도입니다.`)))
    }
    if (!several) {
      // Nothing else can run, so a limit whose reset was only guessed is left to the tool.
      const known = activeLimits({ ...limits, entries: limits.entries.filter(entry => entry.source === 'reported') }, now)
      const held = holding(known).filter(limit => wide(limit) && (limit.account ?? DEFAULT_ACCOUNT) === (account ?? DEFAULT_ACCOUNT))
      if (held.length) throw none(held)
      return { tool: provider, account, ...recordOf([account ?? DEFAULT_ACCOUNT]) }
    }
    // The launcher refuses a sign-in of the project user's own that ended, before the tool can report it.
    if (launcher && !sharedSignIn(provider)) chooseAccount.outdate()
    const scopedPolicy = { tools: [provider], switchAt: policy.switchAt, excludedAccounts: exclusions }
    const active = activeLimits(limits, now).filter(limit => limit.tool === provider)
    // Read for this turn: the catalog can be older than the figures (ARCH-52).
    const { held: _, ...figures } = routingLimits(limits, scopedPolicy.tools, now), held = limitBlocks(active)
    const toolLimits = held.filter(wide)
    let record
    const picked = await chooseAccount({ entries, policy: scopedPolicy, failed }, (catalog, signedOut) => {
      const route = blocks => routeAgent({ role: 'coordinator', policy: scopedPolicy, catalog, ...figures, minPace, ranking, explicit: { model: selected },
        blocked: [...blocks, ...signedOut] }).chosen
      record = recordOf(runnableLabels(catalog, provider, { excludedAccounts: exclusions, signedOut }))
      // A fixed chat has no alternate model to select. Let the CLI handle a
      // family limit if it is the only obstacle to an eligible account. A group
      // of models that is full has its reset here, so it is refused with it.
      return route(held) ?? (toolLimits.length < held.length ? route(toolLimits) : null)
    })
    if (!picked) throw none(holding(active))
    return { ...picked, ...record }
  }
  const pick = selectRoute ?? (provider && !lobby ? fixedTool : null)
  const open = route => cliCoordinator({ ...options, provider: route.tool, account: route.account,
    model: !modelChoice && route.tool === provider ? model : undefined, env: { ...options.env, GUSTA_ORCHESTRATOR: route.tool },
    access, skill, instructions, progress, onPlan, onModel, onReportedModel, onCache, onSession: onSession && (id => onSession({ tool: route.tool, id })), notify, launcher, observe: (usage, failure) => observe(route, usage, failure) })
  let native = AGENT_TOOLS.includes(provider) ? open(current) : undefined
  let started = false
  async function coordinatorForTurn() {
    // Before the route, which takes time and settles the tool: a later change is for the next turn (WEB-38).
    const models = await modelChoice?.()
    const wanted = await Promise.resolve().then(effortChoice).catch(() => null)
    if (pick) await followRoute(models)
    if (modelChoice) native?.use(models?.[current.tool])
    if (native) {
      const effort = await turnEffort(wanted, models)
      native.useEffort(effort)
      const tool = current.tool
      const inherited = tool === 'claude' && !launcher ? env?.CLAUDE_CODE_EFFORT_LEVEL : undefined
      onTurn?.({ tool, effort: effort ?? inherited, previousAnswered: () => native.previousAnswered })
    }
    return native
  }
  let lists, warned
  // The effort of this turn on the tool and model it runs on. The owner hears once of an effort that is left out.
  async function turnEffort(wanted, models) {
    if (!wanted) return null
    const chosen = modelChoice ? models?.[current.tool] ?? undefined : current.tool === provider ? model : undefined
    const { effort, warning } = await fitCoordinatorEffort({ tool: current.tool, model: chosen, effort: wanted },
      () => lists ??= Promise.resolve().then(modelCatalog).catch(() => { lists = undefined; return null }))
    if (warning && warning !== warned) notify?.(warning)
    warned = warning
    return effort
  }
  async function followRoute(models) {
    const lastFailure = failed
    failed = undefined
    const next = await pick(lastFailure, models)
    if (!native || current.tool !== next.tool || (current.account ?? DEFAULT_ACCOUNT) !== (next.account ?? DEFAULT_ACCOUNT)) {
      if (started) await announceAccountSwitch(current, next, { root, env, lobby })
      native = open(next)
    }
    current = next
    started = true
  }
  return createChat({ ...options, coordinator: native, coordinatorForTurn, currentRoute: () => current, inlinePreview })
}
