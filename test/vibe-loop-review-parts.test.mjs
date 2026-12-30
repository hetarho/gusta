import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, runEnd } from './helpers/vibe-fixture.mjs'
import { opts, completeTask, review, quiet } from './helpers/review-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'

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
