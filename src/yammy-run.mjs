// The Yammy runs of a project (ARCH-50, ARCH-51): the start, conversation, deadline, state and the planning agent's next
// message of each, in one file of the clone. Saved candidates of earlier improvement runs are vibe-yammy.mjs's.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { agentCatalog } from './agent-catalog.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { routeAgent } from './agent-route.mjs'
import { SkillPackageError } from './errors.mjs'
import { CONVERSATION_ID, conversationIn } from './learned-defaults.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { activeLimits, limitBlocks, readLimits } from './provider-limits.mjs'
import { SETTINGS, YAMMY_LEVELS, yammyIntervalMs } from './settings.mjs'
import { quoteFields, quoteLine, sections } from './spec-format.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { vibeSession } from './vibe-session.mjs'
import { git } from './workspace.mjs'

export const STOP_REASONS = ['owner', 'time-limit', 'usage-limit', 'error', 'repeat', 'question']
const PICK_KINDS = ['sketch', 'showcase']
// working: runs that work at the same time. refused: the newest refused proposals. text: characters of a title or a reason.
// earlier: ended runs kept beside the working ones and the waiting proposals, which all stay.
export const YAMMY_RUN = { working: 2, refused: 200, text: 160, earlier: 20 }

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const iso = (ms) => new Date(ms).toISOString()
export const short = (text) => [...String(text ?? '').replace(/\s+/g, ' ').trim()].slice(0, YAMMY_RUN.text).join('')
const runFile = (runtime) => path.join(runtime, 'yammy-run.json')

// run: the run started last. earlier: those before it, the newest first: a working one whole, an ended one in short once a
// later run has started. held: the conversations no owner has taken over since the
// planning agent wrote there. topics: the names of the plannings and comparisons worked on in those, { conversation, slug }.
// picks: its provisional picks on topics that still wait, { kind, slug, option }. emptyTip: where land stood at the start
// of the last run that found nothing. interval: the value last seen by run-due, and when it was first seen.
const empty = () => ({ schemaVersion: 1, run: null, earlier: [], held: [], topics: [], picks: [], refused: [], emptyTip: null, interval: null })

// A proposal waits until the owner writes in its conversation, closes its tab or refuses it.
const waits = (run) => run?.state === 'complete' && !run.closed && !run.takenAt && !run.refused
const proposals = (state) => [state.run, ...state.earlier].filter(waits)
// The runs that work, the oldest first.
export const workingRuns = (state) => [state.run, ...state.earlier].filter((run) => run?.state === 'working').reverse()
// The words of a focus, with letters and digits of any script and without case, spaces and punctuation.
const words = (focus) => String(focus ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
// The refusal of a start with this focus beside the runs that work, or null. The interval is asked before it.
export function startRefusal(state, focus) {
  const working = workingRuns(state), asked = words(focus)
  if (!working.length) return null
  const reason = working.length >= YAMMY_RUN.working ? 'working' : !asked ? 'focus' : working.some((run) => words(run.focus) === asked) ? 'same-focus' : null
  return reason && refuse(reason, working.at(-1))
}
// What the planning agent of run `id` is told that others hold: the other working runs and the titles of the waiting
// proposals.
export const heldByOthers = (state, id) => ({
  others: workingRuns(state).filter((run) => run.id !== id).map((run) => ({ focus: run.focus,
    topics: state.topics.filter((topic) => topic.conversation === run.conversation).map(({ slug }) => slug),
    first: run.talk?.find(({ by }) => by === 'planner')?.text })),
  waiting: proposals(state).map(({ title }) => title).filter(Boolean),
})

function end(run, state, at, fields = {}) {
  Object.assign(run, { state, endedAt: iso(at), ...fields })
  if (!run.next?.delivered) run.next = null
}

// A deadline that passed ends its run in every reading. The next transaction writes it.
function settle(state, at) {
  for (const run of workingRuns(state)) {
    const deadline = Date.parse(run.deadline)
    if (deadline <= at) end(run, 'stopped', deadline, { reason: 'time-limit' })
  }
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
// The topics whose planning record settles nothing yet, for the readers that have no conversation, such as the server start
// and prune: a record on the planning branch does not say who wrote it. With a run file that cannot be read it is every topic.
export const heldTopics = (runtime) => load(runtime).then(
  ({ held, topics }) => new Set(topics.filter(({ conversation }) => held.includes(conversation)).map(({ slug }) => slug)), () => ({ has: () => true }))
// A command of a held conversation works on these topics.
export async function holdTopics(runtime, slugs, env = process.env) {
  if (slugs.length && await heldHere(runtime, env)) await changeYammyRun(runtime, 'hold', { conversation: conversationIn(env), slugs })
}
// The owner saved the planning record of a topic in a conversation of their own: it is the owner's word from here on. The save
// never fails by it.
export async function releaseTopic(runtime, slug, env = process.env) {
  if (await heldHere(runtime, env)) return
  await load(runtime).then(({ topics }) => topics.some((topic) => topic.slug === slug) && changeYammyRun(runtime, 'release', { slug })).catch(() => {})
}
// Refuses what only the owner's word may record: a choice, a drop, a taste or a learned default.
export async function refuseHeld(runtime, env = process.env) {
  if (!await heldHere(runtime, env)) return
  fail(translator(await readUiLanguage())('The planning agent of a Yammy run holds this conversation, so no choice, taste or default is recorded here. Go on without it: the owner chooses after the run.',
    '이 대화는 Yammy 실행의 기획 에이전트가 진행하고 있어 선택·취향·기본값을 기록하지 않습니다. 기록하지 말고 계속 진행하세요. 소유자가 실행이 끝난 뒤 고릅니다.'))
}
// Refuses a planning record that settles its topic for the catalog of choices: by its status, its stage or a decided line of
// its views or its prototype. Asked by every command that brings a record to the planning branch.
export async function refuseHeldRecord(runtime, text, env = process.env) {
  if (!await heldHere(runtime, env)) return
  const fields = quoteFields(quoteLine(text) ?? ''), st = fields.get('st') ?? '', stage = fields.get('stage') ?? ''
  const found = [...(/^(ready|converted)@/.test(st) ? [`st:${st}`] : []), ...(/^[01]?$/.test(stage) ? [] : [`stage:${stage}`]),
    ...['views', 'prototype'].flatMap((name) => (sections(text).get(name) ?? []).filter((line) => /^\s*-\s+\[[ox]\]/.test(line)).map((line) => `## ${name}: ${line.trim()}`))]
  if (found.length) fail(translator(await readUiLanguage())('The planning agent of a Yammy run holds this conversation, so its planning record settles nothing. Keep it at st:open and stage:1 without [o] or [x] lines in ## views and ## prototype, and save it again. If it is committed already, commit the correction and send both: vibe plan-push --commit <that commit> --commit <correction>. The owner chooses after the run.',
    '이 대화는 Yammy 실행의 기획 에이전트가 진행하고 있어 기획 기록이 아무것도 확정하지 않습니다. st:open, stage:1로 두고 ## views와 ## prototype의 [o]·[x] 줄을 뺀 뒤 다시 저장하세요. 이미 커밋했으면 고친 커밋을 만들어 둘을 함께 올리세요: vibe plan-push --commit <그 커밋> --commit <고친 커밋>. 소유자가 실행이 끝난 뒤 고릅니다.'), found)
}

const REFUSED = {
  working: '이미 두 Yammy 실행이 진행 중입니다. 하나가 끝나거나 run-stop으로 멈춘 뒤 시작하세요.',
  focus: '실행 중인 Yammy가 있어 두 번째 실행에는 초점이 필요합니다. --focus에 실행 중인 것과 다른 초점을 지정하세요.',
  'same-focus': '실행 중인 Yammy와 같은 초점입니다. --focus에 다른 초점을 지정하세요.',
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
  'no-message': '보낼 메시지가 아닙니다. 이미 보냈거나 버린 메시지입니다.',
}
const refuse = (reason, run = null) => ({ ok: false, reason, message: REFUSED[reason], ...(run ? { run } : {}) })

// The run a step is about: by id, else the newest one of the conversation, else the last run.
function find(state, { id, conversation }) {
  const runs = [state.run, ...state.earlier].filter(Boolean)
  return (id ? runs.find((run) => run.id === id) : conversation ? runs.find((run) => run.conversation === conversation) : runs[0]) ?? null
}
// A stop or a take-over that names neither a run nor a conversation means the run that works, else the last one. While two
// work it means none of them, and the caller refuses it.
const unnamed = (input) => !input.id && !input.conversation
const ambiguous = (state, input) => unnamed(input) && workingRuns(state).length > 1
const toEnd = (state, input) => (unnamed(input) && workingRuns(state)[0]) || find(state, input)
// `act` on the run while it works. A run that ended in any way takes nothing more.
const whileWorking = (run, act) => !run ? refuse('no-run') : run.state !== 'working' ? refuse('ended', run) : act(run)
// The same for what the planning agent and the code around it do. They name their run by the id of its start: a late call
// that named the conversation alone would reach the next run there.
const ofRun = (state, input, act) => input.id ? whileWorking(find(state, input), act) : refuse('no-id')
function holdTopic(state, conversation, slug) {
  if (heldByPlanner(state, conversation) && !state.topics.some((topic) => topic.conversation === conversation && topic.slug === slug)) state.topics.push({ conversation, slug })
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

// What stays of an ended run beside the last one. With its works: the caller may stop them only after the next run started.
const inShort = ({ id, conversation, startedAt, endedAt, state, reason, title, closed, takenAt, refused, works, asked, settled, told }) =>
  ({ id, conversation, startedAt, endedAt, state, reason, title, closed, takenAt, refused, works, asked, settled, told })

// Whether a run at the interval is due: { due, reason, dueAt }. The blockers come before the time, so that `dueAt` in the
// past beside another reason than `due` says that a run is put off. facts: quota(), routable() and landTip(). routable() asks
// the tools without a limit on record too, so it comes last: only a run that would start now waits for them.
async function dueness(state, value, at, facts) {
  const every = yammyIntervalMs(value)
  if (every === null) return { due: false, reason: 'off', dueAt: null }
  const seenAt = state.interval?.value === value ? Date.parse(state.interval.seenAt) : at
  const dueAt = Math.max(seenAt, state.run ? Date.parse(state.run.startedAt) : 0) + every
  const unchanged = async () => state.emptyTip !== null && await facts.landTip() === state.emptyTip
  const reason = workingRuns(state).length ? 'working' : proposals(state).length ? 'proposal' : !await facts.quota() ? 'quota'
    : await unchanged() ? 'unchanged' : dueAt > at ? 'early' : await facts.routable() ? 'due' : 'quota'
  return { due: reason === 'due', reason, dueAt: iso(dueAt) }
}
// off is what a file without the record means, so a project that never used the interval gets no file.
function seeInterval(state, value, at) {
  if ((state.interval?.value ?? 'off') !== value) state.interval = { value, seenAt: iso(at) }
}

// What each step does to the record inside its transaction. next, answer, deliver, note, work, pick, unpick, hold and release
// belong to the code around the talk and have no command.
const CHANGES = {
  async start(state, { conversation = null, hours, level, focus = null, interval }, at, facts) {
    if (interval !== undefined) {
      seeInterval(state, interval, at)
      const { due, reason, dueAt } = await dueness(state, interval, at, facts)
      if (!due) return { ...refuse(reason, reason === 'working' ? workingRuns(state).at(-1) : reason === 'proposal' ? proposals(state)[0] : null), dueAt }
    }
    const refused = startRefusal(state, focus)
    if (refused) return refused
    // A run never starts a second one: only the owner's word opens its conversation again.
    if (heldByPlanner(state, conversation)) return refuse('held', find(state, { conversation }))
    if (state.run) {
      const runs = [state.run, ...state.earlier].map((run) => run.state === 'working' ? run : inShort(run))
      state.earlier = runs.filter((run, index) => run.state === 'working' || waits(run) || index < YAMMY_RUN.earlier)
    }
    state.run = { id: randomUUID(), conversation, startedAt: iso(at), deadline: iso(at + hours * 3600000), hours, level, focus,
      state: 'working', reason: null, detail: null, endedAt: null, title: null, closed: false, takenAt: null, refused: false,
      landTip: await facts.landTip(), works: [], next: null, talk: [] }
    if (conversation) state.held.push(conversation)
    return { ok: true, run: state.run }
  },
  finish: (state, input, at) => ofRun(state, input, (run) => {
    end(run, input.state, at, { title: short(input.title) || null })
    if (run.state === 'empty') state.emptyTip = run.landTip
    return { ok: true, run }
  }),
  // The work runs the run started are in `run.works`: the caller stops them. A run that stopped already gives them again.
  // The owner alone stops the run of a conversation without its id. `asking`: the coordinator of a complete run still writes
  // the request to the owner, as the server alone knows. A run whose request is settled is over.
  stop(state, input, at) {
    if (!input.id && input.reason !== 'owner' || ambiguous(state, input)) return refuse('no-id')
    const run = toEnd(state, input)
    if (run?.state === 'stopped') return { ok: true, run }
    const stop = () => {
      end(run, 'stopped', at, { reason: input.reason, detail: short(input.detail) || null })
      return { ok: true, run }
    }
    return input.asking && run?.state === 'complete' && !run.settled && !run.told && !run.takenAt ? stop() : whileWorking(run, stop)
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
    if (taken) end(run, 'taken', at)
    if (run) run.takenAt ??= iso(at)
    return { ok: true, taken, run }
  },
  close: (state, input) => onProposal(state, input, (run) => {
    run.closed = true
    return { ok: true, run }
  }),
  refuse: (state, input, at) => onProposal(state, input, (run) => {
    // `caller`: the conversation the command runs in. What is said there is not the owner's word yet.
    if (heldByPlanner(state, input.caller)) return refuse('held', run)
    const title = short(input.title) || run.title
    if (!title) fail('거절한 제안의 제목을 --title로 지정하세요.')
    if (!run.refused) state.refused = [...state.refused, { run: run.id, title, reason: short(input.reason), at: iso(at) }].slice(-YAMMY_RUN.refused)
    run.refused = true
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
  hold(state, { conversation, slugs }) {
    for (const slug of slugs) holdTopic(state, conversation, slug)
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

// One change as one transaction: the reading, every check and the write.
export function changeYammyRun(runtime, step, input, { now = Date.now, facts } = {}) {
  const file = runFile(runtime)
  return controlTransaction(file, async () => {
    const state = await load(runtime), before = JSON.stringify(state), at = now()
    const result = await CHANGES[step](settle(state, at), input, at, facts)
    if (JSON.stringify(state) !== before) await atomicJSON(file, state)
    return result
  })
}

// The pick on a topic goes once the owner settles that topic. The owner's choice never waits for it or fails by it.
export async function forgetPick(runtime, kind, slug) {
  const there = (state) => state.picks.some((pick) => pick.kind === kind && pick.slug === slug)
  await load(runtime).then((state) => there(state) && changeYammyRun(runtime, 'unpick', { kind, slug })).catch(() => {})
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
const STEPS = { 'run-start': ['conversation', 'hours', 'level', 'focus', 'interval'], 'run-status': [], 'run-due': [], 'run-finish': [...TARGET, 'state', 'title'],
  'run-stop': [...TARGET, 'reason', 'detail'], 'run-take': TARGET, 'run-close': TARGET, 'run-refuse': [...TARGET, 'title', 'reason'] }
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
  if (step === 'run-refuse' && !reason?.trim()) fail('--reason에 소유자가 거절한 이유를 지정하세요.')

  const context = await vibeSession({ targetRoot, remote }), { values } = context.settings
  const readCatalog = catalog ?? ((policy) => agentCatalog({ targetRoot: context.root, env }, { agents: policy.tools.join(','), limits: () => null }))
  const facts = { ...accountFacts(context, { now, catalog: readCatalog }), landTip: () => landTip(context) }
  const receipt = ({ ok, ...result }) => ({ schemaVersion: 1, ok, ...result })
  if (step === 'run-status') {
    const read = await readYammyRun(context.runtime, { now })
    return receipt({ ok: true, run: read.run, working: workingRuns(read), proposals: proposals(read), picks: read.picks, held: read.held, refused: read.refused.length,
      interval: { value: values['yammy-interval'], ...await dueness(read, values['yammy-interval'], now(), facts) } })
  }
  const caller = conversationIn(env)
  const input = { ...rest, conversation: rest.conversation ?? caller, caller }
  if (step === 'run-start') Object.assign(input, { hours: Number(hours ?? values['yammy-hours']), level: level ?? values['yammy-level'], focus: rest.focus?.trim() || null })
  if (step === 'run-due' || rest.interval) {
    input.interval = values['yammy-interval']
    // Asks for the accounts, when they matter, before the transaction: others wait two seconds for that at most.
    await dueness(await readYammyRun(context.runtime, { now }), input.interval, now(), facts)
  }
  return receipt(await changeYammyRun(context.runtime, step.slice('run-'.length), input, { now, facts }))
}
