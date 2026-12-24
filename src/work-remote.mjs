import { access } from 'node:fs/promises'
import path from 'node:path'
import { git, gitInput } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { heldSecrets, leakedCommits, refuseSecrets } from './secret-guard.mjs'
import { workingTree } from './check-cache.mjs'
import { controlTransaction } from './loop-control.mjs'
import { vibeSession } from './vibe-session.mjs'
import { yammyBranch } from './yammy-policy.mjs'
import { readRuntime, transaction } from './work-runtime.mjs'
import { progressChecks } from './work-progress.mjs'
import { activeAttempt, unitBranch } from './work-policy.mjs'
import { workInternals } from './work-groups.mjs'

// The remote copy of a work group: what another device needs to go on from where this one stopped.
// The group branch, every unit branch holding commits the group branch lacks, and a snapshot of each
// unit workspace's uncommitted files (wip/<attempt8>) go up as they are, fast-forward only. The group's
// runtime record goes up as one parentless commit on work-record/<id>: it holds no project file, so it
// starts no code CI. What only this device can use (worktree paths, processes, provider sessions, logs,
// command output, the coordinator's session label) stays here.
const { repository, now, fail } = workInternals
export const recordBranch = (id) => `work-record/${id}`
export const snapshotBranch = (attemptId) => `wip/${attemptId.slice(0, 8)}`
export const snapshotRef = (attemptId) => `refs/gusta/checkpoints/${attemptId}`
// Keeps the record both devices last saw in this clone: `work pull` merges against it.
export const seenRef = (id) => `refs/gusta/work-records/${id}`
const exists = (file) => access(file).then(() => true, () => false)
const take = (value, keys) => Object.fromEntries(keys.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]))
const text = (value) => `${JSON.stringify(value, null, 2)}\n`
const reason = (error) => String(error.stderr || error.message).trim().slice(-400)
const tipOf = async (root, ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null
export const within = async (root, older, newer) => (await git(root, ['merge-base', '--is-ancestor', older, newer], [1, 128])) !== null

export const GROUP_KEYS = ['id', 'branch', 'baseRef', 'baseCommit', 'status', 'createdAt', 'limits', 'verify', 'review', 'reviewPaths', 'reviewLines', 'allowTools', 'taskScope', 'push', 'remote',
  'integrationTag', 'ownerSession', 'agentChecks', 'verified', 'ready', 'integration', 'finishFailure', 'pushed', 'lastRun']
const ATTEMPT_KEYS = ['id', 'group', 'taskId', 'tasks', 'lane', 'owner', 'contributors', 'branch', 'startCommit', 'touches', 'status', 'reason', 'error', 'createdAt', 'decisions', 'decision', 'directive',
  'verifiedCommit', 'submittedBase', 'submissionId', 'submittedAt', 'risk', 'agentChecks', 'workerRoute', 'checkpoint', 'targetCommit', 'candidateCommit', 'integratedCommit', 'integratedAt', 'releasedAt']
const REVIEW_KEYS = ['id', 'attempt', 'tasks', 'group', 'owner', 'status', 'verdict', 'summary', 'findings', 'commit', 'baseCommit', 'submissionId', 'createdAt', 'finishedAt', 'releasedAt', 'invalidatedAt', 'invalidationReason', 'reason']
const RUN_KEYS = ['id', 'adapter', 'providers', 'workers', 'startedAt', 'stoppedAt', 'dispatched', 'outcome', 'failures', 'autopilot', 'decisionWaitMs', 'limit', 'limitHits']
const DISPATCH_KEYS = ['id', 'runner', 'role', 'slot', 'provider', 'model', 'route', 'status', 'startedAt', 'finishedAt', 'error', 'summary']

const review = (value) => take(value, REVIEW_KEYS)
function portableAttempt(attempt, head, snapshot) {
  return {
    ...take(attempt, ATTEMPT_KEYS),
    ...(attempt.dispatch ? { dispatch: take(attempt.dispatch, DISPATCH_KEYS) } : {}),
    ...(attempt.correction ? { correction: review(attempt.correction) } : {}),
    ...(attempt.review ? { review: review(attempt.review) } : {}),
    ...(attempt.reviewHistory?.length ? { reviewHistory: attempt.reviewHistory.map(review) } : {}),
    ...(attempt.steps?.length ? { steps: attempt.steps.map((step) => ({ ...take(step, ['taskId', 'commit', 'at']), verification: progressChecks(step.verification) ?? [] })) } : {}),
    ...(attempt.verification ? { verification: progressChecks(attempt.verification) } : {}),
    ...(attempt.integrationVerification ? { integrationVerification: progressChecks(attempt.integrationVerification) } : {}),
    // Only a unit still in progress is rebuilt elsewhere: its branch tip and, when its workspace held
    // uncommitted files, their snapshot.
    ...(activeAttempt(attempt) && head ? { head, ...(snapshot ? { snapshot } : {}) } : {}),
  }
}

// The part of a group's runtime state every device shares.
export function portable(state, id, { groupTip = null, heads = {}, snapshots = {} } = {}) {
  const group = state.groups[id]
  return {
    schemaVersion: 1,
    group: { ...take(group, GROUP_KEYS), ...(group.ownerSession ? { ownerSession: take(group.ownerSession, ['branch', 'tag']) } : {}),
      ...(group.lastRun ? { lastRun: take(group.lastRun, RUN_KEYS) } : {}), ...(groupTip ? { head: groupTip } : {}),
      // A runner alive when this was written: its units are still that device's.
      ...(group.runner ? { running: take(group.runner, ['host', 'startedAt']) } : {}) },
    attempts: Object.fromEntries(Object.values(state.attempts).filter((entry) => entry.group === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((entry) => [entry.id, portableAttempt(entry, heads[entry.id], snapshots[entry.id])])),
    history: (state.history ?? []).filter((entry) => entry.group === id).map(({ sequence, ...entry }) => entry),
  }
}

// Where remote calls run and under which rule: the checkout the command runs in (another worktree of
// the clone when that one vanished), the group's remote, SETTINGS session-push, and the branches that
// are never a work copy.
export async function remoteLink(context, group = null) {
  let root = context.cwd
  if (!(await exists(root))) {
    root = null
    for (const tree of context.workspace.git.worktrees) if (!tree.bare && tree.path && await exists(tree.path)) { root = tree.path; break }
    if (!root) throw new Error('no checkout of this clone is left to read SETTINGS from')
  }
  const session = await vibeSession({ targetRoot: root })
  const { land, landTarget, deploy, plan, coord, sessionPush } = session.branches
  return { root, remote: group?.remote ?? session.remote, copy: Boolean(sessionPush), kept: [land, landTarget, deploy, plan, coord, `${coord}-integration`].filter(Boolean) }
}

// { tips: { <branch>: <sha> }, main: <the remote's default branch> } for the named branches.
async function listRemote(link, branches) {
  const listed = await runRemote(link, ['ls-remote', '--symref', link.remote, 'HEAD', ...[...new Set(branches)].map((branch) => `refs/heads/${branch}`)])
  const tips = {}
  let main = null
  for (const line of listed.split('\n').filter(Boolean)) {
    const [value, ref] = line.split('\t')
    if (value.startsWith('ref: ')) { if (ref === 'HEAD') main = value.slice('ref: refs/heads/'.length) }
    else if (ref?.startsWith('refs/heads/')) tips[ref.slice('refs/heads/'.length)] = value
  }
  return { tips, main }
}
// The remote's record commit, or null: also when the remote does not answer or copies are off.
export async function remoteRecord(link, id) {
  if (!link.remote || !link.copy) return null
  return (await listRemote(link, [recordBranch(id)]).catch(() => ({ tips: {} }))).tips[recordBranch(id)] ?? null
}

// The workspace's files (tracked, untracked, not ignored) as a commit on the unit's checkpoint ref,
// without touching HEAD, the index or the branch. Each snapshot builds on the previous one, so its
// push is a fast-forward. onto (publishing): the snapshot the remote has, or null — the new one builds
// on that, so a snapshot that never left this device (one holding a secret's value, say) is not in
// what goes up. dirty: the workspace holds files its HEAD lacks. dirtyOnly: a clean workspace gets no
// new snapshot.
export async function snapshotWorkspace(workspace, attemptId, label, { dirtyOnly = false, onto } = {}) {
  const ref = snapshotRef(attemptId)
  const tree = await workingTree(workspace)
  const head = (await git(workspace, ['rev-parse', 'HEAD'])).trim()
  const dirty = (await git(workspace, ['rev-parse', 'HEAD^{tree}'])).trim() !== tree
  const previous = await tipOf(workspace, ref)
  const base = onto === undefined ? previous : onto && await tipOf(workspace, onto) ? onto : null
  const direct = previous && (previous === base || await tipOf(workspace, `${previous}^1`) === (base ?? head))
  if (direct && (await git(workspace, ['rev-parse', `${previous}^{tree}`])).trim() === tree) return { commit: previous, dirty }
  if (dirtyOnly && !dirty) return { commit: null, dirty }
  const parents = base ? [base] : []
  if (!base || !(await within(workspace, head, base))) parents.push(head)
  const commit = (await git(workspace, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', `checkpoint ${label} ${now()}`])).trim()
  await git(workspace, ['update-ref', ref, commit])
  return { commit, dirty }
}

// A snapshot goes up like any work copy: never over another device's, never with a secret's value.
// Returns whether it reached the remote; never throws.
export async function pushSnapshot(link, attemptId, commit) {
  try {
    if (!link.remote || link.kept.includes(snapshotBranch(attemptId)) || (await leakedCommits(link.root, null, commit, await heldSecrets(link.root), { remote: link.remote })).length) return false
    await runRemote(link, ['push', '--quiet', '--no-follow-tags', link.remote, `${commit}:refs/heads/${snapshotBranch(attemptId)}`])
    return true
  } catch { return false }
}

// The uncommitted files of every unit workspace still on this device: { snapshots: { <attempt>: <commit> }
// for the dirty ones, unsaved: [{ attempt, error }] }. tips (publishing): the remote's branch tips.
export async function snapshotUnits(state, id, tips) {
  const snapshots = {}, unsaved = []
  for (const attempt of Object.values(state.attempts)) {
    if (attempt.group !== id || attempt.cleanedAt || !attempt.workspace || ['failed', 'preparing'].includes(attempt.status) || !(await exists(attempt.workspace))) continue
    try {
      const saved = await snapshotWorkspace(attempt.workspace, attempt.id, attempt.taskId, { dirtyOnly: true, ...(tips ? { onto: tips[snapshotBranch(attempt.id)] ?? null } : {}) })
      if (saved.dirty) snapshots[attempt.id] = saved.commit
    } catch (error) { unsaved.push({ attempt: attempt.id, error: reason(error) }) }
  }
  return { snapshots, unsaved }
}

// This device's side of a group: its branch tips and its record.
export async function describeGroup(root, state, id, snapshots = {}) {
  const group = state.groups[id], attempts = Object.values(state.attempts).filter((entry) => entry.group === id)
  const groupTip = await tipOf(root, `refs/heads/${group.branch}`), heads = {}
  for (const attempt of attempts) {
    const tip = attempt.branch ? await tipOf(root, `refs/heads/${attempt.branch}`) : null
    if (tip) heads[attempt.id] = tip
  }
  return { group, attempts, groupTip, heads, record: portable(state, id, { groupTip, heads, snapshots }) }
}

async function recordTree(root, files) {
  const entries = []
  for (const [name, body] of Object.entries(files)) entries.push(`100644 blob ${String(await gitInput(root, ['hash-object', '-w', '--stdin'], body)).trim()}\t${name}`)
  return String(await gitInput(root, ['mktree'], `${entries.join('\n')}\n`)).trim()
}
const leased = (tips, branches) => branches.flatMap((branch) => [`--force-with-lease=refs/heads/${branch}:${tips[branch]}`, `:refs/heads/${branch}`])
const ownedBranch = attempt => attempt.managed && attempt.branch === unitBranch(attempt.group, attempt.lane, attempt.taskId, attempt.id)
// Cleanup proves ownership of one exact snapshot. Another device may since have advanced it.
const retiredSnapshot = (attempt, tips) => attempt.cleanedAt && !attempt.branchKept && attempt.prunedCheckpoint &&
  tips[snapshotBranch(attempt.id)] === attempt.prunedCheckpoint

// Snapshots the unit workspaces, then pushes what the remote lacks: branches and snapshots
// fast-forward only, the record only over the commit this device last saw there. A remote that moved
// on (another device published) is not overwritten: `work pull` merges first. What prune-branches
// removed here is removed there too, once the pushed group branch holds it. Returns { pushed: true,
// remote, state, tree, refs, removed } or { pushed: false, reason, ... }, with unsaved for workspaces
// that could not be snapshotted; never throws.
export async function publishGroup(link, state, id) {
  const { root, remote } = link
  if (!remote) return { pushed: false, reason: 'no-remote' }
  if (!link.copy) return { pushed: false, reason: 'push-disabled', remote }
  // A candidate branch on the remote is a finished candidate (vibe yammy): work in progress stays here.
  if (yammyBranch(state.groups[id].branch)) return { pushed: false, reason: 'yammy-isolated', remote }
  const name = recordBranch(id)
  if (link.kept.includes(name)) return { pushed: false, reason: 'not-a-session-branch', remote, branch: name }
  let unsaved = []
  const out = (result) => ({ ...result, ...(unsaved.length ? { unsaved } : {}) })
  try {
    const branches = Object.values(state.attempts).filter((entry) => entry.group === id).flatMap((attempt) => [attempt.branch, snapshotBranch(attempt.id)]).filter(Boolean)
    const theirs = await listRemote(link, [name, state.groups[id].branch, ...branches])
    const saved = await snapshotUnits(state, id, theirs.tips), { snapshots } = saved
    unsaved = saved.unsaved
    const { group, attempts, groupTip, heads, record } = await describeGroup(root, state, id, snapshots)
    const copies = groupTip ? [[group.branch, groupTip]] : []
    for (const attempt of attempts) {
      const tip = heads[attempt.id]
      if (tip && attempt.branch !== group.branch && !(groupTip && await within(root, tip, groupTip))) copies.push([attempt.branch, tip])
      if (snapshots[attempt.id]) copies.push([snapshotBranch(attempt.id), snapshots[attempt.id]])
    }
    const expected = group.remoteCopy?.remote === remote ? group.remoteCopy.state : null
    const ahead = (theirs.tips[name] ?? null) === (expected ?? null) ? [] : [name]
    const secrets = await heldSecrets(root), pushes = []
    for (const [branch, tip] of copies) {
      const there = theirs.tips[branch]
      if (there === tip) continue
      if (there && !(await within(root, there, tip))) { ahead.push(branch); continue }
      if (link.kept.includes(branch) || theirs.main === branch) return out({ pushed: false, reason: 'not-a-session-branch', remote, branch })
      if ((await leakedCommits(root, null, tip, secrets, { remote })).length) return out({ pushed: false, reason: 'secret-leak', remote, ref: branch })
      pushes.push(`${tip}:refs/heads/${branch}`)
    }
    if (ahead.length) return out({ pushed: false, reason: 'remote-ahead', remote, refs: ahead, next: `work pull --work ${id}` })
    const body = text(record)
    if (await refuseSecrets(root, body, 'record').then(() => false, () => true)) return out({ pushed: false, reason: 'secret-leak', remote, ref: name })
    const tree = await recordTree(root, { 'record.json': body })
    let commit = theirs.tips[name] ?? null
    if (!commit || group.remoteCopy?.tree !== tree) {
      commit = (await git(root, ['commit-tree', tree, '-m', `work ${id}: group record`])).trim()
      pushes.push(`${commit}:refs/heads/${name}`)
    }
    if (pushes.length) await runRemote(link, ['push', '--quiet', '--no-follow-tags', `--force-with-lease=refs/heads/${name}:${theirs.tips[name] ?? ''}`, remote, ...pushes])
    const removed = []
    for (const attempt of attempts) {
      const pruned = attempt.prunedRefs ?? [], there = attempt.branch ? theirs.tips[attempt.branch] : null
      if (ownedBranch(attempt) && there && pruned.includes(attempt.branch) && groupTip && await within(root, there, groupTip)) removed.push(attempt.branch)
      if (retiredSnapshot(attempt, theirs.tips)) removed.push(snapshotBranch(attempt.id))
    }
    if (removed.length) await runRemote(link, ['push', '--quiet', remote, ...leased(theirs.tips, removed)])
    return out({ pushed: true, remote, state: commit, tree, refs: pushes.map((spec) => spec.slice(spec.indexOf(':') + 1 + 'refs/heads/'.length)), ...(removed.length ? { removed } : {}) })
  } catch (error) { return out({ pushed: false, reason: 'push-failed', remote, error: reason(error), next: `work publish --work ${id}` }) }
}

// The remote's group, fetched into this clone's tracking refs: its record and the tips of the branches
// the record names. null when the remote has none (never published, or ended on some device).
export async function fetchGroup(link, id) {
  const { root, remote } = link, name = recordBranch(id), tracking = (branch) => `refs/remotes/${remote}/${branch}`
  if (!(await listRemote(link, [name])).tips[name]) return null
  await runRemote(link, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${name}:${tracking(name)}`])
  const state = (await git(root, ['rev-parse', '--verify', `${tracking(name)}^{commit}`])).trim()
  const record = await readRecord(root, state)
  const named = [record.group.branch, ...Object.values(record.attempts).flatMap((attempt) => [attempt.head ? attempt.branch : null, attempt.snapshot ? snapshotBranch(attempt.id) : null])].filter(Boolean)
  const { tips } = await listRemote(link, named)
  const found = [...new Set(named)].filter((branch) => tips[branch])
  if (found.length) await runRemote(link, ['fetch', '--quiet', '--no-tags', remote, ...found.map((branch) => `+refs/heads/${branch}:${tracking(branch)}`)])
  return { state, tree: (await git(root, ['rev-parse', `${state}^{tree}`])).trim(), record, tips }
}
// The record a record commit holds, or null when this clone does not have that commit.
export const readRecord = async (root, commit) => { const body = await git(root, ['show', `${commit}:record.json`], [128]); return body === null ? null : JSON.parse(body) }

// When a group ends its remote copy goes too: the record, matching retired snapshots and
// each managed branch under the rule that removed the local one — a unit's once the group
// branch holds it, the group's once a branch it merges into holds it on the remote. A remote record
// this device has not seen is another device's newer work and stays. Returns { removed, kept }, or
// null when this device never published the group. A sweep that left something (kept, or a push that
// failed) is tried again by later sweeps.
export async function dropGroupRemote(link, state, id, groupTip) {
  const { root, remote } = link, group = state.groups[id]
  if (!remote || group.remoteCopy?.remote !== remote) return null
  try {
    const attempts = Object.values(state.attempts).filter((entry) => entry.group === id), name = recordBranch(id)
    const { tips } = await listRemote(link, [name, group.branch, ...attempts.flatMap((attempt) => [attempt.branch, snapshotBranch(attempt.id)]).filter(Boolean)])
    if (tips[name] && tips[name] !== group.remoteCopy.state) return { removed: [], kept: [], reason: 'remote-ahead' }
    // A device can publish a new checkpoint before updating the shared record.
    if (attempts.some(a => a.prunedCheckpoint && tips[snapshotBranch(a.id)] && !retiredSnapshot(a, tips))) {
      return { removed: [], kept: [], reason: 'remote-ahead' }
    }
    const removed = tips[name] ? [name] : [], kept = []
    for (const attempt of attempts) {
      if (retiredSnapshot(attempt, tips)) removed.push(snapshotBranch(attempt.id))
      const there = ownedBranch(attempt) && attempt.cleanedAt && !attempt.branchKept && attempt.branch && attempt.branch !== group.branch ? tips[attempt.branch] : null
      if (there && groupTip && await within(root, there, groupTip)) removed.push(attempt.branch)
    }
    // A pulled copy can have a locally managed worktree for an originally adopted branch (no baseRef).
    if (group.managed && group.baseRef && tips[group.branch]) (await mergedOnRemote(link, group, tips[group.branch]) ? removed : kept).push(group.branch)
    if (removed.length) await runRemote(link, ['push', '--quiet', remote, ...leased(tips, removed)])
    return { removed, kept }
  } catch (error) { return { removed: [], kept: [], reason: 'push-failed', error: reason(error) } }
}
// The group branch's remote copy goes only once the remote's base or push branch holds that tip: a
// merge on this device alone cannot replace the last remote copy.
async function mergedOnRemote(link, group, branchTip) {
  const { merged, land } = group.ready ?? {}, tip = await workInternals.groupResult(link.root, group, branchTip)
  for (const base of merged ? [land] : [...new Set([group.baseRef, group.push].filter(Boolean))]) {
    const tracking = `refs/remotes/${link.remote}/${base}`
    if (await runRemote(link, ['fetch', '--quiet', '--no-tags', link.remote, `+refs/heads/${base}:${tracking}`]).then(() => true, () => false) && await within(link.root, tip, tracking)) return true
  }
  return false
}
// The remote copy when a session's turn ends (work run however it stops, a submission, an integration,
// a saved checkpoint, the group gate, the last work next) and by hand (`work publish`). One publish
// at a time per group. A push that fails is reported with the step's result and never undoes the step.
export async function publishWork(options = {}, given = {}) {
  let remote = null
  try {
    const context = given.context ?? await repository(options)
    const initial = await readRuntime(context.root)
    const id = options.work ?? initial.attempts[options.attempt ?? '']?.group
    const group = id && Object.hasOwn(initial.groups, id) ? initial.groups[id] : null
    if (group?.status !== 'active') return { pushed: false, reason: 'no-record' }
    const link = await remoteLink(context, group)
    remote = link.remote
    for (let attempt = 0; ; attempt++) {
      try {
        return await controlTransaction(path.join(context.root, 'publish', id), async () => {
          const current = await readRuntime(context.root)
          if (current.groups[id]?.status !== 'active') return { pushed: false, reason: 'no-record' }
          const { state, tree, ...result } = await publishGroup(link, current, id)
          if (result.pushed) {
            await transaction(context.root, (live) => { if (live.groups[id]) live.groups[id].remoteCopy = { remote: result.remote, state, tree, at: now() } })
            await git(link.root, ['update-ref', seenRef(id), state])
          }
          return result
        })
      } catch (error) { if (attempt >= 30 || !/transaction is busy/.test(error.message)) throw error }
    }
  } catch (error) { return { pushed: false, reason: 'push-failed', ...(remote ? { remote } : {}), error: reason(error), ...(options.work ? { next: `work publish --work ${options.work}` } : {}) } }
}
export const publishedLine = (published) => `remote copy: ${published.pushed ? `pushed to ${published.remote}` : `not pushed (${published.reason})`}`

// publish by hand: after a push that failed, or sessions that ended without a work command.
export async function workPublish(options = {}) {
  if (!options.work) fail('올릴 작업 묶음을 --work <name>으로 지정하세요.')
  const published = await publishWork(options)
  return { schemaVersion: 1, ok: published.pushed, work: options.work, published }
}

// A group this clone does not have, or has not seen the latest of, on the remote: { remote, state } or null.
export async function remoteTwin(options, id, seen = null) {
  try {
    const context = await repository(options), link = await remoteLink(context)
    const state = await remoteRecord(link, id)
    return state && state !== seen ? { remote: link.remote, state } : null
  } catch { return null }
}
