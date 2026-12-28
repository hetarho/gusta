import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { runState, stopRun, runSummary } from '../src/chat-yammy.mjs'
import { vibeYammy } from '../src/vibe-yammy.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { SkillPackageError } from '../src/errors.mjs'
import { fixture, git, withoutAuthor } from './helpers/vibe-fixture.mjs'

const deadline = '2030-01-02T03:04:05.000Z'
const run = fields => ({ tag: 'run01', item: 3, saved: false, closed: false, deadline, root: '/private/candidate', source: '/private/checkout',
  deferred: [{ branch: 'yammy/run01/2', reason: 'no evidence' }], ...fields })

// The CLI as the module calls it. `works` maps a work name to its `work run --status` result.
function commands({ record = run(), works = {}, candidates = [], list } = {}) {
  const calls = []
  return {
    calls,
    deps: {
      record: async () => record,
      yammy: async ({ targetRoot, ...options }) => {
        calls.push(['yammy', options.step, options.tag])
        if (options.step === 'status') return { closed: record.closed, deadline: record.deadline, item: record.item, targetRoot: '/private/candidate', branch: 'yammy/run01/3' }
        if (options.step === 'list') return list ? list() : { candidates }
        return { ok: true, targetRoot: '/private/candidate' }
      },
      work: async ({ work, status, stop }) => {
        calls.push(['work', status ? 'status' : stop ? 'stop' : 'run', work])
        const result = works[work]
        if (!result || stop && !result.running) throw new SkillPackageError('not running: ' + work)
        return result
      },
      guard: async () => text => { if (text.includes('held-secret')) throw new SkillPackageError('secret') },
    },
  }
}
const running = { running: true, log: '/private/run.log', pid: 42, dispatches: [{ taskId: 'T001', role: 'worker', log: '/private/T001.log', provider: 'codex' }] }
const stopped = { running: false, state: 'stopped', log: '/private/run.log', dispatches: [] }
const at = { root: '/checkout', tag: 'run01' }

test('a run works while its Yammy run is open or a reported work run is active', async () => {
  const open = commands()
  assert.deepEqual(await runState(at, open.deps), { working: true, deadline, saved: 1, held: 1, step: '#3' })
  assert.deepEqual(open.calls, [['yammy', 'status', 'run01']])

  const delegated = commands({ record: run({ closed: true, saved: 'a'.repeat(40) }), works: { fast: running, done: stopped } })
  const state = await runState({ ...at, works: ['done', 'fast', 'gone'] }, delegated.deps)
  assert.deepEqual(state, { working: true, deadline, saved: 2, held: 1, step: 'T001 worker' })
  assert.doesNotMatch(JSON.stringify(state), /private|log|codex/)

  const ended = commands({ record: run({ closed: true }), works: { done: stopped } })
  assert.equal((await runState({ ...at, works: ['done', 'gone'] }, ended.deps)).working, false)

  // No record on this machine: there is no Yammy run to ask about.
  const absent = commands({ record: null })
  assert.deepEqual(await runState(at, absent.deps), { working: false, deadline: null, saved: 0, held: 0, step: '' })
  assert.deepEqual(absent.calls, [])

  // A failure that says nothing about the run never ends it.
  const broken = commands({ record: run({ closed: true }) })
  await assert.rejects(runState({ ...at, works: ['fast'] }, { ...broken.deps, work: async () => { throw new TypeError('broken') } }), /broken/)
})

test('Stop ends the reported work runs and closes the Yammy run once', async () => {
  const open = commands({ works: { fast: running, done: stopped } })
  await stopRun({ ...at, works: ['fast', 'done', 'gone'] }, open.deps)
  assert.deepEqual(open.calls, [['work', 'stop', 'fast'], ['work', 'stop', 'done'], ['work', 'stop', 'gone'], ['yammy', 'close', 'run01']])

  const closed = commands({ record: run({ closed: true }), works: { fast: running } })
  await stopRun({ ...at, works: ['fast'] }, closed.deps)
  assert.deepEqual(closed.calls, [['work', 'stop', 'fast']])

  const refused = commands()
  await assert.rejects(stopRun(at, { ...refused.deps, yammy: async () => { throw new SkillPackageError('design mode') } }), /design mode/)
})

test('the summary lists saved candidates, held items and the choice without paths, logs or commands', async () => {
  const commit = 'b'.repeat(40)
  const candidates = [
    { branch: 'yammy/run01/1', commit, title: 'Cache\nthe parsed spec\u001b[31m in src/spec-lint.mjs', level: 'performance', checks: 'npm test --private', evidence: '/private/bench.log', author: 'writer', remote: 'origin' },
    { commit, title: 'Read /home/someone/project/notes.md and C:\\Users\\someone\\a.txt and ~/secret/b', level: 'quality' },
    { commit, title: 'uses held-secret', level: 'quality' },
  ]
  const record = run({ closed: true, item: 4, unfinished: true, deferred: [{ branch: 'yammy/run01/2', reason: 'failed in /tmp/work/run.log' }] })
  const summary = await runSummary(at, commands({ record, candidates }).deps)
  assert.deepEqual(summary, {
    choice: 'yammy:run01',
    saved: [{ title: 'Cache the parsed spec in src/spec-lint.mjs', level: 'performance', commit }, { title: 'Read … and … and …', level: 'quality', commit }, { title: '', level: 'quality', commit }],
    held: [{ item: 2, reason: 'failed in …' }, { item: 4 }],
  })
  assert.doesNotMatch(JSON.stringify(summary), /private|someone|npm test|bench|writer|origin|held-secret/)

  const offline = await runSummary(at, commands({ list: () => { throw new SkillPackageError('unreachable') } }).deps)
  assert.deepEqual(offline, { choice: 'yammy:run01', saved: [], held: [{ item: 2, reason: 'no evidence' }], unavailable: true })
})

test('the real CLI records say when a run works, stop it and keep its saved candidate', async t => {
  const { root, temporary } = await fixture(t, 0)
  const config = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => config === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = config)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'agents=codex', 'version=off', 'yammy-hours=1', 'yammy-level=design'] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const yammy = (step, options) => vibeYammy({ targetRoot: root, tag: 'run01', step, ...options }, { env: {} })
  const first = await yammy('open')
  const query = { root, tag: 'run01', works: ['never-started'] }
  assert.deepEqual(await runState(query), { working: true, deadline: first.deadline, saved: 0, held: 0, step: '#1' })

  await writeFile(path.join(first.targetRoot, 'faster.txt'), 'faster')
  await git(first.targetRoot, 'add', '.')
  await git(first.targetRoot, 'commit', '-qm', 'candidate')
  const review = path.join(temporary, 'review.json')
  await writeFile(review, JSON.stringify({ head: await git(first.targetRoot, 'rev-parse', 'HEAD'), title: 'Faster start', evidence: 'measured',
    checks: 'fast check', author: 'writer', reviewer: 'checker', passed: true, verdict: 'approved', level: 'performance' }))
  await yammy('save', { file: review })
  const second = await yammy('next')
  await writeFile(path.join(second.targetRoot, 'unfinished.txt'), 'half')

  await stopRun(query)
  assert.deepEqual(await runState(query), { working: false, deadline: first.deadline, saved: 1, held: 1, step: '' })
  const summary = await runSummary(query)
  assert.deepEqual([summary.choice, summary.saved.map(item => item.title), summary.held], ['yammy:run01', ['Faster start'], [{ item: 2 }]])
  await stopRun(query)
})

// A project whose run has an edit no commit holds.
async function editedRun(root, tag) {
  const { targetRoot } = await vibeYammy({ targetRoot: root, tag, step: 'open' }, { env: {} })
  await writeFile(path.join(targetRoot, 'unfinished.txt'), 'half')
  return targetRoot
}
async function yammyProject(t) {
  const { root, temporary } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'agents=codex', 'version=off', 'yammy-hours=1', 'yammy-level=design'] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  return { root, temporary }
}
// A process no command prepared, as the always-on server's: its environment names no author, and Git has none in `root`.
async function unprepared(t, root, temporary) {
  const before = { ...process.env }
  const replace = env => { for (const name of Object.keys(process.env)) delete process.env[name]; Object.assign(process.env, env) }
  t.after(() => replace(before))
  replace({ ...await withoutAuthor(root, path.join(temporary, 'home')), XDG_CONFIG_HOME: path.join(temporary, 'config') })
}
const GUSTA = 'GUSTA <noreply@gusta.haeram.me>', OWNER = 'Test <test@example.com>'
const closing = (root, tag) => git(root, 'log', '-1', '--format=%s|%an <%ae>|%cn <%ce>', `yammy/${tag}/1`)

test('Stop in a process no command prepared commits the pending edits as GUSTA where Git has no author (ARCH-25)', async t => {
  const { root, temporary } = await yammyProject(t)
  const candidate = await editedRun(root, 'run01')
  await unprepared(t, root, temporary)

  await stopRun({ root, tag: 'run01' })
  assert.equal(await closing(root, 'run01'), `yammy run01/1: unfinished work|${GUSTA}|${GUSTA}`)
  assert.equal(await git(candidate, 'status', '--porcelain'), '')
  assert.deepEqual((await runSummary({ root, tag: 'run01' })).held, [{ item: 1 }])
  assert.doesNotMatch(await git(root, 'config', '--list', '--local'), /user\.(name|email)/)
})

test('the author of a Stop reaches no other project and gives way to one the owner sets later (ARCH-25)', async t => {
  const { root, temporary } = await yammyProject(t), other = (await yammyProject(t)).root
  await editedRun(root, 'run01')
  await editedRun(other, 'run01')
  await unprepared(t, root, temporary)
  const environment = { ...process.env }

  // At the same time, then one after the other.
  await Promise.all([stopRun({ root, tag: 'run01' }), stopRun({ root: other, tag: 'run01' })])
  assert.equal(await closing(root, 'run01'), `yammy run01/1: unfinished work|${GUSTA}|${GUSTA}`)
  assert.equal(await closing(other, 'run01'), `yammy run01/1: unfinished work|${OWNER}|${OWNER}`)
  assert.deepEqual({ ...process.env }, environment)
  await editedRun(other, 'run02')
  await stopRun({ root: other, tag: 'run02' })
  assert.equal(await closing(other, 'run02'), `yammy run02/1: unfinished work|${OWNER}|${OWNER}`)

  await git(root, 'config', 'user.name', 'Later')
  await git(root, 'config', 'user.email', 'later@example.com')
  await editedRun(root, 'run02')
  await stopRun({ root, tag: 'run02' })
  assert.equal(await closing(root, 'run02'), 'yammy run02/1: unfinished work|Later <later@example.com>|Later <later@example.com>')
})
