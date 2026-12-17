import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { executeAgentAdapter, compactUsage } from './agent-adapter.mjs'
import { inspectProviders, sessionRoute, providerFlags } from './work-providers.mjs'
import { googleStatus, requireGoogle } from './google.mjs'
import { checkOllama } from './ollama.mjs'
import { CHAT_TOOLS, openRouterStatus } from './providers.mjs'
import { SkillPackageError } from './errors.mjs'
import { readSettings } from './settings.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { yammyDeadline } from './yammy-policy.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { usageRun, finishUsageRun } from './usage-measurement.mjs'

// Resolve every slot before starting any billable work. Keep a single scout's
// public contract, and collect independent successes when a sibling fails.
export async function workScout(options = {}, injected = {}) {
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, flags: providerFlags, now: Date.now, ...injected }
  if (options.prompt === undefined && !options.promptFile) throw new SkillPackageError('--prompt-file이 필요합니다(채운 탐색 프롬프트).')
  const prompt = options.prompt ?? await readFile(path.resolve(options.promptFile), 'utf8')
  const timeoutMs = Number(options.timeoutMs ?? 900000)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new SkillPackageError('timeout-ms는 양의 정수입니다.')
  if (!prompt.trim()) throw new SkillPackageError('탐색 질문이 비어 있습니다.')
  const multi = options.providers !== undefined
  if (multi && (options.provider !== undefined || options.model !== undefined)) throw new SkillPackageError('--providers와 --provider/--model은 함께 쓸 수 없습니다.')
  const providers = multi ? String(options.providers).split(',').map(name => name.trim()) : [options.provider ?? 'auto']
  if (providers.length > 100 || providers.some(name => !name)) throw new SkillPackageError('--providers에는 1~100개의 도구 이름이 필요합니다.')
  if (options.models && (!multi || !Array.isArray(options.models) || options.models.length !== providers.length)) throw new SkillPackageError('도구별 모델 목록을 확인하세요.')
  if (options.prompts && (!multi || !Array.isArray(options.prompts) || options.prompts.length !== providers.length ||
      options.prompts.some(text => typeof text !== 'string' || !text.trim()))) throw new SkillPackageError('참여자별 검토 질문을 확인하세요.')
  const remote = providers.some(name => CHAT_TOOLS.includes(name))
  if (!remote && options.context !== undefined) throw new SkillPackageError('--context는 google, openrouter 또는 ollama에 사용합니다.')
  for (const tool of CHAT_TOOLS) {
    if (options[tool + 'Model'] !== undefined && !providers.includes(tool)) throw new SkillPackageError(`--${tool}-model에는 ${tool} 역할이 필요합니다.`)
  }
  const parallel = Number(options.parallel ?? 3)
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8) throw new SkillPackageError('--parallel은 1~8 사이 정수입니다.')
  const started = deps.now()
  const workspace = path.resolve(options.targetRoot ?? process.cwd())
  const settings = (await readSettings({ targetRoot: workspace })).values
  const inspected = await inspectWorkspace({ targetRoot: workspace })
  const deadline = inspected.git ? await yammyDeadline(runtimeRoot(inspected), inspected.git.branch, deps.now) : null
  let inspection
  const runtime = inspected.git ? runtimeRoot(inspected) : null
  const routing = { root: workspace, runtime, inspect: () => inspection ??= deps.inspect(options), catalog: deps.catalog, now: deps.now }
  const extra = {}
  if (providers.includes('google')) {
    extra.google = await googleStatus(options.env)
    requireGoogle(extra.google, options.dryRun)
  }
  if (providers.includes('openrouter')) extra.openrouter = openRouterStatus(options.env)
  const plans = []
  for (const name of providers) {
    const route = await sessionRoute({ ...options, provider: name, model: options.models?.[plans.length] ?? options.model }, 'scout', routing)
    const provider = route.tool
    const flags = await deps.flags(provider, { cwd: workspace, env: options.env ?? process.env })
    plans.push({ slot: plans.length + 1, provider, model: route.model ?? null, ...(route.effort ? { effort: route.effort } : {}), flags })
  }
  for (const model of new Set(plans.filter(p => p.provider === 'ollama').map(p => p.model))) {
    await checkOllama(model, options)
  }
  const timeLeft = () => {
    if (options.signal?.aborted) throw new SkillPackageError('탐색이 중단됐습니다.')
    const left = deadline === null ? timeoutMs : Math.min(deadline - deps.now(), timeoutMs)
    if (left <= 0) throw new SkillPackageError('Yammy 탐색 시간이 끝났습니다.')
    return left
  }
  const context = remote ? await (await import('./agent-files.mjs')).scoutFiles(workspace, options.context ?? [], options.expectedHead) : null
  const slots = plans.map(({ flags, ...slot }) => slot)
  const group = { schemaVersion: 1, parallel: Math.min(parallel, plans.length), slots }
  if (options.dryRun) return { ...group, ...(context ? { context: context.map(item => item.path), ...extra } : {}), dryRun: true, timeoutMs: timeLeft(), modelRequests: 0 }
  const run = ({ slot, provider, model, effort, flags }) => runScout({ provider, model, effort, flags, workspace, prompt: options.prompts?.[slot - 1] ?? prompt, context, settings, inspected, env: options.env, signal: options.signal, budget: timeLeft(), deps })
  if (!multi) return run(plans[0])
  let next = 0
  const notify = (index, status) => {
    const { slot, provider, model } = slots[index]
    options.onScout?.({ slot, provider, model, status })
  }
  async function take() {
    while (next < plans.length) {
      const index = next++
      if (options.signal?.aborted) {
        Object.assign(slots[index], { ok: false, error: '탐색이 중단됐습니다.' })
        notify(index, 'cancelled')
        continue
      }
      notify(index, 'running')
      try {
        const { schemaVersion, ...answer } = await run(plans[index])
        Object.assign(slots[index], answer)
      } catch (error) {
        Object.assign(slots[index], { ok: false, error: error.message, details: error.details ?? [] })
      }
      notify(index, slots[index].ok ? 'completed' : options.signal?.aborted ? 'cancelled' : 'failed')
    }
  }
  await Promise.all(Array.from({ length: group.parallel }, take))
  return { ...group, ok: slots.every(slot => slot.ok), ms: deps.now() - started }
}

async function runScout({ provider, model, effort, flags, workspace, prompt, context, settings, inspected, env, signal, budget, deps }) {
  const started = deps.now()
  const measuredWorkspace = settings['usage-measurement'] ? inspected : null
  const measurementRun = measuredWorkspace ? usageRun(true, measuredWorkspace.git ? runtimeRoot(measuredWorkspace) : path.join(workspace, '.tmp/gusta/v1')) : null
  const job = { schemaVersion: 1, role: 'scout', workspace, prompt, ...(CHAT_TOOLS.includes(provider) ? { context } : {}), timeoutMs: budget, headlessMcp: settings['headless-mcp'], ...(measurementRun ? { usageMeasurement: measurementRun } : {}) }
  let result, failure
  let measurement
  // Provider progress stays out of the returned JSON; only a short failure tail is kept.
  try { result = await deps.execute({ provider, model: model ?? undefined, effort: effort ?? null, job, env, signal, log: () => {}, flags }) } catch (error) {
    failure = new SkillPackageError(error.message, (error.details ?? []).map((detail) => String(detail).slice(-2000)))
  } finally {
    if (measurementRun) {
      try { measurement = await finishUsageRun(measurementRun, 1) }
      catch (error) { measurement = { status: 'unavailable', error: error.message }; process.stderr.write(`Usage measurement unavailable: ${error.message}\n`) }
    }
  }
  if (failure) {
    if (measurement) { failure.measurement = measurement; failure.details.push(measurement.chatSummary) }
    throw failure
  }
  return { schemaVersion: 1, ok: true, provider, model, ...(effort ? { effort } : {}), ms: deps.now() - started, summary: result.summary, proposals: result.proposals, usage: compactUsage(result.usage), ...(result.reportedUsd != null ? { reportedUsd: result.reportedUsd } : {}), ...(measurement ? { measurement } : {}) }
}
