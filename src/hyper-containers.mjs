import { execFile } from 'node:child_process'
import { promisify, parseArgs } from 'node:util'
import { HYPER_USERS, inspectUsers, asProjectUser } from './hyper-users.mjs'

const exec = promisify(execFile)
const run = async (command, args) => {
  try { const { stdout, stderr } = await exec(command, args, { timeout: 120000 }); return { code: 0, stdout, stderr } }
  catch (error) { return { code: error.code || 1, stdout: error.stdout ?? '', stderr: error.stderr ?? error.message } }
}
const size = 65536
const user = HYPER_USERS.project
const projectEnv = uid => [`XDG_RUNTIME_DIR=/run/user/${uid}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${uid}/bus`, `DOCKER_HOST=unix:///run/user/${uid}/docker.sock`]
const ranges = text => text.split('\n').filter(Boolean).map(line => {
  const parts = line.split(':')
  if (parts.length !== 3 || !/^\d+$/.test(parts[1]) || !/^\d+$/.test(parts[2]) || Number(parts[2]) < 1) throw new Error('Cannot safely read subordinate ID allocations.')
  return { name: parts[0], start: Number(parts[1]), count: Number(parts[2]) }
})
const freeRange = entries => {
  let start = 100000
  for (const entry of [...entries].sort ( (a, b) => a.start - b.start)) {
    if (start + size <= entry.start) break
    start = Math.max(start, entry.start + entry.count)
  }
  if (start + size > 4294967295) throw new Error('No free subordinate ID range is available.')
  return `${start}-${start + size - 1}`
}

export async function containerStatus({ call = run, users = { inspectUsers, asProjectUser }, uid = process.getuid?.() } = {}) {
  const accounts = await users.inspectUsers({ call })
  if (!accounts.project || accounts.problems.length) return { ready: false, missing: [accounts.problems.map(p => p.en).join(' ') || 'Create the project user first.'] }
  const id = accounts.project.uid, missing = [], allocations = {}
  for (const kind of ['subuid', 'subgid']) {
    const result = await call('cat', [`/etc/${kind}`])
    if (result.code !== 0) throw new Error(`Cannot read /etc/${kind}.`)
    allocations[kind] = ranges(result.stdout)
    if (!allocations[kind].some(entry => (entry.name === user || entry.name === String(id)) && entry.count >= size)) missing.push(kind)
  }
  for (const command of ['newuidmap', 'newgidmap']) if ((await call('which', [command])).code !== 0) missing.push(command)
  if ((await call('loginctl', ['show-user', user, '--property=Linger', '--value'])).stdout?.trim() !== 'yes') missing.push('linger')
  const argv = await users.asProjectUser(['env', ...projectEnv(id), 'docker', 'info', '--format', '{{json .SecurityOptions}}'], { call, uid })
  const result = argv ? await call(argv[0], argv.slice(1)) : { code: 1 }
  if (result.code !== 0 || !/name=rootless(?:,|"|\b)/.test(result.stdout ?? '')) missing.push('rootless Docker daemon')
  return { ready: missing.length === 0, missing, socket: `/run/user/${id}/docker.sock`, allocations, uid: id }
}

export async function prepareContainers(options = {}) {
  const call = options.call ?? run, users = options.users ?? { inspectUsers, asProjectUser }, uid = options.uid ?? process.getuid?.()
  const status = await containerStatus({ call, users, uid })
  if (!status.allocations) throw new Error(status.missing.join(' '))
  const execute = async argv => {
    const command = uid === 0 ? argv : ['sudo', '-n', ...argv]
    const result = await call(command[0], command.slice(1))
    if (result.code !== 0) throw new Error(`${argv[0]} failed: ${result.stderr || result.stdout || result.code}`)
  }
  for (const [kind, flag] of [['subuid', '--add-subuids'], ['subgid', '--add-subgids']]) {
    if (status.missing.includes(kind)) await execute(['usermod', flag, freeRange(status.allocations[kind]), user])
  }
  if (status.missing.includes('newuidmap') || status.missing.includes('newgidmap')) await execute(['apt-get', 'install', '-y', 'uidmap'])
  if (status.missing.includes('linger')) await execute(['loginctl', 'enable-linger', user])
  if (status.missing.includes('rootless Docker daemon')) {
    const argv = await users.asProjectUser(['env', ...projectEnv(status.uid), 'dockerd-rootless-setuptool.sh', 'install'], { call, uid })
    if (!argv) throw new Error('Cannot run as the project user.')
    const result = await call(argv[0], argv.slice(1))
    if (result.code !== 0) throw new Error(`Rootless Docker setup failed; a system-wide daemon group is not an acceptable fallback: ${result.stderr || result.stdout || result.code}`)
  }
  return containerStatus({ call, users, uid })
}

export async function containersCLI(_command, args, deps = {}) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } })
  if (positionals.length !== 1 || !['prepare', 'status'].includes(positionals[0]) || (positionals[0] === 'prepare' && values.json)) throw new Error('Use gusta hyper containers prepare or status [--json].')
  const result = positionals[0] === 'prepare' ? await prepareContainers(deps) : await containerStatus(deps)
  const output = { ready: result.ready, missing: result.missing, ...(result.socket ? { socket: result.socket } : {}) }
  process.stdout.write(values.json ? `${JSON.stringify(output)}\n` : `${output.ready ? 'ready' : `missing: ${output.missing.join(', ')}`}${output.socket ? ` (${output.socket})` : ''}\n`)
  if (!output.ready) process.exitCode = 1
}
