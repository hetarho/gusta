// What a loop host does about the shared gate beyond one finish call: it holds its closing gate
// until it lands or the run's deadline, keeps finished work on the remote while it waits, and gives
// a parked task back. Nothing here calls a model.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { git } from './workspace.mjs'
import { remoteEnv, REMOTE_TIMEOUT_MS } from './coord-branch.mjs'
import { setTaskSt } from './state-doc.mjs'
import { withSt } from './task-doc.mjs'
import { quoteLine, quoteFields, TASK_ID } from './spec-format.mjs'

const execute = promisify(execFile)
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

// A gate result that changes without this session: another session readies or ends, a gate someone
// else owns lands or is released, somebody observes open acceptance, the remote answers again.
export const WAITABLE = new Set(['sessions-working', 'unregistered-sessions', 'integration-owned', 'integration-preparing', 'integration-checking', 'planning-in-progress',
  'waiting-agent', 'coordination-unknown', 'coordination-conflict', 'participants-changed', 'land-base-moved', 'land-moved', 'session-head-moved', 'integration-phase-changed'])
// Results the next finish settles at once (a released gate, a lost race): no wait before the retry.
const IMMEDIATE = new Set(['land-moved', 'participants-changed', 'land-base-moved', 'coordination-conflict', 'integration-phase-changed', 'session-head-moved'])
export const INTEGRATION_POLL_MS = 30000
// Without any change the result is still read again: a session's signal goes stale by time alone.
export const INTEGRATION_RECHECK_MS = 300000

const remote = async (context, args) => (await execute('git', ['-C', context.root, ...args], { encoding: 'utf8', timeout: REMOTE_TIMEOUT_MS,
  env: remoteEnv(process.env, (await git(context.root, ['config', '--get', 'core.sshCommand'], [1]))?.trim()) })).stdout

// The tips of the two shared records (session rows, integration) as the remote — or, with no remote,
// this clone — has them now: one cheap read. null: the remote did not answer.
export async function integrationTips(context) {
  const refs = [context.branches.coord, `${context.branches.coord}-integration`].map((name) => `refs/heads/${name}`)
  if (context.remote && context.branches.coordPush) return remote(context, ['ls-remote', '--heads', context.remote, ...refs]).then((text) => text.trim(), () => null)
  return (await Promise.all(refs.map((ref) => git(context.root, ['rev-parse', '--verify', '--quiet', ref], [1, 128])))).map((sha) => sha?.trim() ?? '-').join(' ')
}

// Until a shared record moves, `until` passes or the run stops: changed | elapsed | stopped.
export async function waitIntegrationChange({ tips, sleep, now = Date.now, until, pollMs = INTEGRATION_POLL_MS, stopped = () => false }) {
  const before = await tips()
  while (now() < until && !stopped()) {
    await sleep(Math.min(pollMs, Math.max(1, until - now())))
    if (stopped()) break
    const current = await tips()
    if (current !== null && before !== null && current !== before) return 'changed'
  }
  return stopped() ? 'stopped' : 'elapsed'
}

// Holds a waiting gate result until it is settled or deadline() (the run's, which a configuration
// request may move): each retry is one more finish call. finish() → the gate result; onWait(result)
// is told once per distinct cause (the owner's notice).
export async function holdIntegration(first, { finish, tips, sleep, now = Date.now, deadline, stopped = () => false, onWait = async () => {}, pollMs, recheckMs = INTEGRATION_RECHECK_MS }) {
  let result = first, told = null, retries = 0
  const waits = () => result && !result.ok && WAITABLE.has(result.reason)
  while (waits() && !stopped() && now() < deadline()) {
    if (!IMMEDIATE.has(result.reason) || retries > 3) {
      const cause = `${result.reason}:${result.gate?.token ?? ''}`
      if (cause !== told) { told = cause; await onWait(result) }
      // A gate waiting on acceptance is read again at its deadline: its expiry policy applies then.
      const gateEnd = result.reason === 'waiting-agent' && result.gate?.deadline ? Date.parse(result.gate.deadline) + 1000 : Infinity
      const until = Math.min(deadline(), now() + recheckMs, gateEnd > now() ? gateEnd : Infinity)
      if (await waitIntegrationChange({ tips, sleep, now, until, pollMs, stopped }) === 'stopped') break
    }
    if (stopped() || now() >= deadline()) break
    retries++
    result = await finish()
  }
  return { result, retries, waited: Boolean(told) }
}

// push-each-unit: the session's own branch — never land, deploy or the planning branch — goes to the
// remote after a unit, so finished work exists off this machine whatever the gate does. It follows
// the code push setting (SETTINGS push true, or land-via pr), like the head a ready session publishes.
export async function publishSessionBranch(context, injected = {}) {
  const { branch, branches } = context
  if (!context.remote) return { pushed: false, reason: 'no-remote' }
  if (!branches.push && branches.via !== 'pr') return { pushed: false, reason: 'push-disabled' }
  if (!branch || [branches.land, branches.landTarget, branches.deploy, branches.plan, branches.coord].includes(branch)) return { pushed: false, reason: 'not-a-session-branch', branch: branch ?? null }
  const head = (await git(context.root, ['rev-parse', 'HEAD'])).trim()
  try { await (injected.remote ?? ((args) => remote(context, args)))(['push', '--quiet', context.remote, `${head}:refs/heads/${branch}`]) }
  catch (error) { return { pushed: false, reason: 'push-failed', branch, head, error: String(error.stderr || error.message).trim().slice(-400) } }
  return { pushed: true, branch, head }
}

// A parked task goes back to todo (task file and STATE row) when this session's tag holds it, so the
// work that lands does not carry a claim nobody is working on. blocked: a task whose wait is over is
// reopened the same way. Returns the files to commit, or null.
export async function releaseTaskFiles(root, id, tag, { blocked = false } = {}) {
  if (!TASK_ID.test(id ?? '')) return null
  const name = (await readdir(path.join(root, 'spec/tasks')).catch(() => [])).find((file) => file.startsWith(`${id}.`) && file.endsWith('.md'))
  if (!name) return null
  const file = path.join('spec/tasks', name), text = await readFile(path.join(root, file), 'utf8')
  const st = quoteFields(quoteLine(text) ?? '').get('st') ?? ''
  if (!(st.startsWith('doing@') && st.split('.')[1] === tag) && !(blocked && st.startsWith('blocked@'))) return null
  const stateFile = 'spec/STATE.md', state = await readFile(path.join(root, stateFile), 'utf8')
  const next = setTaskSt(state, id, 'todo')
  await writeFile(path.join(root, file), withSt(text, 'todo'))
  if (next !== null) await writeFile(path.join(root, stateFile), next)
  return next !== null ? [file, stateFile] : [file]
}
