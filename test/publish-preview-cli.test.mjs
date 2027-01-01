import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test, { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { envNames } from '../src/env-names.mjs'
import { webCLI } from '../src/web-cli.mjs'
import { DEFAULTS as LIVE } from '../src/publish-live.mjs'
import { freePort, previewCLI } from '../src/publish-preview-cli.mjs'
import { removeOrphans, removeTree } from '../src/publish-previews.mjs'
import { announce, announceFailure, mainRoot, previewFields, previewsOf, withdraw } from '../src/publish-preview-sources.mjs'
import { PROJECT_ENV, projectId, serverFile } from '../src/web-contract.mjs'
import { atomicJSON, processAlive, readJSON } from '../src/loop-control.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { fakeWeb } from './helpers/fake-web.mjs'
import { git } from './helpers/vibe-fixture.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'

// The messages are compared in English, whatever language this machine's owner chose.
const settings = process.env.XDG_CONFIG_HOME = await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-cli-'))
after(() => rm(settings, { recursive: true, force: true }))

// What a test starts ends with this test process at the latest.
const ENDS = `setInterval(()=>{try{process.kill(${process.pid},0)}catch{process.exit()}},200);`
const command = script => `node -e "${ENDS}${script}"`
// Serves the branch's own page.txt.
const SERVER = command("require('http').createServer((q,s)=>s.end(require('fs').readFileSync('page.txt'))).listen(process.env.PORT,'127.0.0.1')")
const START = ['start', '--branch', 'feat/cart', '--command', SERVER]
// What the route hands on for a caller that may start one.
const PASSED = { check: { refused: null } }
async function until(what) {
  for (const end = Date.now() + 20_000; !await what(); await sleep(20)) assert.ok(Date.now() < end, 'it took too long')
}

// The Git calls of this process while `work` runs, sorted: some run side by side.
async function gitCalls(t, work) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-git-')), log = path.join(folder, 'log')
  t.after(() => rm(folder, { recursive: true, force: true }))
  process.env.GIT_TRACE = log
  try { await work() } finally { delete process.env.GIT_TRACE }
  return (await readFile(log, 'utf8').catch(() => '')).split('\n').flatMap(line => line.match(/built-in: git (.*)/)?.[1] ?? []).sort()
}
// The signals of this process from now on, without the ones that only ask whether a process runs.
function signalled(t) {
  const { kill } = process, signals = []
  t.mock.method(process, 'kill', (pid, signal) => { if (signal) signals.push([pid, signal]); return kill.call(process, pid, signal) })
  return signals
}

// A checkout on main with a branch feat/cart, beside a fake always-on server.
async function setup(t) {
  const web = await fakeWeb(t)
  // Run inside a project session, the command would call that session's server over its project channel.
  for (const name of Object.values(PROJECT_ENV).flatMap(envNames)) delete web.env[name]
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-cli-')))
  const root = path.join(temporary, 'shop')
  t.after(async () => {
    // Every server a test announced leads a process group of its own.
    for (const { open } of web.bodies) if (open) try { process.kill(-open.stop.pid, 'SIGKILL') } catch { /* It ended. */ }
    await rm(temporary, { recursive: true, force: true })
  })
  await mkdir(root)
  await git(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) await git(root, 'config', key, value)
  const commit = async text => { await writeFile(path.join(root, 'page.txt'), text); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', text) }
  await commit('main page')
  await git(root, 'checkout', '-q', '-b', 'feat/cart')
  await commit('cart 1')
  // Only a start is given an answer on who may run project code.
  const run = async (step, ...args) => {
    let text = ''
    await previewCLI('preview', [step, ...args, '--target', root], { env: web.env, stdout: { write: chunk => { text += chunk } }, ...(step === 'start' && PASSED) })
    return text.trimEnd()
  }
  return { ...web, temporary, root, commit, run }
}
const served = async ({ port }) => (await fetch(`http://127.0.0.1:${port}/`)).text()

test('start serves the branch from its own worktree and prints the address; the next start moves to the new tip', async t => {
  const { root, open, commit, run } = await setup(t)
  assert.equal(await run('start', '--branch', 'feat/cart', '--command', SERVER), 'http://feat/cart.localhost')
  const [first] = open.values()
  assert.deepEqual([first.project, first.kind, first.name], [projectId(root), 'branch', 'feat/cart'])
  assert.equal(await served(first), 'cart 1')
  // The caller's checkout keeps its branch, and the worktree is neither in it nor in .git.
  assert.equal(await git(root, 'branch', '--show-current'), 'feat/cart')
  assert.equal(await git(root, 'status', '--porcelain'), '')
  const trees = async () => (await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter(line => line.startsWith('worktree '))
  const before = await trees()
  assert.equal(before.length, 2)
  assert.ok(!before[1].includes(root + path.sep))
  // Tools rewrite tracked files in the preview's worktree. The next start must not trip over that.
  await writeFile(path.join(before[1].slice('worktree '.length), 'page.txt'), 'rewritten')
  await commit('cart 2')
  const again = JSON.parse(await run('start', '--branch', 'feat/cart', '--command', SERVER, '--json'))
  assert.equal(await served(again), 'cart 2')
  assert.equal(processAlive(first.stop.pid), false)
  assert.deepEqual(await trees(), before)
  assert.equal(open.size, 1)
})

test('a start after a close that kept the worktree for its files serves from a new worktree and leaves those files', async t => {
  const { root, open, commit, run } = await setup(t)
  const start = async () => JSON.parse(await run('start', '--branch', 'feat/cart', '--command', SERVER, '--json'))
  const trees = async () => (await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length))
  await start()
  const [first] = open.values()
  const [, kept] = await trees()
  await writeFile(path.join(kept, 'page.txt'), 'my edit')
  await writeFile(path.join(kept, 'note.txt'), 'my note')
  // The close: the server stops and the worktree stays for the files it holds.
  process.kill(-first.stop.pid, 'SIGKILL')
  assert.deepEqual((await removeTree(root, { name: 'feat/cart', port: first.port })).map(({ path }) => path), [kept])

  await commit('cart 2')
  const again = await start()
  assert.equal(await served(again), 'cart 2')
  assert.equal(await readFile(path.join(kept, 'page.txt'), 'utf8'), 'my edit')
  assert.equal(await readFile(path.join(kept, 'note.txt'), 'utf8'), 'my note')
  assert.deepEqual(await trees(), [root, kept, `${kept}.2`])
  // The serving worktree is its record's, and the kept one still holds files: neither is an orphan to remove.
  assert.equal(await removeOrphans(root), 0)
  assert.deepEqual(await trees(), [root, kept, `${kept}.2`])

  // Once the kept worktree holds nothing to lose, a start after the next close uses it again.
  await git(kept, 'checkout', '-q', '--force', 'HEAD')
  await rm(path.join(kept, 'note.txt'))
  const [second] = [...open.values()].filter(({ port }) => port === again.port)
  process.kill(-second.stop.pid, 'SIGKILL')
  await removeTree(root, { name: 'feat/cart', port: again.port })
  const third = await start()
  assert.equal(await served(third), 'cart 2')
  assert.equal((await trees())[1], kept)
  assert.equal(await git(kept, 'rev-parse', 'HEAD'), await git(root, 'rev-parse', 'feat/cart'))
})

test('an old record costs nobody a file or a process: neither a folder outside the previews nor a pid whose port is silent is touched', async t => {
  const { root, open, run } = await setup(t), records = path.join(root, '.git/gusta/v1/previews')
  const start = async () => { await run(...START); return [...open.values()][0].stop.pid }
  const end = async pid => { process.kill(-pid, 'SIGKILL'); await until(() => !processAlive(pid)) }
  await end(await start())
  const file = path.join(records, (await readdir(records)).find(name => name.endsWith('.json'))), { path: tree } = await readJSON(file)
  // Its worktree was deleted by hand: the start makes it again.
  await rm(tree, { recursive: true })
  await end(await start())
  assert.equal((await readJSON(file)).path, tree)
  // It names the caller's own checkout, which holds an edit, and a pid that is another process's by now.
  const other = spawn(process.execPath, ['-e', ENDS], { detached: true, stdio: 'ignore' })
  t.after(() => other.kill('SIGKILL'))
  await writeFile(path.join(root, 'page.txt'), 'my edit')
  await atomicJSON(file, { ...await readJSON(file), path: root, pid: other.pid })
  await start()
  assert.deepEqual([await readFile(path.join(root, 'page.txt'), 'utf8'), await git(root, 'branch', '--show-current'), processAlive(other.pid)], ['my edit', 'feat/cart', true])
  assert.deepEqual([(await readJSON(file)).path, await served([...open.values()][0])], [tree, 'cart 1'])
})

test('a server that does not answer or ends is stopped, not registered, and announced with the reason', async t => {
  const { open, bodies, run } = await setup(t)
  const pidFile = path.join(os.tmpdir(), `gusta-preview-${process.pid}.pid`)
  t.after(() => rm(pidFile, { force: true }))
  const compiling = command(`require('fs').writeFileSync('${pidFile}',String(process.pid));console.error('still compiling');require('http').createServer((q,s)=>{s.statusCode=503;s.end()}).listen(process.env.PORT,'127.0.0.1')`)
  const failure = async (served, ...rest) => {
    let error
    await assert.rejects(run('start', '--branch', 'feat/cart', '--command', served, ...rest), thrown => { error = thrown; return true })
    const { failed } = bodies.at(-1)
    assert.equal(failed.name, 'feat/cart')
    assert.ok(error.message.includes(failed.reason))
    return { error, reason: failed.reason }
  }
  // Long enough for the command to start and answer once while the whole suite runs beside it.
  const late = await failure(compiling, '--ready-timeout-ms', '5000')
  assert.equal(late.reason, 'The screen did not answer on 127.0.0.1:$PORT within 5000 ms (last status 503).')
  assert.ok(late.error.details.includes('still compiling'))
  assert.ok(!late.reason.includes('still compiling'), 'the notice carries no log text')
  assert.equal(processAlive(Number(await readFile(pidFile, 'utf8'))), false)
  assert.equal((await failure('sleep 5', '--ready-timeout-ms', '1')).reason, 'The screen did not answer on 127.0.0.1:$PORT within 1 ms.')
  const ended = await failure('echo boom >&2; exit 3')
  assert.equal(ended.error.message, 'The preview of feat/cart did not start: The server command ended before the screen answered.')
  assert.deepEqual(ended.error.details, ['boom'])
  assert.equal(open.size, 0)
  assert.ok(!bodies.some(body => body.open))
})

test('a refused registration stops the server and is announced', async t => {
  const { open, bodies, refuse, run } = await setup(t)
  refuse('no host name')
  await assert.rejects(run('start', '--branch', 'feat/cart', '--command', SERVER), /no host name/)
  assert.equal(bodies.at(-1).failed.reason, 'no host name')
  assert.equal(processAlive(bodies.find(body => body.open).open.stop.pid), false)
  assert.equal(open.size, 0)
})

test('list and stop work by id and by branch', async t => {
  const { open, run } = await setup(t)
  for (const wanted of ['feat/cart', 'id-feat/cart']) {
    await run('start', '--branch', 'feat/cart', '--command', SERVER)
    assert.equal(await run('list'), 'id-feat/cart  branch  feat/cart  http://feat/cart.localhost  landing unknown · closing condition unknown')
    await run('stop', wanted)
    assert.equal(open.size, 0)
  }
  assert.deepEqual(JSON.parse(await run('list', '--json')), [])
  await assert.rejects(run('stop', 'feat/cart'), /feat\/cart/)
})

// The two commands that list and stop, the project user's and the service user's, against one server that answers both routes.
// `reply` is the server's answer to a POST, and `asked` what it was sent.
async function bothPaths(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-both-'))), root = path.join(dir, 'shop')
  const world = { root, rows: [], asked: [], reply: [200, { closed: [] }] }
  const server = http.createServer(async (req, res) => {
    const text = Buffer.concat(await req.toArray()).toString()
    if (text) world.asked.push([req.url, JSON.parse(text)])
    const [status, value] = text ? world.reply : [200, world.rows]
    res.writeHead(status).end(JSON.stringify(value))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }) })
  await mkdir(root)
  await git(root, 'init', '-q', '-b', 'main')
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one')
  const local = { ...process.env, XDG_STATE_HOME: path.join(dir, 'state') }
  for (const name of Object.values(PROJECT_ENV).flatMap(envNames)) delete local[name]
  const { port } = server.address()
  await mkdir(path.dirname(serverFile(local)), { recursive: true })
  await writeFile(serverFile(local), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), control: { host: '127.0.0.1', port }, localToken: 'token' }))
  const session = { ...local, [PROJECT_ENV.token]: 'token', [PROJECT_ENV.control]: `http://127.0.0.1:${port}`, [PROJECT_ENV.project]: projectId(root) }
  const call = async (command, args) => ({ code: args.at(-1).endsWith('-work') ? 1 : 0, stderr: '', stdout: { getent: 'gusta:x:990:990::/home/gusta:/bin/bash', stat: '0 41ed', cat: '990' }[command] ?? '' })
  const pathOf = (route, body, run) => ({ route, body, run: async (...args) => {
    let text = ''
    await run([...args, '--target', root], { now: world.now, stdout: { write: chunk => { text += chunk } } })
    return text.trimEnd()
  } })
  world.paths = [
    pathOf('/local/preview', { closeLanded: { project: projectId(root) } }, (args, deps) => previewCLI('preview', args, { ...deps, env: local })),
    pathOf('/project/preview', { closeLanded: {} }, (args, deps) => previewCLI('preview', args, { ...deps, env: session })),
    pathOf('/local/preview', { closeLanded: { project: projectId(root) } }, (args, deps) => webCLI(['preview', ...args], { ...deps, env: local, serviceUser: { call, uid: 990, platform: 'linux' } })),
  ]
  return world
}

test('every list shows landing and closing on each row, in both languages, and the same in JSON', async t => {
  const world = await bothPaths(t), hour = 3_600_000
  t.after(() => setUiLanguage('en'))
  world.now = Date.parse('2027-01-01T00:00:00Z')
  const row = (name, more, kind = 'branch') => ({ id: `id-${name}`, kind, name, url: `http://${name}.test`, ...more })
  const idle = ms => ({ closesOn: 'idle', idleUntil: new Date(world.now + ms).toISOString() })
  const older = row('older')
  world.rows = [
    row('empty', { landing: 'landed', ...idle(12 * hour + 1), replaceable: true }),
    row('unnamed', { landing: 'landed', ...idle(hour), replaceable: false }),
    row('trunk', { landing: 'land-branch', ...idle(24 * hour), replaceable: false }),
    row('working', { landing: 'ahead', closesOn: 'landing', replaceable: false }),
    row('unread', { landing: 'unknown', closesOn: 'unknown', replaceable: false }),
    row('home', { landing: 'not-applicable', closesOn: 'settlement', replaceable: false }, 'sketch'),
    older,
  ]
  const said = {
    en: ['landed · closes in 13 hours · closes on the next showcase in this conversation', 'landed · closes in 1 hour', 'land branch · closes in 24 hours', 'not landed · closes when it lands',
      'landing unknown · closing condition unknown', 'landing does not apply · closes when the comparison ends', 'landing unknown · closing condition unknown'],
    ko: ['반영됨 · 13시간 뒤 닫힘 · 같은 대화에서 새 쇼케이스를 열면 닫힘', '반영됨 · 1시간 뒤 닫힘', '기준 브랜치 · 24시간 뒤 닫힘', '미반영 · 반영 시 닫힘',
      '확인 불가 · 닫힘 조건 미확인', '해당 없음 · 비교 종료 시 닫힘', '확인 불가 · 닫힘 조건 미확인'],
  }
  for (const [language, lines] of Object.entries(said)) {
    await setUiLanguage(language)
    const expected = world.rows.map(({ id, kind, name, url }, at) => `${id}  ${kind}  ${name}  ${url}  ${lines[at]}`).join('\n')
    for (const { run } of world.paths) {
      assert.equal(await run('list'), expected)
      assert.deepEqual(JSON.parse(await run('list', '--json')), [...world.rows.slice(0, -1), { ...older, landing: 'unknown', closesOn: 'unknown', replaceable: false }])
    }
  }
})

test('stop --landed asks the server alone to choose, says how many closed, and reports every failure', async t => {
  const world = await bothPaths(t)
  await setUiLanguage('en')
  for (const { route, body, run } of world.paths) {
    world.asked.length = 0
    world.reply = [200, { closed: ['p1', 'p2'] }]
    assert.equal(await run('stop', '--landed'), 'Landed showcases closed: 2')
    assert.equal(await run('stop', '--landed', '--json'), '{"closed":["p1","p2"]}')
    world.reply = [200, { closed: [] }]
    assert.equal(await run('stop', '--landed'), 'Landed showcases closed: 0')
    assert.equal(await run('stop', '--landed', '--json'), '{"closed":[]}')
    assert.deepEqual(world.asked, Array(4).fill([route, body]))
    world.asked.length = 0
    await assert.rejects(run('stop', 'topic', '--landed'), /takes no id or branch/)
    await assert.rejects(run('stop', '--landed', '--branch', 'topic'))
    await assert.rejects(run('list', '--landed'))
    assert.deepEqual(world.asked, [])
    world.reply = [500, { error: 'disk full' }]
    await assert.rejects(run('stop', '--landed'), /disk full/)
    // A server of an earlier version refuses the request, and an answer without the closed ids is no success either.
    for (world.reply of [[400, { error: 'Send one of open, close or failed.' }], [200, {}]]) await assert.rejects(run('stop', '--landed'), /older than this command/)
  }
})

test('start refuses without a command, a known branch or a running server', async t => {
  const { env, bodies, run, root } = await setup(t)
  await assert.rejects(run('start', '--branch', 'feat/cart'), /coordinator|조정자/)
  assert.deepEqual(bodies, [])
  await assert.rejects(run('start', '--branch', 'nope', '--command', SERVER), /nope/)
  assert.deepEqual(bodies.map(body => Object.keys(body)), [['failed']])
  await assert.rejects(run('restart'), /gusta web preview <start\|stop\|list>/)
  await assert.rejects(run('stop'), /gusta web preview stop <id\|branch\|--landed>/)
  await assert.rejects(previewCLI('preview', ['start', '--branch', 'feat/cart', '--command', SERVER, '--target', root], { env: { ...env, XDG_STATE_HOME: path.join(root, 'none') }, ...PASSED }), { code: 'WEB_NOT_RUNNING' })
})

test('--keep-previous reaches the registry with the opening of that start alone', async t => {
  const { bodies, run } = await setup(t)
  await run(...START, '--keep-previous')
  await run(...START)
  assert.deepEqual(bodies.filter(({ open }) => open).map(({ open }) => open.keepPrevious), [true, undefined])
})

test('a start without the answer of the route runs nothing, Git included', async t => {
  const { env, root, bodies } = await setup(t)
  const start = answer => previewCLI('preview', [...START, '--target', root], { env, stdout: { write() {} }, ...answer })
  const calls = await gitCalls(t, async () => {
    for (const answer of [{}, { check: {} }, { check: true }, { check: { refused: '' } }]) await assert.rejects(start(answer), /Nobody asked who may run project code/)
    await assert.rejects(start({ check: { refused: 'Not you.' } }), { message: 'Not you.' })
  })
  assert.deepEqual([calls, bodies], [[], []])
})

test('list and stop ask the registry alone: past the reading of the folder they run no Git, and they end no process', async t => {
  const { root, open, run } = await setup(t)
  await run(...START)
  const [{ stop: { pid } }] = open.values(), signals = signalled(t)
  const reading = await gitCalls(t, () => inspectWorkspace({ targetRoot: root }))
  assert.ok(reading.length)
  assert.deepEqual(await gitCalls(t, () => run('list')), reading)
  assert.deepEqual(await gitCalls(t, () => run('stop', 'feat/cart')), reading)
  // The server ends the process of a preview that it closes.
  assert.deepEqual([open.size, signals, processAlive(pid)], [0, [], true])
})

test('through the entry a start serves for each caller the route passes, and for the others nothing reaches the project', async t => {
  const { env, root, open, bodies } = await setup(t), file = serverFile(env)
  // Where there is no host, it counts as a server of the caller's own.
  await atomicJSON(file, { ...await readJSON(file), pid: process.pid, startedAt: new Date().toISOString() })
  // A machine on which GUSTA created the accounts `names`, and one whose accounts nobody may ask for.
  const machine = (...names) => async (program, args) => {
    const name = path.basename(args.at(-1)), id = { gusta: 990, 'gusta-work': 991 }[name], answer = (stdout, code = 0) => ({ code, stdout, stderr: '' })
    const known = { getent: `${name}:x:${id}:${id}::/home/${name}:/bin/bash`, cat: String(id), id: name }
    if (program === 'stat') return answer('0 41ed')
    if (program === 'find') return answer('')
    if (name === 'version') return answer('one')
    return names.includes(name) && known[program] ? answer(known[program]) : answer('', 2)
  }
  const host = machine('gusta', 'gusta-work'), none = machine(), unasked = () => assert.fail('an account was inspected')
  const handed = []
  const web = async (args, { dev, ...caller }) => {
    let text = ''
    await webCLI(['preview', ...args, '--target', root], {
      word: 'web', env: { ...env, ...(dev && { GUSTA_HOST_DEV: '1' }) }, stdout: { write: chunk => { text += chunk } },
      serviceUser: { platform: 'linux', uid: 1000, inTerminal: async (_program, line) => { handed.push(line.slice(line.indexOf('preview'))); return 0 }, ...caller },
    })
    return text.trimEnd()
  }
  const line = 'id-feat/cart  branch  feat/cart  http://feat/cart.localhost  landing unknown · closing condition unknown'
  const passed = {
    'the project user of a host': { uid: 991, call: host },
    'the project user of a machine with that account alone': { uid: 991, call: machine('gusta-work') },
    'a declared development run': { call: none, dev: true },
    macOS: { platform: 'darwin', call: unasked },
    Windows: { platform: 'win32', call: unasked },
  }
  for (const [name, caller] of Object.entries(passed)) {
    assert.equal(await web(START, caller), 'http://feat/cart.localhost', name)
    assert.equal(await served([...open.values()][0]), 'cart 1', name)
    assert.deepEqual([await web(['list'], caller), await web(['stop', 'feat/cart'], caller), open.size], [line, 'Closed: feat/cart', 0], name)
  }

  await web(START, passed['the project user of a host'])
  const told = bodies.length, signals = signalled(t), calls = await gitCalls(t, async () => {
    for (const uid of [0, 990, 1000]) await assert.rejects(web(START, { uid, call: host }), /only the project's own session starts it/, String(uid))
    await assert.rejects(web(START, { call: none }), /no user of its own for that yet/)
    // The service user asks the running server, and every other account hands the step to it.
    assert.equal(await web(['list'], { uid: 990, call: host }), line)
    for (const uid of [0, 1000]) for (const step of [['list'], ['stop', 'feat/cart']]) assert.equal(await web(step, { uid, call: host }), '')
    assert.deepEqual([bodies.length, open.size], [told, 1])
    assert.equal(await web(['stop', 'feat/cart'], { uid: 990, call: host }), 'Closed: feat/cart')
  })
  assert.deepEqual([calls, signals, open.size], [[], [], 0])
  assert.deepEqual(handed, [0, 1000].flatMap(() => [['preview', 'list', '--target', root], ['preview', 'stop', 'feat/cart', '--target', root]]))
})

test('a preview is announced once its screen answers, and withdrawn at a stop and at a failure', async t => {
  const { temporary, root, open, bodies, run } = await setup(t), project = projectId(root)
  const asked = path.join(temporary, 'asked'), ready = path.join(temporary, 'ready')
  const slow = command(`const fs=require('fs');require('http').createServer((q,s)=>{s.statusCode=fs.existsSync('${ready}')?200:503;s.end();fs.writeFileSync('${asked}','')}).listen(process.env.PORT,'127.0.0.1')`)
  const starting = run('start', '--branch', 'feat/cart', '--command', slow)
  await until(() => access(asked).then(() => true, () => false))
  assert.deepEqual(bodies, [])
  await writeFile(ready, '')
  assert.equal(await starting, 'http://feat/cart.localhost')
  const [{ port, stop }] = open.values()
  assert.deepEqual(bodies, [{ open: { project, kind: 'branch', name: 'feat/cart', port, stop } }])
  await run('stop', 'feat/cart')
  assert.deepEqual([bodies.at(-1), open.size], [{ close: { project, id: 'id-feat/cart' } }, 0])
  // A start that fails over an open preview takes that one's address back before it is told.
  await run(...START)
  const { length } = bodies
  await assert.rejects(run('start', '--branch', 'feat/cart', '--command', 'exit 1'), /did not start/)
  assert.deepEqual([bodies.slice(length), open.size], [[{ close: { project, kind: 'branch', name: 'feat/cart' } }, { failed: { project, name: 'feat/cart', reason: 'The server command ended before the screen answered.' } }], 0])
})

test('a command that leaves its screen to the background is refused, and nothing of it runs on', async t => {
  const { temporary, bodies, run } = await setup(t), file = path.join(temporary, 'group')
  // The screen would answer, but the server could not end it: it knows a preview by the process that leads the group.
  await assert.rejects(run('start', '--branch', 'feat/cart', '--command', `echo $$ > '${file}'; ${SERVER} &`), /: The server command ended before the screen answered\.$/)
  assert.ok(!bodies.some(body => body.open))
  const group = Number(await readFile(file, 'utf8'))
  await until(() => { try { process.kill(-group, 0); return false } catch { return true } })
})

test("the preview command holds no copy of what the core serves with, and the port it finds, for Live too, is none of the server's", async t => {
  const text = await readFile(new URL('../src/publish-preview-cli.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(text, /node:child_process|node:net|process\.kill|\bgit\(/)
  const { env } = await fakeWeb(t), file = serverFile(env)
  // Every search starts at the same port, and the server holds the two that it would find first.
  t.mock.method(Math, 'random', () => 0)
  const port = await freePort(env)
  await atomicJSON(file, { ...await readJSON(file), control: { host: '127.0.0.1', port }, preview: { port: port + 1 } })
  assert.ok(![port, port + 1].includes(await freePort(env)))
  assert.equal(LIVE.freePort, freePort)
})

test('the missing --command refusal names what the serve command must do, in English and Korean', async t => {
  const { run, root } = await setup(t)
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, '..', 'config')
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  })
  const rules = {
    en: [/new worktree with tracked files only and supplies its environment values and API/, /public HTTPS.*its own origin or over HTTPS, never localhost/, /\/api\/ and \/local\/ paths are not answered/, /127\.0\.0\.1 on \$PORT only/],
    ko: [/추적 파일만 있는 새 worktree.*환경 값과 API/, /공개 HTTPS.*같은 origin이나 HTTPS.*localhost는 쓰지/, /\/api\/·\/local\/ 경로는 응답하지/, /127\.0\.0\.1의 \$PORT에만/],
  }
  for (const [language, expected] of Object.entries(rules)) {
    await setUiLanguage(language)
    await assert.rejects(run('start', '--branch', 'feat/cart'), ({ message }) => expected.every(rule => assert.match(message, rule) ?? true))
  }
})

test('a project session announces, lists and withdraws over its project route and names no project there', async () => {
  const sent = []
  let refused
  const request = (options, respond) => Object.assign(new EventEmitter(), {
    end(body) {
      sent.push([options.method, options.path, options.headers['x-gusta-project'], body && JSON.parse(body)])
      if (refused) return this.emit('error', refused)
      const failure = body && JSON.parse(body).failed
      respond(Object.assign(Readable.from([Buffer.from(failure ? '' : '{"url":"http://one.localhost"}')]), { statusCode: failure ? 204 : 200 }))
    },
  })
  const options = { env: { [PROJECT_ENV.token]: 'token', [PROJECT_ENV.control]: 'http://127.0.0.1:9' }, request }
  const root = os.tmpdir(), preview = { root, kind: 'sketch', name: 'one', port: 5001, stop: { pid: 71 } }
  assert.deepEqual(await announce(preview, options), { url: 'http://one.localhost' })
  await previewsOf(root, options)
  await withdraw({ root, kind: 'sketch', name: 'one' }, options)
  // 204 is an answer: nothing falls back to the local route.
  await announceFailure({ root, name: 'one', reason: 'why' }, options)
  assert.deepEqual(sent, [
    ['POST', '/project/preview', 'token', { open: { kind: 'sketch', name: 'one', port: 5001, stop: { pid: 71 } } }],
    ['GET', '/project/preview', 'token', undefined],
    ['POST', '/project/preview', 'token', { close: { kind: 'sketch', name: 'one' } }],
    ['POST', '/project/preview', 'token', { failed: { name: 'one', reason: 'why' } }],
  ])
  // The open request of a session names the conversation of its environment, whatever kind it serves (WEB-6).
  const conversation = '0f0e0d0c-0b0a-4990-8807-060504030201'
  const inConversation = { ...options, env: { ...options.env, [PROJECT_ENV.conversation]: conversation } }
  sent.length = 0
  for (const kind of ['variant', 'sketch']) await previewFields({ ...preview, kind }, inConversation)
  await announce({ ...preview, kind: 'branch' }, inConversation)
  await announce({ ...preview, kind: 'branch', keepPrevious: true }, inConversation)
  await withdraw({ root, kind: 'sketch', name: 'one' }, inConversation)
  await announce(preview, { ...options, env: { ...options.env, [PROJECT_ENV.conversation]: 'not an id' } })
  assert.deepEqual(sent.map(([, , , body]) => body), [
    ...['variant', 'sketch', 'branch'].map(kind => ({ open: { kind, name: 'one', port: 5001, stop: { pid: 71 }, conversation } })),
    { open: { kind: 'branch', name: 'one', port: 5001, stop: { pid: 71 }, keepPrevious: true, conversation } },
    { close: { kind: 'sketch', name: 'one' } },
    { open: { kind: 'sketch', name: 'one', port: 5001, stop: { pid: 71 } } },
  ])
  refused = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
  assert.deepEqual(await previewFields(preview, options), {})
  await assert.rejects(previewsOf(root, options), { code: 'WEB_NOT_RUNNING' })
})

test('a project session sends nothing from a folder that is no checkout of its project', async t => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-own-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const own = path.join(temporary, 'own'), tree = path.join(temporary, 'own-tree'), fixture = path.join(temporary, 'fixture')
  for (const folder of [own, tree, fixture]) await mkdir(folder)
  const sent = []
  const request = (options, respond) => Object.assign(new EventEmitter(), {
    end(body) {
      sent.push([options.method, body && JSON.parse(body)])
      respond(Object.assign(Readable.from([Buffer.from(options.method === 'GET' ? '[{"id":"p1"}]' : '{"url":"http://one.localhost"}')]), { statusCode: 200 }))
    },
  })
  const options = { env: { [PROJECT_ENV.token]: 'token', [PROJECT_ENV.project]: projectId(own), [PROJECT_ENV.control]: 'http://127.0.0.1:9' }, request }

  const foreign = { root: fixture, kind: 'sketch', name: 'one', port: 5001, stop: { pid: 71 } }
  assert.equal(await announce(foreign, options), null)
  assert.deepEqual(await previewFields(foreign, options), {})
  assert.equal(await announceFailure({ root: fixture, name: 'one', reason: 'why' }, options), null)
  assert.equal(await withdraw({ root: fixture, kind: 'sketch', name: 'one' }, options), null)
  assert.deepEqual(await previewsOf(fixture, options), [])
  assert.deepEqual(sent, [])

  // A worktree of the project serves for its main checkout, as every caller resolves it.
  const root = mainRoot({ git: { root: tree, worktrees: [{ path: own }, { path: tree }] } })
  assert.deepEqual(await announce({ ...foreign, root }, options), { url: 'http://one.localhost' })
  await announceFailure({ root, name: 'one', reason: 'why' }, options)
  assert.deepEqual(await withdraw({ root, kind: 'sketch', name: 'one' }, options), { url: 'http://one.localhost' })
  assert.deepEqual(await previewsOf(root, options), [{ id: 'p1' }])
  assert.deepEqual(sent, [
    ['POST', { open: { kind: 'sketch', name: 'one', port: 5001, stop: { pid: 71 } } }],
    ['POST', { failed: { name: 'one', reason: 'why' } }],
    ['POST', { close: { kind: 'sketch', name: 'one' } }],
    ['GET', undefined],
  ])
})
