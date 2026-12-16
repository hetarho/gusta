import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeExecutable } from '../src/native.mjs'
import { getPackageInfo } from '../src/package-info.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const { version } = await getPackageInfo()
const target = path.join(root, 'native', 'target')
execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'native/Cargo.toml', '--target-dir', target], {
  cwd: root, env: { ...process.env, GUSTA_BUILD_VERSION: version }, stdio: 'inherit',
})
const built = path.join(target, 'release', path.basename(nativeExecutable))
const staged = path.join(path.dirname(nativeExecutable), `.${process.pid}-${path.basename(nativeExecutable)}`)
await mkdir(path.dirname(nativeExecutable), { recursive: true })
try {
  await copyFile(built, staged)
  await chmod(staged, 0o755)
  if (execFileSync(staged, ['--version'], { encoding: 'utf8' }).trim() !== version) throw new Error('Wrong native CLI version')
  await rename(staged, nativeExecutable)
} finally {
  await rm(staged, { force: true })
}
console.log(path.relative(root, nativeExecutable))
