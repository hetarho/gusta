import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { create, routes, projectsCLI } from '../src/hyper-projects.mjs'

// Isolated filesystem and local Git processes; no network or external services.
test('projects clone, reject failures, add existing repositories and preserve data on removal', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'hyper-projects-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root')
  await mkdir(root)
  const bare = path.join(temp, 'example.git')
  execFileSync('git', ['init', '--bare', '--quiet', bare])
  const events = [], closed = []
  const context = { root, deps: { agents: ['shared'] }, env: {}, journal: { append: (...args) => events.push(args) }, services: { rooms: { close: async id => closed.push(id) }, previews: { list: async () => [{ id: 'preview' }], close: async id => closed.push(id) } } }
  const service = create(context)
  const project = await service.add({ url: bare })
  assert.equal(project.name, 'example')
  assert.match(project.id, /^[a-f0-9]{12}$/)
  assert.ok((await readFile(path.join(project.root, '.agents/skills/gusta/SKILL.md'), 'utf8')).length)
  assert.deepEqual(await service.list(), [project])
  await assert.rejects(service.add({ url: path.join(temp, 'missing.git') }), /repository.*does not exist|not found/i)
  assert.deepEqual((await readdir(root)).sort(), ['example'])
  assert.equal((await service.list()).length, 1)
  const history = path.join(temp, 'history')
  await writeFile(history, 'conversation')
  await service.remove(project.id)
  assert.deepEqual(closed, [project.id, 'preview'])
  assert.deepEqual(await service.list(), [])
  assert.equal(await readFile(history, 'utf8'), 'conversation')
  assert.ok((await readdir(project.root)).length)
  const added = await service.add({ name: 'example' })
  assert.equal(added.id, project.id)
  await assert.rejects(service.add({ name: '../outside' }), /Invalid/)
  assert.equal(events.length, 3)
  assert.equal(routes(context, service).length, 5)
  let request
  await projectsCLI('remove', [project.id], { callLocal: async (...args) => { request = args } })
  assert.equal(request[1].id, project.id)
})
