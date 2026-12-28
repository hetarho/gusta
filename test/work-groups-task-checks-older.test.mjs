import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { COMMAND, answers, project, run } from './helpers/task-check-group.mjs'
import { git } from './helpers/work-fixture.mjs'

test('work with only older failures is submitted, and one repair task in the planning space names them', async (t) => {
  const { group, result, status, repairs, notes } = await project(t, [['T001', '-', 'one'], ['T002', 'T001', 'two']], { T001: [[run(false, 'adds')]], T002: [[run(false, 'adds')]] },
    { compare: answers.older, tasks: 'T001 T002' })
  assert.deepEqual(result.failures, [])
  assert.deepEqual([status.T001.status, status.T002.status, repairs], ['integrated', 'integrated', ['T003.older-failure.md']])
  const text = await readFile(path.join(group.path, 'spec/tasks/T003.older-failure.md'), 'utf8')
  assert.match(text, /^- failing: node --test a\.test\.mjs :: adds$/m)
  assert.ok(text.includes(status.T001.startCommit))
  assert.match(await readFile(path.join(group.path, 'spec/STATE.md'), 'utf8'), /^\| T003 \| .* \| todo \|$/m)
  assert.match(notes[0], /^T001 failed before the task too, .*; repair task T003 created$/)
  assert.match(notes[1], /^T002 failed before the task too, .*; already in open repair task T003$/)
  assert.equal((await git(group.path, 'status', '--porcelain')).stdout, '')
})

test('the real check and the real comparison find an older failure and leave no workspace behind', async (t) => {
  const { setup, result, status, repairs, notes } = await project(t, [['T001', '-', '-']], { T001: [['node -e "process.exit(3)"']] }, { compare: null, tasks: 'T001' })
  assert.deepEqual([result.failures, status.T001.status, repairs], [[], 'integrated', ['T002.older-failure.md']])
  assert.match(notes[0], /`node -e "process\.exit\(3\)"` \(its output names no test\); repair task T002 created$/)
  assert.doesNotMatch((await git(setup.root, 'worktree', 'list')).stdout, /task-check-/)
})

test('a repair task whose worker leaves its failure gets no successor', async (t) => {
  const { result, status, repairs, notes } = await project(t, [['T001', '-', '-']], { T001: [[run(false, 'adds')]], T002: [[run(false, 'adds')]] }, { compare: answers.older })
  assert.deepEqual([result.failures, status.T002.status, repairs], [[], 'integrated', []])
  assert.match(notes[1], /T002 was to repair it and closed with it left$/)
})

test('a failure that could not be compared holds the work with its command and cause, and unchecked code is named', async (t) => {
  const { read, status, notes } = await project(t, [['T001', '-', 'one'], ['T002', '-', 'two']], { T001: [[run(false, 'adds')]], T002: [[]] },
    { compare: ({ runs, before }) => ({ before, added: [], older: [], notCompared: runs.map(({ command }) => ({ command, reason: 'no workspace' })) }) })
  assert.deepEqual([status.T001.status, status.T002.status], ['blocked', 'integrated'])
  assert.ok(status.T001.reason.includes(`\`${COMMAND}\` (no workspace)`))
  assert.equal((await read()).filter(({ taskId }) => taskId === 'T001').length, 1)
  assert.deepEqual(notes, [`T001 failed check not compared with the commit before the task: \`${COMMAND}\` (no workspace)`, 'T002 changed files outside spec/ with no task check besides the declared command'])
})
