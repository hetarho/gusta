// The workspaces of the conversations of a room (WEB-41), with a small real repository and a played engine.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ENV, envNames } from '../src/env-names.mjs'
import { CONTRACT, projectId } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as kitModule from '../src/web-kit.mjs'
import * as progressModule from '../src/web-progress.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import * as workspacesModule from '../src/web-workspaces.mjs'
import { publishSessionBranch } from '../src/session-publish.mjs'
import { readSetting, vibeSettings } from '../src/settings.mjs'
import { registeredProjects, registerProject } from '../src/project-registry.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { sketchServe, sketchStatus, sketchStop } from '../src/vibe-sketch.mjs'
import { vibeWorkFolder } from '../src/work-folder.mjs'
import { git as runGit } from '../src/workspace.mjs'
import { git } from './helpers/vibe-fixture.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'

const SKILL = '.claude/skills/gusta/SKILL.md'

// `arch`: the text of ARCH.md. `deps`: replaces what the rooms get.
async function setup(t, { commit = true, skills = true, arch, deps } = {}) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-workspaces-')))
  const saved = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(key => [key, process.env[key]])
  Object.assign(process.env, { XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') })
  const services = []
  t.after(async () => {
    for (const service of services) await service.dispose()
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    await rm(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'app')
  const write = async (file, text, folder = root) => {
    await mkdir(path.dirname(path.join(folder, file)), { recursive: true })
    await writeFile(path.join(folder, file), text)
  }
  await write('spec/SETTINGS.md', '# SETTINGS\n\n- orchestrator: claude\n- land: main\n')
  await write('a.txt', 'one\n')
  if (skills) await write(SKILL, '')
  lockKit(root)
  if (arch) await write('spec/ssot/ARCH.md', arch)
  await git(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'T'], ['user.email', 't@example.test']]) await git(root, 'config', key, value)
  if (commit) {
    await git(root, 'add', '.')
    await git(root, 'commit', '-qm', 'first')
  }
  const id = projectId(root), project = { id, name: 'app', root }, engines = []
  const journal = createJournal({ dir: path.join(base, 'events') })
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600', env: { XDG_STATE_HOME: path.join(base, 'state') },
    services: { projects: { list: async () => [project], find: async key => key === id ? project : undefined } },
    deps: {
      projectAccess: async () => null,
      editorChat: async options => {
        const engine = { conversation: options.conversation, folder: options.targetRoot, project: options.project, received: [], disposed: false }
        engines.push(engine)
        return {
          receive: async frame => {
            engine.received.push(frame.type)
            if (frame.type !== 'send') return
            options.emit({ type: 'start', text: frame.text, speaker: 'claude' })
            options.emit({ type: 'answer', text: 'done' })
          },
          carry: async () => {},
          dispose: () => { engine.disposed = true },
        }
      }, ...deps,
    },
  }
  const room = { base, root, id, context, engines, write,
    start() {
      room.conversations = context.services.conversations = conversationsModule.create(context)
      room.rooms = roomsModule.create(context)
      services.push(room.rooms, room.conversations)
    },
    async restart() {
      await room.rooms.dispose()
      await room.conversations.dispose()
      room.start()
    },
    // Sends into a conversation and returns the folder its engine works in.
    async send(conversation, text = 'hi') {
      await room.rooms.receive(id, { type: 'send', text, ...(conversation && { conversation }) })
      // The check at the end of the turn has passed too.
      await room.rooms.settled()
      return engines.findLast(engine => engine.conversation === (conversation ?? room.conversations.last(`room:${id}`))).folder
    },
    // Another conversation with a message: an empty one would be given again.
    async further() {
      const conversation = await room.another()
      await room.send(conversation)
      return conversation
    },
    // The work folder of a conversation, as its coordinator's command makes it.
    work: async conversation => (await workspacesModule.openWorkspace(root, conversation)).folder,
    // A turn of an earlier version was cut in the workspace of each, by a tool that goes on nowhere else (WEB-41).
    async cut(...conversations) {
      context.deps.resumesAnywhere = []
      await room.rooms.dispose()
      for (const conversation of conversations) {
        journal.append(`room:${id}`, 'session', { tool: 'claude', id: 'earlier' }, conversation)
        journal.append(`room:${id}`, 'frame', { type: 'start', text: 'cut', speaker: 'claude' }, conversation)
      }
      await room.conversations.dispose()
      room.start()
      await room.rooms.cutShown
    },
    async another() { return (await room.rooms.newConversation(id)).id },
    frames: conversation => journal.since(0, [`room:${id}`]).filter(event => event.kind === 'frame' && event.conversation === conversation).map(({ data }) => data),
  }
  room.start()
  return room
}

test('every conversation runs in the project folder, whatever branch it is on, and a message alone makes no worktree', async t => {
  const { root, engines, id, rooms, send, another, conversations } = await setup(t)
  await git(root, 'checkout', '-qb', 'topic')
  await git(root, 'commit', '-qm', 'not landed', '--allow-empty')
  assert.equal(await send(), root)
  const a = conversations.last(`room:${id}`), b = await another()
  await rooms.receive(id, { type: 'models', conversation: b })
  await rooms.receive(id, { type: 'attach', index: 0, conversation: b })
  assert.deepEqual([await send(b), await send(b, 'again'), await send(a, 'again')], [root, root, root])
  assert.deepEqual(engines.map(engine => [engine.conversation, engine.project, engine.disposed]), [[a, root, false], [b, root, false]], 'the engine that only looked goes on')
  assert.deepEqual([(await git(root, 'worktree', 'list')).split('\n').length, await git(root, 'branch', '--list', 'gusta-chat-*'), await git(root, 'branch', '--show-current')], [1, '', 'topic'])
})

test('a conversation with a work folder still runs in the project folder', async t => {
  const room = await setup(t), { root, engines, send, another, work } = room
  await send()
  const b = await another(), folder = await work(b)
  // A file of its own keeps the folder through the ends of the turns.
  await room.write('new.txt', '', folder)
  assert.deepEqual([await send(b), engines.at(-1).project], [root, root])
  await room.restart()
  assert.equal(await send(b), root)
  assert.equal(await exists(folder), true)
})

test('a cut turn goes on in the workspace of an earlier version while it is there', async t => {
  const room = await setup(t), { root, send, another, work } = room
  await send()
  const b = await another(), folder = await work(b)
  await room.write('new.txt', '', folder)
  await room.cut(b)
  assert.deepEqual([await send(b), await send(b, 'again')], [folder, folder])
  // Gone while the engine is open: the next session starts in the project's folder.
  await rm(folder, { recursive: true })
  assert.equal(await send(b, 'more'), root)
  await room.cut(b)
  assert.equal(await send(b), root, 'the same when it is gone before the start')
})

test('a new workspace has the settings saved in the project folder, and one that works keeps its own', async t => {
  const { root, work, further } = await setup(t), of = folder => readSetting({ root: folder }, 'session-push')
  const early = await work(await further())
  await vibeSettings({ root, set: ['session-push=false'] })
  const late = await work(await further())
  assert.deepEqual([await of(early), await of(late)], [true, false])
  assert.equal(await git(late, 'status', '--porcelain'), '')
})

test('two calls at once make one work folder, and it comes back on its branch when the folder is gone', async t => {
  const { root, write, further, work } = await setup(t)
  const b = await further(), c = await further()
  const [folder, same, other] = await Promise.all([work(b), work(b), work(c)])
  assert.equal(folder, same)
  assert.equal(new Set([root, folder, other]).size, 3)
  await write('b.txt', 'b\n', folder)
  const done = await commitAll(folder, 'work')
  for (const forget of [false, true]) {
    await rm(folder, { recursive: true })
    if (forget) await git(root, 'worktree', 'prune')
    assert.equal(await work(b), folder)
    assert.deepEqual([await git(folder, 'branch', '--show-current'), await git(folder, 'rev-parse', 'HEAD')], [`gusta-chat-${b.slice(0, 8)}`, done])
  }
})

test('the command gives the workspace of an earlier version with its work', async t => {
  const { base, root, write, another, work } = await setup(t)
  const b = await another(), made = await work(b)
  assert.equal((await vibeWorkFolder({ targetRoot: root, name: b }, { check: { refused: null } })).folder, made)
  // Made by hand as a version before this command did.
  const old = 'abcdef12-1234-4234-8234-123456789abc', folder = path.join(path.dirname(made), 'chat-abcdef12')
  await git(root, 'worktree', 'add', '-q', '-b', 'gusta-chat-abcdef12', folder)
  await write('open.txt', 'mine\n', folder)
  for (const targetRoot of [root, made]) {
    const answer = await vibeWorkFolder({ targetRoot, env: { [envNames(ENV.conversation)[1]]: old } }, { check: { refused: null } })
    assert.deepEqual([answer.folder, answer.created], [folder, false])
  }
  assert.equal(await readFile(path.join(folder, 'open.txt'), 'utf8'), 'mine\n')
  assert.ok(folder.startsWith(base))
})

test('with the two users the project user reads and moves the workspace, and nothing is installed there', async t => {
  const invoked = []
  const users = {
    project: { uid: 4242, home: '/home/project' }, path: async () => '/usr/bin', copy: '/opt/copy',
    admin: async () => ({ code: 0 }), as: async () => ({ code: 0 }),
    async invoke(module, name, ...args) {
      invoked.push([module, name, ...args])
      return JSON.parse(JSON.stringify(await { './web-workspaces.mjs': workspacesModule, './web-kit.mjs': kitModule }[module][name](...args)))
    },
  }
  const fail = () => assert.fail('the server does nothing itself')
  const room = await setup(t, { skills: false, deps: {
    projectAccess: async () => users, workspaces: { followLand: fail, takeKit: fail },
  } })
  const { base, root, write, send, another } = room
  const b = await another(), folder = path.join(base, '.gusta-worktrees')
  await room.work(b)
  await write(SKILL, '')
  await room.cut(b)
  invoked.length = 0
  await assert.rejects(send(b), { statusCode: 409, message: /^The work folder of this conversation has no GUSTA for claude\./ })
  const place = invoked.findLast(([, name]) => name !== 'sweepWorkspaces').at(-1)
  assert.ok(place.startsWith(folder))
  // The sweep a message causes runs beside it.
  assert.deepEqual(invoked.filter(([, name]) => name === 'sweepWorkspaces').map(([module, , { root: swept }]) => [module, swept]), [['./web-workspaces.mjs', root]])
  assert.deepEqual(invoked.filter(([, name]) => name !== 'sweepWorkspaces'), [
    ['./web-kit.mjs', 'installedVersion', root], ['./web-kit.mjs', 'installedVersion', place],
    ['./web-workspaces.mjs', 'followLand', root, b], ['./web-workspaces.mjs', 'takeKit', root, b],
    ['./web-kit.mjs', 'installedVersion', place],
  ])
  assert.equal(await git(place, 'status', '--porcelain'), '')
})

test('a workspace with an older GUSTA follows the land branch when its work has landed, and takes its GUSTA files when not', async t => {
  const room = await setup(t)
  const { root, engines, frames, write, send, further, work } = room
  await send()
  const landed = await further(), folder = await work(landed), own = await further(), other = await work(own)
  await write('b.txt', 'mine\n', other)
  await git(other, 'add', '.')
  await git(other, 'commit', '-qm', 'not landed')
  // Both workspaces hold the files of the time before the project's update.
  lockKit(folder, '0.0.1')
  await git(folder, 'commit', '-qam', 'older')
  const older = await git(folder, 'rev-parse', 'HEAD')
  await git(other, 'merge', '-q', '--no-edit', older)
  await git(root, 'merge', '-q', '--ff-only', older)
  lockKit(root)
  await git(root, 'commit', '-qam', 'update')
  await write('note.txt', 'kept\n', folder)
  await room.cut(landed, own)

  assert.equal(await send(landed), folder)
  assert.deepEqual([await git(folder, 'rev-parse', 'HEAD'), await readFile(path.join(folder, 'note.txt'), 'utf8')], [await git(root, 'rev-parse', 'main'), 'kept\n'])
  const before = [await git(other, 'rev-parse', 'HEAD'), engines.length, frames(own).length]
  assert.equal(await send(own), other)
  assert.deepEqual([await git(other, 'rev-parse', 'HEAD^'), engines.length > before[1], frames(own).length > before[2]], [before[0], true, true])
})

test('a workspace is checked again before each new turn and approval, also in a session that passed before', async t => {
  const engines = [], room = await setup(t, { deps: { editorChat: async options => {
    const engine = { ...options, folder: options.targetRoot, received: [] }
    engines.push(engine)
    return { dispose() {}, carry: async () => {}, receive: async frame => {
      engine.received.push(frame.type === 'send' ? frame.text : frame.type)
      if (frame.type === 'withdraw') options.emit({ type: 'waiting', id: frame.id, withdrawn: true })
      if (frame.text === 'later') options.emit({ type: 'waiting', id: 'w', text: frame.text })
      else if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
    } }
  } } })
  const { id, frames, another } = room
  await room.rooms.receive(id, { type: 'send', text: 'hi' })
  const b = await another()
  await room.work(b)
  await room.cut(b)
  const { rooms } = room, say = text => rooms.receive(id, { type: 'send', text, conversation: b })
  await say('first')
  const engine = engines.at(-1), { folder, emit } = engine
  const old = { statusCode: 409, message: /^The work folder of this conversation has GUSTA 0\.0\.1/ }
  // The turn switches the branch of its folder to one with an earlier GUSTA. A message into the turn is still passed on.
  await git(folder, 'checkout', '-q', '-b', 'earlier')
  lockKit(folder, '0.0.1')
  await git(folder, 'commit', '-qam', 'older')
  await say('into the turn')
  await say('later')
  emit({ type: 'answer', text: 'done' })
  assert.equal(await engine.mayDeliver(), false)
  assert.match(frames(b).at(-1).text, /^GUSTA is not ready in the folder/)
  assert.match(frames(b).at(-2).text, old.message)
  await assert.rejects(say('next'), old)
  emit({ type: 'answer', text: 'plan', approval: { id: 'p', action: 'start' } })
  const decide = approve => rooms.receive(id, { type: 'decision', id: 'p', approve, conversation: b })
  await assert.rejects(decide(true), old)
  await decide(false)
  assert.deepEqual(engine.received, ['first', 'into the turn', 'later', 'withdraw', 'decision'])
  // Back on its branch the same session takes messages again.
  emit({ type: 'answer', text: 'cancelled', approval: null })
  await git(folder, 'checkout', '-q', '-')
  await say('next')
  assert.deepEqual([engine.received.at(-1), engines.length], ['next', 2])
  // The entry skill of the tool is looked for again too.
  emit({ type: 'answer', text: 'done' })
  await rm(path.join(folder, SKILL))
  await assert.rejects(say('without the skill'), { statusCode: 409, message: /has no GUSTA for claude/ })
})

test('a workspace is checked for a message sent into a turn that ended before the engine got it', async t => {
  const engines = [], room = await setup(t, { deps: { editorChat: async options => {
    const engine = { ...options, received: [] }
    engines.push(engine)
    return { dispose() {}, carry: async () => {}, receive: async frame => {
      engine.received.push(frame.text ?? frame.type)
      if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
    } }
  } } })
  const { id, context, another } = room
  await room.rooms.receive(id, { type: 'send', text: 'hi' })
  const b = await another()
  await room.work(b)
  await room.cut(b)
  const { rooms, conversations } = room, { used } = conversations
  await rooms.receive(id, { type: 'send', text: 'first', conversation: b })
  const engine = engines.at(-1), { targetRoot: folder, emit, received } = engine
  const old = async () => {
    await git(folder, 'checkout', '-q', '-B', 'earlier')
    lockKit(folder, '0.0.1')
    await git(folder, 'commit', '-qam', 'older')
  }
  // The turn ends right after the check of the project, or at the mark right before the delivery. `next` begins at once.
  const say = (frame, late, { external = false, next } = {}) => {
    let marks = 0
    const end = () => {
      emit({ type: 'answer', text: 'done' })
      if (next) emit({ type: 'start', text: next })
    }
    const mark = () => { if (++marks === 2 && late) end() }
    conversations.used = (...args) => {
      used(...args)
      if (!late) end()
    }
    context.services.rights = { remark: mark, markExternal: mark }
    return rooms.receive(id, { ...frame, conversation: b }, { external })
  }
  const text = { type: 'send', text: 'second' }, image = { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' }
  await old()
  for (const late of [false, true]) {
    for (const frame of [text, image]) {
      const data = { state: 'idle', status: '' }
      await assert.rejects(say(frame, late), { statusCode: 409, data, message: /^The work folder of this conversation has GUSTA 0\.0\.1, which is older/ })
      emit({ type: 'start', text: 'again' })
      await assert.rejects(say(frame, late, { external: true }), { statusCode: 409, data, message: /^GUSTA is not ready in the folder of this conversation\. Prepare it from a trusted device/ })
      emit({ type: 'start', text: 'again' })
    }
  }
  assert.deepEqual(received, ['first'])
  // Another turn works by then. It takes the message, whatever its folder holds.
  for (const late of [false, true]) await say(text, late, { next: 'what waited' })
  assert.deepEqual(received.splice(1), ['second', 'second'])
  // Nothing is older.
  await git(folder, 'checkout', '-q', '-')
  for (const late of [false, true]) {
    await say(image, late)
    emit({ type: 'start', text: 'again' })
    await say(text, late)
  }
  assert.deepEqual([received.slice(1), engines.length], [['attach', 'second', 'attach', 'second'], 2])
})

test('without a commit a message into a further conversation is refused with the reason, and the first one works', async t => {
  const { root, id, engines, rooms, frames, send, another } = await setup(t, { commit: false })
  assert.equal(await send(), root)
  const b = await another(), before = frames(b)
  await assert.rejects(send(b), { statusCode: 409, message: /^This project has no commit yet, and only one conversation can work until the first commit\. .*send the message again\.$/, data: { state: 'idle', status: '' } })
  assert.deepEqual([engines.length, frames(b), rooms.state(id)], [1, before, 'idle'])
  const { conversation: first } = engines[0]
  assert.equal(await send(first), root)
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'first')
  assert.equal(await send(b), root)
})

test('a report comes from the workspace of its conversation first, then from the project folder', async t => {
  const room = await setup(t)
  const { root, id, rooms, write, send, another, conversations, work } = room
  await send()
  const a = conversations.last(`room:${id}`), b = await another()
  await write('spec/reports/only.md', 'project')
  await write('spec/reports/both.md', 'project')
  assert.equal((await rooms.report(id, 'both.md', b)).text, 'project', 'it has no workspace yet')
  await send(b)
  const folder = await work(b)
  await write('spec/reports/both.md', 'workspace', folder)
  await write('spec/PRIVATE.md', 'secret', folder)
  await symlink('../PRIVATE.md', path.join(folder, 'spec/reports/out.md'))
  await symlink('../SETTINGS.md', path.join(root, 'spec/reports/set.md'))
  const route = roomsModule.routes(room.context, rooms).find(({ path }) => path === '/api/rooms/:id/reports/:name')
  const read = async (name, conversation) => (await route.handler({ params: { id, name }, query: new URLSearchParams(conversation && { conversation }) })).text
  assert.deepEqual([await read('both.md', b), await read('only.md', b), await read('both.md', a)], ['workspace', 'project', 'project'])
  assert.equal(await read('both.md'), 'workspace', 'without a name it is the one used last')
  assert.equal(await read('both.md', '../../x'), 'project')
  for (const name of ['out.md', 'set.md', '../PRIVATE.md']) await assert.rejects(read(name, b), { statusCode: 400 }, name)
  await assert.rejects(read('none.md', b), { statusCode: 404 })
})

test('every listed report opens, also from a workspace that was not used last, as the copy its row was read from', async t => {
  const room = await setup(t)
  const { id, rooms, write, send, further, work } = room
  await send()
  const b = await further(), first = await work(b), c = await further(), second = await work(c)
  await write('spec/reports/first.md', '# First\nfirst', first)
  await write('spec/reports/both.md', '# Both\nfirst', first)
  await write('spec/reports/both.md', '# Both\nsecond', second)
  await write('spec/reports/both.md', '# Both\nproject')
  await write('spec/reports/linked.md', '# Linked\nproject')
  await write('spec/PRIVATE.md', 'secret', second)
  await symlink('../PRIVATE.md', path.join(second, 'spec/reports/linked.md'))
  const progress = progressModule.create(room.context)
  t.after(() => progress.dispose())
  const opened = async () => {
    const { reports } = await progress.reports(id)
    for (const { name, title, summary } of reports) assert.equal((await rooms.report(id, name)).text, `# ${title}\n${summary}`, name)
    return Object.fromEntries(reports.map(({ name, summary }) => [name, summary]))
  }
  assert.deepEqual(await opened(), { 'first.md': 'first', 'both.md': 'second', 'linked.md': 'project' })
  await send(b, 'again')
  assert.deepEqual(await opened(), { 'first.md': 'first', 'both.md': 'first', 'linked.md': 'project' })
  await assert.rejects(rooms.report(id, 'first.md', c), { statusCode: 404 }, 'a named conversation is searched alone')
  await assert.rejects(rooms.report(id, 'none.md'), { statusCode: 404 })

  // With the two users the project user reads the workspaces, in one call.
  const invoked = []
  room.context.deps.projectAccess = async () => ({ invoke: async (module, name, ...args) => { invoked.push([module, name, ...args]); return 'as the project user' } })
  assert.equal((await rooms.report(id, 'first.md')).text, 'as the project user')
  assert.deepEqual(invoked, [['./web-rooms.mjs', 'readFirstReport', [first, second], 'first.md', [400, 404]]])
})

test('the prepare commands run in a new work folder once, and a failure is told without their output', async t => {
  const arch = '# ARCH\n> rev:1\n\n## decisions\n- ARCH-1 [o] Verification\n  - prepare: `echo x >> prepared.txt && echo secret-output && false`\n'
  const { root, another } = await setup(t, { arch }), b = await another()
  const { folder, problem } = await workspacesModule.openWorkspace(root, b)
  assert.equal((await workspacesModule.openWorkspace(root, b)).problem, null)
  assert.equal(await readFile(path.join(folder, 'prepared.txt'), 'utf8'), 'x\n')
  assert.match(problem, /exit 1/)
  assert.doesNotMatch(problem, /secret-output\n/)
})

test('a workspace is no project of its own', async t => {
  const { root, work, another } = await setup(t)
  await registerProject({ targetRoot: root, exact: true, mark: false })
  const folder = await work(await another())
  for (const exact of [true, false]) assert.deepEqual(await registerProject({ targetRoot: folder, exact, mark: false }), { root, added: false, marked: false })
  assert.deepEqual((await registeredProjects()).map(project => project.root), [root])
})

const RUN_SKILL = '.claude/skills/gusta-run/SKILL.md', OLD_SKILL = '.claude/skills/gusta-old/SKILL.md'
const sha = text => createHash('sha256').update(text).digest('hex')

// Writes GUSTA of a version into a folder as an install leaves it: these files, and the lock that names them.
async function putKit(write, folder, version, files) {
  for (const [name, text] of Object.entries(files)) await write(name, text, folder)
  await write('.gusta-lock.json', JSON.stringify({ schemaVersion: 1, packageName: '@haeram/gusta', packageVersion: version,
    files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, { sha256: sha(text) }])) }), folder)
}
const commitAll = async (folder, message) => {
  await git(folder, 'add', '-A')
  await git(folder, 'commit', '-qm', message)
  return git(folder, 'rev-parse', 'HEAD')
}

// A conversation whose workspace has GUSTA 0.0.1, while the project was updated on the land branch since.
async function behind(t, work = async () => {}) {
  const room = await setup(t)
  const { root, write, send, another } = room
  await send()
  await putKit(write, root, '0.0.1', { [SKILL]: 'old\n', [OLD_SKILL]: 'gone later\n' })
  await commitAll(root, 'older')
  const conversation = await another(), { folder } = await workspacesModule.openWorkspace(root, conversation)
  await work(folder, room)
  await rm(path.join(root, OLD_SKILL))
  await putKit(write, root, SERVER_VERSION, { [SKILL]: 'new\n', [RUN_SKILL]: 'run\n' })
  await write('landed.txt', 'other work\n')
  await commitAll(root, 'update')
  await room.cut(conversation)
  return { ...room, conversation, folder }
}
const ownWork = async (folder, { write }) => {
  await write('b.txt', 'mine\n', folder)
  await commitAll(folder, 'not landed')
}
const changedBy = async (folder, from) => (await git(folder, 'diff', '--name-status', from, 'HEAD')).split('\n').sort()

test('a workspace with work of its own takes GUSTA\'s files of the land branch in one commit, and nothing else', async t => {
  const { root, write, folder, conversation, send } = await behind(t, ownWork)
  await write('a.txt', 'open\n', folder)
  await write('new.txt', '', folder)
  await write('staged.txt', '', folder)
  await git(folder, 'add', 'staged.txt')
  const before = await git(folder, 'rev-parse', 'HEAD'), open = await git(folder, 'status', '--porcelain')

  assert.equal(await send(conversation), folder, 'the message is taken')
  assert.equal(await git(folder, 'rev-parse', 'HEAD^'), before, 'one commit')
  assert.equal(await git(folder, 'log', '-1', '--format=%s'), `Update GUSTA to ${SERVER_VERSION}`)
  assert.deepEqual(await changedBy(folder, before), [`A\t${RUN_SKILL}`, `D\t${OLD_SKILL}`, `M\t${SKILL}`, 'M\t.gusta-lock.json'].sort())
  assert.equal(await git(folder, 'diff', 'main', 'HEAD', '--', '.claude', '.gusta-lock.json'), '')
  assert.equal(await git(folder, 'status', '--porcelain'), open)
  await assert.rejects(readFile(path.join(folder, 'landed.txt')), { code: 'ENOENT' })

  // The next update of the project reaches it too: what it took before is no change of its own.
  await putKit(write, root, SERVER_VERSION, { [SKILL]: 'newer\n', [RUN_SKILL]: 'run\n' })
  await commitAll(root, 'update again')
  const second = await git(folder, 'rev-parse', 'HEAD')
  assert.deepEqual(Object.keys(await workspacesModule.takeKit(root, conversation)), ['commit'])
  assert.deepEqual(await changedBy(folder, second), [`M\t${SKILL}`, 'M\t.gusta-lock.json'].sort())
  assert.equal(await workspacesModule.takeKit(root, conversation), false, 'nothing is left to take')
})

test('a workspace that changed one of GUSTA\'s files takes nothing, and the message names the file', async t => {
  for (const [how, work, undo] of [
    ['in a commit', async (folder, room) => {
      await room.write(SKILL, 'mine\n', folder)
      await commitAll(folder, 'own skill')
    }],
    ['without a commit', async (folder, room) => {
      await ownWork(folder, room)
      await room.write(SKILL, 'mine\n', folder)
    }],
    ['with a file of its own where the land branch puts one', async (folder, room) => {
      await ownWork(folder, room)
      await room.write(RUN_SKILL, 'mine\n', folder)
    }],
    ['with an ignored one', async (folder, room) => {
      await room.write('.gitignore', '.claude/skills/gusta-run/\n', folder)
      await commitAll(folder, 'ignore')
      await room.write(RUN_SKILL, 'mine\n', folder)
    }],
  ]) {
    await t.test(how, async t => {
      const { root, folder, conversation, send } = await behind(t, work)
      const state = async () => [await git(folder, 'rev-parse', 'HEAD'), await git(folder, 'status', '--porcelain', '--ignored')]
      const before = await state(), name = how.includes('where') || how.includes('ignored') ? RUN_SKILL : SKILL
      assert.deepEqual(await workspacesModule.takeKit(root, conversation), { refused: 'changed', files: [name] })
      await assert.rejects(send(conversation), { statusCode: 409, message: new RegExp(`GUSTA files were changed there: ${name.replaceAll('.', '\\.')}\\. .*commit them.*merge the land branch`) })
      assert.deepEqual(await state(), before)
    })
  }
})

test('a commit of the workspace is its own change, also when the land branch once had the same content', async t => {
  const room = await behind(t, ownWork), { root, write, folder, conversation } = room
  const update = async text => {
    await putKit(write, root, SERVER_VERSION, { [SKILL]: text, [RUN_SKILL]: 'run\n' })
    await commitAll(root, `update to ${text}`)
  }
  const take = () => workspacesModule.takeKit(root, conversation)
  const refusedAsItIs = async how => {
    const before = await git(folder, 'rev-parse', 'HEAD')
    assert.deepEqual(await take(), { refused: 'changed', files: [SKILL] }, how)
    assert.equal(await git(folder, 'rev-parse', 'HEAD'), before, how)
  }
  const start = await git(folder, 'rev-parse', 'HEAD')
  await write(SKILL, 'new\n', folder)
  await commitAll(folder, 'own choice')
  await update('newer\n')
  await refusedAsItIs('without a take')

  await git(folder, 'reset', '-q', '--hard', start)
  assert.ok((await take()).commit)
  const taken = await git(folder, 'rev-parse', 'HEAD')
  await update('newest\n')
  for (const text of ['new\n', 'old\n']) {
    await write(SKILL, text, folder)
    await commitAll(folder, 'an earlier text')
    await refusedAsItIs(`after a take, back to ${text}`)
    await git(folder, 'reset', '-q', '--hard', taken)
  }
  await write(SKILL, 'new\n', folder)
  await git(folder, 'commit', '-qa', '--amend', '--no-edit')
  await refusedAsItIs('in the amended commit of the take')
  await git(folder, 'reset', '-q', '--hard', taken)
  await write(SKILL, 'old\n', folder)
  await git(folder, 'commit', '-qa', '--amend', '--no-edit')
  assert.equal(await git(folder, 'diff', '--name-only', start, 'HEAD', '--', SKILL), '')
  await refusedAsItIs('in the amended commit of the take that leaves the file as it was before')

  // Undone, the next take goes on. After a merge of the land branch an earlier take says nothing any more.
  await git(folder, 'reset', '-q', '--hard', taken)
  await write(SKILL, 'mine\n', folder)
  await commitAll(folder, 'own')
  await git(folder, 'revert', '--no-edit', 'HEAD')
  assert.ok((await take()).commit)
  await update('merged\n')
  await git(folder, 'merge', '-q', '--no-edit', '-X', 'theirs', 'main')
  await update('last\n')
  assert.ok((await take()).commit)
  assert.equal(await readFile(path.join(folder, SKILL), 'utf8'), 'last\n')
})

test('an amended take that keeps a removed file or leaves out a new one is a change of the workspace', async t => {
  const { root, write, folder, conversation } = await behind(t, ownWork)
  const start = await git(folder, 'rev-parse', 'HEAD'), take = () => workspacesModule.takeKit(root, conversation)
  assert.ok((await take()).commit)
  const taken = await git(folder, 'rev-parse', 'HEAD')
  await putKit(write, root, SERVER_VERSION, { [SKILL]: 'newer\n', [RUN_SKILL]: 'run again\n', [OLD_SKILL]: 'back\n' })
  await commitAll(root, 'update again')
  for (const [name, amend] of [
    [OLD_SKILL, () => git(folder, 'checkout', '-q', start, '--', OLD_SKILL)],
    [RUN_SKILL, () => git(folder, 'rm', '-q', RUN_SKILL)],
  ]) {
    await amend()
    await git(folder, 'commit', '-q', '--amend', '--no-edit')
    const amended = await git(folder, 'rev-parse', 'HEAD')
    assert.deepEqual(await take(), { refused: 'changed', files: [name] })
    assert.equal(await git(folder, 'rev-parse', 'HEAD'), amended)
    await git(folder, 'reset', '-q', '--hard', taken)
  }
  assert.ok((await take()).commit, 'the take as it was made is no change')
})

test('a workspace without GUSTA takes it, and the next update too', async t => {
  const { root, write, send, another } = await setup(t)
  await send()
  await git(root, 'rm', '-rq', '--ignore-unmatch', '.claude', '.gusta-lock.json')
  await write('bare.txt', 'x')
  await commitAll(root, 'without GUSTA')
  const conversation = await another(), { folder } = await workspacesModule.openWorkspace(root, conversation)
  await ownWork(folder, { write })
  for (const text of ['new\n', 'newer\n']) {
    await putKit(write, root, SERVER_VERSION, { [SKILL]: text })
    await commitAll(root, `update to ${text}`)
    assert.ok((await workspacesModule.takeKit(root, conversation)).commit, text)
    assert.equal(await readFile(path.join(folder, SKILL), 'utf8'), text)
  }
})

test('a take that fails leaves the folder as it was and says why', async t => {
  const { root, write, folder, conversation } = await behind(t, ownWork)
  // Another process holds the index.
  const lock = path.join(await git(folder, 'rev-parse', '--absolute-git-dir'), 'index.lock')
  const before = await git(folder, 'rev-parse', 'HEAD')
  await write(path.relative(folder, lock), '', folder)
  const result = await workspacesModule.takeKit(root, conversation)
  assert.equal(result.refused, 'failed')
  assert.match(result.detail, /index\.lock/)
  await rm(lock)
  assert.deepEqual([await git(folder, 'rev-parse', 'HEAD'), await git(folder, 'status', '--porcelain')], [before, ''])
})

// A room with one further conversation whose work in its workspace is committed.
async function worked(t, { land = true } = {}) {
  const room = await setup(t)
  const { root, write, send, another } = room
  await send()
  const b = await another()
  // The turn comes first: at its end a folder that holds nothing would go.
  await send(b)
  const folder = await room.work(b), branch = `gusta-chat-${b.slice(0, 8)}`
  await write('b.txt', 'b\n', folder)
  await commitAll(folder, 'work')
  if (land) await git(root, 'merge', '-q', '--ff-only', branch)
  // One clock for all, so that the same folder has the same age.
  const at = Date.now() + 1000
  const sweep = (talk = {}, { remove, sizes, ...deps } = {}) => workspacesModule.sweepWorkspaces(
    { root, conversations: [{ id: b, busy: false, ...talk }], remove, sizes }, { now: () => at, size: async () => 2048, ...deps })
  const has = async name => Boolean(await git(root, 'branch', '--list', name))
  return Object.assign(room, { b, folder, branch, sweep, has })
}
const exists = folder => realpath(folder).then(() => true, () => false)
// A push by code of GUSTA: the push by commit as its callers send it, then its record. Answers whether it recorded.
async function gustaPush(cwd, remote, branch, { expected = true } = {}) {
  const commit = await git(cwd, 'rev-parse', branch)
  const report = await runGit(cwd, ['push', workspacesModule.PUSH_REPORT, remote, `${commit}:refs/heads/${branch}`])
  assert.equal(await workspacesModule.recordPush({ root: cwd, remote, branch, commit, report }), expected)
}
// A room whose further conversation has committed work that has not landed, and a bare remote `origin`.
async function withRemote(t) {
  const room = await worked(t, { land: false }), remote = path.join(room.base, 'remote.git')
  await git(room.base, 'init', '-q', '--bare', remote)
  await git(room.root, 'remote', 'add', 'origin', remote)
  const remove = () => workspacesModule.removeWorkspace({ root: room.root, conversation: room.b })
  const record = async () => (await runGit(room.root, ['rev-parse', '--verify', '--quiet', `refs/gusta/pushed/origin/${room.branch}`], [1]))?.trim() ?? null
  return Object.assign(room, { remote, remove, record })
}

test('the sweep removes a workspace whose work has landed, with its branch here and the remote\'s copy at the same commit', async t => {
  const { base, root, folder, branch, sweep, has } = await worked(t)
  const remote = path.join(base, 'remote.git')
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', branch)
  assert.deepEqual(await sweep(), { removed: 1, freed: 2048, kept: [] })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'branch', '--list', branch)], [false, false, ''])
})

test('the sweep leaves a remote branch whose tip is not the local tip', async t => {
  const { base, root, folder, branch, sweep, has } = await worked(t)
  const remote = path.join(base, 'remote.git')
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', branch)
  // Someone else pushed to it since: this clone still sees the commit it pushed.
  await git(root, 'push', '-q', 'origin', `main~1:refs/heads/${branch}`, '--force')
  await git(root, 'update-ref', `refs/remotes/origin/${branch}`, branch)
  assert.equal((await sweep()).removed, 1)
  assert.deepEqual([await exists(folder), await has(branch), Boolean(await git(remote, 'branch', '--list', branch))], [false, false, true])
})

test('the sweep keeps a workspace for each condition that does not hold, and says which', async t => {
  const { root, write, folder, branch, sweep, has, b } = await worked(t)
  const kept = async (why, ...args) => {
    const result = await sweep(...args)
    assert.deepEqual([result.removed, result.kept.map(entry => entry.why)], [0, [why]], why)
    assert.deepEqual([await exists(folder), await has(branch)], [true, true], why)
    return result.kept[0]
  }
  await kept('busy', { busy: true })
  await kept('unknown', { id: 'another-conversation' })
  const fails = match => async (cwd, args) => {
    if (match(args)) throw Object.assign(new Error('git failed'), { code: 128 })
    return runGit(cwd, args)
  }
  // Git cannot say whether the work has landed.
  await kept('unknown', {}, { git: fails(args => args[0] === 'rev-list') })
  await kept('failed', {}, { git: fails(args => args[0] === 'worktree' && args[1] === 'remove') })
  await write('spec/SETTINGS.md', '# SETTINGS\n\n- orchestrator: claude\n- land: main\n- prune-branches: false\n')
  await kept('off')
  await git(root, 'checkout', '-q', 'spec/SETTINGS.md')

  await write('new.txt', '', folder)
  assert.deepEqual(await kept('dirty'), { conversation: b, path: folder, bytes: 2048, age: (await kept('dirty')).age, commits: 0, dirty: 1, own: true, why: 'dirty' })
  await rm(path.join(folder, 'new.txt'))
  await write('b.txt', 'changed\n', folder)
  assert.equal((await kept('dirty')).dirty, 1)
  await commitAll(folder, 'more')
  const ahead = await kept('ahead')
  assert.deepEqual([ahead.commits, ahead.dirty], [1, 0])
  // Only listing removes nothing, also what could go.
  await git(root, 'merge', '-q', '--ff-only', branch)
  assert.deepEqual(await sweep({}, { remove: false, sizes: false }), { removed: 0, freed: 0, kept: [] })
  assert.equal(await exists(folder), true)
  assert.equal((await sweep()).removed, 1)
})

// `worked`, with a sketch server that shows from `at` (the work folder unless named) and is stopped at the end.
async function sketched(t, { at, ttlMs, ...options } = {}) {
  const room = await worked(t, options), targetRoot = at ? await at(room) : room.folder
  const server = await sketchServe({ targetRoot, slug: 'brief', ttlMs, env: room.context.env })
  const record = path.join(room.root, '.git/gusta/v1/sketch/brief.json')
  const stop = () => sketchStop({ targetRoot: room.root, slug: 'brief', env: room.context.env })
  t.after(() => { try { process.kill(server.pid, 'SIGKILL') } catch {} })
  return Object.assign(room, { server, record, stop })
}

test('a landed and clean work folder stays while a sketch is served from it, uncounted and unlisted, and goes once the server was stopped', async t => {
  const room = await sketched(t), { root, id, b, folder, branch, send, sweep, has, stop } = room
  await send(b, 'more')
  assert.equal(await exists(folder), true, 'the end of a turn')
  const { removed, kept } = await room.rooms.sweepWorkspaces(id, { sizes: false })
  assert.deepEqual([removed, kept.map(({ why, commits, dirty }) => [why, commits, dirty])], [0, [['sketch', 0, 0]]], 'the hourly sweep')
  assert.deepEqual(await room.rooms.workspaces(id), [], 'not listed as unlanded')
  // Work not landed keeps its own reason.
  await room.write('new.txt', '', folder)
  assert.equal((await sweep()).kept[0].why, 'dirty')
  await commitAll(folder, 'more')
  assert.equal((await sweep()).kept[0].why, 'ahead')
  // Landed by a squash: the branch holds a commit land lacks, and nothing of it is lost.
  await git(root, 'merge', '-q', '--squash', branch)
  await git(root, 'commit', '-qm', 'squashed')
  assert.deepEqual([(await sweep()).kept[0].why, await room.rooms.workspaces(id)], ['sketch', []])
  await stop()
  assert.equal((await sweep()).removed, 1)
  assert.deepEqual([await exists(folder), await has(branch)], [false, false])
})

test('a recorded sketch whose server is gone, or whose process id another program has, keeps no work folder', async t => {
  const { folder, record, sweep } = await sketched(t)
  const saved = JSON.parse(await readFile(record, 'utf8'))
  await writeFile(record, '{')
  assert.equal((await sweep()).kept[0].why, 'sketch', 'a record that cannot be read keeps the folder')
  await writeFile(record, JSON.stringify({ ...saved, pid: process.pid }))
  assert.deepEqual((await sweep()).removed, 1, 'the port does not answer as this process')
  assert.equal(await exists(folder), false)
})

test('a sketch server that ended by its time limit keeps no work folder', async t => {
  const { server, sweep } = await sketched(t, { ttlMs: 1000 })
  for (let n = 0; n < 250; n++) {
    try { process.kill(server.pid, 0) } catch { break }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal((await sweep()).removed, 1)
})

test('a sketch served from the project folder or from another worktree keeps no work folder', async t => {
  for (const at of [({ root }) => root, async ({ root, folder }) => {
    // Its name begins as the work folder's does.
    await git(root, 'worktree', 'add', '-q', '-b', 'other', `${folder}-2x`, 'main')
    return `${folder}-2x`
  }]) {
    const { sweep, stop } = await sketched(t, { at })
    assert.equal((await sweep()).removed, 1)
    await stop()
  }
})

test('the owner removes a work folder a sketch is served from, and its server ends', async t => {
  const { root, id, b, folder, rooms, server } = await sketched(t, { land: false })
  assert.deepEqual(await rooms.removeWorkspace(id, b), { removed: true })
  assert.equal(await exists(folder), false)
  assert.deepEqual((await sketchStatus({ targetRoot: root })).sketches, [])
  assert.throws(() => process.kill(server.pid, 0), { code: 'ESRCH' })
})

test('after a removal the conversation keeps its history, and its next work folder starts at the land branch under a new branch name', async t => {
  const room = await worked(t)
  const { root, id, b, folder, branch, send, work, has } = room
  const before = await room.conversations.read(`room:${id}`, b)
  const result = await room.rooms.sweepWorkspaces(id, { sizes: false })
  assert.deepEqual([result.removed, await exists(folder), await has(branch)], [1, false, false])
  assert.deepEqual(await room.conversations.read(`room:${id}`, b), before)
  await git(root, 'commit', '-q', '--allow-empty', '-m', 'later')
  assert.equal(await send(b, 'more'), root)
  assert.equal(await exists(folder), false, 'a message makes none')
  const again = await work(b)
  assert.equal(again, folder)
  assert.deepEqual([await git(again, 'branch', '--show-current'), await git(again, 'rev-parse', 'HEAD')], [`${branch}-2`, await git(root, 'rev-parse', 'main')])
  assert.equal(room.frames(b).filter(frame => frame.type === 'answer').length, 2)
  // Removed while its engine is open.
  assert.equal((await room.rooms.sweepWorkspaces(id, { sizes: false })).removed, 1)
  assert.deepEqual([await send(b, 'last'), await work(b)], [root, folder])
  assert.equal(await git(folder, 'branch', '--show-current'), `${branch}-3`)
})

test('the room\'s sweep removes a landed workspace right after a message, also in a conversation that waits for an answer', async t => {
  for (const state of ['idle', 'question', 'stopped']) {
    const room = await worked(t), { id, b, folder, branch, has, conversations } = room
    conversations.setState(`room:${id}`, b, { state, status: '' })
    // The owner's removal still waits for the answer.
    if (state !== 'idle') await assert.rejects(room.rooms.removeWorkspace(id, b), { statusCode: 409 })
    const result = await room.rooms.sweepWorkspaces(id, { sizes: false })
    assert.deepEqual([result.removed, result.kept, await exists(folder), await has(branch)], [1, [], false, false], state)
  }
})

test('work not landed or not committed stays through the end of a turn and the sweep, pushed or not, and is listed', async t => {
  for (const [pushed, left] of [[false, 'commit'], [true, 'commit'], [false, 'changed'], [false, 'untracked'], [true, 'untracked']]) {
    const room = await worked(t, { land: left !== 'commit' }), { base, root, id, b, folder, branch, write, send, has } = room, of = `${left} ${pushed}`
    if (left === 'changed') await write('b.txt', 'changed\n', folder)
    if (left === 'untracked') await write('new.txt', '', folder)
    if (pushed) {
      const remote = path.join(base, 'remote.git')
      await git(base, 'init', '-q', '--bare', remote)
      await git(root, 'remote', 'add', 'origin', remote)
      await git(root, 'push', '-q', 'origin', branch)
    }
    await send(b, 'more')
    assert.equal((await room.rooms.sweepWorkspaces(id, { sizes: false })).removed, 0, of)
    assert.deepEqual([await exists(folder), await has(branch)], [true, true], of)
    assert.deepEqual((await room.rooms.workspaces(id)).map(entry => entry.conversation), [b], of)
  }
})

test('after the removal at the end of a turn the conversation stays, and the command makes a new folder from the land branch', async t => {
  const room = await worked(t), { root, id, b, folder, branch, send, has } = room
  await git(root, 'commit', '-q', '--allow-empty', '-m', 'later')
  await send(b, 'more')
  assert.deepEqual([await exists(folder), await has(branch)], [false, false])
  const texts = (await room.conversations.read(`room:${id}`, b))
  assert.match(JSON.stringify(texts), /more/)
  assert.match(room.frames(b).at(-1).text, /^Removed after landing: conversation workspaces 1 · .+ freed · 0 kept for work not landed\.$/)
  const answer = await vibeWorkFolder({ targetRoot: root, name: b }, { check: { refused: null } })
  assert.deepEqual([answer.folder, answer.created, answer.branch], [folder, true, `${branch}-2`])
  assert.equal(await git(folder, 'rev-parse', 'HEAD'), await git(root, 'rev-parse', 'main'))
})

test('a proposal of an engine whose workspace went is refused as ended, and the next message starts in the project folder', async t => {
  const engines = [], room = await setup(t, { deps: { editorChat: async options => {
    const engine = { ...options, received: [] }
    engines.push(engine)
    return { dispose() {}, carry: async () => {}, receive: async frame => {
      engine.received.push(frame.type)
      if (frame.type !== 'send') return
      options.emit({ type: 'start', text: frame.text })
      options.emit({ type: 'answer', text: 'done' })
    } }
  } } })
  const { root, id, another } = room
  const say = conversation => room.rooms.receive(id, { type: 'send', text: 'hi', ...(conversation && { conversation }) })
  await say()
  const b = await another(), folder = await room.work(b)
  // Kept through the turn: it holds a file.
  await room.write('new.txt', '', folder)
  await room.cut(b)
  await say(b)
  await room.rooms.settled()
  const engine = engines.at(-1)
  assert.equal(engine.targetRoot, folder)
  engine.emit({ type: 'answer', text: 'plan', approval: { id: 'p', action: 'start' } })
  await room.rooms.settled()
  await rm(path.join(folder, 'new.txt'))
  assert.equal((await room.rooms.sweepWorkspaces(id, { sizes: false })).removed, 1)
  await assert.rejects(room.rooms.receive(id, { type: 'decision', id: 'p', approve: true, conversation: b }), { statusCode: 409, message: /ended|끝났/ })
  assert.deepEqual(engine.received, ['send'])
  await say(b)
  assert.equal(engines.at(-1).targetRoot, root)
})

test('the sweep keeps a workspace when no land branch is known and the project folder is on no branch', async t => {
  const { root, write, folder, branch, sweep, has } = await worked(t, { land: false })
  // No land setting, no remote, and the only branches checked out are the ones made for conversations.
  await write('spec/SETTINGS.md', '# SETTINGS\n\n- orchestrator: claude\n')
  await git(root, 'checkout', '-q', '--detach')
  const tip = await git(root, 'rev-parse', branch)
  const result = await sweep()
  assert.deepEqual([result.removed, result.kept.map(entry => entry.why)], [0, ['unknown']])
  assert.deepEqual([await exists(folder), await has(branch), await git(root, 'rev-parse', branch)], [true, true, tip])
})

test('the sweep keeps a workspace that the owner switched to a branch whose name only starts like its own', async t => {
  const { base, root, folder, branch, sweep, has } = await worked(t)
  const remote = path.join(base, 'remote.git'), mine = `${branch}-backup`
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await git(folder, 'checkout', '-q', '-b', mine)
  await git(root, 'push', '-q', 'origin', mine)
  const result = await sweep()
  assert.deepEqual([result.removed, result.kept.map(entry => entry.why)], [0, ['unknown']])
  assert.deepEqual([await exists(folder), await has(mine), await has(branch), Boolean(await git(remote, 'branch', '--list', mine))], [true, true, true, true])
  assert.equal(await runGit(root, ['config', '--get', `gusta-chat.${branch.slice('gusta-chat-'.length)}.round`], [1]), null)
})

test('the room lists the workspaces that hold work not landed, and removes one only when asked', async t => {
  const room = await worked(t, { land: false })
  const { base, root, id, b, folder, branch, write, has, another } = room
  const remote = path.join(base, 'remote.git')
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await gustaPush(root, 'origin', branch)
  // A further conversation whose workspace holds nothing of its own is not listed.
  const c = await another()
  await room.work(c)
  await write('new.txt', '', folder)
  const [listed, ...rest] = await room.rooms.workspaces(id)
  assert.deepEqual(rest, [])
  assert.deepEqual({ ...listed, bytes: typeof listed.bytes, age: typeof listed.age }, { conversation: b, bytes: 'number', age: 'number', commits: 1, dirty: 1 })
  assert.deepEqual([await exists(folder), await has(branch)], [true, true], 'listing removes nothing')

  const { roomWorkspaces, removeRoomWorkspace } = CONTRACT.routes
  const routes = roomsModule.routes(room.context, room.rooms)
  const route = contract => routes.find(({ method, path: at }) => method === contract.method && at === contract.path)
  assert.deepEqual((await route(roomWorkspaces).handler({ params: { id } })).map(entry => entry.conversation), [b])
  await assert.rejects(route(removeRoomWorkspace).handler({ params: { id, conversation: 'none' } }), { statusCode: 404 })
  const before = await room.conversations.read(`room:${id}`, b)
  assert.deepEqual(await route(removeRoomWorkspace).handler({ params: { id, conversation: b } }), { removed: true })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'branch', '--list', branch)], [false, false, ''])
  assert.deepEqual(await room.conversations.read(`room:${id}`, b), before, 'the conversation stays')
  assert.deepEqual(await room.rooms.workspaces(id), [])
  await assert.rejects(room.rooms.removeWorkspace(id, b), { statusCode: 404 })
})

test('a workspace switched to another branch is not listed, and its removal is refused with everything kept', async t => {
  const room = await worked(t, { land: false })
  const { root, id, b, folder, branch, write, has } = room
  await git(folder, 'checkout', '-q', '-b', 'mine')
  await write('new.txt', '', folder)
  assert.deepEqual(await room.rooms.workspaces(id), [])
  await assert.rejects(room.rooms.removeWorkspace(id, b), { statusCode: 409 })
  await assert.rejects(workspacesModule.removeWorkspace({ root, conversation: b }), { code: 'NOT_OWN' })
  assert.deepEqual([await exists(path.join(folder, 'new.txt')), await has('mine'), await has(branch)], [true, true, true])
})

test('the removal leaves a remote branch that got a commit since, and removes one that is only behind', async t => {
  const room = await worked(t, { land: false })
  const { base, root, id, b, folder, branch, write, has } = room
  const [moved, behind] = ['moved.git', 'behind.git'].map(name => path.join(base, name))
  for (const [name, remote] of [['moved', moved], ['behind', behind]]) {
    await git(base, 'init', '-q', '--bare', remote)
    await git(root, 'remote', 'add', name, remote)
    await gustaPush(root, name, branch)
  }
  // Someone else pushed to the one: this clone still sees the commit it pushed. The workspace went on past the other.
  const other = path.join(base, 'other')
  await git(base, 'clone', '-q', '--branch', branch, moved, other)
  for (const [key, value] of [['user.name', 'O'], ['user.email', 'o@example.test']]) await git(other, 'config', key, value)
  await write('theirs.txt', '', other)
  await git(other, 'add', '.')
  await git(other, 'commit', '-qm', 'theirs')
  await git(other, 'push', '-q', 'origin', branch)
  const theirs = await git(other, 'rev-parse', 'HEAD')
  await write('more.txt', '', folder)
  await git(folder, 'add', '.')
  await git(folder, 'commit', '-qm', 'more')
  await assert.rejects(room.rooms.removeWorkspace(id, b), error => error.statusCode === 424 && /moved/.test(error.message))
  assert.deepEqual([await exists(folder), await has(branch)], [false, false])
  assert.deepEqual([await git(moved, 'rev-parse', branch), await git(behind, 'branch', '--list', branch)], [theirs, ''])
})

test('the removal leaves a remote branch whose new commit was pulled into the workspace', async t => {
  const room = await worked(t, { land: false })
  const { base, root, id, b, folder, branch, write, has } = room
  const remote = path.join(base, 'remote.git'), other = path.join(base, 'other')
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await gustaPush(folder, 'origin', branch)
  await git(base, 'clone', '-q', '--branch', branch, remote, other)
  for (const [key, value] of [['user.name', 'O'], ['user.email', 'o@example.test']]) await git(other, 'config', key, value)
  await write('theirs.txt', '', other)
  await git(other, 'add', '.')
  await git(other, 'commit', '-qm', 'theirs')
  await git(other, 'push', '-q', 'origin', branch)
  const theirs = await git(other, 'rev-parse', 'HEAD')
  // The pull moves the branch and what this clone knows of the remote to their commit: nothing here pushed it.
  await git(folder, 'pull', '-q', '--ff-only', 'origin', branch)
  assert.equal(await git(root, 'rev-parse', `refs/remotes/origin/${branch}`), theirs)
  await assert.rejects(room.rooms.removeWorkspace(id, b), { statusCode: 424 })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'rev-parse', branch)], [false, false, theirs])
})

test('the removal takes a remote branch that the workspace pushed again after a pull', async t => {
  const room = await worked(t, { land: false })
  const { base, root, id, b, folder, branch, write, has } = room
  const remote = path.join(base, 'remote.git'), other = path.join(base, 'other')
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await gustaPush(folder, 'origin', branch)
  await git(base, 'clone', '-q', '--branch', branch, remote, other)
  for (const [key, value] of [['user.name', 'O'], ['user.email', 'o@example.test']]) await git(other, 'config', key, value)
  await write('theirs.txt', '', other)
  await git(other, 'add', '.')
  await git(other, 'commit', '-qm', 'theirs')
  await git(other, 'push', '-q', 'origin', branch)
  await git(folder, 'pull', '-q', '--ff-only', 'origin', branch)
  await write('more.txt', '', folder)
  await git(folder, 'add', '.')
  await git(folder, 'commit', '-qm', 'more')
  await gustaPush(folder, 'origin', branch)
  assert.deepEqual(await room.rooms.removeWorkspace(id, b), { removed: true })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'branch', '--list', branch)], [false, false, ''])
})

test('the removal is refused in the owner\'s language while a turn works in that workspace', async t => {
  let release
  const held = new Promise(resolve => { release = resolve })
  const calls = []
  const room = await setup(t, { deps: {
    workspaces: { removeWorkspace: async args => { calls.push(args); return { removed: true } } },
    editorChat: async options => ({
      receive: async frame => {
        if (frame.type !== 'send') return
        options.emit({ type: 'start', text: frame.text, speaker: 'claude' })
        if (frame.text === 'long') await held
        options.emit({ type: 'answer', text: 'done' })
      },
      dispose: () => {},
    }),
  } })
  const { id, rooms, another } = room
  await setUiLanguage('ko')
  await rooms.receive(id, { type: 'send', text: 'hi' })
  const b = await another()
  await rooms.receive(id, { type: 'send', text: 'hi', conversation: b })
  const working = rooms.receive(id, { type: 'send', text: 'long', conversation: b })
  await new Promise(resolve => setTimeout(resolve, 50))
  await assert.rejects(rooms.removeWorkspace(id, b), error => error.statusCode === 409 && /작업 중/.test(error.message))
  assert.deepEqual(calls, [])
  release()
  await working
  // At rest the injected removal gets the project folder and the conversation, and nothing else.
  assert.deepEqual(await rooms.removeWorkspace(id, b), { removed: true })
  assert.deepEqual(calls, [{ root: room.root, conversation: b }])
})

test('the removal leaves a remote branch at a commit the owner pushed from the same clone after GUSTA\'s push', async t => {
  const { root, folder, branch, write, has, remote, remove, record } = await withRemote(t)
  await gustaPush(folder, 'origin', branch)
  await write('owner.txt', '', folder)
  await commitAll(folder, 'owner')
  const owner = await git(folder, 'rev-parse', 'HEAD')
  await git(folder, 'push', '-q', 'origin', branch)
  assert.equal(await git(root, 'rev-parse', `refs/remotes/origin/${branch}`), owner)
  await assert.rejects(remove(), { code: 'REMOTE_KEPT', remote: 'origin' })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'rev-parse', branch), await record()], [false, false, owner, null])
})

test('the removal leaves a remote branch without a record of GUSTA\'s push, or with one that is no commit', async t => {
  for (const unreadable of [false, true]) {
    const { root, folder, branch, has, remote, remove, record } = await withRemote(t)
    await git(folder, 'push', '-q', 'origin', branch)
    const tip = await git(folder, 'rev-parse', 'HEAD')
    if (unreadable) await git(root, 'update-ref', `refs/gusta/pushed/origin/${branch}`, await git(root, 'rev-parse', 'HEAD:a.txt'))
    await assert.rejects(remove(), { code: 'REMOTE_KEPT' })
    assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'rev-parse', branch), await record()], [false, false, tip, null])
  }
})

test('the push of a session\'s work copy records its commit, and the removal then takes the remote branch', async t => {
  const { root, folder, branch, has, remote, remove, record } = await withRemote(t)
  const context = { root: folder, remote: 'origin', branch, branches: { sessionPush: true } }
  const tip = await git(folder, 'rev-parse', 'HEAD')
  assert.equal((await publishSessionBranch(context)).pushed, true)
  assert.deepEqual([await record(), await git(remote, 'rev-parse', branch)], [tip, tip])
  // Only the branch of a conversation is recorded.
  assert.equal(await workspacesModule.recordPush({ root, remote: 'origin', branch: 'main', commit: tip, report: ` \t${tip}:refs/heads/main\t[ok]\n` }), false)
  assert.deepEqual(await remove(), { removed: true })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'branch', '--list', branch), await record()], [false, false, '', null])
})

test('a push by GUSTA that finds the owner\'s commit already on the remote records nothing, and the removal leaves the branch', async t => {
  const { folder, branch, write, has, remote, remove, record } = await withRemote(t)
  await gustaPush(folder, 'origin', branch)
  const first = await record()
  await write('mine.txt', '', folder)
  await commitAll(folder, 'typed by the owner')
  const mine = await git(folder, 'rev-parse', 'HEAD')
  // The owner pushes the new commit by hand; publishing the same commit then changes nothing on the remote.
  await git(folder, 'push', '-q', 'origin', branch)
  await gustaPush(folder, 'origin', branch, { expected: false })
  assert.equal(await record(), first)
  await assert.rejects(remove(), { code: 'REMOTE_KEPT', remote: 'origin' })
  assert.deepEqual([await exists(folder), await has(branch), await git(remote, 'rev-parse', branch)], [false, false, mine])
})

test('a first push by GUSTA of a commit the owner already pushed records nothing', async t => {
  const { folder, branch, remote, remove, record } = await withRemote(t)
  const mine = await git(folder, 'rev-parse', 'HEAD')
  await git(folder, 'push', '-q', 'origin', branch)
  await gustaPush(folder, 'origin', branch, { expected: false })
  assert.equal(await record(), null)
  await assert.rejects(remove(), { code: 'REMOTE_KEPT', remote: 'origin' })
  assert.equal(await git(remote, 'rev-parse', branch), mine)
})

test('a message that arrives while the removal at the end of a turn is under way waits until it has ended', async t => {
  let release, reached
  const under = new Promise(resolve => { reached = resolve }), gate = new Promise(resolve => { release = resolve })
  const { sweepWorkspaces } = workspacesModule
  const room = await setup(t, { deps: { workspaces: { sweepWorkspaces: async (args, deps) => {
    if (args.only) { reached(); await gate }
    return sweepWorkspaces(args, deps)
  } } } })
  const { id, send, another, work, engines } = room
  await send()
  const b = await another()
  await work(b)
  await room.rooms.receive(id, { type: 'send', text: 'first', conversation: b })
  await under
  const second = room.rooms.receive(id, { type: 'send', text: 'second', conversation: b })
  await new Promise(resolve => setTimeout(resolve, 50))
  const engine = engines.findLast(entry => entry.conversation === b)
  assert.equal(engine.received.filter(type => type === 'send').length, 1)
  release()
  await second
  assert.equal(engine.received.filter(type => type === 'send').length, 2)
})
