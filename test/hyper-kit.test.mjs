import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { CONTRACT, projectId } from '../src/hyper-contract.mjs'
import * as conversationsModule from '../src/hyper-conversations.mjs'
import { createJournal } from '../src/hyper-journal.mjs'
import { changeKit, create, heldReason, installedVersion, isHeld, kitState, readKit, routes } from '../src/hyper-kit.mjs'
import * as roomsModule from '../src/hyper-rooms.mjs'
import { installSkills } from '../src/installer.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'
import { git } from './helpers/vibe-fixture.mjs'

async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('a project is current, missing, older or newer than the server, and only missing and older hold it', () => {
  const cases = [['1.2.3', 'current'], [null, 'missing'], ['1.2.2', 'older'], ['1.2.3-beta.1', 'older'], ['1.10.0', 'newer']]
  for (const [installed, state] of cases) {
    const kit = kitState(installed, '1.2.3')
    assert.deepEqual(kit, { state, installed, server: '1.2.3' })
    assert.equal(isHeld(kit), ['missing', 'older'].includes(state), state)
  }
  assert.equal(kitState('1.9.0', '1.10.0').state, 'older', 'versions are numbers, not text')
  assert.deepEqual([...new Set(cases.map(([, state]) => state))].sort(), [...CONTRACT.kitStates].sort())
  assert.equal(isHeld(null), false)
})

test('the version is read from the lock, also when a file was changed locally', async t => {
  const root = await project(t)
  assert.deepEqual(await readKit({ root, server: '1.2.3' }), { state: 'missing', installed: null, server: '1.2.3' })
  // The lock names a file that is not there.
  lockKit(root, '1.2.3')
  assert.deepEqual(await readKit({ root, server: '1.2.3' }), { state: 'current', installed: '1.2.3', server: '1.2.3' })
  for (const text of ['<<<<<<<', JSON.stringify({ schemaVersion: 1, packageName: '@haeram/gusta', files: { a: { sha256: '0'.repeat(64) } } })]) {
    await writeFile(path.join(root, '.gusta-lock.json'), text)
    await assert.rejects(installedVersion(root))
  }
})

test('on a server with the two users the project user reads the version', async () => {
  const calls = []
  const users = { invoke: async (...args) => { calls.push(args); return '1.2.2' } }
  assert.deepEqual(await readKit({ root: '/closed', users, server: '1.2.3' }), { state: 'older', installed: '1.2.2', server: '1.2.3' })
  assert.deepEqual(calls, [['./hyper-kit.mjs', 'installedVersion', '/closed']])
})

test('the reason names what to do, and both versions when the project is older', () => {
  const english = text => text, korean = (_, text) => text
  assert.match(heldReason(english, kitState(null, '1.2.3')), /not installed.*Install it first/)
  for (const t of [english, korean]) for (const version of ['1.2.2', '1.2.3']) assert.ok(heldReason(t, kitState('1.2.2', '1.2.3')).includes(version))
})

const LOCK = '.gusta-lock.json', SKILL = '.claude/skills/gusta/SKILL.md', GONE = '.claude/skills/gusta/references/gone.md'
const OLD = '0.0.1'

// A room with its real services over a Git project. `old`: GUSTA of an earlier version is committed in it, with one file
// that reads otherwise now and one that is gone. `settings`: lines of its spec/SETTINGS.md.
async function room(t, { old = true, commit = true, settings } = {}) {
  const base = await realpath(await project(t)), root = path.join(base, 'app'), id = projectId((await mkdir(root), root))
  const at = file => path.join(root, file), run = (...args) => git(root, ...args)
  const put = async (file, text) => { await mkdir(path.dirname(at(file)), { recursive: true }); await writeFile(at(file), text) }
  await run('init', '--quiet', '--initial-branch=main')
  await run('config', 'user.name', 'Owner')
  await run('config', 'user.email', 'owner@example.com')
  await put('app.txt', 'one\n')
  if (settings) await put('spec/SETTINGS.md', ['# SETTINGS', '', ...settings, ''].join('\n'))
  if (old) {
    await installSkills({ targetRoot: root, agents: ['claude'], packageVersion: OLD })
    const lock = JSON.parse(await readFile(at(LOCK), 'utf8'))
    for (const [file, text] of [[SKILL, 'an earlier text\n'], [GONE, 'gone\n']]) {
      await put(file, text)
      lock.files[file] = { sha256: createHash('sha256').update(text).digest('hex') }
    }
    await put(LOCK, JSON.stringify(lock))
  }
  if (commit) { await run('add', '--all'); await run('commit', '--quiet', '-m', 'first') }

  const before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(base, 'state')
  t.after(() => { before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before })
  const journal = createJournal({ dir: path.join(base, 'events') }), entry = { id, name: 'app', root }
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600', env: { XDG_STATE_HOME: path.join(base, 'state') },
    services: { projects: { list: async () => [entry], find: async key => [id, 'app'].includes(key) ? entry : undefined } },
    deps: { projectAccess: async () => null, accountSignIn: async () => false, agentCatalog: async () => [], editorChat: async ({ emit }) => {
      context.emit = emit
      emit({ type: 'ready' })
      return { receive: async frame => { if (frame.type === 'send') emit({ type: 'start', text: frame.text }) }, dispose() {} }
    } },
  }
  const conversations = context.services.conversations = conversationsModule.create(context)
  const rooms = context.services.rooms = roomsModule.create(context)
  // The tool of the coordinator, whatever is installed on this machine.
  rooms.model = async () => ({ tool: 'claude' })
  const kit = create(context), [read, change] = routes(context, kit)
  t.after(async () => { for (const service of [kit, rooms, conversations]) await service.dispose() })
  assert.deepEqual([read, change].map(({ method, path }) => ({ method, path })), [CONTRACT.routes.roomKit, CONTRACT.routes.changeRoomKit])
  const params = { id }
  return {
    id, root, rooms, context, put, run, at, read: () => read.handler({ params }), change: () => change.handler({ params }),
    state: async () => (await rooms.kit(id))?.state, send: () => rooms.receive(id, { type: 'send', text: 'hi' }),
    told: () => journal.since(0, ['system']).filter(({ kind }) => kind === 'kit').map(({ data }) => data),
    // Everything an action could have touched.
    folder: async () => [await run('rev-parse', '--verify', '--quiet', 'HEAD').catch(() => null), await run('status', '--porcelain', '--untracked-files=all'), await run('diff'), await readFile(at(LOCK), 'utf8').catch(() => null)],
  }
}

async function withRemote(t, options) {
  const made = await room(t, options), remote = path.join(path.dirname(made.root), 'remote.git')
  await git(path.dirname(made.root), 'init', '--quiet', '--bare', '--initial-branch=main', remote)
  await made.run('remote', 'add', 'origin', remote)
  await made.run('push', '--quiet', 'origin', 'main')
  return { ...made, remote, tip: () => git(remote, 'rev-parse', 'main') }
}

const refused = (reason, { words = /./, files = [] } = {}) => error => {
  assert.deepEqual([error.statusCode, error.data], [reason === 'failed' ? 424 : 409, { reason, files }], error.message)
  assert.ok(CONTRACT.kitRefusals.includes(reason))
  assert.match(error.message, words)
  return true
}
const isOwn = file => file === LOCK || /^\.(?:claude|agents)\/skills\/gusta(?:-[\w-]+)?\//.test(file)

test('an update commits the files of GUSTA alone on the branch of the folder, and the room takes messages again', async t => {
  const { id, root, change, read, state, send, told, put, run, at } = await room(t)
  await run('checkout', '--quiet', '-b', 'topic')
  const head = await run('rev-parse', 'HEAD')
  await put('app.txt', 'two\n')
  await put('staged.txt', 'staged\n')
  await run('add', 'staged.txt')
  await put('new.txt', 'new\n')
  await assert.rejects(send(), { statusCode: 409 })
  assert.deepEqual(await read(), { state: 'idle' })

  const done = await change(), commit = await run('rev-parse', 'topic'), { at: time, ...rest } = done
  assert.deepEqual(rest, { state: 'done', action: 'update', from: OLD, to: SERVER_VERSION, commit, publish: 'off' })
  assert.ok(Date.parse(time) > 0)
  assert.deepEqual([await read(), told().map(({ id, state }) => [id, state]), told().at(-1)], [done, [[id, 'running'], [id, 'done']], { id, ...done }])
  assert.deepEqual([await run('rev-parse', 'topic^'), await run('rev-parse', 'main'), await run('log', '-1', '--format=%s %an')], [head, head, `Update GUSTA to ${SERVER_VERSION} Owner`])
  const changed = (await run('diff', '--name-status', 'topic^', 'topic')).split('\n').map(line => line.split('\t'))
  assert.ok(changed.every(([, file]) => isOwn(file)), JSON.stringify(changed))
  assert.deepEqual(changed.filter(([, file]) => [LOCK, SKILL, GONE].includes(file)).map(([kind, file]) => `${kind} ${file}`).sort(), [`D ${GONE}`, `M ${SKILL}`, `M ${LOCK}`].sort())
  // What the owner had begun is as it was, also what was staged.
  assert.deepEqual((await run('status', '--porcelain')).split('\n').map(line => line.trim()).sort(), ['?? new.txt', 'A  staged.txt', 'M app.txt'])
  assert.equal(await readFile(at('app.txt'), 'utf8'), 'two\n')

  assert.deepEqual([await state(), (await send()).state], ['current', 'working'])
  assert.equal(await installedVersion(root), SERVER_VERSION)
  await assert.rejects(change(), refused('not-held'))
  assert.deepEqual(await read(), done, 'a refused press leaves the last result')
})

test('a project without a spec and without GUSTA gets it for the coordinator of the room, and nothing else', async t => {
  for (const commit of [true, false]) {
    const { change, state, send, run, put } = await room(t, { old: false, commit })
    // A project that ignores the folder still needs it in the commit: its other conversations start from that.
    await put('.gitignore', '.claude/\n')
    const { action, from, to } = await change()
    assert.deepEqual({ action, from, to }, { action: 'install', from: null, to: SERVER_VERSION })
    const files = (await run('ls-tree', '-r', '--name-only', 'main')).split('\n').filter(file => !commit || file !== 'app.txt')
    assert.ok(files.includes(SKILL) && files.includes(LOCK) && files.every(isOwn), files.join())
    assert.ok(!files.some(file => file.startsWith('.agents/')))
    assert.deepEqual([await run('log', '-1', '--format=%s'), await run('status', '--porcelain')], [`Install GUSTA ${SERVER_VERSION}`, commit ? '?? .gitignore' : '?? .gitignore\n?? app.txt'])
    assert.deepEqual([await state(), (await send()).state], ['current', 'working'])
  }
})

test('GUSTA that was installed and never committed is updated and committed', async t => {
  const { change, run, state } = await room(t, { commit: false })
  await run('add', 'app.txt')
  await run('commit', '--quiet', '-m', 'first')
  await change()
  assert.deepEqual([await run('status', '--porcelain'), await state()], ['', 'current'])
})

test('a change of the owner in a file of GUSTA stops the action before anything is written, and the answer names the file', async t => {
  const cases = [
    ['uncommitted', async ({ put }) => put(SKILL, 'mine\n'), SKILL],
    ['uncommitted', async ({ put, run }) => { await put(SKILL, 'mine\n'); await run('add', SKILL) }, SKILL],
    ['uncommitted', async ({ at }) => rm(at(GONE)), GONE],
    ['uncommitted', async ({ at, put }) => put(LOCK, `${await readFile(at(LOCK), 'utf8')}\n`), LOCK],
    ['changed', async ({ put, run }) => { await put(SKILL, 'mine\n'); await run('commit', '--quiet', '-am', 'mine') }, SKILL],
    ['changed', async ({ put, run }) => { await put(GONE, 'mine\n'); await run('commit', '--quiet', '-am', 'mine') }, GONE],
  ]
  for (const [reason, edit, file] of cases) {
    const made = await room(t)
    await edit(made)
    const before = await made.folder()
    await assert.rejects(made.change(), refused(reason, { files: [file], words: new RegExp(`Nothing was changed.*${file.replaceAll('.', '\\.')}`) }))
    assert.deepEqual(await made.folder(), before)
    const { state, files, error } = await made.read()
    assert.deepEqual([state, files, await made.state()], ['failed', [file], 'older'])
    assert.ok(error.includes(file))
  }
  // A file of the owner's where an install would write.
  const made = await room(t, { old: false })
  await made.put(SKILL, 'mine\n')
  await assert.rejects(made.change(), refused('changed', { files: [SKILL] }))
  assert.equal(await readFile(made.at(SKILL), 'utf8'), 'mine\n')
})

test('nothing is installed while a turn or a run works in the room, and what works goes on', async t => {
  const { id, root, put, at, rooms, context, change, read, send, told, state } = await room(t), old = await readFile(at(LOCK), 'utf8')
  lockKit(root)
  await send()
  await put(LOCK, old)
  await assert.rejects(change(), refused('working', { words: /works in this room/ }))
  context.emit({ type: 'answer', text: 'done' })
  context.emit({ type: 'run', state: 'working', status: { step: '#1', saved: 0, held: 0 } })
  await assert.rejects(change(), refused('working'))
  context.emit({ type: 'run', state: 'ended', summary: { saved: [], held: [] } })
  // A run of another conversation that no engine watches.
  const { id: other } = await rooms.newConversation(id)
  const store = await openConversation(root), run = { id: 'r1', tag: 'r1' }
  context.deps.openConversation = async () => ({ ...store, runs: async conversation => conversation === other ? [run] : null })
  await assert.rejects(change(), refused('working'))
  assert.deepEqual([await read(), told(), await state()], [{ state: 'idle' }, [], 'older'])
  delete context.deps.openConversation
  assert.equal((await change()).state, 'done')
})

test('a second press starts nothing and gets the same answer, and the room stays held until the action has ended', async t => {
  const { change, read, state, send, told, context, root } = await room(t)
  let go
  const wait = new Promise(resolve => { go = resolve }), calls = []
  context.deps.projectAccess = async () => ({ invoke: async (module, name, ...args) => {
    if (name === 'installedVersion') return installedVersion(...args)
    calls.push([module, name, ...args])
    const result = await changeKit(...args)
    await wait
    return result
  } })
  const first = change(), second = change()
  while ((await read()).state !== 'running' || await installedVersion(root) !== SERVER_VERSION) await new Promise(resolve => setTimeout(resolve, 5))
  // The folder is current already. A push that fails would still take it back.
  assert.equal(await state(), 'older')
  await assert.rejects(send(), { statusCode: 409 })
  const third = change()
  go()
  const answers = await Promise.all([first, second, third])
  assert.deepEqual([answers[1], answers[2]], [answers[0], answers[0]])
  assert.deepEqual(calls, [['./hyper-kit.mjs', 'changeKit', root, { version: SERVER_VERSION, layout: null }]])
  context.deps.projectAccess = async () => null
  assert.deepEqual([told().length, (await send()).state], [2, 'working'])
})

test('the commit is published only where the push setting publishes the branch, and never with other commits', async t => {
  const on = ['- push: true', '- land: main'], off = ['- push: false', '- land: main']
  for (const [settings, prepare, publish] of [
    [off, null, 'off'],
    [on, null, 'published'],
    [[...on, '- land-via: pr'], null, 'off'],
    [on, ({ run }) => run('checkout', '--quiet', '-b', 'topic'), 'off'],
    [on, async ({ put, run }) => { await put('app.txt', 'mine\n'); await run('commit', '--quiet', '-am', 'not published') }, 'apart'],
    [on, async ({ run }) => { await run('commit', '--quiet', '--allow-empty', '-m', 'elsewhere'); await run('push', '--quiet', 'origin', 'main'); await run('reset', '--quiet', '--hard', 'HEAD^') }, 'apart'],
  ]) {
    const made = await withRemote(t, { settings })
    await prepare?.(made)
    const before = await made.tip(), done = await made.change()
    assert.deepEqual([done.publish, await made.tip()], [publish, publish === 'published' ? done.commit : before], settings.join())
    assert.ok(CONTRACT.kitPublishing.includes(publish))
    assert.equal(await made.state(), 'current')
  }
})

test('a step that fails leaves the room held, the folder as it was and no commit', async t => {
  const settings = ['- push: true', '- land: main']
  const failing = async (made, words) => {
    const before = await made.folder()
    await assert.rejects(made.change(), refused('failed', { words }))
    assert.deepEqual([await made.folder(), await made.state()], [before, before[3] ? 'older' : 'missing'])
    assert.equal((await made.read()).state, 'failed')
  }
  // The remote refuses the push.
  const pushed = await withRemote(t, { settings }), hook = path.join(pushed.remote, 'hooks/pre-receive')
  await mkdir(path.dirname(hook), { recursive: true })
  await writeFile(hook, '#!/bin/sh\nexit 1\n')
  await chmod(hook, 0o755)
  await pushed.put('staged.txt', 'staged\n')
  await pushed.run('add', 'staged.txt')
  await failing(pushed, /Nothing was changed.*rejected/)
  await rm(hook)
  assert.equal((await pushed.change()).publish, 'published')
  // The remote is gone, which shows before anything is written. Its address can carry a sign-in.
  const lost = await withRemote(t, { settings })
  await lost.run('remote', 'set-url', 'origin', 'https://user:secret@127.0.0.1:1/x.git')
  await failing(lost, /^(?!.*secret)/s)
  // Git takes neither the files nor the commit.
  for (const options of [{}, { old: false }, { old: false, commit: false }]) for (const lock of ['.git/index.lock', '.git/refs/heads/main.lock']) {
    const made = await room(t, options)
    await made.put(lock, '')
    // `git status` of the comparison reads only.
    await failing(made, /Nothing was changed/)
    await rm(made.at(lock))
    assert.equal((await made.change()).state, 'done')
  }
})

test('a folder on no branch, one in a merge and a server that waits for its restart are refused', async t => {
  const detached = await room(t)
  await detached.run('checkout', '--quiet', '--detach')
  await assert.rejects(detached.change(), refused('branch'))
  const merging = await room(t)
  await writeFile(merging.at('.git/MERGE_HEAD'), `${await merging.run('rev-parse', 'HEAD')}\n`)
  await assert.rejects(merging.change(), refused('branch'))
  const { root, change, context } = await room(t)
  assert.deepEqual(await changeKit(root, { version: '999.0.0' }), { refused: 'version' })
  context.deps.projectAccess = async () => ({ invoke: async (module, name, ...args) => { if (name === 'installedVersion') return installedVersion(...args); throw new Error('the process ended') } })
  await assert.rejects(change(), refused('failed', { words: /did not finish: the process ended/ }))
  await assert.rejects(create({ env: {}, services: { projects: { find: async () => undefined } } }).change('x'), { statusCode: 404 })
})
