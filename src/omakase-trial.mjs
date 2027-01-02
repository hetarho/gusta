// The trial of a bare core (ARCH-76). omakase.mjs owns the transaction and the clock.
// A result names its place in the plan. Verdicts follow the order of trial.questions, even for a partial trial.
const text = (value, limit = Infinity) => typeof value === 'string' && value.trim().length > 0 &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) && [...value].length <= limit
const line = (value) => text(value, 300)
const fates = ['succeeded', 'failed']

export function knownProducts(known) {
  if (!Array.isArray(known) || !known.every((item) => text(item?.product) && text(item.why) &&
    fates.includes(item.fate) && typeof item.sure === 'boolean') || !fates.every((fate) => known.some((item) => item.fate === fate))) return null
  return known.map(({ product, fate, why, sure }) => ({ product, fate, why, sure }))
}

export function trialPlan({ questions, departure = null }, [least, most]) {
  if (!Array.isArray(questions) || questions.length < least || questions.length > most ||
    !questions.every((q) => line(q?.question) && line(q.trial) && line(q.mark) && ['script', 'sessions'].includes(q.by))) return null
  if (departure !== null && ![departure?.what, departure?.why, departure?.better].every((part) => text(part))) return null
  return { questions: questions.map(({ question, trial, mark, by }) => ({ question, trial, mark, by })),
    departure: departure && { what: departure.what, why: departure.why, better: departure.better } }
}

export const trialsHere = (record) => (record.trials ?? []).filter(({ cycle, discussion }) => cycle === record.cycle && discussion === record.discussion)
const sameQuestion = (a, b) => a.question === b.question && a.mark === b.mark
export const previousTrialProposal = (record) => record.proposals.findLast((p) => p.approvedAt && p.discussion === record.discussion && p.idea === record.winner)

// Match by question and mark, not position: the riskiest one may have moved up.
function places(record) {
  const prior = previousTrialProposal(record)
  const look = prior && record.looks?.findLast(({ feature }) => record.features.some((f) => f.id === feature && f.cycle === prior.cycle))
  return record.plan.questions.flatMap((q, index) => {
    const old = prior?.questions.findIndex((other) => sameQuestion(q, other)) ?? -1
    if (old < 0) return [index]
    const tried = look?.tried
    const result = tried?.results?.find(({ question }) => question === old)
    const missed = result?.met === false || (tried && tried.reason !== 'machine' && q.by === 'script' && result?.met !== true)
    return missed ? [index] : []
  })
}

export function planTrial(record, retry = null) {
  const questions = retry?.questions ?? places(record)
  if (!questions.length) return false
  record.trials.push({ id: `t${record.trials.length + 1}`, cycle: record.cycle, discussion: record.discussion, idea: record.winner,
    attempt: (retry?.attempt ?? 0) + 1, state: 'planned', branch: null, commit: null, open: null, reason: null,
    // A drop replaces the live plan. Keep the marks that give these places and results their meaning.
    plan: structuredClone(record.plan), questions, results: [], words: [], outcome: null })
  return true
}

export function trialResults(questions, results) {
  if (!Array.isArray(results) || results.length !== questions.length) return null
  const ordered = questions.map((question) => results.find((item) => item?.question === question))
  if (!ordered.every((item) => item && [true, false, null].includes(item.met) && text(item.value, 120) && line(item.how) && line(item.limits))) return null
  return ordered.map(({ question, value, met, how, limits }) => ({ question, value, met, how, limits }))
}

// trial.json names no question or revision. Only the frozen plan and the branch tip can supply those.
const exactKeys = (item, keys) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).length === keys.length && keys.every((key) => Object.hasOwn(item, key))

export function trialFile({ questions, plan }, file) {
  if (!exactKeys(file, ['results', 'run', 'open'])) return { error: 'expected only results, run and open' }
  const { results, run, open } = file
  if (!Array.isArray(results) || results.length !== questions.length) return { error: `expected ${questions.length} results in trial order` }
  if (!results.every((item) => exactKeys(item, ['value', 'met', 'how', 'limits']))) return { error: 'each result needs only value, met, how and limits' }
  const checked = trialResults(questions, results.map((item, index) => ({ ...item, question: questions[index] })))
  if (!checked) return { error: 'use true, false or null for met and plain lines for value (120 characters), how and limits (300 each)' }
  const scripted = questions.some((index) => plan.questions[index].by === 'script')
  if (scripted ? !line(run) : run !== null) return { error: scripted ? 'run needs a command (one line up to 300 characters)' : 'use null for run with session comparisons alone' }
  if (open !== null && !line(open)) return { error: 'open needs a command (one line up to 300 characters) or null' }
  return { results: checked, open }
}

export function proceedTrial(trial, { id, state, branch, commit, open = null, results, reason }) {
  if (trial.id !== id) return 'not-next'
  if (state === 'working') {
    trial.state = state
    return null
  }
  if (trial.state !== 'working') return 'not-next'
  if (state === 'left' && text(reason)) {
    const untried = trial.questions.map((question) => ({ question, value: '', met: null, how: '', limits: '' }))
    Object.assign(trial, { state, reason, results: untried })
    return null
  }
  const checked = trialResults(trial.questions, results)
  if (state !== 'done' || !checked || !text(branch) || !text(commit) || open !== null && !text(open)) return 'value'
  Object.assign(trial, { state, branch, commit, open, results: checked })
  return null
}

export function reviewTrial(trial, { id, participant, holds, text: words }, missing) {
  if (trial.id !== id) return 'not-next'
  if (!missing.includes(participant)) return 'participant'
  if (!Array.isArray(holds) || holds.length !== trial.questions.length || !holds.every((v) => typeof v === 'boolean') || !text(words)) return 'value'
  trial.words.push({ participant, holds, text: words })
  return null
}

export const trialVerdicts = ({ results, words }) => results.map(({ met }, index) =>
  met === true && words.filter(({ holds }) => holds[index]).length * 2 > words.length)

// Only the measured result and the verdicts decide whether the plan can be proposed.
export function settleTrial(record, input, limits, { draft, propose, finish }) {
  const { action, missed, change, plan, id } = input
  const tried = trialsHere(record), trial = tried.at(-1)
  if (id !== undefined && id !== trial.id) return 'not-next'
  if (trialVerdicts(trial).every(Boolean)) {
    if (action !== 'propose') return 'value'
    trial.outcome = 'passed'
    propose()
    return null
  }
  if (action === 'change' && trial.attempt < limits.triesPerIdea) {
    if (!text(missed) || !text(change) || !plan || !Array.isArray(plan.features) || plan.features.length > record.plan.features.length) return 'value'
    const revised = draft({ ...record.plan, ...plan })
    const old = record.plan.questions
    if (!revised || revised.questions.length !== old.length || !old.every((q, i) => sameQuestion(q, revised.questions[i]))) return 'value'
    record.plan = { ...record.plan, ...revised }
    Object.assign(trial, { outcome: 'changed', missed, change })
    planTrial(record, trial)
    return null
  }
  if (action !== 'drop') return 'value'
  trial.outcome = 'dropped'
  const used = new Set(tried.map(({ idea }) => idea))
  const next = record.order?.find((idea) => !used.has(idea))
  if (next && used.size < limits.ideasTried) Object.assign(record, { winner: next, plan: null })
  else finish()
  return null
}

// A proposal is a snapshot. Neither a later answer nor a change of the live plan can rewrite its evidence.
export function trialEvidence(record, changesTried) {
  const { questions, objection, departure } = record.plan
  if (!questions) return {}
  const prior = previousTrialProposal(record)
  const trial = trialsHere(record).findLast((entry) => entry.outcome === 'passed' && entry.idea === record.winner)
  const results = questions.map((q, question) => {
    const index = prior?.questions.findIndex((other) => sameQuestion(q, other))
    const result = trial?.results.find((item) => item.question === question) ?? prior?.results[index]
    return { ...result, question }
  })
  const beforeCore = changesTried || record.proposals.some((p) => p.idea === record.winner && p.discussion === record.discussion && p.beforeCore)
  return { idea: record.winner, questions, results, objection, departure, beforeCore: Boolean(beforeCore) }
}
