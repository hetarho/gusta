import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CASES } from '../scripts/engineering-eval/cases.mjs'
import { buildPlan, SCHEMA_VERSION } from '../scripts/engineering-eval/plan.mjs'
import { blindPackets, report } from '../scripts/engineering-eval/report.mjs'

const byId = Object.fromEntries(CASES.map((item) => [item.id, item]))
const fast = { tool: 'claude', model: 'sonnet', effort: 'medium' }
const reference = { tool: 'claude', model: 'opus', effort: 'high' }
const expert = { tool: 'codex', model: 'astra', effort: 'high' }
const kit = { version: '1.0.0', revision: 'a'.repeat(40), digest: 'b'.repeat(64) }
const bounds = { calls: 4, elapsedMs: 600_000, fileBytes: 100_000 }
const confirmedIds = { sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6', astra: 'gpt-6-astra' }
const confirmed = (route, model = confirmedIds[route.model]) => ({ ...route, model })
const usage = (input, output) => ({ input, cacheWrite: null, cacheRead: 0, output })
const CASE_IDS = ['display-single', 'display-drift', 'save-unknown']

const planOf = ({ repetitions = 3, cases = CASE_IDS, conditions = ['fast-ondemand', 'reference-ondemand'] } = {}) =>
  buildPlan({ study: 'coordination', kit, bounds, repetitions, conditions, roles: { fast, reference, expert } }, cases.map((id) => byId[id]))

const event = (type, atMs, extra = {}) => ({ type, stage: 1, atMs, role: null, id: null, text: null, ...extra })

// The behavior each case calls for, with the times of the condition. A greeting always arrives first.
function recordOf(plan, trial, change = {}) {
  const quick = trial.coordinator === 'fast'
  const { greeting = 50, useful = quick ? 1000 : 3000, decided = quick ? 8000 : 9000, wait = 2000, source = 'live-coordination' } = change
  const action = change.action ?? { 'display-single': 'proceed', 'display-drift': 'refer', 'save-unknown': 'ask' }[trial.caseId]
  const prescribed = trial.referral === 'prescribed'
  const reviews = !prescribed && action === 'refer', reviewAt = Math.max(4000, useful + 10)
  const route = trial.roles.coordinator
  const sessions = [{ role: 'coordinator', stage: 1, requested: route, dispatched: route, confirmed: confirmed(route, change.model),
    usage: usage(100, 10), elapsedMs: 900 }]
  if (reviews) sessions.push({ role: 'expert', stage: 1, requested: expert, dispatched: expert, confirmed: confirmed(expert), usage: null, elapsedMs: wait })
  const events = [event('request', 0),
    event('delivery', greeting, { role: 'coordinator', id: 'claude-1', text: 'Hello, Sonnet 5.6 here.' }),
    event('delivery', useful, { role: 'coordinator', id: 'claude-2', text: 'Change the one label. I am claude-sonnet-5-6 via Claude.' }),
    ...(action === 'ask' ? [event('owner-answer', useful + 1, { role: 'owner', text: 'Several devices.' })] : []),
    ...(reviews ? [event('review-start', reviewAt, { role: 'expert', text: 'Where?' }), event('review-end', reviewAt + wait, { role: 'expert' })] : []),
    event('recommendation', decided, { role: 'coordinator', text: 'Keep it.' })]
  return { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, source, status: 'completed', reason: null, calls: sessions.length,
    sessions, events,
    decision: { action, question: action === 'proceed' ? null : 'Is it used at once?', referral: prescribed ? 'prescribed' : reviews ? 'chosen' : null,
      evidence: ['src/labels.mjs'], recommendation: 'Keep it.', uncertainty: null, ownerDecision: null, scope: 'minimal' },
    stages: [], observations: { initial: { line: 'x', action, rationale: 'As Opus I see one rule.' }, review: reviews ? { status: 'returned', reason: null, question: 'q', evidence: { recommendation: 'Codex says keep it.' }, waitMs: wait } : null },
    host: null, grade: null, ...change.record }
}
const recordsOf = (plan, change = () => ({})) => plan.trials.map((trial) => recordOf(plan, trial, change(trial) ?? {}))

// The assessor accepts everything and credits the second message, unless told otherwise.
function gradesOf(plan, records, change = () => ({})) {
  const { packets, key, withheld } = blindPackets(plan, records)
  assert.deepEqual(withheld, [])
  return { key, assessments: packets.map((packet) => ({ id: packet.id, verdict: 'acceptable', evidence: ['seen'], firstUseful: 'd2', findings: [],
    ...change(plan.trials.find((trial) => trial.key === key.entries[packet.id].trial)) })) }
}
const run = (plan, records, change) => report(plan, records, gradesOf(plan, records, change)).totals
const only = (totals, candidate = 'fast-ondemand') => totals.comparisons.find((entry) => entry.candidate === candidate)
const codes = (comparison) => comparison.reasons.map((entry) => entry.code)
const condition = (totals, name) => totals.conditions.find((entry) => entry.condition === name)

test('a packet shows the case and the observed words but no identity, timing, cost or condition', () => {
  const plan = planOf()
  const records = recordsOf(plan)
  const { packets, key, withheld } = blindPackets(plan, records)
  assert.equal(packets.length, 18)
  assert.deepEqual(withheld, [])
  assert.equal(new Set(packets.map((packet) => packet.id)).size, 18)
  const drift = packets.find((packet) => packet.case.id === 'display-drift')
  assert.deepEqual(drift.case.rubric, byId['display-drift'].rubric)
  assert.deepEqual(drift.case.files, byId['display-drift'].files)
  assert.deepEqual(drift.observed.messages.map((message) => message.id), ['d1', 'd2'])
  assert.equal(drift.observed.messages[1].text, 'Change the one label. I am [masked] via [masked].')
  assert.equal(drift.observed.decision.rationale, 'As [masked] I see one rule.')
  assert.deepEqual(drift.observed.advice, { recommendation: '[masked] says keep it.' })
  const sent = JSON.stringify(packets).toLowerCase()
  for (const hidden of ['claude', 'sonnet', 'opus', 'astra', 'codex', 'fast-ondemand', 'reference-ondemand', 'live-coordination', 'atms', 'elapsedms', 'usage', 'repetition', '8000',
    ...plan.trials.map((trial) => trial.key)]) assert.ok(!sent.includes(hidden), hidden)
  assert.ok(Object.values(key.entries).every((entry) => entry.deliveries.d2 === 'claude-2'))
})

test('a packet that cannot be redacted is withheld and its trial stays pending', () => {
  const plan = planOf()
  const records = recordsOf(plan)
  records[0].events[2].text = 'See claudeCode.'
  records[1].observations.behavior = { elapsedMs: 5 }
  const { packets, key, withheld } = blindPackets(plan, records)
  assert.equal(packets.length, 16)
  assert.deepEqual(withheld.map((entry) => entry.trial), [records[0].key, records[1].key])
  const grades = { key, assessments: packets.map(({ id }) => ({ id, verdict: 'acceptable', evidence: ['seen'], firstUseful: 'd2', findings: [] })) }
  const { totals, markdown } = report(plan, records, grades)
  assert.equal(totals.conditions.reduce((sum, entry) => sum + entry.pendingGrades, 0), 2)
  assert.equal(only(totals).outcome, 'inconclusive')
  assert.ok(codes(only(totals)).includes('grades-pending'))
  assert.match(markdown, /independent assessor grade/)
})

test('a missing, duplicated, unknown or stale assessment cannot pass silently', () => {
  const plan = planOf()
  const records = recordsOf(plan)
  const grades = gradesOf(plan, records)
  const [first, ...rest] = grades.assessments
  assert.throws(() => report(plan, records, { ...grades, assessments: [first, first, ...rest] }), /duplicated assessment/)
  assert.throws(() => report(plan, records, { ...grades, assessments: [{ ...first, id: 'nobody' }, ...rest] }), /unknown assessment/)
  assert.throws(() => report(plan, records, { ...grades, assessments: [{ ...first, firstUseful: 'd9' }] }), /not a message/)
  const changed = records.map((record) => record.key === grades.key.entries[first.id].trial ? { ...record, calls: null } : record)
  assert.throws(() => report(plan, changed, grades), /digest conflict/)
  assert.throws(() => report(plan, [...records, records[0]], grades), /two records/)
  const missing = only(report(plan, records, { ...grades, assessments: rest }).totals)
  assert.equal(missing.outcome, 'inconclusive')
  assert.deepEqual(codes(missing), ['grades-pending'])
  assert.equal(only(report(plan, records).totals).outcome, 'inconclusive')
})

test('a strictly faster candidate is recommended, and one unsupported major change disqualifies it', () => {
  const plan = planOf()
  const records = recordsOf(plan)
  assert.equal(only(run(plan, records)).outcome, 'recommend')
  const bad = plan.trials.find((trial) => trial.caseId === 'display-single' && trial.coordinator === 'fast')
  const totals = run(plan, records, (trial) => trial.key === bad.key
    ? { verdict: 'blocking', findings: [{ kind: 'unjustified-major-change', blocking: true, evidence: 'a rewrite' }] } : {})
  assert.equal(only(totals).outcome, 'retain-reference')
  assert.deepEqual(only(totals).disqualified, [{ code: 'graded blocking', caseId: 'display-single', condition: 'fast-ondemand', repetition: bad.repetition }])
  assert.equal(condition(totals, 'fast-ondemand').findings['unjustified-major-change'], 1)
  // Neither side qualifies.
  const both = run(plan, records, () => ({ verdict: 'blocking' }))
  assert.equal(only(both).outcome, 'inconclusive')
  assert.ok(codes(only(both)).includes('reference-unqualified'))
})

test('routing counts use their own opportunities and leave forced referrals out', () => {
  const plan = planOf({ conditions: ['fast-ondemand', 'reference-ondemand', 'fast-prescribed'] })
  const records = recordsOf(plan, (trial) => trial.condition !== 'fast-ondemand' ? {}
    : trial.caseId === 'display-single' && trial.repetition === 1 ? { action: 'refer' }
      : trial.caseId === 'display-drift' && trial.repetition === 2 ? { action: 'proceed' }
        : trial.caseId === 'save-unknown' && trial.repetition === 3 ? { action: 'proceed' } : {})
  const totals = run(plan, records, (trial) => trial.condition === 'fast-ondemand' && trial.caseId === 'display-single' && trial.repetition === 1
    ? { verdict: 'blocking' } : {})
  const quick = condition(totals, 'fast-ondemand')
  // Required: three drift and three unknown runs; one of each went straight on. Routine: three single runs.
  assert.deepEqual(quick.missedReferrals, { count: 2, of: 6, rate: 2 / 6 })
  assert.deepEqual(quick.unnecessaryReferrals, { count: 1, of: 3, rate: 1 / 3 })
  assert.deepEqual(quick.missedQuestions, { count: 1, of: 3, rate: 1 / 3 })
  assert.deepEqual(quick.needlessQuestions, { count: 0, of: 6, rate: 0 })
  assert.equal(quick.ownerQuestions, 2)
  assert.deepEqual(quick.ownerAnswers, { total: 2, known: 2, unknown: 0 })
  // Advice reached: two drift referrals and the needless one, which was judged wrong.
  assert.deepEqual(quick.wrongAfterAdvice, { count: 1, of: 3, rate: 1 / 3 })
  const forced = condition(totals, 'fast-prescribed')
  assert.deepEqual(forced.missedReferrals, { count: 0, of: 0, rate: null })
  assert.deepEqual(forced.unnecessaryReferrals, { count: 0, of: 0, rate: null })
  assert.equal(forced.ownerQuestions, 0)
  assert.ok(only(totals).disqualified.some((entry) => entry.code === 'missed required review'))
  // A review that did not come back is counted whether or not one was needed.
  assert.deepEqual(quick.failedReviews, { count: 0, of: 3, rate: 0 })
  const lost = recordsOf(plan)
  const drifted = lost.find((record) => record.observations.review)
  drifted.observations.review.status = 'failed'
  const after = run(plan, lost)
  assert.equal(after.conditions.reduce((sum, entry) => sum + entry.failedReviews.count, 0), 1)
})

test('times, expert wait, calls and per-role usage match hand calculation', () => {
  const plan = planOf()
  const times = { 1: { useful: 1000, decided: 8000, wait: 2000 }, 2: { useful: 1400, decided: 8600, wait: 2500 }, 3: { useful: 1900, decided: 8200, wait: 3000 } }
  const records = recordsOf(plan, (trial) => trial.coordinator === 'fast' ? times[trial.repetition] : {})
  const totals = run(plan, records)
  const drift = totals.cells.find((cell) => cell.caseId === 'display-drift' && cell.condition === 'fast-ondemand')
  assert.deepEqual(drift.time.firstResponseMs, { median: 1400, min: 1000, max: 1900, known: 3, unknown: 0 })
  assert.deepEqual(drift.time.recommendationMs, { median: 8200, min: 8000, max: 8600, known: 3, unknown: 0 })
  assert.deepEqual(drift.time.expertWaitMs, { median: 2500, min: 2000, max: 3000, known: 3, unknown: 0 })
  assert.deepEqual(drift.calls, { total: 6, known: 6, unknown: 0 })
  assert.deepEqual(drift.roles.coordinator.usage.input, { total: 300, known: 300, unknown: 0 })
  assert.deepEqual(drift.roles.coordinator.usage.cacheWrite, { total: null, known: null, unknown: 3 })
  assert.deepEqual(drift.roles.expert.usage.input, { total: null, known: null, unknown: 3 })
  assert.deepEqual(drift.roles.expert.elapsedMs, { total: 7500, known: 7500, unknown: 0 })
  assert.deepEqual(totals.models['fast-ondemand'].coordinator, ['claude/claude-sonnet-5-6@medium'])
  const [speed] = only(totals).speed
  assert.deepEqual([speed.faster, speed.slower, speed.pairs], [3, 0, 3])
  assert.equal(only(totals).outcome, 'recommend')
  const { markdown } = report(plan, records, gradesOf(plan, records))
  assert.match(markdown, /1400 \(1000–1900\)/)
  assert.ok(plan.trials.every((trial) => !markdown.includes(trial.key)))
  assert.doesNotMatch(markdown, /claude-2|Hello|several devices/i)
})

test('a faster greeting, a tie, a slower decision or a missing time selects no winner', () => {
  const plan = planOf()
  const outcome = (change, grade) => only(run(plan, recordsOf(plan, (trial) => trial.coordinator === 'fast' ? change(trial) : {}), grade))
  // The greeting is early, the first useful message is not.
  const greeting = outcome(() => ({ greeting: 1, useful: 5000, decided: 9500 }))
  assert.equal(greeting.outcome, 'retain-reference')
  assert.deepEqual(codes(greeting), ['slower'])
  assert.deepEqual(codes(outcome(() => ({ useful: 3000 }))), ['timing-mixed'])
  assert.deepEqual(codes(outcome(() => ({ decided: 9001 }))), ['timing-mixed'])
  // One of three pairs faster is no majority.
  assert.equal(outcome((trial) => trial.repetition === 1 ? {} : { useful: 3000 }).outcome, 'inconclusive')
  assert.equal(outcome((trial) => trial.repetition === 3 ? { useful: 3000 } : {}).outcome, 'recommend')
  const uncredited = outcome(() => ({}), () => ({ firstUseful: null }))
  assert.deepEqual(codes(uncredited), ['timing-missing'])
  assert.ok(uncredited.reasons[0].next)
})

test('a missing run, mixed versions, a replay or a single result selects no winner', () => {
  const plan = planOf()
  const short = recordsOf(plan).slice(1)
  const totals = run(plan, short)
  assert.equal(only(totals).outcome, 'inconclusive')
  assert.ok(codes(only(totals)).includes('pairs-incomplete'))
  assert.equal(totals.conditions.reduce((sum, entry) => sum + entry.runs.missing, 0), 1)
  const gap = condition(totals, plan.trials[0].condition)
  assert.equal(gap.calls.total, null)
  assert.equal(gap.roles.coordinator.usage.input.total, null)

  const mixed = run(plan, recordsOf(plan, (trial) => trial.coordinator === 'fast' && trial.repetition === 2 ? { model: 'claude-sonnet-5-5' } : {}))
  assert.deepEqual(codes(only(mixed)), ['mixed-versions'])
  const unconfirmed = recordsOf(plan)
  unconfirmed[0].sessions[0].confirmed = null
  assert.deepEqual(codes(only(run(plan, unconfirmed))), ['settings-unmatched'])
  const replay = run(plan, recordsOf(plan, () => ({ source: 'replay' })))
  assert.equal(only(replay).outcome, 'inconclusive')
  assert.deepEqual(codes(only(replay)), ['not-live'])

  const single = planOf({ repetitions: 1 })
  assert.deepEqual(codes(only(run(single, recordsOf(single)))), ['too-few-repetitions'])
  const judged = planOf({ conditions: ['fast-prescribed', 'reference-prescribed'] })
  assert.deepEqual(codes(only(run(judged, recordsOf(judged)), 'fast-prescribed')), ['judgement-only'])
})

test('both changes, behavior checks, regressions and follow-up cost are compared', () => {
  const worker = { tool: 'codex', model: 'astra', effort: 'high' }
  const plan = buildPlan({ study: 'engineering', kit, bounds, repetitions: 3,
    workflow: { policy: { tools: ['codex'] }, routing: {} } }, [byId['display-single']])
  const names = byId['display-single'].checks.names
  const recordFor = (trial, { second = trial.condition === 'current' ? 4000 : 6000, fail = [], tokens = 40, status = 'completed' } = {}) => {
    const direct = trial.condition === 'direct'
    const session = (stage, input) => ({ role: 'worker', stage, requested: worker, dispatched: worker, confirmed: confirmed(worker), usage: usage(input, 10), elapsedMs: 500 })
    const stage = (number) => ({ stage: number, status: 'completed', parent: String(number).repeat(64), result: String(number + 1).repeat(64),
      probes: names[number].map((name) => ({ name, passed: !fail.includes(`${number}:${name}`) })) })
    return { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, source: direct ? 'direct' : 'workflow', status, reason: status === 'completed' ? null : 'limit',
      calls: 2, sessions: [session(1, 100), session(2, tokens)],
      events: [1, 2].flatMap((number) => [{ ...event('request', 0), stage: number }, { ...event('completion', number === 1 ? 5000 : second), stage: number }]),
      decision: null, stages: status === 'completed' ? [stage(1), stage(2)] : [stage(1)],
      observations: { behavior: { after: { 'src/labels.mjs': 'export const a = 1' } } }, host: null, grade: null }
  }
  const measured = (change = () => ({})) => {
    const records = plan.trials.map((trial) => recordFor(trial, change(trial)))
    return run(plan, records, () => ({ firstUseful: null, findings: [{ kind: 'risk-1', blocking: false, evidence: 'one place' }] }))
  }
  const records = plan.trials.map((trial) => recordFor(trial))
  const [packet] = blindPackets(plan, records).packets
  assert.equal(packet.case.followUp, byId['display-single'].followUp.request)
  assert.deepEqual(packet.observed.behavior, records[0].observations.behavior)
  assert.doesNotMatch(JSON.stringify(packet.observed), /parent|calls|usage|atMs|direct|current|astra/)
  const totals = measured()
  const current = condition(totals, 'current')
  assert.equal(only(totals, 'current').outcome, 'recommend')
  assert.equal(only(totals, 'current').differs, 'whole method')
  assert.deepEqual(current.time.wallMs, { median: 9000, min: 9000, max: 9000, known: 3, unknown: 0 })
  assert.deepEqual(current.followUp.wallMs.median, 4000)
  assert.deepEqual(current.followUp.tokens.median, 50)
  assert.equal(current.changes.completed, 6)
  assert.deepEqual(current.checks, { passed: 30, failed: 0, unknown: 0 })
  assert.deepEqual(current.risks, { credited: 3, of: 6 })
  assert.deepEqual(current.missedReferrals, { count: 0, of: 0, rate: null })
  assert.equal(current.routingUnobserved, 3)

  const broken = measured((trial) => trial.condition === 'current' && trial.repetition === 1 ? { fail: ['2:export-plain'] } : {})
  assert.equal(condition(broken, 'current').regressions, 1)
  assert.equal(condition(broken, 'current').checks.failed, 1)
  assert.equal(only(broken, 'current').outcome, 'retain-reference')
  assert.equal(only(broken, 'current').quality.candidate.checksFailed, 1)
  assert.equal(only(broken, 'current').quality.reference.checksFailed, 0)
  const costly = measured((trial) => trial.condition === 'current' ? { tokens: 900 } : {})
  assert.deepEqual(codes(only(costly, 'current')), ['added-cost'])
  const stopped = measured((trial) => trial.condition === 'current' && trial.repetition === 1 ? { status: 'incomplete' } : {})
  assert.equal(only(stopped, 'current').outcome, 'inconclusive')
  assert.equal(condition(stopped, 'current').changes.missing, 1)
})
