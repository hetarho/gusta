import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { FIRST_RUN_STEPS, INSTALL, chooseInTerminal, firstRunCLI } from '../src/hyper-first-run.mjs'
import { HYPER_USERS } from '../src/hyper-users.mjs'

const ORDER = ['Check the server', 'Create the users', 'Install an agent tool', 'Sign in to the tool', 'Start the server', 'Pair a device']
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const no = (stderr = '') => ({ code: 1, stdout: '', stderr })

// A server that remembers what the run did to it. No command runs, and only the global settings of a temporary
// folder reach the disk.
async function server(t, { users = false, active = false, installed = [], signedIn = [], signs = true, missing = [], old = false, uid = 0, sudo = true, installs = true } = {}) {
  const config = await mkdtemp(path.join(tmpdir(), 'gusta-first-run-')), before = { config: process.env.XDG_CONFIG_HOME, code: process.exitCode }
  process.env.XDG_CONFIG_HOME = config
  process.exitCode = 0
  t.after(async () => {
    if (before.config === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before.config
    process.exitCode = before.code
    await rm(config, { recursive: true, force: true })
  })
  const state = { users, active, installed: new Set(installed), signedIn: new Set(signedIn) }
  const commands = [], events = [], writes = [], asked = []
  let text = '', clock = 0
  const call = async (command, args, options) => {
    commands.push([command, ...args].join(' '))
    if (command === 'sudo' && args[1] === 'true') return sudo ? ok() : no('a password is required')
    if (command === 'runuser' || command === 'sudo') return call(...unwrap(args), options)
    const last = args.at(-1), project = last?.endsWith('-work')
    if (command === 'getent') return state.users ? ok(project ? 'gusta-work:x:991:991::/home/gusta-work:/bin/bash' : 'gusta:x:990:990::/home/gusta:/bin/bash') : no()
    if (command === 'stat') return !state.users ? no() : ok(args[1].endsWith('%n') ? args.slice(2).map(file => `${file === '/home/gusta' ? 990 : 0} 41ed ${file}`).join('\n') : '0 41ed')
    if (command === 'cat') return ok(last.endsWith('/version') ? 'one' : project ? '991' : '990')
    if (command === 'id') return ok(last === '-u' ? '991' : 'gusta-work')
    if (command === 'bash') {
      if (!installs) return { code: 127, stdout: '', stderr: 'npm: command not found' }
      events.push(['install', args[1], options.timeout > 60_000])
      state.installed.add(Object.keys(INSTALL).find(tool => args[1].endsWith(INSTALL[tool])))
    }
    if (args.includes('is-active')) return state.active ? ok('active') : no()
    if (args.includes('--now')) { events.push(['service']); state.active = true }
    return ok()
  }
  const control = { host: '127.0.0.1', port: 4600 }
  const deps = {
    uid, call, language: 'en', platform: 'linux', home: '/home/owner', env: { PATH: '/bin', XDG_STATE_HOME: '/state' },
    output: { write: chunk => { text += chunk } },
    now: () => clock, sleep: async ms => { clock += ms },
    load: async () => ({ projectLauncher() {} }),
    choose: async (question, options) => { asked.push([question, options]); return deps.answer ?? 1 },
    // What runs in the terminal as the service user is this same program.
    inTerminal: async (command, args, { cwd } = {}) => {
      events.push(['terminal', command, args.slice(args.indexOf('--') + 1).join(' '), cwd])
      if (args[0] === '-v') return 0
      process.exitCode = 0
      await firstRunCLI('setup', [], { ...deps, uid: 990, home: '/home/gusta' })
      return process.exitCode
    },
    ensureUsers: async () => { events.push(['users']); state.users = true; return { ran: ['useradd'] } },
    inspect: async ({ deps: { root } }) => {
      events.push(['inspect', root])
      return [{ id: 'node', status: 'ready', next: 'Node.js is ready.' }, ...missing.map(id => ({ id, status: 'missing', next: `Install ${id}.` })), { id: 'git-auth', status: 'owner-only', next: 'Owner: sign in to the Git host.' }]
    },
    catalog: async () => ({ tools: ['claude', 'codex', 'agy'].map(tool => ({ tool, installed: state.installed.has(tool), loggedIn: state.signedIn.has(tool) })) }),
    signIn: async request => { events.push(['sign-in', request.tool, request.label]); if (signs) state.signedIn.add(request.tool); return signs },
    callLocal: async () => { if (!state.active) throw Error('not running'); return { devices: [{}, {}] } },
    pairingCLI: async (command, _args, { write }) => { events.push([command]); write('Code: 123456\n') },
    fs: {
      mkdir: async () => {},
      writeFile: async (file, contents) => { writes.push([file, contents]) },
      readFile: async file => { if (file.endsWith('server.json') ? state.active : old && file.endsWith('gusta-hyper.service')) return JSON.stringify({ control }); throw Object.assign(new Error('absent'), { code: 'ENOENT' }) },
    },
  }
  return { deps, state, commands, events, writes, asked, config, text: () => text, clear: () => { text = ''; events.length = 0; commands.length = 0 }, names: () => events.map(([name]) => name).filter(name => name !== 'inspect') }
}
// The command behind runuser or sudo and the variables they set.
function unwrap(args) {
  const rest = args.slice(args.indexOf('--') + 1)
  if (rest[0] !== 'env') return [rest[0], rest.slice(1)]
  let at = 1
  while (rest[at] === '-u' || rest[at].includes('=')) at += rest[at] === '-u' ? 2 : 1
  return [rest[at], rest.slice(at + 1)]
}

test('an unprepared server goes from root through every step to a pairing code', async t => {
  const s = await server(t)
  await firstRunCLI('setup', [], s.deps)
  assert.equal(process.exitCode, 0)
  // Root shows the list and creates the users. The service user shows the list again and does the rest.
  const [outer, ...rest] = s.text().split(/(?<=running · Create the users\n)/)
  const waiting = ORDER.map(title => `waiting · ${title}\n`).join('')
  assert.equal(outer, `${waiting}running · Check the server\ndone · Check the server\nrunning · Create the users\n`)
  const steps = ORDER.map((title, at) => `running · ${title}\n${at === 2 ? `owner-only · ${title}\n` : ''}${at === 3 ? `owner-only · ${title}\n\nSign in to codex: open the link it shows and follow it.\n` : ''}done · ${title}${at === 2 ? ' (codex)' : ''}\n`)
  assert.equal(rest.join(''), `${waiting}${steps.join('')}\nCode: 123456\n`)
  assert.deepEqual(FIRST_RUN_STEPS.map(({ id }) => id), ['check', 'users', 'tool', 'sign-in', 'start', 'pair'])
  assert.deepEqual(s.names(), ['users', 'terminal', 'install', 'sign-in', 'service', 'pair'])
  const [, program, line, cwd] = s.events.find(([name]) => name === 'terminal')
  assert.deepEqual([program, cwd], ['runuser', HYPER_USERS.root])
  assert.match(line, /\/opt\/gusta-hyper\/bin\/gusta hyper setup$/)
  // The recorded installation of the chosen tool, and a sign-in of its default account.
  assert.deepEqual(s.events.find(([name]) => name === 'install'), ['install', 'set -o pipefail; npm install -g --prefix "$HOME/.local" @openai/codex', true])
  assert.deepEqual(s.events.find(([name]) => name === 'sign-in'), ['sign-in', 'codex', 'default'])
  assert.match(await readFile(path.join(s.config, 'gusta/SETTINGS.md'), 'utf8'), /orchestrator: codex/)
})

test('the install commands are the ones the exploration recorded', async () => {
  const notes = await readFile(new URL('../docs/design-notes.md', import.meta.url), 'utf8')
  for (const part of ['npm install -g @anthropic-ai/claude-code', '--prefix "$HOME/.local"', INSTALL.codex, 'curl -fsSL https://antigravity.google/cli/install.sh']) assert.ok(notes.includes(part), part)
})

test('the service user creates nothing, and a signed-in tool skips the choice and the sign-in', async t => {
  const s = await server(t, { users: true, uid: 990, installed: ['agy'], signedIn: ['agy'] })
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.names(), ['service', 'pair'])
  assert.deepEqual(s.asked, [])
  assert.match(s.text(), /done · Install an agent tool \(agy\)[\s\S]*done · Sign in to the tool[\s\S]*Code: 123456/)
  // Programs come from the service user's own folders, also after a plain login.
  assert.match(s.deps.env.PATH, /^\/opt\/gusta-hyper\/bin:\/home\/gusta\/\.local\/bin:/)
  assert.equal(s.deps.env.XDG_RUNTIME_DIR, '/run/user/990')
})

test('an installed tool is not installed again, and the run stops while its sign-in is not reported', async t => {
  const s = await server(t, { users: true, uid: 990, installed: ['codex'], signs: false })
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.names(), ['sign-in'])
  assert.match(s.asked[0][1][1], /Codex — installed/)
  assert.match(s.text(), /failed · Sign in to the tool\n\ncodex is not signed in/)
  assert.equal(process.exitCode, 1)
})

test('a failed installation and a missing requirement stop the run with the reason', async t => {
  const broken = await server(t, { users: true, uid: 990, installs: false })
  await firstRunCLI('setup', [], broken.deps)
  assert.match(broken.text(), /failed · Install an agent tool\n\nnpm install [\s\S]*npm: command not found\nThe service user needs this program/)
  assert.deepEqual([broken.names(), process.exitCode], [[], 1])
  const s = await server(t, { users: true, uid: 990, installed: ['claude'], signedIn: ['claude'], missing: ['containers'] })
  await firstRunCLI('setup', [], s.deps)
  assert.match(s.text(), /done · Check the server \(1 to prepare\)[\s\S]*failed · Start the server\n\nmissing: containers — Install containers\.\n$/)
  assert.deepEqual([s.names(), process.exitCode], [[], 1])
})

test('a running server shows its status and changes nothing', async t => {
  for (const uid of [990, 0, 1000]) {
    const s = await server(t, { users: true, active: true, uid, missing: ['containers'] })
    await firstRunCLI('setup', [], s.deps)
    assert.equal(process.exitCode, 0)
    assert.equal(s.text(), 'Service: active\nControl: http://127.0.0.1:4600\nPaired devices: 2\nready: node — Node.js is ready.\nmissing: containers — Install containers.\nowner-only: git-auth — Owner: sign in to the Git host.\n')
    assert.deepEqual([s.names(), s.writes, s.asked], [uid === 990 ? [] : ['terminal'], [], []])
    await assert.rejects(readFile(path.join(s.config, 'gusta/SETTINGS.md')), { code: 'ENOENT' })
  }
})

test('without administrator rights the owner enters a password, or gets the commands to run', async t => {
  const s = await server(t, { uid: 1000, sudo: false })
  s.deps.ensureUsers = async () => ({ ownerOnly: ['sudo useradd gusta'] })
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.events.find(([name]) => name === 'terminal').slice(0, 2), ['terminal', 'sudo'])
  assert.match(s.text(), /owner-only · Create the users\n\nEnter your password[\s\S]*Run these as an administrator[^\n]*\nsudo useradd gusta\n$/)
  assert.equal(process.exitCode, 1)
})

test('an account that ran a server before is told and asked before anything changes', async t => {
  const s = await server(t, { uid: 1000, old: true })
  s.deps.answer = 0
  await firstRunCLI('setup', [], s.deps)
  assert.match(s.asked[0][0], /dedicated user gusta[\s\S]*projects, devices and accounts again[\s\S]*Nothing is moved or deleted/)
  assert.deepEqual([s.names(), s.writes], [[], []])
  s.deps.answer = 1
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.names(), ['users', 'terminal', 'install', 'sign-in', 'service', 'pair'])
})

test('no step writes a credential', async t => {
  const s = await server(t)
  const secret = 'made-up-credential'
  s.deps.env.ANTHROPIC_API_KEY = s.deps.env.GH_TOKEN = secret
  await firstRunCLI('setup', [], s.deps)
  // The service file is the only file it writes besides the setting, and both belong to the service user.
  assert.deepEqual(s.writes.map(([file]) => file), ['/home/gusta/.config/systemd/user/gusta-hyper.service'])
  const saved = await readFile(path.join(s.config, 'gusta/SETTINGS.md'), 'utf8')
  for (const contents of [s.writes[0][1], saved, s.text(), s.commands.join('\n')]) assert.ok(!contents.includes(secret))
})

test('the language of the owner reaches the service user', async t => {
  const s = await server(t)
  s.deps.language = 'ko'
  await firstRunCLI('setup', [], s.deps)
  assert.ok(s.commands.some(line => line.startsWith('runuser -u gusta ') && line.endsWith('/opt/gusta-hyper/bin/gusta language ko')))
  assert.match(s.text(), /완료 · 서버 확인/)
})

test('a terminal redraws the list in place, below what the owner was shown', async t => {
  const s = await server(t, { users: true, uid: 990, installed: ['claude'], signs: false })
  s.deps.output.isTTY = true
  s.deps.answer = 0
  await firstRunCLI('setup', [], s.deps)
  const [before, after] = s.text().split('Sign in to claude: open the link it shows and follow it.\n')
  assert.ok(before.includes('\x1b[6A\x1b[0J'))
  assert.ok(after.startsWith('done · Check the server\n'))
  assert.ok(after.includes('failed · Sign in to the tool\nwaiting · Start the server\n'))
})

test('a choice takes arrow keys or a digit and gives the terminal back', async () => {
  for (const [keys, index] of [['\x1b[B\r', 1], ['\x1b[A\r', 2], ['3', 2], ['9\r', 0], ['\x03', null]]) {
    const input = new PassThrough(), output = new PassThrough()
    input.setRawMode = value => { input.isRaw = value }
    output.resume()
    const answer = chooseInTerminal('Which?', ['a', 'b', 'c'], { input, output })
    assert.equal(input.isRaw, true)
    input.write(keys)
    assert.equal(await answer, index)
    assert.deepEqual([input.isRaw, input.listenerCount('keypress'), input.isPaused()], [false, 0, true])
  }
})
