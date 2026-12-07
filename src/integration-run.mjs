import { readFile, readdir, open } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { git } from './workspace.mjs'
import { vibeSession } from './vibe-session.mjs'
import { coordView, recordLanded } from './vibe-coord.mjs'
import { readSetting } from './settings.mjs'
import { openIntegration, participantSummary, gateExpired, hostName } from './integration-gate.mjs'
import { readVerification } from './vibe-brief.mjs'
import { runVibeCheck } from './vibe-check.mjs'
import { bumpGate, versionBump } from './version-bump.mjs'
import { validateAgentAcceptance, validateAcceptanceAllocation, summarizeAgentAcceptance } from './agent-acceptance.mjs'
import { SkillPackageError } from './errors.mjs'
import { lintSpec } from './spec-lint.mjs'
import { designOf } from './interactive-state.mjs'
import { prepareSessionWorkspace } from './session-workspace.mjs'
import { prepareWorkspace } from './workspace-prepare.mjs'
import { quoteLine, quoteFields, TASK_ID } from './spec-format.mjs'

const execute = promisify(execFile)
// A failed gate's next step: an environment failure is fixed in the environment, not in code. A cause
// the cohort cannot fix releases the gate instead of holding every later integration. A cancelled or
// timed-out gate keeps its receipts and its original deadline.
const failedNext = (gate) => {
  const checks = gate.checks ?? []
  if (checks.some((entry) => entry.cancelled)) return 'Verification was cancelled. Preserve the candidate and receipts, stop its owned processes and apply the latest user instruction before starting any further check.'
  if (checks.some((entry) => entry.timedOut)) return 'The verification time budget ended. Preserve successful receipts and report failed or not-run coverage and remaining work; further recovery keeps the original deadline instead of restarting the full gate to reset elapsed time.'
  const failed = checks.filter((entry) => !entry.ok), environment = failed.some((entry) => entry.environment)
  const target = gate.path ? `'${gate.path.replaceAll("'", "'\\''")}'` : '<candidate worktree>'
  const repair = `then vibe integration repair --token ${gate.token} --target ${target}. The same deadline and cohort remain.`
  if (!failed.length) return `Fix the failed required acceptance in the candidate worktree and commit, ${repair} Observe the required checks on the repaired candidate SHA.`
  return `${environment ? `The candidate environment failed (ARCH prepare, a command not found, or a missing script/package a command names): fix the environment or the prepare command there — not the implementation — commit (an empty commit when no file changed keeps every cached success), ${repair}${failed.every((entry) => entry.environment) ? '' : ' Repair other failed checks only in failed/affected inputs.'}`
    : `Repair only failed/affected inputs in the candidate worktree, commit, ${repair}`} If this cohort cannot fix it (a participant command that runs only on its own device): vibe integration abandon --token ${gate.token} moves the gate to history (finish does so after the deadline), withdraw that participant, then finish again.`
}
const pending = (reason, gate, extra = {}) => ({ schemaVersion: 1, ok: false, waiting: true, reason, gate, automaticRecheck: false, ...extra })

// A participant's --verify runs wherever the shared candidate is checked, on any device and in another
// worktree. A path in one machine's home, temp directory or checkout (an npx cache, /tmp/<script>) is not
// there: such a command is refused at submission and, recorded by an older version on another device, not run.
// A slash-led word elsewhere (a pattern such as --grep=/api/) is a machine path only where it exists.
const SYSTEM_PATH = /^\/(?:dev|usr|bin|sbin|etc|proc|sys)(?:\/|$)/
const LOCAL_ROOT = /^(?:~|\$HOME|\$\{HOME\})(?:\/|$)|^\/(?:home|Users|root|tmp|private|var\/folders|var\/tmp)(?:\/|$)|^[A-Za-z]:[\\/]/
export function machinePaths(command, { exists = () => false } = {}) {
  const found = new Set()
  for (const [, value] of String(command).matchAll(/(?:^|[\s'"=(<>|;&,])((?:~|\$HOME|\$\{HOME\})(?=[/\s'"]|$)[^\s'"`;|&<>()]*|\/(?!\/)[^\s'"`;|&<>()]+|[A-Za-z]:[\\/][^\s'"`;|&<>()]*)/g)) if (!SYSTEM_PATH.test(value) && (LOCAL_ROOT.test(value) || exists(value))) found.add(value)
  return [...found]
}

// A command whose own script or named package is absent (Node's MODULE_NOT_FOUND for its entry, ENOENT
// or "can't open file" for a file it names) failed for the environment, not the candidate's code. A module
// missing inside the code it runs (an import in a test) is not this: that path is not in the command.
export function targetMissing(command, output, root) {
  const named = new Set(String(command).split(/[\s'"=]+/).filter(Boolean).flatMap((word) => [word, path.resolve(root, word.replace(/^~(?=\/|$)/, os.homedir()))]))
  for (const [, missing] of String(output).matchAll(/(?:Cannot find (?:module|package) |ENOENT[^'\n]*|can't open file )'([^'\n]+)'/g)) if (named.has(missing) || named.has(path.resolve(root, missing))) return missing
  return null
}
// The start of a failed check's log (where a missing entry is reported) and its last lines.
async function failureOutput({ log, tail = [] }) {
  let head = ''
  if (log) {
    const file = await open(log).catch(() => null)
    if (file) try { const { buffer, bytesRead } = await file.read(Buffer.alloc(65536), 0, 65536, 0); head = buffer.toString('utf8', 0, bytesRead) } finally { await file.close() }
  }
  return `${head}\n${tail.join('\n')}`
}

export async function openSessionWorkspace(options = {}, injected = {}) {
  const prepared = await (injected.prepare ?? prepareSessionWorkspace)(options)
  const context = await vibeSession({ ...options, targetRoot: prepared.root })
  const integration = await (await openIntegration(context, injected.store)).register({ tag: prepared.tag, kind: prepared.kind })
  // A new worktree has no ignored dependencies: ARCH prepare runs once here. A failure is reported, not fatal.
  const workspace = prepared.created ? await (injected.prepareWorkspace ?? prepareWorkspace)(prepared.root) : null
  return { schemaVersion: 1, ok: true, ...prepared, integration: participantSummary(integration), sharedVisibility: integration.ok && integration.scope === 'remote', ...(workspace?.steps.length ? { prepare: workspace } : {}) }
}

async function prepareVersion(root, gate) {
  const context = await vibeSession({ targetRoot: root })
  const skipped = bumpGate(context.settings.values, context.branches, 'push')
  if (skipped) return { skipped }
  const bump = await versionBump(root, { base: gate.base, head: (await git(root, ['rev-parse', 'HEAD'])).trim() })
  if (bump.commit) await git(root, ['merge', '--ff-only', '--quiet', bump.commit])
  return bump.version
}

async function localLand(context, gate) {
  const ref = `refs/heads/${gate.land}`
  // Only a fast-forward to the verified candidate; the local land may trail the remote base (push: true, --no-push).
  const tip = (await git(context.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim() || null
  if (tip === gate.candidate) return { ok: true, landed: gate.candidate, mode: 'local' }
  if (tip && (await git(context.root, ['merge-base', '--is-ancestor', tip, gate.candidate], [1])) === null) return pending('land-moved', gate)
  const holder = tip && context.workspace.git.worktrees.find((entry) => entry.branch === gate.land)
  if (holder) {
    if ((await git(holder.path, ['status', '--porcelain', '--untracked-files=all'])).trim()) return pending('land-checkout-dirty', gate)
    await git(holder.path, ['merge', '--ff-only', '--quiet', gate.candidate])
  } else await git(context.root, ['update-ref', ref, gate.candidate, tip ?? '0'.repeat(gate.candidate.length)])
  return { ok: true, landed: gate.candidate, mode: 'local' }
}

// After a landing: the finished tasks it carries leave unlanded (so status stops holding them), and
// the candidate this host made goes (prune-branches) — worktree, local branch and the copy it
// published. A candidate that is not clean or not in land stays and is reported with the reason.
async function settle(context, gate, landed) {
  const coordination = await recordLanded(context, landed).catch((error) => ({ error: error.message }))
  const cleanup = { pruned: [], kept: [] }
  try {
    if (!(await readSetting({ root: context.root }, 'prune-branches'))) return { coordination, cleanup: { skipped: 'prune-branches: false' } }
    if (gate.path && gate.executor?.host === os.hostname() && gate.path !== context.root) {
      const head = (await git(gate.path, ['rev-parse', 'HEAD'], [128]))?.trim()
      if (head && (await git(gate.path, ['status', '--porcelain', '--untracked-files=all'])).trim()) cleanup.kept.push({ path: gate.path, reason: '미커밋 변경이 있어 후보를 보존합니다.' })
      else if (head && (await git(context.root, ['merge-base', '--is-ancestor', head, landed], [1])) === null) cleanup.kept.push({ path: gate.path, reason: '후보 HEAD가 반영 커밋에 없습니다.' })
      else if (head) { await git(context.root, ['worktree', 'remove', '--force', gate.path]); cleanup.pruned.push(gate.path) }
    }
    const branch = gate.branch?.startsWith('integration/') ? gate.branch : null
    if (branch && !cleanup.kept.length && (await git(context.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], [1]))?.trim()) { await git(context.root, ['branch', '-D', branch]); cleanup.pruned.push(branch) }
    if (branch && !cleanup.kept.length && context.remote && (await git(context.root, ['ls-remote', '--heads', context.remote, `refs/heads/${branch}`], [2, 128]))?.trim()) {
      if (await git(context.root, ['push', '--quiet', context.remote, '--delete', branch], [1, 128]) !== null) cleanup.pruned.push(`${context.remote}/${branch}`)
    }
  } catch (error) { cleanup.kept.push({ path: gate.path ?? null, reason: error.message }) }
  return { coordination, cleanup }
}

// What a task declares it touches (null: unknown): its file in this checkout, else on the plan branch.
async function declaredTouches(context, taskId) {
  if (!TASK_ID.test(taskId ?? '')) return null
  const read = (text) => {
    const value = quoteFields(quoteLine(text) ?? '').get('touches')
    return value === '-' ? [] : value ? value.split(/\s+/).filter(Boolean) : null
  }
  for (const directory of ['spec/tasks', 'spec/tasks/done']) {
    const name = (await readdir(path.join(context.root, directory)).catch(() => [])).find((entry) => entry.startsWith(`${taskId}.`) && entry.endsWith('.md'))
    if (name) return read(await readFile(path.join(context.root, directory, name), 'utf8'))
  }
  const plan = context.branches.plan
  for (const ref of plan ? [`refs/heads/${plan}`, ...(context.remote ? [`refs/remotes/${context.remote}/${plan}`] : [])] : []) {
    const listed = await git(context.root, ['ls-tree', '--name-only', ref, 'spec/tasks/', 'spec/tasks/done/'], [128]).catch(() => null)
    const name = listed?.split('\n').find((entry) => path.basename(entry).startsWith(`${taskId}.`) && entry.endsWith('.md'))
    if (name) return read(await git(context.root, ['show', `${ref}:${name}`]))
  }
  return null
}

// Why the coordination branch cannot vouch for the live sessions, without the whole view.
function coordinationCause(peers) {
  const cause = peers.error ? 'coordination-error' : peers.sync?.error ? 'sync-failed' : peers.push?.backoff ? 'push-backoff' : peers.push?.unpublished ? 'unpublished' : 'push-disabled'
  return { cause, coordination: { branch: peers.branch ?? null, ...(peers.error ? { error: peers.error } : {}), sync: peers.sync, push: peers.push },
    nextAction: { 'coordination-error': 'Fix the coordination error, then finish again.', 'sync-failed': 'The coordination branch could not be fetched: check the remote, then finish again.',
      'push-backoff': `The remote is left alone until ${peers.push?.backoff?.until ?? 'the backoff ends'} (${peers.push?.backoff?.reason ?? 'a failure'}): finish again after it.`,
      unpublished: 'This clone holds coordination writes the remote lacks; the next coordination event publishes them (vibe beat --tag <tag>), then finish again.', 'push-disabled': 'SETTINGS coord-push is false, so the remote cannot show every live session: set it to true, then finish again.' }[cause] }
}

export async function finalizeIntegration(options = {}, injected = {}) {
  const now = injected.now ?? Date.now, invocationDeadline = now() + Number(options.timeoutMs ?? 3600000)
  const context = await vibeSession(options)
  if (await designOf(context.workspace)) throw new SkillPackageError('이 checkout은 디자인 중입니다. 디자인을 마친 뒤 통합하세요.')
  if ((await git(context.root, ['status', '--porcelain', '--untracked-files=all'])).trim()) throw new SkillPackageError('미커밋 변경을 보존합니다. 작업 브랜치의 입력을 커밋한 뒤 통합하세요.')
  if (!context.branches.land) return { schemaVersion: 1, ok: true, pending: true, reason: 'land-unset', verified: false, landed: null }
  const store = await openIntegration(context, { prepareCandidate: prepareVersion, ...injected.store })
  // A landing an earlier --no-push held on the local land branch goes out first, as verified.
  if (!options.noPush) {
    const tip = (await git(context.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${context.branches.land}^{commit}`], [1]))?.trim()
    const published = await store.publishHeld(tip)
    if (!published.ok) return { schemaVersion: 1, ...published }
  }
  const status = await store.read()
  if (!status.ok) return { schemaVersion: 1, ...status }
  let gate = status.state.gate, created = false, repaired = false
  // A failed gate past its deadline cannot be repaired: the claim below moves it to history (expired).
  if (gate && !options.repair && gateExpired(gate)) gate = null
  // A verified gate whose candidate land already holds is landed, whoever finishes; then this session claims its own.
  if (gate?.phase === 'verified' && !options.repair) {
    const contained = await store.settleContained(gate)
    if (!contained.ok) return { schemaVersion: 1, ...contained }
    if (!contained.value.none) {
      const settled = await settle(context, gate, contained.value.contained)
      if (gate.owner === options.tag || gate.token === options.token) return { schemaVersion: 1, ok: true, verified: true, gate: contained.value.gate, landed: gate.candidate, contained: contained.value.contained, pushed: null, target: gate.land, scope: contained.scope, ...settled }
      gate = null
    }
  }
  if (!gate) {
    const ready = await store.ready({ tag: options.tag, ...(options.agentChecks === undefined ? {} : { agentChecks: validateAgentAcceptance(options.agentChecks) }), ...(options.verify === undefined ? {} : { verificationCommands: options.verify }) })
    if (!ready.ok) return { schemaVersion: 1, ...ready }
    if (ready.value.alreadyLanded) return { schemaVersion: 1, ok: true, verified: !ready.value.reconciled, alreadyLanded: true, landed: ready.value.landed, scope: ready.scope, pushed: null }
    const peers = await (injected.view ?? coordView)(context, { tag: options.tag })
    if (peers.error || peers.sync?.error || peers.push?.backoff || context.remote && (peers.push?.unpublished || peers.push?.enabled === false)) return pending('coordination-unknown', null, coordinationCause(peers))
    const claimed = await store.claim({ tag: options.tag, active: peers.doc?.active ?? peers.active ?? [], deadline: options.deadline ?? new Date(invocationDeadline).toISOString(),
      ...(options.solo ? { solo: { touches: (task) => declaredTouches(context, task) } } : {}) })
    if (!claimed.ok) return { schemaVersion: 1, ...claimed }
    gate = claimed.value.gate; created = true
  }
  if (gate.owner !== options.tag && gate.token !== options.token) return pending('integration-owned', gate)
  if (options.repair) {
    const changed = await store.repair({ token: gate.token, candidate: (await git(context.root, ['rev-parse', 'HEAD'])).trim(), root: context.root })
    if (!changed.ok) return { schemaVersion: 1, ...changed }
    gate = changed.value.gate; repaired = true
  }
  // A second process cannot infer that a previous checker has exited. In particular it must
  // never replay the full gate merely because its receipt has not arrived yet.
  if (created || repaired) {
    const prepared = repaired ? { ok: true, root: context.root, gate } : await store.candidate(gate.token)
    if (!prepared.ok) return { schemaVersion: 1, ...prepared }
    gate = prepared.gate
    try {
    const verification = await readVerification(prepared.root)
    const agentChecks = validateAgentAcceptance(gate.cohort.flatMap((entry) => entry.agentChecks ?? []).filter((entry) => (entry.stage ?? 'integration') === 'integration'))
    validateAcceptanceAllocation(agentChecks, verification.plan?.checks.map((entry) => entry.id) ?? [])
    const results = []
    const deadline = Math.min(invocationDeadline, gate.deadline ? Date.parse(gate.deadline) : Infinity)
    // The candidate is a new worktree: its dependencies first (ARCH prepare). A failure there is the
    // environment's — reported as such, and no check runs against a half-prepared tree.
    const ready = await (injected.prepareWorkspace ?? prepareWorkspace)(prepared.root, verification.prepare, { signal: options.signal, deadline })
    if (!ready.ok) {
      const cancelled = ready.steps.some((entry) => entry.cancelled), timedOut = ready.steps.some((entry) => entry.timedOut)
      results.push({ ok: false, command: 'workspace prepare', environment: !cancelled && !timedOut, cancelled, timedOut, steps: ready.steps,
        error: cancelled ? 'Candidate preparation was cancelled.' : timedOut ? 'Candidate preparation reached its time budget.'
          : 'The candidate worktree could not be prepared (ARCH prepare): an environment or prepare-command failure, not an implementation defect.' })
    }
    else if ((await git(prepared.root, ['status', '--porcelain', '--untracked-files=all'])).trim()) results.push({ ok: false, command: 'workspace prepare', environment: true, steps: ready.steps, error: 'ARCH prepare changed files the candidate tracks or does not ignore; a prepare command must leave the tree unchanged.' })
    const lint = await (injected.lint ?? lintSpec)({ targetRoot: prepared.root })
    const close = await (injected.closeIssues ?? (async (root) => (await import('./vibe.mjs')).specCloseIssues(root)))(prepared.root)
    if (lint.errors.length || close.length) results.push({ ok: false, command: 'spec close', errors: [...lint.errors, ...close.map((entry) => `${entry.id}: ${entry.reason ?? entry.st}`)] })
    const commands = verification.plan ? verification.plan.checks.some((entry) => entry.tier === 'batch') ? [{ plan: verification.plan.source }] : [] : verification.batch.map((command) => ({ command }))
    const ciCommands = [...verification.ci], normalize = (command) => command.trim().replace(/\s+/g, ' '), notRun = [], here = hostName()
    for (const command of new Set(gate.cohort.flatMap((entry) => entry.verificationCommands ?? []))) {
      const inBatch = verification.batch.some((entry) => normalize(entry) === normalize(command))
      if (verification.ci.some((entry) => normalize(entry) === normalize(command)) && !inBatch) { if (!ciCommands.includes(command)) ciCommands.push(command); continue }
      if (inBatch) continue
      // Recorded on other devices with their own paths: not run here, and reported as not run. Records
      // from older versions carry only the host label.
      const owners = gate.cohort.filter((entry) => entry.verificationCommands?.includes(command)), paths = machinePaths(command)
      if (paths.length && owners.every((entry) => (entry.device ?? entry.host) && (entry.device ?? entry.host) !== here)) notRun.push({ command, reason: 'not-portable', paths, participants: owners.map(({ id, tag, host, device }) => ({ id, tag, device: device ?? host })) })
      else commands.push({ command })
    }
    if (!commands.length && (!verification.declared || verification.partial)) results.push({ ok: false, command: 'verification policy', error: 'No declared batch coverage or explicit exclusion.' })
    const check = injected.check ?? runVibeCheck
    for (const command of commands) {
      if (results.some((entry) => ['spec close', 'workspace prepare'].includes(entry.command))) break
      if (options.signal?.aborted) { results.push({ ok: false, cancelled: true, reason: 'cancelled', ...command }); break }
      const remaining = deadline - now()
      if (remaining <= 0) { results.push({ ok: false, status: 'not-run', timedOut: true, reason: 'integration-deadline', ...command }); break }
      try {
        const receipt = await check({ ...options, targetRoot: prepared.root, timeoutMs: remaining, tag: gate.token.replaceAll('-', '').slice(0, 8), tier: 'batch', integrationToken: gate.token, diffBase: gate.base, host: true, ...(command.plan ? { plan: command.plan } : {}) }, command.command)
        // A tool the candidate does not have (the shell's 127) is the environment's: the rest of a
        // long gate would only fail the same way, so it stops here.
        const missing = receipt.exitCode === 127 || (receipt.checks ?? []).some((entry) => entry.exitCode === 127)
        // A script or package the command itself names is absent here: the environment's too, but the
        // other commands still run.
        let absent = null
        if (!missing && !receipt.ok && !receipt.timedOut && !receipt.cancelled && !receipt.stale) {
          for (const entry of receipt.checks ? receipt.checks.filter((item) => item.status === 'failed' && !item.timedOut && !item.stale) : [{ command: command.command, log: receipt.log, tail: receipt.tail }]) {
            absent ??= entry.command ? targetMissing(entry.command, await failureOutput(entry), prepared.root) : null
          }
        }
        results.push({ command: command.command ?? `verification-plan:${command.plan}`, ...receipt, ...(missing || absent ? { environment: true } : {}), ...(absent ? { missingTarget: absent } : {}) })
        if (missing) break
      } catch (error) {
        const cancelled = Boolean(error.cancelled || options.signal?.aborted), timedOut = Boolean(error.timedOut)
        results.push({ ok: false, command: command.command ?? command.plan, error: error.message,
          ...(cancelled || timedOut ? { status: 'not-run', cancelled, timedOut } : {}) })
        if (cancelled || timedOut) break
      }
    }
    const actual = (await git(prepared.root, ['rev-parse', 'HEAD'])).trim()
    if (actual !== gate.candidate || (await git(prepared.root, ['status', '--porcelain', '--untracked-files=all'])).trim()) results.push({ ok: false, stale: true, command: 'immutable candidate', error: 'Candidate changed during verification.' })
    const saved = await store.checked(gate.token, results, agentChecks, { ciCommands, notRun })
    if (!saved.ok) return { schemaVersion: 1, ...saved }
    gate = saved.value.gate
    } catch (error) {
      const failed = await store.checked(gate.token, [{ ok: false, command: 'candidate preflight', error: error.message }], gate.agentChecks ?? [])
      if (!failed.ok) return { schemaVersion: 1, ...failed }
      gate = failed.value.gate
    }
  }
  if (!['waiting-agent', 'verified'].includes(gate.phase)) return pending(`integration-${gate.phase}`, gate, { nextAction: gate.phase === 'failed' ? failedNext(gate) : 'Inspect the owning process; absence or elapsed time never authorizes replay.' })
  const acceptance = summarizeAgentAcceptance(gate.agentChecks, { stage: 'integration', candidate: gate.candidate })
  if (gate.phase === 'waiting-agent' || !acceptance.verified) return pending('waiting-agent', gate, { acceptance, nextAction: 'Run the listed acceptance checks with a capable computer-use host, submit exact-candidate observations with vibe integration accept --file <JSON>, then finish. Do not add another automated E2E suite.' })
  if (gate.via === 'pr' && options.noPush) return pending('waiting-publication', gate, { verified: true, nextAction: 'Verified; --no-push opens no pull request. Run vibe integration finish without --no-push to open it. Do not rerun full verification.' })
  if (gate.via === 'pr') {
    const merged = await store.settleMergedPR(gate.token)
    if (merged.ok) return { schemaVersion: 1, ok: true, verified: true, gate: merged.value.gate, version: gate.version, landed: gate.candidate, merged: merged.value.merged, pushed: null, target: gate.land, scope: merged.scope, acceptance, ...await settle(context, gate, gate.candidate) }
    if (merged.reason !== 'waiting-pr') return { schemaVersion: 1, ...merged }
    if (!context.branches.push && context.branches.via !== 'pr') return pending('waiting-publication', gate, { verified: true, requiresPr: true })
    const result = await (injected.pr ?? (async () => {
      await git(context.root, ['push', '--quiet', context.remote, `${gate.candidate}:refs/heads/${gate.branch}`])
      try { return { pr: (await execute('gh', ['pr', 'create', '--base', gate.land, '--head', gate.branch, '--fill'], { cwd: gate.path, encoding: 'utf8', env: { ...process.env, GH_PROMPT_DISABLED: '1' } })).stdout.trim() } }
      catch { return { pr: (await execute('gh', ['pr', 'view', gate.branch, '--json', 'url', '--jq', '.url'], { cwd: gate.path, encoding: 'utf8' })).stdout.trim() } }
    }))()
    return pending('waiting-pr', gate, { verified: true, ...result })
  }
  if (context.remote && !context.branches.push && !options.noPush) return pending('waiting-publication', gate, { verified: true, nextAction: 'The candidate is verified; code publication is disabled. Preserve it and publish only when authorized. Do not rerun full verification.' })
  const completed = await store.complete({ token: gate.token, candidate: gate.candidate }, { localLand: (entry) => (injected.localLand ?? localLand)(context, entry), hold: Boolean(options.noPush) })
  if (!completed.ok) return { schemaVersion: 1, ...completed }
  const contained = completed.value.contained ?? null
  const settled = await settle(context, gate, contained ?? gate.candidate)
  const held = Boolean(completed.value.held)
  // What only the landed commit's CI can show: never waited for here, handed on as work after landing.
  const postLand = validateAgentAcceptance(gate.cohort.flatMap((entry) => entry.agentChecks ?? []).filter((entry) => entry.stage === 'post-land' && entry.status !== 'pass')).map(({ id, scenario, owner }) => ({ id, scenario, owner }))
  return { schemaVersion: 1, ok: true, verified: true, gate: completed.value.gate, version: gate.version, landed: gate.candidate, pushed: context.remote && context.branches.push && !options.noPush && !contained ? gate.candidate : null, ...(contained ? { contained } : {}), target: gate.land, scope: completed.scope, acceptance, ...settled,
    ...(postLand.length ? { postLand, postLandAction: 'Observe each post-land check on the landed commit (vibe ci wait --commit <landed>) and record it in the report checks.' } : {}),
    ...(held ? { held: true, nextAction: `Landed on the local ${gate.land} only (--no-push). The next vibe integration finish or vibe push publishes it as verified.` } : {}),
    ...(gate.notRun?.length ? { notRun: gate.notRun } : {}),
    ...(gate.ciCommands?.length ? { ci: { ok: false, outcome: 'pending', commands: gate.ciCommands } } : {}) }
}

export async function vibeIntegration(options = {}, injected = {}) {
  const machine = (options.verify ?? []).flatMap((command) => machinePaths(command, { exists: existsSync }))
  if (machine.length) throw new SkillPackageError('--verify 명령에 이 기기에만 있는 경로가 있습니다. 공유 통합 후보는 다른 기기·worktree에서 검사하므로 저장소 기준 상대 경로나 PATH의 설치된 명령(예: gusta lint)으로 바꾸세요.', machine)
  const context = await vibeSession(options), store = await openIntegration(context, injected.store)
  if (options.step === 'status') return { schemaVersion: 1, ...await store.read() }
  if (options.step === 'close') return { schemaVersion: 1, ...await store.end({ tag: options.tag, reason: options.reason ?? 'session-closed' }) }
  if (options.step === 'withdraw') {
    if (!options.participant && !options.tag) throw new SkillPackageError('vibe integration withdraw --participant <id> (vibe integration status의 id) 또는 이 checkout 세션의 --tag <tag>')
    return { schemaVersion: 1, ...await store.withdraw({ participant: options.participant, tag: options.tag, ...(options.reason ? { reason: options.reason } : {}) }) }
  }
  if (options.step === 'ready') {
    const value = options.file ? JSON.parse(await readFile(path.resolve(options.file), 'utf8')) : options.agentChecks
    return { schemaVersion: 1, ...await store.ready({ tag: options.tag, ...(value === undefined ? {} : { agentChecks: validateAgentAcceptance(Array.isArray(value) ? value : value.checks) }), ...(options.verify === undefined ? {} : { verificationCommands: options.verify }) }) }
  }
  if (options.step === 'abandon') {
    if (!options.token) throw new SkillPackageError('vibe integration abandon --token <token> (vibe integration status의 gate.token) [--reason <text>]')
    const released = await store.abandon({ token: options.token, ...(options.reason ? { reason: options.reason } : {}) })
    if (!released.ok) return { schemaVersion: 1, ...released }
    const { token, phase, from, candidate, cohort = [] } = released.value.gate
    return { schemaVersion: 1, ok: true, gate: { token, phase, from, candidate, cohort: cohort.map(({ id, tag, host }) => ({ id, tag, host })) }, ...(released.value.unchanged ? { unchanged: true } : {}), scope: released.scope,
      nextAction: 'The gate and its receipts are in history; cached successes stay reusable. Withdraw a participant that cannot pass here (vibe integration withdraw --participant <id>), then vibe integration finish claims a fresh candidate.' }
  }
  if (options.step === 'accept') {
    const receipt = JSON.parse(await readFile(path.resolve(options.file ?? ''), 'utf8'))
    const checks = validateAgentAcceptance(receipt.checks)
    if (!receipt.token || !receipt.candidate || checks.some((entry) => entry.candidate !== receipt.candidate)) throw new SkillPackageError('agent 인수검증에는 token·정확한 candidate와 일치하는 관측 증거가 필요합니다.')
    const current = await store.read(), gate = current.state?.gate
    if (!current.ok || !gate || gate.token !== receipt.token || gate.candidate !== receipt.candidate) throw new SkillPackageError('인수검증 대상이 현재 고정 통합 후보와 다릅니다.')
    const verification = await readVerification(gate.path && gate.executor?.host === os.hostname() ? gate.path : context.root)
    validateAcceptanceAllocation(checks, verification.plan?.checks.map((entry) => entry.id) ?? [])
    const saved = await store.accept({ ...receipt, checks })
    return { schemaVersion: 1, ...saved, ...(saved.ok && saved.value.gate.phase === 'failed' ? { nextAction: failedNext(saved.value.gate) } : {}) }
  }
  if (options.step === 'finish' || options.step === 'repair') return finalizeIntegration({ ...options, ...(options.step === 'repair' ? { repair: true } : {}) }, injected)
  throw new SkillPackageError('vibe integration status|ready|finish|close --tag <tag>, withdraw --participant <id>, repair|abandon --token <token>, 또는 accept --file <JSON>')
}
