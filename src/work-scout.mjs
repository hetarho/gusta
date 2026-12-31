import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { executeAgentAdapter, compactUsage } from './agent-adapter.mjs'
import { conversationOfEnv } from './env-names.mjs'
import { inspectProviders, sessionRoute, providerFlags } from './work-providers.mjs'
import { SkillPackageError } from './errors.mjs'
import { atomicJSON, processAlive, readJSON } from './loop-control.mjs'
import { readSettings } from './settings.mjs'
import { git, inspectWorkspace } from './workspace.mjs'
import { workingTree } from './check-cache.mjs'
import { yammyDeadline } from './yammy-policy.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { recordLimit, BLOCKING } from './provider-limits.mjs'
import { preferencesOf, workKindOf } from './agent-policy.mjs'
import { readRanking, scoreLines } from './route-score.mjs'
import { above, runLabel } from './agent-route.mjs'
import { EFFORTS } from './spec-format.mjs'
import { usageRun, finishUsageRun } from './usage-measurement.mjs'

const QUESTION_CHARS = 200
const scoutFolder = runtime => path.join(runtime, 'scouts')

// One file per running scout, so that others can show it. It never decides whether the scout runs.
async function announceScout(runtime, scout) {
  const file = path.join(scoutFolder(runtime), `${randomUUID()}.json`)
  await atomicJSON(file, { schemaVersion: 1, pid: process.pid, host: os.hostname(), ...scout }).catch(() => {})
  return () => rm(file, { force: true }).catch(() => {})
}

// The scouts that run on this machine now. A killed one leaves its file: its process or its time is over.
export async function runningScouts(runtime, { now = Date.now, alive = processAlive } = {}) {
  const names = await readdir(scoutFolder(runtime)).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  const scouts = await Promise.all(names.filter(name => name.endsWith('.json')).map(name => readJSON(path.join(scoutFolder(runtime), name)).catch(() => null)))
  return scouts.filter(scout => scout?.host === os.hostname() && alive(scout.pid) && Date.parse(scout.until) > now())
}

// The CLI prints the same object in the terminal and with --json. Keep the readable line
// beside the router's reasons, separate from the scout's own summary.
function shownRoute(route) {
  const { tool, model, account, effort, preference, kind, scores } = route
  const shown = { provider: tool, model: model ?? null, ...(account ? { account } : {}), ...(effort ? { effort } : {}), ...(kind ? { kind } : {}), ...(scores ? { scores } : {}) }
  if (!preference) return shown
  const reasons = preference.passed.map(({ option, reason }) => `${runLabel(option)} (${reason})`)
  const assigned = model ? runLabel(route) : `${runLabel(route)} (도구 자체 설정)`
  const preferenceText = `선호 ${preference.asked.map(runLabel).join(',')} → 배정 ${assigned}${reasons.length ? ` — ${reasons.join(', ')}` : ''}`
  return { ...shown, preference, preferenceText }
}

// Resolve every slot before starting any billable work. Keep a single scout's
// public contract, and collect independent successes when a sibling fails.
export async function workScout(options = {}, injected = {}) {
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, flags: providerFlags, ranking: readRanking, now: Date.now, ...injected }
  preferencesOf(options)
  workKindOf(options)
  if (options.prompt === undefined && !options.promptFile) throw new SkillPackageError('--prompt-file이 필요합니다(채운 탐색 프롬프트).')
  const prompt = options.prompt ?? await readFile(path.resolve(options.promptFile), 'utf8')
  const timeoutMs = Number(options.timeoutMs ?? 900000)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new SkillPackageError('timeout-ms는 양의 정수입니다.')
  if (!prompt.trim()) throw new SkillPackageError('탐색 질문이 비어 있습니다.')
  if (options.effort !== undefined && !EFFORTS.includes(options.effort)) throw new SkillPackageError(`--effort는 ${EFFORTS.join('|')} 중 하나입니다.`)
  const multi = options.providers !== undefined
  if (multi && (options.provider !== undefined || options.model !== undefined)) throw new SkillPackageError('--providers와 --provider/--model은 함께 쓸 수 없습니다.')
  const providers = multi ? String(options.providers).split(',').map(name => name.trim()) : [options.provider ?? 'auto']
  if (providers.length > 100 || providers.some(name => !name)) throw new SkillPackageError('--providers에는 1~100개의 도구 이름이 필요합니다.')
  if (options.models && (!multi || !Array.isArray(options.models) || options.models.length !== providers.length)) throw new SkillPackageError('도구별 모델 목록을 확인하세요.')
  if (options.prompts && (!multi || !Array.isArray(options.prompts) || options.prompts.length !== providers.length ||
      options.prompts.some(text => typeof text !== 'string' || !text.trim()))) throw new SkillPackageError('참여자별 검토 질문을 확인하세요.')
  const parallel = Number(options.parallel ?? 3)
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8) throw new SkillPackageError('--parallel은 1~8 사이 정수입니다.')
  const started = deps.now()
  const workspace = path.resolve(options.targetRoot ?? process.cwd())
  const settings = (await readSettings({ targetRoot: workspace })).values
  const inspected = await inspectWorkspace({ targetRoot: workspace })
  const deadline = inspected.git ? await yammyDeadline(runtimeRoot(inspected), inspected.git.branch, deps.now) : null
  let inspection, ranked
  const runtime = inspected.git ? runtimeRoot(inspected) : null
  const routing = { root: workspace, runtime, inspect: () => inspection ??= deps.inspect(options), catalog: deps.catalog, ranking: () => ranked ??= Promise.resolve(deps.ranking()), now: deps.now }
  const tellScores = async (slot, { kind, scores }) => {
    if (scores) process.stderr.write([`[work scout] ${slot} · kind ${kind}`, ...scoreLines(scores, { ranked: Boolean(await ranked) })].join('\n  ') + '\n')
  }
  const flagsOf = provider => deps.flags(provider, { cwd: workspace, env: options.env ?? process.env })
  const plans = []
  for (const name of providers) {
    const model = options.models?.[plans.length] ?? options.model
    const route = await sessionRoute({ ...options, provider: name, model }, 'scout', routing)
    plans.push({ slot: plans.length + 1, route, pinned: name !== 'auto' || Boolean(model), flags: await flagsOf(route.tool) })
    await tellScores(plans.length, route)
  }
  const timeLeft = () => {
    if (options.signal?.aborted) throw new SkillPackageError('탐색이 중단됐습니다.')
    const left = deadline === null ? timeoutMs : Math.min(deadline - deps.now(), timeoutMs)
    if (left <= 0) throw new SkillPackageError('Yammy 탐색 시간이 끝났습니다.')
    return left
  }
  const slots = plans.map(({ slot, route }) => ({ slot, ...shownRoute(route) }))
  const group = { schemaVersion: 1, parallel: Math.min(parallel, plans.length), slots }
  if (options.dryRun) return { ...group, dryRun: true, timeoutMs: timeLeft(), modelRequests: 0 }
  // Parallel scouts write one limits file, so their records go one after another.
  let noted = Promise.resolve()
  // True when a limit was recorded, so routing keeps off what it covers.
  const note = (failure, account) => noted = noted.then(async () => {
    if (!BLOCKING.includes(failure?.kind)) return false
    // Outside Git there is no shared record. Keep the limits of a preference list just for this scout.
    if (!routing.runtime && options.prefer) routing.runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-scout-'))
    if (!routing.runtime) return false
    await recordLimit(routing.runtime, { ...failure, account: failure.account ?? account }, { now: deps.now() })
    return true
  }).catch(error => { process.stderr.write(`Usage limit not recorded: ${error.message}\n`); return false })
  // A scout with nothing to show gets one repeat. Recorded limits let a preference list
  // continue through the remaining accounts and tools, within the original time budget.
  async function run({ slot, pinned, flags, route }) {
    const began = deps.now()
    const left = () => Math.min(timeoutMs - (deps.now() - began), deadline === null ? Infinity : deadline - deps.now())
    const failures = [], avoid = [], question = options.prompts?.[slot - 1] ?? prompt
    let budget = timeLeft(), earlier
    for (;;) {
      const { tool: provider, model, effort, account } = route
      let error
      try {
        return await runScout({ provider, model, effort, account, flags, workspace, prompt: question, settings, inspected, env: options.env, signal: options.signal, budget, deps })
      } catch (caught) { error = caught }
      failures.push({ label: runLabel(route), error })
      const limited = await note(error.failure, account)
      // An explicit effort still holds on every preferred route. It rules out an ordinary repeat.
      const retry = (limited && route.preference) || (!options.effort && failures.length === 1)
      if (pinned || !retry || options.signal?.aborted || left() <= 0) break
      // A recorded limit needs no avoid: the tool's next account may take the same model.
      if (!limited) avoid.push(route)
      try {
        const next = await sessionRoute({ ...options, provider: 'auto' }, 'scout', { ...routing, avoid })
        if (limited && failures.some(({ label }) => label === runLabel(next))) break
        // A tool at its own setting has no level to raise: with no other tool it runs once more as it was.
        if (avoid.length && next.source !== 'own' && !above(avoid)(next)) throw new SkillPackageError(`${runLabel(avoid[0])}보다 높은 수준이나 같은 수준 이상의 다른 도구가 없습니다.`)
        flags = await flagsOf(next.tool)
        budget = left()
        if (options.signal?.aborted || budget <= 0) break
        earlier = { provider, model, effort: effort ?? null, ...(account ? { account } : {}), error: error.message, ...(earlier ? { earlier } : {}) }
        route = next
        await tellScores(slot, route)
        slots[slot - 1] = { slot, ...shownRoute(route), earlier }
      } catch (unavailable) {
        error.details.push(`다시 돌릴 조합이 없습니다: ${unavailable.message}`)
        break
      }
    }
    if (failures.length === 1) throw failures[0].error
    const reasons = failures.map(({ label, error }) => `${label}: ${error.message}`)
    const count = failures.length === 2 ? '두 번' : `${failures.length}번`
    throw new SkillPackageError(`탐색이 ${count} 실패했습니다 — ${reasons.join(' / ')}`, failures.flatMap(({ error }) => error.details))
  }
  // Scouts and the owner share this checkout: a change is reported, never attributed or reverted.
  async function watched(plan) {
    const before = inspected.git ? await checkoutState(workspace) : null
    let answer, failure
    try { answer = await run(plan) } catch (error) { failure = error }
    const changed = before ? await checkoutChange(workspace, before) : null
    if (!failure) return changed ? { ...answer, checkoutChanged: changed } : answer
    const { preferenceText } = slots[plan.slot - 1]
    if (preferenceText) failure.details?.push(preferenceText)
    if (changed) {
      failure.checkoutChanged = changed
      failure.details?.push(`${changed.note} HEAD ${changed.head.before} → ${changed.head.after}; ${changed.paths.join(', ')}`)
    }
    throw failure
  }
  if (!multi) {
    try {
      const answer = await watched(plans[0])
      const { slot, ...route } = slots[0]
      return { schemaVersion: 1, ...route, ...answer }
    } finally {
      if (!runtime && routing.runtime) await rm(routing.runtime, { recursive: true, force: true }).catch(error => {
        process.stderr.write(`Temporary scout limits not removed: ${error.message}\n`)
      })
    }
  }
  let next = 0
  async function take() {
    while (next < plans.length) {
      const index = next++
      if (options.signal?.aborted) {
        Object.assign(slots[index], { ok: false, error: '탐색이 중단됐습니다.' })
        continue
      }
      try {
        const answer = await watched(plans[index])
        Object.assign(slots[index], answer)
      } catch (error) {
        Object.assign(slots[index], { ok: false, error: error.message, details: error.details ?? [], ...(error.checkoutChanged ? { checkoutChanged: error.checkoutChanged } : {}) })
      }
    }
  }
  await Promise.all(Array.from({ length: group.parallel }, take))
  return { ...group, ok: slots.every(slot => slot.ok), ms: deps.now() - started }
}

// HEAD, the branch, what git status lists and the contents behind it. Writes nothing to the checkout
// (workingTree stages into a copy of the index). null when Git cannot answer: the reading still counts.
export async function checkoutState(root) {
  try {
    const [head, branch, status, tree] = await Promise.all([
      git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], [1]),
      git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1]),
      git(root, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']),
      workingTree(root),
    ])
    const listed = new Map(status.split('\0').filter(Boolean).map(entry => [entry.slice(3), entry.slice(0, 2)]))
    return { head: head?.trim() ?? null, branch: branch?.trim() ?? null, listed, tree }
  } catch (error) {
    process.stderr.write(`Checkout not checked: ${error.message}\n`)
    return null
  }
}

export async function checkoutChange(root, before) {
  const after = await checkoutState(root)
  if (!after) return null
  const paths = new Set([...before.listed.keys(), ...after.listed.keys()].filter(file => before.listed.get(file) !== after.listed.get(file)))
  // A file that was already changed keeps its status: compare the contents too.
  if (before.tree !== after.tree) {
    const differing = await git(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', before.tree, after.tree])
    for (const file of differing.split('\0').filter(Boolean)) paths.add(file)
  }
  if (before.head === after.head && before.branch === after.branch && !paths.size) return null
  return {
    note: '탐색하는 동안 checkout이 바뀌었습니다(사용자나 다른 세션의 변경일 수 있습니다). 되돌리지 않았습니다.',
    head: { before: before.head, after: after.head },
    ...(before.branch !== after.branch ? { branch: { before: before.branch, after: after.branch } } : {}),
    paths: [...paths].sort().slice(0, 20),
    pathCount: paths.size,
  }
}

async function runScout({ provider, model, effort, account, flags, workspace, prompt, settings, inspected, env, signal, budget, deps }) {
  const started = deps.now()
  const measuredWorkspace = settings['usage-measurement'] ? inspected : null
  const measurementRun = measuredWorkspace ? usageRun(true, measuredWorkspace.git ? runtimeRoot(measuredWorkspace) : path.join(workspace, '.tmp/gusta/v1')) : null
  const job = { schemaVersion: 1, role: 'scout', workspace, ...(account ? { account } : {}), prompt, timeoutMs: budget, headlessMcp: settings['headless-mcp'], ...(measurementRun ? { usageMeasurement: measurementRun } : {}) }
  const conversation = conversationOfEnv({ ...process.env, ...env })
  const ended = inspected.git ? await announceScout(runtimeRoot(inspected), {
    ...(conversation ? { conversation } : {}),
    question: prompt.split('\n').map(line => line.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, QUESTION_CHARS) ?? null,
    tool: provider, model: model ?? null, account: account ?? null,
    startedAt: new Date(started).toISOString(), until: new Date(started + budget).toISOString(),
  }) : null
  let result, failure
  let measurement
  // Provider progress stays out of the returned JSON; only a short failure tail is kept.
  try {
    result = await deps.execute({ provider, model: model ?? undefined, effort: effort ?? null, job, env, signal, log: () => {}, flags })
    if (!String(result.summary ?? '').trim()) throw new SkillPackageError('탐색 결과에 summary가 없습니다.')
  } catch (error) {
    failure = new SkillPackageError(error.message, (error.details ?? []).map((detail) => String(detail).slice(-2000)))
    // The adapter's classification (a usage limit, a sign-in failure), for the limits record.
    failure.failure = error.failure
  } finally {
    await ended?.()
    if (measurementRun) {
      try { measurement = await finishUsageRun(measurementRun, 1) }
      catch (error) { measurement = { status: 'unavailable', error: error.message }; process.stderr.write(`Usage measurement unavailable: ${error.message}\n`) }
    }
  }
  if (failure) {
    if (measurement) { failure.measurement = measurement; failure.details.push(measurement.chatSummary) }
    throw failure
  }
  return { ok: true, ms: deps.now() - started, summary: result.summary, proposals: result.proposals, usage: compactUsage(result.usage), ...(result.reportedUsd != null ? { reportedUsd: result.reportedUsd } : {}), ...(measurement ? { measurement } : {}) }
}
