// The files the owner attached in conversations (ARCH-60): where they are kept, their limits and their removal. A folder
// holds one folder per file, `<uuid>/`, with `file.json`, the file under its own name and what was unpacked from it. A
// project's folder is `<git common dir>/gusta/v1/files`, and the lobby has its own, so every function takes the folder.
// The caller knows which conversations work or wait and passes them as `busy`; `now` is the clock.
import { createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SkillPackageError } from './errors.mjs'
import { ownProcess, processWatch } from './process-identity.mjs'

const MB = 1024 * 1024, DAY = 24 * 60 * 60 * 1000
export const FILE_LIMITS = Object.freeze({ bytes: 50 * MB, count: 10, total: 1024 * MB, unpacked: 500 * MB, keepMs: 7 * DAY })

const RECORD = 'file.json', LOCK = '.store.lock', PART = '.part-'
const UNFINISHED = 60 * 60 * 1000, FORGOTTEN = 90 * DAY
const LOCK_WAIT = 30_000, UNWRITTEN = 10_000
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const RESERVED = ['.', '..', RECORD, 'unpacked']
// A file system takes 255 bytes for a name, fewer than 120 letters of some scripts need.
const NAME = { points: 120, bytes: 255 }

const refuse = (code, message) => Object.assign(new SkillPackageError(message), { code })
const notFound = () => refuse('FILE_NOT_FOUND', 'No attached file has this id.')
const absent = fallback => error => { if (error.code === 'ENOENT') return fallback; throw error }
const iso = now => new Date(now()).toISOString()

const fitting = (text, points, bytes) => {
  let kept = '', size = 0, count = 0
  for (const point of text) {
    size += Buffer.byteLength(point)
    if (++count > points || size > bytes) break
    kept += point
  }
  return kept
}

// The name under which a file is kept and named in its label. It holds nothing that ends a line or a part of the label.
function safeName(given) {
  const last = String(given ?? '').toWellFormed().split(/[/\\]/).at(-1)
  const name = last.replace(/[\p{Cc}\p{Zl}\p{Zp}[\]·]/gu, '').trim()
  if (!name) return 'file'
  if (RESERVED.includes(name.toLowerCase())) return /^\.+$/.test(name) ? 'file' : `file-${name}`
  if ([...name].length <= NAME.points && Buffer.byteLength(name) <= NAME.bytes) return name
  const extension = path.extname(name), points = [...extension].length, bytes = Buffer.byteLength(extension)
  // An extension that leaves no room for a stem is no extension.
  if (points >= NAME.points / 2 || bytes >= NAME.bytes / 2) return fitting(name, NAME.points, NAME.bytes).trim()
  return fitting(name.slice(0, -extension.length), NAME.points - points, NAME.bytes - bytes).trim() + extension
}

const fileOf = (folder, record) => ({ ...record, path: path.resolve(folder, record.id, record.name) })

// null for a folder without a record that can be read as one of its own.
async function readRecord(folder, id) {
  let record
  try { record = JSON.parse(await readFile(path.join(folder, id, RECORD), 'utf8')) }
  catch (error) { if (error instanceof SyntaxError || ['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error }
  return record?.id === id && typeof record.name === 'string' && safeName(record.name) === record.name ? record : null
}

async function writeRecord(dir, record) {
  const temporary = path.join(dir, `${RECORD}.${randomUUID()}`)
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    await rename(temporary, path.join(dir, RECORD))
  } finally { await rm(temporary, { force: true }) }
}

// Only a real folder counts here and below: a link with the name of an id is never followed.
const foldersIn = async folder => (await readdir(folder, { withFileTypes: true }).catch(absent([]))).filter(entry => entry.isDirectory())
const idsIn = async folder => (await foldersIn(folder)).map(entry => entry.name).filter(name => UUID.test(name))

async function records(folder) {
  const found = await Promise.all((await idsIn(folder)).map(id => readRecord(folder, id)))
  return found.filter(Boolean).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '') || a.id.localeCompare(b.id))
}

// Visits what lies under a folder, a symbolic link as itself. An unpacked archive can hold folders that its owner may not
// read or change, so each one is opened up first. `skip` names an entry of this folder alone.
async function walk(dir, visit, skip) {
  const own = await lstat(dir).catch(absent(null))
  if (!own?.isDirectory()) return
  if ((own.mode & 0o700) !== 0o700) await chmod(dir, 0o700)
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(absent([]))) {
    if (entry.name === skip) continue
    const file = path.join(dir, entry.name)
    const stat = await lstat(file).catch(absent(null))
    if (!stat) continue
    if (stat.isDirectory()) await walk(file, visit)
    visit(stat)
  }
}

async function sizeOf(dir) {
  let bytes = 0
  await walk(dir, stat => { if (!stat.isDirectory()) bytes += stat.size }, RECORD)
  return bytes
}

// Removes the contents and leaves the record. Answers the bytes freed, or null if the file is protected.
async function removeContent(folder, record, now, protection) {
  const dir = path.join(folder, record.id)
  const bytes = await sizeOf(dir)
  const names = await readdir(dir)
  if (protection && record.conversation !== null && !mayGo(record, await busyIds(protection.busy))) return null
  for (const name of names) if (name !== RECORD) await rm(path.join(dir, name), { recursive: true, force: true })
  await writeRecord(dir, { ...record, removedAt: iso(now) })
  return bytes
}

const ended = processWatch()
const reserved = async record => Boolean(record.reservedBy) && !await ended(record.reservedBy)

// Whether the holder of a lock is gone. One that never wrote who it is was stopped in between.
async function abandoned(lock) {
  const text = await readFile(lock, 'utf8').catch(absent(null))
  if (text === null) return false
  let owner
  try { owner = JSON.parse(text) } catch {}
  if (owner?.pid) return ended(owner)
  const stat = await lstat(lock).catch(absent(null))
  return Boolean(stat) && Date.now() - stat.mtimeMs > UNWRITTEN
}

// Only the store itself is private: the runtime folder above it is also read by the server (ARCH-18).
async function makeStore(folder) {
  await mkdir(path.dirname(folder), { recursive: true })
  await mkdir(folder, { recursive: true, mode: 0o700 })
}

// Held only while records and the total change, never during a transfer.
async function locked(folder, run) {
  await makeStore(folder)
  const lock = path.join(folder, LOCK), mine = JSON.stringify({ ...ownProcess, id: randomUUID() })
  const until = Date.now() + LOCK_WAIT
  for (;;) {
    try { await writeFile(lock, mine, { flag: 'wx', mode: 0o600 }); break }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    // Two that find the same abandoned lock must not both remove it: the second would take the first one's new lock.
    const turn = `${lock}.takeover`
    if (await abandoned(lock)) {
      try {
        await writeFile(turn, mine, { flag: 'wx', mode: 0o600 })
        try { if (await abandoned(lock)) await rm(lock, { force: true }) }
        finally { await rm(turn, { force: true }) }
        continue
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (await abandoned(turn)) await rm(turn, { force: true })
      }
    }
    if (Date.now() > until) throw new SkillPackageError('The store of attached files is busy. Try again.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  try { return await run() }
  finally { await rm(lock, { force: true }) }
}

// First check that enough space can be freed, then confirm protection before each removal in oldest-use order.
// A conversation may become busy mid-pass. When too little space remains, completed removals still count.
async function makeRoom(folder, bytes, { busy, now }) {
  const live = await Promise.all((await records(folder)).filter(record => !record.removedAt)
    .map(async record => ({ record, size: await sizeOf(path.join(folder, record.id)) })))
  let over = live.reduce((sum, { size }) => sum + size, bytes) - FILE_LIMITS.total
  if (over <= 0) return
  const noRoom = () => refuse('FILE_NO_ROOM', 'There is no room for this file: the files that are kept are still in use.')
  const active = live.some(({ record }) => record.conversation !== null) ? await busyIds(busy) : undefined
  const protection = await Promise.all(live.map(({ record }) => reserved(record)))
  const candidates = live.filter(({ record }, index) => !protection[index] && mayGo(record, active))
  const available = candidates.reduce((sum, { size }) => sum + size, 0)
  if (available < over) throw noRoom()
  candidates.sort((a, b) => a.record.usedAt.localeCompare(b.record.usedAt) || a.record.at.localeCompare(b.record.at) || a.record.id.localeCompare(b.record.id))
  for (const { record } of candidates) {
    const freed = await removeContent(folder, record, now, { busy })
    over -= freed ?? 0
    if (over <= 0) return
  }
  throw noRoom()
}

// Missing or unavailable conversation state protects sent files.
async function busyIds(source) {
  try {
    const ids = typeof source === 'function' ? await source() : source
    return Array.isArray(ids) ? ids : undefined
  } catch { return undefined }
}

const mayGo = (record, busy) => record.conversation === null || Boolean(busy) && !busy.includes(record.conversation)

// Keeps the bytes of a stream as a new file. It is written under a temporary name, so a half-written file is never one.
export async function saveFile({ folder, name, stream, busy, reservedBy, now = Date.now }) {
  const id = randomUUID(), safe = safeName(name), part = path.join(folder, `${PART}${id}`)
  let bytes = 0
  const counted = new Transform({
    transform(chunk, encoding, done) {
      bytes += chunk.length
      done(bytes > FILE_LIMITS.bytes ? refuse('FILE_TOO_LARGE', `A file can be at most ${FILE_LIMITS.bytes / MB} MB.`) : null, chunk)
    },
  })
  try {
    await makeStore(folder)
    await mkdir(part, { mode: 0o700 })
    await pipeline(stream, counted, createWriteStream(path.join(part, safe), { flags: 'wx', mode: 0o600 }))
    return await locked(folder, async () => {
      await makeRoom(folder, bytes, { busy, now })
      const at = iso(now)
      const record = { id, name: safe, bytes, conversation: null, at, usedAt: at, removedAt: null, ...(reservedBy && { reservedBy }) }
      await writeRecord(part, record)
      await rename(part, path.join(folder, id))
      return fileOf(folder, record)
    })
  } finally { await rm(part, { recursive: true, force: true }) }
}

// Every file that has a record, the removed ones included, oldest first.
export async function listFiles({ folder }) {
  return (await records(folder)).map(record => fileOf(folder, record))
}

// Binds the files of a sent message to its conversation and counts the days of all its files anew.
export async function useFiles({ folder, ids = [], conversation, reservation, now = Date.now }) {
  const unavailable = () => refuse('FILE_NOT_FOUND', 'A copied attachment is no longer available.')
  // Most conversations of a project have no file, and a project without one gets no folder for them.
  if (!(await idsIn(folder)).length) {
    if (reservation) throw unavailable()
    return { bound: 0, renewed: 0 }
  }
  return locked(folder, async () => {
    const at = iso(now)
    const live = (await records(folder)).filter(record => !record.removedAt)
    const drafts = live.filter(record => record.conversation === null && ids.includes(record.id) && record.reservedBy?.id === reservation)
    if (reservation) {
      const files = await Promise.all(drafts.map(record => lstat(fileOf(folder, record).path).catch(absent(null))))
      if (drafts.length !== ids.length || files.some(info => !info?.isFile())) throw unavailable()
    }
    const renewed = [...drafts, ...live.filter(record => record.conversation === conversation)]
    const changed = []
    try {
      for (const record of renewed) {
        await writeRecord(path.join(folder, record.id), { ...record, conversation, usedAt: at, reservedBy: undefined })
        changed.push(record)
      }
    } catch (error) {
      if (reservation) for (const record of changed) await writeRecord(path.join(folder, record.id), record)
      throw error
    }
    return { bound: drafts.length, renewed: renewed.length }
  })
}

export async function removeFile({ folder, id, reservation, now = Date.now }) {
  if (!UUID.test(id) || !await readRecord(folder, id)) throw notFound()
  return locked(folder, async () => {
    const record = await readRecord(folder, id)
    if (!record) throw notFound()
    if (record.removedAt) return { removed: 0, freedBytes: 0 }
    if (record.reservedBy?.id !== reservation && await reserved(record)) {
      throw refuse('FILE_RESERVED', 'The file is being handed over.')
    }
    return { removed: 1, freedBytes: await removeContent(folder, record, now) }
  })
}

// When something in a half-written folder was last written: a long transfer changes its file and not its folder.
async function written(dir) {
  let last = (await lstat(dir)).mtimeMs
  await walk(dir, stat => { last = Math.max(last, stat.mtimeMs) })
  return last
}

// Removes the files whose days are over, records long after their removal and half-written folders.
export async function sweepFiles({ folder, busy, now = Date.now }) {
  const names = (await foldersIn(folder)).map(entry => entry.name)
  if (!names.length) return { removed: 0, freedBytes: 0 }
  return locked(folder, async () => {
    let removed = 0, freedBytes = 0
    const expired = []
    for (const name of names) {
      const dir = path.join(folder, name)
      // One that another sweep or the end of its transfer took away meanwhile is no error.
      if (name.startsWith(PART)) {
        const last = await written(dir).catch(absent(null))
        if (last !== null && now() - last > UNFINISHED) await rm(dir, { recursive: true, force: true })
        continue
      }
      const record = UUID.test(name) ? await readRecord(folder, name) : null
      if (!record) continue
      if (record.removedAt) {
        if (now() - Date.parse(record.removedAt) >= FORGOTTEN) {
          // What was left there may be closed to its owner.
          await walk(dir, () => {})
          await rm(dir, { recursive: true, force: true })
        }
      } else if (now() - Date.parse(record.usedAt) >= FILE_LIMITS.keepMs) {
        expired.push(record)
      }
    }
    const active = expired.some(record => record.conversation !== null) ? await busyIds(busy) : undefined
    for (const record of expired) {
      if (!mayGo(record, active) || await reserved(record)) continue
      const bytes = await removeContent(folder, record, now, { busy })
      if (bytes === null) continue
      freedBytes += bytes
      removed++
    }
    return { removed, freedBytes }
  })
}

// Gives another place a file of its own, as new, from one that was uploaded elsewhere. Only the uploaded file goes along.
export async function copyFile({ from, id, folder, busy, now = Date.now }) {
  const record = UUID.test(id) ? await readRecord(from, id) : null
  if (!record || record.removedAt) throw notFound()
  const file = fileOf(from, record).path
  if (!(await lstat(file).catch(absent(null)))?.isFile()) throw notFound()
  const handle = await open(file)
  try { return await saveFile({ folder, name: record.name, stream: handle.createReadStream({ autoClose: false }), busy, now }) }
  finally { await handle.close() }
}

export const labelOf = ({ name, path: file }) => `[File ${name} · ${file}]`

const LABEL = /^\[File ([^·]+) · (.+)\]$/

// The file a line names when it is a whole label of a store, of `folder` when that is given.
function fileIn(line, folder) {
  const [, name, file] = LABEL.exec(line) ?? []
  if (!file || !path.isAbsolute(file) || path.resolve(file) !== file) return null
  const id = path.basename(path.dirname(file))
  if (!UUID.test(id) || path.basename(file) !== name || safeName(name) !== name) return null
  return folder === undefined || path.dirname(path.dirname(file)) === path.resolve(folder) ? { id, name, path: file } : null
}

// The files named by the label lines at the end of a text.
export function filesIn(text, { folder } = {}) {
  const lines = String(text ?? '').trimEnd().split(/\r?\n/), found = []
  for (let i = lines.length - 1; i >= 0; i--) {
    const file = fileIn(lines[i], folder)
    if (!file) break
    found.unshift(file)
  }
  return found.filter((file, i) => found.findIndex(other => other.id === file.id) === i)
}
