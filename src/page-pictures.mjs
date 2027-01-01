// Pictures of the pages of a product that runs on this machine, taken with a browser installed here (ARCH-59).
// The browser is started with its own headless command line and reaches one origin only, through a proxy of this module.
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

/** The names under which a browser is looked for on PATH, best first. The one list of them. */
export const BROWSER_NAMES = Object.freeze(['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'])

const SIZES = Object.freeze([[390, 844], [1280, 720]])
export const MAX_PICTURE_PATHS = 12
// The time a call may take grows with its pictures. pageMs: the longest the answer or one picture of a page may take, so
// that a page that does not answer costs its own address alone.
export const PICTURE_TIME = Object.freeze({ leastMs: 60_000, eachMs: 3_750, pageMs: 20_000 })
export const pictureLimitMs = (addresses) => Math.max(PICTURE_TIME.leastMs, addresses * SIZES.length * PICTURE_TIME.eachMs)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

class Failure extends Error {
  constructor(reason) { super(reason); this.reason = reason }
}

const head = async (file, length) => {
  const handle = await open(file, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally { await handle.close() }
}

// A snap launcher cannot write into a profile of ours and keeps running outside the process group.
const isSnap = async (file) => {
  const target = await realpath(file)
  if (file.startsWith('/snap/') || target.startsWith('/snap/') || path.basename(target) === 'snap') return true
  const start = (await head(target, 4096)).toString('latin1')
  return start.startsWith('#!') && start.includes('/snap/bin/')
}

// macOS puts no browser on PATH. Chrome in both places, then Chromium.
const macBrowsers = (env, system) => ['Google Chrome', 'Chromium'].flatMap((name) =>
  [system, path.join(env.HOME || os.homedir(), 'Applications')].map((folder) => path.join(folder, `${name}.app`, 'Contents', 'MacOS', name)))

export async function findBrowser(env = process.env, { platform = process.platform, applications = '/Applications' } = {}) {
  // A relative entry of PATH would name a file of whatever folder the caller stands in.
  const folders = String(env.PATH ?? '').split(path.delimiter).filter((folder) => path.isAbsolute(folder))
  const files = BROWSER_NAMES.flatMap((name) => folders.map((folder) => path.join(folder, name)))
  if (platform === 'darwin') files.push(...macBrowsers(env, applications).filter((file) => path.isAbsolute(file)))
  for (const file of files) {
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile() && !await isSnap(file)) return file
    } catch { /* Not here. */ }
  }
  return null
}

const originOf = (origin) => {
  const match = /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):(\d{1,5})\/?$/.exec(typeof origin === 'string' ? origin : '')
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535) throw new Failure('failed')
  return new URL(origin)
}
export const isPath = (value) => typeof value === 'string' && /^\/(?!\/)[\x21-\x7e]*$/.test(value)
export const arePaths = (paths) => Array.isArray(paths) && paths.length > 0 && paths.length <= MAX_PICTURE_PATHS && paths.every(isPath)

const hostOf = (url) => url.hostname.replace(/^\[|\]$/g, '')
const portOf = (url) => Number(url.port || 80)

// The first answer of a page, so that a silent or broken product is told before a browser starts.
const ask = (url, ms) => new Promise((resolve, reject) => {
  if (ms <= 0) return reject(new Failure('no-answer'))
  const request = http.get({ host: hostOf(url), port: portOf(url), path: url.pathname + url.search, agent: false, headers: { host: url.host, accept: 'text/html' } })
  const timer = setTimeout(() => request.destroy(new Error('time')), ms)
  request.on('response', (response) => { clearTimeout(timer); resolve(response.statusCode); response.destroy(); request.destroy() })
  request.on('error', () => { clearTimeout(timer); reject(new Failure('no-answer')) })
})

// The browser's only way out. It passes what is meant for the one origin and refuses the rest, other ports included.
async function startProxy(allowed) {
  // `state.seen` is replaced for each picture. A request keeps the one of its start, so a late one cannot spoil the next.
  const sockets = new Set(), state = { seen: { reason: null } }
  const server = http.createServer((request, response) => {
    const { seen } = state
    let url = null
    try { url = new URL(request.url) } catch { /* Not a request to a proxy. */ }
    if (url?.protocol !== 'http:' || url.host !== allowed.host) { response.writeHead(403).end(); return }
    const document = request.headers['sec-fetch-dest'] === 'document'
    const { 'proxy-connection': _, ...headers } = request.headers
    const upstream = http.request({ host: hostOf(allowed), port: portOf(allowed), method: request.method, path: url.pathname + url.search, headers: { ...headers, host: allowed.host }, agent: false })
    upstream.on('response', (answer) => {
      if (document && answer.statusCode >= 400) seen.reason = 'failed'
      response.writeHead(answer.statusCode, answer.headers)
      answer.pipe(response)
      answer.on('error', () => response.destroy())
    })
    upstream.on('error', () => {
      if (document) seen.reason ??= 'no-answer'
      if (response.headersSent) response.destroy()
      else response.writeHead(502).end()
    })
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
  })
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  // A WebSocket of the page comes as a tunnel.
  server.on('connect', (request, client, first) => {
    client.on('error', () => {})
    if (request.url !== `${allowed.hostname}:${portOf(allowed)}`) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    const upstream = net.connect({ host: hostOf(allowed), port: portOf(allowed) }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(first)
      client.pipe(upstream).pipe(client)
    })
    sockets.add(upstream)
    upstream.on('error', () => client.destroy())
    upstream.on('close', () => sockets.delete(upstream))
    client.on('close', () => upstream.destroy())
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return {
    url: `http://127.0.0.1:${server.address().port}`, state,
    close: () => new Promise((resolve) => { server.close(() => resolve()); for (const socket of sockets) socket.destroy() }),
  }
}

// What left the process group, as a crash handler does, still names the profile folder on its command line.
async function killByFolder(folder) {
  for (let round = 0; round < 5; round++) {
    let found = 0
    for (const entry of await readdir('/proc').catch(() => [])) {
      if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue
      try {
        if (!(await readFile(`/proc/${entry}/cmdline`, 'utf8')).includes(folder)) continue
        process.kill(Number(entry), 'SIGKILL')
        found++
      } catch { /* It has ended. */ }
    }
    if (!found) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

// One run of the browser. Whatever way it ends, its process group and what names its profile are killed.
async function runBrowser(executable, args, { env, folder, ms }) {
  if (ms <= 0) throw new Failure('no-answer')
  const grouped = process.platform !== 'win32'
  const child = spawn(executable, args, { env, detached: grouped, stdio: 'ignore', windowsHide: true })
  let timer
  const ended = new Promise((resolve) => { child.once('exit', (code) => resolve(code ?? 1)); child.once('error', () => resolve(1)) })
  try {
    const code = await Promise.race([ended, new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms) })])
    if (code === null) throw new Failure('no-answer')
    if (code !== 0) throw new Failure('failed')
  } finally {
    clearTimeout(timer)
    if (child.pid) {
      try { grouped ? process.kill(-child.pid, 'SIGKILL') : child.kill('SIGKILL') } catch { /* The group has ended. */ }
      await ended
      for (let round = 0; grouped && round < 50; round++) {
        try { process.kill(-child.pid, 0) } catch { break }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    await killByFolder(folder)
  }
}

const browserArguments = ({ profile, proxy, file, width, height, url }) => [
  '--headless=new', `--screenshot=${file}`, `--window-size=${width},${height}`, `--user-data-dir=${profile}`,
  `--proxy-server=${proxy}`, '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ::1',
  // WebRTC would otherwise send UDP past the proxy.
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--disable-crash-reporter', '--hide-scrollbars', '--virtual-time-budget=5000', url,
]

const reasonOf = (error) => error instanceof Failure ? error.reason : 'failed'

/**
 * A PNG of each path in the two widths: `{ok: true, files: [{path, width, file}], missing: [path]}`. A path that answers
 * 400 or more, does not answer or cannot be pictured is `missing` and leaves no picture of either width. With no picture
 * at all: `{ok: false, reason, missing}` with 'no-answer' or 'failed'. A call that could not begin has no `missing`, and
 * its reason can be 'no-browser'. It does not throw.
 */
export async function takePictures({ origin, paths = ['/'], out } = {}, injected = {}) {
  const env = injected.env ?? process.env
  const written = []
  let proxy = null, root = null
  try {
    const target = originOf(origin)
    if (!arePaths(paths)) throw new Failure('failed')
    if (typeof out !== 'string' || !out) throw new Failure('failed')
    const limit = pictureLimitMs(paths.length)
    const deadline = Date.now() + Math.min(injected.timeoutMs ?? limit, limit)
    const pageMs = () => Math.min(injected.pageMs ?? PICTURE_TIME.pageMs, deadline - Date.now())
    const executable = await findBrowser(env, { platform: injected.platform, applications: injected.applications })
    if (!executable) throw new Failure('no-browser')
    const urls = paths.map((value) => new URL(`${target.origin}${value}`))
    // The place of a missing path in `paths`, with why.
    const lost = new Map()
    for (const [index, url] of urls.entries()) {
      try {
        if (await ask(url, pageMs()) >= 400) throw new Failure('failed')
      } catch (error) { lost.set(index, reasonOf(error)) }
    }
    const folder = path.resolve(out)
    if (lost.size < urls.length) {
      await mkdir(folder, { recursive: true })
      proxy = await startProxy(target)
      root = await mkdtemp(path.join(injected.tmpdir ?? os.tmpdir(), 'gusta-pictures-'))
    }
    const files = []
    for (const [index, url] of urls.entries()) {
      if (lost.has(index)) continue
      const taken = [], begun = written.length
      try {
        for (const [width, height] of SIZES) {
          const file = path.join(folder, `${index}-${width}.png`)
          const profile = path.join(root, `${index}-${width}`)
          // An older picture of this name must not count as this one.
          await rm(file, { force: true })
          written.push(file)
          const seen = proxy.state.seen = { reason: null }
          await runBrowser(executable, browserArguments({ profile, proxy: proxy.url, file, width, height, url: url.href }),
            { env: { ...env, XDG_CONFIG_HOME: path.join(profile, 'config'), XDG_CACHE_HOME: path.join(profile, 'cache') }, folder: profile, ms: pageMs() })
          if (seen.reason) throw new Failure(seen.reason)
          if (!(await head(file, PNG.length)).equals(PNG)) throw new Failure('failed')
          taken.push({ path: paths[index], width, file })
        }
        files.push(...taken)
      } catch (error) {
        lost.set(index, reasonOf(error))
        for (const file of written.slice(begun)) await rm(file, { force: true }).catch(() => {})
      }
    }
    const missing = paths.filter((_, index) => lost.has(index))
    if (!files.length) return { ok: false, reason: lost.values().next().value, missing }
    return { ok: true, files, missing }
  } catch (error) {
    for (const file of written) await rm(file, { force: true }).catch(() => {})
    return { ok: false, reason: reasonOf(error) }
  } finally {
    await proxy?.close()
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  }
}
