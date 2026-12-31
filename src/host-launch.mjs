// Starts a room's coordinator as the project user of a host (ARCH-18), each turn in a systemd unit of its own.
// What was measured and why it looks like this: docs/design-notes.md, "Launch design for implementation".
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { accountArguments, accountEnvironment, accounts, DEFAULT_ACCOUNT, handOverAccounts, ownPlace, projectSignInPlace, sharedSignIn, SIGN_IN_ARGUMENTS } from './accounts.mjs'
import { ENV, readEnv, underBothNames } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { IDENTITY_VARIABLES } from './git-identity.mjs'
import { PROJECT_ENV, webStateDir } from './web-contract.mjs'
import { INSTALL } from './host-prepare.mjs'
import { asProjectUser, HOST_USERS } from './host-users.mjs'
import { handOverSettings } from './settings.mjs'
import { handOverDefaults } from './learned-defaults.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const STOP = { attempts: 25, waitMs: 200 }
const INSTALL_MS = 600_000
const PROBE_MS = 10_000
const installing = new Map() // tool → its installation for the project user, shared by the rooms that wait for it

// Whether the project user is signed in to a tool whose sign-in the two users cannot share: one of CONTRACT.toolReasons
// when no account of `labels` is, else null. undefined for a shared tool, whose sign-in is the lobby's.
// `signedIn`: that of `projectLauncher`.
export async function closedToProjects(tool, labels, signedIn) {
  if (sharedSignIn(tool)) return undefined
  const states = await Promise.all(labels.map(label => signedIn(tool, label)))
  return labels.length && !states.includes(true) ? 'signed-out-in-rooms' : null
}
export async function refuseLobbyTool(tool, labels, signedIn) {
  if (!await closedToProjects(tool, labels, signedIn)) return
  const t = translator(await readUiLanguage())
  throw new SkillPackageError(t(`${tool} is not signed in for rooms. Sign in to it for rooms from the accounts view, or choose another tool.`,
    `${tool}: 작업방용으로 로그인되어 있지 않습니다. 계정 화면에서 작업방용으로 로그인하거나 다른 도구를 고르세요.`))
}

// One line of a systemd environment file.
function line([name, value]) {
  if (/[\r\n\0]/.test(value)) throw new SkillPackageError(`${name} has a line break and cannot be handed to a project session.`)
  return `${name}="${value.replace(/[\\"]/g, '\\$&')}"\n`
}

// The variables and arguments that select an account of the project user's own sign-in. The server's registry only says
// that the label exists: its folder is the service user's.
function ownAccount(tool, label, project) {
  const place = ownPlace(project), entries = accounts(tool, null)
  return { variables: accountEnvironment(tool, label, {}, entries, place), options: accountArguments(tool, label, entries, place) }
}

// The same for any account that a project session can use.
function signIn(tool, label, project, shared) {
  if (!sharedSignIn(tool)) return ownAccount(tool, label, project)
  const place = projectSignInPlace(project, shared)
  const folder = place && lstatSync(path.join(place.look, `${tool}-${label}`), { throwIfNoEntry: false })
  if (!folder?.isDirectory()) throw new SkillPackageError(`The account ${tool}/${label} is not shared with project sessions. Run gusta vps doctor.`)
  return { variables: accountEnvironment(tool, label, {}, accounts(tool, place), place), options: [] }
}

// `users` is what projectAccess (src/host-users.mjs) returned and `env` the room's environment, project channel
// included. null without the two users: the caller starts the tool itself. `command` gives the argument list that runs
// one as the project user.
export function projectLauncher({ users, env, shared, command = asProjectUser }) {
  if (!users) return null
  const { service, project } = HOST_USERS
  const folder = path.join(webStateDir(env), 'launch')
  // All that a session gets of `env` (ARCH-18): the server's mark and the values of its project channel, each under both
  // names (ARCH-42), and the language.
  const own = [ENV.mark, ...Object.values(PROJECT_ENV)].map(name => [name, readEnv(env, name)]).filter(([, value]) => value !== undefined)
  const language = Object.entries(env).filter(([name]) => ['LANG', 'LANGUAGE'].includes(name) || name.startsWith('LC_'))
  const kept = { ...underBothNames(Object.fromEntries(own)), ...Object.fromEntries(language) }
  const admin = async argv => {
    const { code, stderr } = await users.admin(argv)
    if (code !== 0) throw new Error(`${argv[0]} failed: ${stderr?.trim() || code}`)
  }
  const asProject = async (argv, options) => users.as(['env', `PATH=${await users.path()}`, ...argv], options)
  const shell = (script, options) => asProject(['sh', '-c', script], options)
  // The tool with an account of the project user's own (ARCH-16), as arguments of `env`.
  const ownTool = (tool, label) => {
    const { variables, options } = ownAccount(tool, label, users.project)
    return [...Object.entries(variables).map(pair => pair.join('=')), tool, ...options]
  }
  const ownProfile = (tool, label) => path.join(ownPlace(users.project).profiles, `${tool}-${label}`)
  // What the tool says about that account's sign-in: exit code 0 when signed in, and a text that names the account.
  // A missing tool is not signed in, and nothing is installed for the question.
  const status = (tool, label = DEFAULT_ACCOUNT) => asProject([...ownTool(tool, label), 'login', '--status'], { timeout: PROBE_MS })
  // Whether the project user is signed in to it. Only the exit code is read.
  const signedIn = async (tool, label) => (await status(tool, label)).code === 0
  // The command that runs `argv` in `cwd` as the project user, in a systemd unit of its own. The caller spawns it with
  // pipes, calls `stop` to end it and `release` when it has ended.
  function inUnit(argv, { cwd, environment, name = 'gusta-room', end = ['--property=KillMode=process'] }) {
    const id = randomBytes(8).toString('hex'), unit = `${name}-${id}.service`, file = path.join(folder, id)
    const release = () => rmSync(file, { force: true })
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(file, Object.entries(environment).map(line).join(''), { flag: 'wx', mode: 0o600 })
    return {
      command: 'sudo',
      args: ['-n', 'systemd-run', `--unit=${unit}`, `--uid=${project}`,
        // By default only the tool ends with its turn. What it started detached goes on (WEB-9).
        ...end, '--property=UMask=0027', `--property=EnvironmentFile=${file}`,
        `--working-directory=${cwd}`, '--expand-environment=no', '--pipe', '--wait', '--collect', '--quiet',
        // systemd-run would look the tool up in root's PATH. env uses the session's.
        '--', ...argv],
      env: { PATH: process.env.PATH },
      release,
      // `ended` resolves when the command has ended.
      async stop(ended) {
        // A unit that has not started yet cannot start without its file.
        release()
        let over = false
        ended.then(() => { over = true })
        for (let n = 0; n < STOP.attempts && !over; n++) {
          if ((await users.admin(['systemctl', 'stop', unit])).code === 0) return
          await sleep(STOP.waitMs)
        }
        if (!over) process.emitWarning(`The unit ${unit} was not stopped.`)
      },
    }
  }
  return {
    signedIn, status,
    // Whose the folders are that `give` handed over.
    projectUid: users.project?.uid,
    // The command of the tool's own sign-in for that account, which the relay starts in its terminal. Everything
    // travels in the arguments: no file of the service user is read by the project user.
    async signInCommand(tool, label = DEFAULT_ACCOUNT) {
      const { args, remote } = SIGN_IN_ARGUMENTS[tool], start = ownTool(tool, label)
      if (label !== DEFAULT_ACCOUNT) {
        const { code, stderr } = await asProject(['sh', '-c', 'umask 077 && mkdir -p -- "$1"', 'sh', ownProfile(tool, label)])
        if (code !== 0) throw new SkillPackageError(`The profile of ${tool}/${label} could not be created for project sessions: ${stderr?.trim().slice(-500) || `exit code ${code}`}`)
      }
      const argv = await command(['env', `PATH=${await users.path()}`, ...start, ...args, ...remote])
      if (!argv) throw new SkillPackageError(`The server's user ${project} is missing. Run gusta vps.`)
      return argv
    },
    // Deletes what the project user stored for a removed account, its sign-in included (ARCH-16).
    async removeProfile(tool, label) {
      const { code, stderr } = await users.as(['rm', '-rf', '--', ownProfile(tool, label)])
      if (code !== 0) throw new SkillPackageError(`The folder of ${tool}/${label} for project sessions was not deleted: ${stderr?.trim().slice(-500) || `exit code ${code}`}`)
    },
    // Where the server asks a tool about its accounts and models. In the project's folder it would read the project's settings.
    outside: webStateDir(env),
    // The GUSTA that the project user can read. The server's own may be in the closed home of the service user.
    get cli() { return path.join(users.copy, 'gusta/bin/gusta.mjs') },
    // The tools of the service user are closed to the project user, who gets a copy of its own when it has none.
    async ensure(tool) {
      const present = async () => (await shell(`command -v ${tool}`)).code === 0
      if (await present()) return
      if (!installing.has(tool)) installing.set(tool, shell(INSTALL[tool], { timeout: INSTALL_MS }).finally(() => installing.delete(tool)))
      const { code, stderr } = await installing.get(tool)
      if (code !== 0 || !await present()) throw new SkillPackageError(`${tool} could not be installed for project sessions: ${stderr?.trim().slice(-500) || `exit code ${code}`}`)
    },
    // The preference context of `root` (src/taste.mjs), whose private files the server may not open.
    preferences: (root, options) => users.invoke('./taste.mjs', 'preferencePrompt', root, options),
    // Whether the orchestrator of an omakase project decides in this conversation: its records are the project user's alone.
    orchestrates: (root, conversation) => users.invoke('./yammy-run.mjs', 'orchestratesAt', root, conversation),
    // The command that runs `tool` in `cwd`, see `inUnit`. `values` are the variables of this turn.
    async prepare({ tool, account = DEFAULT_ACCOUNT, args, cwd, values }) {
      const { variables, options } = signIn(tool, account, users.project, shared)
      await refuseLobbyTool(tool, [account], signedIn)
      // What Git lacks for the project user in this folder (ARCH-25), asked each turn: a later setting takes over.
      const identity = await users.invoke('./git-identity.mjs', 'identityEnvironment', cwd)
        .catch(error => { process.emitWarning(`The Git author of ${cwd} could not be checked: ${error.message}`); return {} })
      // The answer is project data: nothing but the author variables is taken from it.
      const author = IDENTITY_VARIABLES.filter(name => typeof identity?.[name] === 'string').map(name => [name, identity[name]])
      const environment = {
        ...kept, HOME: users.project.home, PATH: await users.path(),
        ...variables, ...handOverAccounts(), ...Object.fromEntries(author), ...await handOverSettings(users.project.home), ...await handOverDefaults(), ...values,
      }
      return inUnit(['/usr/bin/env', tool, ...options, ...args], { cwd, environment })
    },
    // The same for a command of GUSTA's own CLI, such as the one that asks the planning agent of a Yammy run (ARCH-50). It
    // chooses its tool and account itself. `stop` kills it with all it started, so that it cannot record that as a failure.
    async prepareCli({ args, cwd }) {
      const environment = { ...kept, HOME: users.project.home, PATH: await users.path(), ...handOverAccounts(), ...await handOverSettings(users.project.home), ...await handOverDefaults() }
      return inUnit([`${users.copy}/bin/node`, this.cli, ...args], { cwd, environment, name: 'gusta-yammy', end: ['--property=KillMode=control-group', '--property=KillSignal=SIGKILL'] })
    },
    // Ends the commands of `prepareCli` that a server which was killed left behind.
    async endCli() { await users.admin(['systemctl', 'stop', 'gusta-yammy-*.service']) },
    // Hands a folder this process made, with `files` in it, to the project user. The server still reads it.
    async give(directory, files = []) {
      if (files.length) await admin(['chown', `${project}:${service}`, '--', ...files])
      await admin(['install', '-d', '-m', '2770', '-o', project, '-g', service, directory])
    },
    // Removes such a folder. Only its owner can remove it from the shared temporary folder.
    async take(directory) { await users.as(['rm', '-rf', '--', directory]) },
  }
}
