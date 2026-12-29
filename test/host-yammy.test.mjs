// The interval of Yammy as a timer (ARCH-43, ARCH-50): the core decides with a fake clock over real projects, and the timer
// and the start of the talk are injected. No model and no tool of the machine.
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import path from 'node:path'
import test from 'node:test'
import { create, YAMMY_TIMER } from '../src/host-yammy.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { readYammyRun, vibeYammyRun } from '../src/yammy-run.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

const HOUR = 3600000
const CODEX = { installed: true, loggedIn: true, models: [{ model: 'gpt-sol', efforts: ['medium', 'high'] }] }

async function project(t, id, interval) {
  const { root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'push=false', 'agents=codex', `yammy-interval=${interval}`] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  return { id, root, runtime: path.join(root, '.git/gusta/v1') }
}

// `refuses`: what the start of a project throws while it is there, by id.
function setup(t, projects, { paused = () => false } = {}) {
  const clock = { at: Date.parse('2030-01-01T00:00:00Z') }, now = () => clock.at
  const core = options => vibeYammyRun(options, { now, env: {}, catalog: async policy => buildCatalog({ codex: CODEX }, policy.tools) })
  const starts = [], logs = [], timers = [], refuses = new Map()
  const timer = { unref() { timer.unrefd = true } }
  const yammy = {
    async start(id, body, options) {
      if (refuses.has(id)) throw refuses.get(id)
      const { root } = projects.find(project => project.id === id)
      const { ok, reason } = await core({ step: 'run-start', targetRoot: root, interval: true })
      assert.ok(ok, reason)
      starts.push([id, body, options])
    },
  }
  const service = create({
    env: {}, clock: now, log: text => logs.push(text), services: { projects: { list: async () => projects }, yammy, owner: { paused } },
    deps: { projectAccess: async () => assert.fail('the question to the core is injected'),
      yammyTimer: { due: core, timers: { set: (run, ms) => { timers.push({ run, ms }); return timer }, clear: given => { timer.cleared = given === timer } } } },
  })
  t.after(() => service.dispose())
  // One tick of the timer: the clock moves and the checks of every project end.
  const tick = async (ms = YAMMY_TIMER.checkMs) => { clock.at += ms; await timers[0].run() }
  return { service, clock, starts, logs, timers, timer, tick, refuses, core }
}
const refusal = reason => Object.assign(new Error('a message of the project'), { statusCode: 409, data: { reason } })
const runOf = async ({ runtime }) => (await readYammyRun(runtime)).run

test('only the project with an interval gets a run, at its time, once', async t => {
  const projects = [await project(t, 'on', '1h'), await project(t, 'off', 'off')]
  const { service, starts, logs, timers, timer, tick } = setup(t, projects)
  assert.equal(YAMMY_TIMER.checkMs, 10 * 60 * 1000)
  assert.deepEqual(timers, [])
  await service.begin()
  assert.deepEqual([timers.map(({ ms }) => ms), timer.unrefd], [[YAMMY_TIMER.checkMs], true])
  // The interval counts from the first check that saw it.
  await tick(HOUR - 1)
  assert.deepEqual(starts, [])
  await tick(1)
  assert.deepEqual(starts, [['on', {}, { interval: true }]])
  await tick()
  await tick()
  assert.deepEqual([starts.length, logs, await runOf(projects[1])], [1, [], null])
  assert.equal((await runOf(projects[0])).focus, null)
  service.dispose()
  assert.equal(timer.cleared, true)
  await tick(3 * HOUR)
  assert.equal(starts.length, 1)
})

test('a held room or a missing quota puts the run off with one line, and it starts once at a later check', async t => {
  const projects = [await project(t, 'on', '1h')]
  const { service, starts, logs, tick, refuses, core } = setup(t, projects)
  await service.begin()
  for (const reason of ['held', 'quota']) {
    refuses.set('on', refusal(reason))
    await tick(HOUR)
    await tick()
    assert.deepEqual(starts, [])
    assert.equal(logs.at(-1), `The Yammy run at the interval is put off in project on: ${reason}.\n`)
  }
  assert.equal(logs.length, 2)
  // It is overdue by the core too, which `run-status` shows.
  const { interval } = await core({ step: 'run-status', targetRoot: projects[0].root })
  assert.equal(interval.reason, 'due')
  refuses.clear()
  await tick()
  await tick()
  assert.equal(starts.length, 1)
  // What the core puts off is logged the same way: the interval has passed, and the run is within its time limit.
  await tick(HOUR)
  assert.equal(logs.at(-1), 'The Yammy run at the interval is put off in project on: working.\n')
  assert.equal(starts.length, 1)
})

test('an error in one project is logged without its message and tried again, and the others run', async t => {
  const projects = [{ id: 'gone', root: path.join(import.meta.dirname, 'no-such-project') }, await project(t, 'on', '1h')]
  const { service, starts, logs, tick } = setup(t, projects)
  await service.begin()
  await tick(HOUR)
  assert.deepEqual(starts.map(([id]) => id), ['on'])
  assert.deepEqual(logs, ['The Yammy run at the interval did not start in project gone. The next check tries again.\n'])
})

test('the first check of a project follows its own update, not those of the others, and a move starts nothing', async t => {
  const projects = [{ id: 'slow' }, { id: 'quick' }], asked = []
  let updated, moving = false
  const service = create({
    env: {}, services: { projects: { list: async () => projects }, owner: { paused: () => moving } },
    deps: { yammyTimer: { due: async () => { asked.push(1); return { due: false, reason: 'off', dueAt: null } }, timers: { set() {}, clear() {} } } },
  })
  t.after(() => service.dispose())
  const first = service.begin(new Map([['slow', new Promise(resolve => { updated = resolve })]]))
  await turn()
  await turn()
  assert.equal(asked.length, 1)
  updated()
  await first
  assert.equal(asked.length, 2)
  service.dispose()
  moving = true
  const later = create({ env: {}, services: { projects: { list: async () => projects }, owner: { paused: () => moving } },
    deps: { yammyTimer: { due: async () => assert.fail('a move is under way'), timers: { set() {}, clear() {} } } } })
  t.after(() => later.dispose())
  await later.begin()
})
