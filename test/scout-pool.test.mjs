import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { workScout } from '../src/work-scout.mjs'
import { fixture } from './helpers/work-fixture.mjs'

async function setup(t) {
  const { root, temporary } = await fixture(t)
  const promptFile = path.join(temporary, 'request')
  await writeFile(promptFile, 'Inspect only the requested area')
  const options = { targetRoot: root, promptFile, providers: 'codex,claude,codex', parallel: 2 }
  let probes = 0, calls = 0, active = 0, peak = 0
  const deps = {
    flags: async () => [],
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
