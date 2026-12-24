import { access, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { git, inspectWorkspace } from './workspace.mjs'
import { workingTree } from './check-cache.mjs'
import { readRuntime, transaction } from './work-runtime.mjs'
import { workInternals } from './work-groups.mjs'
import { activeAttempt, invalidateReview, unitTasks } from './work-policy.mjs'
import { assertImplementationWorkspace } from './session-workspace.mjs'
import { prepareWorkspace } from './workspace-prepare.mjs'
import { vibeSession } from './vibe-session.mjs'
import { openIntegration } from './integration-gate.mjs'
import { remoteLink, fetchGroup, describeGroup, snapshotUnits, readRecord, publishWork, snapshotRef, seenRef, within, GROUP_KEYS } from './work-remote.mjs'

// `work pull`: a work group as the remote has it, on this device (src/work-remote.mjs holds the copy).
const { repository, requireClean, destination, now, creator, fail } = workInternals
const exists = (file) => access(file).then(() => true, () => false)
const same = (first, second) => JSON.stringify(first) === JSON.stringify(second)
const time = (value, key) => Date.parse(value?.[key] ?? '') || 0
// Results a group records with their time: the newer one stands when both devices have one.
const TIMED = { lastRun: 'stoppedAt', verified: 'at', ready: 'at', pushed: 'at', finishFailure: 'at' }
// Decided per device: the session that owns the group there.
const SHARED = GROUP_KEYS.filter((key) => key !== 'ownerSession')
// What a unit's record keeps of this device when the other device's state replaces the rest.
const PLACED = ['workspace', 'gitDir', 'managed', 'creator', 'candidates', 'preservedCandidates', 'cleanedAt', 'prunedRefs', 'prunedCheckpoint', 'branchKept', 'workspaceRetained', 'prepare']

// Both devices may have gone on since they last met (base: the record both saw). Each unit and each
// group setting follows the side that changed it. A unit both changed is named and nothing is merged,
// unless one side released it: then the other side's stands. History is kept from both in time order.
export function mergePlan(base, mine, theirs) {
  const taken = [], apart = [], group = {}
  for (const [id, their] of Object.entries(theirs.attempts)) {
    const own = mine?.attempts[id], old = base?.attempts?.[id]
    if (own && (same(own, their) || same(their, old))) continue
    if (!own || same(own, old) || (own.status === 'released' && their.status !== 'released')) taken.push(id)
    else if (their.status !== 'released') apart.push(`${unitTasks(their).join(' ')} (${id.slice(0, 8)})`)
  }
  for (const key of SHARED) {
    const own = mine?.group[key], their = theirs.group[key], old = base?.group?.[key]
    let value = their
    if (mine && !same(own, their) && !same(own, old)) {
      if (same(their, old)) value = own
      else if (TIMED[key]) value = time(their, TIMED[key]) > time(own, TIMED[key]) ? their : own
      else if (key === 'integration') value = time(theirs.group.ready, 'at') > time(mine.group.ready, 'at') ? their : own
      else if (key === 'agentChecks') value = [...(own ?? []), ...(their ?? []).filter((check) => !(own ?? []).some((entry) => entry.id === check.id))]
      else apart.push(`group ${key}`)
    }
    if (value !== undefined) group[key] = value
  }
  const mark = (entry) => [entry.at, entry.type, entry.attemptId ?? entry.group, entry.previousStatus, entry.status].join('|')
  const known = new Set((mine?.history ?? []).map(mark))
  const history = [...(mine?.history ?? []), ...theirs.history.filter((entry) => !known.has(mark(entry)))].sort((first, second) => first.at.localeCompare(second.at))
  return { taken, apart, group, history }
}

// A command that was running on the other device when its record was written is not running here.
function settle(attempt) {
  const entry = structuredClone(attempt)
  if (entry.status === 'reviewing') { invalidateReview(entry, 'reviewer was on another device'); entry.status = 'ready' }
  else if (['committing', 'verifying'].includes(entry.status)) Object.assign(entry, { status: 'blocked', reason: 'interrupted on another device; inspect the workspace before resubmitting' })
  else if (entry.status === 'integrating') entry.status = entry.review?.status === 'approved' ? 'approved' : 'ready'
  else if (entry.status === 'cleaning') entry.status = entry.integratedCommit ? 'integrated' : 'released'
  // Like runner-recover: a unit a runner there was still on resumes here only by an explicit step.
  if (['starting', 'running'].includes(entry.dispatch?.status)) {
    entry.dispatch.status = 'interrupted'
    if (entry.status === 'doing') Object.assign(entry, { status: 'blocked', reason: 'runner was on another device; confirm it stopped there before resuming' })
  }
  return entry
}

const marker = (gitDir, tag, branch, root, sourceRoot, sourceHead) => writeFile(path.join(gitDir, 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag, branch, root, sourceRoot, sourceHead }), { flag: 'wx' })
// A worktree an earlier, interrupted pull made is the CLI's own, like one made now.
const made = (gitDir, tag, root) => readFile(path.join(gitDir, 'gusta-session.json'), 'utf8').then((text) => { const session = JSON.parse(text); return session.kind === 'start' && session.tag === tag && session.root === root }).catch(() => false)
// The uncommitted files a unit's workspace held on the other device, uncommitted here too.
async function applySnapshot(workspace, attemptId, snapshot) {
  await git(workspace, ['read-tree', '-m', '-u', 'HEAD', snapshot])
  await git(workspace, ['reset', '-q'])
  await git(workspace, ['update-ref', snapshotRef(attemptId), snapshot])
}

// Without the group here it is rebuilt: the group branch and a planning checkout (the current one
// when it is on that branch), then per unit still in progress its branch, a worktree, its
// uncommitted files and dependencies. With it, each side takes what the other has (mergePlan);
// branches only fast-forward. Whatever diverged is named and nothing is changed. Sessions, runners
// and logs belong to a device: `work run` or `work next` starts them here.
export async function pullWork(options = {}) {
  const id = options.work
  if (!id) fail('받을 작업 묶음을 --work <name>으로 지정하세요.')
  const context = await repository(options)
  const initial = await readRuntime(context.root)
  const known = Object.hasOwn(initial.groups, id) ? initial.groups[id] : null
  if (known && !['active', 'pruned'].includes(known.status)) fail(`이 기기의 작업 묶음 ${id}는 ${known.status} 상태입니다. work recover --work ${id}로 먼저 정리하세요.`)
  const mine = known?.status === 'active' ? known : null
  if (mine?.runner || mine?.operation) fail('이 묶음의 실행기 또는 통합 명령이 실행 중입니다. 끝난 뒤 받으세요.')
  const link = await remoteLink(context, mine), { root, remote } = link
  if (!remote) fail('원격이 없습니다. 작업 묶음은 원격 사본에서 받아 이어 갑니다.')
  const theirs = await fetchGroup(link, id).catch((error) => fail(`원격 ${remote}에서 작업 묶음 ${id}를 가져오지 못했습니다.`, [String(error.stderr || error.message).trim().slice(-400)]))
  if (!theirs) {
    fail(!mine ? `원격 ${remote}에 작업 묶음 ${id}가 없습니다.`
      : mine.remoteCopy ? `작업 묶음 ${id}는 다른 기기에서 끝났습니다. 이 기기에 남길 작업이 없으면 vibe prune --work ${id}로 정리하세요.`
        : `원격 ${remote}에 작업 묶음 ${id}가 아직 없습니다. work publish --work ${id}로 올리세요.`)
  }
  const shared = theirs.record.group
  if (mine && (mine.createdAt !== shared.createdAt || mine.baseCommit !== shared.baseCommit)) fail(`원격의 작업 묶음 ${id}는 이 기기의 것과 따로 시작한 다른 묶음입니다. 한쪽을 끝낸 뒤 다른 이름으로 시작하세요.`)
  if (mine?.remoteCopy?.state === theirs.state) return { schemaVersion: 1, ok: true, work: id, restored: false, taken: [], built: [], published: await publishWork({ targetRoot: options.targetRoot, work: id }) }
  const tip = async (ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null
  const lacking = (what) => fail(`원격 ${remote}에 ${what}의 커밋이 없습니다. 올린 기기에서 work publish --work ${id}를 다시 실행하세요.`)
  const relation = async (local, target) => !local ? 'create' : local === target || await within(root, target, local) ? null : await within(root, local, target) ? 'forward' : 'apart'
  if (!(await tip(shared.head ?? ''))) lacking(`묶음 브랜치 ${shared.branch}`)

  const saved = mine ? await snapshotUnits(initial, id) : { snapshots: {}, unsaved: [] }
  const local = mine ? await describeGroup(root, initial, id, saved.snapshots) : null
  const plan = mergePlan(mine?.remoteCopy?.state ? await readRecord(root, mine.remoteCopy.state) : null, local?.record ?? null, theirs.record)
  const trees = context.workspace.git.worktrees.filter((tree) => tree.path && !tree.bare)
  const holding = (branch) => trees.find((tree) => tree.branch === branch)?.path ?? null
  // Everything is checked before anything moves.
  const groupMove = await relation(local?.groupTip ?? await tip(`refs/heads/${shared.branch}`), shared.head)
  if (groupMove === 'apart') plan.apart.push(`branch ${shared.branch}`)
  const space = mine?.path ?? holding(shared.branch)
  if (space && groupMove === 'forward') await requireClean(space)
  const units = []
  for (const attemptId of plan.taken) {
    const their = settle(theirs.record.attempts[attemptId]), own = mine ? initial.attempts[attemptId] ?? null : null
    if (their.status === 'preparing') continue
    const unit = { id: attemptId, their, own, live: activeAttempt(their), move: null, workspace: own && !own.cleanedAt && own.workspace && await exists(own.workspace) ? own.workspace : null }
    units.push(unit)
    if (!unit.live) continue
    if (!(await tip(their.head ?? ''))) lacking(`단위 ${unitTasks(their).join(' ')}`)
    if (their.snapshot && !(await tip(their.snapshot))) lacking(`단위 ${unitTasks(their).join(' ')}의 스냅샷`)
    const localTip = await tip(`refs/heads/${their.branch}`)
    unit.move = await relation(localTip, their.head)
    if (unit.move === 'apart') plan.apart.push(`branch ${their.branch}`)
    unit.adopted = unit.workspace ? null : holding(their.branch)
    // Uncommitted files here give way to the other device's state only when a snapshot holds them.
    const here = unit.workspace ?? unit.adopted
    unit.stale = Boolean(here) && (localTip !== their.head || await workingTree(here) !== (await git(root, ['rev-parse', `${their.snapshot ?? their.head}^{tree}`])).trim())
    if (unit.adopted && unit.stale) await requireClean(unit.adopted)
    if (unit.stale && saved.unsaved.some((entry) => entry.attempt === attemptId)) fail(`단위 ${unitTasks(their).join(' ')} 작업 공간의 미커밋 변경을 스냅샷하지 못해 원격 상태를 받을 수 없습니다. 커밋하거나 치운 뒤 다시 받으세요: ${unit.workspace}`)
  }
  if (plan.apart.length) {
    fail(`이 기기와 원격에서 따로 진행해 갈라졌습니다: ${plan.apart.join(', ')}. 아무것도 바꾸지 않았습니다.`,
      ['branch: 그 브랜치의 작업 공간에서 원격 브랜치를 merge한 뒤 다시 받는다.', 'unit: 버릴 쪽 기기에서 work release --attempt <id>로 내려놓고(그 기기는 work publish) 다시 받는다.', 'group <설정>: 두 기기에서 work configure로 같은 값을 저장한다.'])
  }

  let group = mine, prepared = null
  const built = []
  try {
    // The planning checkout.
    if (mine) {
      if (groupMove === 'forward') await git(mine.path, ['merge', '-q', '--ff-only', shared.head])
    } else {
      let target = space
      if (target) { if (groupMove === 'forward') await git(target, ['merge', '-q', '--ff-only', shared.head]) }
      else {
        if (groupMove) await git(root, ['branch', '--no-track', ...(groupMove === 'forward' ? ['-f'] : []), shared.branch, shared.head])
        target = await destination(context, `${id}-plan`)
        await git(root, ['worktree', 'add', '-q', target, shared.branch])
      }
      const created = await inspectWorkspace({ targetRoot: target })
      const own = !space || await made(created.git.gitDir, shared.integrationTag, target)
      if (!space) await marker(created.git.gitDir, shared.integrationTag, shared.branch, target, context.cwd, shared.baseCommit)
      await assertImplementationWorkspace({ targetRoot: target, workspace: created })
      if (own) prepared = await prepareWorkspace(target)
      // The session that owns the group on this device: the checkout pulling it, when it is that session's.
      const session = await readFile(path.join(context.workspace.git.gitDir, 'gusta-session.json'), 'utf8').then(JSON.parse).catch(() => null)
      const owner = shared.ownerSession && session?.root === context.cwd && session.branch === context.workspace.git.branch && session.branch === shared.ownerSession.branch ? { root: context.cwd, branch: session.branch, tag: session.tag } : null
      group = { path: target, gitDir: created.git.gitDir, managed: own, creator: creator(), restoredAt: now(), ownerSession: owner, ...(prepared?.steps.length ? { prepare: prepared } : {}) }
    }

    // Units still in progress.
    for (const unit of units) {
      const { their } = unit
      if (!unit.live) {
        // The unit ended on the other device, which had these uncommitted files from its snapshot:
        // the workspace is left clean for the cleanup every ended unit gets.
        if (unit.workspace && saved.snapshots[unit.id]) { await git(unit.workspace, ['reset', '-q', '--hard']); await git(unit.workspace, ['clean', '-qfd']) }
        continue
      }
      let workspace = unit.workspace ?? unit.adopted
      if (workspace) {
        if (unit.stale) {
          if (unit.workspace && saved.snapshots[unit.id]) { await git(workspace, ['reset', '-q', '--hard']); await git(workspace, ['clean', '-qfd']) }
          if (unit.move === 'forward') await git(workspace, ['merge', '-q', '--ff-only', their.head])
          if (their.snapshot) await applySnapshot(workspace, unit.id, their.snapshot)
        }
        if (unit.workspace) continue
      } else {
        if (unit.move) await git(root, ['branch', '--no-track', ...(unit.move === 'forward' ? ['-f'] : []), their.branch, their.head])
        workspace = await destination(context, `${id}-${their.lane ?? unitTasks(their)[0]}-${unit.id.slice(0, 8)}`)
        await git(root, ['worktree', 'add', '-q', workspace, their.branch])
      }
      const created = await inspectWorkspace({ targetRoot: workspace })
      const own = !unit.adopted || await made(created.git.gitDir, unit.id.slice(0, 8), workspace)
      if (!unit.adopted) await marker(created.git.gitDir, unit.id.slice(0, 8), their.branch, workspace, context.cwd, their.startCommit)
      await assertImplementationWorkspace({ targetRoot: workspace, workspace: created })
      if (!unit.adopted && their.snapshot) await applySnapshot(workspace, unit.id, their.snapshot)
      if (their.verifiedCommit && await tip(their.verifiedCommit)) await git(root, ['update-ref', `refs/gusta/attempts/${unit.id}`, their.verifiedCommit])
      unit.placed = { workspace, gitDir: created.git.gitDir, managed: own, creator: creator() }
      built.push(unit)
    }
  } catch (error) {
    fail('작업 묶음을 받다가 멈췄습니다. 이미 만든 브랜치·worktree는 그대로 두었습니다: 원인을 고친 뒤 work pull을 다시 실행하면 그것들을 이어 씁니다.', [String(error.stderr || error.message).trim().slice(-800), ...(error.details ?? [])])
  }
  // A new worktree has no ignored dependencies: ARCH prepare runs in each (reported, not fatal).
  await Promise.all(built.filter((unit) => unit.placed.managed).map(async (unit) => { const result = await prepareWorkspace(unit.placed.workspace); if (result.steps.length) unit.placed.prepare = result }))

  const merged = await transaction(context.root, (state) => {
    const live = state.groups[id]?.status === 'active' ? state.groups[id] : null
    if (Boolean(live) !== Boolean(mine) || live?.runner || live?.operation) fail('받는 동안 이 기기의 작업 묶음이 바뀌었습니다. 다시 받으세요.')
    const entry = live ?? group
    for (const key of SHARED) delete entry[key]
    state.groups[id] = Object.assign(entry, plan.group, { remoteCopy: { remote, state: theirs.state, tree: theirs.tree, at: now() } })
    for (const unit of units) {
      const { head, snapshot, ...fields } = unit.their, previous = state.attempts[unit.id]
      const placed = unit.placed ?? (previous ? Object.fromEntries(PLACED.filter((key) => previous[key] !== undefined).map((key) => [key, previous[key]])) : { workspace: null, managed: false, cleanedAt: now() })
      state.attempts[unit.id] = { ...fields, ...placed, heartbeatAt: now(), restoredAt: now() }
    }
    state.history = [...(state.history ?? []).filter((item) => item.group !== id), ...plan.history].map((item, index) => ({ ...item, sequence: index + 1 }))
    return state.groups[id]
  }, { history: false })
  await git(root, ['update-ref', seenRef(id), theirs.state])
  // Like work start: a group no session on this device owns takes part in the shared integration itself.
  // One that has merged and has no unit in progress has ended: here too it must not count as working.
  const ended = merged.ready?.merged && !units.some((unit) => unit.live)
  const integration = mine || merged.ownerSession || ended ? null
    : await (async () => (await openIntegration(await vibeSession({ targetRoot: merged.path }))).register({ tag: merged.integrationTag, verificationCommands: merged.verify?.group ?? [] }))().then(() => null, (error) => ({ error: error.message }))
  const failed = [...(prepared && !prepared.ok ? [{ path: merged.path, prepare: prepared }] : []), ...built.filter((unit) => unit.placed.prepare && !unit.placed.prepare.ok).map((unit) => ({ path: unit.placed.workspace, prepare: unit.placed.prepare }))]
  const state = await readRuntime(context.root)
  return { schemaVersion: 1, ok: failed.length === 0, work: id, restored: !mine, branch: merged.branch, path: merged.path, taken: units.map((unit) => unit.id),
    built: built.map((unit) => ({ attempt: unit.id, tasks: unitTasks(unit.their), workspace: unit.placed.workspace })),
    attempts: Object.values(state.attempts).filter((entry) => entry.group === id && activeAttempt(entry)).map(({ id: attempt, taskId, status, owner, reason, workspace }) => ({ attempt, taskId, status, owner, reason: reason ?? null, workspace })),
    ...(shared.running ? { running: shared.running, note: `올린 시점에 ${shared.running.host}에서 실행기가 돌고 있었습니다. 그 기기에서 멈춘 뒤(work run --stop) 다시 받으세요 — 그 실행의 단위는 그 기기 것입니다.` } : {}),
    ...(failed.length ? { prepareFailed: failed } : {}), ...(integration ? { integration } : {}),
    published: await publishWork({ targetRoot: options.targetRoot, work: id }),
    next: `이어 가기: work run --work ${id}(실행기) 또는 work next --work ${id} --owner <단위의 owner 라벨>. 세션·실행기·로그는 기기마다 따로다.` }
}
