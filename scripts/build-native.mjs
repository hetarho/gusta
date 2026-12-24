import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeExecutable } from '../src/native.mjs'
import { getPackageInfo } from '../src/package-info.mjs'

// `--cross <rust target> <platform>-<arch>` builds the reader of another machine. It goes to that machine's folder
// under bin/native and is not run: this machine cannot execute it. Another system's reader links with cargo-zigbuild.
const [flag, triple, platform] = process.argv.slice(2)
const cross = flag === '--cross'
if (flag !== undefined && !(cross && /^[\w-]+$/.test(triple ?? '') && /^[a-z0-9]+-[a-z0-9]+$/.test(platform ?? ''))) {
  throw new Error('Usage: build-native.mjs [--cross <rust target> <platform>-<arch>]')
}
const root = fileURLToPath(new URL('../', import.meta.url))
const { version } = await getPackageInfo()
const target = path.join(root, 'native', 'target')
const output = cross ? path.join(root, 'bin', 'native', platform, path.basename(nativeExecutable)) : nativeExecutable
const foreign = cross && !platform.startsWith(`${process.platform}-`)
execFileSync('cargo', [foreign ? 'zigbuild' : 'build', '--release', '--locked', '--manifest-path', 'native/Cargo.toml', '--target-dir', target, ...(cross ? ['--target', triple] : [])], {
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
  if (cross && platform.startsWith('darwin-')) checkMachO(await readFile(staged), platform.slice('darwin-'.length))
  await rename(staged, output)
} finally {
  await rm(staged, { force: true })
}
console.log(path.relative(root, output))

// macOS on arm64 kills an executable without a code signature, so a reader built elsewhere must carry one.
function checkMachO(bytes, arch) {
  const cpu = { x64: 0x01000007, arm64: 0x0100000c }[arch]
  if (bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== cpu) throw new Error(`Not a macOS ${arch} executable`)
  if (arch !== 'arm64') return
  let offset = 32
  for (let left = bytes.readUInt32LE(16); left > 0; left -= 1) {
    if (bytes.readUInt32LE(offset) === 0x1d) return
    offset += bytes.readUInt32LE(offset + 4)
  }
  throw new Error('Unsigned macOS arm64 executable')
}
