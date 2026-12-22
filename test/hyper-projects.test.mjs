import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { installSkills } from '../src/installer.mjs'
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
  const context = { root, settings: { orchestrator: 'codex' }, deps: {}, env: {}, journal: { append: (...args) => events.push(args) }, services: { rooms: { close: async id => closed.push(id) }, previews: { list: async () => [{ id: 'preview' }], close: async id => closed.push(id) } } }
  const service = create(context)
  const project = await service.add({ url: bare })
  assert.equal(project.name, 'example')
  assert.match(project.id, /^[a-f0-9]{12}$/)
  assert.ok((await readFile(path.join(project.root, '.codex/skills/gusta/SKILL.md'), 'utf8')).length)
  assert.deepEqual(await service.list(), [project])
  await assert.rejects(service.add({ url: path.join(temp, 'missing.git') }), /repository.*does not exist|not found/i)
  assert.deepEqual((await readdir(root)).sort(), ['example'])
  assert.equal((await service.list()).length, 1)
  await assert.rejects(service.add({ url: bare }), e => e.statusCode === 409)
  const outside = path.join(temp, 'outside')
  await mkdir(outside)
  await symlink(outside, path.join(root, 'escape'))
  await assert.rejects(service.add({ name: 'escape' }), /outside/)
  const history = path.join(project.root, 'history')
  await writeFile(history, 'conversation')
  await service.remove(project.id)
  assert.deepEqual(closed, [project.id, 'preview'])
  assert.deepEqual(await service.list(), [])
  assert.equal(await readFile(history, 'utf8'), 'conversation')
  assert.ok((await readdir(project.root)).length)
  const added = await service.add({ name: 'example' })
  assert.equal(added.id, project.id)
  await assert.rejects(service.add({ name: '../outside' }), /Invalid/)
  const fresh = path.join(root, 'fresh')
  execFileSync('git', ['init', '--quiet', fresh])
  await service.add({ name: 'fresh' })
  assert.ok(await readFile(path.join(fresh, '.codex/skills/gusta/SKILL.md'), 'utf8'))
  const prior = path.join(root, 'prior')
  execFileSync('git', ['init', '--quiet', prior])
  await installSkills({ targetRoot: prior, agents: ['claude'] })
  const claude = path.join(prior, '.claude/skills/gusta/SKILL.md')
  const before = await readFile(claude, 'utf8')
  await service.add({ name: 'prior' })
  assert.equal(await readFile(claude, 'utf8'), before)
  assert.ok(await readFile(path.join(prior, '.codex/skills/gusta/SKILL.md'), 'utf8'))
  execFileSync('git', ['-C', prior, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture'])
  execFileSync('git', ['-C', prior, 'worktree', 'add', '-qb', 'linked', path.join(root, 'linked')])
  await assert.rejects(service.add({ name: 'linked' }), /Linked worktrees/)
  assert.equal(events.length, 5)
  assert.equal(routes(context, service).length, 5)
  let request
  await projectsCLI('remove', [project.id], { callLocal: async (...args) => { request = args } })
  assert.equal(request[1].id, project.id)
  await projectsCLI('add', ['host:owner/repo.git'], { callLocal: async (...args) => { request = args } })
  assert.equal(request[1].source.url, 'host:owner/repo.git')
})

// Local repositories exercise installation conflicts and noninteractive Git options.
test('clone setup failures clean up and preserve the Git environment', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'hyper-setup-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), source = path.join(temp, 'source')
  await mkdir(root)
  execFileSync('git', ['init', '--quiet', source])
  await mkdir(path.join(source, '.codex/skills/gusta'), { recursive: true })
  await writeFile(path.join(source, '.codex/skills/gusta/other'), 'conflict')
  await symlink('/tmp', path.join(source, '.codex/gusta'))
  execFileSync('git', ['-C', source, 'add', '.'])
  execFileSync('git', ['-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'])
  let cloneEnv
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps: { git: (args, options) => { if (args[0] === 'clone') cloneEnv = options.env; return run('git', args, options) } }, journal: { append() {} }, services: {} })
  await assert.rejects(service.add({ url: source }), e => e.statusCode === 400 && !!e.message)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await service.list(), [])
  assert.equal(cloneEnv.GIT_TERMINAL_PROMPT, '0')
  assert.match(cloneEnv.GIT_SSH_COMMAND, /BatchMode=yes/)
  assert.equal(cloneEnv.SSH_ASKPASS_REQUIRE, 'never')
})
