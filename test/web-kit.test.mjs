import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { CONTRACT, projectId } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { changeKit, create, heldReason, installedVersion, isHeld, kitState, readKit, routes, toolKits } from '../src/web-kit.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import { installSkills, installedAgents } from '../src/installer.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'
import { git } from './helpers/vibe-fixture.mjs'

async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-'))
  // Git's own maintenance after a push may still write into the remote while it is removed.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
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
  assert.deepEqual(calls, [['./web-kit.mjs', 'installedVersion', '/closed']])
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
  rooms.model = async () => ({ tool: 'claude', tools: [{ tool: 'claude', available: true, reason: null }, { tool: 'codex', available: true, reason: null }, { tool: 'agy', available: false, reason: 'not-installed' }] })
  const kit = context.services.kit = create(context), [read, change] = routes(context, kit)
  t.after(async () => { for (const service of [kit, rooms, conversations]) await service.dispose() })
  assert.deepEqual([read, change].map(({ method, path }) => ({ method, path })), [CONTRACT.routes.roomKit, CONTRACT.routes.changeRoomKit])
  const params = { id }
  return {
    id, root, rooms, context, put, run, at, read: () => read.handler({ params }), change: body => change.handler({ params, body }),
    state: async () => (await rooms.kit(id))?.state, send: conversation => rooms.receive(id, { type: 'send', text: 'hi', conversation }),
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

// The remote refuses every push from now on.
async function refusing({ remote }) {
  const hook = path.join(remote, 'hooks/pre-receive')
  await mkdir(path.dirname(hook), { recursive: true })
  await writeFile(hook, '#!/bin/sh\nexit 1\n')
  await chmod(hook, 0o755)
}

const refused = (reason, { words = /./, files = [] } = {}) => error => {
  assert.deepEqual([error.statusCode, error.data], [reason === 'failed' ? 424 : 409, { reason, files }], error.message)
  assert.ok(CONTRACT.kitRefusals.includes(reason))
  assert.match(error.message, words)
  return true
}
const isOwn = file => file === LOCK || /^\.(?:claude\/skills|agents\/(?:skills|gusta))\/gusta(?:-[\w-]+)?\//.test(file)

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
  assert.deepEqual(rest, { state: 'done', action: 'update', from: OLD, to: SERVER_VERSION, commit, publish: 'off', land: null })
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

test('while the server moves to another version no change begins, and one that began before it ends and gets its answer', { timeout: 30_000 }, async t => {
  const { context, change, read, folder, state } = await room(t), before = await folder(), { projectAccess } = context.deps
  let moving = true, open, entered
  const gate = new Promise(resolve => { open = resolve })
  context.services.owner = { moving: () => moving }
  await assert.rejects(change(), refused('moving', { words: /moving to another version/ }))
  assert.deepEqual([await folder(), await read(), context.services.kit.changing()], [before, { state: 'idle' }, false])
  moving = false
  const works = new Promise(resolve => { entered = resolve })
  context.deps.projectAccess = async options => { entered(); await gate; return projectAccess(options) }
  const first = change()
  await works
  moving = true
  assert.equal(context.services.kit.changing(), true, 'the move waits for it')
  const second = change()
  await new Promise(resolve => setImmediate(resolve))
  open()
  assert.deepEqual([(await first).state, await second, context.services.kit.changing(), await state()], ['done', await first, false, 'current'])
})

// The server's own update (WEB-46). `until` waits for what a promise of no caller does.
const until = async holds => { for (let left = 1000; !await holds(); left--) { assert.ok(left, 'it did not happen'); await new Promise(resolve => setTimeout(resolve, 5)) } }

test('the server updates an older GUSTA by itself at each start, and leaves a missing, a newer and a current one as they are', async t => {
  const { id, context, read, run, state, send, told } = await room(t), head = await run('rev-parse', 'main')
  const tries = await context.services.kit.updateOlder()
  assert.deepEqual([...tries.keys()], [id])
  await tries.get(id)
  const { action, from, to, commit } = await read()
  assert.deepEqual([action, from, to, commit, await run('rev-parse', 'main^')], ['update', OLD, SERVER_VERSION, await run('rev-parse', 'main'), head])
  assert.deepEqual([told().map(change => change.state), await state(), (await send()).state], [['running', 'done'], 'current', 'working'])
  context.emit({ type: 'answer', text: 'done' })

  for (const [name, version] of [['missing', null], ['newer', '999.0.0'], ['current', SERVER_VERSION]]) {
    const made = await room(t, { old: false })
    if (version) lockKit(made.root, version)
    const before = await made.folder()
    assert.equal(await made.state(), name)
    assert.equal((await made.context.services.kit.updateOlder()).size, 0)
    assert.deepEqual([await made.folder(), made.told(), await made.read()], [before, [], { state: 'idle' }], name)
  }
})

test('an update that never ends and one that fails hold back no other project', { timeout: 30_000 }, async t => {
  const [stuck, failing, fine] = [await room(t), await room(t), await room(t)], { services, deps } = stuck.context
  const entries = [stuck, failing, fine].map(({ id, root }) => ({ id, name: 'app', root }))
  services.projects = { list: async () => entries, find: async key => entries.find(({ id }) => id === key) }
  await failing.put(SKILL, 'mine\n')
  let open
  const gate = new Promise(resolve => { open = resolve })
  deps.projectAccess = async () => ({ invoke: async (module, name, root, ...args) => {
    if (name === 'installedVersion') return installedVersion(root)
    if (root === stuck.root) await gate
    return changeKit(root, ...args)
  } })
  const tries = await services.kit.updateOlder()
  assert.equal(tries.size, 3)
  await Promise.all([failing, fine].map(({ id }) => tries.get(id)))
  assert.deepEqual(await Promise.all([stuck, failing, fine].map(async ({ id }) => (await services.kit.read(id)).state)), ['running', 'failed', 'done'])
  assert.deepEqual([await installedVersion(fine.root), await installedVersion(stuck.root)], [SERVER_VERSION, OLD])
  open()
  await tries.get(stuck.id)
  assert.equal(await installedVersion(stuck.root), SERVER_VERSION)
})

test('with a turn or a run at work the update is put off without a word, and runs right after the last one has ended', async t => {
  const { id, root, put, at, context, read, send, told, state } = await room(t), old = await readFile(at(LOCK), 'utf8')
  const { kit } = context.services, emit = frame => context.emit(frame)
  lockKit(root)
  await send()
  await put(LOCK, old)
  const tries = await kit.updateOlder()
  await tries.get(id)
  assert.deepEqual([await read(), told()], [{ state: 'idle' }, []])
  emit({ type: 'run', state: 'working', status: { step: '#1', saved: 0, held: 0 } })
  emit({ type: 'answer', text: 'done' })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual([await read(), told(), await state()], [{ state: 'idle' }, [], 'older'], 'the run works on')
  emit({ type: 'run', state: 'ended', summary: { saved: [], held: [] } })
  await until(async () => (await read()).state === 'done')
  assert.equal(await state(), 'current')
})

test('a server that does not update by itself does nothing after the end of a turn', async t => {
  const { root, put, at, context, read, send, state } = await room(t), old = await readFile(at(LOCK), 'utf8')
  lockKit(root)
  await send()
  await put(LOCK, old)
  context.emit({ type: 'answer', text: 'done' })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual([await read(), await state()], [{ state: 'idle' }, 'older'])
})

test('an uncommitted change fails the update with its file, and it is tried again only after the end of work and at the next start', async t => {
  const made = await room(t), { id, context, put, run, change, read, told, folder, state } = made, { kit } = context.services
  await put(SKILL, 'mine\n')
  const before = await folder()
  await (await kit.updateOlder()).get(id)
  const { state: ended, reason, files } = await read()
  assert.deepEqual([ended, reason, files, await folder(), await state()], ['failed', 'uncommitted', [SKILL], before, 'older'])
  // Reading the room is no reason to try, and the button still works.
  await assert.rejects(change(), refused('uncommitted', { files: [SKILL] }))
  assert.equal(told().length, 4)
  // Each end is one try. However many come during one, a single one more follows.
  kit.workEnded(id)
  await until(async () => told().length === 6 && !kit.changing())
  for (let end = 0; end < 4; end++) kit.workEnded(id)
  await until(async () => told().length === 10 && !kit.changing())
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(told().length, 10)
  await run('checkout', '--', SKILL)
  assert.equal(await state(), 'older')
  await (await kit.updateOlder()).get(id)
  assert.deepEqual([(await read()).state, await state()], ['done', 'current'])
})

test('a press while the server updates by itself starts nothing and gets its answer, and no try begins during a move or after a stop', { timeout: 30_000 }, async t => {
  const { id, context, change, read, told } = await room(t), { kit } = context.services
  context.services.owner = { moving: () => true }
  await (await kit.updateOlder()).get(id)
  assert.deepEqual([await read(), told()], [{ state: 'idle' }, []])
  delete context.services.owner
  const own = (await kit.updateOlder()).get(id), pressed = await change()
  await own
  assert.deepEqual([pressed.state, await read(), told().length], ['done', pressed, 2])

  const stopped = await room(t)
  await stopped.context.services.kit.dispose()
  await (await stopped.context.services.kit.updateOlder()).get(stopped.id)
  assert.deepEqual(stopped.told(), [])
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
  // A lock read while the install writes it is not JSON yet.
  const installed = () => installedVersion(root).catch(() => null)
  while ((await read()).state !== 'running' || await installed() !== SERVER_VERSION) await new Promise(resolve => setTimeout(resolve, 5))
  // The folder is current already. A push that fails would still take it back.
  assert.equal(await state(), 'older')
  await assert.rejects(send(), { statusCode: 409 })
  const third = change()
  go()
  const answers = await Promise.all([first, second, third])
  assert.deepEqual([answers[1], answers[2]], [answers[0], answers[0]])
  assert.deepEqual(calls, [['./web-kit.mjs', 'changeKit', root, { version: SERVER_VERSION, layout: null }]])
  context.deps.projectAccess = async () => null
  assert.deepEqual([told().length, (await send()).state], [2, 'working'])
})

// The project's `push` setting has no say in what an install or update publishes.
const PUSHES = [[], ['- push: false'], ['- push: true'], ['- push: true', '- land-via: pr']]

test('the commit on the land branch is published whatever the push setting says, and never with other commits', async t => {
  for (const [settings, prepare, publish] of [
    ...PUSHES.map(push => [push, null, 'published']),
    [[], async ({ put, run }) => { await put('app.txt', 'mine\n'); await run('commit', '--quiet', '-am', 'not published') }, 'apart'],
    // A branch that is only behind the remote one moves on to it first, so the commit is alone on top of it.
    [[], async ({ run }) => { await run('commit', '--quiet', '--allow-empty', '-m', 'elsewhere'); await run('push', '--quiet', 'origin', 'main'); await run('reset', '--quiet', '--hard', 'HEAD^') }, 'published'],
    [[], ({ remote }) => git(remote, 'update-ref', '-d', 'refs/heads/main'), 'absent'],
    [[], ({ run }) => run('remote', 'remove', 'origin'), 'off'],
  ]) {
    const made = await withRemote(t, { settings: [...settings, '- land: main'] })
    await prepare?.(made)
    const tip = () => made.tip().catch(() => null), before = await tip(), done = await made.change()
    assert.deepEqual([done.publish, done.publishDetail, done.land, await tip()], [publish, undefined, null, publish === 'published' ? done.commit : before], settings.join())
    assert.equal(done.commit, await made.run('rev-parse', 'main'))
    assert.ok(CONTRACT.kitPublishing.includes(publish))
    assert.equal(await made.state(), 'current')
  }
})

test('the commit on another branch is published only when the remote has that branch as it was before', async t => {
  const push = ({ run }) => run('push', '--quiet', 'origin', 'topic')
  for (const [prepare, publish] of [
    [null, 'absent'],
    [push, 'published'],
    [async made => { await push(made); await made.run('commit', '--quiet', '--allow-empty', '-m', 'not published') }, 'apart'],
    [async made => { await made.run('commit', '--quiet', '--allow-empty', '-m', 'elsewhere'); await push(made); await made.run('reset', '--quiet', '--hard', 'HEAD^') }, 'apart'],
  ]) {
    const made = await withRemote(t, { settings: ['- land: main'] }), topic = () => git(made.remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/topic').catch(() => null)
    await made.run('checkout', '--quiet', '-b', 'topic')
    await prepare?.(made)
    const before = await topic(), done = await made.change()
    assert.deepEqual([done.publish, await topic()], [publish, publish === 'published' ? done.commit : before])
    // The land branch has an answer of its own.
    assert.deepEqual([done.land, done.landPublish, await made.tip()], ['committed', 'published', await made.run('rev-parse', 'main')])
  }
})

// A commit on the remote's main that the project lacks, made from a second clone. `update`: it holds the server's GUSTA,
// or the GUSTA of the version it names. `file`: the file of the project it writes.
async function ahead({ root, remote }, { update = false, file = 'other.txt' } = {}) {
  const clone = await mkdtemp(path.join(path.dirname(root), 'clone-')), run = (...args) => git(clone, ...args)
  await run('clone', '--quiet', remote, '.')
  await run('config', 'user.name', 'Other')
  await run('config', 'user.email', 'other@example.com')
  await writeFile(path.join(clone, file), 'other\n')
  if (update) await installSkills({ targetRoot: clone, ...update !== true && { packageVersion: update } })
  await run('add', '--all')
  await run('commit', '--quiet', '-m', update ? 'the update, made elsewhere' : 'work elsewhere')
  await run('push', '--quiet', 'origin', 'main')
  return run('rev-parse', 'HEAD')
}
const LAND = ['- push: false', '- land: main']

test('on the land branch the update first moves on to the remote one, and commits nothing when that holds the update', async t => {
  for (const settings of [LAND, ['- push: true', '- land: main']]) {
    const made = await withRemote(t, { settings }), theirs = await ahead(made, { update: true })
    const done = await made.change()
    assert.deepEqual([done.state, done.commit, done.publish, done.land], ['done', theirs, 'published', null])
    assert.deepEqual([await made.run('rev-parse', 'main'), await made.tip(), await made.run('status', '--porcelain')], [theirs, theirs, ''])
    assert.equal(await readFile(made.at('other.txt'), 'utf8'), 'other\n')
    assert.deepEqual([await made.state(), (await made.send()).state], ['current', 'working'])
  }
  // A remote commit without the update becomes the parent of the update's commit.
  const made = await withRemote(t, { settings: LAND }), theirs = await ahead(made)
  const done = await made.change()
  assert.deepEqual([await made.run('rev-parse', 'main^'), await made.run('rev-parse', 'main'), await made.tip()], [theirs, done.commit, done.commit])
  assert.equal(await made.run('log', '-1', '--format=%s'), `Update GUSTA to ${SERVER_VERSION}`)
})

test('from another branch the land branch moves on to the remote one before it is compared, and its folder follows', async t => {
  for (const update of [true, false]) for (const holder of [false, true]) {
    const made = await withRemote(t, { settings: LAND }), there = path.join(path.dirname(made.root), 'beside')
    await made.run('checkout', '--quiet', '-b', 'topic')
    if (holder) await made.run('worktree', 'add', '--quiet', there, 'main')
    const head = await made.run('rev-parse', 'topic'), theirs = await ahead(made, { update })
    const done = await changeKit(made.root, { version: SERVER_VERSION }), main = await made.run('rev-parse', 'main')
    assert.deepEqual([done.land, await made.run('rev-parse', update ? 'main' : 'main^'), await made.run('rev-parse', 'topic^')], [update ? 'same' : 'committed', theirs, head])
    assert.deepEqual(await kitOf(made.run, 'main'), await kitOf(made.run, 'topic'))
    if (holder) assert.deepEqual([await git(there, 'rev-parse', 'HEAD'), await git(there, 'status', '--porcelain'), await readFile(path.join(there, 'other.txt'), 'utf8')], [main, '', 'other\n'])
  }
})

test('a land branch with a commit of its own is neither moved nor merged, and the update commits as without a remote', async t => {
  for (const topic of [false, true]) {
    const made = await withRemote(t, { settings: LAND })
    await made.run('commit', '--quiet', '--allow-empty', '-m', 'not published')
    const mine = await made.run('rev-parse', 'main'), theirs = await ahead(made, { update: true })
    if (topic) await made.run('checkout', '--quiet', '-b', 'topic')
    const done = await changeKit(made.root, { version: SERVER_VERSION })
    assert.deepEqual([await made.run('rev-parse', 'main^'), await made.run('rev-list', '--merges', 'main'), await made.tip()], [mine, '', theirs])
    assert.deepEqual([done.land, await made.run('rev-parse', 'HEAD')], [topic ? 'committed' : null, done.commit])
  }
})

test('an uncommitted change in the way of the move leaves the folder and the land branch as they were', async t => {
  // In the room's own folder.
  const made = await withRemote(t, { settings: LAND })
  await ahead(made, { update: true })
  await made.put(SKILL, 'mine\n')
  const before = await made.folder()
  await assert.rejects(made.change(), refused('uncommitted', { files: [SKILL] }))
  assert.deepEqual([await made.folder(), await made.state()], [before, 'older'])
  // In another folder that has the land branch checked out.
  const other = await withRemote(t, { settings: LAND }), there = path.join(path.dirname(other.root), 'beside')
  await other.run('checkout', '--quiet', '-b', 'topic')
  await other.run('worktree', 'add', '--quiet', there, 'main')
  await ahead(other, { update: true })
  await writeFile(path.join(there, SKILL), 'mine\n')
  const main = await other.run('rev-parse', 'main'), done = await changeKit(other.root, { version: SERVER_VERSION })
  assert.deepEqual([done.land, done.landReason, done.landFiles], ['refused', 'uncommitted', [SKILL]])
  assert.deepEqual([await other.run('rev-parse', 'main'), await other.run('rev-parse', 'topic'), await readFile(path.join(there, SKILL), 'utf8')], [main, done.commit, 'mine\n'])
})

test('a change in a file of the project in the way of the move is no reason to commit apart from the remote land branch', async t => {
  // In the room's own folder, with the files of GUSTA as they were committed.
  const made = await withRemote(t, { settings: ['- push: true', '- land: main'] }), theirs = await ahead(made, { file: 'app.txt' })
  await made.put('app.txt', 'mine\n')
  const before = await made.folder()
  await assert.rejects(made.change(), refused('uncommitted', { words: /app\.txt/, files: ['app.txt'] }))
  assert.deepEqual([await made.folder(), await made.state(), await made.tip()], [before, 'older', theirs])
  // In another folder that has the land branch checked out: the folder's branch alone gets the update.
  const other = await withRemote(t, { settings: LAND }), there = path.join(path.dirname(other.root), 'beside')
  await other.run('checkout', '--quiet', '-b', 'topic')
  await other.run('worktree', 'add', '--quiet', there, 'main')
  await ahead(other, { file: 'app.txt' })
  await writeFile(path.join(there, 'app.txt'), 'mine\n')
  const main = await other.run('rev-parse', 'main'), done = await changeKit(other.root, { version: SERVER_VERSION })
  assert.deepEqual([done.land, done.landReason, done.landFiles], ['refused', 'uncommitted', ['app.txt']])
  assert.match(done.landDetail, /./)
  assert.deepEqual([await other.run('rev-parse', 'main'), await other.run('rev-parse', 'topic'), await readFile(path.join(there, 'app.txt'), 'utf8')], [main, done.commit, 'mine\n'])
  // A file that no commit of the folder has stands in the way too.
  const third = await withRemote(t, { settings: LAND })
  await ahead(third)
  await third.put('other.txt', 'mine\n')
  const kept = await third.folder()
  await assert.rejects(third.change(), refused('uncommitted', { files: ['other.txt'] }))
  assert.deepEqual(await third.folder(), kept)
})

test('a remote land branch with a newer GUSTA than the server\'s is taken and kept: nothing is installed, committed or published', async t => {
  const NEWER = '999.0.0'
  for (const settings of [LAND, ['- push: true', '- land: main']]) {
    const made = await withRemote(t, { settings }), theirs = await ahead(made, { update: NEWER })
    const done = await made.change()
    assert.deepEqual([done.state, done.commit, done.to, done.publish, done.land], ['done', theirs, NEWER, 'published', null])
    assert.deepEqual([await made.run('rev-parse', 'main'), await made.tip(), await made.run('status', '--porcelain')], [theirs, theirs, ''])
    assert.deepEqual([await installedVersion(made.root), await made.state(), (await made.send()).state], [NEWER, 'newer', 'working'])
  }
})

// A project whose land branch is main, with its folder on another branch.
async function onTopic(t, { settings = ['- land: main'], ...options } = {}) {
  const made = await room(t, { settings, ...options })
  await made.run('checkout', '--quiet', '-b', 'topic')
  return { ...made, kit: () => changeKit(made.root, { version: SERVER_VERSION }), land: () => made.run('rev-parse', 'main') }
}
// The files of GUSTA that a commit has, with what they hold.
const kitOf = async (run, commit) => (await run('ls-tree', '-r', '--full-tree', commit)).split('\n').filter(row => isOwn(row.split('\t')[1]))

test('from another branch the land branch gets the same files of GUSTA in one commit of their own', async t => {
  for (const options of [{}, { old: false }]) {
    const { run, put, kit, land } = await onTopic(t, options)
    // Neither branch's own work goes to the other.
    await put('topic.txt', 'topic\n')
    await run('add', 'topic.txt')
    await run('commit', '--quiet', '-m', 'work on topic')
    const before = await land(), done = await kit()
    assert.deepEqual([done.land, done.landDetail], ['committed', undefined])
    assert.deepEqual([await run('rev-parse', 'main^'), await run('rev-parse', 'topic')], [before, done.commit])
    assert.equal(await run('log', '-1', '--format=%s', 'main'), await run('log', '-1', '--format=%s', 'topic'))
    assert.ok((await run('diff', '--name-only', before, 'main')).split('\n').every(isOwn))
    assert.deepEqual(await kitOf(run, 'main'), await kitOf(run, 'topic'))
    assert.deepEqual([await run('symbolic-ref', '--short', 'HEAD'), await run('status', '--porcelain')], ['topic', ''])
  }
})

test('on the land branch, or without one, no other branch moves', async t => {
  for (const [settings, branch] of [[['- land: main'], 'main'], [undefined, 'topic'], [['- land: current'], 'topic']]) {
    const { root, run } = await room(t, { settings })
    if (branch !== 'main') await run('checkout', '--quiet', '-b', branch)
    const before = await run('rev-parse', 'HEAD'), done = await changeKit(root, { version: SERVER_VERSION })
    assert.equal(done.land, null)
    assert.equal(await run('rev-parse', `${branch}^`), before)
    if (branch !== 'main') assert.equal(await run('rev-parse', 'main'), before)
  }
})

// The land branch checked out beside the folder, as a conversation's workspace would be.
async function beside(t, options) {
  const made = await onTopic(t, options), there = path.join(path.dirname(made.root), 'beside')
  await made.run('worktree', 'add', '--quiet', there, 'main')
  return { ...made, there }
}

test('a folder that has the land branch checked out follows it', async t => {
  const { run, there, kit, land, at } = await beside(t)
  await writeFile(path.join(there, 'app.txt'), 'mine\n')
  const before = await land()
  assert.equal((await kit()).land, 'committed')
  assert.deepEqual([await run('rev-parse', 'main^'), (await git(there, 'status', '--porcelain')).trim()], [before, 'M app.txt'])
  assert.equal(await readFile(path.join(there, SKILL), 'utf8'), await readFile(at(SKILL), 'utf8'))
})

test('a change in a file of GUSTA where the land branch is checked out keeps the land branch, and the folder keeps its commit', async t => {
  for (const file of [SKILL, LOCK]) {
    const { run, there, kit, land, at } = await beside(t)
    const mine = `${await readFile(path.join(there, file), 'utf8')}\n`
    await writeFile(path.join(there, file), mine)
    const before = await land(), done = await kit()
    assert.deepEqual([done.land, done.landReason, done.landFiles], ['refused', 'uncommitted', [file]])
    assert.match(done.landDetail, /overwritten by merge/)
    assert.deepEqual([await land(), await run('rev-parse', 'topic'), await readFile(path.join(there, file), 'utf8')], [before, done.commit, mine])
  }
  // The owner reads it as a sentence with the file.
  const { there, change } = await beside(t)
  await writeFile(path.join(there, SKILL), 'mine\n')
  const done = await change()
  assert.deepEqual([done.state, done.land], ['done', 'refused'])
  assert.ok(done.landDetail.includes(SKILL) && !done.landDetail.includes('\n'), done.landDetail)
  // A file the project ignores, where the land branch would get one, is not overwritten either.
  const ignoring = await beside(t, { old: false })
  await mkdir(path.dirname(path.join(ignoring.there, SKILL)), { recursive: true })
  await writeFile(path.join(ignoring.there, SKILL), 'mine\n')
  await writeFile(path.join(ignoring.root, '.git/info/exclude'), '.claude/\n')
  const before = await ignoring.land(), refusal = await ignoring.kit()
  assert.equal(refusal.land, 'refused')
  assert.deepEqual([await ignoring.land(), await readFile(path.join(ignoring.there, SKILL), 'utf8')], [before, 'mine\n'])
})

test('a land branch that holds what is not GUSTA\'s to replace, or that is not there, is left as it is', async t => {
  const onMain = async (made, edit) => {
    await made.run('checkout', '--quiet', 'main')
    await edit(made)
    await made.run('add', '--all')
    await made.run('commit', '--quiet', '-m', 'on main')
    await made.run('checkout', '--quiet', 'topic')
  }
  const cases = [
    ['changed', [SKILL], {}, ({ put }) => put(SKILL, 'mine\n')],
    ['changed', [GONE], {}, ({ put }) => put(GONE, 'mine\n')],
    ['changed', [SKILL], { old: false }, ({ put }) => put(SKILL, 'mine\n')],
    ['changed', ['.claude/skills'], { old: false }, ({ put }) => put('.claude/skills', 'mine\n')],
    ['newer', [], {}, async ({ put, at }) => put(LOCK, JSON.stringify({ ...JSON.parse(await readFile(at(LOCK), 'utf8')), packageVersion: '999.0.0' }))],
  ]
  for (const [reason, files, options, edit] of cases) {
    const made = await onTopic(t, options)
    await onMain(made, edit)
    const before = await made.land(), done = await made.kit()
    assert.deepEqual([done.land, done.landReason, done.landFiles], ['refused', reason, files], done.landDetail)
    assert.deepEqual([await made.land(), await made.run('rev-parse', 'topic')], [before, done.commit])
  }
  const gone = await onTopic(t)
  await gone.run('branch', '--quiet', '-D', 'main')
  const done = await gone.change()
  assert.deepEqual([done.state, done.land], ['done', 'refused'])
  assert.match(done.landDetail, /main/)
})

test('a land branch that has the files already gets no commit', async t => {
  // The lock names the time of an install: one time, so that two installs write the same.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01') })
  const { run, kit, land, root } = await onTopic(t)
  await kit()
  const before = await land()
  await run('reset', '--quiet', '--hard', 'HEAD^')
  assert.deepEqual([(await changeKit(root, { version: SERVER_VERSION })).land, await land()], ['same', before])
})

test('from another branch the commit on the land branch is published whatever the push setting says, and never with other commits', async t => {
  for (const [settings, prepare, landPublish] of [
    ...PUSHES.map(push => [push, null, 'published']),
    [[], async ({ run }) => { await run('checkout', '--quiet', 'main'); await run('commit', '--quiet', '--allow-empty', '-m', 'not published'); await run('checkout', '--quiet', 'topic') }, 'apart'],
    [[], ({ remote }) => git(remote, 'update-ref', '-d', 'refs/heads/main'), 'absent'],
    [[], ({ run }) => run('remote', 'remove', 'origin'), 'off'],
  ]) {
    const made = await withRemote(t, { settings: [...settings, '- land: main'] })
    await made.run('checkout', '--quiet', '-b', 'topic')
    await prepare?.(made)
    const tip = () => made.tip().catch(() => null), before = await tip(), done = await made.change()
    assert.deepEqual([done.publish, done.land, done.landPublish, done.landPublishDetail, done.landDetail],
      [landPublish === 'off' ? 'off' : 'absent', 'committed', landPublish, undefined, undefined], settings.join())
    assert.equal(await tip(), landPublish === 'published' ? await made.run('rev-parse', 'main') : before, settings.join())
  }
})

test('a push the remote refuses, or a remote that cannot be read, leaves both commits, and the answer has the line of Git', async t => {
  for (const [prepare, words] of [
    [refusing, /rejected/],
    // Its address can carry a sign-in.
    [({ run }) => run('remote', 'set-url', 'origin', 'https://user:secret@127.0.0.1:1/x.git'), /^(?!.*secret)./],
  ]) {
    const made = await withRemote(t, { settings: ['- land: main'] })
    await made.run('checkout', '--quiet', '-b', 'topic')
    await made.run('push', '--quiet', 'origin', 'topic')
    await prepare(made)
    const before = await made.tip(), done = await made.change()
    assert.deepEqual([done.state, done.publish, done.land, done.landPublish, done.landDetail], ['done', 'failed', 'committed', 'failed', undefined])
    for (const detail of [done.publishDetail, done.landPublishDetail]) {
      assert.match(detail, words)
      assert.ok(!detail.includes('\n'))
    }
    assert.deepEqual([await made.tip(), await git(made.remote, 'rev-parse', 'topic')], [before, before])
    assert.deepEqual([await made.run('rev-parse', 'topic^'), await made.run('rev-parse', 'main^'), await made.run('rev-parse', 'topic')], [before, before, done.commit])
    assert.deepEqual([await installedVersion(made.root), await made.run('status', '--porcelain'), await made.state()], [SERVER_VERSION, '', 'current'])
  }
})

test('a step that fails leaves the room held, the folder as it was and no commit', async t => {
  const failing = async (made, words) => {
    const before = await made.folder()
    await assert.rejects(made.change(), refused('failed', { words }))
    assert.deepEqual([await made.folder(), await made.state()], [before, before[3] ? 'older' : 'missing'])
    assert.equal((await made.read()).state, 'failed')
  }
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

// A project with the server's GUSTA for Claude alone, committed. Its room is not held, and its coordinator is Codex.
const AGENTS = '.agents/skills/gusta/SKILL.md'
async function forClaude(t, { settings = ['- land: main'], version } = {}) {
  const made = await room(t, { old: false, settings: [...settings, '- orchestrator: codex'] })
  await installSkills({ targetRoot: made.root, agents: ['claude'], ...version && { packageVersion: version } })
  await made.run('add', '--all')
  await made.run('commit', '--quiet', '-m', 'GUSTA for Claude')
  return made
}
const lacks = { statusCode: 409, data: { state: 'idle', status: '', reason: 'tool-kit', tool: 'codex' } }

test('in a room that is not held one call installs GUSTA for a tool beside what the project has, and its message then begins a turn', async t => {
  const { id, root, rooms, change, read, state, send, told, run, put } = await forClaude(t)
  await run('checkout', '--quiet', '-b', 'topic')
  await put('app.txt', 'two\n')
  const head = await run('rev-parse', 'HEAD'), tools = ['claude', 'codex', 'agy']
  assert.deepEqual([await state(), await toolKits(root, tools)], ['current', { claude: true, codex: false, agy: false }])
  await assert.rejects(send(), lacks)
  await assert.rejects(change(), refused('not-held'))
  await assert.rejects(change({}), refused('not-held'))

  const { at: time, ...done } = await change({ tool: 'codex' }), commit = await run('rev-parse', 'topic')
  assert.deepEqual(done, { state: 'done', action: 'install', from: SERVER_VERSION, to: SERVER_VERSION, tool: 'codex', commit, publish: 'off', land: 'committed', landPublish: 'off' })
  assert.deepEqual([await read(), told().map(({ state, tool }) => [state, tool])], [{ ...done, at: time }, [['running', 'codex'], ['done', 'codex']]])
  // One commit of GUSTA's own files on the folder's branch, and the land branch has the same files.
  assert.deepEqual([await run('rev-parse', 'topic^'), await run('rev-parse', 'main^')], [head, head])
  const changed = (await run('diff', '--name-only', head, 'topic')).split('\n')
  assert.ok(changed.includes('.codex/skills/gusta/SKILL.md') && changed.includes(LOCK) && changed.every(file => file === LOCK || file.startsWith('.codex/')), changed.join())
  assert.deepEqual(await kitOf(run, 'main'), await kitOf(run, 'topic'))
  assert.deepEqual([(await installedAgents(root)).sort(), await run('status', '--porcelain')], [['claude', 'codex'], 'M app.txt'])
  assert.deepEqual(await toolKits(root, tools), { claude: true, codex: true, agy: false })

  // The project has it now: no commit, and the call answers done.
  const { at, ...again } = await change({ tool: 'codex' })
  assert.deepEqual([again, await run('rev-parse', 'topic'), await run('rev-parse', 'main^')], [{ state: 'done', action: 'install', from: SERVER_VERSION, to: SERVER_VERSION, tool: 'codex', land: null }, commit, head])
  assert.deepEqual([await state(), (await send()).state], ['current', 'working'])
})

test('the install for a tool publishes its commits as an update does', async t => {
  const made = await forClaude(t), remote = path.join(path.dirname(made.root), 'remote.git')
  await git(path.dirname(made.root), 'init', '--quiet', '--bare', '--initial-branch=main', remote)
  await made.run('remote', 'add', 'origin', remote)
  await made.run('push', '--quiet', 'origin', 'main')
  await made.run('checkout', '--quiet', '-b', 'topic')
  const done = await made.change({ tool: 'codex' })
  assert.deepEqual([done.publish, done.land, done.landPublish], ['absent', 'committed', 'published'])
  assert.equal(await git(remote, 'for-each-ref', '--format=%(refname) %(objectname)'), `refs/heads/main ${await made.run('rev-parse', 'main')}`)
})

test('the install for a tool is refused before anything starts for a tool that cannot run and while the room works, and a newer project gets nothing', async t => {
  const { root, change, read, send, told, folder, context, put, run, state } = await forClaude(t), before = await folder()
  for (const tool of ['agy', 'none', 5]) await assert.rejects(change({ tool }), refused('tool', { words: /cannot run in this room/ }))
  // A turn works there.
  await put(AGENTS, '')
  await send()
  await rm(path.join(root, '.agents'), { recursive: true })
  await assert.rejects(change({ tool: 'codex' }), refused('working'))
  context.emit({ type: 'answer', text: 'done' })
  assert.deepEqual([await read(), told(), await folder()], [{ state: 'idle' }, [], before])

  const lock = JSON.parse(await readFile(path.join(root, LOCK), 'utf8'))
  await put(LOCK, JSON.stringify({ ...lock, packageVersion: '999.0.0' }))
  await run('commit', '--quiet', '--all', '-m', 'a newer GUSTA')
  const newer = await folder()
  assert.equal(await state(), 'newer')
  await assert.rejects(change({ tool: 'codex' }), refused('newer', { words: /999\.0\.0 is newer than the server's/ }))
  assert.deepEqual([await folder(), told().map(({ state, reason }) => [state, reason])], [newer, [['running', undefined], ['failed', 'newer']]])
})

test('a held room ignores the tool: the call is the ordinary update', async t => {
  const { change } = await room(t)
  const { action, from, to, tool } = await change({ tool: 'codex' })
  assert.deepEqual({ action, from, to, tool }, { action: 'update', from: OLD, to: SERVER_VERSION, tool: undefined })
})

test('whether the project has GUSTA for a tool is read from the land branch when it names one that exists, else from its folder', async t => {
  const tools = ['claude', 'codex']
  for (const [settings, expected] of [[['- land: main'], { claude: true, codex: false }], [['- land: none'], { claude: true, codex: true }], [[], { claude: true, codex: true }]]) {
    const { root, put } = await forClaude(t, { settings })
    // In the folder alone, not in a commit.
    await put(AGENTS, '')
    assert.deepEqual(await toolKits(root, tools), expected)
  }
})
