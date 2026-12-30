// The record of what GUSTA itself pushed to the branch of a conversation (ARCH-33). Every push of the core writes it, so it
// loads nothing but Git.
import { git } from './workspace.mjs'

// How the branch of a work folder begins (`src/work-folder.mjs`).
export const BRANCH = 'gusta-chat-'

// Where this clone keeps the commit GUSTA itself pushed last to a remote's copy of a conversation's branch. A ref: every
// worktree of the clone sees it and it is written in one step.
export const pushedRef = (remote, branch) => `refs/gusta/pushed/${remote}/${branch}`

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
