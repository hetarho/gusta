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
}
export const AGENT_TOOLS = Object.freeze(Object.keys(PROVIDERS))
