// A commit made without a checkout that reaches a project's own branch (a version bump, planning
// merged into a verified candidate).
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { git } from './workspace.mjs'

const execute = promisify(execFile)

// commit-tree is plumbing and ignores commit.gpgsign: a project whose land requires signed commits
// would refuse every such commit. It is signed (-S, the user's own gpg/ssh setup) when that setting
// is on. A signature that cannot be made — no key, a locked agent, a prompt nobody answers within
// SIGN_TIMEOUT_MS — throws SignError and no commit exists: the caller says what that stops.
const SIGN_TIMEOUT_MS = 60000
export class SignError extends Error {}
const signs = async (root) => (await git(root, ['config', '--type=bool', '--get', 'commit.gpgsign'], [1]))?.trim() === 'true'

export async function commitTree(root, tree, parents, message) {
  const args = [tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message]
  if (!(await signs(root))) return (await git(root, ['commit-tree', ...args])).trim()
  try {
    return (await execute('git', ['-C', root, 'commit-tree', '-S', ...args], { encoding: 'utf8', timeout: SIGN_TIMEOUT_MS })).stdout.trim()
  } catch (error) {
    throw new SignError(`${error.killed ? `signing timed out after ${SIGN_TIMEOUT_MS / 1000}s: ` : ''}${`${error.stderr || error.message}`.trim().slice(-500)}`)
  }
}
