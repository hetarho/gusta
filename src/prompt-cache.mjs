// How long the next message still reads the prompt cache of a conversation (WEB-65). The lifetimes are here alone.
const CLAUDE_HOUR_MINUTES = 60
const CLAUDE_SHORT_MINUTES = 5
const CODEX_LEAST_MINUTES = 30
// The first Codex models with a promised lifetime.
const CODEX_SINCE = { major: 5, minor: 6 }

// The class that one response of Claude wrote to, the shorter of two. null: it wrote nothing. undefined: it does not say.
function claudeMinutes(usage) {
  const written = usage?.cache_creation
  if (!written || typeof written !== 'object') return undefined
  if (written.ephemeral_5m_input_tokens > 0) return CLAUDE_SHORT_MINUTES
  return written.ephemeral_1h_input_tokens > 0 ? CLAUDE_HOUR_MINUTES : null
}

function codexPromises(model) {
  const [, major, minor = 0] = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model ?? '') ?? []
  return Number(major) > CODEX_SINCE.major || (Number(major) === CODEX_SINCE.major && Number(minor) >= CODEX_SINCE.minor)
}

// `usage`: of one response, as Claude's `message.usage`. `at`: the time of that response in ms.
// `last`: what this gave last for the same native session and model, for a response that wrote nothing to the cache.
// Gives { at, minutes, least? }, with `least: true` for a lifetime of at least `minutes`, or null when it is not known.
export function cacheOf({ tool, model, usage, at, last }) {
  if (tool === 'claude') {
    const written = claudeMinutes(usage), minutes = written === null ? last?.minutes : written
    return minutes ? { at, minutes } : null
  }
  return tool === 'codex' && codexPromises(model) ? { at, minutes: CODEX_LEAST_MINUTES, least: true } : null
}
