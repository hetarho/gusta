import { SkillPackageError } from './errors.mjs'

// Interactive clients can host the shared skill without being headless worker
// adapters. Only these fixed executables and arguments may come from a setting.
const sharedPrompt = 'Use the gusta skill in .agents/skills/gusta/SKILL.md.'

export const SHARED_CLIENTS = Object.freeze({
  agy: { flag: '--prompt-interactive', entry: '/gusta' },
  copilot: { flag: '-i', entry: sharedPrompt },
  gemini: { flag: '--prompt-interactive', entry: sharedPrompt },
  opencode: { flag: '--prompt', entry: sharedPrompt },
  pi: { entry: '/skill:gusta' },
})

// An interactive start invokes the installed entry skill in the provider's own UI.
// Only headless jobs use the capability probe and permission flags.
export const STRICT_MCP = '--strict-mcp-config'
export const PROVIDERS = {
  claude: {
    entry: '/gusta',
    help: ['--help'],
    required: ['--print', '--output-format', '--json-schema', '--permission-mode', '--allowedTools', '--tools', '--permission-prompts'],
    // Share the stable system prompt across worktrees and isolate MCP when supported.
    optional: ['--exclude-dynamic-system-prompt-sections', STRICT_MCP],
  },
  codex: {
    entry: '$gusta',
    help: ['exec', '--help'],
    required: ['--sandbox', '--output-schema', '--output-last-message', '--json'],
    optional: [],
  },
  // Built-in requests are opt-in per role. Never add an API to CLI discovery,
  // automatic routing, or the fallback order.
  google: { builtin: true, roles: ['scout', 'worker', 'reviewer'] },
  openrouter: { builtin: true, roles: ['scout', 'worker', 'reviewer'] },
  ollama: { builtin: true, roles: ['scout', 'worker', 'reviewer'] },
}
export const AGENT_TOOLS = Object.freeze(Object.keys(PROVIDERS).filter(name => PROVIDERS[name].entry))
// Pi can coordinate an editor conversation. It has no structured worker
// contract and must never change the automatic worker or fallback order.
export const EDITOR_CLI_TOOLS = Object.freeze([...AGENT_TOOLS, 'pi'])

export const CHAT_TOOLS = Object.freeze(Object.keys(PROVIDERS).filter(name => PROVIDERS[name].builtin))

export const COORDINATORS = Object.freeze([...AGENT_TOOLS, ...Object.keys(SHARED_CLIENTS), ...CHAT_TOOLS])

// Model IDs cross the webview, the remote terminal and a provider argument
// boundary. They must stay a single ID, even in a comma-separated assignment.
export function validChatModel(provider, id) {
  if (typeof id !== 'string' || id.length > 128 || /^sk-/i.test(id)) return false
  if (provider === 'ollama') return (id.includes(':') || id.length <= 121) && !/(?:-|:)cloud(?:$|[:.-])/i.test(id) && /^(?:[a-z0-9][\w.-]*\/)*[a-z0-9][\w.-]*(?::[a-z0-9][\w.-]*)?$/i.test(id)
  if (provider === 'pi') return /^[a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)+$/i.test(id) && !/\/sk-/i.test(id)
  if (provider === 'openrouter') return /^[a-z0-9][\w.-]*\/[a-z0-9][\w.:-]*$/i.test(id)
  return (AGENT_TOOLS.includes(provider) || provider === 'google') && /^[a-z0-9][\w.-]*$/i.test(id)
}

export function modelContainsKey(id, env = process.env) {
  return Object.entries(env).some(([key, secret]) =>
    /(?:_API_KEY|_TOKEN)$/.test(key) && secret?.length >= 8 && id.includes(secret))
}

export function ollamaModel(options, model) {
  const env = options.env ?? process.env
  const value = model ?? options.ollamaModel ?? env.GUSTA_OLLAMA_MODEL
  if (!validChatModel('ollama', value) || modelContainsKey(value, env)) {
    throw new SkillPackageError('Ollama 로컬 모델을 선택하세요. ollama list로 이름을 확인할 수 있습니다.')
  }
  return value.includes(':') ? value : value + ':latest'
}

// CLI probes, local CLI workers and project scripts do not need the router credential.
export function withoutRouterKey(env = process.env) {
  const child = { ...env }
  delete child.OPENROUTER_API_KEY
  return child
}

export function openRouterStatus(env = process.env) {
  return { provider: 'openrouter', roles: PROVIDERS.openrouter.roles, configured: Boolean(env.OPENROUTER_API_KEY?.trim()), explicitOnly: true }
}

export function openRouterModel(options, model) {
  const env = options.env ?? process.env
  const value = model ?? options.openrouterModel ?? env.OPENROUTER_MODEL
  const key = env.OPENROUTER_API_KEY?.trim()
  if (typeof value !== 'string' || !/^[\w.-]+\/[\w.:-]+$/.test(value) || value.startsWith('sk-') || (key?.length >= 8 && value.includes(key))) {
    throw new SkillPackageError('OpenRouter 모델을 제공사/모델 형식으로 지정하세요 (--openrouter-model 또는 OPENROUTER_MODEL).')
  }
  if (!options.dryRun && !openRouterStatus(env).configured) throw new SkillPackageError('OPENROUTER_API_KEY 환경 변수가 필요합니다.')
  return value
}
