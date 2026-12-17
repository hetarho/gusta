import { watchFile, unwatchFile } from 'node:fs'
import path from 'node:path'
import { integratedTasks, taskEvidence, evidenceText } from './work-evidence.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { readScriptContext, classifyE2e } from './e2e-policy.mjs'
import { commitSource } from './spec-context.mjs'
import { readSetting, agentList } from './settings.mjs'
import { readTaskBoard } from './task-board.mjs'
import { readRuntime, runtimeRoot } from './work-runtime.mjs'
import { groupBoard, decisionKey, workInternals } from './work-groups.mjs'
import { runnerHealth } from './work-runner.mjs'
import { activeAttempt, unitTasks, overlaps } from './work-policy.mjs'
import { planUnits } from './task-graph.mjs'
import { SkillPackageError } from './errors.mjs'

const brief = (text, size = 300) => {
  const value = String(text ?? '').replace(/\s+/gu, ' ').trim()
  return value.length > size ? value.slice(0, size) + '…' : value
}
const pending = entry => entry.status === 'blocked' && entry.decision && !entry.decision.answeredAt

// Watch the registry on the project machine, even when the editor view is
// hidden. A heartbeat must not trigger a task scan, a model call or a frame.
export function watchQuestions(workspace, notify, { watch = watchFile, unwatch = unwatchFile } = {}) {
  if (!workspace.git) return () => {}
  const root = runtimeRoot(workspace)
  const file = path.join(root, 'state.json')
  let current = null, revision = 0, disposed = false
  async function read() {
    const version = ++revision
    let next = null
    try {
      const state = await readRuntime(root)
      const waiting = Object.values(state.attempts)
        .filter(entry => state.groups[entry.group]?.status === 'active' && pending(entry) && !entry.directive)
        .sort((a, b) => String(a.decision.at).localeCompare(String(b.decision.at)))
      if (waiting.length) next = { count: waiting.length, work: waiting[0].group }
    } catch { /* The full board reports corrupt state. Clear stale counts. */ }
    if (disposed || revision !== version || (next?.count === current?.count && next?.work === current?.work)) return
    current = next
    notify(next)
  }
  watch(file, { interval: 5000, persistent: false }, read)
  read()
  return () => { disposed = true; unwatch(file, read) }
}

const recent = (state, work) => (state.history ?? []).filter(event => !work || event.group === work).slice(-16).reverse()
  .map(({ sequence, at, group, taskId, previousStatus, status, changes }) => ({
    sequence, at, group, taskId, previousStatus, status,
    provider: changes.dispatch?.provider, role: changes.dispatch?.role, dispatch: changes.dispatch?.status,
    verdict: changes.review?.verdict, outcome: changes.lastRun?.outcome,
  }))

function groupInfo(group, attempts, counts) {
  const runner = group.runner
  const local = attempts.filter(entry => entry.group === group.id)
  return {
    id: group.id, status: group.status, branch: group.branch,
    state: runner ? runnerHealth(runner) : group.lastRun ? 'stopped' : 'idle',
    outcome: runner ? undefined : group.lastRun?.outcome,
    waitingUntil: runner?.decisionWait?.deadlineAt, limitedUntil: runner?.limitWait?.until,
    questions: local.filter(pending).length,
    blocked: local.filter(a => a.status === 'blocked').length,
    active: local.length,
    dispatched: runner ? (counts.get(runner.id)?.size ?? 0) : group.lastRun?.dispatched,
    maxDispatches: (runner ?? group.lastRun)?.maxDispatches,
  }
}

// Keep the display projection independent of the full runtime record. Even old
// records may contain log tails, shell commands, private notes and local paths.
function assignment(entry, work) {
  if (!entry) return null
  const { group, taskId, status, dispatch, review, decision } = entry
  if (group !== work) return { group, taskId, status }
  return {
    group, taskId, status, owner: brief(entry.owner, 80), reason: brief(entry.reason),
    queued: Boolean(entry.directive), worker: entry.workerRoute?.tool,
    dispatch: dispatch && { provider: dispatch.provider, model: dispatch.model, role: dispatch.role, slot: dispatch.slot,
      status: dispatch.status, handoffs: dispatch.handoffs, startedAt: dispatch.startedAt, finishedAt: dispatch.finishedAt, summary: brief(dispatch.summary) },
    review: review && { verdict: review.verdict, summary: brief(review.summary), findings: review.findings?.length ?? 0 },
    decision: pending(entry) ? { key: decisionKey(entry), question: brief(decision.question, 800), at: decision.at,
      options: (decision.options ?? []).slice(0, 12).map(item => brief(item)), recommendation: brief(decision.recommendation) } : undefined,
  }
}

// Only known fast, committed scripts can be offered as missing checks. Never
// accept a shell string or include script bodies in a status message.
export async function checkChoices(root, commit) {
  const { manager, scripts } = await readScriptContext(root, { readSource: commitSource(root, commit).read })
  const names = ['typecheck', 'lint', 'format:check', 'test:unit', 'test:fast', 'test:affected', 'unit', 'check:types', 'check:unit']
  return names.filter(name => scripts[name]?.trim()).map(name => ({
    name, command: manager + ' ' + name,
    scripts: Object.fromEntries(['pre' + name, name, 'post' + name].filter(key => scripts[key]).map(key => [key, scripts[key]])),
  })).filter(choice => !classifyE2e(choice.command, { scripts }) && !Object.values(choice.scripts).some(command => classifyE2e(command, { scripts })))
}

async function finalCheck(context, { group, verified }) {
  if (verified?.current) return { state: 'passed' }
  if (group.operation?.kind === 'finishing') return { state: 'running' }
  if (group.finishFailure) return { state: 'failed' }
  if (group.ready) {
    const current = (await workInternals.groupReadiness(context, group)).current
    if (current) return { state: group.integration?.reason === 'integration-failed' ? 'failed' : 'pending', reason: group.integration?.reason ?? group.ready.status }
  }
  if (verified || group.ready) return { state: 'outdated' }
  return { state: group.verify?.group?.length ? 'not-run' : 'not-configured' }
}

// A task may still be open on the caller's branch after another group has
// integrated it. This is a warning, not ownership of a new assignment.
export function coveredTasks(state) {
  const map = new Map()
  for (const group of Object.values(state.groups)) {
    if (group.status !== 'active') continue
    for (const id of group.taskScope ?? []) map.set(id, { work: group.id, integrated: false })
  }
  for (const attempt of Object.values(state.attempts)) {
    if (attempt.status !== 'integrated' || state.groups[attempt.group]?.status !== 'active') continue
    for (const id of unitTasks(attempt)) map.set(id, { work: attempt.group, integrated: true })
  }
  return map
}

// Per editor connection, reuse just one immutable document snapshot.
// groupBoard annotates tasks with current ownership, so return a fresh copy.
export function monitorTaskReader(read = readTaskBoard) {
  let last
  return async options => {
    const workspace = options.inspection
    const root = workspace.git.root
    const commit = await workInternals.head(root, options.ref)
    if (last?.commit !== commit || last.root !== root || JSON.stringify(last.workspace.warnings) !== JSON.stringify(workspace.warnings)) {
      const board = await read({ ...options, ref: commit })
      if (!board.ok || board.warnings.length) return board
      last = board
    }
    return { ...structuredClone(last), workspace }
  }
}

export async function workMonitor({ targetRoot, work, task }, { readTasks = readTaskBoard } = {}) {
  if (task && !work) throw new SkillPackageError('태스크 상세 조회에는 작업 묶음이 필요합니다.')
  const workspace = await inspectWorkspace({ targetRoot })
  if (!workspace.git?.head) throw new SkillPackageError('커밋이 있는 Git 프로젝트를 열어 주세요.')
  const root = runtimeRoot(workspace)
  const state = await readRuntime(root)
  const live = Object.values(state.attempts).filter(activeAttempt)
  const owners = new Map(live.flatMap(entry => unitTasks(entry).map(id => [id, entry])))
  const counts = new Map()
  for (const event of state.history ?? []) {
    const d = event.changes.dispatch
    if (!d?.runner || !d.id || d.runner !== state.groups[event.group]?.runner?.id) continue
    if (!counts.has(d.runner)) counts.set(d.runner, new Set())
    counts.get(d.runner).add(d.id)
  }
  const groups = Object.values(state.groups).reverse().sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'))
    .map(group => groupInfo(group, live, counts))
  const selected = groups.find(group => group.id === work)
  if (work && !selected) throw new SkillPackageError('묶음을 찾을 수 없습니다. 프로젝트 목록을 새로 고치세요.')
  const result = { schemaVersion: 1, groups, work: work || null, history: recent(state, work), tasks: [], warnings: [], errors: [] }
  if (task && selected?.status !== 'active') throw new SkillPackageError('활성 묶음의 태스크를 선택하세요.')
  if (selected && selected.status !== 'active') return result
  let board
  if (work) {
    try {
      const context = { workspace, root, cwd: workspace.git.root }
      board = await groupBoard(context, state, state.groups[work], readTasks)
      result.finalCheck = await finalCheck(context, board)
    } catch (error) {
      result.errors.push(brief(error.message))
      return result
    }
    if (task) return taskEvidence(workspace.git.root, board, task)
    result.integrated = integratedTasks(board)
    if (!board.group.runner && board.tasks.length) {
      result.agents = agentList(await readSetting({ root: workspace.git.root }, 'agents')) ?? []
      result.needsCheck = !board.group.verify?.unit?.length
      if (result.needsCheck) result.checks = (await checkChoices(workspace.git.root, board.commit)).map(choice => choice.name)
    }
    Object.assign(result, { limits: board.limits, summary: board.summary, verified: Boolean(board.verified?.current) })
  } else {
    board = await readTasks({ targetRoot, inspection: workspace, ref: workspace.git.head })
  }
  const covered = coveredTasks(state)
  const units = planUnits(board.tasks, board.doneIds)
  const byId = new Map(units.flatMap(unit => unit.ids.map(id => [id, unit])))
  result.commit = board.commit
  result.errors = board.errors.map(item => brief(item))
  result.warnings = board.warnings.map(item => brief(item))
  result.tasks = board.tasks.map(task => {
    const unit = byId.get(task.id)
    const entry = owners.get(task.id)
    const conflicts = entry ? [] : live.filter(a => overlaps(unit.touches, a.touches)).map(a => a.taskId)
    return {
      id: task.id, title: brief(task.title), lane: task.lane, st: task.st, mainSession: unit.mainSession,
      waitingOn: unit.waitingOn, conflicts, ...(!work && covered.has(task.id) ? { covered: covered.get(task.id) } : {}),
      ready: work ? task.claimable : board.ok && !board.warnings.length && unit.ready && !entry && !conflicts.length,
      assignment: assignment(entry, work),
    }
  })
  return result
}

const priority = task => task.assignment?.decision ? 0 : task.assignment ? 1 : 2
const orderedTasks = tasks => [...tasks].sort((a, b) => priority(a) - priority(b))

// A large project must never overflow the editor transport or evict its
// conversation. Prioritize questions and active units. CLI JSON stays complete.
export function editorMonitor(result) {
  const { work, groups, tasks, warnings, errors } = result
  const view = { ...result, integrated: result.integrated?.slice(0, 60), groups: groups.slice(0, 120), tasks: [], warnings: warnings.slice(0, 12), errors: errors.slice(0, 12) }
  if (work && !view.groups.some(group => group.id === work)) view.groups.unshift(groups.find(group => group.id === work))
  let remaining = 480000 - Buffer.byteLength(JSON.stringify(view))
  for (const task of orderedTasks(tasks)) {
    remaining -= Buffer.byteLength(JSON.stringify(task)) + 1
    if (remaining < 0) break
    view.tasks.push(task)
  }
  view.omitted = { groups: groups.length - view.groups.length, tasks: tasks.length - view.tasks.length }
  return view
}

export function monitorText(result) {
  if (result.id && result.unit) return evidenceText(result)
  const { groups, work, tasks, history, summary } = result
  const lines = groups.filter(group => !work || group.id === work).map(group =>
    [group.id, group.status, group.state, group.outcome, group.maxDispatches && ('배정 ' + group.dispatched + '/' + group.maxDispatches), '담당 ' + group.active, '차단 ' + group.blocked, '질문 ' + group.questions].filter(Boolean).join(' · '))
  lines.push(...result.errors, ...result.warnings)
  if (summary) lines.push('통합 ' + summary.completed + '/' + summary.total + ' · 진행 ' + summary.running + ' · 검토 ' + summary.review)
  const waitingUntil = groups.find(group => group.id === work)?.waitingUntil
  if (waitingUntil) lines.push('답변 대기  ' + new Date(waitingUntil).toLocaleString('ko-KR') + '까지')
  if (result.finalCheck) lines.push(['최종 검증', result.finalCheck.state, result.finalCheck.reason].filter(Boolean).join(' · '))
  if (result.needsCheck) {
    lines.push('단위 검사가 필요합니다.', ...result.checks.map(name => '/check ' + work + ' ' + name),
      '직접 등록  gusta work configure --work ' + work + ' --verify "<검사 명령>"')
  }
  for (const task of work ? orderedTasks(tasks) : tasks) {
    const a = task.assignment
    const d = a?.dispatch
    lines.push([task.id, task.title, a?.status ?? (task.covered ? (task.covered.integrated ? '통합됨 ' : '포함됨 ') + task.covered.work : task.mainSession ? '메인 세션' : task.ready ? '배정 가능' : '대기'),
      a && a.group !== work ? a.group : '', d && [d.role, d.provider, d.status].join(' '), a?.review?.verdict,
      task.waitingOn.length ? '선행 ' + task.waitingOn.join(' ') : '', task.conflicts.length ? '경로 중복 ' + task.conflicts.join(' ') : '',
      d?.handoffs?.length && '인계 ' + d.handoffs.join(' '), a?.queued && '전달 대기'].filter(Boolean).join(' · '))
    if (a?.decision && a.taskId === task.id) lines.push('  질문  ' + a.decision.question, ...a.decision.options.map(text => '  • ' + text), '  추천  ' + a.decision.recommendation, '  /reply ' + work + ' ' + task.id + ' <답변>')
    else if (a?.reason || a?.review?.summary || d?.summary) lines.push('  ' + (a?.reason || a?.review?.summary || d.summary))
  }
  if (result.integrated?.length) lines.push('최근 통합  ' + result.integrated.slice(0, 20).map(t => t.id).join(' '))
  if (history.length) lines.push('최근 활동', ...history.slice(0, 6).map(e => [e.at, e.group, e.taskId, e.status, e.provider, e.dispatch, e.verdict, e.outcome].filter(Boolean).join(' ')))
  return lines.join('\n') || '표시할 작업이 없습니다.'
}
