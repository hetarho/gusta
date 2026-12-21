import { execFile } from 'node:child_process'
import { realpath, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getPackageInfo } from './package-info.mjs'

const name = '@haeram/gusta'
const registry = 'https://registry.npmjs.org'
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

export async function checkUpdate({
  signal, request = fetch, dir = root, current, env = process.env, timeout = 3000,
} = {}) {
  if (env.GUSTA_VSCODE || env.GUSTA_NO_UPDATE_CHECK || env.CI || signal?.aborted) return null
  try {
    current ??= (await getPackageInfo()).version
    const timer = AbortSignal.timeout(timeout)
    const options = { signal: signal ? AbortSignal.any([signal, timer]) : timer, redirect: 'error' }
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

export async function installUpdate(info, { dir = root, exec = promisify(execFile) } = {}) {
  const prefix = await globalPrefix(dir)
  const version = async () => JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')).version
  if (!prefix || !info.automatic || !newer(info.latest, info.current) || await version() !== info.current) {
    throw new Error('Check the current installation before updating.')
  }
  await exec('npm', installArgs(prefix, info.latest), { cwd: homedir(), timeout: 120000, windowsHide: true })
  if (await version() !== info.latest) throw new Error('Could not verify the installed version.')
  // The running module still belongs to the old release. Use the new install for its skills.
  if (dir === root) await exec(process.execPath, [path.join(dir, 'bin/gusta-maintain.mjs')], { cwd: homedir(), windowsHide: true })
  return { version: info.latest }
}
