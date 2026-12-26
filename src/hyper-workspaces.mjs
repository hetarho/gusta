// The workspace of a further conversation of a room (HYPER-41): a worktree beside the project's folder, on a branch of
// its own. Git keeps the record: whoever knows the conversation finds its branch and folder again. `sweepWorkspaces`
// removes the ones whose work has landed (ARCH-33). `removeWorkspace` removes the one the owner named. Nothing else deletes one.
import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { takeFiles } from './hyper-kit.mjs'
import { landedState, worktreeClean } from './landed.mjs'
import { branchPlan, carrySettings, defaultBranch, readSetting, readSettings } from './settings.mjs'
import { canonicalDestination, worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'
import { prepareWorkspace } from './workspace-prepare.mjs'

// Below the limit of a call as the project user (`invoke` in src/hyper-users.mjs), so that a slow command is reported.
const PREPARE_MS = 8 * 60 * 1000

// A conversation without a message for this long between two turns gives up a workspace whose work has landed (HYPER-41).
export const WORKSPACE_QUIET_MS = 60 * 60 * 1000

const commitOf = async (root, ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null

const PLACE = 'chat-', BRANCH = 'gusta-chat-'
// How many workspaces of the conversation were removed, in the project's Git configuration. The next one gets a branch
// name that none of them had: a remote can still hold an earlier one.
const roundKey = short => `${BRANCH.slice(0, -1)}.${short}.round`
const branchOf = (short, round) => `${BRANCH}${short}${round ? `-${round + 1}` : ''}`

async function look(root, conversation) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  if (!workspace.git) return null
  const short = conversation.slice(0, 8)
  const branch = branchOf(short, Number((await git(root, ['config', '--get', roundKey(short)], [1]))?.trim()) || 0)
  const place = path.join(worktreeHome(workspace), `${PLACE}${short}`)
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

// Where the project's work lands: the land `branch` and its `commits` here and on the remote. Work that either holds has
// landed. Without a land setting and a remote default, only a branch checked out outside `home` counts: a branch GUSTA
// made for a piece of work is no proof that work has landed (ARCH-33). No branch: nothing can be said to have landed.
async function landCommits(root, worktrees, home) {
  const { land } = branchPlan((await readSettings({ root })).values)
  const branch = land ?? await defaultBranch(root, worktrees.filter(tree => path.dirname(tree.path) !== home))
  if (!branch) return { branch: null, commits: [] }
  const commits = await Promise.all([`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].map(ref => commitOf(root, ref)))
  return { branch, commits: [...new Set(commits.filter(Boolean))] }
}

const run = promisify(execFile)
const folderBytes = async folder => Number((await run('du', ['-sk', folder])).stdout.split(/\s/)[0]) * 1024

// Removes the workspaces of a room whose work has landed, each with its branch here and, when the remote's copy is at
// the same commit, there (HYPER-41, ARCH-33). The server calls it as the project user when there is one.
// `conversations`: [{ id, busy, at }] of the room. `busy`: a turn or a run works in it, or it waits for an answer.
// `at`: the time of its last message. `remove: false` only lists. `sizes: false` leaves `bytes` null: measuring is slow.
// Answers { removed, freed, kept: [{ conversation, path, bytes, age, commits, dirty, own, why }] }. `freed`: the bytes of
// the removed ones. `age`: milliseconds since the workspace was made. `dirty`: its changed and untracked files.
// `own`: the folder is on the branch made for its conversation.
// `why` it stays: off (SETTINGS prune-branches), unknown (no conversation is known, or Git cannot say), busy, recent,
// ahead (commits not landed), dirty, failed (Git refused the removal). A folder that is not on the conversation's own
// branch, or whose branch is where work lands, is unknown: only the branch GUSTA made goes, and never as its own proof.
// `deps.git(cwd, args)` rejects when Git fails. `deps.now` and `deps.size(folder)` replace the clock and the measuring.
export async function sweepWorkspaces({ root, conversations = [], remove = true, sizes = true }, deps = {}) {
  const run = deps.git ?? git, now = deps.now ?? Date.now, size = deps.size ?? folderBytes
  const workspace = await inspectWorkspace({ targetRoot: root }, run)
  const result = { removed: 0, freed: 0, kept: [] }
  if (!workspace.git) return result
  const home = worktreeHome(workspace), prune = Boolean(await readSetting({ root }, 'prune-branches'))
  const lands = await landCommits(root, workspace.git.worktrees, home)
  const measure = folder => sizes ? size(folder).catch(() => null) : null
  // A turn can work in the folder: reading its state must not hold the lock of its index.
  const status = (cwd, args) => run(cwd, ['--no-optional-locks', ...args])
  for (const tree of workspace.git.worktrees) {
    const short = path.basename(tree.path).slice(PLACE.length)
    // Only what `openWorkspace` made: under the home of GUSTA's worktrees, under its name and on its branch.
    if (path.dirname(tree.path) !== home || !path.basename(tree.path).startsWith(PLACE) || tree.prunable) continue
    const talks = conversations.filter(({ id }) => id.slice(0, 8) === short)
    // The branch `openWorkspace` made last for the conversation, by name: another one there is the owner's.
    const round = Number((await run(root, ['config', '--get', roundKey(short)]).catch(() => ''))?.trim()) || 0
    const named = tree.branch === branchOf(short, round)
    const own = named && tree.branch !== lands.branch ? tree.branch : null
    const states = own ? await Promise.all(lands.commits.map(land => landedState({ cwd: root, branch: `refs/heads/${own}`, land, git: run }))) : []
    const state = states.find(({ state }) => state === 'landed') ?? states.find(({ state }) => state === 'ahead') ?? { state: 'unknown', commits: 0 }
    const clean = await worktreeClean({ cwd: tree.path, git: status })
    let why = !prune ? 'off' : !talks.length ? 'unknown' : talks.some(({ busy }) => busy) ? 'busy'
      : !talks.every(({ at }) => now() - new Date(at).getTime() >= WORKSPACE_QUIET_MS) ? 'recent'
        : state.state !== 'landed' ? state.state : !clean ? 'dirty' : null
    if (!why && remove) {
      const tip = await commitOf(root, `refs/heads/${own}`), bytes = await measure(tree.path)
      try {
        // Not forced: Git refuses when a file was written there meanwhile.
        await run(root, ['worktree', 'remove', tree.path])
        result.removed += 1
        result.freed += bytes ?? 0
        await run(root, ['branch', '-D', own])
        await run(root, ['config', roundKey(short), String(round + 1)])
        // Git deletes the remote's copy only while it is at the commit removed here.
        const remotes = (await run(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes'])).split('\n')
          .filter(ref => ref.split('/').slice(3).join('/') === own).map(ref => ref.split('/')[2])
        for (const remote of remotes) await run(root, ['push', '--quiet', `--force-with-lease=refs/heads/${own}:${tip}`, remote, `:refs/heads/${own}`])
      } catch {
        // Whatever of it is left is found again: the folder by the next sweep, the branch by the next message.
        if (await stat(tree.path).then(() => true, () => false)) why = 'failed'
      }
    }
    if (!why) continue
    const dirty = clean ? 0 : await status(tree.path, ['status', '--porcelain', '--untracked-files=all']).then(text => text.split('\n').filter(Boolean).length, () => null)
    const made = await stat(path.join(tree.path, '.git')).then(({ mtimeMs }) => mtimeMs, () => null)
    result.kept.push({ conversation: talks[0]?.id ?? null, path: tree.path, bytes: await measure(tree.path), age: made === null ? null : Math.max(0, now() - made),
      commits: state.commits, dirty, own: named, why })
  }
  return result
}

// Where this clone keeps the commit GUSTA itself pushed last to a remote's copy of a conversation's branch. A ref: every
// worktree of the clone sees it and it is written in one step.
const pushedRef = (remote, branch) => `refs/gusta/pushed/${remote}/${branch}`

// The flag that makes `git push` print what it did to each ref (`--quiet` would silence it): `recordPush` reads that.
export const PUSH_REPORT = '--porcelain'

// Whether that report says the push made or moved the remote's branch. One that found it already there did neither.
const pushMoved = (report, branch) => String(report ?? '').split('\n').some(line => {
  const [flag, refs] = line.split('\t')
  return [' ', '+', '*'].includes(flag) && refs?.endsWith(`:refs/heads/${branch}`)
})

// Records that code of GUSTA pushed `commit` to `remote` as `branch`, right after that push succeeded. Only for the
// branch of a conversation: `removeWorkspace` takes a remote's copy only at this commit (ARCH-33). A push typed in the
// workspace writes nothing here, so what it sent stays on the remote. `report`: what the push printed with
// `PUSH_REPORT`. A push that changed nothing there records nothing and leaves the earlier record: the commit may be
// one the owner pushed. A record that cannot be written is left out: the remote then keeps the branch.
// `root`: the clone or any worktree of it. `deps.git(cwd, args)` rejects when Git fails.
export async function recordPush({ root, remote, branch, commit, report }, deps = {}) {
  if (!remote || !branch?.startsWith(BRANCH) || !commit || !pushMoved(report, branch)) return false
  return (deps.git ?? git)(root, ['update-ref', pushedRef(remote, branch), commit]).then(() => true, () => false)
}

// Removes the workspace of the conversation with whatever it holds, and its branch here and on the remotes
// (HYPER-41): the owner said yes to the loss of what the room listed. Answers { removed }: false when it has none.
// It throws NOT_OWN and removes nothing when the folder is not on the branch `openWorkspace` made: what is there was
// not listed. It throws when Git refuses to remove the folder, and REMOTE_KEPT with `remote` set when the folder and
// the branch went but that remote kept its copy. A remote's copy goes only while it is at the commit GUSTA itself
// pushed last (`recordPush`), with nothing beyond the branch removed here (ARCH-33): other commits there were not
// listed either. A copy without that record stays, as does one this clone saw move since: by a fetch, or by a push
// typed in the workspace. The records of the branch go with it.
// The server calls it as the project user when there is one. `deps.git(cwd, args)` rejects when Git fails.
export async function removeWorkspace({ root, conversation }, deps = {}) {
  const run = deps.git ?? git
  const found = await look(root, conversation)
  if (!found?.registered) return { removed: false }
  if (found.folder && !await onOwnBranch(found)) throw Object.assign(new Error('The workspace is not on the branch of its conversation.'), { code: 'NOT_OWN' })
  const short = conversation.slice(0, 8)
  await run(root, ['worktree', 'remove', '--force', found.place])
  if (!found.tip) return { removed: true }
  const refs = (await run(root, ['for-each-ref', '--format=%(refname) %(objectname) %(objecttype)', 'refs/remotes', 'refs/gusta/pushed'])).split('\n').filter(Boolean).map(line => line.split(' '))
  const remotes = refs.filter(([ref]) => ref.startsWith('refs/remotes/') && ref.split('/').slice(3).join('/') === found.branch)
  const records = refs.filter(([ref]) => ref.startsWith('refs/gusta/pushed/') && ref.split('/').slice(4).join('/') === found.branch)
  // The commit GUSTA pushed there, while it is still what this clone knows of the remote: null otherwise.
  const seen = remotes.map(([ref, known]) => {
    const remote = ref.split('/')[2], [, commit, type] = records.find(([record]) => record === pushedRef(remote, found.branch)) ?? []
    return [remote, type === 'commit' && commit === known ? commit : null]
  })
  await run(root, ['branch', '-D', found.branch])
  const round = Number((await run(root, ['config', '--get', roundKey(short)]).catch(() => ''))?.trim()) || 0
  await run(root, ['config', roundKey(short), String(round + 1)])
  for (const [ref] of records) await run(root, ['update-ref', '-d', ref]).catch(() => {})
  for (const [remote, commit] of seen) {
    try {
      if (!commit) throw new Error('GUSTA did not push the commit the remote has of the branch.')
      await run(root, ['merge-base', '--is-ancestor', commit, found.tip])
      await run(root, ['push', '--quiet', `--force-with-lease=refs/heads/${found.branch}:${commit}`, remote, `:refs/heads/${found.branch}`])
    } catch (error) { throw Object.assign(new Error(`The remote ${remote} kept the branch.`), { code: 'REMOTE_KEPT', remote, cause: error }) }
  }
  return { removed: true }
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
