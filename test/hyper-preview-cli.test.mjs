import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { previewCLI } from '../src/hyper-preview-cli.mjs'
import { removeOrphans, removeTree } from '../src/hyper-previews.mjs'
import { announce, announceFailure, mainRoot, previewFields, previewsOf, withdraw } from '../src/hyper-preview-sources.mjs'
import { PROJECT_ENV, projectId } from '../src/hyper-contract.mjs'
import { processAlive } from '../src/loop-control.mjs'
import { fakeHyper } from './helpers/fake-hyper.mjs'
import { git } from './helpers/vibe-fixture.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'

// Serves the branch's own page.txt.
const SERVER = `node -e "require('http').createServer((q,s)=>s.end(require('fs').readFileSync('page.txt'))).listen(process.env.PORT,'127.0.0.1')"`

// A checkout on main with a branch feat/cart, beside a fake orchestrator.
async function setup(t) {
  const hyper = await fakeHyper(t)
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-cli-')))
  const root = path.join(temporary, 'shop')
  t.after(async () => {
    // Every server a test announced leads a process group of its own.
    for (const { open } of hyper.bodies) if (open) try { process.kill(-open.stop.pid, 'SIGKILL') } catch { /* It ended. */ }
    await rm(temporary, { recursive: true, force: true })
  })
  await mkdir(root)
  await git(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) await git(root, 'config', key, value)
  const commit = async text => { await writeFile(path.join(root, 'page.txt'), text); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', text) }
  await commit('main page')
  await git(root, 'checkout', '-q', '-b', 'feat/cart')
  await commit('cart 1')
  const run = async (...args) => {
    let text = ''
    await previewCLI('preview', [...args, '--target', root], { env: hyper.env, stdout: { write: chunk => { text += chunk } } })
    return text.trimEnd()
  }
  return { ...hyper, root, commit, run }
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

test('a server that does not answer or ends is stopped, not registered, and announced with the reason', async t => {
  const { open, bodies, run } = await setup(t)
  const pidFile = path.join(os.tmpdir(), `gusta-preview-${process.pid}.pid`)
  t.after(() => rm(pidFile, { force: true }))
  const silent = `node -e "require('fs').writeFileSync(process.env.PID_FILE,String(process.pid));console.error('still compiling');setInterval(()=>{},1000)"`
  const failure = async (command, ...rest) => {
    let error
    await assert.rejects(run('start', '--branch', 'feat/cart', '--command', command, ...rest), thrown => { error = thrown; return true })
    const { failed } = bodies.at(-1)
    assert.equal(failed.name, 'feat/cart')
    assert.ok(error.message.includes(failed.reason))
    return { error, reason: failed.reason }
  }
  const late = await failure(silent.replace('process.env.PID_FILE', `'${pidFile}'`), '--ready-timeout-ms', '1500')
  assert.match(late.reason, /1500/)
  assert.ok(late.error.details.includes('still compiling'))
  assert.ok(!late.reason.includes('still compiling'), 'the notice carries no log text')
  assert.equal(processAlive(Number(await readFile(pidFile, 'utf8'))), false)
  const ended = await failure('echo boom >&2; exit 3')
  assert.ok(ended.error.details.includes('boom'))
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
    assert.equal(await run('list'), 'id-feat/cart  branch  feat/cart  http://feat/cart.localhost')
    await run('stop', wanted)
    assert.equal(open.size, 0)
  }
  assert.deepEqual(JSON.parse(await run('list', '--json')), [])
  await assert.rejects(run('stop', 'feat/cart'), /feat\/cart/)
})

test('start refuses without a command, a known branch or a running orchestrator', async t => {
  const { env, bodies, run, root } = await setup(t)
  await assert.rejects(run('start', '--branch', 'feat/cart'), /coordinator|조정자/)
  assert.deepEqual(bodies, [])
  await assert.rejects(run('start', '--branch', 'nope', '--command', SERVER), /nope/)
  assert.deepEqual(bodies.map(body => Object.keys(body)), [['failed']])
  await assert.rejects(run('restart'), /gusta web preview <start\|stop\|list>/)
  await assert.rejects(run('stop'), /gusta web preview stop <id\|branch>/)
  await assert.rejects(previewCLI('preview', ['start', '--branch', 'feat/cart', '--command', SERVER, '--target', root], { env: { ...env, XDG_STATE_HOME: path.join(root, 'none') } }), { code: 'HYPER_NOT_RUNNING' })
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
  // The open request of a session names the conversation of its environment, whatever kind it serves (HYPER-6).
  const conversation = '0f0e0d0c-0b0a-4990-8807-060504030201'
  const inConversation = { ...options, env: { ...options.env, [PROJECT_ENV.conversation]: conversation } }
  sent.length = 0
  for (const kind of ['variant', 'sketch']) await previewFields({ ...preview, kind }, inConversation)
  await announce({ ...preview, kind: 'branch' }, inConversation)
  await withdraw({ root, kind: 'sketch', name: 'one' }, inConversation)
  await announce(preview, { ...options, env: { ...options.env, [PROJECT_ENV.conversation]: 'not an id' } })
  assert.deepEqual(sent.map(([, , , body]) => body), [
    ...['variant', 'sketch', 'branch'].map(kind => ({ open: { kind, name: 'one', port: 5001, stop: { pid: 71 }, conversation } })),
    { close: { kind: 'sketch', name: 'one' } },
    { open: { kind: 'sketch', name: 'one', port: 5001, stop: { pid: 71 } } },
  ])
  refused = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
  assert.deepEqual(await previewFields(preview, options), {})
  await assert.rejects(previewsOf(root, options), { code: 'HYPER_NOT_RUNNING' })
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
