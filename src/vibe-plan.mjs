import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { readdir, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { git, gitInput } from './workspace.mjs'
import { yammyBranch } from './yammy-policy.mjs'
import { vibeSession, fetchBranch, exists, sha, ancestor, advanceBranch } from './vibe.mjs'
import { mergeTree, planningPart } from './git-merge.mjs'
import { TASK_ID, quoteFields, quoteLine, splitRefs } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'
import { openIntegration } from './integration-gate.mjs'
import { refuseCommitSecrets } from './secret-guard.mjs'
import { publishSessionBranch, runRemote } from './session-publish.mjs'
import { holdTopics, refuseHeldRecord } from './yammy-run.mjs'

// Planning documents have one home: the SETTINGS plan branch (unset: land, else the repository
// default branch). Every checkout merges
// that branch before numbering and publishes its spec-only planning commits onto it, so two
// worktrees never hand out the same T###. Only spec/ travels to the plan branch; the plan
// branch's history comes back as a merge, which keeps later three-way merges (task archive,
// STATE row removal) honest.
const execute = promisify(execFile)
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const dirty = async (root) => Boolean((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim())
const treeOf = async (root, commit) => (await git(root, ['rev-parse', `${commit}^{tree}`])).trim()

async function planContext(options) {
  const context = await vibeSession(options)
  return { ...context, plan: context.branches.plan }
}

// The remote branch when the remote has it, else the local one, else null.
async function branchTip({ root, remote }, branch) {
  if (remote) {
    const tracking = `refs/remotes/${remote}/${branch}`
    if (await fetchBranch(root, remote, `refs/heads/${branch}`, tracking)) return { commit: await sha(root, tracking), remote: true, label: `${remote}/${branch}` }
  }
  const local = `refs/heads/${branch}`
  return await exists(root, local) ? { commit: await sha(root, local), remote: false, label: branch } : null
}
async function planTip(context) {
  const { plan } = context
  return await branchTip(context, plan) ?? fail(`기획 브랜치 ${plan}이 없습니다. spec/SETTINGS.md plan에 기획 정본 브랜치를 적거나 -로 두세요(/gusta config).`)
}
// The plan branch as this clone last saw it, asking no remote.
async function knownTip({ root, remote, plan, workspace }) {
  for (const ref of [remote && `refs/remotes/${remote}/${plan}`, `refs/heads/${plan}`]) if (ref && await exists(root, ref)) return { commit: await sha(root, ref), label: plan }
  return { commit: workspace.git.head, label: null }
}

// Never touches the working tree; STATE merges by section and a done task stays done, like every other merge.
const mergeTrees = (context, base, ours, theirs) => mergeTree(context.root, context.runtime, ours, theirs, { base })
  .catch((error) => fail('기획 브랜치와 합치지 못했습니다.', [(error.stderr || error.message).trim()]))

// task id → path of every file under spec/tasks (active and done).
async function taskFiles(root, tree) {
  const byId = new Map()
  for (const entry of (await git(root, ['ls-tree', '-r', '-z', tree, '--', 'spec/tasks'])).split('\0').filter(Boolean)) {
    const file = entry.split('\t')[1]
    const id = path.posix.basename(file).split('.')[0]
    if (TASK_ID.test(id)) byId.set(id, [...(byId.get(id) ?? []), file])
  }
  return byId
}

// Two files for one T### mean two checkouts numbered the same task.
async function duplicateTasks(root, tree) {
  return [...await taskFiles(root, tree)].filter(([, files]) => files.length > 1).map(([id, files]) => `${id}: ${files.join(' ')}`)
}

async function commitTree(root, tree, parents, message, env = {}) {
  const { stdout } = await execute('git', ['-C', root, 'commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message], { encoding: 'utf8', env: { ...process.env, ...env } })
  return stdout.trim()
}

// Bring `commit` into HEAD: fast-forward, or a merge commit built off the working tree and
// then fast-forwarded to, so a conflict leaves the checkout untouched.
async function mergeInto(context, commit, label) {
  const { root } = context
  const head = await sha(root, 'HEAD')
  if (await ancestor(root, commit, head)) return { action: 'none', head }
  let next = commit, action = 'ff'
  if (!(await ancestor(root, head, commit))) {
    const merged = await mergeTrees(context, null, head, commit)
    if (merged.duplicates.length) return { action: 'collision', duplicates: merged.duplicates }
    if (!merged.tree) return { action: 'conflict', conflicts: merged.conflicts }
    const duplicates = await duplicateTasks(root, merged.tree)
    if (duplicates.length) return { action: 'collision', duplicates }
    next = await commitTree(root, merged.tree, [head, commit], `Merge ${label} into ${context.branch ?? 'HEAD'}`)
    action = 'merge'
  }
  await git(root, ['merge', '--ff-only', '--quiet', next])
  return { action, head: next }
}

// Move the local plan branch forward only when that is a fast-forward and, where it is
// checked out, the checkout is clean.
const advanceLocal = (context, commit) => advanceBranch(context, context.plan, commit)

const collision = (duplicates) => fail('태스크 ID 충돌: 다른 checkout이 같은 번호를 먼저 기획 브랜치에 올렸습니다. plan-sync 후 이 checkout의 미발행 태스크를 다시 채번하세요.', duplicates)
const pendingPlanning = (context, result) => ({ schemaVersion: 1, ...result, pending: true, pushed: null, plan: context.plan, automaticRecheck: false,
  nextAction: '기획 커밋을 보존하고 통합/기획 발행 상태를 확인한 뒤 plan-push를 다시 실행하세요. 미발행을 성공으로 처리하지 마세요.' })

// Before planning: merge the plan branch's latest into this checkout.
export async function vibePlanSync(options = {}) {
  const context = await planContext(options)
  if (context.yammy) return { schemaVersion: 1, ok: true, action: 'none', reason: 'yammy-isolated' }
  if (!context.plan) return { schemaVersion: 1, ok: true, action: 'none', reason: 'plan-disabled' }
  const tip = await planTip(context)
  if (!(await ancestor(context.root, tip.commit, 'HEAD')) && await dirty(context.root)) fail('커밋하지 않은 변경이 있어 기획 브랜치를 합칠 수 없습니다. 먼저 커밋하세요.')
  const result = await mergeInto(context, tip.commit, tip.label)
  if (result.action === 'conflict') fail(`기획 브랜치 ${tip.label}과 충돌했습니다. 직접 merge해 충돌을 해결하세요.`, result.conflicts)
  if (result.action === 'collision') collision(result.duplicates)
  return { schemaVersion: 1, ok: true, action: result.action, plan: context.plan, tip: tip.commit, head: result.head, remote: tip.remote }
}

// A planning commit that did not reach a remote plan branch — a local or pending one, none at all
// (plan: -), an ID collision, a conflict — must not stay on this device alone, and its branch can
// contain unpublished code. Keep its spec tree separately, without exposing that history or creating
// a remote land branch. A single backup per clone and plan advances by fast-forward. Retrying an
// already applied commit is safe. session-push or coord-push false, or no remote: nothing is kept.
async function preservePlan(context, commit, result) {
  const { root, remote, plan, branches } = context
  if (!remote || !branches.sessionPush || !branches.coordPush) return result
  const key = createHash('sha256').update(`${context.workspace.git.commonDir}\n${plan}`).digest('hex').slice(0, 12)
  const branch = `gusta-plan-${key}`, tracking = `refs/remotes/${remote}/${branch}`
  const entry = await git(root, ['ls-tree', commit, '--', 'spec'])
  // Without a planning branch every commit is asked about, also one of a project that has no spec/ yet.
  if (!plan && !entry) return result
  if (!entry.startsWith('040000 tree ')) fail('기획 사본으로 보존할 spec/이 없습니다.')
  const tree = (await gitInput(root, ['mktree'], entry)).toString().trim()
  const prior = await exists(root, tracking) ? await sha(root, tracking) : null
  const head = prior && await treeOf(root, prior) === tree ? prior : await commitTree(root, tree, prior ? [prior] : [], 'gusta: save local planning documents')
  const planBackup = await publishSessionBranch({ ...context, branch }, { head })
  return { ...result, planBackup, ...(result.ok && !planBackup.pushed ? { ok: false, reason: 'plan-backup-failed', nextAction: planBackup.reason === 'secret-leak'
    ? 'spec/에 secret 값이 있어 기획 사본을 올리지 않았습니다. 값을 환경변수 이름으로 바꾼 기획 커밋으로 plan-push를 다시 실행하세요.'
    : '원격 권한과 기획 사본 브랜치를 확인한 뒤 같은 기획 커밋으로 plan-push를 다시 실행하세요.' } : {}) }
}
// The line a refusal adds about the copy: where the refused planning commit's spec/ is now.
const backupNote = ({ pushed, remote, branch, head, reason }) => pushed
  ? `거절된 기획 커밋의 spec/ 사본: ${remote}/${branch} (${head.slice(0, 12)}) — 다른 기기는 여기서 받고, 원인을 고친 뒤 plan-push를 다시 실행하세요.`
  : `기획 사본을 올리지 못했습니다(${reason}) — 이 기획 커밋은 이 기기에만 있습니다.`

// In a conversation the planning agent of a Yammy run holds, no planning record that settles its topic reaches the planning
// branch (ARCH-51): other devices read that branch without the conversation and would store its choice. Asked of what the
// branch holds after it (next), so a commit and its correction go up together.
const RECORD = /^spec\/ideation\/(?:done\/)?([^/]+)\.md$/
const lines = (text) => text.split('\n').filter(Boolean)
async function refuseHeldRecords({ root, runtime }, files, next, env) {
  const there = files.length ? lines(await git(root, ['ls-tree', '-r', '--name-only', next, '--', ...files])) : []
  for (const file of there) await refuseHeldRecord(runtime, await git(root, ['show', `${next}:${file}`]), env)
}
// The planning records that differ between two commits, and the topics of those one commit changed.
const recordsBetween = async (root, from, to) => lines(await git(root, ['diff', '--name-only', '--no-renames', from, to, '--', 'spec/ideation'])).filter((file) => RECORD.test(file))
const recordsOf = async (root, ref) => lines(await git(root, ['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '--no-renames', await sha(root, ref), '--', 'spec/ideation'])).flatMap((file) => file.match(RECORD)?.[1] ?? [])

// After a planning commit: replay spec-only commits onto the plan branch (push when it lives
// on the remote, fast-forward the local branch otherwise), then merge the result back.
export async function vibePlanPush(options = {}) {
  const context = await planContext(options)
  if (context.yammy) fail('Yammy 기획은 후보에만 저장합니다. vibe yammy save를 사용하세요.')
  const { root, plan } = context
  // Also for a push that is refused below: a commit made on the planning branch itself is read there already.
  for (const ref of options.commit ?? ['HEAD']) await holdTopics(context.runtime, await recordsOf(root, ref), options.env)
  // No planning branch (plan: -): the commit stays on this branch, and its spec/ still leaves the device.
  if (!plan) return preservePlan(context, await sha(root, options.commit?.at(-1) ?? 'HEAD'), { schemaVersion: 1, ok: true, pushed: null, reason: 'plan-disabled' })
  if (await dirty(root)) fail('커밋하지 않은 변경이 있습니다. 기획 문서를 먼저 커밋하세요.')
  const commits = []
  for (const ref of options.commit ?? ['HEAD']) {
    const commit = await sha(root, ref)
    const parents = (await git(root, ['rev-list', '--parents', '-n', '1', commit])).trim().split(/\s+/).slice(1)
    if (parents.length !== 1) fail('기획 커밋을 하나씩 지정하세요(병합 커밋·최초 커밋 제외).', [ref])
    const outside = (await git(root, ['diff', '--name-only', '--no-renames', parents[0], commit])).split('\n').filter((file) => file && !file.startsWith('spec/'))
    if (outside.length) fail('기획 커밋에 spec/ 밖 변경이 있습니다. 코드와 기획 문서를 나눠 커밋하세요.', outside)
    commits.push({ commit, parent: parents[0] })
    // A planning commit goes straight to the shared planning branch: no secret value rides in it.
    await refuseCommitSecrets(root, parents[0], commit, `기획 커밋 ${commit.slice(0, 12)}`)
  }
  // A refusal past this point (no plan branch, an ID collision, a conflict, a local plan branch that
  // cannot move) leaves a checked planning commit off the plan branch: its spec/ is kept first, and
  // the refusal says where.
  try { return await publishPlan(context, commits, options.env) } catch (error) {
    const { planBackup } = await preservePlan(context, commits.at(-1).commit, {}).catch(() => ({}))
    if (planBackup && error instanceof SkillPackageError) error.details = [...error.details, backupNote(planBackup)]
    throw error
  }
}

// What of a planning commit may reach the planning branch (at tip): { commit, closed }. While land lacks
// the work the commit was made on, the tasks it closes (`closed`, as planningPart has them) stay open there.
async function publishable(context, { commit, parent }, tip) {
  const { root, plan, branches: { land } } = context
  const { tree, closed } = await planningPart(root, context.runtime, parent, commit)
  if (!closed.length) return { commit, closed }
  const landed = land && land !== plan ? await branchTip(context, land) : tip
  if (landed && await ancestor(root, parent, landed.commit)) return { commit, closed: [] }
  return { commit: await commitTree(root, tree, [parent], 'gusta: planning part'), closed }
}

async function publishPlan(context, commits, env) {
  const { root, plan } = context
  // A plan branch distinct from land retains its independent canonical numbering flow.
  // When they resolve to the same branch, planning must share the integration CAS fence.
  const authority = context.branches.land && plan === context.branches.land ? await openIntegration(context) : null
  // A copy does not grant IDs or make a pending plan executable.
  const pending = (result) => preservePlan(context, commits.at(-1).commit, pendingPlanning(context, result))
  let last, lastPending
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const tip = await planTip(context)
    const open = new Set()
    const leftOpen = () => open.size ? { leftOpen: { tasks: [...open], reason: '코드가 아직 land에 없어 기획 브랜치에는 완료로 올리지 않았습니다. 코드가 land에 반영될 때 완료됩니다.' } } : {}
    const unchanged = async () => {
      const files = await Promise.all(commits.map(({ parent, commit }) => recordsBetween(root, parent, commit)))
      await refuseHeldRecords(context, [...new Set(files.flat())], tip.commit, env)
      const receipt = { schemaVersion: 1, ok: true, pushed: null, reason: 'up-to-date', plan, ...leftOpen() }
      const { syncLandedTaste } = await import('./taste.mjs')
      const taste = await syncLandedTaste(context, tip.commit, plan)
      if (taste) receipt.taste = taste
      return tip.remote ? receipt : preservePlan(context, tip.commit, receipt)
    }
    if (authority && (await Promise.all(commits.map((entry) => ancestor(root, entry.commit, tip.commit)))).every(Boolean)) return unchanged()
    let current = tip.commit, applied = 0
    for (const entry of commits) {
      if (await ancestor(root, entry.commit, current)) continue
      const part = await publishable(context, entry, tip)
      if (part.closed.length) {
        const known = await taskFiles(root, current), unknown = part.closed.filter(({ id }) => !known.has(id))
        if (unknown.length) fail(`기획 브랜치 ${tip.label}에 없는 태스크를 완료한 커밋입니다. 그 태스크를 만든 기획 커밋을 --commit으로 먼저 지정해 함께 올리세요. 그런 커밋이 없으면 코드가 land에 반영된 뒤 올리세요.`, unknown.map(({ id }) => id))
        // Left open, the task is not in the merge below: its number is compared here (ARCH-28).
        const clashes = part.closed.filter(({ id, files }) => !files.some((file) => known.get(id).some((other) => path.posix.basename(other) === path.posix.basename(file))))
        if (clashes.length) collision(clashes.map(({ id, files }) => `${id}: ${[...known.get(id), ...files].join(' ')}`))
        part.closed.filter(({ id }) => known.get(id).some((file) => !file.startsWith('spec/tasks/done/'))).forEach(({ id }) => open.add(id))
      } else if (entry.parent === current) { current = entry.commit; applied += 1; continue }
      const merged = await mergeTrees(context, entry.parent, current, part.commit)
      if (merged.duplicates.length) collision(merged.duplicates)
      if (!merged.tree) fail(`기획 브랜치 ${tip.label}과 충돌했습니다. plan-sync로 합친 뒤 기획 커밋을 다시 만드세요.`, merged.conflicts)
      if (merged.tree === await treeOf(root, current)) continue
      const [name, email, date, ...message] = (await git(root, ['log', '-1', '--format=%an%x00%ae%x00%aI%x00%B', entry.commit])).split('\0')
      current = await commitTree(root, merged.tree, [current], message.join('\0').trim(), { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date })
      applied += 1
    }
    if (!applied) return unchanged()
    await refuseHeldRecords(context, await recordsBetween(root, tip.commit, current), current, env)
    const duplicates = await duplicateTasks(root, current)
    if (duplicates.length) collision(duplicates)
    let local
    if (authority) {
      const publication = await authority.publishPlanning({ land: plan, base: tip.commit, candidate: current }, {
        localOnly: !tip.remote,
        localPublish: async () => {
          local = await advanceLocal(context, current)
          return ['dirty', 'diverged', 'moved', 'absent'].includes(local) ? { ok: false, reason: `local-plan-${local}` } : { ok: true, local }
        },
      })
      if (!publication.ok) {
        if (['dirty', 'diverged'].includes(local)) fail(`로컬 기획 브랜치 ${plan}에 반영하지 못했습니다(${local === 'dirty' ? '그 checkout에 커밋하지 않은 변경' : '갈라진 이력'}).`, [current])
        lastPending = publication
        if (local === 'moved' || ['land-base-moved', 'land-moved'].includes(publication.reason)) continue
        return pending(publication)
      }
      if (tip.remote) await git(root, ['update-ref', `refs/remotes/${context.remote}/${plan}`, current])
    } else if (tip.remote) {
      try { await git(root, ['push', '--quiet', context.remote, `${current}:refs/heads/${plan}`]) } catch (error) {
        last = error.stderr || error.message
        if (/rejected|non-fast-forward|fetch first|stale info/i.test(last)) continue
        break
      }
      await git(root, ['update-ref', `refs/remotes/${context.remote}/${plan}`, current])
    }
    local ??= await advanceLocal(context, current)
    if (!tip.remote && local === 'moved') continue
    if (!tip.remote && ['dirty', 'diverged'].includes(local)) fail(`로컬 기획 브랜치 ${plan}에 반영하지 못했습니다(${local === 'dirty' ? '그 checkout에 커밋하지 않은 변경' : '갈라진 이력'}).`, [current])
    const receipt = await mergeInto(context, current, plan)
    const result = { schemaVersion: 1, ok: !['conflict', 'collision'].includes(receipt.action), pushed: tip.remote ? current : null, published: current, plan, remote: tip.remote, local, merge: receipt.action, attempts: attempt, ...leftOpen() }
    if (!result.ok) Object.assign(result, { error: `${plan}에는 올렸지만 이 checkout에 합치지 못했습니다. 충돌을 해결한 뒤 plan-sync하세요.`, details: receipt.conflicts ?? receipt.duplicates })
    const { syncLandedTaste } = await import('./taste.mjs')
    const taste = await syncLandedTaste(context, current, plan)
    if (taste) result.taste = taste
    return tip.remote ? result : preservePlan(context, current, result)
  }
  if (lastPending) return pending(lastPending)
  return pending({ ok: false, reason: 'planning-publication-failed', error: last ?? '다른 checkout이 계속 먼저 반영했습니다.' })
}

// vibe task reserve [--count n] --tag <tag>: the next free task IDs, handed out once. Free means
// above every ID the plan branch (as the remote has it), any worktree of this clone (committed or
// not) and any outstanding reservation knows. A reservation is a create-only ref
// refs/gusta/task-ids/T### (a tiny commit naming the tag): created atomically here and, with a
// remote and coord-push, pushed create-only too — of two devices exactly one gets a number.
// prune drops the refs once the plan branch has those tasks. offline: the remote is not asked — the
// number is unique in this clone only.
export const RESERVATION_PREFIX = 'refs/gusta/task-ids/'
const idNumber = (name) => Number(name.match(/^T(\d+)/)?.[1] ?? NaN)
export async function reserveTaskIds(options = {}) {
  const context = await planContext(options)
  const { root } = context, remote = options.offline ? null : context.remote
  const count = Number(options.count ?? 1)
  if (!Number.isSafeInteger(count) || count < 1 || count > 50) fail('--count에는 1~50이 필요합니다.')
  if (!/^[A-Za-z0-9]{2,8}$/.test(options.tag ?? '')) fail('--tag에는 영숫자 2-8자의 세션 tag가 필요합니다.')
  // Local plans share reservations within this clone. Yammy still reserves across devices.
  const shared = Boolean(remote && (context.plan || context.yammy)) && context.settings.values['coord-push']
  const remoteReservations = async () => (await runRemote(context, ['ls-remote', remote, `${RESERVATION_PREFIX}*`]))
    .split('\n').map((line) => line.split('\t')[1]).filter(Boolean)
  const width = (ids) => Math.max(3, ...ids.map((id) => String(id).length))
  for (let attempt = 0; attempt < 5; attempt++) {
    const tip = !context.plan ? { commit: context.workspace.git.head, label: null } : options.offline ? await knownTip(context) : await planTip(context)
    const used = []
    const names = (await git(root, ['ls-tree', '-r', '--name-only', tip.commit, '--', 'spec/tasks'])).split('\n').map((file) => path.basename(file))
    used.push(...names.map(idNumber))
    for (const tree of context.workspace.git.worktrees.filter((entry) => entry.path && !entry.bare)) {
      for (const directory of ['spec/tasks', 'spec/tasks/done']) used.push(...(await readdir(path.join(tree.path, directory)).catch(() => [])).map(idNumber))
      if (tree.branch) used.push(...(await git(root, ['ls-tree', '-r', '--name-only', `refs/heads/${tree.branch}`, '--', 'spec/tasks'], [128]) ?? '').split('\n').map((file) => idNumber(path.basename(file))))
    }
    const local = (await git(root, ['for-each-ref', '--format=%(refname)', RESERVATION_PREFIX])).split('\n').filter(Boolean)
    const remoteRefs = shared ? await remoteReservations() : []
    used.push(...[...local, ...remoteRefs].map((ref) => idNumber(ref.slice(RESERVATION_PREFIX.length))))
    const max = Math.max(0, ...used.filter(Number.isSafeInteger))
    const digits = width([max + count])
    const ids = Array.from({ length: count }, (_, index) => `T${String(max + 1 + index).padStart(digits, '0')}`)
    // The empty tree, written from a file argument (mktree and --stdin would wait on stdin).
    const tree = (await execute('git', ['-C', root, 'hash-object', '-w', '-t', 'tree', '/dev/null'], { encoding: 'utf8' })).stdout.trim()
    const commit = (await git(root, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-m', `gusta: reserve ${ids.join(' ')} for ${options.tag} at ${new Date().toISOString()}`])).trim()
    const created = []
    try {
      for (const id of ids) { await git(root, ['update-ref', `${RESERVATION_PREFIX}${id}`, commit, '0'.repeat(commit.length)]); created.push(id) }
    } catch {
      for (const id of created) await git(root, ['update-ref', '-d', `${RESERVATION_PREFIX}${id}`], [1]).catch(() => {})
      continue
    }
    if (!shared) return { schemaVersion: 1, ok: true, ids, plan: tip.label, published: false }
    try {
      await runRemote(context, ['push', '--quiet', '--atomic', ...ids.map((id) => `--force-with-lease=${RESERVATION_PREFIX}${id}:`), remote, ...ids.map((id) => `${commit}:${RESERVATION_PREFIX}${id}`)])
      return { schemaVersion: 1, ok: true, ids, plan: tip.label, published: true }
    } catch (error) {
      for (const id of ids) await git(root, ['update-ref', '-d', `${RESERVATION_PREFIX}${id}`, commit])
      // A policy refusal also says "rejected". Retry only if a requested ref now exists.
      const claimed = new Set(await remoteReservations())
      if (!ids.some((id) => claimed.has(RESERVATION_PREFIX + id))) {
        fail('원격에 태스크 번호를 예약하지 못했습니다. 저장소 권한과 원격 정책, 연결 상태를 확인하세요.', [(error.stderr || error.message).trim().slice(-400)])
      }
    }
  }
  return fail('태스크 번호를 예약하지 못했습니다(다른 기기가 계속 먼저 예약). 잠시 뒤 다시 실행하세요.')
}

// vibe status: this clone's reserved IDs whose task file a local branch has committed but the plan
// branch (planCommit, as last fetched) does not — planning left unpublished. A reservation with no
// committed file yet is planning still being written, not shown.
export async function unpublishedPlanning(root, planCommit) {
  const reserved = new Map()
  for (const line of (await git(root, ['for-each-ref', '--format=%(refname)%00%(contents:subject)', RESERVATION_PREFIX])).split('\n').filter(Boolean)) {
    const [ref, subject = ''] = line.split('\0')
    const [, tag = null, at = null] = subject.match(/ for (\S+) at (\S+)$/) ?? []
    reserved.set(ref.slice(RESERVATION_PREFIX.length), { id: ref.slice(RESERVATION_PREFIX.length), tag, reservedAt: at, branches: [] })
  }
  if (!reserved.size) return []
  const idsIn = async (tree) => new Set((await git(root, ['ls-tree', '-rz', '--name-only', tree], [128]) ?? '')
    .split('\0').map((file) => path.posix.basename(file).split('.')[0]).filter((id) => reserved.has(id)))
  if (planCommit) for (const id of await idsIn(`${planCommit}:spec/tasks`)) reserved.delete(id)
  if (!reserved.size) return []
  // Read each distinct task tree once, retaining every branch name in Git's original order.
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads'])).split('\n')
    .filter((ref) => ref && !yammyBranch(ref.slice('refs/heads/'.length)))
  if (!refs.length) return []
  const batch = await gitInput(root, ['cat-file', '--batch-check'], refs.map((ref) => `${ref}:spec/tasks\n`).join(''))
  const trees = batch.toString().split('\n').map((line) => line.match(/^([0-9a-f]{40,64}) tree /)?.[1])
  const unique = [...new Set(trees.filter(Boolean))], byTree = new Map()
  // Bound Git processes even when every branch has a different tree.
  const concurrency = 4
  for (let i = 0; i < unique.length; i += concurrency) {
    await Promise.all(unique.slice(i, i + concurrency).map(async (tree) => byTree.set(tree, await idsIn(tree))))
  }
  for (const [index, ref] of refs.entries()) {
    for (const id of byTree.get(trees[index]) ?? []) reserved.get(id).branches.push(ref.slice('refs/heads/'.length))
  }
  return [...reserved.values()].filter((entry) => entry.branches.length)
}

// Why a new session could not build the tasks `ids` from the plan branch as this clone last saw it (ARCH-75), as
// { reason, at }, or null. It asks no remote and reads no local plan branch in place of a remote one. The files of the
// working tree are compared, so that an edit that is not committed counts too.
export async function unbuildable({ root, remote, branches }, ids) {
  const { plan } = branches
  if (!plan) return { reason: 'no-plan' }
  const ref = remote ? `refs/remotes/${remote}/${plan}` : `refs/heads/${plan}`
  if (!await exists(root, ref)) return { reason: remote ? 'unfetched' : 'no-plan', at: ref }
  const published = new Map()
  for (const entry of (await git(root, ['ls-tree', '-r', '-z', ref, '--', 'spec/tasks', 'spec/ssot'])).split('\0').filter(Boolean)) {
    const [meta, file] = entry.split('\t')
    published.set(file, meta.split(' ')[2])
  }
  const names = async (directory) => (await readdir(path.join(root, directory)).catch(() => [])).map((name) => `${directory}/${name}`)
  const here = [...await names('spec/tasks'), ...await names('spec/tasks/done')]
  const ofTask = (files, id) => files.filter((file) => file.endsWith('.md') && path.posix.basename(file).startsWith(`${id}.`))
  const differs = async (file) => {
    const local = await readFile(path.join(root, file)).then(() => true, () => false)
    return !local || !published.has(file) || (await git(root, ['hash-object', '--', file])).trim() !== published.get(file)
  }
  const started = (file, text) => file.startsWith('spec/tasks/done/') || /^(doing|done)@/.test(quoteFields(quoteLine(text) ?? '').get('st') ?? '')
  const domains = new Set()
  for (const id of ids) {
    const theirs = ofTask([...published.keys()], id), ours = ofTask(here, id)
    if (!theirs.length) return { reason: 'unpublished', at: id }
    if (theirs.length > 1 || ours.length > 1) return { reason: 'duplicate', at: id }
    const text = await git(root, ['cat-file', 'blob', published.get(theirs[0])])
    const local = ours.length ? await readFile(path.join(root, ours[0]), 'utf8') : null
    if (started(theirs[0], text) || (local !== null && started(ours[0], local))) return { reason: 'started', at: id }
    if (ours[0] !== theirs[0] || await differs(theirs[0])) return { reason: 'differs', at: theirs[0] }
    const fields = quoteFields(quoteLine(text) ?? '')
    for (const cited of [...splitRefs(fields.get('ssot')), ...splitRefs(fields.get('base'))]) domains.add(cited.split(/[-@]/)[0])
  }
  for (const domain of domains) if (await differs(`spec/ssot/${domain}.md`)) return { reason: 'differs', at: `spec/ssot/${domain}.md` }
  return null
}

// prune: a reservation goes once the plan branch has that task (planned and published) or after a
// week (a session that never planned it leaves only a gap in the numbering). Local and remote refs.
export async function pruneReservations(options = {}) {
  const context = await planContext(options)
  const { root, remote } = context
  const shared = Boolean(remote && context.plan) && context.branches.coordPush
  const local = (await git(root, ['for-each-ref', '--format=%(refname) %(committerdate:unix)', RESERVATION_PREFIX])).split('\n').filter(Boolean).map((line) => line.split(' '))
  const remoteRefs = shared ? (await execute('git', ['-C', root, 'ls-remote', remote, `${RESERVATION_PREFIX}*`], { encoding: 'utf8' }).then(({ stdout }) => stdout, () => '')).split('\n').map((line) => line.split('\t')[1]).filter(Boolean) : []
  if (!local.length && !remoteRefs.length) return { pruned: [], kept: [] }
  const tip = context.plan ? await planTip(context).catch(() => null) : null
  const planned = new Set(tip ? (await git(root, ['ls-tree', '-r', '--name-only', tip.commit, '--', 'spec/tasks'])).split('\n').map((file) => path.basename(file).match(/^(T\d+)\./)?.[1]).filter(Boolean) : [])
  const weekAgo = Date.now() / 1000 - 7 * 24 * 3600
  const gone = new Set([...local.filter(([ref, time]) => planned.has(ref.slice(RESERVATION_PREFIX.length)) || Number(time) < weekAgo).map(([ref]) => ref),
    ...remoteRefs.filter((ref) => planned.has(ref.slice(RESERVATION_PREFIX.length)))])
  const pruned = []
  for (const ref of gone) if (local.some(([name]) => name === ref)) { await git(root, ['update-ref', '-d', ref], [1]); pruned.push(ref) }
  const remoteGone = remoteRefs.filter((ref) => gone.has(ref))
  if (remoteGone.length) await execute('git', ['-C', root, 'push', '--quiet', remote, ...remoteGone.map((ref) => `:${ref}`)], { encoding: 'utf8' }).then(() => pruned.push(...remoteGone.map((ref) => `${remote}/${ref}`)), () => {})
  return { pruned, kept: [] }
}
