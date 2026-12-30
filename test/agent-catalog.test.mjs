import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { accountIdentity, accountLines, accountSignIn, NOT_INSTALLED, accountUsageReport, asksUsage, agentCatalog, buildCatalog, projectSignInLine, parseClaudeHelp, parseCodexModels, parseCodexLogin, parseClaudeAuth, capability, costOrder, TIERS, CONVERSATION, FITS, fitModels, PERMISSION, sandboxHint, modelName, modelNames, modelMemory } from '../src/agent-catalog.mjs'
import { formatRoute } from '../src/agent-policy.mjs'
import { routeAgent } from '../src/agent-route.mjs'
import { translator } from '../src/ui-language.mjs'
import { limitStore, resetLabel, USAGE_TTL_MS } from '../src/provider-limits.mjs'

const CLAUDE_HELP = `Usage: claude [options] [command] [prompt]

Options:
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --fallback-model <model>              Enable automatic fallback
  --model <model>                       Model for the current session. Provide
                                        an alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name.
  -n, --name <name>                     Set a display name
`
const level = (effort) => ({ effort, description: `${effort} reasoning` })
const CODEX_MODELS = JSON.stringify({ models: [
  { slug: 'gpt-x-astra', visibility: 'list', priority: 2, context_window: 272000, supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(level), upgrade: null },
  { slug: 'gpt-x.1-sol', visibility: 'list', priority: 1, context_window: 272000, supported_reasoning_levels: ['low', 'medium', 'high'].map(level), upgrade: null },
  { slug: 'gpt-x-sol', visibility: 'list', priority: 3, context_window: 128000, supported_reasoning_levels: ['low', 'medium', 'high'].map(level), upgrade: null },
  { slug: 'gpt-w-sol', visibility: 'list', priority: 5, context_window: 64000, supported_reasoning_levels: ['low'].map(level), upgrade: { model: 'gpt-x-sol' } },
  { slug: 'gpt-x-luna', visibility: 'list', priority: 4, context_window: 500000, supported_reasoning_levels: ['low', 'minimal'].map(level), upgrade: null },
  { slug: 'mystery-1', visibility: 'list', priority: 9, context_window: 100000, supported_reasoning_levels: ['low'].map(level), upgrade: null },
  { slug: 'gpt-x-cyber', visibility: 'hide', priority: 11, context_window: 1000, supported_reasoning_levels: ['low'].map(level), upgrade: null },
] })

// A fake CLI: answers keyed by the command line, ENOENT for anything not listed.
function fakeCall(answers) {
  const calls = []
  const call = async (command, args) => {
    const line = [command, ...args].join(' ')
    calls.push(line)
    if (!Object.hasOwn(answers, command)) return { missing: true, code: null, stdout: '', stderr: '' }
    const answer = answers[command][args.join(' ')]
    return answer ?? { code: 1, stdout: '', stderr: 'unknown command' }
  }
  return Object.assign(call, { calls })
}
const ok = (stdout, stderr = '') => ({ code: 0, stdout, stderr })
const BOTH = {
  claude: { '--version': ok('9.9.9 (Claude Code)\n'), '--help': ok(CLAUDE_HELP), 'auth status --json': ok(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.com', orgName: 'secret org' })) },
  codex: { '--version': ok('codex-cli 1.0.0\n'), 'debug models --bundled': ok(CODEX_MODELS), 'login status': { code: 1, stdout: '', stderr: 'Not logged in\n' } },
}

test('파서: claude --help의 에포트·별칭, codex 카탈로그의 표시 모델·에포트·context·대체, 로그인은 추측하지 않는다', () => {
  assert.deepEqual(parseClaudeHelp(CLAUDE_HELP), { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], aliases: ['fable', 'opus', 'sonnet'] })
  assert.deepEqual(parseClaudeHelp('Usage: claude\n'), { efforts: [], aliases: [] })
  const models = parseCodexModels(CODEX_MODELS)
  assert.deepEqual(models.map((entry) => entry.model), ['gpt-x-astra', 'gpt-x.1-sol', 'gpt-x-sol', 'gpt-w-sol', 'gpt-x-luna', 'mystery-1'])
  assert.deepEqual(models.find((entry) => entry.model === 'gpt-w-sol'), { model: 'gpt-w-sol', efforts: ['low'], context: 64000, priority: 5, superseded: 'gpt-x-sol' })
  assert.throws(() => parseCodexModels('{"nothing":1}'))
  assert.deepEqual(parseCodexLogin(ok('Logged in using ChatGPT\n')), { loggedIn: true, auth: 'ChatGPT' })
  assert.deepEqual(parseCodexLogin({ code: 1, stdout: '', stderr: 'Not logged in' }), { loggedIn: false })
  assert.deepEqual(parseCodexLogin({ code: 2, stdout: '', stderr: 'config error' }), { loggedIn: null })
  // only the login fact and its method leave the probe — never account details
  assert.deepEqual(parseClaudeAuth(BOTH.claude['auth status --json']), { loggedIn: true, auth: 'claude.ai' })
  assert.deepEqual(parseClaudeAuth(ok('not json')), { loggedIn: null })
})

test('점수·비용: 계열 순위와 에포트 순위를 한 척도로, 비용은 계열 먼저 — 표가 두 도구를 같은 위치로 맞춘다', () => {
  assert.deepEqual(Object.values(TIERS.claude), [1, 2, 3, 4]); assert.deepEqual(Object.values(TIERS.codex), [1, 2, 3, 4])
  assert.deepEqual([capability(1, 'low'), capability(2, 'xhigh'), capability(3, 'low'), capability(4, 'max'), capability(4, 'ultra')], [1, 7, 7, 14, 15])
  assert.ok(costOrder(2, 'max') < costOrder(3, 'low'))
  assert.ok(costOrder(3, 'low') < costOrder(3, 'medium'))
})

test('카탈로그: 설치·버전·로그인·모델, 대체된 모델과 숨긴 모델은 제안하지 않고, 칸마다 알려진 모델·카탈로그 우선순위 하나', async () => {
  const call = fakeCall(BOTH)
  const result = await agentCatalog({}, { call, agents: 'codex,claude', limits: async () => null })
  assert.deepEqual([result.schemaVersion, result.modelRequests, result.agents, result.policy], [1, 0, ['codex', 'claude'], { text: 'codex,claude', tools: ['codex', 'claude'], switchAt: null, source: 'list' }])
  const [claude, codex] = result.tools
  assert.deepEqual({ ...claude, models: claude.models.map((entry) => [entry.model, entry.tier, entry.known, entry.inHelp]) }, {
    tool: 'claude', installed: true, version: '9.9.9 (Claude Code)', loggedIn: true, auth: 'claude.ai', allowed: true, status: 'ok', usage: null, usageReason: 'no-report-yet', accounts: [{ label: 'default', loggedIn: true, usageResetAt: null, usage: null, usageReason: 'no-report-yet' }],
    models: [['haiku', 1, true, false], ['sonnet', 2, true, true], ['opus', 3, true, true], ['fable', 4, true, true]] })
  assert.ok(claude.models.every((entry) => entry.context === null && entry.efforts.length === 5))
  assert.deepEqual([codex.loggedIn, codex.version, codex.allowed, codex.models.length], [false, 'codex-cli 1.0.0', true, 6])
  assert.doesNotMatch(JSON.stringify(result), /someone@example\.com|secret org/)
  const codexOptions = result.options.filter((option) => option.tool === 'codex').map((option) => `${option.model}@${option.effort}`)
  // gpt-x.1-sol wins the sol slots over gpt-x-sol (priority 1 < 3); gpt-w-sol is superseded; luna's
  // unknown 'minimal' effort is listed on the model but never offered; the hidden model is absent.
  assert.deepEqual(codexOptions.filter((option) => /sol/.test(option)), ['gpt-x.1-sol@low', 'gpt-x.1-sol@medium', 'gpt-x.1-sol@high'])
  assert.deepEqual(codexOptions.filter((option) => /luna|mystery/.test(option)), ['gpt-x-luna@low'])
  assert.deepEqual(codex.models.find((entry) => entry.model === 'mystery-1').known, false)
  assert.ok(!codexOptions.some((option) => /cyber|gpt-w-sol/.test(option)))
  // cheapest first; on a tie the SETTINGS order decides (codex before claude here)
  assert.deepEqual(result.options.slice(0, 2).map((option) => [option.tool, option.model, option.effort, option.score, option.cost]), [['codex', 'gpt-x-luna', 'low', 1, 11], ['claude', 'haiku', 'low', 1, 11]])
  for (let index = 1; index < result.options.length; index += 1) assert.ok(result.options[index - 1].cost <= result.options[index].cost)
  // the smallest window among offered models of allowed tools; Claude cannot tell its window without a model call
  assert.deepEqual([result.minContext, result.contextUnknown], [{ tool: 'codex', model: 'gpt-x.1-sol', tokens: 272000 }, ['claude']])
  assert.ok(call.calls.every((line) => !/(^| )(-p|--print|exec)( |$)/.test(line)), call.calls.join('\n'))
})

test('대화 모델 추천: 모델 이름이 아니라 특성(속도·균형·성능)으로 적고, 이름은 읽어 낸 도구의 계열 순위에서만 나온다', async () => {
  // The recommendation names no model: a release renames models, the trait stays.
  assert.deepEqual(CONVERSATION.map((entry) => [entry.role, entry.entry, entry.fit, entry.basis]), [['delegate', '/gusta start', 'balance', 'measured'], ['decide', '/gusta sketch', 'capability', 'survey']])
  const families = Object.values(TIERS).flatMap((tiers) => Object.keys(tiers))
  for (const entry of CONVERSATION) {
    assert.ok(FITS.includes(entry.fit) && entry.why.length > 0)
    assert.doesNotMatch(JSON.stringify(entry), new RegExp(`\\b(${families.join('|')}|gpt|claude)\\b`, 'i'))
  }
  const result = await agentCatalog({}, { call: fakeCall(BOTH), agents: '?' })
  // Listed for every readable tool, allowed or not: the conversation is the tool the person types in.
  // balance is tier 2 exactly — a tool without one (this Codex catalog) is left out, never rounded.
  assert.deepEqual(result.conversation.map((entry) => [entry.fit, entry.models]), [['balance', { claude: ['sonnet'] }], ['capability', { claude: ['fable'], codex: ['gpt-x-astra'] }]])
  const models = [{ model: 'a', tier: 1, known: true }, { model: 'b', tier: 3, known: true }, { model: 'c', tier: 3, known: true, superseded: 'b' }, { model: 'd', tier: 4, known: false }]
  // speed = the smallest tier, capability = the largest; unknown families and superseded models never count.
  assert.deepEqual(FITS.map((fit) => fitModels(fit, models)), [['a'], [], ['b']])
  assert.deepEqual(fitModels('capability', []), [])
})

test('대화 권한 추천은 설치된 도구마다 auto·bypass로 여는 말을 주고, 읽기 전용 Git 실패에는 샌드박스 안내를 붙인다', async () => {
  const result = await agentCatalog({}, { call: fakeCall(BOTH), agents: '?' })
  assert.deepEqual(result.permission.modes, { claude: { auto: '--permission-mode auto', bypass: '--permission-mode bypassPermissions' }, codex: { auto: '--approve-for-me', bypass: '--dangerously-bypass-approvals-and-sandbox' } })
  assert.ok(result.permission.why.length > 0)
  assert.deepEqual(Object.keys(PERMISSION.modes), result.tools.map((tool) => tool.tool))
  // A tool that is not installed is not offered a mode.
  const missing = await agentCatalog({}, { call: fakeCall({ claude: BOTH.claude }), agents: '?' })
  assert.deepEqual(Object.keys(missing.permission.modes), ['claude'])
  const failure = Object.assign(new Error('Command failed: git worktree add'), { stderr: "fatal: Unable to create '/repo/.git/index.lock': Read-only file system" })
  assert.match(sandboxHint(failure), /샌드박스 밖에서 실행해야 합니다.*대화 권한 추천/)
  assert.equal(sandboxHint(new Error('Command failed: git worktree add')), null)
  assert.equal(sandboxHint(null), null)
})

test('카탈로그: allowed는 정책이 고른 도구를 따르고, 미설치·출력을 못 읽은 도구는 추측 없이 표시한다', async () => {
  const byDefault = await agentCatalog({}, { call: fakeCall(BOTH), agents: '?' })
  assert.deepEqual([byDefault.agents, byDefault.policy.source, 'unset' in byDefault], [['claude', 'codex', 'agy'], 'default', false])
  assert.ok(byDefault.tools.every((tool) => tool.allowed) && byDefault.options.every((option) => option.allowed))
  const text = 'Only codex writes code.'
  const routed = await agentCatalog({}, { call: fakeCall(BOTH), agents: text, route: formatRoute({ tools: ['codex'], switchAt: 90 }, text) })
  assert.deepEqual([routed.policy.source, routed.tools.filter((tool) => tool.allowed).map((tool) => tool.tool)], ['route', ['codex']])
  const stale = await agentCatalog({}, { call: fakeCall(BOTH), agents: text })
  assert.deepEqual([stale.policy.source, stale.agents], ['stale', ['claude', 'codex', 'agy']])
  assert.match(stale.policy.warning, /기본 정책/)
  const claudeOnly = await agentCatalog({}, { call: fakeCall(BOTH), agents: 'claude' })
  assert.deepEqual([claudeOnly.minContext, claudeOnly.contextUnknown], [null, ['claude']])
  assert.deepEqual([...new Set(claudeOnly.options.filter((option) => option.allowed).map((option) => option.tool))], ['claude'])
  // codex not installed; claude's help does not list efforts any more
  const broken = await agentCatalog({}, { call: fakeCall({ claude: { ...BOTH.claude, '--help': ok('Usage: claude\n') } }), agents: 'claude,codex' })
  const [claude, codex] = broken.tools
  assert.deepEqual([claude.status, claude.error, claude.models, claude.loggedIn], ['unknown', 'help-unparsed', [], true])
  assert.deepEqual([codex.installed, codex.status, codex.loggedIn, codex.version], [false, 'not-installed', false, null])
  assert.deepEqual(broken.options, [])
  const unreadable = await agentCatalog({}, { call: fakeCall({ codex: { ...BOTH.codex, 'debug models --bundled': ok('{not json') } }), agents: 'codex' })
  assert.deepEqual([unreadable.tools[1].status, unreadable.tools[1].error, unreadable.options], ['unknown', 'models-unavailable', []])
})

test('buildCatalog: 별칭 표에 없는 claude 별칭은 낮은 순위로 두고 알려진 모델이 같은 칸을 차지한다', () => {
  const probes = { claude: { installed: true, version: '1', loggedIn: true, models: ['haiku', 'pico'].map((model) => ({ model, efforts: ['low'], context: null })) } }
  const { tools, options } = buildCatalog(probes, ['claude'])
  assert.deepEqual(tools[0].models.map((entry) => [entry.model, entry.tier, entry.known]), [['haiku', 1, true], ['pico', 1, false]])
  assert.deepEqual(options.map((option) => option.model), ['haiku'])
})

test('usage: each tool carries its latest observed percentage, or null when unknown, expired or stale', async () => {
  const now = Date.parse('2026-01-10T12:00:00.000Z'), before = (ms) => new Date(now - ms).toISOString(), after = (ms) => new Date(now + ms).toISOString()
  const read = async (usage) => (await agentCatalog({}, { call: fakeCall(BOTH), agents: '?', now: () => now, limits: async () => ({ schemaVersion: 1, entries: [], ...(usage ? { usage } : {}) }) }))
  const known = await read({ claude: { percent: 34, resetAt: after(3600000), at: before(2 * USAGE_TTL_MS) }, codex: { percent: 12, resetAt: null, at: before(60000) } })
  assert.deepEqual(known.tools.map((tool) => [tool.tool, tool.usage]), [
    ['claude', { percent: 34, resetAt: after(3600000), at: before(2 * USAGE_TTL_MS) }], ['codex', { percent: 12, resetAt: null, at: before(60000) }], ['agy', null]])
  const old = await read({ claude: { percent: 34, resetAt: before(1), at: before(60000) }, codex: { percent: 12, resetAt: null, at: before(USAGE_TTL_MS) } })
  assert.deepEqual(old.tools.map((tool) => tool.usage), [null, null, null])
  // the observation changes neither the options nor their scores and order.
  assert.deepEqual(known.options, (await read(null)).options)
})

test('each account carries its own figure with its time, or the reason it has none', async () => {
  const now = Date.parse('2026-01-10T12:00:00.000Z'), at = new Date(now - 60000).toISOString()
  const { tools: [claude, codex] } = await agentCatalog({}, { call: fakeCall(BOTH), agents: '?', now: () => now,
    accounts: () => [{ tool: 'claude', label: 'backup', dir: '/profile/backup' }],
    limits: async () => ({ schemaVersion: 1, entries: [], usage: { 'claude/backup': { percent: 81, resetAt: null, at } } }) })
  assert.deepEqual([claude.usage, claude.usageReason], [null, 'no-report-yet'])
  assert.deepEqual(claude.accounts, [{ label: 'default', loggedIn: true, usageResetAt: null, usage: null, usageReason: 'no-report-yet' }, { label: 'backup', loggedIn: true, usageResetAt: null, usage: 81, usageAt: at }])
  // `gusta agents` prints one line per account, and --json carries usageResetAt on every account.
  const resetAt = new Date(now + 3600_000).toISOString()
  const { tools: [timed] } = await agentCatalog({}, { call: fakeCall(BOTH), agents: '?', now: () => now,
    accounts: () => [{ tool: 'claude', label: 'backup', dir: '/profile/backup' }],
    limits: async () => ({ schemaVersion: 1, entries: [], usage: { 'claude/backup': { percent: 81, resetAt, at } } }) })
  assert.deepEqual(timed.accounts.map(account => account.usageResetAt), [null, resetAt])
  assert.deepEqual(accountLines(timed, now), [
    '  claude/default\t로그인 됨\t사용량 모름 (로그인 뒤 보고 없음)',
    `  claude/backup\t로그인 됨\t사용량 81%\t리셋 ${resetLabel(resetAt, now)}`])
  assert.deepEqual([codex.usageReason, codex.accounts[0].usageReason], ['tool-reports-none', 'tool-reports-none'])
})

test('the usage command runs under the account\'s profile, and an answer without a report is no figure', async () => {
  const calls = [], resets_at = new Date(Date.now() + 86400000).toISOString()
  const report = { type: 'assistant', usage_report: { rate_limits: { limits: [{ kind: 'weekly_all', percent: 81, resets_at }] } } }
  const read = (answer, tool = 'claude') => accountUsageReport(tool, 'backup', { env: {}, entries: [{ tool, label: 'backup', dir: '/profile/backup' }],
    call: async (command, args, { env, timeout }) => { calls.push([command, args.slice(0, 2), env.CLAUDE_CONFIG_DIR, timeout]); return answer } })
  const lines = (...events) => ok(events.map(event => JSON.stringify(event) + '\n').join(''))
  const result = { type: 'result', num_turns: 0 }
  assert.deepEqual(await read(lines({ type: 'system' }, report, result)), { percent: 81, resetAt: resets_at, windows: [{ spanMs: 7 * 86400000, percent: 81, resetAt: resets_at }] })
  assert.deepEqual(calls, [['claude', ['-p', '/usage'], '/profile/backup', 5000]])
  for (const answer of [lines(result), ok('not json'), { ...lines(report), code: 1 }]) assert.equal(await read(answer), null)
})

test('Antigravity usage is read by its usage command under each profile, and `gusta agents` shows the percent and the reset', async () => {
  const calls = [], now = Date.now(), reset_time = new Date(now + 86400000).toISOString()
  const answer = JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.36, reset_time }] }] } } })
  const entries = [{ tool: 'agy', label: 'team', dir: '/profile/team' }]
  const read = (label, result) => accountUsageReport('agy', label, { env: {}, place: null, entries,
    call: async (command, args, { timeout }) => { calls.push([command, args, timeout]); return result } })
  assert.equal(asksUsage('agy'), true)
  const seen = { percent: 64, resetAt: reset_time, windows: [{ spanMs: 7 * 86400000, percent: 64, resetAt: reset_time }] }
  for (const label of ['team', 'default']) assert.deepEqual(await read(label, ok(answer)), seen)
  // The profile argument stands before the subcommand.
  const usage = ['usage', '--output-format', 'json']
  assert.deepEqual(calls, [['agy', ['--gemini_dir=/profile/team', ...usage], 5000], ['agy', usage, 5000]])
  for (const result of [{ code: 1, stdout: '', stderr: 'Error: Please sign in to view account usage.' }, { ...ok(answer), code: 1 }, ok('not json'), ok(''), ok('{}'), ok('null'),
    { missing: true, code: null, stdout: '', stderr: '' }]) assert.equal(await read('team', result), null)

  const { tools } = await agentCatalog({}, { call: fakeCall({ agy: { '--version': ok('1.6.4\n'), 'login --status': ok('Signed in.\n') } }), agents: '?', now: () => now, place: null, accounts: () => [],
    limits: async () => limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { 'agy/default': { ...seen, at: new Date(now).toISOString() } } })) })
  const [line] = accountLines(tools.find(({ tool }) => tool === 'agy'), now)
  assert.ok(line.endsWith(`\t사용량 64%\t리셋 ${resetLabel(reset_time, now)}`), line)
})

test('Codex usage is read through its app-server under each label\'s profile, and anything but a reply is no figure', async () => {
  const calls = [], resetsAt = Math.floor(Date.now() / 1000) + 86400
  const answer = row => ok(`${JSON.stringify({ id: 1, result: {} })}\n${JSON.stringify(row)}\n`)
  const figures = answer({ id: 2, result: { rateLimits: { primary: null, secondary: { usedPercent: 64, windowDurationMins: 10080, resetsAt } }, rateLimitsByLimitId: {}, accountId: 'acct-test' } })
  const read = (label, call) => accountUsageReport('codex', label, { env: {}, place: null, entries: ['team', 'backup'].map(name => ({ tool: 'codex', label: name, dir: `/profile/${name}` })),
    call: async (command, args, { env, timeout, input, until }) => {
      calls.push({ line: [command, ...args].join(' '), home: env.CODEX_HOME, timeout, sent: input.trim().split('\n').map(JSON.parse) })
      const result = await call()
      if (result.stdout) assert.equal(until(result.stdout), true)
      return result
    } })
  for (const label of ['team', 'backup']) assert.deepEqual(await read(label, async () => figures), { percent: 64, resetAt: new Date(resetsAt * 1000).toISOString(), windows: [{ spanMs: 7 * 86400000, percent: 64, resetAt: new Date(resetsAt * 1000).toISOString() }] })
  assert.deepEqual(calls.map(({ line, home, timeout }) => [line, home, timeout]), [['codex app-server', '/profile/team', 5000], ['codex app-server', '/profile/backup', 5000]])
  assert.deepEqual(calls[0].sent.map(({ method, params }) => [method, method === 'initialize' ? null : params]),
    [['initialize', null], ['initialized', undefined], ['account/rateLimits/read', { excludeResetCreditDetails: true }]])
  for (const result of [answer({ id: 2, error: { code: -32600, message: 'refused' } }), { ...figures, code: 1 }, { code: 1, stdout: '', stderr: '', timedOut: true },
    { missing: true, code: null, stdout: '', stderr: '' }, ok('not json\n'), ok(JSON.stringify({ id: 2 }))]) assert.equal(await read('team', async () => result), null)
  assert.equal(await read('team', async () => { throw new Error('spawn') }), null)
})

test('a Codex account whose shared sign-in is refused is not asked for usage', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-usage-refused-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // Not a folder: the runner refuses the sign-in.
  await writeFile(path.join(root, 'codex-team'), '')
  const asked = []
  assert.equal(await accountUsageReport('codex', 'team', { env: {}, entries: [{ tool: 'codex', label: 'team', dir: '/profile/team' }],
    place: { role: 'service', look: root, folder: root }, call: async (...call) => { asked.push(call); return ok('') } }), null)
  assert.deepEqual(asked, [])
})

test('a Codex usage read that is never answered ends at its time limit and leaves no process', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-usage-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'codex'), `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(path.join(root, 'pid'))}, String(process.pid))
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
`, { mode: 0o755 })
  const started = Date.now()
  assert.equal(await accountUsageReport('codex', 'default', { env: { PATH: `${root}${path.delimiter}${process.env.PATH}` }, cwd: root, entries: [] }), null)
  assert.ok(Date.now() - started >= 5000)
  const pid = Number(await readFile(path.join(root, 'pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('catalog probes sign-in under each profile and reports labels without profile paths', async () => {
  const statuses = []
  const call = async (tool, args, { env }) => {
    if (tool === 'codex' && args.join(' ') === 'login status') {
      statuses.push([env.CODEX_HOME ?? null, env.CLAUDE_CONFIG_DIR ?? null])
      if (env.CODEX_HOME === '/profile/team') return ok('Logged in using ChatGPT\n')
    }
    return fakeCall(BOTH)(tool, args)
  }
  const catalog = await agentCatalog({ env: { CODEX_HOME: '/inherited/codex', CLAUDE_CONFIG_DIR: '/inherited/claude' } }, {
    agents: 'codex', call, limits: async () => null,
    accounts: () => [{ tool: 'codex', label: 'team', dir: '/profile/team' }, { tool: 'codex', label: 'backup', dir: '/profile/backup' }],
  })
  assert.deepEqual(statuses, [['/inherited/codex', '/inherited/claude'], ['/profile/team', null], ['/profile/backup', null]])
  assert.deepEqual(catalog.tools.find(entry => entry.tool === 'codex').accounts, [
    { label: 'default', loggedIn: false }, { label: 'team', loggedIn: true }, { label: 'backup', loggedIn: false },
  ].map(row => ({ ...row, usageResetAt: null, usage: null, usageReason: 'tool-reports-none' })))
  assert.doesNotMatch(JSON.stringify(catalog), /\/profile\/|someone@example\.com/)
})

test('a project session reports a tool with its own sign-in as not signed in for project sessions, never as not installed', async () => {
  const user = role => ({ role, folder: '/shared/' + role, look: '/shared/' + role, profiles: '/profiles' })
  const read = (answers, place) => agentCatalog({}, { call: fakeCall(answers), agents: 'agy,claude', limits: async () => null, accounts: () => [], place })
  const signedOut = { agy: { '--version': ok('1.0.0\n'), 'login --status': { code: 1, stdout: '', stderr: 'not signed in\n' } } }
  const signedIn = { agy: { ...signedOut.agy, 'login --status': ok('Signed in as someone@example.com (x).\n') } }
  const of = (catalog, tool = 'agy') => catalog.tools.find(entry => entry.tool === tool)

  // The server installs it at the rooms sign-in, so a missing one is the same missing step as a signed-out one.
  for (const answers of [BOTH, { ...BOTH, ...signedOut }]) {
    const catalog = await read(answers, user('project')), agy = of(catalog)
    assert.deepEqual([agy.status, agy.loggedIn, agy.installed], ['signed-out-for-projects', false, Object.hasOwn(answers, 'agy')])
    assert.equal(JSON.parse(JSON.stringify(catalog)).tools.find(entry => entry.tool === 'agy').status, 'signed-out-for-projects')
    assert.ok(catalog.options.every(option => option.tool !== 'agy'))
    const route = routeAgent({ role: 'worker', policy: catalog.policy, catalog })
    assert.equal(route.chosen.tool, 'claude')
    assert.deepEqual(route.skipped.filter(({ option }) => option.tool === 'agy').map(({ reason }) => reason), ['signed-out-for-projects'])
  }
  for (const language of ['en', 'ko']) {
    const line = projectSignInLine('agy', translator(language))
    assert.match(line, language === 'ko' ? /^agy\t프로젝트 세션용 로그인이 없습니다.*계정 화면/ : /^agy\tnot signed in for project sessions.*accounts view/)
    assert.doesNotMatch(line, /not installed|설치/i)
    assert.doesNotMatch(line, /\n/)
  }

  // Signed in for project sessions, and a tool whose sign-in both users share, read as on any machine.
  assert.notEqual(of(await read({ ...BOTH, ...signedIn }, user('project'))).status, 'signed-out-for-projects')
  assert.equal(of(await read({}, user('project')), 'codex').status, 'not-installed')
  // The service user and a machine without the two users: unchanged.
  for (const place of [user('service'), null]) {
    assert.deepEqual([of(await read(BOTH, place)).status, of(await read(BOTH, place)).installed], ['not-installed', false])
    const agy = of(await read({ ...BOTH, ...signedOut }, place))
    assert.deepEqual([agy.status, agy.loggedIn, agy.installed, 'ownSignIn' in agy], ['unknown', false, true, false])
  }
})

test('the sign-in question tells a missing program from an answer that could not be read, to a caller that asks for it', async () => {
  const missing = { missing: true, code: null, stdout: '', stderr: '' }, unread = { code: 2, stdout: '', stderr: 'config error' }
  const ask = (tool, result, options) => accountSignIn(tool, 'default', { env: {}, place: null, entries: [], call: async () => result, ...options })
  for (const tool of ['claude', 'codex', 'agy']) {
    assert.deepEqual([await ask(tool, missing, { tellMissing: true }), await ask(tool, unread, { tellMissing: true })], [NOT_INSTALLED, null], tool)
    assert.equal(await ask(tool, missing), null, `${tool}: any other caller hears that it does not say`)
  }
  // The real runner, with a folder that holds no program.
  assert.equal(await accountSignIn('codex', 'default', { env: { PATH: import.meta.dirname }, place: null, entries: [], tellMissing: true }), NOT_INSTALLED)
})

test('account identity parses status and rejects missing or failed answers', async () => {
  const options = { entries: [], call: async (tool) => ({ code: 0, stdout: tool === 'claude' ? '{"loggedIn":true,"email":"a@example.test"}' : tool === 'codex' ? '{"id":2,"result":{"account":{"email":"b@example.test"}}}\n' : 'Signed in as c@example.test (user).', stderr: '' }) }
  assert.equal(await accountIdentity('claude', 'default', options), 'a@example.test')
  assert.equal(await accountIdentity('codex', 'default', options), 'b@example.test')
  assert.equal(await accountIdentity('agy', 'default', options), 'c@example.test')
  assert.equal(await accountIdentity('agy', 'default', { ...options, call: async () => ({ code: 1, stdout: 'Signed in as c@example.test (user).' }) }), null)
  assert.equal(await accountIdentity('codex', 'default', { ...options, call: async () => ({ code: 0, stdout: '{"id":2,"result":{"account":null}}' }) }), null)
})

test('codex identity keeps app-server input open until the account reply', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-identity-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // Like codex app-server: a request still pending when stdin closes is never answered.
  await writeFile(path.join(root, 'codex'), `#!${process.execPath}
const fs = require('node:fs')
const received = []
let text = ''
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', chunk => {
  text += chunk
  const lines = text.split('\\n')
  text = lines.pop()
  for (const row of lines.map(JSON.parse)) {
    received.push(row.method)
    if (row.method !== 'account/read') continue
    fs.writeFileSync(${JSON.stringify(path.join(root, 'received.json'))}, JSON.stringify({ args: process.argv.slice(2), received, params: row.params }))
    setTimeout(() => console.log(JSON.stringify({ id: row.id, result: { account: { email: 'b@example.test' } } })), 50)
  }
})
`, { mode: 0o755 })
  const env = { PATH: `${root}${path.delimiter}${process.env.PATH}` }
  assert.equal(await accountIdentity('codex', 'default', { env, cwd: root, entries: [] }), 'b@example.test')
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'received.json'), 'utf8')),
    { args: ['app-server'], received: ['initialize', 'initialized', 'account/read'], params: { refreshToken: false } })
})

test('모델 표시 이름: 버전은 도구가 알려 준 ID에서만 오고, 모르면 이름을 그대로 둔다', () => {
  const reported = ['claude-opus-4-8', 'claude-sonnet-5', 'claude-opus-5-6[1m]']
  for (const [tool, model, ids, shown] of [
    ['claude', 'claude-opus-5-6', [], 'opus 5.6'],
    ['claude', 'claude-opus-5-6-20261101', [], 'opus 5.6'],
    ['claude', 'claude-opus-5-6[1m]', [], 'opus 5.6 [1m]'],
    ['claude', 'claude-fable-5', [], 'fable 5'],
    ['claude', 'claude-opus-4-20250514', [], 'opus 4'],
    // An alias names the latest model of its family.
    ['claude', 'opus', ['claude-opus-5-6'], 'opus 5.6'],
    ['claude', 'opus', reported, 'opus 5.6'],
    ['claude', 'sonnet[1m]', reported, 'sonnet 5 [1m]'],
    ['claude', 'haiku', reported, 'haiku'],
    ['claude', 'opus', [], 'opus'],
    ['claude', 'claude-next', reported, 'claude-next'],
    ['codex', 'gpt-5.6-sol', [], 'gpt-5.6-sol'],
    ['codex', 'opus', reported, 'opus'],
    ['agy', 'gemini-neon', reported, 'gemini-neon'],
  ]) assert.equal(modelName(tool, model, ids), shown, `${tool} ${model} ${ids}`)
  assert.deepEqual(modelNames('claude', ['opus', 'haiku'], reported), { opus: 'opus 5.6', haiku: 'haiku' })
  const memory = modelMemory()
  for (const id of ['opus', 'gpt-5.6-sol', null, undefined, 'claude-opus-5-6', 'claude-opus-5-6']) memory.add(id)
  assert.deepEqual(memory.all(), ['claude-opus-5-6'])
})
