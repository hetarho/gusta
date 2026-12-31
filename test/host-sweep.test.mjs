// The server's own removal (ARCH-33, ARCH-34): every project at the start and every hour, with the three removals,
// the timer and the process table injected. No Git, no model and no session.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AGENT_FOLDER, create, OWNER_FILE, removeDeadFolders, SWEEP_INTERVAL_MS, sweepLine, UNOWNED_KEEP_MS } from '../src/host-sweep.mjs'
import { createConversations } from '../src/web-conversations.mjs'

const PROJECTS = [{ id: 'p1', root: '/srv/one' }, { id: 'p2', root: '/srv/two' }, { id: 'p3', root: '/srv/three' }]
const NOTHING = { removed: {}, freedBytes: 0, keptUnlanded: 0 }

test('busy conversations include active states and kept waiting keys', async () => {
  const journal = { since: () => [], subscribe: () => () => {}, append() {} }
  const service = createConversations({ dir: '/nonexistent', journal, store: async () => ({ list: async () => ({ conversations: [] }), runs: async () => false }) })
  service.waitingSource('rooms', () => ['p1/cut', 'p2/other'])
  service.waitingSource('lobby', () => ['lobby-wait'])
  service.setState('room:p1', 'active', { state: 'working' })
  service.setState('room:p1', 'stopped', { state: 'stopped' })
  service.setState('room:p1', 'question', { state: 'question' })
  assert.deepEqual(new Set(await service.busy('room:p1')), new Set(['active', 'question', 'cut']))
  assert.deepEqual(await service.busy('lobby'), ['lobby-wait'])
  await service.dispose()
})

test('the lobby runs without projects and a failure does not prevent project removal', async t => {
  const first = await setup(t, { lobby: async () => ({ removed: { files: 2 }, freedBytes: 1024, keptUnlanded: 0 }) }, { projects: [] })
  await first.service.started
  assert.deepEqual(first.logs, ['Removed attached files kept 7 days without use: 2 · 1 KB freed.\n'])
  const second = await setup(t, { lobby: async () => { throw Error('/private') } }, { projects: PROJECTS.slice(0, 1) })
  await second.service.started
  assert.deepEqual(second.calls, ['workspaces p1', 'removal p1', 'records p1'])
  assert.deepEqual(second.logs, ['The removal skipped the lobby.\n'])
})

// `steps`: the three removals. A missing one removes nothing.
async function setup(t, steps = {}, { projects = PROJECTS } = {}) {
  const calls = [], told = [], logs = [], timers = []
  const step = name => async project => { calls.push(`${name} ${project.id}`); return await steps[name]?.(project) ?? NOTHING }
  const timer = { unref() { timer.unrefd = true } }
  const service = await create({
    env: {}, log: text => logs.push(text),
    services: { projects: { list: async () => projects }, rooms: { tell: async (id, text) => { told.push([id, text]) } } },
    deps: {
      projectAccess: async () => assert.fail('every removal is injected'),
      sweep: {
        lobby: async () => await steps.lobby?.() ?? NOTHING, workspaces: step('workspaces'), removal: step('removal'), records: step('records'), removeDeadFolders: async () => 0,
        timers: { set: (run, ms) => { timers.push({ run, ms }); return timer }, clear: given => { timer.cleared = given === timer } },
      },
    },
  })
  t.after(() => service.dispose())
  return { service, calls, told, logs, timers, timer }
}

test('the start and every interval run the three removals for each project', async t => {
  const { service, calls, told, timers, timer } = await setup(t)
  await service.started
  const once = PROJECTS.flatMap(({ id }) => [`workspaces ${id}`, `removal ${id}`, `records ${id}`])
  assert.deepEqual(calls, once)
  assert.equal(SWEEP_INTERVAL_MS, 60 * 60 * 1000)
  assert.deepEqual(timers.map(({ ms }) => ms), [SWEEP_INTERVAL_MS])
  assert.equal(timer.unrefd, true)
  await timers[0].run()
  assert.deepEqual(calls, [...once, ...once])
  // Nothing went: the rooms hear nothing.
  assert.deepEqual(told, [])
  service.dispose()
  assert.equal(timer.cleared, true)
})

test('a project whose removal throws is skipped with one log line and the others run', async t => {
  const { service, calls, logs } = await setup(t, { removal: async ({ id }) => { if (id === 'p2') throw Object.assign(new Error('fatal: /srv/two is broken'), { code: 'EGIT' }) } })
  await service.started
  assert.deepEqual(calls, ['workspaces p1', 'removal p1', 'records p1', 'workspaces p2', 'removal p2', 'workspaces p3', 'removal p3', 'records p3'])
  assert.equal(logs.length, 1)
  assert.match(logs[0], /p2/)
  assert.doesNotMatch(logs[0], /srv/)
})

test('two passes never overlap', async t => {
  let release, enter
  const entered = new Promise(resolve => { enter = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const { service, calls, timers } = await setup(t, { workspaces: async () => { enter(); await gate } }, { projects: PROJECTS.slice(0, 1) })
  await entered
  // The hour passes twice while the first pass still runs.
  const again = [timers[0].run(), timers[0].run()]
  release()
  await Promise.all([service.started, ...again])
  assert.deepEqual(calls, ['workspaces p1', 'removal p1', 'records p1'])
  await timers[0].run()
  assert.equal(calls.length, 6)
})

test('a pass that removed something tells the room in one line', async t => {
  const { service, told } = await setup(t, {
    workspaces: async ({ id }) => id === 'p1' ? { removed: { workspace: 2 }, freedBytes: 3 * 2 ** 20, keptUnlanded: 1 } : NOTHING,
    removal: async ({ id }) => id === 'p1' ? { removed: { session: 1, candidate: 0, records: 0 }, freedBytes: 2 ** 20, keptUnlanded: 2 } : { ...NOTHING, keptUnlanded: 4 },
    records: async ({ id }) => id === 'p1' ? { removed: { records: 5 }, freedBytes: 2 ** 19, keptUnlanded: 0 } : NOTHING,
  })
  await service.started
  assert.deepEqual(told, [['p1', 'Removed after landing: conversation workspaces 2, sessions 1, run records 5 · 4.5 MB freed · 3 kept for work not landed.']])
  assert.equal(told[0][1].includes('\n'), false)
  assert.equal(sweepLine({ removed: { session: 0 }, freedBytes: 0, keptUnlanded: 7 }), null)
  assert.equal(sweepLine({ removed: { files: 2 }, freedBytes: 1024, keptUnlanded: 0 }), 'Removed attached files kept 7 days without use: 2 · 1 KB freed.')
  assert.equal(sweepLine({ removed: { session: 1, files: 2 }, freedBytes: 1024, keptUnlanded: 1 }), 'Removed after landing: sessions 1 · attached files kept 7 days without use: 2 · 1 KB freed · 1 kept for work not landed.')
})

test('the start removes the agent folders of dead owners and keeps those of live ones', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-sweep-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const now = Date.now(), old = new Date(now - UNOWNED_KEEP_MS - 60_000)
  const make = async (name, { pid, aged } = {}) => {
    const folder = path.join(dir, name)
    await mkdir(folder)
    await writeFile(path.join(folder, 'schema.json'), '{}')
    if (pid) await writeFile(path.join(folder, OWNER_FILE), String(pid))
    if (aged) await utimes(folder, old, old)
  }
  await make(`${AGENT_FOLDER}dead`, { pid: 111 })
  await make(`${AGENT_FOLDER}live`, { pid: 222, aged: true })
  await make(`${AGENT_FOLDER}unowned-old`, { aged: true })
  await make(`${AGENT_FOLDER}unowned-new`)
  await make('other-dead', { pid: 111, aged: true })
  await writeFile(path.join(dir, `${AGENT_FOLDER}file`), '')
  assert.equal(await removeDeadFolders(dir, { alive: pid => pid === 222, now: () => now }), 2)
  assert.deepEqual((await readdir(dir)).sort(), [`${AGENT_FOLDER}file`, `${AGENT_FOLDER}live`, `${AGENT_FOLDER}unowned-new`, 'other-dead'])

  // The server runs it before its first pass and logs what went.
  await make(`${AGENT_FOLDER}dead`, { pid: 111 })
  const order = [], logs = []
  const service = await create({
    env: {}, log: text => logs.push(text),
    services: { projects: { list: async () => { order.push('pass'); return [] } }, rooms: {} },
    deps: { sweep: { lobby: async () => NOTHING, tmpdir: dir, removeDeadFolders: async folder => { order.push('folders'); return removeDeadFolders(folder, { alive: pid => pid === 222, now: () => now }) }, timers: { set: () => null, clear() {} } } },
  })
  await service.started
  service.dispose()
  assert.deepEqual(order, ['folders', 'pass'])
  assert.equal((await readdir(dir)).includes(`${AGENT_FOLDER}dead`), false)
  assert.equal(logs.length, 1)
})

test('a pass calls no model and starts no session', async t => {
  // The services a pass may touch are the project list and the room's line. Anything else of a room throws.
  const touched = []
  const rooms = new Proxy({}, { get: (_, name) => name === 'tell' ? async () => { touched.push('tell') } : () => assert.fail(`a pass used rooms.${String(name)}`) })
  const service = await create({
    env: {}, log: text => assert.fail(text),
    services: new Proxy({ projects: { list: async () => PROJECTS.slice(0, 1) }, rooms }, { get: (all, name) => all[name] ?? assert.fail(`a pass used the ${String(name)} service`) }),
    deps: { sweep: { lobby: async () => NOTHING, workspaces: async () => ({ removed: { workspace: 1 }, freedBytes: 1024, keptUnlanded: 0 }), removal: async () => NOTHING, records: async () => NOTHING, removeDeadFolders: async () => 0, timers: { set: () => null, clear() {} } } },
  })
  await service.started
  service.dispose()
  assert.deepEqual(touched, ['tell'])
})

test('the default steps use the room lock and the project user, counting records only once', async t => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'gusta-sweep-test-'))
  t.after(() => rm(tmpdir, { recursive: true, force: true }))
  const calls = [], told = [], logs = []
  let tick, refused = false
  const service = await create({
    env: {}, log: line => logs.push(line),
    services: {
      projects: { list: () => PROJECTS.slice(0, 1) },
      conversations: { busy: place => { assert.equal(place, 'room:p1'); return ['active', 'waiting'] } },
      rooms: {
        sweepWorkspaces(id) {
          calls.push(['room', id])
          return { removed: 1, freed: 1024, kept: [{ why: 'ahead' }, { why: 'busy' }, { why: 'dirty' }] }
        },
        tell: (id, line) => told.push([id, line]),
      },
    },
    deps: {
      sweep: { lobby: async () => NOTHING, tmpdir, timers: { set(run) { tick = run }, clear() {} } },
      projectAccess: async () => {
        if (refused) throw new Error('missing project user')
        return {
          async invoke(...args) {
            calls.push(args)
            if (args[1] === 'removeDeadFolders') return 0
            return { removed: { session: 2 }, records: 3, freedBytes: 2048, keptUnlanded: 1 }
          },
        }
      },
    },
  })
  t.after(() => service.dispose())
  await service.started
  assert.deepEqual(calls, [
    ['./host-sweep.mjs', 'removeDeadFolders'],
    ['room', 'p1'],
    ['./prune.mjs', 'vibePrune', { targetRoot: PROJECTS[0].root, busyConversations: ['active', 'waiting'] }],
  ])
  assert.deepEqual(told, [['p1', 'Removed after landing: conversation workspaces 1, sessions 2, run records 3 · 3 KB freed · 3 kept for work not landed.']])
  refused = true
  await tick()
  assert.equal(told.length, 1)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /p1/)
  refused = false
  await tick()
  assert.equal(told.length, 2)
  assert.equal(calls.filter(([, name]) => name === 'removeDeadFolders').length, 1)
})
