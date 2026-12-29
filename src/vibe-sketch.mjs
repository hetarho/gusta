import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdir, readFile, readdir, rm, appendFile, open, stat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectWorkspace, git } from './workspace.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { atomicJSON, processAlive, readJSON, controlTransaction } from './loop-control.mjs'
import { mainRoot, previewFields, withdraw } from './publish-preview-sources.mjs'
import { SkillPackageError } from './errors.mjs'
import { sketchSave, restoreWireframes, unsavedNotice } from './vibe-sketch-save.mjs'

// Sketches: a planning skill (gusta-sketch) writes one self-contained HTML page under the checkout's
// .tmp/sketch/<slug>/ and this host serves it on one loopback port, so no session hand-rolls a server.
// Records live in the clone's runtime; every server leaves by itself after its TTL. What a sketch has
// settled so far goes to the planning branch with `save` (src/vibe-sketch-save.mjs).
const fail = (message, details) => { throw new SkillPackageError(message, details) }
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const TTL_MS = 8 * 60 * 60 * 1000
const MAX_TIMER_MS = 2 ** 31 - 1 // a longer setTimeout fires at once
const HEADER = 'x-gusta-sketch' // the serving pid: reuse checks the port still answers as the recorded server
const SERVE = fileURLToPath(new URL('../bin/gusta-sketch-serve.mjs', import.meta.url))
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const typeOf = (file) => TYPES[path.extname(file).toLowerCase()]
export const sketchUrl = (port) => `http://127.0.0.1:${port}/`

// Static files under dir only: `/` (and any `…/`) is index.html, a directory is never listed, an
// extension outside TYPES is 404, and a path that resolves outside dir (`..`, encoded or through a
// symlink) is refused. Only loopback Host names are served, so a rebound DNS name cannot read it.
export function sketchHandler(dir) {
  let base = null
  return async (request, response) => {
    const send = (status, headers, body) => {
      response.writeHead(status, { 'cache-control': 'no-store', [HEADER]: String(process.pid), ...headers })
      response.end(request.method === 'HEAD' ? undefined : body)
    }
    const text = (status, message) => send(status, { 'content-type': 'text/plain; charset=utf-8' }, `${message}\n`)
    try {
      const port = request.socket.localPort
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(String(request.headers.host ?? '').toLowerCase())) return text(403, 'unexpected host')
      if (!['GET', 'HEAD'].includes(request.method)) return send(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }, 'GET only\n')
      let route
      try { route = decodeURIComponent(new URL(request.url, 'http://sketch').pathname) } catch { return text(400, 'bad path') }
      if (route.includes('\0')) return text(400, 'bad path')
      if (route.endsWith('/')) route += 'index.html'
      base ??= await realpath(path.resolve(dir))
      const inside = (file) => file.startsWith(`${base}${path.sep}`)
      const file = path.resolve(base, `.${route}`), type = typeOf(file)
      if (!type || !inside(file)) return text(404, 'not found')
      const real = await realpath(file).catch(() => null)
      if (!real || !inside(real) || !(await stat(real)).isFile()) return text(404, 'not found')
      const body = await readFile(real)
      send(200, { 'content-type': type, 'content-length': body.length }, body)
    } catch (error) { text(500, error.message) }
  }
}

// The files under dir of a type the server does not answer, by relative path. A link counts only when it leads to a file inside
// dir; GUSTA's own `.synced` is no part of the sketch.
async function unansweredFiles(dir) {
  const base = await realpath(dir), found = []
  const walk = async (prefix) => {
    for (const entry of await readdir(path.join(base, prefix), { withFileTypes: true }).catch(() => [])) {
      const name = path.join(prefix, entry.name)
      if (entry.isDirectory()) { await walk(name); continue }
      if (typeOf(name) || name === '.synced') continue
      const real = entry.isSymbolicLink() ? await realpath(path.join(base, name)).catch(() => null) : path.join(base, name)
      if (real?.startsWith(`${base}${path.sep}`) && (await stat(real).catch(() => null))?.isFile()) found.push(name.split(path.sep).join('/'))
    }
  }
  await walk('')
  return found.sort()
}

// Detached entry (bin/gusta-sketch-serve.mjs): binds 127.0.0.1 only (port 0: any free one), tells the CLI
// its port through the ready file and exits by itself after ttlMs, so a forgotten sketch never lingers.
export async function sketchServeMain([dir, port = '0', readyFile, ttlMs = String(TTL_MS)], { exit = (code) => process.exit(code) } = {}) {
  if (!dir) throw new Error('usage: gusta-sketch-serve <dir> <port> <readyFile> <ttlMs>')
  const server = http.createServer(sketchHandler(dir))
  await new Promise((resolve, reject) => server.once('error', reject).listen(Number(port), '127.0.0.1', () => { server.off('error', reject); resolve() }))
  const bound = server.address().port
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections() }
  const timer = setTimeout(() => { close(); exit(0) }, Math.min(Math.max(Number(ttlMs) || TTL_MS, 1), MAX_TIMER_MS))
  if (readyFile) await atomicJSON(readyFile, { pid: process.pid, port: bound })
  return { port: bound, close }
}

// True when the port still answers as the recorded server: a reused pid or a stranger on the port does not.
async function answersAs(url, pid) {
  try {
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(2000) })
    return response.headers.get(HEADER) === String(pid)
  } catch { return false }
}

// One detached server, its output in a log beside the record; ready once it names its own pid and port.
async function startServer({ records, slug, dir, port, ttlMs, readyMs }) {
  const ready = path.join(records, `${slug}.ready.json`), log = path.join(records, `${slug}.log`)
  await mkdir(records, { recursive: true })
  await rm(ready, { force: true })
  const file = await open(log, 'w', 0o600)
  let child
  try {
    child = spawn(process.execPath, [SERVE, dir, String(port), ready, String(ttlMs)], { detached: process.platform !== 'win32', stdio: ['ignore', file.fd, file.fd] })
    child.once('error', () => {})
    child.unref()
  } finally { await file.close() }
  for (const until = Date.now() + readyMs; Date.now() < until && processAlive(child.pid); await sleep(50)) {
    const answer = await readJSON(ready).catch(() => null)
    if (answer?.pid === child.pid) { await rm(ready, { force: true }); return { pid: child.pid, port: answer.port } }
  }
  if (processAlive(child.pid)) try { process.kill(child.pid, 'SIGTERM') } catch {}
  await rm(ready, { force: true })
  const tail = (await readFile(log, 'utf8').catch(() => '')).trimEnd().split('\n').slice(-8)
  fail(`스케치 서버가 ${readyMs}ms 안에 준비되지 않았습니다(포트 ${port || '자동'}). 로그를 확인하세요.`, [log, ...tail])
}

// SIGTERM to a live pid only, SIGKILL if it is still there after 2 s. True when something was running.
async function halt(pid, { alive, kill }) {
  if (!alive(pid)) return false
  try { kill(pid, 'SIGTERM') } catch {}
  for (const until = Date.now() + 2000; Date.now() < until && alive(pid); await sleep(50));
  if (alive(pid)) try { kill(pid, 'SIGKILL') } catch {}
  return true
}

const DEFAULTS = { inspect: inspectWorkspace, git, alive: processAlive, probe: answersAs, start: startServer, kill: (pid, signal) => process.kill(pid, signal), readyMs: 10000, now: () => new Date().toISOString() }

async function context(options, deps) {
  const workspace = await deps.inspect(options)
  if (!workspace.git) fail('Git checkout 안에서 실행하세요.', workspace.warnings ?? [])
  return { root: workspace.git.root, main: mainRoot(workspace), records: path.join(runtimeRoot(workspace), 'sketch') }
}
const recordFile = (ctx, slug) => path.join(ctx.records, `${slug}.json`)
const slugsIn = (names) => names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).filter((slug) => SLUG.test(slug)).sort()
const recorded = async (ctx) => slugsIn(await readdir(ctx.records).catch(() => []))
// One serve/stop decision per slug at a time, so two calls never start two servers for it.
const locked = (ctx, slug, run) => controlTransaction(`${recordFile(ctx, slug)}.lock`, run)
function slugOf(slug, usage) {
  if (!SLUG.test(slug ?? '')) fail(`스케치 이름(slug)은 소문자·숫자·하이픈 40자 이내입니다: ${usage}`)
  return slug
}
function integer(value, flag, min, max, fallback) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (String(value).trim() === '' || !Number.isInteger(number) || number < min || number > max) fail(`--${flag}는 ${min}~${max} 정수입니다: ${value}`)
  return number
}

// .tmp/ stays out of git status without touching a tracked file: when it is not ignored yet, one line goes
// to info/exclude. A linked worktree reads the clone's shared exclude file, so its path comes from --git-path.
async function ensureIgnored(root, run) {
  if (await run(root, ['check-ignore', '-q', '.tmp/'], [1]) !== null) return
  const exclude = path.resolve(root, (await run(root, ['rev-parse', '--git-path', 'info/exclude'])).replace(/\r?\n$/, ''))
  await mkdir(path.dirname(exclude), { recursive: true })
  const text = await readFile(exclude, 'utf8').catch(() => '')
  await appendFile(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}/.tmp/\n`)
}

const served = (record, reused, received) => ({ schemaVersion: 1, ok: true, slug: record.slug, dir: record.dir, url: sketchUrl(record.port), port: record.port, pid: record.pid, reused,
  ...(received.restored.length || received.removed.length ? { restored: received.restored, removed: received.removed } : {}), ...(received.conflicts.length ? { conflicts: received.conflicts } : {}) })

// The description of a sketch's options, `options.json` beside its wireframes: a list of
// { name, title, approach, strengths, weaknesses, recommended }. `name` is the wireframe's file name without `.html` and
// the only field every entry has. `strengths` and `weaknesses` are lists of lines. At most one entry is recommended.
export const SKETCH_OPTIONS = { file: 'options.json', maxOptions: 12, maxLines: 8, maxChars: 300 }
const OPTION_NAME = /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,144}$/
const OPTION_FIELDS = ['name', 'title', 'approach', 'strengths', 'weaknesses', 'recommended']

// Pure: what is wrong in a parsed description, one line each. Empty when it is the form.
export function sketchOptionErrors(value) {
  const { maxOptions, maxLines, maxChars } = SKETCH_OPTIONS
  if (!Array.isArray(value)) return ['it is not a list of options']
  const errors = [], names = new Set()
  const line = (text) => typeof text === 'string' && text.trim() !== '' && text.length <= maxChars
  if (value.length > maxOptions) errors.push(`it has more than ${maxOptions} options`)
  value.forEach((option, index) => {
    const at = `option ${index + 1}`
    if (!option || typeof option !== 'object' || Array.isArray(option)) return errors.push(`${at} is not an object`)
    const { name, title, approach, strengths, weaknesses, recommended } = option
    for (const key of Object.keys(option)) if (!OPTION_FIELDS.includes(key)) errors.push(`${at} has an unknown field: ${key.slice(0, 40)}`)
    if (typeof name !== 'string' || !OPTION_NAME.test(name) || name.endsWith('.html') || name.split('/').some((part) => !part || part.startsWith('.'))) errors.push(`${at}: name is the wireframe's file name without .html`)
    else if (names.has(name)) errors.push(`${at}: name ${name} is used twice`)
    else names.add(name)
    for (const [key, text] of Object.entries({ title, approach })) if (text !== undefined && !line(text)) errors.push(`${at}: ${key} is one line of text, at most ${maxChars} characters`)
    for (const [key, lines] of Object.entries({ strengths, weaknesses })) {
      if (lines !== undefined && !(Array.isArray(lines) && lines.length <= maxLines && lines.every(line))) errors.push(`${at}: ${key} is a list of at most ${maxLines} lines of text, each at most ${maxChars} characters`)
    }
    if (recommended !== undefined && typeof recommended !== 'boolean') errors.push(`${at}: recommended is true or false`)
  })
  if (value.filter((option) => option?.recommended === true).length > 1) errors.push('more than one option is recommended')
  return errors
}

// The description in `dir`, or null without the file. A file that is not the form is refused with what is wrong.
export async function readSketchOptions(dir) {
  const file = path.join(dir, SKETCH_OPTIONS.file)
  const text = await readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error })
  if (text === null) return null
  let value
  try { value = JSON.parse(text) } catch { fail(`스케치 설명 파일이 JSON이 아닙니다: ${file}`) }
  const errors = sketchOptionErrors(value)
  if (errors.length) fail(`스케치 설명 파일이 형식에 맞지 않습니다: ${file}`, errors)
  return value.map((option) => Object.fromEntries(OPTION_FIELDS.filter((key) => option[key] !== undefined).map((key) => [key, option[key]])))
}

// Where a checkout draws the wireframes of a sketch.
export const sketchDir = (root, slug) => path.join(root, '.tmp', 'sketch', slug)

export async function sketchServe(options = {}, injected = {}) {
  const deps = { ...DEFAULTS, ...injected }
  const slug = slugOf(options.slug, 'vibe sketch serve <slug>')
  const port = integer(options.port, 'port', 0, 65535, 0), ttlMs = integer(options.ttlMs, 'ttl-ms', 1000, MAX_TIMER_MS, TTL_MS)
  const ctx = await context(options, deps)
  const dir = sketchDir(ctx.root, slug)
  await readSketchOptions(dir)
  await mkdir(dir, { recursive: true })
  await ensureIgnored(ctx.root, deps.git)
  // Wireframes another device saved (they came with the planning branch) are drawn on from here.
  const received = await restoreWireframes(ctx.root, slug)
  // Notices, never refusals (ARCH-40): `unsaved` is the line for a sketch the room does not show, `unanswered` the files answered 404.
  const unsaved = await unsavedNotice(ctx.root, slug), unanswered = await unansweredFiles(dir)
  const file = recordFile(ctx, slug)
  const result = await locked(ctx, slug, async () => {
    const current = await readJSON(file).catch(() => null)
    if (current && deps.alive(current.pid) && await deps.probe(sketchUrl(current.port), current.pid)) {
      // The runtime is shared by the clone's worktrees: another checkout's sketch of this name stays theirs.
      if (current.dir !== dir) fail(`다른 checkout이 스케치 ${slug}를 서빙 중입니다. 다른 이름을 쓰거나 vibe sketch stop ${slug} 후 다시 시작하세요.`, [current.dir])
      if (!port || port === current.port) return served(current, true, received)
      await halt(current.pid, deps) // another port was asked for: this server makes way
    }
    const { pid, port: bound } = await deps.start({ records: ctx.records, slug, dir, port, ttlMs, readyMs: deps.readyMs })
    const record = { schemaVersion: 1, slug, dir, port: bound, pid, startedAt: deps.now() }
    await atomicJSON(file, record)
    return served(record, false, received)
  })
  // With the always-on server running, the sketch has a preview address too.
  return { ...result, ...(unsaved ? { unsaved } : {}), ...(unanswered.length ? { unanswered } : {}), ...await previewFields({ root: ctx.main, kind: 'sketch', name: slug, port: result.port, stop: { pid: result.pid } }, { env: options.env }) }
}

// Stops the recorded server of a sketch and removes its record and log. False when none is recorded.
const forget = (ctx, slug, deps) => locked(ctx, slug, async () => {
  const file = recordFile(ctx, slug)
  const record = await readJSON(file).catch(() => ({})) // unreadable: nothing to signal, the record still goes
  if (!record) return false
  await halt(record.pid, deps)
  await rm(file, { force: true })
  await rm(path.join(ctx.records, `${slug}.log`), { force: true })
  return true
})

// For the always-on server, which closed the sketch's preview itself: the same as a stop, without telling it.
export async function sketchForget(options = {}, injected = {}) {
  const deps = { ...DEFAULTS, ...injected }
  return forget(await context(options, deps), slugOf(options.slug, 'sketch'), deps)
}

export async function sketchStop(options = {}, injected = {}) {
  const deps = { ...DEFAULTS, ...injected }
  if (Boolean(options.all) === Boolean(options.slug)) fail('vibe sketch stop <slug> 또는 vibe sketch stop --all')
  const ctx = await context(options, deps)
  const slugs = options.all ? await recorded(ctx) : [slugOf(options.slug, 'vibe sketch stop <slug>')]
  const stopped = []
  for (const slug of slugs) {
    if (await forget(ctx, slug, deps)) stopped.push(slug)
    await withdraw({ root: ctx.main, kind: 'sketch', name: slug }, { env: options.env })
  }
  return { schemaVersion: 1, ok: true, stopped }
}

export async function sketchStatus(options = {}, injected = {}) {
  const deps = { ...DEFAULTS, ...injected }
  const ctx = await context(options, deps)
  const sketches = []
  for (const slug of await recorded(ctx)) {
    if (options.slug && slug !== options.slug) continue
    const record = await readJSON(recordFile(ctx, slug)).catch(() => null)
    if (record) sketches.push({ slug, dir: record.dir, url: sketchUrl(record.port), port: record.port, pid: record.pid, startedAt: record.startedAt, alive: deps.alive(record.pid) })
  }
  return { schemaVersion: 1, ok: true, sketches }
}

// The live recorded servers of the clone, whichever worktree each serves from (ARCH-33): [{ slug, dir }], `dir` a real path.
// What cannot be read has `dir: null`, a records folder also `slug: null`: it can be an open sketch of any worktree.
// A record whose folder is gone is left out, as is one whose process id another program has now.
export async function sketchesServed(options = {}, injected = {}) {
  const deps = { ...DEFAULTS, ...injected }
  const ctx = await context(options, deps)
  let names
  try { names = await readdir(ctx.records) }
  catch (error) { return error.code === 'ENOENT' ? [] : [{ slug: null, dir: null }] }
  const found = await Promise.all(slugsIn(names).map(async (slug) => {
    let record
    try { record = await readJSON(recordFile(ctx, slug)) } catch { return { slug, dir: null } }
    if (!record) return null // stopped meanwhile
    if (typeof record.dir !== 'string') return { slug, dir: null }
    let dir
    try { dir = await realpath(record.dir) } catch (error) { return error.code === 'ENOENT' ? null : { slug, dir: null } }
    return deps.alive(record.pid) && await deps.probe(sketchUrl(record.port), record.pid) ? { slug, dir } : null
  }))
  return found.filter(Boolean)
}

// Those of `served` that keep the worktree `folder`: served from inside it, or not readable.
export async function servedFrom(served, folder) {
  const real = await realpath(folder).catch(() => path.resolve(folder))
  return served.filter(({ dir }) => dir === null || dir === real || dir.startsWith(real + path.sep))
}

// A description that is not the form is refused before anything is saved. A save that settles the sketch takes its
// served wireframes down (`stopped`: whether a server was running).
async function sketchSaveChecked(options = {}, injected = {}) {
  const deps = { ...DEFAULTS, ...injected }
  if (SLUG.test(options.slug ?? '')) await readSketchOptions(sketchDir((await context(options, deps)).root, options.slug))
  const result = await (deps.save ?? sketchSave)(options)
  if (!result.settled) return result
  const { stopped } = await sketchStop({ targetRoot: options.targetRoot, slug: options.slug, env: options.env }, injected)
  return { ...result, stopped: stopped.length > 0 }
}

export const SKETCH_STEPS = { serve: sketchServe, save: sketchSaveChecked, stop: sketchStop, status: sketchStatus }

// The line a person reads without --json.
export function renderSketch(step, result) {
  if (step === 'serve') return `스케치 ${result.slug}: ${result.url}${result.reused ? ' (실행 중인 서버 재사용)' : ''}\n  ${path.join(result.dir, 'index.html')}을 고치고 새로고침하면 바로 보입니다.\n`
    + (result.preview ? `  미리보기 주소: ${result.preview}\n` : result.previewError ? `  미리보기 주소를 열지 못했습니다: ${result.previewError}\n` : '')
    + (result.restored ? `  spec/ideation/${result.slug}/에 저장된 와이어프레임을 받았습니다: ${[...result.restored, ...result.removed.map((file) => `-${file}`)].join(', ')}\n` : '')
    + (result.conflicts ? `  여기서 고친 초안은 그대로 뒀습니다(저장된 것과 다름): ${result.conflicts.join(', ')}\n` : '')
    + (result.unsaved ? `  ${result.unsaved}\n` : '')
    + (result.unanswered ? `  이 서버가 답하지 않는 형식이라 화면에서 404가 됩니다. png·jpg·gif·webp·avif·svg 등으로 바꾸세요: ${result.unanswered.join(', ')}\n` : '')
  const settled = result.settled?.kept ? `스케치 ${result.slug}: 다른 기기에서 고른 최신 선택이 유지됐습니다(${result.settled.selected.join(', ')}) — 여기서 버린 것은 선택으로 기록하지 않았습니다.\n`
    : result.settled?.recorded ? `스케치 ${result.slug}: ${result.settled.selected.length ? `고른 와이어프레임을 선택으로 기록했습니다(${result.settled.selected.join(', ')})` : '버린 것으로 기록했습니다'}${result.settled.shared ? '' : ' — 이 기기에만'}.\n` : ''
  if (step === 'save') return settled + (result.remote ? `스케치 ${result.slug} 저장: ${result.remote}${result.backup ? '(기획 사본)' : ''}에 올렸습니다${result.commit ? ` (${result.commit.slice(0, 12)})` : ''}.\n`
    : ['plan-disabled', 'no-remote', 'plan-branch-not-on-remote'].includes(result.reason) ? `스케치 ${result.slug} 저장: 이 기기에만 저장했습니다(${result.reason}).\n`
      : `스케치 ${result.slug} 저장: 원격에 올리지 못했습니다(${result.plan.error ?? result.reason}) — 다른 기기에서 이어 갈 수 없다고 보고하세요.\n${(result.plan.details ?? []).map((line) => `  ${line}\n`).join('')}${result.plan.nextAction ? `  ${result.plan.nextAction}\n` : ''}`)
    + (result.noWireframe ? `  ${result.noWireframe}\n` : '')
    + (result.formatErrors ? `  문서에 형식 오류가 있습니다. 고친 뒤 다시 저장하세요: ${result.formatErrors.join(' / ')}\n` : '')
  if (step === 'stop') return result.stopped.length ? `정지: ${result.stopped.join(', ')}\n` : '정지할 스케치 서버가 없습니다.\n'
  if (!result.sketches.length) return '기록된 스케치 서버가 없습니다.\n'
  return result.sketches.map((entry) => `${entry.slug}  ${entry.url}  ${entry.alive ? '실행 중' : '멈춤'}  ${entry.dir}`).join('\n') + '\n'
}
