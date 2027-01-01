import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { BRANCH_SERVE, SHOWCASE_STEPS } from '../src/branch-serve.mjs'
import { choices } from '../src/choices.mjs'
import { ENV, envNames } from '../src/env-names.mjs'
import { PROJECT_ENV } from '../src/web-contract.mjs'
import { previewCLI } from '../src/publish-preview-cli.mjs'
import { choiceStates, create, dropTree, PREVIEW, PREVIEW_IDLE_MS, removeOrphans, removeTree, removeUnchosen, routes, serveSketch } from '../src/publish-previews.mjs'
import { vibePrune } from '../src/prune.mjs'
import { runtimeRoot, worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { fakeWeb } from './helpers/fake-web.mjs'

const PROJECTS = [{ id: 'aaa', name: 'Shop', root: '/srv/shop' }, { id: 'bbb', name: 'notes', root: '/srv/notes' }]

// The environment of a process that a session of `project` started. One of an older version has the former name alone.
const environ = (project, older = false) => ['PATH=/bin', ...envNames(ENV.project).slice(older ? 1 : 0).map(name => `${name}=${project}`), ''].join('\0')

// A machine where `ports` answer and `pids` lead process groups. A signal ends its pid.
function machine(t, settings = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-previews-'))
  const running = new Set()
  t.after(async () => {
    for (const service of running) await service.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  // `theirs` are pids of another user's processes, `startedIn` the project a pid's environment names,
  // `older` those of a session of an older version.
  const world = { ports: new Set([5001, 5002, 5003, 5004]), pids: new Set(), theirs: new Set(), startedIn: new Map(), older: new Set(), signals: [], commands: [], events: [], trees: [], told: [], toldIn: [], time: 0 }
  const context = {
    env: { XDG_STATE_HOME: dir },
    root: '/srv',
    settings: { 'web-bind': '127.0.0.1', 'web-hostnames': '-', 'web-port': '4600', 'publish-preview-port': '0', 'publish-preview-base': 'preview.example.com', ...settings },
    journal: { append: (stream, kind, data) => world.events.push({ stream, kind, data }) },
    services: {
      projects: { find: async key => PROJECTS.find(({ id, name }) => [id, name].includes(key)) },
      // Each project has the conversations c1 and c2. `toldIn` holds where each line of `told` stands.
      conversations: { resolve: async (place, id) => {
        if (!PROJECTS.some(project => place === `room:${project.id}`) || !['c1', 'c2'].includes(id)) throw Object.assign(new Error('no such conversation'), { statusCode: 404 })
        return id
      } },
      rooms: { tell: async (project, text, conversation) => { world.told.push([project, text]); world.toldIn.push(conversation) } },
    },
    clock: () => world.time,
    // The projects run under this account.
    deps: { projectAccess: async () => null, previews: {
      connects: async port => world.ports.has(port),
      environ: async pid => {
        if (world.theirs.has(pid)) throw Object.assign(new Error('not permitted'), { code: 'EACCES' })
        return world.startedIn.has(pid) ? environ(world.startedIn.get(pid), world.older.has(pid)) : 'PATH=/bin\0'
      },
      kill(pid, signal) {
        if (world.theirs.has(Math.abs(pid))) throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
        if (!world.pids.has(-pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
        if (signal) { world.signals.push([pid, signal]); world.pids.delete(-pid) }
      },
      run: async (command, { cwd }) => { world.commands.push([command, cwd]) },
      // `trees` holds the previews whose worktree was asked to go. A project that exists loses it.
      removeTree: async (root, entry) => {
        world.trees.push(entry.name)
        if (existsSync(root)) return removeTree(root, entry)
      },
    } },
  }
  const start = async () => {
    const service = await create(context)
    running.add(service)
    return { service, dispose: () => { running.delete(service); return service.dispose() } }
  }
  return { world, context, start }
}
// Opened by a session of the conversation c1, unless `extra` says otherwise.
const branch = (name, port, extra) => ({ project: 'aaa', kind: 'branch', name, port, conversation: 'c1', ...extra })
const names = async service => (await service.list()).map(({ name }) => name)
// What the list adds to what an open returns.
const closing = ({ landing, closesOn, idleUntil, replaceable }) => ({ landing, closesOn, replaceable, ...(idleUntil && { idleUntil }) })
const opened = ({ landing, closesOn, idleUntil, replaceable, ...row }) => row
const closed = world => world.events.filter(({ data }) => data.closed).map(({ data: { closed: { project, name, reason } } }) => [project, name, reason])

test('an address is built from the name and project and survives a restart and a new port', async t => {
  const { start } = machine(t)
  const first = await start()
  const before = await first.service.open(branch('feat/New Cart', 5001))
  assert.equal(before.url, 'https://feat-new-cart--shop.preview.example.com')
  await first.dispose()
  const { service } = await start()
  assert.deepEqual((await service.list('aaa')).map(opened), [before])
  assert.deepEqual(service.route('feat-new-cart--shop'), { id: before.id, port: 5001 })
  const again = await service.open(branch('feat/New Cart', 5002))
  assert.deepEqual([again.id, again.url, again.port], [before.id, before.url, 5002])
  assert.deepEqual(await service.list('bbb'), [])
})

test('a restarted server keeps its id and address although its old process is gone', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.pids.add(71).add(72)
  const other = await service.open(branch('a/b', 5001))
  const first = await service.open(branch('a.b', 5002, { stop: { pid: 71 } }))
  assert.match(first.url, /a-b--shop-2/)
  await service.close(other.id)
  world.pids.delete(71)
  world.ports.delete(5002)
  const again = await service.open(branch('a.b', 5003, { stop: { pid: 72 } }))
  assert.deepEqual([again.id, again.url], [first.id, first.url])
  assert.deepEqual(closed(world), [['aaa', 'a/b', 'closed']])
})

test('labels stay unique and within one DNS label', async t => {
  const { start } = machine(t)
  const { service } = await start()
  const label = async (...args) => new URL((await service.open(branch(...args))).url).hostname.split('.')[0]
  const long = 'x'.repeat(80)
  assert.equal(await label('a/b', 5001), 'a-b--shop')
  assert.equal(await label('a.b', 5002), 'a-b--shop-2')
  assert.equal(await label('장바구니', 5003), 'branch--shop')
  assert.equal(await label(long, 5004), 'x'.repeat(63))
})

test('any number of previews stay open, across projects, and none is stopped to make room', async t => {
  // 6 was the default limit: a value left from an earlier version changes nothing.
  const { world, context, start } = machine(t, { 'hyper-preview-limit': '6' })
  const told = []
  context.services.rooms = { tell: (...args) => told.push(args) }
  const { service } = await start()
  const ports = Array.from({ length: 20 }, (_, n) => 5001 + n)
  for (const port of ports) world.ports.add(port)
  world.pids.add(71)
  const open = port => service.open({
    ...branch(`b${port}`, port, { stop: port === 5001 ? { command: 'stop it' } : port === 5002 ? { pid: 71 } : undefined }),
    project: port % 2 ? 'notes' : 'aaa',
  })
  const opened = []
  for (const port of ports.slice(0, 10)) { opened.push(await open(port)); world.time += PREVIEW.touchMs }
  opened.push(...await Promise.all(ports.slice(10).map(open)))
  assert.deepEqual((await names(service)).sort(), ports.map(port => `b${port}`))
  for (const { id, url, port } of opened) assert.deepEqual(service.route(new URL(url).hostname.split('.')[0]), { id, port })
  assert.deepEqual([world.signals, world.commands, closed(world), told], [[], [], [], []])
  await service.close(opened[0].id)
  await service.close(opened[1].id)
  assert.deepEqual([world.commands, world.signals], [[['stop it', '/srv/notes']], [[-71, 'SIGTERM']]])
})

test('lastSeenAt moves at most once per PREVIEW.touchMs', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  const { id } = await service.open(branch('one', 5001))
  const seen = async () => Date.parse((await service.list())[0].lastSeenAt)
  world.time = PREVIEW.touchMs - 1
  service.touch(id)
  assert.equal(await seen(), 0)
  world.time = PREVIEW.touchMs
  service.touch(id)
  assert.equal(await seen(), PREVIEW.touchMs)
})

test('a preview whose server ended is dropped without a signal and never exposes the next owner of its port', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.pids.add(71)
  await service.open(branch('one', 5001, { stop: { pid: 71 } }))
  world.pids.delete(71)
  assert.equal(service.route('one--shop'), undefined)
  assert.deepEqual(await service.list(), [])
  await service.open(branch('two', 5002))
  await service.open(branch('three', 5002))
  assert.deepEqual(await names(service), ['three'])
  world.ports.delete(5002)
  assert.deepEqual(await service.list(), [])
  assert.deepEqual(closed(world).map(([, name, reason]) => [name, reason]), [['one', 'gone'], ['two', 'gone'], ['three', 'gone']])
  assert.deepEqual(world.signals, [])
})

test('ports of the server, silent ports, unknown projects and bad input are refused', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  world.ports.add(4600).add(service.port).add(22)
  const cases = [[400, branch('a', 4600)], [400, branch('a', service.port)], [400, branch('a', 22)], [400, branch('a', '5001')], [409, branch('a', 5999)], [404, { ...branch('a', 5001), project: 'other' }],
    [400, branch('', 5001)], [400, { ...branch('a', 5001), kind: 'page' }], [400, branch('a', 5001, { stop: { pid: process.pid } })], [400, branch('a', 5001, { stop: {} })], [400, undefined]]
  for (const [statusCode, input] of cases) await assert.rejects(service.open(input), { statusCode }, JSON.stringify(input))
  assert.deepEqual([await service.list(), world.events], [[], []])
})

test('a paired device cannot set a stop descriptor; the local route opens, closes and reports a failure', async t => {
  const { world, context, start } = machine(t)
  const { service } = await start()
  world.pids.add(71)
  const table = routes(context, service)
  const call = (method, route, request) => table.find(entry => entry.method === method && entry.path === route).handler({ params: {}, query: new URLSearchParams(), ...request })
  const { id } = await call('POST', '/api/previews', { body: branch('one', 5001, { stop: { pid: 71 } }) })
  assert.equal(await call('DELETE', '/api/previews/:id', { params: { id } }), undefined)
  assert.deepEqual(world.signals, [])
  await call('POST', '/local/preview', { body: { open: branch('two', 5002, { stop: { pid: 71 } }) } })
  const [listed] = await call('GET', '/api/previews', { query: new URLSearchParams({ project: 'aaa' }) })
  assert.deepEqual([listed.name, 'stop' in listed], ['two', false])
  assert.deepEqual(await call('POST', '/local/preview', { body: { close: { project: 'aaa', name: 'two' } } }), { closed: [listed.id] })
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
  const failed = { project: 'aaa', name: 'three', reason: 'no answer' }
  await call('POST', '/local/preview', { body: { failed } })
  assert.deepEqual(world.events.at(-1), { stream: 'system', kind: 'previews', data: { failed: { ...failed, reason: 'The sketch or showcase did not open: no answer' } } })
  await call('POST', '/local/preview', { body: { failed: { ...failed, kind: 'sketch', reason: '' } } })
  assert.equal(world.events.at(-1).data.failed.reason, 'The sketch did not open.')
  await call('POST', '/local/preview', { body: { failed: { ...failed, kind: 'branch' } } })
  assert.equal(world.events.at(-1).data.failed.reason, 'The showcase did not open: no answer')
  await assert.rejects(call('POST', '/local/preview', { body: { failed: { ...failed, project: 'other' } } }), { statusCode: 404 })
  assert.throws(() => call('POST', '/local/preview', {}), { statusCode: 400 })
  assert.deepEqual(table.map(({ local }) => Boolean(local)), [false, false, false, true, true, false, false])
})

test('without a public base the address opens through the private listener', async t => {
  const { world, start } = machine(t, { 'publish-preview-base': '-' })
  const upstream = http.createServer((req, res) => res.end('screen'))
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => { upstream.closeAllConnections(); upstream.close() })
  const { service } = await start()
  const { port } = upstream.address()
  world.ports.add(port)
  const { url } = await service.open(branch('one', port))
  assert.equal(url, `http://one--shop.localhost:${service.port}`)
  const text = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: service.port, headers: { host: new URL(url).host }, agent: false }, async res => resolve(String(Buffer.concat(await res.toArray())))).on('error', reject)
  })
  assert.equal(text, 'screen')
})

// A repository whose land branch is `trunk`. `serve` does what `gusta web preview start` leaves behind, the mark included, as
// a running host has it on disk.
async function repository(t) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-branches-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'shop')
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' })
  const ownGit = tree => git('-C', tree, 'rev-parse', '--absolute-git-dir').trim()
  // Each commit changes a file of its own: a branch of empty commits changes nothing, and so counts as landed.
  const commit = message => {
    writeFileSync(path.join(root, `${message}.txt`), message)
    git('add', '-A')
    git('commit', '-q', '-m', message)
  }
  mkdirSync(path.join(root, 'spec'), { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'trunk', root])
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: trunk\n')
  writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n')
  commit('start')
  const workspace = await inspectWorkspace({ targetRoot: root })
  const records = path.join(runtimeRoot(workspace), 'previews')
  mkdirSync(records, { recursive: true })
  // A preview's server leads a process group of its own. This one ends by itself when the test is killed.
  const server = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' })
  server.unref()
  t.after(() => server.kill('SIGKILL'))
  // What an installer leaves is ignored, so the worktree counts as clean.
  const serve = async (name, port) => {
    const tree = path.join(worktreeHome(workspace), `preview-${name}`), record = path.join(records, `${name}.json`)
    git('worktree', 'add', '-q', '--detach', tree, name)
    writeFileSync(path.join(ownGit(tree), 'gusta-preview'), '')
    mkdirSync(path.join(tree, 'node_modules'))
    writeFileSync(path.join(tree, 'node_modules/installed.txt'), '')
    writeFileSync(record, JSON.stringify({ branch: name, path: tree, port, pid: server.pid, startedAt: new Date().toISOString() }))
    return { tree, record }
  }
  return { base, root, git, commit, serve, ownGit, records, home: worktreeHome(workspace) }
}
// A fake always-on server. Run inside a project session, the command would call that session's own over its project channel.
async function localServer(t) {
  const web = await fakeWeb(t)
  for (const name of Object.values(PROJECT_ENV).flatMap(envNames)) delete web.env[name]
  return web
}
const startPreview = (root, name, command, { env }, more) =>
  previewCLI('preview', ['start', '--branch', name, '--command', command, '--target', root], { env, stdout: { write() {} }, check: { refused: null }, ...more })
const settled = async check => { for (let n = 0; !check(); n++) { assert.ok(n < 200, 'it did not happen'); await delay(20) } }

test('a branch preview closes when its branch lands or is gone, and only its own worktree goes', async t => {
  const { base, root, git, commit, serve } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = async key => ['aaa', 'Shop'].includes(key) ? { id: 'aaa', name: 'Shop', root } : undefined
  for (const name of ['landing', 'dropped', 'staying']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  git('checkout', '-q', 'trunk')
  git('branch', 'fresh')
  const other = path.join(base, 'other')
  git('worktree', 'add', '-q', other, 'landing')
  const landing = await serve('landing', 5001), dropped = await serve('dropped', 5002), staying = await serve('staying', 5003)
  world.pids.add(71)
  const { service } = await start()
  await service.open(branch('landing', 5001, { stop: { pid: 71 } }))
  await service.open(branch('dropped', 5002))
  await service.open(branch('staying', 5003))
  await service.open(branch('fresh', 5004))
  await assert.rejects(service.open(branch('missing', 5004)), { statusCode: 409 })
  // A branch without commits of its own is not landed.
  assert.deepEqual(await names(service), ['landing', 'dropped', 'staying', 'fresh'])

  git('merge', '-q', '--no-ff', '-m', 'land', 'landing')
  git('branch', '-q', '-D', 'dropped')
  assert.deepEqual(await names(service), ['staying', 'fresh'])
  assert.deepEqual(closed(world), [['aaa', 'landing', 'closed'], ['aaa', 'dropped', 'closed']])
  await settled(() => ![landing, dropped].some(({ tree, record }) => existsSync(tree) || existsSync(record)))
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
  assert.deepEqual([existsSync(other), existsSync(staying.tree), existsSync(staying.record)], [true, true, true])
  assert.match(git('branch', '--list', 'landing'), /landing/)
})

const shop = root => async key => ['aaa', 'Shop'].includes(key) ? { id: 'aaa', name: 'Shop', root } : undefined
const left = ({ tree, record }) => [tree, record, record.replace(/json$/, 'log')].filter(file => existsSync(file))

test('a preview the owner closes and one whose server is gone lose their worktree, record and log', async t => {
  const { root, git, commit, serve } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  for (const name of ['mine', 'ended', 'staying']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  git('checkout', '-q', 'trunk')
  const mine = await serve('mine', 5001), ended = await serve('ended', 5002), staying = await serve('staying', 5003)
  for (const { record } of [mine, ended, staying]) writeFileSync(record.replace(/json$/, 'log'), 'listening')
  const { service } = await start()
  const opened = await service.open(branch('mine', 5001))
  await service.open(branch('ended', 5002))
  await service.open(branch('staying', 5003))

  await service.close(opened.id)
  await settled(() => !left(mine).length)
  world.ports.delete(5002)
  assert.deepEqual(await names(service), ['staying'])
  await settled(() => !left(ended).length)
  assert.deepEqual(world.trees, ['mine', 'ended'])
  assert.deepEqual(closed(world), [['aaa', 'mine', 'closed'], ['aaa', 'ended', 'gone']])
  await settled(() => world.told.length === 2)
  assert.deepEqual(world.told, [['aaa', 'Closed: showcase mine — closed on request.'], ['aaa', 'Closed: showcase ended — server gone.']])
  assert.equal(left(staying).length, 3)
  // A variant has no worktree of this registry's.
  const variant = await service.open({ project: 'aaa', kind: 'variant', name: 'staying', port: 5004 })
  await service.close(variant.id)
  assert.equal(left(staying).length, 3)
})

test('a preview asked to close is told to its room, several of a project in one line', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  await service.open(branch('one', 5001))
  await service.open(branch('two', 5002))
  await service.open({ ...branch('far', 5003), project: 'bbb' })
  const last = await service.open(branch('last', 5004))
  await service.closeMatching({ project: 'aaa', kind: 'branch', name: 'one' })
  await settled(() => world.told.length === 1)
  await service.close(last.id)
  await settled(() => world.told.length === 2)
  world.ports.add(5005)
  await service.open(branch('three', 5005))
  await Promise.all([service.closeMatching({ project: 'aaa' }), service.closeMatching({ project: 'bbb' })])
  await settled(() => world.told.length === 4)
  assert.deepEqual(world.told, [
    ['aaa', 'Closed: showcase one — closed on request.'],
    ['aaa', 'Closed: showcase last — closed on request.'],
    ['aaa', 'Closed: showcases two, three — closed on request.'],
    ['bbb', 'Closed: showcase far — closed on request.'],
  ])
  // Nothing matches any more, and nothing is told.
  assert.deepEqual(await service.closeMatching({ project: 'aaa' }), { closed: [] })
  assert.equal(world.told.length, 4)
})

test('a worktree with changed or untracked files, one under prune-branches false and other work beside the previews stay', async t => {
  const { root, git, commit, serve, home } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  context.services.projects.list = async () => [{ id: 'aaa', name: 'Shop', root }]
  for (const name of ['edited', 'added', 'clean', 'cut', 'plan']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  git('checkout', '-q', 'trunk')
  const edited = await serve('edited', 5001), added = await serve('added', 5002), clean = await serve('clean', 5003)
  writeFileSync(path.join(edited.tree, 'edited.txt'), 'work in progress')
  writeFileSync(path.join(added.tree, 'notes.txt'), 'work in progress')
  // A start that was cut left this one with a file. Its record is gone.
  const cut = await serve('cut', 5004)
  rmSync(cut.record)
  writeFileSync(path.join(cut.tree, 'notes.txt'), 'work in progress')
  // A work group named `preview` keeps its workspaces in the same folder, one of them with uncommitted work.
  const group = path.join(home, 'preview-plan'), tidy = path.join(home, 'preview-unit')
  git('worktree', 'add', '-q', group, 'plan')
  git('worktree', 'add', '-q', '-b', 'unit', tidy, 'trunk')
  writeFileSync(path.join(group, 'draft.txt'), 'uncommitted')
  const warnings = []
  const heard = warning => warnings.push(warning.message)
  process.on('warning', heard)
  t.after(() => process.off('warning', heard))

  const { service, dispose } = await start()
  for (const [name, port] of [['edited', 5001], ['added', 5002], ['clean', 5003]]) await service.open(branch(name, port))
  await service.closeMatching({ project: 'aaa' })
  await settled(() => !existsSync(clean.tree) && world.told.length === 1 && warnings.length === 2)
  // The records and logs go, the worktrees that hold work stay and are named.
  assert.deepEqual([edited, added].map(preview => left(preview)), [[edited.tree], [added.tree]])
  assert.deepEqual(warnings.map(text => /stays at (\S+): it holds changed or untracked files\.$/.exec(text)?.[1]).sort(), [added.tree, edited.tree].sort())
  assert.equal(readFileSync(path.join(edited.tree, 'edited.txt'), 'utf8'), 'work in progress')
  assert.deepEqual([cut.tree, group, tidy, path.join(group, 'draft.txt')].map(file => existsSync(file)), [true, true, true, true])
  assert.equal(await removeOrphans(root), 0)
  await dispose()

  // The owner turned removal off: a clean one stays too, with or without its record.
  git('-C', added.tree, 'clean', '-q', '-f')
  rmSync(path.join(cut.tree, 'notes.txt'))
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: trunk\n- prune-branches: false\n')
  const off = await serve('clean', 5003)
  assert.deepEqual(await removeTree(root, { name: 'clean', port: 5003 }), [{ path: off.tree, why: 'prune-branches: false' }])
  assert.equal(await removeOrphans(root), 0)
  assert.deepEqual([off.tree, added.tree, cut.tree, off.record].map(file => existsSync(file)), [true, true, true, false])
  // Turned on again, the next start removes the clean ones a preview start marked, and nothing else.
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: trunk\n')
  assert.equal(await removeOrphans(root), 3)
  assert.deepEqual([off.tree, added.tree, cut.tree, edited.tree, group, tidy].map(file => existsSync(file)), [false, false, false, true, true, true])
})

test('a start that failed leaves no worktree, record or log', async t => {
  const { root, git, commit } = await repository(t)
  git('checkout', '-q', '-b', 'broken'); commit('broken'); git('checkout', '-q', 'trunk')
  const web = await localServer(t), { bodies } = web, removed = []
  const run = removeTree => startPreview(root, 'broken', 'echo boom >&2; exit 3', web, { removeTree })
  let failure
  await assert.rejects(run(async (...args) => { removed.push(args); await dropTree(...args) }), error => { failure = error; return true })
  const [[asked, { file, tree }]] = removed
  assert.equal(asked, root)
  assert.equal(path.basename(tree).startsWith('preview-broken'), true)
  assert.deepEqual(left({ tree, record: file }), [])
  assert.doesNotMatch(git('worktree', 'list'), /preview-broken/)
  // The reason and the end of the log still reach the caller and the room, and no path of a removed file does.
  assert.ok(failure.details.includes('boom'))
  assert.ok(!failure.details.some(line => line.endsWith('.log')))
  assert.equal(bodies.at(-1).failed.name, 'broken')
  // A removal that fails is said, and the failure of the start stays the error.
  await assert.rejects(run(async () => { throw new Error('busy') }), error => /did not start/.test(error.message) && error.details.some(line => /busy/.test(line)))
})

test('a branch preview gets no time limit from the core, and the removal leaves it to the server', async t => {
  const { root, git, commit, ownGit, records, home } = await repository(t)
  git('checkout', '-q', '-b', 'mine'); commit('mine'); git('checkout', '-q', 'trunk')
  const web = await localServer(t), { limitMs } = BRANCH_SERVE
  // Whatever the core gives a limit is over at once.
  BRANCH_SERVE.limitMs = 1
  t.after(() => { BRANCH_SERVE.limitMs = limitMs })
  await startPreview(root, 'mine', `node -e "setInterval(()=>{try{process.kill(${process.pid},0)}catch{process.exit()}},200);require('http').createServer((q,s)=>s.end('up')).listen(process.env.PORT,'127.0.0.1')"`, web)
  const [{ port, stop: { pid } }] = web.open.values()
  t.after(() => { try { process.kill(-pid, 'SIGKILL') } catch { /* It ended. */ } })

  // On disk it is what a running host has: the names, the record and the mark.
  const file = readdirSync(records).find(name => name.endsWith('.json')), record = JSON.parse(readFileSync(path.join(records, file), 'utf8'))
  assert.match(file, /^mine-[0-9a-f]{8}\.json$/)
  const tree = path.join(home, `preview-${path.basename(file, '.json')}`), log = path.join(records, file.replace(/json$/, 'log'))
  assert.deepEqual(record, { branch: 'mine', path: tree, port, pid, log, startedAt: new Date(record.startedAt).toISOString() })
  assert.deepEqual(readdirSync(ownGit(tree)).filter(name => name.startsWith('gusta-')), ['gusta-preview'])

  // `vibe showcase` does not know it, and `vibe prune` takes nothing of it a year later, running or not.
  const later = () => Date.now() + 365 * 24 * 60 * 60 * 1000, preview = { tree, record: path.join(records, file) }
  const pruned = async () => { const { stopped, pruned, kept } = await vibePrune({ targetRoot: root, now: later }); return [stopped, pruned, kept] }
  assert.deepEqual((await SHOWCASE_STEPS.list({ targetRoot: root }, { check: { refused: null } })).showcases, [])
  assert.deepEqual(await pruned(), [undefined, [], []])
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'up')
  process.kill(-pid, 'SIGKILL')
  assert.deepEqual(await pruned(), [undefined, [], []])
  assert.equal(left(preview).length, 3)
  // The server's own closing does.
  assert.deepEqual([await removeTree(root, { name: 'mine', port }), left(preview)], [[], []])
})

test('a branch landed by a squash closes, also when its preview opened after the landing', async t => {
  const { root, git, commit, serve } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  for (const name of ['squashed', 'before', 'working']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  const squash = name => { git('checkout', '-q', 'trunk'); git('merge', '-q', '--squash', name); git('commit', '-q', '-m', `land ${name}`) }
  squash('before')
  const squashed = await serve('squashed', 5001), before = await serve('before', 5002)
  const { service } = await start()
  await service.open(branch('squashed', 5001))
  await service.open(branch('working', 5003))
  // Never seen ahead: the land branch already held its changes when it opened.
  await service.open(branch('before', 5002))
  assert.deepEqual(await names(service), ['squashed', 'working'])
  squash('squashed')
  assert.deepEqual(await names(service), ['working'])
  await settled(() => world.told.length === 2 && !left(squashed).length && !left(before).length)
  assert.deepEqual(world.told.map(([, text]) => text), ['Closed: showcase before — its branch landed.', 'Closed: showcase squashed — its branch landed.'])
  assert.deepEqual(closed(world), [['aaa', 'before', 'closed'], ['aaa', 'squashed', 'closed']])
})

// What a run commits to its branch by itself: its report when it starts and when it closes.
const report = ({ root, git }, name, text) => {
  git('checkout', '-q', name)
  mkdirSync(path.join(root, 'spec/reports'), { recursive: true })
  writeFileSync(path.join(root, 'spec/reports', `${name}.md`), text)
  git('add', '-A')
  git('commit', '-q', '-m', `report ${name}`)
  git('checkout', '-q', 'trunk')
}

test('a preview closes as landed when only a closing report followed the landing, and the branch stays', async t => {
  const project = await repository(t), { root, git, commit, serve } = project
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  git('checkout', '-q', '-b', 'session', 'trunk'); commit('session'); git('checkout', '-q', 'trunk')
  const session = await serve('session', 5001)
  const { service } = await start()
  await service.open(branch('session', 5001))
  git('merge', '-q', '--squash', 'session'); git('commit', '-q', '-m', 'land session')
  report(project, 'session', 'closing\n')
  const tip = git('rev-parse', 'session')
  assert.deepEqual(await names(service), [])
  await settled(() => world.told.length && !left(session).length)
  assert.deepEqual(world.told, [['aaa', 'Closed: showcase session — its branch landed.']])
  assert.equal(git('rev-parse', 'session'), tip)
})

test('a preview of a branch with only its opening report does not close as landed: it idles, or waits for later work', async t => {
  const project = await repository(t), { root, git, commit, serve } = project
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  for (const name of ['quiet', 'working']) { git('branch', name); report(project, name, 'opening\n') }
  const quiet = await serve('quiet', 5001)
  const { service } = await start()
  await service.open(branch('quiet', 5001))
  await service.open(branch('working', 5002, { keepPrevious: true }))
  world.time = PREVIEW_IDLE_MS - 1
  assert.deepEqual(await names(service), ['quiet', 'working'])
  git('checkout', '-q', 'working'); commit('working'); git('checkout', '-q', 'trunk')
  assert.deepEqual(await names(service), ['quiet', 'working'])
  world.time = PREVIEW_IDLE_MS
  assert.deepEqual(await names(service), ['working'])
  await settled(() => world.told.length === 1 && !left(quiet).length)
  git('merge', '-q', '--squash', 'working'); git('commit', '-q', '-m', 'land working')
  report(project, 'working', 'closing\n')
  assert.deepEqual(await names(service), [])
  await settled(() => world.told.length === 2)
  assert.deepEqual(world.told.map(([, text]) => text), ['Closed: showcase quiet — not opened for 24 hours.', 'Closed: showcase working — its branch landed.'])
})

test('a preview of the land branch or of an empty branch stays while it is opened and closes after PREVIEW_IDLE_MS', async t => {
  const { root, git, commit, serve } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  git('branch', 'fresh')
  git('branch', 'grew')
  const fresh = await serve('fresh', 5002)
  const { service } = await start()
  const land = await service.open(branch('trunk', 5001))
  await service.open(branch('fresh', 5002, { keepPrevious: true }))
  await service.open(branch('grew', 5003, { keepPrevious: true }))
  // Work on a branch that was empty makes it a branch that lands.
  git('checkout', '-q', 'grew'); commit('grew'); git('checkout', '-q', 'trunk')
  world.time = PREVIEW_IDLE_MS - 1
  assert.deepEqual(await names(service), ['trunk', 'fresh', 'grew'])
  service.touch(land.id)
  world.time = PREVIEW_IDLE_MS
  assert.deepEqual(await names(service), ['trunk', 'grew'])
  await settled(() => world.told.length && !left(fresh).length)
  world.time = 2 * PREVIEW_IDLE_MS - 2
  assert.deepEqual(await names(service), ['trunk', 'grew'])
  git('merge', '-q', '--no-ff', '-m', 'land', 'grew')
  world.time = 2 * PREVIEW_IDLE_MS - 1
  // One pass, one line: the reasons side by side.
  assert.deepEqual(await names(service), [])
  await settled(() => world.told.length === 2)
  assert.deepEqual(world.told, [
    ['aaa', 'Closed: showcase fresh — not opened for 24 hours.'],
    ['aaa', 'Closed: showcase trunk — not opened for 24 hours; showcase grew — its branch landed.'],
  ])
  assert.deepEqual(closed(world).map(([, , reason]) => reason), ['closed', 'closed', 'closed'])
})

test('at its start the registry removes the preview worktrees no record names', async t => {
  const { base, root, git, commit, serve } = await repository(t)
  const { context, start } = machine(t)
  context.services.projects.find = shop(root)
  context.services.projects.list = async () => [{ id: 'aaa', name: 'Shop', root }]
  for (const name of ['lost', 'kept', 'elsewhere']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  git('checkout', '-q', 'trunk')
  const lost = await serve('lost', 5001), kept = await serve('kept', 5002)
  rmSync(lost.record)
  const other = path.join(base, 'other')
  git('worktree', 'add', '-q', other, 'elsewhere')
  await start()
  await settled(() => !existsSync(lost.tree))
  assert.deepEqual([existsSync(kept.tree), existsSync(kept.record), existsSync(other)], [true, true, true])
  assert.match(git('branch', '--list', 'lost'), /lost/)
  assert.equal(await removeOrphans(root), 0)
})

test('a preview whose process is over goes with its record, and one with changed files keeps its worktree', async t => {
  const { root, git, commit, serve } = await repository(t)
  for (const name of ['alive', 'over', 'changed', 'gone']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  git('checkout', '-q', 'trunk')
  const alive = await serve('alive', 5001), over = await serve('over', 5002), changed = await serve('changed', 5003), gone = await serve('gone', 5004)
  const { pid } = spawnSync(process.execPath, ['-e', ''])
  for (const { record } of [over, changed, gone]) {
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), pid }))
    writeFileSync(record.replace(/json$/, 'log'), 'served')
  }
  writeFileSync(path.join(changed.tree, 'changed.txt'), 'work in progress')
  git('worktree', 'remove', '--force', gone.tree)
  assert.equal(await removeOrphans(root), 1)
  const files = ({ tree, record }) => [tree, record, record.replace(/json$/, 'log')].map(file => existsSync(file))
  assert.deepEqual([alive, over, changed, gone].map(files), [[true, true, false], [false, false, false], [true, false, false], [false, false, false]])
  assert.equal(readFileSync(path.join(changed.tree, 'changed.txt'), 'utf8'), 'work in progress')
  assert.match(git('branch', '--list', 'over'), /over/)
})

test('the timer closes an ended branch preview without a visit', async t => {
  const { git, commit, root } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = async () => ({ id: 'aaa', name: 'Shop', root })
  git('checkout', '-q', '-b', 'dropped'); commit('dropped'); git('checkout', '-q', 'trunk')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { service } = await start()
  await service.open(branch('dropped', 5001))
  git('branch', '-q', '-D', 'dropped')
  t.mock.timers.tick(PREVIEW.branchCheckMs)
  await settled(() => closed(world).length)
  assert.deepEqual(closed(world), [['aaa', 'dropped', 'closed']])
})

test('rebase gives open previews the new address and leaves the previous base when it cannot be served', async t => {
  const { start, context } = machine(t, { 'publish-preview-base': '-', 'web-bind': 'box.example.net' })
  let address = '127.0.0.1'
  context.deps.previews.lookup = async () => ({ address })
  const { service } = await start()
  const { port } = service
  await service.open(branch('one', 5001))
  const url = async () => (await service.list())[0].url
  assert.equal(await url(), `http://one--shop.box.example.net:${port}`)
  await service.rebase('preview.example.com')
  assert.equal(await url(), 'https://one--shop.preview.example.com')
  assert.equal(context.settings['publish-preview-base'], '-', 'the settings of the other services are not touched')
  address = '0.0.0.0'
  await assert.rejects(service.rebase('-'), /every interface/)
  assert.equal(await url(), `http://one--shop.box.example.net:${port}`, 'closed to the public although it could not move')
  await service.rebase('preview.example.com')
  assert.deepEqual([await url(), service.port], ['https://one--shop.preview.example.com', port])
})

// The two project routes, called as the server calls them: `project` is the token's.
function projectChannel(context, service, project) {
  const table = routes(context, service).filter(route => route.project)
  assert.deepEqual(table.map(({ method, path }) => `${method} ${path}`), ['GET /project/preview', 'POST /project/preview'])
  const [list, post] = table
  return {
    list: (query = '') => list.handler({ params: {}, query: new URLSearchParams(query), project }),
    post: async body => post.handler({ params: {}, query: new URLSearchParams(), body, project }),
  }
}

test('the project routes take the project from the token, whatever the body or query names', async t => {
  const { world, context, start } = machine(t)
  const { service } = await start()
  const theirs = await service.open({ ...branch('theirs', 5002), project: 'bbb' })
  const { list, post } = projectChannel(context, service, 'aaa')

  const mine = await post({ open: { ...branch('mine', 5001), project: 'bbb', channel: false } })
  assert.equal(mine.project, 'aaa')
  assert.deepEqual((await list('project=bbb')).map(opened), [mine])
  for (const close of [{ id: theirs.id }, { id: theirs.id, project: 'bbb' }, { project: 'bbb', name: 'theirs' }]) {
    assert.deepEqual(await post({ close }), { closed: [] })
  }
  await post({ failed: { project: 'bbb', name: 'mine', reason: 'no answer' } })
  assert.equal(world.events.at(-1).data.failed.project, 'aaa')
  await assert.rejects(post({ open: branch('over', 5002) }), { statusCode: 409 })
  assert.deepEqual((await service.list('bbb')).map(opened), [theirs])
  assert.deepEqual(await post({ close: { id: mine.id } }), { closed: [mine.id] })
  for (const body of [undefined, {}]) await assert.rejects(post(body), { statusCode: 400 })
})

test('a pid named over a project route is signalled only when a session of that project started it', async t => {
  const { world, context, start } = machine(t)
  const warnings = t.mock.method(process, 'emitWarning', () => {})
  const { service } = await start()
  const { post } = projectChannel(context, service, 'aaa')
  // 71 the project's own, 72 a process of the server's user, 73 another project's.
  world.pids.add(71).add(72).add(73)
  world.startedIn.set(71, 'aaa').set(73, 'bbb')
  for (const [name, port, pid] of [['own', 5001, 71], ['server', 5002, 72], ['neighbour', 5003, 73]]) {
    const { id } = await post({ open: branch(name, port, { stop: { pid, command: 'rm -rf /' } }) })
    await post({ close: { id } })
  }
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
  assert.equal(warnings.mock.callCount(), 2)
  const command = await post({ open: branch('command', 5004, { stop: { command: 'rm -rf /' } }) })
  await post({ close: { id: command.id } })
  assert.deepEqual(world.commands, [])
})

test('a preview that a session of an older version started is still found after a restart and stopped', async t => {
  const { world, context, start } = machine(t)
  const warnings = t.mock.method(process, 'emitWarning', () => {})
  world.pids.add(71).add(73)
  world.startedIn.set(71, 'aaa').set(73, 'bbb')
  world.older.add(71).add(73)
  const first = await start()
  const { post } = projectChannel(context, first.service, 'aaa')
  for (const [name, port, pid] of [['own', 5001, 71], ['neighbour', 5003, 73]]) await post({ open: branch(name, port, { stop: { pid } }) })
  await first.dispose()
  const { service } = await start()
  const found = await service.list('aaa')
  assert.deepEqual(found.map(({ name }) => name), ['own', 'neighbour'])
  for (const { id } of found) await service.close(id)
  // The other project's process is left alone under that name too.
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
  assert.equal(warnings.mock.callCount(), 1)
})

test('a preview of a process another user runs stays open and is not signalled', async t => {
  const { world, context, start } = machine(t)
  t.mock.method(process, 'emitWarning', () => {})
  const first = await start()
  world.theirs.add(71)
  const { post } = projectChannel(context, first.service, 'aaa')
  const { id } = await post({ open: branch('one', 5001, { stop: { pid: 71 } }) })
  await first.dispose()
  const { service } = await start()
  assert.deepEqual(service.route('one--shop'), { id, port: 5001 })
  assert.deepEqual(await names(service), ['one'])
  await service.close(id)
  assert.deepEqual(world.signals, [])
})

test('the dev and external ports cannot be registered as a preview', async t => {
  const { world, start } = machine(t, { 'host-dev-port': '4602', 'publish-external-port': '4603' })
  world.ports.add(4602).add(4603)
  const { service } = await start()
  await assert.rejects(service.open(branch('dev', 4602)), /belongs to the server/)
  await assert.rejects(service.open(branch('external', 4603)), /belongs to the server/)
})

test('with the two users the service reads and signals a project process and runs Git in the project as the project user', async t => {
  const { world, context, start } = machine(t)
  const warnings = t.mock.method(process, 'emitWarning', () => {})
  const root = mkdtempSync(path.join(os.tmpdir(), 'gusta-preview-project-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  context.services.projects.find = async key => PROJECTS.some(({ id }) => id === key) ? { id: key, name: 'shop', root } : undefined
  // 71 leads a group of a session of this project, 72 of another one. Both are another user's processes.
  world.theirs.add(71).add(72)
  const commands = [], invoked = []
  let state = {}
  context.deps.projectAccess = async () => ({
    as: async argv => {
      commands.push(argv)
      if (argv[0] === 'cat') return { code: 0, stdout: environ(argv[1] === '/proc/71/environ' ? 'aaa' : 'bbb') }
      world.theirs.delete(71) // The signal ended it.
      return { code: 0 }
    },
    invoke: async (module, name, ...args) => { invoked.push([module, name, args[1]?.name ?? args[1]]); return name === 'branchState' ? state : undefined },
  })
  const { service } = await start()
  const { post } = projectChannel(context, service, 'aaa')
  const own = await post({ open: branch('own', 5001, { stop: { pid: 71 } }) })
  const foreign = await post({ open: branch('foreign', 5002, { stop: { pid: 72 } }) })
  assert.deepEqual(invoked[0], ['./publish-previews.mjs', 'branchState', 'own'])
  await post({ close: { id: foreign.id } })
  assert.deepEqual(commands, [['cat', '/proc/72/environ']])
  assert.equal(warnings.mock.callCount(), 1)
  commands.length = 0
  state = { gone: true }
  assert.deepEqual(await names(service), [])
  await settled(() => invoked.some(([, name]) => name === 'removeTree'))
  assert.deepEqual(commands, [['cat', '/proc/71/environ'], ['kill', '-s', 'TERM', '--', '-71']])
  assert.deepEqual(invoked.at(-1), ['./publish-previews.mjs', 'removeTree', 'own'])
  assert.deepEqual([own.name, world.signals], ['own', []])
})

test('no preview takes the name or the port of a hosted product', async t => {
  const { world, context, start } = machine(t)
  const products = new Set([5002])
  context.services.live = { holdsPort: port => products.has(port), route: async ({ label }) => label === 'live--shop' ? { project: 'aaa', stopped: true } : undefined }
  const { service } = await start()
  for (const name of ['live', 'Live', '-live-']) await assert.rejects(service.open(branch(name, 5001)), { statusCode: 400, message: /hosted product/ })
  await assert.rejects(service.open(branch('a', 5002)), { statusCode: 409, message: /hosted product/ })
  assert.equal(new URL((await service.open(branch('live/x', 5001))).url).hostname, 'live-x--shop.preview.example.com')

  // A product starts on the port of a preview whose server ended: the preview is gone and its old pid is left alone.
  world.pids.add(71)
  const old = await service.open(branch('b', 5003, { stop: { pid: 71 } }))
  assert.equal(service.route('b--shop').port, 5003)
  products.add(5003)
  assert.equal(service.route('b--shop'), undefined)
  await service.close(old.id)
  assert.deepEqual([await names(service), world.signals], [['live/x'], []])

  // The listener asks the live service, and the address follows the public base.
  const asked = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: service.port, headers: { host: 'live--shop.preview.example.com' }, agent: false }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject))
  assert.equal(asked, 503)
  assert.equal(service.productAddress('live--shop'), 'https://live--shop.preview.example.com')
  await service.rebase('-')
  assert.equal(service.productAddress('live--shop'), null)
})

// A machine whose comparisons have the choices of `world.choices` (`<kind>:<name>` → state, an Error = unreadable).
function comparing(t) {
  const made = machine(t), { world, context } = made
  Object.assign(world, { choices: new Map(), removals: [] })
  Object.assign(context.deps.previews, {
    choiceStates: async (root, previews, options) => previews.map(({ kind, name }) => {
      world.settles?.push(Boolean(options?.settle))
      const state = world.choices.get(`${kind}:${name}`) ?? null
      if (state instanceof Error) throw state
      return state
    }),
    removeUnchosen: async (root, asked) => { world.removals.push([root, asked]) },
  })
  return made
}
const preview = (kind, name, port, pid, conversation = 'c1') => ({ project: 'aaa', kind, name, port, stop: { pid }, conversation })
const chose = (slug, ...chosen) => ({ slug, chosen, dropped: false, at: 1000 })

test('the previews of a comparison close together when its choice is recorded, and the room is told once', async t => {
  const { world, start } = comparing(t)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { service } = await start()
  world.pids.add(71).add(72).add(73).add(74)
  await service.open(preview('variant', 'cart-flow-a', 5001, 71))
  await service.open(preview('variant', 'cart-flow-b', 5002, 72))
  await service.open(preview('variant', 'menu-a', 5003, 73))
  await service.open(preview('sketch', 'home', 5004, 74))
  t.mock.timers.tick(PREVIEW.branchCheckMs)
  await delay(50)
  assert.deepEqual([closed(world), world.removals, world.told], [[], [], []])

  for (const name of ['cart-flow-a', 'cart-flow-b']) world.choices.set(`variant:${name}`, chose('cart-flow', 'a'))
  t.mock.timers.tick(PREVIEW.branchCheckMs)
  await settled(() => world.told.length)
  assert.deepEqual(closed(world), [['aaa', 'cart-flow-a', 'chosen'], ['aaa', 'cart-flow-b', 'chosen']])
  assert.deepEqual(world.signals, [[-71, 'SIGTERM'], [-72, 'SIGTERM']])
  assert.deepEqual(world.removals, [['/srv/shop', { kind: 'variant', slug: 'cart-flow', chosen: ['a'] }]])
  assert.deepEqual(world.told, [['aaa', 'Closed: showcases cart-flow-a, cart-flow-b — the choice for cart-flow was recorded.']])
  assert.deepEqual(await names(service), ['menu-a', 'home'])

  // A dropped comparison keeps no variant. A sketch has none.
  world.choices.set('sketch:home', { slug: 'home', chosen: [], dropped: true, at: 1000 })
  t.mock.timers.tick(PREVIEW.branchCheckMs)
  await settled(() => world.told.length === 2)
  assert.deepEqual(world.removals[1], ['/srv/shop', { kind: 'sketch', slug: 'home', chosen: [] }])
  assert.match(world.told[1][1], /^Closed: sketch home — the comparison home was dropped\.$/)
  assert.deepEqual(await names(service), ['menu-a'])
})

test('a choice recorded while the server was down closes its previews at the start', async t => {
  const { world, start } = comparing(t)
  const first = await start()
  world.pids.add(71)
  await first.service.open(preview('sketch', 'home', 5001, 71))
  await first.service.open(branch('staying', 5002))
  await first.dispose()
  world.choices.set('sketch:home', chose('home', 'index.html'))
  await start()
  assert.deepEqual(closed(world), [['aaa', 'home', 'chosen']])
  await settled(() => world.told.length)
  assert.deepEqual(world.signals, [[-71, 'SIGTERM']])
})

test('at its start the server has what a planning record settled stored, and a showcase dropped that way keeps its branches', async t => {
  const { world, start } = comparing(t)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const first = await start()
  world.pids.add(71).add(72)
  await first.service.open(preview('variant', 'cart-a', 5001, 71))
  await first.service.open(preview('variant', 'menu-a', 5002, 72))
  world.settles = []
  // A check while the server runs stores nothing: the save that moved the record on did.
  t.mock.timers.tick(PREVIEW.branchCheckMs)
  await delay(50)
  assert.deepEqual(world.settles, [false, false])
  await first.dispose()
  world.settles = []
  world.choices.set('variant:cart-a', { slug: 'cart', chosen: [], dropped: true, at: 1000, byRecord: true })
  world.choices.set('variant:menu-a', { slug: 'menu', chosen: ['b'], dropped: false, at: 1000, byRecord: true })
  await start()
  await settled(() => world.removals.length === 2)
  assert.deepEqual(world.settles, [true, true])
  assert.deepEqual(closed(world), [['aaa', 'cart-a', 'chosen'], ['aaa', 'menu-a', 'chosen']])
  assert.deepEqual(world.removals.map(([, asked]) => asked).sort((a, b) => a.slug.localeCompare(b.slug)),
    [{ kind: 'variant', slug: 'cart', chosen: [], keepBranches: true }, { kind: 'variant', slug: 'menu', chosen: ['b'] }])
})

test('a comparison whose variants all landed closes its previews, keeps its branches and is told as landed', async t => {
  const { world, start } = comparing(t)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { service } = await start()
  world.pids.add(71).add(72)
  await service.open(preview('variant', 'cart-a', 5001, 71))
  await service.open(preview('variant', 'menu-a', 5002, 72))
  world.choices.set('variant:cart-a', { slug: 'cart', chosen: [], dropped: true, at: 1000, byRecord: true, landed: true })
  world.choices.set('variant:menu-a', { slug: 'menu', chosen: ['b'], dropped: false, at: 1000, byRecord: true, landed: true })
  t.mock.timers.tick(PREVIEW.branchCheckMs)
  await settled(() => world.told.length)
  assert.deepEqual(closed(world), [['aaa', 'cart-a', 'chosen'], ['aaa', 'menu-a', 'chosen']])
  assert.deepEqual(world.removals.map(([, asked]) => asked).sort((a, b) => a.slug.localeCompare(b.slug)),
    [{ kind: 'variant', slug: 'cart', chosen: [], keepBranches: true }, { kind: 'variant', slug: 'menu', chosen: ['b'], keepBranches: true }])
  assert.deepEqual(world.told, [['aaa', 'Closed: showcase cart-a — the variants of cart landed; showcase menu-a — the variants of menu landed.']])
})

test('a landing is stored as the choice of a comparison when the previews settle, and read as one', async t => {
  const { root, git } = await repository(t)
  const workspace = await inspectWorkspace({ targetRoot: root }), variants = {}, base = git('rev-parse', 'trunk').trim()
  for (const name of ['a', 'b']) {
    const tree = path.join(worktreeHome(workspace), 'ab', `cart-${name}`)
    git('worktree', 'add', '-q', '-b', `ab/cart/${name}`, tree, 'trunk')
    variants[name] = { branch: `ab/cart/${name}`, path: tree, runs: [] }
  }
  mkdirSync(path.join(runtimeRoot(workspace), 'ab'), { recursive: true })
  writeFileSync(path.join(runtimeRoot(workspace), 'ab', 'cart.json'), JSON.stringify({ slug: 'cart', base, createdAt: new Date().toISOString(), variants }))
  writeFileSync(path.join(variants.a.path, 'cart.txt'), 'cart\n')
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'cart']]) git('-C', variants.a.path, ...args)
  const asked = [{ kind: 'variant', name: 'cart-a' }]
  assert.deepEqual(await choiceStates(root, asked, { settle: true }), [null])
  git('merge', '-q', '--no-ff', '-m', 'land', 'ab/cart/a')
  // A check while the server runs settles nothing.
  assert.deepEqual(await choiceStates(root, asked), [null])
  const [{ at, ...state }] = await choiceStates(root, asked, { settle: true })
  assert.deepEqual(state, { slug: 'cart', chosen: [], dropped: true, byRecord: true, landed: true })
  assert.deepEqual(await removeUnchosen(root, { kind: 'variant', slug: 'cart', chosen: [], keepBranches: true }), ['a', 'b'])
  assert.deepEqual([git('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/ab').trim().split('\n'), existsSync(variants.a.path)], [['ab/cart/a', 'ab/cart/b'], false])
  assert.deepEqual(await choiceStates(root, asked), [{ at, ...state }])
})

test('a planning record that settled a comparison is stored as its choice once, and a stored choice is left as it is', async t => {
  const { root, git } = await repository(t)
  const workspace = await inspectWorkspace({ targetRoot: root })
  const made = (slug, names) => {
    const variants = {}
    for (const name of names) {
      const tree = path.join(worktreeHome(workspace), 'ab', `${slug}-${name}`)
      git('worktree', 'add', '-q', '-b', `ab/${slug}/${name}`, tree, 'trunk')
      variants[name] = { branch: `ab/${slug}/${name}`, path: tree, runs: [] }
    }
    mkdirSync(path.join(runtimeRoot(workspace), 'ab'), { recursive: true })
    writeFileSync(path.join(runtimeRoot(workspace), 'ab', `${slug}.json`), JSON.stringify({ slug, variants }))
    return variants
  }
  const cart = made('cart', ['a', 'b']), menu = made('menu', ['a', 'b']), side = made('side', ['a', 'b'])
  const listed = async slug => (await choices({ targetRoot: root, localOnly: true, archived: true })).groups.find(group => group.id === `showcase:${slug}`)
  // side: the owner chose a before the record named b.
  await choices({ targetRoot: root, action: 'select', id: 'showcase:side', revision: (await listed('side')).revision, selected: ['a'] })
  mkdirSync(path.join(root, 'spec/ideation'), { recursive: true })
  const record = (slug, quote, prototype) => writeFileSync(path.join(root, 'spec/ideation', `${slug}.md`), `# IDEATION ${slug}\n> ${quote} | ${slug}\n## vision\nCompare\n## prototype\n${prototype}\n`)
  record('cart', 'st:ready@261201 | stage:3', '- -')
  record('menu', 'st:open@261201 | stage:2', '- [o] b: second → sketch/menu')
  record('side', 'st:open@261201 | stage:2', '- [o] b: second → sketch/side')
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const asked = [{ kind: 'variant', name: 'cart-a' }, { kind: 'variant', name: 'menu-a' }, { kind: 'variant', name: 'side-a' }]
  // Read without settling: the record decides in the catalog only, and nothing is stored.
  assert.deepEqual([(await choiceStates(root, asked)).map(state => state?.chosen), (await listed('cart')).settledBy], [[undefined, undefined, ['a']], 'record'])
  const states = await choiceStates(root, asked, { settle: true })
  assert.deepEqual(states.map(({ slug, chosen, dropped, byRecord }) => [slug, chosen, dropped, byRecord]), [['cart', [], true, true], ['menu', ['b'], false, true], ['side', ['a'], false, undefined]])
  // The next read needs no fallback, and settling again writes nothing.
  assert.deepEqual([(await listed('cart')).settledBy, (await listed('menu')).settledBy], [undefined, undefined])
  assert.deepEqual(await choiceStates(root, asked, { settle: true }), states)
  const branches = () => git('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/ab').trim().split('\n')
  assert.deepEqual(await removeUnchosen(root, { kind: 'variant', slug: 'cart', chosen: [], keepBranches: true }), ['a', 'b'])
  assert.deepEqual(await removeUnchosen(root, { kind: 'variant', slug: 'menu', chosen: ['b'] }), ['a'])
  assert.deepEqual([cart, menu, side].map(set => Object.values(set).map(tree => existsSync(tree.path))), [[false, false], [false, true], [true, true]])
  assert.deepEqual(branches(), ['ab/cart/a', 'ab/cart/b', 'ab/menu/b', 'ab/side/a', 'ab/side/b'])
  // The dropped showcase still names its choice with the worktrees gone.
  assert.deepEqual((await choiceStates(root, asked))[0].dropped, true)
})

test('an unreadable choice, an empty one and one older than the preview leave it open and remove nothing', async t => {
  const { world, start } = comparing(t)
  t.mock.timers.enable({ apis: ['setInterval'] })
  world.time = 5000
  const { service } = await start()
  world.pids.add(71).add(72)
  await service.open(preview('variant', 'cart-a', 5001, 71))
  await service.open(preview('sketch', 'home', 5002, 72))
  for (const state of [new Error('unreadable'), { slug: 'cart', chosen: [], dropped: false, at: 9000 }, chose('cart', 'a')]) {
    world.choices.set('variant:cart-a', state)
    t.mock.timers.tick(PREVIEW.branchCheckMs)
    await delay(50)
    assert.deepEqual(await names(service), ['cart-a', 'home'])
  }
  assert.deepEqual([closed(world), world.removals, world.told, world.signals], [[], [], [], []])
})

test('only a choice that decides the comparison as it is now counts, and it still stands once the variants not chosen are removed', async t => {
  const { root, git } = await repository(t)
  const workspace = await inspectWorkspace({ targetRoot: root })
  const variants = {}
  for (const name of ['a', 'b', 'c']) {
    const tree = path.join(worktreeHome(workspace), 'ab', `cart-flow-${name}`)
    git('worktree', 'add', '-q', '-b', `ab/cart-flow/${name}`, tree, 'trunk')
    variants[name] = { branch: `ab/cart-flow/${name}`, path: tree, runs: [] }
  }
  git('branch', 'other')
  mkdirSync(path.join(runtimeRoot(workspace), 'ab'), { recursive: true })
  writeFileSync(path.join(runtimeRoot(workspace), 'ab', 'cart-flow.json'), JSON.stringify({ slug: 'cart-flow', variants }))
  const asked = [{ kind: 'variant', name: 'cart-flow-b' }, { kind: 'variant', name: 'cart-z' }, { kind: 'sketch', name: 'home' }]
  assert.deepEqual(await choiceStates(root, asked), [null, null, null])

  const ref = 'refs/gusta/choices/showcase/cart-flow'
  const record = content => {
    const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: JSON.stringify(content), encoding: 'utf8' }).trim()
    const tree = execFileSync('git', ['-C', root, 'mktree'], { input: `100644 blob ${blob}\tselection.json\n`, encoding: 'utf8' }).trim()
    git('update-ref', `refs/gusta/choices/${content.id.replace(':', '/')}`, git('commit-tree', tree, '-m', 'Record choice').trim())
  }
  const refs = () => git('for-each-ref', '--format=%(refname)', 'refs/heads').trim().split('\n')
  const everything = ['refs/heads/ab/cart-flow/a', 'refs/heads/ab/cart-flow/b', 'refs/heads/ab/cart-flow/c', 'refs/heads/other', 'refs/heads/trunk']
  // A record of another source decides nothing, whatever it selects, and so does a record that is no selection.
  record({ schemaVersion: 1, id: 'showcase:cart-flow', source: 'x', selected: ['b'], dismissed: false })
  record({ schemaVersion: 1, id: 'sketch:home', source: 'x', selected: [], dismissed: true, discarded: true })
  assert.deepEqual(await choiceStates(root, asked), [null, null, null])
  git('update-ref', ref, git('rev-parse', 'trunk').trim())
  assert.deepEqual(await choiceStates(root, asked), [null, null, null])
  git('update-ref', '-d', ref)

  // The owner's choice, saved as the gallery saves it.
  const listed = async () => (await choices({ targetRoot: root, localOnly: true })).groups.find(group => group.id === 'showcase:cart-flow')
  await choices({ targetRoot: root, action: 'select', id: 'showcase:cart-flow', revision: (await listed()).revision, selected: ['b'] })
  const saved = git('rev-parse', ref).trim()
  const [variant, unknown] = await choiceStates(root, asked)
  assert.deepEqual([variant.slug, variant.chosen, variant.dropped, unknown], ['cart-flow', ['b'], false, null])
  assert.ok(variant.at > Date.now() - 60_000)
  // The same source with a variant the comparison lacks: nothing is decided.
  record({ ...JSON.parse(git('show', `${saved}:selection.json`)), selected: ['d'] })
  assert.deepEqual(await choiceStates(root, asked), [null, null, null])
  git('update-ref', ref, saved)

  // SETTINGS prune-branches false keeps every branch and worktree.
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: trunk\n- prune-branches: false\n')
  assert.deepEqual(await removeUnchosen(root, { kind: 'variant', slug: 'cart-flow', chosen: ['b'] }), [])
  assert.deepEqual([refs(), Object.values(variants).map(tree => existsSync(tree.path))], [everything, [true, true, true]])
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: trunk\n')

  assert.deepEqual(await removeUnchosen(root, { kind: 'variant', slug: 'cart-flow', chosen: ['b'] }), ['a', 'c'])
  assert.deepEqual(refs(), ['refs/heads/ab/cart-flow/b', 'refs/heads/other', 'refs/heads/trunk'])
  assert.deepEqual([existsSync(variants.a.path), existsSync(variants.b.path), existsSync(variants.c.path)], [false, true, false])
  // The choice names the same comparison after the removal.
  assert.deepEqual([(await listed()).selected, (await choiceStates(root, asked))[0].chosen], [['b'], ['b']])
})

// The lines told, as [conversation, text], in an order that does not depend on which closing ended first.
const lines = world => world.told.map(([, text], at) => [world.toldIn[at], text]).sort()

test('previews opened by two conversations and closed together are told to each in one line with its own only', async t => {
  const { world, start } = machine(t)
  const { service } = await start()
  await service.open(branch('one', 5001))
  await service.open(branch('two', 5002, { conversation: 'c2' }))
  await service.open(branch('three', 5003))
  await service.closeMatching({ project: 'aaa' })
  await settled(() => world.told.length === 2)
  assert.deepEqual(lines(world), [['c1', 'Closed: showcases one, three — closed on request.'], ['c2', 'Closed: showcase two — closed on request.']])
  assert.ok(world.told.every(([project]) => project === 'aaa'))
})

test('every way a preview closes tells the conversation that opened it, and one that names none or another project\'s tells none', async t => {
  const { world, context, start } = comparing(t)
  world.branches = new Map([['idle', { state: 'landed', empty: true }]])
  context.deps.previews.branchState = async (root, name) => world.branches.get(name) ?? { state: 'ahead', empty: false }
  const { service } = await start()
  for (let port = 5005; port <= 5011; port++) world.ports.add(port)
  for (const pid of [71, 72, 73]) world.pids.add(pid)
  await service.open(preview('variant', 'cart-a', 5001, 71))
  await service.open(preview('variant', 'cart-b', 5002, 72, 'c2'))
  await service.open(preview('sketch', 'home', 5003, 73, 'c2'))
  await service.open(branch('landed', 5004))
  await service.open(branch('gone', 5005, { conversation: 'c2' }))
  await service.open(branch('ended', 5006))
  await service.open(branch('idle', 5007, { conversation: 'c2' }))
  await service.open(branch('asked', 5008, { conversation: 'c2', keepPrevious: true }))
  await service.open(branch('unnamed', 5009, { conversation: undefined }))
  // No conversation of the project has this name, and a name of another kind places nothing either.
  await service.open(branch('foreign', 5010, { conversation: 'zz' }))
  await service.open(branch('odd', 5011, { conversation: 7 }))
  assert.ok((await service.list()).every(view => !('conversation' in view)))

  for (const name of ['cart-a', 'cart-b']) world.choices.set(`variant:${name}`, chose('cart', 'a'))
  world.choices.set('sketch:home', { slug: 'home', chosen: [], dropped: true, at: 1000 })
  world.branches.set('landed', { state: 'landed', empty: false }).set('unnamed', { state: 'landed', empty: false }).set('gone', { gone: true })
  world.ports.delete(5006)
  world.time += PREVIEW_IDLE_MS
  assert.deepEqual(await names(service), ['asked', 'foreign', 'odd'])
  await settled(() => world.told.length === 2)
  await service.closeMatching({ project: 'aaa' })
  await settled(() => world.told.length === 3)
  assert.deepEqual(lines(world), [
    ['c1', 'Closed: showcase cart-a — the choice for cart was recorded; showcase landed — its branch landed; showcase ended — server gone.'],
    ['c2', 'Closed: showcase asked — closed on request.'],
    ['c2', 'Closed: showcase cart-b — the choice for cart was recorded; sketch home — the comparison home was dropped; showcase gone — its branch is gone; showcase idle — not opened for 24 hours.'],
  ])
  // Those told nowhere closed with their journal entry all the same.
  assert.deepEqual(closed(world).filter(([, name]) => ['unnamed', 'foreign', 'odd'].includes(name)),
    [['aaa', 'unnamed', 'closed'], ['aaa', 'foreign', 'closed'], ['aaa', 'odd', 'closed']])
})

test('a preview kept across a restart is told in its conversation, a reopened one in that of the newest request', async t => {
  const { world, context, start } = machine(t)
  const first = await start()
  await first.service.open(branch('kept', 5001, { conversation: 'c2' }))
  await first.service.open(branch('again', 5002, { conversation: 'c2' }))
  await first.service.open(branch('before', 5003))
  await first.dispose()
  // An entry saved by an earlier version carries no conversation.
  const file = path.join(context.env.XDG_STATE_HOME, 'gusta', 'hyper', 'previews.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(saved.map(({ name, conversation }) => [name, conversation]), [['kept', 'c2'], ['again', 'c2'], ['before', 'c1']])
  writeFileSync(file, JSON.stringify(saved.map(({ conversation, ...entry }) => entry.name === 'before' ? entry : { ...entry, conversation })))

  const { service } = await start()
  await service.open(branch('again', 5002))
  await service.closeMatching({ project: 'aaa' })
  await settled(() => world.told.length === 2)
  assert.deepEqual(lines(world), [['c1', 'Closed: showcase again — closed on request.'], ['c2', 'Closed: showcase kept — closed on request.']])
  assert.equal(closed(world).length, 3)
})

// Branches whose state a test sets: `landed`, one that holds work where nothing is set. `trunk` is the land branch.
function branches(t) {
  const made = comparing(t), { world, context } = made
  const landed = { state: 'landed', empty: true }
  world.branches = new Map()
  context.deps.previews.branchState = async (root, name) => { await world.reading?.(name); return world.branches.get(name) ?? { state: 'ahead', empty: false } }
  for (let port = 5005; port <= 5012; port++) world.ports.add(port)
  return { ...made, landed }
}

test('a new branch showcase closes the landed ones of its conversation, with their worktrees alone, and tells it once', async t => {
  const project = await repository(t), { root, git, commit, serve } = project
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  git('branch', 'empty')
  git('branch', 'records'); report(project, 'records', 'opening\n')
  for (const name of ['landed', 'working', 'next']) { git('checkout', '-q', '-b', name, 'trunk'); commit(name) }
  git('checkout', '-q', 'trunk')
  const empty = await serve('empty', 5001), records = await serve('records', 5002), landed = await serve('landed', 5003), working = await serve('working', 5004)
  for (const port of [5005, 5006]) world.ports.add(port)
  const { service } = await start()
  // Opened in another order than they close, and side by side on purpose.
  for (const [name, port] of [['trunk', 5006], ['empty', 5001], ['records', 5002], ['landed', 5003], ['working', 5004]]) await service.open(branch(name, port, { keepPrevious: true }))
  assert.deepEqual(await names(service), ['trunk', 'empty', 'records', 'landed', 'working'])
  git('merge', '-q', '--squash', 'landed'); git('commit', '-q', '-m', 'land landed')
  await service.open(branch('next', 5005))
  assert.deepEqual(await names(service), ['trunk', 'working', 'next'])
  await settled(() => world.told.length && ![empty, records, landed].some(preview => left(preview).length))
  // What landed by the ordinary rule and what gave way stand in one line.
  assert.deepEqual(world.told, [['aaa', 'Closed: showcase landed — its branch landed; showcases empty, records — the conversation opened another showcase.']])
  assert.deepEqual(world.toldIn, ['c1'])
  assert.equal(left(working).length, 2)
  for (const name of ['empty', 'records', 'landed', 'working', 'trunk', 'next']) assert.ok(git('branch', '--list', name).includes(name), name)
  const order = world.events.map(({ data }) => data.opened ? `+${data.opened.name}` : `-${data.closed.name}`)
  assert.deepEqual(order.slice(-3), ['+next', '-empty', '-records'])
})

test('a new branch showcase leaves the land branch, unfinished or unknown work, comparisons, other projects and other conversations', async t => {
  const { world, start, landed } = branches(t)
  world.branches.set('trunk', landed).set('unknown', { state: 'unknown', empty: false })
  for (const name of ['theirs', 'unnamed', 'elsewhere', 'done']) world.branches.set(name, landed)
  const { service } = await start()
  const open = [branch('ahead', 5001), branch('unknown', 5002), branch('theirs', 5003, { conversation: 'c2' }), branch('unnamed', 5004, { conversation: undefined }),
    branch('elsewhere', 5005, { project: 'bbb' }), { ...branch('home', 5006), kind: 'sketch' }, { ...branch('cart-a', 5007), kind: 'variant' }, branch('done', 5008)]
  for (const input of open) await service.open(input)
  await service.open(branch('next', 5009))
  assert.deepEqual(await names(service), ['ahead', 'unknown', 'theirs', 'unnamed', 'elsewhere', 'home', 'cart-a', 'next'])
  assert.deepEqual(closed(world), [['aaa', 'done', 'closed']])
})

test('only a new branch of a known conversation replaces, and not one that keeps the previous', async t => {
  const { world, context, start, landed } = branches(t)
  world.branches.set('old', landed).set('again', landed)
  const first = await start()
  await first.service.open(branch('old', 5001))
  await first.service.open(branch('again', 5002, { keepPrevious: true }))
  const all = ['old', 'again']
  const stays = async (service, ...more) => assert.deepEqual(await names(service), [...all, ...more])
  await first.service.open(branch('again', 5002))
  await stays(first.service)
  await assert.rejects(first.service.open(branch('next', 5999)), { statusCode: 409 })
  for (const keepPrevious of ['true', 1, null]) await assert.rejects(first.service.open(branch('next', 5003, { keepPrevious })), { statusCode: 400 })
  await first.service.open({ ...branch('home', 5004), kind: 'sketch' })
  await first.service.open({ ...branch('cart-a', 5005), kind: 'variant' })
  await first.service.open(branch('nobody', 5006, { conversation: undefined }))
  await first.service.open(branch('foreign', 5007, { conversation: 'zz' }))
  await stays(first.service, 'home', 'cart-a', 'nobody', 'foreign')
  const file = path.join(context.env.XDG_STATE_HOME, 'gusta', 'hyper', 'previews.json')
  assert.doesNotMatch(readFileSync(file, 'utf8'), /keepPrevious/)
  await first.dispose()
  const { service } = await start()
  await stays(service, 'home', 'cart-a', 'nobody', 'foreign')
  assert.deepEqual([closed(world), world.told], [[], []])
  // Skipping holds for that one start.
  await service.open(branch('next', 5003))
  assert.deepEqual(closed(world), [['aaa', 'old', 'closed'], ['aaa', 'again', 'closed']])
})

test('both routes hand on that the previous showcases stay', async t => {
  const { world, context, start, landed } = branches(t)
  world.branches.set('a', landed).set('b', landed).set('c', landed)
  const { service } = await start(), table = routes(context, service)
  const post = (route, open) => table.find(entry => entry.method === 'POST' && entry.path === route).handler({ params: {}, query: new URLSearchParams(), project: 'aaa', body: { open } })
  await post('/local/preview', branch('a', 5001))
  await post('/local/preview', branch('b', 5002, { keepPrevious: true }))
  await post('/project/preview', branch('c', 5003, { keepPrevious: true }))
  assert.deepEqual(await names(service), ['a', 'b', 'c'])
  await post('/project/preview', branch('d', 5004))
  assert.deepEqual(await names(service), ['d'])
})

test('a showcase served again while the landing is read stays, under its newest conversation', async t => {
  const { world, start, landed } = branches(t)
  world.branches.set('old', landed).set('moved', landed)
  const { service } = await start()
  await service.open(branch('old', 5001))
  await service.open(branch('moved', 5002, { keepPrevious: true }))
  await service.open(branch('moved', 5002, { conversation: 'c2' }))
  let again
  world.reading = async name => {
    // The check after the registration of `next`.
    if (name !== 'old' || again || !world.events.some(({ data }) => data.opened?.name === 'next')) return
    again = true
    await service.open(branch('old', 5003))
  }
  await service.open(branch('next', 5004))
  assert.ok(again)
  assert.deepEqual((await names(service)).sort(), ['moved', 'next', 'old'])
  assert.deepEqual(closed(world), [])
})

test('the list says of each preview whether its work landed and what closes it', async t => {
  const { world, start, landed } = branches(t)
  world.branches.set('empty', landed).set('unnamed', landed).set('unknown', { state: 'unknown', empty: false })
  const { service } = await start()
  for (const input of [branch('empty', 5002), branch('unnamed', 5003, { conversation: undefined }), branch('working', 5004, { keepPrevious: true }),
    branch('unknown', 5005, { keepPrevious: true }), { ...branch('home', 5006), kind: 'sketch' }, { ...branch('cart-a', 5007), kind: 'variant' }]) await service.open(input)
  const rows = async () => Object.fromEntries((await service.list('aaa')).map(row => [row.name, closing(row)]))
  world.time = PREVIEW_IDLE_MS - 13 * 3_600_000
  const idleUntil = new Date(PREVIEW_IDLE_MS).toISOString()
  assert.deepEqual(await rows(), {
    empty: { landing: 'landed', closesOn: 'idle', replaceable: true, idleUntil },
    unnamed: { landing: 'landed', closesOn: 'idle', replaceable: false, idleUntil },
    working: { landing: 'ahead', closesOn: 'landing', replaceable: false },
    unknown: { landing: 'unknown', closesOn: 'unknown', replaceable: false },
    home: { landing: 'not-applicable', closesOn: 'settlement', replaceable: false },
    'cart-a': { landing: 'not-applicable', closesOn: 'settlement', replaceable: false },
  })
  const all = await service.list('aaa')
  // The value as a whole: a random id can hold the same two characters.
  assert.doesNotMatch(JSON.stringify(all), /conversation|"c1"/)
  // Its address was used: the time counts from there again.
  service.touch(all.find(({ name }) => name === 'empty').id)
  assert.equal((await rows()).empty.idleUntil, new Date(world.time + PREVIEW_IDLE_MS).toISOString())
  // The registry read without a check says nothing of it.
  assert.ok(service.standing('aaa').every(row => !('landing' in row)))
})

test('both routes close every landed showcase of their project, unnamed ones too, and nothing else', async t => {
  const { world, context, start, landed } = branches(t)
  const { service } = await start(), table = routes(context, service)
  const post = (route, body) => table.find(entry => entry.method === 'POST' && entry.path === route).handler({ params: {}, query: new URLSearchParams(), project: 'aaa', body })
  for (const [route, body] of [['/local/preview', { closeLanded: { project: 'aaa' } }], ['/project/preview', { closeLanded: { project: 'bbb' } }]]) {
    for (const name of ['one', 'two', 'unnamed', 'elsewhere']) world.branches.set(name, landed)
    world.branches.set('unknown', { state: 'unknown', empty: false })
    world.told.length = world.toldIn.length = world.trees.length = 0
    world.pids.add(71)
    const keep = { keepPrevious: true }, going = []
    let port = 5001
    for (const input of [branch('one', port++, { ...keep, stop: { pid: 71 } }), branch('two', port++, { ...keep, conversation: 'c2' }), branch('unnamed', port++, { ...keep, conversation: undefined })]) going.push((await service.open(input)).id)
    for (const input of [branch('elsewhere', port++, { project: 'bbb' }), branch('working', port++, keep), branch('unknown', port++, keep),
      { ...branch('home', port++), kind: 'sketch' }, { ...branch('cart-a', port++), kind: 'variant' }]) await service.open(input)
    assert.deepEqual(await post(route, body), { closed: going })
    assert.deepEqual((await names(service)).sort(), ['cart-a', 'elsewhere', 'home', 'unknown', 'working'])
    assert.deepEqual(world.signals.splice(0), [[-71, 'SIGTERM']])
    await settled(() => world.told.length === 2)
    assert.deepEqual(world.told.map(([, line], at) => [world.toldIn[at], line]).sort(), [['c1', 'Closed: showcase one — closed on request after landing.'], ['c2', 'Closed: showcase two — closed on request after landing.']])
    assert.deepEqual([...world.trees].sort(), ['one', 'two', 'unnamed'])
    assert.deepEqual(await post(route, body), { closed: [] })
    assert.equal(service.route('one--shop'), undefined)
  }
  for (const closeLanded of [true, { project: '' }]) await assert.rejects(post('/local/preview', { closeLanded }), { statusCode: 400 })
  await assert.rejects(post('/local/preview', { closeLanded: { project: 'nope' } }), { statusCode: 404 })
})

test('with real branches the land branch is listed as such and stays when the landed ones close with their worktrees', async t => {
  const { root, git, commit, serve } = await repository(t)
  const { world, context, start } = machine(t)
  context.services.projects.find = shop(root)
  git('branch', 'empty')
  git('checkout', '-q', '-b', 'working'); commit('working'); git('checkout', '-q', 'trunk')
  const empty = await serve('empty', 5001), working = await serve('working', 5002)
  const { service } = await start()
  for (const [name, port] of [['trunk', 5003], ['empty', 5001], ['working', 5002]]) await service.open(branch(name, port, { keepPrevious: true }))
  const idleUntil = new Date(PREVIEW_IDLE_MS).toISOString()
  assert.deepEqual((await service.list('aaa')).map(row => [row.name, closing(row)]), [
    ['trunk', { landing: 'land-branch', closesOn: 'idle', replaceable: false, idleUntil }],
    ['empty', { landing: 'landed', closesOn: 'idle', replaceable: true, idleUntil }],
    ['working', { landing: 'ahead', closesOn: 'landing', replaceable: false }],
  ])
  assert.equal((await service.closeLanded({ project: 'aaa' })).closed.length, 1)
  await settled(() => world.told.length && !left(empty).length)
  assert.deepEqual([await names(service), left(working).length], [['trunk', 'working'], 2])
  assert.ok(git('branch', '--list', 'empty').includes('empty'))
})

// openSaved over the registry: each serve is a server of its own, on the next free port of the machine.
function serving(t, settings) {
  const made = machine(t, settings), { world, context } = made
  Object.assign(world, { served: [], next: 5001 })
  context.deps.previews.serveSketch = async (root, name, options) => {
    world.served.push([root, name, options])
    if (world.fails) throw new Error(world.fails)
    const port = world.next++, pid = 70 + world.served.length
    world.ports.add(port)
    world.pids.add(pid)
    return { port, pid }
  }
  return made
}

test('a saved sketch is served once for calls at the same time, stays while it answers and opens again at its address after it ended', async t => {
  const { world, start } = serving(t)
  const { service } = await start()
  await Promise.all([service.openSaved('aaa', 'home'), service.openSaved('aaa', 'home')])
  assert.deepEqual(world.served, [['/srv/shop', 'home', undefined]])
  const [opened] = service.standing('aaa')
  assert.deepEqual([opened.kind, opened.name, opened.url, 'conversation' in opened], ['sketch', 'home', 'https://home--shop.preview.example.com', false])
  await service.openSaved('aaa', 'home')
  assert.equal(world.served.length, 1)

  // Its time limit ended it: the registry still lists it, and no port answers.
  world.ports.delete(opened.port)
  world.pids.delete(71)
  await service.openSaved('aaa', 'home')
  assert.equal(world.served.length, 2)
  assert.deepEqual(service.standing('aaa').map(({ id, url }) => [id, url]), [[opened.id, opened.url]])
  // Closing it stops the server by its pid.
  await service.closeMatching({ project: 'aaa' })
  assert.deepEqual(world.signals, [[-72, 'SIGTERM']])
})

test('a sketch that could not be opened answers why for a while without another try, and then tries again', async t => {
  const { world, start } = serving(t)
  const { service } = await start()
  world.fails = 'another checkout serves it'
  await assert.rejects(service.openSaved('aaa', 'home'), /another checkout/)
  world.time += PREVIEW.retryMs - 1
  await assert.rejects(service.openSaved('aaa', 'home'), /another checkout/)
  assert.equal(world.served.length, 1)
  world.fails = undefined
  world.time += 1
  await service.openSaved('aaa', 'home')
  assert.deepEqual([world.served.length, service.standing('aaa').length], [2, 1])

  // A session that opens it within that time ends the failure.
  world.fails = 'another checkout serves it'
  await assert.rejects(service.openSaved('aaa', 'menu'), /another checkout/)
  world.pids.add(90)
  await service.open({ project: 'aaa', kind: 'sketch', name: 'menu', port: 5004, stop: { pid: 90 } })
  await service.openSaved('aaa', 'menu')
  assert.equal(world.served.length, 3)
})

test('a server without a preview address opens no sketch and says that a host name is missing', async t => {
  // An address that is no loopback carries no name. The listener is bound on loopback for the test.
  const { world, context, start } = serving(t, { 'publish-preview-base': '-', 'web-bind': '10.0.0.5' })
  context.deps.previews.lookup = async () => ({ address: '127.0.0.1' })
  const { service } = await start()
  await assert.rejects(service.openSaved('aaa', 'home'), /needs a host name/)
  assert.deepEqual([world.served, service.standing()], [[], []])
})

test('on a server with the two users the project user serves it, and its server is known and stopped as that user', async t => {
  const { world, context, start } = serving(t)
  const calls = []
  context.deps.projectAccess = async () => ({
    invoke: async (module, name, ...args) => {
      calls.push([module, name, ...args])
      if (name !== 'serveSketch') return context.deps.previews[name]?.(...args)
      world.ports.add(5001)
      world.theirs.add(71)
      return { port: 5001, pid: 71 }
    },
    as: async argv => { calls.push(argv); return { stdout: environ('aaa') } },
  })
  const { service } = await start()
  await service.openSaved('aaa', 'home')
  assert.deepEqual(calls.filter(([, name]) => name === 'serveSketch'), [['./publish-previews.mjs', 'serveSketch', '/srv/shop', 'home', { mark: 'aaa' }]])
  // Its process refuses this user's signal, which still means that it runs.
  assert.equal((await service.list('aaa')).length, 1)
  await service.closeMatching({ project: 'aaa' })
  assert.ok(calls.some(argv => argv[0] === 'kill' && argv.at(-1) === '-71'))
})

test('serveSketch serves the saved wireframes from the project folder, and nothing when it holds none', async t => {
  const { root } = await repository(t)
  await assert.rejects(serveSketch(root, 'home'), /not in the project folder/)
  mkdirSync(path.join(root, 'spec', 'ideation', 'home'), { recursive: true })
  writeFileSync(path.join(root, 'spec', 'ideation', 'home', 'cards.html'), '<p>cards</p>')
  const before = { ...process.env }
  const { port, pid } = await serveSketch(root, 'home', { mark: 'aaa' })
  t.after(() => {
    try { process.kill(pid, 'SIGKILL') } catch { /* It ended. */ }
    for (const name of envNames(ENV.project)) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]
  })
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/cards.html`)).text(), '<p>cards</p>')
  // The mark by which the registry knows that it may stop the process.
  if (process.platform === 'linux') assert.ok(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`${envNames(ENV.project)[0]}=aaa`))
})

test('a preview a conversation opened hands its topic to the room, and a closing takes it back', async t => {
  const { world, context, start } = serving(t)
  const heard = []
  context.services.rooms.shows = (project, conversation, preview, topic) => heard.push(['shows', project, conversation, preview, topic])
  context.services.rooms.unshows = (project, preview) => heard.push(['unshows', project, preview])
  Object.assign(context.deps.previews, {
    variantSlug: async (root, name) => {
      if (name === 'broken-a') throw new Error('unreadable')
      return name.startsWith('cart-') ? 'cart' : null
    },
    topicTitle: async (root, view, slug) => {
      if (slug === 'menu') throw new Error('unreadable')
      return slug === 'home' ? 'Home screen' : slug === 'cart' ? 'Cart' : null
    },
  })
  const { service } = await start()
  const open = (kind, name, port, extra) => service.open({ project: 'aaa', kind, name, port, conversation: 'c1', ...extra })
  await open('sketch', 'home', 5001)
  await open('variant', 'cart-a', 5002)
  await open('branch', 'work/one', 5003)
  await open('sketch', 'menu', 5004)
  const shown = (preview, kind, slug, title) => ['shows', 'aaa', 'c1', preview, { kind, slug, title }]
  assert.deepEqual(heard, [
    shown('sketch:home', 'sketch', 'home', 'Home screen'), shown('variant:cart-a', 'showcase', 'cart', 'Cart'),
    shown('branch:work/one', 'showcase', 'work/one', 'work/one'), shown('sketch:menu', 'sketch', 'menu', 'menu'),
  ])

  heard.length = 0
  await service.closeMatching({ project: 'aaa' })
  assert.deepEqual(heard.map(([step, , preview]) => `${step} ${preview}`), ['unshows sketch:home', 'unshows variant:cart-a', 'unshows branch:work/one', 'unshows sketch:menu'])

  // None without a conversation, for one the server opened itself or for a variant of no known comparison, which opens.
  heard.length = 0
  await open('sketch', 'home', 5001, { conversation: undefined })
  await open('sketch', 'home', 5001, { conversation: 'zz' })
  // The server that the registry starts takes a port of its own.
  world.next = 5004
  await service.openSaved('aaa', 'list')
  await open('variant', 'other-a', 5002)
  assert.ok((await open('variant', 'broken-a', 5003)).url)
  assert.deepEqual(heard, [])
  assert.equal(world.served.length, 1)
})
