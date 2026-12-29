import { readFile, mkdir, writeFile, access } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { inspectWorkspace, git, batchShow, gitOperation } from './workspace.mjs'
import { readTaskBoard } from './task-board.mjs'
import { quoteLine, quoteFields, sections, splitRefs, TASK_ID, INBOX_LINE, yymmdd } from './spec-format.mjs'
import { closeTasks, updateTaskNext } from './state-doc.mjs'
import { withSt, archiveTaskFile } from './task-doc.mjs'
import { assembleBrief, commitSource } from './spec-context.mjs'
import { runtimeRoot, readRuntime, transaction, unlockRuntime, canonicalDestination, worktreeHome } from './work-runtime.mjs'
import { SkillPackageError } from './errors.mjs'
import { lintSpec } from './spec-lint.mjs'
import { carrySessionSettings, readSetting } from './settings.mjs'
import { progressSnapshot, progressState, workSummary, progressChecks } from './work-progress.mjs'
import { planUnits, mainSessionTasks } from './task-graph.mjs'
import { checkKey, commitTree, cachedPass, recordPass, withHeavyLock, recordTiming, timingKey } from './check-cache.mjs'
import { mergeCheckout } from './git-merge.mjs'
import { yammyBranch, yammyDeadline } from './yammy-policy.mjs'
import { conversationOfEnv } from './web-contract.mjs'
import { vibeSession } from './vibe-session.mjs'
import { coordWrite, coordView, recordLanded, assertCoordinator } from './vibe-coord.mjs'
import { readSessions, applyEvent, GROUP_TAG } from './coord-doc.mjs'
import { openIntegration } from './integration-gate.mjs'
import { holdsNow, holdText, unitHold } from './work-reservation.mjs'
import { finalizeIntegration } from './integration-run.mjs'
import { openIntegrationBranch, startCommit } from './integration-branch.mjs'
import { assertImplementationWorkspace, sessionWorkspacePolicy } from './session-workspace.mjs'
import { mergeAgentAcceptance } from './agent-acceptance.mjs'
import { runCheckCommand, prepareWorkspace, prepareFailure } from './workspace-prepare.mjs'
import { readE2ePolicy, judgeE2e, e2eHint, E2ePolicyError, NOTHING_RAN, productStage } from './e2e-policy.mjs'

import { activeAttempt as active, workerBusy, pendingReview, unitBranch, workLimits, invalidateReview, overlaps, rankedUnits, unitTasks, touchesErrors, approvedTasks, scopedBoard, isTestPath, archivedTasks } from './work-policy.mjs'
export { inspectWork, workStatus } from './work-status.mjs'
export { runCheckCommand }
const now = () => new Date().toISOString()
const date = () => yymmdd()
const creator = () => ({ pid: process.pid, host: os.hostname() })
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const digest = (value) => createHash('sha256').update(value).digest('hex')
// The group's session tag. A record from before groups had one gets the tag its finish always used.
const groupTag = (group) => group.integrationTag ?? digest(group.id).slice(0, 8)
const head = async (root, ref = 'HEAD') => (await git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim()
const ancestor = async (root, old, next) => (await git(root, ['merge-base', '--is-ancestor', old, next], [1])) !== null
const clean = async (root) => !(await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim()
const blob = (root, commit, file) => git(root, ['show', `${commit}:${file}`], [128])
// blob() for `files` at one commit, read together in one batch; anything the batch cannot answer
// exactly, and any other file, is read on demand as before. Held by one call only.
async function blobsAt(root, commit, files) {
  const unique = [...new Set(files)]
  const answers = await batchShow(root, unique.map((file) => `${commit}:${file}`))
  const known = new Map(unique.flatMap((file, index) => answers[index] === undefined ? [] : [[file, answers[index]]]))
  return async (file) => known.has(file) ? known.get(file) : blob(root, commit, file)
}
const ssotFile = (base) => { const parsed = base.match(/^([A-Z]{2,6})@(\d+)$/); return parsed ? [`spec/ssot/${parsed[1]}.md`] : [] }
const unitFiles = (tasks) => tasks.flatMap((task) => [...task.base.flatMap(ssotFile), task.file])

async function repository(options) {
  const workspace = await inspectWorkspace(options)
  if (!workspace.git?.head) fail('이 작업에는 커밋이 있는 Git checkout이 필요합니다. 단독 구현은 기존 스킬 흐름으로 진행할 수 있습니다.')
  return { workspace, root: runtimeRoot(workspace), cwd: workspace.git.root }
}

function groupOf(state, id) {
  const group = Object.hasOwn(state.groups, id ?? '') ? state.groups[id] : null
  // missingWork: the CLI looks for the group on the remote, where another device may have left it.
  if (!group || group.status !== 'active') throw Object.assign(new SkillPackageError(`활성 작업 묶음을 찾을 수 없습니다: ${id ?? '(미지정)'}`), { missingWork: id ?? null })
  return group
}

function attemptOf(state, id) {
  const attempt = Object.hasOwn(state.attempts, id ?? '') ? state.attempts[id] : null
  if (!attempt) fail(`실행 기록을 찾을 수 없습니다: ${id ?? '(미지정)'}`)
  return attempt
}

function noOperation(group) {
  if (group.operation) fail('작업 묶음에서 통합 명령이 실행 중입니다.', [JSON.stringify(group.operation)])
}

// Only integration, sync and finish move the group branch, so only they exclude each other.
// Claims, submissions and reviews keep going while a long integration check runs.
function notIntegrating(group, attempt) {
  if (group.operation?.attempt === attempt.id) fail('이 실행을 통합하는 명령이 진행 중입니다.', [JSON.stringify(group.operation)])
}

// An attempt left in an operation's state: whether the command that holds it still runs, and how
// to get it back (recover proves the exit; nothing is taken over by age).
function operationHint(attempt) {
  const running = attempt.operation
  if (!running?.pid) return ''
  let gone = false
  if (running.host === os.hostname()) try { process.kill(running.pid, 0) } catch (error) { gone = error.code === 'ESRCH' }
  return gone ? `. 이전 ${running.kind} 명령(pid ${running.pid})은 이미 끝났습니다: work recover --attempt ${attempt.id}로 되돌린 뒤 다시 실행하세요.`
    : `. ${running.host}의 pid ${running.pid}가 ${running.kind} 중입니다: 끝나기를 기다리거나, 멈춘 것을 확인한 뒤 work recover --attempt ${attempt.id}.`
}

function requireStopped(processInfo) {
  if (!processInfo || processInfo.host !== os.hostname()) fail('이 호스트에서 중단 여부를 확인할 수 없는 명령입니다.')
  try { process.kill(processInfo.pid, 0); fail('명령 프로세스가 아직 실행 중입니다.') } catch (error) { if (error.code !== 'ESRCH') throw error }
}

function assertFreeWorkspace(state, destination, except) {
  for (const attempt of Object.values(state.attempts)) {
    if (attempt.id !== except && !attempt.cleanedAt && attempt.workspace === destination) {
      fail('이 작업 공간에는 이미 실행 기록이 있습니다. 종료·정리하거나 다른 공간을 사용하세요.', [attempt.id])
    }
  }
  if (Object.values(state.groups).some((group) => group.status !== 'pruned' && group.path === destination)) fail('기획·통합 공간을 워커에게 배정할 수 없습니다.')
}

async function destination(context, name, requested) {
  return canonicalDestination(path.resolve(requested ?? path.join(worktreeHome(context.workspace, context.cwd), name)))
}

async function requireClean(root) {
  if (!(await clean(root))) fail('미커밋·미추적 변경이 있습니다. 해당 작업을 먼저 정리하세요.', [root])
  await requireNoGitOperation(root)
}

async function requireNoGitOperation(root) {
  const marker = await gitOperation(root)
  if (marker) fail(marker.startsWith('rebase-') ? 'Git rebase 작업이 진행 중입니다.' : `Git ${marker} 작업이 진행 중입니다.`, [root])
}

async function assertWorkspace(context, entry) {
  const workspace = await inspectWorkspace({ targetRoot: entry.workspace ?? entry.path })
  if (workspace.git?.commonDir !== context.workspace.git.commonDir || workspace.git.gitDir !== entry.gitDir || workspace.git.branch !== entry.branch) {
    fail('작업 공간의 저장소·브랜치·Git 경로가 배정 이후 바뀌었습니다.', [entry.workspace ?? entry.path])
  }
  return workspace
}

const contractParts = (content) => {
  const map = sections(content)
  return { title: content.match(/^# .+$/m)?.[0], quote: quoteLine(content), goal: map.get('goal'), notes: map.get('impl notes'),
    acceptance: map.get('acceptance')?.map((row) => row.replace(/^- \[v\]/, '- [ ]')) }
}
const taskContract = (content) => digest(JSON.stringify(contractParts(content)))

// A worker checks a met criterion as [x] out of Markdown habit. In FORMAT [x] is an SSOT rejection,
// which only planning writes, so an [x] on a criterion still open (or met) upstream means [v].
// Returns the content with those lines as [v], and the lines it changed.
function markMet(content, upstream) {
  const open = new Set((sections(upstream).get('acceptance') ?? []).filter((row) => /^- \[[ v]\] /.test(row)).map((row) => row.slice(6)))
  const changed = []
  let section = null
  const lines = content.split('\n').map((line) => {
    const heading = line.match(/^## (.+?)\s*$/)
    if (heading) section = heading[1].trim().toLowerCase()
    else if (section === 'acceptance' && /^- \[x\] /.test(line) && open.has(line.slice(6))) { changed.push(line); return `- [v] ${line.slice(6)}` }
    return line
  })
  return { content: lines.join('\n'), changed }
}

// Which part of the task contract a worker's copy changed, with what to do about it.
function contractError(task, content, upstream) {
  if (!content) return `${task.id}: 워커 공간에 태스크 파일이 없습니다. 기획 변경을 확인하고 작업을 동기화하세요.`
  const marked = markMet(content, upstream)
  if (marked.changed.length && taskContract(marked.content) === taskContract(upstream)) return `${task.id}: acceptance를 [x]로 표시했습니다. [x]는 SSOT 기각 표기이므로 충족한 기준은 [v]로 바꾸세요: ${marked.changed.join(' / ')}`
  const mine = contractParts(content), theirs = contractParts(upstream)
  const parts = Object.keys(mine).filter((key) => JSON.stringify(mine[key]) !== JSON.stringify(theirs[key]))
  return `${task.id}: 태스크 계약(${parts.join('·')})이 상위 브랜치와 다릅니다. 워커는 acceptance 체크([v])·result만 바꿉니다. 기획 변경이면 작업을 동기화하세요.`
}

// A unit starts only when every dep outside it is integrated. Deps inside a lane are
// implemented in order in the same workspace and never wait for integration.
// attempt: the live unit these ids are, which hears that a task of it is archived by now.
async function currentUnit(context, group, ids, { snapshot, attempt } = {}) {
  const commit = snapshot?.commit ?? await head(context.cwd, `refs/heads/${group.branch}`)
  const board = scopedBoard(snapshot?.board ?? await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: commit }), group)
  if (!board.ok || board.warnings.length) fail('상위 브랜치의 태스크/STATE를 먼저 정리하고 커밋하세요.', [...board.errors, ...board.warnings])
  const archived = attempt ? archivedTasks(board, ids) : []
  if (archived.length) throw Object.assign(new SkillPackageError(archivedReason(group, attempt, archived)), { reason: 'task-archived' })
  const tasks = ids.map((id) => board.tasks.find((item) => item.id === id))
  if (tasks.some((task) => task?.st !== 'todo')) fail(`${ids.join(' ')}: todo 상태이며 상위 브랜치에서 dep이 충족된 태스크만 배정할 수 있습니다.`)
  const waiting = [...new Set(tasks.flatMap((task) => task.waitingOn.filter((dep) => !ids.includes(dep))))]
  if (waiting.length) fail(`${ids.join(' ')}: dep ${waiting.join(' ')}이 상위 브랜치에 아직 통합되지 않았습니다.`)
  const read = snapshot?.read ?? await blobsAt(context.cwd, commit, unitFiles(tasks))
  for (const task of tasks) {
    for (const base of task.base) {
      const parsed = base.match(/^([A-Z]{2,6})@(\d+)$/)
      if (!parsed) fail(`${task.id}: 잘못된 SSOT base: ${base}`)
      const ssot = await read(`spec/ssot/${parsed[1]}.md`)
      const revision = quoteLine(ssot ?? '')?.match(/^r(\d+)\b/)?.[1]
      if (revision !== parsed[2]) fail(`${task.id}: ${base}가 현재 SSOT와 다릅니다. 기획 공간에서 신선도를 확인하고 태스크를 갱신하세요.`)
    }
  }
  return { commit, board, read, tasks: await Promise.all(tasks.map(async (task) => ({ task, content: await read(task.file) }))) }
}

function incomplete(task, content) {
  const acceptance = sections(content).get('acceptance') ?? []
  if (!acceptance.some((row) => /^- \[v\] /.test(row)) || acceptance.some((row) => /^- \[[^v]\]/.test(row))) return `${task.id}: 태스크 acceptance를 실제로 확인하고 모두 [v]로 기록하세요.`
  const result = (sections(content).get('result') ?? []).join('\n')
  const missing = ['outcome', 'at', 'verified', 'limits'].find((key) => !new RegExp(`^- ${key}: .+`, 'm').test(result))
  return missing ? `${task.id}: 태스크 result에 ${missing} 기록이 필요합니다.` : null
}

// Tasks before and including the attempt's current task must be complete; later lane
// tasks only have to keep their contract. reach is the last task of the unbroken run of
// completed tasks, so one submit after the last task covers the whole lane.
// markMet (working tree only, before the host commits a built-in worker's edits): rewrite the
// worker's [x] checks as [v] (see markMet) instead of refusing them.
async function checkWorker(context, group, attempt, workingTree = false, { markMet: mark = false } = {}) {
  const workspace = await assertWorkspace(context, attempt)
  if (workingTree) await requireNoGitOperation(attempt.workspace)
  else await requireClean(attempt.workspace)
  const ids = unitTasks(attempt)
  const position = ids.indexOf(attempt.taskId)
  if (position === -1) fail('실행 기록의 현재 태스크가 배정 단위에 없습니다.')
  const { read: atTarget, ...current } = await currentUnit(context, group, ids, { attempt })
  const domains = [...new Set(current.tasks.flatMap(({ task }) => task.base.map((base) => base.split('@')[0])))]
  const read = workingTree ? (file) => readFile(path.join(attempt.workspace, file), 'utf8').catch(() => null)
    : await blobsAt(context.cwd, workspace.git.head, [...current.tasks.map(({ task }) => task.file), ...domains.map((domain) => `spec/ssot/${domain}.md`)])
  let reach = position
  for (const [index, { task, content: upstream }] of current.tasks.entries()) {
    let content = await read(task.file)
    if (mark && workingTree && content && taskContract(content) !== taskContract(upstream)) {
      const marked = markMet(content, upstream)
      if (marked.changed.length && taskContract(marked.content) === taskContract(upstream)) {
        await writeFile(path.join(attempt.workspace, task.file), marked.content)
        content = marked.content
      }
    }
    if (!content || taskContract(content) !== taskContract(upstream)) fail(contractError(task, content, upstream))
    const problem = incomplete(task, content)
    if (index <= position && problem) fail(problem)
    if (index === reach + 1 && !problem) reach = index
  }
  for (const domain of domains) {
    const file = `spec/ssot/${domain}.md`
    const canonical = await atTarget(file)
    if (!canonical || canonical !== await read(file)) fail(`${domain}: 상위 브랜치의 SSOT가 달라졌습니다. 동기화 후 다시 검증하세요.`)
  }
  const common = (await git(context.cwd, ['merge-base', current.commit, workspace.git.head])).trim()
  const changes = (await git(workingTree ? attempt.workspace : context.cwd, ['diff', '--name-only', '-z', common, ...(workingTree ? [] : [workspace.git.head]), '--', 'spec/'])).split('\0').filter(Boolean)
  if (workingTree) changes.push(...(await git(attempt.workspace, ['ls-files', '--others', '--exclude-standard', '-z', '--', 'spec/'])).split('\0').filter(Boolean))
  const own = new Set(current.tasks.map(({ task }) => task.file))
  if (changes.some((file) => !own.has(file))) fail('워커는 자신의 태스크 외 spec 문서를 변경할 수 없습니다. 기획 공간으로 인계하세요.', changes)
  return { ...current, workerCommit: workspace.git.head, reach }
}

function commands(options, key = 'verify', optional = false) {
  const values = options[key] ?? []
  if (optional && Array.isArray(values) && !values.length) return []
  if (!Array.isArray(values) || !values.length || values.some((value) => typeof value !== 'string' || !value.trim())) {
    fail(`실행할 검증 명령을 --${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}로 지정하세요. 여러 번 지정할 수 있습니다.`)
  }
  return values
}

// Verification commands live on the group so any session, runner or background gate
// runs the right tier without repeating them. Explicit --verify still wins.
function storedChecks(options) {
  const verify = {}
  for (const [tier, key] of [['task', 'taskVerify'], ['unit', 'verify'], ['group', 'groupVerify']]) {
    if (options[key] !== undefined) verify[tier] = commands(options, key, true)
  }
  return verify
}

// Where integrated units land, which units get an independent review, and what a headless
// worker may run without a prompt. All stored on the group like the verification tiers.
function storedPolicy(options) {
  const policy = {}
  if (options.tasks !== undefined) policy.taskScope = approvedTasks(options.tasks)
  if (options.push !== undefined) {
    if (options.push !== '-' && !/^[A-Za-z0-9._/-]+$/.test(options.push)) fail('push: 브랜치 이름 또는 -가 필요합니다.')
    policy.push = options.push === '-' ? null : options.push
  }
  if (options.remote !== undefined) policy.remote = options.remote
  if (options.review !== undefined) {
    if (!['risky', 'all'].includes(options.review)) fail('review: risky 또는 all이 필요합니다.')
    policy.review = options.review
  }
  if (options.reviewPath !== undefined) {
    const paths = [options.reviewPath].flat()
    const invalid = paths.flatMap((value) => touchesErrors(value))
    if (invalid.length || paths.some((value) => !value.trim())) fail('review-path: 저장소 상대 경로가 필요합니다.', invalid)
    policy.reviewPaths = paths
  }
  if (options.reviewLines !== undefined) {
    const lines = Number(options.reviewLines)
    if (!Number.isSafeInteger(lines) || lines < 1) fail('review-lines: 양의 정수가 필요합니다.')
    policy.reviewLines = lines
  }
  if (options.allowTool !== undefined) {
    const tools = [options.allowTool].flat()
    if (tools.some((value) => typeof value !== 'string' || !value.trim() || value.includes(','))) fail('allow-tool: 쉼표 없는 도구 규칙(예: Bash(pnpm run *))이 필요합니다.')
    policy.allowTools = tools
  }
  return policy
}

// Check configuration before reserving anything, then judge the actual merged tree again at
// execution. A policy refusal belongs to the group's configuration, never to a worker correction.
async function e2eGate(root, tiers, injected = {}, source) {
  const refused = { task: '--task-verify', unit: '--verify' }
  const verdicts = new Map()
  if (!Object.values(tiers).some((commands) => commands?.length)) return verdicts
  const policy = await (injected.e2ePolicy ?? readE2ePolicy)(root, source)
  for (const [tier, list] of Object.entries(tiers)) for (const command of list ?? []) {
    const verdict = judgeE2e(command, { ...policy, tier })
    if (!verdict) continue
    if (verdict.action === 'refuse') {
      const error = new E2ePolicyError(verdict)
      error.details.push(`묶음의 ${tier} 검증 설정입니다. work configure --work <name> ${refused[tier]} <E2E를 뺀 명령>으로 다시 저장하세요. 워커에게 수정을 요청할 일이 아닙니다.`)
      throw error
    }
    verdicts.set(command, verdict)
  }
  return verdicts
}

function tierChecks(options, group, tier) {
  if (tier === 'task') return options.verify !== undefined ? commands(options, 'verify', true) : group.verify?.task ?? []
  if (options.verify?.length) return commands(options)
  if (group.verify?.[tier]?.length) return group.verify[tier]
  return fail(`실행할 검증 명령을 --verify로 지정하거나 work start/configure에 ${tier === 'unit' ? '--verify' : '--group-verify'}로 저장하세요.`)
}

// Unit checks are fast by default; the coordinator's final group gate may be long.
// Task checks are the changed scope's small checks: a submission defaults to 15 minutes, unit and
// group gates to an hour.
const TASK_VERIFY_MS = 15 * 60 * 1000
function verifyTimeout(options, fallback = 60 * 60 * 1000) {
  const value = Number(options.verifyTimeoutMs ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1) fail('verify-timeout-ms: 양의 정수가 필요합니다.')
  return value
}

// GUSTA_DIFF_BASE lets one stored command select only the affected tests, e.g.
// `git diff --name-only "$GUSTA_DIFF_BASE" HEAD`, so the host verifies the impact itself.
// A command that already passed on the same tree (and scope, when it reads GUSTA_*) is
// not run again. Unit and group gates hold the clone-wide heavy lock so they never compete
// with each other or with a heavy experiment for the same CPUs.
// `phase(true|false)`: told when the checks begin and when they end, so the caller can show the wait.
async function verify(root, checks, commit, signal, timeout = 60 * 60 * 1000, scope = {}, { runtime = null, heavy = false, injected = {}, phase = null } = {}) {
  const verdicts = await e2eGate(root, { [scope.TIER ?? 'task']: checks }, injected)
  const env = { ...process.env, ...Object.fromEntries(Object.entries(scope).map(([key, value]) => [`GUSTA_${key}`, String(value)])) }
  const told = phase && checks.length ? async (on) => { try { await phase(on) } catch {} } : null
  const run = async () => {
    await told?.(true)
    try { return await runChecks() } finally { await told?.(false) }
  }
  const runChecks = async () => {
    const results = []
    const tree = runtime && checks.length ? await commitTree(root, commit) : null
    for (const command of checks) {
      const verdict = verdicts.get(command)
      const note = verdict && { command, reason: 'e2e-policy', rule: verdict.rule, runner: verdict.found.runner, hint: e2eHint(verdict) }
      if (verdict?.action === 'skip') {
        results.push({ ...note, status: 'skipped', cached: false, stage: verdict.stage, skipped: [note] })
        continue
      }
      const warnings = note ? { stage: verdict.stage, warnings: [note] } : {}
      const key = tree && checkKey(tree, command, scope)
      const hit = key && await cachedPass(runtime, key)
      if (hit) {
        results.push({ command, startedAt: now(), finishedAt: now(), cached: hit.at, stdout: '', stderr: '', ...warnings })
        continue
      }
      const startedAt = now(), began = Date.now()
      // The group gate's real duration is the same measurement a timed vibe loop reserves for.
      const measure = () => runtime && scope.TIER === 'group' && !signal?.aborted ? recordTiming(runtime, timingKey('final', command), Date.now() - began) : null
      try {
        const { stdout, stderr } = await (injected.check ?? runCheckCommand)(command, { cwd: root, timeout, signal, env,
          index: results.length + 1, total: checks.length })
        results.push({ command, startedAt, finishedAt: now(), stdout: stdout.slice(-16000), stderr: stderr.slice(-16000), ...warnings })
      } catch (error) {
        await measure()
        const late = /timed out/.test(error.message) ? ` (시간 초과 ${Math.round(timeout / 60000)}분${scope.TIER === 'task' ? ' — task 단계는 바뀐 범위의 작은 검사만 돌린다: 선택을 좁히고 전체 스위트는 공동 통합에 둔다' : ''})` : ''
        fail(`검증 실패: ${command}${late}`, [(error.stderr || error.stdout || error.message).slice(-16000), ...(note ? [note.hint] : [])])
      }
      await measure()
      if (await head(root) !== commit) fail('검증 명령 실행 중 HEAD가 변경됐습니다. 새 커밋을 다시 검증하세요.')
      await requireClean(root)
      if (key) await recordPass(runtime, key, { command, tree, tier: scope.TIER ?? null })
    }
    return results
  }
  return heavy && runtime && checks.some((command) => verdicts.get(command)?.action !== 'skip') ? withHeavyLock(runtime, `${scope.TIER ?? 'check'}: ${checks.join(' && ')}`, run) : run()
}

// The push branch moved on the remote (another machine, a main-session task): its commit,
// or null when the remote has no such branch or cannot be reached right now.
async function remoteBranch(root, group) {
  if (!group.push) return null
  const remote = group.remote ?? 'origin'
  if ((await git(root, ['fetch', '--quiet', remote, `+refs/heads/${group.branch}:refs/remotes/${remote}/${group.branch}`], [1, 128])) === null) return null
  return (await git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${group.branch}^{commit}`], [1]))?.trim() || null
}

// The group branch as another device published it, by the name Git has for it here. `ahead` is its
// commit when `commit` does not hold it yet.
async function upstreamOf(root, group, commit) {
  const landed = await remoteBranch(root, group)
  return { upstream: `${group.remote ?? 'origin'}/${group.branch}`, landed, ahead: landed && !(await ancestor(root, landed, commit)) ? landed : null }
}

// Take it into a candidate: STATE merged by section, a done task kept done. Both devices write the
// group's progress record and the caller writes it anew, so it never conflicts. Any other conflict
// is resolved in the candidate of a sync, never by a plain merge: that one would let the edits of an
// open task file into the archive that replaced it (ARCH-28).
async function takeUpstream(candidate, context, group, { upstream, ahead }, { resolveHere = false } = {}) {
  try {
    await mergeCheckout(candidate, context.root, ['--no-edit', '-m', `Merge ${group.remote ?? 'origin'}/${group.push} into ${group.branch}`], ahead,
      { rewritten: [progressFile(group)], keepConflicts: resolveHere })
  } catch (error) {
    const sync = `work sync --work ${group.id} --merge-remote`
    fail(`${upstream}를 합치다 충돌했습니다. ${error.kept ? `완료된 태스크는 정리해 두었습니다. 후보(${candidate})에서 충돌 파일만 해결해 commit하고, 기획 공간(${group.path})에서 그 커밋을 git merge --ff-only로 받은 뒤 ${sync}를 다시 실행하세요.`
      : resolveHere ? `원인을 해결한 뒤 ${sync}를 다시 실행하세요.` : `${sync}로 합쳐 해결한 뒤 다시 통합하세요.`}`, mergeRefusal(error))
  }
}

// Publish a working head for other devices to aggregate. A unit never advances the shared
// land branch; only the elected final owner may publish the fixed, verified cohort.
async function pushLanded(context, group, commit) {
  if (!group.push) return null
  const remote = group.remote ?? 'origin'
  let result
  try {
    await git(context.cwd, ['push', '--quiet', remote, `${commit}:refs/heads/${group.branch}`])
    result = { commit, branch: group.branch, requestedTarget: group.push, remote, at: now() }
  } catch (error) {
    result = { commit, branch: group.branch, requestedTarget: group.push, remote, at: now(), error: (error.stderr || error.message).trim().slice(-2000) }
  }
  await transaction(context.root, (state) => { if (state.groups[group.id]) state.groups[group.id].pushed = result })
  return result
}

// The tag of the unlanded rows a group leaves (coord-doc GROUP_TAG, reserved): no session's own
// tag, so the finished tasks are held against every session — the coordinator's other checkouts
// included — until they land. The row's branch names the group.
export { GROUP_TAG }

// Coordination for a group is written and read from its planning checkout — the coordinator's,
// whichever checkout started this command (the background gate may have been started from a
// worker's): workers and reviewers never write the coordination branch. It is a report beside the
// runtime, never a gate: whatever goes wrong comes back as { error } and the operation goes on.
async function coordinated(group, run) {
  try {
    const session = await vibeSession({ targetRoot: group.path })
    await assertCoordinator(session, 'work')
    return await run(session)
  } catch (error) {
    return { error: [error.message, ...(error.details ?? [])].join(' ').slice(-1000) }
  }
}

// Land is the group branch itself and nothing is pushed: what it integrates has landed.
const landsHere = (session, group) => !session.branches.unset && (session.branches.land ?? group.branch) === group.branch && !session.branches.push

// The group branch holds these tasks now. Until the land branch does, another checkout still shows
// them todo: they wait in unlanded so no other session takes them, and the log gets its line.
// Written here only, in this clone (publish: false) — the caller is still inside the integration.
function recordIntegrated(group, ids, commit) {
  return coordinated(group, async (session) => {
    const landed = landsHere(session, group)
    const written = await coordWrite(session, (text, { now }) => {
      let next = text
      if (!landed) for (const task of ids) next = applyEvent(next, { type: 'task-done', tag: GROUP_TAG, task, branch: group.branch, commit: commit.slice(0, 12), now }).text
      const line = `- ${yymmdd(new Date(now))} ${ids.join(' ')} integrated`
      if (!readSessions(next).log.includes(line)) next = applyEvent(next, { type: 'log', line }).text
      return { text: next, changed: next !== text }
    }, { message: `gusta work ${group.id}: integrated ${ids.join(' ')}`, publish: false })
    return { ...written.coordination, unlanded: landed ? [] : ids }
  })
}

// After the integration let go: tell other clones, and — when the group's push put `pushed` on the
// land branch — take the tasks that commit holds out of unlanded. (`vibe push` from the planning
// checkout does the same for a group that lands at its end.)
function settleIntegrated(group, pushed) {
  return coordinated(group, async (session) => {
    const land = session.branches.unset ? null : session.branches.land ?? group.branch
    const landed = pushed && !pushed.error && pushed.branch === land ? await recordLanded(session, pushed.commit) : null
    if (pushed && !pushed.error && pushed.branch === land) {
      const { syncLandedTaste } = await import('./taste.mjs')
      const taste = await syncLandedTaste(session, pushed.commit, land)
      if (taste) pushed.taste = taste
    }
    if (landed?.landed?.length) return landed
    const published = await coordWrite(session, (text) => ({ text, changed: false }), { publish: 'always' })
    return { ...published.coordination, ...(landed ? { landed: landed.landed, waiting: landed.waiting } : {}) }
  })
}

// The owner's inbox lines a group reads: the coordination branch as this clone has it (nothing is
// fetched), plus the `## inbox` the group branch's STATE still carries at `commit` (not moved yet)
// without the lines the branch settled.
async function groupInbox(context, group, commit) {
  const view = await coordinated(group, (session) => coordView(session, { fetch: false }))
  const shared = view.sessions?.inbox ?? []
  const legacy = readSessions((await blob(context.cwd, commit, 'spec/STATE.md')) ?? '').inbox
  const settled = await view.settled?.(legacy) ?? []
  return { branch: view.branch ?? null, commit: view.commit ?? null, lines: [...shared, ...legacy.filter((line) => !shared.includes(line) && !settled.includes(line))], shared, settled: view.settled, error: view.error ?? null }
}

// An approval survives a moved target when nothing that moved touches the submission's
// files or SSOT. The merged result is still fully verified at integration.
async function approvalHolds(root, review, target) {
  if (!review?.baseCommit || review.baseCommit === target) return Boolean(review?.baseCommit)
  if (!(await ancestor(root, review.baseCommit, target))) return false
  const changed = async (...range) => (await git(root, ['diff', '--name-only', '-z', ...range])).split('\0').filter(Boolean)
  const own = new Set(await changed(`${review.baseCommit}...${review.commit}`))
  const moved = (await changed(review.baseCommit, target)).filter((file) => file !== 'spec/STATE.md' && !file.startsWith('spec/work/'))
  return !moved.some((file) => own.has(file) || file.startsWith('spec/ssot/'))
}

// Which units an independent reviewer must see. Any one reason makes a unit risky; the rest
// are approved by policy and still fully verified at integration.
async function assessRisk(context, group, attempt, current, targetCommit) {
  const ids = unitTasks(attempt)
  const base = (await git(context.cwd, ['merge-base', current.commit, current.workerCommit])).trim()
  const rows = (await git(context.cwd, ['-c', 'core.quotePath=false', 'diff', '--numstat', base, current.workerCommit, '--', '.', ':(exclude)spec/'])).split('\n').filter(Boolean)
  let lines = 0
  const files = rows.map((row) => {
    const [added, deleted, ...name] = row.split('\t')
    lines += (Number(added) || 0) + (Number(deleted) || 0)
    return name.join('\t')
  })
  const reasons = []
  const limit = group.reviewLines ?? 300
  if (lines > limit) reasons.push(`${lines} changed lines (limit ${limit})`)
  const touches = attempt.touches ?? []
  const outside = files.filter((file) => !overlaps([file], touches))
  if (!touches.length) reasons.push('touches not declared')
  else if (outside.length) reasons.push(`outside touches: ${outside.slice(0, 5).join(' ')}`)
  const contract = files.filter((file) => overlaps([file], group.reviewPaths ?? []))
  if (contract.length) reasons.push(`review paths: ${contract.slice(0, 5).join(' ')}`)
  if (files.length && !files.some(isTestPath)) reasons.push('no test file changed')
  if (attempt.correction || (attempt.reviewHistory ?? []).some((review) => review.verdict === 'changes_requested')) reasons.push('reworked after a review or integration failure')
  const inbox = (await groupInbox(context, group, targetCommit)).lines
  if (inbox.some((line) => { const entry = line.trim().match(INBOX_LINE); return entry?.[2] === 'decided' && entry[3].split(/\s+/).some((ref) => ids.includes(ref)) })) {
    reasons.push('autopilot decisions awaiting the owner')
  }
  return { risky: reasons.length > 0, reasons, lines, files: files.length }
}

// Everything a worker needs before its first edit, so it does not rediscover it by reading:
// the unit's task files and the decision blocks they need (cfg brief scope, requires, referrers, global rules), as of the
// fixed group-branch commit, plus the stored verification commands and any correction or
// coordinator note. The named fields lead (verify from the group, correction and directive from
// the attempt); everything else passes through from assembleBrief.
export async function workBrief(options) {
  const context = await repository(options)
  const state = await readRuntime(context.root)
  const attempt = attemptOf(state, options.attempt)
  const group = groupOf(state, attempt.group)
  return briefFor(context, group, attempt)
}

async function briefFor(context, group, attempt, { worker = false } = {}) {
  const commit = await head(context.cwd, `refs/heads/${group.branch}`)
  const source = commitSource(context.cwd, commit)
  // Rules and tasks at the fixed group-branch commit; the inbox from the coordination branch as it
  // is now (the brief names that origin; STATE's own `## inbox` at the commit is read by the assembler).
  const inbox = await groupInbox(context, group, commit)
  const stage = productStage(await source.read('spec/ssot/ARCH.md'))
  const { schemaVersion, tasks, decisions, ...rest } = await assembleBrief({ source, roots: worker ? [attempt.taskId] : unitTasks(attempt),
    coordination: { branch: inbox.branch, commit: inbox.commit, inbox: inbox.shared, settled: inbox.settled, ...(inbox.error ? { error: inbox.error } : {}) } })
  return { schemaVersion, attempt: attempt.id, group: group.id, commit, taskId: attempt.taskId,
    tasks: tasks.map(({ id, file, content, sha256 }) => ({ id, current: id === attempt.taskId, file, content, sha256 })), decisions,
    verify: { stage, task: group.verify?.task ?? [], unit: group.verify?.unit ?? [] }, correction: attempt.correction ?? null, directive: attempt.directive ?? null, ...rest }
}

// Where a new group starts: the integration branch with what this checkout has committed beyond it,
// like any session. A group of a session starts from that session's own branch, an explicit base stays
// the start, and without a reachable integration branch it is this checkout's commit (reason says why).
async function groupStart(context, from) {
  const session = await vibeSession({ targetRoot: context.cwd, inspection: context.workspace })
  const opened = await openIntegrationBranch(session)
  if (!opened) return { baseCommit: from }
  const { tip, ...integrationBranch } = opened
  if (!tip) return { baseCommit: from, integrationBranch }
  const { start, ...unmerged } = await startCommit(session, tip, from)
  return { baseCommit: start, integrationBranch: { ...integrationBranch, tip, ...unmerged } }
}

export async function startWork(options, injected = {}) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(options.name ?? '') || options.name.length > 60) fail('작업 이름은 60자 이하의 kebab-case로 지정하세요.')
  const context = await repository(options)
  const verify = storedChecks(options)
  const mode = options.workspace ?? 'auto'
  if (!['auto', 'new', 'current'].includes(mode)) fail('workspace는 auto, current, new 중 하나여야 합니다.')
  const adopted = mode === 'current' || (mode === 'auto' && context.workspace.git.isLinkedWorktree && !options.path && !options.base && !options.branch)
  if (adopted && (options.path || options.base || options.branch)) fail('current 모드는 현재 브랜치를 그대로 연결합니다. path/base/branch를 함께 지정하지 마세요.')
  const branch = adopted ? context.workspace.git.branch : options.branch ?? `work/${options.name}`
  if (!branch) fail('작업 묶음은 브랜치가 필요합니다. detached HEAD에서는 new 모드를 사용하세요.')
  await git(context.cwd, ['check-ref-format', '--branch', branch])
  const savedBefore = '같은 이름의 작업 묶음 이력이 이미 저장돼 있습니다. 이력을 보존하려면 새 이름으로 시작하세요.'
  const baseRef = adopted ? null : options.base ?? context.workspace.git.branch
  if (!adopted && !baseRef) fail('분기 기준을 --base로 지정하세요.')
  const from = await head(context.cwd, baseRef ?? 'HEAD')
  if (options.expectedHead && options.expectedHead !== from) fail('승인한 커밋이 바뀌었습니다. 다시 요청하세요.')
  if (await blob(context.cwd, from, `spec/work/${options.name}.json`) !== null) fail(savedBefore)
  // Avoid silently omitting the user's uncommitted planning documents.
  await requireClean(context.cwd)
  // A group of this name another device left on the remote is pulled, never started a second time.
  // (Loaded on use: the remote copy is built on this module.)
  const twin = await (await import('./work-remote.mjs')).remoteTwin(options, options.name)
  if (twin) fail(`같은 이름의 작업 묶음이 원격 ${twin.remote}에 있습니다. work pull --work ${options.name}로 받아 이어 가거나 다른 이름으로 시작하세요.`)
  const target = adopted ? context.cwd : await destination(context, `${options.name}-plan`, options.path)
  const sourceOwner = await readFile(path.join(context.workspace.git.gitDir, 'gusta-session.json'), 'utf8').then(JSON.parse).catch(() => null)
  const ownerSession = sourceOwner?.root === context.cwd && sourceOwner.branch === context.workspace.git.branch ? { root: context.cwd, branch: sourceOwner.branch, tag: sourceOwner.tag } : null
  const { baseCommit, integrationBranch } = adopted || ownerSession || options.base || yammyBranch(context.workspace.git.branch) ? { baseCommit: from } : await groupStart(context, from)
  if (baseCommit !== from && await blob(context.cwd, baseCommit, `spec/work/${options.name}.json`) !== null) fail(savedBefore)
  await e2eGate(context.cwd, { task: verify.task, unit: verify.unit }, injected, { readSource: commitSource(context.cwd, baseCommit).read })
  // Under the always-on server the questions of this run stand in the conversation that started it (WEB-39).
  const conversation = conversationOfEnv(options.env ?? process.env)
  const group = { id: options.name, ...(conversation && { conversation }), branch, baseRef, baseCommit, ...(integrationBranch ? { integrationBranch } : {}), path: target, managed: !adopted, status: 'preparing', creator: creator(), createdAt: now(), limits: workLimits(options), verify,
    review: 'risky', ownerSession, integrationTag: digest(`${options.name}\n${branch}`).slice(0, 8), ...storedPolicy(options) }
  if (yammyBranch(context.workspace.git.branch) || yammyBranch(branch)) {
    if (!adopted || !ownerSession || !group.taskScope || group.push || group.review !== 'all') fail('Yammy는 후보 안에서 --workspace current --tasks <IDs> --review all --push -로만 실행합니다.')
    await yammyDeadline(context.root, branch)
  }
  if (group.taskScope) scopedBoard(await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: baseCommit }), group)
  await transaction(context.root, (state) => {
    if (Object.hasOwn(state.groups, group.id)) fail('같은 이름의 작업 묶음이 이미 있습니다. work status를 확인하세요.')
    if (Object.values(state.groups).some((entry) => entry.status !== 'pruned' && (entry.branch === branch || entry.path === target))) fail('이미 사용 중인 기획 브랜치 또는 작업 공간입니다.')
    if (Object.values(state.attempts).some((entry) => !entry.cleanedAt && entry.workspace === target)) fail('워커가 사용 중인 공간입니다.')
    state.groups[group.id] = group
  })
  try {
    if (!adopted) {
      await git(context.cwd, ['worktree', 'add', '-b', branch, target, baseCommit])
      await carrySessionSettings(target, context.cwd)
    }
    const created = await inspectWorkspace({ targetRoot: target })
    if (!adopted) await writeFile(path.join(created.git.gitDir, 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag: group.integrationTag, branch, root: target, sourceRoot: context.cwd, sourceHead: baseCommit }), { flag: 'wx' })
    await (injected.assertWorkspace ?? assertImplementationWorkspace)({ targetRoot: target, workspace: created })
    // A new worktree has no ignored dependencies: ARCH prepare runs once here (reported, not fatal).
    const prepared = adopted ? null : await prepareWorkspace(target)
    const activeGroup = await transaction(context.root, (state) => {
      Object.assign(state.groups[group.id], { gitDir: created.git.gitDir, status: 'active', ...(prepared?.steps.length ? { prepare: prepared } : {}) })
      return state.groups[group.id]
    })
    if (!ownerSession) {
      const session = await vibeSession({ targetRoot: target })
      await (await openIntegration(session)).register({ tag: group.integrationTag, verificationCommands: group.verify.group ?? [] })
    }
    return activeGroup
  } catch (error) {
    await transaction(context.root, (state) => { Object.assign(state.groups[group.id], { status: 'failed', error: error.message }) })
    throw new SkillPackageError('작업 공간 준비에 실패했습니다. 현재 작업 공간은 전환하지 않았습니다. 남은 경로/브랜치를 확인하세요.', [target, branch, error.message])
  }
}

export async function configureWork(options, injected = {}) {
  const verify = storedChecks(options)
  const policy = storedPolicy(options)
  // Limits of a running group: a later dispatch round of the runner reads them when it starts.
  const limits = Object.fromEntries(['workers', 'reviewers', 'maxPending'].filter((key) => options[key] !== undefined).map((key) => [key, options[key]]))
  if (!Object.keys(verify).length && !Object.keys(policy).length && !Object.keys(limits).length) fail('저장할 설정을 --tasks, --task-verify, --verify, --group-verify, --push, --review, --review-path, --review-lines, --allow-tool, --workers, --reviewers, --max-pending로 지정하세요.')
  const context = await repository(options)
  if (verify.task || verify.unit) await e2eGate(groupOf(await readRuntime(context.root), options.work).path, { task: verify.task, unit: verify.unit }, injected)
  const board = policy.taskScope ? await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: `refs/heads/${groupOf(await readRuntime(context.root), options.work).branch}` }) : null
  return transaction(context.root, (state) => {
    const group = groupOf(state, options.work)
    if (options.missingUnitOnly && (group.runner || group.operation || group.verify?.unit?.length)) fail('실행 또는 검사 설정이 바뀌었습니다. 작업 상태를 확인하세요.')
    if (yammyBranch(group.branch) && (policy.push || (policy.review && policy.review !== 'all'))) fail('Yammy의 독립 검토와 발행 격리를 유지하세요.')
    if (policy.taskScope) {
      scopedBoard(board, { ...group, ...policy })
      if (Object.values(state.attempts).some((attempt) => attempt.group === group.id && !['released', 'failed'].includes(attempt.status) && unitTasks(attempt).some((id) => !policy.taskScope.includes(id)))) fail('진행 또는 통합된 태스크를 승인 범위에서 제거할 수 없습니다.')
    }
    group.verify = { ...group.verify, ...verify }
    if (verify.unit) for (const entry of Object.values(state.attempts)) {
      if (entry.group === group.id && entry.prepareFailure?.reason === 'e2e-policy') delete entry.prepareFailure
    }
    Object.assign(group, policy)
    if (Object.keys(limits).length) group.limits = workLimits({ ...group.limits, ...limits })
    return group
  })
}

export async function claimWork(options) {
  if (!TASK_ID.test(options.task ?? '')) fail('배정할 태스크 ID가 필요합니다 (T###).')
  return claimTask(options)
}

// context: the caller's repository() for this same claim (the runner's slot pass), else a new one.
// options.holds(ids): reads what other sessions hold of the candidates, with the remote's record taken in.
// options.waiting: the attempts that wait for another session's files. They take no slot.
export async function claimNextWork(options, context = null) {
  if (!options.owner?.trim()) fail('claim-next에는 --owner가 필요합니다.')
  return claimTask(options, true, context)
}

// Why the group takes no new unit for owner now, judged on one runtime state; null when it may.
function claimRefusal(state, group, owner, next, waiting = new Set()) {
  const local = Object.values(state.attempts).filter((entry) => entry.group === group.id && !waiting.has(entry.id))
  const limits = workLimits(group.limits)
  if (local.filter(workerBusy).length >= limits.workers) return 'worker-capacity'
  if (next && local.some((entry) => workerBusy(entry) && entry.owner === owner)) return 'owner-busy'
  if (local.some((entry) => entry.status === 'changes_requested')) return 'changes-requested; resume corrections first'
  if (local.filter(pendingReview).length >= limits.maxPending) return 'review-backpressure'
  return null
}

async function claimTask(options, next = false, given = null) {
  const context = given ?? await repository(options)
  const initial = await readRuntime(context.root)
  const group = groupOf(initial, options.work)
  if (!next && group.taskScope && !group.taskScope.includes(options.task)) fail('승인 범위 밖 태스크입니다. 오케스트레이터의 승인 뒤 범위를 갱신하세요.')
  // A claim-next the group would refuse anyway answers before reading the board. The transaction
  // judges the live state again, so a slot freed meanwhile is still taken by the next call. A refusal
  // for capacity, owner-busy, a pending correction or backpressure therefore does not report plan,
  // scope or --workspace errors: they surface at the next claim that can take work, and `work next`
  // reports wait meanwhile.
  const refused = next ? claimRefusal(initial, group, options.owner, next, options.waiting) : null
  if (refused) return { idle: true, reason: refused, skipped: [] }
  const commit = await head(context.cwd, `refs/heads/${group.branch}`)
  const board = scopedBoard(await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: commit }), group)
  if (!board.ok || board.warnings.length) fail('상위 브랜치의 태스크/STATE를 먼저 정리하고 커밋하세요.', [...board.errors, ...board.warnings])
  // Read/validate immutable task snapshots before the short allocation transaction.
  const claimed = new Set(Object.values(initial.attempts).filter(active).flatMap(unitTasks))
  const units = rankedUnits(planUnits(board.tasks, board.doneIds, claimed), board.tasks)
  let candidates = []
  const skipped = []
  const considered = units.filter((entry) => next ? entry.ready : entry.ids.includes(options.task))
  // Every candidate's task and SSOT files at the one commit, in one batch.
  const read = await blobsAt(context.cwd, commit, unitFiles(board.tasks.filter((task) => considered.some((unit) => !unit.mainSession && unit.ids.includes(task.id)))))
  for (const unit of considered) {
    if (unit.mainSession) {
      if (!next) fail(`${options.task}: explore 태스크와 그 후속은 작업 묶음에 배정하지 않습니다. 메인 세션에서 단독으로 진행하세요.`)
      continue
    }
    try { candidates.push({ unit, ...await currentUnit(context, group, unit.ids, { snapshot: { commit, board, read } }) }) } catch (error) {
      if (!next) throw error
      skipped.push({ task: unit.ids.join(' '), reason: error.message })
    }
  }
  if (!next && !candidates.length) fail(`${options.task}: 다른 실행이 이미 선점했거나 todo 태스크가 아닙니다.`)
  // No unit starts on what another session holds, nor on its files (ARCH-53).
  const holds = candidates.length ? await (options.holds ?? ((ids) => holdsNow(group, Object.values(initial.attempts), { ids, fetch: true })))(candidates.flatMap(({ unit }) => unit.ids)) : new Map()
  candidates = candidates.filter(({ unit }) => {
    const held = unitHold(holds, unit.ids)
    if (held && !next) fail(`다른 세션이 끝낼 때까지 배정할 수 없습니다. ${holdText(held)}.`, [held.id, held.tag])
    if (held) skipped.push({ task: unit.ids.join(' '), reason: holdText(held), held })
    return !held
  })
  const mode = options.workspace ?? 'auto'
  if (!['auto', 'current', 'new'].includes(mode)) fail('workspace는 auto, current, new 중 하나여야 합니다.')
  const bound = Object.values(initial.attempts).some((entry) => entry.workspace === context.cwd && !entry.cleanedAt)
  let adopted = mode === 'current' || (mode === 'auto' && !options.path && !bound && context.workspace.git.isLinkedWorktree && context.cwd !== group.path)
  if (adopted && !(await sessionWorkspacePolicy({ targetRoot: context.cwd, workspace: context.workspace })).allowed) {
    if (mode === 'current') await assertImplementationWorkspace({ targetRoot: context.cwd, workspace: context.workspace })
    adopted = false
  }
  if (adopted && options.path) fail('current 모드에 path를 함께 지정하지 마세요.')
  if (adopted) {
    await requireClean(context.cwd)
    if (!(await ancestor(context.cwd, commit, context.workspace.git.head))) fail('현재 공간에 상위 작업 브랜치의 최신 커밋이 없습니다. 먼저 동기화하거나 --workspace new를 사용하세요.')
  }
  const id = randomUUID()
  const owner = options.owner ?? 'agent'
  const prepared = await Promise.all(candidates.map(async (current) => ({ current,
    target: adopted ? context.cwd : await destination(context, `${group.id}-${current.unit.lane ?? current.unit.ids[0]}-${id.slice(0, 8)}`, options.path),
  })))
  const selected = await transaction(context.root, async (state) => {
    const live = groupOf(state, group.id)
    const idle = (reason) => { if (!next) fail(reason); return { idle: true, reason, skipped } }
    if (await head(context.cwd, `refs/heads/${group.branch}`) !== commit || candidates.some((entry) => entry.commit !== commit)) return idle('planning-changed; retry')
    const all = Object.values(state.attempts)
    const refusal = claimRefusal(state, live, owner, next, options.waiting)
    if (refusal) return idle(refusal)
    const available = prepared.find(({ current }) => (!live.taskScope || current.unit.ids.every((id) => live.taskScope.includes(id))) && !all.some((entry) => active(entry) &&
      (unitTasks(entry).some((taskId) => current.unit.ids.includes(taskId)) || overlaps(current.unit.touches, entry.touches))))
    if (!available) return idle(next ? 'no-eligible-task' : `${options.task}: 다른 실행이 이미 선점했거나 touches 영역을 사용 중입니다.`)
    const { current: { unit }, target } = available
    assertFreeWorkspace(state, target)
    const branch = adopted ? context.workspace.git.branch : unitBranch(group.id, unit.lane, unit.ids[0], id)
    const attempt = { id, group: group.id, taskId: unit.ids[0], tasks: unit.ids, lane: unit.lane, owner, contributors: [owner], workspace: target,
      branch, managed: !adopted, startCommit: commit, touches: unit.touches, status: 'preparing', creator: creator(), createdAt: now(), heartbeatAt: now() }
    state.attempts[id] = attempt
    return attempt
  })
  if (selected.idle) return selected
  try {
    if (!adopted) {
      await git(context.cwd, ['worktree', 'add', '-b', selected.branch, selected.workspace, selected.startCommit])
      await carrySessionSettings(selected.workspace, context.cwd)
    }
    const created = await inspectWorkspace({ targetRoot: selected.workspace })
    if (!adopted) await writeFile(path.join(created.git.gitDir, 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag: id.slice(0, 8), branch: selected.branch, root: selected.workspace, sourceRoot: context.cwd, sourceHead: selected.startCommit }), { flag: 'wx' })
    await assertImplementationWorkspace({ targetRoot: selected.workspace, workspace: created })
    const prepared = adopted ? null : await prepareWorkspace(selected.workspace)
    return await transaction(context.root, (state) => {
      if (attemptOf(state, id).status !== 'preparing') fail('작업 공간 준비 중 배정 상태가 변경됐습니다.')
      Object.assign(attemptOf(state, id), { gitDir: created.git.gitDir, status: 'doing', ...(prepared?.steps.length ? { prepare: prepared } : {}) })
      return state.attempts[id]
    })
  } catch (error) {
    await transaction(context.root, (state) => {
      const entry = attemptOf(state, id)
      if (entry.status === 'preparing') Object.assign(entry, { status: 'failed', error: error.message })
    })
    throw new SkillPackageError('태스크 작업 공간 준비에 실패했습니다. 병렬 쓰기로 우회하지 않습니다.', [selected.workspace, selected.branch ?? '(detached)', error.message])
  }
}

// A worker that needs a planning decision files it (--decision-file) and moves on; the
// coordinator answers by resuming the attempt with a note (--status doing --note).
async function readDecision(file) {
  let decision
  try { decision = JSON.parse(await readFile(file, 'utf8')) } catch (error) { fail('결정 요청 JSON을 읽지 못했습니다.', [error.message]) }
  if (!decision || typeof decision.question !== 'string' || !decision.question.trim() || !Array.isArray(decision.options) ||
      decision.options.some((value) => typeof value !== 'string') || typeof decision.recommendation !== 'string') {
    fail('결정 요청에는 question, options(문자열 배열), recommendation이 필요합니다.')
  }
  return { question: decision.question, options: decision.options, recommendation: decision.recommendation }
}

// Only the exact pending question seen by the user can be answered. Heartbeats
// and unrelated activity on other tasks do not invalidate an approval.
export function decisionKey(attempt) {
  if (attempt.status !== 'blocked' || !attempt.decision || attempt.decision.answeredAt || attempt.directive) return null
  return digest(JSON.stringify([attempt.id, attempt.group, attempt.taskId, attempt.decision, attempt.dispatch?.id]))
}

export async function updateWork(options) {
  const decision = options.decisionFile ? await readDecision(options.decisionFile) : null
  const context = await repository(options)
  return transaction(context.root, (state) => {
    const attempt = attemptOf(state, options.attempt)
    notIntegrating(groupOf(state, attempt.group), attempt)
    if (options.expectedDecision !== undefined && (!options.expectedDecision || options.expectedDecision !== decisionKey(attempt))) fail('결정 요청이 변경되거나 이미 처리됐습니다.')
    if (!['doing', 'blocked', 'ready', 'approved', 'changes_requested'].includes(attempt.status)) fail(`이 실행은 갱신할 수 없습니다: ${attempt.status}`)
    if (options.status && !['doing', 'blocked'].includes(options.status)) fail('상태는 doing 또는 blocked만 지정할 수 있습니다. ready는 submit으로 검증합니다.')
    if (options.status === 'blocked' && !options.reason?.trim()) fail('blocked에는 --reason이 필요합니다.')
    if (decision && options.status !== 'blocked') fail('결정 요청은 --status blocked와 함께 남깁니다.')
    // A note alone waits for the attempt's next worker dispatch (a correction, a resume).
    if (options.note !== undefined && options.status === 'blocked') fail('--note는 워커에게 전달할 지시입니다. --status doing으로 재개하거나 --status 없이 다음 배정에 남기세요.')
    if (options.status) {
      if (options.status === 'doing' && !workerBusy(attempt) && Object.values(state.attempts).filter((entry) => entry.group === attempt.group && workerBusy(entry)).length >= workLimits(groupOf(state, attempt.group).limits).workers) fail('worker-capacity')
      invalidateReview(attempt, 'worker resumed or blocked')
      attempt.status = options.status
      attempt.reason = options.reason ?? null
      delete attempt.verifiedCommit
    }
    if (decision) attempt.decision = { ...decision, at: now() }
    if (options.note !== undefined) {
      attempt.directive = { note: options.note, at: now() }
      if (options.status === 'doing' && attempt.decision && !attempt.decision.answeredAt) Object.assign(attempt.decision, { answeredAt: now(), answer: options.note })
    }
    attempt.heartbeatAt = now()
    return attempt
  })
}

export async function releaseWork(options) {
  const context = await repository(options)
  return transaction(context.root, (state) => {
    const attempt = attemptOf(state, options.attempt)
    notIntegrating(groupOf(state, attempt.group), attempt)
    if (!['doing', 'blocked', 'ready', 'approved', 'changes_requested', 'preparing', 'failed'].includes(attempt.status)) fail(`이 실행은 해제할 수 없습니다: ${attempt.status}`)
    if (attempt.status === 'preparing') requireStopped(attempt.creator)
    invalidateReview(attempt, 'attempt released')
    attempt.status = 'released'
    attempt.reason = options.reason ?? 'explicit release; workspace retained'
    attempt.releasedAt = now()
    return attempt
  })
}

async function reserve(context, attemptId, operation, allowed) {
  const token = randomUUID()
  return transaction(context.root, (state) => {
    const attempt = attemptOf(state, attemptId)
    const group = groupOf(state, attempt.group)
    if (operation === 'integrating') noOperation(group)
    else notIntegrating(group, attempt)
    if (!allowed.includes(attempt.status)) fail(`${operation}할 수 없는 상태입니다: ${attempt.status}${operationHint(attempt)}`)
    if (operation === 'integrating' && (attempt.review?.status !== 'approved' || attempt.review.commit !== attempt.verifiedCommit)) fail('현재 제출 커밋에 대한 리뷰 승인이 필요합니다.')
    if (operation === 'verifying' && !workerBusy(attempt) && Object.values(state.attempts).filter((entry) => entry.group === attempt.group && workerBusy(entry)).length >= workLimits(group.limits).workers) fail('worker-capacity')
    if (operation === 'verifying') { invalidateReview(attempt, 'new submission'); delete attempt.verifiedCommit }
    attempt.operation = { token, attempt: attemptId, kind: operation, pid: process.pid, host: os.hostname(), at: now() }
    if (operation === 'integrating') group.operation = attempt.operation
    attempt.status = operation
    return { attempt: structuredClone(attempt), group: structuredClone(group), token }
  })
}

async function finishOperation(context, reservation, update) {
  return transaction(context.root, (state) => {
    const attempt = attemptOf(state, reservation.attempt.id)
    const group = groupOf(state, reservation.group.id)
    if (attempt.operation?.token !== reservation.token) fail('작업 명령의 소유권이 바뀌었습니다.')
    update(attempt)
    if (group.operation?.token === reservation.token) delete group.operation
    delete attempt.operation
    return attempt
  })
}

export async function commitWorkerWork(options) {
  const context = await repository(options)
  const reservation = await reserve(context, options.attempt, 'committing', ['doing'])
  try {
    const current = await checkWorker(context, reservation.group, reservation.attempt, true, { markMet: true })
    if (!options.expectedHead || current.workerCommit !== options.expectedHead) fail('에이전트 실행 중 HEAD가 변경됐습니다. 자동 커밋 전에 확인하세요.')
    options.signal?.throwIfAborted()
    if (!(await clean(reservation.attempt.workspace))) {
      await git(reservation.attempt.workspace, ['add', '--all'])
      options.signal?.throwIfAborted()
      await git(reservation.attempt.workspace, ['commit', '-m', `Implement ${reservation.attempt.taskId}`])
    }
    await checkWorker(context, reservation.group, reservation.attempt)
    return await finishOperation(context, reservation, (entry) => Object.assign(entry, { status: 'doing', reason: null }))
  } catch (error) {
    await finishOperation(context, reservation, (entry) => Object.assign(entry, { status: 'blocked', reason: error.message }))
    throw error
  }
}

// Who returned the work whose last task check fails while it passed before the task (ARCH-41).
const TASK_CHECK = 'task-check'
const returnedOnce = (attempt) => [attempt.review, attempt.correction, ...(attempt.reviewHistory ?? [])].some((review) => review?.owner === TASK_CHECK && review.tasks.includes(attempt.taskId))

// injected.taskGate({ workspace, base, commit, taskId }): the failures the work added to its base, in words,
// null when it compared and found none, undefined when nothing failed. It throws when a failure could not be
// compared, which blocks the work. An added failure keeps the work from
// being submitted: it goes back to its worker once, and is then blocked.
// Task-level checks are optional: the worker runs the tests its change touches, while
// full suites belong to unit integration and group finish.
export async function submitWork(options, injected = {}) {
  if (options.verify !== undefined) commands(options, 'verify', true)
  const timeout = verifyTimeout(options, TASK_VERIFY_MS)
  const context = await repository(options)
  const initial = await readRuntime(context.root), pending = attemptOf(initial, options.attempt)
  await e2eGate(pending.workspace, { task: tierChecks(options, groupOf(initial, pending.group), 'task') }, injected)
  const reservation = await reserve(context, options.attempt, 'verifying', ['doing', 'blocked', 'ready', 'approved', 'changes_requested'])
  try {
    const checks = tierChecks(options, reservation.group, 'task')
    const current = await checkWorker(context, reservation.group, reservation.attempt)
    const { attempt } = reservation
    const ids = unitTasks(attempt)
    // A first submission diffs from the previous lane step. A resubmission (a review fix,
    // an integration fix) diffs from the commit it fixes, so only the fix's impact runs again.
    // Work a task check returned keeps its base: the returned commit holds the failure itself.
    const steps = attempt.steps ?? []
    const previous = steps.some((entry) => entry.taskId === attempt.taskId)
      ? (attempt.correction?.owner === TASK_CHECK ? attempt.correction.baseCommit : attempt.correction?.commit) ?? steps.filter((entry) => ids.includes(entry.taskId)).at(-1)?.commit
      : steps.find((entry) => entry.taskId === ids[ids.indexOf(attempt.taskId) - 1])?.commit
    const diffBase = previous && previous !== current.workerCommit && await ancestor(context.cwd, previous, current.workerCommit) ? previous
      : (await git(context.cwd, ['merge-base', current.commit, current.workerCommit])).trim()
    const covered = ids.slice(ids.indexOf(attempt.taskId), current.reach + 1)
    const added = await injected.taskGate?.({ workspace: attempt.workspace, base: diffBase, commit: current.workerCommit, taskId: attempt.taskId })
    options.signal?.throwIfAborted()
    if (added) {
      if (returnedOnce(attempt)) fail(`한 번 돌려보낸 뒤에도 이 태스크가 더한 검사 실패가 남았습니다: ${added}`)
      const review = { id: randomUUID(), owner: TASK_CHECK, status: 'changes_requested', verdict: 'changes_requested', tasks: covered, commit: current.workerCommit, baseCommit: diffBase,
        summary: `The task added a check failure: ${added}`, findings: [{ priority: 'P1', where: 'task check',
          message: `Repair what the task broke: ${added}. These failures are absent on ${diffBase}, the commit before the task. Keep the finished work. Then run each named command again exactly as written through vibe check --tier task, since the host reads its last run. If one still fails, the host blocks the task.` }], createdAt: now(), finishedAt: now() }
      return await finishOperation(context, reservation, (attempt) => Object.assign(attempt, { status: 'changes_requested', review, reason: review.summary }))
    }
    const verification = await verify(attempt.workspace, checks, current.workerCommit, options.signal, timeout,
      { TIER: 'task', DIFF_BASE: diffBase, TASK: covered.at(-1), TASKS: covered.join(' ') }, { runtime: context.root, injected, phase: options.onVerify })
    // Another unit may integrate while checks or the comparison run; the contract and SSOT must still match the new
    // target (checkWorker re-inspects the workspace first). With neither, nothing ran in
    // between, so the first check stands.
    const latest = checks.length || added === null ? await checkWorker(context, reservation.group, reservation.attempt) : current
    if (latest.workerCommit !== current.workerCommit) fail('검증 중 워커 HEAD가 바뀌었습니다. 다시 제출하세요.')
    options.signal?.throwIfAborted()
    const at = now()
    const recorded = covered.map((taskId) => ({ taskId, commit: current.workerCommit, verification: progressChecks(verification), at }))
    const merged = (attempt) => [...(attempt.steps ?? []).filter((entry) => !covered.includes(entry.taskId)), ...recorded]
    if (current.reach < ids.length - 1) {
      // A lane step hands the same workspace its next task without waiting for review.
      return await finishOperation(context, reservation, (attempt) => {
        // The repair it asked for is done; reviewHistory keeps the return.
        if (attempt.correction?.owner === TASK_CHECK) delete attempt.correction
        Object.assign(attempt, { status: 'doing', taskId: ids[current.reach + 1], steps: merged(attempt), reason: null })
      })
    }
    await git(context.cwd, ['update-ref', `refs/gusta/attempts/${reservation.attempt.id}`, current.workerCommit])
    const risk = (reservation.group.review ?? 'all') === 'risky' ? await assessRisk(context, reservation.group, attempt, current, latest.commit) : null
    const submissionId = randomUUID()
    return await finishOperation(context, reservation, (attempt) => {
      Object.assign(attempt, { status: 'ready', taskId: ids.at(-1), submissionId, verifiedCommit: current.workerCommit, submittedBase: latest.commit, verification, steps: merged(attempt), submittedAt: now(), reason: null, risk })
      // A low-risk unit skips the independent review; integration still verifies the merged result.
      if (risk && !risk.risky) {
        Object.assign(attempt, { status: 'approved', review: { id: randomUUID(), owner: 'policy', status: 'approved', verdict: 'approved', findings: [],
          summary: `low risk: ${risk.lines} changed lines in ${risk.files} files within touches, tests changed`, commit: current.workerCommit, baseCommit: latest.commit, submissionId, createdAt: now(), finishedAt: now() } })
      }
    })
  } catch (error) {
    await finishOperation(context, reservation, (attempt) => Object.assign(attempt, { status: 'blocked', reason: error.message }))
    throw error
  }
}

// Every lint error blocks, but a warning only when this candidate added it: warnings already on the
// base are the planning owners' cleanup (returned as a count), not a reason to refuse the unit.
async function specGate(root, before, message) {
  const spec = await lintSpec({ targetRoot: root })
  const known = new Set(before.warnings)
  const added = spec.warnings.filter((warning) => !known.has(warning))
  if (!spec.ok || added.length) fail(message, [...spec.errors, ...added])
  return spec.warnings.length
}

// What a refused merge says: the files that stopped it, then Git's own report.
const mergeRefusal = (error) => [...(error.conflicts?.length ? [`충돌 파일: ${error.conflicts.join(', ')}`] : []), (error.stderr || error.stdout || error.message).slice(-4000)]

const releaseHint = (attempt) => `work release --attempt ${attempt.id}로 이 단위를 해제하세요. 단위 작업 공간은 남습니다. 그쪽 결과에 없는 변경은 새 태스크로 옮기세요.`
const archivedReason = (group, attempt, archived) => `${archived.join(', ')}: ${group.branch}에 이미 완료·보관된 태스크라 이 단위를 더 진행할 수 없습니다. ${releaseHint(attempt)}`

// The push branch closed a task of this unit: the merge keeps that archive (ARCH-28), so there is
// nothing left to integrate. No correction by the worker changes that, so the unit stays approved
// and the gate waits for the group branch to move, as for a candidate it could not prepare.
async function refuseArchived(candidate, { group, attempt, upstream }) {
  const archived = archivedTasks(await readTaskBoard({ targetRoot: candidate }), unitTasks(attempt))
  if (archived.length) throw Object.assign(new SkillPackageError(`${archived.join(', ')}: ${upstream}에서 이미 완료·보관된 태스크라 이 단위를 통합하지 않았습니다. work sync --work ${group.id} --merge-remote로 ${upstream}를 ${group.branch}에 합친 뒤 ${releaseHint(attempt)}`), { environment: true, reason: 'task-archived' })
}

// Once the group branch itself holds that archive (another unit's integration, a sync or a planning
// merge brought it in), no review, correction or integration of the unit can succeed: it is blocked
// with what to do. A unit someone still works on hears it when it submits (checkWorker).
export async function blockArchived(context, id) {
  const idle = (entry) => entry.group === id && !entry.operation && ['ready', 'approved', 'changes_requested', 'blocked'].includes(entry.status)
  const state = await readRuntime(context.root)
  if (!Object.values(state.attempts).some(idle)) return
  const group = groupOf(state, id)
  const board = await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: `refs/heads/${group.branch}` })
  const stuck = (live) => Object.values(live.attempts).filter(idle).flatMap((entry) => {
    const archived = archivedTasks(board, unitTasks(entry)), reason = archivedReason(group, entry, archived)
    return archived.length && !(entry.status === 'blocked' && entry.reason === reason) ? [{ entry, reason }] : []
  })
  if (stuck(state).length) await transaction(context.root, (live) => {
    for (const { entry, reason } of stuck(live)) {
      invalidateReview(entry, 'task archived on the group branch')
      Object.assign(entry, { status: 'blocked', reason })
      delete entry.prepareFailure
    }
  })
}

async function archiveTasks(root, tasks, attempt, integration) {
  const steps = new Map((attempt.steps ?? []).map((step) => [step.taskId, step]))
  const quoted = (entries) => entries.map((entry) => JSON.stringify(entry.command ?? entry)).join('; ')
  for (const task of tasks) {
    const step = steps.get(task.id) ?? { commit: attempt.verifiedCommit, verification: attempt.verification ?? [] }
    let content = withSt(await readFile(path.join(root, task.file), 'utf8'), `done@${date()}`)
    content = content.replace(/^- at:.*$/m, `- at: ${step.commit}`)
    // Host-executed checks replace the worker's wording; without them the worker's own
    // impact-selected checks stay, followed by the unit integration checks.
    content = content.replace(/^- verified:(.*)$/m, (_, worker) => `- verified: ${[step.verification.length ? quoted(step.verification) : worker.trim(),
      integration.length ? `integration ${quoted(integration)}` : null].filter(Boolean).join('; ')}`)
    await archiveTaskFile(root, task.file, content)
  }
  const ids = tasks.map((task) => task.id)
  const statePath = path.join(root, 'spec', 'STATE.md')
  // The log line is the coordination branch's (recordIntegrated): STATE gets no `## log`.
  const closed = closeTasks(await readFile(statePath, 'utf8'), ids, { next: (lines) => updateTaskNext(lines, ids, ['- inspect work board for remaining tasks']) })
  if (closed.missing.length) fail('STATE에서 완료 처리할 태스크 행을 찾지 못했습니다.', closed.missing)
  await writeFile(statePath, closed.text)
}

export async function integrateWork(options, injected = {}) {
  if (options.verify?.length) commands(options)
  const timeout = verifyTimeout(options)
  const context = await repository(options)
  const initial = await readRuntime(context.root)
  const owning = groupOf(initial, attemptOf(initial, options.attempt).group)
  const checks = tierChecks(options, owning, 'unit')
  await e2eGate(owning.path, { unit: checks }, injected)
  const reservation = await reserve(context, options.attempt, 'integrating', ['approved'])
  const { attempt, group } = reservation
  let candidate
  let applied = false
  try {
    await assertWorkspace(context, group)
    await requireClean(group.path)
    const current = await checkWorker(context, group, attempt)
    if (!(await approvalHolds(context.cwd, attempt.review, current.commit))) {
      await finishOperation(context, reservation, (entry) => { invalidateReview(entry, 'integration base changed'); entry.status = 'ready'; entry.reason = 'review-base-changed' })
      fail('상위 브랜치가 리뷰 이후 변경됐습니다. 최신 기준으로 재리뷰하세요.')
    }
    if (current.workerCommit !== attempt.verifiedCommit) fail('제출 이후 워커 HEAD가 바뀌었습니다. submit으로 다시 검증하세요.')
    if (await head(group.path) !== current.commit) fail('기획 공간의 HEAD와 작업 브랜치가 다릅니다.')
    const remote = await upstreamOf(context.cwd, group, current.commit)
    candidate = await destination(context, `${group.id}-integrate-${randomUUID().slice(0, 8)}`)
    await transaction(context.root, (state) => {
      const entry = attemptOf(state, attempt.id)
      Object.assign(entry, { candidate, targetCommit: current.commit, candidateCommit: null, integrationVerification: null })
      entry.candidates = [...(entry.candidates ?? []), candidate]
    })
    await git(context.cwd, ['worktree', 'add', '--detach', candidate, current.commit])
    // The push branch moved since the last landing: take it in first.
    if (remote.ahead) {
      await takeUpstream(candidate, context, group, remote)
      await refuseArchived(candidate, { group, attempt, upstream: remote.upstream })
    }
    const tasks = current.tasks.map((entry) => entry.task)
    const specBefore = await lintSpec({ targetRoot: candidate })
    try { await mergeCheckout(candidate, context.root, ['--no-ff', '--no-commit'], attempt.verifiedCommit) } catch (error) {
      fail(`단위를 ${group.branch}에 합치지 못했습니다. ${remote.ahead ? `work sync --work ${group.id} --merge-remote로 ${remote.upstream}를 합치고, 이어서 ` : ''}단위 작업 공간에서 ${group.branch}를 merge해 해결한 뒤 다시 제출하세요.`, mergeRefusal(error))
    }
    await archiveTasks(candidate, tasks, attempt, checks)
    const progress = await readRuntime(context.root)
    Object.assign(progress.attempts[attempt.id], { status: 'integrated', reason: null })
    const historyFile = await writeProgress(candidate, group, progress, current.commit)
    const specWarnings = await specGate(candidate, specBefore, '통합 후보의 spec 검증에 실패했습니다. 이 단위가 더한 오류·경고만 고치세요.')
    await git(candidate, ['add', '--', 'spec/STATE.md', historyFile, ...tasks.flatMap((task) => [task.file, `spec/tasks/done/${path.basename(task.file)}`])])
    await git(candidate, ['commit', '-m', `Integrate ${attempt.lane ? `lane ${attempt.lane} (${tasks.map((task) => task.id).join(' ')})` : attempt.taskId} into ${group.id}`])
    const candidateCommit = await head(candidate)
    // The candidate is a new worktree: its dependencies first. A failure is the environment's, not
    // the unit's, so it never goes back to the worker as a correction.
    const prepared = await prepareWorkspace(candidate, undefined, { signal: options.signal })
    if (!prepared.ok || !(await clean(candidate))) throw Object.assign(new SkillPackageError(prepared.ok ? '작업 공간 준비(ARCH prepare)가 후보의 추적·비무시 파일을 바꿨습니다. 준비 명령은 트리를 바꾸지 않아야 합니다.'
      : '통합 후보 작업 공간을 준비하지 못했습니다(ARCH prepare). 구현 결함이 아니라 환경·준비 명령 문제입니다. 환경을 고친 뒤 work integrate를 다시 실행하세요.', prepared.ok ? [] : prepareFailure(prepared)), { environment: true })
    const verification = await verify(candidate, checks, candidateCommit, options.signal, timeout,
      { TIER: 'unit', DIFF_BASE: current.commit, TASKS: tasks.map((task) => task.id).join(' ') }, { runtime: context.root, heavy: true, injected, phase: options.onVerify })
    await assertWorkspace(context, group)
    await requireClean(group.path)
    if (await head(group.path) !== current.commit) fail('검증 중 상위 브랜치가 이동했습니다. 새 기준으로 다시 통합하세요.')
    // Persist the receipt before moving the target. recover can reconcile a crash
    // between fast-forward and the last registry update.
    await transaction(context.root, (state) => { Object.assign(attemptOf(state, attempt.id), { candidateCommit, integrationVerification: verification }) })
    options.signal?.throwIfAborted()
    await git(group.path, ['merge', '--ff-only', candidateCommit])
    applied = true
    // Before the operation lets go: `complete` is not reported, and nothing lands, until the
    // finished tasks are held against other sessions.
    const recorded = await recordIntegrated(group, tasks.map((task) => task.id), candidateCommit)
    const integrated = await finishOperation(context, reservation, (entry) => { delete entry.prepareFailure; return Object.assign(entry, {
      status: 'integrated', integratedCommit: candidateCommit, integratedAt: now(), reason: null,
    }) })
    const pushed = await pushLanded(context, group, candidateCommit)
    const settled = recorded.error ? {} : await settleIntegrated(group, pushed)
    const coordination = { ...recorded, ...settled, ...(recorded.unlanded ? { unlanded: recorded.unlanded.filter((id) => !(settled.landed ?? []).includes(id)) } : {}) }
    return { ...integrated, ...(pushed ? { pushed } : {}), ...(specWarnings ? { specWarnings } : {}), coordination }
  } catch (error) {
    if (!applied) {
      const latest = (await readRuntime(context.root)).attempts[attempt.id]
      if (latest.operation?.token === reservation.token) {
        const sameWorker = await head(attempt.workspace).catch(() => null) === attempt.verifiedCommit && await clean(attempt.workspace).catch(() => false)
        const target = await head(group.path).catch(() => null)
        const sameBase = Boolean(target) && await approvalHolds(context.cwd, attempt.review, target).catch(() => false)
        await finishOperation(context, reservation, (entry) => {
          if (!sameWorker || !sameBase) invalidateReview(entry, 'review snapshot changed')
          // The background gate hands a failed merge or check back to the unit's owner as a correction.
          // An unprepared candidate is not the unit's: it stays approved and the gate skips it until
          // the group branch moves or someone integrates it by hand (work-wait kickGate).
          if (error.environment || error.reason === 'e2e-policy') Object.assign(entry, { status: sameWorker && sameBase ? 'approved' : !sameWorker ? 'blocked' : 'ready', reason: error.message, prepareFailure: { commit: target, at: now(), ...(error.reason ? { reason: error.reason } : {}), error: [error.message, ...(error.details ?? [])].join('\n').slice(-2000) } })
          else if (options.autoCorrect && sameWorker && candidate) {
            invalidateReview(entry, 'integration failed')
            entry.review = { id: randomUUID(), status: 'changes_requested', verdict: 'changes_requested', owner: 'integration', commit: attempt.verifiedCommit, baseCommit: target,
              summary: 'Integration failed on the merged candidate.', findings: [{ priority: 'P1', where: 'integration',
                message: `Merge the group branch into this workspace, fix the failure, and resubmit: ${[error.message, ...(error.details ?? [])].join('\n').slice(-4000)}` }], finishedAt: now() }
            Object.assign(entry, { status: 'changes_requested', reason: 'integration failed' })
          } else Object.assign(entry, { status: !sameWorker ? 'blocked' : sameBase ? 'approved' : 'ready', reason: error.message })
        })
        if (error.reason === 'task-archived') await blockArchived(context, group.id)
      }
    }
    if (error.reason === 'e2e-policy') throw error
    throw new SkillPackageError('통합을 완료하지 못했습니다. 후보 작업 공간을 보존했습니다. work status/recover로 확인하세요.', [candidate ?? '(후보 생성 전)', error.message, ...(error.details ?? [])])
  }
}

export async function recoverWork(options) {
  const context = await repository(options)
  const state = await readRuntime(context.root)
  if (options.work) {
    if (options.attempt) fail('복구 대상은 --work 또는 --attempt 중 하나만 지정하세요.')
    const group = Object.hasOwn(state.groups, options.work) ? state.groups[options.work] : null
    if (group?.status === 'active' && ['sync', 'finishing'].includes(group.operation?.kind)) {
      requireStopped(group.operation)
      return transaction(context.root, (current) => {
        const entry = current.groups[group.id]
        if (entry.operation?.token !== group.operation.token) fail('복구 중 묶음 명령의 소유권이 변경됐습니다.')
        entry[entry.operation.kind === 'sync' ? 'recoveredSync' : 'recoveredFinish'] = { ...entry.operation, recoveredAt: now() }
        delete entry.operation
        return entry
      })
    }
    if (!group || !['preparing', 'failed'].includes(group.status)) fail('복구할 작업 묶음 생성 기록이 없습니다.')
    if (group.status === 'preparing') requireStopped(group.creator)
    const workspace = await inspectWorkspace({ targetRoot: group.path })
    if (workspace.git?.commonDir !== context.workspace.git.commonDir || workspace.git.branch !== group.branch ||
        !(await ancestor(context.cwd, group.baseCommit, workspace.git.head))) fail('생성하려던 브랜치/경로와 현재 작업 공간이 다릅니다.')
    return transaction(context.root, (current) => {
      const entry = current.groups[group.id]
      if (entry.status !== group.status) fail('복구 중 생성 기록이 변경됐습니다.')
      Object.assign(entry, { status: 'active', gitDir: workspace.git.gitDir, managed: false, recoveredAt: now() })
      return entry
    })
  }
  const attempt = attemptOf(state, options.attempt)
  const group = groupOf(state, attempt.group)
  const operation = attempt.operation
  if (!operation || operation.attempt !== attempt.id) fail('복구할 실행 중 명령이 없습니다.')
  requireStopped(operation)
  if (operation.kind === 'cleaning') {
    const workspace = (await inspectWorkspace({ targetRoot: context.cwd })).git.worktrees.find((tree) => tree.path === attempt.workspace)
    let missing = false
    try { await access(attempt.workspace) } catch (error) { if (error.code !== 'ENOENT') throw error; missing = true }
    return finishOperation(context, { attempt, group, token: operation.token }, (entry) => {
      entry.status = entry.integratedCommit ? 'integrated' : 'released'
      if (!workspace && missing) entry.cleanedAt = now()
      entry.reason = 'interrupted cleanup recovered; inspect retained candidates'
    })
  }
  const integrated = Boolean(attempt.candidateCommit && attempt.integrationVerification && await ancestor(context.cwd, attempt.candidateCommit, await head(context.cwd, `refs/heads/${group.branch}`)))
  // The interrupted integration had moved the branch: its tasks are held like any integrated unit's.
  if (integrated) await recordIntegrated(group, unitTasks(attempt), attempt.candidateCommit)
  return finishOperation(context, { attempt, group, token: operation.token }, (entry) => Object.assign(entry, integrated
    ? { status: 'integrated', integratedCommit: entry.candidateCommit, integratedAt: now(), reason: null }
    : { status: 'blocked', reason: 'interrupted operation; inspect preserved workspace before resubmitting' }))
}

// Integration and review candidates are detached scratch checkouts of this repository. With
// prune-branches they go even when a failed merge left them dirty: the runtime keeps the log.
async function removeCandidates(context, group, candidates, prune) {
  const preserved = []
  for (const candidate of candidates) {
    try {
      const inspection = await inspectWorkspace({ targetRoot: candidate })
      if (!inspection.git) continue
      if (inspection.git.commonDir !== context.workspace.git.commonDir || !inspection.git.detached ||
          (!prune && ((await git(candidate, ['status', '--porcelain', '--ignored'])).trim() || !(await ancestor(context.cwd, inspection.git.head, await head(group.path)))))) {
        preserved.push(candidate)
        continue
      }
      await git(context.cwd, ['worktree', 'remove', ...(prune ? ['--force'] : []), candidate])
    } catch { preserved.push(candidate) }
  }
  return preserved
}

// The attempt branch, its runner checkpoint ref and the remote wip/<attempt> snapshot, once the
// branch holds nothing the group branch lacks. A branch still checked out stays (git refuses).
async function pruneAttemptRefs(context, group, attempt) {
  const pruned = []
  if (attempt.managed && attempt.branch && await git(context.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${attempt.branch}`], [1])) {
    const target = await git(context.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${group.branch}`], [1])
    if (!target?.trim() || !(await ancestor(context.cwd, `refs/heads/${attempt.branch}`, target.trim()))) return { pruned, kept: `${attempt.branch}: 묶음 브랜치에 없는 커밋이 있어 보존합니다.` }
    if (await git(context.cwd, ['branch', '-D', attempt.branch], [1]) === null) return { pruned, kept: `${attempt.branch}: 다른 작업 공간이 사용 중이라 보존합니다.` }
    pruned.push(attempt.branch)
  }
  const checkpoint = `refs/gusta/checkpoints/${attempt.id}`
  const snapshot = (await git(context.cwd, ['rev-parse', '--verify', '--quiet', checkpoint], [1]))?.trim()
  if (snapshot) {
    await git(context.cwd, ['update-ref', '-d', checkpoint, snapshot])
    pruned.push(checkpoint)
    const name = `wip/${attempt.id.slice(0, 8)}`, remote = group.remote ?? 'origin'
    if (group.push && await git(context.cwd, ['push', '--quiet', `--force-with-lease=refs/heads/${name}:${snapshot}`, remote, `:refs/heads/${name}`], [1, 128]) !== null) pruned.push(`${remote}/${name}`)
  }
  return { pruned, kept: null, snapshot }
}

export async function cleanupWork(options) {
  const context = await repository(options)
  const prune = await readSetting({ root: context.cwd }, 'prune-branches')
  const reservation = await reserve(context, options.attempt, 'cleaning', ['integrated', 'released'])
  const previous = reservation.attempt.integratedCommit ? 'integrated' : 'released'
  const { attempt, group } = reservation
  try {
    if (attempt.cleanedAt) fail('이미 정리된 실행입니다.')
    await assertWorkspace(context, attempt)
    await requireClean(attempt.workspace)
    const workerHead = await head(attempt.workspace)
    if (!(await ancestor(context.cwd, workerHead, await head(context.cwd, `refs/heads/${group.branch}`)))) fail('상위 브랜치에 포함되지 않은 커밋이 있습니다. 작업 공간을 보존합니다.')
    if (attempt.managed) {
      // prune-branches: ignored install/build output goes with the workspace the CLI created.
      if (!prune && (await git(attempt.workspace, ['status', '--porcelain', '--ignored'])).trim()) fail('ignored 파일을 포함해 남은 파일이 있습니다. 확인 후 정리하세요.')
      await git(context.cwd, ['worktree', 'remove', ...(prune ? ['--force'] : []), attempt.workspace])
    }
    const preservedCandidates = await removeCandidates(context, group, attempt.candidates ?? [], prune)
    const refs = prune ? await pruneAttemptRefs(context, group, attempt) : { pruned: [], kept: null }
    return await finishOperation(context, reservation, (entry) => Object.assign(entry, { status: previous, cleanedAt: now(), workspaceRetained: !attempt.managed, preservedCandidates,
      ...(prune ? { prunedRefs: refs.pruned, branchKept: refs.kept, prunedCheckpoint: refs.snapshot } : {}) }))
  } catch (error) {
    await finishOperation(context, reservation, (entry) => Object.assign(entry, { status: previous, reason: error.message }))
    throw error
  }
}

// prune-branches for what an earlier cleanup left: candidates it preserved and branches it
// did not delete (cleanups before the setting existed). Returns null when nothing was left.
export async function pruneCleanedAttempt(options) {
  const context = await repository(options)
  const state = await readRuntime(context.root)
  const attempt = attemptOf(state, options.attempt)
  const group = state.groups[attempt.group]
  if (!attempt.cleanedAt || attempt.operation || !group) return null
  const leftovers = (attempt.preservedCandidates ?? []).length || (attempt.managed && attempt.branch && !attempt.prunedRefs?.includes(attempt.branch))
  if (!leftovers) return null
  const preservedCandidates = await removeCandidates(context, group, attempt.preservedCandidates ?? [], true)
  const refs = await pruneAttemptRefs(context, group, attempt)
  return transaction(context.root, (current) => {
    const entry = attemptOf(current, attempt.id)
    Object.assign(entry, { preservedCandidates, prunedRefs: [...(entry.prunedRefs ?? []), ...refs.pruned], branchKept: refs.kept })
    if (refs.snapshot) entry.prunedCheckpoint = refs.snapshot
    if (refs.kept === null && attempt.managed && attempt.branch && !entry.prunedRefs.includes(attempt.branch)) entry.prunedRefs.push(attempt.branch)
    return structuredClone(entry)
  })
}

export async function workBoard(options) {
  const context = await repository(options)
  const state = await readRuntime(context.root)
  const group = groupOf(state, options.work)
  return groupBoard(context, state, group, readTaskBoard, options.holds ?? (() => holdsNow(group, Object.values(state.attempts))))
}

// Use the same ownership and overlap calculation for a live monitor and
// a board query. A monitor reads its history and attempts from this snapshot.
// holds: reads what other sessions hold (a monitor leaves it out). A unit that only they keep back is not
// claimable: `reason` names the holder and `held` each task of it that waits.
export async function groupBoard(context, state, group, readTasks = readTaskBoard, holds = async () => new Map()) {
  const board = scopedBoard(await readTasks({ targetRoot: context.cwd, inspection: context.workspace, ref: `refs/heads/${group.branch}` }), group)
  const attempts = Object.values(state.attempts)
  const live = attempts.filter(active)
  const units = planUnits(board.tasks, board.doneIds, new Set(live.flatMap(unitTasks)))
  const usable = !group.operation && board.ok && board.warnings.length === 0
  const deferred = mainSessionTasks(board.tasks)
  const unitsById = new Map(units.flatMap(unit => unit.ids.map(id => [id, unit])))
  const free = new Set(units.filter((unit) => unit.ready && !live.some((entry) => overlaps(unit.touches, entry.touches))))
  const known = units.some((unit) => !unit.mainSession) ? await holds() : new Map()
  const heldUnits = new Map([...free].filter((unit) => unitHold(known, unit.ids)).map((unit) => [unit, unit.ids.flatMap((id) => known.get(id) ?? [])]))
  const claimable = (unit) => usable && free.has(unit) && !heldUnits.has(unit)
  for (const task of board.tasks) {
    task.mainSession = deferred.has(task.id)
    const attempt = live.find((entry) => unitTasks(entry).includes(task.id))
    const unit = unitsById.get(task.id)
    task.attempt = attempt ?? null
    task.unit = unit?.key ?? (attempt?.lane ? `lane:${attempt.lane}` : task.id)
    task.claimable = claimable(unit)
    task.runtimeStatus = attempt?.status ?? null
  }
  const local = attempts.filter((entry) => entry.group === group.id)
  return { ...board, scope: 'work', group, limits: workLimits(group.limits), attempts: local,
    units: [
      ...local.filter(active).map((entry) => ({ key: entry.lane ? `lane:${entry.lane}` : entry.taskId, lane: entry.lane ?? null, tasks: unitTasks(entry), attempt: entry.id, status: entry.status, current: entry.taskId })),
      ...units.map((unit) => ({ key: unit.key, lane: unit.lane, tasks: unit.ids, waitingOn: unit.waitingOn, mainSession: unit.mainSession,
        claimable: claimable(unit), ...(heldUnits.has(unit) ? { reason: holdText(unitHold(known, unit.ids)), held: heldUnits.get(unit) } : {}) })),
    ],
    verified: await groupVerification(context, group),
    summary: workSummary(board, local),
    queues: Object.fromEntries(['doing', 'ready', 'reviewing', 'approved', 'changes_requested', 'blocked'].map((status) => [status, local.filter((entry) => entry.status === status).map((entry) => entry.id)])) }
}

// A group gate stays current while later commits only save progress checkpoints.
async function groupVerification(context, group) {
  if (!group.verified) return null
  const target = await head(context.cwd, `refs/heads/${group.branch}`)
  const changed = (await git(context.cwd, ['diff', '--name-only', group.verified.commit, target, '--', '.', ':(exclude)spec/STATE.md', ':(exclude)spec/reports/', `:(exclude)spec/work/${group.id}.json`], [128]))
  return { ...group.verified, current: changed !== null && !changed.trim() }
}
async function groupReadiness(context, group) {
  if (!group.ready) return null
  const target = await head(context.cwd, `refs/heads/${group.branch}`)
  const changed = await git(context.cwd, ['diff', '--name-only', group.ready.commit, target, '--', '.', ':(exclude)spec/STATE.md', ':(exclude)spec/reports/', `:(exclude)spec/work/${group.id}.json`], [128])
  return { ...group.ready, current: changed !== null && !changed.trim() }
}

// The commit land has to hold before a finished group can go: its last merge into the integration
// branch when only progress was saved after it, else `tip`.
async function groupResult(root, group, tip) {
  const merged = group.ready?.merged
  if (!merged || (await git(root, ['merge-base', '--is-ancestor', merged, tip], [1, 128])) === null) return tip
  const later = await git(root, ['diff', '--name-only', merged, tip, '--', '.', ':(exclude)spec/STATE.md', `:(exclude)${progressFile(group)}`])
  return later.trim() ? tip : merged
}

// The open tasks that are this group's to finish. A finish that did not merge may have taken the others'
// work in since (a conflict resolved on the group branch), and their open tasks came along.
async function ownTasks(group, tasks) {
  if (!group.ready || !tasks.length) return tasks
  const session = await vibeSession({ targetRoot: group.path })
  const tip = (await openIntegrationBranch(session, {}, { create: false }))?.tip
  if (!tip) return tasks
  const theirs = await blobsAt(group.path, tip, tasks.map((task) => task.file)), files = await Promise.all(tasks.map((task) => theirs(task.file)))
  return tasks.filter((_, index) => files[index] === null)
}

// What of the group is on the integration branch after `finalize`: { merged, land }, { unmerged: why } when
// its merge was refused, or {} where nothing takes it (no land branch). A closing that did not land still
// leaves the work merged.
async function mergedResult(group, integration) {
  const { landed, gate } = integration, tip = await head(group.path), { land } = (await vibeSession({ targetRoot: group.path })).branches
  const merged = integration.merged ?? (gate?.closing && await git(group.path, ['merge-base', '--is-ancestor', tip, gate.closing.tip], [1, 128]) !== null ? tip : landed ?? null)
  if (merged && land) return { merged, land }
  return integration.ok === false && !integration.pending ? { unmerged: integration.reason } : {}
}

// Only actual passes go into the checks array of a verification receipt. Keep policy skips and
// warnings even when reducing plan receipts to the compact, persistent work snapshot.
function groupResults(results) {
  const skipped = results.flatMap((entry) => entry.skipped ?? [])
  const warnings = results.flatMap((entry) => entry.warnings ?? [])
  const checks = progressChecks(results.filter((entry) => entry.status !== 'skipped'))
  return { checks, ...(warnings.length ? { warnings } : {}), ...(skipped.length ? { skipped } : {}),
    ...(!checks.length && skipped.length ? { status: 'skipped', reason: 'e2e-policy', hint: NOTHING_RAN } : {}) }
}

// After every unit is integrated the group ends like any session: its branch merges into the integration
// branch, and its --group-verify commands go on its record for the closing that lands it. That closing
// runs here only when no other session works. A group of a session hands both to that session.
export async function finishWork(options, injected = {}) {
  if (options.verify?.length) commands(options)
  const timeout = verifyTimeout(options)
  const context = await repository(options)
  const finalize = Object.hasOwn(injected, 'integration') ? injected.integration : finalizeIntegration
  const stored = groupOf(await readRuntime(context.root), options.work)
  // A closing always runs the project's own full check, so a group needs no command of its own there.
  const checks = finalize && !options.verify?.length ? stored.verify?.group ?? [] : tierChecks(options, stored, 'group')
  const token = randomUUID()
  const group = await transaction(context.root, (state) => {
    const entry = groupOf(state, options.work)
    noOperation(entry)
    if (entry.runner && entry.runner.id !== options.runnerId) fail('runner 실행 중에는 수동 finish를 할 수 없습니다. runner의 --group-verify를 사용하세요.')
    const live = Object.values(state.attempts).filter((attempt) => attempt.group === entry.id && active(attempt))
    if (live.length) fail('통합되지 않은 실행이 남아 있습니다. 통합하거나 해제한 뒤 finish하세요.', live.map((attempt) => `${attempt.id} ${unitTasks(attempt).join(' ')} ${attempt.status}`))
    entry.operation = { token, kind: 'finishing', ...creator(), startedAt: now() }
    return structuredClone(entry)
  })
  let verified, ready = null, integration = null
  try {
    await assertWorkspace(context, group)
    await requireClean(group.path)
    const commit = await head(group.path)
    const board = scopedBoard(await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: commit }), group)
    if (!board.ok || board.warnings.length) fail('작업 브랜치의 태스크/STATE를 먼저 정리하세요.', [...board.errors, ...board.warnings])
    const deferred = mainSessionTasks(board.tasks)
    const remaining = await ownTasks(group, board.tasks.filter((task) => !task.st?.startsWith('blocked@') && !deferred.has(task.id)))
    if (remaining.length) fail('남은 태스크가 있습니다. 모두 통합한 뒤 finish하세요.', remaining.map((task) => `${task.id} ${task.st}`))
    if (finalize) {
      const current = groupOf(await readRuntime(context.root), group.id)
      const agentChecks = current.agentChecks ?? []
      if (group.ownerSession) {
        const owner = await vibeSession({ targetRoot: group.ownerSession.root })
        const submitted = owner.yammy ? { ok: false, reason: 'yammy-isolated' }
          : await (await openIntegration(owner)).register({ tag: group.ownerSession.tag, verificationCommands: checks, agentChecks })
        ready = { commit, at: now(), verified: false, owner: { tag: group.ownerSession.tag, branch: group.ownerSession.branch }, checks, agentChecks }
        integration = { pending: true, reason: 'owning-session-working', coordination: submitted.ok ? 'registered' : submitted.reason }
      } else {
        integration = await finalize({ targetRoot: group.path, tag: groupTag(group), verify: checks, agentChecks, signal: options.signal, timeoutMs: timeout })
        if (integration.ok && integration.verified && integration.landed) {
          await requireClean(group.path)
          await git(group.path, ['merge', '--ff-only', '--quiet', integration.landed])
          verified = { commit: integration.landed, ...groupResults(integration.gate?.checks ?? []), at: now(), excluded: [...(board.excludedTasks ?? []), ...board.tasks.map((task) => task.id)] }
        }
        // The last merge took the others' work in first, so the group branch moved with it.
        ready = { commit: await head(group.path), at: now(), verified: Boolean(integration.ok && integration.verified), ...await mergedResult(group, integration), owner: { tag: group.integrationTag, branch: group.branch }, checks, agentChecks }
      }
      await transaction(context.root, (state) => {
        const entry = groupOf(state, group.id)
        if (entry.operation?.token !== token) fail('finish 소유권이 변경됐습니다.')
        entry.ready = ready
        entry.integration = { reason: integration.reason ?? 'landed', candidate: integration.gate?.candidate ?? integration.landed ?? null, verified: Boolean(integration.verified), scope: integration.scope ?? null, ...(ready.merged ? { merged: ready.merged } : {}),
          // A finish in the background answers nobody: what it was refused for and the way out stay here.
          ...(integration.conflicts?.length ? { conflicts: integration.conflicts } : {}), ...(integration.nextAction ? { nextAction: integration.nextAction } : {}) }
        if (verified) entry.verified = verified
        delete entry.finishFailure
      })
    } else {
      let verification
      try {
        verification = await verify(group.path, checks, commit, options.signal, timeout, { TIER: 'group', DIFF_BASE: group.baseCommit }, { runtime: context.root, heavy: true, injected })
      } catch (error) {
        await transaction(context.root, (state) => { groupOf(state, group.id).finishFailure = { commit, error: [error.message, ...(error.details ?? [])].join('\n').slice(-4000), at: now() } })
        throw error
      }
      const receipt = { commit, ...groupResults(verification), at: now(), excluded: [...(board.excludedTasks ?? []), ...board.tasks.map((task) => task.id)] }
      if (receipt.status === 'skipped') ready = { ...receipt, verified: false }
      else verified = receipt
      await transaction(context.root, (state) => {
        const entry = groupOf(state, group.id)
        if (entry.operation?.token !== token) fail('finish 소유권이 변경됐습니다.')
        if (verified) entry.verified = verified
        else { entry.ready = ready; delete entry.verified }
        delete entry.finishFailure
      })
    }
  } finally {
    await transaction(context.root, (state) => {
      const entry = groupOf(state, group.id)
      if (entry.operation?.token === token) delete entry.operation
    })
  }
  // The runner saves its own checkpoint on exit; a manual finish saves one now.
  if (options.runnerId) return { schemaVersion: 1, work: group.id, verified, ...(ready ? { ready, integration } : {}), snapshot: null }
  try { return { schemaVersion: 1, work: group.id, verified, ...(ready ? { ready, integration } : {}), snapshot: await syncWork(options) } } catch (error) {
    return { schemaVersion: 1, work: group.id, verified, ...(ready ? { ready, integration } : {}), snapshot: null, snapshotError: error.message }
  }
}

export async function workHistory(options) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(options.work ?? '') || options.work.length > 60) fail('이력을 조회할 작업 묶음 이름이 필요합니다.')
  if (options.task && !TASK_ID.test(options.task)) fail('이력을 조회할 태스크 ID는 T### 형식이어야 합니다.')
  const context = await repository(options)
  const state = await readRuntime(context.root)
  const group = Object.hasOwn(state.groups, options.work) ? state.groups[options.work] : null
  let history, snapshotAt = null
  if (group) history = (state.history ?? []).filter((entry) => entry.group === group.id)
  else {
    let snapshot
    try { snapshot = JSON.parse(await readFile(path.join(context.cwd, 'spec/work', `${options.work}.json`), 'utf8')) } catch (error) {
      fail('작업 묶음의 실행 기록 또는 저장된 이력을 찾을 수 없습니다.', [error.message])
    }
    if (snapshot?.schemaVersion !== 1 || snapshot.group?.id !== options.work || !Array.isArray(snapshot.history)) fail('저장된 작업 이력 형식이 올바르지 않습니다.')
    history = snapshot.history
    snapshotAt = snapshot.snapshotAt
  }
  return { schemaVersion: 1, work: options.work, scope: group ? 'runtime' : 'snapshot', snapshotAt, task: options.task ?? null,
    history: history.filter((entry) => !options.task || entry.taskId === options.task || entry.tasks?.includes(options.task)) }
}

const progressFile = (group) => `spec/work/${group.id}.json`

async function writeProgress(root, group, state, sourceCommit) {
  const board = scopedBoard(await readTaskBoard({ targetRoot: root }), group)
  if (!board.ok || board.warnings.length) fail('진행 기록을 저장할 태스크/STATE가 올바르지 않습니다.', [...board.errors, ...board.warnings])
  board.commit = sourceCommit
  const snapshot = progressSnapshot(state.groups[group.id], board, state)
  const file = progressFile(group)
  await mkdir(path.join(root, 'spec/work'), { recursive: true })
  await writeFile(path.join(root, file), `${JSON.stringify(snapshot, null, 2)}\n`)
  const stateFile = path.join(root, 'spec/STATE.md')
  await writeFile(stateFile, progressState(await readFile(stateFile, 'utf8'), snapshot, `work/${group.id}.json`))
  return file
}

// Export a checkpoint through an isolated candidate, just like task integration.
// Workers never write STATE, and a dirty planning checkout is never overwritten.
// mergeRemote: take in the group branch another device published first (takeUpstream).
export async function syncWork(options) {
  const context = await repository(options)
  const token = randomUUID()
  const group = await transaction(context.root, (state) => {
    const entry = groupOf(state, options.work)
    noOperation(entry)
    if (entry.runner) fail('runner 실행 중에는 수동 sync를 할 수 없습니다. 실행기가 종료 시 기록을 저장합니다.')
    if (Object.values(state.attempts).some((attempt) => attempt.group === entry.id && attempt.operation)) fail('태스크 명령이 실행 중입니다. 종료 후 sync하세요.')
    entry.operation = { token, kind: 'sync', ...creator(), startedAt: now() }
    return structuredClone(entry)
  })
  let candidate
  try {
    await assertWorkspace(context, group)
    await requireClean(group.path)
    const commit = await head(group.path)
    candidate = await destination(context, `${group.id}-sync-${token.slice(0, 8)}`)
    await transaction(context.root, (state) => {
      const entry = groupOf(state, group.id)
      if (entry.operation?.token !== token) fail('sync 소유권이 변경됐습니다.')
      Object.assign(entry.operation, { candidate, sourceCommit: commit })
    })
    await git(context.cwd, ['worktree', 'add', '--detach', candidate, commit])
    const remote = options.mergeRemote ? await upstreamOf(context.cwd, group, commit) : null
    if (remote && !remote.landed) fail(group.push ? `${remote.upstream}를 가져오지 못했습니다. 원격 연결과 브랜치를 확인하세요.` : '발행 브랜치(--push)가 없는 묶음이라 합칠 원격 브랜치가 없습니다.')
    if (remote?.ahead) await takeUpstream(candidate, context, group, remote, { resolveHere: true })
    const specBefore = await lintSpec({ targetRoot: candidate })
    const file = await writeProgress(candidate, group, await readRuntime(context.root), commit)
    const specWarnings = await specGate(candidate, specBefore, '진행 기록 후보의 spec 검증에 실패했습니다.')
    await git(candidate, ['add', '--', 'spec/STATE.md', file])
    await git(candidate, ['commit', '-m', `Save progress for ${group.id}`])
    const savedCommit = await head(candidate)
    await transaction(context.root, (state) => {
      const entry = groupOf(state, group.id)
      if (entry.operation?.token !== token) fail('sync 소유권이 변경됐습니다.')
      entry.operation.savedCommit = savedCommit
    })
    await assertWorkspace(context, group)
    await requireClean(group.path)
    if (await head(group.path) !== commit) fail('진행 기록 저장 중 상위 브랜치가 변경됐습니다. 다시 sync하세요.')
    await git(group.path, ['merge', '--ff-only', savedCommit])
    // The saved commit now lives on the group branch; only a failed sync keeps its candidate.
    const removed = await git(context.cwd, ['worktree', 'remove', candidate]).then(() => true, () => false)
    const pushed = await pushLanded(context, group, savedCommit)
    // A push that reached land now (an earlier one may have been refused) lands what was waiting.
    const coordination = pushed && !pushed.error ? await settleIntegrated(group, pushed) : null
    return { schemaVersion: 1, work: group.id, commit: savedCommit, file, ...(remote ? { merged: remote.ahead } : {}), candidate: removed ? null : candidate, ...(pushed ? { pushed } : {}), ...(specWarnings ? { specWarnings } : {}), ...(coordination ? { coordination } : {}) }
  } catch (error) {
    throw new SkillPackageError('진행 기록을 저장하지 못했습니다. 원본과 후보를 보존했습니다.', [candidate ?? '(후보 생성 전)', error.message, ...(error.details ?? [])])
  } finally {
    await transaction(context.root, (state) => {
      const entry = groupOf(state, group.id)
      if (entry.operation?.token === token) delete entry.operation
    })
  }
}

export async function unlockWork(options) {
  const context = await repository(options)
  return unlockRuntime(context.root, options.lockId)
}

// Shared protocol primitives; only public lifecycle APIs are re-exported by index.mjs.
export const workInternals = { repository, groupTag, groupOf, attemptOf, noOperation, notIntegrating, requireStopped, destination, requireClean, assertWorkspace, checkWorker, head, clean, now, creator, fail, verify, commands, tierChecks, approvalHolds, groupVerification, groupReadiness, groupResult, storedPolicy, pushLanded, briefFor, specGate, e2eGate }
