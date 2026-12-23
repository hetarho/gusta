import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeExecutable } from '../src/native.mjs'
import { getPackageInfo } from '../src/package-info.mjs'

// `--cross <rust target> <platform>-<arch>` builds the reader of another machine with the same system. It goes to that
// machine's folder under bin/native and is not run: this machine cannot execute it.
const [flag, triple, platform] = process.argv.slice(2)
const cross = flag === '--cross'
if (flag !== undefined && !(cross && /^[\w-]+$/.test(triple ?? '') && /^[a-z0-9]+-[a-z0-9]+$/.test(platform ?? ''))) {
  throw new Error('Usage: build-native.mjs [--cross <rust target> <platform>-<arch>]')
}
const root = fileURLToPath(new URL('../', import.meta.url))
const { version } = await getPackageInfo()
const target = path.join(root, 'native', 'target')
const output = cross ? path.join(root, 'bin', 'native', platform, path.basename(nativeExecutable)) : nativeExecutable
execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'native/Cargo.toml', '--target-dir', target, ...(cross ? ['--target', triple] : [])], {
  cwd: root, env: { ...process.env, GUSTA_BUILD_VERSION: version }, stdio: 'inherit',
})
const built = path.join(target, ...(cross ? [triple] : []), 'release', path.basename(output))
const staged = path.join(path.dirname(output), `.${process.pid}-${path.basename(output)}`)
await mkdir(path.dirname(output), { recursive: true })
try {
  await copyFile(built, staged)
  await chmod(staged, 0o755)
  // A cross build's version is read in its bytes.
  const reported = cross ? ((await readFile(staged)).includes(version) ? version : '') : execFileSync(staged, ['--version'], { encoding: 'utf8' }).trim()
  if (reported !== version) throw new Error('Wrong native CLI version')
  await rename(staged, output)
} finally {
  await rm(staged, { force: true })
}
console.log(path.relative(root, output))
