import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SkillPackageError } from '../src/errors.mjs'
import { handoverCLI, routes } from '../src/hyper-handover.mjs'

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-handover-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'request.txt')
  await writeFile(file, 'Add a login page\n')
  const list = [{ id: 'a1', name: 'shop', state: 'idle', status: '' }, { id: 'b2', name: 'blog', state: 'locked', status: 'Yammy\nstep 2' }]
  const sent = []
  // Each room has one conversation, `c1`, which began in the state of its room. A further one is idle, or cannot open.
  const talks = new Map(list.map(({ id, state, status }) => [id, [{ id: 'c1', state, status }]]))
  const created = []
  const free = ({ state }) => ['idle', 'stopped'].includes(state)
  const services = {
    projects: { list: async () => list, find: async wanted => list.find(({ id, name }) => [id, name].includes(wanted)) },
    rooms: {
      list: async () => list,
      async admission(id) {
        const opened = !talks.get(id).length
        if (opened) talks.get(id).push({ id: 'c1', state: 'idle', status: '' })
        const { id: conversation, state, status } = talks.get(id).at(-1)
        return { conversation, opened, admitted: free({ state }), state, status }
      },
      async newConversation(id, options) {
        created.push([id, options])
        const talk = { id: `c${talks.get(id).length + 1}`, state: 'idle', status: '' }
        talks.get(id).push(talk)
        return { id: talk.id }
      },
      async send(id, text, conversation) {
        const talk = talks.get(id).find(talk => talk.id === conversation)
        if (talk.id !== 'c1' && list.find(room => room.id === id).noCommit) throw Object.assign(new Error('This project has no commit yet, so a further conversation cannot have a workspace of its own.'), { statusCode: 409 })
        if (free(talk)) sent.push([id, text, conversation])
        return { ok: free(talk), state: talk.state, status: talk.status }
      },
    },
  }
  let printed = ''
  // Stands in for callLocal and the server between it and the handler.
  async function call(route, body) {
    const { handler } = routes({ services }).find(({ path, method, local }) => local && path === route && method === (body ? 'POST' : 'GET'))
    try { return await handler({ body }) }
    catch (error) {
      assert.ok(error.statusCode >= 400 && error.statusCode < 500, error.stack)
      throw new SkillPackageError(error.message)
    }
  }
  const run = async (...args) => {
    printed = ''
    await handoverCLI(args[0], args.slice(1), { call, output: { write: text => { printed += text } } })
    return printed
  }
  return { file, list, talks, created, sent, services, run }
}

test('handover puts the request into an idle room as it was written', async t => {
  const { file, sent, run } = await setup(t)
  assert.equal(await run('handover', '--project', 'shop', '--request-file', file), 'Handed over to shop: conversation c1, the one used last, took it. opened: false\n')
  assert.deepEqual(sent, [['a1', 'Add a login page\n', 'c1']])
  const { handler } = routes({ services: (await setup(t)).services }).find(({ method }) => method === 'POST')
  assert.deepEqual(await handler({ body: { project: 'shop', text: 'hi' } }), { id: 'a1', name: 'shop', conversation: 'c1', opened: false, first: false })
})

for (const state of ['working', 'locked', 'question']) {
  test(`a hand-over opens a new conversation while the one used last is ${state}, and that one gets nothing`, async t => {
    const { file, talks, created, sent, services, run } = await setup(t)
    talks.get('b2')[0].state = state
    const { handler } = routes({ services }).find(({ method }) => method === 'POST')
    assert.deepEqual(await handler({ body: { project: 'blog', text: 'first' } }), { id: 'b2', name: 'blog', conversation: 'c2', opened: true, first: false })
    assert.deepEqual(sent, [['b2', 'first', 'c2']])
    assert.equal(talks.get('b2')[0].state, state)
    // The lobby opened it, not a trusted device: it must not end the external mark of the room (HYPER-33).
    assert.deepEqual(created, [['b2', { handover: true }]])
    // The new one is the one used last now, and it is idle.
    assert.equal(await run('handover', '--project', 'blog', '--request-file', file), 'Handed over to blog: conversation c2, the one used last, took it. opened: false\n')
  })
}

test('the command says that a conversation was opened for the request', async t => {
  const { file, sent, run } = await setup(t)
  assert.equal(await run('handover', '--project', 'blog', '--request-file', file),
    'Handed over to blog: its last conversation works or waits for an answer, so new conversation c2 was opened for it. opened: true\n')
  assert.deepEqual(sent, [['b2', 'Add a login page\n', 'c2']])
})

test('the first hand-over into a room without a conversation says that one was opened for it', async t => {
  const { file, talks, created, sent, services, run } = await setup(t)
  talks.set('a1', [])
  assert.equal(await run('handover', '--project', 'shop', '--request-file', file),
    'Handed over to shop: the room had no conversation, so its first conversation c1 was opened for it. opened: true\n')
  const { handler } = routes({ services }).find(({ method }) => method === 'POST')
  assert.deepEqual(await handler({ body: { project: 'shop', text: 'hi' } }), { id: 'a1', name: 'shop', conversation: 'c1', opened: false, first: false })
  talks.set('a1', [])
  assert.deepEqual(await handler({ body: { project: 'shop', text: 'hi' } }), { id: 'a1', name: 'shop', conversation: 'c1', opened: true, first: true })
  assert.deepEqual([sent.map(([, , conversation]) => conversation), created], [['c1', 'c1', 'c1'], []])
})

test('a conversation that began to work on the way gets nothing more, and a new one takes the request', async t => {
  const { sent, services } = await setup(t)
  const { send } = services.rooms
  services.rooms.send = (id, text, conversation) => conversation === 'c1' ? { ok: false, state: 'working', status: '' } : send(id, text, conversation)
  const { handler } = routes({ services }).find(({ method }) => method === 'POST')
  assert.deepEqual(await handler({ body: { project: 'shop', text: 'hi' } }), { id: 'a1', name: 'shop', conversation: 'c2', opened: true, first: false })
  assert.deepEqual(sent, [['a1', 'hi', 'c2']])
})

// bin/gusta.mjs prints a SkillPackageError and exits 1.
test('a refused hand-over is one complete line with the reason and what to do', async t => {
  const { file, list, sent, services, run } = await setup(t)
  const handover = project => run('handover', '--project', project, '--request-file', file)
  // A project without a commit cannot have a further conversation (HYPER-41).
  list[1].noCommit = true
  await assert.rejects(handover('blog'), { name: 'SkillPackageError', message: /^This project has no commit yet, so a further conversation cannot have a workspace/ })
  delete list[1].noCommit
  const { send } = services.rooms
  services.rooms.send = async () => ({ ok: false, state: 'question', status: 'Sign in\nfirst' })
  await assert.rejects(handover('blog'), { name: 'SkillPackageError', message: 'Not handed over. The new conversation in blog is question: Sign in first — tell the owner; do not retry.' })
  services.rooms.send = send
  await assert.rejects(handover('shp'), { message: 'Unknown project: shp. Known projects: shop, blog.' })
  await writeFile(file, 'a'.repeat(24001))
  await assert.rejects(handover('shop'), /longer than 24000/)
  await writeFile(file, ' \n')
  await assert.rejects(handover('shop'), /needs a project and a request/)
  await assert.rejects(run('handover', '--project', 'shop'), /--request-file/)
  await assert.rejects(run('handover', '--force'), { name: 'SkillPackageError' })
  await assert.rejects(run('handover', '--project', 'shop', '--request-file', file + '.none'), /Cannot read the request file/)
  delete services.rooms
  await assert.rejects(run('rooms'), /without rooms/)
  assert.deepEqual(sent, [])
})

test('rooms prints one line per room, or JSON', async t => {
  const { list, run } = await setup(t)
  assert.equal(await run('rooms'), 'a1  shop  idle\nb2  blog  locked  Yammy step 2\n')
  assert.deepEqual(JSON.parse(await run('rooms', '--json')), list)
})
