import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { loopReviewRisk, reviewFixRun } from '../src/vibe-loop.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { runLabel } from '../src/agent-route.mjs'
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
const blocking = [{ priority: 'P1', where: 'app.js:1', message: 'Retry drops the key.' }]
// T001 planned to run on `run`, committed like a planning slice.
async function plan(root, run) {
  const file = path.join(root, 'spec/tasks/T001.example.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('touches:src/', `touches:src/ | run:${run}`))
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'plan run')
}
// An open task's file name and quote line, as its unit finds them.
async function header(root, id) {
  const name = (await readdir(path.join(root, 'spec/tasks'))).find((file) => file.startsWith(`${id}.`))
  return [name, (await readFile(path.join(root, 'spec/tasks', name), 'utf8')).split('\n').find((line) => line.startsWith('> '))]
}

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
  // Its worker ran at the tool's own setting, which is no run: for the fix to inherit.
  assert.match(text, /^> st:done@261112 \| ssot:- \| base:ARCH@1 \| dep:-$/m)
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

test('a review fix inherits the planned run:, else the route its worker ran on without its account; the tool\'s own setting is no run:', () => {
  assert.equal(reviewFixRun('codex/sol@high', { tool: 'claude', model: 'opus', effort: 'high' }), 'codex/sol@high')
  assert.equal(reviewFixRun(null, { tool: 'claude', account: 'backup', model: 'opus', effort: 'high', source: 'explicit', recommended: null }), 'claude/opus@high')
  // A malformed run: is not copied (the worker's route stands in); a route without a model and an effort, or no
  // route at all (a command adapter), gives none.
  assert.equal(reviewFixRun('sonnet', { tool: 'codex', model: 'sol', effort: 'high' }), 'codex/sol@high')
  assert.deepEqual([{ tool: 'claude', model: null, effort: null }, { tool: 'claude', model: 'opus', effort: null }, null].map((route) => reviewFixRun(null, route)), [null, null, null])
})

test('--review: the fix task carries the reviewed task\'s run: and its unit is routed by it', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, 'codex/sol@high')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'agents')
  const tool = (models) => ({ installed: true, loggedIn: true, models: models.map((model) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh'], context: null })) })
  const units = [], lint = []
  const result = await vibeLoop({ targetRoot: root, tag: 'rev02', review: 'all', maxUnits: 6 }, { catalog: () => buildCatalog({ claude: tool(['haiku', 'sonnet', 'opus']), codex: tool(['terra', 'sol']) }, ['claude', 'codex']),
    preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role === 'reviewer') return job.taskId === 'T001' ? review('changes_requested', blocking) : review('approved')
      const id = job.brief.taskId
      units.push([...await header(root, id), `${runLabel(job.route)} ${job.route.source}`])
      if (id === 'T002') lint.push(...(await lintSpec({ targetRoot: root })).errors.filter((line) => line.includes(id)))
      return completeTask(root, id)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(units, [
    ['T001.example.md', '> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/ | run:codex/sol@high', 'codex/sol@high task'],
    ['T002.review-t001.md', '> st:todo | ssot:- | base:ARCH@1 | dep:- | run:codex/sol@high', 'codex/sol@high task'],
  ])
  assert.deepEqual(lint, [])
})

test('--review: the planned run: outranks the route the worker ran on; with none planned, the fix names that route', async (t) => {
  const { root } = await fixture(t, 2)
  await plan(root, 'codex/sol@high')
  const units = []
  // Every worker is pinned to claude/opus@high; a reviewer runs the tool's own setting, which is no run:.
  const result = await vibeLoop(opts(root, { review: 'all', model: 'opus', effort: 'high' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role === 'reviewer') return ['T001', 'T002'].includes(job.taskId) ? review('changes_requested', blocking) : review('approved')
      units.push([...await header(root, job.brief.taskId), runLabel(job.route)])
      return completeTask(root, job.brief.taskId)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(units, [
    ['T001.example.md', '> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/ | run:codex/sol@high', 'claude/opus@high'],
    ['T003.review-t001.md', '> st:todo | ssot:- | base:ARCH@1 | dep:- | run:codex/sol@high', 'claude/opus@high'],
    ['T002.example.md', '> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/', 'claude/opus@high'],
    ['T004.review-t002.md', '> st:todo | ssot:- | base:ARCH@1 | dep:- | run:claude/opus@high', 'claude/opus@high'],
  ])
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
