import test from 'node:test'
import { vibeLoop, vibePush, vibeTask } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask, runEnd } from './helpers/vibe-fixture.mjs'

import { vibeStatus, vibeBeat, vibeClaim, vibeCheckpoint } from '../src/vibe.mjs'

import { vibeInbox } from '../src/vibe-inbox.mjs'
import { readSessions, ClaimError } from '../src/coord-doc.mjs'
import { upsertActive } from '../src/state-doc.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'
import { said, saidText } from './helpers/inbox.mjs'

// What a loop coordinates on: the session's row, its claims, the inbox and the finished tasks live
// on the coordination branch (SESSIONS.md), never in the working tree or in a commit of STATE.
const passed = async () => ({ ok: true, checks: [] })
const opts = (root, tag = 't060') => ({ targetRoot: root, tag, provider: 'claude', maxUnits: 6 })
const sessions = async (root) => readSessions(await git(root, 'show', 'gusta:SESSIONS.md').catch(() => ''))
const movedSections = async (root) => (await readFile(path.join(root, 'spec/STATE.md'), 'utf8')).match(/^## (active|inbox|log)\b/gm) ?? []
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// gusta-implement-task §5 through the real CLI: start, check acceptance, fill the result, done, commit.
async function lifecycleClose(root, id, tag) {
  await vibeTask({ step: 'start', task: id, tag, targetRoot: root })
  const name = (await readdir(path.join(root, 'spec/tasks'))).find((file) => file.startsWith(`${id}.`))
  const file = path.join(root, 'spec/tasks', name)
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: node --test (task tier)\n- limits: -\n'))
  await writeFile(path.join(root, `${id}.js`), `// ${id}\n`)
  await vibeTask({ step: 'done', task: id, tag, targetRoot: root })
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
async function completeTask(root, id) {
  await archiveTask(root, id)
  await writeFile(path.join(root, `${id}.js`), `// ${id}\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}

test('loops in two worktrees of one clone never take the same task: the claim is one compare-and-swap, the finished task stays held', async (t) => {
  const { root, temporary } = await fixture(t, 4, { apart: true })
  const other = path.join(temporary, 'other')
  await git(root, 'worktree', 'add', '-q', '-b', 'other', other)
  const taken = { [root]: [], [other]: [] }
  const run = (checkout, tag) => vibeLoop(opts(checkout, tag), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      taken[checkout].push(job.brief.taskId)
      // Both worktrees show every task todo; only the coordination branch says who has which.
      assert.equal((await sessions(checkout)).active.find((row) => row.tag === tag)?.doing, job.brief.taskId)
      await pause(150)
      return lifecycleClose(checkout, job.brief.taskId, tag)
    } })
  const [first, second] = await Promise.all([run(root, 'aaaa'), run(other, 'bbbb')])
  assert.equal(first.ok, true, first.error); assert.equal(second.ok, true, second.error)
  const all = [...taken[root], ...taken[other]]
  assert.deepEqual([...all].sort(), ['T001', 'T002', 'T003', 'T004'])
  assert.ok(taken[root].length && taken[other].length, JSON.stringify(taken))
  // Neither landed: each one's finished tasks wait in unlanded under its own tag, so the other
  // checkout — which still lists them todo — has nothing left to run.
  const doc = await sessions(root)
  assert.deepEqual(doc.active, [])
  assert.deepEqual(doc.unlanded.map((row) => `${row.id} ${row.tag} ${row.branch}`).sort(), [...taken[root].map((id) => `${id} aaaa main`), ...taken[other].map((id) => `${id} bbbb other`)].sort())
  const left = await vibeStatus({ targetRoot: root, tag: 'aaaa', fetch: false })
  assert.deepEqual([left.runnable, left.held.map((entry) => `${entry.id} ${entry.tag} ${entry.reason}`).sort()], [[], taken[other].map((id) => `${id} bbbb unlanded`).sort()])
  for (const checkout of [root, other]) assert.deepEqual([await movedSections(checkout), await git(checkout, 'status', '--porcelain')], [[], ''])
})

test('a refused claim skips that task for the run and goes on to the next; nothing is parked or repaired for it', async (t) => {
  const { root } = await fixture(t, 3, { apart: true })
  // Another session registered and took T001 after this checkout last looked.
  await vibeBeat({ targetRoot: root, tag: 'aaaa', mode: 'pair' })
  const claims = [], units = []
  let reads = 0
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    status: async (options) => {
      const status = await vibeStatus(options)
      // The race: the first boundary's status (the read after the host's setup) does not show the
      // other session's claim yet.
      if (++reads === 2) await vibeClaim({ targetRoot: root, tag: 'aaaa', task: 'T001' })
      return status
    },
    claim: async (options) => { claims.push(options.task); return vibeClaim(options) },
    execute: async (options, job) => { units.push(job.brief.taskId); assert.equal(await git(root, 'status', '--porcelain'), ''); return completeTask(root, job.brief.taskId) } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual([claims, units], [['T001', 'T002', 'T003'], ['T002', 'T003']])
  assert.equal(result.reason, 'no-work')
  const refused = (await events(result)).filter((event) => event.type === 'claim-refused')
  assert.deepEqual(refused.map(({ task, owner, reason }) => ({ task, owner, reason })), [{ task: 'T001', owner: 'aaaa', reason: 'claimed' }])
  assert.deepEqual(JSON.parse(await readFile(result.manifest, 'utf8')).refused, [{ task: 'T001', owner: 'aaaa', reason: 'claimed' }])
  // The other session still holds T001; this run left it alone: todo here, no inbox line about it.
  const doc = await sessions(root)
  assert.deepEqual([doc.active.map((row) => `${row.tag} ${row.doing}`), doc.inbox], [['aaaa T001'], []])
  assert.match(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /^\| T001 \| example \| ARCH \| - \| todo \|$/m)
})

test('a recovery whose claim is refused is dropped, not run, parked or counted as a spent repair', async (t) => {
  const { root } = await fixture(t, 1)
  const stateFile = path.join(root, 'spec/STATE.md'), taskFile = path.join(root, 'spec/tasks/T001.example.md')
  await writeFile(stateFile, (await readFile(stateFile, 'utf8')).replace('| todo |', '| blocked@261020 |'))
  await writeFile(taskFile, (await readFile(taskFile, 'utf8')).replace('st:todo', 'st:blocked@261020'))
  await git(root, 'add', 'spec'); await git(root, 'commit', '-q', '-m', 'existing blocker')
  const claims = []
  const result = await vibeLoop(opts(root), { preflight: passed, execute: () => assert.fail('another session finished it; nothing to run'),
    claim: async ({ task, repairTask }) => { claims.push([task, repairTask]); throw new ClaimError(`${task} waits to land`, { task, owner: 'cccc', reason: 'unlanded' }) } })
  // A recovery takes its task whatever the row says (blocked here): the claim carries repairTask.
  assert.deepEqual(claims, [['T001', true]])
  assert.deepEqual([result.ok, result.units, result.recovery, result.priorityTask], [true, 0, null, null])
  assert.deepEqual(JSON.parse(await readFile(result.manifest, 'utf8')).refused, [{ task: 'T001', owner: 'cccc', reason: 'unlanded' }])
  assert.deepEqual((await sessions(root)).inbox, [])
})

// T001 is another live session's, on a.js; the files of the tasks left are what each case declares.
// resume: a task this checkout shows as t060's; recorded: the coordination record still says t060 is at work on it.
async function besideLiveWork(t, declared, { next, resume, recorded } = {}) {
  const { root } = await fixture(t, 3)
  for (const [id, files] of Object.entries({ T001: 'a.js', ...declared })) {
    const file = path.join(root, `spec/tasks/${id}.example.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace('touches:src/', `touches:${files}`))
  }
  if (next) {
    const state = path.join(root, 'spec/STATE.md')
    await writeFile(state, (await readFile(state, 'utf8')).replace('## next', `## next\n- gusta-implement-task ${next}`))
  }
  if (resume) {
    for (const file of [path.join(root, 'spec/STATE.md'), path.join(root, `spec/tasks/${resume}.example.md`)]) {
      const text = await readFile(file, 'utf8')
      await writeFile(file, file.endsWith('STATE.md') ? text.replace(new RegExp(`(\\| ${resume} \\|.*\\| )todo \\|`), '$1doing@261201.t060 |') : text.replace('st:todo', 'st:doing@261201.t060'))
    }
  }
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'declare files')
  await vibeBeat({ targetRoot: root, tag: 'aaaa', host: 'other-device', mode: 'pair' })
  if (recorded) await vibeClaim({ targetRoot: root, tag: 't060', task: resume })
  // Two are at work on one file only past the check, as a repair is.
  await vibeClaim({ targetRoot: root, tag: 'aaaa', task: 'T001', ...(recorded ? { repairTask: true } : {}) })
  const jobs = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => { jobs.push(job); return completeTask(root, job.brief.taskId) } })
  assert.equal(result.ok, true, result.error)
  return { root, job: jobs[0], prompt: jobs[0] && await agentPrompt(jobs[0]) }
}

test('beside a live session on one file the loop takes the task on another, and status lists that session with its files', async (t) => {
  const { root, job, prompt } = await besideLiveWork(t, { T002: 'a.js', T003: 'b.js' })
  assert.equal(job.brief.taskId, 'T003')
  assert.equal(job.overlap, undefined)
  assert.doesNotMatch(prompt, /Live work on the same files|"overlap"/)
  const status = await vibeStatus({ targetRoot: root, tag: 't060', fetch: false })
  assert.deepEqual(status.others.map((row) => [row.tag, row.host, row.doing, row.files]), [['aaaa', 'other-device', 'T001', ['a.js']]])
})

test('when a live session holds a file of every task left, the loop starts none of them', async (t) => {
  const { root, job } = await besideLiveWork(t, { T002: 'a.js', T003: 'a.js' })
  assert.equal(job, undefined)
  const status = await vibeStatus({ targetRoot: root, tag: 't060', fetch: false })
  assert.deepEqual([status.runnable, status.held.map((entry) => `${entry.id} ${entry.tag} ${entry.reason} ${entry.file ?? ''}`.trim())], [[], ['T001 aaaa claimed', 'T002 aaaa files a.js', 'T003 aaaa files a.js']])
})

// Closing a task writes next from the table: one ID or a list, it never names a task whose files are held.
for (const next of ['T002 T003', 'T002']) test(`a next line of ${next} does not start its first task while a live session holds its file`, async (t) => {
  const { job } = await besideLiveWork(t, { T002: 'a.js', T003: 'b.js' }, { next })
  assert.equal(job.brief.taskId, 'T003')
  assert.equal(job.overlap, undefined)
})

test('the task next names goes first when all are free', async (t) => {
  const { job } = await besideLiveWork(t, { T002: 'b.js', T003: 'b.js' }, { next: 'T003' })
  assert.equal(job.brief.taskId, 'T003')
})

test('a task this session resumes keeps its place although it overlaps, and its prompt names the live task, session and files', async (t) => {
  const { job, prompt } = await besideLiveWork(t, { T002: 'a.js', T003: 'b.js' }, { resume: 'T002', recorded: true })
  assert.equal(job.brief.taskId, 'T002')
  assert.deepEqual(job.overlap, [{ task: 'T001', tag: 'aaaa', host: 'other-device', files: ['a.js'] }])
  assert.deepEqual(prompt.split('\n').filter((line) => line.startsWith('Live work on the same files')), ['Live work on the same files: T001 (session aaaa on other-device) shares a.js.'])
  assert.doesNotMatch(prompt, /"overlap"/)
})

test('a doing st the record no longer holds does not resume past a live file', async (t) => {
  const { job } = await besideLiveWork(t, { T002: 'a.js', T003: 'b.js' }, { resume: 'T002' })
  assert.equal(job.brief.taskId, 'T003')
})

test('the loop releases its session row before it prunes: its wip snapshot goes with the run, and what it finished lands off the unlanded table', async (t) => {
  const { root } = await fixture(t, 2)
  // Land is this branch and nothing is pushed: what the run commits has landed.
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- push: false\n')
  await git(root, 'add', 'spec'); await git(root, 'commit', '-qm', 'land on main')
  const waiting = []
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }),
    execute: async (options, job) => {
      await vibeCheckpoint({ targetRoot: root, tag: options.tag })
      const done = await lifecycleClose(root, job.brief.taskId, options.tag)
      waiting.push((await sessions(root)).unlanded.map((row) => row.id).join())
      return done
    },
    push: async (options) => vibePush(options) })
  assert.equal(result.ok, true, result.error); assert.equal(result.units, 2)
  assert.deepEqual(waiting, ['T001', 'T001,T002'])
  assert.deepEqual(result.pruned.pruned, ['wip/t060'])
  assert.deepEqual(result.pruned.kept, [])
  assert.equal(await git(root, 'branch', '--list', 'wip/*'), '')
  const doc = await sessions(root)
  assert.deepEqual([doc.active, doc.unlanded], [[], []])
  assert.deepEqual(await movedSections(root), [])
})

test('the loop host beats every REFRESH_MINUTES while a unit runs, so a long quiet unit stays alive elsewhere; a failed beat does not break the run', async (t) => {
  const { root } = await fixture(t, 1)
  let offset = 0
  const clock = () => Date.now() + offset
  const beats = []
  let failNext = false
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }), now: clock,
    beat: async (options) => {
      const label = options.end ? 'end' : options.mode ?? 'refresh'
      try {
        if (label === 'refresh' && failNext) { failNext = false; throw new Error('coordination remote down') }
        return await vibeBeat(options, { coord: { now: () => new Date(clock()) } })
      } finally { beats.push(label) }
    },
    execute: async (options, job) => {
      // 31 minutes of silence from the unit: the host refreshes the row on its own.
      offset += 31 * 60000
      for (let waited = 0; !beats.includes('refresh') && waited < 5000; waited += 100) await pause(100)
      const row = (await sessions(root)).active.find((entry) => entry.tag === options.tag)
      assert.ok(Date.parse(row.at) >= Date.now() + 30 * 60000, `row at ${row.at} was not refreshed`)
      assert.equal(row.doing, job.brief.taskId)
      // The next refresh fails (remote down, a lock): the loop goes on.
      failNext = true
      offset += 31 * 60000
      for (let waited = 0; beats.filter((beat) => beat === 'refresh').length < 2 && waited < 5000; waited += 100) await pause(100)
      return lifecycleClose(root, job.brief.taskId, options.tag)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual([result.units, result.operationalErrors], [1, []])
  assert.deepEqual(beats, ['autopilot', 'refresh', 'refresh', 'end'])
  assert.ok((await git(root, 'log', '--format=%s', 'gusta')).split('\n').includes('gusta t060: beat'))
  const failed = (await events(result)).filter((event) => event.type === 'coord-beat-error')
  assert.deepEqual(failed.map((event) => event.error), ['coordination remote down'])
  assert.deepEqual((await sessions(root)).active, [])
})

test('a project that has not moved its STATE sections yet still runs: the old rows and lines are read, nothing new is written there', async (t) => {
  const { root } = await fixture(t, 3, { apart: true })
  const stateFile = path.join(root, 'spec/STATE.md')
  const at = `${new Date().toISOString().slice(0, 16)}Z`
  // STATE as an older version left it: another live session doing T001, T002 parked, a log.
  let legacy = (await readFile(stateFile, 'utf8')).replace('| T001 | example | ARCH | - | todo |', '| T001 | example | ARCH | - | doing@261112.aaaa |')
    .replace('## ssot', '## inbox\n- 261112 parked T002: needs production credentials\n\n## ssot') + '\n## log\n- 261112 gusta-create-task ARCH\n'
  legacy = upsertActive(legacy, { tag: 'aaaa', host: 'other-host', mode: 'autopilot', since: at, at, doing: 'T001' })
  await writeFile(stateFile, legacy)
  const task = path.join(root, 'spec/tasks/T001.example.md')
  await writeFile(task, (await readFile(task, 'utf8')).replace('st:todo', 'st:doing@261112.aaaa'))
  await git(root, 'add', 'spec'); await git(root, 'commit', '-qm', 'state from before the coordination branch')
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  const before = await vibeStatus({ targetRoot: root, tag: 't060', fetch: false })
  assert.deepEqual([before.coordination.legacy, before.runnable, before.others.map((row) => `${row.tag} ${row.doing}`)], [['active', 'inbox', 'log'], ['T003'], ['aaaa T001']])
  const units = []
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      units.push(job.brief.taskId)
      await vibeInbox({ targetRoot: root, step: 'add', tag: options.tag, kind: 'decided', ref: ['T003'], ...said('retry twice (alt: once)') })
      return lifecycleClose(root, job.brief.taskId, options.tag)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual([units, result.reason], [['T003'], 'parked-only'])
  // The old sections are exactly as they were (gusta migrate moves them); everything this run
  // recorded went to the branch, and the summary counts only what this run added.
  const state = await readFile(stateFile, 'utf8')
  for (const kept of ['| aaaa | other-host | autopilot |', '## inbox\n- 261112 parked T002: needs production credentials\n\n## ssot', '## log\n- 261112 gusta-create-task ARCH\n']) assert.ok(state.includes(kept), kept)
  assert.doesNotMatch(state, /t060|T003 done|retry twice/)
  const doc = await sessions(root)
  assert.deepEqual([doc.active, doc.inbox.map((line) => line.replace(/^- \d{6} /, '')), doc.unlanded.map((row) => row.id)], [[], [`decided T003: ${saidText('retry twice (alt: once)')}`], ['T003']])
  const { summary } = await runEnd(result)
  assert.deepEqual([summary.inbox, summary.parked, summary.leftParked], [{ decided: 1, parked: 0, suggest: 0, waiting: 0 }, 0, []])
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('a unit is not briefed on a line of the old STATE inbox that the coordination branch settled', async (t) => {
  const { root } = await fixture(t)
  const stateFile = path.join(root, 'spec/STATE.md')
  const lines = ['- 261112 decided T001: retry twice', '- 261112 suggest T001: retry once']
  await writeFile(stateFile, (await readFile(stateFile, 'utf8')).replace('## ssot', `## inbox\n${lines.join('\n')}\n\n## ssot`))
  await git(root, 'commit', '-qam', 'state from before the coordination branch')
  await vibeInbox({ targetRoot: root, step: 'resolve', line: lines[0], settleLegacy: true })
  const briefed = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      briefed.push([job.brief.taskId, job.brief.inbox])
      return lifecycleClose(root, job.brief.taskId, options.tag)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(briefed[0], ['T001', [lines[1]]])
})

// A session whose land moved while it was away (another device's integration landed meanwhile).
async function awaySession(t, landed) {
  const { root } = await fixture(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'settings')
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'session-work')
  await writeFile(path.join(root, 'shared.txt'), 'session side\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'session work before sleeping')
  await git(root, 'switch', '-q', 'delivery')
  await writeFile(path.join(root, landed.file), landed.text); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'landed elsewhere')
  await git(root, 'switch', '-q', 'session-work')
  return root
}
const integrationStub = async () => ({ ok: true, verified: true, landed: null, pushed: null })

test('a session coming back merges what landed meanwhile before its next unit, never rebasing its own commits', async (t) => {
  const root = await awaySession(t, { file: 'elsewhere.txt', text: 'from another device\n' })
  const own = (await git(root, 'rev-parse', 'HEAD')).trim()
  const seen = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, check: async () => ({ ok: true }), integration: integrationStub,
    execute: async (options, job) => { seen.push(await readFile(path.join(root, 'elsewhere.txt'), 'utf8')); return completeTask(root, job.brief.taskId) } })
  assert.deepEqual(seen, ['from another device\n'], result.error)
  assert.equal((await git(root, 'merge-base', '--is-ancestor', own, 'HEAD').then(() => 'kept')), 'kept')
  assert.ok((await events(result)).some((event) => event.type === 'land-synced'))
})

for (const outcome of ['completed', 'parked', 'false-claim', 'failed']) test(`a conflict with land gets one merge unit before the task (${outcome})`, async (t) => {
  const root = await awaySession(t, { file: 'shared.txt', text: 'landed side\n' })
  const own = await git(root, 'rev-parse', 'HEAD'), behind = await git(root, 'rev-parse', 'delivery')
  const units = []
  let submitted = false
  const result = await vibeLoop({ ...opts(root), maxUnits: 2 }, { preflight: passed, check: async () => ({ ok: true }),
    integration: async () => { submitted = true; return integrationStub() },
    execute: async (options, job) => {
      units.push(job.recovery?.reason ?? job.brief?.taskId)
      if (job.brief) return completeTask(root, job.brief.taskId)
      assert.deepEqual(job.recovery, { reason: 'land-conflict', land: 'refs/heads/delivery', behind, conflicts: ['shared.txt'] })
      if (['completed', 'failed'].includes(outcome)) {
        await assert.rejects(git(root, 'merge', '--no-edit', behind))
        if (outcome === 'failed') return { exitCode: 1, error: 'cannot merge' }
        await writeFile(path.join(root, 'shared.txt'), 'session side\nlanded side\n')
        await git(root, 'add', 'shared.txt')
        await git(root, 'commit', '-qm', 'resolve merge')
      }
      return { exitCode: 0, result: { kind: 'fix', id: '-', outcome: outcome === 'parked' ? 'parked' : 'completed', pushed: false, next: '' } }
    } })
  assert.equal(result.error, null)
  if (outcome === 'completed') {
    assert.deepEqual(units, ['land-conflict', 'T001'])
    assert.equal(result.landConflict, undefined)
    assert.equal(submitted, true)
    for (const tip of [own, behind]) await git(root, 'merge-base', '--is-ancestor', tip, 'HEAD')
  } else {
    assert.deepEqual(units, ['land-conflict'])
    assert.deepEqual([result.reason, result.landConflict.conflicts, result.continuation.kind, submitted], ['land-conflict', ['shared.txt'], 'user', false])
    assert.match(result.hint, /병합 단위 세션/)
  }
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('a task another device took while this session was away is stopped here and recorded in the inbox', async (t) => {
  const { root } = await fixture(t)
  const units = []
  let reads = 0
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    status: async (options) => {
      const status = await vibeStatus(options)
      if (++reads === 2) status.coordination = { ...status.coordination, lost: [{ task: 'T001', owner: 'bbbb', reason: 'claimed' }] }
      return status
    },
    execute: async (options, job) => { units.push(job.brief.taskId); return completeTask(root, job.brief.taskId) } })
  assert.equal(units.includes('T001'), false, JSON.stringify(units))
  assert.ok((await events(result)).some((event) => event.type === 'claim-lost' && event.task === 'T001'))
  assert.match((await sessions(root)).inbox.join('\n'), /decided T001: L4 record ¦ [^\n]* ¦ 이 세션이 자리를 비운 사이 다른 세션\(bbbb\)이 태스크 T001 작업을 가져갔다/)
})

test('--request-file: the first unit plans the request, then only the tasks it made and their unfinished deps run', async (t) => {
  const { root, temporary } = await fixture(t)
  const request = path.join(temporary, 'request.md')
  await writeFile(request, 'Show the export button on the report screen.\nReading: REPORT domain, gap: button label (recommend "Export").\n')
  const units = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 5, requestFile: request }, { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.recovery?.reason === 'request') {
        units.push('plan'); assert.equal(job.brief, null); assert.match(job.recovery.request, /export button/)
        await writeFile(path.join(root, 'spec/tasks/T009.export.md'), '# T009 Export\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:T001 | touches:src/\n\n## goal\nExport.\n\n## acceptance\n- [ ] Works.\n\n## impl notes\n- -\n\n## result\n')
        const state = path.join(root, 'spec/STATE.md')
        await writeFile(state, (await readFile(state, 'utf8')).replace(/(\| T001 \|[^\n]*\n)/, '$1| T009 | export | ARCH | T001 | todo |\n'))
        await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan the request')
        return { exitCode: 0, result: { kind: 'planning', id: 'T009', outcome: 'completed', pushed: false, next: '' } }
      }
      units.push(job.brief.taskId)
      return completeTask(root, job.brief.taskId)
    } })
  assert.deepEqual(units, ['plan', 'T001', 'T009'], result.error)
  assert.equal(result.reason, 'scope-done')
  assert.match(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /^\| T002 \|.*\| todo \|$/m)
})

test('--wait-event returns the next unit-finished line with a cursor, and ended once the run is over', async (t) => {
  const { root } = await fixture(t)
  const result = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => completeTask(root, job.brief.taskId) })
  const first = await vibeLoop({ ...opts(root), waitEvent: 'unit-finished', after: '0', waitMs: '0' })
  assert.deepEqual([first.event.type, first.event.unit, first.event.task, first.event.outcome], ['unit-finished', 1, 'T001', 'completed'], JSON.stringify(first))
  assert.ok(first.cursor > 0)
  const next = await vibeLoop({ ...opts(root), waitEvent: 'unit-finished,needs-judgment', after: String(first.cursor), waitMs: '0' })
  assert.deepEqual([next.event, next.ended, next.running], [null, true, false])
  await assert.rejects(vibeLoop({ ...opts(root), waitEvent: 'everything' }), /--wait-event는/)
  assert.equal(result.units, 1)
})

// A restart of the same tag used to hand back the previous run's stopped/finished first.
test('--wait-event counts only the current run (or --run): an earlier run of the tag is passed over', async (t) => {
  const { root } = await fixture(t)
  const deps = { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }), execute: async (options, job) => completeTask(root, job.brief.taskId) }
  const earlier = await vibeLoop({ ...opts(root), maxUnits: 1 }, deps)
  const later = await vibeLoop({ ...opts(root), maxUnits: 1 }, deps)
  assert.notEqual(earlier.runId, later.runId)
  const unit = await vibeLoop({ ...opts(root), waitEvent: 'unit-finished', after: '0', waitMs: '0' })
  assert.deepEqual([unit.runId, unit.event.task], [later.runId, 'T002'])
  const stop = await vibeLoop({ ...opts(root), waitEvent: 'finished', after: '0', waitMs: '0' })
  assert.deepEqual([stop.runId, stop.event.type, stop.event.reason], [later.runId, 'finished', 'max-units'])
  const pinned = await vibeLoop({ ...opts(root), waitEvent: 'unit-finished', after: '0', run: earlier.runId, waitMs: '0' })
  assert.deepEqual([pinned.runId, pinned.event.task, pinned.running], [earlier.runId, 'T001', false])
  // Pinned to that run once it has nothing left: ended. A run not started yet is waited for, not ended.
  const over = await vibeLoop({ ...opts(root), waitEvent: 'unit-finished', after: String(pinned.cursor), run: earlier.runId, waitMs: '0' })
  assert.equal(over.ended, true)
  const unborn = await vibeLoop({ ...opts(root), waitEvent: 'unit-finished', after: '0', run: 'not-started', waitMs: '0' })
  assert.deepEqual([unborn.ended, unborn.timedOut, unborn.event], [undefined, true, null])
})

test('a request updating an existing todo runs that task, not unrelated work arriving through plan sync', async (t) => {
  const { root, temporary } = await fixture(t, 2)
  const requestFile = path.join(temporary, 'request.md')
  await writeFile(requestFile, 'Revise the existing example.\n')
  const args = { ...opts(root), requestFile }
  const preview = await vibeLoop({ ...args, dryRun: true })
  assert.deepEqual([preview.scope, preview.routing], [[], []])
  const units = []
  const result = await vibeLoop(args, { preflight: passed, check: passed, push: passed,
    execute: async (options, job) => {
      if (!job.recovery) {
        units.push(job.brief.taskId)
        return completeTask(root, job.brief.taskId)
      }
      const file = path.join(root, 'spec/tasks/T002.example.md')
      const task = await readFile(file, 'utf8')
      await writeFile(file, task.replace('Fix example.', 'Revise example.'))
      await writeFile(path.join(root, 'spec/tasks/T003.example.md'), task.replace('T002', 'T003'))
      const state = path.join(root, 'spec/STATE.md')
      await writeFile(state, (await readFile(state, 'utf8')).replace('## next', '| T003 | example | ARCH | - | todo |\n\n## next'))
      await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan and sync')
      return { exitCode: 0, result: { kind: 'planning', id: 'T002', outcome: 'completed', pushed: false, next: '' } }
    } })
  assert.deepEqual(units, ['T002'], result.error)
  assert.equal(result.reason, 'scope-done')
})

for (const outcome of ['completed', 'parked']) {
  test(`a ${outcome} request receipt with only part of its assignment committed cannot start implementation`, async (t) => {
    const { root, temporary } = await fixture(t, 2)
    const requestFile = path.join(temporary, 'request.md')
    await writeFile(requestFile, 'Update the examples.\n')
    const result = await vibeLoop({ ...opts(root), requestFile }, { preflight: passed, check: passed, push: passed,
      execute: async (options, job) => {
        assert.equal(job.recovery?.reason, 'request')
        const file = path.join(root, 'spec/tasks/T001.example.md')
        await writeFile(file, (await readFile(file, 'utf8')).replace('Fix example.', 'Revise example.'))
        await git(root, 'commit', '-qam', 'incomplete planning')
        return { exitCode: 0, result: { kind: 'planning', id: 'T001 T002', outcome, pushed: false, next: '' } }
      } })
    assert.equal(result.objectiveComplete, false)
    assert.equal(result.units, 1)
    assert.equal(result.reason, outcome === 'parked' ? 'parked-only' : 'failed')
    if (outcome === 'completed') assert.match(result.error, /태스크 ID와 커밋/)
  })
}
