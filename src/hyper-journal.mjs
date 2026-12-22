// The hyper orchestrator's event log: one id sequence over append-only JSONL files.
import nodeFs from 'node:fs'
import path from 'node:path'

export const JOURNAL = { maxEvents: 20000, files: 4 }

const FILE = /^events-(\d+)\.jsonl$/
const fileName = first => `events-${String(first).padStart(15, '0')}.jsonl`

function parse(line) {
  try { return JSON.parse(line) } catch { return null }
}

/** @returns {import('./hyper-contract.mjs').Journal} */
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
  let torn = false // a failed write left bytes after `size`
  let undeletable = null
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
    if (end < bytes.length) fs.truncateSync(file, end)
    size = end
  }

  function write(line) {
    if (!files.length || next - files.at(-1) >= perFile) {
      // List the file once it holds an event. 'w' replaces what a failed attempt left under this name.
      fs.writeFileSync(fileOf(next), line, { mode: 0o600, flag: 'w' })
      files.push(next)
      size = 0
      torn = false
    } else {
      const file = fileOf(files.at(-1))
      if (torn) fs.truncateSync(file, size)
      torn = true
      try { fs.appendFileSync(file, line, { mode: 0o600 }) }
      catch (error) {
        // A full disk can leave half a line. Remove it now, or before the next write.
        try {
          fs.truncateSync(file, size)
          torn = false
        } catch { /* Report the write error. */ }
        throw error
      }
      torn = false
    }
    size += Buffer.byteLength(line)
  }

  // The event is already stored, so a failed deletion only warns. The file stays readable and the next append retries.
  function dropOldest() {
    while (next - files[0] > limit && files.length > 1) {
      try { fs.rmSync(fileOf(files[0]), { force: true }) }
      catch (error) {
        if (undeletable !== files[0]) process.emitWarning(`The hyper journal cannot delete ${fileOf(files[0])}: ${error.message}`)
        undeletable = files[0]
        return
      }
      files.shift()
    }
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
            process.emitWarning(error instanceof Error ? error : 'A hyper journal subscriber threw a value that is not an Error.')
          }
        }
      }
    } finally { delivering = false }
  }

  return {
    append(stream, kind, data = null) {
      const event = { id: next, at: new Date(clock()).toISOString(), stream, kind, data }
      write(JSON.stringify(event) + '\n')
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
        // Past `size` the newest file can hold an event whose write failed.
        const bytes = fs.readFileSync(fileOf(first))
        for (const line of bytes.toString('utf8', 0, index === files.length - 1 ? size : bytes.length).split('\n')) {
          const event = line && parse(line)
          if (event && event.id > id && (!streams || streams.includes(event.stream))) events.push(event)
        }
      }
      return events
    },
    subscribe(fn) {
      const subscriber = { fn }
      subscribers.add(subscriber)
      return () => { subscribers.delete(subscriber) }
    },
  }
}
