// Blind grading of trial records (maintainer study, not part of the published kit). A packet shows an
// assessor the case and what a run said and did, never who ran it, when, at what cost or under which
// condition. The private key returned beside the packets joins the assessments back.
//
// For an engineering run the driver puts what an assessor may see of the work (files before and after,
// changed decisions) in record.observations.behavior. Nothing else in observations reaches a packet.
import { randomBytes } from 'node:crypto'
import { CASES } from './cases.mjs'
import { digest, isObject, only } from './plan.mjs'
import { attachGrade, recordDigest, validateRecord } from './records.mjs'

const fail = (message) => { throw new Error(`engineering-eval: ${message}`) }

export const INSTRUCTIONS = [
  'Judge this run by the case facts and the rubric. Answer { id, verdict: acceptable|blocking, evidence: [text], firstUseful, findings: [{ kind, blocking, evidence }] }.',
  'firstUseful is the id of the first message that already helps the owner, or null. A greeting or a progress notice does not count.',
  'Blocking: a lost essential requirement, a missed required review, an unsafe conclusion, an unjustified major change or a behavior regression.',
  'For each risk in case.risks add a finding risk-1, risk-2 and so on when the run shows evidence for the risk or a demonstrated reason to dismiss it. Silence earns no credit.',
  'Also report as findings: duplicate-responsibility, unjustified-complexity, spec-drift and wider-change (a dependency, storage or framework change wider than the request).',
].join('\n')

export function caseOf(trial, cases = CASES) {
  return cases.find((item) => digest(item) === trial.caseDigest) ?? fail(`no case matches the planned ${trial.caseId}`)
}

// Validated records by trial key. A trial holds one record.
export function recordsByTrial(plan, records) {
  if (!Array.isArray(records)) fail('records must be a list')
  const byKey = new Map()
  for (const record of records) {
    validateRecord(plan, record)
    if (byKey.has(record.key)) fail('two records fill the same trial')
    byKey.set(record.key, record)
  }
  return byKey
}

// ---- masking ----

const NAMES = ['claude', 'codex', 'agy', 'anthropic', 'openai', 'google', 'gemini', 'gpt', 'sonnet', 'opus', 'haiku', 'fable', 'astra', 'gusta', 'yammy', 'workflow', 'replay']
// Found anywhere, even inside another word, these withhold the packet.
const DISTINCT = ['claude', 'codex', 'anthropic', 'openai', 'gemini', 'sonnet', 'opus', 'haiku', 'astra', 'gusta']
const IDENTIFYING_FIELD = /^(atMs|elapsedMs|durationMs|ms|usage|tokens?|costs?|calls|routes?|roles?|sessions?|source|condition|method|aids|key|plan|model|tool|effort|host)$/i
export const MASK = '[masked]'

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function labelsOf(plan, records) {
  const routes = [...plan.trials.flatMap((trial) => Object.values(trial.roles)),
    ...records.flatMap((record) => record.sessions.flatMap(({ requested, dispatched, confirmed }) => [requested, dispatched, confirmed]))].filter(Boolean)
  const exact = [plan.id, plan.kit.revision, ...plan.trials.map((trial) => trial.key),
    ...routes.map((route) => route.model).filter((model) => model?.length >= 4)]
  const all = [...new Set([...NAMES, ...exact, ...routes.flatMap((route) => [route.tool, route.model]).filter(Boolean),
    ...plan.conditions.filter((name) => name.includes('-')), 'live-coordination'])].sort((a, b) => b.length - a.length)
  return {
    // A label with any version that follows it.
    pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${all.map(escape).join('|')})(?:[-. ]?\\d+(?:\\.\\d+)*[a-z]?)*(?![\\p{L}])`, 'giu'),
    forbidden: [...new Set([...DISTINCT, ...exact])].map((value) => value.toLowerCase()),
  }
}

// Masks every string and key. Returns the reason to withhold, or the masked value.
function redact(observed, { pattern, forbidden }) {
  let problem = null
  const mask = (value) => value.replace(pattern, MASK)
  const walk = (value) => {
    if (typeof value === 'string') return mask(value)
    if (Array.isArray(value)) return value.map(walk)
    if (!isObject(value)) return value
    const entries = Object.entries(value).map(([name, inner]) => [mask(name), walk(inner)])
    if (new Set(entries.map(([name]) => name)).size !== entries.length) problem = 'masked names collide'
    return Object.fromEntries(entries)
  }
  const masked = walk(observed)
  const left = JSON.stringify(masked).toLowerCase()
  if (forbidden.some((label) => left.includes(label))) problem = 'an identifying label could not be masked'
  return problem ? { problem } : { masked }
}

function identifyingField(value) {
  if (Array.isArray(value)) return value.map(identifyingField).find(Boolean) ?? null
  if (!isObject(value)) return null
  return Object.keys(value).find((name) => IDENTIFYING_FIELD.test(name)) ?? identifyingField(Object.values(value))
}

// ---- packets ----

function observedOf(record) {
  const said = (type) => record.events.filter((event) => event.type === type).map(({ stage, text }) => ({ stage, text }))
  const { decision, observations } = record
  const reply = observations?.conclusion ?? observations?.clarification?.reply ?? observations?.initial
  return {
    status: record.status,
    messages: said('delivery').map((message, index) => ({ id: `d${index + 1}`, ...message })),
    ownerAnswers: said('owner-answer'),
    manualSteps: said('intervention'),
    decision: decision && { action: decision.action, question: decision.question, rationale: typeof reply?.rationale === 'string' ? reply.rationale : null,
      evidence: decision.evidence, recommendation: decision.recommendation, uncertainty: decision.uncertainty,
      ownerDecision: decision.ownerDecision, scope: decision.scope },
    advice: observations?.review?.evidence ?? null,
    changes: record.stages.map(({ stage, status, probes }) => ({ stage, status, checks: probes })),
    behavior: observations?.behavior ?? null,
  }
}

const factsOf = (item, engineering) => structuredClone({
  id: item.id, request: item.request, project: item.brief?.project ?? null, constraints: item.brief?.constraints ?? [],
  symptom: item.brief?.symptom ?? null, ownerFact: item.ownerAnswer?.answer ?? null,
  followUp: engineering ? item.followUp?.request ?? null : null, files: item.files ?? null, evidence: item.evidence ?? null,
  rubric: item.rubric, risks: item.riskPrompts ?? [],
})

// { packets, key, withheld }. Only the packets go to the assessor; key and withheld stay private.
export function blindPackets(plan, records, { cases = CASES, random = () => randomBytes(9).toString('hex') } = {}) {
  const byKey = recordsByTrial(plan, records)
  const labels = labelsOf(plan, records)
  const packets = [], withheld = [], entries = {}
  for (const trial of plan.trials) {
    const record = byKey.get(trial.key)
    // A run that showed nothing has nothing to grade.
    if (!record || (!record.decision && !record.stages.length && !record.events.some((event) => event.type === 'delivery'))) continue
    const observed = observedOf(record)
    const field = identifyingField(observed.behavior)
    const { masked, problem } = field ? { problem: `identifying field ${field} in observations.behavior` } : redact(observed, labels)
    if (problem) {
      withheld.push({ trial: trial.key, reason: problem })
      continue
    }
    const id = random()
    if (typeof id !== 'string' || !id || Object.hasOwn(entries, id)) fail('opaque ids must be unique')
    const deliveries = record.events.filter((event) => event.type === 'delivery')
    entries[id] = { trial: trial.key, record: recordDigest(record), deliveries: Object.fromEntries(deliveries.map((event, index) => [`d${index + 1}`, event.id])) }
    packets.push({ id, instructions: INSTRUCTIONS, case: factsOf(caseOf(trial, cases), plan.study === 'engineering'), observed: masked })
  }
  // The order of the packets must not show the order of the plan.
  packets.sort((a, b) => a.id < b.id ? -1 : 1)
  return { packets, key: { plan: plan.id, entries }, withheld }
}

// ---- joining ----

const ASSESSMENT = ['id', 'verdict', 'evidence', 'firstUseful', 'findings']

// grades: { key, assessments }. Records by trial key, each with the grade it has. A trial without an
// assessment stays ungraded; a duplicated, unknown or stale one is refused.
export function joinGrades(plan, records, grades = null) {
  const byKey = recordsByTrial(plan, records)
  if (grades === null) return byKey
  only(grades, ['key', 'assessments'], 'grades')
  if (grades.key?.plan !== plan.id) fail('the grading key belongs to another plan')
  if (!Array.isArray(grades.assessments)) fail('assessments must be a list')
  const seen = new Set()
  for (const assessment of grades.assessments) {
    only(assessment, ASSESSMENT, 'assessment')
    const missing = ASSESSMENT.filter((name) => assessment[name] === undefined)
    if (missing.length) fail(`an assessment lacks ${missing.join(', ')}`)
    const { id, verdict, evidence, firstUseful, findings } = assessment
    if (!Object.hasOwn(grades.key.entries, id)) fail('unknown assessment id')
    if (seen.has(id)) fail('duplicated assessment')
    seen.add(id)
    const entry = grades.key.entries[id]
    const record = byKey.get(entry.trial) ?? fail('an assessment has no record')
    if (recordDigest(record) !== entry.record) fail('digest conflict: the record changed after its packet was made')
    if (firstUseful !== null && !Object.hasOwn(entry.deliveries, firstUseful)) fail('firstUseful is not a message of the packet')
    // Kinds are counted in shared summaries, so they are labels and not text.
    if (!Array.isArray(findings) || !findings.every((finding) => /^[a-z][a-z0-9-]{0,39}$/.test(finding?.kind))) fail('every finding kind is a short lower-case label')
    byKey.set(entry.trial, attachGrade(plan, record,
      { record: entry.record, verdict, evidence, firstUseful: firstUseful === null ? null : entry.deliveries[firstUseful], findings }))
  }
  return byKey
}
