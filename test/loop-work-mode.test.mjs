import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { portable } from '../src/loop-remote.mjs'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { commit } from './helpers/landing-fixture.mjs'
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
  const adapter = join(temporary, 'adapter')
  assert.deepEqual(runs(await preview({ adapter })), runs(initial))
  assert.deepEqual(runs(await preview({ adapter, workMode: 'speed' })), runs(speed))
  assert.match(speed.launch.command, /--work-mode speed/)
  await assert.rejects(preview({ workMode: 'unknown' }), /auto.*speed.*economy/)
  const requestFile = join(temporary, 'request.txt')
  await writeFile(requestFile, 'Plan this change.')
  assert.deepEqual(runs(await preview({ requestFile })), ['claude/sonnet@medium'])

  // Resume the saved choice only for work still open on this tag.
  await mkdir(initial.directory, { recursive: true })
  await writeFile(initial.manifest, JSON.stringify({ cwd: root, ...portable({ workMode: 'speed', openTasks: ['T001'] }, 'session') }))
  assert.deepEqual(runs(await preview({ tasks: 'T001' })), ['claude/fable@medium'])
  assert.deepEqual(runs(await preview({ tasks: 'T001', workMode: 'auto' })), ['claude/opus@high'])
  assert.deepEqual(runs(await preview({ tasks: 'T002' })), ['claude/sonnet@medium'])
})

test('a failed economy unit retries at the hard start even after committing partial work', async t => {
  const { root } = await fixture(t, 1)
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'retry', maxUnits: 2, workMode: 'economy' }, {
    catalog, preflight: async () => ({ ok: true, checks: [] }),
    execute: async (_, job) => {
      seen.push([job.route.mode, job.route.model, job.route.effort])
      if (seen.length === 1) {
        await writeFile(join(root, 'partial.txt'), 'unfinished')
        await commit(root, 'partial work')
      }
      return { exitCode: 1, result: null }
    },
  })
  assert.deepEqual(seen, [['economy', 'sonnet', 'medium'], ['economy', 'opus', 'high']], result.error)
  const resumed = await vibeLoop({ targetRoot: root, tag: 'retry', dryRun: true }, { catalog })
  assert.equal(resumed.workMode, 'economy')
})

test('request dispatch matches preview, retries above a failed hard start and honors a new mode on resume', async t => {
  const { root, temporary } = await fixture(t, 0)
  const requestFile = join(temporary, 'request.txt')
  await writeFile(requestFile, 'Plan this change.')
  const seen = []
  const run = (tag, workMode, maxUnits, fail) => {
    const options = { targetRoot: root, requestFile, tag, workMode, maxUnits }
    return vibeLoop(options, {
      catalog, preflight: async () => ({ ok: true, checks: [] }),
      execute: async (_, { route }) => {
        seen.push('claude/' + route.model + '@' + route.effort)
        return fail ? { exitCode: 1 } : { exitCode: 0, result: { kind: 'planning', outcome: 'continue', next: 'finish' } }
      },
    })
  }
  for (const [tag, mode, expected] of [['ecoplan', 'economy', 'claude/sonnet@medium'], ['fastplan', 'speed', 'claude/fable@medium']]) {
    const preview = await vibeLoop({ targetRoot: root, requestFile, tag, workMode: mode, dryRun: true }, { catalog })
    assert.equal(preview.routing[0].run, expected)
    const result = await run(tag, mode, 1, false)
    assert.deepEqual(seen.splice(0), [expected], result.error)
  }
  await run('autoplan', undefined, 2, true)
  assert.deepEqual(seen.splice(0), ['claude/opus@high', 'claude/fable@high'])
  await run('fastplan', 'economy', 2, true)
  assert.deepEqual(seen, ['claude/sonnet@medium', 'claude/opus@high'])
  const retry = await vibeLoop({ targetRoot: root, requestFile, tag: 'fastplan', dryRun: true }, { catalog })
  assert.equal(retry.routing[0].run, 'claude/fable@high')
})

test('a task handing off a snapshot keeps its economy start', async t => {
  const { root } = await fixture(t, 1)
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'handoff', maxUnits: 2, workMode: 'economy' }, {
    catalog, preflight: async () => ({ ok: true, checks: [] }),
    execute: async (_, { route }) => {
      seen.push([route.model, route.effort])
      await writeFile(join(root, 'draft.txt'), String(seen.length))
      return { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'continue', next: 'finish' } }
    },
  })
  assert.deepEqual(seen, [['sonnet', 'medium'], ['sonnet', 'medium']], result.error)
})

test('a launch from a local economy preview preserves the incoming speed session', async t => {
  const { root } = await fixture(t, 1)
  await writeFile(join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- work-mode: economy\n')
  const tip = await commit(root, 'local settings')
  const options = { targetRoot: root, tag: 'incoming', maxUnits: 1 }
  const preview = await vibeLoop({ ...options, dryRun: true }, { catalog })
  assert.equal(preview.workMode, 'economy')
  const workMode = /--work-mode (\w+)/.exec(preview.launch.command)?.[1]
  assert.equal(workMode, undefined)
  const seen = []
  const result = await vibeLoop({ ...options, workMode }, {
    catalog, preflight: async () => ({ ok: true, checks: [] }),
    fetchCopy: async () => ({ tip, record: portable({ tag: options.tag, workMode: 'speed', openTasks: ['T001'] }, 'session') }),
    integration: async () => ({ ok: true }),
    execute: async (_, { route }) => {
      seen.push([route.mode, route.model, route.effort])
      return { exitCode: 1 }
    },
  })
  assert.deepEqual(seen, [['speed', 'fable', 'medium']], result.error)
})
