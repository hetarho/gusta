// An external wait: work that goes on outside any session (a long computation, a queue, a cause
// that clears by itself) and a command that tells, on the machine that recorded it, when it is
// over. The line lives in the owner's inbox — kind waiting, or parked with a cause that can be
// checked — and the loop host checks it without a model and gives the task back to the queue.
import { runCheckCommand } from './workspace-prepare.mjs'
import { hostName } from './vibe-coord.mjs'
import { UNTIL_CLAUSE } from './inbox-level.mjs'

export const WAIT_CHECK_MS = 60000
export const WAIT_POLL_MS = 60000
const oneLine = (text) => String(text ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim()

// The inbox text of a wait: what runs (and what it leaves), then the command and its machine.
export const waitText = (what, command, host = hostName()) => `${oneLine(what)} — until@${host}: \`${oneLine(command)}\``
export function waitOf(entry) {
  const match = entry?.text?.match(UNTIL_CLAUSE)
  return match ? { id: entry.id, line: entry.line, kind: entry.kind, refs: entry.refs, what: entry.text.slice(0, match.index), host: match[1], command: match[2] } : null
}
// The waits this machine can check.
export const hostWaits = (inbox, host = hostName()) => inbox.map(waitOf).filter((wait) => wait && wait.host === host)

// over: the command exited 0 here. A failing, hanging or missing command means still waiting.
export async function waitOver(wait, { cwd, timeoutMs = WAIT_CHECK_MS, signal, env = process.env } = {}, run = runCheckCommand) {
  try { await run(wait.command, { cwd, env: { ...env, GUSTA_WAIT_REFS: wait.refs.join(' ') }, timeout: timeoutMs, signal }); return { over: true } }
  catch (error) { return { over: false, ...(error.timedOut ? { timedOut: true } : {}), detail: String(error.stderr || error.stdout || error.message).trim().slice(-300) } }
}
