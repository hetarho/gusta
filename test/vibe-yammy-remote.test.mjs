import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, configure, execute, git } from './helpers/vibe-fixture.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { vibeYammy } from '../src/vibe-yammy.mjs'
import { contractHash, recordAttempt } from '../skills/gusta-self-improve-remote/scripts/experiment.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'
import { toolkitAdd } from '../src/toolkit.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
// Two clones of one remote: the device a run starts on and the one it goes on from.
async function devices(t, settings = []) {
  const { root: a, temporary } = await fixture(t, 0)
  const origin = path.join(temporary, 'bare.git'), b = path.join(temporary, 'other')
  await vibeSettings({ targetRoot: a, set: ['land=main', 'agents=codex', 'version=off', 'yammy-hours=1.5', 'yammy-level=design', ...settings] })
  await git(a, 'add', '.'); await git(a, 'commit', '-qm', 'settings')
  await execute('git', ['init', '-q', '--bare', '-b', 'main', origin])
  await git(a, 'remote', 'add', 'origin', origin); await git(a, 'push', '-q', 'origin', 'main')
  await execute('git', ['clone', '-q', origin, b]); await configure(b, temporary)
  const on = (root) => (step, options = {}, injected) => vibeYammy({ tag: 'run01', step, targetRoot: root, ...options }, injected)
  return { a, b, origin, temporary, onA: on(a), onB: on(b) }
}
const commit = async (root, name, text = name) => { await writeFile(path.join(root, name), text); await git(root, 'add', '.'); await git(root, 'commit', '-qm', name) }
async function review(temporary, item, name) {
  await commit(item.targetRoot, name)
  const file = path.join(temporary, `${name}.json`)
  await writeFile(file, JSON.stringify({ head: await git(item.targetRoot, 'rev-parse', 'HEAD'), title: name, evidence: 'measured', checks: 'fast check', author: 'writer', reviewer: 'checker', passed: true, verdict: 'approved', level: 'performance' }))
  return file
}
// The run's remote copy and the catalog a person picks from.
const copies = async (origin) => (await git(origin, 'for-each-ref', '--format=%(refname)', 'refs/gusta/')).split('\n').filter(Boolean)
const catalog = (origin) => git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/yammy/')
const RECORD = 'refs/gusta/yammy/run01/record'

test('a run stopped on one device goes on from another, and unreviewed work is never offered for selection', async (t) => {
  const { b, origin, temporary, onA, onB } = await devices(t)
  const one = await onA('open')
  assert.deepEqual([one.published.pushed, one.published.remote], [true, 'origin'])
  await commit(one.targetRoot, 'half.txt')
  await writeFile(path.join(one.targetRoot, 'loose.txt'), 'not committed')
  const two = await onA('next', { reason: 'no time to review' })
  assert.deepEqual([two.item, two.published.pushed], [2, true])
  // The candidate left unreviewed is on the remote with the file it had not committed, outside the catalog.
  assert.equal(await git(origin, 'show', 'refs/gusta/yammy/run01/1:half.txt'), 'half.txt')
  assert.equal(await git(origin, 'show', 'refs/gusta/yammy/run01/1:loose.txt'), 'not committed')
  assert.equal(await catalog(origin), ''); assert.deepEqual((await onB('list')).candidates, [])
  // What only the first device can use stays on it.
  const shared = await git(origin, 'show', `${RECORD}:record.json`)
  assert.ok(!shared.includes(temporary)); assert.match(shared, /"no time to review"/)
  // The session dies in the second candidate. The conversation that takes it up again opens the same tag.
  await commit(two.targetRoot, 'two.txt')
  assert.equal((await onA('open')).published.pushed, true)

  // A device that does not know the tag finds the run beside the candidates, never among them.
  assert.deepEqual(await vibeYammy({ step: 'list', targetRoot: b }).then((listed) => [listed.candidates, listed.runs]),
    [[], [{ tag: 'run01', item: 2, deadline: one.deadline, closed: false, next: 'vibe yammy open --tag run01' }]])
  await assert.rejects(onB('status'), /이 clone에 없고 원격 origin에 있습니다\. vibe yammy open --tag run01/)
  await assert.rejects(onB('next', { reason: 'skip' }), /vibe yammy open --tag run01/)
  const resumed = await onB('open', { hours: 9 })
  assert.deepEqual([resumed.resumed, resumed.item, resumed.deadline, resumed.base, resumed.canStart, resumed.published.pushed], ['origin', 2, one.deadline, one.base, true, true])
  assert.ok(resumed.targetRoot.startsWith(path.join(temporary, '.gusta-worktrees', 'other-')))
  assert.equal(await readFile(path.join(resumed.targetRoot, 'two.txt'), 'utf8'), 'two.txt')
  const saved = await onB('save', { file: await review(temporary, resumed, 'reviewed.txt') })
  assert.deepEqual([saved.sessionBranch.pushed, saved.published.pushed], [true, true])
  // Reviewed: it is in the catalog and no longer among the copies of work in progress.
  assert.equal(await git(origin, 'rev-parse', 'refs/heads/yammy/run01/2'), saved.saved)
  assert.deepEqual(await copies(origin), ['refs/gusta/yammy/run01/1', RECORD])
  assert.deepEqual((await onB('list')).candidates.map((candidate) => candidate.commit), [saved.saved])

  // Back on the first device: it changes nothing before it has the other's record, then goes on from it.
  await assert.rejects(onA('next'), /다른 기기가 실행 run01를 이어 갔거나 마감했습니다\. vibe yammy open --tag run01/)
  const back = await onA('open')
  assert.deepEqual([back.resumed, back.saved, back.targetRoot], ['origin', saved.saved, two.targetRoot])
  assert.equal(await git(two.targetRoot, 'rev-parse', 'HEAD'), saved.saved)
  assert.equal((await onA('next')).item, 3)
  // Closing keeps what nobody reviewed on the remote: the first candidate and the record that explains it.
  const closed = await onA('close')
  assert.deepEqual([closed.ok, closed.incomplete, closed.published.pushed], [true, false, true])
  assert.deepEqual(await copies(origin), ['refs/gusta/yammy/run01/1', RECORD])
  assert.deepEqual([(await onB('open')).closed, (await onB('list')).candidates.length], [true, 1])
})

test('a closed run that left nothing unreviewed removes its copy and keeps the catalog', async (t) => {
  const { origin, temporary, onA, onB } = await devices(t)
  const one = await onA('open')
  assert.deepEqual(await copies(origin), ['refs/gusta/yammy/run01/1', RECORD])
  const saved = await onA('save', { file: await review(temporary, one, 'fast.txt') })
  assert.deepEqual(await copies(origin), [RECORD])
  const closed = await onA('close')
  assert.deepEqual([closed.ok, closed.incomplete, closed.remoteCopy, closed.published], [true, false, { removed: [RECORD] }, undefined])
  assert.deepEqual(await copies(origin), [])
  assert.equal(await git(origin, 'rev-parse', 'refs/heads/yammy/run01/1'), saved.saved)
  // Opening it again here does not bring the copy back, and another device cannot start over under its tag.
  assert.equal((await onA('open')).closed, true); assert.deepEqual(await copies(origin), [])
  assert.deepEqual(await onB('list').then((listed) => [listed.candidates.length, listed.runs]), [1, undefined])
  await assert.rejects(onB('open'), /같은 이름의 원격 후보/)
})

test('a device that takes over after a reviewed save gets it from the catalog and starts the next candidate', async (t) => {
  const { origin, temporary, onA, onB } = await devices(t)
  const saved = await onA('save', { file: await review(temporary, await onA('open'), 'fast.txt') })
  const there = await onB('open')
  assert.deepEqual([there.resumed, there.item, there.saved, there.sessionBranch.pushed, there.canStart], ['origin', 1, saved.saved, true, true])
  assert.equal(await git(there.targetRoot, 'rev-parse', 'HEAD'), saved.saved)
  const next = await onB('next')
  assert.deepEqual([next.item, next.base, next.published.pushed], [2, saved.base, true])
  assert.deepEqual(await copies(origin), ['refs/gusta/yammy/run01/2', RECORD])
})

test('a step refused at the deadline and the close after it leave the unfinished candidate on the remote', async (t) => {
  const { origin, onA, onB } = await devices(t)
  let time = Date.now()
  const clock = { now: () => time }
  const one = await onA('open', {}, clock)
  await commit(one.targetRoot, 'work.txt')
  time += 2 * 3600000
  await assert.rejects(onA('next', { reason: 'late' }, clock), (error) => {
    assert.match(error.message, /마감/); assert.ok(error.details.includes('remote copy: pushed to origin'))
    return true
  })
  assert.equal(await git(origin, 'show', 'refs/gusta/yammy/run01/1:work.txt'), 'work.txt')
  await writeFile(path.join(one.targetRoot, 'late.txt'), 'after the deadline')
  const closed = await onA('close', {}, clock)
  assert.deepEqual([closed.incomplete, closed.published.pushed], [true, true])
  assert.equal(await git(origin, 'show', 'refs/gusta/yammy/run01/1:late.txt'), 'after the deadline')
  assert.match(await git(origin, 'show', `${RECORD}:record.json`), /"closed": true/)
  // Another device gets the closed run and the work it stopped in; nothing of it is a candidate.
  const there = await onB('open', {}, clock)
  assert.deepEqual([there.closed, there.canStart], [true, false])
  assert.equal(await readFile(path.join(there.targetRoot, 'late.txt'), 'utf8'), 'after the deadline')
  assert.deepEqual((await onB('list')).candidates, [])
})

test('a device never replaces a record another device made after the one it last saw', async (t) => {
  const { origin, onA, onB } = await devices(t)
  const one = await onA('open')
  await onB('open')
  assert.equal((await onB('next', { reason: 'nothing found' })).published.pushed, true)
  const theirs = await git(origin, 'rev-parse', RECORD)
  // The first device went on without seeing that: its work stays here and the remote record stays theirs.
  await commit(one.targetRoot, 'apart.txt')
  const closed = await onA('close')
  assert.deepEqual(closed.published, { pushed: false, reason: 'remote-ahead', remote: 'origin', refs: [RECORD], next: 'vibe yammy open --tag run01' })
  assert.equal(await git(origin, 'rev-parse', RECORD), theirs)
  await assert.rejects(onA('open'), /따로 이어 갔습니다\. 다른 기기의 기록은 덮어쓰지 않습니다/)
  assert.equal(await git(origin, 'rev-parse', RECORD), theirs)
})

test('SETTINGS session-push false keeps the run on this device and every step says so', async (t) => {
  const { origin, onA, onB } = await devices(t, ['session-push=false'])
  const local = { pushed: false, reason: 'push-disabled', remote: 'origin' }
  const one = await onA('open')
  assert.deepEqual(one.published, local)
  await commit(one.targetRoot, 'half.txt')
  assert.deepEqual((await onA('next', { reason: 'later' })).published, local)
  assert.deepEqual((await onA('close')).published, local)
  assert.deepEqual(await copies(origin), [])
  await assert.rejects(onB('status'), /이 clone에 실행 기록이 없습니다/)
})

test('the experiment journal goes on from another device with its baseline chain, and neither side loses a line', async (t) => {
  const { a, b, origin, temporary } = await devices(t)
  const contract = { schemaVersion: 1, metric: { name: 'elapsed', unit: 'ms', direction: 'lower' }, minImprovementPct: 5, minSamples: 3, expectedWork: 100,
    harness: 'harness-v1', workload: 'fixed-input', environment: 'same-runtime', regressionGate: 'behavior-v1' }
  const side = (commit, values) => ({ commit: commit.repeat(40), contractHash: contractHash(contract), evidence: ['raw.json'], samples: values.map((value) => ({ value, workCount: 100, errorCount: 0, correct: true })) })
  const attempt = (id, from, to, values) => ({ schemaVersion: 1, id, hypothesis: 'Reuse setup', premise: 'Setup dominates', baseline: side(from, [99, 100, 101]), candidate: side(to, values), gate: { passed: true, evidence: ['checks.log'] } })
  const sync = (root, file) => vibeYammy({ step: 'journal', targetRoot: root, file })
  const here = path.join(temporary, 'artifacts a', 'slow-path.jsonl'), there = path.join(temporary, 'artifacts b', 'slow-path.jsonl')
  assert.deepEqual((await sync(a, here)).published, { pushed: false, reason: 'no-journal', remote: 'origin' })
  assert.equal((await recordAttempt(here, contract, attempt('first', 'a', 'b', [79, 80, 81]))).verdict, 'keep')
  // As the recorder's result names it: the command, run in the project.
  const up = JSON.parse((await execute(process.execPath, [cli, 'vibe', 'yammy', 'journal', '--file', here, '--json'], { cwd: a })).stdout)
  assert.deepEqual([up.ok, up.journal, up.published.pushed, up.published.lines], [true, here, true, 1])
  assert.equal(await git(origin, 'show', 'refs/gusta/journal/slow-path:journal.jsonl'), (await readFile(here, 'utf8')).trim())

  // The other device has no file: it gets the remote's, and the next attempt must start from the kept candidate.
  const down = await sync(b, there)
  assert.deepEqual([down.published.restored, await readFile(there, 'utf8')], [1, await readFile(here, 'utf8')])
  await assert.rejects(recordAttempt(there, contract, attempt('stale', 'a', 'c', [59, 60, 61])), /Baseline is not the recorded best candidate/)
  assert.equal((await recordAttempt(there, contract, attempt('second', 'b', 'c', [59, 60, 61]))).verdict, 'keep')
  assert.equal((await sync(b, there)).published.lines, 2)
  assert.equal((await sync(a, here)).published.restored, 1)

  // Each device records an attempt the other lacks: the later one to arrive is refused and no file or copy changes.
  await recordAttempt(there, contract, attempt('third-b', 'c', 'd', [39, 40, 41])); await sync(b, there)
  await recordAttempt(here, contract, attempt('third-a', 'c', 'e', [39, 40, 41]))
  const mine = await readFile(here, 'utf8'), kept = await git(origin, 'rev-parse', 'refs/gusta/journal/slow-path')
  await assert.rejects(sync(a, here), /서로 다른 줄/)
  assert.deepEqual([await readFile(here, 'utf8'), await git(origin, 'rev-parse', 'refs/gusta/journal/slow-path')], [mine, kept])

  await assert.rejects(sync(a, path.join(temporary, 'notes.txt')), /\.jsonl/)
  await vibeSettings({ targetRoot: a, set: ['session-push=false'] })
  assert.deepEqual((await sync(a, here)).published, { pushed: false, reason: 'push-disabled', remote: 'origin' })
})

test('a candidate, an uncommitted file or a journal that holds a toolkit secret never leaves the device', async (t) => {
  const { a, origin, temporary, onA } = await devices(t)
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  await toolkitAdd({ path: KIT, targetRoot: a, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  await git(a, 'push', '-q', 'origin', 'main')
  const one = await onA('open')
  assert.equal(one.published.pushed, true)
  await commit(one.targetRoot, 'config.js', `export const key = '${SECRET}'\n`)
  const two = await onA('next', { reason: 'held' })
  assert.deepEqual(two.published, { pushed: false, reason: 'secret-leak', remote: 'origin', ref: 'refs/gusta/yammy/run01/1' })
  await writeFile(path.join(two.targetRoot, 'scratch.txt'), `KEY=${SECRET}\n`)
  const closed = await onA('close')
  assert.equal(closed.uncommitted, two.targetRoot)
  assert.equal(await git(two.targetRoot, 'status', '--porcelain'), '?? scratch.txt')
  const file = path.join(temporary, 'leaky.jsonl')
  await writeFile(file, `${JSON.stringify({ note: SECRET })}\n`)
  await assert.rejects(vibeYammy({ step: 'journal', targetRoot: a, file }), /secret 값/)
  assert.equal((await git(origin, 'log', '--all', '-p', '--text', '--format=%H %B')).includes(SECRET), false)
  assert.equal(await git(origin, 'for-each-ref', 'refs/gusta/journal/'), '')
})
