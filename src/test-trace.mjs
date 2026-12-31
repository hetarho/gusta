import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, stat, writeFile } from 'node:fs/promises'
import Module from 'node:module'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { git } from './workspace.mjs'

const hook = new URL('./test-trace-hook.mjs', import.meta.url).href
const limit = 5000
const cacheVersion = 7
const hash = value => createHash('sha256').update(value).digest('hex')

async function testFiles(root, specs) {
  const listed = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...specs])
  const files = []
  for (const file of new Set(listed.split('\0').filter(Boolean))) {
    try {
      if ((await stat(path.join(root, file))).isFile()) files.push(file)
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return files.sort()
}

async function load(file) {
  try {
    const cache = JSON.parse(await readFile(file, 'utf8'))
    if (cache.version === cacheVersion && cache.entries && typeof cache.entries === 'object') return cache.entries
  } catch {}
  return {}
}

// Serialize only the read/merge/rename. A crashed writer can cost a cache
// update, but cannot hold a check or leave half a pass visible.
async function merge(file, updates) {
  const lock = file + '.lock'
  for (let attempt = 0; ; attempt++) {
    try { await mkdir(lock); break } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (attempt >= 50) return
      await delay(10)
    }
  }
  const temp = file + '.' + randomUUID()
  try {
    const entries = await load(file)
    for (const [key, pass] of updates) {
      delete entries[key]
      if (pass) entries[key] = pass
    }
    await writeFile(temp, JSON.stringify({ version: cacheVersion, entries: Object.fromEntries(Object.entries(entries).slice(-limit)) }))
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
    await rm(lock, { recursive: true, force: true })
  }
}

// Memoize within a single snapshot, never across command execution.
function snapshot(root) {
  const seen = new Map()
  async function inspect(relative, kind) {
    const filename = path.resolve(root, relative)
    if (path.relative(root, filename) !== relative || relative === '..' || relative.startsWith('..' + path.sep)
      || !['content', 'listing', 'existence', 'link'].includes(kind)) throw new Error('Invalid trace input')
    try {
      const info = await (kind === 'link' ? lstat : stat)(filename, { bigint: true })
      let value
      if (kind === 'listing' && info.isDirectory()) value = hash(JSON.stringify((await readdir(filename)).sort()))
      else if (info.isSymbolicLink()) value = 'link:' + hash(await readlink(filename, { encoding: 'buffer' }))
      else if ((kind === 'content' || kind === 'link') && info.isFile()) value = info.mode + ':' + hash(await readFile(filename))
      else value = String(info.mode)
      return { stamp: String(info.ctimeNs), value }
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return { stamp: null, value: error.code }
      throw error
    }
  }
  return (relative, kind) => {
    const key = kind + ':' + relative
    if (!seen.has(key)) seen.set(key, inspect(relative, kind))
    return seen.get(key)
  }
}

async function valid(inspect, file, pass) {
  try {
    if (!pass?.reads?.some(read => read.path === path.normalize(file) && read.kind === 'content')) return false
    for (const read of pass.reads) if ((await inspect(read.path, read.kind)).value !== read.value) return false
    return true
  } catch { return false }
}

async function collect(root, directory, records, file, inspect) {
  try {
    const parts = await Promise.all(records.map(async name => JSON.parse(await readFile(path.join(directory, name), 'utf8'))))
    const main = parts.filter(part => part.primary === true)
    if (main.length !== 1) return null
    if (main[0].interrupted === true) return { interrupted: true, incomplete: true }
    if (!Number.isInteger(main[0].code)) return null
    const failed = main[0].code !== 0
    if (parts.some(part => part.complete !== true || !Number.isInteger(part.code)
      || !Array.isArray(part.reads) || !Number.isInteger(part.launched))
      || parts.reduce((sum, part) => sum + part.launched, 1) !== parts.length) return { failed, incomplete: true }
    if (failed) return { failed }
    const reads = new Map()
    for (const part of parts) for (const { filename, kind, stamp } of part.reads) {
      const relative = path.relative(root, filename)
      const current = await inspect(relative, kind)
      if (current.stamp !== stamp) return null
      reads.set(kind + ':' + relative, { path: relative, kind, value: current.value })
    }
    if (!reads.has('content:' + path.normalize(file))) return null
    return { reads: [...reads.values()] }
  } catch { return null }
}

function quote(file) {
  if (process.platform === 'win32') {
    if (/[%!"]/.test(file)) throw new Error('Unsupported test filename for cmd.exe')
    return '"./' + file + '"'
  }
  return "'./" + file.replaceAll("'", "'\\''") + "'"
}

export async function prepareTestTrace({ root, runtime, check, identity, noCache, commit }) {
  const files = await testFiles(root, check.files)
  const cache = path.join(runtime, 'test-files.json')
  const supported = typeof Module.registerHooks === 'function'
  const entries = supported && !noCache ? await load(cache) : {}
  const before = snapshot(root), proofs = new Map(), pending = []
  for (const file of files) {
    const pass = entries[identity.key + ':' + file]
    if (await valid(before, file, pass)) proofs.set(file, pass)
    else pending.push(file)
  }
  const counts = { total: files.length, reused: proofs.size, ran: pending.length, untraceable: 0 }
  const commits = [...new Set([...proofs.values()].map(pass => pass.commit))]
  return {
    counts, commits, hit: pending.length ? null : { commit: commits.length === 1 ? commits[0] : undefined },
    async current() {
      if (JSON.stringify(files) !== JSON.stringify(await testFiles(root, check.files))) return false
      const after = snapshot(root)
      for (const [file, pass] of proofs) if (!await valid(after, file, pass)) return false
      return true
    },
    async run(env, execute, retry) {
      const selected = retry ? pending.filter(file => !proofs.has(file)) : pending
      if (!selected.length) selected.push(...pending)
      const command = check.command.replace('{files}', () => selected.map(quote).join(' '))
      if (!supported) {
        counts.untraceable = selected.length
        return execute(command, env)
      }
      const directory = await mkdtemp(path.join(runtime, 'trace-'))
      try {
        await writeFile(path.join(directory, 'manifest'), JSON.stringify({ root, files: selected.map(file => path.resolve(root, file)) }))
        // Keep recorder state separate from GUSTA_* run scope stripped by test preloads.
        const result = await execute(command, { ...env, NODE_GUSTA_TRACE_DIR: directory, NODE_GUSTA_TRACE_FILE: undefined,
          NODE_OPTIONS: [env.NODE_OPTIONS, '--import=' + hook].filter(Boolean).join(' ') })
        const records = selected.map(() => []), inspect = snapshot(root), updates = new Map()
        for (const name of await readdir(directory)) records[Number(name.split('.')[0])]?.push(name)
        counts.untraceable = 0
        const collected = []
        for (const [index, file] of selected.entries()) {
          collected.push(await collect(root, directory, records[index], file, inspect))
        }
        // A failed wrapper with all tests green must run again. A failed or
        // interrupted test already forces a retry, so keep its passing siblings.
        const keep = result.stable && (result.ok || collected.some(record => record?.failed || record?.interrupted))
        for (const [index, file] of selected.entries()) {
          const record = collected[index]
          if (!record || record.incomplete) counts.untraceable++
          proofs.delete(file)
          const pass = record?.reads && keep ? { commit, reads: record.reads } : null
          if (pass) proofs.set(file, pass)
          updates.set(result.pass.key + ':' + file, pass)
        }
        await merge(cache, updates)
        return result
      } finally { await rm(directory, { recursive: true, force: true }) }
    },
  }
}
