import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { completeTask, review } from './helpers/review-loop.mjs'
import { record, vanish, resume } from './helpers/restart-loop.mjs'
import { leakedCommits, leakedFiles } from '../src/secret-guard.mjs'
import { redactSecrets } from '../src/toolkit-secrets.mjs'

// What a unit that a restart or a termination signal ended left committed: its secret values and its closed task.
// A guard that knows one value, without the kit that a project installs for it.
const VALUE = 'fixture-secret-0123456789-abcdef'
const secrets = async (root) => {
  const known = [{ id: 'api', value: VALUE }], redact = (text) => redactSecrets(text, known)
  return { names: ['API_KEY'], env: {}, redact, scrub: (value) => value, commits: (from, to) => leakedCommits(root, from, to, known), files: () => leakedFiles(root, known),
    redactFile: async (file) => writeFile(file, redact(await readFile(file, 'utf8'))), exceeded: async () => [] }
}
const history = (root, ref = 'HEAD') => git(root, 'log', '-p', '--format=%B', ref)

test('work of a cut unit that holds a secret value is set aside before a reviewer or another unit sees it', async (t) => {
  for (const place of ['commit', 'file']) {
    const { root } = await fixture(t, 2), options = { provider: 'claude', review: 'all' }
    let log
    await vanish(root, options, async (job, directory, left) => {
      if (place === 'commit') { await writeFile(path.join(root, 'key.js'), `// ${VALUE}\n`); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'key') }
      await completeTask(root, job.brief.taskId)
      if (place === 'file') await writeFile(path.join(root, 'key.js'), `// ${VALUE}\n`)
      log = path.join(directory, `${left.openUnit.dispatch}.log`)
      await writeFile(log, `using ${VALUE}\n`)
    })
    // A start that cannot load the guard leaves the unit to the next start.
    await assert.rejects(resume(root, options, () => assert.fail('no unit'), { secrets: async () => { throw new Error('kit unreadable') } }), /kit unreadable/)
    assert.equal((await record(root)).openUnit.task, 'T001')
    const seen = []
    const next = await resume(root, options, async (job) => {
      seen.push([job.role, job.taskId ?? job.brief.taskId])
      assert.doesNotMatch(await history(root), new RegExp(VALUE))
      return job.role === 'reviewer' ? review('approved') : completeTask(root, job.brief.taskId)
    }, { secrets })
    assert.deepEqual(seen, [['unit', 'T002'], ['reviewer', 'T002']], next.error)
    const [leak] = next.secretLeaks
    assert.deepEqual([leak.task, leak.files, leak.parked, next.continuation.kind], ['T001', ['key.js'], true, 'user'], place)
    assert.match(await history(root, leak.ref), new RegExp(VALUE))
    assert.match(await git(root, 'show', 'gusta:SESSIONS.md'), /parked T001:/)
    assert.equal(await readFile(log, 'utf8'), 'using [secret:api]\n')
    assert.doesNotMatch(JSON.stringify(await record(root)), new RegExp(VALUE))
  }
})

test('a secret value in the planning of a cut request ends the run before a unit', async (t) => {
  const { root, temporary, initial } = await fixture(t), requestFile = path.join(temporary, 'request.md')
  await writeFile(requestFile, 'Show the export button.\n')
  const options = { provider: 'claude', requestFile }
  await vanish(root, options, async () => { await writeFile(path.join(root, 'spec/ssot/NEXT.md'), `${VALUE}\n`); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan') })
  const next = await resume(root, options, () => assert.fail('no unit'), { secrets })
  assert.deepEqual([next.reason, next.secretLeaks.length, await git(root, 'rev-parse', 'HEAD')], ['secret-leak', 1, initial], next.error)
})

test('a task that a unit closed before a termination signal is judged and reviewed before any other work', async (t) => {
  for (const host of [true, false]) {
    const { root } = await fixture(t, 2), options = { provider: 'claude', review: 'all' }, seen = []
    const execute = async (job) => {
      seen.push([job.role, job.taskId ?? job.brief.taskId])
      if (job.role === 'reviewer') return review('approved')
      const done = await completeTask(root, job.brief.taskId)
      if (seen.length > 1) return done
      if (host) process.listeners('SIGTERM').at(-1)('SIGTERM')
      return { exitCode: 1, stopped: host ? 'signal' : null, signal: 'SIGTERM', result: null }
    }
    let last = await resume(root, options, execute)
    if (host) {
      const left = await record(root)
      assert.deepEqual([left.cutClose.task, left.recovery, left.finished, last.continuation.kind], ['T001', null, [], 'run'])
      // No verdict yet, so the line holds the merge for whoever goes on.
      assert.ok(left.openReviews.T001.lined)
      assert.match(await git(root, 'show', 'gusta:SESSIONS.md'), /parked T001:/)
      last = await resume(root, options, execute)
    }
    assert.deepEqual(seen, [['unit', 'T001'], ['reviewer', 'T001'], ['unit', 'T002'], ['reviewer', 'T002']], String(host))
    assert.deepEqual([last.ok, last.objectiveComplete, (await record(root)).finished], [true, true, ['T001', 'T002']], JSON.stringify(last.continuation))
    assert.doesNotMatch(await git(root, 'show', 'gusta:SESSIONS.md'), /parked T001:/)
  }
})
