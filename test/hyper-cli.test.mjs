import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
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

test('a local call carries the token of the server file and is refused without it', async t => {
  const env = { XDG_STATE_HOME: await folder(t) }
  const calls = []
  const fetch = async (url, options) => {
    calls.push([options.method, url, options.body])
    return options.headers['x-gusta-local'] === 'secret' ? Response.json({ ok: true }) : Response.json({ error: 'local token required' }, { status: 401 })
  }
  const save = server => writeFile(serverFile(env), JSON.stringify(server))
  const call = body => callLocal('/local/status', body, { env, fetch })

  await assert.rejects(call(), error => error.code === 'HYPER_NOT_RUNNING' && /gusta hyper start/.test(error.message))
  await mkdir(hyperStateDir(env), { recursive: true })
  await save({ control: { host: '127.0.0.1', port: 4000 } })
  await assert.rejects(call(), /server\.json/)
  assert.deepEqual(calls, [])

  await save({ control: { host: '127.0.0.1', port: 4000 }, localToken: 'secret' })
  assert.deepEqual(await call(), { ok: true })
  assert.deepEqual(await call({ a: 1 }), { ok: true })
  assert.deepEqual(calls, [['GET', 'http://127.0.0.1:4000/local/status', undefined], ['POST', 'http://127.0.0.1:4000/local/status', '{"a":1}']])
  await save({ control: { host: '127.0.0.1', port: 4000 }, localToken: 'other' })
  await assert.rejects(call(), /local token required/)

  const refused = async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }
  await assert.rejects(callLocal('/local/status', undefined, { env, fetch: refused }), { code: 'HYPER_NOT_RUNNING' })
})

test('the token goes only to the address the listener is bound to', async t => {
  const env = { XDG_STATE_HOME: await folder(t) }
  await mkdir(hyperStateDir(env), { recursive: true })
  // Another process holds the same port on loopback.
  const received = { 'http://127.0.0.1:4000': [], 'http://100.64.0.1:4000': [], 'http://[fd7a::1]:4000': [] }
  const fetch = async (url, options) => {
    received[new URL(url).origin].push(options.headers['x-gusta-local'])
    return Response.json({ ok: true })
  }
  const names = { 'box.example': '100.64.0.1', any: '0.0.0.0' }
  const lookup = async host => ({ address: names[host] ?? host, family: host.includes(':') ? 6 : 4 })
  const call = async host => {
    await writeFile(serverFile(env), JSON.stringify({ control: { host, port: 4000 }, localToken: 'secret' }))
    return callLocal('/local/status', undefined, { env, fetch, lookup })
  }
  for (const host of ['100.64.0.1', 'box.example', 'fd7a::1']) await call(host)
  for (const host of [undefined, '', '0.0.0.0', '::', 'any']) await assert.rejects(call(host), /server\.json/)
  assert.deepEqual(received, { 'http://127.0.0.1:4000': [], 'http://100.64.0.1:4000': ['secret', 'secret'], 'http://[fd7a::1]:4000': ['secret'] })
})

async function listener(t, port, host) {
  const requests = []
  const server = http.createServer((request, response) => {
    requests.push([request.method, request.url, request.headers.host, request.headers['x-gusta-local']])
    response.setHeader('content-type', 'application/json')
    request.resume().on('end', () => response.end('{"ok":true}'))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { requests, port: server.address().port }
}

test('a real call reaches a listener bound by name, without the proxy of the environment', async t => {
  const state = await folder(t)
  await mkdir(hyperStateDir({ XDG_STATE_HOME: state }), { recursive: true })
  const control = await listener(t, 0, 'localhost')
  const proxy = await listener(t, 0, '127.0.0.1')
  await writeFile(serverFile({ XDG_STATE_HOME: state }), JSON.stringify({ control: { host: 'localhost', port: control.port }, localToken: 'secret' }))
  const proxyURL = `http://127.0.0.1:${proxy.port}`
  const env = { ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxyURL, http_proxy: proxyURL, NO_PROXY: '', no_proxy: '' }
  const script = `const { callLocal } = await import(${JSON.stringify(new URL('../src/hyper-cli.mjs', import.meta.url).href)}); console.log(JSON.stringify(await callLocal('/local/status', { a: 1 })))`
  assert.equal((await execute(process.execPath, ['--input-type=module', '-e', script], { env })).stdout, '{"ok":true}\n')
  assert.deepEqual(control.requests, [['POST', '/local/status', `localhost:${control.port}`, 'secret']])
  assert.deepEqual(proxy.requests, [])
})

test('a port that the global fetch refuses works', async t => {
  const env = { XDG_STATE_HOME: await folder(t) }
  await mkdir(hyperStateDir(env), { recursive: true })
  for (const port of [6000, 6667, 10080]) {
    try { await listener(t, port, '127.0.0.1') } catch (error) {
      if (['EADDRINUSE', 'EACCES'].includes(error.code)) continue // taken on this machine
      throw error
    }
    await writeFile(serverFile(env), JSON.stringify({ control: { host: '127.0.0.1', port }, localToken: 'secret' }))
    assert.deepEqual(await callLocal('/local/status', undefined, { env }), { ok: true })
    return
  }
  t.skip('every blocked port is in use')
})
