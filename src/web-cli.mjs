import { lstat, readFile } from 'node:fs/promises'
import http from 'node:http'
import { isIP } from 'node:net'
import { uptime } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ENV, readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { COMMAND_GROUPS, LOCAL_TOKEN_HEADER, WEB_COMMANDS, loadModule, serverFile } from './web-contract.mjs'
import { HOST_USERS, PROJECT_CODE, developmentRun, handToServiceUser, inspectUsers, projectCodeRefusal, serveRefusal } from './host-users.mjs'
import { processAlive } from './loop-control.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const HELP_EN = `gusta web, gusta vps — one always-on server for all your projects, used from your phone

Both words take the same commands, as in gusta vps doctor. A command marked (needs a server) refuses on a machine
that has none: neither one that gusta vps set up nor one you started with serve.

No command
  gusta web                  Show this machine's server. The screen without a server is not ready yet
  gusta vps                  Set up the always-on server step by step, or show its status
`

const HELP_KO = `gusta web, gusta vps — 모든 프로젝트를 맡아 늘 켜 두고 휴대폰으로 쓰는 서버

두 단어는 같은 명령을 받습니다(예: gusta vps doctor). (서버 필요)가 붙은 명령은 gusta vps로 만든 서버도,
직접 serve로 시작한 서버도 없는 기기에서 거절합니다.

명령 없이
  gusta web                  이 기기의 서버를 표시. 서버 없이 여는 화면은 아직 준비 중
  gusta vps                  상시 서버를 단계별로 설정하거나 상태를 표시
`

const GROUP_TITLES = { screen: ['Screen', '화면'], host: ['Host', '호스트'], publishing: ['Publishing', '외부 공개'] }
// The arguments and the words of each line of `--help`. Its group and its mark come from the table.
const HELP_LINES = {
  serve: ['', 'Run the server in this terminal', '이 터미널에서 서버 실행'],
  rooms: ['', "Show the state of each project's room", '프로젝트 방의 상태'],
  handover: ['', 'Hand a request to a project', '프로젝트에 요청 넘기기'],
  memory: ['', 'What the lobby remembers', '로비가 기억하는 내용'],
  screens: ['', 'Check and list your own screens', '내가 더한 화면 검사·조회'],
  setup: ['', 'The same as gusta vps with no command', '명령 없이 실행한 gusta vps와 같음'],
  doctor: ['', 'Check what this machine still needs', '이 기기에 더 필요한 것 확인'],
  start: ['', 'Run the server as a background service', '서버를 백그라운드 서비스로 실행'],
  stop: ['', 'Stop the background service', '백그라운드 서비스 중지'],
  status: ['', 'Show whether the service runs, its address and its devices', '서비스의 상태·주소·연결된 기기 수'],
  upgrade: ['', 'Try a new GUSTA version beside this one', '새 GUSTA 버전을 나란히 띄워 확인'],
  owner: ['', 'Keep, drop or undo a change to your screens', '화면 변경을 채택·버리기·되돌리기'],
  tools: ['<status|update>', "Show the agent tools' versions, or update those that are behind", '에이전트 도구 버전 표시, 뒤처진 도구 업데이트'],
  pair: ['', 'Print a one-time code for a new device', '새 기기용 일회용 코드 출력'],
  devices: ['', 'List or revoke paired devices', '연결된 기기 조회·해제'],
  projects: ['', "List the server's projects", '서버의 프로젝트 목록'],
  add: ['<git-url|folder>', 'Add a project', '프로젝트 추가'],
  remove: ['<id|name>', 'Take a project off the server', '서버에서 프로젝트 빼기'],
  request: ['--kind <kind>', 'Ask the owner for administrator rights', '소유자에게 관리자 권한 요청'],
  letter: ['<form>', 'Ask another project for work by a letter', '다른 프로젝트에 편지로 일 요청'],
  rights: ['', 'List rights requests and record how they ended', '권한 요청 조회·처리 결과 기록'],
  containers: ['', 'Prepare containers for project work', '프로젝트용 컨테이너 준비'],
  preview: ['<start|stop|list>', 'Serve a branch preview', '브랜치 미리보기 열기'],
  live: ['status', 'Show what this project hosts', '이 프로젝트가 호스팅하는 것 보기'],
  domain: ['', 'Connect your own domain for previews', '미리보기에 내 도메인 연결'],
  external: ['', 'Connect a host name to reach this server from outside', '밖에서 이 서버에 접속할 호스트 이름 연결'],
}

function helpText(t) {
  const line = ([name, { anywhere }]) => {
    const [usage, en, ko] = HELP_LINES[name]
    return `  ${`${name} ${usage}`.padEnd(27)}${t(en, ko)}${anywhere ? '' : t(' (needs a server)', ' (서버 필요)')}\n`
  }
  const groups = Object.entries(COMMAND_GROUPS).map(([group, commands]) => `\n${t(...GROUP_TITLES[group])}\n${Object.entries(commands).map(line).join('')}`)
  return t(HELP_EN, HELP_KO) + groups.join('')
}

// These read the server file, the settings or the records of the server, which belong to the service user.
const LOCAL_COMMANDS = {
  pair: {}, devices: {}, projects: {}, add: {}, remove: {}, rooms: {}, tools: {},
  handover: { fileOption: '--request-file' },
  // It checks the server, not the caller's folder, which the service user may be unable to enter.
  doctor: { withoutCopy: true, cwd: HOST_USERS.root },
}

// How `gusta web preview` runs on this account: {refused: message}, {handOver: true} to the service user,
// {ownServer: true} as the service user, or {} as usual. A start that may run is {refused: null}: the core serves nothing
// without that answer (src/branch-serve.mjs).
// Starting one runs the project's code, so only the project user does, or the caller in a declared development run (ARCH-18).
// Who runs this counts, not what the environment holds: anyone can set a project token there.
async function previewRoute(step, { t, dev, call, uid = process.getuid?.(), platform = process.platform }) {
  const passed = step === 'start' ? { refused: null } : {}
  if (platform !== 'linux' || !['start', 'list', 'stop'].includes(step)) return passed
  const accounts = await inspectUsers({ call }), { service, project, problems } = accounts
  const refused = ({ en, ko }) => ({ refused: t(en, ko) })
  // On a sound host one rule says who runs project code, here and for `vibe showcase` (ARCH-43). Any other machine keeps the
  // answers below, which let through callers that the rule refuses.
  if (step === 'start' && service && project && !problems.length) {
    const refusal = await projectCodeRefusal({ call, uid, platform, accounts })
    return refusal ? refused(refusal) : passed
  }
  if (uid !== 0 && uid === project?.uid || (step === 'start' ? developmentRun({ dev, uid, accounts }) : !service)) return passed
  if (step === 'start') return refused(service ? PROJECT_CODE.notIts : PROJECT_CODE.noUser)
  return uid === service.uid ? { ownServer: true } : { handOver: true }
}

// The main checkout of the project that holds `folder`, read without Git: Git would run what a project's configuration
// names, here with administrator rights.
async function projectFolder(folder) {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    const entry = path.join(at, '.git'), found = await lstat(entry).catch(() => null)
    if (found?.isDirectory()) return at
    if (found?.isFile()) {
      const link = (await readFile(entry, 'utf8')).match(/^gitdir: (.+)$/m)?.[1]
      return (link && path.resolve(at, link).match(/^(.*)\/\.git\/worktrees\/[^/]+$/)?.[1]) || at
    }
    if (at === path.dirname(at)) return null
  }
}

// `preview list` and `preview stop` for the owner: they only ask the running server.
async function serverPreviews([step, ...args], { t, load = loadModule, env = process.env, stdout = process.stdout, now }) {
  let parsed
  try { parsed = parseArgs({ args, options: { target: { type: 'string' }, json: { type: 'boolean' }, ...(step === 'stop' && { landed: { type: 'boolean' } }) }, allowPositionals: step === 'stop' }) }
  catch (error) { throw new SkillPackageError(error.message) }
  const { values, positionals: [wanted] } = parsed
  const root = await projectFolder(values.target ?? process.cwd())
  if (!root) throw new SkillPackageError(t('Run this in a project folder.', '프로젝트 폴더에서 실행하세요.'))
  const { previewList, previewsOf, stopLanded, withdraw } = await load('./publish-preview-sources.mjs')
  const print = (value, text) => { stdout.write(`${values.json ? JSON.stringify(value) : text}\n`) }
  if (values.landed) {
    const { text, ...result } = await stopLanded(root, [wanted], t, { env })
    return print(result, text)
  }
  const previews = await previewsOf(root, { env })
  if (step === 'list') {
    const list = previewList(previews, t, now)
    return print(list.previews, list.text)
  }
  const found = previews.find(({ id }) => id === wanted) ?? previews.find(({ kind, name }) => kind === 'branch' && name === wanted)
  if (!found) throw new SkillPackageError(t(`This project has no open preview ${wanted ?? ''}.`, `이 프로젝트에 열린 미리보기 ${wanted ?? ''}가 없습니다.`))
  if (!await withdraw({ root, id: found.id }, { env })) throw new SkillPackageError(t(`The server did not close ${wanted}.`, `서버가 ${wanted}를 닫지 못했습니다.`))
  print(found, t(`Closed: ${found.name}`, `닫음: ${found.name}`))
}

// Runs a command whose module may be missing from this build.
export async function runModule(label, { module, run }, args, load = loadModule) {
  const loaded = await load(module)
  if (loaded) return loaded[run](...args)
  process.stderr.write(`${label}: not available in this build\n`)
  process.exitCode = 1
}

// The server's users of this machine, which are its host (WEB-57). Only Linux has them.
const usersHere = ({ call, platform = process.platform } = {}) => platform === 'linux' ? inspectUsers({ call }) : { service: null, problems: [], absent: true }

// The record of a server of the caller's own that runs, or null. A process recorded before the last boot is gone, even
// when its pid is in use again: the same test keeps a second server from starting (src/web-server.mjs).
async function ownServer(env) {
  const server = await readFile(serverFile(env), 'utf8').then(text => JSON.parse(text)).catch(() => null)
  return processAlive(server?.pid) && !(Date.parse(server.startedAt) < Date.now() - uptime() * 1000) ? server : null
}

// Whether a command that needs a server can be answered here. A declared development run counts as a host.
async function hasServer({ env, dev, uid = process.getuid?.(), ...machine }) {
  if (await ownServer(env)) return true
  const accounts = await usersHere(machine)
  return Boolean(accounts.service) || developmentRun({ dev, uid, accounts })
}

// `gusta web` with no command: until the screen on this computer exists it shows the server there is and starts none
// (WEB-57). Only a host is asked through systemd, which knows nothing of a server that `serve` started.
async function showServer({ t, deps }) {
  const { env = process.env, stdout = process.stdout, serviceUser: { platform = process.platform } = {} } = deps
  if ((await usersHere(deps.serviceUser)).service) return runModule('gusta web', WEB_COMMANDS.setup, ['web', [], deps], deps.load)
  const server = await ownServer(env)
  if (server) {
    const { devices } = await callLocal('/local/devices', undefined, { env })
    const { host, port } = server.control, address = `http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`
    stdout.write(t(`Your server runs at ${address}\nPaired devices: ${devices.length}\n`, `내 서버 실행 중: ${address}\n연결된 기기: ${devices.length}\n`))
    return
  }
  stdout.write(platform === 'linux'
    ? t('The screen on this computer is not ready yet. For an always-on server that you use from your phone, run gusta vps.\n', '이 컴퓨터에서 여는 화면은 아직 준비되지 않았습니다. 늘 켜 두고 휴대폰으로 쓰는 서버는 gusta vps로 만드세요.\n')
    : t('The screen on this computer is not ready yet. To try the server here, run gusta web serve.\n', '이 컴퓨터에서 여는 화면은 아직 준비되지 않았습니다. 서버를 여기서 써 보려면 gusta web serve를 실행하세요.\n'))
  process.exitCode = 1
}

const serverMissing = (command, { t, platform = process.platform }) => new SkillPackageError(platform === 'linux'
  ? t(`${command} needs a server, and this machine has none. Set one up with gusta vps.`, `${command} 명령에는 서버가 필요한데 이 기기에는 없습니다. gusta vps로 서버를 만드세요.`)
  : t(`${command} needs a server, and none runs here. Start one with gusta web serve, then run this in another terminal.`, `${command} 명령에는 서버가 필요한데 여기서 실행 중인 서버가 없습니다. gusta web serve로 시작한 뒤 다른 터미널에서 다시 실행하세요.`))

// `word` is the command word that was typed: `gusta web`, `gusta vps` or the alias, which means `gusta vps` (WEB-57).
export async function webCLI(args, { word = 'vps', ...deps } = {}) {
  const [command = 'setup', ...rest] = args
  const t = translator(await readUiLanguage())
  if (word === 'web' && !args.length) return showServer({ t, deps })
  if (['help', '-h', '--help'].includes(command)) {
    process.stdout.write(helpText(t))
    return
  }
  if (!Object.hasOwn(WEB_COMMANDS, command)) {
    const known = Object.keys(WEB_COMMANDS).join(', ')
    throw new SkillPackageError(t(`Unknown command: gusta ${word} ${command}. Use one of: ${known}`, `알 수 없는 명령입니다: gusta ${word} ${command}. 사용할 수 있는 명령: ${known}`))
  }
  const env = deps.env ?? process.env, dev = readEnv(env, ENV.dev) === '1'
  // Before anything asks which account may run the command.
  if (!WEB_COMMANDS[command].anywhere && !await hasServer({ env, dev, ...deps.serviceUser })) throw serverMissing(command, { t, ...deps.serviceUser })
  const preview = command === 'preview' ? await previewRoute(rest[0], { t, dev, ...deps.serviceUser }) : {}
  const handOver = Object.hasOwn(LOCAL_COMMANDS, command) ? LOCAL_COMMANDS[command] : preview.handOver && {}
  if (handOver && await handToServiceUser(args, { ...handOver, ...deps.serviceUser })) return
  const refused = command === 'serve' ? await serveRefusal({ dev, ...deps.serviceUser }) : preview.refused
  if (refused) throw new SkillPackageError(refused)
  if (preview.ownServer) return serverPreviews(rest, { t, ...deps })
  // The preview command gets the answer too, for the core that its start serves with.
  return runModule(`gusta ${word} ${command}`, WEB_COMMANDS[command], [command, rest, command === 'preview' ? { ...deps, check: preview } : deps], deps.load)
}

function notRunning(t) {
  const error = new SkillPackageError(t(
    'The server is not running. Start it with gusta vps start, or gusta vps serve in this terminal.',
    '서버가 실행 중이 아닙니다. gusta vps start로 시작하거나 이 터미널에서 gusta vps serve를 실행하세요.',
  ))
  error.code = 'WEB_NOT_RUNNING'
  return error
}

// `::` and `::ffff:0.0.0.0` have many spellings. URL reduces them to one, but does not take a zone (`%eth0`).
function isAllInterfaces(host) {
  const address = isIP(host) === 6 ? new URL(`http://[${host.split('%')[0]}]`).hostname : host
  return ['0.0.0.0', '[::]', '[::ffff:0:0]'].includes(address)
}

// The recorded address of the control listener, or null when the token must not be sent to it.
function controlEndpoint(control) {
  const { host, port } = control ?? {}
  if (typeof host !== 'string' || !isIP(host) || isAllInterfaces(host)) return null
  return Number.isInteger(port) && port > 0 && port < 65536 ? { host, port } : null
}

// Calls a /local/ route of the running server: GET without a body, POST with one. Returns its JSON.
// The token goes straight to the recorded IP literal. An own agent never uses a proxy, node:http follows
// no redirect, and unlike the global fetch it refuses no port.
// There is no default time limit, because adding a project can clone for minutes. A caller that must not
// wait for a hung server passes a `signal`, such as AbortSignal.timeout(ms).
export async function callLocal(path, body, { env = process.env, request = http.request, signal } = {}) {
  const t = translator(await readUiLanguage())
  let server
  try { server = JSON.parse(await readFile(serverFile(env), 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') throw notRunning(t)
    if (!(error instanceof SyntaxError)) throw error
  }
  const endpoint = controlEndpoint(server?.control)
  if (!endpoint || typeof server.localToken !== 'string' || !server.localToken) {
    throw new SkillPackageError(t(
      `${serverFile(env)} has no local token or no usable control address. Restart the server.`,
      `${serverFile(env)}에 로컬 토큰이나 쓸 수 있는 제어 주소가 없습니다. 서버를 다시 시작하세요.`,
    ))
  }
  const options = {
    ...endpoint,
    path,
    method: body === undefined ? 'GET' : 'POST',
    headers: { [LOCAL_TOKEN_HEADER]: server.localToken, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    agent: new http.Agent(),
    signal,
  }
  let response
  try {
    response = await new Promise((resolve, reject) => {
      request(options, resolve).on('error', reject).end(body === undefined ? undefined : JSON.stringify(body))
    })
  } catch (error) {
    // The file outlives a server that was killed.
    if (error.code === 'ECONNREFUSED') throw notRunning(t)
    throw error
  }
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  let result = null
  try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* The status decides. */ }
  if (response.statusCode < 200 || response.statusCode > 299) {
    throw new SkillPackageError(result?.error ?? t(`The server refused ${path} (${response.statusCode}).`, `서버가 ${path} 요청을 거절했습니다 (${response.statusCode}).`))
  }
  return result
}
