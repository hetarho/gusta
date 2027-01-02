// The Yammy run of a project (ARCH-50, ARCH-51), in one file of the clone. A record in `run` and `earlier` is one proposal:
// its conversation, deadline, state and the planning agent's next message. `series` is the run that several proposals belong
// to, one after another. Saved candidates of earlier improvement runs are vibe-yammy.mjs's.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { agentCatalog } from './agent-catalog.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { routeAgent } from './agent-route.mjs'
import { SkillPackageError } from './errors.mjs'
import { CONVERSATION_ID, conversationIn } from './learned-defaults.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { changeOmakase, isOmakase, limitsEnd, nextOmakase, OMAKASE_WORKING, omakaseFile, readOmakase } from './omakase.mjs'
import { trialFile } from './omakase-trial.mjs'
import { commitOf } from './work-folder.mjs'
import { activeLimits, limitBlocks, limitsRuntime, readLimits } from './provider-limits.mjs'
import { SETTINGS, YAMMY_LEVELS, yammyIntervalMs } from './settings.mjs'
import { TASK_ID, quoteFields, quoteLine, sections } from './spec-format.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { vibeSession } from './vibe-session.mjs'
import { git } from './workspace.mjs'

// leave: the orchestrator of an omakase project found no way.
export const STOP_REASONS = ['owner', 'time-limit', 'usage-limit', 'error', 'repeat', 'question', 'leave']
const PICK_KINDS = ['sketch', 'showcase']
// refused: the newest refused proposals. outcomes: the newest ended proposals whose outcome is kept. text: characters of a title or a reason. earlier: ended proposals kept beside the
// working and the waiting ones and those of the working series, which all stay. nextMs: the least time left for a next
// proposal. stuck: proposals in a row that ended by a question or by repeated talk, after which the run ends.
export const YAMMY_RUN = { refused: 200, outcomes: 200, text: 160, earlier: 20, nextMs: 20 * 60 * 1000, stuck: 3 }
// The reasons of a stopped proposal that end its run too, as a proposal that found nothing does (ARCH-50).
const ENDS_RUN = ['usage-limit', 'error', 'time-limit']
const STUCK_REASONS = ['question', 'repeat']

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const iso = (ms) => new Date(ms).toISOString()
export const short = (text) => [...String(text ?? '').replace(/\s+/g, ' ').trim()].slice(0, YAMMY_RUN.text).join('')
const runFile = (runtime) => path.join(runtime, 'yammy-run.json')

// run: the proposal started last. earlier: those before it, the newest first: a working one whole, an ended one in short once
// a later one has started. series: { id, startedAt, deadline, hours, level, focus, state: working|ended, reason, endedAt } of
// the run started last with --series, else null. held: the conversations no owner has taken over since the
// planning agent wrote there. topics: the names of the plannings and comparisons worked on in those, { conversation, slug, omakase? }.
// picks: its provisional picks on topics that still wait, { kind, slug, option }. emptyTip: where land stood at the start
// of the last proposal that found nothing. `omakase` on a proposal and on its series: the step of an omakase project that it
// carries out, foundation, design, repair, release or the id of a feature (ARCH-59). outcomes: what became of each ended proposal
// (ARCH-68), the one started last first, without any text of the talk. `build` on a proposal of an omakase project: the cut
// of its building into a new session, { at, tasks, id, sent }, where `id` names the server's message (ARCH-75).
// interval: the value last seen by run-due, and when it was first seen.
const empty = () => ({ schemaVersion: 1, series: null, run: null, earlier: [], held: [], topics: [], picks: [], refused: [], outcomes: [], emptyTip: null, interval: null })

// A proposal waits until the owner writes in its conversation, closes its tab or refuses it.
const waits = (run) => run?.state === 'complete' && run.omakase !== 'trial' && !run.closed && !run.takenAt && !run.refused && !run.adopted
const all = (state) => [state.run, ...state.earlier].filter(Boolean)
const waiting = (state) => all(state).filter(waits)
// The proposals that work, the oldest first. Two only in a file of the version before.
export const workingRuns = (state) => all(state).filter((run) => run.state === 'working').reverse()
// The planning agent's first message, which names a proposal that has no title.
const wantOf = (run) => run.want ?? (short(run.talk?.find(({ by }) => by === 'planner')?.text) || null)
// The proposals of the run that `series` names, in their order.
export const proposalsOf = (state) => !state.series ? [] : all(state).filter((run) => run.series === state.series.id).sort((a, b) => a.number - b.number)
  .map((run) => ({ id: run.id, conversation: run.conversation, number: run.number, title: run.title, want: wantOf(run), state: run.state, reason: run.reason,
    takenAt: run.takenAt, closed: run.closed, refused: run.refused }))
// The refusal of a start while a run works, or null: also between two proposals of one.
export function startRefusal(state) {
  const working = workingRuns(state)
  return working.length || state.series?.state === 'working' ? refuse('working', working.at(-1) ?? state.run) : null
}
// Why the working run gets no next proposal at `at`, or null: `late` or `stuck`, see YAMMY_RUN.
export function nextRefusal(state, at) {
  const last = proposalsOf(state).slice(-YAMMY_RUN.stuck)
  return Date.parse(state.series.deadline) - at < YAMMY_RUN.nextMs ? 'late'
    : last.length === YAMMY_RUN.stuck && last.every((run) => STUCK_REASONS.includes(run.reason)) ? 'stuck' : null
}
// What the planning agent of proposal `id` is told is proposed already: the earlier proposals of its run and the titles of
// the other waiting ones.
export function proposedBefore(state, id) {
  const number = all(state).find((run) => run.id === id)?.number
  const earlier = proposalsOf(state).filter((run) => run.number < number)
  const named = new Set(earlier.map((run) => run.id))
  return {
    earlier: earlier.map((run) => ({ title: run.title ?? run.want ?? '(no message yet)', end: run.reason ? `${run.state} (${run.reason})` : run.state })),
    waiting: waiting(state).filter((run) => !named.has(run.id)).map(({ title }) => title).filter(Boolean),
  }
}

export const OUTCOMES = ['adopted', 'changed', 'refused', 'closed', 'waiting', 'undecided', 'notAsked', 'unknown']
// The later of adoption and refusal wins. `before`: the outcome so far, 'unknown' also for a proposal older than the record
// that the owner had taken over.
function outcomeOf(run, before) {
  if (run.adopted) return run.adopted
  if (run.refused) return 'refused'
  // The owner is asked about a complete proposal alone, also when they wrote while it worked.
  if (run.state !== 'complete') return 'notAsked'
  if (run.takenAt) return before === 'unknown' ? 'unknown' : 'undecided'
  return run.closed ? 'closed' : 'waiting'
}
const keptOutcome = (state, run) => state.outcomes.find((entry) => entry.run === run.id)
const outcomeSoFar = (state, run) => keptOutcome(state, run)?.outcome ?? (run.takenAt ? 'unknown' : null)
function entryOf(state, run, before, at) {
  const kept = keptOutcome(state, run), outcome = outcomeOf(run, before)
  const level = (run.series && run.series === state.series?.id ? state.series.level : run.level) ?? kept?.level ?? null
  return { run: run.id, title: run.title ?? kept?.title ?? null, level, state: run.state, reason: run.reason ?? null, startedAt: run.startedAt ?? null,
    endedAt: run.endedAt ?? null, answeredAt: run.takenAt ?? null, outcome, at: kept && kept.outcome === outcome ? kept.at : at }
}
// Newest first and no more than the record keeps. A proposal that waits leaves last.
function newest(entries) {
  entries.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')))
  while (entries.length > YAMMY_RUN.outcomes) {
    const index = entries.findLastIndex((entry) => entry.outcome !== 'waiting')
    entries.splice(index < 0 ? entries.length - 1 : index, 1)
  }
  return entries
}
// Makes `change` to a proposal and keeps what became of it. An orchestrator's proposal has no part in this record.
function record(state, run, at, change) {
  const before = outcomeSoFar(state, run)
  change?.()
  if (run.omakase || run.state === 'working') return
  const entry = entryOf(state, run, before, iso(at)), kept = keptOutcome(state, run)
  if (kept) Object.assign(kept, entry)
  else state.outcomes = newest([entry, ...state.outcomes])
}
// The record, with the proposals that are older than it. Nothing is written.
export function outcomesOf(state) {
  const older = all(state).filter((run) => run.state !== 'working' && !run.omakase && !keptOutcome(state, run))
    .map((run) => entryOf(state, run, outcomeSoFar(state, run), null))
  const proposals = newest([...state.outcomes, ...older])
  return { proposals, counts: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, proposals.filter((entry) => entry.outcome === outcome).length])) }
}
const span = (from, to) => {
  const seconds = Math.round((Date.parse(to) - Date.parse(from)) / 1000)
  if (!Number.isFinite(seconds)) return 'unknown'
  const minutes = Math.floor(Math.max(seconds, 0) / 60)
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60}m` : minutes ? `${minutes}m` : `${Math.max(seconds, 0)}s`
}
export function renderOutcomes({ proposals, counts }, rows = YAMMY_RUN.earlier) {
  // Without a first message: a dash where the owner has said nothing, unknown where their word is on record without its time.
  const silent = ['closed', 'waiting', 'notAsked']
  const lines = proposals.slice(0, rows).map((entry) => [entry.startedAt?.slice(0, 16) ?? 'unknown', entry.title ?? '-', entry.level ?? 'unknown',
    entry.reason ? `${entry.state} (${entry.reason})` : entry.state, entry.outcome, `작업 ${span(entry.startedAt, entry.endedAt)}`,
    `첫 글 ${entry.answeredAt ? span(entry.endedAt, entry.answeredAt) : silent.includes(entry.outcome) ? '-' : 'unknown'}`].join(' | '))
  return [...lines, `${proposals.length}건: ${OUTCOMES.map((outcome) => `${outcome} ${counts[outcome]}`).join(', ')}`, ''].join('\n')
}

function endSeries(state, at, reason) {
  if (state.series?.state === 'working') Object.assign(state.series, { state: 'ended', reason, endedAt: iso(at) })
}
function end(state, run, ended, at, fields = {}) {
  Object.assign(run, { state: ended, endedAt: iso(at), ...fields })
  if (!run.next?.delivered) run.next = null
  record(state, run, at)
  if (run.series && run.series === state.series?.id && (run.omakase || ended === 'empty' || ENDS_RUN.includes(run.reason))) endSeries(state, at, run.reason)
}

// A deadline that passed ends its proposal and its run in every reading. The next transaction writes it.
function settle(state, at) {
  for (const run of workingRuns(state)) {
    const deadline = Date.parse(run.deadline)
    if (deadline <= at) end(state, run, 'stopped', deadline, { reason: 'time-limit' })
  }
  const deadline = Date.parse(state.series?.deadline)
  if (deadline <= at) endSeries(state, deadline, 'time-limit')
  return state
}

async function load(runtime) {
  const file = runFile(runtime)
  const state = await readJSON(file).catch((error) => {
    if (error instanceof SyntaxError) fail('Yammy 실행 기록이 손상됐습니다. 파일을 보존하고 복구하세요.', [file])
    throw error
  })
  if (state && state.schemaVersion !== 1) fail('지원하지 않는 Yammy 실행 기록입니다.', [file])
  return { ...empty(), ...state }
}

// The file as it reads now. Nothing is written.
export const readYammyRun = async (runtime, { now = Date.now } = {}) => settle(await load(runtime), now())

// Whether the planning agent holds a conversation: from the start of its run until the owner writes there (ARCH-51).
export const heldByPlanner = (state, conversation) => Boolean(conversation) && state.held.includes(conversation)
// Whether there may be something to take over there, for a caller that has to answer at once. A record that cannot be read
// says yes: the take-over itself tells why.
export function mayBeHeld(runtime, conversation) {
  try {
    const state = JSON.parse(readFileSync(runFile(runtime), 'utf8'))
    return state.schemaVersion !== 1 || heldByPlanner({ ...empty(), ...state }, conversation)
  } catch (error) { return error.code !== 'ENOENT' }
}
// The same for the conversation a command runs in. A command without one is the owner's. A run file that cannot be read
// throws, so nothing is recorded there either.
export async function heldHere(runtime, env = process.env) {
  const conversation = conversationIn(env)
  return Boolean(conversation) && heldByPlanner(await load(runtime), conversation)
}
// Whether the planning agent of a conversation is the orchestrator of an omakase project that works now, which decides there
// in the owner's place (ARCH-59). Read from both files at each call. One that is missing or cannot be read says no.
export function orchestrates(runtime, conversation, { now = Date.now } = {}) {
  try {
    const read = (file) => JSON.parse(readFileSync(file, 'utf8')), state = { ...empty(), ...read(runFile(runtime)) }, record = read(omakaseFile(runtime))
    return state.schemaVersion === 1 && record.schemaVersion === 1 && heldByPlanner(state, conversation) && Boolean(find(state, { conversation })?.omakase)
      && OMAKASE_WORKING.includes(record.state) && Date.parse(record.deadline) > now()
  } catch { return false }
}
// The same by the project's folder, for a server that asks as the project user.
export async function orchestratesAt(root, conversation) {
  const runtime = await limitsRuntime(root)
  return Boolean(runtime) && orchestrates(runtime, conversation)
}
export const orchestratorHere = (runtime, env = process.env) => orchestrates(runtime, conversationIn(env))
// The topics whose planning record settles nothing yet, for the readers that have no conversation, such as the server start
// and prune: a record on the planning branch does not say who wrote it. With a run file that cannot be read it is every topic.
// What an orchestrator worked on is marked `omakase`: its record settles, also once its project no longer works.
export const heldTopics = (runtime) => load(runtime).then(
  ({ held, topics }) => new Set(topics.filter(({ conversation, omakase }) => !omakase && held.includes(conversation)).map(({ slug }) => slug)), () => ({ has: () => true }))
// A command of a held conversation works on these topics.
export async function holdTopics(runtime, slugs, env = process.env) {
  if (slugs.length && await heldHere(runtime, env)) await changeYammyRun(runtime, 'hold', { conversation: conversationIn(env), slugs, omakase: orchestratorHere(runtime, env) })
}
// The owner saved the planning record of a topic in a conversation of their own: it is the owner's word from here on. The save
// never fails by it.
export async function releaseTopic(runtime, slug, env = process.env) {
  if (await heldHere(runtime, env)) return
  await load(runtime).then(({ topics }) => topics.some((topic) => topic.slug === slug) && changeYammyRun(runtime, 'release', { slug })).catch(() => {})
}
// Refuses what only the owner's word may record: a choice, a drop, a taste or a learned default. `what`: 'choice' for a
// choice or a drop of a wireframe or a variant, which the orchestrator of an omakase project settles too.
export async function refuseHeld(runtime, env = process.env, what = 'taste') {
  if (!await heldHere(runtime, env) || (what === 'choice' && orchestratorHere(runtime, env))) return
  fail(translator(await readUiLanguage())('The planning agent of a Yammy run holds this conversation, so no choice, taste or default is recorded here. Go on without it: the owner chooses after the run.',
    '이 대화는 Yammy 실행의 기획 에이전트가 진행하고 있어 선택·취향·기본값을 기록하지 않습니다. 기록하지 말고 계속 진행하세요. 소유자가 실행이 끝난 뒤 고릅니다.'))
}
// Refuses a planning record that settles its topic for the catalog of choices: by its status, its stage or a decided line of
// its views or its prototype. Asked by every command that brings a record to the planning branch. An orchestrator's settles.
export async function refuseHeldRecord(runtime, text, env = process.env) {
  if (!await heldHere(runtime, env) || orchestratorHere(runtime, env)) return
  const fields = quoteFields(quoteLine(text) ?? ''), st = fields.get('st') ?? '', stage = fields.get('stage') ?? ''
  const found = [...(/^(ready|converted)@/.test(st) ? [`st:${st}`] : []), ...(/^[01]?$/.test(stage) ? [] : [`stage:${stage}`]),
    ...['views', 'prototype'].flatMap((name) => (sections(text).get(name) ?? []).filter((line) => /^\s*-\s+\[[ox]\]/.test(line)).map((line) => `## ${name}: ${line.trim()}`))]
  if (found.length) fail(translator(await readUiLanguage())('The planning agent of a Yammy run holds this conversation, so its planning record settles nothing. Keep it at st:open and stage:1 without [o] or [x] lines in ## views and ## prototype, and save it again. If it is committed already, commit the correction and send both: vibe plan-push --commit <that commit> --commit <correction>. The owner chooses after the run.',
    '이 대화는 Yammy 실행의 기획 에이전트가 진행하고 있어 기획 기록이 아무것도 확정하지 않습니다. st:open, stage:1로 두고 ## views와 ## prototype의 [o]·[x] 줄을 뺀 뒤 다시 저장하세요. 이미 커밋했으면 고친 커밋을 만들어 둘을 함께 올리세요: vibe plan-push --commit <그 커밋> --commit <고친 커밋>. 소유자가 실행이 끝난 뒤 고릅니다.'), found)
}

const BUILD_HERE = '이 세션에서 그대로 만드세요.'
const REFUSED = {
  orchestrated: '오마카세 프로젝트의 제안은 오케스트레이터가 채택하므로 기록하지 않습니다.',
  working: '이미 Yammy가 작업 중입니다. 끝난 뒤에 시작하거나 run-stop --reason owner --all로 실행을 멈추세요.',
  late: '남은 시간이 20분보다 적어 다음 제안을 시작하지 않고 실행을 끝냈습니다.',
  stuck: '질문이나 되풀이된 대화로 끝난 제안이 세 번 이어져 실행을 끝냈습니다.',
  proposal: '소유자의 확인을 기다리는 제안이 있습니다.',
  quota: '지금 실행할 수 있는 허용된 계정이 없습니다. 모두 사용량 한도에 있거나 로그인되지 않았습니다.',
  unchanged: '아무것도 찾지 못한 지난 실행 뒤로 land 브랜치가 바뀌지 않았습니다.',
  early: '다음 실행 시각이 아직 되지 않았습니다.',
  off: 'yammy-interval이 off입니다.',
  held: '기획 에이전트의 대화입니다. 소유자가 이 대화에 글을 쓴 뒤 run-take를 먼저 실행하세요.',
  ended: '이 실행은 끝났습니다. 다시 이어지지 않습니다.',
  'no-id': 'run-start가 돌려준 실행 id를 --id로 지정하세요. 같은 대화에서 다음 실행이 이미 시작됐거나 두 실행이 함께 진행 중일 수 있습니다.',
  'no-run': '해당하는 Yammy 실행이 없습니다. run-status로 확인하세요.',
  'no-proposal': '완성된 제안이 아닙니다.',
  'not-held': '기획 에이전트의 대화가 아닙니다. 소유자가 넘겨받았으면 소유자의 선택으로 다시 실행하세요.',
  omakase: '오마카세가 만드는 프로젝트에서는 소유자가 넘겨받을 때까지 Yammy 실행을 시작하지 않습니다.',
  'not-due': '오마카세가 지금 할 단계가 아닙니다. vibe omakase next로 확인하세요.',
  'no-message': '보낼 메시지가 아닙니다. 이미 보냈거나 버린 메시지입니다.',
  'no-working': `이 대화에 작업 중인 Yammy 실행이 없습니다. ${BUILD_HERE}`,
  'not-omakase': `오마카세의 제안이 아니므로 새 세션을 쓰지 않습니다. ${BUILD_HERE}`,
  trial: '핵심 시험에는 만들 태스크가 없습니다.',
  release: `배포 제안에는 만들 태스크가 없습니다. ${BUILD_HERE}`,
  cut: '이미 새 세션에서 만들기로 기록했고 새 세션은 아직 시작하지 않았습니다. 태스크를 시작하지 말고 이 턴을 끝내세요.',
  built: `새 세션은 이미 시작됐습니다. 한 제안은 한 번만 나눕니다. ${BUILD_HERE}`,
  'no-plan': `기획 브랜치가 꺼져 있거나 없습니다. ${BUILD_HERE}`,
  unfetched: `원격의 기획 브랜치를 받은 적이 없습니다. ${BUILD_HERE}`,
  unpublished: `기획 브랜치에 태스크 파일이 없습니다. ${BUILD_HERE}`,
  duplicate: `태스크 번호 하나에 파일이 둘입니다. ${BUILD_HERE}`,
  started: `이미 시작했거나 끝난 태스크가 있습니다. ${BUILD_HERE}`,
  differs: `기획 브랜치와 이 작업 공간의 문서가 다릅니다. ${BUILD_HERE}`,
}
const refuse = (reason, run = null) => ({ ok: false, reason, message: REFUSED[reason], ...(run ? { run } : {}) })

// The run a step is about: by id, else the newest one of the conversation, else the last run.
function find(state, { id, conversation }) {
  const runs = all(state)
  return (id ? runs.find((run) => run.id === id) : conversation ? runs.find((run) => run.conversation === conversation) : runs[0]) ?? null
}
// A stop or a take-over that names neither a run nor a conversation means the proposal that works, else the last one. While
// two of a file of the version before work it means none of them, and the caller refuses it.
const unnamed = (input) => !input.id && !input.conversation
const ambiguous = (state, input) => unnamed(input) && workingRuns(state).length > 1
const toEnd = (state, input) => (unnamed(input) && workingRuns(state)[0]) || find(state, input)
// `act` on the run while it works. A run that ended in any way takes nothing more.
const whileWorking = (run, act) => !run ? refuse('no-run') : run.state !== 'working' ? refuse('ended', run) : act(run)
// The same for what the planning agent and the code around it do. They name their run by the id of its start: a late call
// that named the conversation alone would reach the next run there.
const ofRun = (state, input, act) => input.id ? whileWorking(find(state, input), act) : refuse('no-id')
function holdTopic(state, conversation, slug, omakase = false) {
  if (!heldByPlanner(state, conversation)) return
  let topic = state.topics.find((topic) => topic.conversation === conversation && topic.slug === slug)
  if (!topic) state.topics.push(topic = { conversation, slug })
  if (omakase) topic.omakase = true
}
// The one pick of a topic becomes `option`. An empty one leaves none.
function setPick(state, { kind, slug, option }) {
  if (!PICK_KINDS.includes(kind) || typeof slug !== 'string' || !slug) fail(`임시 선택에는 종류(${PICK_KINDS.join('|')})와 비교 이름이 필요합니다.`)
  state.picks = state.picks.filter((pick) => pick.kind !== kind || pick.slug !== slug)
  if (option) state.picks.push({ kind, slug, option })
  return { ok: true, pick: option ? { kind, slug, option } : null }
}
function onProposal(state, input, act) {
  const run = find(state, input)
  return !run ? refuse('no-run') : run.state !== 'complete' ? refuse('no-proposal', run) : act(run)
}

// What stays of an ended proposal beside the last one. With its works: the caller may stop them only after the next started.
const inShort = (run) => {
  const { id, series, number, omakase, conversation, level, startedAt, endedAt, state, reason, title, closed, takenAt, refused, adopted, works, asked, settled, told } = run
  return { id, series, number, ...(omakase ? { omakase } : {}), want: wantOf(run), conversation, level, startedAt, endedAt, state, reason, title, closed, takenAt, refused, adopted, works, asked, settled, told }
}
// Makes the record of a new proposal the last one.
function propose(state, at, fields) {
  if (state.run) {
    const series = state.series?.state === 'working' ? state.series.id : null
    const before = all(state)
    state.earlier = before.map((run) => run.state === 'working' ? run : inShort(run))
      .filter((run, index) => run.state === 'working' || waits(run) || (series && run.series === series) || index < YAMMY_RUN.earlier)
    // One older than the record stays countable once it leaves.
    for (const run of before) if (!state.earlier.some(({ id }) => id === run.id) && !keptOutcome(state, run)) record(state, run, at)
  }
  state.run = { id: randomUUID(), ...fields, startedAt: iso(at), state: 'working', reason: null, detail: null, endedAt: null, title: null,
    closed: false, takenAt: null, refused: false, works: [], next: null, talk: [] }
  if (state.run.conversation) state.held.push(state.run.conversation)
  return { ok: true, run: state.run, series: state.series }
}
// A request to the owner that the coordinator of a complete proposal still writes, as the server alone knows.
const asksStill = (run) => run?.state === 'complete' && !run.settled && !run.told && !run.takenAt
// No allowed account can run: a proposal of an omakase project waits for one in place of its end.
const waitsForLimit = (run, input) => Boolean(run?.omakase) && run.state === 'working' && input.reason === 'usage-limit'
// The whole run: the proposal that works, with `asking` also one whose request is not settled, and the run itself. The command
// takes it with the owner's reason alone; the code around the talk may give another. A file without a series has its one
// working proposal to stop.
function stopAll(state, input, at) {
  const { series } = state, working = workingRuns(state)
  if (waitsForLimit(working[0], input)) return { ok: true, waits: true, run: working[0], series }
  if (!series && working.length !== 1) return refuse(working.length ? 'no-id' : 'no-run')
  const run = working[0] ?? (input.asking && asksStill(state.run) ? state.run : null)
  if (run) end(state, run, 'stopped', at, { reason: input.reason, detail: short(input.detail) || null })
  endSeries(state, at, input.reason)
  return { ok: true, run, series }
}

// Whether a run at the interval is due: { due, reason, dueAt }. The blockers come before the time, so that `dueAt` in the
// past beside another reason than `due` says that a run is put off. facts: quota(), routable() and landTip(). routable() asks
// the tools without a limit on record too, so it comes last: only a run that would start now waits for them.
async function dueness(state, value, at, facts) {
  if (isOmakase(await facts.omakase?.())) return { due: false, reason: 'omakase', dueAt: null }
  const every = yammyIntervalMs(value)
  if (every === null) return { due: false, reason: 'off', dueAt: null }
  const seenAt = state.interval?.value === value ? Date.parse(state.interval.seenAt) : at
  // From the start of the run, not from its last proposal.
  const started = state.series?.startedAt ?? state.run?.startedAt
  const dueAt = Math.max(seenAt, started ? Date.parse(started) : 0) + every
  const unchanged = async () => state.emptyTip !== null && await facts.landTip() === state.emptyTip
  const reason = startRefusal(state) ? 'working' : waiting(state).length ? 'proposal' : !await facts.quota() ? 'quota'
    : await unchanged() ? 'unchanged' : dueAt > at ? 'early' : await facts.routable() ? 'due' : 'quota'
  return { due: reason === 'due', reason, dueAt: iso(dueAt) }
}
// off is what a file without the record means, so a project that never used the interval gets no file.
function seeInterval(state, value, at) {
  if ((state.interval?.value ?? 'off') !== value) state.interval = { value, seenAt: iso(at) }
}

// What each step does to the record inside its transaction. next, answer, deliver, note, built, work, pick, unpick, hold and
// release belong to the code around the talk and have no command.
const CHANGES = {
  // omakase: the step it carries out, which must be the one that the record of the omakase project names.
  async start(state, { conversation = null, hours, level, focus = null, interval, series = false, omakase = null }, at, facts) {
    const record = await facts.omakase?.() ?? null
    if (isOmakase(record) ? !omakase : omakase) return refuse(omakase ? 'not-due' : 'omakase')
    if (omakase && proposalDue(record, at) !== omakase) return refuse('not-due')
    if (omakase) [hours, level, focus] = [record.hours, YAMMY_LEVELS.at(-1), null]
    if (interval !== undefined) {
      seeInterval(state, interval, at)
      const { due, reason, dueAt } = await dueness(state, interval, at, facts)
      if (!due) return { ...refuse(reason, reason === 'working' ? startRefusal(state).run : reason === 'proposal' ? waiting(state)[0] : null), dueAt }
    }
    const refused = startRefusal(state)
    if (refused) return refused
    // A run never starts a second one: only the owner's word opens its conversation again.
    if (heldByPlanner(state, conversation)) return refuse('held', find(state, { conversation }))
    const landTip = await facts.landTip(), deadline = record && omakase ? record.deadline : iso(at + hours * 3600000), own = omakase ? { omakase } : {}
    state.series = series || omakase ? { id: randomUUID(), startedAt: iso(at), deadline, hours, level, focus, ...own, state: 'working', reason: null, endedAt: null } : null
    if (omakase === 'trial') Object.assign(own, { trialId: record.trials.at(-1).id, trialLand: facts.trialLand })
    return propose(state, at, { series: state.series?.id ?? null, number: 1, ...own, conversation, deadline, hours, level, focus, landTip })
  },
  // The next proposal of the run, in a conversation of its own. `late` and `stuck` end the run here.
  async continue(state, { conversation = null }, at, facts) {
    const { series } = state
    if (!series) return refuse('no-run')
    const refused = (reason, run) => ({ ...refuse(reason, run), series })
    // Its next step comes from the record of the omakase project.
    if (series.omakase) return refused('omakase', state.run)
    if (series.state !== 'working') return refused('ended', state.run)
    const [working] = workingRuns(state)
    if (working) return refused('working', working)
    if (heldByPlanner(state, conversation)) return refused('held', find(state, { conversation }))
    const why = nextRefusal(state, at)
    if (why) {
      endSeries(state, at, why)
      return refused(why, state.run)
    }
    const { id, deadline, hours, level, focus } = series
    return propose(state, at, { series: id, number: state.run.number + 1, conversation, deadline, hours, level, focus, landTip: await facts.landTip() })
  },
  finish: (state, input, at) => ofRun(state, input, (run) => {
    end(state, run, input.state, at, { title: short(input.title) || null, ...(input.commit ? { commit: input.commit } : {}) })
    if (run.omakase === 'trial') run.settled = true
    else if (run.state === 'empty') state.emptyTip = run.landTip
    return { ok: true, run }
  }),
  // The work runs the proposal started are in `run.works`: the caller stops them. One that stopped already gives them again.
  // The owner alone stops the proposal of a conversation without its id. `asking`: see asksStill. A proposal whose request is
  // settled is over. `all`: the whole run (stopAll), whatever conversation or id stands beside it.
  stop(state, input, at) {
    if (input.all) return stopAll(state, input, at)
    if (!input.id && input.reason !== 'owner' || ambiguous(state, input)) return refuse('no-id')
    const run = toEnd(state, input)
    if (run?.state === 'stopped') return { ok: true, run }
    if (waitsForLimit(run, input)) return { ok: true, waits: true, run }
    const stop = () => {
      end(state, run, 'stopped', at, { reason: input.reason, detail: short(input.detail) || null })
      return { ok: true, run }
    }
    return input.asking && asksStill(run) ? stop() : whileWorking(run, stop)
  },
  // The owner wrote in the conversation. It is theirs from here on, also when its run ended before or is not on record.
  // A take-over that names an earlier run leaves the conversation to the run that started there after it.
  take(state, input, at) {
    if (ambiguous(state, input)) return refuse('no-id')
    const run = toEnd(state, input), conversation = run?.conversation ?? input.conversation
    if (input.id && !run) return refuse('no-run')
    if (!run || run === find(state, { conversation })) {
      state.held = state.held.filter((id) => id !== conversation)
      state.topics = state.topics.filter((topic) => topic.conversation !== conversation)
    }
    const taken = run?.state === 'working'
    if (taken) end(state, run, 'taken', at)
    if (run) record(state, run, at, () => { run.takenAt ??= iso(at) })
    return { ok: true, taken, run }
  },
  close: (state, input, at) => onProposal(state, input, (run) => {
    record(state, run, at, () => { run.closed = true })
    return { ok: true, run }
  }),
  refuse: (state, input, at) => onProposal(state, input, (run) => {
    // `caller`: the conversation the command runs in. What is said there is not the owner's word yet.
    if (heldByPlanner(state, input.caller)) return refuse('held', run)
    const title = short(input.title) || run.title
    if (!title) fail('거절한 제안의 제목을 --title로 지정하세요.')
    if (!run.refused) state.refused = [...state.refused, { run: run.id, title, reason: short(input.reason), at: iso(at) }].slice(-YAMMY_RUN.refused)
    record(state, run, at, () => Object.assign(run, { refused: true, adopted: null }))
    const entry = keptOutcome(state, run)
    if (entry) entry.title ??= title
    return { ok: true, run }
  }),
  // The owner adopted the proposal, as it is or with changes (ARCH-68).
  adopt: (state, input, at) => onProposal(state, input, (run) => {
    if (run.omakase) return refuse('orchestrated', run)
    // A run without a conversation holds none: the take-over alone says that the owner has written.
    if (heldByPlanner(state, input.caller) || heldByPlanner(state, run.conversation) || !run.takenAt) return refuse('held', run)
    record(state, run, at, () => Object.assign(run, { adopted: input.changed ? 'changed' : 'adopted', refused: false }))
    state.refused = state.refused.filter((entry) => entry.run !== run.id)
    return { ok: true, run }
  }),
  async due(state, { interval }, at, facts) {
    seeInterval(state, interval, at)
    return { ok: true, ...await dueness(state, interval, at, facts) }
  },
  // The planning agent's next message. One that is not delivered yet is given again and never replaced. `talk` keeps
  // every message of the run with who wrote it: the planning agent or the coordinator.
  next: (state, input, at) => ofRun(state, input, (run) => {
    if (!run.next || run.next.delivered) {
      run.next = { id: randomUUID(), text: input.text, ...(input.pick ? { pick: input.pick } : {}), at: iso(at), delivered: false }
      run.talk = [...run.talk ?? [], { by: 'planner', text: input.text }]
    }
    return { ok: true, next: run.next }
  }),
  // The coordinator's answer to the last message, which it has therefore read. Without a text nothing changes.
  answer: (state, input) => ofRun(state, input, (run) => {
    if (input.text && run.next) run.next.delivered = true
    if (input.text) run.talk = [...run.talk ?? [], { by: 'coordinator', text: input.text }]
    return { ok: true, run }
  }),
  deliver: (state, input) => ofRun(state, input, (run) => {
    if (run.next?.id !== input.message || run.next.delivered) return refuse('no-message', run)
    run.next.delivered = true
    return { ok: true, next: run.next }
  }),
  // What was done for a run that ended, each once over a restart. `asked`: the coordinator got the line that asks it for the
  // request to the owner. `settled`: that request goes out now, and no Stop comes before it any more. `told`: the
  // conversation has its last message, and the owner the notice of it. `state`: the run ended so for the caller. One that
  // was stopped meanwhile has another last message.
  note(state, input) {
    const run = input.id ? find(state, input) : null
    if (!run) return refuse('no-run')
    if (input.state && run.state !== input.state) return refuse('ended', run)
    for (const mark of ['asked', 'settled', 'told']) if (input[mark]) run[mark] = true
    return { ok: true, run }
  },
  // The coordinator asks that the tasks be built in a new session (ARCH-75). Once for a proposal. facts: orchestrates(),
  // and unbuildable(tasks), which says why the plan branch does not hold them for another session.
  async build(state, { conversation, tasks }, at, facts) {
    const run = conversation ? find(state, { conversation }) : null
    if (run?.state !== 'working') return refuse('no-working', run)
    if (!run.omakase) return refuse('not-omakase', run)
    if (!facts.orchestrates(conversation)) return refuse('no-working', run)
    if (run.build) return refuse(run.build.sent ? 'built' : 'cut', run)
    if (['trial', 'release'].includes(run.omakase)) return refuse(run.omakase, run)
    const why = await facts.unbuildable(tasks)
    if (why) return { ...refuse(why.reason, run), ...(why.at ? { at: why.at } : {}) }
    run.build = { at: iso(at), tasks, id: `${run.id}/build`, sent: false }
    return { ok: true, run, message: '새 세션이 이어서 만듭니다. 태스크를 시작하지 말고 이 턴을 지금 끝내세요.' }
  },
  // The server sent the message that begins the building. A repeat changes nothing, also after the end of the run.
  built(state, input) {
    const run = input.id ? find(state, input) : null
    if (run?.build?.sent) return { ok: true, run }
    return whileWorking(run, () => {
      if (!run.build) return refuse('no-message', run)
      run.build.sent = true
      return { ok: true, run }
    })
  },
  // The planning agent's pick of a wireframe or a variant. It settles nothing (ARCH-51). By the id of its run while that
  // works, or for a command of the conversation as long as the planning agent holds it.
  pick(state, input) {
    const set = (conversation) => {
      const result = setPick(state, input)
      holdTopic(state, conversation, input.slug)
      return result
    }
    return input.id ? ofRun(state, input, (run) => set(run.conversation)) : heldByPlanner(state, input.conversation) ? set(input.conversation) : refuse('not-held')
  },
  hold(state, { conversation, slugs, omakase }) {
    for (const slug of slugs) holdTopic(state, conversation, slug, omakase)
    return { ok: true }
  },
  release(state, { slug }) {
    state.topics = state.topics.filter((topic) => topic.slug !== slug)
    return { ok: true }
  },
  unpick: (state, { kind, slug }) => setPick(state, { kind, slug }),
  // A work run the run started. A refusal tells the caller that the run has ended.
  work: (state, input) => ofRun(state, input, (run) => {
    if (!run.works.includes(input.work)) run.works.push(input.work)
    return { ok: true, run }
  }),
}

// The step of an omakase project that a proposal carries out now, by the name that `run-start --omakase` takes.
export function proposalDue(record, at) {
  const { step, id } = nextOmakase(record, at)
  return step === 'feature' ? id : step === 'publish' ? 'release' : ['trial', 'foundation', 'design', 'repair'].includes(step) ? step : null
}
// What the start and the end of a proposal mean for the record of its omakase project. The owner's Stop, a take-over and the
// end of the period stand in that record by themselves. A release that ends without its request counts as a failed publishing.
async function tellOmakase(runtime, run, deps) {
  const { omakase: step, state, reason, detail, commit = null } = run, change = (name, input) => changeOmakase(runtime, name, input, deps)
  if (state === 'taken' || ['owner', 'time-limit'].includes(reason)) return null
  if (step === 'trial') {
    const id = run.trialId
    if (state === 'working') return change('trial', { id, state })
    if (state !== 'complete') return change('trial', { id, state: 'left', reason: detail || reason || state })
    // Recheck inside finish, including direct run-finish. The caller supplies no evidence.
    const { tip, open, evidence } = await trialWork(runtime, run, deps)
    if (open) return { ok: false, reason: 'trial', message: open }
    run.commit = tip
    return change('trial', { id, state: 'done', ...evidence })
  }
  const entry = (input) => change(['foundation', 'design'].includes(step) ? step : 'feature', { id: step, proposal: run.id, ...input }), built = !['repair', 'release'].includes(step)
  if (state === 'working') return built ? entry({ state: 'working' }) : null
  if (reason === 'error') return change('error', { detail })
  if (state !== 'complete') return built ? entry({ state: 'left', reason: detail ?? reason ?? state }) : step === 'repair' ? change('repair') : change('publish', { ok: false, reason: detail ?? reason ?? state })
  return built ? entry({ state: 'landed', commit }) : step === 'repair' ? change('repair') : null
}

// One change as one transaction: the reading, every check and the write.
export function changeYammyRun(runtime, step, input, { now = Date.now, facts } = {}) {
  const file = runFile(runtime)
  return controlTransaction(file, async () => {
    const state = await load(runtime), before = JSON.stringify(state), at = now()
    settle(state, at)
    const working = () => workingRuns(state).filter((run) => run.omakase).map(({ id }) => id), worked = working()
    const result = await CHANGES[step](state, input, at, facts)
    // Before the run file is written: a server that ends in between finds the proposal working, and ends it again.
    const works = working(), begun = works.find((id) => !worked.includes(id)), ended = worked.find((id) => !works.includes(id))
    const told = begun || ended ? await tellOmakase(runtime, all(state).find(({ id }) => id === (begun ?? ended)), { now }) : null
    if (begun && told?.ok === false) return refuse('not-due')
    if (ended && result.run?.omakase === 'trial' && result.run.state === 'complete' && told?.ok === false) return told
    if (result.waits) {
      const until = await limitsEnd(runtime, at), waited = await changeOmakase(runtime, 'wait', { until }, { now })
      result.until = waited.record?.waitUntil ?? null
    }
    if (JSON.stringify(state) !== before) await atomicJSON(file, state)
    return result
  })
}

// The pick on a topic goes once the owner settles that topic. The owner's choice never waits for it or fails by it.
export async function forgetPick(runtime, kind, slug) {
  const there = (state) => state.picks.some((pick) => pick.kind === kind && pick.slug === slug)
  await load(runtime).then((state) => there(state) && changeYammyRun(runtime, 'unpick', { kind, slug })).catch(() => {})
}

// The runtime is inside the shared Git directory. Read the same local refs from every worktree,
// including before the foundation has named a land branch in settings.
async function trialWork(runtime, run, deps) {
  const trial = (await readOmakase(runtime, deps))?.trials?.at(-1)
  if (!trial || trial.id !== run.trialId) return { open: 'this trial is no longer due' }
  const branch = `trial/${trial.id}`, tip = await commitOf(runtime, `refs/heads/${branch}`)
  if (!tip) return { open: `the branch ${branch} is missing` }
  const land = await commitOf(runtime, `refs/heads/${run.trialLand}`)
  if (!land) return { open: 'the land branch could not be checked' }
  if (await git(runtime, ['merge-base', '--is-ancestor', tip, land], [1]) !== null) return { open: `${branch} is already on the land branch` }
  let file
  try { file = JSON.parse(await git(runtime, ['cat-file', 'blob', `${tip}:trial.json`])) }
  catch { return { open: `trial.json is missing or unreadable on ${branch}` } }
  const checked = trialFile(trial, file)
  if (checked.error) return { open: `trial.json on ${branch}: ${checked.error}` }
  return { tip, open: null, evidence: { branch, commit: tip, ...checked } }
}

// A trial must stay off land. For a regular proposal, open is null once its work has landed. The
// land branch must have moved since the proposal began, and every task it brought there must be done.
export async function openWork(context, run) {
  if (run.omakase === 'trial') return trialWork(context.runtime, run)
  const tip = await landTip(context)
  if (!tip || tip === run.landTip) return { tip, open: 'the land branch has no new commit since this proposal began' }
  const tasks = async (ref) => ref ? (await git(context.root, ['ls-tree', '--name-only', ref, '--', 'spec/tasks/'])).split('\n').map((file) => /^spec\/tasks\/(T\d+)\./.exec(file)?.[1]).filter(Boolean) : []
  const before = await tasks(run.landTip), left = (await tasks(tip)).filter((id) => !before.includes(id))
  return { tip, open: left.length ? `these tasks are still open on the land branch: ${left.join(', ')}` : null }
}

// Where land stands on this device, without a fetch: its remote-tracking branch, else the local one. null: no land branch.
async function landTip({ root, remote, branches }) {
  if (!branches.land) return null
  for (const ref of [...(remote ? [`refs/remotes/${remote}/${branches.land}`] : []), `refs/heads/${branches.land}`]) {
    const tip = (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim()
    if (tip) return tip
  }
  return null
}
// What the accounts allow. routable: whether a conversation could start now by the usual routing, on a tool that is installed
// and signed in and that no usage limit holds. quota: the same, asked only while a limit holds on an allowed tool, since
// the catalog starts the tools' CLIs. Each is read once.
function accountFacts({ settings, runtime }, { now, catalog }) {
  const policy = policyFromSettings(settings.settings)
  let limits, route
  const held = () => limits ??= readLimits(runtime).then((store) => activeLimits(store, now()).filter(({ tool }) => policy.tools.includes(tool)))
  const routable = () => route ??= (async () => {
    const blocked = limitBlocks(await held())
    return routeAgent({ role: 'coordinator', policy, catalog: await catalog(policy), blocked }).chosen !== null
  })()
  return { routable, quota: async () => !(await held()).length || routable() }
}

const TARGET = ['id', 'conversation']
// The options of each step. --target, --remote and --json go with every one.
const STEPS = { 'run-start': ['conversation', 'hours', 'level', 'focus', 'interval', 'series', 'omakase'], 'run-continue': ['conversation'], 'run-status': [], 'run-due': [], 'run-outcomes': [],
  'run-trial': ['handoff'], 'run-build': ['tasks'], 'run-finish': [...TARGET, 'state', 'title'], 'run-stop': [...TARGET, 'reason', 'detail', 'all'], 'run-take': TARGET, 'run-close': TARGET, 'run-adopt': [...TARGET, 'changed'], 'run-refuse': [...TARGET, 'title', 'reason'] }
const RUN_ONLY = [...new Set(Object.values(STEPS).flat())].filter((name) => !['hours', 'level', 'reason'].includes(name))
export const isRunStep = (step) => String(step ?? '').startsWith('run-')
// The steps for saved candidates share the option list of `vibe yammy`.
export function refuseRunOptions(options) {
  const extra = RUN_ONLY.filter((name) => options[name] !== undefined)
  if (extra.length) fail(`vibe yammy ${options.step ?? ''}에 쓸 수 없는 옵션입니다: ${extra.map((name) => `--${name}`).join(', ')}`)
}

export async function vibeYammyRun(options = {}, { now = Date.now, env = process.env, catalog, ...deps } = {}) {
  const { step, targetRoot, remote, json, ...rest } = options
  if (step === 'run-next') return (await import('./yammy-planner.mjs')).yammyNext(options, { now, env, catalog, ...deps })
  if (!Object.hasOwn(STEPS, step)) fail(`vibe yammy ${Object.keys(STEPS).join('|')}`)
  const extra = Object.keys(rest).filter((name) => !STEPS[step].includes(name))
  if (extra.length) fail(`vibe yammy ${step}에 쓸 수 없는 옵션입니다: ${extra.map((name) => `--${name}`).join(', ')}`)
  const { hours, level, state, reason } = rest
  if (rest.conversation !== undefined && !CONVERSATION_ID.test(rest.conversation)) fail('--conversation이 대화 id가 아닙니다.')
  if (hours !== undefined && !SETTINGS['yammy-hours'].accepts(String(hours))) fail('--hours에 양수 시간을 지정하세요.')
  if (level !== undefined && !YAMMY_LEVELS.includes(level)) fail(`--level에 ${YAMMY_LEVELS.join('|')} 중 하나를 지정하세요.`)
  if (step === 'run-finish' && !['complete', 'empty'].includes(state)) fail('--state에 complete|empty 중 하나를 지정하세요.')
  if (step === 'run-stop' && !STOP_REASONS.includes(reason)) fail(`--reason에 ${STOP_REASONS.join('|')} 중 하나를 지정하세요.`)
  if (rest.omakase && Object.keys(rest).some((name) => !['omakase', 'conversation'].includes(name))) fail('--omakase는 --conversation과만 함께 씁니다. 기간은 오마카세 기록을 따릅니다.')
  if (rest.all && reason !== 'owner') fail('--all은 --reason owner와만 씁니다.')
  if (step === 'run-refuse' && !reason?.trim()) fail('--reason에 소유자가 거절한 이유를 지정하세요.')
  const tasks = step === 'run-build' ? String(rest.tasks ?? '').split(',').map((id) => id.trim()) : null
  if (tasks && !tasks.every((id) => TASK_ID.test(id))) fail('--tasks에 T001,T002처럼 태스크 id를 쉼표로 이어 지정하세요.')

  const context = await vibeSession({ targetRoot, remote }), { values } = context.settings
  const readCatalog = catalog ?? ((policy) => agentCatalog({ targetRoot: context.root, env }, { agents: policy.tools.join(','), limits: () => null }))
  const facts = { ...accountFacts(context, { now, catalog: readCatalog }), landTip: () => landTip(context), omakase: () => readOmakase(context.runtime, { now }),
    trialLand: context.branches.land ?? context.workspace.git.worktrees.find((tree) => tree.branch)?.branch,
    orchestrates: (conversation) => orchestrates(context.runtime, conversation, { now }),
    // vibe-plan imports this module.
    unbuildable: async (ids) => (await import('./vibe-plan.mjs')).unbuildable(context, ids) }
  const receipt = ({ ok, ...result }) => ({ schemaVersion: 1, ok, ...result })
  if (step === 'run-status') {
    const read = await readYammyRun(context.runtime, { now })
    return receipt({ ok: true, run: read.run, series: read.series && { ...read.series, proposals: proposalsOf(read) }, working: workingRuns(read), proposals: waiting(read),
      picks: read.picks, held: read.held, refused: read.refused.length,
      interval: { value: values['yammy-interval'], ...await dueness(read, values['yammy-interval'], now(), facts) } })
  }
  if (step === 'run-outcomes') return receipt({ ok: true, ...outcomesOf(await readYammyRun(context.runtime, { now })) })
  const caller = conversationIn(env)
  if (step === 'run-trial') {
    const run = caller && find(await readYammyRun(context.runtime, { now }), { conversation: caller })
    const record = await facts.omakase()
    if (run?.state !== 'working' || run.omakase !== 'trial' || !facts.orchestrates(caller)
      || nextOmakase(record, now()).step !== 'trial' || record.trials.at(-1).id !== run.trialId) return receipt(refuse('not-due'))
    const { trialBrief } = await import('./yammy-planner.mjs')
    const { runTrialWorker } = await import('./vibe-ab.mjs')
    return receipt(await runTrialWorker(context, run, trialBrief(record.trials), { now, env, catalog, ...deps, handoff: rest.handoff }))
  }
  const input = { ...rest, conversation: rest.conversation ?? caller, caller }
  if (tasks) input.tasks = [...new Set(tasks)]
  if (step === 'run-start') Object.assign(input, { hours: Number(hours ?? values['yammy-hours']), level: level ?? values['yammy-level'], focus: rest.focus?.trim() || null })
  if (step === 'run-due' || rest.interval) {
    input.interval = values['yammy-interval']
    // Asks for the accounts, when they matter, before the transaction: others wait two seconds for that at most.
    await dueness(await readYammyRun(context.runtime, { now }), input.interval, now(), facts)
  }
  return receipt(await changeYammyRun(context.runtime, step.slice('run-'.length), input, { now, facts }))
}
