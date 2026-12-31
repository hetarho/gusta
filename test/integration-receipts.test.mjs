import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { vibeIntegration } from '../src/integration-run.mjs'
import { recordFixture } from './helpers/integration-record.mjs'

test('session commands answer with a receipt that does not grow with the shared record', async (t) => {
  const answers = async (size) => {
    const made = await recordFixture(t, size), result = {}
    for (const [name, options] of made.runs) result[name] = await vibeIntegration({ targetRoot: made.root, ...options })
    return { ...made, result }
  }
  const small = await answers({ count: 2, history: 0 }), large = await answers({ count: 60, history: 20 })
  assert.ok(large.bytes > small.bytes * 10, `${small.bytes} ${large.bytes}`)
  const size = ({ result }) => Object.fromEntries(Object.entries(result).map(([name, value]) => [name, Buffer.byteLength(JSON.stringify(value))]))
  assert.deepEqual(size(large), size(small))

  const { result, head, token, participant, store } = large, { id } = result.ready.value, text = 'The list opens faster', common = { schemaVersion: 1, ok: true, scope: 'clone' }
  assert.deepEqual(result['note --task'], { ...common, value: { task: 'T001', text } })
  assert.deepEqual(result['note --commit'], { ...common, value: { commit: head, text, code: [{ commit: head, text }] } })
  const { sessionBranch, ...ready } = result.ready
  assert.deepEqual(ready, { ...common, participant: id, value: { id, status: 'ready' } }); assert.equal(sessionBranch.reason, 'no-remote')
  // Nothing changed here, and the receipt still says where the participant stands.
  assert.deepEqual(result.close, { ...common, value: { id, status: 'ready', unchanged: true } })
  const { rejoin, ...withdrawn } = result.withdraw.value
  assert.deepEqual([withdrawn.id, withdrawn.status, withdrawn.contained, withdrawn.head], [participant, 'withdrawn', false, head]); assert.match(rejoin, /vibe integration ready --tag/)
  assert.deepEqual(result.accept, { ...common, value: { gate: { token, phase: 'verified', candidate: head, open: [] } }, nextAction: `Every required check passed on candidate ${head}. Land it: vibe integration finish --token ${token}` })
  // What was answered is what was saved.
  const { state } = await store.read()
  assert.deepEqual([state.releaseNotes, state.codeNotes, state.participants[id].status, state.participants[participant].status, state.gate.phase], [{ T001: text }, { [head]: text }, 'ready', 'withdrawn', 'verified'])
})

test('accept names the checks that are still open, and a refused one keeps its whole answer', async (t) => {
  const { root, store, token, head, runs } = await recordFixture(t, { count: 2, history: 0 }), { file } = Object.fromEntries(runs).accept
  const given = JSON.parse(await readFile(file, 'utf8')), accept = () => vibeIntegration({ targetRoot: root, step: 'accept', file })
  await writeFile(file, JSON.stringify({ ...given, checks: given.checks.map((entry) => ({ ...entry, status: 'not-run', reason: 'No screen here' })) }))
  const waiting = await accept()
  assert.deepEqual(waiting.value, { gate: { token, phase: 'waiting-agent', candidate: head, open: ['view-flow'] } })
  assert.match(waiting.nextAction, new RegExp(`vibe integration pending --token ${token}$`))
  assert.equal((await vibeIntegration({ targetRoot: root, step: 'pending', token })).gate.phase, 'waiting-agent')
  const other = { ...given, checks: given.checks.map((entry) => ({ ...entry, expected: 'Something else' })) }
  await writeFile(file, JSON.stringify(other))
  assert.deepEqual(await accept(), { schemaVersion: 1, ...await store.accept(other) })
})
