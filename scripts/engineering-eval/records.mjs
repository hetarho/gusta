// The record of one trial and its later grade. An observation nobody made is null, never zero or a guess.
import { SCHEMA_VERSION, buildPlan, canonicalJson, digest, isObject, only, route } from './plan.mjs'

export const SOURCES = Object.freeze(['workflow', 'direct', 'live-coordination', 'replay', 'fixture'])
export const STATUSES = Object.freeze(['failed', 'incomplete', 'unavailable', 'unmeasured', 'completed'])
export const VERDICTS = Object.freeze(['acceptable', 'blocking'])

// The fields of each shape. Every field is present in a record; the comment gives its values.
export const SHAPES = Object.freeze({
  // status other than completed needs a reason. calls: count of provider launches or null.
  record: ['schemaVersion', 'plan', 'key', 'source', 'status', 'reason', 'calls', 'sessions', 'events', 'decision', 'stages', 'observations', 'host', 'grade'],
  // One model session. stage 1|2. requested = the route asked for, dispatched = what was passed to the
  // tool, confirmed = what the provider reported (each part may be null). usage and elapsedMs may be null.
  session: ['role', 'stage', 'requested', 'dispatched', 'confirmed', 'usage', 'elapsedMs'],
  usage: ['input', 'cacheWrite', 'cacheRead', 'output'],
  // atMs counts from the request of its stage, which is time zero. id is set on a delivery only.
  event: ['type', 'stage', 'atMs', 'role', 'id', 'text'],
  // action proceed|ask|refer, referral chosen|prescribed, evidence a list, scope minimal|larger.
  decision: ['action', 'question', 'referral', 'evidence', 'recommendation', 'uncertainty', 'ownerDecision', 'scope'],
  // parent = hash of the starting files (stage 2: the result of stage 1). probes: {name, passed} or null.
  stage: ['stage', 'status', 'parent', 'result', 'probes'],
  host: ['platform', 'arch', 'node', 'git'],
  // record = recordDigest of the ungraded record. firstUseful = a delivery id or null.
  grade: ['record', 'verdict', 'evidence', 'firstUseful', 'findings'],
})
export const EVENT_TYPES = Object.freeze(['request', 'delivery', 'review-start', 'review-end', 'recommendation', 'completion', 'owner-answer', 'intervention', 'index'])

const fail = (message) => { throw new Error(`engineering-eval: ${message}`) }
function exact(value, shape, what) {
  only(value, SHAPES[shape], what)
  const missing = SHAPES[shape].filter((key) => value[key] === undefined)
  if (missing.length) fail(`${what} lacks ${missing.join(', ')} (unknown is null)`)
  return value
}
const oneOf = (value, list, what) => list.includes(value) ? value : fail(`${what} must be one of ${list.join(', ')}`)
const nullable = (value, check, what) => value === null || check(value) || fail(`${what} is invalid`)
const text = (value) => typeof value === 'string' && value.trim() !== ''
const count = (value) => Number.isSafeInteger(value) && value >= 0
const hash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const list = (value, what) => Array.isArray(value) ? value : fail(`${what} must be a list`)

function checkSession(session, trial, engineering) {
  exact(session, 'session', 'session')
  if (!text(session.role)) fail('session.role is required')
  oneOf(session.stage, engineering ? [1, 2] : [1], 'session.stage')
  nullable(session.requested, (value) => route(value, 'session.requested'), 'session.requested')
  nullable(session.dispatched, (value) => route(value, 'session.dispatched'), 'session.dispatched')
  nullable(session.confirmed, (value) => {
    only(value, ['tool', 'model', 'effort'], 'session.confirmed')
    return ['tool', 'model', 'effort'].every((key) => value[key] === null || text(value[key]))
  }, 'session.confirmed')
  nullable(session.usage, (value) => {
    exact(value, 'usage', 'session.usage')
    return SHAPES.usage.every((key) => value[key] === null || count(value[key]))
  }, 'session.usage')
  nullable(session.elapsedMs, count, 'session.elapsedMs')
}

function checkEvents(events) {
  const clocks = new Map(), deliveries = new Set()
  for (const event of list(events, 'events')) {
    exact(event, 'event', 'event')
    oneOf(event.type, EVENT_TYPES, 'event.type')
    oneOf(event.stage, [1, 2], 'event.stage')
    nullable(event.atMs, count, 'event.atMs')
    nullable(event.role, text, 'event.role')
    nullable(event.text, (value) => typeof value === 'string', 'event.text')
    if (['owner-answer', 'intervention'].includes(event.type) && event.role === null) fail(`${event.type} needs a role`)
    if (event.type === 'delivery') {
      if (!text(event.id) || deliveries.has(event.id)) fail('every delivery needs its own id')
      deliveries.add(event.id)
    } else if (event.id !== null) fail('only a delivery has an id')
    let clock = clocks.get(event.stage)
    if (!clock) {
      if (event.type !== 'request' || event.atMs !== 0) fail('the events of a stage start with its request at time zero')
      clocks.set(event.stage, { at: 0, reviewing: false })
      continue
    }
    if (event.type === 'request') fail('a stage has one request')
    if (event.atMs !== null) {
      if (event.atMs < clock.at) fail('event times of a stage must not go backwards')
      clock.at = event.atMs
    }
    if (event.type === 'review-start') clock.reviewing = true
    if (event.type === 'review-end' && !clock.reviewing) fail('review-end has no review-start')
  }
}

function checkDecision(decision, trial) {
  if (decision === null) return
  exact(decision, 'decision', 'decision')
  nullable(decision.action, (value) => ['proceed', 'ask', 'refer'].includes(value), 'decision.action')
  nullable(decision.referral, (value) => ['chosen', 'prescribed'].includes(value), 'decision.referral')
  nullable(decision.scope, (value) => ['minimal', 'larger'].includes(value), 'decision.scope')
  nullable(decision.evidence, (value) => Array.isArray(value) && value.every(text), 'decision.evidence')
  for (const key of ['question', 'recommendation', 'uncertainty', 'ownerDecision']) nullable(decision[key], text, `decision.${key}`)
  const origin = trial.referral === 'prescribed' ? 'prescribed' : 'chosen'
  if (trial.referral && decision.referral !== null && decision.referral !== origin) fail(`a ${trial.referral} trial cannot record a ${decision.referral} referral`)
}

function checkStages(stages, engineering) {
  if (!engineering) {
    if (list(stages, 'stages').length) fail('a decision-only trial has no implementation stage')
    return
  }
  list(stages, 'stages').forEach((stage, index) => {
    exact(stage, 'stage', 'stage')
    if (index > 1 || stage.stage !== index + 1) fail('stages are 1 then 2')
    oneOf(stage.status, STATUSES, 'stage.status')
    nullable(stage.parent, hash, 'stage.parent')
    nullable(stage.result, hash, 'stage.result')
    nullable(stage.probes, (value) => Array.isArray(value) && value.every((probe) => only(probe, ['name', 'passed'], 'probe') &&
      text(probe.name) && [true, false, null].includes(probe.passed)), 'stage.probes')
    if (stage.status === 'completed' && (stage.parent === null || stage.result === null)) fail('a completed stage needs its starting and resulting files')
    if (index === 1) {
      const first = stages[0]
      if (first.status !== 'completed' || stage.parent !== first.result) fail('the follow-up must start from this trial\'s completed first result')
    }
  })
}

export const recordDigest = ({ grade, ...ungraded }) => digest(ungraded)

function checkGrade(record) {
  const { grade } = record
  if (grade === null) return
  exact(grade, 'grade', 'grade')
  if (grade.record !== recordDigest(record)) fail('the grade belongs to another version of this record')
  oneOf(grade.verdict, VERDICTS, 'grade.verdict')
  if (!list(grade.evidence, 'grade.evidence').length || !grade.evidence.every(text)) fail('a grade needs evidence')
  nullable(grade.firstUseful, (id) => record.events.some((event) => event.type === 'delivery' && event.id === id), 'grade.firstUseful (a recorded delivery id)')
  for (const finding of list(grade.findings, 'grade.findings')) {
    only(finding, ['kind', 'blocking', 'evidence'], 'finding')
    if (!text(finding.kind) || typeof finding.blocking !== 'boolean' || !text(finding.evidence)) fail('a finding needs kind, blocking and evidence')
    if (finding.blocking && grade.verdict !== 'blocking') fail('a blocking finding cannot be graded acceptable')
  }
}

export function trialOf(plan, key) {
  const { id, ...manifest } = plan ?? {}
  if (plan?.schemaVersion !== SCHEMA_VERSION || id !== digest(manifest)) fail('the plan does not match its digest')
  return plan.trials.find((trial) => trial.key === key) ?? fail('unknown trial key')
}

export function validateRecord(plan, record) {
  exact(record, 'record', 'record')
  canonicalJson(record)
  if (record.schemaVersion !== SCHEMA_VERSION) fail('unknown record schemaVersion')
  const trial = trialOf(plan, record.key)
  if (record.plan !== plan.id) fail('the record belongs to another plan')
  const engineering = plan.study === 'engineering'
  oneOf(record.source, SOURCES, 'source')
  oneOf(record.status, STATUSES, 'status')
  const impossible = engineering ? record.source === 'live-coordination' : ['workflow', 'direct'].includes(record.source)
  // A control is filled by its own kind of session. A replay is always labelled replay.
  if (impossible || (trial.condition === 'direct' && record.source === 'workflow') || (trial.condition === 'current' && record.source === 'direct')) {
    fail(`source ${record.source} cannot fill the ${trial.condition} condition`)
  }
  nullable(record.reason, text, 'reason')
  nullable(record.calls, count, 'calls')
  for (const session of list(record.sessions, 'sessions')) checkSession(session, trial, engineering)
  if (!engineering) {
    const calls = (role) => record.sessions.filter((session) => session.role === role).length
    if (calls('expert') > trial.turns.expert) fail(trial.turns.expert ? 'a trial takes one expert at most' : 'prescribed advice takes no expert call')
    if (calls('coordinator') > 3) fail('a coordinator takes three turns at most')
  }
  checkEvents(record.events)
  checkDecision(record.decision, trial)
  checkStages(record.stages, engineering)
  nullable(record.observations, isObject, 'observations')
  nullable(record.host, (value) => {
    exact(value, 'host', 'host')
    return SHAPES.host.every((key) => value[key] === null || /^[\w.+ -]{1,60}$/.test(value[key]))
  }, 'host')
  if (record.status !== 'completed') {
    if (record.reason === null) fail(`a ${record.status} record needs a reason`)
  } else {
    if (!record.sessions.length) fail('a completed run has at least one session')
    if (engineering && !(record.stages.length === 2 && record.stages.every((stage) => stage.status === 'completed'))) fail('a completed run has both stages completed')
    if (!engineering && record.decision?.recommendation == null) fail('a completed decision run has a recommendation')
  }
  checkGrade(record)
  return record
}

// The row of a trial that never ran, for instance at a plan limit.
export function unstartedRecord(plan, key, { source, status = 'incomplete', reason }) {
  if (status === 'completed') fail('an unstarted trial cannot be completed')
  return validateRecord(plan, { schemaVersion: SCHEMA_VERSION, plan: plan.id, key, source, status, reason, calls: 0,
    sessions: [], events: [], decision: null, stages: [], observations: null, host: null, grade: null })
}

// Adds a separately supplied grade. A record that already holds one must agree with the input.
export function attachGrade(plan, record, grade) {
  validateRecord(plan, record)
  if (record.grade !== null && canonicalJson(record.grade) !== canonicalJson(grade)) fail('the persisted grade disagrees with the grade input')
  return validateRecord(plan, { ...record, grade })
}

// Elapsed time of the first delivery the grader credited. Ungraded or untimed stays unknown.
export const firstUsefulMs = (record) => record.events.find((event) => event.type === 'delivery' && event.id === record.grade?.firstUseful)?.atMs ?? null

// A family alias (sonnet, astra) is confirmed by a full model ID that carries the word.
const sameModel = (asked, got) => asked === got || (/^[a-z]+$/.test(asked) && got.split(/[-.:[\]]/).includes(asked))

// Whether the run used the planned settings. Only a matched record may be pooled with its condition.
export function comparability(plan, record) {
  const trial = trialOf(plan, validateRecord(plan, record).key)
  const reasons = new Set()
  if (record.status !== 'completed') reasons.add(`status-${record.status}`)
  if (trial.difference) reasons.add('planned-difference')
  const main = plan.study === 'engineering' ? 'worker' : 'coordinator'
  for (const stage of trial.stages ?? [1]) {
    if (!record.sessions.some((session) => session.role === main && session.stage === stage)) reasons.add('session-missing')
  }
  for (const { role, requested, dispatched, confirmed } of record.sessions) {
    const planned = trial.roles[role]
    if (!planned) { reasons.add('unplanned-role'); continue }
    if (!requested) reasons.add('requested-unknown')
    else if (digest(requested) !== digest(planned)) reasons.add('requested-changed')
    if (!dispatched) reasons.add('dispatched-unknown')
    else if (digest(dispatched) !== digest(planned)) reasons.add('dispatched-changed')
    if (!confirmed || Object.values(confirmed).includes(null) || Object.keys(confirmed).length < 3) reasons.add('confirmed-unknown')
    const changed = confirmed && ((confirmed.tool && confirmed.tool !== planned.tool) ||
      (confirmed.model && !sameModel(planned.model, confirmed.model)) || (confirmed.effort && confirmed.effort !== planned.effort))
    if (changed) reasons.add('confirmed-changed')
  }
  return { matched: reasons.size === 0, reasons: [...reasons] }
}

// Synthetic records that show the shapes: each valid one passes and each invalid one is refused.
export function examples() {
  const fast = { tool: 'claude', model: 'sonnet', effort: 'medium' }, strong = { tool: 'claude', model: 'opus', effort: 'high' }
  const plan = buildPlan({ study: 'coordination', kit: { version: '0.0.0', revision: '0'.repeat(40), digest: '0'.repeat(64) },
    conditions: ['fast-ondemand'], roles: { fast, reference: strong, expert: strong }, bounds: { calls: 3, elapsedMs: 60_000, fileBytes: 10_000 } },
  [{ id: 'example', request: 'Synthetic request', rubric: ['Synthetic rule'] }])
  const event = (type, atMs, id = null) => ({ type, stage: 1, atMs, role: null, id, text: null })
  const complete = { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: plan.trials[0].key, source: 'fixture', status: 'completed', reason: null, calls: 1,
    sessions: [{ role: 'coordinator', stage: 1, requested: fast, dispatched: fast, confirmed: fast, usage: { input: 10, cacheWrite: null, cacheRead: null, output: 5 }, elapsedMs: 900 }],
    events: [event('request', 0), event('delivery', 300, 'm1'), event('recommendation', 900)],
    decision: { action: 'proceed', question: null, referral: null, evidence: null, recommendation: 'Keep the structure', uncertainty: null, ownerDecision: null, scope: 'minimal' },
    stages: [], observations: null, host: null, grade: null }
  const partial = { ...complete, status: 'incomplete', reason: 'time limit', calls: null,
    sessions: [{ ...complete.sessions[0], confirmed: null, usage: null, elapsedMs: null }], events: [event('request', 0)], decision: null }
  const invalid = {
    'missing field': (({ calls, ...rest }) => rest)(complete),
    'partial without a reason': { ...partial, reason: null },
    'completed without a recommendation': { ...complete, decision: null },
    'invented implementation result': { ...complete, stages: [{ stage: 1, status: 'completed', parent: '1'.repeat(64), result: '2'.repeat(64), probes: null }] },
    'grade of another record': { ...complete, grade: { record: recordDigest(partial), verdict: 'acceptable', evidence: ['seen'], firstUseful: 'm1', findings: [] } },
  }
  return structuredClone({ plan, valid: { complete, partial }, invalid })
}
