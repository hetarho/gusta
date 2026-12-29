import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openCoord } from '../src/coord-branch.mjs'
import { applyEvent, isoMinute, readSessions } from '../src/coord-doc.mjs'
import { heldTasks } from '../src/vibe-coord.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { startWork, configureWork, claimWork, claimNextWork, submitWork, workBoard } from '../src/work-groups.mjs'
import { claimReview, finishReview } from '../src/work-review.mjs'
import { openReservation } from '../src/work-reservation.mjs'
import { runWork } from '../src/work-runner.mjs'
import { readRuntime, transaction } from '../src/work-runtime.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { recordLimit } from '../src/provider-limits.mjs'
import { git, checkFile, commit, complete, laneFixture, laneAdapter, laneTask, providerStubs } from './helpers/work-fixture.mjs'

const verify = [checkFile('spec/ssot/ARCH.md')]
const runtime = (setup) => path.join(setup.root, '.git/gusta/v1')
const sessions = async (setup) => readSessions((await git(setup.root, 'show', 'gusta:SESSIONS.md')).stdout)
// The events of another session on the coordination branch.
const other = async (setup, ...events) => (await openCoord({ cwd: setup.root, remote: null })).update((text, { now }) =>
  events.reduce((next, event) => applyEvent(next, { tag: 'other', now, ...event }).text, applyEvent(text, { type: 'beat', tag: 'other', now, host: 'box', mode: 'pair' }).text))
const workersOf = async (log) => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter(({ role }) => role === 'worker').map(({ taskId }) => taskId)
async function until(check) {
  for (const end = Date.now() + 60000; Date.now() < end; await delay(50)) { const value = await check(); if (value) return value }
  throw new Error('timed out')
}

test('a start that finds a part held by another session stops with its name and holder, and leaves nothing behind', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a'], ['T002', '-', 'b']])
  const group = await startWork({ ...setup, name: 'held-start' })
  await other(setup, { type: 'reserve', lanes: ['a'], tasks: ['T001'] })
  const log = path.join(setup.temporary, 'dispatch.log'), adapter = await laneAdapter(setup, log)
  await assert.rejects(runWork({ ...setup, work: group.id, ...adapter, verify }), /T001\(lane a\): other 세션이 예약/)
  assert.equal((await readRuntime(runtime(setup))).groups[group.id].runner, undefined)
  const doc = await sessions(setup)
  assert.deepEqual([doc.active.map(({ tag }) => tag), doc.reserved.map(({ tag }) => tag)], [['other'], ['other']])
  assert.deepEqual(await workersOf(log), [])
})

test('a unit whose files another session holds waits while the others run, and starts once they are free', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a'], ['T002', 'T001', 'a'], ['T003', '-', 'b'], ['T004', '-', '-']])
  // Only the second step of lane a touches the file the other session works on.
  await writeFile(path.join(setup.root, 'spec/tasks/T002.lane.md'), laneTask('T002', 'T001', 'a').replace('touches:src/a/', 'touches:src/shared.mjs'))
  await writeFile(path.join(setup.root, 'spec/tasks/T004.lane.md'), laneTask('T004', '-', '-').replace('touches:-', 'touches:src/shared.mjs'))
  await commit(setup.root, 'touches')
  const group = await startWork({ ...setup, name: 'held-files', tasks: 'T001 T002 T003' })
  await other(setup, { type: 'beat', doing: 'T004' })
  const unit = (await workBoard({ ...setup, work: group.id })).units.find(({ key }) => key === 'lane:a')
  assert.equal(unit.claimable, false)
  assert.match(unit.reason, /T002: src\/shared\.mjs.*other.*T004/)
  const log = path.join(setup.temporary, 'dispatch.log'), adapter = await laneAdapter(setup, log)
  const running = runWork({ ...setup, work: group.id, ...adapter, verify }, { holdPollMs: 200 })
  const wait = await until(async () => (await readRuntime(runtime(setup))).groups[group.id].runner?.holdWait)
  assert.deepEqual(wait.tasks.map(({ id, tag, file }) => [id, tag, file]), [['T002', 'other', 'src/shared.mjs']])
  assert.deepEqual(await workersOf(log), ['T003'])
  const held = await sessions(setup), row = held.active.find(({ tag }) => tag === group.integrationTag)
  assert.deepEqual([row.mode, row.doing, row.branch], ['autopilot', '-', group.branch])
  assert.deepEqual(held.reserved.map(({ tag, lanes, tasks }) => [tag, lanes, tasks]), [[group.integrationTag, ['a', 'b'], ['T001', 'T002', 'T003']]])
  await other(setup, { type: 'release', task: 'T004' })
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.deepEqual([result.coordinationError, result.heldByOthers], [null, undefined])
  assert.deepEqual(await workersOf(log), ['T003', 'T001', 'T002'])
  const after = await sessions(setup)
  assert.deepEqual([after.active.map(({ tag }) => tag), after.reserved], [['other'], []])
})

test('a run left with held units alone ends held-by-others, also for a unit an earlier run began', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a'], ['T002', 'T001', 'a'], ['T003', '-', '-']])
  await writeFile(path.join(setup.root, 'spec/tasks/T003.lane.md'), laneTask('T003', '-', '-').replace('touches:-', 'touches:src/a/x.mjs'))
  await commit(setup.root, 'touches')
  const group = await startWork({ ...setup, name: 'held-end', tasks: 'T001 T002' })
  const log = path.join(setup.temporary, 'dispatch.log'), adapter = await laneAdapter(setup, log)
  const options = { ...setup, work: group.id, ...adapter, verify }
  assert.equal((await runWork({ ...options, maxDispatches: 1 })).outcome, 'dispatch-limit')
  assert.deepEqual((await sessions(setup)).reserved, [])
  await other(setup, { type: 'beat', doing: 'T003' })
  const ended = await runWork({ ...options, decisionWaitMs: 600 }, { holdPollMs: 200 })
  assert.equal(ended.outcome, 'held-by-others', JSON.stringify(ended))
  assert.deepEqual(ended.heldByOthers.map(({ id, tag, with: task, file }) => [id, tag, task, file]), [['T001', 'other', 'T003', 'src/a/x.mjs'], ['T002', 'other', 'T003', 'src/a/x.mjs']])
  assert.match(ended.hint, /other/)
  assert.deepEqual(await workersOf(log), ['T001'])
  await other(setup, { type: 'release', task: 'T003' })
  assert.equal((await runWork(options)).outcome, 'completed')
})

test('a coordination branch that cannot be used stops no run, and the result says so', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a']])
  const group = await startWork({ ...setup, name: 'no-record' })
  await git(setup.root, 'branch', '-f', 'gusta', 'trunk')
  const result = await runWork({ ...setup, work: group.id, ...await laneAdapter(setup, path.join(setup.temporary, 'dispatch.log')), verify })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.match(result.coordinationError, /gusta/)
})

test('a reservation gives a sign of life in time, takes what the group adds and leaves out what another session has', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a'], ['T002', '-', 'b']])
  const group = await startWork({ ...setup, name: 'alive' })
  let clock = Date.now()
  const reservation = openReservation(group, { now: () => clock, injected: { coord: { now: () => new Date(clock) } } })
  const tip = async () => (await git(setup.root, 'rev-parse', 'gusta')).stdout, mine = async () => (await sessions(setup)).reserved.find(({ tag }) => tag === group.integrationTag)
  await reservation.start()
  const first = await tip()
  clock += 29 * 60000
  await reservation.tick()
  assert.equal(await tip(), first)
  clock += 60000
  await reservation.tick()
  assert.notEqual(await tip(), first)
  assert.equal(Date.parse((await sessions(setup)).active[0].at), Math.floor(clock / 60000) * 60000)
  // The planning checkout splits off a task: it is reserved at once.
  await writeFile(path.join(group.path, 'spec/tasks/T003.lane.md'), laneTask('T003', '-', 'b'))
  const state = path.join(group.path, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace(/(\| T002 [^\n]*\n)/, '$1| T003 | lane | ARCH | - | todo |\n'))
  await commit(group.path, 'split')
  await reservation.tick()
  assert.deepEqual((await mine()).tasks, ['T001', 'T002', 'T003'])
  // Another device had T001 first, as a merge of the record leaves it.
  await (await openCoord({ cwd: setup.root, remote: null })).update((text, { now }) => {
    const kept = applyEvent(text, { type: 'reserved-keep', tag: group.integrationTag, lanes: ['b'], tasks: ['T002', 'T003'] }).text
    const joined = applyEvent(kept, { type: 'beat', tag: 'other', now, host: 'box', mode: 'pair' }).text
    return applyEvent(joined, { type: 'reserve', tag: 'other', lanes: [], tasks: ['T001'], now }).text
  })
  assert.deepEqual([...(await reservation.holds()).values()].map(({ id, tag, reason }) => [id, tag, reason]), [['T001', 'other', 'reserved']])
  const claimed = await claimNextWork({ ...setup, work: group.id, owner: 'w', holds: reservation.holds })
  assert.deepEqual(claimed.tasks, ['T002', 'T003'])
  await reservation.end()
  await reservation.tick()
  const after = await sessions(setup)
  assert.deepEqual([after.active.map(({ tag }) => tag), after.reserved.map(({ tag }) => tag), reservation.error], [['other'], ['other'], null])
})

test('finished tasks of the group do not hold it, those of another group do, and an old record gets a tag', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a']])
  const group = await startWork({ ...setup, name: 'own-rows' })
  await transaction(runtime(setup), (state) => { delete state.groups[group.id].integrationTag })
  const finished = (branch) => ({ type: 'task-done', tag: 'work', task: 'T001', branch, commit: 'abc' })
  const adapter = await laneAdapter(setup, path.join(setup.temporary, 'dispatch.log'))
  await other(setup, finished('work/else'))
  await assert.rejects(runWork({ ...setup, work: group.id, ...adapter, verify }), /T001.*work\(work\/else\)/)
  await other(setup, finished(group.branch))
  assert.equal((await runWork({ ...setup, work: group.id, ...adapter, verify })).outcome, 'completed')
  assert.match((await readRuntime(runtime(setup))).groups[group.id].integrationTag, /^[0-9a-f]{8}$/)
})

// A bare remote with the fixture's branch, and the coordination of another device on a clone of it.
async function twoDevices(setup) {
  const bare = path.join(setup.temporary, 'remote.git'), clone = path.join(setup.temporary, 'device')
  await git(setup.root, 'init', '--bare', '-b', 'trunk', bare)
  await git(setup.root, 'remote', 'add', 'origin', bare)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  await git(setup.root, 'clone', '-q', bare, clone)
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) await git(clone, 'config', key, value)
  const write = async (...events) => {
    const coord = await openCoord({ cwd: clone })
    await coord.sync()
    await coord.update((text, { now }) => events.reduce((next, event) => applyEvent(next, { tag: 'other', now, ...event }).text, applyEvent(text, { type: 'beat', tag: 'other', now, host: 'box', mode: 'pair' }).text))
    assert.equal((await coord.publish()).pushed, true)
  }
  return { shared: async () => readSessions((await git(bare, 'show', 'gusta:SESSIONS.md')).stdout),
    reserve: (task) => write({ type: 'reserve', lanes: [], tasks: [task] }), write }
}

// The workers of laneAdapter finish once the file `gate` is there.
async function gated(setup, gate) {
  const script = path.join(setup.temporary, 'lane-adapter.mjs')
  await writeFile(script, (await readFile(script, 'utf8')).replace("if(job.role==='worker') {", `if(job.role==='worker') { while(!fs.existsSync(${JSON.stringify(gate)})) await new Promise((resolve)=>setTimeout(resolve,20));`))
}

test('a claim takes in what another device reserved, although this clone has not fetched it', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', '-'], ['T002', '-', '-']])
  const group = await startWork({ ...setup, name: 'remote-hold' }), device = await twoDevices(setup)
  await device.reserve('T001')
  await assert.rejects(claimWork({ ...setup, work: group.id, task: 'T001' }), /T001: other 세션이 예약/)
  await device.reserve('T002')
  const next = await claimNextWork({ ...setup, work: group.id, owner: 'w' })
  assert.deepEqual([next.idle, next.skipped.map(({ task }) => task)], [true, ['T001', 'T002']])
})

test('a task that joins the scope of a run is not dispatched when another device reserved it first', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', '-'], ['T002', '-', '-']])
  const group = await startWork({ ...setup, name: 'grown-scope', tasks: 'T001', workers: 2 }), device = await twoDevices(setup)
  const log = path.join(setup.temporary, 'dispatch.log'), gate = path.join(setup.temporary, 'gate'), adapter = await laneAdapter(setup, log)
  await gated(setup, gate)
  const running = runWork({ ...setup, work: group.id, ...adapter, verify }, { holdPollMs: 200 })
  await until(async () => (await workersOf(log)).length)
  await device.reserve('T002')
  await configureWork({ ...setup, work: group.id, tasks: 'T001 T002' })
  await writeFile(gate, '')
  const result = await running
  assert.deepEqual(await workersOf(log), ['T001'])
  assert.deepEqual([result.outcome, result.heldByOthers.map(({ id, tag, reason }) => [id, tag, reason])], ['held-by-others', [['T002', 'other', 'reserved']]], JSON.stringify(result))
})

test('a unit that waits for files takes no slot from the review repair of another', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a'], ['T002', '-', 'b'], ['T003', '-', '-']])
  await writeFile(path.join(setup.root, 'spec/tasks/T003.lane.md'), laneTask('T003', '-', '-').replace('touches:-', 'touches:src/a/x.mjs'))
  await commit(setup.root, 'touches')
  const group = await startWork({ ...setup, name: 'one-slot', tasks: 'T001 T002', workers: 2 })
  const earlier = (slot) => `11111111-1111-4111-8111-111111111111/worker-${slot}`
  await claimWork({ ...setup, work: group.id, task: 'T001', owner: earlier(1) })
  const repair = await claimWork({ ...setup, work: group.id, task: 'T002', owner: earlier(2) })
  await complete(repair.workspace, 'T002')
  await submitWork({ ...setup, attempt: repair.id })
  const review = await claimReview({ ...setup, work: group.id, attempt: repair.id, owner: 'reviewer' })
  await finishReview({ ...setup, review: review.id, result: { verdict: 'changes_requested', summary: 'fix', findings: [{ priority: 'P2', where: 'T002.txt:1', message: 'fix' }] } })
  await configureWork({ ...setup, work: group.id, workers: 1 })
  await other(setup, { type: 'beat', doing: 'T003' })
  const log = path.join(setup.temporary, 'dispatch.log')
  const result = await runWork({ ...setup, work: group.id, ...await laneAdapter(setup, log), verify, decisionWaitMs: 600 }, { holdPollMs: 200 })
  assert.deepEqual(await workersOf(log), ['T002'], JSON.stringify(result))
  assert.deepEqual([result.outcome, result.attempts.map(({ taskId, status }) => [taskId, status])], ['held-by-others', [['T001', 'doing'], ['T002', 'integrated']]])
})

test('a reservation the remote did not take is published at the next heartbeat, and an end it did not take is reported', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', '-']])
  const group = await startWork({ ...setup, name: 'refused-push' }), { shared } = await twoDevices(setup)
  // Out of reach: the clone then leaves the remote alone for ten minutes.
  let refuses = true
  const remote = async (cwd, args) => {
    if (refuses) throw Object.assign(new Error('remote'), { stderr: 'Could not resolve host: example' })
    return (await git(cwd, ...args)).stdout
  }
  const reservation = openReservation(group, { injected: { coord: { remote } } })
  await reservation.start()
  assert.match(reservation.error, /network|backoff/)
  await assert.rejects(shared())
  const local = (await git(setup.root, 'rev-parse', 'gusta')).stdout
  refuses = false
  await reservation.tick()
  assert.deepEqual((await shared()).reserved.map(({ tag, tasks }) => [tag, tasks]), [[group.integrationTag, ['T001']]])
  assert.equal((await git(setup.root, 'rev-parse', 'gusta')).stdout, local)
  refuses = true
  await reservation.end()
  assert.match(reservation.error, /예약 해제가 원격에 반영되지 않아.*resolve host/)
  assert.deepEqual([(await sessions(setup)).reserved, (await shared()).reserved.length], [[], 1])
})

test('a task another device took from an attempt of this run is not dispatched again, and its holder is named', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'a'], ['T002', 'T001', 'a']])
  const group = await startWork({ ...setup, name: 'lost-step' })
  const log = path.join(setup.temporary, 'dispatch.log'), gate = path.join(setup.temporary, 'gate'), adapter = await laneAdapter(setup, log)
  await gated(setup, gate)
  const running = runWork({ ...setup, work: group.id, ...adapter, verify }, { holdPollMs: 200 })
  await until(async () => (await workersOf(log)).length)
  // As the merge of the remote's record leaves it.
  await other(setup, { type: 'reserved-keep', tag: group.integrationTag, lanes: [], tasks: ['T001'] }, { type: 'reserve', lanes: [], tasks: ['T002'] })
  await writeFile(gate, '')
  const result = await running
  assert.deepEqual(await workersOf(log), ['T001'], JSON.stringify(result))
  assert.deepEqual([result.outcome, result.heldByOthers.map(({ id, tag, reason }) => [id, tag, reason])], ['held-by-others', [['T002', 'other', 'reserved']]])
})

test('a stop while the start still waits for the remote ends the reservation', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', '-']])
  const group = await startWork({ ...setup, name: 'early-stop' }), { shared } = await twoDevices(setup)
  const log = path.join(setup.temporary, 'dispatch.log'), adapter = await laneAdapter(setup, log)
  const pushing = path.join(setup.temporary, 'pushing'), gate = path.join(setup.temporary, 'gate'), script = path.join(setup.temporary, 'run.mjs')
  await writeFile(script, `import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { runWork } from ${JSON.stringify(new URL('../src/work-runner.mjs', import.meta.url).href)}
const remote = async (cwd, args) => {
  const out = execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  if (args[0] === 'push') { writeFileSync(${JSON.stringify(pushing)}, ''); while (!existsSync(${JSON.stringify(gate)})) await new Promise((resolve) => setTimeout(resolve, 20)) }
  return out
}
const result = await runWork(${JSON.stringify({ targetRoot: setup.root, work: group.id, adapter: adapter.adapter, verify })}, { coordination: { coord: { remote } } })
process.stdout.write(JSON.stringify(result))
`)
  const child = execFile(process.execPath, [script], { encoding: 'utf8', env: adapter.env })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  let out = ''
  child.stdout.on('data', (data) => { out += data })
  const closed = new Promise((resolve) => child.once('close', resolve))
  await until(() => readFile(pushing).catch(() => null))
  assert.equal((await shared()).reserved.length, 1)
  child.kill('SIGTERM')
  await delay(100)
  await writeFile(gate, '')
  assert.equal(await closed, 0)
  assert.equal(JSON.parse(out).outcome, 'interrupted', out)
  assert.deepEqual([(await shared()).reserved, (await shared()).active, await workersOf(log)], [[], [], []])
  assert.equal((await readRuntime(runtime(setup))).groups[group.id].runner, undefined)
})

// T002 and T003 share a file. The group's reservation is the earlier one: of two made in one minute the smaller tag counts.
async function sharedFile(t, name, options) {
  const setup = await laneFixture(t, [['T001', '-', '-'], ['T002', '-', '-'], ['T003', '-', '-']])
  for (const id of ['T002', 'T003']) await writeFile(path.join(setup.root, `spec/tasks/${id}.lane.md`), laneTask(id, '-', '-').replace('touches:-', 'touches:src/shared.mjs'))
  await commit(setup.root, 'touches')
  const group = await startWork({ ...setup, name, ...options })
  return { setup, group, device: await twoDevices(setup) }
}

test('a unit another group has at work holds its files although that group reserved later, and what this run has at work is on the record', async (t) => {
  const { setup, group, device } = await sharedFile(t, 'at-work', { tasks: 'T001', workers: 2 })
  const log = path.join(setup.temporary, 'dispatch.log'), gate = path.join(setup.temporary, 'gate'), adapter = await laneAdapter(setup, log)
  await gated(setup, gate)
  const running = runWork({ ...setup, work: group.id, ...adapter, verify }, { holdPollMs: 200 })
  await until(async () => (await workersOf(log)).length)
  const mine = async () => (await device.shared()).reserved.find(({ tag }) => tag === group.integrationTag)
  assert.deepEqual((await mine()).working, ['T001'])
  await device.write({ type: 'reserve', lanes: [], tasks: ['T003'] }, { type: 'at-work', tasks: ['T003'] })
  await configureWork({ ...setup, work: group.id, tasks: 'T001 T002' })
  await writeFile(gate, '')
  const wait = await until(async () => (await readRuntime(runtime(setup))).groups[group.id].runner?.holdWait)
  assert.deepEqual(wait.tasks.map(({ id, tag, with: task, file }) => [id, tag, task, file]), [['T002', 'other', 'T003', 'src/shared.mjs']])
  assert.deepEqual(await workersOf(log), ['T001'])
  await device.write({ type: 'at-work', tasks: [] })
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.deepEqual(await workersOf(log), ['T001', 'T002'])
})

test('of two groups that begin units on one file at once, the one the remote took second lets go', async (t) => {
  const { setup, group, device } = await sharedFile(t, 'at-once')
  let first = null
  const remote = async (cwd, args) => {
    if (args[0] === 'push' && first) { const run = first; first = null; await run() }
    return (await git(cwd, ...args)).stdout
  }
  const reservation = openReservation(group, { working: async (begun) => begun.has('x') ? ['T002'] : [], injected: { coord: { remote } } })
  const mine = async () => (await device.shared()).reserved.find(({ tag }) => tag === group.integrationTag)
  await reservation.start()
  // The other's push arrives between this group's look at the record and its own push.
  first = () => device.write({ type: 'at-work', tasks: ['T003'] })
  assert.deepEqual((await reservation.begin('x', ['T002'])).map(({ id, tag, reason, file }) => [id, tag, reason, file]), [['T002', 'other', 'files', 'src/shared.mjs']])
  assert.equal(first, null)
  assert.equal((await mine()).working, undefined)
  await device.write({ type: 'at-work', tasks: [] })
  assert.deepEqual(await reservation.begin('x', ['T002']), [])
  assert.deepEqual((await mine()).working, ['T002'])
  // From now on it is the other that waits, and a heartbeat keeps the record as it is.
  await reservation.tick()
  assert.deepEqual([(await mine()).working, reservation.error], [['T002'], null])
})

test('a unit split off during a run holds its files on a device whose planning does not know it', async (t) => {
  const { setup, group, device } = await sharedFile(t, 'split-files', { tasks: 'T001' })
  const reservation = openReservation(group, { working: async (begun) => begun.has('x') ? ['T004'] : [] })
  const mine = async () => (await device.shared()).reserved.find(({ tag }) => tag === group.integrationTag)
  await reservation.start()
  const state = path.join(group.path, 'spec/STATE.md')
  const plan = async (id, touches, dep = '-') => {
    await writeFile(path.join(group.path, `spec/tasks/${id}.lane.md`), laneTask(id, dep, '-').replace('touches:-', `touches:${touches}`))
    const text = await readFile(state, 'utf8')
    if (!text.includes(`| ${id} |`)) await writeFile(state, text.replace(/(\| T003 [^\n]*\n)/, `$1| ${id} | lane | ARCH | ${dep} | todo |\n`))
    await commit(group.path, 'plan')
    reservation.add(id)
    await reservation.tick()
  }
  // The other device: its checkout has T002 and T003 on the same file and no T004.
  const session = await vibeSession({ targetRoot: path.join(setup.temporary, 'device') })
  const blocked = async () => (await heldTasks(session, { tag: 'other', doc: await device.shared(), now: isoMinute() })).filter(({ reason }) => reason === 'files').map(({ id, tag, file, with: task }) => [id, tag, file, task])
  const both = ['T002', 'T003'].map((id) => [id, group.integrationTag, 'src/shared.mjs', 'T004'])
  // Reserved and still without a worker, then at work.
  await plan('T004', 'src/shared.mjs')
  assert.deepEqual([(await mine()).working, await blocked()], [undefined, both])
  assert.deepEqual(await reservation.begin('x', ['T004']), [])
  await device.write({ type: 'reserve', lanes: [], tasks: ['T002'] })
  assert.deepEqual([(await mine()).working, await blocked()], [['T004'], both])
  // Planning changes what it declares: the next heartbeat says so.
  await plan('T004', 'src/moved.mjs')
  assert.deepEqual([(await mine()).files, await blocked()], [{ T004: ['src/moved.mjs'] }, []])
  // A task that waits for one of the other session holds no file until then: the two would wait for each other.
  await plan('T005', 'src/shared.mjs', 'T002')
  assert.deepEqual([(await mine()).tasks, (await mine()).files, await blocked()], [['T001', 'T004', 'T005'], { T004: ['src/moved.mjs'] }, []])
  await reservation.cancel('x')
  assert.deepEqual([(await mine()).working, reservation.error], [undefined, null])
})

test('a unit that finds every tool at its limit never stands as at work', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', '-']])
  const group = await startWork({ ...setup, name: 'limited' })
  const env = await providerStubs(setup, ''), models = [{ model: 'opus', efforts: ['low', 'medium', 'high'], context: null }]
  await recordLimit(runtime(setup), { tool: 'claude', kind: 'usage-limit', resetAt: new Date(Date.now() + 3600000).toISOString() })
  const result = await runWork({ ...setup, work: group.id, env, verify, autopilot: true, pollMs: 20, limitWaitMs: 1000 }, { catalog: () => buildCatalog({ claude: { installed: true, loggedIn: true, models } }, ['claude']) })
  assert.deepEqual([result.outcome, result.dispatched], ['usage-limit', 0], JSON.stringify(result))
  const history = (await git(setup.root, 'log', '-p', '--format=', 'gusta', '--', 'SESSIONS.md')).stdout
  assert.match(history, /\| tag \| at \| lanes \| tasks \|/)
  assert.doesNotMatch(history, /working \|/)
})
