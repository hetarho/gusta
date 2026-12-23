import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// The two users of a hyper server (ARCH-18) and the root folder that holds the project clones.
export const HYPER_USERS = { service: 'gusta', project: 'gusta-work', root: '/srv/gusta' }
// Written as the account comment when GUSTA creates the user. Without it the account belongs to someone else.
const MARK = { [HYPER_USERS.service]: 'gusta-hyper-service', [HYPER_USERS.project]: 'gusta-hyper-project' }
export const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const SUDOERS = { file: '/etc/sudoers.d/gusta-hyper', line: `${HYPER_USERS.service} ALL=(ALL) NOPASSWD:ALL` }
// runuser keeps the caller's environment. These would point the other user at the caller's files, session or credentials.
const CALLER_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_CONFIG_DIR', 'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

const exec = promisify(execFile)
export async function run(command, args, { env, timeout = 30000 } = {}) {
  try { return { code: 0, ...await exec(command, args, { env, timeout }) } }
  catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr || error.message } }
}

// {uid, home, managed} of a user of this machine, or null.
async function findUser(name, call) {
  const result = await call('getent', ['passwd', name])
  const [found, , uid, , comment, home] = (result.stdout ?? '').trim().split(':')
  return result.code === 0 && found === name && /^\d+$/.test(uid) ? { uid: Number(uid), home, managed: comment === MARK[name] } : null
}

// {service, project}: the managed users, null when absent or foreign.
// problems: [{en, ko}] that the owner has to settle before either user gets or uses any right (ARCH-18).
export async function inspectUsers({ call = run } = {}) {
  const problems = [], managed = {}
  for (const role of ['service', 'project']) {
    const name = HYPER_USERS[role], user = await findUser(name, call)
    managed[role] = user?.managed ? user : null
    const adopt = `sudo usermod --comment ${MARK[name]} ${name}`
    if (user && !user.managed) problems.push({
      en: `The account ${name} exists and GUSTA did not create it. Rename or remove it, or hand it to GUSTA with ${adopt}.`,
      ko: `${name} 계정이 이미 있고 GUSTA가 만든 것이 아닙니다. 이름을 바꾸거나 지우세요. GUSTA에 맡기려면 ${adopt}을 실행하세요.`,
    })
  }
  const { service, project } = managed
  if (service?.uid === 0 || project?.uid === 0 || (service && service.uid === project?.uid)) problems.push({
    en: `${HYPER_USERS.service} and ${HYPER_USERS.project} need user ids of their own, other than 0.`,
    ko: `${HYPER_USERS.service}와 ${HYPER_USERS.project}에는 0이 아닌 서로 다른 사용자 id가 필요합니다.`,
  })
  if (project) {
    const groups = await call('id', ['-Gn', HYPER_USERS.project])
    const extra = groups.stdout?.trim().split(/\s+/).filter(group => group !== HYPER_USERS.project).join(', ')
    if (groups.code !== 0 || extra) problems.push({
      en: `${HYPER_USERS.project} must be in no group but its own${extra ? `. Remove it from: ${extra}` : ', and its groups could not be read'}.`,
      ko: `${HYPER_USERS.project}는 자기 그룹에만 속해야 합니다${extra ? `. 다음 그룹에서 빼세요: ${extra}` : '. 그룹을 읽지 못했습니다'}.`,
    })
  }
  return { service, project, problems }
}

// A message when the service user cannot run this Node.js or this GUSTA, else null.
// The shell always exits 0, so a refused sudo is not taken for an unreadable install.
export async function unreachableInstall({ call = run, uid } = {}) {
  const [command, ...args] = await asServiceUser(['sh', '-c', '[ -x "$1" ] && [ -r "$2" ] || echo unreachable', 'sh', process.execPath, CLI], { call, uid }) ?? ['false']
  const result = await call(command, args)
  if (result.code !== 0 || result.stdout?.trim() !== 'unreachable') return null
  return `The user ${HYPER_USERS.service} cannot run ${process.execPath} or read ${CLI}. Install Node.js and GUSTA for every user of this server, outside a home folder, and run gusta from there.`
}

// `interactive` lets sudo ask for the caller's own password: for a command that has the terminal or that the owner types.
async function asUser(name, argv, { call = run, uid = process.getuid?.(), interactive = false } = {}, variables = () => []) {
  const user = await findUser(name, call)
  if (!user?.managed) return null
  if (uid === user.uid) return [...argv]
  const set = variables(user)
  return uid === 0
    ? ['runuser', '-u', name, '--', 'env', ...CALLER_ENV.flatMap(key => ['-u', key]), ...set, ...argv]
    : ['sudo', ...(interactive ? [] : ['-n']), '-H', '-u', name, '--', ...(set.length ? ['env', ...set] : []), ...argv]
}

// Both return the argument list that runs `argv` as that user, or null when GUSTA's user does not exist.
// The runtime folder lets systemctl --user reach the service user's manager.
export const asServiceUser = (argv, options) => asUser(HYPER_USERS.service, argv, options, user => [`XDG_RUNTIME_DIR=/run/user/${user.uid}`])
export const asProjectUser = (argv, options) => asUser(HYPER_USERS.project, argv, options)

// Runs in this terminal and without a time limit.
const terminal = (command, args, options) => new Promise((resolve, reject) => {
  spawn(command, args, { ...options, stdio: 'inherit' }).on('error', reject).on('close', code => resolve(code ?? 1))
})

// Re-runs `gusta hyper <args>` as the service user, whose server it is, and takes over its exit code.
// Returns false when the caller has to run it: the service user itself, a server without that user, another platform.
export async function handToServiceUser(args, { call = run, uid = process.getuid?.(), platform = process.platform, inTerminal = terminal, cwd, env, output = text => process.stderr.write(text) } = {}) {
  if (platform !== 'linux') return false
  const service = await findUser(HYPER_USERS.service, call)
  if (!service?.managed || service.uid === uid) return false
  const [program, ...argv] = await asServiceUser([process.execPath, CLI, 'hyper', ...args], { call, uid, interactive: true })
  const code = await inTerminal(program, argv, { cwd, env })
  if (code !== 0) {
    const unreachable = await unreachableInstall({ call, uid })
    if (unreachable) output(`${unreachable}\n`)
    process.exitCode = code
  }
  return true
}

// Creates what is missing: both users, the service user's administrator rights and lingering, the root folder.
// Returns {ran: [command lines]}, {ownerOnly: [command lines]} without administrator rights, or {failed: message, ran}
// for a failed command or something the owner has to settle. Such an account is never changed.
export async function ensureUsers({ call = run, fs = { mkdtemp, writeFile, rm }, uid = process.getuid?.() } = {}) {
  const { service, project, root } = HYPER_USERS
  const admin = uid === 0 || (await call('sudo', ['-n', 'true'])).code === 0
  const prefix = uid === 0 ? [] : ['sudo', '-n']
  const privileged = argv => { const [command, ...args] = [...prefix, ...argv]; return call(command, args) }
  const prints = async (argv, expected, ask = call) => { const result = await ask(argv[0], argv.slice(1)); return result.code === 0 && result.stdout.trim() === expected }

  const accounts = await inspectUsers({ call })
  if (accounts.problems.length) return { failed: accounts.problems.map(problem => problem.en).join('\n'), ran: [] }
  if (admin && accounts.project) {
    const listed = await privileged(['env', 'LC_ALL=C', 'sudo', '-n', '-l', '-U', project])
    if (/may run the following/.test(listed.stdout)) return { failed: `${project} has sudo rights. Remove its sudoers rule: it runs project sessions.`, ran: [] }
  }
  const steps = []
  for (const [name, user] of [[service, accounts.service], [project, accounts.project]]) {
    const home = user?.home ?? `/home/${name}`
    // useradd leaves the password locked. The project user gets no supplementary group.
    if (!user) steps.push(['useradd', '--create-home', '--home-dir', home, '--user-group', '--shell', '/bin/bash', '--comment', MARK[name], name])
    if (!user || !await prints(['stat', '-c', '%a', home], '700')) steps.push(['chmod', '0700', home])
  }
  const rights = admin && await prints(['cat', SUDOERS.file], SUDOERS.line, (command, args) => privileged([command, ...args]))
  if (!rights) steps.push(SUDOERS)
  if (!await prints(['loginctl', 'show-user', service, '--property=Linger', '--value'], 'yes')) steps.push(['loginctl', 'enable-linger', service])
  if (!await prints(['stat', '-c', '%U %a', root], `${service} 755`)) steps.push(['install', '-d', '-o', service, '-g', service, '-m', '0755', root])

  if (!admin) {
    const line = `echo '${SUDOERS.line}'`
    return { ownerOnly: steps.map(step => step === SUDOERS
      ? `${line} | sudo visudo -cf - && ${line} | sudo install -m 0440 /dev/stdin ${SUDOERS.file}`
      : ['sudo', ...step].join(' ')) }
  }
  const ran = []
  const execute = async argv => {
    const result = await privileged(argv)
    if (result.code !== 0) throw new Error(`${argv.join(' ')} failed: ${(result.stderr || result.stdout || `exit code ${result.code}`).trim()}`)
    ran.push(argv.join(' '))
  }
  try {
    for (const step of steps) step === SUDOERS ? await installSudoers({ execute, fs }) : await execute(step)
  } catch (error) { return { failed: error.message, ran } }
  const unreachable = await unreachableInstall({ call, uid })
  return unreachable ? { failed: unreachable, ran } : { ran }
}

// A broken file in sudoers.d disables sudo for everyone, so only a checked copy is installed.
async function installSudoers({ execute, fs }) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'gusta-sudoers-'))
  try {
    const draft = path.join(folder, 'gusta-hyper')
    await fs.writeFile(draft, `${SUDOERS.line}\n`, { mode: 0o600 })
    await execute(['visudo', '-cf', draft])
    await execute(['install', '-m', '0440', draft, SUDOERS.file])
  } finally { await fs.rm(folder, { recursive: true, force: true }) }
}
