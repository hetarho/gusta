import dns from 'node:dns/promises'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { SkillPackageError } from './errors.mjs'
import { HYPER_COMMANDS, LOCAL_TOKEN_HEADER, loadModule, serverFile } from './hyper-contract.mjs'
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
`

// Runs a command whose module may be missing from this build.
export async function runModule(label, { module, run }, args, load = loadModule) {
  const loaded = await load(module)
  if (loaded) return loaded[run](...args)
  process.stderr.write(`${label}: not available in this build\n`)
  process.exitCode = 1
}

export async function hyperCLI(args, deps = {}) {
  const [command, ...rest] = args
  const t = translator(await readUiLanguage())
  if (!command || ['help', '-h', '--help'].includes(command)) {
    process.stdout.write(t(HELP_EN, HELP_KO))
    return
  }
  if (!Object.hasOwn(HYPER_COMMANDS, command)) {
    const known = Object.keys(HYPER_COMMANDS).join(', ')
    throw new SkillPackageError(t(`Unknown command: gusta hyper ${command}. Use one of: ${known}`, `알 수 없는 명령입니다: gusta hyper ${command}. 사용할 수 있는 명령: ${known}`))
  }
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

// The one address the control listener is bound to. Another process can hold the same port on any other
// address. A host name is looked up the way server.listen does: its first address only.
async function controlOrigin(control, lookup) {
  if (typeof control?.host !== 'string' || !control.host || !control.port) return null
  const { address, family } = await lookup(control.host)
  if (/^[0:.]+$/.test(address)) return null
  return `http://${family === 6 ? `[${address}]` : address}:${control.port}`
}

// The part of fetch that callLocal needs. The global fetch may send the token through HTTP_PROXY and
// refuses some ports that hyper-port allows. An own agent never uses a proxy, and nothing follows a redirect.
async function directFetch(url, { method, headers, body }) {
  const response = await new Promise((resolve, reject) => {
    http.request(url, { method, headers, agent: new http.Agent() }, resolve).on('error', reject).end(body)
  })
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  return {
    ok: response.statusCode >= 200 && response.statusCode < 300,
    status: response.statusCode,
    json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
  }
}

// Calls a /local/ route of the running server: GET without a body, POST with one. Returns its JSON.
export async function callLocal(path, body, { env = process.env, fetch = directFetch, lookup = dns.lookup } = {}) {
  const t = translator(await readUiLanguage())
  let server
  try { server = JSON.parse(await readFile(serverFile(env), 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') throw notRunning(t)
    if (!(error instanceof SyntaxError)) throw error
  }
  const origin = await controlOrigin(server?.control, lookup)
  if (!server?.localToken || !origin) {
    throw new SkillPackageError(t(
      `${serverFile(env)} has no local token or control address. Restart the hyper orchestrator.`,
      `${serverFile(env)}에 로컬 토큰이나 제어 주소가 없습니다. hyper orchestrator를 다시 시작하세요.`,
    ))
  }
  let response
  try {
    response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      // The control plane accepts `localhost` as a host name whatever address it is bound to.
      headers: { host: `localhost:${server.control.port}`, [LOCAL_TOKEN_HEADER]: server.localToken, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch (error) {
    // The file outlives a server that was killed.
    if (error.code === 'ECONNREFUSED') throw notRunning(t)
    throw error
  }
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    throw new SkillPackageError(result?.error ?? t(`The hyper orchestrator refused ${path} (${response.status}).`, `hyper orchestrator가 ${path} 요청을 거절했습니다 (${response.status}).`))
  }
  return result
}
