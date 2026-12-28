import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { recoveryText } from '../src/agent-adapter.mjs'
import { mergeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'

const COMMAND = 'node --test "a b.test.mjs" | cat', DECLARED = 'node --version'
const run = (ok, command = COMMAND) => ({ command, ok, exitCode: ok ? 0 : 1, commit: null, failedNames: ok ? [] : ['adds two numbers'] })
const added = ({ runs, before }) => ({ before, added: runs.map(({ command }) => ({ command, test: 'adds two numbers' })), older: [], notCompared: [] })

// A project with an integration branch in this clone. units: per task, what each of its units does in turn:
// { last, file, outcome }. compare: the answer of the comparison, which no test here runs for real.
async function project(t, count, units, compare = added) {
  const { root } = await fixture(t, count)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), `# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: \`${DECLARED}\`.\n  - batch: \`${DECLARED}\`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project'); await git(root, 'branch', 'delivery')
  const jobs = [], compared = [], turns = {}
  const deps = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null,
    compare: async (asked) => { compared.push(asked); return compare(asked) },
    execute: async (options, job) => {
      const id = job.brief.taskId, cwd = job.workspace, turn = turns[id] = (turns[id] ?? 0) + 1
      const { last = [], file = `${id}.txt`, outcome = 'completed' } = units[id][turn - 1]
      jobs.push({ id, job, head: await git(cwd, 'rev-parse', 'HEAD'), next: await shows('delivery-next', 'T001.txt'), open: (await readdir(path.join(cwd, 'spec/tasks'))).some((name) => name.startsWith(id)) })
      if (outcome === 'completed') assert.equal(await archiveTask(cwd, id), true, `${id} is open when its unit starts`)
      await writeFile(path.join(cwd, file), `${id} ${turn}`)
      await git(cwd, 'add', '-A'); await git(cwd, 'commit', '-qm', `${id} unit ${turn}`)
      return { exitCode: 0, checks: { runs: last.length, cached: 0, ms: 1, last }, result: { kind: 'task', id, outcome, pushed: false, next: 'the rest' } }
    } }
  const shows = (ref, file) => git(root, 'show', `${ref}:${file}`).catch(() => null)
  const loop = (options = {}) => vibeLoop({ targetRoot: root, tag: 'gate0001', provider: 'codex', integrationWait: false, ...options }, deps)
  return { root, jobs, compared, loop, shows, report: (result) => readFile(path.join(result.cwd, result.report), 'utf8') }
}

test('a task whose last runs passed merges with no comparison', async (t) => {
  const { compared, loop, shows, report } = await project(t, 1, { T001: [{ last: [run(true)] }] })
  const result = await loop()
  assert.deepEqual([result.error, compared, await shows('delivery-next', 'T001.txt')], [null, [], 'T001 1'])
  assert.doesNotMatch(await report(result), /task check T001/)
})

test('an added failure reopens the task for one repair unit, and its passing last run merges it', async (t) => {
  const { jobs, compared, loop, shows, report } = await project(t, 2, { T001: [{ last: [run(false)] }, { last: [run(true)] }], T002: [{ last: [run(true)] }] })
  const result = await loop()
  assert.deepEqual([result.error, jobs.map(({ id }) => id), compared.length], [null, ['T001', 'T001', 'T002'], 1])
  assert.deepEqual([jobs[1].open, jobs[1].next, jobs[2].next], [true, null, 'T001 2'], 'held while it is repaired, merged before the next task')
  const prompt = recoveryText(jobs[1].job.recovery, 'gate0001')
  assert.ok(prompt.includes(COMMAND) && prompt.includes('adds two numbers'), prompt)
  assert.equal(await shows('delivery-next', 'T002.txt'), 'T002 1')
  assert.match(await report(result), /T001: held by a failed task check[\s\S]*task check T001 \(unit 1\): failure added by the task/)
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

for (const [name, answer, line] of [
  ['an older failure', { older: [{ command: COMMAND, test: 'adds two numbers' }] }, /task check T001 \(unit 1\): failed before the task too, at \w{12}: .*adds two numbers/],
  ['a comparison that did not run', { notCompared: [{ command: COMMAND, reason: 'no\nworkspace' }] }, /task check T001 \(unit 1\): failed check not compared .*no workspace/],
]) test(`${name} merges the task and is one line of the report`, async (t) => {
  const { jobs, loop, shows, report } = await project(t, 1, { T001: [{ last: [run(false)] }] }, () => ({ added: [], older: [], notCompared: [], ...answer }))
  const result = await loop()
  assert.deepEqual([result.error, jobs.length, await shows('delivery-next', 'T001.txt')], [null, 1, 'T001 1'])
  assert.equal((await report(result)).split('\n').filter((entry) => line.test(entry)).length, 1)
})

test('a change outside spec/ with only the declared command is merged and reported', async (t) => {
  const { loop, shows, report } = await project(t, 2, { T001: [{ last: [run(true, DECLARED)] }], T002: [{ file: 'spec/note.txt' }] })
  const result = await loop()
  assert.deepEqual([result.error, await shows('delivery-next', 'T001.txt')], [null, 'T001 1'])
  assert.deepEqual((await report(result)).match(/task check T\d+ .*no task check besides the declared command/g)?.map((entry) => entry.slice(11, 15)), ['T001'])
})
