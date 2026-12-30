import test from 'node:test'
import { vibeLoop } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { completeTask, review, quiet } from './helpers/review-loop.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { limitStore } from '../src/provider-limits.mjs'
import { recoveryText } from '../src/agent-adapter.mjs'
import { dueContinuation } from '../src/loop-control.mjs'

// What the next run of a tag takes over from a host that vanished in a restart of the machine (ARCH-56).
const TAG = 'cut01'
const loopFile = (root) => path.join(root, `.git/gusta/v1/loops/${TAG}/loop.json`)
const record = async (root) => JSON.parse(await readFile(loopFile(root), 'utf8'))
// Runs until its first unit has done `work`, then puts back the record and the lock of that moment.
async function vanish(root, options, work, deps = {}) {
  const lock = path.join(root, '.git/gusta-vibe-loop.lock'), jobs = []
  let left, held
  await vibeLoop({ targetRoot: root, tag: TAG, maxUnits: 6, ...options }, { ...quiet, ...deps, execute: async (_options, job, directory) => {
    jobs.push(job)
    left = await record(root); held = await readFile(lock, 'utf8')
    await work(job, directory, left)
    await writeFile(path.join(directory, 'STOP'), 'stop\n')
    return { exitCode: 1, stopped: 'stop-file', result: null }
  } })
  await rm(path.join(path.dirname(loopFile(root)), 'STOP'))
  await writeFile(lock, held)
  await writeFile(loopFile(root), JSON.stringify({ ...left, supervisor: null }))
  return { left, job: jobs[0] }
}
const resume = (root, options, execute, deps = {}) => vibeLoop({ targetRoot: root, tag: TAG, maxUnits: 6, ...options }, { ...quiet, bootedAt: () => Date.now() + 60000, ...deps, execute: async (_options, job, directory) => execute(job, directory) })

for (const told of [false, true]) test(`a request whose planning unit the restart cut goes on with its files and its commits; host signalled: ${told}`, async (t) => {
  const { root, temporary, initial } = await fixture(t), requestFile = path.join(temporary, 'request.md')
  await writeFile(requestFile, 'Show the export button.\n')
  const options = { provider: 'claude', requestFile }
  const work = async () => {
    await writeFile(path.join(root, 'spec/tasks/T009.export.md'), '# T009 Export\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/\n\n## goal\nExport.\n\n## acceptance\n- [ ] Works.\n\n## impl notes\n- -\n\n## result\n')
    const state = path.join(root, 'spec/STATE.md')
    await writeFile(state, (await readFile(state, 'utf8')).replace(/(\| T001 \|[^\n]*\n)/, '$1| T009 | export | ARCH | - | todo |\n'))
    await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan the request')
    await writeFile(path.join(root, 'spec/ssot/NEXT.md'), 'half a decision\n')
  }
  if (told) await vibeLoop({ targetRoot: root, tag: TAG, ...options }, { ...quiet, execute: async () => { await work(); process.listeners('SIGTERM').at(-1)('SIGTERM'); return { exitCode: 1, stopped: 'signal', signal: 'SIGTERM', result: null } } })
  else await vanish(root, options, work)
  const jobs = []
  const next = await resume(root, options, async (job) => {
    jobs.push(job)
    // Its tasks were committed by the unit that was cut: this one only reports them.
    return job.recovery?.reason === 'request' ? { exitCode: 0, result: { kind: 'planning', id: 'T009', outcome: 'completed', pushed: false, next: '' } } : completeTask(root, job.brief.taskId)
  })
  assert.equal(next.reason, 'scope-done', next.error)
  assert.deepEqual(jobs.map((job) => job.brief?.taskId ?? job.recovery.reason), ['request', 'T009'])
  const { recovery } = jobs[0]
  assert.deepEqual([recovery.from, recovery.snapshot.files], [initial, ['spec/ssot/NEXT.md']])
  assert.match(recoveryText(recovery), new RegExp(`${initial}\\.\\.HEAD[^]*${recovery.snapshot.commit}[^]*Request:\nShow the export button`))
})

test('uncommitted planning of another request is not taken over', async (t) => {
  const { root, temporary } = await fixture(t), requestFile = path.join(temporary, 'request.md')
  await writeFile(requestFile, 'Show the export button.\n')
  await vanish(root, { provider: 'claude', requestFile }, () => writeFile(path.join(root, 'notes.md'), 'half\n'))
  await writeFile(requestFile, 'Something else.\n')
  const next = await resume(root, { provider: 'claude', requestFile }, () => assert.fail('no unit'))
  assert.match(next.error, /미커밋 변경을 보존합니다/)
  assert.equal(await readFile(path.join(root, 'notes.md'), 'utf8'), 'half\n')
})

test('what a cut merge unit left is set aside, and the next run goes on', async (t) => {
  const { root, initial } = await fixture(t, 1), jobs = []
  const { job } = await vanish(root, { provider: 'claude' }, () => writeFile(path.join(root, 'app.js'), '<<<<<<< half merged\n'),
    { syncLand: async () => ({ ok: false, reason: 'conflict', land: 'main', behind: initial, conflicts: ['app.js'] }) })
  assert.equal(job.recovery.reason, 'land-conflict')
  const next = await resume(root, { provider: 'claude' }, async (given) => { jobs.push(given.brief.taskId); return completeTask(root, given.brief.taskId) })
  assert.deepEqual([next.ok, jobs], [true, ['T001']], next.error)
  assert.match(await git(root, 'for-each-ref', '--format=%(refname)', `refs/gusta/units/${TAG}/`), /-adopted$/)
})

test('a task that the cut unit closed is reviewed before any other work, also after a start that failed', async (t) => {
  const { root } = await fixture(t, 2), options = { provider: 'claude', review: 'all' }
  await vanish(root, options, (job) => completeTask(root, job.brief.taskId))
  const failed = await resume(root, options, () => assert.fail('no unit'), { preflight: async () => ({ ok: false, checks: [{ name: 'probe', ok: false, detail: 'x' }] }) })
  assert.match(failed.error, /preflight/)
  assert.equal((await record(root)).cutClose.task, 'T001')
  const seen = []
  const next = await resume(root, options, async (job) => {
    seen.push([job.role, job.taskId ?? job.brief.taskId])
    return job.role === 'reviewer' ? review('approved') : completeTask(root, job.brief.taskId)
  })
  assert.equal(next.ok, true, next.error)
  assert.deepEqual(seen, [['reviewer', 'T001'], ['unit', 'T002'], ['reviewer', 'T002']])
  const { cutClose, finished } = await record(root)
  assert.deepEqual([cutClose, finished], [undefined, ['T001', 'T002']])
})

test('without a verdict, or in a run without reviews, the closed task of the cut unit holds the merge', async (t) => {
  for (const policy of ['all', undefined]) {
    const { root } = await fixture(t, 2)
    await vanish(root, { provider: 'claude', review: 'all' }, (job) => completeTask(root, job.brief.taskId))
    await resume(root, { provider: 'claude', review: policy, maxUnits: 1 }, async (job) => job.role === 'reviewer' ? { exitCode: 1, stopped: null, result: null, error: 'no answer' } : completeTask(root, job.brief.taskId))
    const left = await record(root)
    assert.ok(left.openReviews.T001?.lined, String(policy))
    assert.match(await git(root, 'show', 'gusta:SESSIONS.md'), /parked T001:/)
  }
})

test('the close of a cut unit is judged by the checks it ran and by its spec evidence', async (t) => {
  const broken = await fixture(t, 2)
  const run = { tier: 'task', command: 'npm test', ok: false, commit: broken.initial, failedTests: ['adds'], ms: 1 }
  await vanish(broken.root, { provider: 'claude' }, async (job, directory, left) => {
    await completeTask(broken.root, job.brief.taskId)
    await writeFile(path.join(directory, `${left.openUnit.dispatch}.checks.jsonl`), `${JSON.stringify(run)}\n`)
  })
  const compared = [], jobs = []
  await resume(broken.root, { provider: 'claude', maxUnits: 1 }, async (job) => { jobs.push(job); return completeTask(broken.root, job.brief.taskId) },
    { compare: async ({ runs, before }) => { compared.push([runs.map(({ command }) => command), before]); return { added: [{ command: 'npm test', tests: ['adds'], failedTests: ['adds'] }], older: [], notCompared: [] } } })
  assert.deepEqual(compared[0], [['npm test'], broken.initial])
  assert.deepEqual([jobs[0].brief.taskId, jobs[0].recovery.reason], ['T001', 'interrupted'])
  assert.match(jobs[0].recovery.next, /Repair what the task broke/)

  // Archived, but its STATE row is back: one repair unit, as for a unit that reported it.
  const open = await fixture(t, 2), repairs = []
  await vanish(open.root, { provider: 'claude' }, async (job) => {
    await completeTask(open.root, job.brief.taskId)
    await writeFile(path.join(open.root, 'spec/STATE.md'), open.state.replace('## next', '| T001 | example | ARCH | - | todo |\n| T002 | example | ARCH | - | todo |\n\n## next'))
    await git(open.root, 'commit', '-qam', 'row back')
  })
  await resume(open.root, { provider: 'claude', maxUnits: 1 }, async (job) => { repairs.push(job.recovery); return { exitCode: 1, stopped: null, result: null } })
  assert.deepEqual([repairs[0].reason, repairs[0].taskId], ['spec-gate', 'T001'])
})

const models = (names, more) => ({ installed: true, loggedIn: true, models: names.map((model, priority) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh'], context: null, ...(more ? { priority } : {}) })) })
const both = () => buildCatalog({ claude: models(['haiku', 'sonnet', 'opus', 'fable']), codex: models(['luna-mini', 'terra', 'sol', 'astra'], true) }, ['claude', 'codex'])
const week = (percent) => { const resetAt = new Date(Date.now() + 5 * 86400000).toISOString(); return { percent, resetAt, at: new Date().toISOString(), windows: [{ spanMs: 7 * 86400000, percent, resetAt }] } }
const usageOf = (claude, codex) => async () => limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { claude: week(claude), codex: week(codex) } }))
const blocked = (tool) => async () => limitStore(JSON.stringify({ schemaVersion: 1, usage: {}, entries: [{ tool, reason: 'usage-limit', resetAt: new Date(Date.now() + 8 * 3600000).toISOString(), at: new Date().toISOString() }] }))

test('the unit after a cut one keeps its route when only the scores moved, and leaves it at the switch or a limit', async (t) => {
  for (const [name, readLimits, expected] of [['scores', usageOf(40, 5), 'claude'], ['pace', usageOf(80, 5), 'codex'], ['switch', usageOf(97, 5), 'codex'], ['limit', blocked('claude'), 'codex']]) {
    const { root } = await fixture(t, 2)
    await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n- agents-models: claude:difficulty,codex:difficulty\n')
    await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'settings')
    const { job } = await vanish(root, {}, () => writeFile(path.join(root, 'app.js'), '// half\n'), { catalog: both })
    assert.equal(job.route.tool, 'claude')
    // The other tool has more room now, so a unit without a past takes it.
    const jobs = []
    const next = await resume(root, { maxUnits: 2 }, async (given) => { jobs.push(given); return completeTask(root, given.brief.taskId) }, { catalog: both, readLimits })
    assert.equal(next.error, null, name)
    const pick = ({ route: { tool, model, effort } }) => ({ tool, model, effort })
    assert.equal(jobs[0].brief.taskId, 'T001')
    assert.equal(jobs[0].route.tool, expected, name)
    if (expected === 'claude') assert.deepEqual(pick(jobs[0]), pick(job), name)
    assert.equal(jobs[1].route.tool, 'codex', `${name}: a first unit follows the score`)
  }
})

test('--status gives a run that a signal ended back to the owner once no unit fits any more', async (t) => {
  const { root } = await fixture(t)
  const run = await vibeLoop({ targetRoot: root, tag: TAG, provider: 'claude', maxUnits: 5 }, { ...quiet, execute: async () => { process.listeners('SIGTERM').at(-1)('SIGTERM'); return { exitCode: 1, stopped: 'signal', signal: 'SIGTERM', result: null } } })
  assert.equal(run.continuation.kind, 'run')
  const status = () => vibeLoop({ targetRoot: root, tag: TAG, status: true })
  assert.deepEqual((await status()).continuation, run.continuation)
  const saved = await record(root), past = new Date(Date.now() - 1000).toISOString()
  const save = (continuation) => writeFile(loopFile(root), JSON.stringify({ ...saved, continuation: { ...saved.continuation, ...continuation } }))
  await rm(path.join(path.dirname(loopFile(root)), 'terminal.json'), { force: true })
  await save({ until: past, deadline: past })
  const { continuation: late, objectiveComplete } = await status()
  assert.deepEqual([late.kind, late.command, late.hardStop, late.recoverable, late.remainingMs, objectiveComplete], ['user', undefined, true, false, 0, false])
  assert.match(late.next, /^report to the user: /)
  // Before the deadline, inside the closing window: no unit fits either.
  await save({ until: past })
  assert.deepEqual([(await status()).continuation.kind, (await status()).continuation.hardStop], ['user', false])
  assert.equal(dueContinuation({ ...run.continuation, until: undefined }).kind, 'run')
})
