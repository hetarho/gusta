import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { installSkills } from '../src/installer.mjs'
import { create, routes, projectsCLI } from '../src/hyper-projects.mjs'
import { projectAccess, run } from '../src/hyper-users.mjs'
import { worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { refusedGit } from './helpers/project-user.mjs'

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
  const context = { root, settings: { orchestrator: 'codex' }, deps: { projectAccess: async () => null }, env: {}, journal: { append: (...args) => events.push(args) }, services: { rooms: { close: async id => closed.push(id) }, previews: { list: async () => [{ id: 'preview' }], close: async id => closed.push(id) } } }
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

test('a removal calls the cleanup of the hosted product while the project is listed, and tells what it left', async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hyper-live-remove-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), folder = path.join(root, 'app')
  execFileSync('git', ['init', '--quiet', folder])
  const asked = []
  let answer = async () => ({ ok: false, reason: 'The host name shop.example.com was not removed.' })
  const services = {}
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps: { projectAccess: async () => null }, services, journal: { append() {} } })
  services.live = { remove: async id => { asked.push([id, (await service.list()).length]); return answer() } }
  const project = await service.add({ name: 'app' })
  assert.deepEqual(await service.remove(project.id), { id: project.id, name: 'app', left: 'The host name shop.example.com was not removed.' })
  assert.deepEqual(asked, [[project.id, 1]])
  assert.deepEqual(await service.list(), [])
  // A cleanup that throws does not keep the project either, and a clean one answers nothing.
  for (const [cleanup, expected] of [[async () => { throw new Error('broken') }, 'broken'], [async () => ({ ok: true }), undefined]]) {
    answer = cleanup
    await service.add({ name: 'app' })
    assert.equal((await service.remove(project.id))?.left, expected)
    assert.deepEqual(await service.list(), [])
  }
  assert.ok((await readdir(folder)).includes('.git'))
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
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps: { projectAccess: async () => null, git: (args, options) => { if (args[0] === 'clone') cloneEnv = options.env; return run('git', args, options) } }, journal: { append() {} }, services: {} })
  await assert.rejects(service.add({ url: source }), e => e.statusCode === 400 && !!e.message)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await service.list(), [])
  assert.equal(cloneEnv.GIT_TERMINAL_PROMPT, '0')
  assert.match(cloneEnv.GIT_SSH_COMMAND, /BatchMode=yes/)
  assert.equal(cloneEnv.SSH_ASKPASS_REQUIRE, 'never')
})

const COPY = '/opt/gusta-hyper-running', CHECKOUT = new URL('../', import.meta.url).href
// Records what the runner received. A command of the project user really runs, under this account.
function twoUsers() {
  const received = []
  const ids = { gusta: 990, 'gusta-work': 991 }, ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const call = async (command, args, options) => {
    if (command === 'getent') return ok(`${args[1]}:x:${ids[args[1]]}:1::/home/${args[1]}:/bin/bash\n`)
    if (command === 'stat') return ok(args.slice(2).map(file => file.startsWith('/etc/gusta-hyper/') ? '0 81a4' : '0 41ed').join('\n'))
    if (command === 'cat') return ok(`${ids[path.basename(args[0])]}\n`)
    if (command === 'id') return ok('gusta-work\n')
    received.push({ argv: [command, ...args], env: options.env })
    if (args[1] === 'install') { await mkdir(args.at(-1), { recursive: true }); return ok() }
    // This machine has no root-owned copy, so this checkout stands in for it.
    const [program, ...rest] = args.slice(args.indexOf('--') + 1).map(arg => arg === `${COPY}/bin/node` ? process.execPath : arg.replace(`file://${COPY}/gusta/`, CHECKOUT))
    return run(program, rest, options)
  }
  return { received, projectAccess: ({ env }) => projectAccess({ env, call, uid: 990, platform: 'linux' }) }
}

test('with the two users a project is made for the project user, who runs all Git in it without a setting of the server', { skip: process.platform === 'win32' }, async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hyper-users-')))
  const previous = ['XDG_CONFIG_HOME', 'SSH_AUTH_SOCK', 'GIT_SSH_COMMAND'].map(key => [key, process.env[key]])
  Object.assign(process.env, { XDG_CONFIG_HOME: path.join(temp, 'config'), SSH_AUTH_SOCK: '/run/service-agent', GIT_SSH_COMMAND: 'service-ssh' })
  t.after(async () => { for (const [key, value] of previous) value === undefined ? delete process.env[key] : process.env[key] = value; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), bare = path.join(temp, 'example.git')
  execFileSync('git', ['init', '--quiet', root])
  execFileSync('git', ['-C', root, 'config', 'core.sshCommand', 'root-folder-ssh'])
  execFileSync('git', ['init', '--bare', '--quiet', bare])
  const { received, projectAccess } = twoUsers()
  let owner = 991
  const service = create({ root, settings: { orchestrator: 'codex' }, env: { TOKEN: 'server' }, services: {}, journal: { append() {} },
    deps: { projectAccess, fs: { ...fs, lstat: async file => Object.assign(await fs.lstat(file), { uid: owner }) }, git: () => assert.fail('the server runs no Git itself') } })

  const project = await service.add({ url: bare })
  assert.ok(await readFile(path.join(project.root, '.codex/skills/gusta/SKILL.md'), 'utf8'))
  assert.deepEqual(await service.list(), [project])
  const as = ['sudo', '-n', '-H', '-u', 'gusta-work', '--'], temporary = received[1].argv.at(-1)
  const folder = ['sudo', '-n', 'install', '-d', '-m', '2750', '-o', 'gusta-work', '-g', 'gusta'], worktrees = [...folder, path.join(root, '.gusta-worktrees')]
  assert.match(temporary, /\/root\/\.example-[\w-]+$/)
  // The project user cannot make a folder beside its project, where its sessions put their worktrees.
  assert.equal(path.dirname(worktreeHome(await inspectWorkspace({ targetRoot: project.root }))), worktrees.at(-1))
  assert.deepEqual(received.slice(0, 2).map(({ argv }) => argv), [worktrees, [...folder, temporary]])
  assert.deepEqual(received[2].argv, [...as, 'env', 'LC_ALL=C', 'GIT_OPTIONAL_LOCKS=0', 'GIT_TERMINAL_PROMPT=0', 'GCM_INTERACTIVE=never', 'SSH_ASKPASS_REQUIRE=never', 'GIT_SSH_COMMAND=ssh -o BatchMode=yes', 'git', 'clone', '--', bare, temporary])

  await service.add({ name: 'example' })
  assert.deepEqual(received.slice(4).map(({ argv }) => argv), [...['--show-toplevel', '--absolute-git-dir', '--git-common-dir'].map(what => [...as, 'git', '-C', project.root, 'rev-parse', what]), worktrees])
  owner = 990
  await assert.rejects(service.add({ name: 'example' }), /does not belong to gusta-work/)

  await assert.rejects(service.add({ url: path.join(temp, 'missing.git') }), /missing\.git.*does not exist/s)
  assert.deepEqual((await readdir(root)).sort(), ['.git', '.gusta-worktrees', 'example'])
  assert.equal((await service.list()).length, 1)
  for (const { argv, env } of received) {
    assert.equal(argv[0], 'sudo')
    assert.deepEqual(env, { PATH: process.env.PATH })
  }
  assert.doesNotMatch(JSON.stringify(received), /service-agent|service-ssh|root-folder-ssh|credential|"server"/)
})

test('a clone that needs a sign-in names the check that settles it', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hyper-sign-in-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const users = { admin: async argv => { await mkdir(argv.at(-1), { recursive: true }); return { code: 0 } },
    as: async argv => argv[0] === 'env' ? { code: 128, stderr: "fatal: could not read Username for 'https://example.invalid': terminal prompts disabled\n" } : { code: 0 } }
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps: { projectAccess: async () => users }, services: {}, journal: { append() {} } })
  await assert.rejects(service.add({ url: 'https://example.invalid/app.git' }), /could not read Username[^]*git-auth row of gusta hyper doctor/)
  assert.deepEqual(await readdir(root), ['.gusta-worktrees'])
})

test('a project is registered although Git refuses its folder to the server', { skip: process.platform !== 'linux' }, async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hyper-refused-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), bare = path.join(temp, 'example.git')
  await mkdir(root)
  execFileSync('git', ['init', '--bare', '--quiet', bare])
  const received = refusedGit(t)
  assert.throws(() => execFileSync('git', ['-C', bare, 'rev-parse', '--git-dir'], { stdio: 'pipe' }), /dubious ownership/)
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, services: {}, journal: { append() {} }, deps: { projectAccess: twoUsers().projectAccess } })
  const project = await service.add({ url: bare })
  assert.deepEqual(await service.list(), [project])
  assert.ok(received().every(line => line.startsWith('sudo -n -H -u gusta-work -- env LC_ALL=C GIT_OPTIONAL_LOCKS=0 git -C ')))
})
