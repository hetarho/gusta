// The Yammy run a Chat turn started: whether it still works, how to stop it and what it left.
// Everything comes from the CLI's own records on the project machine. No model is called.
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { readJSON } from './loop-control.mjs'
import { activeLimits, limitTarget, limitTimes } from './provider-limits.mjs'
import { identityEnvironment } from './git-identity.mjs'
import { agentGuard } from './secret-guard.mjs'
import { git, inspectWorkspace, withGitEnv } from './workspace.mjs'
import { runtimeRoot } from './work-runtime.mjs'

export const RUN_POLL_MS = 5000
const LIMIT = 40

// The run file has the held candidates, which no CLI result lists. `unfinished`: the current
// candidate has commits of its own that were never saved (close commits its pending edits).
async function record({ root, tag }) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  const run = await readJSON(path.join(runtimeRoot(workspace), 'yammy', `${tag}.json`))
  if (!run) return null
  const tip = run.saved ? null : (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/yammy/${tag}/${run.item}^{commit}`], [1]))?.trim()
  return { ...run, unfinished: Boolean(tip) && tip !== run.base }
}
const cli = {
  record,
  yammy: async options => (await import('./vibe-yammy.mjs')).vibeYammy(options),
  work: async options => (await import('./work-runner.mjs')).workRun(options),
  guard: agentGuard,
  identity: identityEnvironment,
}

// A CLI refusal about a work run means there is nothing of it to watch or stop on this machine.
const absent = error => { if (error instanceof SkillPackageError) return null; throw error }
const deferred = run => (run?.deferred ?? []).map(({ branch, reason }) => ({ item: Number(String(branch).split('/')[2]), reason }))
const held = run => [...deferred(run), ...(run?.closed && run.unfinished ? [{ item: run.item }] : [])]
// Every candidate before the current one was either saved or held.
const savedCount = run => run ? Math.max(0, run.item - 1 - deferred(run).length) + (run.saved ? 1 : 0) : 0

const statuses = async (work, root, works) =>
  (await Promise.all(works.map(name => work({ targetRoot: root, work: name, status: true }).catch(absent)))).filter(Boolean)
// The resets a waiting work run or the receipt of a stopped one names, while they are ahead.
function limitOf(results, now = Date.now()) {
  const entries = results.flatMap(({ limitWait, result }) => (limitWait ?? result?.limit)?.limits ?? [])
  return limitTimes(new Map(activeLimits({ entries }, now).map(entry => [limitTarget(entry), entry])).values(), now)
}

export async function runState({ root, tag, works = [] }, deps = {}) {
  const { record, yammy, work } = { ...cli, ...deps }
  const run = await record({ root, tag })
  const status = run ? await yammy({ targetRoot: root, step: 'status', tag }) : null
  const results = await statuses(work, root, works)
  const active = results.filter(({ running }) => running)
  const limit = limitOf(results)
  const open = Boolean(status) && !status.closed
  const step = [...(open ? ['#' + status.item] : []), ...(limit ? ['usage limit until ' + limit] : []),
    ...active.flatMap(result => result.dispatches ?? []).map(({ taskId, role }) => `${taskId} ${role}`)].join(' · ')
  return { working: open || active.length > 0, deadline: status?.deadline ?? null,
    saved: savedCount(run), held: held(run).length, step: step.slice(0, 200) }
}

// Stops the work runs first, then closes the run. Saved candidates stay.
export async function stopRun({ root, tag, works = [] }, deps = {}) {
  const { record, yammy, work, identity } = { ...cli, ...deps }
  for (const name of works) await work({ targetRoot: root, work: name, stop: true }).catch(absent)
  const run = await record({ root, tag })
  if (!run || run.closed) return
  // Closing commits the candidate's pending edits and the run record, and no command prepared this process (ARCH-25).
  // The author is for that step alone: the process can serve other projects and outlive the owner's later setting.
  await withGitEnv(await identity(root), () => yammy({ targetRoot: root, step: 'close', tag }))
}

// One display line: no control characters, absolute paths or held secrets.
function line(value, guard) {
  const text = stripVTControlCharacters(String(value ?? '')).replace(/[\s\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .replace(/(?<![\w.-])(?:~[\\/]|[A-Za-z]:[\\/]|\/(?=[\w.~-]+\/))[^\s"'`)\]]*/g, '…').trim().slice(0, 200)
  try { guard(text); return text } catch { return '' }
}

// Why a run could not be read or stopped, as one display line; '' when nothing can be said.
// A failed command names its arguments first, so the line after them tells the reason.
// `guarded`, here and in `runSummary`: further folders whose kits can hold a secret. A list, as another process can take it.
export async function failureReason(error, { root, project = root, guarded = [], env }, deps = {}) {
  const { guard } = { ...cli, ...deps }
  const code = typeof error?.code === 'string' ? error.code : ''
  const said = String(error?.message ?? '').split(/\r?\n/).find(text => text.trim() && !text.startsWith('Command failed:'))
  try { return line(said ?? code, await guard([project, root, ...guarded], env)) } catch { return line(code, () => {}) }
}

export async function runSummary({ root, project = root, guarded = [], tag, works = [], env }, deps = {}) {
  const { record, yammy, work, guard } = { ...cli, ...deps }
  const check = await guard([project, root, ...guarded], env)
  const run = await record({ root, tag })
  // The list reads the remote. An unreachable one must not hold Chat: the card says it could not list.
  const listed = await yammy({ targetRoot: root, step: 'list', tag }).catch(() => null)
  const limit = limitOf(await statuses(work, root, works).catch(() => []))
  return {
    choice: 'yammy:' + tag,
    saved: (listed?.candidates ?? []).slice(0, LIMIT).map(({ title, level, commit }) => ({ title: line(title, check), level, commit })),
    held: held(run).slice(0, LIMIT).map(({ item, reason }) => ({ item, ...(reason ? { reason: line(reason, check) } : {}) })),
    ...(listed ? {} : { unavailable: true }),
    ...(limit ? { limit } : {}),
  }
}
