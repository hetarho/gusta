import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readLimits } from '../src/provider-limits.mjs'
import { startDailyRead } from '../src/usage-read.mjs'
import { runLoopHost } from '../src/vibe-loop-host.mjs'

test('the detached loop host hands the daily usage read to the loop and consumes its config', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-loop-host-'))
  const file = path.join(directory, 'config.json')
  await writeFile(file, JSON.stringify({ tag: 'x', detach: false, runId: 'r1' }))
  const calls = []
  const result = await runLoopHost(file, { loop: async (options, deps) => { calls.push({ options, deps }); return { ok: true } } })
  assert.deepEqual(result, { ok: true })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].options, { tag: 'x', detach: false, runId: 'r1' })
  assert.equal(calls[0].deps.dailyRead, startDailyRead)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
})

test('routings of one day in the detached host start one read', async () => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-loop-host-'))
  const file = path.join(runtime, 'config.json')
  await writeFile(file, '{}')
  const spawned = []
  const spawner = (...given) => { spawned.push(given); return { unref() {} } }
  const now = Date.UTC(2026, 0, 5, 3)
  // Stands in for the loop's routing: each one reads the limits record and calls the read it was handed.
  const loop = async (options, deps) => {
    assert.equal(deps.dailyRead, startDailyRead)
    const started = []
    for (let routing = 0; routing < 3; routing += 1) started.push(await deps.dailyRead({ runtime, store: await readLimits(runtime), now, cwd: runtime, env: {} }, { served: async () => false, spawner }))
    return { ok: true, started }
  }
  assert.deepEqual((await runLoopHost(file, { loop })).started, [true, false, false])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0][1].slice(1), ['accounts', 'refresh'])
})
