// `gusta hyper` with no command: leads the owner from a bare machine to a started server and a pairing code,
// and shows the status on a server that already runs (HYPER-8).
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { emitKeypressEvents } from 'node:readline'
import { signInTerminal } from './account-sign-in.mjs'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'
import { serverFile } from './hyper-contract.mjs'
import { inspect } from './hyper-doctor.mjs'
import { pairingCLI } from './hyper-pairing.mjs'
import { serviceCLI } from './hyper-service.mjs'
import { HYPER_RUNTIME, HYPER_USERS, asServiceUser, ensureUsers, handToServiceUser, inspectUsers, run, runtimeVersion, servicePath } from './hyper-users.mjs'
import { AGENT_TOOLS, PROVIDERS } from './providers.mjs'
import { effectiveSettings, readGlobalSettings, vibeSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// The unattended installations of docs/design-notes.md "Agent tool profile exploration". ~/.local/bin is on the
// service user's PATH.
export const INSTALL = {
  claude: 'npm install -g --prefix "$HOME/.local" @anthropic-ai/claude-code',
  codex: 'npm install -g --prefix "$HOME/.local" @openai/codex',
  agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
}
const INSTALL_MS = 20 * 60_000
const UNIT = 'gusta-hyper.service' // as src/hyper-service.mjs names it
const STATES = { waiting: ['waiting', '대기'], running: ['running', '진행 중'], done: ['done', '완료'], owner: ['owner-only', '소유자 차례'], failed: ['failed', '실패'] }

const said = result => (result.stderr || result.stdout || `exit code ${result.code}`).trim()

// The steps in order. `run(context)` returns {state, note?, text?}: `done`, `owner` (text: what to open or enter),
// `failed` (text: why), or `handed-over` when another process did the rest. Only `done` lets the next step run.
// `context.ownerTurn(text)` shows a running step as owner-only while the owner acts in this terminal.
export const FIRST_RUN_STEPS = [
  { id: 'check', title: ['Check the server', '서버 확인'], run: checkStep },
  { id: 'users', title: ['Create the users', '사용자 만들기'], run: usersStep },
  { id: 'tool', title: ['Install an agent tool', '에이전트 도구 설치'], run: toolStep },
  { id: 'sign-in', title: ['Sign in to the tool', '도구에 로그인'], run: signInStep },
  { id: 'start', title: ['Start the server', '서버 시작'], run: startStep },
  { id: 'pair', title: ['Pair a device', '기기 연결'], run: pairStep },
]

async function checkStep(context) {
  const { t } = context, rows = await context.inspect()
  const node = rows.find(row => row.id === 'node')
  if (node?.status === 'missing') return { state: 'failed', text: node.next }
  const missing = rows.filter(row => row.status === 'missing').length
  return { state: 'done', note: missing ? t(`${missing} to prepare`, `준비할 것 ${missing}개`) : undefined }
}

async function usersStep(context) {
  const { t, deps, call, uid } = context
  if (context.isService) {
    const { project, problems } = await inspectUsers({ call })
    if (project && !problems.length) return { state: 'done' }
    return { state: 'failed', text: problems.map(({ en, ko }) => t(en, ko)).join('\n') || t(
      `The user ${HYPER_USERS.project} is missing. Run gusta hyper from your own account or as root.`,
      `${HYPER_USERS.project} 사용자가 없습니다. 소유자의 계정이나 root로 gusta hyper를 실행하세요.`) }
  }
  if (!context.service && await earlierServer(context)) {
    const notice = t(
      `This account already ran a hyper server. The server now runs as the dedicated user ${HYPER_USERS.service}, and you set up projects, devices and accounts again there. Nothing is moved or deleted. If the old server still runs, stop it first: systemctl --user disable --now ${UNIT}`,
      `이 계정에서 하이퍼 서버를 실행한 적이 있습니다. 이제 서버는 전용 사용자 ${HYPER_USERS.service}로 실행되고, 프로젝트·기기·계정은 그 아래에서 다시 설정합니다. 옮기거나 지우는 것은 없습니다. 이전 서버가 실행 중이면 먼저 멈추세요: systemctl --user disable --now ${UNIT}`)
    const answer = await context.choose(notice, [t('Stop here', '여기서 멈추기'), t('Continue', '계속하기')])
    if (answer !== 1) return { state: 'owner', text: answer === undefined ? `${notice}\n${context.needsTerminal}` : t('Nothing was changed.', '바꾼 것이 없습니다.') }
  }
  await context.administrator()
  const result = await (deps.ensureUsers ?? ensureUsers)({ call, uid, fs: deps.fs })
  if (result.failed) return { state: 'failed', text: result.failed }
  if (result.ownerOnly) return { state: 'owner', text: [t('Run these as an administrator, then run gusta hyper again:', '관리자로 다음 명령을 실행한 뒤 gusta hyper를 다시 실행하세요:'), ...result.ownerOnly].join('\n') }
  // The service user has settings of its own, where the owner's language is not known yet.
  if (context.language !== 'en') {
    const [command, ...args] = await asServiceUser([HYPER_RUNTIME.gusta, 'language', context.language], { call, uid }) ?? ['false']
    await call(command, args)
  }
  return context.handOver()
}

// A server from before the dedicated users left its service or its server file in the caller's own account.
async function earlierServer({ deps, env }) {
  const read = deps.fs?.readFile ?? readFile
  const files = [path.join(deps.home ?? homedir(), '.config', 'systemd', 'user', UNIT), serverFile(env)]
  return (await Promise.all(files.map(file => read(file, 'utf8').then(() => true, () => false)))).includes(true)
}

async function toolStep(context) {
  const { t, call, env, deps } = context
  const settings = Object.fromEntries(effectiveSettings(null, null, await readGlobalSettings()).settings.map(({ key, value }) => [key, value]))
  const read = async () => (await (deps.catalog ?? agentCatalog)({ env, targetRoot: context.root },
    { call: deps.call, agents: settings.agents, route: settings['agents-route'], limits: async () => null })).tools
  const tools = await read(), found = name => tools.find(({ tool }) => tool === name)
  let name = AGENT_TOOLS.find(tool => found(tool)?.installed && found(tool).loggedIn === true)
  context.signedIn = Boolean(name)
  if (!name) {
    const question = t('Which agent tool should this server use?', '이 서버에서 어떤 에이전트 도구를 쓸까요?')
    const picked = await context.choose(question, AGENT_TOOLS.map(tool => `${PROVIDERS[tool].label}${found(tool)?.installed ? t(' — installed', ' — 설치됨') : ''}`))
    if (picked === undefined || picked === null) return { state: 'owner', text: picked === null ? t('Run gusta hyper again and choose an agent tool.', 'gusta hyper를 다시 실행해 에이전트 도구를 고르세요.') : `${question}\n${context.needsTerminal}` }
    name = AGENT_TOOLS[picked]
    if (!found(name)?.installed) {
      // pipefail: a failed download must not pass as an empty script that succeeds.
      const result = await call('bash', ['-c', `set -o pipefail; ${INSTALL[name]}`], { timeout: INSTALL_MS })
      if (result.code !== 0) return { state: 'failed', text: `${INSTALL[name]}\n${said(result)}${result.code === 127 ? t(
        `\nThe service user needs this program in a system folder such as /usr/bin or /usr/local/bin.`,
        `\n서비스 사용자가 쓸 수 있게 이 프로그램을 /usr/bin이나 /usr/local/bin 같은 시스템 폴더에 설치하세요.`) : ''}` }
      if (!(await read()).find(({ tool }) => tool === name)?.installed) return { state: 'failed', text: t(`${name} was installed but does not run here.`, `${name}을 설치했지만 실행되지 않습니다.`) }
    }
  }
  context.tool = name
  if (settings.orchestrator === 'off') {
    const saved = await vibeSettings({ global: true, set: [`orchestrator=${name}`] })
    if (!saved.ok) return { state: 'failed', text: [saved.file, ...saved.errors].join('\n') }
  }
  return { state: 'done', note: name }
}

async function signInStep(context) {
  const { t, tool, deps } = context
  if (context.signedIn) return { state: 'done' }
  context.ownerTurn(t(`Sign in to ${tool}: open the link it shows and follow it.`, `${tool}에 로그인하세요. 표시되는 링크를 열고 안내를 따르면 됩니다.`))
  if (await (deps.signIn ?? signInTerminal)({ tool, label: DEFAULT_ACCOUNT }) === true) return { state: 'done' }
  return { state: 'failed', text: t(`${tool} is not signed in. Run gusta hyper again to retry.`, `${tool}에 로그인되지 않았습니다. gusta hyper를 다시 실행하세요.`) }
}

async function startStep(context) {
  const rows = await context.inspect(), missing = rows.filter(row => row.status === 'missing')
  if (missing.length) return { state: 'failed', text: missing.map(rowLine).join('\n') }
  // serviceCLI reports a refusal through the exit code.
  const before = process.exitCode
  process.exitCode = 0
  let text = ''
  try {
    await (context.deps.serviceCLI ?? serviceCLI)('start', [], { ...context.serviceDeps, inspect: async () => rows, output: chunk => { text += chunk } })
    return process.exitCode ? { state: 'failed', text: text.trim() } : { state: 'done' }
  } finally { process.exitCode = before }
}

async function pairStep({ deps, env }) {
  let text = ''
  await (deps.pairingCLI ?? pairingCLI)('pair', [], { env, call: deps.callLocal, write: chunk => { text += chunk } })
  return { state: 'done', text: text.trim() }
}

const rowLine = ({ id, status, next }) => `${status}: ${id} — ${next}`

// Redraws the list in place on a terminal, and prints one line per change elsewhere.
function progress(steps, { output, t }) {
  const states = new Map(steps.map(({ id }) => [id, { state: 'waiting' }]))
  let drawn = 0
  const line = ({ id, title }) => {
    const { state, note } = states.get(id)
    return `${t(...STATES[state])} · ${t(...title)}${note ? ` (${note})` : ''}\n`
  }
  const erase = () => { if (drawn) output.write(`\x1b[${drawn}A\x1b[0J`); drawn = 0 }
  const draw = () => { erase(); output.write(steps.map(line).join('')); drawn = steps.length }
  if (output.isTTY) draw()
  else for (const step of steps) output.write(line(step))
  return {
    set(step, state, note) {
      states.set(step.id, { state, note })
      if (output.isTTY) draw()
      else output.write(line(step))
    },
    // Something else writes below the list next, so the list is not redrawn over it.
    release() { drawn = 0 },
    erase,
  }
}

async function runSteps(steps, context) {
  const { output } = context, list = progress(steps, context), texts = []
  context.erase = list.erase
  for (const step of steps) {
    context.ownerTurn = text => {
      list.set(step, 'owner')
      list.release()
      if (text) output.write(`\n${text}\n`)
    }
    list.set(step, 'running')
    let result
    try { result = await step.run(context) }
    catch (error) { result = { state: 'failed', text: error.message } }
    if (result.state === 'handed-over') return
    list.set(step, result.state, result.note)
    if (result.text) texts.push(result.text)
    if (result.state !== 'done') { process.exitCode = 1; break }
  }
  if (texts.length) output.write(`\n${texts.join('\n\n')}\n`)
}

// Arrow keys and Enter, or a digit. Returns the index, or null when the owner leaves with Esc or Ctrl-C.
export async function chooseInTerminal(question, options, { input = process.stdin, output = process.stdout } = {}) {
  let index = 0, drawn = false
  const draw = () => {
    output.write(`${drawn ? `\x1b[${options.length}A\x1b[0J` : `\n${question}\n`}${options.map((option, at) => `${at === index ? '›' : ' '} ${at + 1}. ${option}\n`).join('')}`)
    drawn = true
  }
  const raw = Boolean(input.isRaw)
  emitKeypressEvents(input)
  draw()
  input.setRawMode(true)
  let onKey, onEnd
  try {
    return await new Promise(resolve => {
      onEnd = () => resolve(null)
      onKey = (text, { name, ctrl }) => {
        if (name === 'escape' || (ctrl && name === 'c')) return resolve(null)
        if (name === 'return' || name === 'enter') return resolve(index)
        if (/^[1-9]$/.test(text ?? '') && Number(text) <= options.length) { index = Number(text) - 1; draw(); return resolve(index) }
        if (name === 'up' || name === 'down') { index = (index + (name === 'up' ? options.length - 1 : 1)) % options.length; draw() }
      }
      input.on('keypress', onKey).once('end', onEnd).resume()
    })
  } finally {
    input.off('keypress', onKey).off('end', onEnd).pause()
    input.setRawMode(raw)
  }
}

const inherit = (command, args, options = {}) => new Promise((resolve, reject) => {
  spawn(command, args, { ...options, stdio: 'inherit' }).on('error', reject).on('close', code => resolve(code ?? 1))
})

// `deps` replaces the outside world: call (commands), inTerminal (commands that take the terminal), choose (the
// prompt), output, fs, now, sleep, and the functions of the modules this leads through.
export async function firstRunCLI(_command, args = [], deps = {}) {
  if (args.length) throw new SkillPackageError(`Unexpected arguments: ${args.join(' ')}`)
  const env = deps.env ?? process.env, uid = deps.uid ?? process.getuid?.(), platform = deps.platform ?? process.platform
  const output = deps.output ?? process.stdout, language = deps.language ?? await readUiLanguage(), t = translator(language)
  if (platform !== 'linux') {
    output.write(t('A hyper server needs Linux with systemd. To try it here, run gusta hyper serve.\n', '하이퍼 서버에는 systemd가 있는 Linux가 필요합니다. 여기서 써 보려면 gusta hyper serve를 실행하세요.\n'))
    process.exitCode = 1
    return
  }
  const call = deps.call ?? ((command, argv, options) => run(command, argv, { env, ...options }))
  const inTerminal = deps.inTerminal ?? inherit
  const prompt = deps.choose ?? (process.stdin.isTTY && process.stdout.isTTY ? chooseInTerminal : null)
  const { service } = await inspectUsers({ call }), isService = service?.uid === uid
  // The caller's own folder until the server's root folder is certain to exist.
  const root = isService ? HYPER_USERS.root : deps.home ?? homedir()
  if (isService) {
    // A plain login of the service user lacks what the hand-over sets: its own programs and its service manager.
    env.PATH = await servicePath(service, { call })
    env.XDG_RUNTIME_DIR ??= `/run/user/${uid}`
  }
  const context = {
    deps, env, uid, call, output, language, t, root, service, isService,
    needsTerminal: t('Run gusta hyper in a terminal to answer.', '터미널에서 gusta hyper를 실행해 답하세요.'),
    serviceDeps: { root, env, uid, platform, call, home: service?.home, fs: deps.fs, now: deps.now, sleep: deps.sleep, load: deps.load, callLocal: deps.callLocal },
    inspect: () => (deps.inspect ?? inspect)({ env, deps: { root, uid, platform, language, ...(deps.call ? { call } : {}) } }),
    ownerTurn: () => {}, erase: () => {},
    // The index of the answer, null when the owner leaves, undefined without a terminal to ask in.
    async choose(question, options) {
      context.ownerTurn()
      return prompt ? prompt(question, options) : undefined
    },
    // Lets sudo ask for the owner's password once, so that the commands after it need none.
    async administrator() {
      if (uid === 0 || !prompt) return
      const probe = await call('sudo', ['-n', 'true'])
      if (probe.code === 0 || probe.missing) return
      context.ownerTurn(t('Enter your password: preparing the server needs administrator rights.', '비밀번호를 입력하세요. 서버를 준비하려면 관리자 권한이 필요합니다.'))
      await inTerminal('sudo', ['-v'])
    },
    // The rest runs as the service user, which shows the list itself. Its exit code becomes this one's.
    async handOver() {
      context.erase()
      const ignore = () => {} // Ctrl-C is for the program that has the terminal.
      process.on('SIGINT', ignore)
      try {
        const handed = await handToServiceUser(['setup', ...args], { call, uid, platform, inTerminal, cwd: HYPER_USERS.root, env })
        return handed ? { state: 'handed-over' } : { state: 'failed', text: t(`The user ${HYPER_USERS.service} was not created.`, `${HYPER_USERS.service} 사용자가 만들어지지 않았습니다.`) }
      } finally { process.off('SIGINT', ignore) }
    },
  }
  if (service && (isService || await runtimeVersion({ call }))) {
    if (!isService) await context.administrator()
    const [command, ...argv] = await asServiceUser(['systemctl', '--user', 'is-active', UNIT], { call, uid })
    if ((await call(command, argv)).code === 0) return isService ? showStatus(context) : void await context.handOver()
  }
  await runSteps(deps.steps ?? FIRST_RUN_STEPS, context)
}

async function showStatus({ deps, serviceDeps, output, inspect: check }) {
  await (deps.serviceCLI ?? serviceCLI)('status', [], { ...serviceDeps, output: text => output.write(text) })
  output.write(`${(await check()).map(rowLine).join('\n')}\n`)
}
