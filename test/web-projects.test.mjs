import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { installSkills } from '../src/installer.mjs'
import { lobbyDirectory } from '../src/web-lobby.mjs'
import { create, routes, projectsCLI } from '../src/web-projects.mjs'
import { limitsRuntime, readLimits, recordUsage } from '../src/provider-limits.mjs'
import { projectAccess, run } from '../src/host-users.mjs'
import { worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { SERVER_VERSION } from './helpers/kit.mjs'
import { refusedGit } from './helpers/project-user.mjs'

// The install commit needs an author, whatever this machine has configured.
const IDENTITY = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' }
Object.assign(process.env, IDENTITY)
const LOCK = '.gusta-lock.json'
const out = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
// The paths of the newest commit, and whether they are the lock and the files it names alone.
function installCommit(root) {
  const files = out(root, 'show', '--format=', '--name-only', 'HEAD').split('\n').sort()
  const lock = JSON.parse(out(root, 'show', `HEAD:${LOCK}`))
  assert.deepEqual(files, [LOCK, ...Object.keys(lock.files)].sort())
  return files
}

// Isolated filesystem and local Git processes; no network or external services.
test('projects clone, reject failures, add existing repositories and preserve data on removal', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'web-projects-'))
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
  // The remote had no commit: the install is the first one.
  assert.equal(out(project.root, 'log', '--format=%s'), `Install GUSTA ${SERVER_VERSION}`)
  assert.equal(out(project.root, 'status', '--porcelain', '--untracked-files=all'), '')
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
  // It has GUSTA for the coordinator's tool: no commit and no changed file. `history` is the owner's and stays untracked.
  const tip = out(project.root, 'rev-parse', 'HEAD')
  const added = await service.add({ name: 'example' })
  assert.deepEqual(added, project)
  assert.equal(out(project.root, 'rev-parse', 'HEAD'), tip)
  assert.equal(out(project.root, 'status', '--porcelain', '--untracked-files=all'), '?? history')
  await assert.rejects(service.add({ name: '../outside' }), /Invalid/)
  const fresh = path.join(root, 'fresh')
  execFileSync('git', ['init', '--quiet', fresh])
  await service.add({ name: 'fresh' })
  assert.ok(await readFile(path.join(fresh, '.codex/skills/gusta/SKILL.md'), 'utf8'))
  assert.equal(out(fresh, 'log', '--format=%s'), `Install GUSTA ${SERVER_VERSION}`)
  installCommit(fresh)
  const prior = path.join(root, 'prior')
  execFileSync('git', ['init', '--quiet', prior])
  await installSkills({ targetRoot: prior, agents: ['claude'] })
  const claude = path.join(prior, '.claude/skills/gusta/SKILL.md')
  const before = await readFile(claude, 'utf8')
  await service.add({ name: 'prior' })
  assert.equal(await readFile(claude, 'utf8'), before)
  assert.ok(await readFile(path.join(prior, '.codex/skills/gusta/SKILL.md'), 'utf8'))
  // A lock without the coordinator's tool: that tool is added, and one commit holds the files of both.
  assert.equal(out(prior, 'log', '--format=%s'), `Update GUSTA to ${SERVER_VERSION}`)
  assert.ok(installCommit(prior).includes('.claude/skills/gusta/SKILL.md'))
  assert.equal(out(prior, 'status', '--porcelain', '--untracked-files=all'), '')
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

test('an added project receives the figures the server holds, and a failed write leaves it added', async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'web-projects-usage-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), env = { XDG_STATE_HOME: path.join(temp, 'state') }
  await mkdir(root)
  const held = { tool: 'claude', account: 'default', percent: 40, resetAt: null, at: new Date().toISOString() }
  await recordUsage(lobbyDirectory(env), held)
  const context = (deps = {}) => ({ root, env, settings: { orchestrator: 'codex' }, deps: { projectAccess: async () => null, ...deps }, journal: { append() {} }, services: {} })
  execFileSync('git', ['init', '--quiet', path.join(root, 'fresh')])
  const fresh = await create(context()).add({ name: 'fresh' })
  assert.deepEqual((await readLimits(await limitsRuntime(fresh.root))).usage['claude/default'], { percent: 40, resetAt: null, at: held.at })
  // The hook gets the project, and its failure never undoes the adding.
  const warnings = [], warned = warning => warnings.push(warning.message), asked = []
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))
  execFileSync('git', ['init', '--quiet', path.join(root, 'closed')])
  const service = create(context({ shareUsage: async project => { asked.push(project); throw new Error(`EACCES ${project.root}`) } }))
  const closed = await service.add({ name: 'closed' })
  assert.deepEqual(asked, [{ id: closed.id, name: 'closed', root: closed.root }])
  assert.deepEqual((await service.list()).map(({ name }) => name).sort(), ['closed', 'fresh'])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(warnings, ['The usage figures were not written into the limits record of the project closed.'])
})

test('a removal calls the cleanup of the hosted product while the project is listed, and tells what it left', async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'web-live-remove-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), folder = path.join(root, 'app')
  execFileSync('git', ['init', '--quiet', folder])
  const asked = []
  let answer = async () => ({ ok: false, reason: 'The host name shop.example.com was not removed.' })
  const services = {}
  // No real install where the test does not look at it.
  const installs = []
  const deps = { projectAccess: async () => null, getPackageInfo: async () => ({ version: '9.9.9' }), changeKit: async (...args) => { installs.push(args); return { commit: null } } }
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps, services, journal: { append() {} } })
  services.live = { remove: async id => { asked.push([id, (await service.list()).length]); return answer() } }
  const project = await service.add({ name: 'app' })
  assert.deepEqual(await service.remove(project.id), { id: project.id, name: 'app', left: 'The host name shop.example.com was not removed.' })
  assert.deepEqual(installs, [[folder, { version: '9.9.9', layout: 'codex', addLayout: true }]])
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
test('a clone whose install is refused is added as it was cloned, and the Git environment is preserved', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'web-setup-'))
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
  const project = await service.add({ url: source })
  assert.match(project.notInstalled, /GUSTA was not installed/)
  assert.deepEqual(await readdir(root), ['source'])
  assert.deepEqual((await service.list()).map(({ id }) => id), [project.id])
  assert.equal(out(project.root, 'status', '--porcelain', '--untracked-files=all'), '')
  assert.equal(out(project.root, 'log', '--format=%s'), 'fixture')
  // Without a selected coordinator nothing is cloned or registered.
  const none = create({ root, settings: { orchestrator: 'off' }, env: {}, deps: { projectAccess: async () => null }, journal: { append() {} }, services: {} })
  execFileSync('git', ['init', '--quiet', path.join(root, 'other')])
  for (const from of [{ url: source + '/' }, { name: 'other' }]) await assert.rejects(none.add(from), /Select a coordinator/)
  assert.equal((await service.list()).length, 1)
  assert.equal(cloneEnv.GIT_TERMINAL_PROMPT, '0')
  assert.match(cloneEnv.GIT_SSH_COMMAND, /BatchMode=yes/)
  assert.equal(cloneEnv.SSH_ASKPASS_REQUIRE, 'never')
})

test('adding commits the files of the installer alone, and a refused commit leaves the folder as it was', async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'web-install-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temp, 'config')
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await rm(temp, { recursive: true, force: true }) })
  const root = path.join(temp, 'root'), bare = path.join(temp, 'remote.git'), seed = path.join(temp, 'seed')
  await mkdir(root)
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', bare])
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', seed])
  await writeFile(path.join(seed, 'app.txt'), 'one\n')
  out(seed, 'add', '.'); out(seed, 'commit', '-qm', 'first'); out(seed, 'push', '-q', bare, 'main')
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps: { projectAccess: async () => null }, journal: { append() {} }, services: {} })

  // A clone that lacks GUSTA: one new commit on the branch the folder is on, and the remote gets it too.
  const first = out(seed, 'rev-parse', 'HEAD')
  const cloned = await service.add({ url: bare })
  assert.equal(cloned.notInstalled, undefined)
  assert.deepEqual(out(cloned.root, 'log', '--format=%s').split('\n'), [`Install GUSTA ${SERVER_VERSION}`, 'first'])
  assert.equal(out(cloned.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  assert.ok(installCommit(cloned.root).includes('.codex/skills/gusta/SKILL.md'))
  assert.equal(out(cloned.root, 'status', '--porcelain', '--untracked-files=all'), '')

  assert.equal(out(bare, 'rev-parse', 'main'), out(cloned.root, 'rev-parse', 'HEAD'))
  // The next ones are cloned without GUSTA again.
  const withoutKit = () => out(bare, 'update-ref', 'refs/heads/main', first)
  withoutKit()

  // A folder added by name: what the owner has uncommitted, staged or untracked is in no commit and stays as it is.
  const named = path.join(root, 'named')
  execFileSync('git', ['clone', '--quiet', bare, named])
  await writeFile(path.join(named, 'app.txt'), 'changed\n')
  await writeFile(path.join(named, 'staged.txt'), 'staged\n')
  await writeFile(path.join(named, 'notes.txt'), 'untracked\n')
  out(named, 'add', 'staged.txt')
  const status = out(named, 'status', '--porcelain', '--untracked-files=all')
  assert.equal((await service.add({ name: 'named' })).notInstalled, undefined)
  assert.deepEqual(out(named, 'log', '--format=%s').split('\n'), [`Install GUSTA ${SERVER_VERSION}`, 'first'])
  installCommit(named)
  assert.equal(out(named, 'status', '--porcelain', '--untracked-files=all'), status)
  assert.equal(out(named, 'show', 'HEAD:app.txt'), 'one')
  assert.deepEqual(await Promise.all(['app.txt', 'staged.txt', 'notes.txt'].map(file => readFile(path.join(named, file), 'utf8'))), ['changed\n', 'staged\n', 'untracked\n'])

  // A commit that Git refuses: the branch is locked.
  withoutKit()
  const locked = path.join(root, 'locked')
  execFileSync('git', ['clone', '--quiet', bare, locked])
  await writeFile(path.join(locked, '.git/refs/heads/main.lock'), '')
  const tip = out(locked, 'rev-parse', 'HEAD')
  const project = await service.add({ name: 'locked' })
  assert.match(project.notInstalled, /^GUSTA was not installed in this project\. Nothing was changed\. A step failed: .*lock/)
  assert.doesNotMatch(project.notInstalled, /\n/)
  assert.ok((await service.list()).some(({ id }) => id === project.id))
  assert.equal(out(locked, 'rev-parse', 'HEAD'), tip)
  assert.equal(out(locked, 'status', '--porcelain', '--untracked-files=all', '--ignored'), '')
  assert.deepEqual((await readdir(locked)).sort(), ['.git', 'app.txt'])

  // The terminal prints the reason after the project line.
  const written = [], write = process.stdout.write
  process.stdout.write = text => { written.push(text); return true }
  try { await projectsCLI('add', ['locked'], { callLocal: async () => project }) } finally { process.stdout.write = write }
  assert.equal(written.join(''), `${project.id} locked\n${project.notInstalled}\n`)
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
    received.push({ argv: [command, ...args], env: options.env, input: options.input })
    if (args[1] === 'install') { await mkdir(args.at(-1), { recursive: true }); return ok() }
    // This machine has no root-owned copy, so this checkout stands in for it.
    const [program, ...rest] = args.slice(args.indexOf('--') + 1).map(arg => arg === `${COPY}/bin/node` ? process.execPath : arg.replace(`file://${COPY}/gusta/`, CHECKOUT))
    // This account's Git identity stands in for the project user's.
    return run(program, rest, { ...options, env: { ...options.env, ...IDENTITY } })
  }
  return { received, projectAccess: ({ env }) => projectAccess({ env, call, uid: 990, platform: 'linux' }) }
}

test('with the two users a project is made for the project user, who runs all Git in it without a setting of the server', { skip: process.platform === 'win32' }, async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'web-users-')))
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
  // The install and its commit run as the project user, in the project's own folder.
  assert.deepEqual(received[3].argv.slice(0, 7), [...as, `${COPY}/bin/node`])
  assert.deepEqual(received[3].argv.slice(-2), [`file://${COPY}/gusta/src/web-kit.mjs`, 'changeKit'])
  assert.deepEqual(JSON.parse(received[3].input).args, [project.root, { version: SERVER_VERSION, layout: 'codex', addLayout: true }])
  assert.equal(out(project.root, 'log', '--format=%s'), `Install GUSTA ${SERVER_VERSION}`)
  assert.equal(out(project.root, 'status', '--porcelain', '--untracked-files=all'), '')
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
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'web-sign-in-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const users = { admin: async argv => { await mkdir(argv.at(-1), { recursive: true }); return { code: 0 } },
    as: async argv => argv[0] === 'env' ? { code: 128, stderr: "fatal: could not read Username for 'https://example.invalid': terminal prompts disabled\n" } : { code: 0 } }
  const service = create({ root, settings: { orchestrator: 'codex' }, env: {}, deps: { projectAccess: async () => users }, services: {}, journal: { append() {} } })
  await assert.rejects(service.add({ url: 'https://example.invalid/app.git' }), /could not read Username[^]*git-auth row of gusta vps doctor/)
  assert.deepEqual(await readdir(root), ['.gusta-worktrees'])
})

test('a project is registered although Git refuses its folder to the server', { skip: process.platform !== 'linux' }, async t => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'web-refused-')))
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
