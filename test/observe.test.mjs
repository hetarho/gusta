import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixture } from './helpers/vibe-fixture.mjs'
import { OBSERVE_HINT, observeFile, observeSummary, readObservations, recordObservation, vibeObserve } from '../src/observe.mjs'
import { agentPrompt, executeAgentAdapter } from '../src/agent-adapter.mjs'
import { limitsRuntime } from '../src/provider-limits.mjs'
import { waitsFile } from '../src/request-waits.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { vibeStatus } from '../src/vibe.mjs'

const temporary = async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-observe-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('observeSummary: recent notes, costliest groups, outliers against the role median, slow task checks', () => {
  const run = (role, task, ms, processedInput, ok = true, firstInput) => ({ kind: 'run', role, task, ms, processedInput, ok, at: 't', ...(firstInput ? { firstInput } : {}) })
  const events = [
    { kind: 'note', text: 'docs contradict code', ref: 'src/a.mjs', at: 't1' },
    run('unit', 'T001', 1000, 100), run('unit', 'T002', 1200, 120, true, 20), run('unit', 'T003', 1100, 110, true, 30), run('unit', 'T004', 5000, 500, false, 60),
    run('worker', 'T005', 300, 30),
    { kind: 'unknown' },
  ]
  const timings = { entries: { 'task\u0000npm test': { samples: [70000, 90000] }, 'task\u0000node --test a': { samples: [1000, 1000] } } }
  const summary = observeSummary(events, timings)
  assert.deepEqual(summary.notes, { count: 1, recent: [{ at: 't1', text: 'docs contradict code', ref: 'src/a.mjs' }] })
  assert.equal(summary.runs.count, 5)
  assert.equal(summary.runs.costliest[0].group, 'unit T004'); assert.equal(summary.runs.costliest[0].failed, 1)
  // worker has one run: no median to compare against, so no outlier from it.
  assert.deepEqual(summary.runs.outliers.map((entry) => entry.task), ['T004'])
  // The starting context per role, from the runs that recorded it.
  assert.deepEqual(summary.runs.firstInput, [{ role: 'unit', runs: 3, median: 30, recent: 30 }])
  assert.deepEqual(summary.slowChecks.map((entry) => entry.command), ['npm test'])
})

test('recordObservation appends one line and keeps the newest lines once the file is large', async (t) => {
  const file = path.join(await temporary(t), 'observe.jsonl')
  await writeFile(file, Array.from({ length: 450 }, (_, index) => JSON.stringify({ kind: 'note', text: `n${index}` })).join('\n') + '\n')
  await recordObservation(file, { kind: 'note', text: 'last' }, { stat: async () => ({ size: 10 ** 9 }), now: () => new Date(0) })
  const events = await readObservations(file)
  assert.equal(events.length, 400); assert.equal(events.at(-1).text, 'last'); assert.equal(events.at(-1).at, new Date(0).toISOString())
  assert.equal(events[0].text, 'n51')
})

test('vibe observe: add records only while SETTINGS observe is true; show and status follow the setting', async (t) => {
  const { root } = await fixture(t)
  await assert.rejects(vibeObserve({ targetRoot: root, step: 'note' }), /vibe observe add/)
  await assert.rejects(vibeObserve({ targetRoot: root, step: 'add', text: '  ' }), /--text/)
  assert.deepEqual(await vibeObserve({ targetRoot: root, step: 'add', text: 'slow' }), { schemaVersion: 1, ok: true, recorded: false, reason: 'SETTINGS observe is false' })
  assert.equal((await vibeStatus({ targetRoot: root, fetch: false })).observe, undefined)
  await vibeSettings({ targetRoot: root, set: ['observe=true'] })
  const long = `the check ${'x'.repeat(400)}\nsecond line`
  assert.equal((await vibeObserve({ targetRoot: root, step: 'add', text: long, ref: 'src/x.mjs', tag: 'ab1' })).recorded, true)
  const shown = await vibeObserve({ targetRoot: root, step: 'show' })
  assert.equal(shown.observe, true); assert.equal(shown.notes.count, 1)
  const note = shown.notes.recent[0]
  assert.equal(note.text.length, 300); assert.ok(!note.text.includes('\n')); assert.equal(note.ref, 'src/x.mjs'); assert.equal(note.tag, 'ab1')
  assert.equal((await vibeStatus({ targetRoot: root, fetch: false })).observe, OBSERVE_HINT)
})

test('the observe line rides in unit and worker prompts only when the job carries observe', async () => {
  const unit = { role: 'unit', workspace: '/tmp/w', tag: 't1' }
  assert.ok(!(await agentPrompt(unit)).includes(OBSERVE_HINT))
  assert.ok((await agentPrompt({ ...unit, observe: { file: '/tmp/o' } })).includes(OBSERVE_HINT))
  const worker = { role: 'worker', workspace: '/tmp/w', attempt: 'a1', taskId: 'T001' }
  assert.ok(!(await agentPrompt(worker)).includes(OBSERVE_HINT))
  assert.ok((await agentPrompt({ ...worker, observe: { file: '/tmp/o' } })).includes(OBSERVE_HINT))
})

test('an observed adapter session records its time and tokens without a usage run', async (t) => {
  const root = await temporary(t)
  const usage = { input_tokens: 20, cache_creation_input_tokens: 10, cache_read_input_tokens: 70, output_tokens: 5 }
  await writeFile(path.join(root, 'claude'), `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'assistant',message:{id:'m1',model:'x',usage:{input_tokens:20,cache_creation_input_tokens:10,cache_read_input_tokens:30,output_tokens:1}}}));console.log(JSON.stringify({type:'result',usage:${JSON.stringify(usage)},structured_output:{outcome:'completed',summary:'done'}}));});`, { mode: 0o755 })
  const file = observeFile(path.join(root, 'runtime'))
  const result = await executeAgentAdapter({ provider: 'claude', job: { role: 'worker', workspace: root, taskId: 'T001', attempt: 'a1', observe: { file } }, env: { ...process.env, PATH: root }, log: () => {} })
  assert.equal(result.measurement, undefined)
  const [event] = await readObservations(file)
  assert.equal(event.kind, 'run'); assert.equal(event.role, 'worker'); assert.equal(event.task, 'T001'); assert.equal(event.ok, true)
  assert.equal(event.processedInput, 100); assert.equal(event.output, 5); assert.ok(Number.isInteger(event.ms))
  // The first request's input is the session's starting context: fixed parts and the prompt.
  assert.deepEqual([event.requests, event.firstInput], [1, 60])
  assert.ok(!(await readFile(file, 'utf8')).includes('done'))
})

test('observe show lists the request waits of Claude loop units whatever the setting', async (t) => {
  const { root } = await fixture(t)
  assert.deepEqual((await vibeObserve({ targetRoot: root, step: 'show' })).unitWaits, { units: 0, withLongWait: 0, recent: [] })
  const file = waitsFile(await limitsRuntime(root))
  for (let index = 0; index < 11; index += 1) await recordObservation(file, { kind: 'waits', task: `T${index}`, requests: 3, longWaits: index === 10 ? 1 : 0, longestWaitMs: 1000, ttl: null }, { now: () => new Date(index) })
  for (const on of [false, true]) {
    if (on) await vibeSettings({ targetRoot: root, set: ['observe=true'] })
    const shown = await vibeObserve({ targetRoot: root, step: 'show' })
    assert.equal(shown.observe, on); assert.equal(shown.notes.count, 0)
    assert.deepEqual([shown.unitWaits.units, shown.unitWaits.withLongWait, shown.unitWaits.recent.length], [11, 1, 10])
    assert.deepEqual(shown.unitWaits.recent.at(-1), { at: new Date(10).toISOString(), task: 'T10', requests: 3, longWaits: 1, longestWaitMs: 1000, ttl: null })
  }
})
