import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { inspectWorkspace } from './workspace.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { readSettings } from './settings.mjs'
import { readTimings, taskTimingRows, taskCheckSummary } from './check-cache.mjs'
import { readWaits, waitsSummary } from './request-waits.mjs'
import { SkillPackageError } from './errors.mjs'

// SETTINGS observe: sessions note what looks off while they work, and the CLI adds one line per headless
// session it ran (time, tokens). Local runtime only, bounded, never prompts, source or transcripts.
// gusta-self-improve and gusta-improve start from `vibe observe show` instead of re-reading logs.
export const OBSERVE_HINT = "observe is on: when something here is unexpectedly slow, costly or confusing (a check far slower than its peers, repeated dead ends, docs contradicting code, a file too large to read in parts), record one line with vibe observe add --text '<what and where>' (allowed even where other runtime writes are not) and continue; never investigate it."
const KEEP = 400, TRIM_BYTES = 256 * 1024, TEXT = 300, REF = 120
const fail = (message) => { throw new SkillPackageError(message) }
export const observeFile = (runtime) => path.join(runtime, 'observe.jsonl')
const oneLine = (value, size) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, size)

// Append one event; past TRIM_BYTES keep the newest KEEP lines (advisory like timings: a lost
// concurrent line costs one observation).
export async function recordObservation(file, event, injected = {}) {
  const deps = { appendFile, mkdir, readFile, rename, stat, writeFile, now: () => new Date(), ...injected }
  await deps.mkdir(path.dirname(file), { recursive: true })
  await deps.appendFile(file, `${JSON.stringify({ at: deps.now().toISOString(), ...event })}\n`, { mode: 0o600 })
  if ((await deps.stat(file)).size <= TRIM_BYTES) return
  const lines = (await deps.readFile(file, 'utf8')).split('\n').filter(Boolean).slice(-KEEP)
  const temporary = `${file}.${randomUUID()}.tmp`
  await deps.writeFile(temporary, `${lines.join('\n')}\n`, { mode: 0o600 })
  await deps.rename(temporary, file)
}

export async function readObservations(file) {
  const text = await readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return ''; throw error })
  return text.split('\n').filter(Boolean).flatMap((line) => { try { const event = JSON.parse(line); return event && typeof event === 'object' ? [event] : [] } catch { return [] } })
}

const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null
}

// What the readers need and nothing more: recent notes, the costliest session groups, sessions far
// above their group's median, each role's starting context (all runs and the latest ten, so growth
// shows) and task checks averaging over a minute. Pure.
export function observeSummary(events, timings = { entries: {} }) {
  const notes = events.filter((event) => event.kind === 'note')
  const runs = events.filter((event) => event.kind === 'run' && Number.isFinite(event.ms))
  const groups = new Map()
  for (const run of runs) {
    const key = `${run.role}${run.task ? ` ${run.task}` : ''}`
    groups.set(key, [...(groups.get(key) ?? []), run])
  }
  const byRole = new Map()
  for (const run of runs) byRole.set(run.role, [...(byRole.get(run.role) ?? []), run])
  const roleMedian = new Map([...byRole].map(([role, entries]) => [role, { ms: median(entries.map((entry) => entry.ms)), tokens: median(entries.map((entry) => entry.processedInput)) }]))
  const outliers = runs.filter((run) => {
    const base = roleMedian.get(run.role)
    return byRole.get(run.role).length >= 3 && ((base.ms && run.ms > 2 * base.ms) || (base.tokens && run.processedInput > 2 * base.tokens))
  })
  return {
    notes: { count: notes.length, recent: notes.slice(-20).map(({ at, text, ref, tag }) => ({ at, text, ...(ref ? { ref } : {}), ...(tag ? { tag } : {}) })) },
    runs: { count: runs.length,
      costliest: [...groups].map(([group, entries]) => ({ group, runs: entries.length, totalMs: entries.reduce((sum, entry) => sum + entry.ms, 0),
        medianMs: median(entries.map((entry) => entry.ms)), medianProcessedInput: median(entries.map((entry) => entry.processedInput)), failed: entries.filter((entry) => entry.ok === false).length }))
        .sort((a, b) => b.totalMs - a.totalMs).slice(0, 5),
      outliers: outliers.slice(-10).map(({ at, role, task, ms, processedInput, ok }) => ({ at, role, ...(task ? { task } : {}), ms, processedInput: processedInput ?? null, ok })),
      firstInput: [...byRole].map(([role, entries]) => {
        const sizes = entries.map((entry) => entry.firstInput).filter(Number.isFinite)
        return sizes.length ? { role, runs: sizes.length, median: median(sizes), recent: median(sizes.slice(-10)) } : null
      }).filter(Boolean) },
    slowChecks: taskCheckSummary(taskTimingRows(timings)).slow.slice(0, 5),
  }
}

async function observeContext(options) {
  const workspace = await inspectWorkspace(options)
  if (!workspace.git) fail('observe는 Git checkout에서만 씁니다(기록은 로컬 Git runtime에 남습니다).')
  const settings = (await readSettings({ root: workspace.git.root })).values
  return { on: settings.observe === true, runtime: runtimeRoot(workspace) }
}

export async function vibeObserve(options = {}, injected = {}) {
  if (!['add', 'show'].includes(options.step)) fail("vibe observe add --text '<무엇이 어디서>' [--ref <경로|ID>] | vibe observe show")
  const context = await observeContext(options), file = observeFile(context.runtime)
  if (options.step === 'add') {
    const text = oneLine(options.text, TEXT)
    if (!text) fail('--text가 필요합니다(무엇이 어디서 이상한지 한 줄).')
    if (!context.on) return { schemaVersion: 1, ok: true, recorded: false, reason: 'SETTINGS observe is false' }
    await recordObservation(file, { kind: 'note', text, ...(options.ref ? { ref: oneLine(options.ref, REF) } : {}), ...(options.tag ? { tag: oneLine(options.tag, 40) } : {}) }, injected)
    return { schemaVersion: 1, ok: true, recorded: true }
  }
  return { schemaVersion: 1, ok: true, observe: context.on, ...observeSummary(await readObservations(file), await readTimings(context.runtime)),
    unitWaits: waitsSummary(await readWaits(context.runtime, readObservations)) }
}
