// What a loop host does about its last merge and the closing beyond one finish call: it tries again
// while the remote does not answer, tells a failed check a repair can fix from one it cannot, and
// gives a parked task back. Nothing here calls a model.
import { readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { setTaskSt } from './state-doc.mjs'
import { withSt } from './task-doc.mjs'
import { quoteLine, quoteFields, TASK_ID } from './spec-format.mjs'

// A failed gate is also returned as "waiting" until repaired. Only real command
// failures on the owner's frozen candidate can become work for a repair unit.
export function failedGateChecks(result, tag) {
  const gate = result?.gate
  if (result?.reason !== 'integration-failed' || gate?.phase !== 'failed' || gate.owner !== tag ||
      !gate.token || !/^[0-9a-f]{40,64}$/.test(gate.candidate)) return []
  const failed = (gate.checks ?? []).filter((entry) => !entry.ok)
  if (failed.some((entry) => entry.cancelled || entry.timedOut || entry.environment || entry.stale || entry.error || entry.status === 'not-run')) return []
  return failed.flatMap((entry) => entry.checks ?? [entry])
    .filter((entry) => !entry.ok && entry.command && entry.failure !== 'timeout' && !entry.cancelled && !entry.timedOut && !entry.stale && !['not-run', 'skipped'].includes(entry.status))
}

// The remote (or the shared record on it) did not answer. That is all a finished loop waits for: nothing
// another session does is one of these.
const UNREACHABLE = new Set(['coordination-unknown', 'unavailable', 'not-created', 'push-failed', 'error'])
// cause push-disabled: the settings keep the record from this device, and no retry changes that.
export const unreachable = (result) => Boolean(result && !result.ok && UNREACHABLE.has(result.reason) && result.cause !== 'push-disabled')
// A lost race, or a gate that was just released: the next finish settles it, with no wait before it.
const RACES = new Set(['land-moved', 'coordination-conflict', 'integration-phase-changed', 'session-head-moved', 'head-not-merged', 'outpaced', 'planning-in-progress'])
const RACE_RETRIES = 5
export const UNREACHABLE_RETRY_MS = 30000
export const UNREACHABLE_LIMIT_MS = 600000

// Calls finish again while its result is one of the two above: a lost race at once and a few times, a
// remote that does not answer every retryMs, for at most ten minutes in all and never past deadline().
// onWait(result) is told once, before the first wait.
export async function holdIntegration(first, { finish, sleep, now = Date.now, deadline, stopped = () => false, onWait = async () => {}, retryMs = UNREACHABLE_RETRY_MS, limitMs = UNREACHABLE_LIMIT_MS }) {
  let result = first, retries = 0, races = 0, until = null
  for (;;) {
    if (stopped() || now() >= deadline()) break
    if (unreachable(result)) {
      if (until === null) { until = now() + limitMs; await onWait(result) }
      const left = Math.min(until, deadline()) - now()
      if (left <= 0) break
      await sleep(Math.min(retryMs, left))
      if (stopped() || now() >= deadline()) break
    } else if (!result || result.ok || !RACES.has(result.reason) || ++races > RACE_RETRIES) break
    retries++
    result = await finish()
  }
  return { result, retries, waited: until !== null }
}

// A parked task goes back to todo (task file and STATE row) when this session's tag holds it, so the
// work that lands does not carry a claim nobody is working on. blocked: a task whose wait is over is
// reopened the same way. st: what it goes back to. Returns the files to commit, or null.
export async function releaseTaskFiles(root, id, tag, { blocked = false, st: to = 'todo' } = {}) {
  if (!TASK_ID.test(id ?? '')) return null
  const name = (await readdir(path.join(root, 'spec/tasks')).catch(() => [])).find((file) => file.startsWith(`${id}.`) && file.endsWith('.md'))
  if (!name) return null
  const file = path.join('spec/tasks', name), text = await readFile(path.join(root, file), 'utf8')
  const st = quoteFields(quoteLine(text) ?? '').get('st') ?? ''
  if (!(st.startsWith('doing@') && st.split('.')[1] === tag) && !(blocked && (st.startsWith('blocked@') || (st === 'todo' && to !== st)))) return null
  const stateFile = 'spec/STATE.md', state = await readFile(path.join(root, stateFile), 'utf8')
  const next = setTaskSt(state, id, to)
  await writeFile(path.join(root, file), withSt(text, to))
  if (next !== null) await writeFile(path.join(root, stateFile), next)
  return next !== null ? [file, stateFile] : [file]
}
