import { createChat } from './chat.mjs'
import { cliCoordinator } from './tui-coordinator.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { accounts, DEFAULT_ACCOUNT, sharedSignIn } from './accounts.mjs'
import { accountSignIn, chatAccountCache } from './agent-catalog.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { routeAgent } from './agent-route.mjs'
import { activeLimits, limitBlocks, limitsRuntime, limitTimes, readLimits, recordLimit, recordUsage, routingUsage } from './provider-limits.mjs'
import { readSettings } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'
import { announceAccountSwitch } from './loop-control.mjs'
import { translator } from './ui-language.mjs'

// A new provider or account owns a fresh native session. Chat supplies the saved
// history to its first turn, as it does when another client has moved the conversation on.
// `modelChoice()` is called once as a turn starts and resolves to the owner's models at that moment, { [tool]: model }.
// A tool without one runs on its own setting. It replaces `model`, which stays for the whole conversation.
// `selectRoute(failed, models)` gets the same models.
// `project` and `whole`: see createChat in src/chat.mjs. The coordinator runs in `root`.
export function embeddedChat({ root, project = root, whole, orchestrator: provider, model, modelChoice, account, selectRoute, lobby = false, limitsDirectory, launcher, access, skill, instructions, env, progress = () => {}, onPlan, onModel, notify, inlinePreview, language, conversation }) {
  const options = { root, project, whole, provider, model, language, conversation, env: { ...env, GUSTA_ORCHESTRATOR: provider } }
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
  async function fixedTool(failed, models) {
    const entries = accounts(provider)
    const { settings } = await readSettings({ root: project })
    const policy = policyFromSettings(settings)
    const exclusions = policy.excludedAccounts?.filter(id => id.startsWith(provider + '/'))
    if (!entries.length && !exclusions?.length && !checkSignIn) return { tool: provider, account }
    // The launcher refuses a sign-in of the project user's own that ended, before the tool can report it.
    if (launcher && !sharedSignIn(provider)) chooseAccount.outdate()
    const dir = await runtime(), now = Date.now()
    const limits = dir ? await readLimits(dir) : { entries: [] }
    const scopedPolicy = { tools: [provider], switchAt: policy.switchAt, excludedAccounts: exclusions }
    const selected = modelChoice ? models?.[provider] ?? undefined : model
    const active = activeLimits(limits, now).filter(limit => limit.tool === provider)
    const usage = routingUsage(limits, scopedPolicy.tools, now), held = limitBlocks(active)
    const toolLimits = held.filter(limit => !limit.family)
    const picked = await chooseAccount({ entries, policy: scopedPolicy, failed }, (catalog, signedOut) => {
      const route = blocks => routeAgent({ role: 'coordinator', policy: scopedPolicy, catalog, usage, explicit: { model: selected },
        blocked: [...blocks, ...signedOut] }).chosen
      // A fixed chat has no alternate model to select. Let the CLI handle a
      // family limit if it is the only obstacle to an eligible account.
      return route(held) ?? (toolLimits.length < held.length ? route(toolLimits) : null)
    })
    if (!picked) {
      const until = limitTimes(active, now)
      throw new SkillPackageError(`No account is available for ${provider}.` +
        (until && translator(language)(` Usage limit until ${until}.`, ` ${until}까지 사용량 한도입니다.`)))
    }
    return picked
  }
  const pick = selectRoute ?? (provider && !lobby ? fixedTool : null)
  const open = route => cliCoordinator({ ...options, provider: route.tool, account: route.account,
    model: !modelChoice && route.tool === provider ? model : undefined, env: { ...options.env, GUSTA_ORCHESTRATOR: route.tool },
    access, skill, instructions, progress, onPlan, onModel, notify, launcher, observe: (usage, failure) => observe(route, usage, failure) })
  let native = AGENT_TOOLS.includes(provider) ? open(current) : undefined
  let started = false
  async function coordinatorForTurn() {
    // Before the route, which takes time and settles the tool: a later change is for the next turn (HYPER-38).
    const models = await modelChoice?.()
    if (pick) await followRoute(models)
    if (modelChoice) native?.use(models?.[current.tool])
    return native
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
