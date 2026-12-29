import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { COMMAND, project, run } from './helpers/task-check-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { recoveryText } from '../src/agent-adapter.mjs'
import { said } from './helpers/inbox.mjs'

test('a repair unit that parks its task leaves the failure on record, and nothing of the session merges', async (t) => {
  const { jobs, loop, shows } = await project(t, 2, { T001: [{ last: [run(false)] }, { outcome: 'parked' }, { last: [run(true)] }], T002: [{ last: [run(true)] }] })
  const result = await loop()
  assert.deepEqual([result.error, jobs.map(({ id }) => id)], [null, ['T001', 'T001', 'T002']])
  const [line] = (await vibeInbox({ targetRoot: result.cwd, step: 'list' })).inbox.filter(({ kind }) => kind === 'parked')
  assert.ok(line.refs.includes('T001') && line.text.includes(COMMAND) && line.text.includes('adds two numbers'), line.text)
  assert.match(await readFile(path.join(result.cwd, 'spec/tasks/T001.example.md'), 'utf8'), /st:todo/)
  assert.deepEqual([result.integration.held, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [{ reason: 'task-check', task: 'T001' }, null, null])
  // Its cause is over: the task runs again, and its passing check settles the line the host wrote.
  await vibeInbox({ targetRoot: result.cwd, step: 'add', tag: 'gate0001', kind: 'parked', ref: ['T001'], ...said('no input yet'), until: 'true' })
  const second = await loop()
  assert.deepEqual([second.error, jobs[3]?.id, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [null, 'T001', 'T001 3', 'T002 1'])
  assert.deepEqual((await vibeInbox({ targetRoot: result.cwd, step: 'list' })).inbox.filter(({ kind }) => kind === 'parked'), [])
})

test('a repair unit cut until its task is parked leaves the failure on record', async (t) => {
  const { loop, shows } = await project(t, 2, { T001: [{ last: [run(false)] }, ...Array(6).fill({ outcome: 'continue' })], T002: [{ last: [run(true)] }] })
  const result = await loop()
  const parked = (await vibeInbox({ targetRoot: result.cwd, step: 'list' })).inbox.filter(({ kind }) => kind === 'parked')
  assert.deepEqual([result.error, parked.length], [null, 1])
  assert.match(parked[0].text, /단위 세션이 끝내지 못하고 멈췄다.* 태스크가 깨뜨린 검사가 아직 실패한다 \[task-check@[0-9a-f]{40}\].*\[merge-hold@/)
  assert.deepEqual([result.integration.held, await shows('delivery-next', 'T002.txt')], [{ reason: 'task-check', task: 'T001' }, null])
})

test('a repair unit that waits on outside work holds the merge until the wait is over and the repair passes', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'gusta-wait-')), over = path.join(folder, 'over')
  t.after(() => rm(folder, { recursive: true, force: true }))
  const blocker = { dependency: 'a long run', resume: 'read its output', until: `test -f '${over}'` }
  const { jobs, loop, shows } = await project(t, 2, { T001: [{ last: [run(false)] }, { outcome: 'blocked', blocker }, { last: [run(true)] }], T002: [{ last: [run(true)] }] })
  const first = await loop({ externalWait: false })
  assert.deepEqual([first.error, jobs.map(({ id }) => id)], [null, ['T001', 'T001', 'T002']])
  assert.deepEqual([first.integration.held, await shows('delivery-next', 'T002.txt')], [{ reason: 'task-check', task: 'T001' }, null])
  await writeFile(over, '')
  const second = await loop()
  assert.deepEqual([second.error, jobs.length, jobs[3]?.id], [null, 4, 'T001'])
  assert.deepEqual([await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], ['T001 3', 'T002 1'])
})

test('an added failure gets its repair unit beside a check that was not compared, which still holds the task afterwards', async (t) => {
  const OTHER = 'node --test other.test.mjs'
  const compare = ({ runs }) => ({ added: runs.filter(({ command }) => command === COMMAND).map(({ command }) => ({ command, test: 'adds two numbers' })), older: [],
    notCompared: runs.filter(({ command }) => command === OTHER).map(({ command }) => ({ command, reason: 'no workspace' })) })
  const { jobs, loop, shows } = await project(t, 1, { T001: [{ last: [run(false), run(false, OTHER)] }, { last: [run(true)] }] }, compare)
  const result = await loop()
  assert.deepEqual([result.error, jobs.length], [null, 2])
  assert.ok(recoveryText(jobs[1].job.recovery, 'gate0001').includes(COMMAND))
  const parked = (await vibeInbox({ targetRoot: result.cwd, step: 'list' })).inbox.filter(({ refs }) => refs.includes('T001'))
  assert.deepEqual([parked.length, parked[0]?.text.includes(OTHER), parked[0]?.text.includes(COMMAND)], [1, true, false], parked[0]?.text)
  assert.deepEqual([result.integration.held, await shows('delivery-next', 'T001.txt')], [{ reason: 'task-check', task: 'T001' }, null])
})
