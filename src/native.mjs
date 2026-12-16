import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const filename = process.platform === 'win32' ? 'gusta.exe' : 'gusta'
export const nativeExecutable = fileURLToPath(new URL(`../bin/native/${process.platform}-${process.arch}/${filename}`, import.meta.url))

// Only read-only operations may fall back. Never retry a command that could have
// launched an agent or changed a checkout. Do not look on PATH for the engine.
async function scan(args, input = '') {
  if (process.env.GUSTA_NATIVE === '0') return null
  try {
    const run = execute(nativeExecutable, args, { maxBuffer: 4 * 1024 * 1024, windowsHide: true })
    run.child.stdin?.on('error', () => {})
    run.child.stdin?.end(input)
    return (await run).stdout
  } catch {
    return null
  }
}

export async function nativeListing() {
  const listing = await scan(['--scan-skills'])
  return listing?.endsWith('\n') ? listing : null
}

// Amortize process startup only on sizeable archives. A missing, failed or
// incompatible executable leaves all files to the ordinary JS checks.
export async function checkedArchives(directory, files) {
  if (files.length < 256) return null
  const flags = await scan(['--scan-archives', directory], files.join('\0'))
  return flags?.length === files.length && !/[^+?]/.test(flags) ? flags : null
}
