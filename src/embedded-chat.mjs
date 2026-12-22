import { createChat } from './chat.mjs'
import { cliCoordinator } from './tui-coordinator.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { accountSignIn } from './agent-catalog.mjs'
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
  let directory, checked, checkedKey
  const runtime = () => limitsDirectory ?? (lobby ? null : (directory ??= limitsRuntime(root)))
  async function observe(route, usage, failure) {
    const dir = await runtime()
    if (!dir) return
    if (usage) await recordUsage(dir, { tool: route.tool, account: route.account, ...usage })
    if (failure) await recordLimit(dir, { ...failure, account: route.account })
  }
  async function fixedTool() {
    const entries = accounts(provider)
    const { settings } = await readSettings({ root })
    const policy = policyFromSettings(settings)
    const exclusions = policy.excludedAccounts?.filter(id => id.startsWith(provider + '/'))
    if (!entries.length && !exclusions?.length) return { tool: provider, account }
    const key = JSON.stringify(entries)
    if (key !== checkedKey || !checked) {
      checkedKey = key
      checked = Promise.all([DEFAULT_ACCOUNT, ...entries.map(entry => entry.label)].map(async label => ({
        label, loggedIn: await accountSignIn(provider, label, { env, cwd: root }),
      }))).catch(error => { checked = null; throw error })
    }
    const dir = await runtime(), now = Date.now()
    const [profiles, limits] = await Promise.all([checked, dir ? readLimits(dir) : { entries: [] }])
    const picked = routeAgent({ policy: { tools: [provider], switchAt: policy.switchAt, excludedAccounts: exclusions },
      catalog: { tools: [{ tool: provider, installed: true, status: 'ok', accounts: profiles }], options: [] },
      usage: routingUsage(limits, [provider], now), blocked: limitBlocks(activeLimits(limits, now)) }).chosen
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
    const next = await pick()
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
