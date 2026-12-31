import { readFile, open, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { git } from './workspace.mjs'
import { vibeSession } from './vibe-session.mjs'
import { coordView, recordLanded } from './vibe-coord.mjs'
import { readSetting } from './settings.mjs'
import { openIntegration, participantSummary, gateExpired, executorGone, gateQuiet, gateSilent, gateObserving, acceptanceView, integrationAttention, finishCommand, hostName } from './integration-gate.mjs'
import { readVerification, verificationTiers } from './vibe-brief.mjs'
import { runVibeCheck } from './vibe-check.mjs'
import { bumpGate, releaseGate, versionBump } from './version-bump.mjs'
import { yymmdd } from './spec-format.mjs'
import { validateAgentAcceptance, validateAcceptanceAllocation, summarizeAgentAcceptance } from './agent-acceptance.mjs'
import { SkillPackageError } from './errors.mjs'
import { lintSpec } from './spec-lint.mjs'
import { designOf } from './interactive-state.mjs'
import { prepareSessionWorkspace } from './session-workspace.mjs'
import { publishSessionBranch, runRemote, workCopyRefusal } from './session-publish.mjs'
import { PUSH_REPORT, recordPush } from './push-record.mjs'
import { mergeSession, openIntegrationBranch, outsideIntegration, reviewHold, unfinishedWork } from './integration-branch.mjs'
import { openClosing, takeLanding, landedCommits, closingEnd, closingMs, handEntry, enterWaiting, enterHere, dropEntered } from './integration-closing.mjs'
import { mergeCheckout } from './git-merge.mjs'
import { commitTree } from './commit-tree.mjs'
import { heldSecrets, leakedCommits } from './secret-guard.mjs'
import { prepareWorkspace, runCheckCommand } from './workspace-prepare.mjs'
import { STALE_MINUTES, REFRESH_MINUTES, inboxEntries, requestEntries } from './coord-doc.mjs'
import { canonicalDestination, worktreeHome } from './work-runtime.mjs'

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
  const repair = `A repair unit commits the scoped change. The host rechecks the same cohort and deadline with vibe integration repair --token ${gate.token} --target ${target}.`
  if (!failed.length) return `Required acceptance failed. ${repair} Observation must cover the repaired candidate SHA.`
  if (failed.every((entry) => entry.failure === 'timeout')) return `Only test timeouts failed${failed.every((entry) => entry.reran) ? ', again when the command ran once more alone' : ''} (no assertion failed): ${failed.map((entry) => entry.command).join('; ')}. The owner can request a retry under lower load within the original deadline. ${repair}`
  const cause = environment ? 'The candidate environment failed (ARCH prepare, a command not found, or a missing script/package): the owner checks the environment, not the implementation.' : 'The failed checks need a repair unit for failed or affected inputs.'
  return `${cause} ${repair} If this cohort cannot fix it, the owner can release it with vibe integration abandon --token ${gate.token} and withdraw the affected participant.`
}
// The same for a closing that is over: its gate is free, so the next finish starts a new one.
const CLOSING_ENDS = {
  cancelled: 'Verification was cancelled: apply the latest user instruction before starting any further check.',
  'no-time': 'The verification time budget ended: the original deadline leaves no room for a repair and its check.',
  environment: 'The candidate environment failed (ARCH prepare, a command not found, or a missing script/package): the owner checks the environment, not the implementation.',
  'no-progress': 'Two repairs in a row left as many failures as before.',
  'no-units': 'The unit budget leaves no repair.',
  stopped: 'The run was stopped before a repair.',
  parked: 'The repair is parked.',
  unfinished: 'The full check failed on what was merged before, and this session has unfinished work, so it cannot repair that candidate.',
  'not-repairable': 'A repair unit cannot fix this failure (test timeouts alone, a failed observation, or a check that did not run).',
  unreviewed: 'A review holds the repair, so it stays on its session branch and is not checked.',
  conflict: 'Land and the merged work conflict: merge land into a session branch, resolve it and merge again.',
}
// A closing that ends without a landing gives its gate back, so no other session waits for it. Land has
// not moved, and the work stays on the integration branch. When the record cannot be written, the gate
// goes at its deadline.
export async function endClosing(context, result, why, injected = {}) {
  const gate = result.gate, branch = context.branches.integration
  if (!gate?.closing) return { ...result, ended: why, nextAction: `${CLOSING_ENDS[why]} ${result.nextAction ?? ''}`.trim() }
  const freed = await (await openIntegration(context, injected.store)).abandon({ token: gate.token, reason: `closing-${why}` })
  return { ...result, ended: why, released: freed.ok, nextAction: `${CLOSING_ENDS[why]} Nothing landed, and the work with its repairs stays on ${branch}. ${freed.ok ? 'The gate is free' : `The gate could not be released (${freed.reason}) and is free after its deadline`}: once the cause is gone, vibe integration finish closes ${branch} again.` }
}
async function endFailed(options, result, injected) {
  if (result.reason === 'integration-conflict') {
    const context = await vibeSession(options), { gate } = (await (await openIntegration(context, injected.store)).read()).state ?? {}
    return gate?.token === result.token && gate.closing ? endClosing(context, { ...result, gate }, 'conflict', injected) : result
  }
  if (result.reason !== 'integration-failed' || result.gate?.phase !== 'failed') return result
  const why = closingEnd(result.gate, (injected.now ?? Date.now)())
  return why && (result.gate.closing || why === 'no-progress') ? endClosing(await vibeSession(options), result, why, injected) : result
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
  // A pull request merged since is on record before this session starts from the integration branch.
  await settleBefore(await vibeSession(options).catch(() => null), injected)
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
  const ref = `refs/heads/${gate.land}`, { landed } = gate
  // Only a fast-forward to the verified candidate (or its merge with planning); the local land may trail the remote base (push: true, --no-push).
  const tip = (await git(context.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim() || null
  if (tip === landed) return { ok: true, landed, mode: 'local' }
  if (tip && (await git(context.root, ['merge-base', '--is-ancestor', tip, landed], [1])) === null) return pending('land-moved', gate)
  const holder = tip && context.workspace.git.worktrees.find((entry) => entry.branch === gate.land)
  if (holder) {
    if ((await git(holder.path, ['status', '--porcelain', '--untracked-files=all'])).trim()) return pending('land-checkout-dirty', gate)
    await git(holder.path, ['merge', '--ff-only', '--quiet', landed])
  } else await git(context.root, ['update-ref', ref, landed, tip ?? '0'.repeat(landed.length)])
  return { ok: true, landed, mode: 'local' }
}

// A local landing (push: false, or --no-push) moves this clone's land only. Under the rule of every
// work copy (SETTINGS session-push) the landed commits go to the remote too, before the shared
// record says landed: on this checkout's branch, fast-forwarded to them as a loop does, or — when
// the checkout cannot take them (another cohort's candidate, uncommitted edits, a protected or
// diverged branch) — on the candidate's own branch. Never on land. With nothing to send (no remote,
// session-push off) the checkout stays where it is. A failed copy is reported and the landing stands.
async function copyLanding(context, gate) {
  const { root } = context, { landed } = gate, candidate = { ...context, branch: gate.branch ?? `integration/${gate.token}` }
  if (workCopyRefusal(candidate)) return publishSessionBranch(candidate, { head: landed })
  let copy = null
  if (!workCopyRefusal(context) && !(await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim() && (await git(root, ['merge-base', '--is-ancestor', 'HEAD', landed], [1])) !== null) {
    await git(root, ['merge', '--ff-only', '--quiet', landed])
    copy = await publishSessionBranch(context, { head: landed })
  }
  if (!copy || copy.reason === 'not-a-session-branch' || /rejected|non-fast-forward|fetch first|stale info/i.test(copy.error ?? '')) copy = await publishSessionBranch(candidate, { head: landed })
  return copy.pushed || !copy.head ? copy : { ...copy, next: `git push ${copy.remote} ${landed}:refs/heads/${copy.branch}` }
}

// After a landing: the finished tasks it carries leave unlanded (so status stops holding them), and
// the candidate this host made goes (prune-branches) — worktree, local branch and the copy it
// published. A candidate that is not clean or not in land stays and is reported with the reason,
// and so does a remote candidate branch that is a local landing's only copy off this device.
async function settle(context, gate, landed, copy = null) {
  const { syncLandedTaste } = await import('./taste.mjs')
  const taste = await syncLandedTaste(context, landed, gate.land)
  const coordination = await recordLanded(context, landed).catch((error) => ({ error: error.message }))
  return { ...(taste && { taste }), coordination, cleanup: await cleanCandidate(context, gate, landed, copy) }
}
// keep: a remote branch that stays.
async function cleanCandidate(context, gate, landed, copy = null, keep = null) {
  const cleanup = { pruned: [], kept: [] }
  try {
    if (!(await readSetting({ root: context.root }, 'prune-branches'))) return { skipped: 'prune-branches: false' }
    if (gate.path && gate.executor?.host === os.hostname() && gate.path !== context.root) {
      const head = (await git(gate.path, ['rev-parse', 'HEAD'], [128]))?.trim()
      if (head && (await git(gate.path, ['status', '--porcelain', '--untracked-files=all'])).trim()) cleanup.kept.push({ path: gate.path, reason: '미커밋 변경이 있어 후보를 보존합니다.' })
      else if (head && (await git(context.root, ['merge-base', '--is-ancestor', head, landed], [1])) === null) cleanup.kept.push({ path: gate.path, reason: '후보 HEAD가 반영 커밋에 없습니다.' })
      else if (head) { await git(context.root, ['worktree', 'remove', '--force', gate.path]); cleanup.pruned.push(gate.path) }
    }
    const branch = gate.branch?.startsWith('integration/') ? gate.branch : null
    if (branch && !cleanup.kept.length && (await git(context.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], [1]))?.trim()) { await git(context.root, ['branch', '-D', branch]); cleanup.pruned.push(branch) }
    if (branch && branch !== keep && !cleanup.kept.length && context.remote && !(copy && !(copy.pushed && copy.branch !== branch)) && (await git(context.root, ['ls-remote', '--heads', context.remote, `refs/heads/${branch}`], [2, 128]))?.trim()) {
      if (await git(context.root, ['push', '--quiet', context.remote, '--delete', branch], [1, 128]) !== null) cleanup.pruned.push(`${context.remote}/${branch}`)
    }
  } catch (error) { cleanup.kept.push({ path: gate.path ?? null, reason: error.message }) }
  return cleanup
}

// The Git host of the pull requests, GitHub through gh. open() → its URL, also when one is open for the
// branch already. state() → { state: OPEN|CLOSED|MERGED, commit: the merge, head }.
const githubPulls = ({ root }) => {
  const gh = async (args) => (await execute('gh', ['pr', ...args], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } })).stdout.trim()
  return {
    async open({ branch, land, title, body }) {
      try { return (await gh(['create', '--base', land, '--head', branch, '--title', title, '--body', body])).split('\n').pop() } catch (error) {
        return gh(['view', branch, '--json', 'url', '--jq', '.url']).catch(() => { throw error })
      }
    },
    async state({ pr, branch }) {
      const seen = JSON.parse(await gh(['view', pr ?? branch, '--json', 'state,mergeCommit,headRefOid']))
      return { state: seen.state, commit: seen.mergeCommit?.oid ?? null, head: seen.headRefOid }
    },
  }
}
// The open pull request of the closings as its Git host and land show it now. Once merged, the landing is
// recorded, its tasks leave unlanded and the integration branch takes land in. Closed without a merge,
// its work is merged but not on land again, and the next closing opens a new one.
// Returns { none } | { open } | { closed } | { landed, ... }, or ok: false while nobody can tell.
export async function settlePull(context, injected = {}) {
  const store = await openIntegration(context, injected.store), host = injected.pr ?? githubPulls(context)
  const seen = await store.inspectPull(host.state)
  if (!seen.ok || seen.value.none || seen.value.open) return seen.ok ? seen.value : seen
  if (seen.value.closed) {
    const { branch, pr } = seen.value.closed, ended = await store.endPull({ branch })
    return ended.ok ? { closed: { branch, pr } } : ended
  }
  const { pull, head, commit, direct } = seen.value.landed, { land } = pull.gate
  // A squash or rebase merge has the content without the history, so merging land would meet each of its
  // changes twice. One commit with both as parents and land's content joins them before land comes in.
  let bridge = null, integrationBranch
  try {
    const tip = direct ? null : (await openIntegrationBranch(context, injected, { create: false }))?.tip
    if (tip && await git(context.root, ['merge-base', '--is-ancestor', commit, tip], [1]) === null) bridge = await commitTree(context.root, (await git(context.root, ['rev-parse', `${commit}^{tree}`])).trim(), [head.candidate, commit], `Join the merged pull request on ${land} with its checked commit`)
    const { advanceBranch } = await import('./vibe.mjs')
    integrationBranch = await takeLanding(context, bridge ?? commit, { advance: (name, next) => advanceBranch(context, name, next) }, injected)
  } catch (error) { integrationBranch = { ok: false, branch: context.branches.integration, reason: 'error', error: String(error.stderr || error.message).trim().slice(-400) } }
  const ended = await store.endPull({ branch: pull.branch, landed: { head, commit }, bridge })
  if (!ended.ok) return ended
  return { landed: commit, candidate: head.candidate, pr: pull.pr, integrationBranch, ...await settle(context, { ...pull.gate, branch: pull.branch }, commit) }
}
// The same before a session starts or merges. What fails here is tried again by the next one.
const settleBefore = async (context, injected) => context?.branches.via === 'pr' && !context.yammy && context.remote ? settlePull(context, injected).catch(() => null) : null

// A verified closing pushes its checked commit to the pull request and ends: the owner merges it. While
// one is open the same branch moves forward, never by force.
// head: the candidate with its waiting release entries, the commit the pull request gets.
async function openPull(context, store, gate, head, injected) {
  const host = injected.pr ?? githubPulls(context), { integration } = context.branches, { land, candidate } = gate
  const remoteGit = injected.remote ?? ((args) => runRemote(context, args))
  const failed = (error, pr) => pending('waiting-publication', gate, { verified: true, ...(pr ? { pr } : {}), error: String(error?.stderr || error?.message || error).trim().slice(-400),
    nextAction: `The candidate is verified, and its pull request into ${land} could not be ${pr ? 'moved forward' : 'opened'} (error). Fix that, then run vibe integration finish again: it does not repeat the checks. Do not force-push.` })
  if ((await leakedCommits(context.root, null, head, await (injected.secrets ?? heldSecrets)(context.root), { remote: context.remote })).length) return pending('secret-leak', gate, { verified: true, nextAction: 'A commit of the candidate holds a secret value. Nothing was pushed: take the value out of the history first.' })
  for (let attempt = 1; ; attempt++) {
    // One that was merged or closed during the check takes no newer commit.
    const settled = await settlePull(context, injected)
    if (settled.ok === false) return { schemaVersion: 1, ...settled }
    const open = settled.open ?? null, branch = open?.branch ?? gate.branch
    let pr = open?.pr ?? null
    try {
      const report = await remoteGit(['push', PUSH_REPORT, '--no-follow-tags', context.remote, `${head}:refs/heads/${branch}`])
      await recordPush({ root: context.root, remote: context.remote, branch, commit: head, report })
      if (!open) pr = await host.open({ branch, land, candidate: head, title: `Merge ${integration} into ${land}`, body: `The checked work of ${integration}. A later closing moves this pull request forward while it is open.` })
    } catch (error) { return failed(error, pr) }
    const handed = await store.handToPull({ token: gate.token, candidate, branch, pr, moves: Boolean(open) })
    if (!handed.ok && handed.reason === 'pull-request-changed' && attempt < 3) continue
    if (!handed.ok) return { schemaVersion: 1, ...handed }
    // The pull request holds the entries too: its head in the record is the commit that was pushed.
    if (head !== candidate) {
      await store.transaction((state) => {
        if (state.pull?.branch === branch) state.pull.heads = state.pull.heads.map((entry) => entry.candidate === candidate ? { ...entry, candidate: head } : entry)
        return {}
      })
      await dropEntered(context, store, head, injected.store).catch(() => {})
    }
    return pending('waiting-pr', gate, { verified: true, pr, pullRequest: { pr, branch, candidate, ...(head === candidate ? {} : { head }), moved: Boolean(open) }, cleanup: await cleanCandidate(context, gate, head, null, branch), nextAction: pullNext(handed.value.pull) })
  }
}
const pullNext = ({ pr, branch, gate }) => `The checked work waits in the pull request ${pr ?? branch}, and no session waits for it. The owner merges it into ${gate.land}; the next session or vibe status then records the landing.`

// ARCH agent-runner: the project's own command that executes agent acceptance on the candidate with
// nobody present (a browser script, a headless agent with browser tools). It reads the open checks
// (GUSTA_AGENT_CHECKS), writes what it observed (GUSTA_AGENT_RESULTS: {checks:[{id,status,observed,
// evidence}]}) and keeps its captures under GUSTA_AGENT_EVIDENCE. The gate owner records only what
// it reports as observed; a check it leaves out stays not-run for a host or the owner.
export async function runAgentRunner({ context, store, gate, root, command, deadline = Infinity, signal }, injected = {}) {
  const now = injected.now ?? Date.now
  const todo = acceptanceView(gate).filter((entry) => entry.open && !entry.conflict && !['human', 'unit'].includes(entry.kind) && !(gate.runner?.attempted ?? []).includes(entry.id))
  if (!command || !todo.length) return { gate, ran: false }
  const directory = path.join(context.runtime, 'integration', gate.token), evidence = path.join(directory, 'evidence')
  await mkdir(evidence, { recursive: true })
  const input = path.join(directory, 'agent-checks.json'), output = path.join(directory, 'agent-results.json'), log = path.join(directory, 'agent-runner.log')
  const definitions = gate.agentChecks.filter((entry) => todo.some((item) => item.id === entry.id))
  await writeFile(input, `${JSON.stringify({ schemaVersion: 1, token: gate.token, candidate: gate.candidate, land: gate.land, checks: definitions }, null, 2)}\n`)
  await rm(output, { force: true })
  let failure = null, out = {}
  const remaining = deadline - now()
  if (remaining <= 0) failure = { timedOut: true, message: 'integration deadline' }
  else try { out = await (injected.run ?? runCheckCommand)(command, { cwd: root, env: { ...process.env, GUSTA_TIER: 'agent-runner', GUSTA_AGENT_CHECKS: input, GUSTA_AGENT_RESULTS: output, GUSTA_AGENT_EVIDENCE: evidence, GUSTA_CANDIDATE: gate.candidate }, timeout: Number.isFinite(remaining) ? remaining : 0, signal }) }
  catch (error) { failure = error; out = error }
  await writeFile(log, `${out.stdout ?? ''}\n${out.stderr ?? ''}`).catch(() => {})
  const reported = await readFile(output, 'utf8').then(JSON.parse).catch(() => null)
  const accepted = [], problems = []
  if ((await git(root, ['rev-parse', 'HEAD'])).trim() !== gate.candidate || (await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim()) problems.push('the runner changed files the candidate tracks or does not ignore, so what it saw is not the candidate')
  else for (const item of Array.isArray(reported?.checks) ? reported.checks : []) {
    const definition = definitions.find((entry) => entry.id === item?.id)
    if (!definition || !['pass', 'fail'].includes(item.status)) continue
    try { accepted.push(...validateAgentAcceptance([{ ...definition, status: item.status, observed: item.observed, evidence: item.evidence, reason: '', candidate: gate.candidate }])) }
    catch (error) { problems.push(`${item.id}: ${error.message}`) }
  }
  if (!reported && !problems.length) problems.push(failure?.timedOut ? 'the runner reached the gate deadline' : failure?.cancelled ? 'the runner was cancelled' : failure ? `the runner failed without results: ${String(failure.message).slice(0, 200)}` : 'the runner wrote no results (GUSTA_AGENT_RESULTS)')
  let current = gate
  if (accepted.length) {
    const saved = await store.accept({ token: gate.token, candidate: gate.candidate, checks: accepted })
    if (!saved.ok) return { gate, ran: true, error: saved.reason }
    current = saved.value.gate
  }
  // A cancelled run was not an attempt: the next finish gives the runner the same checks again.
  const noted = await store.noteRunner(gate.token, { command, at: new Date(now()).toISOString(), ok: !problems.length, attempted: failure?.cancelled ? [] : todo.map((entry) => entry.id), observed: accepted.map(({ id, status }) => ({ id, status })), log, ...(problems.length ? { error: problems.join('; ').slice(0, 600) } : {}) })
  return { gate: noted.ok ? noted.value.gate : current, ran: true }
}

// The accept file an owner fills in for what is still open: every open check with its definition, the
// exact candidate and the observations other sessions proposed. Outside the tree (runtime), so the
// checkout stays clean for finish.
async function writeAcceptFile(context, gate, target = null) {
  const open = acceptanceView(gate).filter((entry) => entry.open)
  if (!open.length) return null
  const file = target ? path.resolve(target) : path.join(context.runtime, 'integration', gate.token, 'accept.json')
  await mkdir(path.dirname(file), { recursive: true })
  const checks = gate.agentChecks.filter((entry) => open.some((item) => item.id === entry.id)).map((entry) => {
    const seen = open.find((item) => item.id === entry.id)
    return { ...entry, status: 'not-run', observed: '', evidence: [], candidate: gate.candidate, reason: entry.reason || 'fill in status (pass|fail), observed and evidence', ...(seen.proposals.length ? { proposals: seen.proposals.map(({ status, observed, evidence, by }) => ({ status, observed, evidence, by: by.tag })) } : {}) }
  })
  await writeFile(file, `${JSON.stringify({ token: gate.token, candidate: gate.candidate, checks }, null, 2)}\n`)
  return file
}
const waitingAgent = async (context, gate, extra = {}) => {
  const [attention] = integrationAttention({ gate, participants: {} }), acceptFile = await writeAcceptFile(context, gate).catch(() => null)
  return pending('waiting-agent', gate, { ...extra, attention: [attention], ...(acceptFile ? { acceptFile } : {}),
    nextAction: `Required acceptance is still open on candidate ${gate.candidate}. A session that can observe it submits its own observation with vibe integration propose --tag <tag> --file <JSON> (the gate owner: vibe integration accept --file <JSON>); the owner then runs ${attention?.commands?.[0]?.split('    #')[0] ?? `vibe integration approve --token ${gate.token}`}. No session waits for it: ${gate.closing ? 'when newer work is merged, the next closing takes this work and its open checks over' : 'this session can end, and its work stays on its own branch'}. Do not add another automated E2E suite.` })
}
// Keeps the gate signalled while this process works on it, so that no session on another device takes it
// over. The wall clock decides, not a long timer: that one stands still while the machine sleeps. What
// cannot be written is tried again a minute later. Returns stop(), which waits for a write in progress.
function keepSignal(store, token, { now, everyMs = 60000 }) {
  let last = now(), writing = null
  const timer = setInterval(() => {
    if (writing || now() - last < REFRESH_MINUTES * 60000) return
    const at = now()
    writing = store.signal(token).then((written) => { if (written.ok) last = at }, () => {}).finally(() => { writing = null })
  }, everyMs)
  timer.unref()
  return async () => { clearInterval(timer); await writing }
}
// Whether this clone has the candidate commit, fetched from its published branch when it can be.
async function hasCandidate(context, gate) {
  const has = async () => Boolean((await git(context.root, ['rev-parse', '--verify', '--quiet', `${gate.candidate}^{commit}`], [1, 128]))?.trim())
  if (await has()) return true
  if (context.remote && gate.branch) await git(context.root, ['fetch', '--quiet', '--no-tags', context.remote, `refs/heads/${gate.branch}`], [1, 128]).catch(() => {})
  return has()
}
// The candidate commit as a worktree on this machine: the gate's own, or (another device's gate) a
// detached checkout of its published candidate. null when the commit cannot be had here.
async function candidateHere(context, gate) {
  if (gate.path && gate.executor?.host === os.hostname() && existsSync(gate.path) && (await git(gate.path, ['rev-parse', 'HEAD'], [128]))?.trim() === gate.candidate) return { root: gate.path, temporary: false }
  if (!await hasCandidate(context, gate)) return null
  const directory = await canonicalDestination(path.join(worktreeHome(context.workspace, context.root), `integration-${gate.token}-observe`))
  if (!existsSync(directory)) await git(context.root, ['worktree', 'add', '--quiet', '--detach', directory, gate.candidate])
  return { root: directory, temporary: true }
}

// The end of a session (vibe integration finish, a loop's close, vibe push): its last merge into the
// integration branch and, when no other session works, the closing (ARCH-30). The result is one of
//   landed: this call landed the verified candidate, or land holds the work already (alreadyLanded)
//   merged without landed: the work is on the integration branch and working names who goes on
//   ok: false: reason and nextAction
export async function finalizeIntegration(options = {}, injected = {}) {
  const now = injected.now ?? Date.now, until = Math.min(now() + Number(options.timeoutMs ?? 3600000), options.deadline ? Date.parse(options.deadline) : Infinity)
  let sessionBranch
  const submitted = (receipt) => { sessionBranch = receipt }, earlierLandings = []
  let result = await endFailed(options, await finishCandidate(options, injected, submitted), injected)
  for (;;) {
    // A closing that waits for an observation gives way to work merged while it ran, unless the caller named it.
    // One that opened its pull request is over as well: the next one moves that forward.
    const lands = result.ok && result.gate?.closing && result.landed, opens = result.reason === 'waiting-pr' && result.gate?.closing, waits = !lands && !options.token && result.reason === 'waiting-agent' && result.gate?.closing
    if (!lands && !opens && !waits) break
    if (lands || opens) result = { ...result, ...await receiveLanding(options, result, injected) }
    const again = await claimAgain(options, result, until - now(), injected)
    if (again.nextAction) result.nextAction ??= again.nextAction
    if (!again.gate) break
    const { gate, landed, pushed, target, version } = result, { owner: tag, token } = again.gate
    try {
      const next = await finishCandidate({ ...options, repair: undefined, failedCandidate: undefined, closeNow: undefined, agentChecks: undefined, tag, token, timeoutMs: until - now() }, injected, submitted, again.gate)
      if (lands) earlierLandings.push({ token: gate.token, landed, pushed, target, version, cohort: gate.cohort.map(({ tag, host }) => ({ tag, host })) })
      const { pullRequest } = result
      result = { ...(pullRequest ? { pullRequest } : {}), ...await endFailed(options, next, injected) }
    } catch (error) {
      // What this call landed before stands. This gate goes when its process does.
      result.nextAction = `Newer merged work is not on land yet, and closing it failed (${error.message}). vibe integration finish closes it.`
      break
    }
  }
  return { ...result, ...(earlierLandings.length ? { earlierLandings } : {}), ...(sessionBranch && !result.sessionBranch ? { sessionBranch } : {}) }
}

// After a landing, or a closing that waits: the gate of the next closing when newer merged work is left, no other session works
// and the time left fits another full check. Otherwise {}, or what the owner does about the time.
async function claimAgain(options, { gate, pullRequest, landed = pullRequest?.head ?? gate.candidate, held, integrationBranch, reason }, roomMs, injected) {
  // A landing that --no-push holds back is not on the remote land, so its work would look unlanded.
  if (reason !== 'waiting-agent' && (held || !integrationBranch?.ok || integrationBranch.head === landed)) return {}
  if (roomMs <= closingMs(gate)) return reason === 'waiting-agent' ? {} : { nextAction: `Newer merged work may be left on ${integrationBranch.branch}, and the time left does not fit another full check. vibe integration finish closes it.` }
  const context = await vibeSession(options), store = await openIntegration(context, injected.store)
  const claimed = await openClosing(context, store, injected.store).closeNow({ tag: gate.owner, deadline: options.deadline ?? new Date((injected.now ?? Date.now)() + roomMs).toISOString(), whenIdle: true })
  return claimed.ok && claimed.value.gate ? { gate: claimed.value.gate } : {}
}

// The integration branch and, when the closing session itself finishes from its own checkout, that
// branch take the landed commit in. Neither can undo the landing: what fails is named in the result.
// So do they with the checked commit of a pull request: the next one then holds its repairs.
async function receiveLanding(options, { gate, pullRequest, landed = pullRequest?.head ?? gate.candidate, reason }, injected) {
  const what = reason === 'waiting-pr' ? 'checked commit for' : 'landed'
  const context = await vibeSession(options), { root } = context, { advanceBranch } = await import('./vibe.mjs')
  const integrationBranch = await takeLanding(context, landed, { advance: (name, commit) => advanceBranch(context, name, commit), message: `Merge the ${what} ${gate.land} into ${context.branches.integration}` }, injected)
  if (!options.tag || options.tag !== gate.owner || await outsideIntegration(context)) return { integrationBranch }
  const refused = (reason, extra = {}) => ({ integrationBranch, checkout: { ok: false, branch: context.branch, reason, ...extra } })
  if ((await git(root, ['merge-base', '--is-ancestor', landed, 'HEAD'], [1])) === null) {
    if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim()) return refused('dirty')
    try { await mergeCheckout(root, context.runtime, ['--quiet', '-m', `Merge the ${what} ${gate.land} into ${context.branch}`], landed) } catch (error) {
      return refused(error.conflicts?.length ? 'conflict' : 'error', error.conflicts?.length ? { conflicts: error.conflicts } : { error: String(error.stderr || error.message).trim().slice(-400) })
    }
  }
  return { integrationBranch, checkout: { ok: true, branch: context.branch, head: (await git(root, ['rev-parse', 'HEAD'])).trim() } }
}

const FINISH_NOW = 'vibe integration finish --now'
const named = (sessions = []) => sessions.map(({ tag, host }) => `${tag}@${host}`).join(', ')
// This checkout's last merge and what the shared record says after it: { gate } claimed for this
// session, { taken } a gate of somebody else that stands in the way, or { result }, the answer.
// unfinished (a loop that ends): work that may not merge yet stays on its own branch, and what the
// session merged before is still closed when nobody else works.
async function endSession(context, store, options, deadline, submitted, injected) {
  const closing = openClosing(context, store, injected.store), { tag } = options
  const session = !options.idle && !await outsideIntegration(context)
  // The settings keep the shared record from this device: no retry changes that.
  const answer = (value) => value.reason === 'coordination-unknown' && context.remote && !context.branches.coordPush
    ? { ...value, cause: 'push-disabled', nextAction: 'SETTINGS coord-push is false, so the remote cannot show every live session: set it to true, then finish again.' } : value
  let ended = {}, merge = null, held = null
  if (session) {
    merge = await mergeIntegration({ ...options, targetRoot: context.root, ends: true }, injected)
    if (merge.reason !== 'secret-leak') submitted(await publishSessionBranch(context))
    if (!merge.ok) {
      const unit = merge.held?.reason === 'unit-observation'
      const refusal = { ...merge, ok: false, waiting: true, ...(unit ? { reason: 'waiting-unit-agent', checks: merge.held.checks } : {}) }
      if (merge.reason !== 'held' || !options.unfinished) return { result: refusal }
      held = refusal
      const left = await store.end({ tag, reason: 'unfinished' })
      if (!left.ok) return { result: answer({ schemaVersion: 1, ...left }) }
    } else {
      const last = await closing.endMerged({ tag, deadline, ...(options.agentChecks === undefined ? {} : { agentChecks: validateAgentAcceptance(options.agentChecks) }), ...(options.verify === undefined ? {} : { verificationCommands: options.verify }) })
      if (!last.ok) return { result: answer({ schemaVersion: 1, ...last }) }
      ended = { ...last.value, entry: last.state.participants[last.value.id], recorded: landedCommits(last.state) }
      if (ended.gate) return ended
    }
  }
  const on = context.branches.integration
  const merged = { schemaVersion: 1, ok: true, verified: false, ...(merge?.ok ? { merged: merge.merged } : {}), branch: on }
  const inPull = (pull) => ({ result: { ...merged, ok: false, waiting: true, reason: 'waiting-pr', verified: true, pr: pull.pr, pullRequest: { pr: pull.pr, branch: pull.branch, candidate: pull.heads[0].candidate }, pushed: null, nextAction: pullNext(pull) } })
  if (ended.pull) return inPull(ended.pull)
  if (ended.nothing) {
    const { entry, recorded } = ended, { base, upstream } = await store.landBase(context.branches.land)
    let landed = entry.status === 'landed' ? entry.landed : null
    for (const commit of [base, upstream, ...recorded]) if (!landed && commit && await git(context.root, ['merge-base', '--is-ancestor', entry.head, commit], [1, 128]) !== null) landed = commit
    return { result: { ...merged, verified: entry.status === 'landed' && !entry.reconciled, alreadyLanded: true, landed, pushed: null } }
  }
  if (!session || held || options.closeNow && (!ended.closing || ended.past)) {
    const claimed = await closing.closeNow({ tag, deadline, whenIdle: !options.closeNow })
    if (claimed.ok && claimed.value.gate) return { gate: claimed.value.gate, held }
    if (!claimed.ok && claimed.reason === 'integration-owned') {
      const { gate } = claimed
      if (!merge?.ok) return { taken: gate, held, result: held ?? pending('integration-owned', gate, { attention: integrationAttention({ gate, participants: {} }) }) }
      ended.closing = { token: gate.token, owner: gate.owner, phase: gate.phase }
    } else if (!claimed.ok && claimed.reason !== 'nothing-merged') return { result: answer({ schemaVersion: 1, ...claimed }) }
    else if (held) return { result: held }
    else if (claimed.value?.pull) return inPull(claimed.value.pull)
    else if (claimed.value?.working) return { result: { ...merged, ok: false, waiting: true, reason: 'others-work', working: claimed.value.working, nextAction: `${named(claimed.value.working)} still work on ${on}, and the last one to end lands it. To land what is merged so far now: ${FINISH_NOW}.` } }
    else return { result: { ...merged, reason: 'nothing-merged', landed: null, pushed: null, nextAction: `Land holds everything that is merged on ${on}.${options.idle || session ? '' : ` ${context.branch ?? 'This checkout'} is no session branch, so commits of its own are not part of that.`}` } }
  }
  const { working = [], closing: other, past } = ended
  return { ...(other && (!working.length || other.owner === tag && !past) ? { taken: (await store.read()).state?.gate ?? null } : {}),
    result: { ...merged, reason: 'merged', working, ...(other ? { closing: other } : {}), pushed: null,
      nextAction: working.length ? `The work is on ${on}. ${named(working)} still work, and the last one to end checks and lands it. To land it now: ${FINISH_NOW}.`
        : other?.phase === 'waiting-agent' ? `The work is on ${on}, and its landing waits for an observation: vibe integration pending shows it and the commands.`
        : `The work is on ${on}. ${other?.owner ?? 'Another session'} closes an earlier state of it now (${other?.phase ?? '-'}); after that, vibe integration finish lands the rest.` } }
}

// claimed: the gate this process has already claimed for the next closing.
async function finishCandidate(options, injected, submitted, claimed = null) {
  const now = injected.now ?? Date.now, invocationDeadline = now() + Number(options.timeoutMs ?? 3600000)
  const context = await vibeSession(options)
  if (context.yammy) throw new SkillPackageError('Yammy 후보는 vibe yammy pick으로 선택한 뒤 통합하세요.')
  if (await designOf(context.workspace)) throw new SkillPackageError('이 checkout은 디자인 중입니다. 디자인을 마친 뒤 통합하세요.')
  if ((await git(context.root, ['status', '--porcelain', '--untracked-files=all'])).trim()) throw new SkillPackageError('미커밋 변경을 보존합니다. 작업 브랜치의 입력을 커밋한 뒤 통합하세요.')
  if (!context.branches.land) {
    const sessionBranch = await publishSessionBranch(context)
    return { schemaVersion: 1, ok: sessionBranch.pushed || ['no-remote', 'push-disabled'].includes(sessionBranch.reason), pending: true, reason: 'land-unset', verified: false, landed: null, sessionBranch }
  }
  const store = await openIntegration(context, { prepareCandidate: prepareVersion, checkSpec: async (commit) => (await import('./vibe.mjs')).assertSpecClose(context.root, commit), ...injected.store })
  if (!claimed && !options.repair) await settleBefore(context, injected)
  // Without a tag: the session this worktree was opened for, else a checkout without a session.
  if (!options.tag && !options.token) {
    const marker = await readFile(path.join(context.workspace.git.gitDir, 'gusta-session.json'), 'utf8').then(JSON.parse).catch(() => null)
    options = marker?.root === context.root && marker.tag ? { ...options, tag: marker.tag } : { ...options, idle: true, tag: createHash('sha256').update(context.branch ?? context.root).digest('hex').slice(0, 8) }
  }
  // A landing an earlier --no-push held on the local land branch goes out first, as verified.
  if (!options.noPush) {
    const tip = (await git(context.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${context.branches.land}^{commit}`], [1]))?.trim()
    const published = await store.publishHeld(tip)
    if (!published.ok) return { schemaVersion: 1, ...published }
  }
  const status = await store.read()
  if (!status.ok) return { schemaVersion: 1, ...status }
  let gate = claimed ?? status.state.gate, created = Boolean(claimed), repaired = false, adopted = null, unfinished = null
  // A loop repair belongs to one failed candidate. Never claim a new gate for a stale repair.
  if (options.repair && options.failedCandidate && (gate?.token !== options.token || gate?.owner !== options.tag || gate?.candidate !== options.failedCandidate)) return pending('repair-candidate-changed', gate)
  // A failed gate past its deadline or one whose checker on this
  // machine is gone is released by the merge and the closing below (history: expired, abandoned), and
  // so is a closing whose session is quiet.
  if (gate && !options.repair && (gateExpired(gate) || executorGone(gate, injected.store?.alive) || gateQuiet(gate, now()))) gate = null
  // A named gate that is gone is never replaced by whatever this checkout could close.
  if (options.token && gate?.token !== options.token && (options.repair || !options.tag)) return pending('integration-owner-changed', gate)
  let peers = null
  const view = async () => peers ??= await (injected.view ?? coordView)(context, { tag: options.tag })
  const unknown = (seen) => seen.error || seen.sync?.error || seen.push?.backoff || context.remote && (seen.push?.unpublished || seen.push?.enabled === false)
  // A verified gate whose candidate land already holds is landed, whoever finishes; then this session claims its own.
  if (gate?.phase === 'verified' && !options.repair) {
    const contained = await store.settleContained(gate)
    if (!contained.ok) return { schemaVersion: 1, ...contained }
    if (!contained.value.none) {
      const settled = await settle(context, gate, contained.value.contained)
      if (gate.owner === options.tag || gate.token === options.token) return { schemaVersion: 1, ok: true, verified: true, gate: contained.value.gate, landed: contained.value.landed, contained: contained.value.contained, pushed: null, target: gate.land, scope: contained.scope, ...settled }
      gate = null
    }
  }
  // A waiting or verified gate whose owner session is gone (no live row) is taken over by the session
  // finishing now: the last one to finish carries the waiting cohort to land instead of queueing behind it.
  const takeOver = async () => {
    if (!gate || options.repair || !options.tag || gate.owner === options.tag || gate.token === options.token || !['waiting-agent', 'verified'].includes(gate.phase) || gateObserving(gate, now(), injected.store?.alive)) return
    const seen = await view()
    const live = unknown(seen) || (seen.doc?.active ?? seen.active ?? []).some((row) => (gate.ownerId && row.session ? row.session === gate.ownerId : row.tag === gate.owner) && now() - Date.parse(row.at) < STALE_MINUTES * 60000)
    // A closing whose candidate cannot be had here can be neither observed nor landed here.
    if (!live && !(gate.closing && !await hasCandidate(context, gate))) {
      const taken = await store.adopt({ token: gate.token, tag: options.tag, participant: await store.participantId(options.tag) })
      if (taken.ok) { adopted = { from: gate.owner, token: gate.token }; gate = taken.value.gate }
    }
  }
  // Whoever does not hold the gate ends its session and may close. So does the owner of a waiting
  // closing that finishes again: it may bring newer work, as any other one.
  if (!gate || gate.token !== options.token && (gate.owner !== options.tag || gate.closing && gate.phase === 'waiting-agent' && !options.repair)) {
    const ended = await endSession(context, store, options, options.deadline ?? new Date(invocationDeadline).toISOString(), submitted, injected)
    unfinished = ended.held ?? null
    if (ended.gate) { gate = ended.gate; created = true }
    else {
      gate = ended.taken ?? null
      await takeOver()
      if (!adopted && gate?.owner !== options.tag) {
        const replaced = gateSilent(gate, now()) && !await hasCandidate(context, gate)
          ? await openClosing(context, store, injected.store).closeNow({ tag: options.tag, deadline: options.deadline ?? new Date(invocationDeadline).toISOString(), whenIdle: !options.closeNow, replace: gate.token }) : null
        if (!replaced?.value?.gate) return ended.result
        gate = replaced.value.gate; created = true
      }
    }
  }
  if (gate.owner !== options.tag && gate.token !== options.token) return pending('integration-owned', gate, { attention: integrationAttention({ gate, participants: {} }) })
  if (options.repair) {
    const held = await repairHold(context, { land: gate.land, store }, injected)
    if (held) return pending('held', gate, { held, nextAction: MERGE_NEXT.held({ held, tag: options.tag ?? gate.owner }) })
    // A plan's pass cache includes cwd. Reuse only this clone's original, clean candidate
    // worktree. Claim the repair before advancing its branch, to fence concurrent callers.
    const reuse = gate.path !== context.root && gate.executor?.host === os.hostname() &&
      gate.branch === `integration/${gate.token}` && context.workspace.git.worktrees.some((entry) => entry.path === gate.path && entry.branch === gate.branch)
    if (reuse && ((await git(gate.path, ['rev-parse', 'HEAD'])).trim() !== gate.candidate || (await git(gate.path, ['status', '--porcelain', '--untracked-files=all'])).trim())) return pending('repair-candidate-not-clean', gate)
    const changed = await store.repair({ token: gate.token, candidate: (await git(context.root, ['rev-parse', 'HEAD'])).trim(), root: context.root, expected: gate.candidate, reuse, agentChecks: options.agentChecks })
    if (!changed.ok) return { schemaVersion: 1, ...changed }
    gate = changed.value.gate; repaired = true
  }
  // A second process cannot infer that a previous checker has exited. In particular it must
  // never replay the full gate merely because its receipt has not arrived yet.
  if (created || repaired) {
    const prepared = repaired ? { ok: true, root: gate.path, gate } : await store.candidate(gate.token)
    if (!prepared.ok) return { schemaVersion: 1, ...prepared }
    gate = prepared.gate
    const quit = keepSignal(store, gate.token, { now, everyMs: injected.signalMs })
    try {
    if (repaired && prepared.root !== context.root) await git(prepared.root, ['merge', '--ff-only', '--quiet', gate.candidate])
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
        notRun.push(...(receipt.skipped ?? []))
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
    await quit()
    const saved = await store.checked(gate.token, results, agentChecks, { ciCommands, notRun, runner: Boolean(verification.runner?.length) })
    if (!saved.ok) return { schemaVersion: 1, ...saved }
    gate = saved.value.gate
    } catch (error) {
      await quit()
      const failed = await store.checked(gate.token, [{ ok: false, command: 'candidate preflight', error: error.message }], gate.agentChecks ?? [])
      if (!failed.ok) return { schemaVersion: 1, ...failed }
      gate = failed.value.gate
    }
  }
  // Open acceptance the project's runner can execute is executed here, by the gate's owner, once per check.
  if (gate.phase === 'waiting-agent') {
    const arch = await git(context.root, ['show', `${gate.candidate}:spec/ssot/ARCH.md`], [128]).catch(() => null)
    let declared = null
    try { declared = arch ? verificationTiers(arch) : null } catch { /* an unreadable verification decision declares no runner */ }
    const here = declared?.runner?.length ? await candidateHere(context, gate).catch(() => null) : null
    if (here) {
      // The deadline of the gate is that of its check. An observation made later has the time of this call.
      const checkedHere = created || repaired, deadline = Math.min(invocationDeadline, ...[options.deadline, checkedHere ? gate.deadline : null].filter(Boolean).map((time) => Date.parse(time)))
      const turn = checkedHere ? { ok: true } : await store.observing(gate.token, true)
      if (!turn.ok) return { schemaVersion: 1, ...turn }
      const quit = keepSignal(store, gate.token, { now, everyMs: injected.signalMs })
      try {
        if (here.temporary) await (injected.prepareWorkspace ?? prepareWorkspace)(here.root, declared.prepare, { signal: options.signal, deadline })
        gate = (await runAgentRunner({ context, store, gate, root: here.root, command: declared.runner[0], deadline, signal: options.signal }, { now, run: injected.runner })).gate
      } finally {
        await quit()
        if (here.temporary) await git(context.root, ['worktree', 'remove', '--force', here.root], [1, 128]).catch(() => {})
      }
    }
    if (gate.observing || here) {
      const done = await store.observing(gate.token, false)
      if (!done.ok) return { schemaVersion: 1, ...done }
      gate = done.value.gate
    }
  }
  if (!['waiting-agent', 'verified'].includes(gate.phase)) return pending(`integration-${gate.phase}`, gate, { nextAction: gate.phase === 'failed' ? failedNext(gate) : 'Inspect the owning process; absence or elapsed time never authorizes replay.' })
  const acceptance = summarizeAgentAcceptance(gate.agentChecks, { stage: 'integration', candidate: gate.candidate })
  if (gate.phase === 'waiting-agent' || !acceptance.verified) return waitingAgent(context, gate, { acceptance, ...(adopted ? { adopted } : {}) })
  // Another device's candidate must be here before this clone can land it.
  await hasCandidate(context, gate)
  if (gate.via === 'pr' && options.noPush) return pending('waiting-publication', gate, { verified: true, nextAction: 'Verified; --no-push opens no pull request. Run vibe integration finish without --no-push to open it. Do not rerun full verification.' })
  if (gate.via !== 'pr' && context.remote && !context.branches.push && !options.noPush) return pending('waiting-publication', gate, { verified: true, nextAction: 'The candidate is verified; code publication is disabled. Preserve it and publish only when authorized. Do not rerun full verification.' })
  // The waiting release entries of the finished tasks land with the code they describe (ARCH-37): they
  // are entered only where this call lands, and a record that cannot be written lands nothing.
  // Where this landing moves the release branch (no deploy branch, no pull request), the same commit
  // records the release: named by the version the candidate set, else by the date.
  const releaseDate = gate.via !== 'pr' && !releaseGate(context.branches, 'push') ? yymmdd(new Date(now())) : null
  const entered = gate.via === 'pr' && !gate.closing ? { head: gate.candidate } : await enterWaiting(context, store, gate, injected.store, releaseDate)
  if (entered.error) return pending('release-entries-failed', gate, { verified: true, error: entered.error, nextAction: 'Nothing landed: the waiting release entries could not be entered in spec/RELEASES.md (error). The gate stays verified and the handed texts are kept. Fix the cause, then run vibe integration finish again: it does not repeat the checks unless the candidate changes.' })
  const releaseEntries = { ...(entered.tasks?.length ? { releaseEntries: { ok: true, tasks: entered.tasks } } : {}), ...(entered.release ? { release: entered.release } : {}) }
  if (gate.via === 'pr' && gate.closing) return { ...await openPull(context, store, gate, entered.head, injected), ...releaseEntries }
  if (gate.via === 'pr') {
    const merged = await store.settleMergedPR(gate.token)
    if (merged.ok) return { schemaVersion: 1, ok: true, verified: true, gate: merged.value.gate, version: gate.version, landed: gate.candidate, merged: merged.value.merged, pushed: null, target: gate.land, scope: merged.scope, acceptance, ...await settle(context, gate, merged.value.merged) }
    if (merged.reason !== 'waiting-pr') return { schemaVersion: 1, ...merged }
    if (!context.branches.push && context.branches.via !== 'pr') return pending('waiting-publication', gate, { verified: true, requiresPr: true })
    const report = await git(context.root, ['push', PUSH_REPORT, context.remote, `${gate.candidate}:refs/heads/${gate.branch}`])
    await recordPush({ root: context.root, remote: context.remote, branch: gate.branch, commit: gate.candidate, report })
    const pr = await (injected.pr ?? githubPulls(context)).open({ branch: gate.branch, land: gate.land, candidate: gate.candidate, title: `Merge ${gate.cohort.map(({ tag }) => tag).join(', ')} into ${gate.land}`, body: 'Checked work of a session outside the integration branch.' })
    return pending('waiting-pr', gate, { verified: true, pr })
  }
  let landedCopy = null
  const completed = await store.complete({ token: gate.token, candidate: gate.candidate }, { hold: Boolean(options.noPush), localLand: async (entry) => {
    const moved = await (injected.localLand ?? localLand)(context, entry)
    if (moved?.ok !== false) landedCopy = await copyLanding(context, entry)
    return moved
  } })
  if (!completed.ok) return { schemaVersion: 1, ...completed }
  // landed: the verified candidate, or its merge with planning that land gained meanwhile.
  const contained = completed.value.contained ?? null, { landed } = completed.value
  const settled = { ...await settle(context, gate, contained ?? landed, landedCopy), ...(landedCopy ? { landedCopy } : {}) }
  const held = Boolean(completed.value.held)
  await dropEntered(context, store, landed, injected.store).catch(() => {})
  // A gate this session took over landed someone else's cohort: its own work goes through its own gate next.
  const took = gate.adopted?.findLast((entry) => entry.by === options.tag)
  // A closing lists every session it holds, this one perhaps at an older head: only HEAD decides there.
  if (took && !options.continued && (gate.closing || !gate.cohort.some((entry) => entry.tag === options.tag)) && (await git(context.root, ['merge-base', '--is-ancestor', 'HEAD', contained ?? landed], [1])) === null) {
    const own = await finalizeIntegration({ ...options, token: undefined, continued: true }, injected)
    return { ...own, adoptedLanding: { from: took.from, token: gate.token, landed, cohort: gate.cohort.map(({ tag, host }) => ({ tag, host })), ...settled } }
  }
  // What only the landed commit's CI can show: never waited for here, handed on as work after landing.
  const postLand = validateAgentAcceptance(gate.cohort.flatMap((entry) => entry.agentChecks ?? []).filter((entry) => entry.stage === 'post-land' && entry.status !== 'pass')).map(({ id, scenario, owner }) => ({ id, scenario, owner }))
  return { schemaVersion: 1, ok: true, verified: true, gate: completed.value.gate, version: gate.version, landed, pushed: context.remote && context.branches.push && !options.noPush && !contained ? landed : null, ...(contained ? { contained } : {}), target: gate.land, scope: completed.scope, acceptance, ...settled, ...releaseEntries,
    ...(unfinished ? { unfinished: { reason: unfinished.reason, held: unfinished.held, nextAction: unfinished.nextAction } } : {}),
    ...(postLand.length ? { postLand, postLandAction: 'Observe each post-land check on the landed commit (vibe ci wait --commit <landed>) and record it in the report checks.' } : {}),
    ...(adopted ? { adopted } : {}), ...(gate.runner ? { runner: { ok: gate.runner.ok, observed: gate.runner.observed, ...(gate.runner.error ? { error: gate.runner.error } : {}) } } : {}),
    ...(gate.waived?.length ? { waived: gate.waived } : {}),
    ...(held ? { held: true, nextAction: `Landed on the local ${gate.land} only (--no-push). The next vibe integration finish or vibe push publishes it as verified.` } : {}),
    ...(gate.notRun?.length ? { notRun: gate.notRun } : {}),
    ...(gate.ciCommands?.length ? { ci: { ok: false, outcome: 'pending', commands: gate.ciCommands } } : {}) }
}

// The required unit-stage observations of this session nobody has passed yet, by id. The shared record
// keeps them (register), so a restarted run or `vibe integration ready --file` answers for them too.
async function openObservations(store, tag, checks) {
  const open = (entry) => entry.stage === 'unit' && entry.required !== false && entry.status !== 'pass'
  const recorded = (await store.read()).state?.participants?.[await store.participantId(tag)]?.agentChecks ?? []
  const added = checks.filter((entry) => open(entry) && !recorded.some(({ id }) => id === entry.id))
  if (added.length) await store.register({ tag, agentChecks: added })
  return [...added, ...recorded.filter((entry) => open(entry) && !checks.some(({ id, status }) => id === entry.id && status === 'pass'))].map(({ id }) => id)
}

// The owner's open entries. One answered with a request holds as it did: the answer is not carried out yet.
async function parkedLines(context, injected) {
  const { inbox = [], requests = [] } = (await (injected.view ?? coordView)(context, { fetch: false })).doc ?? {}
  return [...inboxEntries(inbox), ...requestEntries(requests).map(({ entry }) => entry)]
}
// What a review holds back of the repair of a closing on this branch, or null (ARCH-55). The repair goes round
// mergeSession, to the integration branch and to its candidate, so both ways ask here.
export async function repairHold(context, { land = context.branches.land, store = null } = {}, injected = {}) {
  const tip = (await openIntegrationBranch(context, injected, { create: false }))?.tip
  // A land that cannot be read releases nothing.
  const { base, upstream } = land ? await (store ?? await openIntegration(context, injected.store)).landBase(land).catch(() => ({})) : {}
  const head = (await git(context.root, ['rev-parse', 'HEAD'])).trim()
  return reviewHold(context.root, { head, shared: [tip, base, upstream], parked: await parkedLines(context, injected) })
}

// Take the others' work and land in, then merge this session's finished work into the integration
// branch: a loop at its task boundaries (agentChecks: what its units reported), any other session with
// `vibe integration merge --tag <tag>`. Nothing is forced, checked in full or landed here.
export async function mergeIntegration(options = {}, injected = {}) {
  if (!options.tag) throw new SkillPackageError('vibe integration merge --tag <tag>')
  const context = await vibeSession(options), { root } = context
  if (await designOf(context.workspace)) throw new SkillPackageError('이 checkout은 디자인 중입니다. 디자인을 마친 뒤 합치세요.')
  const { syncLand, specErrors, advanceBranch } = await import('./vibe.mjs')
  // ends: finish did this already.
  if (!options.ends) await settleBefore(context, injected)
  let observations = null
  const hold = async (range) => {
    const unfinished = await unfinishedWork(root, { ...range, tag: options.tag, parked: await parkedLines(context, injected) })
    if (unfinished) return unfinished
    observations ??= await openObservations(await openIntegration(context, injected.store), options.tag, validateAgentAcceptance(options.agentChecks ?? []))
    return observations.length ? { reason: 'unit-observation', checks: observations } : null
  }
  const result = await mergeSession(context, { hold, takeIn: () => syncLand({ ...options, create: true }, injected), advance: (name, commit) => advanceBranch(context, name, commit),
    check: async (commit) => { const { lint, close } = await specErrors(root, commit); return [...lint, ...close] } }, injected)
  // ends: endMerged records this head and its checks at once. Without coord-push no closing takes this branch.
  if (result.ok && result.merged && !options.ends && (!context.remote || context.branches.coordPush)) {
    const store = await openIntegration(context, injected.store), agentChecks = validateAgentAcceptance(options.agentChecks ?? [])
    const record = () => openClosing(context, store, injected.store).recordMerged({ tag: options.tag, head: result.merged, agentChecks })
    let recorded = await record()
    if (recorded.ok && recorded.value.absent && agentChecks.length) recorded = (await store.register({ tag: options.tag })).ok ? await record() : recorded
    // The work is merged, its checks are not on record: merging again writes them.
    if (!recorded.ok) return { schemaVersion: 1, ...result, ok: false, waiting: true, reason: recorded.reason, ...(recorded.error ? { error: recorded.error } : {}) }
  }
  return { schemaVersion: 1, ...result, ...(MERGE_NEXT[result.reason] ? { nextAction: MERGE_NEXT[result.reason]({ ...result, tag: options.tag }) } : {}) }
}
// What the session does about a merge that waits.
const MERGE_NEXT = {
  conflict: ({ from, behind }) => `Nothing was merged. Merge ${from} (${behind}) into this session's branch, resolve the listed conflicts keeping both sides' intent, run only the tests of the conflicting files' area, commit, then merge again.`,
  dirty: ({ from }) => `Commit this checkout's changes, then merge again: ${from} has work this branch lacks.`,
  held: ({ held, tag }) => ({ 'task-open': `Finish or release ${held.task} first.`, 'review-repair': `Finish ${held.task} first: it repairs what a review asked for.`, 'review-findings': `The owner decides on the review findings of ${held.task} (the parked inbox line) first.`,
    'review-missing': `No review of ${held.task} gave a verdict yet. Run vibe loop --tag ${tag} --review all: it reviews the task before its first unit. The owner can release the merge without a review: resolve the parked line that vibe inbox list --ref ${held.task} shows, with vibe inbox resolve --id <id>.`,
    'unit-observation': `Observe ${held.checks?.join(', ')} in this worktree and submit vibe integration ready --file <checks JSON> first.` })[held.reason],
  spec: () => 'Repair the listed spec errors on this branch, commit, then merge again.',
  'secret-leak': () => 'A commit of this branch holds a secret value. Nothing was pushed: take the value out of the history of this branch first.',
  outpaced: () => 'Other sessions merged first each time. Merge again at the next task boundary.',
  'not-a-session-branch': () => 'Merge from the session\'s own branch and worktree (vibe session open).',
}

const pick = (value, fields) => Object.fromEntries(fields.filter((field) => value?.[field] !== undefined).map((field) => [field, value[field]]))
const participantValue = (fields) => ({ value, state }) => {
  const status = value.status ?? state?.participants?.[value.id]?.status
  return pick({ ...value, status }, fields)
}
const acceptedNext = (context, gate) => gate.phase === 'failed' ? failedNext(gate)
  : gate.phase === 'verified' ? `Every required check passed on candidate ${gate.candidate}. Land it: ${finishCommand(context)} --token ${gate.token}`
    : `Required checks are still open on candidate ${gate.candidate}. Show them with an accept file to fill in: vibe integration pending --token ${gate.token}`
// The fields of value that a session command answers with. They are named one by one: the store returns the
// whole shared record, which grows with every session, and what it returns later stays out as well.
const RECEIPTS = {
  note: ({ value }) => pick(value, value.task === undefined ? ['commit', 'text', 'code'] : ['task', 'text']),
  close: participantValue(['id', 'status', 'unchanged']),
  withdraw: participantValue(['id', 'tag', 'branch', 'head', 'status', 'contained', 'rejoin', 'expired', 'unchanged']),
  ready: participantValue(['id', 'status', 'alreadyLanded', 'landed', 'reconciled']),
  accept: ({ value: { gate } }) => ({ gate: { ...pick(gate, ['token', 'phase', 'candidate']), open: acceptanceView(gate).filter((entry) => entry.open).map(({ id }) => id) } }),
}
// The short answer of a session command that worked. A refusal keeps everything it says.
function receipt(context, step, result) {
  if (!result.ok) return { schemaVersion: 1, ...result }
  return { schemaVersion: 1, ok: true, ...pick(result, ['scope']), ...(step === 'ready' ? { participant: result.value.id } : {}), value: RECEIPTS[step](result),
    ...(step === 'ready' ? pick(result, ['sessionBranch']) : {}), ...(step === 'accept' ? { nextAction: acceptedNext(context, result.value.gate) } : {}) }
}

// Only the CLI asks for this projection. Keep the detailed closing and repair reports intact.
export function integrationAnswer({ step, full }, result, state = result.state) {
  if (step === 'status' && !full && state) {
    const { participants, gate, history } = state
    const active = Object.entries(participants).filter(([, entry]) => ['working', 'ready'].includes(entry.status))
    const last = history.find((entry) => entry.phase === 'landed')
    const attention = result.attention?.map((item) => pick(item, ['kind', 'token', 'phase', 'pr', 'branch', 'commands']))
    return { ...result, attention, state: {
      schemaVersion: state.schemaVersion,
      participants: Object.fromEntries(active.map(([id, entry]) => [id, pick(entry, ['id', 'tag', 'host', 'branch', 'head', 'status', 'at'])])),
      otherParticipants: Object.keys(participants).length - active.length,
      gate: gate ? { ...pick(gate, ['token', 'phase', 'owner', 'land', 'candidate', 'deadline']), sessions: gate.cohort.length } : null,
      lastLanding: last ? pick(last, ['token', 'phase', 'land', 'candidate', 'landed', 'merged', 'pr', 'at', 'held', 'published']) : null,
      otherGates: history.length - (last ? 1 : 0),
    } }
  }
  if (!['note', 'ready', 'merge', 'close', 'withdraw'].includes(step)) return result
  const { state: record = state, gate, checks, ...answer } = result
  const current = gate ?? record?.gate
  answer.phase = result.phase ?? current?.phase ?? null
  answer.nextAction = result.nextAction ?? (result.ok ? null : 'vibe integration status')
  if (current) answer.gate = pick(current, ['token', 'phase', 'candidate'])
  if (checks) answer.checks = checks.map((entry) => pick(entry, ['id', 'status', 'stage', 'owner']))
  if (step === 'note' && result.value?.commit) answer.value = pick(result.value, ['commit', 'text'])
  return answer
}

export async function vibeIntegration(options = {}, injected = {}) {
  const machine = (options.verify ?? []).flatMap((command) => machinePaths(command, { exists: existsSync }))
  if (machine.length) throw new SkillPackageError('--verify 명령에 이 기기에만 있는 경로가 있습니다. 공유 통합 후보는 다른 기기·worktree에서 검사하므로 저장소 기준 상대 경로나 PATH의 설치된 명령(예: gusta lint)으로 바꾸세요.', machine)
  const context = await vibeSession(options), store = await openIntegration(context, injected.store)
  // Use the transaction snapshot when available. A refusal or a merge may only
  // have the last locally seen gate. Never fetch again just to print a receipt.
  const answer = async (result, state = result.state) => {
    if (!injected.answer) return result
    if (!state && !result.phase && !result.gate && options.step !== 'status') state = (await store.read({ fetch: false })).state
    return injected.answer(options, result, state)
  }
  const sessionReceipt = (result) => answer(receipt(context, options.step, result), result.state)
  if (options.step === 'status') {
    const seen = await store.read(), attention = seen.ok ? integrationAttention(seen.state) : []
    return answer({ schemaVersion: 1, ...(attention.length ? { attention } : {}), ...seen })
  }
  // The gate as its owner must act on it: the open checks, what other sessions proposed, the commands,
  // and an accept file to fill in (--write <path>, else under the Git runtime — never in the tree).
  if (options.step === 'pending') {
    const seen = await store.read()
    if (!seen.ok) return { schemaVersion: 1, ...seen }
    const gate = seen.state.gate, attention = integrationAttention(seen.state)
    if (options.token && gate?.token !== options.token) return { schemaVersion: 1, ok: false, reason: 'integration-owner-changed', attention }
    const acceptFile = gate?.phase === 'waiting-agent' ? await writeAcceptFile(context, gate, options.write) : null
    return { schemaVersion: 1, ok: true, attention, ...(gate ? { gate: { token: gate.token, phase: gate.phase, owner: gate.owner, land: gate.land, candidate: gate.candidate, deadline: gate.deadline } } : {}), ...(acceptFile ? { acceptFile,
      nextAction: `Observe each check on candidate ${gate.candidate}, set status (pass|fail), observed and evidence in ${acceptFile}, then: vibe integration approve --token ${gate.token} --file ${acceptFile}` } : {}) }
  }
  // A session's own observation of the frozen candidate, for the owner to approve: it records what this
  // session saw and changes nobody's accepted result.
  if (options.step === 'propose') {
    if (!options.tag || !options.file) throw new SkillPackageError('vibe integration propose --tag <tag> --file <JSON {token,candidate,checks:[{id,status,observed,evidence}]}>')
    const receipt = JSON.parse(await readFile(path.resolve(options.file), 'utf8'))
    const gate = (await store.read()).state?.gate
    if (!gate || receipt.token && receipt.token !== gate.token || receipt.candidate !== gate.candidate) throw new SkillPackageError('제안은 현재 고정 통합 후보를 직접 관찰한 것이어야 합니다: file의 candidate에 관찰한 커밋의 전체 SHA를 적으세요.', [`gate candidate: ${gate?.candidate ?? '(no gate)'}`])
    const saved = await store.propose({ token: gate.token, candidate: gate.candidate, checks: receipt.checks, by: { tag: options.tag, host: hostName(), participant: await store.participantId(options.tag) } })
    if (!saved.ok) return { schemaVersion: 1, ...saved }
    return { schemaVersion: 1, ok: true, proposed: saved.value.proposed, conflicts: saved.value.conflicts, phase: saved.value.gate.phase, scope: saved.scope,
      nextAction: `Recorded as this session's observation. The owner decides: vibe integration approve --token ${gate.token}.` }
  }
  // The owner's one command: accept what the observations agree on (and --file own observations,
  // --decide a conflict, --waive a check), then land the verified candidate in the same call.
  if (options.step === 'approve') {
    const seen = await store.read(), gate = seen.state?.gate
    if (!seen.ok) return { schemaVersion: 1, ...seen }
    if (!gate || options.token && gate.token !== options.token) throw new SkillPackageError('승인할 관문이 없습니다. vibe integration pending으로 현재 관문을 확인하세요.', [`gate: ${gate?.token ?? '(none)'}`])
    const receipt = options.file ? JSON.parse(await readFile(path.resolve(options.file), 'utf8')) : null
    if (receipt && (receipt.token !== gate.token || receipt.candidate !== gate.candidate)) throw new SkillPackageError('accept 파일이 현재 고정 통합 후보와 다릅니다. vibe integration pending으로 다시 만드세요.')
    const decide = Object.fromEntries((options.decide ?? []).map((entry) => { const [id, side] = [entry.slice(0, entry.lastIndexOf('=')), entry.slice(entry.lastIndexOf('=') + 1)]; if (!id || !['pass', 'fail', 'waive'].includes(side)) throw new SkillPackageError('--decide <id>=pass|fail|waive'); return [id, side] }))
    const checks = (receipt?.checks ?? []).filter((entry) => ['pass', 'fail'].includes(entry?.status)).map(({ proposals, ...entry }) => ({ ...entry, reason: '', candidate: entry.candidate ?? gate.candidate }))
    const saved = await store.approve({ token: gate.token, candidate: gate.candidate, decide, waive: options.waive ?? [], checks, ...(options.reason ? { reason: options.reason } : {}) })
    if (!saved.ok) return { schemaVersion: 1, ...saved }
    const { applied, waived, conflicts, open } = saved.value, approval = { applied, waived, conflicts, open }, next = saved.value.gate
    if (next.phase === 'verified') return { ...await finalizeIntegration({ ...options, step: 'finish', token: gate.token }, injected), approval }
    if (next.phase === 'failed') return { schemaVersion: 1, ok: false, reason: 'integration-failed', approval, gate: next, nextAction: failedNext(next) }
    return { ...await waitingAgent(context, next), approval }
  }
  if (options.step === 'close') return sessionReceipt(await store.end({ tag: options.tag, reason: options.reason ?? 'session-closed' }))
  if (options.step === 'withdraw') {
    if (!options.participant && !options.tag) throw new SkillPackageError('vibe integration withdraw --participant <id> (vibe integration status의 id) 또는 이 checkout 세션의 --tag <tag>')
    return sessionReceipt(await store.withdraw({ participant: options.participant, tag: options.tag, ...(options.reason ? { reason: options.reason } : {}) }))
  }
  if (options.step === 'ready') {
    const value = options.file ? JSON.parse(await readFile(path.resolve(options.file), 'utf8')) : options.agentChecks
    return sessionReceipt(await store.ready({ tag: options.tag, ...(value === undefined ? {} : { agentChecks: validateAgentAcceptance(Array.isArray(value) ? value : value.checks) }), ...(options.verify === undefined ? {} : { verificationCommands: options.verify }) }))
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
    const observed = JSON.parse(await readFile(path.resolve(options.file ?? ''), 'utf8'))
    const checks = validateAgentAcceptance(observed.checks)
    if (!observed.token || !observed.candidate || checks.some((entry) => entry.candidate !== observed.candidate)) throw new SkillPackageError('agent 인수검증에는 token·정확한 candidate와 일치하는 관측 증거가 필요합니다.')
    const current = await store.read(), gate = current.state?.gate
    if (!current.ok || !gate || gate.token !== observed.token || gate.candidate !== observed.candidate) throw new SkillPackageError('인수검증 대상이 현재 고정 통합 후보와 다릅니다.')
    const verification = await readVerification(gate.path && gate.executor?.host === os.hostname() ? gate.path : context.root)
    validateAcceptanceAllocation(checks, verification.plan?.checks.map((entry) => entry.id) ?? [])
    return receipt(context, 'accept', await store.accept({ ...observed, checks }))
  }
  // The text of one waiting release entry, handed before finish (ARCH-37). Without --task: what the candidate holds.
  if (options.step === 'note' && options.enter) return answer({ schemaVersion: 1, ...await enterHere(context, store, injected.store) })
  if (options.step === 'note') {
    const handed = await handEntry(context, store, { task: options.task, text: options.text, commit: options.commit }, injected.store)
    return options.task === undefined && options.commit === undefined ? answer({ schemaVersion: 1, ...handed }) : sessionReceipt(handed)
  }
  if (options.step === 'merge') return answer(await mergeIntegration(options, injected))
  if (options.step === 'finish' || options.step === 'repair') return finalizeIntegration({ ...options, ...(options.now ? { closeNow: true } : {}), ...(options.step === 'repair' ? { repair: true } : {}) }, injected)
  throw new SkillPackageError('vibe integration status|pending|ready|merge|finish|close --tag <tag>, note --task <T###>|--commit <sha> --text <line>, note --enter, withdraw --participant <id>, repair|abandon|approve --token <token>, propose --tag <tag> --file <JSON>, 또는 accept --file <JSON>')
}
