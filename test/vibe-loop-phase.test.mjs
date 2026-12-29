import test from 'node:test'
import { vibeLoop } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { recordTiming, readTimings, timingKey } from '../src/check-cache.mjs'
import { closingReserve } from '../src/vibe-loop.mjs'

const passed = async () => ({ ok: true, checks: [] })
const opts = (root) => ({ targetRoot: root, tag: 't070', provider: 'claude', maxUnits: 10, maxHours: 10 })
async function completeTask(root, id, code = `// ${id}\n`) {
  await archiveTask(root, id)
  await writeFile(path.join(root, 'app.js'), code)
  await git(root, 'add', 'spec', 'app.js')
  await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}

test('the closing window hands unpublished work to the shared gate once, at the close, without spinning', async (t) => {
  const { root } = await fixture(t)
  let now = Date.now(), boundaries = 0, integrations = 0, calls = 0
  const deadline = now + 10 * 3600000
  const result = await vibeLoop(opts(root), { preflight: passed, now: () => now,
    execute: async (options, job) => { calls++; now += 3 * 3600000; return completeTask(root, job.brief.taskId, `// ${calls}\n`) },
    // A boundary that repeats without a unit is a spin: past a few, the clock jumps to the deadline.
    syncLand: async () => { if (++boundaries > 8) now = deadline; return { ok: true, action: 'none' } },
    integration: async () => { integrations++; assert.ok(now < deadline); return { ok: true, verified: true, landed: null, pushed: null } },
    check: async () => assert.fail('the shared gate runs the suite'),
  })
  // Units at 0h, 3h, 6h; the unmeasured reserve (2h) opens the window at 7h50m.
  assert.equal(calls, 3)
  assert.equal(result.reason, 'final-window', result.error)
  assert.equal(integrations, 1)
  assert.equal(boundaries, 4)
})


test('batch boundaries start no checks or extra worktrees before closing', async (t) => {
  const { root } = await fixture(t, 5)
  await recordTiming(path.join(root, '.git/gusta/v1'), timingKey('final', 'node --version'), 60000)
  const jobs = [], checks = []
  const preview = await vibeLoop({ ...opts(root), batchSize: 2, dryRun: true })
  assert.equal(Object.hasOwn(preview, ['phase', 'Gates'].join('')), false)
  const result = await vibeLoop({ ...opts(root), batchSize: 2 }, {
    preflight: passed,
    execute: async (options, job) => {
      assert.deepEqual(checks, [])
      assert.equal((await git(root, 'worktree', 'list', '--porcelain')).match(/^worktree /gm).length, 1)
      jobs.push(job.brief.taskId)
      return completeTask(root, job.brief.taskId, `// ${jobs.length}\n`)
    },
    check: async (options) => { checks.push(options.targetRoot); return { ok: true } },
    push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(jobs.length, 5)
  assert.deepEqual(checks, [root])
  assert.equal(Object.hasOwn(result, ['phase', 'Gates'].join('')), false)
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.equal(Object.hasOwn(manifest, ['phase', 'Gates'].join('')), false)
  const events = (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).split('\n').filter(Boolean).map(JSON.parse)
  assert.equal(events.some((event) => event.type.startsWith(['phase', 'gate'].join('-'))), false)

  // A prior version's manifest and report remain readable by the status command.
  manifest[['phase', 'Gates'].join('')] = { every: 2, enabled: true, runs: 1, active: null }
  manifest.batches.push({ phase: 1, command: 'earlier check', outcome: 'pass', ok: true, ms: 10 })
  manifest.running = true
  // The run is over, so its own supervisor exits at any moment: this live process stands in for it.
  manifest.supervisor = { ...manifest.supervisor, pid: process.pid }
  manifest.status = 'unit'
  manifest.report = 'spec/reports/261101-t070.md'
  const reportPath = path.join(root, manifest.report)
  await mkdir(path.dirname(reportPath), { recursive: true })
  const oldLine = '- earlier check: pass (old log)'
  await writeFile(reportPath, `## checks\n${oldLine}\n`)
  await writeFile(result.manifest, JSON.stringify(manifest))
  const status = await vibeLoop({ targetRoot: root, tag: 't070', status: true })
  assert.equal(status.ok, true)
  assert.equal(status[['phase', 'Gates'].join('')].runs, 1)
  assert.equal(status.batches.at(-1).outcome, 'pass')
  assert.equal(status.running, true)
  assert.ok((await readFile(path.join(root, status.report), 'utf8')).includes(oldLine))
})

test('closing reserve uses closing measurements even if older samples exist', async (t) => {
  const { root } = await fixture(t)
  const runtime = path.join(root, '.git/gusta/v1'), command = 'node --version'
  await recordTiming(runtime, timingKey('phase', command), 50 * 60000)
  const inputs = { commands: [command], hours: 10, timeoutMs: 3600000 }
  assert.equal(closingReserve({ ...inputs, timings: await readTimings(runtime) }).source, 'unmeasured')
  await recordTiming(runtime, timingKey('final', command), 5 * 60000)
  assert.equal(closingReserve({ ...inputs, timings: await readTimings(runtime) }).gateMs, 5 * 60000)
})
