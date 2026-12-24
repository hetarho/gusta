import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { sessionRoute } from '../src/work-providers.mjs'
import { workScout } from '../src/work-scout.mjs'
import { fixture, git } from './helpers/work-fixture.mjs'

const TOOL = { installed: true, loggedIn: true, models: ['sonnet', 'opus'].map(model => ({ model, efforts: ['low', 'high'], context: null })) }
const catalog = async () => buildCatalog({ claude: TOOL, codex: { ...TOOL, models: [] } }, ['claude', 'codex'])

async function setup(t) {
  const { root, temporary } = await fixture(t)
  const promptFile = path.join(temporary, 'request')
  await writeFile(promptFile, 'Inspect only the requested area')
  const options = { targetRoot: root, promptFile, providers: 'codex,claude,codex', parallel: 2 }
  let probes = 0, calls = 0, active = 0, peak = 0
  const deps = {
    flags: async () => [], catalog,
    inspect: async () => {
      probes++
      return { providers: ['codex', 'claude'].map(provider => ({ provider, compatible: true })) }
    },
    execute: async ({ provider, job }) => {
      const order = ++calls
      assert.equal(job.role, 'scout')
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, order === 1 ? 35 : 1))
      active--
      if (provider === 'claude') throw new Error('one stopped')
      return { summary: String(order), proposals: [] }
    },
  }
  return { options, deps, stats: () => ({ probes, calls, peak }) }
}

test('parallel scouts preserve order, limit concurrency and retain siblings on failure', async t => {
  const { options, deps, stats } = await setup(t)
  const result = await workScout(options, deps)
  assert.equal(result.ok, false)
  assert.deepEqual(result.slots.map(s => [s.slot, s.provider, s.summary ?? s.error]), [
    [1, 'codex', '1'], [2, 'claude', 'one stopped'], [3, 'codex', '3'],
  ])
  assert.deepEqual(stats(), { probes: 1, calls: 3, peak: 2 })
})

test('a preview or a bad last slot never starts the first model', async t => {
  const { options, deps, stats } = await setup(t)
  const result = await workScout({ ...options, dryRun: true }, deps)
  assert.equal(result.modelRequests, 0)
  assert.deepEqual(result.slots.map(s => s.provider), ['codex', 'claude', 'codex'])
  for (const extra of [{ parallel: 9 }, { providers: 'codex,' }, { providers: 'codex,unknown' }, { provider: 'claude' }, { model: 'ambiguous' }]) {
    await assert.rejects(workScout({ ...options, ...extra }, deps))
  }
  assert.equal(stats().calls, 0)
})

test('SETTINGS agents-models reaches scouts and variants, a pinned tool included, but no Yammy session', async t => {
  const { options, deps } = await setup(t)
  const root = options.targetRoot
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:sonnet\n')
  const route = async (input, role) => {
    const { tool, model, effort } = await sessionRoute(input, role, { root, inspect: deps.inspect, catalog })
    return [tool, model, effort]
  }
  // The effort of the difficulty, fitted to the model (these take low and high).
  for (const [role, effort] of [['scout', 'low'], ['variant', 'high']]) {
    assert.deepEqual(await route({}, role), ['claude', 'sonnet', effort])
    assert.deepEqual(await route({ difficulty: 'hard' }, role), ['claude', 'sonnet', 'high'])
    assert.deepEqual(await route({ provider: 'claude' }, role), ['claude', 'sonnet', effort])
    assert.deepEqual(await route({ provider: 'claude', model: 'opus' }, role), ['claude', 'opus', effort])
    assert.deepEqual(await route({ provider: 'claude', model: 'opus', effort: 'max' }, role), ['claude', 'opus', 'max'])
  }
  await git(root, 'checkout', '-q', '-b', 'yammy/run01/1')
  assert.deepEqual(await route({}, 'variant'), ['claude', 'sonnet', 'high'])
  assert.deepEqual(await route({ difficulty: 'hard' }, 'scout'), ['claude', 'opus', 'high'])
})

test('a one-off session takes the difficulty and the routes to avoid, and refuses an unknown difficulty', async t => {
  const { options, deps } = await setup(t)
  const both = async () => buildCatalog({ claude: TOOL, codex: { ...TOOL, models: ['terra', 'sol'].map(model => ({ ...TOOL.models[0], model })) } }, ['claude', 'codex'])
  const route = (input, extra) => sessionRoute(input, 'scout', { root: options.targetRoot, inspect: deps.inspect, catalog: both, ...extra })
  const first = await route({ difficulty: 'hard' })
  assert.deepEqual([first.tool, first.model, first.effort], ['claude', 'opus', 'high'])
  const next = await route({ difficulty: 'hard' }, { avoid: [first] })
  assert.deepEqual([next.tool, next.model, next.effort, next.source], ['codex', 'sol', 'high', 'escalated'])
  const pinned = { provider: 'claude', model: 'opus', effort: 'high' }
  assert.equal((await route(pinned)).source, 'explicit')
  // A tool the person names runs also when the catalog calls it signed out.
  const signedOut = async () => buildCatalog({ claude: { ...TOOL, loggedIn: false } }, ['claude'])
  assert.deepEqual(await route({ provider: 'claude' }, { catalog: signedOut }), { tool: 'claude', model: null, effort: null, source: 'explicit' })
  await assert.rejects(route({ ...pinned, difficulty: 'huge' }), /simple, normal, hard/)
})
