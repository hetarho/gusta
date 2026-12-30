// The integration branch every session of a project starts from (SETTINGS `integration`, ARCH-27).
// The shared integration record lists the branches GUSTA created. It is written before the branch
// exists, so a branch of that name the record does not list is somebody's own and is never used.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { git as runGit } from './workspace.mjs'
import { openIntegration } from './integration-gate.mjs'
import { integrationClash } from './settings.mjs'
import { mergeTree } from './git-merge.mjs'
import { commitTree } from './commit-tree.mjs'
import { heldSecrets, leakedCommits } from './secret-guard.mjs'
import { fetchTracking, runRemote } from './session-publish.mjs'
import { sections, tableRows, TASK_ID } from './spec-format.mjs'
import { inboxEntries, requestEntries } from './coord-doc.mjs'
import { cliLine } from './inbox-level.mjs'
import { SkillPackageError } from './errors.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const detail = (error) => String(error?.stderr || error?.message || error).trim().slice(-400)

// Where the branch lives. On the remote it is created and read there. In this clone it is a local
// branch and no call reaches the remote. Both: tip() → sha or null, land() → the commit to create
// it from or null, create(base) → creates it only while it is absent.
function remoteSide({ context, git, remoteGit, sha, name, land }) {
  const { root, remote } = context
  const tracking = (branch) => `refs/remotes/${remote}/${branch}`
  const fetched = async (branch) => {
    const ref = `refs/heads/${branch}`
    if (!(await remoteGit(['ls-remote', '--heads', remote, ref])).trim()) return null
    await fetchTracking(remoteGit, remote, ref, tracking(branch))
    return sha(tracking(branch))
  }
  return {
    tip: () => fetched(name),
    async land() {
      const published = await fetched(land)
      if (published) return published
      // The first branch pushed to an empty remote would become its default branch.
      const local = await sha(`refs/heads/${land}`)
      if (!local || !(await remoteGit(['ls-remote', '--heads', remote])).trim()) return null
      if ((await leakedCommits(root, null, local, await heldSecrets(root), { remote })).length) fail(`${land}의 커밋에 secret 값이 있어 통합 브랜치 ${name}를 원격에 만들지 않았습니다.`)
      return local
    },
    // The empty lease means "only if absent". It can never replace a commit.
    async create(base) {
      await remoteGit(['push', '--quiet', '--no-follow-tags', `--force-with-lease=refs/heads/${name}:`, remote, `${base}:refs/heads/${name}`])
      await git(root, ['update-ref', tracking(name), base])
    },
  }
}

const cloneSide = ({ context, git, sha, name, land }) => ({
  tip: () => sha(`refs/heads/${name}`),
  land: async () => await sha(`refs/heads/${land}`) ?? (context.remote ? sha(`refs/remotes/${context.remote}/${land}`) : null),
  create: (base) => git(context.root, ['update-ref', `refs/heads/${name}`, base, '0'.repeat(base.length)]),
})

// The integration branch of this project, created from land when there is none. context: vibeSession.
// null: the project has none (no land branch). { name, scope, tip, created } otherwise; tip is null
// with a reason when it could not be read or created now, for example while the remote is away.
// Throws for a name that is not GUSTA's to use. create false: an absent branch stays absent.
export async function openIntegrationBranch(context, injected = {}, { create = true } = {}) {
  const { branches, root } = context, { integration: name, land } = branches
  if (!name) return null
  const clash = integrationClash(branches)
  if (clash) fail(`통합 브랜치 ${name}가 ${clash} 브랜치와 같은 이름입니다. spec/SETTINGS.md integration에 다른 브랜치 이름을 정하세요(/gusta config).`, [`integration: ${name}`])
  const git = injected.git ?? runGit, remoteGit = injected.remote ?? ((args) => runRemote(context, args))
  const sha = async (ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null
  const shared = Boolean(context.remote && branches.coordPush && context.settings.values['session-push'] !== false)
  const scope = shared ? 'remote' : 'clone'
  const side = (shared ? remoteSide : cloneSide)({ context, git, remoteGit, sha, name, land })
  const record = (remote) => openIntegration({ ...context, remote }, injected)
  const missing = (reason, error) => ({ name, scope, tip: null, created: false, reason, ...(error ? { error: detail(error) } : {}) })
  try {
    // The tip is read before the record: a branch GUSTA created is listed by then.
    let tip = await side.tip()
    if (!tip && !create) return missing('absent')
    const base = tip ? null : await side.land()
    if (!tip && !base) return missing('land-missing')
    // A branch of this name in this clone alone is somebody's too, unless GUSTA made it before the project shared one.
    let foreign = Boolean(tip)
    if (!tip && shared && await sha(`refs/heads/${name}`)) foreign = !(await (await record(null)).read()).state?.branches?.[name]
    const listed = await (await record(shared ? context.remote : null)).transaction((state, { now }) => {
      if (state.branches?.[name]) return {}
      if (foreign) return { ok: false, reason: 'foreign-branch' }
      state.branches = { ...state.branches, [name]: { land, from: base, at: now } }
      return {}
    })
    if (listed.reason === 'foreign-branch') fail(`${name} 브랜치가 이미 있고 GUSTA가 만든 기록이 없어 통합 브랜치로 쓰지 않습니다. 이 브랜치에는 아무것도 쓰지 않았습니다. spec/SETTINGS.md integration에 다른 브랜치 이름을 정하세요(/gusta config).`, [`integration: ${name}`])
    if (!listed.ok) return missing(listed.reason, listed.error)
    if (tip) return { name, scope, tip, created: false }
    try { await side.create(base) } catch (error) {
      // Another session created it first: its branch is the one.
      tip = await side.tip()
      return tip ? { name, scope, tip, created: false } : missing('not-created', error)
    }
    return { name, scope, tip: base, created: true }
  } catch (error) {
    if (error instanceof SkillPackageError) throw error
    return missing('unavailable', error)
  }
}

// The commit a session starts from: the integration tip with what the checkout has committed beyond
// it. When the two conflict, the checkout's own commit, and conflicts names the files.
export async function startCommit(context, tip, head, injected = {}) {
  const { root, runtime } = context, git = injected.git ?? runGit
  const holds = async (commit, other) => (await git(root, ['merge-base', '--is-ancestor', other, commit], [1])) !== null
  if (await holds(head, tip)) return { start: head }
  if (await holds(tip, head)) return { start: tip }
  try {
    const { tree, conflicts } = await mergeTree(root, runtime, tip, head)
    if (!tree) return { start: head, conflicts }
    return { start: await commitTree(root, tree, [tip, head], `Merge the opening checkout into a session from ${context.branches.integration}`) }
  } catch (error) { return { start: head, conflicts: [], error: detail(error) } }
}

// Sessions that work beside the integration branch until the owner picks their result.
export const OUTSIDE_KINDS = ['self-improve', 'self-improve-remote']
// Why this checkout's work is no part of the integration branch, or null. A project branch is nobody's
// session, and a Yammy candidate or an improvement pull request stays outside until the owner picks it.
export async function outsideIntegration({ workspace, branches, branch, yammy }) {
  if (!branches.integration) return 'no-integration-branch'
  if (!branch || [branches.land, branches.landTarget, branches.integration, branches.deploy, branches.plan, branches.coord, `${branches.coord}-integration`].includes(branch)) return 'not-a-session-branch'
  const kind = await readFile(path.join(workspace.git.gitDir, 'gusta-session.json'), 'utf8').then((text) => JSON.parse(text).kind, () => null)
  return yammy || OUTSIDE_KINDS.includes(kind) ? 'outside-until-picked' : null
}

// How a review that asked for a change is written down: its repair task's file name, and the owner's
// inbox line once the repair rounds are used up. unfinishedWork reads both, so a restarted run, another
// device and a session outside a loop see the same hold.
export const reviewRepair = (task) => `review-${task.toLowerCase()}`
// The literals the inbox lines below are found by. They stand in a line written in any language, and a translation
// keeps a literal (ARCH-35). The English words beside each are those of lines saved before.
export const reviewRemains = (task) => `review-findings@${task}`
const REVIEW_REMAINS = /review-findings@T\d{3,}|review findings remain after/
// A review without a verdict (ARCH-55). The task is the original one: its line names a fix task under review beside it.
export const reviewMissing = (task) => `review-missing@${task}`
const REVIEW_MISSING = /review-missing@(T\d{3,})/
// The original task whose missing verdict the line `text` holds the merge for, or null.
export const missingReview = (text) => text.match(REVIEW_MISSING)?.[1] ?? null
// The owner's line about a review without a verdict (ARCH-55), found by its literal whichever way the owner answered it.
// inbox: vibeInbox. view() → the coordination as this clone has it. lang() → cfg.lang.
export function reviewLines({ root, tag, inbox, view, lang }) {
  const call = (step, options) => inbox({ targetRoot: root, tag, step, ...options })
  const all = async () => {
    const { doc, error } = await view()
    // An unread inbox shows no line, and that must never pass for one the owner released.
    if (error) throw new SkillPackageError('조정 브랜치를 읽지 못했습니다.', [String(error.message ?? error)])
    const ours = (entry) => entry.kind === 'parked' && missingReview(entry.line)
    return [...inboxEntries(doc.inbox ?? []).filter(ours).map((entry) => ({ origin: ours(entry), entry })),
      ...requestEntries(doc.requests ?? []).filter(({ entry }) => ours(entry)).map(({ entry, answer, answerId }) => ({ origin: ours(entry), entry, answer, answerId }))]
  }
  const about = async (origin) => (await all()).filter((line) => line.origin === origin)
  return {
    all,
    // One line per original task: an open one stays as it is. tries: [{ reason, route }], none when the host vanished.
    async add(task, { origin, tries = [] }) {
      if ((await about(origin)).length) return
      const each = (none) => tries.map(({ reason, route }) => `${route ? `${route}: ` : ''}${reason}`).join('; ') || none, fix = task !== origin
      const text = [`${fix ? `${task}, which fixes what a review of ${origin} found,` : task} has no review verdict (${each('the host ended during the review')}). Nothing of session ${tag} merges until a review gives one [${reviewMissing(origin)}]. Recommended: review it again with vibe loop --tag ${tag} --review all. Otherwise read the commits yourself and resolve this line: the work then merges without a review.`,
        `${fix ? `${origin}의 리뷰 지적을 고친 ${task}` : task}의 리뷰가 판정을 내지 못했다(${each('리뷰 중에 호스트가 끝났다')}). 판정이 나올 때까지 세션 ${tag}의 작업이 합쳐지지 않는다 [${reviewMissing(origin)}]. 추천: vibe loop --tag ${tag} --review all로 다시 리뷰한다. 아니면 커밋을 직접 읽고 이 줄을 해소한다. 그러면 리뷰 없이 합쳐진다.`]
      await call('add', { kind: 'parked', ref: [...new Set([origin, task])], ...cliLine('reviewMissing', await lang(), text) })
    },
    // Also a line that waits as a request: its answer is taken back, and what else that answer settled is answered again.
    async settle(origin, log) {
      const lines = await about(origin)
      for (const { entry, answer, answerId } of lines) {
        if (!answerId) continue
        const { restored } = await call('undo', { answer: answerId }), others = restored.map(({ id }) => id).filter((id) => id !== entry.id)
        if (others.length) await call(answer, { id: others })
      }
      if (lines.length) await call('resolve', { id: lines.map(({ entry }) => entry.id), log })
    },
  }
}
// How a check failure a task added is written down once the session gives the task's claim back (ARCH-41).
// The commit is the one of its session that holds the failure, so the line holds only a branch that carries it.
export const checkRemains = (commit) => `task-check@${commit}`
const CHECK_REMAINS = /(?:task-check@|a task check it broke still fails at )([0-9a-f]{40,64})/
// The session that such a line holds back.
export const mergeHold = (tag) => `merge-hold@${tag}`
// The commit that the line `text` holds against session `tag`, or null.
export const heldCommit = (text, tag) => new RegExp(`merge-hold@${tag}(?![0-9A-Za-z])|Nothing of session ${tag} merges`).test(text) ? text.match(CHECK_REMAINS)?.[1] ?? null : null
// The file of a repair task: its ID and the task that was reviewed, in small letters.
export const REPAIR_FILE = /^(T\d+)\.review-(t\d+)\.md$/

// What on this branch is not finished, or null: a task the session is doing, a check failure on record
// of a task it gave back, an open repair of a review, a review without a verdict or findings without a repair. What the tip or land already
// holds is not this session's to hold back: a final gate lands a run that ended with an open repair, and
// every other session takes that in. Planning alone publishes a repair without the work it repairs, so the reviewed task has to
// be archived there.
// parked: the owner's open inbox entries ({ kind, refs, line }).
export async function unfinishedWork(root, { head, tip, land = null, tag, parked = [] }, injected = {}) {
  const git = injected.git ?? runGit
  const files = async (commit, folder) => (await git(root, ['ls-tree', '--name-only', '-z', commit, `${folder}/`])).split('\0').filter(Boolean).map((file) => path.posix.basename(file))
  const rows = tableRows(sections(await git(root, ['show', `${head}:spec/STATE.md`], [128]) ?? '').get('tasks') ?? [])
  const doing = rows.find(([id, ...cells]) => TASK_ID.test(id ?? '') && cells.some((cell) => /^doing@/.test(cell) && cell.split('.')[1] === tag))
  if (doing) return { reason: 'task-open', task: doing[0] }
  // Exit 128: the commit of another device's session, which this clone never got.
  const holds = async (commit, other) => (await git(root, ['merge-base', '--is-ancestor', other, commit], [1, 128])) !== null
  for (const { kind, line, refs } of parked) {
    const broken = kind !== 'decided' ? line.match(CHECK_REMAINS)?.[1] : null
    if (broken && await holds(head, broken) && !await holds(tip, broken) && !(land && await holds(land, broken))) return { reason: 'task-check', task: refs.find((id) => TASK_ID.test(id)) }
  }
  const has = (names, id) => names.some((name) => name.startsWith(`${id}.`))
  const [own, ...shared] = await Promise.all([head, tip, land].filter(Boolean).map(async (commit) => ({ open: await files(commit, 'spec/tasks'), done: await files(commit, 'spec/tasks/done') })))
  const repair = own.open.map((name) => name.match(REPAIR_FILE)).find((match) => {
    if (!match) return false
    const [name, , origin] = match, reviewed = origin.toUpperCase()
    return !shared.some(({ open, done }) => open.includes(name) && (has(done, reviewed) || !has(own.done, reviewed)))
  })
  if (repair) return { reason: 'review-repair', task: repair[1] }
  // The task of such a line that is done here and not yet in what others share.
  const named = (literal) => parked.filter(({ kind, line }) => kind === 'parked' && literal.test(line)).flatMap(({ refs }) => refs).find((id) => has(own.done, id) && !shared.some(({ done }) => has(done, id)))
  const unread = named(REVIEW_MISSING)
  if (unread) return { reason: 'review-missing', task: unread }
  const reviewed = named(REVIEW_REMAINS)
  return reviewed ? { reason: 'review-findings', task: reviewed } : null
}

export const MERGE_ATTEMPTS = 5
// Merge this session's branch into the integration branch. Every attempt takes the others' work in
// first, so the merge is a plain push of HEAD that the branch accepts only when HEAD holds all of it.
//   takeIn() → syncLand's result: { ok, taken, integration, ... }
//   hold({ head, tip, land }) → why the work waits, or null. land: the commit takeIn took in, or null
//   check(commit) → spec errors of a commit
//   advance(name, commit) → advanceBranch's answer, for a branch of this clone
// Returns { ok: true, branch, scope, merged, took } or { ok: false, reason, took, ... }. It throws only
// for what a caller cannot wait out.
export async function mergeSession(context, { takeIn, hold = async () => null, check, advance }, injected = {}) {
  const { root } = context, name = context.branches.integration, git = injected.git ?? runGit
  const outside = await outsideIntegration(context)
  if (outside) return { ok: outside === 'no-integration-branch', reason: outside, merged: null, took: [] }
  const remoteGit = injected.remote ?? ((args) => runRemote(context, args)), took = []
  const refused = (reason, extra = {}) => ({ ok: false, reason, branch: name, merged: null, took, ...extra })
  for (let attempt = 1; ; attempt++) {
    const taken = await takeIn()
    took.push(...taken.taken ?? [])
    if (!taken.ok) return refused(taken.reason, { from: taken.land, behind: taken.behind, ...(taken.conflicts ? { conflicts: taken.conflicts } : {}) })
    const { tip, scope, reason, error } = taken.integration ?? { reason: taken.reason ?? 'unavailable' }
    if (!tip) return refused(reason, error ? { error } : {})
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    const merged = (extra = {}) => ({ ok: true, branch: name, scope, merged: head, took, attempts: attempt, ...extra })
    if (head === tip) return merged({ unchanged: true })
    const land = taken.land ? (await git(root, ['rev-parse', '--verify', '--quiet', `${taken.land}^{commit}`], [1, 128]))?.trim() || null : null
    const held = await hold({ head, tip, land })
    if (held) return refused('held', { held })
    const errors = await check(head)
    if (errors.length) {
      // What the branch already has is not this session's doing, as in the check of a task's close.
      const known = new Set(await check(tip)), own = errors.filter((entry) => !known.has(entry))
      if (own.length) return refused('spec', { errors: own })
    }
    try {
      if (scope === 'remote') {
        if ((await leakedCommits(root, null, head, await (injected.secrets ?? heldSecrets)(root), { remote: context.remote })).length) return refused('secret-leak')
        await remoteGit(['push', '--quiet', '--no-follow-tags', context.remote, `${head}:refs/heads/${name}`])
        await git(root, ['update-ref', `refs/remotes/${context.remote}/${name}`, head])
      } else {
        const moved = await advance(name, head)
        if (!['ff', 'current'].includes(moved)) throw new Error(moved === 'dirty' ? `the checkout of ${name} has uncommitted changes` : moved)
      }
      return merged()
    } catch (error) {
      // Only a tip that moved is a lost race. An answer that never came can still have merged.
      const now = await openIntegrationBranch(context, injected, { create: false })
      if (now.tip && (await git(root, ['merge-base', '--is-ancestor', head, now.tip], [1])) !== null) return merged()
      if (!now.tip || now.tip === tip) return refused('push-failed', { error: detail(error) })
      if (attempt === MERGE_ATTEMPTS) return refused('outpaced', { attempts: attempt })
    }
  }
}
