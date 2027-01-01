import { readFile, writeFile, mkdir, rename, rm, readdir, appendFile, open } from 'node:fs/promises'
import { openSync, writeFileSync, closeSync, readFileSync, unlinkSync, rmSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { conversationOfEnv, ENV, readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { git } from './workspace.mjs'
import { sections, tableRows, INBOX_LINE, TASK_ID } from './spec-format.mjs'
import { readGraded } from './inbox-level.mjs'
import { partsText } from './task-parts.mjs'

// `body(project)` is what the accounts route of the always-on server takes. The server resolves the registered project identity.
// A project session uses its project channel, where its token names the project (ARCH-18).
// A session of a conversation names it beside that body, so that the event counts for it.
async function announceAccounts(body, { root, env = process.env, lobby = false, call } = {}) {
  if (!lobby && !readEnv(env, ENV.mark)) return
  try {
    // A return to an older version can replace this copy under a run (WEB-9). Its files have the former names alone (WEB-59).
    const { CONTRACT, conversationOfEnv, projectId } = await import('./web-contract.mjs').catch(() => import('./hyper-contract.mjs'))
    const channel = !lobby && Boolean(readEnv(env, ENV.token))
    const send = call ?? (channel
      ? (await import('./web-project-channel.mjs').catch(() => import('./hyper-project-channel.mjs'))).callProject
      : (await import('./web-cli.mjs').catch(() => import('./hyper-cli.mjs'))).callLocal)
    const project = lobby ? null : channel ? undefined : projectId((await (await import('./project-registry.mjs')).projectPaths(root)).root)
    const conversation = conversationOfEnv(env)
    await send(CONTRACT[channel ? 'projectRoutes' : 'localRoutes'].accounts, { ...body(project), ...(conversation && { conversation }) }, { env, signal: AbortSignal.timeout(1000) })
  } catch { /* A stopped or unreachable server cannot interrupt the session. */ }
}

// Emit only for account-aware routes.
export async function announceAccountSwitch(from, to, options) {
  if (!from?.tool || from.tool !== to?.tool || (!from.account && !to.account)) return
  const before = from.account ?? 'default', after = to.account ?? 'default'
  if (before !== after) await announceAccounts(project => ({ tool: to.tool, from: before, to: after, project, pid: process.pid }), options)
}

// Every rejection is announced. The server decides which of them the owner has not been told about.
export const announceSignIn = ({ tool, account }, options) =>
  announceAccounts(project => ({ signIn: { tool, account: account ?? 'default', project } }), options)

// A session that ran to its end on an account. `startedAt` (ms) tells the server whether it began after a rejection.
export const announceSignedIn = ({ tool, account, startedAt }, options) =>
  announceAccounts(project => ({ signedIn: { tool, account: account ?? 'default', startedAt, project } }), options)

// The end of a run reaches the conversation that started it as a notice (ARCH-47). `file`: its record in the outbox.
// Only a project session has the channel, and its token names the project. A run in a folder of another project is not
// this conversation's.
export async function tellEnd(file, cwd, { env = process.env, call } = {}) {
  try {
    const { runId, finished, inbox, leftParked, checks, next } = await readJSON(file)
    const { CONTRACT, projectId } = await import('./web-contract.mjs')
    const own = readEnv(env, ENV.project)
    if (own && own !== projectId((await (await import('./project-registry.mjs')).projectPaths(cwd)).root)) return
    const send = call ?? (await import('./web-project-channel.mjs')).callProject
    await send(CONTRACT.projectRoutes.runs, { run: runId, conversation: conversationOfEnv(env), summary: { finished, inbox, leftParked, checks, next } }, { env, signal: AbortSignal.timeout(15000) })
  } catch { /* A stopped, unreachable or older server cannot fail the run. */ }
}

// In a process of its own: a server that takes no connection or gives no answer would hold the process of the run.
function launchTeller(file, cwd, env) {
  const script = `import { tellEnd } from ${JSON.stringify(import.meta.url)}; await tellEnd(...process.argv.slice(1))`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, file, cwd], { detached: true, stdio: 'ignore', env })
  child.once('error', () => {})
  child.unref()
}

export const processAlive = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}
// When this machine started, and whether that was after `at` (ISO or ms). Both come from the clock, so 5 seconds between
// them show nothing: a live run must never look cut.
export const machineStart = () => Date.now() - os.uptime() * 1000
const RESTART_TOLERANCE_MS = 5000
export const restartedSince = (at, bootedAt = machineStart()) => bootedAt - (typeof at === 'number' ? at : Date.parse(at)) > RESTART_TOLERANCE_MS
// The process that wrote a lock here is gone. After a restart of the machine its pid can belong to another process.
// An owner removes its own lock at any time, so a lock that went after it was read has no owner either.
const ownerGone = (file, { pid }, bootedAt) => {
  if (!processAlive(pid)) return true
  const held = statSync(file, { throwIfNoEntry: false })
  return !held || restartedSince(held.mtimeMs, bootedAt)
}
export async function readJSON(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
export async function atomicJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try { await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); await rename(temporary, file) }
  finally { await rm(temporary, { force: true }) }
}

// Short control transactions serialize stale-owner reclamation with acquisition.
// Synchronous creation+write avoids exposing an empty lock to another JS turn.
// `wait` (ms) is how long a busy lock is waited for.
export async function controlTransaction(lock, run, { wait = 2000 } = {}) {
  const guard = `${lock}.control`, arbiter = `${lock}.arbiter`
  await mkdir(path.dirname(lock), { recursive: true })
  let acquired = false
  for (let attempt = 0; attempt < wait / 20; attempt++) {
    let fd
    try {
      fd = openSync(arbiter, 'wx', 0o600)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      await new Promise((resolve) => setTimeout(resolve, 20))
      continue
    }
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() }))
      let owner = null
      try { owner = JSON.parse(readFileSync(guard, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (owner?.host === os.hostname() && ownerGone(guard, owner)) { rmSync(guard, { force: true }); owner = null }
      if (!owner) {
        const guardFD = openSync(guard, 'wx', 0o600)
        try { writeFileSync(guardFD, JSON.stringify({ pid: process.pid, host: os.hostname() })) } finally { closeSync(guardFD) }
        acquired = true
      }
    } finally { closeSync(fd); unlinkSync(arbiter) }
    if (acquired) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (!acquired) throw new SkillPackageError('loop control transaction is busy; preserve abandoned control records for inspection', [guard, arbiter])
  try { return await run() } finally { await rm(guard, { force: true }) }
}

export async function acquireLoop(lock, owner, { bootedAt } = {}) {
  return controlTransaction(lock, async () => {
    const previous = await readJSON(lock)
    if (previous && (previous.host !== os.hostname() || !ownerGone(lock, previous, bootedAt))) throw new SkillPackageError('이 checkout에서 vibe loop가 실행 중입니다.', [JSON.stringify(previous)])
    await atomicJSON(lock, owner)
    return previous
  })
}
export async function bindLoopDirectory(directory, root) {
  await controlTransaction(path.join(directory, 'tag'), async () => {
    const file = path.join(directory, 'binding.json')
    const binding = await readJSON(file), state = await readJSON(path.join(directory, 'loop.json'))
    const existing = binding?.cwd ?? state?.cwd
    if (existing && existing !== root) throw new SkillPackageError('이 tag는 다른 checkout 소유입니다.', [existing])
    await atomicJSON(file, { cwd: root })
  })
}
export async function releaseLoop(lock, runId) {
  await controlTransaction(lock, async () => { if ((await readJSON(lock))?.runId === runId) await rm(lock, { force: true }) })
}

// Events that reach the owner, by level: failure (something broke) · attention (a judgment waits) ·
// info (the run ended, nothing waits). `finished` carries its own level. No per-unit or heartbeat notice.
export const NOTIFY_LEVELS = { failed: 'failure', 'host-lost': 'failure', 'heartbeat-stale': 'failure', 'metadata-error': 'failure', 'supervisor-error': 'failure', 'needs-judgment': 'attention', 'integration-attention': 'attention', 'secret-leak': 'attention', finished: 'info' }
export const NOTIFY_CAP = 10
// What the owner does next after a stop reason that only a person can resolve (notice, result).
// needs-sketch: nothing runnable while untasked SSOT deltas, reviews or ideation remain.
// usage-limit: every allowed tool is at a usage limit past the work window (the run names tools and
// reset times in its own hint). needs-login: the tools left failed sign-in.
// gate-failed: the final gate failed and its repair is a queued task for a unit of the next run
// (gate-failed-again: the closing ended without a landing — the owner's now).
// No hint asks its reader to repair, merge or continue anything itself: work belongs to a unit session.
export const LOOP_HINTS = { 'needs-sketch': '/gusta sketch로 태스크까지 만든 뒤 다시 실행하세요',
  'usage-limit': 'AI 도구 사용량 한도 — 리셋 시각 뒤 다시 실행하세요', 'needs-login': 'agents의 도구에 로그인한 뒤(gusta agents로 확인) 다시 실행하세요',
  'secret-leak': '단위가 secret 값을 저장소에 썼습니다 — 그 작업은 이 기기의 로컬 ref로 떼어 두었고 아무것도 내보내지 않았습니다. 실행 기록 loop.json의 secretLeaks를 확인하세요',
  'integration-waiting': '공동 반영이 끝나지 않았습니다 — 실행 요약의 next와 checks, vibe integration pending의 명령을 확인하세요',
  'external-wait': '세션 밖에서 도는 작업을 기다리는 태스크가 남았습니다 — 끝난 뒤 다시 실행하면 완료 조건을 확인해 이어서 합니다',
  'held-by-others': '다른 세션이 쥔 태스크나 파일이 풀리지 않아 끝났습니다 — 실행 요약의 next에 있는 태스크와 세션을 확인하고, 그 세션이 끝난 뒤 다시 실행하세요',
  'claim-unpublished': '원격이 조정 브랜치 push를 받지 않아 단위를 시작하지 않았습니다 — 실행 요약의 next에 있는 원인을 고친 뒤 다시 실행하세요',
  design: '이 checkout에 디자인이 열려 있어 실행을 멈췄습니다 — /gusta design-mode로 디자인을 마친 뒤 다시 실행하세요',
  'session-moved': '다른 기기가 같은 tag의 작업을 이어 갔습니다 — 이 기기가 커밋한 작업은 작업 브랜치로 올렸고 제출하지 않았습니다. 어느 기기에서 이어 갈지 사용자에게 확인하세요',
  'gate-failed': '최종 관문이 실패해 수리 태스크를 큐에 넣었습니다 — continuation.kind가 run이면 continuation.command로 새 단위 세션에 맡기세요',
  'gate-failed-again': '최종 관문이 실패한 채 마감이 반영 없이 끝났습니다 — 실행 요약의 checks에 있는 실패 명령·로그를 사용자에게 보고하세요',
  'land-conflict': '그사이 land에 반영된 변경과 충돌했고, 호스트가 띄운 병합 단위 세션 한 번으로 풀리지 않았습니다 — landConflict의 충돌 파일을 사용자에게 보고하세요' }
export const loopHint = (reason) => LOOP_HINTS[reason] ?? null

// A word of a command line its reader pastes: quoted only where a shell would split or expand it.
const shellWord = (value) => /^[\w@%+=:,./-]+$/.test(String(value)) ? String(value) : `'${String(value).replaceAll("'", "'\\''")}'`
// The loop line that repeats a run's own choices — never a control action, --dry-run or --detach.
// The stop receipt's rerun and the dry-run's launch are this line. overrides replaces a choice
// (undefined drops it). The words after `vibe` follow the CLI's option names.
const LOOP_VALUES = ['provider', 'model', 'effort', 'maxUnits', 'maxHours', 'deadline', 'finalReserveHours', 'batchSize', 'permissionMode', 'adapter', 'probe', 'probeTimeoutMs', 'timeoutMs', 'tasks', 'remote', 'notifyCommand', 'requestFile', 'review', 'reviewerProvider', 'reviewerModel', 'reviewerEffort']
export function loopCommand(options = {}, overrides = {}) {
  const chosen = { ...options, ...overrides }, flag = (key) => `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`
  const words = ['vibe', 'loop', '--tag', chosen.tag, '--json']
  if (chosen.targetRoot) words.push('--target', chosen.targetRoot)
  for (const key of LOOP_VALUES) {
    const value = Array.isArray(chosen[key]) ? chosen[key].join(',') : chosen[key]
    if (value !== undefined && value !== null && value !== '') words.push(flag(key), value)
  }
  for (const key of ['allowTool', 'verify']) for (const value of chosen[key] ?? []) words.push(flag(key), value)
  if (typeof chosen.pushEachUnit === 'boolean') words.push(chosen.pushEachUnit ? '--push-each-unit' : '--no-push-each-unit')
  return words.map(shellWord).join(' ')
}
// How a conversation runs a loop line and learns its end, whatever its harness.
export const LAUNCH_WAIT = 'Run the command with a background tool that notifies on exit if the harness has one, otherwise as one blocking call (never sleep-and-poll).'

// Boundary reasons a run can end on with its objective met; any other stop left something undone.
export const CLEAN_ENDS = ['no-work', 'scope-done', 'final-window', 'max-units']
const listed = (items = []) => `${items.slice(0, 8).join(' ')}${items.length > 8 ? ` (+${items.length - 8})` : ''}`
// What the host cannot vouch for when a run ends, as `term` or `term: detail`; none means the
// objective is complete. Conservative: a fact the host could not read (null, missing) counts against it.
// facts: running · ended (the reason the unit loop stopped on, before the close) · closed (the close
// ran to its end) · error · operationalErrors (count) · tasksLeft (IDs in scope still in STATE) ·
// untasked (SSOT deltas, reviews or ideation without a task) · unsettled (units whose last word on
// their task is not a clean completion) · gate ({ failedCommit, pendingRepairTasks }) · integration
// (the shared gate's result, null when nothing was submitted) · specErrors (count) · ci (last CI
// result) · externalWaits · secretLeak · agentChecks (required acceptance not passed) · reviews
// (parked findings, and those without a verdict).
const mergedOnly = (landing) => Boolean(landing?.ok && landing.merged && !landing.landed && !landing.waiting && !landing.pending)
export function objectiveBlockers(facts = {}) {
  const blockers = [], add = (term, detail) => blockers.push(detail ? `${term}: ${detail}` : term)
  if (facts.running) add('running')
  const unknown = ['running', 'error', 'operationalErrors', 'unsettled', 'gate', 'integration', 'ci', 'externalWaits', 'secretLeak', 'agentChecks', 'reviews'].filter((key) => facts[key] === undefined)
  if (unknown.length) add('unknown', listed(unknown))
  if (!CLEAN_ENDS.includes(facts.ended)) add('ended', facts.ended ?? 'unknown')
  if (facts.closed !== true) add('not-closed')
  if (facts.error) add('error', String(facts.error).replace(/\s+/g, ' ').slice(0, 200))
  if (facts.operationalErrors) add('operational-errors', String(facts.operationalErrors))
  if (!Array.isArray(facts.tasksLeft)) add('tasks-unknown')
  else if (facts.tasksLeft.length) add('tasks-left', listed(facts.tasksLeft))
  if (facts.untasked !== false) add(facts.untasked ? 'untasked' : 'untasked-unknown')
  if (facts.unsettled?.length) add('units', listed(facts.unsettled))
  if (facts.parked?.length) add('parked', listed(facts.parked))
  if (facts.gate === null) add('gate-unknown')
  else if (facts.gate?.failedCommit || facts.gate?.pendingRepairTasks?.length) add('gate', facts.gate.pendingRepairTasks?.length ? `repair ${listed(facts.gate.pendingRepairTasks)}` : `failed on ${String(facts.gate.failedCommit).slice(0, 12)}`)
  const landing = facts.integration
  // Merged and not last: the session that ends last lands it, and nothing is left for this one.
  if (landing && !mergedOnly(landing) && (landing.ok !== true || landing.waiting || landing.pending || landing.verified === false || !landing.landed)) add('integration', landing.reason ?? 'not verified')
  if (!Number.isSafeInteger(facts.specErrors)) add('spec-unknown')
  else if (facts.specErrors) add('spec', `${facts.specErrors} error(s)`)
  if (facts.ci && (facts.ci.ok !== true || !['success', 'neutral', 'skipped'].includes(facts.ci.outcome))) add('ci', facts.ci.outcome ?? 'failed')
  if (facts.externalWaits?.length) add('external-wait', listed(facts.externalWaits))
  if (facts.secretLeak) add('secret-leak')
  if (facts.agentChecks === null) add('agent-checks-unknown')
  else if (facts.agentChecks?.length) add('agent-checks', listed(facts.agentChecks))
  if (facts.reviews?.length) add('reviews', listed(facts.reviews))
  return blockers
}

// The stop receipt's continuation: what the conversation that launched the run does with its end.
// kind done — the objective is complete: report it. kind run — run `command` (a fresh unit or a
// host retry does the rest). kind user — report to the user; `next` names the owner's action.
// No `next` asks its reader to repair, merge or continue the work itself.
// facts (beyond objectiveBlockers' blocking): reason · stopReason · error · remainingMs ·
// remainingUnits · roomMs (work window left for one more unit) · deadline · pendingRepairTasks
// (reported) · rerunTasks (queued work a fresh unit can take now) · command (the rerun line) ·
// waitCommand (a running host's wait line) · limit ({ resetAt, now, latestStart }) · integration · gateRepair
// ({ again }) · landConflict · heldByOthers (sessionHolds) ·
// unpublished · unreleased (what the remote lacks or still has of the session) · tasksLeft · openReviews
// (tasks whose review gave no verdict) · reviewAgain (another run can review them now) · signal (the name of the one that
// ended the run) · restarted (the host vanished in a restart of the machine) · latestStart (when a unit can start last).
const HARD_STOPS = ['max-hours', 'max-units', 'stop-file', 'signal', 'stop-after-unit', 'cancelled']
const said = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240)
// What other sessions keep from this run, from the `held` and `remaining` of a status: { task, owner, reason, lane?, file? },
// `dep` when the task waits for that prerequisite, with the holder of the prerequisite. within: the tasks of the run. parked:
// the IDs that wait for the owner or for outside work. A run without a scope leaves the tasks themselves to their holder
// (ARCH-27) and waits only for files and prerequisites. A task that needs anything else too is not in the list.
export const HELD_BY_SESSION = ['claimed', 'reserved', 'unlanded']
export function sessionHolds({ held = [], remaining = [] }, { within = () => true, parked = new Set(), scoped = false } = {}) {
  const holds = new Map(held.map((entry) => [entry.id, entry])), rows = new Map(remaining.map((row) => [row.id, row]))
  const find = (id, path = []) => {
    const own = holds.get(id)
    if (own) return own.reason === 'landed' ? null : { owner: own.tag, reason: own.reason, ...(own.lane ? { lane: own.lane } : {}), ...(own.file ? { file: own.file } : {}) }
    if (parked.has(id) || path.includes(id) || rows.get(id)?.st?.startsWith('blocked')) return null
    const deps = String(rows.get(id)?.dep ?? '').split(/[\s,]+/).filter((dep) => rows.has(dep)).map((dep) => ({ dep, hold: find(dep, [...path, id]) }))
    return deps.length && deps.every(({ hold }) => hold) ? { ...deps[0].hold, dep: deps[0].hold.dep ?? deps[0].dep } : null
  }
  return remaining.filter(({ id }) => within(id) && (scoped || !HELD_BY_SESSION.includes(holds.get(id)?.reason)))
    .map(({ id }) => ({ task: id, hold: find(id) })).filter(({ hold }) => hold).map(({ task, hold }) => ({ task, ...hold }))
}
const HOLD_WORDS = { claimed: 'is working on it', reserved: 'reserved it', unlanded: 'finished it and it has not landed' }
const holdText = ({ task, owner, reason, lane, file, dep }) => `${task}${dep ? ` needs ${dep}:` : ':'} session ${owner ?? '(unknown)'} ${reason === 'files' ? `holds ${file ?? 'its files'}` : `${HOLD_WORDS[reason] ?? 'holds it'}${lane ? ` (lane ${lane})` : ''}`}`
const unreleasedText = ({ tag, lanes, tasks, reason, error, command }) => `. The remote still shows session ${tag}${lanes.length || tasks.length ? ` holding ${[...lanes.map((lane) => `lane ${lane}`), ...tasks].join(' ')}` : ''}, because it did not take the end of the session (${reason}${error ? `: ${said(error)}` : ''}): once it answers, ${command} ends it there`
const STOPPED = {
  'stop-file': () => 'the run was stopped on request (--stop): the owner decides when to resume the remaining work',
  'stop-after-unit': () => 'the run stopped after its unit on request (--stop-after-unit): the summary of the run names what finished',
  signal: () => 'the host was interrupted by a signal before it finished. The owner can restart with background exit notification',
  cancelled: () => 'the run was cancelled: the remaining work is preserved',
  'max-hours': () => 'the run reached its deadline: the owner decides the next time budget',
  'operational-error': () => 'the host could not keep its own records (heartbeat, supervisor or metadata) and stopped: operationalErrors names the write that failed, and vibe loop --recover-metadata releases the session and repairs records only',
  'host-lost': () => 'the host process ended without closing the run: vibe loop --recover-metadata closes its record and puts the committed work on the remote, and the owner checks the session branch before restarting',
  'session-moved': () => 'another device went on with the session while this host ran (the record on the remote is not this host\'s): the owner decides where it continues, and a new run of the tag on this device merges that copy first',
  'needs-sketch': () => 'nothing runnable is left while untasked SSOT changes, reviews or ideation remain: the owner plans them into tasks with /gusta sketch',
  'needs-login': () => 'the AI tools left failed sign-in: the owner signs in (gusta agents shows which) and then asks for the run again',
  design: () => 'the owner must finish the open design with /gusta design-mode before the next unit',
  'parked-only': () => 'every task left waits for the owner\'s decision in the inbox: the owner resolves those lines (vibe inbox) and then asks for the run again',
  'scope-blocked': (facts) => `the tasks left in scope cannot start (${listed(facts.tasksLeft ?? []) || 'vibe status lists them'}): a parked task or an unfinished prerequisite holds them, and the owner decides how to free them`,
  'held-by-others': (facts) => `other sessions hold what is left of this run: ${(facts.heldByOthers ?? []).map(holdText).join('; ') || 'vibe status lists it under held'}. The owner asks for the run again when those sessions have finished or released it`,
  'claim-unpublished': ({ unpublished }) => `the remote did not take the coordination branch (${unpublished?.reason ?? 'unknown'}${unpublished?.error ? `: ${said(unpublished.error)}` : ''}), so other devices could not see what this run holds and no further unit started. The owner restores the push of that branch, or turns coord-push off when one device alone works here, and then asks for the run again`,
  'external-wait': () => 'work started outside the session is still running and its tasks wait on it: when it ends the owner asks for the run again, and the host checks the completion command before any unit',
  'land-conflict': (facts) => `changes that landed meanwhile conflict with the session branch (${listed(facts.landConflict?.conflicts ?? []) || 'landConflict lists the files'}) and one merge unit did not resolve them. The owner decides how to combine the changes`,
  'secret-leak': () => 'a unit wrote a secret value into the repository: the owner must check the secret leak record and the affected credentials',
  'session-failures': (facts) => `two units in a row failed${facts.error ? ` (${said(facts.error)})` : ''}: the owner reviews the logs in the loop directory`,
  'no-progress': () => 'two units in a row changed nothing: the owner checks scope and access before restarting',
  'explore-no-time': () => 'the explore task that is next needs its whole timebox and the work window left is shorter: the owner gives it a longer run',
  'spec-repair-unavailable': () => 'a spec repair that another session holds blocks the queue and this run may not take it: the owner lets that session finish or releases it' }
const LANDING = {
  'waiting-agent': (landing) => `the landing waits on required acceptance nobody has observed on candidate ${landing.gate?.candidate ?? '-'}: vibe integration pending lists the checks and the owner's commands`,
  'land-unset': () => 'SETTINGS land is unset, so the work stays on the session branch and nothing landed: the owner sets the branch strategy with /gusta init',
  'waiting-publication': () => 'the candidate is verified and waits for a publication this run may not make: the owner pushes it or allows the push',
  'release-entries-failed': (landing) => `the candidate is verified but its waiting release entries could not be written${landing.error ? ` (${said(landing.error)})` : ''}, so nothing landed: once the cause is fixed, vibe integration finish lands it without repeating the checks`,
  'session-head-unpublished': () => 'the work branch is not on the remote. Keep the session checkout, check remote access and retry integration ready from that checkout',
  'remote-unreachable': (landing) => `the remote did not answer, so the finished work is not merged or not landed. It is on the session branch ${landing.branch ?? '-'} of this device: when the remote answers, run vibe integration finish in that worktree`,
  conflict: (landing) => `the last merge conflicts with ${landing.from ?? 'the integration branch'} (${listed(landing.conflicts ?? [])}): the work is on the session branch, and the owner has it merged there before vibe integration finish`,
  'waiting-pr': (landing) => `the candidate is verified and waits for its pull request to merge${landing.pr ? ` (${landing.pr})` : ''}: the owner merges it`,
  'integration-failed': (landing, facts) => `the final gate failed${facts.gateRepair?.again ? ' and the closing ended without a landing' : ''} on candidate ${landing.gate?.candidate ?? '-'}${landing.failure?.summary ? ` (${said(landing.failure.summary)})` : ''}: the summary of the run names the failed commands and logs under checks` }
export function loopContinuation(facts = {}) {
  const { reason = null, running = false, remainingMs = 0, remainingUnits = 0, deadline = null, pendingRepairTasks = [], rerunTasks = [], blocking = [] } = facts
  const stop = facts.stopReason ?? reason, roomMs = facts.roomMs ?? remainingMs
  // Told to terminate, or gone in a restart of the machine: nobody decided to end the run (ARCH-56). SIGINT is the owner's.
  const cut = Boolean(facts.restarted) || (stop === 'signal' && facts.signal === 'SIGTERM')
  const hardStop = remainingMs === 0 || remainingUnits === 0 || (HARD_STOPS.includes(stop) && !cut)
  const answer = (kind, next, command = null) => ({ objectiveComplete: kind === 'done', recoverable: !hardStop, hardStop, reason, remainingMs, remainingUnits, deadline, pendingRepairTasks,
    kind, next: facts.unreleased ? `${next}${unreleasedText(facts.unreleased)}` : next, ...(kind === 'run' ? { command } : {}), ...(kind !== 'done' && blocking.length ? { blocking } : {}) })
  const user = (text) => answer('user', `report to the user: ${text}`)
  const run = (text, command = facts.command) => command ? answer('run', text, command) : user(`${text} — no command could be built, so the owner starts the run again`)
  if (running) return run(LAUNCH_WAIT, facts.waitCommand ?? null)

  const room = !hardStop && remainingUnits > 0 && roomMs > 0
  // A finished task without a verdict leaves a parked line, so a run with nothing else to do can end on parked-only.
  if (facts.openReviews?.length && !facts.secretLeak && !rerunTasks.length && [...CLEAN_ENDS, 'parked-only'].includes(reason) && (stop === reason || CLEAN_ENDS.includes(stop))) {
    const unread = `no review of ${listed(facts.openReviews)} gave a verdict, so nothing of the session merges`
    if (room && facts.reviewAgain) return run(`run the command and wait: ${unread}, and the next run reviews first`)
    return user(`${unread}: the owner starts another run with --review, which reviews first, or resolves the parked inbox line (vibe inbox) to merge without a review`)
  }
  if (cut && room && !facts.secretLeak) {
    const goesOn = run('run the command and wait: a restart of the machine or a termination signal cut the run, no work failed, and the run goes on where it stopped')
    return goesOn.kind === 'run' && facts.latestStart ? { ...goesOn, until: facts.latestStart } : goesOn
  }
  // A stop someone asked for, then a reason only the owner moves on from, come before any rerun.
  for (const why of [stop, reason, facts.secretLeak ? 'secret-leak' : null]) if (Object.hasOwn(STOPPED, why)) return user(STOPPED[why](facts))
  if (CLEAN_ENDS.includes(reason) && facts.blocking?.length === 0 && !rerunTasks.length && !pendingRepairTasks.length) return answer('done', `none: the requested scope is complete — report the result to the user${mergedOnly(facts.integration) ? `. Not on land yet: ${said(facts.integration.nextAction)}` : ''}`)
  if (reason === 'usage-limit') {
    const reset = facts.limit?.resetAt ? Date.parse(facts.limit.resetAt) : NaN
    if (Number.isFinite(reset) && reset <= (facts.limit.now ?? Date.now()) && room) return run('run the command and wait: the usage limits have reset, so the host can start units again')
    const until = Date.parse(facts.limit?.latestStart ?? '')
    return { ...user(`every available AI tool is at a usage limit${Number.isFinite(reset) ? ` until ${new Date(reset).toISOString()}` : ''}. The owner can request a new run after the reset`),
      ...(facts.command && room && reset < until ? { after: { at: new Date(reset).toISOString(), until: new Date(until).toISOString(), command: facts.command } } : {}) }
  }
  if (reason === 'gate-failed' && facts.gateRepair?.again) return user(LANDING['integration-failed'](facts.integration ?? {}, facts))
  if (rerunTasks.length) {
    if (room) return run(`run the command and wait: the host starts a fresh unit for the queued repair ${listed(rerunTasks)} and re-checks at its close`)
    return user(`the repair ${listed(rerunTasks)} is queued as a task, but the run's ${remainingUnits > 0 ? 'deadline' : 'unit budget'} leaves no room for its unit: the owner gives a new budget and the next run takes it first`)
  }
  if (reason === 'gate-failed') return user(LANDING['integration-failed'](facts.integration ?? {}, facts))
  if (reason === 'integration-waiting') {
    const landing = facts.integration ?? {}
    return user(LANDING[landing.reason]?.(landing, facts) ?? `the landing did not finish (${landing.reason ?? 'unknown'}): ${landing.nextAction ?? landing.error ? said(landing.nextAction ?? landing.error) : 'the owner checks vibe status for details'}`)
  }
  if (reason === 'failed') return user(`the run failed${facts.error ? ` (${said(facts.error)})` : ''}: the owner checks the loop logs before restarting`)
  if (CLEAN_ENDS.includes(reason)) return user(`the run ended (${reason}) with its objective not complete — ${blocking.join(', ') || 'missing completion evidence'}. The owner reviews these items before the next run`)
  return user(`the run stopped (${reason ?? 'unknown'}) with its objective not complete — ${blocking.join(', ') || 'unknown cause'}`)
}
// A receipt written before a condition it names had passed, read later (--status): a usage limit
// whose reset has passed, with room left before the run's deadline, becomes its rerun. The rerun of a run that was cut
// goes back to the owner once no unit fits any more: the machine can have stayed off that long. A receipt without that
// time (an earlier version wrote none) goes back at its deadline, which its command names.
export function dueContinuation(continuation, now = Date.now()) {
  if (continuation?.kind === 'run') {
    if (!(Date.parse(continuation.until ?? continuation.deadline) <= now)) return continuation
    const { until, command, ...rest } = continuation, remainingMs = Math.max(0, Date.parse(rest.deadline) - now) || 0
    return { ...rest, kind: 'user', remainingMs, hardStop: remainingMs === 0, recoverable: remainingMs > 0, next: `report to the user: ${STOPPED[rest.reason in STOPPED ? rest.reason : 'signal']()}` }
  }
  const due = continuation?.after
  if (continuation?.kind !== 'user' || !due?.command || !(Date.parse(due.at) <= now) || !(Date.parse(due.until) > now)) return continuation
  const { after, ...rest } = continuation
  return { ...rest, kind: 'run', remainingMs: Math.max(0, Date.parse(rest.deadline) - now), next: 'run the command and wait: the usage limits have reset, so the host can start units again', command: due.command }
}
// A host that died wrote no receipt of its own: the supervisor (or a metadata recovery) leaves this one. restarted: it
// died in a restart of the machine, and the record holds the command that goes on and until when a unit can start.
export const lostContinuation = (state = {}, { restarted = false } = {}) => loopContinuation({ reason: 'host-lost', restarted, command: state.rerun?.command ?? null,
  latestStart: state.rerun?.until ?? null, roomMs: (Date.parse(state.rerun?.until ?? '') || 0) - Date.now(), remainingMs: Math.max(0, Date.parse(state.deadline ?? '') - Date.now()) || 0,
  remainingUnits: Math.max(0, (state.limits?.maxUnits ?? 0) - (state.units ?? 0)), deadline: state.deadline ?? null, pendingRepairTasks: state.continuation?.pendingRepairTasks ?? [], blocking: ['ended: host-lost', 'not-closed'] })

// A hook is a bridge candidate, not proof that a person (or the parent chat) received anything.
export const notificationCapability = (directory, command) => ({ transport: command ? 'command' : 'local-file', hookConfigured: Boolean(command),
  userDelivery: command ? 'unconfirmed' : 'unavailable', externalDelivered: false,
  directory: path.join(directory, 'notifications'), terminalEvent: path.join(directory, 'terminal-event.json') })

export function loopDeadline(value) {
  if (typeof value !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) throw new SkillPackageError('--deadline에는 시간대가 포함된 ISO 날짜·시간이 필요합니다.')
  return Date.parse(value)
}

export function requestedLoopConfig(options) {
  const requested = {}
  if (options.pushEachUnit !== undefined) {
    if (typeof options.pushEachUnit !== 'boolean') throw new SkillPackageError('push-each-unit은 boolean이어야 합니다.')
    requested.pushEachUnit = options.pushEachUnit
  }
  if (options.deadline !== undefined) requested.deadline = new Date(loopDeadline(options.deadline)).toISOString()
  if (options.finalReserveHours !== undefined) {
    const hours = Number(options.finalReserveHours)
    if (!Number.isFinite(hours) || hours < 0) throw new SkillPackageError('final-reserve-hours: 0 이상의 값이 필요합니다.')
    requested.finalReserveHours = hours
  }
  if (!Object.keys(requested).length) throw new SkillPackageError('--configure에는 --deadline, --final-reserve-hours 또는 --[no-]push-each-unit이 필요합니다.')
  return requested
}

// What a unit left for the owner to judge, from before/after views `{ inbox, state }`: inbox is the
// owner's inbox lines (the coordination branch's, merged with the section a STATE that has not
// moved it still carries), state the STATE text. Items are the decided/parked lines it added, the
// open decisions ([?] count per SSOT row of STATE) it added, and a task it reported parked without
// an inbox line. With an empty `before` it is everything awaiting judgment now.
// foreign: task IDs another session owns; a line about those only came from that session meanwhile.
export function judgmentItems(before = {}, after = {}, result = null, { foreign = new Set() } = {}) {
  const inbox = (view) => (view?.inbox ?? []).map((line) => line.trim().match(INBOX_LINE)).filter((entry) => entry && !['suggest', 'waiting'].includes(entry[2]))
  const seen = new Set(inbox(before).map(([line]) => line))
  const others = (refs) => refs.some((ref) => TASK_ID.test(ref)) && refs.filter((ref) => TASK_ID.test(ref)).every((ref) => foreign.has(ref))
  const items = inbox(after).filter(([line, , , refs]) => !seen.has(line) && !others(refs.split(/\s+/)))
    // A short notice says what the line is about: the detail of a line that has one.
    .map(([, , kind, refs, stored]) => ({ kind, refs: refs.split(/\s+/), text: readGraded(stored).detail ?? stored }))
    .map(({ text, ...item }) => ({ ...item, text: text.length > 80 ? `${text.slice(0, 79)}…` : text }))
  const open = (view) => new Map(tableRows(sections(view?.state ?? '').get('ssot')).map(([id, , , , count]) => [id, Number(count) || 0]))
  const was = open(before)
  for (const [id, count] of open(after)) if (count > (was.get(id) ?? 0)) items.push({ kind: 'open', refs: [id], count: count - (was.get(id) ?? 0) })
  const id = result?.outcome === 'parked' && result.id && result.id !== '-' ? result.id : null
  if (id && !items.some((item) => item.kind === 'parked' && item.refs.includes(id))) items.push({ kind: 'parked', refs: [id] })
  return items
}
// Tasks another session owns: its claim in STATE (doing@<date>.<tag>), its live row on the
// coordination branch, or its finished copy waiting to land.
export function foreignTasks(stateText, coordination = {}, tag) {
  const owned = new Set()
  for (const row of tableRows(sections(stateText ?? '').get('tasks'))) {
    const claim = String(row[4] ?? '').match(/^doing@\d{6}\.([A-Za-z0-9]{2,8})$/)
    if (claim && claim[1] !== tag) owned.add(row[0])
  }
  for (const row of coordination.active ?? []) if (row.tag !== tag && TASK_ID.test(row.doing ?? '')) owned.add(row.doing)
  for (const entry of coordination.unlanded ?? []) if (entry.tag !== tag && TASK_ID.test(entry.id ?? '')) owned.add(entry.id)
  return owned
}
const capped = (items) => ({ count: items.length, items: items.slice(0, NOTIFY_CAP), more: Math.max(0, items.length - NOTIFY_CAP) })

// A unit's outcome in words, as the run record holds it for its readers.
export const unitOutcome = (entry) => entry.limit ? `ended by a limit (${entry.limit})` : entry.signal && !entry.stopped ? `ended by ${entry.signal}` : entry.specGate?.ok === false ? 'rejected by spec gate' : entry.checkGate?.held ? 'held by a failed task check' : entry.result?.outcome
  ?? (['unit-timeout', 'output-limit'].includes(entry.stopped) ? `cut (${entry.stopped})` : entry.stopped ? `cancelled (${entry.stopped})` : 'failed')
// A check's result in words: a timeout-only failure is not an assertion failure, and a pass that needed
// the second run says so.
const flakyNote = (flaky) => `flaky: ${flaky.reduce((sum, entry) => sum + (entry.failedTests?.length ?? 0), 0) || 'some'} timed-out test(s) passed when run again alone, first log ${flaky[0].log ?? '-'}`
export const checkOutcome = (entry) => entry.status === 'not-run' ? `not run (${entry.reason ?? (entry.cancelled ? 'cancelled' : entry.timedOut ? 'deadline' : 'no receipt')})`
  : entry.cancelled ? 'cancelled' : entry.status === 'skipped' ? `skipped (${entry.reason})` : entry.ok ? entry.flaky?.length ? `pass (${flakyNote(entry.flaky)})` : 'pass'
  : entry.timedOut ? 'fail (the command reached its time budget)' : entry.failure === 'timeout' ? `fail (test timeouts only${entry.reran ? ', again when run alone' : ''}; no assertion failed)` : entry.failure === 'assertion' ? 'fail (assertion or error)' : 'fail'

// The inbox lines the session of `tag` wrote since `from` ({ branch, commit }): each `vibe inbox add --tag` is one
// commit of the coordination branch that names the tag. null: unknown (no start on record, unreadable branch).
export async function inboxAdded(root, from, tag) {
  if (!root || !from?.branch) return null
  const ref = `refs/heads/${from.branch}`
  try {
    if (await git(root, ['show-ref', '--verify', '--quiet', ref], [1]) === null) return []
    const log = await git(root, ['log', '-p', '--root', '--no-merges', '--reverse', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--format=%x00%s', from.commit ? `${from.commit}..${ref}` : ref, '--'])
    const lines = log.split('\0').slice(1).map((event) => event.split('\n')).filter(([subject]) => new RegExp(`^gusta ${tag}: inbox (?:decided|parked|suggest|waiting|line)$`).test(subject))
      .flatMap((event) => event.filter((line) => line.startsWith('+- ')).map((line) => line.slice(1).trim()).filter((line) => INBOX_LINE.test(line)))
    return [...new Set(lines)]
  } catch { return null }
}
export const codeChanged = async (root, from, to) => (await git(root, ['diff', '--name-only', from, to])).trim().split('\n').filter(Boolean).some((file) => !/^(spec\/|docs\/)|\.md$/i.test(file))

// The last candidate can lack receipts entirely when a stop precedes verification.
async function missingBatchChecks(state) {
  const { cwd: root, batchBase, integration, gate, batchVerify } = state
  if (!root || !batchBase || integration?.landed || integration?.contained) return []
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
  if (gate?.verifiedCommit === head || !await codeChanged(root, batchBase, head)) return []
  const shared = integration?.gate
  const included = shared?.candidate && await git(root, ['merge-base', '--is-ancestor', head, shared.candidate], [1, 128]) !== null
  const receipts = included ? [...(shared.checks ?? []), ...(shared.notRun ?? [])]
    : (state.batches ?? []).filter((entry) => entry.candidate === head)
  const recorded = new Set(receipts.flatMap((entry) => [entry.command, ...(entry.checks ?? []).map((check) => check.command)]))
  const commands = new Set([...(batchVerify ?? []), ...(state.sharedBatch ? state.verify?.batch ?? [] : [])])
  const reason = state.stopReason ?? integration?.reason ?? state.reason ?? 'verification did not start'
  return [...commands].filter((command) => !recorded.has(command)).map((command) => ({ command, reason }))
}

// What finishedSummary reads beside the run record: the inbox, STATE at both ends and the candidate.
export async function runWaiting(state, inbox) {
  const root = state.cwd, head = state.startedFrom?.head
  return { inbox, added: await inboxAdded(root, state.startedFrom?.coordination, state.tag),
    state: root ? await readFile(path.join(root, 'spec/STATE.md'), 'utf8').catch(() => '') : '',
    before: { state: root && head ? await git(root, ['show', `${head}:spec/STATE.md`]).catch(() => '') : '' },
    missingBatch: await missingBatchChecks(state).catch(() => []) }
}

// The checks of a run that did not run or did not pass, one line each: the gate's commands, the CI result, the
// acceptance nobody observed as passed, a review that could not run, and what a task check left to say.
function openChecks(state, missingBatch = []) {
  const lines = [], last = new Map(), oneLine = (text) => String(text).replace(/\s+/g, ' ').trim()
  for (const entry of state.batches ?? []) if (entry.command) last.set(entry.command, entry)
  for (const entry of last.values()) {
    if (!entry.ok) lines.push(entry.errors ? `${entry.command}: fail (${entry.errorCount} errors; first: ${entry.errors[0]})` : `${entry.command}: ${checkOutcome(entry)} (log ${entry.log ?? '-'})`)
    for (const check of entry.skipped ?? []) lines.push(`${check.command}: not run (${check.reason})`)
  }
  const gate = state.integration?.gate
  for (const entry of (gate?.checks ?? []).filter((check) => !check.ok)) {
    const failed = (entry.checks ?? []).filter((check) => !check.ok)
    for (const check of failed.length ? failed : [entry]) lines.push(`final gate ${check.command ?? check.id ?? 'check'}: ${checkOutcome(check)} (log ${check.log ?? '-'}${check.error ? `; ${oneLine(check.error).slice(0, 200)}` : ''})`)
  }
  for (const check of [...(gate?.notRun ?? []), ...missingBatch]) lines.push(`final gate ${check.command}: not run (${check.reason})`)
  const ci = (state.batches ?? []).filter((entry) => entry.ci).map((entry) => entry.ci)
  const ciLine = (entry) => `CI ${entry.commit ?? '-'}: ${entry.outcome}${entry.reason ? ` (${entry.reason})` : ''} ${entry.runUrl ?? entry.checkUrl ?? ''}`.trim()
  for (const entry of ci) if (!['success', 'neutral', 'skipped'].includes(entry.outcome)) lines.push(`${ciLine(entry)}${entry.hint ? ` — ${entry.hint}` : ''}`)
  // The gate's word on a check is later than its unit's. A post-land check waits for the CI of the landed commit.
  const acceptance = new Map([...(state.dispatches ?? []).flatMap((entry) => entry.result?.agentChecks ?? []), ...(gate?.agentChecks ?? [])].map((check) => [check.id, check]))
  for (const check of acceptance.values()) if (check.status !== 'pass') lines.push(check.stage === 'post-land'
    ? `post-land check ${check.id}: ${oneLine(check.scenario)} — ${ci.length ? ciLine(ci.at(-1)) : 'after the next land push'}` : `agent check ${check.id}: ${check.status} — ${oneLine(check.scenario)}${check.reason ? ` (${oneLine(check.reason)})` : ''}`)
  // Only the last try of a review counts.
  const reviewed = new Map((state.reviews ?? []).map((entry) => [entry.task, entry]))
  for (const entry of reviewed.values()) if (entry.parked || entry.verdict === 'not-run') lines.push(`review ${entry.task}: ${entry.verdict}${entry.parked ? ', parked' : ''}${entry.reason ? ` (${oneLine(entry.reason)})` : ''}`)
  for (const entry of state.reviews ?? []) if (entry.lost?.length) lines.push(`review ${entry.task}: commits left out, no longer on the branch: ${partsText(entry.lost)}`)
  // The notes of a task's last checked close: an earlier one may tell of a failure that was repaired since.
  const noted = new Map((state.dispatches ?? []).filter((entry) => entry.checkGate).map((entry) => [entry.task, entry.checkGate.notes ?? []]))
  for (const [task, notes] of noted) for (const note of notes) lines.push(`task check ${task}: ${note}`)
  return [...new Set(lines)]
}

const INBOX_KINDS = ['decided', 'parked', 'suggest', 'waiting']
// The one end-of-run notice (ARCH-47): the tasks finished, the inbox lines this run added by kind, what it left
// parked, the checks that did not run or did not pass, the next step, and whether the work went out.
// state: the run record. now: runWaiting's answer.
export function finishedSummary(state, now = {}) {
  const added = now.added ?? null, kinds = (added ?? []).map((line) => line.match(INBOX_LINE)?.[2])
  const waiting = judgmentItems(now.before, { state: now.state, inbox: (now.inbox ?? []).filter((line) => added?.includes(line.trim())) }), status = state.status ?? 'failed', last = state.publication
  const push = last?.pushed ? { pushed: true, commit: last.pushed, target: last.target ?? null }
    : { pushed: false, reason: last?.reason ?? (last?.landed ? 'local' : status === 'stopped' ? 'not-attempted' : status), ...(last?.landed ? { landed: last.landed, target: last.target ?? null } : {}) }
  const ciUnchecked = (state.batches ?? []).filter((entry) => entry.ci?.outcome === 'unchecked').map((entry) => ({ commit: entry.ci.commit ?? null, url: entry.ci.checkUrl ?? null }))
  const hint = state.hint ?? loopHint(state.reason), finished = state.finished ?? []
  const parked = waiting.filter((item) => item.kind === 'parked')
  // A task the run parked is named by its line, or by its unit when it left none. A line without a task names itself.
  const latest = new Map((state.dispatches ?? []).filter((entry) => TASK_ID.test(entry.task ?? '')).map((entry) => [entry.task, entry]))
  const left = [...new Set([...parked.flatMap((item) => item.refs.some((ref) => ref !== '-') ? item.refs : [item.text]),
    ...[...latest].filter(([id, entry]) => (entry.parked || entry.result?.outcome === 'parked') && !finished.includes(id)).map(([id]) => id)])]
  // Merged into the integration branch, and not on land yet: who still works there.
  const landing = mergedOnly(state.integration) ? { branch: state.integration.branch ?? null, commit: state.integration.merged, working: (state.integration.working ?? []).map(({ tag, host }) => `${tag}@${host}`) } : null
  return { level: status === 'failed' ? 'failure' : waiting.length || ciUnchecked.length || hint ? 'attention' : 'info', status, reason: state.reason ?? null, ...(hint ? { hint } : {}), ...(state.error ? { error: state.error } : {}),
    units: state.units ?? 0, finished, inbox: added && Object.fromEntries(INBOX_KINDS.map((kind) => [kind, kinds.filter((entry) => entry === kind).length])),
    judgment: capped(waiting), parked: parked.length, leftParked: left, checks: capped(openChecks(state, now.missingBatch)), next: state.continuation?.next ?? hint ?? null,
    push, ...(landing ? { merged: landing } : {}), ...(ciUnchecked.length ? { ciUnchecked } : {}),
    ...(state.sessionBranch ? { sessionBranch: state.sessionBranch } : {}), ...(state.heldSeen?.length ? { heldSeen: state.heldSeen } : {}),
    ...(state.measurement ? { measurement: state.measurement } : {}),
    ...(state.gate ? { verification: state.gate } : {}), ...(state.continuation ? { objectiveComplete: state.continuation.objectiveComplete === true, continuation: state.continuation } : {}),
    ...(state.deadline ? { deadline: state.deadline, workDeadline: state.workDeadline, reserve: state.reserve } : {}) }
}
export const judgmentNotice = (unit, task, items) => ({ unit, task: task ?? null, ...capped(items) })

// At most one finished notice per run: the host on its way out, or the supervisor for a lost host.
// A write that fails before the outbox record exists releases the claim, so a later close can retry;
// once the record exists the hook may have run, and the claim stays.
// A run that a conversation of the server started tells the server too, and nobody waits for that.
export async function finishedEvent(directory, state, detail, { env = process.env, launch = launchTeller } = {}) {
  const claim = path.join(directory, `finished-${state.runId}.claim`), id = randomUUID()
  try { await (await open(claim, 'wx', 0o600)).close() }
  catch (error) { if (error.code === 'EEXIST') return null; throw error }
  try {
    const event = await loopEvent(directory, state, 'finished', detail, { id })
    if (conversationOfEnv(env) && readEnv(env, ENV.token)) {
      try { launch(path.join(directory, 'notifications', `${id}.json`), state.cwd ?? directory, env) } catch { /* The run has ended all the same. */ }
    }
    return event
  }
  catch (error) {
    if (await readJSON(path.join(directory, 'notifications', `${id}.json`)).catch(() => null) === null) await rm(claim, { force: true })
    throw error
  }
}

export async function loopEvent(directory, state, type, detail = {}, { id = randomUUID() } = {}) {
  const level = NOTIFY_LEVELS[type]
  const event = { schemaVersion: 1, id, runId: state.runId, tag: state.tag, at: new Date().toISOString(), type, ...(level ? { level } : {}), ...detail }
  await appendFile(path.join(directory, 'events.jsonl'), `${JSON.stringify(event)}\n`, { mode: 0o600 })
  // This local, durable outbox is the notification transport. No external delivery is claimed.
  if (level) {
    const receiptPath = path.join(directory, 'notifications', `${event.id}.json`)
    let receipt = { ...event, transport: state.notifyCommand ? 'command' : 'local-file', delivery: state.notifyCommand ? 'pending' : 'recorded-locally', deliveredToHook: false, externalDelivered: false }
    await atomicJSON(receiptPath, receipt)
    const summary = type === 'needs-judgment' ? `${detail.count} item(s)` : type === 'finished' ? `${detail.status} (${detail.reason})${detail.hint ? ` — ${detail.hint}` : ''}` : type === 'secret-leak' ? `${detail.task ?? `unit ${detail.unit}`} wrote ${(detail.secrets ?? []).join(', ') || 'a secret value'}${detail.ref ? `, set aside at ${detail.ref}` : ''}` : detail.error ?? detail.reason ?? ''
    process.stderr.write(`vibe loop ${state.tag}: ${type}: ${summary} (${directory})\n`)
    if (state.notifyCommand) {
      const log = await open(path.join(directory, 'notification.log'), 'a', 0o600)
      try {
        const acknowledged = await new Promise((resolve) => {
          const child = spawn(state.notifyCommand, { shell: true, cwd: state.cwd ?? directory, detached: process.platform !== 'win32', stdio: ['pipe', log.fd, log.fd] })
          let timedOut = false
          const timer = setTimeout(() => {
            timedOut = true
            try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL') } catch {}
          }, 10000)
          child.once('error', () => { clearTimeout(timer); resolve(false) })
          child.once('close', (code) => { clearTimeout(timer); resolve(code === 0 && !timedOut) })
          child.stdin.on('error', () => {})
          child.stdin.end(`${JSON.stringify(event)}\n`)
        })
        receipt = { ...receipt, delivery: acknowledged ? 'hook-acknowledged' : 'failed', deliveredToHook: acknowledged, attemptedAt: new Date().toISOString() }
      } finally { await log.close() }
      await atomicJSON(receiptPath, receipt)
    }
    if (type === 'finished') await atomicJSON(path.join(directory, 'terminal-event.json'), { ...receipt, receipt: receiptPath })
  }
  return event
}

export async function inspectLoop(directory, root, { bootedAt } = {}) {
  let state = await readJSON(path.join(directory, 'loop.json'))
  if (!state) throw new SkillPackageError('loop 상태가 없습니다.', [directory])
  const terminal = await readJSON(path.join(directory, 'terminal.json'))
  if (terminal?.runId === state.runId) state = { ...state, ...terminal }
  if (state.cwd !== root) throw new SkillPackageError('이 tag는 다른 checkout 소유입니다.', [state.cwd])
  let health = state.running ? 'running' : 'stopped', restarted = false
  if (state.running) {
    if (state.host && state.host !== os.hostname()) health = 'unknown-host'
    else if (restartedSince(state.heartbeatAt ?? state.startedAt, bootedAt)) { health = 'host-lost'; restarted = true }
    else if (!processAlive(state.pid)) health = 'host-lost'
    else if (!(Date.now() - Date.parse(state.heartbeatAt ?? state.startedAt) <= 60000)) health = 'heartbeat-stale'
  }
  const requests = await readRequests(directory, state.runId)
  if (['running', 'heartbeat-stale'].includes(health) && state.supervisor?.pid && !processAlive(state.supervisor.pid)) health = 'supervisor-lost'
  const requestedConfig = requests.filter((request) => request.status === 'pending' && request.type === 'configure').at(-1)?.requested ?? state.requestedConfig
  const terminalEvent = await readJSON(path.join(directory, 'terminal-event.json'))
  const delivery = terminalEvent && terminalEvent.runId === state.runId ? { delivery: terminalEvent.delivery, deliveredToHook: terminalEvent.deliveredToHook, receipt: terminalEvent.receipt } : {}
  const continuation = health === 'host-lost' ? lostContinuation(state, { restarted }) : state.running ? state.continuation : dueContinuation(state.continuation)
  return { ...state, ...(continuation ? { continuation, objectiveComplete: continuation.objectiveComplete === true } : {}), requestedConfig, health, ...(restarted ? { restarted } : {}), running: health === 'host-lost' ? false : state.running, requests, ok: !['host-lost', 'heartbeat-stale', 'unknown-host', 'supervisor-lost'].includes(health) && state.status !== 'failed' && !state.error && !(state.operationalErrors?.length), notification: { ...notificationCapability(directory, state.notifyCommand), ...delivery } }
}
export async function readRequests(directory, runId) {
  const dir = path.join(directory, 'requests')
  const names = await readdir(dir).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
  const requests = []
  for (const name of names.filter((name) => name.endsWith('.json')).sort()) {
    const request = await readJSON(path.join(dir, name))
    if (request?.runId === runId) requests.push(request)
  }
  return requests
}
export const requestPath = (directory, request) => path.join(directory, 'requests', `${request.id}.json`)

// vibe loop --tag <tag> --wait-event unit-finished,needs-judgment,finished [--after <cursor>] [--run <runId>] [--wait-ms]:
// the CLI (not a model) blocks until the run records one of these events after the cursor, ends, or
// the wait runs out. A host leaves it in the background and reports one line each time it returns,
// then waits again from the returned cursor. Only one run's events count: --run, else the run
// loop.json names now; an earlier run of the same tag is passed over (a restart waits for its own).
// A unit's judgment rides on its unit-finished line, so a host waiting for both reports that unit once.
// A run started in the background a moment ago may not have written loop.json yet (or still names
// the run before it): without --run, the wait gives it START_GRACE_MS to appear.
export const WAIT_EVENTS = { 'unit-finished': ['unit-finished'], 'needs-judgment': ['needs-judgment', 'integration-attention'], finished: ['finished'], failed: ['failed'] }
export const START_GRACE_MS = 120000
export async function waitLoopEvent(directory, root, options, { sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), pollMs = 1000, graceMs = START_GRACE_MS, bootedAt } = {}) {
  const wanted = String(options.waitEvent).split(/[\s,|]+/).filter(Boolean)
  const unknown = wanted.filter((name) => !Object.hasOwn(WAIT_EVENTS, name))
  if (!wanted.length || unknown.length) throw new SkillPackageError(`--wait-event는 ${Object.keys(WAIT_EVENTS).join('|')} 중에서 쉼표로 고릅니다.`, unknown)
  const types = new Set(wanted.flatMap((name) => WAIT_EVENTS[name]))
  const waitMs = Number(options.waitMs ?? 3300000)
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new SkillPackageError('--wait-ms에는 0 이상의 값이 필요합니다.')
  const file = path.join(directory, 'events.jsonl')
  const lines = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  let cursor = options.after === undefined ? (await lines()).length : Number(options.after)
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new SkillPackageError('--after에는 이전 응답의 cursor가 필요합니다.')
  if (options.run !== undefined && (typeof options.run !== 'string' || !options.run.trim())) throw new SkillPackageError('--run에는 loop 시작 출력의 runId가 필요합니다.')
  const until = Date.now() + waitMs, starting = Math.min(until, Date.now() + graceMs)
  const initial = options.run === undefined ? (await readJSON(path.join(directory, 'loop.json')))?.runId ?? null : undefined
  const view = (state, run, extra) => ({ schemaVersion: 1, ok: true, cursor, runId: run, running: state.runId === run && Boolean(state.running), phase: state.runId === run ? state.phase ?? null : null, units: state.runId === run ? state.units ?? 0 : 0, reason: state.runId === run ? state.reason ?? null : null, report: state.report ?? null,
    // The host can end before its caller starts the wait. Its receipt is still the next step.
    ...(state.runId === run && state.continuation && (!extra.event || extra.event.type === 'finished') ? { objectiveComplete: state.objectiveComplete, continuation: state.continuation } : {}), ...extra })
  const parse = (line) => { try { return JSON.parse(line) } catch { return null } }
  const finishedView = (state, run, event) => {
    const { schemaVersion, id, runId, tag, at, type, ...summary } = event
    return view(state, run, { event: { type, at, ...summary }, finishedSummary: summary })
  }
  for (;;) {
    if (Date.now() < starting && !(await readJSON(path.join(directory, 'loop.json')))) { await sleep(Math.min(pollMs, Math.max(1, starting - Date.now()))); continue }
    // Lines before the state: a run writes loop.json before its first event, so every line read here
    // belongs to a run the state already names (or an earlier one), never one it does not know yet.
    const all = await lines()
    const state = await inspectLoop(directory, root, { bootedAt })
    const run = options.run ?? state.runId
    for (let index = cursor; index < all.length; index++) {
      const event = parse(all[index])
      if (event?.runId !== run || !types.has(event.type) || (event.type === 'needs-judgment' && types.has('unit-finished'))) continue
      cursor = index + 1
      const latest = state.runId === run ? await inspectLoop(directory, root, { bootedAt }) : state
      if (event.type === 'finished') return finishedView(latest, run, event)
      const { schemaVersion, id, runId, tag, ...detail } = event
      return view(latest, run, { event: detail })
    }
    cursor = all.length
    // A named run loop.json does not name has ended when it recorded its stop; until then it has not
    // started yet (loop.json still names the run before it), and is waited for.
    const ended = state.runId === run ? !state.running : all.some((line) => line.includes(`"runId":${JSON.stringify(run)}`) && line.includes('"type":"stopped"'))
    // The run named when the wait began has ended: a new one may be starting in the background.
    const awaitingStart = Date.now() < starting && options.run === undefined && state.runId === initial
    if (ended && !awaitingStart) {
      // A stopped manifest can precede the summary. A live host (or its supervisor) still owes the notice.
      const settling = state.runId === run && state.host === os.hostname()
        && (state.endedAt && processAlive(state.pid) || processAlive(state.supervisor?.pid))
      if (types.has('finished')) {
        // Read again after checking liveness. A caller arriving after close can still get the summary.
        const current = await lines(), from = options.after === undefined ? 0 : cursor
        const index = current.findLastIndex((line, at) => {
          if (at < from) return false
          const event = parse(line)
          return event?.runId === run && event.type === 'finished'
        })
        if (index >= 0) {
          cursor = Math.max(cursor, index + 1)
          return { ...finishedView(state, run, parse(current[index])), ended: true }
        }
      }
      if (!types.has('finished') || !settling) return view(state, run, { event: null, ended: true })
    }
    if (Date.now() >= until) return view(state, run, { event: null, timedOut: true })
    await sleep(Math.min(pollMs, Math.max(1, until - Date.now())))
  }
}

export async function requestControl(directory, root, options, { bootedAt } = {}) {
  const waitMs = Number(options.waitMs ?? 0)
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new SkillPackageError('--wait-ms에는 0 이상의 값이 필요합니다.')
  if (options.status) return inspectLoop(directory, root, { bootedAt })
  const request = await controlTransaction(path.join(directory, 'requests-control'), async () => {
    const state = await inspectLoop(directory, root, { bootedAt })
    if (state.controlVersion !== 1 || !state.runId) throw new SkillPackageError('이 호스트는 실행 중 제어를 지원하지 않습니다. 기존 실행을 보존하고 다음 명시적 실행부터 새 버전을 사용하세요.')
    if (!state.running || state.health !== 'running') throw new SkillPackageError('실행 중인 건강한 loop에만 요청할 수 있습니다.', [state.health])
    const type = options.stopAfterUnit ? 'stop-after-unit' : 'configure'
    const requested = type === 'configure' ? requestedLoopConfig(options) : null
    if (state.host !== os.hostname()) throw new SkillPackageError('동일 호스트의 loop에만 제어 요청을 적용합니다.')
    if (requested?.deadline && loopDeadline(requested.deadline) <= Date.now()) throw new SkillPackageError('--deadline은 미래여야 합니다.')
    const sequence = Math.max(0, ...state.requests.map((request) => request.sequence ?? 0)) + 1
    const request = { schemaVersion: 1, id: `${String(sequence).padStart(8, '0')}-${randomUUID()}`, sequence, runId: state.runId, type, requestedAt: new Date().toISOString(), status: 'pending', ...(requested ? { requested } : {}) }
    await atomicJSON(requestPath(directory, request), request)
    return request
  })
  const until = Date.now() + waitMs
  let receipt = request
  while (receipt.status === 'pending' && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, until - Date.now())))
    receipt = await readJSON(requestPath(directory, request))
    const current = await inspectLoop(directory, root, { bootedAt })
    if (!current.running) break
  }
  return { schemaVersion: 1, ok: !['cancelled', 'failed'].includes(receipt.status), runId: request.runId, request: receipt, applied: receipt.status === 'applied', effectiveAt: 'unit-boundary', receipt: requestPath(directory, request) }
}

// The owner's inbox of a checkout as its clone has it now (nothing is fetched): the coordination
// branch's lines plus a STATE section not moved yet. Loaded on demand — the vibe commands import
// this module. A checkout that cannot be read has no lines to report.
async function checkoutInbox(root) {
  if (!root) return []
  try {
    const { vibeStatus } = await import('./vibe.mjs')
    return ((await vibeStatus({ targetRoot: root, section: 'inbox', fetch: false })).inbox ?? []).map((entry) => entry.line)
  } catch { return [] }
}

// The end of a run whose host is gone, in its record: its pending requests are cancelled. fields(state) → what the end
// says. null when the record already names another run or an end.
const endLostRun = (directory, runId, fields) => controlTransaction(path.join(directory, 'requests-control'), () => controlTransaction(path.join(directory, 'state'), async () => {
  const current = await readJSON(path.join(directory, 'loop.json'))
  if (current?.runId !== runId || !current.running) return null
  const stopped = { ...current, running: false, reason: 'host-lost', endedAt: new Date().toISOString(), objectiveComplete: false, ...fields(current) }
  for (const request of await readRequests(directory, runId)) if (request.status === 'pending') await atomicJSON(requestPath(directory, request), { ...request, status: 'cancelled', reason: 'host-lost' })
  await atomicJSON(path.join(directory, 'loop.json'), stopped)
  return stopped
}))
// The next run of the tag closes the one that a restart of the machine cut. Nothing failed, so nobody is notified.
export async function closeCutRun(directory, runId) {
  const stopped = await endLostRun(directory, runId, (state) => ({ status: 'stopped', restarted: true, continuation: lostContinuation(state, { restarted: true }) }))
  if (stopped) await loopEvent(directory, stopped, 'stopped', { reason: 'host-lost', restarted: true, error: null })
}

// The unit that a restart of the machine cut and no run took over yet, from the run record that names it, else null. It
// stays marked in every later record until its close is settled or its work is handed on. review: the policy of its run.
export const cutUnitOf = (state) => state?.openUnit && (state.restarted || state.openUnit.cut) ? { review: state.review ?? null, ...state.openUnit, cut: true } : null

// Independent process: observes a host, never restarts a worker or clears a stop request.
// inbox(root) → inbox lines, for the finished notice of a lost host.
export async function watchLoop(directory, runId, { intervalMs = 1000, inbox = checkoutInbox } = {}) {
  await atomicJSON(path.join(directory, `supervisor-${runId}.json`), { runId, pid: process.pid, ready: true })
  let warned = false
  for (;;) {
    const state = await readJSON(path.join(directory, 'loop.json'))
    if (!state || state.runId !== runId || !state.running) return
    if ((await readJSON(path.join(directory, 'terminal.json')))?.runId === runId) return
    if (state.host !== os.hostname()) throw new Error('supervisor host mismatch')
    if (!processAlive(state.pid)) {
      const stopped = await endLostRun(directory, runId, (state) => ({ status: 'failed', error: 'loop host exited without finalization', continuation: lostContinuation(state) }))
      if (stopped) {
        await loopEvent(directory, stopped, 'host-lost', { error: stopped.error })
        // The lost host cannot close its run: the supervisor sends the one finished notice.
        await finishedEvent(directory, stopped, finishedSummary(stopped, await runWaiting(stopped, await inbox(stopped.cwd))))
      }
      return
    }
    if (!warned && Date.now() - Date.parse(state.heartbeatAt) > 60000) { warned = true; await loopEvent(directory, state, 'heartbeat-stale') }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
export async function startLoopMonitor(directory, runId) {
  const log = await open(path.join(directory, 'supervisor.log'), 'a', 0o600)
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/gusta-vibe-watch.mjs', import.meta.url)), directory, runId], { detached: true, stdio: ['ignore', log.fd, log.fd] })
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    child.unref()
    const until = Date.now() + 5000
    while (Date.now() < until) {
      if ((await readJSON(path.join(directory, `supervisor-${runId}.json`)))?.ready) return { pid: child.pid, ready: true, log: path.join(directory, 'supervisor.log') }
      if (child.exitCode !== null) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('independent supervisor did not acknowledge readiness')
  } finally { await log.close() }
}
