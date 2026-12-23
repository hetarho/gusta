import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { inspect } from './hyper-doctor.mjs'
import { serverFile } from './hyper-contract.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CLI, HYPER_USERS, asServiceUser, inspectUsers, run, unreachableInstall } from './hyper-users.mjs'

export const SERVICE = { readyMs: 15000 }
const unit = 'gusta-hyper.service'
// The server belongs to the service user, so the command that reaches it from any account names that user.
const PAIR = `Pair a device: sudo -H -u ${HYPER_USERS.service} ${process.execPath} ${CLI} hyper pair\n`
const quote = value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('\n', '\\n') + '"'
// Runs in this terminal, without a time limit: start waits for the server by itself.
const inTerminal = (command, args, options) => new Promise((resolve, reject) => {
  spawn(command, args, { ...options, stdio: 'inherit' }).on('error', reject).on('close', code => resolve(code ?? 1))
})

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
  if (linux && ['start', 'stop', 'status'].includes(command)) {
    const uid = deps.uid ?? process.getuid(), { service: user, problems } = await inspectUsers({ call })
    // Without the user, stop and status still reach a server of the caller's own account.
    if (!user && command === 'start') return fail(problems.map(problem => problem.en).join('\n') || `The service user ${HYPER_USERS.service} does not exist. Run gusta hyper first.`)
    if (user && user.uid !== uid) {
      const [program, ...argv] = await asServiceUser([process.execPath, CLI, 'hyper', command], { call, uid, interactive: true })
      const code = await (deps.inTerminal ?? inTerminal)(program, argv, { cwd: root, env })
      if (code !== 0) {
        const unreachable = await unreachableInstall({ call, uid })
        if (unreachable) output(`${unreachable}\n`)
        process.exitCode = code
      }
      return
    }
  }
  if (command === 'start') {
    if ((await status()).code === 0) {
      const server = await readServer()
      output(`Already running: ${address(server) ?? 'address unavailable'}\n${PAIR}`)
      return
    }
    const existing = await readServer()
    if (address(existing)) {
      try {
        await (deps.callLocal ?? callLocal)('/local/devices', undefined, { env, signal: AbortSignal.timeout(1000) })
        output(`Already running in the foreground: ${address(existing)}\n${PAIR}`)
        return
      } catch { /* stale server file */ }
    }
    if (/[\r\n]/.test(root)) return fail('The root folder cannot contain a newline.')
    const rows = await (deps.inspect ?? inspect)({ env, deps: { root } })
    // ARCH-1: a private network set up by hand has no client to probe; its host name in hyper-hosts stands for it.
    const byHand = rows.some(row => row.id === 'hyper-hosts' && row.status === 'ready')
    const missing = rows.filter(row => row.status === 'missing' && !(byHand && row.id === 'private-network'))
    if (missing.length) return fail(missing.map(row => `${row.id}: ${row.next}`).join('\n'))
    const dir = path.join(deps.home ?? homedir(), '.config', 'systemd', 'user')
    const environment = ['PATH', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME'].filter(key => env[key] !== undefined).map(key => `Environment=${quote(`${key}=${env[key]}`)}\n`).join('')
    const contents = `[Unit]\nDescription=GUSTA hyper orchestrator\n\n[Service]\nWorkingDirectory=${root.replaceAll('%', '%%')}\n${environment}ExecStart=${quote(process.execPath)} ${quote(CLI)} hyper serve\nRestart=on-failure\nKillMode=process\n\n[Install]\nWantedBy=default.target\n`
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, unit), contents)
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
          output(`Control: ${address(server)}\n${PAIR}`); return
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
