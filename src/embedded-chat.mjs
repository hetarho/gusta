import { createChat } from './chat.mjs'
import { cliCoordinator } from './tui-coordinator.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { announceAccountSwitch } from './loop-control.mjs'

// A new provider or account owns a fresh native session. Chat supplies the saved
// history to its first turn, as it does when another client has moved the conversation on.
export function embeddedChat({ root, orchestrator: provider, model, account, selectRoute, lobby = false, access, skill, instructions, env, progress = () => {}, onPlan, inlinePreview, language, conversation }) {
  const options = { root, provider, model, language, conversation, env: { ...env, GUSTA_ORCHESTRATOR: provider } }
  let current = { tool: provider, account }
  const open = route => cliCoordinator({ ...options, provider: route.tool, account: route.account,
    model: route.tool === provider ? model : undefined, env: { ...options.env, GUSTA_ORCHESTRATOR: route.tool },
    access, skill, instructions, progress, onPlan })
  let native = AGENT_TOOLS.includes(provider) ? open(current) : undefined
  let started = false
  async function coordinatorForTurn() {
    if (!selectRoute) return native
    const next = await selectRoute()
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
