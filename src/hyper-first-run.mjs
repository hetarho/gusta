// `gusta vps` with no command: leads the owner from a bare machine to a started server and a pairing code,
// and shows the status on a server that already runs (HYPER-8). `gusta web` on a host shows that status alone (HYPER-57).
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
import { GIT_HOST, agentRows, blockingRows, inspect, openOwnerRows } from './hyper-doctor.mjs'
import { networkStatus, serveHttps, startJoin } from './hyper-network.mjs'
import { pairingCLI } from './hyper-pairing.mjs'
import { INSTALL, prepare } from './hyper-prepare.mjs'
import { serviceCLI } from './hyper-service.mjs'
import { HYPER_RUNTIME, HYPER_USERS, asProjectUser, asServiceUser, ensureUsers, handToServiceUser, inspectUsers, run, runtimeVersion, servicePath } from './hyper-users.mjs'
import { AGENT_TOOLS, PROVIDERS } from './providers.mjs'
import { SETTINGS, effectiveSettings, readGlobalSettings, vibeSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

export const FIRST_RUN = { pollMs: 3000 }
const INSTALL_MS = 20 * 60_000
const UNIT = 'gusta-hyper.service' // as src/hyper-service.mjs names it
const STATES = { waiting: ['waiting', '대기'], running: ['running', '진행 중'], done: ['done', '완료'], owner: ['owner-only', '소유자 차례'], failed: ['failed', '실패'] }

const said = result => (result.stderr || result.stdout || `exit code ${result.code}`).trim()

// The steps in order. `run(context)` returns {state, note?, text?}: `done`, `owner` (text: what to open or enter),
// `failed` (text: why), or `handed-over` when another process did the rest. Only `done` lets the next step run.
// `open` replaces `text` when the run reaches its end: the lines it adds to the owner steps still open there.
// `context.ownerTurn(text)` shows a running step as owner-only while the owner acts in this terminal or elsewhere.
// `context.show(text)` writes below the list.
export const FIRST_RUN_STEPS = [
  { id: 'check', title: ['Check the server', '서버 확인'], run: checkStep },
  { id: 'users', title: ['Create the users', '사용자 만들기'], run: usersStep },
  { id: 'tool', title: ['Install an agent tool', '에이전트 도구 설치'], run: toolStep },
  { id: 'sign-in', title: ['Sign in to the tool', '도구에 로그인'], run: signInStep },
  { id: 'prepare', title: ['Install what is missing', '필요한 것 설치'], run: prepareStep },
  { id: 'network', title: ['Join the private network', '사설망 연결'], run: networkStep },
  { id: 'git-host', title: ['Sign in to the Git host', 'Git 호스트 로그인'], run: gitHostStep },
  { id: 'more-sign-ins', title: ['Sign in to other tools', '추가 도구 로그인'], run: moreSignInsStep },
  { id: 'start', title: ['Start the server', '서버 시작'], run: startStep },
  { id: 'pair', title: ['Pair a device', '기기 연결'], run: pairStep },
]

async function checkStep(context) {
  const { t } = context, rows = await context.inspect()
  const node = rows.find(row => row.id === 'node')
  if (node?.status === 'missing') return { state: 'failed', text: node.next }
  const missing = blockingRows(rows).length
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
  // The service user continues below this, and can tell only that the accounts are not shared, not what failed here.
  if (result.unshared) context.show(t(`Project sessions cannot use the signed-in accounts yet: ${result.unshared}`, `프로젝트 세션은 아직 로그인된 계정을 쓸 수 없습니다: ${result.unshared}`))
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

const globalSettings = async () => Object.fromEntries(effectiveSettings(null, null, await readGlobalSettings()).settings.map(({ key, value }) => [key, value]))

// Returns null, or the failed result of a settings file that has errors.
async function saveSetting(key, value) {
  const saved = await vibeSettings({ global: true, set: [`${key}=${value}`] })
  return saved.ok ? null : { state: 'failed', text: [saved.file, ...saved.errors].join('\n') }
}

async function toolStep(context) {
  const { t, call, env, deps } = context
  const settings = await globalSettings()
  const read = async () => (await (deps.catalog ?? agentCatalog)({ env, targetRoot: context.root },
    { call: deps.call, agents: settings.agents, route: settings['agents-route'], limits: async () => null })).tools
  const tools = await read(), found = name => tools.find(({ tool }) => tool === name)
  let name = AGENT_TOOLS.find(tool => found(tool)?.installed && found(tool).loggedIn === true)
  context.signedIn = Boolean(name)
  if (!name) {
    const question = t('Which agent tool should this server use?', '이 서버에서 어떤 에이전트 도구를 쓸까요?')
    const label = tool => `${PROVIDERS[tool].label}${found(tool)?.installed ? t(' — installed', ' — 설치됨') : ''}`
    const picked = await context.choose(question, AGENT_TOOLS.map(label))
    if (picked === undefined || picked === null) return { state: 'owner', text: picked === null ? t('Run gusta hyper again and choose an agent tool.', 'gusta hyper를 다시 실행해 에이전트 도구를 고르세요.') : `${question}\n${context.needsTerminal}` }
    name = AGENT_TOOLS[picked]
    // The signed-in agent installs these later.
    for (let rest; (rest = AGENT_TOOLS.filter(tool => tool !== name && !context.moreTools.includes(tool))).length;) {
      const more = await context.choose(t('Add another agent tool?', '에이전트 도구를 더 추가할까요?'), [t('No, go on', '아니요, 계속'), ...rest.map(label)])
      if (!more) break
      context.moreTools.push(rest[more - 1])
    }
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
    const failed = await saveSetting('orchestrator', name)
    if (failed) return failed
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

async function prepareStep(context) {
  const { t, deps, root, env, language, moreTools } = context
  // The check has a row agent-<tool> for each installed tool.
  const lacking = async () => {
    const rows = await context.inspect()
    return [...agentRows(rows), ...moreTools.map(tool => `agent-${tool}`).filter(id => !rows.some(row => row.id === id))
      .map(id => ({ id, status: 'missing', next: t('Install this agent tool.', '이 에이전트 도구를 설치하세요.') }))]
  }
  const missing = await lacking()
  if (!missing.length) return { state: 'done' }
  const asked = missing.map(({ id }) => id)
  context.show(t(`${context.tool} installs: ${asked.join(', ')}`, `${context.tool}이(가) 설치합니다: ${asked.join(', ')}`))
  const { report } = await (deps.prepare ?? prepare)({ root, tool: context.tool, missing: asked,
    emit: line => context.show(`  · ${line}`), deps: { env, language, editorChat: deps.editorChat } })
  const left = await lacking(), still = new Set(left.map(({ id }) => id))
  const installed = asked.filter(id => !still.has(id)).join(', ')
  // The agent's words explain only what it was asked for and did not install. A missing Git host client stops nothing.
  const text = [installed && t(`Installed: ${installed}`, `설치함: ${installed}`), ...left.map(rowLine), asked.some(id => still.has(id)) && report].filter(Boolean).join('\n')
  return { state: blockingRows(left).length ? 'failed' : 'done', text }
}

async function networkStep(context) {
  const { t, call, uid, sleep } = context, settings = await globalSettings()
  const hosts = settings['web-hostnames'] === '-' ? [] : settings['web-hostnames'].split(',').map(name => name.trim()).filter(Boolean)
  let network = await networkStatus({ call })
  // The check accepts a private network the owner set up by hand.
  if (network.state === 'absent') return hosts.length ? { state: 'done', note: t('your own network', '직접 설정한 네트워크') } : { state: 'failed', text: t('The private network client is not installed.', '사설망 클라이언트가 설치되어 있지 않습니다.') }
  // HTTPS goes in front of the loopback address only. An owner who set another one reaches the server there.
  if (settings['web-bind'] !== SETTINGS['web-bind'].default) return { state: 'done', note: t(`your own address, ${settings['web-bind']}`, `직접 설정한 주소 ${settings['web-bind']}`) }
  if (hosts.length && !(network.state === 'joined' && hosts.includes(network.name))) {
    const question = t(`This server is already reached another way (${hosts.join(', ')}). Also set up Tailscale with HTTPS on it?`,
      `이 서버에는 이미 다른 방법으로 접속하도록 설정되어 있습니다(${hosts.join(', ')}). Tailscale과 HTTPS도 설정할까요?`)
    if (await context.choose(question, [t('No, leave the network as it is', '아니요, 네트워크를 그대로 둡니다'), t('Yes, set it up', '예, 설정합니다')]) !== 1) return { state: 'done', note: t('left as it is', '그대로 둠') }
  }
  let shown
  const tell = (link, text) => { if (link !== shown) context.ownerTurn(text); shown = link }
  if (network.state !== 'joined') network = await startJoin({ call, uid })
  while (network.state !== 'joined') {
    if (['absent', 'failed'].includes(network.state)) return { state: 'failed', text: network.message ?? t('The private network client is gone.', '사설망 클라이언트가 없어졌습니다.') }
    tell(network.link ?? null, network.link
      ? t(`Open this link on any device and approve this server: ${network.link}`, `아무 기기에서나 이 링크를 열어 이 서버를 승인하세요: ${network.link}`)
      : t('Waiting for the private network. If this takes long, run sudo tailscale up in another terminal.', '사설망 연결을 기다립니다. 오래 걸리면 다른 터미널에서 sudo tailscale up을 실행하세요.'))
    await sleep(FIRST_RUN.pollMs)
    network = await networkStatus({ call })
  }
  const { name } = network
  for (;;) {
    const served = await serveHttps({ port: Number(settings['web-port']), call, uid })
    if (served.state === 'serving') break
    if (served.state !== 'owner-only') return { state: 'failed', text: served.message }
    tell(served.link ?? served.message, t(`Turn on HTTPS for your private network: ${served.link ?? served.message}`, `사설망의 HTTPS를 켜세요: ${served.link ?? served.message}`))
    await sleep(FIRST_RUN.pollMs)
  }
  if (!hosts.includes(name)) {
    const failed = await saveSetting('web-hostnames', [...hosts, name].join(','))
    if (failed) return failed
  }
  context.address = `https://${name}`
  return { state: 'done', note: name }
}

// The project user alone signs in (ARCH-18). Without a sign-in the run goes on, and the check keeps showing the row.
async function gitHostStep(context) {
  const { t, deps, call, uid, env } = context
  const row = async () => (await context.inspect()).find(({ id }) => id === 'git-auth')
  const ready = async () => (await row())?.status === 'ready'
  const asProject = argv => asProjectUser(argv, { call, uid })
  const runs = async argv => { const command = await asProject(argv); return command ? call(command[0], command.slice(1)) : { code: 1, stdout: '', stderr: '' } }
  // At the end of the run the check's git-auth row lists a skipped sign-in.
  const skipped = current => ({ state: 'done', note: t('skipped', '건너뜀'), text: current.next, open: [] })
  const offer = (question, action) => context.choose(question, [action, t('Skip for now', '지금은 건너뛰기')])
  let checked = false
  for (let current; (current = await row()) && current.status !== 'ready';) {
    if ((await runs(GIT_HOST.present)).code !== 0) {
      // Asked once: a second look that finds no client ends the step.
      if (checked || await offer(t('The GitHub client (gh) is not installed, so the sign-in cannot run here. Install it in another terminal and check again, or skip.',
        'GitHub 클라이언트(gh)가 설치되어 있지 않아 여기서 로그인할 수 없습니다. 다른 터미널에서 설치한 뒤 다시 확인하거나 건너뛰세요.'), t('Check again', '다시 확인')) !== 0) return skipped(current)
      checked = true
      continue
    }
    if (await offer(t('Sign in to GitHub for project work? The code it shows opens on any device.', '프로젝트 작업에 쓸 GitHub에 로그인할까요? 표시되는 코드는 아무 기기에서나 입력할 수 있습니다.'), t('Sign in', '로그인')) !== 0) return skipped(current)
    if (!await (deps.signIn ?? signInTerminal)({ command: { argv: await asProject(GIT_HOST.signIn), env }, probe: ready })) continue
    const linked = await runs(GIT_HOST.useInGit)
    if (linked.code !== 0) {
      const text = t(
        `Git does not use the GitHub sign-in yet: ${said(linked)}\nRun: sudo -H -u ${HYPER_USERS.project} -- ${GIT_HOST.useInGit.join(' ')}`,
        `Git이 아직 GitHub 로그인을 쓰지 않습니다: ${said(linked)}\n실행할 명령: sudo -H -u ${HYPER_USERS.project} -- ${GIT_HOST.useInGit.join(' ')}`)
      return { state: 'done', text, open: [text] } // no row of the check tells this
    }
  }
  return { state: 'done' }
}

async function moreSignInsStep(context) {
  const { t, deps, env, moreTools } = context, skipped = []
  for (const tool of moreTools) {
    const answer = await context.choose(t(`Sign in to ${tool} now?`, `지금 ${tool}에 로그인할까요?`), [t('Sign in', '로그인'), t('Skip for now', '지금은 건너뛰기')])
    if (answer !== 0 || await (deps.signIn ?? signInTerminal)({ tool, label: DEFAULT_ACCOUNT }) !== true) skipped.push(tool)
  }
  if (!skipped.length) return { state: 'done' }
  const command = tool => `sudo -H -u ${HYPER_USERS.service} -- env PATH=${env.PATH} gusta agents accounts sign-in ${tool}`
  const open = [t('Sign in later with:', '나중에 로그인하는 명령:'), ...skipped.map(command)]
  return { state: 'done', note: t(`not signed in: ${skipped.join(', ')}`, `로그인 안 됨: ${skipped.join(', ')}`), text: open.join('\n'), open }
}

async function startStep(context) {
  const rows = await context.inspect(), missing = blockingRows(rows)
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

async function pairStep({ deps, env, address, t }) {
  let text = ''
  await (deps.pairingCLI ?? pairingCLI)('pair', [], { env, call: deps.callLocal, write: chunk => { text += chunk } })
  return { state: 'done', text: `${text.trim()}${address ? t(`\nOn your private network: ${address}`, `\n사설망 주소: ${address}`) : ''}` }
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
      const before = states.get(step.id)
      if (before.state === state && before.note === note) return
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
  const { output } = context, list = progress(steps, context), results = []
  context.erase = list.erase
  for (const step of steps) {
    context.show = text => {
      list.release()
      output.write(`${text}\n`)
    }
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
    results.push(result)
    if (result.state !== 'done') { process.exitCode = 1; break }
  }
  const texts = (results.at(-1)?.state === 'done' ? await endScreen(results, context) : results.map(({ text }) => text)).filter(Boolean)
  if (texts.length) output.write(`\n${texts.join('\n\n')}\n`)
}

// A finished run ends with one list of the owner steps still open, read from the check now, above what the last step
// says: the pairing code stays at the bottom of the screen.
async function endScreen(results, { t, inspect: check }) {
  // A check that fails here must not take the pairing code with it.
  const rows = await check().then(found => openOwnerRows(found).map(rowLine), error => [error.message])
  const earlier = results.slice(0, -1), open = [...rows, ...earlier.flatMap(result => result.open ?? [])]
  return [...earlier.map(result => result.open ? '' : result.text),
    open.length ? [t('Still to do', '남은 할 일'), ...open].join('\n') : '', results.at(-1).text]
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
// `command` is `setup`, or `web` for the status alone.
export async function firstRunCLI(command, args = [], deps = {}) {
  if (args.length) throw new SkillPackageError(`Unexpected arguments: ${args.join(' ')}`)
  const env = deps.env ?? process.env, uid = deps.uid ?? process.getuid?.(), platform = deps.platform ?? process.platform
  const output = deps.output ?? process.stdout, language = deps.language ?? await readUiLanguage(), t = translator(language)
  if (platform !== 'linux') {
    output.write(t('gusta vps runs on a Linux machine with systemd. To try the server here, run gusta web serve.\n', 'gusta vps는 systemd가 있는 Linux 기기에서 실행합니다. 서버를 여기서 써 보려면 gusta web serve를 실행하세요.\n'))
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
    sleep: deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
    moreTools: [], // agent tools the owner wants besides the first
    ownerTurn: () => {}, show: () => {}, erase: () => {},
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
    async handOver(command = 'setup') {
      context.erase()
      const ignore = () => {} // Ctrl-C is for the program that has the terminal.
      process.on('SIGINT', ignore)
      try {
        const handed = await handToServiceUser([command, ...args], { call, uid, platform, inTerminal, cwd: HYPER_USERS.root, env })
        return handed ? { state: 'handed-over' } : { state: 'failed', text: t(`The user ${HYPER_USERS.service} was not created.`, `${HYPER_USERS.service} 사용자가 만들어지지 않았습니다.`) }
      } finally { process.off('SIGINT', ignore) }
    },
  }
  if (command === 'web') return showHost(context)
  if (service && (isService || await runtimeVersion({ call }))) {
    if (!isService) await context.administrator()
    const [program, ...argv] = await asServiceUser(['systemctl', '--user', 'is-active', UNIT], { call, uid })
    if ((await call(program, argv)).code === 0) return isService ? showStatus(context) : void await context.handOver()
  }
  await runSteps(deps.steps ?? FIRST_RUN_STEPS, context)
}

async function showStatus({ deps, serviceDeps, output, inspect: check }) {
  await (deps.serviceCLI ?? serviceCLI)('status', [], { ...serviceDeps, output: text => output.write(text) })
  output.write(`${(await check()).map(rowLine).join('\n')}\n`)
}

// The status whatever the server's state: no step runs, so none starts a server. The server's own copy can be of an older
// version (HYPER-59), so another account asks it with the two commands every version has.
async function showHost(context) {
  if (context.isService) return showStatus(context)
  await context.handOver('status')
  if (process.exitCode) return // The hand-over was refused, and the next one would be too.
  await context.handOver('doctor')
  process.exitCode = 0 // The check ends with 1 when a requirement is missing. Showing that is no failure.
}
