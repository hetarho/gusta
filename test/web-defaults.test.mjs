import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { CONTRACT } from '../src/web-contract.mjs'
import { askedCard, create, projectStore, routes } from '../src/web-defaults.mjs'
import * as learned from '../src/learned-defaults.mjs'
import * as style from '../src/answer-style.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'

const { LEARNED_LIMITS } = learned
const STORE = { list: learned.defaultList, confirm: learned.defaultConfirm, refuse: learned.defaultRefuse, remove: learned.defaultRemove, add: learned.defaultAdd }
const NO_STYLE = { kept: null, waiting: null }
const READS = ['list', 'styleWaiting']
const TALKS = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']

// `users`: the server has a project user. Its sessions have no file of every project, the server's process has one.
async function setup(t, { users = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-defaults-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'app'), runtime = path.join(dir, 'runtime'), machine = path.join(dir, 'server/LEARNED.json')
  const styleFile = path.join(dir, 'server/STYLE.json')
  await mkdir(root)
  let time = Date.parse('2026-01-01T10:00:00Z'), ids = 0
  const now = () => new Date(time), newId = () => 'id' + ++ids
  const writers = [], told = []
  // The two calls of the style go through the real table of the project user, which finds the runtime folder itself.
  const asProject = (name, input) => { writers.push(['project', name]); return name.startsWith('style') ? projectStore(root, name, input) : STORE[name]({ runtime, machine: users ? null : machine, now, newId }, input) }
  execFileSync('git', ['init', '-q', root])
  const styleRuntime = runtimeRoot(await inspectWorkspace({ targetRoot: root }))
  // The owner's two answers in a conversation of the room: the pick waits there.
  const pick = async (conversation, report = '1') => {
    const context = { runtime: styleRuntime, conversation, room: true, now, random: () => 0.5 }
    for (const kind of style.STYLE_KINDS) await style.styleSamples(context, { kind, language: 'ko' })
    return style.stylePick(context, { report, decision: '2' })
  }
  const access = users ? { invoke: async (module, name, at, ...args) => {
    assert.deepEqual([module, name, at], ['./web-defaults.mjs', 'projectStore', root])
    return JSON.parse(JSON.stringify(await asProject(...args)))
  } } : null
  // Nothing of a room but a told line: any other use would open an engine or a session.
  const rooms = new Proxy({ tell: async (id, text, conversation) => {
    told.push({ id, text, conversation })
    await (await openConversation(root, conversation, { keepId: true })).tell(text, { at: now().toISOString() })
  } }, { get: (target, name) => name in target ? target[name] : assert.fail(`rooms.${String(name)} was used`) })
  const context = { env: {}, services: { rooms, projects: { find: async id => id === 'a' ? { id, root } : undefined } },
    deps: { projectAccess: async () => access, project: (at, name, input) => asProject(name, input), now, styleFile,
      global: (name, input) => { writers.push(['server', name]); return STORE[name]({ runtime: path.join(dir, 'server-state'), machine, now, newId }, input) } } }
  const [list, change] = routes(context, create(context)).map(({ handler }) => handler)
  // The coordinator's record in a conversation of the room, a day apart.
  const said = async (conversation, input) => {
    time += 86400000
    return learned.note({ runtime, machine: null, now, newId, conversation }, input)
  }
  const thrice = async line => { let last; for (const talk of TALKS) last = await said(talk, { line }); return last.candidate.id }
  return {
    root, runtime, machine, styleFile, styleRuntime, pick, writers, told, said, thrice,
    card: conversation => askedCard({ root, conversation, users: access, call: (at, name, input) => asProject(name, input) }), fill: scope => Promise.all(Array.from({ length: LEARNED_LIMITS.defaults }, (_, index) =>
      learned.defaultAdd({ runtime, machine, now, newId }, { line: 'filler ' + index, global: scope === 'global' }))),
    list: (id = 'a') => list({ params: { id } }), change: (body, id = 'a') => change({ params: { id }, body }),
    file: at => readFile(at, 'utf8').then(JSON.parse, () => null),
  }
}

test('the routes are the room\'s own, and the lobby has none', () => {
  assert.deepEqual(CONTRACT.routes.roomDefaults, { method: 'GET', path: '/api/rooms/:id/defaults' })
  assert.deepEqual(CONTRACT.routes.changeRoomDefault, { method: 'POST', path: '/api/rooms/:id/defaults' })
  assert.deepEqual(Object.values(CONTRACT.routes).filter(({ path: at }) => /defaults/.test(at)).length, 2)
})

test('a room lists its defaults with scope and day and its candidates with their count, refused ones left out', async t => {
  const room = await setup(t)
  assert.deepEqual(await room.list(), { defaults: [], candidates: [], conversations: LEARNED_LIMITS.conversations, style: NO_STYLE })
  const first = (await room.said(TALKS[0], { line: 'first line' })).candidate.id
  const second = (await room.said(TALKS[0], { line: 'second line' })).candidate.id
  await room.said(TALKS[1], { repeat: first })
  const third = (await room.said(TALKS[1], { line: 'third line' })).candidate.id
  await room.change({ action: 'refuse', id: second })
  assert.deepEqual((await room.change({ action: 'confirm', id: third, scope: 'global' })).defaults, [{ id: 'id4', line: 'third line', scope: 'global', at: '2026-01-05' }])
  const { defaults, candidates, conversations } = await room.change({ action: 'confirm', id: first })
  assert.deepEqual(defaults.map(({ line, scope, at }) => [line, scope, at]), [['first line', 'project', '2026-01-05'], ['third line', 'global', '2026-01-05']])
  assert.deepEqual([candidates, conversations], [[], 3])
  await room.said(TALKS[0], { line: 'fourth line' })
  assert.deepEqual((await room.list()).candidates, [{ id: 'id6', line: 'fourth line', counted: 1, days: ['2026-01-06'], asked: null }])
  // Removing: a default of every project goes for every project, a candidate and a default of the project by their id.
  for (const { id } of [...defaults, { id: 'id6' }]) await room.change({ action: 'remove', id })
  assert.deepEqual(await room.list(), { defaults: [], candidates: [], conversations: 3, style: NO_STYLE })
  assert.deepEqual((await room.file(room.machine)).defaults, [])
  // Nothing was told: no card had asked about any of them.
  assert.deepEqual(room.told, [])
  await assert.rejects(room.list('b'), { statusCode: 404 })
})

test('the asked candidate waits in its conversation until the answer, which stays there as one line', async t => {
  const room = await setup(t)
  const id = await room.thrice('sample line')
  const days = ['2026-01-02', '2026-01-03', '2026-01-04']
  const card = () => room.card(TALKS[2])
  const { at, ...shown } = await card()
  assert.deepEqual([shown, at], [{ id, line: 'sample line', days }, '2026-01-04T10:00:00.000Z'])
  assert.equal(await room.card(TALKS[1]), undefined)
  // Opened again, unanswered: the list names the conversation that asked.
  assert.deepEqual((await room.list()).candidates, [{ id, line: 'sample line', counted: 3, days, asked: TALKS[2] }])
  const answer = await room.change({ action: 'confirm', id })
  assert.match(answer.told, /default of this project: "sample line"\. The menu's learned defaults remove it\./)
  assert.deepEqual(room.told, [{ id: 'a', text: answer.told, conversation: TALKS[2] }])
  assert.deepEqual(answer.candidates, [])
  // A server started again reads the answer from the conversation's own store.
  const again = await openConversation(room.root, TALKS[2], { keepId: true })
  assert.deepEqual((await again.read(TALKS[2])).told, [answer.told])
  assert.equal(await card(), undefined)
  // A second press finds nothing to answer.
  await assert.rejects(room.change({ action: 'confirm', id }), { statusCode: 404, data: { reason: 'gone' } })
  const other = await room.thrice('another line')
  const refused = await room.change({ action: 'refuse', id: other })
  assert.match(refused.told, /^Not a default: "another line"\.$/)
  assert.deepEqual(refused.candidates, [])
  await assert.rejects(room.change({ action: 'refuse', id: other }), { statusCode: 404 })
})

test('a full list refuses with its reason and writes nothing', async t => {
  for (const scope of CONTRACT.learnedScopes) {
    const room = await setup(t)
    const id = await room.thrice('sample line')
    await room.fill(scope)
    const before = [await room.file(room.machine), await room.file(path.join(room.runtime, 'learned.json'))]
    await assert.rejects(room.change({ action: 'confirm', id, scope }), error => {
      assert.deepEqual([error.statusCode, error.data], [409, { reason: 'full', scope }])
      assert.match(error.message, new RegExp(`already holds ${LEARNED_LIMITS.defaults} defaults`))
      return true
    })
    assert.deepEqual([await room.file(room.machine), await room.file(path.join(room.runtime, 'learned.json'))], before)
    assert.deepEqual(room.told, [])
    assert.equal((await room.list()).candidates[0].asked, TALKS[2])
  }
})

test('with the two users the server\'s process writes a default of every project, and the project user never does', async t => {
  const room = await setup(t, { users: true })
  const id = await room.thrice('sample line')
  room.writers.length = 0
  const answer = await room.change({ action: 'confirm', id, scope: 'global' })
  assert.deepEqual(answer.defaults, [{ id: 'id2', line: 'sample line', scope: 'global', at: '2026-01-04' }])
  assert.match(answer.told, /default of every project/)
  assert.deepEqual((await room.file(room.machine)).defaults.map(item => item.line), ['sample line'])
  assert.deepEqual((await room.file(path.join(room.runtime, 'learned.json'))).candidates, [])
  // The project user read its list and dropped the candidate. The line itself went through the server.
  assert.deepEqual(room.writers.filter(([, name]) => !READS.includes(name)), [['server', 'add'], ['project', 'remove']])
  room.writers.length = 0
  assert.deepEqual((await room.change({ action: 'remove', id: 'id2' })).defaults, [])
  assert.deepEqual(room.writers.filter(([, name]) => !READS.includes(name)), [['server', 'remove']])
})

test('a request that names no action, id or scope of the contract is refused before anything is read', async t => {
  const room = await setup(t)
  for (const body of [undefined, {}, { action: 'add', id: 'x' }, { action: 'confirm' }, { action: 'confirm', id: 'x', scope: 'lobby' }, { action: 'remove', id: 7 }]) {
    await assert.rejects(room.change(body), { statusCode: 400, data: { reason: 'value' } })
  }
  assert.deepEqual(room.writers, [])
  await assert.rejects(room.change({ action: 'remove', id: 'none' }), { statusCode: 404, data: { reason: 'gone' } })
})

test('the later pick waits alone, and a press keeps it for every project and tells its conversation', async t => {
  await setUiLanguage('en')
  const room = await setup(t, { users: true })
  await room.pick(TALKS[0])
  const later = await room.pick(TALKS[1], '3')
  const line = style.styleNames('en', later)
  assert.deepEqual((await room.list()).style, { kept: null, waiting: { line, asked: TALKS[1] } })
  room.writers.length = 0
  const answer = await room.change({ action: 'keepStyle' })
  const { at } = await room.file(room.styleFile)
  assert.deepEqual(answer.style, { kept: { line, at: at.slice(0, 10) }, waiting: null })
  assert.equal(answer.told, `Every project now uses this writing style: ${line}. The menu's learned defaults remove it.`)
  assert.deepEqual(room.told, [{ id: 'a', text: answer.told, conversation: TALKS[1] }])
  // The project user touched the project's file only.
  assert.deepEqual(room.writers.filter(([, name]) => !READS.includes(name)), [['project', 'styleDrop']])
  for (const action of ['keepStyle', 'refuseStyle']) await assert.rejects(room.change({ action }), { statusCode: 404, data: { reason: 'gone' } })
  assert.deepEqual((await room.change({ action: 'removeStyle' })).style, NO_STYLE)
  assert.equal(await room.file(room.styleFile), null)
  await assert.rejects(room.change({ action: 'removeStyle' }), { statusCode: 404, data: { reason: 'gone' } })
})

test('a refusal drops the waiting pick alone, and a pick with an unknown name counts as none', async t => {
  await setUiLanguage('ko')
  t.after(() => setUiLanguage('en'))
  const room = await setup(t)
  const kept = { language: 'ko', report: 'notes', decision: 'plain' }
  await style.styleKeep({ machine: room.styleFile }, kept)
  const picked = await room.pick(TALKS[0])
  const answer = await room.change({ action: 'refuseStyle' })
  assert.equal(answer.told, `이 문체를 쓰지 않습니다: ${style.styleNames('ko', picked)}.`)
  assert.deepEqual([answer.style.kept.line, answer.style.waiting], [style.styleNames('ko', kept), null])
  await room.pick(TALKS[0])
  const file = style.styleFile(room.styleRuntime), doc = await room.file(file)
  for (const wrong of [{ report: 'loud' }, { language: 'fr' }]) {
    await writeFile(file, JSON.stringify({ ...doc, waiting: { ...doc.waiting, ...wrong } }))
    assert.equal((await room.list()).style.waiting, null)
    await assert.rejects(room.change({ action: 'keepStyle' }), { statusCode: 404, data: { reason: 'gone' } })
  }
})
