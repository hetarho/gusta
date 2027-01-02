import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { projectAccess, run } from '../src/host-users.mjs'
import { changeOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { limitsRuntime, recordLimit } from '../src/provider-limits.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { CONTRACT, projectId, SERVICES, webStateDir } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { callLocal } from '../src/web-cli.mjs'
import { create, OMAKASE_LOOP, routes } from '../src/web-omakase.mjs'
import * as projectsModule from '../src/web-projects.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { SERVER_VERSION } from './helpers/kit.mjs'
import { plannedOmakase } from './helpers/omakase-record.mjs'

const IDENTITY = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' }
Object.assign(process.env, IDENTITY)
const out = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const tool = (...models) => ({ installed: true, loggedIn: true, models: models.map(model => ({ model, efforts: ['medium', 'high'] })) })
const TOOLS = { claude: tool('opus', 'sonnet', 'haiku'), codex: tool('gpt-sol', 'gpt-terra') }
const HOUR = 3600000

// The services of a server with the real projects, conversations and rooms. `tools`: what the agent tools say of themselves.
async function setup(t, { tools = TOOLS, base = 'preview.example', deps = {} } = {}) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gusta-web-omakase-'))), root = path.join(temp, 'root')
  const before = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME'].map(key => [key, process.env[key]])
  Object.assign(process.env, { XDG_CONFIG_HOME: path.join(temp, 'config'), XDG_STATE_HOME: path.join(temp, 'state') })
  const env = { PATH: process.env.PATH, HOME: temp, XDG_STATE_HOME: path.join(temp, 'state') }
  await fs.mkdir(root)
  const journal = createJournal({ dir: path.join(webStateDir(env), 'events') })
  const state = { tools, base, at: Date.now() }
  const context = { root, env, journal, settings: { orchestrator: 'claude' }, clock: () => state.at, controlUrl: 'http://127.0.0.1:4600', services: {},
    deps: { projectAccess: async () => null, accountSignIn: async () => true, ownModel: async () => null, shareUsage: async () => {},
      agentCatalog: async () => buildCatalog(state.tools, Object.keys(state.tools)), ...deps } }
  const { services } = context
  services.projects = projectsModule.create(context)
  services.previews = { productAddress: label => state.base && `https://${label}.${state.base}`, list: async () => [], close: async () => {} }
  services.conversations = conversationsModule.create(context)
  services.rooms = roomsModule.create(context)
  services.omakase = await create(context)
  t.after(async () => {
    for (const name of ['omakase', 'rooms', 'conversations']) await services[name].dispose?.()
    for (const [key, value] of before) value === undefined ? delete process.env[key] : process.env[key] = value
    await fs.rm(temp, { recursive: true, force: true })
  })
  const [sheet, start] = routes(context, services.omakase).map(({ handler }) => handler)
  return { root, state, context, services, journal, sheet,
    file: path.join(webStateDir(env), 'omakase-consents.json'),
    press: (body = { hours: 72 }) => start({ body, params: {}, device: 'phone' }), start,
    folders: async () => (await fs.readdir(root)).filter(name => name !== '.gusta-worktrees') }
}
const rewrite = async (runtime, fields) => writeFileSync(omakaseFile(runtime), JSON.stringify({ ...JSON.parse(readFileSync(omakaseFile(runtime), 'utf8')), ...fields }))
const refusedWith = (reason, more = {}) => error => {
  assert.deepEqual(error.data, { reason, ...more })
  assert.equal(error.statusCode, CONTRACT.omakaseRefusals[reason])
  return true
}

test('a start makes one local repository with GUSTA for every participant, registers it and answers its room', async t => {
  const { root, state, services, journal, sheet, press, file, folders } = await setup(t)
  assert.deepEqual(await sheet({}), { agents: ['claude', 'codex', 'agy'].map(tool => ({ tool, ready: tool !== 'agy', reason: tool === 'agy' ? 'not-installed' : null })),
    refusal: null, hours: [3, 6, 12, 24, 72, 168], atWork: 0 })
  const pressed = state.at
  const { room, conversation } = await press({ hours: 24, direction: '  A tool for bakers  ' })
  const [name] = await folders(), target = path.join(root, name)
  assert.match(name, /^omakase-[a-z0-9]{6}$/)
  assert.equal(room, projectId(target))
  assert.deepEqual(await services.projects.list(), [{ id: room, name, root: target }])
  assert.equal((await services.conversations.list(`room:${room}`, { open: true })).conversations[0].id, conversation)
  assert.equal((await services.rooms.list())[0].id, room)
  assert.ok(journal.since(0, ['lobby']).some(({ kind, data }) => kind === 'rooms' && !data))

  assert.equal(out(target, 'remote'), '')
  assert.equal(out(target, 'status', '--porcelain', '--untracked-files=all'), '')
  assert.deepEqual(out(target, 'log', '--reverse', '--format=%s').split('\n'), [`Install GUSTA ${SERVER_VERSION}`, `Update GUSTA to ${SERVER_VERSION}`, 'Begin the project'])
  // The installs hold the files of the installer alone, and the last commit those of the spec alone.
  const lock = JSON.parse(readFileSync(path.join(target, '.gusta-lock.json'), 'utf8'))
  assert.deepEqual(out(target, 'ls-tree', '-r', '--name-only', 'HEAD~1').split('\n').sort(), ['.gusta-lock.json', ...Object.keys(lock.files)].sort())
  for (const layout of ['.claude', '.codex']) assert.ok(lock.files[`${layout}/skills/gusta/SKILL.md`], layout)
  assert.deepEqual(out(target, 'show', '--format=', '--name-only', 'HEAD').split('\n').sort(), ['spec/FORMAT.md', 'spec/SETTINGS.md', 'spec/STATE.md', 'spec/TASTE.md', 'spec/tasks/.gitkeep'])
  assert.match(readFileSync(path.join(target, 'spec/SETTINGS.md'), 'utf8'), new RegExp(`^- land: ${out(target, 'symbolic-ref', '--short', 'HEAD')} `, 'm'))
  assert.equal((await lintSpec({ targetRoot: target })).ok, true)

  const record = await readOmakase(await limitsRuntime(target), { now: () => pressed })
  assert.deepEqual([record.state, record.direction, record.hours, record.startedAt, Date.parse(record.deadline)], ['discussing', 'A tool for bakers', 24, new Date(pressed).toISOString(), pressed + 24 * HOUR])
  assert.deepEqual(record.participants.map(({ tool }) => tool).sort(), ['claude', 'codex'])

  // The start allows no publishing yet.
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { [room]: { conversation, consent: null } })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(services.omakase.now(room), { step: 'discussing', landed: 0, planned: 0, deadline: record.deadline, state: 'discussing', named: false, waitUntil: null, conversation })
})

const recordOf = async ({ root }) => limitsRuntime(root)
// A record in place of the one that the start began, and the name it settled.
async function replan(runtime, now, { name, ...options } = {}) {
  await fs.rm(omakaseFile(runtime))
  await plannedOmakase(runtime, now, options)
  if (name) await rewrite(runtime, { product: { name, purpose: 'Purpose' } })
}

test('any number of projects work at once, and the sheet tells how many', async t => {
  const { state, services, press, sheet, folders } = await setup(t), { omakase } = services, now = () => state.at
  const count = async () => { const { refusal, atWork } = await sheet({}); return [refusal, atWork] }
  const first = press()
  // A start counts from its request on.
  assert.deepEqual(await count(), [null, 1])
  const { room } = await first
  assert.deepEqual(await count(), [null, 1])
  const { room: second } = await press()
  assert.notEqual(second, room)
  assert.deepEqual([await count(), (await folders()).length], [[null, 2], 2])
  const [one, two] = await Promise.all([room, second].map(async id => recordOf(await services.projects.find(id))))
  // One that rests and one that waits for a limit work too.
  await changeOmakase(one, 'stop', {}, { now })
  await changeOmakase(two, 'wait', { until: new Date(state.at + HOUR).toISOString() }, { now })
  assert.deepEqual(await count(), [null, 2])
  const { room: third } = await press()
  assert.equal((await count())[1], 3)
  // Its proposal waits.
  await replan(one, now, { approved: false })
  assert.equal((await count())[1], 2)
  // Its owner is asked at the end.
  await rewrite(two, { deadline: new Date(state.at - 1).toISOString() })
  assert.equal((await count())[1], 1)
  await omakase.take(third)
  assert.equal((await count())[1], 0)
  // One whose record cannot be read counts, and refuses nothing.
  writeFileSync(omakaseFile(one), '{')
  assert.deepEqual(await count(), [null, 1])
  await press()
  assert.equal((await count())[1], 2)
  // A removed project works no longer, and nothing it was allowed stays.
  await services.projects.remove(third)
  assert.equal(omakase.now(third), null)
})

test('the requests of one press make one project and share its answer', async t => {
  const { context, state, services, press, folders } = await setup(t, { deps: { changeKit: async () => ({}) } })
  let rooms = 0
  services.rooms = { newConversation: async () => ({ id: `c${++rooms}` }), close: async () => {}, dispose: async () => {} }
  const once = (press_, body = {}) => press({ hours: 72, press: press_, ...body })
  // The core takes no start of a time to come, and the hour below passes on the server's clock.
  state.at -= 2 * HOUR
  const many = async () => (await folders()).length
  for (const wrong of ['', 'x'.repeat(65), 1, null, ['a']]) await assert.rejects(once(wrong), refusedWith('value'))
  const [first, again] = await Promise.all([once('a'), once('a')])
  assert.deepEqual([again, await many()], [first, 1])
  assert.deepEqual([await once('a', { hours: 24, direction: 'Other' }), await many()], [first, 1])
  // Different ones, and none, make one each.
  const others = await Promise.all([once('b'), press(), press()])
  assert.deepEqual([new Set([first, ...others].map(({ room }) => room)).size, await many()], [4, 4])
  // A refusal is shared, and after it the same press starts again.
  state.base = null
  const refused = await Promise.allSettled([once('c'), once('c')])
  assert.deepEqual(refused.map(({ reason }) => reason.data.reason), ['domain', 'domain'])
  assert.equal(refused[0].reason, refused[1].reason)
  state.base = 'preview.example'
  context.deps.changeKit = async () => { throw new Error('disk full') }
  await assert.rejects(once('c'), refusedWith('failed'))
  context.deps.changeKit = async () => ({})
  assert.equal((await once('c')).conversation, 'c5')
  // An hour after it succeeded it is forgotten.
  state.at += HOUR - 1
  assert.deepEqual(await once('a'), first)
  state.at += 1
  assert.notEqual((await once('a')).room, first.room)
})

test('the answers to one project are handled one after the other, and those to others do not wait', async t => {
  const { context, state, services, press } = await setup(t), { omakase } = services, now = () => state.at
  const rooms = [(await press()).room, (await press()).room]
  const runtimes = await Promise.all(rooms.map(async id => recordOf(await services.projects.find(id))))
  for (const runtime of runtimes) await replan(runtime, now, { approved: false })
  const { agentCatalog } = context.deps
  let open, reach, held = false
  const opened = new Promise(resolve => { open = resolve }), reached = new Promise(resolve => { reach = resolve })
  context.deps.agentCatalog = async (...args) => {
    if (!held) { held = true; reach(); await opened }
    return agentCatalog(...args)
  }
  const slow = Promise.allSettled([1, 2].map(() => omakase.approve(rooms[0], { version: 1 })))
  await reached
  assert.equal((await omakase.approve(rooms[1], { version: 1 })).state, 'building')
  assert.equal((await readOmakase(runtimes[0], { now })).state, 'proposing')
  open()
  const [first, second] = await slow
  assert.deepEqual([first.value.state, second.reason.data.reason], ['building', 'failed'])
  const kept = JSON.parse(readFileSync(path.join(webStateDir(context.env), 'omakase-consents.json'), 'utf8'))
  assert.deepEqual(rooms.map(id => kept[id].consent.cycle), [1, 1])
})

test('two projects are led at once, and what happens to one leaves the others as they were', async t => {
  const pace = { ...OMAKASE_LOOP }
  Object.assign(OMAKASE_LOOP, { lookMs: 10, waitMs: 1, heldMs: 10 })
  const { context, state, services, press, file } = await setup(t, { deps: { askOmakase: async () => ({ ok: true }) } }), { omakase } = services, now = () => state.at
  t.after(() => Object.assign(OMAKASE_LOOP, pace))
  const rooms = []
  for (let n = 0; n < 3; n++) rooms.push((await press()).room)
  const [kept, stopped, broken] = rooms
  const runtimes = new Map(await Promise.all(rooms.map(async id => [id, await recordOf(await services.projects.find(id))])))
  for (const runtime of runtimes.values()) await replan(runtime, now, { features: 1, approved: false })
  const runs = new Map(), proposed = [], failing = new Set(), run = id => ({ conversation: `run-${id}` })
  services.yammy = {
    now: id => runs.has(id) ? run(id) : null,
    stop: async id => { runs.get(id)?.resolve({ state: 'stopped', reason: 'owner', ...run(id) }); return true },
    propose: ({ id }, { omakase: name }) => {
      proposed.push([id, name])
      if (failing.has(id)) return Promise.reject(new Error('the disk is full'))
      return new Promise((resolve, reject) => runs.set(id, { resolve, reject })).finally(() => runs.delete(id))
    },
  }
  const until = async found => { for (let n = 0; !await found(); n++) { assert.ok(n < 1500, JSON.stringify(proposed)); await new Promise(resolve => setTimeout(resolve, 10)) } }
  for (const id of rooms) await omakase.approve(id, { version: 1 })
  // All of them work at the same time.
  await until(() => runs.size === 3)
  const mine = () => [readFileSync(omakaseFile(runtimes.get(kept)), 'utf8'), JSON.parse(readFileSync(file, 'utf8'))[kept], runs.get(kept)]
  const before = mine()
  assert.equal(before[1].consent.cycle, 1)
  assert.equal((await omakase.stop(stopped)).state, 'resting')
  await until(() => !runs.has(stopped))
  assert.deepEqual(mine(), before)
  assert.equal((await omakase.take(stopped)).state, 'taken')
  assert.deepEqual(mine(), before)
  failing.add(broken)
  runs.get(broken).reject(new Error('the disk is full'))
  await until(() => omakase.now(broken).state === 'asking')
  assert.deepEqual(mine(), before)
  // And it goes on to its own next step.
  await changeOmakase(runtimes.get(kept), 'foundation', { state: 'working' }, { now })
  await changeOmakase(runtimes.get(kept), 'foundation', { state: 'landed' }, { now })
  for (const state of ['working', 'landed']) await changeOmakase(runtimes.get(kept), 'design', { state }, { now })
  runs.get(kept).resolve({ state: 'complete', ...run(kept) })
  await until(() => proposed.some(([id, name]) => id === kept && name === 'f1'))
  assert.deepEqual(proposed.filter(([id]) => id === kept).map(([, name]) => name), ['foundation', 'f1'])
})

test('a proposal that waits is approved beside another project, and the approval needs a domain and two agents', async t => {
  const { state, services, press, sheet } = await setup(t), { omakase } = services, now = () => state.at
  const { room } = await press(), runtime = await recordOf(await services.projects.find(room))
  await replan(runtime, now, { approved: false })
  const { room: second } = await press()
  await replan(await recordOf(await services.projects.find(second)), now, { name: 'Bread Clock' })
  const before = readFileSync(omakaseFile(runtime), 'utf8')
  state.base = null
  await assert.rejects(omakase.approve(room, { version: 1 }), refusedWith('domain'))
  state.base = 'preview.example'
  const { tools } = state
  state.tools = { claude: tool('opus'), codex: { ...TOOLS.codex, loggedIn: false } }
  await assert.rejects(omakase.approve(room, { version: 1 }), refusedWith('agents'))
  state.tools = tools
  assert.equal(readFileSync(omakaseFile(runtime), 'utf8'), before)
  assert.equal((await omakase.approve(room, { version: 1 })).state, 'building')
  assert.equal((await sheet({})).atWork, 2)
})

test('a start is refused without two agents, without a domain, from an external session and for a wrong value, and leaves nothing', async t => {
  const { context, state, services, start, press, sheet, folders, file } = await setup(t)
  await assert.rejects(start({ body: { hours: 72 }, params: {} }), refusedWith('trusted'))
  for (const body of [undefined, { hours: 5 }, { hours: '72' }, { hours: 72, direction: 'x'.repeat(2001) }, { hours: 72, direction: {} }]) {
    await assert.rejects(start({ body, params: {}, device: 'phone' }), refusedWith('value'))
  }
  state.base = null
  assert.equal((await sheet({})).refusal, 'domain')
  await assert.rejects(press(), refusedWith('domain'))
  state.base = 'preview.example'
  // One tool with one model: a second account of it would be no second participant.
  state.tools = { claude: tool('opus'), codex: { ...TOOLS.codex, loggedIn: false } }
  assert.deepEqual((await sheet({})).agents.slice(0, 2), [{ tool: 'claude', ready: true, reason: null }, { tool: 'codex', ready: false, reason: 'signed-out' }])
  await assert.rejects(press(), refusedWith('agents'))
  // An account at its limit, which the lobby's record holds.
  state.tools = { claude: tool('opus'), codex: TOOLS.codex }
  await recordLimit(path.join(webStateDir(context.env), 'lobby'), { tool: 'codex', kind: 'usage-limit', resetAt: new Date(state.at + HOUR).toISOString() })
  assert.deepEqual((await sheet({})).agents[1], { tool: 'codex', ready: false, reason: 'quota' })
  await assert.rejects(press(), refusedWith('agents'))
  assert.deepEqual([await folders(), await services.projects.list(), existsSync(file)], [[], [], false])
})

test('a start that fails half-way leaves no folder, no project and no consent', async t => {
  const { context, services, press, folders, file } = await setup(t)
  const gone = async () => assert.deepEqual([await folders(), await services.projects.list(), existsSync(file)], [[], [], false])
  // The install of the second tool, after the repository and the first one.
  context.deps.changeKit = async (root, { layout }) => { if (layout === 'codex') throw new Error('disk full') }
  await assert.rejects(press(), error => refusedWith('failed')(error) && /disk full/.test(error.message))
  await gone()
  delete context.deps.changeKit
  // The room, after the registration.
  const { newConversation } = services.rooms
  services.rooms.newConversation = async () => { throw new Error('no room') }
  await assert.rejects(press(), error => refusedWith('failed')(error) && /no room/.test(error.message))
  await gone()
  services.rooms.newConversation = newConversation
  await press()
  assert.equal((await folders()).length, 1)
})

test('the settled name replaces the first one everywhere, also after a restart, and is cut and without control characters', async t => {
  const { state, context, services, press } = await setup(t)
  const { room, conversation } = await press()
  const [{ root, name: folder }] = await services.projects.list(), runtime = await limitsRuntime(root), now = () => state.at
  const long = `Bread\u0007 \u202e${'n'.repeat(60)}`
  await fs.rm(omakaseFile(runtime))
  await plannedOmakase(runtime, now)
  await rewrite(runtime, { product: { name: long, purpose: 'Times bread' } })
  await services.omakase.refresh({ id: room, root })
  const shown = `Bread ${'n'.repeat(34)}`
  const look = async () => {
    const [project] = await services.projects.list()
    assert.deepEqual([project.name, project.root, (await services.rooms.list())[0].name], [shown, root, shown])
    // The folder still finds it.
    for (const key of [room, folder, shown]) assert.equal((await services.projects.find(key)).id, room)
    const seen = services.omakase.now(room)
    assert.deepEqual([seen.step, seen.named, seen.conversation], ['foundation', true, conversation])
  }
  await look()
  services.omakase = undefined
  services.omakase = await create(context)
  await look()
  // Taken over, it is an ordinary room that keeps its name.
  await changeOmakase(runtime, 'take', {}, { now })
  await services.omakase.refresh({ id: room, root })
  assert.deepEqual([services.omakase.now(room), (await services.projects.list())[0].name], [null, shown])
})

// A project of the server without a repository or a session: the core's own functions run on the record alone. `display`: the
// language of the server. `language`: the recorded one, none for an older record.
async function recorded(t, { display = 'en', language } = {}) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gusta-web-omakase-'))), runtime = path.join(temp, 'runtime'), root = path.join(temp, 'app')
  const before = process.env.XDG_CONFIG_HOME, env = { HOME: temp, XDG_STATE_HOME: path.join(temp, 'state') }, written = []
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => {
    before === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = before
    await fs.rm(temp, { recursive: true, force: true })
  })
  await setUiLanguage(display)
  await fs.mkdir(root)
  const id = projectId(root), core = { limitsRuntime: () => runtime, readOmakase, changeOmakase }, project = { id, name: 'app', root }
  const file = path.join(webStateDir(env), 'omakase-consents.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ [id]: { conversation: 'c1', consent: { cycle: 1, at: 'then' } } }))
  const context = { env, journal: createJournal({ dir: path.join(webStateDir(env), 'events') }), services: {
    projects: { list: async () => [project], find: async key => key === id ? project : null }, previews: { productAddress: label => `https://${label}.preview.example` },
    rooms: { write: async (...args) => { written.push(args[2]); return true }, omakaseChanged: async () => {}, flag: async () => {} },
  }, deps: { projectAccess: async () => ({ project: { home: temp }, path: async () => '', as: async () => ({ code: 1 }), invoke: async (module, name, ...args) => core[name](...args) }), agentCatalog: async () => buildCatalog(TOOLS, Object.keys(TOOLS)) } }
  const change = await plannedOmakase(runtime, Date.now, { language })
  const service = await create(context), table = routes(context, service)
  const call = (name, body, { room = id, device = 'phone' } = {}) => table.find(({ method, path: at }) => method === CONTRACT.routes[name].method && at === CONTRACT.routes[name].path).handler({ params: { id: room }, body, device })
  return { id, core, change, call, written, read: () => readOmakase(runtime), bytes: () => readFileSync(omakaseFile(runtime), 'utf8'), kept: () => JSON.parse(readFileSync(file, 'utf8'))[id] }
}

test('language: a start gives the documents and the record the language of the screen, else that of the server', async t => {
  const { root, state, services, press, folders } = await setup(t, { deps: { changeKit: async () => ({}) } })
  services.rooms = { newConversation: async () => ({ id: 'c1' }), close: async () => {}, dispose: async () => {} }
  for (const language of [null, 'fr', '', 'KO', ['ko']]) await assert.rejects(press({ hours: 72, language }), error => refusedWith('value')(error) && /ko or en/.test(error.message))
  assert.deepEqual(await folders(), [])
  for (const [display, language, expected] of [['en', 'ko', 'ko'], ['ko', 'en', 'en'], ['ko', undefined, 'ko'], ['en', undefined, 'en']]) {
    await setUiLanguage(display)
    const { room } = await press({ hours: 72, language }), [name] = await folders(), target = path.join(root, name)
    assert.match(readFileSync(path.join(target, 'spec/STATE.md'), 'utf8'), new RegExp(`lang: ${expected}\\b`), `${display} ${language}`)
    assert.equal((await readOmakase(await limitsRuntime(target), { now: () => state.at })).language, expected, `${display} ${language}`)
    await services.projects.remove(room)
    await fs.rm(target, { recursive: true })
  }
})

test('language: more takes that of the screen, else the recorded one, else that of the server', async t => {
  const KOREAN = /^이 내용으로/, ENGLISH = /^The work goes on/
  for (const [display, language, sent, expected] of [['en', 'en', 'ko', 'ko'], ['en', undefined, 'ko', 'ko'], ['en', 'ko', undefined, 'ko'], ['ko', 'en', undefined, 'en'], ['ko', undefined, undefined, 'ko'], ['en', undefined, undefined, 'en']]) {
    const what = `${display} ${language} ${sent}`, project = await recorded(t, { display, language })
    await project.change('error', {})
    const before = [project.bytes(), project.kept()]
    for (const wrong of [null, 'fr']) await assert.rejects(project.call('moreOmakase', { hours: 24, text: 'More.', language: wrong }), refusedWith('value'))
    assert.deepEqual([project.bytes(), project.kept()], before, what)
    await project.call('moreOmakase', { hours: 24, text: 'More.', language: sent })
    const { cycle, language: now } = await project.read()
    assert.deepEqual([cycle, now, project.kept().consent], [2, expected, null], what)
    assert.match(project.written.at(-1).answer, expected === 'ko' ? KOREAN : ENGLISH, what)
  }
})

test('language: a paired device changes that of work in progress alone, and never what the press allowed', async t => {
  const project = await recorded(t, { language: 'ko' }), set = (language, options) => project.call('languageOmakase', { language }, options)
  const allowed = project.kept()
  assert.deepEqual([await set('en'), (await project.read()).language], [{ changed: true }, 'en'])
  const same = project.bytes()
  assert.deepEqual([await set('en'), project.bytes()], [{ changed: false }, same])
  await project.change('stop', {})
  assert.deepEqual([await set('ko'), (await project.read()).language, (await project.read()).state], [{ changed: true }, 'ko', 'resting'])
  await project.change('go-on', {})

  // Trust, then the language, then the room.
  const before = project.bytes()
  await assert.rejects(set('fr', { device: null, room: 'other' }), error => refusedWith('trusted')(error) && /sets the language/.test(error.message))
  for (const [name, body] of [['startOmakase', { hours: 24, language: 'en' }], ['moreOmakase', { hours: 24, text: 'x', language: 'en' }], ['languageOmakase', { language: 'en' }]]) {
    await assert.rejects(project.call(name, body, { device: null }), refusedWith('trusted'))
  }
  for (const language of [undefined, null, 'fr']) await assert.rejects(set(language, { room: 'other' }), refusedWith('value'))
  await assert.rejects(project.call('languageOmakase'), refusedWith('value'))
  await assert.rejects(set('en', { room: 'other' }), { statusCode: 404 })
  assert.equal(project.bytes(), before)

  await project.change('error', {})
  const ended = project.bytes()
  assert.deepEqual([await set('en'), project.bytes(), project.kept()], [{ changed: false }, ended, allowed])

  const older = await recorded(t), old = older.bytes()
  assert.deepEqual([await older.call('languageOmakase', { language: 'ko' }), older.bytes()], [{ changed: false }, old])
  // A record that cannot be written is no unchanged one.
  older.core.changeOmakase = async () => { throw new Error('disk full') }
  await assert.rejects(older.call('languageOmakase', { language: 'ko' }), /disk full/)
  older.core.changeOmakase = async () => ({ ok: false, reason: 'no-record', message: 'none' })
  assert.deepEqual(await older.call('languageOmakase', { language: 'ko' }), { changed: false })
})

test('with the two users everything in the folder is written as the project user', { skip: process.platform !== 'linux' }, async t => {
  const received = [], inputs = new Map(), copy = '/opt/gusta-hyper-running', checkout = new URL('../', import.meta.url).href
  const ids = { gusta: 990, 'gusta-work': 991 }, ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const call = async (command, args, options) => {
    if (command === 'getent') return ok(`${args[1]}:x:${ids[args[1]]}:1::/home/${args[1]}:/bin/bash\n`)
    if (command === 'stat') return ok(args.slice(2).map(file => file.startsWith('/etc/gusta-hyper/') ? '0 81a4' : '0 41ed').join('\n'))
    if (command === 'cat') return ok(`${ids[path.basename(args[0])]}\n`)
    if (command === 'id') return ok('gusta-work\n')
    received.push(args)
    inputs.set(args, options?.input)
    if (args[1] === 'install') { await fs.mkdir(args.at(-1), { recursive: true }); return ok() }
    const [program, ...rest] = args.slice(args.indexOf('--') + 1).map(arg => arg === `${copy}/bin/node` ? process.execPath : arg.replace(`file://${copy}/gusta/`, checkout))
    return run(program, rest, { ...options, env: { ...options.env, ...IDENTITY, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME } })
  }
  const { root, context, services, press, folders } = await setup(t, { deps: { projectAccess: ({ env }) => projectAccess({ env, call, uid: 990, platform: 'linux' }) } })
  // The rooms are not what is looked at, and their sessions need a real host.
  services.rooms = { newConversation: async () => ({ id: 'c1' }), close: async () => {}, dispose: async () => {} }
  const own = [], { fs: io = fs } = context.deps
  context.deps.fs = { ...io, mkdir: async (...args) => { own.push(args[0]); return fs.mkdir(...args) } }
  services.projects = projectsModule.create(context)
  const { room } = await press({ hours: 72, language: 'ko' })
  const [name] = await folders(), target = path.join(root, name)
  assert.equal(room, projectId(target))
  assert.deepEqual(JSON.parse(inputs.get(received.find(args => args.at(-1) === 'beginDocuments'))).args, [target, 'ko'])
  assert.deepEqual(own, [], 'the service user makes no folder')
  assert.deepEqual(received.filter(args => args[1] === 'install').map(args => args.slice(1)),
    [path.join(root, '.gusta-worktrees'), target].map(folder => ['install', '-d', '-m', '2750', '-o', 'gusta-work', '-g', 'gusta', folder]))
  const invoked = received.filter(args => args.includes('--input-type=module')).map(args => { assert.equal(args[3], 'gusta-work'); return args.at(-1) })
  assert.deepEqual(invoked.filter(name => ['beginRepository', 'changeKit', 'beginDocuments', 'changeOmakase'].includes(name)), ['beginRepository', 'changeKit', 'changeKit', 'beginDocuments', 'changeOmakase'])
  assert.equal(out(target, 'status', '--porcelain', '--untracked-files=all'), '')
})

test('the server serves the start to a paired device alone', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gusta-omakase-server-')), env = { XDG_STATE_HOME: dir }
  const stubs = { projects: { list: async () => [] }, conversations: {}, rooms: {} }
  const modules = { './web-yammy.mjs': { create: () => ({ resume: async () => {} }), routes: () => [] }, './web-omakase.mjs': { create, routes } }
  const server = await createWebServer({ env, root: dir, settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601' }, deps: {
    loadModule: async specifier => {
      const stub = stubs[Object.keys(SERVICES).find(name => SERVICES[name] === specifier)]
      return modules[specifier] ?? (stub ? { create: () => stub } : null)
    }, clientDist: path.join(dir, 'dist'), log: () => {} } })
  t.after(async () => { await server.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const post = (target, body, headers) => fetch(`${server.context.controlUrl}${target}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
  const { path: start } = CONTRACT.routes.startOmakase
  assert.equal((await post(start, { hours: 72 })).status, 401)
  const paired = await post('/api/pair', { code: (await callLocal('/local/pair-code', {}, { env })).code })
  const answer = await post(start, { hours: 72 }, { cookie: paired.headers.get('set-cookie').split(';')[0] })
  // No domain is connected here: the device itself was let through.
  assert.deepEqual([answer.status, (await answer.json()).reason], [409, 'domain'])
})
