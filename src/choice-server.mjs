import http from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { choices, sketchAsset } from './choices.mjs'
import { atomicJSON, readJSON, controlTransaction } from './loop-control.mjs'
import { SkillPackageError } from './errors.mjs'

const ttl = 30 * 60 * 1000
const record = ctx => path.join(ctx.runtime, 'choices', 'gallery-' + createHash('sha256').update(ctx.root).digest('hex').slice(0, 16) + '.json')
const base = ({ port, key }) => `http://127.0.0.1:${port}/${key}/`
const staticFiles = new Map([['', ['index.html', 'text/html']], ['gallery.js', ['gallery.js', 'text/javascript']], ['gallery.css', ['gallery.css', 'text/css']]])
const types = { html: 'text/html', css: 'text/css', svg: 'image/svg+xml' }

// No filesystem route, shell action, verification or deployment is exposed.
// Forwarding can change the browser's port. Check the browser's own origin.
export async function serveGallery({ root, file, language = 'en', id, idleMs = ttl, request = choices }) {
  const key = randomBytes(24).toString('hex'), prefix = '/' + key + '/'
  let timer, closing
  const server = http.createServer(async (req, res) => {
    const send = (status, text, type = 'text/plain', policy = '') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': policy && type !== 'text/html' ? 'cross-origin' : 'same-origin',
        'Content-Security-Policy': policy || "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      })
      res.end(text)
    }
    const json = (status, value) => send(status, JSON.stringify(value), 'application/json')
    try {
      const host = req.headers.host ?? ''
      if (!/^(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(host) || !req.url.startsWith(prefix)) return send(404, 'Not found')
      const route = req.url.slice(prefix.length).split('?')[0]
      const origin = req.headers.origin
      if (req.method === 'POST') {
        if (origin !== 'http://' + host || req.headers['x-gusta'] !== 'choices' || req.headers['content-type'] !== 'application/json') return send(403, 'Forbidden')
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 16000) return send(413, 'Too large')
        }
        let message
        try { message = JSON.parse(body) } catch { return send(400, 'Invalid JSON') }
        if (route === 'stop') {
          res.once('finish', () => { void close() })
          return json(200, { closed: true })
        }
        if (route === 'focus') {
          language = message.language === 'ko' ? 'ko' : 'en'
          id = typeof message.id === 'string' ? message.id : undefined
          touch()
          return json(200, { pid: process.pid })
        }
        if (route !== 'choices' || !['select', 'clear', 'dismiss'].includes(message?.action)) return send(400, 'Invalid action')
        touch()
        const result = await request({ targetRoot: root, language, action: message.action, id: message.id,
          revision: message.revision, selected: message.selected, why: message.why })
        if (!result.groups.length) res.once('finish', () => { void close() })
        return json(200, result)
      }
      if (req.method !== 'GET') return send(405, 'GET or POST only')
      if (staticFiles.has(route)) {
        const [name, type] = staticFiles.get(route)
        touch()
        return send(200, await readFile(new URL('./choice-gallery/' + name, import.meta.url)), type)
      }
      if (route === 'choices') {
        touch()
        return json(200, { ...await request({ targetRoot: root, language }), language, focus: id })
      }
      const asset = route.match(/^view\/([a-z0-9-]{1,40})\/([a-f0-9]{64})\/([a-zA-Z0-9_./-]{1,150}\.(html|css|svg))$/)
      if (asset) {
        const content = await sketchAsset(root, 'sketch:' + asset[1], asset[2], asset[3])
        if (content !== null) {
          // Even when opened outside the iframe, sketches get no JS, forms,
          // parent access or network resources beyond the local preview.
          return send(200, content, types[asset[4]], "sandbox; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
        }
      }
      send(404, 'Not found')
    } catch (error) {
      json(409, { error: error instanceof SkillPackageError ? error.message : 'Unable to load choices. Please refresh.' })
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = { key, port: server.address().port, pid: process.pid }
  function close() {
    return closing ??= (async () => {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      if (file && (await readJSON(file).catch(() => null))?.key === key) await rm(file, { force: true })
    })()
  }
  function touch() {
    clearTimeout(timer)
    timer = setTimeout(() => { void close() }, idleMs)
  }
  touch()
  return { ...address, url: base(address), close }
}

async function contact(file, action, message = {}) {
  const live = await readJSON(file).catch(() => null)
  if (!Number.isInteger(live?.port) || live.port < 1 || live.port > 65535 || !/^[a-f0-9]{48}$/.test(live.key)) return null
  const url = base(live)
  try {
    const response = await fetch(url + action, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1500),
      headers: { origin: new URL(url).origin, 'x-gusta': 'choices', 'content-type': 'application/json' }, body: JSON.stringify(message) })
    const reply = await response.json()
    return response.ok && (reply.pid === live.pid || reply.closed) ? url : null
  } catch { return null }
}

export async function stopGallery(ctx) {
  const file = record(ctx)
  return controlTransaction(file, async () => {
    const stopped = Boolean(await contact(file, 'stop'))
    await rm(file, { force: true })
    return { stopped }
  })
}

export async function openGallery(ctx, options) {
  const file = record(ctx)
  return controlTransaction(file, async () => {
    const url = await contact(file, 'focus', options)
    if (url) return { url }
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/gusta-choices.mjs', import.meta.url))],
      { cwd: ctx.root, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: process.platform !== 'win32' })
    try {
      const live = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 8000)
        child.once('message', value => { clearTimeout(timer); resolve(value) })
        child.once('exit', () => { clearTimeout(timer); reject(new Error('closed')) })
        child.once('error', error => { clearTimeout(timer); reject(error) })
        child.send({ ...options, file })
      })
      await atomicJSON(file, live)
      child.disconnect()
      child.unref()
      return { url: base(live) }
    } catch {
      child.kill()
      throw new SkillPackageError(ctx.t('Could not start the gallery.', '미리보기를 시작하지 못했습니다.'))
    }
  })
}
