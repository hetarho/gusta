// The record of an omakase project (ARCH-59), in one file of the clone, and the one answer to what its next step is.
// The steps are carried out elsewhere (omakase-talk.mjs, the host): this module says which one is due and writes what came
// of it.
import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { IDEA_REJECTIONS, VOTE_REJECTIONS } from './agent-adapter.mjs'
import { agentCatalog, familyTier, modelFamily, SIGNED_OUT_FOR_PROJECTS } from './agent-catalog.mjs'
import { effortsFromSettings, minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { MIN_PACE } from './agent-route.mjs'
import { scoreRoutes } from './agent-score.mjs'
import { ENV, readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { addFeature, beginLook, failLook, lookDue, reshape } from './omakase-looks.mjs'
import { knownProducts, planTrial, proceedTrial, reviewTrial, settleTrial, trialEvidence, trialPlan, trialsHere, trialVerdicts } from './omakase-trial.mjs'
import { runnableLabels } from './orchestrator-tool.mjs'
import { removeProject } from './project-registry.mjs'
import { accountPace, activeLimits, earliestReset, fiveHourShare, GUESS_MS, limitHolds, modelGroup, modelShare, readLimits } from './provider-limits.mjs'
import { readRanking } from './route-score.mjs'
import { EFFORTS } from './spec-format.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { vibeSession } from './vibe-session.mjs'
import { inspectWorkspace } from './workspace.mjs'

// participants, least: how many discuss. ideas: those one participant names. features: those of one plan. lastPart: the share
// of the period in which no feature and no look starts, never fewer than lastPartHours. lookFailures: how often a
// session of one look may fail before the work goes on without it. text: characters of the owner's direction, advice or words about a proposal.
// proposalHours: the time to a proposal, from the start, `more` or `another`.
export const OMAKASE = Object.freeze({ hours: Object.freeze([3, 6, 12, 24, 72, 168]), participants: 3, least: 2, discussions: 2, ideas: 2, features: 5, lookFailures: 2,
  questions: Object.freeze([2, 3]), triesPerIdea: 2, ideasTried: 2,
  leftInRow: 3, lastPart: 0.1, lastPartHours: 1, repairs: 2, publishFailures: 3, text: 2000, proposalHours: 24 })
// `proposing`, where the work waits for the owner's approval, is none of these.
export const OMAKASE_WORKING = Object.freeze(['discussing', 'planning', 'building', 'checking', 'publishing'])
// The number that a message keeps for its round, and the order in which the rounds are due. An older record has no revision.
export const [IDEAS, OBJECTIONS, VOTE, REVISION] = [1, 2, 3, 4]
export const ROUND_ORDER = Object.freeze([IDEAS, OBJECTIONS, REVISION, VOTE])
export const isBefore = (a, b) => ROUND_ORDER.indexOf(a) < ROUND_ORDER.indexOf(b)
// The five answers of the report at the handover, in the order in which they are read.
export const OMAKASE_REPORT = Object.freeze(['what', 'why', 'value', 'appeal', 'audience'])
// The goal of an omakase project (ARCH-71). Every prompt that decides or judges opens with it, before any limit.
export const OMAKASE_GOAL = `## The goal
Make an attractive product of production quality, the way a small company makes one. The bar: the person it is for would choose it over what they use now, keep using it and find it worth paying for, and nobody would be embarrassed to show it to customers.
- It has a look of its own, real words and pictures, and states for empty, loading, failed and full.
- The finished product passes the questions that it stands or falls by.
- Its key flows work from the first visit to the return on another day.
- It need not be large. A first version of something large counts when what it does is finished.`
// What such a product may have (ARCH-73), the same for every session that plans or builds it.
export const OMAKASE_PRODUCT_RULES = `- The product starts and its key flows work with no value entered by the owner.
- It runs as one process that serves HTTP on the port it is given in $PORT. No database and no other service runs beside it.
- It may keep data in files of its own, a database file included, in the folder that DATA_DIR names, else inside its checkout. A change of the stored form keeps what is stored, and the version before can still read it.
- It may have accounts of its own. It takes no more personal data than it needs and says at the sign-up what is kept. Passwords are stored as salted hashes of a slow function, nobody sees the data of another, and an account can be deleted with its data.
- Payment and outside services, a sign-in through another company and the sending of mail included, are built as a whole flow behind one boundary, with a stand-in that works without the service. The screen says that it is a test, never asks for real card data and never claims that money moved or a letter was sent.
- Nobody opens an account at a service, pays, or enters, asks for or reads its values.
- No health, identity or payment data of real people, and no use of a person's data beyond the product itself.`
const HOUR = 3600000

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const iso = (ms) => new Date(ms).toISOString()
const isText = (value) => typeof value === 'string' && value.trim().length > 0
export const omakaseFile = (runtime) => path.join(runtime, 'omakase.json')

// From the start until the owner took the project over or put it away.
export const isOmakase = (record) => Boolean(record) && !['taken', 'away'].includes(record.state)

const LANGUAGES = ['ko', 'en']
export const isOmakaseLanguage = (value) => LANGUAGES.includes(value)
// The language for the owner's texts: the saved choice, else what `fallback` reads. An older record has none, and an
// unsupported one counts as none.
export const omakaseLanguage = async (record, fallback = readUiLanguage) => isOmakaseLanguage(record?.language) ? record.language : fallback()

// ---- Who takes part

// Two versions of one family count as one model. A tool at its own setting has no name for its model.
export const modelOf = ({ tool, model }) => model ? modelFamily(tool, model) ?? model : `${tool}:own`

export const sameRoute = (a, b) => a.tool === b.tool && (a.model ?? null) === (b.model ?? null)

// Every account and model that can run now, the best first for the kind of work (ARCH-52). An account that the score drops
// stands behind the others, and one past the switch rule behind all that are under it. author: the route under review.
export function omakaseRoutes({ catalog, limits, policy, minPace = null, ranking = null, efforts = {}, kind = 'orchestrate', author = null, now }) {
  const store = limits ?? { entries: [] }, active = activeLimits(store, now), wanted = EFFORTS.indexOf(efforts.coordinator)
  const effortFor = (list = []) => {
    const known = wanted < 0 ? [] : EFFORTS.filter((effort) => list.includes(effort))
    return known.findLast((effort) => EFFORTS.indexOf(effort) <= wanted) ?? known[0] ?? null
  }
  const seats = policy.tools.flatMap((tool, place) => {
    const entry = catalog.tools.find((item) => item.tool === tool)
    if (!entry?.installed || entry.loggedIn === false && !entry.accounts || entry.status === SIGNED_OUT_FOR_PROJECTS) return []
    const listed = entry.models.filter(({ superseded }) => !superseded), models = listed.length ? listed : [{ model: null }]
    return runnableLabels(catalog, tool, policy).flatMap((account) => models.map(({ model, efforts: takes }) => {
      const { tier } = familyTier(tool, model), { pace = null, unused = null } = accountPace(store, tool, account, now, model) ?? {}
      // The order breaks a tie: the tool that the policy names first, and its largest model.
      return { tool, account, model, effort: effortFor(takes), tier, order: place * 10 - tier, pace, unused,
        fiveHour: modelGroup(tool, model) ? null : fiveHourShare(store, tool, account, now),
        past: policy.switchAt !== null && modelShare(store, tool, model, now, account) >= policy.switchAt }
    }))
  }).filter((seat) => !active.some((limit) => (limit.account ?? DEFAULT_ACCOUNT) === seat.account && limitHolds(limit, seat)))
  return [seats.filter(({ past }) => !past), seats.filter(({ past }) => past)].flatMap((entries) => {
    const { ordered, dropped } = scoreRoutes(entries, { kind, ranking, minPace: minPace ?? MIN_PACE, author })
    return ordered[0]?.lastResort ? ordered : [...ordered, ...dropped]
  }).map(({ tool, account, model, effort }) => ({ tool, account, model, effort }))
}

// Those that a command can still use: none that it closed, and none that a session of it could not use (`out` of readerDesk).
export const openRoutes = (routes, { closed = [], out = [] }) => routes.filter((route) => !closed.some((other) => sameRoute(other, route)) &&
  !out.some((block) => (!block.account || block.account === route.account) && limitHolds(block, route)))

// Who discusses, the orchestrator first: the best route of each tool, and with one tool alone further models of it.
// routes: those that can run now, the best first. Fewer than OMAKASE.least: the project does not start.
export function chooseParticipants(routes) {
  const chosen = []
  const seat = (fits) => {
    for (const route of routes) {
      if (chosen.length < OMAKASE.participants && fits(route) && !chosen.some((other) => modelOf(other) === modelOf(route))) chosen.push(route)
    }
  }
  seat(({ tool }) => !chosen.some((other) => other.tool === tool))
  if (new Set(chosen.map(({ tool }) => tool)).size === 1) seat(({ tool }) => tool === chosen[0].tool)
  return chosen
}

export const seated = (record) => record.participants.filter(({ out }) => !out)
// The change that gives the orchestrator's seat to the best route, also where that is another participant's. null: none is left.
export function orchestratorAfter(record, routes) {
  const others = seated(record).filter(({ id }) => id !== record.orchestrator), holder = (route) => others.find((other) => sameRoute(other, route))
  const next = routes.find((route) => holder(route) || !others.some((other) => modelOf(other) === modelOf(route)))
  return !next ? null : holder(next) ? ['orchestrator', { participant: holder(next).id }] : ['replace', { participant: record.orchestrator, by: next }]
}
// Of `among`, those whose seat has no entry yet. An entry of the one who sat there before counts for the seat.
function missingFrom(record, entries, among = seated(record)) {
  const seatOf = (id) => record.participants.find((participant) => participant.id === id)?.seat
  const done = new Set(entries.map(({ participant }) => seatOf(participant)))
  return among.filter(({ seat }) => !done.has(seat)).map(({ id }) => id)
}

// ---- The discussion

// A revision holds only with all of these.
const holds = (revision) => [revision.who, revision.instead, revision.better].every(isText)
// What a revision changes of its idea. An empty `purpose` or `why` keeps the earlier text, as does a `needs` that is no list.
const revised = (idea, { purpose, who, instead, better, why, needs, known }) => ({ ...idea, who, instead, better, ...(known?.length ? { known } : {}),
  ...(isText(purpose) ? { purpose } : {}), ...(isText(why) ? { why } : {}), ...(Array.isArray(needs) ? { needs } : {}) })
// The first entry of a list for each idea.
const onePerIdea = (entries) => entries.filter(({ idea }, index) => entries.findIndex((entry) => entry.idea === idea) === index)
// The reason most voters gave where more than half of those other than the author reject the idea, else null. The first of
// IDEA_REJECTIONS wins a tie.
function rejectionOf(id, author, votes) {
  const others = votes.filter(({ participant }) => participant !== author)
  const reasons = others.flatMap(({ rejections = [] }) => onePerIdea(rejections).filter(({ idea }) => idea === id)).map(({ reason }) => reason)
  if (reasons.length * 2 <= others.length) return null
  const given = (reason) => reasons.filter((other) => other === reason).length
  return [...IDEA_REJECTIONS].sort((a, b) => given(b) - given(a))[0]
}

// The ideas of the last discussion in `messages` as they stand, with their points, and the winner's id: null while no idea
// is left. Only its author revises or withdraws an idea. `rejected` counts over the votes in `messages`, so the final state
// needs a complete vote. A rejected idea keeps its points, so that those of the others stay. `needs` is stored in records
// from before only: it bars an idea where the discussion is finished (`keepBarred`), and nobody in a vote that is open.
export function tally(messages, orchestrator, { keepBarred = false } = {}) {
  const last = Math.max(0, ...messages.map(({ discussion = 1 }) => discussion)), said = messages.filter(({ discussion = 1 }) => discussion === last)
  const votes = said.filter(({ round }) => round === VOTE)
  const ideas = said.flatMap(({ participant, ideas = [] }) => ideas.map((idea) => {
    const own = said.filter((message) => message.participant === participant)
    const withdrawn = own.filter(({ round }) => round === OBJECTIONS || round === REVISION)
      .flatMap(({ withdraw = [] }) => withdraw).find((entry) => entry.idea === idea.id)
    const now = own.filter(({ round }) => round === REVISION).flatMap(({ revisions = [] }) => revisions)
      .filter((revision) => revision.idea === idea.id && holds(revision)).reduce(revised, { who: '', instead: '', better: '', ...idea })
    return { ...now, participant, withdrawn: withdrawn ? withdrawn.reason ?? '' : null, barred: keepBarred && Boolean(now.needs?.length), rejected: rejectionOf(idea.id, participant, votes), points: 0 }
  }))
  const left = ideas.filter(({ withdrawn, barred }) => withdrawn === null && !barred)
  const rankingOf = ({ ranking = [] }) => [...new Set(ranking)].filter((id) => left.some((idea) => idea.id === id))
  for (const message of said) rankingOf(message).forEach((id, place) => { left.find((idea) => idea.id === id).points += left.length - place })
  const own = said.filter(({ participant }) => participant === orchestrator).flatMap(rankingOf)
  const place = ({ id }) => own.includes(id) ? own.indexOf(id) : own.length
  const order = left.filter(({ rejected }) => !rejected).sort((a, b) => b.points - a.points || place(a) - place(b)).map(({ id }) => id)
  return { ideas, order, winner: order[0] ?? null }
}

// Whether the vote of `discussion` is over: it has its winner, another followed it, or it left no idea, also when more was
// given after that.
export const discussionFinished = (record, discussion = record.discussion) => discussion < record.discussion || record.winner !== null ||
  record.end?.reason === 'no-idea' || record.cycle > 1 && !['discussing', 'resting'].includes(record.state)
// A vote that is settled now barred nobody, so that the record drops what would bar an idea once it is read as finished.
const unbar = (record) => messagesOf(record).forEach(({ ideas = [], revisions = [] }) => [...ideas, ...revisions].forEach((entry) => delete entry.needs))
// Those of the discussion that runs, or that settled the winner.
export const messagesOf = (record) => record.messages.filter(({ discussion }) => discussion === record.discussion)
// The rounds and reviews that go on without a participant, whose answers there could not be read.
const skipsOf = (record, kind, round) => record.skips.filter((skip) => skip.kind === kind && skip.round === round && skip.cycle === record.cycle && skip.discussion === record.discussion)
// The round that still lacks a message, with the participants it lacks. null: all rounds are complete.
function openRound(record) {
  for (const round of ROUND_ORDER) {
    const missing = missingFrom(record, [...messagesOf(record).filter((message) => message.round === round), ...skipsOf(record, 'message', round)])
    if (missing.length) return { discussion: record.discussion, round, missing }
  }
  return null
}

// ---- What is due

// Entries of `reviews`: one of a participant on the plan of a cycle, or on the whole in one round before the deployment.
// A plan after `another` or a dropped idea is reviewed anew. A changed core keeps the review.
function reviewRound(record, kind) {
  if (kind !== 'plan') return record.check
  const dropped = (record.trials ?? []).filter((t) => t.cycle === record.cycle && t.outcome === 'dropped')
  const declined = (record.proposals ?? []).filter((p) => p.cycle === record.cycle && p.turnedDown)
  return 1 + dropped.length + declined.length
}
export const reviewsOf = (record, kind) => record.reviews.filter((review) => review.kind === kind && review.cycle === record.cycle && review.round === reviewRound(record, kind))
const toReview = (record, kind) => missingFrom(record, [...reviewsOf(record, kind), ...skipsOf(record, kind, reviewRound(record, kind))], seated(record).filter(({ id }) => id !== record.orchestrator))
// The first reviewer who did not name the idea argues against it. A skipped seat cannot take that part.
export function planObjector(record) {
  const author = messagesOf(record).find(({ ideas }) => ideas.some(({ id }) => id === record.winner))?.participant
  const available = missingFrom(record, skipsOf(record, 'plan', reviewRound(record, 'plan')), seated(record).filter(({ id }) => id !== record.orchestrator))
  return available.find((id) => id !== author) ?? available[0]
}
const blocking = (record) => reviewsOf(record, 'final').flatMap(({ findings }) => findings).filter((finding) => finding.blocking)
// What does not work yet, by the last review of the whole. What blocked in an earlier look has had its repair since.
export function missingOf(record) {
  const reviews = record.reviews.filter(({ kind, cycle }) => kind === 'final' && cycle === record.cycle), last = Math.max(0, ...reviews.map(({ round }) => round))
  return reviews.filter(({ round }) => round === last).flatMap(({ findings }) => findings)
    .filter(({ blocking }) => !blocking || last === record.check).map(({ text }) => text)
}
const cycleFeatures = (record) => record.features.filter(({ cycle }) => cycle === record.cycle)
// Those of the talk about the proposal that waits, without those about an idea turned down or of an earlier cycle.
const isCurrent = (record) => ({ cycle, discussion }) => cycle === record.cycle && discussion === record.discussion
// The ids of the owner's messages that no answer names yet.
function unansweredOf(record) {
  const said = record.talk.filter(isCurrent(record)), answered = said.flatMap(({ answers = [] }) => answers)
  return said.filter(({ id, by }) => by === 'owner' && !answered.includes(id)).map(({ id }) => id)
}
// The last part of a period of `hours`, in hours.
export const lastPartHours = (hours) => Math.max(OMAKASE.lastPartHours, hours * OMAKASE.lastPart)
const lastPartAt = (record) => Date.parse(record.deadline) - lastPartHours(record.hours) * HOUR

// `reportDue`: the report of this end may still be written, once (omakase-report.mjs). It never leaves the core.
function finish(record, reason, at, { detail = null, deployed = false } = {}) {
  record.end = { reason, at: iso(at), during: record.resume ?? record.state, detail, deployed, ...(reason !== 'trials' && record.product && at < Date.parse(record.deadline) ? { reportDue: true } : {}) }
  Object.assign(record, { state: 'asking', resume: null, waitUntil: null })
}

// Brings the record to where its entries and the time have led: a round, a review or the features are through, or the
// period is over. Every reading does it, and the next change writes it.
function settle(record, at) {
  // A record of before the proposals has none.
  if (record) { record.proposals ??= []; record.talk ??= [] }
  if (!record || !(OMAKASE_WORKING.includes(record.state) || record.state === 'resting')) return record
  const deadline = Date.parse(record.deadline)
  if (deadline <= at) { finish(record, 'period', deadline); return record }
  if (record.state === 'discussing') settleDiscussion(record)
  if (record.state === 'building' && record.foundation.state === 'landed' && !designDue(record, at)) settleFeatures(record, at)
  if (record.state === 'checking' && !toReview(record, 'final').length) {
    if (!blocking(record).length) record.state = 'publishing'
    else if (record.repairs >= OMAKASE.repairs) finish(record, 'blocked', Date.parse(record.changedAt))
  }
  return record
}
function settleDiscussion(record) {
  const open = openRound(record), begun = Boolean(open) && messagesOf(record).some(({ round }) => round === open.round)
  if (open?.round === IDEAS) return
  const { winner, order } = tally(messagesOf(record), record.orchestrator)
  if (winner) {
    if (!open) {
      unbar(record)
      Object.assign(record, { state: 'planning', winner, order })
    }
    // Every idea is withdrawn or rejected. A round that has begun is still heard to its end.
  } else if (!begun) {
    // The last discussion whose idea the owner turned down: the limit counts from there.
    const before = record.proposals.findLast(({ turnedDown }) => turnedDown)?.discussion ?? 0
    unbar(record)
    if (record.discussion - before < OMAKASE.discussions) record.discussion += 1
    else finish(record, 'no-idea', Date.parse(record.changedAt))
  }
}
function settleFeatures(record, at) {
  const features = cycleFeatures(record), row = features.filter(({ state }) => ['landed', 'left'].includes(state)).slice(-OMAKASE.leftInRow)
  if (row.length === OMAKASE.leftInRow && row.every(({ state }) => state === 'left')) { finish(record, 'left-in-row', Date.parse(record.changedAt)); return }
  if (currentLook(record, at) || nextFeature(record, at)) return
  if (features.some(({ state }) => state === 'landed')) { record.state = 'checking'; return }
  // By the last change, or by the last part of the period where that kept a planned feature from its start.
  finish(record, 'nothing-landed', Math.min(at, Math.max(lastPartAt(record), Date.parse(record.changedAt))))
}
// The feature that works, else the first planned one while a feature may still start.
const nextFeature = (record, at) => cycleFeatures(record).find(({ state }) => state === 'working') ??
  (at < lastPartAt(record) ? cycleFeatures(record).find(({ state }) => state === 'planned') : undefined)
const currentLook = (record, at) => lookDue(record, cycleFeatures(record), at < lastPartAt(record))
// Whether the step that settles the look of the product is due (ARCH-72). A record of before the step has no `design`: it
// has the step only while no feature of it has begun.
function designDue(record, at) {
  const begun = () => record.features.some(({ state }) => ['working', 'landed', 'left'].includes(state))
  const state = record.design?.state ?? (begun() ? null : 'planned')
  return state === 'working' || state === 'planned' && at < lastPartAt(record)
}
// The look comes before the next feature: the pictures, one message of each participant and the rest of the plan.
function lookStep(record, look) {
  const { id, feature } = look
  if (!look.at) return { step: 'look', id, feature }
  const missing = missingFrom(record, [...look.words, ...skipsOf(record, 'look', id)])
  return missing.length ? { step: 'look-words', id, feature, missing } : { step: 'reshape', id, feature }
}

// The step due in a settled record, without a look at `waitUntil`.
function dueStep(record, at) {
  switch (record?.state) {
    case 'discussing': return { step: 'message', ...openRound(record) }
    case 'planning': {
      if (!record.plan) return { step: 'plan' }
      const trial = trialsHere(record).at(-1)
      if (trial && !trial.outcome) {
        const { id, state, words } = trial
        if (state === 'planned' || state === 'working') return { step: 'trial', id }
        const missing = missingFrom(record, [...words, ...skipsOf(record, 'trial', id)], seated(record).filter(({ id }) => id !== record.orchestrator))
        return missing.length ? { step: 'trial-review', id, missing } : { step: 'settle-trial', id, passed: trialVerdicts(trial) }
      }
      const missing = toReview(record, 'plan')
      return missing.length ? { step: 'plan-review', missing } : { step: 'settle-plan', findings: reviewsOf(record, 'plan').flatMap(({ findings }) => findings) }
    }
    case 'proposing': {
      const messages = unansweredOf(record)
      return messages.length ? { step: 'answer-owner', messages } : { step: 'none' }
    }
    case 'building': {
      if (record.foundation.state !== 'landed') return { step: 'foundation' }
      if (designDue(record, at)) return { step: 'design' }
      const look = currentLook(record, at)
      return look ? lookStep(record, look) : { step: 'feature', id: nextFeature(record, at).id }
    }
    case 'checking': {
      const missing = toReview(record, 'final')
      return missing.length ? { step: 'final-review', round: record.check, missing } : { step: 'repair', number: record.repairs + 1, findings: blocking(record) }
    }
    case 'publishing': return { step: 'publish', failures: record.publishFailures, reason: record.publishReason }
    default: return { step: 'none' }
  }
}
// The next step of a record at `at` (ms), from the record alone: { state, step } with what the step needs. `wait` gives
// `until`. `none`: the owner is asked, the work rests, or it is no omakase project any more.
export function nextOmakase(record, at) {
  const now = record ? settle(structuredClone(record), at) : null, due = dueStep(now, at)
  const waits = due.step !== 'none' && Date.parse(now.waitUntil) > at
  return { state: now?.state ?? null, ...(waits ? { step: 'wait', until: now.waitUntil } : due) }
}

// ---- The report

const isPlainLine = (value) => isText(value) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.trim())
// Older reports have only the five pairs. For newer reports the differences and the sight of the product go together.
export function completeReport(report) {
  const pairs = OMAKASE_REPORT.map((key) => [key, report?.[key]])
  if (!pairs.every(([, pair]) => isPlainLine(pair?.line) && isPlainLine(pair?.detail))) return null
  const complete = Object.fromEntries(pairs.map(([key, { line, detail }]) => [key, { line: line.trim(), detail: detail.trim() }]))
  if (!Object.hasOwn(report, 'differences') && !Object.hasOwn(report, 'seen')) return complete
  const { differences, seen } = report
  if (typeof seen !== 'boolean' || !Array.isArray(differences) || !differences.every((entry) => isPlainLine(entry?.line) && isPlainLine(entry?.why))) return null
  return { ...complete, differences: differences.map(({ line, why }) => ({ line: line.trim(), why: why.trim() })), seen }
}

// ---- Changes

const REFUSED = {
  'no-record': '오마카세 프로젝트가 아닙니다.',
  damaged: '오마카세 기록을 읽을 수 없습니다. 파일을 보존하고 복구하세요.',
  exists: '이 프로젝트에는 이미 오마카세 기록이 있습니다. 새로 시작하려면 새 프로젝트를 만드세요.',
  agents: `토론할 에이전트가 ${OMAKASE.least}명보다 적어 시작하지 않습니다. gusta agents로 로그인과 사용량 한도를 확인하세요.`,
  state: '지금 상태에서는 할 수 없습니다. vibe omakase status로 확인하세요.',
  'not-next': '지금 할 단계가 아닙니다. vibe omakase next로 확인하세요.',
  changed: '그 사이 제안이 바뀌었습니다. vibe omakase status로 가장 새 버전을 확인하세요.',
  unanswered: '아직 답하지 않은 소유자의 말이 있습니다. 답을 받은 뒤 승인하세요.',
  owner: '소유자가 직접 하는 단계입니다. 에이전트 세션에서는 할 수 없습니다.',
  recorded: '이미 기록했습니다. 다시 묻지 않습니다.',
  participant: '지금 토론에 참여하는 에이전트가 아니거나 같은 모델이 이미 참여하고 있습니다.',
  features: `기능은 한 번에 1개 이상 ${OMAKASE.features}개 이하로 계획합니다.`,
  ahead: `남은 기능은 ${OMAKASE.features}개까지입니다.`,
  bar: '참가자의 절반 넘게 제품이 기준에 닿았다고 하기 전에는 남은 기능 없이 만들기를 끝낼 수 없습니다. 가장 크게 가로막는 것을 푸는 기능을 남기세요.',
  approved: '소유자가 승인한 사람과 상황, 지금 쓰는 것, 더 나은 점은 바꿀 수 없습니다.',
  reshape: '남은 기능을 빠짐없이 한 번씩 적고, 바꾼 것마다 이유를 적으세요.',
  value: `값이 빠졌거나 맞지 않습니다. 기간은 ${OMAKASE.hours.join('|')}시간, 글은 ${OMAKASE.text}자 이하, 언어는 ${LANGUAGES.join(' 또는 ')}입니다.`,
}
const refuse = (reason) => ({ ok: false, reason, message: REFUSED[reason] })
const OK = { ok: true }
const outcome = (reason) => reason ? refuse(reason) : OK
const shortEnough = (text) => isText(text) && [...text.trim()].length <= OMAKASE.text
const newId = (prefix, list) => `${prefix}${list.length + 1}`
const route = ({ tool, account, model, effort }) => ({ tool, account: account ?? DEFAULT_ACCOUNT, model: model ?? null, effort: effort ?? null })
const findingsOf = (findings, objector) => findings.map(({ text, blocking = false, objection }) =>
  ({ text, blocking: Boolean(blocking), ...(objector && objection === true ? { objection: true } : {}) }))
const readable = (findings) => Array.isArray(findings) && findings.every((finding) => isText(finding?.text))

// A language may be left out. Any other value that is not supported is refused, null included.
const languageFits = (language) => language === undefined || isOmakaseLanguage(language)

function begin({ hours, direction = null, language, participants, startedAt = null }, at) {
  const from = startedAt === null ? at : Date.parse(startedAt)
  if (!OMAKASE.hours.includes(hours) || direction !== null && !shortEnough(direction) || !languageFits(language) || !(from <= at)) return refuse('value')
  if (!(participants?.length >= OMAKASE.least && participants.length <= OMAKASE.participants)) return refuse('agents')
  const seats = participants.map((participant, index) => ({ id: `p${index + 1}`, ...route(participant), seat: index + 1, out: null }))
  return { ok: true, record: {
    schemaVersion: 1, id: randomUUID(), startedAt: iso(from), deadline: iso(from + OMAKASE.proposalHours * HOUR), hours, cycle: 1, direction: direction?.trim() ?? null,
    state: 'discussing', resume: null, waitUntil: null, changedAt: iso(at), participants: seats, orchestrator: seats[0].id,
    discussion: 1, messages: [], skips: [], winner: null, plan: null, trials: [], proposals: [], talk: [], product: null, foundation: { state: 'planned', at: null }, design: { state: 'planned', at: null }, features: [], looks: [],
    check: 1, reviews: [], repairs: 0, publishFailures: 0, publishReason: null, commit: null, decisions: [], advice: [], end: null, ...(language ? { language } : {}),
  } }
}

function advise(record, text, at) {
  if (!shortEnough(text)) return refuse('value')
  record.advice.push({ id: newId('a', record.advice), at: iso(at), text: text.trim(), readAt: null })
  return OK
}
// How the foundation, the design or a feature goes on: from planned to working, and from working to landed or left.
function proceed(entry, { state, reason = null, proposal, commit = null }, at) {
  if (!['working', 'landed', 'left'].includes(state) || state === 'left' && !isText(reason)) return refuse('value')
  if (state !== 'working' && entry.state !== 'working') return refuse('not-next')
  Object.assign(entry, { state, reason, proposal: proposal ?? entry.proposal ?? null, commit, at: iso(at) })
  return OK
}
function review(record, kind, { participant, findings, commit = null }, at) {
  if (!readable(findings)) return refuse('value')
  if (!toReview(record, kind).includes(participant)) return refuse(seated(record).some(({ id }) => id === participant && id !== record.orchestrator) ? 'recorded' : 'participant')
  const objector = kind === 'plan' && record.trials && participant === planObjector(record)
  if (objector && !findings.some(({ objection }) => objection === true)) return refuse('value')
  record.reviews.push({ id: newId('r', record.reviews), kind, cycle: record.cycle, round: reviewRound(record, kind), participant, commit, findings: findingsOf(findings, objector), at: iso(at) })
  return OK
}
const again = (record) => { Object.assign(record, { state: 'checking', check: record.check + 1 }); return OK }

// What each due step writes. Each is refused unless `dueStep` names it. Every check comes before the first change.
const DUE = {
  // One message of a participant. `round` and `discussion` are those that `next` named, so that a late one counts nowhere else.
  message(record, input, at) {
    const { participant, line, text, ideas = [], withdraw = [], objections = [], revisions = [], ranking = [], rejections = [] } = input, open = openRound(record)
    if (!seated(record).some(({ id }) => id === participant)) return refuse('participant')
    if (input.round !== open.round || (input.discussion ?? 1) !== open.discussion || !open.missing.includes(participant)) return refuse('recorded')
    const cases = open.round === IDEAS && Array.isArray(ideas) ? ideas.map((idea) => knownProducts(idea?.known)) : []
    const named = open.round !== IDEAS || cases.length >= 1 && cases.length <= OMAKASE.ideas &&
      ideas.every((idea, i) => cases[i] && [idea.name, idea.who, idea.instead, idea.better].every(isText))
    const reasoned = open.round !== VOTE || rejections.every(({ reason }) => VOTE_REJECTIONS.includes(reason))
    if (!isText(line) || !isText(text) || !named || !reasoned) return refuse('value')
    const count = record.messages.reduce((sum, message) => sum + message.ideas.length, 0), known = tally(messagesOf(record), record.orchestrator).ideas
    const isKnown = (id) => known.some((idea) => idea.id === id), isOwn = (id) => known.some((idea) => idea.id === id && idea.participant === participant)
    record.messages.push({ id: newId('m', record.messages), discussion: open.discussion, round: open.round, participant, line, text,
      ideas: open.round === IDEAS ? ideas.map(({ name, purpose = '', who, instead, better, why = '' }, index) => ({ id: `i${count + index + 1}`, name, purpose, who, instead, better, why, known: cases[index] })) : [],
      withdraw: open.round === OBJECTIONS || open.round === REVISION ? withdraw.filter(({ idea }) => isOwn(idea)).map(({ idea, reason = '' }) => ({ idea, reason })) : [],
      objections: open.round === OBJECTIONS ? objections.filter(({ idea }) => isKnown(idea)).map(({ idea, text }) => ({ idea, text })) : [],
      revisions: open.round === REVISION ? revisions.filter((revision) => isOwn(revision.idea) && holds(revision))
        .map(({ idea, purpose = '', who, instead, better, why = '', known }) => {
          const cases = knownProducts(known)
          return { idea, purpose, who, instead, better, why, ...(cases ? { known: cases } : {}) }
        }) : [],
      ranking: open.round === VOTE ? ranking.filter(isKnown) : [],
      rejections: open.round === VOTE ? onePerIdea(rejections.filter(({ idea }) => isKnown(idea) && !isOwn(idea))).map(({ idea, reason }) => ({ idea, reason })) : [], at: iso(at) })
    return OK
  },
  plan: (record, input, at) => draft(record, withCase(record, input), at),
  'plan-review': (record, input, at) => review(record, 'plan', input, at),
  // The orchestrator's answer to the reviews: the plan as it stands now, with a change or a reason for each finding.
  'settle-plan'(record, { answers = [], ...input }, at) {
    const findings = reviewsOf(record, 'plan').flatMap((review) => review.findings)
    const index = findings.findIndex((finding) => finding.objection)
    const answer = Array.isArray(answers) && answers.find((entry) => String(entry?.finding).trim() === String(index + 1))?.answer
    if (record.trials && (index < 0 || !isPlainLine(answer))) return refuse('value')
    const drafted = draft(record, withCase(record, { ...record.plan, ...input }), at)
    if (!drafted.ok) return drafted
    record.plan.answers = answers
    if (record.trials) {
      record.plan.objection = { text: findings[index].text, answer }
      if (planTrial(record)) return OK
    }
    propose(record, [], at)
    return OK
  },
  trial: (record, input) => outcome(proceedTrial(record.trials.at(-1), input)),
  'trial-review': (record, input, at) => outcome(reviewTrial(record.trials.at(-1), input, dueStep(record, at).missing)),
  'settle-trial': (record, input, at) => outcome(settleTrial(record, input, OMAKASE, {
    draft(plan) {
      const copy = { ...record }
      return draft(copy, plan, at).ok ? copy.plan : null
    },
    propose: () => propose(record, [], at),
    finish: () => finish(record, 'trials', at),
  })),
  // One message for the owner's messages in `answered`. With `plan`, the whole new version, and `changes` from the one before.
  'answer-owner'(record, { text, answered, plan = null, changes = [], changesTried = false }, at) {
    const open = unansweredOf(record)
    if (!isText(text) || !Array.isArray(answered) || !answered.length || plan && !readableChanges(changes)) return refuse('value')
    if (!answered.every((id) => open.includes(id))) return refuse('recorded')
    if (plan) {
      const { questions, departure, objection } = record.proposals.at(-1)
      const drafted = draft(record, { ...plan, questions, departure }, at)
      if (!drafted.ok) return drafted
      if (questions) record.plan.objection = objection
      propose(record, changes, at, changesTried === true)
    }
    say(record, { by: record.orchestrator, text, answers: [...new Set(answered)], ...(plan ? { version: record.proposals.at(-1).version } : {}) }, at)
    return OK
  },
  foundation(record, input, at) {
    const done = proceed(record.foundation, input, at)
    if (done.ok && input.state === 'left') finish(record, 'foundation', at, { detail: input.reason })
    return done
  },
  // One that is left ends nothing: the features begin without it.
  design(record, input, at) {
    record.design ??= { state: 'planned', at: null }
    return proceed(record.design, input, at)
  },
  feature(record, input, at) {
    if (input.id !== nextFeature(record, at).id) return refuse('not-next')
    const done = proceed(record.features.find(({ id }) => id === input.id), input, at)
    if (done.ok && input.state === 'landed') record.looks ??= []
    return done
  },
  // The three steps of a look take its `id`, as `next` named it. pictures: [{ path, width, file }], empty where none was taken.
  look(record, { id, pictures = [], missed = [] }, at) {
    const due = currentLook(record, at)
    return id !== due.id ? refuse('not-next') : outcome(beginLook(record, due, { pictures, missed }, at))
  },
  'look-words'(record, { id, participant, line, text, ready, gap }, at) {
    const look = currentLook(record, at)
    if (id !== look.id) return refuse('not-next')
    if (!isText(line) || !isText(text) || ready === false && !isText(gap)) return refuse('value')
    if (!lookStep(record, look).missing.includes(participant)) return refuse(seated(record).some((seat) => seat.id === participant) ? 'recorded' : 'participant')
    const judged = typeof ready === 'boolean' ? { ready, gap: ready ? '' : gap.trim() } : {}
    look.words.push({ participant, line: line.trim(), text: text.trim(), ...judged, at: iso(at) })
    return OK
  },
  // `language`: that of the decisions, which the owner reads.
  reshape(record, { id, language, ...input }, at) {
    const look = currentLook(record, at), t = translator([language, record.language].find(isOmakaseLanguage) ?? 'en')
    return id !== look.id ? refuse('not-next') : outcome(reshape(record, look, input, { at, most: { ahead: OMAKASE.features }, t }))
  },
  'final-review': (record, input, at) => review(record, 'final', input, at),
  // A repair ended, whether or not it landed: the review looks again.
  repair(record) {
    record.repairs += 1
    return again(record)
  },
  publish(record, { ok, commit = null, reason = null }, at) {
    if (typeof ok !== 'boolean' || !ok && !isText(reason)) return refuse('value')
    if (ok) return published(record, commit, at)
    Object.assign(record, { publishFailures: record.publishFailures + 1, publishReason: reason })
    if (record.publishFailures >= OMAKASE.publishFailures) finish(record, 'publish', at, { detail: reason })
    return OK
  },
}
const CHANGE_KINDS = ['new', 'changed', 'gone']
const readableChanges = (changes) => Array.isArray(changes) && changes.length > 0 &&
  changes.every((change) => isText(change?.part) && isText(change.text) && CHANGE_KINDS.includes(change.kind))
// `input` with whom the product is for and why, where it names none: from the last version of this idea, else from the winner.
function withCase(record, input) {
  const from = record.proposals.findLast(({ discussion }) => discussion === record.discussion)?.plan
    ?? tally(messagesOf(record), record.orchestrator).ideas.find(({ id }) => id === record.winner)
  return { ...input, ...Object.fromEntries(['who', 'instead', 'better'].map((key) => [key, isText(input[key]) ? input[key] : from?.[key]])) }
}
function draft(record, { name, purpose, who, instead, better, vision = [], features, without = [], questions, departure }, at) {
  // The name that the owner knows stays over a further cycle.
  const known = record.product ?? { name, purpose }
  if (![known.name, known.purpose, who, instead, better].every(isText) || !Array.isArray(vision) || !Array.isArray(without) || !without.every(isText)) return refuse('value')
  if (!Array.isArray(features) || !features.length || features.length > OMAKASE.features || !features.every((feature) => isText(feature?.title) && isText(feature.want))) return refuse('features')
  const trial = record.trials ? trialPlan({ questions, departure }, OMAKASE.questions) : {}
  if (!trial) return refuse('value')
  record.plan = { ...known, ...trial, who, instead, better, vision, features: features.map(({ title, want }) => ({ title, want })), without, at: iso(at) }
  return OK
}
// The plan as a new version. The numbers go on over ideas and cycles, so that an approval never meets another proposal.
function propose(record, changes, at, changesTried = false) {
  Object.assign(record, { state: 'proposing', waitUntil: null })
  record.proposals.push({ version: record.proposals.length + 1, at: iso(at), cycle: record.cycle, discussion: record.discussion,
    ...trialEvidence(record, changesTried), plan: structuredClone(record.plan), changes: changes.map(({ part, kind, text }) => ({ part, kind, text })) })
}
function say(record, { by, text, ...more }, at) {
  record.talk.push({ id: newId('t', record.talk), at: iso(at), cycle: record.cycle, discussion: record.discussion, by, text: text.trim(), ...more })
}
function published(record, commit, at) {
  Object.assign(record, { commit, publishReason: null })
  finish(record, null, at, { deployed: true })
  return OK
}

const PUT_AWAY_FROM = ['asking', 'resting', 'proposing']
const working = (act) => (record, input, at) => OMAKASE_WORKING.includes(record.state) ? act(record, input, at) : refuse('state')
const owned = (act) => (record, input, at) => isOmakase(record) ? act(record, input, at) : refuse('state')
// Also while an answer to the owner is due: who writes it can change.
const seating = (act) => (record, input, at) => dueStep(record, at).step === 'answer-owner' ? act(record, input, at) : working(act)(record, input, at)
const inStates = (states, act) => (record, input, at) => states.includes(record.state) ? act(record, input, at) : refuse('state')
// What is not a step of the work: the owner's answers and what the code around the work notes.
const CHANGES = {
  stop: working((record) => { Object.assign(record, { resume: record.state, state: 'resting' }); return OK }),
  'go-on': inStates(['resting'], (record) => { Object.assign(record, { state: record.resume, resume: null }); return OK }),
  take: owned((record) => { Object.assign(record, { state: 'taken', resume: null, waitUntil: null }); return OK }),
  away: inStates(PUT_AWAY_FROM, (record) => { Object.assign(record, { state: 'away', resume: null, waitUntil: null }); return OK }),
  // The owner's words about the proposal that waits.
  talk: inStates(['proposing'], (record, { text }, at) => {
    if (!shortEnough(text)) return refuse('value')
    say(record, { by: 'owner', text }, at)
    return OK
  }),
  // The owner's own press on the newest version. The chosen period begins here.
  approve: inStates(['proposing'], (record, { version }, at) => {
    const proposal = record.proposals.at(-1)
    if (!Number.isInteger(version)) return refuse('value')
    if (version !== proposal.version) return refuse('changed')
    if (unansweredOf(record).length) return refuse('unanswered')
    const { name, purpose, features } = proposal.plan
    proposal.approvedAt = iso(at)
    record.product ??= { name, purpose }
    for (const { title, want } of features) addFeature(record, { title, want })
    Object.assign(record, { state: 'building', deadline: iso(at + record.hours * HOUR), waitUntil: null })
    return OK
  }),
  // The owner turns the idea down, with or without a direction for the next one.
  another: inStates(['proposing'], (record, { text = null }, at) => {
    if (text !== null && !shortEnough(text)) return refuse('value')
    record.proposals.at(-1).turnedDown = { at: iso(at), text: text?.trim() ?? null }
    Object.assign(record, { state: 'discussing', discussion: record.discussion + 1, winner: null, plan: null, deadline: iso(at + OMAKASE.proposalHours * HOUR), waitUntil: null })
    return OK
  }),
  advice: owned((record, { text }, at) => advise(record, text, at)),
  // Of the texts written from now on. Work without a saved language keeps its writers' own until `more`.
  language: (record, { language }) => {
    if (![...OMAKASE_WORKING, 'proposing', 'resting'].includes(record.state) || !isOmakaseLanguage(record.language)) return refuse('state')
    if (!isOmakaseLanguage(language)) return refuse('value')
    const changed = record.language !== language
    record.language = language
    return { ok: true, changed }
  },
  // A new cycle without a discussion, up to a new proposal. What landed stays, and a foundation or a design that found no way
  // gets a new try.
  more: inStates(['asking'], (record, { hours, text, language }, at) => {
    if (!OMAKASE.hours.includes(hours) || !shortEnough(text) || !languageFits(language)) return refuse('value')
    advise(record, text, at)
    if (language) record.language = language
    if (record.foundation.state !== 'landed') record.foundation = { state: 'planned', at: null }
    if (record.design && record.design.state !== 'landed') record.design = { state: 'planned', at: null }
    Object.assign(record, { cycle: record.cycle + 1, hours, deadline: iso(at + OMAKASE.proposalHours * HOUR), state: 'planning', plan: null, check: 1, repairs: 0, publishFailures: 0, publishReason: null, end: null })
    return OK
  }),
  // Until when no allowed account can run, never past the deadline of the work. Without `until` the wait is over.
  wait: seating((record, { until = null }) => {
    const ms = until === null ? null : Date.parse(until)
    if (Number.isNaN(ms)) return refuse('value')
    record.waitUntil = ms === null ? null : iso(record.state === 'proposing' ? ms : Math.min(ms, Date.parse(record.deadline)))
    return OK
  }),
  // A participant leaves its seat, at a limit for instance, and `by`, a route, takes it. Without one the seat stays empty.
  replace: seating((record, { participant, by = null }, at) => {
    const leaving = seated(record).find(({ id }) => id === participant), others = seated(record).filter((entry) => entry !== leaving)
    if (!leaving || (by ? others.some((other) => modelOf(other) === modelOf(by)) : others.length < OMAKASE.least)) return refuse('participant')
    leaving.out = iso(at)
    const next = by ? { id: newId('p', record.participants), ...route(by), seat: leaving.seat, out: null } : others[0]
    if (by) record.participants.push(next)
    if (record.orchestrator === participant) record.orchestrator = next.id
    return OK
  }),
  // The step that `next` names goes on without the participant, whose answer could not be read.
  skip: working((record, { participant }, at) => {
    const { step, missing, id, round = id ?? reviewRound(record, 'plan') } = dueStep(record, at)
    if (!missing?.includes(participant)) return refuse('not-next')
    record.skips.push({ kind: { message: 'message', 'plan-review': 'plan', 'trial-review': 'trial', 'final-review': 'final', 'look-words': 'look' }[step], cycle: record.cycle, discussion: record.discussion, round, participant, at: iso(at) })
    return OK
  }),
  // A session of the look `id` failed.
  'look-failed': working((record, { id }, at) => {
    const due = dueStep(record, at)
    if (!['look-words', 'reshape'].includes(due.step) || due.id !== id) return refuse('not-next')
    failLook(currentLook(record, at), OMAKASE.lookFailures)
    return OK
  }),
  // Another participant takes the seat of the orchestrator, whose tool is at a limit.
  orchestrator: seating((record, { participant }) => {
    if (!seated(record).some(({ id }) => id === participant)) return refuse('participant')
    record.orchestrator = participant
    return OK
  }),
  // The release branch moved after the review: it looks again.
  moved: (record, input, at) => ['final-review', 'publish'].includes(dueStep(record, at).step) ? again(record) : refuse('not-next'),
  // A decision of the orchestrator, never the owner's. `step`: that of the proposal it was made in, absent in old records.
  decide: owned((record, { about, choice, reason, step }, at) => {
    if (![about, choice, reason].every(isText)) return refuse('value')
    record.decisions.push({ id: newId('d', record.decisions), at: iso(at), about, choice, reason, ...(step ? { step, cycle: record.cycle } : {}) })
    return OK
  }),
  'read-advice': owned((record, { ids = [] }, at) => {
    for (const entry of record.advice) if (ids.includes(entry.id)) entry.readAt ??= iso(at)
    return OK
  }),
  // The one attempt at the report of this end begins. The owner sees no change by it.
  'begin-report': inStates(['asking'], (record) => {
    if (!record.end.reportDue) return refuse('recorded')
    delete record.end.reportDue
    return { ok: true, quiet: true }
  }),
  // `id`, `cycle` and `end`: those of the record that its writer read. One for any other end is late.
  report: inStates(['asking'], (record, { id, cycle, end, report }, at) => {
    const same = record.id === id && record.cycle === cycle && ['at', 'reason', 'deployed'].every((key) => record.end[key] === end?.[key])
    if (!same || at >= Date.parse(record.deadline)) return refuse('not-next')
    if (record.end.report) return refuse('recorded')
    const complete = completeReport(report)
    if (!complete) return refuse('value')
    record.end.report = complete
    return OK
  }),
  error: working((record, { detail = null }, at) => { finish(record, 'error', at, { detail }); return OK }),
}
// A publishing that ran when the owner pressed Stop or when the period passed is finished first: its success still counts.
const wasPublishing = (record) => record.state === 'resting' ? record.resume === 'publishing' : record.state === 'asking' && record.end.reason === 'period' && record.end.during === 'publishing'

function change(record, step, input, at) {
  if (Object.hasOwn(CHANGES, step)) return CHANGES[step](record, input, at)
  if (!Object.hasOwn(DUE, step)) fail(`알 수 없는 오마카세 단계입니다: ${step}`)
  if (step === 'publish' && input.ok === true && wasPublishing(record)) return published(record, input.commit ?? null, at)
  return dueStep(record, at).step === step ? DUE[step](record, input, at) : refuse(OMAKASE_WORKING.includes(record.state) ? 'not-next' : 'state')
}

async function load(runtime) {
  const file = omakaseFile(runtime)
  const record = await readJSON(file).catch((error) => {
    if (error instanceof SyntaxError) fail('오마카세 기록이 손상됐습니다. 파일을 보존하고 복구하세요.', [file])
    throw error
  })
  if (record && record.schemaVersion !== 1) fail('지원하지 않는 오마카세 기록입니다.', [file])
  return record
}

// The record as it stands now, null in any other project. Nothing is written.
export const readOmakase = async (runtime, { now = Date.now } = {}) => settle(await load(runtime), now())

// Until when the work waits while no account can run: the first reset on record, else the usual guess. tools: those of the policy.
export async function limitsEnd(runtime, at, tools = null) {
  const held = activeLimits(await readLimits(runtime), at).filter(({ tool }) => !tools || tools.includes(tool))
  return iso(earliestReset(held) ?? at + GUESS_MS)
}

// One change as one transaction: `start`, a step that `nextOmakase` names, or one of CHANGES. Returns { ok, record }, or
// { ok: false, reason, message } with nothing written. `language` also returns `changed`: false wrote nothing.
export function changeOmakase(runtime, step, input = {}, { now = Date.now } = {}) {
  const file = omakaseFile(runtime)
  return controlTransaction(file, async () => {
    const at = now(), stored = await load(runtime)
    if (step === 'start') {
      const begun = stored ? refuse('exists') : begin(input, at)
      if (begun.ok) await atomicJSON(file, begun.record)
      return begun
    }
    if (!stored) return refuse('no-record')
    const record = settle(stored, at), { quiet, ...result } = change(record, step, input, at)
    if (!result.ok) return result
    if (result.changed === false) return { ...result, record }
    if (!quiet) record.changedAt = iso(at)
    settle(record, at)
    await atomicJSON(file, record)
    return { ...result, record }
  })
}

// ---- The command

// The options of each step. --target, --remote and --json go with every one.
const STEPS = { start: ['hours', 'direction', 'started', 'language'], status: [], next: [], advice: ['text'], stop: [], 'go-on': [], take: [], talk: ['text'], approve: ['version'], another: ['text'], language: ['language'], more: ['hours', 'text', 'language'], away: ['yes'] }

async function routesHere({ root, runtime, settings }, { now, env, catalog, ranking = readRanking }) {
  const policy = policyFromSettings(settings.settings)
  const read = catalog ?? (() => agentCatalog({ targetRoot: root, env }, { agents: policy.tools.join(','), limits: () => null }))
  return omakaseRoutes({ catalog: await read(policy), limits: await readLimits(runtime), policy, minPace: minPaceFromSettings(settings.settings),
    ranking: await ranking(), efforts: effortsFromSettings(settings.settings), now: now() })
}

// What a session of delegated work or a turn of a conversation has in its environment.
const AGENT_SESSION = ['GUSTA_CHAT_TASK', 'GUSTA_VIBE_UNIT', 'GUSTA_ROLE', 'GUSTA_CHAT_PROGRESS', 'GUSTA_ORCHESTRATOR']
const inAgentSession = (env) => AGENT_SESSION.some((name) => env[name]) || Boolean(readEnv(env, ENV.mark) || readEnv(env, ENV.conversation))

// `vibe omakase away`: without --yes what would be deleted; with it the project is put away, deleted and taken off the
// list of projects (ARCH-74). It also finishes a deletion whose repository, with the record, is already gone.
async function putAway({ targetRoot, yes }, { now, erase: deps, unregister = removeProject }) {
  const { eraseOmakase, eraseTargets, omakaseRecordAt, pendingDeletion } = await import('./omakase-erase.mjs')
  let root = path.resolve(targetRoot ?? process.cwd())
  const given = await lstat(root).catch(() => null)
  // A folder inside the project and a worktree of it name the project. A link stays as given, to be refused.
  if (!given?.isSymbolicLink() && !await pendingDeletion(root, deps)) {
    const workspace = await inspectWorkspace({ targetRoot: root }).catch(() => null)
    root = workspace?.git?.worktrees.find((tree) => !tree.bare)?.path ?? root
  }
  const { record, runtime, code: unread } = await omakaseRecordAt(root)
  const info = record && await lstat(root, { bigint: true })
  const options = record ? { expected: { parent: path.dirname(root), dev: String(info.dev), ino: String(info.ino) } } : {}
  const answer = ({ ok, code, reason, ...result }) => ({ schemaVersion: 1, ok, ...(code ? { reason: code, message: reason } : {}), ...result })
  const allowed = !record || record.state === 'away' || PUT_AWAY_FROM.includes(record.state)
  if (yes && !allowed) return { schemaVersion: 1, ...refuse('state') }
  const listed = await eraseTargets(root, options, deps)
  // Without a record only a deletion that is not finished goes on.
  if (!record && ['expected', 'gone'].includes(listed.code)) return { schemaVersion: 1, ...refuse(unread) }
  // A project that --yes still puts away is no refusal.
  const { code, reason, ok, ...found } = listed, refused = code && code !== 'state'
  if (!yes) return allowed ? answer(refused ? listed : { ok: true, ...found }) : { schemaVersion: 1, ...refuse('state'), ...found }
  if (refused) return answer(listed)
  if (record) {
    if (record.state !== 'away') {
      const put = await changeOmakase(runtime, 'away', {}, { now })
      if (!put.ok) return { schemaVersion: 1, ...put }
    }
    await unregister(root)
    // The working folder of this command must outlive the deletion.
    let cwd = null
    try { cwd = process.cwd() } catch { /* It is gone already. */ }
    if (!cwd || cwd.startsWith(path.dirname(root) + path.sep)) process.chdir(path.dirname(root))
  }
  return answer(await eraseOmakase(root, options, deps))
}

// `vibe omakase`: the state of an omakase project without a screen (ARCH-43).
export async function vibeOmakase(options = {}, { now = Date.now, env = process.env, catalog, ranking, session = vibeSession, uiLanguage = readUiLanguage, ...deps } = {}) {
  const { step, targetRoot, remote, json, ...rest } = options
  if (!Object.hasOwn(STEPS, step ?? '')) fail(`vibe omakase ${Object.keys(STEPS).join('|')}`)
  const extra = Object.keys(rest).filter((name) => !STEPS[step].includes(name))
  if (extra.length) fail(`vibe omakase ${step}에 쓸 수 없는 옵션입니다: ${extra.map((name) => `--${name}`).join(', ')}`)
  // Only the owner's own press approves, turns down or puts away.
  if (['approve', 'another', 'away'].includes(step) && inAgentSession(env)) return { schemaVersion: 1, ...refuse('owner') }
  if (step === 'away') return putAway({ targetRoot, yes: rest.yes }, { now, erase: deps.erase, unregister: deps.unregister })
  const context = await session({ targetRoot, remote }), { runtime } = context
  const told = (record) => {
    if (!record?.end) return record
    const { reportDue, ...end } = record.end
    return { ...record, end }
  }
  const answer = ({ ok, record, ...result }) => ({ schemaVersion: 1, ok, ...result, ...(ok ? { record: told(record), next: nextOmakase(record, now()) } : {}) })
  if (step === 'status') {
    const record = await readOmakase(runtime, { now })
    const status = answer({ ok: true, record })
    // The CLI prints this object in order. Show the waiting proposal and its evidence before the full history.
    return !json && record?.state === 'proposing' ? { waiting: record.proposals.at(-1), ...status } : status
  }
  // Carries out what the participants write themselves. Every other step is only named. Once the owner is asked it writes the
  // report, where that is still due.
  if (step === 'next') {
    const given = { now, env, catalog, ranking, language: uiLanguage, ...deps }, { record, did } = await (await import('./omakase-talk.mjs')).omakaseStep(context, given)
    const written = !did && record?.state === 'asking' && await (await import('./omakase-report.mjs')).writeReport(context, given)
    return answer({ ok: true, record: written || record, did })
  }
  const { hours, started, version, ...input } = rest
  if (version !== undefined) input.version = Number(version)
  if (hours !== undefined) input.hours = Number(hours)
  if (step === 'start') {
    // Asking the tools takes seconds, so a project that has its record is told before.
    if (await readOmakase(runtime, { now })) return answer(refuse('exists'))
    Object.assign(input, { startedAt: started ?? null, participants: chooseParticipants(await routesHere(context, { now, env, catalog, ranking })) })
  }
  // The language of the account that calls, where neither the command nor the record names one.
  if (['start', 'more'].includes(step) && input.language === undefined) input.language = await omakaseLanguage(await readOmakase(runtime, { now }), uiLanguage)
  return answer(await changeOmakase(runtime, step, input, { now }))
}
