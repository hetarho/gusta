import { createHash } from 'node:crypto'

// The CLI host starts in another process. Match the reviewed policy again
// inside the transaction which grants it the runner record. PIDs, unrelated
// progress, terminal messages and environment secrets do not enter the key.
export function launchKey({ group, commit, settings, project, slots, maxDispatches, permissionMode, workerNote }) {
  const { id, branch, path, createdAt, taskScope, verify, review, reviewPaths, reviewLines, limits, allowTools, push, remote } = group
  const policy = { id, branch, path, createdAt, taskScope, verify, review, reviewPaths, reviewLines, limits, allowTools, push, remote }
  return createHash('sha256').update(JSON.stringify({ policy, commit, settings, project, slots, maxDispatches, permissionMode, workerNote })).digest('hex')
}
