// When the server looks at its agent tools and when it updates them (HYPER-51): every TOOLS_UPDATE.checkMinutes by
// itself, and on the owner's command from a terminal or a trusted device. What a version is and how a tool is updated
// is src/hyper-tools.mjs. No model is called.
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { TOOLS_HOLD, workName } from './hyper-owner-view.mjs'
import { COPIES, due, readTools, serverDeps, TOOLS_UPDATE, updateTools } from './hyper-tools.mjs'
import { effectiveSettings, readGlobalSettings, SETTINGS } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const SETTING = 'hyper-tools-update'
export const TOOLS_CHECK_MS = TOOLS_UPDATE.checkMinutes * 60000
// How often a start that waits for a lobby turn looks whether it ended.
const TURN_POLL_MS = 1000
// The modes of updateTools.
const HAND = 'hand', SCHEDULED = 'scheduled'

class ToolsRefusal extends Error { statusCode = 409 }

// The setting as it is saved now: the server's own settings are a snapshot from its start.
async function savedSetting() {
  const { settings } = effectiveSettings(null, null, await readGlobalSettings())
  return settings.find(({ key }) => key === SETTING)?.value ?? SETTINGS[SETTING].default
}

async function ownDeps({ env, clock, deps }) {
  const [{ projectAccess }, { projectLauncher }] = await Promise.all([import('./hyper-users.mjs'), import('./hyper-launch.mjs')])
  const users = await (deps?.projectAccess ?? projectAccess)({ env })
  return serverDeps({ users, launcher: projectLauncher({ users, env }), env, now: clock })
}

// What a trusted device is shown of a tool. No account is named.
const shown = ({ tool, installed, newest, behind, behindSince, last, ...state }) => ({
  tool, installed, ...Object.fromEntries(COPIES.map(copy => [copy, state[copy] ?? null])), newest: newest ?? null, behind, behindSince: behindSince ?? null, last: last ?? null,
})
// How an update ended for a tool. `notWorking` names the account that is no longer signed in, for the notice.
const ended = results => results.filter(({ result }) => result && result !== 'current')
  .map(({ tool, result, reason, notWorking }) => ({ tool, result, ...(reason ? { reason } : {}), ...(notWorking ? { notWorking } : {}) }))

/** @param {import('./hyper-contract.mjs').HyperContext} context */
export async function create(context) {
  const { env, journal, services, clock = Date.now } = context
  const own = context.deps?.tools ?? {}
  const timers = { set: setInterval, clear: clearInterval, ...own.timers }
  const sleep = own.sleep ?? (ms => new Promise(resolve => { setTimeout(resolve, ms).unref() }))
  const setting = own.setting ?? savedSetting
  const read = own.read ?? readTools, update = own.update ?? updateTools
  const toolDeps = own.deps ?? (() => ownDeps({ env, clock, deps: context.deps }))
  const log = own.log ?? (text => process.stderr.write(text))
  const words = own.words ?? (async () => translator(await readUiLanguage()))
  // `known`: the tools as last read. `running`: the mode of the update that runs. `waiting`: a start by hand that
  // waits for a lobby turn to end.
  let known = null, checkedAt = null, reading = null, running = null, waiting = false, stopped = false

  const iso = ms => ms === null ? null : new Date(ms).toISOString()
  const view = value => ({ setting: value, running: Boolean(running), waiting, checkedAt: iso(checkedAt), tools: (known ?? []).map(shown) })
  const tell = (event, value, more = {}) => journal?.append('system', 'tools', { event, ...more, ...view(value) })

  // Reads the versions, once for all who ask meanwhile. Never beside an update, which replaces what is read.
  function look() {
    if (running) return Promise.resolve(known)
    return reading ??= Promise.resolve().then(toolDeps).then(read).then(states => { known = states; checkedAt = clock(); return states }).finally(() => { reading = null })
  }

  // One update at a time. The hold is set before the look at what works, so that nothing begins between the two,
  // and it is released however the update ends. Resolves to { results }, or to { working } when work goes on.
  // `begun` is called when the update itself starts.
  async function run(mode, begun) {
    if (running) throw new ToolsRefusal('An update of the agent tools is already running.')
    const { owner } = services
    // A move to another version restarts the server (HYPER-20).
    if (owner?.paused?.()) return { working: [{ kind: 'move', name: 'A move of the server to another version' }] }
    running = mode
    const release = owner?.hold?.(TOOLS_HOLD)
    try {
      const working = await owner?.working?.() ?? []
      if (working.length) return { working }
      begun?.()
      await reading?.catch(() => {})
      const results = await update({ mode }, await toolDeps())
      known = results
      checkedAt = clock()
      return { results }
    } finally {
      running = null
      release?.()
    }
  }
  // Resolves to the error, for the one who waits for the update.
  const stoppedUpdate = (mode, value) => error => {
    log(`The update of the agent tools stopped (${error?.code ?? error?.name}).\n`)
    tell('update', value, { mode, results: [], failed: true })
    return error
  }

  // The hourly look. With the setting off nothing is read. A tool that is behind while work goes on is left to the
  // next check.
  async function check() {
    if (stopped || running || waiting) return
    const value = await setting()
    if (value !== 'on') return
    const states = await look()
    if (stopped || !states) return
    if (running || !states.some(state => due(state, SCHEDULED, clock()))) return tell('check', value)
    const outcome = await run(SCHEDULED).catch(error => { stoppedUpdate(SCHEDULED, value)(error) })
    if (outcome?.working) tell('check', value, { held: outcome.working.map(({ name }) => name) })
    else if (outcome) tell('update', value, { mode: SCHEDULED, results: ended(outcome.results) })
  }

  async function refuseWorking(working) {
    const t = await words(), names = working.map(work => work.kind === 'move' ? t(work.name, '서버를 다른 버전으로 옮기는 중') : workName(work, t)), list = names.map(name => `- ${name}`).join('\n')
    throw Object.assign(new ToolsRefusal(t(`No agent tool is updated while work goes on:\n${list}`, `작업이 진행 중이라 에이전트 도구를 업데이트하지 않습니다:\n${list}`)), { data: { working: names } })
  }
  // With the setting off the server updates no tool (HYPER-51), by hand neither.
  async function refuseOff(value) {
    if (value !== 'off') return
    const t = await words()
    throw new ToolsRefusal(t(`No agent tool is updated while ${SETTING} is off. Turn it on in the lobby's Settings or with gusta config --global.`, `${SETTING}가 off인 동안에는 에이전트 도구를 업데이트하지 않습니다. 로비의 설정이나 gusta config --global로 켜세요.`))
  }
  const refuseSecond = () => {
    if (stopped) throw new ToolsRefusal('The server is stopping.')
    if (running || waiting) throw new ToolsRefusal('An update of the agent tools is already running.')
  }

  // The update by hand: every tool that is behind. Refused with the setting off and, with what works, while work
  // goes on. Resolves to { state, done } when the update has started: `done` ends with it and never rejects, and
  // resolves to the error of an update that threw.
  async function start() {
    refuseSecond()
    let begun
    const first = new Promise(resolve => { begun = resolve })
    const value = await setting().catch(() => SETTINGS[SETTING].default)
    await refuseOff(value)
    refuseSecond()
    const outcome = run(HAND, begun)
    const done = outcome.then(({ results }) => { if (results) tell('update', value, { mode: HAND, results: ended(results) }) },
      error => error instanceof ToolsRefusal ? undefined : stoppedUpdate(HAND, value)(error))
    const early = await Promise.race([first, outcome.catch(error => { if (error instanceof ToolsRefusal) throw error })])
    if (early?.working) await refuseWorking(early.working)
    return { state: view(value), done }
  }

  const lobbyTurns = async () => (await services.owner?.working?.() ?? []).filter(work => work.kind === 'turn' && !work.project).map(work => work.conversation)

  // Asked in a lobby turn: accepted now, and started once the lobby turns that are open now have ended. What works
  // then refuses it, and the journal says so.
  async function startAfterTurn() {
    refuseSecond()
    waiting = true
    let open, value
    try {
      open = new Set(await lobbyTurns())
      value = await setting().catch(() => SETTINGS[SETTING].default)
      await refuseOff(value)
    } catch (error) { waiting = false; throw error }
    const done = (async () => {
      try {
        while (!stopped && (await lobbyTurns()).some(id => open.has(id))) await sleep(TURN_POLL_MS)
      } finally { waiting = false }
      if (stopped) return
      const started = await start().catch(error => {
        if (!(error instanceof ToolsRefusal)) throw error
        tell('refused', value, { mode: HAND, held: error.data?.working ?? [], reason: error.message })
      })
      return started?.done
    })().catch(error => log(`The update of the agent tools did not start (${error?.code ?? error?.name}).\n`))
    return { state: view(value), done }
  }

  // The versions as last read. They are read again when the last look is older than a check, also with the setting off.
  async function state() {
    const value = await setting().catch(() => SETTINGS[SETTING].default)
    if (!running && (checkedAt === null || clock() - checkedAt >= TOOLS_CHECK_MS)) await look().catch(error => log(`The agent tools could not be read (${error?.code ?? error?.name}).\n`))
    return view(value)
  }

  let pass = null
  const tick = () => pass ??= check().catch(error => log(`The check of the agent tools did not run (${error?.code ?? error?.name}).\n`)).finally(() => { pass = null })
  const timer = timers.set(tick, TOOLS_CHECK_MS)
  timer?.unref?.()
  return { state, start, startAfterTurn, check: tick, dispose() { stopped = true; timers.clear(timer) } }
}

export function routes(_context, service) {
  const { tools, startToolsUpdate } = CONTRACT.routes
  return [
    { ...tools, handler: () => service.state() },
    { ...startToolsUpdate, handler: async () => (await service.start()).state },
    { method: 'GET', path: CONTRACT.localRoutes.tools, local: true, handler: () => service.state() },
    // `afterTurn`: the command of a lobby turn. Else the terminal waits for the update and gets the state after it.
    { method: 'POST', path: CONTRACT.localRoutes.tools, local: true, handler: async ({ body }) => {
      if (body?.afterTurn === true) return (await service.startAfterTurn()).state
      const failed = await (await service.start()).done
      if (failed) throw Object.assign(new Error(`The update of the agent tools stopped (${failed.code ?? failed.name}). The server's log has the error.`), { statusCode: 500 })
      return service.state()
    } },
  ]
}

const USAGE = 'gusta hyper tools status | update [--after-turn]'

function statusText({ setting, running, waiting, tools }, t) {
  const when = text => text ? text.slice(0, 16).replace('T', ' ') : ''
  const lines = tools.map(({ tool, installed, newest, behind, behindSince, last, ...state }) => {
    if (!installed) return `${tool}  ${t('not installed', '설치되지 않음')}`
    const versions = COPIES.map(copy => `${copy} ${state[copy] ?? '-'}`).join(', ')
    const lag = behind ? `  ${t(`behind since ${when(behindSince)}`, `${when(behindSince)}부터 뒤처짐`)}` : ''
    const result = last ? `${last.result} ${when(last.at)}${last.reason ? ` (${last.reason})` : ''}` : '-'
    return `${tool}  ${t('installed', '설치')} ${versions}  ${t('newest', '최신')} ${newest ?? '-'}${lag}  ${t('last update', '마지막 업데이트')}: ${result}`
  })
  const now = running ? t('An update is running.', '업데이트가 진행 중입니다.') : waiting ? t('An update starts when the lobby turn has ended.', '로비 턴이 끝나면 업데이트를 시작합니다.') : null
  return [...lines, `${SETTING}: ${setting}`, ...(now ? [now] : [])].join('\n')
}

// `gusta hyper tools status | update [--after-turn]`: asks the running server. hyperCLI has handed it to the service user.
export async function toolsCLI(_command, args = [], deps = {}) {
  const [action, ...rest] = args
  let afterTurn = false
  try {
    if (!['status', 'update'].includes(action)) throw new Error(USAGE)
    const { values } = parseArgs({ args: rest, options: action === 'update' ? { 'after-turn': { type: 'boolean' } } : {} })
    afterTurn = values['after-turn'] === true
  } catch { throw new SkillPackageError(USAGE) }
  const call = deps.callLocal ?? (await import('./hyper-cli.mjs')).callLocal
  const t = deps.t ?? translator(await readUiLanguage())
  const write = deps.write ?? (text => process.stdout.write(text))
  const env = deps.env ?? process.env, route = CONTRACT.localRoutes.tools
  if (action === 'status') return write(`${statusText(await call(route, undefined, { env }), t)}\n`)
  const state = await call(route, { update: true, afterTurn }, { env })
  if (afterTurn) return write(`${t('The update of the agent tools starts when this lobby turn has ended.', '이 로비 턴이 끝나면 에이전트 도구 업데이트를 시작합니다.')}\n`)
  write(`${statusText(state, t)}\n`)
}
