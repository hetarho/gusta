import path from 'node:path'
import { readJSON } from './loop-control.mjs'
import { SkillPackageError } from './errors.mjs'

export const yammyBranch = (branch) => /^yammy\/[a-zA-Z0-9]{2,8}\/[1-9]\d*$/.test(branch ?? '')

// A worker may be invoked from another checkout. Budget belongs to the adopted
// group's branch, not to the caller or the particular attempt.
export async function yammyDeadline(runtime, branch, now = Date.now) {
  if (!yammyBranch(branch)) return null
  const [, tag, item] = branch.split('/')
  const run = await readJSON(path.join(runtime, 'yammy', `${tag}.json`))
  const end = Date.parse(run?.deadline)
  if (run?.closed || run?.preparation || run?.saved || String(run?.item) !== item || !Number.isFinite(end) || end <= now()) {
    throw new SkillPackageError('활성 Yammy 후보와 남은 시간이 있어야 배정할 수 있습니다.', [branch])
  }
  return end
}
