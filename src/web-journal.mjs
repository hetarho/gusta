// The server's event log: one id sequence over append-only JSONL files.
import nodeFs from 'node:fs'
import path from 'node:path'

export const JOURNAL = { maxEvents: 20000, files: 4 }

const FILE = /^events-(\d+)\.jsonl$/
// A new file is written under this name and renamed once it is whole. A reopen never reads it.
const DRAFT = 'next.tmp'
const fileName = first => `events-${String(first).padStart(15, '0')}.jsonl`

// The first piece `since` reads from the end of a file. Each further piece is four times as long.
const TAIL = 64 * 1024
// `append` writes these three keys first. The match is anchored, so text inside `data` never counts.
const HEAD = /^\{"id":(\d+),"at":"[^"\\]*","stream":"([^"\\]*)",/
const HEAD_BYTES = 256

// null when the line starts in another way, as with an escaped stream name: only a full parse can tell then.
function headOf(bytes, start, end) {
  const match = HEAD.exec(bytes.toString('utf8', start, Math.min(end, start + HEAD_BYTES)))
  return match && { id: Number(match[1]), stream: match[2] }
}

function parse(line) {
  try { return JSON.parse(line) } catch { return null }
}

// A copy of a parsed value that shares only its strings. The spread keeps every key a property of its own, `__proto__` too.
function copyOf(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(copyOf)
  const copy = { ...value }
  for (const key of Object.keys(copy)) if (copy[key] !== null && typeof copy[key] === 'object') copy[key] = copyOf(copy[key])
  return copy
}

// A subscriber can throw anything, even a value that fails when it is inspected.
function describe(thrown) {
  try { if (thrown instanceof Error) return String(thrown.stack) } catch { /* Not describable. */ }
  return 'it threw a value that is not an Error'
}

/** @returns {import('./web-contract.mjs').Journal} */
export function createJournal({ dir, clock = Date.now, limit = JOURNAL.maxEvents, fs = nodeFs }) {
  const perFile = Math.max(1, Math.ceil(limit / JOURNAL.files))
  const subscribers = new Set()
  const pending = []
  let delivering = false

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  // A file is named after its first id, and ids have no gaps. Names alone tell what each file holds.
  const files = fs.readdirSync(dir).map(name => FILE.exec(name)).filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b)
  const fileOf = first => path.join(dir, fileName(first))
  let next = files.at(-1) ?? 1
  let size = 0
  let torn = false // the newest file has bytes after `size`
  let undeletable = null
  let held = null // while a hold lasts: the first id of each file read so far → its events, as parsed from the file
  if (files.length) recover()

  // A crash can tear the end of the newest file. Cut it after the last whole event.
  function recover() {
    const file = fileOf(files.at(-1))
    const bytes = fs.readFileSync(file)
    let end = bytes.lastIndexOf(10) + 1
    while (end > 0) {
      const start = end > 1 ? bytes.lastIndexOf(10, end - 2) + 1 : 0
      const event = parse(bytes.toString('utf8', start, end))
      if (Number.isSafeInteger(event?.id)) {
        next = event.id + 1
        break
      }
      end = start
    }
    size = end
    torn = end < bytes.length
    try { cutTail() } catch { /* `since` stops at `size` and the next write tries again. */ }
  }

  function cutTail() {
    if (torn) fs.truncateSync(fileOf(files.at(-1)), size)
    torn = false
  }

  function rotate(line) {
    const draft = path.join(dir, DRAFT)
    try {
      fs.writeFileSync(draft, line, { mode: 0o600 })
      fs.renameSync(draft, fileOf(next))
    } catch (error) {
      try { fs.rmSync(draft, { force: true }) } catch { /* The next rotation replaces it. */ }
      throw error
    }
    files.push(next)
    held?.set(next, [])
    size = 0
  }

  function write(line) {
    cutTail()
    if (!files.length || next - files.at(-1) >= perFile) rotate(line + '\n')
    else {
      const file = fileOf(files.at(-1))
      torn = true
      try {
        // The newline commits the event: a reopen drops a last line without one, even when the line is whole.
        fs.appendFileSync(file, line)
        fs.appendFileSync(file, '\n')
      } catch (error) {
        try { cutTail() } catch { /* Report the write error. The next write cuts. */ }
        throw error
      }
      torn = false
    }
    size += Buffer.byteLength(line) + 1
  }

  // The event is already stored, so a failed deletion only warns. The file stays readable and the next append retries.
  function dropOldest() {
    while (next - files[0] > limit && files.length > 1) {
      try { fs.rmSync(fileOf(files[0]), { force: true }) }
      catch (error) {
        if (undeletable !== files[0]) process.emitWarning(`The server's journal cannot delete ${fileOf(files[0])}: ${error?.message}`)
        undeletable = files[0]
        return
      }
      held?.delete(files[0])
      files.shift()
    }
  }

  // Whole lines from the end of a file, at least all after `id`. Ids grow, so a first line at or before `id + 1` is far enough.
  function readTail(file, limit, id) {
    const fd = fs.openSync(file, 'r')
    try {
      const end = Math.min(limit, fs.fstatSync(fd).size)
      for (let length = TAIL; ; length *= 4) {
        const at = Math.max(0, end - length)
        const buffer = Buffer.allocUnsafe(end - at)
        let filled = 0
        for (let count; filled < buffer.length; filled += count) {
          count = fs.readSync(fd, buffer, filled, buffer.length - filled, at + filled)
          if (!count) break
        }
        const bytes = buffer.subarray(0, filled)
        if (!at) return bytes
        // The piece can start inside a line or a character. Only what follows a newline is whole.
        const start = bytes.indexOf(10) + 1
        if (start && headOf(bytes, start, filled)?.id <= id + 1) return bytes.subarray(start)
      }
    } finally { fs.closeSync(fd) }
  }

  function eventsOf(first) {
    if (held?.has(first)) return held.get(first)
    // Past `size` the newest file can hold a failed event.
    const bytes = fs.readFileSync(fileOf(first))
    const lines = bytes.toString('utf8', 0, first === files.at(-1) ? size : bytes.length).split('\n')
    const events = lines.map(line => line && parse(line)).filter(Boolean)
    held?.set(first, events)
    return events
  }

  // A subscriber may append. Finish the current event for everyone first so all see the same order.
  function deliver() {
    if (delivering) return
    delivering = true
    try {
      while (pending.length) {
        const { event, to } = pending.shift()
        for (const subscriber of to) {
          if (!subscribers.has(subscriber)) continue
          try { subscriber.fn(event) } catch (error) {
            process.emitWarning(`A subscriber of the server's journal failed: ${describe(error)}`)
          }
        }
      }
    } finally { delivering = false }
  }

  return {
    append(stream, kind, data = null, conversation = undefined) {
      const event = { id: next, at: new Date(clock()).toISOString(), stream, kind, data, ...(conversation ? { conversation } : {}) }
      const line = JSON.stringify(event)
      write(line)
      // Parsed again: a later reader gets what the file holds, not the object that the caller and the subscribers have.
      held?.get(files.at(-1))?.push(parse(line))
      next += 1
      dropOldest()
      pending.push({ event, to: [...subscribers] })
      deliver()
      return event.id
    },
    since(id, streams) {
      const events = []
      const wanted = event => event.id > id && (!streams || streams.includes(event.stream))
      for (const [index, first] of files.entries()) {
        if ((files[index + 1] ?? next) <= id + 1) continue
        if (held) {
          for (const event of eventsOf(first)) if (wanted(event)) events.push(copyOf(event))
          continue
        }
        // Past `size` the newest file can hold a failed event.
        const limit = index === files.length - 1 ? size : Infinity
        const bytes = first > id ? fs.readFileSync(fileOf(first)).subarray(0, limit) : readTail(fileOf(first), limit, id)
        // Ids grow: after the first later event only its stream can leave a line out.
        let before = first <= id
        for (let start = 0, end; start < bytes.length; start = end + 1) {
          end = bytes.indexOf(10, start)
          if (end < 0) end = bytes.length
          const head = streams || before ? headOf(bytes, start, end) : null
          if (head?.id > id) before = false
          if (head && !wanted(head)) continue
          const event = end > start && parse(bytes.toString('utf8', start, end))
          if (event && wanted(event)) events.push(event)
        }
      }
      return events
    },
    hold() {
      const own = held = new Map()
      return () => { if (held === own) held = null }
    },
    subscribe(fn) {
      const subscriber = { fn }
      subscribers.add(subscriber)
      return () => { subscribers.delete(subscriber) }
    },
  }
}
