// The workspaces of the conversations of a room (WEB-41), with a small real repository and a played engine.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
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
      return engines.findLast(engine => engine.conversation === (conversation ?? room.conversations.last(`room:${id}`))).folder
    },
    async another() { return (await room.rooms.newConversation(id)).id },
    frames: conversation => journal.since(0, [`room:${id}`]).filter(event => event.kind === 'frame' && event.conversation === conversation).map(({ data }) => data),
  }
  room.start()
  return room
}

test('the first conversation works in the project folder, and the first message of another one makes its worktree at the tip of the land branch', async t => {
  const { base, root, engines, id, rooms, send, another, conversations } = await setup(t)
  const tip = await git(root, 'rev-parse', 'main')
  // The first conversation is on a branch of its own work.
  await git(root, 'checkout', '-qb', 'topic')
  await git(root, 'commit', '-qm', 'not landed', '--allow-empty')
  assert.equal(await send(), root)
  const a = conversations.last(`room:${id}`), b = await another()
  assert.equal((await git(root, 'worktree', 'list')).split('\n').length, 1, 'an empty tab makes none')

  // What the page asks before the first message opens no workspace either.
  await rooms.receive(id, { type: 'models', conversation: b })
  assert.equal((await git(root, 'worktree', 'list')).split('\n').length, 1)
  await rooms.receive(id, { type: 'attach', index: 0, conversation: b })
  const folder = await send(b), short = b.slice(0, 8)
  assert.deepEqual([path.basename(folder), path.dirname(path.dirname(folder))], [`chat-${short}`, path.join(base, '.gusta-worktrees')])
  assert.deepEqual([await git(folder, 'branch', '--show-current'), await git(folder, 'rev-parse', 'HEAD')], [`gusta-chat-${short}`, tip])
  const [looked, worked] = engines.filter(engine => engine.conversation === b)
  assert.deepEqual([looked.disposed, worked.project, worked.received], [true, root, ['attach', 'send']])

  assert.equal(await send(b, 'again'), folder)
  assert.equal(await send(a, 'again'), root)
  assert.equal(engines.length, 3, 'a placed engine stays open')
  assert.equal(await git(root, 'branch', '--show-current'), 'topic')
})

test('a file changed in one conversation is neither seen nor changed in another', async t => {
  const { write, send, another } = await setup(t)
  const folders = [await send(), await send(await another()), await send(await another())]
  assert.equal(new Set(folders).size, 3)
  for (const [n, folder] of folders.entries()) {
    await write('a.txt', `changed ${n}\n`, folder)
    await write(`new-${n}.txt`, '', folder)
  }
  for (const [n, folder] of folders.entries()) {
    assert.equal(await readFile(path.join(folder, 'a.txt'), 'utf8'), `changed ${n}\n`)
    assert.deepEqual((await git(folder, 'status', '--porcelain')).split('\n').map(line => line.trim()), ['M a.txt', `?? new-${n}.txt`])
  }
})

test('a new workspace has the settings saved in the project folder, and one that works keeps its own', async t => {
  const { root, send, another } = await setup(t), of = folder => readSetting({ root: folder }, 'session-push')
  await send()
  const early = await send(await another())
  await vibeSettings({ root, set: ['session-push=false'] })
  const late = await send(await another())
  assert.deepEqual([await of(early), await of(late)], [true, false])
  assert.equal(await git(late, 'status', '--porcelain'), '')
})

test('two messages at once make one workspace, and two conversations that start together get one each', async t => {
  const { root, engines, send, another } = await setup(t)
  await send()
  const b = await another(), first = Promise.all([send(b), send(b)])
  const c = await another(), folders = [...await first, await send(c)]
  assert.equal(folders[0], folders[1])
  assert.equal(new Set([root, ...folders]).size, 3)
  assert.equal(engines.length, 3)
})

test('a conversation keeps its workspace after its tab was closed and after a restart, and gets it again on its branch when the folder is gone', async t => {
  const room = await setup(t)
  const { root, id, write, send, another } = room
  await send()
  const b = await another(), folder = await send(b)
  await write('b.txt', 'b\n', folder)
  await git(folder, 'add', '.')
  await git(folder, 'commit', '-qm', 'work')
  const work = await git(folder, 'rev-parse', 'HEAD')
  await write('open.txt', '', folder)
  await room.conversations.setOpen(`room:${id}`, b, false)
  assert.equal(await send(b), folder)
  await room.restart()
  assert.equal(await send(b), folder)
  assert.equal(await readFile(path.join(folder, 'open.txt'), 'utf8'), '')

  // Gone while its engine is open, then before a start, once with Git's own record of it.
  for (const forget of [false, true]) {
    await rm(folder, { recursive: true })
    if (forget) {
      await git(root, 'worktree', 'prune')
      await room.restart()
    }
    assert.equal(await send(b), folder)
    assert.deepEqual([await git(folder, 'branch', '--show-current'), await git(folder, 'rev-parse', 'HEAD')], [`gusta-chat-${b.slice(0, 8)}`, work])
  }
})

test('the command gives the workspace a message made, and one of an earlier version with its work', async t => {
  const { base, root, write, send, another } = await setup(t)
  await send()
  const b = await another(), made = await send(b)
  assert.equal((await vibeWorkFolder({ targetRoot: root, name: b }, { check: { refused: null } })).folder, made)
  // Made by hand as a version before this command did.
  const old = 'abcdef12-1234-4234-8234-123456789abc', folder = path.join(path.dirname(made), 'chat-abcdef12')
  await git(root, 'worktree', 'add', '-q', '-b', 'gusta-chat-abcdef12', folder)
  await write('open.txt', 'mine\n', folder)
  for (const targetRoot of [root, made]) {
    const answer = await vibeWorkFolder({ targetRoot, env: { GUSTA_HYPER_CONVERSATION: old } }, { check: { refused: null } })
    assert.deepEqual([answer.folder, answer.created], [folder, false])
  }
  assert.equal(await readFile(path.join(folder, 'open.txt'), 'utf8'), 'mine\n')
  assert.ok(folder.startsWith(base))
})

test('a conversation with a workspace stays there when it counts as the first of its room', async t => {
  const room = await setup(t)
  await room.send()
  const b = await room.another(), folder = await room.send(b)
  await room.restart()
  // The file that names the first conversation was lost.
  room.conversations.folder = () => b
  assert.equal(await room.send(b), folder)
})

test('with the two users the project user makes, reads and moves the workspace, and nothing is installed there', async t => {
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
  const { base, root, write, send, another } = await setup(t, { skills: false, deps: {
    projectAccess: async () => users, workspaces: { openWorkspace: fail, followLand: fail, takeKit: fail },
  } })
  await write(SKILL, '')
  await send()
  const b = await another(), folder = path.join(base, '.gusta-worktrees')
  await assert.rejects(send(b), { statusCode: 409, message: /^The workspace of this conversation has no GUSTA for claude\./ })
  const place = invoked.findLast(([, name]) => name !== 'sweepWorkspaces').at(-1)
  assert.ok(place.startsWith(folder))
  // The sweep a message causes runs beside it.
  assert.deepEqual(invoked.filter(([, name]) => name === 'sweepWorkspaces').map(([module, , { root: swept }]) => [module, swept]), [['./web-workspaces.mjs', root]])
  assert.deepEqual(invoked.filter(([, name]) => name !== 'sweepWorkspaces'), [
    ['./web-kit.mjs', 'installedVersion', root], ['./web-kit.mjs', 'installedVersion', root],
    ['./web-workspaces.mjs', 'openWorkspace', root, b], ['./web-kit.mjs', 'installedVersion', place],
    ['./web-workspaces.mjs', 'followLand', root, b], ['./web-workspaces.mjs', 'takeKit', root, b],
    ['./web-kit.mjs', 'installedVersion', place],
  ])
  assert.equal(await git(place, 'status', '--porcelain'), '')
})

test('a workspace with an older GUSTA follows the land branch when its work has landed, and takes its GUSTA files when not', async t => {
  const room = await setup(t)
  const { root, engines, frames, write, send, another } = room
  await send()
  const landed = await another(), folder = await send(landed), own = await another(), other = await send(own)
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
  await room.restart()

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
    return { dispose() {}, receive: async frame => {
      engine.received.push(frame.type === 'send' ? frame.text : frame.type)
      if (frame.type === 'withdraw') options.emit({ type: 'waiting', id: frame.id, withdrawn: true })
      if (frame.text === 'later') options.emit({ type: 'waiting', id: 'w', text: frame.text })
      else if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
    } }
  } } })
  const { id, rooms, frames, another } = room
  await rooms.receive(id, { type: 'send', text: 'hi' })
  const b = await another(), say = text => rooms.receive(id, { type: 'send', text, conversation: b })
  await say('first')
  const engine = engines.at(-1), { folder, emit } = engine
  const old = { statusCode: 409, message: /^The workspace of this conversation has GUSTA 0\.0\.1/ }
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
    return { dispose() {}, receive: async frame => {
      engine.received.push(frame.text ?? frame.type)
      if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
    } }
  } } })
  const { id, rooms, context, conversations, another } = room, { used } = conversations
  await rooms.receive(id, { type: 'send', text: 'hi' })
  const b = await another()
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
      await assert.rejects(say(frame, late), { statusCode: 409, data, message: /^The workspace of this conversation has GUSTA 0\.0\.1, which is older/ })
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
  await assert.rejects(send(b), { statusCode: 409, message: /^This project has no commit yet, .*send the message again\.$/, data: { state: 'idle', status: '' } })
  assert.deepEqual([engines.length, frames(b), rooms.state(id)], [1, before, 'idle'])
  const { conversation: first } = engines[0]
  assert.equal(await send(first), root)
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'first')
  assert.notEqual(await send(b), root)
})

test('a report comes from the workspace of its conversation first, then from the project folder', async t => {
  const room = await setup(t)
  const { root, id, rooms, write, send, another, conversations } = room
  await send()
  const a = conversations.last(`room:${id}`), b = await another()
  await write('spec/reports/only.md', 'project')
  await write('spec/reports/both.md', 'project')
  assert.equal((await rooms.report(id, 'both.md', b)).text, 'project', 'it has no workspace yet')
  const folder = await send(b)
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
  const { id, rooms, write, send, another } = room
  await send()
  const b = await another(), first = await send(b), c = await another(), second = await send(c)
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

test('the prepare commands run in a new workspace once, and a failure is told without their output', async t => {
  const arch = '# ARCH\n> rev:1\n\n## decisions\n- ARCH-1 [o] Verification\n  - prepare: `echo x >> prepared.txt && echo secret-output && false`\n'
  const { frames, send, another } = await setup(t, { arch })
  await send()
  const b = await another(), folder = await send(b)
  await send(b, 'again')
  assert.equal(await readFile(path.join(folder, 'prepared.txt'), 'utf8'), 'x\n')
  const told = frames(b).filter(({ type }) => type === 'notice')
  assert.equal(told.length, 1)
  assert.match(told[0].text, /preparation did not finish\. .*exit 1/)
})

test('a workspace is no project of its own', async t => {
  const { root, send, another } = await setup(t)
  await registerProject({ targetRoot: root, exact: true, mark: false })
  await send()
  const folder = await send(await another())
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

// A room with one further conversation whose work in its workspace is committed, and a clock two hours on.
async function worked(t, { land = true } = {}) {
  const room = await setup(t)
  const { root, write, send, another } = room
  await send()
  const b = await another(), folder = await send(b), branch = `gusta-chat-${b.slice(0, 8)}`
  await write('b.txt', 'b\n', folder)
  await commitAll(folder, 'work')
  if (land) await git(root, 'merge', '-q', '--ff-only', branch)
  const later = Date.now() + 2 * workspacesModule.WORKSPACE_QUIET_MS
  const sweep = (talk = {}, { remove, sizes, ...deps } = {}) => workspacesModule.sweepWorkspaces(
    { root, conversations: [{ id: b, busy: false, at: new Date().toISOString(), ...talk }], remove, sizes }, { now: () => later, size: async () => 2048, ...deps })
  const has = async name => Boolean(await git(root, 'branch', '--list', name))
  return Object.assign(room, { b, folder, branch, sweep, has, later })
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
  const { root, write, folder, branch, sweep, has, b, later } = await worked(t)
  const kept = async (why, ...args) => {
    const result = await sweep(...args)
    assert.deepEqual([result.removed, result.kept.map(entry => entry.why)], [0, [why]], why)
    assert.deepEqual([await exists(folder), await has(branch)], [true, true], why)
    return result.kept[0]
  }
  await kept('busy', { busy: true })
  await kept('recent', { at: new Date(later - workspacesModule.WORKSPACE_QUIET_MS + 1000).toISOString() })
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
  const ahead = await kept('ahead', { at: new Date(0).toISOString() })
  assert.deepEqual([ahead.commits, ahead.dirty, ahead.age > workspacesModule.WORKSPACE_QUIET_MS], [1, 0, true])
  // Only listing removes nothing, also what could go.
  await git(root, 'merge', '-q', '--ff-only', branch)
  assert.deepEqual(await sweep({}, { remove: false, sizes: false }), { removed: 0, freed: 0, kept: [] })
  assert.equal(await exists(folder), true)
  assert.equal((await sweep()).removed, 1)
})

test('after a removal the conversation keeps its history, and its next message makes a new workspace from the land branch under a new branch name', async t => {
  const room = await worked(t)
  const { root, id, b, folder, branch, send, has } = room
  // The room's own sweep, two hours on.
  room.context.clock = () => Date.now() + 2 * workspacesModule.WORKSPACE_QUIET_MS
  await room.restart()
  const before = await room.conversations.read(`room:${id}`, b)
  const result = await room.rooms.sweepWorkspaces(id, { sizes: false })
  assert.deepEqual([result.removed, await exists(folder), await has(branch)], [1, false, false])
  assert.deepEqual(await room.conversations.read(`room:${id}`, b), before)
  await git(root, 'commit', '-q', '--allow-empty', '-m', 'later')
  const again = await send(b, 'more')
  assert.equal(again, folder)
  assert.deepEqual([await git(again, 'branch', '--show-current'), await git(again, 'rev-parse', 'HEAD')], [`${branch}-2`, await git(root, 'rev-parse', 'main')])
  assert.equal(room.frames(b).filter(frame => frame.type === 'answer').length, 2)
  // Removed while its engine is open: the next message opens one in a new workspace again.
  assert.equal((await room.rooms.sweepWorkspaces(id, { sizes: false })).removed, 1)
  assert.equal(await send(b, 'last'), folder)
  assert.equal(await git(folder, 'branch', '--show-current'), `${branch}-3`)
})

test('the room\'s sweep keeps the workspace of a conversation that had a message within the hour', async t => {
  const room = await worked(t)
  const result = await room.rooms.sweepWorkspaces(room.id, { sizes: false })
  assert.deepEqual([result.removed, result.kept.map(entry => entry.why), await exists(room.folder)], [0, ['recent'], true])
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
  const { base, root, id, b, folder, branch, write, has, another, send } = room
  const remote = path.join(base, 'remote.git')
  await git(base, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await gustaPush(root, 'origin', branch)
  // A further conversation whose workspace holds nothing of its own is not listed.
  const c = await another()
  await send(c)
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
