import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import test from 'node:test'
import { addAccount } from '../src/accounts.mjs'
import { ENV, envNames, underBothNames } from '../src/env-names.mjs'
import { CONTRACT, conversationOfEnv } from '../src/web-contract.mjs'
import { closedToProjects, projectLauncher } from '../src/host-launch.mjs'
import { announce } from '../src/publish-preview-sources.mjs'
import { callProject } from '../src/web-project-channel.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { projectAccess } from '../src/host-users.mjs'
import { announceSignIn } from '../src/loop-control.mjs'
import { embeddedChat } from '../src/embedded-chat.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'

const linux = { skip: process.platform === 'win32' }
const TOKEN = 'project-token'
const CONVERSATION = '11111111-2222-4333-8444-555555555555'
// What a room gives its session, and the lines of it in the environment file (ARCH-42).
const OWN = { [ENV.mark]: '1', [ENV.token]: TOKEN, [ENV.control]: 'http://127.0.0.1:4600', [ENV.project]: 'aaa', [ENV.conversation]: CONVERSATION }
const OWN_LINES = [
  'GUSTA_HYPER="1"',
  'GUSTA_HYPER_CONTROL="http://127.0.0.1:4600"',
  `GUSTA_HYPER_CONVERSATION="${CONVERSATION}"`,
  'GUSTA_HYPER_PROJECT="aaa"',
  `GUSTA_HYPER_PROJECT_TOKEN="${TOKEN}"`,
  'GUSTA_WEB="1"',
  'GUSTA_WEB_CONTROL="http://127.0.0.1:4600"',
  `GUSTA_WEB_CONVERSATION="${CONVERSATION}"`,
  'GUSTA_WEB_PROJECT="aaa"',
  `GUSTA_WEB_PROJECT_TOKEN="${TOKEN}"`,
]

// A server with the two users. No command runs: `commands` keeps what the runner received.
function machine(t, { shared = ['claude-default', 'claude-team', 'codex-default'], own = underBothNames(OWN) } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-launch-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  for (const name of ['work', ...shared.map(name => `profiles/${name}`)]) mkdirSync(path.join(base, 'shared', name), { recursive: true })
  const commands = []
  const users = {
    project: { uid: process.getuid?.(), home: '/home/gusta-work' }, copy: '/opt/gusta-hyper-running',
    path: async () => '/opt/gusta-hyper/bin:/usr/bin',
    admin: async argv => { commands.push(['admin', ...argv]); return { code: 0 } },
    // Git has an author for the project user, unless a test says otherwise.
    invoke: async () => ({}),
    as: async argv => { commands.push(['project', ...argv]); return { code: 0 } },
  }
  const env = {
    PATH: '/home/gusta/.local/bin', HOME: '/home/gusta', XDG_STATE_HOME: path.join(base, 'state'), LANG: 'ko_KR.UTF-8',
    ...own, ...underBothNames({ [ENV.dev]: '1', [ENV.instance]: 'prod' }),
    SSH_AUTH_SOCK: '/run/agent', GH_TOKEN: 'host-token', ANTHROPIC_API_KEY: 'key', GUSTA_YAMMY_ACCESS: 'server', LOCAL_TOKEN: 'local', OWNER: '/home/gusta/owner',
  }
  const launcher = projectLauncher({ users, env, shared: { base: path.join(base, 'shared') } })
  const folder = path.join(env.XDG_STATE_HOME, 'gusta/hyper/launch')
  return { base, commands, users, env, launcher, folder, prepare: options => launcher.prepare({ tool: 'claude', args: [], cwd: '/srv/gusta/app', values: {}, ...options }) }
}

test('a session starts as the project user, and its environment travels in a private file alone', linux, async t => {
  const { base, folder, prepare } = machine(t), before = process.env.XDG_CONFIG_HOME
  t.after(() => { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before })
  process.env.XDG_CONFIG_HOME = path.join(base, 'config')
  mkdirSync(path.join(base, 'config/gusta'), { recursive: true })
  writeFileSync(path.join(base, 'config/gusta/LEARNED.json'), JSON.stringify({ schemaVersion: 1, defaults: [{ id: 'g1', line: 'Every project line', at: '2026-01-01T00:00:00.000Z', conversations: 3 }], candidates: [] }))
  const args = ['--print', '$HOME ${PATH} $$ %n']
  const launched = await prepare({ args, account: 'team', values: { GUSTA_CHAT_PROGRESS: '/tmp/gusta-turn-x', GUSTA_YAMMY_AGENTS: 'say "a\\b"' } })
  const [name] = readdirSync(folder), file = path.join(folder, name)
  assert.deepEqual([launched.command, ...launched.args], ['sudo', '-n', 'systemd-run', `--unit=gusta-room-${name}.service`, '--uid=gusta-work',
    '--property=KillMode=process', '--property=UMask=0027', `--property=EnvironmentFile=${file}`, '--working-directory=/srv/gusta/app',
    '--expand-environment=no', '--pipe', '--wait', '--collect', '--quiet', '--', '/usr/bin/env', 'claude', ...args])
  assert.deepEqual(launched.env, { PATH: process.env.PATH })
  assert.deepEqual([statSync(folder).mode & 0o777, statSync(file).mode & 0o777], [0o700, 0o600])
  // Everything the session gets. Nothing else of the server's environment is in it.
  assert.deepEqual(readFileSync(file, 'utf8').trimEnd().split('\n').sort(), [
    'CLAUDE_CONFIG_DIR="/home/gusta-work/.config/gusta/account-profiles/claude-team"',
    `CLAUDE_SECURESTORAGE_CONFIG_DIR="${base}/shared/work/claude-team"`,
    'GUSTA_CHAT_PROGRESS="/tmp/gusta-turn-x"',
    // ARCH-39: the server's defaults for every project, which the project user cannot read.
    'GUSTA_GLOBAL_DEFAULTS="[\\"Every project line\\"]"',
    // The settings for every project, which the project user cannot read (WEB-44).
    'GUSTA_GLOBAL_SETTINGS="{\\"file\\":\\"/home/gusta-work/.config/gusta/SETTINGS.md\\",\\"text\\":null}"',
    ...OWN_LINES,
    'GUSTA_YAMMY_AGENTS="say \\"a\\\\b\\""',
    'HOME="/home/gusta-work"',
    'LANG="ko_KR.UTF-8"',
    'PATH="/opt/gusta-hyper/bin:/usr/bin"',
  ])
  assert.doesNotMatch(launched.args.join(' '), /project-token|127\.0\.0\.1|account-profiles|gusta-turn/)
  launched.release()
  assert.deepEqual(readdirSync(folder), [])
  await assert.rejects(prepare({ values: { X: 'a\nEVIL="1"' } }), /X has a line break/)
  assert.deepEqual(readdirSync(folder), [])
})

test('a session gets both names of its five variables with one value, whichever names the room\'s environment has', linux, async t => {
  for (const pick of [([name]) => [name], ([, former]) => [former], names => names]) {
    const own = Object.fromEntries(Object.entries(OWN).flatMap(([name, value]) => pick(envNames(name)).map(key => [key, value])))
    const { folder, prepare } = machine(t, { own })
    const launched = await prepare()
    const lines = readFileSync(path.join(folder, readdirSync(folder)[0]), 'utf8').split('\n')
    launched.release()
    assert.deepEqual(lines.filter(line => /^GUSTA_(HYPER|WEB|HOST)/.test(line)).sort(), OWN_LINES)
  }
  // Two values never reach a session: the new name decides, as in every read.
  const { folder, prepare } = machine(t, { own: { ...underBothNames(OWN), GUSTA_HYPER_PROJECT: 'bbb' } })
  await prepare()
  assert.deepEqual(readFileSync(path.join(folder, readdirSync(folder)[0]), 'utf8').match(/^GUSTA_\w+_PROJECT=.*$/mg).sort(), ['GUSTA_HYPER_PROJECT="aaa"', 'GUSTA_WEB_PROJECT="aaa"'])
})

// A session or a server that an older version started has the former names alone (ARCH-42).
test('an environment with the former names alone is read as before, for each of the seven variables', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-older-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const sent = []
  const request = (options, respond) => Object.assign(new EventEmitter(), { end(body) {
    sent.push([options.host, options.port, options.headers['x-gusta-project'], JSON.parse(body)])
    respond(Object.assign(Readable.from([Buffer.from('{"url":"http://one.localhost"}')]), { statusCode: 200 }))
  } })
  const older = { GUSTA_HYPER_PROJECT_TOKEN: TOKEN, GUSTA_HYPER_CONTROL: 'http://127.0.0.1:4600' }
  // The token and the control address.
  await callProject('/project/rights', { kind: 'other' }, { env: older, request })
  assert.deepEqual(sent.splice(0), [['127.0.0.1', 4600, TOKEN, { kind: 'other' }]])
  // The project: a folder of another one sends nothing.
  const preview = { root: base, kind: 'sketch', name: 'one', port: 5001 }
  assert.equal(await announce(preview, { env: { ...older, GUSTA_HYPER_PROJECT: 'aaa' }, request }), null)
  assert.deepEqual(sent, [])
  assert.deepEqual(await announce(preview, { env: older, request }), { url: 'http://one.localhost' })
  // The conversation.
  assert.equal(conversationOfEnv({ GUSTA_HYPER_CONVERSATION: CONVERSATION }), CONVERSATION)
  // The server's mark. The token leads the notice to the project channel.
  const told = [], call = async (route, body) => { told.push([route, body]) }
  const signIn = env => announceSignIn({ tool: 'claude', account: 'team' }, { root: base, env, call })
  await signIn(older)
  assert.deepEqual(told, [])
  await signIn({ ...older, GUSTA_HYPER: '1', GUSTA_HYPER_CONVERSATION: CONVERSATION })
  assert.deepEqual(told, [[CONTRACT.projectRoutes.accounts, { signIn: { tool: 'claude', account: 'team', project: undefined }, conversation: CONVERSATION }]])
  // A declared development run, on a machine that knows neither user.
  const access = env => projectAccess({ env, platform: 'linux', uid: 1000, call: async () => ({ code: 2, stdout: '', stderr: '' }) })
  assert.equal(await access({ GUSTA_HYPER_DEV: '1' }), null)
  await assert.rejects(access({}), /No project session starts/)
  // The instance.
  await assert.rejects(createWebServer({ env: { GUSTA_HYPER_INSTANCE: 'other' }, root: base, settings: {} }), /Unknown server instance: other/)
})

test('the preferences of a project are read by the project user', linux, async t => {
  const { users, launcher } = machine(t), asked = []
  users.invoke = async (...args) => { asked.push(args); return 'context' }
  assert.equal(await launcher.preferences('/srv/gusta/app', { planning: true }), 'context')
  assert.deepEqual(asked, [['./taste.mjs', 'preferencePrompt', '/srv/gusta/app', { planning: true }]])
})

test('whether an orchestrator decides in a conversation is read by the project user', linux, async t => {
  const { users, launcher } = machine(t), asked = []
  users.invoke = async (...args) => { asked.push(args); return true }
  assert.equal(await launcher.orchestrates('/srv/gusta/app', CONVERSATION), true)
  assert.deepEqual(asked, [['./yammy-run.mjs', 'orchestratesAt', '/srv/gusta/app', CONVERSATION]])
})

test('the project user gets its own copy of a tool once, and a failed installation says why', linux, async t => {
  const { commands, users, launcher } = machine(t)
  let present = false, installs = { code: 0 }
  users.as = async argv => {
    commands.push(argv.slice(2))
    if (argv.at(-1).startsWith('command -v')) return { code: present ? 0 : 127 }
    present = installs.code === 0
    return installs
  }
  await Promise.all([launcher.ensure('claude'), launcher.ensure('claude')])
  assert.deepEqual(commands.filter(argv => !argv.at(-1).startsWith('command -v')), [['sh', '-c', 'npm install -g --prefix "$HOME/.local" @anthropic-ai/claude-code']])
  present = false
  installs = { code: 127, stderr: 'npm: not found\n' }
  await assert.rejects(launcher.ensure('codex'), /codex could not be installed for project sessions: npm: not found/)
})

test('a tool with a sign-in of its own runs on the project user\'s, and nothing of the service user\'s profile is handed over', linux, async t => {
  const { base, commands, folder, launcher, users, prepare } = machine(t), before = process.env.XDG_CONFIG_HOME
  t.after(() => { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before })
  process.env.XDG_CONFIG_HOME = path.join(base, 'config')
  const { dir } = await addAccount('agy', 'team', { place: null })
  // The mount of the shared sign-ins is not needed.
  rmSync(path.join(base, 'shared/work'), { recursive: true })
  const own = '--gemini_dir=/home/gusta-work/.config/gusta/account-profiles/agy-team'
  const started = async account => {
    const launched = await prepare({ tool: 'agy', account, args: ['--print'] })
    const variables = readFileSync(path.join(folder, readdirSync(folder)[0]), 'utf8')
    launched.release()
    assert.ok(!(variables + launched.args.join(' ')).includes(dir))
    assert.doesNotMatch(variables + launched.args.join(' '), /SECURESTORAGE|shared|CODEX_HOME|CLAUDE_CONFIG_DIR/)
    assert.match(variables, /^AGY_CLI_FORCE_FILE_TOKEN_STORAGE="1"$/m)
    // A run that the session starts knows the label, and no folder.
    assert.match(variables, /^GUSTA_OWN_ACCOUNTS="agy\/team"$/m)
    return launched.args.slice(launched.args.indexOf('/usr/bin/env') + 1)
  }
  assert.deepEqual(await started('team'), ['agy', own, '--print'])
  assert.deepEqual(await started('default'), ['agy', '--print'])
  // The probe is the only command, and it runs as the project user.
  const probe = (...options) => ['project', 'env', 'PATH=/opt/gusta-hyper/bin:/usr/bin', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1', 'agy', ...options, 'login', '--status']
  assert.deepEqual(commands, [probe(own), probe()])

  for (const code of [1, 127]) {
    users.as = async argv => { commands.push(argv); return { code } }
    assert.equal(await launcher.signedIn('agy', 'team'), false)
    await assert.rejects(prepare({ tool: 'agy', account: 'team' }), error => {
      assert.match(error.message, /not signed in for rooms.*accounts view|작업방용으로 로그인.*계정 화면/)
      assert.doesNotMatch(error.message, /not installed|설치/)
      return true
    })
  }
  assert.ok(!commands.flat().some(word => /install/.test(word)))
  assert.deepEqual(readdirSync(folder), [])
  await assert.rejects(prepare({ tool: 'agy', account: 'other' }), /not registered: agy\/other/)
})

test('a room picks the account that the project user is signed in to, whatever the lobby has', linux, async t => {
  const { base, env } = machine(t), before = process.env.XDG_CONFIG_HOME
  t.after(() => { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before })
  process.env.XDG_CONFIG_HOME = path.join(base, 'config')
  await addAccount('agy', 'team', { place: null })
  const root = path.join(base, 'app'), started = []
  mkdirSync(root)
  const launcher = { outside: base, signedIn: async (tool, label) => label === 'team', preferences: async () => null,
    prepare: async ({ tool, account }) => { started.push([tool, account]); throw new Error('no process in this test') } }
  const chat = embeddedChat({ root, env, orchestrator: 'agy', limitsDirectory: path.join(base, 'limits'), launcher })
  await assert.rejects(chat.turn('Go', new AbortController().signal), /no process/)
  assert.deepEqual(started, [['agy', 'team']])
})

test('a room leaves an account whose own sign-in ended between two turns', linux, async t => {
  const { base, env } = machine(t), before = process.env.XDG_CONFIG_HOME
  t.after(() => { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before })
  process.env.XDG_CONFIG_HOME = path.join(base, 'config')
  await addAccount('agy', 'team', { place: null })
  const root = path.join(base, 'app'), started = [], signedIn = new Set(['default', 'team'])
  mkdirSync(root)
  const launcher = { outside: base, signedIn: async (tool, label) => signedIn.has(label), preferences: async () => null,
    prepare: async ({ account = 'default' }) => { started.push(account); throw new Error('no process in this test') } }
  const chat = embeddedChat({ root, env, orchestrator: 'agy', limitsDirectory: path.join(base, 'limits'), launcher })
  const turn = () => assert.rejects(chat.turn('Go', new AbortController().signal), /no process/)
  await turn()
  signedIn.delete('default')
  await turn()
  assert.deepEqual(started, ['default', 'team'])
})

test('only an account whose sign-in is shared starts a session of a tool that shares it', linux, async t => {
  const { base, folder, launcher, prepare } = machine(t)
  await assert.rejects(prepare({ account: 'other' }), /claude\/other is not shared/)
  await assert.rejects(prepare({ tool: 'codex', account: 'team' }), /codex\/team is not shared/)
  symlinkSync('/etc/passwd', path.join(base, 'shared/profiles/claude-team/.credentials.json'))
  await assert.rejects(prepare({ account: 'team' }), /holds a link/)
  rmSync(path.join(base, 'shared/work'), { recursive: true })
  await assert.rejects(prepare(), /claude\/default is not shared/)
  assert.throws(() => readdirSync(folder), { code: 'ENOENT' })
  assert.equal(launcher.cli, '/opt/gusta-hyper-running/gusta/bin/gusta.mjs')
  assert.equal(projectLauncher({ users: null, env: {} }), null)
})

// Plays the client of systemd-run. `finish` ends it with an exit status.
function client(events = []) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => assert.fail('the client of another user is not signalled') })
  child.finish = code => {
    child.stdout.end(events.map(event => JSON.stringify(event) + '\n').join(''))
    child.stderr.end()
    child.emit('close', code)
  }
  return child
}

test('Stop ends the unit of the turn and nothing else, and a finished turn stops nothing', linux, async t => {
  const { commands, env, launcher, folder } = machine(t)
  const spawned = []
  let child, onSpawn = () => {}
  const coordinator = cliCoordinator({ root: '/srv/gusta/app', provider: 'claude', instructions: 'Role.', env, launcher, progress() {}, user: 'gusta',
    spawn: (command, args, options) => { spawned.push({ command, args, options }); setImmediate(onSpawn); return child } })
  child = client([{ type: 'result', subtype: 'success', session_id: 's1', result: 'done' }])
  onSpawn = () => child.finish(0)
  assert.equal(await coordinator.ask('hello', undefined, new AbortController().signal), 'done')
  assert.equal(spawned[0].command, 'sudo')
  assert.ok(spawned[0].args.includes('--uid=gusta-work') && spawned[0].args.includes('--property=KillMode=process'))
  assert.deepEqual(spawned[0].options.env, { PATH: process.env.PATH })
  assert.deepEqual(commands, [])

  const controller = new AbortController(), second = child = client()
  onSpawn = () => { controller.abort(); setImmediate(() => second.finish(0)) }
  await assert.rejects(coordinator.ask('again', undefined, controller.signal), { name: 'AbortError' })
  const unit = spawned[1].args.find(arg => arg.startsWith('--unit=')).slice('--unit='.length)
  assert.deepEqual(commands, [['admin', 'systemctl', 'stop', unit]])
  assert.deepEqual(readdirSync(folder), [])

  child = client()
  onSpawn = () => child.finish(127)
  await assert.rejects(coordinator.ask('third', undefined, new AbortController().signal), /claude CLI was not found/)
})

test('a command of the CLI runs as the project user in a unit that is killed whole, without an account of the server', linux, async t => {
  const { commands, launcher, folder } = machine(t), args = ['vibe', 'yammy', 'run-next', '--json']
  const launched = await launcher.prepareCli({ args, cwd: '/srv/gusta/app' }), [name] = readdirSync(folder), file = path.join(folder, name), unit = `gusta-yammy-${name}.service`
  assert.deepEqual([launched.command, ...launched.args], ['sudo', '-n', 'systemd-run', `--unit=${unit}`, '--uid=gusta-work',
    '--property=KillMode=control-group', '--property=KillSignal=SIGKILL', '--property=UMask=0027', `--property=EnvironmentFile=${file}`, '--working-directory=/srv/gusta/app',
    '--expand-environment=no', '--pipe', '--wait', '--collect', '--quiet', '--', '/opt/gusta-hyper-running/bin/node', '/opt/gusta-hyper-running/gusta/bin/gusta.mjs', ...args])
  const lines = readFileSync(file, 'utf8')
  assert.match(lines, /^HOME="\/home\/gusta-work"$/m)
  assert.doesNotMatch(lines, /CLAUDE_|ANTHROPIC|GH_TOKEN|SSH_AUTH_SOCK|LOCAL_TOKEN/)
  await launched.stop(new Promise(() => {}))
  assert.deepEqual([commands, readdirSync(folder)], [[['admin', 'systemctl', 'stop', unit]], []])
  // Those that a killed server left behind.
  await launcher.endCli()
  assert.deepEqual(commands.at(-1), ['admin', 'systemctl', 'stop', 'gusta-yammy-*.service'])
})

test('images a tool opens are handed to the project user for the turn', linux, async t => {
  const { commands, env, launcher } = machine(t)
  const child = client([{ type: 'thread.started', thread_id: 't1' }, { type: 'item.completed', item: { type: 'agent_message', text: 'seen' } }, { type: 'turn.completed' }])
  const coordinator = cliCoordinator({ root: '/srv/gusta/app', provider: 'codex', instructions: 'Role.', env, launcher, progress() {}, spawn: () => { setImmediate(() => child.finish(0)); return child } })
  assert.equal(await coordinator.ask('look', undefined, new AbortController().signal, [], [{ mediaType: 'image/png', bytes: Buffer.from('x') }]), 'seen')
  const folder = commands[1].at(-1)
  assert.deepEqual(commands, [
    ['admin', 'chown', 'gusta-work:gusta', '--', path.join(folder, 'image-1.png')],
    ['admin', 'install', '-d', '-m', '2770', '-o', 'gusta-work', '-g', 'gusta', folder],
    ['project', 'rm', '-rf', '--', folder],
  ])
})

test('the service user never starts a project session itself', () => {
  const open = env => cliCoordinator({ root: '/srv/gusta/app', provider: 'claude', env, progress() {}, user: 'gusta' })
  for (const name of envNames(ENV.token)) assert.throws(() => open({ [name]: TOKEN }), /does not start as gusta/)
  assert.ok(open({}), 'the lobby has no project token')
})

test('where Git has no author the launch environment carries the one the project user lacks', linux, async t => {
  const { base, users, folder, prepare } = machine(t)
  const project = path.join(base, 'app')
  execFileSync('git', ['init', '-q', project])
  execFileSync('git', ['-C', project, 'config', 'user.useConfigOnly', 'true'])
  // The project user's own Git, which configures nothing.
  const own = { PATH: process.env.PATH, HOME: base, GIT_CONFIG_NOSYSTEM: '1' }
  const asked = []
  users.invoke = async (module, name, root) => {
    asked.push([module, name, root])
    return (await import(new URL(module, new URL('../src/', import.meta.url))))[name](root, { env: own })
  }
  const identity = async () => {
    const launched = await prepare({ cwd: project })
    const lines = readFileSync(path.join(folder, readdirSync(folder)[0]), 'utf8').split('\n').filter(line => line.startsWith('GIT_')).sort()
    launched.release()
    return lines
  }
  assert.deepEqual(await identity(), ['GIT_AUTHOR_EMAIL="noreply@gusta.haeram.me"', 'GIT_AUTHOR_NAME="GUSTA"',
    'GIT_COMMITTER_EMAIL="noreply@gusta.haeram.me"', 'GIT_COMMITTER_NAME="GUSTA"'])
  assert.deepEqual(asked, [['./git-identity.mjs', 'identityEnvironment', project]])
  execFileSync('git', ['-C', project, 'config', 'user.name', 'Owner'])
  execFileSync('git', ['-C', project, 'config', 'user.email', 'owner@example.invalid'])
  assert.deepEqual(await identity(), [], 'the owner\'s later setting takes over')
})

test('the reason why a project session cannot use a tool is told without an error', async () => {
  const asked = [], signedIn = async (tool, label) => { asked.push(`${tool}/${label}`); return label === 'team' }
  const reason = (tool, ...labels) => closedToProjects(tool, labels, signedIn)
  assert.deepEqual([await reason('claude', 'default'), await reason('codex', 'default')], [undefined, undefined])
  assert.deepEqual([await reason('agy', 'default'), await reason('agy', 'default', 'team'), await reason('agy')], ['signed-out-in-rooms', null, null])
  assert.deepEqual(asked, ['agy/default', 'agy/default', 'agy/team'])
})

test('the sign-in for rooms is a command of the project user, whose profile folder that user creates and removes', linux, async t => {
  const { base, commands, users, env, folder } = machine(t), before = process.env.XDG_CONFIG_HOME
  t.after(() => { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before })
  process.env.XDG_CONFIG_HOME = path.join(base, 'config')
  await addAccount('agy', 'team', { place: null })
  const launcher = projectLauncher({ users, env, command: async argv => ['sudo', '-n', '-H', '-u', 'gusta-work', '--', ...argv] })
  const profile = '/home/gusta-work/.config/gusta/account-profiles/agy-team', start = ['env', 'PATH=/opt/gusta-hyper/bin:/usr/bin', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1', 'agy']

  assert.deepEqual(await launcher.signInCommand('agy'), ['sudo', '-n', '-H', '-u', 'gusta-work', '--', ...start, 'login', '--no-browser'])
  assert.deepEqual(commands, [])
  assert.deepEqual(await launcher.signInCommand('agy', 'team'), ['sudo', '-n', '-H', '-u', 'gusta-work', '--', ...start, `--gemini_dir=${profile}`, 'login', '--no-browser'])
  assert.deepEqual(commands, [['project', 'env', 'PATH=/opt/gusta-hyper/bin:/usr/bin', 'sh', '-c', 'umask 077 && mkdir -p -- "$1"', 'sh', profile]])
  await assert.rejects(launcher.signInCommand('agy', 'missing'), /not registered/)

  users.as = async argv => { commands.push(['project', ...argv]); return { code: 0, stdout: 'Signed in as person@example.test (plan)\n' } }
  assert.deepEqual(await launcher.status('agy', 'team'), { code: 0, stdout: 'Signed in as person@example.test (plan)\n' })
  assert.deepEqual(commands.at(-1), ['project', ...start, `--gemini_dir=${profile}`, 'login', '--status'])
  await launcher.removeProfile('agy', 'team')
  assert.deepEqual(commands.at(-1), ['project', 'rm', '-rf', '--', profile])
  users.as = async () => ({ code: 1, stderr: 'Permission denied' })
  await assert.rejects(launcher.removeProfile('agy', 'team'), /was not deleted: Permission denied/)
  await assert.rejects(launcher.signInCommand('agy', 'team'), /could not be created for project sessions: Permission denied/)
  // No file of the service user carries the sign-in's environment.
  assert.equal(statSync(folder, { throwIfNoEntry: false }), undefined)
})
