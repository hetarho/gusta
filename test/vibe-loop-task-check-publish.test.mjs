import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { git } from './helpers/vibe-fixture.mjs'
import { mergeIntegration } from '../src/integration-run.mjs'
import { older, project, run } from './helpers/task-check-loop.mjs'

const failed = (...names) => ({ ...run(false), failedNames: names })
const repairs = async (root) => (await git(root, 'ls-tree', '--name-only', 'delivery-next', 'spec/tasks/')).split('\n').map((file) => path.basename(file)).filter((name) => name.includes('older-failure'))

test('the repair task and its STATE row are on a plan branch of its own before the session merges, without the code', async (t) => {
  const atMerge = []
  const { root, loop, shows, checks } = await project(t, 2, { T001: [{ last: [failed('adds')] }] }, older, { plan: 'planning', injected: { merge: async (...args) => {
    atMerge.push([Boolean(await shows('planning', 'spec/tasks/T003.older-failure.md')), await shows('delivery-next', 'T001.txt')])
    return mergeIntegration(...args)
  } } })
  const result = await loop({ tasks: 'T001' })
  assert.deepEqual([result.error, atMerge[0]], [null, [true, null]])
  assert.match(await shows('planning', 'spec/tasks/T003.older-failure.md') ?? '', /^- failing: .* :: adds$/m)
  assert.match(await shows('planning', 'spec/STATE.md'), /^\| T003 \| .* \| todo \|$/m)
  assert.equal(await shows('planning', 'T001.txt'), null)
  assert.deepEqual(await repairs(root), ['T003.older-failure.md'])
  assert.match((await checks(result)).join('\n'), /repair task T003 created$/m)
})

test('a repair task that cannot reach the plan branch is reported and stops nothing', async (t) => {
  const { root, loop, checks } = await project(t, 1, { T001: [{ last: [failed('adds')] }] }, older, { injected: { planPush: async () => { throw new Error('no way\nthere') } } })
  const result = await loop()
  assert.deepEqual([result.error, await repairs(root)], [null, ['T002.older-failure.md']])
  assert.match((await checks(result)).join('\n'), /repair task T002 created \(not on the plan branch: no way there\)$/m)
})

test('a repair task that an open task comes to depend on runs in the same loop', async (t) => {
  const { jobs, loop } = await project(t, 2, { T001: [{ last: [failed('adds')] }], T002: [{ behind: 'T003' }, {}], T003: [{}] }, older)
  assert.equal((await loop()).error, null)
  assert.deepEqual(jobs.map(({ id }) => id), ['T001', 'T002', 'T003', 'T002'])
})
