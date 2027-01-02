// The omakase projects of the server (ARCH-59, WEB-68). The start of one makes the repository, the project and its room and
// begins the record of the core (src/omakase.mjs), which says everything about the work. The server itself keeps only which
// projects are omakase projects and what the owner's press allowed: a project session must not be able to write that.
// One loop for each project then leads it from step to step. The core carries out what the participants write themselves, and
// src/web-yammy.mjs each proposal. The record says what is due, so a restart goes on from there.
// The owner's press covers one publishing of what was reviewed (WEB-48). `consent` alone says whether a request falls under
// it, from what the server keeps: the record can only narrow it, because the project's sessions can write that file.
// The owner is asked twice: about the proposal, after the trial (WEB-73), and at the end (WEB-70). What the owner
// writes is part of the talk while a proposal waits and advice while the work goes on. Each answer of the owner is a change of
// the record, which the loop then follows.
import { createHash, randomInt, randomUUID } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { DEFAULT_ACCOUNT, sharedSignIn } from './accounts.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { effortsFromSettings, minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { guardText } from './chat.mjs'
import { conversationFolder, OWNER, projectKey, removeConversations } from './conversations.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { projectLauncher } from './host-launch.mjs'
import { projectAccess } from './host-users.mjs'
import { eraseOmakase } from './omakase-erase.mjs'
import { changeOmakase, chooseParticipants, completeReport, discussionFinished, IDEAS, isBefore, isOmakase, isOmakaseLanguage, limitsEnd, missingOf, nextOmakase, OBJECTIONS, OMAKASE, omakaseLanguage, omakaseRoutes, readOmakase, REVISION, reviewsOf, ROUND_ORDER, seated, tally, VOTE } from './omakase.mjs'
import { runnableLabels } from './orchestrator-tool.mjs'
import { limitsRuntime, readLimits } from './provider-limits.mjs'
import { toolLabel } from './providers.mjs'
import { readRanking } from './route-score.mjs'
import { agentGuard } from './secret-guard.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { isHeld, oneLine } from './web-kit.mjs'
import { lobbyDirectory } from './web-lobby.mjs'
import { createLooks } from './web-omakase-look.mjs'
import { createTrialHost, evidenceOf, markOf, missedTrials, trialHead, trialsEnded, trialTurns } from './web-omakase-trial.mjs'
import { askCore } from './web-yammy.mjs'
import { proposalDue } from './yammy-run.mjs'

// lookMs: how often the record is read while its sessions write. waitMs: before a restart, and times the failures in a row
// after one. heldMs: while the room is held or the work rests. tries: failures in a row before the work ends with an error.
export const OMAKASE_LOOP = { lookMs: 5000, waitMs: 5000, heldMs: 30_000, tries: 8, stopMs: 10_000 }
// What a step answers in place of a time: nothing is left to lead.
const END = null
const TIMER_MS = 2 ** 31 - 1
// How long a start that succeeded answers its `press` again, and the key of the chain that all starts share.
const PRESS_MS = 3_600_000, STARTS = Symbol('starts')

const NAME_LENGTH = 40
// The recorded language of the work (WEB-68), and English where the display language in its place cannot be read.
const languageOf = record => omakaseLanguage(record).catch(() => 'en')
// The server's own words for the owner in it.
const wordsOf = async record => translator(await languageOf(record))
const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'
const newFolder = () => `omakase-${Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`

// The name that the plan settled, or null. A session wrote it.
function settledName(record) {
  const name = record?.product?.name
  return typeof name === 'string' && [...name.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, NAME_LENGTH).join('').trim() || null
}

const TRIAL_STEPS = ['trial', 'trial-review', 'settle-trial']
// One of CONTRACT.omakaseSteps. A project that the owner has answered stands where it stood then.
function stepOf(record, { state, step }) {
  if (!isOmakase(record)) return record.end ? 'asking' : 'resting'
  if (TRIAL_STEPS.includes(step)) return 'trying'
  return step === 'wait' ? 'waiting' : step === 'foundation' || step === 'design' ? step : state
}
const inCycle = (record, state) => record.features.filter(feature => feature.cycle === record.cycle && (!state || feature.state === state))
// An OmakaseRoom of web-contract.mjs without its conversation, or null for a project that was taken over or put away.
function roomOf(record, at) {
  if (!isOmakase(record)) return null
  const due = nextOmakase(record, at)
  return { step: stepOf(record, due), landed: inCycle(record, 'landed').length, planned: inCycle(record).filter(({ state }) => state !== 'dropped').length, deadline: record.deadline, state: due.state,
    named: Boolean(settledName(record)), waitUntil: due.until ?? null }
}
// The states in which the owner is asked and no work goes on, so that the project does not count as working.
const ASKS = ['proposing', 'asking']
// Whether the end is still to come: what the owner writes goes to the orchestrator, and nothing else is told.
const beforeEnd = state => state !== 'asking'

// A complete vote has at least one message and an answer or skip for each current seat.
function completedVote(record, discussion, due) {
  const votes = record.messages.filter(message => message.discussion === discussion && message.round === VOTE)
  if (!votes.length || due.step === 'message' && due.discussion === discussion && isBefore(due.round, VOTE)) return null
  const skips = record.skips.filter(skip => skip.kind === 'message' && skip.discussion === discussion && skip.round === VOTE)
  const seats = new Set([...votes, ...skips].map(({ participant }) => record.participants.find(one => one.id === participant)?.seat))
  return seated(record).every(({ seat }) => seats.has(seat)) ? votes.at(-1) : null
}
const rejectionText = (reason, t) => reason === 'common' ? t('Nobody would miss it', '아쉬워할 사람이 없음') : t('Cannot be finished in time', '시간 안에 끝낼 수 없음')

const proposalView = ({ version, at, cycle, discussion, plan, changes, approvedAt = null, turnedDown = null }) => ({ version, at, cycle, discussion,
  plan: { ...Object.fromEntries(['name', 'purpose', 'who', 'instead', 'better'].map(key => [key, plan[key]])), features: plan.features.map(({ title, want }) => ({ title, want })), without: plan.without },
  changes: changes.map(({ part, kind, text }) => ({ part, kind, text })), approvedAt, turnedDown: turnedDown && { at: turnedDown.at, text: turnedDown.text } })

// An OmakaseRecord of web-contract.mjs. `address`: that of the hosted product, or null.
export function viewOf(record, at, t, address = null) {
  const due = nextOmakase(record, at), voteDue = nextOmakase({ ...record, waitUntil: null }, at), { orchestrator, end } = record, product = record.product ?? { name: '', purpose: '' }, report = completeReport(end?.report)
  const said = discussion => record.messages.filter(message => message.discussion === discussion)
  const discussions = Array.from({ length: record.discussion }, (_, index) => said(index + 1))
  const until = message => said(message.discussion).slice(0, said(message.discussion).indexOf(message) + 1)
  return {
    state: record.state, step: stepOf(record, due), deadline: record.deadline, hours: record.hours, direction: record.direction ?? '', cycle: record.cycle, waitUntil: due.until ?? null,
    participants: record.participants.map(({ id, tool, account, model, effort, seat }, index, all) => {
      const before = all.slice(0, index).findLast(other => other.seat === seat)
      return { id, tool, account, model, effort, ...(before && { replaces: before.id }) }
    }),
    orchestrator,
    messages: record.messages.map(message => ({ id: message.id, round: CONTRACT.omakaseRounds[message.round - 1], participant: message.participant, line: message.line, text: message.text,
      ...(message.objections.length && { objections: message.objections }),
      points: Object.fromEntries(tally(until(message), orchestrator, { keepBarred: discussionFinished(record, message.discussion) }).ideas.filter(({ points }) => points > 0).map(({ id, points }) => [id, points])), at: message.at })),
    ideas: discussions.flatMap((messages, index) => tally(messages, orchestrator, { keepBarred: discussionFinished(record, index + 1) }).ideas.map(({ id, name, purpose, points, barred, withdrawn, rejected, participant }) => ({ id, name, purpose, points, barred,
      rejected: rejected && completedVote(record, index + 1, voteDue) ? { reason: rejected, message: completedVote(record, index + 1, voteDue).id } : null,
      message: messages.find(({ ideas }) => ideas.some(idea => idea.id === id)).id,
      withdrawn: withdrawn === null ? null : { reason: withdrawn, message: messages.find(message => message.participant === participant && message.withdraw.some(({ idea }) => idea === id)).id } }))),
    product: { name: settledName(record) ?? '', purpose: product.purpose },
    proposals: (record.proposals ?? []).map((proposal, index, all) => ({ ...proposalView(proposal),
      ...(index === all.length - 1 && evidenceOf(record, proposal)) })),
    talk: (record.talk ?? []).map(({ id, at, cycle, discussion, by, text, answers, version }) => ({ id, at, cycle, discussion, by, text, ...(answers && { answers }), ...(version && { version }) })),
    answering: voteDue.step === 'answer-owner',
    features: record.features.map(({ id, title, want, state, reason }) => ({ id, title, want, state, reason })),
    looks: (record.looks ?? []).map(({ id, feature, at, seen, state, pictures, changes }) => ({ id, feature, at, seen, state, pictures: pictures.map(({ path, width }) => ({ path, width })),
      changes: changes.map(({ kind, feature, reason, decision }) => ({ kind, feature, reason, decision })) })),
    decisions: record.decisions.map(({ id, at, about, choice, reason }) => ({ id, at, about, choice, reason })),
    advice: record.advice.map(({ id, at, text, readAt }) => ({ id, at, text, readAt })),
    end: end?.reason ? { reason: end.reason, at: end.at } : null,
    ask: end && { deployed: end.deployed, reason: end.deployed ? null : end.reason, address: end.deployed ? address : null, purpose: product.purpose || record.plan?.purpose || '',
      landed: inCycle(record, 'landed').map(({ title }) => title),
      left: inCycle(record).filter(({ state }) => state !== 'landed').map(({ title, reason }) => ({ title, reason: reason ?? t('The work ended before it had landed.', '반영되기 전에 작업이 끝났습니다.') })),
      missing: end.reason === 'trials' ? missedTrials(record, t) : missingOf(record), ...(report && { report }) },
  }
}

// What stands in the first conversation of what the participants wrote (ARCH-59), one turn for each round of the discussion,
// the plan, its review and each review of the whole: [{ key, messages, answer }]. Each message names its writer, and the
// answer says what came of it. One that is not at its end is left out.
export function turnsOf(record, at, t) {
  const due = nextOmakase({ ...record, waitUntil: null }, at), { cycle } = record, turns = []
  const nameOf = id => {
    const { tool, model } = record.participants.find(participant => participant.id === id)
    return toolLabel(tool) + (record.participants.some(other => other.id !== id && other.tool === tool) ? ` (${model ?? id})` : '')
  }
  const list = (entries, none) => entries.length ? entries.map(entry => `- ${entry}`).join('\n') : none
  const said = (id, what, text) => `${nameOf(id)} · ${what}\n\n${text}`
  const found = findings => list(findings.map(({ text, blocking }) => text + (blocking ? t(' (blocks)', ' (막는 문제)') : '')), t('Nothing to change.', '고칠 것이 없습니다.'))
  const features = ({ features }) => features.map(({ title, want }, index) => `${index + 1}. ${title}: ${want}`).join('\n')

  const rounds = { [IDEAS]: t('Ideas', '아이디어'), [OBJECTIONS]: t('Objections', '반론'), [REVISION]: t('Revision', '다듬기'), [VOTE]: t('Vote', '투표') }
  for (let discussion = 1; discussion <= record.discussion; discussion++) for (const round of ROUND_ORDER) {
    const messages = record.messages.filter(message => message.discussion === discussion && message.round === round)
    if (!messages.length || due.step === 'message' && due.discussion === discussion && due.round === round || round === VOTE && !completedVote(record, discussion, due)) continue
    const { ideas, winner } = tally(ROUND_ORDER.filter(other => other === round || isBefore(other, round)).flatMap(other => record.messages.filter(message => message.discussion === discussion && message.round === other)), record.orchestrator, { keepBarred: discussionFinished(record, discussion) })
    const chosen = ideas.find(({ id }) => id === winner)
    const standing = list(ideas.map(({ name, purpose, needs, barred, withdrawn, rejected, points }) => `${name}: ${withdrawn !== null ? t(`withdrawn. ${withdrawn}`, `철회. ${withdrawn}`)
      : barred ? t(`out, because it needs ${needs.join(', ')}`, `제외. 필요한 것: ${needs.join(', ')}`) : round === VOTE && rejected ? t(`rejected. ${rejectionText(rejected, t)}`, `제외. ${rejectionText(rejected, t)}`) : round === VOTE ? t(`${points} points`, `${points}점`) : purpose}`), '-')
    turns.push({ key: `talk/${discussion}/${round}`, messages: messages.map(({ participant, line, text }) => said(participant, rounds[round], `${line}\n\n${text}`)),
      answer: `${round === IDEAS ? t('The ideas:', '나온 아이디어:') : round === OBJECTIONS ? t('After the objections:', '반론 뒤:') : round === REVISION ? t('After the revision:', '다듬은 뒤:') : !chosen ? t('No idea is left.', '남은 아이디어가 없습니다.')
        : t(`The choice is "${chosen.name}".`, `고른 아이디어는 "${chosen.name}"입니다.`)}\n\n${standing}` })
  }

  const { plan } = record, reviews = kind => record.reviews.filter(review => review.kind === kind && review.cycle === cycle)
  // Rejected and dropped ideas have a plan and a review of their own.
  const drafts = 1 + (record.trials ?? []).filter(trial => trial.cycle === cycle && trial.outcome === 'dropped').length + (record.proposals ?? []).filter(proposal => proposal.cycle === cycle && proposal.turnedDown).length
  if (plan && ['plan-review', 'settle-plan', ...TRIAL_STEPS].includes(due.step)) {
    const marks = plan.questions?.map(question => markOf(question, t)).join('\n')
    turns.push({ key: drafts > 1 ? `plan/${cycle}/${drafts}` : `plan/${cycle}`, messages: [said(record.orchestrator, t('Plan', '계획'), `${plan.name}: ${plan.purpose}`)],
      answer: [features(plan), marks].filter(Boolean).join('\n\n') })
  }
  turns.push(...trialTurns(record, t, said, found, features))
  const tried = record.trials?.some(trial => trial.cycle === cycle && trial.discussion === record.discussion && trial.outcome === 'passed')
  if (!tried && plan && record.features.some(feature => feature.cycle === cycle)) {
    const messages = reviews('plan').filter(({ round }) => round === drafts).map(({ participant, findings }) => said(participant, t('Review of the plan', '계획 검토'), found(findings)))
    turns.push({ key: `settled/${cycle}`, messages: messages.length ? messages : [said(record.orchestrator, t('Plan', '계획'), `${plan.name}: ${plan.purpose}`)],
      answer: [t(`The plan of "${plan.name}" is settled.`, `"${plan.name}"의 계획을 확정했습니다.`), ...(plan.answers?.length ? [list(plan.answers.map(({ answer }) => answer))] : []), features(plan)].join('\n\n') })
  }
  for (const round of new Set(reviews('final').map(({ round }) => round))) {
    if (due.step === 'final-review' && due.round === round) continue
    const mine = reviews('final').filter(review => review.round === round), blocks = mine.flatMap(({ findings }) => findings).filter(({ blocking }) => blocking).length
    turns.push({ key: `review/${cycle}/${round}`, messages: mine.map(({ participant, findings }) => said(participant, t('Review before the deployment', '배포 전 검토'), found(findings))),
      answer: blocks ? t(`Findings that block the deployment: ${blocks}.`, `배포를 막는 문제: ${blocks}건.`) : t('Nothing blocks the deployment.', '배포를 막는 문제가 없습니다.') })
  }
  return turns
}
// The id of such a turn, the same after a restart.
const turnId = (record, key) => createHash('sha256').update(`${record.id}/${key}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')

// The first turn in the conversation of a proposal: the title of the tab and what is to be done. `name`: see `proposalDue`.
function headOf(record, name, t) {
  const feature = record.features.find(({ id }) => id === name)
  if (feature) return { title: feature.title, text: feature.want }
  const { findings = [] } = nextOmakase({ ...record, waitUntil: null }, 0)
  if (name === 'trial') return trialHead(record.trials.at(-1), t)
  return { foundation: () => ({ title: t('Foundation', '기초'), text: t('The architecture, the checks and the settings of the project.', '프로젝트의 구조, 검사, 설정입니다.') }),
    design: () => ({ title: t('Look', '디자인'), text: t('At least three looks of the key screens are made and compared by pictures, and one becomes the design of the product.', '핵심 화면의 디자인을 세 가지 이상 만들어 사진으로 비교하고, 하나를 골라 이 제품의 디자인으로 남깁니다.') }),
    repair: () => ({ title: t(`Repair ${record.repairs + 1}`, `수리 ${record.repairs + 1}`), text: findings.map(({ text }) => `- ${text}`).join('\n') }),
    release: () => ({ title: t('Deployment', '배포'), text: t('The product is made ready and published.', '제품을 배포할 준비를 하고 공개합니다.') }) }[name]()
}

export async function create(context) {
  const { env, journal, services, deps = {}, clock = Date.now } = context
  const fs = deps.fs ?? nodeFs, file = path.join(webStateDir(env), 'omakase-consents.json')
  const erasureFile = path.join(webStateDir(env), 'omakase-erasures.json')
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const looks = createLooks({ env, settings: context.settings, access, deps: deps.omakaseLooks })
  const trials = createTrialHost({ access, services, settings: context.settings, clock, read, run: deps.trialBranch })
  // Project id → { conversation, consent, reviewed, published, proposed, asked }. `consent`: { cycle, at } while the press that
  // approved the proposal still covers a publishing. `reviewed`: { cycle, commit }, the tip of the release branch at the review
  // that the loop itself started and that found nothing blocking. `published`: the same of the publishing that used the consent
  // up. `proposed`: the cycle and the discussion whose proposal had its notice. `asked`: the cycle whose request at the end had it.
  // `browserless`: the owner was told that the server has no browser for the looks.
  let kept = load(file)
  // Project id → the deletion of a project that was put away (ARCH-74), until nothing is left or its notice is posted:
  // { root, parent, dev, ino, name, key, language, data?, secret? }. `data`: the DATA_DIR that the owner saved, which
  // stays. `secret`: it is a secret value, so it is told to nobody.
  let pending = load(erasureFile)
  // The projects whose deletion a press or this server's start has taken up.
  const erasing = new Set()
  // Project id → { name, room } as its record was last read.
  const known = new Map()
  // Project id, trial:<id> or STARTS → the end of the newest operation with that key, see `begins`.
  const chains = new Map()
  // The starts that have no record yet, and `press` → { done, until } of those that name one.
  const making = new Set(), presses = new Map()
  // Project id → the loop that leads it: { project, runtime, session, building, cut, written, refusal, ends, gone, over, wake, stirred }.
  // `session`: aborts the sessions of the core. `building`: the proposal that works. `cut`: the conversation of the one that Stop
  // ended. `written`: the turns that stand in the first conversation. `refusal`: why the last request to publish was refused.
  // `ends`: it led the work before the owner was asked, so that the end is a new one. `stirred`: the owner's word came, so that
  // the loop looks at the record before it sleeps.
  const works = new Map()
  // Project id → what the devices were told last: { changedAt, record, room, messages: the ids of those they have }, and the
  // telling that is under way.
  const told = new Map(), telling = new Map()
  // The projects whose request waits for the owner.
  const asking = new Set()
  // Project id → the publishing under the consent that runs, until its end is in the record.
  const publishings = new Map()
  // Project id → aborts the session that writes the report of its end (WEB-70). Nothing waits for it.
  const reports = new Map()
  let disposed = false

  // A missing or damaged file gives no consent and no deletion.
  function load(name) {
    try { return new Map(Object.entries(JSON.parse(fs.readFileSync(name, 'utf8')))) } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      return new Map()
    }
  }
  // A change counts only once it is stored.
  function write(name, next) {
    fs.mkdirSync(path.dirname(name), { recursive: true, mode: 0o700 })
    fs.rmSync(`${name}.tmp`, { force: true })
    fs.writeFileSync(`${name}.tmp`, JSON.stringify(Object.fromEntries(next)) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(`${name}.tmp`, name)
  }
  const save = next => { write(file, next); kept = next }
  const savePending = next => { write(erasureFile, next); pending = next }
  const dropPending = id => savePending(new Map([...pending].filter(([other]) => other !== id)))

  // `work` is an exported function of `module`, which runs as the project user where there is one (ARCH-18).
  async function call(work, module, ...args) {
    const users = await access()
    return users ? users.invoke(module, work.name, ...args) : work(...args)
  }
  const runtimeOf = root => call(limitsRuntime, './provider-limits.mjs', root)
  // null: no omakase project.
  async function recordIn(root) {
    const runtime = await runtimeOf(root)
    return runtime ? call(readOmakase, './omakase.mjs', runtime) : null
  }
  async function read({ id, root }) {
    const record = await recordIn(root)
    await trials.sync(id, record)
    known.set(id, { name: settledName(record), room: roomOf(record, clock()) })
    return record
  }
  // Reads the record of a project again. Answers its room, see `roomOf`.
  async function refresh(project) {
    await read(project)
    return known.get(project.id).room
  }

  async function refusal(reason, message, data) {
    const t = translator(await readUiLanguage())
    const words = {
      value: () => message ?? t(`The period is ${CONTRACT.omakaseHours.join(', ')} hours, and the direction can contain up to ${CONTRACT.omakaseTextLength} characters.`,
        `기간은 ${CONTRACT.omakaseHours.join(', ')}시간 중 하나이고, 방향은 ${CONTRACT.omakaseTextLength}자까지 쓸 수 있습니다.`),
      trusted: () => message ?? t('Only a trusted device starts Yammy Omakase, approves its proposal, asks for another idea, gives it more or puts it away.', '오마카세를 시작하거나, 제안을 승인하거나, 다른 아이디어를 청하거나, 더 맡기거나, 치우는 일은 신뢰하는 기기에서만 할 수 있습니다.'),
      agents: () => t(`Fewer than ${OMAKASE.least} agents can run now.`, `지금 실행할 수 있는 에이전트가 ${OMAKASE.least}명보다 적습니다.`),
      domain: () => t('No preview domain is connected.', '연결된 미리보기 도메인이 없습니다.'),
      changed: () => message,
      failed: () => message,
    }
    return Object.assign(new Error(words[reason]()), { statusCode: CONTRACT.omakaseRefusals[reason], data: { reason, ...data } })
  }

  const refuseLanguage = async () => refusal('value', translator(await readUiLanguage())('The language is ko or en.', '언어는 ko 또는 en이어야 합니다.'))

  // How many projects work, each from its start until its proposal waits and from the approval until the end. It is a notice
  // alone: a project whose record cannot be read counts, and no number refuses anything.
  async function atWork() {
    // As they are now: a start is counted by `making` until its project is kept.
    const ids = new Set(kept.keys())
    let count = making.size
    if (!ids.size) return count
    for (const project of await services.projects.list()) {
      if (!ids.has(project.id)) continue
      const room = await refresh(project).catch(() => ({}))
      if (room && !ASKS.includes(room.state)) count++
    }
    return count
  }

  // The allowed tools as the start sheet shows them, and who would discuss now, chosen by the core.
  async function seats() {
    const { settings } = effectiveSettings(null, null, await readGlobalSettings()), policy = policyFromSettings(settings)
    const launcher = projectLauncher({ users: await access(), env, shared: deps.sharedSignIns })
    const read = await (deps.agentCatalog ?? agentCatalog)({ targetRoot: webStateDir(env), env }, { agents: policy.tools.join(','), limits: () => null })
    // The server's own sign-in to such a tool does not serve a project session (ARCH-16).
    const own = tool => Boolean(launcher) && !sharedSignIn(tool)
    const tools = await Promise.all(read.tools.map(async entry => {
      if (!own(entry.tool)) return entry
      const accounts = await Promise.all((entry.accounts ?? [{ label: DEFAULT_ACCOUNT }]).map(async account => ({ ...account, loggedIn: await launcher.signedIn(entry.tool, account.label) })))
      const loggedIn = accounts.some(account => account.loggedIn)
      return { ...entry, accounts, loggedIn, installed: entry.installed || loggedIn }
    }))
    const catalog = { ...read, tools }
    const routes = omakaseRoutes({ catalog, limits: await readLimits(lobbyDirectory(env)), policy, minPace: minPaceFromSettings(settings),
      ranking: await readRanking(), efforts: effortsFromSettings(settings), now: clock() })
    // One of CONTRACT.toolReasons, or `quota`: each account is at a usage limit.
    function reasonOf(tool) {
      const entry = tools.find(entry => entry.tool === tool)
      if (routes.some(route => route.tool === tool)) return null
      if (own(tool) && !entry?.loggedIn) return 'signed-out-in-rooms'
      if (!entry?.installed) return 'not-installed'
      if ((entry.accounts ?? [entry]).every(({ loggedIn }) => loggedIn === false)) return 'signed-out'
      return runnableLabels(catalog, tool, policy).length ? 'quota' : 'not-allowed'
    }
    return { agents: policy.tools.map(tool => ({ tool, ready: !reasonOf(tool), reason: reasonOf(tool) })), participants: chooseParticipants(routes) }
  }
  const connected = () => Boolean(services.previews?.productAddress?.('x'))
  const enough = participants => participants.length >= OMAKASE.least

  // What a start, an approval and a further cycle need. Answers who would take part now.
  async function able() {
    if (!connected()) throw await refusal('domain')
    const { participants } = await seats()
    if (!enough(participants)) throw await refusal('agents')
    return participants
  }

  async function begin({ hours, direction, language }, at, stored) {
    const participants = await able()
    let made, conversation
    try {
      language ??= await readUiLanguage()
      made = await services.projects.make(newFolder(), { tools: [...new Set(participants.map(({ tool }) => tool))], language, async begin({ root }) {
        const begun = await call(changeOmakase, './omakase.mjs', await runtimeOf(root), 'start', { hours, direction, language, participants, startedAt: at })
        if (!begun.ok) throw new Error(begun.message)
      } })
      ;({ id: conversation } = await services.rooms.newConversation(made.project.id))
      await refresh(made.project)
      save(new Map(kept).set(made.project.id, { conversation, consent: null }))
      stored()
    } catch (error) {
      if (made) await takeBack(made)
      const t = translator(await readUiLanguage())
      throw await refusal('failed', t(`The project was not made: ${oneLine(error)}`, `프로젝트를 만들지 못했습니다: ${oneLine(error)}`))
    }
    journal.append('lobby', 'rooms')
    lead(made.project)
    return { room: made.project.id, conversation }
  }
  async function takeBack({ project, undo }) {
    known.delete(project.id)
    const left = error => process.emitWarning(`A project that was not started is not gone: ${error.message}`)
    await services.rooms.close(project.id).catch(left)
    await undo().catch(left)
  }

  // ---- The loop of a project

  const over = work => disposed || work.gone
  const paused = () => Boolean(services.owner?.paused?.())
  const change = async (work, step, input) => call(changeOmakase, './omakase.mjs', work.runtime ??= await runtimeOf(work.project.root), step, input)
  // Reads the record and tells the devices when it or what works has changed.
  async function look(work) {
    const { project } = work, record = await read(project)
    if (!over(work)) await tell(project, record)
    return record
  }
  // After a Stop by a command of the project, or one that met a proposal just as it began, what works is cut too.
  const lookNow = work => look(work).then(record => over(work) || record?.state !== 'resting' ? undefined : cut(work))
    .catch(error => process.emitWarning(`An omakase project is not shown: ${oneLine(error)}`))

  // ---- What the devices see

  // The record for a device, an OmakaseRecord. Sessions wrote its texts, so one that holds a secret value is not shown.
  async function shown({ id, root }, record) {
    const t = await wordsOf(record), guard = await agentGuard([root], env)
    const address = record.end?.deployed ? (await services.live?.state(id).catch(() => null))?.addresses?.[0] : null
    function safe(value) {
      if (Array.isArray(value)) return value.map(safe)
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safe(item)]))
      if (typeof value !== 'string') return value
      try { guardText(value, guard) } catch { return t('(This text held a secret value and is not shown.)', '(비밀 값이 들어 있어 표시하지 않습니다.)') }
      return value
    }
    return { ...safe(viewOf(record, clock(), t, address ?? null)), conversation: kept.get(id)?.conversation ?? null }
  }
  // One telling at a time for each project: a record that was read earlier never follows a newer one.
  function tell(project, record) {
    const done = (telling.get(project.id) ?? Promise.resolve()).then(() => tellNow(project, record))
    telling.set(project.id, done.catch(() => {}))
    return done
  }
  async function tellNow(project, record) {
    const { id } = project, last = told.get(id)
    if (!kept.has(id) || last?.changedAt > record?.changedAt) return
    const state = JSON.stringify([record?.state, record?.changedAt, known.get(id)]), room = JSON.stringify([state, Boolean(works.get(id)?.session)])
    if (room === last?.room) return
    let messages = last?.messages ?? new Set()
    if (record && state !== last?.record) {
      const view = await shown(project, record)
      journal.append(`room:${id}`, 'omakase', { ...view, messages: view.messages.map(({ text, ...message }) => messages.has(message.id) ? message : { ...message, text }) })
      messages = new Set(view.messages.map(({ id }) => id))
    }
    // The name first: the flag tells the devices of the room too.
    await services.rooms.omakaseChanged(id, kept.get(id).conversation)
    await ask(id, ASKS.includes(record?.state))
    told.set(id, { changedAt: record?.changedAt, record: state, room, messages })
  }
  // The room needs the owner's answer while a proposal waits (WEB-73) and from the request at the end on (WEB-70).
  async function ask(id, on) {
    if (asking.has(id) === on) return
    await services.rooms.flag(id, 'omakase', on, kept.get(id).conversation)
    asking[on ? 'add' : 'delete'](id)
  }
  // The one notice and notification of a proposal, also over a restart. A new version of it has none.
  async function notifyProposal(project, record) {
    const { id } = project, { cycle, discussion } = record.proposals.at(-1), { conversation, proposed } = kept.get(id), key = `${cycle}/${discussion}`
    if (!services.notices || proposed === key) return
    const t = await wordsOf(record), { proposals } = await shown(project, record), { name } = proposals.at(-1).plan
    const trial = proposals.at(-1).questions.length > 0
    await services.notices.yammy(id, { run: `${record.id}/proposal/${key}`, conversation, asks: true, alert: 'proposal', ...(isOmakaseLanguage(record.language) && { language: record.language }),
      ...(!settledName(record) && { name: t('Choosing a name', '이름을 정하는 중') }),
      text: trial ? t(`Yammy Omakase proposes "${name}". Only the core was tried before approval.`, `오마카세가 "${name}"을(를) 제안했습니다. 승인 전에는 핵심만 시험했습니다.`)
        : t(`Yammy Omakase proposes "${name}". Nothing is built before you approve it.`, `오마카세가 "${name}"을(를) 제안했습니다. 승인하기 전에는 아무것도 만들지 않습니다.`) })
    keep(id, { proposed: key })
  }
  // The one notice and notification of a request at the end, also over a restart.
  async function notify({ project }, record) {
    const { id } = project, { cycle } = record, { conversation, asked } = kept.get(id)
    if (!services.notices || asked === cycle) return
    const t = await wordsOf(record), { ask, product } = await shown(project, record), name = product.name || t('The omakase project', '오마카세 프로젝트')
    const why = {
      trials: () => trialsEnded(t),
      period: () => t('Its period is over.', '기간이 끝났습니다.'), error: () => t('It stopped by an error.', '오류로 멈췄습니다.'),
      foundation: () => t('No way was found for its foundation.', '기초를 만들 방법을 찾지 못했습니다.'), 'left-in-row': () => t('Three features in a row were left out.', '기능 셋이 잇달아 제외됐습니다.'),
      'nothing-landed': () => t('No feature landed.', '완성된 기능이 없습니다.'), 'no-idea': () => t('The discussion left no idea.', '토론에서 남은 아이디어가 없습니다.'),
      blocked: () => t('The review still found what blocks a deployment.', '검토에서 배포를 막는 문제가 남았습니다.'), publish: () => t('Its publishing failed three times.', '배포가 세 번 실패했습니다.'),
    }[ask.reason] ?? (() => '')
    const text = ask.deployed ? t(`${name} is published. ${ask.address ?? ''}`, `${name}을(를) 배포했습니다. ${ask.address ?? ''}`) : t(`${name} ended without a deployment. ${why()}`, `${name}이(가) 배포 없이 끝났습니다. ${why()}`)
    await services.notices.yammy(id, { run: `${record.id}/${cycle}`, conversation, text: text.trim(), asks: true, ...(isOmakaseLanguage(record.language) && { language: record.language }) })
    keep(id, { asked: cycle })
  }

  // What the participants wrote goes into the first conversation, each turn once. One that is refused now is tried again with
  // the next step, and never holds the work.
  async function writeDown({ project: { id }, written }, record) {
    const language = await omakaseLanguage(record), provider = record.participants.find(participant => participant.id === record.orchestrator).tool
    for (const { key, ...turn } of turnsOf(record, clock(), translator(language))) {
      if (written.has(key)) continue
      if (!await services.rooms.write(id, kept.get(id).conversation, { ...turn, provider, language, message: turnId(record, key) })) return
      written.add(key)
    }
  }

  // ---- The one publishing

  const keep = (id, fields) => save(new Map(kept).set(id, { ...kept.get(id), ...fields }))
  // Once the consent is used up on the server, and never before that, the record hears of the publishing.
  async function published(work, { cycle, commit }) {
    const { id } = work.project
    if (kept.get(id)?.consent) keep(id, { consent: null, reviewed: null, published: { cycle, commit } })
    await change(work, 'publish', { ok: true, commit })
  }
  // Whether the reviewed commit is still the tip of the release branch.
  const unmoved = async (id, cycle) => {
    const { reviewed } = kept.get(id)
    return reviewed?.cycle === cycle && (await services.live.release(id)).commit === reviewed.commit
  }
  // The review looks again at what the release branch is now.
  async function moved(work) {
    keep(work.project.id, { reviewed: null })
    await change(work, 'moved')
  }
  // Whether a release proposal may begin. Otherwise the record has changed: a publishing that a restart cut had its end, or
  // the branch is not what was reviewed.
  async function readyToPublish(work, { cycle }) {
    const { id } = work.project
    if (!services.live) return true
    await publishings.get(id)
    const { reviewed, published: done } = kept.get(id)
    const out = done?.cycle === cycle ? done : reviewed?.cycle === cycle && services.live.publishedCommit(id) === reviewed.commit ? reviewed : null
    if (out) await published(work, out)
    // One that works still lands the repair of a failed publishing.
    else if (!services.yammy.now(id) && !await unmoved(id, cycle)) await moved(work)
    else return true
    return false
  }
  // The end of a release proposal that asked for no publishing, or for none that was carried out.
  async function unpublished(work, before) {
    const { id } = work.project, now = await read(work.project)
    // A failed publishing is counted already.
    if (now.state !== 'publishing' || now.publishFailures !== before.publishFailures) return
    if (services.live && !await unmoved(id, now.cycle)) return moved(work)
    const t = await wordsOf(now)
    await change(work, 'publish', { ok: false, reason: work.refusal ?? t('The proposal ended and nothing was published.', '제안이 끝났지만 공개된 것이 없습니다.') })
  }

  // The work has ended: the owner is asked, and only then is the report written. Nothing here waits for it.
  async function handOver(work, record) {
    await notify(work, record)
    // An end that this server did not see come has its facts alone.
    if (work.ends && record.end.reportDue && !over(work)) {
      void report(work.project, record).catch(error => process.emitWarning(`The report of an omakase project was not written: ${oneLine(error)}`))
    }
  }
  async function report(project, { participants }) {
    const { id, root } = project
    if (reports.has(id)) return
    const session = new AbortController(), { signal } = session
    reports.set(id, session)
    try {
      const held = isHeld(await services.rooms.kit(id)), launcher = await launcherFor(participants)
      if (signal.aborted || held || paused() || services.rooms.changesKit(id)) return
      await askNext(root, launcher, signal)
      const record = signal.aborted ? null : await read(project)
      if (record?.end?.report && !signal.aborted) await tell(project, record)
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      if (reports.get(id) === session) reports.delete(id)
    }
  }
  // The owner has answered, or the project leaves: a report that is still being written is not wanted any more.
  function dropReport(id) {
    reports.get(id)?.abort()
    reports.delete(id)
  }

  // One step. Answers how long the next one waits in ms, or END.
  async function step(work) {
    const { id } = work.project, record = await look(work), at = clock(), due = nextOmakase(record, at)
    if (over(work)) return END
    work.ends ||= due.state !== 'asking'
    // Until the owner lets it go on. The period goes on meanwhile, and its end is the end of the work.
    if (due.state === 'resting') return Math.min(Date.parse(record.deadline) - at, OMAKASE_LOOP.heldMs)
    // The owner has the project.
    if (due.step === 'none' && !ASKS.includes(due.state)) return END
    // The period ended since the record was read.
    if (due.state === 'asking' && !record.end) return 1
    // The work has ended, and with it what the press allowed. While a proposal waits nothing is allowed yet, unless its approval
    // is on its way.
    if ((due.state === 'asking' || due.state === 'proposing' && !chains.has(id)) && kept.get(id).consent) keep(id, { consent: null, reviewed: null })
    await writeDown(work, record).catch(error => process.emitWarning(`What the agents of an omakase project wrote is not in its conversation: ${oneLine(error)}`))
    if (due.state === 'proposing') {
      await notifyProposal(work.project, record)
      // An approval by a command of the project is seen at the next look.
      if (due.step === 'none') return OMAKASE_LOOP.heldMs
    }
    if (due.step === 'none') {
      await handOver(work, record)
      return END
    }
    if (due.step === 'wait') return Date.parse(due.until) - at
    if (paused()) return OMAKASE_LOOP.waitMs
    if (isHeld(await services.rooms.kit(id))) return OMAKASE_LOOP.heldMs
    if (over(work)) return END
    const name = proposalDue(record, at), reviews = due.step === 'final-review' && services.live
    // Before the review, by the server itself: what a session records of its review is compared with it.
    const tip = reviews ? (await services.live.release(id)).commit : null
    if (reviews && kept.get(id)?.reviewed) keep(id, { reviewed: null })
    const wait = name ? await build(work, record, name) : due.step === 'look' ? await see(work, record, due) : await talk(work, record)
    if (wait !== undefined) return wait
    const now = await look(work)
    if (tip && !over(work) && now.state === 'publishing' && reviewsOf(now, 'final').every(({ commit }) => commit === tip)) keep(id, { reviewed: { cycle: now.cycle, commit: tip } })
    if (!over(work) && now.changedAt === record.changedAt && now.state === record.state) throw new Error(`The step ${due.step} changed nothing.`)
    return 0
  }

  // What a session of the core runs through, with the sign-ins of those who take part. null: the server's own account.
  async function launcherFor(participants) {
    const launcher = projectLauncher({ users: await access(), env: { ...env, ...underBothNames({ [ENV.mark]: '1' }) }, shared: deps.sharedSignIns })
    for (const tool of launcher ? new Set(participants.filter(({ out }) => !out).map(({ tool }) => tool)) : []) await launcher.ensure(tool)
    return launcher
  }
  const askNext = (root, launcher, signal) => (deps.askOmakase ?? askCore)({ root, args: ['vibe', 'omakase', 'next', '--target', root, '--json'], launcher, env, signal })
  // The core carries out the step: one round of the discussion, the plan, the words of a look or a review.
  async function talk(work, { participants }) {
    const { root } = work.project, launcher = await launcherFor(participants)
    return carry(work, async signal => {
      const { ok, message } = await askNext(root, launcher, signal)
      if (!ok) throw new Error(message)
    })
  }
  // The look at the product begins: the server runs it and takes the pictures. Without them the look goes on from the code.
  const see = (work, record, { id: look }) => carry(work, async signal => {
    const { project } = work, runtime = work.runtime ??= await runtimeOf(project.root)
    const { pictures, missed, browserless, tried } = await looks.take(project, { look, runtime, signal, questions: record.plan.questions })
    if (signal.aborted) return
    if (browserless && !kept.get(project.id).browserless) {
      keep(project.id, { browserless: true })
      const t = await wordsOf(record)
      await services.rooms.tell(project.id, t('This server has no browser for pictures of the product, so the agents judge it from its code. gusta vps doctor names what to install.',
        '이 서버에는 제품 화면을 찍을 브라우저가 없어 에이전트가 코드만 보고 판단합니다. 설치할 것은 gusta vps doctor가 알려 줍니다.'), kept.get(project.id).conversation)
    }
    const { ok, message } = await change(work, 'look', { id: look, pictures, missed, tried })
    // The last part of the period can have begun meanwhile, in which no look begins.
    if (!ok && nextOmakase(await read(project), clock()).step === 'look') throw new Error(message)
  }, 0)
  // Runs a step that a Stop, by the owner or by a command of the project, aborts. `done`: what the step then answers.
  async function carry(work, run, done) {
    const { id } = work.project
    if (over(work)) return END
    // In one step with the mark that `writes` reads, as in web-yammy.mjs.
    if (paused() || services.rooms.changesKit(id)) return OMAKASE_LOOP.waitMs
    const { signal } = work.session = new AbortController()
    const watch = setInterval(() => lookNow(work), OMAKASE_LOOP.lookMs)
    watch.unref?.()
    lookNow(work)
    try {
      await run(signal)
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      clearInterval(watch)
      work.session = null
      services.kit?.workEnded?.(id)
    }
    // After a Stop the record says that the work rests, or that it goes on already.
    return signal.aborted ? over(work) ? END : 0 : done
  }

  // One proposal carries out the step.
  async function build(work, record, name) {
    const provider = record.participants.find(({ id }) => id === record.orchestrator).tool
    let run
    work.refusal = null
    if (name === 'release' && !await readyToPublish(work, record)) return undefined
    // The language can have changed while an earlier publishing ended.
    const language = await languageOf(await recordIn(work.project.root))
    try {
      work.building = services.yammy.propose(work.project, { omakase: name, ...headOf(record, name, translator(language)), provider, language, changed: () => lookNow(work) })
      run = await Promise.race([work.over, work.building])
    } catch (error) {
      if (error.data?.reason === 'held') return OMAKASE_LOOP.heldMs
      // The proposal that a restart left has ended since the record was read.
      if (error.data?.reason === 'not-due') return undefined
      if (error.data?.reason !== 'quota') throw error
      await change(work, 'wait', { until: await call(limitsEnd, './omakase.mjs', work.runtime ??= await runtimeOf(work.project.root), clock()) })
      return undefined
    } finally { work.building = null }
    // It can be over while what it asked for is still being built.
    if (name === 'release') await Promise.race([work.over, publishings.get(work.project.id)])
    if (over(work) || !run) return END
    // The loop of the proposal gave up.
    if (run.state === 'working') throw new Error('The proposal does not go on.')
    // By the owner's word: the work rests until the owner lets it go on. After a Stop of the whole that can be so already.
    if (run.state === 'taken' || run.reason === 'owner') {
      if (work.cut !== run.conversation) await change(work, 'stop')
      return 0
    }
    if (name === 'release' && run.state === 'complete') await unpublished(work, record)
    return undefined
  }

  // The owner's word came: the loop goes on at once, also where it was about to sleep.
  function stir(project) {
    const work = works.get(project.id)
    if (!work) return lead(project)
    work.stirred = true
    work.wake?.()
  }
  function sleep(work, ms) {
    return new Promise(resolve => {
      if (work.stirred) return resolve()
      const timer = setTimeout(done, Math.min(TIMER_MS, Math.max(0, ms)))
      timer.unref?.()
      function done() {
        clearTimeout(timer)
        work.wake = null
        resolve()
      }
      work.wake = done
    })
  }
  async function loop(work) {
    let failures = 0
    while (!over(work)) {
      let wait
      work.stirred = false
      try {
        wait = await step(work)
        failures = 0
      } catch (error) {
        if (over(work)) return
        process.emitWarning(`A step of an omakase project failed: ${oneLine(error)}`)
        if (++failures >= OMAKASE_LOOP.tries) {
          await change(work, 'error', { detail: oneLine(error) })
          const record = await look(work)
          if (record?.state === 'asking' && !over(work)) await handOver(work, record)
          // A proposal still waits for its owner, whatever the answer to a message met.
          if (record?.state !== 'proposing') return
        }
        wait = OMAKASE_LOOP.waitMs * failures
      }
      if (wait === END) return
      if (wait && !over(work)) await sleep(work, wait)
    }
  }
  // Leads the project until the owner is asked or has it. One loop for each project, and none where no proposal is served.
  function lead(project) {
    if (disposed || works.has(project.id) || !services.yammy) return
    const work = { project, runtime: null, session: null, building: null, cut: null, written: new Set(), refusal: null, ends: false, gone: false, wake: null, stirred: false }
    work.over = new Promise(resolve => { work.end = resolve })
    works.set(project.id, work)
    work.done = loop(work).catch(error => process.emitWarning(`An omakase project does not go on: ${oneLine(error)}`))
      .finally(() => { if (works.get(project.id) === work) works.delete(project.id) })
  }
  // Ends the loop. The sessions of the core are killed, and a proposal is left to its own loop.
  async function end(work) {
    work.gone = true
    work.session?.abort()
    work.end(null)
    work.wake?.()
    await within(work.done)
  }
  async function within(done) {
    let timer
    await Promise.race([done, new Promise(resolve => { timer = setTimeout(resolve, OMAKASE_LOOP.stopMs) })])
    clearTimeout(timer)
  }

  // ---- The deletion of a project that was put away (ARCH-74)

  // What the server sees of the project while it is listed: its folder, the key of its conversations and a DATA_DIR that
  // the owner saved for the product. A relative one goes with the folder, and an absolute one stays wherever it lies.
  // The removal of the product takes the saved values with it, so a secret folder is kept here too.
  async function erasureOf({ id, root }, record, name) {
    const { dev, ino } = await fs.promises.lstat(root, { bigint: true })
    const chosen = services.live?.chosenData(id)
    return { root, parent: await fs.promises.realpath(context.root), dev: String(dev), ino: String(ino), name, key: await projectKey(root),
      language: await languageOf(record), ...(chosen && { data: chosen.path, ...(!chosen.open && { secret: true }) }) }
  }
  // Calls the eraser of the core as the project user. One call does not always end a folder of several GB, so it is called
  // again while a call leaves less than the one before.
  async function eraseFolder({ root, parent, dev, ino, data }) {
    const erase = deps.eraseOmakase ?? ((...args) => call(eraseOmakase, './omakase-erase.mjs', ...args))
    let before = Infinity, cut = false
    for (;;) {
      let answer
      try { answer = await erase(root, { expected: { parent, dev, ino }, ...(data && { keep: data }) }) }
      catch (error) {
        // A call that ran out of time counts as progress once.
        if (cut || disposed) return { ok: false, code: 'failed', reason: oneLine(error), left: [] }
        cut = true
        continue
      }
      if (disposed || !answer.ok || !answer.left.length || answer.left.length >= before) return answer
      before = answer.left.length
    }
  }
  // Whether the folder of the project is still at its path, with nothing in it.
  async function isHollow({ root, dev, ino }) {
    try {
      const info = await fs.promises.lstat(root, { bigint: true })
      return info.isDirectory() && String(info.dev) === dev && String(info.ino) === ino && !(await fs.promises.readdir(root)).length
    } catch { return false }
  }
  // The folder with all that the project user holds, then what the server keeps itself: the emptied folder, its copy of the
  // room's conversations and the pictures. Answers what stays, as [{ path, code, reason }]. A refusal deletes nothing.
  async function deletion(id, entry) {
    const answer = await eraseFolder(entry)
    if (disposed) return []
    // The eraser can have ended before the server came this far: it then finds no record in the emptied folder, or in one
    // that a DATA_DIR of the owner holds there.
    const hollow = await isHollow(entry), held = Boolean(entry.data) && !path.relative(entry.root, entry.data).startsWith('..')
    if (!answer.ok && answer.code !== 'gone' && !(answer.code === 'no-record' && (hollow || held))) return [{ path: entry.root, code: answer.code, reason: answer.reason }]
    const left = [...answer.left ?? []]
    const attempt = (target, work) => work().catch(error => { left.push({ path: target, code: error.code ?? 'error', reason: error.message }) })
    // Only the server's user may remove an entry of the root folder.
    if (hollow) await attempt(entry.root, () => fs.promises.rmdir(entry.root))
    const conversations = conversationFolder()
    await attempt(path.join(conversations, entry.key), () => removeConversations(entry.key, conversations))
    services.conversations.erase(`room:${id}`)
    await attempt(path.join(webStateDir(env), 'omakase-looks', id), () => looks.forget(id))
    return left
  }
  // The one notice of what stays. The project is in no list, so it goes to the lobby without a conversation or link (WEB-4).
  function tellLeft({ name, root, language, data, secret }, left) {
    const t = translator(language)
    const why = ({ code, reason }) => ({
      product: () => t(`The published product was not stopped or removed whole, so nothing was deleted: ${reason}`, `배포한 제품을 모두 멈추거나 지우지 못해 아무것도 지우지 않았습니다: ${reason}`),
      data: () => t('You chose this DATA_DIR for the product, so it stays.', '제품의 DATA_DIR로 직접 지정한 곳이라 남겨 둡니다.'),
      'secret-data': () => t('The folder that your secret DATA_DIR names stays.', '비밀 값으로 저장한 DATA_DIR이 가리키는 폴더는 남겨 둡니다.'),
      failed: () => t(`The deletion did not end: ${reason}`, `삭제를 끝내지 못했습니다: ${reason}`),
      link: () => t('The folder is a link now, so nothing was deleted.', '폴더가 링크로 바뀌어 아무것도 지우지 않았습니다.'),
      parent: () => t('The folder does not lie where it was made, so nothing was deleted.', '폴더가 만든 자리에 있지 않아 아무것도 지우지 않았습니다.'),
      changed: () => t('Another folder is at this path now, so nothing was deleted.', '이 경로에 다른 폴더가 있어 아무것도 지우지 않았습니다.'),
      'no-record': () => t('The folder holds no omakase record, so nothing was deleted.', '폴더에 오마카세 기록이 없어 아무것도 지우지 않았습니다.'),
      damaged: () => t('The omakase record cannot be read, so nothing was deleted.', '오마카세 기록을 읽지 못해 아무것도 지우지 않았습니다.'),
      state: () => t('The record does not say that the project is put away, so nothing was deleted.', '기록에 접은 프로젝트로 남아 있지 않아 아무것도 지우지 않았습니다.'),
      EACCES: () => t('There is no right to delete it.', '지울 권한이 없습니다.'),
      EPERM: () => t('There is no right to delete it.', '지울 권한이 없습니다.'),
      EBUSY: () => t('It is in use.', '사용 중입니다.'),
    })[code]?.() ?? t(`It could not be deleted (${code}).`, `지우지 못했습니다(${code}).`)
    const lines = left.slice(0, 5).map(item => `${item.path}: ${why(item)}`), more = left.length - lines.length
    const summary = [t(`Not all of the put-away project "${name}" (${root}) was deleted.`, `접은 프로젝트 "${name}"(${root})에서 지우지 못한 것이 있습니다.`), ...lines,
      ...(more ? [t(`And ${more} more.`, `그 밖에 ${more}건이 더 있습니다.`)] : [])].join(' ')
    // A path or a reason of the eraser can hold the secret folder.
    const told = (secret ? summary.replaceAll(path.resolve(data), 'DATA_DIR') : summary).replace(/[\p{Cc}\s]+/gu, ' ')
    journal.append('lobby', 'notice', { project: null, kind: 'stopped', summary: told, links: {}, at: new Date(clock()).toISOString() })
  }
  // `product`: why the product was not removed whole. Nothing is deleted then. A server that stops in between keeps the entry.
  async function erase(id, product) {
    const entry = pending.get(id)
    const left = product ? [{ path: entry.root, code: 'product', reason: product }] : await deletion(id, entry)
    if (disposed) return
    if (!product && entry.data) left.push(entry.secret ? { path: 'DATA_DIR', code: 'secret-data' } : { path: entry.data, code: 'data' })
    if (left.length) tellLeft(entry, left)
    dropPending(id)
  }
  // In the background: nothing waits for a deletion, `dispose` neither.
  function erases(id, run) {
    erasing.add(id)
    void run().catch(error => process.emitWarning(`A project that was put away is not deleted yet: ${oneLine(error)}`))
      .finally(() => erasing.delete(id))
  }
  // Goes on with the deletions that an earlier server left. A project that is still listed was not removed: it is the
  // owner's to put away again.
  async function goOnErasing() {
    const listed = new Set((await services.projects.list()).map(project => project.id))
    for (const id of [...pending.keys()]) {
      if (disposed || erasing.has(id)) continue
      if (listed.has(id)) dropPending(id)
      else erases(id, async () => {
        // A product that the last server did not stop or remove is removed first.
        const cleaned = await services.live?.remove(id, { dataGoes: true }).catch(error => ({ ok: false, reason: error.message }))
        await erase(id, cleaned && !cleaned.ok ? oneLine(new Error(cleaned.reason)) : null)
      })
    }
  }

  // ---- The owner's word

  // An omakase project of this server.
  async function projectOf(id) {
    const project = kept.has(id) ? await services.projects.find(id) : null
    if (project?.id !== id) throw await missing()
    return project
  }
  const missing = async () => Object.assign(new Error(translator(await readUiLanguage())('There is no such omakase project.', '이런 오마카세 프로젝트가 없습니다.')), { statusCode: 404 })
  // What the owner writes goes to the sessions of other providers, as a message does.
  async function readable(root, text) {
    // The display language is read for a refusal alone.
    const no = async (english, korean) => refusal('value', translator(await readUiLanguage())(english, korean))
    if ([...text].length > CONTRACT.omakaseTextLength) throw await no(`Advice can contain up to ${CONTRACT.omakaseTextLength} characters.`, `조언은 ${CONTRACT.omakaseTextLength}자까지 쓸 수 있습니다.`)
    const guard = await agentGuard([root], env)
    try { guardText(text, guard) } catch { throw await no('The text holds a secret value, so it was not taken.', '비밀 값이 들어 있어 받지 않았습니다.') }
  }
  const changeOf = (project, step, input) => change(works.get(project.id) ?? { project }, step, input)
  // The record after an answer. An answer that the state left nothing to do for has changed nothing, and the record says so.
  async function answered(project) {
    const record = await read(project)
    await tell(project, record)
    return shown(project, record)
  }
  // Something of an external session goes into the room (WEB-33).
  const markFor = (id, external) => external ? services.rooms.markExternal(id, kept.get(id).conversation) : undefined

  // Ends what works for the project: the session of the core, or the proposal with its turn and its work runs. A publishing
  // that runs is no part of either and is finished first.
  async function cut(work) {
    const { id } = work.project
    work.session?.abort()
    work.wake?.()
    const conversation = services.yammy.now(id)?.conversation
    if (!conversation) return
    work.cut = conversation
    await services.yammy.stop(id, conversation)
  }
  async function halt(project) {
    const work = works.get(project.id), { ok } = await changeOf(project, 'stop')
    if (ok && work) await cut(work)
    return work
  }

  // The press on the newest version, which covers the one publishing of its cycle (WEB-48). The consent is stored first: the work
  // that the record allows never runs without it.
  async function approveNow(project, version, at) {
    const { id } = project, t = translator(await readUiLanguage()), before = await read(project)
    const not = why => refusal('failed', t(`The proposal was not approved: ${why}`, `제안을 승인하지 못했습니다: ${why}`))
    const changed = async () => {
      const record = await read(project), { version: newest } = record.proposals.at(-1)
      return refusal('changed', version !== newest ? t(`The proposal has changed. Read version ${newest} before you approve it.`, `제안이 바뀌었습니다. 버전 ${newest}을(를) 읽은 뒤 승인하세요.`)
        : t('Your message about the proposal has no answer yet. Approve it once the answer is there.', '제안에 남긴 말에 아직 답이 없습니다. 답을 받은 뒤 승인하세요.'), { record: await shown(project, record) })
    }
    if (before?.state !== 'proposing') throw await not(t('no proposal waits for an answer now.', '지금은 답을 기다리는 제안이 없습니다.'))
    if (version !== before.proposals.at(-1).version || viewOf(before, clock(), t).answering) throw await changed()
    await able()
    keep(id, { consent: { cycle: before.cycle, at }, reviewed: null })
    const approved = await changeOf(project, 'approve', { version }).catch(error => ({ ok: false, message: oneLine(error) }))
    if (!approved.ok) {
      keep(id, { consent: null })
      throw await (['changed', 'unanswered'].includes(approved.reason) ? changed() : not(approved.message))
    }
    stir(project)
    return answered(project)
  }
  async function anotherNow(project, text) {
    // An answer that is being written is not wanted any more.
    const session = works.get(project.id)?.session, { ok, message } = await changeOf(project, 'another', { text })
    if (!ok) throw await refusal('failed', message)
    session?.abort()
    stir(project)
    return answered(project)
  }

  // A new cycle up to its own proposal. Nothing is published before that one is approved.
  async function goFurther(project, { hours, text, language }) {
    const { id } = project, t = translator(await readUiLanguage())
    await able()
    const not = why => refusal('failed', t(`The work was not given more: ${why}`, `더 맡기지 못했습니다: ${why}`))
    const unasked = () => not(t('the owner is not asked now.', '지금은 답을 기다리는 상태가 아닙니다.'))
    // The loop of a project whose work goes on does not end, so it is not waited for.
    const now = await read(project)
    if (!now || nextOmakase(now, clock()).state !== 'asking') throw await unasked()
    // It is still telling the owner of the request.
    await works.get(id)?.done
    const before = await read(project)
    if (before?.state !== 'asking') throw await unasked()
    language ??= await omakaseLanguage(before)
    keep(id, { consent: null, reviewed: null })
    const begun = await changeOf(project, 'more', { hours, text, language }).catch(error => ({ ok: false, message: oneLine(error) }))
    if (!begun.ok) throw await not(begun.message)
    dropReport(id)
    await services.rooms.write(id, kept.get(id).conversation, { message: randomUUID(), messages: [text], author: OWNER, provider: seatOf(begun.record).tool,
      answer: translator(begun.record.language)('The work goes on with this. The orchestrator proposes up to five further features, and nothing is built before you approve them.', '이 내용으로 이어 갑니다. 오케스트레이터가 기능을 다섯 개까지 더 제안하고, 승인하기 전에는 아무것도 만들지 않습니다.') })
      .catch(error => process.emitWarning(`The owner's text is not in the conversation: ${oneLine(error)}`))
    const answer = await answered(project)
    lead(project)
    return answer
  }
  const seatOf = record => record.participants.find(({ id }) => id === record.orchestrator)
  // Runs `work` after what came before it with this key, also when that failed. The answers to one project are handled one
  // after the other, and so are the starts: two folders are never registered at the same moment.
  function begins(key, work) {
    const done = (chains.get(key) ?? Promise.resolve()).then(work), ended = done.then(() => {}, () => {})
    chains.set(key, ended)
    void ended.then(() => { if (chains.get(key) === ended) chains.delete(key) })
    return done
  }
  // One start for each `press`, whose requests share what it answers. A failed one is forgotten.
  function startOnce(press, make) {
    for (const [key, { until }] of presses) if (until <= clock()) presses.delete(key)
    if (presses.has(press)) return presses.get(press).done
    const start = Symbol(), stored = () => making.delete(start)
    making.add(start)
    const done = begins(STARTS, () => make(stored)).finally(stored)
    if (press !== undefined) {
      const held = { done, until: Infinity }
      presses.set(press, held)
      done.then(() => { held.until = clock() + PRESS_MS }, () => presses.delete(press))
    }
    return done
  }

  const service = {
    // What the start sheet shows, see `GET /api/omakase` in web-contract.mjs.
    async sheet() {
      const [count, { agents, participants }] = await Promise.all([atWork(), seats()])
      return { agents, refusal: !connected() ? 'domain' : !enough(participants) ? 'agents' : null, hours: CONTRACT.omakaseHours, atWork: count }
    },
    // The owner's press on a trusted device. Answers { room, conversation }. `external`: any other caller, who is refused.
    async start({ hours, direction = '', language, press } = {}, { external = false } = {}) {
      const at = new Date(clock()).toISOString()
      if (external) throw await refusal('trusted')
      const text = typeof direction === 'string' ? direction.trim() : null
      if (!CONTRACT.omakaseHours.includes(hours) || text === null || [...text].length > CONTRACT.omakaseTextLength) throw await refusal('value')
      if (language !== undefined && !isOmakaseLanguage(language)) throw await refuseLanguage()
      if (press !== undefined && !(typeof press === 'string' && press && [...press].length <= 64)) {
        throw await refusal('value', translator(await readUiLanguage())('The press is a text of 1 to 64 characters.', '누름 값은 1자에서 64자까지의 글이어야 합니다.'))
      }
      return startOnce(press, stored => begin({ hours, direction: text || null, language }, at, stored))
    },
    // The record of a room for the stage, the card and the decisions, an OmakaseRecord. After a take-over too, and of a
    // project that a command made one.
    async record(id) {
      if (kept.has(id)) return answered(await projectOf(id))
      const project = await services.projects.find(id), record = project?.id === id ? await recordIn(project.root) : null
      if (!record) throw await missing()
      return shown(project, record)
    },
    trialRoute: trials.route,
    async openTrial(id, { version } = {}, { external = false } = {}) {
      if (external) throw await refusal('trusted', translator(await readUiLanguage())('Only a trusted device can open the tried core.', '신뢰하는 기기에서만 시험한 핵심을 열 수 있습니다.'))
      // Serialize opens with each other while leaving the owner free to answer during startup.
      return begins(`trial:${id}`, async () => {
        const project = await projectOf(id)
        const result = await trials.open(project, await read(project), version).catch(() => ({ reason: 'failed' }))
        if (!result.reason) return result
        const t = translator(await readUiLanguage())
        const words = {
          'old-version': t('This proposal is no longer current.', '최신 제안이 아닙니다.'),
          'no-core': t('There is no core to open.', '열 수 있는 핵심이 없습니다.'),
          moved: t('The trial branch has changed.', '시험한 브랜치가 바뀌었습니다.'),
          'not-ready': t('The tried core is not ready.', '시험한 핵심이 아직 준비되지 않았습니다.'),
          failed: t('The tried core could not be opened.', '시험한 핵심을 열 수 없습니다.'),
        }
        throw Object.assign(new Error(words[result.reason]), { statusCode: CONTRACT.omakaseTrialRefusals[result.reason], data: result })
      })
    },
    // A picture of a look, by the id of the look and its place there (CONTRACT.routes.omakasePicture).
    async picture(id, look, number) {
      await projectOf(id)
      const body = await looks.picture(id, look, number)
      if (!body) throw Object.assign(new Error(translator(await readUiLanguage())('There is no such picture.', '이런 그림이 없습니다.')), { statusCode: 404 })
      return { type: 'image/png', body }
    },
    // Whether the end of the project is still to come. Until then what the owner writes goes to the orchestrator, and the owner
    // is told of nothing but the proposal (WEB-68). Not as `atWork` counts: this holds while a proposal waits too.
    works(id) {
      const room = this.now(id)
      return Boolean(room) && beforeEnd(room.state)
    },
    // A message of the owner before the end. While a proposal waits it is part of the talk about it, which the orchestrator
    // answers in the record (WEB-73): { talk: true }. Otherwise it is advice (WEB-70): the orchestrator reads it before its next
    // message, and it starts and stops nothing. Answers { provider, rests, language }, all as they were when the advice was
    // kept, or null once the owner was asked at the end or has the project.
    async advise(id, text) {
      const project = await projectOf(id), before = await read(project)
      if (!isOmakase(before) || !beforeEnd(before.state)) return null
      await readable(project.root, text)
      if (before.state === 'proposing') {
        const { ok, reason, message } = await changeOf(project, 'talk', { text })
        // The owner answered the proposal on another device meanwhile.
        if (reason === 'state') return this.advise(id, text)
        if (!ok) throw await refusal('failed', message)
        stir(project)
        await answered(project)
        return { talk: true }
      }
      const { ok, message, record } = await changeOf(project, 'advice', { text })
      if (!ok) throw await refusal('failed', message)
      await answered(project)
      return { provider: seatOf(record).tool, rests: record.state === 'resting', language: await languageOf(record) }
    },
    // What works ends, and the work rests until `goOn` or `take`.
    async stop(id, { external = false } = {}) {
      const project = await projectOf(id)
      await markFor(id, external)
      await halt(project)
      return answered(project)
    },
    // The step that was cut starts again with fresh sessions.
    async goOn(id, { external = false } = {}) {
      const project = await projectOf(id)
      await markFor(id, external)
      await changeOf(project, 'go-on')
      const answer = await answered(project)
      stir(project)
      return answer
    },
    // The owner's press on the proposal that waits (WEB-73). `version`: the one that the device shows.
    async approve(id, { version } = {}, { external = false } = {}) {
      const at = new Date(clock()).toISOString()
      if (external) throw await refusal('trusted')
      if (!Number.isInteger(version)) throw await refusal('value', translator(await readUiLanguage())('Name the version of the proposal.', '승인할 제안의 버전이 필요합니다.'))
      return begins(id, async () => approveNow(await projectOf(id), version, at))
    },
    // The idea is turned down, with or without a direction for the next one.
    async another(id, { text = '' } = {}, { external = false } = {}) {
      if (external) throw await refusal('trusted')
      if (typeof text !== 'string') throw await refusal('value', translator(await readUiLanguage())('The direction is a text.', '방향은 글이어야 합니다.'))
      return begins(id, async () => {
        const project = await projectOf(id), said = text.trim()
        await readable(project.root, said)
        return anotherNow(project, said || null)
      })
    },
    // The room is an ordinary one from here on. A turn that works ends by itself, and what has not landed stays on its branches.
    async take(id, { external = false } = {}) {
      return begins(id, async () => {
        const project = await projectOf(id)
        await markFor(id, external)
        await changeOf(project, 'take')
        dropReport(id)
        keep(id, { consent: null, reviewed: null })
        if (works.has(id)) await end(works.get(id))
        await services.rooms.takeTabs(id)
        return answered(project)
      })
    },
    async more(id, { hours, text, language } = {}, { external = false } = {}) {
      if (external) throw await refusal('trusted')
      if (language !== undefined && !isOmakaseLanguage(language)) throw await refuseLanguage()
      return begins(id, async () => {
        const project = await projectOf(id), said = typeof text === 'string' ? text.trim() : ''
        if (!CONTRACT.omakaseHours.includes(hours) || !said) throw await refusal('value')
        await readable(project.root, said)
        return goFurther(project, { hours, text: said, language })
      })
    },
    // The language of what is written from now on (WEB-68), also while the work rests. Work without a recorded one,
    // or that has ended, stays as it is. Answers { changed }.
    async language(id, { language } = {}, { external = false } = {}) {
      if (external) throw await refusal('trusted', translator(await readUiLanguage())('Only a trusted device sets the language of Yammy Omakase.', '오마카세의 언어는 신뢰하는 기기에서만 바꿀 수 있습니다.'))
      if (!isOmakaseLanguage(language)) throw await refuseLanguage()
      const { ok, reason, message, changed } = await changeOf(await projectOf(id), 'language', { language })
      if (!ok && !['state', 'no-record'].includes(reason)) throw await refusal('failed', message)
      return { changed: ok && changed }
    },
    // The project leaves the list as any removed one (WEB-7), and all it holds on the machine is then deleted (ARCH-74).
    async away(id, { yes } = {}, { external = false } = {}) {
      if (external) throw await refusal('trusted')
      return begins(id, async () => {
        const project = await projectOf(id), t = translator(await readUiLanguage())
        if (yes !== true) throw await refusal('value', t('Putting the project away needs a yes.', '프로젝트를 치우려면 확인이 필요합니다.'))
        const work = await halt(project)
        // Its work runs end with it.
        await within(work?.building?.catch(() => {}))
        const { ok, message } = await changeOf(project, 'away'), record = await read(project)
        const not = why => refusal('failed', t(`The project was not put away: ${why}`, `프로젝트를 치우지 못했습니다: ${why}`))
        if (!ok && record?.state !== 'away') throw await not(message)
        dropReport(id)
        // An answer about a proposal that waited: the stop above ends nothing there.
        work?.session?.abort()
        keep(id, { consent: null, reviewed: null })
        const answer = await shown(project, record)
        let removed
        // Taken up before the entry is written, so that a start of the server does not take it for one that failed.
        erasing.add(id)
        try {
          const name = answer.product.name || answer.proposals.at(-1)?.plan.name || t('The omakase project', '오마카세 프로젝트')
          savePending(new Map(pending).set(id, await erasureOf(project, record, name)))
          removed = await services.projects.remove(id, { dataGoes: true })
        } catch (error) {
          erasing.delete(id)
          if (pending.has(id)) dropPending(id)
          throw await not(oneLine(error))
        }
        erases(id, async () => {
          // No deletion begins while a proposal, the loop or a turn of the project still runs.
          await Promise.allSettled([work?.building, work?.done, services.rooms.ended?.(id)])
          if (!disposed) await erase(id, removed?.left)
        })
        return answer
      })
    },
    // The settled name of a project, null while it has none and for every other project.
    nameOf: id => known.get(id)?.name ?? null,
    // The omakase project of a room as the devices see it, an OmakaseRoom of web-contract.mjs, or null.
    now(id) {
      const room = kept.has(id) && known.get(id)?.room
      return room ? { ...room, conversation: kept.get(id).conversation } : null
    },
    refresh,
    // The conversations in which the sessions of the project write now, as `writes` of web-yammy.mjs.
    writes: id => works.get(id)?.session ? [kept.get(id).conversation] : [],
    // Whether what happens in the conversation belongs to the work, which tells the owner nothing before its request (WEB-68).
    speaks(id, conversation) {
      return this.works(id) && (conversation === kept.get(id).conversation || services.conversations.marked(`room:${id}`, conversation))
    },
    // What the press of the owner allows for a request of the project to publish `commit` (WEB-48), as `consent` of
    // src/publish-live-requests.mjs. null: it waits for the owner as a card. The project's own loop has to lead it, in the step
    // `publishing`, after the review that the loop started.
    async consent(id, commit) {
      const work = works.get(id), { live } = services
      const covers = () => {
        const { consent, reviewed } = kept.get(id) ?? {}
        return works.get(id) === work && !over(work) && Boolean(consent) && reviewed?.cycle === consent.cycle && live.publishedCommit(id) !== reviewed.commit
      }
      if (!work || !covers()) return null
      const record = await read(work.project), { cycle } = kept.get(id)?.consent ?? {}
      if (record?.state !== 'publishing' || record.cycle !== cycle || !covers()) return null
      const refuse = refusal => ({ refusal: work.refusal = refusal })
      if (commit !== kept.get(id).reviewed.commit) return refuse('The release branch has moved since the review. Nothing is published now: the review looks at the branch again once this proposal is complete, and a new one then asks for the publishing.')
      const needed = live.neededNames(id)
      if (needed.length) return refuse(`The product needs environment values that nobody enters: ${needed.join(', ')}. Change the product until it needs none, land that, and empty the list with: gusta web live values --set '[]'`)
      if (!connected()) return refuse('No preview domain is connected, so the product has no address.')
      return {
        stands: () => covers() && kept.get(id).reviewed.commit === commit,
        follows(result) {
          const done = result.then(async ({ ok, reason }) => {
            // The next server finds the published commit. A removed project has nothing left to note.
            if (disposed || !kept.has(id)) return
            if (ok) await published(work, { cycle, commit })
            else await change(work, 'publish', { ok: false, reason: oneLine(new Error(reason)) })
            await look(work)
            // The owner let the work rest meanwhile, and now it has its end.
            work.wake?.()
          }).catch(error => process.emitWarning(`The end of a publishing is not in the omakase record: ${oneLine(error)}`))
            .finally(() => { if (publishings.get(id) === done) publishings.delete(id) })
          publishings.set(id, done)
        },
      }
    },
    // Goes on with the projects that the last server left.
    async resume() {
      // One that the owner has answered is led no further.
      if (kept.size) for (const project of await services.projects.list()) if (kept.has(project.id) && known.get(project.id)?.room !== null) lead(project)
      // Never before the server answers, which has begun by now.
      if (pending.size) void goOnErasing().catch(error => process.emitWarning(`The deletions that were left do not go on: ${oneLine(error)}`))
    },
    // Its loop ends, before anything else of a removed project does.
    async leave(id) {
      await trials.close(id)
      dropReport(id)
      if (works.has(id)) await end(works.get(id))
    },
    // The project is removed, and with it what the owner allowed.
    forget(id) {
      for (const map of [known, told, telling, asking]) map.delete(id)
      if (!kept.has(id)) return
      const next = new Map(kept)
      next.delete(id)
      save(next)
      // The deletion of a project that was put away removes them itself, and counts a failure.
      if (!erasing.has(id)) void looks.forget(id).catch(error => process.emitWarning(`The pictures of a removed omakase project stay: ${oneLine(error)}`))
    },
    // The starts and answers under way end first: a start leaves a whole project or none. The next server goes on with the work.
    async dispose() {
      disposed = true
      for (const id of [...reports.keys()]) dropReport(id)
      await Promise.all(chains.values())
      await trials.dispose()
      await Promise.all([...works.values()].map(end))
    },
  }
  // The names, before the first device asks for the rooms.
  if (kept.size) for (const project of await services.projects.list()) {
    if (kept.has(project.id)) await refresh(project).catch(error => process.emitWarning(`The record of an omakase project was not read: ${oneLine(error)}`))
  }
  return service
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.omakase, handler: () => service.sheet() },
    // Only the control listener names a device, one that is paired.
    { ...CONTRACT.routes.startOmakase, handler: ({ body, device }) => service.start(body ?? {}, { external: !device }) },
    { ...CONTRACT.routes.roomOmakase, handler: ({ params }) => service.record(params.id) },
    { ...CONTRACT.routes.omakasePicture, handler: ({ params }) => service.picture(params.id, params.look, params.picture) },
    { ...CONTRACT.routes.stopOmakase, handler: ({ params, device }) => service.stop(params.id, { external: !device }) },
    { ...CONTRACT.routes.goOnOmakase, handler: ({ params, device }) => service.goOn(params.id, { external: !device }) },
    { ...CONTRACT.routes.takeOmakase, handler: ({ params, device }) => service.take(params.id, { external: !device }) },
    { ...CONTRACT.routes.openOmakaseTrial, handler: ({ params, body, device }) => service.openTrial(params.id, body ?? {}, { external: !device }) },
    { ...CONTRACT.routes.approveOmakase, handler: ({ params, body, device }) => service.approve(params.id, body ?? {}, { external: !device }) },
    { ...CONTRACT.routes.anotherOmakase, handler: ({ params, body, device }) => service.another(params.id, body ?? {}, { external: !device }) },
    { ...CONTRACT.routes.moreOmakase, handler: ({ params, body, device }) => service.more(params.id, body ?? {}, { external: !device }) },
    { ...CONTRACT.routes.awayOmakase, handler: ({ params, body, device }) => service.away(params.id, body ?? {}, { external: !device }) },
    { ...CONTRACT.routes.languageOmakase, handler: ({ params, body, device }) => service.language(params.id, body ?? {}, { external: !device }) },
  ]
}
