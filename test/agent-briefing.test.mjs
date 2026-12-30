import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { agentBriefing, BRIEFING_AGE_MS, BRIEFING_LENGTH, briefingCLI, briefingText } from '../src/agent-briefing.mjs'
import { accountUsageReport, agentCatalog, SIGNED_OUT_FOR_PROJECTS } from '../src/agent-catalog.mjs'
import { parseModels, resolvePolicy } from '../src/agent-policy.mjs'
import { routeAgent } from '../src/agent-route.mjs'
import { readStrengths, strengthsFile } from '../src/agent-strengths.mjs'
import { strengthsCLI } from '../src/agent-strengths-cli.mjs'
import { SHIPPED_STRENGTHS as shipped } from '../src/agent-strengths-table.mjs'
import { serverFile } from '../src/web-contract.mjs'
import { savePrivate } from '../src/project-registry.mjs'
import { limitsFile, readLimits, recordLimit, recordUsages, resetLabel } from '../src/provider-limits.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { readRenewal, RENEW_EVERY_MS, renewStrengths, RETRY_AFTER_MS, startRenewal } from '../src/strengths-renew.mjs'
import { refreshUsage, SESSION_READS } from '../src/usage-read.mjs'

// Far ahead: the reader of a tool's answer drops a window whose reset has passed by the real clock.
const NOW = Date.parse('2099-03-04T10:00:00.000Z'), iso = (ms) => new Date(NOW + ms).toISOString()
const MINUTE = 60_000, HOUR = 60 * MINUTE, RESET = iso(3 * HOUR), LATER = iso(50 * HOUR)
const label = (time) => resetLabel(time, NOW)
const MODELS = {
  claude: ['haiku', 'sonnet', 'opus', 'fable'],
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna'],
  agy: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-pro-orchestrator', 'claude-opus-5-6', 'claude-sonnet-5-6'],
}
const account = (name = 'default', loggedIn = true) => ({ label: name, loggedIn })
const tool = (name, accounts = [account()], extra = {}) => ({ tool: name, installed: true, status: 'ok', accounts, models: MODELS[name].map((model) => ({ model })), ...extra })
const missing = (name) => tool(name, [account('default', false)], { installed: false, status: 'not-installed', models: [] })
const row = (name, account, usage, extra = {}) => ({ tool: name, label: account, state: 'fresh', usage, usageAt: iso(-MINUTE), usageResetAt: RESET, ...extra })
const brief = ({ agents = 'claude,codex,agy', policy = resolvePolicy({ agents }), tools = [tool('claude'), tool('codex'), tool('agy')], rows = [], entries = [], record = {}, table = shipped,
  cwd = '/project', env = {} } = {}, renewal = { served: () => true }) =>
  agentBriefing({ cwd, env }, { now: () => NOW, catalog: async () => ({ policy, tools }), usage: async () => rows, limits: async () => ({ entries, usage: record }), table: async () => table, minPace: async () => 7, ...renewal })
const NO_PACE = 'no pace, counts as 14.3% a day'
const lineOf = (text, start) => text.split('\n').find((line) => line.startsWith(`- ${start}`))

test('the briefing holds the policy, each allowed account with its figure, and each listed model with its dated entry or none', async () => {
  const text = 'Use claude first. Screens go to codex.', policy = { text, tools: ['codex', 'claude'], switchAt: 90, source: 'route', excludedAccounts: ['claude/spare'] }
  const opus = shipped.entries.find((entry) => entry.family === 'opus'), older = { ...opus, date: '2026-01-02' }
  const superseded = { model: 'gpt-5.6-luna', superseded: 'gpt-6-luna' }, codex = tool('codex')
  const data = await brief({ policy, tools: [tool('claude', [account(), account('spare')]), { ...codex, models: [...codex.models, superseded] }, tool('agy')],
    rows: [row('claude', 'default', 40, { usageResetAt: LATER }), row('codex', 'default', null, { usageAt: undefined, usageResetAt: null, usageReason: 'no-report-yet', state: 'failed' })],
    table: { ...shipped, entries: shipped.entries.map((entry) => entry === opus ? older : entry) } })
  // The policy's order. A tool or an account outside it is not listed.
  assert.deepEqual(data.accounts.map((entry) => [entry.tool, entry.account, entry.usage, entry.usageResetAt, entry.blocked]), [['codex', 'default', null, null, null], ['claude', 'default', 40, LATER, null]])
  assert.deepEqual(data.models.map((entry) => `${entry.tool}/${entry.model}`), [...MODELS.codex.map((model) => `codex/${model}`), ...MODELS.claude.map((model) => `claude/${model}`)])
  assert.deepEqual(data.models.find((entry) => entry.model === 'opus').strength, older)
  assert.equal(data.models.find((entry) => entry.model === 'gpt-6.2-astra').strength, null)
  assert.deepEqual([data.policy.text, data.modelRequests, data.strengths], [text, 0, { date: shipped.date, sources: shipped.sources }])

  const shown = briefingText(data)
  assert.ok(shown.includes(`\n## Policy of the owner (setting \`agents\`, quoted)\n> ${text}\n`))
  assert.ok(shown.includes('\nThe score chooses among the allowed tools codex, claude. Others go first once 90% is used; the order of the policy breaks a tie. Excluded: claude/spare.\n'))
  assert.equal(lineOf(shown, 'claude/default'), `- claude/default: 40% used, resets ${label(LATER)}, read ${label(iso(-MINUTE))}. ${NO_PACE}`)
  assert.equal(lineOf(shown, 'codex/default'), `- codex/default: usage unknown, read failed. ${NO_PACE}`)
  assert.equal(lineOf(shown, 'claude/opus'), `- claude/opus — good: ${opus.good}; weak: ${opus.weak}; fits: ${opus.fits} (entry of 2026-01-02)`)
  assert.equal(lineOf(shown, 'codex/gpt-6.2-astra'), '- codex/gpt-6.2-astra — no entry in the table')
  assert.equal(shown.split(shipped.date).length, 2)
  assert.doesNotMatch(shown, /agy\/|gpt-5\.6-luna/)
})

test('what cannot run now names its reason and when it is back, and models with a window of their own have their own line', async () => {
  const policy = { text: 'any', tools: ['claude', 'codex', 'agy'], switchAt: 90, source: 'route' }
  const limit = (name, account, extra = {}) => ({ tool: name, account, reason: 'usage-limit', resetAt: RESET, source: 'reported', ...extra })
  const group = { id: '3p', families: ['haiku', 'sonnet', 'opus', 'fable'], usage: 20, usageAt: iso(-MINUTE), usageResetAt: LATER }
  const data = await brief({ policy, tools: [tool('claude', ['default', 'team', 'guess', 'full'].map((name) => account(name))), tool('codex', [account('default', false)]), tool('agy')],
    rows: [row('claude', 'default', 95), row('claude', 'team', 30), row('claude', 'guess', 50), row('claude', 'full', 100), row('codex', 'default', null, { state: 'signed-out', usageAt: undefined }), row('agy', 'default', 100, { groups: [group] })],
    entries: [limit('claude', 'team', { family: 'opus', resetAt: LATER }), limit('claude', 'guess', { reason: 'rate-limit', source: 'estimated' }), limit('claude', 'full', { resetAt: LATER }), limit('claude', 'default', { resetAt: iso(-1) })] })
  assert.deepEqual(data.accounts.map((entry) => [entry.account, entry.blocked, entry.groups.map(({ families, blocked }) => [families, blocked])]), [
    ['default', null, []], ['team', null, [[['opus'], { reason: 'usage-limit', backAt: LATER }]]],
    ['guess', { reason: 'rate-limit', backAt: RESET, estimated: true }, []], ['full', { reason: 'usage-limit', backAt: LATER }, []],
    ['default', { reason: 'not-logged-in', backAt: null }, []], ['default', { reason: 'usage-limit', backAt: RESET }, [[group.families, null]]]])
  assert.deepEqual(data.accounts.map(({ behind }) => behind), [{ reason: 'over-switch', backAt: RESET, othersFirst: true }, null, null, null, null, null])
  const shown = briefingText(data), read = label(iso(-MINUTE))
  for (const [start, line] of [['claude/default', `after the others: past the switch at 90% until ${label(RESET)}. 95% used, resets ${label(RESET)}, read ${read}. ${NO_PACE}`],
    ['claude/team, only its opus models', `not now: at its usage limit, back ${label(LATER)}`], ['claude/guess', `not now: at its rate limit, back about ${label(RESET)}. 50% used, resets ${label(RESET)}, read ${read}. ${NO_PACE}`],
    ['codex/default', 'not now: not signed in'], ['agy/default, only its haiku, sonnet, opus, fable models', `20% used, resets ${label(LATER)}, read ${read}. ${NO_PACE}`]]) assert.equal(lineOf(shown, start), `- ${start}: ${line}`)

  // A limit of a group holds that group and not the account.
  const held = await brief({ rows: [row('agy', 'default', 10, { groups: [group] })], entries: [{ ...limit('agy', 'default'), families: group.families }] })
  assert.deepEqual(held.accounts.at(-1).groups.map(({ blocked }) => blocked), [{ reason: 'usage-limit', backAt: RESET }])
  assert.equal(held.accounts.at(-1).blocked, null)

  // The figures of an account that this user cannot read are those the server wrote into the record, its groups included.
  const written = { percent: 42, resetAt: RESET, at: iso(-3 * HOUR), groups: [{ id: '3p', families: group.families, percent: 78, resetAt: LATER, windows: [] }] }
  const closed = await brief({ record: { 'agy/default': written }, tools: [missing('claude'), tool('codex', [account()], { status: 'unknown', models: [] }), tool('agy', [account('default', false)], { installed: false, status: SIGNED_OUT_FOR_PROJECTS, models: [] })] })
  assert.deepEqual([closed.accounts.map(({ blocked }) => blocked?.reason), closed.unread], [['not-installed', undefined, SIGNED_OUT_FOR_PROJECTS], ['codex']])
  const words = briefingText(closed)
  assert.equal(lineOf(words, 'claude/default'), '- claude/default: not now: not installed')
  assert.match(lineOf(words, 'agy/default'), /not signed in for project sessions: .*accounts view/)
  for (const [start, percent, reset] of [['agy/default:', 42, RESET], ['agy/default, only its', 78, LATER]]) assert.ok(lineOf(words, start).endsWith(`. ${percent}% used, resets ${label(reset)}, read ${label(iso(-3 * HOUR))} (3 h ago)`), start)
  assert.equal(lineOf(words, 'codex — '), '- codex — its models could not be read')
})

test('an account past the switch is behind the others, and still can run when none of them is under it, as the router has it', async () => {
  const policy = resolvePolicy({}), out = (name) => tool(name, [account('default', false)])
  const check = async (tools, rows) => {
    const usage = Object.fromEntries(rows.map((entry) => [`${entry.tool}/${entry.label}`, entry.usage]))
    return { data: await brief({ policy, tools, rows }), chosen: routeAgent({ policy, usage, catalog: { tools, options: [] }, models: parseModels('claude:own,codex:own,agy:own') }).chosen.tool }
  }
  const only = await check([tool('claude'), out('codex'), out('agy')], [row('claude', 'default', 95)])
  assert.equal(only.chosen, 'claude')
  assert.deepEqual([only.data.accounts[0].blocked, only.data.accounts[0].behind], [null, { reason: 'over-switch', backAt: RESET, othersFirst: false }])
  assert.match(lineOf(briefingText(only.data), 'claude/default'), /: can run: past the switch at 90% until \S.*, but no other is under it\. 95% used/)
  // An account at its limit is no other choice, and one under the switch is.
  const full = await check([tool('claude'), tool('codex'), out('agy')], [row('claude', 'default', 95), row('codex', 'default', 100)])
  assert.deepEqual([full.data.accounts[0].behind.othersFirst, full.data.accounts[1].blocked.reason, full.data.accounts[1].behind], [false, 'usage-limit', null])
  const other = await check([tool('claude'), tool('codex'), out('agy')], [row('claude', 'default', 95), row('codex', 'default', 40)])
  assert.deepEqual([other.chosen, other.data.accounts[0].behind.othersFirst, other.data.accounts[1].behind], ['codex', true, null])
  assert.doesNotMatch(briefingText(other.data), /not now: past|can run/)
})

// A stored figure with a window of a week, and one of five hours when given.
const stored = (percent, left, fiveHour = null) => ({ percent, resetAt: iso(left), at: iso(-MINUTE), windows: [{ spanMs: 168 * HOUR, percent, resetAt: iso(left) },
  ...(fiveHour === null ? [] : [{ spanMs: 5 * HOUR, percent: fiveHour, resetAt: RESET }])] })
// Every kind ranks the same, but the ones given.
const ranked = (own) => {
  const scores = { 'fable@5.1': 70, 'astra@6.3': 100, 'sonnet@5.6': 80, 'terra@6.1': 90 }
  return { ...shipped, ranking: { date: '2099-01-01', scores: Object.fromEntries(Object.keys(shipped.ranking.scores).map((kind) => [kind, own[kind] ?? scores])) } }
}
const KINDS = ['orchestrate', 'plan', 'write', 'code', 'screen', 'review', 'search']

test('each account shows the usage left a day and why it drops out, and each kind the models in the order of their score', async () => {
  const names = ['claude', 'codex', 'agy'], tools = [tool('claude', [account(), account('spare')]), tool('codex'), tool('agy')]
  const record = { 'claude/default': stored(40, 50 * HOUR), 'claude/spare': stored(98, 100 * HOUR, 92), 'codex/default': stored(30, 168 * HOUR) }
  const data = await brief({ tools, record, table: ranked({ plan: { 'terra@6.1': 90 }, write: { 'sonnet@5.6': 80, 'terra@6.1': 90, 'opus@5.6': 95, 'sol@6.2': 95 } }) }), text = briefingText(data)

  assert.deepEqual(data.accounts.map(({ tool: name, account: label, pace, drops }) => [name, label, pace === null ? null : Math.round(pace * 10) / 10, drops]), [
    ['claude', 'default', 28.8, []], ['claude', 'spare', 0.5, ['low-pace', 'five-hour-full', 'nearly-empty']], ['codex', 'default', 10, []], ['agy', 'default', null, []]])
  assert.match(lineOf(text, 'claude/default'), /\. 28\.8% left a day$/)
  assert.match(lineOf(text, 'claude/spare'), /0\.5% left a day\. drops out: under 7% a day, five-hour window 90% used, under 3% of its longest window left$/)
  assert.match(lineOf(text, 'agy/default'), new RegExp(`${NO_PACE.replace('.', '\\.')}$`))

  // One line per kind in the order of WORK_KINDS. A model without a figure stands last, also with a higher total.
  assert.deepEqual(Object.keys(data.rankings), KINDS)
  assert.deepEqual(text.split('\n').filter((line) => KINDS.some((kind) => line.startsWith(`- ${kind}: `))), [
    '- orchestrate: codex/astra 91.4, claude/fable 80.5, agy/carbon 70.4 (no figure)',
    // Plan and write hold both classes of each tool.
    '- plan: codex/gpt-6.1-terra 82.3, claude/sonnet 103.5 (no figure), claude/opus 103.5 (no figure), agy/claude-sonnet-5-6 90.6 (no figure), agy/gemini-4-neon 90.6 (no figure), codex/gpt-6.2-sol 82.3 (no figure)',
    '- write: claude/opus 109.2, claude/sonnet 92.0, codex/gpt-6.2-sol 86.9, codex/gpt-6.1-terra 82.3, agy/claude-sonnet-5-6 80.5, agy/gemini-4-neon 95.6 (no figure)',
    ...['code', 'screen', 'review', 'search'].map((kind) => `- ${kind}: claude/sonnet 92.0, codex/gpt-6.1-terra 82.3, agy/claude-sonnet-5-6 80.5`)])
  assert.match(text, /\n## Score per kind \(balanced class; plan and write: also one class above; orchestrate: largest\)\nThe highest runs\. Left out: author, conversation tool, preferences\./)
  const [first] = data.rankings.code
  assert.deepEqual([first.tool, first.account, first.model, first.figure, Object.keys(first.parts)], ['claude', 'default', 'sonnet', 80, ['performance', 'room', 'independence', 'keeping', 'preference']])
  assert.equal(data.rankings.orchestrate.at(-1).figure, null)

  // What cannot run is not ranked, and when every account drops out the one with the most left a day runs.
  const held = await brief({ tools, record, table: ranked({}), entries: [{ tool: 'claude', account: 'default', reason: 'usage-limit', resetAt: RESET }] })
  assert.deepEqual(held.rankings.code.map(({ tool: name }) => name), ['codex', 'agy'])
  const spent = await brief({ tools: names.slice(0, 2).map((name) => tool(name)), record: { 'claude/default': stored(98, 100 * HOUR), 'codex/default': stored(90, 100 * HOUR) }, table: ranked({}) })
  assert.match(lineOf(briefingText(spent), 'code:'), /^- code: codex\/gpt-6\.1-terra \S+ \(every account dropped out, so this one runs\)$/)
})

test('a ranking that cannot be read is named in one line and the rest stays', async () => {
  const rows = [row('claude', 'default', 40)], whole = briefingText(await brief({ rows }))
  const data = await brief({ rows, table: { ...shipped, ranking: null } }), text = briefingText(data)
  assert.equal(data.rankings, null)
  const line = '\nThe ranking of the models cannot be read, so every model counts the same in the score.\n'
  const from = whole.indexOf('\n## Score per kind'), to = whole.indexOf('\n## Strengths')
  assert.equal(text, `${whole.slice(0, from)}${line}${whole.slice(to)}`)
})

test('older figures are read again without a model call, a failed read keeps the earlier one, and only the usage record is written', async (t) => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-briefing-'))
  t.after(async () => { delete SESSION_READS.agy; await rm(runtime, { recursive: true, force: true }) })
  SESSION_READS.agy = () => assert.fail('a briefing starts no session')
  const ok = (stdout) => ({ code: 0, stdout, stderr: '' }), old = iso(-BRIEFING_AGE_MS - 1), calls = []
  const answers = {
    'claude --version': ok('9.9.9\n'), 'claude --help': ok("\n  --effort <level>  (low, high)\n  --model <model>  'opus'\n"), 'claude auth status --json': ok('{"loggedIn":true}'),
    'codex --version': ok('1.0.0\n'), 'codex debug models --bundled': ok('{"models":[{"slug":"gpt-6.2-sol","supported_reasoning_levels":["low"]}]}'), 'codex login status': ok('Logged in using ChatGPT\n'),
    'codex app-server': ok(`${JSON.stringify({ id: 2, result: { rateLimits: { primary: { usedPercent: 64, windowDurationMins: 300, resetsAt: Date.parse(RESET) / 1000 } } } })}\n`),
    'agy --version': ok('1.6.4\n'), 'agy models': ok(''), 'agy login --status': ok('') }
  const call = async (command, args) => {
    const line = [command, ...args].join(' ')
    calls.push(line)
    // The tool gives no answer within its time limit.
    return line.startsWith('claude -p /usage ') ? { code: 1, stdout: '', stderr: '', timedOut: true } : answers[line] ?? assert.fail(line)
  }
  const scope = { env: {}, entries: [], place: null, call }
  const run = (at = NOW) => agentBriefing({ cwd: '/project', env: {} }, { now: () => at, limits: () => readLimits(runtime), table: async () => shipped, served: () => true,
    catalog: (options) => agentCatalog(options, { call, accounts: () => [], place: null, agents: 'claude,codex,agy', now: () => at, limits: () => readLimits(runtime) }),
    usage: (options, given) => refreshUsage(options, { ...given, runtime: async () => runtime, read: { ...given.read, asks: (name) => name !== 'agy', report: (name, account) => accountUsageReport(name, account, scope) } }) })
  await recordUsages(runtime, [{ tool: 'claude', percent: 33, resetAt: LATER, at: old }, { tool: 'codex', percent: 10, resetAt: RESET, at: old }])
  const data = await run()
  assert.deepEqual(data.accounts.map((entry) => [entry.tool, entry.state, entry.usage, entry.usageAt]), [['claude', 'failed', 33, old], ['codex', 'read', 64, iso(0)], ['agy', 'none', null, null]])
  assert.equal(lineOf(briefingText(data), 'claude/default'), `- claude/default: 33% used, resets ${label(LATER)}, read failed, earlier figure kept, read ${label(old)} (10 min ago). ${NO_PACE}`)
  // Each command that ran is listed above: `claude -p /usage` is the tool's own command and calls no model.
  assert.deepEqual(calls.filter((line) => !(line in answers)).map((line) => line.split(' ').slice(0, 3).join(' ')), ['claude -p /usage'])
  assert.deepEqual(await readdir(runtime), [path.basename(limitsFile(runtime))])

  // At ten minutes the figure is not read again, and nothing is written.
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'codex', resetAt: RESET }, { now: NOW })
  await recordUsages(runtime, [{ tool: 'claude', percent: 34, resetAt: LATER, at: iso(0) }])
  const before = await readFile(limitsFile(runtime), 'utf8')
  calls.length = 0
  const next = await run(NOW + BRIEFING_AGE_MS)
  assert.deepEqual(next.accounts.map(({ state, blocked }) => [state, blocked?.reason]), [['fresh', undefined], ['fresh', 'usage-limit'], ['none', undefined]])
  assert.ok(!calls.some((line) => /\/usage|app-server/.test(line)))
  assert.equal(await readFile(limitsFile(runtime), 'utf8'), before)
})

// A machine with a check just over a week ago. Every start is supplied by the test.
async function renewalFixture(t) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'gusta-briefing-')), before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = cwd
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
    return rm(cwd, { recursive: true, force: true })
  })
  const env = { XDG_CONFIG_HOME: cwd, XDG_STATE_HOME: cwd }
  await savePrivate(strengthsFile(), { schemaVersion: shipped.schemaVersion, checkedAt: iso(-RENEW_EVERY_MS - 1), digest: 'same', ranking: shipped.ranking })
  return { cwd, env, run: (start, after = 0) => brief({ cwd, env }, { start, now: () => NOW + after }) }
}

test('only the first briefing after a week starts a renewal and it answers while the child is still running', async t => {
  const { run, env } = await renewalFixture(t), starts = []
  const spawner = (_, args, options) => ({ unref: () => starts.push([args.slice(1), options]) })
  const start = t.mock.fn((options, deps) => startRenewal(options, { ...deps, spawner }))
  await run(start, -2)
  assert.equal(start.mock.callCount(), 0)
  assert.deepEqual(await run(start), await brief())
  assert.equal((await readRenewal()).triedAt, iso(0))
  await run(start)
  assert.equal(start.mock.callCount(), 1)
  assert.deepEqual(starts, [[['agents', 'strengths', 'renew'], { env, detached: true, stdio: 'ignore' }]])
})

test('a failed start leaves the answer unchanged and the next try is a day later', async t => {
  const { run } = await renewalFixture(t), expected = await brief()
  assert.deepEqual(await run(async () => { throw new Error('cannot start') }), expected)
  let tries = 0
  const start = (options, deps) => startRenewal(options, { ...deps, spawner() { tries++; throw new Error('cannot spawn') } })
  assert.deepEqual(await run(start), expected)
  await run(start, RETRY_AFTER_MS - 1)
  assert.equal(tries, 1)
  await run(start, RETRY_AFTER_MS)
  assert.equal(tries, 2)
})

test('turning off automatic renewals leaves the manual renew command available', async t => {
  const { cwd, env, run } = await renewalFixture(t)
  await vibeSettings({ global: true, set: ['strengths-renew=false'] })
  let starts = 0, output = ''
  await run(() => starts++)
  assert.equal(starts, 0)
  const renew = () => renewStrengths({ cwd, env }, { now: () => NOW, limitsDirectory: () => null, catalog: () => ({ tools: [] }),
    collect: () => ({ rows: [{}], digest: 'same' }), inspect: () => assert.fail('unchanged rankings need no agent') })
  await strengthsCLI(['renew', '--json'], { renew, output: { write: chunk => { output += chunk } } })
  assert.equal(JSON.parse(output).status, 'same-figures')
  assert.equal((await readRenewal()).checkedAt, iso(0))
})

test('a briefing leaves renewal to the always-on server, both on its machine and in a session it started', async t => {
  const { env, run } = await renewalFixture(t)
  let starts = 0
  const start = () => starts++
  env.GUSTA_HYPER = '1'
  await run(start)
  delete env.GUSTA_HYPER
  await savePrivate(serverFile(env), {})
  await run(start)
  assert.equal(starts, 0)
})

// A renewed table as the machine's file gives it: a valid entry per item, dated after the shipped one.
const renewed = async (entries, lengths) => {
  const text = (length) => 'some plain words '.repeat(10).slice(0, length - 1) + '.', [good, weak, fits] = lengths.map(text), date = '2027-01-04'
  const table = await readStrengths({ read: () => JSON.stringify({ schemaVersion: 1, date, entries: entries.map(({ family, version }) => ({ family, version, date, good, weak, fits, figures: shipped.entries[0].figures })) }) })
  assert.equal(table.date, date)
  return table
}

test('a renewed table with longer texts still gives at most 6,000 characters, with every model and the credit', async () => {
  const rows = Object.keys(MODELS).map((name) => row(name, 'default', 40))
  const long = briefingText(await brief({ rows, table: await renewed(shipped.entries, [70, 75, 74]) }))
  assert.ok(long.length <= BRIEFING_LENGTH, `${long.length} characters`)
  // Two tools list the same model: its texts stand once, and nothing is cut.
  assert.equal(lineOf(long, 'agy/claude-opus-5-6'), '- agy/claude-opus-5-6 — as claude/opus')
  assert.doesNotMatch(long, /…/)

  // The most a valid table can hold: an entry of full length for every listed model.
  const every = [...shipped.entries, ...[['astra', '6.2'], ['astra', '6'], ['sol', '6.1'], ['sol', '6']].map(([family, version]) => ({ family, version }))]
  const data = await brief({ agents: 'Prefer the tool that has the most left. '.repeat(20).slice(0, 599) + '.', rows, table: await renewed(every, [160, 160, 160]) }), text = briefingText(data)
  assert.ok(text.length <= BRIEFING_LENGTH && text.length > BRIEFING_LENGTH - 800, `${text.length} characters`)
  for (const { tool: name, model, strength } of data.models) {
    const line = lineOf(text, `${name}/${model} — `)
    if (strength && !line.includes(' — as ')) assert.match(line, /good: some .*…; weak: some .*…; fits: some .*…$/)
    if (strength) assert.equal(strength.good.length, 160)
  }
  assert.match(text, /are cut\. The whole ones: gusta agents strengths\n/)
  for (const { name, credit, url } of shipped.sources) for (const part of [name, credit, url]) assert.ok(text.includes(part), part)
})

test('with all models of the three tools the text stays within 6,000 characters and ends with how to choose and the credit', async () => {
  const agents = 'Prefer the tool that has the most left. '.repeat(20).slice(0, 599) + '.', names = ['default', 'team']
  const tools = ['claude', 'codex', 'agy'].map((name) => tool(name, names.map((label) => account(label))))
  const rows = tools.flatMap(({ tool: name }) => names.map((label) => row(name, label, 100, { usageAt: iso(-5 * HOUR), usageResetAt: LATER, state: 'failed', groups: [{ families: ['haiku', 'sonnet', 'opus', 'fable'], usage: 100, usageAt: iso(-5 * HOUR), usageResetAt: LATER }] })))
  const data = await brief({ agents, tools, rows }), text = briefingText(data)
  assert.ok(text.length <= 6000, `${text.length} characters`)
  // The advice is cut to fit, never a line of the scores.
  assert.match(text, /are cut\. The whole ones: gusta agents strengths\n/)
  const scores = text.split('\n').filter((line) => KINDS.some((kind) => line.startsWith(`- ${kind}: `)))
  assert.equal(scores.length, KINDS.length)
  for (const line of scores) assert.doesNotMatch(line, /…/)
  assert.equal(data.models.length, Object.values(MODELS).flat().length)
  assert.match(text, /\(5 h ago\)/)
  assert.match(text, /No interpretation of this text is saved/)
  const end = text.slice(text.indexOf('\n## How to choose'))
  assert.match(end, /--prefer <tool>\[\/<model>\]\[@<effort>\]/)
  assert.match(end, /strengths are advice\. A wish of the owner in the policy stands over them/)
  for (const source of shipped.sources) for (const part of [source.name, source.credit, source.url, source.license, source.licenseUrl].filter(Boolean)) assert.ok(end.includes(part), part)

  const print = async (...args) => { let shown = ''; await briefingCLI(args, { briefing: async () => data, output: { write: (chunk) => { shown += chunk } } }); return shown }
  assert.deepEqual(JSON.parse(await print('--json')), data)
  assert.equal(await print(), `${text}\n`)
  await assert.rejects(print('--model', 'x'), /gusta agents brief \[--json\]/)
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  assert.match((await promisify(execFile)(process.execPath, [cli, 'agents', 'brief', '--help'])).stdout, /^gusta agents brief \[--json\]/)
})
