// When the server checks and updates its agent tools (HYPER-51): the hour, the hold, the start by hand and its routes,
// with the clock, the timer, the setting and the tools injected. No tool, no network and no model.
import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTRACT, HYPER_COMMANDS, SERVICES } from '../src/hyper-contract.mjs'
import { DEV_ROUTES, DEV_SERVICES } from '../src/hyper-dev.mjs'
import { allowRoute } from '../src/hyper-external-allow.mjs'
import { TOOLS_UPDATE } from '../src/hyper-tools.mjs'
import { create, routes, TOOLS_CHECK_MS, toolsCLI } from '../src/hyper-tools-service.mjs'

const HOUR = 3600000, START = Date.parse('2026-01-10T00:00:00.000Z')
const ago = (now, hours) => new Date(now - hours * HOUR).toISOString()
const TURN = { kind: 'turn', project: null, conversation: 'c1', title: 'Server', name: 'Lobby: a turn of Server' }
const RUN = { kind: 'run', project: { id: 'p', name: 'Shop' }, conversation: 'c2', title: 'Checkout', name: 'Shop: the run of Checkout' }
const english = en => en

// `behind`: hours since the newer version of claude was published, or null when it is current.
function setup(test, { behind = 30, setting = 'on', working = [], paused = false } = {}) {
  const w = { now: START, setting, working, paused, behind, calls: [], events: [], logs: [], timers: [], sleeps: [], holds: 0, held: false }
  const tool = () => ({ tool: 'claude', installed: true, present: { service: true, project: true }, service: '1.0.0', project: '1.0.0',
    newest: w.behind === null ? '1.0.0' : '1.1.0', published: null, seen: null, behind: w.behind !== null, behindSince: w.behind === null ? null : ago(w.now, w.behind), last: null, account: 'secret' })
  const absent = { tool: 'agy', installed: false, present: {}, service: null, project: null, newest: null, behind: false, behindSince: null, last: null }
  const timer = { unref() { timer.unrefd = true } }
  w.timer = timer
  w.context = {
    env: {}, clock: () => w.now, instance: 'prod',
    journal: { append: (stream, kind, data) => { w.events.push({ stream, kind, data }) } },
    services: { owner: {
      paused: () => w.paused,
      working: async () => w.working,
      hold(name) { w.holds += 1; w.held = name; return () => { w.held = false } },
    } },
    deps: { tools: {
      timers: { set: (run, ms) => { w.timers.push({ run, ms }); return timer }, clear: given => { timer.cleared = given === timer } },
      setting: async () => w.setting,
      deps: async () => { if (w.noDeps) throw w.noDeps; return 'deps' },
      log: text => w.logs.push(text),
      words: async () => english,
      sleep: async ms => { w.sleeps.push(ms); await w.onSleep?.() },
      read: async deps => { w.calls.push(`read ${deps}`); return [tool(), absent] },
      update: async ({ mode }, deps) => {
        w.calls.push(`update ${mode} ${deps} held:${w.held}`)
        if (w.gate) await w.gate
        if (w.fails) throw new Error('boom')
        const now = tool()
        const taken = now.behind && (mode === 'hand' || w.behind > TOOLS_UPDATE.behindHours)
        const last = taken ? { at: new Date(w.now).toISOString(), result: 'updated', newest: '1.1.0' } : null
        if (taken) w.behind = null
        return [{ ...tool(), last, result: taken ? 'updated' : now.behind ? null : 'current' }, { ...absent, result: null }]
      },
    } },
  }
  return w
}
async function started(test, options) {
  const w = setup(test, options)
  w.service = await create(w.context)
  test.after(() => w.service.dispose())
  w.tick = () => w.timers[0].run()
  return w
}

test('every hour the versions are read, and a tool that stayed behind is updated when nothing works', async t => {
  const w = await started(t, { behind: 30 })
  assert.equal(TOOLS_CHECK_MS, TOOLS_UPDATE.checkMinutes * 60000)
  assert.deepEqual(w.timers.map(({ ms }) => ms), [TOOLS_CHECK_MS])
  assert.equal(w.timer.unrefd, true)
  assert.deepEqual(w.calls, [], 'nothing is read before the first check')
  await w.tick()
  assert.deepEqual(w.calls, ['read deps', 'update scheduled deps held:tools'])
  assert.equal(w.held, false)
  const [{ stream, kind, data }] = w.events
  assert.deepEqual([stream, kind, data.event, data.mode, data.setting, data.running], ['system', 'tools', 'update', 'scheduled', 'on', false])
  assert.deepEqual(data.results, [{ tool: 'claude', result: 'updated' }])
  assert.deepEqual(data.tools[0], { tool: 'claude', installed: true, service: '1.0.0', project: '1.0.0', newest: '1.0.0', behind: false, behindSince: null,
    last: { at: new Date(START).toISOString(), result: 'updated', newest: '1.1.0' } })
  // A tool its own update still has the hours for, and one that is current, are only read.
  for (const behind of [2, null]) {
    const quiet = await started(t, { behind })
    await quiet.tick()
    assert.deepEqual(quiet.calls, ['read deps'])
    assert.equal(quiet.holds, 0)
    assert.deepEqual(quiet.events.map(({ data }) => [data.event, data.tools[0].behind]), [['check', behind !== null]])
  }
  w.service.dispose()
  assert.equal(w.timer.cleared, true)
})

test('while work goes on nothing is updated, and the next check tries again', async t => {
  const w = await started(t, { working: [TURN, RUN] })
  await w.tick()
  assert.deepEqual(w.calls, ['read deps'])
  assert.deepEqual([w.holds, w.held], [1, false], 'the hold was set for the look at what works and is released')
  assert.deepEqual(w.events.map(({ data }) => [data.event, data.held]), [['check', [TURN.name, RUN.name]]])
  w.working = []
  w.now += TOOLS_CHECK_MS
  await w.tick()
  assert.deepEqual(w.calls.slice(1), ['read deps', 'update scheduled deps held:tools'])
  // A move to another version holds an update back too, and sets no hold of its own.
  const moving = await started(t, { paused: true })
  await moving.tick()
  assert.deepEqual([moving.calls, moving.holds], [['read deps'], 0])
})

test('with the setting off nothing is read or updated, and a changed setting holds from the next check', async t => {
  const w = await started(t, { setting: 'off' })
  await w.tick()
  assert.deepEqual([w.calls, w.events, w.holds], [[], [], 0])
  w.setting = 'on'
  await w.tick()
  assert.deepEqual(w.calls, ['read deps', 'update scheduled deps held:tools'])
  w.setting = 'off'
  w.behind = 30
  await w.tick()
  assert.equal(w.calls.length, 2)
  // The versions are still shown: the state reads them when the last look is older than a check.
  const off = await started(t, { setting: 'off' })
  const first = await off.service.state()
  assert.deepEqual([first.setting, first.running, first.tools.length, first.tools[0].behind, first.tools[0].behindSince], ['off', false, 2, true, ago(START, 30)])
  assert.equal('account' in first.tools[0], false)
  await off.service.state()
  assert.deepEqual(off.calls, ['read deps'])
  off.now += TOOLS_CHECK_MS
  await off.service.state()
  assert.deepEqual(off.calls, ['read deps', 'read deps'])
})

test('the hold is released in every outcome, and a second start while an update runs is refused', async t => {
  const w = await started(t)
  w.fails = true
  await w.tick()
  assert.deepEqual([w.held, w.events.map(({ data }) => [data.event, data.failed])], [false, [['update', true]]])
  assert.match(w.logs.join(''), /stopped \(Error\)/)
  const { done } = await w.service.start()
  assert.equal((await done).message, 'boom', 'the one who waits is given the error')
  assert.deepEqual([w.held, w.events.at(-1).data.failed, w.events.at(-1).data.mode], [false, true, 'hand'])

  w.fails = false
  let open
  w.gate = new Promise(resolve => { open = resolve })
  const first = await w.service.start()
  assert.deepEqual([first.state.running, w.held], [true, 'tools'])
  await assert.rejects(w.service.start(), { statusCode: 409, message: /already running/ })
  await assert.rejects(w.service.startAfterTurn(), { statusCode: 409, message: /already running/ })
  const before = w.calls.length
  await w.tick()
  assert.equal(w.calls.length, before, 'a check beside an update reads and starts nothing')
  assert.equal((await w.service.state()).running, true)
  open()
  await first.done
  assert.deepEqual([w.held, (await w.service.state()).running], [false, false])
})

test('by hand every tool that is behind is updated at once, and work refuses it with its names', async t => {
  const w = await started(t, { behind: 2 })
  const { state, done } = await w.service.start()
  assert.equal(state.running, true)
  assert.equal(await done, undefined)
  assert.deepEqual(w.calls, ['update hand deps held:tools'])
  assert.deepEqual(w.events.map(({ data }) => [data.event, data.mode, data.results]), [['update', 'hand', [{ tool: 'claude', result: 'updated' }]]])

  const busy = await started(t, { working: [TURN, RUN] })
  busy.context.deps.tools.words = async () => (_en, ko) => ko
  const again = await create(busy.context)
  t.after(() => again.dispose())
  await assert.rejects(busy.service.start(), error => {
    assert.equal(error.statusCode, 409)
    assert.equal(error.message, `No agent tool is updated while work goes on:\n- ${TURN.name}\n- ${RUN.name}`)
    assert.deepEqual(error.data, { working: [TURN.name, RUN.name] })
    return true
  })
  await assert.rejects(again.start(), { message: '작업이 진행 중이라 에이전트 도구를 업데이트하지 않습니다:\n- 로비: Server의 턴\n- Shop: Checkout 실행' })
  assert.deepEqual([busy.calls, busy.held, busy.events], [[], false, []])
  // A move to another version is named in the owner's language too.
  busy.paused = true
  await assert.rejects(again.start(), { message: /:\n- 서버를 다른 버전으로 옮기는 중$/ })
  await assert.rejects(busy.service.start(), { message: /:\n- A move of the server to another version$/ })
})

test('with the setting off a start by hand updates, from the terminal, a device and the lobby, and the hourly check does not', async t => {
  const table = w => routes(w.context, w.service)
  const post = (w, path, body) => table(w).find(entry => entry.method === 'POST' && entry.path === path).handler({ body })
  const ran = w => [w.calls, w.events.map(({ data }) => [data.event, data.mode, data.setting, data.results])]
  const updated = [['update hand deps held:tools'], [['update', 'hand', 'off', [{ tool: 'claude', result: 'updated' }]]]]

  const hourly = await started(t, { setting: 'off' })
  await hourly.tick()
  assert.deepEqual([hourly.calls, hourly.events], [[], []])

  // The terminal command waits for the update and gets the state after it.
  const terminal = await started(t, { setting: 'off', behind: 2 })
  const after = await post(terminal, '/local/tools', { update: true })
  assert.deepEqual([after.setting, after.running, after.tools[0].behind], ['off', false, false])
  assert.deepEqual(ran(terminal).map((part, index) => index ? part : part.slice(0, 1)), updated)

  const device = await started(t, { setting: 'off', behind: 2 })
  assert.deepEqual((({ setting, running }) => [setting, running])(await post(device, '/api/tools')), ['off', true])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(ran(device), updated)

  const lobby = await started(t, { setting: 'off', behind: 2, working: [TURN] })
  lobby.onSleep = async () => { lobby.working = [] }
  const asked = await lobby.service.startAfterTurn()
  assert.deepEqual([asked.state.setting, asked.state.waiting], ['off', true])
  await asked.done
  assert.deepEqual(ran(lobby), updated)

  // The other refusals stay: running work, and a second start.
  const busy = await started(t, { setting: 'off', working: [RUN] })
  await assert.rejects(post(busy, '/api/tools'), { statusCode: 409, message: /^No agent tool is updated while work goes on:/ })
  const twice = await started(t, { setting: 'off' })
  let open
  twice.gate = new Promise(resolve => { open = resolve })
  const first = await twice.service.start()
  await assert.rejects(twice.service.start(), { statusCode: 409, message: 'An update of the agent tools is already running.' })
  open()
  await first.done
})

test('an update by hand that throws fails the terminal command, with the hold released and the journal written', async t => {
  const w = await started(t)
  w.fails = true
  const table = routes(w.context, w.service)
  const local = table.find(entry => entry.method === 'POST' && entry.local)
  await assert.rejects(local.handler({ body: { update: true } }), { statusCode: 500, message: /^The update of the agent tools stopped \(Error\)\./ })
  assert.deepEqual([w.held, w.events.map(({ data }) => [data.event, data.mode, data.failed])], [false, [['update', 'hand', true]]])
  // The command gives the server's refusal on and writes no state.
  const out = []
  const callLocal = async (_path, body) => { await local.handler({ body }); assert.fail('the route failed') }
  await assert.rejects(toolsCLI('tools', ['update'], { t: english, env: {}, write: text => out.push(text), callLocal }), { message: /^The update of the agent tools stopped/ })
  assert.deepEqual(out, [])
  // A device's start has answered before the update ends: its failure is only in the journal and the log.
  assert.equal((await table.find(entry => entry.method === 'POST' && !entry.local).handler({})).running, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.events.length, 3)
  // The dependencies of the tools that cannot be made ready fail it the same way.
  w.fails = false
  w.noDeps = Object.assign(new Error('no users'), { code: 'ENOUSER' })
  await assert.rejects(local.handler({ body: { update: true } }), { statusCode: 500, message: /stopped \(ENOUSER\)/ })
  assert.equal(w.held, false)
})

test('asked in a lobby turn, the update is accepted and starts once that turn has ended', async t => {
  const w = await started(t, { working: [TURN] })
  let polls = 0
  w.onSleep = async () => { polls += 1; if (polls === 2) w.working = [] }
  const { state, done } = await w.service.startAfterTurn()
  assert.deepEqual([state.waiting, state.running], [true, false])
  await assert.rejects(w.service.start(), { statusCode: 409 })
  await done
  assert.equal(polls, 2)
  assert.deepEqual(w.calls, ['update hand deps held:tools'])
  assert.deepEqual([w.events.at(-1).data.event, w.events.at(-1).data.waiting, w.held], ['update', false, false])
  // Another turn of the lobby that began meanwhile is not waited for, and what works then refuses the update.
  const other = await started(t, { working: [TURN] })
  other.onSleep = async () => { other.working = [{ ...TURN, conversation: 'c9', title: 'Other', name: 'Lobby: a turn of Other' }, RUN] }
  await (await other.service.startAfterTurn()).done
  assert.deepEqual(other.calls, [])
  assert.deepEqual(other.events.map(({ data }) => [data.event, data.held]), [['refused', ['Lobby: a turn of Other', RUN.name]]])
  assert.equal((await other.service.state()).waiting, false)
})

test('the routes give the state and start by hand, and the command asks the running server', async t => {
  const w = await started(t)
  const table = routes(w.context, w.service)
  const route = (method, path) => table.find(entry => entry.method === method && entry.path === path)
  assert.deepEqual(table.map(({ method, path, local }) => `${method} ${path}${local ? ' local' : ''}`),
    ['GET /api/tools', 'POST /api/tools', 'GET /local/tools local', 'POST /local/tools local'])
  const state = await route('GET', '/api/tools').handler({})
  assert.deepEqual(Object.keys(state), ['setting', 'running', 'waiting', 'checkedAt', 'tools'])
  assert.deepEqual(Object.keys(state.tools[0]), ['tool', 'installed', 'service', 'project', 'newest', 'behind', 'behindSince', 'last'])
  assert.equal((await route('POST', '/api/tools').handler({})).running, true)
  await new Promise(resolve => setImmediate(resolve))
  // The terminal's start answers after the update, with what it left.
  w.behind = 2
  const after = await route('POST', '/local/tools').handler({ body: { update: true } })
  assert.deepEqual([after.running, after.tools[0].behind, after.tools[0].last.result], [false, false, 'updated'])
  w.working = [TURN]
  await assert.rejects(route('POST', '/local/tools').handler({ body: { update: true } }), { statusCode: 409 })
  w.onSleep = async () => { w.working = [] }
  assert.equal((await route('POST', '/local/tools').handler({ body: { update: true, afterTurn: true } })).waiting, true)

  const asked = [], out = []
  const answer = { setting: 'on', running: false, waiting: false, checkedAt: null, tools: [
    { tool: 'claude', installed: true, service: '1.0.0', project: null, newest: '1.1.0', behind: true, behindSince: '2026-01-08T10:20:30.000Z', last: { at: '2026-01-09T01:02:03.000Z', result: 'failed', reason: 'service: the update command ended with exit code 1' } },
    { tool: 'agy', installed: false, service: null, project: null, newest: null, behind: false, behindSince: null, last: null },
  ] }
  const deps = { t: english, env: {}, write: text => out.push(text), callLocal: async (path, body) => { asked.push([path, body]); return answer } }
  await toolsCLI('tools', ['status'], deps)
  assert.equal(out.pop(), 'claude  installed service 1.0.0, project -  newest 1.1.0  behind since 2026-01-08 10:20  last update: failed 2026-01-09 01:02 (service: the update command ended with exit code 1)\nagy  not installed\nhyper-tools-update: on\n')
  await toolsCLI('tools', ['update'], deps)
  await toolsCLI('tools', ['update', '--after-turn'], deps)
  assert.match(out.pop(), /starts when this lobby turn has ended/)
  assert.deepEqual(asked, [['/local/tools', undefined], ['/local/tools', { update: true, afterTurn: false }], ['/local/tools', { update: true, afterTurn: true }]])
  for (const args of [[], ['now'], ['status', '--after-turn'], ['update', '--force']]) await assert.rejects(toolsCLI('tools', args, deps), { message: 'gusta hyper tools status | update [--after-turn]' })
})

test('neither route is open to an external session, and dev checks nothing and starts nothing', () => {
  const { tools, startToolsUpdate } = CONTRACT.routes
  assert.deepEqual([tools, startToolsUpdate], [{ method: 'GET', path: '/api/tools' }, { method: 'POST', path: '/api/tools' }])
  for (const lobby of [false, true]) {
    const grant = { id: 's', projects: new Set(['a']), lobby }
    for (const method of ['GET', 'POST', 'DELETE']) for (const path of ['/api/tools', CONTRACT.localRoutes.tools]) assert.equal(allowRoute(method, path, grant), null, `${method} ${path}`)
  }
  assert.ok(CONTRACT.eventKinds.includes('tools'))
  // Dev creates no service, so no timer runs there. It forwards the read to prod and refuses every route it does not name.
  assert.equal(SERVICES.tools, './hyper-tools-service.mjs')
  assert.match(DEV_SERVICES.tools, /dev runs no check and starts no update/)
  assert.deepEqual([DEV_ROUTES.tools, DEV_ROUTES.startToolsUpdate], ['prod', undefined])
  assert.deepEqual(HYPER_COMMANDS.tools, { module: './hyper-tools-service.mjs', run: 'toolsCLI' })
})
