import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { loadModule } from './hyper-contract.mjs'
import { getPackageInfo } from './package-info.mjs'

// The two users of a hyper server (ARCH-18) and the root folder that holds the project clones.
export const HYPER_USERS = { service: 'gusta', project: 'gusta-work', root: '/srv/gusta' }
// One file per account GUSTA created, holding its user id. Only an administrator writes here, unlike the account
// comment, which the account itself may change. Without the record the account belongs to someone else.
const RECORDS = '/etc/gusta-hyper'
const record = name => ['sh', '-c', `umask 022; mkdir -p ${RECORDS} && id -u ${name} > ${RECORDS}/${name}`]
// The server's own copy of Node.js and GUSTA, owned by root: the service user can run it wherever the owner
// installed theirs, and the project user cannot change what later runs with administrator rights.
const COPY = '/opt/gusta-hyper'
export const HYPER_RUNTIME = { bin: `${COPY}/bin`, gusta: `${COPY}/bin/gusta`, version: `${COPY}/version` }
const LAUNCHER = `#!/bin/sh\nexec ${COPY}/bin/node ${COPY}/gusta/bin/gusta.mjs "$@"`
// Runs as the project user on the Node.js binary and the package folder. Prints what that user could change there or in
// a folder above, then `checked`. Folders it cannot enter are safe from it.
const SOURCE_PROBE = `me=$(id -u); look() { find "$@" "(" -writable -o -uid "$me" ")" -print -quit 2>/dev/null; }
[ "$(find / -maxdepth 0 ! "(" -writable -o -uid "$me" ")")" = / ] || echo "files it cannot be checked for"
for p in "$1" "$2"; do while :; do look "$p" -maxdepth 0; [ "$p" = / ] && break; p=$(dirname "$p"); done; done
look "$2"; echo checked`
// Arguments: the Node.js binary, the package folder, the launcher, the version, the probe, then the package's files.
// Links are refused: they could bring in a file that only root may read. The copy is complete before it takes the place of the previous one.
const COPY_SCRIPT = `set -e; umask 022; new=${COPY}.new; old=${COPY}.old; node=$1; from=$2; launcher=$3; version=$4; probe=$5; shift 5
open=$(cd / && runuser -u ${HYPER_USERS.project} -- sh -c "$probe" sh "$node" "$from") || open="files it could not be checked for"
if [ "$open" != checked ]; then echo "${HYPER_USERS.project} can change the installed Node.js or GUSTA: $open. Install them where only you or root can write." >&2; exit 1; fi
rm -rf "$new" "$old"; mkdir -p "$new/bin" "$new/gusta"
cp -P "$node" "$new/bin/node"; printf "%s\\n" "$launcher" > "$new/bin/gusta"
cd "$from"; for file in "$@"; do if [ -e "$file" ]; then
  if [ -L "$(dirname "$file")" ]; then echo "$from/$file is behind a link" >&2; exit 1; fi
  mkdir -p "$new/gusta/$(dirname "$file")"; cp -RP "$file" "$new/gusta/$file"
fi; done
link=$(find "$new" -type l -print -quit); if [ -n "$link" ]; then rm -rf "$new"; echo "The installed Node.js or GUSTA contains a link: $link" >&2; exit 1; fi
printf "%s\\n" "$version" > "$new/version"
chown -R 0:0 "$new"; chmod -R u+rwX,go+rX,go-w "$new"; chmod 0755 "$new/bin/node" "$new/bin/gusta"
if [ -e ${COPY} ]; then mv ${COPY} "$old"; fi; mv "$new" ${COPY}; rm -rf "$old"`
// A minimal server may lack sudo, and the first run needs nothing but Node.js and GUSTA (HYPER-8).
const INSTALL_SUDO = `if command -v apt-get; then apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y sudo
elif command -v dnf; then dnf install -y sudo
elif command -v zypper; then zypper --non-interactive install sudo
elif command -v pacman; then pacman -S --noconfirm sudo
else echo "no known package manager; install sudo by hand" >&2; exit 1; fi`
const SLOW = { timeout: 600_000 }
const PACKAGE = fileURLToPath(new URL('../', import.meta.url))
const SUDOERS = { file: '/etc/sudoers.d/gusta-hyper', line: `${HYPER_USERS.service} ALL=(ALL) NOPASSWD:ALL` }
// runuser keeps the caller's environment. These would point the other user at the caller's files, session or credentials.
const CALLER_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_CONFIG_DIR', 'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

export const NO_COPY = 'The server has no copy of GUSTA of its own. Run gusta hyper first.'

const exec = promisify(execFile)
export async function run(command, args, { env, timeout = 30000 } = {}) {
  try { return { code: 0, ...await exec(command, args, { env, timeout }) } }
  catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr || error.message } }
}

// The only places the service user's programs come from: none of them is writable for the project user.
export const servicePath = home => [HYPER_RUNTIME.bin, `${home}/.local/bin`, '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'].join(':')

// `%u %f` lines of stat: owner id and raw mode in hex, 4xxx for a folder and 8xxx for a file.
const statOf = async (paths, call) => {
  const { code, stdout } = await call('stat', ['-c', '%u %f', ...paths])
  return code === 0 ? stdout.trim().split('\n').map(text => { const [uid, mode] = text.split(' '); return { uid: Number(uid), mode, folder: /^4...$/.test(mode) } }) : null
}
// Whether root alone can change every path. Name each folder above a path too. null = one of them is missing.
const rootOnly = async (paths, call) => (await statOf(paths, call))?.every(({ uid, mode }) => uid === 0 && /^[48]...$/.test(mode) && (parseInt(mode, 16) & 0o022) === 0) ?? null

// {uid, home, managed} of a user of this machine, or null.
async function findUser(name, call) {
  const result = await call('getent', ['passwd', name])
  const [found, , uid, , , home] = (result.stdout ?? '').trim().split(':')
  if (result.code !== 0 || found !== name || !/^\d+$/.test(uid)) return null
  const file = `${RECORDS}/${name}`
  const recorded = await rootOnly(['/', '/etc', RECORDS, file], call) ? await call('cat', [file]) : { code: 1 }
  return { uid: Number(uid), home, managed: recorded.code === 0 && recorded.stdout.trim() === uid }
}

const commandLine = argv => argv.map(word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`).join(' ')

// {service, project}: the managed users, null when absent or foreign.
// problems: [{en, ko}] that the owner has to settle before either user gets or uses any right (ARCH-18).
export async function inspectUsers({ call = run } = {}) {
  const problems = [], managed = {}
  if (await rootOnly(['/', '/etc', RECORDS], call) === false) problems.push({
    en: `Others than root can change ${RECORDS}, where GUSTA records its accounts. Find out who made it and move it away.`,
    ko: `GUSTA가 계정을 기록하는 ${RECORDS}를 root가 아닌 사용자가 바꿀 수 있습니다. 누가 만들었는지 확인하고 옮기세요.`,
  })
  for (const role of ['service', 'project']) {
    const name = HYPER_USERS[role], user = await findUser(name, call)
    managed[role] = user?.managed ? user : null
    const adopt = commandLine(['sudo', ...record(name)])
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

// The version of the server's own copy, or null without one that root alone can change.
export async function runtimeVersion({ call = run } = {}) {
  if (!await rootOnly(['/', '/opt', COPY], call)) return null
  const open = await call('find', [COPY, '(', '!', '-uid', '0', '-o', '-perm', '/022', '-o', '-type', 'l', ')', '-print', '-quit'])
  if (open.code !== 0 || open.stdout.trim()) return null
  const result = await call('cat', [HYPER_RUNTIME.version])
  return result.code === 0 ? result.stdout.trim() : null
}

// A message while this build starts project sessions as the server's own user, else null. Root, the service user and the
// owner of a hyper server have administrator rights, so none of them may serve before src/hyper-launch.mjs starts
// those sessions as the project user (ARCH-18).
export async function sharedRights({ call = run, uid = process.getuid?.(), platform = process.platform, load = loadModule } = {}) {
  if (platform !== 'linux' || await load('./hyper-launch.mjs')) return null
  if (uid !== 0 && !(await findUser(HYPER_USERS.service, call))?.managed) return null
  return `This build cannot run project sessions as ${HYPER_USERS.project} yet. The server does not start, because they would get administrator rights.`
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
export const asServiceUser = (argv, options) => asUser(HYPER_USERS.service, argv, options, user => [`XDG_RUNTIME_DIR=/run/user/${user.uid}`, `PATH=${servicePath(user.home)}`])
export const asProjectUser = (argv, options) => asUser(HYPER_USERS.project, argv, options)

// Runs in this terminal and without a time limit. `input` replaces what the command reads.
const terminal = (command, args, { input, ...options }) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { ...options, stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] })
  child.on('error', reject).on('close', code => resolve(code ?? 1))
  // A refused sudo closes the pipe early; its exit code tells.
  child.stdin?.on('error', () => {}).end(input)
})

// Reads the file that `option` names as the caller, whose private file the service user cannot open.
async function takeFile(args, option) {
  const at = args.findLastIndex(arg => arg === option || arg.startsWith(`${option}=`))
  const file = args[at] === option ? args[at + 1] : args[at]?.slice(option.length + 1)
  if (!file) return { args }
  let input
  try { input = await readFile(file) }
  catch (error) { throw new SkillPackageError(`Cannot read the request file: ${error.message}`) }
  return { input, args: [...args.slice(0, at), `${option}=/dev/stdin`, ...args.slice(at + (args[at] === option ? 2 : 1))] }
}

// Re-runs `gusta hyper <args>` as the service user, whose server it is, and takes over its exit code.
// Returns false when the caller has to run it: the service user itself, a server without that user, another platform,
// or with `withoutCopy` a server whose own copy of GUSTA is missing.
// `fileOption` names an option whose file belongs to the caller.
export async function handToServiceUser(args, { call = run, uid = process.getuid?.(), platform = process.platform, inTerminal = terminal, cwd, env, fileOption, withoutCopy = false, output = text => process.stderr.write(text) } = {}) {
  if (platform !== 'linux') return false
  const service = await findUser(HYPER_USERS.service, call)
  if (!service?.managed || service.uid === uid) return false
  if (!await runtimeVersion({ call })) {
    if (withoutCopy) return false
    output(`${NO_COPY}\n`)
    process.exitCode = 1
    return true
  }
  const { args: handed, input } = fileOption ? await takeFile(args, fileOption) : { args }
  const gusta = [HYPER_RUNTIME.gusta, 'hyper', ...handed]
  // /dev/stdin opens only for the user who made the pipe, so a shell of the service user makes a new one.
  const [program, ...argv] = await asServiceUser(input === undefined ? gusta : ['sh', '-c', 'cat | "$@"', 'sh', ...gusta], { call, uid, interactive: true })
  const code = await inTerminal(program, argv, { cwd, env, input })
  if (code !== 0) process.exitCode = code
  return true
}

// Creates what is missing: sudo when root runs this, both users, the service user's administrator rights and lingering, the root folder and the
// server's own copy of Node.js and GUSTA, which it also replaces when this version differs.
// Returns {ran: [command lines]}, {ownerOnly: [command lines]} without administrator rights, or {failed: message, ran}
// for a failed command or something the owner has to settle. An account, folder or sudoers file of someone else is never changed.
export async function ensureUsers({ call = run, fs = { mkdtemp, writeFile, rm }, uid = process.getuid?.() } = {}) {
  const { service, project, root } = HYPER_USERS
  const probe = uid === 0 ? await call('sh', ['-c', 'command -v sudo && command -v visudo']) : await call('sudo', ['-n', 'true'])
  if (uid !== 0 && probe.missing) return { failed: 'sudo is not installed. Run this once as root, which installs it.', ran: [] }
  const admin = uid === 0 || probe.code === 0, noSudo = uid === 0 && probe.code !== 0
  const prefix = uid === 0 ? [] : ['sudo', '-n']
  const privileged = (argv, options) => { const [command, ...args] = [...prefix, ...argv]; return call(command, args, options) }
  const look = (command, args) => admin ? privileged([command, ...args]) : call(command, args)
  const prints = async (argv, expected) => { const result = await call(argv[0], argv.slice(1)); return result.code === 0 && result.stdout.trim() === expected }

  const accounts = await inspectUsers({ call })
  const problems = accounts.problems.map(problem => problem.en)
  if (admin && !noSudo && accounts.project) problems.push(...await projectRights(privileged))
  const [folder] = await statOf([root], look) ?? []
  if (folder && (folder.uid !== accounts.service?.uid || !folder.folder)) problems.push(`${root} exists and is not a folder of GUSTA's user ${service}. Move it away, then run this again.`)
  const rights = admin ? await privileged(['cat', SUDOERS.file]) : { code: 1 }
  if (rights.code === 0 && rights.stdout.trim() !== SUDOERS.line) problems.push(`${SUDOERS.file} exists with other rules. Move them to another file and remove this one, then run this again.`)

  const copied = await runtimeVersion({ call })
  if (await rootOnly(['/', '/opt'], look) === false) problems.push('Others than root can change /opt, where the server keeps its copy of GUSTA. Make it root\'s alone, then run this again.')
  else if (copied === null && await statOf([COPY], look)) problems.push(`${COPY} exists and is not GUSTA's copy, or others than root can change it. Move it away, then run this again.`)

  const steps = []
  const step = (...argv) => steps.push({ line: commandLine(['sudo', ...argv]), act: () => execute(argv) })
  if (noSudo) steps.push({ line: commandLine(['sh', '-c', INSTALL_SUDO]), act: () => execute(['sh', '-c', INSTALL_SUDO], 'install sudo') })
  for (const [name, user] of [[service, accounts.service], [project, accounts.project]]) {
    const home = user?.home ?? `/home/${name}`
    const [found] = await statOf([home], look) ?? []
    if (!user) {
      if (found) problems.push(`${home} exists without GUSTA's user ${name}. Move it away, then run this again.`)
      // useradd leaves the password locked. The project user gets no supplementary group.
      step('useradd', '--create-home', '--home-dir', home, '--user-group', '--shell', '/bin/bash', name)
      step(...record(name))
    } else if (found?.uid !== user.uid || !found.folder) problems.push(`${home}, the home of ${name}, is not a folder of that user. Settle whose it is, then run this again.`)
    if (!user || found?.mode !== '41c0') step('chmod', '0700', home)
  }
  if (problems.length) return { failed: problems.join('\n'), ran: [] }
  // A rule or a default group may have waited for the new account.
  if (!accounts.project || noSudo) steps.push({
    line: `sudo env LC_ALL=C sudo -l -U ${project} | grep 'is not allowed to run sudo'`,
    act: async () => {
      const found = [...(await inspectUsers({ call })).problems.map(problem => problem.en), ...await projectRights(privileged)]
      if (found.length) throw new Error(found.join('\n'))
    },
  })
  if (rights.code !== 0) {
    const text = `echo '${SUDOERS.line}'`
    steps.push({
      line: `sudo test -e ${SUDOERS.file} || { ${text} | sudo visudo -cf - && ${text} | sudo install -m 0440 /dev/stdin ${SUDOERS.file}; }`,
      act: () => installSudoers({ execute, fs }),
    })
  }
  if (!await prints(['loginctl', 'show-user', service, '--property=Linger', '--value'], 'yes')) step('loginctl', 'enable-linger', service)
  if (!folder) step('install', '-d', '-o', service, '-g', service, '-m', '0755', root)
  else if (folder.mode !== '41ed') step('chmod', '0755', root)
  const { version, files } = await getPackageInfo()
  const current = `gusta ${version} node ${process.version}`
  if (copied !== current) {
    const argv = ['sh', '-c', COPY_SCRIPT, 'sh', process.execPath, PACKAGE, LAUNCHER, current, SOURCE_PROBE, 'package.json', ...files]
    steps.push({
      line: commandLine(['sudo', ...argv]),
      act: async () => {
        await execute(argv, `copy Node.js and GUSTA to ${COPY}`)
        const [command, ...args] = await asServiceUser([HYPER_RUNTIME.gusta, '--version'], { call, uid })
        const result = await call(command, args)
        if (result.code !== 0) throw new Error(`${service} cannot run ${HYPER_RUNTIME.gusta}: ${said(result)}`)
      },
    })
  }

  if (!admin) return { ownerOnly: steps.map(({ line }) => line) }
  const ran = []
  async function execute(argv, name = commandLine(argv)) {
    const result = await privileged(argv, SLOW)
    if (result.code !== 0) throw new Error(`${name} failed: ${said(result)}`)
    ran.push(name)
  }
  try { for (const { act } of steps) await act() }
  catch (error) { return { failed: error.message, ran } }
  return { ran }
}

const said = result => (result.stderr || result.stdout || `exit code ${result.code}`).trim()

// Problems with the project user's sudo rights. An answer that does not say "none" counts as one.
async function projectRights(privileged) {
  const { project } = HYPER_USERS
  const listed = await privileged(['env', 'LC_ALL=C', 'sudo', '-n', '-l', '-U', project])
  const text = `${listed.stdout}\n${listed.stderr}`
  if (/may run the following/.test(text)) return [`${project} has sudo rights. Remove its sudoers rule: it runs project sessions.`]
  return /is not allowed to run sudo/.test(text) ? [] : [`Could not confirm that ${project} has no sudo rights: ${said(listed)}`]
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
