import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, archiveTask, runEnd } from './helpers/vibe-fixture.mjs'
import { loopReviewRisk } from '../src/vibe-loop.mjs'
import { reserveTaskIds } from '../src/vibe-plan.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { lintSpec } from '../src/spec-lint.mjs'

const passed = async () => ({ ok: true, checks: [] })
const opts = (root, extra = {}) => ({ targetRoot: root, tag: 'rev01', provider: 'claude', maxUnits: 6, ...extra })
async function completeTask(root, id, file = 'app.js') {
  await archiveTask(root, id)
  await mkdir(path.dirname(path.join(root, file)), { recursive: true })
  await writeFile(path.join(root, file), `// ${id}\n`)
  await git(root, 'add', 'spec', file)
  await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
const review = (verdict, findings = []) => ({ exitCode: 0, result: { verdict, summary: `${verdict} by the test reviewer`, findings } })

test('--review all: each completed task goes to a read-only reviewer before the next unit; P1/P2 findings become the next task', async (t) => {
  const { root } = await fixture(t, 2)
  const seen = []
  const result = await vibeLoop(opts(root, { review: 'all' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role === 'reviewer') {
        seen.push(`review ${job.taskId} ${job.baseCommit.slice(0, 7)}..${job.commit.slice(0, 7)}`)
        assert.equal(job.workspace, root); assert.deepEqual(job.tasks, [job.taskId])
        assert.equal(await git(root, 'rev-parse', 'HEAD'), job.commit)
        return job.taskId === 'T001' ? review('changes_requested', [{ priority: 'P1', where: 'app.js:1', message: 'Retry drops the key.' }, { priority: 'P3', where: 'app.js:2', message: 'Optional rename.' }]) : review('approved')
      }
      seen.push(`unit ${job.brief.taskId}`)
      return completeTask(root, job.brief.taskId)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map((line) => line.replace(/ \w{7}\.\.\w{7}$/, '')), ['unit T001', 'review T001', 'unit T003', 'review T003', 'unit T002', 'review T002'])
  const fix = (await readdir(path.join(root, 'spec/tasks/done'))).find((name) => name.startsWith('T003.'))
  assert.equal(fix, 'T003.review-t001.md')
  const text = await readFile(path.join(root, 'spec/tasks/done', fix), 'utf8')
  assert.match(text, /P1 app\.js:1: Retry drops the key\./)
  assert.doesNotMatch(text, /Optional rename/)
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(manifest.reviews.map(({ task, verdict, fix }) => [task, verdict, fix ?? null]), [['T001', 'changes_requested', 'T003'], ['T003', 'approved', null], ['T002', 'approved', null]])
  // The fix is the next task, not a gate repair the closing window would wait for.
  assert.deepEqual(manifest.continuation.pendingRepairTasks, [])
  assert.deepEqual([manifest.reviews[0].unit, manifest.reviews[0].findings.length], [1, 2]); assert.match(manifest.reviews[0].route, /^claude/)
})

test('--review risky: only a unit with a reason is reviewed; a review that cannot run is reported as not run', async (t) => {
  const { root } = await fixture(t, 2)
  const reviewed = []
  const result = await vibeLoop(opts(root, { review: 'risky' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role === 'reviewer') { reviewed.push([job.taskId, job.risk?.reasons]); return { exitCode: 1, result: null, error: 'reviewer crashed' } }
      // T001 changes only its declared touches with a test; T002 changes code with no test.
      return job.brief.taskId === 'T001' ? completeTask(root, 'T001', 'src/app.test.js') : completeTask(root, 'T002', 'app.js')
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(reviewed.map(([task]) => task), ['T002'], JSON.stringify(reviewed))
  assert.ok(reviewed[0][1].includes('no test file changed'), JSON.stringify(reviewed))
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(manifest.reviews.map(({ task, verdict }) => [task, verdict]), [['T001', 'skipped'], ['T002', 'not-run']])
  assert.ok((await runEnd(result)).checks.includes('review T002: not-run (reviewer crashed)'))
})

test('loop review risk names each reason a reviewer should look first', () => {
  assert.deepEqual(loopReviewRisk({ files: [{ file: 'src/a.js', lines: 10 }, { file: 'src/a.test.js', lines: 5 }], touches: ['src/'] }), [])
  assert.deepEqual(loopReviewRisk({ files: [{ file: 'lib/b.js', lines: 400 }], touches: ['src/'], decided: true }), ['400 changed lines (limit 300)', 'outside touches: lib/b.js', 'no test file changed', 'autopilot decisions awaiting the owner'])
  assert.deepEqual(loopReviewRisk({ files: [{ file: 'src/a.js', lines: 1 }] }), ['touches not declared', 'no test file changed'])
})

test('--review: findings that survive two fix rounds are parked for the owner instead of a third fix', async (t) => {
  const { root } = await fixture(t, 1)
  const result = await vibeLoop(opts(root, { review: 'all' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => job.role === 'reviewer' ? review('changes_requested', [{ priority: 'P2', where: 'app.js:1', message: 'Still wrong.' }]) : completeTask(root, job.brief.taskId) })
  assert.equal(result.ok, true, result.error)
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(manifest.reviews.map(({ task, fix, parked }) => [task, fix ?? null, parked ?? false]), [['T001', 'T002', false], ['T002', 'T003', false], ['T003', null, true]])
  const { readSessions } = await import('../src/coord-doc.mjs')
  const inbox = readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).inbox
  assert.ok(inbox.some((line) => / parked T001: L3 quality ¦ .* ¦ T001: .*\[review-findings@T001\]/.test(line)), JSON.stringify(inbox))
})

const once = (seen) => async (options, job) => {
  if (job.role === 'reviewer') return job.taskId === 'T001' ? review('changes_requested', [{ priority: 'P2', where: 'app.js:1', message: 'Drops the key.' }]) : review('approved')
  seen.push(job.brief.taskId)
  return completeTask(options.targetRoot, job.brief.taskId)
}

test('a fix task takes a reserved number: one another session holds is never reused, and an unreachable remote does not stop the run', async (t) => {
  const { root } = await fixture(t, 1)
  assert.deepEqual((await reserveTaskIds({ targetRoot: root, tag: 'other', count: 2 })).ids, ['T002', 'T003'])
  const seen = [], asked = []
  const result = await vibeLoop(opts(root, { review: 'all' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }), execute: once(seen),
    reserve: async (options) => { asked.push(Boolean(options.offline)); if (!options.offline) throw new Error('remote unreachable'); return reserveTaskIds(options) } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen, ['T001', 'T004'])
  assert.deepEqual(asked, [false, true])
  // The offline number is unique in this clone although the remote cannot answer.
  await git(root, 'remote', 'add', 'origin', path.join(root, 'missing.git'))
  await assert.rejects(reserveTaskIds({ targetRoot: root, tag: 'rev01' }))
  assert.deepEqual((await reserveTaskIds({ targetRoot: root, tag: 'rev01', offline: true })).ids, ['T005'])
})

test('a merge that renumbers a fix task: the run follows the task, not the number another session now uses', async (t) => {
  const { root } = await fixture(t, 2)
  const tasks = path.join(root, 'spec/tasks'), state = path.join(root, 'spec/STATE.md'), seen = []
  let merged = false
  const result = await vibeLoop(opts(root, { review: 'all', tasks: 'T001 T002' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }), execute: once(seen),
    syncLand: async () => {
      if (merged || !(await readdir(tasks)).includes('T003.review-t001.md')) return { ok: true, action: 'none' }
      merged = true
      // Land brings another session's T003 and a T004 that waits for it; ours becomes T010.
      const fix = await readFile(path.join(tasks, 'T003.review-t001.md'), 'utf8')
      await rename(path.join(tasks, 'T003.review-t001.md'), path.join(tasks, 'T010.review-t001.md'))
      await writeFile(path.join(tasks, 'T010.review-t001.md'), fix.replace('# T003', '# T010'))
      const foreign = (id, dep) => fix.replace(/# T003.*/, `# ${id} Planned elsewhere`).replace('dep:-', `dep:${dep}`).replace(/## goal\n.*/, `## goal\nAnother goal ${id}.`)
      await writeFile(path.join(tasks, 'T003.elsewhere.md'), foreign('T003', '-'))
      await writeFile(path.join(tasks, 'T004.elsewhere.md'), foreign('T004', 'T003'))
      await writeFile(state, (await readFile(state, 'utf8')).replace(/^\| T003 \|.*$/m, (row) => [row.replace('T003', 'T010'), '| T003 | Planned elsewhere | ARCH | - | todo |', '| T004 | Planned elsewhere | ARCH | T003 | todo |'].join('\n')))
      await git(root, 'add', '-A', 'spec'); await git(root, 'commit', '-qm', 'merge land')
      return { ok: true, action: 'merge', land: 'main', merged: await git(root, 'rev-parse', 'HEAD') }
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen, ['T001', 'T010', 'T002'])
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual([...manifest.scope].sort(), ['T001', 'T002', 'T010'])
  assert.ok((await readdir(tasks)).includes('T003.elsewhere.md'))
})

// Runs one reviewed task, then a second unit. The first review does `meddle` and answers `receipt`.
async function meddled(t, meddle, receipt = review('changes_requested', [{ priority: 'P1', where: 'app.js:1', message: 'Wrong.' }])) {
  const { root } = await fixture(t, 2)
  const starts = []
  let reviewed
  const result = await vibeLoop(opts(root, { review: 'all' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role !== 'reviewer') {
        starts.push([job.brief.taskId, await git(root, 'symbolic-ref', 'HEAD'), await git(root, 'rev-parse', 'HEAD'), await git(root, 'status', '--porcelain', '--', 'app.js', 'review.txt', 'notes.txt')])
        return completeTask(root, job.brief.taskId)
      }
      if (job.taskId !== 'T001') return review('approved')
      reviewed = { commit: job.commit, branch: await git(root, 'symbolic-ref', 'HEAD') }
      await meddle(root)
      return receipt
    } })
  assert.equal(result.ok, true, result.error)
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  return { root, result, manifest, starts, reviewed, first: manifest.reviews[0] }
}
async function commitAs(root, name) {
  await writeFile(path.join(root, name), `${name}\n`)
  await git(root, 'add', name)
  await git(root, 'commit', '-q', '-m', `reviewer ${name}`)
  return git(root, 'rev-parse', 'HEAD')
}
// The review did not count, its work is on the ref, and the next unit started from the reviewed commit.
async function assertSetBack({ root, manifest, starts, reviewed, first, result }, commits, files = []) {
  assert.equal(first.verdict, 'not-run', JSON.stringify(first))
  assert.match(first.ref, /^refs\/gusta\/units\/rev01\/.+-review$/)
  assert.ok(first.reason.includes(first.ref), first.reason)
  assert.equal(first.fix, undefined)
  assert.deepEqual(starts.map(([task]) => task), ['T001', 'T002'])
  // Nothing but a spec commit may sit between the reviewed commit and the next unit.
  const [, branch, head, left] = starts[1]
  assert.deepEqual([branch, left], [reviewed.branch, ''])
  await git(root, 'merge-base', '--is-ancestor', reviewed.commit, head)
  assert.equal(await git(root, 'diff', '--name-only', reviewed.commit, head, '--', '.', ':(exclude)spec/'), '')
  for (const commit of commits) await assert.rejects(git(root, 'merge-base', '--is-ancestor', commit, head))
  for (const commit of commits) await git(root, 'merge-base', '--is-ancestor', commit, first.ref)
  for (const file of files) assert.equal(await git(root, 'show', `${first.ref}:${file}`), file)
  assert.equal(manifest.reviews.length, 2)
  assert.ok((await runEnd(result)).checks.some((line) => line.startsWith('review T001: not-run') && line.includes(first.ref)))
}

test('a commit of a reviewer goes to a local ref with its uncommitted files; the review is not run', async (t) => {
  let commit
  const run = await meddled(t, async (root) => { commit = await commitAs(root, 'review.txt'); await writeFile(path.join(root, 'notes.txt'), 'notes.txt\n') })
  await assertSetBack(run, [commit], ['review.txt', 'notes.txt'])
})

test('a reviewer that switches the branch or detaches HEAD is put back, its commits kept', async (t) => {
  for (const meddle of [
    async (root, made) => { await git(root, 'checkout', '-q', '-b', 'elsewhere'); made.push(await commitAs(root, 'review.txt')) },
    async (root, made) => { await git(root, 'checkout', '-q', '--detach'); made.push(await commitAs(root, 'review.txt')) },
    // Only a switch: nothing of the reviewer's own to keep.
    async (root) => { await git(root, 'checkout', '-q', '-b', 'older', 'HEAD~1') },
    // A commit on the loop's branch, then away from it.
    async (root, made) => { made.push(await commitAs(root, 'review.txt')); await git(root, 'checkout', '-q', '-b', 'away', 'HEAD~1'); await writeFile(path.join(root, 'notes.txt'), 'notes.txt\n') },
  ]) {
    const made = []
    const run = await meddled(t, (root) => meddle(root, made))
    await assertSetBack(run, made)
  }
})

test('a failed or stopped reviewer that committed is set back the same way', async (t) => {
  for (const receipt of [{ exitCode: 1, result: null, error: 'reviewer crashed' }, { exitCode: 1, result: null, stopped: 'timeout' }]) {
    let commit
    const run = await meddled(t, async (root) => { commit = await commitAs(root, 'review.txt') }, receipt)
    await assertSetBack(run, [commit])
  }
})

test('files a reviewer only changed are set aside and its verdict counts', async (t) => {
  const { root, first, starts, reviewed } = await meddled(t, async (root) => { await writeFile(path.join(root, 'app.js'), 'changed\n') })
  assert.equal(first.verdict, 'changes_requested')
  assert.equal(first.fix, 'T003')
  assert.equal(first.ref, undefined)
  assert.deepEqual([starts[1][1], starts[1][3]], [reviewed.branch, ''])
  const [ref] = (await git(root, 'for-each-ref', '--format=%(refname)', 'refs/gusta/units/rev01')).split('\n')
  assert.match(ref, /-review$/)
  assert.equal(await git(root, 'show', `${ref}:app.js`), 'changed')
})

// Runs T001, planned with `run`, through two rounds of requested changes, on a tool routed by difficulty.
// Answers the route of each unit, and the quote-line run: and lint errors of each fix task as its unit starts.
async function fixRounds(t, run, options = {}) {
  const { root } = await fixture(t, 1), folder = path.join(root, 'spec/tasks'), units = []
  const file = path.join(folder, 'T001.example.md')
  if (run) await writeFile(file, (await readFile(file, 'utf8')).replace('touches:src/', `touches:src/ | run:${run}`))
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n- agents-models: claude:difficulty\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan')
  const claude = { installed: true, loggedIn: true, models: ['haiku', 'sonnet', 'opus'].map((model) => ({ model, efforts: ['low', 'medium', 'high'], context: null })) }
  const result = await vibeLoop({ targetRoot: root, tag: 'rev01', maxUnits: 6, review: 'all', ...options }, { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    catalog: () => buildCatalog({ claude }, ['claude']),
    execute: async (_options, job) => {
      if (job.role === 'reviewer') return review('changes_requested', [{ priority: 'P2', where: 'app.js:1', message: 'Still wrong.' }])
      const id = job.brief.taskId, { tool, model, effort, source } = job.route
      const text = await readFile(path.join(folder, (await readdir(folder)).find((name) => name.startsWith(`${id}.`))), 'utf8')
      units.push({ id, planned: text.match(/^> st:.*\brun:(\S+)$/m)?.[1] ?? null, route: [tool, model, effort, source], errors: id === 'T001' ? [] : (await lintSpec({ targetRoot: root })).errors.filter((error) => error.includes(id)) })
      return completeTask(root, id)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(units.map(({ id }) => id), ['T001', 'T002', 'T003'])
  assert.deepEqual(units.flatMap(({ errors }) => errors), [])
  return units
}

test('each fix task of a review carries the run: of the task it fixes, and its unit takes that route', async (t) => {
  const planned = 'claude/sonnet@medium'
  for (const { planned: run, route } of await fixRounds(t, planned)) assert.deepEqual([run, route], [planned, ['claude', 'sonnet', 'medium', 'task']])
})

test('a fix task has no run: when the reviewed task has none', async (t) => {
  const [, ...fixes] = await fixRounds(t, null)
  assert.deepEqual(fixes.map(({ planned, route }) => [planned, route.at(-1)]), [['-', 'default'], ['-', 'default']])
})

test('a pinned run writes the planned run: into the fix task, not the pin, and its unit runs on the pin', async (t) => {
  const planned = 'claude/sonnet@medium'
  for (const { planned: run, route } of await fixRounds(t, planned, { provider: 'claude', model: 'haiku', effort: 'low' })) assert.deepEqual([run, route], [planned, ['claude', 'haiku', 'low', 'explicit']])
})

const quiet = { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }) }
const handOn = (id, outcome = 'continue') => ({ exitCode: 0, result: { kind: 'task', id, outcome, pushed: false, next: 'the rest' } })
async function put(root, file, text, message = file) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true })
  await writeFile(path.join(root, file), text)
  await git(root, 'add', file); await git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}
// Runs the units of T001 in order, one entry of `steps` each, and gathers what the reviewer was given.
const stepped = (root, steps, seen, verdict = review('approved')) => async (options, job) => {
  if (job.role === 'reviewer') { seen.jobs.push(job); return job.taskId === 'T001' ? verdict : review('approved') }
  if (job.brief.taskId !== 'T001') return completeTask(root, job.brief.taskId, 'src/other.test.js')
  seen.starts.push(await git(root, 'rev-parse', 'HEAD'))
  return steps.shift()(job)
}
const manifestOf = async (result) => JSON.parse(await readFile(result.manifest, 'utf8'))

test('a task that one unit continues and the next completes is reviewed from the commit before its first unit', async (t) => {
  const { root } = await fixture(t, 1), seen = { jobs: [], starts: [] }
  const result = await vibeLoop(opts(root, { review: 'all' }), { ...quiet, execute: stepped(root, [
    async () => { await put(root, 'src/first.js', '1\n'); return handOn('T001') },
    async () => completeTask(root, 'T001', 'src/second.js'),
  ], seen) })
  assert.equal(result.ok, true, result.error)
  assert.equal(seen.jobs.length, 1)
  const [job] = seen.jobs
  assert.deepEqual([job.baseCommit, job.commit, job.ranges], [seen.starts[0], await git(root, 'rev-parse', 'HEAD'), undefined])
  const manifest = await manifestOf(result)
  assert.deepEqual([manifest.reviews[0].base, manifest.reviews[0].commit], [job.baseCommit, job.commit])
  // The verdict settles the parts.
  assert.deepEqual(manifest.taskParts, {})
})

test('a later run reviews every part of the task, without the commits of others and the merges between and inside its units', async (t) => {
  const { root } = await fixture(t, 1), seen = { jobs: [], starts: [] }
  await git(root, 'branch', 'elsewhere')
  const mergeOther = async (file) => {
    const branch = await git(root, 'symbolic-ref', '--short', 'HEAD')
    await git(root, 'checkout', '-q', 'elsewhere'); await put(root, file, 'other\n')
    await git(root, 'checkout', '-q', branch); await git(root, 'merge', '-q', '--no-ff', '--no-edit', 'elsewhere')
  }
  // The first run has no reviews, and its unit ends with a failure after a commit.
  const first = await vibeLoop(opts(root, { maxUnits: 1 }), { ...quiet, execute: stepped(root, [
    async () => { await put(root, 'src/first.js', '1\n'); return { exitCode: 1, result: null, error: 'crashed' } },
  ], seen) })
  assert.equal((await manifestOf(first)).taskParts.T001.parts.length, 1)
  await put(root, 'src/foreign-task.js', 'T900\n', 'T900 done')
  await mergeOther('src/merged-between.js')
  const result = await vibeLoop(opts(root, { review: 'all' }), { ...quiet, execute: stepped(root, [
    async () => { await put(root, 'src/second.js', '2\n'); await mergeOther('src/merged-inside.js'); return completeTask(root, 'T001', 'src/third.js') },
  ], seen, review('changes_requested', [{ priority: 'P1', where: 'src/first.js:1', message: 'Wrong.' }])) })
  assert.equal(result.ok, true, result.error)
  const job = seen.jobs.find(({ taskId }) => taskId === 'T001')
  assert.equal(job.ranges.length, 3)
  assert.deepEqual([job.baseCommit, job.commit], [seen.starts[0], job.ranges.at(-1).head])
  const files = await Promise.all(job.ranges.map(({ base, head }) => git(root, 'diff', '--name-only', base, head, '--', 'src')))
  assert.deepEqual(files, ['src/first.js', 'src/second.js', 'src/third.js'])
  const [entry] = (await manifestOf(result)).reviews
  assert.deepEqual(entry.ranges, job.ranges)
  const fix = await readFile(path.join(root, 'spec/tasks/done', (await readdir(path.join(root, 'spec/tasks/done'))).find((name) => name.startsWith(`${entry.fix}.`))), 'utf8')
  for (const { base, head } of job.ranges) assert.ok(fix.includes(`${base.slice(0, 12)}..${head.slice(0, 12)}`), fix)
})

test('--review risky counts the risk over all parts of the task and the decisions of all its units', async (t) => {
  const { root } = await fixture(t, 1), seen = { jobs: [], starts: [] }
  const result = await vibeLoop(opts(root, { review: 'risky' }), { ...quiet, execute: stepped(root, [
    async () => {
      await put(root, 'src/a.test.js', 'x\n'.repeat(200))
      await vibeInbox({ targetRoot: root, step: 'add', kind: 'decided', ref: ['T001'], about: 'upkeep', why: 'why', result: 'result', detail: 'detail' })
      return handOn('T001')
    },
    async () => { await put(root, 'src/b.js', 'x\n'.repeat(150)); return completeTask(root, 'T001', 'src/c.js') },
  ], seen) })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.jobs.map(({ risk }) => risk.reasons), [['351 changed lines (limit 300)', 'autopilot decisions awaiting the owner']])
})

test('a part that a rewritten branch no longer holds is left out and named', async (t) => {
  const { root } = await fixture(t, 1), seen = { jobs: [], starts: [] }
  let dropped
  const result = await vibeLoop(opts(root, { review: 'all' }), { ...quiet, execute: stepped(root, [
    async () => { dropped = await put(root, 'src/first.js', '1\n'); return handOn('T001') },
    async () => { await git(root, 'commit', '-q', '--amend', '-m', 'rewritten'); return completeTask(root, 'T001', 'src/second.js') },
  ], seen) })
  assert.equal(result.ok, true, result.error)
  const [entry] = (await manifestOf(result)).reviews
  assert.deepEqual([entry.base, entry.verdict, entry.lost], [seen.starts[0], 'approved', [{ base: seen.starts[0], head: dropped }]])
  assert.ok((await runEnd(result)).checks.includes(`review T001: commits left out, no longer on the branch: ${seen.starts[0].slice(0, 12)}..${dropped.slice(0, 12)}`))
})

test('a unit that amends only the last commit of an earlier unit leaves the commits before it in the review', async (t) => {
  const { root } = await fixture(t, 1), seen = { jobs: [], starts: [] }
  let kept, dropped
  const result = await vibeLoop(opts(root, { review: 'all' }), { ...quiet, execute: stepped(root, [
    async () => { kept = await put(root, 'src/first.js', '1\n'); dropped = await put(root, 'src/second.js', '2\n'); return handOn('T001') },
    async () => { await git(root, 'commit', '-q', '--amend', '-m', 'rewritten'); return completeTask(root, 'T001', 'src/third.js') },
  ], seen) })
  assert.equal(result.ok, true, result.error)
  const [job] = seen.jobs, [entry] = (await manifestOf(result)).reviews
  assert.deepEqual([job.baseCommit, job.ranges, entry.lost], [seen.starts[0], undefined, [{ base: kept, head: dropped }]])
  assert.deepEqual((await git(root, 'diff', '--name-only', job.baseCommit, job.commit, '--', 'src')).split('\n'), ['src/first.js', 'src/second.js', 'src/third.js'])
})
