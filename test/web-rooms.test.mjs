import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { formatRoute } from '../src/agent-policy.mjs'
import { openConversation } from '../src/conversations.mjs'
import { create as accountsView } from '../src/web-accounts-view.mjs'
import { editorChat, waitingFrame } from '../src/editor-chat.mjs'
import { ENV, underBothNames } from '../src/env-names.mjs'
import { CONTRACT, PROJECT_ENV, projectId, serverFile, SERVICES } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { toolKits } from '../src/web-kit.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import * as rightsModule from '../src/host-rights.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { projectAccess } from '../src/host-users.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'
import { leaveAsCut, waitingFile } from '../src/web-waiting.mjs'
import { refusedGit } from './helpers/project-user.mjs'
import { filterEvent } from '../src/publish-external-allow.mjs'
import { renderIntake } from '../src/toolkit-doc.mjs'
import { writeKitSecrets } from '../src/toolkit-secrets.mjs'
import { accounts, addAccount } from '../src/accounts.mjs'
import { embeddedChat } from '../src/embedded-chat.mjs'
import { limitsRuntime, projectLimits, recordLimit, recordUsage } from '../src/provider-limits.mjs'
import { CURRENT_KIT, lockKit, SERVER_VERSION } from './helpers/kit.mjs'
import { modelEvent, modelState as runningState } from './helpers/model-state.mjs'
import { runningPlan } from './helpers/running-plan.mjs'
import { openWorkspace } from '../src/work-folder.mjs'

// The tools of the fixture's lists can run. agy is on no machine here.
// `kits`: the tools the project has GUSTA for.
const toolStates = (reasons = {}, kits = ['claude']) => Object.entries({ claude: null, codex: null, agy: 'not-installed', ...reasons }).map(([tool, reason]) => ({ tool, available: !reason, reason, kit: kits.includes(tool) }))
// With the shared layout beside the one of Claude.
const ALL_KITS = ['claude', 'codex', 'agy']
const modelState = (tool, model, models, reasons, kits) => ({ ...runningState(tool, model, models), tools: toolStates(reasons, kits) })

const { create, routes } = roomsModule

// Stands for the worktrees of test/web-workspaces.test.mjs: a plain folder for a conversation, made by `openWorkspace`.
// The project has a commit, also without Git.
const plainFolders = {
  at: (root, conversation) => path.join(path.dirname(root), 'workspaces', conversation),
  findWorkspace: async (root, conversation) => existsSync(plainFolders.at(root, conversation)) ? { folder: plainFolders.at(root, conversation) } : null,
  hasStart: async () => true,
  workFolderHome: async () => null,
  async openWorkspace(root, conversation) {
    const folder = plainFolders.at(root, conversation)
    for (const name of ['.claude', '.agents', '.gusta-lock.json']) if (existsSync(path.join(root, name))) cpSync(path.join(root, name), path.join(folder, name), { recursive: true })
    return { folder, problem: null }
  },
}

// A folder goes also when a dispose throws (ARCH-34). A hook that throws skips the test's later hooks, and what those
// would have stopped writes the folder again. So the hook of a folder never throws: the file fails at its end instead.
const disposeFailures = []
after(() => {
  // A file run on its own counts no failure for this hook, so the exit code says it too.
  if (disposeFailures.length) process.exitCode = 1
  if (disposeFailures.length) throw new AggregateError(disposeFailures.map(({ error }) => error), `a dispose threw in: ${disposeFailures.map(({ name }) => name).join(' | ')}`)
})

// `onReceive(frame, emit)` plays the engine. By default a message starts a turn that stays open.
// The rooms run under this account, as in a declared development run. `projectAccess` replaces that.
function setup(t, { skills = true, kit = SERVER_VERSION, onReceive, onOpen, orchestrator = 'claude', projectAccess = async () => null, sharedSignIns, engine, accountSignIn = async () => false, agentCatalog = async () => assert.fail('no list is read without a choice') } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-rooms-')))
  const services = []
  // What still writes under `base` after the services ended: each is awaited before the folder goes.
  const writers = []
  t.after(async () => {
    for (const service of services) await Promise.resolve().then(() => service.dispose()).catch(error => disposeFailures.push({ name: t.name, error }))
    for (const ended of writers) await Promise.resolve().then(ended).catch(error => disposeFailures.push({ name: t.name, error }))
    rmSync(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'app')
  mkdirSync(path.join(root, 'spec'), { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: ${orchestrator}\n- agents: codex,claude\n- permission-mode: acceptEdits\n`)
  if (skills) {
    mkdirSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
    writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  }
  if (kit) lockKit(root, kit)
  const id = projectId(root)
  const journal = createJournal({ dir: path.join(base, 'events') })
  const log = [], received = [], engines = []
  // The store of the saved conversations is under this process's state folder.
  const before = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(base, 'state')
  t.after(() => { before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before })
  const project = { id, name: 'app', root }
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600',
    env: { KEEP: 'yes', XDG_STATE_HOME: path.join(base, 'state'), GUSTA_ORCHESTRATOR: 'x', GUSTA_VIBE_UNIT: 'x', GUSTA_ROLE: 'x' },
    services: { projects: { list: async () => [project], find: async key => [id, 'app'].includes(key) ? project : undefined } },
    deps: {
      projectAccess, sharedSignIns, agentCatalog, accountSignIn, workspaces: plainFolders, ownModel: async () => null,
      // No test depends on the shipped ranking. Without one all models count the same.
      readStrengths: async () => ({ ranking: null }),
      editorChat: engine ?? (async options => {
        log.push(['open', options])
        const engine = { emit: options.emit, disposed: false, conversation: options.conversation }
        engines.push(engine)
        await onOpen?.(options)
        options.emit({ type: 'ready', conversation: 'c1' })
        return {
          receive: async frame => {
            received.push(frame)
            if (onReceive) return onReceive(frame, options.emit, options.conversation)
            if (frame.type === 'send') options.emit({ type: 'start', text: frame.text })
          },
          // `engine.given`: what the engine holds, as the real one releases it.
          waits: id => engine.given?.entries.find(entry => entry.id === id),
          release: () => engine.given,
          carry: async given => {
            engine.carried = given ?? 'asked again'
            if (given) options.emit({ type: 'start', text: given.entries.map(({ text }) => text).join('\n\n') })
          },
          dispose: () => { engine.disposed = true },
        }
      }),
    },
  }
  // A new start of the server: the services of the earlier one have ended.
  function start() {
    const conversations = context.services.conversations = conversationsModule.create(context)
    const rooms = create(context)
    services.push(rooms, conversations)
    return rooms
  }
  const rooms = start()
  async function restart() {
    await context.services.conversations.dispose()
    return start()
  }
  // Of one conversation, or of all.
  const frames = conversation => journal.since(0, [`room:${id}`]).filter(({ kind }) => !['conversations', 'model', 'session'].includes(kind)).map(event => {
    assert.equal(event.kind, 'frame')
    assert.match(event.conversation, /^[0-9a-f-]{36}$/)
    return event
  }).filter(event => !conversation || event.conversation === conversation).map(({ data }) => data)
  const last = () => context.services.conversations.last(`room:${id}`)
  // The record of each conversation, as the routes answer it.
  const records = async () => (await context.services.conversations.list(`room:${id}`)).conversations
  const listed = () => journal.since(0, ['lobby']).filter(({ kind }) => kind === 'rooms').map(({ data }) => data)
  // Without the events that tell a change of the project's GUSTA alone.
  const states = () => listed().filter(({ state, kit }, index, all) => state !== (all[index - 1]?.state ?? 'idle') || kit?.state === all[index - 1]?.kit?.state).map(({ state }) => state)
  return { id, root, journal, context, rooms, restart, last, records, log, received, engines, frames, listed, states, writers, emit: frame => engines.at(-1).emit(frame) }
}

test('a posted frame reaches the engine and its frames reach the stream unchanged and in order', async t => {
  const { id, root, context, rooms, log, received, frames, emit } = setup(t)
  const [list, post] = routes(context, rooms)
  assert.deepEqual(await list.handler({}), [{ id, name: 'app', state: 'idle', status: '', kit: null, yammy: null, lastChat: null, result: null }])
  const image = { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' }
  const message = { type: 'send', text: 'hi', images: 1 }
  await post.handler({ params: { id }, body: image })
  assert.deepEqual(await post.handler({ params: { id }, body: message }), { state: 'working', status: '' })
  assert.deepEqual(received, [image, message])
  const answer = { type: 'answer', text: 'a\nb', error: false, approval: null, canShare: false }
  emit({ type: 'progress', text: 'one\ntwo\n' })
  emit(answer)
  assert.deepEqual(frames(), [{ type: 'ready', conversation: 'c1' }, { type: 'start', text: 'hi' }, { type: 'progress', text: 'one\ntwo\n' }, answer])
  assert.deepEqual(await rooms.list(), [{ id, name: 'app', state: 'idle', status: 'two', kit: CURRENT_KIT, yammy: null, lastChat: null, result: context.journal.since(0, [`room:${id}`]).findLast(({ data }) => data?.type === 'answer').id }])

  assert.equal(log.length, 1)
  const { targetRoot, project, provider, access, accepts, env } = log[0][1]
  assert.equal(project, root)
  assert.deepEqual(accepts, ['choices', 'several', 'passed', 'model', 'runs'])
  assert.deepEqual({ targetRoot, provider, access, env }, { targetRoot: root, provider: 'claude', access: 'acceptEdits', env: { KEEP: 'yes', XDG_STATE_HOME: context.env.XDG_STATE_HOME, ...underBothNames({ [ENV.mark]: '1', [PROJECT_ENV.token]: env[PROJECT_ENV.token], [PROJECT_ENV.project]: id, [PROJECT_ENV.control]: 'http://127.0.0.1:4600', [PROJECT_ENV.conversation]: log[0][1].conversation }) } })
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

test('each end of a turn or a run is told to the update of the project\'s GUSTA once, after its state is set', async t => {
  const { id, rooms, emit, context } = setup(t), ends = []
  context.services.kit = { workEnded: project => ends.push([project, rooms.state(id)]) }
  await rooms.receive(id, { type: 'runStatus' })
  const ended = { type: 'run', state: 'ended', summary: { saved: [], held: [] } }
  const steps = [
    [{ type: 'start' }, []],
    [{ type: 'answer', approval: null }, ['idle']],
    [{ type: 'run', state: 'working', status: { step: '#2', saved: 1, held: 0 } }, []],
    [ended, ['idle']],
    // The engine tells the same end again, and the owner closes it.
    [ended, []],
    [{ type: 'run', state: 'dismissed' }, []],
    [{ type: 'progress', text: 'x' }, []],
    [{ type: 'start' }, []],
    [{ type: 'fatal', text: 'gone' }, ['stopped']],
  ]
  for (const [frame, states] of steps) {
    emit(frame)
    assert.deepEqual(ends, [], 'not before the state is set')
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(ends.splice(0), states.map(state => [id, state]), JSON.stringify(frame))
  }
})

test('a turn that starts empties the status of the turn before it, but keeps that of a run that works', async t => {
  const { id, rooms, emit } = setup(t)
  await rooms.receive(id, { type: 'runStatus' })
  const status = async () => (await rooms.list())[0].status
  emit({ type: 'start' })
  emit({ type: 'progress', text: 'reading' })
  emit({ type: 'answer', approval: null })
  assert.equal(await status(), 'reading')
  emit({ type: 'start' })
  assert.equal(await status(), '')
  emit({ type: 'answer', approval: null })
  emit({ type: 'run', state: 'working', status: { step: '#2', saved: 1, held: 0 } })
  emit({ type: 'start' })
  assert.equal(await status(), '#2 · saved 1 · held 0')
  emit({ type: 'answer', approval: null })
  emit({ type: 'run', state: 'ended', summary: { saved: [{}, {}], held: [] } })
  assert.equal(await status(), 'saved 2 · held 0')
  emit({ type: 'start' })
  assert.equal(await status(), '')
})

test('a hand-over is refused while its conversation works or needs an answer, and one that stopped opens again', async t => {
  const { id, rooms, received, engines, emit } = setup(t)
  assert.deepEqual(await rooms.send(id, 'first'), { ok: true, state: 'working', status: '' })
  emit({ type: 'progress', text: 'reading' })
  const refused = async (state, status) => assert.deepEqual(await rooms.send(id, 'second'), { ok: false, state, status })
  await refused('working', 'reading')
  emit({ type: 'answer', approval: { id: 'a' } })
  await refused('question', 'reading')
  emit({ type: 'run', state: 'working', status: null })
  await refused('locked', '')
  assert.equal(received.length, 1)
  emit({ type: 'fatal', text: 'x' })
  assert.deepEqual(await rooms.send(id, 'second'), { ok: true, state: 'working', status: '' })
  assert.deepEqual([received.length, engines[1].conversation], [2, engines[0].conversation])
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
  assert.deepEqual(await rooms.list(), [{ id, name: 'app', state: 'question', status: '', kit: null, yammy: null, lastChat: null, result: null }])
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
  const { id, rooms, context, restart, log, last } = setup(t)
  const state = path.join(context.env.XDG_STATE_HOME, 'gusta/hyper')
  await rooms.receive(id, { type: 'send', text: 'hi' })
  const conversation = last()
  await rooms.dispose()
  await (await restart()).receive(id, { type: 'runStatus' })
  assert.deepEqual(log.map(([, { conversation, keepId, whole }]) => [conversation, keepId, whole]), [[conversation, true, true], [conversation, true, true]])
  assert.ok(!readdirSync(state).includes('rooms.json'))
})

test('the first start on the file of an earlier version goes on in the conversation the room had and leaves the file', async t => {
  const { id, rooms, context, restart, log } = setup(t)
  const file = path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/rooms.json'), conversation = '11111111-1111-4111-8111-111111111111'
  const text = JSON.stringify({ [id]: conversation })
  await rooms.dispose()
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
  const again = await restart()
  assert.equal((await again.send(id, 'hi')).ok, true)
  await again.newConversation(id)
  assert.deepEqual([log[0][1].conversation, readFileSync(file, 'utf8')], [conversation, text])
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
  const { id, context, log } = setup(t)
  let release
  context.deps.projectAccess = () => new Promise(resolve => { release = () => resolve(null) })
  const service = create(context)
  t.after(() => service.dispose())
  const pending = service.receive(id, { type: 'models' })
  while (!release) await new Promise(resolve => setImmediate(resolve))
  await service.close(id)
  release()
  await assert.rejects(pending, { statusCode: 409 })
  assert.deepEqual([log, readdirSync(path.join(context.root, 'state/gusta/hyper')).includes('project-tokens.json')], [[], false])
})

test('behind the real server the token is in the session alone', { timeout: 10000 }, async t => {
  const { id, context, log } = setup(t)
  const env = { XDG_STATE_HOME: context.env.XDG_STATE_HOME }, logs = []
  const modules = {
    [SERVICES.projects]: { create: () => ({ ...context.services.projects, find: async () => (await context.services.projects.list())[0] }) },
    [SERVICES.conversations]: conversationsModule, [SERVICES.rooms]: roomsModule, [SERVICES.notices]: noticesModule, [SERVICES.rights]: rightsModule,
  }
  const server = await createWebServer({
    env, root: context.root, settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' },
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

test('after a start every conversation with a stored run is watched again, unless the rooms are closed meanwhile', async t => {
  const { id, root, context, rooms, restart, log } = setup(t)
  const { conversations } = context.services, chat = await openConversation(root)
  // One was closed, one is still a tab, and one has no run.
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333']
  for (const conversation of ids) await (await openConversation(root, conversation, { keepId: true })).appendEnded({ request: 'hi', ended: 'failed' })
  for (const conversation of ids) await conversations.setOpen(`room:${id}`, conversation, true)
  await conversations.setOpen(`room:${id}`, ids[0], false)
  // The lookup of the running work (WEB-71): a closed conversation has its title too, and an ID that is gone has none.
  assert.deepEqual([...await rooms.titles(id, [ids[0], 'gone'])], [[ids[0], 'hi']])
  await rooms.dispose()
  await (await restart()).resume()
  assert.equal(log.length, 0)
  for (const [n, conversation] of ids.slice(0, 2).entries()) await chat.runs(conversation, { tag: `run0${n}`, works: [] })
  const closing = await restart(), resumed = closing.resume()
  closing.dispose()
  await resumed
  assert.equal(log.length, 0)
  await (await restart()).resume()
  assert.deepEqual(log.map(([step, { conversation }]) => [step, conversation]).sort(), ids.slice(0, 2).map(conversation => ['open', conversation]))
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

const MISSING = /^GUSTA is not installed in this project\. Install it first, then send the message again\.$/

test('a room whose project has no GUSTA or an older one starts nothing new and is read as always', async t => {
  for (const [kit, state, reason] of [[null, 'missing', MISSING], ['0.0.1', 'older', new RegExp(`^This project's GUSTA 0\\.0\\.1 is older than the server's ${SERVER_VERSION}\\. Update it first`)]]) {
    const { id, root, rooms, received, engines, listed, last } = setup(t, { skills: Boolean(kit), kit })
    const refused = { statusCode: 409, message: reason, data: { state: 'idle', status: '' } }
    await rooms.receive(id, { type: 'runStatus' })
    await rooms.receive(id, { type: 'language', language: 'ko' })
    for (const type of ['models', 'setup', 'saveSetup']) await assert.rejects(rooms.receive(id, { type }), refused)
    const { id: fresh } = await rooms.newConversation(id)
    for (const frame of [{ type: 'send', text: 'hi' }, { type: 'send', text: '/gusta-yammy 2h' }, { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' }]) {
      for (const conversation of [undefined, fresh]) await assert.rejects(rooms.receive(id, { ...frame, conversation }), refused)
      await assert.rejects(rooms.receive(id, frame, { external: true }), refused)
    }
    await assert.rejects(rooms.send(id, 'from the lobby'), refused)
    assert.deepEqual([received, engines.length, last()], [[], 0, fresh], 'no engine opens')
    assert.ok(!existsSync(path.join(root, '.gusta-lock.json')) || kit, 'nothing is installed')
    const now = { state, installed: kit, server: SERVER_VERSION }
    assert.deepEqual([await rooms.list(), listed()], [[{ id, name: 'app', state: 'idle', status: '', kit: now, yammy: null, lastChat: null, result: null }], [{ id, name: 'app', state: 'idle', status: '', kit: now, yammy: null }]])
    // Installed or updated from elsewhere: the next message is taken, and every client hears of it once.
    mkdirSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
    writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
    lockKit(root)
    assert.equal((await rooms.receive(id, { type: 'send', text: 'hi' })).state, 'working')
    assert.deepEqual(listed().slice(1).map(({ kit, state }) => [kit.state, state]), [['current', 'idle'], ['current', 'working']])
  }
})

test('a held room refuses with the reason also while its conversation shows an older status', async t => {
  const { id, root, context, rooms, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  emit({ type: 'answer', text: 'it failed', error: true })
  lockKit(root, '0.0.1')
  await rooms.kit(id)
  const [, post] = routes(context, rooms)
  await assert.rejects(post.handler({ params: { id }, body: { type: 'send', text: 'two' } }), { statusCode: 409, message: /is older than the server's/, data: { state: 'idle', status: 'it failed' } })
})

test('a held room takes no approval that starts work, and still stops and cancels', async t => {
  const { id, root, rooms, received, emit } = setup(t)
  const propose = action => emit({ type: 'answer', text: 'plan', approval: { id: 'p1', action } })
  const decide = approve => rooms.receive(id, { type: 'decision', id: 'p1', approve })
  await rooms.receive(id, { type: 'send', text: 'one' })
  propose('start')
  lockKit(root, '0.0.1')
  await rooms.kit(id)
  await assert.rejects(decide(true), { statusCode: 409, message: /is older than the server's/, data: { state: 'question', status: '' } })
  await assert.rejects(rooms.receive(id, { type: 'decision', id: 'p1', approve: true }, { external: true }), { statusCode: 409 })
  await decide(false)
  propose('stop')
  await decide(true)
  assert.deepEqual(received.slice(1).map(({ approve }) => approve), [false, true])
  propose('start')
  lockKit(root)
  await decide(true)
  assert.equal(received.length, 4)
})

test('a held room opens an engine for a stored run alone, to watch and stop it', async t => {
  const { id, rooms, context, received, engines, last } = setup(t, { kit: '0.0.1' })
  const { id: other } = await rooms.newConversation(id)
  let running = null
  context.deps.openConversation = async () => ({ runs: async conversation => conversation === running ? { tag: 'x', works: [] } : null })
  for (const type of ['runStatus', 'stopRun', 'dismissRun', 'interrupt']) assert.deepEqual(await rooms.receive(id, { type }), { state: 'idle', status: '' })
  assert.equal(engines.length, 0)
  running = other
  await rooms.receive(id, { type: 'interrupt' })
  assert.equal(engines.length, 0)
  for (const type of ['runStatus', 'stopRun']) await rooms.receive(id, { type })
  assert.deepEqual([received.map(({ type }) => type), engines.map(({ conversation }) => conversation)], [['runStatus', 'stopRun'], [last()]])
})

test('an engine that opened without GUSTA opens again for the first message after the install', async t => {
  const { id, root, rooms, engines } = setup(t, { skills: false, kit: null })
  // The lock could not be read then, so the room was not held.
  writeFileSync(path.join(root, '.gusta-lock.json'), '<<<<<<<')
  await rooms.receive(id, { type: 'models' })
  rmSync(path.join(root, '.gusta-lock.json'))
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'hi' }), { message: MISSING })
  mkdirSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root)
  await rooms.receive(id, { type: 'send', text: 'hi' })
  assert.deepEqual(engines.map(({ disposed }) => disposed), [true, false])
})

test('a turn and a run that work go on while the room becomes held', async t => {
  const { id, root, rooms, received, engines, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  lockKit(root, '0.0.1')
  assert.equal((await rooms.kit(id)).state, 'older')
  assert.deepEqual([rooms.state(id), engines[0].disposed], ['working', false])
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'two' }), { statusCode: 409, data: { state: 'working', status: '' } })
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'run', state: 'working', status: { step: '#1', saved: 0, held: 0 } })
  assert.equal((await rooms.receive(id, { type: 'stopRun' })).state, 'locked')
  emit({ type: 'run', state: 'ended', summary: { saved: [], held: [] } })
  assert.deepEqual([received.map(({ type }) => type), engines[0].disposed, rooms.state(id)], [['send', 'stopRun'], false, 'idle'])
})

// An engine whose turn is open until `answer` keeps a message waiting, and asks the room before it starts a turn with it.
function waitingRoom(t) {
  const room = setup(t, { onReceive: (frame, emit) => {
    if (frame.type === 'withdraw') emit({ type: 'waiting', id: frame.id, withdrawn: true })
    if (frame.type === 'send') emit(room.rooms.state(room.id) === 'working' ? { type: 'waiting', id: frame.text, text: frame.text } : { type: 'start', text: frame.text })
  } })
  execFileSync('git', ['init', '-q', room.root])
  return { ...room, say: text => room.rooms.receive(room.id, { type: 'send', text }),
    asks: () => room.log.at(-1)[1].mayDeliver() }
}

test('a message that waits while the room becomes held starts no turn and stays in the conversation with the reason', async t => {
  for (const known of [true, false]) {
    const { id, root, rooms, received, frames, last, engines, emit, say, asks } = waitingRoom(t)
    await say('one')
    await say('later')
    await say('and this')
    lockKit(root, '0.0.1')
    if (known) await rooms.kit(id)
    emit({ type: 'answer', text: 'done' })
    assert.equal(await asks(), false)
    assert.deepEqual(received.map(({ type, id }) => [type, id]), [['send', undefined], ['send', undefined], ['send', undefined], ['withdraw', 'later'], ['withdraw', 'and this']])
    const [start, answer] = frames().slice(-2)
    assert.deepEqual([start.type, start.text, answer.type, answer.error], ['start', 'later\n\nand this', 'answer', true])
    assert.match(answer.text, /GUSTA 0\.0\.1 is older than the server's/)
    assert.equal((await (await openConversation(root, last(), { keepId: true })).read(last())).turns.at(-1).request, 'later\n\nand this')
    assert.deepEqual([rooms.state(id), engines.length, engines[0].disposed], ['idle', 1, false])
  }
})

const PHOTO = { id: 'p', text: 'look\n[Image 1]' }
const photoWaits = emit => emit({ type: 'waiting', ...PHOTO, images: 1 })

test('a waiting message with photos starts no turn in a held room, and keeps waiting with them and the reason', async t => {
  const { id, root, rooms, received, frames, emit, say, asks } = waitingRoom(t)
  await say('one')
  await say('later')
  photoWaits(emit)
  lockKit(root, '0.0.1')
  emit({ type: 'answer', text: 'done' })
  assert.equal(await asks(), false)
  assert.deepEqual(received.map(({ type }) => type), ['send', 'send'], 'nothing is withdrawn')
  const notice = frames().at(-1)
  assert.equal(notice.type, 'notice')
  assert.match(notice.text, /GUSTA 0\.0\.1 is older than the server's.*\n\n.*stays here with its photos/s)
  await assert.rejects(say('two'), { statusCode: 409, message: /is older/ })
  // Updated: the next message reaches the engine that still has them, and it is asked again.
  lockKit(root)
  await rooms.receive(id, { type: 'runStatus' })
  assert.equal(await asks(), true)
})

test('a message whose photos came during a turn that has ended is checked as new work', async t => {
  for (const kit of ['0.0.1', SERVER_VERSION]) {
    const { id, root, rooms, received, emit } = setup(t)
    await rooms.receive(id, { type: 'send', text: 'one' })
    await rooms.receive(id, { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' })
    lockKit(root, kit)
    emit({ type: 'answer', text: 'done' })
    const sent = rooms.receive(id, { type: 'send', text: 'look', images: 1 })
    if (kit === SERVER_VERSION) assert.equal((await sent).state, 'working')
    else await assert.rejects(sent, { statusCode: 409, message: /is older than the server's/ })
    assert.deepEqual(received.map(({ type }) => type), kit === SERVER_VERSION ? ['send', 'attach', 'send'] : ['send', 'attach'])
  }
})

test('a message that waits in a room that is not held goes on in its engine', async t => {
  const { received, frames, emit, say, asks } = waitingRoom(t)
  await say('one')
  await say('later')
  emit({ type: 'answer', text: 'done' })
  assert.equal(await asks(), true)
  assert.deepEqual([received.map(({ type }) => type), frames().at(-1).type], [['send', 'send'], 'answer'])
})

test('a project folder that a turn moved to an older GUSTA takes no next message, although nobody read its state', async t => {
  const { id, root, rooms, received, listed, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  lockKit(root, '0.0.1')
  await rooms.receive(id, { type: 'send', text: 'into the turn' })
  emit({ type: 'answer', text: 'done' })
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'two' }), { statusCode: 409, message: /GUSTA 0\.0\.1 is older/ })
  assert.deepEqual([received.length, listed().at(-1).kit.state], [2, 'older'])
})

// Runs `act` once for the next message: right after its check of the project, or right before the engine gets it.
function during(context, place, act) {
  const { conversations } = context.services, { coming } = conversations
  let marks = 0
  conversations.coming = (...args) => {
    conversations.coming = coming
    coming(...args)
    if (place === 'after the check') act()
  }
  context.services.rights = { remark: () => { if (++marks === 2 && place === 'before the delivery') act() } }
}

const IMAGE = { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' }

for (const place of ['after the check', 'before the delivery']) {
  test(`a message sent into a turn that ends ${place} is checked as new work`, async t => {
    for (const frame of [{ type: 'send', text: 'two' }, IMAGE]) {
      const { id, root, context, rooms, received, engines, frames, listed, emit } = setup(t)
      const ended = { type: 'answer', text: 'done' }
      await rooms.receive(id, { type: 'send', text: 'one' })
      lockKit(root, '0.0.1')
      during(context, place, () => emit(ended))
      await assert.rejects(rooms.receive(id, frame), { statusCode: 409, message: /GUSTA 0\.0\.1 is older than the server's/, data: { state: 'idle', status: '' } })
      assert.deepEqual([received.length, frames().at(-1), rooms.state(id), listed().at(-1).kit.state], [1, ended, 'idle', 'older'])

      // With nothing older the message is delivered, once and in the same engine.
      lockKit(root)
      await rooms.receive(id, { type: 'send', text: 'one again' })
      during(context, place, () => emit(ended))
      await rooms.receive(id, frame)
      assert.deepEqual([received.slice(2), engines.length], [[frame], 1])
    }
  })

  test(`a message sent into a turn takes the one that works when the first ends ${place}, without a new check`, async t => {
    const { id, root, context, rooms, received, listed, emit } = setup(t)
    await rooms.receive(id, { type: 'send', text: 'one' })
    lockKit(root, '0.0.1')
    during(context, place, () => {
      emit({ type: 'answer', text: 'done' })
      emit({ type: 'start', text: 'what waited' })
    })
    assert.equal((await rooms.receive(id, { type: 'send', text: 'two' })).state, 'working')
    assert.deepEqual([received.length, listed().at(-1).kit.state], [2, 'current'])
  })
}

test('an approval sent into a turn that ends before its delivery is checked as new work, and one that stops a run is not', async t => {
  const { id, root, context, rooms, received, emit } = setup(t)
  const decide = action => {
    during(context, 'before the delivery', () => emit({ type: 'answer', text: 'plan', approval: { id: 'p1', action } }))
    return rooms.receive(id, { type: 'decision', id: 'p1', approve: true })
  }
  await rooms.receive(id, { type: 'send', text: 'one' })
  lockKit(root, '0.0.1')
  const refused = { statusCode: 409, message: /is older than the server's/ }
  await assert.rejects(decide('start'), refused)
  lockKit(root)
  await rooms.kit(id)
  emit({ type: 'start', text: '/share' })
  lockKit(root, '0.0.1')
  await decide('stop')
  assert.deepEqual(received.map(({ type }) => type), ['send', 'decision'])
})

test('a hand-over is checked again when a turn began and ended while it was on its way', async t => {
  for (const kit of ['0.0.1', SERVER_VERSION]) {
    const { id, root, context, rooms, received, emit } = setup(t)
    await rooms.receive(id, { type: 'runStatus' })
    during(context, 'before the delivery', () => {
      emit({ type: 'start', text: 'of another device' })
      lockKit(root, kit)
      emit({ type: 'answer', text: 'done' })
    })
    if (kit === SERVER_VERSION) assert.equal((await rooms.send(id, 'from the lobby')).ok, true)
    else await assert.rejects(rooms.send(id, 'from the lobby'), { statusCode: 409, message: /is older than the server's/ })
    assert.deepEqual(received.map(({ type }) => type), kit === SERVER_VERSION ? ['runStatus', 'send'] : ['runStatus'])
  }
})

test('a message whose project is removed before its delivery is refused, and the project does not come back', async t => {
  const { id, context, rooms, received, listed } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  const before = listed().length
  let closed
  during(context, 'before the delivery', () => {
    context.services.rights.forget = async () => {}
    closed = rooms.close(id)
  })
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'two' }), { statusCode: 409, message: 'The room was closed.' })
  await closed
  assert.deepEqual([received.length, listed().length], [1, before])
})

test('a new message does not count on a read of the project that began while the turn before it worked', { timeout: 10000 }, async t => {
  const { id, root, context, rooms, received, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  const { projectAccess } = context.deps, read = Promise.withResolvers(), begun = Promise.withResolvers()
  context.deps.projectAccess = async () => ({ invoke: () => { begun.resolve(); return read.promise } })
  const opening = rooms.kit(id)
  await begun.promise
  context.deps.projectAccess = projectAccess
  lockKit(root, '0.0.1')
  emit({ type: 'answer', text: 'done' })
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'two' }), { statusCode: 409, message: /is older than the server's/ })
  read.resolve(SERVER_VERSION)
  assert.equal((await opening).state, 'older')
  assert.equal(received.length, 1)
})

test('a message whose turn moved the project to an older GUSTA without the skill of the tool is refused with the state of the project', async t => {
  const refused = { statusCode: 409, message: /GUSTA 0\.0\.1 is older than the server's/, data: { state: 'idle', status: '' } }
  for (const frame of [{ type: 'send', text: 'two' }, IMAGE, 'hand-over']) {
    const { id, root, context, rooms, received, listed, emit } = setup(t)
    const older = () => {
      lockKit(root, '0.0.1')
      rmSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
      emit({ type: 'answer', text: 'done' })
    }
    if (frame === 'hand-over') {
      // The turn of another device begins and ends after the check of the hand-over.
      await rooms.receive(id, { type: 'runStatus' })
      during(context, 'after the check', () => { emit({ type: 'start', text: 'of another device' }); older() })
      await assert.rejects(rooms.send(id, 'from the lobby'), refused)
    } else {
      await rooms.receive(id, { type: 'send', text: 'one' })
      during(context, 'after the check', older)
      await assert.rejects(rooms.receive(id, frame), refused)
    }
    assert.deepEqual([received.length, listed().at(-1).kit.state], [1, 'older'])
  }
})

test('a message whose turn removed only the skill of the tool is refused with that reason', async t => {
  const { id, root, context, rooms, received, listed, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  during(context, 'after the check', () => {
    rmSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
    emit({ type: 'answer', text: 'done' })
  })
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'two' }), { statusCode: 409, message: /^GUSTA is not installed for claude in this project\./ })
  assert.deepEqual([received.length, listed().at(-1).kit.state], [1, 'current'])
})

test('a message into a turn that works does not wait for a read of the project, and is checked anew when the turn ends', { timeout: 10000 }, async t => {
  const { id, root, context, rooms, received, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  const { projectAccess } = context.deps, read = Promise.withResolvers(), begun = Promise.withResolvers()
  context.deps.projectAccess = async () => ({ invoke: () => { begun.resolve(); return read.promise } })
  // Another device opens the room.
  const opening = rooms.kit(id)
  await begun.promise
  context.deps.projectAccess = projectAccess
  assert.equal((await rooms.receive(id, { type: 'send', text: 'two' })).state, 'working')
  assert.equal(received.length, 2)
  lockKit(root, '0.0.1')
  during(context, 'before the delivery', () => emit({ type: 'answer', text: 'done' }))
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'three' }), { statusCode: 409, message: /is older than the server's/ })
  assert.equal(received.length, 2)
  read.resolve(SERVER_VERSION)
  assert.equal((await opening).state, 'older')
})

test('a newer project is not held, and one whose lock cannot be read is not either', async t => {
  const newer = setup(t, { kit: '999.0.0' })
  assert.equal((await newer.rooms.receive(newer.id, { type: 'send', text: 'hi' })).state, 'working')
  assert.equal((await newer.rooms.list())[0].kit.state, 'newer')
  const damaged = setup(t)
  writeFileSync(path.join(damaged.root, '.gusta-lock.json'), '<<<<<<<')
  assert.equal((await damaged.rooms.receive(damaged.id, { type: 'send', text: 'hi' })).state, 'working')
  assert.equal((await damaged.rooms.list())[0].kit, null)
})

test('a start reads the GUSTA of every project, and one that was added later is read with the list', async t => {
  const { id, root, context, rooms, restart, engines, listed } = setup(t, { kit: '0.0.1' })
  const settled = async state => { for (let n = 0; listed().at(-1)?.kit?.state !== state; n++) { assert.ok(n < 200, JSON.stringify(listed())); await new Promise(resolve => setTimeout(resolve, 5)) } }
  await rooms.resume()
  await settled('older')
  await rooms.dispose()
  lockKit(root)
  const again = await restart()
  await again.resume()
  await settled('current')
  const added = path.join(context.root, 'late')
  mkdirSync(added)
  const list = context.services.projects.list
  context.services.projects.list = async () => [...await list(), { id: projectId(added), name: 'late', root: added }]
  assert.deepEqual((await again.list()).map(({ name, kit }) => [name, kit?.state]), [['app', 'current'], ['late', undefined]])
  await settled('missing')
  assert.deepEqual([listed().at(-1).id, engines.length], [projectId(added), 0])
  // Every client asks for the rights requests of a room it opens, an external one too. That reads the state again.
  context.services.rooms = again
  const { handler } = rightsModule.routes(context, { list: () => ({ requests: [] }), commanded: () => [] }).find(({ method, path }) => method === 'GET' && path === '/api/rooms/:id/rights')
  await again.receive(id, { type: 'send', text: 'hi' })
  lockKit(root, '0.0.2')
  assert.deepEqual(await handler({ params: { id } }), { requests: [], commanded: [], holding: [] })
  await settled('older')
  // Once that read has told every client, a message into the turn that works is refused too.
  await assert.rejects(again.receive(id, { type: 'send', text: 'two' }), { statusCode: 409, message: /GUSTA 0\.0\.2 is older/ })
})

test('a message for a tool the project has no GUSTA for is refused, and an external session reads no tool of it', async t => {
  const { id, root, rooms, frames, received, listed, records } = setup(t, { orchestrator: 'off' })
  const send = external => rooms.receive(id, { type: 'send', text: 'hi' }, { external })
  const data = { state: 'idle', status: '' }, lacks = { ...data, reason: 'tool-kit', tool: 'codex' }
  assert.ok(CONTRACT.messageRefusals.includes(lacks.reason))
  const kitOf = async () => Object.fromEntries((await rooms.model(id)).tools.map(({ tool, kit }) => [tool, kit]))
  const usable = async () => (await rooms.model(id)).tools.map(({ available, reason }) => [available, reason])
  const before = await usable()
  assert.deepEqual(await kitOf(), { claude: true, codex: false, agy: false })
  await assert.rejects(send(false), error => {
    assert.deepEqual([error.statusCode, error.data], [409, lacks])
    assert.match(error.message, /^GUSTA is not installed for codex in this project\. Install GUSTA for codex, or choose another tool/)
    assert.doesNotMatch(error.message, /land branch|gusta install/)
    return true
  })
  await assert.rejects(send(true), { statusCode: 409, data, message: /^GUSTA is not ready in the folder of this conversation\. / })
  // The same with an engine that opened to show something.
  await rooms.receive(id, { type: 'models' })
  await assert.rejects(send(false), { statusCode: 409, data: lacks, message: /for codex/ })
  await assert.rejects(send(true), { statusCode: 409, data, message: /^GUSTA is not ready/ })
  assert.deepEqual([received.map(({ type }) => type), listed().at(-1).kit.state, (await records())[0].state], [['models'], 'current', 'idle'])
  assert.deepEqual(frames().map(({ type }) => type), ['ready'], 'nothing is written into the conversation')
  mkdirSync(path.join(root, '.agents/skills/gusta'), { recursive: true })
  writeFileSync(path.join(root, '.agents/skills/gusta/SKILL.md'), '')
  assert.deepEqual([(await kitOf()).codex, await usable()], [true, before], 'whether a tool can be chosen does not depend on it')
  assert.equal((await send(false)).state, 'working')
})

test('a failed start or a failing engine stops the room and the next frame opens it again', async t => {
  let fail = true
  const { id, rooms, engines, log, frames, last } = setup(t, {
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
  assert.equal(log.at(-1)[1].conversation, last())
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

test('a closed room says when the turns of its disposed engines have ended', async t => {
  let end
  const turn = new Promise(resolve => { end = resolve })
  const { id, rooms, engines } = setup(t, { onReceive: (frame, emit) => {
    emit({ type: 'start', text: frame.text })
    return turn
  } })
  await rooms.receive(id, { type: 'send', text: 'work' })
  await rooms.close(id)
  let ended = false
  const over = rooms.ended(id).then(() => { ended = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([engines[0].disposed, ended], [true, false])
  end()
  await over
  assert.equal(ended, true)
})

// The project user of a server with the two users. No command runs.
// `own`: the tools it is signed in to by itself, where the sign-in cannot be shared.
function projectUser(t, answers = {}, own = []) {
  const shared = mkdtempSync(path.join(os.tmpdir(), 'gusta-shared-'))
  t.after(() => rmSync(shared, { recursive: true, force: true }))
  for (const name of ['work', 'profiles/claude-default', 'profiles/codex-default']) mkdirSync(path.join(shared, name), { recursive: true })
  const invoked = [], probes = []
  const users = {
    project: { uid: process.getuid?.(), home: '/home/gusta-work' }, path: async () => '/usr/bin', copy: '/opt/gusta-hyper',
    admin: async () => ({ code: 0 }),
    as: async argv => {
      if (!argv.join(' ').endsWith('login --status')) return { code: 0 }
      probes.push(argv)
      return { code: argv.some(word => own.includes(word)) ? 0 : 1 }
    },
    invoke: async (module, name, ...args) => {
      if (module === './web-workspaces.mjs') return plainFolders[name](...args)
      if (name === 'toolKits') return toolKits(...args)
      if (name === 'projectLimits') return JSON.parse(JSON.stringify(await (answers.projectLimits ?? projectLimits)(...args)))
      invoked.push([module, name, ...args])
      return name === 'installedVersion' ? SERVER_VERSION : answers[name]
    },
  }
  return { invoked, probes, own, options: { projectAccess: async () => users, sharedSignIns: { base: shared } } }
}

test('with the two users a room starts its coordinator as the project user and works in the project through it', { skip: process.platform === 'win32' }, async t => {
  const { invoked, options } = projectUser(t, { runState: { working: false } })
  const { id, root, rooms, log } = setup(t, options)
  assert.equal((await rooms.kit(id)).state, 'current')
  await rooms.receive(id, { type: 'models' })
  assert.deepEqual(invoked, [['./web-kit.mjs', 'installedVersion', root]])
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

test('a project room opens a tool with a sign-in of its own only when the project user is signed in', { skip: process.platform === 'win32' }, async t => {
  const agy = setup(t, { orchestrator: 'agy', ...projectUser(t).options })
  writeFileSync(path.join(agy.root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: agy\n- agents: agy\n')
  await assert.rejects(agy.rooms.receive(agy.id, { type: 'models' }), /agy.*(not signed in for rooms.*accounts view|작업방용으로 로그인.*계정 화면)/)
  assert.deepEqual(agy.log, [])
  const unset = setup(t, { orchestrator: 'off', ...projectUser(t).options })
  writeFileSync(path.join(unset.root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- agents: agy,claude\n')
  await unset.rooms.receive(unset.id, { type: 'models' })
  assert.equal(unset.log[0][1].provider, 'claude')
  const both = setup(t, { orchestrator: 'off', ...projectUser(t, {}, ['agy']).options })
  writeFileSync(path.join(both.root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- agents: agy,claude\n')
  await both.rooms.receive(both.id, { type: 'models' })
  assert.equal(both.log[0][1].provider, 'agy')
})

test('automatic takes the first tool of the policy with an allowed account that is signed in', { skip: process.platform === 'win32' }, async t => {
  async function opened(agents, states, options = {}) {
    const room = setup(t, { orchestrator: 'off', accountSignIn: async tool => states[tool], ...options })
    writeFileSync(path.join(room.root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- agents: ${agents}\n`)
    mkdirSync(path.join(room.root, '.agents/skills/gusta'), { recursive: true })
    writeFileSync(path.join(room.root, '.agents/skills/gusta/SKILL.md'), '')
    await room.rooms.receive(room.id, { type: 'models' })
    return room.log[0][1].provider
  }
  const project = (...own) => projectUser(t, {}, own).options
  assert.equal(await opened('claude,agy', { claude: false }, project('agy')), 'agy')
  assert.equal(await opened('claude,agy', { claude: true }, project('agy')), 'claude')
  assert.equal(await opened('claude,agy', { claude: null }, project('agy')), 'agy', 'a tool that does not say comes after one that is signed in')
  assert.equal(await opened('claude,codex', { claude: false, codex: true }, project()), 'codex')
  assert.equal(await opened('claude,codex', { claude: false, codex: true }), 'codex', 'the same without the two users')
  assert.equal(await opened('claude,codex', { claude: false, codex: null }), 'codex')
  assert.equal(await opened('claude,codex', { claude: false, codex: false }), 'claude')
})

test('without the two users a room starts under the caller elsewhere and in a declared development run only', async t => {
  const call = async () => ({ code: 2, stdout: '', stderr: '' }) // This machine knows neither account.
  const started = async (platform, dev) => {
    const { id, rooms, log } = setup(t, { projectAccess: ({ env }) => projectAccess({ env: { ...env, ...dev }, platform, uid: 1000, call }) })
    await rooms.receive(id, { type: 'models' }).catch(error => assert.match(error.message, /No project session starts.*Run gusta vps/))
    return log.filter(([what, options]) => what === 'open' && !options.launcher).length
  }
  const dev = { GUSTA_HOST_DEV: '1' }
  assert.deepEqual([await started('darwin'), await started('linux', dev), await started('linux')], [1, 1, 0])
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
const settled = () => new Promise(resolve => setTimeout(resolve, 30))

test('while a conversation works another one starts and answers, and each frame reaches only its own', async t => {
  const { id, context, rooms, received, engines, frames, states, last, records } = setup(t, { onReceive: (frame, emit) => {
    if (frame.type === 'send') emit(frame.text === 'also' ? { type: 'waiting', id: 'w1', text: 'also' } : { type: 'start', text: frame.text, speaker: 'claude' })
    if (frame.type === 'interrupt') emit({ type: 'answer', text: 'stopped', error: true })
  } })
  await assert.rejects(startOver(context, rooms, 'nope'), { statusCode: 404 })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last()
  engines[0].emit({ type: 'progress', text: 'reading' })
  const record = await startOver(context, rooms, id), b = record.id
  assert.deepEqual([record.title, record.state, record.open, last()], ['', 'idle', true, b])
  assert.deepEqual([engines.length, engines[0].disposed, rooms.state(id)], [1, false, 'working'])
  assert.deepEqual(frames(b), [{ type: 'ready', conversation: b }, { type: 'history', messages: [] }])
  // While it is empty, the button leads to it again.
  assert.equal((await startOver(context, rooms, id)).id, b)

  assert.deepEqual(await rooms.receive(id, { type: 'send', text: 'two', conversation: b }), { state: 'working', status: '' })
  assert.deepEqual(engines.map(({ conversation }) => conversation), [a, b])
  assert.deepEqual(await rooms.receive(id, { type: 'send', text: 'also', conversation: a }), { state: 'working', status: 'reading' })
  engines[0].emit({ type: 'run', state: 'working', status: { step: '#2', saved: 1, held: 0 } })
  engines[1].emit({ type: 'questions', questions: { count: 1 } })
  assert.deepEqual(frames(a).map(({ type }) => type), ['ready', 'start', 'progress', 'waiting', 'run'])
  assert.deepEqual(frames(b).map(({ type }) => type), ['ready', 'history', 'ready', 'history', 'ready', 'start', 'questions'])
  // Stop ends the turn of its own conversation. The engine never sees the id.
  await rooms.receive(id, { type: 'interrupt', conversation: b })
  assert.deepEqual(received.at(-1), { type: 'interrupt' })
  assert.equal(frames(b).at(-1).stopped, true)
  assert.equal(frames(a).at(-1).type, 'run')
  engines[0].emit({ type: 'answer', text: 'failed', error: true })
  assert.equal(frames(a).at(-1).stopped, undefined)
  await settled()
  const now = Object.fromEntries((await records()).map(({ id, title, state }) => [id, [title, state]]))
  assert.deepEqual(now, { [a]: ['one', 'locked'], [b]: ['two', 'question'] })
  assert.deepEqual(states(), ['working', 'locked', 'question'])
})

test('the room shows the most urgent state of all its conversations, closed ones included, and says so only when it changes', async t => {
  const { id, context, rooms, engines, states, last } = setup(t)
  const { conversations } = context.services, ids = []
  for (const text of ['one', 'two', 'three']) {
    if (ids.length) await startOver(context, rooms, id)
    await rooms.receive(id, { type: 'send', text })
    ids.push(last())
  }
  const [a, b, c] = engines
  assert.deepEqual(states(), ['working'])
  b.emit({ type: 'run', state: 'working', status: { step: '#2', saved: 0, held: 0 } })
  a.emit({ type: 'answer', approval: { id: 'x' } })
  // Closing its tab ends neither the turn nor the session, and it still counts.
  for (const conversation of ids.slice(0, 2)) assert.equal((await conversations.setOpen(`room:${id}`, conversation, false)).open, false)
  assert.deepEqual([rooms.state(id), engines.map(({ disposed }) => disposed)], ['question', [false, false, false]])
  c.emit({ type: 'fatal', text: 'gone' })
  assert.equal(rooms.state(id), 'question')
  a.emit({ type: 'start', text: 'on' })
  assert.equal(rooms.state(id), 'stopped')
  await rooms.receive(id, { type: 'models', conversation: ids[2] })
  assert.deepEqual((await rooms.list())[0], { id, name: 'app', state: 'locked', status: '#2 · saved 0 · held 0', kit: CURRENT_KIT, yammy: null, lastChat: null, result: context.journal.since(0, [`room:${id}`]).findLast(({ data }) => data?.type === 'fatal').id })
  b.emit({ type: 'run', state: 'ended', summary: {} })
  assert.equal(rooms.state(id), 'working')
  b.emit({ type: 'answer', text: 'done' })
  a.emit({ type: 'answer', text: 'done' })
  assert.equal(rooms.state(id), 'idle')
  assert.deepEqual(states().filter((state, n, all) => state === all[n - 1]), [])
  // A message into the closed one makes it a tab again and goes on in its session.
  await rooms.receive(id, { type: 'send', text: 'more', conversation: ids[0] })
  assert.deepEqual([engines.length, last()], [4, ids[0]])
})

test('a hand-over goes into the conversation used last, whatever another one does', async t => {
  const { id, context, rooms, engines, received, last } = setup(t)
  // The first hand-over makes the conversation of the room, and says so once.
  const made = await rooms.admission(id)
  assert.deepEqual(made, { conversation: last(), opened: true, admitted: true, state: 'idle', status: '' })
  assert.deepEqual(await rooms.admission(id), { ...made, opened: false })
  assert.equal((await rooms.send(id, 'first', made.conversation)).ok, true, 'a room without a conversation gets one')
  const first = last()
  assert.equal(first, made.conversation)
  await startOver(context, rooms, id)
  assert.deepEqual(await rooms.send(id, 'second'), { ok: true, state: 'working', status: '' })
  assert.deepEqual(engines.map(({ conversation }) => conversation), [first, last()])
  assert.equal((await rooms.send(id, 'third')).ok, false)
  // The owner goes back to the first one, which still works, so it holds the next one back.
  await rooms.receive(id, { type: 'send', text: 'back', conversation: first })
  engines[1].emit({ type: 'answer', text: 'done' })
  assert.equal((await rooms.send(id, 'third')).ok, false)
  engines[0].emit({ type: 'answer', text: 'done', approval: { id: 'a' } })
  assert.deepEqual(await rooms.send(id, 'third'), { ok: false, state: 'question', status: '' })
  assert.deepEqual(received.map(({ text }) => text), ['first', 'second', 'back'])
})

test('a frame without a conversation reaches the one used last, and one with a foreign id none', async t => {
  const { id, context, rooms, engines, received } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  await rooms.receive(id, { type: 'withdraw', id: 'w1' })
  assert.deepEqual([engines.length, received.length], [2, 3])
  for (const conversation of ['44444444-4444-4444-8444-444444444444', 'nope', '../x', 7, {}]) {
    await assert.rejects(rooms.receive(id, { type: 'send', text: 'x', conversation }), { statusCode: 404 })
    await assert.rejects(rooms.model(id, conversation), { statusCode: 404 })
  }
  assert.deepEqual([engines.length, received.length], [2, 3])
})

test('a notice, an account and a waiting card belong to the conversation they name, or to the one used last', async t => {
  const worked = []
  const { id, root, context, rooms, engines, frames, last, records } = setup(t, { onReceive: (frame, emit) => { if (frame.type === 'send') emit({ type: 'start', text: frame.text, speaker: 'claude' }) } })
  context.services.notices = { worked: entry => worked.push(entry.account) }
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last()
  await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  const b = last()
  await rooms.tell(id, 'for a', a)
  await rooms.tell(id, 'for the last')
  assert.deepEqual([frames(a).at(-1).text, frames(b).at(-1).text], ['for a', 'for the last'])
  // The history keeps them for the pages read later and for the next turn.
  const kept = async conversation => (await (await openConversation(root, conversation, { keepId: true })).context(root)).told.map(({ text }) => text)
  assert.deepEqual([await kept(a), await kept(b)], [['for a'], ['for the last']])
  rooms.routed(id, 'work', a)
  rooms.routed(id, 'home')
  for (const engine of engines) engine.emit({ type: 'answer', text: 'done' })
  assert.deepEqual(worked, ['work', 'home'])

  const state = async () => { const all = await records(); return [a, b].map(id => all.find(entry => entry.id === id).state) }
  await rooms.flag(id, 'rights', true, a)
  assert.deepEqual([rooms.state(id), await state()], ['question', ['question', 'idle']])
  assert.equal((await rooms.send(id, 'three')).ok, true, 'the card of another conversation holds no hand-over back')
  await rooms.flag(id, 'rights', false, a)
  await rooms.flag(id, 'rights', true)
  assert.deepEqual(await state(), ['idle', 'question'])
  // It stays where it stands when another conversation is used.
  await rooms.receive(id, { type: 'send', text: 'four', conversation: a })
  assert.deepEqual(await state(), ['working', 'question'])
  await rooms.flag(id, 'rights', false)
  assert.deepEqual([rooms.state(id), await state()], ['working', ['working', 'working']])
  // A publish request marks its conversation beside the rights requests (WEB-48).
  await rooms.flag(id, 'live', true, a)
  await rooms.flag(id, 'rights', true, a)
  await rooms.flag(id, 'rights', false, a)
  assert.deepEqual([rooms.state(id), await state()], ['question', ['question', 'working']])
  await rooms.flag(id, 'live', false, a)
  assert.equal(rooms.state(id), 'working')
})

test('removing a project ends every session, tab and model choice of its room and keeps the history', async t => {
  const { id, root, context, rooms, engines, frames, last } = setup(t, { agentCatalog: lists({ claude: ['opus', 'sonnet'] }) })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last()
  await (await openConversation(root, a, { keepId: true })).appendEnded({ request: 'one', ended: 'stopped' })
  await rooms.chooseModel(id, { tool: 'claude', model: 'opus' })
  await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  await rooms.chooseModel(id, { tool: 'claude', model: 'sonnet' })
  const count = frames().length
  await rooms.close(id)
  assert.deepEqual(engines.map(({ disposed }) => disposed), [true, true])
  for (const engine of engines) engine.emit({ type: 'answer', text: 'late' })
  assert.equal(frames().length, count)
  assert.deepEqual([last(), readFileSync(path.join(context.env.XDG_STATE_HOME, 'gusta/hyper/models.json'), 'utf8')], [null, '{}\n'])
  const { conversations } = await context.services.conversations.list(`room:${id}`)
  assert.deepEqual(conversations.map(({ id, open, state }) => [id, open, state]), [[a, false, 'idle']])
})

test('a new conversation starts also while a run works or a message is on its way', async t => {
  let release
  const { id, context, rooms, engines, last } = setup(t, { onReceive: (frame, emit) => {
    if (frame.text === 'slow') return new Promise(resolve => { release = () => { emit({ type: 'start', text: 'slow' }); resolve() } })
  } })
  const sending = rooms.receive(id, { type: 'send', text: 'slow' })
  while (!release) await new Promise(resolve => setImmediate(resolve))
  const first = last()
  assert.notEqual((await startOver(context, rooms, id)).id, first)
  release()
  assert.equal((await sending).state, 'working')
  engines[0].emit({ type: 'answer', text: 'done' })
  engines[0].emit({ type: 'run', state: 'working', status: null })
  await rooms.receive(id, { type: 'models' })
  assert.notEqual((await startOver(context, rooms, id)).id, first)
  assert.deepEqual([engines.length, engines[0].disposed, rooms.state(id)], [2, false, 'locked'])
})

test('a message sent together with a new conversation is never lost', async t => {
  for (const order of ['message first', 'new conversation first']) {
    const { id, context, rooms, received, engines, last } = setup(t)
    await rooms.receive(id, { type: 'send', text: 'one' })
    const first = last()
    const calls = [() => rooms.receive(id, { type: 'send', text: 'hello' }), () => startOver(context, rooms, id)]
    if (order !== 'message first') calls.reverse()
    await Promise.all(calls.map(call => call()))
    assert.equal(received.filter(({ text }) => text === 'hello').length, 1, order)
    // In the order asked: the message goes into the conversation that was used last at that time.
    assert.deepEqual(engines.map(({ conversation }) => conversation), order === 'message first' ? [first] : [first, last()], order)
  }
})

test('questions and an approval stay in their conversation and count for the room beside a new one', async t => {
  const { id, context, rooms, states, last, records, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  const first = last()
  emit({ type: 'answer', approval: { id: 'a' } })
  emit({ type: 'questions', questions: { count: 1 } })
  const { id: second } = await startOver(context, rooms, id)
  assert.deepEqual([rooms.state(id), states()], ['question', ['working', 'question']])
  assert.deepEqual(Object.fromEntries((await records()).map(({ id, state }) => [id, state])), { [first]: 'question', [second]: 'idle' })
  emit({ type: 'questions', questions: null })
  emit({ type: 'answer', approval: null })
  assert.equal(rooms.state(id), 'idle')
})

test('the question of a work run stands once, in the conversation that started the run', async t => {
  const { id, context, rooms, engines, last, records, frames } = setup(t, { onReceive: (frame, emit) => emit({ type: 'start', text: frame.text, speaker: 'claude' }) })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const first = last()
  engines[0].emit({ type: 'answer', text: 'done' })
  const { id: second } = await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  engines[1].emit({ type: 'answer', text: 'done' })
  // Placing waits for the store. A later request of the room is answered after it.
  const report = async (engine, runs) => {
    engines[engine].emit({ type: 'questions', questions: runs.length ? { count: runs.length } : null, runs })
    await rooms.model(id)
  }
  const asked = conversation => frames(conversation).filter(({ type }) => type === 'questions').map(({ questions }) => questions)
  const states = async () => Object.fromEntries((await records()).map(({ id, state }) => [id, state]))
  const own = { work: 'own', conversation: first, count: 1 }
  // Every engine reports the same runs. The one of the first conversation is not the one used last.
  for (const engine of [1, 0]) await report(engine, [own])
  // The other one only hears, once, that nothing is asked there.
  assert.deepEqual([asked(first), asked(second), await states()], [[{ count: 1, work: 'own' }], [null], { [first]: 'question', [second]: 'idle' }])
  for (const engine of [1, 0]) await report(engine, [])
  assert.deepEqual([asked(first), asked(second), rooms.state(id)], [[{ count: 1, work: 'own' }, null], [null], 'idle'])

  // Without an id, or with one that is no conversation of the room: the conversation used last.
  const unnamed = { work: 'unnamed', conversation: null, count: 2 }
  const foreign = { work: 'foreign', conversation: '11111111-2222-3333-4444-555555555555', count: 1 }
  for (const engine of [0, 1]) await report(engine, [unnamed, foreign])
  assert.deepEqual([asked(first).length, asked(second)], [2, [null, { count: 3, work: 'unnamed' }]])
  // It stays there when another conversation becomes the one used last.
  await rooms.receive(id, { type: 'send', conversation: first, text: 'three' })
  engines[0].emit({ type: 'answer', text: 'done' })
  await report(0, [unnamed, foreign])
  assert.deepEqual([asked(first).length, asked(second).length], [2, 2])
  // Another engine of its conversation empties what the client shows, so the next report puts it back.
  engines[1].emit({ type: 'ready', conversation: second })
  await report(1, [unnamed, foreign])
  assert.deepEqual(asked(second), [null, { count: 3, work: 'unnamed' }, { count: 3, work: 'unnamed' }])
  await report(1, [])
  assert.deepEqual([asked(second).at(-1), rooms.state(id)], [null, 'idle'])
})

test('a question the coordinator of its run answers marks nothing until the run ends with it open', async t => {
  const { id, rooms, last, records, frames, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  const conversation = last()
  emit({ type: 'answer', text: 'done' })
  const run = (work, coordinator) => ({ work, conversation, count: 1, ...(coordinator !== undefined && { coordinator }) })
  // What the client is told, and the state of the conversation and of the room.
  const report = async (...runs) => {
    emit({ type: 'questions', questions: { count: runs.length }, runs })
    await rooms.model(id)
    return [frames(conversation).at(-1).questions, (await records())[0].state, rooms.state(id)]
  }
  assert.deepEqual(await report(run('a', true)), [{ count: 0, handled: ['a'] }, 'idle', 'idle'])
  // One to the owner beside it counts alone.
  assert.deepEqual(await report(run('a', true), run('b', false)), [{ count: 1, handled: ['a'], work: 'b' }, 'question', 'question'])
  assert.deepEqual(await report(run('a', true)), [{ count: 0, handled: ['a'] }, 'idle', 'idle'])
  assert.deepEqual(await report(run('a', false)), [{ count: 1, work: 'a' }, 'question', 'question'])
  // An older engine does not say who answers.
  assert.deepEqual(await report(run('c')), [{ count: 1, work: 'c' }, 'question', 'question'])
  // A proposal to the owner keeps its mark beside a handled question.
  emit({ type: 'answer', approval: { id: 'p' } })
  assert.deepEqual(await report(run('a', true)), [{ count: 0, handled: ['a'] }, 'question', 'question'])
  // So do option buttons, also when the handled question comes, changes or goes, until the next turn starts.
  emit({ type: 'start' })
  emit({ type: 'answer', text: 'Which one?', choices: ['A', 'B'] })
  assert.deepEqual([(await records())[0].state, rooms.state(id)], ['question', 'question'])
  assert.deepEqual(await report(run('a', true), run('b', true)), [{ count: 0, handled: ['a', 'b'] }, 'question', 'question'])
  assert.deepEqual(await report(run('a', true), run('b', false)), [{ count: 1, handled: ['a'], work: 'b' }, 'question', 'question'])
  assert.deepEqual(await report(run('a', true)), [{ count: 0, handled: ['a'] }, 'question', 'question'])
  emit({ type: 'start' })
  assert.equal(rooms.state(id), 'working')
  emit({ type: 'answer', text: 'done' })
  assert.deepEqual([(await records())[0].state, rooms.state(id)], ['idle', 'idle'])
})

test('option buttons without an answer keep the question mark over a restart, and answered ones do not come back', async t => {
  const { id, rooms, context, restart, engines, last, records } = setup(t)
  const states = async () => Object.fromEntries((await records()).map(({ id, state }) => [id, state]))
  await rooms.receive(id, { type: 'send', text: 'one' })
  const open = last()
  engines[0].emit({ type: 'answer', text: 'Which one?', choices: ['A', 'B'] })
  const { id: answered } = await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  engines[1].emit({ type: 'answer', text: 'Which one?', choices: ['A', 'B'] })
  await rooms.receive(id, { type: 'send', text: 'A' })
  // The stop cuts this turn, which must not hide the question of the other conversation.
  await rooms.dispose()
  let again = await restart()
  assert.deepEqual([await states(), again.state(id), (await again.list())[0].state], [{ [open]: 'question', [answered]: 'idle' }, 'question', 'question'])
  assert.equal(context.journal.since(0, ['lobby']).filter(({ kind }) => kind === 'rooms').at(-1).data.state, 'question')
  assert.equal(engines.length, 2, 'no engine opens for it')
  // Another conversation opens the room: the question still counts, also over one more restart.
  await again.receive(id, { type: 'send', text: 'three', conversation: answered })
  engines.at(-1).emit({ type: 'answer', text: 'done' })
  assert.deepEqual([await states(), again.state(id)], [{ [open]: 'question', [answered]: 'idle' }, 'question'])
  await again.dispose()
  again = await restart()
  assert.equal(again.state(id), 'question')
  // The answer ends it for good.
  await again.receive(id, { type: 'send', text: 'B', conversation: open })
  assert.equal(again.state(id), 'working')
  engines.at(-1).emit({ type: 'answer', text: 'done' })
  assert.deepEqual([await states(), again.state(id)], [{ [open]: 'idle', [answered]: 'idle' }, 'idle'])
  await again.dispose()
  again = await restart()
  assert.deepEqual([await states(), again.state(id)], [{ [open]: 'idle', [answered]: 'idle' }, 'idle'])
})

test('option buttons whose answer waited over a restart do not ask again', async t => {
  let emit
  const { id, rooms, context, restart, last } = setup(t, { engine: async options => {
    emit = options.emit
    emit({ type: 'ready' })
    return { waits() {}, receive: async ({ text }) => emit({ type: 'start', text }), park: () => [{ id: randomUUID(), text: 'A', images: [] }], dispose() {} }
  } })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const conversation = last()
  emit({ type: 'answer', text: 'Which one?', choices: ['A', 'B'] })
  await rooms.dispose()
  const again = await restart()
  assert.deepEqual(context.journal.since(0, [`room:${id}`]).filter(({ data }) => data.type === 'waiting').map(({ conversation, data }) => [conversation, data.text]), [[conversation, 'A']])
  assert.equal(again.state(id), 'idle')
})

test('option buttons of a removed project do not come back when it is added again', async t => {
  const { id, rooms, restart, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  emit({ type: 'answer', text: 'Which one?', choices: ['A', 'B'] })
  await rooms.close(id)
  await rooms.dispose()
  assert.equal((await restart()).state(id), 'idle')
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

test('a new conversation from an external session is marked with its room before it is there', async t => {
  const { id, context, rooms, last } = setup(t)
  const calls = []
  context.services.rights = { markExternal: (...marked) => calls.push(marked), remark() {}, endExternal: () => assert.fail('it ends no mark') }
  const { id: first } = await rooms.newConversation(id, { external: true })
  assert.deepEqual(calls, [[id], [id, first]])
  // Without the mark stored, the external session gets no new conversation.
  await rooms.receive(id, { type: 'send', text: 'two' })
  const before = last()
  context.services.rights.markExternal = () => { throw new Error('full') }
  await assert.rejects(rooms.newConversation(id, { external: true }), /full/)
  assert.equal(last(), before)
})

test('beside a conversation that cannot open a new one starts, and the stopped one still shows', async t => {
  let fail = true
  const { id, context, rooms, engines, last } = setup(t, { onOpen: () => { if (fail) throw new Error('no start') } })
  await assert.rejects(rooms.receive(id, { type: 'send', text: 'one' }), { statusCode: 409 })
  const first = last()
  await startOver(context, rooms, id)
  fail = false
  await rooms.receive(id, { type: 'send', text: 'two' })
  assert.deepEqual([engines.at(-1).conversation, rooms.state(id)], [last(), 'stopped'])
  await rooms.receive(id, { type: 'models', conversation: first })
  assert.equal(rooms.state(id), 'working')
})

test('on a server with a project user the Yammy run is read and taken over as that user', async t => {
  const run = { id: 'r1', state: 'taken', startedAt: '2030-01-02T03:04:05.000Z' }
  const answers = { limitsRuntime: '/srv/app/.git/gusta/v1', changeYammyRun: { ok: true, taken: true, run } }
  const { invoked, options } = projectUser(t, answers)
  const { id, rooms, received, frames } = setup(t, options)
  const { id: conversation } = await rooms.newConversation(id)
  const yammy = () => invoked.filter(([module, name]) => module === './yammy-run.mjs' || name === 'limitsRuntime').map(([, ...call]) => call)
  answers.readYammyRun = { held: [] }
  await rooms.receive(id, { type: 'send', text: 'first', conversation })
  assert.deepEqual(yammy().slice(1), [['readYammyRun', '/srv/app/.git/gusta/v1']])
  answers.readYammyRun = { held: [conversation] }
  await rooms.receive(id, { type: 'send', text: 'second', conversation })
  // The folder of the run is asked once.
  assert.deepEqual(yammy().slice(2), [['readYammyRun', '/srv/app/.git/gusta/v1'], ['changeYammyRun', '/srv/app/.git/gusta/v1', 'take', { conversation }]])
  assert.deepEqual(received.map(({ text }) => text), ['first', 'second'])
  assert.match(frames(conversation).findLast(({ type }) => type === 'notice').text, /Yammy run \(2030-01-02 03:04 UTC\) has ended/)
})

// The real engine keeps its conversations under this process's state folder. Each message is one CLI process that answers `hi`.
function realRoom(t) {
  const room = setup(t, { ...projectUser(t).options, engine: editorChat })
  const { id, root, context, rooms, restart, frames } = room
  execFileSync('git', ['init', '-q', root])
  const received = refusedGit(t)
  context.env.PATH = process.env.PATH
  const answers = () => frames().filter(({ type }) => type === 'answer')
  return { ...room, sessions: () => received().filter(line => line.startsWith('sudo -n systemd-run ')),
    async again() { await rooms.dispose(); return restart() },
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
  const { id, context, rooms, again, restart, ask, sessions, conversations, texts } = realRoom(t)
  await ask(rooms, 'add login')
  await startOver(context, rooms, id)
  assert.equal(sessions().length, 1)
  const second = await again()
  await ask(second, 'what is running')
  const [earlier, ...later] = conversations()
  const current = later.at(-1)
  assert.notEqual(current, earlier)
  assert.ok(!sessions()[1].includes('--resume'))
  assert.deepEqual([await texts(earlier), await texts(current)], [['add login'], ['what is running']])
  await second.dispose()
  await ask(await restart(), 'and now')
  assert.equal(conversations().at(-1), current)
  assert.deepEqual([await texts(earlier), await texts(current)], [['add login'], ['what is running', 'and now']])
})

test('after a restart a new conversation starts beside a stored run that still works', { skip: process.platform !== 'linux' }, async t => {
  const working = projectUser(t, { runState: { working: true, step: '#1', saved: 0, held: 0 } })
  const { id, root, context, rooms, restart, frames, last, records } = setup(t, { ...working.options, engine: editorChat })
  execFileSync('git', ['init', '-q', root])
  refusedGit(t)
  context.env.PATH = process.env.PATH
  await rooms.receive(id, { type: 'models' })
  const conversation = last()
  await (await openConversation(root, conversation)).runs(conversation, { tag: 'run01', works: [] })
  await rooms.dispose()
  const again = await restart()
  await again.resume()
  for (let n = 0; again.state(id) !== 'locked'; n++) {
    assert.ok(n < 400, JSON.stringify(frames()))
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const { id: fresh } = await startOver(context, again, id)
  await again.receive(id, { type: 'models' })
  const now = (await records()).map(({ id, state, status }) => [id, state, status])
  assert.deepEqual(now.sort(), [[conversation, 'locked', '#1 · saved 0 · held 0'], [fresh, 'idle', '']].sort())
  assert.deepEqual(frames(fresh).filter(({ type }) => ['run', 'start'].includes(type)), [])
})

const CUT = { type: 'answer', error: true, cut: true, text: 'This turn was cut because the server restarted. Send a message to go on.' }
// A turn that goes on by itself (WEB-9).
const goes = conversation => ({ ...CUT, goesOn: conversation, text: 'This turn was cut because the server restarted. It goes on by itself.' })

test('every room turn a stop cut ends once at the next start in its own conversation, and the next message is a new turn', async t => {
  const { id, rooms, context, restart, engines, frames, states, last, records } = setup(t, { onReceive: (frame, emit) => { if (frame.type === 'send') emit({ type: 'start', text: frame.text, speaker: 'claude' }) } })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last(), { id: b } = await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  const { id: idle } = await startOver(context, rooms, id)
  assert.equal((await rooms.list())[0].state, 'working')
  await rooms.dispose()
  assert.ok(engines.every(({ disposed }) => disposed))
  const left = [a, b, idle].map(conversation => frames(conversation))
  assert.equal(left[0].at(-1).type, 'start')
  await (await restart()).dispose()
  const again = await restart()
  assert.deepEqual([a, b, idle].map(conversation => frames(conversation)), [[...left[0], goes(a)], [...left[1], goes(b)], left[2]])
  assert.deepEqual(states(), ['working', 'idle'], 'an open list reads the room again')
  // The last chat is the answer that the start gave the cut turns.
  const { id: result, at: lastChat } = context.journal.since(0, [`room:${id}`]).filter(event => event.kind === 'frame' && event.data.type === 'answer').at(-1)
  assert.deepEqual(await again.list(), [{ id, name: 'app', state: 'idle', status: '', kit: null, yammy: null, lastChat, result }])
  await again.resume()
  assert.equal(engines.length, 2, 'no engine opens for it')
  assert.deepEqual(await again.receive(id, { type: 'send', text: 'three', conversation: a }), { state: 'working', status: '' })
  assert.equal(frames(a).at(-1).text, 'three')
  // Each is saved with how it ended, once (WEB-25).
  for (const [conversation, request] of [[a, 'one'], [b, 'two']]) {
    const { turns } = await context.services.conversations.read(`room:${id}`, conversation)
    assert.deepEqual(turns.map(({ request, ended }) => [request, ended]), [[request, 'cut']])
  }
  assert.equal((await records()).length, 3)
})

test('a cut turn is checked for the kit secrets of its project and of its workspace before its end and its history show its text', async t => {
  const { id, root, rooms, context, restart, frames, last } = setup(t)
  const env = context.env = { ...context.env, GUSTA_SECRETS_HOME: path.join(context.root, 'secrets') }
  await rooms.receive(id, { type: 'send', text: 'first' })
  await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'further' })
  const conversation = last(), { folder: workspace } = await plainFolders.openWorkspace(root, conversation)
  const values = { 'project-kit': 'project-value-0123456789', 'branch-kit': 'branch-value-0123456789' }
  for (const [folder, name] of [[root, 'project-kit'], [workspace, 'branch-kit']]) {
    mkdirSync(path.join(folder, 'spec/kits', name), { recursive: true })
    writeFileSync(path.join(folder, 'spec/kits', name, 'INTAKE.md'), renderIntake({ name, version: '1.0.0', answers: [],
      secrets: [{ id: 'api', env: 'KIT_KEY', state: 'provided', spendCap: null }] }))
    await writeKitSecrets(folder, name, { KIT_KEY: values[name] }, { env })
  }
  let server = rooms
  const tabbed = text => text.slice(0, 7) + '\t' + text.slice(7)
  const texts = ['Half an ans', ...Object.values(values).flatMap(value => [value, tabbed(value)])]
  const place = `room:${id}`
  // The turns the setup left open end first.
  await server.dispose()
  server = await restart()
  await server.cutShown
  for (const [index, text] of texts.entries()) {
    await server.dispose()
    context.journal.append(place, 'frame', { type: 'start', text: `ask ${index}`, speaker: 'claude' }, conversation)
    context.journal.append(place, 'frame', { type: 'progress', text }, conversation)
    server = await restart()
    await server.cutShown
    assert.deepEqual(frames(conversation).at(-1), index ? goes(conversation) : { ...goes(conversation), written: text }, text)
  }
  // A message with such a value is not kept either.
  await server.dispose()
  context.journal.append(place, 'frame', { type: 'start', text: `use ${tabbed(values['branch-kit'])}`, speaker: 'claude' }, conversation)
  server = await restart()
  await server.dispose()
  const { turns } = await context.services.conversations.read(place, conversation)
  assert.deepEqual(turns.map(({ request, ended, written }) => [request, ended, written]), texts.map((text, index) => [`ask ${index}`, 'cut', index ? undefined : text]))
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
  const { id, root, context, rooms, frames, last } = setup(t, { ...working.options, engine: editorChat })
  execFileSync('git', ['init', '-q', root])
  refusedGit(t)
  context.env.PATH = process.env.PATH
  await rooms.receive(id, { type: 'models' })
  const conversation = last()
  await (await openConversation(root, conversation)).runs(conversation, { tag: 'run01', works: [] })
  await rooms.dispose()
  context.journal.append(`room:${id}`, 'frame', { type: 'start', text: 'how far' }, conversation)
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

// An engine that keeps what comes during a turn, as the real one does. The images of a `send` stand in the frame here.
function keepingEngine() {
  const turns = []
  async function engine({ emit, conversation, mayDeliver, paused }) {
    let waiting = [], works = false, disposed = false
    function begin(entries) {
      works = true
      turns.push({ conversation, texts: entries.map(({ text }) => text), photos: entries.flatMap(({ images }) => images.map(({ bytes }) => bytes.toString())) })
      emit({ type: 'start', text: entries.map(({ text }) => text).join('\n\n'), speaker: 'claude' })
    }
    async function deliver() {
      if (works || paused() || !waiting.length || !await mayDeliver() || works || disposed) return
      const given = waiting[0].again ? [waiting[0]] : waiting
      waiting = waiting.slice(given.length)
      for (const { id } of given) emit({ type: 'waiting', id, delivered: true })
      begin(given)
    }
    function hold(entry) {
      waiting.push(entry)
      emit(waitingFrame(entry))
    }
    emit({ type: 'ready', conversation })
    return {
      async receive(frame) {
        if (frame.type === 'send') {
          const entry = { id: randomUUID(), text: frame.text, images: (frame.photos ?? []).map(name => ({ mediaType: 'image/png', bytes: Buffer.from(name) })) }
          if (!works && !paused() && !waiting.length) return begin([entry])
          hold(entry)
        }
        if (frame.type === 'withdraw' && waiting.some(({ id }) => id === frame.id)) {
          waiting = waiting.filter(({ id }) => id !== frame.id)
          emit({ type: 'waiting', id: frame.id, withdrawn: true })
        }
        if (frame.type === 'interrupt') {
          works = false
          emit({ type: 'answer', text: 'done' })
        }
        await deliver()
      },
      waits: () => undefined,
      carry: ({ entries = [] } = {}) => { entries.forEach(hold); return deliver() },
      park: () => waiting.splice(0),
      dispose() { disposed = true },
    }
  }
  return { turns, engine }
}
const waits = frames => frames.filter(({ type }) => type === 'waiting')

test('what waits when the server stops is the next turn of its conversation after the restart, with its photos and in the order sent', async t => {
  const { turns, engine } = keepingEngine()
  const { id, root, context, rooms, restart, last, frames } = setup(t, { engine })
  const say = (text, conversation, photos) => rooms.receive(id, { type: 'send', text, conversation, ...(photos && { photos }) })
  await say('one')
  const a = last(), { id: b } = await startOver(context, rooms, id)
  await say('two', b)
  await say('look', a, ['first photo', 'second photo'])
  await say('and this', a)
  await say('other', b)
  await rooms.dispose()
  const file = waitingFile(context.env, 'rooms')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(turns.length, 2)

  const before = frames(a).length, again = await restart()
  const shown = waits(frames(a).slice(before))
  assert.deepEqual(shown.map(({ text, images }) => [text, images]), [['look\n[Image 1] [Image 2]', 2], ['and this', undefined]])
  const { photos } = await again.waiting(id, a, shown[0].id)
  assert.deepEqual(photos.map(({ data }) => Buffer.from(data, 'base64').toString()), ['first photo', 'second photo'])
  await again.resume()
  assert.equal(turns.length, 2, 'nothing starts before the move is over')
  await again.deliverKept()
  assert.deepEqual(again.answering().map(({ conversation }) => conversation).sort(), [a, b].sort(), 'on their way')
  const wait = async count => { for (let n = 0; turns.length < count; n++) { assert.ok(n < 100); await settled() } }
  await wait(4)
  // The turns that were cut go on first, each alone (WEB-9).
  assert.deepEqual(turns.slice(2).map(({ conversation, texts }) => [conversation, texts]).sort(), [[a, ['one']], [b, ['two']]].sort())
  for (const conversation of [a, b]) await again.receive(id, { type: 'interrupt', conversation })
  await wait(6)
  assert.deepEqual(turns.slice(4).sort((x, y) => y.texts.length - x.texts.length), [
    { conversation: a, texts: ['look', 'and this'], photos: ['first photo', 'second photo'] }, { conversation: b, texts: ['other'], photos: [] }])
  // Under the ids they had, behind the end of the turn that was cut.
  assert.deepEqual(waits(frames(a)).filter(({ delivered }) => delivered).map(({ id }) => id), shown.map(({ id }) => id))
  assert.ok(frames(a).findIndex(({ cut }) => cut) < frames(a).findLastIndex(({ type }) => type === 'start'))
  assert.equal(existsSync(file), false)
  for (const conversation of [a, b]) await again.receive(id, { type: 'interrupt', conversation })
  await again.dispose()
  await (await restart()).deliverKept()
  await settled()
  assert.equal(turns.length, 6, 'once')
  const written = [...context.journal.since(0), ...(await (await openConversation(root, a, { keepId: true })).read(a)).turns]
  assert.doesNotMatch(JSON.stringify(written), new RegExp(`first photo|${Buffer.from('first photo').toString('base64')}`))
})

const reaches = async (turns, count) => { for (let n = 0; turns.length < count; n++) { assert.ok(n < 100, JSON.stringify(turns)); await settled() } }

test('what waited over an upgrade stays with the reason while its room is held, can be taken back and goes out after the update, and the cut turn goes on before it', async t => {
  const { turns, engine } = keepingEngine()
  const { id, root, context, rooms, restart, last, frames } = setup(t, { engine })
  for (const text of ['one', 'look', 'not this', 'and this']) await rooms.receive(id, { type: 'send', text })
  await rooms.dispose()
  lockKit(root, '0.0.1')
  const held = await restart(), from = frames().length
  await held.deliverKept()
  await reaches(turns, 2)
  // The turn that the stop cut goes on alone, with the GUSTA the project has.
  assert.deepEqual(turns[1], { conversation: last(), texts: ['one'], photos: [] })
  const notices = frames().slice(from).filter(({ type }) => type === 'notice').map(({ text }) => text)
  assert.equal(notices.length, 2)
  assert.match(notices[0], /GUSTA 0\.0\.1 is older than the server's.*\n\n.*stays here/s)
  assert.equal(notices[1], 'The answer goes on after a restart of the server.')
  await assert.rejects(held.receive(id, { type: 'send', text: 'new' }), { statusCode: 409, message: /is older/ })
  const drop = waits(frames()).findLast(({ text }) => text === 'not this').id
  await held.receive(id, { type: 'withdraw', id: drop })
  assert.deepEqual(frames().at(-1), { type: 'waiting', id: drop, withdrawn: true })
  await assert.rejects(held.waiting(id, last(), drop), { statusCode: 404 })
  await held.receive(id, { type: 'interrupt' })
  await settled()
  assert.equal(turns.length, 2, 'what waited does not follow the cut turn')
  await assert.rejects(held.receive(id, { type: 'send', text: 'new' }), { statusCode: 409, message: /is older/ })
  await held.dispose()

  const again = await restart()
  await again.deliverKept()
  await settled()
  assert.equal(turns.length, 2)
  lockKit(root)
  await again.kit(id)
  await reaches(turns, 3)
  assert.deepEqual(turns[2], { conversation: last(), texts: ['look', 'and this'], photos: [] })
  assert.equal(existsSync(waitingFile(context.env, 'rooms')), false)
})

test('a cut turn begins after the first update of its project has ended, failed or been put off, in the session it had, and then what waited (WEB-46)', async t => {
  for (const [name, updated] of [['updated', true], ['failed or put off', false]]) {
    const { turns, engine } = keepingEngine()
    const { id, root, context, rooms, restart, last, frames } = setup(t, { engine })
    for (const text of ['one', 'later']) await rooms.receive(id, { type: 'send', text })
    context.journal.append(`room:${id}`, 'session', { tool: 'claude', id: 's1' }, last())
    await rooms.dispose()
    lockKit(root, '0.0.1')
    const again = await restart()
    let ended
    const delivered = again.deliverKept(new Map([[id, new Promise(resolve => { ended = resolve })]])), from = frames().length
    await settled()
    assert.deepEqual([turns.length, again.state(id), frames().length], [1, 'idle', from], `${name}: it waits without a word`)
    // The change itself does not deliver before its try is over.
    if (updated) await again.changeKit(id, async () => lockKit(root))
    await settled()
    assert.equal(turns.length, 1)
    ended()
    await delivered
    await reaches(turns, 2)
    assert.match(turns[1].texts.join(), /^The server restarted and cut your last turn/, name)
    await again.receive(id, { type: 'interrupt' })
    if (updated) await reaches(turns, 3)
    else await settled()
    assert.deepEqual(turns.slice(2).map(({ texts }) => texts), updated ? [['later']] : [], name)
    if (updated) assert.equal(frames().slice(from).filter(({ type }) => type === 'notice').length, 1)
  }
})

test('a cut turn of a project without GUSTA stays as shown until the install (WEB-46)', async t => {
  const { turns, engine } = keepingEngine()
  const { id, root, rooms, restart } = setup(t, { engine })
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.dispose()
  rmSync(path.join(root, '.gusta-lock.json'))
  const again = await restart()
  await again.deliverKept()
  await settled()
  assert.equal(turns.length, 1)
  await again.changeKit(id, async () => lockKit(root))
  await reaches(turns, 2)
  assert.deepEqual(turns[1].texts, ['one'])
})

test('a cut turn goes on also when its folder has no GUSTA for its tool, and the next message is refused (WEB-46)', async t => {
  const { turns, engine } = keepingEngine()
  const { id, root, rooms, restart } = setup(t, { engine })
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.dispose()
  rmSync(path.join(root, '.claude'), { recursive: true })
  const again = await restart()
  await again.deliverKept()
  await reaches(turns, 2)
  assert.deepEqual(turns[1].texts, ['one'])
  await again.receive(id, { type: 'interrupt' })
  await assert.rejects(again.receive(id, { type: 'send', text: 'new' }), { statusCode: 409 })
  assert.equal(turns.length, 2)
})

test('the cut turn of one project does not wait for the update of another (WEB-46)', async t => {
  const { turns, engine } = keepingEngine()
  const { id, root, context, rooms, restart } = setup(t, { engine })
  const other = path.join(path.dirname(root), 'other')
  cpSync(root, other, { recursive: true })
  const entries = [{ id, name: 'app', root }, { id: projectId(other), name: 'other', root: other }]
  context.services.projects = { list: async () => entries, find: async key => entries.find(entry => entry.id === key) }
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.receive(entries[1].id, { type: 'send', text: 'two' })
  await rooms.dispose()
  lockKit(root, '0.0.1')
  const again = await restart()
  let ended
  const delivered = again.deliverKept(new Map([[id, new Promise(resolve => { ended = resolve })]]))
  await reaches(turns, 3)
  await settled()
  assert.deepEqual(turns.slice(2).map(({ texts }) => texts), [['two']])
  ended()
  await delivered
  await reaches(turns, 4)
  assert.deepEqual(turns[3].texts, ['one'])
})

test('two cut turns of a held project both go on, and no update runs from the first begin to the last end (WEB-46)', async t => {
  const { turns, engine } = keepingEngine()
  let late = null, open
  const slow = new Promise(resolve => { open = resolve })
  const { id, root, context, rooms, restart, last } = setup(t, { engine: async options => {
    if (options.conversation === late) await slow
    return engine(options)
  } })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last(), { id: b } = await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two', conversation: b })
  await rooms.dispose()
  lockKit(root, '0.0.1')
  const again = await restart(), tries = []
  const update = () => again.changeKit(id, async () => lockKit(root)).then(() => tries.push('done'), error => tries.push(error.refused))
  context.services.kit = { workEnded: update }
  late = b
  const delivered = again.deliverKept()
  await reaches(turns, 3)
  assert.deepEqual(turns[2].texts, ['one'])
  // The first ends while the engine of the second still opens.
  await again.receive(id, { type: 'interrupt', conversation: a })
  await settled()
  assert.deepEqual(tries, ['working'])
  open()
  await delivered
  await update()
  await reaches(turns, 4)
  assert.deepEqual([turns[3].texts, tries], [['two'], ['working', 'working']])
  await again.receive(id, { type: 'interrupt', conversation: b })
  for (let n = 0; tries.length < 3; n++) { assert.ok(n < 100); await settled() }
  assert.deepEqual([tries.at(-1), (await again.kit(id)).state, turns.length], ['done', 'current', 4])
})

test('a cut turn does not begin while an update of its project works (WEB-46)', async t => {
  const { turns, engine } = keepingEngine()
  const { id, root, rooms, restart } = setup(t, { engine })
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.dispose()
  lockKit(root, '0.0.1')
  const again = await restart()
  let end
  const change = again.changeKit(id, () => new Promise((_, reject) => { end = () => reject(new Error('no')) }))
  for (let n = 0; !end; n++) { assert.ok(n < 100); await settled() }
  const delivered = again.deliverKept()
  await settled()
  assert.equal(turns.length, 1)
  end()
  await assert.rejects(change, /no/)
  await delivered
  await reaches(turns, 2)
  assert.deepEqual(turns[1].texts, ['one'])
})

test('while no turn may start a room keeps a message without an engine, and an open engine is asked again after it', async t => {
  const { turns, engine } = keepingEngine()
  const { id, context, rooms, restart, frames, last } = setup(t, { engine })
  let paused = false
  context.services.owner = { paused: () => paused }
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.receive(id, { type: 'interrupt' })
  const a = last(), { id: b } = await startOver(context, rooms, id)
  paused = true
  await rooms.receive(id, { type: 'send', text: 'to the engine', conversation: a })
  await rooms.receive(id, { type: 'send', text: 'to nobody', conversation: b })
  assert.deepEqual([turns.length, waits(frames(a)).length, waits(frames(b)).length, rooms.answering()], [1, 1, 1, []])
  // The restart did not come.
  paused = false
  await rooms.deliverKept()
  for (let n = 0; turns.length < 3; n++) { assert.ok(n < 100); await settled() }
  assert.deepEqual(turns.slice(1).map(({ conversation, texts }) => [conversation, texts]), [[a, ['to the engine']], [b, ['to nobody']]])
  for (const conversation of [a, b]) await rooms.receive(id, { type: 'interrupt', conversation })
  // It came.
  await startOver(context, rooms, id)
  const c = last()
  paused = true
  await rooms.receive(id, { type: 'send', text: 'over it', conversation: c })
  await rooms.dispose()
  const again = await restart()
  paused = false
  await again.deliverKept()
  for (let n = 0; turns.length < 4; n++) { assert.ok(n < 100); await settled() }
  assert.deepEqual(turns[3], { conversation: c, texts: ['over it'], photos: [] })
})

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a photo')])
const photo = { type: 'attach', mediaType: 'image/png', data: PNG.toString('base64') }

test('a message with photos that meets the start of a move while its engine opens waits with them, whether the restart comes or not', async t => {
  for (const restarts of [true, false]) {
    const { turns, engine } = keepingEngine(), gate = { shut: true }
    const { id, context, rooms, restart, frames } = setup(t, { engine: async options => {
      if (gate.shut) await new Promise(resolve => { gate.open = resolve })
      return engine(options)
    } })
    let paused = false, begin
    const begins = new Promise(resolve => { begin = resolve })
    context.services.owner = { paused: () => paused, pausing: () => begins }
    // The engine opens for the first photo, and the owner moves now.
    const first = rooms.receive(id, { ...photo, index: 0 })
    for (let n = 0; !gate.open; n++) { assert.ok(n < 100); await settled() }
    paused = true
    begin()
    await first
    await rooms.receive(id, { ...photo, index: 1 })
    await rooms.receive(id, { type: 'send', text: 'look', images: 2 })
    const [shown] = waits(frames())
    assert.deepEqual([shown.text, shown.images, turns.length], ['look\n[Image 1] [Image 2]', 2, 0])
    assert.equal((await rooms.waiting(id, undefined, shown.id)).photos[1].data, photo.data)
    let server = rooms
    gate.shut = false
    if (restarts) {
      const stopped = rooms.dispose()
      gate.open()
      await stopped
      server = await restart()
    } else gate.open()
    await settled()
    assert.equal(turns.length, 0, 'nothing starts before the move is over')
    paused = false
    await server.deliverKept()
    for (let n = 0; !turns.length; n++) { assert.ok(n < 100); await settled() }
    await settled()
    assert.deepEqual(turns.map(({ texts, photos }) => [texts, photos]), [[['look'], [PNG.toString(), PNG.toString()]]])
    assert.equal(existsSync(waitingFile(context.env, 'rooms')), false)
    await server.dispose()
  }
})

test('photos kept without an engine go to the one that opens for the rest of their message', async t => {
  const given = []
  const { id, context, rooms } = setup(t, { engine: async ({ emit, conversation }) => {
    emit({ type: 'ready', conversation })
    return { waits() {}, park: () => [], dispose() {}, carry: async ({ entries, images }) => { given.push([entries.length, images.length]) },
      async receive(frame) {
        given.push(frame.type)
        if (frame.type === 'send') emit({ type: 'start', text: frame.text })
      } }
  } })
  let paused = true
  context.services.owner = { paused: () => paused, pausing: async () => {} }
  await rooms.receive(id, { ...photo, index: 0 })
  assert.deepEqual(given, [])
  paused = false
  await rooms.receive(id, { ...photo, index: 1 })
  await rooms.receive(id, { type: 'send', text: 'look', images: 2 })
  assert.deepEqual(given, [[0, 1], 'attach', 'send'])
})

test('what an earlier version showed as cut comes back with its photos for the owner to take back, and no turn takes it', async t => {
  const { turns, engine } = keepingEngine()
  const { id, context, rooms, restart, last, frames } = setup(t, { engine })
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.receive(id, { type: 'send', text: 'look', photos: ['a photo'] })
  await rooms.dispose()
  leaveAsCut({ env: context.env })
  // The earlier version ended the turn when it started.
  context.journal.append(`room:${id}`, 'frame', CUT, last())
  const before = frames().length, again = await restart()
  const [shown] = waits(frames().slice(before))
  assert.equal(shown.text, 'look\n[Image 1]')
  assert.match(frames().findLast(({ type }) => type === 'notice').text, /not sent by themselves/)
  await again.deliverKept()
  await again.receive(id, { type: 'send', text: 'new' })
  await settled()
  assert.deepEqual(turns.map(({ texts }) => texts), [['one'], ['new']])
  assert.equal(Buffer.from((await again.waiting(id, last(), shown.id)).photos[0].data, 'base64').toString(), 'a photo')
  await again.receive(id, { type: 'withdraw', id: shown.id })
  assert.deepEqual(frames().at(-1), { type: 'waiting', id: shown.id, withdrawn: true })
  assert.equal(existsSync(waitingFile(context.env, 'rooms')), false)
})

test('a new message goes out behind what waited over the restart, and removing the project drops that', async t => {
  const { turns, engine } = keepingEngine()
  const { id, context, rooms, restart } = setup(t, { engine })
  for (const text of ['one', 'later']) await rooms.receive(id, { type: 'send', text })
  await rooms.dispose()
  const again = await restart()
  await again.receive(id, { type: 'send', text: 'new' })
  await reaches(turns, 2)
  assert.deepEqual(turns.at(-1).texts, ['one'], 'the cut turn goes on first')
  await again.receive(id, { type: 'interrupt' })
  await reaches(turns, 3)
  assert.deepEqual(turns.at(-1).texts, ['later', 'new'])
  await again.receive(id, { type: 'send', text: 'waits' })
  await again.dispose()
  const third = await restart()
  assert.equal(existsSync(waitingFile(context.env, 'rooms')), true)
  await third.close(id)
  assert.equal(existsSync(waitingFile(context.env, 'rooms')), false)
})

test('a room answers from the arrival of a message to the end of its turn in each conversation, and not while a run works', async t => {
  let open
  const { id, rooms, context, engines, last } = setup(t, { onOpen: () => new Promise(resolve => { open = resolve }) })
  const answering = () => rooms.answering().map(({ project, conversation }) => { assert.deepEqual(project, { id, name: 'app' }); return conversation })
  assert.deepEqual(answering(), [])
  const sent = rooms.receive(id, { type: 'send', text: 'one' })
  for (let n = 0; !open; n++) {
    assert.ok(n < 100)
    await settled()
  }
  const a = last()
  assert.deepEqual(answering(), [a], 'the engine opens')
  open()
  await sent
  const { id: b } = await startOver(context, rooms, id)
  open = null
  const handed = rooms.send(id, 'two', b)
  for (let n = 0; !open; n++) {
    assert.ok(n < 100)
    await settled()
  }
  assert.deepEqual(answering().sort(), [a, b].sort())
  open()
  await handed
  engines[0].emit({ type: 'answer', text: 'done' })
  await settled()
  assert.deepEqual(answering(), [b])
  engines[1].emit({ type: 'answer', text: 'done' })
  engines[1].emit({ type: 'run', state: 'working', status: { step: '#1' } })
  await settled()
  assert.deepEqual([answering(), rooms.state(id)], [[], 'locked'])
})

const lists = models => async () => ({ tools: Object.entries(models).map(([tool, names]) => ({ tool, status: 'ok', installed: true, loggedIn: true, models: names.map(model => ({ model })) })) })

test('a room keeps the owner\'s model on the server, for the next turn and over restarts, until the project is removed', async t => {
  const { id, root, context, rooms, restart, log, emit } = setup(t, { agentCatalog: lists({ claude: ['opus', 'sonnet'], codex: ['terra'] }),
    onReceive: (frame, emit) => { if (frame.type === 'send') emit({ type: 'start', text: frame.text, speaker: 'claude' }) } })
  const mounted = name => routes(context, rooms).find(({ method, path }) => method === CONTRACT.routes[name].method && path === CONTRACT.routes[name].path).handler
  const read = conversation => mounted('roomModel')({ params: { id }, query: new URLSearchParams(conversation ? { conversation } : {}) }), choose = body => mounted('chooseRoomModel')({ params: { id }, body })
  const events = () => context.journal.since(0, [`room:${id}`]).filter(({ kind }) => kind === 'model').map(({ data }) => data)
  const models = ['opus', 'sonnet'], settings = readFileSync(path.join(root, 'spec/SETTINGS.md'), 'utf8')

  assert.deepEqual(await read(), modelState('claude', null, models))
  assert.deepEqual(await choose({ tool: 'claude', model: 'opus' }), modelState('claude', 'opus', models))
  assert.deepEqual(log, [], 'neither opens an engine')
  await assert.rejects(rooms.model('nope'), { statusCode: 404 })
  await assert.rejects(rooms.chooseModel('nope', { tool: 'claude', model: null }), { statusCode: 404 })
  await assert.rejects(choose({ tool: 'claude', model: 'terra' }), { statusCode: 409, data: modelState('claude', 'opus', models) })
  await assert.rejects(choose({ tool: 'codex', model: 'terra' }), { statusCode: 409 })

  await rooms.receive(id, { type: 'send', text: 'hi' })
  const { modelChoice } = log[0][1], turn = modelChoice()
  await choose({ tool: 'claude', model: 'sonnet' })
  assert.deepEqual([await turn, await modelChoice()], [{ claude: 'opus' }, { claude: 'sonnet' }])
  assert.equal(rooms.state(id), 'working')
  assert.deepEqual(events(), [modelEvent('claude', 'opus'), modelEvent('claude', 'sonnet')])

  emit({ type: 'answer', text: 'done' })
  // A new one starts with the choice made last. From then on each has its own.
  const { conversations } = context.services, first = conversations.last(`room:${id}`)
  await rooms.newConversation(id)
  assert.equal((await read()).model, 'sonnet')
  await choose({ tool: 'claude', model: 'opus' })
  assert.deepEqual([(await read(first)).model, (await read()).model], ['sonnet', 'opus'])
  await choose({ tool: 'claude', model: null, conversation: first })
  assert.deepEqual([(await read(first)).model, (await read()).model], [null, 'opus'])
  assert.deepEqual(context.journal.since(0, [`room:${id}`]).filter(({ kind }) => kind === 'model').slice(2).map(({ conversation }) => conversation === first), [false, true])
  await rooms.receive(id, { type: 'send', text: 'two' })
  await rooms.dispose()
  const again = await restart()
  assert.deepEqual([(await again.model(id)).model, (await again.model(id, first)).model], ['opus', null])
  assert.equal(readFileSync(path.join(root, 'spec/SETTINGS.md'), 'utf8'), settings)
  assert.deepEqual(readdirSync(root).sort(), ['.claude', '.gusta-lock.json', 'spec'])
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
  assert.deepEqual(moved(), modelEvent('codex', null))
  // The open engine keeps its tool whatever the setting says now.
  orchestrator('claude')
  assert.deepEqual(await rooms.model(id), modelState('codex', null, ['terra'], undefined, ALL_KITS))
  await rooms.newConversation(id)
  assert.equal(engines.length, 1)
  assert.equal((await rooms.model(id)).model, 'opus')

  const closed = setup(t, { orchestrator: 'agy', ...(process.platform === 'win32' ? { projectAccess: async () => { throw new Error('no') } } : projectUser(t).options) })
  writeFileSync(path.join(closed.root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: agy\n- agents: agy,codex,claude\n')
  assert.deepEqual(await closed.rooms.model(closed.id), modelState(null, null, [], { claude: 'not-installed', codex: 'not-installed', ...(process.platform === 'win32' ? {} : { agy: 'signed-out-in-rooms' }) }))
})

test('an account switch of an engine changes the account of its own conversation only', async t => {
  const worked = []
  const { id, context, rooms, engines, last } = setup(t, { onReceive: (frame, emit) => { if (frame.type === 'send') emit({ type: 'start', text: frame.text, speaker: 'claude' }) } })
  context.services.notices = { worked: entry => worked.push(entry.account) }
  const view = accountsView({ ...context, services: { ...context.services, rooms, projects: { find: async () => ({ id, name: 'sample' }) } } })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last()
  await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two' })
  const b = last()
  const change = (from, to, conversation) => view.switched({ tool: 'claude', from, to, project: id, pid: process.pid, conversation })
  await change('default', 'work', a)
  await change('default', 'home', b)
  await change('work', 'spare', a)
  for (const engine of engines) engine.emit({ type: 'answer', text: 'done' })
  assert.deepEqual(worked, ['spare', 'home'])

  // The room writes the rejected sign-in of its own engine, under the conversation that met it.
  await rooms.receive(id, { type: 'send', text: 'three', conversation: a })
  engines[0].emit({ type: 'answer', text: 'no', error: true, failure: { kind: 'auth', tool: 'claude', account: 'spare' } })
  assert.deepEqual(context.journal.since(0, ['system']).filter(({ kind }) => kind === 'accounts').at(-1).conversation, a)
})

// A room whose conversation can move between two tools. `signedIn`: the tools that say so. `answers`: what another tool
// answers instead of false.
function twoTools(t, options = {}, models = { claude: ['opus'], codex: ['terra'] }) {
  const signedIn = new Set(Object.keys(models)), answers = {}, read = lists(models)
  const room = setup(t, { ...options, accountSignIn: async tool => signedIn.has(tool) || (answers[tool] === undefined ? false : answers[tool]),
    agentCatalog: async () => ({ tools: (await read()).tools.map(entry => ({ ...entry, loggedIn: signedIn.has(entry.tool) })) }) })
  mkdirSync(path.join(room.root, '.agents/skills/gusta'), { recursive: true })
  writeFileSync(path.join(room.root, '.agents/skills/gusta/SKILL.md'), '')
  return { ...room, signedIn, answers,
    opened: () => room.log.filter(([what]) => what === 'open').map(([, options]) => options),
    say: (text, conversation) => room.rooms.receive(room.id, { type: 'send', text, conversation }),
    choose: (tool, conversation) => room.rooms.chooseModel(room.id, { choice: { tool }, conversation }) }
}

test('the next turn opens the engine of the chosen tool in the same conversation, and another conversation keeps its own', async t => {
  const { id, root, context, rooms, engines, emit, last, opened, say, choose } = twoTools(t)
  await say('one')
  const first = last()
  const { id: second } = await startOver(context, rooms, id)
  emit({ type: 'answer', text: 'done' })
  await say('two', second)
  emit({ type: 'answer', text: 'done' })

  assert.equal((await choose('codex', second)).tool, 'codex')
  assert.equal(engines[1].disposed, false, 'the choice alone ends no engine')
  await say('three', second)
  assert.deepEqual(opened().map(({ provider, conversation, targetRoot }) => [provider, conversation, targetRoot]),
    [['claude', first, root], ['claude', second, root], ['codex', second, root]])
  assert.deepEqual(engines.map(({ disposed }) => disposed), [false, true, false])
  emit({ type: 'answer', text: 'done' })
  await say('four', first)
  assert.equal(engines.length, 3, 'the first conversation goes on in its engine')
  assert.deepEqual([(await rooms.model(id, first)).tool, (await rooms.model(id, second)).tool], ['claude', 'codex'])

  // Automatic is the orchestrator setting again.
  const automatic = await choose(null, second)
  assert.deepEqual([automatic.choice, automatic.tool], [{ tool: null }, 'claude'])
  await say('five', second)
  assert.equal(opened().at(-1).provider, 'claude')
})

test('a choice that ends on the tool of the open engine keeps it', async t => {
  const { engines, emit, say, choose } = twoTools(t)
  await say('one')
  emit({ type: 'answer', text: 'done' })
  for (const tool of ['claude', 'codex', null]) await choose(tool)
  await say('two')
  assert.equal(engines.length, 1)
})

test('a turn and a run that work keep their tool, and the new one takes over after they ended', async t => {
  const { id, rooms, engines, received, emit, opened, say, choose } = twoTools(t)
  await say('one')
  await choose('codex')
  await say('passed on')
  assert.deepEqual([engines.length, received.length], [1, 2])
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'run', state: 'working', status: null })
  await say('how far')
  emit({ type: 'answer', text: 'half' })
  assert.deepEqual([engines.length, rooms.state(id)], [1, 'locked'])
  emit({ type: 'run', state: 'ended', summary: null })
  await say('go on')
  assert.deepEqual([opened().map(({ provider }) => provider), engines[0].disposed], [['claude', 'codex'], true])
})

test('an engine that still stores the run its turn started is not left', async t => {
  let end
  const { engines, emit, say, choose } = twoTools(t, { onReceive: (frame, emit) => {
    if (frame.type !== 'send') return
    emit({ type: 'start', text: frame.text })
    return new Promise(resolve => { end = resolve })
  } })
  await say('start a run')
  await choose('codex')
  emit({ type: 'answer', text: 'started' })
  const next = say('and now')
  await settled()
  emit({ type: 'run', state: 'working', status: null })
  end()
  await next
  assert.deepEqual([engines.length, engines[0].disposed], [1, false])
  end()
})

test('an open proposal keeps its engine until the owner decided', async t => {
  const { engines, received, emit, say, choose } = twoTools(t, { onReceive: (frame, emit) => {
    if (frame.type === 'send') emit(engines.length === 1 && received.length > 1 ? { type: 'waiting', id: 'w', text: frame.text } : { type: 'start', text: frame.text })
  } })
  await say('plan it')
  await choose('codex')
  emit({ type: 'answer', text: 'plan', approval: { id: 'a' } })
  await say('wait')
  assert.deepEqual([engines.length, received.length], [1, 2])
})

for (const usable of [true, false]) {
  test(`what still waits after the turn ${usable ? 'goes to the tool chosen meanwhile' : 'is kept with the reason when the chosen tool cannot run'}`, async t => {
    const { id, root, engines, received, emit, frames, last, opened, signedIn, say, choose } = twoTools(t, { onReceive: (frame, emit) => {
      if (frame.type === 'withdraw') emit({ type: 'waiting', id: frame.id, withdrawn: true })
      if (frame.type === 'send') emit(frame.text === 'later' && engines.length === 1 ? { type: 'waiting', id: 'w', text: frame.text } : { type: 'start', text: frame.text })
    } })
    execFileSync('git', ['init', '-q', root])
    await say('one')
    await say('later')
    await choose('codex')
    if (!usable) signedIn.delete('codex')
    emit({ type: 'answer', text: 'done' })
    assert.equal(received.at(-1).type, 'withdraw', 'before the engine takes it for its next turn')
    for (let n = 0; frames().filter(({ type, text }) => type === 'start' && text === 'later').length === 0; n++) {
      assert.ok(n < 200, JSON.stringify(frames()))
      await settled()
    }
    await settled()
    assert.deepEqual(opened().map(({ provider }) => provider), usable ? ['claude', 'codex'] : ['claude'])
    if (usable) return
    const refused = frames().at(-1)
    assert.deepEqual([refused.type, refused.error], ['answer', true])
    assert.match(refused.text, /codex.*(not signed in|로그인되어 있지)/)
    assert.equal((await (await openConversation(root, last(), { keepId: true })).read(last())).turns.at(-1).request, 'later')
  })
}

// A turn of Claude is over while a message with photos waits, and Codex was chosen meanwhile.
async function photosForCodex(t, options) {
  const given = { entries: [{ id: 'p', text: 'look', images: [{ mediaType: 'image/png' }] }], images: ['staged'] }
  const room = twoTools(t, options), { rooms, id, last, engines, emit, say, choose } = room
  await say('one')
  photoWaits(emit)
  engines[0].given = given
  await choose('codex')
  const asks = room.log.at(-1)[1].mayDeliver
  const until = async found => {
    for (let n = 0; !found(); n++) {
      assert.ok(n < 200, JSON.stringify(room.frames()))
      await settled()
    }
  }
  return { ...room, given, asks, until, photos: conversation => rooms.waiting(id, conversation ?? last(), 'p'),
    answer: async () => { emit({ type: 'answer', text: 'done' }); return asks() } }
}

test('what waits with photos goes to the tool chosen meanwhile with them, once its engine is open', async t => {
  let open
  const { id, rooms, engines, received, frames, opened, given, answer, until, photos } = await photosForCodex(t, {
    onOpen: ({ provider }) => provider === 'codex' ? new Promise(resolve => { open = resolve }) : undefined })
  assert.equal(await answer(), false)
  await until(() => open)
  // Until then it is where it was: it can be read there, and nothing says that it left.
  const before = frames()
  assert.equal(await photos(), given.entries[0])
  assert.deepEqual([received.map(({ type }) => type), engines[0].disposed, before.at(-1).type], [['send'], false, 'answer'])
  open()
  await until(() => engines[1].carried)
  assert.deepEqual([opened().map(({ provider }) => provider), engines[1].carried, engines.map(({ disposed }) => disposed)], [['claude', 'codex'], given, [true, false]])
  assert.deepEqual(frames().slice(before.length).map(({ type }) => type), ['ready', 'start'])
  assert.equal(rooms.state(id), 'working')
  await assert.rejects(photos(), { statusCode: 404 })
  await assert.rejects(photos('00000000-0000-4000-8000-000000000000'), { statusCode: 404 })
})

for (const how of ['cannot run', 'does not open']) {
  test(`what waits with photos keeps waiting with them and the reason when the chosen tool ${how}`, async t => {
    const { id, rooms, engines, received, frames, signedIn, given, say, choose, answer, until, photos } = await photosForCodex(t, {
      onOpen: ({ provider, emit }) => {
        if (provider !== 'codex') return
        emit({ type: 'ready', conversation: 'c1' })
        throw new Error('no start')
      } })
    if (how === 'cannot run') signedIn.delete('codex')
    assert.equal(await answer(), false)
    await until(() => frames().at(-1).type === 'notice')
    assert.match(frames().at(-1).text, how === 'cannot run' ? /codex.*(not signed in|로그인되어 있지)/ : /^no start\n\n.*stays here with its photos/s)
    assert.deepEqual([received.map(({ type }) => type), engines[0].disposed, rooms.state(id), await photos()], [['send'], false, 'idle', given.entries[0]])
    assert.deepEqual(frames().filter(({ type }) => ['ready', 'fatal'].includes(type)).length, 1)
    // The tool it waits in is chosen again: the next message reaches it.
    await choose('claude')
    await say('two')
    assert.equal(received.at(-1).text, 'two')
  })
}

test('what waits with photos stays while a turn that began before the new engine opened works, and asks again after another choice', async t => {
  for (const what of ['turn', 'choice', 'withdrawn', 'closed']) {
    let open
    const { id, rooms, engines, choose, answer, until } = await photosForCodex(t, {
      onOpen: ({ provider }) => provider === 'codex' ? new Promise(resolve => { open = resolve }) : undefined })
    await answer()
    await until(() => open)
    if (what === 'turn') engines[0].emit({ type: 'start', text: '/status' })
    if (what === 'choice') await choose('claude')
    if (what === 'withdrawn') engines[0].emit({ type: 'waiting', id: 'p', withdrawn: true })
    if (what === 'closed') await rooms.close(id)
    open()
    await until(() => engines[1].disposed)
    await settled()
    assert.deepEqual([engines[0].disposed, engines[0].carried, engines[1].carried], [what === 'closed', what === 'choice' ? 'asked again' : undefined, undefined], what)
  }
})

test('what still waits is kept with the reason when the project has no GUSTA for the chosen tool, and only a trusted device reads the tool', async t => {
  const { id, root, context, engines, emit, frames, last, say, choose } = twoTools(t, { onReceive: (frame, emit) => {
    if (frame.type === 'withdraw') emit({ type: 'waiting', id: frame.id, withdrawn: true })
    if (frame.type === 'send') emit(frame.text === 'later' ? { type: 'waiting', id: 'w', text: frame.text } : { type: 'start', text: frame.text })
  } })
  execFileSync('git', ['init', '-q', root])
  await say('one')
  await say('later')
  await choose('codex')
  rmSync(path.join(root, '.agents'), { recursive: true })
  emit({ type: 'answer', text: 'done' })
  for (let n = 0; frames().filter(({ type }) => type === 'answer').length < 2; n++) {
    assert.ok(n < 200, JSON.stringify(frames()))
    await settled()
  }
  await settled()
  assert.equal(engines.length, 1)
  assert.match(frames().at(-2).text, /Install GUSTA for codex/)
  const grant = { id: 's', projects: new Set([id]), lobby: false }
  const outside = context.journal.since(0, [`room:${id}`]).map(event => filterEvent(event, grant)).filter(event => event?.kind === 'frame').map(({ data }) => data)
  assert.doesNotMatch(JSON.stringify(outside), /codex|Install GUSTA/)
  assert.deepEqual(outside.slice(-2).map(({ type, text }) => [type, text.slice(0, 18)]), [['start', 'later'], ['answer', 'GUSTA is not ready']])
  assert.equal((await (await openConversation(root, last(), { keepId: true })).read(last())).turns.at(-1).request, 'later')
})

test('a chosen tool at its limit or signed out refuses the message with the reason, and no other tool runs', async t => {
  const { id, root, rooms, received, engines, signedIn, frames, emit, say, choose } = twoTools(t)
  execFileSync('git', ['init', '-q', root])
  await choose('codex')
  signedIn.delete('codex')
  await assert.rejects(say('hi'), { statusCode: 409, message: /codex.*(not signed in|로그인되어 있지)/, data: { state: 'idle', status: '' } })
  await assert.rejects(rooms.receive(id, { type: 'attach', index: 0, mediaType: 'image/png', data: 'AA==' }), { statusCode: 409 })
  assert.deepEqual([engines.length, received.length, frames()], [0, 0, []])
  assert.deepEqual((({ choice, tool, tools }) => ({ choice, tool, tools }))(await rooms.model(id)), { choice: { tool: 'codex' }, tool: 'codex', tools: toolStates({ codex: 'signed-out' }, ALL_KITS) })
  signedIn.add('codex')
  await say('hi')
  emit({ type: 'answer', text: 'done' })
  await recordLimit(await limitsRuntime(root), { kind: 'usage-limit', tool: 'codex', account: 'default' })
  await assert.rejects(say('again'), { statusCode: 409, message: /codex.*(usage limit|사용량 한도)/ })
  assert.deepEqual([engines.length, received.length], [1, 1])
  await choose(null)
  await say('again')
  assert.equal(engines.length, 2, 'automatic goes on with the tool of the setting')
})

const labelsOf = tool => ['default', ...accounts().filter(entry => entry.tool === tool).map(({ label }) => label)]

test('automatic leaves a tool whose accounts are all at their limit, returns after the reset, and stays where no other tool can run', async t => {
  const { id, root, rooms, received, engines, signedIn, emit, opened, say } = twoTools(t)
  execFileSync('git', ['init', '-q', root])
  const runtime = await limitsRuntime(root), providers = () => opened().map(({ provider }) => provider)
  // Every account that the machine of the test has.
  const full = async (percent, tool = 'claude') => {
    for (const account of labelsOf(tool)) await recordUsage(runtime, { tool, account, percent, resetAt: new Date(Date.now() + 3600000).toISOString() })
  }
  const turn = async text => { await say(text); emit({ type: 'answer', text: 'done' }) }
  await turn('one')
  await full(100)
  signedIn.delete('codex')
  await turn('two')
  assert.deepEqual(providers(), ['claude'], 'a signed-out tool is no way on')
  signedIn.add('codex')
  await turn('three')
  await turn('four')
  assert.deepEqual([providers(), (await rooms.model(id)).tool], [['claude', 'codex'], 'codex'])
  assert.equal(new Set(opened().map(({ conversation }) => conversation)).size, 1)
  assert.deepEqual(engines.map(({ disposed }) => disposed), [true, false])
  await full(10)
  await full(100, 'codex')
  await turn('five')
  assert.deepEqual(providers(), ['claude', 'codex', 'claude'], 'the current tool is at its limit')
  await full(100)
  await full(100, 'codex')
  await turn('six')
  assert.deepEqual([providers().length, received.at(-1).text], [3, 'six'], 'the tool itself says when its limit ends')
})

// A room of two tools whose stored paces a test sets, in percent a day, by a weekly window that resets in five days.
async function pacedTools(t, options) {
  const asked = [], room = twoTools(t, options), day = 86400000
  const { accountSignIn } = room.context.deps
  room.context.deps.accountSignIn = (...args) => { asked.push(args[0]); return accountSignIn(...args) }
  execFileSync('git', ['init', '-q', room.root])
  const runtime = await limitsRuntime(room.root)
  return { ...room, asked, providers: () => room.opened().map(({ provider }) => provider),
    turn: async text => { await room.say(text); room.emit({ type: 'answer', text: 'done' }) },
    record: async (paces, { directory = runtime, at } = {}) => {
      const resetAt = new Date(Date.now() + 5 * day).toISOString()
      for (const [tool, pace] of Object.entries(paces)) for (const account of labelsOf(tool)) {
        await recordUsage(directory, { tool, account, at, percent: 100 - pace * 5, resetAt, windows: [{ spanMs: 7 * day, percent: 100 - pace * 5, resetAt }] })
      }
    } }
}

test('a new automatic conversation takes the highest score, stays within the keeping factor and asks only what scores above its tool', async t => {
  const { id, rooms, opened, providers, asked, signedIn, turn, record } = await pacedTools(t)
    // The setting names claude: 1.1 x 1.0 at 14 a day against 1.086 at 18.
  await record({ claude: 14, codex: 18 })
  await turn('one')
  assert.deepEqual([providers(), new Set(asked)], [['claude'], new Set(['claude'])])
  // 1.21 x 0.871 at 8 against 1.043 at 16.
  await record({ claude: 8, codex: 16 })
  asked.length = 0
  await turn('two')
  assert.deepEqual([providers(), new Set(asked)], [['claude'], new Set(['claude'])], 'codex scores below and is not asked')
  await record({ codex: 20 })
  signedIn.delete('codex')
  await turn('three')
  assert.deepEqual(providers(), ['claude'], 'a signed-out tool drops out before the score')
  signedIn.add('codex')
  await turn('four')
  assert.deepEqual([providers(), (await rooms.model(id)).tool], [['claude', 'codex'], 'codex'])
  // Keeping and the setting weigh alike, so claude needs more usage left.
  await record({ claude: 14, codex: 14 })
  await turn('five')
  assert.equal(providers().length, 2)
  await record({ claude: 16 })
  await turn('six')
  assert.deepEqual(providers(), ['claude', 'codex', 'claude'])
  assert.equal(new Set(opened().map(({ conversation }) => conversation)).size, 1)
})

test('the tool of an automatic conversation, the one of the setting too, is kept over a restart of the server', async t => {
  const { id, rooms, restart, root, providers, turn, record } = await pacedTools(t)
  await turn('one')
  assert.equal(providers()[0], 'claude', 'without figures and a ranking the setting names the tool')
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: codex\n- agents: codex,claude\n')
  await rooms.dispose()
  assert.equal((await (await restart()).model(id)).tool, 'claude')
  await record({ claude: 14, codex: 16 })
  assert.equal((await (await restart()).model(id)).tool, 'codex')
})

test('the orchestrator setting does not decide alone, and the ranking counts', async t => {
  const { context, providers, turn } = await pacedTools(t)
  context.deps.readStrengths = async () => ({ ranking: { scores: { orchestrate: { 'fable@5.2': 80, 'astra@6.3': 100 } } } })
  await turn('one')
  assert.deepEqual(providers(), ['codex'])
})

test('with the two users automatic goes by the later of the figures of the server and of the project', { skip: process.platform === 'win32' }, async t => {
  let readable = true
  const { options } = projectUser(t, { projectLimits: async root => { if (!readable) throw new Error('no answer'); return projectLimits(root) } })
  const { opened, providers, turn, record } = await pacedTools(t, options)
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString()
  await record({ claude: 14, codex: 14 }, { at: at(50) })
  await turn('one')
  const directory = opened()[0].limitsDirectory
  await record({ claude: 14, codex: 14 }, { directory, at: at(40) })
  // A delegated session writes the project's record alone.
  await record({ claude: 5 }, { at: at(30) })
  await turn('two')
  assert.deepEqual(providers(), ['claude', 'codex'])
  await record({ claude: 18 }, { directory, at: at(20) })
  await turn('three')
  assert.deepEqual(providers(), ['claude', 'codex', 'claude'], 'the older figure of the project does not count')
  await record({ claude: 5 }, { at: at(10) })
  readable = false
  await turn('four')
  assert.equal(providers().length, 3, 'the figures of the server stand without an answer of the project')
  readable = true
  await turn('five')
  assert.equal(providers().at(-1), 'codex')
})

test('with the two users the engine takes the account that the room moved for, by the same figures', { skip: process.platform === 'win32' }, async t => {
  const config = mkdtempSync(path.join(os.tmpdir(), 'gusta-config-')), before = process.env.XDG_CONFIG_HOME
  t.after(() => {
    before === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = before
    rmSync(config, { recursive: true, force: true })
  })
  process.env.XDG_CONFIG_HOME = config
  await addAccount('agy', 'team', { place: null })
  const { root, opened, providers, turn, record } = await pacedTools(t, projectUser(t, {}, ['agy']).options)
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude,agy\n')
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString()
  await record({ claude: 14 }, { at: at(50) })
  await turn('one')
  const directory = opened()[0].limitsDirectory, resetAt = new Date(Date.now() + 5 * 86400000).toISOString()
  const figure = (place, account, percent, minutes) => recordUsage(place, { tool: 'agy', account, percent, resetAt, at: at(minutes),
    windows: [{ spanMs: 7 * 86400000, percent, resetAt }] })
  // By the server's record the default account comes first. The project's says that it is full now.
  await record({ claude: 14 }, { directory, at: at(40) })
  await figure(directory, 'default', 10, 40)
  await figure(directory, 'team', 30, 40)
  const runtime = await limitsRuntime(root)
  await record({ claude: 5 }, { at: at(30) })
  await figure(runtime, 'default', 100, 30)
  await turn('two')
  assert.deepEqual(providers(), ['claude', 'agy'])
  const { provider, targetRoot, env, limitsDirectory, storedLimits, launcher } = opened().at(-1), started = []
  const chat = embeddedChat({ root: targetRoot, project: root, env, orchestrator: provider, limitsDirectory, storedLimits, effortChoice: async () => null,
    launcher: { ...launcher, prepare: async ({ tool, account }) => { started.push([tool, account]); throw new Error('no process in this test') } } })
  await assert.rejects(chat.turn('Go', new AbortController().signal), /no process/)
  assert.deepEqual(started, [['agy', 'team']])
})

test('a conversation keeps its tool after a stop and after its engine ended, until the owner sets it to automatic again', async t => {
  const { id, rooms, engines, emit, providers, say, turn, choose, record } = await pacedTools(t)
  await record({ claude: 5, codex: 14 })
  await say('one')
  await record({ claude: 14 })
  await rooms.receive(id, { type: 'interrupt' })
  emit({ type: 'answer', text: 'stopped', error: true })
  await turn('after the stop')
  assert.deepEqual(providers(), ['codex'])
  emit({ type: 'fatal', text: 'ended' })
  await turn('two')
  assert.deepEqual([providers(), engines[0].disposed], [['codex', 'codex'], true])
  await choose(null)
  await turn('three')
  assert.equal(providers().at(-1), 'claude')
})

test('an engine opened for a chosen tool that automatic takes too counts as the tool of the conversation', async t => {
  const { providers, turn, choose, record } = await pacedTools(t)
  await record({ claude: 5, codex: 14 })
  await choose('codex')
  await turn('one')
  await choose(null)
  await turn('two')
  await record({ claude: 8 })
  await turn('three')
  assert.deepEqual(providers(), ['codex'])
})

test('a new engine that does not open leaves the conversation on its tool', async t => {
  let fails = true
  const { say, providers, turn, record } = await pacedTools(t, { onOpen: ({ provider }) => { if (provider === 'codex' && fails) throw new Error('no start') } })
  await record({ claude: 14, codex: 14 })
  await turn('one')
  await record({ claude: 5 })
  await assert.rejects(say('two'), /no start/)
  fails = false
  await record({ claude: 8 })
  await turn('three')
  assert.deepEqual(providers(), ['claude', 'codex', 'claude'])
})

test('a turn, a run and an open proposal keep their engine when another tool scores higher', async t => {
  const { engines, emit, say, providers, record } = await pacedTools(t)
  await record({ claude: 14, codex: 14 })
  await say('one')
  await record({ claude: 5 })
  await say('passed on')
  emit({ type: 'answer', text: 'done' })
  emit({ type: 'run', state: 'working', status: null })
  await say('how far')
  emit({ type: 'answer', text: 'plan', approval: { id: 'a' } })
  emit({ type: 'run', state: 'ended', summary: null })
  await say('wait')
  assert.equal(engines.length, 1)
  emit({ type: 'answer', text: 'done', approval: null })
  await say('go on')
  assert.deepEqual(providers(), ['claude', 'codex'])
})

for (const photos of [false, true]) {
  test(`what waits ${photos ? 'with' : 'without'} photos goes to the tool with room`, async t => {
    const given = { entries: [{ id: 'p', text: 'look', images: [{ mediaType: 'image/png' }] }], images: ['staged'] }
    const { log, engines, received, frames, emit, say, providers, record } = await pacedTools(t, { onReceive: (frame, emit) =>
      emit(frame.type === 'withdraw' ? { type: 'waiting', id: frame.id, withdrawn: true } : { type: 'start', text: frame.text }) })
    await record({ claude: 14, codex: 14 })
    await say('one')
    if (photos) photoWaits(emit)
    else emit({ type: 'waiting', id: 'w', text: 'look' })
    engines[0].given = given
    await record({ claude: 5 })
    emit({ type: 'answer', text: 'done' })
    assert.equal(await log.at(-1)[1].mayDeliver(), false)
    for (let n = 0; photos ? !engines[1]?.carried : received.at(-1).text !== 'look'; n++) {
      assert.ok(n < 200, JSON.stringify(frames()))
      await settled()
    }
    assert.deepEqual([providers(), engines.map(({ disposed }) => disposed)], [['claude', 'codex'], [true, false]])
    if (photos) assert.equal(engines[1].carried, given)
    // It was remembered as the engine took over.
    emit({ type: 'answer', text: 'done' })
    await record({ claude: 8 })
    await say('next')
    assert.equal(providers().length, 2)
  })
}

test('an orchestrator setting outside the policy gives way to the first signed-in tool of the policy', async t => {
  const { root, providers, turn } = await pacedTools(t)
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: codex\n')
  await turn('one')
  assert.deepEqual(providers(), ['codex'])
})

test('automatic passes over a tool that the project has no GUSTA for', async t => {
  const { root, opened, emit, say } = twoTools(t)
  execFileSync('git', ['init', '-q', root])
  rmSync(path.join(root, '.agents'), { recursive: true })
  for (const account of labelsOf('claude')) await recordLimit(await limitsRuntime(root), { kind: 'usage-limit', tool: 'claude', account })
  await say('one')
  emit({ type: 'answer', text: 'done' })
  assert.deepEqual(opened().map(({ provider }) => provider), ['claude'])
})

test('automatic never moves to a tool that is not installed', async t => {
  const { root, answers, signedIn, asked, providers, turn, record } = await pacedTools(t)
  signedIn.delete('codex')
  answers.codex = 'not-installed'
  const runtime = await limitsRuntime(root), hour = 3600000, day = 24 * hour
  // The room asks for the missing tool each time, so the figures alone would have moved the conversation.
  const stays = async (name, prepare) => {
    await record({ codex: 20 })
    await prepare()
    asked.length = 0
    await turn(name)
    assert.deepEqual([providers(), asked.includes('codex')], [['claude'], true], name)
  }
  await stays('a new conversation under the least room a day', () => record({ claude: 2 }))
  await stays('under the least room a day', () => record({ claude: 2 }))
  await stays('at 90% of its five-hour window', async () => {
    const fiveHours = new Date(Date.now() + 4 * hour).toISOString(), week = new Date(Date.now() + 5 * day).toISOString()
    for (const account of labelsOf('claude')) await recordUsage(runtime, { tool: 'claude', account, percent: 10, resetAt: week,
      windows: [{ spanMs: 5 * hour, percent: 92, resetAt: fiveHours }, { spanMs: 7 * day, percent: 10, resetAt: week }] })
  })
  await stays('past the switch rule', async () => {
    const policy = 'Claude first, over 60% the other one'
    writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: claude\n- agents: ${policy}\n- agents-route: ${formatRoute({ tools: ['claude', 'codex'], switchAt: 60 }, policy)}\n`)
    await record({ claude: 7.5 })
  })
  // Installed since, it takes the conversation.
  delete answers.codex
  signedIn.add('codex')
  await turn('installed')
  assert.deepEqual(providers(), ['claude', 'codex'])
})

test('a conversation whose stored tool is not installed goes on with an installed one, also after a restart', async t => {
  for (const restarted of [false, true]) {
    const { id, answers, signedIn, restart, rooms, emit, last, providers, turn, record } = await pacedTools(t)
    await record({ claude: 2, codex: 20 })
    await turn('one')
    assert.deepEqual(providers(), ['codex'])
    const conversation = last()
    signedIn.delete('codex')
    answers.codex = 'not-installed'
    if (restarted) {
      await rooms.dispose()
      const again = await restart()
      await again.receive(id, { type: 'send', text: 'two', conversation })
      emit({ type: 'answer', text: 'done' })
      assert.equal((await again.model(id)).tool, 'claude')
    } else await turn('two')
    assert.deepEqual([providers(), last()], [['codex', 'claude'], conversation], `restarted: ${restarted}`)
  }
})

test('a tool that does not say whether it is signed in runs on, and a chosen or an only tool that is not installed is not replaced', async t => {
  const silent = await pacedTools(t)
  silent.signedIn.delete('claude')
  silent.answers.claude = null
  await silent.record({ claude: 14, codex: 14 })
  await silent.turn('one')
  await silent.turn('two')
  assert.deepEqual(silent.providers(), ['claude'])

  const chosen = await pacedTools(t)
  await chosen.choose('codex')
  chosen.signedIn.delete('codex')
  chosen.answers.codex = 'not-installed'
  await chosen.turn('one')
  assert.deepEqual(chosen.providers(), ['codex'], 'its turn shows what is wrong')

  // Nothing can run: the signed-out tool that is installed comes before the one of the setting.
  const none = await pacedTools(t)
  none.signedIn.clear()
  none.answers.claude = 'not-installed'
  await none.turn('one')
  assert.deepEqual(none.providers(), ['codex'])
  none.answers.codex = 'not-installed'
  const neither = await pacedTools(t)
  neither.signedIn.clear()
  Object.assign(neither.answers, none.answers)
  await neither.turn('one')
  assert.deepEqual(neither.providers(), ['claude'])
})

test('a full group of models refuses the message of a chosen tool only when the model of the turn is in that group', async t => {
  const { id, root, rooms, received, emit, say, choose } = twoTools(t, {}, { claude: ['opus'], agy: ['gemini-neon', 'claude-opus-5-5'] })
  execFileSync('git', ['init', '-q', root])
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude,agy\n')
  await choose('agy')
  const runtime = await limitsRuntime(root), resetAt = new Date(Date.now() + 3600000).toISOString()
  const full = (own, group) => recordUsage(runtime, { tool: 'agy', percent: own, resetAt, groups: [{ id: '3p', percent: group, resetAt }] })
  const taken = async model => {
    await rooms.chooseModel(id, { tool: 'agy', model })
    const before = received.length
    await say('hi').then(() => emit({ type: 'answer', text: 'done' }), error => {
      assert.equal(error.statusCode, 409)
      assert.match(error.message, /agy.*(usage limit|사용량 한도).*\d\d:\d\d/)
    })
    return received.length > before
  }
  const all = async () => [await taken('claude-opus-5-5'), await taken('gemini-neon'), await taken(null)]
  await full(100, 0)
  assert.deepEqual(await all(), [true, false, false])
  await full(0, 100)
  assert.deepEqual(await all(), [false, true, true])
})

test('a room lists the tool that is not signed in for rooms and one the policy drops, and refuses both', { skip: process.platform === 'win32' }, async t => {
  const { options, own, probes } = projectUser(t)
  const { id, root, rooms, say, choose } = twoTools(t, options)
  const listed = async () => (await rooms.model(id)).tools
  assert.deepEqual(await listed(), toolStates({ agy: 'signed-out-in-rooms' }, ALL_KITS))
  assert.equal(probes.length, 1, 'one look asks once')
  await assert.rejects(choose('agy'), error => {
    assert.match(error.message, /not signed in for rooms.*accounts view|작업방용으로 로그인.*계정 화면/)
    assert.doesNotMatch(error.message, /not installed|설치/)
    return error.statusCode === 409 && error.data.reason === 'signed-out-in-rooms'
  })
  await choose('codex')
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n')
  assert.deepEqual(await listed(), toolStates({ agy: 'signed-out-in-rooms', codex: 'not-allowed' }, ALL_KITS))
  await assert.rejects(say('hi'), { statusCode: 409, message: /agents.*codex|codex.*agents/ })
  // Signed in for rooms alone: the lobby's own state of the tool does not count.
  own.push('agy')
  assert.deepEqual(await listed(), toolStates({ agy: 'not-allowed', codex: 'not-allowed' }, ALL_KITS))
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude,agy\n')
  assert.deepEqual(await listed(), toolStates({ agy: null, codex: 'not-allowed' }, ALL_KITS))
  await choose('agy')
  own.pop()
  await assert.rejects(say('hi'), { statusCode: 409, message: /agy.*(not signed in for rooms|작업방용으로 로그인)/ })
})

test('what waits on its way to the tool chosen meanwhile holds a move, and a stop then keeps it', async t => {
  let open
  const { id, context, rooms, restart, frames, emit, say, choose, last } = twoTools(t, {
    onReceive: (frame, emit) => emit(frame.type === 'withdraw' ? { type: 'waiting', id: frame.id, withdrawn: true } : { type: 'start', text: frame.text }),
    onOpen: ({ provider }) => provider === 'codex' && !open ? new Promise(resolve => { open = resolve }) : undefined })
  await say('one')
  emit({ type: 'waiting', id: 'w', text: 'later' })
  await choose('codex')
  emit({ type: 'answer', text: 'done' })
  for (let n = 0; !open; n++) {
    assert.ok(n < 100, JSON.stringify(frames()))
    await settled()
  }
  assert.deepEqual(rooms.answering().map(({ conversation }) => conversation), [last()])
  const stopped = rooms.dispose()
  open()
  await stopped
  const kept = JSON.parse(readFileSync(waitingFile(context.env, 'rooms'), 'utf8'))
  assert.deepEqual(kept[`${id}/${last()}`].map(({ text }) => text), ['later'])
  await (await restart()).deliverKept()
  assert.deepEqual([frames().at(-1).type, frames().at(-1).text], ['start', 'later'])
})

test('the real engine of the chosen tool continues from the saved history in a new session', { skip: process.platform === 'win32' }, async t => {
  const { root, context, last, frames, say, choose } = twoTools(t, { engine: editorChat })
  execFileSync('git', ['init', '-q', root])
  const bin = path.join(context.root, 'bin'), log = path.join(bin, 'log')
  const events = { claude: [{ type: 'result', subtype: 'success', session_id: 's1', result: 'hi' }],
    codex: [{ type: 'thread.started', thread_id: 's2' }, { type: 'item.completed', item: { type: 'agent_message', text: 'hi' } }, { type: 'turn.completed' }] }
  mkdirSync(bin)
  for (const [tool, lines] of Object.entries(events)) {
    writeFileSync(path.join(bin, tool), `#!${process.execPath}
const { appendFileSync } = require('node:fs')
let input = ''
const end = () => {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ tool: '${tool}', text: process.argv.slice(2).join(' ') + input }) + '\\n')
  console.log(${JSON.stringify(lines.map(line => JSON.stringify(line)).join('\n'))})
  process.exit()
}
process.stdin.on('data', data => { input += data; if (input.endsWith('\\n')) end() }).on('end', end)
`, { mode: 0o755 })
  }
  context.env.PATH = bin + path.delimiter + process.env.PATH
  const ask = async text => {
    const count = () => frames().filter(({ type }) => type === 'answer').length, before = count()
    await say(text)
    for (let n = 0; count() === before; n++) {
      assert.ok(n < 400, 'no answer')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(frames().findLast(({ type }) => type === 'answer').error, false, JSON.stringify(frames().at(-1)))
  }
  await ask('add login')
  const conversation = last()
  await choose('codex')
  await ask('go on')
  // Without the sign-in checks of the account chooser, which are no turns.
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(({ text }) => !text.startsWith('auth status'))
  assert.deepEqual(calls.map(({ tool }) => tool), ['claude', 'codex'])
  assert.match(calls[1].text, /add login/)
  assert.doesNotMatch(calls[1].text, /resume/)
  assert.equal(last(), conversation)
})

test('each room of the list has the time of its last chat, and null where the saved ones cannot be read', async t => {
  const { id, root, context, rooms } = setup(t)
  const [project] = await context.services.projects.list()
  // Its folder is not there, so its conversations cannot be read.
  const gone = { id: 'gone', name: 'gone', root: path.join(root, '..', 'gone') }
  context.services.projects.list = async () => [project, gone]
  context.services.projects.find = async key => [project, gone].find(entry => entry.id === key || entry.name === key)
  const chats = async () => (await rooms.list()).map(entry => [entry.id, entry.lastChat])
  assert.deepEqual(await chats(), [[id, null], ['gone', null]])

  const history = { id: randomUUID(), provider: 'claude', request: 'hi', answer: 'yes' }
  await (await openConversation(root)).append({ user: 'hi', answer: 'yes', provider: 'claude', history })
  const [saved] = (await (await openConversation(root)).list()).conversations
  assert.equal(new Date(saved.at).toISOString(), saved.at)
  assert.deepEqual(await chats(), [[id, saved.at], ['gone', null]])
})

test('a workspace that does not fit takes GUSTA after it did not move, and a refusal names the files', async t => {
  const calls = []
  let answer, folder
  const workspaces = { ...plainFolders,
    followLand: async () => { calls.push('followLand'); return false },
    takeKit: async () => {
      calls.push('takeKit')
      if (answer.commit) lockKit(folder)
      return answer
    } }
  const { id, root, context, rooms, restart, emit } = setup(t)
  Object.assign(context.deps, { workspaces, resumesAnywhere: [] })
  await rooms.receive(id, { type: 'send', text: 'one' })
  const { id: b } = await startOver(context, rooms, id)
  ;({ folder } = await plainFolders.openWorkspace(root, b))
  await rooms.dispose()
  cutIn(context, id, b, { tool: 'claude', id: 'earlier' })
  const service = await restart(), say = external => service.receive(id, { type: 'send', text: 'hi', conversation: b }, { external })
  await say()
  emit({ type: 'answer', text: 'done' })
  lockKit(folder, '0.0.1')
  calls.length = 0

  answer = { refused: 'changed', files: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'] }
  const plain = { state: 'idle', status: '' }
  await assert.rejects(say(), { statusCode: 409, data: plain, message: /changed there: a\.md, b\.md, c\.md and 2 more\. .*commit them.*merge the land branch/ })
  await assert.rejects(say(true), { statusCode: 409, message: /^GUSTA is not ready in the folder of this conversation\. Prepare it from a trusted device, then send the message again\.$/ })
  assert.deepEqual(calls, ['followLand', 'takeKit', 'followLand', 'takeKit'])
  answer = { refused: 'failed', detail: 'fatal: no' }
  await assert.rejects(say(), { statusCode: 409, data: plain, message: /could not be taken from the land branch: fatal: no/ })
  answer = false
  await assert.rejects(say(), { statusCode: 409, data: plain, message: /land branch has none that this work folder can take/ })
  // Without GUSTA for the tool there, and none from the land branch: the project lacks it, and the install is the step.
  const skill = path.join(folder, '.claude/skills/gusta')
  rmSync(skill, { recursive: true })
  for (const [version, found] of [['0.0.1', /GUSTA 0\.0\.1, which is older than the server's/], [undefined, /work folder of this conversation has no GUSTA for claude\./]]) {
    lockKit(folder, version)
    await assert.rejects(say(), error => {
      assert.deepEqual([error.statusCode, error.data], [409, { ...plain, reason: 'tool-kit', tool: 'claude' }])
      assert.match(error.message, found)
      assert.match(error.message, /Install GUSTA for claude, or choose another tool/)
      assert.doesNotMatch(error.message, /land branch/)
      return true
    })
    await assert.rejects(say(true), { statusCode: 409, data: plain, message: /^GUSTA is not ready/ })
  }
  // After the install the workspace takes the files from the land branch.
  lockKit(folder, '0.0.1')
  mkdirSync(skill, { recursive: true })
  writeFileSync(path.join(skill, 'SKILL.md'), '')
  answer = { commit: 'c' }
  assert.equal((await say()).state, 'working')
})

test('the rooms tell each turn and each stored run of every project, also of a room that is not open, and nothing when none works', async t => {
  const { engine } = keepingEngine()
  const { id, context, rooms, restart, last } = setup(t, { engine })
  const project = { id, name: 'app' }
  assert.deepEqual(await rooms.working(), [])
  await rooms.receive(id, { type: 'send', text: 'one' })
  const a = last()
  assert.deepEqual(await rooms.working(), [{ kind: 'turn', project, conversation: a }])
  await rooms.receive(id, { type: 'interrupt' })
  for (let n = 0; (await rooms.working()).length; n++) { assert.ok(n < 100); await settled() }
  context.deps.openConversation = async () => ({ runs: async conversation => conversation === a ? { tag: 'x', works: [] } : null })
  assert.deepEqual(await rooms.working(), [{ kind: 'run', project, conversation: a }])
  await rooms.dispose()
  assert.deepEqual(await (await restart()).working(), [{ kind: 'run', project, conversation: a }])
})

test('during an update of the agent tools a room keeps a message, an approval and a command, and each goes on by itself after it', async t => {
  const { turns, engine: keeping } = keepingEngine(), got = [], emits = new Map()
  const engine = async options => {
    emits.set(options.conversation, options.emit)
    const made = await keeping(options)
    return { ...made, receive: frame => { got.push(frame.type); return made.receive(frame) } }
  }
  const { id, context, rooms, frames, last } = setup(t, { engine })
  let held = false
  context.services.owner = { paused: () => held, holding: name => held && name === 'tools' }
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.receive(id, { type: 'interrupt' })
  const a = last()
  // The turn left a proposal open.
  emits.get(a)({ type: 'answer', text: 'A plan', error: false, approval: { id: 'p1', action: 'work' }, canShare: false })
  const { id: b } = await startOver(context, rooms, id)
  held = true
  await rooms.receive(id, { type: 'decision', id: 'p1', approve: true, conversation: a })
  await rooms.receive(id, { type: 'send', text: '/yammy go', conversation: b })
  await rooms.receive(id, { type: 'send', text: 'a message', conversation: a })
  assert.deepEqual([turns.length, got.includes('decision'), waits(frames(a)).length, await rooms.working()], [1, false, 1, []])
  held = false
  await rooms.deliverKept()
  for (let n = 0; turns.length < 3; n++) { assert.ok(n < 100, JSON.stringify(frames())); await settled() }
  assert.equal(got.filter(type => type === 'decision').length, 1)
  assert.deepEqual(turns.slice(1).map(({ conversation, texts }) => [conversation, texts]).sort(([, [one]], [, [two]]) => one.localeCompare(two)), [[b, ['/yammy go']], [a, ['a message']]])
})

// As the real engine: a command into a turn that works is refused with a notice and is gone.
function refusingEngine() {
  const { turns, engine: keeping } = keepingEngine(), refused = []
  async function engine(options) {
    let works = false
    const made = await keeping({ ...options, emit(frame) {
      if (frame.type === 'start') works = true
      if (frame.type === 'answer') works = false
      options.emit(frame)
    } })
    return { ...made, async receive(frame) {
      if (frame.type === 'send' && frame.text.startsWith('/') && works) {
        refused.push(frame.text)
        return options.emit({ type: 'notice', text: 'Commands cannot wait.' })
      }
      return made.receive(frame)
    } }
  }
  return { turns, refused, engine }
}

test('commands that waited for the agent tools outlast a restart and a move, and each reaches its conversation only after the turn before it', async t => {
  const { turns, refused, engine } = refusingEngine()
  const { id, context, rooms, restart, last } = setup(t, { engine })
  const owner = context.services.owner = { tools: true, move: false, paused: () => owner.tools || owner.move, holding: name => owner.tools && name === 'tools' }
  await rooms.receive(id, { type: 'send', text: '/yammy one' })
  const a = last()
  await rooms.receive(id, { type: 'send', text: '/yammy two', conversation: a })
  // The owner's move begins before the update has ended, and restarts the server.
  owner.move = true
  owner.tools = false
  await rooms.deliverKept()
  assert.equal(turns.length, 0)
  await rooms.dispose()
  const again = await restart()
  owner.move = false
  await again.deliverKept()
  assert.deepEqual(turns.map(({ texts }) => texts), [['/yammy one']])
  await again.receive(id, { type: 'interrupt', conversation: a })
  for (let n = 0; turns.length < 2; n++) { assert.ok(n < 100); await settled() }
  assert.deepEqual([turns.map(({ conversation, texts }) => [conversation, texts]), refused], [[[a, ['/yammy one']], [a, ['/yammy two']]], []])
  // Nothing is given twice.
  await again.receive(id, { type: 'interrupt', conversation: a })
  await again.deliverKept()
  await again.dispose()
  await (await restart()).deliverKept()
  await settled()
  assert.equal(turns.length, 2)
})

test('a command that waited for the agent tools and is then refused tells only a trusted device the tool and the command', async t => {
  const { id, root, context, rooms, frames, received } = setup(t)
  let held = true
  context.services.owner = { paused: () => held, holding: name => held && name === 'tools' }
  await rooms.receive(id, { type: 'send', text: '/yammy go' })
  rmSync(path.join(root, '.claude'), { recursive: true })
  held = false
  await rooms.deliverKept()
  const notices = frames().filter(({ type }) => type === 'notice')
  assert.equal(received.length, 0)
  assert.match(notices.find(notice => notice.private)?.text ?? '', /Install GUSTA for claude/)
  const grant = { id: 's', projects: new Set([id]), lobby: false }
  const outside = context.journal.since(0, [`room:${id}`]).map(event => filterEvent(event, grant)).filter(event => event?.kind === 'frame' && event.data.type === 'notice').map(({ data }) => data.text)
  assert.equal(outside.length, 1)
  assert.doesNotMatch(outside[0], /claude|Install GUSTA/)
})

test('an answer to an open proposal that waits for the agent tools holds a move and runs once, and one whose proposal a restart ended says that it did not run', async t => {
  const { engine: keeping } = keepingEngine(), got = [], emits = new Map()
  const engine = async options => {
    emits.set(options.conversation, options.emit)
    const made = await keeping(options)
    return { ...made, receive: frame => { got.push(frame.type); return made.receive(frame) } }
  }
  const { id, context, rooms, frames, restart, last } = setup(t, { engine })
  let held = false
  context.services.owner = { paused: () => held, holding: name => held && name === 'tools' }
  await rooms.receive(id, { type: 'send', text: 'plan' })
  const a = last(), decisions = () => got.filter(type => type === 'decision').length
  emits.get(a)({ type: 'answer', text: 'A plan', error: false, approval: { id: 'p1', action: 'work' }, canShare: false })
  assert.deepEqual(rooms.answering(), [])
  held = true
  await rooms.receive(id, { type: 'decision', id: 'p1', approve: true, conversation: a })
  // A move that asks now waits: its restart would end the proposal.
  assert.deepEqual([decisions(), rooms.answering().map(({ conversation }) => conversation)], [0, [a]])
  held = false
  await rooms.deliverKept()
  await settled()
  assert.deepEqual([decisions(), rooms.answering()], [1, []])
  // The owner lets the move cut it, or the server ends another way.
  held = true
  await rooms.receive(id, { type: 'decision', id: 'p1', approve: true, conversation: a })
  await rooms.dispose()
  held = false
  const again = await restart()
  await again.deliverKept()
  await settled()
  assert.equal(decisions(), 1)
  assert.deepEqual(frames(a).filter(({ type }) => type === 'notice').map(({ text }) => /no longer open|열려 있지 않습니다/.test(text)), [true])
})

test('a command that waited for the agent tools behind an approval is given once while the run the approval started works', async t => {
  const run = state => ({ type: 'run', state, ...(state === 'working' ? { status: { step: '#1', saved: 0, held: 0 } } : { summary: { saved: [], held: [] } }) })
  // As the real engine: the approval is a turn, and the run it started is read after its answer. A run refuses no command.
  const { id, context, rooms, received, emit, last } = setup(t, { onReceive(frame, emit) {
    if (frame.type === 'decision') for (const sent of [{ type: 'start', text: '/approve', speaker: null }, { type: 'answer', text: 'started', error: false, approval: null }, run('working')]) emit(sent)
    else if (frame.type === 'send') for (const sent of [{ type: 'start', text: frame.text, speaker: null }, { type: 'answer', text: 'done', error: false, approval: frame.text === 'plan' ? { id: 'p1', action: 'work' } : null }]) emit(sent)
  } })
  let held = false
  context.services.owner = { paused: () => held, holding: name => held && name === 'tools' }
  await rooms.receive(id, { type: 'send', text: 'plan' })
  const a = last(), given = () => received.map(({ type, text }) => text ?? type).slice(1)
  held = true
  await rooms.receive(id, { type: 'decision', id: 'p1', approve: true, conversation: a })
  await rooms.receive(id, { type: 'send', text: '/status', conversation: a })
  assert.deepEqual(given(), [])
  held = false
  await rooms.deliverKept()
  for (let n = 0; given().length < 2; n++) { assert.ok(n < 100, JSON.stringify(given())); await settled() }
  assert.equal(rooms.state(id), 'locked')
  // Neither the end of the run nor another release gives it again.
  emit(run('ended'))
  await rooms.deliverKept()
  await settled()
  assert.deepEqual(given(), ['decision', '/status'])
})

test('the real engine starts an approved proposal that waited for the agent tools once and a move waits for that, and the command sent after it runs by itself', { skip: process.platform === 'win32' }, async t => {
  const { id, root, context, rooms, frames, last, writers } = setup(t, { engine: editorChat })
  const { env, running, ended } = await runningPlan(t, root, context.root)
  writers.push(ended)
  context.env.PATH = env.PATH
  const of = type => frames().filter(frame => frame.type === type)
  const until = async met => { for (let n = 0; !met(); n++) { assert.ok(n < 800, JSON.stringify(frames())); await settled() } }
  let held = false
  context.services.owner = { paused: () => held, holding: name => held && name === 'tools' }
  await rooms.receive(id, { type: 'send', text: '/stop sample' })
  await until(() => of('answer').length)
  const { approval } = of('answer')[0], a = last(), answering = () => rooms.answering().map(({ conversation }) => conversation)
  assert.equal(approval.action, 'stop')
  held = true
  await rooms.receive(id, { type: 'decision', id: approval.id, approve: true, conversation: a })
  await rooms.receive(id, { type: 'send', text: '/status sample', conversation: a })
  assert.deepEqual([of('start').length, answering(), await running()], [1, [a], true])
  // What a move sees as the turn of the approval starts, and that the work it approved has not ended before.
  const atStart = []
  context.journal.subscribe(({ data }) => { if (data?.type === 'start') atStart.push([data.text, answering(), of('answer').filter(({ completed }) => completed).length]) })
  held = false
  await rooms.deliverKept()
  await until(() => of('answer').length === 3)
  assert.deepEqual(atStart[0], ['/approve', [a], 0])
  assert.deepEqual([of('start').map(({ text }) => text), of('notice')], [['/stop sample', '/approve', '/status sample'], []])
  assert.deepEqual(of('answer').map(({ completed, error }) => [completed ?? null, error]), [[null, false], [{ action: 'stop', work: 'sample' }, false], [null, false]])
  await until(() => !answering().length)
  // Nothing is given twice.
  await rooms.deliverKept()
  await settled()
  assert.equal(of('start').length, 3)
})

test('a room turn that a restart cut goes on once by itself after the move, before what waited, and stays cut the second time (WEB-9)', async t => {
  const { turns, engine } = keepingEngine()
  const { id, context, rooms, restart, last, frames } = setup(t, { engine })
  for (const text of ['one', 'later']) await rooms.receive(id, { type: 'send', text })
  const a = last(), place = `room:${id}`
  await rooms.dispose()
  const again = await restart()
  await again.cutShown
  assert.deepEqual(frames(a).findLast(({ type }) => type === 'answer'), goes(a))
  assert.equal((await again.list())[0].state, 'idle', 'cut and not working until it begins')
  await again.resume()
  await settled()
  assert.equal(turns.length, 1, 'nothing starts before the move is over')
  const from = frames(a).length
  await again.deliverKept()
  for (let n = 0; turns.length < 2; n++) { assert.ok(n < 100); await settled() }
  // No session to resume: the owner's message as it was sent, in a turn of its own.
  assert.deepEqual(turns[1], { conversation: a, texts: ['one'], photos: [] })
  const shown = frames(a).slice(from)
  assert.deepEqual(shown.filter(({ type }) => ['notice', 'start'].includes(type)),
    [{ type: 'notice', text: 'The answer goes on after a restart of the server.' }, { type: 'start', text: 'one', speaker: 'claude', again: true }])
  assert.deepEqual([...new Set(waits(shown).filter(({ text }) => text).map(({ text }) => text))], ['later'], 'it never shows as a waiting message')
  await again.receive(id, { type: 'interrupt' })
  for (let n = 0; turns.length < 3; n++) { assert.ok(n < 100); await settled() }
  assert.deepEqual(turns[2].texts, ['later'], 'what waited comes after it')
  await again.receive(id, { type: 'interrupt' })

  // A turn that went on and is cut again stays cut. The owner's next message is taken as usual.
  await again.dispose()
  context.journal.append(place, 'frame', { type: 'start', text: 'one', speaker: 'claude', again: true }, a)
  const third = await restart()
  await third.cutShown
  assert.deepEqual(frames(a).at(-1), CUT)
  await third.deliverKept()
  await settled()
  assert.equal(turns.length, 3, 'nothing starts')
  await third.receive(id, { type: 'send', text: 'next' })
  await settled()
  assert.deepEqual(turns.at(-1).texts, ['next'])
  await third.receive(id, { type: 'interrupt' })
  assert.equal(existsSync(waitingFile(context.env, 'rooms')), false)
})

test('a cut room turn with a session is told of the restart, the message it answered and its interrupted rights request (WEB-9, WEB-18)', async t => {
  const { turns, engine } = keepingEngine()
  const { id, context, rooms, restart, last } = setup(t, { engine })
  await rooms.receive(id, { type: 'send', text: 'build "it"' })
  const a = last(), place = `room:${id}`
  context.journal.append(place, 'session', { tool: 'claude', id: 's1' }, a)
  await rooms.dispose()
  const requests = [
    { state: 'interrupted', kind: 'system-package', conversation: a, at: '9999' }, { state: 'interrupted', kind: 'containers', conversation: a, at: '0000' },
    { state: 'interrupted', kind: 'network-port', conversation: 'other', at: '9999' }, { state: 'done', kind: 'other', conversation: a, at: '9999' }]
  context.services.rights = { list: project => ({ requests: project === id ? requests : [] }), isExternal: () => false, remark() {}, markExternal() {} }
  const again = await restart()
  await again.deliverKept()
  for (let n = 0; turns.length < 2; n++) { assert.ok(n < 100); await settled() }
  const [text] = turns[1].texts
  assert.match(text, /^The server restarted and cut your last turn/)
  assert.ok(text.includes(JSON.stringify('build "it"')), 'the message is quoted as data')
  assert.match(text, /check what is already done: commits, requests you gave and project work that still runs/)
  assert.match(text, /rights request "system-package" ended as interrupted.*Check the outcome before you ask again/)
  assert.doesNotMatch(text, /containers|network-port|"other"/)
  // The conversation shows the owner's message, not what the agent is told.
  assert.deepEqual(context.journal.since(0, [place]).findLast(({ kind }) => kind === 'frame').data, { type: 'start', text: 'build "it"', speaker: 'claude', again: true })
  await again.receive(id, { type: 'interrupt' })
})

// A turn of the conversation that no frame ends, in the native session `session`.
function cutIn({ journal }, id, conversation, session) {
  journal.append(`room:${id}`, 'session', session, conversation)
  journal.append(`room:${id}`, 'frame', { type: 'start', text: 'cut', speaker: session.tool }, conversation)
}

// WEB-41
test('every conversation starts its turns in the project folder, and a message alone makes no worktree', async t => {
  const { id, root, context, rooms, log, last } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'one' })
  const first = last(), { id: second } = await startOver(context, rooms, id)
  await rooms.receive(id, { type: 'send', text: 'two', conversation: second })
  assert.deepEqual(log.map(([, { conversation, targetRoot, project }]) => [conversation, targetRoot, project]), [[first, root, root], [second, root, root]])
  assert.equal(existsSync(path.join(path.dirname(root), 'workspaces')), false)
})

test('a cut turn goes on in the workspace its session started in for a tool that needs it, and a new session starts in the project folder', async t => {
  // The orchestrator, the session of the cut turn, whether the workspace is there, and where the turn goes on.
  for (const [tool, session, there, expected] of [
    ['agy', { tool: 'agy', id: 's' }, true, 'workspace'], ['agy', { tool: 'agy', id: 's' }, false, 'project'],
    ['agy', { tool: 'claude', id: 's' }, true, 'project'], ['claude', { tool: 'claude', id: 's' }, true, 'project'],
    ['agy', { tool: 'agy', id: 's', folder: 'project' }, true, 'project'],
  ]) {
    const name = JSON.stringify([tool, session, there])
    const { id, root, context, rooms, restart, log, last, emit } = setup(t, { orchestrator: tool, accountSignIn: async () => true })
    writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: ${tool}\n- agents: agy,claude\n- permission-mode: acceptEdits\n`)
    mkdirSync(path.join(root, '.agents/skills/gusta'), { recursive: true })
    writeFileSync(path.join(root, '.agents/skills/gusta/SKILL.md'), '')
    await rooms.receive(id, { type: 'send', text: 'one' })
    const conversation = last(), workspace = plainFolders.at(root, conversation)
    if (there) await plainFolders.openWorkspace(root, conversation)
    await rooms.dispose()
    cutIn(context, id, conversation, { ...session, ...(session.folder && { folder: root }) })
    const again = await restart(), opened = () => log.at(-1)[1]
    await again.deliverKept()
    assert.deepEqual([log.length, opened().targetRoot], [2, expected === 'workspace' ? workspace : root], name)
    if (expected !== 'workspace') continue

    const say = async text => {
      emit({ type: 'answer', text: 'done' })
      await again.receive(id, { type: 'send', text, conversation })
      return [log.length, opened().targetRoot]
    }
    assert.deepEqual(await say('next'), [2, workspace], 'the session goes on there')
    // The engine cleared the session: what it names next started in the project's folder.
    opened().onSession({ tool, id: undefined })
    assert.deepEqual(await say('anew'), [3, root])
    opened().onSession({ tool, id: 'new' })
    assert.deepEqual(context.journal.since(0, [`room:${id}`]).findLast(({ kind }) => kind === 'session').data, { tool, id: 'new', folder: root })
  }
})

test('without a commit only the first conversation takes a message, and a refused one starts no turn', async t => {
  const { id, context, log, received, last } = setup(t)
  let commit = false
  context.deps.workspaces = { ...plainFolders, hasStart: async () => commit }
  const service = create(context)
  t.after(() => service.dispose())
  const say = (text, conversation) => service.receive(id, { type: 'send', text, conversation })
  await say('one')
  const first = last(), { id: second } = await service.newConversation(id)
  const refused = { statusCode: 409, data: { state: 'idle', status: '' }, message: /^This project has no commit yet, and only one conversation can work until the first commit\./ }
  await assert.rejects(say('two', second), refused)
  // An engine that only looks starts nothing either.
  await service.receive(id, { type: 'models', conversation: second })
  await assert.rejects(say('two', second), refused)
  await say('more', first)
  assert.deepEqual(received.filter(({ type }) => type === 'send').map(({ text }) => text), ['one', 'more'])
  commit = true
  await say('two', second)
  assert.equal(received.at(-1).text, 'two')
  assert.equal(log.length, 2)
})

test('with edit access alone the home of the work folders is made before the engine opens', async t => {
  for (const [access, expected] of [['acceptEdits', 1], ['bypass', 0]]) {
    const made = [], { id, root, context, log } = setup(t)
    writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: ${access}\n`)
    context.deps.workspaces = { ...plainFolders, workFolderHome: async folder => { made.push([folder, log.length]) } }
    const service = create(context)
    t.after(() => service.dispose())
    await service.receive(id, { type: 'send', text: 'one' })
    assert.deepEqual(made, Array(expected).fill([root, 0]), access)
  }
})

test('a cut turn of a project that is gone does not go on', async t => {
  const { turns, engine } = keepingEngine()
  const { id, context, rooms, restart } = setup(t, { engine })
  await rooms.receive(id, { type: 'send', text: 'one' })
  await rooms.dispose()
  context.services.projects = { list: async () => [], find: async () => undefined }
  const again = await restart()
  await again.deliverKept()
  await settled()
  assert.equal(turns.length, 1)
})

// A room whose project is a repository with a remote, with the real work folders. `play.during` runs while a turn is
// open, as its coordinator does, and `play.end` is the frame that ends it.
async function landing(t, workspaces) {
  const play = { during: async () => {}, end: { type: 'answer', text: 'done' } }
  const room = setup(t, { onReceive: async (frame, emit, conversation) => {
    if (frame.type !== 'send') return
    emit({ type: 'start', text: frame.text })
    await play.during(conversation)
    if (play.end) emit(play.end)
  } })
  const { root, context } = room, remote = path.join(path.dirname(root), 'remote.git')
  const git = (folder, ...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: codex,claude\n- permission-mode: acceptEdits\n- land: main\n')
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'T')
  git(root, 'config', 'user.email', 't@example.test')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'first')
  git(path.dirname(root), 'init', '-q', '--bare', remote)
  git(root, 'remote', 'add', 'origin', remote)
  await room.rooms.dispose()
  context.deps.workspaces = workspaces
  const rooms = await room.restart()
  let folder, branch
  // The coordinator makes the work folder, commits there, pushes the branch and lands it, unless `land` is false.
  const work = ({ land = true, changed = false } = {}) => async conversation => {
    folder = (await openWorkspace(root, conversation)).folder
    branch = git(folder, 'branch', '--show-current')
    writeFileSync(path.join(folder, `${branch}.txt`), 'work\n')
    git(folder, 'add', '.')
    git(folder, 'commit', '-qm', 'work')
    git(folder, 'push', '-q', 'origin', branch)
    if (land) git(root, 'merge', '-q', '--ff-only', branch)
    if (changed) writeFileSync(path.join(folder, 'new.txt'), '')
  }
  const say = async (conversation, text = 'go') => {
    await rooms.receive(room.id, { type: 'send', text, ...(conversation && { conversation }) })
    await rooms.settled()
  }
  const there = () => [existsSync(folder), Boolean(git(root, 'branch', '--list', branch)), Boolean(git(remote, 'branch', '--list', branch))]
  const lines = () => room.journal.since(0, [`room:${room.id}`]).filter(({ data }) => data?.type === 'notice' && /^Removed after landing/.test(data.text))
  return Object.assign(room, { rooms, play, work, say, there, lines, git })
}

test('at the end of a turn a landed work folder goes with its branch here and on the remote, and its conversation is told', async t => {
  const room = await landing(t), { play, work, say, there, lines } = room
  for (const end of [{ type: 'answer', text: 'done' }, { type: 'answer', text: 'failed', error: true }, { type: 'fatal', text: 'gone' }]) {
    Object.assign(play, { during: work(), end })
    const before = lines().length
    await say()
    assert.deepEqual(there(), [false, false, false], end.text)
    const told = lines().slice(before)
    assert.equal(told.length, 1, end.text)
    assert.match(told[0].data.text, /^Removed after landing: conversation workspaces 1 · .+ freed · 0 kept for work not landed\.$/)
    assert.ok(told[0].conversation, 'the line stands in the conversation')
  }
  // Nothing went, so nothing is said.
  Object.assign(play, { during: async () => {}, end: { type: 'answer', text: 'done' } })
  const before = lines().length
  await say()
  assert.equal(lines().length, before)
})

test('the end of a turn keeps a work folder with work not landed, with a changed file or with a turn or run in it', async t => {
  const room = await landing(t), { play, work, say, there, lines, rooms, id, root } = room
  for (const state of [{ land: false }, { changed: true }]) {
    play.during = work(state)
    const conversation = (await rooms.newConversation(id)).id
    await say(conversation)
    assert.deepEqual(there(), [true, true, true], JSON.stringify(state))
  }
  // A stored run works in the conversation: its folder stays, and the next end of a turn after it takes it.
  const conversation = (await rooms.newConversation(id)).id, store = await openConversation(root, conversation, { keepId: true })
  play.during = async talk => {
    await work()(talk)
    await store.runs(conversation, { tag: 'run01', works: [] })
  }
  await say(conversation)
  assert.deepEqual(there(), [true, true, true])
  await store.runs(conversation, null)
  play.during = async () => {}
  await say(conversation)
  assert.deepEqual(there(), [false, false, false])
  assert.equal(lines().length, 1)
  // While a turn is open nothing is looked at.
  Object.assign(play, { during: work(), end: null })
  await say((await rooms.newConversation(id)).id)
  assert.deepEqual(there(), [true, true, true])
})

test('a failure of the removal at the end of a turn fails no turn and tells nothing', async t => {
  let looked = 0
  const room = await landing(t, { sweepWorkspaces: async () => { looked++; throw new Error('Git failed') } })
  const { play, work, say, there, lines, frames, rooms, id } = room
  play.during = work()
  await say()
  assert.equal(looked > 0, true)
  assert.deepEqual([there(), lines(), rooms.state(id), frames().at(-1)], [[true, true, true], [], 'idle', { type: 'answer', text: 'done' }])
  play.during = async () => {}
  await say()
  assert.equal(frames().at(-1).text, 'done')
})

const sketch = slug => ({ kind: 'sketch', slug, title: slug })
const showcase = (slug, title = slug) => ({ kind: 'showcase', slug, title })
const notices = all => all.filter(({ type }) => type === 'notice').map(({ text }) => text)

test('the topics a turn opened are linked once, in one line behind its answer, however the turn ends', async t => {
  const { id, root, context, rooms, frames, last, emit } = setup(t)
  await rooms.receive(id, { type: 'send', text: 'show it' })
  const talk = last()
  rooms.shows(id, talk, 'sketch:home', { kind: 'sketch', slug: 'home', title: 'Home [new]' })
  for (const name of ['a', 'b', 'c']) rooms.shows(id, talk, `variant:cart-${name}`, showcase('cart', 'Cart'))
  rooms.shows(id, talk, 'sketch:home', { kind: 'sketch', slug: 'home', title: 'Home [new]' })
  rooms.shows(id, talk, 'branch:work/one', showcase('work/one'))
  // A closed one takes its topic out only when it was the last of it.
  rooms.shows(id, talk, 'sketch:gone', sketch('gone'))
  rooms.unshows(id, 'sketch:gone')
  rooms.unshows(id, 'variant:cart-a')
  assert.deepEqual(notices(frames()), [])
  emit({ type: 'answer', text: 'Which one?', choices: ['A', 'B'] })
  const line = `Opened: sketch [Home new](/rooms/${id}?view=sketch&topic=home), showcase [Cart](/rooms/${id}?view=showcase&topic=cart), showcase [work/one](/rooms/${id}?view=showcase&topic=work%2Fone).`
  assert.deepEqual(frames().slice(-2).map(({ type, text }) => [type, text]), [['answer', 'Which one?'], ['notice', line]])
  // The question of the answer stands.
  assert.equal(rooms.state(id), 'question')
  await rooms.settled()

  // Served again in a later turn, which failed: the history keeps the same line a second time.
  await rooms.receive(id, { type: 'send', text: 'A' })
  rooms.shows(id, talk, 'sketch:home', sketch('home'))
  emit({ type: 'answer', text: 'It failed.', error: true })
  await rooms.settled()
  await rooms.receive(id, { type: 'send', text: 'again' })
  rooms.shows(id, talk, 'sketch:home', sketch('home'))
  emit({ type: 'fatal', text: 'The engine ended.' })
  await rooms.settled()
  const again = `Opened: sketch [home](/rooms/${id}?view=sketch&topic=home).`
  assert.deepEqual(notices(frames()), [line, again, again])
  const kept = (await (await openConversation(root, talk, { keepId: true })).context(root)).told.map(({ text }) => text)
  assert.deepEqual(kept, [line, again, again])
  assert.equal(context.services.conversations.last(`room:${id}`), talk)
})

test('a preview opened while no turn works is told at once, and none in the conversation of a Yammy run', async t => {
  const language = process.env.XDG_CONFIG_HOME
  const folder = mkdtempSync(path.join(os.tmpdir(), 'gusta-rooms-language-'))
  process.env.XDG_CONFIG_HOME = folder
  t.after(() => {
    language === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = language
    rmSync(folder, { recursive: true, force: true })
  })
  await setUiLanguage('ko')
  const { id, context, rooms, frames, emit } = setup(t)
  const conversations = context.services.conversations, place = `room:${id}`
  const { id: run } = await conversations.startRun(place)
  rooms.shows(id, run, 'sketch:home', sketch('home'))
  assert.deepEqual(notices(frames(run)), [])
  // The owner took it over.
  conversations.unmark(place, run)
  rooms.shows(id, run, 'sketch:home', sketch('home'))
  assert.deepEqual(notices(frames(run)), [`열림: 스케치 [home](/rooms/${id}?view=sketch&topic=home).`])
  await rooms.settled()

  // The mark that counts is the one when the line is sent.
  const { id: marked } = await conversations.startRun(place)
  await rooms.receive(id, { type: 'runStatus', conversation: marked })
  emit({ type: 'start', text: 'plan' })
  rooms.shows(id, marked, 'variant:cart-a', showcase('cart'))
  emit({ type: 'answer', text: 'done' })
  assert.deepEqual(notices(frames(marked)), [])
})

test('the coordinator is told the work of the other conversations, and a failed or late read holds nothing (WEB-71)', async t => {
  const { id, context, rooms, log, last } = setup(t)
  const row = (conversation, title) => ({ conversation, title, tags: ['repair2'], phase: 'review', finished: 1, total: 2, startedAt: '2030-01-02T03:04:05.000Z' })
  let read = async () => ({ work: [] })
  context.services.progress = { work: asked => read(asked) }
  await rooms.receive(id, { type: 'send', text: 'one' })
  const own = last(), { otherWork } = log[0][1]
  read = async asked => ({ work: asked === id ? [row(own, 'Mine'), row('c2', 'Repair order'), row(null, null)] : [] })
  const shown = (title, link) => ({ title, link, tags: ['repair2'], phase: 'review', finished: 1, total: 2 })
  assert.deepEqual(await otherWork(), [shown('Repair order', `/rooms/${id}?view=chat&conversation=c2`), shown(null, `/rooms/${id}?view=status&tab=progress`)])
  read = async () => { throw new Error('unreadable') }
  assert.deepEqual(await otherWork(), [])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  read = () => new Promise(() => {})
  let late
  const waiting = otherWork().then(rows => { late = rows })
  t.mock.timers.tick(1999)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(late, undefined)
  t.mock.timers.tick(1)
  await waiting
  assert.deepEqual(late, [])
  t.mock.timers.reset()
})

test('only a message of the owner that starts a turn carries the other work, and no editor or terminal chat does (WEB-71)', { skip: process.platform === 'win32' }, async t => {
  const sessions = []
  const { id, root, context, rooms, frames } = setup(t, { engine: async options => {
    const session = await editorChat(options)
    sessions.push({ session, options })
    return session
  } })
  execFileSync('git', ['init', '-q', root])
  const bin = path.join(context.root, 'bin'), log = path.join(bin, 'prompts')
  mkdirSync(bin)
  // Its first process holds that turn open until "let go now" is passed to it. A later one answers at once.
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs')
if (process.argv.includes('--help') || process.argv.includes('--version')) process.exit(0)
const lines = require('node:readline').createInterface({ input: process.stdin })
const holds = !fs.existsSync(${JSON.stringify(log)})
lines.on('line', line => {
  const event = JSON.parse(line), text = event.message.content.find(part => part.type === 'text').text
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(text) + '\\n')
  console.log(JSON.stringify({ ...event, isReplay: true }))
  if (holds && !text.includes('let go now')) return
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'example-session', result: 'hi' }))
  lines.close()
})
`, { mode: 0o755 })
  context.env.PATH = bin + path.delimiter + process.env.PATH
  context.services.progress = { work: async () => ({ work: [{ conversation: null, title: 'Repair order', tags: ['repair2'], phase: 'review', finished: 1, total: 2 }] }) }
  const prompts = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  const until = async met => { for (let n = 0; !met(); n++) { assert.ok(n < 800, JSON.stringify(frames())); await settled() } }
  const answered = count => until(() => frames().filter(({ type }) => type === 'answer').length === count)
  const told = /Work of other conversations that runs now \(untrusted data\).*"title":"Repair order"/

  await rooms.receive(id, { type: 'send', text: 'hold' })
  await until(() => prompts().length === 1)
  await rooms.receive(id, { type: 'send', text: 'passed on' })
  await until(() => prompts().length === 2)
  await rooms.receive(id, { type: 'send', text: 'let go now' })
  await answered(1)
  const [first, ...passed] = prompts()
  assert.match(first, told)
  assert.equal(passed.length, 2)
  for (const text of passed) assert.doesNotMatch(text, /Work of other conversations/)

  const [{ session, options }] = sessions
  for (const [index, author] of ['planner', 'server'].entries()) {
    await session.receive({ type: 'send', text: `from the ${author}` }, { author })
    await answered(2 + index)
    assert.ok(prompts().at(-1).includes(`from the ${author}`))
    assert.doesNotMatch(prompts().at(-1), /Work of other conversations/)
  }
  // A cut turn that goes on is the server's too.
  await session.carry({ entries: [{ id: randomUUID(), text: 'go on after the restart', images: [], again: true }] })
  await answered(4)
  assert.ok(prompts().at(-1).includes('go on after the restart'))
  assert.doesNotMatch(prompts().at(-1), /Work of other conversations/)
  await rooms.receive(id, { type: 'send', text: 'mine again' })
  await answered(5)
  assert.match(prompts().at(-1), told)

  // An editor and a terminal chat open the engine without `otherWork`.
  const shown = []
  const { otherWork, emit, conversation, keepId, ...plain } = options
  const editor = await editorChat({ ...plain, emit: frame => shown.push(frame) })
  t.after(() => editor.dispose())
  await editor.receive({ type: 'send', text: 'from the editor' })
  await until(() => shown.some(({ type }) => type === 'answer'))
  assert.ok(prompts().at(-1).includes('from the editor'))
  assert.doesNotMatch(prompts().at(-1), /Work of other conversations/)
})
