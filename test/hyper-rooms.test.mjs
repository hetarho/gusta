import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { callLocal } from '../src/hyper-cli.mjs'
import { CONTRACT, PROJECT_ENV, projectId, serverFile, SERVICES } from '../src/hyper-contract.mjs'
import { createJournal } from '../src/hyper-journal.mjs'
import * as noticesModule from '../src/hyper-notices.mjs'
import * as rightsModule from '../src/hyper-rights.mjs'
import * as roomsModule from '../src/hyper-rooms.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'
import { projectAccess } from '../src/hyper-users.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'
import { refusedGit } from './helpers/project-user.mjs'

const { create, REPORT, routes } = roomsModule

// `onReceive(frame, emit)` plays the engine. By default a message starts a turn that stays open.
// The rooms run under this account, as in a declared development run. `projectAccess` replaces that.
function setup(t, { skills = true, onReceive, onOpen, orchestrator = 'claude', projectAccess = async () => null, sharedSignIns, engine, agentCatalog = async () => assert.fail('no list is read without a choice') } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-rooms-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'app')
  mkdirSync(path.join(root, 'spec'), { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: ${orchestrator}\n- agents: codex,claude\n- permission-mode: acceptEdits\n`)
  if (skills) {
    mkdirSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
    writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  }
  const id = projectId(root)
  const journal = createJournal({ dir: path.join(base, 'events') })
  const log = [], received = [], engines = []
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600',
    env: { KEEP: 'yes', XDG_STATE_HOME: path.join(base, 'state'), GUSTA_ORCHESTRATOR: 'x', GUSTA_VIBE_UNIT: 'x', GUSTA_ROLE: 'x' },
    services: { projects: { list: async () => [{ id, name: 'app', root }] } },
    deps: {
      projectAccess, sharedSignIns, agentCatalog,
      installSkills: async options => { log.push(['install', options]) },
      editorChat: engine ?? (async options => {
        log.push(['open', options])
        const engine = { emit: options.emit, disposed: false }
        engines.push(engine)
        await onOpen?.(options)
        options.emit({ type: 'ready', conversation: 'c1' })
        return {
          receive: async frame => {
            received.push(frame)
            if (onReceive) return onReceive(frame, options.emit)
            if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
          },
          dispose: () => { engine.disposed = true },
        }
      }),
    },
  }
  const rooms = create(context)
  t.after(() => rooms.dispose())
  const frames = () => journal.since(0, [`room:${id}`]).map(({ kind, data }) => { assert.equal(kind, 'frame'); return data })
  const states = () => journal.since(0, ['lobby']).filter(({ kind }) => kind === 'rooms').map(({ data }) => data.state)
  return { id, root, context, rooms, log, received, engines, frames, states, emit: frame => engines.at(-1).emit(frame) }
}

test('a posted frame reaches the engine and its frames reach the stream unchanged and in order', async t => {
  const { id, root, context, rooms, log, received, frames, emit } = setup(t)
  const [list, post] = routes(context, rooms)
  assert.deepEqual(await list.handler({}), [{ id, name: 'app', state: 'idle', status: '' }])
  const image = { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' }
  const message = { type: 'send', text: 'hi', images: 1 }
  await post.handler({ params: { id }, body: image })
  assert.deepEqual(await post.handler({ params: { id }, body: message }), { state: 'working', status: '' })
  assert.deepEqual(received, [image, message])
  const answer = { type: 'answer', text: 'a\nb', error: false, approval: null, canShare: false }
  emit({ type: 'progress', text: 'one\ntwo\n' })
  emit(answer)
  assert.deepEqual(frames(), [{ type: 'ready', conversation: 'c1' }, { type: 'start', text: 'hi' }, { type: 'progress', text: 'one\ntwo\n' }, answer])
  assert.deepEqual(await rooms.list(), [{ id, name: 'app', state: 'idle', status: 'two' }])

  assert.equal(log.length, 1)
  const { targetRoot, provider, access, accepts, env } = log[0][1]
  assert.deepEqual(accepts, ['choices', 'passed', 'model'])
  assert.deepEqual({ targetRoot, provider, access, env }, { targetRoot: root, provider: 'claude', access: 'acceptEdits', env: { KEEP: 'yes', XDG_STATE_HOME: context.env.XDG_STATE_HOME, GUSTA_HYPER: '1', [PROJECT_ENV.token]: env[PROJECT_ENV.token], [PROJECT_ENV.project]: id, [PROJECT_ENV.control]: 'http://127.0.0.1:4600' } })
  assert.equal(rooms.projectOfToken(env[PROJECT_ENV.token]), id)
})

test('unknown rooms and frames the client may not send are refused', async t => {
  const { id, rooms, log } = setup(t)
  for (const frame of [undefined, null, {}, { type: 'open' }, { type: 'close' }, { type: 'monitor' }]) await assert.rejects(rooms.receive(id, frame), { statusCode: 400 })
  await assert.rejects(rooms.receive('nope', { type: 'models' }), { statusCode: 404 })
  await assert.rejects(rooms.send('nope', 'hi'), { statusCode: 404 })
  assert.deepEqual(log, [])
})

test('the state follows the frames and each change is one rooms event', async t => {
  const { id, rooms, states, emit } = setup(t)
  await rooms.receive(id, { type: 'runStatus' })
  const steps = [
    [{ type: 'start' }, 'working'],
    [{ type: 'progress', text: 'x' }, 'working'],
    [{ type: 'answer', approval: { id: 'a' } }, 'question'],
    [{ type: 'start' }, 'working'],
    [{ type: 'answer', approval: null }, 'idle'],
    [{ type: 'questions', questions: { count: 1 } }, 'question'],
    [{ type: 'start' }, 'working'],
    [{ type: 'answer', approval: null }, 'question'],
    [{ type: 'questions', questions: null }, 'idle'],
    [{ type: 'run', state: 'working', status: { step: '#2', saved: 1, held: 0 } }, 'locked'],
    [{ type: 'run', state: 'ended', summary: { saved: [{}, {}], held: [] } }, 'idle'],
    [{ type: 'fatal', text: 'gone' }, 'stopped'],
  ]
  const expected = []
  let before = 'idle'
  for (const [frame, state] of steps) {
    emit(frame)
    assert.equal(rooms.state(id), state, JSON.stringify(frame))
    if (state !== before) expected.push(before = state)
    if (frame.type === 'run') assert.equal((await rooms.list())[0].status, frame.status ? '#2 · saved 1 · held 0' : 'saved 2 · held 0')
  }
  assert.deepEqual(states(), expected)
})

test('a hand-over to a room that is not idle is refused with its state and reaches no engine', async t => {
  const { id, rooms, received, emit } = setup(t)
  assert.deepEqual(await rooms.send(id, 'first'), { ok: true, state: 'working', status: '' })
  emit({ type: 'progress', text: 'reading' })
  const refused = async (state, status) => assert.deepEqual(await rooms.send(id, 'second'), { ok: false, state, status })
  await refused('working', 'reading')
  emit({ type: 'answer', approval: { id: 'a' } })
  await refused('question', 'reading')
  emit({ type: 'run', state: 'working', status: null })
  await refused('locked', '')
  emit({ type: 'fatal', text: 'x' })
  await refused('stopped', '')
  assert.equal(received.length, 1)
})

test('the owner sends to a room whose turn or run works, and a waiting message changes no state', async t => {
  let busy = false
  const { id, rooms, received, states, emit } = setup(t, { onReceive: (frame, emit) => {
    if (frame.type !== 'send') return
    if (busy) emit({ type: 'waiting', id: 'w1', text: frame.text })
    else emit({ type: 'start', text: frame.text })
  } })
  const message = { type: 'send', text: 'also this' }
  await rooms.receive(id, { type: 'send', text: 'first' })
  busy = true
  emit({ type: 'progress', text: 'reading' })
  assert.deepEqual(await rooms.receive(id, message), { state: 'working', status: 'reading' })
  emit({ type: 'waiting', id: 'w1', withdrawn: true })
  assert.deepEqual([rooms.state(id), states()], ['working', ['working']])
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'run', state: 'working', status: null })
  busy = false
  assert.deepEqual(await rooms.receive(id, message), { state: 'locked', status: '' })
  // The turn the message started still works: the next one waits.
  busy = true
  assert.deepEqual(await rooms.receive(id, message), { state: 'locked', status: '' })
  assert.deepEqual(received.map(({ text }) => text), ['first', 'also this', 'also this', 'also this'])
  assert.deepEqual(states(), ['working', 'idle', 'locked'])
})

for (const type of ['waiting', 'passed']) {
  test(`a message the engine takes with a ${type} frame while no turn works is taken`, async t => {
    const { id, rooms, emit } = setup(t, { onReceive: (frame, emit) => { if (frame.type === 'send') emit({ type, id: 'w1', text: frame.text }) } })
    await rooms.receive(id, { type: 'models' })
    emit({ type: 'start' })
    emit({ type: 'answer', approval: { id: 'a' } })
    assert.deepEqual(await rooms.receive(id, { type: 'send', text: 'later' }), { state: 'question', status: '' })
  })
}

test('a message passed to the working session changes neither the state nor the room list', async t => {
  let busy = false
  const { id, context, rooms, states, emit } = setup(t, { onReceive: (frame, emit) => {
    if (frame.type === 'send') emit(busy ? { type: 'passed', id: 'p1', text: frame.text } : { type: 'start', text: frame.text })
  } })
  await rooms.receive(id, { type: 'send', text: 'first' })
  emit({ type: 'progress', text: 'reading' })
  busy = true
  const events = () => context.journal.since(0, ['lobby']).length
  const before = events()
  assert.deepEqual(await rooms.receive(id, { type: 'send', text: 'also this' }), { state: 'working', status: 'reading' })
  emit({ type: 'passed', id: 'p1', read: true })
  emit({ type: 'passed', id: 'p1', returned: true })
  assert.deepEqual([rooms.state(id), states(), events()], ['working', ['working'], before])
  assert.deepEqual(await rooms.send(id, 'from the lobby'), { ok: false, state: 'working', status: 'reading' })
})

test('the owner withdraws a waiting message and closes a run that cannot be read', async t => {
  const { id, rooms, received, emit } = setup(t, { onReceive: (frame, emit) => {
    if (frame.type === 'dismissRun') emit({ type: 'run', state: 'dismissed' })
    if (frame.type === 'send') emit({ type: 'start', text: frame.text })
  } })
  await rooms.receive(id, { type: 'models' })
  emit({ type: 'run', state: 'working', unreadable: { reason: 'EACCES' } })
  assert.equal(rooms.state(id), 'locked')
  await rooms.receive(id, { type: 'withdraw', id: 'w1' })
  assert.deepEqual(await rooms.receive(id, { type: 'dismissRun' }), { state: 'idle', status: '' })
  assert.deepEqual(received.slice(1), [{ type: 'withdraw', id: 'w1' }, { type: 'dismissRun' }])
  assert.equal((await rooms.send(id, 'hi')).ok, true)
})

test('an approval still waits after the questions beside it are answered', async t => {
  const { id, rooms, received, emit } = setup(t)
  await rooms.receive(id, { type: 'models' })
  emit({ type: 'start' })
  emit({ type: 'answer', approval: { id: 'a' } })
  emit({ type: 'questions', questions: { count: 1 } })
  emit({ type: 'questions', questions: null })
  assert.deepEqual(await rooms.send(id, 'hi'), { ok: false, state: 'question', status: '' })
  assert.equal(received.length, 1)
})

test('a waiting rights request needs an answer in every state of the room and gives that state back', async t => {
  const { id, rooms, received, log, states, emit } = setup(t)
  await rooms.flag(id, 'rights', true)
  assert.deepEqual(await rooms.list(), [{ id, name: 'app', state: 'question', status: '' }])
  assert.deepEqual(await rooms.send(id, 'hi'), { ok: false, state: 'question', status: '' })
  assert.deepEqual([received, log], [[], []])
  // The owner can still write, and seeing the room answers nothing.
  assert.equal((await rooms.receive(id, { type: 'send', text: 'hi' })).state, 'question')
  const steps = [
    [{ type: 'progress', text: 'x' }, 'working'],
    [{ type: 'answer', approval: null }, 'idle'],
    [{ type: 'run', state: 'working', status: null }, 'locked'],
    [{ type: 'fatal', text: 'gone' }, 'stopped'],
  ]
  for (const [frame, state] of steps) {
    emit(frame)
    assert.equal(rooms.state(id), 'question', frame.type)
    await rooms.flag(id, 'rights', false)
    assert.equal(rooms.state(id), state)
    await rooms.flag(id, 'rights', true)
  }
  assert.deepEqual(states(), ['question', ...steps.flatMap(([, state]) => [state, 'question'])])
  await rooms.close(id)
  assert.equal(rooms.state(id), 'question')
  await rooms.flag('nope', 'rights', true)
})

test('a restarted server opens the conversation the room had', async t => {
  const { id, rooms, context, log } = setup(t)
  await rooms.receive(id, { type: 'models' })
  rooms.dispose()
  const again = create(context)
  t.after(() => again.dispose())
  await again.receive(id, { type: 'runStatus' })
  assert.deepEqual(log.map(([, options]) => options.conversation), [undefined, 'c1'])
  const file = path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/rooms.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  writeFileSync(file, '{')
  create(context).dispose()
})

test('a project keeps its tokens over restarts until it is removed, and only digests are stored', async t => {
  const { id, context, rooms, log } = setup(t)
  const file = path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/project-tokens.json')
  const token = () => log.at(-1)[1].env[PROJECT_ENV.token]
  const open = service => service.receive(id, { type: 'models' })
  const restart = async () => { const again = create(context); t.after(() => again.dispose()); await open(again); return again }
  await open(rooms)
  const first = token()
  assert.match(first, /^[\w-]{43}$/)
  // A second session of the same server gets the same token.
  log.at(-1)[1].emit({ type: 'fatal', text: 'x' })
  await open(rooms)
  assert.deepEqual([log.length, token()], [2, first])
  assert.equal(statSync(file).mode & 0o777, 0o600)
  for (const wrong of ['', 'x', first.slice(1), readFileSync(file, 'utf8').match(/[\da-f]{64}/)[0]]) assert.equal(rooms.projectOfToken(wrong), undefined)

  rooms.dispose()
  let again = await restart()
  assert.notEqual(token(), first)
  assert.deepEqual([first, token()].map(again.projectOfToken), [id, id])
  assert.ok(![first, token()].some(value => readFileSync(file, 'utf8').includes(value)))
  const second = token()
  // A run that outlived many servers keeps its channel.
  for (let count = 0; count < 30; count += 1) again = await restart()
  assert.deepEqual([first, second].map(again.projectOfToken), [id, id])

  const last = token()
  await again.close(id)
  assert.deepEqual([first, second, last].map(again.projectOfToken), [undefined, undefined, undefined])
  assert.equal(create(context).projectOfToken(last), undefined)
  // Added again, the project gets a new token.
  await open(again)
  assert.notEqual(token(), last)
  assert.equal(again.projectOfToken(token()), id)
})

test('a room that is closed before its engine opens gets no token', async t => {
  const { id, rooms, context, log } = setup(t, { skills: false })
  let release
  context.deps.installSkills = () => new Promise(resolve => { release = resolve })
  const service = create(context)
  t.after(() => service.dispose())
  const pending = service.receive(id, { type: 'models' })
  while (!release) await new Promise(resolve => setImmediate(resolve))
  await service.close(id)
  release()
  await assert.rejects(pending, { statusCode: 409 })
  assert.deepEqual([log, readdirSync(context.root).includes('state')], [[], false])
})

test('behind the real server the token is in the session alone', { timeout: 10000 }, async t => {
  const { id, context, log } = setup(t)
  const env = { XDG_STATE_HOME: context.env.XDG_STATE_HOME }, logs = []
  const modules = {
    [SERVICES.projects]: { create: () => ({ ...context.services.projects, find: async () => (await context.services.projects.list())[0] }) },
    [SERVICES.rooms]: roomsModule, [SERVICES.notices]: noticesModule, [SERVICES.rights]: rightsModule,
  }
  const server = await createHyperServer({
    env, root: context.root, settings: { 'hyper-bind': '127.0.0.1', 'hyper-port': '0', 'hyper-hosts': '-', 'hyper-preview-port': '4601' },
    deps: { ...context.deps, loadModule: async specifier => modules[specifier] ?? null, log: text => logs.push(text) },
  })
  t.after(() => server.close())
  const { rooms, notices } = server.context.services
  await rooms.receive(id, { type: 'send', text: 'hi' })
  const session = log[0][1].env, token = session[PROJECT_ENV.token]
  assert.equal(session[PROJECT_ENV.control], `http://127.0.0.1:${server.control.port}`)
  const call = async (query = '', options = {}) => {
    const response = await fetch(`${session[PROJECT_ENV.control]}/project/rights${query}`, { ...options, headers: { 'x-gusta-project': token, 'content-type': 'application/json' } })
    return { status: response.status, body: await response.json() }
  }
  const asked = await call('', { method: 'POST', body: JSON.stringify({ project: 'other', kind: 'containers', reason: 'why' }) })
  assert.deepEqual([asked.status, asked.body.project, asked.body.state], [200, id, 'waiting'])
  assert.deepEqual(await call(`?id=${asked.body.id}`), asked)
  assert.equal((await call('?id=nope')).status, 404)

  assert.equal((await notices.list()).length, 1)
  const files = readdirSync(context.env.XDG_STATE_HOME, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath ?? entry.path, entry.name))
  assert.ok(files.includes(serverFile(env)) && files.some(file => file.endsWith('.jsonl')) && files.some(file => file.endsWith('project-tokens.json')))
  for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes(token), file)
  assert.ok(!logs.join('').includes(token))
})

test('a room with a stored run opens again, unless the rooms are closed meanwhile', async t => {
  const { id, root, context, log } = setup(t)
  const before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = context.env.XDG_STATE_HOME
  t.after(() => { before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before })
  const chat = await openConversation(root)
  mkdirSync(path.join(context.env.XDG_STATE_HOME, 'gusta/hyper'), { recursive: true })
  writeFileSync(path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/rooms.json'), JSON.stringify({ [id]: chat.id }))
  const restarted = () => { const rooms = create(context); t.after(() => rooms.dispose()); return rooms }
  await restarted().resume()
  assert.equal(log.length, 0)
  await chat.runs(chat.id, { tag: 'run01', works: [] })
  const closing = restarted(), resumed = closing.resume()
  closing.dispose()
  await resumed
  assert.equal(log.length, 0)
  await restarted().resume()
  assert.deepEqual(log.map(([step, { conversation }]) => [step, conversation]), [['open', chat.id]])
})

test('a message the engine does not take is reported as refused', async t => {
  const replies = [{ type: 'run', state: 'working', status: null }, { type: 'notice', text: 'too long' }]
  const { id, rooms, emit } = setup(t, { onReceive: (frame, emit) => emit(replies.shift()) })
  assert.deepEqual(await rooms.send(id, 'hi'), { ok: false, state: 'locked', status: '' })
  emit({ type: 'run', state: 'ended', summary: {} })
  assert.deepEqual(await rooms.send(id, 'hi'), { ok: false, state: 'idle', status: 'too long' })
})

test('two messages at once start one turn', async t => {
  const { id, rooms, received, log } = setup(t)
  const results = await Promise.all([rooms.send(id, 'a'), rooms.send(id, 'b')])
  assert.deepEqual(results.map(({ ok }) => ok), [true, false])
  assert.deepEqual([received.length, log.length], [1, 1])
})

test('only a turn the owner stopped is marked as stopped', async t => {
  const { id, rooms, frames, emit } = setup(t)
  const turn = async stop => {
    await rooms.receive(id, { type: 'send', text: 'hi' })
    if (stop) await rooms.receive(id, { type: stop })
    emit({ type: 'answer', text: 'x', error: true })
  }
  await turn('interrupt')
  await turn()
  await turn('stopRun')
  // A Stop with no turn going marks no later one.
  await rooms.receive(id, { type: 'interrupt' })
  await turn()
  assert.deepEqual(frames().filter(({ type }) => type === 'answer').map(({ stopped }) => stopped), [true, undefined, true, undefined])
})

test('missing coordinator skills are installed before the engine opens', async t => {
  const { id, root, rooms, log } = setup(t, { skills: false })
  await rooms.receive(id, { type: 'models' })
  assert.deepEqual(log.map(([step]) => step), ['install', 'open'])
  assert.deepEqual(log[0][1], { targetRoot: root, agents: ['claude'] })
  // Without a coordinator setting, the agents policy names the tool.
  const other = setup(t, { orchestrator: 'off' })
  await other.rooms.receive(other.id, { type: 'models' })
  assert.deepEqual([other.log[0][1].agents, other.log[1][1].provider], [['codex'], 'codex'])
})

test('a failed start or a failing engine stops the room and the next frame opens it again', async t => {
  let fail = true
  const { id, rooms, engines, log, frames } = setup(t, {
    onOpen: () => { if (fail) throw new Error('no start') },
    onReceive: frame => { if (frame.type === 'setup') throw new Error('broken') },
  })
  await assert.rejects(rooms.receive(id, { type: 'models' }), { statusCode: 409, message: 'no start', data: { state: 'stopped', status: '' } })
  assert.deepEqual(frames(), [{ type: 'fatal', text: 'no start' }])
  fail = false
  await rooms.receive(id, { type: 'models' })
  assert.equal(rooms.state(id), 'idle')
  await rooms.receive(id, { type: 'setup' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([rooms.state(id), engines.at(-1).disposed], ['stopped', true])
  await rooms.receive(id, { type: 'models' })
  assert.equal(log.at(-1)[1].conversation, 'c1')
})

test('closing a room disposes its engine, also while it opens, and drops late frames', async t => {
  let release
  const { id, rooms, engines, frames } = setup(t, { onOpen: () => new Promise(resolve => { release = resolve }) })
  const pending = rooms.receive(id, { type: 'models' })
  while (!release) await new Promise(resolve => setImmediate(resolve))
  await rooms.close(id)
  release()
  await assert.rejects(pending, { statusCode: 409 })
  assert.equal(engines[0].disposed, true)
  assert.deepEqual(frames(), [])
  await rooms.close(id)
})

test('a paired device reads a report of the project and nothing else', { timeout: 10000 }, async t => {
  const { id, root, context } = setup(t)
  const reports = path.join(root, 'spec/reports')
  mkdirSync(path.join(reports, 'folder.md'), { recursive: true })
  writeFileSync(path.join(reports, 'run 1.md'), '# Run\n')
  writeFileSync(path.join(reports, 'notes.txt'), 'secret')
  writeFileSync(path.join(root, 'spec/PRIVATE.md'), 'secret')
  writeFileSync(path.join(reports, 'large.md'), '')
  truncateSync(path.join(reports, 'large.md'), REPORT.maxBytes + 1)
  symlinkSync('run 1.md', path.join(reports, 'latest.md'))
  symlinkSync('../PRIVATE.md', path.join(reports, 'out.md'))
  symlinkSync('notes.txt', path.join(reports, 'text.md'))
  symlinkSync(context.root, path.join(reports, 'linked'))

  // The projects service of the fixture and the real rooms, behind the real server.
  const env = { XDG_STATE_HOME: context.env.XDG_STATE_HOME }
  const modules = { [SERVICES.projects]: { create: () => context.services.projects }, [SERVICES.rooms]: roomsModule }
  const server = await createHyperServer({
    env, root: context.root, settings: { 'hyper-bind': '127.0.0.1', 'hyper-port': '0', 'hyper-hosts': '-', 'hyper-preview-port': '4601' },
    deps: { ...context.deps, loadModule: async specifier => modules[specifier] ?? null },
  })
  t.after(() => server.close())
  const address = `http://127.0.0.1:${server.control.port}`
  const read = async (name, headers, room = id) => {
    const response = await fetch(`${address}/api/rooms/${room}/reports/${name}`, { headers })
    return { status: response.status, body: await response.json() }
  }
  assert.equal((await read('run%201.md')).status, 401)
  const { code } = await callLocal('/local/pair-code', {}, { env })
  const paired = await fetch(`${address}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })
  const headers = { cookie: paired.headers.getSetCookie()[0].split(';')[0] }

  assert.deepEqual(await read('run%201.md', headers), { status: 200, body: { name: 'run 1.md', text: '# Run\n' } })
  assert.deepEqual((await read('latest.md', headers)).body, { name: 'latest.md', text: '# Run\n' })
  const refused = {
    'out.md': 400, 'text.md': 400, 'notes.txt': 400, '..%2FPRIVATE.md': 400, '..%5CPRIVATE.md': 400, 'linked%2Fx.md': 400, '..md': 400, '.md': 400, 'a%00.md': 400,
    'none.md': 404, 'folder.md': 404, 'large.md': 413,
  }
  for (const [name, status] of Object.entries(refused)) {
    const { status: actual, body } = await read(name, headers)
    assert.equal(actual, status, name)
    assert.ok(!JSON.stringify(body).includes('secret'), name)
  }
  assert.equal((await read('run%201.md', headers, 'nope')).status, 404)
  // A linked reports folder would open any folder of the machine.
  rmSync(reports, { recursive: true })
  symlinkSync(path.join(root, 'spec'), reports)
  assert.equal((await read('PRIVATE.md', headers)).status, 400)
})

// The project user of a server with the two users. No command runs.
function projectUser(t, answers = {}) {
  const shared = mkdtempSync(path.join(os.tmpdir(), 'gusta-shared-'))
  t.after(() => rmSync(shared, { recursive: true, force: true }))
  for (const name of ['work', 'profiles/claude-default', 'profiles/codex-default']) mkdirSync(path.join(shared, name), { recursive: true })
  const invoked = []
  const users = {
    project: { uid: process.getuid?.(), home: '/home/gusta-work' }, path: async () => '/usr/bin', copy: '/opt/gusta-hyper',
    admin: async () => ({ code: 0 }), as: async () => ({ code: 0 }),
    invoke: async (module, name, ...args) => { invoked.push([module, name, ...args]); return answers[name] },
  }
  return { invoked, options: { projectAccess: async () => users, sharedSignIns: { base: shared } } }
}

test('with the two users a room starts its coordinator as the project user and works in the project through it', { skip: process.platform === 'win32' }, async t => {
  const { invoked, options } = projectUser(t, { runState: { working: false } })
  const { id, root, rooms, log } = setup(t, { skills: false, ...options })
  await rooms.receive(id, { type: 'models' })
  assert.deepEqual(invoked, [['./installer.mjs', 'installSkills', { targetRoot: root, agents: ['claude'] }]])
  assert.equal(log.length, 1, 'the server installs nothing itself')
  const { launcher, env, deps, limitsDirectory } = log[0][1]
  assert.ok(!limitsDirectory.startsWith(root + path.sep))

  const spawned = []
  const spawn = (command, args) => { spawned.push([command, ...args]); throw new Error('no process in this test') }
  await assert.rejects(cliCoordinator({ root, provider: 'claude', instructions: 'Role.', env, launcher, spawn, progress() {}, user: 'gusta' }).ask('hi', undefined, new AbortController().signal), /no process/)
  assert.deepEqual(spawned[0].slice(0, 3), ['sudo', '-n', 'systemd-run'])
  assert.ok(spawned[0].includes('--uid=gusta-work') && spawned[0].includes(`--working-directory=${root}`))
  // The names a start stops after a cut turn.
  assert.match(spawned[0].join(' '), /--unit=gusta-room-\w+\.service /)
  assert.ok(!spawned[0].join(' ').includes(env[PROJECT_ENV.token]))

  assert.deepEqual(await deps.runState({ root, tag: 'run01', works: [] }), { working: false })
  await deps.runSummary({ root, tag: 'run01', works: [], env })
  assert.deepEqual(invoked.slice(1), [['./git-identity.mjs', 'identityEnvironment', root], ['./chat-yammy.mjs', 'runState', { root, tag: 'run01', works: [] }], ['./chat-yammy.mjs', 'runSummary', { root, tag: 'run01', works: [] }]])
})

test('a project room offers no tool whose sign-in the lobby keeps', { skip: process.platform === 'win32' }, async t => {
  const agy = setup(t, { orchestrator: 'agy', ...projectUser(t).options })
  await assert.rejects(agy.rooms.receive(agy.id, { type: 'models' }), /agy works only in the lobby.*claude or codex/)
  assert.deepEqual(agy.log, [])
  const unset = setup(t, { orchestrator: 'off', ...projectUser(t).options })
  writeFileSync(path.join(unset.root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- agents: agy,claude\n')
  await unset.rooms.receive(unset.id, { type: 'models' })
  assert.equal(unset.log[0][1].provider, 'claude')
})

test('without the two users a room starts under the caller elsewhere and in a declared development run only', async t => {
  const call = async () => ({ code: 2, stdout: '', stderr: '' }) // This machine knows neither account.
  const started = async (platform, dev) => {
    const { id, rooms, log } = setup(t, { projectAccess: ({ env }) => projectAccess({ env: { ...env, ...dev }, platform, uid: 1000, call }) })
    await rooms.receive(id, { type: 'models' }).catch(error => assert.match(error.message, /No project session starts.*Run gusta hyper/))
    return log.filter(([what, options]) => what === 'open' && !options.launcher).length
  }
  const dev = { GUSTA_HYPER_DEV: '1' }
  assert.deepEqual([await started('darwin'), await started('linux', dev), await started('linux')], [1, 1, 0])
})

test('a report the server may not open is read as the project user', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const { invoked, options } = projectUser(t, { readReport: 'private' })
  const { id, root, rooms } = setup(t, options)
  mkdirSync(path.join(root, 'spec/reports'))
  writeFileSync(path.join(root, 'spec/reports/open.md'), 'shared')
  writeFileSync(path.join(root, 'spec/reports/closed.md'), 'x', { mode: 0o000 })
  assert.deepEqual([(await rooms.report(id, 'open.md')).text, (await rooms.report(id, 'closed.md')).text], ['shared', 'private'])
  assert.deepEqual(invoked, [['./hyper-rooms.mjs', 'readReport', root, 'closed.md']])
})

test('the real engine starts the coordinator through systemd-run and runs no tool and no Git of its own in the project', { skip: process.platform !== 'linux' }, async t => {
  const { id, root, context, rooms, frames } = setup(t, { ...projectUser(t).options, engine: editorChat })
  execFileSync('git', ['init', '-q', root])
  const received = refusedGit(t)
  context.env.PATH = process.env.PATH
  const until = async type => {
    for (let n = 0; n < 400; n++) {
      const frame = frames().find(frame => frame.type === type)
      if (frame) return frame
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail(`no ${type} frame: ${JSON.stringify(frames())}`)
  }
  await rooms.receive(id, { type: 'send', text: 'hello' })
  assert.equal((await until('answer')).text, 'hi')
  const session = received().find(line => line.startsWith('sudo -n systemd-run '))
  assert.match(session, new RegExp(`--uid=gusta-work .*--working-directory=${root} .*/usr/bin/env claude --print`))
  await rooms.receive(id, { type: 'models' })
  await until('models')
  await rooms.receive(id, { type: 'setup', request: 1 })
  assert.ok((await until('setup')).result)
  const tools = received().filter(line => /^(claude|codex|agy) in /.test(line))
  assert.ok(tools.length)
  assert.deepEqual([...new Set(tools.map(line => line.split(' in ')[1]))], [path.join(context.env.XDG_STATE_HOME, 'gusta/hyper')])
  assert.ok(received().some(line => line.startsWith(`sudo -n -H -u gusta-work -- env LC_ALL=C GIT_OPTIONAL_LOCKS=0 git -C ${root} rev-parse`)))
})

// The route as the control plane calls it.
const startOver = (context, rooms, id) => routes(context, rooms).find(({ path }) => path === '/api/rooms/:id/conversation').handler({ params: { id } })
const chosen = (context, id) => JSON.parse(readFileSync(path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/rooms.json'), 'utf8'))[id]
const emptied = [{ type: 'ready' }, { type: 'history', messages: [] }]

test('a new conversation empties the room without a turn, and the next message opens another engine', async t => {
  const { id, context, rooms, log, received, engines, frames, emit } = setup(t)
  await assert.rejects(startOver(context, rooms, 'nope'), { statusCode: 404 })
  await rooms.receive(id, { type: 'send', text: 'one' })
  emit({ type: 'ready', conversation: 'c1', images: { count: 2 } })
  emit({ type: 'progress', text: 'reading' })
  emit({ type: 'answer', text: 'done' })
  const count = frames().length
  assert.equal(await startOver(context, rooms, id), undefined)
  assert.deepEqual(frames().slice(count), [{ type: 'ready', images: { count: 2 } }, emptied[1]])
  assert.deepEqual([engines.length, engines[0].disposed, received.filter(({ type }) => type === 'send').length], [1, true, 1])
  assert.deepEqual(await rooms.list(), [{ id, name: 'app', state: 'idle', status: '' }])
  // Late frames of the earlier engine stay out.
  engines[0].emit({ type: 'start' })
  assert.equal(frames().length, count + 2)

  assert.deepEqual(await rooms.send(id, 'two'), { ok: true, state: 'working', status: '' })
  emit({ type: 'answer', text: 'done' })
  assert.equal((await rooms.receive(id, { type: 'send', text: 'three' })).state, 'working')
  const [before, after] = log.map(([, options]) => options)
  assert.equal(log.length, 2)
  assert.match(after.conversation, /^[0-9a-f-]{36}$/)
  assert.notEqual(after.conversation, 'c1')
  assert.equal(after.env[PROJECT_ENV.token], before.env[PROJECT_ENV.token])
  assert.equal(rooms.projectOfToken(before.env[PROJECT_ENV.token]), id)
})

test('no new conversation starts while a turn or a run works or a message is on its way', async t => {
  const config = process.env.XDG_CONFIG_HOME
  t.after(() => { config === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = config })
  let release
  const { id, context, rooms, engines, frames, emit } = setup(t, { onReceive: (frame, emit) => {
    if (frame.type !== 'send') return
    if (frame.text === 'slow') return new Promise(resolve => { release = resolve })
    emit({ type: 'start', text: frame.text })
  } })
  process.env.XDG_CONFIG_HOME = path.join(context.root, 'config')
  const refused = async (data, message) => {
    const count = frames().length
    await assert.rejects(startOver(context, rooms, id), { statusCode: 409, message, data })
    assert.deepEqual([frames().length, engines.length, engines[0].disposed, chosen(context, id)], [count, 1, false, 'c1'])
  }
  const english = 'The room is working. Start a new conversation when it is done.'
  await rooms.receive(id, { type: 'send', text: 'one' })
  emit({ type: 'progress', text: 'reading' })
  await refused({ state: 'working', status: 'reading' }, english)
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'run', state: 'working', status: { step: '#2', saved: 1, held: 0 } })
  await setUiLanguage('ko')
  await refused({ state: 'locked', status: '#2 · saved 1 · held 0' }, '작업방이 작업 중입니다. 작업이 끝난 뒤 새 대화를 시작하세요.')
  await setUiLanguage('en')
  emit({ type: 'run', state: 'ended', summary: {} })
  const sending = rooms.receive(id, { type: 'send', text: 'slow' }).catch(error => error)
  while (!release) await new Promise(resolve => setImmediate(resolve))
  await refused({ state: 'idle', status: 'saved 0 · held 0' }, english)
  release()
  assert.equal((await sending).statusCode, 409)
  await startOver(context, rooms, id)
  assert.equal(engines[0].disposed, true)
})

test('a run whose first state arrives late still refuses a new conversation', async t => {
  // As the real engine does: the state of a stored run follows the opening, and `runStatus` is answered after it.
  const { id, context, rooms, frames, engines, log } = setup(t, { onReceive: async (frame, emit) => {
    if (frame.type !== 'runStatus') return
    await new Promise(resolve => setImmediate(resolve))
    emit({ type: 'run', state: 'working', status: null })
  } })
  await assert.rejects(startOver(context, rooms, id), { statusCode: 409, data: { state: 'locked', status: '' } })
  assert.deepEqual(frames().map(({ type }) => type), ['ready', 'run'])
  assert.deepEqual([log.length, engines[0].disposed], [1, false])
})

test('a message sent together with a new conversation is never lost', async t => {
  for (const order of ['message first', 'new conversation first']) {
    const { id, context, rooms, received, engines } = setup(t)
    await rooms.receive(id, { type: 'models' })
    const calls = [() => rooms.receive(id, { type: 'send', text: 'hello' }), () => startOver(context, rooms, id)]
    if (order !== 'message first') calls.reverse()
    const results = await Promise.allSettled(calls.map(call => call()))
    const [message, fresh] = order === 'message first' ? results : results.reverse()
    assert.equal(message.status, 'fulfilled', order)
    assert.equal(received.filter(({ type }) => type === 'send').length, 1, order)
    assert.deepEqual(engines.map(({ disposed }) => disposed), fresh.status === 'fulfilled' ? [true, false] : [false], order)
  }
})

test('a new conversation leaves questions and an approval behind and keeps a waiting rights request', async t => {
  const { id, context, rooms, states, emit } = setup(t)
  await rooms.receive(id, { type: 'models' })
  emit({ type: 'answer', approval: { id: 'a' } })
  emit({ type: 'questions', questions: { count: 1 } })
  await startOver(context, rooms, id)
  assert.deepEqual([rooms.state(id), (await rooms.list())[0].state, states()], ['idle', 'idle', ['question', 'idle']])
  await rooms.receive(id, { type: 'models' })
  emit({ type: 'questions', questions: { count: 1 } })
  await rooms.flag(id, 'rights', true)
  await startOver(context, rooms, id)
  assert.equal(rooms.state(id), 'question')
  await rooms.flag(id, 'rights', false)
  assert.equal(rooms.state(id), 'idle')
})

test('a new conversation keeps what is always allowed', async t => {
  const { id, context, rooms, emit } = setup(t)
  const file = path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/rights.json')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ always: { [id]: ['containers'] }, requests: [] }))
  context.services.rooms = rooms
  const rights = context.services.rights = await rightsModule.create(context)
  t.after(() => rights.dispose?.())
  await rooms.receive(id, { type: 'send', text: 'one' })
  emit({ type: 'answer', text: 'done' })
  const stored = readFileSync(file, 'utf8')
  await startOver(context, rooms, id)
  assert.deepEqual([(await rights.list(id)).always, readFileSync(file, 'utf8')], [['containers'], stored])
})

test('a new conversation from a trusted device ends the external mark, one from an external session sets it', async t => {
  const { id, context, rooms, emit } = setup(t)
  const calls = []
  context.services.rights = { markExternal: project => calls.push(['mark', project]), clearExternal: project => calls.push(['clear', project]) }
  await rooms.newConversation(id, { external: true })
  assert.deepEqual(calls.splice(0), [['mark', id]])
  await startOver(context, rooms, id)
  assert.deepEqual(calls.splice(0), [['clear', id]])
  // A refused one changes nothing.
  await rooms.receive(id, { type: 'send', text: 'one' })
  await assert.rejects(startOver(context, rooms, id), { statusCode: 409 })
  await assert.rejects(rooms.newConversation(id, { external: true }), { statusCode: 409 })
  assert.deepEqual(calls, [])
  // Without the mark stored, the external session gets no new conversation.
  emit({ type: 'answer', text: 'done' })
  const before = chosen(context, id)
  context.services.rights.markExternal = () => { throw new Error('full') }
  await assert.rejects(rooms.newConversation(id, { external: true }), /full/)
  assert.equal(chosen(context, id), before)
})

test('a room that cannot open starts a new conversation', async t => {
  let fail = true
  const { id, context, rooms, frames, log } = setup(t, { onOpen: () => { if (fail) throw new Error('no start') } })
  await assert.rejects(rooms.receive(id, { type: 'models' }), { statusCode: 409 })
  await startOver(context, rooms, id)
  assert.deepEqual([rooms.state(id), frames().slice(-2)], ['idle', emptied])
  fail = false
  await rooms.receive(id, { type: 'models' })
  assert.match(log.at(-1)[1].conversation, /^[0-9a-f-]{36}$/)
})

// The real engine keeps its conversations under this process's state folder. Each message is one CLI process that answers `hi`.
function realRoom(t) {
  const room = setup(t, { ...projectUser(t).options, engine: editorChat })
  const { id, root, context, rooms, frames } = room
  execFileSync('git', ['init', '-q', root])
  const received = refusedGit(t), before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = context.env.XDG_STATE_HOME
  t.after(() => { before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before })
  context.env.PATH = process.env.PATH
  const answers = () => frames().filter(({ type }) => type === 'answer')
  return { ...room, sessions: () => received().filter(line => line.startsWith('sudo -n systemd-run ')),
    restart() { rooms.dispose(); const again = create(context); t.after(() => again.dispose()); return again },
    conversations: () => frames().filter(({ type, conversation }) => type === 'ready' && conversation).map(({ conversation }) => conversation),
    texts: async chat => (await (await openConversation(root, chat)).snapshot()).messages.filter(({ who }) => who === 'user').map(({ text }) => text),
    async ask(service, text) {
      const count = answers().length
      await service.receive(id, { type: 'send', text })
      for (let n = 0; answers().length === count; n++) {
        assert.ok(n < 400, 'no answer')
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      assert.equal(answers().at(-1).error, false, answers().at(-1).text)
    } }
}

test('the real engine carries nothing into a new conversation, keeps the earlier one stored and stays on the new one over restarts', { skip: process.platform !== 'linux' }, async t => {
  const { id, context, rooms, restart, ask, sessions, conversations, texts } = realRoom(t)
  await ask(rooms, 'add login')
  await startOver(context, rooms, id)
  assert.equal(sessions().length, 1)
  const second = restart()
  await ask(second, 'what is running')
  const [earlier, ...later] = conversations()
  const current = later.at(-1)
  assert.notEqual(current, earlier)
  assert.ok(!sessions()[1].includes('--resume'))
  assert.deepEqual([await texts(earlier), await texts(current)], [['add login'], ['what is running']])
  second.dispose()
  await ask(restart(), 'and now')
  assert.equal(conversations().at(-1), current)
  assert.deepEqual([await texts(earlier), await texts(current)], [['add login'], ['what is running', 'and now']])
})

test('after a restart a room whose stored run still works refuses a new conversation', { skip: process.platform !== 'linux' }, async t => {
  const working = projectUser(t, { runState: { working: true, step: '#1', saved: 0, held: 0 } })
  const { id, root, context, rooms, frames } = setup(t, { ...working.options, engine: editorChat })
  execFileSync('git', ['init', '-q', root])
  refusedGit(t)
  const before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = context.env.XDG_STATE_HOME
  t.after(() => { before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before })
  context.env.PATH = process.env.PATH
  await rooms.receive(id, { type: 'models' })
  const conversation = chosen(context, id)
  await (await openConversation(root, conversation)).runs(conversation, { tag: 'run01', works: [] })
  rooms.dispose()
  const again = create(context)
  t.after(() => again.dispose())
  await assert.rejects(startOver(context, again, id), { statusCode: 409, data: { state: 'locked', status: '#1 · saved 0 · held 0' } })
  assert.equal(chosen(context, id), conversation)
  assert.ok(!frames().some(({ type }) => type === 'start'))
})

const CUT = { type: 'answer', error: true, cut: true, text: 'This turn was cut because the server restarted. Send a message to go on.' }

test('a room turn a stop cut ends once at the next start, and the room takes the next message as a new turn', async t => {
  const { id, rooms, context, engines, frames, states } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  assert.equal((await rooms.list())[0].state, 'working')
  await rooms.dispose()
  assert.ok(engines[0].disposed)
  const left = frames()
  assert.equal(left.at(-1).type, 'start')
  const restart = () => { const again = create(context); t.after(() => again.dispose()); return again }
  restart()
  const again = restart()
  assert.deepEqual(frames(), [...left, CUT])
  assert.deepEqual(states(), ['working', 'idle'], 'an open list reads the room again')
  assert.deepEqual(await again.list(), [{ id, name: 'app', state: 'idle', status: '' }])
  await again.resume()
  assert.equal(engines.length, 1, 'no engine opens for it')
  assert.deepEqual(await again.receive(id, { type: 'send', text: 'two' }), { state: 'working', status: '' })
  assert.deepEqual(frames().at(-1), { type: 'start', text: 'two' })
})

test('a room without an open turn gets no frame at a start, and another room\'s cut turn does not touch it', async t => {
  const { id, rooms, context, frames, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  emit({ type: 'answer', text: 'done' })
  await rooms.dispose()
  const { journal } = context, left = frames(), lobby = () => journal.since(0, ['lobby']).length, before = lobby()
  journal.append('room:other', 'frame', { type: 'start', text: 'x' })
  const again = create(context)
  t.after(() => again.dispose())
  assert.deepEqual(frames(), left)
  assert.equal(lobby(), before)
  assert.deepEqual(journal.since(0, ['room:other']).map(({ data }) => data).at(-1), CUT)
})

test('a cut room whose run still works shows the run again', { skip: process.platform !== 'linux' }, async t => {
  const working = projectUser(t, { runState: { working: true, step: '#1', saved: 0, held: 0 } })
  const { id, root, context, rooms, frames } = setup(t, { ...working.options, engine: editorChat })
  execFileSync('git', ['init', '-q', root])
  refusedGit(t)
  const before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = context.env.XDG_STATE_HOME
  t.after(() => { before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before })
  context.env.PATH = process.env.PATH
  await rooms.receive(id, { type: 'models' })
  const conversation = chosen(context, id)
  await (await openConversation(root, conversation)).runs(conversation, { tag: 'run01', works: [] })
  await rooms.dispose()
  context.journal.append(`room:${id}`, 'frame', { type: 'start', text: 'how far' })
  const again = create(context)
  t.after(() => again.dispose())
  assert.equal(frames().at(-1).cut, true)
  await again.resume()
  for (let n = 0; again.state(id) !== 'locked'; n++) {
    assert.ok(n < 400, JSON.stringify(frames()))
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal((await again.list())[0].status, '#1 · saved 0 · held 0')
})

test('after a cut turn a start stops the coordinators left in their units before a room opens', { skip: process.platform === 'win32' }, async t => {
  const { options } = projectUser(t)
  const steps = [], users = await options.projectAccess()
  let release
  const { id, rooms, context, log } = setup(t, { ...options, onOpen: () => { steps.push('open') },
    projectAccess: async () => ({ ...users, admin: async argv => { steps.push(argv.join(' ')); await new Promise(resolve => { release = resolve }); return { code: 0 } } }) })
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.dispose()
  assert.deepEqual(steps, ['open'])
  const again = create(context)
  t.after(() => again.dispose())
  const sent = again.receive(id, { type: 'send', text: 'two' })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(steps, ['open', 'systemctl stop gusta-room-*.service'])
  assert.equal(log.length, 1)
  release()
  await sent
  assert.deepEqual(steps.slice(2), ['open'])
})

test('stopping the rooms waits until the coordinator of each turn has ended', async t => {
  const steps = []
  let end
  const { id, rooms } = setup(t, { onReceive: async (frame, emit) => {
    emit({ type: 'start', text: frame.text })
    await new Promise(resolve => { end = resolve })
    steps.push('ended')
  } })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const stopped = rooms.dispose().then(() => steps.push('stopped'))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(steps, [])
  end()
  await stopped
  assert.deepEqual(steps, ['ended', 'stopped'])
})

const lists = models => async () => ({ tools: Object.entries(models).map(([tool, names]) => ({ tool, status: 'ok', models: names.map(model => ({ model })) })) })

test('a room keeps the owner\'s model on the server, for the next turn and over restarts, until the project is removed', async t => {
  const { id, root, context, rooms, log, emit } = setup(t, { agentCatalog: lists({ claude: ['opus', 'sonnet'], codex: ['terra'] }) })
  const mounted = name => routes(context, rooms).find(({ method, path }) => method === CONTRACT.routes[name].method && path === CONTRACT.routes[name].path).handler
  const read = () => mounted('roomModel')({ params: { id } }), choose = body => mounted('chooseRoomModel')({ params: { id }, body })
  const events = () => context.journal.since(0, [`room:${id}`]).filter(({ kind }) => kind === 'model').map(({ data }) => data)
  const models = ['opus', 'sonnet'], settings = readFileSync(path.join(root, 'spec/SETTINGS.md'), 'utf8')

  assert.deepEqual(await read(), { tool: 'claude', model: null, models })
  assert.deepEqual(await choose({ tool: 'claude', model: 'opus' }), { tool: 'claude', model: 'opus', models })
  assert.deepEqual(log, [], 'neither opens an engine')
  await assert.rejects(rooms.model('nope'), { statusCode: 404 })
  await assert.rejects(rooms.chooseModel('nope', { tool: 'claude', model: null }), { statusCode: 404 })
  await assert.rejects(choose({ tool: 'claude', model: 'terra' }), { statusCode: 409, data: { tool: 'claude', model: 'opus', models } })
  await assert.rejects(choose({ tool: 'codex', model: 'terra' }), { statusCode: 409 })

  await rooms.receive(id, { type: 'send', text: 'hi' })
  const { modelChoice } = log[0][1], turn = modelChoice()
  await choose({ tool: 'claude', model: 'sonnet' })
  assert.deepEqual([await turn, await modelChoice()], [{ claude: 'opus' }, { claude: 'sonnet' }])
  assert.equal(rooms.state(id), 'working')
  assert.deepEqual(events(), [{ tool: 'claude', model: 'opus' }, { tool: 'claude', model: 'sonnet' }])

  emit({ type: 'answer', text: 'done' })
  await rooms.newConversation(id)
  assert.equal((await read()).model, 'sonnet')
  await rooms.dispose()
  const again = create(context)
  t.after(() => again.dispose())
  assert.equal((await again.model(id)).model, 'sonnet')
  assert.equal(readFileSync(path.join(root, 'spec/SETTINGS.md'), 'utf8'), settings)
  assert.deepEqual(readdirSync(root).sort(), ['.claude', 'spec'])
  await again.close(id)
  assert.equal((await again.model(id)).model, null)
  assert.equal(readFileSync(path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/models.json'), 'utf8'), '{}\n')
})

test('a room that opens with another tool says so, and one that cannot open has no tool', async t => {
  const { id, root, context, rooms, engines } = setup(t, { agentCatalog: lists({ claude: ['opus'], codex: ['terra'] }) })
  await rooms.chooseModel(id, { tool: 'claude', model: 'opus' })
  mkdirSync(path.join(root, '.agents/skills/gusta'), { recursive: true })
  writeFileSync(path.join(root, '.agents/skills/gusta/SKILL.md'), '')
  const orchestrator = tool => writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: ${tool}\n- agents: codex,claude\n`)
  orchestrator('codex')
  await rooms.receive(id, { type: 'runStatus' })
  const moved = () => context.journal.since(0, [`room:${id}`]).filter(({ kind }) => kind === 'model').at(-1).data
  assert.deepEqual(moved(), { tool: 'codex', model: null })
  // The open engine keeps its tool whatever the setting says now.
  orchestrator('claude')
  assert.deepEqual(await rooms.model(id), { tool: 'codex', model: null, models: ['terra'] })
  await rooms.newConversation(id)
  assert.equal(engines.length, 1)
  assert.equal((await rooms.model(id)).model, 'opus')

  const closed = setup(t, { orchestrator: 'agy', ...(process.platform === 'win32' ? { projectAccess: async () => { throw new Error('no') } } : projectUser(t).options) })
  assert.deepEqual(await closed.rooms.model(closed.id), { tool: null, model: null, models: [] })
})
