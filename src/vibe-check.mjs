import { appendFile, mkdir, open, readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeSync } from 'node:fs'
import path from 'node:path'
import { inspectWorkspace, git } from './workspace.mjs'
import { runtimeRoot, readRuntime } from './work-runtime.mjs'
import { workingTree, commitTree, checkKey, cachedPass, recordPass, withHeavyLock, recordTiming, timingKey } from './check-cache.mjs'
import { SkillPackageError } from './errors.mjs'
import { checkProgress } from './chat-progress.mjs'
import { sections, tableRows, SESSION_TAG } from './spec-format.mjs'
import { readVerification } from './vibe-brief.mjs'
import { delegatedCheckout } from './work-policy.mjs'
import { checkEnvironment, readVerificationPlan, fingerprintVerificationCheck } from './verification-plan.mjs'
import { vibeSession } from './vibe-session.mjs'
import { assertIntegrationCandidate } from './integration-gate.mjs'
import { readE2ePolicy, judgeE2e, e2eHint, E2ePolicyError, NOTHING_RAN } from './e2e-policy.mjs'
import { prepareTestTrace } from './test-trace.mjs'
import { addTestPreload } from './test-preload.mjs'

// A task check is the affected unit tests: minutes, not the suite. Longer runs are flagged.
export const TASK_SLOW_MS = 5 * 60000
const normalized = (command) => command.trim().replace(/\s+/g, ' ')
const SLOW_HINT = 'task check exceeded 5 min: run only the unit tests affected since GUSTA_DIFF_BASE and leave the full suite to the final gate (ARCH batch); never run E2E here.'
// A test that ran out of time says so in its runner's words; anything else that names an error or a
// compared value is a failure a second run must not excuse.
const TIMEOUT_LINE = /\btimed out\b|\btimeout\b[ (>]*(?:of )?\(?>?\d[\d.,]*\s*m?s\b|exceeded (?:the )?timeout|\bTimeoutError\b|\bETIMEDOUT\b/i
const OTHER_FAILURE_LINE = /\b(?:[A-Z][A-Za-z]*)?(?:Error|Exception)\b\s*[:[(]|\bAssertionError\b|\bERR_ASSERTION\b|\bassertion failed\b|^\s*[-+]?\s*(?:Expected|Received|Actual)\b|^E\s+assert\b|\bpanic:/
// What a failed check's output says about why: timeout (tests ran out of time, nothing else failed),
// assertion (an error or a compared value is named) or unclassified. Pure.
export function failureKind({ timeouts = 0, others = 0 } = {}) {
  return others ? 'assertion' : timeouts ? 'timeout' : 'unclassified'
}
export function failureEvidence(text, evidence = { timeouts: 0, others: 0 }) {
  for (const line of String(text).split('\n')) {
    if (TIMEOUT_LINE.test(line)) evidence.timeouts++
    else if (OTHER_FAILURE_LINE.test(line)) evidence.others++
  }
  return evidence
}
// A line that names a failed test, in the words of the common runners (✖: the spec reporter of node --test).
const FAILED_LINE = /^\s*(?:FAIL\b|FAILED\b|✕|×|✖|not ok\b|\d+\)\s*\[)/
const DURATION = String.raw`\d+(?:\.\d+)?\s*(?:ms|s|m|min)`
const BRACKETED_DURATION = new RegExp(String.raw`\s*\(${DURATION}\)$`), BARE_DURATION = new RegExp(String.raw`\s+${DURATION}$`)
// The name two runs of the same failing test share: no marker, TAP number or duration. null: the
// line names no failed test (the "failing tests:" heading, a todo test, a linter's or runner's count).
export function failedTestName(line) {
  const [, marker, rest] = /^\s*(FAILED\b|FAIL\b|✕|×|✖|not ok\b(?:\s+\d+\b)?|\d+\)(?=\s*\[))(.*)$/s.exec(line.trim()) ?? []
  if (!marker) return null
  let name = rest.replace(/^\s*[:-]\s+/, '').trim()
  if (/(?:^|\s)# (?:TODO|SKIP)\b/i.test(name)) return null
  if (marker === '✖' && /^(?:failing tests:$|\d+ problems? \()/.test(name)) return null
  if (marker === 'FAILED' && /^\(.*\)$/.test(name)) return null
  if (marker.startsWith('not ok')) name = name.replace(/\s+# time=\S+$/, '').replace(/\\([#\\])/g, '$1')
  // pytest repeats the message, whose values change, after the test id.
  if (marker === 'FAILED' && name.includes('::')) name = name.replace(/ - .*$/, '')
  // Only these runners print a duration without brackets; elsewhere it is part of the title.
  const bare = ['✕', '×'].includes(marker) || (marker === 'FAIL' && rest.includes('\t'))
  name = name.replace(BRACKETED_DURATION, '')
  if (bare) name = name.replace(BARE_DURATION, '')
  return name.trim().slice(0, 250) || null
}

// The last task-tier run of each command, from the lines of GUSTA_CHECK_LOG in file order. A cached
// run is the pass it stands for; a line written before the evidence fields has no failed tests.
// The command is the one the last run had, since a comparison runs it again. Pure.
export function lastTaskRuns(lines) {
  const by = new Map()
  for (const line of lines) {
    if (line?.tier !== 'task' || typeof line.command !== 'string') continue
    by.set(normalized(line.command), { command: line.command.trim(), ok: line.ok === true, exitCode: line.exitCode ?? null, commit: line.commit ?? null, failedNames: line.failedNames ?? [],
      ...(line.ok !== true && line.diffBase ? { diffBase: line.diffBase } : {}) })
  }
  return [...by.values()]
}
const OUTSIDE = 'A problem found outside this failure is not fixed now: put it in the report limits and vibe inbox add --kind suggest.'

// What a failed full gate leaves the coordinator: the failed command as run (its inner steps are
// the project's, so only the log can name one) and the narrow re-check.
function failureNext(result, command, tag) {
  const what = result.stale ? 'Code or HEAD changed while the gate ran, so it verified nothing: commit the candidate first and change nothing while a gate runs.'
    : result.timedOut ? `Timed out: ${command}. Log: ${result.log}`
    : result.failure === 'timeout' ? `Tests only ran out of time${result.reran ? ', again when the command ran once more alone' : ''} (no assertion failed): ${command}. Failing lines: failedTests. Log: ${result.log}`
    : result.failedTests.length ? `Failed (exit ${result.exitCode}): ${command}. Failing lines: failedTests. Log: ${result.log}`
    : `Failed (exit ${result.exitCode}): ${command}. No failing step identified; read the log: ${result.log}`
  return [what, `Fix only what failed and confirm it first with vibe check --tier task --diff-base ${result.commit} -- <the affected unit tests>; reproduce a build failure with --heavy, one run at a time and never alongside another check. Never start a browser or run E2E to confirm a fix: a failed CI E2E job is reproduced locally only at product stage production (vibe check --heavy).`,
    result.plan ? `Resume vibe check --tier ${result.scope.TIER} --plan ${JSON.stringify(result.plan.source)}${tag ? ` --tag ${tag}` : ''}; unchanged successful checks are reused.`
      : 'Recheck the failed and affected scope first. Preserve successful evidence; request another full gate only when its actual inputs or coverage changed.', OUTSIDE]
}

function sessionTag(options) {
  const tag = options.tag ?? options.env?.GUSTA_VIBE_TAG ?? process.env.GUSTA_VIBE_TAG
  if (tag !== undefined && !SESSION_TAG.test(tag)) throw new SkillPackageError('--tag에는 영숫자 2-8자의 세션 tag가 필요합니다.')
  return tag
}

export async function runVibeCheck(options = {}, command, injected = {}) {
  const { result, failedNames, label } = await runCheck(options, command, injected)
  // Inside a loop unit the host hands each session its own ledger, so the unit's time
  // breakdown separates check time from model time. A run in which nothing ran is no check.
  // The commit, the diff base and the names of the failed tests are what a later comparison of two runs reads.
  if (process.env.GUSTA_CHECK_LOG && result.status !== 'skipped') await appendFile(process.env.GUSTA_CHECK_LOG, `${JSON.stringify({ tier: result.scope.TIER, command: label, ms: result.ms ?? 0, cached: result.cached, ok: result.ok, exitCode: result.exitCode, commit: result.commit,
    ...(result.ok ? {} : { diffBase: result.scope.DIFF_BASE, ...(result.failure ? { failure: result.failure } : {}), failedTests: result.failedTests, failedNames }) })}\n`).catch(() => {})
  return result
}

const PLAN_LABEL = 'verification-plan:'
// What a recorded command runs again: the command itself, or the plan its label names. Pure.
export function recordedCheck(command) {
  const [, plan] = command.startsWith(PLAN_LABEL) ? /^(.+)#task$/s.exec(command.slice(PLAN_LABEL.length)) ?? [] : []
  return plan ? { plan } : { command }
}

// The check itself, with the names of every failed test and without a line in the unit's ledger.
export async function runCheck(options = {}, command, injected = {}) {
  if (options.plan && command?.trim()) throw new SkillPackageError('--plan과 별도 검사 명령을 함께 쓰지 않습니다.')
  const workspace = await inspectWorkspace(options)
  if (!workspace.git?.head) throw new SkillPackageError('커밋이 있는 Git checkout이 필요합니다.')
  const root = workspace.git.root, runtime = runtimeRoot(workspace)
  const plan = options.plan ? await readVerificationPlan(root, options.plan) : !command?.trim() ? (await readVerification(root)).plan : null
  if (!plan && !command?.trim()) throw new SkillPackageError('vibe check [--plan <file>] [--tier task|batch] 또는 vibe check -- <command>')
  const saved = await readFile(path.join(workspace.git.gitDir, 'gusta-task-start.json'), 'utf8').then(JSON.parse).catch(() => null)
  const state = await readFile(path.join(root, 'spec/STATE.md'), 'utf8').catch(() => '')
  const stillActive = saved && tableRows(sections(state).get('tasks')).some(([id]) => id === saved.task)
  const taskStart = saved && (options.task === saved.task || (!options.task && stillActive)) ? saved : null
  const scope = { TIER: options.tier ?? options.env?.GUSTA_TIER ?? process.env.GUSTA_TIER ?? 'task', DIFF_BASE: options.diffBase ?? options.env?.GUSTA_DIFF_BASE ?? process.env.GUSTA_DIFF_BASE ?? taskStart?.diffBase ?? workspace.git.head,
    TASK: options.task ?? options.env?.GUSTA_TASK ?? process.env.GUSTA_TASK ?? taskStart?.task ?? '', TASKS: options.task ?? options.env?.GUSTA_TASKS ?? process.env.GUSTA_TASKS ?? taskStart?.task ?? '' }
  if (!['task', 'batch', 'unit', 'group', 'ci'].includes(scope.TIER)) throw new SkillPackageError('지원하지 않는 검증 tier입니다.')
  if (plan && !['task', 'batch'].includes(scope.TIER)) throw new SkillPackageError('검사 계획은 로컬 task 또는 batch 단계에서 실행합니다. CI 항목은 원격 검증용입니다.')
  const checks = plan ? plan.checks.filter((check) => check.tier === scope.TIER) : [{ command }]
  if (!checks.length) throw new SkillPackageError(`검사 계획에 ${scope.TIER} 단계의 검사가 없습니다.`)
  const label = plan ? `${PLAN_LABEL}${plan.source}#${scope.TIER}` : command
  // E2E policy (e2e-policy.mjs), judged on the command text before anything runs — the lowest point
  // every caller shares (a session's own check, the final gate, group verify).
  // refuse: outside the final gate. Thrown like the other refusals here, so it records no failed
  //   check and no timing and leaves every cached pass alone. A plan containing a refused check
  //   is refused before its first command, even with --allow-final.
  // skip: a purely E2E check of the final gate before production.
  //   Recorded with its reason; never a pass, a cached pass or a timing sample.
  // run: a command that mixes E2E with other work, or declared E2E at production. It runs once (no
  //   timeout-only rerun) and the result carries a warning that names the fix.
  const policy = await (injected.e2ePolicy ?? readE2ePolicy)(root)
  const verdicts = checks.map((check) => judgeE2e(check.command, { stage: policy.stage, scripts: policy.scripts, tier: scope.TIER, heavy: Boolean(options.heavy) }))
  const unrun = (index) => Boolean(verdicts[index]) && verdicts[index].action !== 'run'
  const refused = verdicts.find((verdict) => verdict?.action === 'refuse')
  if (refused) throw new E2ePolicyError(refused)
  const nothingRuns = checks.every((_, index) => unrun(index))
  // A task check's tests get the preload of the `test` script. What runs and what a cached pass stands
  // for is this command; the policy, the label and the results keep the written one.
  const preloaded = checks.map((check) => scope.TIER === 'task' ? addTestPreload(check.command, policy.scripts, root) : { command: check.command, added: [] })
  const running = (index) => ({ ...checks[index], command: preloaded[index].command })
  // Keep the transient turn directory out of check scripts and their cache keys. The check log too:
  // a vibe check inside the command is part of this run, not a check of the unit.
  const { GUSTA_CHAT_PROGRESS, GUSTA_CHECK_LOG, ...env } = { ...process.env, ...options.env, ...Object.fromEntries(Object.entries(scope).map(([key, value]) => [`GUSTA_${key}`, value])) }
  const final = ['batch', 'group'].includes(scope.TIER)
  const tag = final ? sessionTag(options) : undefined
  if (final && !options.allowFinal) {
    const delegated = (options.env?.GUSTA_VIBE_UNIT ?? process.env.GUSTA_VIBE_UNIT) === '1' || delegatedCheckout(await readRuntime(runtime), root)
    if (delegated) throw new SkillPackageError('최종 검증은 조정자/호스트가 실행합니다. 워커·리뷰어는 태스크 검사만 실행하세요. 사용자가 별도 실행을 명시한 경우만 --allow-final을 사용하세요.')
    await (injected.integration ?? assertIntegrationCandidate)(await vibeSession({ ...options, inspection: workspace }), options)
  }
  // The full suite at every task is what turns ten tasks into hours of waiting.
  if (!plan && scope.TIER === 'task' && !options.allowFinal && verdicts[0]?.rule !== 'reproduce') {
    const verify = await readVerification(root), same = (entry) => normalized(entry) === normalized(command)
    if (verify.batch.some(same) && !verify.task.some(same)) throw new SkillPackageError('ARCH batch(최종 관문) 명령은 태스크 단계에서 실행하지 않습니다. 변경 영향 단위 테스트($GUSTA_DIFF_BASE 기준)와 빠른 검사만 실행하세요. 전체 스위트는 조정자가 push 직전 --tier batch로 한 번 실행합니다. 사용자가 별도 실행을 명시한 경우만 --allow-final.', [command])
  }
  await git(root, ['rev-parse', '--verify', `${scope.DIFF_BASE}^{commit}`])
  const timeout = Number(options.timeoutMs ?? 3600000)
  if (!Number.isFinite(timeout) || timeout <= 0) throw new SkillPackageError('--timeout-ms는 양수입니다.')
  let failedNames = []
  const now = injected.now ?? Date.now, deadline = now() + timeout
  const perform = async () => {
    const commit = (await git(root, ['rev-parse', 'HEAD'])).trim()
    const tree = await workingTree(root)
    // Design verification (vibe design verify) checks the uncommitted design before its one commit.
    if (final && !options.uncommitted && tree !== await commitTree(root, commit)) throw new SkillPackageError('최종 검증 전에 작업 트리를 커밋하세요. 조정자는 고정된 통합 결과를 검증합니다.')
    const prepared = []
    for (const [index, check] of checks.entries()) {
      if (unrun(index)) { prepared.push({ check, skipped: verdicts[index] }); continue }
      // A plan's declared inputs are a cache boundary, never a blanket exclusion of docs/spec.
      // Legacy commands retain their conservative whole-tree identity.
      const identity = plan ? await fingerprintVerificationCheck(root, plan, running(index), { scope, env })
        : { key: `${checkKey(tree, preloaded[index].command, scope)}\u0000${JSON.stringify(scope)}` }
      prepared.push({ check, identity, verdict: verdicts[index], hit: !plan && !options.noCache && await cachedPass(runtime, identity.key) })
    }
    const directory = path.join(runtime, 'logs')
    await mkdir(directory, { recursive: true })
    const start = Date.now()
    const results = []
    const observed = new Map(), traces = new Map()
    let stopped = null
    for (const [index, preparedCheck] of prepared.entries()) {
      const { check } = preparedCheck
      const added = preloaded[index].added.length ? { addedOptions: preloaded[index].added } : null
      // ok: it fails nothing. status skipped: it passed nothing either.
      if (preparedCheck.skipped) {
        const { found, rule } = preparedCheck.skipped
        results.push({ ...(plan ? { id: check.id } : {}), command: check.command, ok: true, status: 'skipped', reason: 'e2e-policy', rule, runner: found.runner, cached: false, hint: e2eHint(preparedCheck.skipped) })
        continue
      }
      // An E2E command the policy lets run still says where E2E belongs, on a cached pass too.
      const e2e = preparedCheck.verdict ? { e2e: preparedCheck.verdict.found.runner, rule: preparedCheck.verdict.rule, hint: e2eHint(preparedCheck.verdict) } : null
      if (stopped || options.signal?.aborted) {
        const identity = preparedCheck.identity
        results.push({ ...(plan ? { id: check.id, command: check.command, inputs: identity.inputs, inputFingerprint: identity.inputFingerprint, executionFingerprint: identity.executionFingerprint } : {}),
          ok: false, status: 'not-run', cached: false, cancelled: options.signal?.aborted ?? false, reason: stopped ?? 'cancelled' })
        continue
      }
      // An earlier check may generate files another check consumes. Consult the current input
      // boundary at execution time instead of reusing a hit prepared before that generator ran.
      const identity = plan ? await fingerprintVerificationCheck(root, plan, running(index), { scope, env }) : preparedCheck.identity
      const trace = check.trace && await prepareTestTrace({ root, runtime, check: running(index), identity, noCache: options.noCache, commit })
      if (trace) traces.set(check.id, trace)
      const hit = trace ? trace.hit : plan ? !options.noCache && await cachedPass(runtime, identity.key) : preparedCheck.hit
      const metadata = plan ? { id: check.id, command: check.command, inputs: identity.inputs, inputFingerprint: identity.inputFingerprint, executionFingerprint: identity.executionFingerprint } : {}
      if (trace) {
        metadata.testFiles = trace.counts
        if (trace.commits.length && !hit?.commit) metadata.provenCommits = trace.commits
      }
      if (hit) {
        if (plan) observed.set(check.id, identity.key)
        results.push({ ...metadata, ok: true, status: 'cached', ...(plan && hit.commit ? { provenCommit: hit.commit } : {}), exitCode: 0, cached: true, log: hit.log ?? null, tail: [], failedTests: [], ms: 0, ...added, ...e2e })
        continue
      }
      // Waiting for another owned heavy check spends this invocation's time too.
      const remaining = deadline - now()
      if (remaining <= 0) {
        stopped = 'timeout'
        results.push({ ...metadata, ok: false, status: 'not-run', cached: false, timedOut: true, reason: stopped })
        continue
      }
      const attempt = async (timeoutMs, extra = {}) => {
        const log = path.join(directory, `check-${randomUUID()}.log`), stepStart = Date.now()
        const progress = checkProgress({ GUSTA_CHAT_PROGRESS, GUSTA_TIER: scope.TIER }, results.length + 1, checks.length)
        const commandEnv = checkEnvironment(check, { ...env, ...extra })
        const execute = async (command, childEnv) => {
          const ran = await executeCheck({ command, root, env: childEnv, timeout: timeoutMs, signal: options.signal, log, progress })
            .finally(() => progress?.close())
          const ms = Date.now() - stepStart
          const stepCancelled = ran.cancelled || Boolean(options.signal?.aborted), inspect = !stepCancelled && !ran.timedOut
          const sameTree = inspect && await workingTree(root) === tree && (!final || (await git(root, ['rev-parse', 'HEAD'])).trim() === commit)
          // A declared rerun variable can change the execution key without changing the inputs.
          const current = plan && inspect ? await fingerprintVerificationCheck(root, plan, running(index), { scope, env: check.env ? commandEnv : env }) : null
          const sameInputs = plan ? inspect && identity.inputFingerprint === current.inputFingerprint : sameTree
          const stale = inspect && (final ? !sameTree : Boolean(plan && !sameInputs))
          const ok = ran.code === 0 && !stale && !stepCancelled && !ran.timedOut
          return { ran, ms, log, stepCancelled, sameTree, sameInputs, stale, ok, stable: inspect && sameInputs && sameTree, pass: current ?? identity, failure: !ok && inspect && !stale ? failureKind(ran.evidence) : null }
        }
        return trace ? trace.run(commandEnv, execute, Boolean(extra.GUSTA_RERUN)) : execute(preloaded[index].command, commandEnv)
      }
      let run = await attempt(remaining), flaky = null, reran = false
      if ((final || (scope.TIER === 'task' && !e2e)) && !run.stepCancelled && !run.ran.timedOut) await recordTiming(runtime, timingKey(final ? 'final' : 'task', check.command), run.ms)
      // Tests that only ran out of time (load, not a failed assertion) get one more run of the
      // command, alone under this lock: the project may narrow it by GUSTA_RERUN/GUSTA_FAILED_TESTS.
      // A pass there is the candidate's result, recorded flaky; a second failure stands. A command
      // that runs E2E is not run twice.
      if (final && options.rerun !== false && !e2e && run.failure === 'timeout' && deadline - now() > 0) {
        const first = run
        run = await attempt(deadline - now(), { GUSTA_RERUN: 'timeout', GUSTA_FAILED_TESTS: first.ran.failedTests.join('\n') })
        reran = true
        if (run.ok) flaky = { kind: 'timeout', failedTests: first.ran.failedTests, log: first.log, ms: first.ms }
        run.ms += first.ms
      }
      const { ran, ms, log, stepCancelled, sameTree, sameInputs, stale, ok, pass } = run
      if (!ok) failedNames = [...new Set([...failedNames, ...ran.failedNames])]
      if (plan && reran) metadata.executionFingerprint = pass.executionFingerprint
      if (plan && ok) observed.set(check.id, identity.key)
      if (!trace && ok && sameInputs && (!final || sameTree)) await recordPass(runtime, pass.key, {
        command: check.command, commit, tree, scope, log, ms,
        ...(plan ? { id: check.id, inputs: pass.inputs, inputFingerprint: pass.inputFingerprint, executionFingerprint: pass.executionFingerprint } : {}),
      })
      const slow = scope.TIER === 'task' && !e2e && ms > TASK_SLOW_MS
      results.push({ ...metadata, ok, status: ok ? 'passed' : 'failed', exitCode: stale || stepCancelled ? ran.code || 1 : ran.code, cached: false, timedOut: ran.timedOut, cancelled: stepCancelled, stale, ms, log,
        failedTests: ran.failedTests, tail: ran.tail, cleanup: ran.cleanup, ...added,
        ...(flaky ? { flaky } : {}), ...(run.failure ? { failure: run.failure, ...(reran ? { reran: true } : {}) } : {}),
        ...(slow ? { slow: true, hint: SLOW_HINT } : {}), ...e2e })
      if (stepCancelled || ran.timedOut || stale) stopped = stepCancelled ? 'cancelled' : ran.timedOut ? 'timeout' : 'stale'
    }
    // Later generators cannot leave earlier successes attesting to an input that no longer
    // exists. The old pass remains reusable only if that exact input returns in a future run.
    if (plan && !stopped && !options.signal?.aborted) for (const [index, check] of checks.entries()) {
      if (!observed.has(check.id)) continue
      const current = await fingerprintVerificationCheck(root, plan, running(index), { scope, env })
      if (current.key !== observed.get(check.id) || (traces.has(check.id) && !await traces.get(check.id).current())) Object.assign(results.find((entry) => entry.id === check.id), { ok: false, status: 'failed', stale: true, exitCode: 1 })
    }
    if (plan && !stopped && !options.signal?.aborted) {
      // A task command can change the plan itself without touching any declared code input.
      // Its receipt belongs to the selected immutable definitions, not whatever replaced them.
      let currentPlan
      try { currentPlan = options.plan ? await readVerificationPlan(root, options.plan) : (await readVerification(root)).plan } catch {}
      if (!currentPlan || currentPlan.source !== plan.source || JSON.stringify(currentPlan.checks.filter((check) => check.tier === scope.TIER)) !== JSON.stringify(checks)) {
        Object.assign(results.at(-1), { ok: false, status: 'failed', stale: true, reason: 'plan-changed', exitCode: 1 })
      }
    }
    // Cache-only rounds still attest to the fixed candidate, even if another writer changed it
    // between the first snapshot and the last per-check lookup.
    const candidateChanged = final && !stopped && !options.signal?.aborted && (await workingTree(root) !== tree || (await git(root, ['rev-parse', 'HEAD'])).trim() !== commit)
    if (candidateChanged && !results.some((entry) => entry.stale)) Object.assign(results.at(-1), { ok: false, status: 'failed', stale: true, exitCode: 1 })
    // skipped: checks the E2E policy did not run. They fail nothing and attest to nothing: no summary
    // field below counts one as passed or cached. warnings: E2E commands that ran, with the fix.
    const skipped = results.filter((entry) => entry.status === 'skipped'), ran = results.filter((entry) => entry.status !== 'skipped')
    const warnings = ran.filter((entry) => entry.e2e)
    const named = ({ id, command, rule, runner, e2e, hint }) => ({ ...(id ? { id } : {}), command: command ?? label, reason: 'e2e-policy', rule, runner: runner ?? e2e, hint })
    const first = results.find((entry) => !entry.ok) ?? ran[0] ?? results[0]
    const cancelled = Boolean(options.signal?.aborted) || results.some((entry) => entry.cancelled), timedOut = results.some((entry) => entry.timedOut), stale = results.some((entry) => entry.stale)
    const ok = !cancelled && results.every((entry) => entry.ok), ms = Date.now() - start
    // Every check of the tier was skipped: the result says nothing ran instead of looking verified.
    const empty = ok && !ran.length
    const result = { schemaVersion: 1, ok, exitCode: ok ? 0 : first.exitCode || 1, ...(empty ? { status: 'skipped', reason: 'e2e-policy' } : {}), cached: ran.length > 0 && ran.every((entry) => entry.cached), timedOut, cancelled, stale, ms, scope, stage: policy.stage, commit, tree,
      log: first.log ?? null, tail: first.tail ?? [], failedTests: results.flatMap((entry) => entry.failedTests ?? []).slice(0, 20),
      ...(plan ? { plan: { source: plan.source, checks: checks.map(({ id }) => id) }, checks: results, failedCheckIds: results.filter((entry) => entry.status === 'failed').map(({ id }) => id) }
        : skipped.length ? { checks: skipped } : {}),
      ...(!plan && first.addedOptions ? { addedOptions: first.addedOptions } : {}),
      ...(first.failure ? { failure: first.failure, ...(first.reran ? { reran: true } : {}) } : {}),
      ...(results.some((entry) => entry.flaky) ? { flaky: results.filter((entry) => entry.flaky).map((entry) => ({ command: entry.command ?? label, ...entry.flaky })) } : {}),
      ...(skipped.length ? { skipped: skipped.map(named) } : {}), ...(warnings.length ? { warnings: warnings.map(named) } : {}),
      ...(first.slow ? { slow: true } : {}), ...(empty ? { hint: NOTHING_RAN } : first.slow ? { hint: SLOW_HINT } : {}), ...(first.cleanup ? { cleanup: first.cleanup } : {}) }
    // The loop and the shared integration queue their own repair.
    if (!final || result.ok || cancelled || options.host) return result
    return { ...result, next: failureNext(result, label, tag) }
  }
  // Read the tree and cache only after acquiring the lock: a second caller reuses
  // the first caller's receipt instead of queuing a duplicate browser run.
  // Nothing heavy runs when every check is skipped: no reason to wait for another check's lock.
  const result = (final || options.heavy) && !nothingRuns ? await (injected.withHeavyLock ?? withHeavyLock)(runtime, label, perform, { timeoutMs: timeout, signal: options.signal }) : await perform()
  return { result, failedNames, label }
}

// The shell and every child it leaves in the owned group share one lifecycle. A shell's exit
// does not prove its background children exited; clean the group on success and failure too.
async function executeCheck({ command, root, env, timeout, signal, log, progress }) {
  const file = await open(log, 'w', 0o600)
  let tail = '', partial = ''
  const failedTests = new Set(), failedNames = new Set()
  const evidence = { timeouts: 0, others: 0 }
  const collect = (chunk) => {
    progress?.output(chunk.length)
    writeSync(file.fd, chunk)
    const text = chunk.toString().replace(/\x1b\[[0-9;]*m/g, '')
    tail = (tail + text).slice(-4000)
    const lines = (partial + text).split('\n'); partial = lines.pop().slice(-1000)
    for (const line of lines) {
      if (FAILED_LINE.test(line)) {
        // A path below this checkout reads the same in another workspace.
        const name = failedTestName(line.replaceAll(`${root}${path.sep}`, ''))
        if (name) failedNames.add(name)
        if (failedTests.size < 20 && (name || !line.trimStart().startsWith('✖'))) failedTests.add(line.trim().slice(0, 250))
      }
      failureEvidence(line, evidence)
    }
  }
  try {
    return await new Promise((resolve) => {
      const child = spawn(command, { cwd: root, shell: true, detached: process.platform !== 'win32', env, stdio: ['ignore', 'pipe', 'pipe'] })
      let timedOut = false, cancelled = false, forced, finished = false
      const cleanup = { scope: process.platform === 'win32' ? 'process' : 'process-group', signalled: false, escalated: false }
      const kill = (name) => {
        try {
          const sent = process.platform === 'win32' ? child.kill(name) : (process.kill(-child.pid, name), true)
          if (sent) { cleanup.signalled = true; if (name === 'SIGKILL') cleanup.escalated = true }
        } catch {}
      }
      const clean = () => { if (!finished) { kill('SIGTERM'); forced ??= setTimeout(() => kill('SIGKILL'), 2000) } }
      const stop = () => { cancelled = true; clean() }
      const timer = setTimeout(() => { timedOut = true; clean() }, timeout)
      process.on('SIGINT', stop); process.on('SIGTERM', stop)
      signal?.addEventListener('abort', stop, { once: true })
      if (signal?.aborted) stop()
      child.stdout.on('data', collect); child.stderr.on('data', collect)
      child.on('exit', clean)
      const finish = (code) => {
        if (finished) return
        finished = true
        kill('SIGKILL')
        clearTimeout(timer); clearTimeout(forced)
        process.off('SIGINT', stop); process.off('SIGTERM', stop); signal?.removeEventListener('abort', stop)
        failureEvidence(partial, evidence)
        resolve({ code: cancelled || timedOut ? code || 1 : code, timedOut, cancelled, cleanup, failedTests: [...failedTests], failedNames: [...failedNames], evidence, tail: tail.trimEnd().split('\n').slice(-8) })
      }
      child.on('error', () => finish(127))
      child.on('close', (code) => finish(code ?? 1))
    })
  } finally { await file.close() }
}
