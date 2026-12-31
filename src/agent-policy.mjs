import { createHash } from 'node:crypto'
import { AGENT_TOOLS } from './providers.mjs'
import { EFFORTS, TASK_KINDS, kindValue, parseRun } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'

// SETTINGS `agents` is the owner's policy text. `agents-route` is the interpretation the session
// that saved the text wrote, so routing never needs a model call. Pure: callers pass the values in.
export const DEFAULT_AGENTS_POLICY = "The session that started the conversation is the orchestrator. It starts suitable subagents from the signed-in tools whenever needed and mainly uses other tools once a tool's usage passes 90%."
export const DEFAULT_ROUTE = Object.freeze({ tools: Object.freeze([...AGENT_TOOLS]), switchAt: 90 })
export const MAX_POLICY_LENGTH = 600
const STALE = 'agents 정책이 해석 없이 바뀌었습니다. 세션이 gusta agents policy --set으로 해석을 저장할 때까지 기본 정책으로 배정합니다.'

// `claude,codex` = those tools only, in that order. null = not a comma list of known tools.
export function agentList(value) {
  if (typeof value !== 'string' || value === '?') return null
  const list = value.split(',').map((item) => item.trim())
  return list.length && list.every((item) => AGENT_TOOLS.includes(item)) && new Set(list).size === list.length ? list : null
}

// The policy in the rest of a SETTINGS line. Its note starts at two spaces and `#`, so the text may
// hold a `#`. A tool list, `?` or nothing keeps the rule of the other keys: any `#` starts the note.
export function policyValue(rest) {
  const plain = rest.split('#')[0].trim()
  return !plain || plain === '?' || agentList(plain) ? plain : rest.split(/\s{2,}#/)[0].trim()
}
// Only text that reads back unchanged from its SETTINGS line is accepted.
export const acceptsPolicy = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_POLICY_LENGTH &&
  !/[\r\n]/.test(value) && policyValue(value) === value

export const policyDigest = (text) => createHash('sha256').update(text.trim()).digest('hex').slice(0, 12)

const accountSuffix = (items = []) => items.length ? ` accounts:${items.map(item => '-' + item).join(',')}` : ''
const validAccount = (item) => {
  const [tool, label, extra] = item.split('/')
  return extra === undefined && AGENT_TOOLS.includes(tool) && /^[a-z0-9-]{1,24}$/.test(label ?? '')
}

// `codex,claude switch:90 text:3f2a9c1be04d`. switch:- = no switch at a usage percentage.
export function parseRoute(value) {
  const match = typeof value === 'string' && value.match(/^([a-z,]+) switch:(-|100|[1-9]\d?) text:([0-9a-f]{12})(?: accounts:(-[a-z0-9/,-]+))?$/)
  const tools = match && agentList(match[1])
  if (!tools) return null
  const excludedAccounts = match[4]?.split(',').map(item => item.startsWith('-') ? item.slice(1) : '') ?? []
  if (!excludedAccounts.every(validAccount) || new Set(excludedAccounts).size !== excludedAccounts.length) return null
  return { tools, switchAt: match[2] === '-' ? null : Number(match[2]), digest: match[3], ...(excludedAccounts.length ? { excludedAccounts } : {}) }
}
export const formatRoute = ({ tools, switchAt, excludedAccounts }, text) => `${tools.join(',')} switch:${switchAt ?? '-'} text:${policyDigest(text)}${accountSuffix(excludedAccounts)}`

export function resolvePolicy({ agents, route } = {}) {
  const text = typeof agents === 'string' && !['', '?'].includes(agents.trim()) ? agents.trim() : DEFAULT_AGENTS_POLICY
  const list = agentList(text)
  const saved = parseRoute(route)
  const exclusions = saved?.digest === policyDigest(text) && saved.excludedAccounts ? { excludedAccounts: saved.excludedAccounts } : {}
  if (list) return { text, tools: list, switchAt: null, source: 'list', ...exclusions }
  if (saved?.digest === policyDigest(text)) return { text, tools: saved.tools, switchAt: saved.switchAt, source: 'route', ...exclusions }
  const fallback = { text, tools: [...DEFAULT_ROUTE.tools], switchAt: DEFAULT_ROUTE.switchAt }
  return text === DEFAULT_AGENTS_POLICY ? { ...fallback, source: 'default' } : { ...fallback, source: 'stale', warning: STALE }
}

// The word in a model's place that routes a tool by its task's run: or the difficulty of the work.
export const BY_DIFFICULTY = 'difficulty'
// The word in a model's place that runs a tool at its own setting.
export const OWN = 'own'

// What delegated sessions on a tool run as: OWN, BY_DIFFICULTY or one model. A tool not named runs by difficulty.
export const modelChoice = (models, tool) => Object.hasOwn(models, tool) ? models[tool] : BY_DIFFICULTY
// Whether the owner chose one model for at least one tool.
export const namesModel = (models) => Object.values(models).some((choice) => choice !== OWN && choice !== BY_DIFFICULTY)

// SETTINGS `agents-models`: `claude:opus,codex:difficulty` = what each named tool runs in a delegated
// session: one model, BY_DIFFICULTY or OWN. `-` = no tool named ({}). null = not a value the setting takes.
export function parseModels(value) {
  if (value === '-') return {}
  if (typeof value !== 'string') return null
  const models = {}
  for (const item of value.split(',')) {
    const at = item.indexOf(':'), tool = item.slice(0, at), model = item.slice(at + 1)
    // A model name takes the same characters as in a task's run:.
    if (at < 0 || !AGENT_TOOLS.includes(tool) || Object.hasOwn(models, tool) || !parseRun(`${tool}/${model}@low`)) return null
    models[tool] = model
  }
  return models
}
// Read by the callers that start delegated sessions, apart from the policy that every route takes.
export const modelsFromSettings = (entries) => ({ ...parseModels(entries.find((entry) => entry.key === 'agents-models')?.value) })

// The roles whose sessions take an effort from SETTINGS `agents-efforts`. worker = a loop unit or a work
// worker, variant = a comparison's scaffold and its variants, coordinator = the session of a conversation.
export const EFFORT_ROLES = Object.freeze(['worker', 'reviewer', 'scout', 'variant', 'coordinator'])
// SETTINGS `agents-efforts`: `reviewer:high,coordinator:medium` = the effort of each named role's sessions.
// `-` = no role set ({}). null = not a value the setting takes.
export function parseEfforts(value) {
  if (value === '-') return {}
  if (typeof value !== 'string') return null
  const efforts = {}
  for (const item of value.split(',')) {
    const [role, effort, extra] = item.split(':')
    if (extra !== undefined || !EFFORT_ROLES.includes(role) || Object.hasOwn(efforts, role) || !EFFORTS.includes(effort)) return null
    efforts[role] = effort
  }
  return efforts
}
// Read by every caller that starts a session of one of the roles. A value that is not valid sets no role.
export const effortsFromSettings = (entries) => ({ ...parseEfforts(entries.find((entry) => entry.key === 'agents-efforts')?.value) })

// A coordinator's preference (`--prefer`): `<tool>[/<model>][@<effort>]`, several in order with commas between them, as
// [{ tool, model?, effort? }]. Another form is a typing mistake, refused before a session starts.
export function parsePreferences(value) {
  return String(value).split(',').map((part) => {
    const item = part.trim(), [name, effort, more] = item.split('@'), at = name.indexOf('/')
    const tool = at < 0 ? name : name.slice(0, at), model = at < 0 ? null : name.slice(at + 1)
    // The tools, the characters of a model and the efforts are those of a task's run:.
    if (more !== undefined || !parseRun(`${tool}/${model ?? 'any'}@${effort ?? 'low'}`)) {
      throw new SkillPackageError(`--prefer의 "${item}"을(를) 읽을 수 없습니다. <도구>[/<모델>][@<에포트>]를 쉼표로 이어 적으세요. 예: codex,claude/opus@high (도구 ${AGENT_TOOLS.join('|')}, 에포트 ${EFFORTS.join('|')})`)
    }
    return { tool, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
  })
}
// The options that pin the tool or the model of the sessions a command starts.
const pinsOf = (options) => [options.provider && options.provider !== 'auto' && '--provider', options.providers && '--providers', options.model && '--model'].filter(Boolean)
// The preferences in a command's options, [] without one. The one check of --prefer beside the options that pin the tool or
// the model of the same sessions. An effort, a difficulty and the pins of a reviewer go with it.
export function preferencesOf(options) {
  if (options.prefer === undefined) return []
  const pins = pinsOf(options)
  if (pins.length) throw new SkillPackageError(`--prefer는 ${pins.join('·')}과 함께 쓸 수 없습니다. --prefer는 조정자의 선택이라 지금 못 쓰면 다음 조합으로 넘어가고, ${pins.join('·')}은 사용자가 고정한 값입니다. 사용자가 지정한 도구·모델이면 --prefer를 빼세요.`)
  return parsePreferences(options.prefer)
}

// The kind of work in a command's options (`--kind`, ARCH-52), null without one. The one check of it: orchestrate is never
// named, and beside a pinned tool or model there is nothing to score.
export function workKindOf(options) {
  if (options.kind === undefined) return null
  if (!TASK_KINDS.includes(options.kind)) throw new SkillPackageError(`알 수 없는 작업 종류: --kind ${options.kind}. ${TASK_KINDS.join(', ')} 중 선택하세요.`)
  const pins = pinsOf(options)
  if (pins.length) throw new SkillPackageError(`--kind는 ${pins.join('·')}과 함께 쓸 수 없습니다. --kind는 도구를 고르는 점수의 기준이고, ${pins.join('·')}은 사용자가 고정한 값입니다. 사용자가 지정한 도구·모델이면 --kind를 빼세요.`)
  return options.kind
}
// The `kind:` that task `id` holds, null without one. Another word is refused before a session of the task starts.
export function taskKindOf(id, value) {
  const kind = kindValue(value)
  if (kind && !TASK_KINDS.includes(kind)) throw new SkillPackageError(`${id}: 태스크의 kind:${kind}는 알 수 없는 작업 종류입니다. ${TASK_KINDS.join(', ')} 중 하나로 고치세요.`)
  return kind
}
export const WORK_MODES = Object.freeze(['auto', 'speed', 'economy'])
export function workModeFromSettings(entries, override) {
  const mode = override ?? entries.find(entry => entry.key === 'work-mode')?.value ?? 'auto'
  if (!WORK_MODES.includes(mode)) throw new SkillPackageError(`work-mode: ${mode}. ${WORK_MODES.join(', ')} 중 선택하세요.`)
  return mode
}

// SETTINGS `agents-min-pace` as the number routeAgent takes, null = its default.
export function minPaceFromSettings(entries) {
  const value = entries.find((entry) => entry.key === 'agents-min-pace')?.value
  return value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
}

// entries: readSettings().settings. A route saved in another place interprets another text.
export function catalogPolicyFromSettings(entries) {
  const [agents, route] = ['agents', 'agents-route'].map((key) => entries.find((entry) => entry.key === key))
  return { agents: agents?.value, route: route?.source === agents?.source ? route?.value : null }
}

export function policyFromSettings(entries) {
  return resolvePolicy(catalogPolicyFromSettings(entries))
}

// Changes whenever the policy or what it routes to changes.
export const policyStamp = ({ source, text, tools, switchAt, excludedAccounts }) => `${source}:${policyDigest(text)}:${tools.join(',')}:${switchAt ?? '-'}${accountSuffix(excludedAccounts)}`
