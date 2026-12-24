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
  const services = {
    projects: { list: async () => list, find: async wanted => list.find(({ id, name }) => [id, name].includes(wanted)) },
    rooms: { list: async () => list, async send(id, text) {
      const { state, status } = list.find(room => room.id === id)
      if (state === 'idle') sent.push([id, text])
      return { ok: state === 'idle', state, status }
    } },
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
  return { file, list, sent, services, run }
}

test('handover puts the request into an idle room as it was written', async t => {
  const { file, sent, run } = await setup(t)
  assert.equal(await run('handover', '--project', 'shop', '--request-file', file), 'Handed over to shop.\n')
  assert.deepEqual(sent, [['a1', 'Add a login page\n']])
})

// bin/gusta.mjs prints a SkillPackageError and exits 1.
test('a refused hand-over is one complete line with the state of the conversation and what to do', async t => {
  const { file, sent, services, run } = await setup(t)
  const handover = project => run('handover', '--project', project, '--request-file', file)
  await assert.rejects(handover('blog'), { name: 'SkillPackageError', message: 'Not handed over. The conversation used last in blog is locked: Yammy step 2 — tell the owner; do not retry.' })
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
