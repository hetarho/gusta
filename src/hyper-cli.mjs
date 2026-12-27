import { lstat, readFile } from 'node:fs/promises'
import http from 'node:http'
import { isIP } from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { HYPER_COMMANDS, LOCAL_TOKEN_HEADER, loadModule, serverFile } from './hyper-contract.mjs'
import { HYPER_USERS, developmentRun, handToServiceUser, inspectUsers, serveRefusal } from './hyper-users.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const HELP_EN = `gusta hyper — one always-on server for all your projects, used from your phone

  gusta hyper doctor                      Check what this machine still needs
  gusta hyper start | stop | status       Run the server as a background service
  gusta hyper serve                       Run the server in this terminal
  gusta hyper pair                        Print a one-time code for a new device
  gusta hyper devices                     List or revoke paired devices
  gusta hyper projects                    List the server's projects
  gusta hyper add <git-url|folder>        Add a project
  gusta hyper remove <id|name>            Take a project off the server
  gusta hyper rooms                       Show the state of each project's room
  gusta hyper handover                    Hand a request to a project
  gusta hyper preview <start|stop|list>   Serve a branch preview
  gusta hyper live status                 Show what this project hosts
  gusta hyper setup                       Set up this server step by step, or show its status.
                                          The same as gusta hyper with no command
  gusta hyper request --kind <kind>       Ask the owner for administrator rights
  gusta hyper rights                      List rights requests and record how they ended
  gusta hyper containers                  Prepare containers for project work
  gusta hyper domain                      Connect your own domain for previews
  gusta hyper external                    Connect a host name to reach this server from outside
  gusta hyper screens                     Check and list your own screens
  gusta hyper owner                       Keep, drop or undo a change to your screens
  gusta hyper upgrade                     Try a new GUSTA version beside this one
  gusta hyper tools <status|update>       Show the agent tools' versions, or update those that are behind
  gusta hyper memory                      What the lobby remembers
`

const HELP_KO = `gusta hyper — 모든 프로젝트를 맡아 늘 켜 두고 휴대폰으로 쓰는 서버

  gusta hyper doctor                      이 기기에 더 필요한 것 확인
  gusta hyper start | stop | status       서버를 백그라운드 서비스로 실행
  gusta hyper serve                       이 터미널에서 서버 실행
  gusta hyper pair                        새 기기용 일회용 코드 출력
  gusta hyper devices                     연결된 기기 조회·해제
  gusta hyper projects                    서버의 프로젝트 목록
  gusta hyper add <git-url|folder>        프로젝트 추가
  gusta hyper remove <id|name>            서버에서 프로젝트 빼기
  gusta hyper rooms                       프로젝트 방의 상태
  gusta hyper handover                    프로젝트에 요청 넘기기
  gusta hyper preview <start|stop|list>   브랜치 미리보기 열기
  gusta hyper live status                 이 프로젝트가 호스팅하는 것 보기
  gusta hyper setup                       서버를 단계별로 설정하거나 상태를 표시.
                                          명령 없이 gusta hyper만 실행해도 같습니다
  gusta hyper request --kind <kind>       소유자에게 관리자 권한 요청
  gusta hyper rights                      권한 요청 조회·처리 결과 기록
  gusta hyper containers                  프로젝트용 컨테이너 준비
  gusta hyper domain                      미리보기에 내 도메인 연결
  gusta hyper external                    밖에서 이 서버에 접속할 호스트 이름 연결
  gusta hyper screens                     내가 더한 화면 검사·조회
  gusta hyper owner                       화면 변경을 채택·버리기·되돌리기
  gusta hyper upgrade                     새 GUSTA 버전을 나란히 띄워 확인
  gusta hyper tools <status|update>       에이전트 도구 버전 표시, 뒤처진 도구 업데이트
  gusta hyper memory                      로비가 기억하는 내용
`

// These read the server file, the settings or the records of the server, which belong to the service user.
const LOCAL_COMMANDS = {
  pair: {}, devices: {}, projects: {}, add: {}, remove: {}, rooms: {}, tools: {},
  handover: { fileOption: '--request-file' },
  // It checks the server, not the caller's folder, which the service user may be unable to enter.
  doctor: { withoutCopy: true, cwd: HYPER_USERS.root },
}

// How `gusta hyper preview` runs on this account: {refused: message}, {handOver: true} to the service user,
// {ownServer: true} as the service user, or {} as usual.
// Starting one runs the project's code, so only the project user does, or the caller in a declared development run (ARCH-18).
// Who runs this counts, not what the environment holds: anyone can set a project token there.
async function previewRoute(step, { t, dev, call, uid = process.getuid?.(), platform = process.platform }) {
  if (platform !== 'linux' || !['start', 'list', 'stop'].includes(step)) return {}
  const accounts = await inspectUsers({ call }), { service, project } = accounts
  if (uid !== 0 && uid === project?.uid || (step === 'start' ? developmentRun({ dev, uid, accounts }) : !service)) return {}
  if (step === 'start' && !service) return { refused: t('A preview runs the project\'s code, and this server has no user of its own for that yet. Run gusta hyper first.', '미리보기는 프로젝트의 코드를 실행하는데, 이 서버에는 아직 그 일을 맡을 전용 사용자가 없습니다. 먼저 gusta hyper를 실행하세요.') }
  if (step === 'start') return { refused: t('A preview runs the project\'s code, so only the project\'s own session starts it. Ask for it in the project\'s room.', '미리보기는 프로젝트의 코드를 실행하므로 프로젝트 자신의 세션만 시작합니다. 프로젝트 방에서 요청하세요.') }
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
async function serverPreviews([step, ...args], { t, load = loadModule, env = process.env, stdout = process.stdout }) {
  let parsed
  try { parsed = parseArgs({ args, options: { target: { type: 'string' }, json: { type: 'boolean' } }, allowPositionals: step === 'stop' }) }
  catch (error) { throw new SkillPackageError(error.message) }
  const { values, positionals: [wanted] } = parsed
  const root = await projectFolder(values.target ?? process.cwd())
  if (!root) throw new SkillPackageError(t('Run this in a project folder.', '프로젝트 폴더에서 실행하세요.'))
  const { previewsOf, withdraw } = await load('./hyper-preview-sources.mjs')
  const previews = await previewsOf(root, { env })
  const print = (value, text) => { stdout.write(`${values.json ? JSON.stringify(value) : text}\n`) }
  if (step === 'list') return print(previews, previews.map(({ id, kind, name, url }) => `${id}  ${kind}  ${name}  ${url}`).join('\n') || t('No open previews.', '열린 미리보기가 없습니다.'))
  const found = previews.find(({ id }) => id === wanted) ?? previews.find(({ kind, name }) => kind === 'branch' && name === wanted)
  if (!found) throw new SkillPackageError(t(`This project has no open preview ${wanted ?? ''}.`, `이 프로젝트에 열린 미리보기 ${wanted ?? ''}가 없습니다.`))
  if (!await withdraw({ root, id: found.id }, { env })) throw new SkillPackageError(t(`The hyper orchestrator did not close ${wanted}.`, `hyper orchestrator가 ${wanted}를 닫지 못했습니다.`))
  print(found, t(`Closed: ${found.name}`, `닫음: ${found.name}`))
}

// Runs a command whose module may be missing from this build.
export async function runModule(label, { module, run }, args, load = loadModule) {
  const loaded = await load(module)
  if (loaded) return loaded[run](...args)
  process.stderr.write(`${label}: not available in this build\n`)
  process.exitCode = 1
}

export async function hyperCLI(args, deps = {}) {
  const [command = 'setup', ...rest] = args
  const t = translator(await readUiLanguage())
  if (['help', '-h', '--help'].includes(command)) {
    process.stdout.write(t(HELP_EN, HELP_KO))
    return
  }
  if (!Object.hasOwn(HYPER_COMMANDS, command)) {
    const known = Object.keys(HYPER_COMMANDS).join(', ')
    throw new SkillPackageError(t(`Unknown command: gusta hyper ${command}. Use one of: ${known}`, `알 수 없는 명령입니다: gusta hyper ${command}. 사용할 수 있는 명령: ${known}`))
  }
  const dev = (deps.env ?? process.env).GUSTA_HYPER_DEV === '1'
  const preview = command === 'preview' ? await previewRoute(rest[0], { t, dev, ...deps.serviceUser }) : {}
  const handOver = Object.hasOwn(LOCAL_COMMANDS, command) ? LOCAL_COMMANDS[command] : preview.handOver && {}
  if (handOver && await handToServiceUser(args, { ...handOver, ...deps.serviceUser })) return
  const refused = command === 'serve' ? await serveRefusal({ dev, ...deps.serviceUser }) : preview.refused
  if (refused) throw new SkillPackageError(refused)
  if (preview.ownServer) return serverPreviews(rest, { t, ...deps })
  return runModule(`gusta hyper ${command}`, HYPER_COMMANDS[command], [command, rest, deps], deps.load)
}

function notRunning(t) {
  const error = new SkillPackageError(t(
    'The hyper orchestrator is not running. Start it with gusta hyper start, or gusta hyper serve in this terminal.',
    'hyper orchestrator가 실행 중이 아닙니다. gusta hyper start로 시작하거나 이 터미널에서 gusta hyper serve를 실행하세요.',
  ))
  error.code = 'HYPER_NOT_RUNNING'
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
      `${serverFile(env)} has no local token or no usable control address. Restart the hyper orchestrator.`,
      `${serverFile(env)}에 로컬 토큰이나 쓸 수 있는 제어 주소가 없습니다. hyper orchestrator를 다시 시작하세요.`,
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
    throw new SkillPackageError(result?.error ?? t(`The hyper orchestrator refused ${path} (${response.statusCode}).`, `hyper orchestrator가 ${path} 요청을 거절했습니다 (${response.statusCode}).`))
  }
  return result
}
