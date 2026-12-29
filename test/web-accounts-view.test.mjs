import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { startSignIn } from '../src/account-sign-in.mjs'
import { accounts, addAccount } from '../src/accounts.mjs'
import { accountIdentity, accountUsageReport } from '../src/agent-catalog.mjs'
import { executeAgentAdapter } from '../src/agent-adapter.mjs'
import { CONTRACT, PROJECT_ENV } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import { announceAccountSwitch, announceSignedIn, announceSignIn } from '../src/loop-control.mjs'
import { readLimits } from '../src/provider-limits.mjs'
import { git } from '../src/workspace.mjs'
import { projectId } from '../src/web-contract.mjs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { create, DAY_CHECK_MS, routes, USAGE_READ_MS } from '../src/web-accounts-view.mjs'
import { localDay } from '../src/usage-read.mjs'

const posix = { skip: process.platform === 'win32' && 'the stand-in tools and the terminal wrapper need POSIX' }

test('accounts endpoint projects the public fields and leaves missing usage unknown', async () => {
  const now = Date.UTC(2026, 0, 1)
  const context = {
    clock: () => now,
    services: { projects: { list: async () => [{ root: '/project' }] } },
    deps: {
      accountIdentity: async tool => tool === 'claude' ? 'person@example.test' : null,
      accountUsageReport: async () => null,
      limitsRuntime: async () => '/runtime',
      readLimits: async () => ({ usage: { 'claude/team': { percent: 23, at: new Date(now).toISOString() } } }),
      agentCatalog: async () => ({ tools: [
        { tool: 'claude', accounts: [{ label: 'team', loggedIn: true, dir: '/private', token: 'fixture' }] },
        { tool: 'codex', accounts: [{ label: 'default', loggedIn: null, folder: '/private' }] },
      ] }),
    },
  }
  const [route] = routes(context, create(context))
  assert.deepEqual([route.method, route.path], ['GET', '/api/accounts'])
  assert.deepEqual(await route.handler(), [
    { tool: 'claude', label: 'team', loggedIn: true, identifier: 'person@example.test', sides: null, usage: 23, usageAt: new Date(now).toISOString() },
    { tool: 'codex', label: 'default', loggedIn: null, identifier: null, sides: null, usage: null, usageReason: 'tool-reports-none' },
  ])
})

// The view over a real journal, with every tool answer replaced.
async function usageView(t, { rows, usage = {}, report = async () => null, projects = [{ root: '/project' }], ...deps }) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-account-usage-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const world = { now: Date.UTC(2026, 0, 1), asked: [], recorded: [] }
  const clock = () => world.now
  world.journal = createJournal({ dir: path.join(temporary, 'events'), clock })
  const service = create({ env: {}, root: temporary, clock, journal: world.journal, services: { projects: { list: async () => projects } }, deps: {
    accountIdentity: async () => null, limitsRuntime: async () => '/runtime', shareUsage: async () => {},
    readLimits: async directory => ({ usage: directory === '/runtime' ? usage : {} }),
    agentCatalog: async () => ({ tools: [{ tool: 'claude', accounts: rows }] }),
    accountUsageReport: async (tool, label) => { world.asked.push(label); return report(label) },
    recordUsage: async (directory, seen) => { world.recorded.push([path.basename(directory), seen]) }, ...deps,
  } })
  world.list = async () => Object.fromEntries((await service.list()).map(({ label, usage, usageAt, usageReason }) => [label, usageReason ?? [usage, usageAt]]))
  world.rows = () => service.list()
  world.service = service
  world.event = data => { world.now += 1000; return world.journal.append('system', 'accounts', data) }
  return world
}

test('a session on a second account stores its figure under that label, and the view returns it', posix, async t => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-account-session-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(temporary, { recursive: true, force: true })
  })
  await git(temporary, ['init', '-q'])
  await addAccount('claude', 'backup')
  const window = { utilization: 0.81, resetsAt: Math.floor(Date.now() / 1000) + 86400 }
  const events = [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { seven_day: window } } },
    { type: 'result', subtype: 'success', is_error: false, structured_output: { outcome: 'completed', summary: 'ok', decision: { question: '', options: [], recommendation: '' } } }]
  await writeFile(path.join(temporary, 'claude'), `#!${process.execPath}
process.stdin.resume()
process.stdin.on('end', () => { for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event)) })
`, { mode: 0o755 })
  await executeAgentAdapter({ provider: 'claude', job: { schemaVersion: 1, role: 'worker', workspace: temporary, attempt: 'attempt-test', taskId: 'T001', account: 'backup' },
    env: { ...process.env, PATH: temporary }, log: () => {} })
  const world = await usageView(t, { rows: [{ label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true }],
    limitsRuntime: async () => path.join(temporary, '.git', 'gusta', 'v1'), readLimits })
  world.now = Date.now()
  const { default: first, backup } = await world.list()
  assert.equal(first, 'no-report-yet')
  assert.equal(backup[0], 81)
  assert.ok(Date.parse(backup[1]) <= Date.now())
})

test('the tool\'s own command gives a newer figure, which is recorded, and a failure falls back to the recorded one', async t => {
  const old = { percent: 23, at: new Date(Date.UTC(2026, 0, 1) - 60000).toISOString() }
  const world = await usageView(t, { rows: ['default', 'backup', 'out'].map(label => ({ label, loggedIn: label !== 'out' })), usage: { 'claude/default': old, 'claude/backup': old },
    report: async label => { if (label === 'backup') throw new Error('timeout'); return { percent: 40, resetAt: null } } })
  const at = new Date(world.now).toISOString()
  assert.deepEqual(await world.list(), { default: [40, at], backup: [23, old.at], out: 'no-report-yet' })
  assert.deepEqual(world.asked, ['default', 'backup'])
  assert.deepEqual(world.recorded, [['lobby', { tool: 'claude', account: 'default', percent: 40, resetAt: null, at }]])
})

test('a figure from before the last sign-in counts as none, and a rejected account is not asked', async t => {
  const usage = {}
  const world = await usageView(t, { rows: [{ label: 'team', loggedIn: true }], usage })
  const report = () => { world.now += 1000; usage['claude/team'] = { percent: 23, at: new Date(world.now).toISOString() }; return [23, usage['claude/team'].at] }
  const account = { tool: 'claude', account: 'team' }
  const old = report()
  assert.deepEqual(await world.list(), { team: old })
  world.event({ signedIn: account })
  assert.deepEqual(await world.list(), { team: 'no-report-yet' })
  const known = report()
  world.asked.length = 0
  const rejection = world.event({ signIn: { ...account, project: null } })
  assert.deepEqual([await world.list(), world.asked], [{ team: known }, []])
  // The figure that showed the new sign-in is newer than the rejection it answers and stays.
  const fresh = report()
  world.event({ signedIn: { ...account, after: rejection } })
  assert.deepEqual([await world.list(), world.asked], [{ team: fresh }, ['team']])
  world.event({ removed: { tool: 'claude', label: 'team' } })
  world.event({ added: { tool: 'claude', label: 'team' } })
  assert.deepEqual(await world.list(), { team: 'no-report-yet' })
})

test('a Codex account shows the figure its app-server read gives with the reset, and no read leaves the row of today', async t => {
  const start = Date.UTC(2026, 0, 1), resetAt = new Date(start + 86400000).toISOString(), old = { percent: 12, at: new Date(start - 60000).toISOString() }
  const answers = { team: { percent: 64, resetAt }, kept: null, never: null }
  const rows = ['team', 'kept', 'never', 'out'].map(label => ({ label, loggedIn: label !== 'out', dir: '/private' }))
  const world = await usageView(t, { rows, usage: { 'codex/kept': old },
    agentCatalog: async () => ({ tools: [{ tool: 'codex', accounts: rows }] }),
    report: async label => answers[label] })
  const at = new Date(world.now).toISOString(), row = (label, loggedIn = true) => ({ tool: 'codex', label, loggedIn, identifier: null, sides: null })
  assert.deepEqual(await world.rows(), [
    { ...row('team'), usage: 64, usageAt: at, usageResetAt: resetAt },
    { ...row('kept'), usage: 12, usageAt: old.at },
    { ...row('never'), usage: null, usageReason: 'tool-reports-none' },
    { ...row('out', false), usage: null, usageReason: 'tool-reports-none' },
  ])
  assert.deepEqual(world.asked, ['team', 'kept', 'never'])
  assert.deepEqual(world.recorded, [['lobby', { tool: 'codex', account: 'team', percent: 64, resetAt, at }]])
  // A rejected account is not asked.
  world.asked.length = 0
  world.event({ signIn: { tool: 'codex', account: 'team', project: null } })
  await world.rows()
  assert.deepEqual(world.asked, ['kept', 'never'])
})

test('a refresh reads every account once, marks a failed read beside its earlier figure, and a second request joins', async t => {
  const old = { percent: 23, at: new Date(Date.UTC(2026, 0, 1) - 60000).toISOString() }
  let release
  const gate = new Promise(resolve => { release = resolve })
  const rows = ['default', 'backup', 'out', 'refused'].map(label => ({ label, loggedIn: label !== 'out' }))
  const world = await usageView(t, { rows, usage: { 'claude/default': old, 'claude/backup': old },
    agentCatalog: async () => ({ tools: [{ tool: 'claude', installed: true, accounts: rows }] }),
    report: async label => { await gate; if (label === 'backup') throw new Error('timeout'); return { percent: 40, resetAt: null } } })
  world.event({ signIn: { tool: 'claude', account: 'refused', project: null } })
  const route = routes({}, world.service).find(({ path }) => path === '/api/accounts/refresh')
  assert.deepEqual([route.method, route.path], [CONTRACT.routes.refreshAccounts.method, CONTRACT.routes.refreshAccounts.path])
  const first = route.handler(), second = route.handler()
  release()
  const answer = await first, at = new Date(world.now).toISOString()
  assert.equal(await second, answer)
  const row = (label, loggedIn = true) => ({ tool: 'claude', label, loggedIn, identifier: null, sides: null })
  assert.deepEqual(answer, [
    { ...row('default'), usage: 40, usageAt: at },
    { ...row('backup'), usage: 23, usageAt: old.at, usageReadFailed: true },
    { ...row('out', false), usage: null, usageReason: 'no-report-yet' },
    { ...row('refused'), usage: null, usageReason: 'no-report-yet' },
  ])
  // One read: each signed-in account that no rejection stands for is asked once, and the figure is kept for the lobby.
  assert.deepEqual(world.asked, ['default', 'backup'])
  assert.deepEqual(world.recorded, [['lobby', { tool: 'claude', account: 'default', percent: 40, resetAt: null, at }]])
  // The read that ended is not reused.
  await world.service.refresh()
  assert.deepEqual(world.asked, ['default', 'backup', 'default', 'backup'])
})

test('opening the view starts no session for a tool without the command, and a refresh reads it by one', async t => {
  const sessions = [], resetAt = new Date(Date.UTC(2026, 0, 2)).toISOString()
  const rows = [{ label: 'default', loggedIn: true }]
  const world = await usageView(t, { rows, agentCatalog: async () => ({ tools: [{ tool: 'agy', installed: true, accounts: rows }] }),
    usageRead: { asks: () => false, sessions: { agy: async (tool, label) => { sessions.push([tool, label]); return { percent: 7, resetAt } } } } })
  await world.rows()
  assert.deepEqual([sessions, world.asked, world.recorded], [[], ['default'], []])
  const [row] = await world.service.refresh()
  assert.deepEqual(sessions, [['agy', 'default']])
  // The view asked the command and the refresh did not: this tool has none.
  assert.deepEqual(world.asked, ['default'])
  assert.deepEqual([row.usage, row.usageResetAt, row.usageReadFailed], [7, resetAt, undefined])
  assert.deepEqual(world.recorded.map(([directory, { tool, account, percent }]) => [directory, tool, account, percent]), [['lobby', 'agy', 'default', 7]])
})

test('the server reads once per local day: at start when the stored day is not today, then when the day changes, also after a failed read', async t => {
  const DAY = 86400000
  const daily = async (storedToday, report = async () => ({ percent: 40, resetAt: null })) => {
    const timer = { ticks: [], cleared: 0, unref() {} }, marked = []
    let stored = null
    const rows = [{ label: 'default', loggedIn: true }]
    const world = await usageView(t, { rows, agentCatalog: async () => ({ tools: [{ tool: 'claude', installed: true, accounts: rows }] }), report,
      usageRead: { timers: { set: (tick, ms) => { timer.ticks.push([tick, ms]); return timer }, clear: () => { timer.cleared++ } },
        mark: async (directory, day) => { if (stored === day) return false; marked.push([path.basename(directory), day]); stored = day; return true } } })
    if (storedToday) stored = localDay(world.now)
    return { world, timer, marked, tick: () => timer.ticks[0][0]() }
  }
  const { world, timer, marked, tick } = await daily(false)
  assert.equal(await world.service.readDaily(), true)
  assert.deepEqual([world.asked, marked, timer.ticks.map(([, ms]) => ms)], [['default'], [['lobby', localDay(world.now)]], [DAY_CHECK_MS, USAGE_READ_MS]])
  // A second start adds no timer, and a look on the same day reads nothing.
  await world.service.readDaily()
  world.now += 3600000
  assert.equal(await tick(), false)
  assert.deepEqual([world.asked, timer.ticks.length], [['default'], 2])
  world.now += DAY
  assert.equal(await tick(), true)
  assert.deepEqual([world.asked, marked.length], [['default', 'default'], 2])
  await world.service.dispose()
  assert.equal(timer.cleared, 2)

  // The stored day is today: nothing is read at start.
  const kept = await daily(true)
  assert.equal(await kept.world.service.readDaily(), false)
  assert.deepEqual(kept.world.asked, [])
  kept.world.now += DAY
  assert.equal(await kept.tick(), true)
  assert.deepEqual(kept.world.asked, ['default'])

  // A read that fails leaves the next day's.
  let broken = true
  const catalog = async () => { if (broken) throw new Error('no catalog'); return { tools: [{ tool: 'claude', installed: true, accounts: [{ label: 'default', loggedIn: true }] }] } }
  const next = await usageView(t, { rows: [], agentCatalog: catalog, report: async () => ({ percent: 40, resetAt: null }),
    usageRead: { timers: { set: (tick, ms) => { if (ms === DAY_CHECK_MS) next.tick = tick; return {} }, clear() {} }, mark: async () => true } })
  const warnings = []
  const warned = warning => warnings.push(warning.message)
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))
  assert.equal(await next.service.readDaily(), false)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(warnings.join('\n'), /daily usage read did not finish/)
  broken = false
  next.now += DAY
  assert.equal(await next.tick(), true)
  assert.deepEqual(next.asked, ['default'])
})

// Timers that the test fires by hand, by their interval, and that note what a stop clears.
function handTimers() {
  const ticks = new Map(), cleared = []
  return { ticks, cleared, timers: { set: (tick, ms) => { ticks.set(ms, tick); return ms }, clear: ms => { cleared.push(ms) } } }
}

test('every 30 minutes the server asks each signed-in account by the tool command, records it for the lobby and every project, and never starts a session', async t => {
  const { ticks, cleared, timers } = handTimers(), sessions = [], shared = []
  const rows = [{ label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true }, { label: 'out', loggedIn: false }]
  const projects = [{ name: 'one', root: '/one' }, { name: 'two', root: '/two' }]
  let percent = 40, stored = null
  const world = await usageView(t, { rows, projects,
    agentCatalog: async () => ({ tools: [{ tool: 'claude', installed: true, accounts: rows }, { tool: 'agy', installed: true, accounts: [{ label: 'default', loggedIn: true }] }] }),
    report: async () => ({ percent, resetAt: null }),
    shareUsage: async ({ name }, figures) => { shared.push([name, figures.map(({ tool, account, percent }) => `${tool}/${account}:${percent}`)]) },
    usageRead: { timers, asks: tool => tool !== 'agy', sessions: { agy: async (tool, label) => { sessions.push(`${tool}/${label}`); return { percent: 7, resetAt: null } } },
      mark: async (directory, day) => stored === day ? false : Boolean(stored = day) } })
  const both = figures => projects.map(({ name }) => [name, figures])
  // The day is marked already: nothing is read at start, and both timers run.
  stored = localDay(world.now)
  assert.equal(await world.service.readDaily(), false)
  assert.deepEqual([[...ticks.keys()], world.asked, USAGE_READ_MS], [[DAY_CHECK_MS, USAGE_READ_MS], [], 30 * 60_000])
  world.now += USAGE_READ_MS
  await ticks.get(USAGE_READ_MS)()
  assert.deepEqual([world.asked, sessions], [['default', 'backup'], []])
  assert.deepEqual(world.recorded.map(([directory, { tool, account, percent }]) => [directory, tool, account, percent]),
    [['lobby', 'claude', 'default', 40], ['lobby', 'claude', 'backup', 40]])
  assert.deepEqual(shared.splice(0), both(['claude/default:40', 'claude/backup:40']))
  // The next day's daily read reads the tool that only a session can read, once.
  percent = 55
  world.now += 86400000
  assert.equal(await ticks.get(DAY_CHECK_MS)(), true)
  assert.deepEqual(sessions, ['agy/default'])
  await ticks.get(DAY_CHECK_MS)()
  await ticks.get(USAGE_READ_MS)()
  assert.deepEqual(sessions, ['agy/default'])
  assert.deepEqual(shared.slice(-2), both(['claude/default:55', 'claude/backup:55']))
  await world.service.dispose()
  assert.deepEqual(cleared.sort((a, b) => a - b), [DAY_CHECK_MS, USAGE_READ_MS])
})

test('the read every 30 minutes starts no second read, is waited for by the other reads, and a failed one keeps the figures', async t => {
  const { ticks, cleared, timers } = handTimers(), sessions = [], rows = [{ label: 'default', loggedIn: true }]
  let gate = null, broken = false, reads = 0, due = false
  const hold = () => { let release; gate = new Promise(resolve => { release = resolve }); return () => { gate = null; release() } }
  const world = await usageView(t, { rows,
    agentCatalog: async () => {
      reads++
      if (broken) throw new Error('no catalog')
      await gate
      return { tools: [{ tool: 'claude', installed: true, accounts: rows }, { tool: 'agy', installed: true, accounts: rows }] }
    },
    report: async () => ({ percent: 40, resetAt: null }),
    usageRead: { timers, asks: tool => tool !== 'agy', sessions: { agy: async () => { sessions.push('agy'); return { percent: 7, resetAt: null } } },
      mark: async () => due } })
  await world.service.readDaily()
  const tick = ticks.get(USAGE_READ_MS)
  // While a tick runs: a second tick is dropped, and two refreshes wait for it and share one read with the sessions.
  let release = hold()
  const running = tick(), first = world.service.refresh(), second = world.service.refresh()
  await tick()
  await settle()
  assert.deepEqual([reads, sessions], [1, []])
  release()
  await running
  const answer = await first
  assert.equal(await second, answer)
  assert.deepEqual([reads, sessions, world.asked], [2, ['agy'], ['default', 'default']])
  assert.deepEqual(answer.map(({ tool, usage }) => [tool, usage]), [['claude', 40], ['agy', 7]])
  // While a refresh runs, a tick starts nothing, and it is not made up for.
  release = hold()
  const refreshing = world.service.refresh()
  await tick()
  release()
  await refreshing
  assert.equal(reads, 3)
  // The same while the daily read runs.
  due = true
  world.now += 86400000
  release = hold()
  const daily = ticks.get(DAY_CHECK_MS)()
  await settle()
  await tick()
  release()
  assert.equal(await daily, true)
  assert.equal(reads, 4)
  // A tick that throws warns once and keeps the earlier figures, and the next one runs.
  const warnings = [], recorded = world.recorded.length
  const warned = warning => warnings.push(warning.message)
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))
  broken = true
  await tick()
  await settle()
  assert.deepEqual([warnings, world.recorded.length], [['The usage read every 30 minutes did not finish: no catalog'], recorded])
  broken = false
  await tick()
  assert.deepEqual([reads, world.asked.length], [6, 5])
  // A stop ends the timers and does not wait for a read that runs.
  release = hold()
  const last = tick()
  await world.service.dispose()
  assert.equal(cleared.includes(USAGE_READ_MS), true)
  release()
  await last
})

test('the figures of the daily read, of a refresh and of the opened view reach the record of every project', async t => {
  const shared = [], rows = [{ label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true }]
  const projects = [{ name: 'one', root: '/one' }, { name: 'two', root: '/two' }]
  let percent = 40, stored = null, broken = null
  const world = await usageView(t, { rows, projects, agentCatalog: async () => ({ tools: [{ tool: 'claude', installed: true, accounts: rows }] }),
    report: async label => { if (label === 'backup') throw new Error('timeout'); return { percent, resetAt: null } },
    shareUsage: async ({ name }, figures) => { if (name === broken) throw new Error('/one is closed'); shared.push([name, figures]) },
    usageRead: { timers: { set: () => ({}), clear() {} }, mark: async (directory, day) => stored === day ? false : Boolean(stored = day) } })
  const both = figure => projects.map(({ name }) => [name, [figure]])
  const figure = () => ({ tool: 'claude', account: 'default', percent, resetAt: null, at: new Date(world.now).toISOString() })
  // The read is over when its figures are in the records.
  assert.equal(await world.service.readDaily(), true)
  assert.deepEqual(shared.splice(0), both(figure()))
  percent = 55
  await world.service.refresh()
  assert.deepEqual(shared.splice(0), both(figure()))
  // The list answers without waiting for the projects.
  percent = 70
  await world.service.list()
  await world.service.shareHeld()
  assert.deepEqual(shared.splice(0, 2), both(figure()))
  // A project that cannot be written: the read answers its rows, the other project is written and one warning names it.
  const warnings = []
  const warned = warning => warnings.push(warning.message)
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))
  broken = 'one'
  shared.length = 0
  percent = 80
  const answer = await world.service.refresh()
  assert.deepEqual(answer.map(({ label, usage }) => [label, usage]), [['default', 80], ['backup', null]])
  assert.deepEqual(shared, [['two', [figure()]]])
  await settle()
  assert.deepEqual(warnings, ['The usage figures were not written into the limits record of the project one.'])
  // The failed read of `backup` was asked once per read, and nothing else asked a tool.
  assert.deepEqual(world.asked, ['default', 'backup', 'default', 'backup', 'default', 'backup', 'default', 'backup'])
})

test('the daily read asks every Antigravity account under its own profile, and its group of other models reaches the projects', async t => {
  const start = Date.now(), reset_time = new Date(start + 3 * 86400000).toISOString(), calls = [], shared = []
  const rows = ['default', 'team', 'out'].map(label => ({ label, loggedIn: label !== 'out' }))
  const bucket = (id, remaining_fraction) => ({ id, window: 'weekly', remaining_fraction, reset_time })
  const answer = JSON.stringify({ command: { name: 'usage', data: { groups: [{ buckets: [bucket('gemini-weekly', 0.7)] }, { buckets: [bucket('3p-weekly', 0)] }] } } })
  const world = await usageView(t, { rows, agentCatalog: async () => ({ tools: [{ tool: 'agy', installed: true, accounts: rows }] }), signInPlace: () => null,
    accountUsageReport: (tool, label) => accountUsageReport(tool, label, { env: {}, place: null, entries: [{ tool: 'agy', label: 'team', dir: '/profile/team' }],
      call: async (command, args) => { calls.push([command, ...args].join(' ')); return { code: 0, stdout: answer, stderr: '' } } }),
    shareUsage: async (project, figures) => { shared.push(...figures) },
    usageRead: { timers: { set: () => ({}), clear() {} }, mark: async () => true } })
  assert.equal(await world.service.readDaily(), true)
  assert.deepEqual(calls.sort(), ['agy --gemini_dir=/profile/team usage --output-format json', 'agy usage --output-format json'])
  assert.deepEqual(shared.map(({ account, percent, resetAt, groups }) => [account, percent, resetAt, groups.map(({ id, percent }) => [id, percent])]),
    ['default', 'team'].map(label => [label, 30, reset_time, [['3p', 100]]]))
})

test('an account switch crosses the local route and emits only labels with project identity', async () => {
  const events = [], id = '012345abcdef'
  const context = {
    journal: { append: (...event) => events.push(event) },
    services: { projects: { find: async project => project === id ? { id, name: 'sample', root: '/private' } : undefined } },
  }
  const route = routes(context, create(context)).find(route => route.path === '/local/accounts')
  assert.deepEqual([route.method, route.local], ['POST', true])
  await route.handler({ body: { tool: 'claude', from: 'default', to: 'team', project: id, dir: '/private' } })
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, {
    lobby: true, call: (endpoint, body) => {
      assert.equal(endpoint, route.path)
      return route.handler({ body })
    },
  })
  assert.deepEqual(events, [
    ['system', 'accounts', { switch: { tool: 'claude', from: 'default', to: 'team', project: { id, name: 'sample' } } }],
    ['system', 'accounts', { switch: { tool: 'claude', from: 'team', to: 'backup', project: null } }],
  ])
  await assert.rejects(route.handler({ body: { tool: 'claude', from: 'team', to: '/private', project: id } }), { statusCode: 400 })
})

test('linked worktrees report switches against the primary project and ignore tool changes', async t => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-account-event-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'primary'), linked = path.join(temporary, 'linked')
  await git(temporary, ['init', root])
  await git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'fixture'])
  await git(root, ['worktree', 'add', '--detach', linked])
  const id = projectId(root), events = []
  const context = { journal: { append: (...event) => events.push(event) },
    services: { projects: { find: async key => key === id ? { id, name: 'primary' } : undefined } } }
  const route = routes(context, create(context)).find(route => route.local)
  const opts = { root: linked, env: { GUSTA_WEB: '1' }, call: (_path, body) => route.handler({ body }) }
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'codex' }, opts)
  assert.deepEqual(events, [])
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, opts)
  assert.deepEqual(events, [['system', 'accounts', { switch: { tool: 'claude', from: 'team', to: 'backup', project: { id, name: 'primary' } } }]])
})

// The real registry, relay, journal and notices. Only the tool's program and its status command are stand-ins.
async function composed(t, deps = {}) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-account-routes-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = temporary
  const children = []
  const spawn = (file, args) => {
    const child = Object.assign(new EventEmitter(), { args, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), typed: '' })
    child.stdin.on('data', data => { child.typed += data })
    child.kill = () => setImmediate(() => child.emit('close'))
    children.push(child)
    return child
  }
  const context = {
    env: {}, root: temporary, journal: createJournal({ dir: path.join(temporary, 'events') }), services: {},
    deps: {
      startSignIn: (request, options) => startSignIn(request, { ...options, spawn, find: name => name }),
      accountSignIn: async () => true, ...deps,
    },
  }
  const notices = context.services.notices = noticesModule.create(context)
  const service = create(context)
  t.after(async () => {
    await service.dispose()
    await notices.dispose()
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(temporary, { recursive: true, force: true })
  })
  const table = routes(context, service)
  const call = async (name, { params = {}, body, after } = {}) => {
    const { method, path: pattern } = CONTRACT.routes[name]
    const route = table.find(route => route.method === method && route.path === pattern)
    return route.handler({ params, body, query: new URLSearchParams(after === undefined ? '' : { after: String(after) }) })
  }
  const events = () => context.journal.since(0, ['system']).map(event => event.data)
  return { context, notices, service, children, call, events }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('adding and removing an account records its tool and label only and refuses what the registry refuses', async t => {
  const { call, events } = await composed(t)
  assert.deepEqual(await call('addAccount', { body: { tool: 'codex', label: 'team', dir: '/private' } }), { tool: 'codex', label: 'team' })
  assert.deepEqual(accounts().map(({ tool, label }) => [tool, label]), [['codex', 'team']])
  for (const [body, message] of [
    [{ tool: 'other', label: 'team' }, /Unknown agent tool/],
    [{ tool: 'codex', label: 'Bad/label' }, /lower-case letters/],
    [{ tool: 'codex', label: 'default' }, /regular sign-in/],
    [{ tool: 'codex', label: 'team' }, /already registered/],
    [undefined, /Unknown agent tool/],
  ]) await assert.rejects(call('addAccount', { body }), { statusCode: 400, message })
  assert.deepEqual(await call('removeAccount', { params: { tool: 'codex', label: 'team' } }), { tool: 'codex', label: 'team', profileKept: true })
  assert.deepEqual(accounts(), [])
  await assert.rejects(call('removeAccount', { params: { tool: 'codex', label: 'team' } }), { statusCode: 400, message: /not registered/ })
  assert.deepEqual(events(), [{ added: { tool: 'codex', label: 'team' } }, { removed: { tool: 'codex', label: 'team' } }])
})

test('a sign-in relays lines through the routes, keeps them out of the journal and clears the notice', posix, async t => {
  const { context, notices, children, call } = await composed(t)
  const signInNotices = async () => (await notices.list()).filter(({ data }) => data.kind === 'sign-in').length
  const reject = () => context.journal.append('system', 'accounts', { signIn: { tool: 'claude', account: 'default', project: null } })
  reject()
  assert.equal(await signInNotices(), 1)

  const params = { tool: 'claude', label: 'default' }
  const { id } = await call('signIn', { params })
  await assert.rejects(call('signIn', { params }), { statusCode: 409 })
  const [child] = children
  child.stdout.write('Open https://example.test/private-link\nPaste code: \n')
  await settle()
  const first = await call('signInState', { params: { id } })
  assert.deepEqual(first, { lines: ['Open https://example.test/private-link', 'Paste code:'], next: 2, state: 'running' })
  assert.deepEqual((await call('signInState', { params: { id }, after: 1 })).lines, ['Paste code:'])
  await assert.rejects(call('signInInput', { params: { id }, body: {} }), { statusCode: 400 })
  await assert.rejects(call('signInInput', { params: { id }, body: { text: 'two\nlines' } }), { statusCode: 400 })
  assert.equal(await call('signInInput', { params: { id }, body: { text: 'typed-secret-code' } }), undefined)
  await settle()
  assert.equal(child.typed, 'typed-secret-code\r')

  child.emit('close')
  await settle()
  assert.deepEqual(await call('signInState', { params: { id } }), { lines: [], next: 2, state: 'signed-in' })
  await assert.rejects(call('signInInput', { params: { id }, body: { text: 'late' } }), { statusCode: 409 })
  assert.doesNotMatch(JSON.stringify(context.journal.since(0)), /private-link|Paste code|typed-secret/)
  assert.deepEqual(context.journal.since(0, ['system']).at(-1).data, { signedIn: { tool: 'claude', account: 'default' } })
  reject()
  assert.equal(await signInNotices(), 2)
})

test('cancel, removal and dispose end a relay, and an unknown sign-in is refused', posix, async t => {
  const { service, call, events } = await composed(t)
  const params = { tool: 'claude', label: 'default' }
  const { id } = await call('signIn', { params })
  assert.equal(await call('signInCancel', { params: { id } }), undefined)
  assert.equal((await call('signInState', { params: { id } })).state, 'cancelled')

  const again = await call('signIn', { params })
  assert.notEqual(again.id, id)
  await assert.rejects(call('signInState', { params: { id } }), { statusCode: 404 })

  const team = { tool: 'claude', label: 'team' }
  await call('addAccount', { body: team })
  const removed = await call('signIn', { params: team })
  await call('removeAccount', { params: team })
  assert.equal((await call('signInState', { params: removed })).state, 'cancelled')

  await service.dispose()
  assert.equal((await call('signInState', { params: again })).state, 'cancelled')
  assert.ok(!events().some(data => data.signedIn))
  await assert.rejects(call('signIn', { params: { tool: 'claude', label: 'missing' } }), { statusCode: 400, message: /not registered/ })
  await assert.rejects(call('signInState', { params: { id: 'unknown' } }), { statusCode: 404 })
})

test('a project session announces over its project route, and the server takes the project from the token', async () => {
  const events = [], sent = [], worked = [], id = '012345abcdef', other = 'fedcba543210'
  const context = {
    journal: { append: (...event) => events.push(event) },
    services: {
      projects: { find: async key => ({ [id]: { id, name: 'sample', root: '/private' }, [other]: { id: other, name: 'other' } })[key] },
      notices: { worked: data => worked.push(data) },
    },
  }
  const route = routes(context, create(context)).find(route => route.project)
  assert.deepEqual([route.method, route.path], ['POST', CONTRACT.projectRoutes.accounts])
  const options = {
    env: { GUSTA_WEB: '1', [PROJECT_ENV.token]: 'token' },
    call: (endpoint, body) => {
      sent.push([endpoint, body])
      return route.handler({ project: id, body: JSON.parse(JSON.stringify(body)) })
    },
  }
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, options)
  await announceSignIn({ tool: 'codex' }, options)
  await announceSignedIn({ tool: 'codex', account: 'team', startedAt: 5 }, options)
  assert.deepEqual(sent.map(([endpoint]) => endpoint), Array(3).fill('/project/accounts'))
  const project = { id, name: 'sample' }
  assert.deepEqual(events, [
    ['system', 'accounts', { switch: { tool: 'claude', from: 'team', to: 'backup', project } }],
    ['system', 'accounts', { signIn: { tool: 'codex', account: 'default', project } }],
  ])
  assert.deepEqual(worked, [{ tool: 'codex', account: 'team', startedAt: 5 }])

  events.length = 0
  await route.handler({ project: id, body: { tool: 'claude', from: 'default', to: 'team', project: other, dir: '/private' } })
  await route.handler({ project: id, body: { signIn: { tool: 'claude', account: 'team', project: null } } })
  assert.deepEqual(events.map(([, , data]) => (data.switch ?? data.signIn).project), [project, project])
  assert.doesNotMatch(JSON.stringify(events), /private/)
  await assert.rejects(route.handler({ project: id, body: undefined }), { statusCode: 400 })
})

test('a session of a conversation names it, and the server keeps it for its own room only', async () => {
  const events = [], sent = [], routed = [], id = '012345abcdef'
  const mine = '11111111-1111-4111-8111-111111111111', foreign = '22222222-2222-4222-8222-222222222222'
  const context = {
    journal: { append: (...event) => events.push(event) },
    services: {
      projects: { find: async key => key === id ? { id, name: 'sample', root: '/private' } : undefined },
      conversations: { resolve: async (place, conversation) => {
        if (place === `room:${id}` && conversation === mine) return conversation
        throw Object.assign(new Error('There is no such conversation.'), { statusCode: 404 })
      } },
      rooms: { routed: (...args) => routed.push(args) },
    },
  }
  const route = routes(context, create(context)).find(route => route.project)
  const options = conversation => ({
    env: { GUSTA_WEB: '1', [PROJECT_ENV.token]: 'token', ...(conversation && { [PROJECT_ENV.conversation]: conversation }) },
    call: (_endpoint, body) => {
      sent.push(body)
      return route.handler({ project: id, body: JSON.parse(JSON.stringify(body)) })
    },
  })
  const signIn = { signIn: { tool: 'codex', account: 'default', project: { id, name: 'sample' } } }
  await announceSignIn({ tool: 'codex' }, options(mine))
  await announceSignIn({ tool: 'codex' }, options(foreign))
  await announceSignIn({ tool: 'codex' }, options('not-an-id'))
  await announceSignIn({ tool: 'codex' }, options())
  assert.deepEqual(events, [['system', 'accounts', signIn, mine], ...Array(3).fill(['system', 'accounts', signIn])])
  assert.deepEqual(sent.map(body => body.conversation), [mine, foreign, undefined, undefined])

  // The engine of a room runs in the server's process, and its switch is routed to its own conversation.
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, options(mine))
  assert.deepEqual(routed, [[id, 'backup', mine]])
})

// A server with the two users: agy keeps a sign-in of the project user beside the lobby's. No command runs as that user.
function twoUsers({ signedIn = true, status = { code: 0, stdout: 'Signed in as rooms@example.test (plan)\n' } } = {}) {
  const calls = []
  const launcher = {
    ensure: async tool => { calls.push(['ensure', tool]) },
    signInCommand: async (tool, label) => { calls.push(['signInCommand', tool, label]); return ['sudo', '-n', '-u', 'gusta-work', '--', 'env', tool, `--profile=${label}`, 'login', '--no-browser'] },
    signedIn: async (tool, label) => { calls.push(['signedIn', tool, label]); return signedIn },
    status: async (tool, label) => { calls.push(['status', tool, label]); return typeof status === 'function' ? status(label) : status },
    removeProfile: async (tool, label) => { calls.push(['removeProfile', tool, label]) },
  }
  return { calls, deps: { signInPlace: () => ({ role: 'service' }), projectLauncher: async () => launcher } }
}

test('a rooms sign-in runs the tool as the project user after its installation, apart from the lobby\'s', posix, async t => {
  const { calls, deps } = twoUsers()
  const { context, children, call, events } = await composed(t, deps)
  const params = { tool: 'agy', label: 'default' }
  const rooms = await call('signIn', { params, body: { side: 'rooms' } })
  assert.deepEqual(calls, [['ensure', 'agy'], ['signInCommand', 'agy', 'default']])
  assert.match(children[0].args.join(' '), /exec 'sudo' '-n' '-u' 'gusta-work' '--' 'env' 'agy' '--profile=default' 'login' '--no-browser' /)
  await assert.rejects(call('signIn', { params, body: { side: 'rooms' } }), { statusCode: 409 })

  // Without a side and with `lobby` it is the lobby's own sign-in, which runs beside the other.
  const lobby = await call('signIn', { params })
  assert.match(children[1].args.join(' '), /exec 'agy' 'login' '--no-browser' /)
  await assert.rejects(call('signIn', { params, body: { side: 'lobby' } }), { statusCode: 409 })
  assert.equal(children.length, 2)

  children[0].stdout.write('Open https://example.test/private-link\nPaste code: \n')
  await settle()
  assert.deepEqual((await call('signInState', { params: rooms })).lines, ['Open https://example.test/private-link', 'Paste code:'])
  assert.deepEqual((await call('signInState', { params: lobby })).lines, [])
  await call('signInInput', { params: rooms, body: { text: 'typed-secret-code' } })
  await settle()
  assert.deepEqual([children[0].typed, children[1].typed], ['typed-secret-code\r', ''])
  children[0].stdout.write('typed-secret-code\nToken: private-token-value\n')
  await settle()
  // While it runs, neither the code the owner typed nor the token the tool printed is in what the client reads.
  const shown = await call('signInState', { params: rooms })
  assert.deepEqual(shown, { lines: ['Open https://example.test/private-link', 'Paste code:', 'Token:'], next: 3, state: 'running' })
  assert.doesNotMatch(JSON.stringify(shown), /typed-secret|private-token/)
  children[0].emit('close')
  await settle()
  assert.deepEqual(await call('signInState', { params: rooms }), { lines: [], next: 3, state: 'signed-in' })
  assert.equal((await call('signInState', { params: lobby })).state, 'running')
  assert.deepEqual(calls.at(-1), ['signedIn', 'agy', 'default'])
  children[1].emit('close')
  await settle()
  assert.deepEqual(events(), [{ signedIn: { tool: 'agy', account: 'default', side: 'rooms' } }, { signedIn: { tool: 'agy', account: 'default', side: 'lobby' } }])
  assert.doesNotMatch(JSON.stringify(context.journal.since(0)), /private-link|Paste code|typed-secret|private-token/)
})

test('a rooms sign-in is refused where one sign-in serves the lobby and the rooms', posix, async t => {
  const { calls, deps } = twoUsers()
  const shared = await composed(t, deps)
  await assert.rejects(shared.call('signIn', { params: { tool: 'claude', label: 'default' }, body: { side: 'rooms' } }), { statusCode: 400, message: /claude shares one sign-in .*Sign in to it once/ })
  await assert.rejects(shared.call('signIn', { params: { tool: 'other', label: 'default' }, body: { side: 'rooms' } }), { statusCode: 400, message: /Unknown agent tool/ })
  await assert.rejects(shared.call('signIn', { params: { tool: 'agy', label: 'default' }, body: { side: 'both' } }), { statusCode: 400, message: /lobby or of the rooms/ })
  const oneUser = await composed(t, { signInPlace: () => null, projectLauncher: deps.projectLauncher })
  await assert.rejects(oneUser.call('signIn', { params: { tool: 'agy', label: 'default' }, body: { side: 'rooms' } }), { statusCode: 400, message: /same user as the lobby/ })
  const halfWay = await composed(t, { signInPlace: deps.signInPlace, projectLauncher: async () => { throw new Error('No project session starts') } })
  await assert.rejects(halfWay.call('signIn', { params: { tool: 'agy', label: 'default' }, body: { side: 'rooms' } }), { statusCode: 400, message: /no sign-in for rooms/ })
  assert.deepEqual([calls, shared.children, oneUser.children, halfWay.children], [[], [], [], []])
})

test('the account list gives the two sign-ins of an account whose tool cannot share its sign-in', async t => {
  const { calls, deps } = twoUsers({ status: label => label === 'default' ? { code: 0, stdout: 'Signed in as rooms@example.test (plan)\n' } : { code: 1, stdout: 'Not signed in\n' } })
  const { service, context } = await composed(t, {
    ...deps, accountUsageReport: async () => null, limitsRuntime: async () => '/runtime', readLimits: async () => ({ usage: {} }),
    // The lobby's identifier is a stand-in. The rooms' goes through the real reader, with the launcher's text.
    accountIdentity: async (tool, label, options) => options.call ? accountIdentity(tool, label, options) : `${tool}-lobby@example.test`,
    agentCatalog: async () => ({ tools: [
      { tool: 'claude', accounts: [{ label: 'default', loggedIn: true }] },
      { tool: 'agy', accounts: [{ label: 'default', loggedIn: false }, { label: 'default', loggedIn: true }].map((row, index) => index ? { ...row, label: 'team' } : row) },
    ] }),
  })
  context.services.projects = { list: async () => [] }
  await addAccount('agy', 'team')
  const rows = Object.fromEntries((await service.list()).map(({ tool, label, sides }) => [`${tool}/${label}`, sides]))
  assert.deepEqual(rows, {
    'claude/default': null,
    'agy/default': { lobby: { signedIn: false, identifier: 'agy-lobby@example.test' }, rooms: { signedIn: true, identifier: 'rooms@example.test' } },
    'agy/team': { lobby: { signedIn: true, identifier: 'agy-lobby@example.test' }, rooms: { signedIn: false, identifier: null } },
  })
  assert.deepEqual(calls.sort(), [['status', 'agy', 'default'], ['status', 'agy', 'team']])
  assert.doesNotMatch(JSON.stringify(context.journal.since(0)), /example\.test/)
})

test('removing such an account deletes the project user\'s folder for it and ends both of its sign-ins', posix, async t => {
  const { calls, deps } = twoUsers()
  const { call, events } = await composed(t, deps)
  const team = { tool: 'agy', label: 'team' }
  await call('addAccount', { body: team })
  const rooms = await call('signIn', { params: team, body: { side: 'rooms' } }), lobby = await call('signIn', { params: team })
  assert.deepEqual(await call('removeAccount', { params: team }), { ...team, profileKept: true })
  assert.deepEqual(calls.at(-1), ['removeProfile', 'agy', 'team'])
  assert.deepEqual([(await call('signInState', { params: rooms })).state, (await call('signInState', { params: lobby })).state], ['cancelled', 'cancelled'])
  await assert.rejects(call('removeAccount', { params: { tool: 'agy', label: 'default' } }), { statusCode: 400, message: /cannot be registered or removed/ })
  assert.equal(calls.filter(([name]) => name === 'removeProfile').length, 1)

  // A tool with a shared sign-in has no such folder.
  await call('addAccount', { body: { tool: 'codex', label: 'team' } })
  await call('removeAccount', { params: { tool: 'codex', label: 'team' } })
  assert.equal(calls.filter(([name]) => name === 'removeProfile').length, 1)
  assert.ok(!events().some(data => data.signedIn))
})

test('a rejected sign-in of such a tool is recorded with the side that reported it', async t => {
  const { context, service, events } = await composed(t, { ...twoUsers().deps, readLimits: async () => ({ usage: {} }) })
  const id = '012345abcdef'
  context.services.projects = { list: async () => [], find: async project => project === id ? { id, name: 'app' } : null }
  await service.rejected({ tool: 'agy', account: 'default', project: id })
  await service.rejected({ tool: 'agy', account: 'default', project: null })
  await service.rejected({ tool: 'claude', account: 'default', project: id })
  assert.deepEqual(events().map(({ signIn }) => signIn), [
    { tool: 'agy', account: 'default', project: { id, name: 'app' }, side: 'rooms' },
    { tool: 'agy', account: 'default', project: null, side: 'lobby' },
    { tool: 'claude', account: 'default', project: { id, name: 'app' } },
  ])

  // Whether a rejection has ended is asked of the user whose sign-in was rejected, and a session that worked names its side.
  const worked = []
  context.services.notices = { worked: data => worked.push(data) }
  assert.deepEqual(await service.signInState('agy', 'default', 'rooms'), { loggedIn: true, usedAt: NaN })
  assert.equal((await service.signInState('agy', 'default', 'lobby')).loggedIn, true)
  assert.deepEqual(await service.signInState('claude', 'default', 'rooms'), { loggedIn: null, usedAt: NaN })
  await service.worked({ tool: 'agy', account: 'default', startedAt: 5, project: id })
  await service.worked({ tool: 'agy', account: 'default', startedAt: 6, project: null })
  await service.worked({ tool: 'claude', account: 'default', startedAt: 7, project: id })
  assert.deepEqual(worked, [
    { tool: 'agy', account: 'default', startedAt: 5, side: 'rooms' }, { tool: 'agy', account: 'default', startedAt: 6, side: 'lobby' },
    { tool: 'claude', account: 'default', startedAt: 7 },
  ])
})

test('a sign-in asked for during an update of the agent tools starts after it, and one that runs is told as work', posix, async t => {
  const { context, service, children, call } = await composed(t)
  let held = true, release
  const free = new Promise(resolve => { release = resolve })
  context.services.owner = { holding: name => held && name === 'tools', released: () => free }
  assert.deepEqual(service.working(), [])
  const asked = call('signIn', { params: { tool: 'claude', label: 'default' } })
  await settle()
  assert.deepEqual([children.length, service.working()], [0, []])
  held = false
  release()
  const { id } = await asked
  assert.deepEqual([children.length, service.working()], [1, [{ tool: 'claude', account: 'default', side: 'lobby' }]])
  children[0].emit('close')
  await settle()
  assert.deepEqual([(await call('signInState', { params: { id } })).state, service.working()], ['signed-in', []])
})
