import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { project, run } from './helpers/task-check-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'

test('a repair replanned behind another task leaves the failure on record, and holds the merge but not the task', async (t) => {
  const { jobs, loop, shows } = await project(t, 2, { T001: [{ last: [run(false)] }, { outcome: 'blocked' }, { behind: 'T002' }, { last: [run(true)] }], T002: [{ last: [run(true)] }] })
  const first = await loop({ maxUnits: 4 })
  assert.deepEqual([first.error, jobs.map(({ id }) => id)], [null, ['T001', 'T001', 'T001', 'T002']])
  assert.deepEqual([first.integration.held, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [{ reason: 'task-check', task: 'T001' }, null, null])
  const second = await loop()
  assert.deepEqual([second.error, jobs[4]?.id, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [null, 'T001', 'T001 4', 'T002 1'])
  assert.deepEqual((await vibeInbox({ targetRoot: second.cwd, step: 'list' })).inbox.filter(({ refs }) => refs.includes('T001')), [])
})

test('a wait that a run without the task finds over does not release the merge', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'gusta-wait-')), over = path.join(folder, 'over')
  t.after(() => rm(folder, { recursive: true, force: true }))
  const blocker = { dependency: 'a long run', resume: 'read its output', until: `test -f '${over}'` }
  const { jobs, loop, shows } = await project(t, 3, { T001: [{ last: [run(false)] }, { outcome: 'blocked', blocker }, { last: [run(true)] }], T002: [{ last: [run(true)] }], T003: [{ last: [run(true)] }] })
  const first = await loop({ externalWait: false, maxUnits: 2 })
  assert.deepEqual([first.error, jobs.map(({ id }) => id)], [null, ['T001', 'T001']])
  await writeFile(over, '')
  const other = await loop({ tag: 'gate0002', tasks: ['T003'] })
  assert.deepEqual([other.error, jobs[2]?.id, await shows('delivery-next', 'T003.txt')], [null, 'T003', 'T003 1'])
  assert.deepEqual((await vibeInbox({ targetRoot: first.cwd, step: 'list' })).inbox.filter(({ refs }) => refs.includes('T001')).map(({ kind }) => kind), ['suggest'])
  const without = await loop({ tasks: ['T002'] })
  assert.deepEqual([without.error, jobs[3]?.id, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [null, 'T002', null, null])
  const last = await loop({ tasks: ['T001'] })
  assert.deepEqual([last.error, jobs[4]?.id, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [null, 'T001', 'T001 3', 'T002 1'])
})
