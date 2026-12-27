import { execFile } from 'node:child_process'
import { access, constants, realpath, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { installLock } from './install-lock.mjs'
import { getPackageInfo } from './package-info.mjs'

const name = '@haeram/gusta'
export const registry = 'https://registry.npmjs.org'
const root = fileURLToPath(new URL('../', import.meta.url))
const stable = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/

export function newer(latest, current) {
  if (![latest, current].every(v => typeof v === 'string' && stable.test(v))) return false
  const a = latest.split('.').map(Number)
  const b = current.split('.').map(Number)
  const i = a.findIndex((n, i) => n !== b[i])
  return i >= 0 && a[i] > b[i]
}

// Match the executable being used, even if npm's default global prefix changed.
// Don't overwrite a checkout, npm link, VSIX copy, npx cache or local dependency.
export async function globalPrefix(dir = root) {
  if (process.platform === 'win32') return
  const base = await realpath(dir)
  const prefix = path.resolve(base, '../../../..')
  if (path.join(prefix, 'lib/node_modules', name) !== base || /[\x00-\x1f\x7f]/.test(prefix)) return
  if (await realpath(path.join(prefix, 'bin/gusta')).catch(() => '') === path.join(base, 'bin/gusta.mjs')) return prefix
}

// The first gusta on PATH when it is another copy than this one: a terminal and the editor's remote
// chat run that one. command: how to remove it when it is a global npm install.
export async function shadowingCLI({ env = process.env, dir = root } = {}) {
  if (process.platform === 'win32') return null
  const own = await realpath(path.join(dir, 'bin/gusta.mjs')).catch(() => null)
  for (const folder of String(env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)) {
    const file = path.join(folder, 'gusta')
    if (!await access(file, constants.X_OK).then(() => true, () => false)) continue
    const target = await realpath(file).catch(() => null)
    if (!target || target === own) return null
    const base = path.resolve(target, '../..')
    const version = await readFile(path.join(base, 'package.json'), 'utf8').then((text) => JSON.parse(text).version ?? null, () => null)
    const prefix = await globalPrefix(base).catch(() => undefined)
    return { path: file, version, command: prefix ? `npm uninstall --global --prefix ${quote(prefix)} ${name}` : null }
  }
  return null
}

export async function isGlobalCLI() {
  if (process.platform !== 'win32') return Boolean(await globalPrefix())
  const base = await realpath(root)
  const prefix = path.resolve(base, '../../..')
  if (path.join(prefix, 'node_modules', name) !== base) return false
  const shim = await readFile(path.join(prefix, 'gusta.cmd'), 'utf8').catch(() => '')
  return shim.replaceAll('\\', '/').includes('node_modules/@haeram/gusta/bin/gusta.mjs')
}

const installArgs = (prefix, version) => ['install', '--global', '--prefix', prefix,
  '--ignore-scripts', '--no-audit', '--no-fund', '--registry=' + registry, name + '@' + version]
const quote = s => /^[\w/@.=-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'"

// How this package asks a public source: bounded, and never following a redirect.
export function requestOptions(signal, timeout = 3000) {
  const timer = AbortSignal.timeout(timeout)
  return { signal: signal ? AbortSignal.any([signal, timer]) : timer, redirect: 'error' }
}

export async function checkUpdate({
  signal, request = fetch, dir = root, current, env = process.env, timeout = 3000,
} = {}) {
  if (env.GUSTA_VSCODE || env.GUSTA_NO_UPDATE_CHECK || env.CI || signal?.aborted) return null
  try {
    current ??= (await getPackageInfo()).version
    const options = requestOptions(signal, timeout)
    const response = await request(registry + '/@haeram%2fgusta/latest', options)
    if (!response.ok) return null
    const { name: pkg, version: latest } = await response.json()
    if (pkg !== name || !newer(latest, current)) return null
    // The latest dist-tag may precede availability of its tarball on the CDN.
    const tar = await request(`${registry}/${name}/-/gusta-${latest}.tgz`, { ...options, method: 'HEAD' })
    if (!tar.ok || options.signal.aborted) return null
    const prefix = await globalPrefix(dir)
    const command = prefix ? ['npm', ...installArgs(prefix, latest)].map(quote).join(' ')
      : dir.split(path.sep).includes('_npx') ? 'npx ' + name + '@' + latest : 'npm install -g ' + name + '@' + latest
    return { current, latest, automatic: !!prefix, command }
  } catch { return null }
}

export async function installUpdate(info, { dir = root, exec = promisify(execFile), lock = installLock } = {}) {
  const refuse = () => { throw new Error('Check the current installation before updating.') }
  if (!info.automatic || !newer(info.latest, info.current)) refuse()
  // Read the installation only inside the lock: npm in another window takes the package away
  // and puts the new one in its place.
  return lock(async () => {
    const prefix = await globalPrefix(dir)
    const version = async () => JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')).version
    const installed = prefix && await version()
    // Nothing to install when the other window brought the version offered here.
    if (installed !== info.latest) {
      if (installed !== info.current) refuse()
      await exec('npm', installArgs(prefix, info.latest), { cwd: homedir(), timeout: 120000, windowsHide: true })
      if (await version() !== info.latest) throw new Error('Could not verify the installed version.')
    }
    // The running module still belongs to the old release. Use the new install for its skills.
    if (dir === root) await exec(process.execPath, [path.join(dir, 'bin/gusta-maintain.mjs')], { cwd: homedir(), windowsHide: true })
    return { version: info.latest }
  })
}
