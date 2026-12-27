// The conversation chooses findings. Git owns the fixed base, deadline, review receipts
// and selective transfer. Drafts never become participants in the shared landing gate.
// open, next, save and close each end by publishing the run (src/vibe-yammy-remote.mjs), so a run that
// stops anywhere goes on from another device with `vibe yammy open` and the same tag.
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { git, gitInput } from './workspace.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { SESSION_TAG } from './spec-format.mjs'
import { SETTINGS, YAMMY_LEVELS } from './settings.mjs'
import { vibeSession } from './vibe-session.mjs'
import { yammyBranch } from './yammy-policy.mjs'
import { ancestor, exists, fetchBranch, sha } from './vibe.mjs'
import { prepareSessionWorkspace } from './session-workspace.mjs'
import { prepareWorkspace } from './workspace-prepare.mjs'
import { designOf } from './interactive-state.mjs'
import { publishSessionBranch, runRemote } from './session-publish.mjs'
import { publishRun, fetchRun, dropRun, remoteRun, remoteRuns, recordTree, syncJournal } from './vibe-yammy-remote.mjs'
import { heldSecrets, leakedFiles } from './secret-guard.mjs'
import { readRuntime } from './work-runtime.mjs'
import { reportYammy } from './chat-progress.mjs'
import { validateAgentAcceptance } from './agent-acceptance.mjs'
import { mergeTree } from './git-merge.mjs'
import { SkillPackageError } from './errors.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const receipt = (data) => ({ schemaVersion: 1, ok: true, ...data })
const oid = (value) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value ?? '')
const prefix = 'Gusta-Yammy: '
const branchOf = (run) => `yammy/${run.tag}/${run.item}`
const localOnly = (copy) => ['no-remote', 'push-disabled'].includes(copy?.reason)
const pendingCopy = (run) => Boolean(run.saved && run.publish && run.remote && !run.copy?.pushed && !localOnly(run.copy))
const runFile = (context, tag) => path.join(context.runtime, 'yammy', `${tag}.json`)
const dirty = async (root) => Boolean((await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim())
// The run is kept on the remote under the rule of every work copy (SETTINGS session-push), as its open decided.
const copied = (context, run) => Boolean(context.remote && run.publish && context.branches.sessionPush)
const seen = (context, run) => run.published?.remote === context.remote ? run.published.state : null

async function baseline({ branches, remote, root, workspace }) {
  if (!branches.land) return workspace.git.head
  const ref = `refs/heads/${branches.land}`
  const tracking = `refs/remotes/${remote}/${branches.land}`
  if (remote && (branches.push || branches.via === 'pr' || !await exists(root, ref))) {
    if (await fetchBranch(root, remote, ref, tracking)) return sha(root, tracking)
  }
  if (await exists(root, ref)) return sha(root, ref)
  fail('기준 land 브랜치를 찾지 못했습니다.', [branches.land])
}

function status(run, now) {
  const remainingMs = Math.max(0, Date.parse(run.deadline) - now())
  return receipt({ tag: run.tag, base: run.base, hours: run.hours, level: run.level, deadline: run.deadline,
    ...(run.preparation ? { ok: false, reason: run.preparation } : {}),
    remainingMs, canStart: !run.closed && !run.preparation && !pendingCopy(run) && remainingMs > 0, closed: Boolean(run.closed),
    item: run.item, branch: branchOf(run), targetRoot: run.root, saved: run.saved, ...(run.copy ? { sessionBranch: run.copy } : {}) })
}

async function beginItem(context, run, file, now) {
  if (run.preparation) fail('Yammy 작업 공간 준비를 완료하지 못했습니다. 원인을 해결한 뒤 새 실행을 시작하세요.')
  if (!status(run, now).canStart) fail('Yammy 실행이 마감됐습니다. 새 후보를 시작하지 않습니다.')
  const branch = branchOf(run)
  if (context.remote && run.publish && (await runRemote(context, ['ls-remote', '--heads', context.remote, `refs/heads/${branch}`])).trim()) {
    fail('같은 이름의 원격 후보가 있습니다. 새 실행 tag를 사용하세요.', [branch])
  }
  Object.assign(run, { saved: false, copy: null })
  return enter(context, run, file, now, run.base)
}

// The current candidate's branch and worktree on this device, from `tip`. A run that can still start work
// gets the worktree prepared as ARCH says.
async function enter(context, run, file, now, tip) {
  const workspace = await prepareSessionWorkspace({ targetRoot: context.root, kind: 'self-improve', tag: run.tag, base: tip, branch: branchOf(run), fromHead: true })
  const live = !run.closed && Date.parse(run.deadline) > now()
  Object.assign(run, { root: workspace.root, ...(live ? { preparation: 'preparing' } : {}) })
  await atomicJSON(file, run)
  const prepared = live ? await prepareWorkspace(run.root, undefined, { deadline: Date.parse(run.deadline) }) : { ok: true }
  // Persist only the outcome. Setup diagnostics belong to the caller.
  if (prepared.ok) delete run.preparation
  else run.preparation = 'prepare-failed'
  await atomicJSON(file, run)
  return { ...status(run, now), ...(prepared.steps?.length ? { prepare: prepared } : {}), excludedCount: workspace.excludedCount ?? 0 }
}

// The approval is evidence reported by the coordinator, pinned to the exact reviewed
// commit. The level limits experimentation. It never grants release approval.
function validate(review, limit) {
  const fields = ['title', 'evidence', 'checks', 'author', 'reviewer']
  if (!oid(review?.head) || fields.some((key) => typeof review[key] !== 'string' || !review[key].trim() || review[key].length > 500)) {
    fail('검토 JSON에 head, title, evidence, checks, author, reviewer가 필요합니다.')
  }
  if (review.author.trim() === review.reviewer.trim() || review.verdict !== 'approved' || review.passed !== true) fail('독립 검토 승인과 검사 통과가 필요합니다.')
  if (!YAMMY_LEVELS.includes(review.level) || YAMMY_LEVELS.indexOf(review.level) > YAMMY_LEVELS.indexOf(limit)) fail('이번 Yammy 실행의 변경 범위를 벗어납니다.', [limit])
  return Object.fromEntries([...fields, 'head', 'verdict', 'passed', 'level'].map((key) => [key, review[key]]))
}

async function verifyChanges(root, base, head) {
  if (!oid(base) || !await ancestor(root, base, head)) fail('후보의 기준 커밋이 바뀌었습니다.')
  const files = (await git(root, ['diff', '--no-renames', '--name-only', '-z', base, head])).split('\0').filter(Boolean)
  if (!files.length) fail('저장할 변경이 없습니다.')
  if (files.includes('spec/SETTINGS.md')) fail('Yammy 후보로 프로젝트 설정을 변경할 수 없습니다.')
}

async function saveItem(context, run, file, options, now) {
  if (run.preparation) fail('Yammy 작업 공간 준비를 완료하지 못했습니다. 원인을 해결한 뒤 새 실행을 시작하세요.')
  const item = await vibeSession({ targetRoot: run.root, remote: run.remote ?? undefined })
  if (!item.yammy || item.branch !== branchOf(run) || item.remote !== run.remote || item.workspace.git.commonDir !== context.workspace.git.commonDir) fail('Yammy 작업 공간 또는 원격이 바뀌었습니다.')
  const { root, branch } = item
  if (await dirty(root) || await designOf(item.workspace)) fail('후보의 미완료 작업을 보존합니다. 커밋과 검토를 먼저 마치세요.')
  let head = item.workspace.git.head
  if (run.saved) {
    if (head !== run.saved) fail('저장 뒤 변경된 후보를 다시 올릴 수 없습니다. 새 후보로 검토하세요.')
  } else {
    if (run.closed || !options.file) fail('열린 실행과 --file <review.json>이 필요합니다.')
    const review = validate(await readJSON(options.file), run.level)
    if (review.head !== head) fail('검토 뒤 HEAD가 바뀌었습니다. 새로 검토하세요.')
    await verifyChanges(root, run.base, head)
    const groups = Object.values((await readRuntime(context.runtime)).groups).filter((group) => group.path === root && group.branch === branch)
    const commands = new Set(), agentChecks = []
    for (const group of groups) {
      if (group.runner || group.operation || !group.ready || group.review !== 'all' || !await ancestor(root, group.ready.commit, head)) fail('작업 묶음의 검토와 work finish를 먼저 마치세요.', [group.id])
      for (const command of group.ready.checks) commands.add(command)
      agentChecks.push(...group.ready.agentChecks)
    }
    const info = { branch, base: run.base, ...review, ...(groups.length ? { commands: [...commands], agentChecks: validateAgentAcceptance(agentChecks) } : {}) }
    // A metadata-only child retains the independently reviewed tree and full history.
    const stamp = (await gitInput(root, ['commit-tree', `${head}^{tree}`, '-p', head], `${prefix}${JSON.stringify(info)}\n`)).toString().trim()
    await git(root, ['update-ref', `refs/heads/${branch}`, stamp, head])
    head = run.saved = stamp
    await atomicJSON(file, run)
  }
  const branches = { ...context.branches, sessionPush: run.publish && context.branches.sessionPush }
  run.copy = await publishSessionBranch({ ...item, branches }, { head })
  // Remember the exact local choices across subsequent items and settings changes.
  if (localOnly(run.copy)) (run.localCopies ??= {})[branch] = head
  else if (run.localCopies) delete run.localCopies[branch]
  await atomicJSON(file, run)
  const ok = run.copy.pushed || localOnly(run.copy)
  return { ...status(run, now), ok, ...(!ok ? { nextAction: `vibe yammy save --tag ${run.tag}` } : {}) }
}

// The final commit carries the receipt, so a fresh clone can curate work without
// another device's runtime files. Never treat a local in-progress tip as a candidate.
// `published`: ref → branch of the shared candidates, when the caller has resolved them. Without it they are fetched.
export async function yammyCatalog(context, tag, published) {
  const { root, remote } = context
  const suffix = `yammy/${tag ? tag + '/' : ''}`
  const local = `refs/heads/${suffix}`, tracking = `refs/remotes/${remote}/${suffix}`
  // A failed upload or a deleted remote choice must not be resurrected from a local stamp.
  const shared = Boolean(remote && context.branches.sessionPush)
  if (shared && !published) {
    await runRemote(context, ['fetch', '--quiet', '--no-tags', '--prune', '--no-prune-tags', remote, `+${local}*:${tracking}*`])
  }
  const rows = await git(root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(subject)', local, ...(shared ? published?.keys() ?? [tracking] : [])])
  const candidates = [], runs = new Map()
  for (const row of rows.split('\n').filter(Boolean)) {
    const [ref, commit, subject] = row.split('\0')
    const isLocal = ref.startsWith(local)
    const branch = published?.get(ref) ?? suffix + ref.slice((isLocal ? local : tracking).length)
    if (!yammyBranch(branch)) continue
    if (!subject.startsWith(prefix)) continue
    if (isLocal && remote) {
      const id = branch.split('/')[1]
      if (!runs.has(id)) runs.set(id, await readJSON(runFile(context, id)))
      const run = runs.get(id)
      if (run?.saved === commit && pendingCopy(run)) continue
      // Older runs have only the latest receipt. Never infer local approval from
      // a missing remote branch, which may have been removed deliberately.
      const kept = run?.localCopies?.[branch] === commit || (run?.saved === commit && localOnly(run.copy))
      if (shared && !kept) continue
    }
    let info
    try { info = JSON.parse(subject.slice(prefix.length)) } catch { continue }
    if (info?.branch !== branch || !oid(info.base)) continue
    let review
    try { review = validate(info, 'product') } catch { continue }
    candidates.push({ branch, commit, base: info.base, ...review, remote: isLocal ? null : remote })
  }
  return candidates.sort((a, b) => a.branch.localeCompare(b.branch, 'en', { numeric: true }))
}

// Reconstruct only the selected changes on today's landing tip. A conflict leaves
// no checked-out merge and no partial selection. No draft ancestry enters land.
// picked: the commit each selected candidate became, in order — each takes its own waiting release entry.
async function pick(context, options, choices) {
  const { root, runtime, branches } = context
  const commits = options.commit ?? []
  if (!Array.isArray(commits) || !commits.length || new Set(commits).size !== commits.length) fail('사용자가 고른 후보마다 --commit <전체 SHA>를 한 번씩 지정하세요.')
  if (!branches.land) fail('선택 반영 전에 /gusta config에서 land를 정하세요.')
  const selected = commits.map((id) => {
    const candidate = choices.find((entry) => entry.commit === id)
    if (!candidate) fail('현재 목록에서 선택한 SHA를 확인할 수 없습니다. 변경된 후보는 다시 선택하세요.', [id])
    return candidate
  })
  const base = await baseline(context)
  let head = base
  const checks = [], commands = new Set(), picked = []
  for (const item of selected) {
    const parents = (await git(root, ['show', '-s', '--format=%P', item.commit])).trim()
    if (parents !== item.head || await git(root, ['diff', '--name-only', item.head, item.commit])) fail('검토된 후보와 저장본이 일치하지 않습니다.', [item.branch])
    await verifyChanges(root, item.base, item.head)
    const evidence = JSON.parse((await git(root, ['show', '--format=%s', '-s', item.commit])).slice(prefix.length))
    checks.push(...validateAgentAcceptance(evidence.agentChecks))
    for (const command of evidence.commands ?? []) commands.add(command)
    if (!await ancestor(root, item.base, base)) fail('후보의 기준이 현재 land 이력에 없습니다. 최신 기준에서 다시 검토하세요.')
    const { tree, duplicates } = await mergeTree(root, runtime, head, item.head, { base: item.base })
    if (!tree) fail('선택한 변경이 충돌합니다. 다른 후보를 자동으로 포함하지 않습니다.', [item.branch, ...duplicates])
    if (tree === (await git(root, ['rev-parse', `${head}^{tree}`])).trim()) fail('이미 반영된 후보입니다.', [item.branch])
    head = (await git(root, ['commit-tree', tree, '-p', head, '-m', `yammy: ${item.title}`, '-m', `Selected: ${item.branch} ${item.commit}`])).trim()
    picked.push({ candidate: item.commit, commit: head, title: item.title })
  }
  const agentChecks = validateAgentAcceptance(checks)
  const tag = randomUUID().slice(0, 8)
  const workspace = await prepareSessionWorkspace({ targetRoot: root, kind: 'start', tag, base: head, fromHead: true })
  // Inspect the selected diff before executing anything supplied by the candidate.
  return receipt({ tag, base, head, branch: workspace.branch, targetRoot: workspace.root, selected: commits, picked, land: branches.land,
    agentChecks, verificationCommands: [...commands], deploy: branches.deploy, via: branches.via, push: branches.push, landed: null, deployed: null })
}

// What the catalog does not hold yet: the current candidate, until its reviewed commit is on the remote, and
// the candidates left with a reason. Each maps to the commit it stopped at here, null when it holds nothing
// to keep, undefined when its branch is not on this device (another device left it).
async function unreviewed(context, run) {
  const items = new Map()
  const tip = async (branch, emptyAtBase) => {
    const head = (await git(context.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], [1]))?.trim()
    return !head ? undefined : head === run.base && emptyAtBase ? null : head
  }
  for (const { branch } of run.deferred ?? []) items.set(Number(branch.split('/')[2]), await tip(branch, true))
  // An open run's current candidate goes up even without a commit: the other device starts it from the same base.
  if (!(run.saved && run.copy?.pushed)) items.set(run.item, await tip(branchOf(run), Boolean(run.closed)))
  return items
}

// The remote copy after a step. A push that fails is reported with the step's result and never undoes the
// step. A closed run that left nothing unreviewed has nothing to go on from: its copy is removed instead.
async function publish(context, run, file) {
  if (!context.remote) return { published: { pushed: false, reason: 'no-remote' } }
  if (!copied(context, run)) return { published: { pushed: false, reason: 'push-disabled', remote: context.remote } }
  const items = await unreviewed(context, run)
  if (run.closed && ![...items.values()].some((tip) => tip !== null)) {
    const remoteCopy = await dropRun(context, run)
    if (remoteCopy && !remoteCopy.reason) { delete run.published; await atomicJSON(file, run) }
    return remoteCopy ? { remoteCopy } : {}
  }
  const { state, tree, ...published } = await publishRun(context, run, items)
  if (published.pushed) { run.published = { remote: published.remote, state, tree }; await atomicJSON(file, run) }
  return { published }
}

// A candidate left unreviewed keeps the files it had not committed: they become a commit of their own, so
// the remote copy holds them. A file with a toolkit secret's value is never committed. Returns the worktree
// whose edits could not be kept, or null.
async function keepEdits(run) {
  if (run.saved || !run.root || !(await dirty(run.root).catch(() => false))) return null
  try {
    if ((await leakedFiles(run.root, await heldSecrets(run.root))).length) return run.root
    await git(run.root, ['add', '-A'])
    await git(run.root, ['commit', '-q', '-m', `yammy ${run.tag}/${run.item}: unfinished work`])
    return null
  } catch { return run.root }
}

// The run as the remote has it, on this device: its record, and the current candidate's worktree at the
// commit it stopped at (a reviewed one comes from the catalog). mine: this device's older record of the run.
async function resume(context, mine, theirs, file, now) {
  const { root, remote } = context, { schemaVersion, ...shared } = theirs.record ?? {}
  if (schemaVersion !== 1 || !SESSION_TAG.test(shared.tag ?? '') || !Number.isSafeInteger(shared.item) || !oid(shared.base) || !Number.isFinite(Date.parse(shared.deadline))) fail('원격의 Yammy 실행 기록을 읽을 수 없습니다.', [theirs.state])
  const run = { ...shared, saved: shared.saved ?? false, copy: null, remote, publish: true, source: root,
    ...(mine?.localCopies ? { localCopies: mine.localCopies } : {}), published: { remote, state: theirs.state, tree: theirs.tree } }
  const branch = branchOf(run), ref = `refs/heads/${branch}`
  let tip = theirs.tips[run.item] ?? null
  if (run.saved && tip !== run.saved) {
    const tracking = `refs/remotes/${remote}/${branch}`
    if (!(await fetchBranch(root, remote, ref, tracking)) || await sha(root, tracking) !== run.saved) fail(`원격 ${remote}에 저장된 후보 ${branch}가 없습니다. 저장한 기기에서 vibe yammy save --tag ${run.tag}를 다시 실행하세요.`)
    tip = run.saved
    run.copy = { pushed: true, remote, branch, head: tip }
  }
  if (!tip && run.closed) { await atomicJSON(file, run); return status(run, now) }
  if (!tip) fail(`원격 ${remote}에 ${branch}의 작업이 없습니다. 올린 기기에서 vibe yammy open --tag ${run.tag}를 다시 실행하세요.`)
  if (!(await exists(root, ref))) return enter(context, run, file, now, tip)
  // The branch is already here: it moves forward to the remote's commit, or stays when it holds that and more.
  const local = await sha(root, ref)
  if (mine?.item !== run.item || !mine.root) fail(`이 기기에 ${branch}가 이미 있습니다. 그 브랜치와 worktree를 정리한 뒤 다시 받으세요.`)
  if (local !== tip && !(await ancestor(root, tip, local))) {
    if (!(await ancestor(root, local, tip))) fail(`이 기기와 원격에서 따로 고쳐 갈라진 후보: ${branch}. 한쪽을 정리한 뒤 다시 받으세요.`)
    if (await dirty(mine.root)) fail(`${branch}에 커밋되지 않은 변경이 있어 원격의 새 커밋을 받을 수 없습니다. 커밋하거나 치운 뒤 다시 받으세요.`, [mine.root])
    await git(mine.root, ['merge', '-q', '--ff-only', tip])
  }
  Object.assign(run, { root: mine.root, ...(mine.preparation ? { preparation: mine.preparation } : {}) })
  await atomicJSON(file, run)
  return status(run, now)
}

// open on a device that has the run: when another device went on with it, this one takes that record first.
// Two devices that each went on are not merged and neither record replaces the other.
async function catchUp(context, run, file, now) {
  if (!copied(context, run)) return null
  const theirs = await fetchRun(context, run.tag).catch(() => undefined)
  if (theirs === undefined || (theirs?.state ?? null) === seen(context, run)) return null
  if (!theirs) {
    // Its copy was removed: the run was closed elsewhere with nothing left unreviewed.
    run.closed = true
    delete run.published
    await atomicJSON(file, run)
    return null
  }
  const mine = await recordTree(context.root, run)
  if (mine === theirs.tree) { run.published = { remote: context.remote, state: theirs.state, tree: theirs.tree }; await atomicJSON(file, run); return null }
  if (mine !== run.published?.tree) fail(`이 기기와 다른 기기가 실행 ${run.tag}를 따로 이어 갔습니다. 다른 기기의 기록은 덮어쓰지 않습니다. 이 기기의 작업은 로컬 브랜치 yammy/${run.tag}/*에 남아 있습니다.`)
  return resume(context, run, theirs, file, now)
}

// The experiment journal's remote copy, from any checkout of the project (a candidate's worktree included).
async function journal(context, options) {
  if (!options.file) fail('vibe yammy journal --file <name.jsonl>')
  const file = path.resolve(options.file)
  const published = await syncJournal({ ...context, copy: context.branches.sessionPush }, file)
  return receipt({ ok: published.pushed || localOnly(published) || published.reason === 'no-journal', journal: file, published })
}

export async function vibeYammy(options = {}, { now = Date.now, env = process.env } = {}) {
  const { step, tag } = options
  if (!(['list', 'journal'].includes(step) && tag === undefined) && !SESSION_TAG.test(tag ?? '')) fail('vibe yammy에는 영숫자 2~8자의 --tag가 필요합니다.')
  if (options.hours !== undefined && (step !== 'open' || !SETTINGS['yammy-hours'].accepts(options.hours))) fail('open --hours에 양수 시간을 지정하세요.')
  if (options.level !== undefined && (step !== 'open' || !YAMMY_LEVELS.includes(options.level))) fail(`open --level에 ${YAMMY_LEVELS.join('|')} 중 하나를 지정하세요.`)
  const context = await vibeSession(options)
  if (step === 'list') {
    // Beside the candidates, never among them: the runs another device can go on with, by tag.
    const runs = context.remote && context.branches.sessionPush ? (await remoteRuns(context).catch(() => [])).filter((run) => !tag || run.tag === tag) : []
    return receipt({ candidates: await yammyCatalog(context, tag), ...(runs.length ? { runs: runs.map((run) => ({ ...run, ...(run.closed ? {} : { next: `vibe yammy open --tag ${run.tag}` }) })) } : {}) })
  }
  if (step === 'journal') return journal(context, options)
  if (context.yammy) fail('원래 checkout에서 vibe yammy를 실행하세요.')
  if (await designOf(context.workspace)) fail('이 checkout의 디자인을 마친 뒤 실행하세요.')
  if (step === 'pick') return pick(context, options, await yammyCatalog(context, tag))
  const file = runFile(context, tag)
  const result = await controlTransaction(file, async () => {
    // Every step that changes the run or stops at it ends with the run as the file has it on the remote.
    const sent = async (result) => ({ ...result, ...await publish(context, await readJSON(file), file) })
    const run = await readJSON(file)
    if (!run) {
      const there = context.remote && context.branches.sessionPush ? await remoteRun(context, tag) : null
      if (there && step !== 'open') fail(`실행 ${tag}의 기록이 이 clone에 없고 원격 ${context.remote}에 있습니다. vibe yammy open --tag ${tag}로 받아 이어 가세요.`)
      if (step !== 'open') fail('이 clone에 실행 기록이 없습니다. 새 실행은 open, 저장된 후보는 list를 사용하세요.')
      if (there) {
        const theirs = await fetchRun(context, tag).catch((error) => fail(`원격 ${context.remote}에서 실행 ${tag}를 가져오지 못했습니다.`, [String(error.stderr || error.message).trim().slice(-400)]))
        if (theirs) return sent({ ...await resume(context, null, theirs, file, now), resumed: context.remote })
      }
      const hours = Number(options.hours ?? context.settings.values['yammy-hours'])
      const base = await baseline(context)
      const deadline = new Date(now() + hours * 3600000).toISOString()
      return sent(await beginItem(context, { tag, item: 1, hours, deadline, level: options.level ?? context.settings.values['yammy-level'], base,
        remote: context.remote, publish: context.branches.sessionPush, source: context.root }, file, now))
    }
    if (step === 'status') return status(run, now)
    if (run.source !== context.root || run.remote !== context.remote) fail('처음 실행한 checkout과 원격을 사용하세요.', [run.source])
    if (step === 'open') {
      const resumed = await catchUp(context, run, file, now)
      return sent(resumed ? { ...resumed, resumed: context.remote } : status(await readJSON(file), now))
    }
    if (step === 'close') {
      const uncommitted = await keepEdits(run)
      run.closed = true
      await atomicJSON(file, run)
      return sent({ ...status(run, now), ok: !run.preparation && !pendingCopy(run), deferred: run.deferred ?? [], ...(uncommitted ? { uncommitted } : {}),
        incomplete: Boolean(run.preparation) || pendingCopy(run) || (!run.saved && Boolean(run.root) && (await dirty(run.root) || await sha(run.root, 'HEAD') !== run.base)) })
    }
    if (!['save', 'next'].includes(step)) fail('vibe yammy open|status|next|save|list|pick|close|journal')
    // Another device may have gone on with this run: this one takes its record before it changes anything.
    const there = copied(context, run) ? await remoteRun(context, tag) : undefined
    if (there !== undefined && there !== seen(context, run)) fail(`다른 기기가 실행 ${tag}를 이어 갔거나 마감했습니다. vibe yammy open --tag ${tag}로 받은 뒤 다시 실행하세요.`)
    if (step === 'save') return sent(await saveItem(context, run, file, options, now))
    if (pendingCopy(run)) fail('먼저 직전 후보의 원격 보존을 재시도하세요.')
    if (!run.saved && !options.reason?.trim()) fail('미완료 후보는 --reason에 보류 이유를 남기세요.')
    const uncommitted = await keepEdits(run)
    if (!run.saved) (run.deferred ??= []).push({ branch: branchOf(run), reason: options.reason })
    // A refused next is a stop too (the deadline passed): what the run holds is published and the error says so.
    const started = await beginItem(context, { ...run, item: run.item + 1 }, file, now).catch(async (error) => {
      const { published } = await publish(context, await readJSON(file), file)
      if (published && Array.isArray(error.details)) error.details.push(`remote copy: ${published.pushed ? `pushed to ${published.remote}` : `not pushed (${published.reason})`}`)
      throw error
    })
    return sent({ ...started, ...(uncommitted ? { uncommitted } : {}) })
  })
  // The Chat turn that opened a run locks its composer while the run works.
  if (step === 'open' && !result.closed) await reportYammy(tag, env)
  return result
}
