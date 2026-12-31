import { accounts, accountArguments, DEFAULT_ACCOUNT } from './accounts.mjs'
import { readFile, writeFile, readdir, mkdir, mkdtemp, rm, access, realpath } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { readInOrder } from './read-in-order.mjs'
import { inspectWorkspace, git, gitInput, batchShow } from './workspace.mjs'
import { yymmdd, sections, tableRows, exploreValue, runValue, kindValue, SESSION_TAG, TASK_ID, TASK_ST } from './spec-format.mjs'
import { activeRows, upsertActive, mergeState } from './state-doc.mjs'
import { inboxEntries, requestEntries, heldEntries, readSessions, isStale, GROUP_TAG } from './coord-doc.mjs'
import { countByLevel } from './inbox-level.mjs'
import { coordView, beatSession, claimSession, recordLanded, recordCheckpoint, heldTasks, landedTasks, doneTasks, taskFields, taskQuotes, assertCoordinator, assertSessionTag, isDelegated, sessionActivity, hostName } from './vibe-coord.mjs'
import { designOf } from './interactive-state.mjs'
import { workingTree, checkKey, cachedPass, recordPass, withHeavyLock, readTimings, taskTimingRows, taskCheckSummary } from './check-cache.mjs'
import { runtimeRoot, readRuntime } from './work-runtime.mjs'
import { workerBusy, pendingReview, unitTasks } from './work-policy.mjs'
import { inspectLoop, readJSON, CLEAN_ENDS } from './loop-control.mjs'
import { projectProgress } from './project-progress.mjs'
import { stateMergeArgs, mergeCheckout } from './git-merge.mjs'
import { SkillPackageError } from './errors.mjs'
import { readSettings, readSetting, permissionMode } from './settings.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { activeLimits, firstRelease, limitBlocks, limitHint, limitHolds, readLimits, routingUsage } from './provider-limits.mjs'
import { vibeSession } from './vibe-session.mjs'
import { readVerification } from './vibe-brief.mjs'
import { e2ePreflight } from './e2e-policy.mjs'
import { vibeCIWait, githubRepository } from './vibe-ci.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { routeAgent, runLabel } from './agent-route.mjs'
import { BOOKKEEPING, bumpGate, releaseGate, moveCommit, beyondVersion } from './version-bump.mjs'
import { fingerprintVerificationCheck } from './verification-plan.mjs'
import { openIntegration, integrationAttention, finishCommand } from './integration-gate.mjs'
import { mergedWork } from './integration-closing.mjs'
import { openIntegrationBranch, outsideIntegration } from './integration-branch.mjs'
import { unpublishedPlanning } from './vibe-plan.mjs'
import { assertImplementationWorkspace } from './session-workspace.mjs'
import { liveFiles, declaredTouches, usualOrder } from './task-choice.mjs'
import { OBSERVE_HINT } from './observe.mjs'
import { heldSecrets, leakedFiles } from './secret-guard.mjs'
import { publishSessionBranch } from './session-publish.mjs'
import { PUSH_REPORT, recordPush } from './push-record.mjs'

export { vibeSession }
const execute = promisify(execFile)
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
export const minuteNow = () => `${new Date().toISOString().slice(0, 16)}Z`

export function cfgOf(text) {
  const map = new Map()
  for (const line of sections(text).get('cfg') ?? []) {
    const match = line.match(/^-\s+([\w-]+):\s*([^#]*)/)
    if (match) map.set(match[1], match[2].trim())
  }
  return map
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const resolveCommit = async (root, ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim() || null
export const exists = async (root, ref) => Boolean(await resolveCommit(root, ref))
export const sha = async (root, ref) => (await git(root, ['rev-parse', '--verify', `${ref}^{commit}`])).trim()
export const ancestor = async (root, older, newer) => (await git(root, ['merge-base', '--is-ancestor', older, newer], [1])) !== null

// Fetch one branch; a branch the remote does not have is an answer, a network failure is not.
export async function fetchBranch(root, remote, source, target) {
  try {
    await execute('git', ['-C', root, 'fetch', '--quiet', remote, `+${source}:${target}`], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
    return true
  } catch (error) {
    if (/couldn't find remote ref|no such ref/i.test(error.stderr ?? '')) return false
    return fail(`원격 ${remote}에서 가져오지 못했습니다.`, [(error.stderr || error.message).trim()])
  }
}

// Move a local branch forward to commit: only a fast-forward and, where the branch is checked
// out, only in a clean checkout (merged there with --ff-only).
export async function advanceBranch(context, branch, commit) {
  const { root } = context
  const ref = `refs/heads/${branch}`
  if (!(await exists(root, ref))) return 'absent'
  const old = await sha(root, ref)
  if (old === commit) return 'current'
  if (!(await ancestor(root, old, commit))) return 'diverged'
  const holder = context.workspace.git.worktrees.find((tree) => tree.branch === branch)
  if (holder && await realpath(holder.path).catch(() => holder.path) === root) return 'self'
  try {
    if (!holder) await git(root, ['update-ref', ref, commit, old])
    else if ((await git(holder.path, ['status', '--porcelain', '--untracked-files=no'])).trim()) return 'dirty'
    else await git(holder.path, ['merge', '--ff-only', '--quiet', commit])
    return 'ff'
  } catch { return 'moved' }
}

// Code that changed after the final gate is not what was verified (spec bookkeeping aside, and
// with SETTINGS version auto the version value the CLI itself raised on top of the verified commit).
async function assertVerified(context, verifiedCommit, commit) {
  if (!verifiedCommit) return
  const { root } = context
  const verified = await sha(root, verifiedCommit)
  if (verified === commit) return
  const files = (await git(root, ['diff', '--name-only', verified, commit])).trim().split('\n').filter(Boolean)
  let changed = files.filter((file) => !BOOKKEEPING.test(file))
  if (changed.length && context.settings.values.version === 'auto') changed = await beyondVersion(root, verified, commit, changed)
  if (changed.length) fail('최종 검증 이후 코드가 변경됐습니다. 합친 현재 결과를 다시 검증한 뒤 반영하세요.', changed)
  if (!files.some((file) => BOOKKEEPING.test(file))) return
  // Bookkeeping is normally exempt, but a structured check may explicitly consume it (or all
  // inputs). Compare the same committed input boundary rather than waiving it by file category.
  const verificationAt = async (ref) => readVerification(root, await git(root, ['show', `${ref}:spec/ssot/ARCH.md`], [128]) ?? '', {
    readSource: (file) => git(root, ['show', `${ref}:${file}`], [128]),
  })
  const [before, after] = await Promise.all([verificationAt(verified), verificationAt(commit)])
  if (!before.plan && !after.plan) return
  const oldChecks = before.plan?.checks.filter((check) => check.tier === 'batch')
  const checks = after.plan?.checks.filter((check) => check.tier === 'batch')
  if (!before.plan || !after.plan || before.plan.source !== after.plan.source || JSON.stringify(oldChecks) !== JSON.stringify(checks)) fail('최종 검증 이후 검사 계획의 정의가 변경됐습니다. 현재 후보를 다시 검증하세요.')
  for (const [index, check] of checks.entries()) {
    const [was, now] = await Promise.all([
      fingerprintVerificationCheck(root, before.plan, oldChecks[index], { ref: verified, scope: {}, env: {} }),
      fingerprintVerificationCheck(root, after.plan, check, { ref: commit, scope: {}, env: {} }),
    ])
    if (!was.verifiable || !now.verifiable || was.inputFingerprint !== now.inputFingerprint) fail('최종 검증 이후 검사 계획의 실제 입력이 변경됐거나 이전 입력을 확인할 수 없습니다. 현재 후보를 다시 검증하세요.', [check.id])
  }
}

// The commit this move owes, built on head: { commit, version, release }. The version by SETTINGS
// version; where the move is a release (ARCH-37), the release record in the same commit, dated by
// the injected clock (now: milliseconds). Nothing points at the commit until the caller lands it,
// so a failed landing leaves no trace.
async function bumpFor(context, command, base, head, now = Date.now) {
  return moveCommit(context.root, { base, head, skipVersion: bumpGate(context.settings.values, context.branches, command),
    date: releaseGate(context.branches, command) ? null : yymmdd(new Date(now())), deploy: command === 'deploy' })
}
const released = (bump) => bump.release ? { release: bump.release } : {}

// Bring this checkout onto the bump it just landed. One that cannot take it (uncommitted manifest
// edits) stays behind and receives it with the next sync.
const adoptBump = (root, bump) => !bump.commit ? bump.version
  : git(root, ['merge', '--ff-only', '--quiet', bump.commit]).then(() => bump.version, () => ({ ...bump.version, checkout: 'behind' }))

// advanceBranch, also where this checkout holds the branch (a fast-forward merge here).
async function forwardBranch(context, branch, commit) {
  const moved = await advanceBranch(context, branch, commit)
  return moved !== 'self' ? moved : git(context.root, ['merge', '--ff-only', '--quiet', commit]).then(() => 'ff', () => 'dirty')
}

async function unmerged(root) {
  return (await git(root, ['diff', '--name-only', '--diff-filter=U'], [128]) ?? '').split('\n').filter(Boolean)
}

export async function vibeMergeState([base, ours, theirs]) {
  if (!base || !ours || !theirs) fail('merge-state <base> <ours> <theirs>')
  const result = mergeState(await readFile(base, 'utf8'), await readFile(ours, 'utf8'), await readFile(theirs, 'utf8'))
  await writeFile(ours, result.text)
  return result
}

// Bring the remote push branch into HEAD: fast-forward, or replay local commits on top
// (rebase on the push branch itself, merge on any other branch). STATE merges by section.
export async function vibeSync(options = {}) {
  const context = await vibeSession(options)
  if (!context.remote) return { schemaVersion: 1, ok: true, action: 'none', reason: 'no-remote' }
  if (!context.target) return { schemaVersion: 1, ok: true, action: 'none', reason: 'push-disabled' }
  const { root, remote, target } = context
  if (!(await fetchBranch(root, remote, `refs/heads/${target}`, `refs/remotes/${remote}/${target}`))) {
    return { schemaVersion: 1, ok: true, action: 'none', reason: 'remote-branch-missing', target }
  }
  const upstream = `refs/remotes/${remote}/${target}`
  const head = await sha(root, 'HEAD')
  const theirs = await sha(root, upstream)
  if (await ancestor(root, theirs, head)) return { schemaVersion: 1, ok: true, action: 'none', head, target }
  if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim()) fail('커밋하지 않은 변경이 있어 원격을 가져올 수 없습니다. 먼저 커밋하세요.')
  if (await ancestor(root, head, theirs)) {
    if (!context.branch) fail('detached HEAD는 fast-forward할 수 없습니다.')
    await git(root, ['merge', '--ff-only', '--quiet', upstream])
    return { schemaVersion: 1, ok: true, action: 'ff', head: await sha(root, 'HEAD'), target }
  }
  const action = context.branch === target ? 'rebase' : 'merge'
  try {
    if (action === 'merge') await mergeCheckout(root, context.runtime, ['--no-edit', '--quiet'], upstream)
    else await git(root, [...await stateMergeArgs(root, context.runtime), 'rebase', '--quiet', upstream])
  } catch (error) {
    const conflicts = error.conflicts ?? await unmerged(root)
    if (action === 'rebase') await git(root, ['rebase', '--abort'], [1, 128])
    fail(`원격 ${target}과 충돌했습니다. 직접 ${action}해 충돌을 해결하세요.`, conflicts.length ? conflicts : [error.stderr || error.message])
  }
  return { schemaVersion: 1, ok: true, action, head: await sha(root, 'HEAD'), target }
}

// What the others finished while this session was away comes into its branch before more work is built
// on the old base: the integration branch, then land as the remote has it, else the local one.
// Always a merge — task results, unlanded rows, participant heads and wip snapshots name this
// branch's commits, so they are never rewritten. A conflict aborts that merge and names the files.
// Integration comes first: it can already hold how another session resolved a conflict with land.
// taken: what came in ({ ref, merged, action }), also when a later merge conflicts. integration: what
// openIntegrationBranch says, null outside it. create: make the integration branch when there is none.
export async function syncLand({ create = false, ...options } = {}, injected = {}) {
  const context = await vibeSession(options)
  const { root, remote } = context
  const land = context.branches.land ?? context.branches.landTarget
  if (!land || land === context.branch) return { schemaVersion: 1, ok: true, action: 'none', reason: land ? 'on-land' : 'land-unset' }
  const taken = []
  const take = async (ref, theirs, args) => {
    if (await ancestor(root, theirs, 'HEAD')) return null
    if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim()) return { reason: 'dirty', land: ref, behind: theirs }
    try { await mergeCheckout(root, context.runtime, ['--quiet', ...args], theirs) } catch (error) {
      return { reason: 'conflict', land: ref, behind: theirs, conflicts: error.conflicts?.length ? error.conflicts : [(error.stderr || error.message).trim().slice(-400)] }
    }
    taken.push({ ref, merged: theirs, action: await sha(root, 'HEAD') === theirs ? 'ff' : 'merge' })
    return null
  }
  const name = context.branches.integration
  const integration = await outsideIntegration(context) ? null : await openIntegrationBranch(context, injected, { create })
    .catch((error) => ({ name, tip: null, reason: 'refused', error: [error.message, ...error.details ?? []].join(' ') }))
  const done = (value) => ({ schemaVersion: 1, ...value, taken, ...(integration ? { integration } : {}) })
  if (integration?.tip) {
    const stopped = await take(integration.scope === 'remote' ? `refs/remotes/${remote}/${name}` : `refs/heads/${name}`, integration.tip, ['-m', `Merge ${name} into ${context.branch}`])
    if (stopped) return done({ ok: false, ...stopped })
  }
  let ref = `refs/heads/${land}`
  try { if (remote && await fetchBranch(root, remote, ref, `refs/remotes/${remote}/${land}`)) ref = `refs/remotes/${remote}/${land}` } catch (error) {
    return done({ ok: false, reason: 'error', land: ref, error: [error.message, ...error.details ?? []].join(' ') })
  }
  if (!(await exists(root, ref))) return done({ ok: true, action: taken.at(-1)?.action ?? 'none', reason: 'land-missing', land })
  const stopped = await take(ref, await sha(root, ref), ['-m', `Merge ${land} into ${context.branch ?? 'HEAD'}`])
  if (stopped) return done({ ok: false, ...stopped })
  const last = taken.at(-1)
  return done({ ok: true, action: last?.action ?? 'none', head: await sha(root, 'HEAD'), land: ref, ...(last ? { merged: last.merged } : {}) })
}

// Final integration uses the candidate after sync/merge. A project without spec/ stays supported;
// an existing but incomplete spec is an error. WIP checkpoint/handoff does not call this gate.
export async function assertSpecClose(root, commit) {
  const { lint, close } = await specErrors(root, commit)
  if (lint.length || close.length) fail(`${lint.length ? 'spec lint' : 'spec close'} 실패: 문서 구조와 마감 상태를 고친 뒤 최종 반영하세요. 원격 인계는 vibe checkpoint --handoff를 사용하세요.`, [...lint, ...close].slice(0, 10))
}

// What lint and the task lifecycle find in the spec files of one commit: { lint, close }, a line each.
export async function specErrors(root, commit) {
  const none = { lint: [], close: [] }
  const spec = await git(root, ['ls-tree', '-z', commit, '--', 'spec'])
  if (!spec) return none
  if (!spec.startsWith('040000 tree ')) fail('spec lint 실패: spec/은 디렉터리여야 합니다.')
  const entries = (await git(root, ['ls-tree', '--name-only', '-z', `${commit}:spec`])).split('\0').filter(Boolean)
  // SETTINGS alone configures branch movement without bootstrapping a spec document tree.
  if (entries.every((name) => name === 'SETTINGS.md')) return none
  // Publication sends this commit, not the index or working tree. Snapshot only its spec files so
  // unrelated dirty files remain supported and an unstaged repair cannot mask HEAD. Lint reads
  // Markdown; of any other file (a view, a file its folder may not hold) it reads the name alone.
  const files = (await git(root, ['ls-tree', '-r', '--name-only', '-z', commit, '--', 'spec'])).split('\0').filter(Boolean)
  const candidate = await mkdtemp(path.join(os.tmpdir(), 'gusta-spec-close-'))
  try {
    const specs = files.map((file) => `${commit}:${file}`)
    const documents = files.flatMap((file, index) => file.endsWith('.md') ? [index] : [])
    const contents = files.map(() => '')
    for (const [position, content] of (await batchShow(root, documents.map((index) => specs[index]))).entries()) contents[documents[position]] = content
    // In a temporary snapshot every destination is distinct. Bound fallback Git
    // subprocesses and wait for in-flight writes even if another file fails.
    const directories = new Map()
    await readInOrder(files, async (file, index) => {
      const destination = path.join(candidate, file)
      const directory = path.dirname(destination)
      if (!directories.has(directory)) directories.set(directory, mkdir(directory, { recursive: true }))
      await directories.get(directory)
      await writeFile(destination, contents[index] ?? await git(root, ['show', specs[index]]))
    }, contents.some(value => value == null) ? 4 : 16)
    const { lintSpec } = await import('./spec-lint.mjs')
    const { errors } = await lintSpec({ targetRoot: candidate, readSource: (file) => git(root, ['show', `${commit}:${file}`], [128]) })
    const issues = await specCloseIssues(candidate)
    return { lint: errors, close: issues.map((issue) => `${issue.where} ${issue.id}: ${issue.reason ?? `invalid st:${issue.st ?? '(none)'}`}`) }
  } finally { await rm(candidate, { recursive: true, force: true }) }
}

// The land branch holds `commit` now: the finished tasks in its tree leave the coordination
// branch's unlanded table (result.coordination, only when some were waiting). The landing itself
// already succeeded, so a coordination failure is reported and never thrown.
async function settleLanded(context, result, commit) {
  if (result.ok && !result.deployed && result.mode !== 'pr') {
    const { syncLandedTaste } = await import('./taste.mjs')
    const taste = await syncLandedTaste(context, commit, result.target ?? context.branch)
    if (taste) result.taste = taste
  }
  const coordination = await recordLanded(context, commit).catch((error) => ({ error: error.message }))
  return coordination ? { ...result, coordination } : result
}

// A landing that moved nothing on the remote (push: false, land current or undecided) still leaves
// its commits there as a work copy, under the rule of every work copy (SETTINGS session-push): this
// branch, never land, plan or deploy. sessionBranch says where they are, or why they stay here and
// what sends them; a failed copy is reported and the landing stands.
async function copyLanded(context, result, head, tag) {
  const copy = await publishSessionBranch(context, { head })
  const next = copy.pushed ? null
    : copy.reason === 'not-a-session-branch' ? `${copy.branch ?? 'A detached checkout'} is not sent as a work copy (land, plan, deploy or the default branch), so these commits are on this device only. vibe checkpoint --tag ${tag ?? '<tag>'} keeps them on the remote as wip/<tag>.`
    : copy.head ? `git push ${copy.remote} ${head}:refs/heads/${copy.branch}` : null
  return { ...result, sessionBranch: next ? { ...copy, next } : copy }
}

// Land HEAD the way SETTINGS says: land-via pr opens a PR into land; push: true publishes to the
// push branch (a rejection means someone pushed first — sync and retry); otherwise a land branch
// other than this one takes the work as a local merge. Nothing to do is not an error.
// version auto adds the bump on top of the verified HEAD when land is the release branch; every
// retry syncs and decides again from the new remote tip, so a version never rises twice.
export async function vibePush(options = {}, injected = {}) {
  const context = await vibeSession(options)
  if (context.yammy) fail('Yammy 후보는 vibe yammy save로 보존하세요.')
  const { branches } = context
  const integration = Object.hasOwn(injected, 'integration') ? injected.integration : (await import('./integration-run.mjs')).finalizeIntegration
  if (integration && branches.land) {
    await (injected.assertWorkspace ?? assertImplementationWorkspace)({ ...options, workspace: context.workspace })
    // The session's own tag (its worktree marker): another tag would register a second participant
    // for the same branch while the session's own stays working and holds the gate.
    const marker = await readFile(path.join(context.workspace.git.gitDir, 'gusta-session.json'), 'utf8').then(JSON.parse).catch(() => null)
    const tag = options.tag ?? (marker?.root === context.root ? marker.tag : null) ?? createHash('sha256').update(context.branch).digest('hex').slice(0, 8)
    const result = await integration({ ...options, tag })
    const landed = result.pushed ?? result.landed
    if (result.ok && landed && !(await git(context.root, ['status', '--porcelain', '--untracked-files=all'])).trim() && await ancestor(context.root, 'HEAD', landed)) await git(context.root, ['merge', '--ff-only', '--quiet', landed])
    if (options.waitCi && result.pushed) {
      try { result.ci = await (injected.ci ?? vibeCIWait)({ ...options, commit: result.pushed, branch: result.target }); result.ok = result.ok && result.ci.ok }
      catch (error) { result.ok = false; result.ci = { ok: false, outcome: 'error', error: error.message } }
    }
    return result
  }
  if (!context.target && !branches.landTarget) {
    // Land is this branch and nothing is pushed: what is committed here has landed. An undecided
    // land commits on the current branch too (gusta-start), so it lands the same way — or its
    // finished tasks would wait in unlanded for good.
    const head = await sha(context.root, 'HEAD')
    return settleLanded(context, await copyLanded(context, { schemaVersion: 1, ok: true, pushed: null, reason: branches.unset ? 'land-unset' : 'push-disabled' }, head, options.tag), head)
  }
  if (await designOf(context.workspace)) fail('이 checkout은 디자인 중입니다(vibe design). 사용자에게 디자인이 끝났는지 확인하고 gusta-design-mode 마감(vibe design verify → end → 커밋) 뒤 push하세요.')
  if (branches.via === 'pr' && branches.landTarget) return landByPR(context, options)
  if (!context.target) return landLocal(context, options, injected.now)
  if (!context.remote) fail('push할 원격이 없습니다. spec/SETTINGS.md push를 false로 두거나 원격을 추가하세요.')
  let last
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const synced = await vibeSync(options)
    const head = await sha(context.root, 'HEAD')
    await assertVerified(context, options.verifiedCommit, head)
    await assertSpecClose(context.root, head)
    const tracking = `refs/remotes/${context.remote}/${context.target}`
    const tip = await exists(context.root, tracking) ? await sha(context.root, tracking) : undefined
    const bump = await bumpFor(context, 'push', synced.reason === 'remote-branch-missing' ? null : tip, head, injected.now)
    const pushed = bump.commit ?? head
    try {
      const diffBase = options.diffBase ?? tip
      await git(context.root, ['push', '--quiet', context.remote, `${pushed}:refs/heads/${context.target}`])
      const result = await settleLanded(context, { schemaVersion: 1, ok: true, pushed, diffBase, target: context.target, remote: context.remote, attempts: attempt, sync: synced.action, version: await adoptBump(context.root, bump), ...released(bump) }, pushed)
      if (options.waitCi) {
        try { result.ci = await vibeCIWait({ ...options, diffBase, commit: pushed, branch: context.target }); result.ok = result.ci.ok }
        catch (error) { result.ok = false; result.ci = { ok: false, outcome: 'error', error: error.message } }
      }
      return result
    } catch (error) {
      last = error.stderr || error.message
      if (!/rejected|non-fast-forward|fetch first|stale info/i.test(last)) break
    }
  }
  return fail('push하지 못했습니다.', [last])
}

// push: false with land on another branch: take land in first (STATE by section) so land itself
// only fast-forwards, then move the local land branch to HEAD.
async function landLocal(context, options, now) {
  const { root } = context
  const land = context.branches.landTarget
  const ref = `refs/heads/${land}`
  if (!(await exists(root, ref))) fail(`land 브랜치 ${land}가 없습니다. 브랜치를 만들거나 /gusta config로 land를 고치세요.`)
  if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim()) fail('커밋하지 않은 변경이 있습니다. 먼저 커밋하세요.')
  let merged = false
  if (!(await ancestor(root, ref, 'HEAD'))) {
    try { await mergeCheckout(root, context.runtime, ['--no-edit', '--quiet'], ref); merged = true } catch (error) {
      fail(`${land}과 충돌했습니다. 직접 merge해 충돌을 해결한 뒤 다시 반영하세요.`, error.conflicts?.length ? error.conflicts : [error.stderr || error.message])
    }
  }
  const head = await sha(root, 'HEAD')
  await assertVerified(context, options.verifiedCommit, head)
  await assertSpecClose(root, head)
  const bump = await bumpFor(context, 'push', await sha(root, ref), head, now)
  const landed = bump.commit ?? head
  const moved = await advanceBranch(context, land, landed)
  if (['dirty', 'diverged', 'moved'].includes(moved)) fail(`${land}에 반영하지 못했습니다(${moved === 'dirty' ? '그 브랜치 checkout에 커밋하지 않은 변경' : '그 사이 브랜치가 움직임'}). 다시 실행하세요.`, [landed])
  return settleLanded(context, await copyLanded(context, { schemaVersion: 1, ok: true, pushed: null, landed, target: land, mode: 'local', merged, local: moved, version: await adoptBump(root, bump), ...released(bump) }, landed, options.tag), landed)
}

// land-via pr: publish this branch and open a PR into land (gh when available; otherwise the
// caller opens it from base/head).
async function landByPR(context, options) {
  const { root, remote, branch } = context
  const land = context.branches.landTarget
  if (!remote) fail('PR을 올릴 원격이 없습니다.')
  if (!branch) fail('detached HEAD는 PR로 올릴 수 없습니다. 브랜치를 만든 뒤 다시 실행하세요.')
  if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim()) fail('커밋하지 않은 변경이 있습니다. 먼저 커밋하세요.')
  const head = await sha(root, 'HEAD')
  await assertVerified(context, options.verifiedCommit, head)
  await assertSpecClose(root, head)
  const report = await git(root, ['push', PUSH_REPORT, remote, `${head}:refs/heads/${branch}`])
  await recordPush({ root, remote, branch, commit: head, report })
  const gh = (args) => execute('gh', args, { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }).then((result) => result.stdout.trim())
  let pr = null, prError = null
  try { pr = (await gh(['pr', 'create', '--base', land, '--head', branch, '--fill'])).split('\n').pop() } catch (error) {
    pr = await gh(['pr', 'view', branch, '--json', 'url', '--jq', '.url']).catch(() => null)
    if (!pr) prError = (error.stderr || error.message || '').trim().slice(-500)
  }
  const result = { schemaVersion: 1, ok: true, pushed: head, target: branch, mode: 'pr', base: land, pr, prError, version: { skipped: bumpGate(context.settings.values, context.branches, 'push') } }
  // The PR has not merged: only what land already holds (as last fetched) has landed.
  const tracking = `refs/remotes/${remote}/${land}`
  return await exists(root, tracking) ? settleLanded(context, result, tracking) : result
}

// Prepare checked-out trees with Git's two-tree fast-forward, without moving either ref.
// If a checkout or the compare-and-swap transaction refuses, undo prepared trees in reverse.
async function deployLocal(context, source, from, previous, commit) {
  const { root, branches: { deploy } } = context
  const prepared = [], updates = []
  try {
    for (const [branch, old] of [[source, from], [deploy, previous]]) {
      const ref = `refs/heads/${branch}`
      if (old === commit) { updates.push(`verify ${ref} ${old}`); continue }
      updates.push(old ? `update ${ref} ${commit} ${old}` : `create ${ref} ${commit}`)
      const holder = context.workspace.git.worktrees.find((tree) => tree.branch === branch)
      if (!holder) continue
      const cwd = holder.path
      const self = await realpath(cwd).catch(() => cwd) === root
      if (branch === deploy && self) fail(`${deploy}에 반영하지 못했습니다(self). 다른 checkout에서 다시 배포하세요.`)
      // A staged change matching the incoming tree would otherwise be lost on rollback.
      const dirty = self ? await git(cwd, ['diff', '--cached', '--quiet', old], [1]) === null
        : (await git(cwd, ['status', '--porcelain', '--untracked-files=no'])).trim()
      if (dirty) {
        if (branch === source) fail(`${source}에 버전 커밋을 올리지 못해 ${deploy}에 배포하지 않았습니다(dirty).`)
        fail(`${deploy}에 반영하지 못했습니다(dirty). ${deploy} checkout의 변경을 커밋한 뒤 다시 배포하세요.`)
      }
      await git(cwd, ['read-tree', '-m', '-u', old, commit])
      prepared.push({ cwd, old })
    }
    await gitInput(root, ['update-ref', '--stdin'], updates.join('\n') + '\n')
    return previous ? 'ff' : 'created'
  } catch (error) {
    const failed = []
    for (const { cwd, old } of prepared.reverse()) {
      try { await git(cwd, ['read-tree', '-m', '-u', commit, old]) } catch { failed.push(cwd) }
    }
    if (failed.length) fail('배포하지 않았습니다. 복구하지 못한 checkout을 확인하세요.', [error.message, ...failed])
    throw error
  }
}

// vibe deploy: fast-forward the deploy branch to land — the commit the final gate verified when
// it landed. A deploy branch with commits land lacks is refused: merge it into land and verify first.
// The move is a release (ARCH-37): the commit the CLI adds holds the version bump (version auto)
// and the release record. It goes on land and deploy together (one atomic push; one local
// ref transaction): a deploy branch holding a commit land lacks would be
// refused by every other clone, and land must not record a release that did not happen.
// injected.now: the clock.
export async function vibeDeploy(options = {}, injected = {}) {
  const context = await vibeSession(options)
  if (context.yammy) fail('Yammy 후보 브랜치에서 배포할 수 없습니다.')
  const { root, remote, branches } = context
  if (!branches.deploy) fail('deploy 브랜치가 정해지지 않았습니다. /gusta config deploy <branch>로 정하세요.')
  const source = branches.land ?? context.branch
  if (!source) fail('배포할 land 브랜치가 정해지지 않았습니다. /gusta init으로 정하세요.')
  if (source === branches.deploy) return { schemaVersion: 1, ok: true, deployed: null, reason: 'land-is-deploy', to: branches.deploy }
  if (await designOf(context.workspace)) fail('이 checkout은 디자인 중입니다(vibe design). 디자인 마감 뒤 배포하세요.')
  const onRemote = branches.push
  if (onRemote && !remote) fail('배포할 원격이 없습니다.')
  const ref = (branch) => onRemote ? `refs/remotes/${remote}/${branch}` : `refs/heads/${branch}`
  for (let attempt = 1; ; attempt += 1) {
    if (onRemote && !(await fetchBranch(root, remote, `refs/heads/${source}`, ref(source)))) fail(`원격에 land 브랜치 ${source}가 없습니다. 먼저 vibe push로 반영하세요.`)
    if (!onRemote && !(await exists(root, ref(source)))) fail(`land 브랜치 ${source}가 없습니다.`)
    const from = await sha(root, ref(source))
    const present = onRemote ? await fetchBranch(root, remote, `refs/heads/${branches.deploy}`, ref(branches.deploy)) : await exists(root, ref(branches.deploy))
    const previous = present ? await sha(root, ref(branches.deploy)) : null
    if ((options.verifiedCommit && options.verifiedCommit !== from) || (options.diffBase && options.diffBase !== previous)) fail('배포 범위가 바뀌었습니다. 선택한 변경과 land·deploy의 커밋을 다시 확인하세요.')
    if (previous === from) return { schemaVersion: 1, ok: true, deployed: null, reason: 'up-to-date', from: source, to: branches.deploy, commit: from }
    if (previous && !(await ancestor(root, previous, from))) {
      const extra = (await git(root, ['log', '--format=%h %s', `${from}..${previous}`])).trim().split('\n').slice(0, 10)
      fail(`${branches.deploy}에 ${source}에 없는 커밋이 있습니다. ${source}에 ${branches.deploy}를 먼저 합치고 검증한 뒤 다시 배포하세요.`, extra)
    }
    const bump = await bumpFor(context, 'deploy', previous, from, injected.now)
    const commit = bump.commit ?? from
    let local
    if (onRemote) {
      const targets = [`${commit}:refs/heads/${branches.deploy}`]
      if (bump.commit) targets.unshift(`${commit}:refs/heads/${source}`)
      try { await git(root, ['push', '--quiet', ...(bump.commit ? ['--atomic'] : []), remote, ...targets]) } catch (error) {
        // Someone pushed land first: decide again from the new tip. Neither branch has moved.
        if (bump.commit && attempt < 3 && /rejected|non-fast-forward|fetch first|stale info/i.test(error.stderr ?? '')) continue
        fail(bump.commit ? `${source}·${branches.deploy} 두 브랜치를 함께 올리지 못해 배포하지 않았습니다. 두 브랜치와 릴리스 기록은 그대로입니다.` : `${branches.deploy}에 배포하지 못했습니다.`, [(error.stderr || error.message).trim()])
      }
      if (bump.commit) await git(root, ['update-ref', ref(source), commit])
      await git(root, ['update-ref', ref(branches.deploy), commit])
      if (bump.commit) await forwardBranch(context, source, commit)
      local = await advanceBranch(context, branches.deploy, commit)
    } else local = await deployLocal(context, source, from, previous, commit)
    const result = await settleLanded(context, { schemaVersion: 1, ok: true, deployed: commit, previous, from: source, to: branches.deploy, remote: onRemote ? remote : null, local, version: bump.version, ...released(bump) }, commit)
    if (onRemote && options.waitCi) {
      try { result.ci = await vibeCIWait({ ...options, diffBase: previous ?? undefined, commit, branch: branches.deploy }); result.ok = result.ci.ok }
      catch (error) { result.ok = false; result.ci = { ok: false, outcome: 'error', error: error.message } }
    }
    return result
  }
}

// The land (or current) branch on the remote as last fetched: { branch, ref, head }; head is null
// when this clone has never seen it there.
async function upstreamOf(context) {
  const branch = context.target ?? context.branch
  const ref = context.remote && branch ? `refs/remotes/${context.remote}/${branch}` : null
  return { branch, ref, head: ref ? await resolveCommit(context.root, ref) : null }
}

// Take a task for this session on the coordination branch (src/vibe-coord.mjs claimSession): no
// push target, clean tree or commit is needed, and nothing in the working tree changes. Without
// --task it registers the session. Refused — a ClaimError — while another live session holds the
// task or a file it declares, another session's finished copy waits to land, or the remote had it
// first (lost). --lanes and --tasks reserve that work for the session, and --release ends that.
export async function vibeClaim(input = {}, injected = {}) {
  const words = (value) => value === undefined ? undefined : [value].flat().flatMap((entry) => `${entry}`.split(/[\s,]+/)).filter(Boolean)
  const options = { ...input, lanes: words(input.lanes), tasks: words(input.tasks) }
  const reserving = options.lanes !== undefined || options.tasks !== undefined
  if (options.release && (options.task || reserving)) fail('--release는 --task·--lanes·--tasks와 함께 쓰지 않습니다. 세션의 예약 전체를 끝냅니다.')
  if (options.task && reserving) fail('--lanes·--tasks는 예약이고 --task는 지금 할 태스크 하나의 선점입니다. 따로 실행하세요.')
  if (reserving && !options.lanes?.length && !options.tasks?.length) fail('--lanes나 --tasks에 예약할 이름이 필요합니다.')
  if (!SESSION_TAG.test(options.tag ?? '') || (options.task && !TASK_ID.test(options.task))) fail('claim에는 --tag와 선택적 --task T###가 필요합니다.')
  assertSessionTag(options.tag)
  if (options.repairTask !== undefined && (typeof options.repairTask !== 'boolean' || options.repairTask && !options.task)) fail('repairTask에는 task와 boolean 값이 필요합니다.')
  if (options.mode !== undefined && !['pair', 'autopilot'].includes(options.mode)) fail('--mode는 pair 또는 autopilot입니다.')
  const context = await vibeSession(options, { unborn: true })
  await assertCoordinator(context, 'claim')
  const { head } = await upstreamOf(context)
  const landState = head ? await git(context.root, ['show', `${head}:spec/STATE.md`], [128]) : null
  return claimSession(context, options, { landState, injected })
}

// This session's presence row. In a Git repository — one without a commit yet included, the
// coordination branch being an orphan — it lives on the coordination branch (written and published
// there, nothing for the caller to commit); only a target without Git keeps it in STATE.
export async function vibeBeat(options = {}, injected = {}) {
  if (!SESSION_TAG.test(options.tag ?? '')) fail('--tag에는 영숫자 2-8자의 세션 tag가 필요합니다.')
  assertSessionTag(options.tag)
  if (options.mode !== undefined && !['pair', 'autopilot'].includes(options.mode)) fail('--mode는 pair 또는 autopilot입니다.')
  if (options.doing !== undefined && options.doing !== '-' && !TASK_ID.test(options.doing)) fail('--doing은 T### 또는 -입니다.')
  const workspace = await inspectWorkspace(options)
  if (workspace.git) {
    const context = await vibeSession({ ...options, inspection: workspace }, { unborn: true })
    await assertCoordinator(context, 'beat')
    return beatSession(context, options, injected)
  }
  const file = path.join(workspace.git?.root ?? workspace.targetRoot, 'spec/STATE.md')
  const text = await readOptional(file)
  if (text === null) fail('spec/STATE.md가 없습니다.')
  const existing = activeRows(text).find((row) => row.tag === options.tag)
  if (options.end) {
    await writeFile(file, upsertActive(text, { tag: options.tag }, { remove: true }))
    return { schemaVersion: 1, tag: options.tag, removed: Boolean(existing) }
  }
  if (!existing && !options.mode) fail('새 세션 행에는 --mode가 필요합니다.')
  const at = minuteNow()
  const row = { tag: options.tag, host: options.host ?? existing?.host ?? hostName(), mode: options.mode ?? existing.mode, since: existing?.since ?? at, at, doing: options.doing ?? existing?.doing ?? '-' }
  await writeFile(file, upsertActive(text, row))
  return { schemaVersion: 1, row }
}

// Snapshot the working tree (tracked, untracked, not ignored) onto wip/<tag> without touching
// HEAD, the index or the current branch. Each snapshot builds on the previous one, so the
// push is always a fast-forward.
export async function vibeCheckpoint(options = {}, injected = {}) {
  if (!SESSION_TAG.test(options.tag ?? '')) fail('--tag에는 세션 tag가 필요합니다.')
  assertSessionTag(options.tag)
  const context = await vibeSession(options)
  const { root, remote } = context
  if (options.handoff && !remote) fail('원격 인계에는 Git remote가 필요합니다. --remote로 지정하세요.')
  // A snapshot is a work copy: it goes to the remote under the same rule as a session branch (SETTINGS session-push).
  const publish = Boolean(remote && (context.target || context.branches.sessionPush || options.handoff))
  const local = `refs/heads/wip/${options.tag}`
  const tracking = remote ? `refs/remotes/${remote}/wip/${options.tag}` : null
  let fetchError = null
  if (publish) await fetchBranch(root, remote, `refs/heads/wip/${options.tag}`, tracking).catch((error) => { fetchError = [error.message, ...(error.details ?? [])].join('\n') })
  const known = []
  for (const ref of [local, tracking].filter(Boolean)) if (await exists(root, ref)) known.push(await sha(root, ref))
  let previous = known[0] ?? null
  if (known.length === 2 && known[0] !== known[1] && await ancestor(root, known[0], known[1])) previous = known[1]
  // A snapshot carries uncommitted files off this device: none of them may hold a toolkit secret's value.
  const leaked = await leakedFiles(root, await heldSecrets(root))
  if (leaked.length) fail('커밋하지 않은 파일에 secret 값이 있어 스냅샷을 만들지 않았습니다 — 그 값을 파일에서 지우세요.', leaked.map(({ file, ids }) => `${file} (secret ${ids.join(', ')})`))
  const tree = await workingTree(root)
  const head = await sha(root, 'HEAD')
  const changed = !(previous && (await git(root, ['rev-parse', `${previous}^{tree}`])).trim() === tree && await ancestor(root, head, previous))
  const parents = previous ? [previous] : []
  if (!previous || !(await ancestor(root, head, previous))) parents.push(head)
  const message = `checkpoint ${options.tag}: ${options.message ?? 'work in progress'}`
  const commit = changed ? (await git(root, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message])).trim() : previous
  await git(root, ['update-ref', local, commit])
  let pushed = false, pushError = null
  if (publish) {
    try { await git(root, ['push', '--quiet', remote, `${local}:refs/heads/wip/${options.tag}`]); pushed = true } catch (error) { pushError = error.stderr || error.message }
  }
  const branch = `wip/${options.tag}`
  // A coordination event too: the session's row gets its commit and a fresh `at` and is published,
  // so a long task does not read as a dead session elsewhere. The snapshot stands whatever it says.
  const coordination = await (async () => await isDelegated(context) ? { skipped: 'worker-checkout' } : recordCheckpoint(context, options.tag, injected, { handoff: Boolean(options.handoff) }))()
    .catch((error) => ({ error: error.message }))
  return { schemaVersion: 1, ...(options.handoff ? { ok: pushed, purpose: 'handoff' } : {}), changed, commit, tree, branch, remote,
    remoteBranch: remote ? `${remote}/${branch}` : null, pushed, pushError, ...(fetchError ? { fetchError } : {}), coordination,
    verification: { status: 'unverified', checksRun: false },
    next: options.next ?? `Continue unfinished work from ${pushed ? `${remote}/${branch}` : branch}; inspect remaining tasks and verification failures before final integration.` }
}

export { summarize as summarizeState }
function summarize(text) {
  const map = sections(text)
  const rows = (name) => tableRows(map.get(name))
  const tasks = rows('tasks').map(([id, title, , dep, st]) => ({ id, title, dep, st }))
  const pending = rows('ssot').filter(([, rev, tasked]) => Number(tasked) < Number(rev)).map(([id, rev, tasked, delta]) => ({ id, rev: Number(rev), tasked: Number(tasked), pending: delta }))
  const reviews = rows('review').filter(([, st]) => st?.startsWith('ready@')).map(([id, st]) => ({ id, st }))
  const ideation = rows('ideation').filter(([, st]) => /^(open|ready)@/.test(st ?? '')).map(([id, st]) => ({ id, st }))
  // The inbox is coordination: the branch's, or this STATE's while it still has the old section.
  const inbox = inboxEntries(map.get('inbox') ?? [])
  return { tasks, pending, reviews, ideation, inbox }
}

// The comparisons this machine holds that are still open (ARCH-33), as a `comparisons` field that is left out when
// there is none. A reading that fails leaves it out too: status never fails on a comparison.
async function comparisonsField(workspace) {
  if (!workspace.git) return {}
  const open = await import('./choices.mjs').then(({ openComparisons }) => openComparisons(workspace.git.root)).catch(() => [])
  return open.length ? { comparisons: open } : {}
}

const timeboxesOf = (tasks, fields) => tasks.flatMap(({ id }) => {
  const timebox = exploreValue(fields.get(id)?.get('explore'))
  return timebox ? [{ id, timebox }] : []
})
// explore timeboxes of the STATE rows, in row order.
export const exploreTimeboxes = async (root, tasks) => timeboxesOf(tasks, await taskFields(root))
// The open plans with the stage each has reached (ARCH-43): the last one its document here says was finished or
// skipped, null when that document cannot be read. The reader loads late, so a status with no open plan pays nothing.
async function openPlans(root, ideation) {
  if (!ideation.length) return []
  const { sketchStage } = await import('./vibe-sketch-save.mjs')
  return readInOrder(ideation, async ({ id, st }) => {
    const text = await readFile(path.join(root, 'spec/ideation', `${id}.md`), 'utf8').catch(() => null)
    return { id, st, stage: text === null ? null : sketchStage(text, id).stage }
  })
}
const stIssues = (tasks, fields) => {
  const rows = new Set(tasks.map(({ id }) => id))
  const issues = tasks.flatMap((task) => {
    const file = fields.get(task.id)?.get('st')
    return [...(TASK_ST.test(task.st ?? '') ? (/^done@/.test(task.st) ? [{ id: task.id, where: 'STATE', st: task.st, reason: 'stale-done-row' }] : []) : [{ id: task.id, where: 'STATE', st: task.st ?? null }]),
      ...(!fields.has(task.id) ? [] : !TASK_ST.test(file ?? '') ? [{ id: task.id, where: 'file', st: file ?? null }] : /^done@/.test(file) ? [{ id: task.id, where: 'file', st: file, reason: 'unarchived-done' }] : [])]
  })
  for (const [id, values] of fields) if (TASK_ID.test(id) && !rows.has(id)) issues.push({ id, where: 'file', st: values.get('st') ?? null, reason: 'missing-state-row' })
  return issues
}

// Shared final-close status check, without remote ownership/report scans or archived history reads.
export async function specCloseIssues(root) {
  const state = (await readOptional(path.join(root, 'spec/STATE.md'))) ?? ''
  return stIssues(summarize(state).tasks, await taskFields(root))
}

// The task checks this clone ran lately (each command's last runs in timings.json) and the ones that
// average over a minute: candidates for the final gate, decided by a person (gusta-update). A command
// ARCH now lists only under batch was moved already: the task tier refuses it, so it is left out.
async function recentTaskChecks(workspace, root) {
  const rows = taskTimingRows(await readTimings(runtimeRoot(workspace)))
  if (!rows.length) return null
  const verify = await readVerification(root), same = (a) => (b) => a === b.trim().replace(/\s+/g, ' ')
  const summary = taskCheckSummary(rows.filter(({ command }) => !verify.batch.some(same(command)) || verify.task.some(same(command))))
  return summary.runs ? summary : null
}

// The sessions that did not finish (ARCH-47), one row for each tag: from the run records of this clone, then from the
// coordination record. active: its session rows with their `stale` flag, the caller's own included. unlanded: its finished
// tasks. open(id): whether a claimed task is still to be done. A record that cannot be read leaves its row out.
async function unfinishedSessions(workspace, { tag, active, unlanded, open, landed }) {
  const rows = new Map(), cell = (value) => value && value !== '-' ? value : null
  const folder = path.join(runtimeRoot(workspace), 'loops')
  const runs = await readInOrder(await readdir(folder).catch(() => []), async (name) => {
    try {
      const directory = path.join(folder, name)
      // Each record is read from the checkout it belongs to: the clone's worktrees share the store.
      const run = await inspectLoop(directory, (await readJSON(path.join(directory, 'loop.json')))?.cwd)
      const ended = run.endedAt ? CLEAN_ENDS.includes(run.reason) && run.status !== 'failed' : ['running', 'heartbeat-stale', 'unknown-host'].includes(run.health)
      return ended ? null : { tag: run.tag ?? name, branch: run.sessionWorkspace?.branch ?? run.sessionBranch?.branch ?? null, host: run.host === os.hostname() ? hostName() : run.host ?? null, source: 'run' }
    } catch { return null }
  })
  for (const run of runs) {
    // The session went on elsewhere: its live row names another host.
    if (run && !active.some((row) => row.tag === run.tag && !row.stale && cell(row.host) && row.host !== run.host)) rows.set(run.tag, run)
  }
  const live = new Set(active.filter((row) => !row.stale).map((row) => row.tag))
  const add = (row) => { if (row.tag !== tag && row.tag !== GROUP_TAG && !live.has(row.tag) && !rows.has(row.tag)) rows.set(row.tag, { tag: row.tag, branch: cell(row.branch), host: cell(row.host), source: 'coord' }) }
  for (const row of active) if (TASK_ID.test(row.doing) && open(row.doing) || unlanded.some((task) => task.tag === row.tag && !landed.has(task.id))) add(row)
  for (const row of unlanded) if (!landed.has(row.id)) add(row)
  return [...rows.values()].sort((a, b) => a.tag < b.tag ? -1 : 1)
}

// `vibe status --section progress`: what projectProgress says, from this checkout, the coordination record and the work
// groups of this machine. It asks no remote, so it says what the Progress tab says (WEB-54). A record that cannot be
// read counts as no hold.
async function progressSection(workspace, context, root, text, injected) {
  const now = new Date().toISOString()
  const coordination = async () => {
    const { doc } = await coordView(context, { fetch: false, injected })
    // Live is what a claim calls live: the row's `at` or a fresh snapshot.
    const sessions = (await sessionActivity(context, doc, { fetched: false })).others.filter((row) => !row.stale)
    return { doc, sessions }
  }
  // A work group of this machine is a session at work on the tasks of its busy attempts and of those in review.
  const attempts = async () => {
    const runtime = await readRuntime(runtimeRoot(workspace))
    return Object.values(runtime.attempts).filter((entry) => workerBusy(entry) ? !isStale({ at: entry.heartbeatAt ?? entry.createdAt }, now) : pendingReview(entry))
      .flatMap((entry) => unitTasks(entry).map((doing) => ({ tag: runtime.groups[entry.group]?.integrationTag ?? GROUP_TAG, doing, lane: entry.lane ?? null })))
  }
  const [quotes, done, record, worked] = await Promise.all([taskQuotes(path.join(root, 'spec/tasks')), doneTasks(root),
    context ? coordination().catch(() => null) : null, context ? attempts().catch(() => []) : []])
  const doc = record?.doc ?? readSessions(text)
  const sessions = [...(record?.sessions ?? []), ...worked]
  const land = context && [context.remote && `refs/remotes/${context.remote}/${context.target ?? context.branch}`, context.branches.land && `refs/heads/${context.branches.land}`]
  const landed = land ? await landedTasks(root, land).catch(() => new Set()) : new Set()
  // A task another session holds and this checkout does not list still holds its files.
  const listed = new Set(tableRows(sections(text).get('tasks')).map(([id]) => id))
  const unlisted = [...new Set([...sessions.map((row) => row.doing), ...doc.reserved.flatMap((row) => [...row.tasks, ...row.working ?? []])])].filter((id) => TASK_ID.test(id) && !listed.has(id) && !done.has(id))
  const elsewhere = await readInOrder(unlisted, async (id) => ({ id, files: await declaredTouches(context, id).catch(() => null) }), 4)
  return projectProgress({ state: text, quotes, done, landed, parked: heldEntries(doc).flatMap((entry) => entry.refs), sessions,
    reservations: doc.reserved, unlanded: doc.unlanded, elsewhere, now })
}

// The inbox, whole and by level, and the requests the owner's answers left for the next planning (ARCH-49). requests
// is null without a coordination record that was read, with no Git or after a failure: a 0 would say nothing waits.
const inboxCounts = (inbox, view) => ({ inbox: inbox.length, inboxLevels: countByLevel(inbox),
  requests: view && !view.error ? requestEntries(view.doc.requests).length : null })

// What a session needs before its first question: who else is working and where (the coordination
// branch, synced with the remote unless fetch is off, plus STATE's old sections while a project
// still has them), what is left, and which way to go.
export async function vibeStatus(options = {}, injected = {}) {
  // A dry run has just read this checkout, its STATE and settings to plan
  // the same preview. Never carry this snapshot into a real loop.
  const preview = options.dryRun ? injected.previewSession : null
  const workspace = preview?.workspace ?? options.inspection ?? await inspectWorkspace(options)
  const root = workspace.git?.root ?? workspace.targetRoot
  const text = preview ? preview.state : await readOptional(path.join(root, 'spec/STATE.md'))
  if (text === null) return { schemaVersion: 1, route: 'architecture', reason: 'spec/STATE.md가 없습니다.', git: Boolean(workspace.git) }
  const cfg = cfgOf(text)
  // Without Git there is no coordination branch: STATE's own sections are the whole picture.
  // A repository without a commit yet has one (an orphan needs no HEAD).
  const context = preview ?? (workspace.git ? await vibeSession({ ...options, inspection: workspace }, { unborn: true, state: text }) : null)
  const settings = context?.settings ?? await readSettings({ root }, text)
  if (options.section === 'progress') return progressSection(workspace, context, root, text, injected)
  // What waits on a person at the shared gate comes first, with the commands to paste.
  let shared = context ? await openIntegration(context).then((store) => store.read({ fetch: options.fetch !== false })).catch((error) => ({ ok: false, reason: 'coordination-unknown', error: error.message })) : null
  // The code branches are fetched once, for the whole status alone; a section reads them as fetched last.
  const fetching = Boolean(context?.remote) && options.fetch !== false && !options.section
  let fetchError = null
  if (fetching) {
    try { await git(root, ['fetch', '--quiet', context.remote]) } catch (error) { fetchError = (error.stderr || error.message).trim() }
  }
  // An open pull request may be merged by now: the first full status after that records the landing.
  if (shared?.ok && shared.state.pull && fetching && !fetchError && !options.dryRun) {
    const { settlePull } = await import('./integration-run.mjs')
    const settled = await settlePull(context, injected).catch(() => null)
    if (settled?.landed || settled?.closed) {
      const next = await (await openIntegration(context)).read()
      if (next.ok) shared = next
    }
  }
  const merged = shared?.ok ? await mergedWork(context, shared.state).catch(() => null) : null
  const attention = shared?.ok ? integrationAttention(shared.state, { merged, finish: finishCommand(context) }) : []
  const result = { schemaVersion: 1, ...(attention.length ? { attention } : {}), tag: options.tag ?? null, cfg: { level: cfg.get('level') ?? null, lang: cfg.get('lang') ?? null },
    settings: { 'ab-mode': settings.values['ab-mode'], land: settings.values.land, landVia: settings.values['land-via'], push: settings.values.push, sessionPush: context?.branches.sessionPush, ...(settings.values['usage-measurement'] ? { 'usage-measurement': true } : {}), deploy: settings.values.deploy, plan: settings.values.plan, version: settings.values.version, unset: settings.unset, ...(settings.legacy.length ? { legacy: settings.legacy } : {}) },
    ...(settings.values.observe ? { observe: OBSERVE_HINT } : {}) }
  // Which way to go, from this checkout alone: the same answer for the whole status and for the
  // route section, which the entry skill reads before it has picked a skill.
  const ownTag = (task) => task.st?.startsWith('doing@') && task.st.split('.')[1] === options.tag
  const routing = async () => {
    const local = summarize(text), design = await designOf(workspace), fields = await taskFields(root)
    const issues = stIssues(local.tasks, fields)
    // What execution (gusta-start, vibe loop) acts on: todo rows, this session's doing rows, and
    // blocked rows (a recovery unit).
    const implementation = { todo: local.tasks.filter((task) => task.st === 'todo').map((task) => task.id),
      resume: local.tasks.filter(ownTag).map((task) => task.id),
      blocked: local.tasks.filter((task) => task.st?.startsWith('blocked@')).map((task) => task.id), explore: timeboxesOf(local.tasks, fields) }
    const executable = implementation.todo.length + implementation.resume.length + implementation.blocked.length > 0
    // An open design comes first: its edits are uncommitted until the user ends it. A broken st
    // (a hand close) is fixed before anything else is chosen: gusta-implement-task's close, then lint.
    // Execution only runs existing tasks: with none, planning is the user's /gusta sketch.
    return { local, design, fields, issues, implementation, executable, route: design ? 'design' : issues.length ? 'repair' : executable ? 'implementation' : 'sketch-first' }
  }
  if (options.section) {
    if (!['inbox', 'route', 'summary'].includes(options.section)) fail('status --section은 inbox|route|summary|progress를 지원합니다.')
    const coordination = context ? await coordView(context, { fetch: options.fetch !== false, tag: options.tag, injected }) : null
    const inbox = coordination ? inboxEntries(coordination.doc.inbox) : summarize(text).inbox
    if (options.section === 'inbox') return { ...result, inbox }
    if (options.section === 'summary') {
      const { route, design, issues, local } = await routing()
      return { ...result, route, design, counts: { ...inboxCounts(inbox, coordination), remaining: local.tasks.length, issues: issues.length }, ideation: await openPlans(root, local.ideation), ...await comparisonsField(workspace),
        ...(coordination?.error ? { coordination: { error: coordination.error } } : {}) }
    }
    // Only what picking a skill needs: no code fetch, no other sessions, no task list.
    return { schemaVersion: 1, ...(attention.length ? { attention } : {}), settings: { unset: settings.unset }, counts: { inbox: inbox.length }, route: (await routing()).route }
  }
  let view = null, landed = new Set()
  if (context) {
    const { branch, head: remoteHead } = await upstreamOf(context)
    const [distance, remoteText, porcelain] = await Promise.all([
      remoteHead && workspace.git.head ? git(root, ['rev-list', '--left-right', '--count', `HEAD...${remoteHead}`]) : '0 0',
      remoteHead ? git(root, ['show', `${remoteHead}:spec/STATE.md`], [128]) : null,
      git(root, ['status', '--porcelain']),
    ])
    const [ahead, behind] = distance.trim().split(/\s+/).map(Number)
    const dirty = porcelain.split('\n').filter(Boolean).length
    result.git = { branch: context.branch, head: workspace.git.head, remote: context.remote, target: branch, remoteHead, ahead, behind, dirty, fetchError }
    view = await coordView(context, { fetch: options.fetch !== false, tag: options.tag, activeFrom: [remoteText], injected })
    const { others: sessions, unlanded } = await sessionActivity(context, view.doc, { tag: options.tag, fetched: fetching && !fetchError })
    const live = new Set(sessions.filter((row) => !row.stale).map((row) => row.tag))
    if (options.tag) live.add(options.tag)
    const doing = summarize(remoteText ?? text).tasks.filter((task) => task.st?.startsWith('doing@')).map((task) => ({ ...task, tag: task.st.split('.')[1] ?? null }))
    result.others = await liveFiles(context, sessions)
    result.orphanDoing = doing.filter((task) => task.tag !== options.tag && !live.has(task.tag))
    result.self = view.doc.active.find((entry) => entry.tag === options.tag) ?? null
    result.unlanded = unlanded
    // Planning committed here but never published to the plan branch (advisory: never fails status).
    const plan = context.branches.plan
    if (plan && !context.yammy) {
      const remotePlan = context.remote && await resolveCommit(root, `refs/remotes/${context.remote}/${plan}`)
      const tracking = remotePlan ?? await resolveCommit(root, `refs/heads/${plan}`)
      // A bare start must see tasks published by another checkout even with land push disabled.
      if (tracking && workspace.git.head && (await git(root, ['rev-list', '-1', `HEAD..${tracking}`, '--', 'spec/STATE.md', 'spec/tasks'])).trim()) result.planAhead = plan
      const tasks = await unpublishedPlanning(root, tracking).catch(() => [])
      if (tasks.length) result.unpublishedPlanning = { plan, tasks, nextAction: `기획 브랜치 ${plan}에 없는 기획 커밋입니다. 그 커밋이 있는 checkout에서 바로 vibe plan-push하세요(다른 세션이 실행 중이어도 미루지 않음).` }
    }
    // Tasks the land branch already archived (its remote copy as last fetched, and its local one):
    // a checkout that has not taken land in yet still shows them todo.
    const land = context.branches.land && await resolveCommit(root, `refs/heads/${context.branches.land}`)
    landed = await landedTasks(root, [remoteHead, land])
  }
  const { local, design, fields, issues, implementation, executable, route } = await routing()
  // Untasked planning input: SSOT deltas (rev > tasked), adopted reviews and legacy open/ready
  // ideation. Only the user-invoked gusta-sketch turns it into tasks; execution never plans it, so it
  // makes no route or unit and only ends a loop as needs-sketch. (Formerly implementation.pending,
  // implementation.reviews and planning.ideation.)
  const sketch = { pending: local.pending, reviews: local.reviews, ideation: await openPlans(root, local.ideation) }
  const untasked = sketch.pending.length + sketch.reviews.length + sketch.ideation.length > 0
  const inbox = view ? inboxEntries(view.doc.inbox) : local.inbox
  const parked = new Set(heldEntries(view ? view.doc : readSessions(text)).flatMap((entry) => entry.refs))
  const done = await doneTasks(root)
  const own = result.self && { ...result.self, stale: isStale(result.self, new Date().toISOString()) }
  const unfinished = view ? await unfinishedSessions(workspace, { tag: options.tag, active: [...result.others, ...(own ? [own] : [])], unlanded: view.doc.unlanded, landed,
    open: (id) => !landed.has(id) && !done.has(id) }) : []
  // held: remaining tasks this session must not start — another live session is doing them
  // (claimed) or reserved them (reserved), it holds a file they declare (files: not now), another
  // session finished them and they have not landed (unlanded), or the land branch has them archived
  // and this checkout has not taken land in yet (landed: sync first).
  const held = view ? (await heldTasks({ ...context, state: text }, { tag: options.tag, doc: view.doc, landed, parked, fields, done,
    sessions: [...result.others.filter((row) => !row.stale), ...(result.self ? [result.self] : [])], live: () => true })).map(({ with: _, ...entry }) => entry) : []
  const taken = new Set(held.map((entry) => entry.id))
  const runnable = local.tasks.filter((task) => !parked.has(task.id) && !taken.has(task.id) && (task.st === 'todo' || ownTag(task)) &&
    (task.dep === '-' || !task.dep || task.dep.split(/[\s,]+/).filter(Boolean).every((id) => done.has(id))))
  const next = (sections(text).get('next') ?? []).filter((line) => line.startsWith('- ')).slice(0, 3)
  const order = usualOrder(runnable.map((task) => task.id), next)
  // lost: tasks this checkout says are ours that someone else holds (the remote had them first).
  // contested: tasks we finished that another session is doing anyway — the coordination branch
  // settles two claims, not a claim against a finished task.
  const coordination = view && { branch: view.branch, ...(view.error ? { error: view.error } : {}), legacy: view.legacy,
    lost: [...view.lost, ...held.filter((entry) => ['claimed', 'reserved', 'unlanded'].includes(entry.reason) && implementation.resume.includes(entry.id) && !view.lost.some((lost) => lost.task === entry.id)).map((entry) => ({ task: entry.id, owner: entry.tag, reason: entry.reason }))],
    contested: view.doc.unlanded.filter((row) => options.tag && row.tag === options.tag).flatMap((row) => result.others.filter((other) => !other.stale && other.doing === row.id).map((other) => ({ task: row.id, owner: other.tag }))),
    push: view.push, sync: view.sync }
  // Advisory: an unreadable timings file or ARCH never fails status.
  const taskChecks = workspace.git ? await recentTaskChecks(workspace, root).catch(() => null) : null
  const integration = shared && { scope: shared.scope, fresh: shared.fresh, ...(shared.reason ? { reason: shared.reason } : {}), phase: shared.state?.gate?.phase ?? null,
    candidate: shared.state?.gate?.candidate ?? null, owner: shared.state?.gate?.owner ?? null,
    participants: Object.values(shared.state?.participants ?? {}).filter((entry) => !['landed', 'withdrawn'].includes(entry.status)).map(({ id, tag, host, branch, head, status, at }) => ({ id, tag, host, branch, head, status, at })) }
  return { ...result, ...(coordination ? { coordination, held } : {}), ...(integration ? { integration } : {}), ...(merged ? { mergedWork: merged } : {}), ...(taskChecks ? { taskChecks } : {}),
    concurrency: (result.others ?? []).some((row) => !row.stale) || (result.orphanDoing ?? []).length > 0 ? 'strict' : 'solo',
    next,
    counts: { ...inboxCounts(inbox, view), parked: inbox.filter((entry) => entry.kind === 'parked').length, waiting: inbox.filter((entry) => entry.kind === 'waiting').length, remaining: local.tasks.length },
    // run, kind: the planned tool/model@effort and the kind of work, only where the task file names them (format checked by lint).
    remaining: local.tasks.map((task) => { const own = fields.get(task.id), run = runValue(own?.get('run')), kind = kindValue(own?.get('kind')); return { ...task, title: task.title.slice(0, 120), ...(run ? { run } : {}), ...(kind ? { kind } : {}) } }), runnable: order,
    // settled: nothing to execute and nothing to repair (untasked sketch input may remain).
    // parkedOnly: nothing runnable, nothing to sketch, only parked or blocked work left.
    issues, settled: !executable && !issues.length, parkedOnly: !runnable.length && !untasked && (parked.size > 0 || implementation.blocked.length > 0),
    ...await comparisonsField(workspace), implementation, sketch, inbox: inbox.slice(0, 3).map(({ id, date, kind, refs, level, subject, text }) => ({ id, date, kind, refs, level, subject, text: text.slice(0, 220) })), inboxMore: inbox.length > 3, unfinished,
    design, route }
}

const which = (command) => execute('sh', ['-c', `command -v ${command}`], { timeout: 5000 }).then(() => true, () => false)

// Everything autopilot needs before the user leaves. needsUser lists what only a person can fix.
// deps.catalog: the caller's agentCatalog read (vibe loop shares its own), else read here for the probe.
export async function vibePreflight(options = {}, deps = {}) {
  if (options.probeWorkspace !== undefined && !['current', 'new'].includes(options.probeWorkspace)) fail('--probe-workspace는 current 또는 new입니다.')
  const context = await vibeSession(options)
  const checks = []
  const add = (name, ok, detail, needsUser = false) => checks.push({ name, ok, detail, needsUser: !ok && needsUser })
  add('push-target', true, context.target ?? 'commit only (SETTINGS push false)')
  // Informational: an undecided land is settled by gusta-init before autopilot starts (common rule 1);
  // autopilot itself commits on the current branch, so it never blocks here.
  // version auto: which command raises the version, or why none does.
  const bumpOn = context.branches.deploy && context.branches.deploy !== context.branches.land ? 'deploy' : 'push'
  const version = context.settings.values.version !== 'auto' ? '' : ` · version auto (${bumpGate(context.settings.values, context.branches, bumpOn) ?? `vibe ${bumpOn}`})`
  add('branch-settings', true, context.branches.unset ? 'land 미정 — 맡김은 현재 브랜치에 커밋만 합니다(/gusta init으로 정하면 반영)' : `land ${context.settings.values.land}${context.branches.deploy ? ` → deploy ${context.branches.deploy}` : ''}${version}`)
  // Informational: the agents policy always resolves; one saved without its interpretation only warns.
  const policy = policyFromSettings(context.settings.settings)
  const named = options.provider ?? (options.adapter ? 'command adapter' : null)
  checks.push({ name: 'agents', ok: true, needsUser: false, ...(policy.warning ? { warning: true } : {}),
    detail: `${named ? `${named} (explicit) · ` : ''}policy ${policy.source}: ${policy.tools.join(',')}${policy.warning ? ` — ${policy.warning}` : ''}` })
  // Where sessions coordinate, whether events reach the remote, and how the last publish went. A
  // coordination branch this checkout cannot write needs a person: SETTINGS coord differs from the
  // clone's or names a code branch, the name collides with another ref, the branch is checked out,
  // or Git has no user to commit as — the loop would die at its first claim. A remote in backoff
  // only delays publishing.
  const coordination = await coordView(context, { fetch: false, writable: true })
  const reach = coordination.push.enabled ? `→ ${coordination.push.remote} at every event` : `(this clone only: ${coordination.push.reason === 'disabled' ? 'coord-push false' : 'no remote'})`
  const { last, backoff } = coordination.push
  const blocked = coordination.error ?? (coordination.writable?.ok === false ? coordination.writable.error : null)
  add('coord-push', !blocked, blocked ?? `${coordination.branch} ${reach}${last ? ` · last publish ${last.at}: ${last.pushed ? 'pushed' : last.reason}` : ''}${backoff ? ` · remote backoff (${backoff.reason}) until ${backoff.until}` : ''}${coordination.push.unpublished ? ' · unpublished events go with the next one' : ''}`, true)
  if (context.target) {
    if (!context.remote) add('remote', false, 'no git remote for SETTINGS push', true)
    else {
      try {
        await git(context.root, ['push', '--dry-run', '--quiet', context.remote, `HEAD:refs/heads/${context.target}`])
        add('push-permission', true, `${context.remote}/${context.target}`)
      } catch (error) {
        const detail = (error.stderr || error.message).trim()
        // Being behind is fine (vibe push syncs first); auth or network failures are not.
        const behind = /rejected|non-fast-forward|fetch first/i.test(detail)
        add('push-permission', behind, behind ? `${context.remote}/${context.target} (behind; vibe push syncs)` : detail, !behind)
      }
    }
  }
  // Design edits wait for the user watching them; nobody is there to end the design.
  const design = await designOf(context.workspace)
  add('design', !design, design ? `design in progress since ${design.since} (${design.tag}) — end it with gusta-design-mode first` : 'none', true)
  const dirty = (await git(context.root, ['status', '--porcelain'])).split('\n').filter(Boolean)
  add('clean', dirty.length === 0, dirty.length ? `${dirty.length} uncommitted paths — commit or leave them out of unit commits` : 'clean')
  const { lintSpec } = await import('./spec-lint.mjs')
  const lint = await lintSpec({ targetRoot: context.root })
  add('spec-lint', lint.ok, lint.ok ? `${lint.warnings.length} warnings` : lint.errors.slice(0, 5).join(' / '))
  add('keep-awake', process.platform !== 'darwin' || await which('caffeinate'), process.platform === 'darwin' ? 'caffeinate' : `${process.platform}: keep the machine awake yourself`)
  let workflows = false
  try { await access(path.join(context.root, '.github/workflows')); workflows = true } catch {}
  if (workflows && context.target) {
    const gh = await execute('gh', ['auth', 'status'], { timeout: 10000 }).then(() => true, () => false)
    const repo = context.remote ? githubRepository(await git(context.root, ['remote', 'get-url', context.remote])) : null
    const token = (options.env ?? process.env).GITHUB_TOKEN ?? (options.env ?? process.env).GH_TOKEN
    // Informational: CI nobody can read is skipped and reported as unchecked, never a reason to stop.
    add('ci-access', true, gh ? 'gh' : token ? 'token API' : repo ? 'public HTML (no gh/token: a private repo\'s CI is reported unchecked for later)' : 'no GitHub repository: CI is reported unchecked for later')
  }
  const verify = await readVerification(context.root)
  // A command the policy skips or refuses needs no local executable. Other commands (including
  // inseparable mixed commands) still have to be available in this checkout.
  const e2e = await (deps.e2ePreflight ?? e2ePreflight)(context.root, { verify, batch: options.verify })
  const runnable = (tier, list) => list.filter((command) => !e2e.issues?.some((issue) => issue.tier === tier && issue.command === command && ['refuse', 'skip'].includes(issue.action)))
  const commands = [...runnable('task', verify.task), ...runnable('batch', options.verify ?? verify.batch)]
  const executables = [...new Set(commands.map((command) => command.match(/^(?:\w+=\S+\s+)*([\w./-]+)/)?.[1]).filter(Boolean))]
  const missing = []
  for (const command of executables) {
    const available = await execute('sh', ['-c', 'command -v "$1"', 'gusta-verify', command], { cwd: context.root, env: options.env ?? process.env, timeout: 5000 }).then(() => true, () => false)
    if (!available) missing.push(command)
  }
  const verificationDetail = missing.length ? `missing commands: ${missing.join(', ')}`
    : verify.plan ? `plan: ${verify.plan.source}; task: ${verify.task.length}, batch: ${verify.batch.length}, CI: ${verify.ci.length}; successful checks reuse only matching declared inputs and execution scope`
    : verify.declared ? `task: ${verify.task.length}, batch: ${verify.batch.length}; conditional checks remain in ARCH guidance`
    : `declared:false, partial:${verify.partial}; legacy ARCH: changed tests + fast checks at task tier; reconcile project rules and select batch commands before code push`
  add('verification', missing.length === 0, verificationDetail, true)
  // The E2E policy never stops a run: `vibe check` refuses or skips the command itself. This row
  // only tells the owner, before leaving, that the declared verification lists E2E the stage does
  // not run (warning: true) — ok stays true and nobody is asked.
  checks.push({ name: 'e2e-policy', ok: true, detail: e2e.detail, needsUser: false, ...(e2e.warning ? { warning: true } : {}) })
  if (options.probe) checks.push(await probeWorker(context, { ...options, permissionMode: await permissionMode(options, context.root), headlessMcp: await readSetting({ root: context.root }, 'headless-mcp') }, { policy, catalog: deps.catalog, blocked: deps.blocked }))
  return { schemaVersion: 1, ok: checks.every((check) => check.ok), checks, needsUser: checks.filter((check) => check.needsUser) }
}

const PROBE_SCHEMA = { type: 'object', additionalProperties: false, required: ['ran', 'exitCode', 'denied', 'note'],
  properties: { ran: { type: 'boolean' }, exitCode: { type: 'integer' }, denied: { type: 'boolean' }, note: { type: 'string' } } }

export function probeFailureKind({ denied = false, note = '', code } = {}) {
  if (denied || /EACCES|EPERM|permission denied|operation not permitted|sandbox.*(?:denied|blocked)|approval.*(?:denied|required)/i.test(note)) return 'permission'
  if (/ENOTFOUND|EAI_AGAIN|ECONN(?:REFUSED|RESET)|ETIMEDOUT|network (?:is )?(?:unreachable|access|error|restricted)|could not resolve|unable to resolve|fetch failed/i.test(note)) return 'network'
  if (code === 'ENOENT' || /MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|cannot find (?:module|package)|command not found|missing (?:dependencies|dependency)|node_modules.*(?:missing|not found|ENOENT)/i.test(note)) return 'dependency'
  return 'command'
}

// The probe's tool·model·effort: an explicit --provider as given unless a limit holds it, else the first tool of the
// agents policy (not at a usage limit) at its cheapest combination (routeAgent probe). null: no usable tool, with the
// reasons, and with `limits` when only they stop it: those whose reset lets it run first.
async function probeRoute(context, options, { policy, catalog, blocked }) {
  const store = await readLimits(context.runtime), now = Date.now()
  // A loop hands in the limits that hold now: the probe runs on a tool that can answer.
  const held = blocked ? await blocked() : activeLimits(store, now)
  const named = options.provider && !accounts(options.provider).length && !policy.excludedAccounts?.length ? { tool: options.provider, model: options.model ?? null, effort: options.effort ?? null } : null
  const free = (route, limits) => !limits.some((limit) => (limit.account ?? DEFAULT_ACCOUNT) === DEFAULT_ACCOUNT && limitHolds(limit, route))
  const asNamed = (limits) => named && free(named, limits) ? named : null
  if (asNamed(held)) return { route: named }
  const read = catalog ?? (() => agentCatalog({ targetRoot: context.root, env: options.env ?? process.env }, { agents: policy.tools.join(',') }))
  const known = await read()
  if (!known) {
    // A loop whose command adapter needs no catalog hands in none: the named tool, else the first installed CLI that no limit
    // holds, at its own setting. A limit on one model family says nothing of that setting.
    const installed = named ? [named] : (await Promise.all(['claude', 'codex'].map(async (tool) => await which(tool) ? [{ tool, model: null, effort: null }] : []))).flat()
    const first = (limits) => installed.find((route) => free(route, limits.filter((limit) => route.model || !limit.family))) ?? null
    const route = first(held)
    return route || !installed.length ? { route } : { route, unusable: installed.map((entry) => `${runLabel(entry)}: usage-limit`), limits: firstRelease(held, first) }
  }
  const usage = routingUsage(store, policy.tools, now)
  const during = (limits) => routeAgent({ role: 'probe', policy, usage, catalog: known, explicit: { tool: options.provider, model: options.model, effort: options.effort }, blocked: limitBlocks(limits) })
  const routed = during(held)
  return routed.chosen ? { route: routed.chosen } : { route: null, unusable: routed.skipped.map(({ option, reason }) => `${runLabel(option)}: ${reason}`),
    limits: firstRelease(held, (limits) => during(limits).chosen ?? asNamed(limits)) }
}

// Runs the command once through a real headless worker in a fresh, never-trusted worktree —
// the same place work-group workers run — so a permission gap shows before the user leaves.
async function probeWorker(context, options, routing = {}) {
  const { claudeOptionalFlags, claudeEffort, providerEnvironment } = await import('./agent-adapter.mjs')
  const { providerFlags } = await import('./work-providers.mjs')
  const { workInternals } = await import('./work-groups.mjs')
  const { route, unusable, limits } = await probeRoute(context, options, routing)
  // Nothing for a person to fix: the caller waits for the reset or stops until then.
  if (limits?.length) return { name: 'worker-probe', ok: false, needsUser: false, failureKind: 'usage-limit', permissionMode: options.permissionMode, limits, detail: limitHint(limits) }
  if (unusable) return { name: 'worker-probe', ok: false, needsUser: true, failureKind: 'agents', permissionMode: options.permissionMode, detail: `SETTINGS agents의 도구를 쓸 수 없습니다 (gusta agents로 확인): ${unusable.join(', ')}` }
  const provider = route?.tool ?? 'codex'
  const model = route?.model ?? null, effort = route?.effort ?? null
  const allow = options.allowTool ?? []
  const place = options.probeWorkspace === 'current' ? null : await workInternals.destination({ workspace: context.workspace, cwd: context.root }, `probe-${randomUUID().slice(0, 8)}`)
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-probe-'))
  const bypass = options.permissionMode === 'bypass'
  const probeRoot = place ?? context.root
  if (place) await git(context.root, ['worktree', 'add', '--detach', '--quiet', place, 'HEAD'])
  try {
    const prompt = `Run exactly this shell command once with your shell tool from the current directory, and nothing else:\n${options.probe}\nThen report JSON {"ran":bool,"exitCode":int,"denied":bool,"note":string}; denied=true when the tool call was refused for permission. In note, include the exact failure code and a short diagnostic distinguishing missing dependencies, network failure, permission denial, or command failure. Do not install dependencies, retry, or change permissions.`
    const schemaFile = path.join(temporary, 'schema.json')
    const resultFile = path.join(temporary, 'result.json')
    await writeFile(schemaFile, JSON.stringify(PROBE_SCHEMA))
    const { agyArguments, agyInput, agyEvent } = await import('./agy.mjs')
    const args = provider === 'claude'
      ? ['--print', '--output-format', 'json', '--json-schema', JSON.stringify(PROBE_SCHEMA), '--permission-mode', bypass ? 'bypassPermissions' : 'acceptEdits', '--permission-prompts', 'none',
          '--tools', 'Bash,Read', '--allowedTools', ['Read', ...allow].join(',')]
      : provider === 'agy' ? agyArguments({ access: bypass ? 'bypass' : 'acceptEdits', model, effort, schema: schemaFile })
      : [...(bypass ? ['exec', '--dangerously-bypass-approvals-and-sandbox'] : ['-a', 'never', 'exec', '--sandbox', 'workspace-write']), '--output-schema', schemaFile, '--output-last-message', resultFile,
          ...(model ? ['--model', model] : []), ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []), '-']
    if (provider === 'claude') args.push(...(model ? ['--model', model] : []), ...(effort ? ['--effort', claudeEffort(effort)] : []))
    const env = providerEnvironment(provider, options.env ?? process.env, effort, null, route?.account)
    // Same optional flags (MCP isolation included) as the workers it stands in for.
    if (provider === 'claude') args.push(...claudeOptionalFlags(await providerFlags(provider, { env }), { headlessMcp: options.headlessMcp }))
    const output = await new Promise((resolve, reject) => {
      const child = spawn(provider, [...accountArguments(provider, route?.account), ...args], { cwd: probeRoot, env, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = '', stderr = '', timedOut = false, forced
      const kill = (signal) => { try { process.platform === 'win32' ? child.kill(signal) : process.kill(-child.pid, signal) } catch {} }
      const stop = () => { kill('SIGTERM'); forced ??= setTimeout(() => kill('SIGKILL'), 2000) }
      const timer = setTimeout(() => { timedOut = true; stop() }, Number(options.probeTimeoutMs ?? 15 * 60 * 1000))
      const abort = () => { timedOut = true; stop() }
      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
      child.stdout.on('data', (chunk) => { stdout += chunk; if (stdout.length > 1024 * 1024) { timedOut = true; stop(); stdout = stdout.slice(0, 1024 * 1024) } })
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
      child.on('error', (error) => { clearTimeout(timer); reject(error) })
      child.on('close', (code) => { if (timedOut) kill('SIGKILL'); clearTimeout(timer); clearTimeout(forced); options.signal?.removeEventListener('abort', abort); code === 0 && !timedOut ? resolve(stdout) : reject(new Error(`${provider} ${timedOut ? 'probe timeout/output limit/stopped' : `exited ${code}`}: ${stderr.trim()}`)) })
      child.stdin.on('error', () => {})
      child.stdin.end(provider === 'agy' ? agyInput(prompt) : prompt)
    })
    // agy ends its run at a denied command: no answer, but the denial is reported.
    const agyResult = provider === 'agy' ? output.split('\n').map(agyEvent).filter((event) => event?.event === 'result').at(-1)?.result : null
    const result = provider === 'claude' ? JSON.parse(output).structured_output
      : provider === 'agy' ? agyResult?.structured_output ?? (agyResult?.denied_actions?.length ? { ran: false, exitCode: null, denied: true, note: 'agy denied the command' } : null)
      : JSON.parse(await readFile(resultFile, 'utf8'))
    const ok = Boolean(result?.ran) && !result.denied && result.exitCode === 0
    return { name: 'worker-probe', ok, needsUser: !ok, failureKind: ok ? null : probeFailureKind(result), ran: Boolean(result?.ran), exitCode: result?.exitCode ?? null, permissionMode: options.permissionMode, route: runLabel({ tool: provider, model, effort }),
      detail: `${provider} ${options.permissionMode}: ${result?.denied ? 'denied' : `exit ${result?.exitCode}`} — ${result?.note ?? ''}`.trim(), allowTool: allow, workspace: probeRoot, workspaceMode: place ? 'new' : 'current',
      projectSettings: probeRoot === context.root ? 'current checkout: project settings available; effective permissions checked by this probe' : 'new worktree: project allowlist and installed dependencies may differ' }
  } catch (error) {
    return { name: 'worker-probe', ok: false, needsUser: true, failureKind: probeFailureKind({ note: error.message, code: error.code }), permissionMode: options.permissionMode,
      workspace: probeRoot, workspaceMode: place ? 'new' : 'current', detail: error.message }
  } finally {
    if (place) await git(context.root, ['worktree', 'remove', '--force', place], [128]).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
}

// Keep the machine awake while unattended work runs (macOS caffeinate, bounded by hours).
export async function vibeAwake(options = {}) {
  const context = await vibeSession(options)
  const file = path.join(context.runtime, 'awake.json')
  const previous = JSON.parse((await readOptional(file)) ?? 'null')
  const running = previous?.host === os.hostname() && (() => { try { process.kill(previous.pid, 0); return true } catch { return false } })()
  if (options.stop) {
    if (running) process.kill(previous.pid, 'SIGTERM')
    await rm(file, { force: true })
    return { schemaVersion: 1, stopped: Boolean(running) }
  }
  if (process.platform !== 'darwin') return { schemaVersion: 1, ok: false, reason: `${process.platform}: keep the machine awake yourself` }
  if (running) return { schemaVersion: 1, ok: true, pid: previous.pid, until: previous.until, reused: true }
  const hours = Number(options.hours ?? 12)
  if (!Number.isFinite(hours) || hours <= 0 || hours > 72) fail('--hours는 0보다 크고 72 이하입니다.')
  const child = spawn('caffeinate', ['-i', '-m', '-s', '-t', String(Math.round(hours * 3600))], { detached: true, stdio: 'ignore' })
  child.unref()
  const until = new Date(Date.now() + hours * 3600000).toISOString()
  await mkdir(context.runtime, { recursive: true })
  await writeFile(file, JSON.stringify({ pid: child.pid, host: os.hostname(), until }))
  return { schemaVersion: 1, ok: true, pid: child.pid, until }
}

// Compatibility API: callers still receive an exit code; CLI prints one bounded summary.
export async function vibeCheck(options = {}, command) {
  const { runVibeCheck } = await import('./vibe-check.mjs')
  const result = await runVibeCheck(options, command)
  process.stdout.write(`${JSON.stringify(result)}\n`)
  return result.exitCode
}

// The record of an omakase project (ARCH-59): omakase.mjs.
export const vibeOmakase = async (options = {}, injected = {}) => (await import('./omakase.mjs')).vibeOmakase(options, injected)
