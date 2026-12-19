import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const filename = process.platform === 'win32' ? 'gusta.exe' : 'gusta'
export const nativeExecutable = fileURLToPath(new URL(`../bin/native/${process.platform}-${process.arch}/${filename}`, import.meta.url))

// Only read-only operations may fall back. Never retry a command that could have
// launched an agent or changed a checkout. Do not look on PATH for the engine.
async function scan(args, input = '', encoding = 'utf8') {
  if (process.env.GUSTA_NATIVE === '0' || !existsSync(nativeExecutable)) return null
  try {
    const run = execute(nativeExecutable, args, { encoding, maxBuffer: 4 * 1024 * 1024, windowsHide: true })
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
  if (files.length < 128) return null
  const flags = await scan(['--scan-archives', directory], files.join('\0'))
  return flags?.length === files.length && !/[^+?]/.test(flags) ? flags : null
}

// Only request local Markdown basenames. A partial response is never used:
// fall back to the caller's ordinary reads, including its error handling.
export async function nativeDocuments(directory, files, { headers = false } = {}) {
  if (files.length < 64 || files.some(name => !name.endsWith('.md') || /[\\/:\0]/.test(name))) return null
  return readBatch(directory, files, headers ? '--read-headers' : '--read-documents')
}

export async function nativeSkillFiles(directory, files) {
  if (files.length < 64 || files.some(name =>
    /[\\:\0]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..'))) return null
  return readBatch(directory, files, '--read-skill-files')
}

async function readBatch(directory, files, mode) {
  const bytes = await scan([mode, directory], files.join('\0'), 'buffer')
  if (!bytes) return null
  const results = new Map()
  let offset = 0
  for (const file of files) {
    if (offset + 4 > bytes.length) return null
    const length = bytes.readUInt32LE(offset)
    offset += 4
    if (offset + length > bytes.length) return null
    results.set(file, mode === '--read-skill-files'
      ? bytes.subarray(offset, offset + length)
      : bytes.toString('utf8', offset, offset + length))
    offset += length
  }
  return offset === bytes.length ? results : null
}
