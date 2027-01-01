import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { networkInterfaces } from 'node:os'
import { promisify, parseArgs } from 'node:util'
import { agentCatalog } from './agent-catalog.mjs'
import { CLIENT_DIST, loadModule } from './web-contract.mjs'
import { networkStatus } from './host-network.mjs'
import { containerStatus } from './host-containers.mjs'
import { portListing } from './publish-live-units.mjs'
import { connectedSites } from './publish-sites.mjs'
import { findBrowser } from './page-pictures.mjs'
import { HOST_RUNTIME, HOST_USERS } from './host-users.mjs'
import { effectiveSettings, globalSettingsFile, handWrittenLines, lineWarning, readGlobalSettings, SETTINGS } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const exec = promisify(execFile)
// The caller's own Git host settings: runuser would carry them over to the project user.
const CALLER_GIT_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME']
// Lists public key names only; no credential file is read.
const SSH_KEY = ['sh', '-c', 'ls "$HOME"/.ssh/*.pub']
// GitHub's client, as https://cli.github.com/manual/gh_auth_login and .../gh_auth_setup-git describe it (read 2026-12-23).
// `--web` prints a one-time code and an address that open on any device. Without a browser here it goes on waiting.
// The second command makes Git use that sign-in.
export const GIT_HOST = {
  present: ['gh', '--version'],
  signIn: ['gh', 'auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'],
  useInGit: ['gh', 'auth', 'setup-git', '--hostname', 'github.com'],
}
async function run(command, args, { env, cwd }) {
  try {
    const { stdout, stderr } = await exec(command, args, { env, cwd, timeout: 10000 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

// Calls the package version reader of the version that `executable` starts (null: the server's first copy) as the
// project user, through `access` (projectAccess). Throws why it cannot. Without the two users nothing is checked.
export async function checkProjectRuntime({ access, executable, version, ...options }) {
  const from = executable ? path.dirname(path.dirname(executable)) : path.join(path.dirname(HOST_RUNTIME.bin), 'gusta')
  const users = await access({ ...options, from })
  if (!users) return false
  const refuse = why => { throw new Error(`${HOST_USERS.project} cannot load the running version from ${users.copy}: ${why.replaceAll(/\s+/g, ' ').slice(0, 300)}`) }
  let found
  try { found = (await users.invoke('./package-info.mjs', 'getPackageInfo'))?.version }
  catch (error) { refuse(error.message) }
  // The answer is the project user's data: it is only compared.
  if (version && found !== version) refuse(`the copy is not version ${version}.`)
  return true
}

// External probes are injectable; no command here starts an agent session.
export async function inspect({ env = process.env, deps = {} } = {}) {
  const root = deps.root ?? process.cwd(), platform = deps.platform ?? process.platform
  const call = deps.call ?? deps.run ?? ((command, args) => run(command, args, { env, cwd: root }))
  const uid = deps.uid ?? process.getuid?.()
  const users = 'users' in deps ? deps.users : await loadModule('./host-users.mjs')
  const catalog = deps.catalog ?? agentCatalog
  const saved = deps.settings ? null : await readGlobalSettings()
  const settings = deps.settings ?? Object.fromEntries(effectiveSettings(null, null, saved).settings.map(({ key, value }) => [key, value]))
  const language = deps.language ?? await readUiLanguage(), t = translator(language)
  const rows = []
  const row = (id, status, en, ko, more) => rows.push({ id, status, next: t(en, ko), ...more })
  const nodeOK = Number((deps.nodeVersion ?? process.versions.node).split('.')[0]) >= 20
  row('node', nodeOK ? 'ready' : 'missing', nodeOK ? 'Node.js is ready.' : 'Install Node.js 20 or newer.', nodeOK ? 'Node.js가 준비되었습니다.' : 'Node.js 20 이상을 설치하세요.')
  const git = await call('git', ['--version'])
  row('git', git.code === 0 ? 'ready' : 'missing', git.code === 0 ? 'Git is ready.' : 'Install Git.', git.code === 0 ? 'Git이 준비되었습니다.' : 'Git을 설치하세요.')
  const agents = await catalog({ env, targetRoot: root }, { ...(deps.call ? { call: deps.call } : {}), ...(deps.place ? { place: deps.place } : {}), agents: settings.agents, route: settings['agents-route'], limits: async () => null })
  const installed = agents.tools.filter(agent => agent.installed)
  const signedIn = agent => agent.loggedIn === true || agent.accounts?.some(account => account.loggedIn === true)
  const anySignedIn = installed.some(signedIn)
  row('agent-tool', installed.length ? 'ready' : 'missing', installed.length ? 'An agent tool is installed.' : 'Install one agent tool: claude, codex or agy.', installed.length ? '에이전트 도구가 설치되어 있습니다.' : '에이전트 도구(claude, codex, agy) 중 하나를 설치하세요.')
  row('agent-sign-in', anySignedIn ? 'ready' : 'owner-only', anySignedIn ? 'An agent tool is signed in.' : 'Owner: sign in to one installed agent tool.', anySignedIn ? '에이전트 도구에 로그인되어 있습니다.' : '소유자: 설치한 에이전트 도구 하나에 로그인하세요.')
  for (const agent of installed) row(`agent-${agent.tool}`, 'ready', `${agent.tool} is installed${signedIn(agent) ? ' and signed in' : ''}.`, `${agent.tool} 설치됨${signedIn(agent) ? ', 로그인됨' : ''}.`)
  if (platform === 'linux') {
    const systemd = await call('systemctl', ['--user', 'show-environment'])
    row('systemd', systemd.code === 0 ? 'ready' : 'missing', systemd.code === 0 ? 'User services are reachable.' : 'Enable and start the systemd user service manager.', systemd.code === 0 ? '사용자 서비스에 연결됩니다.' : 'systemd 사용자 서비스 관리자를 활성화하고 시작하세요.')
    const linger = await call('loginctl', ['show-user', String(uid ?? ''), '--property=Linger', '--value'])
    const enabled = linger.code === 0 && linger.stdout.trim() === 'yes'
    row('linger', enabled ? 'ready' : 'missing', enabled ? 'Lingering is enabled.' : 'Enable lingering with loginctl enable-linger for this user.', enabled ? 'lingering이 활성화되었습니다.' : '이 사용자에게 loginctl enable-linger를 실행하세요.')
  } else row('systemd', 'ready', 'User services are unsupported here; use gusta vps serve.', '이 시스템은 사용자 서비스를 지원하지 않습니다. gusta vps serve를 사용하세요.')
  if (platform === 'linux') {
    // An older ss refuses the option even when nothing uses the port.
    const [command, ...args] = portListing(1), listed = (await call(command, args)).code === 0
    row('port-owner', listed ? 'ready' : 'missing', listed ? 'The server can tell whose the port of a hosted product is.' : 'Install or update the system package iproute2 (iproute on Fedora), so that ss with its --cgroup option is on PATH. Until then no hosted product is published or answers.',
      listed ? '호스팅한 제품의 포트가 누구 것인지 확인할 수 있습니다.' : '시스템 패키지 iproute2(Fedora에서는 iproute)를 설치하거나 업데이트해 --cgroup 옵션이 있는 ss가 PATH에 있게 하세요. 그 전에는 호스팅한 제품을 게시할 수 없고 제품 주소가 응답하지 않습니다.')
    await pictureRows({ call, find: deps.findBrowser ?? findBrowser, env, row })
  }
  const canAccess = deps.access ?? access
  const available = async (file, mode) => { try { await canAccess(file, mode); return true } catch { return false } }
  const client = await available(CLIENT_DIST, constants.R_OK)
  row('client', client ? 'ready' : 'missing', client ? 'The built client is present.' : 'Install a GUSTA package containing the built web client.', client ? '빌드된 클라이언트가 있습니다.' : '빌드된 웹 클라이언트가 포함된 GUSTA 패키지를 설치하세요.')
  const writable = await available(root, constants.W_OK)
  row('root', writable ? 'ready' : 'missing', writable ? 'The root folder is writable.' : 'Make the root folder writable by this user.', writable ? '루트 폴더에 쓸 수 있습니다.' : '이 사용자가 루트 폴더에 쓸 수 있게 설정하세요.')
  const accounts = platform === 'linux' ? await users?.inspectUsers({ call }) : null
  if (platform === 'linux') userRows({ found: accounts, users, row })
  if (accounts?.service && accounts.project && !accounts.problems.length) {
    const problem = await users.profilesProblem({ call, uid })
    row('account-profiles', problem ? 'missing' : 'ready', problem?.en ?? 'Project sessions can use the signed-in accounts.', problem?.ko ?? '프로젝트 세션이 로그인된 계정을 쓸 수 있습니다.')
    // Only the service user reaches the project user as the server does; `gusta vps doctor` is handed to it.
    if (uid === accounts.service.uid) await runtimeRow({ env, deps, call, uid, platform, users, row })
  }
  const hosts = settings['web-hostnames'] && settings['web-hostnames'] !== '-' ? settings['web-hostnames'].split(',').map(name => name.trim()).filter(Boolean) : null
  // The server reads the settings of the service user, not those of the owner who types this. The server's first copy can
  // be of a version that knows the former key alone (ARCH-42).
  const setHosts = accounts?.service
    ? `sudo -H -u ${users.HOST_USERS.service} -- ${users.HOST_RUNTIME.gusta} config set --global ${SETTINGS['web-hostnames'].stored} <name>`
    : 'gusta config set --global web-hostnames <name>'
  await networkRow({ call, hosts, row, resolve: deps.resolve ?? (name => lookup(name, { all: true })), interfaces: deps.interfaces ?? networkInterfaces })
  // The first run installs the packages. Preparing them for the project user waits for an allowed request.
  const runtime = (await call('docker', ['--version'])).code === 0
    && (platform !== 'linux' || (await call('which', ['dockerd-rootless-setuptool.sh'])).code === 0)
  row('container-runtime', runtime ? 'ready' : 'missing', runtime ? 'The container runtime is installed.' : "Install Docker with its command line client and rootless extras (docker-ce, docker-ce-cli, docker-ce-rootless-extras from Docker's official package source), so that dockerd-rootless-setuptool.sh is on PATH.", runtime ? '컨테이너 런타임이 설치되어 있습니다.' : 'Docker와 CLI, rootless 추가 패키지(Docker 공식 저장소의 docker-ce, docker-ce-cli, docker-ce-rootless-extras)를 설치해 dockerd-rootless-setuptool.sh가 PATH에 있게 하세요.')
  let containers
  try { containers = await (deps.containerStatus ?? containerStatus)({ call, users, uid }) }
  catch (error) { containers = { ready: false, missing: [error.message] } }
  const detail = containers.missing.join(', ')
  // Preparing containers is due only after an approved container request (WEB-18).
  row('containers', containers.ready ? 'ready' : 'owner-only', containers.ready ? 'Rootless containers are ready.' : `After an approved container request, run gusta vps containers prepare. Missing: ${detail}`, containers.ready ? 'rootless 컨테이너가 준비되었습니다.' : `컨테이너 요청을 허용한 뒤 gusta vps containers prepare를 실행하세요. 필요: ${detail}`, containers.ready ? {} : { later: true })
  await gitRows({ call, platform, users, uid, row })
  row('web-hostnames', hosts ? 'ready' : 'owner-only', hosts ? 'web-hostnames is configured.' : `Owner: join the private network and run ${setHosts} with its HTTPS host name.`, hosts ? 'web-hostnames 설정됨.' : `소유자: 사설 네트워크에 연결하고 ${setHosts} 명령으로 HTTPS 호스트 이름을 설정하세요.`)
  // Off is as good as on, so this row is always ready (WEB-30).
  const outside = settings['publish-external-hostname'] ?? '-'
  const connected = outside !== '-' && (await (deps.connectedSites ?? connectedSites)({ env, settings })).external
  row('external-access', 'ready', ...(outside === '-' ? ['External access is off.', '외부 접속이 꺼져 있습니다.']
    : connected ? [`External access is connected under ${outside}.`, `외부 접속이 ${outside}에 연결되어 있습니다.`]
      : [`External access uses ${outside}, set by hand. Its channel is your own.`, `외부 접속은 직접 설정한 ${outside}을(를) 씁니다. 채널은 소유자가 관리합니다.`]))
  // Such a line never stops the server. The owner settles it by saving the setting again.
  for (const line of handWrittenLines(saved, globalSettingsFile())) rows.push({ id: `setting-${line.key}`, status: 'owner-only', next: lineWarning(line, t) })
  return rows
}

// What the pictures of a product need (ARCH-59). findBrowser passes over a snap launcher.
async function pictureRows({ call, find, env, row }) {
  const browser = await find(env), answers = browser !== null && (await call(browser, ['--version'])).code === 0
  row('page-browser', answers ? 'ready' : 'missing', answers ? 'A browser for pictures of products is installed.' : "Install google-chrome-stable from Google's package source (https://dl.google.com/linux/chrome/deb/), or elsewhere a chromium package that is no snap. Until then products are judged from their code alone.",
    answers ? '제품 화면을 찍을 브라우저가 설치되어 있습니다.' : 'Google 패키지 저장소(https://dl.google.com/linux/chrome/deb/)에서 google-chrome-stable을 설치하세요. 다른 환경에서는 snap이 아닌 chromium 패키지도 됩니다. 그 전에는 코드만 보고 제품을 판단합니다.')
  const fonts = await call('fc-list', [':lang=ko']), korean = fonts.code === 0 && fonts.stdout.trim() !== ''
  row('korean-font', korean ? 'ready' : 'missing', korean ? 'A Korean font is installed.' : 'Install the system packages fonts-noto-cjk and fontconfig (for fc-list). Until then Korean text on a picture is empty boxes.',
    korean ? '한글 글꼴이 설치되어 있습니다.' : '시스템 패키지 fonts-noto-cjk와 fontconfig(fc-list)를 설치하세요. 그 전에는 화면 사진의 한글이 빈 네모로 나옵니다.')
}

async function runtimeRow({ env, deps, call, uid, platform, users, row }) {
  // This command may run from the first copy, so the version the server runs is read from its stable command.
  const { selectedVersion } = await import('./host-service.mjs')
  try {
    const selected = await selectedVersion(env, deps.readlink)
    const checked = await checkProjectRuntime({ access: deps.projectAccess ?? users.projectAccess, executable: selected?.executable ?? null, version: selected?.version,
      env, uid, platform, ...((deps.call ?? deps.run) && { call }) })
    if (checked) row('project-runtime', 'ready', 'The project user can load the running version.', '프로젝트 사용자가 실행 중인 버전을 읽을 수 있습니다.')
  } catch (error) {
    row('project-runtime', 'missing', `${error.message} Run gusta vps stop, then gusta vps start: the start renews the copy.`,
      `프로젝트 사용자가 실행 중인 버전을 읽지 못합니다. gusta vps stop 다음 gusta vps start를 실행하면 사본을 갱신합니다. ${error.message}`)
  }
}

function userRows({ found, users, row }) {
  if (found?.problems.length) {
    for (const id of ['service-user', 'project-user']) row(id, 'missing', found.problems.map(problem => problem.en).join(' '), found.problems.map(problem => problem.ko).join(' '))
    return
  }
  const absent = found ? ['service', 'project'].filter(role => !found[role]).map(role => users.HOST_USERS[role]) : []
  const ready = Boolean(found) && !absent.length
  const which = absent.length ? ` (${absent.join(', ')})` : ''
  for (const id of ['service-user', 'project-user']) row(id, ready ? 'ready' : 'missing', ready ? 'Both users of the server exist.' : `Run gusta vps to create the users of the server${which}.`, ready ? '서버의 두 사용자가 있습니다.' : `gusta vps를 실행해 서버 사용자를 만드세요${which}.`)
}

// Whether one of the names resolves to an address of this machine other than loopback, which every machine has.
async function namesThisMachine(names, { resolve, interfaces }) {
  const own = new Set(Object.values(interfaces()).flat().filter(({ internal }) => !internal).map(({ address }) => address))
  const found = await Promise.all(names.map(async name => { try { return await resolve(name) } catch { return [] } }))
  return found.flat().some(({ address }) => own.has(address))
}

async function networkRow({ call, hosts, row, resolve, interfaces }) {
  const { state, link, message } = await networkStatus({ call })
  const add = (status, en, ko) => row('private-network', status, en, ko)
  if (state === 'joined') return add('ready', 'The private network is joined.', '사설 네트워크에 연결되어 있습니다.')
  if (state === 'needs-approval') return link
    ? add('owner-only', `Owner: approve the join of this server: ${link}`, `소유자: 이 서버의 참여를 승인하세요: ${link}`)
    : add('owner-only', 'Owner: run sudo tailscale up and open the link it prints.', '소유자: sudo tailscale up을 실행하고 출력된 링크를 여세요.')
  if (state === 'absent' && hosts) return await namesThisMachine(hosts, { resolve, interfaces })
    ? add('ready', 'Your own private network is used, under the name in web-hostnames.', '소유자가 직접 설정한 사설망을 web-hostnames의 이름으로 씁니다.')
    : add('owner-only', `Owner: no name in web-hostnames (${hosts.join(', ')}) leads to this server. Check the names, or install Tailscale. A proxy on another machine works as it is.`, `소유자: web-hostnames의 이름(${hosts.join(', ')})이 이 서버의 주소로 풀리지 않습니다. 이름을 확인하거나 Tailscale을 설치하세요. 다른 기기의 프록시를 쓴다면 그대로 둬도 됩니다.`)
  if (state === 'absent') return add('missing', 'Install Tailscale. With another private network set up by hand, set web-hostnames instead.', 'Tailscale을 설치하세요. 다른 사설망을 직접 설정했다면 대신 web-hostnames를 설정하세요.')
  const why = message.replaceAll(/\s+/g, ' ')
  return add('missing', `Connect the private network with sudo tailscale up. ${why}`, `sudo tailscale up으로 사설 네트워크를 연결하세요. ${why}`)
}

// Git host credentials belong to the project user; only a platform without that user probes the caller.
async function gitRows({ call, platform, users, uid, row }) {
  const linux = platform === 'linux'
  const asProject = async (argv, options) => linux ? await users?.asProjectUser?.(argv, { call, uid, ...options }) ?? null : argv
  const probe = async argv => {
    const command = await asProject(argv)
    return command && call(command[0], command.slice(1))
  }
  const succeeds = async argv => (await probe(argv))?.code === 0
  const clean = linux ? ['env', ...CALLER_GIT_ENV.flatMap(name => ['-u', name])] : []
  const signedIn = await succeeds([...clean, 'gh', 'auth', 'status']) || await succeeds(SSH_KEY)
  // The caller answers without that user, or when sudo asks for a password first: the client is a system package.
  let version = await probe([...clean, ...GIT_HOST.present])
  if (!version || (version.code !== 0 && version.stderr.startsWith('sudo:'))) version = await call(GIT_HOST.present[0], GIT_HOST.present.slice(1))
  const client = version.code === 0
  if (client) row('git-client', 'ready', 'The GitHub client is installed.', 'GitHub 클라이언트가 설치되어 있습니다.')
  else if (signedIn) row('git-client', 'ready', 'Not needed: the project user has an SSH key.', '필요하지 않습니다. 프로젝트 사용자에게 SSH 키가 있습니다.')
  else row('git-client', 'missing', "Install the GitHub client gh from the system package, or from GitHub's official package source when the system has none.", 'GitHub 클라이언트 gh를 시스템 패키지로 설치하세요. 시스템에 패키지가 없으면 GitHub 공식 패키지 저장소에서 설치하세요.')
  if (signedIn) return row('git-auth', 'ready', 'The Git host sign-in for project work is ready.', '프로젝트 작업용 Git 호스트 로그인이 준비되었습니다.')
  const project = users?.HOST_USERS?.project
  if (!client) {
    const [en, ko] = !linux ? ['this user', '이 사용자'] : project ? [`the user ${project}`, `${project} 사용자`] : ['the project user', '프로젝트 사용자']
    return row('git-auth', 'owner-only', `Owner: install the GitHub client (gh), then run gusta vps doctor again for the sign-in command, or give ${en} an SSH key.`, `소유자: GitHub 클라이언트(gh)를 설치한 뒤 gusta vps doctor를 다시 실행해 로그인 명령을 확인하거나 ${ko}에게 SSH 키를 만드세요.`)
  }
  const login = (await asProject(['gh', 'auth', 'login'], { interactive: true }))?.join(' ') ?? (project ? `sudo -H -u ${project} -- gh auth login` : null)
  if (login) return row('git-auth', 'owner-only', `Owner: sign in to the Git host with ${login}, or give that user an SSH key.`, `소유자: ${login} 명령으로 Git 호스트에 로그인하거나 그 사용자에게 SSH 키를 만드세요.`)
  return row('git-auth', 'owner-only', 'Owner: run gusta vps to create the project user, then gusta vps doctor shows the sign-in command.', '소유자: gusta vps로 프로젝트 사용자를 만든 뒤 gusta vps doctor가 보여 주는 로그인 명령을 실행하세요.')
}

// The rows that stop the server from starting. Without shared sign-ins the lobby still works; only project sessions
// lack an account. Without the Git host's client the server works too: that sign-in can be skipped. So it does
// without telling whose a port is, which only a hosted product needs, and without what pictures of a product need.
const NOT_BLOCKING = ['git-client', 'port-owner', 'page-browser', 'korean-font']
export const blockingRows = rows => agentRows(rows).filter(row => !NOT_BLOCKING.includes(row.id))
// The rows the first run has the agent install. The other two are the server's own to settle, and the start of the
// server renews its copy, so neither stops it.
const NOT_INSTALLED = ['account-profiles', 'project-runtime']
export const agentRows = rows => rows.filter(row => row.status === 'missing' && !NOT_INSTALLED.includes(row.id))
// The rows the owner must act on now: the owner-only ones that are due, and the missing ones the agent never gets.
export function openOwnerRows(rows) {
  const agents = agentRows(rows)
  return rows.filter(row => row.status === 'owner-only' ? !row.later : row.status === 'missing' && !agents.includes(row))
}

export async function doctorCLI(_command, args, deps = {}) {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } })
  const rows = await inspect({ env: deps.env, deps })
  if (values.json) process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`)
  else for (const row of [...rows].sort((a, b) => (a.status === 'missing' ? 0 : 1) - (b.status === 'missing' ? 0 : 1))) process.stdout.write(`${row.status}: ${row.id} — ${row.next}\n`)
  if (rows.some(row => row.status === 'missing')) process.exitCode = 1
}
