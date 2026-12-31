import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildPlan, filesDigest, trialKey } from '../scripts/engineering-eval/plan.mjs'
import { attachGrade, comparability, examples, firstUsefulMs, recordDigest, unstartedRecord, validateRecord } from '../scripts/engineering-eval/records.mjs'

const kit = { version: '1.2.3', revision: 'a'.repeat(40), digest: filesDigest({ 'skills/a/SKILL.md': 'text' }) }
const bounds = { calls: 40, elapsedMs: 600_000, fileBytes: 100_000 }
const astra = { tool: 'codex', model: 'astra', effort: 'high' }
const sonnet = { tool: 'claude', model: 'sonnet', effort: 'medium' }
const opus = { tool: 'claude', model: 'opus', effort: 'high' }
const workflow = { policy: { tools: ['claude', 'codex'], switchAt: 90 }, settings: { 'agents-models': 'codex:difficulty' }, routing: { reviewer: opus } }
const cases = () => [
  { id: 'first-case', request: 'Change the shown value', files: { 'a.mjs': 'export const a = 1\n' }, followUp: 'private next request', advice: { text: 'small fix' }, rubric: ['keeps the stored value'] },
  { id: 'second-case', request: 'Save offline', advice: null, rubric: ['works without a service'] },
]
const engineering = (extra = {}) => ({ study: 'engineering', kit, bounds, workflow, ...extra })
const coordination = (extra = {}) => ({ study: 'coordination', kit, bounds, roles: { fast: sonnet, reference: opus, expert: astra }, ...extra })
const hash = (digit) => digit.repeat(64)

test('a small plan runs the direct and current-workflow controls first', () => {
  const plan = buildPlan(engineering(), cases().slice(0, 1))
  assert.deepEqual(plan.trials.map((trial) => [trial.condition, trial.method]), [['direct', 'direct'], ['current', 'workflow']])
  assert.deepEqual(plan.trials[0].roles, { worker: astra })
  assert.deepEqual(plan.trials[1].roles, { worker: astra, reviewer: opus })
  const late = buildPlan(engineering({ conditions: ['context-both', 'direct', 'current'] }), cases())
  assert.deepEqual(late.conditions, ['direct', 'current', 'context-both'])
})

test('all six engineering conditions enumerate from data alone', () => {
  const conditions = ['direct', 'current', 'current-context', 'context-checks', 'context-index', 'context-both']
  const plan = buildPlan(engineering({ conditions }), cases())
  assert.equal(plan.trials.length, 12)
  assert.deepEqual(plan.trials.slice(0, 6).map((trial) => trial.aids), [[], [], ['context'], ['context', 'checks'], ['context', 'index'], ['context', 'checks', 'index']])
  assert.ok(plan.trials.every((trial) => trial.roles.worker.model === 'astra' && trial.difference === null))
  assert.doesNotMatch(JSON.stringify(plan), /private next request|keeps the stored value|small fix/)
})

test('a coordinator comparison changes only the coordinator, and recorded review is identical', () => {
  const plan = buildPlan(coordination(), cases())
  for (const referral of ['ondemand', 'prescribed']) {
    const [fast, reference] = ['fast', 'reference'].map((name) => plan.trials.find((trial) => trial.condition === `${name}-${referral}`))
    const rest = ({ key, order, condition, coordinator, roles: { coordinator: model, ...others }, ...fields }) => ({ ...fields, others })
    assert.deepEqual(rest(fast), rest(reference))
    assert.notDeepEqual(fast.roles.coordinator, reference.roles.coordinator)
    assert.equal(fast.advice === null, referral === 'ondemand')
    assert.equal(fast.roles.expert === null, referral === 'prescribed')
  }
  assert.throws(() => buildPlan(coordination(), [{ id: 'bare', request: 'r', rubric: [] }]), /no recorded advice/)
})

test('two repetitions rotate the first condition within a case', () => {
  const plan = buildPlan(engineering({ repetitions: 2 }), cases())
  const firstOf = (caseId, repetition) => plan.trials.find((trial) => trial.caseId === caseId && trial.repetition === repetition).condition
  for (const { id } of cases()) assert.deepEqual([firstOf(id, 1), firstOf(id, 2)], ['direct', 'current'])
  assert.equal(new Set(plan.trials.map((trial) => trial.key)).size, 8)
  assert.equal(plan.trials[0].key, trialKey(plan.cases[0].digest, 'direct', 1))
})

test('changed cases, grading, settings, bounds or order change the plan identity', () => {
  const base = buildPlan(engineering(), cases())
  assert.equal(buildPlan(engineering(), cases()).id, base.id)
  const changedCase = cases(), changedRubric = cases()
  changedCase[0].followUp = 'another request'
  changedRubric[1].rubric = ['another rule']
  const variants = [
    buildPlan(engineering(), changedCase),
    buildPlan(engineering(), changedRubric),
    buildPlan(engineering(), cases().reverse()),
    buildPlan(engineering({ workflow: { ...workflow, settings: { 'agents-models': 'codex:own' } } }), cases()),
    buildPlan(engineering({ roles: { implementer: { ...astra, effort: 'xhigh' } } }), cases()),
    buildPlan(engineering({ bounds: { ...bounds, calls: 41 } }), cases()),
    buildPlan(engineering({ conditions: ['current', 'direct'] }), cases()),
    buildPlan(engineering({ kit: { ...kit, revision: 'b'.repeat(40) } }), cases()),
  ]
  assert.equal(new Set([base, ...variants].map((plan) => plan.id)).size, variants.length + 1)
})

test('duplicates, unknown conditions and bad limits fail before any work', () => {
  const refuse = (config, pattern, list = cases()) => assert.throws(() => buildPlan(config, list), pattern)
  refuse(engineering({ conditions: ['direct', 'direct'] }), /duplicate condition/)
  refuse(engineering(), /duplicate case id/, [...cases(), cases()[0]])
  refuse(engineering({ conditions: ['direct', 'guess'] }), /unknown engineering condition/)
  refuse(coordination({ conditions: ['direct'] }), /unknown coordination condition/)
  refuse(engineering({ bounds: undefined }), /bounds/)
  for (const key of Object.keys(bounds)) {
    for (const value of [undefined, 0, -1, 1.5, '5', Infinity]) refuse(engineering({ bounds: { ...bounds, [key]: value } }), new RegExp(`bounds\\.${key}`))
  }
  refuse(engineering({ repetitions: 0 }), /repetitions/)
  refuse(engineering(), /not a JSON value/, [{ ...cases()[0], probe: () => true }])
})

test('the workflow is never forced into a forbidden combination and keeps accounts out', () => {
  const claudeOnly = { ...workflow, policy: { tools: ['claude'], switchAt: null }, routing: {} }
  assert.throws(() => buildPlan(engineering({ workflow: claudeOnly }), cases()), /forbids codex/)
  const permitted = buildPlan(engineering({ workflow: { ...claudeOnly, routing: { worker: opus } } }), cases())
  assert.deepEqual(permitted.trials.slice(0, 2).map((trial) => trial.difference), [null, 'worker'])
  assert.throws(() => buildPlan(engineering({ workflow: { ...workflow, settings: { agents: 'use my work account' } } }), cases()), /unknown fields/)
  assert.throws(() => buildPlan(engineering({ workflow: { ...workflow, policy: { ...workflow.policy, excludedAccounts: ['claude/work'] } } }), cases()), /unknown fields/)
  assert.throws(() => buildPlan(engineering({ roles: { implementer: { ...astra, account: 'work' } } }), cases()), /unknown fields/)
})

test('complete, partial and invalid examples', () => {
  const { plan, valid, invalid } = examples()
  for (const record of Object.values(valid)) assert.deepEqual(validateRecord(plan, JSON.parse(JSON.stringify(record))), record)
  for (const [why, record] of Object.entries(invalid)) assert.throws(() => validateRecord(plan, record), /engineering-eval/, why)
  assert.throws(() => validateRecord(plan, { ...valid.complete, plan: hash('9') }), /another plan/)
  assert.throws(() => validateRecord({ ...plan, bounds: { ...plan.bounds, calls: 9 } }, valid.complete), /does not match its digest/)
})

const session = (stage, extra = {}) => ({ role: 'worker', stage, requested: astra, dispatched: astra, confirmed: { ...astra, model: 'gpt-9-astra' }, usage: null, elapsedMs: null, ...extra })
const run = (plan, extra = {}) => ({ schemaVersion: 1, plan: plan.id, key: plan.trials[0].key, source: 'direct', status: 'completed', reason: null, calls: 2,
  sessions: [session(1), session(2)], events: [], decision: null,
  stages: [{ stage: 1, status: 'completed', parent: hash('1'), result: hash('2'), probes: [{ name: 'keeps', passed: true }] },
    { stage: 2, status: 'completed', parent: hash('2'), result: hash('3'), probes: null }],
  observations: null, host: null, grade: null, ...extra })

test('model settings, missing usage and route availability stay distinct', () => {
  const plan = buildPlan(engineering(), cases())
  assert.deepEqual(comparability(plan, run(plan)), { matched: true, reasons: [] })
  const reasons = (change) => comparability(plan, run(plan, { sessions: [session(1, change), session(2)] })).reasons
  assert.deepEqual(reasons({ confirmed: null }), ['confirmed-unknown'])
  assert.deepEqual(reasons({ confirmed: { ...astra, effort: null } }), ['confirmed-unknown'])
  assert.deepEqual(reasons({ confirmed: { ...astra, model: 'gpt-9-sol' } }), ['confirmed-changed'])
  assert.deepEqual(reasons({ dispatched: { ...astra, effort: 'xhigh' } }), ['dispatched-changed'])
  assert.deepEqual(reasons({ requested: opus }), ['requested-changed'])
  const away = run(plan, { status: 'unavailable', reason: 'route refused', sessions: [session(1, { dispatched: null, confirmed: null })], stages: [] })
  assert.ok(comparability(plan, away).reasons.includes('status-unavailable'))
  const never = unstartedRecord(plan, plan.trials[1].key, { source: 'workflow', reason: 'call limit' })
  assert.deepEqual([never.status, never.calls, never.stages], ['incomplete', 0, []])
})

test('a first-stage failure or a foreign first result cannot pass as a pair', () => {
  const plan = buildPlan(engineering(), cases())
  const [first, second] = run(plan).stages
  assert.throws(() => validateRecord(plan, run(plan, { stages: [first] })), /both stages/)
  assert.throws(() => validateRecord(plan, run(plan, { stages: [{ ...first, status: 'failed' }, second] })), /first result/)
  assert.throws(() => validateRecord(plan, run(plan, { stages: [first, { ...second, parent: hash('7') }] })), /first result/)
  assert.throws(() => validateRecord(plan, run(plan, { source: 'workflow' })), /cannot fill the direct/)
})

test('a later grade binds to the ungraded record and dates the first useful response', () => {
  const { plan, valid: { complete } } = examples()
  const grade = { record: recordDigest(complete), verdict: 'acceptable', evidence: ['names the next step'], firstUseful: 'm1', findings: [] }
  assert.equal(firstUsefulMs(complete), null)
  const graded = attachGrade(plan, complete, grade)
  assert.equal(firstUsefulMs(graded), 300)
  assert.deepEqual(validateRecord(plan, JSON.parse(JSON.stringify(graded))), graded)
  assert.equal(recordDigest(graded), recordDigest(complete))
  assert.throws(() => attachGrade(plan, graded, { ...grade, verdict: 'blocking' }), /disagrees/)
  assert.throws(() => validateRecord(plan, { ...graded, calls: 2 }), /another version/)
  assert.throws(() => attachGrade(plan, complete, { ...grade, firstUseful: 'm9' }), /delivery id/)
})

test('event clocks start at the request and unknown times stay unknown', () => {
  const { plan, valid: { complete } } = examples()
  const [request, delivery, recommendation] = complete.events
  const events = (...list) => () => validateRecord(plan, { ...complete, events: list })
  assert.throws(events(delivery, recommendation), /time zero/)
  assert.throws(events(request, recommendation, delivery), /backwards/)
  assert.doesNotThrow(events(request, { ...delivery, atMs: null }, recommendation))
  assert.throws(events(request, { ...recommendation, type: 'review-end' }), /review-start/)
})
