import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { SkillPackageError } from './errors.mjs'
import { readSettings, AGENT_TOOLS } from './settings.mjs'
import { PROVIDERS } from './providers.mjs'
import { agentCatalog, capability, costOrder, familyTier, modelFamily } from './agent-catalog.mjs'
import { routeAgent, runLabel, startOf } from './agent-route.mjs'
import { BY_DIFFICULTY, OWN, effortsFromSettings, minPaceFromSettings, workModeFromSettings, modelChoice, modelsFromSettings, parsePreferences, policyFromSettings } from './agent-policy.mjs'
import { scoreRows } from './route-score.mjs'
import { claudeEffort } from './agent-adapter.mjs'
import { agyEffort } from './agy.mjs'
import { EFFORTS } from './spec-format.mjs'
import { yammyBranch } from './yammy-policy.mjs'
import { git } from './workspace.mjs'
import { readLimits, activeLimits, firstRelease, limitBlocks, limitHolds, limitTimes, modelShare, routingLimits } from './provider-limits.mjs'
import { runProbe } from './probe-run.mjs'

const PROBE_TIMEOUT_MS = 5000
const adapter = fileURLToPath(new URL('../bin/gusta-agent-adapter.mjs', import.meta.url))
// Preserve the existing auto-probe priority, independent of the settings display order.
const supported = ['codex', ...AGENT_TOOLS.filter((name) => name !== 'codex')]
const listed = (provider, help) => PROVIDERS[provider].optional.filter((flag) => help.includes(flag))
// One answer per provider and PATH for this process: inspection fills it, providerFlags reuses it.
const known = new Map()
const knownKey = (provider, env) => `${provider}\0${env.PATH ?? ''}`

async function probe(provider, cwd, env) {
  try {
    const [{ stdout: version }, usage] = await Promise.all([
      runProbe(provider, ['--version'], { cwd, env, timeoutMs: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }),
      runProbe(provider, PROVIDERS[provider].help, { cwd, env, timeoutMs: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }),
    ])
    // agy prints its help to stderr.
    const help = usage.stdout + usage.stderr
    const missing = PROVIDERS[provider].required.filter((flag) => !help.includes(flag))
    const extraFlags = listed(provider, help)
    known.set(knownKey(provider, env), Promise.resolve(extraFlags))
    return { provider, available: true, compatible: missing.length === 0, version: version.trim(), missing, extraFlags }
  } catch (error) {
    return { provider, available: error.code !== 'ENOENT', compatible: false, error: error.code === 'ENOENT' ? 'not-installed' : error.killed ? 'probe-timeout' : 'probe-failed' }
  }
}

// The optional flags a provider CLI supports, without a model call: this process's inspection
// when it ran, else one cached `--help`. A failed probe (even a synchronous spawn error) means none.
// The cache lives for the process: a CLI updated mid-run keeps its first answer until the next run.
export async function providerFlags(provider, { env = process.env, cwd, run = runProbe } = {}) {
  if (!PROVIDERS[provider]?.optional?.length) return []
  const key = knownKey(provider, env)
  if (!known.has(key)) known.set(key, (async () => {
    try {
      const help = run(provider, PROVIDERS[provider].help, { cwd, env, timeoutMs: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 })
      help.child?.stdin?.end()
      const { stdout, stderr } = await help
      return listed(provider, stdout + stderr)
    } catch { return [] }
  })())
  return known.get(key)
}

export async function inspectProviders(options = {}) {
  const env = options.env ?? process.env
  const providers = await Promise.all(supported.map((provider) => probe(provider, options.targetRoot ?? process.cwd(), env)))
  const selected = providers.find((entry) => entry.compatible)?.provider ?? null
  return { schemaVersion: 1, providers, autoProvider: selected, authentication: 'not-checked', modelRequests: 0 }
}

export async function inspectOrca(options = {}) {
  const env = options.env ?? process.env
  const candidates = options.orcaCommand ? [options.orcaCommand] : env.ORCA_CLI_COMMAND ? [env.ORCA_CLI_COMMAND] : [
    'orca', 'orca-dev', 'orca-ide',
    ...(process.platform === 'darwin' ? ['/Applications/Orca.app/Contents/Resources/bin/orca', path.join(os.homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca')] : []),
  ]
  for (const command of candidates) {
    let version
    try { version = (await runProbe(command, ['--version'], { env, cwd: options.targetRoot, timeoutMs: PROBE_TIMEOUT_MS })).stdout.trim() } catch { continue }
    let reachable = false, capabilities = [], error = null
    try {
      const receipt = JSON.parse((await runProbe(command, ['status', '--json'], { env, cwd: options.targetRoot, timeoutMs: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 })).stdout)
      reachable = receipt.ok === true && receipt.result?.runtime?.reachable === true
      capabilities = (receipt.result?.runtime?.capabilities ?? []).filter((value) => value.startsWith('orchestration.'))
      if (!reachable) error = 'runtime-unavailable'
    } catch { error = 'runtime-unavailable' }
    return { available: true, command, version, reachable, capabilities, error, onPath: !path.isAbsolute(command) }
  }
  return { available: false, reachable: false, error: 'cli-not-found', registration: 'Settings → General → Orca CLI' }
}

// One provider name for a one-off headless session (scout, A/B variant): the requested one if
// its CLI is compatible, else the auto choice. No model call.
export async function availableProvider(options = {}, inspect = inspectProviders) {
  const requested = options.provider ?? 'auto'
  if (!['auto', ...supported].includes(requested)) throw new SkillPackageError(`지원하지 않는 실행기: ${requested}. auto, ${supported.join(', ')} 중 선택하세요.`)
  const inspection = await inspect(options)
  const provider = requested === 'auto' ? inspection.autoProvider : requested
  if (!inspection.providers.some((entry) => entry.provider === provider && entry.compatible)) throw new SkillPackageError(`사용 가능한 ${requested} CLI가 없습니다. work doctor로 설치/호환성을 확인하세요.`)
  return provider
}

// The owner's model choices and role efforts (agents-efforts) for a session started from this checkout.
// Yammy's sessions take none.
async function delegatedChoices(entries, root) {
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1, 128]))?.trim()
  return yammyBranch(branch) ? { models: {}, efforts: {} } : { models: modelsFromSettings(entries), efforts: effortsFromSettings(entries) }
}

// The model a pinned effort (a scout's, a comparison's, a gap reading's) is checked against on one tool, and the efforts it takes: the pinned
// model (or its family), else the agents-models model the tool still lists, else its own setting (any listed
// model), else the class of the start. A tool without that class takes the one nearest the start. open: what the tool can
// run now, in place of all that it lists. tier: the class. null: the list cannot tell, so the effort goes as named.
function scoutModel(tool, catalog, { model, models, start, open = null }) {
  const all = catalog.tools.find((entry) => entry.tool === tool)?.models ?? []
  const taken = (entries) => EFFORTS.filter((effort) => entries.some((entry) => entry.efforts.includes(effort)))
  if (model) {
    const family = modelFamily(tool, model)
    const entry = all.find((item) => item.model === model) ?? (family && all.find((item) => modelFamily(tool, item.model) === family))
    return entry ? { model, efforts: taken([entry]) } : null
  }
  if (!all.length) return null
  const chosen = all.find((item) => item.model === models[tool] && !item.superseded)
  if (chosen) return { model: chosen.model, efforts: taken([chosen]) }
  const tierOf = (entry) => familyTier(tool, entry.model).tier
  const options = modelChoice(models, tool) === OWN ? [] : open ?? catalog.options.filter((option) => option.tool === tool)
  if (!options.length) return { model: null, efforts: taken(all) }
  const rank = (option) => [Number(tierOf(option) !== start.tier), Math.abs(option.score - capability(start.tier, start.effort)), costOrder(tierOf(option), option.effort)]
  const [nearest] = [...options].sort((a, b) => rank(a).map((value, index) => value - rank(b)[index]).find(Boolean) ?? 0)
  const tier = tierOf(nearest)
  return { model: nearest.model, tier, efforts: taken(all.filter((item) => !item.superseded && tierOf(item) === tier)) }
}

// Claude and agy run ultra as max: a route shows what its session was given.
const RUNS_AS = { claude: claudeEffort, agy: agyEffort }

// The tool·model·effort of a one-off headless session (an A/B variant or scaffold, a scout, a gap reading): a tool the
// person names (--provider) within the SETTINGS agents policy, else the first tool in it, past an
// incompatible CLI, one at a usage limit or over the policy's switch percentage (limits.json under
// runtime). The model and the effort nobody pinned come from the role or options.difficulty (routeAgent),
// the effort from SETTINGS agents-efforts first when the role is set there.
// avoid: routes that ended this work with nothing to show.
// options.prefer: a coordinator's preference (parsePreferences). It is passed over where it cannot run, the answer's
// preference says why, and a tool or a model named beside it wins.
// A scout's, a comparison's or a gap reading's options.effort runs exactly, or is refused: a tool that does not take it is
// passed over.
// A named difficulty (options.difficulty) is refused when the tool runs at its own setting and would drop
// it: neither a model nor an effort would come from it. The model of a preference stands for it. A tool whose models
// cannot be read is left alone.
// options.kind: the kind of work a coordinator named (workKindOf), else that of the role.
// deps: inspect (inspectProviders), catalog (agentCatalog), ranking (readRanking, none = every model counts the same), now.
// No model call. The answer names the kind, and with no tool or model pinned the scores (scoreRows).
export async function sessionRoute(options = {}, role, { root, runtime = null, inspect = inspectProviders, catalog = null, ranking = null, now = Date.now, avoid = [] } = {}) {
  startOf(role, options.difficulty)
  const preferred = options.prefer === undefined ? [] : parsePreferences(options.prefer)
  const { settings } = await readSettings({ root })
  const mode = workModeFromSettings(settings, options.workMode)
  const policy = policyFromSettings(settings), { models, efforts } = await delegatedChoices(settings, root)
  const fixed = (options.provider ?? 'auto') !== 'auto' ? options.provider : null
  const inspection = await inspect(options)
  const effort = ['scout', 'variant', 'gaps'].includes(role) ? options.effort ?? null : null
  const given = (route) => effort ? { ...route, effort: RUNS_AS[route.tool]?.(route.effort) ?? route.effort } : route
  // A named tool runs whatever its limit or sign-in record says: routing only fills in its model and effort. A window that
  // is full holds it until the reset.
  const asNamed = fixed && !accounts().length && !policy.excludedAccounts?.length && (options.model || [OWN, BY_DIFFICULTY].includes(modelChoice(models, fixed)))
    ? { tool: fixed, model: options.model ?? null, effort: options.effort ?? null, source: 'explicit' } : null
  if (asNamed) {
    const tool = await availableProvider(options, async () => inspection)
    if (!policy.tools.includes(tool)) throw new SkillPackageError(`${tool}: SETTINGS agents 정책에서 제외된 도구입니다 (허용: ${policy.tools.join(',')}).`)
  }
  const limits = runtime ? await readLimits(runtime) : null
  const active = (part) => limits ? activeLimits({ ...limits, ...part }, now()) : []
  const held = active(asNamed ? { entries: [] } : {})
  // The named tool as it is, for what the list says nothing of.
  const asGiven = (limits) => asNamed && !limits.some((limit) => (limit.account ?? DEFAULT_ACCOUNT) === DEFAULT_ACCOUNT && limitHolds(limit, asNamed)) ? asNamed : null
  if (options.model && options.effort && !effort && asGiven(held)) return asNamed
  const incompatible = AGENT_TOOLS.filter((tool) => !inspection.providers.some((entry) => entry.provider === tool && entry.compatible)).map((tool) => ({ tool, reason: 'incompatible' }))
  const read = catalog ?? (() => agentCatalog({ targetRoot: root, env: options.env ?? process.env }))
  const [listing, ranks] = await Promise.all([read(), ranking?.() ?? null]), minPace = minPaceFromSettings(settings)
  const figures = (at) => { const { held: _, ...read } = routingLimits(limits ?? { entries: [] }, policy.tools, at); return read }
  // One route while these limits hold, by the usage at that time.
  const routeOn = (holding, at, more) => routeAgent({ role, mode, difficulty: options.difficulty, kind: options.kind ?? null, ranking: ranks, minPace, policy, ...figures(at), catalog: listing, models, ...more,
    blocked: [...incompatible, ...(more.blocked ?? []), ...limitBlocks(holding)] })
  // What a tool can run then without the pinned effort: past the switch only when nothing is under it.
  const openOn = (tool, holding, at) => {
    const open = routeOn(holding, at, { explicit: { tool } }).candidates.filter(({ model }) => model)
    const under = open.filter(({ model, account }) => !(modelShare(limits, tool, model, at, account) >= policy.switchAt))
    return under.length ? under : open
  }
  // The options that a pinned effort leaves then, and the tools that do not take it (unfit).
  const fitted = (holding, at) => {
    const unfit = [], classes = new Map()
    if (!effort) return { offered: listing, unfit }
    const start = startOf(role, options.difficulty), tierOf = ({ tool, model }) => familyTier(tool, model).tier
    // The tools routeAgent will look at: the named one, or those that list a model pinned without its tool.
    const lists = (tool) => listing.tools.some((entry) => entry.tool === tool && entry.models.some((item) => item.model === options.model && !item.superseded))
    let scope = fixed ? policy.tools.filter((tool) => tool === fixed) : policy.tools
    if (!fixed && options.model && scope.some(lists)) scope = scope.filter(lists)
    for (const tool of scope.filter((name) => !incompatible.some((block) => block.tool === name))) {
      const base = scoutModel(tool, listing, { model: options.model, models, start })
      if (!base) continue
      // While something can run at this effort, the class is that of what can run without it. A class that only the limits
      // brought in, or that can run at this effort only after a reset, leaves the choice to the router.
      const open = base.tier ? openOn(tool, holding, at) : [], exact = open.filter((option) => option.effort === effort)
      const taken = exact.length ? scoutModel(tool, listing, { models, start, open }) : base, fits = taken.efforts.includes(effort)
      if (exact.length && (fits ? !exact.some((option) => tierOf(option) === taken.tier) : taken.tier !== base.tier)) continue
      if (!fits) unfit.push({ tool, ...taken })
      else if (taken.tier && taken.tier !== start.tier) classes.set(tool, taken.tier)
    }
    // Only the pinned effort is offered, so a fallback after a limit never joins it to a model without it.
    return { unfit, offered: { ...listing, options: listing.options.filter((option) => option.effort === effort && (!classes.has(option.tool) || tierOf(option) === classes.get(option.tool))) } }
  }
  // A recorded limit on some models of a tool that runs as named turns it to the others, where one of them could run.
  const narrow = asNamed ? active({ usage: {} }).filter((limit) => limit.family || limit.families) : []
  const during = (holding, at = now()) => {
    const { offered, unfit } = fitted(holding, at)
    return routeOn(holding, at, { preferred, avoid, catalog: offered, efforts, explicit: { tool: fixed, model: options.model ?? null, effort: options.effort ?? null },
      blocked: unfit.map(({ tool }) => ({ tool, reason: 'effort-unsupported' })) })
  }
  const stops = narrow.length && during(narrow).chosen ? active({ entries: narrow }) : held
  const routed = during(stops), refusals = () => routed.skipped.map(({ option, reason }) => `${runLabel(option)}: ${reason}`)
  const unfit = routed.chosen ? [] : [stops, []].map((holding) => fitted(holding, now()).unfit).find((tools) => tools.length) ?? []
  // A list that has a route once no limit holds it stands: the tool without a model is none in its place.
  const unlisted = !routed.chosen && !unfit.length && !during([]).chosen
  const unrouted = (limits) => unlisted ? asGiven(limits) : null
  // Stopped by limits alone: when the first of them ends. What can run then is read at the last reset that has passed.
  const releasedAt = (holding) => Math.max(...stops.filter((entry) => !holding.includes(entry)).map((entry) => Date.parse(entry.resetAt)))
  const release = routed.chosen ?? unrouted(stops) ? [] : firstRelease(stops, (holding) => during(holding, releasedAt(holding)).chosen ?? unrouted(holding))
  if (release.length) throw new SkillPackageError(`${asNamed ? asNamed.tool : 'SETTINGS agents의 도구'}가 사용량 한도라 지금 실행할 수 없습니다 — ${limitTimes(release, now())}에 한도가 풀리면 실행할 수 있습니다.`, refusals())
  if (!routed.chosen && unfit.length) {
    const takes = unfit.map(({ tool, model, efforts }) => `${runLabel({ tool, model })}의 effort는 ${efforts.join('|') || '없음'}`)
    throw new SkillPackageError(`--effort ${effort}로 ${role === 'scout' ? '탐색' : '실행'}할 수 없습니다 — ${takes.join(', ')}.`, refusals())
  }
  // Its own setting applies no difficulty, and with both a model and an effort pinned no setting would.
  const refuseUnapplied = ({ tool }) => {
    if (!options.difficulty || (options.model && options.effort) || modelChoice(models, tool) !== OWN) return
    if (listing.tools.find((entry) => entry.tool === tool)?.status !== 'ok') return
    throw new SkillPackageError(`${tool}는 도구 자체 설정으로 돌아서 난이도 ${options.difficulty}를 적용할 수 없습니다 — 난이도로 모델을 고르려면 agents-models에 ${tool}:${BY_DIFFICULTY}를 저장하세요.`)
  }
  if (!routed.chosen && unrouted(stops)) { refuseUnapplied(asNamed); return given(asNamed) }
  if (!routed.chosen) throw new SkillPackageError('SETTINGS agents의 도구 중 실행할 수 있는 것이 없습니다 — gusta agents로 설치·로그인을 확인하세요.', refusals())
  if (routed.warning) process.stderr.write(`경고: ${routed.warning}\n`)
  if (routed.source !== 'preference' || !routed.chosen.model) refuseUnapplied(routed.chosen)
  const scores = fixed || options.model ? [] : scoreRows(routed)
  return { ...given(routed.chosen), ...(routed.mode ? { mode: routed.mode } : {}), source: routed.source, ...(routed.kind ? { kind: routed.kind } : {}), ...(scores.length ? { scores } : {}), ...(routed.preference ? { preference: routed.preference } : {}), ...(routed.warning ? { warning: routed.warning } : {}) }
}

export async function workDoctor(options = {}) {
  const [providers, orca] = await Promise.all([inspectProviders(options), inspectOrca(options)])
  return { ...providers, orca }
}

// The built-in adapter command line for one route ({ model, effort }, either may be null: the CLI's
// own setting); flags are the provider's supported optional flags.
export const adapterArgs = (provider, { model = null, effort = null } = {}, flags = []) => [adapter, '--provider', provider, ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), ...flags.flatMap((flag) => ['--provider-flag', flag])]

// The built-in adapter's roles. A provider the run names (--provider, --providers, workers, a reviewer
// provider) pins that tool; 'auto' (the default) leaves the tool to agent-route at every dispatch: the
// task's run: within SETTINGS agents (provider 'route', no fixed args). compatible lists the CLIs a
// routed dispatch may take, flags their optional flags.
export async function builtInAdapter(options = {}) {
  if (options.provider !== undefined && (options.providers !== undefined || options.workers !== undefined)) throw new SkillPackageError('--provider와 혼합 워커 설정을 함께 지정할 수 없습니다.')
  if (options.providers !== undefined && options.workers !== undefined) throw new SkillPackageError('providers와 workers 설정 중 하나만 지정하세요.')
  let requests
  if (options.workers !== undefined) {
    if (!Array.isArray(options.workers) || !options.workers.length || options.workers.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.provider !== 'string')) throw new SkillPackageError('workers에는 provider와 선택적 model을 가진 객체 배열이 필요합니다.')
    if (options.model !== undefined) throw new SkillPackageError('workers 설정에서는 각 워커의 model을 지정하세요.')
    requests = options.workers
  } else if (options.providers !== undefined) {
    const providers = typeof options.providers === 'string' ? options.providers.split(',').map((value) => value.trim()) : options.providers
    if (!Array.isArray(providers) || !providers.length || providers.some((value) => !supported.includes(value))) throw new SkillPackageError(`providers는 ${supported.join(',')} 목록이어야 합니다. 같은 도구를 반복해 비율을 지정할 수 있습니다.`)
    if (options.model !== undefined) throw new SkillPackageError('혼합 실행의 모델은 adapter 파일의 workers 항목별로 지정하세요.')
    requests = providers.map((provider) => ({ provider }))
  } else requests = [{ provider: options.provider ?? 'auto', model: options.model }]
  for (const value of [...requests.map((entry) => entry.provider), options.reviewerProvider ?? 'auto']) {
    if (!['auto', ...supported].includes(value)) throw new SkillPackageError(`지원하지 않는 실행기: ${value}. auto, ${supported.join(', ')} 중 선택하세요.`)
  }
  const inspection = await inspectProviders(options)
  const select = (requested) => {
    if (requested === 'auto') return null
    const entry = inspection.providers.find((item) => item.provider === requested && item.compatible)
    if (!entry) throw new SkillPackageError(`사용 가능한 ${requested} CLI가 없습니다. work doctor로 설치/호환성을 확인하세요.`, inspection.providers.map((item) => JSON.stringify(item)))
    return entry
  }
  const configure = (entry, model) => {
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) throw new SkillPackageError('model은 비어 있지 않은 문자열이어야 합니다.')
    if (!entry) return { command: process.execPath, args: null, provider: 'route', version: null, model: model ?? null }
    return { command: process.execPath, args: adapterArgs(entry.provider, { model }, entry.extraFlags), provider: entry.provider, version: entry.version, model: model ?? null }
  }
  const workers = requests.map((entry) => configure(select(entry.provider), entry.model))
  const worker = workers[0]
  // A pinned worker's reviewer keeps its tool unless one is named; a routed worker's reviewer is routed too.
  const reviewer = options.reviewerProvider ? select(options.reviewerProvider) : worker.provider === 'route' ? null : select(worker.provider)
  const compatible = inspection.providers.filter((entry) => entry.compatible)
  if (!compatible.length) throw new SkillPackageError(`사용 가능한 ${supported.join('·')} CLI가 없습니다. work doctor로 설치/호환성을 확인하세요.`, inspection.providers.map((item) => JSON.stringify(item)))
  const inheritedModel = !options.reviewerProvider && workers.length === 1 && reviewer ? requests[0].model : undefined
  const roles = { worker, reviewer: configure(reviewer, options.reviewerModel ?? inheritedModel) }
  return { kind: 'builtin', roles, workers, compatible: compatible.map((entry) => entry.provider), flags: Object.fromEntries(compatible.map((entry) => [entry.provider, entry.extraFlags ?? []])),
    ...Object.fromEntries(['timeoutMs', 'maxDispatches', 'maxTaskRuns'].filter((key) => options[key] !== undefined).map((key) => [key, Number(options[key])])) }
}
