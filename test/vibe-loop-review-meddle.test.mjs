import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, runEnd } from './helpers/vibe-fixture.mjs'
import { passed, opts, completeTask, review } from './helpers/review-loop.mjs'

// Runs one reviewed task, then a second unit. The first try of the first review does `meddle` and answers `receipt`,
// and what follows approves.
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
      if (reviewed) return review('approved')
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
// The try did not count, its work is on the ref, the review ran once more, and the next unit started from the reviewed commit.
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
  assert.deepEqual(manifest.reviews.map(({ task, verdict }) => [task, verdict]), [['T001', 'not-run'], ['T001', 'approved'], ['T002', 'approved']])
  // Every try is on record, and only the last one counts.
  assert.deepEqual([(await runEnd(result)).checks.filter((line) => line.startsWith('review ')), manifest.continuation.blocking?.filter((line) => line.startsWith('reviews')) ?? []], [[], []])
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
  for (const receipt of [{ exitCode: 1, result: null, error: 'reviewer crashed' }, { exitCode: 1, result: null, stopped: 'unit-timeout' }]) {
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
