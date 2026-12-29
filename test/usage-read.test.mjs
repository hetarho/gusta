import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { accountsCLI, RECORD_INPUT_MAX } from '../src/accounts-cli.mjs'
import { accountUsageReport } from '../src/agent-catalog.mjs'
import { limitsFile, readLimits, recordLimit, recordUsage } from '../src/provider-limits.mjs'
import { localDay, readAllUsage, refreshUsage, SESSION_READS, shareUsage, startDailyRead } from '../src/usage-read.mjs'

const NOW = Date.parse('2026-03-04T10:00:00.000Z'), AT = new Date(NOW).toISOString()
const RESET = new Date(NOW + 3 * 3600_000).toISOString()
const account = (label, loggedIn = true) => ({ label, loggedIn })
const tool = (name, accounts, installed = true) => ({ tool: name, installed, accounts })

test('readAllUsage asks each signed-in account by the tool command, records the answers and returns one row per account', async () => {
  const catalog = { tools: [tool('claude', [account('default'), account('team'), account('away', false), account('unsure', null)]),
    tool('codex', [account('default')]), tool('agy', [account('default'), account('out', false)]), tool('ghost', [account('default')], false)] }
  const earlier = { percent: 12, resetAt: RESET, at: new Date(NOW - 60_000).toISOString() }
  const limits = { schemaVersion: 1, entries: [], usage: { 'claude/team': earlier } }
  const asked = [], recorded = []
  let writing = 0
  const rows = await readAllUsage({ catalog, limits, deps: { now: () => NOW, asks: name => name !== 'agy',
    report: async (name, label) => {
      asked.push(`${name}/${label}`)
      if (label === 'team') throw new Error('timed out')
      return name === 'codex' ? null : { percent: 40, resetAt: RESET, windows: [{ spanMs: 1000, percent: 40, resetAt: RESET }] }
    },
    record: async seen => { assert.equal(writing++, 0); await new Promise(resolve => setImmediate(resolve)); recorded.push(seen); writing-- } } })
  // A signed-out account is not asked. A tool without the command and without a session read is not asked either.
  assert.deepEqual(asked.sort(), ['claude/default', 'claude/team', 'claude/unsure', 'codex/default'])
  assert.deepEqual(recorded.map(seen => [seen.tool, seen.account, seen.percent, seen.resetAt, seen.at]), [['claude', 'default', 40, RESET, AT], ['claude', 'unsure', 40, RESET, AT]])
  assert.deepEqual(rows.map(row => [row.tool, row.label, row.state, row.usage, row.usageResetAt]), [
    ['claude', 'default', 'read', 40, RESET], ['claude', 'team', 'failed', 12, RESET], ['claude', 'away', 'signed-out', null, null], ['claude', 'unsure', 'read', 40, RESET],
    ['codex', 'default', 'failed', null, null], ['agy', 'default', 'none', null, null], ['agy', 'out', 'signed-out', null, null]])
  assert.equal(rows.find(row => row.tool === 'agy').usageReason, 'tool-reports-none')
})

test('a refresh asks each Antigravity account under its own profile and stores percent, reset, windows and groups only', async t => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-agy-usage-'))
  t.after(() => rm(runtime, { recursive: true, force: true }))
  const reset = new Date(Date.now() + 86_400_000).toISOString(), week = 7 * 86_400_000, calls = []
  const bucket = (id, remaining_fraction, more = {}) => ({ id, window: 'weekly', remaining_fraction, account_id: 'acct-1', ...more })
  const answer = JSON.stringify({ status: 'SUCCESS', email: 'owner@example.test', plan: 'plan-max', command: { name: 'usage', data: { account: 'owner@example.test', groups: [
    { name: 'own', plan: 'plan-max', buckets: [bucket('gemini-weekly', 0.6, { reset_time: reset })] }, { name: 'others', buckets: [bucket('3p-weekly', 1)] }] } } })
  const report = (name, label) => accountUsageReport(name, label, { env: {}, place: null, entries: [{ tool: 'agy', label: 'team', dir: '/profile/team' }],
    call: async (command, args) => { calls.push([command, ...args].join(' ')); return { code: 0, stdout: answer, stderr: '' } } })
  const rows = await refreshUsage({ cwd: '/project', env: {} }, { runtime: async () => runtime, catalog: async () => ({ tools: [tool('agy', [account('default'), account('team'), account('out', false)])] }), read: { report } })
  assert.deepEqual(rows.map(row => [row.label, row.state, row.usage, row.usageResetAt]), [['default', 'read', 40, reset], ['team', 'read', 40, reset], ['out', 'signed-out', null, null]])
  assert.deepEqual(calls.sort(), ['agy --gemini_dir=/profile/team usage --output-format json', 'agy usage --output-format json'])
  const text = await readFile(limitsFile(runtime), 'utf8'), { at, ...kept } = JSON.parse(text).usage['agy/team']
  assert.ok(Number.isFinite(Date.parse(at)))
  assert.deepEqual(kept, { percent: 40, resetAt: reset, windows: [{ spanMs: week, percent: 40, resetAt: reset }],
    groups: [{ id: '3p', families: ['haiku', 'sonnet', 'opus', 'fable', 'gpt'], percent: 0, resetAt: null, windows: [{ spanMs: week, percent: 0, resetAt: null }] }] })
  assert.doesNotMatch(text, /example\.test|plan|acct-1/)
})

test('with an age limit only an account without a current figure of that age is asked, and each row carries its groups of models', async () => {
  const maxAgeMs = 600_000, seen = (age, extra = {}) => ({ percent: 12, resetAt: RESET, at: new Date(NOW - age).toISOString(), ...extra })
  const catalog = { tools: [tool('claude', [account('default'), account('edge'), account('old'), account('past'), account('new')]), tool('agy', [account('default')])] }
  const group = { id: '3p', families: ['opus'], percent: 70, resetAt: RESET, windows: [] }
  const limits = { schemaVersion: 1, entries: [], usage: { 'claude/default': seen(60_000), 'claude/edge': seen(maxAgeMs), 'claude/old': seen(maxAgeMs + 1),
    'claude/past': seen(60_000, { resetAt: new Date(NOW - 1000).toISOString() }), 'agy/default': seen(60_000, { groups: [group, { ...group, resetAt: AT }] }) } }
  const read = async (extra) => {
    const asked = [], rows = await readAllUsage({ catalog, limits, ...extra, deps: { now: () => NOW, asks: () => true, report: async (name, label) => { asked.push(`${name}/${label}`); return null } } })
    return { asked: asked.sort(), rows }
  }
  const { asked, rows } = await read({ maxAgeMs })
  assert.deepEqual(asked, ['claude/new', 'claude/old', 'claude/past'])
  assert.deepEqual(rows.map(row => [row.label, row.state, row.usage]), [['default', 'fresh', 12], ['edge', 'fresh', 12], ['old', 'failed', 12], ['past', 'failed', null], ['new', 'failed', null], ['default', 'fresh', 12]])
  // A group past its reset no longer counts. An account without groups has no such field.
  assert.deepEqual(rows.at(-1).groups, [{ id: '3p', families: ['opus'], usage: 70, usageAt: seen(60_000).at, usageResetAt: RESET }])
  assert.equal('groups' in rows[0], false)
  assert.equal((await read({})).asked.length, 6)
})

test('the session read is empty, and where a tool has one it never runs for an account at a limit or excluded by agents', async () => {
  assert.deepEqual(SESSION_READS, {})
  const catalog = { tools: [tool('agy', [account('default'), account('spent'), account('kept'), account('out', false)])] }
  const limits = { schemaVersion: 1, entries: [{ tool: 'agy', account: 'spent', reason: 'usage-limit', resetAt: RESET }], usage: {} }
  const ran = []
  const sessions = { agy: async (name, label) => { ran.push(`${name}/${label}`); return { percent: 5, resetAt: RESET } } }
  const read = (table) => readAllUsage({ catalog, limits, policy: { excludedAccounts: ['agy/kept'] }, deps: { now: () => NOW, asks: () => false, sessions: table,
    report: async () => assert.fail('agy has no command') } })
  assert.deepEqual((await read(sessions)).map(row => [row.label, row.state, row.usage]), [['default', 'read', 5], ['spent', 'at-limit', null], ['kept', 'excluded', null], ['out', 'signed-out', null]])
  assert.deepEqual(ran, ['agy/default'])
  // With the table empty no session runs.
  assert.deepEqual((await read(SESSION_READS)).map(row => row.state), ['none', 'none', 'none', 'signed-out'])
  assert.deepEqual(ran, ['agy/default'])
})

test('the first routing of a local day starts one detached read without waiting, a second starts none, and none where the always-on server runs', async t => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-usage-read-'))
  t.after(() => rm(runtime, { recursive: true, force: true }))
  const spawned = []
  const spawner = (command, args, options) => { const child = { unrefd: false, on() { return child }, unref() { child.unrefd = true } }; spawned.push({ command, args, options, child }); return child }
  const route = async (now, deps = {}) => startDailyRead({ runtime, store: await readLimits(runtime), now, cwd: runtime, env: {} }, { served: async () => false, spawner, ...deps })
  // What a session recorded before stays through the day mark and after it.
  await recordUsage(runtime, { tool: 'claude', percent: 30, resetAt: RESET, at: AT })
  assert.equal(await route(NOW, { served: async () => true }), false)
  assert.equal(spawned.length, 0)
  assert.equal((await readLimits(runtime)).readDay, undefined)
  assert.equal(await route(NOW), true)
  assert.equal(spawned.length, 1)
  const [{ command, args, options, child }] = spawned
  assert.equal(command, process.execPath)
  assert.deepEqual(args.slice(1), ['accounts', 'refresh'])
  assert.match(args[0], /bin[\\/]gusta\.mjs$/)
  assert.deepEqual([options.detached, options.stdio, child.unrefd], [true, 'ignore', true])
  assert.equal((await readLimits(runtime)).readDay, localDay(NOW))
  assert.equal(await route(NOW + 60_000), false)
  // A session that read the record before the mark was written starts none either.
  assert.equal(await startDailyRead({ runtime, store: { entries: [] }, now: NOW, env: {} }, { served: async () => false, spawner }), false)
  assert.equal(spawned.length, 1)
  // The mark outlives the writes of sessions, and the next local day starts one read again.
  await recordUsage(runtime, { tool: 'claude', percent: 31, resetAt: RESET, at: new Date(NOW + 1000).toISOString() })
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'codex', resetAt: RESET }, { now: NOW })
  const kept = JSON.parse(await readFile(limitsFile(runtime), 'utf8'))
  assert.deepEqual([kept.readDay, kept.usage['claude/default'].percent, kept.entries.length], [localDay(NOW), 31, 1])
  assert.equal(await route(NOW + 86_400_000), true)
  assert.equal(spawned.length, 2)
  // A failing spawner or store never reaches the routing that asked.
  assert.equal(await route(NOW + 2 * 86_400_000, { spawner() { throw new Error('no process') } }), false)
  assert.equal(await startDailyRead({ runtime: null, now: NOW }, { spawner }), false)
})

const figure = (extra = {}) => ({ tool: 'claude', account: 'spare', percent: 22, resetAt: RESET, at: AT, windows: [{ spanMs: 7 * 86_400_000, percent: 22, resetAt: RESET }], ...extra })

test('shareUsage writes figures into the record of the checkout it is given, and nothing outside Git', async (t) => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-share-'))
  t.after(() => rm(runtime, { recursive: true, force: true }))
  const asked = []
  const shared = await shareUsage({ cwd: '/project' }, [figure({ plan: 'max' })], { runtime: async (cwd) => { asked.push(cwd); return runtime } })
  assert.deepEqual([asked, shared], [['/project'], { runtime, written: [figure()] }])
  assert.deepEqual((await readLimits(runtime)).usage['claude/spare'], (({ tool, account, ...seen }) => seen)(figure()))
  const writes = []
  const fs = { readFile: async () => { throw new Error('ENOENT') }, writeFile: async (file) => { writes.push(file) }, rename: async () => {}, mkdir: async () => {}, rm: async () => {} }
  assert.equal((await shareUsage({ cwd: '/project' }, [figure()], { runtime: async () => runtime, fs })).written.length, 1)
  assert.equal(writes.length, 1)
  assert.deepEqual(await shareUsage({ cwd: '/elsewhere' }, [figure()], { runtime: async () => null, fs }), { runtime: null, written: [] })
  assert.equal(writes.length, 1)
})

test('gusta accounts record: invalid input and a folder outside Git fail with one line and write nothing', async () => {
  const shared = [], output = []
  const cli = (text, runtime = '/runtime') => accountsCLI(['record'], { write: (line) => output.push(line), input: async () => text,
    share: async (at, figures) => { if (!runtime) return { runtime: null, written: [] }; shared.push(figures); return { runtime, written: figures } } })
  for (const text of ['', 'not json', '[]', '{}', '{"figures":{}}', JSON.stringify({ figures: [figure(), { tool: 'claude', percent: 'many', at: AT }] }),
    JSON.stringify({ figures: [figure({ account: 'a/b' })] }), JSON.stringify({ figures: [null] }), ' '.repeat(RECORD_INPUT_MAX + 1)]) {
    await assert.rejects(cli(text), (error) => error.name === 'SkillPackageError' && /^gusta accounts record: /.test(error.message) && !error.message.includes('\n'))
  }
  await assert.rejects(cli(JSON.stringify({ figures: [figure()] }), null), /not inside a Git folder, nothing written/)
  await assert.rejects(accountsCLI(['record', 'extra'], { input: async () => '{"figures":[]}' }), /^SkillPackageError: Usage: (?!.*record)/)
  assert.deepEqual([shared, output], [[], []])
  await cli(JSON.stringify({ figures: [figure(), figure({ account: 'team' })] }))
  assert.deepEqual([shared.length, output], [1, ['{"ok":true,"written":2}\n']])
})

test('gusta accounts record as a process: standard input reaches the record of the clone of its working directory', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-record-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)), repo = path.join(root, 'repo')
  await new Promise((resolve, reject) => execFile('git', ['init', '-q', repo], (error) => error ? reject(error) : resolve()))
  const run = (cwd, text) => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'accounts', 'record'], { cwd, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, XDG_CONFIG_HOME: path.join(root, 'config'), XDG_STATE_HOME: path.join(root, 'state'), GIT_CEILING_DIRECTORIES: root } })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => resolve({ code, out, err }))
    child.stdin.end(text)
  })
  const file = limitsFile(path.join(repo, '.git', 'gusta', 'v1'))
  const bad = await run(repo, '{"figures":[{"tool":"claude"}]}')
  assert.notEqual(bad.code, 0)
  assert.deepEqual([bad.out, bad.err.trim().split('\n').length], ['', 1])
  await assert.rejects(stat(file))
  const outside = await run(root, JSON.stringify({ figures: [figure()] }))
  assert.notEqual(outside.code, 0)
  assert.deepEqual([outside.out, outside.err.trim().split('\n').length], ['', 1])
  assert.match(outside.err, /not inside a Git folder/)
  const good = await run(repo, JSON.stringify({ figures: [figure({ plan: 'max' })] }))
  assert.deepEqual([good.code, good.out, good.err], [0, '{"ok":true,"written":1}\n', ''])
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).usage['claude/spare'], (({ tool, account, ...seen }) => seen)(figure()))
})
