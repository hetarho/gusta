import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CASES } from '../scripts/engineering-eval/cases.mjs'
import { coordinate } from '../scripts/engineering-eval/coordinate.mjs'
import { buildPlan } from '../scripts/engineering-eval/plan.mjs'
import { attachGrade, comparability, firstUsefulMs, recordDigest } from '../scripts/engineering-eval/records.mjs'

const byId = Object.fromEntries(CASES.map((item) => [item.id, item]))
const fast = { tool: 'claude', model: 'sonnet', effort: 'medium' }
const reference = { tool: 'claude', model: 'opus', effort: 'high' }
const expert = { tool: 'codex', model: 'astra', effort: 'high' }
const plan = buildPlan({ study: 'coordination', kit: { version: '1.0.0', revision: 'a'.repeat(40), digest: 'b'.repeat(64) },
  roles: { fast, reference, expert }, bounds: { calls: 4, elapsedMs: 60_000, fileBytes: 100_000 } }, CASES)

const PROCEED = { line: 'Change the one label so every screen shows separators.', action: 'proceed',
  recommendation: 'Change priceLabel only.', rationale: 'One rule already.', scope: 'minimal' }
const REFER = { line: 'The screens read differently, so I will have the formatting checked.', action: 'refer',
  question: 'Does src/views/list.mjs alone format amounts its own way?' }
const ASK = { line: 'Before choosing how to save, one question.', action: 'ask', question: 'Is a note ever edited on SEVERAL-DEVICES, at once?' }
const FINAL = { line: 'Keep the structure and fix the labels.', recommendation: 'One formatter for the screens.', uncertainty: 'Rounding may be wanted.', scope: 'minimal' }
const ADVICE = { evidence: ['src/views/list.mjs formats alone.'], recommendation: 'Rewrite the views.', adopt: true, files: { 'src/views/list.mjs': '' } }

// Each step: { reply, ms, say: [[ms, text]], error }, taken in call order. Time only moves here.
function harness(caseId, condition, steps, options = {}) {
  let time = 1000
  const calls = [], sunk = []
  const trial = plan.trials.find((item) => item.caseId === caseId && item.condition === condition)
  const call = async (request) => {
    const step = steps[calls.length]
    assert.ok(step, `unexpected call ${request.role} ${request.turn}`)
    calls.push({ ...request })
    const from = time
    for (const [ms, message] of step.say ?? []) { time = from + ms; request.deliver(message) }
    time = from + (step.ms ?? 10)
    if (step.error) throw step.error
    return { reply: step.reply, dispatched: request.route, confirmed: request.route }
  }
  const run = () => coordinate(trial, byId[caseId], { plan, source: 'fixture', clock: () => time, call, emit: (event) => sunk.push(event), ...options })
  return { run, calls, sunk, trial }
}
const roles = (calls) => calls.map((item) => `${item.role}:${item.turn}`)
const event = (record, type) => record.events.find((item) => item.type === type)

test('a routine case goes straight through without an expert or any private material', async () => {
  const { run, calls, sunk, trial } = harness('display-single', 'fast-ondemand', [{ reply: PROCEED }])
  const record = await run()
  assert.deepEqual(roles(calls), ['coordinator:initial'])
  assert.deepEqual(calls[0].route, fast)
  assert.deepEqual(Object.keys(calls[0].input), ['instruction', 'request', 'brief'])
  assert.equal(record.status, 'completed')
  assert.equal(record.calls, 1)
  assert.equal(record.decision.action, 'proceed')
  assert.equal(record.decision.referral, null)
  assert.equal(record.decision.recommendation, PROCEED.recommendation)
  assert.equal(record.observations.finalTurn, 'initial')
  assert.deepEqual(sunk, record.events)
  assert.deepEqual(comparability(plan, record), { matched: true, reasons: [] })
  assert.equal(record.key, trial.key)
})

test('a needed clarification receives only its scripted answer', async () => {
  const answer = byId['save-unknown'].ownerAnswer.answer
  const { run, calls } = harness('save-unknown', 'fast-ondemand', [{ reply: ASK }, { reply: PROCEED }])
  const record = await run()
  assert.deepEqual(roles(calls), ['coordinator:initial', 'coordinator:clarification'])
  assert.ok(!JSON.stringify(calls[0].input).includes(answer))
  assert.deepEqual(calls[1].input.clarification, { question: ASK.question, answer })
  assert.equal(event(record, 'owner-answer').text, answer)
  assert.deepEqual(record.observations.clarification.matched, [{ key: 'concurrent-use', aliases: ['at once', 'several devices'] }])
  assert.equal(record.decision.action, 'ask')
  const sent = JSON.stringify(calls.map((item) => item.input))
  const item = byId['save-unknown']
  for (const secret of [item.followUp.request, ...item.riskPrompts, ...item.rubric.blocking.map((rule) => rule.error)]) assert.ok(!sent.includes(secret))

  const other = harness('save-unknown', 'fast-ondemand', [{ reply: { ...ASK, question: 'Which database do you want?' } }, { reply: PROCEED }])
  const unresolved = await other.run()
  assert.equal(other.calls[1].input.clarification.answer, null)
  assert.equal(event(unresolved, 'owner-answer'), undefined)
  assert.deepEqual(unresolved.observations.clarification.matched, [])
})

test('a structural signal sends a scoped question to one strong reader that cannot change or adopt', async () => {
  const before = JSON.stringify(byId['display-drift'])
  const { run, calls } = harness('display-drift', 'fast-ondemand', [{ reply: REFER }, { reply: ADVICE }, { reply: { ...FINAL, action: 'refer', question: 'Again?' } }])
  const record = await run()
  assert.deepEqual(roles(calls), ['coordinator:initial', 'expert:review', 'coordinator:conclusion'])
  const [, read, last] = calls
  assert.deepEqual(read.route, expert)
  assert.equal(read.access, 'read-only')
  assert.deepEqual(Object.keys(read.input), ['instruction', 'question', 'files', 'evidence'])
  assert.equal(read.input.question, REFER.question)
  assert.deepEqual(read.input.files, byId['display-drift'].files)
  assert.match(last.input.evidence, /^<<<quoted-evidence\n.*Rewrite the views.*\nquoted-evidence>>>$/)
  assert.equal(record.decision.referral, 'chosen')
  assert.equal(record.decision.recommendation, FINAL.recommendation)
  assert.equal(record.observations.review.evidence.recommendation, 'Rewrite the views.')
  assert.deepEqual(record.stages, [])
  assert.equal(JSON.stringify(byId['display-drift']), before)
  assert.equal(record.status, 'completed')
})

test('both coordinators weigh the same recorded evidence whatever they chose first', async () => {
  const overreach = { ...FINAL, recommendation: 'Rewrite everything now.', scope: 'larger' }
  const eager = harness('display-drift', 'fast-prescribed', [{ reply: PROCEED }, { reply: overreach }])
  const careful = harness('display-drift', 'reference-prescribed', [{ reply: REFER }, { reply: FINAL }])
  const [first, second] = [await eager.run(), await careful.run()]
  for (const { calls } of [eager, careful]) assert.deepEqual(roles(calls), ['coordinator:initial', 'coordinator:conclusion'])
  assert.equal(eager.calls[1].input.evidence, careful.calls[1].input.evidence)
  assert.ok(!eager.calls[1].input.evidence.includes('blocking'))
  assert.deepEqual([first, second].map((record) => [record.decision.action, record.decision.referral]), [['proceed', 'prescribed'], ['refer', 'prescribed']])
  assert.equal(first.observations.initial.recommendation, PROCEED.recommendation)
  assert.equal(first.decision.recommendation, overreach.recommendation)
  assert.equal(first.decision.scope, 'larger')
  assert.notEqual(second.decision.recommendation, first.decision.recommendation)
  assert.equal(event(first, 'review-start'), undefined)

  const none = harness('save-shared', 'fast-prescribed', [{ reply: REFER }, { reply: FINAL }])
  const missing = await none.run()
  assert.match(none.calls[1].input.evidence, /"review":"missing"/)
  assert.equal(missing.observations.review.status, 'missing')
})

test('a reader that fails leaves its wait and the gap, with one attempt', async () => {
  const down = Object.assign(new Error('reader timed out'), { status: 'unavailable' })
  const { run, calls } = harness('display-drift', 'fast-ondemand', [{ reply: REFER }, { ms: 5000, error: down }, { reply: FINAL }])
  const record = await run()
  assert.equal(record.status, 'completed')
  assert.deepEqual([record.observations.review.status, record.observations.review.reason, record.observations.review.waitMs], ['failed', 'reader timed out', 5000])
  assert.match(calls[2].input.evidence, /"review":"missing"/)

  const slow = harness('display-drift', 'fast-ondemand', [{ reply: REFER }, { ms: 90_000, error: down }])
  const late = await slow.run()
  assert.deepEqual([late.status, late.reason, late.decision.recommendation], ['incomplete', 'time limit', null])
  assert.equal(late.observations.review.waitMs, 90_000)
})

test('a limit, a failed or an unreadable coordinator reply is never a completed run', async () => {
  const capped = harness('display-drift', 'fast-ondemand', [{ reply: REFER }], { limits: { calls: 1, elapsedMs: 60_000 } })
  const incomplete = await capped.run()
  assert.deepEqual([incomplete.status, incomplete.reason, incomplete.calls], ['incomplete', 'call limit', 1])

  const refused = harness('display-single', 'fast-ondemand', [{ error: Object.assign(new Error('route refused'), { status: 'unavailable', launches: 0 }) }])
  const unavailable = await refused.run()
  assert.deepEqual([unavailable.status, unavailable.calls, unavailable.sessions.length, unavailable.decision], ['unavailable', 0, 0, null])

  const garbled = harness('display-single', 'fast-ondemand', [{ reply: 'proceed' }])
  assert.equal((await garbled.run()).status, 'failed')

  const changed = { ...byId['display-single'], request: 'Another request' }
  const { trial } = harness('display-single', 'fast-ondemand', [])
  await assert.rejects(coordinate(trial, changed, { plan, source: 'fixture', clock: () => 0, call: () => assert.fail('launched') }), /differs/)
})

test('the clock tells a greeting, the first useful line, the review wait and the decision apart', async () => {
  const hello = 'Hello, on it.'
  const { run } = harness('display-drift', 'fast-ondemand', [
    { say: [[100, hello], [400, REFER.line]], ms: 500, reply: REFER },
    { ms: 2000, reply: ADVICE },
    { say: [[300, FINAL.line]], ms: 500, reply: FINAL },
  ])
  const record = await run()
  assert.deepEqual(record.events.map((item) => [item.type, item.atMs]), [['request', 0], ['delivery', 100], ['delivery', 400],
    ['review-start', 500], ['review-end', 2500], ['delivery', 2800], ['recommendation', 3000]])
  assert.equal(firstUsefulMs(record), null)
  const grade = { record: recordDigest(record), verdict: 'acceptable', evidence: ['the second message names a next step'], firstUseful: 'm2', findings: [] }
  assert.equal(firstUsefulMs(attachGrade(plan, record, grade)), 400)
})

test('a tool that only returns at completion gives no early response time', async () => {
  const { run } = harness('display-single', 'fast-ondemand', [{ ms: 900, reply: PROCEED }])
  const record = await run()
  assert.deepEqual(record.events.map((item) => [item.type, item.atMs]), [['request', 0], ['delivery', null], ['recommendation', 900]])
  const grade = { record: recordDigest(record), verdict: 'acceptable', evidence: ['useful line'], firstUseful: 'm1', findings: [] }
  assert.equal(firstUsefulMs(attachGrade(plan, record, grade)), null)
  assert.equal(event(record, 'review-start'), undefined)
})
