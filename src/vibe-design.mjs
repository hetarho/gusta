import { inspectWorkspace, git } from './workspace.mjs'
import { readInteractive, writeInteractive } from './interactive-state.mjs'
import { SESSION_TAG } from './spec-format.mjs'
import { readVerification } from './vibe-brief.mjs'
import { runVibeCheck } from './vibe-check.mjs'
import { readE2ePolicy, judgeE2e, e2eHint, e2eIssues } from './e2e-policy.mjs'
import { minuteNow } from './vibe.mjs'
import { SkillPackageError } from './errors.mjs'
import { sessionWorkspacePolicy } from './session-workspace.mjs'
import { vibeSession } from './vibe-session.mjs'
import { refuseSecrets } from './secret-guard.mjs'
import { copies, designRef, designsElsewhere, fetchDesigns, flushEnded, followDesign, publishDesign, refuseMoved, restoreDesign } from './vibe-design-remote.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }

// Design mode: a pair session edits code while the user watches the result live. Tests, commits
// and pushes wait until the user ends the design. The open design is this checkout's interactive
// state (its Git directory), so STATE and every other worktree stay untouched. The caller commits.
// Whenever the conversation stops, `save` leaves the edits and the open design on the remote
// (src/vibe-design-remote.mjs), and `start --tag` on another device picks them up there.
export async function vibeDesign(options = {}, deps = {}) {
  const step = options.step ?? 'status'
  if (!['status', 'start', 'save', 'verify', 'end'].includes(step)) fail('vibe design [start|save|verify|end]')
  const workspace = await inspectWorkspace(options)
  if (!workspace.git) fail('디자인 모드에는 Git checkout이 필요합니다.')
  const root = workspace.git.root
  const state = await readInteractive(workspace)
  const design = state.design ?? null
  if (step === 'status') return { schemaVersion: 1, ok: true, design }
  if (step === 'verify') return verifyDesign(options, root, design, deps)
  const keep = (entry) => writeInteractive(workspace, { ...state, design: entry })
  if (step === 'end') {
    if (!design) return { schemaVersion: 1, ok: true, ended: false, design }
    const context = await vibeSession({ ...options, inspection: workspace })
    let published = null
    if (copies(context)) {
      // Nothing about the remote copy keeps a design from ending here, except another device having gone on with it.
      published = await publishDesign(context, design, { ended: true }).then((saved) => saved.published, (error) => ({ pushed: false, reason: 'push-failed', remote: context.remote, error: String(error.stderr || error.message).trim().slice(-400) }))
      if (published.moved && !published.moved.record.ended) refuseMoved(design.tag, published.moved)
      if (published.moved) published = { pushed: false, reason: 'ended-elsewhere', remote: context.remote }
    }
    // An end the remote did not get keeps its snapshot here: the next `vibe design start` tells it.
    if (!['push-failed', 'secret-leak'].includes(published?.reason)) await git(root, ['update-ref', '-d', designRef(design.tag)], [1])
    await keep(undefined)
    return { schemaVersion: 1, ok: true, ended: true, design, ...(published ? { published } : {}) }
  }
  if (step === 'save') {
    if (!design) fail('이 checkout에는 열린 디자인이 없어 저장할 것이 없습니다(시작은 vibe design start --tag <tag>).')
    return { schemaVersion: 1, ok: true, ...(await saveDesign(await vibeSession({ ...options, inspection: workspace }), design, keep)) }
  }
  if (!SESSION_TAG.test(options.tag ?? '')) fail('--tag에는 영숫자 2-8자의 세션 tag가 필요합니다.')
  const scope = options.scope?.replace(/\s+/g, ' ').trim() || null
  // The scope rides in every snapshot's message.
  if (scope) await refuseSecrets(root, scope, '디자인 scope')
  const context = await vibeSession({ ...options, inspection: workspace })
  const protectedBranches = async () => (await sessionWorkspacePolicy({ targetRoot: root, workspace })).protectedBranches
  // The remote is asked once per start; when it does not answer the design goes on with what is here.
  const asked = async (run) => { try { return { value: await run() } } catch (error) { if (error instanceof SkillPackageError) throw error; return { remoteError: String(error.stderr || error.message).trim().slice(-400) } } }
  // A design left open by an earlier conversation resumes with its own since and tag — from the
  // remote's snapshot when another device went on with it meanwhile.
  if (design) {
    const followed = copies(context) ? await asked(async () => followDesign(context, design, { protectedBranches: await protectedBranches() })) : {}
    const resumed = { ...design, scope: scope ?? design.scope }
    if (resumed.scope !== design.scope) await keep(resumed)
    return { schemaVersion: 1, ok: true, resumed: true, design: resumed, ...(followed.value ? { restored: followed.value } : {}), ...(followed.remoteError ? { remoteError: followed.remoteError } : {}) }
  }
  const known = copies(context) ? await asked(async () => { await flushEnded(context); return fetchDesigns(context) }) : {}
  const designs = known.value ?? new Map(), theirs = designs.get(options.tag)
  // The design another device stopped: its branch, its edits and its open state come here.
  if (theirs) {
    if (theirs.record.ended) fail(`디자인 ${options.tag}는 끝난 디자인입니다(${theirs.record.host}, ${theirs.record.at}). 커밋 전 마지막 편집은 ${theirs.commit.slice(0, 12)}의 트리에 있습니다.`)
    const dirty = (await git(root, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean)
    if (dirty.length) fail('커밋하지 않은 변경이 있어 원격의 디자인을 받지 못했습니다. 커밋하거나 치운 뒤 다시 실행하세요.', dirty.slice(0, 50))
    const restored = await restoreDesign(context, theirs, { protectedBranches: await protectedBranches() })
    const entry = { since: theirs.record.since, tag: options.tag, scope: scope ?? theirs.record.scope, published: context.remote }
    await keep(entry)
    return { schemaVersion: 1, ok: true, resumed: true, design: entry, restored }
  }
  const elsewhere = options.new ? [] : await designsElsewhere(context, designs)
  if (elsewhere.length) fail(`다른 기기에서 멈춘 디자인이 원격 ${context.remote}에 있습니다. 이어 가려면 vibe design start --tag <그 tag>, 별개의 새 디자인이면 같은 명령에 --new를 붙이세요.`, elsewhere.map((record) => `${record.tag}  ${record.scope}  (${record.host}, ${record.at})`))
  const opened = await openDesign(workspace, state, { tag: options.tag, scope })
  // The design is open whatever the first save says: a refusal (a secret in an uncommitted file) is its result.
  const saved = await saveDesign({ ...context, branch: opened.switched?.to ?? context.branch }, opened.design, keep).catch((error) => {
    if (!(error instanceof SkillPackageError)) throw error
    return { design: opened.design, published: { pushed: false, reason: 'refused', error: error.message, details: error.details } }
  })
  return { schemaVersion: 1, ok: true, resumed: false, ...opened, design: saved.design, published: saved.published, ...(known.remoteError ? { remoteError: known.remoteError } : {}) }
}

// One save: the snapshot, its push, and what the model does when the remote did not get it.
async function saveDesign(context, design, keep) {
  const { commit, changed, published } = await publishDesign(context, design)
  if (published.moved) refuseMoved(design.tag, published.moved)
  const entry = published.pushed ? { ...design, published: published.remote } : design
  if (entry.published !== design.published) await keep(entry)
  const failed = !published.pushed && !['no-remote', 'push-disabled'].includes(published.reason)
  return { design: entry, commit, changed, published, ...(failed ? { next: '원격에 올리지 못했다 — 이 디자인은 이 기기에만 있다고 사용자에게 알린다. 다음 save가 다시 올린다.' } : {}) }
}

// Opens a design on this checkout. Design edits never sit on land, deploy, plan or the default branch:
// a checkout there moves to design/<tag> first (git switch carries the uncommitted edits along; the dev
// server keeps its path).
async function openDesign(workspace, state, { tag, scope }) {
  const root = workspace.git.root
  const policy = await sessionWorkspacePolicy({ targetRoot: root, workspace })
  let switched = null
  if (policy.reason === 'protected-branch') {
    const branch = `design/${tag}`
    if ((await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], [1]))?.trim()) fail(`${branch} 브랜치가 이미 있습니다. 그 브랜치로 전환해 이어 하거나 다른 tag를 쓰세요.`, [workspace.git.branch])
    await git(root, ['switch', '--quiet', '-c', branch])
    switched = { from: workspace.git.branch, to: branch }
  }
  const entry = { since: minuteNow(), tag, scope: scope ?? '-' }
  await writeInteractive(workspace, { ...state, design: entry })
  return { design: entry, ...(switched ? { switched } : {}) }
}

// Design edits stay uncommitted here. Only their task checks run locally; final commands
// belong to the shared fixed candidate after the design is ended and committed.
// E2E policy: a task command that is E2E is listed under `skipped` with the reason and never
// started — the user is watching, so the verify neither throws nor opens a browser. A design verify
// whose every task command is E2E ran nothing and says so (ok false, reason no-task-checks).
// deps: { verification, e2ePolicy, check } — the outside world, injected in tests.
async function verifyDesign(options, root, design, deps = {}) {
  const verify = await (deps.verification ?? readVerification)(root)
  const policy = await (deps.e2ePolicy ?? readE2ePolicy)(root)
  const judged = (tier, command) => judgeE2e(command, { stage: policy.stage, scripts: policy.scripts, tier })
  // What the shared final gate will do with a deferred command, so nobody expects E2E evidence from it.
  const later = (tier, command) => {
    const [issue] = e2eIssues({ ...policy, checks: [{ tier, command }], includeCompliant: true })
    return issue ? { e2e: issue.runner, hint: issue.message } : {}
  }
  const deferred = [
    ...[...new Set(options.verify ?? verify.batch)].map((command) => ({ tier: 'batch', command, reason: 'shared-integration', ...later('batch', command) })),
    ...verify.ci.map((command) => ({ tier: 'ci', command, reason: 'ci-only', ...later('ci', command) })),
  ]
  const base = { schemaVersion: 1, design, scope: 'local-design', stage: policy.stage, finalVerified: false, tree: null, deferred }
  if (!verify.task.length && !deferred.length) return { ...base, ok: false, results: [], skipped: [], error: 'ARCH와 package.json에서 검증 명령을 찾지 못했습니다. 변경 영향 task 검사를 정하고 전체 검수는 커밋 후 공동 통합으로 제출하세요.' }
  const skipped = [], runnable = []
  for (const command of verify.task) {
    const verdict = judged('task', command)
    if (verdict && verdict.action !== 'run') skipped.push({ tier: 'task', command, reason: 'e2e-policy', rule: verdict.rule, runner: verdict.found.runner, hint: e2eHint(verdict) })
    else runnable.push(command)
  }
  // No task check ran: not a pass. The changed files say what a scoped check has to cover.
  if (!runnable.length) {
    const changed = (await git(root, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).map((line) => line.slice(3))
    return { ...base, ok: false, reason: 'no-task-checks', results: [], skipped, changed: changed.slice(0, 50), changedCount: changed.length, guidance: verify.guidance,
      next: skipped.length
        ? 'ARCH의 task 단계 명령이 모두 E2E라 아무 검사도 돌지 않았다(통과 아님 — E2E는 이 세션에서 실행하지 않는다). 바뀐 파일의 영향 단위 테스트·변경 파일 lint를 vibe check --tier task -- <command>로 한 번 돌리고, 전체 스위트와 E2E는 로컬에서 돌리지 않는다. task 단계에서 E2E를 빼는 개정은 소유자가 /gusta update로 한다.'
        : 'ARCH에 task 단계 명령이 없어 아무 검사도 돌지 않았다(통과 아님). 바뀐 파일의 영향 검사(관련 테스트·변경 파일 lint)를 vibe check --tier task -- <command>로 한 번 돌리고, 전체 스위트는 로컬에서 돌리지 않는다. 반복되면 ARCH 검증 결정에 task 명령을 두는 개정을 제안한다.' }
  }
  const results = []
  for (const command of runnable) {
    const result = await (deps.check ?? runVibeCheck)({ targetRoot: root, tier: 'task', uncommitted: true, timeoutMs: options.timeoutMs, signal: options.signal, env: options.env }, command)
    results.push({ tier: 'task', command, ok: result.ok, cached: result.cached, exitCode: result.exitCode, timedOut: result.timedOut ?? false, stale: result.stale ?? false,
      ms: result.ms ?? 0, failedTests: result.failedTests, tail: result.ok ? [] : result.tail, log: result.log })
  }
  return { ...base, ok: results.every((result) => result.ok), results, skipped, guidance: verify.guidance,
    next: `로컬 task 검사 결과다.${skipped.length ? ` E2E인 task 명령 ${skipped.length}개는 실행하지 않았다(skipped — 통과 아님, E2E는 이 세션에서 실행하지 않는다).` : ''} 디자인을 끝내고 하위 브랜치에 커밋한 뒤 vibe integration finish --tag <session tag>로 제출한다. --verify로 고른 명령은 공동 통합에도 전달한다. 전체 검수와 필요한 agent acceptance·CI는 아직 완료되지 않았다.` }
}
