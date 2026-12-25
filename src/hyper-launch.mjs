// Starts a room's coordinator as the project user of a hyper server (ARCH-18), each turn in a systemd unit of its own.
// What was measured and why it looks like this: docs/design-notes.md, "Launch design for implementation".
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { accountEnvironment, accounts, DEFAULT_ACCOUNT, projectSignInPlace, sharedSignIn } from './accounts.mjs'
import { SkillPackageError } from './errors.mjs'
import { IDENTITY_VARIABLES } from './git-identity.mjs'
import { hyperStateDir, PROJECT_ENV } from './hyper-contract.mjs'
import { INSTALL } from './hyper-prepare.mjs'
import { HYPER_USERS } from './hyper-users.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { handOverSettings } from './settings.mjs'

const STOP = { attempts: 25, waitMs: 200 }
const INSTALL_MS = 600_000
const installing = new Map() // tool → its installation for the project user, shared by the rooms that wait for it

export const projectTools = AGENT_TOOLS.filter(sharedSignIn)
// Why no project session can use the tool, one of CONTRACT.toolReasons, or null.
export const closedToProjects = tool => sharedSignIn(tool) ? null : 'not-in-rooms'
export function refuseLobbyTool(tool) {
  if (closedToProjects(tool)) throw new SkillPackageError(`${tool} works only in the lobby of this server: its sign-in cannot be shared with project sessions. A project room uses ${projectTools.join(' or ')}.`)
}

// One line of a systemd environment file.
function line([name, value]) {
  if (/[\r\n\0]/.test(value)) throw new SkillPackageError(`${name} has a line break and cannot be handed to a project session.`)
  return `${name}="${value.replace(/[\\"]/g, '\\$&')}"\n`
}

// The variables that select a signed-in account in the project user's own profile.
function signIn(tool, label, project, shared) {
  refuseLobbyTool(tool)
  const place = projectSignInPlace(project, shared)
  const folder = place && lstatSync(path.join(place.look, `${tool}-${label}`), { throwIfNoEntry: false })
  if (!folder?.isDirectory()) throw new SkillPackageError(`The account ${tool}/${label} is not shared with project sessions. Run gusta hyper doctor.`)
  return accountEnvironment(tool, label, {}, accounts(tool, place), place)
}

// `users` is what projectAccess (src/hyper-users.mjs) returned and `env` the room's environment, project channel
// included. null without the two users: the caller starts the tool itself.
export function projectLauncher({ users, env, shared }) {
  if (!users) return null
  const { service, project } = HYPER_USERS
  const folder = path.join(hyperStateDir(env), 'launch')
  const kept = Object.entries(env).filter(([name]) =>
    [...Object.values(PROJECT_ENV), 'GUSTA_HYPER', 'LANG', 'LANGUAGE'].includes(name) || name.startsWith('LC_'))
  const admin = async argv => {
    const { code, stderr } = await users.admin(argv)
    if (code !== 0) throw new Error(`${argv[0]} failed: ${stderr?.trim() || code}`)
  }
  const shell = async (script, options) => users.as(['env', `PATH=${await users.path()}`, 'sh', '-c', script], options)
  return {
    // Where the server asks a tool about its accounts and models. In the project's folder it would read the project's settings.
    outside: hyperStateDir(env),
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
    // The command that runs `tool` in `cwd`. `values` are the variables of this turn. The caller spawns it with
    // pipes, calls `stop` to end the tool and `release` when it has ended.
    async prepare({ tool, account = DEFAULT_ACCOUNT, args, cwd, values }) {
      // What Git lacks for the project user in this folder (ARCH-25), asked each turn: a later setting takes over.
      const identity = await users.invoke('./git-identity.mjs', 'identityEnvironment', cwd)
        .catch(error => { process.emitWarning(`The Git author of ${cwd} could not be checked: ${error.message}`); return {} })
      // The answer is project data: nothing but the author variables is taken from it.
      const author = IDENTITY_VARIABLES.filter(name => typeof identity?.[name] === 'string').map(name => [name, identity[name]])
      const environment = {
        ...Object.fromEntries(kept), HOME: users.project.home, PATH: await users.path(),
        ...signIn(tool, account, users.project, shared), ...Object.fromEntries(author), ...await handOverSettings(users.project.home), ...values,
      }
      const id = randomBytes(8).toString('hex'), unit = `gusta-room-${id}.service`, file = path.join(folder, id)
      const release = () => rmSync(file, { force: true })
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeFileSync(file, Object.entries(environment).map(line).join(''), { flag: 'wx', mode: 0o600 })
      return {
        command: 'sudo',
        args: ['-n', 'systemd-run', `--unit=${unit}`, `--uid=${project}`,
          // Only the tool ends with its turn. What it started detached goes on (HYPER-9).
          '--property=KillMode=process', '--property=UMask=0027', `--property=EnvironmentFile=${file}`,
          `--working-directory=${cwd}`, '--expand-environment=no', '--pipe', '--wait', '--collect', '--quiet',
          // systemd-run would look the tool up in root's PATH. env uses the session's.
          '--', '/usr/bin/env', tool, ...args],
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
    },
    // Hands a folder this process made, with `files` in it, to the project user. The server still reads it.
    async give(directory, files = []) {
      if (files.length) await admin(['chown', `${project}:${service}`, '--', ...files])
      await admin(['install', '-d', '-m', '2770', '-o', project, '-g', service, directory])
    },
    // Removes such a folder. Only its owner can remove it from the shared temporary folder.
    async take(directory) { await users.as(['rm', '-rf', '--', directory]) },
  }
}
