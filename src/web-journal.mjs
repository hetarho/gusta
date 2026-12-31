// The server's event log: one id sequence over append-only JSONL files.
import nodeFs from 'node:fs'
import path from 'node:path'

export const JOURNAL = { maxEvents: 20000, files: 4 }

const FILE = /^events-(\d+)\.jsonl$/
// A new file is written under this name and renamed once it is whole. A reopen never reads it.
const DRAFT = 'next.tmp'
const fileName = first => `events-${String(first).padStart(15, '0')}.jsonl`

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
      for (const [index, first] of files.entries()) {
        if ((files[index + 1] ?? next) <= id + 1) continue
        for (const event of eventsOf(first)) {
          if (event.id > id && (!streams || streams.includes(event.stream))) events.push(held ? copyOf(event) : event)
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
