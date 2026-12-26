import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { callLocal, hyperCLI } from '../src/hyper-cli.mjs'
import { CONTRACT, HYPER_COMMANDS, hyperStateDir, loadModule, ownerDir, projectId, SERVICES, serverFile } from '../src/hyper-contract.mjs'
import { execute } from './helpers/vibe-fixture.mjs'

const pkg = fileURLToPath(new URL('../', import.meta.url))

async function folder(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-hyper-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('a command whose module is not in the build says so and exits 1', async t => {
  const copy = await folder(t)
  // The other hyper modules arrive one by one. This copy never has them.
  const absent = new Set([...Object.values(HYPER_COMMANDS).map(entry => entry.module), './accounts-cli.mjs'].map(file => path.basename(file)))
  await cp(path.join(pkg, 'src'), path.join(copy, 'src'), { recursive: true, filter: file => !absent.has(path.basename(file)) })
  await cp(path.join(pkg, 'bin'), path.join(copy, 'bin'), { recursive: true })
  await cp(path.join(pkg, 'package.json'), path.join(copy, 'package.json'))
  const run = (...args) => execute(process.execPath, [path.join(copy, 'bin/gusta.mjs'), ...args], { cwd: copy, env: { ...process.env, GUSTA_NATIVE: '0', XDG_CONFIG_HOME: copy } })
  // One command that shipped and one that a later module brings.
  for (const command of ['status', 'memory']) {
    await assert.rejects(run('hyper', command), { code: 1, stdout: '', stderr: `gusta hyper ${command}: not available in this build\n` })
  }
  await assert.rejects(run('agents', 'accounts', 'list'), { code: 1, stderr: 'gusta agents accounts: not available in this build\n' })
  await assert.rejects(run('accounts'), { code: 1, stderr: 'gusta accounts: not available in this build\n' })
  await assert.rejects(run('hyper', 'constructor'), { code: 1, stderr: /gusta hyper constructor.*serve, pair/ })
})

test('gusta --help and gusta hyper list the commands in both languages', async t => {
  const config = await folder(t)
  const run = (...args) => execute(process.execPath, [path.join(pkg, 'bin/gusta.mjs'), ...args], { env: { ...process.env, XDG_CONFIG_HOME: config } })
  await mkdir(path.join(config, 'gusta'))
  for (const [language, words] of [['en', /Always-on server/], ['ko', /늘 켜 두고/]]) {
    await writeFile(path.join(config, 'gusta/language'), language + '\n')
    const line = (await run('--help')).stdout.split('\n').find(text => text.startsWith('  gusta hyper '))
    assert.match(line, words)
    const { stdout } = await run('hyper', '--help')
    // `start | stop | status` share one line.
    const listed = stdout.split('\n').filter(text => text.startsWith('  gusta hyper ')).flatMap(text => text.slice(14).split(/\s{2,}/)[0].split(' | ').map(part => part.split(' ')[0]))
    assert.deepEqual(listed.sort(), Object.keys(HYPER_COMMANDS).sort())
  }
})

test('each command reaches the export the table names with its name and arguments', async () => {
  for (const [command, { module, run }] of Object.entries(HYPER_COMMANDS)) {
    const load = async file => ({ [run]: (...args) => [file, ...args.slice(0, 2)] })
    assert.deepEqual(await hyperCLI([command, 'x', '--json'], { load, serviceUser: { platform: 'darwin' } }), [module, command, ['x', '--json']])
  }
})

test('gusta hyper alone leads the first run, and help stays help', async t => {
  const load = async file => ({ firstRunCLI: (...args) => [file, ...args.slice(0, 2)] })
  assert.deepEqual(await hyperCLI([], { load }), ['./hyper-first-run.mjs', 'setup', []])
  const printed = []
  t.mock.method(process.stdout, 'write', text => { printed.push(text); return true })
  try { for (const help of ['help', '-h', '--help']) assert.equal(await hyperCLI([help], { load }), undefined) }
  finally { process.stdout.write.mock.restore() }
  assert.equal(printed.filter(text => /gusta hyper doctor/.test(text)).length, 3)
})

test('local commands re-run as the service user from any other account', async () => {
  const before = process.exitCode
  const answers = { 'getent passwd gusta-work': 'gusta-work:x:991:991::/home/gusta-work:/bin/bash\n', 'cat /etc/gusta-hyper/gusta-work': '991\n', 'id -Gn gusta-work': 'gusta-work\n', 'getent passwd gusta': 'gusta:x:990:990::/home/gusta:/bin/bash\n', 'cat /etc/gusta-hyper/gusta': '990\n', 'cat /opt/gusta-hyper/version': 'one\n' }
  const call = async (command, args) => { if (command === 'find' || command === 'stat') return { code: 0, stdout: command === 'stat' ? '0 41ed\n' : '', stderr: '' }; const stdout = answers[[command, ...args].join(' ')]; return { code: stdout ? 0 : 1, stdout: stdout ?? '', stderr: '' } }
  const load = async () => new Proxy({}, { get: (_, run) => run === 'then' ? undefined : () => 'direct' })
  const typed = async (command, serviceUser, { rest = ['x', '--json'], env = {} } = {}) => {
    const handed = []
    const result = await hyperCLI([command, ...rest], { load, env, serviceUser: { call, load: async () => null, platform: 'linux', inTerminal: async (...line) => { handed.push(line); return 3 }, ...serviceUser } })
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
    const noUser = { uid: 1000, call: async () => ({ code: 2, stdout: '', stderr: '' }) }
    assert.deepEqual(await typed('pair', noUser), { result: 'direct', handed: [] })
    const direct = { result: 'direct', handed: [] }
    const noCopy = { uid: 1000, call: async (...line) => line[1].at(-1) === '/opt/gusta-hyper' ? { code: 1, stdout: '', stderr: '' } : call(...line) }
    assert.deepEqual(await typed('doctor', noCopy), direct)
    // Serving and previews never run project code with the service user's rights.
    for (const uid of [0, 990, 1000]) await assert.rejects(typed('serve', { uid }), /administrator rights/)
    for (const uid of [0, 990, 1000]) await assert.rejects(typed('preview', { uid }, { rest: ['start'] }), /project's room|프로젝트 방/)
    const token = { rest: ['start'], env: { GUSTA_HYPER_PROJECT_TOKEN: 'x' } }
    // Anyone can set a token: it is the account that counts.
    for (const uid of [0, 990, 1000]) await assert.rejects(typed('preview', { uid }, token), /project's room|프로젝트 방/)
    assert.deepEqual(await typed('preview', { uid: 991 }, token), direct)
    for (const step of ['list', 'stop']) for (const uid of [0, 1000]) assert.deepEqual((await typed('preview', { uid }, { ...token, rest: [step] })).handed[0][1].slice(-3), ['hyper', 'preview', step])
    // Without the two users a preview would run with the caller's rights, so only a declared development run starts one.
    const dev = { rest: ['start'], env: { GUSTA_HYPER_DEV: '1' } }
    await assert.rejects(typed('preview', noUser, { rest: ['start'] }), /gusta hyper/)
    assert.deepEqual(await typed('preview', noUser, dev), direct)
    await assert.rejects(typed('preview', { ...noUser, uid: 0 }, dev), /gusta hyper/)
    await assert.rejects(typed('preview', { uid: 1000 }, dev), /project's room|프로젝트 방/)
    assert.deepEqual(await typed('preview', noUser, { rest: ['list'] }), direct)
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
    assert.equal(file, './hyper-preview-sources.mjs')
    return { previewsOf: async root => { asked.push(root); return [open] }, withdraw: async which => { asked.push(which); return {} } }
  }
  const call = async (command, args) => ({ code: args.at(-1).endsWith('-work') ? 1 : 0, stderr: '', stdout: { getent: 'gusta:x:990:990::/home/gusta:/bin/bash', stat: '0 41ed', cat: '990' }[command] ?? '' })
  let text = ''
  const preview = (...rest) => hyperCLI(['preview', ...rest], { load, env: {}, stdout: { write: chunk => { text += chunk } }, serviceUser: { call, uid: 990, platform: 'linux' } })
  await preview('list', '--target', path.join(main, 'src'))
  await preview('stop', 'topic', '--target', tree)
  assert.match(text, /^p1  branch  topic  http:\/\/p1\.test\/\n.*topic\n$/)
  assert.deepEqual(asked, [main, main, { root: main, id: 'p1' }])
  await assert.rejects(preview('stop', 'other', '--target', main), /other/)
})

test('the contract finds modules, state files and projects', async t => {
  const dir = await folder(t)
  assert.equal(await loadModule('./hyper-absent.mjs'), null)
  assert.equal((await loadModule('./hyper-contract.mjs')).SERVICES, SERVICES)
  assert.equal(CONTRACT.routes.events.path, '/api/events')
  assert.equal(serverFile({ XDG_STATE_HOME: dir }), path.join(dir, 'gusta/hyper/server.json'))
  assert.equal(hyperStateDir({ XDG_STATE_HOME: 'relative' }), path.join(os.homedir(), '.local/state/gusta/hyper'))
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
  await mkdir(hyperStateDir(env), { recursive: true })
  return { env, save: server => writeFile(serverFile(env), JSON.stringify(server)) }
}

test('a local call carries the token of the server file and is refused without it', async t => {
  const { env, save } = await serverState(t)
  const control = { host: '127.0.0.1', port: 4000 }
  const { request, sent } = transport(({ headers }) => headers['x-gusta-local'] === 'secret' ? [200, '{"ok":true}'] : [401, '{"error":"local token required"}'])
  const call = body => callLocal('/local/status', body, { env, request })

  await assert.rejects(call(), error => error.code === 'HYPER_NOT_RUNNING' && /gusta hyper start/.test(error.message))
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
  await assert.rejects(callLocal('/local/status', undefined, { env, request: refused.request }), { code: 'HYPER_NOT_RUNNING' })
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

async function listener(t) {
  const requests = []
  const server = http.createServer((request, response) => {
    requests.push([request.method, request.url, request.headers.host, request.headers['x-gusta-local']])
    request.resume().on('end', () => response.end('{"ok":true}'))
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
  const script = `const { callLocal } = await import(${JSON.stringify(new URL('../src/hyper-cli.mjs', import.meta.url).href)}); console.log(JSON.stringify(await callLocal('/local/status', { a: 1 })))`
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
