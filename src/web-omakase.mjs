// The omakase projects of the server (ARCH-59, WEB-68). The start of one makes the repository, the project and its room and
// begins the record of the core (src/omakase.mjs), which says everything about the work. The server itself keeps only which
// projects are omakase projects and what the owner's press allowed: a project session must not be able to write that.
// One loop for each project then leads it from step to step. The core carries out what the participants write themselves, and
// src/web-yammy.mjs each proposal. The record says what is due, so a restart goes on from there.
// The owner's press covers one publishing of what was reviewed (WEB-48). `consent` alone says whether a request falls under
// it, from what the server keeps: the record can only narrow it, because the project's sessions can write that file.
import { createHash, randomInt } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { DEFAULT_ACCOUNT, sharedSignIn } from './accounts.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { effortsFromSettings, minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { projectLauncher } from './host-launch.mjs'
import { projectAccess } from './host-users.mjs'
import { changeOmakase, chooseParticipants, IDEAS, isOmakase, limitsEnd, nextOmakase, OBJECTIONS, OMAKASE, omakaseRoutes, readOmakase, reviewsOf, tally } from './omakase.mjs'
import { runnableLabels } from './orchestrator-tool.mjs'
import { limitsRuntime, readLimits } from './provider-limits.mjs'
import { toolLabel } from './providers.mjs'
import { readRanking } from './route-score.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { isHeld, oneLine } from './web-kit.mjs'
import { lobbyDirectory } from './web-lobby.mjs'
import { askCore } from './web-yammy.mjs'
import { proposalDue } from './yammy-run.mjs'

// lookMs: how often the record is read while its sessions write. waitMs: before a restart, and times the failures in a row
// after one. heldMs: while the room is held. tries: failures in a row before the work ends with an error.
export const OMAKASE_LOOP = { lookMs: 5000, waitMs: 5000, heldMs: 30_000, tries: 8, stopMs: 10_000 }
// What a step answers in place of a time: nothing is left to lead.
const END = null
const TIMER_MS = 2 ** 31 - 1

const NAME_LENGTH = 40
const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'
const newFolder = () => `omakase-${Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`

// The name that the plan settled, or null. A session wrote it.
function settledName(record) {
  const name = record?.product?.name
  return typeof name === 'string' && [...name.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, NAME_LENGTH).join('').trim() || null
}

// An OmakaseRoom of web-contract.mjs without its conversation, or null for a project that was taken over or put away.
function roomOf(record, at) {
  if (!isOmakase(record)) return null
  const { state, step, until = null } = nextOmakase(record, at), features = record.features.filter(({ cycle }) => cycle === record.cycle)
  return { step: step === 'wait' ? 'waiting' : step === 'foundation' ? 'foundation' : state, landed: features.filter(feature => feature.state === 'landed').length,
    planned: features.length, deadline: record.deadline, state, named: Boolean(settledName(record)), waitUntil: until }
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

  const rounds = [t('Ideas', '아이디어'), t('Objections', '반론'), t('Vote', '투표')]
  for (let discussion = 1; discussion <= record.discussion; discussion++) for (const [index, what] of rounds.entries()) {
    const round = index + 1, messages = record.messages.filter(message => message.discussion === discussion && message.round === round)
    if (!messages.length || due.step === 'message' && due.discussion === discussion && due.round === round) continue
    const { ideas, winner } = tally(record.messages.filter(message => message.discussion === discussion && message.round <= round), record.orchestrator)
    const chosen = ideas.find(({ id }) => id === winner)
    const standing = list(ideas.map(({ name, purpose, needs, withdrawn, points }) => `${name}: ${withdrawn !== null ? t(`withdrawn. ${withdrawn}`, `철회. ${withdrawn}`)
      : needs?.length ? t(`out, because it needs ${needs.join(', ')}`, `제외. 필요한 것: ${needs.join(', ')}`) : round > OBJECTIONS ? t(`${points} points`, `${points}점`) : purpose}`), '-')
    turns.push({ key: `talk/${discussion}/${round}`, messages: messages.map(({ participant, line, text }) => said(participant, what, `${line}\n\n${text}`)),
      answer: `${round === IDEAS ? t('The ideas:', '나온 아이디어:') : !chosen ? t('No idea is left.', '남은 아이디어가 없습니다.') : round === OBJECTIONS ? t('After the objections:', '반론 뒤:')
        : t(`The choice is "${chosen.name}".`, `고른 아이디어는 "${chosen.name}"입니다.`)}\n\n${standing}` })
  }

  const { plan } = record, reviews = kind => record.reviews.filter(review => review.kind === kind && review.cycle === cycle)
  if (plan && ['plan-review', 'settle-plan'].includes(due.step)) {
    turns.push({ key: `plan/${cycle}`, messages: [said(record.orchestrator, t('Plan', '계획'), `${plan.name}: ${plan.purpose}`)], answer: features(plan) })
  }
  if (plan && record.features.some(feature => feature.cycle === cycle)) {
    const messages = reviews('plan').map(({ participant, findings }) => said(participant, t('Review of the plan', '계획 검토'), found(findings)))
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
  return { foundation: () => ({ title: t('Foundation', '기초'), text: t('The architecture, the checks and the settings of the project.', '프로젝트의 구조, 검사, 설정입니다.') }),
    repair: () => ({ title: t(`Repair ${record.repairs + 1}`, `수리 ${record.repairs + 1}`), text: findings.map(({ text }) => `- ${text}`).join('\n') }),
    release: () => ({ title: t('Deployment', '배포'), text: t('The product is made ready and published.', '제품을 배포할 준비를 하고 공개합니다.') }) }[name]()
}

export async function create(context) {
  const { env, journal, services, deps = {}, clock = Date.now } = context
  const fs = deps.fs ?? nodeFs, file = path.join(webStateDir(env), 'omakase-consents.json')
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  // Project id → { conversation, consent, reviewed, published }. `consent`: { cycle, at } while the owner's press still covers
  // a publishing. `reviewed`: { cycle, commit }, the tip of the release branch at the review that the loop itself started and
  // that found nothing blocking. `published`: the same of the publishing that used the consent up.
  let kept = load()
  // Project id → { name, room } as its record was last read.
  const known = new Map()
  // The start under way.
  let starting = null
  // Project id → the loop that leads it: { project, runtime, session, told, written, refusal, gone, over, wake }. `refusal`: why
  // the last request to publish was refused. `session`: aborts the
  // sessions of the core. `told`: what the devices were told last. `written`: the turns that stand in the first conversation.
  const works = new Map()
  // Project id → the publishing under the consent that runs, until its end is in the record.
  const publishings = new Map()
  let disposed = false

  // A missing or damaged file gives no consent.
  function load() {
    try { return new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      return new Map()
    }
  }
  // A change counts only once it is stored.
  function save(next) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.rmSync(`${file}.tmp`, { force: true })
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(next)) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
    kept = next
  }

  // `work` is an exported function of `module`, which runs as the project user where there is one (ARCH-18).
  async function call(work, module, ...args) {
    const users = await access()
    return users ? users.invoke(module, work.name, ...args) : work(...args)
  }
  const runtimeOf = root => call(limitsRuntime, './provider-limits.mjs', root)
  async function read({ id, root }) {
    const record = await call(readOmakase, './omakase.mjs', await runtimeOf(root))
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
      value: () => t(`The period is ${CONTRACT.omakaseHours.join(', ')} hours, and the direction can contain up to ${CONTRACT.omakaseTextLength} characters.`,
        `기간은 ${CONTRACT.omakaseHours.join(', ')}시간 중 하나이고, 방향은 ${CONTRACT.omakaseTextLength}자까지 쓸 수 있습니다.`),
      trusted: () => t('Only a trusted device starts Yammy Omakase.', '오마카세는 신뢰하는 기기에서만 시작할 수 있습니다.'),
      working: () => t('An omakase project already works on this server.', '이 서버에서 이미 오마카세 프로젝트가 진행 중입니다.'),
      agents: () => t(`Fewer than ${OMAKASE.least} agents can run now.`, `지금 실행할 수 있는 에이전트가 ${OMAKASE.least}명보다 적습니다.`),
      domain: () => t('No preview domain is connected.', '연결된 미리보기 도메인이 없습니다.'),
      failed: () => t(`The project was not made: ${message}`, `프로젝트를 만들지 못했습니다: ${message}`),
    }
    return Object.assign(new Error(words[reason]()), { statusCode: CONTRACT.omakaseRefusals[reason], data: { reason, ...data } })
  }

  // The omakase project at work, from its start until the owner is asked: { name }, null for none. The name is null until
  // it is settled. One whose record cannot be read counts, since two must never work at once.
  async function atWork() {
    if (!kept.size) return null
    for (const project of await services.projects.list()) {
      if (!kept.has(project.id)) continue
      const room = await refresh(project).catch(() => ({}))
      if (room && room.state !== 'asking') return { name: known.get(project.id)?.name ?? null }
    }
    return null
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

  async function begin({ hours, direction }, at) {
    const working = await atWork()
    if (working) throw await refusal('working', null, { working: working.name })
    if (!connected()) throw await refusal('domain')
    const { participants } = await seats()
    if (!enough(participants)) throw await refusal('agents')
    let made, conversation
    try {
      made = await services.projects.make(newFolder(), { tools: [...new Set(participants.map(({ tool }) => tool))], async begin({ root }) {
        const begun = await call(changeOmakase, './omakase.mjs', await runtimeOf(root), 'start', { hours, direction, participants, startedAt: at })
        if (!begun.ok) throw new Error(begun.message)
      } })
      ;({ id: conversation } = await services.rooms.newConversation(made.project.id))
      await refresh(made.project)
      save(new Map(kept).set(made.project.id, { conversation, consent: { cycle: 1, at } }))
    } catch (error) {
      if (made) await takeBack(made)
      throw await refusal('failed', oneLine(error))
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
    if (over(work)) return record
    const told = JSON.stringify([record?.changedAt, known.get(project.id), Boolean(work.session)])
    if (told !== work.told) {
      work.told = told
      await services.rooms.omakaseChanged(project.id, kept.get(project.id).conversation)
    }
    return record
  }
  const lookNow = work => look(work).catch(error => process.emitWarning(`An omakase project is not shown: ${oneLine(error)}`))

  // What the participants wrote goes into the first conversation, each turn once. One that is refused now is tried again with
  // the next step, and never holds the work.
  async function writeDown({ project: { id }, written }, record) {
    const t = translator(await readUiLanguage()), provider = record.participants.find(participant => participant.id === record.orchestrator).tool
    for (const { key, ...turn } of turnsOf(record, clock(), t)) {
      if (written.has(key)) continue
      if (!await services.rooms.write(id, kept.get(id).conversation, { ...turn, provider, message: turnId(record, key) })) return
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
  async function unpublished(work, before, t) {
    const { id } = work.project, now = await read(work.project)
    // A failed publishing is counted already.
    if (now.state !== 'publishing' || now.publishFailures !== before.publishFailures) return
    if (services.live && !await unmoved(id, now.cycle)) return moved(work)
    await change(work, 'publish', { ok: false, reason: work.refusal ?? t('The proposal ended and nothing was published.', '제안이 끝났지만 공개된 것이 없습니다.') })
  }

  // One step. Answers how long the next one waits in ms, or END.
  async function step(work) {
    const { id } = work.project, record = await look(work), at = clock(), due = nextOmakase(record, at)
    // The owner stopped it, was asked or has the project.
    if (over(work) || due.step === 'none' && due.state !== 'asking') return END
    // The work has ended, and with it what the press allowed.
    if (due.state === 'asking' && kept.get(id).consent) keep(id, { consent: null, reviewed: null })
    await writeDown(work, record).catch(error => process.emitWarning(`What the agents of an omakase project wrote is not in its conversation: ${oneLine(error)}`))
    if (due.step === 'none') return END
    if (due.step === 'wait') return Date.parse(due.until) - at
    if (paused()) return OMAKASE_LOOP.waitMs
    if (isHeld(await services.rooms.kit(id))) return OMAKASE_LOOP.heldMs
    if (over(work)) return END
    const name = proposalDue(record, at), reviews = due.step === 'final-review' && services.live
    // Before the review, by the server itself: what a session records of its review is compared with it.
    const tip = reviews ? (await services.live.release(id)).commit : null
    if (reviews && kept.get(id)?.reviewed) keep(id, { reviewed: null })
    const wait = name ? await build(work, record, name) : await talk(work, record)
    if (wait !== undefined) return wait
    const now = await look(work)
    if (tip && !over(work) && now.state === 'publishing' && reviewsOf(now, 'final').every(({ commit }) => commit === tip)) keep(id, { reviewed: { cycle: now.cycle, commit: tip } })
    if (!over(work) && now.changedAt === record.changedAt && now.state === record.state) throw new Error(`The step ${due.step} changed nothing.`)
    return 0
  }

  // The core carries out the step: one round of the discussion, the plan or a review.
  async function talk(work, { participants }) {
    const { id, root } = work.project, launcher = projectLauncher({ users: await access(), env: { ...env, ...underBothNames({ [ENV.mark]: '1' }) }, shared: deps.sharedSignIns })
    for (const tool of launcher ? new Set(participants.filter(({ out }) => !out).map(({ tool }) => tool)) : []) await launcher.ensure(tool)
    if (over(work)) return END
    // In one step with the mark that `writes` reads, as in web-yammy.mjs.
    if (paused() || services.rooms.changesKit(id)) return OMAKASE_LOOP.waitMs
    const { signal } = work.session = new AbortController()
    const watch = setInterval(() => lookNow(work), OMAKASE_LOOP.lookMs)
    watch.unref?.()
    lookNow(work)
    try {
      const { ok, message } = await (deps.askOmakase ?? askCore)({ root, args: ['vibe', 'omakase', 'next', '--target', root, '--json'], launcher, env, signal })
      if (!ok) throw new Error(message)
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      clearInterval(watch)
      work.session = null
      services.kit?.workEnded?.(id)
    }
    return signal.aborted ? END : undefined
  }

  // One proposal carries out the step.
  async function build(work, record, name) {
    const t = translator(await readUiLanguage()), provider = record.participants.find(({ id }) => id === record.orchestrator).tool
    let run
    work.refusal = null
    if (name === 'release' && !await readyToPublish(work, record)) return undefined
    try {
      run = await Promise.race([work.over, services.yammy.propose(work.project, { omakase: name, ...headOf(record, name, t), provider, changed: () => lookNow(work) })])
    } catch (error) {
      if (error.data?.reason === 'held') return OMAKASE_LOOP.heldMs
      // The proposal that a restart left has ended since the record was read.
      if (error.data?.reason === 'not-due') return undefined
      if (error.data?.reason !== 'quota') throw error
      await change(work, 'wait', { until: await call(limitsEnd, './omakase.mjs', work.runtime ??= await runtimeOf(work.project.root), clock()) })
      return undefined
    }
    // It can be over while what it asked for is still being built.
    if (name === 'release') await Promise.race([work.over, publishings.get(work.project.id)])
    if (over(work) || !run) return END
    // The loop of the proposal gave up.
    if (run.state === 'working') throw new Error('The proposal does not go on.')
    // By the owner's word: the work rests until the owner lets it go on.
    if (run.state === 'taken' || run.reason === 'owner') {
      await change(work, 'stop')
      await look(work)
      return END
    }
    if (name === 'release' && run.state === 'complete') await unpublished(work, record, t)
    return undefined
  }

  function sleep(work, ms) {
    return new Promise(resolve => {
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
      try {
        wait = await step(work)
        failures = 0
      } catch (error) {
        if (over(work)) return
        process.emitWarning(`A step of an omakase project failed: ${oneLine(error)}`)
        if (++failures === OMAKASE_LOOP.tries) {
          await change(work, 'error', { detail: oneLine(error) })
          return void await look(work)
        }
        wait = OMAKASE_LOOP.waitMs * failures
      }
      if (wait === END) return
      if (wait && !over(work)) await sleep(work, wait)
    }
  }
  // Leads the project until the owner is asked or it rests. One loop for each project, and none where no proposal is served.
  function lead(project) {
    if (disposed || works.has(project.id) || !services.yammy) return
    const work = { project, runtime: null, session: null, told: null, written: new Set(), refusal: null, gone: false, wake: null }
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
    let timer
    await Promise.race([work.done, new Promise(resolve => { timer = setTimeout(resolve, OMAKASE_LOOP.stopMs) })])
    clearTimeout(timer)
  }

  const service = {
    // What the start sheet shows, see `GET /api/omakase` in web-contract.mjs.
    async sheet() {
      const [working, { agents, participants }] = await Promise.all([starting ? { name: null } : atWork(), seats()])
      return { agents, refusal: working ? 'working' : !connected() ? 'domain' : !enough(participants) ? 'agents' : null,
        hours: CONTRACT.omakaseHours, working: working?.name ?? null }
    },
    // The owner's press on a trusted device. Answers { room, conversation }. `external`: any other caller, who is refused.
    async start({ hours, direction = '' } = {}, { external = false } = {}) {
      const at = new Date(clock()).toISOString()
      if (external) throw await refusal('trusted')
      const text = typeof direction === 'string' ? direction.trim() : null
      if (!CONTRACT.omakaseHours.includes(hours) || text === null || [...text].length > CONTRACT.omakaseTextLength) throw await refusal('value')
      if (starting) throw await refusal('working', null, { working: null })
      starting = begin({ hours, direction: text || null }, at)
      try { return await starting } finally { starting = null }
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
      const room = this.now(id)
      return Boolean(room) && room.state !== 'asking' && (conversation === room.conversation || services.conversations.marked(`room:${id}`, conversation))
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
          }).catch(error => process.emitWarning(`The end of a publishing is not in the omakase record: ${oneLine(error)}`))
            .finally(() => { if (publishings.get(id) === done) publishings.delete(id) })
          publishings.set(id, done)
        },
      }
    },
    // Goes on with the projects that the last server left.
    async resume() {
      if (kept.size) for (const project of await services.projects.list()) if (kept.has(project.id)) lead(project)
    },
    // Its loop ends, before anything else of a removed project does.
    async leave(id) { if (works.has(id)) await end(works.get(id)) },
    // The project is removed, and with it what the owner allowed.
    forget(id) {
      known.delete(id)
      if (!kept.has(id)) return
      const next = new Map(kept)
      next.delete(id)
      save(next)
    },
    // A start that is under way ends first: it leaves a whole project or none. The next server goes on with the work.
    async dispose() {
      disposed = true
      await starting?.catch(() => {})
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
  ]
}
