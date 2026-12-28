import path from 'node:path'

// How long a Claude loop unit waits between two model requests: what its prompt-cache lifetime can follow.
// Request timing only, whatever SETTINGS observe and usage-measurement say; never a prompt, path or message.
const LONG_WAIT_MS = 300_000, RECENT = 10, QUIET_UNITS = 3
export const waitsFile = (runtime) => path.join(runtime, 'unit-waits.jsonl')

// Reads one stream line at a time. A request is sent at the last main-conversation user event (or the
// launch's system/init) before the first assistant event with a new message id; the assistant event's own
// time comes after thinking. One meter covers every launch of a unit. now: arrival time in ms.
export function requestWaits({ now = Date.now } = {}) {
  const seen = new Set()
  let ready = null, sent = null, longWaits = 0, longestWaitMs = 0
  return {
    push(line) {
      let event
      try { event = JSON.parse(line) } catch { return }
      if (!event || event.parent_tool_use_id) return
      if (event.type === 'user' || (event.type === 'system' && event.subtype === 'init')) {
        const at = Date.parse(event.timestamp)
        ready = Number.isFinite(at) ? at : now()
        return
      }
      const id = event.type === 'assistant' ? event.message?.id : null
      if (typeof id !== 'string' || seen.has(id)) return
      seen.add(id)
      if (sent !== null && ready !== null) {
        const wait = ready - sent
        if (wait > LONG_WAIT_MS) longWaits += 1
        longestWaitMs = Math.max(longestWaitMs, wait)
      }
      sent = ready
    },
    finish: () => ({ requests: seen.size, longWaits, longestWaitMs }),
  }
}

// The recorded units, oldest first. read: the JSON-lines reader of the caller.
export const readWaits = async (runtime, read) => (await read(waitsFile(runtime))).filter((entry) => entry.kind === 'waits')

// Whether the next unit opens at the 5-minute cache lifetime: the last units, in file order, all had no
// long wait. Fewer records than that say nothing.
export const quietUnits = (entries) => entries.length >= QUIET_UNITS && entries.slice(-QUIET_UNITS).every((entry) => entry.longWaits === 0)

export const waitsSummary = (entries) => ({
  units: entries.length,
  withLongWait: entries.filter((entry) => entry.longWaits > 0).length,
  recent: entries.slice(-RECENT).map(({ at, task, requests, longWaits, longestWaitMs, ttl }) => ({ at, task, requests, longWaits, longestWaitMs, ttl })),
})
