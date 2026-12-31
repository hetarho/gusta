// The omakase projects of the server (ARCH-59, WEB-68). The start of one makes the repository, the project and its room and
// begins the record of the core (src/omakase.mjs), which says everything about the work. The server itself keeps only which
// projects are omakase projects and what the owner's press allowed: a project session must not be able to write that.
import { randomInt } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { DEFAULT_ACCOUNT, sharedSignIn } from './accounts.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { effortsFromSettings, minPaceFromSettings, policyFromSettings } from './agent-policy.mjs'
import { projectLauncher } from './host-launch.mjs'
import { projectAccess } from './host-users.mjs'
import { changeOmakase, chooseParticipants, isOmakase, nextOmakase, OMAKASE, omakaseRoutes, readOmakase } from './omakase.mjs'
import { runnableLabels } from './orchestrator-tool.mjs'
import { limitsRuntime, readLimits } from './provider-limits.mjs'
import { readRanking } from './route-score.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { oneLine } from './web-kit.mjs'
import { lobbyDirectory } from './web-lobby.mjs'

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

export async function create(context) {
  const { env, journal, services, deps = {}, clock = Date.now } = context
  const fs = deps.fs ?? nodeFs, file = path.join(webStateDir(env), 'omakase-consents.json')
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  // Project id → { conversation, consent }. `consent`: { cycle, at } while the owner's press still covers a publishing.
  let kept = load()
  // Project id → { name, room } as its record was last read.
  const known = new Map()
  // The start under way.
  let starting = null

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
  // Reads the record of a project again. Answers its room, see `roomOf`.
  async function refresh({ id, root }) {
    const record = await call(readOmakase, './omakase.mjs', await runtimeOf(root)), room = roomOf(record, clock())
    known.set(id, { name: settledName(record), room })
    return room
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
    return { room: made.project.id, conversation }
  }
  async function takeBack({ project, undo }) {
    known.delete(project.id)
    const left = error => process.emitWarning(`A project that was not started is not gone: ${error.message}`)
    await services.rooms.close(project.id).catch(left)
    await undo().catch(left)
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
    // The project is removed, and with it what the owner allowed.
    forget(id) {
      known.delete(id)
      if (!kept.has(id)) return
      const next = new Map(kept)
      next.delete(id)
      save(next)
    },
    // A start that is under way ends first: it leaves a whole project or none.
    async dispose() { await starting?.catch(() => {}) },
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
