import { execFile } from 'node:child_process'
import { access, rm, readFile, readdir, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { git, inspectWorkspace } from './workspace.mjs'
import { quoteLine, quoteFields, refValue, SKETCH_BRANCH } from './spec-format.mjs'
import { readRuntime, transaction, runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { landedState, worktreeClean } from './landed.mjs'
import { readSetting } from './settings.mjs'
import { readTaskBoard } from './task-board.mjs'
import { mainSessionTasks } from './task-graph.mjs'
import { activeAttempt, scopedBoard } from './work-policy.mjs'
import { yammyDeadline } from './yammy-policy.mjs'
import { cleanupWork, pruneCleanedAttempt, workInternals } from './work-groups.mjs'
import { remoteLink, dropGroupRemote, publishWork, seenRef } from './work-remote.mjs'
import { vibeSession, fetchBranch } from './vibe.mjs'
import { assertVariantBranch } from './ab-reuse.mjs'
import { SkillPackageError } from './errors.mjs'
import { coordView } from './vibe-coord.mjs'
import { isStale, STALE_MINUTES } from './coord-doc.mjs'
import { pruneReservations } from './vibe-plan.mjs'
import { openIntegration, gateExpired, gateQuiet } from './integration-gate.mjs'
import { dropLoopCopy, recordedTags, recordedBranch } from './loop-remote.mjs'
import { runRemote } from './session-publish.mjs'
import { maintainClone, pruneRecords } from './prune-records.mjs'
import { publishedTips } from './vibe-ab-remote.mjs'
import { pruneServed } from './branch-serve.mjs'
import { sweepFiles } from './chat-files.mjs'

// prune-branches (spec/SETTINGS.md): once work ends, the CLI deletes what it created and nothing
// still needs — worktrees, branches, checkpoint refs and wip/* snapshots. Anything holding commits
// the target lacks, uncommitted changes, or a live claim stays and is reported with the reason.
// The coordination branch (SETTINGS coord) is never one of them: it outlives every session.
const { repository, requireClean, now } = workInternals
const commitOf = async (root, name) => (await git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], [1]))?.trim() || null
const contains = async (root, older, newer) => (await git(root, ['merge-base', '--is-ancestor', older, newer], [1])) !== null
const exists = (file) => access(file).then(() => true, () => false)
const realPath = (file) => realpath(file).catch(() => path.resolve(file))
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
  return retireAdopted(context, state, group, tip)
}

// Closes the record of an adopted group. Its branch and checkout stay with their owner.
async function retireAdopted(context, state, group, tip) {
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

// A session goes on in its own checkout after the group it ran there: once that group's finish is on the land branch,
// with no unit at work, its record closes here, although the session lives (vibe loop refuses a checkout with an open
// group). The answer is the id of the group closed, or null: whatever else is found stays for vibe prune to judge.
export async function closeLandedGroup(options = {}) {
  const context = await repository(options)
  const open = state => Object.values(state.groups).find(entry => entry.status === 'active' && entry.path === context.cwd)
  let state = await readRuntime(context.root), group = open(state)
  if (!group || group.managed || !group.ownerSession || !group.ready?.commit || group.runner || group.operation) return null
  // Units that were integrated or released give their workspaces back first.
  await pruneWork({ targetRoot: context.cwd, work: group.id })
  state = await readRuntime(context.root)
  group = open(state)
  if (!group?.ready?.commit || group.runner || group.operation) return null
  if (Object.values(state.attempts).some(entry => entry.group === group.id && needsWorkspace(entry))) return null
  const session = await vibeSession({ targetRoot: context.cwd })
  const { land } = session.branches
  if (!land) return null
  let landed = false
  for (const ref of [`refs/heads/${land}`, `refs/remotes/${session.remote ?? 'origin'}/${land}`]) {
    const at = await commitOf(context.cwd, ref)
    if (at && await contains(context.cwd, group.ready.commit, at)) { landed = true; break }
  }
  if (!landed) return null
  const closed = await retireAdopted(context, state, group, await commitOf(context.cwd, `refs/heads/${group.branch}`))
  return closed.closed ? group.id : null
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

// A loop that was killed leaves `running: true`. It is over once its process on this machine is gone.
const loopRuns = ({ running, host, pid }) => Boolean(running) && !(pid && host === os.hostname() && !pidAlive(pid))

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
      p.status === 'paused' && !isStale(p, now)))
    return !shared.ok ? `공동 통합 기록을 읽지 못해 보존합니다: ${shared.error ?? shared.reason}`
      : participant ? `공동 통합 참여자(${participant.status})입니다. 그 세션이 끝났으면 소유자가 vibe integration withdraw --participant ${participant.id}로 닫습니다.`
      : view?.doc.active.some((row) => row.branch === branch && !isStale(row, now)) ? '살아 있는 세션 행이 있습니다.'
      : tag && loopRuns(JSON.parse(await readFile(path.join(context.workspace.git.commonDir, 'gusta', 'v1', 'loops', tag, 'loop.json'), 'utf8').catch(() => '{}'))) ? '이 tag의 loop가 실행 중입니다.'
      : await yammyDeadline(context.runtime, branch).then((end) => end ? 'Yammy 후보의 실행 시간이 남아 있습니다.' : null, () => null)
  }
  return { activity, participants, gate: shared.ok ? shared.state.gate ?? null : null }
}

// The kinds of worktree GUSTA creates for a piece of work, by the prefix of the branch it makes for it
// (ARCH-33). Conversation workspaces and previews are the always-on server's: only it knows whether a turn works.
// `marked`: `vibe session open` leaves its marker in the worktree's Git directory, wherever the owner put it.
// A branch served as a showcase is none of them: its worktree is detached and its branch is the user's (pruneServed).
const KINDS = [
  { kind: 'session', prefix: 'gusta-session-', marked: true },
  { kind: 'candidate', prefix: 'integration/' },
  { kind: 'yammy', prefix: 'yammy/', marked: true },
  { kind: 'variant', prefix: 'ab/' },
]
const LABELS = { session: '세션', candidate: '통합 후보', yammy: 'Yammy 후보', variant: '비교 변형', showcase: '쇼케이스' }
const folderBytes = async (folder) => Number((await promisify(execFile)('du', ['-sk', folder])).stdout.split(/\s/)[0]) * 1024
const pidAlive = (pid) => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }
const sized = (bytes) => bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`

// Whether the closing that holds the gate uses this candidate. While it prepares, the gate names no branch
// or path yet: the token names the candidate it is making.
export const gateHolds = (gate, tree, now = Date.now()) => Boolean(gate && !gateExpired(gate, now) && !gateQuiet(gate, now) &&
  (gate.branch === tree.branch || gate.path === tree.path || tree.branch === `integration/${gate.token}`))

// What one removal took and left, in one line: counts by kind, the space freed, and what stays for work not landed.
// Served branches and run records are named once some went, and `stopped` once a served branch was. With `removed` null
// (prune-branches: false) no kind is named, and what stays is once something does.
export const pruneSummary = ({ removed, stopped = 0, records = 0, files = 0, freedBytes, keptUnlanded = 0 }) => '정리: ' + [
  ...(removed ? KINDS.map(({ kind }) => `${LABELS[kind]} ${removed[kind] ?? 0}`) : []),
  ...(removed?.showcase ? [`${LABELS.showcase} ${removed.showcase}`] : []),
  ...(stopped ? [`멈춘 쇼케이스 ${stopped}`] : []), ...(records ? [`실행 기록 ${records}`] : []),
  ...(files ? [`첨부 파일 ${files}`] : []),
  `${sized(freedBytes)} 확보`, ...(removed || keptUnlanded ? [`반영 전이라 보존 ${keptUnlanded}`] : []),
].join(' · ')

// Every worktree GUSTA made whose work has landed goes with its branch, here and on the remote. A worktree is
// GUSTA's when its branch carries a kind's prefix and it lives under the GUSTA worktree home (or carries the
// session marker for that branch). Kept, with the reason: this checkout, one with a changed or untracked file,
// work land lacks, a path held elsewhere (an active work group, a path this sweep kept), a live session, loop,
// closing or run, a running sketch server that shows from it, and a Yammy candidate or a comparison variant the owner has not decided on. A comparison the
// owner chose from or discarded loses the variants not chosen (abClose), landed or not and whatever land is.
// The other kinds wait for a land branch to compare with. A session branch whose only difference from land is its
// records (`recordsOnly`, landed.mjs) has landed too; every other kind reads that as work land lacks.
// Returns { pruned, kept, tags, removed: {kind: count}, freedBytes }. A kept entry with `unlanded` holds work not landed.
async function pruneCreated(context, held, { activity, gate, now = Date.now }, measure = folderBytes) {
  const { root, remote } = context
  const result = { pruned: [], kept: [], tags: [], removed: Object.fromEntries(KINDS.map(({ kind }) => [kind, 0])), freedBytes: 0 }
  const land = context.branches.land ?? context.branches.landTarget
  const tracking = remote && land ? `refs/remotes/${remote}/${land}` : null
  const fetched = tracking ? await fetchBranch(root, remote, `refs/heads/${land}`, tracking).catch(() => false) : false
  const landRef = [fetched ? tracking : null, land ? `refs/heads/${land}` : null].find(Boolean)
  const landKnown = Boolean(landRef && await commitOf(root, landRef))
  const home = worktreeHome(context.workspace, root)
  const run = (cwd, args) => git(cwd, args)
  const keep = (tree, reason, unlanded = false) => result.kept.push({ path: tree.path, branch: tree.branch, reason, ...(unlanded ? { unlanded } : {}) })
  const landedIn = async (branch, refs) => {
    let state = { state: 'unknown' }
    for (const ref of refs) {
      if (!(await commitOf(root, ref))) continue
      state = { ...await landedState({ cwd: root, branch: `refs/heads/${branch}`, land: ref, git: run }), ref }
      if (state.state === 'landed') break
    }
    return state
  }
  const variants = new Map()
  let served
  for (const tree of context.workspace.git.worktrees) {
    const type = tree.path && tree.branch && KINDS.find(({ prefix }) => tree.branch.startsWith(prefix))
    if (!type || path.resolve(tree.path) === path.resolve(root)) continue
    if (tree.branch === context.branches.integration) { keep(tree, '통합 브랜치라 정리하지 않습니다.'); continue }
    const present = await exists(tree.path)
    const gitDir = present ? (await git(tree.path, ['rev-parse', '--absolute-git-dir'], [128]).catch(() => null))?.trim() : null
    const marker = gitDir ? JSON.parse(await readFile(path.join(gitDir, 'gusta-session.json'), 'utf8').catch(() => '{}')) : {}
    // Someone's own worktree on a branch named like ours is not GUSTA's.
    if (path.relative(home, path.resolve(tree.path)).startsWith('..') && !(type.marked && marker.branch === tree.branch)) continue
    const tag = marker.tag ?? null
    if (present && !(await worktreeClean({ cwd: tree.path, git: run }))) { keep(tree, '미커밋 변경이 있습니다.', true); continue }
    if (type.kind === 'variant') {
      const [, slug, name] = tree.branch.match(/^ab\/([^/]+)\/([a-f])$/) ?? []
      // The scaffold stays with the comparison until `vibe ab keep` or `stop --remove`.
      if (!slug) continue
      if (!variants.has(slug)) variants.set(slug, { choice: await (await import('./choices.mjs')).recordedChoice(root, 'showcase', slug).catch(() => null), record: JSON.parse(await readFile(path.join(context.runtime, 'ab', `${slug}.json`), 'utf8').catch(() => 'null')), trees: [] })
      const entry = variants.get(slug)
      if (!decided(entry.choice)) keep(tree, '소유자가 아직 고르지 않은 비교입니다.', true)
      else if (!entry.choice.discarded && entry.choice.selected.includes(name)) keep(tree, '소유자가 고른 변형입니다.')
      else if (pidAlive(entry.record?.variants?.[name]?.active)) keep(tree, '이 변형의 실행이 진행 중입니다.')
      else if (held.has(path.resolve(tree.path))) keep(tree, held.get(path.resolve(tree.path)))
      else entry.trees.push({ tree, name })
      continue
    }
    if (!landKnown) continue
    const state = await landedIn(tree.branch, type.kind === 'candidate' && context.branches.integration
      ? [landRef, ...(remote ? [`refs/remotes/${remote}/${context.branches.integration}`] : []), `refs/heads/${context.branches.integration}`] : [landRef])
    if (state.state !== 'landed' && !(type.kind === 'session' && state.recordsOnly)) { keep(tree, type.kind === 'candidate' ? `${land}와 통합 브랜치에 없는 커밋이 있습니다.` : `${land}에 없는 커밋이 있습니다.`, true); continue }
    if (type.kind === 'yammy' && state.empty) {
      // The candidate an open run works on holds nothing to choose from yet. A merged one looks the same to Git.
      const [, yammyTag, item] = tree.branch.split('/')
      const yammy = JSON.parse(await readFile(path.join(context.runtime, 'yammy', `${yammyTag}.json`), 'utf8').catch(() => 'null'))
      if (yammy && !yammy.closed && String(yammy.item) === item) { keep(tree, '소유자가 아직 고르지 않은 Yammy 후보입니다.', true); continue }
    }
    const current = type.kind === 'candidate' && gateHolds(gate, tree)
    const reason = current ? '진행 중인 마감이 쓰는 후보입니다.' : held.get(path.resolve(tree.path)) ?? await activity(tree.branch, tag)
    if (reason) { keep(tree, reason); continue }
    // The served files are ignored by Git: such a worktree looks clean (ARCH-33).
    if (present) {
      const { servedFrom, sketchesServed } = await import('./vibe-sketch.mjs')
      const [sketch] = await servedFrom(served ??= await sketchesServed({ targetRoot: root }), tree.path)
      if (sketch) { keep(tree, sketch.dir ? `실행 중인 스케치 서버가 이 폴더에서 보여 줍니다: ${sketch.slug}` : `스케치 ${sketch.slug ?? '서버'} 기록을 읽을 수 없어 보존합니다.`); continue }
    }
    const bytes = present ? await measure(tree.path).catch(() => 0) : 0
    const local = await commitOf(root, `refs/heads/${tree.branch}`)
    if (present) await git(root, ['worktree', 'remove', '--force', tree.path])
    else await git(root, ['worktree', 'prune'])
    await git(root, ['branch', '-D', tree.branch]); result.pruned.push(tree.path, tree.branch)
    result.removed[type.kind]++; result.freedBytes += bytes
    if (type.kind === 'session' && tag) result.tags.push(tag)
    // A local landing cannot replace the last remote copy: the remote branch goes only when a branch of the
    // remote proved the landing, and only at the tip this clone holds. One that moved since stays.
    if (remote && state.ref.startsWith('refs/remotes/')) {
      const ref = `refs/heads/${tree.branch}`
      const tip = (await git(root, ['ls-remote', '--heads', remote, ref], [2, 128]))?.split(/\s/)[0]
      if (tip && tip !== local) result.kept.push({ ref: `${remote}/${tree.branch}`, reason: '원격 브랜치가 이 기기의 끝과 달라 보존합니다.', unlanded: true })
      else if (tip && await git(root, ['push', '--quiet', `--force-with-lease=${ref}:${tip}`, remote, `:${ref}`], [1, 128]) !== null) result.pruned.push(`${remote}/${tree.branch}`)
    }
  }
  for (const [slug, entry] of variants) {
    if (entry.trees.length) await closeVariants(context, slug, entry, { now, measure }, result).catch((error) => { for (const { tree } of entry.trees) keep(tree, error.message) })
  }
  return result
}

// Closes the variants named by `trees` ([{ tree, name }]; `base` names the scaffold) of a comparison whose `choice` left
// them out, and adds what went to `result`. Only those: this checkout and a path the caller did not examine stay.
// `left` (--comparisons): see abClose.
async function closeVariants({ root }, slug, { trees, choice, left }, { now, measure }, result) {
  const keepBranches = branchesWait(choice) && now() - choice.at < CLOSED_COMPARISON_KEEP_MS
  const sizes = new Map()
  for (const { tree, name } of trees) if (tree.path) sizes.set(name, await measure(tree.path).catch(() => 0))
  const gone = await (await import('./vibe-ab.mjs')).abClose({ targetRoot: root, slug, only: trees.map(({ name }) => name), keepBranches, left })
  for (const { tree, name } of trees) {
    if (!gone.includes(name) || (tree.path && await exists(tree.path))) continue
    result.pruned.push(...(tree.path ? [tree.path] : []), ...(keepBranches ? [] : [tree.branch]))
    // The line counts worktrees. A variant whose worktree went earlier had only its branch left.
    if (tree.path) { result.removed.variant++; result.freedBytes += sizes.get(name) }
  }
}

// A comparison that ended (keep, stop --remove) leaves its closed record so the choice stays listed as past. The
// record goes this long after the choice was recorded, here and on the remote. One without a choice never goes.
// A showcase its planning record dropped (settleByRecord) lost its worktrees at once and keeps its branches as long:
// the variant the owner chose in words may be among them (ARCH-38). So does one that ended by the landing of its variants,
// also for those beside a chosen one. One the coordinator dropped loses them at once.
export const CLOSED_COMPARISON_KEEP_MS = 14 * 24 * 60 * 60 * 1000
const branchesWait = (choice) => choice?.by === 'landed' || Boolean(choice?.discarded && choice.by === 'record')
// A cleared selection and an archive without one decide nothing.
const decided = (choice) => Boolean(choice && (choice.discarded || choice.selected.length))
async function pruneComparisons(context, now = Date.now) {
  const pruned = []
  for (const file of await readdir(path.join(context.runtime, 'ab')).catch(() => [])) {
    if (!file.endsWith('.json')) continue
    const slug = file.slice(0, -5)
    const choice = await (await import('./choices.mjs')).recordedChoice(context.root, 'showcase', slug).catch(() => null)
    if (!decided(choice) || now() - choice.at < CLOSED_COMPARISON_KEEP_MS) continue
    if (branchesWait(choice)) {
      // Only branches go here. A worktree still standing is one the sweep kept (this checkout, a run, a held or
      // changed folder): it stays with its branch, and so does the record that names it.
      const record = JSON.parse(await readFile(path.join(context.runtime, 'ab', file), 'utf8').catch(() => 'null'))
      const standing = []
      for (const [name, variant] of Object.entries(record?.variants ?? {})) if (variant?.path && await exists(variant.path)) standing.push(name)
      const only = Object.keys(record?.variants ?? {}).filter((name) => !standing.includes(name) && !choice.selected.includes(name))
      const gone = only.length ? await (await import('./vibe-ab.mjs')).abClose({ targetRoot: context.root, slug, only }).catch(() => []) : []
      pruned.push(...gone.map((name) => `ab/${slug}/${name}`))
      if (standing.length) continue
    }
    if (await (await import('./vibe-ab.mjs')).abForget({ targetRoot: context.root, slug }).catch(() => false)) pruned.push(`ab/${slug}/record`)
  }
  return { pruned, kept: [] }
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
    const copy = await dropLoopCopy(context, tag, { keep: (ref) => [...view.doc.inbox, ...view.doc.requests].some((line) => line.includes(ref)) })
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

// Why --comparisons leaves a comparison of this device whole ('' for no reason), with its record as it reads now. What
// uses one variant answers for all of them, the chosen one too, and so does what uses the scaffold the comparison made.
async function comparisonInUse(context, slug) {
  const [{ made, atWork }, held] = [await import('./vibe-ab.mjs'), await heldByWork(context)]
  const record = await readFile(path.join(context.runtime, 'ab', `${slug}.json`), 'utf8').then(JSON.parse).catch(() => null)
  if (record?.slug !== slug || !record.variants || made(record).some(([name, tree]) => tree?.branch !== `ab/${slug}/${name}`)) return { record: null, reason: '비교 기록을 읽지 못했습니다.' }
  const working = atWork(record)
  if (working) return { record, reason: working }
  const { worktrees } = (await inspectWorkspace({ targetRoot: context.root })).git
  for (const [name, { path: where, branch }] of made(record)) {
    const label = treeLabel(name)
    // The record names only the worktree the comparison made. Once that one went, a person can have the branch in another.
    // Git removes no worktree that somebody locked.
    for (const tree of worktrees) {
      if (tree.branch !== branch) continue
      if (!where || await realPath(tree.path) !== await realPath(where)) return { record, reason: `${label}의 브랜치를 다른 작업 공간이 쓰고 있습니다: ${tree.path}` }
      if (tree.locked) return { record, reason: `${label}의 작업 공간이 잠겨 있습니다(git worktree lock).` }
    }
    if (!where) continue
    if (path.resolve(where) === path.resolve(context.root)) return { record, reason: `${label}의 작업 공간에서 실행 중입니다.` }
    if (held.has(path.resolve(where))) return { record, reason: held.get(path.resolve(where)) }
    if (await assertVariantBranch({ path: where, branch }).then(() => false, () => true)) return { record, reason: `${label}의 작업 공간이 비교 기록과 다릅니다.` }
    if (!(await worktreeClean({ cwd: where, git }))) return { record, reason: `${label}에 미커밋 변경이 있습니다.` }
  }
  return { record, reason: '' }
}
const treeLabel = (name) => name === 'base' ? 'scaffold' : `변형 ${name}`

// Why the choice the catalog reads for a comparison does not decide over it ('' for no reason). `record` is this device's
// own, null without one, and `ended` when nothing of it stands. A comparison that was published is decided by what is
// published: the project can stop sharing, and another device can have published one it started apart under the same name,
// which the catalog then reads. Where the remote has no record of it any more, a variant that was chosen may have been kept
// elsewhere, so only a drop decides over what still stands here.
function choiceInDoubt({ unreadable, unsynced, published, due, choice, lost }, record, ended) {
  if (unreadable.length) return `선택이 있지만 읽지 못했습니다: ${unreadable.join(', ')}`
  if (unsynced) return '원격의 선택을 읽지 못했습니다.'
  if (!published && record?.published?.state) return '원격에 게시한 비교인데 지금은 선택을 공유하지 않아 원격의 선택을 확인하지 못했습니다.'
  if (published && !published.state && !(decided(choice) && (ended || choice.discarded))) {
    const gone = ended ? '이 비교의 기록이 원격에서 지워졌고, 이 기기에서 닫을 때의 선택을 확인하지 못했습니다' : '이 비교의 기록이 원격에 없습니다. 다른 기기에서 끝났을 수 있습니다'
    return `${gone}. 남길 것이 없으면 vibe ab stop ${record.slug} --remove로 정리하세요.`
  }
  if (published?.state && !published.variants) return '원격의 비교 기록을 읽지 못했습니다.'
  if (published?.state && record && (published.base !== record.base || published.createdAt !== record.createdAt)) return '원격의 같은 이름 비교는 이 기기의 것과 따로 시작한 다른 비교입니다.'
  if (!due) return ''
  // No stored choice can say this, so it would decide nothing and be stored again at every end.
  if (choice.selected.length > 1) return `기획 기록이 변형을 여럿 남겼습니다: ${choice.selected.join(', ')}. 하나만 남기세요.`
  // What settles a comparison by itself settles only what the owner recorded no choice for (ARCH-38).
  if (!lost) return ''
  return `소유자가 변형 ${lost}를 고른 뒤 비교가 바뀌었고, ` + (choice.by === 'landed' ? '모든 변형이 반영되었습니다. 소유자에게 다시 물어 선택을 고치세요.'
    : `기획 기록은 ${lost}를 남기지 않습니다. 소유자에게 다시 물어 기획 기록이나 선택을 고치세요.`)
}

// { <branch>: <commit> } of the comparisons' branches on the remote, null when it does not answer.
const remoteHeads = (context, pattern) => runRemote(context, ['ls-remote', '--heads', context.remote, `refs/heads/ab/${pattern}`]).then((listed) =>
  Object.fromEntries(listed.split('\n').filter(Boolean).map((line) => { const [commit, ref] = line.split('\t'); return [ref.slice('refs/heads/'.length), commit] })), () => null)

// What a removal takes from the remote (abRelease), or { why } the comparison stays whole: the variant its choice (`selected`)
// names is closed, or this device and the remote tell different things of its branches, and the removal would lose what
// only one of them has. `published` is null for one that never went up. A variant closed here whose branch the remote still
// has goes there now: that step was refused, or never ran. The branches left are published with the closing. A commit that
// went up only then would leave the choice behind (formerChoice), so each of them stands as published before anything goes.
// `branchesStay`: only worktrees go.
async function remotePart(context, record, published, heads, { selected, trees, branchesStay, forget }) {
  const { slug } = record, { made, publishedAt } = await import('./vibe-ab.mjs')
  const shut = selected.find((name) => record.variants[name]?.tip)
  // `vibe ab keep` leaves it there while the reference made from it did not go up: it can be the only copy the remote has.
  if (shut && published?.tips[record.variants[shut].branch]) return { why: `원격에서 고른 ${treeLabel(shut)}의 브랜치를 이 기기는 이미 닫았습니다.` }
  if (shut && trees.length) return { why: `고른 ${treeLabel(shut)}의 브랜치는 이미 닫혔습니다. 남은 변형에서 다시 고르세요.` }
  const only = branchesStay ? [] : trees.map(({ name }) => name), left = {}, drops = [], restores = [], open = [], closed = []
  // Where the remote has no record of it any more, the one that went up from here last tells what was published.
  const last = published && !published.state ? await publishedTips(context, record) : {}
  for (const [name, { branch, tip }] of made(record)) {
    if (tip) { closed.push({ name, branch, ends: [record.closed?.tips?.[branch], tip], goes: forget || !selected.includes(name) }); continue }
    const here = await commitOf(context.root, `refs/heads/${branch}`), end = published?.variants?.[name]?.tip
    if (here && end && end !== here) return { why: `${treeLabel(name)}의 커밋이 원격에서 닫힌 커밋과 다릅니다.` }
    const at = (published && publishedAt(published, name, branch)) ?? last[branch] ?? record.base, goes = only.includes(name)
    if (goes) left[branch] = at
    open.push({ name, branch, here, at, goes })
  }
  const part = { only, left, drops, restores, again: false }
  if (!published || branchesStay || !(only.length || closed.length || forget)) return part
  // What was published is not what the remote has by now where somebody pushed to a branch.
  const there = await heads()
  if (!there) return { why: '원격의 비교를 읽지 못했습니다.' }
  for (const { name, branch, ends, goes } of closed) {
    if (!there[branch]) continue
    if (!ends.includes(there[branch])) return { why: `원격의 ${treeLabel(name)} 브랜치에 이 기기에서 닫은 뒤의 커밋이 있습니다. vibe ab resume ${slug}로 받으세요.` }
    if (goes) drops.push([branch, there[branch]])
  }
  if (!only.length && !drops.length && !forget) return part
  // Where the remote closed all that goes already, the removal publishes nothing. Another device's record can then stand.
  part.again = !forget && [...open, ...closed].some(({ branch, goes }) => goes && published.tips[branch])
  const apart = { why: `이 기기의 비교가 원격의 것과 다릅니다. vibe ab resume ${slug}로 맞춘 뒤 다시 실행하세요.` }
  // It went to another remote last (the choice was read from this one), the record there moved since the sync, or it holds
  // what this device has not seen and would replace.
  if (record.published?.remote !== context.remote || there[`ab/${slug}/record`] !== published.state || (part.again && record.published.state !== published.state)) return apart
  for (const { name, branch, here, at, goes } of open) {
    if (!goes && !part.again) continue
    if (here && here !== at) return { why: `${treeLabel(name)}에 게시하지 않은 커밋이 있습니다. vibe ab publish ${slug}로 올리세요.` }
    if ((!here && !goes) || (there[branch] && there[branch] !== at)) return apart
    if (goes && there[branch]) drops.push([branch, at])
    if (!goes && !there[branch]) restores.push([branch, at])
  }
  return part
}

// What Git says of a push the remote takes whole or not at all: the refs it refused, without those that only went with them.
function refusal(error) {
  const text = String(error.stderr || error.message).trim()
  const refused = text.split('\n').filter((entry) => entry.startsWith(' ! ') && !entry.includes('(atomic ')).map((entry) => entry.slice(3))
  return (refused.join(', ') || text).slice(-400)
}

// What the line of a comparisons removal says about the ones still open (ARCH-33), '' for none. It comes after the
// removal, so a failure to read them is said in the line and fails nothing.
async function openClause(root) {
  const open = await import('./choices.mjs').then(({ openComparisons }) => openComparisons(root)).catch(() => null)
  if (!open) return ' · 열린 비교를 읽지 못했습니다'
  if (!open.length) return ''
  return ` · 열린 비교 ${open.map(({ slug }) => slug).join(', ')} — 골랐으면 vibe ab keep <slug> --variant <v>, 고르지 않고 끝냈으면 vibe ab stop <slug> --remove, 나중에 볼 것이면 그대로 두세요`
}

// vibe prune --comparisons, for the end of a planning conversation (ARCH-33): what the removal does to comparisons, and
// nothing to any other kind. Other sessions may work beside it that this clone has not heard of, so it reads no more
// than the comparisons, their choices and what uses their paths. It takes a comparison whole or not at all: one that is
// in use, whose choice is in doubt or whose branches stand apart from what is published gets no choice stored and keeps
// its variants, servers, branches and record. It judges by one sync for all of them, and judges one that has something
// to lose again right before that goes, by a sync of its own and while it holds the comparison (abHold). What leaves the
// remote leaves it first, in one step with the choice it goes by: while that is refused, the comparison stays here too, is
// reported, and is what the next end finds.
async function sweepComparisons(context, { now = Date.now, measure = folderBytes }) {
  const skipped = 'prune-branches: false'
  if (!(await readSetting({ root: context.root }, 'prune-branches'))) return { schemaVersion: 1, ok: true, skipped, summary: `정리: 비교를 그대로 두었습니다 · SETTINGS ${skipped}${await openClause(context.root)}` }
  const [{ settleByRecord }, { made, abHold, abRelease, abForget }] = await Promise.all([import('./choices.mjs'), import('./vibe-ab.mjs')])
  const targetRoot = context.root
  const files = await readdir(path.join(context.runtime, 'ab')).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
  const here = new Set(files.filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)))
  // What the catalog of choices says of each comparison it names. This first reading stores nothing.
  const listed = new Map()
  const failure = await settleByRecord({ targetRoot, judge: (slug, heard) => { listed.set(slug, heard) } }).then(() => null, (error) => error)
  // → { why } a comparison stays whole, { goes } what its choice lets go, or neither: there is nothing to do.
  const judge = async (slug, heard, heads) => {
    // One that only another device holds has nothing here but the choice that is due.
    const { record, reason } = here.has(slug) ? await comparisonInUse(context, slug) : { record: null, reason: '' }
    const standing = record ? made(record).filter(([, tree]) => !tree.tip).map(([name, tree]) => ({ name, tree })) : []
    const doubt = reason || (heard ? choiceInDoubt(heard, record, !standing.length) : failure ? `선택을 읽지 못했습니다: ${failure.message}` : '')
    if (doubt) return { why: doubt }
    const choice = heard?.choice
    if (!decided(choice)) return { why: record ? '소유자가 아직 고르지 않은 비교입니다.' : '' }
    // Until its time a comparison that was settled without a step of the coordinator can lose worktrees alone.
    const past = now() - choice.at >= CLOSED_COMPARISON_KEEP_MS, branchesStay = !past && branchesWait(choice)
    // The scaffold the comparison made is no option. It stays for `vibe ab keep`, and where every variant was dropped it
    // stays as long as the record does.
    const trees = standing.filter(({ name, tree }) => (name === 'base' ? past && choice.discarded : !choice.selected.includes(name)) && (tree.path || !branchesStay))
    const forget = past && Boolean(record) && trees.length === standing.length
    const remote = record ? await remotePart(context, record, heard.published, heads, { selected: choice.selected, trees, branchesStay, forget }) : null
    if (remote?.why) return remote
    if (!heard.due && !trees.length && !forget && !remote?.drops.length) return {}
    return { goes: { choice, trees, forget, remote, published: heard.published, source: heard.source } }
  }
  const result = { pruned: [], removed: { variant: 0 }, freedBytes: 0 }
  let all
  // Stores the choice that is due, closes the variants and forgets the comparison, or answers why all of it stays.
  const settle = async (slug) => {
    const first = await judge(slug, listed.get(slug), () => all ??= remoteHeads(context, '*'))
    if (!first.goes) return first.why
    // Before the hold: a large worktree takes time to measure, and a command may start in it meanwhile.
    const sizes = new Map()
    for (const { tree } of first.goes.trees) if (tree.path) sizes.set(tree.path, await measure(tree.path).catch(() => 0))
    const local = async ({ choice, trees, forget, remote }) => {
      if (trees.length) await closeVariants(context, slug, { trees, choice, left: remote.left }, { now, measure: async (where) => sizes.get(where) ?? measure(where) }, result)
      if (forget && await abForget({ targetRoot, slug, remote: false })) result.pruned.push(`ab/${slug}/record`)
    }
    const release = async (take, { published, source, forget, remote }) => {
      const sent = (beside) => take(beside).catch((error) => { throw new SkillPackageError(`원격이 비교 ${slug}의 정리를 받지 않아 모두 그대로 두었습니다. 그사이 다른 기기에서 고르거나 고쳤을 수 있습니다. 다음 정리에서 다시 합니다. ${refusal(error)}`) })
      if (!remote) return sent()
      await abRelease({ targetRoot, slug, published, source, forget, ...remote }, sent)
      // Left from an earlier closing here. What closes now is named with its worktree (closeVariants).
      for (const [branch] of remote.drops) if (!(branch in remote.left)) result.pruned.push(`${context.remote}/${branch}`)
    }
    const close = async () => {
      let last
      await settleByRecord({ targetRoot, slug, judge: async (name, heard) => {
        last = await judge(slug, heard, () => remoteHeads(context, `${slug}/*`))
        const { goes } = last
        if (!goes) return null
        // Only commands of this machine change the choice of one that never went up. They wait until all of it went.
        return goes.published ? (take) => release(take, goes) : async (take) => { await take(); await local(goes) }
      } })
      last ??= await judge(slug)
      if (!last.goes) return last.why
      if (last.goes.published) await local(last.goes)
    }
    return here.has(slug) ? abHold({ targetRoot, slug }, close) : close()
  }
  const kept = [], due = [...listed].filter(([, heard]) => heard.due).map(([slug]) => slug)
  for (const comparison of [...new Set([...here, ...due])].sort()) {
    const reason = await settle(comparison).catch((error) => error.message)
    if (reason) kept.push({ comparison, reason, unlanded: true })
  }
  const counts = { removed: result.removed, freedBytes: result.freedBytes, keptUnlanded: kept.length }
  return { schemaVersion: 1, ok: true, summary: pruneSummary(counts) + await openClause(context.root), ...counts, pruned: result.pruned, kept: kept.slice(0, 20), keptCount: kept.length }
}

// What only the clone knows about a run record (prune-records.mjs). A session branch is read here and as the
// remote last showed it: one of them ahead of land keeps the loop folder.
async function recordFacts(context) {
  const { root, remote } = context
  const land = context.branches.land ?? context.branches.landTarget
  const lands = land ? [...(remote ? [`refs/remotes/${remote}/${land}`] : []), `refs/heads/${land}`] : []
  const view = await coordView(context, { fetch: false }).catch(() => null)
  const groups = await readRuntime(context.runtime).then((state) => state.groups, () => null)
  const at = new Date().toISOString()
  return {
    live: async (tag, manifest) => Boolean(manifest.running && (manifest.host !== os.hostname() || pidAlive(manifest.pid))) ||
      Boolean(view?.doc.active.some((row) => row.tag === tag && !isStale(row, at))),
    branchState: async (branch) => {
      const copies = []
      for (const ref of [`refs/heads/${branch}`, ...(remote ? [`refs/remotes/${remote}/${branch}`] : [])]) if (await commitOf(root, ref)) copies.push(ref)
      if (!copies.length) return 'missing'
      for (const copy of copies) {
        let landed = false
        for (const ref of lands) landed ||= Boolean(await commitOf(root, ref)) && (await landedState({ cwd: root, branch: copy, land: ref, git })).state === 'landed'
        if (!landed) return 'ahead'
      }
      return 'landed'
    },
    groupActive: async (id) => !groups || groups[id]?.status === 'active',
  }
}

// vibe prune [--tag <tag>] [--work <slug>]: the one removal, at the end of a session, a loop or a comparison. Reads prune-branches itself,
// so skills call it unconditionally as the last step. Run records go whatever prune-branches says, a served branch past
// its limit stops whatever it says, and Git's maintenance follows a removal that took something. options.git and
// options.now replace Git and the clock of the records and the maintenance, options.now that of served branches too.
// --comparisons is the removal of comparisons alone (sweepComparisons).
export async function vibePrune(options = {}) {
  // Choices are read from and stored on the default remote alone, so a comparison goes by no other one.
  const beside = options.comparisons ? ['tag', 'work', 'remote'].filter((name) => options[name]) : []
  if (beside.length) throw new SkillPackageError(`--comparisons는 ${beside.map((name) => `--${name}`).join('·')}와 함께 쓰지 않습니다. 비교만 정리하고, 선택은 기본 원격의 것을 따릅니다.`)
  const context = await vibeSession(options)
  if (options.comparisons) return sweepComparisons(context, options)
  const records = () => recordFacts(context).then((facts) => pruneRecords({ runtime: context.runtime, now: options.now, ...facts })).catch(() => ({ removed: 0, freedBytes: 0, keptUnlanded: 0 }))
  const files = options.skipFiles ? { removed: 0, freedBytes: 0 } : await sweepFiles({ folder: path.join(context.runtime, 'files'), busy: options.busyConversations, now: options.now }).catch(() => ({ removed: 0, freedBytes: 0 }))
  const maintain = (removed) => maintainClone({ root: context.root, removed, git: options.git ?? git }).catch(() => false)
  const unlanded = (kept) => kept.filter((entry) => entry.unlanded).length
  const prunes = await readSetting({ root: context.root }, 'prune-branches')
  // Ahead of what the setting decides: a served branch past its limit ends under either value of it (ARCH-43).
  const served = await pruneServed({ workspace: context.workspace, root: context.root, prunes, uid: options.uid ?? process.getuid?.(), now: options.now, measure: options.measure ?? folderBytes })
    .catch((error) => ({ pruned: [], records: 0, stopped: [], kept: [{ path: 'showcases', reason: error.message }], freedBytes: 0 }))
  const stopped = served.stopped.length, stops = stopped ? { stopped: served.stopped } : {}
  if (!prunes) {
    const gone = await records()
    const counts = { records: gone.removed + served.records, ...(files.removed ? { files: files.removed } : {}), freedBytes: gone.freedBytes + files.freedBytes }, keptUnlanded = unlanded(served.kept)
    await maintain(counts.records > 0)
    // The worktrees that this setting keeps are in the answer, and alone they are no reason for a line.
    const line = counts.records || counts.files || stopped || keptUnlanded ? { summary: pruneSummary({ removed: null, stopped, ...counts, keptUnlanded }), ...counts } : {}
    const kept = served.kept.length ? { keptUnlanded, kept: served.kept.slice(0, 20), keptCount: served.kept.length } : {}
    return { schemaVersion: 1, ok: true, skipped: 'prune-branches: false', ...line, ...stops, ...kept }
  }
  const wip = options.tag ? await pruneWip(context, options.tag) : { pruned: [], kept: [] }
  const { activity, participants, gate } = await sessionActivity(context)
  const work = await pruneWork({ targetRoot: context.root, work: options.work, groups: true, activity, participants })
  const reservations = await pruneReservations({ targetRoot: context.root }).catch((error) => ({ pruned: [], kept: [{ ref: 'refs/gusta/task-ids/*', reason: error.message }] }))
  // A path this sweep kept (a group's planning checkout) is never also removed as a session worktree.
  const held = await heldByWork(context)
  for (const entry of work.kept) if (entry.path && !held.has(path.resolve(entry.path))) held.set(path.resolve(entry.path), entry.reason)
  // A comparison settled by its planning record or its landing gets its choice stored first, so the sweep below removes what was not chosen.
  await (await import('./choices.mjs')).settleByRecord({ targetRoot: context.root }).catch(() => [])
  const sessions = await pruneCreated(context, held, { activity, gate, now: options.now }, options.measure).catch((error) => ({ pruned: [], kept: [{ path: 'GUSTA worktrees', reason: error.message }], removed: {}, freedBytes: 0 }))
  const copies = await pruneLoopCopies(context, sessions.tags ?? []).catch((error) => ({ pruned: [], kept: [{ ref: 'refs/gusta/units/*', reason: error.message }] }))
  const sketches = await pruneSketches(context).catch((error) => ({ pruned: [], kept: [{ ref: `${SKETCH_BRANCH}*`, reason: error.message }] }))
  const comparisons = await pruneComparisons(context, options.now).catch(() => ({ pruned: [], kept: [] }))
  // After the session branches: a loop folder goes in the sweep that sees its branch gone or landed.
  const gone = await records()
  const kept = [...served.kept, ...wip.kept, ...work.kept, ...reservations.kept, ...sessions.kept, ...copies.kept, ...sketches.kept]
  const pruned = [...served.pruned, ...wip.pruned, ...work.pruned, ...reservations.pruned, ...sessions.pruned, ...copies.pruned, ...sketches.pruned, ...comparisons.pruned]
  const removed = { ...sessions.removed, ...(served.pruned.length ? { showcase: served.pruned.length } : {}) }
  const counts = { removed, records: gone.removed + served.records, ...(files.removed ? { files: files.removed } : {}), freedBytes: served.freedBytes + sessions.freedBytes + gone.freedBytes + files.freedBytes, keptUnlanded: unlanded(kept) + gone.keptUnlanded }
  await maintain(pruned.length > 0 || counts.records > 0)
  return { schemaVersion: 1, ok: true, summary: pruneSummary({ ...counts, stopped }), ...counts, ...stops, pruned, cleaned: work.cleaned, closed: work.closed, kept: kept.slice(0, 20), keptCount: kept.length }
}
