import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath, readdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkUpdate, installUpdate, shadowingCLI } from '../src/cli-update.mjs'
import { installLock } from '../src/install-lock.mjs'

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

test('setup names an older global gusta that comes first on PATH and the command that removes it', { skip: process.platform === 'win32' }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'gusta path-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const install = async (prefix, version) => {
    const dir = path.join(root, prefix, 'lib/node_modules/@haeram/gusta')
    await mkdir(dir + '/bin', { recursive: true })
    await mkdir(path.join(root, prefix, 'bin'), { recursive: true })
    await writeFile(dir + '/package.json', JSON.stringify({ name: '@haeram/gusta', version }))
    await writeFile(dir + '/bin/gusta.mjs', '', { mode: 0o755 })
    await symlink(dir + '/bin/gusta.mjs', path.join(root, prefix, 'bin/gusta'))
    return dir
  }
  const old = await install('old prefix', '0.23.11'), current = await install('new', '0.24.3')
  const PATH = (...prefixes) => [path.join(root, 'empty'), ...prefixes.map(prefix => path.join(root, prefix, 'bin'))].join(path.delimiter)
  assert.deepEqual(await shadowingCLI({ dir: current, env: { PATH: PATH('old prefix', 'new') } }), { path: path.join(root, 'old prefix/bin/gusta'), version: '0.23.11',
    command: `npm uninstall --global --prefix '${path.join(root, 'old prefix')}' @haeram/gusta` })
  assert.equal(await shadowingCLI({ dir: current, env: { PATH: PATH('new', 'old prefix') } }), null)
  assert.equal(await shadowingCLI({ dir: old, env: { PATH: PATH('old prefix', 'new') } }), null)
  // Not a global npm layout (a checkout, a copied file): named, but with no command to remove it.
  await mkdir(path.join(root, 'tools/bin'), { recursive: true })
  await writeFile(path.join(root, 'tools/bin/gusta'), '', { mode: 0o755 })
  assert.deepEqual(await shadowingCLI({ dir: current, env: { PATH: PATH('tools', 'new') } }), { path: path.join(root, 'tools/bin/gusta'), version: null, command: null })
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
  const exec = async (...args) => { calls.push(args); await new Promise(resolve => setTimeout(resolve, 20)); await version('1.10.0') }
  const lock = run => installLock(run, { dir: path.join(prefix, 'install.lock'), pause: 2 })
  await assert.rejects(installUpdate({ ...info, latest: '2.0.0 --other' }, { dir, exec, lock }))
  await assert.rejects(installUpdate(info, { dir, exec: async () => {}, lock }), /verify/)
  // Two windows accept the same update. The second waits, finds it installed and leaves npm alone.
  // By default they meet in the machine's own folder.
  const prior = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(prefix, 'config')
  t.after(() => { if (prior === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prior })
  assert.deepEqual(await Promise.all([installUpdate(info, { dir, exec }), installUpdate(info, { dir, exec })]), [{ version: '1.10.0' }, { version: '1.10.0' }])
  assert.equal(calls.length, 1)
  assert.deepEqual(await readdir(path.join(prefix, 'config/gusta/install.lock')), [])
  // While npm in another window swaps the package, this one waits instead of reading a missing installation.
  await version(config.current)
  let started
  const retired = new Promise(resolve => { started = resolve })
  const swapping = lock(async () => {
    await rename(dir, dir + ' retired')
    started()
    await new Promise(resolve => setTimeout(resolve, 20))
    await rename(dir + ' retired', dir)
    await version('1.10.0')
  })
  await retired
  assert.deepEqual(await installUpdate(info, { dir, exec, lock }), { version: '1.10.0' })
  await swapping
  assert.equal(calls.length, 1)
  await version('1.9.0')
  await assert.rejects(installUpdate(info, { dir, exec, lock }), /Check the current installation/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'npm')
  assert.deepEqual(calls[0][1], ['install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit',
    '--no-fund', '--registry=https://registry.npmjs.org', '@haeram/gusta@1.10.0'])
  assert.equal(calls[0][2].shell, undefined)
})
