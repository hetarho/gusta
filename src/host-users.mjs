import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { DEFAULT_ACCOUNT, SHARED_SIGN_INS, sharedSignIn } from './accounts.mjs'
import { ENV, readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { loadModule } from './web-contract.mjs'
import { getPackageInfo } from './package-info.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { handOverSettings } from './settings.mjs'
import { handOverDefaults } from './learned-defaults.mjs'
import { setOwnerCommand } from './workspace.mjs'

// The two users of a host (ARCH-18) and the root folder that holds the project clones.
export const HOST_USERS = { service: 'gusta', project: 'gusta-work', root: '/srv/gusta' }
// One file per account GUSTA created, holding its user id. Only an administrator writes here, unlike the account
// comment, which the account itself may change. Without the record the account belongs to someone else.
const RECORDS = '/etc/gusta-hyper'
const record = name => ['sh', '-c', `umask 022; mkdir -p ${RECORDS} && id -u ${name} > ${RECORDS}/${name}`]
// The server's own copy of Node.js and GUSTA, owned by root: the service user can run it wherever the owner
// installed theirs, and the project user cannot change what later runs with administrator rights.
const COPY = '/opt/gusta-hyper'
// The same for a version that runs from elsewhere, such as an upgrade in the service user's home, which is closed to the
// project user. It is apart from COPY because the first version runs from COPY itself: a return needs it unchanged.
const RUNNING_COPY = `${COPY}-running`
export const HOST_RUNTIME = { bin: `${COPY}/bin`, gusta: `${COPY}/bin/gusta`, version: `${COPY}/version` }
const launcherOf = copy => `#!/bin/sh\nexec ${copy}/bin/node ${copy}/gusta/bin/gusta.mjs "$@"`
// Runs as the project user on a list of paths, separated by NUL, that root wrote: that user may be unable to list a
// folder and still know a name in it. Prints one path it could change, then `checked`. A path it cannot reach is safe from it.
const SOURCE_PROBE = `me=$(id -u); export me
[ "$(find / -maxdepth 0 ! "(" -writable -o -uid "$me" ")")" = / ] || echo "files it cannot be checked for"
found=$(xargs -0 sh -c 'find "$@" -maxdepth 0 "(" -writable -o -uid "$me" ")" -print' sh 2>/dev/null); code=$?
if [ -n "$found" ]; then printf "%s\\n" "$found" | head -n 1; fi
if [ "$code" -le 123 ]; then echo checked; fi`
// Arguments: the Node.js binary, the package folder, the launcher, the version, the probe, then the package's files.
// The copy is readable for everyone, so it takes no hidden file and refuses a file that others may not read. It refuses
// links, which could bring in such a file. It is built in a folder of its own and takes the place of the previous copy
// only when complete; if that fails, the previous copy returns.
const copyScript = copy => `set -e; umask 022; node=$1; from=$2; launcher=$3; version=$4; probe=$5; shift 5
refuse() { echo "$1" >&2; exit 1; }
mkdir -p "$(dirname ${copy})"; work=$(mktemp -d ${copy}.XXXXXX); new=$work/new
trap '[ -e "$work/old" ] || rm -rf "$work"' EXIT
mkdir "$new" "$new/bin" "$new/gusta"
{ for p in "$node" "$from"; do while :; do printf "%s\\0" "$p"; if [ "$p" = / ]; then break; fi; p=$(dirname "$p"); done; done
for file in "$@"; do if [ -e "$from/$file" ]; then printf "%s\\0" "$(dirname "$from/$file")"; find "$from/$file" -print0; fi; done; } > "$work/list"
open=$(cd / && runuser -u ${HOST_USERS.project} -- sh -c "$probe" < "$work/list") || open="files it could not be checked for"
[ "$open" = checked ] || refuse "${HOST_USERS.project} can change the installed Node.js or GUSTA: $open. Install them where only you or root can write."
cp -P "$node" "$new/bin/node"; printf "%s\\n" "$launcher" > "$new/bin/gusta"
for file in "$@"; do if [ -e "$from/$file" ]; then
  if [ -L "$(dirname "$from/$file")" ]; then refuse "$from/$file is behind a link."; fi
  mkdir -p "$new/gusta/$(dirname "$file")"; cp -RP "$from/$file" "$new/gusta/$file"
fi; done
find "$new/gusta" -name ".*" -prune -exec rm -rf "{}" +
link=$(find "$new" -type l -print -quit); [ -z "$link" ] || refuse "The installed Node.js or GUSTA contains a link: $link"
private=$(cd "$new/gusta"; find . "(" -type d ! -perm -005 -o ! -type d ! -perm -004 ")" -print -quit)
[ -z "$private" ] || refuse "Others may not read $from/$private, and the copy of GUSTA is readable for everyone. Move it away. If it belongs to GUSTA, run chmod -R o+rX on $from."
printf "%s\\n" "$version" > "$new/version"
chown -R 0:0 "$new"; chmod -R u+rwX,go+rX,go-w "$new"; chmod 0755 "$new/bin/node" "$new/bin/gusta"
if [ -e ${copy} ]; then mv -T ${copy} "$work/old"; fi
if ! mv -T "$new" ${copy}; then if [ -e "$work/old" ]; then mv -T "$work/old" ${copy}; fi; refuse "Could not put the new copy in place."; fi
rm -rf "$work"`
// The accounts that both users share (docs/design-notes.md "Shared account profile exploration"). Every script takes them
// as groups of three arguments: tool, label and the service user's profile folder, empty for `default`.
const MOUNT_UNIT = '/etc/systemd/system/gusta-accounts.service'
// Runs as the service user. A sign-in made before is moved, never copied, and no script here opens one.
// codex replaces the link when it signs in after a sign-out; that file is the newer sign-in of the same account.
const SERVICE_SIGN_INS = `set -e; umask 077; folder=$1; shift
while [ $# -gt 0 ]; do tool=$1; to=$folder/$1-$2; from=$3; shift 3
  case $tool in claude) file=.credentials.json;; *) file=auth.json;; esac
  [ -n "$from" ] || from=$HOME/.$tool
  mkdir -p "$to" "$from"
  if [ -f "$from/$file" ] && [ ! -L "$from/$file" ]; then
    if [ "$tool" = codex ] || [ ! -e "$to/$file" ]; then mv -f "$from/$file" "$to/$file"; fi
  fi
  if [ "$tool" = codex ]; then ln -sfn "$to/$file" "$from/$file"; fi
done`
// Runs as the project user. With `check` it changes nothing.
const PROJECT_SIGN_INS = `umask 077; mode=$1; folder=$2; shift 2
refuse() { echo "$1" >&2; exit 1; }
while [ $# -gt 0 ]; do tool=$1; label=$2; to=$folder/$1-$2; shift 3
  if ! { [ -d "$to" ] && [ -r "$to" ] && [ -w "$to" ] && [ -x "$to" ]; }; then refuse "$to cannot be used by $(id -un)."; fi
  if [ "$label" = ${DEFAULT_ACCOUNT} ]; then own=$HOME/.$tool; else own=$HOME/.config/gusta/account-profiles/$tool-$label; fi
  if [ "$mode" = set ]; then mkdir -p "$own" || exit 1; fi
  if [ "$tool" = codex ] && [ "$(readlink "$own/auth.json")" != "$to/auth.json" ]; then
    [ "$mode" = set ] || refuse "$own/auth.json does not lead to the shared sign-in."
    if [ -L "$own/auth.json" ]; then rm "$own/auth.json"; fi
    [ ! -e "$own/auth.json" ] || refuse "$own holds a sign-in of its own. Move $own/auth.json away."
    ln -s "$to/auth.json" "$own/auth.json" || exit 1
  fi
done`
// Prints one entry of the shared location that is not a sign-in file: the project user can write there, and a link or a
// settings file must never reach a tool of the service user. `.tmp` and `.lock` are what the tools make while they write.
const STRANGER = folder => `find "${folder}" -mindepth 1 "(" -type l -o ! -type d ! -name ".credentials.json*" ! -name "auth.json*" ! -name "*.lock" ! -name ".tmp*" ")" -print -quit`
const STRANGE = 'is not a sign-in file, and the shared folder holds nothing else. Find out who made it and move it away.'
// Runs as the service user and changes nothing. find needs a folder that this user may enter.
const SERVICE_CHECK = `cd /; folder=$1; shift
refuse() { echo "$1" >&2; exit 1; }
odd=$(${STRANGER('$folder')}) || exit 1
[ -z "$odd" ] || refuse "$odd ${STRANGE}"
while [ $# -gt 0 ]; do own=\${3:-$HOME/.$1}/auth.json
  [ "$1" != codex ] || [ "$(readlink "$own")" = "$folder/$1-$2/auth.json" ] || refuse "$own does not lead to the shared sign-in."
  shift 3
done`
// Runs as root. Arguments: the shared location, the mount unit, both scripts above, then the accounts.
// Both users see each file as their own, because a tool replaces its sign-in with a file that only the writer can read.
// Until the mount is proved, a failure takes back what this run made.
const SHARE_SCRIPT = `set -e; umask 077; base=$1; unit=$2; for_service=$3; for_project=$4; shift 4
service=${HOST_USERS.service}; project=${HOST_USERS.project}; profiles=$base/profiles; work=$base/work; made=; mounted=
refuse() { echo "$1" >&2; exit 1; }
undo() { if [ -n "$mounted" ]; then umount "$work" || true; fi; if [ -n "$made" ]; then rm -f "$unit"; fi; for one in $made; do rmdir "$one" || true; done; }
trap undo EXIT
as() { user=$1; shift; (cd / && runuser -u "$user" -- env -i HOME="$(getent passwd "$user" | cut -d: -f6)" PATH=/usr/local/bin:/usr/bin:/bin "$@"); }
ids() { stat -c "%u:%g" "$1"; }
inner="$(id -u $service):$(id -g $service)"; outer="$(id -u $project):$(id -g $project)"
mapped() { [ "$(ids "$work")" = "$outer" ] && [ "$(stat -c "%d:%i" "$work")" = "$(stat -c "%d:%i" "$profiles")" ]; }
for one in "$base" "$profiles" "$work"; do
  [ ! -L "$one" ] || refuse "$one is a link. Move it away."
  if [ ! -d "$one" ]; then mkdir "$one"; made="$one $made"; if [ "$one" = "$profiles" ]; then chown "$inner" "$one"; else chmod 0755 "$one"; fi; fi
done
[ "$(ids "$profiles")" = "$inner" ] || refuse "$profiles does not belong to $service. Move it away."
odd=$(${STRANGER('$profiles')})
[ -z "$odd" ] || refuse "$odd ${STRANGE}"
map="nosuid,nodev,X-mount.idmap=u:\${inner%:*}:\${outer%:*}:1 g:\${inner#*:}:\${outer#*:}:1"
if ! mapped; then
  if mountpoint -q "$work"; then umount "$work"; fi
  mount --bind -o "$map" "$profiles" "$work"; mounted=1
  mapped || refuse "This server cannot map the owner of a mount. It needs Linux 5.12 and util-linux 2.39 or newer."
fi
printf "%s\\n" "[Unit]" "Description=Shared agent sign-ins of the GUSTA hyper server" "ConditionPathIsMountPoint=!$work" "RequiresMountsFor=$base" "Before=user@\${inner%:*}.service" "" \\
  "[Service]" "Type=oneshot" "RemainAfterExit=yes" "ExecStart=mount --bind -o \\"$map\\" $profiles $work" "" "[Install]" "WantedBy=multi-user.target" > "$unit"
chmod 0644 "$unit"; systemctl daemon-reload; systemctl enable "$(basename "$unit")"
made=; mounted=
as $service sh -c "$for_service" sh "$profiles" "$@"
as $project sh -c "$for_project" sh set "$work" "$@"`
// A minimal server may lack sudo, and the first run needs nothing but Node.js and GUSTA (WEB-8).
const INSTALL_SUDO = `if command -v apt-get; then apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y sudo
elif command -v dnf; then dnf install -y sudo
elif command -v zypper; then zypper --non-interactive install sudo
elif command -v pacman; then pacman -S --noconfirm sudo
else echo "no known package manager; install sudo by hand" >&2; exit 1; fi`
const SLOW = { timeout: 600_000 }
const PACKAGE = fileURLToPath(new URL('../', import.meta.url))
// The copy that the project user runs and loads while the server runs the package in `from`.
const copyFor = from => path.resolve(from) === `${COPY}/gusta` ? COPY : RUNNING_COPY
const SUDOERS = { file: '/etc/sudoers.d/gusta-hyper', line: `${HOST_USERS.service} ALL=(ALL) NOPASSWD:ALL` }
// runuser keeps the caller's environment. These would point the other user at the caller's files, session or credentials.
const CALLER_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_CONFIG_DIR', 'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

export const NO_COPY = 'The server has no copy of GUSTA of its own. Run gusta vps first.'

const exec = promisify(execFile)
// `input` is what the command reads: unlike an argument, no other user of the machine can read it.
export async function run(command, args, { env, timeout = 30000, input } = {}) {
  try {
    const answer = exec(command, args, { env, timeout, maxBuffer: 16 * 1024 * 1024 })
    // A command that ends early closes the pipe; its exit code tells.
    if (input !== undefined) answer.child.stdin?.on('error', () => {}).end(input)
    return { code: 0, ...await answer }
  }
  catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr || error.message } }
}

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

// {service, project}: the managed users, null when absent or foreign. absent: neither account exists at all.
// problems: [{en, ko}] that the owner has to settle before either user gets or uses any right (ARCH-18).
export async function inspectUsers({ call = run } = {}) {
  const problems = [], managed = {}
  let absent = true
  if (await rootOnly(['/', '/etc', RECORDS], call) === false) problems.push({
    en: `Others than root can change ${RECORDS}, where GUSTA records its accounts. Find out who made it and move it away.`,
    ko: `GUSTA가 계정을 기록하는 ${RECORDS}를 root가 아닌 사용자가 바꿀 수 있습니다. 누가 만들었는지 확인하고 옮기세요.`,
  })
  for (const role of ['service', 'project']) {
    const name = HOST_USERS[role], user = await findUser(name, call)
    managed[role] = user?.managed ? user : null
    if (user) absent = false
    const adopt = commandLine(['sudo', ...record(name)])
    if (user && !user.managed) problems.push({
      en: `The account ${name} exists and GUSTA did not create it. Rename or remove it, or hand it to GUSTA with ${adopt}.`,
      ko: `${name} 계정이 이미 있고 GUSTA가 만든 것이 아닙니다. 이름을 바꾸거나 지우세요. GUSTA에 맡기려면 ${adopt}을 실행하세요.`,
    })
  }
  const { service, project } = managed
  if (service?.uid === 0 || project?.uid === 0 || (service && service.uid === project?.uid)) problems.push({
    en: `${HOST_USERS.service} and ${HOST_USERS.project} need user ids of their own, other than 0.`,
    ko: `${HOST_USERS.service}와 ${HOST_USERS.project}에는 0이 아닌 서로 다른 사용자 id가 필요합니다.`,
  })
  if (project) {
    const groups = await call('id', ['-Gn', HOST_USERS.project])
    const extra = groups.stdout?.trim().split(/\s+/).filter(group => group !== HOST_USERS.project).join(', ')
    if (groups.code !== 0 || extra) problems.push({
      en: `${HOST_USERS.project} must be in no group but its own${extra ? `. Remove it from: ${extra}` : ', and its groups could not be read'}.`,
      ko: `${HOST_USERS.project}는 자기 그룹에만 속해야 합니다${extra ? `. 다음 그룹에서 빼세요: ${extra}` : '. 그룹을 읽지 못했습니다'}.`,
    })
  }
  return { service, project, problems, absent }
}

// The version of a copy, by default the server's own, or null without one that root alone can change.
export async function runtimeVersion({ call = run, copy = COPY } = {}) {
  if (!await rootOnly(['/', '/opt', copy], call)) return null
  const open = await call('find', [copy, '(', '!', '-uid', '0', '-o', '-perm', '/022', '-o', '-type', 'l', ')', '-print', '-quit'])
  if (open.code !== 0 || open.stdout.trim()) return null
  const result = await call('cat', [`${copy}/version`])
  return result.code === 0 ? result.stdout.trim() : null
}

// The PATH of everything a user of the server runs: the programs of `copy`, its own and the system folders that root alone can change.
// A folder that is a link is left out; the folder it leads to is in the list itself.
export async function servicePath({ uid, home }, { call = run, copy = COPY } = {}) {
  const system = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin']
  const { stdout } = await call('stat', ['-c', '%u %f %n', '/', '/usr', '/usr/local', ...system, path.dirname(home), home])
  const found = new Map((stdout ?? '').trim().split('\n').map(text => { const [owner, mode, ...name] = text.split(' '); return [name.join(' '), { owner: Number(owner), mode }] }))
  const closed = (name, owner = 0) => { const entry = found.get(name); return entry?.owner === owner && /^4...$/.test(entry.mode) && (parseInt(entry.mode, 16) & 0o022) === 0 }
  const reached = name => name === '/' ? closed(name) : closed(name) && reached(path.dirname(name))
  return [`${copy}/bin`, ...(reached(path.dirname(home)) && closed(home, uid) ? [`${home}/.local/bin`] : []), ...system.filter(reached)].join(':')
}

// Whether project code may run with the caller's own rights: the caller says that this is a development run (`dev`),
// is not root, and nothing of a server is on this machine, not even an account of that name that GUSTA did not create.
export const developmentRun = ({ dev, uid, accounts }) => Boolean(dev) && uid !== 0 && accounts.absent && !accounts.problems.length

// Why an account may not run a project's code: this machine has no user for that yet, or the account is not that user.
export const PROJECT_CODE = {
  noUser: {
    en: 'This runs the project\'s code, and this server has no user of its own for that yet. Run gusta vps first.',
    ko: '이 명령은 프로젝트의 코드를 실행하는데, 이 서버에는 아직 그 일을 맡을 전용 사용자가 없습니다. 먼저 gusta vps를 실행하세요.',
  },
  notIts: {
    en: 'This runs the project\'s code, so only the project\'s own session starts it. Ask for it in the project\'s room.',
    ko: '이 명령은 프로젝트의 코드를 실행하므로 프로젝트 자신의 세션만 시작합니다. 프로젝트 방에서 요청하세요.',
  },
}

// Why this account may not run a project's code on this machine, as {en, ko}, or null when it may (ARCH-43). On a host the
// project user alone may. Where there is none, every account but root may, once that is established. Only Linux has a host.
// `accounts` is the inspection when the caller made it already.
export async function projectCodeRefusal({ call = run, uid = process.getuid?.(), platform = process.platform, accounts } = {}) {
  if (platform !== 'linux') return null
  const { service, project, problems, absent } = accounts ?? await inspectUsers({ call })
  const because = (...reasons) => ({ en: reasons.map(({ en }) => en).join('\n'), ko: reasons.map(({ ko }) => ko).join('\n') })
  if (service && uid !== 0 && uid === project?.uid) return problems.length ? because(...problems) : null
  if (!absent || problems.length) return because(service ? PROJECT_CODE.notIts : PROJECT_CODE.noUser, ...problems)
  const open = await unestablished(call)
  return open.length || uid === 0 ? because(PROJECT_CODE.noUser, ...open) : null
}

// What is left open about a machine that `inspectUsers` takes for one without a server, as [{en, ko}]: empty once three
// absences are confirmed, neither account exists and nothing records one. The inspection answers the same for all of these
// and reports none as a problem, because a server start, a declared development run and the first run read it too.
async function unestablished(call) {
  const open = (en, ko) => [{ en: `Whether this machine has a server could not be established: ${en}`, ko: `이 기기에 서버가 있는지 확인하지 못했습니다: ${ko}` }]
  for (const name of [HOST_USERS.service, HOST_USERS.project]) {
    const lookup = await call('getent', ['passwd', name])
    if (lookup.code === 0) return open(`getent answered for the account ${name}, but not with that account.`, `getent가 ${name} 계정에 대해 그 계정이 아닌 답을 냈습니다.`)
    if (lookup.code !== 2) return open(`the lookup of the account ${name} failed (${said(lookup)}).`, `${name} 계정 조회가 실패했습니다(${said(lookup)}).`)
  }
  const base = ['/', '/etc']
  if (!await statOf(base, call)) return open(`${base.join(' or ')} could not be read.`, `${base.join(' 또는 ')}를 읽지 못했습니다.`)
  // Only English says why it failed in words that are known here.
  const records = await call('stat', ['-c', '%u %f', RECORDS], { env: { ...process.env, LC_ALL: 'C' } })
  if (records.code === 0) return open(
    `${RECORDS} exists, but neither ${HOST_USERS.service} nor ${HOST_USERS.project} does. Find out who made it and move it away.`,
    `${RECORDS}는 있는데 ${HOST_USERS.service}와 ${HOST_USERS.project} 계정은 없습니다. 누가 만들었는지 확인하고 옮기세요.`)
  return /No such file/.test(records.stderr) ? [] : open(`${RECORDS} could not be read (${said(records)}).`, `${RECORDS}를 읽지 못했습니다(${said(records)}).`)
}

// Why this account may not run the server on Linux, or null. The server runs as the service user, and only when it can
// start project sessions as the project user: with its own rights they would reach administrator rights (ARCH-18).
// src/host-launch.mjs starts them there; its `projectLauncher` is the sign that this build can.
export async function serveRefusal({ call = run, uid = process.getuid?.(), platform = process.platform, load = loadModule, dev = false } = {}) {
  if (platform !== 'linux') return null
  const accounts = await inspectUsers({ call }), { service, project, problems } = accounts
  if (developmentRun({ dev, uid, accounts })) return null
  if (uid !== service?.uid) return `The server runs only as ${HOST_USERS.service}: project sessions would get administrator rights from this account. Run gusta vps, then gusta vps start.${problems.map(problem => `\n${problem.en}`).join('')}`
  if (problems.length) return problems.map(problem => problem.en).join('\n')
  const launcher = await load('./host-launch.mjs')
  if (typeof launcher?.projectLauncher !== 'function') return `This build cannot run project sessions as ${HOST_USERS.project} yet. The server does not start, because they would get administrator rights.`
  const [command, ...args] = await asProjectUser(['id', '-u'], { call, uid }) ?? ['false']
  const switched = await call(command, args)
  if (project && switched.code === 0 && switched.stdout.trim() === String(project.uid)) return null
  return `Project sessions cannot run as ${HOST_USERS.project}: ${said(switched)}. The server does not start, because they would get administrator rights.`
}

// `interactive` lets sudo ask for the caller's own password: for a command that has the terminal or that the owner types.
async function asUser(name, argv, { call = run, uid = process.getuid?.(), interactive = false } = {}, variables = () => []) {
  const user = await findUser(name, call)
  if (!user?.managed) return null
  if (uid === user.uid) return [...argv]
  const set = await variables(user, call)
  return uid === 0
    ? ['runuser', '-u', name, '--', 'env', ...CALLER_ENV.flatMap(key => ['-u', key]), ...set, ...argv]
    : ['sudo', ...(interactive ? [] : ['-n']), '-H', '-u', name, '--', ...(set.length ? ['env', ...set] : []), ...argv]
}

// Both return the argument list that runs `argv` as that user, or null when GUSTA's user does not exist.
// The runtime folder lets systemctl --user reach the service user's manager.
export const asServiceUser = (argv, options) => asUser(HOST_USERS.service, argv, options, async (user, call) => [`XDG_RUNTIME_DIR=/run/user/${user.uid}`, `PATH=${await servicePath(user, { call })}`])
export const asProjectUser = (argv, options) => asUser(HOST_USERS.project, argv, options)
// Wherever this module is loaded, Git in a folder of the project user runs as that user (src/workspace.mjs).
setOwnerCommand(argv => asProjectUser(argv))

// Runs an exported function of this package in a process of its own and prints its result as JSON. The variables and the
// arguments come on its input: they carry the owner's own lines and folders, which an argument list would show to every
// user of the machine.
const INVOKE = `const [file, name] = process.argv.slice(1)
let input = ''
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk
const { variables, args } = JSON.parse(input)
Object.assign(process.env, variables)
const answer = await import(file).then(module => module[name](...args)).then(value => ({ value }), ({ message, code, statusCode }) => ({ error: { message, code, statusCode } }))
process.stdout.write(JSON.stringify(answer))`

// How the server works in its projects: null when they belong to the caller's own account (another platform, or a
// declared development run), else the two users with what runs as the project user. Throws on a Linux server without
// them: project code would get the caller's rights (ARCH-18).
// `as` and `admin` take an argument list, which other users of the machine can read: never put a secret in it.
// `from` is the running package.
export async function projectAccess({ env = process.env, call = run, uid = process.getuid?.(), platform = process.platform, from = PACKAGE } = {}) {
  if (platform !== 'linux') return null
  const accounts = await inspectUsers({ call }), { service, project, problems } = accounts
  if (developmentRun({ dev: readEnv(env, ENV.dev) === '1', uid, accounts })) return null
  if (!service || !project || service.uid !== uid || problems.length) {
    throw new SkillPackageError([`No project session starts: it needs the server's own users ${HOST_USERS.service} and ${HOST_USERS.project}. Run gusta vps.`, ...problems.map(problem => problem.en)].join('\n'))
  }
  const copy = copyFor(from), modules = pathToFileURL(`${copy}/gusta/src/`)
  // sudo hands on nothing of the server's environment.
  const bare = { PATH: process.env.PATH }
  const as = async (argv, options) => {
    const [command, ...args] = await asProjectUser(argv, { call, uid }) ?? ['false']
    return call(command, args, { env: bare, ...options })
  }
  return {
    project, as, copy,
    admin: argv => call('sudo', ['-n', ...argv], { env: bare }),
    path: () => servicePath(project, { call, copy }),
    // `module` is relative to this folder and loaded from the copy: the project user may be unable to read the running
    // package. The answer comes from the project user: treat it as project data.
    async invoke(module, name, ...args) {
      const variables = { ...await handOverSettings(project.home), ...await handOverDefaults() }
      const result = await as([`${copy}/bin/node`, '--input-type=module', '-e', INVOKE, new URL(module, modules).href, name], { timeout: SLOW.timeout, input: JSON.stringify({ variables, args }) })
      let answer
      try { answer = JSON.parse(result.stdout) } catch { throw new Error(said(result)) }
      if (answer.error) throw Object.assign(new Error(answer.error.message), answer.error)
      return answer.value
    },
  }
}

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

// Runs the command again as the service user, whose server it is, and takes over its exit code. The word is the alias, the
// one that a server copy of an older version knows (WEB-59).
// Returns false when the caller has to run it: the service user itself, a server without that user, another platform,
// or with `withoutCopy` a server whose own copy of GUSTA is missing.
// `fileOption` names an option whose file belongs to the caller.
export async function handToServiceUser(args, { call = run, uid = process.getuid?.(), platform = process.platform, inTerminal = terminal, cwd, env, fileOption, withoutCopy = false, output = text => process.stderr.write(text) } = {}) {
  if (platform !== 'linux') return false
  const service = await findUser(HOST_USERS.service, call)
  if (!service?.managed || service.uid === uid) return false
  if (!await runtimeVersion({ call })) {
    if (withoutCopy) return false
    output(`${NO_COPY}\n`)
    process.exitCode = 1
    return true
  }
  const { args: handed, input } = fileOption ? await takeFile(args, fileOption) : { args }
  const gusta = [HOST_RUNTIME.gusta, 'hyper', ...handed]
  // /dev/stdin opens only for the user who made the pipe, so a shell of the service user makes a new one.
  const [program, ...argv] = await asServiceUser(input === undefined ? gusta : ['sh', '-c', 'cat | "$@"', 'sh', ...gusta], { call, uid, interactive: true })
  const code = await inTerminal(program, argv, { cwd, env, input })
  if (code !== 0) process.exitCode = code
  return true
}

// Names the build by its content, so another build of the same version replaces the copy too. Hidden files are not copied.
async function packageBuild(files, from = PACKAGE) {
  const hash = createHash('sha256')
  const add = async name => {
    const file = path.join(from, name), found = await lstat(file).catch(() => null)
    if (found?.isDirectory()) for (const entry of (await readdir(file)).filter(entry => !entry.startsWith('.')).sort()) await add(path.join(name, entry))
    else if (found) hash.update(`${name}\0${found.size}\0`).update(found.isFile() ? await readFile(file) : '')
  }
  for (const name of files) await add(name)
  return hash.digest('hex').slice(0, 12)
}

// The name a copy of the package in `from` records, and the command that puts such a copy in `copy`, for root.
async function copyOf(from, copy, build) {
  const { version, files } = await getPackageInfo(), shipped = ['package.json', ...files]
  const current = `gusta ${version} ${await build(shipped, from)} node ${process.version}`
  return { current, argv: ['sh', '-c', copyScript(copy), 'sh', process.execPath, from, launcherOf(copy), current, SOURCE_PROBE, ...shipped] }
}

// Brings the copy that the project user loads to the running package (ARCH-18). The server calls it at each start,
// before any project session. Returns whether it made a copy. Throws when the copy is not the running version.
export async function renewRuntime({ env = process.env, call = run, uid = process.getuid?.(), platform = process.platform, from = PACKAGE, build = packageBuild } = {}) {
  const users = await projectAccess({ env, call, uid, platform, from })
  if (!users) return false
  const copy = copyFor(from)
  const fail = why => { throw new SkillPackageError(`The server does not start: project sessions need ${copy} to be a copy of the running GUSTA. ${why}`) }
  if (await rootOnly(['/', '/opt'], call) !== true) fail('Others than root can change /opt. Make it root\'s alone.')
  const { current, argv } = await copyOf(from, copy, build)
  const copied = await runtimeVersion({ call, copy })
  if (copied === current) return false
  if (copied === null && await statOf([copy], call)) fail('What is there is not GUSTA\'s copy, or others than root can change it. Move it away.')
  const result = await call('sudo', ['-n', ...argv], { env: { PATH: process.env.PATH }, ...SLOW })
  if (result.code !== 0) fail(`It could not be renewed: ${said(result)}`)
  if (await runtimeVersion({ call, copy }) !== current) fail('It was renewed and still is not the running version.')
  return true
}

// The accounts to share: `default` of each tool that can, and what the service user's registry adds.
async function accountsToShare({ call, uid }) {
  const user = await findUser(HOST_USERS.service, call)
  const tools = AGENT_TOOLS.filter(sharedSignIn), entries = tools.map(tool => ({ tool, label: DEFAULT_ACCOUNT, dir: '' }))
  if (!user?.managed) return entries
  const [command, ...args] = await asServiceUser(['cat', `${user.home}/.config/gusta/accounts`], { call, uid })
  const { code, stdout } = await call(command, args)
  // Without a labeled account there is no registry.
  return code === 0 ? [...entries, ...JSON.parse(stdout).filter(({ tool }) => tools.includes(tool))] : entries
}
const triples = entries => entries.flatMap(({ tool, label, dir }) => [tool, label, dir])

// Why project sessions cannot use the signed-in accounts, with the command that settles it, or null. Changes nothing.
export async function profilesProblem({ call = run, uid = process.getuid?.() } = {}) {
  const { service, project } = await inspectUsers({ call })
  // A running server only shows its status, and the service user does not set up the server.
  const problem = why => ({
    en: `Project sessions cannot use the signed-in accounts: ${why} Stop the server with gusta vps stop, then run gusta vps from your own account or as root.`,
    ko: `프로젝트 세션이 로그인된 계정을 쓸 수 없습니다: ${why} gusta vps stop으로 서버를 멈춘 뒤 소유자의 계정이나 root로 gusta vps를 실행하세요.`,
  })
  const [base, profiles, work] = await statOf(['', '/profiles', '/work'].map(name => SHARED_SIGN_INS + name), call) ?? []
  if (!(base?.uid === 0 && base.mode === '41ed' && profiles?.uid === service?.uid && work?.folder && work.uid === project?.uid)) {
    const [, major, minor] = (await call('mount', ['--version'])).stdout?.match(/util-linux (\d+)\.(\d+)/)?.map(Number) ?? []
    return problem(major < 2 || (major === 2 && minor < 39) ? `util-linux ${major}.${minor} cannot map the owner of a mount; it needs 2.39 or newer. Update it first.` : `${SHARED_SIGN_INS}/work is not mounted for ${HOST_USERS.project}.`)
  }
  const accounts = triples(await accountsToShare({ call, uid }))
  for (const [command, ...args] of [
    await asServiceUser(['sh', '-c', SERVICE_CHECK, 'service-check', `${SHARED_SIGN_INS}/profiles`, ...accounts], { call, uid }),
    await asProjectUser(['sh', '-c', PROJECT_SIGN_INS, 'sh', 'check', `${SHARED_SIGN_INS}/work`, ...accounts], { call, uid }),
  ]) {
    const result = await call(command, args)
    if (result.code !== 0) return problem(said(result).replaceAll(/\s+/g, ' '))
  }
  return null
}

// Shares the sign-in of every account between the two users and keeps their profiles apart.
// Returns {ran}, {ownerOnly} without administrator rights, or {failed, ran}. The lobby keeps working after a failure.
export async function ensureProfiles({ call = run, uid = process.getuid?.() } = {}) {
  const { service, project } = await inspectUsers({ call })
  if (service && project && !await profilesProblem({ call, uid })) return { ran: [] }
  const argv = ['sh', '-c', SHARE_SCRIPT, 'sh', SHARED_SIGN_INS, MOUNT_UNIT, SERVICE_SIGN_INS, PROJECT_SIGN_INS, ...triples(await accountsToShare({ call, uid }))]
  if (uid !== 0 && (await call('sudo', ['-n', 'true'])).code !== 0) return { ownerOnly: [commandLine(['sudo', ...argv])] }
  const [command, ...args] = uid === 0 ? argv : ['sudo', '-n', ...argv]
  const result = await call(command, args, SLOW)
  return result.code === 0 ? { ran: [`share the sign-ins in ${SHARED_SIGN_INS}`] } : { failed: said(result), ran: [] }
}

// Creates what is missing: sudo when root runs this, both users, the service user's administrator rights and lingering, the root folder and the
// server's own copy of Node.js and GUSTA, which it also replaces when this build differs, and the shared sign-ins.
// Returns {ran: [command lines]}, with `unshared: reason` when only the shared sign-ins failed, {ownerOnly: [command lines]} without administrator rights, or {failed: message, ran}
// for a failed command or something the owner has to settle. An account, folder or sudoers file of someone else is never changed.
export async function ensureUsers({ call = run, fs = { mkdtemp, writeFile, rm }, uid = process.getuid?.(), build = packageBuild } = {}) {
  const { service, project, root } = HOST_USERS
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
  const { current, argv } = await copyOf(PACKAGE, COPY, build)
  if (copied !== current) {
    steps.push({
      line: commandLine(['sudo', ...argv]),
      act: async () => {
        await execute(argv, `copy Node.js and GUSTA to ${COPY}`)
        const [command, ...args] = await asServiceUser([HOST_RUNTIME.gusta, '--version'], { call, uid })
        const result = await call(command, args)
        if (result.code !== 0) throw new Error(`${service} cannot run ${HOST_RUNTIME.gusta}: ${said(result)}`)
      },
    })
  }

  if (!admin) return { ownerOnly: [...steps.map(({ line }) => line), ...(await ensureProfiles({ call, uid })).ownerOnly ?? []] }
  const ran = []
  async function execute(argv, name = commandLine(argv)) {
    const result = await privileged(argv, SLOW)
    if (result.code !== 0) throw new Error(`${name} failed: ${said(result)}`)
    ran.push(name)
  }
  try { for (const { act } of steps) await act() }
  catch (error) { return { failed: error.message, ran } }
  const shared = await ensureProfiles({ call, uid })
  return { ran: [...ran, ...shared.ran], ...(shared.failed ? { unshared: shared.failed } : {}) }
}

const said = result => (result.stderr || result.stdout || `exit code ${result.code}`).trim()

// Problems with the project user's sudo rights. An answer that does not say "none" counts as one.
async function projectRights(privileged) {
  const { project } = HOST_USERS
  const listed = await privileged(['env', 'LC_ALL=C', 'sudo', '-n', '-l', '-U', project])
  const text = `${listed.stdout}\n${listed.stderr}`
  if (/may run the following/.test(text)) return [`${project} has sudo rights. Remove its sudoers rule: it runs project sessions.`]
  return /is not allowed to run sudo/.test(text) ? [] : [`Could not confirm that ${project} has no sudo rights: ${said(listed)}`]
}

// A broken file in sudoers.d disables sudo for everyone, so only a checked copy is installed.
async function installSudoers({ execute, fs }) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'gusta-sudoers-'))
  try {
    const draft = path.join(folder, 'sudoers')
    await fs.writeFile(draft, `${SUDOERS.line}\n`, { mode: 0o600 })
    await execute(['visudo', '-cf', draft])
    await execute(['install', '-m', '0440', draft, SUDOERS.file])
  } finally { await fs.rm(folder, { recursive: true, force: true }) }
}
