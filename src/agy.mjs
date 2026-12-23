import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

// Everything specific to the Antigravity CLI (agy): flags, environment, events and models.
// The probes behind these choices: docs/design-notes.md (agy).

// agy keeps its own sign-in. These variables would switch it to an API key or ADC credentials.
const LOGIN_OVERRIDES = ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_ADC_AUTH']
export function agyEnvironment(env = process.env) {
  const child = { ...env }
  for (const name of LOGIN_OVERRIDES) delete child[name]
  return child
}

// A read-only session runs in plan mode, where every shell command needs an allow rule. A denied
// command ends a headless run without its answer, so the prompt names what is allowed.
export const READ_COMMANDS = ['git status', 'git log', 'git diff', 'git show', 'git ls-files', 'git rev-parse', 'git rev-list', 'git blame', 'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'rg', 'grep']
export const readOnlyNote = `Shell commands allowed in this session: ${READ_COMMANDS.join(', ')}. Any other command ends the session: read files with your file tools.`

// Access as the coordinator and the runner name it. plan: read only. acceptEdits: edits and commands
// inside agy's sandbox (no network); without proceed-in-sandbox every command is denied. bypass: no checks.
export function agyAccess(access) {
  if (access === 'bypass') return ['--dangerously-skip-permissions']
  if (access === 'acceptEdits') return ['--mode', 'accept-edits', '--sandbox', '--settings', JSON.stringify({ toolPermission: 'proceed-in-sandbox', allowNonWorkspaceAccess: false })]
  return ['--mode', 'plan', '--settings', JSON.stringify({ permissions: { allow: READ_COMMANDS.map((command) => `command(${command})`) } })]
}

// agy has no ultra: its deepest level is max.
export const agyEffort = (effort) => effort === 'ultra' ? 'max' : effort

// One headless run. Never --disable-slash-commands: agy then ignores --mode plan.
export function agyArguments({ access = 'plan', model = null, effort = null, resume = null, schema = null } = {}) {
  return ['--no-server', '--input-format', 'stream-json', '--output-format', 'stream-json', ...(schema ? ['--json-schema', schema] : []),
    ...agyAccess(access), ...(resume ? ['--conversation', resume] : []), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', agyEffort(effort)] : [])]
}

export const agyInput = (prompt) => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'

// stream-json events are keyed by `event` (init, step_update, result); every step and the result carry the conversation ID.
export function agyEvent(line) {
  if (!line.includes('"event"')) return null
  try {
    const event = JSON.parse(line)
    return event && typeof event.event === 'string' ? event : null
  } catch { return null }
}
export function agyConversation(event) {
  const id = event?.[event.event]?.conversation_id
  return typeof id === 'string' && /^[A-Za-z0-9][\w-]{0,127}$/.test(id) ? id : null
}

// Token counts in the names the callers read (Claude's): agy's input excludes the cache reads.
export function agyUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  return { input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0, cache_read_input_tokens: usage.cache_read_tokens ?? 0, cache_creation_input_tokens: 0 }
}

// `agy models`: tab-separated rows whose ID ends in its effort (gemini-4-neon-high), except a few without one.
export function parseAgyModels(text) {
  const models = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const [id, title] = line.split('\t')
    if (!title?.trim() || !/^[a-z0-9][\w.-]{0,127}$/i.test(id ?? '')) continue
    const match = id.match(/^(.+)-(low|medium|high|xhigh|max)$/)
    const model = match ? match[1] : id
    const entry = models.get(model) ?? { model, efforts: [], context: null }
    if (match && !entry.efforts.includes(match[2])) entry.efforts.push(match[2])
    models.set(model, entry)
  }
  return [...models.values()]
}

// A finished headless job's saved conversation (about 480 KB) is removed. Failures are ignored.
export async function cleanAgyConversation(id, env = process.env, profileArgs = []) {
  if (!id) return
  try {
    const call = execute('agy', [...profileArgs, 'conversations', 'clean', '-y', id], { env: agyEnvironment(env), timeout: 15000, windowsHide: true })
    call.child?.stdin?.end()
    await call
  } catch {}
}
