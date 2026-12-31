import { accounts } from './accounts.mjs'
import { access, readFile, readdir, rm, mkdir, open, writeFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtInAdapter, adapterArgs } from './work-providers.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { routeAgent, routeNamed, routeRecord, runLabel } from './agent-route.mjs'
import { quoteLine, quoteFields, runValue, EFFORTS } from './spec-format.mjs'
import { yammyDeadline } from './yammy-policy.mjs'
import { announceAccountSwitch, announceSignIn, announceSignedIn, loopHint } from './loop-control.mjs'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { inspectWork, claimNextWork, commitWorkerWork, submitWork, integrateWork, finishWork, workBoard, syncWork, blockArchived, workInternals } from './work-groups.mjs'
import { claimReview, finishReview, releaseReview, resumeWork } from './work-review.mjs'
import { launchKey } from './work-launch.mjs'
import { workerHandoffs } from './work-handoff.mjs'
import { readRuntime, transaction } from './work-runtime.mjs'
import { turnReporter, reportWorkRun, reportIntegrated } from './chat-progress.mjs'
import { workLimits, activeAttempt, archivedTasks, pendingReview, unitTasks } from './work-policy.mjs'
import { mergeCheckout } from './git-merge.mjs'
import { git } from './workspace.mjs'
import { pruneWork, dispatchLogDir } from './prune.mjs'
import { publishWork, publishedLine, snapshotWorkspace, pushSnapshot, remoteLink, remoteTwin } from './work-remote.mjs'
import { processAlive, atomicJSON, readJSON } from './loop-control.mjs'
import { keepRunSettings, permissionMode, readSettings, runSettings, AGENT_TOOLS } from './settings.mjs'
import { OWN, effortsFromSettings, minPaceFromSettings, workModeFromSettings, modelsFromSettings, namesModel, policyFromSettings, preferencesOf, taskKindOf } from './agent-policy.mjs'
import { readRanking, scoreLines, scoreRows } from './route-score.mjs'
import { observeFile } from './observe.mjs'
import { usageRun, finishUsageRun } from './usage-measurement.mjs'
import { startDailyRead } from './usage-read.mjs'
import { parseFailure, LIMIT_EXIT, LIMIT_KINDS, BLOCKING, OVERLOAD_RETRY_MS, readLimits, recordLimit, limitBlocks, earliestReset, limitTarget, routingLimits } from './provider-limits.mjs'
import { mergeAgentAcceptance } from './agent-acceptance.mjs'
import { NO_E2E } from './e2e-policy.mjs'
import { lastTaskRuns, recordedCheck } from './vibe-check.mjs'
import { readVerification } from './vibe-brief.mjs'
import { compareTaskChecks } from './task-check-compare.mjs'
import { failureText, oneSpaced } from './repair-task.mjs'
import { earlierReviews, repairHistory } from './repair-history.mjs'
import { endReservation, holdText, openReservation, unitHold } from './work-reservation.mjs'
import { HOLD_WAIT } from './task-holds.mjs'
import { adapterInput, COMMAND_ADAPTER_ENV } from './adapter-input.mjs'

const { repository, groupTag, groupOf, attemptOf, now, fail, requireStopped, commands, tierChecks, briefFor, e2eGate } = workInternals
// A session carries its context into the next lane task, correction or answered decision,
// up to this many times in a row; then a fresh one starts. A unit may file this many decisions.
const MAX_RESUMES = 4
const MAX_DECISIONS = 3
// The owner of a unit that a runner's worker holds: <run>/worker-<slot>.
const RUNNER_OWNER = /^[0-9a-f-]{36}\/worker-\d+$/
// Directives that continue the unit's own work (a time or usage limit, a lost run checkout), not a planning change.
const CONTINUED = ['timeout', 'limit', 'restored']
const answeredDecision = directive => Boolean(directive) && !CONTINUED.includes(directive.kind)

// An answer brings in a plan. A previous dispatch count alone does not make that resumption a failure.
export function workerRetry(attempt, count = 0) {
  const recovery = !answeredDecision(attempt?.directive) && (Boolean(attempt?.correction) || attempt?.status === 'changes_requested' || count > 0)
  return { recovery, worker: recovery ? attempt?.workerRoute ?? null : null }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// The task checks of an attempt, one file for each of its tasks: a failure of an earlier lane task is that
// task's, and a returned task goes on in its own file.
const checkLog = (root, attempt, taskId) => path.join(dispatchLogDir(root, attempt), `checks-${taskId}.jsonl`)
async function lastRuns(file) {
  const text = await readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return ''; throw error })
  // A line cut off by a killed session is no run.
  return lastTaskRuns(text.split('\n').flatMap((line) => { try { return line.trim() ? [JSON.parse(line)] : [] } catch { return [] } }))
}
const positive = (value, fallback, name) => {
  const number = Number(value ?? fallback)
  if (!Number.isSafeInteger(number) || number < 1) fail(`${name}: 양의 정수가 필요합니다.`)
  return number
}

// Check only the registry while idle. Reconsider unrelated changes and new
// planning commits once per minute, not a full Git claim scan per poll.
async function waitForAnswer(root, waiting, pollMs, signal, deadline = Infinity) {
  const until = Math.min(deadline, Date.now() + 60000)
  while (!signal.aborted && Date.now() < until) {
    try { await delay(Math.min(pollMs, until - Date.now()), undefined, { signal }) }
    catch (error) { if (signal.aborted) return; throw error }
    const { attempts } = await readRuntime(root)
    if (waiting.some(q => {
      const a = attempts[q.attempt]
      return a?.status !== 'blocked' || a.decision?.answeredAt || a.decision?.at !== q.requestedAt
    })) return
  }
}

// A resumed attempt belongs to the run even if another job now occupies its old slot.
// Earlier runners can also leave a lane between tasks.
const resumableWorker = (entry, run) => entry.status === 'doing' &&
  (entry.owner?.startsWith(`${run.id}/worker-`) || RUNNER_OWNER.test(entry.owner ?? '')) &&
  !['starting', 'running'].includes(entry.dispatch?.status)

export async function assignWorkerAttempt({ entries, jobs, waiting, run, owner, update }) {
  const entry = entries.find(candidate => resumableWorker(candidate, run) && !waiting.has(candidate.id) &&
    ![...jobs.values()].some(job => job.attempt === candidate.id))
  if (!entry || entry.owner === owner) return entry
  return update(state => {
    const live = attemptOf(state, entry.id)
    if (!resumableWorker(live, run) || live.owner !== entry.owner) return null
    live.contributors = [...new Set([...(live.contributors ?? [live.owner]), owner])]
    live.owner = owner
    return live
  })
}

const freeWorker = (jobs, workers) => [...jobs.values()].filter(job => job.role === 'worker').length < workers

// Compare the inputs to worker selection. Ignore our own launches and heartbeat writes.
export async function waitForSlot({ jobs, workers, group, state, head, read, tip, watching, holdPollMs, answerPollMs, signal, delay: pause = delay }) {
  if (!freeWorker(jobs, workers)) {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    return
  }
  const busy = new Set([...jobs.values()].map(job => job.attempt))
  const key = current => JSON.stringify([current.groups[group]?.taskScope, current.groups[group]?.operation,
    Object.values(current.attempts).filter(entry => entry.group === group && !busy.has(entry.id))
      .map(entry => [entry.id, entry.status, entry.taskId, entry.owner, entry.dispatch?.status, entry.operation, entry.decision])])
  const previous = key(state)
  let remaining = holdPollMs
  while (!signal.aborted) {
    const ms = Math.min(remaining, answerPollMs ?? Infinity)
    try { await pause(ms, undefined, { signal }) }
    catch (error) { if (signal.aborted) return; throw error }
    remaining -= ms
    if (watching && remaining <= 0) return
    if (key(await read()) !== previous) return
    if (remaining <= 0) {
      if (await tip() !== head) return
      remaining = holdPollMs
    }
  }
}

export async function recoverRunner(options) {
  const context = await repository(options)
  const recovered = await transaction(context.root, (state) => {
    const group = groupOf(state, options.work)
    if (!group.runner) fail('복구할 runner 기록이 없습니다.')
    requireStopped(group.runner)
    for (const entry of Object.values(state.attempts)) {
      const dispatch = entry.dispatch
      if (dispatch?.runner !== group.runner.id || !['starting', 'running'].includes(dispatch.status)) continue
      if (!dispatch.pid) fail('시작 중 중단된 실행의 PID를 확인할 수 없습니다. 실행기 프로세스를 수동으로 확인해야 합니다.', [dispatch.id])
      requireStopped(dispatch)
      dispatch.status = 'interrupted'
      if (entry.status === 'doing') { entry.status = 'blocked'; entry.reason = 'runner interrupted; inspect worker before resuming' }
      // A review claim remains explicit: review-release after confirming the reviewer stopped.
    }
    group.lastRun = { ...endedRun(group.runner), stoppedAt: now(), outcome: 'recovered' }
    delete group.runner
    return structuredClone(group)
  })
  // The dead run could not end its reservation.
  const coordinationError = await endReservation(recovered, context.cwd)
  return { ...recovered.lastRun, ...(coordinationError ? { coordinationError } : {}) }
}

// The run: a task file plans (tool/model@effort) and its kind: as written, read from the workspace that runs it.
async function taskPlan(workspace, taskId) {
  try {
    const name = (await readdir(path.join(workspace, 'spec/tasks'))).find((entry) => entry.startsWith(`${taskId}.`) && entry.endsWith('.md'))
    const fields = quoteFields(quoteLine(name ? await readFile(path.join(workspace, 'spec/tasks', name), 'utf8') : '') ?? '')
    return { run: runValue(fields.get('run')), kind: fields.get('kind') ?? null }
  } catch { return { run: null, kind: null } }
}

// What brings back a run checkout that vanished (another session's sweep, a manual removal): the
// group's branch where it was, or — when the branch went with it — the newest commit the records name.
async function restoreHint(context, groupId) {
  const state = await readRuntime(context.root), group = state.groups[groupId], where = context.workspace.git.commonDir
  const sha = async (name) => (await git(where, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], [1, 128]))?.trim() || null
  const tip = await sha(`refs/heads/${group.branch}`)
  let head = tip
  if (!head) for (const commit of [group.baseCommit, ...Object.values(state.attempts).filter((entry) => entry.group === groupId).map((entry) => entry.integratedCommit)].filter(Boolean)) {
    if (await sha(commit) && (!head || await git(where, ['merge-base', '--is-ancestor', head, commit], [1]) !== null)) head = commit
  }
  const quote = (value) => /^[\w./@:+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
  return { path: group.path, branch: group.branch, head, branchExists: Boolean(tip),
    command: tip ? `git worktree add ${quote(group.path)} ${quote(group.branch)}` : head ? `git worktree add -b ${quote(group.branch)} ${quote(group.path)} ${head}` : null }
}

const routedConfig = (config) => config.kind === 'builtin' && [config.roles?.worker, config.roles?.reviewer, ...(config.workers ?? [])].some((entry) => entry?.provider === 'route')

const slotAdapter = (config, role, slot) => role === 'worker' && config.workers?.length ? config.workers[(slot - 1) % config.workers.length] : config.roles?.[role] ?? config

function slotPlan(config, limits) {
  return ['worker', 'reviewer'].flatMap((role) => Array.from({ length: limits[role + 's'] }, (_, index) => {
    const slot = index + 1
    const adapter = slotAdapter(config, role, slot)
    return { role, slot, provider: adapter.provider ?? 'custom', model: adapter.model ?? null }
  }))
}

async function adapterConfig(options) {
  let config
  const providerOptions = ['provider', 'providers', 'reviewerProvider', 'model', 'reviewerModel']
  if (options.adapter) {
    if (providerOptions.some((key) => options[key] !== undefined)) fail('--adapter와 --provider/--model 옵션을 함께 지정할 수 없습니다.')
    const filename = path.resolve(options.adapter)
    config = JSON.parse(await readFile(filename, 'utf8'))
    const builtin = config?.provider !== undefined || config?.providers !== undefined || config?.workers !== undefined
    if (builtin && config.command) fail('어댑터 설정은 provider/workers 또는 command 중 하나만 지정하세요.')
    if (builtin) config = await builtInAdapter({ ...config, dryRun: options.dryRun, targetRoot: options.targetRoot, env: options.env })
    else {
      if (!config || typeof config.command !== 'string' || !config.command || !Array.isArray(config.args) || config.args.some((value) => typeof value !== 'string')) fail('어댑터 설정에는 command와 문자열 args 배열이 필요합니다.')
      config.kind = 'custom'
      if (config.command.includes('/') && !path.isAbsolute(config.command)) config.command = path.resolve(path.dirname(filename), config.command)
    }
  } else config = await builtInAdapter(options)
  for (const [key, fallback] of [['timeoutMs', 3600000], ['maxDispatches', 200], ['maxTaskRuns', 3]]) {
    config[key] = Number(options[key] ?? config[key] ?? fallback)
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) fail(`${key}: 양의 정수가 필요합니다.`)
  }
  return config
}

// The runner's liveness write, every heartbeatMs. It sets heartbeatAt fields only, and history records
// none of them (the pick lists in work-progress.mjs), so its transaction skips the registry clone and
// the history diff. test/work-runtime.test.mjs fails when a field written here becomes history.
export function runnerHeartbeat(state, { group, run, jobs, recorded }, clock = now) {
  if (state.groups[group]?.runner?.id !== run) { if (recorded) return; fail('runner ownership changed') }
  state.groups[group].runner.heartbeatAt = clock()
  for (const job of jobs.values()) {
    const entry = state.attempts[job.attempt]
    if (entry?.dispatch?.id !== job.id || job.settled) continue
    entry.heartbeatAt = clock()
    if (job.review && entry.review?.id === job.review.id) entry.review.heartbeatAt = clock()
  }
}

// However a run stops, what it left goes to the remote (src/work-remote.mjs): the run publishes when
// it closes, and a run that threw after taking the group is published here.
export async function runWork(options, deps = {}) {
  const taken = {}
  try { return await runGroup(options, deps, taken) } catch (error) {
    // The tag is the group's, so another run that holds the runner record keeps its reservation.
    if (taken.reservation && [undefined, taken.run].includes((await readRuntime(taken.context.root)).groups[options.work]?.runner?.id)) await taken.reservation.end()
    const published = taken.published ?? (taken.work ? await publishWork({ targetRoot: options.targetRoot, work: taken.work }, { context: taken.context }) : null)
    if (published && Array.isArray(error.details)) error.details.push(publishedLine(published))
    throw error
  } finally { taken.release?.() }
}

// Three verification tiers: taskVerify at every task submission (optional, fast),
// verify at every unit integration, groupVerify once after the last integration.
// deps.catalog replaces the agentCatalog read (no model call) that routing uses, deps.ranking that of the model ranking.
async function runGroup(options, deps, taken) {
  for (const key of ['verify', 'taskVerify', 'groupVerify']) if (options[key] !== undefined) commands(options, key, true)
  if (options.effort !== undefined && !EFFORTS.includes(options.effort)) fail(`--effort는 ${EFFORTS.join('|')} 중 하나입니다.`)
  if (options.reviewerEffort !== undefined && !EFFORTS.includes(options.reviewerEffort)) fail(`--reviewer-effort는 ${EFFORTS.join('|')} 중 하나입니다.`)
  // A preference beside a tool or a model that the user named is refused before anything starts.
  preferencesOf(options)
  const config = await adapterConfig(options)
  // The interactive host can keep an idle runner while a person decides,
  // without turning on unattended edits, retries or provisional decisions.
  const autopilot = Boolean(options.autopilot)
  const waitForDecisions = autopilot || Boolean(options.waitForDecisions)
  const decisionWaitMs = positive(options.decisionWaitMs, (autopilot ? 15 : 120) * 60 * 1000, 'decision-wait-ms')
  const checkpointMs = positive(options.checkpointMs, 30 * 60 * 1000, 'checkpoint-ms')
  const pollMs = positive(options.pollMs, 5000, 'poll-ms')
  // Every allowed combination at a usage limit: wait (no model call) when the first reset is this close, else end usage-limit.
  const limitWaitMs = positive(options.limitWaitMs, 5 * 3600000, 'limit-wait-ms')
  const heartbeatMs = positive(options.heartbeatMs, 10000, 'heartbeat-ms')
  const context = await repository(options)
  // Workers are headless: SETTINGS permission-mode (default bypass) unless this run names one.
  const mode = await permissionMode(options, context.cwd)
  const read = await readSettings({ root: context.cwd }), settings = read.values
  const mcp = settings['headless-mcp']
  // Every dispatch's tool·model·effort comes from agent-route: the task's run: within the resolved
  // agents policy, a pinned tool (--provider, --providers, --reviewer-provider) narrowed to that tool.
  // The catalog and the ranking of the models per kind are read once. Under the default policy, a command adapter without a
  // preference needs no catalog for a task without a run: and a kind:, while SETTINGS names no tool by difficulty or with a model. With no model chosen there, a
  // run with every tool pinned reads it, for a tool not at its own setting, for a task without a run: and for a
  // reviewer (routeNamed).
  const policy = policyFromSettings(read.settings)
  if (policy.warning) process.stderr.write(`[work run] ${policy.warning}\n`)
  let catalogRead = null, rankingRead = null
  const workMode = workModeFromSettings(read.settings, options.workMode)
  const minPace = minPaceFromSettings(read.settings)
  const asWritten = () => !routedConfig(config) && !accounts().length && policy.source === 'default' && !namesModel(models)
  const allOwn = () => Object.values(models).every((choice) => choice === OWN)
  const loadCatalog = () => catalogRead ??= Promise.resolve((deps.catalog ?? (() => agentCatalog({ targetRoot: context.cwd, env: options.env ?? process.env }, { agents: policy.tools.join(',') })))())
  const loadRanking = () => rankingRead ??= Promise.resolve((deps.ranking ?? readRanking)())
  const routeDispatch = async (asked) => {
    const request = { ...asked, mode: workMode, minPace, ranking: await loadRanking() }
    if (config.kind === 'builtin' && asWritten()) return routeNamed(request, loadCatalog)
    const unscored = workMode === 'auto' && config.kind !== 'builtin' && asWritten() && allOwn() && !request.preferred.length && !request.recommended && !request.kind
    return routeAgent({ ...request, catalog: unscored ? null : await loadCatalog() })
  }
  const incompatible = config.kind === 'builtin' ? AGENT_TOOLS.filter((tool) => !config.compatible.includes(tool)).map((tool) => ({ tool, reason: 'incompatible' })) : []
  // A usage or rate limit, an overload or a failed sign-in is not a run of the task (maxTaskRuns): the clone's
  // limits.json and this run's signed-out tools steer the next dispatch to another allowed combination.
  const signedOut = [], limitHits = [], overloads = new Map(), paused = new Map()
  let limitHold = null, limitStopped = null
  const limitNow = deps.now ?? Date.now
  const known = await readRuntime(context.root), stored = groupOf(known, options.work)
  // What the coordinator would like the workers to run on (--prefer), for the whole run. A reviewer gets none.
  // A run that takes over units which the last run left unfinished is that run going on, with its preference.
  // A choice of its own stands over it: another preference, a pin, or `--provider auto` for none.
  const resumed = ['prefer', 'provider', 'providers', 'model'].every((key) => options[key] === undefined) &&
    Object.values(known.attempts).some((entry) => entry.group === stored.id && activeAttempt(entry) && RUNNER_OWNER.test(entry.owner ?? ''))
  const prefer = resumed ? preferOf(stored.lastRun) : options.prefer
  const preferred = preferencesOf({ ...options, prefer })
  if (resumed && prefer) process.stderr.write(`[work run] 이전 실행의 --prefer ${prefer}를 이어 씁니다. 선호 없이 돌리려면 --provider auto를 붙이세요.\n`)
  const deadline = await yammyDeadline(context.root, stored.branch)
  // The owner's model choices and role efforts (agents-efforts) leave Yammy's sessions alone.
  const models = deadline === null ? modelsFromSettings(read.settings) : {}, warned = new Set()
  const efforts = deadline === null ? effortsFromSettings(read.settings) : {}
  // --effort holds for both roles, and --reviewer-effort wins for a reviewer.
  const pinOf = (role, adapter) => {
    const effort = (role === 'reviewer' ? options.reviewerEffort : undefined) ?? options.effort ?? null
    return config.kind === 'builtin' ? { tool: adapter.provider === 'route' ? null : adapter.provider, model: adapter.model ?? null, effort } : { effort }
  }
  const routeFor = (role, adapter, { held, ...figures }, { blocked = [], ...task }) => routeDispatch({ role, preferred: role === 'worker' ? preferred : [], policy, ...figures, models, efforts,
    explicit: pinOf(role, adapter), blocked: [...incompatible, ...limitBlocks(held), ...blocked], ...task })
  // The scores of a route, none beside a pinned tool: that one is not scored against others.
  const scoresOf = (role, adapter, routed) => pinOf(role, adapter).tool ? [] : scoreRows(routed)
  const tellScores = async (label, kind, scores) => {
    if (scores.length) process.stderr.write([`[work run] ${label} · kind ${kind}`, ...scoreLines(scores, { ranked: Boolean(await loadRanking()) })].join('\n  ') + '\n')
  }
  const verify = tierChecks(options, stored, 'unit')
  const taskVerify = options.taskVerify ?? stored.verify?.task ?? []
  const groupVerify = options.groupVerify ?? stored.verify?.group ?? []
  // A refused task or unit check is a configuration error. Catch it before the first dispatch.
  await e2eGate(stored.path, { task: taskVerify, unit: verify }, deps)
  if (options.dryRun) {
    const group = groupOf(await readRuntime(context.root), options.work)
    const limits = workLimits(group.limits)
    const routing = [], told = new Map(), { tasks, units } = await workBoard(options)
    const spent = routingLimits(await readLimits(context.root), policy.tools, limitNow())
    // A task that its unit has submitted already, a finished step of a lane included, has no worker ahead.
    const submitted = (id, attempt) => pendingReview(attempt) || unitTasks(attempt).indexOf(id) < unitTasks(attempt).indexOf(attempt.taskId)
    // The tasks of a unit that waits for another one are not ready.
    const waits = new Set(units.filter((unit) => unit.waitingOn?.length).flatMap((unit) => unit.tasks))
    // Workers with tools of their own differ by slot, and the slot of a task is open until it starts: slot 1 is shown.
    const adapter = slotAdapter(config, 'worker', 1), slot = config.workers?.length > 1 ? { slot: 1 } : {}
    for (const { id, attempt, mainSession } of tasks) if (!mainSession && !waits.has(id) && !(attempt && submitted(id, attempt))) {
      const planned = await taskPlan(attempt?.workspace ?? group.path, id)
      let kind
      // The run blocks the attempt of such a task and goes on with the others.
      try { kind = taskKindOf(id, planned.kind) } catch (error) { routing.push({ task: id, recommended: planned.run, run: null, error: error.message, ...slot }); continue }
      const routed = await routeFor('worker', adapter, spent, { recommended: planned.run, kind, ...workerRetry(attempt) })
      const scores = scoresOf('worker', adapter, routed), key = JSON.stringify([routed.kind, scores])
      told.set(key, { tasks: [...(told.get(key)?.tasks ?? []), id], kind: routed.kind, scores })
      routing.push({ ...routeRow(id, routed), kind: routed.kind, ...(scores.length ? { scores } : {}), ...slot })
    }
    for (const { tasks: ids, kind, scores } of told.values()) await tellScores(ids.join(' '), kind, scores)
    return { schemaVersion: 1, dryRun: true, work: group.id, limits, slots: slotPlan(config, limits), adapter: config, ...(preferred.length ? { prefer } : {}), routing, agents: policy.tools, ...(policy.warning ? { warning: policy.warning } : {}), verify, taskVerify, groupVerify, autopilot, waitForDecisions, decisionWaitMs, permissionMode: mode, headlessMcp: mcp, modelRequests: 0 }
  }
  // Another device went on with this group since this one last saw it: its state comes first.
  const twin = await remoteTwin(options, stored.id, stored.remoteCopy?.state ?? null)
  if (twin) fail(`원격 ${twin.remote}의 작업 묶음 ${stored.id}를 다른 기기가 진행했습니다. work pull --work ${stored.id}로 받은 뒤 다시 실행하세요.`)
  // The preference stands beside the worker's tool and model, which go with the group to another device.
  const roles = Object.fromEntries(Object.entries(config.roles ?? {}).map(([role, entry]) => [role, { provider: entry.provider, model: entry.model, version: entry.version }]))
  if (preferred.length) roles.worker = { ...roles.worker, prefer }
  const run = { adapter: config.kind, providers: Object.keys(roles).length ? roles : null,
    workers: config.workers?.map((entry) => ({ provider: entry.provider, model: entry.model, version: entry.version })) ?? null, ...(preferred.length ? { routes: [] } : {}),
    maxDispatches: config.maxDispatches, id: options.runId ?? randomUUID(), pid: process.pid, host: os.hostname(), startedAt: now(), autopilot, waitForDecisions, decisionWaitMs, permissionMode: mode, ...(options.hostLog ? { log: options.hostLog } : {}) }
  const approval = options.expectedLaunch ? {
    commit: await workInternals.head(context.cwd, 'refs/heads/' + stored.branch),
    project: (await readSettings({ root: stored.path })).values, settings,
    slots: slotPlan(config, workLimits(stored.limits)), maxDispatches: config.maxDispatches, permissionMode: mode, workerNote: options.workerNote,
  } : null
  // The group's tasks are reserved before the run is on record: a part that another session holds leaves no run behind.
  const tagged = await transaction(context.root, (state) => {
    const group = groupOf(state, options.work)
    if (group.runner) runnerExists(group.runner)
    group.integrationTag = groupTag(group)
    return structuredClone(group)
  })
  const reservation = openReservation(tagged, { live: async () => (await readRuntime(context.root)).groups[tagged.id], injected: deps.coordination,
    working: async (begun) => Object.values((await readRuntime(context.root)).attempts).filter((entry) => entry.group === tagged.id && activeAttempt(entry) && begun.has(entry.id)).flatMap(unitTasks) })
  // From before the reservation is written a stop goes through its end: the run then starts and stops at once.
  const starting = new AbortController(), cancel = () => starting.abort()
  process.on('SIGINT', cancel); process.on('SIGTERM', cancel)
  Object.assign(taken, { context, reservation, run: run.id, release: () => { process.off('SIGINT', cancel); process.off('SIGTERM', cancel) } })
  await reservation.start()
  const group = await transaction(context.root, (state) => {
    const group = groupOf(state, options.work)
    if (group.runner) runnerExists(group.runner)
    if (approval && (group.operation || launchKey({ group, ...approval }) !== options.expectedLaunch)) fail('승인한 커밋이나 실행 설정이 변경됐습니다. 배정안을 다시 확인하세요.')
    group.runner = run
    return structuredClone(group)
  })
  taken.work = group.id
  const measurementRun = usageRun(settings['usage-measurement'], context.root, run.id)
  const observeLog = settings.observe ? { file: observeFile(context.root) } : null
  let measurement
  const limits = workLimits(group.limits)
  const jobs = new Map()
  // What the last worker and the last reviewer of each task ran on, with the scores: for the result alone, not for the records.
  const routing = new Map()
  // One wake-up per scheduler pass. Repeatedly racing the same long-running
  // promise retains a reaction for every shorter sibling until it settles.
  let wakeScheduler
  const failures = []
  const integrationFailures = new Set()
  const integrationTries = new Map()
  // A repaired, resubmitted attempt is eligible again; retry limits belong to its submission.
  const integrationKey = (entry) => `${entry.id}:${entry.submissionId ?? entry.verifiedCommit}`
  const counts = new Map()
  let dispatched = 0
  let stopping = false
  let interrupted = false
  const abort = new AbortController()
  let heartbeatError = null
  let snapshot = null, snapshotError = null, finish = null, joined = false, finishError = null, pruned = null, pruneError = null, published = null
  const decisions = []
  let lastActivity = Date.now()
  let decisionTimedOut = false
  // What other sessions hold of the group, as last read, and the wait for their files (ARCH-53).
  const holdPollMs = deps.holdPollMs ?? HOLD_WAIT.pollMs
  let holds = new Map(), holdEnded = false, heldByOthers = []
  // Read anew for every claim: the scope can grow and another device can reserve between two of them.
  const readHolds = async (ids) => holds = await reservation.holds(ids)
  const tip = () => git(context.workspace.git.commonDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${group.branch}`], [1, 128])
  const canDispatch = () => dispatched < config.maxDispatches && !limitHold && !limitStopped
  const board = () => workBoard({ ...options, holds: async () => holds })
  let integrationStalled = false
  // The run's checkout (the group's planning or adopted session worktree) disappeared under it.
  let targetLost = null
  const lostTarget = async () => { for (const where of new Set([context.cwd, group.path])) if (await access(where).then(() => false, () => true)) return true; return false }
  // No open task is not the end while a unit is still active: another device may have archived its
  // task, and the group cannot finish before that unit is released.
  const settledAll = (board) => !finishError && !board.attempts.some(activeAttempt)
  const outcomeFor = (board) => run.holdWait && run.yammyExpired ? 'held-by-others' : interrupted || heartbeatError ? 'interrupted' : settledAll(board) && board.tasks.length === 0 ? 'completed'
    : settledAll(board) && board.tasks.every((task) => task.mainSession) ? 'main-session' : settledAll(board) && joined ? 'completed' : limitStopped ?? (integrationStalled ? 'needs-attention' : dispatched >= config.maxDispatches ? 'dispatch-limit'
      : holdEnded ? 'held-by-others' : decisionTimedOut ? 'decision-wait' : 'needs-attention')
  const recordDecisionWait = async (attempts) => {
    if (JSON.stringify(run.decisionWait?.attempts ?? []) === JSON.stringify(attempts)) return
    if (attempts.length) run.decisionWait = { startedAt: now(), deadlineAt: new Date(lastActivity + decisionWaitMs).toISOString(), attempts }
    else delete run.decisionWait
    await transaction(context.root, (state) => {
      const runner = groupOf(state, group.id).runner
      if (runner?.id !== run.id) fail('runner ownership changed')
      if (run.decisionWait) runner.decisionWait = run.decisionWait
      else delete runner.decisionWait
    })
    if (run.decisionWait) process.stderr.write(`[work run] decision-wait ${JSON.stringify(run.decisionWait)}\n`)
  }
  // The tasks that wait for files of other sessions, with their holders: on the runner record while the run waits for nothing else.
  const recordHoldWait = async (tasks, until) => {
    if (JSON.stringify(run.holdWait?.tasks ?? []) === JSON.stringify(tasks)) return
    if (tasks.length) run.holdWait = { startedAt: run.holdWait?.startedAt ?? now(), deadlineAt: new Date(until).toISOString(), tasks }
    else delete run.holdWait
    await transaction(context.root, (state) => {
      const runner = groupOf(state, group.id).runner
      if (runner?.id !== run.id) fail('runner ownership changed')
      if (run.holdWait) runner.holdWait = run.holdWait
      else delete runner.holdWait
    })
    if (run.holdWait) process.stderr.write(`[work run] hold-wait ${JSON.stringify(run.holdWait)}\n`)
  }
  // Keep a Mac awake for exactly as long as this runner lives.
  let awake = null
  if (process.platform === 'darwin' && (options.env ?? process.env).GUSTA_NO_AWAKE !== '1') {
    awake = spawn('caffeinate', ['-i', '-m', '-s', '-w', String(process.pid)], { detached: true, stdio: 'ignore' })
    awake.on('error', () => {})
    awake.unref()
  }
  // Worker workspaces are snapshotted onto a ref every checkpointMs and before a timeout kill,
  // so an experiment cut short keeps its files (and, with --push, shows on wip/<attempt> while it runs).
  let checkpoints = Promise.resolve(), link = null
  const checkpointWorkspace = async (job) => {
    job.checkpointAt = Date.now()
    const previous = (await git(job.workspace, ['rev-parse', '--verify', '--quiet', `refs/gusta/checkpoints/${job.attempt}`], [1]))?.trim() || null
    const { commit } = await snapshotWorkspace(job.workspace, job.attempt, job.taskId)
    if (group.push && commit !== previous) await pushSnapshot(await (link ??= remoteLink(context, group)), job.attempt, commit)
    return commit
  }
  // Partial work becomes a commit on the attempt branch so the next run starts clean from it.
  const commitProgress = async (workspace, message) => {
    if (!(await workInternals.clean(workspace))) {
      await git(workspace, ['add', '--all'])
      await git(workspace, ['commit', '-q', '-m', message])
    }
    return (await git(workspace, ['rev-parse', 'HEAD'])).trim()
  }
  const kill = (job) => {
    if (!job.child || job.settled) return
    try { if (process.platform === 'win32') job.child.kill('SIGTERM'); else process.kill(-job.child.pid, 'SIGTERM') } catch {}
  }
  const stop = () => { interrupted = true; stopping = true; abort.abort(); wakeScheduler?.(); for (const job of jobs.values()) kill(job) }
  let budgetTimer
  if (deadline !== null) {
    run.yammyDeadline = new Date(deadline).toISOString()
    const arm = () => {
      const left = deadline - Date.now()
      if (left <= 0) { run.yammyExpired = true; stop() }
      else budgetTimer = setTimeout(arm, Math.min(left, 2147483647))
    }
    arm()
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  taken.release()
  // A detached host forwards its signals here; one that arrived before registration stops at once.
  options.stopSignal?.addEventListener('abort', stop)
  if (starting.signal.aborted || options.stopSignal?.aborted) stop()
  // The heartbeat lasts as long as the runner record: through the group gate and prune, until the
  // record becomes lastRun (recorded), so a long final gate never reads as a stale host.
  let heartbeat = Promise.resolve(), beating = false, reserving = false, recorded = false
  const timer = setInterval(() => {
    // Apart from the runner record: a remote that answers slowly must not hold up that sign of life.
    if (!reserving) { reserving = true; reservation.tick().finally(() => { reserving = false }) }
    if (beating) return
    beating = true
    heartbeat = transaction(context.root, (state) => runnerHeartbeat(state, { group: group.id, run: run.id, jobs, recorded }), { history: false })
      .catch((error) => { heartbeatError = error.message; stop() }).finally(() => { beating = false })
    for (const job of jobs.values()) {
      if (job.role !== 'worker' || job.settled || job.checkpointPending || Date.now() - (job.checkpointAt ?? job.startedAt) < checkpointMs) continue
      job.checkpointAt = Date.now()
      job.checkpointPending = true
      checkpoints = checkpoints.then(() => job.settled ? null : checkpointWorkspace(job)).catch(() => {})
        .finally(() => { job.checkpointPending = false })
    }
  }, heartbeatMs)
  timer.unref()

  // → the holds of other sessions that kept a worker from starting, if any.
  const launch = async (role, attempt, slot, review) => {
    const stoppedBefore = async () => {
      if (review) await releaseReview({ ...options, review: review.id, reason: 'runner stopped before launch' })
      else await transaction(context.root, (state) => { Object.assign(attemptOf(state, attempt.id), { status: 'blocked', reason: 'runner stopped before launch' }) })
    }
    if (stopping) return void await stoppedBefore()
    await recordDecisionWait([])
    await recordHoldWait([])
    const workspace = review?.workspace ?? attempt.workspace
    let expectedHead = null, planned = null, kind = null
    const live = await readRuntime(context.root)
    const current = attemptOf(live, attempt.id)
    const liveGroup = groupOf(live, group.id)
    const directive = role === 'worker' ? current.directive ?? null : null
    const answered = answeredDecision(directive)
    try {
      if (config.kind === 'builtin') await workInternals.requireClean(workspace)
      // An answered decision changed planning: bring the group branch (SSOT, inbox) in first.
      if (answered) {
        try { await mergeCheckout(workspace, context.root, ['--no-edit', '--quiet'], `refs/heads/${group.branch}`) } catch (error) {
          fail(`기획 브랜치를 워커 공간에 합치지 못했습니다: ${(error.stderr || error.message).trim().slice(-400)}`)
        }
      }
      if (config.kind === 'builtin' && role === 'worker') expectedHead = await workInternals.head(workspace)
      planned = await taskPlan(workspace, attempt.taskId)
      if (role === 'worker') kind = taskKindOf(attempt.taskId, planned.kind)
    } catch (error) {
      failures.push({ attempt: attempt.id, role, error: error.message })
      if (review) await releaseReview({ ...options, review: review.id, reason: error.message })
      await transaction(context.root, (state) => { Object.assign(attemptOf(state, attempt.id), { status: 'blocked', reason: error.message }) })
      return
    }
    const id = randomUUID()
    // One log per dispatch, written as the adapter streams: a person follows it with tail -f.
    // It lives under its unit, so pruning the merged unit removes it (prune-branches).
    const log = path.join(dispatchLogDir(context.root, attempt.id), `dispatch-${id}.log`)
    await mkdir(path.dirname(log), { recursive: true })
    const adapter = slotAdapter(config, role, slot)
    const key = role === 'worker' ? `worker:${attempt.id}:${attempt.taskId}` : `reviewer:${attempt.id}`
    // The dispatch's route: the preference, else its task's run:, a correction or retry never below it, a reviewer in
    // the model class of its worker with its own effort, on another tool first. A command adapter gets the route in its job.
    const pin = pinOf(role, adapter)
    const store = await readLimits(context.root), at = limitNow()
    // The CLI entry hands in the day check of the daily usage read. It starts at most one detached read and is not waited for.
    await deps.dailyRead?.({ runtime: context.root, store, now: at, cwd: context.cwd, env: options.env ?? process.env })
    const spent = routingLimits(store, policy.tools, at), { held } = spent
    const retry = role === 'worker' ? workerRetry(current, counts.get(key)) : { worker: current.workerRoute ?? null }
    const routed = await routeFor(role, adapter, spent, { recommended: planned.run, kind, ...retry,
      blocked: [...signedOut, ...(overloads.get(key)?.blocks ?? [])] })
    if (routed.warning && !warned.has(routed.warning)) {
      warned.add(routed.warning)
      process.stderr.write(`[work run] ${routed.warning}\n`)
    }
    const route = routeRecord(routed)
    if (config.kind === 'builtin' && !route) {
      // Every allowed combination is at a usage limit: nothing starts until the first reset (the attempt
      // stays as it is), and the main loop waits for it or ends usage-limit. Only signed-out tools left: needs-login.
      const tools = pin.tool ? [pin.tool] : policy.tools
      const holdingNow = held.filter((entry) => tools.includes(entry.tool))
      const limited = holdingNow.length && routed.skipped.some(({ reason: why }) => BLOCKING.includes(why))
      if (limited || (signedOut.length && routed.skipped.some(({ reason: why }) => why === 'auth'))) {
        if (limited) limitHold = { until: earliestReset(holdingNow), limits: holdingNow.map(({ tool, account, family, reason: why, resetAt, source }) => ({ tool, ...(account ? { account } : {}), ...(family ? { family } : {}), reason: why, resetAt, source })) }
        else limitStopped = 'needs-login'
        if (review) await releaseReview({ ...options, review: review.id, reason: limited ? 'usage-limit' : 'needs-login' })
        return
      }
      const reason = `실행할 수 있는 도구가 없습니다: ${routed.skipped.map(({ option, reason: why }) => `${runLabel(option)} ${why}`).join(', ') || 'agents'}`
      failures.push({ attempt: attempt.id, role, error: reason })
      if (review) await releaseReview({ ...options, review: review.id, reason })
      else await transaction(context.root, (state) => { Object.assign(attemptOf(state, attempt.id), { status: 'blocked', reason }) })
      return
    }
    const provider = config.kind === 'builtin' ? route.tool : adapter.provider ?? 'custom'
    const command = config.kind === 'builtin' ? process.execPath : adapter.command
    const args = config.kind === 'builtin' ? adapterArgs(route.tool, route, config.flags[route.tool] ?? []) : adapter.args
    const resume = role === 'worker' && current.session?.provider === provider && current.session.account === route?.account && (current.resumes ?? 0) < MAX_RESUMES ? current.session.id : null
    const job = { id, role, attempt: attempt.id, taskId: attempt.taskId, slot, review, expectedHead, provider, route, key, startedAt: Date.now(), workspace: review?.workspace ?? attempt.workspace, settled: false,
      sessionFile: role === 'worker' ? path.join(os.tmpdir(), `gusta-session-${id}`) : null }
    const brief = role === 'worker' ? await briefFor(context, liveGroup, current, { worker: !current.correction }).catch(() => null) : null
    const handoffs = options.handoff && config.kind === 'builtin' && brief
      ? await workerHandoffs({ root: context.cwd, state: live, brief, env: options.env }).catch(() => []) : []
    // On the record of every device before its worker starts: another device can have begun a unit on its files since.
    // Only now, with a tool to run on: a unit that waits for a usage limit is not at work.
    const first = role === 'worker' && !reservation.begun(attempt.id)
    if (role === 'worker') {
      const stopped = await reservation.begin(attempt.id, unitTasks(attempt))
      if (stopped.length) return stopped
    }
    const notStarted = async () => { if (first) await reservation.cancel(attempt.id) }
    if (stopping) { await notStarted(); return void await stoppedBefore() }
    const reserved = await transaction(context.root, (state) => {
      const entry = attemptOf(state, attempt.id)
      if (role === 'worker' && (entry.status !== 'doing' || entry.owner !== current.owner || entry.taskId !== current.taskId ||
        JSON.stringify(entry.directive ?? null) !== JSON.stringify(directive))) return false
      entry.dispatch = { id, runner: run.id, role, slot, provider, model: route?.model ?? adapter.model ?? null, ...(route ? { route } : {}), status: 'starting', pid: null, host: os.hostname(), startedAt: now(), log }
      if (handoffs.length) entry.dispatch.handoffs = handoffs.map(note => note.id)
      if (role === 'worker') {
        entry.resumes = resume ? (entry.resumes ?? 0) + 1 : 0
        delete entry.directive
        // The reviewer of this attempt takes the model class it ran on.
        if (route) entry.workerRoute = route
        // One row a task: what its last worker ran on.
        if (preferred.length) {
          run.routes = [...run.routes.filter(({ task }) => task !== attempt.taskId), routeRow(attempt.taskId, routed)]
          const runner = groupOf(state, group.id).runner
          if (runner?.id === run.id) runner.routes = run.routes
        }
      }
      return true
    })
    if (!reserved) return void await notStarted()
    if (role === 'worker') await announceAccountSwitch(current.workerRoute, route, { root: context.cwd, env: options.env ?? process.env })
    jobs.set(id, job)
    const scores = scoresOf(role, adapter, routed)
    routing.set(`${role}:${attempt.taskId}`, { ...workRouteRow(attempt.taskId, routed), role, kind: routed.kind, ...(scores.length ? { scores } : {}) })
    await tellScores(`${attempt.taskId} ${role}`, routed.kind, scores)
    dispatched += 1
    lastActivity = Date.now()
    // Resuming after an answered decision is progress, not a retry; decisions have their own limit.
    if (!answered) counts.set(key, (counts.get(key) ?? 0) + 1)
    const earlierRepairs = role === 'worker' ? repairHistory(earlierReviews(current)) : []
    const payload = { schemaVersion: 1, dispatchId: id, role, slot, provider, model: route?.model ?? adapter.model ?? null, route, group: group.id, attempt: attempt.id,
      taskId: attempt.taskId, tasks: attempt.tasks ?? [attempt.taskId], lane: attempt.lane ?? null, workspace: job.workspace, groupBranch: group.branch,
      cliCommand: [process.execPath, fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))],
      boardCommand: ['work', 'board', '--work', group.id, '--json'],
      verify, taskVerify, review: review ?? null, correction: attempt.correction ?? null, ...(earlierRepairs.length ? { earlierRepairs } : {}), ...(role === 'worker' && current.agentChecks?.length ? { recordedAgentChecks: current.agentChecks } : {}),
      mode: autopilot ? 'autopilot' : 'pair', resume, directive, sessionFile: job.sessionFile, allowTools: role === 'worker' ? liveGroup.allowTools ?? [] : [], ...(role === 'worker' ? { permissionMode: mode } : {}), headlessMcp: mcp,
      ...(measurementRun ? { usageMeasurement: measurementRun } : {}), ...(observeLog ? { observe: observeLog } : {}),
      brief, ...(handoffs.length ? { handoffs } : {}), risk: role === 'reviewer' ? current.risk ?? null : null,
      ...(role === 'worker' && options.workerNote ? { workerNote: options.workerNote } : {}),
      instruction: role === 'worker'
        ? `${NO_E2E} Use gusta-implement-task. Implement only taskId (or fix review findings) in this workspace, run only affected checks, fill result, and commit. Full coverage runs once on the shared final candidate after all live participating sessions are ready. Return JSON {"outcome":"completed","summary":"..."} and agentChecks only for named acceptance checks, otherwise [] (recordedAgentChecks: keep each id and its definition unless the task acceptance changed; update observations only); without computer-use, preserve not-run with its reason for a capable host instead of adding E2E. The runner owns submit and dispatches the next lane task; do not submit, integrate, or claim another task. For a blocker return {"outcome":"blocked","summary":"reason"}; a planning decision may add decision with question/options/recommendation and committed partial work.`
        : 'Use gusta-review-task. Review the pinned commit against baseCommit, every task in tasks, and SSOT. Do not edit or commit. Return JSON {"verdict":"approved|changes_requested","summary":"...","findings":[{"priority":"P1|P2|P3","where":"file:line","message":"..."}]}. The runner owns review-finish.' }
    // The built-in prompt already states the role and host-owned steps.
    if (config.kind === 'builtin') {
      delete payload.instruction
      if (payload.recordedAgentChecks) payload.instruction = 'Keep recordedAgentChecks IDs and definitions unless acceptance changed. Update observations only.'
    }
    // A large brief goes paged; one that does not fit even then starts no session: the attempt is
    // blocked with the sizes and the way out instead of failing in the adapter.
    const sent = adapterInput(payload, { end: '\n' })
    if (sent.input === null) {
      Object.assign(job, { settled: true, error: sent.error, output: '', promise: Promise.resolve(job) })
      await transaction(context.root, (state) => {
        const dispatch = attemptOf(state, attempt.id).dispatch
        if (dispatch.id === id) Object.assign(dispatch, { status: 'failed', inputTooLarge: sent.tooLarge })
      })
      return void await notStarted()
    }
    const file = createWriteStream(log, { flags: 'a', mode: 0o600 })
    // A log write failure must not end the dispatch. The record never holds log content (it reaches
    // coordinator output): only the adapter's last plain stderr line, as the failure reason.
    file.on('error', () => {})
    const wrapped = log.replace(/\.log$/, '.wrapped')
    const child = spawn(command, args, { cwd: job.workspace, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
      // The turn's folder and the task go along, so a check this session runs names its task in the turn's plan.
      env: { ...(options.env ?? process.env), GUSTA_CHAT_TASK: job.taskId, GUSTA_ROLE: role, GUSTA_ATTEMPT: attempt.id, GUSTA_DISPATCH: id, ...(role === 'worker' ? { GUSTA_CHECK_LOG: checkLog(context.root, attempt.id, attempt.taskId) } : {}), [COMMAND_ADAPTER_ENV]: config.kind === 'custom' ? wrapped : undefined } })
    job.child = child
    let output = '', overflow = false, pending = '', reason = null
    // Provider events arrive as JSON lines; the adapter's own message (its error) is plain text.
    const scan = (text) => {
      const lines = (pending + text).split('\n')
      pending = lines.pop().slice(0, 4096)
      for (const line of lines) { const value = line.trim(); if (value && !/^[{[]/.test(value)) reason = value.slice(0, 300) }
    }
    job.promise = new Promise((resolve) => {
      let completed = false
      const finish = (error) => { if (completed) return; completed = true; clearTimeout(timeout); file.end(); job.settled = true; job.error = error; job.output = output; resolve(job); wakeScheduler?.() }
      const timeout = setTimeout(() => {
        job.timedOut = true
        // Snapshot first: the files an experiment wrote so far survive the kill.
        const saved = role === 'worker' ? checkpointWorkspace(job).catch(() => null) : Promise.resolve()
        saved.finally(() => { kill(job); setTimeout(() => { if (job.settled) return; try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL') } catch {} }, 2000).unref() })
      }, config.timeoutMs)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (data) => {
        if (overflow) return
        if (output.length + data.length > 1024 * 1024) { overflow = true; kill(job); return }
        file.write(data)
        output += data
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (data) => {
        scan(data)
        if (file.destroyed || file.write(data)) return
        child.stderr.pause()
        const resume = () => {
          file.off('drain', resume).off('close', resume)
          child.stderr.resume()
        }
        file.once('drain', resume).once('close', resume)
      })
      child.on('error', (error) => finish(error.message))
      child.on('close', async (code, signal) => {
        scan('\n')
        if (code === LIMIT_EXIT) job.failure = parseFailure(output)
        // The custom command only handed the job to the built-in adapter, which refused before any model ran.
        if (code !== 0 && config.kind === 'custom') reason = await readFile(wrapped, 'utf8').catch(() => null) ?? reason
        finish(job.timedOut ? 'adapter timeout' : overflow ? 'adapter output exceeded 1 MiB' : code === 0 ? null : `adapter exited ${code ?? signal}${reason ? `: ${reason}` : ''}`)
      })
      child.stdin.on('error', () => {})
      child.stdin.end(sent.input)
    })
    await transaction(context.root, (state) => {
      const dispatch = attemptOf(state, attempt.id).dispatch
      if (dispatch.id !== id) fail('dispatch ownership changed')
      Object.assign(dispatch, { pid: child.pid ?? null, status: child.pid ? 'running' : 'failed' })
    })
    if (!child.pid) await notStarted()
  }

  // A worker that needs a planning decision files it and frees its slot; its partial work
  // is committed so the resumed session continues from it.
  const fileDecision = async (job, result) => {
    const live = attemptOf(await readRuntime(context.root), job.attempt)
    if ((live.decisions ?? 0) >= MAX_DECISIONS) fail(`결정 요청 한도(${MAX_DECISIONS})를 넘었습니다 — 태스크를 다시 분해해야 합니다: ${result.decision.question}`)
    if (config.kind === 'builtin') await commitProgress(job.workspace, `WIP ${job.taskId}: waiting for a planning decision`)
    await transaction(context.root, (state) => {
      const entry = attemptOf(state, job.attempt)
      Object.assign(entry, { status: 'blocked', reason: `decision: ${result.decision.question}`, decision: { ...result.decision, summary: result.summary, at: now() }, decisions: (entry.decisions ?? 0) + 1 })
    })
    decisions.push({ attempt: job.attempt, taskId: job.taskId, question: result.decision.question })
  }

  // A usage or rate limit, an overload or a failed sign-in: the run does not count (maxTaskRuns). A worker's
  // edits become a commit and the attempt goes back to doing for the next allowed combination (a new
  // session when the tool changes, with this note); a reviewer's claim is released. An overload is
  // retried once on the same combination after a pause.
  const limitHit = async (job) => {
    const failure = { ...job.failure, tool: job.failure.tool || job.provider }
    job.resultError = `${failure.kind}: ${failure.message ?? ''}`.trim()
    counts.set(job.key, Math.max(0, (counts.get(job.key) ?? 1) - 1))
    if (failure.kind === 'overloaded') {
      const state = overloads.get(job.key) ?? { retried: false, blocks: [] }
      if (state.retried) state.blocks.push({ tool: job.route?.tool ?? job.provider, model: job.route?.model ?? null, effort: job.route?.effort ?? null, reason: 'overloaded' })
      else paused.set(job.attempt, Date.now() + OVERLOAD_RETRY_MS)
      state.retried = true
      overloads.set(job.key, state)
    } else if (failure.kind === 'auth') {
      const account = failure.account ?? job.route?.account
      signedOut.push({ tool: failure.tool, account, reason: 'auth' })
      await announceSignIn({ tool: failure.tool, account }, { root: context.cwd, env: options.env ?? process.env })
    } else {
      const recorded = await recordLimit(context.root, { ...failure, account: failure.account ?? job.route?.account }).catch(() => null)
      if (!failure.resetAt && recorded?.resetAt) Object.assign(failure, { resetAt: recorded.resetAt, estimated: true })
    }
    limitHits.push({ attempt: job.attempt, taskId: job.taskId, role: job.role, route: job.route ? runLabel(job.route) : job.provider, kind: failure.kind, target: limitTarget(failure), ...(failure.resetAt ? { resetAt: failure.resetAt } : {}), at: now() })
    process.stderr.write(`[work run] ${failure.kind} ${limitTarget(failure)}${failure.resetAt ? ` until ${failure.resetAt}` : ''}: ${job.taskId} goes to the next allowed combination\n`)
    if (job.role === 'reviewer') { await releaseReview({ ...options, review: job.review.id, reason: job.resultError }).catch(() => {}); return }
    const commit = config.kind === 'builtin' ? await commitProgress(job.workspace, `WIP ${job.taskId}: checkpoint after a ${failure.kind} (${limitTarget(failure)})`).catch(() => null) : null
    await transaction(context.root, (state) => {
      const entry = attemptOf(state, job.attempt)
      if (!['doing', 'blocked'].includes(entry.status)) return
      Object.assign(entry, { status: 'doing', reason: null, directive: { kind: 'limit', at: now(),
        note: `The previous session stopped at ${limitTarget(failure)}'s ${failure.kind}${commit ? `; your work so far is committed as ${commit}` : ''}. Continue from it.` } })
    })
  }

  // The failed last runs of a worker's task checks, against the commit before its task (ARCH-41). No
  // failure: nothing runs. A failure that commit shows too is only noted.
  const taskNotes = [], noteTask = (job, note) => { taskNotes.push({ attempt: job.attempt, taskId: job.taskId, note }) }
  const taskGate = (job) => async ({ workspace, base, commit }) => {
    const runs = await lastRuns(checkLog(context.root, job.attempt, job.taskId)), failed = runs.filter((run) => !run.ok)
    // Unreadable verification settings only cost this note.
    const declared = (await readVerification(group.path).catch(() => null))?.task.map(oneSpaced), chosen = (command) => !recordedCheck(command).plan && !declared.includes(oneSpaced(command))
    if (declared && ![...runs.map(({ command }) => command), ...taskVerify].some(chosen) && (await git(workspace, ['diff', '--name-only', base, commit, '--', '.', ':(exclude)spec'])).trim())
      noteTask(job, 'changed files outside spec/ with no task check besides the declared command')
    if (!failed.length) return undefined
    const phase = verifying(job.taskId)
    await phase(true)
    try {
      const { added, older, notCompared } = await (deps.compare ?? compareTaskChecks)({ targetRoot: workspace, runs: failed, before: base, signal: abort.signal })
      if (abort.signal.aborted) return undefined
      if (older.length) noteTask(job, `failed before the task too, at ${base.slice(0, 12)}: ${failureText(older)}`)
      const unknown = notCompared.map(({ command, reason }) => `\`${command}\` (${reason.replace(/\s+/g, ' ').slice(0, 200)})`)
      for (const each of unknown) noteTask(job, `failed check not compared with the commit before the task: ${each}`)
      // Without an answer the failure may be the task's own. A repair turn could not tell either, so the work is held.
      if (!added.length && unknown.length) fail(`실패한 검사를 태스크 이전 커밋과 비교하지 못해 제출을 보류했습니다: ${unknown.join(', ')}`)
      if (!added.length) return null
      const failures = failureText(added)
      noteTask(job, `failure added by the task: ${failures}`)
      return failures
    } finally { await phase(false) }
  }
  const settle = async (job) => {
    lastActivity = Date.now()
    if (job.sessionFile) {
      const session = (await readFile(job.sessionFile, 'utf8').catch(() => '')).trim()
      await rm(job.sessionFile, { force: true })
      if (session) await transaction(context.root, (state) => { attemptOf(state, job.attempt).session = { id: session, provider: job.provider, ...(job.route?.account ? { account: job.route.account } : {}) } })
    }
    try {
      if (job.failure && LIMIT_KINDS.includes(job.failure.kind) && !job.timedOut && !stopping) return await limitHit(job)
      if (job.error) fail(job.error)
      if (config.kind === 'builtin') await announceSignedIn({ ...job.route, startedAt: job.startedAt }, { root: context.cwd, env: options.env ?? process.env })
      const result = JSON.parse(job.output)
      job.summary = result.summary ?? null
      if (job.role === 'reviewer') await finishReview({ ...options, review: job.review.id, result })
      else {
        if (result.outcome !== 'completed' && result.decision?.question) return await fileDecision(job, result)
        if (result.outcome !== 'completed') fail(result.summary || 'worker did not complete')
        // Recorded before the submission, so a conflicting ID blocks it with the differing fields
        // instead of failing after the work was submitted. The attempt's own earlier IDs may be
        // redefined by its latest report (a planning change to that criterion); another attempt's may not.
        if (result.agentChecks?.length) await transaction(context.root, (state) => {
          const entry = attemptOf(state, job.attempt), current = groupOf(state, entry.group)
          const owned = (entry.agentChecks ?? []).map((check) => check.id)
          entry.agentChecks = mergeAgentAcceptance(entry.agentChecks ?? [], result.agentChecks, { owned })
          current.agentChecks = mergeAgentAcceptance(current.agentChecks ?? [], result.agentChecks, { owned })
        })
        if (config.kind === 'builtin') await commitWorkerWork({ ...options, attempt: job.attempt, expectedHead: job.expectedHead, signal: abort.signal })
        const submitted = await submitWork({ ...options, attempt: job.attempt, verify: taskVerify, signal: abort.signal, onVerify: verifying(job.taskId) }, { taskGate: taskGate(job) })
        // The one turn to repair it is the host's to give, whatever the run limit of the task says.
        if (submitted.status === 'changes_requested') counts.set(job.key, Math.max(0, (counts.get(job.key) ?? 1) - 1))
      }
    } catch (error) {
      job.resultError = error.message
      failures.push({ attempt: job.attempt, role: job.role, error: error.message, ...(error.reason ? { reason: error.reason } : {}) })
      if (error.reason === 'e2e-policy') stop()
      else if (job.role === 'reviewer') {
        await releaseReview({ ...options, review: job.review.id, reason: error.message }).catch(() => {})
      } else if (await lostTarget()) {
        // Not the unit's failure: its work becomes a commit in its own workspace and it stays doing, so
        // the run after a restore carries on from it. This run stops.
        targetLost ??= { at: now(), error: error.message }
        const commit = config.kind === 'builtin' ? await commitProgress(job.workspace, `WIP ${job.taskId}: kept when the run's checkout went missing`).catch(() => null) : null
        await transaction(context.root, (state) => {
          const entry = attemptOf(state, job.attempt)
          if (!['doing', 'blocked'].includes(entry.status)) return
          Object.assign(entry, { status: 'doing', reason: null, ...(commit ? { checkpoint: commit } : {}), directive: { kind: 'restored', at: now(),
            note: `The run stopped because its checkout went missing before this work was submitted${commit ? `; your work so far is committed as ${commit}` : ''}. Check it, finish what remains and report completed.` } })
        })
        stop()
      } else {
        await transaction(context.root, (state) => {
          const entry = attemptOf(state, job.attempt)
          if (['doing', 'blocked'].includes(entry.status)) Object.assign(entry, { status: 'blocked', reason: error.message })
        })
        // Out of time, unattended: keep what was done as a commit and continue it in the same
        // session. Attended runs leave the workspace as it is for a person to inspect (the
        // pre-kill snapshot ref holds its files either way).
        if (job.timedOut && config.kind === 'builtin' && autopilot) {
          try {
            const commit = await commitProgress(job.workspace, `WIP ${job.taskId}: checkpoint after the time limit`)
            await transaction(context.root, (state) => {
              const entry = attemptOf(state, job.attempt)
              if (entry.status !== 'blocked') return
              entry.checkpoint = commit
              Object.assign(entry, { status: 'doing', reason: null, directive: { kind: 'timeout', at: now(),
                note: `The run reached its time limit. Your work so far is committed as ${commit}. Continue from it, and record measurements in result as you go.` } })
            })
          } catch {}
        }
      }
    } finally {
      await transaction(context.root, (state) => {
        const entry = attemptOf(state, job.attempt)
        if (entry.dispatch?.id === job.id) Object.assign(entry.dispatch, { status: 'finished', finishedAt: now(), error: job.resultError ?? job.error ?? null, summary: job.summary ?? null })
      })
      jobs.delete(job.id)
    }
  }

  const progress = turnReporter('work', options.env)
  // The totals of the group, and beside them each running attempt's task and phase. A task the host
  // integrates or verifies shows that phase in place of its session's.
  const hosted = new Map()
  let lastTask = null
  const report = async () => {
    if (!progress) return
    const current = await board().catch(() => null)
    if (!current?.ok) return
    const { completed, total } = current.summary
    const phases = new Map([...jobs.values()].map((job) => [job.taskId, job.role === 'reviewer' ? 'review' : 'implementation']))
    for (const [task, phase] of hosted) phases.set(task, phase)
    progress.update({ ...current.summary, delegated: [...phases].map(([task, phase]) => ({ task, phase, completed, total })) })
  }
  // Told by the host's own checks: `before` is what the task shows around them.
  const verifying = (task, before = null) => async (on) => {
    if (on) hosted.set(task, 'verification'); else if (before) hosted.set(task, before); else hosted.delete(task)
    await report()
  }
  // The attempts to dispatch again whose tasks another session has by now, or its files. They wait like a unit that has
  // not started. An attempt this run gave to a worker is at work and waits for no file, but a task of it can be lost to
  // another device.
  const waitingAttempts = async (attempts) => {
    const next = attempts.filter((entry) => ![...jobs.values()].some((job) => job.attempt === entry.id) &&
      (entry.status === 'changes_requested' || resumableWorker(entry, run)))
    if (!next.length) return new Map()
    const map = await readHolds()
    return new Map(next.flatMap((entry) => unitHold(map, unitTasks(entry)) ? [[entry.id, unitTasks(entry).flatMap((id) => map.get(id) ?? [])]] : []))
  }
  // With nothing at work: the tasks that wait for files alone, and those another session has, which this run leaves to it.
  const heldWork = async (attempts) => {
    const waiting = await waitingAttempts(attempts), current = await workBoard({ ...options, holds: readHolds })
    const units = [...waiting.values(), ...current.units.flatMap((unit) => unit.held ? [unit.held] : [])]
    return { waiting, files: units.filter((held) => held.every(({ reason }) => reason === 'files')).flat(), lost: [...holds.values()].filter(({ id, reason }) => reason !== 'files' && current.tasks.some((task) => task.id === id)) }
  }
  let holdSince = null
  try {
    while (!stopping) {
      for (const job of [...jobs.values()]) if (job.settled) await settle(job)
      if (stopping) break
      if (await lostTarget()) { targetLost ??= { at: now(), error: `${group.path} is missing` }; stop(); break }
      // An integration or a planning merge may have brought in the archive of another unit's task.
      await blockArchived(context, group.id)
      let state = await readRuntime(context.root)
      const entries = () => Object.values(state.attempts).filter((entry) => entry.group === group.id)
      const questions = () => entries().filter(entry => entry.status === 'blocked' && entry.decision && !entry.decision.answeredAt)
        .map(entry => ({ attempt: entry.id, taskId: entry.taskId, question: entry.decision.question, requestedAt: entry.decision.at }))
      const beforeClaims = questions()
      const approved = entries().find((entry) => entry.status === 'approved' && !integrationFailures.has(integrationKey(entry)))
      if (approved && !groupOf(state, group.id).operation) {
        await recordDecisionWait([])
        const key = integrationKey(approved)
        hosted.set(lastTask = approved.taskId, 'integration')
        await report()
        try {
          const integrated = await integrateWork({ ...options, attempt: approved.id, verify, signal: abort.signal, onVerify: verifying(approved.taskId, 'integration') })
          for (const task of unitTasks(integrated)) await reportIntegrated(task, options.env)
        } catch (error) {
          const current = (await readRuntime(context.root)).attempts[approved.id]
          // A planning commit or another landing can move the branch mid-check: try again a few times.
          const transient = (error.details ?? []).some((detail) => /이동했습니다|미커밋·미추적|기획 공간의 HEAD/.test(String(detail)))
          const tries = (integrationTries.get(key) ?? 0) + 1
          integrationTries.set(key, tries)
          if (current.status !== 'ready' && (current.status !== 'approved' || !transient || tries >= 3)) {
            integrationFailures.add(key)
            failures.push({ attempt: approved.id, submissionId: approved.submissionId, commit: approved.verifiedCommit, role: 'integration', error: error.message, ...(error.reason ? { reason: error.reason } : {}) })
          }
          else if (current.status === 'approved') await sleep(pollMs)
        }
        hosted.delete(approved.taskId)
        continue
      }
      // A passed reset frees the hold; the tools and the ranking are read again (a login may have changed meanwhile).
      if (limitHold && limitNow() >= limitHold.until) { limitHold = null; catalogRead = rankingRead = null }
      // Whether a free slot stays empty for a unit that waits for files: they are looked at again meanwhile.
      let watching = false
      // The tasks this pass left alone because another session holds them.
      const passedOver = new Set()
      // Snapshot before claims so a change during the pass cannot become the new baseline.
      const passState = state
      let head
      if (canDispatch()) {
        const freeSlot = freeWorker(jobs, limits.workers)
        if (freeSlot) {
          head = await tip()
          await reservation.tick()
        }
        const waiting = freeSlot ? await waitingAttempts(entries()) : new Map()
        if (waiting.size) watching = true
        for (const { id } of [...waiting.values()].flat()) passedOver.add(id)
        for (let slot = 1; slot <= limits.workers && !stopping && dispatched < config.maxDispatches; slot += 1) {
          if ([...jobs.values()].some((job) => job.role === 'worker' && job.slot === slot)) continue
          const owner = `${run.id}/worker-${slot}`
          let attempt = await assignWorkerAttempt({ entries: entries().filter(entry => !(paused.get(entry.id) > Date.now())),
            jobs, waiting, run, owner,
            update: change => transaction(context.root, change) })
          if (!attempt) {
            // One inspection serves this slot's resume and claim-next: neither writes to Git before
            // the claim's last use of it, and claim-next only needs the checkout's identity.
            const slotContext = await repository(options)
            attempt = await resumeWork({ ...options, owner, waiting }, slotContext)
            if (attempt.idle) attempt = await claimNextWork({ ...options, owner, workspace: 'new', holds: readHolds, waiting }, slotContext)
            for (const { held } of attempt.skipped ?? []) if (held) { passedOver.add(held.id); if (held.reason === 'files') watching = true }
          }
          if (attempt.idle) continue
          if ((paused.get(attempt.id) ?? 0) > Date.now()) continue
          if ((counts.get(`worker:${attempt.id}:${attempt.taskId}`) ?? 0) >= config.maxTaskRuns) {
            await transaction(context.root, (live) => { Object.assign(attemptOf(live, attempt.id), { status: 'blocked', reason: 'worker retry limit; inspect review findings' }) })
            failures.push({ attempt: attempt.id, error: 'worker retry limit' }); continue
          }
          const stopped = await launch('worker', attempt, slot)
          if (stopped) {
            waiting.set(attempt.id, stopped)
            for (const { id } of stopped) passedOver.add(id)
            watching = true
          }
        }
        for (let slot = 1; slot <= limits.reviewers && !stopping && dispatched < config.maxDispatches; slot += 1) {
          if ([...jobs.values()].some((job) => job.role === 'reviewer' && job.slot === slot)) continue
          let review
          try { review = await claimReview({ ...options, owner: `${run.id}/reviewer-${slot}` }) } catch (error) { failures.push({ role: 'reviewer', error: error.message }); continue }
          if (review.idle) continue
          if ((counts.get(`reviewer:${review.attempt}`) ?? 0) >= config.maxTaskRuns) {
            await releaseReview({ ...options, review: review.id, reason: 'review retry limit' })
            await transaction(context.root, (live) => { Object.assign(attemptOf(live, review.attempt), { status: 'blocked', reason: 'review retry limit; inspect submission' }) })
            failures.push({ attempt: review.attempt, error: 'review retry limit' }); continue
          }
          state = await readRuntime(context.root)
          await launch('reviewer', attemptOf(state, review.attempt), slot, review)
        }
      }
      // Project this group's board at scheduling boundaries, never on a chat poll.
      await report()
      if (!jobs.size) {
        state = await readRuntime(context.root)
        if (limitStopped) break
        // Everything allowed is at a usage limit: wait for the first reset without a model call when it is
        // within limit-wait-ms, else end usage-limit (the attempts stay doing for a later run).
        if (limitHold) {
          // A reset during routing left a slot unfilled. Retry it with a fresh
          // catalog before deciding there is no work the runner can do.
          const remaining = limitHold.until - limitNow()
          if (remaining <= 0) continue
          if (remaining > limitWaitMs) { limitStopped = 'usage-limit'; run.limit = { until: new Date(limitHold.until).toISOString(), limits: limitHold.limits }; break }
          if (!run.limitWait) {
            run.limitWait = { until: new Date(limitHold.until).toISOString(), limits: limitHold.limits }
            // work run --status shows the wait, like a decision wait.
            await transaction(context.root, (live) => { const runner = groupOf(live, group.id).runner; if (runner?.id === run.id) runner.limitWait = run.limitWait })
            process.stderr.write(`[work run] limit-wait ${JSON.stringify(run.limitWait)}\n`)
          }
          await sleep(Math.min(pollMs, Math.max(1, limitHold.until - limitNow())))
          continue
        }
        if (run.limitWait) {
          delete run.limitWait
          await transaction(context.root, (live) => { const runner = groupOf(live, group.id).runner; if (runner?.id === run.id) delete runner.limitWait })
        }
        if ([...paused.values()].some((until) => until > Date.now())) { await sleep(pollMs); continue }
        const pendingIntegrations = entries().filter((entry) => entry.status === 'approved')
        // A coordinator may have resubmitted while slots were being filled. Try the fresh
        // submission first; a failed submission cannot make progress by waiting for a decision.
        if (pendingIntegrations.length) {
          await recordDecisionWait([])
          if (!groupOf(state, group.id).operation && pendingIntegrations.some((entry) => !integrationFailures.has(integrationKey(entry)))) continue
          integrationStalled = true
          break
        }
        // An answer can arrive between filling the last slot and checking
        // the idle queue. Give that worker a turn even if it was the last question.
        if (beforeClaims.some(q => state.attempts[q.attempt]?.status === 'doing') && dispatched < config.maxDispatches) continue
        if (stopping || dispatched >= config.maxDispatches) break
        const waiting = waitForDecisions ? questions() : []
        if (waiting.length) await recordDecisionWait(waiting)
        const answerUntil = lastActivity + decisionWaitMs, asking = waiting.length > 0 && Date.now() < answerUntil
        const held = await heldWork(entries())
        // Let go of since this pass looked: it can start now.
        if ([...passedOver].some((id) => !holds.has(id))) continue
        holdSince = held.files.length ? holdSince ?? Date.now() : null
        const holdUntil = deadline ?? (holdSince ?? 0) + decisionWaitMs, holding = held.files.length > 0 && Date.now() < holdUntil
        await recordHoldWait(held.files, holdUntil)
        heldByOthers = [...held.lost, ...held.files]
        if (!asking && !holding) {
          decisionTimedOut = waiting.length > 0
          // A task that another session has is not waited for: that session finishes it.
          holdEnded = held.files.length > 0 || (held.lost.length > 0 && entries().filter(activeAttempt).every(({ id }) => held.waiting.has(id)))
          break
        }
        await waitForAnswer(context.root, asking ? waiting : [], pollMs, abort.signal, Math.min(asking ? answerUntil : Infinity, ...(holding ? [holdUntil, Date.now() + holdPollMs] : [])))
        continue
      }
      // A long-running sibling must not hold up an answered, free slot.
      if (stopping || [...jobs.values()].some(job => job.settled)) continue
      const wake = new AbortController()
      wakeScheduler = () => wake.abort()
      try {
        await waitForSlot({ jobs, workers: canDispatch() ? limits.workers : 0, group: group.id, state: passState,
          head, read: () => readRuntime(context.root), tip, watching, holdPollMs, signal: wake.signal,
          answerPollMs: beforeClaims.length && waitForDecisions ? pollMs : undefined })
      } finally { wakeScheduler = undefined }
    }
  } catch (error) {
    if (!(await lostTarget())) throw error
    targetLost ??= { at: now(), error: error.message }
    stop()
  } finally {
    try {
      await finishRun()
    } finally {
      progress?.close()
      clearTimeout(budgetTimer)
      clearInterval(timer)
      await heartbeat
      process.off('SIGINT', stop); process.off('SIGTERM', stop); options.stopSignal?.removeEventListener('abort', stop)
    }
    try { snapshot = await syncWork(options) } catch (error) { snapshotError = error.message; failures.push({ role: 'snapshot', error: error.message, details: error.details ?? [] }) }
    // The run stopped, whatever the reason: the group branch, each unit's commits and uncommitted
    // files and the group's record go to the remote, so another device goes on from here.
    taken.published = published = await publishWork({ targetRoot: options.targetRoot, work: group.id }, { context })
  }
  async function finishRun() {
    for (const job of jobs.values()) kill(job)
    await checkpoints
    if (awake?.pid) try { process.kill(awake.pid) } catch {}
    // Terminate only children created by this runner. Claims and files remain inspectable.
    const forced = setTimeout(() => { for (const job of jobs.values()) if (!job.settled) { try { if (process.platform === 'win32') job.child.kill('SIGKILL'); else process.kill(-job.child.pid, 'SIGKILL') } catch {} } }, 2000)
    await Promise.all([...jobs.values()].map((job) => job.promise))
    clearTimeout(forced)
    for (const job of [...jobs.values()]) { job.error ??= 'runner stopped before accepting result'; await settle(job) }
    // A stop still reaches the group gate (abort kills its command) and ends the run interrupted.
    let finalBoard = await board().catch(() => null)
    if (finalBoard?.ok) progress?.update(finalBoard.summary)
    if (groupVerify.length && !interrupted && !heartbeatError && finalBoard && !finalBoard.tasks.some((task) => !task.st?.startsWith('blocked@') && !task.mainSession) &&
        !finalBoard.attempts.some(activeAttempt)) {
      // The group's last check is the verification of its last task.
      const last = lastTask ?? finalBoard.attempts.findLast((entry) => entry.status === 'integrated')?.taskId
      if (finalBoard.ok && last) progress?.update({ ...finalBoard.summary, delegated: [{ task: last, phase: 'verification', completed: finalBoard.summary.completed, total: finalBoard.summary.total }] })
      try { const finished = await (deps.finishWork ?? finishWork)({ ...options, verify: groupVerify, runnerId: run.id, signal: abort.signal }); finish = finished.verified ?? finished.ready; joined = Boolean(finished.ready?.merged)
        const { integration } = finished
        if (finished.ready?.unmerged) throw Object.assign(new Error(`통합 브랜치에 합치지 못했습니다(${integration.reason}). ${integration.nextAction ?? ''}`.trim()), { details: integration.conflicts ?? [] })
      } catch (error) {
        finishError = error.message
        failures.push({ role: 'finish', error: error.message, details: error.details ?? [] })
      }
      finalBoard = await board().catch(() => null)
      if (finalBoard?.ok) progress?.update(finalBoard.summary)
    }
    // Every child has stopped: integrated units no longer need their workspace or branch (prune-branches).
    // This runs while the runner record still holds the group, so no session reads a unit mid-cleanup
    // as live work. The group itself stays for the coordinator; vibe prune closes it at session end.
    try { pruned = await pruneWork({ ...options, work: group.id }) } catch (error) { pruneError = error.message }
    if (measurementRun) {
      try { measurement = await finishUsageRun(measurementRun, dispatched); run.measurement = measurement }
      catch (error) { measurement = { status: 'unavailable', error: error.message }; process.stderr.write(`Usage measurement unavailable: ${error.message}\n`) }
    }
    // Before the runner record goes: the next run reserves under the same tag.
    await reservation.end()
    recorded = true
    await transaction(context.root, (state) => {
      const current = groupOf(state, group.id)
      if (current.runner?.id === run.id) { current.lastRun = { ...endedRun(run), stoppedAt: now(), dispatched, failures, ...(taskNotes.length ? { taskChecks: taskNotes } : {}), ...(limitHits.length ? { limitHits } : {}), outcome: targetLost ? 'target-lost' : finalBoard ? outcomeFor(finalBoard) : 'needs-attention' }; delete current.runner }
    })
  }
  if (targetLost) {
    const restore = await restoreHint(context, group.id).catch((error) => ({ error: error.message }))
    return { schemaVersion: 1, run: run.id, dispatched, failures, decisions, heartbeatError, coordinationError: reservation.error, pruneError, published, outcome: 'target-lost', targetLost: { ...targetLost, restore },
      hint: `이 실행의 checkout(${group.path})이 사라져 멈췄습니다. 워커 작업은 각 공간에 커밋돼 doing으로 남았습니다. ${restore.command ? `${restore.command}로 되살린 뒤` : '그 경로·브랜치를 되살린 뒤'} 같은 work run을 다시 실행하면 이어받습니다.` }
  }
  const last = await board()
  const status = await inspectWork(options)
  const attempts = status.attempts.filter((entry) => entry.group === group.id)
  const archived = attempts.filter((entry) => activeAttempt(entry) && entry.reason && archivedTasks(last, unitTasks(entry)).length)
  const outcome = outcomeFor(last), lost = [...holds.values()].filter(({ reason }) => reason !== 'files')
  const held = [...new Map([...heldByOthers, ...lost].map((entry) => [entry.id, entry])).values()].filter(({ id }) => last.tasks.some((task) => task.id === id))
  return { schemaVersion: 1, run: run.id, dispatched, failures, decisions, heartbeatError, coordinationError: reservation.error, snapshot, snapshotError, finish, finishError, pruned, pruneError, published, summary: last.summary,
    ...(held.length ? { heldByOthers: held } : {}),
    ...preferenceView(run), ...(routing.size ? { routing: [...routing.values()] } : {}), ...(taskNotes.length ? { taskChecks: taskNotes } : {}), ...(measurement ? { measurement } : {}), ...(limitHits.length ? { limitHits } : {}), ...(run.limit ? { limit: run.limit } : {}),
    ...(limitStopped === 'usage-limit' && run.limit ? { hint: `${run.limit.limits.map((entry) => `${limitTarget(entry)} ${entry.resetAt}`).join(', ')}까지 사용량 한도 — 그 뒤 work run을 다시 실행하세요` } : limitStopped ? { hint: loopHint(limitStopped) }
      : outcome === 'held-by-others' ? { hint: `${held.map(holdText).join(', ')}. 그 세션이 끝낸 뒤 work run을 다시 실행하세요.` } : archived.length ? { hint: archived.map((entry) => entry.reason).join('\n') } : {}),
    outcome, ...(deadline === null ? {} : { yammyDeadline: run.yammyDeadline, yammyExpired: Boolean(run.yammyExpired) }),
    remaining: last.tasks.map(({ id, waitingOn, runtimeStatus, attempt }) => ({ id, waitingOn, runtimeStatus, attempt: attempt?.id ?? null })),
    attempts: attempts.map(({ id, taskId, status, reason }) => ({ id, taskId, status, reason })) }
}

// work run --detach/--status/--stop. The host is an ordinary runWork in its own session: the group's
// runner record is its lock and ownership acknowledgement, and status reads files only.
const HOST = fileURLToPath(new URL('../bin/gusta-work-run.mjs', import.meta.url))
const STALE_MS = 60000
export const runFiles = (root, runId) => ({ log: path.join(root, 'logs', `run-${runId}.log`), result: path.join(root, 'logs', `run-${runId}.json`) })
export const runnerHealth = (runner, alive = processAlive, at = Date.now()) => runner.host !== os.hostname() ? 'unknown-host' : !alive(runner.pid) ? 'host-lost'
  : at - Date.parse(runner.heartbeatAt ?? runner.startedAt) > STALE_MS ? 'heartbeat-stale' : 'running'
const brief = (text) => String(text).slice(0, 300)
const outcomeOf = (result) => result.ok === false ? { ok: false, error: brief(result.error) } : { outcome: result.outcome, dispatched: result.dispatched, summary: result.summary,
  ...(result.limit ? { limit: result.limit } : {}), ...(result.hint ? { hint: result.hint } : {}),
  ...(result.heldByOthers ? { heldByOthers: result.heldByOthers } : {}),
  ...(result.measurement ? { measurement: result.measurement } : {}), ...(result.published ? { published: result.published } : {}),
  ...(result.taskChecks ? { taskChecks: result.taskChecks } : {}), decisions: result.decisions ?? [], failures: result.failures?.length ?? 0, remaining: result.remaining?.length ?? 0,
  errors: Object.fromEntries(['heartbeatError', 'coordinationError', 'finishError', 'pruneError', 'snapshotError'].filter((key) => result[key]).map((key) => [key, brief(result[key])])) }
const preferOf = (run) => run?.providers?.worker?.prefer
// What a task runs on beside the preference, in the preview and in the status of the run.
export const workRouteRow = (task, { chosen, mode }) => ({ task, ...(mode ? { mode } : {}), run: chosen ? runLabel(chosen) : null })
const routeRow = (task, routed) => ({ ...workRouteRow(task, routed), recommended: routed.recommended, source: routed.source, preference: routed.preference })
// A run that ended keeps its rows beside its preference, which go with the group to another device. While it runs they
// stand apart: the history of the group records each change of `providers`.
const endedRun = ({ routes, ...run }) => routes ? { ...run, providers: { ...run.providers, worker: { ...run.providers.worker, routes } } } : run
// The preference of a run and what each of its tasks ran on, from the runner or the last-run record.
const preferenceView = (run) => preferOf(run) ? { prefer: preferOf(run), routes: run.routes ?? run.providers.worker.routes } : {}
const runnerExists = (runner) => fail('작업 묶음에 runner가 이미 있습니다. 종료 후 runner-recover로 확인하세요.', [JSON.stringify(runner)])

export async function workRunStatus(options, deps = {}) {
  const alive = deps.alive ?? processAlive
  const context = await repository(options)
  const state = await readRuntime(context.root)
  const group = Object.hasOwn(state.groups, options.work ?? '') ? state.groups[options.work] : null
  if (!group) fail(`작업 묶음을 찾을 수 없습니다: ${options.work ?? '(미지정)'}`)
  const runner = group.runner
  if (runner) {
    const health = runnerHealth(runner, alive, (deps.now ?? Date.now)())
    const dispatches = Object.values(state.attempts).filter((entry) => entry.dispatch?.runner === runner.id && ['starting', 'running'].includes(entry.dispatch.status))
      .map(({ id, taskId, dispatch }) => ({ id: dispatch.id, attempt: id, taskId, role: dispatch.role, slot: dispatch.slot, provider: dispatch.provider, model: dispatch.model ?? null, startedAt: dispatch.startedAt, status: dispatch.status, log: dispatch.log ?? null }))
    return { schemaVersion: 1, work: group.id, state: health, running: health === 'running', runId: runner.id, pid: runner.pid, host: runner.host, log: runner.log ?? null,
      startedAt: runner.startedAt, heartbeatAt: runner.heartbeatAt ?? null, ...(runner.decisionWait ? { decisionWait: runner.decisionWait } : {}), ...(runner.limitWait ? { limitWait: runner.limitWait } : {}), ...(runner.holdWait ? { holdWait: runner.holdWait } : {}), ...preferenceView(runner), dispatches,
      ...(health === 'host-lost' ? { next: `work runner-recover --work ${group.id}` } : {}) }
  }
  const last = group.lastRun
  if (!last) return { schemaVersion: 1, work: group.id, state: 'none', running: false, dispatches: [] }
  const file = runFiles(context.root, last.id).result
  const result = await readJSON(file).catch(() => null)
  return { schemaVersion: 1, work: group.id, state: 'stopped', running: false, runId: last.id, log: last.log ?? null, startedAt: last.startedAt, stoppedAt: last.stoppedAt ?? null,
    outcome: last.outcome, ...preferenceView(last), dispatches: [], result: result ? { ...outcomeOf(result), file } : null,
    ...((result?.measurement ?? last.measurement) ? { measurement: result?.measurement ?? last.measurement } : {}) }
}

// Unattended sessions must not run kill themselves: the CLI sends the signal the runner already
// handles (children stopped, attempts recorded). A stale record is never signalled.
export async function stopWorkRun(options, deps = {}) {
  const status = await workRunStatus(options, deps)
  if (options.expectedRunId && status.runId !== options.expectedRunId) fail('중단 대상이 변경됐습니다. 실행 상태를 다시 확인하세요.')
  if (['none', 'stopped'].includes(status.state)) fail('실행 중인 runner가 없습니다.', [status.state])
  if (status.state === 'host-lost') fail('runner 호스트가 이미 종료돼 기록만 남았습니다. work runner-recover로 정리하세요.', [String(status.pid)])
  if (status.state !== 'running') fail(`runner가 ${status.state} 상태라 신호를 보내지 않습니다(다른 호스트이거나 PID 재사용일 수 있음). 사람이 확인하세요.`, [String(status.pid)])
  ;(deps.kill ?? process.kill)(status.pid, 'SIGTERM')
  return { schemaVersion: 1, ok: true, work: status.work, runId: status.runId, pid: status.pid, signal: 'SIGTERM', stopping: true, log: status.log }
}

export async function detachWork(options, deps = {}) {
  // The host reserves its tasks first, and a remote out of reach may take the full timeout of two calls (REMOTE_TIMEOUT_MS).
  const readyMs = positive(options.readyTimeoutMs, 90000, 'ready-timeout-ms')
  const context = await repository(options)
  const live = groupOf(await readRuntime(context.root), options.work)
  if (live.runner) runnerExists(live.runner)
  const runId = randomUUID(), files = runFiles(context.root, runId)
  await mkdir(path.dirname(files.log), { recursive: true })
  const { detach, env, readyTimeoutMs, ...rest } = options
  const config = path.join(path.dirname(files.log), `run-${runId}.config.json`)
  await writeFile(config, JSON.stringify({ result: files.result, kept: runSettings(), options: { ...rest, targetRoot: path.resolve(options.targetRoot ?? process.cwd()),
    ...(options.adapter ? { adapter: path.resolve(options.adapter) } : {}), runId, hostLog: files.log } }), { mode: 0o600 })
  const log = await open(files.log, 'a', 0o600)
  try {
    let child
    try {
      child = (deps.spawn ?? spawn)(process.execPath, [HOST, config], { cwd: context.cwd, detached: true, stdio: ['ignore', log.fd, log.fd], env: env ?? process.env })
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    } catch (error) { await rm(config, { force: true }); throw error }
    let exited = false
    child.once('exit', () => { exited = true })
    child.unref()
    const until = Date.now() + readyMs
    while (Date.now() < until) {
      // Read the exit first: a host that exited before this read left every record it will write.
      const gone = exited
      const group = (await readRuntime(context.root)).groups[options.work]
      // Acknowledged once the host owns the runner record (or already finished with it).
      if (group?.runner?.id === runId || group?.lastRun?.id === runId) {
        await reportWorkRun(options.work, env ?? process.env)
        return { schemaVersion: 1, ok: true, detached: true, work: options.work, runId, pid: child.pid, log: files.log, running: group.runner?.id === runId }
      }
      if (gone) {
        const ended = await readJSON(files.result).catch(() => null)
        fail(ended?.error ?? 'work run 호스트가 runner를 등록하기 전에 종료했습니다.', [files.log, ...(ended?.details ?? [])])
      }
      await sleep(50)
    }
    fail('work run 호스트의 준비 확인이 시간 안에 오지 않았습니다. 다시 시작하기 전에 work run --status로 확인하세요.', [files.log])
  } finally { await log.close() }
}

// bin/gusta-work-run.mjs: signals never end the host abruptly. The first starts the runner's
// graceful stop; later ones are absorbed while it stops children and records state.
export async function workRunHost(file, deps = {}) {
  const { options, result: resultFile, kept } = JSON.parse(await readFile(file, 'utf8'))
  // The host is another process: the settings the run started with come along in its file (WEB-44).
  if (kept) keepRunSettings(kept)
  await rm(file, { force: true })
  const stopping = new AbortController()
  const request = () => stopping.abort()
  process.on('SIGTERM', request); process.on('SIGINT', request)
  try {
    let result
    try { result = await (deps.runWork ?? ((given) => runWork(given, { dailyRead: startDailyRead })))({ ...options, stopSignal: stopping.signal }) }
    catch (error) { result = { schemaVersion: 1, ok: false, error: error.message, details: error.details ?? [] } }
    await atomicJSON(resultFile, { ...result, runId: options.runId, work: options.work, endedAt: now() })
    process.stderr.write(`[work run] ${result.outcome ?? 'error'}: ${resultFile}\n`)
    return result
  } finally { process.off('SIGTERM', request); process.off('SIGINT', request) }
}

export async function workRun(options) {
  const modes = ['status', 'stop', 'detach', 'dryRun'].filter((key) => options[key])
  if (modes.length > 1) fail(`${modes.map((key) => key === 'dryRun' ? '--dry-run' : `--${key}`).join('·')}는 함께 지정할 수 없습니다.`)
  if (options.status) return workRunStatus(options)
  if (options.stop) return stopWorkRun(options)
  if (options.detach) return detachWork(options)
  return runWork(options, options.dryRun ? {} : { dailyRead: startDailyRead })
}
