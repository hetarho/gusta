import { parseArgs } from 'node:util'
import { accountArguments, accountEnvironment, accounts, DEFAULT_ACCOUNT, ownSignIn, signInPlace, unsafeSignIn } from './accounts.mjs'
import { agyEnvironment, parseAgyModels } from './agy.mjs'
import { EFFORTS } from './spec-format.mjs'
import { readSettings, vibeSettings, agentList, AGENT_TOOLS } from './settings.mjs'
import { formatRoute, parseRoute, policyFromSettings, resolvePolicy } from './agent-policy.mjs'
import { accountKey, accountPace, limitsRuntime, readLimits, reportedUsage, resetLabel, usageStatement } from './provider-limits.mjs'
import { SkillPackageError } from './errors.mjs'
import { runProbe } from './probe-run.mjs'


// Chat keeps healthy sign-in checks between turns. A provider's authentication
// error takes precedence until a probe observes a new sign-in.
export function chatAccountCache(probe) {
  const signedOut = new Map()
  let key, catalog
  async function choose({ entries, policy, failed }, route) {
    const nextKey = JSON.stringify(entries)
    if (failed) signedOut.set(accountKey(failed.tool, failed.account), { block: failed, sawSignOut: false })
    const eligible = ({ tool }, { label }) => policy.tools.includes(tool) &&
      !policy.excludedAccounts?.includes(accountKey(tool, label))
    const profiles = entry => entry.accounts ?? [{ label: DEFAULT_ACCOUNT, loggedIn: entry.loggedIn }]
    async function refresh() {
      catalog = null
      catalog = await probe(entries)
      key = nextKey
      for (const entry of catalog.tools) {
        for (const profile of profiles(entry)) {
          const id = accountKey(entry.tool, profile.label)
          const rejected = signedOut.get(id)
          if (!rejected) continue
          if (profile.loggedIn === false) rejected.sawSignOut = true
          if (profile.loggedIn === true && rejected.sawSignOut) signedOut.delete(id)
        }
      }
    }
    const stale = !catalog || key !== nextKey || signedOut.size > 0 || catalog.tools.some(entry =>
      entry.installed && profiles(entry).some(profile => profile.loggedIn === false && eligible(entry, profile)))
    if (stale) await refresh()
    const preferred = () => route(catalog, [...signedOut.values()].map(({ block }) => block))
    let chosen = preferred()
    if (!chosen && !stale) {
      await refresh()
      chosen = preferred()
    }
    // When authentication blocks every remaining route, let the CLI try again.
    // The caller still applies policy and usage-limit blocks.
    return chosen ?? (signedOut.size ? route(catalog, []) : null)
  }
  // The next choice probes again. Rejected sign-ins stay known.
  return Object.assign(choose, { outdate() { catalog = null } })
}

// What each installed AI tool can run, read without a model call: login state, models, efforts.
// Planning (gusta-create-task) picks the cheapest sufficient option into a task's `run:`; runners
// dispatch it as written and fall back to the nearest score within SETTINGS `agents`.

// Capability tier per model family, aligned across tools by position: 1 small·fast, 2 balanced,
// 3 workhorse, 4 frontier. Claude aliases always name the family's latest model and Codex slugs
// carry the family word, so no version ID is written here. A model with no known family word gets
// UNKNOWN_TIER: it is never taken as capable, and a known model wins an equal slot.
// agy also serves Claude models under their family words. Helium and Hydrogen share the fast tier and its price.
export const TIERS = { claude: { haiku: 1, sonnet: 2, opus: 3, fable: 4 }, codex: { luna: 1, terra: 2, sol: 3, astra: 4 }, agy: { hydrogen: 1, helium: 1, haiku: 1, sonnet: 2, opus: 3, neon: 3, fable: 4, carbon: 4 } }
// A model that pairs a planner and an executor family (agy's Orchestrator) has no single tier.
const PAIRED = { agy: /(^|-)orchestrator(-|$)/ }
export const UNKNOWN_TIER = 1
const effortRank = (effort) => EFFORTS.indexOf(effort) + 1
// score (capability): one tier step is worth three effort steps, so tiers overlap at their edges
// (sonnet@xhigh = opus@low). cost: an order, not a price — tier first, then effort, since a smaller
// model is cheaper per token than a larger one at any effort.
export const capability = (tier, effort) => 3 * (tier - 1) + effortRank(effort)
export const costOrder = (tier, effort) => 10 * tier + effortRank(effort)

// What the conversation that opens gusta needs from its model, as a trait and never a model name: the
// names change with every release, the trait does not. speed = the smallest tier, balance = tier 2,
// capability = the largest tier a tool offers. The reasons and their measurements: docs/design-notes.md.
export const FITS = ['speed', 'balance', 'capability']
export const CONVERSATION = [
  { role: 'delegate', entry: '/gusta start', fit: 'balance', basis: 'measured',
    why: '맡기고 기다리고 영수증을 판단하는 대화입니다. 계약을 그대로 지키는 것이 전부라 작은 모델은 절차를 건너뛰고, 큰 모델은 같은 결과에 몇 배 느리고 비쌉니다.' },
  { role: 'decide', entry: '/gusta sketch', fit: 'capability', basis: 'survey',
    why: '대화가 직접 결정을 만듭니다. 여기서 놓친 것은 뒤의 모든 단위가 물려받습니다.' },
]
// The models of one tool that have the trait, by tier alone (superseded ones never).
export const fitModels = (fit, models) => {
  const tiers = models.filter((model) => model.known && !model.superseded).map((model) => model.tier)
  if (!tiers.length) return []
  const tier = fit === 'speed' ? Math.min(...tiers) : fit === 'capability' ? Math.max(...tiers) : 2
  return models.filter((model) => model.known && !model.superseded && model.tier === tier).map((model) => model.model)
}

// The permission mode of the conversation that opens gusta: one that opens no permission window, since
// the run it starts goes on after the person has left. Per tool, the words that start it in that mode:
// auto = a reviewer model answers each approval, bypass = nothing is checked (both vendors keep that
// one for an isolated machine). What the other modes stop on: docs/design-notes.md.
export const PERMISSION = {
  why: '맡긴 뒤에는 답할 사람이 없습니다. 다른 모드는 세션 worktree를 읽거나 커밋하는 호출에서 권한 창을 띄우고 멈춥니다. bypass는 격리된 환경에서만 씁니다.',
  modes: {
    claude: { auto: '--permission-mode auto', bypass: '--permission-mode bypassPermissions' },
    codex: { auto: '--approve-for-me', bypass: '--dangerously-bypass-approvals-and-sandbox' },
    agy: { auto: '--mode auto', bypass: '--dangerously-skip-permissions' },
  },
}
// A sandboxed shell keeps .git read-only (Codex workspace-write), so every write the CLI makes there
// fails the same way: the command has to leave the sandbox, which is an approval.
export const sandboxHint = (error) => /Read-only file system|EROFS/.test(`${error?.message}\n${error?.stderr ?? ''}\n${(error?.details ?? []).join('\n')}`)
  ? '이 셸은 샌드박스 안이라 Git 저장소에 쓸 수 없습니다 — 이 명령은 샌드박스 밖에서 실행해야 합니다. 승인 창 없이 맡기려면 대화를 gusta agents의 "대화 권한 추천" 모드로 엽니다.' : null

// The family word a model name carries (opus, terra...), null when none is known.
export const modelFamily = (tool, model) => {
  const name = String(model ?? '').toLowerCase()
  if (PAIRED[tool]?.test(name)) return null
  const words = name.split(/[^a-z0-9]+/)
  return Object.keys(TIERS[tool] ?? {}).find((name) => words.includes(name)) ?? null
}
export const familyTier = (tool, model) => {
  const family = modelFamily(tool, model)
  return family ? { tier: TIERS[tool][family], known: true } : { tier: UNKNOWN_TIER, known: false }
}

// A Claude model ID: the family word, its version, a release date and a suffix such as [1m].
const CLAUDE_ID = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[[\w-]+\])?$/
const claudeVersion = (model) => {
  const [, family, major, minor, suffix] = CLAUDE_ID.exec(String(model ?? '')) ?? []
  return family ? { family, major: Number(major), minor: Number(minor ?? 0), name: `${family} ${[major, minor].filter(Boolean).join('.')}`, suffix } : null
}

// The model IDs with a version that the tools reported in this process: all that gives an alias its version.
export function modelMemory() {
  const ids = new Set()
  return { add: (id) => { if (claudeVersion(id)) ids.add(id) }, all: () => [...ids] }
}
export const reportedModels = modelMemory()

// The name of a model as a screen shows it, such as `opus 5.6`. A Claude alias names the latest model of its family,
// so it takes the highest version among the `reported` IDs. A name without a known version stays as it is, and so
// does a Codex slug, which carries its own.
export function modelName(tool, model, reported = []) {
  const own = claudeVersion(model)
  if (own) return own.suffix ? `${own.name} ${own.suffix}` : own.name
  if (tool !== 'claude') return model
  const [, family, suffix] = /^([a-z]+)(\[[\w-]+\])?$/.exec(String(model ?? '')) ?? []
  const [latest] = reported.map(claudeVersion).filter((entry) => entry && entry.family === family)
    .sort((a, b) => b.major - a.major || b.minor - a.minor)
  return latest ? [latest.name, suffix].filter(Boolean).join(' ') : model
}
export const modelNames = (tool, models, reported) => Object.fromEntries(models.map((model) => [model, modelName(tool, model, reported)]))

// `claude --help`: the --effort levels and the aliases quoted in --model's description.
export function parseClaudeHelp(text) {
  const block = (flag) => text.match(new RegExp(`\\n\\s*${flag}\\b[^\\n]*(?:\\n\\s{8,}[^\\n-][^\\n]*)*`))?.[0] ?? ''
  const efforts = (block('--effort').match(/\(([a-z, ]+)\)/)?.[1] ?? '').split(',').map((item) => item.trim()).filter((item) => EFFORTS.includes(item))
  const aliases = [...block('--model').matchAll(/'([a-z][a-z0-9-]*)'/g)].map((match) => match[1])
  return { efforts, aliases }
}

// `codex debug models --bundled`: the picker's models (hidden ones are specialty or internal).
// A model the catalog marks for upgrade is superseded: listed, never offered.
export function parseCodexModels(text) {
  const models = JSON.parse(text)?.models
  if (!Array.isArray(models)) throw new Error('no models array')
  return models.filter((entry) => typeof entry?.slug === 'string' && (entry.visibility ?? 'list') === 'list').map((entry) => ({
    model: entry.slug,
    efforts: (entry.supported_reasoning_levels ?? []).map((level) => typeof level === 'string' ? level : level?.effort).filter((effort) => typeof effort === 'string'),
    context: Number.isSafeInteger(entry.context_window) ? entry.context_window : null,
    priority: Number.isFinite(entry.priority) ? entry.priority : null,
    superseded: entry.upgrade?.model ?? null,
  }))
}

// Login without a model call. null = the answer could not be read (never guessed).
export function parseClaudeAuth(result) {
  try {
    const status = JSON.parse(result.stdout)
    return typeof status.loggedIn === 'boolean' ? { loggedIn: status.loggedIn, auth: typeof status.authMethod === 'string' ? status.authMethod : null } : { loggedIn: null }
  } catch { return { loggedIn: null } }
}
export function parseCodexLogin(result) {
  const text = `${result.stdout}\n${result.stderr}`
  if (/not logged in/i.test(text)) return { loggedIn: false }
  if (result.code === 0 && /logged in/i.test(text)) return { loggedIn: true, auth: text.match(/logged in using (?:an? )?([\w -]+?)\s*$/im)?.[1]?.trim() ?? null }
  return { loggedIn: null }
}

// `until`: keep stdin open until the output satisfies it, for a server that drops requests at EOF.
async function run(command, args, { env, cwd, input, until, timeout = 10000 }) {
  const call = runProbe(command, args, { env, cwd, timeoutMs: timeout, maxBuffer: 32 * 1024 * 1024 })
  const stdin = call.child?.stdin
  if (until) {
    let output = ''
    stdin.on('error', () => {})
    call.child.stdout.on('data', chunk => {
      output += chunk
      if (!stdin.writableEnded && until(output)) stdin.end()
    })
    stdin.write(input)
  } else stdin?.end()
  try {
    const { stdout, stderr } = await call
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (error.code === 'ENOENT') return { missing: true, code: null, stdout: '', stderr: '' }
    return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '', timedOut: Boolean(error.killed) }
  }
}

const AUTH_PROBES = {
  claude: { args: ['auth', 'status', '--json'], parse: parseClaudeAuth },
  codex: { args: ['login', 'status'], parse: parseCodexLogin },
  // Its text contains the account identity. Only inspect the exit status.
  agy: { args: ['login', '--status'], parse: login => ({ loggedIn: login.code === 0 ? true : login.code === 1 && !login.timedOut ? false : null }) },
}

function accountRunner(tool, account, { env = process.env, cwd = process.cwd(), entries, call = run, place } = {}) {
  let selected, refused = false
  try { selected = accountEnvironment(tool, account, env, entries, place) }
  catch (error) {
    if (!unsafeSignIn(error)) throw error
    // The tool still tells its version and models. Nothing asks it for this sign-in.
    refused = true
    selected = accountEnvironment(tool, account, env, entries, null)
  }
  const childEnv = tool === 'agy' ? agyEnvironment(selected) : selected
  const runner = (command, args, extra = {}) => call(command, [...accountArguments(tool, account, entries, place), ...args], { env: childEnv, cwd, ...extra })
  return Object.assign(runner, { refused })
}

async function signInOf(tool, runner) {
  if (runner.refused) return { loggedIn: false }
  const { args, parse } = AUTH_PROBES[tool], result = await runner(tool, args)
  return result.missing ? { loggedIn: null, missing: true } : parse(result)
}

// What accountSignIn answers for a missing program, as the reason of a tool that cannot run.
export const NOT_INSTALLED = 'not-installed'

// true, false or null (it does not say). A missing program is null too, and NOT_INSTALLED with `tellMissing`.
export async function accountSignIn(tool, account, { tellMissing = false, ...options } = {}) {
  const { loggedIn, missing } = await signInOf(tool, accountRunner(tool, account, options))
  return missing && tellMissing ? NOT_INSTALLED : loggedIn
}

// The app-server response with this id, from the complete lines of its output.
const reply = (output, id) => output.split('\n').slice(0, -1).map(line => { try { return JSON.parse(line) } catch { return null } }).find(row => row?.id === id)

// What `codex app-server` reads before a request, and that request as its input lines.
const appServerInput = (id, method, params) => [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'gusta', version: '1' }, capabilities: {} } },
  { jsonrpc: '2.0', method: 'initialized' },
  { jsonrpc: '2.0', id, method, params },
].map(JSON.stringify).join('\n') + '\n'
// One request to `codex app-server` under the account: the process result and the reply row (undefined = none).
async function appServerRequest(call, method, params, extra) {
  const result = await call('codex', ['app-server'], { input: appServerInput(2, method, params), until: output => Boolean(reply(output, 2)), ...extra })
  return { result, row: reply(result.stdout ?? '', 2) }
}

export async function accountIdentity(tool, account, options) {
  try {
    const call = accountRunner(tool, account, options)
    if (call.refused) return null
    let result, value
    if (tool === 'claude') {
      result = await call('claude', ['auth', 'status', '--json'])
      const data = JSON.parse(result.stdout)
      value = data.loggedIn === true ? data.email : null
    } else if (tool === 'codex') {
      const answer = await appServerRequest(call, 'account/read', { refreshToken: false })
      result = answer.result
      value = answer.row?.result?.account?.email
    } else if (tool === 'agy') {
      result = await call('agy', ['login', '--status'])
      value = result.stdout.match(/Signed in as (.+?) \(/)?.[1]
    }
    return result?.code === 0 && typeof value === 'string' && value.trim() ? value.trim() : null
  } catch { return null }
}

// A tool's own command that prints its usage windows and calls no model. Claude's loads no settings or MCP
// server and saves no session.
const USAGE_COMMANDS = {
  claude: ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config'],
  agy: ['usage', '--output-format', 'json'],
}
const USAGE_TIMEOUT_MS = 5000
// How an account's usage windows are read without a model call, by tool: the answer rows reportedUsage is given.
const USAGE_READERS = {
  async claude(call) {
    const { code, stdout } = await call('claude', USAGE_COMMANDS.claude, { timeout: USAGE_TIMEOUT_MS })
    return code === 0 ? stdout.split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  },
  // `account/rateLimits/read` without the reset-credit lookup. Only the reply row is kept.
  async codex(call) {
    const { result, row } = await appServerRequest(call, 'account/rateLimits/read', { excludeResetCreditDetails: true }, { timeout: USAGE_TIMEOUT_MS })
    return result.code === 0 && row ? [row] : []
  },
  async agy(call) {
    const { code, stdout } = await call('agy', USAGE_COMMANDS.agy, { timeout: USAGE_TIMEOUT_MS })
    return code === 0 ? [JSON.parse(stdout)] : []
  },
}

// Whether the tool has such a command.
export const asksUsage = (tool) => Object.hasOwn(USAGE_READERS, tool)

// The figure the tool reports for one account, as reportedUsage gives it. null = no such reading or no figure.
// The tool can answer from its own cache, so a figure does not show that the sign-in still works.
export async function accountUsageReport(tool, account, options) {
  if (!asksUsage(tool)) return null
  try {
    const call = accountRunner(tool, account, options)
    if (call.refused) return null
    return (await USAGE_READERS[tool](call)).map(row => reportedUsage(tool, row)).findLast(Boolean) ?? null
  } catch { return null }
}

const PROBES = {
  async claude(call) {
    const version = await call('claude', ['--version'])
    if (version.missing) return { installed: false }
    const [help, auth] = await Promise.all([call('claude', ['--help']), signInOf('claude', call)])
    const parsed = help.code === 0 ? parseClaudeHelp(help.stdout) : { efforts: [], aliases: [] }
    const entry = { installed: true, version: version.stdout.trim() || null, ...auth }
    if (!parsed.efforts.length) return { ...entry, error: 'help-unparsed', models: [] }
    const aliases = [...new Set([...Object.keys(TIERS.claude), ...parsed.aliases])]
    // Each alias takes every --effort level; a model below a level runs at its highest one (the CLI's rule).
    return { ...entry, models: aliases.map((model) => ({ model, efforts: parsed.efforts, context: null, inHelp: parsed.aliases.includes(model) })) }
  },
  async codex(call) {
    const version = await call('codex', ['--version'])
    if (version.missing) return { installed: false }
    const [models, login] = await Promise.all([call('codex', ['debug', 'models', '--bundled']), signInOf('codex', call)])
    const entry = { installed: true, version: version.stdout.trim() || null, ...login }
    try {
      if (models.code !== 0) throw new Error('exit')
      return { ...entry, models: parseCodexModels(models.stdout) }
    } catch { return { ...entry, error: 'models-unavailable', models: [] } }
  },
  // `agy login --status` exits 0 when signed in and 1 when not; its text (the account) is never read.
  async agy(call) {
    const version = await call('agy', ['--version'])
    if (version.missing) return { installed: false }
    const [models, login] = await Promise.all([call('agy', ['models']), signInOf('agy', call)])
    const entry = { installed: true, version: version.stdout.trim() || null, ...login }
    const parsed = models.code === 0 ? parseAgyModels(models.stdout) : []
    return parsed.length ? { ...entry, models: parsed } : { ...entry, error: 'models-unavailable', models: [] }
  },
}

// The state of a tool that keeps a sign-in of the project user's own (ARCH-16), read by a project session that has none.
export const SIGNED_OUT_FOR_PROJECTS = 'signed-out-for-projects'
// What `gusta agents` prints for it: a room's coordinator reads the line to say why the tool is not used.
export const projectSignInLine = (tool, t) => `${tool}\t${t(
  'not signed in for project sessions: the owner signs in to it for rooms from the accounts view',
  '프로젝트 세션용 로그인이 없습니다. 소유자가 계정 화면에서 방용 로그인을 하면 쓸 수 있습니다')}`

// What `gusta agents` prints under a tool for each of its accounts: sign-in, usage and the time it resets, or why
// there is no figure.
const NO_FIGURE = { 'no-report-yet': '로그인 뒤 보고 없음', 'tool-reports-none': '도구가 수치를 주지 않음' }
export const accountLines = (tool, now = Date.now()) => (tool.accounts ?? []).map((account) => {
  const login = account.loggedIn === null ? '확인 불가' : account.loggedIn ? '됨' : '안 됨'
  const usage = account.usage === null || account.usage === undefined ? `사용량 모름 (${NO_FIGURE[account.usageReason] ?? '-'})`
    : `사용량 ${account.usage}%\t리셋 ${account.usageResetAt ? resetLabel(account.usageResetAt, now) : '모름'}`
  return `  ${tool.tool}/${account.label}\t로그인 ${login}\t${usage}`
})

// The catalog from probe results. Options are offered models × known efforts, one per tool·tier·effort
// (a known model first, then the tool's own picker priority), cheapest first.
export function buildCatalog(probes, agents = null, { limits = null, now = Date.now() } = {}) {
  const order = (tool) => agents?.includes(tool) ? agents.indexOf(tool) : AGENT_TOOLS.length
  // The last percentage a session saw the tool report; null = unknown.
  const usage = (tool) => {
    const { usage: percent, usageResetAt: resetAt = null, usageAt: at } = usageStatement(limits, tool, { now })
    return percent === null ? null : { percent, resetAt, at }
  }
  const reason = (tool) => { const { usageReason } = usageStatement(limits, tool, { now }); return usageReason ? { usageReason } : {} }
  // An account's `usage` is a plain percentage for readers. Routing takes its shares from the limits record, since a
  // caller can hold this catalog past a reset.
  // `pace` (absent = none) is what routing orders a tool's accounts by when its caller hands in no fresher one.
  const accountRows = (tool, rows) => rows.map((row) => {
    const pace = accountPace(limits, tool, row.label, now)?.pace
    return { ...row, usageResetAt: null, ...usageStatement(limits, tool, { account: row.label, now }), ...(Number.isFinite(pace) ? { pace } : {}) }
  })
  const tools = AGENT_TOOLS.map((tool) => {
    const probe = probes[tool] ?? { installed: false }
    const models = (probe.models ?? []).map((entry) => ({ ...entry, ...familyTier(tool, entry.model) }))
    // The server installs such a tool for the project user at the rooms sign-in, so a missing one is not signed in yet.
    const closed = probe.ownSignIn && (!probe.installed || (probe.accounts ?? [probe]).every((account) => account.loggedIn === false))
    const status = closed ? SIGNED_OUT_FOR_PROJECTS : !probe.installed ? 'not-installed' : probe.error ? 'unknown' : 'ok'
    return { tool, installed: Boolean(probe.installed), version: probe.version ?? null, loggedIn: probe.installed ? probe.loggedIn ?? null : false,
      ...(probe.auth ? { auth: probe.auth } : {}), allowed: Boolean(agents?.includes(tool)), status, usage: usage(tool), ...reason(tool), models, ...(probe.accounts ? { accounts: accountRows(tool, probe.accounts) } : {}), ...(probe.error ? { error: probe.error } : {}) }
  })
  const slots = new Map()
  for (const entry of tools.filter((item) => item.status === 'ok')) {
    for (const model of entry.models.filter((item) => !item.superseded)) {
      for (const effort of EFFORTS.filter((item) => model.efforts.includes(item))) {
        const key = `${entry.tool}\0${model.tier}\0${effort}`, held = slots.get(key)
        const better = !held || (model.known && !held.model.known) || (model.known === held.model.known && (model.priority ?? Infinity) < (held.model.priority ?? Infinity))
        if (better) slots.set(key, { tool: entry.tool, model, effort })
      }
    }
  }
  const options = [...slots.values()].map(({ tool, model, effort }) => ({ tool, model: model.model, effort, score: capability(model.tier, effort), cost: costOrder(model.tier, effort), allowed: Boolean(agents?.includes(tool)), ...(model.known ? {} : { known: false }) }))
    .sort((a, b) => a.cost - b.cost || b.score - a.score || order(a.tool) - order(b.tool) || a.tool.localeCompare(b.tool) || a.model.localeCompare(b.model))
  // The smallest context window among the models the allowed tools offer; a tool that cannot tell is listed.
  const offered = options.filter((option) => option.allowed)
  const contexts = offered.map((option) => ({ tool: option.tool, model: option.model, tokens: tools.find((entry) => entry.tool === option.tool).models.find((model) => model.model === option.model).context }))
  const minContext = contexts.filter((entry) => entry.tokens !== null).sort((a, b) => a.tokens - b.tokens)[0] ?? null
  const contextUnknown = [...new Set(contexts.filter((entry) => entry.tokens === null).map((entry) => entry.tool))]
  // The conversation is the tool the person is typing in, so every readable tool is listed, allowed or not.
  const conversation = CONVERSATION.map((entry) => ({ ...entry,
    models: Object.fromEntries(tools.filter((tool) => tool.status === 'ok').map((tool) => [tool.tool, fitModels(entry.fit, tool.models)]).filter(([, models]) => models.length)) }))
  const permission = { why: PERMISSION.why, modes: Object.fromEntries(tools.filter((tool) => tool.installed && PERMISSION.modes[tool.tool]).map((tool) => [tool.tool, PERMISSION.modes[tool.tool]])) }
  return { tools, options, minContext, contextUnknown, conversation, permission }
}

// gusta agents [--json]. deps.call(command, args, { env, cwd }) replaces the CLI runner; deps.agents the SETTINGS policy text;
// deps.limits() the clone's limits.json read.
export async function agentCatalog(options = {}, deps = {}) {
  const entries = (deps.accounts ?? accounts)()
  const cwd = options.targetRoot ?? process.cwd()
  const place = deps.place === undefined ? signInPlace() : deps.place
  const scope = { env: options.env, cwd, entries, call: deps.call, place }
  const policy = deps.agents !== undefined ? resolvePolicy({ agents: deps.agents, route: deps.route }) : policyFromSettings((await readSettings(options)).settings)
  const probes = Object.fromEntries(await Promise.all(AGENT_TOOLS.map(async (tool) => {
    const probe = await PROBES[tool](accountRunner(tool, DEFAULT_ACCOUNT, scope))
    const named = await Promise.all(entries.filter(entry => entry.tool === tool).map(async ({ label }) => ({
      label, loggedIn: probe.installed ? await accountSignIn(tool, label, scope) : false,
    })))
    return [tool, { ...probe, ownSignIn: place?.role === 'project' && ownSignIn(tool, place), accounts: [{ label: DEFAULT_ACCOUNT, loggedIn: probe.installed ? probe.loggedIn ?? null : false }, ...named] }]
  })))
  const readHeld = deps.limits ?? (async () => { const runtime = await limitsRuntime(cwd); return runtime ? readLimits(runtime) : null })
  return { schemaVersion: 1, modelRequests: 0, agents: policy.tools, policy, ...buildCatalog(probes, policy.tools, { limits: await readHeld(), now: deps.now?.() }) }
}

const fail = (message, details) => { throw new SkillPackageError(message, details) }

// Show the policy with its interpretation or, with `set`, write both settings in one change. The caller commits.
export async function agentsPolicy({ set, tools, switchAt, excludedAccounts = [], ...scope } = {}) {
  const read = async (changes) => {
    const result = await vibeSettings({ ...scope, ...(changes ? { set: changes } : {}) })
    if (!result.ok) fail(`${result.file} 값이 잘못됐습니다. /gusta config로 고치세요.`, result.errors)
    return policyFromSettings(result.settings)
  }
  if (set === undefined) {
    if (tools !== undefined || switchAt !== undefined || excludedAccounts.length) fail('--tools, --switch, --exclude-account는 --set과 함께 사용하세요.')
    return { schemaVersion: 1, ...await read() }
  }
  const text = set.trim()
  if (['', '?'].includes(text)) fail('정책 문장이나 도구 목록을 적으세요.')
  let route = '-'
  if (agentList(text)) {
    if (tools !== undefined || switchAt !== undefined) fail('도구 목록은 그대로 해석하므로 --tools와 --switch를 받지 않습니다.')
    if (excludedAccounts.length) route = formatRoute({ tools: agentList(text), switchAt: null, excludedAccounts }, text)
  } else {
    const list = agentList(tools)
    if (!list) fail(`정책 문장에는 해석이 필요합니다. --tools에 쓸 도구를 우선순위대로 적으세요 (${AGENT_TOOLS.join(',')}).`)
    if (![undefined, '-'].includes(switchAt) && !/^(100|[1-9]\d?)$/.test(switchAt)) fail('--switch는 1~100 또는 -입니다.')
    route = formatRoute({ tools: list, switchAt: [undefined, '-'].includes(switchAt) ? null : Number(switchAt), excludedAccounts }, text)
  }
  if (route !== '-' && !parseRoute(route)) fail('--exclude-account에는 서로 다른 <tool>/<label>을 적으세요.')
  const old = await read()
  const { text: saved, ...interpretation } = await read([`agents=${text}`, `agents-route=${route}`])
  return { schemaVersion: 1, old: old.text, new: saved, interpretation }
}

const interpreted = ({ tools, switchAt, source }) => `해석: ${tools.join(',')} · 사용량 전환 ${switchAt === null ? '없음' : `${switchAt}%`} · ${source}`

// gusta agents policy [--set <text> [--tools <list>] [--switch <n|->] [--exclude-account <tool>/<label>]] [--global | --target <path>] [--json]
export async function agentsPolicyCLI(args) {
  let values
  try {
    const text = { type: 'string' }, flag = { type: 'boolean' }
    values = parseArgs({ args, options: { set: text, tools: text, switch: text, 'exclude-account': { ...text, multiple: true }, target: text, global: flag, json: flag } }).values
  } catch (error) { fail('gusta agents policy [--set <정책> [--tools <목록>] [--switch <n|->] [--exclude-account <tool>/<label>]] [--global | --target <경로>] [--json]', [error.message]) }
  const { json, target, switch: switchAt, 'exclude-account': excludedAccounts, ...options } = values
  const result = await agentsPolicy({ ...options, switchAt, excludedAccounts, ...(target === undefined ? {} : { targetRoot: target }) })
  if (json) return process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  process.stdout.write(options.set === undefined ? `${result.text}\n${interpreted(result)}\n`
    : `정책: ${result.old} → ${result.new}\n${interpreted(result.interpretation)}\n`)
  if (result.warning) process.stderr.write(`경고: ${result.warning}\n`)
}
