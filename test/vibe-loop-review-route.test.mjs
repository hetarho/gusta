import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { passed, opts, completeTask, review, quiet } from './helpers/review-loop.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { reserveTaskIds } from '../src/vibe-plan.mjs'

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

test('a review that a termination signal ended alone stays open without a second try, and the next one takes the same route', async (t) => {
  const { root } = await fixture(t, 1), routes = []
  const result = await vibeLoop(opts(root, { review: 'all' }), { ...quiet, execute: async (_options, job) => {
    if (job.role !== 'reviewer') return completeTask(root, job.brief.taskId)
    routes.push(job.route)
    return routes.length === 1 ? { exitCode: 1, stopped: null, signal: 'SIGTERM', result: null } : review('approved')
  } })
  assert.equal(result.ok, true, result.error)
  const { reviews } = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(reviews.map(({ verdict, reason }) => [verdict, reason]), [['not-run', 'signal'], ['approved', undefined]])
  assert.deepEqual(routes[1], routes[0])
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
