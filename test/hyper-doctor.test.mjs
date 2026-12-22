import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspect } from '../src/hyper-doctor.mjs'

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const settings = { agents: 'claude,codex,agy', 'agents-route': '-', 'hyper-hosts': '-', 'hyper-preview-base': '-' }
const allowed = new Map([['git --version', ok()], ['claude --version', ok('1')], ['claude --help', ok()], ['claude auth status --json', ok('{"loggedIn":false}')], ['codex --version', ok('1')], ['codex debug models --bundled', ok('{"models":[]}')], ['codex login status', { code: 1, stdout: '', stderr: 'Not logged in' }], ['agy --version', ok('1')], ['agy models', ok()], ['agy login --status', { code: 1, stdout: '', stderr: '' }], ['systemctl --user show-environment', ok()], ['loginctl show-user 42 --property=Linger --value', ok('yes\n')]])
const deps = { settings, language: 'en', platform: 'linux', uid: 42, nodeVersion: '20.0.0', root: '/tmp', access: async () => {}, call: async (cmd, args) => { const key = [cmd, ...args].join(' '); assert.ok(allowed.has(key), `unexpected probe ${key}`); return allowed.get(key) } }

test('status probes do not start sessions and owner steps do not block', async () => {
  const rows = await inspect({ deps })
  assert.ok(rows.every(row => ['ready', 'missing', 'owner-only'].includes(row.status) && !row.next.includes('\n')))
  assert.equal(rows.some(row => row.status === 'missing'), false)
  for (const id of ['claude-auth', 'codex-auth', 'agy-auth', 'hyper-hosts', 'hyper-preview-base']) assert.equal(rows.find(row => row.id === id).status, 'owner-only')
})

test('missing prerequisites are reported', async () => {
  const rows = await inspect({ deps: { ...deps, nodeVersion: '18.0.0', access: async () => { throw new Error('unavailable') } } })
  for (const id of ['node', 'client', 'root']) assert.equal(rows.find(row => row.id === id).status, 'missing')
})

test('CLI JSON and exit status follow missing rows', async () => {
  const { doctorCLI } = await import('../src/hyper-doctor.mjs')
  const write = process.stdout.write, previous = process.exitCode
  let output = ''
  process.stdout.write = chunk => { output += chunk; return true }
  try {
    process.exitCode = 0
    await doctorCLI('doctor', ['--json'], deps)
    assert.equal(process.exitCode, 0)
    assert.ok(Array.isArray(JSON.parse(output)))
    output = ''
    await doctorCLI('doctor', ['--json'], { ...deps, nodeVersion: '18' })
    assert.equal(process.exitCode, 1)
    assert.equal(JSON.parse(output).find(row => row.id === 'node').status, 'missing')
  } finally { process.stdout.write = write; process.exitCode = previous }
})

test('catalog retains its default runner unless a probe runner is injected', async () => {
  let options
  const catalog = async (_scope, supplied) => { options = supplied; return { tools: [] } }
  await inspect({ deps: { ...deps, call: undefined, catalog, platform: 'darwin' } })
  assert.equal(Object.hasOwn(options, 'call'), false)
  await inspect({ deps: { ...deps, catalog } })
  assert.equal(options.call, deps.call)
})


test('server settings ignore project values and use global values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'doctor-settings-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(dir, 'config')
  try {
    await mkdir(path.join(dir, 'project', 'spec'), { recursive: true })
    await mkdir(path.join(dir, 'config', 'gusta'), { recursive: true })
    await writeFile(path.join(dir, 'project', 'spec', 'SETTINGS.md'), '- hyper-hosts: local.example.test\n- hyper-preview-base: local.example.test\n')
    const options = { ...deps, root: path.join(dir, 'project'), settings: undefined }
    let rows = await inspect({ deps: options })
    for (const id of ['hyper-hosts', 'hyper-preview-base']) assert.equal(rows.find(row => row.id === id).status, 'owner-only')
    await writeFile(path.join(dir, 'config', 'gusta', 'SETTINGS.md'), '- hyper-hosts: global.example.test\n- hyper-preview-base: global.example.test\n')
    rows = await inspect({ deps: options })
    for (const id of ['hyper-hosts', 'hyper-preview-base']) assert.equal(rows.find(row => row.id === id).status, 'ready')
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(dir, { recursive: true, force: true })
  }
})
