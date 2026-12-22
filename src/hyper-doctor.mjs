import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { promisify, parseArgs } from 'node:util'
import { agentCatalog } from './agent-catalog.mjs'
import { CLIENT_DIST } from './hyper-contract.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const exec = promisify(execFile)
async function run(command, args, { env, cwd }) {
  try {
    const { stdout, stderr } = await exec(command, args, { env, cwd, timeout: 10000 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

// External probes are injectable; no command here starts an agent session.
export async function inspect({ env = process.env, deps = {} } = {}) {
  const root = deps.root ?? process.cwd(), platform = deps.platform ?? process.platform
  const call = deps.call ?? ((command, args) => run(command, args, { env, cwd: root }))
  const catalog = deps.catalog ?? agentCatalog
  const settings = deps.settings ?? Object.fromEntries(effectiveSettings(null, null, await readGlobalSettings()).settings.map(({ key, value }) => [key, value]))
  const language = deps.language ?? await readUiLanguage(), t = translator(language)
  const rows = []
  const row = (id, status, en, ko) => rows.push({ id, status, next: t(en, ko) })
  const nodeOK = Number((deps.nodeVersion ?? process.versions.node).split('.')[0]) >= 20
  row('node', nodeOK ? 'ready' : 'missing', nodeOK ? 'Node.js is ready.' : 'Install Node.js 20 or newer.', nodeOK ? 'Node.js가 준비되었습니다.' : 'Node.js 20 이상을 설치하세요.')
  const git = await call('git', ['--version'])
  row('git', git.code === 0 ? 'ready' : 'missing', git.code === 0 ? 'Git is ready.' : 'Install Git.', git.code === 0 ? 'Git이 준비되었습니다.' : 'Git을 설치하세요.')
  const agents = await catalog({ env, targetRoot: root }, { ...(deps.call ? { call: deps.call } : {}), agents: settings.agents, route: settings['agents-route'], limits: async () => null })
  for (const agent of agents.tools) {
    row(`${agent.tool}-installed`, agent.installed ? 'ready' : 'missing', agent.installed ? `${agent.tool} is installed.` : `Install ${agent.tool}.`, agent.installed ? `${agent.tool} 설치됨.` : `${agent.tool}을 설치하세요.`)
    row(`${agent.tool}-auth`, agent.loggedIn === true ? 'ready' : 'owner-only', agent.loggedIn === true ? `${agent.tool} is signed in.` : `Owner: sign in to ${agent.tool}.`, agent.loggedIn === true ? `${agent.tool} 로그인됨.` : `소유자: ${agent.tool}에 로그인하세요.`)
  }
  if (platform === 'linux') {
    const systemd = await call('systemctl', ['--user', 'show-environment'])
    row('systemd', systemd.code === 0 ? 'ready' : 'missing', systemd.code === 0 ? 'User services are reachable.' : 'Enable and start the systemd user service manager.', systemd.code === 0 ? '사용자 서비스에 연결됩니다.' : 'systemd 사용자 서비스 관리자를 활성화하고 시작하세요.')
    const linger = await call('loginctl', ['show-user', String(deps.uid ?? process.getuid?.() ?? ''), '--property=Linger', '--value'])
    const enabled = linger.code === 0 && linger.stdout.trim() === 'yes'
    row('linger', enabled ? 'ready' : 'missing', enabled ? 'Lingering is enabled.' : 'Enable lingering with loginctl enable-linger for this user.', enabled ? 'lingering이 활성화되었습니다.' : '이 사용자에게 loginctl enable-linger를 실행하세요.')
  } else row('systemd', 'ready', 'User services are unsupported here; use gusta hyper serve.', '이 시스템은 사용자 서비스를 지원하지 않습니다. gusta hyper serve를 사용하세요.')
  const canAccess = deps.access ?? access
  const available = async (file, mode) => { try { await canAccess(file, mode); return true } catch { return false } }
  const client = await available(CLIENT_DIST, constants.R_OK)
  row('client', client ? 'ready' : 'missing', client ? 'The built client is present.' : 'Install a GUSTA package containing the built hyper client.', client ? '빌드된 클라이언트가 있습니다.' : '빌드된 hyper 클라이언트가 포함된 GUSTA 패키지를 설치하세요.')
  const writable = await available(root, constants.W_OK)
  row('root', writable ? 'ready' : 'missing', writable ? 'The root folder is writable.' : 'Make the root folder writable by this user.', writable ? '루트 폴더에 쓸 수 있습니다.' : '이 사용자가 루트 폴더에 쓸 수 있게 설정하세요.')
  row('git-auth', 'owner-only', 'Owner: sign in with gh auth login or configure an SSH key for the Git host.', '소유자: gh auth login으로 로그인하거나 Git 호스트의 SSH 키를 설정하세요.')
  for (const [key, en, ko] of [ ['hyper-hosts', 'join the private network and run gusta config set --global hyper-hosts <name> with its HTTPS host name', '사설 네트워크에 연결하고 gusta config set --global hyper-hosts <name>으로 HTTPS 호스트 이름을 설정하세요'], ['hyper-preview-base', 'point a wildcard name to the preview port and run gusta config set --global hyper-preview-base <name>', '와일드카드 이름을 미리보기 포트로 연결하고 gusta config set --global hyper-preview-base <name>을 실행하세요'] ]) {
    const configured = settings[key] && settings[key] !== '-'
    row(key, configured ? 'ready' : 'owner-only', configured ? `${key} is configured.` : `Owner: ${en}.`, configured ? `${key} 설정됨.` : `소유자: ${ko}.`)
  }
  return rows
}

export async function doctorCLI(_command, args, deps = {}) {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } })
  const rows = await inspect({ env: deps.env, deps })
  if (values.json) process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`)
  else for (const row of [...rows].sort((a, b) => (a.status === 'missing' ? 0 : 1) - (b.status === 'missing' ? 0 : 1))) process.stdout.write(`${row.status}: ${row.id} — ${row.next}\n`)
  if (rows.some(row => row.status === 'missing')) process.exitCode = 1
}
