import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { agentBriefing } from '../src/agent-briefing.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { resolvePolicy } from '../src/agent-policy.mjs'
import { strengthsCLI } from '../src/agent-strengths-cli.mjs'
import { SHIPPED_STRENGTHS as shipped } from '../src/agent-strengths-table.mjs'
import { readStrengths, strengthsFile } from '../src/agent-strengths.mjs'
import * as accountsView from '../src/web-accounts-view.mjs'
import { SERVICES } from '../src/web-contract.mjs'
import { createWebServer, serveCLI } from '../src/web-server.mjs'
import { run } from '../src/host-users.mjs'
import { machineFile, savePrivate } from '../src/project-registry.mjs'
import { applySettings, GLOBAL_SETTINGS, handOverSettings } from '../src/settings.mjs'
import { readRenewal, RENEW_EVERY_MS, renewStrengths, restoreStrengths, RETRY_AFTER_MS } from '../src/strengths-renew.mjs'

const PACKAGE = fileURLToPath(new URL('../', import.meta.url))
const DUE = Date.parse(shipped.date) + RENEW_EVERY_MS, HOUR = 3_600_000, DAY = 24 * HOUR
const iso = at => new Date(at).toISOString()
// What a renewal leaves: one entry of a later day over the shipped ones, and the table before it.
const opus = { ...shipped.entries.find(({ family }) => family === 'opus'), date: iso(DUE).slice(0, 10), good: 'leads the agent work' }
const renewed = { schemaVersion: shipped.schemaVersion, date: opus.date, entries: [opus], previous: { date: null, entries: [] }, digest: 'figures',
  triedAt: iso(DUE), checkedAt: iso(DUE + 1000), failure: null, changes: { at: iso(DUE + 1000), models: [] } }

async function until(done) {
  for (let left = 500; !await done(); left--) {
    assert.ok(left, 'not in time')
    await delay(20)
  }
}
function warningsOf(t) {
  const warnings = [], warned = ({ message }) => warnings.push(message)
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))
  return warnings
}

// A server's machine in a temporary folder. `spawned`: the renewals that were started. No process of one runs.
async function machine(t, { settings = {}, deps = {}, spawner, strengths = {} } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-web-strengths-'))), kept = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'service')
  await mkdir(path.join(root, 'service/gusta'), { recursive: true })
  await writeFile(machineFile('SETTINGS.md'), applySettings(null, settings))
  const world = { root, now: DUE, spawned: [], ticks: [], cleared: 0 }
  const starts = (command, args, options) => { world.spawned.push({ args: args.slice(1), options }); return { on() {}, unref() {} } }
  const context = { env: { XDG_STATE_HOME: path.join(root, 'state') }, root, clock: () => world.now, services: {}, deps: { projectAccess: async () => null, ...deps, strengths: {
    watchMs: 20, timers: { set: tick => { world.ticks.push(tick); return {} }, clear: () => { world.cleared++ } },
    spawner: spawner ?? starts, ...strengths } } }
  world.context = context
  world.service = accountsView.create(context)
  world.save = values => writeFile(machineFile('SETTINGS.md'), applySettings(null, values))
  t.after(async () => {
    await world.service.dispose()
    if (kept === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = kept
    await rm(root, { recursive: true, force: true })
  })
  return world
}

// The second user as a home folder of its own. `as` runs the real CLI there in place of the copy's, and `room` as a
// session that the server started for a project.
function secondUser(root) {
  const home = path.join(root, 'project'), env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') }
  const cli = (args, options) => run(process.execPath, [path.join(PACKAGE, 'bin/gusta.mjs'), ...args], options)
  const user = { file: path.join(home, '.config/gusta/strengths.json'), handed: [] }
  user.access = async () => ({ copy: '/opt/copy', as: async (argv, { input }) => {
    const result = await cli(argv.slice(2), { env, input })
    user.handed.push({ argv, input: JSON.parse(input), code: result.code })
    return result
  } })
  user.room = async (...args) => cli(args, { env: { ...env, GUSTA_HYPER: '1', ...await handOverSettings(home) } })
  return user
}

test('a due renewal starts at the start of the server or with a later check, once and without waiting for it', async t => {
  const world = await machine(t)
  world.now = DUE - HOUR
  assert.deepEqual(await world.service.keepStrengths(), [false, false])
  // A second start adds no timer.
  await world.service.keepStrengths()
  assert.equal(world.ticks.length, 1)
  assert.equal(world.spawned.length, 0)
  world.now = DUE
  assert.equal((await world.ticks[0]())[0], true)
  assert.deepEqual(world.spawned, [{ args: ['agents', 'strengths', 'renew'], options: { env: world.context.env, detached: true, stdio: 'ignore' } }])
  world.now += HOUR
  assert.equal((await world.ticks[0]())[0], false)
  // It ended without a result: the next one starts a day later. After one that ended well it is a week.
  world.now = DUE + RETRY_AFTER_MS
  assert.equal((await world.ticks[0]())[0], true)
  await savePrivate(strengthsFile(), { ...renewed, ranking: shipped.ranking, triedAt: iso(world.now), checkedAt: iso(world.now) })
  world.now += RENEW_EVERY_MS - 1
  assert.equal((await world.ticks[0]())[0], false)
  world.now += 1
  assert.equal((await world.ticks[0]())[0], true)
  assert.equal(world.spawned.length, 3)
  await world.service.dispose()
  assert.equal(world.cleared, 1)

  const late = await machine(t)
  assert.deepEqual(await late.service.keepStrengths(), [true, false])
  assert.equal(late.spawned.length, 1)
})

test('with strengths-renew false none starts, and the setting counts as it is saved now', async t => {
  const world = await machine(t, { settings: { 'strengths-renew': false } })
  assert.deepEqual(await world.service.keepStrengths(), [false, false])
  assert.equal(await readRenewal(), null)
  await world.save({ 'strengths-renew': true })
  assert.equal((await world.ticks[0]())[0], true)
  assert.equal(world.spawned.length, 1)
})

test('the project user gets the table at the start, after a renewal and after a restore, and a briefing there has the entries of the lobby', async t => {
  let user
  const world = await machine(t, { settings: { 'strengths-renew': false }, deps: { projectAccess: () => user.access() } })
  user = secondUser(world.root)
  world.context.services.projects = { list: async () => [{ name: 'one', root: '/one' }, { name: 'two', root: '/two' }] }
  const models = ['opus', 'sonnet'].map(model => ({ model }))
  const catalog = async () => ({ policy: resolvePolicy({ agents: 'claude' }), tools: [{ tool: 'claude', installed: true, status: 'ok', accounts: [{ label: 'default', loggedIn: true }], models }] })
  const brief = async file => {
    const { models, strengths } = await agentBriefing({ cwd: world.root, env: {} },
      { now: () => world.now, catalog, usage: async () => [], limits: async () => null, table: () => readStrengths({ file }), served: async () => true })
    return { models, strengths }
  }
  const textOf = async file => (await brief(file)).models.find(({ model }) => model === 'opus').strength.good
  const same = async () => {
    assert.deepEqual(await brief(user.file), await brief(strengthsFile()))
    assert.deepEqual((await readStrengths({ file: user.file })).ranking, (await readStrengths()).ranking)
  }
  const first = await textOf(strengthsFile())
  // Whatever the project user had before does not stay.
  await savePrivate(user.file, { ...renewed, entries: [{ ...opus, good: 'of the rooms alone' }] })
  assert.deepEqual(await world.service.keepStrengths(), [false, true])
  assert.equal(await textOf(user.file), first)
  await same()

  // A renewal by hand in the lobby, with figures and an answer of this test.
  const figure = { id: 'one', source: 'arena', board: 'agent', family: opus.family, version: opus.version, effort: 'high', rank: 1, date: shipped.date }
  const { good, weak, fits, family, version } = opus
  const byHand = await renewStrengths({ cwd: world.root, env: {} }, { now: () => world.now, limitsDirectory: async () => null,
    catalog: async () => buildCatalog({ claude: { installed: true, loggedIn: true, models: [{ model: 'opus', efforts: ['high'] }] } }), collect: async () => ({ rows: [figure], digest: 'figures' }),
    inspect: async () => ({ providers: [{ provider: 'claude', compatible: true }] }), isolate: async () => [], execute: async () => ({ entries: [{ family, version, good, weak, fits, figures: ['one'] }] }) })
  assert.equal(byHand.status, 'renewed')
  await until(async () => await textOf(user.file) === good)
  await same()

  // A room cannot make a table of its own, neither by hand nor by taking the renewal back.
  const refused = await user.room('agents', 'strengths', 'restore')
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /one table .* Ask in the lobby for: gusta agents strengths restore/)
  assert.match((await user.room('agents', 'strengths')).stdout, /^Handed over by the server/m)
  await same()

  assert.equal((await restoreStrengths()).status, 'restored')
  await until(async () => await textOf(user.file) === first)
  await same()

  // Once for the user, whatever the number of projects, and nothing but the table and its ranking.
  for (const { argv, input, code } of user.handed) {
    assert.deepEqual([argv, code], [['/opt/copy/bin/node', '/opt/copy/gusta/bin/gusta.mjs', 'agents', 'strengths', 'take'], 0])
    assert.deepEqual(Object.keys(input), ['schemaVersion', 'date', 'entries', 'ranking'])
  }
  // A check on the same day hands nothing over, and the first one of the next day does.
  assert.equal((await world.ticks[0]())[1], false)
  world.now += DAY
  assert.equal((await world.ticks[0]())[1], true)
})

test('a session of the project user is sent to the lobby for a renewal, and the owner of the table is not', async t => {
  await machine(t)
  const asked = [], kept = process.env[GLOBAL_SETTINGS]
  t.after(() => { if (kept === undefined) delete process.env[GLOBAL_SETTINGS]; else process.env[GLOBAL_SETTINGS] = kept })
  const deps = { renew: async () => { asked.push('renew'); return { status: 'same-figures' } }, restore: async () => { asked.push('restore'); return { status: 'nothing' } }, output: { write() {} } }
  process.env[GLOBAL_SETTINGS] = JSON.stringify({ file: machineFile('SETTINGS.md'), text: null })
  for (const action of ['renew', 'restore']) await assert.rejects(strengthsCLI([action], deps), new RegExp(`Ask in the lobby for: gusta agents strengths ${action}$`))
  assert.deepEqual(asked, [])
  delete process.env[GLOBAL_SETTINGS]
  for (const action of ['renew', 'restore']) await strengthsCLI([action], deps)
  assert.deepEqual(asked, ['renew', 'restore'])
})

test('the side that takes the table checks it, and a faulty one changes nothing', async t => {
  await machine(t)
  const table = { schemaVersion: shipped.schemaVersion, date: opus.date, entries: [opus] }
  const cli = async (args, input) => {
    let text = ''
    await strengthsCLI(args, { input: async () => input, output: { write: chunk => { text += chunk } } })
    return text
  }
  const take = value => cli(['take'], typeof value === 'string' ? value : JSON.stringify(value))
  assert.deepEqual(JSON.parse(await take({ ...table, digest: 'left out' })), { status: 'taken', date: opus.date })
  const before = await readFile(strengthsFile(), 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(before)), ['schemaVersion', 'date', 'entries', 'checkedAt'])
  for (const faulty of ['', 'null', '[]', { ...table, schemaVersion: 99 }, { ...table, date: 'today' }, { ...table, entries: [] }, { ...table, entries: [null] },
    { ...table, entries: [opus, { ...opus, good: 'see `rm` now' }] }, { ...table, entries: [{ ...opus, extra: 1 }] },
    { ...table, ranking: { date: opus.date, scores: {} } }, { ...table, ranking: 'invalid' }]) {
    await assert.rejects(take(faulty), /nothing written/)
  }
  assert.equal(await readFile(strengthsFile(), 'utf8'), before)
  // A valid ranking is stored beside the table and read back.
  const customRanking = { date: opus.date, scores: { ...shipped.ranking.scores, code: { 'opus@5.6': 88 } } }
  assert.deepEqual(JSON.parse(await take({ ...table, ranking: customRanking })), { status: 'taken', date: opus.date })
  assert.deepEqual((await readStrengths()).ranking, customRanking)
  // It is the server's command: the help leaves it out, and the table says whose it is.
  assert.doesNotMatch(await cli(['--help']), /\btake\b/)
  const shown = await cli([])
  assert.match(shown, /^Handed over by the server of this machine/m)
  assert.doesNotMatch(shown, /Last try/)
  assert.equal(JSON.parse(await cli(['--json'])).renewal.outcome, 'handed-over')
  // An entry of the day of the shipped table counts as it does in the lobby.
  await take({ ...table, date: shipped.date, entries: [{ ...opus, date: shipped.date }] })
  assert.equal((await readStrengths()).entries.find(({ family }) => family === 'opus').good, opus.good)
})

test('a failure is one line and stops nothing', async t => {
  const warnings = warningsOf(t)
  const faults = [async () => { throw new Error('no such user\nand its hint') }, async () => ({ copy: '/opt/copy', as: async () => ({ code: 1 }) }), async () => ({ copy: '/opt/copy', as: () => new Promise(() => {}) })]
  // The start is marked in the file. Without a look at it the hand-overs are those of the check alone.
  const world = await machine(t, { strengths: { watchMs: HOUR }, spawner: () => { throw new Error('no process') }, deps: { shareMs: 20, projectAccess: () => faults.shift()() } })
  const lines = async () => { await delay(10); return warnings.splice(0).sort() }
  const both = why => ['The renewal of the model strengths did not start: no process', `The table of model strengths did not reach the project sessions: ${why}`]
  assert.deepEqual(await world.service.keepStrengths(), [false, false])
  assert.deepEqual(await lines(), both('no such user'))
  // Both are tried again a day later, not with the next check.
  assert.deepEqual(await world.ticks[0](), [false, false])
  assert.deepEqual(await lines(), [])
  for (const why of ['exit code 1', 'not in time']) {
    world.now += DAY
    assert.deepEqual(await world.ticks[0](), [false, false])
    assert.deepEqual(await lines(), both(why))
  }
})

test('a process that turns out not to start is one line too', async t => {
  const warnings = warningsOf(t)
  const world = await machine(t, { spawner: (command, args, options) => spawn(path.join(os.tmpdir(), 'gusta-no-such-folder/node'), args, options) })
  // The start itself does not tell.
  assert.deepEqual(await world.service.keepStrengths(), [true, false])
  await until(() => warnings.length)
  await delay(50)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /^The renewal of the model strengths did not start: spawn .*ENOENT$/)
})

test('the server says how a renewal failed', async t => {
  const warnings = warningsOf(t), world = await machine(t)
  await world.service.keepStrengths()
  const failed = { ...renewed, checkedAt: null, failure: { reason: 'No ranking names a model', retryAt: iso(DUE + DAY) } }
  // Written until the server has seen a change: its first look at the file may come after the first write.
  await until(async () => { await savePrivate(strengthsFile(), failed); return warnings.length })
  await savePrivate(strengthsFile(), failed)
  await delay(100)
  assert.deepEqual(warnings, ['The renewal of the model strengths failed: No ranking names a model'])
})

// What a server gets here: the accounts alone, a renewal that never ends and a second user that cannot be asked.
const serverDeps = (calls, more) => ({ clock: () => DUE, loadModule: async specifier => specifier === SERVICES.accounts ? accountsView : null,
  projectAccess: async () => { calls.push('hands over'); throw new Error('no such user') },
  strengths: { spawner: () => { calls.push('renews'); return { on() {}, unref() {} } } }, ...more })

test('a server starts its part only where its caller asks, does not wait for it and starts with a failure in it', async t => {
  const warnings = warningsOf(t), world = await machine(t), logs = [], calls = []
  const serve = async more => {
    const server = await createWebServer({ env: { XDG_STATE_HOME: path.join(world.root, 'state') }, root: world.root,
      settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' },
      deps: serverDeps(calls, { clientDist: world.root, log: text => logs.push(text), ...more }) })
    t.after(() => server.close())
    return server
  }
  const silent = await serve()
  await delay(50)
  assert.deepEqual([calls, logs, warnings], [[], [], []])
  await silent.close()
  const server = await serve({ keepStrengths: true })
  assert.ok(server.control.port)
  await until(() => calls.length === 2 && warnings.length)
  assert.deepEqual(calls.sort(), ['hands over', 'renews'])
  assert.deepEqual([logs, warnings], [[], ['The table of model strengths did not reach the project sessions: no such user']])
})

test('gusta vps serve keeps the table, but not as the development run that a test starts', async t => {
  warningsOf(t)
  const world = await machine(t), calls = []
  // The port of the setting may be in use here.
  const createServer = handler => {
    const server = http.createServer(handler), listen = server.listen.bind(server)
    server.listen = (options, done) => listen({ ...options, port: 0 }, done)
    return server
  }
  const serve = (env, waitForStop) => serveCLI('serve', [], serverDeps(calls, { env: { XDG_STATE_HOME: path.join(world.root, 'state'), ...env }, createServer, waitForStop,
    clientDist: world.root, readGlobalSettings: async () => null, dailyUsageRead: false, renewRuntime: async () => {}, write() {}, exit() {} }))
  await serve({ GUSTA_HYPER_DEV: '1' }, () => delay(100))
  // A renewal is due, and nothing marked a start.
  assert.deepEqual([calls, await readRenewal()], [[], null])
  await serve({}, () => until(() => calls.length === 2))
  assert.deepEqual(calls.sort(), ['hands over', 'renews'])
})
