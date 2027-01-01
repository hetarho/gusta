import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { allowRoute, filterEvent } from '../src/publish-external-allow.mjs'
import { createLiveStore } from '../src/publish-live-store.mjs'
import { CONTRACT, SERVICES, webStateDir } from '../src/web-contract.mjs'
import { create, landedCommit, LETTERS, routes } from '../src/web-letters.mjs'
import * as roomsModule from '../src/web-rooms.mjs'

const STATE = path.resolve('/state'), FILE = path.join(webStateDir({ XDG_STATE_HOME: STATE }), 'letters.json')
const SHA = 'a'.repeat(40), SECRET = 'sk-value-12345678'
const TEXTS = { what: 'Add an export.', why: 'The report needs it.', done: 'The export opens.' }
const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })

function memoryFs() {
  const files = new Map()
  return {
    files, mkdirSync() {},
    readFileSync(file) { if (!files.has(file)) throw missing(); return files.get(file).text },
    writeFileSync(file, text, { mode }) { files.set(file, { text, mode }) },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from) },
    rmSync(file) { files.delete(file) },
  }
}

// Projects a to d. Conversation `a1` is one of a, and so on. `w-<id>` is the conversation of the work on a letter.
function setup({ fs = memoryFs(), ...deps } = {}) {
  let time = Date.parse('2026-01-01T00:00:00Z')
  const projects = ['a', 'b', 'c', 'd'].map(id => ({ id, name: `app-${id}`, root: `/srv/${id}` }))
  const events = [], marked = new Set(), external = new Set(), omakase = new Set(), last = new Map(projects.map(({ id }) => [`room:${id}`, `${id}1`]))
  const conversations = {
    resolve: async (place, id) => {
      if (id === undefined || id === null) return last.get(place)
      if (!id.startsWith(place.slice(5))) throw Object.assign(new Error('unknown'), { statusCode: 404 })
      return id
    },
    last: place => last.get(place) ?? null, marked: (place, id) => marked.has(id),
  }
  const context = {
    env: { XDG_STATE_HOME: STATE }, clock: () => time += 1000,
    journal: { append: (stream, kind, data) => events.push({ stream, kind, data }), since: () => [], subscribe: () => () => {} },
    services: { projects: { list: async () => projects }, conversations, rights: { isExternal: id => external.has(id), forget: async id => { external.delete(id) } }, omakase: { now: id => omakase.has(id) ? {} : null, leave: async () => {} } },
    deps: { fs, projectAccess: async () => null, heldSecrets: async () => [], liveStore: { holdsSecret: () => false },
      landedCommit: async () => ({ branch: 'main', commit: SHA, landed: true }), ...deps },
  }
  const letters = create(context), table = routes(context, letters)
  // Calls a route as the server does.
  const project = async (id, method, body, query = '') => table.find(route => route.project && route.method === method).handler({ project: id, body, query: new URLSearchParams(query) })
  const device = async (name, params, body) => table.find(({ method, path }) => method === CONTRACT.routes[name].method && path === CONTRACT.routes[name].path).handler({ params, body })
  const send = (from, to, more) => project(from, 'POST', { action: 'send', to, ...TEXTS, conversation: `${from}1`, ...more })
  const press = (room, letter, answer, more) => device('answerLetter', { id: room, letter }, { answer, ...more })
  const read = async (room, id) => (await device('letters', { id: room })).letters.find(letter => letter.id === id)
  const stored = () => JSON.parse(fs.files.get(FILE).text)
  return { fs, context, projects, events, marked, external, omakase, last, letters, project, device, send, press, read, stored }
}

// Allows the letter and gives it the conversation of its work, as the next step of the server does.
async function work(world, id, room) {
  await world.press(room, id, 'allow')
  const state = world.stored()
  state.letters.find(letter => letter.id === id).to.work = `${room}-work`
  world.fs.files.set(FILE, { text: JSON.stringify(state) })
  return setup({ fs: world.fs })
}
const refused = (promise, statusCode, words) => assert.rejects(promise, error => {
  assert.equal(error.statusCode, statusCode, error.message)
  assert.match(error.message, words)
  return true
})

test('a letter is stored, shown at both ends and survives a restart', async () => {
  assert.deepEqual(Object.keys(SERVICES).slice(Object.keys(SERVICES).indexOf('rights'), Object.keys(SERVICES).indexOf('rights') + 2), ['rights', 'letters'])
  const world = setup()
  const sent = await world.send('a', 'app-b', { from: 'c', project: 'c' })
  assert.match(sent.id, /^[0-9a-f]{16}$/)
  const base = { id: sent.id, ...TEXTS, parent: null, state: 'waiting', at: '2026-01-01T00:00:01.000Z', commit: null, text: null }
  // The sender is the token's, and the channel names no conversation of the other side.
  assert.deepEqual(sent, { ...base, from: { project: 'a', name: 'app-a', conversation: 'a1' }, to: { project: 'b', name: 'app-b' } })
  assert.deepEqual(world.events, ['a', 'b'].map(project => ({ stream: `room:${project}`, kind: 'letter', data: { project, id: sent.id } })))
  assert.equal(world.fs.files.get(FILE).mode, 0o600)
  const again = setup({ fs: world.fs })
  const whole = { ...base, from: sent.from, to: { project: 'b', name: 'app-b', conversation: 'b1', work: null } }
  for (const room of ['a', 'b']) assert.deepEqual(await again.device('letters', { id: room }), { letters: [whole], stopped: [] })
  assert.deepEqual(await again.project('b', 'GET', undefined, `id=${sent.id}`), { ...base, from: { project: 'a', name: 'app-a' }, to: whole.to })
  await refused(again.project('c', 'GET', undefined, `id=${sent.id}`), 404, /no such letter/)
  assert.deepEqual(await again.project('a', 'GET'), { projects: again.projects.slice(1) })
  // A conversation of another project is not the sender's.
  assert.equal((await again.send('a', 'c', { conversation: 'b1' })).from.conversation, null)
  await refused(again.project('a', 'POST', { action: 'allow', id: sent.id }), 400, /action must be/)
})

test('a letter takes its steps alone, each by its own side', async () => {
  const world = setup(), { id } = await world.send('a', 'b')
  const act = (project, action, more) => world.project(project, 'POST', { action, id, text: 'It is there.', commit: SHA, ...more })
  for (const action of ['done', 'fail']) await refused(act('b', action), 409, /letter is waiting/)
  await refused(act('b', 'withdraw'), 409, /Only the project that sent/)
  await refused(world.press('a', id, 'allow'), 404, /no such letter/)
  await refused(world.press('b', id, 'withdraw'), 404, /no such letter/)
  await refused(world.press('a', id, 'end'), 409, /still waits/)
  await refused(world.press('b', id, 'yes'), 400, /answer must be/)
  assert.equal((await world.press('b', id, 'allow')).letters[0].state, 'working')
  for (const answer of ['allow', 'refuse']) await refused(world.press('b', id, answer), 409, /letter is working/)
  await refused(act('a', 'withdraw'), 409, /letter is working/)
  for (const action of ['done', 'fail']) await refused(act('a', action), 409, /Only the project that got/)
  // The server alone takes one back, when the room could not take it.
  world.letters.giveBack(id)
  assert.equal((await world.read('b', id)).state, 'waiting')
  await world.press('b', id, 'allow')
  world.external.add('b')
  const done = await act('b', 'done', { commit: 'aaaaaaa' })
  assert.deepEqual([done.state, done.commit, done.text], ['done', SHA, 'It is there.'])
  assert.equal(world.stored().letters[0].to.external, true)
  for (const action of ['done', 'fail']) await refused(act('b', action), 409, /letter is done/)
  await refused(world.press('a', id, 'end'), 409, /letter is done/)

  const second = await world.send('a', 'b')
  await world.press('b', second.id, 'allow')
  await world.press('a', second.id, 'end')
  const told = await world.read('a', second.id)
  assert.deepEqual([told.state, /owner stopped waiting/.test(told.text)], ['failed', true])
  const third = await world.send('a', 'b')
  assert.equal((await world.project('a', 'POST', { action: 'withdraw', id: third.id })).state, 'withdrawn')
  const fourth = await world.send('a', 'b')
  await world.press('b', fourth.id, 'allow')
  assert.deepEqual([(await world.project('b', 'POST', { action: 'fail', id: fourth.id, text: 'No.' })).state, (await world.read('b', third.id)).state], ['failed', 'withdrawn'])
})

test('a refusal keeps the words and can stop the sender, which the owner takes back', async () => {
  const world = setup(), one = await world.send('a', 'b'), two = await world.send('a', 'b', { what: 'Another.' })
  await refused(world.press('b', one.id, 'refuse', { words: 'x'.repeat(LETTERS.wordsChars + 1) }), 400, /longer than 500/)
  const view = await world.press('b', one.id, 'refuse', { words: 'Not now.', stop: true })
  assert.deepEqual([view.letters[0].state, view.letters[0].text, view.stopped], ['refused', 'Not now.', [{ id: 'a', name: 'app-a' }]])
  await refused(world.send('a', 'b', { what: 'Third.' }), 409, /owner has stopped/)
  // One that waited still waits for its answer, and another receiver is not concerned.
  assert.equal((await world.read('b', two.id)).state, 'waiting')
  await world.send('a', 'c')
  const again = setup({ fs: world.fs })
  assert.deepEqual((await again.device('takeLetters', { id: 'b', project: 'a' })).stopped, [])
  assert.deepEqual(again.events, [{ stream: 'room:b', kind: 'letter', data: { project: 'b', id: null } }])
  await again.send('a', 'b', { what: 'Third.' })
})

test('the form, an unknown receiver, the own project and the limits refuse a letter', async () => {
  const world = setup()
  for (const name of ['what', 'why', 'done']) {
    for (const text of [undefined, ' ', 7]) await refused(world.send('a', 'b', { [name]: text }), 400, new RegExp(`"${name}"`))
    await refused(world.send('a', 'b', { [name]: 'x'.repeat(LETTERS.textChars + 1) }), 400, /longer than 2000/)
  }
  await refused(world.send('a', 'none'), 404, /no such project/)
  await refused(world.send('a', 'a'), 409, /this project itself/)
  world.projects[2].name = 'app-b'
  await refused(world.send('a', 'app-b'), 409, /More than one project/)
  assert.equal(world.fs.files.size, 0)
  await world.send('a', 'b', { what: 'x'.repeat(LETTERS.textChars) })
  await refused(world.send('a', 'b', { what: ` ${'x'.repeat(LETTERS.textChars - 1)}x`.slice(1) }), 409, /already open/)
  // Two at the same time do not pass together either.
  const both = await Promise.allSettled([world.send('a', 'b'), world.send('a', 'b', { what: ` ${TEXTS.what}\n` })])
  assert.deepEqual(both.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  for (let n = 2; n < LETTERS.open; n += 1) await world.send('a', 'b', { what: `Letter ${n}` })
  await refused(world.send('a', 'b', { what: 'One more' }), 409, /which is the limit/)
  await world.send('b', 'a')
})

test('a chain has two letters at most and never comes back to a project in it', async () => {
  const first = setup(), { id } = await first.send('a', 'b'), world = await work(first, id, 'b')
  await refused(world.send('b', 'a', { conversation: 'b-work' }), 409, /already part of this chain/)
  // Another conversation of the project belongs to no chain.
  assert.equal((await world.send('b', 'a')).parent, null)
  const second = await world.send('b', 'c', { conversation: 'b-work' })
  assert.equal(second.parent, id)
  await refused(world.send('b', 'd', { conversation: 'b-work' }), 409, /chain of 2 letters/)
  const next = await work(world, second.id, 'c')
  await refused(next.send('c', 'a', { conversation: 'c-work' }), 409, /already part of this chain/)
  await refused(next.send('c', 'd', { conversation: 'c-work' }), 409, /chain of 2 letters/)
})

test('a conversation that a planning agent leads sends no letter', async () => {
  const world = setup()
  world.marked.add('a1')
  await refused(world.send('a', 'b'), 409, /planning agent leads/)
  await world.send('a', 'b', { conversation: 'a2' })
  world.omakase.add('c')
  await refused(world.send('c', 'b'), 409, /planning agent leads/)
  world.marked.clear()
  world.omakase.clear()
  await world.send('a', 'c')
  await world.send('c', 'b')
})

test('a known secret value of the writing project is refused in a letter and in its answer', async () => {
  // The values are read as the second user, and no argument holds the text.
  const invoked = [], holds = new Map([['/srv/a', SECRET]])
  const invoke = async (...args) => { invoked.push(args); if (args[1] === 'landedCommit') return { branch: 'main', commit: SHA, landed: true }; return holds.has(args[2]) ? [{ id: 'key', value: holds.get(args[2]) }] : [] }
  const world = setup({ projectAccess: async () => ({ invoke }), liveStore: { holdsSecret: (project, text) => project === 'b' && text.includes('live-value') } })
  for (const name of ['what', 'why', 'done']) for (const form of [SECRET, Buffer.from(SECRET).toString('base64')]) await refused(world.send('a', 'b', { [name]: `Use ${form}.` }), 409, /secret value/)
  const { id } = await world.send('a', 'b')
  assert.deepEqual(invoked[0], ['./secret-guard.mjs', 'heldSecrets', '/srv/a'])
  await world.press('b', id, 'allow')
  for (const action of ['done', 'fail']) await refused(world.project('b', 'POST', { action, id, commit: SHA, text: 'It is live-value.' }), 409, /secret value/)
  await world.project('b', 'POST', { action: 'done', id, commit: SHA, text: 'Done.' })
  assert.deepEqual(invoked.at(-1), ['./web-letters.mjs', 'landedCommit', '/srv/b', SHA])
  const unread = setup({ heldSecrets: async () => { throw new Error(SECRET) } })
  await refused(unread.send('a', 'b'), 409, /^The secret values of this project could not be read/)
})

test('the store of hosted products tells a secret value and its encodings, never an open or a short one', () => {
  const files = { 'values.json': { KEY: SECRET, SHORT: 'on', OPEN: 'open-value-1' }, 'kinds.json': { OPEN: { kind: 'open' } } }
  const fs = { readFileSync: file => { const text = files[path.basename(file)]; if (!text) throw missing(); return JSON.stringify(text) }, readdirSync: () => { throw missing() } }
  const store = createLiveStore({ deps: { fs, dir: '/live' } })
  const texts = [SECRET, Buffer.from(SECRET).toString('base64'), 'It is on.', 'open-value-1']
  assert.deepEqual(texts.map(text => store.holdsSecret('a', `See ${text}`)), [true, true, false, false])
})

test('done needs a commit on the land branch of the receiving project', async () => {
  let found
  const world = setup({ landedCommit: async () => { if (found) return found; throw new Error('git') } }), { id } = await world.send('a', 'b')
  await world.press('b', id, 'allow')
  const done = commit => world.project('b', 'POST', { action: 'done', id, commit, text: 'Done.' })
  for (const commit of [undefined, 'HEAD', '--all', 'abc']) await refused(done(commit), 400, /by its hash/)
  await refused(done(SHA), 409, /Git could not be asked/)
  found = { branch: null, commit: null, landed: false }
  await refused(done(SHA), 409, /no land branch/)
  found = { branch: 'main', commit: null, landed: false }
  await refused(done(SHA), 409, /no such commit/)
  found = { branch: 'main', commit: SHA, landed: false }
  await refused(done(SHA), 409, /not on the land branch main/)
  assert.equal((await world.read('a', id)).state, 'working')
  // The owner ends it while Git is asked.
  found = { branch: 'main', commit: SHA, landed: true }
  const late = done(SHA)
  await world.press('a', id, 'end')
  await refused(late, 409, /letter is failed/)
})

test('the land branch counts as it stands here or at the remote, without a fetch', async () => {
  const calls = []
  const ask = (refs, holders, land = 'main') => landedCommit('/srv/b', 'aaaaaaa', {
    settings: async () => ({ values: { land, deploy: 'shipped' } }),
    git: async (root, [command, ...args]) => {
      calls.push(command)
      if (command === 'remote') return 'other\norigin\n'
      if (command === 'merge-base') return holders.includes(args.at(-1)) ? '' : null
      const ref = args.at(-1).replace('^{commit}', '')
      return ref === 'aaaaaaa' ? `${SHA}\n` : refs[ref] ?? null
    },
  })
  const refs = { 'refs/heads/main': 'here', 'refs/remotes/origin/main': 'far' }
  assert.deepEqual(await ask(refs, ['here']), { branch: 'main', commit: SHA, landed: true })
  assert.equal((await ask(refs, ['far'])).landed, true)
  assert.equal((await ask({ 'refs/remotes/origin/main': 'far' }, ['far'])).landed, true)
  assert.equal((await ask(refs, [])).landed, false)
  assert.deepEqual(await ask(refs, ['here'], 'current'), { branch: null, commit: null, landed: false })
  assert.equal(calls.includes('fetch'), false)
})

test('removing a project ends its open letters as failed and leaves the other side its own', async () => {
  const world = setup(), out = await world.send('a', 'b'), into = await world.send('c', 'a'), old = await world.send('a', 'c'), other = await world.send('b', 'c')
  await world.press('a', into.id, 'allow')
  await world.press('c', old.id, 'refuse', { words: 'No.', stop: true })
  // The room that is removed asks for it.
  world.context.services.conversations.forget = () => {}
  world.context.services.conversations.asking = () => []
  world.context.services.letters = world.letters
  world.events.length = 0
  world.external.add('a')
  const rooms = roomsModule.create(world.context)
  await rooms.close('a')
  await rooms.dispose()
  const ends = async (room, id) => { const { state, text, from, to } = await world.read(room, id); return [state, text, from.project, to.project] }
  assert.deepEqual(await ends('b', out.id), ['failed', 'The project app-a was removed.', null, 'b'])
  assert.deepEqual(await ends('c', into.id), ['failed', 'The project app-a was removed.', 'c', null])
  assert.deepEqual(await ends('c', old.id), ['refused', 'No.', null, 'c'])
  assert.equal((await world.read('b', other.id)).state, 'waiting')
  // The mark of the removed room still counted for the end.
  assert.equal(world.stored().letters.find(({ id }) => id === into.id).to.external, true)
  // A later project at the same path has the same id and finds nothing.
  assert.deepEqual(await world.device('letters', { id: 'a' }), { letters: [], stopped: [] })
  assert.deepEqual((await world.device('letters', { id: 'c' })).stopped, [])
  assert.deepEqual(world.events.filter(({ kind }) => kind === 'letter').map(({ stream }) => stream).sort(), ['room:b', 'room:c', 'room:c'])
  world.letters.forget('b')
  world.letters.forget('c')
  assert.deepEqual(world.stored(), { letters: [], stopped: {} })
})

test('ended letters are kept up to the limit, one without a heard end always', async () => {
  const world = setup(), failed = await world.send('a', 'b', { what: 'First' })
  await world.press('b', failed.id, 'refuse')
  for (let n = 0; n <= LETTERS.keep; n += 1) await world.project('a', 'POST', { action: 'withdraw', id: (await world.send('a', 'b', { what: `${n}` })).id })
  const { letters } = await world.device('letters', { id: 'a' })
  assert.deepEqual([letters.length, letters[0].id, letters[1].what], [LETTERS.keep + 1, failed.id, '1'])
})

test('an external session reads no letter, no event of one and answers none', () => {
  const grant = { projects: new Set(['a']), lobby: true }
  for (const [method, target] of [['GET', '/api/rooms/a/letters'], ['POST', '/api/rooms/a/letters/l1'], ['DELETE', '/api/rooms/a/letters/stopped/b'], ['GET', '/project/letters'], ['POST', '/project/letters']]) assert.equal(allowRoute(method, target, grant), null)
  assert.equal(filterEvent({ id: 1, at: 'T', stream: 'room:a', kind: 'letter', data: { project: 'a', id: 'l1' } }, grant), null)
})
