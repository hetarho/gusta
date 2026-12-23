import { mkdir, readFile, readlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { blockingRows, inspect } from './hyper-doctor.mjs'
import { ownerDir, serverFile } from './hyper-contract.mjs'
import { callLocal } from './hyper-cli.mjs'
import { HYPER_RUNTIME, HYPER_USERS, NO_COPY, handToServiceUser, inspectUsers, run, runtimeVersion, servicePath, serveRefusal } from './hyper-users.mjs'

export const SERVICE = { readyMs: 15000 }
const unit = 'gusta-hyper.service'
const quote = value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('\n', '\\n') + '"'

export const versionRoot = env => path.join(path.dirname(path.dirname(ownerDir(env))), 'versions')
export const stableCommand = env => path.join(path.dirname(versionRoot(env)), 'bin', 'gusta')

// The version a promotion selected for prod: where the stable command leads inside the versions folder, else null.
export async function selectedVersion(env, read = readlink) {
  let executable
  try { executable = await read(stableCommand(env)) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const [version, ...rest] = path.relative(versionRoot(env), executable).split(path.sep)
  return version !== '..' && rest.length ? { version, executable } : null
}

// prod alone runs turns. `mixed` signals the server first, which ends them itself, and then kills what is left of the
// lobby's, also after a server that was killed. Project sessions and the work they start are in units of their own
// (src/hyper-launch.mjs) and go on (HYPER-9). The limit bounds a stop that a process of another user holds up.
const STOPPING = { prod: 'KillMode=mixed\nTimeoutStopSec=30\n' }
// Both instances use the same unit format. Only prod is enabled across reboots.
export async function writeHyperUnit({ name, root, home, env, PATH, executable, instance = 'prod', fs = { mkdir, writeFile } }) {
  if (/[\r\n]/.test(root)) throw new Error('The root folder cannot contain a newline.')
  const dir = path.join(home, '.config', 'systemd', 'user')
  const environment = Object.entries({ PATH, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, XDG_STATE_HOME: env.XDG_STATE_HOME, XDG_DATA_HOME: env.XDG_DATA_HOME })
    .filter(([, value]) => value !== undefined).map(([key, value]) => `Environment=${quote(`${key}=${value}`)}\n`).join('')
  const description = instance === 'dev' ? 'GUSTA hyper dev control plane' : instance === 'watcher' ? 'GUSTA hyper promotion recovery' : 'GUSTA hyper orchestrator'
  const args = instance === 'dev' ? ' hyper serve --instance dev' : instance === 'watcher' ? ' hyper owner _watch' : ' hyper serve'
  const type = instance === 'watcher' ? 'Type=oneshot\n' : ''
  const contents = `[Unit]\nDescription=${description}\n\n[Service]\n${type}WorkingDirectory=${root.replaceAll('%', '%%')}\n${environment}ExecStart=${quote(executable)}${args}\nRestart=on-failure\n${STOPPING[instance] ?? 'KillMode=process\n'}\n[Install]\nWantedBy=default.target\n`
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, name), contents)
}

export async function serviceCLI(command, args = [], deps = {}) {
  if (args.length) throw new Error(`Unexpected arguments: ${args.join(' ')}`)
  const env = deps.env ?? process.env, root = deps.root ?? process.cwd(), fs = deps.fs ?? { mkdir, readFile, writeFile }
  const call = deps.call ?? ((cmd, argv) => run(cmd, argv, { env, timeout: 10000 })), output = deps.output ?? (text => process.stdout.write(text))
  const now = deps.now ?? Date.now, sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const status = () => call('systemctl', ['--user', 'is-active', unit])
  const fail = message => { output(`${message}\n`); process.exitCode = 1 }
  const readServer = async () => { try { return JSON.parse(await fs.readFile(serverFile(env), 'utf8')) } catch { return null } }
  const address = server => server?.control?.host && server?.control?.port ? `http://${server.control.host.includes(':') ? `[${server.control.host}]` : server.control.host}:${server.control.port}` : null
  const linux = (deps.platform ?? process.platform) === 'linux'
  if (command === 'start' && !linux) return fail('User services are unsupported here; use gusta hyper serve.')
  if (command === 'start') {
    const { service, problems } = await inspectUsers({ call })
    if (!service) return fail(problems.map(problem => problem.en).join('\n') || `The service user ${HYPER_USERS.service} does not exist. Run gusta hyper first.`)
  }
  // Without the service user, stop and status still reach a server of the caller's own account.
  if (['start', 'stop', 'status'].includes(command) && await handToServiceUser([command], { call, uid: deps.uid, platform: deps.platform, inTerminal: deps.inTerminal, cwd: root, env, output })) return
  if (command === 'start') {
    if ((await status()).code === 0) {
      const server = await readServer()
      output(`Already running: ${address(server) ?? 'address unavailable'}\nPair a device: gusta hyper pair\n`)
      return
    }
    const existing = await readServer()
    if (address(existing)) {
      try {
        await (deps.callLocal ?? callLocal)('/local/devices', undefined, { env, signal: AbortSignal.timeout(1000) })
        output(`Already running in the foreground: ${address(existing)}\nPair a device: gusta hyper pair\n`)
        return
      } catch { /* stale server file */ }
    }
    const refused = await serveRefusal({ call, uid: deps.uid, platform: deps.platform, load: deps.load })
    if (refused) return fail(refused)
    if (!await runtimeVersion({ call })) return fail(NO_COPY)
    if (/[\r\n]/.test(root)) return fail('The root folder cannot contain a newline.')
    // The caller's PATH may name folders that project work can write to, so the check and the unit use a fixed one.
    const home = deps.home ?? homedir(), PATH = await servicePath({ uid: deps.uid ?? process.getuid(), home }, { call })
    const rows = await (deps.inspect ?? inspect)({ env: { ...env, PATH }, deps: { root } })
    const missing = blockingRows(rows)
    if (missing.length) return fail(missing.map(row => `${row.id}: ${row.next}`).join('\n'))
    // An upgrade the owner kept stays: the unit names that version, not the server's first copy.
    const selected = await selectedVersion(env, deps.readlink)
    await writeHyperUnit({ name: unit, root, home, env, PATH: selected ? `${path.dirname(stableCommand(env))}:${PATH}` : PATH,
      executable: selected?.executable ?? HYPER_RUNTIME.gusta, fs })
    for (const argv of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', unit]]) {
      const result = await call('systemctl', argv)
      if (result.code !== 0) return fail(`systemctl ${argv.join(' ')} failed: ${result.stderr}`)
    }
    const deadline = now() + SERVICE.readyMs
    do {
      const server = await readServer()
      if (address(server)) {
        try {
          await (deps.callLocal ?? callLocal)('/local/devices', undefined, { env, signal: AbortSignal.timeout(Math.max(1, deadline - now())) })
          output(`Control: ${address(server)}\nPair a device: gusta hyper pair\n`); return
        } catch { /* wait for the current server */ }
      }
      if (now() >= deadline) break
      await sleep(Math.min(100, deadline - now()))
    } while (true)
    return fail('Server did not become ready; check systemctl --user status gusta-hyper.service.')
  }
  if (command === 'stop') {
    const result = await call('systemctl', ['--user', 'stop', unit])
    if (result.code !== 0) return fail(`Could not stop service: ${result.stderr}`)
    output('Service stopped.\n'); return
  }
  if (command === 'status') {
    const result = await status(), state = result.stdout.trim() || 'inactive'
    let count = 'unavailable'
    if (result.code === 0) {
      try { const devices = await (deps.callLocal ?? callLocal)('/local/devices', undefined, { env }); count = String(Array.isArray(devices) ? devices.length : devices.devices.length) } catch { /* server unavailable */ }
    }
    output(`Service: ${state}\nControl: ${address(await readServer()) ?? 'unavailable'}\nPaired devices: ${count}\n`); return
  }
  throw new Error(`Unknown service command: ${command}`)
}
