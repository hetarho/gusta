// The workspace of a further conversation of a room (HYPER-41): a worktree beside the project's folder, on a branch of
// its own. Git keeps the record: whoever knows the conversation finds its branch and folder again. Nothing deletes one.
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { takeFiles } from './hyper-kit.mjs'
import { branchPlan, carrySettings, defaultBranch, readSettings } from './settings.mjs'
import { canonicalDestination, worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'
import { prepareWorkspace } from './workspace-prepare.mjs'

// Below the limit of a call as the project user (`invoke` in src/hyper-users.mjs), so that a slow command is reported.
const PREPARE_MS = 8 * 60 * 1000

const commitOf = async (root, ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null

async function look(root, conversation) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  if (!workspace.git) return null
  const short = conversation.slice(0, 8), branch = `gusta-chat-${short}`
  const place = path.join(worktreeHome(workspace), `chat-${short}`)
  return {
    workspace, branch, place, tip: await commitOf(root, `refs/heads/${branch}`),
    registered: workspace.git.worktrees.some(tree => tree.path === place),
    folder: await realpath(place).catch(error => { if (error.code === 'ENOENT') return null; throw error }),
  }
}

// What is there for the conversation: null, or its `folder`, null when only that is gone. It changes nothing.
export async function findWorkspace(root, conversation) {
  const found = await look(root, conversation)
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

// The workspace of the conversation, made when it is missing: { folder, problem }. `problem`: which of the project's
// `prepare` commands did not finish in a new one. It throws NO_COMMIT without a commit to start at. The server calls it
// as the project user when there is one.
export async function openWorkspace(root, conversation) {
  const found = await look(root, conversation)
  if (found?.registered && found.folder) return { folder: found.folder, problem: null }
  const start = found && (found.tip ?? await landCommit(root, found.workspace.git.worktrees))
  if (!start) throw Object.assign(new Error('The project has no commit.'), { code: 'NO_COMMIT' })
  const place = await canonicalDestination(found.place)
  // Git still lists a folder that is gone. Only then is it forced to take the place again.
  await git(root, ['worktree', 'add', '--quiet', ...(found.registered ? ['--force'] : []), ...(found.tip ? [place, found.branch] : ['-b', found.branch, place, start])])
  // The settings belong to the project (HYPER-41): what is saved in its folder may not be committed.
  await carrySettings(place, root)
  // Only the command and its exit are told: the output can hold a secret.
  const prepared = await prepareWorkspace(place, undefined, { timeoutMs: PREPARE_MS })
  return { folder: place, problem: prepared.steps.find(step => !step.ok)?.error ?? null }
}

// The conversation can have switched the folder to another branch.
const onOwnBranch = async found => Boolean(found?.registered && found.folder && found.tip) &&
  (await git(found.folder, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1]))?.trim() === found.branch

// Moves a workspace whose own work has all landed on to the land branch, so that it gets what was committed there since.
// Answers whether it moved. Nothing else changes it: Git refuses when the branch has work of its own, or when a changed
// file is in the way.
export async function followLand(root, conversation) {
  const found = await look(root, conversation)
  if (!await onOwnBranch(found)) return false
  const commit = await landCommit(root, found.workspace.git.worktrees)
  if (!commit || commit === found.tip) return false
  return await git(found.folder, ['merge', '--quiet', '--ff-only', commit], [1, 128]) !== null
}

// For a workspace that did not move: GUSTA's own files of the land branch, in a commit on its branch (HYPER-46). It
// answers as `takeFiles` in src/hyper-kit.mjs says.
export async function takeKit(root, conversation) {
  const found = await look(root, conversation)
  if (!await onOwnBranch(found)) return false
  const commit = await landCommit(root, found.workspace.git.worktrees)
  return commit ? takeFiles(found.folder, commit) : false
}
