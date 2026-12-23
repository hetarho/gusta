import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { projectLauncher } from '../src/hyper-launch.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'

const linux = { skip: process.platform === 'win32' }
const TOKEN = 'project-token'

// A server with the two users. No command runs: `commands` keeps what the runner received.
function machine(t, { shared = ['claude-default', 'claude-team', 'codex-default'] } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-launch-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  for (const name of ['work', ...shared.map(name => `profiles/${name}`)]) mkdirSync(path.join(base, 'shared', name), { recursive: true })
  const commands = []
  const users = {
    project: { uid: process.getuid?.(), home: '/home/gusta-work' }, copy: '/opt/gusta-hyper-running',
    path: async () => '/opt/gusta-hyper/bin:/usr/bin',
    admin: async argv => { commands.push(['admin', ...argv]); return { code: 0 } },
    as: async argv => { commands.push(['project', ...argv]); return { code: 0 } },
  }
  const env = {
    PATH: '/home/gusta/.local/bin', HOME: '/home/gusta', XDG_STATE_HOME: path.join(base, 'state'), LANG: 'ko_KR.UTF-8',
    GUSTA_HYPER: '1', GUSTA_HYPER_PROJECT_TOKEN: TOKEN, GUSTA_HYPER_CONTROL: 'http://127.0.0.1:4600', GUSTA_HYPER_PROJECT: 'aaa',
    SSH_AUTH_SOCK: '/run/agent', GH_TOKEN: 'host-token', ANTHROPIC_API_KEY: 'key', GUSTA_YAMMY_ACCESS: 'server', LOCAL_TOKEN: 'local', OWNER: '/home/gusta/owner',
  }
  const launcher = projectLauncher({ users, env, shared: { base: path.join(base, 'shared') } })
  const folder = path.join(env.XDG_STATE_HOME, 'gusta/hyper/launch')
  return { base, commands, users, env, launcher, folder, prepare: options => launcher.prepare({ tool: 'claude', args: [], cwd: '/srv/gusta/app', values: {}, ...options }) }
}

test('a session starts as the project user, and its environment travels in a private file alone', linux, async t => {
  const { base, folder, prepare } = machine(t)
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
    'GUSTA_HYPER="1"',
    'GUSTA_HYPER_CONTROL="http://127.0.0.1:4600"',
    'GUSTA_HYPER_PROJECT="aaa"',
    `GUSTA_HYPER_PROJECT_TOKEN="${TOKEN}"`,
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

test('only a tool and an account whose sign-in is shared start a session', linux, async t => {
  const { base, folder, launcher, prepare } = machine(t)
  await assert.rejects(prepare({ tool: 'agy' }), /agy works only in the lobby.*claude or codex/)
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
  assert.throws(() => open({ GUSTA_HYPER_PROJECT_TOKEN: TOKEN }), /does not start as gusta/)
  assert.ok(open({}), 'the lobby has no project token')
})
