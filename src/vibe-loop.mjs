import { accounts } from './accounts.mjs'
import { readFile, writeFile, mkdir, rm, open, access, readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { vibeStatus, vibeSession, vibePreflight, vibePush, vibeAwake, vibeCheckpoint, vibeSync, syncLand, vibeClaim, vibeBeat, specCloseIssues, summarizeState, cfgOf, exists } from './vibe.mjs'
import { vibeInbox } from './vibe-inbox.mjs'
import { cliLine, inLang, plainPart } from './inbox-level.mjs'
import { coordView, hostName, taskFields } from './vibe-coord.mjs'
import { inboxEntries, heldEntries, ClaimError, REFRESH_MINUTES, STALE_MINUTES, SESSIONS_FILE, isStale, readSessions } from './coord-doc.mjs'
import { vibePrune, closeLandedGroup } from './prune.mjs'
import { readVerification, vibeBrief } from './vibe-brief.mjs'
import { adapterInput, COMMAND_ADAPTER_ENV } from './adapter-input.mjs'
import { runVibeCheck, lastTaskRuns, recordedCheck, failedTestName } from './vibe-check.mjs'
import { compareTaskChecks } from './task-check-compare.mjs'
import { failureText, oneSpaced, writeRepairTask } from './repair-task.mjs'
import { askedFindings, repairHistory, sameFailure, taskOutcome } from './repair-history.mjs'
import { fingerprintVerificationCheck } from './verification-plan.mjs'
import { vibeCIWait, interruptibleSleep } from './vibe-ci.mjs'
import { git, gitInput, gitOperation, inspectWorkspace } from './workspace.mjs'
import { mergeCheckout } from './git-merge.mjs'
import { designOf } from './interactive-state.mjs'
import { readTimings, recordTiming, timingKey, measured, snapshotTrees, taskCheckRows, taskCheckSummary } from './check-cache.mjs'
import { inspectWork } from './work-status.mjs'
import { reserveTaskIds } from './vibe-plan.mjs'
import { approvedTasks, overlaps, isTestPath } from './work-policy.mjs'
import { HOLD_WAIT } from './task-holds.mjs'
import { LANE, laneValue } from './task-graph.mjs'
import { taskRow, setTaskSt, reopenTasks } from './state-doc.mjs'
import { withSt } from './task-doc.mjs'
import { SESSION_TAG, TASK_ID, TASK_KINDS, EFFORTS, yymmdd } from './spec-format.mjs'
import { sections, tableRows, quoteLine, quoteFields, runValue } from './spec-format.mjs'
import { lintSpec } from './spec-lint.mjs'
import { validateAgentResult, compactUsage, terminatedBy, PLANNING_RECOVERY } from './agent-adapter.mjs'
import { adapterArgs, providerFlags } from './work-providers.mjs'
import { SkillPackageError } from './errors.mjs'
import { permissionMode, SETTINGS, AGENT_TOOLS } from './settings.mjs'
import { OWN, effortsFromSettings, minPaceFromSettings, workModeFromSettings, modelsFromSettings, namesModel, policyFromSettings, preferencesOf, taskKindOf, workKindOf } from './agent-policy.mjs'
import { observeFile } from './observe.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { heldRoute, keepRoute, routeAgent, routeNamed, routeRecord, runLabel } from './agent-route.mjs'
import { readRanking, scoreLines, scoreRows } from './route-score.mjs'
import { usageRun, finishUsageRun } from './usage-measurement.mjs'
import { announceAccountSwitch, announceSignIn, announceSignedIn, acquireLoop, releaseLoop, bindLoopDirectory, atomicJSON, readJSON, readRequests, requestPath, requestControl, waitLoopEvent, inspectLoop, closeCutRun, machineStart, restartedSince, cutUnitOf, loopEvent, finishedEvent, finishedSummary, runWaiting, sessionHolds, HELD_BY_SESSION, codeChanged, unitOutcome, judgmentItems, judgmentNotice, foreignTasks, startLoopMonitor, controlTransaction, processAlive, notificationCapability, loopDeadline, requestedLoopConfig, loopHint, loopCommand, loopContinuation, lostContinuation, objectiveBlockers, CLEAN_ENDS, LAUNCH_WAIT } from './loop-control.mjs'
import { timeBreakdown } from './loop-time.mjs'
import { parseFailure, LIMIT_KINDS, BLOCKING, OVERLOAD_RETRY_MS, LIMIT_POLL_MS, readLimits, recordLimit, limitBlocks, earliestReset, limitHint, limitTarget, routingLimits } from './provider-limits.mjs'
import { prepareSessionWorkspace } from './session-workspace.mjs'
import { finalizeIntegration, mergeIntegration, repairHold, endClosing } from './integration-run.mjs'
import { takeLanding, holdsUnlanded } from './integration-closing.mjs'
import { openIntegration } from './integration-gate.mjs'
import { mergeAgentAcceptance } from './agent-acceptance.mjs'
import { failedGateChecks, holdIntegration, releaseTaskFiles, unreachable } from './loop-integration.mjs'
import { publishSessionBranch } from './session-publish.mjs'
import { savedParts, joinParts, unitParts, heldParts, partFiles, partsText } from './task-parts.mjs'
import { openIntegrationBranch, reviewRepair, reviewRemains, checkRemains, mergeHold, heldCommit, reviewLines, REPAIR_FILE } from './integration-branch.mjs'
import { portable, publishLoopCopy, fetchLoopCopy, sawCopy, withRecord, withSnapshots } from './loop-remote.mjs'
import { hostWaits, waitOver, WAIT_POLL_MS } from './external-wait.mjs'
import { openSecretGuard } from './secret-guard.mjs'
import { delegatedReporter, reportIntegrated } from './chat-progress.mjs'
import { conversationOfEnv, underBothNames, ENV } from './env-names.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
// The owner ended the run: no repair follows on its own.
const HARD_ENDS = ['stop-after-unit', 'stop-file', 'signal']
// The report files of an older version's session: this host owns none, so they are neither its work nor in its way.
const REPORTS = 'spec/reports/', NOT_REPORTS = ['--', '.', `:(exclude)${REPORTS}`]
const present = (file) => access(file).then(() => true, () => false)
const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`
// The closing reserve is what the last gate really costs: the measured suite, one repair unit, the
// check of that repair (at most the suite again), plus the measured CI wait when code is pushed. Only before
// the gate has ever been measured does a run fall back to a share of max-hours.
export const UNMEASURED_RESERVE_SHARE = 0.2

// A failed round leaves the repair unit its commands, tests and log, and the code it failed on.
function gateEvidence(commands, round, head, plan = null) {
  const failures = round.filter((entry) => !entry.checked.ok), first = failures[0]
  if (!first) return null
  return { head, command: first.command, plan: JSON.stringify(plan ?? commands), log: first.checked.log ?? null,
    failedTests: failures.flatMap(({ checked }) => checked.failedTests ?? []).slice(0, 20), failedCommands: failures.map(({ command, index, id }) => ({ index, command, ...(id ? { id } : {}) })),
    ms: round.reduce((sum, { checked }) => sum + (Number.isFinite(checked.ms) ? checked.ms : 0), 0) }
}
export function closingReserve({ timings, commands, push = false, hours, timeoutMs, optionHours }) {
  if (optionHours !== undefined) return { ms: optionHours * 3600000, source: 'option' }
  const gates = commands.map((command) => measured(timings, timingKey('final', command)))
  if (!commands.length || gates.includes(null)) return { ms: Math.round(hours * 60 * UNMEASURED_RESERVE_SHARE) * 60000, source: 'unmeasured' }
  const gateMs = gates.reduce((sum, ms) => sum + ms, 0)
  const fixMs = measured(timings, timingKey('unit')) ?? timeoutMs
  const ciMs = push ? measured(timings, timingKey('ci')) ?? 0 : 0
  return { ms: 2 * gateMs + fixMs + ciMs, source: 'measured', gateMs, fixMs, ciMs }
}
// A unit's time limit catches a stuck session; it does not end the run. A unit cut at the limit
// (or by the output cap) hands its snapshot to a fresh unit: continue, then split, then park.
const CUT = new Set(['unit-timeout', 'output-limit'])
// A session that a termination signal ended before it gave a result: no attempt (ARCH-56). SIGINT is the owner's.
const terminated = (receipt) => receipt.signal === 'SIGTERM' && !receipt.result
// --review: which completed task units a read-only reviewer sees before the next unit. risky: those
// with a reason (loopReviewRisk); all: every one. A task's findings get at most this many fix rounds.
export const REVIEW_POLICIES = ['risky', 'all']
export const REVIEW_FIX_ROUNDS = 2
// Why a completed task unit is risky: its size, files outside its declared touches, code without a
// test change, or a decision it filed for the owner. files: [{ file, lines }] outside spec/.
export function loopReviewRisk({ files = [], touches = [], decided = false, reviewLines = 300 } = {}) {
  const lines = files.reduce((sum, entry) => sum + entry.lines, 0), names = files.map((entry) => entry.file), reasons = []
  if (lines > reviewLines) reasons.push(`${lines} changed lines (limit ${reviewLines})`)
  const outside = names.filter((file) => !overlaps([file], touches))
  if (names.length && !touches.length) reasons.push('touches not declared')
  else if (outside.length) reasons.push(`outside touches: ${outside.slice(0, 5).join(' ')}`)
  if (names.length && !names.some(isTestPath)) reasons.push('no test file changed')
  if (decided) reasons.push('autopilot decisions awaiting the owner')
  return reasons
}
// A gate repair whose recheck is still to come. again: its closing ended without a landing.
const openRepair = (repair) => Boolean(repair?.task && !repair.again && !repair.submitted)
// The recovery of a task that a run of this tag left to the next one.
const leftRecovery = (run) => ['blocked-task', 'interrupted', 'split', 'spec-gate'].includes(run?.recovery?.reason) && TASK_ID.test(run.recovery.taskId ?? '') ? run.recovery : null
// The rung for a task whose unit ended unfinished: continue from the snapshot, then split it once
// into tasks that fit a unit, then park it. A unit that a termination signal ended is no rung (ARCH-56). A split restarts the count for the narrowed task.
export const nextRung = ({ cuts, split }) => cuts <= 1 ? 'interrupted' : !split && cuts === 2 ? 'split' : 'park'
// The recovery for the unit after one that was no attempt: the one it had, with what it left. Without one its task only
// goes on, and its route is that of a first unit (cause signal). route: the one it ran on (heldRoute).
const resumed = (recovery, taskId, leftover, route) => ({ ...(recovery ?? { reason: 'interrupted', cause: 'signal', taskId }), ...(route ? { route } : {}),
  ...(leftover ? { snapshot: { ref: leftover.ref, commit: leftover.commit, base: leftover.base, files: leftover.files, fileCount: leftover.fileCount } } : {}) })
// A claim the remote did not take is tried again so often before the run ends, and the end of a session as often with
// this pause.
const PUBLISH_RETRIES = 3, END_RETRY_MS = 5000
// An explore unit runs its whole timebox, plus time to record the exit and commit.
export const EXPLORE_EXIT_MS = 30 * 60000
// Closer to the closing window than this, a new unit would only be cut: the window opens instead.
export const MIN_UNIT_MS = 10 * 60000
export const timeboxMs = (value) => {
  const match = String(value ?? '').match(/^(\d+(?:\.\d+)?)(m|h)$/)
  return match ? Number(match[1]) * (match[2] === 'h' ? 3600000 : 60000) : null
}
// The status a unit's assignment carries. A unit with a chosen task reads that task's brief: it gets
// the totals, the first few runnable/todo IDs and its own row, not every remaining row. A split or
// blocked recovery, which rewrites tasks and deps, keeps the full list.
export const UNIT_LISTED = 5
export function unitStatus(status, selected, recovery) {
  if (!selected || !status.remaining || ['split', 'blocked-task'].includes(recovery?.reason)) return status
  // taskChecks is the owner's (which checks to move to the final gate), not the unit's. Other
  // sessions, held, merged and unlanded work and the owner's inbox serve choosing a task, which the host has
  // done; the brief carries the inbox lines about this one. observe repeats the prompt's own note.
  const { remaining, runnable = [], implementation, counts, taskChecks, others, orphanDoing, unlanded, held, inbox, inboxMore, observe, integration, mergedWork, ...rest } = status
  // The unit's own task leads a cut list, so the cut never hides it.
  const cut = (ids) => (ids.includes(selected) ? [selected, ...ids.filter((id) => id !== selected)] : ids).slice(0, UNIT_LISTED)
  const { participants, ...landing } = integration ?? {}
  return { ...rest, ...(integration ? { integration: landing } : {}), counts: { ...counts, runnable: runnable.length, todo: implementation?.todo?.length ?? 0 },
    task: remaining.find((task) => task.id === selected) ?? null, runnable: cut(runnable),
    ...(implementation ? { implementation: { ...implementation, todo: cut(implementation.todo ?? []) } } : {}),
    listed: `remaining rows omitted, runnable and implementation.todo cut to ${UNIT_LISTED}, task first (totals in counts): vibe status --tag ${status.tag} --no-fetch --json lists all` }
}
// A unit's "task completed" counts only with spec-close evidence: the file archived in tasks/done
// with done@date, its STATE row gone, and no lint error the unit added (baseline: errors before it).
// Lint warnings never block (they are drift, not structure).
const SPEC_GATE_LINT = 8
// A task's later unit (a retry or repair) restates that task's checks: its definitions may change
// with the task's acceptance. Another task reusing an ID is still refused (mergeAgentAcceptance).
function unitChecks(dispatches) {
  const byTask = new Map()
  return dispatches.reduce((items, entry) => {
    const incoming = entry.result?.agentChecks ?? [], owned = byTask.get(entry.task) ?? []
    byTask.set(entry.task, [...owned, ...incoming.map((check) => check.id)])
    return mergeAgentAcceptance(items, incoming, { owned })
  }, [])
}

export async function specGate(root, id, { lint = lintSpec, baseline = [] } = {}) {
  const violations = []
  const archived = (await readdir(path.join(root, 'spec/tasks/done')).catch(() => [])).find((name) => name.startsWith(`${id}.`) && name.endsWith('.md'))
  if (!archived) violations.push(`spec/tasks/done/${id}.<slug>.md is missing (not archived)`)
  else {
    const st = quoteFields(quoteLine(await readFile(path.join(root, 'spec/tasks/done', archived), 'utf8')) ?? '').get('st')
    if (!/^done@\d{6}$/.test(st ?? '')) violations.push(`spec/tasks/done/${archived} has st:${st ?? '(none)'}, not done@<yymmdd>`)
  }
  const row = taskRow(await readFile(path.join(root, 'spec/STATE.md'), 'utf8').catch(() => ''), id)
  if (row) violations.push(`spec/STATE.md tasks row ${id} remains (st ${row.st})`)
  const known = new Set(baseline)
  const errors = (await lint({ targetRoot: root })).errors.filter((error) => !known.has(error))
  violations.push(...errors.slice(0, SPEC_GATE_LINT).map((error) => `lint: ${error}`), ...(errors.length > SPEC_GATE_LINT ? [`lint: ${errors.length - SPEC_GATE_LINT} more errors`] : []))
  return { ok: !violations.length, violations }
}
// The runs that a unit's check log holds, one JSON line each.
const checkRuns = async (directory, id) => (await readFile(path.join(directory, `${id}.checks.jsonl`), 'utf8').catch(() => '')).split('\n').flatMap((line) => { try { return line ? [JSON.parse(line)] : [] } catch { return [] } })
// The last run of each command over the units of a task. A command nobody ran again keeps its answer. Pure.
const mergeRuns = (earlier, later) => [...new Map([...earlier, ...later].map((run) => [oneSpaced(run.command), run])).values()]
// A closed task goes back to work for this session: its file leaves the archive with its evidence as
// written, and its STATE row returns as `before`, the STATE of its unit's start, has it. Returns the files.
async function reopenTaskFiles(root, id, tag, before, date) {
  const name = (await readdir(path.join(root, 'spec/tasks/done'))).find((file) => file.startsWith(`${id}.`) && file.endsWith('.md'))
  const archived = `spec/tasks/done/${name}`, file = `spec/tasks/${name}`, stateFile = 'spec/STATE.md', st = `doing@${date}.${tag}`
  const text = await readFile(path.join(root, archived), 'utf8'), state = reopenTasks(await readFile(path.join(root, stateFile), 'utf8'), before, [id])
  // A unit that only repaired the close started without the row.
  const added = () => {
    const fields = quoteFields(quoteLine(text) ?? ''), title = text.match(/^# T\d+ (.+)$/m)?.[1].replaceAll('|', '/') ?? id
    const domains = [...new Set((fields.get('ssot') ?? '-').split(/\s+/).map((ref) => ref.replace(/-\d+$/, '')))].join(' ')
    return state.replace(/(## tasks\n[\s\S]*?)(?=\n## |$)/, (section) => `${section.trimEnd()}\n| ${id} | ${title} | ${domains || '-'} | ${fields.get('dep') ?? '-'} | ${st} |\n`)
  }
  await writeFile(path.join(root, file), withSt(text, st))
  await rm(path.join(root, archived))
  await writeFile(path.join(root, stateFile), setTaskSt(state, id, st) ?? added())
  return [archived, file, stateFile]
}
// A broken close does not release another session's claim. Read both current files because a
// malformed STATE row can hide a valid file owner; a stale doing claim also needs an explicit takeover.
async function specRepairOwner(root, id, tag, status) {
  // Remote claims remain authoritative even when a malformed local close replaced its doing row.
  const remote = (status.orphanDoing ?? []).find((task) => task.id === id && task.tag !== tag)
  if (remote) return remote.tag ?? 'unknown'
  const state = await readFile(path.join(root, 'spec/STATE.md'), 'utf8')
  const names = (await readdir(path.join(root, 'spec/tasks')).catch(() => [])).filter((name) => name.startsWith(`${id}.`) && name.endsWith('.md'))
  const claims = [taskRow(state, id)?.st, ...await Promise.all(names.map(async (name) =>
    quoteFields(quoteLine(await readFile(path.join(root, 'spec/tasks', name), 'utf8')) ?? '').get('st')))]
  const claimed = claims.find((st) => st?.startsWith('doing@') && st.split('.')[1] !== tag)
  return claimed ?? (status.others ?? []).find((row) => row.tag !== tag && !row.stale && row.doing === id)?.tag ?? null
}
// The last publication, compact: a later call that published nothing keeps an earlier push.
const published = (result, previous) => result.pushed || !previous?.pushed ? { pushed: result.pushed ?? null, target: result.target ?? null, ...(result.landed ? { landed: result.landed } : {}), ...(result.reason ? { reason: result.reason } : {}) } : previous
const depIds = (dep) => String(dep ?? '').split(/[\s,]+/).filter((id) => TASK_ID.test(id))

// The planner can revise a todo, and plan-sync can bring unrelated tasks into STATE.
// Confirm the whole assignment against committed files before starting any of it.
async function requestTasks(root, before, after, assignment, created, archives) {
  const rows = (text) => tableRows(sections(text).get('tasks') ?? []).filter((row) => TASK_ID.test(row[0] ?? ''))
  const current = new Map(rows(after.state).map((row) => [row[0], depIds(row[3])]))
  const files = (await git(root, ['diff', '--name-only', '--no-renames', before.head, after.head, '--', 'spec/tasks'])).split('\n')
  const changed = new Set(files.filter((file) => path.posix.dirname(file) === 'spec/tasks').map((file) => path.posix.basename(file).split('.')[0]))
  let tasks = new Set(assignment == null ? created : assignment.trim().split(/[\s,]+/))
  const closed = created.filter(id => archives.has(id))
  if (closed.length) {
    const [id] = closed
    if (created.length !== 1 || tasks.size !== 1 || (!tasks.has(id) && !tasks.has('-')) || taskRow(before.state, id)) {
      throw new SkillPackageError('요청 단위가 직접 마감할 수 있는 태스크는 그 단위가 만든 단일 태스크뿐입니다.', closed)
    }
    return { tasks: new Set([id]), closed: id }
  }
  // Older adapters returned "-" for a single new task. A synced row cannot supply it.
  if (tasks.has('-') && tasks.size === 1 && created.length === 1) tasks = new Set(created)
  if ([...tasks].some((id) => !current.has(id) || !changed.has(id))) {
    throw new SkillPackageError('요청의 구현 태스크를 확인하지 못했습니다. 기획 단위가 만들거나 고친 태스크 ID와 커밋을 확인하세요.')
  }
  for (const id of tasks) for (const dep of current.get(id)) if (current.has(dep)) tasks.add(dep)
  return { tasks, closed: null }
}

// A cut leaves no publication receipt. plan-push can replay a commit, so compare
// the new task files on the plan branch, not the ancestry of the local commit.
async function requestPublished({ root, branch, branches, remote }, from, head, created) {
  // A half-written decision still belongs to planning even if the tasks match.
  if ((await git(root, ['status', '--porcelain', '--', 'spec/ssot'])).trim()) return false
  const names = (await git(root, ['ls-tree', '--name-only', head, 'spec/tasks/'])).split('\n')
  const files = created.map(id => names.find(file => file.startsWith(`spec/tasks/${id}.`)))
  if (files.some(file => !file)) return false
  // Only a single task can have started here. Its claim and partial results
  // change the file. Compare the last todo, including any pre-handoff edits.
  let plan = head
  if (files.length === 1) {
    plan = null
    const [file] = files
    const versions = await git(root, ['rev-list', '--first-parent', `${from}..${head}`, '--', file])
    for (const commit of versions.trim().split('\n').filter(Boolean)) {
      const text = await git(root, ['show', `${commit}:${file}`], [128])
      const status = quoteFields(quoteLine(text ?? '') ?? '').get('st')
      if (status === 'todo') { plan = commit; break }
      if (!status?.startsWith('doing@')) return false
    }
    if (!plan) return false
  }
  // With plan disabled, plan-push succeeds locally. The committed plan is sufficient.
  if (!branches.plan) return true
  // plan-push updates the local branch when the remote has no plan branch.
  // The current branch follows every local commit and cannot witness a push.
  const tracking = remote && `refs/remotes/${remote}/${branches.plan}`
  const useRemote = tracking && await exists(root, tracking)
  if (!useRemote && branches.plan === branch) return false
  const ref = useRemote ? tracking : `refs/heads/${branches.plan}`
  return await git(root, ['diff', '--quiet', ref, plan, '--', ...files], [1, 128]) !== null
}

// The tasks that a unit working from `from` up to `to` made (ARCH-53): a commit of its own added the file. Its own are
// those of unitParts and those the reflog says were committed in this checkout: a planning commit that the unit published
// is on the plan branch too. What a merge or a plan-sync brought is neither.
async function madeTasks(context, from, to, archives) {
  const { root } = context
  const list = async (args) => (await git(root, args, [128]) ?? '').split('\n').filter(Boolean)
  const files = async (commit) => (await list(['ls-tree', '-r', '--name-only', commit, '--', 'spec/tasks'])).map((file) => path.posix.basename(file)).filter((name) => TASK_ID.test(name.split('.')[0]))
  const adding = await list(['rev-list', '--full-history', '--no-merges', `${from}..${to}`, '--', 'spec/tasks'])
  if (!adding.length) return []
  // plan-apply publishes its commit with update-ref, which has its own reflog message.
  // A rebase records the replayed commits as pick or continue. Its start points at someone else's plan.
  const localCommit = /^\S+ (?:commit\b|gusta plan-apply$|rebase \((?:pick|continue)\):)/
  const own = new Set((await list(['log', '-g', '--format=%H %gs', 'HEAD'])).filter(line => localCommit.test(line)).map(line => line.split(' ')[0]))
  for (const { base, head } of await unitParts(context, from, to)) for (const commit of await list(['rev-list', `${base}..${head}`])) own.add(commit)
  // A number the unit gave up again can be a task of others by now: the file it wrote is still there.
  const left = new Set(await files(to)), made = new Set()
  for (const commit of adding.filter((each) => own.has(each))) {
    if (archives) {
      const added = await list(['diff', '--no-renames', '--diff-filter=A', '--name-only', `${commit}^`, commit, '--', 'spec/tasks/done'])
      for (const file of added) if (left.has(path.posix.basename(file))) archives.add(path.posix.basename(file).split('.')[0])
    }
    const before = new Set((await files(`${commit}^`)).map((name) => name.split('.')[0]))
    for (const name of await files(commit)) if (left.has(name) && !before.has(name.split('.')[0])) made.add(name.split('.')[0])
  }
  return [...made]
}

const positive = (value, fallback, label, integer = false) => {
  const n = Number(value ?? fallback)
  if (!Number.isFinite(n) || n <= 0 || (integer && !Number.isSafeInteger(n))) throw new SkillPackageError(`${label}: 양수가 필요합니다.`)
  return n
}

// One adapter invocation is one new provider process. Logs and session IDs are
// persisted before parsing a result; retries never resume a previous context. The built-in adapter
// runs the job's route (tool·model·effort the host chose for this unit); a command adapter gets
// the route inside the job only.
export async function executeVibeUnit(options, job, directory, limits = {}) {
  const id = limits.dispatch ?? randomUUID(), logPath = path.join(directory, `${id}.log`), sessionFile = path.join(directory, `${id}.session`), checkLog = path.join(directory, `${id}.checks.jsonl`), wrappedFile = path.join(directory, `${id}.wrapped`), signalFile = path.join(directory, `${id}.signal`)
  let config
  const route = job.route ?? { tool: options.provider, model: options.model ?? null, effort: options.effort ?? null }
  if (!options.adapter) {
    if (!AGENT_TOOLS.includes(route.tool)) throw new SkillPackageError('단위의 실행 도구(route.tool)가 없습니다.')
    config = { command: process.execPath, args: adapterArgs(route.tool, route, await providerFlags(route.tool, { env: { ...process.env, ...options.env } })) }
  }
  else {
    const file = path.resolve(options.adapter)
    config = JSON.parse(await readFile(file, 'utf8'))
    if (!config?.command || !Array.isArray(config.args) || config.args.some((value) => typeof value !== 'string')) throw new SkillPackageError('adapter에는 command와 문자열 args 배열이 필요합니다.')
    if (config.command.includes('/') && !path.isAbsolute(config.command)) config.command = path.resolve(path.dirname(file), config.command)
  }
  // What the adapter reads, measured before it starts: a large brief goes paged; one that does not
  // fit even then runs no model and costs no attempt (the loop parks its task).
  const sent = adapterInput({ ...job, sessionFile, signalFile })
  if (sent.input === null) return { dispatch: id, exitCode: 1, stopped: null, error: sent.error, result: null, usage: null, checks: { runs: 0, cached: 0, ms: 0 }, session: null, log: null, inputTooLarge: sent.tooLarge, refusal: sent.refusal }
  // Append mode: host and adapter write to one file description without overwriting each other.
  const log = await open(logPath, 'a', 0o600)
  await writeFile(path.join(directory, `${id}.job.json`), JSON.stringify(sent.job, null, 2))
  let output = '', forced, stopped = null, told = null, writing = Promise.resolve()
  // The unit log follows the session live: the adapter's stderr (provider events) goes straight to
  // the file and its stdout is appended in arrival order, not at the end.
  const append = (chunk) => { writing = writing.then(() => log.write(chunk)).catch(() => {}) }
  try {
    return await new Promise((resolve) => {
      const child = spawn(config.command, config.args, { cwd: job.workspace, env: { ...process.env, ...options.env,
        GUSTA_VIBE_UNIT: '1', GUSTA_VIBE_TAG: options.tag, GUSTA_CHAT_TASK: job.taskId ?? job.brief?.taskId, GUSTA_DIFF_BASE: job.diffBase, GUSTA_TIER: 'task', GUSTA_CHECK_LOG: checkLog, [COMMAND_ADAPTER_ENV]: options.adapter ? wrappedFile : undefined },
        detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', log.fd] })
      const kill = (signal) => { try { process.platform === 'win32' ? child.kill(signal) : process.kill(-child.pid, signal) } catch {} }
      const stop = (reason) => { stopped ??= reason; kill('SIGTERM'); forced ??= setTimeout(() => kill('SIGKILL'), 2000) }
      const signal = (name) => { if (!stopped || stopped === 'signal') told ??= name; stop('signal') }
      process.on('SIGINT', signal); process.on('SIGTERM', signal)
      const abort = () => stop(limits.signal?.reason ?? 'stopped')
      limits.signal?.addEventListener('abort', abort, { once: true })
      if (limits.signal?.aborted) abort()
      const timeout = setTimeout(() => stop('unit-timeout'), limits.timeoutMs ?? 3600000)
      let checking = false
      const timer = setInterval(async () => {
        if (checking) return
        checking = true
        try {
          if (await present(limits.stopFile)) stop('stop-file')
          if (Date.now() >= limits.deadline) stop('max-hours')
        } catch { /* checkpoint errors do not discard the unit */ }
        finally { checking = false }
      }, 1000)
      const finish = async (code, error, by = null) => {
        if (stopped) kill('SIGKILL')
        clearInterval(timer); clearTimeout(timeout); clearTimeout(forced)
        process.off('SIGINT', signal); process.off('SIGTERM', signal)
        limits.signal?.removeEventListener('abort', abort)
        let result = null, usage = null
        if (code === 0 && !stopped) {
          try {
            const parsed = JSON.parse(output.trim().split('\n').at(-1)); usage = compactUsage(parsed.usage)
            // A command adapter's blocked with no outside dependency cannot be sent back: it is unfinished work.
            try { result = validateAgentResult(job.role === 'reviewer' ? 'reviewer' : 'unit', parsed) } catch (rejected) {
              if (!rejected.work) throw rejected
              result = { ...validateAgentResult('unit', { ...parsed, outcome: 'continue' }), repaired: rejected.message }
            }
            // What the adapter repaired or converted stays visible in the receipt.
            if (Array.isArray(parsed.agentCheckIssues) && parsed.agentCheckIssues.length) result.agentCheckIssues = parsed.agentCheckIssues
            if (typeof parsed.repaired === 'string') result.repaired = parsed.repaired
          }
          catch (parseError) { error = parseError.message }
        }
        const session = await readFile(sessionFile, 'utf8').catch(() => null)
        // The signal the host got, else the one that ended the session or its adapter while the host lives on.
        const ended = result || (stopped && stopped !== 'signal') ? null : told ?? (stopped ? null : (await readFile(signalFile, 'utf8').catch(() => '')).trim() || terminatedBy({ code, signal: by }))
        const ran = await checkRuns(directory, id)
        // task: the unit's task-tier runs per command (cache hits ran nothing), for the slow-check line.
        const task = taskCheckRows(ran.filter((entry) => entry.tier === 'task' && !entry.cached && typeof entry.command === 'string').map((entry) => ({ command: entry.command, ms: Number(entry.ms) || 0 })))
        // last: how the last of those runs ended per command, a cache hit included.
        const last = lastTaskRuns(ran)
        const checks = { runs: ran.length, cached: ran.filter((entry) => entry.cached).length, ms: ran.reduce((total, entry) => total + (Number(entry.ms) || 0), 0), ...(task.length ? { task } : {}), ...(last.length ? { last } : {}) }
        // A usage or rate limit, an overload or a sign-in failure the adapter classified (its last stdout line).
        const failure = code !== 0 && !stopped ? parseFailure(output) : null
        // The command adapter only handed the job to the built-in one, which refused before any model ran.
        const wrapped = code !== 0 && options.adapter ? await readFile(wrappedFile, 'utf8').catch(() => null) : null
        resolve({ dispatch: id, ...(route.account ? { account: route.account } : {}), exitCode: code, stopped, ...(ended ? { signal: ended } : {}), error: error ?? wrapped ?? (failure ? `${failure.kind}: ${failure.message}` : null), result, usage, checks, session: session?.trim() ?? null, log: logPath, ...(failure ? { failure } : {}), ...(wrapped ? { wrapped } : {}), ...(sent.paged ? { paged: sent.paged } : {}) })
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        if (stopped === 'output-limit') return
        if (output.length + chunk.length > 1024 * 1024) { stop('output-limit'); return }
        append(chunk)
        output += chunk
      })
      child.on('error', (error) => finish(127, error.message))
      child.on('close', (code, by) => finish(code ?? 1, undefined, by))
      child.stdin.on('error', () => {})
      child.stdin.end(sent.input)
    })
  } finally {
    await writing
    await log.close()
  }
}

export async function vibeLoop(options = {}, injected = {}) {
  if (!SESSION_TAG.test(options.tag ?? '')) throw new SkillPackageError('--tag에는 영숫자 2-8자가 필요합니다.')
  // A wait is a read like --status: no session workspace, design check or agents needed.
  const control = ['stop', 'stopAfterUnit', 'configure', 'status', 'recoverMetadata', 'waitEvent'].filter((name) => options[name])
  if (control.length > 1) throw new SkillPackageError('loop 제어 동작은 하나만 지정하세요.')
  if (control.length && (options.dryRun || options.detach)) throw new SkillPackageError('실행 중 제어에는 --dry-run 또는 --detach를 함께 쓰지 않습니다.')
  // Without --provider the CLI routes each unit by its task's run: within SETTINGS agents; an explicit
  // --provider/--model/--effort pins the whole run (a person's choice, never the skill's). --prefer is the
  // coordinator's choice for every unit of the run, which raises its score, and never for a reviewer. --kind is the kind of
  // work of the units whose task names none.
  let prefer = options.prefer, preferred = preferencesOf(options), kind = workKindOf(options)
  if (options.provider !== undefined && !AGENT_TOOLS.includes(options.provider)) throw new SkillPackageError(`--provider는 ${AGENT_TOOLS.join(', ')} 중 하나입니다.`)
  if (options.model !== undefined && options.provider === undefined) throw new SkillPackageError('--model은 --provider와 함께 지정하세요.')
  if (options.effort !== undefined && !EFFORTS.includes(options.effort)) throw new SkillPackageError(`--effort는 ${EFFORTS.join('|')} 중 하나입니다.`)
  if (options.reviewerEffort !== undefined && !EFFORTS.includes(options.reviewerEffort)) throw new SkillPackageError(`--reviewer-effort는 ${EFFORTS.join('|')} 중 하나입니다.`)
  if (options.permissionMode !== undefined && !SETTINGS['permission-mode'].accepts(options.permissionMode)) throw new SkillPackageError('--permission-mode는 bypass 또는 acceptEdits입니다.')
  if (options.notifyCommand !== undefined && (typeof options.notifyCommand !== 'string' || !options.notifyCommand.trim())) throw new SkillPackageError('--notify-command에는 실행 가능한 명령이 필요합니다.')
  if (options.review !== undefined && !REVIEW_POLICIES.includes(options.review)) throw new SkillPackageError(`--review는 ${REVIEW_POLICIES.join('|')}입니다.`)
  if (options.reviewerProvider !== undefined && !AGENT_TOOLS.includes(options.reviewerProvider)) throw new SkillPackageError(`--reviewer-provider는 ${AGENT_TOOLS.join('|')}입니다.`)
  if ((options.reviewerProvider !== undefined || options.reviewerModel !== undefined || options.reviewerEffort !== undefined) && options.review === undefined) throw new SkillPackageError('--reviewer-provider·--reviewer-model·--reviewer-effort는 --review와 함께 씁니다.')
  const maxUnits = positive(options.maxUnits, 100, 'max-units', true)
  let hours = positive(options.maxHours, 8, 'max-hours')
  const batchSize = positive(options.batchSize, 3, 'batch-size', true), timeoutMs = positive(options.timeoutMs, 3600000, 'timeout-ms')
  let optionHours = options.finalReserveHours === undefined ? undefined : Number(options.finalReserveHours)
  const scopeIds = options.tasks === undefined ? null : approvedTasks(Array.isArray(options.tasks) ? options.tasks : String(options.tasks).replaceAll(',', ' '))
  // The request unit can also finish its one ready task (gusta-start request.md).
  // The run's scope is the tasks that unit created or updated and their unfinished dependencies.
  const requestText = options.requestFile ? (await readFile(path.resolve(options.requestFile), 'utf8')).trim() : null
  if (requestText !== null && !requestText) throw new SkillPackageError('--request-file이 비어 있습니다.')
  if (requestText && scopeIds) throw new SkillPackageError('--request-file과 --tasks는 함께 쓰지 않습니다. 요청이 만든 태스크가 범위입니다.')
  const requestDigest = requestText ? createHash('sha256').update(requestText).digest('hex').slice(0, 16) : null
  // What the caller asked for, as typed: the receipt's rerun line and the dry-run's launch repeat it.
  const asked = options
  // Other commands take a `kind` of their own from the options they are handed.
  const { kind: namedKind, ...others } = options
  options = others
  let sessionWorkspace = null
  if (!control.length && !options.dryRun) {
    if (await designOf(await inspectWorkspace(options))) throw new SkillPackageError('이 checkout은 디자인 중입니다. 디자인을 마친 뒤 별도 세션을 시작하세요.')
    sessionWorkspace = await (injected.prepareWorkspace ?? prepareSessionWorkspace)({ ...options, kind: 'start' })
    options = { ...options, targetRoot: sessionWorkspace.root }
  }
  const context = await vibeSession(options), root = context.root
  // Units are headless: SETTINGS permission-mode (default bypass) unless this run names one.
  const mode = control.length ? null : await permissionMode(options, root)
  const settings = control.length ? null : context.settings.values
  const mcp = settings?.['headless-mcp'] ?? null
  // The tools units may run and when one yields to the next: the resolved SETTINGS agents policy.
  const policy = settings ? policyFromSettings(context.settings.settings) : null
  const models = settings ? modelsFromSettings(context.settings.settings) : {}
  // The effort the owner set per role (agents-efforts): every route of this run takes it below a pin.
  const efforts = settings ? effortsFromSettings(context.settings.settings) : {}
  const initialMode = workModeFromSettings(context.settings.settings, options.workMode)
  let workMode = initialMode
  const raisesRoute = (recovery) => {
    if (!recovery || recovery.cause === 'signal') return false
    if (recovery.reason === 'request') return recovery.cause === 'failed'
    return recovery.cause !== 'continue' || workMode === 'auto'
  }
  const minPace = settings ? minPaceFromSettings(context.settings.settings) : null
  const directory = path.join(context.runtime, 'loops', options.tag), stopFile = path.join(directory, 'STOP'), manifest = path.join(directory, 'loop.json')
  const lock = path.join(context.workspace.git.gitDir, 'gusta-vibe-loop.lock')
  const deps = { status: vibeStatus, preflight: vibePreflight, execute: executeVibeUnit, sync: vibeSync, syncLand, merge: mergeIntegration, claim: vibeClaim, hold: vibeClaim, beat: vibeBeat, inbox: vibeInbox, view: coordView, push: vibePush, integration: finalizeIntegration, ci: vibeCIWait, check: runVibeCheck, compare: compareTaskChecks, checkpoint: vibeCheckpoint, prune: vibePrune, lint: lintSpec, closeIssues: specCloseIssues, now: Date.now, monitor: startLoopMonitor, fault: async () => {},
    sleep: interruptibleSleep, bootedAt: machineStart, finishUsageRun, readLimits,
    publishSession: publishSessionBranch, publishCopy: publishLoopCopy, fetchCopy: fetchLoopCopy, waitOver, secrets: openSecretGuard, reserve: reserveTaskIds,
    pauseIntegration: async (context, tag, reason = 'external-wait') => (await openIntegration(context)).close({ tag, reason }),
    catalog: () => agentCatalog({ targetRoot: root, env: { ...process.env, ...options.env } }, { agents: policy.tools.join(',') }), ranking: readRanking, ...injected }
  // What each installed tool can run, read once per run (no model call). Under the default policy, a command
  // adapter in auto without a preference or a kind of work needs none while SETTINGS names no tool by difficulty or with a model. With no
  // model chosen there, a run that names its tool (--provider) takes the task's run: as written and, for a tool not
  // at its own setting, reads it for a unit without one and for a reviewer (routeNamed).
  // A wait for a usage limit reads it again (a login or an update may have changed it meanwhile). The ranking of the models
  // per kind is read beside it.
  let catalogRead = null, rankingRead = null
  const plainPolicy = () => policy.source === 'default' && !namesModel(models)
  const allOwn = Object.values(models).every((choice) => choice === OWN)
  const loadCatalog = () => catalogRead ??= Promise.resolve(options.adapter && workMode === 'auto' && plainPolicy() && allOwn && !preferred.length && !kind ? null : deps.catalog())
  const loadRanking = () => rankingRead ??= Promise.resolve(deps.ranking())
  const routeUnit = async (asked) => {
    const request = { ...asked, mode: workMode, efforts, minPace, ranking: await loadRanking() }
    return options.provider && !options.adapter && !accounts().length && plainPolicy() ? routeNamed(request, loadCatalog) : routeAgent({ ...request, catalog: await loadCatalog() })
  }
  const explicit = { tool: options.provider ?? null, model: options.model ?? null, effort: options.effort ?? null }
  const rowOf = (status, id) => (status.remaining ?? []).find((task) => task.id === id)
  const runOf = (status, id) => rowOf(status, id)?.run ?? null
  // The kind of a unit's work: plan for a planning unit, else that of its task, else --kind. null = the default of the role.
  // A unit that repairs a wrong document (spec-gate) starts whatever its task names.
  const kindFor = (status, id, recovering = null) => {
    if (PLANNING_RECOVERY.includes(recovering?.reason)) return 'plan'
    const own = rowOf(status, id)?.kind
    return (recovering?.reason === 'spec-gate' && !TASK_KINDS.includes(own) ? null : taskKindOf(id, own)) ?? kind
  }
  // The scores of a route, none beside a pinned tool: that one is not scored against others.
  const scoresOf = (routed) => explicit.tool ? [] : scoreRows(routed)
  const tellScores = async (label, routed, rows) => {
    if (rows.length) process.stderr.write([`[vibe loop] ${label} · kind ${routed.kind}`, ...scoreLines(rows, { ranked: Boolean(await loadRanking()) })].join('\n  ') + '\n')
  }
  // What no unit may run on now: the clone's usage and rate limits (limits.json, every worktree and
  // loop sees them; a passed reset frees them) and the tools that failed sign-in in this run.
  const signedOut = []
  // What a session showed about the sign-in it ran on. A command adapter does not say which account it used.
  const tellSignIn = async ({ exitCode, stopped, failure }, route, startedAt) => {
    const target = { root, env: { ...process.env, ...options.env }, call: deps.callLocal }
    if (failure?.kind === 'auth') await announceSignIn({ tool: failure.tool || route?.tool, account: route?.account ?? failure.account }, target)
    else if (exitCode === 0 && !stopped && !options.adapter) await announceSignedIn({ tool: route.tool, account: route.account, startedAt }, target)
  }
  // One read of limits.json: what holds now, how much of each tool's usage is spent and each account's pace.
  const limitsNow = async () => {
    const store = await deps.readLimits(context.runtime), now = deps.now()
    // The CLI entry hands in the day check of the daily usage read. It starts at most one detached read and is not waited for.
    await deps.dailyRead?.({ runtime: context.runtime, store, now, cwd: root, env: { ...process.env, ...options.env } })
    return routingLimits(store, policy.tools, now)
  }
  const heldLimits = async () => (await limitsNow()).held
  const routeFor = async (status, id, recovering = false, { limits = null, extra = [], recommended = runOf(status, id), work = kind, keep = null } = {}) => {
    const { held, ...figures } = limits ?? await limitsNow()
    // Planning has no task ID. Its failed route lives in the request recovery instead.
    const avoid = recovering && !id && keep ? [keep] : stalled.get(id) ?? []
    const routed = await routeUnit({ role: 'worker', kind: work, recommended, preferred, recovery: recovering, policy, ...figures, models, explicit,
      blocked: [...limitBlocks(held), ...(limits ? [] : signedOut), ...extra], avoid })
    // A failed request supplies a floor, never a route to restore. A new mode also supersedes a cut unit's route.
    if (options.workMode !== undefined && workMode !== (previous?.workMode ?? 'auto')) return routed
    return keep && !avoid.some((route) => runLabel(route) === runLabel(keep)) ? keepRoute(routed, keep, prefer) : routed
  }
  // The line that starts this run again. loopCommand does not know --prefer, --kind or --work-mode, and a parsed preference holds no quote.
  const loopLine = (overrides) => `${loopCommand(asked, overrides)}${preferred.length ? ` --prefer '${preferred.map(runLabel).join(',')}'` : ''}${kind ? ` --kind ${kind}` : ''}${options.workMode !== undefined ? ` --work-mode ${options.workMode}` : ''}`
  const stateFile = path.join(root, 'spec/STATE.md')
  // The owner's inbox as this clone has it now (nothing is fetched): the coordination branch's
  // lines, plus the section a STATE that has not moved it still carries. Nothing here is in the tree.
  const coordNow = async () => deps.view({ ...context, state: await readFile(stateFile, 'utf8').catch(() => null) }, { fetch: false })
  // cfg.lang, the language of the lines this host writes.
  const ownerLang = async () => cfgOf(await readFile(stateFile, 'utf8').catch(() => '')).get('lang')
  const missing = reviewLines({ root, tag: options.tag, inbox: deps.inbox, view: coordNow, lang: ownerLang })
  let previous = await readJSON(manifest)
  // Per task, the routes whose units ended it unfinished with nothing to show (no commit, no newly
  // checked acceptance): its next unit runs elsewhere. A restart of the same tag keeps them.
  const stalledOf = (run) => Object.entries(run?.stalled ?? {}).filter(([id, routes]) => TASK_ID.test(id) && Array.isArray(routes) && routes.every((route) => typeof route?.tool === 'string'))
  const stalled = new Map(stalledOf(previous))
  const escalations = new Map()
  if (control.length && previous?.cwd !== root && context.workspace.git.worktrees.some((entry) => entry.path === previous?.cwd)) {
    const holder = await inspectWorkspace({ targetRoot: previous.cwd })
    const owner = await readJSON(path.join(holder.git.gitDir, 'gusta-session.json'))
    if (owner?.tag === options.tag && owner.sourceRoot === root && owner.root === holder.git.root && owner.branch === holder.git.branch) return vibeLoop({ ...options, targetRoot: previous.cwd }, injected)
  }
  if (previous && previous.cwd !== root) throw new SkillPackageError('이 tag는 다른 checkout 소유입니다.', [previous.cwd])
  if (options.stop) { await bindLoopDirectory(directory, root); await writeFile(stopFile, 'stop\n'); return { schemaVersion: 1, ok: true, stopFile, action: 'cancel' } }
  if (options.waitEvent) return waitLoopEvent(directory, root, options, { bootedAt: deps.bootedAt() })
  if (options.status || options.configure || options.stopAfterUnit) return requestControl(directory, root, options, { bootedAt: deps.bootedAt() })
  if (options.recoverMetadata) {
    const owner = { pid: process.pid, host: os.hostname(), tag: options.tag, runId: randomUUID() }
    await acquireLoop(lock, owner, { bootedAt: deps.bootedAt() })
    try {
      const state = await inspectLoop(directory, root, { bootedAt: deps.bootedAt() })
      if (state.running) throw new SkillPackageError('실행 중인 loop의 메타데이터는 복구하지 않습니다.')
      try {
        // A review the host left open holds the merge from here on, also for a session that merges without a loop.
        for (const [id, open] of Object.entries(state.openReviews ?? {})) if (!open.lined) { await missing.add(id, open); open.lined = true }
        // A cut unit goes along with the checks it ran, whose log stays on this device.
        const cut = cutUnitOf(state)
        if (cut) state.openUnit = { runs: lastTaskRuns(await checkRuns(directory, cut.dispatch)), ...cut }
        // Only the session's row is released: no unit starts, nothing lands, no task row or STOP changes.
        await deps.beat({ targetRoot: root, tag: options.tag, end: true })
        const result = { ok: true, recovered: true, runId: state.runId, implementationRestarted: false }
        // Like a closing: the host that died published nothing after its last unit, so the committed work,
        // the kept snapshots and the ladder go to the remote now, where another device can go on.
        let sessionBranch = null
        if (deps.integration) {
          const branch = state.secretLeak ? { pushed: false, reason: 'secret-leak' } : await deps.publishSession(context).catch((caught) => ({ pushed: false, reason: 'push-failed', error: caught.message }))
          const sent = (await withRecord(context, branch, { tag: options.tag, record: portable(state, context.branch), publish: deps.publishCopy })).receipt
          const failed = [sent, sent.record].some((part) => part?.reason === 'push-failed')
          sessionBranch = { ...sent, at: new Date().toISOString(), ...(failed ? { nextAction: `From the session worktree, check remote access and retry with vibe session publish --tag ${options.tag}` } : {}) }
        }
        await controlTransaction(path.join(directory, 'state'), () => atomicJSON(manifest, { ...state, running: false, ...(state.health === 'host-lost' ? { status: 'failed', reason: 'host-lost', error: state.error ?? 'loop host exited without finalization' } : {}), ...(sessionBranch ? { sessionBranch } : {}), metadataRecoveredAt: new Date().toISOString(), recoveredErrors: state.operationalErrors, operationalErrors: [] }))
        const terminal = path.join(directory, 'terminal.json')
        if ((await readJSON(terminal))?.runId === state.runId) await rm(terminal, { force: true })
        await loopEvent(directory, state, 'metadata-recovered', sessionBranch ? { sessionBranch: { pushed: sessionBranch.pushed, reason: sessionBranch.reason ?? null, record: sessionBranch.record?.pushed ?? null } } : {})
        return { ...result, ...(sessionBranch ? { sessionBranch } : {}) }
      } catch (caught) {
        await loopEvent(directory, state, 'metadata-error', { error: caught.message })
        throw caught
      }
    } finally { await releaseLoop(lock, owner.runId) }
  }
  // The work copy leaves after every unit unless --no-push-each-unit says only when the run stops. Without
  // the shared gate there is no work copy: the option then publishes land per unit, only when asked.
  const eachUnit = Boolean(deps.integration)
  const start = deps.now()
  let deadline = options.deadline === undefined ? start + hours * 3600000 : loopDeadline(options.deadline)
  hours = (deadline - start) / 3600000
  if (hours <= 0) throw new SkillPackageError('--deadline은 미래여야 합니다.')
  if (optionHours !== undefined && (!Number.isFinite(optionHours) || optionHours < 0 || optionHours >= hours)) throw new SkillPackageError('final-reserve-hours: 0 이상 실행 시간 미만이 필요합니다.')
  const state = await deps.status({ ...options, tag: options.tag }, options.dryRun ? { previewSession: context } : undefined)
  let plannedBefore = requestDigest && previous?.request?.digest === requestDigest && previous.request.planned
  let selectedIds = requestText ? (plannedBefore ? previous.scope ?? [] : []) : scopeIds
  // --tasks: the run works only these tasks (and what it creates for them). Checked up front, so an
  // unattended night never waits on a prerequisite nobody is going to finish. One that another session holds is
  // being finished: the run waits for it (sessionHolds).
  const initialIds = new Set((state.remaining ?? []).map((task) => task.id))
  // The tasks this run made: its units (madeTasks) and this host. A unit that a restart cut had no host left to note them.
  const madeByCut = async ({ openUnit } = {}) => openUnit?.head ? madeTasks(context, openUnit.start ?? openUnit.head, 'HEAD') : []
  const made = new Set(await madeByCut(previous ?? {}))
  if (scopeIds) {
    const done = new Set((await readdir(path.join(root, 'spec/tasks/done')).catch(() => [])).map((name) => name.split('.')[0]))
    const rows = new Map((state.remaining ?? []).map((task) => [task.id, task]))
    const missing = scopeIds.filter((id) => !rows.has(id) && !done.has(id))
    if (missing.length) throw new SkillPackageError('--tasks: STATE tasks와 tasks/done에 없는 태스크입니다.', missing)
    const elsewhere = new Set((state.held ?? []).filter(({ reason }) => HELD_BY_SESSION.includes(reason)).map(({ id }) => id))
    const outside = scopeIds.flatMap((id) => depIds(rows.get(id)?.dep).filter((dep) => !scopeIds.includes(dep) && !done.has(dep) && !elsewhere.has(dep) && !made.has(dep)).map((dep) => `${id} → ${dep}`))
    if (outside.length) throw new SkillPackageError('--tasks: 범위 밖 선행 태스크가 끝나지 않았습니다. 범위에 넣거나 먼저 끝내세요.', outside)
  }
  const inboxNow = async () => inboxEntries((await coordNow()).doc.inbox)
  const heldNow = async () => heldEntries((await coordNow()).doc)
  // A line this host writes by itself, in the owner's language: `line` names its subject, why and result (cliLine).
  const addLine = async (line, kind, ref, detail, extra = {}) => deps.inbox({ targetRoot: root, step: 'add', tag: options.tag, kind, ...(ref.length ? { ref } : {}), ...cliLine(line, await ownerLang(), detail), ...extra })
  const here = hostName()
  // Whether this run goes on with what the last run of its tag left open: the same request before it is planned, or
  // a task that this run can come to. It cannot come to one that another session holds, that the owner has to free,
  // or that waits on work which only another host can check.
  const goesOn = async (status) => {
    if (requestDigest && !plannedBefore) return previous.request?.digest === requestDigest
    // What it put first for its next unit: a repair made at its close is not among its open tasks yet.
    const queued = [previous.priorityTask, leftRecovery(previous)?.taskId, openRepair(previous.gate?.repair) ? previous.gate.repair.task : null]
    const open = new Set([...(previous.openTasks ?? []), ...queued]), { doc } = await coordNow(), checked = new Set(hostWaits(inboxEntries(doc.inbox), here).map(({ line }) => line))
    const held = new Set([...(status.held ?? []).map(({ id }) => id), ...heldEntries(doc).filter(({ line }) => !checked.has(line)).flatMap(({ refs }) => refs)])
    return (status.remaining ?? []).some(({ id }) => open.has(id) && !held.has(id) && (!selectedIds || selectedIds.includes(id)))
  }
  // Such a run keeps the preference and the kind of work. One of its own, or a tool or a model of its own, stands over it.
  const keepChoices = async (status) => {
    const on = Boolean(previous?.prefer || previous?.kind || previous?.workMode) && await goesOn(status)
    workMode = on && options.workMode === undefined && previous.workMode ? workModeFromSettings([], previous.workMode) : initialMode
    if (['provider', 'model'].some((key) => options[key] !== undefined)) return
    // One that this version cannot read is left out: neither stops a run.
    if (options.prefer === undefined) {
      const last = prefer
      prefer = on && previous.prefer ? previous.prefer : undefined
      try { preferred = preferencesOf({ prefer }) } catch { prefer = undefined; preferred = [] }
      if (prefer && prefer !== last) process.stderr.write(`[vibe loop] 이전 실행의 --prefer ${prefer}를 이어 씁니다. 다른 조합으로 돌리려면 --prefer나 --provider를 지정하세요.\n`)
    }
    if (namedKind === undefined) {
      const last = kind
      kind = on && TASK_KINDS.includes(previous.kind) ? previous.kind : null
      if (kind && kind !== last) process.stderr.write(`[vibe loop] 이전 실행의 --kind ${kind}를 이어 씁니다. 다른 종류면 --kind를 지정하세요.\n`)
    }
  }
  await keepChoices(state)
  let verify = await readVerification(root)
  let requiredVerificationTiers = Boolean(previous?.requiredVerificationTiers || previous?.verify?.declared || previous?.verify?.partial || verify.declared || verify.partial)
  const selectBatch = (verify) => {
    if (options.verify === undefined && requiredVerificationTiers && !verify.declared) throw new SkillPackageError('ARCH 검증 단계가 불완전합니다. task·batch·CI 단계를 고치거나 --verify를 명시하세요.')
    const commands = options.verify ?? verify.batch
    if (!Array.isArray(commands) || commands.some((command) => typeof command !== 'string' || !command.trim())) throw new SkillPackageError('--verify에는 실행 가능한 명령이 필요합니다.')
    return [...commands]
  }
  let batchVerify = selectBatch(verify)
  const batchPlan = () => options.verify === undefined ? verify.plan : null
  const batchDefinition = () => batchPlan()?.checks.filter((check) => check.tier === 'batch') ?? null
  const batchIdentity = () => JSON.stringify(batchDefinition() ?? batchVerify)
  const batchInputs = async () => {
    const planned = batchPlan()
    if (!planned) return null
    const inputs = []
    for (const check of batchDefinition()) {
      const fingerprint = await fingerprintVerificationCheck(root, planned, check, { scope: {}, env: {} })
      inputs.push({ id: check.id, definition: fingerprint.definitionFingerprint, input: fingerprint.inputFingerprint })
    }
    return JSON.stringify({ source: planned.source, checks: inputs })
  }
  const refreshVerification = async () => {
    verify = await readVerification(root)
    requiredVerificationTiers ||= verify.declared || verify.partial
    batchVerify = selectBatch(verify)
  }
  // The tail of a timed run belongs to the closing gate (full suites, push, CI): no new work
  // starts inside it, so implementation time never eats the verification.
  const estimateReserve = async () => closingReserve({ timings: await readTimings(context.runtime), commands: batchVerify, push: Boolean(context.target), hours, timeoutMs, optionHours })
  let reserve = await estimateReserve()
  // A rerun for a queued repair is inside the closing already: only that repair and its check are left.
  if (reserve.ms >= hours * 3600000 && !openRepair(previous?.gate?.repair)) throw new SkillPackageError(`마감 관문 실측(전체 검증 1회+수리 1회와 재검사+CI)이 ${(reserve.ms / 3600000).toFixed(2)}시간이라 max-hours 안에 구현 시간이 없습니다. --max-hours를 늘리거나 --final-reserve-hours를 지정하세요.`)
  const plan = { schemaVersion: 1, controlVersion: 1, tag: options.tag, workMode, provider: options.provider ?? (options.adapter ? 'command' : 'route'), agents: policy?.tools ?? null, ...(options.effort ? { effort: options.effort } : {}), ...(prefer ? { prefer } : {}), ...(kind ? { kind } : {}), permissionMode: mode, headlessMcp: mcp, ...(options.review ? { review: { policy: options.review, ...(options.reviewerProvider ? { provider: options.reviewerProvider } : {}), ...(options.reviewerEffort ? { effort: options.reviewerEffort } : {}) } } : {}),
    cwd: root, concurrency: state.concurrency, route: state.route, limits: { maxUnits, maxHours: hours, batchSize, timeoutMs, exploreExitMs: EXPLORE_EXIT_MS }, scope: scopeIds, reserve, verify, batchVerify, requiredVerificationTiers,
    deadline: new Date(deadline).toISOString(), workDeadline: new Date(deadline - reserve.ms).toISOString(), notification: notificationCapability(directory, options.notifyCommand),
    directory, stopFile, manifest, freshSessionPerUnit: true, pushEachUnit: options.pushEachUnit ?? eachUnit, notifyCommand: options.notifyCommand ?? null }
  // The next unit of these recovers its task: what the last run left, a queued repair and a blocked task.
  const recoveryOf = (id) => {
    const left = leftRecovery(previous)
    if (left?.taskId === id) return left
    return openRepair(previous?.gate?.repair) && previous.gate.repair.task === id ? { reason: 'gate' } : (state.implementation?.blocked ?? []).includes(id) ? { reason: 'blocked-task' } : null
  }
  // A task with a wrong kind: is refused here, before any session.
  for (const { id } of state.remaining ?? []) if (!selectedIds || selectedIds.includes(id)) kindFor(state, id, recoveryOf(id))
  // routing: the tool·model·effort each remaining task would run on now, and why (dry-run only:
  // a run re-routes every unit at its start).
  if (options.dryRun) {
    const routing = [], told = new Map()
    // Use one limit snapshot for the whole preview. A real dispatch always rechecks.
    const selection = selectedIds && new Set(selectedIds)
    const tasks = (state.remaining ?? []).filter(row => !selection || selection.has(row.id))
    // A request that is not planned yet has no tasks. With a non-default mode, a preference or a kind of work its planning unit, the first of the run, is shown.
    const unplanned = Boolean(requestText) && !plannedBefore && (workMode !== 'auto' || preferred.length > 0 || Boolean(kind))
    const limits = tasks.length || unplanned ? await limitsNow() : null
    const preview = (task, routed) => {
      const scores = scoresOf(routed), key = JSON.stringify([routed.kind, scores])
      told.set(key, { tasks: [...(told.get(key)?.tasks ?? []), task], routed, scores })
      routing.push({ task, ...(routed.mode ? { mode: routed.mode } : {}), ...(routed.kind ? { kind: routed.kind } : {}), recommended: routed.recommended, run: routed.chosen ? runLabel(routed.chosen) : null, source: routed.source, ...(routed.preference ? { preference: routed.preference } : {}), policy: policy.source, ...(policy.warning || routed.warning ? { warning: [policy.warning, routed.warning].filter(Boolean).join(' ') } : {}), ...(routed.skipped.length ? { skipped: routed.skipped.slice(0, 3) } : {}), ...(scores.length ? { scores } : {}) })
    }
    if (unplanned) {
      const prior = previous?.request?.digest === requestDigest ? previous.recovery : null
      preview('request', await routeFor(state, null, raisesRoute(prior), { limits, work: 'plan', keep: prior?.route }))
    }
    const recommendations = new Map()
    for (const task of tasks) {
      // Match runOf's first row even when a damaged STATE repeats an ID.
      if (!recommendations.has(task.id)) recommendations.set(task.id, task.run ?? null)
      preview(task.id, await routeFor(state, task.id, raisesRoute(recoveryOf(task.id)), { limits, keep: recoveryOf(task.id)?.route, recommended: recommendations.get(task.id), work: kindFor(state, task.id, recoveryOf(task.id)) }))
    }
    for (const { tasks: ids, routed, scores } of told.values()) await tellScores(ids.join(' '), routed, scores)
    return { ...plan, ...(requestText ? { scope: selectedIds, request: { planned: Boolean(plannedBefore) } } : {}), routing, dryRun: true, launch: { command: loopLine(), wait: LAUNCH_WAIT }, modelRequests: 0 }
  }
  // A run that could start no unit stops here, before preflight claims anything. A usage limit is not
  // that: the first boundary waits for its reset or stops on it.
  if (!options.adapter) {
    const routed = await routeFor(state, null, false, { limits: { held: [], usage: {} } })
    if (!routed.chosen) throw new SkillPackageError('SETTINGS agents의 도구 중 실행할 수 있는 것이 없습니다 — gusta agents로 설치·로그인을 확인하세요.', routed.skipped.map(({ option, reason }) => `${runLabel(option)}: ${reason}`))
  }
  // The group this session ran here and landed is over: its record closes, and the session goes on.
  await closeLandedGroup({ targetRoot: root }).catch(() => null)
  if ((await inspectWork({ targetRoot: root })).mode !== 'single') throw new SkillPackageError('vibe loop는 단독 checkout에서 실행하세요. 활성 work 공간은 work run을 사용합니다.')
  await mkdir(directory, { recursive: true })
  await bindLoopDirectory(directory, root)
  if (options.detach) {
    const runId = randomUUID()
    const config = path.join(directory, `config-${randomUUID()}.json`)
    await writeFile(config, JSON.stringify({ ...options, ...(namedKind ? { kind: namedKind } : {}), targetRoot: root, detach: false, runId }), { mode: 0o600 })
    const logPath = path.join(directory, 'host.log'), log = await open(logPath, 'a')
    // A caller's own env need not name the conversation that starts this run: the detached host gets it all the same (ARCH-8).
    const starter = conversationOfEnv({ ...process.env, ...options.env })
    const hostEnv = options.env ? { ...(starter ? underBothNames({ [ENV.conversation]: starter }) : {}), ...options.env } : process.env
    // Where this run's events start: a host waits with --run <runId> --after <cursor>.
    const cursor = (await readFile(path.join(directory, 'events.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length
    try {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/gusta-vibe-loop.mjs', import.meta.url)), config], { cwd: root, detached: true, stdio: ['ignore', log.fd, log.fd], env: hostEnv })
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
      child.unref()
      const readyUntil = Date.now() + 10000
      while (Date.now() < readyUntil) {
        const ready = await readJSON(manifest)
        if (ready?.runId === runId) return { ...plan, limits: ready.limits, deadline: ready.deadline, workDeadline: ready.workDeadline, reserve: ready.reserve, ok: true, detached: true, runId, cursor, objectiveComplete: ready.objectiveComplete, continuation: ready.continuation, pid: child.pid, ready: true, status: ready.status, log: logPath }
        if (child.exitCode !== null) throw new SkillPackageError('loop host failed before ownership acknowledgement', [logPath])
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      throw new SkillPackageError('loop host ownership acknowledgement timed out; inspect status before retry', [logPath])
    } finally { await log.close() }
  }
  const runId = options.runId ?? randomUUID()
  const measurementRun = usageRun(settings?.['usage-measurement'], context.runtime, runId)
  const observeLog = settings?.observe ? { file: observeFile(context.runtime) } : null
  let measurement
  await acquireLoop(lock, { pid: process.pid, host: os.hostname(), tag: options.tag, runId }, { bootedAt: deps.bootedAt() })
  // The last run of the tag that a restart of the machine cut before it could close: this one writes its end.
  const cutRun = previous?.running && previous.host === os.hostname() && restartedSince(previous.heartbeatAt ?? previous.startedAt, deps.bootedAt()) ? previous : null
  if (cutRun) await closeCutRun(directory, cutRun.runId).catch(async (caught) => { await releaseLoop(lock, runId); throw caught })
  // Another device went on with this session (the same tag) and left its copy on the remote: its work
  // branch is merged in, its kept snapshots come along and its ladder replaces this device's. A session
  // that still shows life on another host is not taken over.
  let continued = null, copyError = null, copyState = null, settleFirst = false
  // What a restart cut on this device, until this run has settled it (openUnit).
  const cutHere = cutUnitOf(cutRun ? { ...cutRun, restarted: true } : previous)
  if (deps.integration) try {
    const found = await Promise.resolve(deps.fetchCopy(context, options.tag)).catch((caught) => { copyError = caught.message; return null })
    // A record whose work branch is gone from the remote has nothing to go on from, and one that names this
    // branch at a commit already here is this device's own (a push whose answer was lost): this run replaces it.
    if (found && !found.record) throw new SkillPackageError(`원격에 있는 이 세션(${options.tag})의 기록을 이 버전이 읽지 못합니다. 그 세션을 이어 간 기기의 gusta가 더 새 버전이면 이 기기를 올리고, 아니면 다른 tag로 시작하세요.`, [`${found.remote} refs/gusta/loops/${options.tag}`])
    const behind = found?.tip ? await git(root, ['merge-base', '--is-ancestor', found.tip, 'HEAD'], [1, 128]) === null : false
    if (found && (!found.tip || (!behind && previous && found.record.branch === context.branch))) await sawCopy(context, options.tag, found.state)
    else if (found) {
      // Work that a restart cut here and the other device never got is settled on this branch first. The copy stays
      // unseen, and the next start takes it.
      const lacksOurs = async () => await git(root, ['merge-base', '--is-ancestor', 'HEAD', found.tip], [1, 128]) === null || Boolean((await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim())
      const row = (await deps.view(context)).doc.active.find((entry) => entry.tag === options.tag && entry.host !== hostName() && !isStale(entry, new Date(deps.now()).toISOString()))
      if (row) throw new SkillPackageError(`이 세션(${options.tag})은 ${row.host}에서 실행 중입니다(마지막 신호 ${row.at}). 그 기기에서 멈추거나 신호가 ${STALE_MINUTES}분 끊긴 뒤 다시 실행하세요.`)
      const from = `${found.remote}/${found.record.branch}`
      settleFirst = Boolean(cutHere || previous?.cutClose) && await lacksOurs()
      if (!settleFirst) {
        if (behind) {
          if ((await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim()) throw new SkillPackageError(`다른 기기가 이어 간 이 세션의 작업(${from})을 합치기 전에 미커밋 변경을 정리하세요 — vibe checkpoint --tag ${options.tag}로 보존할 수 있습니다.`)
          try { await mergeCheckout(root, context.runtime, ['--quiet', '--no-edit', '-m', `vibe ${options.tag}: continue from ${from}`], found.tip) } catch (error) {
            // A refusal of its own (one task number, two tasks) says what to do; the rest is Git's.
            if (error instanceof SkillPackageError) throw new SkillPackageError(`다른 기기가 이어 간 이 세션의 작업(${from})을 합치지 못했습니다. ${error.message}`, error.conflicts)
            throw new SkillPackageError(`다른 기기가 이어 간 이 세션의 작업(${from})이 이 브랜치와 충돌해 합치지 못했습니다. 충돌 파일을 사용자에게 보고하세요.`, error.conflicts)
          }
        }
        // Seen only once this run has saved it as its own record.
        copyState = found.state
        // A snapshot that did not arrive cannot be handed to a unit.
        const arrived = new Set()
        for (const { snapshot } of [found.record.recovery, found.record.cutClose].filter((entry) => entry?.snapshot)) if (await git(root, ['cat-file', '-e', `${snapshot.commit}^{commit}`], [1, 128]) !== null) arrived.add(snapshot.commit)
        const record = withSnapshots(found.record, ({ commit }) => arrived.has(commit))
        previous = { ...previous, cwd: root, priorityTask: record.priorityTask, recovery: record.recovery, openUnit: record.openUnit, cutClose: record.cutClose, stalled: record.stalled, specRepairs: record.specRepairs, specRejected: record.specRejected, checkGates: record.checkGates ?? previous?.checkGates, taskParts: record.taskParts ?? previous?.taskParts, openReviews: undefined,
          gate: { ...previous?.gate, repair: record.gateRepair ?? undefined }, scope: record.scope, request: record.request, prefer: record.prefer, kind: record.kind, workMode: record.workMode, openTasks: record.openTasks }
        for (const id of await madeByCut(previous)) made.add(id)
        stalled.clear()
        for (const [id, routes] of stalledOf(previous)) stalled.set(id, routes)
        requiredVerificationTiers ||= Boolean(record.requiredVerificationTiers)
        plannedBefore = requestDigest && previous.request?.digest === requestDigest && previous.request.planned
        if (requestText) selectedIds = plannedBefore ? previous.scope ?? [] : []
        // Its tasks may have come with the merge.
        await keepChoices(previous.prefer || previous.kind || previous.workMode ? await deps.status({ ...options, targetRoot: root, tag: options.tag }) : {})
        plan.workMode = workMode
        if (prefer) plan.prefer = prefer
        else delete plan.prefer
        if (kind) plan.kind = kind
        else delete plan.kind
        continued = { remote: found.remote, branch: record.branch, host: record.host ?? null, head: found.tip, snapshots: found.snapshots }
      }
    }
  } catch (caught) { await releaseLoop(lock, runId); throw caught }
  // since: where this run's own changes start — the session's start, or the land commit last merged in.
  let since = context.workspace.git.head, landConflict = null
  // The task whose finished work the integration branch still lacks, and the spec errors no repair unit removed.
  let mergeDue = null, mergeRejected = null
  const lostSeen = new Set()
  let startReviewed = false, initialized = false, awake = false, stopped = false, reason = null, error = null, base = context.workspace.git.head, pending = [], failureStreak = 0, noProgress = 0, count = 0, codePushed = false, pruned = null, publication = null, integrationState = null, sessionBranch = null, sessionBranchSkip = null, externalWait = null, secretLeak = null, secretGuard = null, secretLeaks = []
  // The unit that a restart of the machine cut. What it left is checked for secret values before anything reads it. The
  // guard is loaded while the record still names the unit: a start that cannot load it leaves the unit to the next one.
  const cutUnit = continued ? cutUnitOf(previous) : cutHere
  if (cutUnit) try { secretGuard = await deps.secrets(root, { env: { ...process.env, ...options.env } }) } catch (caught) { await releaseLoop(lock, runId); throw caught }
  // The receipt's evidence: ended is the reason the unit loop stopped on (the close may change reason),
  // closedOk that the close ran to its end, objective what the host read after it (objectiveFacts).
  // Use one closing timestamp for the manifest, terminal notice and CLI result.
  let summary
  // reviewAgain: another run could review what is still open.
  let ended = null, closedOk = false, objective = null, closedAt = null, reviewAgain = false
  let lastBatchPlan = batchIdentity()
  let lastBatchInputs = await batchInputs()
  // Usage limits this run met: every hit (limit-hit event, manifest), the notes a unit's done line carries
  // per task, a wait in progress, and the limits a usage-limit stop names in its hint.
  const limitHits = [], limitNotes = new Map(), loginParked = new Set()
  let limitWait = null, limitStop = null
  // heldByOthers: what this run needs and other sessions hold, as the last boundary saw it (sessionHolds). heldWait: the
  // wait for it in progress. unit: what a run without a scope works on and reserved, { lane, ids }. paused:
  // whether that wait has this session paused at the shared gate since its last claim.
  let heldByOthers = [], heldWait = null, unit = null, scopeReserved = false, paused = false
  // heldSeen: every task the run found held elsewhere, also when it was freed since. unpublished: why the remote lacks
  // what this session holds, { reason, error?, tries }. unsent: it lacks a reservation or its end. unreleased:
  // what the remote still has of this session after its end.
  const heldSeen = new Map()
  let unpublished = null, unsent = false, unreleased = null
  const hintFor = (why) => why === 'gate-failed' && gateRepair?.again ? loopHint('gate-failed-again') : why === 'usage-limit' && limitStop?.length ? limitHint(limitStop, deps.now()) : loopHint(why)
  // scope grows with the tasks this run creates for scoped work (a split, a prerequisite, a repair).
  // A restarted run of the same request keeps what its planning unit already made.
  const scope = selectedIds ? new Set(selectedIds) : null
  let requestPlanned = Boolean(plannedBefore)
  const inScope = (id) => !scope || scope.has(id)
  // A task that this run made joins the scope when it depends on a scoped task or a scoped task depends on it. One
  // planned elsewhere stays out, whatever it depends on or holds up (ARCH-53).
  const growScope = (tasks) => {
    for (let grew = true; grew;) {
      grew = false
      for (const task of tasks) {
        if (scope.has(task.id) || !made.has(task.id)) continue
        if (depIds(task.dep).some((id) => scope.has(id)) || tasks.some((other) => scope.has(other.id) && depIds(other.dep).includes(task.id))) { scope.add(task.id); grew = true }
      }
    }
  }
  const noteMade = async (from) => { if (scope) for (const id of await madeTasks(context, from, 'HEAD')) made.add(id) }
  let priorityTask = /^T\d+$/.test(previous?.priorityTask ?? '') && inScope(previous.priorityTask) ? previous.priorityTask : null
  // repairTask: the gate/CI repair this run queued. failedGate: the code a gate last failed on.
  // A closing that ended (again) is over: a new run closes afresh.
  let gateRepair = previous?.gate?.repair?.again ? null : previous?.gate?.repair ?? null
  let repairTask = openRepair(gateRepair) && inScope(gateRepair.task) ? gateRepair.task : null, failedGate = null, gateFailures = 0, gateAttempts = 0, verifiedCommit = null
  // gateRepairs: per gate repair of this tag { task, checks }, the failed checks it was made for. It stays after a landing:
  // a later repair of the same failure gets the earlier ones (ARCH-58).
  const gateRepairs = (Array.isArray(previous?.gateRepairs) ? previous.gateRepairs : []).filter((entry) => TASK_ID.test(entry?.task ?? '') && Array.isArray(entry.checks))
  // One spec-close repair per task survives a restart of the same helper run.
  const specRepairs = new Map(Object.entries(previous?.specRepairs ?? {}).filter(([id, count]) => TASK_ID.test(id) && Number.isSafeInteger(count) && count > 0))
  const specRejected = new Map(Object.entries(previous?.specRejected ?? {}).filter(([id, violations]) => TASK_ID.test(id) && Array.isArray(violations) && violations.every((value) => typeof value === 'string')))
  // checkGates: per task this session works on, { base, code, runs, review, repairs, broken }: the commit before its
  // first unit, whether a unit changed a file outside spec/, the last run of each task check, the review mode, the repair turns
  // spent on a failure it added, and what holds its merge ({ commit, failures, unknown }) or null: the commit that
  // carries the failure, the failures the task added and the failed checks nobody could compare ('' for none).
  // It survives a restart and goes with the session to another device.
  const checkGates = new Map(Object.entries(previous?.checkGates ?? {}).filter(([id, entry]) => TASK_ID.test(id) && typeof entry?.base === 'string')
    .map(([id, entry]) => [id, { base: entry.base, code: Boolean(entry.code), runs: Array.isArray(entry.runs) ? entry.runs : [], repairs: Number.isSafeInteger(entry.repairs) ? entry.repairs : 0,
      review: entry.review ?? null, ...(entry.selfClaimed ? { selfClaimed: true } : {}),
      broken: typeof entry.broken?.commit === 'string' && typeof entry.broken.failures === 'string' ? { ...entry.broken, unknown: typeof entry.broken.unknown === 'string' ? entry.broken.unknown : '' } : null }]))
  const startChecks = (id, base, review = options.review) => {
    if (!TASK_ID.test(id ?? '')) return false
    const existing = checkGates.get(id)
    if (existing) {
      existing.review ??= review ?? null
      return false
    }
    checkGates.set(id, { base, code: false, runs: [], review: review ?? null, repairs: 0, broken: null })
    return true
  }
  // taskParts: per task what its units committed, { parts, decided } (task-parts.mjs), until a review gives a verdict.
  // It survives a restart and goes with the session to another device.
  const taskParts = savedParts(previous?.taskParts)
  // openReviews: per finished task without a verdict, { origin, rounds, worker, tries, lined }: the original task, its fix
  // rounds so far, the route of its last unit, each try's reason and route, and whether the owner's line is written.
  const openReviews = new Map(Object.entries(previous?.openReviews ?? {}).filter(([id, open]) => TASK_ID.test(id) && TASK_ID.test(open?.origin ?? ''))
    .map(([id, open]) => [id, { origin: open.origin, rounds: open.rounds ?? null, worker: open.worker ?? null, tries: Array.isArray(open.tries) ? open.tries : [], lined: Boolean(open.lined) }]))
  // reviewFixes: per original task the fix tasks that reviews made for it, oldest first. They do not count as rounds.
  const reviewFixes = new Map(Object.entries(previous?.reviewFixes ?? {}).filter(([id, fixes]) => TASK_ID.test(id) && Array.isArray(fixes) && fixes.every((fix) => TASK_ID.test(fix))))
  // What a unit left on its task, whatever its outcome. standIn: where a task without parts started, as its check gate knows.
  const recordParts = async (id, before, { head, inbox }, standIn = null) => {
    const known = taskParts.get(id), from = known?.parts.length ? before.head : standIn ?? before.head
    const made = await unitParts(context, from, head)
    const decided = inbox.some((line) => line.kind === 'decided' && line.refs.includes(id) && !before.inbox.includes(line.line))
    if (made.length || decided) taskParts.set(id, { parts: joinParts([...known?.parts ?? [], ...made]), decided: Boolean(known?.decided) || decided })
  }
  let lintBlocked = null
  // finishedTasks: the tasks this run closed with every check that holds a merge settled. startedFrom: the commit and
  // the coordination commit the run began on, so its end (or the supervisor of a lost host) tells what it added.
  const finishedTasks = new Set()
  const startedFrom = { head: (await git(root, ['rev-parse', 'HEAD'])).trim(), coordination: await coordNow().then((seen) => seen.error || !seen.branch ? null : { branch: seen.branch, commit: seen.commit ?? null }, () => null) }
  let recovery = leftRecovery(previous)
  if (recovery && !inScope(recovery.taskId)) recovery = null
  // What the last run left of planning this same request.
  if (requestText && !requestPlanned && previous?.request?.digest === requestDigest && previous.recovery?.reason === 'request') recovery = { ...previous.recovery, request: requestText }
  // ladder: per task, units that ended before finishing it since its last split, and whether it was
  // split. snapshots: the uncommitted work those units left.
  const ladder = new Map(recovery?.cuts ? [[recovery.taskId, { cuts: recovery.cuts, split: Boolean(recovery.split) }]] : [])
  const snapshots = recovery?.snapshot ? [{ ...recovery.snapshot, task: recovery.taskId }] : []
  // reviews: what --review did with each completed task unit (manifest).
  const dispatches = [], batches = [], reviews = []
  const operationalErrors = [], configHistory = []
  const appliedConfig = { pushEachUnit: options.pushEachUnit ?? eachUnit, ...(options.deadline === undefined ? {} : { deadline: new Date(deadline).toISOString() }), ...(optionHours === undefined ? {} : { finalReserveHours: optionHours }) }
  let requestedConfig = { ...appliedConfig }, phase = 'preflight', heartbeatAt = new Date().toISOString(), supervisor = null, closing = false
  // This session's row on the coordination branch: registered (autopilot) or, at the end, released. A repeat is harmless.
  const beatRow = async (end = false) => {
    await deps.fault('session-beat')
    return deps.beat({ targetRoot: root, tag: options.tag, ...(end ? { end: true } : { mode: 'autopilot' }) })
  }
  const dirty = async () => (await git(root, ['status', '--porcelain', '--untracked-files=all', ...NOT_REPORTS])).trim()
  const assertClean = async () => {
    const left = await dirty()
    if (left) throw new Error(`uncommitted changes preserved; no implementation recovery or publication: ${left}`)
  }
  const changedSince = async (from, to = 'HEAD') => (await git(root, ['diff', '--name-only', from, to, ...NOT_REPORTS])).split('\n').filter(Boolean)
  // The plan of a chat turn that waits for this run: the host writes the running task and its phase,
  // with no session and no model. openTasks: the scope's open tasks at the last boundary or after the last unit.
  const turnEnv = { ...process.env, ...options.env }
  const turn = delegatedReporter('loop', turnEnv)
  // The record keeps what the turn's plan loses when the turn ends: the conversation that started or resumed this run,
  // and the task and phase it is at (ARCH-8). A gate before the first finished task has no task.
  const conversation = conversationOfEnv(turnEnv)
  let step = null
  // Closed tasks the turn has not heard of as integrated: ID → the commit that holds its close. A merge
  // of this branch takes them all; after the close's own merge, tip says which ones it holds.
  const unmerged = new Map()
  const tellIntegrated = async (tip) => {
    for (const [id, commit] of unmerged) {
      if (tip && await git(root, ['merge-base', '--is-ancestor', commit, tip], [1, 128]) === null) continue
      await reportIntegrated(id, turnEnv)
      unmerged.delete(id)
    }
  }
  let openTasks = [...initialIds].filter(inScope), lastFinished = null
  const controller = new AbortController()
  // stopSignal: the signal that stopped the run. openUnit: the unit under way, for the next run when this host vanishes:
  // { task, head, start, dispatch, lint, route, subject? }, with head the commit its unrecorded work starts from, start the one
  // it began on, lint the errors before it and subject what it works on without a task (request, land-conflict).
  // cut: a restart cut it in an earlier run. It stays on record, here and in the copy for another device, until adoptCut has handed it on.
  // cutClose: such a unit whose task is closed already, until its close is settled. signalled: the subjects whose last unit a termination signal ended
  // while this run lived on. signalEnds: how many units ended so, which keeps their snapshots apart.
  let stopReason = null, stopSignal = null, openUnit = cutUnit, cutClose = previous?.cutClose ?? null, signalEnds = 0, watching = null, checkpointAt = start
  const signalled = new Set()
  // The session's row between its start and end beats. A unit can stay quiet past STALE_MINUTES
  // (a long build, a long explore), and another machine would then take its task: the host beats
  // every REFRESH_MINUTES on its own. That beat is committed and published (it is what other
  // machines judge liveness by, once per half hour); a failure is an event, never a stop.
  let rowOpen = false, beatAt = null, beating = null
  const refreshRow = () => {
    if (!rowOpen || beating || deps.now() - beatAt < REFRESH_MINUTES * 60000) return
    beatAt = deps.now()
    beating = Promise.resolve().then(() => deps.beat({ targetRoot: root, tag: options.tag }))
      .catch((caught) => event('coord-beat-error', { error: caught.message }))
      // A beat registers this session at the shared gate again: a wait stays paused there until it ends.
      .then(() => { if (externalWait || heldWait) return pauseForWait() }).finally(() => { beating = null })
  }
  const pauseForWait = async () => {
    if (deps.integration) await deps.pauseIntegration(context, options.tag, externalWait ? 'external-wait' : 'held-wait').catch((caught) => event('integration-pause-error', { error: caught.message }))
  }
  // What the host writes down or sends holds no value of a toolkit secret.
  const redacted = (value) => secretGuard?.names.length ? JSON.parse(secretGuard.redact(JSON.stringify(value))) : value
  const event = async (type, detail = {}) => {
    try { await loopEvent(directory, { runId, tag: options.tag, cwd: root, notifyCommand: options.notifyCommand }, type, redacted(detail)) }
    catch (caught) { operationalErrors.push({ operation: 'event-write', error: caught.message }); process.stderr.write(`loop event-write failed: ${caught.message}\n`) }
  }
  // Notices for the owner (judgment waiting, run finished) never hold up or fail the run: the hook
  // runs alongside the next unit, a write error only reaches stderr, and the run waits for them once.
  const deliveries = new Set()
  const notify = (send) => {
    const sent = send().catch((caught) => { process.stderr.write(`loop notification failed: ${caught.message}\n`) })
    deliveries.add(sent)
    sent.finally(() => deliveries.delete(sent))
    return sent
  }
  // Tasks the coordination branch refused this run (another session holds them, or their finished
  // copy waits to land), never parked or repaired from here. Each is skipped until a status shows it free: the next one
  // when the refusal was a race, else one after a status that showed it held (`seen`). recheckedOnce: a race counts once,
  // so a claim that keeps refusing what the status calls free ends the attempts.
  const refused = new Map(), recheckedOnce = new Set()
  const metadataStep = async (operation, run) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { return await run() }
      catch (caught) {
        await event('metadata-retry', { operation, attempt, error: caught.message })
        if (attempt === 2) { operationalErrors.push({ operation, error: caught.message }); await event('metadata-error', { operation, error: caught.message }); throw caught }
      }
    }
  }
  const checkpoint = async () => {
    if (initialized && !stopped && deps.now() - checkpointAt >= 3600000) {
      checkpointAt = deps.now()
      await deps.checkpoint({ ...options, targetRoot: root, tag: options.tag }).catch(async (caught) => {
        operationalErrors.push({ operation: 'checkpoint', error: caught.message })
        await event('metadata-error', { operation: 'checkpoint', error: caught.message })
      })
    }
  }
  const stop = (why) => { stopped = true; stopReason ??= why; controller.abort(stopReason) }
  const interrupted = (name) => { if (!stopReason) stopSignal = name; stop('signal') }
  // The time a gate repair has: what is left before its check and the CI wait.
  const repairRoom = (now = deps.now()) => deadline - now - (reserve.gateMs ?? (failedGate?.ms > 0 ? failedGate.ms : 0)) - (reserve.ciMs ?? 0)
  const gateState = () => ({ attempts: gateAttempts, failures: gateFailures, ...(gateRepair ? { repair: gateRepair } : {}),
    verifiedCommit, failedCommit: failedGate?.head ?? null, failedTests: failedGate?.failedTests ?? [], failedCommands: failedGate?.failedCommands ?? [],
    pendingRepairTasks: repairTask ? [repairTask] : [] })
  // Units whose last word on their subject (a task, the request, a host-made unit) is not a clean completion.
  const unsettledUnits = () => {
    const last = new Map()
    for (const entry of dispatches) if (!entry.limit) last.set(entry.subject ?? (TASK_ID.test(entry.task ?? '') ? entry.task : `unit ${entry.unit}`), entry)
    // A published handoff can outlive its planner. Its tasks now account for the work.
    if (requestPlanned) last.delete('request')
    // A cut can end a unit after it closed its task: the host judged that close.
    return [...last].filter(([subject, entry]) => !((entry.signal || entry.specGate?.ok) && finishedTasks.has(subject)) && !(entry.exitCode === 0 && !entry.stopped && ['completed', 'no_work'].includes(entry.result?.outcome) && entry.specGate?.ok !== false && !entry.checkGate?.held && !entry.parked && !entry.waiting && !entry.secretLeak)).map(([subject]) => subject)
  }
  // The line that runs this run again inside its own budget: the same deadline and the units left.
  // A request that is planned is not planned twice — its tasks are the scope.
  const rerunLine = () => {
    if (requestPlanned && !scope.size) return null
    const open = objective?.tasksLeft ? new Set(objective.tasksLeft) : null, tasks = scope ? [...scope].filter((id) => !open || open.has(id)) : []
    return loopLine({ dryRun: undefined, maxHours: undefined, deadline: new Date(deadline).toISOString(), maxUnits: Math.max(0, maxUnits - count), finalReserveHours: optionHours,
      pushEachUnit: asked.pushEachUnit === undefined && appliedConfig.pushEachUnit === eachUnit ? undefined : appliedConfig.pushEachUnit,
      ...(scope && (!requestText || requestPlanned) ? { requestFile: undefined, tasks: tasks.length ? tasks : [...scope] } : {}) })
  }
  // The time left for one more unit, or for the repair the closing waits for.
  const unitRoom = (now) => repairTask && openRepair(gateRepair) ? repairRoom(now) : deadline - reserve.ms - MIN_UNIT_MS - now
  const continuation = () => {
    const now = closedAt ?? deps.now(), remainingMs = Math.max(0, deadline - now), remainingUnits = Math.max(0, maxUnits - count), held = new Set(objective?.held ?? [])
    const ci = batches.findLast((entry) => entry.ci)?.ci ?? integrationState?.ci ?? null
    const blocking = objectiveBlockers({ running: !closing, ended, closed: closedOk, error, operationalErrors: operationalErrors.length, tasksLeft: objective?.tasksLeft ?? null, untasked: objective?.untasked ?? null, unsettled: unsettledUnits(),
      gate: gateState(), integration: integrationState, specErrors: objective?.specErrors ?? null, ci, externalWaits: objective?.waits ?? [], secretLeak: Boolean(secretLeak) || secretLeaks.length > 0,
      agentChecks: objective?.agentChecks ?? null, parked: objective?.parked ?? [],
      reviews: [...[...new Map(reviews.map((entry) => [entry.task, entry])).values()].filter((entry) => entry.parked).map((entry) => `${entry.task} parked`), ...[...openReviews.keys()].map((id) => `${id} not-run`)] })
    return loopContinuation({ running: !closing, reason, stopReason: stopReason ?? ended, error, remainingMs, remainingUnits, roomMs: unitRoom(now), latestStart: new Date(now + unitRoom(now)).toISOString(), signal: stopSignal, deadline: new Date(deadline).toISOString(), blocking,
      pendingRepairTasks: [...new Set([repairTask, ...specRejected.keys(), recovery?.reason === 'spec-gate' ? recovery.taskId : null].filter(Boolean))],
      // A fresh unit can take these now: the gate or CI repair this run queued, a spec close awaiting its repair unit.
      rerunTasks: [...new Set([repairTask, recovery?.reason === 'spec-gate' ? recovery.taskId : null].filter((id) => id && !held.has(id) && !refused.has(id)))],
      command: rerunLine(), waitCommand: `${loopCommand({ tag: options.tag, targetRoot: asked.targetRoot })} --wait-event finished --run ${runId}`,
      limit: reason === 'usage-limit' && limitStop?.length ? { resetAt: new Date(earliestReset(limitStop)).toISOString(), now, latestStart: new Date(deadline - reserve.ms - MIN_UNIT_MS).toISOString() } : null,
      integration: integrationState, gateRepair, landConflict, heldByOthers, unpublished, unreleased, tasksLeft: objective?.tasksLeft?.map((id) => objective.needs[id] ? `${id} (needs ${objective.needs[id].join(' ')})` : id) ?? null, secretLeak: Boolean(secretLeak) || secretLeaks.length > 0, openReviews: [...openReviews.keys()], reviewAgain })
  }
  const receipt = () => {
    const result = continuation()
    return { objectiveComplete: result.objectiveComplete, continuation: result, ...(stopSignal ? { signal: stopSignal } : {}) }
  }
  const snapshot = () => ({ ...plan, ...(conversation ? { conversation } : {}), ...(step ? { step } : {}), verify, batchVerify, requiredVerificationTiers, limits: { ...plan.limits, maxHours: hours }, runId, host: os.hostname(), pid: process.pid, startedAt: new Date(start).toISOString(), deadline: new Date(deadline).toISOString(), workDeadline: new Date(deadline - reserve.ms).toISOString(), reserve, heartbeatAt,
    status: closing ? error || operationalErrors.length || reason === 'session-failures' ? 'failed' : controller.signal.aborted ? 'cancelled' : 'stopped' : phase,
    // rerun: what goes on with this run when the host vanishes, and until when a unit can start.
    ...(closing ? { endedAt: new Date(closedAt).toISOString() } : { rerun: { command: rerunLine(), until: new Date(deps.now() + unitRoom(deps.now())).toISOString() } }), ...(openUnit && (!closing || openUnit.cut) ? { openUnit } : {}), ...(cutClose ? { cutClose } : {}),
    openTasks, report: null, startedFrom, batchBase: base, sharedBatch: Boolean(deps.integration), finished: [...finishedTasks], pruned, publication, integration: integrationState, ...(sessionBranch ? { sessionBranch } : {}), ...(continued ? { continued } : {}), sessionWorkspace, units: count, dispatches: dispatches.map((entry) => ({ ...entry, outcome: unitOutcome(entry) })), batches, ...(closing && taskChecks().runs ? { taskChecks: taskChecks() } : {}), time: timeBreakdown({ dispatches, batches, totalMs: deps.now() - start }), ...(measurement ? { measurement } : {}), priorityTask, recovery, stalled: Object.fromEntries(stalled), specRepairs: Object.fromEntries(specRepairs), specRejected: Object.fromEntries(specRejected), checkGates: Object.fromEntries(checkGates), taskParts: Object.fromEntries(taskParts), ...(openReviews.size ? { openReviews: Object.fromEntries(openReviews) } : {}), ...(reviewFixes.size ? { reviewFixes: Object.fromEntries(reviewFixes) } : {}), ...(gateRepairs.length ? { gateRepairs } : {}), refused: [...refused].map(([task, { seen, lost, ...held }]) => ({ task, ...held })), gate: gateState(), ...receipt(), scope: scope ? [...scope] : null, ...(requestDigest ? { request: { digest: requestDigest, planned: requestPlanned } } : {}), snapshots, ...(options.review ? { review: options.review, reviews } : {}), usageLimits: limitHits, ...(limitWait ? { limitWait } : {}), ...(externalWait ? { externalWait } : {}), ...(heldWait ? { heldWait } : {}), ...(heldByOthers.length ? { heldByOthers } : {}), ...(heldSeen.size ? { heldSeen: [...heldSeen.values()] } : {}), ...(unpublished ? { unpublished } : {}), ...(unreleased ? { unreleased } : {}), ...(secretLeak ? { secretLeak } : {}), ...(secretLeaks.length ? { secretLeaks } : {}), reason, ...(hintFor(reason) ? { hint: hintFor(reason) } : {}), ...(landConflict ? { landConflict } : {}), stopReason, error, operationalErrors, requestedConfig, appliedConfig, configHistory, supervisor, running: !closing })
  let saving = Promise.resolve()
  const writeManifest = () => controlTransaction(path.join(directory, 'state'), () => atomicJSON(manifest, redacted(snapshot())))
  // Each change of phase goes to the turn's plan and to the record. The record's copy is only shown: a write that fails
  // is left to the next save and never fails the run.
  const tell = (task, phase, openTasks) => {
    step = { task: task ?? null, phase, at: new Date(deps.now()).toISOString() }
    turn.tell(task, phase, openTasks)
    saving = saving.catch(() => {}).then(writeManifest).catch(() => {})
    return saving
  }
  const save = () => {
    saving = saving.catch(() => {}).then(async () => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await deps.fault('manifest-write')
          await writeManifest()
          return
        } catch (caught) {
          if (attempt === 2) { operationalErrors.push({ operation: 'manifest-write', error: caught.message }); await event('metadata-error', { operation: 'manifest-write', error: caught.message }); throw caught }
        }
      }
    })
    return saving
  }
  const watcher = setInterval(() => {
    refreshRow()
    if (watching) return
    watching = (async () => {
      if (await present(stopFile) && (await readFile(stopFile, 'utf8')).trim() !== 'stop-after-unit') stop('stop-file')
      if (deps.now() >= deadline) stop('max-hours')
      if (supervisor?.pid && !processAlive(supervisor.pid)) throw new Error('independent loop supervisor exited')
      heartbeatAt = new Date().toISOString()
      await save()
    })().catch(async (caught) => { operationalErrors.push({ operation: 'heartbeat', error: caught.message }); stop('operational-error'); await event('failed', { error: caught.message }) }).finally(() => { watching = null })
  }, 1000)
  // This run's task-tier checks (from its units' check logs, not other sessions' timings).
  const taskChecks = () => taskCheckSummary(dispatches.flatMap((unit) => unit.checks?.task ?? []))
  // A task check too slow for every task belongs to the final gate, but moving it changes the ARCH
  // tiers: the owner gets one suggestion per command (none while the inbox already names it).
  const suggestSlowChecks = async () => {
    const { slow } = taskChecks()
    if (!slow.length) return
    try {
      const named = (await inboxNow()).map((entry) => entry.text)
      for (const { command, runs, avgMs } of slow.filter(({ command }) => !named.some((text) => text.includes(plainPart(`\`${command}\``))))) {
        await addLine('slowCheck', 'suggest', verify.decision ? [verify.decision] : [],
          [`move task check \`${command}\` to the final gate (ARCH batch): it averaged ${Math.round(avgMs / 1000)}s over ${runs} runs`,
            `태스크 검사 \`${command}\`를 최종 관문(ARCH batch)으로 옮긴다: ${runs}번 도는 동안 평균 ${Math.round(avgMs / 1000)}초 걸렸다`])
      }
    } catch (caught) { await event('suggest-error', { error: caught.message }) }
  }
  const ensureActive = async () => {
    if (await present(stopFile) && (await readFile(stopFile, 'utf8')).trim() !== 'stop-after-unit') stop('stop-file')
    if (controller.signal.aborted || deps.now() >= deadline) { stopReason ??= deps.now() >= deadline ? 'max-hours' : 'cancelled'; throw new Error('loop publication cancelled') }
  }
  const applyRequests = async () => {
    for (const request of await readRequests(directory, runId)) {
      if (request.status !== 'pending') continue
      if (request.type === 'stop-after-unit') {
        // Like STOP, a graceful user stop persists across explicit invocations.
        await writeFile(stopFile, 'stop-after-unit\n')
        await atomicJSON(requestPath(directory, request), { ...request, status: 'applied', appliedAt: new Date().toISOString(), afterUnit: count })
        reason = 'stop-after-unit'
        return
      }
      if (request.type !== 'configure') throw new Error('invalid loop configuration request')
      requestedConfig = requestedLoopConfig(request.requested ?? {})
      await save()
      // Faults before/after mutation remain in this same host; no worker handoff.
      await deps.fault('config-before-apply')
      let nextDeadline = deadline, nextHours = hours, nextReserve = reserve
      const timingChanged = requestedConfig.deadline !== undefined || requestedConfig.finalReserveHours !== undefined
      if (timingChanged) {
        nextDeadline = requestedConfig.deadline === undefined ? deadline : loopDeadline(requestedConfig.deadline)
        nextHours = (nextDeadline - start) / 3600000
        const nextOption = requestedConfig.finalReserveHours ?? optionHours
        nextReserve = closingReserve({ timings: await readTimings(context.runtime), commands: batchVerify, push: Boolean(context.target), hours: nextHours, timeoutMs, optionHours: nextOption })
        if (nextDeadline <= deps.now() || nextReserve.ms >= nextDeadline - deps.now()) {
          await atomicJSON(requestPath(directory, request), { ...request, status: 'failed', reason: 'deadline leaves insufficient final reserve at unit boundary', afterUnit: count, actual: { ...appliedConfig, deadline: new Date(deadline).toISOString(), workDeadline: new Date(deadline - reserve.ms).toISOString(), reserve } })
          await event('configuration-rejected', { requestId: request.id, afterUnit: count })
          continue
        }
      }
      deadline = nextDeadline; hours = nextHours; reserve = nextReserve
      if (requestedConfig.finalReserveHours !== undefined) optionHours = requestedConfig.finalReserveHours
      Object.assign(appliedConfig, requestedConfig)
      const acknowledgement = { ...request, status: 'applied', actual: { ...appliedConfig, ...(timingChanged ? { deadline: new Date(deadline).toISOString(), workDeadline: new Date(deadline - reserve.ms).toISOString(), reserve } : {}) }, appliedAt: new Date().toISOString(), afterUnit: count }
      configHistory.push(acknowledgement)
      await save()
      await deps.fault('config-after-apply')
      await atomicJSON(requestPath(directory, request), acknowledgement)
      await event('configuration-applied', { requestId: request.id, actual: appliedConfig, afterUnit: count })
    }
  }
  // Every allowed combination is at a usage limit and the first reset still leaves room for a unit:
  // wait for it with no model call, checking the stop file, configuration requests and the deadline
  // every minute. resume: route again · stopped: a stop or a request ended the run · too-late: a
  // configured deadline moved the closing window before the reset.
  const limitView = (entry) => ({ tool: entry.tool, ...(entry.account ? { account: entry.account } : {}), ...(entry.family ? { family: entry.family } : {}), reason: entry.reason, resetAt: entry.resetAt, source: entry.source })
  const waitForLimits = async (held, until, latest) => {
    limitWait = { until: new Date(until).toISOString(), limits: held.map(limitView) }
    phase = 'limit-wait'
    await save()
    await copyOut('wait')
    await event('limit-wait', limitWait)
    try {
      while (deps.now() < until) {
        await deps.sleep(Math.min(LIMIT_POLL_MS, until - deps.now()), controller.signal)
        refreshRow()
        if (stopped) return 'stopped'
        if (await present(stopFile) && (await readFile(stopFile, 'utf8')).trim() !== 'stop-after-unit') { stop('stop-file'); return 'stopped' }
        if (deps.now() >= deadline) { stop('max-hours'); return 'stopped' }
        await applyRequests()
        if (reason) return 'stopped'
        if (until > latest()) return 'too-late'
      }
      return 'resume'
    } finally {
      limitWait = null
      // Logins and installs may have changed while waiting: the next route reads the tools again.
      catalogRead = rankingRead = null
    }
  }
  // What holds a unit or the probe back, with the last start that leaves room: true = the reset came, go on. false = the
  // run ends, by a stop or on usage-limit.
  const outlastLimits = async (task, held, latest) => {
    const until = earliestReset(held)
    const waited = until <= latest() ? await waitForLimits(held, until, latest) : 'too-late'
    if (waited === 'resume') return true
    if (waited === 'stopped') { reason ??= stopReason; return false }
    reason = 'usage-limit'; limitStop = held
    await event('limit-stop', { task, limits: held.map(limitView) })
    return false
  }

  // A failed gate or CI run is work for the next unit, not a request for a person: persist a
  // concrete repair task with its evidence and keep it ahead of the normal queue, even though
  // its ID was allocated last. The fresh session needs no output from this conversation.
  // gate: a gate or CI repair (the closing window runs only it); otherwise just the next task.
  // run, kind: the planned run: and the kind: of the one task it fixes; a gate or CI failure has no such task.
  const queueRepair = async (slug, title, goal, notes, { gate = true, run = null, kind: work = null, acceptance = 'The cause is addressed with regression evidence where appropriate. The host receives any remaining verification.' } = {}) => {
    // Reserved, so no other session gets this number. Without the remote it is unique in this clone.
    const reserve = (extra) => deps.reserve({ targetRoot: root, tag: options.tag, count: 1, ...extra })
    const [id] = (await reserve().catch(async (caught) => {
      await event('task-number-local', { error: caught.message })
      return reserve({ offline: true })
    })).ids
    await writeRepairTask(root, id, { slug, title, goal, notes, acceptance, run, kind: work })
    goals.set(id, goal.trim())
    made.add(id)
    priorityTask = id
    if (gate) repairTask = id
    scope?.add(id)
    return id
  }
  const fixChecks = 'Use logs for E2E failures. Run only the named failing non-E2E tests on HEAD. The host verifies the repair.'
  const fixCI = `${fixChecks} Only the owner can reproduce CI E2E with vibe check --heavy at production.`
  // The repair of failed gate checks, { command, id, log, failedTests, tail }, with the earlier repairs of the same failure.
  const queueGateRepair = async (goal, checks) => {
    const failed = checks.map(({ command, id, failedTests }) => ({ command, ...(id ? { id } : {}), tests: (failedTests ?? []).map(failedTestName).filter(Boolean) }))
    const earlier = gateRepairs.filter((entry) => entry.checks.some((one) => failed.some((other) => sameFailure(one, other))))
    const history = repairHistory(await Promise.all(earlier.map(async ({ task, checks: made }) => {
      const file = await taskText(task)
      return { id: task, asked: failureText(made.flatMap(({ command, tests }) => tests.length ? tests.map((test) => ({ command, test })) : [{ command }])), outcome: file?.archived ? taskOutcome(file.text) : null }
    })))
    const task = await queueRepair('fix-gate', 'Fix final gate failure', goal,
      [...checks.flatMap(({ command, log, failedTests, tail }) => [`Command: ${command}`, `Log: ${log ?? '-'}`, `Failed tests: ${JSON.stringify(failedTests ?? [])}`, `Tail: ${JSON.stringify(tail ?? [])}`]), ...history])
    gateRepairs.push({ task, checks: failed })
    return task
  }
  // The closing ends without a landing: the gate is free, and what a repair left on this branch alone merges.
  const closingOver = async (why) => {
    if (!integrationState.ended) integrationState = await endClosing(context, integrationState, why)
    gateRepair = { ...gateRepair, token: integrationState.gate.token, again: true }
    await event('closing-ended', { why, released: Boolean(integrationState.released), candidate: integrationState.gate.candidate })
    await mergeFinished()
  }
  const recordGateFailure = async (checks) => {
    const gate = integrationState.gate
    const round = checks.map((checked, index) => ({ command: checked.command, id: checked.id, index, checked }))
    failedGate = gateEvidence(batchVerify, round, gate.candidate)
    gateFailures++
    const holdsAll = (await git(root, ['merge-base', '--is-ancestor', 'HEAD', gate.candidate], [1])) !== null
    // Unfinished work of this session is not in the candidate, and a repair here would carry it along.
    // A repair that no unit of this budget can make ends the closing now, not at its deadline.
    const why = integrationState.ended ?? (!holdsAll ? 'unfinished' : HARD_ENDS.includes(ended) ? 'stopped' : count >= maxUnits ? 'no-units' : repairRoom() < MIN_UNIT_MS ? 'no-time' : null)
    if (why) await closingOver(why)
    else {
      // The task must build on the whole candidate (peer commits and any version bump).
      // Refuse to replace a diverged session or edit a different participant's history.
      await git(root, ['merge', '--ff-only', '--quiet', gate.candidate])
      const task = await queueGateRepair(`Repair the failed checks on ${gate.candidate} without changing the agreed behavior. ${fixChecks}`, checks)
      gateRepair = { task, token: gate.token, candidate: gate.candidate }
      integrationState.nextAction = `The host queued ${task} for a fresh unit. Follow continuation to resume within the original deadline.`
    }
    reason = 'gate-failed'
    await event('gate-failed', { ...gateRepair, commands: failedGate.failedCommands })
    await save()
    return false
  }
  // --review: a completed task's commits go to a read-only reviewer (gusta-review-task, another tool
  // first) before the next unit. P1/P2 findings become a fix task that runs next. A review without a verdict
  // is reported as not run, never as approved, and holds the merge.
  // reviewRefs: the refs of this run's reviews so far, so that no try takes the ref of another.
  const reviewOrigin = new Map(), reviewRounds = new Map(), reviewRefs = new Set()
  // A merge may give a task of this run a new number and leave its old one to another session's task.
  // The goal says which file is the task: scope, repairs and their records move to its new number.
  const goals = new Map()
  const followTasks = async () => {
    const read = async (directory) => Promise.all((await readdir(path.join(root, directory)).catch(() => [])).filter((name) => /^T\d+\..*\.md$/.test(name))
      .map(async (name) => ({ id: name.split('.')[0], goal: (sections(await readFile(path.join(root, directory, name), 'utf8')).get('goal') ?? []).join('\n').trim() })))
    const open = await read('spec/tasks')
    let archived = null
    const moves = new Map()
    for (const id of new Set([...(scope ?? []), ...made, ...finishedTasks, ...openReviews.keys(), priorityTask, repairTask].filter(Boolean))) {
      const here = open.filter((task) => task.id === id), goal = goals.get(id)
      if (!goal) { if (here[0]?.goal) goals.set(id, here[0].goal); continue }
      if (here.some((task) => task.goal === goal)) continue
      archived ??= await read('spec/tasks/done')
      const files = [...open, ...archived]
      if (files.some((task) => task.id === id && task.goal === goal)) continue
      const moved = files.filter((task) => task.goal === goal)
      if (moved.length === 1 && !goals.has(moved[0].id)) moves.set(id, moved[0].id)
    }
    if (!moves.size) return
    const to = (id) => moves.get(id) ?? id
    const rekey = (map) => { const entries = [...map].map(([id, value]) => [to(id), value]); map.clear(); for (const [id, value] of entries) map.set(id, value) }
    for (const set of [scope, made, finishedTasks]) if (set) { const ids = [...set].map(to); set.clear(); for (const id of ids) set.add(id) }
    // The line of an open review names the old number: it goes, and syncReviews writes the new one.
    for (const [id, open] of openReviews) if (moves.has(id) || moves.has(open.origin)) {
      await missing.settle(open.origin, `${open.origin} is ${to(open.origin)} now`).catch((caught) => event('inbox-error', { error: caught.message }))
      Object.assign(open, { origin: to(open.origin), lined: false })
    }
    for (const map of [goals, reviewOrigin, reviewRounds, ladder, stalled, specRepairs, specRejected, checkGates, taskParts, openReviews, reviewFixes]) rekey(map)
    for (const [id, origin] of reviewOrigin) reviewOrigin.set(id, to(origin))
    for (const [origin, fixes] of reviewFixes) reviewFixes.set(origin, fixes.map(to))
    for (const entry of gateRepairs) entry.task = to(entry.task)
    priorityTask = to(priorityTask); repairTask = to(repairTask)
    if (recovery?.taskId) recovery = { ...recovery, taskId: to(recovery.taskId) }
    if (gateRepair?.task) gateRepair = { ...gateRepair, task: to(gateRepair.task) }
    await event('tasks-renumbered', { tasks: Object.fromEntries(moves) })
  }
  // The repair tasks that reviews made, as [task, original task]. The file name tells it also to a run or a device
  // without the record of the run that made them.
  const reviewRepairs = async () => (await Promise.all(['spec/tasks', 'spec/tasks/done'].map((folder) => readdir(path.join(root, folder)).catch(() => []))))
    .flat().map((name) => name.match(REPAIR_FILE)).filter(Boolean).map(([, id, origin]) => [id, origin.toUpperCase()])
  // The planned run: and the kind: of a task, open or archived.
  const planOf = async (id) => {
    const fields = await quoteOf(id)
    return { run: runValue(fields?.get('run')), kind: TASK_KINDS.find((name) => name === fields?.get('kind')) ?? null }
  }
  // Open reviews and the owner's lines agree: a line the owner resolved releases its task, and a review whose
  // line was never written gets it. False while one could not be written: nothing may merge then.
  const syncReviews = async () => {
    if (!openReviews.size) return true
    try {
      const seen = new Set((await missing.all()).map(({ origin }) => origin))
      for (const [id, open] of openReviews) {
        if (seen.has(open.origin)) { open.lined = true; continue }
        if (open.lined) {
          openReviews.delete(id)
          mergeDue ??= id
          await event('review-released', { task: id })
          continue
        }
        await missing.add(id, redacted(open))
        open.lined = true
        await event('review-missing', { task: id, tries: open.tries })
      }
      await save()
      return true
    } catch (caught) {
      await event('inbox-error', { error: caught.message })
      return false
    }
  }
  // At the start: what the last run or another device left open. Without a record the line names the task, and it is
  // reviewed again only while the commits of its units are known.
  const adoptReviews = async () => {
    for (const { origin, entry } of await missing.all().catch(() => [])) {
      const id = entry.refs.findLast((ref) => taskParts.has(ref))
      if (id && ![...openReviews.values()].some((open) => open.origin === origin)) openReviews.set(id, { origin, rounds: null, worker: null, tries: [], lined: true })
    }
    for (const [id, { origin, rounds }] of openReviews) {
      reviewOrigin.set(id, origin)
      if (Number.isSafeInteger(rounds)) reviewRounds.set(origin, rounds)
    }
    await syncReviews()
  }
  const routeReview = async (id, worker, avoid = []) => {
    const limits = await limitsNow()
    return routeUnit({ role: 'reviewer', recommended: (await planOf(id)).run, worker, policy, usage: limits.usage, pace: limits.pace, unused: limits.unused, fiveHour: limits.fiveHour, models, avoid,
      explicit: { tool: options.reviewerProvider ?? explicit.tool, model: options.reviewerModel ?? null, effort: options.reviewerEffort ?? explicit.effort }, blocked: [...limitBlocks(limits.held), ...signedOut] })
  }
  // The original task of a review repair, else the task itself.
  const originOf = async (id) => reviewOrigin.get(id) ?? (await reviewRepairs()).find(([repair]) => repair === id)?.[1] ?? id
  const riskOf = async (id, parts, decided) => loopReviewRisk({ files: await partFiles(root, parts), touches: await touchesOf(id), decided })
  // Reviews every commit of a finished task. A try that fails or changes the commit is followed by one more at once, on
  // another route when one can run. again: one try of a review that is open already. Without a verdict the review stays
  // open and its line holds the merge (ARCH-55). True when nothing holds the task any more, or its findings do.
  const reviewTask = async (taskId, { worker = null, brief = null, again = false } = {}) => {
    const { parts: all, decided } = taskParts.get(taskId) ?? { parts: [], decided: false }
    const { held: parts, lost } = await heldParts(root, all, 'HEAD')
    if (!parts.length && !lost.length) return false
    const origin = await originOf(taskId)
    // One range is reviewed as base and commit. With several, the job lists them: what lies between belongs to others.
    const baseCommit = parts[0]?.base ?? null, commit = parts.at(-1)?.head ?? null, ranges = parts.length > 1 ? { ranges: parts } : {}
    const reasons = await riskOf(taskId, parts, decided)
    const record = { unit: count, task: taskId, base: baseCommit, commit, ...ranges, ...(lost.length ? { lost } : {}), ...(reasons.length ? { reasons } : {}) }
    const settle = async (log) => {
      // Two tries: a line that stays would hold the merge after the verdict.
      if (openReviews.has(taskId)) await metadataStep('review-line', () => missing.settle(origin, log)).catch(() => {})
      openReviews.delete(taskId)
      mergeDue ??= taskId
      await save()
      return true
    }
    if (parts.length && options.review === 'risky' && !reasons.length) { reviews.push({ ...record, verdict: 'skipped' }); return settle(`${taskId}: no risk that needs a review`) }
    const repairs = (await reviewRepairs()).filter(([, of]) => of === origin).map(([id]) => id)
    const rounds = reviewRounds.get(origin) ?? repairs.length
    if (!openReviews.has(taskId)) openReviews.set(taskId, { origin, rounds, worker, tries: [], lined: false })
    // On record before the review starts: a host that vanishes in it leaves the task known as not reviewed.
    await save()
    const open = openReviews.get(taskId)
    const missed = async (reason, more = {}) => {
      const { ms, ...told } = more
      reviews.push({ ...record, ...more, verdict: 'not-run', reason })
      if (!open.lined) open.tries.push({ reason, route: more.route ?? null })
      await event('unit-review', { unit: count, task: taskId, ...told, verdict: 'not-run', reason })
    }
    // The closing window belongs to the gate and its repairs: a review there would only be cut.
    const room = () => deadline - reserve.ms - deps.now()
    const tryReview = async (n, route) => {
      const started = deps.now(), reviewed = await checkoutNow(), suffix = reviewRefs.size ? `-review-${reviewRefs.size + 1}` : '-review'
      reviewRefs.add(suffix)
      const job = { schemaVersion: 1, role: 'reviewer', mode: 'autopilot', workspace: root, tag: options.tag, attempt: `loop-${options.tag}-${runId.slice(0, 8)}-${count}`, taskId, tasks: [taskId],
        baseCommit, commit, ...ranges, ...(reasons.length ? { risk: { reasons } } : {}), brief, route, cliCommand: [process.execPath, cli], permissionMode: 'acceptEdits', headlessMcp: mcp, hostManaged: true }
      await tell(taskId, 'review')
      // A repeated try ends with the work window. The first one can use the time up to the deadline.
      const receipt = await deps.execute({ ...options, ...appliedConfig }, job, directory, { stopFile, deadline, signal: controller.signal, timeoutMs: Math.min(timeoutMs, Math.max(1, again || n > 1 ? room() : deadline - deps.now())) })
      await tellSignIn(receipt, route, started)
      // A reviewer is read-only: anything it left in the tree is kept aside, not reviewed work.
      const moved = await restoreReviewed(taskId, reviewed, await keepLeftover(taskId, 'review', suffix), suffix)
      return { receipt, moved, ms: deps.now() - started }
    }
    let receipt = null, route = null, ms = 0
    if (!parts.length) { if (!again) await missed('the branch no longer holds its commits') }
    else if (stopped) await missed(`stopped before the review (${stopReason})`)
    else for (let n = 1, before = null; n <= (again ? 1 : 2); n++) {
      if (room() < MIN_UNIT_MS) { if (n === 1 && !again) await missed('closing window'); break }
      const routed = options.adapter ? null : await routeReview(taskId, open.worker, before ? [before] : [])
      const reviewRoute = routed ? routeRecord(routed) : null
      if (routed && !reviewRoute) { if (n === 1) await missed('no reviewer route'); break }
      const label = reviewRoute ? runLabel(reviewRoute) : 'adapter'
      const tried = await tryReview(n, reviewRoute), { stopped: cause = null } = tried.receipt
      // Its verdict may rest on its own changes, so it does not count.
      if (tried.moved) await missed(`the reviewer changed the commit or branch, kept on ${tried.moved}`, { route: label, ref: tried.moved, ms: tried.ms })
      else if (tried.receipt.exitCode !== 0 || !tried.receipt.result?.verdict) await missed(cause ?? (terminated(tried.receipt) ? 'signal' : null) ?? tried.receipt.error ?? 'no result', { route: label, ms: tried.ms })
      else { ({ receipt, ms } = tried); route = label; break }
      // A stop, the deadline or a signal ended it: no second try, and the closing writes the line.
      if (stopped || controller.signal.aborted || (cause && !CUT.has(cause)) || terminated(tried.receipt) || deps.now() >= deadline || await present(stopFile)) return false
      before = reviewRoute
    }
    if (!receipt) {
      if (!stopped) await syncReviews()
      return false
    }
    const blocking = (receipt.result.findings ?? []).filter((finding) => ['P1', 'P2'].includes(finding.priority))
    const entry = { ...record, route, verdict: receipt.result.verdict, summary: receipt.result.summary, findings: receipt.result.findings ?? [], ms }
    if (blocking.length) {
      const round = rounds + 1
      reviewRounds.set(origin, round)
      if (round > REVIEW_FIX_ROUNDS) {
        entry.parked = true
        const where = blocking.map((finding) => `${finding.priority} ${finding.where}`).join(', ').slice(0, 160)
        await addLine('reviewRemains', 'parked', [origin], [`${origin}: findings remain after ${REVIEW_FIX_ROUNDS} fix rounds of the review (${where}); decide how to proceed [${reviewRemains(origin)}]`,
          `${origin}: 리뷰 수리를 ${REVIEW_FIX_ROUNDS}번 한 뒤에도 지적이 남았다(${where}). 어떻게 이어 갈지 정해야 한다 [${reviewRemains(origin)}]`])
          .catch((caught) => event('inbox-error', { error: caught.message }))
      } else {
        const notes = [`Review of ${taskId} (${partsText(parts)}, ${route}): ${String(receipt.result.summary).replace(/\s+/g, ' ').slice(0, 300)}`,
          ...blocking.map((finding) => `${finding.priority} ${finding.where}: ${String(finding.message).replace(/\s+/g, ' ')}`)]
        // The files name also the fix tasks that another device made.
        const fixes = [...new Set([...(reviewFixes.get(origin) ?? []), ...repairs])]
        notes.push(...repairHistory(await Promise.all(fixes.map(async (id) => {
          const file = await taskText(id)
          return { id, asked: askedFindings(file?.text ?? '') || `the review findings of ${origin}`, outcome: file?.archived ? taskOutcome(file.text) : null }
        }))))
        entry.fix = await queueRepair(reviewRepair(origin), `Fix review findings of ${taskId}`, `Fix the P1/P2 review findings of ${taskId}'s commits ${partsText(parts)}; keep its accepted behavior.`, notes,
          { gate: false, ...await planOf(taskId), acceptance: 'Each P1/P2 finding in impl notes is fixed with a regression test where appropriate, or answered with evidence in result.' })
        reviewOrigin.set(entry.fix, origin)
        reviewFixes.set(origin, [...fixes, entry.fix])
      }
    }
    reviews.push(entry)
    taskParts.delete(taskId)
    // The fix task or the line of the findings holds the merge by now, so the line of the missing verdict can go.
    await settle(`${taskId}: the review gave its verdict (${entry.verdict})`)
    await event('unit-review', { unit: count, task: taskId, route, verdict: entry.verdict, findings: entry.findings.length, ...(entry.fix ? { fix: entry.fix } : {}), ...(entry.parked ? { parked: true } : {}) })
    return true
  }
  // One more try of each open review: before the first unit (start) and before the closing. The closing repeats none
  // that the start tried when no unit ran since: nothing changed in between.
  const reviewTries = { start: new Set(), closing: new Set() }
  // True when the boundary has to look again: a fix task is next, or a stop came.
  const reviewOpen = async (when) => {
    if (!options.review || !openReviews.size) return false
    await syncReviews()
    const next = priorityTask
    let settled = false
    for (const id of [...openReviews.keys()]) {
      if (stopped || await present(stopFile)) break
      if (reviewTries[when].has(id) || (!count && reviewTries.start.has(id))) continue
      reviewTries[when].add(id)
      const coordination = await coordNow(), parts = taskParts.get(id)?.parts ?? []
      const brief = parts.length ? await vibeBrief({ targetRoot: root, task: id, diffBase: parts[0].base, coordination: { branch: coordination.branch, commit: coordination.commit, inbox: coordination.sessions.inbox, settled: coordination.settled, ...(coordination.error ? { error: coordination.error } : {}) } }).catch(() => null) : null
      settled = await reviewTask(id, { brief, again: true }) || settled
    }
    if (settled && !stopped) await mergeFinished()
    return stopped || priorityTask !== next
  }
  // The uncommitted reports another session has here, including any separately staged versions.
  let otherReports = new Map()
  const readReports = async () => {
    const entries = (await git(root, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', REPORTS])).split('\0').filter(Boolean)
    if (!entries.length) return new Map()
    const staged = new Map()
    for (const row of (await git(root, ['ls-files', '--stage', '-z', '--', REPORTS])).split('\0').filter(Boolean)) {
      const file = row.slice(row.indexOf('\t') + 1)
      staged.set(file, (staged.get(file) ?? '') + row + '\0')
    }
    return new Map(await Promise.all(entries.map(async (entry) => {
      const file = entry.slice(3)
      const content = await readFile(path.join(root, file)).catch((caught) => { if (caught.code === 'ENOENT') return null; throw caught })
      return [file, { content, staged: staged.get(file) ?? '', status: entry.slice(0, 2) }]
    })))
  }
  // An unfinished unit's uncommitted changes must block neither the next unit nor the gate. They are
  // kept as a commit on a ref beside the branch (never on it; a staged-only version is its second
  // parent), the tree returns to HEAD, and the next fresh unit gets the snapshot to restore. The work
  // copy carries the ref to the remote (loop-remote.mjs). A report that was there before the unit stays as it was.
  const keepLeftover = async (task, cause, suffix = '') => {
    // Quit the operation without resetting the index or changing the files about to be saved.
    const operation = await gitOperation(root)
    const command = { MERGE_HEAD: 'merge', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert' }[operation]
    if (command) await git(root, [command, '--quit'])
    const reports = await readReports()
    const unchanged = [...otherReports].filter(([file, was]) => {
      const now = reports.get(file)
      return now?.status === was.status && now.staged === was.staged && (now.content === was.content || now.content !== null && was.content !== null && now.content.equals(was.content))
    }).map(([file]) => file)
    if (!await dirty() && reports.size === unchanged.length && otherReports.size === unchanged.length) return null
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    const { index, tree } = await snapshotTrees(root, unchanged)
    const parents = [head]
    if (index && index !== tree && index !== (await git(root, ['rev-parse', 'HEAD^{tree}'])).trim()) parents.push((await git(root, ['commit-tree', index, '-p', head, '-m', `vibe ${options.tag} unit ${count}: staged`])).trim())
    const commit = (await git(root, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', `vibe ${options.tag} unit ${count} ${task ?? '-'}: ${cause}`])).trim()
    const ref = `refs/gusta/units/${options.tag}/${runId.slice(0, 8)}-${count}${suffix}`
    await git(root, ['update-ref', ref, commit])
    const files = (await git(root, ['diff', '--name-only', head, commit])).trim().split('\n').filter(Boolean)
    const scope = ['--', '.', ...[...otherReports.keys()].map((file) => `:(exclude,literal)${file}`)]
    const conflicts = (await git(root, ['diff', '--name-only', '--diff-filter=U', '-z', ...scope])).split('\0').filter(Boolean)
    // Restore cannot remove a path absent from HEAD while its index entry is unmerged.
    // The snapshot is already safe, so collapse just those entries before restoring the scope.
    if (conflicts.length) await git(root, ['update-index', '--add', '--remove', '--', ...conflicts])
    const untracked = (await git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...scope])).split('\0').filter(Boolean)
    await git(root, ['restore', '--source=HEAD', '--staged', '--worktree', ...scope])
    if (untracked.length) await git(root, ['clean', '-f', '--quiet', '--', ...untracked.map((file) => `:(literal)${file}`)])
    for (const [file, { content, staged }] of otherReports) {
      if (unchanged.includes(file)) continue
      // Clear all stages before restoring the original index entry, if it had one.
      await gitInput(root, ['update-index', '-z', '--index-info'], `0 ${'0'.repeat(head.length)}\t${file}\0${staged}`)
      if (content === null) { await rm(path.join(root, file), { force: true }); continue }
      await mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await writeFile(path.join(root, file), content)
    }
    const snapshot = { ref, commit, base: head, task, cause, unit: count, files: files.slice(0, 20), fileCount: files.length }
    snapshots.push(snapshot)
    await event('unit-leftover', { unit: count, task, cause, ref, files: files.length })
    return snapshot
  }
  const checkoutNow = async () => ({ branch: (await git(root, ['symbolic-ref', '--quiet', 'HEAD'], [1]))?.trim() ?? null,
    head: (await git(root, ['rev-parse', 'HEAD'])).trim() })
  // A commit or branch switch of a reviewer goes to a local ref, and the checkout returns to where the
  // review started. Returns that ref, or null when neither moved. leftover: its files, already set aside.
  const restoreReviewed = async (task, from, leftover, suffix) => {
    const now = await checkoutNow()
    if (now.branch === from.branch && now.head === from.head) return null
    const ref = leftover?.ref ?? `refs/gusta/units/${options.tag}/${runId.slice(0, 8)}-${count}${suffix}`
    let held = leftover?.commit ?? now.head
    // A commit made on the branch before switching away is not under HEAD.
    const tip = from.branch ? (await git(root, ['rev-parse', '--verify', '--quiet', from.branch], [1]))?.trim() : null
    if (tip && tip !== from.head && tip !== now.head) held = (await git(root, ['commit-tree', `${held}^{tree}`, '-p', held, '-p', tip, '-m', `vibe ${options.tag} unit ${count} ${task}: review`])).trim()
    await git(root, ['update-ref', ref, held])
    if (leftover) leftover.commit = held
    if (from.branch) await git(root, ['symbolic-ref', 'HEAD', from.branch])
    else await git(root, ['update-ref', '--no-deref', 'HEAD', from.head])
    await git(root, ['reset', '--hard', '--quiet', from.head])
    const restored = await checkoutNow()
    if (restored.branch !== from.branch || restored.head !== from.head) throw new SkillPackageError('리뷰어가 바꾼 commit·브랜치를 되돌리지 못했습니다.', [ref])
    return ref
  }
  // A unit that wrote a secret value into the repository — committed or not — keeps none of it on the
  // branch: everything it left goes to one local ref (never pushed), the branch returns to where the
  // unit started, and its task waits for the owner while the run goes on with the others.
  const setAsideLeak = async (from, task) => {
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    const commits = await secretGuard.commits(from, head), files = await secretGuard.files()
    if (!commits.length && !files.length) return null
    const leftover = await keepLeftover(task, 'secret-leak', '-leak')
    const ref = leftover?.ref ?? `refs/gusta/units/${options.tag}/${runId.slice(0, 8)}-${count}-leak`
    if (!leftover) await git(root, ['update-ref', ref, head])
    if (head !== from) await git(root, ['reset', '--hard', '--quiet', from])
    if ((await secretGuard.files()).length || (await git(root, ['rev-parse', 'HEAD'])).trim() !== from) throw new SkillPackageError('secret 값을 쓴 작업을 브랜치에서 떼어 내지 못했습니다.', [ref])
    const where = [...new Set([...commits.flatMap((entry) => entry.files), ...files.map((entry) => entry.file)])]
    const record = { unit: count, task, secrets: [...new Set([...commits, ...files].flatMap((entry) => entry.ids))], commits: commits.length, files: where.slice(0, 20), fileCount: where.length, ref, parked: false }
    secretLeaks.push(record)
    await event('secret-leak', record)
    if (task) {
      await parkTask(task, null, [`a unit wrote the value of secret ${record.secrets.join(', ')} into the repository (${where.slice(0, 3).join(', ') || 'a commit message'}${where.length > 3 ? ` and ${where.length - 3} more` : ''}); its work was set aside on this device at ${ref} and nothing was published. Check how the task uses the secret, then resolve this line to run it again.`,
        `단위 세션이 secret ${record.secrets.join(', ')}의 값을 저장소에 썼다(${where.slice(0, 3).join(', ') || '커밋 메시지'}${where.length > 3 ? ` 외 ${where.length - 3}개` : ''}). 그 작업은 이 기기의 ${ref}에 따로 두었고 아무것도 내보내지 않았다. 태스크가 secret을 어떻게 쓰는지 확인한 뒤 이 줄을 해소하면 다시 실행한다.`], 'secretLeak')
      record.parked = true
    }
    return record
  }
  // The file of a task, open or archived, as { text, archived }, or null.
  const taskText = async (id) => {
    for (const folder of ['spec/tasks', 'spec/tasks/done']) {
      const name = (await readdir(path.join(root, folder)).catch(() => [])).find((entry) => entry.startsWith(`${id}.`) && entry.endsWith('.md'))
      if (name) return { text: await readFile(path.join(root, folder, name), 'utf8'), archived: folder.endsWith('done') }
    }
    return null
  }
  // The fields of a task's quote line (open or archived), or null.
  const quoteOf = async (id) => {
    const file = await taskText(id)
    return file && quoteFields(quoteLine(file.text) ?? '')
  }
  // A task file's declared touches, [] when it declares none.
  const touchesOf = async (id) => String((await quoteOf(id))?.get('touches') ?? '').split(/\s+/).filter((entry) => entry && entry !== '-')
  // Checked acceptance of a task file (open or archived) in the working tree: a unit's progress on it.
  const acceptedOf = async (id) => {
    if (!TASK_ID.test(id ?? '')) return 0
    for (const folder of ['spec/tasks', 'spec/tasks/done']) {
      const name = (await readdir(path.join(root, folder)).catch(() => [])).find((file) => file.startsWith(`${id}.`) && file.endsWith('.md'))
      if (name) return ((await readFile(path.join(root, folder, name), 'utf8').catch(() => '')).match(/^\s*- \[v\]/gm) ?? []).length
    }
    return 0
  }
  // A dirty tree at start is never adopted, except what this tag's previous run left from its last
  // unit (a host from before unit snapshots, or one stopped at that boundary): HEAD still matches that
  // unit's end apart from report files. The work becomes that unit's snapshot for a continuation.
  const adoptLeftover = async () => {
    const last = previous?.dispatches?.findLast?.((entry) => entry.head)
    if (!last?.head || !TASK_ID.test(last.task ?? '') || !inScope(last.task)) return null
    const moved = await changedSince(last.head).catch(() => null)
    if (moved === null || moved.length) return null
    const leftover = await keepLeftover(last.task, 'previous-run', '-adopted')
    if (!leftover) return null
    const snapshot = { ref: leftover.ref, commit: leftover.commit, base: leftover.base, files: leftover.files, fileCount: leftover.fileCount }
    if (recovery?.taskId === last.task) recovery = { ...recovery, snapshot }
    else {
      const rung = { ...(ladder.get(last.task) ?? { cuts: 0, split: false }) }
      rung.cuts++
      ladder.set(last.task, rung)
      recovery = { reason: nextRung(rung) === 'park' ? 'interrupted' : nextRung(rung), cause: 'previous-run', taskId: last.task, cuts: rung.cuts, split: rung.split, snapshot }
    }
    priorityTask = last.task
    await event('leftover-adopted', { task: last.task, ref: leftover.ref, files: leftover.fileCount, from: previous.runId ?? null })
    return leftover
  }
  const archived = async (task) => (await git(root, ['ls-tree', '--name-only', 'HEAD', 'spec/tasks/done/'])).split('\n').some((file) => path.posix.basename(file).startsWith(`${task}.`))
  // A request has no assigned ID at dispatch. Bind a self-claimed task to that same
  // dispatch before recording its checks and review ranges, even after a restart.
  const adoptRequest = async (from, to, result, review = options.review) => {
    const archives = new Set(), created = await madeTasks(context, from, to, archives)
    const claimedTask = created.length === 1 && await claimed(created[0]) ? created[0] : null
    // A claim or an archive identifies implementation even if the unit left no receipt.
    // Without either, a parked planner must resume publication before handing off.
    if (!claimedTask && !archives.size && ['parked', 'no_work'].includes(result?.outcome)) return from !== to ? { from } : {}
    if (!created.length && (result?.outcome !== 'completed' || result.id == null)) {
      // A sync alone advances HEAD without starting this request's plan. Keep
      // the planning instructions unless there is work of our own to resume.
      return from !== to && (await unitParts(context, from, to)).length ? { from } : {}
    }
    if (result?.outcome !== 'completed' && !archives.size && !await requestPublished(context, from, to, created)) return { from }
    const committed = async head => ({ head, state: await git(root, ['show', `${head}:spec/STATE.md`]) })
    const plan = await requestTasks(root, await committed(from), await committed(to), result?.id, created, archives)
    for (const id of created) made.add(id)
    for (const id of plan.tasks) scope.add(id)
    requestPlanned = true
    recovery = null
    await event('request-planned', { unit: count, tasks: [...scope] })
    const task = plan.closed ?? claimedTask
    if (task) {
      startChecks(task, from, review)
      if (task === claimedTask) checkGates.get(task).selfClaimed = true
    }
    return { adopted: { task, closed: plan.closed } }
  }
  // A cut unit had closed its task: settleCut looks at the close. left: the recovery that unit worked on. The repair of a
  // rejected close goes on when the close is still not in order.
  const leaveClose = (cut, { review = null, left, leftover }) => {
    openUnit = null
    cutClose = { ...cut, review, ...(leftover ? { snapshot: kept(leftover) } : {}) }
    if (left) recovery = left.reason === 'spec-gate' ? resumed(left, cut.task, leftover, cut.route) : null
  }
  // The unit that a restart of the machine cut with its host: no process of it is left, so what it committed and what
  // lies in the tree since its start are its own. Its task or its request goes first, on the rung and the route it had. A
  // task that it closed is not done again: settleCut looks at the close. A land conflict is met anew at the next boundary.
  // openUnit goes in the same step that sets what replaces it. A return that hands nothing on leaves it: the caller drops it
  // once the tree is clean, and files that stay refuse the start with the unit still on record.
  const adoptCut = async (cut) => {
    const { head, start = head, dispatch, route, subject } = cut
    let task = cut.task, own = TASK_ID.test(task ?? '')
    if (await git(root, ['merge-base', '--is-ancestor', head, 'HEAD'], [1, 128]) === null) return
    if (secretGuard.names.length) {
      await secretGuard.redactFile(path.join(directory, `${dispatch}.log`)).catch(() => {})
      let leaked
      try { leaked = await setAsideLeak(start, own ? task : null) } catch (caught) {
        secretLeak = { unit: count, task: task ?? null, branch: context.workspace.git.branch ?? null, error: caught.message }
        await event('secret-leak', secretLeak)
        throw caught
      }
      if (leaked) {
        // As after any unit: its task waits for the owner, and without a task the run ends.
        if (own && recovery?.taskId === task) recovery = null
        if (own && priorityTask === task) priorityTask = null
        if (!leaked.parked) reason = 'secret-leak'
        openUnit = null
        since = (await git(root, ['rev-parse', 'HEAD'])).trim()
        return
      }
    }
    const now = (await git(root, ['rev-parse', 'HEAD'])).trim()
    let planning = subject === 'request' && requestText && !requestPlanned && cut.digest === requestDigest
    const { adopted, from: planFrom } = planning ? await adoptRequest(head, now, null, cut.review ?? options.review) : {}
    if (adopted) {
      planning = false
      task = adopted.task
      own = Boolean(task)
      cut = { ...cut, task, subject: undefined }
    }
    const closed = own && await archived(task)
    if (own) {
      await recordTask(task, { head, inbox: [] }, { head: now, inbox: await inboxNow() }, cut.runs ?? lastTaskRuns(await checkRuns(directory, cut.dispatch)))
      openUnit = { ...cut, head: now }
    }
    if (own ? !closed && !inScope(task) : !planning && subject !== 'land-conflict') return
    const leftover = await keepLeftover(own ? task : null, 'signal', '-adopted')
    if (planning) { recovery = resumedRequest(recovery?.reason === 'request' ? recovery : null, { from: planFrom, leftover, route }); openUnit = null }
    else if (own) {
      const left = recovery?.taskId === task ? recovery : null
      if (closed) leaveClose(cut, { review: cut.review, left, leftover })
      else { recovery = resumed(left, task, leftover, route); priorityTask = task; openUnit = null }
    }
    if (leftover) await event('leftover-adopted', { task: task ?? null, ref: leftover.ref, files: leftover.fileCount, from: previous.runId ?? null })
  }
  // The recovery for the unit that goes on planning the request. from: where the planning commits of the cut one start.
  const resumedRequest = (left, { from, leftover, route }) => ({ ...resumed(left ?? { reason: 'request', request: requestText }, null, leftover, route), ...(from ? { from } : {}) })
  const kept = (snapshot) => snapshot && { ref: snapshot.ref, commit: snapshot.commit, base: snapshot.base, files: snapshot.files, fileCount: snapshot.fileCount }
  // Keep checks and review ranges together, including the first unit and a cut host's last one.
  const recordTask = async (id, before, after, runs) => {
    const checked = checkGates.get(id)
    if (checked) {
      checked.runs = mergeRuns(checked.runs, runs)
      checked.code ||= (await git(root, ['diff', '--name-only', before.head, after.head])).split('\n').some((file) => file && !file.startsWith('spec/'))
    }
    await recordParts(id, before, after, checked?.repairs ? checked.base : null)
  }
  // A closed task before anything of it merges: its spec close, its own checks (ARCH-41), then its review. entry: the
  // record of its unit, reported: the task ID that one named. lint: the errors before the unit, state: the STATE it started with.
  const settleClose = async (id, { entry, reported = id, lint, state, snapshot = null, worker, brief = null }) => {
    const checked = checkGates.get(id)
    entry.specGate = await specGate(root, id, { lint: deps.lint, baseline: lint })
    if (reported !== id) {
      entry.specGate.violations.unshift(`reported task id ${reported || '(none)'} does not match assigned task ${id}`)
      entry.specGate.ok = false
    }
    if (!entry.specGate.ok) {
      specRejected.set(id, entry.specGate.violations)
      recovery = await specFailed(id, entry.specGate.violations)
      if (!recovery) entry.parked = true
      else if (snapshot) recovery.snapshot = snapshot
      return
    }
    specRejected.delete(id)
    if (checked) entry.checkGate = await checkGate(id, state)
    if (entry.checkGate?.held) {
      recovery = entry.checkGate.recovery
      if (entry.checkGate.parked) entry.parked = true
      if (recovery && snapshot) recovery.snapshot = snapshot
      delete entry.checkGate.recovery
      return
    }
    if (checked?.broken) await settleBroken(await brokenLines(id), `${id} repaired the task check it broke`)
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    mergeDue = id
    checkGates.delete(id)
    for (const snapshot of snapshots) if (snapshot.task === id && snapshot.handed && !snapshot.dropped) { await git(root, ['update-ref', '-d', snapshot.ref]); snapshot.dropped = true }
    // The unit stays on record until its review is: a host that vanishes before that leaves the close to settleCut.
    if (options.review) await reviewTask(id, { worker, brief })
    else if (checked?.review) await holdReview(id, checked.review, worker)
    openUnit = null
    turn.finish(id); lastFinished = id; finishedTasks.add(id)
    unmerged.set(id, head)
    if (!deps.integration || !context.branches.integration) await tellIntegrated()
  }
  // A closed task that nobody can review now: its review is open, so its line holds the merge (ARCH-55).
  const holdReview = async (id, review, worker) => {
    const { parts, decided } = taskParts.get(id) ?? { parts: [] }
    if (!review || !parts.length || openReviews.has(id) || (review === 'risky' && !(await riskOf(id, parts, decided)).length)) return
    openReviews.set(id, { origin: await originOf(id), rounds: null, worker: worker ?? null, tries: [], lined: false })
  }
  // The close that a cut unit committed and no host looked at. Nothing merges before this. entry: the record of that unit,
  // when this run started it.
  const settleCut = async (entry = {}) => {
    const { task: id, head, start = head, lint = [], route, review, snapshot } = cutClose, repair = recovery?.reason === 'spec-gate' && recovery.taskId === id ? recovery : null
    // A repair of the close that was cut goes on, and is no second failure.
    if (!repair || (await specGate(root, id, { lint: deps.lint, baseline: lint })).ok) {
      recovery = repair ? null : recovery
      await settleClose(id, { entry, lint, state: await git(root, ['show', `${start}:spec/STATE.md`]), snapshot, worker: route })
      if (options.review) reviewTries.start.add(id)
      else if (mergeDue === id) {
        // This run reviews nothing, and the hold of the run that did stands.
        await holdReview(id, review, route)
        await syncReviews()
      }
    }
    cutClose = null
    await save()
  }
  // What the inbox line of a task that stops with a failure it added, or one nobody compared, says, as [English,
  // Korean], or null. Its claim no longer holds the merge then, whichever way it stopped: unfinishedWork reads this line
  // instead.
  const brokenCheck = (id) => {
    const { base: from, broken } = checkGates.get(id) ?? {}
    if (!broken) return null
    const { commit, failures, failuresKo = failures, unknown } = broken, before = from.slice(0, 12)
    // unfinishedWork finds the commit by checkRemains, so a line without an added failure carries it too.
    const held = checkRemains(commit), hold = mergeHold(options.tag)
    return [[...(failures ? [`A check the task broke still fails [${held}]: ${failures}. These failures are absent on ${before}, the commit before the task.`] : []),
      ...(unknown ? [`A failed check was not compared with the commit before the task: ${unknown}. The task may have added that failure${failures ? '' : `, so it is held [${held}]`}.`] : []),
      `Nothing of session ${options.tag} merges until this line is resolved [${hold}]: repair the failure on its branch first, or resolve it to accept the failure.`].join(' '),
    [...(failures ? [`태스크가 깨뜨린 검사가 아직 실패한다 [${held}]: ${failuresKo}. 태스크 전 커밋 ${before}에는 없던 실패다.`] : []),
      ...(unknown ? [`실패한 검사를 태스크 전 커밋과 비교하지 못했다: ${unknown}. 태스크가 만든 실패일 수 있다${failures ? '' : `. 그래서 병합을 보류한다 [${held}]`}.`] : []),
      `이 줄을 해소하기 전에는 세션 ${options.tag}의 작업이 합쳐지지 않는다 [${hold}]. 그 브랜치에서 먼저 실패를 고치거나, 줄을 해소해 실패를 받아들인다.`].join(' ')]
  }
  // The open lines that hold the merge of this session for a failed check of the task.
  const brokenLines = async (id) => (await inboxNow()).filter((entry) => entry.refs.includes(id) && heldCommit(entry.text, options.tag))
  const settleBroken = async (lines, log) => {
    if (lines.length) await deps.inbox({ targetRoot: root, step: 'resolve', tag: options.tag, id: lines.map((entry) => entry.id), log })
  }
  // The failure in a line of its own, unless one is open. A wait or a replan ends without settling it, in
  // whichever run that happens. suggest: the line holds the merge, not the task, which still has to be repaired.
  const recordBroken = async (id, kind = 'suggest') => {
    const text = brokenCheck(id)
    if (text && !(await brokenLines(id)).some((entry) => heldCommit(entry.text, options.tag) === checkGates.get(id).broken.commit)) await addLine('brokenCheck', kind, [id], text)
  }
  // A unit can give the claim back itself: a replan puts the task to todo behind another one.
  const claimed = async (id) => tableRows(sections(await readFile(stateFile, 'utf8')).get('tasks') ?? [])
    .some(([row, ...cells]) => row === id && cells.some((cell) => /^doing@/.test(cell) && cell.split('.')[1] === options.tag))
  // The last rung: a task still unfinished after a continuation and a split waits for the owner.
  // why replaces that reason for other repeated failures (a spec close that failed its repair), whose line is then named too.
  const parkTask = async (id, snapshot, why = null, line = 'unitsEnded') => {
    const remains = brokenCheck(id), older = remains ? await brokenLines(id) : []
    const said = why ?? [`units kept ending before finishing it, after a continuation and a split${snapshot ? `; last attempt kept at ${snapshot.ref}` : ''}. Needs a smaller split or a longer --timeout-ms.`,
      `이어서 하기와 나누기 뒤에도 단위 세션이 끝내지 못하고 멈췄다${snapshot ? `(마지막 시도는 ${snapshot.ref}에 있다)` : ''}. 더 작게 나누거나 --timeout-ms를 늘려야 한다.`]
    const lang = await ownerLang()
    const text = `${inLang(said, lang)}${remains ? ` ${inLang(remains, lang)}` : ''}`.replace(/\s+/g, ' ').trim()
    // One line in the owner's inbox on the coordination branch: no file changes, nothing to commit.
    await addLine(line, 'parked', [id], text)
    await settleBroken(older, `${id} parked: its line names the task check it broke`)
    await event('task-parked', { task: id, snapshot: snapshot?.ref ?? null, ...(why ? { why: inLang(why) } : {}) })
    await releaseTask(id)
  }
  // A parked task is nobody's: its doing claim (task file, STATE row, this session's row) is given
  // back, so the session can submit ready and the landed work carries no claim without a worker.
  const releaseTask = async (id) => {
    try {
      const files = await releaseTaskFiles(root, id, options.tag)
      if (files) {
        await git(root, ['add', '--', ...files])
        await git(root, ['commit', '--quiet', '--only', '-m', `vibe ${options.tag}: release parked ${id}`, '--', ...files])
        await event('task-released', { task: id })
      }
      await deps.beat({ targetRoot: root, tag: options.tag, doing: '-' })
    } catch (caught) { await event('task-release-error', { task: id, error: caught.message }) }
  }
  // Tasks nobody starts now (heldEntries).
  const heldRefs = async () => new Set((await heldNow()).flatMap((entry) => entry.refs))
  // What the receipt needs that only the end of the run shows, read once after the close with no
  // model: the tasks in scope still in STATE (not another session's), the waits and held tasks in the
  // inbox, and — only when everything else ended cleanly — the spec errors left. An unreadable fact stays null.
  const objectiveFacts = async () => {
    const text = await readFile(stateFile, 'utf8').catch(() => null)
    let tasksLeft = null, needs = {}, waits = [], held = [], parked = [], untasked = null, agentChecks = null
    try {
      const seen = await coordNow(), foreign = foreignTasks(text ?? '', seen.doc, options.tag), inbox = inboxEntries(seen.doc.inbox)
      if (text !== null && !seen.error) {
        const local = summarizeState(text)
        const active = new Set(local.tasks.map(({ id }) => id).filter((id) => TASK_ID.test(id ?? '') && inScope(id)))
        // A vanished STATE row without an archive cannot prove a scoped task finished.
        const expected = new Set([...(scope ?? initialIds), ...active])
        const done = new Set((await readdir(path.join(root, 'spec/tasks/done')).catch((error) => {
          if (error.code === 'ENOENT') return []
          throw error
        })).filter((name) => name.endsWith('.md')).map((name) => name.split('.')[0]))
        tasksLeft = [...expected].filter((id) => (scope || !foreign.has(id)) && (active.has(id) || !done.has(id)))
        // The open prerequisites outside this run, for the owner to see what a task left waits for.
        const open = new Set(local.tasks.map(({ id }) => id))
        needs = Object.fromEntries(local.tasks.filter(({ id }) => scope && tasksLeft.includes(id)).map(({ id, dep }) => [id, depIds(dep).filter((other) => open.has(other) && !inScope(other))]).filter(([, ids]) => ids.length))
        untasked = scope ? Boolean(requestText && !requestPlanned) : Boolean(local.pending.length || local.reviews.length || local.ideation.length)
      }
      const owned = new Set([...initialIds, ...dispatches.map(({ task }) => task)])
      const scoped = (entry) => entry.refs.filter((ref) => TASK_ID.test(ref) && (scope ? scope.has(ref) : !foreign.has(ref)))
      parked = inbox.filter((entry) => entry.kind === 'parked').flatMap(scoped).filter((ref) => scope || owned.has(ref))
      waits = inbox.filter((entry) => entry.kind === 'waiting').flatMap(scoped)
      held = heldEntries(seen.doc).flatMap(scoped)
    } catch { tasksLeft = null }
    let specErrors = null
    if (closedOk && CLEAN_ENDS.includes(ended) && !error) try { specErrors = (await deps.lint({ targetRoot: root })).errors.length + (await deps.closeIssues(root)).length + specRejected.size } catch { /* unknown stays null */ }
    try {
      agentChecks = integrationState && !integrationState.unfinished ? (integrationState.postLand ?? []).map((entry) => entry.id) : unitChecks(dispatches).filter((entry) => entry.required && entry.status !== 'pass').map((entry) => entry.id)
    } catch { /* an invalid set of checks cannot prove completion */ }
    return { tasksLeft, needs, waits, held, parked, untasked, agentChecks, specErrors }
  }
  // A kit that has spent a secret's cap starts no more of its tasks: they are parked once, with the
  // numbers, for the owner to raise the cap or reset the meter.
  const cappedKits = new Set()
  const parkCapped = async () => {
    for (const entry of secretGuard ? await secretGuard.exceeded() : []) {
      if (cappedKits.has(entry.kit)) continue
      cappedKits.add(entry.kit)
      const tasks = []
      for (const name of (await readdir(path.join(root, 'spec/tasks')).catch(() => [])).filter((file) => TASK_ID.test(file.split('.')[0]) && file.endsWith('.md'))) {
        const kit = quoteFields(quoteLine(await readFile(path.join(root, 'spec/tasks', name), 'utf8')) ?? '').get('kit') ?? ''
        if (kit.split('@')[0] === entry.kit) tasks.push(name.split('.')[0])
      }
      const held = await heldRefs(), open = tasks.filter((id) => !held.has(id))
      await event('spend-cap', { kit: entry.kit, secret: entry.id, spent: entry.spent, cap: entry.cap, tasks: open })
      if (open.length) await addLine('spendCap', 'parked', open,
        [`toolkit ${entry.kit} reached the spend cap of secret ${entry.id} (${entry.spent ?? 'meter unreadable'} of ${entry.cap.amount} ${entry.cap.currency}, ${entry.meter}): its tasks start again after the owner raises the cap or resets the meter and resolves this line`,
          `툴킷 ${entry.kit}: secret ${entry.id}의 지출 한도에 닿았다(${entry.cap.amount} ${entry.cap.currency} 중 ${entry.spent ?? '계측값을 읽지 못함'}, ${entry.meter}). 한도를 올리거나 계측기를 초기화하고 이 줄을 해소하면 태스크가 다시 시작된다`])
    }
  }
  // A unit left its task waiting on work outside the session (blocker.until): the wait goes to the
  // inbox with its completion command and the task is given back; no recovery unit is spent on it.
  const startWait = async (id, blocker) => {
    await recordBroken(id)
    await addLine('outsideWait', 'waiting', [id], `${blocker.dependency}; resume: ${blocker.resume}`, { until: blocker.until })
    await event('external-wait', { task: id, what: blocker.dependency, until: blocker.until })
    await releaseTask(id)
  }
  // Every wait this machine can check is checked, with no model: one that is over is resolved (the
  // log line says so) and its task reopened ahead of the queue, to be continued from where it stopped.
  const recheckWaits = async () => {
    let over = 0
    for (const wait of hostWaits(await inboxNow(), here)) {
      const checked = await deps.waitOver(wait, { cwd: root, signal: controller.signal })
      if (!checked.over) continue
      over++
      const task = wait.refs.find((ref) => TASK_ID.test(ref)), what = inboxEntries([wait.line])[0]?.detail ?? wait.what
      await deps.inbox({ targetRoot: root, step: 'resolve', tag: options.tag, id: [wait.id], log: `${wait.refs.join(' ')} ${wait.kind === 'waiting' ? 'wait over' : 'parked cause gone'}: ${what}`.slice(0, 240) })
      await event('wait-over', { task: task ?? null, kind: wait.kind, what })
      if (!task || !inScope(task)) continue
      const files = await releaseTaskFiles(root, task, options.tag, { blocked: true }).catch(() => null)
      if (files) {
        await git(root, ['add', '--', ...files])
        await git(root, ['commit', '--quiet', '--only', '-m', `vibe ${options.tag}: reopen ${task} (wait over)`, '--', ...files])
      }
      ladder.delete(task); refused.delete(task)
      priorityTask ??= task
      if (!recovery) recovery = { reason: 'interrupted', taskId: task, cause: wait.kind === 'waiting' ? 'it waited on work outside the session, which is now over' : 'the cause it was parked for is gone', next: what }
    }
    return over
  }
  // Nothing else is runnable and work this machine started outside a session is still going: the
  // host waits for it inside the work window, checking the completion commands. Other sessions land
  // without this one meanwhile (its participant is paused), and a stop or the window ends the wait.
  const idleForWaits = async () => {
    if (options.externalWait === false) return false
    const waits = hostWaits(await inboxNow(), here).filter((wait) => wait.kind === 'waiting' && wait.refs.some((ref) => TASK_ID.test(ref) && inScope(ref)))
    const until = deadline - reserve.ms - MIN_UNIT_MS
    if (!waits.length || deps.now() >= until) return false
    externalWait = { until: new Date(until).toISOString(), waits: waits.map(({ refs, what, command }) => ({ refs, what, until: command })) }
    phase = 'external-wait'
    await save()
    await copyOut('wait')
    await event('external-wait-idle', externalWait)
    await pauseForWait()
    try {
      while (deps.now() < until) {
        await deps.sleep(Math.min(Number(options.waitPollMs ?? WAIT_POLL_MS), until - deps.now()), controller.signal)
        refreshRow()
        if (beating) await beating
        if (stopped) return false
        if (await present(stopFile)) { if ((await readFile(stopFile, 'utf8')).trim() !== 'stop-after-unit') stop('stop-file'); return false }
        await applyRequests()
        if (reason) return false
        if (await recheckWaits()) return true
      }
      return false
    } finally {
      // A renewal under way pauses before the wait is over, never after the next claim.
      if (beating) await beating
      externalWait = null
    }
  }
  // The reservation of this run (ARCH-53). A task held elsewhere is named once in an event for each holder.
  const reservedHere = new Set()
  const nameHeld = async ({ task, owner, reason, lane, file }) => {
    const key = `${task} ${owner} ${reason}`
    if (heldSeen.has(key)) return
    const hold = { task, owner, reason, ...(lane ? { lane } : {}), ...(file ? { file } : {}) }
    heldSeen.set(key, hold)
    await event('task-held', hold)
  }
  // The open tasks of `wanted` that no other session holds, to reserve: a lane by name when all its open tasks are among
  // them or this session has it reserved already, with the tasks it has now, else its tasks by ID.
  const reservable = async (status, wanted, row, barred) => {
    const fields = await taskFields(root), held = new Set([...barred, ...(status.held ?? []).filter(({ reason }) => HELD_BY_SESSION.includes(reason)).map(({ id }) => id)])
    const tasks = (status.remaining ?? []).map(({ id, st }) => ({ id, lane: laneValue(fields.get(id)?.get('lane')), free: !held.has(id) && (st === 'todo' || Boolean(st?.startsWith('doing@') && st.split('.')[1] === options.tag)) }))
    const lanes = [...new Set(tasks.filter(({ free }) => free).map(({ lane }) => lane))].filter((lane) => lane && LANE.test(lane)
      && tasks.every((task) => task.lane !== lane || (!held.has(task.id) && (wanted(task.id) || row?.lanes.includes(lane)))))
    return { lanes, tasks: tasks.filter((task) => task.free && (wanted(task.id) || lanes.includes(task.lane))).map(({ id }) => id) }
  }
  // Reserve them as one write; nothing is written while this session's row has them all. A task that turns out to be held
  // is left out and named, and the rest is reserved. needed: the task whose refusal is the caller's to handle. whole:
  // nothing is reserved after a refusal. → what others hold: { task, owner, reason, lane?, file? }, `lost` for a part
  // that the remote had first while the rest stays reserved.
  const holdTasks = async (status, wanted, { needed = null, whole = false } = {}) => {
    const row = (await coordNow()).doc.reserved.find((entry) => entry.tag === options.tag), barred = new Set(), others = []
    for (;;) {
      const plan = await reservable(status, wanted, row, barred)
      if (!plan.tasks.length) return others
      if (row && plan.lanes.every((lane) => row.lanes.includes(lane)) && plan.tasks.every((id) => row.tasks.includes(id))) {
        for (const id of plan.tasks) reservedHere.add(id)
        return others
      }
      let result
      // The claim registers this session at the shared gate again: a wait pauses it anew.
      paused = false
      try { result = await deps.hold({ ...options, targetRoot: root, task: undefined, lanes: plan.lanes, tasks: plan.tasks, mode: 'autopilot' }) }
      catch (caught) {
        if (!(caught instanceof ClaimError) || !caught.task || caught.task === needed || barred.has(caught.task)) throw caught
        const { task, owner = null, reason, lane, file } = caught
        others.push({ task, owner, reason, ...(lane ? { lane } : {}), ...(file ? { file } : {}) })
        await nameHeld(others.at(-1))
        if (whole) return others
        barred.add(task)
        continue
      }
      unsent = notSent(result)
      for (const id of plan.tasks) reservedHere.add(id)
      for (const lost of result.lost ?? []) { others.push({ ...lost, lost: true }); await nameHeld(lost) }
      return others
    }
  }
  const releaseUnit = async () => {
    const { ids } = unit, reserved = [...ids].some((id) => reservedHere.has(id))
    unit = null
    if (!reserved) return
    await deps.hold({ ...options, targetRoot: root, task: undefined, tasks: undefined, lanes: undefined, release: true })
      .then((result) => { unsent = notSent(result) }, (caught) => event('reservation-release-error', { error: caught.message }))
    if (unsent) await event('reservation-release-unpublished', { ids: [...ids] })
  }
  // The remote did not take what this session holds or gave up, so another device cannot see it. Not so where nothing
  // is published, or where the remote has no branch at all and nobody can work from it.
  const notSent = (result) => Boolean(result?.unpublished) && result.coordination?.push?.reason !== 'remote-empty'
  // Before a unit: whether its claim, and the reservation with it, may be tried again. The host waits with no model.
  const waitToPublish = async (result, latest) => {
    const push = result.coordination?.push ?? {}, tries = (unpublished?.tries ?? 0) + 1
    unpublished = { reason: push.backoff?.reason ?? push.reason ?? 'unpublished', ...(push.error ?? push.backoff?.error ? { error: push.error ?? push.backoff.error } : {}), tries }
    await event('claim-unpublished', unpublished)
    const wait = Math.max(HOLD_WAIT.pollMs, (Date.parse(push.backoff?.until ?? '') || 0) - deps.now())
    if (tries > PUBLISH_RETRIES || deps.now() + wait > latest) return false
    await save()
    await deps.sleep(wait, controller.signal)
    refreshRow()
    return true
  }
  // The end of the session's row and reservation, sent again while the remote does not take it. What the remote still
  // has of them then is on the receipt with the way to end it. The gate may have waited for a remote that stays away: then
  // one try is enough.
  const endRow = async () => {
    const retries = integrationState?.reason === 'remote-unreachable' ? 0 : PUBLISH_RETRIES
    let result, row
    for (let attempt = 0; ; attempt++) {
      result = await beatRow(true)
      if (!result?.coordination?.unpublished) return
      const text = await git(root, ['show', `refs/remotes/${context.remote}/${result.coordination.branch}:${SESSIONS_FILE}`], [128]), there = readSessions(text ?? '')
      row = there.reserved.find(({ tag }) => tag === options.tag)
      if (!row && !there.active.some(({ tag }) => tag === options.tag)) return
      if (attempt === retries) break
      await deps.sleep(END_RETRY_MS)
    }
    const push = result.coordination.push ?? {}
    unreleased = { tag: options.tag, lanes: row?.lanes ?? [], tasks: row?.tasks ?? [], reason: push.reason ?? 'unpublished', ...(push.error ? { error: push.error } : {}), command: `vibe beat --tag ${options.tag} --end` }
    operationalErrors.push({ operation: 'session-release', error: push.error ?? unreleased.reason })
    await event('session-release-unpublished', unreleased)
  }
  // A run without a scope holds the lane or the single task it works on, and gives it up for the next one.
  const holdUnit = async (status, id) => {
    const fields = await taskFields(root), lane = laneValue(fields.get(id)?.get('lane'))
    if (unit && !(lane ? unit.lane === lane : unit.ids.has(id))) await releaseUnit()
    const ids = new Set((status.remaining ?? []).map((task) => task.id).filter((task) => task === id || (lane && inScope(task) && laneValue(fields.get(task)?.get('lane')) === lane)))
    unit = { lane, ids }
    await holdTasks(status, (task) => ids.has(task), { needed: id })
  }
  const unitFinished = async (status) => {
    const remaining = (status.remaining ?? []).map(({ id }) => id)
    if (remaining.some((id) => unit.ids.has(id))) return false
    const fields = unit.lane ? await taskFields(root) : null
    return !remaining.some((id) => fields && inScope(id) && laneValue(fields.get(id)?.get('lane')) === unit.lane)
  }
  // Only tasks that wait for another session are left: the host waits, with no model, and looks at the coordination
  // branch again at the next boundary. Other sessions land without this one meanwhile, and the row keeps showing life.
  // → false when the final reserve begins: no unit could start any more.
  const waitForHolds = async (waits) => {
    const until = deadline - reserve.ms - MIN_UNIT_MS
    if (deps.now() >= until) return false
    const entering = !heldWait, changed = JSON.stringify(heldWait?.waits) !== JSON.stringify(waits)
    heldWait = { until: new Date(until).toISOString(), waits }
    phase = 'held-wait'
    if (changed) { await save(); await event('held-wait', heldWait) }
    if (entering) { paused = false; await copyOut('wait') }
    refreshRow()
    if (beating) await beating
    if (!paused) { paused = true; await pauseForWait() }
    await deps.sleep(Math.min(HOLD_WAIT.pollMs, until - deps.now()), controller.signal)
    return true
  }
  // The work copy reaches the remote now (never land): the session branch, then the kept snapshots and the
  // ladder (loop-remote.mjs). there: the branch receipt when the remote already has this commit.
  // A failure is reported, not fatal. elsewhere: another device's copy is there instead of this host's.
  let copied = null, elsewhere = false
  const publishSession = async (at, there = null) => {
    if (secretLeak) return { pushed: false, reason: 'secret-leak' }
    const branch = there ?? await deps.publishSession(context).catch((caught) => ({ pushed: false, reason: 'push-failed', error: caught.message }))
    const { receipt: sent, copy } = await withRecord(context, branch, { tag: options.tag, record: portable(snapshot(), context.branch), last: copied, publish: deps.publishCopy })
    copied = copy
    elsewhere ||= copy?.reason === 'remote-ahead'
    sessionBranch = { ...sent, at: new Date(deps.now()).toISOString() }
    if (there) { /* the branch was reported when it went */ }
    else if (sent.pushed || sent.reason === 'push-failed') await event(sent.pushed ? 'session-branch-pushed' : 'session-branch-push-failed', { at, unit: count, branch: sent.branch ?? null, head: sent.head ?? null, ...(sent.error ? { error: sent.error } : {}) })
    else if (sessionBranchSkip !== sent.reason) { sessionBranchSkip = sent.reason; await event('session-branch-not-pushed', { reason: sent.reason, branch: sent.branch ?? null }) }
    if (sent.record && !sent.record.pushed) await event('session-record-not-pushed', { at, unit: count, reason: sent.record.reason, ...(sent.record.error ? { error: sent.record.error } : {}) })
    return sent
  }
  // After a unit and before a wait inside the run, so another device can go on whatever happens to this
  // one. No gate or batch boundary: --no-push-each-unit leaves the copy to the moment the run stops.
  const copyOut = async (at) => {
    if (!deps.integration || !appliedConfig.pushEachUnit || !context.remote || !context.branches.sessionPush) return
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    await publishSession(at, sessionBranch?.pushed && sessionBranch.head === head ? sessionBranch : null)
  }
  // What came into this branch (syncLand's taken) is not this run's work. since moves with land, which
  // then holds what it has of this run. The integration branch holds this run's merged work before land
  // does, so it moves since only while the run has nothing of its own: the close would submit nothing.
  const fromIntegration = (ref) => [`refs/heads/${context.branches.integration}`, `refs/remotes/${context.remote}/${context.branches.integration}`].includes(ref)
  const tookIn = async (taken, prior) => {
    if (!taken.length) return
    const own = (await changedSince(since, prior)).length > 0
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    since = own ? taken.findLast(({ ref }) => !fromIntegration(ref))?.merged ?? since : head
    if (prior === base) base = head
    for (const { ref, merged, action } of taken) await event('land-synced', { action, land: ref, merged })
  }
  // Until settleClose judges a request unit's self-claimed task, its commits stay here even if
  // it has given back its claim. A judged failure has its own hold in unfinishedWork.
  const pendingImplementation = () => [...checkGates].find(([id, gate]) =>
    gate.selfClaimed && !gate.broken && (gate.code || gate.runs.length || gate.review) && taskParts.get(id)?.parts.length)?.[0]
  // The finished work goes into the integration branch, for the next boundary of every other session.
  // Unfinished work of a task waits for its recovery. A conflict is met again at the next boundary and
  // gets its merge unit there. A spec error goes the way of a rejected task close, once per finding.
  // What does not merge now stays due: later commits, or the close, take it along.
  const mergeFinished = async () => {
    if (!mergeDue || recovery || secretLeak || pendingImplementation() || !deps.integration || !context.branches.integration || !await syncReviews()) return
    // A repair stays on its candidate: this branch takes no newer work in, and the integration branch
    // gets the repair from here. Anything else of this session merges when the closing is over.
    if (openRepair(gateRepair)) {
      // The fix of what a review found in the repair is part of it.
      if (mergeDue !== gateRepair.task && reviewOrigin.get(mergeDue) !== gateRepair.task) return
      const held = await repairHold(context, {}, { view: deps.view })
      if (held) { await event('repair-merge-waits', { unit: count, task: mergeDue, ok: false, reason: 'held', held }); return }
      const { advanceBranch } = await import('./vibe.mjs')
      await tell(mergeDue, 'integration')
      const brought = await takeLanding(context, (await git(root, ['rev-parse', 'HEAD'])).trim(), { advance: (name, commit) => advanceBranch(context, name, commit), message: `Merge the closing repair ${mergeDue} into ${context.branches.integration}` })
      await event(brought.ok ? 'repair-merged' : 'repair-merge-waits', { unit: count, task: mergeDue, ...brought })
      if (brought.ok) { mergeDue = null; await tellIntegrated() }
      return
    }
    const task = mergeDue, prior = (await git(root, ['rev-parse', 'HEAD'])).trim()
    await tell(task, 'integration')
    const result = await deps.merge({ ...options, targetRoot: root, agentChecks: unitChecks(dispatches) }).catch((caught) => ({ ok: false, reason: 'error', error: caught.message }))
    await tookIn(result.took ?? [], prior)
    if (result.ok) {
      mergeDue = mergeRejected = null
      await tellIntegrated()
      await event('integration-merged', { unit: count, task, branch: result.branch ?? null, scope: result.scope ?? null, head: result.merged, took: (result.took ?? []).length })
      return
    }
    const { reason: why, held, conflicts, errors, error: failure } = result
    await event('integration-merge-waits', { unit: count, task, reason: why, ...(held ? { held } : {}), ...(conflicts ? { conflicts } : {}), ...(errors ? { errors: errors.slice(0, 10) } : {}), ...(failure ? { error: failure } : {}) })
    if (why !== 'spec' || mergeRejected === errors.join('\n')) return
    const violations = errors.slice(0, SPEC_GATE_LINT).map((entry) => `lint: ${entry}`)
    specRejected.set(task, violations)
    recovery = await specFailed(task, violations)
    if (!recovery) mergeRejected = errors.join('\n')
  }
  // A spec close the gate rejected gets one repair unit; a second rejection parks the task.
  const specFailed = async (id, violations) => {
    const repaired = specRepairs.get(id) ?? 0
    finishedTasks.delete(id)
    await event('spec-gate', { task: id, violations, next: repaired ? 'parked' : 'spec-gate' })
    if (repaired) {
      await parkTask(id, null, [`reported completed, but its spec close still failed after a repair unit (${violations[0]}). Close it with gusta-implement-task (vibe task done) and run lint.`,
        `완료로 보고됐지만 수리 단위 뒤에도 spec 마감이 실패한다(${violations[0]}). gusta-implement-task로 닫고(vibe task done) lint를 돌린다.`], 'closeFailed')
      if (priorityTask === id) priorityTask = null
      return null
    }
    specRepairs.set(id, repaired + 1)
    priorityTask = id
    return { reason: 'spec-gate', taskId: id, violations }
  }
  // The checks of a task whose close passed, before its work may merge (ARCH-41). Every last run passed:
  // nothing runs. Else the failed commands are compared with the commit before the task. A failure it
  // added reopens the task for one repair unit, then parks it. One that could not be compared parks it at
  // once: a unit cannot repair the host's workspace. Returns { held, recovery, notes }.
  const checkGate = async (id, before) => {
    const { base: from, code, runs, repairs } = checkGates.get(id), failed = runs.filter((run) => !run.ok), notes = []
    const declared = verify.task.map(oneSpaced)
    if (code && runs.every(({ command }) => recordedCheck(command).plan || declared.includes(oneSpaced(command)))) notes.push('changed files outside spec/ with no task check besides the declared command')
    if (!failed.length) return { held: false, notes }
    await tell(id, 'verification')
    const compared = await deps.compare({ targetRoot: root, runs: failed, before: from, signal: controller.signal, timeoutMs: Math.min(3600000, Math.max(MIN_UNIT_MS, deadline - reserve.ms - deps.now())) })
      .catch((caught) => ({ added: [], older: [], notCompared: failed.map(({ command }) => ({ command, reason: caught.message })) }))
    const { added, older, notCompared } = compared
    if (older.length) notes.push(`failed before the task too, at ${from.slice(0, 12)}: ${failureText(older)}`)
    const unknowns = notCompared.map(({ command, reason: why }) => `\`${command}\` (${why.replace(/\s+/g, ' ').slice(0, 200)})`)
    for (const each of unknowns) notes.push(`failed check not compared with the commit before the task: ${each}`)
    const held = added.length > 0 || unknowns.length > 0, repair = added.length > 0 && !repairs
    await event('task-check', { task: id, before: from, added, older, notCompared, next: !held ? 'merge' : repair ? 'repair' : 'parked' })
    if (!held) return { held: false, notes }
    const failures = added.length ? failureText(added) : '', failuresKo = added.length ? failureText(added, 10, 'ko') : ''
    if (failures) notes.push(`failure added by the task: ${failures}`)
    // The commit that holds the failure: while the integration branch lacks it, a parked task holds the merge.
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    checkGates.get(id).broken = { commit: head, failures, failuresKo, unknown: unknowns.join(', ') }
    const files = await reopenTaskFiles(root, id, options.tag, before, yymmdd(new Date(deps.now())))
    await git(root, ['add', '-A', '--', ...files])
    await git(root, ['commit', '--quiet', '--only', '-m', `vibe ${options.tag}: reopen ${id} (${failures ? 'a task check it broke' : 'a failed task check not compared'})`, '--', ...files])
    if (!repair) {
      await parkTask(id, null, failures ? ['closed again after a repair unit, but not repaired:', '수리 단위 뒤에 다시 닫혔지만 고쳐지지 않았다:'] : ['closed, but not merged:', '닫혔지만 합쳐지지 않았다:'], 'brokenCheck')
      if (priorityTask === id) priorityTask = null
      return { held: true, parked: true, recovery: null, notes }
    }
    checkGates.get(id).repairs = repairs + 1
    priorityTask = id
    return { held: true, notes, recovery: { reason: 'interrupted', taskId: id, cause: 'it closed the task, but a task check it broke still fails, so the host reopened it',
      next: `Repair what the task broke: ${failures}. These failures are absent on ${from}, the commit before the task. Keep the finished work. Then run each named command again exactly as written through vibe check --tier task, since the host reads its last run, update the result and close the task. If one still fails, the host parks ${id}.` } }
  }
  // Reconcile actual artifacts repaired by the originating session, without requiring a new
  // completed child result or discarding the earlier rejection history.
  const reconcileSpecRejected = async (knownLint = null) => {
    if (!specRejected.size) return
    const lint = knownLint ?? await deps.lint({ targetRoot: root })
    for (const id of specRejected.keys()) {
      const checked = await specGate(root, id, { lint: async () => lint })
      if (!checked.ok) { specRejected.set(id, checked.violations); continue }
      specRejected.delete(id)
      finishedTasks.add(id)
      unmerged.set(id, (await git(root, ['rev-parse', 'HEAD'])).trim())
      if (!deps.integration || !context.branches.integration) await tellIntegrated()
      if (recovery?.reason === 'spec-gate' && recovery.taskId === id) recovery = null
      if (priorityTask === id) priorityTask = null
      await event('spec-gate-reconciled', { task: id, evidence: 'archive, dated status, STATE removal, lint' })
      batches.push({ command: `spec close ${id} reconciled`, ok: true })
    }
  }
  // This branch follows the landing. finish merged it here already, or said why it could not.
  const followLanding = async (commit) => {
    if (integrationState.checkout?.ok === false) { await event('landing-not-taken', integrationState.checkout); return }
    if ((await git(root, ['merge-base', '--is-ancestor', commit, 'HEAD'], [1])) === null) await git(root, ['merge', '--ff-only', '--quiet', commit])
  }
  // Whether the integration branch holds work land lacks. The session that ends last closes it, also
  // when it did nothing itself: nobody else would.
  const unlandedMerges = async () => {
    const tip = (await openIntegrationBranch(context, {}, { create: false }).catch(() => null))?.tip
    if (!tip) return false
    const { state } = await (await openIntegration(context)).read()
    return holdsUnlanded(context, state ?? { history: [] }, tip)
  }
  // A batch boundary only saves the record. Batch suites, the push and the CI wait run when
  // the work runs out or in the closing window. The work copy is no part of a batch: it leaves after
  // each unit on its own (copyOut).
  // Returns false for a held submission or a failed gate with a queued repair.
  const flush = async (closing = false, publish = closing) => {
    const pendingTask = publish && pendingImplementation()
    if (pendingTask) {
      // A committed doing row lets shared integration close earlier merges while
      // unfinishedWork keeps this session out. A released task has no such row.
      if (!closing || !deps.integration || !await claimed(pendingTask) || !await unlandedMerges()) return false
    }
    if (publish) await ensureActive()
    await assertClean()
    if (deps.integration && publish) {
      // A batch boundary never means the session has finished. The session submits only at its
      // settled boundary, so another session cannot invalidate a long gate by landing the next unit
      // while it is still checking.
      if (!closing) { await publishSession('unit'); pending = []; await save(); return true }
      if (!(await changedSince(since)).length && !gateRepair && !await unlandedMerges()) {
        await (await openIntegration(context)).close({ tag: options.tag, empty: true, reason: reason ?? 'no-work' })
        pending = []; await save(); return true
      }
      const agentChecks = mergeAgentAcceptance(gateRepair?.pendingChecks, unitChecks(dispatches))
      // A unit-stage hold or interrupted submission can outlive this invocation.
      if (gateRepair && !gateRepair.submitted && agentChecks.length) {
        gateRepair.pendingChecks = agentChecks
        await save()
      }
      // No unit runs at the close: this session's row no longer names a task it is doing.
      await deps.beat({ targetRoot: root, tag: options.tag, doing: '-' }).catch((caught) => event('coord-beat-error', { error: caught.message }))
      // Only a closed repair task authorizes a recheck. Later retries during an
      // acceptance wait must use finish, never repair the same candidate twice.
      let repair = openRepair(gateRepair) && inScope(gateRepair.task) && (await specGate(root, gateRepair.task, { lint: deps.lint })).ok
      const finish = async () => {
        const retry = repair ? { repair: true, token: gateRepair.token, failedCandidate: gateRepair.candidate } : {}
        repair = false
        const noPush = !context.branches.push && context.branches.via === 'merge'
        const result = await deps.integration({ ...options, ...retry, noPush, unfinished: true, targetRoot: root, agentChecks, signal: controller.signal, timeoutMs: Math.max(1, deadline - deps.now()) }, { check: deps.check, view: deps.view })
        if (result.sessionBranch) sessionBranch = result.sessionBranch
        if (retry.repair && (result.reason === 'repair-candidate-changed' || (result.gate?.token === gateRepair.token && result.gate.candidate !== gateRepair.candidate))) {
          gateRepair.submitted = true
          delete gateRepair.pendingChecks
          await save()
        }
        await event('shared-integration', { reason: result.reason ?? 'landed', candidate: result.gate?.candidate ?? null, ...(result.working?.length ? { working: result.working.map(({ tag, host }) => `${tag}@${host}`) } : {}) })
        return result
      }
      await tell(lastFinished, 'verification')
      integrationState = await finish()
      // The close can merge what no boundary did, and its answer does not always say so.
      if (unmerged.size) {
        const tip = (await openIntegrationBranch(context, {}, { create: false }).catch(() => null))?.tip
        if (tip) await tellIntegrated(tip)
      }
      // Nothing another session does is waited for. Only while the remote does not answer does the host
      // try again, with no model call. A stop the user asked for ends after this one attempt.
      if (options.integrationWait !== false && !['stop-after-unit', 'signal'].includes(reason)) {
        let asked = false
        const held = await holdIntegration(integrationState, { finish, now: deps.now, deadline: () => deadline, stopped: () => stopped || asked || controller.signal.aborted, retryMs: options.integrationPollMs,
          sleep: async (ms) => { await deps.sleep(ms, controller.signal); if (await present(stopFile)) asked = true; else await applyRequests().catch(() => {}) },
          onWait: async (state) => {
            phase = 'integration-wait'; await save()
            await event('integration-waiting', { reason: state.reason, error: state.error ?? null })
          } })
        integrationState = held.result
        if (held.retries) await event('integration-settled', { reason: integrationState.reason ?? 'landed', retries: held.retries })
      }
      if (unreachable(integrationState)) integrationState = { ...integrationState, reason: 'remote-unreachable', cause: integrationState.reason, branch: context.branch,
        nextAction: `The remote did not answer. The finished work is on ${context.branch}, in the worktree ${root}. When the remote answers, run vibe integration finish --tag ${options.tag} there.` }
      // Open acceptance is the owner's: told once, and the session ends.
      if (integrationState.attention?.length) await event('integration-attention', { reason: integrationState.reason, gate: integrationState.gate?.token ?? null, candidate: integrationState.gate?.candidate ?? null, attention: integrationState.attention.slice(0, 3) })
      // The shared record says this session ended: a later signal would make it a working one again.
      if (integrationState.ok && integrationState.merged) { rowOpen = false; if (beating) await beating }
      const failures = failedGateChecks(integrationState, options.tag)
      if (failures.length) {
        gateAttempts++
        if (gateRepair?.token !== integrationState.gate.token || gateRepair.again || gateRepair.candidate !== integrationState.gate.candidate) return recordGateFailure(failures)
        // A still-open task, e.g. parked or held by another session, cannot trigger another queue.
        if (refused.has(gateRepair.task) || (await heldRefs()).has(gateRepair.task)) await closingOver('parked')
      } else if (integrationState.reason === 'integration-failed' && integrationState.gate?.closing && integrationState.gate.phase === 'failed' && integrationState.gate.owner === options.tag) {
        gateAttempts++; gateFailures++
        await closingOver('not-repairable')
      } else if (integrationState.reason === 'held' && openRepair(gateRepair) && integrationState.gate?.token === gateRepair.token) {
        // Its last try is over by now, and other sessions wait for this gate.
        await closingOver('unreviewed')
      }
      if (integrationState.earlierLandings?.some(({ pushed }) => pushed)) codePushed = true
      if (integrationState.ok && integrationState.landed) gateRepair = null
      if (!integrationState.ok && !integrationState.waiting && !integrationState.pending) throw new SkillPackageError('공유 통합 검증에 실패했습니다.', [integrationState.reason ?? 'unknown'])
      // A run stopped by failing units says so; a waiting gate is named beside it, not instead.
      // Nor does work that is not finished wait for a landing: the run ends for its own reason.
      if ((integrationState.waiting || integrationState.pending) && reason !== 'session-failures' && integrationState.reason !== 'held') reason = 'integration-waiting'
      if (integrationState.ok && integrationState.landed && !integrationState.pushed) {
        await assertClean()
        await followLanding(integrationState.landed)
      }
      if (integrationState.pushed) {
        codePushed = true; publication = integrationState
        const ci = await deps.ci({ ...options, targetRoot: root, signal: controller.signal, timeoutMs: Math.max(1, deadline - deps.now()), commit: integrationState.pushed, branch: integrationState.target, diffBase: integrationState.gate?.base ?? base })
        integrationState.ci = ci; batches.push({ ci })
        if (!['skipped', 'cancelled', 'unchecked'].includes(ci.outcome) && Number.isFinite(ci.ms)) await recordTiming(context.runtime, timingKey('ci'), ci.ms)
        await assertClean()
        await followLanding(integrationState.pushed)
        if (!ci.ok) {
          integrationState.ok = false
          if (ci.outcome !== 'cancelled') await queueRepair('fix-ci', 'Fix CI failure', `Fix the failing CI checks for ${integrationState.pushed} and preserve successful evidence. ${fixCI}`, [`CI: ${ci.runUrl ?? '-'}`, `Jobs: ${JSON.stringify(ci.jobs ?? [])}`])
          throw new SkillPackageError(ci.outcome === 'cancelled' ? 'CI 대기가 중지됐습니다.' : 'CI 검증에 실패했습니다.', [ci.runUrl ?? ci.reason ?? ci.outcome ?? 'CI failure'])
        }
      }
      pending = []; await save(); return true
    }
    if (publish && context.target) await deps.sync({ ...options, targetRoot: root })
    if (closing || publish) { await refreshVerification(); reserve = await estimateReserve() }
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    // Spec structure is part of every publication's gate, code or not: a run never ends as if
    // the work were settled (no-work) while lint has errors, and never pushes them.
    if (closing || publish) {
      const lint = await deps.lint({ targetRoot: root })
      await reconcileSpecRejected(lint)
      const issues = await deps.closeIssues(root)
      const errors = [...lint.errors, ...issues.map((issue) => `${issue.where} ${issue.id}: ${issue.reason ?? `invalid st:${issue.st ?? '(none)'}`}`), ...[...specRejected].map(([id, violations]) => `${id}: reported completion remains rejected (${violations[0] ?? 'spec-close evidence missing'})`)]
      if (errors.length) {
        const entry = { command: lint.errors.length ? 'spec lint' : 'spec close', ok: false, errors: errors.slice(0, 10), errorCount: errors.length }
        if (JSON.stringify(batches.findLast((check) => check.command === entry.command)) !== JSON.stringify(entry)) batches.push(entry)
        lintBlocked = (await git(root, ['rev-parse', 'HEAD'])).trim()
        if (closing) throw new SkillPackageError(`${entry.command} 실패`, entry.errors)
        return false
      }
      for (const command of ['spec lint', 'spec close']) if (batches.findLast((check) => check.command === command)?.ok === false) batches.push({ command, ok: true })
    }
    const code = await codeChanged(root, base, head)
    const candidateInputs = await batchInputs()
    const planProof = batchPlan() ? candidateInputs : null
    const assertPlanProof = async () => {
      if (planProof === null) return
      await refreshVerification()
      if (await batchInputs() !== planProof) throw new SkillPackageError('검증 후 검사 계획의 입력 또는 정의가 변경되어 반영하지 않습니다. 실제 입력을 고정한 뒤 검증하거나, 검사가 실제로 읽는 입력 경계를 명시하세요. 전체 관문을 자동 재실행하지 않습니다.')
    }
    const needsGate = code || lastBatchPlan !== batchIdentity() || (batchPlan() && candidateInputs !== lastBatchInputs)
    if (needsGate && publish) {
      if (!batchVerify.length) throw new SkillPackageError('코드 push 전 묶음 검증이 없습니다. ARCH batch 단계 또는 --verify를 지정하세요.')
      // The same code already failed: re-running the suite cannot pass.
      if (failedGate && failedGate.plan === batchIdentity() && (batchPlan() ? failedGate.inputIdentity === candidateInputs : !(await codeChanged(root, failedGate.head, head)))) {
        if (closing) throw new SkillPackageError(`묶음 검증 실패: ${failedGate.command}`, [failedGate.log ?? ''])
        return false
      }
      gateAttempts++
      await tell(lastFinished, 'verification')
      const round = []
      const planned = batchPlan(), runs = planned ? [{ plan: planned.source }] : batchVerify.map((command) => ({ command }))
      for (const [index, run] of runs.entries()) {
        await ensureActive()
        const command = run.command ?? `verification-plan:${planned.source}#batch`
        let checked
        // The gate may use its whole reserve even when a unit's timeout is shorter.
        try { checked = await deps.check({ targetRoot: root, tier: 'batch', tag: options.tag, host: true, diffBase: base, heavy: true, signal: controller.signal, timeoutMs: Math.min(Math.max(timeoutMs, reserve.ms), Math.max(1, deadline - deps.now())), ...(run.plan ? { plan: run.plan } : {}) }, run.command) }
        catch (caught) { batches.push({ command, candidate: head, ok: false, cancelled: controller.signal.aborted, error: caught.message }); throw caught }
        batches.push({ command, ...checked, candidate: head, ...(!checked.ok && controller.signal.aborted ? { cancelled: true } : {}) })
        if (planned) {
          const expected = batchDefinition()
          if (!Array.isArray(checked.checks) || checked.checks.length !== expected.length || checked.checks.some((check, i) => check.id !== expected[i].id || check.command !== expected[i].command)) throw new SkillPackageError('검사 계획 영수증에 모든 항목의 정확한 ID·명령·상태가 필요합니다.')
          for (const [i, check] of checked.checks.entries()) round.push({ command: check.command, id: check.id, index: i, checked: { ...check, stale: checked.stale || check.stale, cancelled: checked.cancelled || check.cancelled, timedOut: checked.timedOut || check.timedOut } })
        } else round.push({ command, index, checked })
        await ensureActive()
      }
      const current = gateEvidence(batchVerify, round, head, batchDefinition())
      if (current) {
        if (planned) current.inputIdentity = candidateInputs
        failedGate = current; gateFailures++
        await queueGateRepair(`Repair the final gate failures on ${head} and preserve existing contracts. ${fixChecks}`,
          round.filter(({ checked }) => !checked.ok).map(({ command, id, checked }) => ({ ...checked, command, id })))
        if (closing) throw new SkillPackageError(`묶음 검증 실패: ${current.command}`, [current.log ?? ''])
        return false
      }
      verifiedCommit = head; lastBatchPlan = batchIdentity(); lastBatchInputs = candidateInputs; failedGate = null
    }
    // base stays at the last published commit, so the next publish still sees this code.
    if (!publish) { pending = []; await save(); return true }
    await ensureActive()
    await assertClean()
    await assertPlanProof()
    const pushed = await deps.push({ ...options, targetRoot: root, ...(needsGate ? { verifiedCommit: head } : {}) })
    if (pushed.ok === false) throw new SkillPackageError('묶음 push 실패')
    publication = published(pushed, publication)
    if (pushed.pushed && code) {
      codePushed = true
      const ci = await deps.ci({ ...options, targetRoot: root, signal: controller.signal, timeoutMs: Math.max(1, deadline - deps.now()), commit: pushed.pushed, branch: pushed.target ?? context.target, diffBase: base })
      batches.push({ ci })
      if (!ci.ok && ci.outcome === 'cancelled') throw new SkillPackageError('CI 대기가 중지됐습니다.')
      if (!['skipped', 'cancelled', 'unchecked'].includes(ci.outcome) && Number.isFinite(ci.ms)) await recordTiming(context.runtime, timingKey('ci'), ci.ms)
      if (!ci.ok) await queueRepair('fix-ci', 'Fix CI failure', `Fix the failing checks for ${pushed.pushed} and preserve existing contracts. ${fixCI}`, [`CI: ${ci.runUrl ?? '-'}`, `Jobs: ${JSON.stringify(ci.jobs ?? [])}`])
    }
    // A repair queued for a failed CI run is a commit made after the code push: it is published too.
    if (closing && pushed.pushed && code && (await git(root, ['rev-parse', 'HEAD'])).trim() !== head) {
      await ensureActive()
      await assertClean()
      await assertPlanProof()
      const final = await deps.push({ ...options, targetRoot: root, verifiedCommit: head })
      if (final.ok === false) throw new SkillPackageError('마감 뒤 수리 태스크 push 실패')
      publication = published(final, publication)
    }
    base = (await git(root, ['rev-parse', 'HEAD'])).trim(); pending = []
    await save()
    return true
  }
  process.on('SIGINT', interrupted); process.on('SIGTERM', interrupted)
  try {
    await save()
    if (copyState) await sawCopy(context, options.tag, copyState)
    if (await present(stopFile)) { stop('stop-file'); throw new Error('loop stopped before preflight') }
    try { supervisor = await deps.monitor(directory, runId) }
    catch (caught) { await event('supervisor-error', { error: caught.message }); throw caught }
    await event('started', { notification: plan.notification, deadline: new Date(deadline).toISOString(), workDeadline: new Date(deadline - reserve.ms).toISOString() })
    if (!options.notifyCommand) process.stderr.write(`vibe loop ${options.tag}: user notification unavailable; parent must await this run or read ${plan.notification.terminalEvent}\n`)
    // Never adopt pre-existing source, SSOT, STATE or index changes.
    otherReports = await readReports()
    if (cutUnit) await adoptCut(cutUnit)
    if (await dirty() && !await adoptLeftover()) throw new SkillPackageError('loop 시작 전 미커밋 변경을 보존합니다. 먼저 정리하세요.')
    if (cutUnit) { openUnit = null; await save() }
    const allowTool = [...new Set(['Bash(git *)', `Bash(${process.execPath} ${cli} *)`, ...(options.allowTool ?? [])])]
    const probe = options.probe ?? `git status --porcelain${context.target ? ` && git push --dry-run ${quote(context.remote)} ${quote(`HEAD:refs/heads/${context.target}`)}` : ''}`
    // The limits that alone keep the probe from running, [] once it passed. Any other failure ends the run here.
    // model false: every check but the probe, which is a session of its own.
    const examine = async ({ model = true } = {}) => {
      const preflight = await deps.preflight({ ...options, permissionMode: mode, targetRoot: root, signal: controller.signal, probe: model ? probe : undefined, allowTool, probeWorkspace: 'current', probeTimeoutMs: Math.min(Number(options.probeTimeoutMs ?? 900000), Math.max(1, deadline - deps.now())) }, { catalog: loadCatalog, blocked: heldLimits })
      await writeFile(path.join(directory, 'preflight.json'), JSON.stringify(preflight, null, 2))
      const failed = preflight.checks.filter((check) => !check.ok)
      if (!preflight.ok && !(failed.length && failed.every((check) => check.failureKind === 'usage-limit' && check.limits?.length))) throw new SkillPackageError('맡김 preflight 실패', failed.map((check) => `${check.name}: ${check.detail}`))
      return failed.flatMap((check) => check.limits ?? [])
    }
    // A run that other sessions leave nothing to start, or whose scope they hold a part of, asks no model yet: the probe
    // waits for its first unit.
    const heldAtStart = sessionHolds(state, { parked: await heldRefs(), within: inScope, scoped: Boolean(scope) })
    let probeDue = heldAtStart.length > 0 && (!(state.runnable ?? []).some(inScope) || heldAtStart.some((entry) => !entry.dep && HELD_BY_SESSION.includes(entry.reason)))
    let probeHeld = await examine({ model: !probeDue })
    if (state.git?.behind && !openRepair(gateRepair)) await vibeSync({ ...options, targetRoot: root })
    base = (await git(root, ['rev-parse', 'HEAD'])).trim()
    if (copyError) await event('session-copy-error', { error: copyError })
    if (continued) await event('session-continued', { ...continued, priorityTask, recovery: recovery?.reason ?? null })
    initialized = true
    // The session's row (autopilot) goes on the coordination branch, not into the tree: every unit's
    // claim and the unit's own `vibe task start` then find this tag registered.
    await metadataStep('active-start', () => beatRow())
    rowOpen = true
    beatAt = deps.now()
    await adoptReviews()
    if (cutClose) await settleCut()
    if (settleFirst) {
      // The next start takes the ladder of the other device: a failure that the cut task added holds the merge by its line.
      for (const id of checkGates.keys()) await recordBroken(id)
      elsewhere = true; reason ??= 'session-moved'
    }
    if (process.platform === 'darwin') { const receipt = await vibeAwake({ targetRoot: root, hours: Math.min(hours, 72) }); awake = receipt.ok && !receipt.reused }
    for (;;) {
      if (stopped) { reason = stopReason; break }
      // What the cut unit left ends the run before its first unit.
      if (reason) break
      if (await present(stopFile)) { reason = 'stop-file'; break }
      if (deps.now() >= deadline) { reason = 'max-hours'; break }
      if (count >= maxUnits) { reason = 'max-units'; break }
      phase = heldWait ? 'held-wait' : 'boundary'
      await refreshVerification()
      await applyRequests()
      if (reason) break
      // What landed while this session was away (a device that slept, another session's gate) comes
      // in before the next unit. One merge unit takes precedence over any pending task recovery.
      await followTasks()
      const prior = (await git(root, ['rev-parse', 'HEAD'])).trim()
      const landed = openRepair(gateRepair) ? { ok: true, action: 'none' } : await deps.syncLand({ ...options, targetRoot: root }).catch((caught) => ({ ok: false, reason: 'error', error: caught.message }))
      await tookIn(landed.taken ?? (landed.ok && landed.action !== 'none' ? [{ ref: landed.land, merged: landed.merged, action: landed.action }] : []), prior)
      if (!landed.ok && landed.reason === 'conflict') {
        landConflict = { land: landed.land, behind: landed.behind, conflicts: landed.conflicts }
        await event('land-conflict', landConflict)
      } else if (!landed.ok) await event('land-sync-error', { reason: landed.reason, error: landed.error ?? null })
      await followTasks()
      await recheckWaits().catch((caught) => event('wait-check-error', { error: caught.message }))
      // Kits and their secrets as this checkout has them now (a planning sync may have added one).
      // Never fall back to a previous unit's guard or dispatch without a spend check.
      secretGuard = await deps.secrets(root, { env: { ...process.env, ...options.env } })
      await parkCapped()
      const status = await deps.status({ ...options, targetRoot: root, tag: options.tag })
      // A remote that does not answer for a moment does not end a wait that asks it every minute.
      if (status.git?.fetchError && heldWait) {
        if (await waitForHolds(heldWait.waits)) continue
        reason = 'held-by-others'; break
      }
      if (status.git?.fetchError) throw new SkillPackageError('원격 판정 실패', [status.git.fetchError])
      const untasked = ['pending', 'reviews', 'ideation'].some((key) => status.sketch?.[key]?.length)
      // A design opened in this checkout meanwhile: its edits wait for the user, not for units.
      if (status.route === 'design') { reason = 'design'; break }
      // A task another device took while this session was away (its claim reached the remote first):
      // this session stops it and follows that result; what it already did stays in its history or wip.
      for (const lost of status.coordination?.lost ?? []) {
        if (lostSeen.has(lost.task)) continue
        // Given up for a file, or reserved here and never started: it is held elsewhere now, and nothing of it stops.
        const started = status.implementation?.resume?.includes(lost.task) || dispatches.some((entry) => entry.task === lost.task)
        if (lost.reason === 'files' || (reservedHere.has(lost.task) && !started)) { await nameHeld({ ...lost, owner: lost.owner ?? null }); continue }
        lostSeen.add(lost.task)
        refused.set(lost.task, { owner: lost.owner ?? null, reason: 'lost' })
        if (priorityTask === lost.task) priorityTask = null
        if (recovery?.taskId === lost.task) recovery = null
        await event('claim-lost', { task: lost.task, owner: lost.owner ?? null })
        await addLine('taskTaken', 'decided', [lost.task], [`${lost.task} was taken by ${lost.owner ?? 'another session'} while this session was away: stopped here, following that result (this attempt stays in this branch history or wip/${options.tag})`,
          `이 세션이 자리를 비운 사이 다른 세션${lost.owner ? `(${lost.owner})` : ''}이 태스크 ${lost.task} 작업을 가져갔다. 여기서는 멈추고 그 결과를 따른다(이 시도는 이 브랜치 기록이나 wip/${options.tag}에 남는다)`])
          .catch((caught) => event('inbox-error', { error: caught.message }))
      }
      if (priorityTask && status.remaining && !status.remaining.some((task) => task.id === priorityTask)) priorityTask = null
      if (repairTask && status.remaining && !status.remaining.some((task) => task.id === repairTask)) repairTask = null
      await reconcileSpecRejected()
      // A spec repair outlives its STATE row: a hand close may have deleted it.
      if (recovery && !['spec-gate', 'request'].includes(recovery.reason) && status.remaining && !status.remaining.some((task) => task.id === recovery.taskId)) recovery = null
      if (recovery?.reason === 'spec-gate' && await specRepairOwner(root, recovery.taskId, options.tag, status)) {
        if (priorityTask === recovery.taskId) priorityTask = null
        recovery = null
      }
      if (scope) growScope(status.remaining ?? [])
      if (!startReviewed) {
        startReviewed = true
        if (await reviewOpen('start')) continue
      }
      openTasks = (status.remaining ?? []).map((task) => task.id).filter(inScope)
      for (const [id, entry] of refused) {
        if (entry.reason === 'lost') continue
        if (status.held?.some((held) => held.id === id)) { entry.seen = true; recheckedOnce.delete(id) }
        else if (status.runnable?.includes(id) && (entry.seen || (!entry.lost && !recheckedOnce.has(id)))) {
          if (!entry.seen) recheckedOnce.add(id)
          refused.delete(id)
        }
      }
      // A reservation or its end that the remote lacks is sent again, also while the run only waits.
      if (unsent) {
        paused = false
        const sent = await deps.hold({ ...options, targetRoot: root, task: undefined, tasks: undefined, lanes: undefined, mode: 'autopilot' }).catch(() => ({ unpublished: true }))
        unsent = notSent(sent)
        for (const lost of sent?.lost ?? []) await nameHeld(lost)
      }
      heldByOthers = sessionHolds(status, { parked: await heldRefs(), within: inScope, scoped: Boolean(scope) })
      if (unit && await unitFinished(status)) await releaseUnit()
      // The scope is reserved before the first unit, whole or not at all, and at every boundary with what joined it.
      if (scope && (!requestText || requestPlanned)) {
        const first = !scopeReserved
        const taken = heldByOthers.filter((entry) => !entry.dep && HELD_BY_SESSION.includes(entry.reason))
        for (const entry of taken) await nameHeld(entry)
        const others = first && taken.length ? taken : await holdTasks(status, inScope, { whole: first })
        heldByOthers.push(...others.filter(({ task }) => !heldByOthers.some((entry) => entry.task === task)))
        if (first && others.some((entry) => !entry.lost)) { reason = 'held-by-others'; break }
        scopeReserved = true
      }
      // An st outside FORMAT (a hand close from before this run) is repaired like a rejected close:
      // one repair unit, then parked. The closing lint still reports what stays broken.
      if (!recovery && status.issues?.length) {
        const parked = await heldRefs()
        let issue
        for (const id of new Set(status.issues.filter((entry) => !parked.has(entry.id) && !refused.has(entry.id) && inScope(entry.id)).map((entry) => entry.id))) {
          if (!await specRepairOwner(root, id, options.tag, status)) { issue = status.issues.find((entry) => entry.id === id); break }
        }
        if (issue) {
          recovery = await specFailed(issue.id, status.issues.filter((entry) => entry.id === issue.id).map((entry) => entry.reason === 'missing-state-row' ? `task file ${entry.id} has no spec/STATE.md tasks row (st:${entry.st ?? '(none)'})` : entry.reason === 'stale-done-row' ? `spec/STATE.md tasks row ${entry.id} remains after done@date` : entry.reason === 'unarchived-done' ? `task file ${entry.id} has done@date but remains outside spec/tasks/done` : `${entry.where === 'STATE' ? 'spec/STATE.md tasks row' : 'task file'} ${entry.id} has st:${entry.st ?? '(none)'}, outside FORMAT (todo|doing@date.tag|done@date|blocked@date)`))
          if (!recovery) continue
        }
      }
      if (!recovery && status.implementation?.blocked?.length) {
        const parked = await heldRefs()
        const taskId = status.implementation.blocked.find((id) => !parked.has(id) && !refused.has(id) && inScope(id))
        if (taskId) { recovery = { reason: 'blocked-task', taskId }; priorityTask = taskId }
      }
      // The closing window, re-measured at every boundary. Not a cancellation: nothing new starts,
      // unpublished code goes through the gate, push and CI now, and a failure queues one repair
      // whose unit must leave room for the gate's re-run.
      reserve = await estimateReserve()
      let repairMs = null
      const runnable = (status.runnable ?? []).filter((id) => inScope(id) && !refused.has(id))
      if (deps.now() >= deadline - reserve.ms - MIN_UNIT_MS) {
        const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
        const sameFailedGate = failedGate && failedGate.plan === batchIdentity() && (batchPlan() ? failedGate.inputIdentity === await batchInputs() : !(await codeChanged(root, failedGate.head, head)))
        // The shared gate runs once, at the close (finally); before it the window runs only a queued repair.
        if (!deps.integration && head !== base && head !== lintBlocked && !sameFailedGate && !pendingImplementation()) { await flush(false, true); continue }
        repairMs = repairRoom()
        if (!repairTask || refused.has(repairTask) || !status.runnable?.includes(repairTask) || repairMs <= 0) {
          if (heldByOthers.length && !runnable.length && !recovery) reason = 'held-by-others'
          else reason = 'final-window'
          break
        }
      }
      const merging = Boolean(landConflict)
      if (requestText && !requestPlanned && !recovery) recovery = { reason: 'request', request: requestText }
      const planning = !merging && recovery?.reason === 'request'
      const scoped = scope && !runnable.length ? ((status.remaining ?? []).some((task) => scope.has(task.id)) ? 'scope-blocked' : 'scope-done') : null
      // A unit only executes an existing task: with nothing runnable (and no repair to try below)
      // the run ends. Untasked SSOT deltas, reviews and ideation are the owner's /gusta sketch.
      const idle = !runnable.length && !status.issues?.length
      const finished = scoped ?? (status.parkedOnly ? 'parked-only' : idle ? untasked ? 'needs-sketch' : 'no-work' : null)
      if (finished && !recovery && !merging) {
        // Findings make a fix task, which still runs here.
        if (await reviewOpen('closing')) continue
        // Publish before deciding there is no more work: CI can add a repair task.
        const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
        if (head !== base && head !== lintBlocked) { await flush(false, true); if (priorityTask || recovery) continue }
        if (reason) break
        // The boundary checks the work outside sessions too, so this wait covers both.
        if (heldByOthers.length) {
          if (await waitForHolds(heldByOthers)) continue
          reason = 'held-by-others'; break
        }
        if (await idleForWaits()) continue
        if (reason) break
        // What only waits on outside work says so: the next run checks the condition and carries on.
        reason = finished === 'parked-only' && (await inboxNow()).some((entry) => entry.kind === 'waiting') && !(await heldNow()).some((entry) => entry.kind !== 'waiting' && entry.refs.some((ref) => TASK_ID.test(ref) && inScope(ref))) ? 'external-wait' : finished
        break
      }
      if (heldWait && beating) await beating
      heldWait = null
      // A unit ends inside the work window. An explore unit needs its whole timebox, so it starts
      // only when the timebox still fits; any other task fits and is cut at the window if need be.
      const workLeft = deadline - reserve.ms - deps.now()
      const exploreMs = new Map((status.implementation?.explore ?? []).map(({ id, timebox }) => [id, timeboxMs(timebox)]).filter(([, ms]) => ms))
      const unitLimit = (id) => exploreMs.has(id) ? Math.max(timeoutMs, exploreMs.get(id) + EXPLORE_EXIT_MS) : timeoutMs
      const queued = [priorityTask, ...(status.implementation?.resume ?? []), ...runnable.filter((id) => unit?.ids.has(id)), ...runnable].filter((id) => id && runnable.includes(id))
      let selected = planning || merging ? null : repairMs !== null ? repairTask : recovery?.taskId ?? queued.find((id) => !exploreMs.has(id) || unitLimit(id) <= workLeft) ?? null
      if (selected === null && queued.length && !planning && !merging) { reason = 'explore-no-time'; break }
      // Do not turn an unavailable repair into an unscoped planning unit that could take it anyway.
      if (selected === null && status.route === 'repair' && !recovery && !merging) { reason = 'spec-repair-unavailable'; break }
      // Every unit has its task (or the request it plans): no unit plans untasked work on its own.
      if (selected === null && !planning && !merging) { reason = untasked ? 'needs-sketch' : 'no-work'; break }
      let limitMs = repairMs !== null ? Math.min(timeoutMs, Math.max(1, repairMs)) : Math.min(unitLimit(selected), Math.max(1, workLeft))
      // A unit starts no later than this: a repair inside the closing window, else before the window.
      const repairBy = repairMs !== null ? deps.now() + repairMs : null
      const latestStart = () => repairBy ?? deadline - reserve.ms - MIN_UNIT_MS
      // The probe takes a while: the boundary reads again what is free.
      if (probeDue) {
        probeDue = false
        probeHeld = await examine()
        continue
      }
      // The probe comes before the first unit, so limits that hold it back count as those of a unit.
      if (probeHeld.length) {
        if (!await outlastLimits(selected, probeHeld, latestStart)) break
        probeHeld = await examine()
        continue
      }
      // The unit's tool·model·effort: its task's run: within agents, never below it for a recovery
      // or a gate/CI repair. A command adapter receives the route in its job and runs what it runs.
      const recovering = merging || raisesRoute(recovery) || (repairTask !== null && selected === repairTask)
      const work = kindFor(status, selected, recovery)
      let routed = await routeFor(status, selected, recovering, { work, keep: merging ? null : recovery?.route })
      if (!routed.chosen && !options.adapter) {
        // Every allowed combination is at a usage limit: wait for the first reset when a unit still fits
        // after it, else stop on usage-limit (the closing gate and push still run).
        const tools = explicit.tool ? [explicit.tool] : policy.tools
        const held = (await heldLimits()).filter((entry) => tools.includes(entry.tool))
        if (held.length && routed.skipped.some(({ reason: why }) => BLOCKING.includes(why))) {
          if (await outlastLimits(selected, held, latestStart)) continue
          break
        }
        // The tools left all failed sign-in in this run: only the owner can log in.
        if (signedOut.length && routed.skipped.some(({ reason: why }) => why === 'auth')) { reason = 'needs-login'; break }
        throw new SkillPackageError(`${selected}: 실행할 수 있는 도구가 없습니다.`, routed.skipped.map(({ option, reason }) => `${runLabel(option)}: ${reason}`))
      }
      let route = routeRecord(routed)
      await announceAccountSwitch(dispatches.at(-1)?.route, route, { root, env: { ...process.env, ...options.env }, call: deps.callLocal })
      // Every unit takes its task on the coordination branch first: one compare-and-swap there, with
      // no push target, clean tree, commit or merge here. A recovery keeps the task whatever its row
      // says (blocked, a malformed close). Refused — another live session holds it, or its finished
      // copy waits to land — the task is skipped while that lasts and the next one is chosen.
      // A run without a scope reserves the lane or the task of the unit first.
      let claim
      try {
        if (!scope && TASK_ID.test(selected ?? '')) await holdUnit(status, selected)
        claim = await deps.claim({ ...options, tasks: undefined, targetRoot: root, task: selected, mode: 'autopilot', ...(recovery?.taskId === selected ? { repairTask: true } : {}) })
      } catch (caught) {
        if (!(caught instanceof ClaimError)) throw caught
        refused.set(selected, { owner: caught.owner ?? null, reason: caught.reason ?? 'claimed', lost: Boolean(caught.lost) })
        await event('claim-refused', { task: selected, owner: caught.owner ?? null, reason: caught.reason ?? 'claimed', lost: Boolean(caught.lost) })
        // A repair that never ran is not spent; the task leaves this run's queue either way.
        if (recovery?.taskId === selected) { if (recovery.reason === 'spec-gate') specRepairs.delete(selected); recovery = null }
        if (priorityTask === selected) priorityTask = null
        await save()
        continue
      }
      for (const lost of claim?.lost ?? []) await nameHeld(lost)
      // The claim sends all this session holds. No unit starts on work another device cannot see is taken.
      if (notSent(claim)) {
        if (await waitToPublish(claim, latestStart())) continue
        reason = 'claim-unpublished'; break
      }
      unpublished = null
      unsent = false
      recheckedOnce.delete(selected)
      // A unit moved off the routes that stalled on this task: the owner sees the choice once as decided. The next
      // preference in place of a stalled one is such a move too.
      const escalated = routed.source === 'escalated' || (routed.source === 'preference' && routed.preference.passed.some(({ reason }) => reason === 'avoided'))
      const from = escalated ? (stalled.get(selected) ?? []).map(runLabel).join(', ') : null
      if (from && escalations.get(selected) !== `${from} → ${runLabel(route)}`) {
        escalations.set(selected, `${from} → ${runLabel(route)}`)
        await event('route-escalated', { unit: count + 1, task: selected, from, to: runLabel(route) })
        await addLine('routeChanged', 'decided', [selected], [`${selected} runs on ${runLabel(route)} instead of ${from}: the last unit there failed or made no progress (alt: the same route again)`,
          `${selected} 배정을 ${from}에서 ${runLabel(route)}(으)로 바꿨다: 앞 배정의 마지막 단위가 실패했거나 진척이 없었다 (대안: 같은 배정으로 다시)`])
          .catch((caught) => event('inbox-error', { error: caught.message }))
      }
      const inboxLines = async () => (await inboxNow()).map((entry) => entry.line)
      // One read of the coordination branch serves the unit's "before" and its brief's inbox.
      const seen = await coordNow()
      const before = { head: (await git(root, ['rev-parse', 'HEAD'])).trim(), state: await readFile(stateFile, 'utf8'), inbox: inboxEntries(seen.doc.inbox).map((entry) => entry.line), accepted: await acceptedOf(selected) }
      otherReports = await readReports()
      const firstUnit = startChecks(selected, before.head)
      await assertClean()
      const coordination = { branch: seen.branch, commit: seen.commit, inbox: seen.sessions.inbox, settled: seen.settled, ...(seen.error ? { error: seen.error } : {}) }
      // A hand-closed task may have no file left to brief; its repair works from the violations.
      const brief = selected ? await vibeBrief({ targetRoot: root, task: selected, diffBase: before.head, coordination }).catch((caught) => { if (recovery?.reason === 'spec-gate') return null; throw caught }) : null
      // What lint already reports is not this unit's doing: the spec gate looks only for new errors.
      const lintBefore = (await deps.lint({ targetRoot: root })).errors
      let dispatched = merging ? { reason: 'land-conflict', ...landConflict } : recovery
      const job = { schemaVersion: 1, role: 'unit', mode: 'autopilot', workspaceMode: 'single', workspace: root, tag: options.tag, status: merging ? { tag: options.tag } : unitStatus(status, selected, recovery), brief, route,
        cliCommand: [process.execPath, cli], allowTools: allowTool, permissionMode: mode, headlessMcp: mcp, diffBase: before.head, hostManaged: true,
        ...(measurementRun ? { usageMeasurement: measurementRun, unit: count + 1, ...(selected ? { taskId: selected } : {}) } : {}),
        ...(observeLog ? { observe: observeLog, ...(selected ? { taskId: selected } : {}) } : {}),
        ...(secretGuard?.names.length ? { secrets: secretGuard.names } : {}),
        timeLimit: { minutes: Math.max(1, Math.round(limitMs / 60000)), cutAt: new Date(Date.now() + limitMs).toISOString() },
        ...(dispatched ? { recovery: dispatched } : {}) }
      // A continuation consumes its snapshot; once the task is done the ref is dropped.
      if (dispatched?.snapshot && dispatched.reason !== 'split') for (const snapshot of snapshots) if (snapshot.ref === dispatched.snapshot.ref) snapshot.handed = true
      // A usage or rate limit, an overload or a failed sign-in ends an attempt, not a unit: no unit count,
      // rung, failure streak or no-progress. The same task goes straight to the next allowed
      // combination (a new session; uncommitted work kept as a snapshot it restores). An overload is
      // retried once on the same one first. With none left the task goes back to the boundary, which
      // waits for the first reset or stops on usage-limit.
      const overloaded = []
      let receipt, unitStart, requeue = false, retried = false
      for (;;) {
        const dispatch = randomUUID(), subject = dispatched?.reason === 'request' ? { subject: 'request', digest: requestDigest } : merging ? { subject: 'land-conflict' } : {}
        phase = 'unit'; openUnit = { task: selected, head: subject.digest ? dispatched.from ?? before.head : before.head, start: before.head, dispatch, lint: lintBefore, route: heldRoute(route, prefer), ...subject }; await save()
        await tell(selected, 'implementation', openTasks)
        const scores = scoresOf(routed)
        await event('unit-route', { unit: count + 1, task: selected, route, ...(scores.length ? { scores } : {}) })
        await tellScores(selected ?? (planning ? 'request' : 'merge'), routed, scores)
        unitStart = deps.now()
        receipt = await deps.execute({ ...options, ...appliedConfig, ...(secretGuard?.names.length ? { env: { ...options.env, ...secretGuard.env } } : {}) }, job, directory, { stopFile, deadline, signal: controller.signal, timeoutMs: limitMs, dispatch })
        await tellSignIn(receipt, route, unitStart)
        if (merging) break
        const failure = !options.adapter && !receipt.stopped && receipt.exitCode !== 0 && LIMIT_KINDS.includes(receipt.failure?.kind) ? { ...receipt.failure, tool: receipt.failure.tool || route.tool, account: route.account ?? receipt.failure.account } : null
        if (!failure || stopped) break
        let next = route
        if (failure.kind !== 'overloaded' || retried) {
          if (failure.kind === 'overloaded') overloaded.push({ tool: route.tool, model: route.model, effort: route.effort, reason: 'overloaded' })
          else if (failure.kind === 'auth') signedOut.push({ tool: failure.tool, account: failure.account ?? route.account, reason: 'auth' })
          else {
            // No reset in the message: the record's guess stands in for it (marked estimated).
            const recorded = await recordLimit(context.runtime, failure, { now: deps.now() }).catch((caught) => { event('limit-record-error', { error: caught.message }); return null })
            if (!failure.resetAt && recorded?.resetAt) Object.assign(failure, { resetAt: recorded.resetAt, estimated: true })
          }
          const rerouted = await routeFor(status, selected, recovering, { extra: overloaded, work })
          // An overload with nowhere else to go is an ordinary failed unit: it counts like one.
          if (!rerouted.chosen && failure.kind === 'overloaded') break
          next = rerouted.chosen ? routeRecord(rerouted) : null
          if (next) routed = rerouted
        }
        // Let the host distinguish a published plan from a local commit before retrying.
        if (planning && (await madeTasks(context, openUnit.head, 'HEAD')).length) break
        const leftover = await keepLeftover(selected, failure.kind, `-${failure.kind}${limitHits.length + 1}`)
        const hit = { unit: count + 1, task: selected, route: runLabel(route), kind: failure.kind, tool: failure.tool, ...(failure.account ? { account: failure.account } : {}), ...(failure.family ? { family: failure.family } : {}), ...(failure.resetAt ? { resetAt: failure.resetAt } : {}), ...(failure.estimated ? { estimated: true } : {}), at: new Date(deps.now()).toISOString(), ...(leftover ? { snapshot: leftover.ref } : {}) }
        limitHits.push(hit)
        dispatches.push({ ...receipt, unit: count + 1, task: selected, route, limit: failure.kind, at: hit.at, ms: deps.now() - unitStart, ...(leftover ? { leftover: { ref: leftover.ref, files: leftover.fileCount } } : {}) })
        await event('limit-hit', { ...hit, message: failure.message })
        const loginTarget = limitTarget({ tool: failure.tool, account: failure.account })
        if (failure.kind === 'auth' && !loginParked.has(loginTarget)) {
          loginParked.add(loginTarget)
          await addLine('login', 'parked', [], [`${loginTarget} needs a login: a headless unit failed sign-in (${String(failure.message ?? '').replace(/[\r\n|]+/g, ' ').slice(0, 120)}). Sign in, check with gusta agents, then rerun.`,
            `${loginTarget} 로그인이 필요하다: 헤드리스 단위의 로그인이 실패했다(${String(failure.message ?? '').replace(/[\r\n|]+/g, ' ').slice(0, 120)}). 로그인하고 gusta agents로 확인한 뒤 다시 실행한다.`])
            .catch((caught) => event('inbox-error', { error: caught.message }))
        }
        if (leftover) {
          dispatched = { ...(dispatched ?? { reason: 'interrupted', taskId: selected }), cause: failure.kind, snapshot: { ref: leftover.ref, commit: leftover.commit, base: leftover.base, files: leftover.files, fileCount: leftover.fileCount } }
          if (dispatched.reason !== 'split') leftover.handed = true
          job.recovery = dispatched
        }
        if (next !== route) limitNotes.set(selected, [...(limitNotes.get(selected) ?? []), { kind: failure.kind, tool: failure.tool, ...(failure.account ? { account: failure.account } : {}), ...(failure.family ? { family: failure.family } : {}), ...(failure.resetAt ? { resetAt: failure.resetAt } : {}), ...(failure.estimated ? { estimated: true } : {}) }])
        // Nothing left to run it on, or no room for a unit before the closing window: the boundary decides.
        if (!next || (repairBy === null && deadline - reserve.ms - deps.now() < MIN_UNIT_MS)) {
          priorityTask = selected
          if (dispatched) recovery = dispatched
          requeue = true
          break
        }
        if (next === route) {
          retried = true
          await deps.sleep(OVERLOAD_RETRY_MS, controller.signal)
          if (stopped) { requeue = true; break }
        } else {
          await event('route-fallback', { unit: count + 1, task: selected, from: runLabel(route), to: runLabel(next), reason: failure.kind, ...(failure.resetAt ? { resetAt: failure.resetAt } : {}) })
          await announceAccountSwitch(route, next, { root, env: { ...process.env, ...options.env }, call: deps.callLocal })
          route = next; retried = false
        }
        limitMs = repairBy !== null ? Math.min(timeoutMs, Math.max(1, repairBy - deps.now())) : Math.min(unitLimit(selected), Math.max(1, deadline - reserve.ms - deps.now()))
        Object.assign(job, { route, timeLimit: { minutes: Math.max(1, Math.round(limitMs / 60000)), cutAt: new Date(Date.now() + limitMs).toISOString() } })
      }
      if (firstUnit && (requeue || receipt.inputTooLarge)) checkGates.delete(selected)
      // An attempt that a limit ended can have committed, and the next unit starts after it.
      if (requeue || receipt.inputTooLarge) await noteMade(before.head)
      if ((requeue || receipt.inputTooLarge) && TASK_ID.test(selected ?? '')) await recordParts(selected, before, { head: (await git(root, ['rev-parse', 'HEAD'])).trim(), inbox: await inboxNow() })
      if (requeue || receipt.inputTooLarge || receipt.wrapped) openUnit = null
      if (requeue) { await save(); continue }
      // Too large to send even with its brief paged: no model ran, so it is no unit, failure or stall.
      // The task waits for the owner with its size and the way out; anything else ends the run.
      if (receipt.inputTooLarge) {
        await event('input-too-large', { task: selected, ...receipt.inputTooLarge })
        if (!TASK_ID.test(selected ?? '')) throw new SkillPackageError(receipt.error)
        await parkTask(selected, null, receipt.refusal, 'inputTooLarge')
        if (recovery?.taskId === selected) recovery = null
        if (priorityTask === selected) priorityTask = null
        await save()
        continue
      }
      // Every unit through that adapter would do the same: the run ends with the way out.
      if (receipt.wrapped) {
        await event('adapter-wrapped', { task: selected })
        throw new SkillPackageError(receipt.wrapped)
      }
      if (receipt.paged) await event('brief-paged', { unit: count + 1, task: selected, ...receipt.paged })
      count++
      // What the unit left is checked before anything can leave this machine: the log the host keeps
      // and the unit's own words are redacted, and work holding a secret value is set aside.
      let leaked = null
      if (secretGuard?.names.length) {
        await secretGuard.redactFile(receipt.log).catch(() => {})
        receipt = secretGuard.scrub(receipt)
        const leakTask = selected || receipt.result?.id || null
        try { leaked = await setAsideLeak(before.head, TASK_ID.test(leakTask ?? '') ? leakTask : null) } catch (caught) {
          // The branch could not be cleaned: nothing of this run is submitted or pushed.
          secretLeak = { unit: count, task: leakTask, branch: context.workspace.git.branch ?? null, error: caught.message }
          dispatches.push({ ...receipt, result: null, unit: count, task: leakTask, route, at: new Date(deps.now()).toISOString(), ms: deps.now() - unitStart, secretLeak: true })
          await event('secret-leak', secretLeak)
          reason = 'secret-leak'; break
        }
        // Nothing the unit reported stands: its work is off the branch.
        if (leaked) receipt = { ...receipt, exitCode: receipt.exitCode || 1, result: null, error: `secret-leak: ${leaked.secrets.join(', ')}` }
      }
      const coordinated = await coordNow()
      const after = { head: (await git(root, ['rev-parse', 'HEAD'])).trim(), state: await readFile(stateFile, 'utf8'), inbox: inboxEntries(coordinated.doc.inbox).map((entry) => entry.line), coordination: coordinated.doc, accepted: await acceptedOf(selected) }
      const cut = CUT.has(receipt.stopped)
      const failed = receipt.exitCode !== 0 || !receipt.result
      const { adopted, from: planFrom } = planning && !leaked
        ? await adoptRequest(openUnit.head, after.head, failed || receipt.stopped ? null : receipt.result) : {}
      if (!planning) await noteMade(before.head)
      if (adopted?.task) {
        selected = adopted.task
        dispatched = null
        openUnit = { ...openUnit, subject: undefined }
      }
      const request = planning && !selected
      // A unit without an assigned task still names the one it finished.
      const worked = merging ? null : selected || (!request && ['task', 'fix'].includes(receipt.result?.kind) ? receipt.result.id : null)
      if (TASK_ID.test(worked ?? '')) await recordTask(worked, before, { head: after.head, inbox: inboxEntries(coordinated.doc.inbox) }, receipt.checks?.last ?? [])
      // Its parts are on record: a run that goes on from here counts only what comes later.
      if (!request) openUnit = { ...openUnit, task: worked, head: after.head }
      const taskId = merging ? null : selected || receipt.result?.id || null
      // Ended by a termination signal: no attempt, and the unit is not counted. While the run itself lives on, a second
      // such end of the same work in a row is a failure like any other: something other than a restart ends it.
      const subject = taskId ?? (merging ? 'land-conflict' : 'request'), bySignal = !leaked && terminated(receipt), noAttempt = bySignal && (stopped || receipt.stopped === 'signal' || !signalled.has(subject))
      bySignal ? signalled.add(subject) : signalled.delete(subject)
      if (noAttempt) signalEnds++
      // continue: the unit worked and left the rest to a fresh unit, like a cut (not a blocker).
      const continuing = !failed && receipt.result.outcome === 'continue'
      // What a unit leaves uncommitted is its own attempt, whatever its outcome: it is kept aside as a
      // snapshot (a ref beside the branch, nothing lost) so the next unit starts clean and a
      // continuation can restore it. A stop (the user's, the deadline's) leaves the tree as it is.
      const leftover = noAttempt ? await keepLeftover(taskId, 'signal', `-signal${signalEnds}`) : !receipt.stopped || cut ? await keepLeftover(taskId, receipt.stopped ?? (failed ? 'failed' : receipt.result.outcome)) : null
      // A unit that ended its task unfinished with no commit and no newly checked acceptance made no
      // progress on it: the next unit for that task runs on another tool or a higher tier (routeFor avoid).
      // A continue that leaves work (its snapshot) handed the rest on: the task keeps its route.
      // A blocked unit that names a completion command left a wait the host checks, not a stall.
      const waitFor = !failed && receipt.result.outcome === 'blocked' && receipt.result.blocker?.until && TASK_ID.test(taskId ?? '') ? receipt.result.blocker : null
      const unfinished = (receipt.result?.outcome === 'blocked' && !waitFor) || (continuing && !leftover)
      // An intermediate commit can show progress but does not turn a failed attempt into a handoff.
      const retryElsewhere = failed || (unfinished && before.head === after.head && after.accepted <= before.accepted)
      if (!noAttempt && TASK_ID.test(selected ?? '')) {
        // An adapter runs with no route when no tool can run now: that leaves none to avoid.
        if (retryElsewhere) { if (route) stalled.set(selected, [...(stalled.get(selected) ?? []).filter((entry) => runLabel(entry) !== runLabel(route)), route]) }
        else if (after.accepted > before.accepted || (!failed && receipt.result.outcome === 'completed' && ['task', 'fix'].includes(receipt.result.kind))) stalled.delete(selected)
      }
      const moved = limitNotes.get(selected)
      limitNotes.delete(selected)
      const entry = { ...receipt, unit: count, task: taskId, ...(request ? { subject: 'request' } : {}), route, head: after.head, at: new Date(deps.now()).toISOString(), ms: deps.now() - unitStart, ...(leftover ? { leftover: { ref: leftover.ref, files: leftover.fileCount } } : {}), ...(moved ? { fallback: moved } : {}) }
      dispatches.push(entry); pending.push(entry)
      await checkpoint()
      // A real unit's duration sizes the repair buffer of the closing reserve.
      if (!failed) await recordTiming(context.runtime, timingKey('unit'), deps.now() - unitStart)
      if (noAttempt) count--
      const assignedTask = selected && !['split', 'blocked-task'].includes(dispatched?.reason)
      const reportedClose = !failed && receipt.result.outcome === 'completed' &&
        (receipt.result.kind === 'task' || (receipt.result.kind === 'fix' && assignedTask))
      // A completed split narrows the task: its count restarts, and it is not split again.
      if (dispatched?.reason === 'split' && !failed && !continuing && receipt.result.outcome !== 'blocked') ladder.set(dispatched.taskId, { cuts: 0, split: true })
      if (request && !adopted && !leaked) {
        if (!failed && ['parked', 'no_work'].includes(receipt.result.outcome)) reason = 'parked-only'
        // A cut or failed publication leaves the original range and snapshot for
        // the next unit, including when this host ends before the next dispatch.
        recovery = resumedRequest(dispatched, { from: planFrom, leftover, route: heldRoute(route, prefer) })
        if (failed && !noAttempt) recovery.cause = 'failed'
        else if (continuing) recovery.cause = 'continue'
      } else if (noAttempt) {
        // The next boundary looks at land again and finds the conflict anew.
        if (merging) { entry.subject = 'land-conflict'; landConflict = null }
        else if (TASK_ID.test(taskId ?? '') && await archived(taskId)) {
          leaveClose({ ...openUnit, task: taskId }, { review: options.review, left: dispatched, leftover })
          // The host was told to end too: the next run judges the close, and until then its review holds the merge.
          if (stopped || receipt.stopped) await holdReview(taskId, options.review, route)
          else await settleCut(entry)
        } else if (TASK_ID.test(taskId ?? '')) { recovery = resumed(dispatched, taskId, leftover, heldRoute(route, prefer)); priorityTask = taskId }
      } else if (merging) {
        // A completion claim alone cannot establish a merge. Both tips must be in the commit.
        const contains = async (tip) => await git(root, ['merge-base', '--is-ancestor', tip, after.head], [1, 128]) !== null
        const merged = !failed && !receipt.stopped && receipt.result.outcome === 'completed' && !leftover &&
          before.head !== after.head && await contains(before.head) && await contains(landConflict.behind)
        entry.subject = 'land-conflict'
        if (merged) {
          if (!fromIntegration(landConflict.land)) since = landConflict.behind
          await event('land-synced', { action: 'merge-unit', land: landConflict.land, merged: landConflict.behind })
          landConflict = null
        } else entry.parked = true
      } else if (adopted?.closed || reportedClose) {
        // The assignment is authoritative. A request's verified archive also
        // identifies its close when the unit ended before returning a receipt.
        const reported = adopted?.closed ?? receipt.result.id
        if (!TASK_ID.test(taskId ?? '')) throw new SkillPackageError('completed task receipt has no valid assigned task ID', [String(reported)])
        recovery = null
        await settleClose(taskId, { entry, reported, lint: lintBefore, state: before.state, snapshot: kept(leftover), worker: route, brief })
      } else if (!failed && !continuing) {
        // A unit owns planning as well as implementation. Give a blocked task a
        // fresh planning unit even if its STATE row is no longer runnable.
        const waiting = waitFor ? await startWait(taskId, waitFor).then(() => true, async (caught) => { await event('external-wait-error', { task: taskId, error: caught.message }); return false }) : false
        recovery = receipt.result.outcome === 'blocked' && !waiting && /^T\d+$/.test(taskId ?? '')
          ? { reason: 'blocked-task', taskId, previousResult: receipt.result, ...(leftover ? { snapshot: kept(leftover) } : {}) } : null
        if (recovery) priorityTask = taskId
        if (waiting) { entry.waiting = true; if (priorityTask === taskId) priorityTask = null }
        if (receipt.result.outcome === 'parked' && taskId === priorityTask) priorityTask = null
        if (receipt.result.outcome === 'parked' && TASK_ID.test(taskId ?? '')) {
          // The unit wrote its own reason. The failure it leaves is the host's to write, before the claim goes.
          await recordBroken(taskId, 'parked')
          await releaseTask(taskId)
          if (scope?.size === 1 && scope.has(taskId)) reason = 'parked-only'
        }
      } else if (!leaked && (cut || leftover || continuing) && /^T\d+$/.test(taskId ?? '')) {
        // An unfinished unit is work for the next fresh unit, not the end of the run.
        const rung = { ...(ladder.get(taskId) ?? { cuts: 0, split: false }) }
        rung.cuts++
        ladder.set(taskId, rung)
        const snapshot = kept(leftover ?? (dispatched?.taskId === taskId ? dispatched.snapshot : null))
        const step = nextRung(rung)
        if (step === 'park') {
          await parkTask(taskId, snapshot)
          entry.parked = true; recovery = null
          if (priorityTask === taskId) priorityTask = null
        } else {
          recovery = { reason: step, cause: receipt.stopped ?? (continuing ? 'continue' : 'failed'), taskId, cuts: rung.cuts, split: rung.split, ...(snapshot ? { snapshot } : {}), ...(continuing && receipt.result.next ? { next: receipt.result.next } : {}) }
          priorityTask = taskId
        }
      }
      if (checkGates.get(taskId)?.broken && !await claimed(taskId)) await recordBroken(taskId)
      if (leaked) {
        Object.assign(entry, { secretLeak: leaked, ...(leaked.parked ? { parked: true } : {}) })
        if (recovery?.taskId === leaked.task) recovery = null
        if (priorityTask === leaked.task) priorityTask = null
      }
      // A unit cut while it was changing things was working, not failing: only an idle cut counts.
      // An inbox line counts too: a unit that only parked or decided something wrote nothing to the tree.
      const progressed = before.head !== after.head || before.state !== after.state || before.inbox.join('\n') !== after.inbox.join('\n') || Boolean(leftover)
      if (!noAttempt) {
        failureStreak = failed && !(cut && progressed) ? failureStreak + 1 : 0
        noProgress = progressed ? 0 : noProgress + 1
      }
      openUnit = null
      // The record of a run that ends here names the tasks this unit planned, too.
      const left = await readFile(stateFile, 'utf8').catch(() => null)
      if (left !== null && scope) growScope(summarizeState(left).tasks)
      if (left !== null) openTasks = summarizeState(left).tasks.map(({ id }) => id).filter((id) => TASK_ID.test(id ?? '') && inScope(id))
      await save()
      // At most one notice per unit, only when it left the owner something to judge (after any park).
      const judged = judgmentItems(before, { state: after.state, inbox: entry.parked ? await inboxLines() : after.inbox }, receipt.result, { foreign: foreignTasks(after.state, after.coordination, options.tag) })
      const notice = judged.length ? judgmentNotice(entry.unit, taskId, judged) : null
      if (notice) notify(() => loopEvent(directory, { runId, tag: options.tag, cwd: root, notifyCommand: options.notifyCommand }, 'needs-judgment', notice))
      // One line a waiting host reports (vibe loop --wait-event unit-finished); it carries the unit's judgment.
      await event('unit-finished', { unit: entry.unit, task: taskId, kind: receipt.result?.kind ?? null, outcome: entry.specGate?.ok === false ? 'rejected by spec gate' : entry.checkGate?.held ? 'held by a failed task check' : receipt.result?.outcome ?? (cut ? `cut (${receipt.stopped})` : bySignal ? `ended by ${receipt.signal}` : 'failed'), route: runLabel(route), ...(route?.account ? { account: route.account } : {}), ...(route?.kind ? { workKind: route.kind } : {}), ms: entry.ms, ...(entry.parked ? { parked: true } : {}),
        ...(notice ? { judgment: { count: notice.count, items: notice.items, more: notice.more } } : {}) })
      if (cut) await event('unit-cut', { unit: entry.unit, task: taskId, cause: receipt.stopped, ms: entry.ms, snapshot: leftover?.ref ?? null, next: recovery?.taskId === taskId ? recovery.reason : entry.parked ? 'parked' : null })
      else if (receipt.stopped) {
        reason = receipt.stopped
        if (reason === 'signal' && !stopReason) stopSignal = receipt.signal ?? null
        if (['stop-file', 'signal', 'max-hours'].includes(reason)) stop(reason)
        else { error = receipt.error ?? `unit stopped: ${reason}`; await event('failed', { reason, error }) }
        break
      }
      if (await present(stopFile)) stop('stop-file')
      if (stopped) { reason = stopReason; break }
      if (leaked && !leaked.parked) { reason = 'secret-leak'; break }
      if (merging && landConflict) { reason = 'land-conflict'; break }
      // The full boundary is host-owned: receipt -> record -> config -> next unit.
      phase = 'boundary'
      await assertClean()
      await applyRequests()
      if (reason) break
      await copyOut('unit')
      if (elsewhere) { reason = 'session-moved'; break }
      await mergeFinished()
      if (failureStreak >= 2) { reason = 'session-failures'; break }
      if (noProgress >= 2) { reason = 'no-progress'; break }
      if (failed) continue
      // Local rows only; the next boundary's status fetches before any remote-dependent decision.
      const afterStatus = await deps.status({ ...options, targetRoot: root, tag: options.tag, fetch: false })
      if (priorityTask && afterStatus.remaining && !afterStatus.remaining.some((task) => task.id === priorityTask)) priorityTask = null
      if (count >= maxUnits) { reason = 'max-units'; break }
      const completed = pending.filter((entry) => ['task', 'fix'].includes(entry.result?.kind) && entry.result.outcome === 'completed' && entry.specGate?.ok !== false && !entry.checkGate?.held).length
      const landEach = !deps.integration && appliedConfig.pushEachUnit
      if (landEach || completed >= batchSize || !afterStatus.runnable?.length) await flush(false, Boolean(landEach && context.target))
    }
  } catch (caught) {
    if (controller.signal.aborted || stopReason) reason = stopReason ?? 'cancelled'
    else { reason = 'failed'; error = caught.message; await event('failed', { error }) }
  }
  finally {
    try {
      await finalizeRun()
    } catch (caught) {
      // Even an unexpected failure of the close must leave a terminal signal for
      // the independent watcher. Resource release below also runs on I/O errors.
      await atomicJSON(path.join(directory, 'terminal.json'), redacted({ ...snapshot(), running: false, status: 'failed', error: caught.message }))
      throw caught
    } finally {
      turn.close()
      clearInterval(watcher)
      process.off('SIGINT', interrupted)
      process.off('SIGTERM', interrupted)
      if (watching) await watching
      if (awake) await vibeAwake({ targetRoot: root, stop: true }).catch(async (caught) => {
        operationalErrors.push({ operation: 'awake-end', error: caught.message })
        await event('metadata-error', { operation: 'awake-end', error: caught.message })
      })
      await releaseLoop(lock, runId)
    }
    // Every terminal state ends with one summary for the owner, after the lock is free.
    await Promise.all(deliveries)
    const closed = snapshot()
    const waiting = await runWaiting(closed, await inboxNow().then((entries) => entries.map((entry) => entry.line), () => []))
    summary = redacted(finishedSummary(closed, waiting))
    await notify(async () => finishedEvent(directory, { runId, tag: options.tag, cwd: root, notifyCommand: options.notifyCommand }, summary))
  }
  async function finalizeRun() {
    ended = reason
    if (initialized) {
      try {
        phase = 'finalizing'
        heldWait = null
        // Failed units left nothing behind (keepLeftover), so the work earlier units committed
        // still goes through the gate and out. Only a host error or a cancellation skips it.
        // A commit that carries a secret value is never submitted, landed or pushed.
        // Nor does a host whose session another device went on with submit it.
        if (!error && !controller.signal.aborted && reason !== 'stop-file' && !secretLeak && !landConflict && !elsewhere && (!requestText || requestPlanned) && deps.now() < deadline) {
          await reviewOpen('closing')
          if (!await syncReviews()) throw new SkillPackageError('리뷰 판정이 없는 태스크의 결정함 줄을 쓰지 못해 아무것도 합치지 않았습니다. 조정 브랜치를 쓸 수 있게 한 뒤 다시 실행하세요.', [...openReviews.keys()])
          await mergeFinished()
          closedOk = await flush(true) === true
        }
      } catch (caught) {
        if (controller.signal.aborted || stopReason) reason = stopReason ?? reason
        else { error ??= caught.message; reason = 'failed'; await event('failed', { error: caught.message }) }
      }
    }
    // However the run ends, the line of an open review is written before anything else of the tag can merge.
    if (initialized && openReviews.size) {
      if (!await syncReviews()) operationalErrors.push({ operation: 'review-line', error: `no inbox line for ${[...openReviews.keys()].join(' ')}` })
      // A run that ran no unit and got no verdict either says so instead of asking for the same again.
      if (options.review && (count || !reviewTries.start.size)) for (const id of openReviews.keys()) reviewAgain ||= Boolean(taskParts.get(id)?.parts.length && (options.adapter || routeRecord(await routeReview(id, openReviews.get(id).worker).catch(() => ({})))))
    }
    // Preflight and no-work exits are measured too.
    if (measurementRun) {
      try { measurement = await deps.finishUsageRun(measurementRun, dispatches.length) }
      catch (caught) {
        measurement = { status: 'unavailable', error: caught.message }
        await event('measurement-error', { error: caught.message })
      }
    }
    if (initialized) {
      await suggestSlowChecks()
      // A repair or a local landing can advance HEAD after the submitted commit.
      // Only the last receipt describes this session's remote copy.
      // However the session stops (a cancellation, a host error, a land conflict, no unit at all), its
      // committed work goes to the remote work branch: another device goes on from there.
      // Without a remote, or with session-push off, it stays on this device and the receipt says so.
      if (deps.integration && !secretLeak) {
        const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
        const there = sessionBranch?.pushed && (head === integrationState?.pushed || sessionBranch.head === head)
        if (there || head !== integrationState?.pushed) {
          const sent = await publishSession('close', there ? sessionBranch : null)
          const failed = [sent, sent.record].find((part) => part && !part.pushed)
          // A record another device replaced is that device's to go on from: the receipt names it.
          if (failed && !['no-remote', 'push-disabled', 'remote-ahead'].includes(failed.reason)) {
            if (failed.reason === 'push-failed') sessionBranch.nextAction = `From the session worktree, check remote access and retry the closing commit with vibe session publish --tag ${options.tag}`
            operationalErrors.push({ operation: 'session-push', error: failed.error ?? failed.reason })
          }
        }
      }
      // The session ends here: its row leaves the coordination branch after the last gate and
      // push (it was working until now) and before prune, which keeps the wip/<tag> of a tag that
      // still has a row. Nothing in the tree changes; a failure is an operational error, not a lost push.
      // No refresh may follow it: one would register the session again.
      rowOpen = false
      if (beating) await beating
      await metadataStep('active-end', endRow).catch(() => {})
      if (deps.integration && !integrationState?.merged) {
        const changed = await changedSince(since)
        await (await openIntegration(context)).close({ tag: options.tag, empty: !changed.length, reason: reason ?? 'session-stopped' }).catch((caught) => event('integration-close-error', { error: caught.message }))
      }
    }
    // After the last push: the one removal of what has landed (prune-branches), also when the loop ended
    // with an error. Only a loop that ended well gives up its wip/<tag>: a failed one keeps that snapshot
    // for recovery. A prune error is reported, never a loop failure.
    if (initialized) pruned = await deps.prune({ ...options, targetRoot: root, tag: error ? undefined : options.tag }).catch((caught) => ({ ok: false, error: caught.message }))
    clearInterval(watcher)
    if (watching) await watching
    if (initialized) objective = await objectiveFacts().catch(() => null)
    closedAt = deps.now()
    closing = true
    try {
      await controlTransaction(path.join(directory, 'requests-control'), async () => {
        for (const request of await readRequests(directory, runId)) {
          if (request.status !== 'pending') continue
          const applied = configHistory.find((entry) => entry.id === request.id)
          await atomicJSON(requestPath(directory, request), applied ?? { ...request, status: 'cancelled', reason })
        }
        await save()
      })
      if (reason === 'session-failures') await event('failed', { reason })
      await event('stopped', { reason, error })
    } catch (caught) {
      operationalErrors.push({ operation: 'final-state', error: caught.message })
      await event('failed', { operation: 'final-state', error: caught.message })
      // Separate fallback lets status/supervision recognize a failed final manifest write.
      await atomicJSON(path.join(directory, 'terminal.json'), redacted({ ...snapshot(), running: false, status: 'failed', error: error ?? caught.message }))
    }
  }
  const terminalEvent = await readJSON(plan.notification.terminalEvent).catch(() => null)
  return { ...plan, verify, batchVerify, requiredVerificationTiers, sessionWorkspace, integration: integrationState, ...(sessionBranch ? { sessionBranch } : {}), ...(continued ? { continued } : {}), limits: { ...plan.limits, maxHours: hours }, deadline: new Date(deadline).toISOString(), workDeadline: new Date(deadline - reserve.ms).toISOString(), reserve, gate: gateState(), ...receipt(), finishedSummary: summary, notification: { ...plan.notification, ...(terminalEvent?.runId === runId ? { delivery: terminalEvent.delivery, deliveredToHook: terminalEvent.deliveredToHook, receipt: terminalEvent.receipt } : {}) }, runId, ok: !error && !operationalErrors.length && reason !== 'session-failures', reason, ...(hintFor(reason) ? { hint: hintFor(reason) } : {}), ...(landConflict ? { landConflict } : {}), ...(heldByOthers.length ? { heldByOthers } : {}), ...(heldSeen.size ? { heldSeen: [...heldSeen.values()] } : {}), ...(unpublished ? { unpublished } : {}), ...(unreleased ? { unreleased } : {}), stopReason, error, operationalErrors, appliedConfig, configHistory, units: count, report: null, pruned, codePushed, priorityTask, recovery, manifest, ...(secretLeaks.length ? { secretLeaks } : {}), ...(secretLeak ? { secretLeak } : {}),
    time: timeBreakdown({ dispatches, batches, totalMs: deps.now() - start }), ...(taskChecks().runs ? { taskChecks: taskChecks() } : {}), ...(measurement ? { measurement } : {}), ...(limitHits.length ? { usageLimits: limitHits } : {}) }
}
