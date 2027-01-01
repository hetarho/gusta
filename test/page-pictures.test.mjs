import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { LOOK_SERVE } from '../src/omakase-serve.mjs'
import { BROWSER_NAMES, findBrowser, MAX_PICTURE_PATHS, pictureLimitMs, takePictures } from '../src/page-pictures.mjs'

const posix = { skip: process.platform === 'win32' }
const BIN = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

// Stands in for the browser: it notes its arguments, asks for the page through the proxy as a browser does,
// and writes a file that starts as a PNG does. No browser is started.
const STAND_IN = `#!${process.execPath}
const fs = require('node:fs'), http = require('node:http'), path = require('node:path'), { spawn } = require('node:child_process')
const args = process.argv.slice(2), valueOf = (name) => args.find((a) => a.startsWith(name + '='))?.slice(name.length + 1)
const log = process.env.LOG, url = args.at(-1), proxy = new URL(valueOf('--proxy-server'))
const through = (target, headers = {}) => new Promise((resolve) => {
  http.get({ host: proxy.hostname, port: proxy.port, path: target, headers: { host: new URL(target).host, ...headers }, agent: false },
    (response) => {
      response.resume()
      // A browser follows a redirect with the same kind of request.
      const next = response.headers.location
      next ? resolve(through(new URL(next, target).href, headers)) : resolve(response.statusCode)
    }).on('error', () => resolve('error'))
})
const tunnel = (authority) => new Promise((resolve) => {
  const request = http.request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: authority })
  request.on('connect', (response, socket) => { socket.destroy(); resolve(response.statusCode) }).on('error', () => resolve('error')).end()
})
;(async () => {
  fs.mkdirSync(valueOf('--user-data-dir'), { recursive: true })
  if (process.env.HANG) {
    const inside = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const outside = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', valueOf('--user-data-dir')], { stdio: 'ignore', detached: true })
    fs.appendFileSync(log, JSON.stringify({ pids: [process.pid, inside.pid, outside.pid] }) + '\\n')
    return setInterval(() => {}, 1000)
  }
  const page = await through(url, { 'sec-fetch-dest': 'document' })
  const others = {}
  for (const [name, target] of Object.entries(JSON.parse(process.env.OTHERS || '{}'))) others[name] = await through(target)
  const own = await tunnel(new URL(url).host), foreign = await tunnel('example.invalid:443')
  fs.appendFileSync(log, JSON.stringify({ args, page, others, own, foreign }) + '\\n')
  if (url.includes('/blank') || url.includes('/narrow') && valueOf('--window-size') === '1280,720') return
  fs.writeFileSync(valueOf('--screenshot'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]))
})()
`

const listen = (t, handler) => new Promise((resolve) => {
  const server = http.createServer(handler)
  t.after(() => new Promise((done) => { server.close(done); server.closeAllConnections() }))
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})

async function setup(t, { env = {}, handler } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'page-pictures-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bin = path.join(root, 'bin'), temporary = path.join(root, 'tmp'), out = path.join(root, 'made', 'out'), log = path.join(root, 'log')
  await mkdir(bin)
  await mkdir(temporary)
  await writeFile(path.join(bin, 'chromium'), STAND_IN)
  await chmod(path.join(bin, 'chromium'), 0o755)
  const port = await listen(t, handler ?? ((request, response) => {
    if (request.url === '/missing') return response.writeHead(404).end()
    if (request.url === '/moved') return response.writeHead(302, { location: '/missing' }).end()
    response.end('page')
  }))
  const lines = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { root, bin, temporary, out, log, lines, port, origin: `http://127.0.0.1:${port}`, injected: { env: { PATH: bin, LOG: log, ...env }, tmpdir: temporary, platform: 'linux' } }
}

test('a PNG is written for each path in both widths, and the profile folder is gone', posix, async (t) => {
  const s = await setup(t)
  const result = await takePictures({ origin: s.origin, paths: ['/', '/a?b=1'], out: s.out }, s.injected)
  assert.deepEqual(result, { ok: true, files: [['/', 390], ['/', 1280], ['/a?b=1', 390], ['/a?b=1', 1280]].map(([page, width], at) =>
    ({ path: page, width, file: path.join(s.out, `${Math.floor(at / 2)}-${width}.png`) })), missing: [] })
  assert.deepEqual((await readdir(s.out)).sort(), ['0-1280.png', '0-390.png', '1-1280.png', '1-390.png'])
  assert.deepEqual(await readdir(s.temporary), [])
  const runs = await s.lines()
  assert.deepEqual(runs.map((run) => run.args.find((a) => a.startsWith('--window-size='))), ['390,844', '1280,720', '390,844', '1280,720'].map((size) => `--window-size=${size}`))
  for (const { args, page, own } of runs) {
    assert.equal(page, 200)
    assert.equal(own, 200)
    assert.ok(args.includes('--headless=new') && args.includes('--proxy-bypass-list=<-loopback>'))
    assert.ok(args.some((a) => a.startsWith('--host-resolver-rules=MAP * ~NOTFOUND')))
    assert.ok(!args.some((a) => a.startsWith('--no-sandbox') || a.startsWith('--disable-setuid-sandbox')))
  }
})

test('the browser reaches no other port and no other host', posix, async (t) => {
  let reached = 0
  const s = await setup(t)
  const other = await listen(t, (request, response) => { reached++; response.end() })
  s.injected.env.OTHERS = JSON.stringify({ port: `http://127.0.0.1:${other}/`, name: `http://localhost:${s.port}/`, host: 'http://example.invalid/' })
  assert.equal((await takePictures({ origin: s.origin, out: s.out }, s.injected)).ok, true)
  const [run] = await s.lines()
  assert.deepEqual(run.others, { port: 403, name: 403, host: 403 })
  assert.equal(run.foreign, 403)
  assert.equal(reached, 0)
})

test('a refused origin, a bad path and too many paths are failed, and no browser starts', posix, async (t) => {
  const s = await setup(t)
  for (const origin of ['http://example.invalid:80', 'http://10.0.0.1:3000', 'https://127.0.0.1:3000', 'http://127.0.0.1', 'http://127.0.0.1:0',
    'http://127.0.0.1:3000/a', 'http://user@127.0.0.1:3000', 'http://127.1:3000', 'file:///etc/passwd', undefined]) {
    assert.deepEqual(await takePictures({ origin, out: s.out }, s.injected), { ok: false, reason: 'failed' }, String(origin))
  }
  for (const paths of [['a'], ['//example.invalid/'], ['/a b'], [''], [], '/', Array(13).fill('/')]) {
    assert.deepEqual(await takePictures({ origin: s.origin, paths, out: s.out }, s.injected), { ok: false, reason: 'failed' }, JSON.stringify(paths))
  }
  assert.deepEqual(await takePictures(), { ok: false, reason: 'failed' })
  assert.deepEqual(await s.lines(), [])
})

test('a status of 400 or more, also after a redirect, or a picture that fails costs its own address alone', posix, async (t) => {
  const s = await setup(t)
  const result = await takePictures({ origin: s.origin, paths: ['/missing', '/', '/moved', '/blank', '/narrow', '/a?b=1'], out: s.out }, s.injected)
  assert.deepEqual([result.ok, result.missing], [true, ['/missing', '/moved', '/blank', '/narrow']])
  assert.deepEqual(result.files.map((file) => [file.path, file.width]), [['/', 390], ['/', 1280], ['/a?b=1', 390], ['/a?b=1', 1280]])
  // The phone picture of /narrow was written and goes with the other.
  assert.deepEqual((await readdir(s.out)).sort(), ['1-1280.png', '1-390.png', '5-1280.png', '5-390.png'])
  for (const page of ['/missing', '/moved']) {
    assert.deepEqual(await takePictures({ origin: s.origin, paths: [page], out: s.out }, s.injected), { ok: false, reason: 'failed', missing: [page] })
  }
  assert.deepEqual(await readdir(s.temporary), [])
})

test('a page that does not answer costs its own address, and at the deadline the rest count as missing', posix, async (t) => {
  const s = await setup(t, { handler: (request, response) => { if (request.url !== '/silent') response.end('page') } })
  const result = await takePictures({ origin: s.origin, paths: ['/silent', '/'], out: s.out }, { ...s.injected, pageMs: 2000 })
  assert.deepEqual([result.ok, result.missing, result.files.length], [true, ['/silent'], 2])
  assert.deepEqual(await takePictures({ origin: s.origin, paths: ['/silent', '/'], out: s.out }, { ...s.injected, timeoutMs: 100 }), { ok: false, reason: 'no-answer', missing: ['/silent', '/'] })
})

test('12 addresses are taken in both widths, and the time grows with them below the limit of the served product', posix, async (t) => {
  const s = await setup(t)
  const paths = Array.from({ length: MAX_PICTURE_PATHS }, (_, at) => at ? `/p?at=${at}` : '/')
  const result = await takePictures({ origin: s.origin, paths, out: s.out }, s.injected)
  assert.deepEqual([paths.length, result.files.length, result.missing], [12, 24, []])
  assert.deepEqual([pictureLimitMs(1), pictureLimitMs(8), pictureLimitMs(12)], [60_000, 60_000, 90_000])
  assert.ok(LOOK_SERVE.limitMs > LOOK_SERVE.readyMs + pictureLimitMs(MAX_PICTURE_PATHS))
})

test('a browser that writes no picture is failed, and an older picture does not count', posix, async (t) => {
  const s = await setup(t)
  await writeFile(path.join(s.bin, 'chromium'), `#!${process.execPath}\n`)
  await mkdir(s.out, { recursive: true })
  await writeFile(path.join(s.out, '0-390.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  assert.deepEqual(await takePictures({ origin: s.origin, out: s.out }, s.injected), { ok: false, reason: 'failed', missing: ['/'] })
  assert.deepEqual(await readdir(s.out), [])
})

test('nothing that answers is no-answer', posix, async (t) => {
  const s = await setup(t)
  const closed = await new Promise((resolve) => {
    const server = http.createServer()
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
  })
  assert.deepEqual(await takePictures({ origin: `http://127.0.0.1:${closed}`, out: s.out }, s.injected), { ok: false, reason: 'no-answer', missing: ['/'] })
  const silent = await setup(t, { handler: () => {} })
  assert.deepEqual(await takePictures({ origin: silent.origin, out: silent.out }, { ...silent.injected, timeoutMs: 100 }), { ok: false, reason: 'no-answer', missing: ['/'] })
})

test('after the time limit every process of the browser and its profile are gone', posix, async (t) => {
  const s = await setup(t, { env: { HANG: '1' } })
  assert.deepEqual(await takePictures({ origin: s.origin, out: s.out }, { ...s.injected, timeoutMs: 2000 }), { ok: false, reason: 'no-answer', missing: ['/'] })
  const [{ pids }] = await s.lines()
  // The process that left the group is found by the profile folder, which /proc alone tells.
  const own = process.platform === 'linux' ? pids : pids.slice(0, 2)
  if (own.length < pids.length) process.kill(pids[2], 'SIGKILL')
  const alive = async (pid) => {
    if (process.platform === 'linux') return (await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null))?.split(') ')[1][0].match(/[^ZX]/) != null
    try { process.kill(pid, 0); return true } catch { return false }
  }
  for (const pid of own) assert.equal(await alive(pid), false, `process ${pid}`)
  assert.deepEqual(await readdir(s.temporary), [])
})

test('the browser is found by its names on PATH, and a snap launcher is passed over', posix, async (t) => {
  const s = await setup(t)
  assert.deepEqual(BROWSER_NAMES, ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'])
  const first = path.join(s.root, 'snaps')
  await mkdir(first)
  await writeFile(path.join(first, 'google-chrome'), '#!/bin/sh\nexec /snap/bin/chromium "$@"\n')
  await chmod(path.join(first, 'google-chrome'), 0o755)
  await writeFile(path.join(first, 'snap'), 'x')
  await chmod(path.join(first, 'snap'), 0o755)
  await symlink(path.join(first, 'snap'), path.join(first, 'google-chrome-stable'))
  assert.equal(await findBrowser({ PATH: [first, s.bin].join(path.delimiter) }, { platform: 'linux' }), path.join(s.bin, 'chromium'))
  assert.equal(await findBrowser({ PATH: first }, { platform: 'linux' }), null)
  assert.deepEqual(await takePictures({ origin: s.origin, out: s.out }, { env: { PATH: first }, platform: 'linux' }), { ok: false, reason: 'no-browser' })
})

test('on macOS the installed Chrome and Chromium are found where PATH answers nothing', posix, async (t) => {
  const s = await setup(t)
  const system = path.join(s.root, 'Applications'), home = path.join(s.root, 'home'), env = { PATH: path.join(s.root, 'none'), HOME: home }
  const find = (platform = 'darwin') => findBrowser(env, { platform, applications: system })
  const put = async (folder, name) => {
    const file = path.join(folder, `${name}.app`, 'Contents', 'MacOS', name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, STAND_IN)
    await chmod(file, 0o755)
    return file
  }
  assert.equal(await find(), null)
  // Each one put here comes before those before it.
  for (const [folder, name] of [[path.join(home, 'Applications'), 'Chromium'], [system, 'Chromium'], [path.join(home, 'Applications'), 'Google Chrome'], [system, 'Google Chrome']]) {
    const file = await put(folder, name)
    assert.equal(await find(), file)
    assert.equal(await find('linux'), null)
  }
  assert.equal(await findBrowser({ ...env, PATH: s.bin }, { platform: 'darwin', applications: system }), path.join(s.bin, 'chromium'))
  assert.equal((await takePictures({ origin: s.origin, out: s.out }, { env: { ...env, LOG: s.log }, tmpdir: s.temporary, platform: 'darwin', applications: system })).ok, true)
})

const omakase = (s, cwd) => {
  const { GUSTA_VIBE_UNIT, GUSTA_CHAT_TASK, GUSTA_ROLE, ...base } = process.env
  return async (args, more = {}) => {
    const env = { ...base, PATH: [s.bin, base.PATH].join(path.delimiter), LOG: s.log, ...more }
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [BIN, 'vibe', 'omakase', ...args], { cwd, env })
      return { code: 0, ...JSON.parse(stdout) }
    } catch (error) { return { code: error.code, ...JSON.parse(error.stdout) } }
  }
}

test('vibe omakase look without --out keeps each call in a new folder of the runtime folder and removes the old ones', posix, async (t) => {
  const s = await setup(t)
  const project = path.join(s.root, 'project')
  const git = (...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: project })
  await mkdir(project)
  await git('init', '-q')
  // The stand-in comes first on PATH, so no installed browser is reached. Git stays on it.
  const run = omakase(s, project), look = ['look', '--port', `0${s.port}`]
  const looks = path.join(await realpath(project), '.git', 'gusta', 'v1', 'looks')
  const first = await run([...look, '--paths', '/ /a'])
  const folder = path.dirname(first.files[0].file)
  assert.equal(path.dirname(folder), looks)
  assert.ok(path.basename(folder).startsWith(`port-${s.port}-`))
  assert.deepEqual([first.code, first.missing, first.files.map((file) => path.basename(file.file))], [0, [], ['0-390.png', '0-1280.png', '1-390.png', '1-1280.png']])
  assert.equal((await stat(folder)).mode & 0o777, 0o700)
  const second = await run(look)
  assert.notEqual(path.dirname(second.files[0].file), folder)
  assert.equal((await readdir(folder)).length, 4, 'the files of the first stay')
  for (const name of ['GUSTA_VIBE_UNIT', 'GUSTA_CHAT_TASK', 'GUSTA_ROLE']) assert.equal((await run(look, { [name]: '1' })).code, 1, name)
  assert.equal((await run([...look, '--paths', 'a'])).code, 1)

  // Nine days old: the folders of such calls go, those of a server and of others stay.
  const old = new Date(Date.now() - 9 * 86_400_000)
  for (const name of [path.basename(folder), 'port-4101', 'l1', 'other']) {
    await mkdir(path.join(looks, name), { recursive: true })
    await utimes(path.join(looks, name), old, old)
  }
  const failed = await run([...look, '--paths', '/missing'])
  assert.deepEqual([failed.reason, failed.missing], ['failed', ['/missing']])
  // A new folder without a picture is gone again.
  assert.deepEqual((await readdir(looks)).sort(), ['l1', 'other', path.basename(path.dirname(second.files[0].file))].sort())

  // A workspace of GUSTA goes with what Git ignores in it.
  await git('commit', '-q', '--allow-empty', '-m', 'start')
  const made = await promisify(execFile)(process.execPath, [BIN, 'vibe', 'workfolder', '--name', 'shots', '--json'], { cwd: project })
  const workspace = JSON.parse(made.stdout).folder
  const refused = await omakase(s, workspace)([...look, '--out', '.tmp/shots'])
  assert.deepEqual([refused.code, refused.ok], [1, false])
  assert.match(refused.error, /--out/)
  assert.equal((await run([...look, '--out', path.join(workspace, 'shots')])).code, 1)
  assert.equal((await omakase(s, workspace)(look)).code, 0)

  const outside = await omakase(s, s.root)(look)
  assert.equal(outside.code, 1)
  assert.match(outside.error, /--out/)
})

test('vibe omakase look does the same without a screen and without a Git project', posix, async (t) => {
  const s = await setup(t)
  const { GUSTA_VIBE_UNIT, GUSTA_CHAT_TASK, GUSTA_ROLE, ...base } = process.env
  const run = async (args, more = {}) => {
    const env = { ...base, PATH: s.bin, LOG: s.log, ...more }
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [BIN, 'vibe', 'omakase', ...args], { cwd: s.root, env })
      return { code: 0, ...JSON.parse(stdout) }
    } catch (error) { return { code: error.code, ...JSON.parse(error.stdout) } }
  }
  const look = ['look', '--port', String(s.port), '--out', 'shots']
  const done = await run([...look, '--paths', '/ /a'])
  assert.equal(done.code, 0)
  assert.equal(done.schemaVersion, 1)
  assert.equal(done.files.length, 4)
  assert.ok(done.files.every((file) => path.isAbsolute(file.file)))
  const failed = await run([...look, '--paths', '/missing'])
  assert.deepEqual([failed.code, failed.ok, failed.reason], [1, false, 'failed'])
  for (const name of ['GUSTA_VIBE_UNIT', 'GUSTA_CHAT_TASK', 'GUSTA_ROLE']) {
    const refused = await run(look, { [name]: '1' })
    assert.deepEqual([refused.code, refused.ok], [1, false], name)
  }
  assert.equal((await run(['status', '--port', '1'])).code, 1)
})
