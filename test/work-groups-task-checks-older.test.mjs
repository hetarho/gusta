import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { COMMAND, answers, project, run } from './helpers/task-check-group.mjs'
import { git } from './helpers/work-fixture.mjs'

const noTaskMade = async (group, open) => {
  assert.deepEqual(open, [])
  assert.doesNotMatch(await readFile(path.join(group.path, 'spec/STATE.md'), 'utf8'), /older-failure|^\| T003 /m)
  assert.equal((await git(group.path, 'status', '--porcelain')).stdout, '')
}

test('work with only older failures is submitted, noted with the earlier commit, and leaves no task behind', async (t) => {
  const { group, result, status, open, notes } = await project(t, [['T001', '-', 'one'], ['T002', 'T001', 'two']], { T001: [[run(false, 'adds')]], T002: [[run(false, 'adds')]] },
    { compare: answers.older, tasks: 'T001 T002' })
  assert.deepEqual([result.failures, status.T001.status, status.T002.status], [[], 'integrated', 'integrated'])
  assert.deepEqual(notes, ['T001', 'T002'].map((id) => `${id} failed before the task too, at ${status[id].startCommit.slice(0, 12)}: \`${COMMAND}\` (adds)`))
  await noTaskMade(group, open)
})

test('the real check and the real comparison find an older failure and leave no workspace behind', async (t) => {
  const { setup, group, result, status, open, notes } = await project(t, [['T001', '-', '-']], { T001: [['node -e "process.exit(3)"']] }, { compare: null, tasks: 'T001' })
  assert.deepEqual([result.failures, status.T001.status, notes.length], [[], 'integrated', 1])
  assert.match(notes[0], /^T001 failed before the task too, at \w{12}: `node -e "process\.exit\(3\)"` \(its output names no test\)$/)
  assert.doesNotMatch((await git(setup.root, 'worktree', 'list')).stdout, /task-check-/)
  await noTaskMade(group, open)
})

test('a failure that could not be compared holds the work with its command and cause, and unchecked code is named', async (t) => {
  const { read, status, notes } = await project(t, [['T001', '-', 'one'], ['T002', '-', 'two']], { T001: [[run(false, 'adds')]], T002: [[]] },
    { compare: ({ runs, before }) => ({ before, added: [], older: [], notCompared: runs.map(({ command }) => ({ command, reason: 'no workspace' })) }) })
  assert.deepEqual([status.T001.status, status.T002.status], ['blocked', 'integrated'])
  assert.ok(status.T001.reason.includes(`\`${COMMAND}\` (no workspace)`))
  assert.equal((await read()).filter(({ taskId }) => taskId === 'T001').length, 1)
  assert.deepEqual(notes, [`T001 failed check not compared with the commit before the task: \`${COMMAND}\` (no workspace)`, 'T002 changed files outside spec/ with no task check besides the declared command'])
})
