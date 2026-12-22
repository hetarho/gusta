// Interactive clients can host the shared skill without being headless worker
// adapters. Only these fixed executables and arguments may come from a setting.
const sharedPrompt = 'Use the gusta skill in .agents/skills/gusta/SKILL.md.'

export const SHARED_CLIENTS = Object.freeze({
  copilot: { flag: '-i', entry: sharedPrompt },
  gemini: { flag: '--prompt-interactive', entry: sharedPrompt },
  opencode: { flag: '--prompt', entry: sharedPrompt },
})

// An interactive start invokes the installed entry skill in the provider's own UI.
// Only headless jobs use the capability probe and permission flags.
export const STRICT_MCP = '--strict-mcp-config'
export const PROVIDERS = {
  claude: {
    label: 'Claude',
    entry: '/gusta',
    help: ['--help'],
    required: ['--print', '--output-format', '--json-schema', '--permission-mode', '--allowedTools', '--tools', '--permission-prompts'],
    // Share the stable system prompt across worktrees and isolate MCP when supported.
    optional: ['--exclude-dynamic-system-prompt-sections', STRICT_MCP],
  },
  codex: {
    label: 'Codex',
    entry: '$gusta',
    help: ['exec', '--help'],
    required: ['--sandbox', '--output-schema', '--output-last-message', '--json'],
    optional: [],
  },
  // Skills from the shared layout; the interactive UI takes its first prompt from a flag.
  agy: {
    label: 'Antigravity (agy)',
    entry: '/gusta',
    help: ['--help'],
    required: ['--input-format', '--output-format', '--json-schema', '--mode', '--sandbox', '--settings', '--conversation', '--dangerously-skip-permissions', '--model', '--effort', '--no-server'],
    optional: [],
    layout: 'shared',
    interactive: '--prompt-interactive',
  },
}
// Every provider is a local agent CLI: discovery, routing and the fallback order treat them alike.
export const AGENT_TOOLS = Object.freeze(Object.keys(PROVIDERS))

// Cumulative Yammy scopes, narrowest first.
export const YAMMY_LEVELS = Object.freeze(['performance', 'quality', 'design', 'ux', 'product'])

export const COORDINATORS = Object.freeze([...AGENT_TOOLS, ...Object.keys(SHARED_CLIENTS)])
export const toolLabel = (tool) => PROVIDERS[tool]?.label ?? tool

// Model IDs cross the webview, the remote terminal and a provider argument
// boundary. They must stay a single ID, even in a comma-separated assignment.
export function validChatModel(provider, id) {
  if (typeof id !== 'string' || id.length > 128 || /^sk-/i.test(id)) return false
  return AGENT_TOOLS.includes(provider) && /^[a-z0-9][\w.-]*$/i.test(id)
}
