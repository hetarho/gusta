import test from 'node:test'
import assert from 'node:assert/strict'
import { quietUnits, readWaits, requestWaits, waitsFile, waitsSummary } from '../src/request-waits.mjs'

const MINUTE = 60_000, LIMIT = 5 * MINUTE
const time = (ms) => new Date(ms).toISOString()
const init = { type: 'system', subtype: 'init' }
const user = (ms, extra = {}) => ({ type: 'user', ...(ms === null ? {} : { timestamp: time(ms) }), ...extra })
const assistant = (id, ms, extra = {}) => ({ type: 'assistant', timestamp: time(ms), message: { id }, ...extra })
const inside = { parent_tool_use_id: 'tool-1' }
// Each step is an event, or [arrival, event] where the arrival matters.
const meter = (steps) => {
  let clock = 0
  const waits = requestWaits({ now: () => clock })
  for (const step of steps) {
    const [at, event] = Array.isArray(step) ? step : [clock, step]
    clock = at
    waits.push(JSON.stringify(event))
  }
  return waits.finish()
}

test('a wait runs from one request being sent to the next, not from the answer; only over five minutes is long', () => {
  // The second answer comes ten minutes after its request was sent: thinking is no part of the wait before it.
  assert.deepEqual(meter([[0, init], assistant('m1', 2000), user(LIMIT), assistant('m2', LIMIT + 10 * MINUTE), user(2 * LIMIT + 1), assistant('m3', 2 * LIMIT + 2000)]),
    { requests: 3, longWaits: 1, longestWaitMs: LIMIT + 1 })
  assert.deepEqual(meter([[0, init], assistant('m1', 2000), user(LIMIT), assistant('m2', LIMIT + 1)]), { requests: 2, longWaits: 0, longestWaitMs: LIMIT })
})

test('one message id is one request, and the events of a subagent change nothing', () => {
  assert.deepEqual(meter([[0, init], assistant('m1', 1000), user(1500), assistant('m1', 2000), assistant('s1', 2500, inside), user(9 * MINUTE, inside), user(3 * MINUTE), assistant('s2', 9 * MINUTE, inside), assistant('m2', 4 * MINUTE)]),
    { requests: 2, longWaits: 0, longestWaitMs: 3 * MINUTE })
})

test('an event without a timestamp is timed by its arrival', () => {
  assert.deepEqual(meter([[1000, init], assistant('m1', 2000), [1000 + 6 * MINUTE, user(null)], assistant('m2', 7 * MINUTE)]), { requests: 2, longWaits: 1, longestWaitMs: 6 * MINUTE })
})

test('a repair launch sets the next send time and keeps the counts; an open wait and other lines are not counted', () => {
  const waits = requestWaits({ now: () => 0 })
  for (const line of ['', 'not json', 'null', '{}']) waits.push(line)
  assert.deepEqual(waits.finish(), { requests: 0, longWaits: 0, longestWaitMs: 0 })
  assert.deepEqual(meter([[0, init], assistant('m1', 1000), [6 * MINUTE, init], assistant('m2', 6 * MINUTE + 1000), user(20 * MINUTE)]), { requests: 2, longWaits: 1, longestWaitMs: 6 * MINUTE })
})

test('the reader returns wait records only and the summary shows the last ten without other fields', async () => {
  const entries = Array.from({ length: 12 }, (_, index) => ({ at: `t${index}`, kind: 'waits', task: `T${index}`, requests: 2, longWaits: index ? 0 : 1, longestWaitMs: 5, ttl: null, other: 'x' }))
  const read = await readWaits('/runtime', async (file) => { assert.equal(file, waitsFile('/runtime')); return [{ kind: 'note' }, ...entries] })
  assert.equal(read.length, 12)
  const summary = waitsSummary(read)
  assert.deepEqual([summary.units, summary.withLongWait, summary.recent.length], [12, 1, 10])
  assert.deepEqual(summary.recent[0], { at: 't2', task: 'T2', requests: 2, longWaits: 0, longestWaitMs: 5, ttl: null })
  assert.deepEqual(waitsSummary([]), { units: 0, withLongWait: 0, recent: [] })
})

test('the next unit opens short only after three units in a row without a long wait', () => {
  for (const [longWaits, short] of [[[], false], [[0, 0], false], [[0, 0, 0], true], [[1, 0, 0], false], [[0, 1, 0], false], [[0, 0, 2], false],
    [[1, 0, 0, 0], true], [[0, 0, 0, 1], false], [[0, 0, undefined], false]]) {
    assert.equal(quietUnits(longWaits.map((count) => ({ kind: 'waits', longWaits: count }))), short, JSON.stringify(longWaits))
  }
})
