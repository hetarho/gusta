import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { loopReviewRisk } from '../src/vibe-loop.mjs'
import { reserveTaskIds } from '../src/vibe-plan.mjs'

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
  assert.match(await readFile(path.join(root, result.report), 'utf8'), /- review T001 \(unit 1\): changes_requested by claude.*2 findings → T003/)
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
  assert.match(await readFile(path.join(root, result.report), 'utf8'), /- review T002 \(unit 2\): not-run.*\(reviewer crashed\)/)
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
  assert.ok(inbox.some((line) => / parked T001: T001: review findings remain after 2 fix rounds/.test(line)), JSON.stringify(inbox))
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
