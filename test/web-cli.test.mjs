import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { callLocal, webCLI } from '../src/web-cli.mjs'
import { CONTRACT, loadModule, ownerDir, projectId, SERVICES, serverFile, WEB_COMMANDS, webStateDir } from '../src/web-contract.mjs'
import { developmentRun, inspectUsers } from '../src/host-users.mjs'
import { execute } from './helpers/vibe-fixture.mjs'

const pkg = fileURLToPath(new URL('../', import.meta.url))
// The messages are compared in English, whatever language this machine's owner chose.
const settings = process.env.XDG_CONFIG_HOME = await mkdtemp(path.join(os.tmpdir(), 'gusta-web-'))
after(() => rm(settings, { recursive: true, force: true }))

async function folder(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-web-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// The table of WEB-57: the groups of the help, and the commands that answer on a machine with neither a host nor a
// server of the caller's own.
const GROUPS = {
  Screen: ['serve', 'rooms', 'handover', 'memory', 'screens'],
  Host: ['setup', 'doctor', 'start', 'stop', 'status', 'upgrade', 'owner', 'tools', 'pair', 'devices', 'projects', 'add', 'remove', 'request', 'letter', 'rights', 'containers'],
  Publishing: ['preview', 'live', 'domain', 'external'],
}
const COMMANDS = Object.values(GROUPS).flat(), ANYWHERE = ['setup', 'doctor', 'serve', 'screens']
const REFUSING = COMMANDS.filter(command => !ANYWHERE.includes(command))
const WORDS = ['web', 'vps', 'hyper']
const RUNNING = { pid: process.pid, startedAt: new Date().toISOString() }
// Stands in for the build: every export answers with its module, its command and its arguments.
const build = async file => new Proxy({}, { get: (_, run) => run === 'then' ? undefined : (command, args) => [file, run, command, args] })
const reached = (command, ...args) => [WEB_COMMANDS[command].module, WEB_COMMANDS[command].run, command, args]
// A machine on which GUSTA created the accounts `names`. Whatever asks systemd fails the test.
const accounts = (...names) => async (command, args) => {
  assert.ok(![command, ...args].includes('systemctl'), 'systemd was asked')
  const name = path.basename(args.at(-1)), id = { gusta: 990, 'gusta-work': 991 }[name]
  const known = { getent: `${name}:x:${id}:${id}::/home/${name}:/bin/bash`, cat: String(id), id: name }
  if (command === 'stat') return { code: 0, stdout: '0 41ed', stderr: '' }
  if (command === 'sudo' && args.slice(-2).join(' ') === 'id -u') return { code: 0, stdout: '991', stderr: '' }
  return names.includes(name) && known[command] ? { code: 0, stdout: known[command], stderr: '' } : { code: 2, stdout: '', stderr: '' }
}

test('a command whose module is not in the build says so and exits 1', async t => {
  const copy = await folder(t)
  // The server's other modules arrive one by one. This copy never has them.
  const absent = new Set([...Object.values(WEB_COMMANDS).map(entry => entry.module), './accounts-cli.mjs'].map(file => path.basename(file)))
  await cp(path.join(pkg, 'src'), path.join(copy, 'src'), { recursive: true, filter: file => !absent.has(path.basename(file)) })
  await cp(path.join(pkg, 'bin'), path.join(copy, 'bin'), { recursive: true })
  await cp(path.join(pkg, 'package.json'), path.join(copy, 'package.json'))
  const env = { ...process.env, GUSTA_NATIVE: '0', XDG_CONFIG_HOME: copy, XDG_STATE_HOME: copy }
  const run = (...args) => execute(process.execPath, [path.join(copy, 'bin/gusta.mjs'), ...args], { cwd: copy, env })
  // This process stands in for a server of the caller's own, so the answer is the same on a machine with a host and without.
  await mkdir(webStateDir(env), { recursive: true })
  await writeFile(serverFile(env), JSON.stringify(RUNNING))
  // One command that shipped and one that a later module brings.
  for (const command of ['status', 'memory']) for (const word of WORDS) {
    await assert.rejects(run(word, command), { code: 1, stdout: '', stderr: `gusta ${word} ${command}: not available in this build\n` })
  }
  await assert.rejects(run('agents', 'accounts', 'list'), { code: 1, stderr: 'gusta agents accounts: not available in this build\n' })
  await assert.rejects(run('accounts'), { code: 1, stderr: 'gusta accounts: not available in this build\n' })
  // An unknown command is answered with the word that was typed.
  for (const word of WORDS) await assert.rejects(run(word, 'constructor'), { code: 1, stderr: new RegExp(`gusta ${word} constructor.*serve, rooms`) })
})

test('gusta --help names the two words, and both print one help in the four groups, in both languages', async t => {
  const config = await folder(t)
  const run = (...args) => execute(process.execPath, [path.join(pkg, 'bin/gusta.mjs'), ...args], { env: { ...process.env, XDG_CONFIG_HOME: config } })
  await mkdir(path.join(config, 'gusta'))
  for (const [language, always, titles, mark] of [['en', /always-on server/, ['No command', ...Object.keys(GROUPS)], '(needs a server)'], ['ko', /늘 켜 두고/, ['명령 없이', '화면', '호스트', '외부 공개'], '(서버 필요)']]) {
    await writeFile(path.join(config, 'gusta/language'), language + '\n')
    const top = (await run('--help')).stdout
    assert.match(top, /^ {2}gusta web /m)
    assert.match(top.split('\n').find(text => text.startsWith('  gusta vps ')), always)
    const [help, ...others] = (await Promise.all(WORDS.map(word => run(word, '--help')))).map(({ stdout }) => stdout)
    for (const other of others) assert.equal(other, help)
    for (const text of [top, help]) assert.doesNotMatch(text, /hyper/i)
    const [words, ...groups] = help.trimEnd().split('\n\n').slice(-4).map(block => block.split('\n'))
    assert.deepEqual([words, ...groups].map(([title]) => title), titles)
    assert.deepEqual(words.slice(1).map(line => line.trim().split(/\s{2,}/)[0]), ['gusta web', 'gusta vps'])
    assert.deepEqual(groups.map(([, ...lines]) => lines.map(line => line.trim().split(' ')[0])), Object.values(GROUPS))
    // The line of a command that refuses on a machine without a server says so.
    assert.deepEqual(groups.flatMap(([, ...lines]) => lines).filter(line => line.endsWith(mark)).map(line => line.trim().split(' ')[0]), REFUSING)
  }
})

test("under each word a command reaches the export the table names, where a server of the caller's own runs", async t => {
  const { env, save } = await serverState(t)
  await save(RUNNING)
  assert.deepEqual(Object.keys(WEB_COMMANDS), COMMANDS)
  for (const platform of ['darwin', 'win32', 'linux']) for (const word of WORDS) for (const command of COMMANDS) {
    // On Linux `serve` keeps its own refusal.
    if (platform === 'linux' && command === 'serve') continue
    assert.deepEqual(await webCLI([command, 'x', '--json'], { word, env, load: build, serviceUser: { platform, uid: 1000, call: accounts() } }), reached(command, 'x', '--json'))
  }
})

test('gusta vps and the alias alone lead the first run, and help stays help', async t => {
  for (const word of ['vps', 'hyper', undefined]) assert.deepEqual(await webCLI([], { word, load: build, serviceUser: { call: () => assert.fail('nothing is asked') } }), reached('setup'))
  const printed = []
  t.mock.method(process.stdout, 'write', text => { printed.push(text); return true })
  try { for (const help of ['help', '-h', '--help']) for (const word of WORDS) assert.equal(await webCLI([help], { word, load: build }), undefined) }
  finally { process.stdout.write.mock.restore() }
  assert.equal(printed.filter(text => /^ {2}doctor /m.test(text)).length, 9)
})

test('without systemd the first run refuses under every spelling', async t => {
  const before = process.exitCode
  t.after(() => { process.exitCode = before })
  for (const platform of ['darwin', 'win32']) for (const [word, ...args] of [['vps'], ['vps', 'setup'], ['web', 'setup'], ['hyper'], ['hyper', 'setup']]) {
    let text = ''
    process.exitCode = 0
    await webCLI(args, { word, platform, language: 'en', output: { write: chunk => { text += chunk } }, serviceUser: { platform } })
    assert.deepEqual([text, process.exitCode], ['gusta vps runs on a Linux machine with systemd. To try the server here, run gusta web serve.\n', 1])
  }
})

test('gusta web alone shows the server there is and starts none', async t => {
  const before = process.exitCode
  t.after(() => { process.exitCode = before })
  const { env, save } = await serverState(t)
  const { port, requests } = await listener(t, '{"devices":[{},{}]}')
  let text = ''
  const web = async (serviceUser, more = {}) => {
    text = ''
    process.exitCode = 0
    return webCLI([], { word: 'web', env: { ...env, ...more }, load: async file => { assert.equal(file, './host-first-run.mjs'); return build(file) }, stdout: { write: chunk => { text += chunk } }, serviceUser: { uid: 1000, call: accounts(), ...serviceUser } })
  }
  // On a host the module of the first run shows the status, whatever this account's own folder holds.
  const status = ['./host-first-run.mjs', 'firstRunCLI', 'web', []]
  assert.deepEqual(await web({ platform: 'linux', call: accounts('gusta', 'gusta-work') }), status)
  // Everywhere else a declared development run is answered alike, and systemd is never asked.
  const machines = ['linux', 'darwin', 'win32'].flatMap(platform => [[platform, {}], [platform, { GUSTA_HOST_DEV: '1' }]])
  for (const [platform, more] of machines) {
    assert.equal(await web({ platform }, more), undefined)
    assert.match(text, /this computer is not ready/)
    assert.deepEqual([text.match(/gusta \w+(?: serve)?/g), process.exitCode], [[platform === 'linux' ? 'gusta vps' : 'gusta web serve'], 1])
  }
  assert.deepEqual(requests, [])
  await save({ ...RUNNING, control: { host: '127.0.0.1', port }, localToken: 'secret' })
  for (const [platform, more] of machines) {
    assert.equal(await web({ platform }, more), undefined)
    assert.deepEqual([text, process.exitCode], [`Your server runs at http://127.0.0.1:${port}\nPaired devices: 2\n`, 0])
  }
  assert.deepEqual(requests, machines.map(() => ['GET', '/local/devices', `127.0.0.1:${port}`, 'secret']))
  assert.deepEqual(await web({ platform: 'linux', call: accounts('gusta', 'gusta-work') }), status)
})

test("a machine with neither a host nor a server of the caller's own refuses every command that needs one", async t => {
  const { env, save } = await serverState(t)
  const typed = (command, { word = 'vps', platform = 'linux', uid = 1000, more } = {}) =>
    webCLI([command], { word, env: { ...env, ...more }, load: build, serviceUser: { platform, uid, call: accounts() } })
  const names = { linux: 'gusta vps', darwin: 'gusta web serve', win32: 'gusta web serve' }
  // A record that a killed server left, one from before the last boot, and one that is damaged are no server.
  for (const record of [undefined, { ...RUNNING, pid: 2 ** 31 - 2 }, { ...RUNNING, startedAt: new Date(0).toISOString() }, 'damaged']) {
    if (record) await save(record)
    for (const platform of Object.keys(names)) for (const command of REFUSING) {
      const answers = await Promise.all(WORDS.map(word => typed(command, { word, platform }).then(() => assert.fail(`${command} ran`), error => { assert.equal(error.name, 'SkillPackageError'); return error.message })))
      assert.deepEqual(answers[0].match(/gusta \w+(?: serve)?/g), [names[platform]], `${platform} ${command}`)
      assert.equal(new Set(answers).size, 1)
    }
  }
  for (const platform of Object.keys(names)) for (const command of ANYWHERE) {
    if (platform === 'linux' && command === 'serve') await assert.rejects(typed(command), /administrator rights/)
    else assert.deepEqual(await typed(command, { platform }), reached(command))
  }
  // A declared development run counts as a host. Root never has one.
  for (const platform of Object.keys(names)) for (const command of COMMANDS) assert.deepEqual(await typed(command, { platform, more: { GUSTA_HOST_DEV: '1' } }), reached(command))
  await assert.rejects(typed('pair', { uid: 0, more: { GUSTA_HOST_DEV: '1' } }), /gusta vps/)
})

test('a preview asks for a server before it asks which account may run it', async t => {
  const { env, save } = await serverState(t)
  const callers = { root: { uid: 0, call: accounts() }, 'the project user': { uid: 991, call: accounts('gusta-work') }, another: { uid: 1000, call: accounts() } }
  const typed = (step, caller) => webCLI(['preview', step], { word: 'web', env, load: build, serviceUser: { platform: 'linux', ...callers[caller] } })
  for (const caller of Object.keys(callers)) for (const step of ['start', 'list', 'stop']) await assert.rejects(typed(step, caller), /^SkillPackageError: preview needs a server, and this machine has none\. Set one up with gusta vps\.$/, `${caller} ${step}`)
  await save(RUNNING)
  for (const caller of Object.keys(callers)) {
    for (const step of ['list', 'stop']) assert.deepEqual(await typed(step, caller), reached('preview', step))
    if (caller === 'the project user') assert.deepEqual(await typed('start', caller), reached('preview', 'start'))
    else await assert.rejects(typed('start', caller), /this server has no user of its own for that yet/, caller)
  }
})

// What `preview` answered each caller before `vibe showcase` got a rule of its own for the same question (ARCH-43), word for word.
async function previewBefore(step, { dev, call, uid, platform }) {
  if (platform !== 'linux') return 'runs'
  const accounts = await inspectUsers({ call }), { service, project } = accounts
  if (uid !== 0 && uid === project?.uid || (step === 'start' ? developmentRun({ dev, uid, accounts }) : !service)) return 'runs'
  if (step === 'start' && !service) return "This runs the project's code, and this server has no user of its own for that yet. Run gusta vps first."
  if (step === 'start') return "This runs the project's code, so only the project's own session starts it. Ask for it in the project's room."
  return uid === service.uid ? 'asks the server' : 'is handed over'
}

test('a preview answers every caller on every machine as it did before the core served a branch, and a start that may run carries the answer', async t => {
  const { env, save } = await serverState(t), project = await folder(t), log = path.join(project, 'git.log')
  await mkdir(path.join(project, '.git'))
  // Past the question for a server, which comes first.
  await save(RUNNING)
  const answer = (stdout, code = 0, stderr = '') => ({ code, stdout, stderr })
  const copy = { 'cat /opt/gusta-hyper/version': answer('one') }
  const machine = (names, answers = {}, stat = () => undefined) => async (command, args) => ({ ...copy, ...answers })[[command, ...args].join(' ')]
    ?? (command === 'find' ? answer('') : command === 'stat' ? stat(args.at(-1)) : undefined) ?? accounts(...names)(command, args)
  const both = ['gusta', 'gusta-work'], uninspected = () => assert.fail('an account was inspected')
  const records = why => file => file === '/etc/gusta-hyper' ? answer('', 1, why) : undefined, bare = answers => machine([], answers, records('No such file or directory'))
  const machines = {
    'both accounts': { call: machine(both) },
    'both accounts, a group lookup that failed': { call: machine(both, { 'id -Gn gusta-work': answer('', 1) }) },
    'both accounts with one id': { call: machine(both, { 'getent passwd gusta-work': answer('gusta-work:x:990:990::/home/gusta-work:/bin/bash'), 'cat /etc/gusta-hyper/gusta-work': answer('990') }), own: 990 },
    'the project account alone': { call: machine(['gusta-work']) },
    'the service account alone': { call: machine(['gusta']) },
    'neither account': { call: bare() },
    'an inspection that fails': { call: async () => answer('', 1) },
    'an account lookup that ended with another code': { call: bare({ 'getent passwd gusta': answer('', 3) }) },
    'an account lookup answered with another account': { call: bare({ 'getent passwd gusta': answer('someone:x:990:990::/home/someone:/bin/sh') }) },
    '/ and /etc cannot be read': { call: machine([], {}, () => answer('', 1)) },
    'the records folder cannot be read': { call: machine([], {}, records('Permission denied')) },
    'a records folder while neither account exists': { call: machine([]) },
    'a record that does not hold the id of its account': { call: machine(both, { 'cat /etc/gusta-hyper/gusta': answer('12') }) },
    'a record that cannot be read': { call: machine(both, { 'cat /etc/gusta-hyper/gusta-work': answer('', 1) }) },
    macOS: { platform: 'darwin', call: uninspected },
    Windows: { platform: 'win32', call: uninspected },
  }
  const now = async (step, { dev, ...caller }) => {
    let seen, handed
    const load = async file => file === './publish-preview-sources.mjs' ? { ...await import('../src/publish-preview-sources.mjs'), previewsOf: async () => { seen = 'asks the server'; return [] } }
      : { previewCLI: (command, args, { check }) => { handed = check; return [file, 'previewCLI', command, args] } }
    const inTerminal = async () => { seen = 'is handed over'; return 0 }
    const args = ['preview', step, '--target', project]
    // Whatever the caller of the entry says of itself, the command gets the answer of the route, and only a start gets one that the core takes.
    return webCLI(args, { word: 'web', env: { ...env, ...dev && { GUSTA_HOST_DEV: '1' } }, load, stdout: { write() {} }, check: { refused: null }, serviceUser: { ...caller, inTerminal } }).then(result => {
      if (result) assert.deepEqual([result, handed], [reached(...args), step === 'start' ? { refused: null } : {}])
      return result ? 'runs' : seen
    }, error => seen ?? error.message)
  }
  const answers = new Set(), { kill } = process, signals = []
  t.mock.method(process, 'kill', (pid, signal) => { if (signal) signals.push([pid, signal]); return kill.call(process, pid, signal) })
  t.after(() => { delete process.env.GIT_TRACE })
  process.env.GIT_TRACE = log
  for (const [name, { platform = 'linux', call, own = 991 }] of Object.entries(machines)) {
    for (const [caller, uid] of Object.entries({ root: 0, 'the project user': own, 'the service user': 990, 'another account': 1000 })) {
      for (const dev of [false, true]) for (const step of ['start', 'list', 'stop']) {
        const asked = { dev, uid, platform, call }, expected = await previewBefore(step, asked)
        assert.equal(await now(step, asked), expected, `${name}, ${caller}${dev ? ' in a declared development run' : ''}, ${step}`)
        answers.add(expected)
      }
    }
  }
  assert.equal(answers.size, 5)
  // The entry itself runs no Git in the project and ends no process, for whoever asks.
  assert.deepEqual([existsSync(log), signals], [false, []])
})

test('what a unit of an installed host runs still works under the alias', async t => {
  const { env } = await serverState(t)
  const serviceUser = { platform: 'linux', uid: 990, call: accounts('gusta', 'gusta-work'), load: async () => ({ projectLauncher() {} }) }
  // The watcher runs while the server is stopped.
  for (const [command, ...args] of [['serve'], ['serve', '--instance', 'dev'], ['owner', '_watch']]) {
    assert.deepEqual(await webCLI([command, ...args], { word: 'hyper', env, load: build, serviceUser }), reached(command, ...args))
  }
})

test('local commands re-run as the service user from any other account', async t => {
  const before = process.exitCode
  const answers = { 'getent passwd gusta-work': 'gusta-work:x:991:991::/home/gusta-work:/bin/bash\n', 'cat /etc/gusta-hyper/gusta-work': '991\n', 'id -Gn gusta-work': 'gusta-work\n', 'getent passwd gusta': 'gusta:x:990:990::/home/gusta:/bin/bash\n', 'cat /etc/gusta-hyper/gusta': '990\n', 'cat /opt/gusta-hyper/version': 'one\n' }
  const call = async (command, args) => { if (command === 'find' || command === 'stat') return { code: 0, stdout: command === 'stat' ? '0 41ed\n' : '', stderr: '' }; const stdout = answers[[command, ...args].join(' ')]; return { code: stdout ? 0 : 1, stdout: stdout ?? '', stderr: '' } }
  const load = async () => new Proxy({}, { get: (_, run) => run === 'then' ? undefined : () => 'direct' })
  const typed = async (command, serviceUser, { rest = ['x', '--json'], env = {} } = {}) => {
    const handed = []
    const result = await webCLI([command, ...rest], { load, env, serviceUser: { call, load: async () => null, platform: 'linux', inTerminal: async (...line) => { handed.push(line); return 3 }, ...serviceUser } })
    return { result, handed }
  }
  try {
    for (const command of ['pair', 'devices', 'projects', 'add', 'remove', 'rooms', 'handover', 'doctor']) {
      for (const [uid, program] of [[0, 'runuser'], [1000, 'sudo']]) {
        process.exitCode = 0
        const { result, handed } = await typed(command, { uid })
        assert.equal(result, undefined)
        assert.equal(process.exitCode, 3)
        const [[sent, args, { cwd }]] = handed
        // The other commands may name a file or folder relative to the caller's own.
        assert.equal(cwd, command === 'doctor' ? '/srv/gusta' : undefined)
        assert.deepEqual([handed.length, sent, args[args.indexOf('--') - 1], args.includes('-n')], [1, program, 'gusta', false])
        assert.deepEqual(args.slice(-4), ['hyper', command, 'x', '--json'])
      }
      assert.deepEqual(await typed(command, { uid: 990 }), { result: 'direct', handed: [] })
    }
    // Without that user the command reaches a server of the caller's own.
    const noUser = { uid: 1000, call: async () => ({ code: 2, stdout: '', stderr: '' }) }, own = await serverState(t)
    await own.save(RUNNING)
    assert.deepEqual(await typed('pair', noUser, { env: own.env }), { result: 'direct', handed: [] })
    const direct = { result: 'direct', handed: [] }
    const noCopy = { uid: 1000, call: async (...line) => line[1].at(-1) === '/opt/gusta-hyper' ? { code: 1, stdout: '', stderr: '' } : call(...line) }
    assert.deepEqual(await typed('doctor', noCopy), direct)
    // Serving and previews never run project code with the service user's rights.
    for (const uid of [0, 990, 1000]) await assert.rejects(typed('serve', { uid }), /administrator rights/)
    for (const uid of [0, 990, 1000]) await assert.rejects(typed('preview', { uid }, { rest: ['start'] }), /project's room|프로젝트 방/)
    const token = { rest: ['start'], env: { GUSTA_WEB_PROJECT_TOKEN: 'x' } }
    // Anyone can set a token: it is the account that counts.
    for (const uid of [0, 990, 1000]) await assert.rejects(typed('preview', { uid }, token), /project's room|프로젝트 방/)
    assert.deepEqual(await typed('preview', { uid: 991 }, token), direct)
    for (const step of ['list', 'stop']) for (const uid of [0, 1000]) assert.deepEqual((await typed('preview', { uid }, { ...token, rest: [step] })).handed[0][1].slice(-3), ['hyper', 'preview', step])
    // Without the two users a preview would run with the caller's rights, so only a declared development run starts one.
    const dev = { rest: ['start'], env: { ...own.env, GUSTA_HOST_DEV: '1' } }
    await assert.rejects(typed('preview', noUser, { ...dev, env: own.env }), /gusta vps/)
    assert.deepEqual(await typed('preview', noUser, dev), direct)
    await assert.rejects(typed('preview', { ...noUser, uid: 0 }, dev), /gusta vps/)
    await assert.rejects(typed('preview', { uid: 1000 }, dev), /project's room|프로젝트 방/)
    assert.deepEqual(await typed('preview', noUser, { rest: ['list'], env: own.env }), direct)
  } finally { process.exitCode = before }
})

test('the service user lists and stops the previews of a project without running Git', async t => {
  const dir = await folder(t), main = path.join(dir, 'project'), tree = path.join(dir, 'tree')
  await mkdir(path.join(main, '.git', 'worktrees', 'tree'), { recursive: true })
  await mkdir(path.join(main, 'src'))
  await mkdir(tree)
  await writeFile(path.join(tree, '.git'), `gitdir: ${main}/.git/worktrees/tree\n`)
  const open = { id: 'p1', kind: 'branch', name: 'topic', url: 'http://p1.test/' }, asked = []
  const load = async file => {
    assert.equal(file, './publish-preview-sources.mjs')
    return { ...await import('../src/publish-preview-sources.mjs'), previewsOf: async root => { asked.push(root); return [open] }, withdraw: async which => { asked.push(which); return {} } }
  }
  const call = async (command, args) => ({ code: args.at(-1).endsWith('-work') ? 1 : 0, stderr: '', stdout: { getent: 'gusta:x:990:990::/home/gusta:/bin/bash', stat: '0 41ed', cat: '990' }[command] ?? '' })
  let text = ''
  const preview = (...rest) => webCLI(['preview', ...rest], { load, env: {}, stdout: { write: chunk => { text += chunk } }, serviceUser: { call, uid: 990, platform: 'linux' } })
  await preview('list', '--target', path.join(main, 'src'))
  await preview('stop', 'topic', '--target', tree)
  assert.match(text, /^p1  branch  topic  http:\/\/p1\.test\/  .+ · .+\n.*topic\n$/)
  assert.deepEqual(asked, [main, main, { root: main, id: 'p1' }])
  await assert.rejects(preview('stop', 'other', '--target', main), /other/)
})

test('the contract finds modules, state files and projects', async t => {
  const dir = await folder(t)
  assert.equal(await loadModule('./web-absent.mjs'), null)
  assert.equal((await loadModule('./web-contract.mjs')).SERVICES, SERVICES)
  assert.equal(CONTRACT.routes.events.path, '/api/events')
  assert.equal(serverFile({ XDG_STATE_HOME: dir }), path.join(dir, 'gusta/hyper/server.json'))
  assert.equal(webStateDir({ XDG_STATE_HOME: 'relative' }), path.join(os.homedir(), '.local/state/gusta/hyper'))
  await mkdir(path.join(dir, 'project'))
  await symlink(path.join(dir, 'project'), path.join(dir, 'link'))
  assert.match(projectId(path.join(dir, 'project')), /^[0-9a-f]{12}$/)
  assert.equal(projectId(path.join(dir, 'link')), projectId(path.join(dir, 'project')))
})

test('every route has a method and a path of its own, inside its plane', () => {
  const { routes, localRoutes, projectRoutes, assets } = CONTRACT
  const shapes = Object.entries(routes).map(([name, { method, path: route }]) => {
    assert.match(method, /^(?:GET|POST|DELETE)$/, name)
    assert.match(route, /^\/api(?:\/(?::\w+|[a-z-]+))+$/, name)
    return `${method} ${route.replace(/:\w+/g, ':')}` // Two parameter names match the same request.
  })
  assert.equal(new Set(shapes).size, shapes.length)
  for (const [plane, table] of [['/local/', localRoutes], ['/project/', projectRoutes]]) {
    for (const route of Object.values(table)) assert.ok(route.startsWith(plane), route)
    assert.equal(new Set(Object.values(table)).size, Object.keys(table).length)
  }
  // The client reads it before pairing.
  assert.ok(!assets.ownerTheme.startsWith('/api/'))
})

test("the owner's folder follows XDG_DATA_HOME", () => {
  const data = path.join(os.tmpdir(), 'data')
  assert.equal(ownerDir({ XDG_DATA_HOME: data }), path.join(data, 'gusta/hyper/owner'))
  for (const env of [{}, { XDG_DATA_HOME: 'relative' }]) assert.equal(ownerDir(env), path.join(os.homedir(), '.local/share/gusta/hyper/owner'))
})

// Stands in for http.request: records each request and answers with `reply(options)`.
function transport(reply = () => [200, '{"ok":true}']) {
  const sent = []
  const request = (options, onResponse) => {
    const outgoing = new EventEmitter()
    outgoing.end = body => {
      sent.push({ ...options, body })
      const answer = reply(options)
      if (answer instanceof Error) outgoing.emit('error', answer)
      else onResponse(Object.assign(Readable.from([Buffer.from(answer[1])]), { statusCode: answer[0] }))
    }
    return outgoing
  }
  return { request, sent }
}

async function serverState(t) {
  const env = { XDG_STATE_HOME: await folder(t) }
  await mkdir(webStateDir(env), { recursive: true })
  return { env, save: server => writeFile(serverFile(env), JSON.stringify(server)) }
}

test('a local call carries the token of the server file and is refused without it', async t => {
  const { env, save } = await serverState(t)
  const control = { host: '127.0.0.1', port: 4000 }
  const { request, sent } = transport(({ headers }) => headers['x-gusta-local'] === 'secret' ? [200, '{"ok":true}'] : [401, '{"error":"local token required"}'])
  const call = body => callLocal('/local/status', body, { env, request })

  await assert.rejects(call(), error => error.code === 'WEB_NOT_RUNNING' && /gusta vps start/.test(error.message))
  for (const server of [null, { control }, { control, localToken: '' }]) {
    await save(server)
    await assert.rejects(call(), /server\.json/)
  }
  assert.deepEqual(sent, [])

  await save({ control, localToken: 'secret' })
  assert.deepEqual(await call(), { ok: true })
  assert.deepEqual(await call({ a: 1 }), { ok: true })
  assert.deepEqual(sent.map(({ method, host, port, path, body }) => [method, host, port, path, body]), [
    ['GET', '127.0.0.1', 4000, '/local/status', undefined],
    ['POST', '127.0.0.1', 4000, '/local/status', '{"a":1}'],
  ])
  await save({ control, localToken: 'other' })
  await assert.rejects(call(), /local token required/)

  const refused = transport(() => Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))
  await assert.rejects(callLocal('/local/status', undefined, { env, request: refused.request }), { code: 'WEB_NOT_RUNNING' })
  const redirect = transport(() => [302, ''])
  await assert.rejects(callLocal('/local/status', undefined, { env, request: redirect.request }), /302/)
  assert.equal(redirect.sent.length, 1)
})

test('the token goes only to a recorded IP literal and port', async t => {
  const { env, save } = await serverState(t)
  const { request, sent } = transport()
  const call = async (host, port) => {
    await save({ control: { host, port }, localToken: 'secret' })
    return callLocal('/local/status', undefined, { env, request })
  }
  for (const host of [undefined, '', 'localhost', 'box.example', '127.1', '[::1]', '0.0.0.0', '::', '0:0:0:0:0:0:0:0', '::0.0.0.0', '::%lo', '::ffff:0.0.0.0', '::ffff:0:0']) {
    await assert.rejects(call(host, 4000), /server\.json/, String(host))
  }
  for (const port of [undefined, 0, -1, 65536, 1.5, '4000']) await assert.rejects(call('127.0.0.1', port), /server\.json/, String(port))
  assert.deepEqual(sent, [])

  const endpoints = [['127.0.0.1', 6000], ['::1', 6667], ['100.64.0.1', 10080], ['fd7a::1', 4000]]
  for (const [host, port] of endpoints) assert.deepEqual(await call(host, port), { ok: true })
  assert.deepEqual(sent.map(({ host, port, headers }) => [host, port, headers['x-gusta-local']]), endpoints.map(endpoint => [...endpoint, 'secret']))
  for (const { agent } of sent) assert.notEqual(agent, http.globalAgent)
})

async function listener(t, answer = '{"ok":true}') {
  const requests = []
  const server = http.createServer((request, response) => {
    requests.push([request.method, request.url, request.headers.host, request.headers['x-gusta-local']])
    request.resume().on('end', () => response.end(answer))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { requests, port: server.address().port }
}

test('a real call reaches the listener without the proxy of the environment', async t => {
  const { env: state, save } = await serverState(t)
  const control = await listener(t)
  const proxy = await listener(t)
  await save({ control: { host: '127.0.0.1', port: control.port }, localToken: 'secret' })
  const proxyURL = `http://127.0.0.1:${proxy.port}`
  const env = { ...process.env, ...state, XDG_CONFIG_HOME: state.XDG_STATE_HOME, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxyURL, http_proxy: proxyURL, NO_PROXY: '', no_proxy: '' }
  const script = `const { callLocal } = await import(${JSON.stringify(new URL('../src/web-cli.mjs', import.meta.url).href)}); console.log(JSON.stringify(await callLocal('/local/status', { a: 1 })))`
  assert.equal((await execute(process.execPath, ['--input-type=module', '-e', script], { env })).stdout, '{"ok":true}\n')
  assert.deepEqual(control.requests, [['POST', '/local/status', `127.0.0.1:${control.port}`, 'secret']])
  assert.deepEqual(proxy.requests, [])
})

test('a signal ends a call to a server that hangs before or during its answer', { timeout: 10000 }, async t => {
  const { env, save } = await serverState(t)
  for (const start of [() => {}, response => response.write('{"ok":')]) {
    const server = http.createServer((request, response) => start(response))
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.closeAllConnections())
    t.after(() => server.close())
    await save({ control: { host: '127.0.0.1', port: server.address().port }, localToken: 'secret' })
    await assert.rejects(callLocal('/local/status', undefined, { env, signal: AbortSignal.timeout(100) }))
  }
})
