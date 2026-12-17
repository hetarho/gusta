import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { SkillPackageError } from './errors.mjs'
import { readSettings, agentList, AGENT_TOOLS } from './settings.mjs'
import { CHAT_TOOLS, PROVIDERS, ollamaModel, openRouterModel, openRouterStatus, withoutRouterKey } from './providers.mjs'
import { checkOllama, ollamaStatus } from './ollama.mjs'
import { piModels } from './pi.mjs'
import { googleModel, googleStatus, requireGoogle } from './google.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { routeAgent, runLabel } from './agent-route.mjs'
import { readLimits, activeLimits, limitBlocks } from './provider-limits.mjs'

const execute = promisify(execFile)
const adapter = fileURLToPath(new URL('../bin/gusta-agent-adapter.mjs', import.meta.url))
// Preserve the existing auto-probe priority, independent of the settings display order.
const supported = ['codex', ...AGENT_TOOLS.filter((name) => name !== 'codex')]
const workProviders = [...supported, ...CHAT_TOOLS]
const modelFor = { google: googleModel, openrouter: openRouterModel, ollama: ollamaModel }
const listed = (provider, help) => PROVIDERS[provider].optional.filter((flag) => help.includes(flag))
// One answer per provider and PATH for this process: inspection fills it, providerFlags reuses it.
const known = new Map()
const knownKey = (provider, env) => `${provider}\0${env.PATH ?? ''}`

async function probe(provider, cwd, env) {
  try {
    const [{ stdout: version }, { stdout: help }] = await Promise.all([
      execute(provider, ['--version'], { cwd, env, timeout: 5000, maxBuffer: 1024 * 1024 }),
      execute(provider, PROVIDERS[provider].help, { cwd, env, timeout: 5000, maxBuffer: 1024 * 1024 }),
    ])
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
export async function providerFlags(provider, { env = process.env, cwd, run = execute } = {}) {
  if (!PROVIDERS[provider]?.optional?.length) return []
  const key = knownKey(provider, env)
  if (!known.has(key)) known.set(key, (async () => {
    try {
      const help = run(provider, PROVIDERS[provider].help, { cwd, env: withoutRouterKey(env), timeout: 5000, maxBuffer: 1024 * 1024 })
      help.child?.stdin?.end()
      return listed(provider, (await help).stdout)
    } catch { return [] }
  })())
  return known.get(key)
}

export async function inspectProviders(options = {}) {
  const env = withoutRouterKey(options.env)
  const providers = await Promise.all(supported.map((provider) => probe(provider, options.targetRoot ?? process.cwd(), env)))
  const selected = providers.find((entry) => entry.compatible)?.provider ?? null
  return { schemaVersion: 1, providers, autoProvider: selected, authentication: 'not-checked', modelRequests: 0 }
}

export async function inspectOrca(options = {}) {
  const env = withoutRouterKey(options.env)
  const candidates = options.orcaCommand ? [options.orcaCommand] : env.ORCA_CLI_COMMAND ? [env.ORCA_CLI_COMMAND] : [
    'orca', 'orca-dev', 'orca-ide',
    ...(process.platform === 'darwin' ? ['/Applications/Orca.app/Contents/Resources/bin/orca', path.join(os.homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca')] : []),
  ]
  for (const command of candidates) {
    let version
    try { version = (await execute(command, ['--version'], { env, cwd: options.targetRoot, timeout: 5000 })).stdout.trim() } catch { continue }
    let reachable = false, capabilities = [], error = null
    try {
      const receipt = JSON.parse((await execute(command, ['status', '--json'], { env, cwd: options.targetRoot, timeout: 5000, maxBuffer: 1024 * 1024 })).stdout)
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
  if (!['auto', ...supported].includes(requested)) throw new SkillPackageError(`지원하지 않는 실행기: ${requested}. auto, codex, claude 중 선택하세요.`)
  const inspection = await inspect(options)
  const provider = requested === 'auto' ? inspection.autoProvider : requested
  if (!inspection.providers.some((entry) => entry.provider === provider && entry.compatible)) throw new SkillPackageError(`사용 가능한 ${requested} CLI가 없습니다. work doctor로 설치/호환성을 확인하세요.`)
  return provider
}

// The tool·model·effort of a one-off headless session (an A/B variant or scaffold, a scout). A tool the
// person names (--provider) runs as given; otherwise routeAgent's default within SETTINGS agents: the
// first tool at its own setting, past an incompatible CLI or one at a usage limit (limits.json under
// runtime), so every variant of one comparison gets the same. agents undecided: the auto CLI, as before.
// deps: inspect (inspectProviders), catalog (agentCatalog), now. No model call.
export async function sessionRoute(options = {}, role, { root, runtime = null, inspect = inspectProviders, catalog = null, now = Date.now } = {}) {
  const requested = options.provider ?? 'auto'
  if (CHAT_TOOLS.includes(requested) && role === 'scout') return { tool: requested, model: modelFor[requested](options, options.model), effort: null, source: 'explicit' }
  const value = (await readSettings({ root })).values.agents
  const agents = agentList(value)
  if (requested !== 'auto' || !agents) return { tool: await availableProvider(options, inspect), model: options.model ?? null, effort: options.effort ?? null, source: requested === 'auto' ? 'auto' : 'explicit' }
  const inspection = await inspect(options)
  const incompatible = AGENT_TOOLS.filter((tool) => !inspection.providers.some((entry) => entry.provider === tool && entry.compatible)).map((tool) => ({ tool, reason: 'incompatible' }))
  const held = runtime ? activeLimits(await readLimits(runtime), now()) : []
  const read = catalog ?? (() => agentCatalog({ targetRoot: root, env: options.env ?? process.env }, { agents: value }))
  const routed = routeAgent({ role, agents, catalog: await read(), explicit: { model: options.model ?? null, effort: options.effort ?? null }, blocked: [...incompatible, ...limitBlocks(held)] })
  if (!routed.chosen) throw new SkillPackageError('SETTINGS agents의 도구 중 실행할 수 있는 것이 없습니다 — gusta agents로 설치·로그인을 확인하세요(사용량 한도는 리셋 뒤).', routed.skipped.map(({ option, reason }) => `${runLabel(option)}: ${reason}`))
  return { ...routed.chosen, source: routed.source }
}

// Explicit status requests only. Keep optional coordinators out of auto routing.
export async function optionalProviders(options = {}) {
  const [google, ollama, pi] = await Promise.all([
    googleStatus(options.env), ollamaStatus(options),
    piModels(options.env, options.signal).then(ids => ({ models: ids.length, coordinatorOnly: true })).catch(() => ({ models: null, coordinatorOnly: true })),
  ])
  return { google, ollama, pi, openrouter: openRouterStatus(options.env) }
}

export async function workDoctor(options = {}) {
  const [providers, orca, google, ollama] = await Promise.all([inspectProviders(options), inspectOrca(options), googleStatus(options.env), ollamaStatus(options)])
  return { ...providers, orca, google, ollama, openrouter: openRouterStatus(options.env) }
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
    if (!Array.isArray(providers) || !providers.length || providers.some((value) => !workProviders.includes(value))) throw new SkillPackageError('providers는 codex,claude,google,openrouter,ollama 목록이어야 합니다. 같은 도구를 반복해 비율을 지정할 수 있습니다.')
    if (options.model !== undefined) throw new SkillPackageError('혼합 실행의 모델은 adapter 파일의 workers 항목별로 지정하세요.')
    requests = providers.map((provider) => ({ provider }))
  } else requests = [{ provider: options.provider ?? 'auto', model: options.model }]
  for (const value of [...requests.map((entry) => entry.provider), options.reviewerProvider ?? 'auto']) {
    if (!['auto', ...workProviders].includes(value)) throw new SkillPackageError(`지원하지 않는 실행기: ${value}. auto, codex, claude, google, openrouter, ollama 중 선택하세요.`)
  }
  const names = [...requests.map(entry => entry.provider), ...(options.reviewerProvider ? [options.reviewerProvider] : [])]
  for (const name of CHAT_TOOLS) {
    if (options[name + 'Model'] !== undefined && !names.includes(name)) throw new SkillPackageError(`--${name}-model에는 ${name} 역할이 필요합니다.`)
  }
  const needsCli = names.some(name => !CHAT_TOOLS.includes(name))
  const inspection = needsCli ? await inspectProviders(options) : { providers: [] }
  const special = {}
  for (const name of CHAT_TOOLS.filter(name => names.includes(name))) {
    const status = name === 'google' ? await googleStatus(options.env)
      : name === 'ollama' ? { explicitOnly: true, local: true } : openRouterStatus(options.env)
    if (name === 'google') requireGoogle(status, options.dryRun)
    special[name] = status
    inspection.providers.push({ provider: name, version: status.version ?? null, compatible: true, extraFlags: [] })
  }
  const select = (requested) => {
    if (requested === 'auto') return null
    const entry = inspection.providers.find((item) => item.provider === requested && item.compatible)
    if (!entry) throw new SkillPackageError(`사용 가능한 ${requested} CLI가 없습니다. work doctor로 설치/호환성을 확인하세요.`, inspection.providers.map((item) => JSON.stringify(item)))
    return entry
  }
  const configure = (entry, model) => {
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) throw new SkillPackageError('model은 비어 있지 않은 문자열이어야 합니다.')
    if (CHAT_TOOLS.includes(entry?.provider)) model = modelFor[entry.provider](options, model)
    if (!entry) return { command: process.execPath, args: null, provider: 'route', version: null, model: model ?? null }
    return { command: process.execPath, args: adapterArgs(entry.provider, { model }, entry.extraFlags), provider: entry.provider, version: entry.version, model: model ?? null }
  }
  const workers = requests.map((entry) => configure(select(entry.provider), entry.model))
  const worker = workers[0]
  // A pinned worker's reviewer keeps its tool unless one is named; a routed worker's reviewer is routed too.
  const reviewer = options.reviewerProvider ? select(options.reviewerProvider) : worker.provider === 'route' ? null : select(worker.provider)
  const compatible = inspection.providers.filter((entry) => entry.compatible)
  if (needsCli && !compatible.some(entry => supported.includes(entry.provider))) throw new SkillPackageError('사용 가능한 codex·claude CLI가 없습니다. work doctor로 설치/호환성을 확인하세요.', inspection.providers.map((item) => JSON.stringify(item)))
  const inheritedModel = !options.reviewerProvider && reviewer && (workers.length === 1 || worker.provider === 'ollama') ? requests[0].model : undefined
  const roles = { worker, reviewer: configure(reviewer, options.reviewerModel ?? inheritedModel) }
  for (const model of new Set([...workers, roles.reviewer].filter(slot => slot.provider === 'ollama').map(slot => slot.model))) {
    await checkOllama(model, options)
  }
  return { kind: 'builtin', roles, workers, ...special, compatible: compatible.map((entry) => entry.provider), flags: Object.fromEntries(compatible.map((entry) => [entry.provider, entry.extraFlags ?? []])),
    ...Object.fromEntries(['timeoutMs', 'maxDispatches', 'maxTaskRuns'].filter((key) => options[key] !== undefined).map((key) => [key, Number(options[key])])) }
}
