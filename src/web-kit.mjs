// Whether a project's GUSTA fits the server's, and its install or update (WEB-46). A project whose GUSTA is missing or
// older is held: its room starts nothing new. The version comes from the project's lock, and no model is called.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { LOCK_FILE, skillRoots } from './constants.mjs'
import { CONTRACT } from './web-contract.mjs'
import { projectAccess } from './host-users.mjs'
import { installSkills, installedAgents, readLock } from './installer.mjs'
import { entriesOf, FROM_FILE, keepFiles, oneLine, OWN_TOPS, pathspecs } from './kit-files.mjs'
import { getPackageInfo } from './package-info.mjs'
import { coordinatorSkill } from './orchestrator.mjs'
import { gitAt } from './project-git.mjs'
import { PROVIDERS, SHARED_CLIENTS } from './providers.mjs'
import { fetchTracking, runRemote } from './session-publish.mjs'
import { branchPlan, readSettings } from './settings.mjs'
import { SEMVER } from './spec-format.mjs'
import { compareVersions } from './toolkit-manifest.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { vibeSession } from './vibe-session.mjs'
import { gitOperation } from './workspace.mjs'

export { oneLine }

/** @typedef {import('./web-contract.mjs').KitState} KitState */
/** @typedef {import('./web-contract.mjs').KitChange} KitChange */

// The version of GUSTA installed in a project, or null without one. Files changed locally do not count. The server calls
// it as the project user when there is one. It throws for a lock that names no version.
export async function installedVersion(root) {
  const { files, packageVersion } = await readLock(root)
  if (!Object.keys(files).length) return null
  if (!SEMVER.test(packageVersion ?? '')) throw new Error('The project\'s GUSTA lock names no version.')
  return packageVersion
}

/** @returns {KitState} */
export function kitState(installed, server) {
  const order = installed === null ? null : compareVersions(installed, server)
  return { state: order === null ? 'missing' : order < 0 ? 'older' : order > 0 ? 'newer' : 'current', installed, server }
}

/** @returns {Promise<KitState>} */
export async function readKit({ root, users, server }) {
  return kitState(await (users ? users.invoke('./web-kit.mjs', 'installedVersion', root) : installedVersion(root)), server)
}

// null: the state could not be read. Such a room is not held, and says what is wrong when it opens.
export const isHeld = kit => kit?.state === 'missing' || kit?.state === 'older'

// Why a held room takes no message, for the owner. The message returns to the input box with it.
export const heldReason = (t, { state, installed, server }) => state === 'missing'
  ? t('GUSTA is not installed in this project. Install it first, then send the message again.',
    '이 프로젝트에 GUSTA가 설치되어 있지 않습니다. 먼저 설치한 뒤 다시 보내세요.')
  : t(`This project's GUSTA ${installed} is older than the server's ${server}. Update it first, then send the message again.`,
    `이 프로젝트의 GUSTA ${installed}이 서버의 ${server}보다 오래되었습니다. 먼저 업데이트한 뒤 다시 보내세요.`)

// Why a conversation takes no message although its room is not held: its folder has no GUSTA for its tool, or an older one.
// `kit`: the state of its workspace. `shared`: it works in the project's folder, whose state the room shows. Why the
// workspace did not get it from the land branch: a run works there (`busy`), `files` of its own stand in the way, a step
// failed (`detail`), or else the land branch has nothing it can take. `bare`: the folder has no GUSTA for the tool at all.
export function unfitReason(t, facts) {
  const { kit, provider, shared, busy, files, detail } = facts
  const install = t(`Install GUSTA for ${provider}, or choose another tool for this conversation. Then send the message again.`,
    `${provider}용 GUSTA를 설치하거나 이 대화의 도구를 바꾼 뒤 다시 보내세요.`)
  if (shared) return `${t(`GUSTA is not installed for ${provider} in this project.`, `이 프로젝트에 ${provider}용 GUSTA가 설치되어 있지 않습니다.`)} ${install}`
  const found = kit?.state === 'older'
    ? t(`The work folder of this conversation has GUSTA ${kit.installed}, which is older than the server's ${kit.server}.`,
      `이 대화의 작업 폴더에 있는 GUSTA ${kit.installed}이 서버의 ${kit.server}보다 오래되었습니다.`)
    : t(`The work folder of this conversation has no GUSTA for ${provider}.`, `이 대화의 작업 폴더에 ${provider}용 GUSTA가 없습니다.`)
  return `${found} ${lacksTool(facts) ? install : unfitStep(t, { busy, files, detail })}`
}

// Whether the project has no GUSTA for the tool: none in the folder and none that came from the land branch. The
// refusal then carries the reason `tool-kit`, and the install for that tool helps (WEB-46).
export const lacksTool = ({ shared, bare, busy, files, detail }) => Boolean(shared || bare && !busy && !files?.length && !detail)

// Tool → whether the project has GUSTA for it: the entry skill in one of the tool's layouts, in the commit of the land
// branch when the project names one that exists, else in its folder. No model is called. Runs as the project user when
// there is one.
export async function toolKits(root, tools) {
  const found = await Promise.all(tools.map(tool => coordinatorSkill(root, tool)))
  const { land } = branchPlan((await readSettings({ root })).values), git = gitAt(root)
  const commit = land ? await git(['rev-parse', '--verify', '--quiet', `refs/heads/${land}^{commit}`]).catch(() => null) : null
  if (!commit) return Object.fromEntries(tools.map((tool, index) => [tool, Boolean(found[index].skill)]))
  const paths = [...new Set(found.flatMap(({ candidates }) => candidates))]
  const there = (await git(['--literal-pathspecs', 'ls-tree', '-z', '--name-only', '--full-tree', commit, '--', ...paths])).split('\0')
  return Object.fromEntries(tools.map((tool, index) => [tool, found[index].candidates.some(file => there.includes(file))]))
}

function unfitStep(t, { busy, files, detail }) {
  if (files?.length) {
    const named = namedFiles(t, files)
    return t(`These GUSTA files were changed there: ${named}. Ask in another conversation of this room to commit them in this work folder or undo the change, and to merge the land branch into the branch of this conversation. Then send the message again.`,
      `작업 폴더에서 바꾼 GUSTA 파일: ${named}. 이 방의 다른 대화에서 이 작업 폴더에 커밋하거나 변경을 되돌리고, land 브랜치를 이 대화의 브랜치에 병합해 달라고 요청하세요. 그런 다음 다시 보내세요.`)
  }
  if (busy) return t('A run works there. Send the message again when it has ended.', '거기서 실행이 작업 중입니다. 끝난 뒤 다시 보내세요.')
  if (detail) return t(`It could not be taken from the land branch: ${detail}`, `land 브랜치에서 가져오지 못했습니다: ${detail}`)
  return t('The land branch has none that this work folder can take. Commit the GUSTA files for it on the land branch, then send the message again.',
    '이 작업 폴더가 land 브랜치에서 가져올 것이 없습니다. 필요한 GUSTA 파일을 land 브랜치에 커밋한 뒤 다시 보내세요.')
}

// The same for an external session, which learns nothing of the tools and the setup (WEB-32).
export const unfitOutside = t => t('GUSTA is not ready in the folder of this conversation. Prepare it from a trusted device, then send the message again.',
  '이 대화의 폴더에 GUSTA가 준비되어 있지 않습니다. 신뢰 기기에서 준비한 뒤 다시 보내세요.')

const remoteTip = async (session, ref) => (await runRemote(session, ['ls-remote', session.remote, ref])).split('\t')[0] || null

// Publishes `commit` on the branch `ref`, whatever the project's push setting says (WEB-46), when the remote branch stands
// at `before`, the commit under it. It never forces, creates no branch there and never throws. It answers {publish, detail?}:
// one of CONTRACT.kitPublishing, with a line of Git for `failed`. Without a new commit `before` is `commit` itself.
async function publishCommit(session, ref, commit, before) {
  if (!session.remote) return { publish: 'off' }
  try {
    const tip = await remoteTip(session, ref)
    if (!tip) return { publish: 'absent' }
    if (tip === commit) return { publish: 'published' }
    // Another commit on one side alone is not this action's to publish or to take in.
    if (tip !== before) return { publish: 'apart' }
    await runRemote(session, ['push', '--quiet', '--no-follow-tags', session.remote, `${commit}:${ref}`]).catch(async error => {
      // The answer of a push can be lost after the remote took it.
      if (await remoteTip(session, ref).catch(() => null) !== commit) throw error
    })
    return { publish: 'published' }
  } catch (error) { return { publish: 'failed', detail: oneLine(error) } }
}

// Before a commit is written on the local land branch, the branch takes what the remote one already carries (WEB-46).
// It moves only forward and never by a merge, and the folder that has it checked out follows. A remote that cannot be
// read or has no such branch and a local branch with commits of its own leave the branch and that folder as they were:
// the update then commits as without a remote, and the answer is null. So do changes in that folder in the way of the
// move, but no commit belongs on the branch then: the answer is {files, detail} with the files of the move that have
// them, also files of the project that are not GUSTA's, and the line of Git. It never throws.
async function followRemote(root, session) {
  const { remote } = session, { land } = session.branches
  if (!remote || !land) return null
  const git = gitAt(root), ref = `refs/heads/${land}`, tracking = `refs/remotes/${remote}/${land}`
  let tip, theirs, holder
  try {
    tip = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    await fetchTracking(args => runRemote(session, args), remote, ref, tracking)
    theirs = await git(['rev-parse', '--verify', '--quiet', `${tracking}^{commit}`])
    if (theirs === tip) return null
    await git(['merge-base', '--is-ancestor', tip, theirs])
    holder = session.workspace.git.worktrees.find(({ branch, prunable }) => branch === land && !prunable)
    if (!holder) await git(['update-ref', ref, theirs, tip])
  } catch { return null }
  if (!holder) return null
  const there = gitAt(holder.path)
  try { await there(['merge', '--quiet', '--ff-only', '--no-overwrite-ignore', theirs]) } catch (error) {
    // Among the files that the move writes: a change, and a file that no commit has, also one that the project ignores.
    const files = await (async () => {
      const moved = (await git(['diff', '--name-only', '-z', '--no-renames', tip, theirs])).split('\0').filter(Boolean)
      const status = await there(['--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored', '--no-renames', '--', ...moved])
      return status.split('\0').filter(Boolean).map(row => row.slice(3)).filter(name => moved.includes(name))
    })().catch(() => [])
    return { files, detail: oneLine(error) }
  }
  return null
}

// Gives the land branch GUSTA's files as the folder's commit has them, in a commit of their own and without a checkout
// (WEB-46). `names`: the files of the folder's commit. It answers
// {land: 'committed', landPublish, landPublishDetail?} as publishCommit says, {land: 'same'} or
// {land: 'refused', landReason?, landFiles?, landDetail?} with `landDetail` a line of Git, and never throws.
async function reachLand(root, { session, commit, names, message, version }) {
  const { land } = session.branches, git = gitAt(root), ref = `refs/heads/${land}`
  const refused = (landReason, landFiles = []) => ({ land: 'refused', landReason, landFiles, landBranch: land })
  let scratch
  try {
    const held = await followRemote(root, session)
    // A commit on the branch as it is would stand apart from the remote one.
    if (held) return { ...held.files.length ? refused('uncommitted', held.files) : { land: 'refused' }, landDetail: held.detail }
    const tip = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => null)
    if (!tip) return refused('no-branch')
    const theirs = await entriesOf(git, tip), ours = await entriesOf(git, commit)

    // A repository of its own over the project's objects: its index and its folder are not the project's.
    scratch = await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-land-'))
    const objects = path.resolve(root, await git(['rev-parse', '--git-path', 'objects']))
    await gitAt(scratch)(['init', '--quiet', '--template=', `--object-format=${await git(['rev-parse', '--show-object-format'])}`])
    const work = gitAt(scratch, objects)
    await work(['read-tree', tip])
    const checkout = list => work(['checkout-index', '--stdin', '-z'], list.filter(name => theirs.has(name)).map(name => `${name}\0`).join(''))
    await checkout([LOCK_FILE])
    const lock = await readLock(scratch)
    if (SEMVER.test(lock.packageVersion ?? '') && compareVersions(lock.packageVersion, version) > 0) return { ...refused('newer'), landVersion: lock.packageVersion }
    // What the land branch's lock names and the folder's commit left behind goes too, for the tools of the folder.
    const { agents } = await readLock(root), folders = skillRoots(agents.includes('shared') ? [...agents, 'codex'] : agents)
    const stale = Object.keys(lock.files).filter(name => !names.includes(name))
    const others = stale.filter(name => !folders.some(folder => name.startsWith(`${folder}/`)))
    if (others.length) return refused('tools', others)
    const all = [...names, ...stale]

    // A file or a link of the owner's where a folder has to be, or anything but a file in the place of one.
    const inWay = all.flatMap(name => name.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'))
      .filter(part => theirs.has(part) && (part !== name || !theirs.get(part).mode.startsWith('100'))))
    if (inWay.length) return refused('changed', [...new Set(inWay)])
    await checkout(all.filter(name => name !== LOCK_FILE))
    // The installer says which files there are not as GUSTA installed them.
    const changed = await installSkills({ targetRoot: scratch, agents, dryRun: true }).then(() => [], error => {
      if (!error.details?.length) throw error
      return error.details.map(detail => detail.split(': ')[0])
    })
    // Nothing claims these there, and the folder's commit has none: they are the owner's.
    changed.push(...all.filter(name => theirs.has(name) && !ours.has(name) && !lock.files[name]))
    if (changed.length) return refused('changed', changed)

    const rows = all.map(name => {
      const entry = ours.get(name)
      return `${entry ? `${entry.mode} ${entry.oid}` : `0 ${'0'.repeat(tip.length)}`}\t${name}\0`
    })
    await work(['update-index', '-z', '--index-info'], rows.join(''))
    const tree = await work(['write-tree'])
    if (tree === await git(['rev-parse', '--verify', `${tip}^{tree}`])) return { land: 'same' }
    const next = await git(['commit-tree', tree, '-p', tip, '-m', message])

    const holder = session.workspace.git.worktrees.find(({ branch, prunable }) => branch === land && !prunable)
    if (!holder) await git(['update-ref', ref, next, tip])
    else {
      // Its files follow. Git refuses a changed file in the way, also one that the project ignores.
      const there = gitAt(holder.path)
      try { await there(['merge', '--quiet', '--ff-only', '--no-overwrite-ignore', next]) } catch (error) {
        const status = await there(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--', ...OWN_TOPS]).catch(() => '')
        const files = status.split('\0').map(row => row.slice(3)).filter(name => all.includes(name))
        if (files.length) return { ...refused('uncommitted', files), landDetail: oneLine(error) }
        throw error
      }
    }
    const { publish, detail } = await publishCommit(session, ref, next, tip)
    return { land: 'committed', landPublish: publish, ...detail && { landPublishDetail: detail } }
  } catch (error) {
    return { land: 'refused', landDetail: oneLine(error) }
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {})
  }
}

// Installs GUSTA in a project's folder and commits the files of the installer alone, on the branch the folder is on. From
// another branch than the land branch, the land branch gets the same files too. Runs as the project user when there is
// one. `layout` is for a project without GUSTA. A project that has it keeps the agents its lock names, and gets `layout`
// beside them with `addLayout` alone (adding a project, WEB-7). It answers
// {commit, publish, publishDetail?, land, ...} with `publish` as publishCommit says and `land` null or as reachLand says,
// or {refused, files?, detail?}. On the land branch
// the folder first moves on to what the remote one carries: when that has the same lock and files, nothing is committed
// and `commit` is that tip. A folder whose GUSTA is newer than `version`, as after such a move, keeps it: nothing is
// installed or committed, and `installed` names its version. After a refusal, and after an error it throws, the folder
// is as before, but for that move. A change in the way of the move is refused as `uncommitted` with nothing moved.
// `broken` alone says that the folder is not as before.
export async function changeKit(root, { version, layout, addLayout = false }) {
  // The package on disk can be another version after an update of the server that waits for its restart.
  if ((await getPackageInfo()).version !== version) return { refused: 'version' }
  const git = gitAt(root), session = await vibeSession({ targetRoot: root }, { unborn: true }), { branch } = session
  if (!branch || await gitOperation(root)) return { refused: 'branch' }
  // Before the plan, which is made on the files the move leaves.
  const held = branch === session.branches.land ? await followRemote(root, session) : null
  if (held) return held.files.length ? { refused: 'uncommitted', files: held.files } : { refused: 'failed', detail: held.detail }
  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => null), ref = `refs/heads/${branch}`
  const published = async commit => {
    const { publish, detail } = await publishCommit(session, ref, commit, head)
    return { publish, ...detail && { publishDetail: detail } }
  }
  const { files, packageVersion } = await readLock(root), first = !Object.keys(files).length
  // The server's version would take the project back (WEB-46: a newer one is not held).
  if (!first && SEMVER.test(packageVersion ?? '') && compareVersions(packageVersion, version) > 0) {
    return { commit: head, ...await published(head), land: null, installed: packageVersion }
  }
  const agents = !layout ? undefined : first ? [layout] : addLayout ? [...new Set([...await installedAgents(root), layout])] : undefined
  const options = { targetRoot: root, agents }

  // A conflict names its file before the first colon.
  const plan = await installSkills({ ...options, dryRun: true }).catch(error => {
    if (!error.details?.length) throw error
    return { conflicts: error.details.map(detail => detail.split(': ')[0]) }
  })
  const own = new Set([LOCK_FILE, ...Object.keys(files), ...plan.conflicts ?? plan.actions.map(({ relativePath }) => relativePath)])
  // Files that were never committed are no change of the owner's: the installer refuses those it did not write.
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames'])
  const uncommitted = status.split('\0').map(row => row.slice(3)).filter(name => own.has(name))
  if (uncommitted.length) return { refused: 'uncommitted', files: uncommitted }
  if (plan.conflicts) return { refused: 'changed', files: plan.conflicts }

  const changes = plan.actions.filter(({ type }) => type !== 'unchanged').map(({ relativePath }) => relativePath)
  const restore = await keepFiles(root, [LOCK_FILE, ...changes])
  const message = first ? `Install GUSTA ${version}` : `Update GUSTA to ${version}`
  let names, staged = false, commit = null
  try {
    await installSkills(options)
    const tracked = new Set((await git(['ls-files', '-z'])).split('\0'))
    names = [LOCK_FILE, ...plan.actions.filter(({ type, relativePath }) => type !== 'remove' || tracked.has(relativePath)).map(({ relativePath }) => relativePath)]
    // A project can ignore these folders. Its other conversations get GUSTA from the commit alone.
    await git(['add', '--force', '--all', ...FROM_FILE], pathspecs(names))
    staged = true
    // The branch has the same lock and files already, as after a move on to a remote that holds this update.
    const differing = head === null || (await git(['--literal-pathspecs', 'diff', '--cached', '--name-only', '-z', '--no-renames', head, '--', ...OWN_TOPS]))
      .split('\0').some(name => names.includes(name))
    if (differing) {
      // --only leaves out what the owner has staged.
      await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '--only', '-m', message, ...FROM_FILE], pathspecs(names))
      commit = await git(['rev-parse', '--verify', 'HEAD'])
    }
  } catch (error) {
    const detail = oneLine(error)
    try {
      // The branch first: when it moved on meanwhile, the files stay as its commits have them.
      if (commit) await git(head ? ['update-ref', ref, head, commit] : ['update-ref', '-d', ref, commit])
      try { if (staged) await git(['reset', '--quiet', ...FROM_FILE], pathspecs(names)) } finally { await restore() }
    } catch (left) { return { refused: 'broken', detail: `${detail} / ${oneLine(left)}` } }
    return { refused: 'failed', detail }
  }
  const { land } = session.branches
  commit ??= head
  return {
    commit, ...await published(commit),
    ...land && land !== branch ? await reachLand(root, { session, commit, names, message, version }) : { land: null },
  }
}

const NAMED_FILES = 3
const namedFiles = (t, files) => files.slice(0, NAMED_FILES).join(', ') +
  (files.length > NAMED_FILES ? t(` and ${files.length - NAMED_FILES} more`, ` 외 ${files.length - NAMED_FILES}개`) : '')

// Why the land branch did not take the files, for the owner, when no line of Git says it.
function landText(t, { landReason, landFiles = [], landBranch, landVersion }, server) {
  const named = namedFiles(t, landFiles)
  return {
    'no-branch': () => t(`There is no local branch ${landBranch}.`, `로컬 브랜치 ${landBranch}가 없습니다.`),
    newer: () => t(`${landBranch} has GUSTA ${landVersion}, which is newer than the server's ${server}.`,
      `${landBranch}의 GUSTA ${landVersion}이 서버의 ${server}보다 새 버전입니다.`),
    changed: () => t(`These files on ${landBranch} are not as GUSTA installed them: ${named}.`,
      `${landBranch}에서 GUSTA가 설치한 내용과 다른 파일: ${named}.`),
    tools: () => t(`${landBranch} has GUSTA for a tool that the project's folder lacks: ${named}.`,
      `${landBranch}에는 프로젝트 폴더에 없는 도구의 GUSTA가 있습니다: ${named}.`),
    uncommitted: () => t(`The folder that has ${landBranch} checked out has changes that are not committed: ${named}.`,
      `${landBranch}를 체크아웃한 폴더에 커밋하지 않은 변경이 있습니다: ${named}.`),
  }[landReason]()
}

// Why nothing was installed or updated, for the owner.
function refusalText(t, { refused, files = [], detail, tool, installed, server }) {
  const named = namedFiles(t, files)
  return {
    'not-held': () => t('The GUSTA of this project needs no install and no update.', '이 프로젝트의 GUSTA는 설치하거나 업데이트할 필요가 없습니다.'),
    working: () => t('A turn or a run works in this room. Try again when it has ended.', '이 방에서 작업이 진행 중입니다. 끝난 뒤 다시 누르세요.'),
    moving: () => t('Nothing was changed. The server is moving to another version. Try again when it has ended.', '아무것도 바꾸지 않았습니다. 서버가 다른 버전으로 옮기는 중입니다. 끝난 뒤 다시 누르세요.'),
    tool: () => t(`Nothing was installed. The tool ${tool} cannot run in this room now.`, `아무것도 설치하지 않았습니다. 도구 ${tool}는 지금 이 방에서 쓸 수 없습니다.`),
    newer: () => t(`Nothing was installed. This project's GUSTA ${installed} is newer than the server's ${server}. Update the server first.`,
      `아무것도 설치하지 않았습니다. 이 프로젝트의 GUSTA ${installed}이 서버의 ${server}보다 새 버전입니다. 먼저 서버를 업데이트하세요.`),
    // Files of GUSTA, or files of the project in the way of the move on to the remote land branch.
    uncommitted: () => t(`Nothing was changed. These files have changes that are not committed: ${named}. Commit or undo them first.`,
      `아무것도 바꾸지 않았습니다. 커밋하지 않은 변경이 있는 파일: ${named}. 먼저 커밋하거나 되돌리세요.`),
    changed: () => t(`Nothing was changed. These files are not as GUSTA installed them: ${named}. Move your changes elsewhere first.`,
      `아무것도 바꾸지 않았습니다. GUSTA가 설치한 내용과 다른 파일: ${named}. 먼저 바꾼 내용을 다른 곳으로 옮기세요.`),
    branch: () => t('Nothing was changed. The project folder is on no branch, or a merge or rebase is not finished there.',
      '아무것도 바꾸지 않았습니다. 프로젝트 폴더가 브랜치 위에 있지 않거나 끝나지 않은 병합·리베이스가 있습니다.'),
    version: () => t('Nothing was changed. The server was updated and has to restart first.', '아무것도 바꾸지 않았습니다. 서버가 업데이트되어 먼저 다시 시작해야 합니다.'),
    failed: () => t(`Nothing was changed. A step failed: ${detail}`, `아무것도 바꾸지 않았습니다. 실패한 단계: ${detail}`),
    broken: () => t(`A step failed, and the project folder could not be put back: ${detail}`, `한 단계가 실패했고 프로젝트 폴더를 되돌리지 못했습니다: ${detail}`),
    // Its process can have ended before it said what it did.
    unknown: () => t(`It did not finish: ${detail}`, `끝내지 못했습니다: ${detail}`),
  }[refused]()
}

// Why adding a project left it without GUSTA (WEB-7), as one line in the owner's UI language.
export async function installRefusal(result) {
  const t = translator(await readUiLanguage())
  return `${t('GUSTA was not installed in this project.', '이 프로젝트에 GUSTA를 설치하지 못했습니다.')} ${refusalText(t, result)}`
}

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const layoutOf = tool => SHARED_CLIENTS[tool] || PROVIDERS[tool]?.layout === 'shared' ? 'shared' : tool

export function create({ env, services, journal, clock = Date.now, deps = {} }) {
  /** @type {Map<string, KitChange>} Project id → the change that runs, or the last one of this server. */
  const changes = new Map()
  // Project id → the press that works, of the owner or of the server itself.
  const working = new Map()
  // Whether the server updates by itself (WEB-46): from `updateOlder` on, which the start of prod alone calls.
  let automatic = false, disposed = false
  // Project id → whether work of its room ended during the server's own try that is under way.
  const trying = new Map()

  async function projectOf(id) {
    const entry = await services.projects.find(id)
    if (!entry) throw refuse(404, 'There is no such room.')
    return entry
  }

  function tell(id, change) {
    changes.set(id, { ...change, at: new Date(clock()).toISOString() })
    journal.append('system', 'kit', { id, ...changes.get(id) })
  }

  // `tool`: the room is not held, and the project gets GUSTA for that tool beside what it has.
  async function run({ id, root }, kit, tool) {
    const { state, installed, server } = kit ?? { state: null, installed: null, server: (await getPackageInfo()).version }
    if (tool !== undefined) {
      const listed = (await services.rooms.model(id)).tools?.find(entry => entry.tool === tool)
      if (!listed?.available) throw refuse(409, refusalText(translator(await readUiLanguage()), { refused: 'tool', tool: String(tool) }), { reason: 'tool', files: [] })
    }
    const change = { action: tool || state === 'missing' ? 'install' : 'update', from: installed, to: server, ...tool && { tool } }
    const users = await (deps.projectAccess ?? projectAccess)({ env })
    // The project has it already: nothing is written, and no commit is named.
    const has = tool && (await (users ? users.invoke('./web-kit.mjs', 'toolKits', root, [tool]) : toolKits(root, [tool])).catch(() => null))?.[tool]
    if (has) return tell(id, { state: 'done', ...change, land: null })
    tell(id, { state: 'running', ...change })
    let result = await (async () => {
      const coordinator = tool ?? (state === 'missing' ? (await services.rooms.model(id).catch(() => null))?.tool : null)
      const options = { version: server, layout: coordinator ? layoutOf(coordinator) : null, ...tool && { addLayout: true } }
      return users ? users.invoke('./web-kit.mjs', 'changeKit', root, options) : changeKit(root, options)
    })().catch(error => ({ refused: 'unknown', detail: oneLine(error) }))
    // The server's version would take the project back, so it has nothing to add there.
    if (tool && result.installed) result = { refused: 'newer', installed: result.installed, server }
    if (!result.refused) {
      const { commit, publish, publishDetail, land, landPublish, landPublishDetail } = result
      // The project had a newer GUSTA after all, and kept it.
      if (result.installed) change.to = result.installed
      const landDetail = result.landReason ? landText(translator(await readUiLanguage()), result, server) : result.landDetail
      return tell(id, {
        state: 'done', ...change, commit, publish, ...publishDetail && { publishDetail },
        land, ...landPublish && { landPublish }, ...landPublishDetail && { landPublishDetail }, ...landDetail && { landDetail },
      })
    }
    const reason = CONTRACT.kitRefusals.includes(result.refused) ? result.refused : 'failed', files = result.files ?? []
    const error = refusalText(translator(await readUiLanguage()), result)
    tell(id, { state: 'failed', ...change, reason, files, error })
    throw refuse(reason === 'failed' ? 424 : 409, error, { reason, files })
  }

  async function press(project, tool) {
    try { await services.rooms.changeKit(project.id, (kit, forTool) => run(project, kit, forTool), tool) } catch (error) {
      const { refused } = error
      throw refused ? refuse(409, refusalText(translator(await readUiLanguage()), { refused }), { reason: refused, files: [] }) : error
    }
    return changes.get(project.id)
  }

  // A press while one works starts nothing and gets its answer.
  function begin(project, tool) {
    if (!working.has(project.id)) working.set(project.id, press(project, tool).finally(() => working.delete(project.id)))
    return working.get(project.id)
  }

  // The project when its GUSTA is older, else null. A press would install a missing one too.
  async function olderOne(id) {
    try {
      const project = await services.projects.find(id)
      return project && (await services.rooms.kit(project.id))?.state === 'older' ? project : null
    } catch { return null /* The room says what is wrong when it opens. */ }
  }

  // The server's own try. A refusal is no error here: the card shows it, and `working` only puts the update off.
  async function update(project) {
    // In one step with the mark, as in `change`.
    if (disposed || services.owner?.moving?.()) return
    await begin(project).catch(error => {
      if (!error.statusCode) process.emitWarning(`The GUSTA of a project was not updated: ${error.code ?? error.name}`)
    })
  }

  // Returns `first`, a try of the project. However much work of the room ended during it, one more follows.
  function attempt(id, first) {
    trying.set(id, false)
    first.then(() => {
      const again = trying.get(id)
      trying.delete(id)
      if (again) workEnded(id)
    })
    return first
  }

  function workEnded(id) {
    if (!automatic || disposed) return
    if (trying.has(id)) trying.set(id, true)
    else attempt(id, olderOne(id).then(project => project && update(project)))
  }

  return {
    /** @returns {Promise<KitChange>} */
    read: async id => changes.get((await projectOf(id)).id) ?? { state: 'idle' },
    /** Installs or updates, and answers when that has ended. A press while one works starts nothing and gets its answer.
     * `tool`: in a room that is not held, GUSTA for that tool is installed beside what the project has.
     * @returns {Promise<KitChange>} */
    async change(id, tool) {
      const project = await projectOf(id)
      const words = translator(await readUiLanguage())
      // From here to the mark in one step: the move is told of every change that began before it (WEB-20).
      if (!working.has(project.id) && services.owner?.moving?.()) throw refuse(409, refusalText(words, { refused: 'moving' }), { reason: 'moving', files: [] })
      return begin(project, tool)
    },
    /** Updates every project whose GUSTA is older, side by side and as the button does. The start of prod calls it once no
     * move is at work. It answers before the updates end: project id → a promise that settles, and never rejects, when the
     * first try of that project has ended, was refused or was put off. Only the projects that are older now are in it.
     * @returns {Promise<Map<string, Promise<void>>>} */
    async updateOlder() {
      const projects = await services.projects.list(), tries = new Map()
      automatic = true
      await Promise.all(projects.map(async ({ id }) => {
        const project = await olderOne(id)
        if (project) tries.set(id, attempt(id, update(project)))
      }))
      return tries
    },
    // The rooms call it after the end of each turn and run: what was put off or failed is tried again.
    workEnded,
    // Whether an install or update works. A move to another version waits for its end.
    changing: () => working.size > 0,
    // A stop of the server would cut the install between two files.
    dispose: async () => {
      disposed = true
      await Promise.allSettled(working.values())
    },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomKit, handler: ({ params }) => service.read(params.id) },
    { ...CONTRACT.routes.changeRoomKit, handler: ({ params, body }) => service.change(params.id, body?.tool) },
  ]
}
