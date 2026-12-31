import assert from 'node:assert/strict'
import test from 'node:test'
import { workBoard } from '../src/work-groups.mjs'
import { workStatus } from '../src/work-status.mjs'
import { COMMAND, project, run } from './helpers/task-check-group.mjs'

test('a worker records its task checks in a log of its attempt, and passing work is submitted with no command', async (t) => {
  const { result, compared, read, status, notes } = await project(t, [['T001', '-', 'one'], ['T002', '-', 'two']], { T001: [['node --version']], T002: [[run(false, 'mine'), run(true)]] })
  assert.deepEqual([result.failures, compared, notes], [[], [], []])
  const [one, two] = await read()
  assert.ok(one.log.includes(one.attempt) && two.log.includes(two.attempt) && one.log !== two.log)
  assert.deepEqual([status.T001.status, status.T002.status], ['integrated', 'integrated'])
})

test('the record of a worker comes from the real vibe check', async (t) => {
  const { compared } = await project(t, [['T001', '-', '-']], { T001: [['node -e "process.exit(3)"'], ['node -e "process.exit(3)"']] })
  assert.deepEqual(compared[0].runs.map(({ command, ok, exitCode }) => [command, ok, exitCode]), [['node -e "process.exit(3)"', false, 3]])
})

test('work with a failure it added goes back to its worker once and is submitted after the repair', async (t) => {
  // One run of the task is allowed, and the repair turn comes on top of it.
  const { group, result, compared, read, status, notes, setup } = await project(t, [['T001', '-', '-']], { T001: [[run(false, 'mine')], [run(true)]] }, { options: { maxTaskRuns: 1 } })
  assert.deepEqual(result.failures, [])
  const [first, second] = await read()
  assert.deepEqual([second.workspace, second.attempt], [first.workspace, first.attempt])
  assert.match(second.finding, /`node --test a\.test\.mjs` \(mine\)/)
  assert.deepEqual(compared.map(({ before, targetRoot }) => [before, targetRoot]), [[status.T001.startCommit, first.workspace]])
  assert.equal(status.T001.status, 'integrated')
  assert.ok(status.T001.reviewHistory.some(({ owner, verdict }) => owner === 'task-check' && verdict === 'changes_requested'))
  assert.deepEqual(notes, [`T001 failure added by the task: \`${COMMAND}\` (mine)`])
  assert.equal((await workBoard({ ...setup, work: group.id })).group.lastRun.taskChecks.length, 1)
})

test('the second correction by a reviewer holds the earlier findings; the first one and the turn of a broken task check do not', async (t) => {
  const { read } = await project(t, [['T001', '-', '-']], { T001: [[run(false, 'mine')], [run(true)], [run(true)], [run(true)]] }, { review: ['fix', 'fix'], options: { maxTaskRuns: 9 } })
  const jobs = await read()
  assert.deepEqual(jobs.map(({ finding, earlier }) => [Boolean(finding), earlier?.length ?? 0]), [[false, 0], [true, 0], [true, 0], [true, 2]])
  assert.equal(jobs[3].earlier[1], 'Earlier repair review 1 | asked: P2 a:1: fix it | outcome: reviewed')
})

test('returned work counts as returned in work status until its worker takes it up', async (t) => {
  const { setup, group, status } = await project(t, [['T001', '-', '-']], { T001: [[run(false, 'mine')]] }, { options: { maxDispatches: 1 } })
  assert.equal(status.T001.status, 'changes_requested')
  const [shown] = (await workStatus({ ...setup, work: group.id })).attempts
  assert.deepEqual([shown.status, shown.review.status], ['changes_requested', 'changes_requested'])
  assert.match(shown.reason, /`node --test a\.test\.mjs` \(mine\)/)
  assert.equal((await workBoard({ ...setup, work: group.id })).summary.blocked, 1)
})

test('a failure that remains blocks the task, and the other tasks go on', async (t) => {
  const { read, status } = await project(t, [['T001', '-', 'one'], ['T002', '-', 'two']], { T001: [[run(false, 'mine')], []], T002: [[run(true)]] })
  assert.equal((await read()).filter(({ taskId }) => taskId === 'T001').length, 2)
  assert.deepEqual([status.T001.status, status.T002.status], ['blocked', 'integrated'])
  assert.match(status.T001.reason, /`node --test a\.test\.mjs` \(mine\)/)
})

test('a failure added by a review fix is compared with the reviewed commit, also after its return', async (t) => {
  const { compared, status } = await project(t, [['T001', '-', '-']], { T001: [[run(true)], [run(false, 'mine')], []] }, { review: ['fix'] })
  const reviewed = status.T001.steps[0].commit
  assert.deepEqual(compared.map(({ before }) => before), [reviewed, reviewed])
  assert.equal(status.T001.status, 'blocked')
})

test('the next task of a lane does not get the repaired failure of the task before it', async (t) => {
  const { read, status } = await project(t, [['T001', '-', 'one'], ['T002', 'T001', 'one']], { T001: [[run(false, 'mine')], [run(true)]], T002: [[run(true)]] })
  const jobs = await read()
  assert.deepEqual(jobs.map(({ taskId, finding }) => [taskId, Boolean(finding)]), [['T001', false], ['T001', true], ['T002', false]])
  assert.equal(new Set(jobs.map(({ attempt }) => attempt)).size, 1)
  const attempt = status.T001 ?? status.T002
  assert.equal(attempt.status, 'integrated')
  assert.ok(attempt.reviewHistory.some(({ owner, tasks }) => owner === 'task-check' && tasks.includes('T001')))
})
