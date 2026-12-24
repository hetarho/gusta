import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { isIP } from 'node:net'
import { randomUUID } from 'node:crypto'
import { inspectWorkspace, git } from './workspace.mjs'
import { sections, isBranch } from './spec-format.mjs'
import { AGENT_TOOLS, COORDINATORS, YAMMY_LEVELS } from './providers.mjs'
import { DEFAULT_AGENTS_POLICY, MAX_POLICY_LENGTH, acceptsPolicy, agentList, parseModels, parseRoute, policyValue } from './agent-policy.mjs'
import { SkillPackageError } from './errors.mjs'

// spec/SETTINGS.md holds package behavior the owner chose: one `- key: value  # note` line per key.
// Missing project keys inherit the user setting before the package default.
// `?` marks a choice nobody made yet: gusta-init asks for it before work starts.
const oneOf = (...values) => ({ values: values.join('|'), accepts: (value) => values.includes(value) })
const branchOr = (...special) => ({ values: `${special.join('|')}|<branch>`, accepts: (value) => special.includes(value) || (isBranch(value) && !['true', 'false'].includes(value)) })
export { AGENT_TOOLS, YAMMY_LEVELS, agentList }

// Bare host names and IP literals only: no scheme, port, path, wildcard or all-interfaces address.
const isHostName = value => typeof value === 'string' && value.length <= 253 && !/(^|\.)\d+$/.test(value) &&
  value.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))
const isHost = value => isIP(value) ? !value.includes('%') && !/^[0:.]+$/.test(value) : isHostName(value)
const integer = (min, max) => ({ values: `integer ${min}-${max}`, accepts: value => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max })

// `group` is the purpose a settings screen lists a key under, one of CONTRACT.settingGroups. `server` keys hold for the whole
// machine, never for one project. `confirm`, in English and Korean, says what a change allows or publishes: a screen saves
// such a key only after the owner's yes (HYPER-44).
export const SETTINGS = {
  'prune-branches': { group: 'branches', default: true, ...oneOf(true, false),
    note: 'true = when work ends, delete the branches, worktrees and wip refs the CLI created once their work is merged, and sketch/* reference branches once only done tasks cite them; false = keep them' },
  land: { group: 'landing', default: '?', required: true, ...branchOr('?', 'current'),
    confirm: ['Finished work is merged into this branch, and is published there while push is on.',
      '끝난 작업이 이 브랜치에 합쳐지고, push가 켜져 있으면 원격의 이 브랜치에 공개됩니다.'],
    note: 'branch finished work lands on (gusta-start session end, gusta-self-improve-remote, work groups); current = stay on the branch the work was done on' },
  integration: { group: 'landing', default: 'auto', ...branchOr('auto'),
    note: 'branch every session starts from and merges finished work into; auto = <land>-next; none while land names no branch' },
  'land-via': { group: 'landing', default: 'merge', ...oneOf('merge', 'pr'),
    confirm: ['merge puts finished work into the land branch without a pull request. pr publishes the work branch and opens a pull request.',
      'merge는 끝난 작업을 PR 없이 land 브랜치에 넣습니다. pr은 작업 브랜치를 원격에 공개하고 PR을 엽니다.'],
    note: 'merge = merge into land (on the remote when push is true); pr = push the work branch and open a PR into land' },
  push: { group: 'landing', default: false, ...oneOf(true, false),
    confirm: ['When this is on, finished work is published to the land branch of the remote without asking, and its CI runs.',
      '켜면 끝난 작업이 묻지 않고 원격의 land 브랜치에 공개되고 CI가 돕니다.'],
    note: 'true = push land to the remote once at session end or loop stop (every push runs remote CI)' },
  'session-push': { group: 'landing', default: true, ...oneOf(true, false),
    confirm: ['When this is on, work that has not landed is published to a work branch of the remote.',
      '켜면 아직 반영하지 않은 작업도 원격의 작업 브랜치에 공개됩니다.'],
    note: 'keep finished work on a remote work branch even when push is false. Disable for local-only code. Remote landing and PRs still publish their inputs' },
  deploy: { group: 'landing', default: '-', ...branchOr('-'),
    confirm: ['The deploy command publishes landed work to this branch, which can release it.',
      '배포 명령이 반영된 작업을 이 브랜치에 공개하며, 그대로 출시될 수 있습니다.'],
    note: "branch the deploy command (vibe deploy, '배포해줘') fast-forwards to land; - = land is the release branch" },
  plan: { group: 'branches', default: '?', ...branchOr('?', '-'),
    note: 'planning branch where task IDs and SSOT revs are numbered (vibe plan-sync/plan-push); ? = land when it names a branch, else the repository default branch; - = this checkout only' },
  version: { group: 'landing', default: '?', required: true, ...oneOf('?', 'off', 'auto'),
    note: 'auto = when vibe push or vibe deploy moves the release branch (deploy, else land) it adds a commit raising the root package.json version: minor when a SSOT decision is new, else patch; a version a person changed stands (the only way to a major); never with land-via pr; off = the CLI never touches the version' },
  'permission-mode': { group: 'sessions', default: 'bypass', ...oneOf('bypass', 'acceptEdits'),
    confirm: ['bypass lets sessions run any command and use the network without asking. acceptEdits lets them edit files and use the allowed tools without asking.',
      'bypass는 세션이 묻지 않고 모든 명령과 네트워크를 쓰게 합니다. acceptEdits는 파일 수정과 허용된 도구를 묻지 않고 쓰게 합니다.'],
    note: 'headless sessions the CLI starts to write code (vibe loop units, work run workers, gusta-sketch prototype variants, preflight probe): bypass = no permission prompts or sandbox, network allowed; acceptEdits = edits plus the allow-tool list only, Codex in its workspace-write sandbox (no network)' },
  'headless-mcp': { group: 'sessions', default: 'isolate', ...oneOf('isolate', 'inherit'),
    note: "MCP servers of the headless Claude sessions the CLI starts: isolate = none (no user, account or project .mcp.json servers); inherit = whatever the user's Claude setup loads, for projects whose headless sessions need MCP" },
  'ab-mode': { group: 'sessions', default: 'balanced', ...oneOf('speed', 'balanced', 'tokens'),
    note: 'prototype comparisons. speed starts independent variants together, balanced also shares selected code excerpts, tokens can wait for a shared file from another variant' },
  'usage-measurement': { group: 'sessions', default: false, ...oneOf(true, false),
    note: 'true = collect provider-reported CLI adapter usage and enable scoped native Claude start/report hooks; false = no measurement collection (preflight probes and unsupported hosts remain outside scope)' },
  observe: { group: 'sessions', default: false, ...oneOf(true, false),
    note: 'true = sessions note what looks slow, costly or confusing (vibe observe add) and the CLI records time and tokens of each loop unit and work session it runs, locally; gusta-self-improve and gusta-improve start from vibe observe show; false = nothing is noted' },
  'agent-block': { group: 'sessions', default: '?', required: true, ...oneOf('?', true, false),
    note: "true = gusta keeps its managed block (between the gusta:begin/gusta:end comments) in this project's CLAUDE.md/AGENTS.md — run gusta agent-block after setting it; false = it never writes those files (gusta agent-block --remove deletes an existing block)" },
  'auto-call': { group: 'sessions', default: true, ...oneOf(true, false),
    note: 'with agent-block true: true = the managed block tells a conversation to invoke the gusta skill first for a request that changes the project, never for a question; false = GUSTA skills are opt-in, used only when the message names gusta (/gusta) — run gusta agent-block after changing it' },
  coord: { group: 'branches', default: 'gusta', values: '<branch>', accepts: (value) => isBranch(value),
    note: 'coordination branch: an orphan branch holding SESSIONS.md alone (running sessions and their claims, inbox, log, finished tasks not landed yet); the CLI reads and writes it with Git plumbing — never check it out, merge it or use it for code' },
  'coord-push': { group: 'branches', default: true, ...oneOf(true, false),
    note: 'true = with a remote, push the coordination branch at every event (claim, release, inbox, task done, landed, checkpoint, session start and end) so other machines see work that is not pushed yet; false = this clone only, the remote is neither fetched nor pushed' },
  'yammy-hours': { group: 'yammy', default: '2', values: 'positive hours', accepts: (value) => /^\d+(?:\.\d+)?$/.test(value) && Number(value) * 3600000 >= 1 && Number(value) * 3600000 < 8e15,
    note: 'hours per Yammy run including exploration, implementation and review. An explicit duration overrides this run only' },
  'yammy-level': { group: 'yammy', default: 'performance', ...oneOf(...YAMMY_LEVELS),
    note: 'cumulative Yammy scope: performance only, code quality, visual design, user flows, or product planning. An explicit scope overrides this run only. Every candidate still needs a user selection' },
  agents: { group: 'agents', default: DEFAULT_AGENTS_POLICY, values: `<one-line policy, 1-${MAX_POLICY_LENGTH} characters without "  #", or ${AGENT_TOOLS.join(',')} in order>`, accepts: acceptsPolicy,
    note: 'natural-language policy for the tools and models of every session gusta starts, saved with its interpretation by gusta agents policy; a comma list means only those tools, in that order' },
  'agents-route': { group: 'agents', default: '-', values: '-|<tools> switch:<1-100 or -> text:<digest>', accepts: (value) => value === '-' || parseRoute(value) !== null,
    note: 'interpretation of agents, written by the CLI (gusta agents policy --set); it routes only while its digest matches agents' },
  'agents-models': { group: 'agents', default: '-', values: '-|<tool>:<model>[,<tool>:<model>]', accepts: (value) => parseModels(value) !== null,
    note: 'one model per tool for delegated sessions (loop units, work workers and reviewers, scouts, variants), in place of the model of a task run:; an explicit --model wins; - = no choice' },
  orchestrator: { group: 'agents', default: 'off', ...oneOf('off', ...COORDINATORS), renamed: { google: 'agy', openrouter: 'off' },
    note: 'terminal coordinator. off = no coordinator selected. Calling a skill keeps the current session as coordinator. Worker routing follows agents' },
  // The hyper orchestrator serves every project on a machine, so its server reads these from the global file.
  'hyper-bind': { group: 'server', default: '127.0.0.1', values: '<IP literal or host name>', accepts: isHost,
    note: 'address the hyper control listener binds (gusta config --global); an all-interfaces address is refused' },
  'hyper-port': { group: 'server', default: '4600', ...integer(1024, 65535), note: 'port of the hyper control listener (gusta config --global)' },
  'hyper-hosts': { group: 'server', default: '-', values: '-|<host>[,<host>]',
    accepts: value => value === '-' || (typeof value === 'string' && value.split(',').every(host => isHost(host.trim()))),
    note: 'extra host names the hyper control plane accepts, for example the private network name; - = none (gusta config --global)' },
  'hyper-preview-port': { group: 'server', default: '4601', ...integer(1024, 65535), note: 'port of the hyper preview listener (gusta config --global)' },
  'hyper-external-host': { group: 'server', default: '-', values: '-|<host name>', accepts: value => value === '-' || isHostName(value),
    note: 'public host name of external access, such as remote.example.com; - = external access is off (gusta config --global)' },
  'hyper-external-port': { group: 'server', default: '4603', ...integer(1024, 65535), note: 'port of the hyper external listener, on loopback only (gusta config --global)' },
  'hyper-dev-port': { group: 'server', default: '4602', ...integer(1024, 65535), note: 'port of the hyper dev control listener, which serves a change being checked (gusta config --global)' },
  'hyper-preview-base': { group: 'server', default: '-', values: '-|<host name>', accepts: value => value === '-' || isHostName(value),
    note: 'public base host of preview addresses, such as preview.example.com; - = previews on the private network only (gusta config --global)' },
  'hyper-preview-limit': { group: 'server', default: '6', ...integer(1, 50), note: 'previews open at once across the server; past it the longest-idle one stops first (gusta config --global)' },
}
export const SETTINGS_FILE = 'spec/SETTINGS.md'
const TITLE = '# SETTINGS'
const PREAMBLE = '> Show or change settings with /gusta config (`vibe settings`). Decide unset (?) keys with /gusta init. Missing keys inherit global settings, then package defaults.'
const LINE = /^-\s+([\w-]+):\s*([^#]*?)\s*(?:#.*)?$/
const keysIn = text => new Set((text ?? '').split(/\r?\n/).map(line => line.match(LINE)?.[1]).filter(Boolean))
const coerce = (raw) => raw === 'true' ? true : raw === 'false' ? false : raw
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }

export function parseSettings(text, ignored = new Set()) {
  const values = {}, errors = [], unknown = [], seen = new Set(), duplicates = new Set(), renamed = []
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const match = line.match(LINE)
    if (!match) continue
    const key = match[1]
    if (ignored.has(key)) continue
    if (!Object.hasOwn(SETTINGS, key)) { unknown.push(key); continue }
    if (seen.has(key)) {
      errors.push(`Duplicate setting ${key}. Keep one line per key.`)
      duplicates.add(key)
      continue
    }
    seen.add(key)
    const raw = key === 'agents' ? policyValue(line.slice(line.indexOf(':') + 1)) : match[2]
    const value = coerce(raw)
    // A value an earlier version wrote reads as its current name until migrate rewrites the line.
    const to = Object.hasOwn(SETTINGS[key].renamed ?? {}, value) ? SETTINGS[key].renamed[value] : undefined
    if (to !== undefined) { values[key] = to; renamed.push({ key, from: value, to }) }
    else if (!SETTINGS[key].accepts(value)) errors.push(`${key}: ${raw || '(empty)'} (${SETTINGS[key].values})`)
    else values[key] = value
  }
  if (text.trim() && !lines.includes(TITLE)) errors.push(`title is not '${TITLE}'`)
  return { values, errors, unknown, ...(duplicates.size ? { duplicates: [...duplicates] } : {}), ...(renamed.length ? { renamed } : {}) }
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
export function effectiveSettings(text, stateText = null, globalText = null) {
  const parsed = text === null ? { values: {}, errors: [], unknown: [] } : parseSettings(text)
  const legacy = legacyCfg(stateText)
  const legacyPush = isBranch(legacy.push) && !['-', '?'].includes(legacy.push) ? legacy.push : null
  const fallback = { land: legacyPush, push: legacyPush ? true : undefined, plan: legacy.plan && legacy.plan !== '?' && SETTINGS.plan.accepts(legacy.plan) ? legacy.plan : null }
  // Only absent keys inherit. An explicit "?", false, or invalid project value
  // must never enable a global action. Legacy branch choices are local too.
  let inherited = {}
  if (globalText) {
    const shadowed = keysIn(text)
    for (const [key, value] of Object.entries(fallback)) if (value != null) shadowed.add(key)
    const global = parseSettings(globalText, shadowed)
    inherited = global.values
    parsed.errors.push(...global.errors.map(error => `global: ${error}`))
  }
  const settings = Object.entries(SETTINGS).map(([key, spec]) => {
    const fromFile = Object.hasOwn(parsed.values, key) && !(parsed.values[key] === '?' && fallback[key] != null)
    const fromLegacy = !fromFile && fallback[key] != null
    const source = fromFile ? 'file' : fromLegacy ? 'legacy-cfg' : Object.hasOwn(inherited, key) ? 'global' : 'default'
    const value = fromFile ? parsed.values[key] : fromLegacy ? fallback[key] : inherited[key] ?? spec.default
    return { key, value, default: spec.default, source, values: spec.values, note: spec.note }
  })
  // An explicit name that is already another branch's. `auto` is judged where the branch is opened.
  const values = Object.fromEntries(settings.map((entry) => [entry.key, entry.value])), clash = values.integration === 'auto' ? null : integrationClash(branchPlan(values))
  if (clash) parsed.errors.push(`integration: ${values.integration} (same branch as ${clash})`)
  const unset = settings.filter((entry) => SETTINGS[entry.key].required && entry.value === '?').map((entry) => entry.key)
  const legacyKeys = ['push', 'plan'].filter((key) => legacy[key] !== null)
  return { exists: text !== null, settings, errors: parsed.errors, unknown: parsed.unknown, unset, legacy: legacyKeys }
}

// What the session tools act on. land/plan are branch names or null; pushTarget is the branch
// `vibe push` publishes (land, or the current branch when land is current); coord is the
// coordination branch, never one of the code branches; integration is the branch sessions start from.
export function branchPlan(values, { branch = null, defaultBranch = null } = {}) {
  const land = isBranch(values.land) && values.land !== 'current' ? values.land : null
  const plan = values.plan === '-' ? null : isBranch(values.plan) ? values.plan : land ?? defaultBranch
  const via = values['land-via']
  return {
    land, integration: !land ? null : isBranch(values.integration) && values.integration !== 'auto' ? values.integration : `${land}-next`,
    via, push: values.push === true, deploy: isBranch(values.deploy) ? values.deploy : null, plan,
    sessionPush: values.push === true || via === 'pr' || (values['session-push'] !== false && values['coord-push'] !== false),
    pushTarget: values.push === true && via !== 'pr' ? land ?? branch : null,
    landTarget: land && land !== branch ? land : null,
    unset: values.land === '?',
    // Session coordination (src/coord-branch.mjs): its own branch, pushed at every event unless coord-push is false.
    coord: isBranch(values.coord) ? values.coord : SETTINGS.coord.default, coordPush: values['coord-push'] !== false,
  }
}

// The branch of the plan the integration branch would share its name with (a settings key, or the
// record of the coordination branch), or null.
export function integrationClash(plan) {
  if (!plan.integration) return null
  const taken = { land: plan.land, deploy: plan.deploy, plan: plan.plan, coord: plan.coord, 'the coord record': `${plan.coord}-integration` }
  return Object.keys(taken).find((key) => taken[key] === plan.integration) ?? null
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function globalSettingsFile() {
  const base = process.env.XDG_CONFIG_HOME
  return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), '.config'), 'gusta', 'SETTINGS.md')
}

export const readGlobalSettings = () => readOptional(globalSettingsFile())

// Set in the turns of a conversation that works in a worktree of its project (HYPER-41): the project's folder.
export const SETTINGS_PROJECT = 'GUSTA_SETTINGS_PROJECT'
// How agents run is the project's choice of now. A worktree has it as old as its branch, so in every worktree of the
// repository these keys are read and saved in the project's folder. The other keys stay with the branch.
const AGENT_KEYS = ['permission-mode', 'headless-mcp', 'yammy-hours', 'yammy-level', 'agents', 'agents-route', 'agents-models']

async function agentSettingsFolder(root) {
  const project = process.env[SETTINGS_PROJECT]
  if (!project || !path.isAbsolute(project) || path.resolve(root) === path.resolve(project)) return null
  // A command can name another repository, which keeps its own settings.
  const [own, theirs] = await Promise.all([root, project].map(async folder =>
    (await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'], [128]))?.trim()))
  return own && own === theirs ? project : null
}

async function resolveSettings(root, stateText) {
  const [local, state, global] = await Promise.all([
    readOptional(path.join(root, SETTINGS_FILE)),
    stateText === undefined ? readOptional(path.join(root, 'spec/STATE.md')) : stateText,
    readGlobalSettings(),
  ])
  const result = effectiveSettings(local, state, global)
  const project = await agentSettingsFolder(root)
  if (!project) return result
  const theirs = effectiveSettings(await readOptional(path.join(project, SETTINGS_FILE)), null, global)
  return { ...result, errors: [...new Set([...result.errors, ...theirs.errors])],
    settings: result.settings.map((entry, index) => AGENT_KEYS.includes(entry.key) ? theirs.settings[index] : entry) }
}

export async function settingsRoot(options) {
  if (options.root) return options.root
  const workspace = await inspectWorkspace(options)
  return workspace.git?.root ?? workspace.targetRoot
}

// Both interactive clients offer the same choices. Branch names, durations and
// the agents policy use free input and still go through the registry's validators.
export function configEntries(result, global, t = english => english) {
  return result.settings.map(entry => ({
    ...entry,
    ...(entry.key === 'ab-mode' && {
      note: t('Choose a priority for new prototype comparisons.', '새 프로토타입 비교의 우선순위를 선택하세요.'),
      choiceHints: {
        speed: t('Speed · Start all options independently.', '속도 우선 · 각 안을 독립적으로 동시에 시작합니다.'),
        balanced: t('Balanced · Share code excerpts and start together.', '균형 · 공통 코드 일부를 공유하고 동시에 시작합니다.'),
        tokens: t('Tokens · Only options reusing a new file wait for it.', '토큰 우선 · 새 파일을 재사용하는 안만 기다립니다.'),
      },
    }),
    choices: entry.values.includes('<') || !entry.values.includes('|') ? [] : entry.values.split('|'),
    canReset: entry.source === (global ? 'global' : 'file'),
  })).sort((a, b) => Number(b.key === 'orchestrator') - Number(a.key === 'orchestrator'))
}

export async function readSettings(options, stateText) {
  const root = await settingsRoot(options)
  const result = await resolveSettings(root, stateText)
  if (result.errors.length) {
    const global = result.errors.some(message => message.startsWith('global:'))
    fail(`${global ? globalSettingsFile() : SETTINGS_FILE} 값이 잘못됐습니다. /gusta config로 고치세요.`, result.errors)
  }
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
export async function defaultBranch(root, worktrees) {
  const remote = (await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], [1, 128]))?.trim()
  if (remote) return remote.replace(/^[^/]+\//, '')
  // The first branch line skips detached and bare entries.
  if (worktrees) return worktrees.find(tree => tree.branch)?.branch ?? null
  const first = (await git(root, ['worktree', 'list', '--porcelain'], [128]))?.match(/^branch refs\/heads\/(.+)$/m)
  return first?.[1] ?? null
}

function renderLine(key, value) {
  return `- ${key}: ${value}  # ${SETTINGS[key].note}`
}

// Replace each key's line in place (keeping everything else), or append it; a new file gets
// the title and preamble. The caller commits.
export function applySettings(text, changes, unset = []) {
  const eol = text?.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === null ? ['---', 'gusta-kind: settings', '---', TITLE, PREAMBLE, ''] : text.replace(/\r?\n$/, '').split(/\r?\n/).filter(line => !unset.includes(line.match(LINE)?.[1]))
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

export function projectSettingsEdit(before, { set, unset = [] }) {
  return planSettingsEdit(before, parseChanges(set), unset)
}

function planSettingsEdit(before, changes, unset) {
  for (const key of unset) {
    if (!Object.hasOwn(SETTINGS, key)) fail(`알 수 없는 설정: ${key}`)
    if (Object.hasOwn(changes, key)) fail(`같은 설정을 지정하고 해제할 수 없습니다: ${key}`)
  }
  const parsed = parseSettings(before ?? '')
  if (parsed.duplicates) return { text: before, changed: [] }
  const changed = Object.keys(changes).filter(key => parsed.values[key] !== changes[key])
  const present = keysIn(before)
  const removed = [...new Set(unset)].filter(key => present.has(key))
  if (!changed.length && !removed.length) return { text: before, changed: [] }
  const text = applySettings(before, Object.fromEntries(changed.map(key => [key, changes[key]])), removed)
  return { text, changed: [...changed, ...removed] }
}

async function editSettings(file, changes, unset = [], global = false) {
  if (!Object.keys(changes).length && !unset.length) return []
  const { text, changed } = planSettingsEdit(await readOptional(file), changes, unset)
  if (!changed.length) return []
  await mkdir(path.dirname(file), { recursive: true, ...(global ? { mode: 0o700 } : {}) })
  if (global) {
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
      await rename(temp, file)
    } finally { await rm(temp, { force: true }) }
  } else await writeFile(file, text)
  return changed
}

export async function writeSettings(root, changes) {
  return editSettings(path.join(root, SETTINGS_FILE), changes)
}

export async function vibeSettings(options = {}) {
  const changes = parseChanges(options.set)
  if (options.global) {
    if (options.targetRoot !== undefined) fail('--global과 --target은 함께 사용할 수 없습니다.')
    const file = globalSettingsFile()
    const changed = await editSettings(file, changes, options.unset, true)
    const result = effectiveSettings(await readGlobalSettings())
    for (const entry of result.settings) if (entry.source === 'file') entry.source = 'global'
    return { schemaVersion: 1, ok: !result.errors.length, file, ...result, changed }
  }
  const root = await settingsRoot(options)
  const project = await agentSettingsFolder(root)
  const edit = (folder, mine) => editSettings(path.join(folder, SETTINGS_FILE),
    Object.fromEntries(Object.entries(changes).filter(([key]) => mine(key))), options.unset?.filter(mine))
  const changed = project
    ? [...await edit(root, key => !AGENT_KEYS.includes(key)), ...await edit(project, key => AGENT_KEYS.includes(key))]
    : await edit(root, () => true)
  const result = await resolveSettings(root)
  return { schemaVersion: 1, ok: !result.errors.length, file: SETTINGS_FILE, ...result, changed }
}
