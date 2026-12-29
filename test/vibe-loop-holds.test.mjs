import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { vibeBeat, vibeClaim } from '../src/vibe.mjs'
import { readSessions, ClaimError } from '../src/coord-doc.mjs'
import { HOLD_WAIT } from '../src/task-holds.mjs'
import { sessionHolds } from '../src/loop-control.mjs'

// What a run reserves (ARCH-53), and how it waits for what another session holds. No test sleeps: `sleep` moves the clock.
const MINUTE = 60000
const sessions = async (root) => readSessions(await git(root, 'show', 'gusta:SESSIONS.md'))
const reserved = async (root, tag = 't060') => { const row = (await sessions(root)).reserved.find((entry) => entry.tag === tag); return row && [row.lanes.join(' '), row.tasks.join(' ')] }
const events = async (result, type) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.type === type)
const completed = async (root, id) => {
  await archiveTask(root, id)
  await writeFile(path.join(root, `${id}.js`), `// ${id}\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
}
// lanes, files: per task what its file declares. other(claim): what session aaaa does before the run.
async function project(t, count, { lanes = {}, files = {}, other } = {}) {
  const { root } = await fixture(t, count, { apart: true })
  for (const id of new Set([...Object.keys(lanes), ...Object.keys(files)])) {
    const file = path.join(root, `spec/tasks/${id}.example.md`), text = await readFile(file, 'utf8')
    await writeFile(file, text.replace(/touches:\S+/, `touches:${files[id] ?? `src/${id}.js`}${lanes[id] ? ` | lane:${lanes[id]}` : ''}`))
  }
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'declare', '--allow-empty')
  await vibeBeat({ targetRoot: root, tag: 'aaaa', host: 'other-device', mode: 'pair' })
  await other?.((options) => vibeClaim({ targetRoot: root, tag: 'aaaa', ...options }))
  return root
}
// unit(id): what happens inside a unit. waited(): what happens during one sleep, which moves the clock by `step`.
async function run(root, options, { unit, waited, step = MINUTE, ...deps } = {}) {
  const units = [], sleeps = []
  let offset = 0
  const result = await vibeLoop({ targetRoot: root, tag: 't060', provider: 'claude', maxUnits: 9, ...options }, { preflight: async () => ({ ok: true, checks: [] }), check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    now: () => Date.now() + offset, sleep: async (ms) => { sleeps.push(ms); offset += step; await waited?.() },
    execute: async (_, job) => { const id = job.brief.taskId; units.push([id, ...await reserved(root) ?? []]); return await unit?.(id) ?? completed(root, id) }, ...deps })
  return { result, units, sleeps }
}

test('a scope is reserved whole before the first unit: a lane by name when all its open tasks are in it, else by ID', async (t) => {
  const root = await project(t, 4, { lanes: { T001: 'alpha', T002: 'alpha', T003: 'beta', T004: 'beta' } })
  const { result, units } = await run(root, { tasks: 'T001,T002,T003' })
  assert.equal(result.reason, 'scope-done', result.error)
  assert.deepEqual(units, ['T001', 'T002', 'T003'].map((id) => [id, 'alpha', 'T001 T002 T003']))
  assert.equal(await reserved(root), undefined)
})

test('a scope another session holds a part of stops before any unit, names it and reserves nothing', async (t) => {
  const root = await project(t, 3, { other: (claim) => claim({ tasks: 'T002' }) })
  const { result, units, sleeps } = await run(root, { tasks: 'T001,T002' })
  assert.deepEqual([result.reason, result.objectiveComplete, units, sleeps], ['held-by-others', false, [], []], result.error)
  assert.deepEqual(result.heldByOthers, [{ task: 'T002', owner: 'aaaa', reason: 'reserved' }])
  assert.match(result.continuation.next, /T002: session aaaa reserved it/)
  assert.deepEqual([await reserved(root), await reserved(root, 'aaaa')], [undefined, ['', 'T002']])
})

test('a run without a scope reserves the lane or the task it works on and gives it up when that is finished', async (t) => {
  const root = await project(t, 4, { lanes: { T001: 'alpha', T003: 'alpha' } })
  const { result, units } = await run(root, {})
  assert.equal(result.reason, 'no-work', result.error)
  assert.deepEqual(units, [['T001', 'alpha', 'T001 T003'], ['T003', 'alpha', 'T001 T003'], ['T002', '', 'T002'], ['T004', '', 'T004']])
  assert.equal(await reserved(root), undefined)
})

test('a task that joins the scope while another session holds it is named, and the run waits for it without a session', async (t) => {
  const root = await project(t, 2)
  const paused = []
  let polls = 0
  const { result, units, sleeps } = await run(root, { tasks: 'T001,T002' }, {
    integration: async () => ({ ok: true, verified: true, landed: null, pushed: null }), pauseIntegration: async (context, tag, reason) => { paused.push([tag, reason]) },
    unit: async (id) => {
      if (id !== 'T001') return
      const state = path.join(root, 'spec/STATE.md'), task = await readFile(path.join(root, 'spec/tasks/T002.example.md'), 'utf8')
      await writeFile(path.join(root, 'spec/tasks/T003.example.md'), task.replace('T002', 'T003').replace('dep:-', 'dep:T001').replace('T002.js', 'T003.js'))
      await writeFile(state, (await readFile(state, 'utf8')).replace('\n\n## next', '\n| T003 | example | ARCH | T001 | todo |\n\n## next'))
      await vibeClaim({ targetRoot: root, tag: 'aaaa', tasks: 'T003' })
    },
    waited: async () => { if (++polls === 2) await vibeClaim({ targetRoot: root, tag: 'aaaa', release: true }) } })
  assert.equal(result.reason, 'scope-done', result.error)
  assert.deepEqual(units.map(([id]) => id), ['T001', 'T002', 'T003'])
  // Reserved again with what joined, once it was free.
  assert.deepEqual(units[2], ['T003', '', 'T001 T002 T003'])
  assert.deepEqual(sleeps, [HOLD_WAIT.pollMs, HOLD_WAIT.pollMs])
  assert.deepEqual((await events(result, 'task-held')).map(({ task, owner, reason }) => [task, owner, reason]), [['T003', 'aaaa', 'reserved']])
  assert.deepEqual((await events(result, 'held-wait')).map(({ waits }) => waits), [[{ task: 'T003', owner: 'aaaa', reason: 'reserved' }]])
  // It ran in the end, and the receipt still says who had held it.
  assert.deepEqual([result.heldByOthers, result.heldSeen, result.finishedSummary.heldSeen], [undefined, ...Array(2).fill([{ task: 'T003', owner: 'aaaa', reason: 'reserved' }])])
  assert.deepEqual([paused, (await sessions(root)).inbox], [[['t060', 'held-wait']], []])
})

for (const tasks of ['T002,T003', undefined]) test(`a run left with waiting tasks shows life and ends when the final reserve begins (${tasks ? 'a scope' : 'no scope'})`, async (t) => {
  const root = await project(t, 3, { files: { T001: 'a.js', T002: 'a.js' }, other: (claim) => claim({ task: 'T001' }) })
  const file = path.join(root, 'spec/tasks/T003.example.md'), state = path.join(root, 'spec/STATE.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:T002'))
  await writeFile(state, (await readFile(state, 'utf8')).replace('| T003 | example | ARCH | - |', '| T003 | example | ARCH | T002 |'))
  await git(root, 'commit', '-qam', 'order')
  const beats = [], during = []
  const { result, units, sleeps } = await run(root, { tasks, maxHours: 2 }, { step: 20 * MINUTE, waited: async () => { during.push(await reserved(root)) },
    beat: async (options) => { beats.push(options.end ? 'end' : options.mode ?? 'refresh'); return vibeBeat(options) } })
  assert.deepEqual([result.reason, result.ok, units], ['held-by-others', true, []], result.error)
  assert.deepEqual(result.heldByOthers, [{ task: 'T002', owner: 'aaaa', reason: 'files', file: 'a.js' }, { task: 'T003', owner: 'aaaa', reason: 'files', file: 'a.js', dep: 'T002' }])
  assert.match(result.continuation.next, /T002: session aaaa holds a\.js; T003 needs T002: session aaaa holds a\.js/)
  assert.ok(sleeps.length >= 3 && sleeps.every((ms) => ms <= HOLD_WAIT.pollMs), sleeps.join())
  assert.equal((await events(result, 'held-wait')).length, 1)
  assert.ok(beats.filter((beat) => beat === 'refresh').length >= 1, beats.join())
  assert.deepEqual(during[0], tasks ? ['', 'T002 T003'] : undefined)
  assert.equal(await reserved(root), undefined)
})

test('a wait for outside work that passes the first renewal keeps the row alive and the session paused at the shared gate until it ends', async (t) => {
  const root = await project(t, 1), over = path.join(path.dirname(root), 'job.done')
  // As the shared gate has it: a beat or a claim joins as working, the wait pauses.
  let gate = null, launched = false
  const beats = [], seen = []
  const { result, units, sleeps } = await run(root, { tasks: 'T001' }, { step: 20 * MINUTE,
    integration: async () => ({ ok: true, verified: true, landed: null, pushed: null }), pauseIntegration: async (context, tag, reason) => { gate = `paused ${reason}` },
    beat: async (options) => { beats.push(options.end ? 'end' : options.mode ?? 'refresh'); const row = await vibeBeat(options); gate = 'working'; return row },
    claim: async (options) => { const taken = await vibeClaim(options); gate = 'working'; return taken },
    waited: async () => { seen.push(gate); if (seen.length === 4) await writeFile(over, 'done') },
    unit: async (id) => {
      if (launched) { assert.equal(gate, 'working'); return }
      launched = true
      return { exitCode: 0, result: { kind: 'task', id, outcome: 'blocked', pushed: false, next: '', blocker: { dependency: 'the build job', resume: 'collect its output', until: `test -f ${over}` } } }
    } })
  assert.deepEqual([result.reason, units.length, sleeps.length], ['scope-done', 2, 4], result.error)
  assert.ok(beats.includes('refresh'), beats.join())
  assert.deepEqual(seen, Array(4).fill('paused external-wait'))
})

test('the model probe waits for the first unit while other sessions hold everything, the other checks do not', async (t) => {
  for (const [tasks, claim, expected, reason] of [
    ['T002', { task: 'T001' }, ['checks', 'sleep', 'probe', 'unit T002'], 'scope-done'],
    ['T001,T003', { tasks: 'T001' }, ['checks'], 'held-by-others'],
    ['T003', { task: 'T001' }, ['probe', 'unit T003'], 'scope-done'],
  ]) {
    const root = await project(t, 3, { files: { T001: 'a.js', T002: 'a.js' }, other: (take) => take(claim) }), order = []
    const { result } = await run(root, { tasks }, { preflight: async ({ probe }) => { order.push(probe ? 'probe' : 'checks'); return { ok: true, checks: [] } },
      waited: async () => { order.push('sleep'); await vibeBeat({ targetRoot: root, tag: 'aaaa', doing: '-' }) }, unit: async (id) => { order.push(`unit ${id}`) } })
    assert.deepEqual([order, result.reason], [expected, reason], result.error)
  }
})

test('a prerequisite outside --tasks is waited for while another session holds it, and refused when none does', async (t) => {
  const root = await project(t, 2, { other: (claim) => claim({ task: 'T001' }) })
  const file = path.join(root, 'spec/tasks/T002.example.md'), state = path.join(root, 'spec/STATE.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:T001'))
  await writeFile(state, (await readFile(state, 'utf8')).replace('| T002 | example | ARCH | - |', '| T002 | example | ARCH | T001 |'))
  await git(root, 'commit', '-qam', 'order')
  // The other session finishes it, and its work arrives here.
  const { result, units, sleeps } = await run(root, { tasks: 'T002' }, { waited: async () => { await completed(root, 'T001'); await vibeBeat({ targetRoot: root, tag: 'aaaa', doing: '-' }) } })
  assert.deepEqual([units.map(([id]) => id), sleeps.length, result.reason], [['T002'], 1, 'scope-done'], result.error)
  assert.deepEqual((await events(result, 'held-wait')).map(({ waits }) => waits), [[{ task: 'T002', owner: 'aaaa', reason: 'claimed', dep: 'T001' }]])
  await git(root, 'reset', '-q', '--hard', 'HEAD~2')
  await assert.rejects(run(root, { tasks: 'T002' }), /범위 밖 선행/)
})

test('a part the remote had first is named and the run goes on with the rest; a run that fails leaves no reservation', async (t) => {
  const root = await project(t, 2)
  const { result, units } = await run(root, { tasks: 'T001,T002' }, {
    hold: async (options) => {
      await vibeClaim({ targetRoot: root, tag: 'aaaa', tasks: 'T002' })
      return { ...await vibeClaim({ ...options, tasks: ['T001'] }), lost: [{ task: 'T002', owner: 'aaaa', reason: 'reserved' }] }
    },
    unit: async () => { throw new Error('adapter broke') } })
  assert.deepEqual([units, result.reason, result.error], [[['T001', '', 'T001']], 'failed', 'adapter broke'])
  assert.deepEqual(result.heldByOthers, [{ task: 'T002', owner: 'aaaa', reason: 'reserved', lost: true }])
  assert.deepEqual((await events(result, 'task-held')).map(({ task, owner }) => [task, owner]), [['T002', 'aaaa']])
  assert.equal(await reserved(root), undefined)
})

// A project with a remote that takes every branch but the coordination branch while `block` stands.
async function published(t, count) {
  const root = await project(t, count), remote = path.join(path.dirname(root), 'remote.git'), hook = path.join(remote, 'hooks/pre-receive')
  await git(root, 'init', '-q', '--bare', '-b', 'main', remote); await git(root, 'remote', 'add', 'origin', remote); await git(root, 'push', '-q', '-u', 'origin', 'main', 'gusta')
  const block = async () => { await writeFile(hook, '#!/bin/sh\nwhile read old new ref; do [ "$ref" = refs/heads/gusta ] && { echo "coordination refused" >&2; exit 1; }; done\nexit 0\n'); await chmod(hook, 0o755) }
  return { root, block, open: () => rm(hook), there: async () => readSessions(await git(remote, 'show', 'gusta:SESSIONS.md')) }
}

test('no unit starts while the remote does not take the reservation and the claim: tried again, then the run ends with the cause', async (t) => {
  const { root, block, there } = await published(t, 1)
  await block()
  const { result, units, sleeps } = await run(root, { tasks: 'T001' })
  assert.deepEqual([result.reason, units, sleeps], ['claim-unpublished', [], Array(3).fill(HOLD_WAIT.pollMs)], result.error)
  assert.match(result.unpublished.error, /coordination refused|pre-receive/)
  assert.match(result.continuation.next, /the remote did not take the coordination branch \(push-failed: /)
  // Nothing of this session was ever there, so nothing is left there to end.
  assert.deepEqual([result.unreleased, (await there()).reserved], [undefined, []])
})

test('a claim the remote takes on a later try starts the unit, with the reservation visible there', async (t) => {
  const { root, block, open, there } = await published(t, 1)
  await block()
  const seen = []
  const { result, units, sleeps } = await run(root, { tasks: 'T001' }, { waited: open, unit: async () => { seen.push((await there()).reserved.map(({ tag, tasks }) => [tag, tasks])) } })
  assert.deepEqual([result.reason, result.ok, units.length, sleeps.length, result.unpublished], ['scope-done', true, 1, 1, undefined], result.error)
  assert.deepEqual([seen, (await there()).reserved], [[[['t060', ['T001']]]], []])
})

for (const tasks of ['T001', undefined]) test(`an end of the reservation that the remote does not take is named with the command that sends it (${tasks ? 'a scope' : 'no scope'})`, async (t) => {
  const { root, block, open, there } = await published(t, 1)
  const { result } = await run(root, { tasks }, { unit: block })
  assert.deepEqual([result.units, result.ok], [1, false], result.error)
  assert.deepEqual([result.unreleased.tasks, result.unreleased.command], [['T001'], 'vibe beat --tag t060 --end'])
  assert.match(result.continuation.next, /still shows session t060 holding T001, .*vibe beat --tag t060 --end ends it there/)
  await open()
  await vibeBeat({ targetRoot: root, tag: 't060', end: true })
  assert.deepEqual([(await there()).reserved, (await there()).active.map(({ tag }) => tag)], [[], ['aaaa']])
})

test('a claim refused in a race is tried again once the next status calls the task free; one that is always refused ends the run', async (t) => {
  for (const [refusals, ran, reason] of [[1, ['T001'], 'no-work'], [Infinity, [], 'no-work']]) {
    const root = await project(t, 1)
    let claims = 0
    const { result, units } = await run(root, {}, { claim: async (options) => {
      if (++claims <= refusals) throw new ClaimError('T001 waits', { task: 'T001', owner: 'aaaa', reason: 'files', file: 'a.js' })
      return vibeClaim(options)
    } })
    assert.deepEqual([units.map(([id]) => id), result.reason, claims], [ran, reason, 2], result.error)
  }
})

test('only what waits for a session alone counts, and a run without a scope leaves the tasks of others to them', () => {
  const row = (id, dep = '-', st = 'todo') => ({ id, dep, st })
  const status = { held: [{ id: 'T001', tag: 'aaaa', reason: 'claimed' }, { id: 'T006', tag: null, reason: 'landed' }],
    remaining: [row('T001', '-', 'todo'), row('T002', 'T001'), row('T003', 'T001 T004'), row('T004', '-', 'blocked@261201'), row('T005'), row('T006'), row('T007', 'T008'), row('T008', 'T007')] }
  const needs = { task: 'T002', owner: 'aaaa', reason: 'claimed', dep: 'T001' }
  assert.deepEqual(sessionHolds(status, { scoped: true }), [{ task: 'T001', owner: 'aaaa', reason: 'claimed' }, needs])
  assert.deepEqual(sessionHolds(status), [needs])
  assert.deepEqual(sessionHolds(status, { parked: new Set(['T002']) }), [])
})
