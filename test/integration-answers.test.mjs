import test from 'node:test'
import assert from 'node:assert/strict'
import { printJSON } from '../src/cli-json.mjs'
import { integrationAnswer } from '../src/integration-run.mjs'

const checks = [{ ok: false, tail: ['output'.repeat(800)], failedTests: ['example'] }]
const ended = Array.from({ length: 150 }, (_, i) => ({ id: String(i), status: i % 2 ? 'landed' : 'paused' }))
const gate = { token: 'current', phase: 'waiting-agent', cohort: ended, checks }
const state = {
  schemaVersion: 1, gate,
  participants: Object.fromEntries([...ended, { id: 'a', status: 'working' }, { id: 'b', status: 'ready' }].map((entry) => [entry.id, entry])),
  history: Array.from({ length: 20 }, (_, i) => ({ ...gate, token: String(i), phase: i ? 'landed' : 'expired' })),
}

function printed(t, name, result, limit) {
  let output
  printJSON(result, null, { write: (line) => { output = line } })
  const bytes = Buffer.byteLength(output)
  t.diagnostic(`${name} ${bytes} bytes`)
  assert.ok(bytes < limit)
  return JSON.parse(output)
}

test('session replies keep the change and the gate without carrying earlier sessions or notes', (t) => {
  const changes = {
    note: { value: { commit: 'abc', text: '한 줄' } },
    ready: { participant: 'b', value: { id: 'b', status: 'ready' } },
    merge: { merged: 'abc', branch: 'shared', took: [] },
    close: { value: { id: 'a', status: 'paused' } },
    withdraw: { value: { id: 'b', status: 'withdrawn', rejoin: 'ready' } },
  }
  for (const [step, change] of Object.entries(changes)) {
    const result = { ok: true, ...change, state }
    if (step === 'note') result.value = { ...change.value, code: ended.map(({ id }) => ({ commit: id, text: 'earlier note' })) }
    const reply = printed(t, step, integrationAnswer({ step }, result), 4000)
    assert.deepEqual(reply, { ...change, ok: true, phase: gate.phase, gate: { token: gate.token, phase: gate.phase }, nextAction: null })
  }
  const task = { task: 'T001', text: 'A change' }
  assert.deepEqual(printed(t, 'note --task', integrationAnswer({ step: 'note' }, { ok: true, value: task }, state), 4000).value, task)
  const waiting = { ok: false, reason: 'waiting-unit-agent', checks: [{ id: 'view', status: 'not-run', evidence: checks }], nextAction: 'Submit observations.' }
  const ready = printed(t, 'ready refusal', integrationAnswer({ step: 'ready' }, waiting, state), 4000)
  assert.deepEqual(ready.checks, [{ id: 'view', status: 'not-run' }])
  assert.equal(ready.nextAction, waiting.nextAction)
  const refusal = { ok: false, reason: 'candidate-frozen', phase: gate.phase, token: gate.token, nextAction: 'Wait for this gate.' }
  assert.deepEqual(printed(t, 'refusal', integrationAnswer({ step: 'withdraw' }, refusal), 4000), refusal)
  const failed = { ok: false, reason: 'integration-failed', gate, checks, state }
  assert.equal(integrationAnswer({ step: 'finish' }, failed), failed)
})

test('status shows working and ready sessions and skips newer expired gates to find the last landing', (t) => {
  const result = { ok: true, state, attention: [{ kind: 'gate-waiting-agent', waiting: ended, checks, commands: ['pending'] }] }
  const short = printed(t, 'status', integrationAnswer({ step: 'status' }, result), 12000)
  assert.deepEqual(Object.keys(short.state.participants), ['a', 'b'])
  assert.equal(short.state.otherParticipants, 150)
  assert.equal(short.state.gate.phase, gate.phase)
  assert.equal(short.state.lastLanding.token, '1')
  assert.equal(short.state.otherGates, 19)
  assert.deepEqual(short.attention[0].commands, ['pending'])
  assert.equal(integrationAnswer({ step: 'status', full: true }, result), result)
})
