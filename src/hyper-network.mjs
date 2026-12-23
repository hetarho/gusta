import { execFile } from 'node:child_process'
import { isIP } from 'node:net'
import { promisify } from 'node:util'

// One entry per private network client (ARCH-1: Tailscale).
// Command forms: https://tailscale.com/docs/reference/tailscale-cli/serve and .../up, validated there
// 2026-01-26; this serve form exists since client 1.52. Output texts follow the client source at v1.106.7.
export const NETWORKS = {
  tailscale: {
    client: 'tailscale',
    status: ['status', '--json'],
    // This machine's own addresses, one per line: https://tailscale.com/docs/reference/tailscale-cli
    addresses: ['ip'],
    // Without --timeout, up blocks until the owner approves. No auth key is ever passed.
    join: ['up', '--timeout=10s'],
    joinLink: /To authenticate, visit:\s+(https:\/\/\S+)/,
    // Sent by the client while an administrator has to approve the machine; the state carries no link.
    approvalPage: 'https://login.tailscale.com/admin/machines',
    serve: (httpsPort, port) => ['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${port}`],
    // serve waits, or exits 0 after printing a link, while HTTPS is off. It has no --timeout of its own.
    serveSeconds: 20,
    served: /Available within your tailnet/,
    httpsOff: /not enabled on your tailnet|to enable, visit|\/f\/serve|HTTPS[^\n]*(not enabled|disabled|must be enabled)/i,
    // HYPER-5: the sub-command that opens a port to the public internet.
    publicExposure: 'funnel',
  },
}
const tailscale = NETWORKS.tailscale

const exec = promisify(execFile)
async function run(command, args) {
  try {
    const { stdout, stderr } = await exec(command, args, { timeout: 30000 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return { code: typeof error.code === 'number' ? error.code : 1, missing: error.code === 'ENOENT', stdout: error.stdout ?? '', stderr: error.stderr || error.message }
  }
}

// `seconds` bounds the client with coreutils timeout inside sudo: a signal from the caller may not pass through sudo.
export function networkCommand(args, { sudo = false, seconds, network = tailscale } = {}) {
  if (args.includes(network.publicExposure)) throw new Error(`GUSTA never runs ${network.client} ${network.publicExposure}: it exposes a port to the public internet.`)
  const argv = [...(sudo ? ['sudo', '-n'] : []), ...(seconds ? ['timeout', String(seconds)] : []), network.client, ...args]
  return [argv[0], argv.slice(1)]
}

const said = result => [result.stderr, result.stdout].map(text => text?.trim()).filter(Boolean).join('\n') || `exit code ${result.code}`
const failed = message => ({ state: 'failed', message })

async function ask(call, args, options) {
  try { return await call(...networkCommand(args, options)) }
  catch (error) { return { code: 1, missing: error.code === 'ENOENT', stdout: '', stderr: error.message } }
}

// state: absent | joined (name) | needs-approval (link, when the client has one) | stopped (message, backend) | failed (message)
export async function networkStatus({ call = run } = {}) {
  const result = await ask(call, tailscale.status)
  if (result.missing) return { state: 'absent' }
  if (result.code !== 0) return failed(said(result))
  let status
  try { status = JSON.parse(result.stdout) } catch { return failed(said(result)) }
  const backend = status?.BackendState
  if (backend === 'Running') {
    const name = status.Self?.DNSName?.replace(/\.$/, '')
    return name ? { state: 'joined', name } : failed('The private network is running but reports no name for this machine.')
  }
  if (status?.AuthURL) return { state: 'needs-approval', link: status.AuthURL }
  if (backend === 'NeedsLogin') return { state: 'needs-approval' }
  if (backend === 'NeedsMachineAuth') return { state: 'needs-approval', link: tailscale.approvalPage }
  return { state: 'stopped', backend, message: `Private network client state: ${backend ?? 'unknown'}` }
}

// This server's own addresses on the private network. Empty without a client, on a failure or before joining.
export async function networkAddresses({ call = run } = {}) {
  const result = await ask(call, tailscale.addresses)
  return result.code === 0 ? result.stdout.split('\n').map(line => line.trim()).filter(line => isIP(line)) : []
}

// The join of each runner: {started, link, pending}. Pass the same `call` again to keep one join. The client's status
// does not always carry the link, or say that a join is under way.
const joins = new WeakMap()

// Starts the join unless the machine has joined, or a join is under way: then it only reads the status.
// Calls at the same time share one answer. Only a failed start, Stopped or the end of a membership allows another start.
export async function startJoin({ call = run, uid = process.getuid?.() } = {}) {
  const join = joins.get(call) ?? {}
  joins.set(call, join)
  join.pending ??= joinOnce(join, { call, uid }).finally(() => { join.pending = undefined })
  return join.pending
}

async function joinOnce(join, { call, uid }) {
  const waiting = (link, result = { state: 'needs-approval', link }) => { Object.assign(join, { started: true, link }); return result }
  const before = await networkStatus({ call })
  if (before.state === 'failed') return before
  if (before.link) return waiting(before.link, before)
  if (['absent', 'joined'].includes(before.state) || before.backend === 'Stopped') Object.assign(join, { started: false, link: undefined })
  if (['absent', 'joined'].includes(before.state)) return before
  if (join.started) return join.link ? waiting(join.link) : before
  const up = await ask(call, tailscale.join, { sudo: uid !== 0 })
  const after = await networkStatus({ call })
  if (after.state === 'joined') return after
  if (after.link) return waiting(after.link, after)
  const link = `${up.stderr}\n${up.stdout}`.match(tailscale.joinLink)?.[1]
  if (link) return waiting(link)
  // The client gives up waiting with an error while the join goes on.
  if (up.code !== 0 && after.backend !== 'Starting') return failed(said(up))
  join.started = true
  return after
}

const isPort = value => Number.isInteger(value) && value > 0 && value <= 65535

// Puts HTTPS on `httpsPort` in front of 127.0.0.1:<port>. Repeating it sets the same handler again.
// state: serving | owner-only (message, link) | refused (message) | failed (message)
export async function serveHttps({ port, httpsPort = 443, call = run, uid = process.getuid?.() } = {}) {
  if (!isPort(port) || !isPort(httpsPort)) return { state: 'refused', message: 'HTTPS is served only for a loopback port: give port numbers from 1 to 65535, not an address.' }
  const result = await ask(call, tailscale.serve(httpsPort, port), { sudo: uid !== 0, seconds: tailscale.serveSeconds })
  if (result.missing) return failed(said(result))
  const output = said(result)
  if (!tailscale.served.test(output) && tailscale.httpsOff.test(output)) return { state: 'owner-only', message: output, link: output.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0] }
  return result.code === 0 ? { state: 'serving' } : failed(output)
}
