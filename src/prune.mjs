import { access, rm, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { git } from './workspace.mjs'
import { quoteLine, quoteFields, refValue, SKETCH_BRANCH } from './spec-format.mjs'
import { readRuntime, transaction, runtimeRoot } from './work-runtime.mjs'
import { readSetting } from './settings.mjs'
import { readTaskBoard } from './task-board.mjs'
import { mainSessionTasks } from './task-graph.mjs'
import { activeAttempt, scopedBoard } from './work-policy.mjs'
import { yammyDeadline } from './yammy-policy.mjs'
import { cleanupWork, pruneCleanedAttempt, workInternals } from './work-groups.mjs'
import { remoteLink, dropGroupRemote, publishWork, seenRef } from './work-remote.mjs'
import { vibeSession, fetchBranch } from './vibe.mjs'
import { coordView } from './vibe-coord.mjs'
import { isStale, STALE_MINUTES } from './coord-doc.mjs'
import { pruneReservations } from './vibe-plan.mjs'
import { openIntegration } from './integration-gate.mjs'
import { dropLoopCopy, recordedTags, recordedBranch } from './loop-remote.mjs'

// prune-branches (spec/SETTINGS.md): once work ends, the CLI deletes what it created and nothing
// still needs — worktrees, branches, checkpoint refs and wip/* snapshots. Anything holding commits
// the target lacks, uncommitted changes, or a live claim stays and is reported with the reason.
// The coordination branch (SETTINGS coord) is never one of them: it outlives every session.
const { repository, requireClean, now } = workInternals
const commitOf = async (root, name) => (await git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], [1]))?.trim() || null
const contains = async (root, older, newer) => (await git(root, ['merge-base', '--is-ancestor', older, newer], [1])) !== null
const exists = (file) => access(file).then(() => true, () => false)
// work run writes each dispatch's live log under its unit, so a unit's logs go as one folder.
export const dispatchLogDir = (root, attemptId) => path.join(root, 'logs', attemptId)

// A finished group is unused once its branch is merged into the branch it came from or the
// branch it pushes to (local, or as last fetched). One that merged into the integration branch
// waits for land instead.
const goal = (group) => group.ready?.merged ? [group.ready.land] : [...new Set([group.baseRef, group.push].filter(Boolean))]
async function mergedInto(root, group) {
  const tip = await commitOf(root, `refs/heads/${group.branch}`)
  if (!tip) return 'missing'
  const result = await workInternals.groupResult(root, group, tip)
  for (const name of goal(group)) {
    for (const ref of [`refs/heads/${name}`, `refs/remotes/${group.remote ?? 'origin'}/${name}`]) {
      const at = await commitOf(root, ref)
      if (at && await contains(root, result, at)) return ref
    }
  }
  return null
}

async function tasksLeft(context, group) {
  // Its finish proved that none was left. What is open since came in with the others' work.
  const tip = group.ready?.merged && await commitOf(context.cwd, `refs/heads/${group.branch}`)
  if (tip && await workInternals.groupResult(context.cwd, group, tip) === group.ready.merged) return false
  const board = scopedBoard(await readTaskBoard({ targetRoot: context.cwd, inspection: context.workspace, ref: `refs/heads/${group.branch}` }), group)
  const deferred = mainSessionTasks(board.tasks)
  return !board.ok || board.tasks.some((task) => !deferred.has(task.id))
}

const UNCLEANED = '정리되지 않은 실행이 남아 있습니다.'
const needsWorkspace = entry => activeAttempt(entry) || entry.operation || entry.branchKept || (!entry.cleanedAt && entry.status !== 'failed')

async function pruneGroup(context, id, options) {
  const state = await readRuntime(context.root)
  const group = state.groups[id]
  if (group.status !== 'active') return {}
  if (group.branch === context.coord) return { kept: `${group.branch}는 조정 브랜치라 정리하지 않습니다.` }
  if (group.runner || group.operation) return { kept: '실행기 또는 통합 명령이 실행 중입니다.' }
  const attempts = Object.values(state.attempts).filter((entry) => entry.group === id)
  if (attempts.some(needsWorkspace)) return { kept: UNCLEANED }
  if (!group.managed) return closeAdopted(context, state, group, options)
  // Pull can recreate an adopted plan in a managed checkout on another device.
  if (!group.baseRef && !group.ownerSession) {
    const pending = await pendingFinish(context, group, options.participants ?? [])
    if (pending) return { kept: pending }
  }
  if (context.cwd === group.path) return { kept: '지금 이 묶음의 기획 공간에서 실행 중입니다.' }
  const into = await mergedInto(context.cwd, group)
  if (!into) return { kept: `${group.branch}가 ${goal(group).join('·')}에 아직 합쳐지지 않았습니다.` }
  if (into !== 'missing' && await tasksLeft(context, group)) return { kept: '남은 태스크가 있습니다.' }
  const pruned = []
  let kept = null
  const tip = await commitOf(context.cwd, `refs/heads/${group.branch}`)
  if (await access(group.path).then(() => true, () => false)) {
    try { await requireClean(group.path) } catch (error) { return { kept: error.message } }
    await git(context.cwd, ['worktree', 'remove', '--force', group.path])
    pruned.push(group.path)
  }
  if (into !== 'missing') {
    if (await git(context.cwd, ['branch', '-D', group.branch], [1]) === null) kept = `${group.branch}: 다른 작업 공간이 사용 중이라 보존합니다.`
    else pruned.push(group.branch)
  }
  const copy = await dropRemote(context, state, id, tip)
  pruned.push(...copy.pruned)
  await git(context.cwd, ['update-ref', '-d', seenRef(id)], [1, 128])
  await transaction(context.root, (current) => { Object.assign(current.groups[id], { status: 'pruned', prunedAt: now(), prunedRefs: pruned, branchKept: kept, ...(copy.left ? { prunedTip: tip, remoteLeft: copy.left } : {}) }) })
  return { pruned, kept, remoteKept: copy.left, closed: true }
}

// When the group last moved: its creation or a recorded step, not a cleanup retry of this sweep.
function lastMoved(state, group) {
  const steps = (state.history ?? []).filter((event) => event.group === group.id && event.status !== 'cleaning' && event.previousStatus !== 'cleaning')
  return Math.max(Date.parse(group.createdAt) || 0, ...steps.map((event) => Date.parse(event.at) || 0))
}

// A peer may land the exact submission without writing a verification receipt on this device.
// An explicit withdrawal ends the submission but never counts as a passed check.
async function pendingFinish(context, group, participants) {
  if (group.ready?.merged && (await workInternals.groupReadiness(context, group))?.current) return await mergedInto(context.cwd, group) ? null : `${group.branch}는 통합 브랜치에 합쳐졌고 ${group.ready.land} 반영을 기다립니다. 다른 세션이 없으면 vibe integration finish가 반영합니다.`
  if (!group.finishFailure && (await workInternals.groupVerification(context, group))?.current) return null
  const participant = participants.find(p => p.branch === group.branch && p.tag === group.integrationTag)
  if (participant && (await workInternals.groupReadiness(context, group))?.current) {
    if (participant.status === 'landed' && participant.head === group.ready.commit && !participant.reconciled) return null
    if (participant.status === 'withdrawn' && participant.withdrawn?.at >= group.ready.at) return null
    if (group.integration?.reason === 'land-unset') {
      return `land를 설정하고 work finish --work ${group.id}를 다시 실행하세요. 반영을 포기하면 vibe integration withdraw --participant ${participant.id}로 닫습니다.`
    }
  }
  return '현재 변경의 최종 검증이 남아 있습니다. work finish --work ' + group.id
}

// An adopted group works in a checkout someone else owns (a session's worktree, or one a person made),
// so only its record closes. With an owner session it lives as long as that session, and as a sign of
// that session's life while it moved within the stale window. An independent group owns its
// final gate and must remain available to work finish even after its last unit integrates.
async function closeAdopted(context, state, group, { activity, participants = [] }) {
  const tip = await commitOf(context.cwd, `refs/heads/${group.branch}`)
  if (group.ownerSession) {
    const live = activity ? await activity(group.branch, group.ownerSession.tag, group.ready) : '소유 세션의 상태를 확인하지 않았습니다.'
    if (live) return { kept: live }
    if (Date.now() - lastMoved(state, group) < STALE_MINUTES * 60000) return { kept: `최근 ${STALE_MINUTES}분 안에 움직인 묶음이라 소유 세션이 아직 쓰는 것으로 봅니다.` }
  } else if (tip || await exists(group.path)) {
    if (!tip) return { kept: `${group.branch} 브랜치를 찾지 못했습니다. 작업 공간을 확인하세요.` }
    if (await tasksLeft(context, group)) return { kept: '남은 태스크가 있습니다.' }
    const pending = await pendingFinish(context, group, participants)
    if (pending) return { kept: pending }
    const live = await activity?.(group.branch, group.integrationTag)
    if (live) return { kept: live }
  }
  // Refuse to retire a plan that changed while checking the session and its final receipt.
  const closed = await transaction(context.root, current => {
    const entry = current.groups[group.id]
    if (!isDeepStrictEqual(entry, group) ||
        Object.values(current.attempts).some(unit => unit.group === group.id && needsWorkspace(unit))) return false
    Object.assign(entry, { status: 'pruned', prunedAt: now(), prunedTip: tip, remoteLeft: group.remoteCopy ? '원격 사본 정리 대기' : null,
      branchKept: `${group.branch}: 채택한 작업 공간이라 브랜치와 공간은 그 소유자가 정리합니다.` })
    return true
  })
  if (!closed) return { kept: '정리하는 동안 묶음이 바뀌었습니다.' }
  const copy = await dropRemote(context, state, group.id, tip)
  await git(context.cwd, ['update-ref', '-d', seenRef(group.id)], [1, 128])
  await transaction(context.root, current => {
    const entry = current.groups[group.id]
    if (entry.status === 'pruned') Object.assign(entry, { prunedRefs: copy.pruned, remoteLeft: copy.left })
  })
  return { pruned: copy.pruned, remoteKept: copy.left, closed: true }
}

// A finished group's remote copy ends with it (src/work-remote.mjs). left: why some of it is still
// there (the group branch is not on the remote's base yet, or the push failed) — a later sweep tries
// again. Another device's newer copy is left to that device.
async function dropRemote(context, state, id, tip) {
  const link = await remoteLink(context, state.groups[id]).catch(() => null)
  const copy = link ? await dropGroupRemote(link, state, id, tip) : null
  if (!copy) return { pruned: [], left: null }
  const left = copy.reason === 'push-failed' ? `원격 사본을 지우지 못했습니다: ${copy.error}`
    : copy.reason === 'remote-ahead' ? `${link.remote}: 다른 기기가 갱신한 작업 기록이나 스냅샷을 보존합니다.`
    : copy.kept.length ? `${link.remote}/${copy.kept.join(' ')}: 원격의 기준 브랜치에 아직 합쳐지지 않아 원격 사본을 보존합니다.` : null
  return { pruned: copy.removed.map((branch) => `${link.remote}/${branch}`), left }
}

// Attempts first (integrated or released, nobody working), then — with groups — the group
// branch and planning worktree (an adopted group: its record, once activity says its owner
// session is over). A runner prunes attempts only: the coordinator still reads the group afterwards.
export async function pruneWork(options = {}) {
  const context = await repository(options)
  if (!(await readSetting({ root: context.cwd }, 'prune-branches'))) return { skipped: 'prune-branches: false' }
  context.coord = await readSetting({ root: context.cwd }, 'coord')
  const integration = (await vibeSession({ targetRoot: context.cwd })).branches.integration
  const state = await readRuntime(context.root)
  const result = { cleaned: [], pruned: [], kept: [], closed: [] }
  for (const group of Object.values(state.groups)) {
    if (options.work && group.id !== options.work) continue
    if (integration && group.branch === integration) { result.kept.push({ work: group.id, path: group.path, reason: '통합 브랜치라 정리하지 않습니다.' }); continue }
    if (options.groups && group.status === 'pruned' && group.remoteLeft) {
      const copy = await dropRemote(context, state, group.id, group.prunedTip ?? null)
      result.pruned.push(...copy.pruned)
      await transaction(context.root, (current) => { const entry = current.groups[group.id]; if (copy.left) entry.remoteLeft = copy.left; else delete entry.remoteLeft })
      if (copy.left) result.kept.push({ work: group.id, reason: copy.left })
    }
    if (group.status !== 'active') continue
    for (const attempt of Object.values(state.attempts)) {
      if (attempt.group !== group.id || activeAttempt(attempt) || attempt.operation || attempt.status === 'failed') continue
      if (integration && attempt.branch === integration) { result.kept.push({ attempt: attempt.id, path: attempt.workspace, reason: '통합 브랜치라 정리하지 않습니다.' }); continue }
      // A cleaned attempt is revisited only for what an older cleanup left behind.
      const leftovers = (attempt.preservedCandidates ?? []).length || (attempt.managed && attempt.branch && !(attempt.prunedRefs ?? []).includes(attempt.branch))
      let current = attempt
      if (!attempt.cleanedAt || leftovers) {
        try {
          const done = attempt.cleanedAt ? await pruneCleanedAttempt({ targetRoot: context.cwd, attempt: attempt.id }) : await cleanupWork({ targetRoot: context.cwd, attempt: attempt.id })
          if (done) {
            current = done
            if (!attempt.cleanedAt) result.cleaned.push(attempt.id)
            result.pruned.push(...(done.prunedRefs ?? []).filter((ref) => !(attempt.prunedRefs ?? []).includes(ref)))
            if (done.branchKept) result.kept.push({ attempt: attempt.id, reason: done.branchKept })
            for (const candidate of done.preservedCandidates ?? []) result.kept.push({ attempt: attempt.id, path: candidate, reason: 'candidate workspace not removable' })
          }
        } catch (error) {
          result.kept.push({ attempt: attempt.id, path: attempt.workspace, reason: error.message })
          continue
        }
      }
      // Dispatch logs go with a merged unit that left nothing behind; a unit kept above keeps them
      // too, and a released (unmerged) one keeps them, reported once when it is cleaned.
      const logs = dispatchLogDir(context.root, attempt.id)
      if (!current.cleanedAt || !(await exists(logs))) continue
      if (current.status === 'integrated' && !current.branchKept && !(current.preservedCandidates ?? []).length) {
        await rm(logs, { recursive: true, force: true })
        result.pruned.push(logs)
      } else if (!attempt.cleanedAt && current.status !== 'integrated') result.kept.push({ attempt: attempt.id, path: logs, reason: '합쳐지지 않은 단위라 dispatch 로그를 보존합니다.' })
    }
    if (!options.groups) continue
    try {
      const closed = await pruneGroup(context, group.id, options)
      result.pruned.push(...(closed.pruned ?? []))
      if (closed.closed) result.closed.push(group.id)
      if (closed.kept) result.kept.push({ work: group.id, path: group.path, reason: closed.kept })
      if (closed.remoteKept) result.kept.push({ work: group.id, reason: closed.remoteKept })
      // A group that stays: what this sweep removed here is removed from its remote copy too.
      if (!closed.pruned && group.remoteCopy) {
        const copy = await publishWork({ targetRoot: context.cwd, work: group.id })
        result.pruned.push(...(copy.removed ?? []).map((branch) => `${copy.remote}/${branch}`))
      }
    } catch (error) { result.kept.push({ work: group.id, path: group.path, reason: error.message }) }
  }
  return result
}

// The session's own wip/<tag>: a snapshot of a working tree that is now fully committed. The
// remote copy goes only once HEAD is on the remote push branch — until then it is the record
// another device would resume from.
async function pruneWip(context, tag) {
  const { root, remote, target } = context
  const pruned = [], kept = []
  if ([context.branches.coord, context.branches.integration].includes(`wip/${tag}`)) return { pruned, kept: [{ ref: `wip/${tag}`, reason: '보호 브랜치라 정리하지 않습니다.' }] }
  // The session's row: on the coordination branch, or in STATE's old active table while a project still has it.
  const sessions = (await coordView(context, { fetch: false })).doc.active
  if (sessions.some((row) => row.tag === tag)) return { pruned, kept: [{ ref: `wip/${tag}`, reason: '이 tag의 active 행이 남아 있습니다(beat --end 전).' }] }
  if ((await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim()) return { pruned, kept: [{ ref: `wip/${tag}`, reason: '미커밋 변경이 있어 스냅샷을 보존합니다.' }] }
  if (await commitOf(root, `refs/heads/wip/${tag}`)) {
    await git(root, ['branch', '-D', `wip/${tag}`])
    pruned.push(`wip/${tag}`)
  }
  if (remote && target) {
    const tracking = `refs/remotes/${remote}/${target}`
    const fetched = await fetchBranch(root, remote, `refs/heads/${target}`, tracking).catch(() => false)
    if (!fetched || !(await contains(root, 'HEAD', tracking))) kept.push({ ref: `${remote}/wip/${tag}`, reason: `HEAD가 아직 ${remote}/${target}에 없습니다.` })
    else if (await git(root, ['push', '--quiet', remote, '--delete', `wip/${tag}`], [1, 128]) !== null) pruned.push(`${remote}/wip/${tag}`)
  }
  return { pruned, kept }
}

// Whether a session still works on a branch, as this clone last saw it: a reason (a shared-gate
// participant, a live session row, a running loop or an open Yammy candidate) keeps what it works in.
async function sessionActivity(context) {
  const view = await coordView(context, { fetch: false }).catch(() => null)
  const shared = await openIntegration(context).then((store) => store.read({ fetch: false })).catch((error) => ({ ok: false, error: error.message }))
  const participants = shared.ok ? Object.values(shared.state.participants) : []
  const live = new Map(participants.filter((entry) => ['working', 'ready'].includes(entry.status)).map((entry) => [entry.branch, entry]))
  const now = new Date().toISOString()
  const activity = async (branch, tag, ready) => {
    const participant = live.get(branch) ?? (ready && participants.find(p => p.branch === branch && p.tag === tag &&
      p.status === 'paused' && (p.hold || !isStale(p, now))))
    return !shared.ok ? `공동 통합 기록을 읽지 못해 보존합니다: ${shared.error ?? shared.reason}`
      : participant ? `공동 통합 참여자(${participant.status})입니다. 그 세션이 끝났으면 소유자가 vibe integration withdraw --participant ${participant.id}로 닫습니다.`
      : view?.doc.active.some((row) => row.branch === branch && !isStale(row, now)) ? '살아 있는 세션 행이 있습니다.'
      : tag && JSON.parse(await readFile(path.join(context.workspace.git.commonDir, 'gusta', 'v1', 'loops', tag, 'loop.json'), 'utf8').catch(() => '{}')).running ? '이 tag의 loop가 실행 중입니다.'
      : await yammyDeadline(context.runtime, branch).then((end) => end ? 'Yammy 후보의 실행 시간이 남아 있습니다.' : null, () => null)
  }
  return { activity, participants }
}

// Session worktrees (vibe session open: branch gusta-session-*) whose work already landed: the
// worktree, its branch and that branch's remote copy go. One that is this checkout, has changes,
// holds commits land lacks, is held (a live integration participant, an active work group's
// checkout, or a path this sweep kept elsewhere), still has a live session row or a running loop
// stays, with the reason. A session whose HEAD land holds can still be at work.
async function pruneSessions(context, held, activity) {
  const { root, remote } = context
  const pruned = [], kept = [], tags = []
  const land = context.branches.land ?? context.branches.landTarget
  if (!land) return { pruned, kept, tags }
  const tracking = remote ? `refs/remotes/${remote}/${land}` : null
  const fetched = tracking ? await fetchBranch(root, remote, `refs/heads/${land}`, tracking).catch(() => false) : false
  const landRef = fetched ? tracking : `refs/heads/${land}`
  if (!(await commitOf(root, landRef))) return { pruned, kept, tags }
  for (const tree of context.workspace.git.worktrees) {
    if (!tree.path || !tree.branch?.startsWith('gusta-session-') || path.resolve(tree.path) === path.resolve(root)) continue
    if (tree.branch === context.branches.integration) { kept.push({ path: tree.path, branch: tree.branch, reason: '통합 브랜치라 정리하지 않습니다.' }); continue }
    const gitDir = (await git(tree.path, ['rev-parse', '--absolute-git-dir'], [128]).catch(() => null))?.trim()
    const tag = gitDir ? JSON.parse(await readFile(path.join(gitDir, 'gusta-session.json'), 'utf8').catch(() => '{}')).tag ?? null : null
    const reason = !(await exists(tree.path)) ? null
      : (await git(tree.path, ['status', '--porcelain', '--untracked-files=all'], [128]))?.trim() ? '미커밋 변경이 있습니다.'
      : !(await contains(root, `refs/heads/${tree.branch}`, landRef)) ? `${land}에 없는 커밋이 있습니다.`
      : held.get(path.resolve(tree.path)) ?? await activity(tree.branch, tag)
    if (reason) { kept.push({ path: tree.path, branch: tree.branch, reason }); continue }
    if (await exists(tree.path)) await git(root, ['worktree', 'remove', '--force', tree.path])
    else await git(root, ['worktree', 'prune'])
    await git(root, ['branch', '-D', tree.branch]); pruned.push(tree.path, tree.branch)
    if (tag) tags.push(tag)
    // A local landing cannot replace the last remote copy. Delete only the remote tip we
    // proved to be in remote land, even if another device advances it during cleanup.
    if (remote && fetched) {
      const ref = `refs/heads/${tree.branch}`
      const tip = (await git(root, ['ls-remote', '--heads', remote, ref], [2, 128]))?.split(/\s/)[0]
      if (tip && await commitOf(root, tip) && await contains(root, tip, tracking) && await git(root, ['push', '--quiet', `--force-with-lease=${ref}:${tip}`, remote, `:${ref}`], [1, 128]) !== null) pruned.push(`${remote}/${tree.branch}`)
    }
  }
  return { pruned, kept, tags }
}

// What a loop session left beside its branch — the snapshots of its unfinished units and the record
// another device goes on from (loop-remote.mjs) — goes, here and on the remote, once the session's
// checkout and branch are gone. tags: the sessions this sweep removed. A tag an earlier sweep could not
// finish is found by the record this device still holds for it.
async function pruneLoopCopies(context, tags) {
  const { root } = context, pruned = [], kept = []
  const candidates = [...new Set([...tags, ...await recordedTags(root)])]
  if (!candidates.length) return { pruned, kept }
  const view = await coordView(context, { fetch: false })
  const here = new Set()
  for (const tree of context.workspace.git.worktrees) {
    const gitDir = tree.path && await exists(tree.path) ? (await git(tree.path, ['rev-parse', '--absolute-git-dir'], [128]).catch(() => null))?.trim() : null
    const tag = gitDir ? JSON.parse(await readFile(path.join(gitDir, 'gusta-session.json'), 'utf8').catch(() => '{}')).tag : null
    if (tag) here.add(tag)
  }
  for (const tag of candidates) {
    if (here.has(tag)) continue
    // Found by its record alone: only when that record's work branch is gone from this device.
    const branch = tags.includes(tag) ? null : await recordedBranch(root, tag)
    if (!tags.includes(tag) && (!branch || await commitOf(root, `refs/heads/${branch}`))) continue
    const copy = await dropLoopCopy(context, tag, { keep: (ref) => view.doc.inbox.some((line) => line.includes(ref)) })
    pruned.push(...copy.pruned); kept.push(...copy.kept)
  }
  return { pruned, kept }
}

// gusta-sketch stage 3 keeps the chosen prototype as a reference branch sketch/<slug>, pushed to the
// remote, and tasks cite it in `ref:`. It goes — local and remote — once a task in spec/tasks/done/
// cites it and none in spec/tasks/ does. One no task cites yet (kept before stage 4) stays.
async function pruneSketches(context) {
  const { root, remote } = context
  const pruned = [], kept = []
  const cited = async (directory) => {
    const byBranch = new Map()
    for (const file of (await readdir(path.join(root, directory)).catch(() => [])).filter((name) => /^T\d{3,}\..+\.md$/.test(name))) {
      const ref = refValue(quoteFields(quoteLine(await readFile(path.join(root, directory, file), 'utf8').catch(() => '')) ?? '').get('ref'))
      if (ref?.startsWith(SKETCH_BRANCH)) byBranch.set(ref, [...byBranch.get(ref) ?? [], file.split('.')[0]])
    }
    return byBranch
  }
  const [active, done] = [await cited('spec/tasks'), await cited('spec/tasks/done')]
  const local = (await git(root, ['for-each-ref', '--format=%(refname:lstrip=2)', `refs/heads/${SKETCH_BRANCH}`])).split('\n').filter(Boolean)
  for (const branch of local) {
    if (active.has(branch)) kept.push({ ref: branch, reason: `활성 태스크 ${active.get(branch).join(' ')}가 ref로 인용합니다.` })
    else if (!done.has(branch)) kept.push({ ref: branch, reason: '아직 이 시안을 ref로 인용한 태스크가 없습니다.' })
  }
  const gone = [...done.keys()].filter((branch) => !active.has(branch) && branch !== context.branches.integration)
  if (!gone.length) return { pruned, kept }
  const onRemote = remote ? new Set(((await git(root, ['ls-remote', '--heads', remote, ...gone.map((branch) => `refs/heads/${branch}`)], [2, 128])) ?? '')
    .split('\n').map((line) => line.split('\t')[1]?.slice('refs/heads/'.length)).filter(Boolean)) : new Set()
  for (const branch of gone) {
    if (local.includes(branch)) {
      if (await git(root, ['branch', '-D', branch], [1]) === null) { kept.push({ ref: branch, reason: '다른 작업 공간이 사용 중이라 보존합니다.' }); continue }
      pruned.push(branch)
    }
    if (onRemote.has(branch) && await git(root, ['push', '--quiet', remote, '--delete', branch], [1, 128]) !== null) pruned.push(`${remote}/${branch}`)
  }
  return { pruned, kept }
}

// What an active work group still uses: its planning checkout (an adopted session worktree among
// them), its owner session's checkout, and its units' workspaces. None of them is swept.
async function heldByWork(context) {
  const state = await readRuntime(runtimeRoot(context.workspace))
  const held = new Map()
  for (const group of Object.values(state.groups)) {
    if (group.status !== 'active') continue
    for (const where of [group.path, group.ownerSession?.root]) if (where) held.set(path.resolve(where), `활성 작업 묶음 ${group.id}이 쓰는 공간입니다.`)
    for (const attempt of Object.values(state.attempts)) if (attempt.group === group.id && attempt.workspace && !attempt.cleanedAt) held.set(path.resolve(attempt.workspace), `작업 묶음 ${group.id}의 단위 ${attempt.id}가 쓰는 공간입니다.`)
  }
  return held
}

// vibe prune [--tag <tag>] [--work <slug>]: the end-of-session sweep. Reads prune-branches itself,
// so skills call it unconditionally as the last step.
export async function vibePrune(options = {}) {
  const context = await vibeSession(options)
  if (!(await readSetting({ root: context.root }, 'prune-branches'))) return { schemaVersion: 1, ok: true, skipped: 'prune-branches: false' }
  const wip = options.tag ? await pruneWip(context, options.tag) : { pruned: [], kept: [] }
  const { activity, participants } = await sessionActivity(context)
  const work = await pruneWork({ targetRoot: context.root, work: options.work, groups: true, activity, participants })
  const reservations = await pruneReservations({ targetRoot: context.root }).catch((error) => ({ pruned: [], kept: [{ ref: 'refs/gusta/task-ids/*', reason: error.message }] }))
  // A path this sweep kept (a group's planning checkout) is never also removed as a session worktree.
  const held = await heldByWork(context)
  for (const entry of work.kept) if (entry.path && !held.has(path.resolve(entry.path))) held.set(path.resolve(entry.path), entry.reason)
  const sessions = await pruneSessions(context, held, activity).catch((error) => ({ pruned: [], kept: [{ path: 'session worktrees', reason: error.message }] }))
  const copies = await pruneLoopCopies(context, sessions.tags ?? []).catch((error) => ({ pruned: [], kept: [{ ref: 'refs/gusta/units/*', reason: error.message }] }))
  const sketches = await pruneSketches(context).catch((error) => ({ pruned: [], kept: [{ ref: `${SKETCH_BRANCH}*`, reason: error.message }] }))
  const kept = [...wip.kept, ...work.kept, ...reservations.kept, ...sessions.kept, ...copies.kept, ...sketches.kept]
  return { schemaVersion: 1, ok: true, pruned: [...wip.pruned, ...work.pruned, ...reservations.pruned, ...sessions.pruned, ...copies.pruned, ...sketches.pruned], cleaned: work.cleaned, closed: work.closed, kept: kept.slice(0, 20), keptCount: kept.length }
}
