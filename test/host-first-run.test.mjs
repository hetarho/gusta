import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { GIT_HOST } from '../src/host-doctor.mjs'
import { FIRST_RUN, FIRST_RUN_STEPS, chooseInTerminal, firstRunCLI } from '../src/host-first-run.mjs'
import { INSTALL } from '../src/host-prepare.mjs'
import { HOST_USERS } from '../src/host-users.mjs'
import { vibeSettings } from '../src/settings.mjs'

const ORDER = ['Check the server', 'Create the users', 'Install an agent tool', 'Sign in to the tool', 'Install what is missing', 'Join the private network', 'Sign in to the Git host', 'Sign in to other tools', 'Start the server', 'Pair a device']
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const backend = (BackendState, more) => ok(JSON.stringify({ BackendState, ...more }))
const joined = backend('Running', { Self: { DNSName: 'box.tail-example.ts.net.' } })
const no = (stderr = '') => ({ code: 1, stdout: '', stderr })

// A server that remembers what the run did to it. No command runs, and only the global settings of a temporary
// folder reach the disk.
async function server(t, { users = false, active = false, installed = [], signedIn = [], signs = true, missing = [], stuck = [], old = false, network = [joined], serves = [ok('Available within your tailnet:')], gitReady = false, client = true, uid = 0, sudo = true, installs = true } = {}) {
  const config = await mkdtemp(path.join(tmpdir(), 'gusta-first-run-')), before = { config: process.env.XDG_CONFIG_HOME, code: process.exitCode }
  process.env.XDG_CONFIG_HOME = config
  process.exitCode = 0
  t.after(async () => {
    if (before.config === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before.config
    process.exitCode = before.code
    await rm(config, { recursive: true, force: true })
  })
  const state = { users, active, installed: new Set(installed), signedIn: new Set(signedIn), gitReady, client }
  const commands = [], events = [], writes = [], asked = []
  let text = '', clock = 0
  const call = async (command, args, options) => {
    commands.push([command, ...args].join(' '))
    if (command === 'sudo' && args[1] === 'true') return sudo ? ok() : no('a password is required')
    if ([command, ...args].includes('tailscale')) {
      if (!args.includes('serve')) return network.length > 1 ? network.shift() : network[0]
      events.push(['https', args.at(-1)])
      return serves.length > 1 ? serves.shift() : serves[0]
    }
    if (command === 'runuser' || command === 'sudo') return call(...unwrap(args), options)
    if (command === 'gh') { events.push(['gh', args.join(' ')]); return state.client ? ok() : no('gh: command not found') }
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
    now: () => clock, sleep: async ms => { clock += ms; events.push(['wait', ms]) },
    load: async () => ({ projectLauncher() {} }),
    choose: async (question, options) => {
      asked.push([question, options]) 
      const [, answer] = Object.entries(deps.answers).find(([part]) => question.includes(part)) ?? []
      return Array.isArray(answer) ? answer.shift() : answer ?? 0
    },
    // Codex, no other tool, and no Git host sign-in.
    answers: { 'Which agent tool': 1, 'Sign in to GitHub': 1, 'Owner: sign in to the Git host': 1 },
    // The agent installs what the check misses.
    prepare: async ({ tool, missing: ids, emit }) => {
      events.push(['prepare', tool, ids])
      emit('Running a command')
      missing = missing.filter(id => stuck.includes(id))
      for (const id of ids) if (id.startsWith('agent-')) state.installed.add(id.slice(6))
      return { ok: true, report: 'Installed.' }
    },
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
      return [{ id: 'node', status: 'ready', next: 'Node.js is ready.' }, ...missing.map(id => ({ id, status: 'missing', next: `Install ${id}.` })), ...[...state.installed].map(tool => ({ id: `agent-${tool}`, status: 'ready', next: `${tool} is installed.` })), state.gitReady ? { id: 'git-auth', status: 'ready', next: 'Ready.' } : { id: 'git-auth', status: 'owner-only', next: 'Owner: sign in to the Git host.' }]
    },
    catalog: async () => ({ tools: ['claude', 'codex', 'agy'].map(tool => ({ tool, installed: state.installed.has(tool), loggedIn: state.signedIn.has(tool) })) }),
    signIn: async request => {
      if (request.command) {
        events.push(['git-sign-in', request.command.argv.join(' ')])
        state.gitReady = signs
        return request.probe()
      }
      events.push(['sign-in', request.tool, request.label]); 
      if (signs) state.signedIn.add(request.tool)
      return signs
    },
    callLocal: async () => { if (!state.active) throw Error('not running'); return { devices: [{}, {}] } },
    pairingCLI: async (command, _args, { write }) => { events.push([command]); write('Code: 123456\n') },
    fs: {
      mkdir: async () => {},
      writeFile: async (file, contents) => { writes.push([file, contents]) },
      readFile: async file => { if (file.endsWith('server.json') ? state.active : old && file.endsWith('gusta-hyper.service')) return JSON.stringify({ control }); throw Object.assign(new Error('absent'), { code: 'ENOENT' }) },
    },
  }
  return { deps, state, commands, events, writes, asked, config, text: () => text, clear: () => { text = ''; events.length = 0; commands.length = 0 }, names: () => events.map(([name]) => name).filter(name => !['inspect', 'wait', 'gh'].includes(name)) }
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
  const between = { 2: `owner-only · ${ORDER[2]}\n`, 3: `owner-only · ${ORDER[3]}\n\nSign in to codex: open the link it shows and follow it.\n`, 6: `owner-only · ${ORDER[6]}\n` }
  const notes = { 2: ' (codex)', 5: ' (box.tail-example.ts.net)', 6: ' (skipped)' }
  const steps = ORDER.map((title, at) => `running · ${title}\n${between[at] ?? ''}done · ${title}${notes[at] ?? ''}\n`)
  assert.equal(rest.join(''), `${waiting}${steps.join('')}\nStill to do\nowner-only: git-auth — Owner: sign in to the Git host.\n\nCode: 123456\nOn your private network: https://box.tail-example.ts.net\n`)
  assert.deepEqual(FIRST_RUN_STEPS.map(({ id }) => id), ['check', 'users', 'tool', 'sign-in', 'prepare', 'network', 'git-host', 'more-sign-ins', 'start', 'pair'])
  assert.deepEqual(s.names(), ['users', 'terminal', 'install', 'sign-in', 'https', 'service', 'pair'])
  const [, program, line, cwd] = s.events.find(([name]) => name === 'terminal')
  assert.deepEqual([program, cwd], ['runuser', HOST_USERS.root])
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
  assert.deepEqual(s.names(), ['https', 'service', 'pair'])
  assert.deepEqual(s.asked.map(([question]) => question.slice(0, 17)), ['Sign in to GitHub'])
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
  const s = await server(t, { users: true, uid: 990, installed: ['claude'], signedIn: ['claude'], missing: ['containers'], stuck: ['containers'] })
  await firstRunCLI('setup', [], s.deps)
  assert.match(s.text(), /done · Check the server \(1 to prepare\)[\s\S]*failed · Install what is missing\n\nmissing: containers — Install containers\.\nInstalled\.\n$/)
  assert.deepEqual([s.names(), process.exitCode], [['prepare'], 1])
})

test('a server that cannot share the sign-ins still starts and pairs, and the owner reads why', async t => {
  const s = await server(t, { missing: ['account-profiles'], stuck: ['account-profiles'] })
  const create = s.deps.ensureUsers
  s.deps.ensureUsers = async () => ({ ...await create(), unshared: 'mount: permission denied.' })
  await firstRunCLI('setup', [], s.deps)
  assert.equal(process.exitCode, 0)
  assert.deepEqual(s.names(), ['users', 'terminal', 'install', 'sign-in', 'https', 'service', 'pair'])
  // Before the service user continues, and again at the end of what it shows.
  const [before, after] = s.text().split('Project sessions cannot use the signed-in accounts yet: mount: permission denied.\n')
  assert.ok(before.endsWith('running · Create the users\n'))
  assert.match(after, /done · Pair a device\n\nStill to do\nmissing: account-profiles — Install account-profiles\.\n[\s\S]*Code: 123456/)

  // With something else to install, the agent gets only that.
  const both = await server(t, { users: true, uid: 990, installed: ['codex'], signedIn: ['codex'], missing: ['containers', 'account-profiles'], stuck: ['account-profiles'] })
  await firstRunCLI('setup', [], both.deps)
  assert.deepEqual(both.events.find(([name]) => name === 'prepare'), ['prepare', 'codex', ['containers']])
  assert.match(both.text(), /\(1 to prepare\)[\s\S]*Installed: containers\n\nStill to do\nmissing: account-profiles[\s\S]*Code: 123456/)
  assert.equal(process.exitCode, 0)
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

test('gusta web on a host shows the status of a prepared server and runs no step, also where the server is stopped', async t => {
  for (const active of [true, false]) {
    const s = await server(t, { users: true, active, uid: 990, missing: ['containers'] })
    await firstRunCLI('web', [], s.deps)
    const text = s.text()
    assert.match(text, active ? /^Service: active\nControl: http:\/\/127\.0\.0\.1:4600\nPaired devices: 2\nready: node/ : /^Service: inactive\nControl: unavailable\nPaired devices: unavailable\nready: node/)
    assert.deepEqual([s.names(), s.writes, s.asked, s.state.active, process.exitCode], [[], [], [], active, 0])
    if (active) {
      s.clear()
      await firstRunCLI('setup', [], s.deps)
      assert.equal(s.text(), text)
    }
    // Another account has the service user show it, with the words that a server copy of an older version knows.
    for (const [uid, program] of [[0, 'runuser'], [1000, 'sudo']]) {
      const other = await server(t, { users: true, active, uid }), handed = []
      const ends = { status: 0, doctor: 1 } // A requirement is missing.
      other.deps.inTerminal = async (command, args, { cwd }) => { handed.push([command, args.slice(-3).join(' '), cwd]); return ends[args.at(-1)] }
      await firstRunCLI('web', [], other.deps)
      assert.deepEqual(handed, ['status', 'doctor'].map(command => [program, `/opt/gusta-hyper/bin/gusta hyper ${command}`, HOST_USERS.root]))
      assert.deepEqual([other.text(), other.names(), other.writes, other.state.active, process.exitCode], ['', [], [], active, 0])
      // A refused hand-over is not tried again.
      ends.status = 1
      handed.length = 0
      await firstRunCLI('web', [], other.deps)
      assert.deepEqual([handed.length, process.exitCode], [1, 1])
    }
  }
})

test('without systemd the first run refuses and names the way to try the server there', async t => {
  const before = process.exitCode
  t.after(() => { process.exitCode = before })
  for (const platform of ['darwin', 'win32']) for (const language of ['en', 'ko']) {
    let text = ''
    process.exitCode = 0
    await firstRunCLI('setup', [], { platform, language, output: { write: chunk => { text += chunk } }, call: () => assert.fail('nothing is asked') })
    for (const part of ['gusta vps', 'Linux', 'systemd', 'gusta web serve']) assert.ok(text.includes(part), `${platform} ${language}: ${part}`)
    assert.deepEqual([text.includes('gusta hyper'), process.exitCode], [false, 1])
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
  await firstRunCLI('setup', [], s.deps)
  assert.match(s.asked[0][0], /dedicated user gusta[\s\S]*projects, devices and accounts again[\s\S]*Nothing is moved or deleted/)
  assert.deepEqual([s.names(), s.writes], [[], []])
  s.deps.answers['dedicated user'] = 1
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.names(), ['users', 'terminal', 'install', 'sign-in', 'https', 'service', 'pair'])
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
  s.deps.answers['Which agent tool'] = 0
  await firstRunCLI('setup', [], s.deps)
  const [before, after] = s.text().split('Sign in to claude: open the link it shows and follow it.\n')
  assert.ok(before.includes('\x1b[10A\x1b[0J'))
  assert.ok(after.startsWith('done · Check the server\n'))
  assert.ok(after.includes('failed · Sign in to the tool\nwaiting · Install what is missing\n'))
})

const link = 'https://login.tailscale.com/a/0123456789abcdef'
const ready = { users: true, uid: 990, installed: ['claude'], signedIn: ['claude'], gitReady: true }

test('the join waits for the owner without a model call, then HTTPS and the host name follow', async t => {
  const waiting = backend('NeedsLogin', { AuthURL: link })
  const off = no('Serve is not enabled on your tailnet. To enable, visit: https://login.tailscale.com/f/serve?node=x')
  const s = await server(t, { ...ready, network: [backend('NeedsLogin'), backend('NeedsLogin'), ok(), waiting, waiting, waiting, joined], serves: [off, ok()] })
  await firstRunCLI('setup', [], s.deps)
  assert.equal(process.exitCode, 0)
  assert.equal(s.text().split(link).length, 2, 'the link is shown once')
  assert.match(s.text(), /owner-only · Join the private network\n\nOpen this link[^\n]*abcdef\n\nTurn on HTTPS[^\n]*\/f\/serve[^\n]*\ndone · Join the private network \(box\.tail-example\.ts\.net\)/)
  assert.deepEqual([FIRST_RUN.pollMs, s.events.filter(([name]) => name === 'wait').slice(0, 4)], [3000, Array(4).fill(['wait', 3000])])
  // No session of an agent tool: only the client's own commands ran while it waited.
  assert.deepEqual(s.names(), ['https', 'https', 'service', 'pair'])
  assert.ok(s.events.filter(([name]) => name === 'https').every(([, target]) => target === 'http://127.0.0.1:4600'))
  assert.match(await readFile(path.join(s.config, 'gusta/SETTINGS.md'), 'utf8'), /hyper-hosts: box\.tail-example\.ts\.net/)
  assert.match(s.text(), /Code: 123456\nOn your private network: https:\/\/box\.tail-example\.ts\.net\n$/)
})

test('a server its owner reaches another way keeps its network until the owner agrees', async t => {
  const s = await server(t, ready), saved = () => readFile(path.join(s.config, 'gusta/SETTINGS.md'), 'utf8')
  await vibeSettings({ global: true, set: ['web-hostnames=box.example'] })
  await firstRunCLI('setup', [], s.deps)
  assert.match(s.asked[0][0], /already reached another way \(box\.example\)/)
  assert.deepEqual(s.names(), ['service', 'pair'])
  s.state.active = false
  s.deps.answers['another way'] = 1
  await firstRunCLI('setup', [], s.deps)
  assert.match(await saved(), /hyper-hosts: box\.example,box\.tail-example\.ts\.net/)
  await vibeSettings({ global: true, set: ['web-bind=10.0.0.5'] })
  s.state.active = false
  s.clear()
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.names(), ['service', 'pair'])
})

test('the Git host sign-in runs as the project user, and the run goes on with or without it', async t => {
  const signIn = 'sudo -n -H -u gusta-work -- gh auth login --hostname github.com --git-protocol https --web'
  const s = await server(t, { ...ready, gitReady: false })
  s.deps.answers['Sign in to GitHub'] = 0
  await firstRunCLI('setup', [], s.deps)
  assert.deepEqual(s.events.find(([name]) => name === 'git-sign-in'), ['git-sign-in', signIn])
  assert.deepEqual(s.events.filter(([name]) => name === 'gh'), [['gh', '--version'], ['gh', GIT_HOST.useInGit.slice(1).join(' ')]])
  const refused = await server(t, { ...ready, gitReady: false, signs: false })
  refused.deps.answers['Sign in to GitHub'] = [0, 1]
  await firstRunCLI('setup', [], refused.deps)
  const without = await server(t, { ...ready, gitReady: false, client: false })
  await firstRunCLI('setup', [], without.deps)
  assert.deepEqual(without.asked[0][1], ['Check again', 'Skip for now'])
  assert.equal(without.asked.length, 1)
  for (const run of [refused, without]) assert.match(run.text(), /done · Sign in to the Git host \(skipped\)[\s\S]*Owner: sign in to the Git host\.\n\nCode: 123456/)
  // Nothing of the Git host ever runs as the service user.
  for (const run of [s, refused, without]) {
    const lines = run.commands.filter(line => /\bgh\b/.test(line) && !line.startsWith('gh ')) // unwrap() records the inner command too
    assert.ok(lines.length && lines.every(line => line.startsWith('sudo -n -H -u gusta-work -- gh ')))
    assert.equal(lines.length, run.commands.filter(line => line.startsWith('gh ')).length)
    assert.equal(process.exitCode, 0)
  }
})

test('without the client the Git host step asks once and shows the git-auth row', async t => {
  const run = async (answer, meanwhile = () => {}) => {
    const s = await server(t, { ...ready, gitReady: false, client: false })
    const inspect = s.deps.inspect, choose = s.deps.choose
    // The row says what can be done now, as the check does.
    s.deps.inspect = async options => (await inspect(options)).map(row => row.id !== 'git-auth' || row.status === 'ready' ? row : { ...row, next: s.state.client ? 'Run the sign-in.' : 'Install the client.' })
    Object.assign(s.deps.answers, { 'is not installed': answer, 'Sign in to GitHub': 1 })
    s.deps.choose = async (question, options) => {
      const picked = await choose(question, options)
      if (question.includes('is not installed')) meanwhile(s.state)
      return picked
    }
    await firstRunCLI('setup', [], s.deps)
    assert.equal(process.exitCode, 0)
    for (const [question] of s.asked) assert.doesNotMatch(question, /gh auth/)
    assert.equal(s.events.some(([name]) => name === 'git-sign-in'), false)
    return { questions: s.asked.map(([question]) => question), text: s.text() }
  }
  const missing = /^The GitHub client \(gh\) is not installed, so the sign-in cannot run here\./
  // Skip, an owner who leaves, and a second look that finds nothing new.
  for (const answer of [1, null, 0]) {
    const { questions, text } = await run(answer)
    assert.equal(questions.length, 1)
    assert.match(questions[0], missing)
    assert.match(text, /done · Sign in to the Git host \(skipped\)[\s\S]*\nStill to do\nowner-only: git-auth — Install the client\.\n\nCode: 123456/)
  }
  const installed = await run(0, state => { state.client = true })
  assert.equal(installed.questions.length, 2)
  assert.match(installed.questions[1], /^Sign in to GitHub for project work\?/)
  assert.match(installed.text, /done · Sign in to the Git host \(skipped\)[\s\S]*\nStill to do\nowner-only: git-auth — Run the sign-in\.\n\nCode: 123456/)
  const keyed = await run(0, state => { state.gitReady = true })
  assert.equal(keyed.questions.length, 1)
  assert.match(keyed.text, /done · Sign in to the Git host\n/)
})

test('the agent is asked for the Git host client, and the run goes on without it', async t => {
  for (const stuck of [[], ['git-client']]) {
    const s = await server(t, { users: true, uid: 990, installed: ['codex'], signedIn: ['codex'], gitReady: true, missing: ['git', 'git-client'], stuck })
    await firstRunCLI('setup', [], s.deps)
    assert.equal(process.exitCode, 0)
    assert.deepEqual(s.events.find(([name]) => name === 'prepare'), ['prepare', 'codex', ['git', 'git-client']])
    assert.match(s.text(), /\(1 to prepare\)[\s\S]*done · Install what is missing\n[\s\S]*Code: 123456/)
    assert.equal(/Installed: git\nmissing: git-client — Install git-client\.\nInstalled\./.test(s.text()), stuck.length > 0)
    assert.deepEqual(s.names(), ['prepare', 'https', 'service', 'pair'])
  }
})

test('the agent is asked for the browser and the Korean font, and the run goes on without them', async t => {
  const missing = ['page-browser', 'korean-font']
  for (const stuck of [[], missing]) {
    const s = await server(t, { users: true, uid: 990, installed: ['codex'], signedIn: ['codex'], gitReady: true, missing, stuck })
    await firstRunCLI('setup', [], s.deps)
    assert.equal(process.exitCode, 0)
    assert.deepEqual(s.events.find(([name]) => name === 'prepare'), ['prepare', 'codex', missing])
    assert.deepEqual(s.names(), ['prepare', 'https', 'service', 'pair'])
  }
})

test('another tool the owner asked for is installed by the agent and its sign-in is offered', async t => {
  for (const [answer, signed] of [[0, true], [1, false]]) {
    const s = await server(t, { users: true, uid: 990, gitReady: true, missing: ['git'] })
    Object.assign(s.deps.answers, { 'Add another': [2, 0], 'Sign in to agy': answer })
    await firstRunCLI('setup', [], s.deps)
    assert.equal(process.exitCode, 0)
    assert.deepEqual(s.asked[1][1], ['No, go on', 'Claude', 'Antigravity (agy)'])
    assert.deepEqual(s.events.find(([name]) => name === 'prepare'), ['prepare', 'codex', ['git', 'agent-agy']])
    assert.match(s.text(), /codex installs: git, agent-agy\n  · Running a command\ndone · Install what is missing/)
    assert.match(s.text(), /owner-only · Sign in to other tools\n/)
    assert.deepEqual(s.events.filter(([name]) => name === 'sign-in').map(([, tool]) => tool), signed ? ['codex', 'agy'] : ['codex'])
    assert.equal(/not signed in: agy[\s\S]*sign-in agy\n/.test(s.text()), !signed)
  }
})

// The owner rows of the check follow what the run did, as the real check does. The agent reports owner steps anyway.
const REPORT = 'Installed them.\nStill open, all owner-only: private-network, web-hostnames, git-auth, containers'
async function firstUse(t, options = {}) {
  const s = await server(t, { users: true, uid: 990, installed: ['codex'], signedIn: ['codex'], missing: ['git', 'private-network'], network: [backend('NeedsLogin'), backend('NeedsLogin'), ok(), joined], ...options })
  const inspect = s.deps.inspect, install = s.deps.prepare
  s.deps.prepare = async request => ({ ...await install(request), report: REPORT })
  s.deps.inspect = async probe => {
    const rows = await inspect(probe), ids = new Set(rows.map(row => row.id))
    const saved = await readFile(path.join(s.config, 'gusta/SETTINGS.md'), 'utf8').catch(() => '')
    const owner = (id, later) => ({ id, status: 'owner-only', next: `Owner: ${id}.`, ...(later ? { later } : {}) })
    return [...rows,
      ...(ids.has('private-network') || s.events.some(([name]) => name === 'https') ? [] : [owner('private-network')]),
      ...(saved.includes('hyper-hosts: box.') ? [] : [owner('web-hostnames')]),
      owner('containers', true)]
  }
  return s
}
const ending = text => text.split('done · Pair a device\n')[1]

test('a finished run ends with what was installed and the pairing code, and no owner step', async t => {
  const s = await firstUse(t)
  s.deps.answers['Sign in to GitHub'] = 0
  await firstRunCLI('setup', [], s.deps)
  assert.equal(process.exitCode, 0)
  assert.equal(ending(s.text()), '\nInstalled: git, private-network\n\nCode: 123456\nOn your private network: https://box.tail-example.ts.net\n')
  // No owner row and none of the agent's words anywhere, also not for containers, which are not due.
  assert.doesNotMatch(s.text(), /owner-only:|Still open|containers|Still to do/)
})

test('the open owner steps are listed once under one heading, and containers never', async t => {
  const s = await firstUse(t, { missing: ['git'], network: [joined], stuck: [] })
  Object.assign(s.deps.answers, { 'Which agent tool': 1, 'Add another': [2, 0], 'Sign in to agy': 1 })
  s.state.installed.clear()
  s.state.signedIn.clear()
  await firstRunCLI('setup', [], s.deps)
  assert.equal(process.exitCode, 0)
  const end = ending(s.text())
  assert.match(end, /^\nInstalled: git, agent-agy\n\nStill to do\nowner-only: git-auth — Owner: sign in to the Git host\.\nSign in later with:\n[^\n]*sign-in agy\n\nCode: 123456\n/)
  for (const part of ['Still to do', 'Owner: sign in to the Git host.', 'sign-in agy']) assert.equal(s.text().split(part).length, 2, part)
  assert.doesNotMatch(s.text(), /containers|Still open/)

  // Git cannot use the sign-in: no row of the check tells that, so the step's own line is listed there.
  const unlinked = await firstUse(t)
  unlinked.deps.answers['Sign in to GitHub'] = 0
  const call = unlinked.deps.call
  unlinked.deps.call = (command, args, options) => args.includes('setup-git') ? no('refused') : call(command, args, options)
  await firstRunCLI('setup', [], unlinked.deps)
  assert.match(ending(unlinked.text()), /\nStill to do\nGit does not use the GitHub sign-in yet: refused\nRun: [^\n]*setup-git[^\n]*\n\nCode: 123456/)
})

test("the installing step shows the agent's words only while something it was asked for is missing", async t => {
  const s = await firstUse(t, { missing: ['git', 'containers'], stuck: ['containers'] })
  await firstRunCLI('setup', [], s.deps)
  assert.equal(process.exitCode, 1)
  assert.equal(s.text().split('failed · Install what is missing\n')[1], `\nInstalled: git\nmissing: containers — Install containers.\n${REPORT}\n`)
  assert.doesNotMatch(s.text(), /^owner-only:/m)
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
