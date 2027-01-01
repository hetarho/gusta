// The service units of a hosted product (ARCH-32): one that builds a version and one that runs it, both as the project
// user and apart from the server's own unit, so that a product outlives a restart of the server.
// Every call of the administrator is short. Its argument lists are readable by every user of the machine: the saved
// values reach a unit through its environment file alone.
import nodeFs from 'node:fs'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createLiveStore, LIVE } from './publish-live-store.mjs'
import { HOST_USERS, projectAccess, run } from './host-users.mjs'

export const UNIT_PREFIX = 'gusta-live-'
// `limitMs`: after it systemd ends a build that has not ended. `pollMs`: how often the server asks whether it has.
const BUILD = { limitMs: 1_800_000, pollMs: 1_000 }
// Seconds a stopped unit gets before what is left of it is killed. A stop must fit into one administrator call.
const STOP_SEC = 10
// How long the listing of a port may take. A visitor waits for it.
const LISTED_MS = 5_000
// Every TCP socket of this machine on a port, each with the control group it was opened in. No administrator rights.
export const portListing = port => ['ss', '-H', '-tan', '--cgroup', `sport = :${port}`]
const NO_LISTING = 'The server needs `ss` with its --cgroup option to tell whose the port of a product is. Install or update the system package iproute2 (iproute on Fedora). gusta vps doctor checks it.'
const NO_USERS = `This server has no ${HOST_USERS.project} user, so it hosts nothing. Run gusta vps.`

// Ids as the store checks them (src/publish-live-store.mjs). None has a dot, which separates the parts of a unit name.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const UNIT = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.([A-Za-z0-9][A-Za-z0-9_-]{0,63})(\.build)?\.service$/

function checked(what, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error(`The id of a ${what} has letters, digits, - and _ only, 64 at most.`)
  return id
}

// The unit that runs a version of a project, or with `build` the one that builds it.
export const unitName = (project, version, { build = false } = {}) =>
  `${UNIT_PREFIX}${checked('project', project)}.${checked('version', version)}${build ? '.build' : ''}.service`
// What the names of every product unit start with, or of those of one project.
export const unitPrefix = project => project === undefined ? UNIT_PREFIX : `${UNIT_PREFIX}${checked('project', project)}.`
// {project, version, build} of a product unit's name, or null for any other name.
export function unitParts(name) {
  const parts = typeof name === 'string' && name.startsWith(UNIT_PREFIX) ? UNIT.exec(name.slice(UNIT_PREFIX.length)) : null
  return parts && { project: parts[1], version: parts[2], build: Boolean(parts[3]) }
}

// The start of a running version: `$0` is the serve command and `$@` the command that keeps its output. The serve
// command takes this process over, so its end is the unit's end even while a process it left behind holds the output.
// The keeper runs beside it without the product's variables (`exec -c`), which could change how it runs. It says on
// its descriptor 3 that it reads: systemd's SIGTERM, which follows the serve command's end, would end it before that.
const SERVED = `exec 4>&1
coproc gusta_keeper { exec -c "$@" 3>&1 >&4 4>&-; }
read -r gusta_ready <&"\${gusta_keeper[0]}" || exit 1
exec /bin/sh -c "$0" >&"\${gusta_keeper[1]}" 2>&1 4>&-`
// Runs inside the unit as the project user, between the product and the output file that systemd opened for the unit.
// It holds the file for writing only. A file that would pass the cap (its argument, in bytes) starts again with the
// newest half of the output, from the start of a line: a saved value that was cut in two would escape its mask.
const KEEPER = `const fs = require('node:fs'), cap = Number(process.argv[1]), half = cap >> 1
let size = fs.fstatSync(1).size, kept = [], held = 0, whole = true, skip = false
process.on('SIGTERM', () => {})
process.stdin.on('data', chunk => {
  if (skip) {
    const end = chunk.indexOf(10)
    if (end === -1) return
    chunk = chunk.subarray(end + 1)
    skip = false
  }
  kept.push(chunk)
  held += chunk.length
  while (held - kept[0].length >= half) { held -= kept.shift().length; whole = false }
  if (size + chunk.length <= cap) { fs.writeSync(1, chunk); size += chunk.length; return }
  const all = Buffer.concat(kept), from = Math.max(all.length - half, 0), end = all.indexOf(10, from)
  const tail = whole && from === 0 ? all : end === -1 ? Buffer.alloc(0) : all.subarray(end + 1)
  skip = tail !== all && end === -1
  fs.ftruncateSync(1, 0)
  fs.writeSync(1, tail)
  size = held = tail.length
  kept = [tail]
  whole = true
})
fs.writeSync(3, '\\n')
fs.closeSync(3)`

const said = (argv, { code, stderr }) => `${argv[0]} ${argv[1].startsWith('-') ? '' : `${argv[1]} `}failed: ${String(stderr ?? '').trim().slice(-500) || `exit code ${code}`}`
const shown = text => Object.fromEntries(text.split('\n').flatMap(entry => {
  const at = entry.indexOf('=')
  return at > 0 ? [[entry.slice(0, at), entry.slice(at + 1).trim()]] : []
}))

/**
 * Every function answers `{ ok: true, … }` or `{ ok: false, reason }` and throws nothing.
 * `deps.projectAccess` is projectAccess of src/host-users.mjs, `deps.folder` the store's folder of a project,
 * `deps.fs` node:fs or a stand-in for it, `deps.sleep` waits the given milliseconds, `deps.run` is run of
 * src/host-users.mjs, which calls a command as the server's own user.
 */
export function createLiveUnits({ env = process.env, deps = {} } = {}) {
  const fs = deps.fs ?? nodeFs
  const sleep = deps.sleep ?? pause
  const call = deps.run ?? run
  const folder = deps.folder ?? createLiveStore({ env }).folder
  // Port → {running, next}: the listing of it that runs now and the one that starts after that.
  const listings = new Map()
  let users

  // Throws why this server runs no unit.
  async function access() {
    users ??= await (deps.projectAccess ?? projectAccess)({ env })
    if (!users) throw new Error(NO_USERS)
    return users
  }
  const answered = async work => {
    try { return await work(await access()) } catch (error) { return { ok: false, reason: error.message } }
  }
  // The administrator's reply to one short command. Throws on a refusal.
  async function admin(argv) {
    const reply = await (await access()).admin(argv)
    if (reply.code !== 0) throw new Error(said(argv, reply))
    return String(reply.stdout ?? '')
  }
  function productUnit(name) {
    if (!unitParts(name)) throw new Error(`${name} is not the unit of a hosted product.`)
    return name
  }

  // One file per version, the service user's alone. A version's output survives its restarts.
  const outputFile = (project, version, { build = false } = {}) =>
    path.join(folder(project), 'output', `${checked('version', version)}${build ? '.build' : ''}.log`)
  // systemd opens the file with its own rights before the unit's user takes over, and would create a missing one as root's.
  function prepare(file, { fresh = false } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, '', { flag: fresh ? 'w' : 'a', mode: 0o600 })
  }
  // The end of a file, `limit` bytes at most, from the start of a line when the file is longer.
  function lastOf(file, limit) {
    const handle = fs.openSync(file, 'r')
    try {
      const { size } = fs.fstatSync(handle), length = Math.min(size, limit), buffer = Buffer.alloc(length)
      fs.readSync(handle, buffer, 0, length, size - length)
      return (size > length ? buffer.subarray(buffer.indexOf(10) + 1 || length) : buffer).toString('utf8')
    } finally { fs.closeSync(handle) }
  }

  // What every product unit gets. `command` runs in a shell of the project user, in `cwd`.
  const common = async ({ unit, cwd, envFile, output }) => ['systemd-run', `--unit=${unit}`, `--uid=${HOST_USERS.project}`,
    // The end of a unit takes everything it started, detached processes included.
    '--property=KillMode=control-group', `--property=TimeoutStopSec=${STOP_SEC}`, '--property=UMask=0027',
    `--property=EnvironmentFile=${envFile}`, `--property=StandardOutput=append:${output}`,
    // The tools of a project session. A saved PATH replaces it: the file's lines come after the unit's own variables.
    `--setenv=PATH=${await (await access()).path()}`, `--working-directory=${cwd}`, '--expand-environment=no', '--quiet']

  function request({ cwd, command, envFile }) {
    for (const [what, value] of Object.entries({ 'working directory': cwd, command, 'environment file': envFile })) {
      if (typeof value !== 'string' || !value.trim()) throw new Error(`A product unit needs its ${what}.`)
    }
    if (!path.isAbsolute(cwd) || !path.isAbsolute(envFile)) throw new Error('A product unit needs absolute paths.')
  }

  async function state(name) {
    const unit = productUnit(name)
    const { LoadState, ActiveState, SubState, Result, ExecMainStatus, NRestarts } = shown(await admin(['systemctl', 'show', unit, '--property=LoadState,ActiveState,SubState,Result,ExecMainStatus,NRestarts']))
    if (!ActiveState) throw new Error(`systemctl show told no state of ${unit}.`)
    return { loaded: LoadState === 'loaded', active: ActiveState, sub: SubState, result: Result, status: Number(ExecMainStatus), restarts: Number(NRestarts) || 0 }
  }

  // A unit that is gone counts as stopped. A unit that failed stays known to systemd until it is forgotten here.
  async function stopUnit(name) {
    const unit = productUnit(name)
    const stopped = await (await access()).admin(['systemctl', 'stop', unit])
    if (stopped.code !== 0 && (await state(unit)).loaded) throw new Error(said(['systemctl', 'stop'], stopped))
    await (await access()).admin(['systemctl', 'reset-failed', unit])
  }

  // The sockets of a port now: {state, from, group}. `from` is the port at the other end of a connection.
  async function list(port) {
    const [command, ...args] = portListing(port), listed = await call(command, args, { timeout: LISTED_MS })
    // The first line alone: an ss that does not know an option prints its whole usage after it.
    if (listed.code !== 0) throw new Error(`${said([command, ...args], { ...listed, stderr: listed.stderr.trim().split('\n')[0] })}. ${NO_LISTING}`)
    return listed.stdout.split('\n').filter(line => line.trim()).map(line => {
      const [state, , , , peer] = line.trim().split(/\s+/)
      return { state, from: Number(/:(\d+)$/.exec(peer)?.[1]), group: /\scgroup:(\S+)/.exec(line)?.[1] ?? '' }
    })
  }
  // A listing that starts after this call, so that it knows a connection opened before it. Calls that come together
  // share one, and one runs at a time for a port: visitors must not start a process each.
  function sockets(port) {
    const turn = listings.get(port) ?? {}
    listings.set(port, turn)
    turn.next ??= Promise.resolve(turn.running).catch(() => {}).then(() => {
      turn.running = turn.next
      turn.next = undefined
      return list(port)
    }).finally(() => { if (!turn.next) listings.delete(port) })
    return turn.next
  }

  return {
    outputFile,

    /**
     * Starts the unit that runs a version and returns once systemd has taken it. The unit starts again whenever its
     * process ends by itself, and is left failed after LIVE.restartLimit starts within LIVE.restartWindowMs.
     * `envFile` is the version's copy of the saved values (the store's copyValues), which stays where it is.
     * `dataDir` is the folder that the product keeps its data in, which the caller has made.
     * @param {{ project: string, version: string, cwd: string, port: number, command: string, envFile: string, dataDir: string }} request
     */
    start: ({ project, version, cwd, port, command, envFile, dataDir }) => answered(async server => {
      const unit = unitName(project, version), output = outputFile(project, version)
      request({ cwd, command, envFile })
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('A product unit needs its port.')
      if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new Error('A product unit needs the absolute path of its data folder.')
      prepare(output)
      // An earlier unit of this version that kept ending would hold the name.
      await server.admin(['systemctl', 'reset-failed', unit])
      await admin([...await common({ unit, cwd, envFile, output }),
        // A saved DATA_DIR replaces it as a saved PATH does. A build gets none (WEB-48).
        `--setenv=DATA_DIR=${dataDir}`, '--property=Restart=always',
        `--property=StartLimitBurst=${LIVE.restartLimit}`, `--property=StartLimitIntervalSec=${LIVE.restartWindowMs}ms`,
        // PORT is set last, so a saved value of that name cannot move the product off the port the server asks.
        // -p: a saved BASH_ENV or SHELLOPTS is the product's and does not change the start itself.
        '--', '/usr/bin/env', `PORT=${port}`, '/bin/bash', '-p', '-c', SERVED, command, `${server.copy}/bin/node`, '-e', KEEPER, String(LIVE.outputBytes)])
      return { ok: true, unit, output }
    }),

    /**
     * Runs the build of a version in a unit of its own and waits for its end. `ok` is true for exit status 0
     * and a unit that is gone afterwards.
     * `output` is the end of what it printed, LIVE.recordBytes at most and not masked: the caller masks it before it
     * is kept or shown. `result` is systemd's word for how it ended (`exit-code`, `signal`, `timeout`…).
     * @param {{ project: string, version: string, cwd: string, command: string, envFile: string }} request
     */
    build: ({ project, version, cwd, command, envFile }) => answered(async server => {
      const unit = unitName(project, version, { build: true }), output = outputFile(project, version, { build: true })
      request({ cwd, command, envFile })
      prepare(output, { fresh: true })
      try {
        await server.admin(['systemctl', 'reset-failed', unit])
        // The unit stays after its process so that its end can be read.
        await admin([...await common({ unit, cwd, envFile, output }), '--property=RemainAfterExit=yes',
          `--property=RuntimeMaxSec=${BUILD.limitMs}ms`, '--', '/bin/sh', '-c', command])
        let ended, failure, left = ''
        try {
          for (let waited = 0; !ended && waited <= BUILD.limitMs + STOP_SEC * 1000; waited += BUILD.pollMs) {
            await sleep(BUILD.pollMs)
            const now = await state(unit)
            if (now.active === 'failed' || now.active === 'inactive' || now.sub === 'exited') ended = now
          }
        } catch (error) { failure = error.message }
        // What the build left running would go on beside the version, so a refused stop fails the build as well.
        try { await stopUnit(unit) } catch (error) { left = `The unit of the build could not be stopped: ${error.message}` }
        const because = reason => [reason, left].filter(Boolean).join(' ')
        if (failure) return { ok: false, reason: because(failure) }
        const text = lastOf(output, LIVE.recordBytes)
        if (!ended) return { ok: false, reason: because('The build did not end in its time.'), output: text }
        if (!ended.loaded) return { ok: false, reason: because('The build was stopped before its end.'), output: text }
        const { result, status: code } = ended
        if (result === 'success' && code === 0) return left ? { ok: false, reason: left, code, result, output: text } : { ok: true, code, result, output: text }
        const reason = result === 'timeout' ? `The build was ended after ${BUILD.limitMs / 60_000} minutes.`
          : result === 'exit-code' ? `The build ended with exit status ${code}.` : `The build ended: ${result}.`
        return { ok: false, reason: because(reason), code: result === 'exit-code' ? code : null, result, output: text }
      } finally { fs.rmSync(output, { force: true }) }
    }),

    // `running`: systemd holds the unit up, a restart between two runs included. The unit is `deactivating` until
    // every process its last run left has ended. `keepsEnding`: systemd gave the unit up after too many starts, and it
    // stays stopped until it is started here again. Only that leaves a unit that always restarts failed. systemd's
    // result does not tell it, because it names how the last run ended when that was not with 0.
    running: name => answered(async () => {
      const { active, sub, restarts } = await state(name)
      return { ok: true, running: ['active', 'activating', 'deactivating', 'reloading'].includes(active) && sub !== 'exited', keepsEnding: sub === 'failed' && !unitParts(name).build, state: active, restarts }
    }),

    // `held`: the unit listens on the port and nothing else does. With `from`, the local port of a connection to it
    // that is open already, that connection is the unit's too. It then stays so: when the unit ends, the connection
    // is reset, and whatever takes the port gets nothing of it.
    // The whole path of a control group counts: the project user can have a unit of the same name in its own manager.
    holds: (name, port, from) => answered(async () => {
      const group = `/system.slice/${productUnit(name)}`, found = await sockets(port)
      const own = socket => socket.group === group || socket.group.startsWith(`${group}/`)
      const listening = found.filter(({ state }) => state === 'LISTEN')
      const connected = found.filter(socket => socket.state !== 'LISTEN' && socket.from === from)
      // A listener that waits for the first data (TCP_DEFER_ACCEPT) leaves the connection in SYN-RECV, which has no
      // group. It belongs to one of the listeners and ends with it.
      const held = listening.length > 0 && listening.every(own)
        && (from === undefined || (connected.length > 0 && connected.every(socket => socket.state === 'SYN-RECV' || own(socket))))
      return { ok: true, held }
    }),

    stop: name => answered(async () => {
      await stopUnit(name)
      return { ok: true }
    }),

    // The names of the product units systemd knows, ended ones it still holds included. `prefix` comes from unitPrefix.
    list: (prefix = UNIT_PREFIX) => answered(async () => {
      if (typeof prefix !== 'string' || !prefix.startsWith(UNIT_PREFIX) || !/^[A-Za-z0-9_.-]+$/.test(prefix)) throw new Error('A list of product units needs the prefix of their names.')
      const text = await admin(['systemctl', 'list-units', '--all', '--plain', '--no-legend', '--type=service', `${prefix}*`])
      const units = text.split('\n').flatMap(entry => entry.split(/\s+/).filter(word => word.startsWith(prefix) && unitParts(word)).slice(0, 1))
      return { ok: true, units: units.sort() }
    }),
  }
}
