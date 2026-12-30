// The first start on the files that GUSTA 0.25.7 left, written here by hand in the shape of that version
// (WEB-9, WEB-25, WEB-39, WEB-41). The server and the Chat engine are real, the coordinator is a fake CLI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { editorChat } from '../src/editor-chat.mjs'
import { callLocal } from '../src/web-cli.mjs'
import { projectId, webStateDir } from '../src/web-contract.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { modelState } from './helpers/model-state.mjs'
import { CURRENT_KIT, lockKit } from './helpers/kit.mjs'

// The tests of these servers are not about the removal of workspaces: its pass is replaced, so it reads no project and no real temporary folder.
const NO_SWEEP = { workspaces: async () => null, removal: async () => null, removeDeadFolders: async () => 0 }

const SETTINGS = {
  'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '0', 'publish-preview-base': '-',
  orchestrator: 'claude', 'permission-mode': 'bypass',
}
const PROJECT_SETTINGS = '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n'
const day = n => `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`

// Every folder the server reads is the test's own, and a session that runs the test does not leak into it.
async function machine(t) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-first-start-')))
  const saved = { ...process.env }
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
    rmSync(base, { recursive: true, force: true })
  })
  for (const key of Object.keys(process.env)) if (key.startsWith('GUSTA_')) delete process.env[key]
  for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) process.env[key] = path.join(base, key)
  // On a host the accounts would otherwise be the machine's own.
  process.env.GUSTA_SHARED_SIGN_INS = path.join(base, 'shared')
  const root = path.join(base, 'projects'), folders = {}
  for (const name of ['app', 'web']) {
    const folder = folders[name] = path.join(root, name)
    mkdirSync(path.join(folder, '.claude/skills/gusta'), { recursive: true })
    mkdirSync(path.join(folder, 'spec'))
    writeFileSync(path.join(folder, '.claude/skills/gusta/SKILL.md'), '')
    lockKit(folder)
    writeFileSync(path.join(folder, 'spec/SETTINGS.md'), PROJECT_SETTINGS)
    execFileSync('git', ['init', '-q', folder])
    // A checkout with a commit, as a project has: the server's check of the Yammy interval reads it and logs a line where it cannot (ARCH-50).
    execFileSync('git', ['-C', folder, '-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', 'init'])
    await registerProject({ targetRoot: folder, exact: true, mark: false })
  }
  mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta'), { recursive: true })
  writeFileSync(path.join(process.env.XDG_CONFIG_HOME, 'gusta/SETTINGS.md'), PROJECT_SETTINGS)
  const { env, calls } = await fakeCoordinator(base, 'claude')
  process.env.PATH = env.PATH
  return { base, root, folders, env, calls }
}

const privateFile = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, text, { mode: 0o600 })
}
const json = value => JSON.stringify(value) + '\n'

// 0.25.7 kept one file per folder, named after the folder's path and inode, newest conversation first.
function conversationFile(folder, suffix) {
  const { dev, ino } = statSync(folder, { bigint: true })
  const key = createHash('sha256').update(JSON.stringify([realpathSync(folder), String(dev), String(ino)])).digest('hex')
  return path.join(process.env.XDG_STATE_HOME, 'gusta/conversations', key + suffix)
}
const chat = (name, at, count) => ({
  id: randomUUID(), title: `${name} question 1`, at,
  turns: Array.from({ length: count }, (_, index) => ({
    id: randomUUID(), provider: 'claude', request: `${name} question ${index + 1}`, answer: `${name} answer ${index + 1}`,
  })),
})

function earlierState({ root, folders }) {
  const places = {
    lobby: { folder: root, current: chat('lobby', day(3), 2), older: chat('lobby-older', day(1), 3) },
    app: { folder: folders.app, current: chat('app', day(4), 2), older: chat('app-older', day(2), 45) },
    web: { folder: folders.web, current: chat('web', day(5), 1) },
  }
  const stores = Object.values(places).map(({ folder, current, older }) => {
    const file = conversationFile(folder, '.json')
    privateFile(file, json({ version: 2, chats: older ? [current, older] : [current] }))
    return file
  })
  const runs = conversationFile(folders.web, '.runs.json')
  privateFile(runs, json({ version: 1, runs: [{ chat: places.web.current.id, tag: 'run01', works: [] }] }))

  const app = projectId(folders.app), web = projectId(folders.web), state = webStateDir(process.env)
  const file = (name, value) => {
    privateFile(path.join(state, name), json(value))
    return path.join(state, name)
  }
  const rooms = file('rooms.json', { [app]: places.app.current.id, [web]: places.web.current.id })
  const lobby = file('lobby/conversation.json', { conversation: places.lobby.current.id })
  const lobbyModels = file('lobby/models.json', { lobby: { claude: 'opus' } })
  const roomModels = file('models.json', { [app]: { claude: 'sonnet' } })
  const { ino, birthtimeNs } = statSync(folders.app, { bigint: true })
  const rights = file('rights.json', {
    always: { [app]: ['network-port'] }, folders: { [app]: `${ino}:${birthtimeNs}` },
    requests: [], untold: [], queue: [], given: null, external: [app],
  })

  // Its events name no conversation. A `ready` frame names the one its engine opened.
  const events = []
  const event = (stream, kind, data) => events.push({ id: events.length + 1, at: day(6), stream, kind, data })
  const frame = (stream, data) => event(stream, 'frame', data)
  const turn = (stream, { id, turns }, end = true) => {
    frame(stream, { type: 'ready', provider: 'claude', conversation: id, history: true })
    frame(stream, { type: 'history', conversation: id, conversations: [], messages: [] })
    frame(stream, { type: 'start', text: end ? turns.at(-1).request : 'app open question', speaker: 'claude' })
    if (end) frame(stream, { type: 'answer', text: turns.at(-1).answer, error: false, approval: null })
  }
  turn('lobby', places.lobby.current)
  turn(`room:${web}`, places.web.current)
  frame(`room:${web}`, { type: 'run', state: 'working', status: { step: '#1' } })
  turn(`room:${app}`, places.app.current, false)
  event('lobby', 'rooms', { id: app, name: 'app', state: 'working', status: '' })
  const journal = path.join(state, 'events/events-000000000000001.jsonl')
  privateFile(journal, events.map(json).join(''))

  // The new version keeps its own files beside these and never writes them.
  const kept = [...stores, runs, rooms, lobby, lobbyModels, roomModels]
  return { places, app, web, state, journal, rights, kept, last: events.length }
}

const read = files => new Map(files.map(file => [file, readFileSync(file, 'utf8')]))

// The server with every service, on the real engine. Only the records of the watched run and what the tools
// report about themselves are replaced.
async function serve(t, { root, env }, cookie) {
  const opened = []
  const server = await createWebServer({
    env, root, settings: SETTINGS,
    deps: {
      log: text => assert.fail(text), sweep: NO_SWEEP, accountIdentity: async () => null, accountUsageReport: async () => null,
      projectAccess: async () => null, accountSignIn: async () => true,
      readSetup: async () => ({ tools: [{ tool: 'claude', available: true }], policy: { source: null, tools: ['claude'] } }),
      agentCatalog: async () => ({ tools: [{ tool: 'claude', status: 'ok', models: [{ model: 'opus' }, { model: 'sonnet' }] }] }),
      editorChat: options => {
        opened.push(options.conversation)
        return editorChat({ ...options, deps: {
          pollMs: 20, runState: async () => ({ working: true, saved: 0, held: 0, step: '#1' }), runSummary: async () => assert.fail('the run ended'),
        } })
      },
    },
  })
  t.after(() => server.close())
  const call = async (method, target, body) => {
    const response = await fetch(`http://127.0.0.1:${server.control.port}${target}`, {
      method, headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
    })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${target} ${response.status} ${text}`)
    return { cookie: response.headers.getSetCookie()[0], body: text ? JSON.parse(text) : undefined }
  }
  if (!cookie) {
    const { code } = await callLocal('/local/pair-code', {}, { env })
    cookie = (await call('POST', '/api/pair', { code })).cookie.split(';')[0]
  }
  const get = async target => (await call('GET', target)).body
  const until = async check => {
    let found
    while (!(found = server.context.journal.since(0).find(check))) await delay(20)
    return found
  }
  return { server, call, get, until, cookie, opened }
}

const base = ({ app, web }) => ({ lobby: '/api/lobby', app: `/api/rooms/${app}`, web: `/api/rooms/${web}` })

// A whole conversation, from its newest page to its first turn.
async function wholeOf(get, place, id) {
  let turns = [], before
  do {
    const page = await get(`${place}/conversations/${id}${before ? `?before=${before}` : ''}`)
    turns = [...page.turns, ...turns]
    before = page.next
  } while (before)
  return turns
}
// The turn of the app room that the earlier server left open goes on by itself after the start (WEB-9).
const wentOn = (until, old) => until(event => event.stream === `room:${old.app}` && event.id > old.last && event.data?.type === 'answer' && !event.data.cut)
const said = turns => turns.map(({ request, answer, ended }) => ended ? { request, ended } : { request, answer })
const written = ({ turns }) => turns.map(({ request, answer }) => ({ request, answer }))

test('the first start on the files of 0.25.7 shows the conversations, and the first message goes on with each', { timeout: 30000, skip: process.platform === 'win32' }, async t => {
  const host = await machine(t)
  const old = earlierState(host)
  const before = read(old.kept)
  const { get, call, until, opened } = await serve(t, host)
  // The watched run: its engine opens without a visit, and its room is locked.
  await until(event => event.stream === `room:${old.web}` && event.id > old.last && event.data?.type === 'run')
  const went = await wentOn(until, old)
  assert.deepEqual([went.conversation, went.data.error], [old.places.app.current.id, false])
  assert.deepEqual(opened.toSorted(), [old.places.web.current.id, old.places.app.current.id].toSorted())
  // The last chat of a room has the time of its newest past conversation (WEB-10).
  const newest = async id => {
    const { at: lastChat, result } = (await get(`/api/rooms/${id}/conversations`)).conversations[0]
    return { lastChat, result }
  }
  assert.deepEqual(await get('/api/rooms'), [
    // The status is the last progress of the turn that went on.
    { id: old.app, name: 'app', state: 'idle', status: 'partial', kit: CURRENT_KIT, yammy: null, yammyRuns: [], ...await newest(old.app) },
    { id: old.web, name: 'web', state: 'locked', status: '#1 · saved 0 · held 0', kit: CURRENT_KIT, yammy: null, yammyRuns: [], ...await newest(old.web) },
  ])

  for (const [name, place] of Object.entries(base(old))) {
    const { current, older } = old.places[name]
    const tabs = await get(`${place}/conversations?open=1`)
    assert.deepEqual([tabs.conversations.map(({ id }) => id), tabs.last], [[current.id], current.id], name)
    assert.equal(tabs.conversations[0].title, current.title)
    const all = (await get(`${place}/conversations`)).conversations
    assert.deepEqual(all.map(({ id, title, open }) => ({ id, title, open })).sort((a, b) => Number(b.open) - Number(a.open)),
      [current, older].filter(Boolean).map(({ id, title }) => ({ id, title, open: id === current.id })), name)
    if (older) assert.deepEqual(said(await wholeOf(get, place, older.id)), written(older), name)
    const cut = name === 'app' ? [{ request: 'app open question', ended: 'cut' }, { request: 'app open question', answer: went.data.text }] : []
    assert.deepEqual(said(await wholeOf(get, place, current.id)), [...written(current), ...cut], name)
  }
  const ends = (await until(event => event.stream === `room:${old.app}` && event.data?.type === 'answer' && event.data.cut)).data
  assert.equal(ends.error, true)

  const tools = [{ tool: 'claude', available: true, reason: null }, ...['codex', 'agy'].map(tool => ({ tool, available: false, reason: 'not-installed' }))]
  assert.deepEqual(await get(`/api/lobby/model`), { ...modelState('claude', 'opus', ['opus', 'sonnet']), tools })
  // A room also says which tools the project has GUSTA for.
  assert.deepEqual(await get(`/api/rooms/${old.app}/model`),
    { ...modelState('claude', 'sonnet', ['opus', 'sonnet']), tools: tools.map(state => ({ ...state, kit: state.tool === 'claude' })), ran: { model: 'sonnet', name: 'sonnet' } })
  const rights = await get(`/api/rooms/${old.app}/rights`)
  assert.deepEqual([rights.external, rights.always], [true, ['network-port']])

  // No native session outlived the earlier server, so the coordinator gets the saved history: in the room with the
  // turn that goes on, in the lobby with the next message. The page of an earlier client names no conversation.
  for (const [name, stream, folder, model] of [['app', `room:${old.app}`, host.folders.app, 'sonnet'], ['lobby', 'lobby', host.root, 'opus']]) {
    const { current, older } = old.places[name]
    await call('POST', `${base(old)[name]}/frame`, { type: 'send', text: `${name} next message` })
    const answer = await until(event => event.stream === stream && event.id > (name === 'app' ? went.id : old.last) && event.data?.type === 'answer' && !event.data.cut)
    assert.deepEqual([answer.conversation, answer.data.error], [current.id, false], name)
    const [next, ...more] = (await host.calls()).filter(({ prompt }) => prompt.includes(`${name} next message`))
    assert.equal(more.length, 0)
    // The room's next message goes on in the session of the turn that went on.
    assert.equal(next.args.includes('--resume'), name === 'app', name)
    const run = name === 'app' ? (await host.calls()).find(({ prompt }) => prompt.includes('app open question')) : next
    assert.equal(run.cwd, folder)
    assert.ok(!run.args.includes('--resume'), name)
    assert.equal(run.args[run.args.indexOf('--model') + 1], model)
    for (const { request, answer } of current.turns) assert.ok(run.prompt.includes(request) && run.prompt.includes(answer), name)
    assert.ok(!run.prompt.includes(older.turns[0].answer), name)
    assert.equal((await wholeOf(get, base(old)[name], current.id)).at(-1).request, `${name} next message`)
  }
  // The room's first conversation stays in the project's folder.
  assert.equal(execFileSync('git', ['-C', host.folders.app, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length, 1)
  assert.deepEqual(read(old.kept), before)
})

// The files under the server's state that a start could change. The journal grows with the frames of the watched
// run, every engine mints a token for its session, and the server's own record names its process.
function stored(directory, found = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (['events', 'project-tokens.json', 'server.json'].includes(entry.name) || entry.name.endsWith('.lock')) continue
    if (entry.isDirectory()) stored(file, found)
    else found.set(file, readFileSync(file, 'utf8'))
  }
  return found
}

test('a second start changes nothing more, and the files of 0.25.7 keep their bytes', { timeout: 30000, skip: process.platform === 'win32' }, async t => {
  const host = await machine(t)
  const old = earlierState(host)
  const before = read([...old.kept, old.journal]), marked = JSON.parse(readFileSync(old.rights, 'utf8'))
  const look = async ({ get, until }, after) => {
    await until(event => event.stream === `room:${old.web}` && event.id > after && event.data?.type === 'run')
    // The status of the app room is the last progress of a turn of this server: the first one had the turn that went on.
    const seen = [(await get('/api/rooms')).map(room => room.id === old.app ? { ...room, status: '' } : room)]
    for (const [name, place] of Object.entries(base(old))) {
      const list = (await get(`${place}/conversations`)).conversations
      // `result` and `state` come from the journal.
      seen.push(list.map(({ id, title, at, open }) => ({ id, title, at, open })))
      seen.push(await wholeOf(get, place, old.places[name].current.id))
    }
    return seen
  }
  const first = await serve(t, host)
  await wentOn(first.until, old)
  const shown = await look(first, old.last)
  await first.server.close()
  const state = stored(process.env.XDG_STATE_HOME)
  const journal = readFileSync(old.journal, 'utf8'), last = JSON.parse(journal.trim().split('\n').at(-1)).id
  assert.ok(journal.startsWith(before.get(old.journal)), 'the earlier events stay as they were')

  // The mark is the one file of 0.25.7 that is written again: it now names the conversation it belongs to.
  // Every key of that version keeps its value, so that version can still read it.
  const { commanded, givenVersion, ...earlier } = JSON.parse(readFileSync(old.rights, 'utf8'))
  assert.deepEqual([earlier, commanded, givenVersion], [marked, { [old.app]: [old.places.app.current.id] }, null])

  const second = await serve(t, host, first.cookie)
  assert.deepEqual(await look(second, last), shown)
  const added = second.server.context.journal.since(last)
  assert.deepEqual(added.filter(({ kind, data }) => kind === 'notice' || ['start', 'answer', 'fatal'].includes(data?.type)), [])
  assert.deepEqual([...new Set(added.filter(({ kind }) => kind === 'frame').map(({ stream }) => stream))], [`room:${old.web}`])
  await second.server.close()
  assert.deepEqual(stored(process.env.XDG_STATE_HOME), state)
  assert.deepEqual(read(old.kept), new Map(old.kept.map(file => [file, before.get(file)])))
})
