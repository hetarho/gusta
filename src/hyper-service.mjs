import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { inspect } from './hyper-doctor.mjs'
import { serverFile } from './hyper-contract.mjs'
import { callLocal } from './hyper-cli.mjs'

export const SERVICE = { readyMs: 15000 }
const unit = 'gusta-hyper.service'
const exec = promisify(execFile)
const quote = value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('\n', '\\n') + '"'
async function run(command, args, env) {
  try { const result = await exec(command, args, { env, timeout: 10000 }); return { code: 0, ...result } }
  catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' } }
}

export async function serviceCLI(command, args = [], deps = {}) {
  if (args.length) throw new Error(`Unexpected arguments: ${args.join(' ')}`)
  const env = deps.env ?? process.env, root = deps.root ?? process.cwd(), fs = deps.fs ?? { mkdir, readFile, writeFile }
  const call = deps.call ?? ((cmd, argv) => run(cmd, argv, env)), output = deps.output ?? (text => process.stdout.write(text))
  const now = deps.now ?? Date.now, sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const status = () => call('systemctl', ['--user', 'is-active', unit])
  const fail = message => { output(`${message}\n`); process.exitCode = 1 }
  const readServer = async () => { try { return JSON.parse(await fs.readFile(serverFile(env), 'utf8')) } catch { return null } }
  const address = server => server?.control?.host && server?.control?.port ? `http://${server.control.host.includes(':') ? `[${server.control.host}]` : server.control.host}:${server.control.port}` : null
  if (command === 'start') {
    if ((deps.platform ?? process.platform) !== 'linux') return fail('User services are unsupported here; use gusta hyper serve.')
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
    if (/[\r\n]/.test(root)) return fail('The root folder cannot contain a newline.')
    const rows = await (deps.inspect ?? inspect)({ env, deps: { root } })
    const missing = rows.filter(row => row.status === 'missing')
    if (missing.length) return fail(missing.map(row => `${row.id}: ${row.next}`).join('\n'))
    const dir = path.join(deps.home ?? homedir(), '.config', 'systemd', 'user')
    const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
    const environment = ['PATH', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME'].filter(key => env[key] !== undefined).map(key => `Environment=${quote(`${key}=${env[key]}`)}\n`).join('')
    const contents = `[Unit]\nDescription=GUSTA hyper orchestrator\n\n[Service]\nWorkingDirectory=${root.replaceAll('%', '%%')}\n${environment}ExecStart=${quote(process.execPath)} ${quote(cli)} hyper serve\nRestart=on-failure\nKillMode=process\n\n[Install]\nWantedBy=default.target\n`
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
