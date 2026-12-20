import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { transaction } from '../src/work-runtime.mjs'
import { recordProgress } from '../src/work-progress.mjs'
import { runnerHeartbeat } from '../src/work-runner.mjs'

const THEN = '2026-01-01T00:00:00.000Z', NOW = '2026-01-01T00:00:10.000Z'
// A registry at the moment a heartbeat fires. Every status is a value no code writes, so a write the
// heartbeat should not make shows up as a changed path instead of repeating what is already there.
const dispatch = (id) => ({ id, runner: 'run', role: '~role', status: '~dispatch', startedAt: THEN })
const review = (id) => ({ id, owner: 'run/reviewer-1', status: '~review', createdAt: THEN, heartbeatAt: THEN })
const attempt = (id, taskId, extra) => ({ id, group: 'g', taskId, owner: `run/${id}`, status: '~attempt', createdAt: THEN, heartbeatAt: THEN, ...extra })
const registry = () => ({ schemaVersion: 1,
  groups: { g: { id: 'g', branch: 'work/g', status: '~group', createdAt: THEN, runner: { id: 'run', adapter: '~adapter', pid: 1, host: 'h', startedAt: THEN, heartbeatAt: THEN } } },
  attempts: {
    worker: attempt('worker', 'T001', { dispatch: dispatch('d1') }),
    reviewed: attempt('reviewed', 'T002', { dispatch: dispatch('d2'), review: review('r2') }),
    settled: attempt('settled', 'T003', { dispatch: dispatch('d3') }),
    redispatched: attempt('redispatched', 'T004', { dispatch: dispatch('d4-next') }),
    rereviewed: attempt('rereviewed', 'T005', { dispatch: dispatch('d5'), review: review('r5-next') }),
  },
  history: [{ sequence: 1, at: THEN, type: 'group', group: 'g', previousStatus: null, status: '~group', changes: { id: 'g', status: '~group' } }] })
const beat = (extra = {}) => ({ group: 'g', run: 'run', recorded: false, ...extra,
  jobs: new Map([
    ['d1', { id: 'd1', attempt: 'worker' }],
    ['d2', { id: 'd2', attempt: 'reviewed', review: { id: 'r2' } }],
    // Not beaten: a settled job, a job whose attempt was dispatched again and a job whose attempt is gone.
    ['d3', { id: 'd3', attempt: 'settled', settled: true }],
    ['d4', { id: 'd4', attempt: 'redispatched' }],
    ['d6', { id: 'd6', attempt: 'gone' }],
    // Beaten on the attempt only: its review was replaced by another one.
    ['d5', { id: 'd5', attempt: 'rereviewed', review: { id: 'r5' } }],
  ]) })
// Every leaf path whose value differs, added and removed ones included.
const leaves = (value, at = '') => value && typeof value === 'object' && Object.keys(value).length
  ? Object.entries(value).flatMap(([key, inner]) => leaves(inner, at ? `${at}.${key}` : key)) : [[at, JSON.stringify(value)]]
const changed = (before, after) => {
  const old = new Map(leaves(before)), next = new Map(leaves(after))
  return [...new Set([...old.keys(), ...next.keys()])].filter((at) => old.get(at) !== next.get(at)).sort()
}

async function seeded(t, state) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-runtime-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const text = `${JSON.stringify(state, null, 2)}\n`
  await writeFile(path.join(root, 'state.json'), text)
  return { root, text, read: () => readFile(path.join(root, 'state.json'), 'utf8') }
}

// The heartbeat transaction skips the history diff. This is what makes that lossless: when a field the
// heartbeat writes joins a work-progress pick list, recordProgress adds an entry here and this fails.
// The exact path list fails first when the heartbeat writes anything else, or beats a job it must skip.
test('heartbeat가 쓰는 필드는 이력이 기록하는 필드가 아니다', () => {
  const state = registry(), previous = structuredClone(state)
  runnerHeartbeat(state, beat(), () => NOW)
  assert.deepEqual(changed(previous, state), ['attempts.rereviewed.heartbeatAt', 'attempts.reviewed.heartbeatAt', 'attempts.reviewed.review.heartbeatAt', 'attempts.worker.heartbeatAt', 'groups.g.runner.heartbeatAt'])
  recordProgress(previous, state)
  assert.deepEqual(state.history, previous.history)
})

test('transaction: heartbeat는 이력 비교를 건너뛰어도 같은 바이트를 쓴다 (history 키가 없는 파일 포함)', async (t) => {
  const { history, ...legacy } = registry()
  for (const [name, state] of [['history', registry()], ['no history key', legacy]]) {
    const written = []
    for (const options of [undefined, { history: false }]) {
      const file = await seeded(t, state)
      await transaction(file.root, (live) => runnerHeartbeat(live, beat(), () => NOW), options)
      written.push(await file.read())
    }
    assert.equal(written[1], written[0], name)
    const after = JSON.parse(written[1])
    assert.equal(after.groups.g.runner.heartbeatAt, NOW, name)
    assert.deepEqual(after.history, state.history ?? [], name)
    assert.equal(Object.keys(after).at(-1), 'history', name)
  }
})

test('transaction: 소유가 바뀐 heartbeat는 아무것도 쓰지 않고 lock을 풀며, 기록된 뒤의 heartbeat는 조용히 지나간다', async (t) => {
  const file = await seeded(t, registry())
  await assert.rejects(transaction(file.root, (live) => runnerHeartbeat(live, beat({ run: 'other' }), () => NOW), { history: false }), /runner ownership changed/)
  assert.equal(await file.read(), file.text)
  assert.deepEqual(await readdir(file.root), ['state.json'])
  await transaction(file.root, (live) => runnerHeartbeat(live, beat({ run: 'other', recorded: true }), () => NOW), { history: false })
  assert.equal(await file.read(), file.text)
  assert.deepEqual(await readdir(file.root), ['state.json'])
})
