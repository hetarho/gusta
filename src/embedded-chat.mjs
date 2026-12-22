import { createChat } from './chat.mjs'
import { cliCoordinator } from './tui-coordinator.mjs'
import { AGENT_TOOLS } from './providers.mjs'

// Command previews, approval checks and local-only results belong to the chat,
// regardless of which surface displays it.
export function embeddedChat({ root, orchestrator: provider, model, access, skill, instructions, env, progress = () => {}, onPlan, inlinePreview, language, conversation }) {
  const options = { root, provider, model, language, conversation, env: { ...env, GUSTA_ORCHESTRATOR: provider } }
  const coordinator = AGENT_TOOLS.includes(provider) ? cliCoordinator({ ...options, access, skill, instructions, progress, onPlan }) : undefined
  return createChat({ ...options, coordinator, inlinePreview })
}
