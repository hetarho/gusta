// The dev control plane has no engines, journal, preview listener or writable services.
import * as fs from 'node:fs/promises'
import http from 'node:http'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONTRACT, notHosting, ownerDir, serverFile, webStateDir } from './web-contract.mjs'
import { networkCommand } from './host-network.mjs'
import { openOwner } from './web-owner.mjs'
import { SERVICE, writeHostUnit } from './host-service.mjs'
import { run, servicePath } from './host-users.mjs'
import { effectiveSettings, readGlobalSettings, SETTINGS } from './settings.mjs'

export const PROTOCOL = 1
export const SUPPORTED_PROTOCOLS = [PROTOCOL]

// The routes of the hosted product. Dev answers them itself: prod's product is not shown as if dev held it (ARCH-32).
const LIVE_ROUTES = Object.keys(CONTRACT.routes).filter(name => /^\/api\/rooms\/:id\/live(?:\/|$)/.test(CONTRACT.routes[name].path))

// All other contract routes and all local/project routes are refused.
export const DEV_ROUTES = {
  session: 'own', ownerScreens: 'own', additions: 'own',
  events: 'prod', theme: 'prod', rooms: 'prod', report: 'prod', notices: 'prod', projects: 'prod',
  previews: 'prod', accounts: 'prod', signInState: 'prod', rights: 'prod', roomProgress: 'prod', roomExhibits: 'prod', roomReleases: 'prod', roomSettings: 'prod', settings: 'prod', roomDefaults: 'prod', roomInbox: 'prod', roomKit: 'prod',
  domain: 'prod', version: 'prod', tools: 'prod', memory: 'prod', lobbyModel: 'prod', roomModel: 'prod',
  lobbyConversations: 'prod', lobbyConversation: 'prod', roomConversations: 'prod', roomConversation: 'prod',
  lobbyWaiting: 'prod', roomWaiting: 'prod',
  ...Object.fromEntries(LIVE_ROUTES.map(name => [name, 'own'])),
}

// Per SERVICES entry: reads go to prod except the owner's working-tree data.
export const DEV_SERVICES = {
  projects: 'prod owns project state and mutations',
  conversations: 'prod owns the open tabs and the history',
  files: 'prod owns chat attachments and their storage',
  rooms: 'prod owns the room engines and history',
  notices: 'prod owns the notice writer',
  push: 'prod owns subscriptions and sends notifications',
  lobby: 'prod owns the lobby engine',
  previews: 'prod owns preview processes and listener',
  live: 'prod owns the hosted products: dev starts, stops and routes none',
  accounts: 'prod owns account changes and sign-in processes',
  rights: 'prod owns rights requests and decisions',
  letters: 'prod owns the letters between projects',
  progress: 'prod reads the projects',
  exhibits: 'prod reads the projects',
  releases: 'prod reads the projects and holds the published commit',
  settings: 'prod owns the settings files',
  defaults: 'prod owns the learned defaults',
  inbox: 'prod settles the entries',
  kit: 'prod installs and updates the GUSTA of a project',
  external: 'prod owns external codes and sessions',
  externalHost: 'prod owns the external host name and its listener',
  domain: 'prod owns domain configuration',
  owner: 'read the working tree without notices or writes',
  memory: 'prod owns memory changes',
  upgrade: 'prod owns version and upgrade operations',
  tools: 'prod checks and updates the agent tools: dev runs no check and starts no update',
  theme: 'prod owns the theme choice',
}

const unit = 'gusta-hyper-dev.service'
const viewOnly = 'The dev instance is view-only.'
export const devRefusal = () => Object.assign(new Error(viewOnly), { statusCode: 409 })

const NOT_HOSTED = 'Nothing is hosted here: the dev instance holds no product. The production control plane does.'
export const devLiveRoutes = LIVE_ROUTES.map(name => ({ ...CONTRACT.routes[name], handler: () => {
  if (name === 'live') return notHosting(NOT_HOSTED)
  throw Object.assign(new Error(NOT_HOSTED), { statusCode: 409 })
} }))

export function validateHostPorts(settings) {
  const keys = ['web-port', 'host-dev-port', 'publish-preview-port', 'publish-external-port']
  const seen = new Map()
  for (const key of keys) {
    const port = Number(settings[key] ?? SETTINGS[key].default)
    // 0 asks for any free port, so two of them never collide.
    if (port === 0) continue
    if (seen.has(port)) throw new Error(`${key} and ${seen.get(port)} must differ. Change ${key}: gusta config set --global ${key} <port>`)
    seen.set(port, key)
  }
}

export function devAddress(settings) {
  const names = settings['web-hostnames'] ?? '-'
  const host = names === '-' ? settings['web-bind'] : names.split(',')[0].trim()
  const bracketed = isIP(host) === 6 ? `[${host}]` : host
  return `https://${bracketed}:${settings['host-dev-port'] ?? SETTINGS['host-dev-port'].default}`
}

// openOwner's tree reader is shared with prod. Its setup operations only check existing directories here;
// its one ref lookup reads the real ref without starting git or allowing any repository operation to write.
export async function createDevOwner({ env }) {
  const dir = ownerDir(env), gitDir = path.join(dir, '.git')
  const ensureDirectory = async name => {
    if (!(await fs.stat(name)).isDirectory()) throw new Error(`The owner folder is not ready: ${name}`)
  }
  const readRef = async () => {
    let value
    try { value = (await fs.readFile(path.join(gitDir, 'refs/gusta/prod'), 'utf8')).trim() }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      const packed = await fs.readFile(path.join(gitDir, 'packed-refs'), 'utf8')
      value = packed.split('\n').find(line => line.endsWith(' refs/gusta/prod'))?.split(' ')[0]
    }
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value ?? '')) throw new Error('The owner production reference is unavailable.')
    return Buffer.from(`${value}\n`)
  }
  const readOnlyGit = async (_dir, args) => {
    if (args.join(' ') === 'rev-parse --verify --quiet refs/gusta/prod^{commit}') return readRef()
    throw new Error('The dev owner reader cannot change the repository.')
  }
  const owner = await openOwner({ env, fs: { ...fs, mkdir: ensureDirectory, chmod: ensureDirectory }, git: readOnlyGit })
  const read = async () => {
    let baseOnly = false
    try { baseOnly = JSON.parse(await fs.readFile(path.join(webStateDir(env), 'upgrade-candidate.json'), 'utf8')).baseOnly === true }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    return baseOnly ? { theme: {}, screens: [], skipped: [], additions: [] } : owner.read('tree')
  }
  return {
    async theme() {
      const lines = Object.entries((await read()).theme ?? {}).map(([name, value]) => `  --${name}: ${value};\n`)
      return lines.length ? `:root {\n${lines.join('')}}\n` : ''
    },
    async screens() { const { screens, skipped } = await read(); return { screens, skipped } },
    async additions() { return { additions: (await read()).additions.map(({ name, purpose, off }) => ({ name, purpose, off: off === true })) } },
  }
}

const unavailable = () => Object.assign(new Error('The production control plane is unavailable or incompatible.'), { statusCode: 503 })

// Forward only the cookie and reconnect information; never the local or project credentials.
export async function forwardDevRead(req, res, { env, request = http.request, readFile = fs.readFile }) {
  let server
  try { server = JSON.parse(await readFile(serverFile(env), 'utf8')) } catch { server = {} }
  const protocol = Number.isInteger(server?.protocol) ? server.protocol : 'unknown'
  if (!SUPPORTED_PROTOCOLS.includes(protocol)) {
    throw Object.assign(new Error(`Production protocol ${protocol} is not supported by dev protocol ${PROTOCOL} (supported: ${SUPPORTED_PROTOCOLS.join(', ')}).`), { statusCode: 409 })
  }
  const control = server.control
  const host = control?.host, port = control?.port
  if (typeof host !== 'string' || !isIP(host) || ['0.0.0.0', '[::]', '[::ffff:0:0]'].includes(new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}`).hostname)
      || !Number.isInteger(port) || port < 1 || port > 65535) throw unavailable()
  const headers = Object.fromEntries(['host', 'cookie', 'last-event-id', 'accept'].filter(key => req.headers[key] !== undefined).map(key => [key, req.headers[key]]))
  await new Promise((resolve, reject) => {
    let answered = false
    const upstream = request({ host, port, method: 'GET', path: req.url, headers, agent: false }, incoming => {
      answered = true
      const forwarded = Object.fromEntries(['content-type', 'cache-control', 'content-length'].filter(key => incoming.headers[key] !== undefined).map(key => [key, incoming.headers[key]]))
      res.writeHead(incoming.statusCode, forwarded)
      incoming.pipe(res)
      incoming.on('error', () => res.destroy())
      resolve()
    })
    upstream.on('error', () => { if (answered) res.destroy(); else reject(unavailable()) })
    res.once('close', () => upstream.destroy())
    upstream.end()
  })
}

async function settingsFor(deps) {
  if (deps.settings) return deps.settings
  const { settings, errors } = effectiveSettings(null, null, await readGlobalSettings())
  if (errors.length) throw new Error('The global settings have invalid values.')
  return Object.fromEntries(settings.map(({ key, value }) => [key, value]))
}

async function waitForDev({ env, port, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), readFile = fs.readFile, request = http.request }) {
  const deadline = now() + SERVICE.readyMs
  do {
    try {
      const { control } = JSON.parse(await readFile(path.join(path.dirname(serverFile(env)), 'server-dev.json'), 'utf8'))
      if (isIP(control?.host) && control.port === port) {
        const ready = await new Promise(resolve => {
          const req = request({ host: control.host, port, path: CONTRACT.routes.session.path, method: 'GET', headers: { host: control.host.includes(':') ? `[${control.host}]:${port}` : `${control.host}:${port}` }, signal: AbortSignal.timeout(Math.max(1, deadline - now())) }, response => {
            const chunks = []
            response.on('data', chunk => chunks.push(chunk)).on('end', () => {
              try { resolve(response.statusCode === 200 && JSON.parse(Buffer.concat(chunks)).instance === 'dev') } catch { resolve(false) }
            }).on('error', () => resolve(false))
          })
          req.on('error', () => resolve(false)).end()
        })
        if (ready) return true
      }
    } catch { /* Wait for the current dev instance. */ }
    if (now() >= deadline) break
    await sleep(Math.min(100, deadline - now()))
  } while (true)
  return false
}

// The candidate's package path is fixed in its separate unit, and it is never enabled at boot.
export async function startDev(deps = {}) {
  const env = deps.env ?? process.env, root = deps.root ?? process.cwd(), home = deps.home ?? homedir()
  const settings = await settingsFor(deps)
  validateHostPorts(settings)
  const call = deps.call ?? ((cmd, args) => run(cmd, args, { env, timeout: 10000 }))
  const PATH = deps.PATH ?? await servicePath({ uid: deps.uid ?? process.getuid?.(), home }, { call })
  const executable = deps.executable ?? fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  await writeHostUnit({ name: unit, root, home, env, PATH, executable, instance: 'dev', fs: deps.fs })
  for (const args of [['--user', 'daemon-reload'], ['--user', 'start', unit]]) {
    const result = await call('systemctl', args)
    if (result.code !== 0) throw new Error(`systemctl ${args.join(' ')} failed: ${result.stderr}`)
  }
  if (!await (deps.waitForDev ?? waitForDev)({ env, port: Number(settings['host-dev-port'] ?? SETTINGS['host-dev-port'].default), now: deps.now, sleep: deps.sleep, readFile: deps.readFile, request: deps.request })) {
    await unserveDev({ ...deps, settings }, call)
    await call('systemctl', ['--user', 'stop', unit])
    throw new Error('The dev control plane did not become ready; check systemctl --user status gusta-hyper-dev.service.')
  }
  return { address: devAddress(settings) }
}

// The private HTTPS mapping outlives its server, and would then open whatever takes the port next (WEB-5).
async function unserveDev(deps, call) {
  try {
    const settings = await settingsFor(deps)
    const port = Number(settings['host-dev-port'] ?? SETTINGS['host-dev-port'].default)
    const sudo = (deps.uid ?? process.getuid?.()) !== 0
    const result = await call(...networkCommand(['serve', `--https=${port}`, 'off'], { sudo, seconds: 8 }))
    if (result.code !== 0 && !result.missing) throw new Error(result.stderr)
  } catch {
    process.emitWarning('The private HTTPS mapping of the dev port may remain: check tailscale serve status.')
  }
}

export async function stopDev(deps = {}) {
  const env = deps.env ?? process.env
  const call = deps.call ?? ((cmd, args) => run(cmd, args, { env, timeout: 10000 }))
  await unserveDev(deps, call)
  const result = await call('systemctl', ['--user', 'stop', unit])
  // 5: the unit was never loaded, as after a start that was cut short. There is nothing to stop.
  if (result.code !== 0 && result.code !== 5) throw new Error(`Could not stop dev: ${result.stderr}`)
}
