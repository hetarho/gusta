import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { TIERS } from '../src/agent-catalog.mjs'
import { routeAgent } from '../src/agent-route.mjs'
import { classifyFailure, parseResetText, parseFailure, failureLine, noteLimit, activeLimits, limitBlocks, earliestReset, firstRelease, limitHolds, readLimits, recordLimit, limitHint, fallbackNote,
  GUESS_MS, MAX_GUESS_MS, USAGE_TTL_MS, PACE_UNIT_MS, accountPace, routingPace, routingLimits, reportedUsage, recordUsage, recordUsages, fiveHourShare, routingFiveHour, routingGroups, routingUsage, usageShare, usageStatement, limitStore } from '../src/provider-limits.mjs'
import { accountStatement } from '../src/usage-read.mjs'
// The fullest window alone, as the switch rule reads it.
const reportedFigure = (...args) => { const seen = reportedUsage(...args); return seen && { percent: seen.percent, resetAt: seen.resetAt } }

// Anonymous fixtures in the shape the tools print; times are local wall clocks built with the Date
// constructor, so the expectations hold in any machine time zone.
const at = (month, day, hour, minute = 0) => new Date(2026, month, day, hour, minute).getTime()
const iso = (ms) => new Date(ms).toISOString()

test('Claude: rejected rate_limit_event가 먼저(resetsAt·계열), 없으면 result 문구의 한도 종류와 "resets <시각>"을 읽는다', () => {
  const now = at(10, 13, 10)
  const opus = classifyFailure({ tool: 'claude', model: 'opus', events: [
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: 1 } },
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(now / 1000) + 3600, rateLimitType: 'seven_day_opus' } },
    { type: 'result', is_error: true, result: "You've hit your Opus limit · resets 3:45pm" }] }, { now })
  assert.deepEqual([opus.kind, opus.scope, opus.family, opus.model, opus.resetAt], ['usage-limit', 'family', 'opus', 'opus', iso(now + 3600000)])
  // session and weekly limits are the whole tool's; the reset comes from the message.
  for (const word of ['session', 'weekly']) {
    const tool = classifyFailure({ tool: 'claude', events: [{ type: 'result', is_error: true, result: `You've hit your ${word} limit · resets 3:45pm` }] }, { now })
    assert.deepEqual([tool.kind, tool.scope, tool.family, tool.resetAt], ['usage-limit', 'tool', undefined, iso(at(10, 13, 15, 45))])
  }
  const sonnet = classifyFailure({ tool: 'claude', events: [{ type: 'result', is_error: true, result: "You've hit your Sonnet limit · resets 9am" }] }, { now })
  assert.deepEqual([sonnet.scope, sonnet.family, sonnet.resetAt], ['family', 'sonnet', iso(at(10, 14, 9))])
  // The five-hour window is the session limit: the tool, with its reset in epoch seconds.
  const five = classifyFailure({ tool: 'claude', events: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(now / 1000) + 600, rateLimitType: 'five_hour' } }] }, { now })
  assert.deepEqual([five.kind, five.scope, five.resetAt], ['usage-limit', 'tool', iso(now + 600000)])
  // A blocking terminal reason with no reset anywhere: a usage limit with an unknown reset.
  assert.deepEqual(Object.keys(classifyFailure({ tool: 'claude', events: [{ type: 'result', is_error: true, terminal_reason: 'blocking_limit', result: 'limit' }] }, { now })).includes('resetAt'), false)
})

test('Claude API 재시도·상태 코드와 문구: 속도 한도·과부하·로그인·과금은 구별되고, 그 밖은 other다', () => {
  const now = at(10, 13, 10)
  const kind = (events, text = '') => classifyFailure({ tool: 'claude', events, text }, { now }).kind
  assert.equal(kind([{ type: 'system', subtype: 'api_retry', error: 'rate_limit' }, { type: 'result', is_error: true, result: 'API Error' }]), 'rate-limit')
  assert.equal(kind([{ type: 'system', subtype: 'api_retry', error: 'overloaded' }]), 'overloaded')
  assert.equal(kind([{ type: 'system', subtype: 'api_retry', error: 'billing_error' }]), 'usage-limit')
  assert.equal(kind([{ type: 'result', is_error: true, api_error_status: 401, result: 'API Error' }]), 'auth')
  assert.equal(kind([{ type: 'result', is_error: true, api_error_status: 529, result: 'API Error' }]), 'overloaded')
  assert.equal(kind([], 'Invalid API key · Please run /login'), 'auth')
  assert.equal(kind([], 'Error: OAuth token has expired'), 'auth')
  assert.equal(kind([{ type: 'system', subtype: 'init' }], 'TypeError: cannot read properties of undefined (line 401)'), 'other')
  // A success result's text is the model's answer, never read as an error.
  assert.equal(kind([{ type: 'result', is_error: false, result: 'I hit the usage limit of the API in the code' }]), 'other')
  const auth = classifyFailure({ tool: 'claude', text: 'Not logged in · Please run /login' }, { now })
  assert.deepEqual([auth.scope, auth.resetAt], ['tool', undefined])
})

test('"resets <시각>"은 로컬 시각이고 이미 지난 시각은 다음 날(자정 넘김), 날짜가 있으면 그 날, 괄호 속 시간대는 그 시간대다', () => {
  assert.equal(parseResetText('resets 3:45pm', at(10, 13, 16)), at(10, 14, 15, 45))
  assert.equal(parseResetText('resets 12:15am', at(10, 13, 23, 30)), at(10, 14, 0, 15))
  assert.equal(parseResetText('resets 12pm', at(10, 13, 9)), at(10, 13, 12))
  assert.equal(parseResetText('resets 15:45', at(10, 13, 9)), at(10, 13, 15, 45))
  assert.equal(parseResetText("You've hit your weekly limit · resets Nov 18, 9am", at(10, 13, 9)), at(10, 18, 9))
  assert.equal(parseResetText('resets Jan 2, 9am', at(11, 30, 9)), new Date(2027, 0, 2, 9).getTime())
  assert.equal(parseResetText('resets in 2h 5m', at(10, 13, 9)), at(10, 13, 11, 5))
  assert.equal(parseResetText('resets 3:45pm (UTC)', Date.UTC(2026, 10, 13, 10)), Date.UTC(2026, 10, 13, 15, 45))
  assert.equal(parseResetText('resets 9am (Asia/Seoul)', Date.UTC(2026, 10, 13, 10)), Date.UTC(2026, 10, 14, 0))
  // Not a time: a count, a bare number, an unknown month.
  for (const text of ['resets 3 times', 'resets 15', 'resets Foo 3, 9am', 'no reset here']) assert.equal(parseResetText(text, at(10, 13, 9)), null, text)
})

test('Codex: turn.failed·error 문구와 코드로 분류하고 "Try again at <날짜 시각>"·"in ..."·resets_in_seconds를 읽는다', () => {
  const now = at(10, 13, 10)
  const limited = classifyFailure({ tool: 'codex', events: [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.failed', error: { message: "You've hit your usage limit. Upgrade to Pro or try again at Nov 14, 2026 3:45 PM." } }] }, { now })
  assert.deepEqual([limited.kind, limited.scope, limited.tool, limited.resetAt], ['usage-limit', 'tool', 'codex', iso(at(10, 14, 15, 45))])
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'error', message: 'usage_limit_reached' }] }, { now }).kind, 'usage-limit')
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'error', message: '{"error":{"type":"quota_exceeded"}}' }] }, { now }).kind, 'usage-limit')
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'turn.failed', error: { message: 'server_overloaded: try later' } }] }, { now }).kind, 'overloaded')
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'error', message: 'stream error: 429 Too Many Requests: rate limit exceeded' }] }, { now }).kind, 'rate-limit')
  assert.equal(classifyFailure({ tool: 'codex', events: [], text: 'Error: Not logged in. Run codex login.' }, { now }).kind, 'auth')
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'error', message: "You've hit your usage limit. Try again in 3 hours 20 minutes." }] }, { now }).resetAt, iso(now + 200 * 60000))
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'turn.failed', error: { message: 'usage_limit_reached', resets_in_seconds: 90 } }] }, { now }).resetAt, iso(now + 90000))
  assert.equal(classifyFailure({ tool: 'codex', events: [{ type: 'turn.failed', error: { message: 'tests failed' } }] }, { now }).kind, 'other')
})

test('리셋을 모르면 30분, 같은 대상이 다시 걸리면 두 배씩 최대 5시간; 리셋이 지난 기록은 막지 않고 하루 뒤 지워진다', () => {
  let now = at(10, 13, 10), store = { schemaVersion: 1, entries: [] }
  const guesses = []
  for (let hit = 0; hit < 6; hit++) {
    store = noteLimit(store, { kind: 'usage-limit', tool: 'claude', message: 'limit' }, now)
    const entry = store.entries.find((item) => item.tool === 'claude')
    guesses.push(Date.parse(entry.resetAt) - now)
    now = Date.parse(entry.resetAt) + 60000
  }
  assert.deepEqual(guesses, [GUESS_MS, 2 * GUESS_MS, 4 * GUESS_MS, 8 * GUESS_MS, MAX_GUESS_MS, MAX_GUESS_MS])
  assert.equal(store.entries[0].hits, 6)
  // A reported reset is taken as given; another family is its own target.
  store = noteLimit(store, { kind: 'usage-limit', tool: 'claude', family: 'opus', resetAt: iso(now + 7200000) }, now)
  store = noteLimit(store, { kind: 'rate-limit', tool: 'codex' }, now)
  assert.deepEqual(activeLimits(store, now).map(({ tool, family, reason, source }) => [tool, family, reason, source]), [['claude', 'opus', 'usage-limit', 'reported'], ['codex', undefined, 'rate-limit', 'estimated']])
  assert.deepEqual(limitBlocks(activeLimits(store, now)), [{ tool: 'claude', account: 'default', family: 'opus', reason: 'usage-limit' }, { tool: 'codex', account: 'default', reason: 'rate-limit' }])
  assert.equal(earliestReset(activeLimits(store, now)), now + GUESS_MS)
  // Past every reset nothing blocks; a day later the records are gone; an overload or sign-in is never recorded.
  assert.deepEqual(activeLimits(store, now + 3 * 3600000), [])
  assert.deepEqual(noteLimit(store, { kind: 'auth', tool: 'claude' }, now), store)
  assert.deepEqual(noteLimit(store, { kind: 'rate-limit', tool: 'codex' }, now + 2 * 86400000).entries.map(({ tool }) => tool), ['codex'])
})

test('기록은 주입한 fs·now로 읽고 쓰며, 깨진 파일은 빈 기록이다', async () => {
  const files = new Map()
  const fs = {
    readFile: async (file) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file) },
    writeFile: async (file, text) => { files.set(file, text) }, rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) },
    mkdir: async () => {}, rm: async (file) => { files.delete(file) },
  }
  const runtime = path.join('/runtime', 'gusta', 'v1'), now = at(10, 13, 10)
  assert.deepEqual(await readLimits(runtime, { fs }), { schemaVersion: 1, entries: [] })
  const entry = await recordLimit(runtime, { kind: 'usage-limit', tool: 'claude', resetAt: iso(now + 3600000), message: 'limit' }, { fs, now })
  assert.deepEqual([entry.tool, entry.resetAt, entry.since, entry.source], ['claude', iso(now + 3600000), iso(now), 'reported'])
  assert.deepEqual([...files.keys()], [path.join(runtime, 'limits.json')])
  assert.equal((await readLimits(runtime, { fs })).entries.length, 1)
  files.set(path.join(runtime, 'limits.json'), '{broken')
  assert.deepEqual(await readLimits(runtime, { fs }), { schemaVersion: 1, entries: [] })
})

test('failure 한 줄·힌트·보고서 메모', () => {
  const failure = { kind: 'usage-limit', scope: 'tool', tool: 'claude', resetAt: iso(at(10, 13, 15, 45)), message: 'limit' }
  assert.deepEqual(parseFailure(`progress\n${failureLine(failure)}\n`), failure)
  assert.equal(parseFailure('{"kind":"task"}'), null)
  assert.equal(parseFailure(JSON.stringify({ failure: { kind: 'strange', tool: 'claude' } })), null)
  const now = at(10, 13, 10)
  assert.equal(limitHint([{ tool: 'codex', resetAt: iso(at(10, 14, 9, 5)) }, { tool: 'claude', family: 'opus', resetAt: iso(at(10, 13, 15, 45)) }], now), 'claude/opus 15:45·codex 11-14 09:05까지 사용량 한도 — 그 뒤 다시 실행하세요')
  assert.equal(fallbackNote({ kind: 'usage-limit', tool: 'claude', resetAt: iso(at(10, 13, 15, 45)) }, now), 'claude limit, resets 15:45')
  assert.equal(fallbackNote({ kind: 'rate-limit', tool: 'codex', resetAt: iso(at(10, 13, 10, 30)), estimated: true }, now), 'codex rate-limit, resets ~10:30')
  assert.equal(fallbackNote({ kind: 'auth', tool: 'claude' }, now), 'claude auth')
})

test('Claude의 unifiedWindows utilization(0-1)은 가장 찬 도구 전체 창의 %이고, 다른 도구·필드 없는 이벤트는 관측이 아니다', () => {
  const now = at(10, 13, 10), reset = Math.floor(now / 1000) + 3600, past = Math.floor(now / 1000) - 1
  const event = (unifiedWindows) => ({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', ...(unifiedWindows ? { unifiedWindows } : {}) } })
  assert.deepEqual(reportedFigure('claude', event({ five_hour: { utilization: 0.12, resetsAt: reset + 60 }, seven_day: { utilization: 0.34, resetsAt: reset } }), now), { percent: 34, resetAt: iso(reset * 1000) })
  // a model family's window is not the tool's; a window past its reset says nothing; over 1 is full.
  assert.deepEqual(reportedFigure('claude', event({ seven_day_opus: { utilization: 0.99, resetsAt: reset }, seven_day: { utilization: 0.5, resetsAt: past }, five_hour: { utilization: 1.2 } }), now), { percent: 100, resetAt: null })
  for (const windows of [null, {}, { seven_day: { resetsAt: reset } }, { seven_day: { utilization: null } }]) assert.equal(reportedUsage('claude', event(windows), now), null)
  assert.equal(reportedUsage('codex', { type: 'turn.completed', usage: { input_tokens: 1 } }, now), null)
  assert.equal(reportedUsage('agy', { event: 'result', result: { usage: { total_tokens: 1 } } }, now), null)
})

test('Claude figures come from both recorded sources, and a window of some models is not the tool\'s', () => {
  const now = Date.parse('2026-12-23T00:00:00Z'), resetAt = '2026-12-28T21:00:00.000Z', resetsAt = Date.parse(resetAt) / 1000
  assert.deepEqual(reportedFigure('claude', { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', resetsAt,
    unifiedWindows: { seven_day: { utilization: 0.16, resetsAt }, seven_day_overage_included: { utilization: 1, resetsAt } } } }, now), { percent: 16, resetAt })
  const report = (...limits) => ({ type: 'assistant', message: { content: [] }, usage_report: { session: {}, rate_limits: { limits } } })
  const row = (kind, percent, scope = null) => ({ kind, percent, resets_at: '2026-12-28T21:00:00+00:00', scope })
  const scoped = row('weekly_scoped', 100, { model: { display_name: 'model' } })
  assert.deepEqual(reportedFigure('claude', report(row('weekly_all', 18), scoped), now), { percent: 18, resetAt })
  assert.deepEqual(reportedFigure('claude', report(row('weekly_all', 18), row('session', 40), scoped), now), { percent: 40, resetAt })
  for (const event of [report(scoped), report(), { type: 'assistant', message: {} }]) assert.equal(reportedUsage('claude', event, now), null)
})

test('an account has a figure with its time or a reason, and every known figure reaches routing', () => {
  const now = at(10, 13, 10), seen = iso(now - 60000)
  const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { 'claude/backup': { percent: 81, at: seen }, 'codex/team': { percent: 95, at: seen }, claude: { percent: 5, at: iso(now - USAGE_TTL_MS) } } }))
  assert.deepEqual(usageStatement(store, 'claude', { account: 'backup', now }), { usage: 81, usageAt: seen })
  assert.deepEqual(usageStatement(store, 'claude', { account: 'backup', now, since: now }), { usage: null, usageReason: 'no-report-yet' })
  assert.deepEqual(usageStatement(store, 'claude', { now }), { usage: null, usageReason: 'no-report-yet' })
  assert.deepEqual(usageStatement(store, 'codex', { account: 'team', now }), { usage: 95, usageAt: seen })
  for (const tool of ['codex', 'agy']) assert.deepEqual(usageStatement(null, tool, { now }), { usage: null, usageReason: 'tool-reports-none' })

  const usage = routingUsage(store, ['codex', 'claude'], now)
  assert.deepEqual([usage['codex/team'], usage['claude/backup'], usage.claude, usage.codex], [95, 81, null, null])
  const catalog = { tools: [{ tool: 'codex', installed: true, status: 'ok', accounts: ['team', 'spare'].map(label => ({ label, loggedIn: true })) }], options: [] }
  const route = (known) => routeAgent({ policy: { tools: ['codex'], switchAt: 90 }, catalog, usage: known }).chosen.account
  assert.deepEqual([route(usage), route({})], ['spare', 'team'])
})

test('사용량 관측: 도구마다 최신 하나를 한도 기록 옆에 두고, 리셋이 지나거나(모르면 USAGE_TTL_MS 뒤) 모른다', async () => {
  const now = at(10, 13, 10), files = new Map()
  const fs = { readFile: async (file) => { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file) }, writeFile: async (file, text) => { files.set(file, text) },
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) }, mkdir: async () => {}, rm: async (file) => { files.delete(file) } }
  const runtime = path.join('repo', 'runtime')
  await recordLimit(runtime, { kind: 'rate-limit', tool: 'codex' }, { fs, now })
  await recordUsage(runtime, { tool: 'claude', percent: 34, resetAt: iso(now + 3600000), at: iso(now) }, { fs })
  await recordUsage(runtime, { tool: 'agy', percent: 7, at: iso(now) }, { fs })
  // an older observation and a value outside 0-100 change nothing; a later limit keeps the usage.
  assert.equal(await recordUsage(runtime, { tool: 'claude', percent: 90, at: iso(now - 1000) }, { fs }), null)
  assert.equal(await recordUsage(runtime, { tool: 'claude', percent: 101, at: iso(now + 1000) }, { fs }), null)
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'claude' }, { fs, now })
  const store = await readLimits(runtime, { fs })
  assert.deepEqual(store.entries.map(({ tool }) => tool), ['codex', 'claude'])
  assert.deepEqual(store.usage.claude, { percent: 34, resetAt: iso(now + 3600000), at: iso(now) })
  assert.deepEqual([usageShare(store, 'claude', now), usageShare(store, 'claude', now + 3600000), usageShare(store, 'codex', now)], [34, null, null])
  assert.deepEqual([usageShare(store, 'agy', now + USAGE_TTL_MS - 1), usageShare(store, 'agy', now + USAGE_TTL_MS)], [7, null])
})

test('old limits become default-account records and new limits stay scoped to the account', () => {
  const now = at(10, 13, 10)
  const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [
    { tool: 'claude', reason: 'usage-limit', resetAt: iso(now + 1000) },
  ], usage: { claude: { percent: 34, at: iso(now) } } }))
  assert.equal(store.entries[0].account, 'default')
  assert.equal(store.usage['claude/default'].percent, 34)
  const updated = noteLimit(store, { kind: 'usage-limit', tool: 'claude', account: 'backup' }, now)
  assert.deepEqual(limitBlocks(updated.entries).map(({ account }) => account), ['default', 'backup'])
})

// `agy usage --output-format json` (agy 1.6.4): each group of models has its own weekly and 5-hour window.
const agyBucket = (id, window, remaining_fraction, reset_time) => ({ id, name: 'Limit Remaining', window, ...(remaining_fraction === undefined ? {} : { remaining_fraction }), ...(reset_time ? { reset_time } : {}) })
const agyAnswer = (...groups) => ({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: groups.map((buckets) => ({ name: 'group', buckets })) } } })

test('Antigravity: the windows of its own models are the account\'s figure and pace, and the group of the other makers stands beside them', () => {
  const now = at(10, 13, 10), day = 86400000, hour = 3600000, week = iso(now + 5 * day), hours = iso(now + 3 * hour), late = iso(now + 2 * day)
  const own = [agyBucket('gemini-weekly', 'weekly', 0.5, week), agyBucket('gemini-5h', '5h', 0, hours)]
  const windows = [{ spanMs: 7 * day, percent: 50, resetAt: week }, { spanMs: 5 * hour, percent: 100, resetAt: hours }]
  const families = ['haiku', 'sonnet', 'opus', 'fable', 'gpt']
  assert.ok(families.filter((family) => family !== 'gpt').every((family) => Object.hasOwn(TIERS.agy, family)))
  const seen = reportedUsage('agy', agyAnswer(own, [agyBucket('3p-weekly', 'weekly', 0.033, late), agyBucket('3p-5h', '5h', 1)]), now)
  assert.deepEqual(seen, { percent: 100, resetAt: hours, windows, groups: [{ id: '3p', families, percent: 96.7, resetAt: late,
    windows: [{ spanMs: 7 * day, percent: 96.7, resetAt: late }, { spanMs: 5 * hour, percent: 0, resetAt: null }] }] })
  // Whatever the other group used, the figure, the switch share and the pace of the account are the same.
  const routed = (answer) => {
    const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { 'agy/team': { ...reportedUsage('agy', answer, now), at: iso(now) } } }))
    return [usageStatement(store, 'agy', { account: 'team', now }), routingUsage(store, ['agy'], now)['agy/team'], routingPace(store, ['agy'], now)['agy/team']]
  }
  const expected = [{ usage: 100, usageAt: iso(now), usageResetAt: hours }, 100, 10]
  for (const other of [[], [agyBucket('3p-weekly', 'weekly', 1)], [agyBucket('3p-weekly', 'weekly', 0, iso(now + hour))]]) assert.deepEqual(routed(agyAnswer(own, other)), expected)
  // An unused bucket without a reset is kept with none, and a window named by another word has no known span.
  assert.deepEqual(reportedUsage('agy', agyAnswer([agyBucket('gemini-weekly', 'weekly', 1), agyBucket('gemini-day', 'daily', 0.9, late)]), now),
    { percent: 10, resetAt: late, windows: [{ spanMs: 7 * day, percent: 0, resetAt: null }, { spanMs: null, percent: 10, resetAt: late }] })
})

test('a model of a group with its own window has the pace of that window, and a call without a model answers as before', () => {
  const now = at(10, 13, 10), day = 86400000, week = iso(now + 5 * day), late = iso(now + 2 * day)
  const store = (...answer) => limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { 'agy/team': { ...reportedUsage('agy', agyAnswer(...answer), now), at: iso(now) } } }))
  const own = [agyBucket('gemini-weekly', 'weekly', 0.5, week)], pace = (from, model, time = now) => accountPace(from, 'agy', 'team', time, model)
  const both = store(own, [agyBucket('3p-weekly', 'weekly', 0.25, late), agyBucket('3p-5h', '5h', 0.125, iso(now + 3600000))])
  const account = { pace: 10, unused: 50, resetAt: week }
  for (const model of ['claude-opus-5-6', 'gpt-oss-120b']) assert.deepEqual(pace(both, model), { pace: 12.5, unused: 25, resetAt: late }, model)
  for (const model of [undefined, null, 'gemini-4-neon', 'unheard']) assert.deepEqual(pace(both, model), account, String(model))
  assert.deepEqual(accountPace(both, 'agy', 'team', now), account)
  // The figure of the account never stands in for a group without a current one.
  assert.equal(pace(store(own), 'claude-opus-5-6'), null)
  assert.deepEqual([pace(both, 'claude-opus-5-6', now + 2 * day), pace(both, null, now + 2 * day).unused], [null, 50])
})

test('Antigravity: a group GUSTA does not know, a bucket without a fraction and any other answer give no figure', () => {
  const now = at(10, 13, 10), week = iso(now + 5 * 86400000), full = agyBucket('new-weekly', 'weekly', 0, week)
  for (const event of [agyAnswer([full]), agyAnswer([agyBucket('gemini-weekly', 'weekly', undefined, week)]), agyAnswer([agyBucket('3p-weekly', 'weekly', 0, week)]), agyAnswer([null, {}]), agyAnswer(), {}, null, 'text',
    { command: { name: 'usage' } }, { command: { name: 'usage', data: { groups: [null, { buckets: 'none' }] } } }, { ...agyAnswer([agyBucket('gemini-weekly', 'weekly', 0, week)]), command: { name: 'models' } },
    { event: 'result', result: { status: 'SUCCESS', usage: { input_tokens: 1, total_tokens: 2 } } }]) assert.equal(reportedUsage('agy', event, now), null)
  // Beside the own group each of them is left out.
  const own = agyBucket('gemini-weekly', 'weekly', 0.8, week)
  assert.deepEqual(reportedUsage('agy', agyAnswer([own, agyBucket('gemini-5h', '5h')], [full], [agyBucket('3p-5h', '5h')]), now), { percent: 20, resetAt: week, windows: [{ spanMs: 7 * 86400000, percent: 20, resetAt: week }] })
  assert.deepEqual(usageStatement(null, 'agy', { now }), { usage: null, usageReason: 'tool-reports-none' })
})

test('the groups of a figure are kept with it, and an unknown group, an invalid share and other fields are dropped', async () => {
  const now = at(10, 13, 10), week = iso(now + 5 * 86400000), files = new Map()
  const fs = { readFile: async (file) => { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file) }, writeFile: async (file, text) => { files.set(file, text) },
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) }, mkdir: async () => {}, rm: async (file) => { files.delete(file) } }
  const window = { spanMs: 7 * 86400000, percent: 40, resetAt: week }, group = { id: '3p', families: ['haiku', 'sonnet', 'opus', 'fable', 'gpt'], percent: 40, resetAt: week, windows: [window] }
  const figure = (groups, account = 'team', tool = 'agy') => ({ tool, account, percent: 10, resetAt: week, at: iso(now), windows: [{ ...window, percent: 10 }], groups })
  const written = await recordUsages('runtime', [figure([{ ...group, plan: 'max', windows: [{ ...window, owner: 'acct-1' }, { percent: 140 }] }, { ...group, id: 'new' }]),
    figure([{ ...group, percent: 140 }], 'over'), figure('none', 'text'), figure([group], 'team', 'claude')], { fs })
  assert.deepEqual(written.map(({ tool, account, groups }) => [tool, account, groups]), [['agy', 'team', [group]], ['agy', 'over', undefined], ['agy', 'text', undefined], ['claude', 'team', undefined]])
  assert.deepEqual((await readLimits('runtime', { fs })).usage['agy/team'], (({ tool, account, ...seen }) => seen)(figure([group])))
})

test('a Codex figure is the fullest window of an app-server rate-limit reply, and a session event gives none', () => {
  const now = at(10, 13, 10), reset = Math.floor(now / 1000) + 3600, soon = reset - 1800
  const window = (usedPercent, resetsAt, windowDurationMins = 10080) => ({ usedPercent, windowDurationMins, resetsAt })
  const answer = (rateLimits, more = {}) => ({ id: 2, result: { rateLimits, accountId: 'acct-test', ...more } })
  assert.deepEqual(reportedFigure('codex', answer({ primary: null, secondary: window(41, reset) }), now), { percent: 41, resetAt: iso(reset * 1000) })
  assert.deepEqual(reportedFigure('codex', answer({ primary: window(72, soon, 300), secondary: window(41, reset) }), now), { percent: 72, resetAt: iso(soon * 1000) })
  // a window past its reset says nothing; one without a reset has a figure and no time.
  assert.deepEqual(reportedFigure('codex', answer({ primary: window(99, Math.floor(now / 1000) - 1, 300), secondary: window(12, reset) }), now), { percent: 12, resetAt: iso(reset * 1000) })
  assert.deepEqual(reportedFigure('codex', answer({ primary: window(30, null, null), secondary: null }), now), { percent: 30, resetAt: null })
  // the windows of one model are not the tool's.
  assert.equal(reportedUsage('codex', answer({ primary: null, secondary: null }, { rateLimitsByLimitId: { 'model-test': { primary: window(100, reset) } } }), now), null)
  for (const event of [{ id: 2, error: { code: -32600, message: 'not signed in' } }, { id: 2, result: {} }, { id: 2, result: { rateLimits: null } },
    { type: 'turn.completed', usage: { input_tokens: 1 } }]) assert.equal(reportedUsage('codex', event, now), null)
})

test('a figure with a reset says when, and a Codex account that was never read keeps its reason', () => {
  const now = at(10, 13, 10), seen = iso(now - 60000), resetAt = iso(now + 3600000)
  const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: {
    'claude/backup': { percent: 81, resetAt, at: seen }, 'codex/team': { percent: 95, resetAt, at: seen }, 'codex/old': { percent: 20, at: iso(now - USAGE_TTL_MS) } } }))
  for (const [tool, account, usage] of [['claude', 'backup', 81], ['codex', 'team', 95]]) assert.deepEqual(usageStatement(store, tool, { account, now }), { usage, usageAt: seen, usageResetAt: resetAt })
  assert.deepEqual(usageStatement(store, 'codex', { account: 'team', now, since: now }), { usage: null, usageReason: 'no-report-yet' })
  assert.deepEqual(usageStatement(store, 'codex', { account: 'old', now }), { usage: null, usageReason: 'no-report-yet' })
  assert.deepEqual(usageStatement(store, 'codex', { account: 'spare', now }), { usage: null, usageReason: 'tool-reports-none' })
  assert.deepEqual(usageStatement(store, 'claude', { now }), { usage: null, usageReason: 'no-report-yet' })
})

test('a recorded Codex figure at the switch share moves the choice to the next account, and one under it or none does not', () => {
  const now = at(10, 13, 10)
  const catalog = { tools: [{ tool: 'codex', installed: true, status: 'ok', accounts: ['team', 'spare'].map(label => ({ label, loggedIn: true })) }], options: [] }
  const chosen = (percent) => {
    const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: percent === null ? {} : { 'codex/team': { percent, resetAt: iso(now + 3600000), at: iso(now - 60000) } } }))
    return routeAgent({ policy: { tools: ['codex'], switchAt: 90 }, catalog, usage: routingUsage(store, ['codex'], now) }).chosen.account
  }
  assert.deepEqual([chosen(90), chosen(97), chosen(89.9), chosen(null)], ['spare', 'spare', 'team', 'team'])
})

test('dispatches that reuse one catalog order its accounts by the pace of the limits each one reads', () => {
  const now = at(10, 13, 10), day = 86400000
  const week = (percent, resetAt = iso(now + 2 * day)) => ({ percent, resetAt, at: iso(now), windows: [{ spanMs: 7 * day, percent, resetAt }] })
  // The rows carry the pace of the moment the catalog was built: first 40, second 30.
  const catalog = { tools: [{ tool: 'claude', installed: true, status: 'ok', accounts: [{ label: 'first', loggedIn: true, pace: 40 }, { label: 'second', loggedIn: true, pace: 30 }] }], options: [] }
  const chosen = (usage) => {
    const { held, usage: share, pace } = routingLimits(limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage })), ['claude'], now)
    assert.deepEqual(held, [])
    return routeAgent({ policy: { tools: ['claude'], switchAt: 90 }, catalog, usage: share, pace }).chosen.account
  }
  // Both stay under the switch; only their order turns over between the two dispatches.
  assert.deepEqual([chosen({ 'claude/first': week(20), 'claude/second': week(40) }), chosen({ 'claude/first': week(70), 'claude/second': week(40) })], ['first', 'second'])
  // A figure whose reset passed leaves the account without a pace now, whatever its row says.
  assert.equal(chosen({ 'claude/first': week(20, iso(now - 1)), 'claude/second': week(40) }), 'second')
})

test('every reported window is stored with its percent and reset beside the fullest one', async () => {
  const now = Math.floor(Date.now() / 1000) * 1000, hour = 3600000, day = 24 * hour, soon = iso(now + 2 * hour), week = iso(now + 3 * day)
  const seconds = (text) => Date.parse(text) / 1000
  const claude = reportedUsage('claude', { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
    five_hour: { utilization: 0.72, resetsAt: seconds(soon) }, seven_day: { utilization: 0.41, resetsAt: seconds(week) }, seven_day_opus: { utilization: 1, resetsAt: seconds(week) } } } }, now)
  const windows = [{ spanMs: 5 * hour, percent: 72, resetAt: soon }, { spanMs: 7 * day, percent: 41, resetAt: week }]
  assert.deepEqual(claude, { percent: 72, resetAt: soon, windows })
  const row = (kind, percent, resets_at) => ({ kind, percent, resets_at })
  assert.deepEqual(reportedUsage('claude', { type: 'assistant', usage_report: { rate_limits: { limits: [row('session', 72, soon), row('weekly_all', 41, week), row('weekly_scoped', 100, week)] } } }, now).windows, windows)
  const codex = reportedUsage('codex', { id: 2, result: { rateLimits: { primary: { usedPercent: 72, windowDurationMins: 300, resetsAt: seconds(soon) }, secondary: { usedPercent: 41, resetsAt: seconds(week) } } } }, now)
  assert.deepEqual(codex.windows, [windows[0], { spanMs: null, percent: 41, resetAt: week }])
  const files = new Map()
  const fs = { readFile: async (name) => { if (!files.has(name)) throw new Error('missing'); return files.get(name) }, writeFile: async (name, text) => { files.set(name, text) },
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) }, mkdir: async () => {}, rm: async (name) => { files.delete(name) } }
  const directory = path.join('repo', 'runtime'), at = iso(now)
  assert.deepEqual(await recordUsage(directory, { tool: 'claude', account: 'backup', ...claude, at }, { fs }), { percent: 72, resetAt: soon, at, windows })
  const store = await readLimits(directory, { fs })
  assert.deepEqual(store.usage['claude/backup'], { percent: 72, resetAt: soon, at, windows })
  assert.equal(usageShare(store, 'claude', now, 'backup'), 72)
  assert.deepEqual(usageStatement(store, 'claude', { account: 'backup', now }), { usage: 72, usageAt: at, usageResetAt: soon })
})

test('an account\'s pace is what its longest window has left over the time until that window resets', () => {
  const now = at(10, 13, 10), hour = 3600000, day = 24 * hour, seen = iso(now)
  const week = (percent, left, more = []) => ({ percent: Math.max(percent, ...more.map((window) => window.percent)), resetAt: iso(now + left), at: seen,
    windows: [...more, { spanMs: 7 * day, percent, resetAt: left === null ? null : iso(now + left) }] })
  const short = { spanMs: 5 * hour, percent: 90, resetAt: iso(now + hour) }
  const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: {
    'claude/near': week(60, 2 * day), 'claude/fresh': week(2, 7 * day), 'claude/busy': { ...week(60, 2 * day, [short]), resetAt: short.resetAt },
    'claude/open': { percent: 30, resetAt: null, at: seen, windows: [short, { spanMs: 7 * day, percent: 30, resetAt: null }] },
    'claude/past': { percent: 90, resetAt: short.resetAt, at: seen, windows: [short, { spanMs: 7 * day, percent: 30, resetAt: iso(now - 1) }] },
    'claude/unknown': { percent: 90, resetAt: short.resetAt, at: seen, windows: [{ ...short, spanMs: null }] },
    'claude/old': { percent: 30, resetAt: iso(now + day), at: seen }, 'claude/default': week(50, day) } }))
  assert.equal(PACE_UNIT_MS, day)
  assert.deepEqual(accountPace(store, 'claude', 'near', now), { pace: 20, unused: 40, resetAt: iso(now + 2 * day) })
  assert.deepEqual(accountPace(store, 'claude', 'fresh', now), { pace: 14, unused: 98, resetAt: iso(now + 7 * day) })
  // a shorter window sets the figure and not the pace.
  assert.equal(usageShare(store, 'claude', now, 'busy'), 90)
  assert.equal(accountPace(store, 'claude', 'busy', now).pace, 20)
  for (const account of ['open', 'past', 'unknown', 'old', 'none']) assert.equal(accountPace(store, 'claude', account, now), null, account)
  assert.equal(accountPace(store, 'codex', 'default', now), null)
  // After the short window reset the long one is the figure, and the pace goes on. With both reset there is neither.
  const later = now + 2 * day - 2 * hour
  assert.deepEqual([usageShare(store, 'claude', later, 'busy'), accountPace(store, 'claude', 'busy', later)], [60, { pace: 480, unused: 40, resetAt: iso(now + 2 * day) }])
  assert.deepEqual([usageShare(store, 'claude', now + 2 * day, 'busy'), accountPace(store, 'claude', 'busy', now + 2 * day)], [null, null])
  assert.deepEqual(routingPace(store, ['claude', 'codex'], now), { claude: 50, codex: null, 'claude/near': 20, 'claude/fresh': 14, 'claude/busy': 20,
    'claude/open': null, 'claude/past': null, 'claude/unknown': null, 'claude/old': null, 'claude/default': 50 })
})

test('recordUsages: figures read elsewhere give an account a pace, the later read stands and the rest of the record is kept', async () => {
  const now = at(10, 13, 10), day = 86_400_000, week = iso(now + 5 * day), files = new Map()
  const fs = { readFile: async (file) => { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file) }, writeFile: async (file, text) => { files.set(file, text) },
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) }, mkdir: async () => {}, rm: async (file) => { files.delete(file) } }
  const runtime = path.join('repo', 'runtime'), file = path.join(runtime, 'limits.json')
  const windows = (percent) => [{ spanMs: 7 * day, percent, resetAt: week }]
  const block = { tool: 'codex', account: 'default', reason: 'usage-limit', resetAt: iso(now + 3600000), since: iso(now), at: iso(now), source: 'reported', hits: 1 }
  files.set(file, JSON.stringify({ schemaVersion: 1, entries: [block], readDay: '2026-11-13',
    usage: { 'claude/default': { percent: 50, resetAt: week, at: iso(now), windows: windows(50) } } }))
  const catalog = { tools: [{ tool: 'claude', installed: true, status: 'ok', accounts: ['spare', 'default'].map(label => ({ label, loggedIn: true })) }], options: [] }
  const chosen = async () => {
    const store = await readLimits(runtime, { fs })
    return routeAgent({ policy: { tools: ['claude'], switchAt: 90 }, catalog, ...routingLimits(store, ['claude'], now) }).chosen.account
  }
  // Known to the reader alone: no figure here, so it stands after the account with a pace although registered first.
  assert.equal(routingPace(await readLimits(runtime, { fs }), ['claude'], now)['claude/spare'], undefined)
  assert.equal(await chosen(), 'default')
  const figure = { tool: 'claude', account: 'spare', percent: 10, resetAt: week, at: iso(now + 1000), windows: windows(10) }
  const written = await recordUsages(runtime, [{ ...figure, plan: 'max', accountId: 'acct-1', source: 'server' },
    { tool: 'claude', account: 'spare', percent: 99, resetAt: week, at: iso(now - 5000), windows: windows(99) },
    { tool: 'claude', percent: 1, at: iso(now - 1) }, { tool: 'claude', account: 'bad', percent: 140, at: iso(now) }, { account: 'nameless', percent: 1, at: iso(now) }], { fs })
  assert.deepEqual(written, [figure])
  const store = await readLimits(runtime, { fs })
  assert.deepEqual(routingPace(store, ['claude'], now), { claude: 10, 'claude/default': 10, 'claude/spare': 18 })
  assert.equal(await chosen(), 'spare')
  // Nothing beyond the four kept parts is stored; blocks and the day mark are as they were.
  const kept = JSON.parse(files.get(file))
  assert.deepEqual(kept.usage['claude/spare'], { percent: 10, resetAt: week, at: iso(now + 1000), windows: windows(10) })
  assert.deepEqual(kept.usage['claude/default'], { percent: 50, resetAt: week, at: iso(now), windows: windows(50) })
  assert.deepEqual([kept.entries, kept.readDay, Object.keys(kept.usage).sort()], [[block], '2026-11-13', ['claude', 'claude/default', 'claude/spare']])
  // The later read stands whichever was written first; an earlier one changes nothing, the file included.
  const before = files.get(file)
  assert.deepEqual(await recordUsages(runtime, [{ ...figure, percent: 70, at: iso(now) }], { fs }), [])
  assert.equal(await recordUsage(runtime, { ...figure, percent: 70, at: iso(now) }, { fs }), null)
  assert.equal(files.get(file), before)
  const later = { ...figure, percent: 30, at: iso(now + 9000), windows: windows(30) }
  assert.deepEqual(await recordUsages(runtime, [later, { ...figure, percent: 20, at: iso(now + 4000) }], { fs }), [later])
  assert.deepEqual(await recordUsages(runtime, [{ ...figure, tool: 'codex', percent: 20, at: iso(now + 4000) }, { ...later, tool: 'codex' }], { fs }), [{ ...later, tool: 'codex' }])
  const end = await readLimits(runtime, { fs })
  assert.deepEqual([end.usage['claude/spare'].percent, end.usage['codex/spare'].percent, end.entries.length, end.readDay], [30, 30, 1, '2026-11-13'])
})

const recordOf = (usage, entries = []) => limitStore(JSON.stringify({ schemaVersion: 1, entries, usage }))
const OTHERS = ['haiku', 'sonnet', 'opus', 'fable', 'gpt'], OWN = ['hydrogen', 'helium', 'neon', 'carbon']

test('after one window reset the fullest of the others is the figure of the account and of the group, with its own reset', () => {
  const now = at(10, 13, 10), hour = 3600000, seen = iso(now), soon = iso(now + hour), later = iso(now + 72 * hour)
  const figure = { percent: 100, resetAt: soon, windows: [{ spanMs: 5 * hour, percent: 100, resetAt: soon }, { spanMs: 168 * hour, percent: 96, resetAt: later }] }
  const store = recordOf({ 'agy/default': { ...figure, at: seen, groups: [{ id: '3p', families: OTHERS, ...figure }] }, 'agy/team': { percent: 100, resetAt: soon, at: seen, groups: [{ id: '3p', percent: 100, resetAt: soon }] } })
  const read = (time) => [routingUsage(store, ['agy'], time)['agy/default'], routingGroups(store, time)['agy/default']?.['3p'], usageStatement(store, 'agy', { now: time }).usageResetAt]
  assert.deepEqual([now, now + hour, now + 72 * hour].map(read), [[100, 100, soon], [96, 96, later], [null, undefined, undefined]])
  assert.deepEqual([activeLimits(store, now + hour), accountStatement(store, 'agy', 'default', now + hour).groups], [[], [{ id: '3p', families: OTHERS, usage: 96, usageAt: seen, usageResetAt: later }]])
  // Without the windows only the fullest one is known.
  assert.deepEqual([usageShare(store, 'agy', now + hour, 'team'), routingGroups(store, now + hour)['agy/team']], [null, undefined])
})

test('the first release is the earliest reset after which something can run, with the limits that held it', () => {
  const now = at(10, 13, 10), limit = (tool, hours, extra = {}) => ({ tool, account: 'default', reason: 'usage-limit', resetAt: iso(now + hours * 3600000), ...extra })
  const group = { family: OTHERS.join('+'), families: OTHERS }, tool = limit('claude', 4), opus = limit('claude', 1, { family: 'opus' }), team = limit('claude', 5, { account: 'team' }), other = limit('agy', 2, group), own = limit('agy', 3, { families: OWN, own: true })
  const route = (...combinations) => (held) => combinations.find((option) => !held.some((entry) => entry.account === (option.account ?? 'default') && limitHolds(entry, option))) ?? null
  const all = [tool, opus, team, other, own]
  // Its own limit ends first and the one on its tool holds on.
  assert.deepEqual(firstRelease(all, route({ tool: 'claude', model: 'opus' })), [tool])
  assert.deepEqual(firstRelease(all, route({ tool: 'claude', model: 'opus' }, { tool: 'claude', model: 'opus', account: 'team' }, { tool: 'agy', model: 'gemini-neon' })), [own])
  assert.deepEqual(firstRelease(all, route({ tool: 'agy', model: 'claude-opus-5-5' })), [other])
  // Another limit with the same reset is not named. No reset helps what no limit stops.
  assert.deepEqual(firstRelease([...all, limit('codex', 2)], route({ tool: 'agy', model: 'claude-opus-5-5' })), [other])
  assert.deepEqual([firstRelease(all, () => null), firstRelease([], () => null)], [[], []])
})

test('a full window counts as a limit of its account until it resets, in the form of a recorded one', () => {
  const now = at(10, 13, 10), hour = 3600000, seen = iso(now - 60000), soon = iso(now + hour), later = iso(now + 30 * hour)
  const window = (percent, resetAt) => ({ spanMs: null, percent, resetAt })
  const held = (usage, entries, time = now) => activeLimits(recordOf(usage, entries), time).map(({ tool, account, reason, resetAt, source }) => [tool, account, reason, resetAt, source])
  for (const tool of ['claude', 'codex', 'agy']) {
    const usage = { [`${tool}/team`]: { percent: 100, resetAt: soon, at: seen }, [tool]: { percent: 99.9, resetAt: soon, at: seen } }
    assert.deepEqual(held(usage), [[tool, 'team', 'usage-limit', soon, 'reported']])
    assert.deepEqual(held(usage, [], now + hour), [])
  }
  // Without a reset time it counts as long as the figure does.
  const open = { 'codex/team': { percent: 100, at: seen } }
  assert.deepEqual(held(open), [['codex', 'team', 'usage-limit', iso(Date.parse(seen) + USAGE_TTL_MS), 'estimated']])
  assert.deepEqual(held(open, [], Date.parse(seen) + USAGE_TTL_MS), [])
  // Of two full windows the account waits for the last one. A window that is not full or has reset holds nothing.
  const two = (long) => ({ 'claude/team': { percent: 100, resetAt: soon, at: seen, windows: [window(100, soon), window(long, later)] } })
  assert.deepEqual([held(two(100)), held(two(100), [], now + hour), held(two(80)), held(two(80), [], now + hour)].map((rows) => rows.map((row) => row[3])), [[later], [later], [soon], []])
  // One entry for a recorded limit and a full window of the same account, with the later reset.
  const limit = (resetAt, extra = {}) => ({ tool: 'claude', account: 'team', reason: 'rate-limit', resetAt, since: seen, at: seen, source: 'estimated', hits: 1, ...extra })
  const full = { 'claude/team': { percent: 100, resetAt: soon, at: seen } }
  assert.deepEqual(held(full, [limit(iso(now + 60000))]), [['claude', 'team', 'usage-limit', soon, 'reported']])
  assert.deepEqual(held(full, [limit(later)]), [['claude', 'team', 'rate-limit', later, 'estimated']])
  assert.deepEqual(held(full, [limit(later, { family: 'opus' })]).map((row) => row[3]), [later, soon])
  // The record itself holds the recorded limits alone.
  assert.deepEqual(noteLimit(recordOf(full), { kind: 'usage-limit', tool: 'codex' }, now).entries.map(({ tool }) => tool), ['codex'])
})

test('with every account full the caller waits for the earliest reset, as for a limit that a session met', () => {
  const now = at(10, 13, 10), hour = 3600000, tools = ['claude', 'codex', 'agy']
  const full = (hours, group) => ({ percent: 100, resetAt: iso(now + hours * hour), at: iso(now), ...(group ? { groups: [{ id: '3p', percent: 100, resetAt: iso(now + group * hour) }] } : {}) })
  const accounts = ['default', 'team'].map((label) => ({ label, loggedIn: true }))
  const catalog = { tools: tools.map((tool) => ({ tool, installed: true, status: 'ok', accounts })), options: [] }
  const usage = { 'claude/default': full(5), 'claude/team': full(4), 'codex/default': full(3), 'codex/team': full(6), 'agy/default': full(7, 8), 'agy/team': full(9, 2.5) }
  const answer = (store) => {
    const { held, ...rest } = routingLimits(store, tools, now)
    return { held, routed: routeAgent({ policy: { tools, switchAt: 90 }, catalog, ...rest, blocked: limitBlocks(held) }) }
  }
  const { held, routed } = answer(recordOf(usage))
  assert.equal(routed.chosen, null)
  assert.deepEqual([...new Set(routed.skipped.map(({ reason }) => reason))], ['usage-limit'])
  assert.equal(earliestReset(held), now + 2.5 * hour)
  assert.match(limitHint(held, now), /^agy\/team\/haiku\+sonnet\+opus\+fable\+gpt 12:30·codex 13:00·claude\/team 14:00·/)
  // The same accounts at limits that sessions met: the same targets and resets.
  let met = recordOf({})
  for (const [key, seen] of Object.entries(usage)) {
    const [tool, account] = key.split('/')
    for (const [model, { resetAt }] of [[null, seen], ...(seen.groups ?? []).map((group) => ['claude-opus-5-5', group])]) {
      const reset = Math.floor(Date.parse(resetAt) / 1000)
      const events = tool === 'claude' ? [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: reset } }]
        : tool === 'codex' ? [{ type: 'error', message: 'usage limit', resets_at: reset }]
          : [{ event: 'result', result: { status: 'ERROR', error: `Quota: RESOURCE_EXHAUSTED, limit reached|${reset}` } }]
      met = noteLimit(met, { ...classifyFailure({ tool, model, events }, { now }), account }, now)
    }
  }
  const targets = (entries) => limitBlocks(entries).map((block, index) => [block, entries[index].resetAt])
  assert.deepEqual(targets(answer(met).held), targets(held))
})

test('a limit that an agy session met holds the group of its model alone', async () => {
  const now = at(10, 13, 10), files = new Map(), resetAt = iso(now + 3600000)
  const fs = { readFile: async (file) => { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file) }, writeFile: async (file, text) => { files.set(file, text) },
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) }, mkdir: async () => {}, rm: async (file) => { files.delete(file) } }
  const met = (model) => classifyFailure({ tool: 'agy', model, events: [{ event: 'result', result: { status: 'ERROR', error: 'RESOURCE_EXHAUSTED: wait until quota resets in 1h' } }] }, { now })
  const other = { family: OTHERS.join('+'), families: OTHERS }, own = { families: OWN, own: true }
  const of = ({ scope, family, families, own: mine }) => [scope, { ...(family ? { family } : {}), families, ...(mine ? { own: mine } : {}) }]
  for (const model of ['claude-opus-5-5', 'gpt-oss-120b']) assert.deepEqual(of(met(model)), ['family', other], model)
  // Its own models, its own setting and a model without a family word.
  for (const model of ['gemini-neon', null, 'gemini-pro-orchestrator']) assert.deepEqual(of(met(model)), ['tool', own], String(model))
  assert.deepEqual([...OTHERS, ...OWN].sort(), [...Object.keys(TIERS.agy), 'gpt'].sort())
  assert.equal(classifyFailure({ tool: 'agy', model: 'claude-opus-5-5', events: [{ event: 'result', result: { status: 'ERROR', error: 'not signed in' } }] }).families, undefined)

  const recorded = await recordLimit('runtime', { ...parseFailure(failureLine(met('claude-opus-5-5'))), account: 'team' }, { fs, now })
  assert.deepEqual([recorded.account, recorded.family, recorded.families, recorded.resetAt], ['team', other.family, OTHERS, resetAt])
  const runs = async (model) => routeAgent({ policy: { tools: ['agy'], switchAt: 90 }, explicit: { tool: 'agy', model },
    catalog: { tools: [{ tool: 'agy', installed: true, status: 'ok', accounts: [{ label: 'team', loggedIn: true }] }], options: [] }, blocked: limitBlocks(activeLimits(await readLimits('runtime', { fs }), now)) }).chosen !== null
  const all = async () => [await runs('claude-opus-5-5'), await runs('claude-sonnet-5-5'), await runs('gemini-neon'), await runs(null)]
  assert.deepEqual(await all(), [false, false, true, true])
  assert.equal(await runs('gpt-oss-120b'), false, 'a GPT model counts in the windows of the other makers')
  // A limit on the own group is a second one. Both hold until their resets.
  assert.equal((await recordLimit('runtime', { ...met(null), account: 'team' }, { fs, now })).own, true)
  assert.deepEqual([(await readLimits('runtime', { fs })).entries.length, await all()], [2, [false, false, false, false]])
})

test('the five-hour share is the percent of the running window of five hours, and no other window gives one', () => {
  const now = at(10, 13, 10), hour = 3600000, fiveHours = 5 * hour, week = 7 * 24 * hour
  const window = (spanMs, percent, resetAt = iso(now + hour)) => ({ spanMs, percent, resetAt })
  const figure = (...windows) => ({ percent: 95, resetAt: iso(now + 24 * hour), at: iso(now), windows })
  const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: {
    'claude/default': figure(window(fiveHours, 40), window(week, 95)),
    'claude/weekly': figure(window(week, 95)),
    'claude/bare': { percent: 95, resetAt: null, at: iso(now) },
    'claude/open': figure(window(fiveHours, 30, null)),
    'claude/twice': figure(window(fiveHours, 20), window(fiveHours, 70)),
    'agy/default': { ...figure(window(fiveHours, 15)), groups: [{ id: '3p', percent: 99, resetAt: iso(now + hour), windows: [window(fiveHours, 99)] }] },
  } }))
  assert.equal(fiveHourShare(store, 'claude', 'default', now), 40)
  assert.equal(fiveHourShare(store, 'claude', 'twice', now), 70, 'the fullest of several')
  assert.equal(fiveHourShare(store, 'agy', 'default', now), 15, 'a window of a group of models does not count')
  for (const account of ['weekly', 'bare', 'none']) assert.equal(fiveHourShare(store, 'claude', account, now), null, account)
  assert.equal(fiveHourShare(store, 'claude', 'default', now + hour), null, 'after its reset')
  // A window without a reset counts as long as its figure does.
  assert.deepEqual([fiveHourShare(store, 'claude', 'open', now + USAGE_TTL_MS - 1), fiveHourShare(store, 'claude', 'open', now + USAGE_TTL_MS)], [30, null])
  const shares = { claude: 40, codex: null, agy: 15, 'claude/default': 40, 'claude/weekly': null, 'claude/bare': null, 'claude/open': 30, 'claude/twice': 70, 'agy/default': 15 }
  assert.deepEqual(routingFiveHour(store, ['claude', 'codex', 'agy'], now), shares)
  assert.deepEqual(routingLimits(store, ['claude', 'codex', 'agy'], now).fiveHour, shares)
})
