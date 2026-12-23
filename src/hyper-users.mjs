import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

// The two users of a hyper server (ARCH-18) and the root folder that holds the project clones.
export const HYPER_USERS = { service: 'gusta', project: 'gusta-work', root: '/srv/gusta' }
const SUDOERS = { file: '/etc/sudoers.d/gusta-hyper', line: `${HYPER_USERS.service} ALL=(ALL) NOPASSWD:ALL` }
// runuser keeps the caller's environment. These would point the other user at the caller's files, session or credentials.
const CALLER_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_CONFIG_DIR', 'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

const exec = promisify(execFile)
export async function run(command, args, { env, timeout = 30000 } = {}) {
  try { return { code: 0, ...await exec(command, args, { env, timeout }) } }
  catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr || error.message } }
}

// {uid, home} of a user of this machine, or null.
export async function findUser(name, call = run) {
  const result = await call('getent', ['passwd', name])
  const [found, , uid, , , home] = (result.stdout ?? '').trim().split(':')
  return result.code === 0 && found === name && /^\d+$/.test(uid) ? { uid: Number(uid), home } : null
}

async function asUser(name, argv, { call = run, uid = process.getuid?.() } = {}, variables = () => []) {
  const user = await findUser(name, call)
  if (!user) return null
  if (uid === user.uid) return [...argv]
  const set = variables(user)
  return uid === 0
    ? ['runuser', '-u', name, '--', 'env', ...CALLER_ENV.flatMap(key => ['-u', key]), ...set, ...argv]
    : ['sudo', '-n', '-H', '-u', name, '--', ...(set.length ? ['env', ...set] : []), ...argv]
}

// Both return the argument list that runs `argv` as that user, or null when the user does not exist.
// The runtime folder lets systemctl --user reach the service user's manager.
export const asServiceUser = (argv, options) => asUser(HYPER_USERS.service, argv, options, user => [`XDG_RUNTIME_DIR=/run/user/${user.uid}`])
export const asProjectUser = (argv, options) => asUser(HYPER_USERS.project, argv, options)

// Creates what is missing: both users, the service user's administrator rights and lingering, the root folder.
// Returns {ran: [command lines]}, {ownerOnly: [command lines]} without administrator rights, or {failed: message}.
export async function ensureUsers({ call = run, fs = { mkdtemp, writeFile, rm }, uid = process.getuid?.() } = {}) {
  const { service, project, root } = HYPER_USERS
  const admin = uid === 0 || (await call('sudo', ['-n', 'true'])).code === 0
  const prefix = uid === 0 ? [] : ['sudo', '-n']
  const privileged = argv => { const [command, ...args] = [...prefix, ...argv]; return call(command, args) }
  const prints = async (argv, expected, ask = call) => { const result = await ask(argv[0], argv.slice(1)); return result.code === 0 && result.stdout.trim() === expected }

  const steps = []
  for (const name of [service, project]) {
    const user = await findUser(name, call), home = user?.home ?? `/home/${name}`
    // useradd leaves the password locked. The project user gets no supplementary group.
    if (!user) steps.push(['useradd', '--create-home', '--home-dir', home, '--user-group', '--shell', '/bin/bash', name])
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
  return { ran }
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
