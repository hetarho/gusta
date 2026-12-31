import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'

const catalog = () => buildCatalog({ claude: { installed: true, loggedIn: true,
  models: ['sonnet', 'opus', 'fable'].map(model => ({ model, efforts: ['medium', 'high'] })) } }, ['claude'])

test('loop previews every unit and the initial request by setting, with a validated override for this run', async t => {
  const { root, temporary } = await fixture(t, 2)
  await writeFile(join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- work-mode: economy\n')
  const preview = options => vibeLoop({ targetRoot: root, tag: 'modes', dryRun: true, ...options }, { catalog })
  const runs = plan => plan.routing.map(row => row.run)
  const initial = await preview()
  assert.deepEqual(runs(initial), ['claude/sonnet@medium', 'claude/sonnet@medium'])
  const speed = await preview({ workMode: 'speed' })
  assert.deepEqual(runs(speed), ['claude/fable@medium', 'claude/fable@medium'])
  assert.match(speed.launch.command, /--work-mode speed/)
  await assert.rejects(preview({ workMode: 'unknown' }), /auto.*speed.*economy/)
  const requestFile = join(temporary, 'request.txt')
  await writeFile(requestFile, 'Plan this change.')
  assert.deepEqual(runs(await preview({ requestFile })), ['claude/sonnet@medium'])

  // Resume the saved choice only for work still open on this tag.
  await mkdir(initial.directory, { recursive: true })
  await writeFile(initial.manifest, JSON.stringify({ cwd: root, workMode: 'speed', openTasks: ['T001'] }))
  assert.deepEqual(runs(await preview({ tasks: 'T001' })), ['claude/fable@medium'])
  assert.deepEqual(runs(await preview({ tasks: 'T001', workMode: 'auto' })), ['claude/opus@high'])
  assert.deepEqual(runs(await preview({ tasks: 'T002' })), ['claude/sonnet@medium'])
})

test('a failed economy unit retries at the hard start and saves the mode for resume', async t => {
  const { root } = await fixture(t, 1)
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'retry', maxUnits: 2, workMode: 'economy' }, {
    catalog, preflight: async () => ({ ok: true, checks: [] }),
    execute: async (_, job) => {
      seen.push([job.route.mode, job.route.model, job.route.effort])
      return { exitCode: 1, result: null }
    },
  })
  assert.deepEqual(seen, [['economy', 'sonnet', 'medium'], ['economy', 'opus', 'high']], result.error)
  const resumed = await vibeLoop({ targetRoot: root, tag: 'retry', dryRun: true }, { catalog })
  assert.equal(resumed.workMode, 'economy')
})
