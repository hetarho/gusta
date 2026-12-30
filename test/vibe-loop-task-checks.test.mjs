import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { git, runEnd } from './helpers/vibe-fixture.mjs'
import { COMMAND, DECLARED, older, project, run } from './helpers/task-check-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { recoveryText } from '../src/agent-adapter.mjs'
import { mergeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'

test('a task whose last runs passed merges with no comparison', async (t) => {
  const { compared, loop, shows, checks } = await project(t, 1, { T001: [{ last: [run(true)] }] })
  const result = await loop()
  assert.deepEqual([result.error, compared, await shows('delivery-next', 'T001.txt')], [null, [], 'T001 1'])
  assert.deepEqual(await checks(result), [])
})

test('an added failure reopens the task for one repair unit, and its passing last run merges it', async (t) => {
  const { jobs, compared, loop, shows, checks } = await project(t, 2, { T001: [{ last: [run(false)] }, { last: [run(true)] }], T002: [{ last: [run(true)] }] })
  const result = await loop()
  assert.deepEqual([result.error, jobs.map(({ id }) => id), compared.length], [null, ['T001', 'T001', 'T002'], 1])
  assert.deepEqual([jobs[1].open, jobs[1].next, jobs[2].next], [true, null, 'T001 2'], 'held while it is repaired, merged before the next task')
  const prompt = recoveryText(jobs[1].job.recovery, 'gate0001')
  assert.ok(prompt.includes(COMMAND) && prompt.includes('adds two numbers'), prompt)
  assert.equal(await shows('delivery-next', 'T002.txt'), 'T002 1')
  const { record, summary } = await runEnd(result)
  assert.deepEqual(record.dispatches.map(({ outcome }) => outcome), ['held by a failed task check', 'completed', 'completed'])
  assert.match(record.dispatches[0].checkGate.notes.join(), /failure added by the task/)
  assert.deepEqual([summary.finished, summary.leftParked, summary.checks.count], [['T001', 'T002'], [], 0], 'a failure repaired since is not open')
})

test('a failure that remains parks the task, the loop goes on, and nothing of the session merges until the owner resolves it', async (t) => {
  const { root, jobs, loop, shows } = await project(t, 3, { T001: [{ last: [run(false)] }, {}], T002: [{ last: [run(true)] }], T003: [{ last: [run(true)] }] })
  // T003 needs T001.
  const file = path.join(root, 'spec/tasks/T003.example.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:T001'))
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('| T003 | example | ARCH | - |', '| T003 | example | ARCH | T001 |'))
  await git(root, 'commit', '-qam', 'dep')
  const result = await loop()
  // The repair unit ran the command no more: its failed run still counts.
  assert.deepEqual([result.error, jobs.map(({ id }) => id)], [null, ['T001', 'T001', 'T002']], JSON.stringify(result.continuation))
  const { inbox } = await vibeInbox({ targetRoot: result.cwd, step: 'list' }), [line] = inbox.filter(({ kind }) => kind === 'parked')
  assert.deepEqual(line.refs, ['T001'])
  assert.ok(line.text.includes(COMMAND) && line.text.includes('adds two numbers'), line.text)
  assert.deepEqual([await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt'), await shows('delivery', 'T002.txt')], [null, null, null])
  assert.deepEqual(result.integration.held, { reason: 'task-check', task: 'T001' }, JSON.stringify(result.integration))
  assert.equal(result.objectiveComplete, false)
  assert.match(await readFile(path.join(result.cwd, 'spec/tasks/T001.example.md'), 'utf8'), /st:todo/)
  // The line names a commit of this session alone: another one is not held by it.
  const peer = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'peer0001' })
  await writeFile(path.join(peer.root, 'peer.txt'), 'peer'); await git(peer.root, 'add', '-A'); await git(peer.root, 'commit', '-qm', 'peer')
  assert.equal((await mergeIntegration({ targetRoot: peer.root, tag: 'peer0001' })).ok, true)
  await vibeInbox({ targetRoot: result.cwd, step: 'resolve', tag: 'gate0001', id: [line.id] })
  const merged = await mergeIntegration({ targetRoot: result.cwd, tag: 'gate0001' })
  assert.deepEqual([merged.ok, await shows('delivery-next', 'T002.txt')], [true, 'T002 1'], JSON.stringify(merged))
})

test('a restart keeps the spent repair turn, the commit before the first unit and the hold', async (t) => {
  const { jobs, compared, loop, shows } = await project(t, 1, { T001: [{ outcome: 'continue', last: [run(false)] }, {}, { last: [run(false)] }] })
  const first = await loop({ maxUnits: 2 })
  assert.deepEqual([first.reason, first.integration.held, await shows('delivery-next', 'T001.txt')], ['max-units', { reason: 'task-open', task: 'T001' }, null], JSON.stringify([first.error, first.integration]))
  const second = await loop()
  assert.deepEqual([second.error, jobs.length, compared.map(({ before }) => before)], [null, 3, [jobs[0].head, jobs[0].head]])
  assert.ok(recoveryText(jobs[2].job.recovery, 'gate0001').includes(COMMAND))
  assert.deepEqual([second.integration.held, await shows('delivery-next', 'T001.txt')], [{ reason: 'task-check', task: 'T001' }, null])
})

const unanswered = { 'answered notCompared': () => ({ added: [], older: [], notCompared: [{ command: COMMAND, reason: 'no\nworkspace' }] }), threw: () => { throw new Error('no\nworkspace') } }
for (const [name, compare] of Object.entries(unanswered)) test(`a comparison that ${name} parks the task with no repair unit and holds the merges after it`, async (t) => {
  const { jobs, loop, shows, checks } = await project(t, 2, { T001: [{ last: [run(false)] }, { last: [run(true)] }], T002: [{ last: [run(true)] }] }, compare)
  const result = await loop()
  assert.deepEqual([result.error, jobs.map(({ id }) => id)], [null, ['T001', 'T002']])
  const { inbox } = await vibeInbox({ targetRoot: result.cwd, step: 'list' }), parked = inbox.filter(({ refs }) => refs.includes('T001'))
  assert.deepEqual(parked.map(({ kind }) => kind), ['parked'])
  assert.ok(parked[0].text.includes(`\`${COMMAND}\` (no workspace)`) && !parked[0].text.includes('absent on'), parked[0].text)
  assert.deepEqual([result.integration.held, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt'), await shows('delivery', 'T002.txt')], [{ reason: 'task-check', task: 'T001' }, null, null, null])
  assert.match(await readFile(path.join(result.cwd, 'spec/tasks/T001.example.md'), 'utf8'), /st:todo/)
  assert.equal((await checks(result)).filter((line) => /^task check T001: failed check not compared .*no workspace/.test(line)).length, 1)
  const { summary } = await runEnd(result)
  assert.deepEqual([summary.finished, summary.leftParked, summary.parked], [['T002'], ['T001'], 1], 'a held task is parked, not finished')
  // A restart keeps the hold. Once the line is resolved the task runs again, and its passing check merges it.
  const again = await loop()
  assert.deepEqual([again.error, jobs.length, await shows('delivery-next', 'T002.txt')], [null, 2, null])
  await vibeInbox({ targetRoot: result.cwd, step: 'resolve', tag: 'gate0001', id: [parked[0].id] })
  const last = await loop()
  assert.deepEqual([last.error, jobs[2]?.id, await shows('delivery-next', 'T001.txt'), await shows('delivery-next', 'T002.txt')], [null, 'T001', 'T001 2', 'T002 1'])
})

// The task files a ref still holds open.
const openFiles = async (root, ref) => (await git(root, 'ls-tree', '--name-only', ref, 'spec/tasks/')).split('\n').filter((file) => file.endsWith('.md')).map((file) => path.basename(file))

test('an older failure merges the task, is named in the checks of the run and leaves no task behind', async (t) => {
  const { root, jobs, loop, shows, checks } = await project(t, 2, { T001: [{ last: [run(false)] }] }, older)
  const result = await loop({ tasks: 'T001' })
  assert.deepEqual([result.error, jobs.map(({ id }) => id), result.scope, result.priorityTask, await shows('delivery-next', 'T001.txt')], [null, ['T001'], ['T001'], null, 'T001 1'])
  assert.deepEqual(await checks(result), [`task check T001: failed before the task too, at ${jobs[0].head.slice(0, 12)}: \`${COMMAND}\` (adds two numbers)`])
  assert.deepEqual(await openFiles(root, 'delivery-next'), ['T002.example.md'])
  assert.doesNotMatch(await shows('delivery-next', 'spec/STATE.md'), /T003/)
})

test('a task that added a failure and met an older one gets its repair turn for the added one alone', async (t) => {
  const failed = (...failedNames) => ({ ...run(false), failedNames })
  const both = ({ runs, before }) => ({ before, notCompared: [], added: runs.filter(({ failedNames }) => failedNames.includes('mine')).map(({ command }) => ({ command, test: 'mine' })), older: runs.map(({ command }) => ({ command, test: 'adds', commit: before })) })
  const { root, jobs, loop, shows } = await project(t, 2, { T001: [{ last: [failed('mine', 'adds')] }, { last: [failed('adds')] }], T002: [{}] }, both)
  const result = await loop({ tasks: 'T001,T002' })
  assert.deepEqual([result.error, jobs.map(({ id }) => id), await openFiles(root, 'delivery-next')], [null, ['T001', 'T001', 'T002'], []])
  const prompt = recoveryText(jobs[1].job.recovery, 'gate0001')
  assert.ok(prompt.includes('(mine)') && !prompt.includes('adds'), prompt)
  assert.doesNotMatch(await shows('delivery-next', 'spec/STATE.md'), /T003/)
})

test('a change outside spec/ with only the declared command is merged and reported', async (t) => {
  const { loop, shows, checks } = await project(t, 2, { T001: [{ last: [run(true, DECLARED)] }], T002: [{ file: 'spec/note.txt' }] })
  const result = await loop()
  assert.deepEqual([result.error, await shows('delivery-next', 'T001.txt')], [null, 'T001 1'])
  assert.deepEqual(await checks(result), ['task check T001: changed files outside spec/ with no task check besides the declared command'])
})
