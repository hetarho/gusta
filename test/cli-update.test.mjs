import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkUpdate, installUpdate } from '../src/cli-update.mjs'

const config = { current: '1.9.9', env: {} }
const release = (version, available = true) => async (url, options) => {
  assert.ok(url.startsWith('https://registry.npmjs.org/'))
  assert.equal(options.redirect, 'error')
  if (options.method === 'HEAD') return { ok: available }
  return { ok: true, json: async () => ({ name: '@haeram/gusta', version }) }
}

test('check quietly ignores non-upgrades, forged versions, pending CDN uploads, offline and opt-outs', async () => {
  for (const latest of ['1.9.9', '1.8.10', '2.0.0-rc', '9.0.0 && ls', ['9.0.0']]) {
    assert.equal(await checkUpdate({ ...config, request: release(latest) }), null)
  }
  assert.equal(await checkUpdate({ ...config, request: release('2.0.0', false) }), null)
  assert.equal(await checkUpdate({ ...config, request: async () => { throw Error('offline') } }), null)
  let called = 0
  const request = () => called++
  for (const env of [{ CI: '1' }, { GUSTA_NO_UPDATE_CHECK: '1' }, { GUSTA_VSCODE: '1' }]) {
    assert.equal(await checkUpdate({ ...config, request, env }), null)
  }
  assert.equal(await checkUpdate({ ...config, request, signal: AbortSignal.abort() }), null)
  assert.equal(called, 0)
  const info = await checkUpdate({ ...config, request: release('1.10.0') })
  assert.equal(info.automatic, false)
  assert.match(info.command, /npm install -g @haeram\/gusta@1.10.0/)
  await assert.rejects(installUpdate(info))
})

test('only the matched global binary updates its exact version and installation prefix', { skip: process.platform === 'win32' }, async t => {
  // The installer resolves the real prefix (macOS tmpdir is a /var -> /private/var link).
  const prefix = await realpath(await mkdtemp(path.join(tmpdir(), 'test prefix-')))
  t.after(() => rm(prefix, { recursive: true, force: true }))
  const dir = path.join(prefix, 'lib/node_modules/@haeram/gusta')
  await mkdir(dir + '/bin', { recursive: true })
  await mkdir(prefix + '/bin')
  const version = v => writeFile(dir + '/package.json', JSON.stringify({ version: v }))
  await version(config.current)
  await writeFile(dir + '/bin/gusta.mjs', '')
  const check = () => checkUpdate({ ...config, dir, request: release('1.10.0') })
  assert.equal((await check()).automatic, false)
  await symlink(dir + '/bin/gusta.mjs', prefix + '/bin/gusta')
  const info = await check()
  assert.equal(info.automatic, true)
  const calls = []
  const exec = async (...args) => { calls.push(args); await version('1.10.0') }
  await assert.rejects(installUpdate({ ...info, latest: '2.0.0 --other' }, { dir, exec }))
  await assert.rejects(installUpdate(info, { dir, exec: async () => {} }), /verify/)
  assert.deepEqual(await installUpdate(info, { dir, exec }), { version: '1.10.0' })
  await assert.rejects(installUpdate(info, { dir, exec }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'npm')
  assert.deepEqual(calls[0][1], ['install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit',
    '--no-fund', '--registry=https://registry.npmjs.org', '@haeram/gusta@1.10.0'])
  assert.equal(calls[0][2].shell, undefined)
})
