// The comparison of a graded pilot (maintainer study, not part of the published kit). Pure: it reads
// the plan, the records and the blind grades and returns totals and Markdown. It recommends a faster
// candidate, keeps the reference or says why the evidence is insufficient; it changes nothing.
import { CASES } from './cases.mjs'
import { caseOf, joinGrades } from './grade.mjs'
import { comparability, firstUsefulMs } from './records.mjs'

export { blindPackets } from './grade.mjs'

export const MIN_REPETITIONS = 3
const LIVE = ['live-coordination', 'workflow', 'direct']
const RUN_STATUSES = ['completed', 'failed', 'incomplete', 'unavailable', 'unmeasured', 'missing']
const USAGE = ['input', 'cacheWrite', 'cacheRead', 'output']
const TIMES = ['firstResponseMs', 'recommendationMs', 'expertWaitMs', 'wallMs']

// [candidate, reference, what differs]
const COMPARISONS = Object.freeze({
  engineering: [['current', 'direct', 'whole method'], ['current-context', 'current', 'better context'], ['context-checks', 'current-context', 'risk checks'],
    ['context-index', 'current-context', 'code index'], ['context-both', 'current-context', 'checks and index']],
  coordination: [['fast-ondemand', 'reference-ondemand', 'coordinator'], ['fast-prescribed', 'reference-prescribed', 'judgement after the same review']],
})

// ---- numbers. null is unknown, never zero ----

const sum = (values) => values.length && values.every((value) => value !== null) ? values.reduce((total, value) => total + value, 0) : null
const tally = (values) => {
  const known = values.filter((value) => value !== null)
  return { total: sum(values), known: known.length ? sum(known) : null, unknown: values.length - known.length }
}
function median(values) {
  if (!values.length || values.includes(null)) return null
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const spread = (values) => {
  const known = values.filter((value) => value !== null)
  return { median: median(known), min: known.length ? Math.min(...known) : null, max: known.length ? Math.max(...known) : null,
    known: known.length, unknown: values.length - known.length }
}
const share = (flags) => ({ count: flags.filter(Boolean).length, of: flags.length, rate: flags.length ? flags.filter(Boolean).length / flags.length : null })

// ---- one planned trial ----

const usageOf = (sessions) => Object.fromEntries(USAGE.map((part) => [part, sum(sessions.map((session) => session.usage?.[part] ?? null))]))

function expertWait(events, status) {
  const starts = events.filter((event) => event.type === 'review-start')
  if (!starts.length) return status === 'completed' ? 0 : null
  return sum(starts.map((start) => {
    const end = events.slice(events.indexOf(start)).find((event) => event.type === 'review-end' && event.stage === start.stage)
    return end?.atMs == null || start.atMs === null ? null : end.atMs - start.atMs
  }))
}

// What the first choice of a run was against what the case calls for. A prescribed review is no choice.
function routingOf(trial, decision, item) {
  if (trial.referral === 'prescribed' || !decision?.action) return null
  const actions = item.rubric?.actions ?? []
  const referred = decision.action === 'refer' || decision.referral === 'chosen', asked = decision.action === 'ask'
  const required = actions.length > 0 && !actions.includes('proceed'), routine = actions.includes('proceed')
  const ownerOnly = Boolean(item.ownerAnswer)
  return {
    asked,
    missedReferral: required ? !(referred || (asked && actions.includes('ask'))) : null,
    unnecessaryReferral: routine ? referred : null,
    missedQuestion: ownerOnly ? !asked : null,
    needlessQuestion: ownerOnly ? null : asked,
  }
}

// Whether a review the run started itself failed to return; null when it started none.
function reviewFailure(trial, record) {
  if (trial.referral === 'prescribed' || !record) return null
  const count = (type) => record.events.filter((event) => event.type === type).length
  const status = record.observations?.review?.status
  if (!status && !count('review-start')) return null
  return status === 'failed' || status === 'missing' || count('review-end') < count('review-start')
}

// Each expected behavior check of each stage: true, false or unknown.
function checksOf(record, item) {
  const results = {}
  for (const stage of [1, 2]) {
    const probes = record?.stages.find((entry) => entry.stage === stage)?.probes ?? []
    for (const name of item.checks?.names?.[stage] ?? probes.map((probe) => probe.name)) {
      results[`${stage}:${name}`] = probes.find((probe) => probe.name === name)?.passed ?? null
    }
  }
  return results
}

function rowOf(plan, trial, record, item) {
  const engineering = plan.study === 'engineering'
  const events = record?.events ?? [], sessions = record?.sessions ?? []
  const at = (type, stage) => events.find((event) => event.type === type && event.stage === stage)?.atMs ?? null
  const count = (type, stage) => events.length ? events.filter((event) => event.type === type && (!stage || event.stage === stage)).length : null
  const status = record?.status ?? 'missing'
  const grade = record?.grade ?? null
  const credited = events.find((event) => event.type === 'delivery' && event.id === grade?.firstUseful)
  const roles = Object.fromEntries([...new Set(sessions.map((session) => session.role))].map((role) => {
    const own = sessions.filter((session) => session.role === role)
    return [role, { sessions: own.length, elapsedMs: sum(own.map((session) => session.elapsedMs)), usage: usageOf(own), confirmed: own.map((session) => session.confirmed) }]
  }))
  const checks = engineering ? checksOf(record, item) : {}
  const followUp = engineering ? (() => {
    const own = sessions.filter((session) => session.stage === 2)
    return { wallMs: at('completion', 2), sessions: own.length || null,
      tokens: sum(own.flatMap((session) => [session.usage?.input ?? null, session.usage?.output ?? null])),
      ownerAnswers: count('owner-answer', 2), manualSteps: count('intervention', 2) }
  })() : null
  return {
    trial, record, caseId: trial.caseId, condition: trial.condition, repetition: trial.repetition,
    status, source: record?.source ?? null, grade,
    unmatched: record ? comparability(plan, record).reasons.filter((reason) => !reason.startsWith('status-')) : [],
    gradable: Boolean(record && (record.decision || record.stages.length || events.some((event) => event.type === 'delivery'))),
    firstResponseMs: credited?.stage === 1 ? firstUsefulMs(record) : null,
    recommendationMs: at('recommendation', 1),
    expertWaitMs: record ? expertWait(events, status) : null,
    wallMs: engineering ? sum([at('completion', 1), at('completion', 2)]) : at('recommendation', 1),
    calls: record?.calls ?? null, roles, followUp,
    ownerAnswers: count('owner-answer'), manualSteps: count('intervention'),
    routing: routingOf(trial, record?.decision, item),
    reviewFailed: reviewFailure(trial, record),
    advised: events.some((event) => event.type === 'review-start') || Boolean(record?.observations?.review),
    changes: engineering ? [1, 2].map((stage) => record?.stages.find((entry) => entry.stage === stage)?.status ?? 'missing') : [],
    checks,
    regressions: Object.keys(checks).filter((id) => id.startsWith('2:') && checks[id] === false && checks[`1:${id.slice(2)}`] === true).length,
    risks: item.riskPrompts?.length ?? 0,
  }
}

// ---- totals of a set of trials ----

function totals(rows) {
  const graded = rows.filter((row) => row.grade)
  // Times and follow-up cost describe matched repetitions only.
  const matched = rows.filter((row) => row.status === 'completed' && !row.unmatched.length)
  const routed = rows.map((row) => row.routing).filter(Boolean)
  const routing = (name) => share(routed.map((entry) => entry[name]).filter((value) => value !== null))
  const findings = {}
  // Totals are shared, so a kind that is free text is not repeated.
  for (const { kind } of graded.flatMap((row) => row.grade.findings)) {
    const label = /^[a-z][a-z0-9-]{0,39}$/.test(kind) ? kind : 'other'
    findings[label] = (findings[label] ?? 0) + 1
  }
  const roleNames = [...new Set(rows.flatMap((row) => Object.keys(row.roles)))].sort()
  const checks = rows.flatMap((row) => Object.values(row.checks))
  const changes = rows.flatMap((row) => row.changes)
  return {
    planned: rows.length,
    runs: Object.fromEntries(RUN_STATUSES.map((status) => [status, rows.filter((row) => row.status === status).length])),
    matched: matched.length,
    pendingGrades: rows.filter((row) => row.gradable && !row.grade).length,
    blocking: share(graded.map((row) => row.grade.verdict === 'blocking')),
    missedReferrals: routing('missedReferral'),
    unnecessaryReferrals: routing('unnecessaryReferral'),
    missedQuestions: routing('missedQuestion'),
    needlessQuestions: routing('needlessQuestion'),
    routingUnobserved: rows.filter((row) => row.trial.referral !== 'prescribed' && !row.routing).length,
    wrongAfterAdvice: share(graded.filter((row) => row.advised).map((row) => row.grade.verdict === 'blocking')),
    ownerQuestions: routed.filter((entry) => entry.asked).length,
    failedReviews: share(rows.map((row) => row.reviewFailed).filter((value) => value !== null)),
    ownerAnswers: tally(rows.map((row) => row.ownerAnswers)),
    manualSteps: tally(rows.map((row) => row.manualSteps)),
    changes: Object.fromEntries(RUN_STATUSES.map((status) => [status, changes.filter((value) => value === status).length])),
    checks: { passed: checks.filter((value) => value === true).length, failed: checks.filter((value) => value === false).length, unknown: checks.filter((value) => value === null).length },
    regressions: rows.reduce((total, row) => total + row.regressions, 0),
    risks: { credited: graded.reduce((total, row) => total + new Set(row.grade.findings
      .filter((finding) => !finding.blocking && /^risk-\d+$/.test(finding.kind) && Number(finding.kind.slice(5)) >= 1 && Number(finding.kind.slice(5)) <= row.risks)
      .map((finding) => finding.kind)).size, 0), of: graded.reduce((total, row) => total + row.risks, 0) },
    findings,
    time: Object.fromEntries(TIMES.map((name) => [name, spread(matched.map((row) => row[name]))])),
    followUp: rows.some((row) => row.followUp) ? Object.fromEntries(['wallMs', 'sessions', 'tokens'].map((name) => [name, spread(matched.map((row) => row.followUp[name]))])) : null,
    calls: tally(rows.map((row) => row.calls)),
    roles: Object.fromEntries(roleNames.map((role) => {
      // A run that never ran leaves every total of the role unknown.
      const own = rows.map((row) => row.roles[role] ?? (row.status === 'completed' ? null : { sessions: null, elapsedMs: null, usage: {} })).filter(Boolean)
      return [role, { sessions: tally(own.map((entry) => entry.sessions)), elapsedMs: tally(own.map((entry) => entry.elapsedMs)),
        usage: Object.fromEntries(USAGE.map((part) => [part, tally(own.map((entry) => entry.usage[part] ?? null))])) }]
    })),
  }
}

// ---- conclusions ----

const NEXT = {
  'not-live': 'Run the same plan with live sessions; replayed and simulated runs are never ranked.',
  'pairs-incomplete': 'Run the missing or failed trials of the pairs under the same plan.',
  'grades-pending': 'Have an independent assessor grade the pending packets.',
  'settings-unmatched': 'Rerun with the planned settings and keep the model the provider confirms.',
  'mixed-versions': 'Rerun both conditions with one model version and one host.',
  'checks-unobserved': 'Run the hidden behavior checks on both changes of every pair.',
  'too-few-repetitions': `Plan at least ${MIN_REPETITIONS} repetitions of every case.`,
  'judgement-only': 'Decide speed from the on-demand pair.',
  'timing-missing': 'Capture the time of every delivered message and decision from one clock.',
  'timing-mixed': 'Add repetitions, or cases that separate the two, before choosing.',
  'added-cost': 'Explain where the added follow-up effort goes, or measure it again on new cases.',
  'reference-unqualified': 'Repair or replace the reference before comparing again.',
  'reference-unproven': 'Complete and grade every reference run.',
  'disqualified': 'Fix the cause of the failure and compare again on new cases.',
  'more-wrong-decisions': 'Change how the candidate decides and compare again on new cases.',
  'slower': 'Try another candidate on the same cases.',
}
const why = (code, reason) => ({ code, reason, next: NEXT[code] ?? null })

const failedIn = (rows) => rows.flatMap((row) => [
  row.grade?.verdict === 'blocking' && 'graded blocking',
  Object.values(row.checks).includes(false) && 'behavior check failed',
  row.routing?.missedReferral && 'missed required review',
].filter(Boolean).map((code) => ({ code, caseId: row.caseId, condition: row.condition, repetition: row.repetition })))

function mixedVersions(candidate, reference) {
  const differ = (values) => new Set(values.filter(Boolean).map((value) => JSON.stringify(value, Object.keys(value).sort()))).size > 1
  const roles = (rows) => [...new Set(rows.flatMap((row) => Object.keys(row.roles)))]
  const confirmed = (rows, role) => rows.flatMap((row) => row.roles[role]?.confirmed ?? [])
  const planned = (rows, role) => JSON.stringify(rows[0]?.trial.roles[role] ?? null)
  return roles([...candidate, ...reference]).some((role) => differ(confirmed(candidate, role)) || differ(confirmed(reference, role)) ||
      // A role both conditions plan alike must be the same model in both.
      (planned(candidate, role) === planned(reference, role) && differ(confirmed([...candidate, ...reference], role)))) ||
    ['platform', 'arch', 'node', 'git'].some((part) => new Set([...candidate, ...reference].map((row) => row.record?.host?.[part]).filter(Boolean)).size > 1)
}

// Why the pairs cannot be ranked, empty when they can.
function doubts(plan, candidate, reference) {
  const all = [...candidate, ...reference], found = []
  const some = (code, rows, reason) => { if (rows.length) found.push(why(code, `${rows.length} of ${all.length} runs ${reason}`)) }
  some('not-live', all.filter((row) => row.source && !LIVE.includes(row.source)), 'are replayed or simulated')
  some('pairs-incomplete', all.filter((row) => row.status !== 'completed'), 'are missing or not completed')
  some('grades-pending', all.filter((row) => !row.grade), 'have no grade')
  const unmatched = all.filter((row) => row.unmatched.length)
  some('settings-unmatched', unmatched, `differ from the plan or lack confirmation (${[...new Set(unmatched.flatMap((row) => row.unmatched))].join(', ')})`)
  if (mixedVersions(candidate, reference)) found.push(why('mixed-versions', 'the compared runs used different model versions or hosts'))
  some('checks-unobserved', all.filter((row) => row.status === 'completed' && Object.values(row.checks).includes(null)), 'have a behavior check nobody ran')
  if (plan.study === 'engineering') some('checks-unobserved', all.filter((row) => row.status === 'completed' && !Object.keys(row.checks).length), 'have no behavior check')
  if (plan.repetitions < MIN_REPETITIONS) found.push(why('too-few-repetitions', `the plan holds ${plan.repetitions} repetition(s) of a case`))
  return found
}

const qualifies = (rows) => !failedIn(rows).length && rows.every((row) => row.status === 'completed' && row.grade && !row.unmatched.length && LIVE.includes(row.source) &&
  !Object.values(row.checks).includes(null))

// Strictly faster means earlier in over half the paired repetitions, ties counted in the denominator.
function speedOf(plan, candidate, reference) {
  const engineering = plan.study === 'engineering'
  const first = engineering ? 'wallMs' : 'firstResponseMs', final = engineering ? 'wallMs' : 'recommendationMs'
  return plan.cases.map(({ id }) => {
    const own = candidate.filter((row) => row.caseId === id)
    const pairs = own.map((row) => [row, reference.find((other) => other.caseId === id && other.repetition === row.repetition)])
    const known = pairs.every(([a, b]) => [a[first], a[final], b?.[first], b?.[final]].every((value) => value != null))
    return { caseId: id, pairs: pairs.length, measure: first,
      faster: known ? pairs.filter(([a, b]) => a[first] < b[first]).length : null,
      slower: known ? pairs.filter(([a, b]) => b[first] < a[first]).length : null,
      finalMedianMs: known ? { candidate: median(pairs.map(([a]) => a[final])), reference: median(pairs.map(([, b]) => b[final])) } : null }
  })
}

function addedCost(candidate, reference) {
  const more = ['wallMs', 'sessions', 'tokens'].flatMap((name) => {
    const own = median(candidate.map((row) => row.followUp[name])), base = median(reference.map((row) => row.followUp[name]))
    return own === null || base === null ? [`${name} unknown`] : own > base ? [`more ${name}`] : []
  })
  return more.length ? why('added-cost', `the added follow-up cost is unexplained: ${more.join(', ')}`) : null
}

function conclude(plan, rows, [name, control, differs]) {
  const of = (condition) => rows.filter((row) => row.condition === condition)
  const candidate = of(name), reference = of(control)
  const prescribed = candidate.every((row) => row.trial.referral === 'prescribed')
  // A failure of the same coordinator under the other referral policy counts against it too.
  const everywhere = (condition) => plan.study === 'coordination'
    ? rows.filter((row) => row.trial.coordinator === of(condition)[0].trial.coordinator) : of(condition)
  const disqualified = failedIn(everywhere(name)), referenceFailed = failedIn(everywhere(control))
  const base = { candidate: name, reference: control, differs, disqualified, referenceFailed, speed: prescribed ? [] : speedOf(plan, candidate, reference) }
  const quality = (set) => {
    const { blocking, checks, regressions, findings } = totals(set)
    return { blocking, checksFailed: checks.failed, regressions, findings }
  }
  const result = (outcome, reasons) => ({ ...base, quality: { candidate: quality(candidate), reference: quality(reference) }, outcome, reasons })
  const keep = (reasons) => {
    if (referenceFailed.length) return result('inconclusive', [...reasons, why('reference-unqualified', 'the reference has a blocking failure too')])
    if (!qualifies(reference)) return result('inconclusive', [...reasons, why('reference-unproven', 'the reference is not shown to qualify')])
    return result('retain-reference', reasons)
  }

  const open = doubts(plan, candidate, reference)
  if (disqualified.length) {
    const failure = why('disqualified', `${name} is disqualified: ${[...new Set(disqualified.map((entry) => `${entry.code} on ${entry.caseId}`))].join(', ')}`)
    // A replay or a simulation settles nothing in either direction.
    return open.some((entry) => entry.code === 'not-live') ? result('inconclusive', [failure, ...open]) : keep([failure])
  }
  if (open.length) return result('inconclusive', open)
  if (prescribed) return result('inconclusive', [why('judgement-only', 'a prescribed review tests judgement, not speed; no blocking failure was observed')])

  const worse = [['unnecessaryReferral', 'needless referrals'], ['needlessQuestion', 'needless questions'], ['missedQuestion', 'missed owner questions']]
    .filter(([field]) => {
      const number = (set) => set.filter((row) => row.routing?.[field]).length
      return number(candidate) > number(reference)
    }).map(([, label]) => label)
  if (worse.length) return keep([why('more-wrong-decisions', `${name} has more ${worse.join(' and ')}`)])
  if (base.speed.some((entry) => entry.faster === null)) return result('inconclusive', [why('timing-missing', 'a paired run lacks a needed time')])
  const wins = (entry) => entry.faster > entry.pairs / 2 && entry.finalMedianMs.candidate <= entry.finalMedianMs.reference
  if (base.speed.every(wins)) {
    const cost = plan.study === 'engineering' ? addedCost(candidate, reference) : null
    return cost ? result('inconclusive', [cost]) : result('recommend', [why('faster', `${name} is faster in most paired repetitions of every case without a quality loss`)])
  }
  if (base.speed.every((entry) => entry.slower > entry.pairs / 2 && entry.finalMedianMs.candidate >= entry.finalMedianMs.reference)) {
    return keep([why('slower', `${control} is faster in most paired repetitions of every case`)])
  }
  return result('inconclusive', [why('timing-mixed', 'the paired times are tied or disagree between cases or measures')])
}

// ---- Markdown ----

const shown = (value) => value === null || value === undefined ? 'unknown' : String(value)
const part = (entry) => entry.of ? `${entry.count}/${entry.of}` : 'unknown'
const range = (entry) => entry.median === null ? 'unknown' : `${entry.median} (${entry.min}–${entry.max})${entry.unknown ? `, ${entry.unknown} unknown` : ''}`
const total = (entry) => entry.total !== null ? String(entry.total) : `unknown (known ${shown(entry.known)}, ${entry.unknown} missing)`
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.join(' | ')} |`)]

const findingList = (findings) => Object.entries(findings).map(([kind, count]) => `${kind} ${count}`).join(', ') || 'none reported'
const qualityLine = (entry) => `blocking ${part(entry.blocking)}, checks failed ${entry.checksFailed}, regressions ${entry.regressions}, findings ${findingList(entry.findings)}`

function markdown(data) {
  const cells = [...data.cells, ...data.conditions.map((entry) => ({ caseId: 'all', ...entry }))]
  const label = (entry) => [entry.caseId, entry.condition]
  return [
    `# ${data.study} pilot (kit ${data.kit})`,
    '',
    '## Conclusions',
    ...(data.comparisons.length ? data.comparisons.flatMap((entry) => [
      `- ${entry.candidate} against ${entry.reference} (${entry.differs}): **${entry.outcome}**`,
      ...entry.reasons.map((reason) => `  - ${reason.reason}.${reason.next ? ` Next: ${reason.next}` : ''}`),
      `  - ${entry.candidate}: ${qualityLine(entry.quality.candidate)}`,
      `  - ${entry.reference}: ${qualityLine(entry.quality.reference)}`,
    ]) : ['- The plan holds no comparable pair of conditions.']),
    '',
    '## Decision quality',
    ...table(['case', 'condition', 'completed', 'blocking', 'missed referrals', 'needless referrals', 'wrong after advice', 'failed reviews', 'missed questions', 'needless questions', 'owner answers', 'manual steps', 'pending grades'],
      cells.map((entry) => [...label(entry), `${entry.runs.completed}/${entry.planned}`, part(entry.blocking), part(entry.missedReferrals), part(entry.unnecessaryReferrals),
        part(entry.wrongAfterAdvice), part(entry.failedReviews), part(entry.missedQuestions), part(entry.needlessQuestions),
        total(entry.ownerAnswers), total(entry.manualSteps), entry.pendingGrades])),
    '',
    '## Implementation quality',
    ...table(['case', 'condition', 'changes completed/failed/incomplete/missing', 'checks passed/failed/unknown', 'regressions', 'risks credited'],
      cells.map((entry) => [...label(entry), [entry.changes.completed, entry.changes.failed, entry.changes.incomplete, entry.changes.missing].join('/'),
        `${entry.checks.passed}/${entry.checks.failed}/${entry.checks.unknown}`, entry.regressions, entry.risks.of ? `${entry.risks.credited}/${entry.risks.of}` : 'unknown'])),
    '',
    '## Time (ms, median and range of matched runs) and calls',
    ...table(['case', 'condition', 'first useful response', 'recommendation', 'expert wait', 'work time', 'follow-up time', 'follow-up tokens', 'calls'],
      cells.map((entry) => [...label(entry), ...TIMES.map((name) => range(entry.time[name])),
        entry.followUp ? range(entry.followUp.wallMs) : '-', entry.followUp ? range(entry.followUp.tokens) : '-', total(entry.calls)])),
    '',
    '## Roles',
    ...table(['condition', 'role', 'confirmed settings', 'sessions', 'session time (ms)', ...USAGE],
      data.conditions.flatMap((entry) => Object.entries(entry.roles).map(([role, use]) => [entry.condition, role, data.models[entry.condition][role].join(', '),
        total(use.sessions), total(use.elapsedMs), ...USAGE.map((name) => total(use.usage[name]))]))),
    '',
    '## Findings',
    ...data.conditions.map((entry) => `- ${entry.condition}: ${findingList(entry.findings)}`),
    '',
    '## Limits',
    ...data.limitations.map((line) => `- ${line}`),
    '',
  ].join('\n')
}

// grades: { key, assessments } from blindPackets and the assessor, or null. Returns { totals, markdown }.
export function report(plan, records, grades = null, { cases = CASES } = {}) {
  const byKey = joinGrades(plan, records, grades)
  const rows = plan.trials.map((trial) => rowOf(plan, trial, byKey.get(trial.key) ?? null, caseOf(trial, cases)))
  const models = Object.fromEntries(plan.conditions.map((condition) => {
    const own = rows.filter((row) => row.condition === condition)
    return [condition, Object.fromEntries([...new Set(own.flatMap((row) => Object.keys(row.roles)))].map((role) =>
      [role, [...new Set(own.flatMap((row) => row.roles[role]?.confirmed ?? []).map((route) =>
        route?.tool && route.model && route.effort ? `${route.tool}/${route.model}@${route.effort}` : 'unknown'))].sort()]))]
  }))
  const data = {
    study: plan.study, kit: plan.kit.version, repetitions: plan.repetitions, models,
    conditions: plan.conditions.map((condition) => ({ condition, ...totals(rows.filter((row) => row.condition === condition)) })),
    cells: plan.cases.flatMap(({ id }) => plan.conditions.map((condition) => ({ caseId: id, condition,
      ...totals(rows.filter((row) => row.caseId === id && row.condition === condition)) }))),
    comparisons: COMPARISONS[plan.study].filter((pair) => plan.conditions.includes(pair[0]) && plan.conditions.includes(pair[1]))
      .map((pair) => conclude(plan, rows, pair)),
    limitations: [
      'Small samples: the numbers describe these runs and no general rate.',
      'One independent assessor graded each packet. Only known identifying labels were masked.',
      'Synthetic cases do not show how a change behaves in a large project.',
      'A conclusion changes no route, skill or spec; a change is a separate decision.',
      ...(plan.study === 'engineering' ? ['Speed here is the work time of both changes, and a gain with more follow-up effort is held back.'] : []),
      ...(rows.some((row) => row.source && !LIVE.includes(row.source)) ? ['Replayed or simulated runs are included and never ranked.'] : []),
    ],
  }
  return { totals: data, markdown: markdown(data) }
}
