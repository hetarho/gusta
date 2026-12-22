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
import { CONTRACT, HYPER_COMMANDS, hyperStateDir, loadModule, projectId, SERVICES, serverFile } from '../src/hyper-contract.mjs'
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
  await assert.rejects(run('hyper', 'pair'), { code: 1, stdout: '', stderr: 'gusta hyper pair: not available in this build\n' })
  await assert.rejects(run('agents', 'accounts', 'list'), { code: 1, stderr: 'gusta agents accounts: not available in this build\n' })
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
    for (const command of Object.keys(HYPER_COMMANDS)) assert.match(stdout, new RegExp(`\\b${command}\\b`))
  }
})

test('each command reaches the export the table names with its name and arguments', async () => {
  for (const [command, { module, run }] of Object.entries(HYPER_COMMANDS)) {
    const load = async file => ({ [run]: (...args) => [file, ...args.slice(0, 2)] })
    assert.deepEqual(await hyperCLI([command, 'x', '--json'], { load }), [module, command, ['x', '--json']])
  }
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
