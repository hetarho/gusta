import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { git } from './helpers/vibe-fixture.mjs'
import { COMMAND, older, project, run } from './helpers/task-check-loop.mjs'

const failed = (...names) => ({ ...run(false), failedNames: names })
const repairs = async (root) => (await git(root, 'ls-tree', '--name-only', 'delivery-next', 'spec/tasks/')).split('\n').map((file) => path.basename(file)).filter((name) => name.includes('older-failure'))

test('the repair task waits behind the open tasks, and a later task that meets its test names it and makes none', async (t) => {
  // T002 runs the same test through another command, after a restart of the loop.
  const { root, jobs, loop, checks } = await project(t, 3, { T001: [{ last: [failed('adds')] }], T002: [{ last: [{ ...failed('adds'), command: 'npm test' }] }], T003: [{}], T004: [{ last: [run(true)] }] }, older)
  const first = await loop({ maxUnits: 1 })
  assert.deepEqual([first.error, await repairs(root), first.priorityTask], [null, ['T004.older-failure.md'], null])
  const second = await loop()
  assert.deepEqual([second.error, jobs.map(({ id }) => id)], [null, ['T001', 'T002', 'T003', 'T004']])
  assert.match((await checks(second)).join('\n'), /^task check T002: .*; already in open repair task T004$/m)
  assert.deepEqual((await readdir(path.join(second.cwd, 'spec/tasks'))).filter((name) => name.endsWith('.md')), [])
})

test('another session finds the open repair task, and a test that no task names gets one of its own', async (t) => {
  const { root, loop, checks, shows } = await project(t, 2, { T001: [{ last: [failed('adds')] }], T002: [{ last: [failed('adds', 'divides')] }] }, older)
  assert.equal((await loop({ tasks: 'T001' })).error, null)
  const other = await loop({ tasks: 'T002', tag: 'gate0002' })
  assert.deepEqual([other.error, await repairs(root)], [null, ['T003.older-failure.md', 'T004.older-failure.md']])
  assert.deepEqual((await shows('delivery-next', 'spec/tasks/T004.older-failure.md')).match(/^- failing: .*$/gm), [`- failing: ${COMMAND} :: divides`])
  assert.match((await checks(other)).join('\n'), /^task check T002: .*; repair task T004 created; already in open repair task T003$/m)
})

test('a failure whose output names no test is found again by its command', async (t) => {
  const { root, loop } = await project(t, 3, { T001: [{ last: [failed()] }], T002: [{ last: [failed()] }], T003: [{ last: [{ ...failed(), command: 'npm test' }] }] }, older)
  assert.equal((await loop({ tasks: 'T001,T002,T003' })).error, null)
  assert.deepEqual(await repairs(root), ['T004.older-failure.md', 'T005.older-failure.md'])
})

test('a repair task that closes with its failure left gets no successor', async (t) => {
  const { root, jobs, loop, checks } = await project(t, 1, { T001: [{ last: [failed('adds')] }], T002: [{ last: [failed('adds')] }] }, older)
  const first = await loop()
  assert.deepEqual([first.error, jobs.map(({ id }) => id), await repairs(root)], [null, ['T001'], ['T002.older-failure.md']])
  const result = await loop()
  assert.deepEqual([result.error, jobs.map(({ id }) => id), await repairs(root)], [null, ['T001', 'T002'], []])
  assert.match((await checks(result)).join('\n'), /^task check T002: .*; T002 was to repair it and closed with it left$/m)
})

test('a task that added a failure and met an older one gets both: its repair turn and one repair task', async (t) => {
  const both = ({ runs, before }) => ({ before, notCompared: [], added: runs.filter(({ failedNames }) => failedNames.includes('mine')).map(({ command }) => ({ command, test: 'mine' })), older: runs.map(({ command }) => ({ command, test: 'adds', commit: before })) })
  const { root, jobs, loop } = await project(t, 2, { T001: [{ last: [failed('mine', 'adds')] }, { last: [failed('adds')] }], T002: [{}] }, both)
  const result = await loop({ tasks: 'T001,T002' })
  assert.deepEqual([result.error, jobs.map(({ id }) => id), await repairs(root)], [null, ['T001', 'T001', 'T002'], ['T003.older-failure.md']])
  assert.match(await readFile(path.join(result.cwd, 'spec/STATE.md'), 'utf8'), /^\| T003 \| .* \| todo \|$/m)
})
