// The work folder of a named piece of work (WEB-41, ARCH-43): a worktree beside the project's folder, on a branch of its
// own. Git keeps the record: whoever knows the name finds its branch and folder again. A conversation's id is such a name.
// `gusta vibe workfolder` gives one without a server. This file deletes none.
import { realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { conversationOfEnv } from './env-names.mjs'
import { SkillPackageError, permitted } from './errors.mjs'
import { oneLine, takeFiles } from './kit-files.mjs'
import { processAlive, readJSON } from './loop-control.mjs'
import { BRANCH } from './push-record.mjs'
import { branchPlan, carrySettings, defaultBranch, readSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { canonicalDestination, inspectRuntime, worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'
import { prepareWorkspace } from './workspace-prepare.mjs'

// Below the limit of a call as the project user (`invoke` in src/host-users.mjs), so that a slow command is reported.
const PREPARE_MS = 8 * 60 * 1000
// How long a failed `git worktree add` looks for the folder that another run is making.
const LOOK_AGAIN_MS = 2000

export const commitOf = async (root, ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null

export const PLACE = 'chat-'
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
// What the folder and the branch carry of a name: the start of a conversation's id, and any other name whole.
export const shortOf = name => UUID.test(name) ? name.slice(0, 8) : name
// How many folders of the name were removed, in the project's Git configuration. The next one gets a branch name that
// none of them had: a remote can still hold an earlier one.
export const roundKey = short => `${BRANCH.slice(0, -1)}.${short}.round`
export const branchOf = (short, round) => `${BRANCH}${short}${round ? `-${round + 1}` : ''}`

export async function lookFolder(root, name) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  if (!workspace.git) return null
  const short = shortOf(name)
  const branch = branchOf(short, Number((await git(root, ['config', '--get', roundKey(short)], [1]))?.trim()) || 0)
  const place = path.join(worktreeHome(workspace), `${PLACE}${short}`)
  return {
    workspace, branch, place, tip: await commitOf(root, `refs/heads/${branch}`),
    registered: workspace.git.worktrees.some(tree => tree.path === place),
    folder: await realpath(place).catch(error => { if (error.code === 'ENOENT') return null; throw error }),
  }
}

// What is there for the name: null, or its `folder`, null when only that is gone. It changes nothing.
export async function findWorkspace(root, name) {
  const found = await lookFolder(root, name)
  return found && (found.registered || found.tip) ? { folder: found.registered ? found.folder : null } : null
}

// Where the work of the project lands, as its own folder says.
async function landCommit(root, worktrees) {
  const { land } = branchPlan((await readSettings({ root })).values)
  for (const branch of [land, await defaultBranch(root, worktrees)].filter(Boolean)) {
    const commit = await commitOf(root, `refs/heads/${branch}`) ?? await commitOf(root, `refs/remotes/origin/${branch}`)
    if (commit) return commit
  }
  return commitOf(root, 'HEAD')
}

// Whether a work folder has a commit to start at.
export async function hasStart(root) {
  const { git: repository } = await inspectWorkspace({ targetRoot: root })
  return Boolean(repository && await landCommit(root, repository.worktrees))
}

// Makes the folder that holds every work folder of the project: a tool may write only below a folder that is there when
// its session starts. It answers the path, or null without Git. The server calls it as the project user when there is one.
export async function workFolderHome(root) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  return workspace.git && path.dirname(await canonicalDestination(path.join(worktreeHome(workspace), PLACE)))
}

// The folder another run made meanwhile, or null. Git writes its branch before its folder.
async function lookAgain(root, name) {
  for (const end = Date.now() + LOOK_AGAIN_MS; ; await new Promise(resolve => setTimeout(resolve, 100))) {
    const { registered, folder } = await lookFolder(root, name)
    if (registered && folder) return folder
    if (Date.now() >= end) return null
  }
}

// The work folder of the name, made when it is missing: { folder, problem, made }. `problem`: which of the project's
// `prepare` commands did not finish in a new one. It throws NO_COMMIT without a commit to start at. The server calls it
// as the project user when there is one.
export async function openWorkspace(root, name) {
  const found = await lookFolder(root, name)
  if (found?.registered && found.folder) return { folder: found.folder, problem: null, made: false }
  const start = found && (found.tip ?? await landCommit(root, found.workspace.git.worktrees))
  if (!start) throw Object.assign(new Error('The project has no commit.'), { code: 'NO_COMMIT' })
  const place = await canonicalDestination(found.place)
  try {
    // Git still lists a folder that is gone. Only then is it forced to take the place again.
    await git(root, ['worktree', 'add', '--quiet', ...(found.registered ? ['--force'] : []), ...(found.tip ? [place, found.branch] : ['-b', found.branch, place, start])])
  } catch (error) {
    const folder = await lookAgain(root, name)
    if (!folder) throw error
    return { folder, problem: null, made: false }
  }
  // The settings belong to the project (WEB-41): what is saved in its folder may not be committed.
  await carrySettings(place, root)
  // Only the command and its exit are told: the output can hold a secret.
  const prepared = await prepareWorkspace(place, undefined, { timeoutMs: PREPARE_MS })
  return { folder: place, problem: prepared.steps.find(step => !step.ok)?.error ?? null, made: true }
}

// The work can have switched the folder to another branch.
export const onOwnBranch = async found => Boolean(found?.registered && found.folder && found.tip) &&
  (await git(found.folder, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1]))?.trim() === found.branch

// Moves a folder whose own work has all landed on to the land branch, so that it gets what was committed there since.
// Answers whether it moved. Nothing else changes it: Git refuses when the branch has work of its own, or when a changed
// file is in the way.
export async function followLand(root, name) {
  const found = await lookFolder(root, name)
  if (!await onOwnBranch(found)) return false
  const commit = await landCommit(root, found.workspace.git.worktrees)
  if (!commit || commit === found.tip) return false
  return await git(found.folder, ['merge', '--quiet', '--ff-only', commit], [1, 128]) !== null
}

// For a folder that did not move: GUSTA's own files of the land branch, in a commit on its branch (WEB-46). It answers
// as `takeFiles` in src/kit-files.mjs says.
export async function takeKit(root, name) {
  const found = await lookFolder(root, name)
  if (!await onOwnBranch(found)) return false
  const commit = await landCommit(root, found.workspace.git.worktrees)
  return commit ? takeFiles(found.folder, commit) : false
}

// Whether a loop or a work group works in the folder. What cannot be read counts as one.
async function runsIn(folder) {
  try {
    const workspace = await inspectWorkspace({ targetRoot: folder })
    const loop = await readJSON(path.join(workspace.git.gitDir, 'gusta-vibe-loop.lock'))
    if (loop && (loop.host !== os.hostname() || processAlive(loop.pid))) return true
    const { currentAttempt, currentGroup } = await inspectRuntime(workspace)
    return Boolean(currentAttempt || currentGroup)
  } catch { return true }
}

const countBeyond = async (cwd, tip, base) => Number(await git(cwd, ['rev-list', '--count', `${base}..${tip}`]))

// Brings a folder that was there what the land branch has since. Answers a line for each thing that could not come.
async function bring(root, name, folder, land, t) {
  if (!await countBeyond(folder, land, 'HEAD')) return []
  if (await runsIn(folder)) return [t('A run works in the work folder, so nothing was brought from the land branch. Run this command again after it ends.',
    '작업 폴더에서 실행이 진행 중이라 land 브랜치의 새 내용을 가져오지 않았습니다. 실행이 끝난 뒤 이 명령을 다시 실행하세요.')]
  if (await followLand(root, name)) return []
  const kit = await takeKit(root, name).catch(error => ({ refused: 'failed', detail: oneLine(error) })), notes = []
  if (kit.refused) {
    const why = kit.files?.length ? kit.files.slice(0, 3).join(', ') + (kit.files.length > 3 ? ', …' : '') : kit.detail
    notes.push(t(`GUSTA's files of the land branch were not brought: ${why}. Commit or undo that change, then run this command again.`,
      `land 브랜치의 GUSTA 파일을 가져오지 못했습니다: ${why}. 그 변경을 커밋하거나 되돌린 뒤 이 명령을 다시 실행하세요.`))
  }
  const behind = await countBeyond(folder, land, 'HEAD')
  if (behind) notes.push(t(`The work folder does not have ${behind} commit(s) of the land branch, because it has work of its own or changed files. To bring them, commit the changes and run there: git merge ${land.slice(0, 12)}`,
    `작업 폴더에 자기 작업이나 바뀐 파일이 있어 land 브랜치의 커밋 ${behind}개를 가져오지 못했습니다. 가져오려면 변경을 커밋한 뒤 그 폴더에서 git merge ${land.slice(0, 12)}를 실행하세요.`))
  return notes
}

// What the project's own folder holds that no work folder gets, as one line, or none. It touches nothing.
async function leftBehind(root, land, t) {
  const changed = (await git(root, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).length
  const commits = await countBeyond(root, 'HEAD', land)
  if (!changed && !commits) return []
  return [t(`The project's folder holds ${changed} changed file(s) and ${commits} commit(s) that are not on the land branch. They are not in the work folder.`,
    `프로젝트 폴더에 바뀐 파일 ${changed}개와 land 브랜치에 없는 커밋 ${commits}개가 있습니다. 작업 폴더에는 들어 있지 않습니다.`)]
}

// `gusta vibe workfolder`: { ok, name, folder, branch, created, project, notes }. Without a commit `folder` is null, and
// `reason` and `message` say so. `name` falls back to the conversation of the environment. `check` comes first: a new folder
// runs the project's `prepare` commands.
export async function vibeWorkFolder({ targetRoot = process.cwd(), name, env = process.env } = {}, { check } = {}) {
  permitted(check)
  const t = translator(await readUiLanguage()), chosen = name ?? conversationOfEnv(env)
  if (chosen === undefined) throw new SkillPackageError(t('Name the piece of work: gusta vibe workfolder --name <name>. No conversation is known here.',
    '작업 이름을 지정하세요: gusta vibe workfolder --name <name>. 이 환경에는 대화 정보가 없습니다.'))
  if (!NAME.test(chosen)) throw new SkillPackageError(t('The name is not valid. Use 1 to 64 letters, digits, - and _, starting with a letter or a digit.',
    '이름이 올바르지 않습니다. 영문자나 숫자로 시작하고 영문자·숫자·-·_만 1~64자로 쓰세요.'))
  // The same project folder from each of its worktrees: its settings and its state count.
  const workspace = await inspectWorkspace({ targetRoot })
  const root = workspace.git?.worktrees.find(tree => !tree.bare)?.path ?? workspace.git?.root ?? workspace.targetRoot
  const answer = { schemaVersion: 1, ok: true, name: chosen, project: root }
  let opened
  try { opened = await openWorkspace(root, chosen) } catch (error) {
    if (error.code !== 'NO_COMMIT') throw new SkillPackageError(t(`The work folder could not be made: ${oneLine(error)}`, `작업 폴더를 만들지 못했습니다: ${oneLine(error)}`))
    return { ...answer, folder: null, branch: null, created: false, reason: 'no-commit', notes: [],
      message: t("This project has no commit yet, so there is no work folder and files are changed in the project's folder.", '이 프로젝트에는 아직 커밋이 없어 작업 폴더가 없으며, 파일은 프로젝트 폴더에서 바꿉니다.') }
  }
  const { folder, problem, made } = opened, notes = []
  if (problem) notes.push(t(`The work folder is ready, but its preparation did not finish. ${problem}`, `작업 폴더는 만들었지만 준비 명령이 끝나지 않았습니다. ${problem}`))
  // The folder stands whatever goes wrong from here.
  try {
    const land = await landCommit(root, workspace.git.worktrees)
    notes.push(...await bring(root, chosen, folder, land, t))
    // A repository without a checkout has no folder of its own to speak of.
    if (await stat(path.join(root, '.git')).then(() => true, () => false)) notes.push(...await leftBehind(root, land, t))
  } catch (error) {
    notes.push(t(`The land branch could not be compared: ${oneLine(error)}. Run this command again.`, `land 브랜치와 비교하지 못했습니다: ${oneLine(error)}. 이 명령을 다시 실행하세요.`))
  }
  const branch = (await git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1]).catch(() => null))?.trim() || null
  return { ...answer, folder, branch, created: made, notes }
}

// What is read without --json: the path alone on standard output, and the notes on standard error.
export const renderWorkFolder = ({ folder, message, notes }) => ({ out: `${folder ?? message}\n`, note: notes.map(line => `${line}\n`).join('') })
