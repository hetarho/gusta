import { createChat } from './chat.mjs'
import { cliCoordinator } from './tui-coordinator.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { accountSignIn, chatAccountCache } from './agent-catalog.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { routeAgent } from './agent-route.mjs'
import { activeLimits, limitBlocks, limitsRuntime, readLimits, recordLimit, recordUsage, routingUsage } from './provider-limits.mjs'
import { readSettings } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'
import { announceAccountSwitch } from './loop-control.mjs'

// A new provider or account owns a fresh native session. Chat supplies the saved
// history to its first turn, as it does when another client has moved the conversation on.
export function embeddedChat({ root, orchestrator: provider, model, account, selectRoute, lobby = false, limitsDirectory, access, skill, instructions, env, progress = () => {}, onPlan, inlinePreview, language, conversation }) {
  const options = { root, provider, model, language, conversation, env: { ...env, GUSTA_ORCHESTRATOR: provider } }
  let current = { tool: provider, account }
  let directory, failed, checkSignIn = false
  const chooseAccount = chatAccountCache(async entries => {
    const profiles = await Promise.all([DEFAULT_ACCOUNT, ...entries.map(entry => entry.label)].map(async label => ({
      label, loggedIn: await accountSignIn(provider, label, { env, cwd: root, entries }),
    })))
    return { tools: [{ tool: provider, installed: true, status: 'ok', accounts: profiles }], options: [] }
  })
  const runtime = () => limitsDirectory ?? (lobby ? null : (directory ??= limitsRuntime(root)))
  async function observe(route, usage, failure) {
    if (failure?.kind === 'auth') {
      failed = { tool: route.tool, account: route.account ?? DEFAULT_ACCOUNT, reason: 'auth' }
      checkSignIn = true
      if (!usage) return
    }
    const dir = await runtime()
    if (!dir) return
    if (usage) await recordUsage(dir, { tool: route.tool, account: route.account, ...usage })
    if (failure && failure.kind !== 'auth') await recordLimit(dir, { ...failure, account: route.account })
  }
  async function fixedTool(failed) {
    const entries = accounts(provider)
    const { settings } = await readSettings({ root })
    const policy = policyFromSettings(settings)
    const exclusions = policy.excludedAccounts?.filter(id => id.startsWith(provider + '/'))
    if (!entries.length && !exclusions?.length && !checkSignIn) return { tool: provider, account }
    const dir = await runtime(), now = Date.now()
    const limits = dir ? await readLimits(dir) : { entries: [] }
    const scopedPolicy = { tools: [provider], switchAt: policy.switchAt, excludedAccounts: exclusions }
    const usage = routingUsage(limits, scopedPolicy.tools, now), held = limitBlocks(activeLimits(limits, now))
    const toolLimits = held.filter(limit => !limit.family)
    const picked = await chooseAccount({ entries, policy: scopedPolicy, failed }, (catalog, signedOut) => {
      const route = blocks => routeAgent({ policy: scopedPolicy, catalog, usage, explicit: { model },
        blocked: [...blocks, ...signedOut] }).chosen
      // A fixed chat has no alternate model to select. Let the CLI handle a
      // family limit if it is the only obstacle to an eligible account.
      return route(held) ?? (toolLimits.length < held.length ? route(toolLimits) : null)
    })
    if (!picked) throw new SkillPackageError(`No account is available for ${provider}.`)
    return picked
  }
  const pick = selectRoute ?? (provider && !lobby ? fixedTool : null)
  const open = route => cliCoordinator({ ...options, provider: route.tool, account: route.account,
    model: route.tool === provider ? model : undefined, env: { ...options.env, GUSTA_ORCHESTRATOR: route.tool },
    access, skill, instructions, progress, onPlan, observe: (usage, failure) => observe(route, usage, failure) })
  let native = AGENT_TOOLS.includes(provider) ? open(current) : undefined
  let started = false
  async function coordinatorForTurn() {
    if (!pick) return native
    const lastFailure = failed
    failed = undefined
    const next = await pick(lastFailure)
    if (!native || current.tool !== next.tool || (current.account ?? DEFAULT_ACCOUNT) !== (next.account ?? DEFAULT_ACCOUNT)) {
      if (started) await announceAccountSwitch(current, next, { root, env, lobby })
      native = open(next)
    }
    current = next
    started = true
    return native
  }
  return createChat({ ...options, coordinator: native, coordinatorForTurn, currentRoute: () => current, inlinePreview })
}
