// The conversation chooses findings. Git owns the fixed base, deadline, review receipts
// and selective transfer. Drafts never become participants in the shared landing gate.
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
import { readRuntime } from './work-runtime.mjs'
import { validateAgentAcceptance } from './agent-acceptance.mjs'
import { stateMergeArgs } from './git-merge.mjs'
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
  const workspace = await prepareSessionWorkspace({ targetRoot: context.root, kind: 'self-improve', tag: run.tag, base: run.base, branch, fromHead: true })
  Object.assign(run, { root: workspace.root, saved: false, copy: null, preparation: 'preparing' })
  await atomicJSON(file, run)
  const prepared = await prepareWorkspace(run.root, undefined, { deadline: Date.parse(run.deadline) })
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
async function catalog(context, tag) {
  const { root, remote } = context
  const suffix = `yammy/${tag ? tag + '/' : ''}`
  const local = `refs/heads/${suffix}`, tracking = `refs/remotes/${remote}/${suffix}`
  // A failed upload or a deleted remote choice must not be resurrected from a local stamp.
  const shared = Boolean(remote && context.branches.sessionPush)
  if (shared) {
    await runRemote(context, ['fetch', '--quiet', '--no-tags', '--prune', '--no-prune-tags', remote, `+${local}*:${tracking}*`])
  }
  const rows = await git(root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(subject)', local, ...(shared ? [tracking] : [])])
  const candidates = [], runs = new Map()
  for (const row of rows.split('\n').filter(Boolean)) {
    const [ref, commit, subject] = row.split('\0')
    const isLocal = ref.startsWith(local)
    const branch = suffix + ref.slice((isLocal ? local : tracking).length)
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
async function pick(context, options, choices) {
  const { root, runtime, branches } = context
  const commits = options.commit ?? []
  if (!Array.isArray(commits) || !commits.length || new Set(commits).size !== commits.length) fail('사용자가 고른 후보마다 --commit <전체 SHA>를 한 번씩 지정하세요.')
  if (!branches.land) fail('선택 반영 전에 /gusta preference에서 land를 정하세요.')
  const selected = commits.map((id) => {
    const candidate = choices.find((entry) => entry.commit === id)
    if (!candidate) fail('현재 목록에서 선택한 SHA를 확인할 수 없습니다. 변경된 후보는 다시 선택하세요.', [id])
    return candidate
  })
  const base = await baseline(context)
  let head = base
  const args = await stateMergeArgs(root, runtime)
  const checks = [], commands = new Set()
  for (const item of selected) {
    const parents = (await git(root, ['show', '-s', '--format=%P', item.commit])).trim()
    if (parents !== item.head || await git(root, ['diff', '--name-only', item.head, item.commit])) fail('검토된 후보와 저장본이 일치하지 않습니다.', [item.branch])
    await verifyChanges(root, item.base, item.head)
    const evidence = JSON.parse((await git(root, ['show', '--format=%s', '-s', item.commit])).slice(prefix.length))
    checks.push(...validateAgentAcceptance(evidence.agentChecks))
    for (const command of evidence.commands ?? []) commands.add(command)
    if (!await ancestor(root, item.base, base)) fail('후보의 기준이 현재 land 이력에 없습니다. 최신 기준에서 다시 검토하세요.')
    const merged = await git(root, [...args, 'merge-tree', '--write-tree', `--merge-base=${item.base}`, head, item.head], [1])
    if (merged === null) fail('선택한 변경이 충돌합니다. 다른 후보를 자동으로 포함하지 않습니다.', [item.branch])
    const tree = merged.trim()
    if (tree === (await git(root, ['rev-parse', `${head}^{tree}`])).trim()) fail('이미 반영된 후보입니다.', [item.branch])
    head = (await git(root, ['commit-tree', tree, '-p', head, '-m', `yammy: ${item.title}`, '-m', `Selected: ${item.branch} ${item.commit}`])).trim()
  }
  const agentChecks = validateAgentAcceptance(checks)
  const tag = randomUUID().slice(0, 8)
  const workspace = await prepareSessionWorkspace({ targetRoot: root, kind: 'start', tag, base: head, fromHead: true })
  // Inspect the selected diff before executing anything supplied by the candidate.
  return receipt({ tag, base, head, branch: workspace.branch, targetRoot: workspace.root, selected: commits, land: branches.land,
    agentChecks, verificationCommands: [...commands], deploy: branches.deploy, via: branches.via, push: branches.push, landed: null, deployed: null })
}

export async function vibeYammy(options = {}, { now = Date.now } = {}) {
  const { step, tag } = options
  if (!(step === 'list' && tag === undefined) && !SESSION_TAG.test(tag ?? '')) fail('vibe yammy에는 영숫자 2~8자의 --tag가 필요합니다.')
  if (options.hours !== undefined && (step !== 'open' || !SETTINGS['yammy-hours'].accepts(options.hours))) fail('open --hours에 양수 시간을 지정하세요.')
  const context = await vibeSession(options)
  if (step === 'list') return receipt({ candidates: await catalog(context, tag) })
  if (context.yammy) fail('원래 checkout에서 vibe yammy를 실행하세요.')
  if (await designOf(context.workspace)) fail('이 checkout의 디자인을 마친 뒤 실행하세요.')
  if (step === 'pick') return pick(context, options, await catalog(context, tag))
  const file = runFile(context, tag)
  return controlTransaction(file, async () => {
    const run = await readJSON(file)
    if (!run && step === 'open') {
      const hours = Number(options.hours ?? context.settings.values['yammy-hours'])
      const base = await baseline(context)
      const deadline = new Date(now() + hours * 3600000).toISOString()
      return beginItem(context, { tag, item: 1, hours, deadline, level: context.settings.values['yammy-level'], base,
        remote: context.remote, publish: context.branches.sessionPush, source: context.root }, file, now)
    }
    if (!run) fail('이 clone에 실행 기록이 없습니다. 새 실행은 open, 저장된 후보는 list를 사용하세요.')
    if (step === 'status') return status(run, now)
    if (run.source !== context.root || run.remote !== context.remote) fail('처음 실행한 checkout과 원격을 사용하세요.', [run.source])
    if (step === 'open') return status(run, now)
    if (step === 'save') return saveItem(context, run, file, options, now)
    if (step === 'next') {
      if (pendingCopy(run)) fail('먼저 직전 후보의 원격 보존을 재시도하세요.')
      if (!run.saved && !options.reason?.trim()) fail('미완료 후보는 --reason에 보류 이유를 남기세요.')
      if (!run.saved) (run.deferred ??= []).push({ branch: branchOf(run), reason: options.reason })
      return beginItem(context, { ...run, item: run.item + 1 }, file, now)
    }
    if (step === 'close') {
      run.closed = true
      await atomicJSON(file, run)
      return { ...status(run, now), ok: !run.preparation && !pendingCopy(run), deferred: run.deferred ?? [],
        incomplete: Boolean(run.preparation) || pendingCopy(run) || (!run.saved && (await dirty(run.root) || await sha(run.root, 'HEAD') !== run.base)) }
    }
    fail('vibe yammy open|status|next|save|list|pick|close')
  })
}
