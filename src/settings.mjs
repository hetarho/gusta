import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { inspectWorkspace, git } from './workspace.mjs'
import { sections, isBranch } from './spec-format.mjs'
import { AGENT_TOOLS, CHAT_TOOLS } from './providers.mjs'
import { SkillPackageError } from './errors.mjs'

// spec/SETTINGS.md holds package behavior the owner chose: one `- key: value  # note` line per key.
// A missing file or key means the default, so projects need no migration when a key is added.
// `?` marks a choice nobody made yet: gusta-init asks for it before work starts.
const oneOf = (...values) => ({ values: values.join('|'), accepts: (value) => values.includes(value) })
const branchOr = (...special) => ({ values: `${special.join('|')}|<branch>`, accepts: (value) => special.includes(value) || (isBranch(value) && !['true', 'false'].includes(value)) })
// The AI tools gusta may run, in fallback order: `claude,codex`. null = undecided or invalid.
export { AGENT_TOOLS }
export function agentList(value) {
  if (typeof value !== 'string' || value === '?') return null
  const list = value.split(',').map((item) => item.trim())
  return list.length && list.every((item) => AGENT_TOOLS.includes(item)) && new Set(list).size === list.length ? list : null
}

export const YAMMY_LEVELS = ['performance', 'quality', 'design', 'ux', 'product']
export const SETTINGS = {
  'prune-branches': { default: true, ...oneOf(true, false),
    note: 'true = when work ends, delete the branches, worktrees and wip refs the CLI created once their work is merged, and sketch/* reference branches once only done tasks cite them; false = keep them' },
  land: { default: '?', required: true, ...branchOr('?', 'current'),
    note: 'branch finished work lands on (gusta-start session end, gusta-self-improve-remote, work groups); current = stay on the branch the work was done on' },
  'land-via': { default: 'merge', ...oneOf('merge', 'pr'),
    note: 'merge = merge into land (on the remote when push is true); pr = push the work branch and open a PR into land' },
  push: { default: false, ...oneOf(true, false),
    note: 'true = push land to the remote once at session end or loop stop (every push runs remote CI)' },
  'session-push': { default: true, ...oneOf(true, false),
    note: 'keep finished work on a remote work branch even when push is false. Disable for local-only code. Remote landing and PRs still publish their inputs' },
  deploy: { default: '-', ...branchOr('-'),
    note: "branch the deploy command (vibe deploy, '배포해줘') fast-forwards to land; - = land is the release branch" },
  plan: { default: '?', ...branchOr('?', '-'),
    note: 'planning branch where task IDs and SSOT revs are numbered (vibe plan-sync/plan-push); ? = land when it names a branch, else the repository default branch; - = this checkout only' },
  version: { default: '?', required: true, ...oneOf('?', 'off', 'auto'),
    note: 'auto = when vibe push or vibe deploy moves the release branch (deploy, else land) it adds a commit raising the root package.json version: minor when a SSOT decision is new, else patch; a version a person changed stands (the only way to a major); never with land-via pr; off = the CLI never touches the version' },
  'permission-mode': { default: 'bypass', ...oneOf('bypass', 'acceptEdits'),
    note: 'headless sessions the CLI starts to write code (vibe loop units, work run workers, gusta-sketch prototype variants, preflight probe): bypass = no permission prompts or sandbox, network allowed; acceptEdits = edits plus the allow-tool list only, Codex in its workspace-write sandbox (no network)' },
  'headless-mcp': { default: 'isolate', ...oneOf('isolate', 'inherit'),
    note: "MCP servers of the headless Claude sessions the CLI starts: isolate = none (no user, account or project .mcp.json servers); inherit = whatever the user's Claude setup loads, for projects whose headless sessions need MCP" },
  'usage-measurement': { default: false, ...oneOf(true, false),
    note: 'true = collect provider-reported CLI adapter usage and enable scoped native Claude start/report hooks; false = no measurement collection (preflight probes and unsupported hosts remain outside scope)' },
  observe: { default: false, ...oneOf(true, false),
    note: 'true = sessions note what looks slow, costly or confusing (vibe observe add) and the CLI records time and tokens of each loop unit and work session it runs, locally; gusta-self-improve and gusta-improve start from vibe observe show; false = nothing is noted' },
  'agent-block': { default: '?', required: true, ...oneOf('?', true, false),
    note: "true = gusta keeps its managed block (between the gusta:begin/gusta:end comments) in this project's CLAUDE.md/AGENTS.md — run gusta agent-block after setting it; false = it never writes those files (gusta agent-block --remove deletes an existing block)" },
  'auto-call': { default: true, ...oneOf(true, false),
    note: 'with agent-block true: true = the managed block tells a conversation to invoke the gusta skill first for a request that changes the project, never for a question; false = GUSTA skills are opt-in, used only when the message names gusta (/gusta) — run gusta agent-block after changing it' },
  coord: { default: 'gusta', values: '<branch>', accepts: (value) => isBranch(value),
    note: 'coordination branch: an orphan branch holding SESSIONS.md alone (running sessions and their claims, inbox, log, finished tasks not landed yet); the CLI reads and writes it with Git plumbing — never check it out, merge it or use it for code' },
  'coord-push': { default: true, ...oneOf(true, false),
    note: 'true = with a remote, push the coordination branch at every event (claim, release, inbox, task done, landed, checkpoint, session start and end) so other machines see work that is not pushed yet; false = this clone only, the remote is neither fetched nor pushed' },
  'agent-check-expiry': { default: 'exclude', ...oneOf('exclude', 'hold'),
    note: 'a shared gate whose required agent acceptance nobody observed by its deadline: exclude = the sessions those checks belong to are held out (vibe integration ready --rejoin returns them) and the rest of the cohort lands; hold = the gate waits for the owner (vibe integration approve)' },
  'yammy-hours': { default: '2', values: 'positive hours', accepts: (value) => /^\d+(?:\.\d+)?$/.test(value) && Number(value) * 3600000 >= 1 && Number(value) * 3600000 < 8e15,
    note: 'hours per Yammy run including exploration, implementation and review. An explicit duration overrides this run only' },
  'yammy-level': { default: 'performance', ...oneOf(...YAMMY_LEVELS),
    note: 'cumulative Yammy scope: performance only, code quality, visual design, user flows, or product planning. Every candidate still needs a user selection' },
  agents: { default: '?', required: true, values: '?|<claude,codex in fallback order>', accepts: (value) => value === '?' || agentList(value) !== null,
    note: 'AI tools gusta runs and recommends for tasks (gusta agents lists their models), comma-separated in fallback order; a tool at its usage limit falls back only within this list' },
  orchestrator: { default: 'off', ...oneOf('off', ...AGENT_TOOLS, ...CHAT_TOOLS),
    note: 'terminal coordinator. google and openrouter use built-in chat. off = show help. Calling a skill always keeps the current session as coordinator. Worker routing follows agents' },
}
export const SETTINGS_FILE = 'spec/SETTINGS.md'
const TITLE = '# SETTINGS'
const PREAMBLE = '> Package behavior the owner chose. Show or change with /gusta preference (`vibe settings`); decide unset (?) keys with /gusta init. A missing key uses its default.'
const LINE = /^-\s+([\w-]+):\s*([^#]*?)\s*(?:#.*)?$/
const coerce = (raw) => raw === 'true' ? true : raw === 'false' ? false : raw
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }

export function parseSettings(text) {
  const values = {}, errors = [], unknown = [], seen = new Set(), duplicates = new Set()
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const match = line.match(LINE)
    if (!match) continue
    const [, key, raw] = match
    if (!Object.hasOwn(SETTINGS, key)) { unknown.push(key); continue }
    if (seen.has(key)) {
      errors.push(`Duplicate setting ${key}. Keep one line per key.`)
      duplicates.add(key)
      continue
    }
    seen.add(key)
    const value = coerce(raw)
    if (!SETTINGS[key].accepts(value)) errors.push(`${key}: ${raw || '(empty)'} (${SETTINGS[key].values})`)
    else values[key] = value
  }
  if (text.trim() && !lines.includes(TITLE)) errors.push(`title is not '${TITLE}'`)
  return { values, errors, unknown, ...(duplicates.size ? { duplicates: [...duplicates] } : {}) }
}

// STATE cfg push/plan before they moved here (read only while SETTINGS lacks the key; migrate moves them).
export function legacyCfg(stateText) {
  const cfg = new Map()
  for (const line of stateText ? sections(stateText).get('cfg') ?? [] : []) {
    const match = line.match(/^-\s+([\w-]+):\s*([^#]*)/)
    if (match) cfg.set(match[1], match[2].trim())
  }
  return { push: cfg.get('push') ?? null, plan: cfg.get('plan') ?? null }
}

// Every key with its effective value and source. Branch keys fall back to the legacy STATE cfg:
// cfg push <branch> meant "land on <branch> and push it"; cfg plan named the planning branch.
// An invalid value fails closed: callers that act on a setting must not guess what the owner meant.
export function effectiveSettings(text, stateText = null) {
  const parsed = text === null ? { values: {}, errors: [], unknown: [] } : parseSettings(text)
  const legacy = legacyCfg(stateText)
  const legacyPush = isBranch(legacy.push) && !['-', '?'].includes(legacy.push) ? legacy.push : null
  const fallback = { land: legacyPush, push: legacyPush ? true : undefined, plan: legacy.plan && legacy.plan !== '?' && SETTINGS.plan.accepts(legacy.plan) ? legacy.plan : null }
  const settings = Object.entries(SETTINGS).map(([key, spec]) => {
    const fromFile = Object.hasOwn(parsed.values, key) && !(parsed.values[key] === '?' && fallback[key] != null)
    const fromLegacy = !fromFile && fallback[key] != null
    const value = fromFile ? parsed.values[key] : fromLegacy ? fallback[key] : spec.default
    return { key, value, default: spec.default, source: fromFile ? 'file' : fromLegacy ? 'legacy-cfg' : 'default', values: spec.values, note: spec.note }
  })
  const unset = settings.filter((entry) => SETTINGS[entry.key].required && entry.value === '?').map((entry) => entry.key)
  const legacyKeys = ['push', 'plan'].filter((key) => legacy[key] !== null)
  return { exists: text !== null, settings, errors: parsed.errors, unknown: parsed.unknown, unset, legacy: legacyKeys }
}

// What the session tools act on. land/plan are branch names or null; pushTarget is the branch
// `vibe push` publishes (land, or the current branch when land is current); coord is the
// coordination branch, never one of the code branches.
export function branchPlan(values, { branch = null, defaultBranch = null } = {}) {
  const land = isBranch(values.land) && values.land !== 'current' ? values.land : null
  const plan = values.plan === '-' ? null : isBranch(values.plan) ? values.plan : land ?? defaultBranch
  const via = values['land-via']
  return {
    land, via, push: values.push === true, deploy: isBranch(values.deploy) ? values.deploy : null, plan,
    sessionPush: values.push === true || via === 'pr' || (values['session-push'] !== false && values['coord-push'] !== false),
    pushTarget: values.push === true && via !== 'pr' ? land ?? branch : null,
    landTarget: land && land !== branch ? land : null,
    unset: values.land === '?',
    // Session coordination (src/coord-branch.mjs): its own branch, pushed at every event unless coord-push is false.
    coord: isBranch(values.coord) ? values.coord : SETTINGS.coord.default, coordPush: values['coord-push'] !== false,
  }
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function settingsRoot(options) {
  if (options.root) return options.root
  const workspace = await inspectWorkspace(options)
  return workspace.git?.root ?? workspace.targetRoot
}

export async function readSettings(options) {
  const root = await settingsRoot(options)
  const result = effectiveSettings(await readOptional(path.join(root, SETTINGS_FILE)), await readOptional(path.join(root, 'spec/STATE.md')))
  if (result.errors.length) fail(`${SETTINGS_FILE} 값이 잘못됐습니다. /gusta preference로 고치세요.`, result.errors)
  return { ...result, values: Object.fromEntries(result.settings.map((entry) => [entry.key, entry.value])) }
}

// The effective value of one key in a checkout. Throws when the file holds an invalid value.
export async function readSetting(options, key) {
  return (await readSettings(options)).values[key]
}

// The mode a headless writing session runs with: an explicit --permission-mode wins for that run,
// else SETTINGS (default bypass — nobody is there to answer a prompt).
export async function permissionMode(options, root) {
  const explicit = options.permissionMode
  if (explicit === undefined) return readSetting({ root }, 'permission-mode')
  if (!SETTINGS['permission-mode'].accepts(explicit)) fail(`--permission-mode는 ${SETTINGS['permission-mode'].values} 중 하나입니다.`)
  return explicit
}

// The branch the repository calls its default (origin/HEAD), else the main checkout's branch.
export async function defaultBranch(root) {
  const remote = (await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], [1, 128]))?.trim()
  if (remote) return remote.replace(/^[^/]+\//, '')
  const first = (await git(root, ['worktree', 'list', '--porcelain'], [128]))?.match(/^branch refs\/heads\/(.+)$/m)
  return first?.[1] ?? null
}

function renderLine(key, value) {
  return `- ${key}: ${value}  # ${SETTINGS[key].note}`
}

// Replace each key's line in place (keeping everything else), or append it; a new file gets
// the title and preamble. The caller commits.
export function applySettings(text, changes) {
  const eol = text?.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === null ? [TITLE, PREAMBLE, ''] : text.replace(/\r?\n$/, '').split(/\r?\n/)
  for (const [key, value] of Object.entries(changes)) {
    const index = lines.findIndex((line) => line.match(LINE)?.[1] === key)
    if (index === -1) lines.push(renderLine(key, value))
    else lines[index] = renderLine(key, value)
  }
  return lines.join(eol) + eol
}

function parseChanges(pairs = []) {
  const changes = {}
  for (const pair of pairs) {
    const [key, ...rest] = pair.split('=')
    if (!Object.hasOwn(SETTINGS, key ?? '')) fail(`알 수 없는 설정: ${key}`, Object.keys(SETTINGS))
    const value = coerce(rest.join('=').trim())
    if (!SETTINGS[key].accepts(value)) fail(`${key} 값은 ${SETTINGS[key].values} 중 하나입니다.`)
    changes[key] = value
  }
  return changes
}

export async function writeSettings(root, changes) {
  const file = path.join(root, SETTINGS_FILE)
  const before = await readOptional(file)
  const parsed = before === null ? { values: {} } : parseSettings(before)
  if (parsed.duplicates) return []
  const changed = Object.keys(changes).filter((key) => before === null || parsed.values[key] !== changes[key])
  if (changed.length) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, applySettings(before, Object.fromEntries(changed.map((key) => [key, changes[key]]))))
  }
  return changed
}

// vibe settings [--set key=value ...]: show the effective settings; --set writes spec/SETTINGS.md.
export async function vibeSettings(options = {}) {
  const changes = parseChanges(options.set)
  const root = await settingsRoot(options)
  const changed = await writeSettings(root, changes)
  const result = effectiveSettings(await readOptional(path.join(root, SETTINGS_FILE)), await readOptional(path.join(root, 'spec/STATE.md')))
  return { schemaVersion: 1, ok: !result.errors.length, file: SETTINGS_FILE, ...result, changed }
}
