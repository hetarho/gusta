import { readFile, writeFile, rename, mkdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { modelFamily, TIERS } from './agent-catalog.mjs'
import { git } from './workspace.mjs'

// Why an AI tool's headless run failed, read from what its adapter kept (no model call, no I/O): a usage
// limit (the tool, or one model family, is out until a reset), a rate limit, an overload, a sign-in
// problem, or anything else. Runners move a unit to the next allowed combination on the first two
// (recorded in limits.json, shared by every worktree of the clone), retry an overload once, drop a tool
// that needs a login for the run, and count none of them as a failed unit.
export const FAILURE_KINDS = ['usage-limit', 'rate-limit', 'overloaded', 'auth', 'other']
// The kinds runners fall back on instead of counting a failure; the first two are recorded blocks.
export const LIMIT_KINDS = ['usage-limit', 'rate-limit', 'overloaded', 'auth']
export const BLOCKING = ['usage-limit', 'rate-limit']
// The adapter's exit code for a classified failure (EX_TEMPFAIL), with one {"failure":{...}} stdout line.
export const LIMIT_EXIT = 75
// No reset in the message: 30 minutes, doubled for a target blocked on a guess within a day, up to 5 hours.
export const GUESS_MS = 30 * 60000
export const MAX_GUESS_MS = 5 * 3600000
const REMEMBER_MS = 24 * 3600000
// An overload is retried once on the same combination after this pause.
export const OVERLOAD_RETRY_MS = 30000
// Waiting for a reset checks the stop file, configuration requests and the deadline this often.
export const LIMIT_POLL_MS = 60000
// A usage observation that names no reset counts this long.
export const USAGE_TTL_MS = MAX_GUESS_MS

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const USAGE = /hit your (?:[\w-]+ )?(?:usage )?limit|usage limit|usage_limit_reached|quota_exceeded|insufficient_quota|exceeded your (?:current )?quota|credit balance is too low|billing_error|out of (?:credits|extra usage)|wait until quota resets|resource[_ ]exhausted/i
// Message words only (a bare status number could be anything in a stderr tail); structured status codes
// are read from the events above.
const AUTH = /not logged in|not signed in|please (?:run )?\/?log ?in\b|log ?in again|invalid (?:api|x-api) key|invalid_api_key|authentication[_ ](?:error|failed)|401 unauthori[sz]ed|(?:oauth |access |refresh )?token (?:has )?(?:expired|been revoked)|invalid_grant/i
const RATE = /rate[ _-]?limit|too many requests/i
const OVERLOAD = /overloaded|server is busy|temporarily unavailable/i

// --- reset times -------------------------------------------------------------------------------
// Wall-clock fields read in a named zone, or the machine's local zone when none (or an unknown one).
function zoneOffset(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(ms).filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)]))
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000
}
const validZone = (timeZone) => { try { return Boolean(timeZone) && Boolean(new Intl.DateTimeFormat('en-US', { timeZone })) } catch { return false } }
function today(now, timeZone) {
  if (!timeZone) { const date = new Date(now); return { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() } }
  const shifted = new Date(now + zoneOffset(now, timeZone))
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() }
}
function wallClock({ year, month, day, hour, minute }, timeZone) {
  if (!timeZone) return new Date(year, month, day, hour, minute).getTime()
  const guess = Date.UTC(year, month, day, hour, minute)
  const first = guess - zoneOffset(guess, timeZone)
  return guess - zoneOffset(first, timeZone)
}
const hour24 = (hour, meridiem) => { const pm = /^p/i.test(meridiem ?? ''), am = /^a/i.test(meridiem ?? ''); return pm && hour < 12 ? hour + 12 : am && hour === 12 ? 0 : hour }
// A time of day (with an optional month and day) at or after now: a time already past today is tomorrow's,
// a date already past is next year's.
function nextWallClock({ month = null, day = null, year = null, hour, minute }, now, timeZone) {
  if (hour > 23 || minute > 59) return null
  const base = today(now, timeZone)
  if (month === null) {
    const at = wallClock({ ...base, hour, minute }, timeZone)
    return at > now ? at : wallClock({ ...base, day: base.day + 1, hour, minute }, timeZone)
  }
  const at = wallClock({ year: year ?? base.year, month, day, hour, minute }, timeZone)
  return at > now || year !== null ? at : wallClock({ year: base.year + 1, month, day, hour, minute }, timeZone)
}
const relative = (text) => {
  let ms = 0
  for (const [, count, unit] of text.matchAll(/(\d+)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b/gi)) ms += Number(count) * ({ d: 86400000, h: 3600000, m: 60000, s: 1000 })[unit[0].toLowerCase()]
  return ms || null
}
const month = (name) => name ? MONTHS.indexOf(name.slice(0, 3).toLowerCase()) : -1

// "resets 3:45pm", "resets Nov 18, 9am (Asia/Seoul)", "resets in 2h 5m" (Claude); "Try again at Nov 14, 2026
// 3:45 PM", "try again in 3 hours" (Codex). Local time unless the message names an IANA zone in parentheses.
export function parseResetText(text, now, { timeZone = null } = {}) {
  const value = String(text ?? '')
  const after = value.match(/\b(?:resets?|try again)\s+in\s+([^.·;\n]+)/i)
  if (after) { const ms = relative(after[1]); return ms ? now + ms : null }
  const match = value.match(/\b(?:resets?(?:\s+at)?|try again at|reset at|available again at)\s+(?:on\s+)?(?:([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+|UTC)\))?/i)
  if (!match) return null
  const [, monthName, day, year, hour, minute = '0', meridiem, zone] = match
  if (monthName && month(monthName) < 0) return null
  if (!monthName && !meridiem && !value.slice(match.index).match(/^\D*\d{1,2}:\d{2}/)) return null
  const zoneName = validZone(zone) ? zone : validZone(timeZone) ? timeZone : null
  return nextWallClock({ month: monthName ? month(monthName) : null, day: day ? Number(day) : null, year: year ? Number(year) : null, hour: hour24(Number(hour), meridiem), minute: Number(minute) }, now, zoneName)
}
// A reset the tool sent as a number (epoch seconds or milliseconds) or an ISO string.
export function resetValue(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value
  if (typeof value === 'string' && /^\d{9,13}$/.test(value)) return resetValue(Number(value))
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

// --- classification ----------------------------------------------------------------------------
const textOf = (value) => typeof value === 'string' ? value : value && typeof value === 'object' ? [value.message, value.error, value.result, value.code, value.type].map(textOf).filter(Boolean).join(' ') : ''
const familyIn = (tool, word) => word && Object.hasOwn(TIERS[tool] ?? {}, word.toLowerCase()) ? word.toLowerCase() : null
// Claude's rate_limit_info.rateLimitType: five_hour (session) and seven_day (weekly) are the whole tool's.
// null: some models' window whose family the event does not name.
const CLAUDE_WINDOWS = { seven_day_opus: 'opus', seven_day_sonnet: 'sonnet', seven_day_overage_included: null }
// The whole-tool rows of Claude's /usage report. Its other kinds belong to one model.
const CLAUDE_USAGE_KINDS = ['session', 'weekly_all']
// How long a window lasts, by its name in any source: the whole-tool windows of Claude and the windows of agy.
const FIVE_HOURS_MS = 5 * 3600_000, WEEK_MS = 7 * 86_400_000
const SPANS = { five_hour: FIVE_HOURS_MS, session: FIVE_HOURS_MS, seven_day: WEEK_MS, weekly_all: WEEK_MS, '5h': FIVE_HOURS_MS, weekly: WEEK_MS }
const spanOf = (name) => Object.hasOwn(SPANS, name) ? SPANS[name] : null
const listOf = (value) => Array.isArray(value) ? value : []
// The windows of one group of models in the answer of `agy usage --output-format json`: the buckets whose id starts
// with the group's.
const agyWindows = (answer, id) => answer?.command?.name !== 'usage' ? [] : listOf(answer.command.data?.groups).flatMap((group) => listOf(group?.buckets))
  .filter((bucket) => typeof bucket?.id === 'string' && bucket.id.startsWith(`${id}-`))
  .map((bucket) => [Number.isFinite(bucket.remaining_fraction) ? (1 - bucket.remaining_fraction) * 100 : null, bucket.reset_time, spanOf(bucket.window)])
// The windows that make an account's figure, as [percent, reset, spanMs], by tool. A span that is unknown is null.
// The sources: docs/design-notes.md "Usage source exploration".
const USAGE_WINDOWS = {
  claude(event) {
    if (event?.type === 'rate_limit_event') return Object.entries(event.rate_limit_info?.unifiedWindows ?? {})
      .filter(([name]) => !Object.hasOwn(CLAUDE_WINDOWS, name)).map(([name, window]) => [Number.isFinite(window?.utilization) ? window.utilization * 100 : null, window?.resetsAt, spanOf(name)])
    const rows = event?.type === 'assistant' ? event.usage_report?.rate_limits?.limits : null
    return Array.isArray(rows) ? rows.filter((row) => CLAUDE_USAGE_KINDS.includes(row?.kind)).map((row) => [row.percent, row.resets_at, spanOf(row.kind)]) : []
  },
  // The reply of `account/rateLimits/read` from `codex app-server`. `rateLimitsByLimitId` holds the windows of
  // single models, and a session event of `codex exec --json` carries token counts only.
  codex(event) {
    const limits = event?.result?.rateLimits
    return [limits?.primary, limits?.secondary].filter(Boolean).map((window) => [window.usedPercent, window.resetsAt, window.windowDurationMins > 0 ? window.windowDurationMins * 60_000 : null])
  },
  // agy has no whole-tool window: those of its own models stand for them.
  agy: (event) => agyWindows(event, 'gemini'),
}
// The groups of other makers' models with windows of their own, by tool and id: the family words of TIERS each one
// covers. A group that is missing here is not counted. `gpt` has no tier: it names the group of a model and ranks none.
const USAGE_GROUPS = { agy: { '3p': ['haiku', 'sonnet', 'opus', 'fable', 'gpt'] } }
// The family word that says which windows a model counts in: that of TIERS, else a word of a group.
const windowFamily = (tool, model) => modelFamily(tool, model) ?? Object.values(USAGE_GROUPS[tool] ?? {}).flat()
  .find((word) => !Object.hasOwn(TIERS[tool], word) && String(model ?? '').toLowerCase().split(/[^a-z0-9]+/).includes(word)) ?? null
// The group a model counts with, by id. null: the figure of its account, also for a model without a family word.
export function modelGroup(tool, model) {
  const family = windowFamily(tool, model)
  return Object.entries(USAGE_GROUPS[tool] ?? {}).find(([, families]) => families.includes(family))?.[0] ?? null
}
// What a limit on a group (null: on the figure of the account) holds. A tool without groups: all of it, {}. Else
// `families`, the family words of the models, with `own` for the tool's own ones, which stand for its own setting too.
// Another group also has a name in `family`, as a limit on one model family has: it leaves the rest of the tool.
function groupTarget(tool, id) {
  const groups = USAGE_GROUPS[tool]
  if (!groups) return {}
  if (id) return { family: groups[id].join('+'), families: groups[id] }
  const others = Object.values(groups).flat()
  return { families: Object.keys(TIERS[tool]).filter((family) => !others.includes(family)), own: true }
}
// Whether a limit or a block ({ tool, family?, families?, own?, model?, effort? }) holds a combination, whatever its account.
// A combination without a model (the tool's own setting) may run any family, so what is on its tool holds it. A group
// names the families of its models: only that of the tool's own models holds such a combination and a model without a
// family word.
export function limitHolds(limit, { tool, model = null, effort = null }) {
  if (limit.tool !== tool) return false
  const family = windowFamily(tool, model)
  if (limit.families) return family ? limit.families.includes(family) : Boolean(limit.own)
  return !model || ((!limit.model || limit.model === model) && (!limit.effort || limit.effort === effort) && (!limit.family || limit.family === family))
}
// Tools whose sessions report no figure: one comes only when the tool is asked (accountUsageReport).
const ASKED_ONLY = ['codex', 'agy']

// { percent 0-100, resetAt, windows } of a list of [percent, reset, spanMs]: the fullest window that still runs, and
// every window as { spanMs, percent, resetAt } (one past its reset stays the longest). null: none runs.
function fullestWindow(list, now) {
  let fullest = null
  const windows = []
  for (const [share, resetsAt, spanMs = null] of list) {
    if (!Number.isFinite(share) || share < 0) continue
    const reset = resetValue(resetsAt)
    const percent = Math.min(100, Math.round(share * 10) / 10), resetAt = reset === null ? null : new Date(reset).toISOString()
    windows.push({ spanMs, percent, resetAt })
    if (reset !== null && reset <= now) continue
    if (!fullest || percent > fullest.percent) fullest = { percent, resetAt }
  }
  return fullest && { ...fullest, windows }
}
// The share of its usage windows an event reports: the fullest window of the account's figure, every window of it, and
// as `groups` ({ id, families, percent, resetAt, windows }) those of other makers' models. null: no figure.
export function reportedUsage(tool, event, now = Date.now()) {
  const figure = fullestWindow(USAGE_WINDOWS[tool]?.(event) ?? [], now)
  if (!figure) return null
  const groups = Object.entries(USAGE_GROUPS[tool] ?? {}).map(([id, families]) => ({ id, families, ...fullestWindow(agyWindows(event, id), now) })).filter((group) => group.windows)
  return { ...figure, ...(groups.length ? { groups } : {}) }
}

// record: { tool, model?, events: parsed provider events the adapter kept, text: its stderr tail }.
// The answer: { kind, scope (tool|family for a block, tool for auth), tool, family?, families?, own?, model?, resetAt?,
// message }. A tool with windows by group of models has the group of the session's model at its limit (groupTarget).
export function classifyFailure({ tool, model = null, events = [], text = '' } = {}, { now = Date.now(), timeZone = null } = {}) {
  const list = (Array.isArray(events) ? events : []).filter((event) => event && typeof event === 'object')
  const messages = []
  let kind = null, family = null, reset = null, reported = false
  if (tool === 'claude') {
    const rejected = list.filter((event) => event.type === 'rate_limit_event' && event.rate_limit_info?.status === 'rejected').at(-1)?.rate_limit_info
    const result = list.filter((event) => event.type === 'result' && (event.is_error || String(event.subtype ?? '').startsWith('error'))).at(-1)
    const retry = list.filter((event) => event.type === 'system' && event.subtype === 'api_retry').at(-1)
    if (result) messages.push(textOf(result.result), ...(Array.isArray(result.errors) ? result.errors.map(textOf) : []), textOf(result.error))
    if (rejected) {
      kind = 'usage-limit'
      family = CLAUDE_WINDOWS[rejected.rateLimitType] ?? null
      reset = resetValue(rejected.resetsAt)
      reported = reset !== null
      messages.push(textOf(rejected.errorCode), rejected.rateLimitType ?? '')
    }
    if (!kind && result?.terminal_reason === 'blocking_limit') kind = 'usage-limit'
    const status = Number(result?.api_error_status ?? retry?.error_status)
    if (retry) messages.push(textOf(retry.error), textOf(retry.error_message))
    if (!kind && retry?.error === 'billing_error') kind = 'usage-limit'
    if (!kind && (retry?.error === 'authentication_failed' || status === 401 || status === 403)) kind = 'auth'
    if (!kind && (retry?.error === 'rate_limit' || status === 429)) kind = 'rate-limit'
    if (!kind && (retry?.error === 'overloaded' || status === 529)) kind = 'overloaded'
  } else if (tool === 'agy') {
    const result = list.filter((event) => event.event === 'result' && event.result?.status !== 'SUCCESS').at(-1)?.result
    if (result) messages.push(textOf(result.error))
  } else {
    const failed = list.filter((event) => ['turn.failed', 'error'].includes(event.type))
    for (const event of failed) {
      messages.push(textOf(event.error ?? event.message ?? event))
      const info = event.error && typeof event.error === 'object' ? event.error : event
      const seconds = Number(info.resets_in_seconds ?? info.resetsInSeconds)
      if (Number.isFinite(seconds) && seconds > 0) { reset = now + seconds * 1000; reported = true }
      else if (resetValue(info.resets_at ?? info.resetsAt)) { reset = resetValue(info.resets_at ?? info.resetsAt); reported = true }
    }
  }
  const said = messages.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
  const all = `${said} ${String(text ?? '')}`
  if (!kind) kind = USAGE.test(all) ? 'usage-limit' : AUTH.test(all) ? 'auth' : RATE.test(all) ? 'rate-limit' : OVERLOAD.test(all) ? 'overloaded' : 'other'
  // "You've hit your Opus limit": that family; session, weekly and usage limits are the whole tool's.
  if (kind === 'usage-limit' && !family) family = familyIn(tool, all.match(/hit your ([\w-]+) limit/i)?.[1])
  // An old format carries the epoch after a bar: "usage limit reached|1760000000".
  if (BLOCKING.includes(kind) && !reported) {
    reset = resetValue(all.match(/limit reached\|(\d{9,13})/i)?.[1]) ?? parseResetText(all, now, { timeZone })
  }
  const resetAt = reset !== null && reset > now ? new Date(reset).toISOString() : null
  const target = !BLOCKING.includes(kind) ? {} : USAGE_GROUPS[tool] ? groupTarget(tool, modelGroup(tool, family ?? model)) : family ? { family } : {}
  const message = (said || String(text ?? '').trim().split('\n').filter(Boolean).at(-1) || kind).slice(0, 300)
  return { kind, scope: BLOCKING.includes(kind) ? target.family ? 'family' : 'tool' : kind === 'auth' ? 'tool' : null, tool,
    ...target, ...(model ? { model } : {}), ...(resetAt && BLOCKING.includes(kind) ? { resetAt } : {}), message }
}

// The adapter's stdout line for a classified failure, and its reader (the last line of the output).
export const failureLine = (failure) => JSON.stringify({ failure })
export function parseFailure(output) {
  const last = String(output ?? '').trim().split('\n').at(-1)
  try {
    const failure = JSON.parse(last)?.failure
    return failure && FAILURE_KINDS.includes(failure.kind) && typeof failure.tool === 'string' ? failure : null
  } catch { return null }
}

// --- the shared block record -------------------------------------------------------------------
// <git common dir>/gusta/v1/limits.json: { schemaVersion, entries: [{ tool, account, family?, families?, own?, reason,
// resetAt, since, at, source: reported|estimated, guessMs?, hits, message? }], usage?: { <tool>/<account>: { percent, resetAt,
// at, windows?: [{ spanMs, percent, resetAt }], groups?: [{ id, families, percent, resetAt, windows }] } },
// readDay?: the local date of the last daily usage read }. Advisory like timings.json: a lost concurrent write costs
// one entry or observation, and an entry whose reset has passed no longer blocks anything.
export const limitsFile = (runtime) => path.join(runtime, 'limits.json')
export const accountKey = (tool, account = DEFAULT_ACCOUNT) => `${tool}/${account}`
export const limitKey = (entry) => `${accountKey(entry.tool, entry.account)}/${entry.family ?? (entry.own ? 'own' : '*')}`
export const limitTarget = (entry) => [entry.tool, entry.account !== DEFAULT_ACCOUNT && entry.account, entry.family].filter(Boolean).join('/')
const valid = (entry) => entry && typeof entry.tool === 'string' && BLOCKING.includes(entry.reason) && Number.isFinite(Date.parse(entry.resetAt))
const validShare = (seen) => Number.isFinite(seen?.percent) && seen.percent >= 0 && seen.percent <= 100
const validUsage = (seen) => validShare(seen) && Number.isFinite(Date.parse(seen.at))
const storeOf = (entries, usage, readDay) => ({ schemaVersion: 1, entries, ...(Object.keys(usage ?? {}).length ? { usage } : {}), ...(typeof readDay === 'string' && readDay ? { readDay } : {}) })
export function limitStore(text) {
  try {
    const store = JSON.parse(text)
    if (store?.schemaVersion !== 1 || !Array.isArray(store.entries)) return storeOf([])
    const usage = Object.create(null)
    for (const [key, seen] of Object.entries(store.usage ?? {})) {
      if (!validUsage(seen)) continue
      const id = key.includes('/') ? key : accountKey(key)
      if (!usage[id] || Date.parse(usage[id].at) <= Date.parse(seen.at)) usage[id] = seen
    }
    // Existing catalog consumers still read default observations by bare tool key.
    for (const key of Object.keys(usage)) {
      const [tool, account] = key.split('/')
      if (account === DEFAULT_ACCOUNT) Object.defineProperty(usage, tool, { value: usage[key] })
    }
    return storeOf(store.entries.filter(valid).map(entry => ({ ...entry, account: entry.account ?? DEFAULT_ACCOUNT })), usage, store.readDay)
  } catch { return storeOf([]) }
}
const usageSeen = (state, tool, account) => state?.usage?.[accountKey(tool, account)] ?? (account === DEFAULT_ACCOUNT ? state?.usage?.[tool] : null)
// When a window that was read at `at` stops counting: at its reset, or USAGE_TTL_MS after the read without one.
const countsUntil = (resetAt, at) => resetAt ? Date.parse(resetAt) : Date.parse(at) + USAGE_TTL_MS
// The fullest window that still counts of a figure read at `at`, as { percent, resetAt }: a window that reset leaves the
// others standing. null: none counts.
const countingWindow = ({ percent, resetAt, windows }, at, now) => [{ percent, resetAt }, ...usageWindows(windows)]
  .filter((window) => countsUntil(window.resetAt, at) > now).reduce((a, b) => a && a.percent >= b.percent ? a : b, null)
// What counts now of an account's figure. null without one.
const usageCounting = (state, tool, account, now) => {
  const seen = usageSeen(state, tool, account)
  return validUsage(seen) ? countingWindow(seen, seen.at, now) : null
}
// A tool's last reported percentage, null once it stopped counting.
export const usageShare = (state, tool, now = Date.now(), account = DEFAULT_ACCOUNT) => usageCounting(state, tool, account, now)?.percent ?? null
// What an account's row says: { usage: percent, usageAt, usageResetAt? } or { usage: null, usageReason }. A figure
// from before `since`, the account's sign-in, counts as none. A tool that is only asked says `no-report-yet` once it
// has answered for the account.
export function usageStatement(state, tool, { account = DEFAULT_ACCOUNT, now = Date.now(), since = null } = {}) {
  const counting = usageCounting(state, tool, account, now), seen = usageSeen(state, tool, account)
  if (counting && !(Date.parse(seen.at) < since)) return { usage: counting.percent, usageAt: seen.at, ...(counting.resetAt ? { usageResetAt: counting.resetAt } : {}) }
  const reports = Object.hasOwn(USAGE_WINDOWS, tool) && (!ASKED_ONLY.includes(tool) || validUsage(seen))
  return { usage: null, usageReason: reports ? 'no-report-yet' : 'tool-reports-none' }
}
// The time unit of a pace: percent of the longest window left unused per day until its reset.
export const PACE_UNIT_MS = 86_400_000
const validReset = (resetAt) => Number.isFinite(Date.parse(resetAt)) ? resetAt : null
const usageWindows = (list) => listOf(list).filter(validShare)
  .map(({ spanMs, percent, resetAt }) => ({ spanMs: Number.isFinite(spanMs) && spanMs > 0 ? spanMs : null, percent, resetAt: validReset(resetAt) }))
// The groups GUSTA knows for the tool, once each, with the families it knows for them.
const usageGroups = (tool, list) => Object.entries(USAGE_GROUPS[tool] ?? {}).flatMap(([id, families]) => {
  const group = listOf(list).find((item) => item?.id === id && validShare(item))
  return group ? [{ id, families, percent: group.percent, resetAt: validReset(group.resetAt), windows: usageWindows(group.windows) }] : []
})
// An account's pace as { pace, unused, resetAt }: the unused percent of its longest window per PACE_UNIT_MS left
// until that window resets. null without a current figure, without stored windows, or when the longest window
// (a window of unknown span never is) has no reset ahead. With the model of a group, the windows of that group count
// in place of the account's.
export function accountPace(store, tool, account = DEFAULT_ACCOUNT, now = Date.now(), model = null) {
  if (modelShare(store, tool, model, now, account) === null) return null
  const seen = usageSeen(store, tool, account), id = modelGroup(tool, model)
  const { windows } = id ? usageGroups(tool, seen.groups).find((group) => group.id === id) : seen
  const longest = usageWindows(windows).filter((window) => window.spanMs).reduce((a, b) => a && a.spanMs >= b.spanMs ? a : b, null)
  const left = longest?.resetAt ? Date.parse(longest.resetAt) - now : 0
  if (!(left > 0)) return null
  const unused = 100 - longest.percent
  return { pace: unused / (left / PACE_UNIT_MS), unused, resetAt: longest.resetAt }
}
// The used share of an account's whole-tool window of five hours while that window runs, the fullest of several. null
// without one.
export function fiveHourShare(store, tool, account = DEFAULT_ACCOUNT, now = Date.now()) {
  const seen = usageSeen(store, tool, account)
  if (!validUsage(seen)) return null
  const running = usageWindows(seen.windows).filter((window) => window.spanMs === FIVE_HOURS_MS && countsUntil(window.resetAt, seen.at) > now)
  return running.length ? Math.max(...running.map((window) => window.percent)) : null
}
// What `read(tool, account)` gives for every account, keyed by tool for the default one and by <tool>/<account>.
function perAccount(store, tools, read) {
  const figures = Object.fromEntries(tools.map(tool => [tool, read(tool, DEFAULT_ACCOUNT)]))
  for (const key of Object.keys(store?.usage ?? {})) {
    const [tool, account] = key.split('/')
    if (account) figures[key] = read(tool, account)
  }
  return figures
}
// One number of accountPace for every account, keyed like routingUsage, null = none. It carries those of the groups of
// models as `groups`, out of its keys: { <tool>/<account>: { <group id>: number or null } }.
function paceNumbers(store, tools, now, name) {
  const read = (tool, account, model) => accountPace(store, tool, account, now, model)?.[name] ?? null
  // A family word stands for a model of its group.
  const groups = Object.fromEntries(Object.keys(store?.usage ?? {}).map((key) => key.split('/')).filter(([tool]) => Object.hasOwn(USAGE_GROUPS, tool)).map(([tool, account = DEFAULT_ACCOUNT]) =>
    [accountKey(tool, account), Object.fromEntries(Object.entries(USAGE_GROUPS[tool]).map(([id, [family]]) => [id, read(tool, account, family)]))]))
  return Object.defineProperty(perAccount(store, tools, (tool, account) => read(tool, account)), 'groups', { value: groups })
}
export const routingPace = (store, tools, now) => paceNumbers(store, tools, now, 'pace')
// The five-hour share of every account, keyed like routingPace. null = no running window of five hours.
export const routingFiveHour = (store, tools, now) => perAccount(store, tools, (tool, account) => fiveHourShare(store, tool, account, now))
// The percent a session counts by: that of the group of its model, else the account's figure. null without one.
export function modelShare(store, tool, model, now = Date.now(), account = DEFAULT_ACCOUNT) {
  const group = modelGroup(tool, model)
  return group ? routingGroups(store, now)[accountKey(tool, account)]?.[group] ?? null : usageShare(store, tool, now, account)
}
// The percent of every group of models that still counts, as { <tool>/<account>: { <group id>: percent } }.
export function routingGroups(store, now) {
  const shares = {}
  for (const [key, seen] of Object.entries(store?.usage ?? {})) {
    if (!validUsage(seen)) continue
    const [tool, account] = key.split('/')
    const counting = usageGroups(tool, seen.groups).map((group) => [group.id, countingWindow(group, seen.at, now)?.percent]).filter(([, percent]) => percent !== undefined)
    if (counting.length) shares[accountKey(tool, account)] = Object.fromEntries(counting)
  }
  return shares
}
// The figure of every account. It carries routingGroups as `groups`, out of its keys, so that every dispatch that hands
// it to routeAgent hands in both.
export function routingUsage(store, tools, now) {
  const usage = perAccount(store, tools, (tool, account) => usageShare(store, tool, now, account))
  return Object.defineProperty(usage, 'groups', { value: routingGroups(store, now) })
}

// The full windows that still count, in the form of recorded limits: one entry for the figure of an account and one for
// each of its groups of models, until the last of its full windows resets.
function fullWindows(store, now) {
  return Object.entries(store.usage ?? {}).filter(([, seen]) => validUsage(seen)).flatMap(([key, seen]) => {
    const [tool, account = DEFAULT_ACCOUNT] = key.split('/')
    return [{ id: null, ...seen }, ...usageGroups(tool, seen.groups)].flatMap(({ id, percent, resetAt, windows }) => {
      const last = [{ percent, resetAt }, ...usageWindows(windows)].filter((window) => window.percent >= 100)
        .map((window) => ({ until: countsUntil(window.resetAt, seen.at), source: window.resetAt ? 'reported' : 'estimated' }))
        .reduce((a, b) => b.until > a.until ? b : a, { until: now })
      return last.until > now ? [{ tool, account, ...groupTarget(tool, id), reason: 'usage-limit', resetAt: new Date(last.until).toISOString(), since: seen.at, at: seen.at, source: last.source }] : []
    })
  })
}
// What nothing may start on now: the recorded limits and the full windows. Of the two on one target the later reset stands.
export function activeLimits(store, now) {
  const active = store.entries.filter((entry) => Date.parse(entry.resetAt) > now)
  for (const full of fullWindows(store, now)) {
    const index = active.findIndex((entry) => limitKey(entry) === limitKey(full))
    if (index < 0) active.push(full)
    else if (Date.parse(full.resetAt) > Date.parse(active[index].resetAt)) active[index] = full
  }
  return active
}
// What one dispatch routes by, from one read of the store at one time: a caller that reuses its catalog passes all of
// it, so the score counts the figures of now and not the pace on the catalog's rows. unused: the unused percent of the
// longest window, as pace.
export function routingLimits(store, tools, now) {
  const usage = routingUsage(store, tools, now)
  return { held: activeLimits(store, now), usage, groups: usage.groups, pace: routingPace(store, tools, now), unused: paceNumbers(store, tools, now, 'unused'), fiveHour: routingFiveHour(store, tools, now) }
}
// The models a limit or a failure is on: nothing for all of its tool and account.
export const modelsOf = ({ family, families, own }) => ({ ...(family ? { family } : {}), ...(families ? { families } : {}), ...(own ? { own } : {}) })
// The store after a usage or rate limit: the reset the tool named, else a guess that doubles while the
// same target keeps hitting its limit (remembered for a day after its reset).
export function noteLimit(store, failure, now) {
  if (!BLOCKING.includes(failure?.kind)) return store
  const entry = { tool: failure.tool, account: failure.account ?? DEFAULT_ACCOUNT, ...modelsOf(failure) }
  const previous = store.entries.find((item) => limitKey(item) === limitKey(entry) && Date.parse(item.resetAt) + REMEMBER_MS > now)
  const said = failure.resetAt && Date.parse(failure.resetAt) > now ? Date.parse(failure.resetAt) : null
  const guessMs = said ? null : previous?.guessMs ? Math.min(previous.guessMs * 2, MAX_GUESS_MS) : GUESS_MS
  const next = { ...entry, reason: failure.kind, at: new Date(now).toISOString(), resetAt: new Date(said ?? now + guessMs).toISOString(),
    since: previous && Date.parse(previous.resetAt) > now ? previous.since : new Date(now).toISOString(), source: said ? 'reported' : 'estimated',
    ...(guessMs ? { guessMs } : {}), hits: (previous?.hits ?? 0) + 1, ...(failure.message ? { message: String(failure.message).slice(0, 200) } : {}) }
  return storeOf([...store.entries.filter((item) => limitKey(item) !== limitKey(entry) && Date.parse(item.resetAt) + REMEMBER_MS > now), next], store.usage, store.readDay)
}
// What routeAgent must skip while these entries hold.
export const limitBlocks = (entries) => entries.map((entry) => ({ tool: entry.tool, account: entry.account ?? DEFAULT_ACCOUNT, ...modelsOf(entry), reason: entry.reason }))
export const earliestReset = (entries) => entries.length ? Math.min(...entries.map((entry) => Date.parse(entry.resetAt))) : null
// The limits whose reset lets a caller go on first: those that hold what it then runs, all with that reset. route(entries)
// answers what can run while these entries hold, null for nothing. []: no reset helps.
export function firstRelease(entries, route) {
  for (const resetAt of [...new Set(entries.map((entry) => Date.parse(entry.resetAt)))].sort((a, b) => a - b)) {
    const next = route(entries.filter((entry) => Date.parse(entry.resetAt) > resetAt))
    if (next) return entries.filter((entry) => Date.parse(entry.resetAt) === resetAt && (entry.account ?? DEFAULT_ACCOUNT) === (next.account ?? DEFAULT_ACCOUNT) && limitHolds(entry, next))
  }
  return []
}

const io = { readFile, writeFile, rename, mkdir, rm }
export async function readLimits(runtime, { fs = io } = {}) {
  return limitStore(await fs.readFile(limitsFile(runtime), 'utf8').catch(() => ''))
}
// The runtime directory of the clone a checkout belongs to; null outside Git.
export async function limitsRuntime(cwd) {
  const common = (await git(cwd, ['rev-parse', '--git-common-dir']).catch(() => ''))?.trim()
  return common ? path.join(path.resolve(cwd, common), 'gusta', 'v1') : null
}
// The limits record of the project at `root`, null outside Git. On a server with the two users it is read as the project
// user, whose file it is (ARCH-18).
export async function projectLimits(root) {
  const runtime = await limitsRuntime(root)
  return runtime ? readLimits(runtime) : null
}
// Several records as one: of two figures of one account, and of two limits on one target, the later one stands.
export function latestLimits(stores) {
  const usage = Object.create(null), limits = new Map()
  const time = entry => Date.parse(entry.at ?? entry.since ?? entry.resetAt)
  for (const store of stores) {
    for (const [key, entry] of Object.entries(store?.usage ?? {})) {
      const id = key.includes('/') ? key : accountKey(key)
      if (!usage[id] || time(entry) >= time(usage[id])) usage[id] = entry
    }
    for (const entry of store?.entries ?? []) {
      const id = limitKey(entry), previous = limits.get(id)
      if (!previous || time(entry) >= time(previous)) limits.set(id, entry)
    }
  }
  return { usage, entries: [...limits.values()] }
}
async function writeStore(runtime, store, fs) {
  await fs.mkdir(runtime, { recursive: true })
  const temporary = path.join(runtime, `limits.${randomUUID()}.tmp`)
  const usage = { ...store.usage }
  for (const [key, seen] of Object.entries(usage)) {
    const [tool, account] = key.split('/')
    if (account === DEFAULT_ACCOUNT) usage[tool] = seen
  }
  await fs.writeFile(temporary, `${JSON.stringify(storeOf(store.entries, usage, store.readDay), null, 2)}\n`)
  try { await fs.rename(temporary, limitsFile(runtime)) } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error }
}
// A figure as the record keeps it, { key, tool, account, seen }: the used share, the reset time, the read time, the
// windows and the groups of models. Whatever else it carries is dropped. null: not a figure.
export function usageFigure(figure, now = Date.now()) {
  const { tool, account = DEFAULT_ACCOUNT, percent, resetAt = null, at = new Date(now).toISOString(), windows = null, groups = null } = figure ?? {}
  const kept = usageWindows(windows), known = usageGroups(tool, groups)
  const seen = { percent, resetAt: validReset(resetAt), at, ...(kept.length ? { windows: kept } : {}), ...(known.length ? { groups: known } : {}) }
  const named = [tool, account].every((name) => typeof name === 'string' && name && !name.includes('/'))
  return named && validUsage(seen) ? { key: accountKey(tool, account), tool, account, seen } : null
}
// One read-modify-write for a list of figures { tool, account, percent, resetAt, at, windows, groups }, read here or
// elsewhere: of two figures of one account the one with the later `at` stands, in the list as in the record. Returns
// the figures it wrote as [{ tool, account, ...seen }]. Nothing to write leaves the file untouched.
export async function recordUsages(runtime, figures, { fs = io } = {}) {
  const store = await readLimits(runtime, { fs })
  const usage = { ...store.usage }, written = new Map()
  for (const figure of (Array.isArray(figures) ? figures : []).map((item) => usageFigure(item)).filter(Boolean)) {
    if (Date.parse(usage[figure.key]?.at) > Date.parse(figure.seen.at)) continue
    usage[figure.key] = figure.seen
    written.set(figure.key, figure)
  }
  if (written.size) await writeStore(runtime, storeOf(store.entries, usage, store.readDay), fs)
  return [...written.values()].map(({ tool, account, seen }) => ({ tool, account, ...seen }))
}
// One read-modify-write keeping the latest observation of the tool; returns what it wrote, else null.
export async function recordUsage(runtime, figure, { fs = io } = {}) {
  const figured = figure?.tool ? usageFigure(figure) : null
  return figured && (await recordUsages(runtime, [{ ...figure, at: figured.seen.at }], { fs })).length ? figured.seen : null
}
// One read-modify-write of the day mark of the daily usage read. false: the store already carries this day.
export async function markReadDay(runtime, day, { fs = io } = {}) {
  const store = await readLimits(runtime, { fs })
  if (store.readDay === day) return false
  await writeStore(runtime, storeOf(store.entries, store.usage, day), fs)
  return true
}
// One read-modify-write; returns the entry it recorded.
export async function recordLimit(runtime, failure, { fs = io, now = Date.now() } = {}) {
  const store = noteLimit(await readLimits(runtime, { fs }), failure, now)
  await writeStore(runtime, store, fs)
  return store.entries.find((entry) => limitKey(entry) === limitKey(failure))
}

// --- what people read --------------------------------------------------------------------------
const pad = (value) => String(value).padStart(2, '0')
// A reset in local time: HH:MM today, MM-DD HH:MM on another day.
export function resetLabel(iso, now = Date.now()) {
  const at = new Date(iso), day = new Date(now)
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  return at.toDateString() === day.toDateString() ? clock : `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${clock}`
}
// "claude 15:45·codex/sol 16:10": each limited target with its reset, the earliest first.
export const limitTimes = (entries, now = Date.now()) => [...entries].sort((a, b) => Date.parse(a.resetAt) - Date.parse(b.resetAt))
  .map((entry) => `${limitTarget(entry)} ${resetLabel(entry.resetAt, now)}`).join('·')
// The hint of a run that stopped at its limits.
export const limitHint = (entries, now = Date.now()) => entries.length ? `${limitTimes(entries, now)}까지 사용량 한도 — 그 뒤 다시 실행하세요` : null
// A done-line note for a unit moved off a limited combination: "claude limit, resets 15:45" (~ a guess).
export const fallbackNote = (hit, now = Date.now()) => `${limitTarget(hit)} ${hit.kind === 'usage-limit' ? 'limit' : hit.kind}${hit.resetAt ? `, resets ${hit.estimated ? '~' : ''}${resetLabel(hit.resetAt, now)}` : ''}`
