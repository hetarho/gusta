// One engineering trial: a first change, then the follow-up in a fresh session on that trial's own
// result (maintainer study, not part of the published kit). Nothing here starts a model. The sessions,
// clock, directories and host probe arrive in deps.
//
// deps: { plan, source, runStage, clock?, makeDirectory?, buildIndex?, probe?, host?, collect?, signal? }
// deps.runStage({ stage, method, roles, directory, inputs, remainingMs, remainingCalls, signal, ask })
// works in `directory`, or returns the recorded `before` and `after` file sets of a session run
// elsewhere. It resolves to { sessions, events?, launches?, elapsedMs?, source?, status?, reason? }.
// Event times count from that call. ask(question) releases at most the case's frozen owner fact.
// A thrown error may carry status, launches (0 for a refusal before launch) and sessions.
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { matchFacts } from './coordinate.mjs'
import { exportsOf, indexOf, projectInputs } from './inputs.mjs'
import { SCHEMA_VERSION, digest, filesDigest, isObject, sha256 } from './plan.mjs'
import { probe as hostChecks } from './probes.mjs'
import { STATUSES, trialOf, validateRecord } from './records.mjs'

const KIT = path.resolve(import.meta.dirname, '../..')
const DRIVER_EVENTS = ['delivery', 'review-start', 'review-end', 'recommendation', 'owner-answer', 'intervention']

const fail = (message) => { throw new Error(`engineering-eval: ${message}`) }
const text = (value) => typeof value === 'string' && value.trim() !== '' ? value : null

// ---- file sets: ordinary UTF-8 text under the case root ----

const unsafe = (name) => /[\\\u0000-\u001f]/.test(name) || /^[a-z]:/i.test(name) ||
  name.split('/').some((part) => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git')

// { relativePath: text } checked and copied in path order.
function checkFiles(files, maxBytes) {
  if (!isObject(files)) fail('a file set must be an object of paths and texts')
  const names = Object.keys(files).sort()
  return Object.fromEntries(names.map((name) => {
    const content = files[name]
    if (unsafe(name) || names.some((other) => other.startsWith(`${name}/`))) fail(`unsafe path: ${JSON.stringify(name)}`)
    if (typeof content !== 'string' || content.includes('\0') || !content.isWellFormed()) fail(`not a text file: ${name}`)
    if (Buffer.byteLength(content) > maxBytes) fail(`file above the size bound: ${name}`)
    return [name, content]
  }))
}

// skip: names at the root that are no part of a result.
export function readFiles(root, maxBytes, skip = []) {
  const files = {}
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const walk = (directory, prefix) => {
    for (const name of readdirSync(directory)) {
      // A session's own repository is no part of its result.
      if (!prefix && (name === '.git' || skip.includes(name))) continue
      const file = path.join(directory, name), relative = `${prefix}${name}`
      const stat = lstatSync(file)
      if (stat.isDirectory()) walk(file, `${relative}/`)
      else {
        if (!stat.isFile() || stat.nlink > 1) fail(`not an ordinary file: ${relative}`)
        if (stat.size > maxBytes) fail(`file above the size bound: ${relative}`)
        try { files[relative] = decoder.decode(readFileSync(file)) } catch { fail(`not a UTF-8 text file: ${relative}`) }
      }
    }
  }
  if (!lstatSync(root).isDirectory()) fail('the trial directory was replaced')
  walk(root, '')
  return checkFiles(files, maxBytes)
}

const fileSet = (files) => ({
  hash: filesDigest(files),
  files: Object.entries(files).map(([name, content]) => ({ path: name, sha256: sha256(content), text: content })),
})

// The files of a recorded set, whose hashes must still describe its texts.
function filesOf(set, maxBytes, what) {
  if (!isObject(set) || !Array.isArray(set.files)) fail(`${what} is missing`)
  const files = checkFiles(Object.fromEntries(set.files.map((file) => [file.path, file.text])), maxBytes)
  if (set.files.length !== Object.keys(files).length || set.files.some((file) => file.sha256 !== sha256(file.text)) || set.hash !== filesDigest(files)) {
    fail(`${what} does not match its hashes`)
  }
  return files
}

// ---- comparison of a result with the starting files ----

const changesOf = (from, to) => ({
  added: Object.keys(to).filter((name) => !Object.hasOwn(from, name)).sort(),
  removed: Object.keys(from).filter((name) => !Object.hasOwn(to, name)).sort(),
  modified: Object.keys(to).filter((name) => Object.hasOwn(from, name) && from[name] !== to[name]).sort(),
})

const CODE = /\.[cm]?[jt]sx?$/
const IMPORT = /\b(?:from|import|require)\s*\(?\s*['"]([^'"\n]+)['"]/g
const external = (files) => new Set(Object.entries(files).filter(([name]) => CODE.test(name))
  .flatMap(([, content]) => [...content.matchAll(IMPORT)].map((match) => match[1]))
  .filter((from) => !from.startsWith('.') && !from.startsWith('/') && !isBuiltin(from)))

function manifest(files) {
  let parsed = null
  try { parsed = JSON.parse(files['package.json']) } catch { /* no readable manifest declares nothing */ }
  return new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .flatMap((key) => Object.keys(parsed?.[key] ?? {})))
}
const added = (before, after) => [...after].filter((item) => !before.has(item)).sort()

const definitions = (files) => Object.entries(files).filter(([name]) => CODE.test(name))
  .flatMap(([name, content]) => exportsOf(content).map((exported) => ({ path: name, name: exported })))

const decisionLines = (files) => new Set(Object.keys(files).filter((name) => name.endsWith('.md')).sort()
  .flatMap((name) => files[name].split(/\r?\n/)).filter((line) => /^\s*- [A-Z][A-Z0-9]*-\d+\b/.test(line)))

// What a blind grader may see of one change. It names no session, time or cost.
function behaviorOf(stage, start, before, after, probes) {
  const changed = changesOf(before, after)
  const all = [...changed.added, ...changed.removed, ...changed.modified].sort()
  const modules = new Map()
  for (const file of all) {
    const directory = file.includes('/') ? file.slice(0, file.indexOf('/')) : '.'
    modules.set(directory, [...(modules.get(directory) ?? []), file])
  }
  const old = new Set(definitions(before).map((entry) => `${entry.path} ${entry.name}`))
  const now = definitions(after)
  const newExports = now.filter((entry) => !old.has(`${entry.path} ${entry.name}`))
  const duplicateNames = [...new Set(newExports.map((entry) => entry.name))].sort()
    .map((name) => ({ name, paths: now.filter((entry) => entry.name === name).map((entry) => entry.path).sort() }))
    .filter((entry) => entry.paths.length > 1)
  const was = decisionLines(before), is = decisionLines(after)
  return {
    stage,
    changed,
    ...(stage === 2 ? { sinceStart: changesOf(start, after) } : {}),
    modules: [...modules].map(([directory, files]) => ({ directory, files })),
    dependencies: { manifest: added(manifest(start), manifest(after)), imports: added(external(start), external(after)) },
    reuse: { newExports, duplicateNames },
    drift: { code: all.some((name) => !name.endsWith('.md')), spec: all.some((name) => name.endsWith('.md')),
      decisions: { added: added(was, is), removed: added(is, was) } },
    before: Object.entries(before).map(([name, content]) => ({ path: name, text: content })),
    after: Object.entries(after).map(([name, content]) => ({ path: name, text: content })),
    checks: probes,
  }
}

// ---- the record of a run, from what was kept of its stages ----

async function recordOf(plan, trial, run, maxBytes, probe) {
  const results = [], stages = [], behavior = []
  let start = null
  for (const kept of run.stages) {
    const before = filesOf(kept.before, maxBytes, 'the starting state')
    const after = kept.after ? filesOf(kept.after, maxBytes, 'the resulting state') : null
    start ??= before
    let probes = null
    if (kept.status === 'completed') {
      // The probe copies the files, so nothing it writes or finds reaches a session.
      try { probes = await probe(trial.caseId, kept.stage, { files: after, ...(kept.stage === 2 ? { previous: results[0] } : {}) }) } catch { /* unknown, not failed */ }
      behavior.push(behaviorOf(kept.stage, start, before, after, probes))
    }
    results.push(after)
    stages.push({ stage: kept.stage, status: kept.status, parent: kept.before.hash, result: kept.after?.hash ?? null, probes })
  }
  const stopped = run.stages.find((kept) => kept.status !== 'completed')
  const calls = run.stages.map((kept) => kept.calls)
  return validateRecord(plan, { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, source: run.source,
    status: stopped?.status ?? 'completed', reason: stopped?.reason ?? null,
    calls: calls.includes(null) ? null : calls.reduce((sum, count) => sum + count, 0),
    sessions: run.stages.flatMap((kept) => kept.sessions), events: run.stages.flatMap((kept) => kept.events),
    decision: null, stages,
    observations: { behavior: { stages: behavior },
      costs: run.stages.map(({ stage, elapsedMs, calls }) => ({ stage, elapsedMs, calls })),
      clarifications: run.stages.flatMap(({ stage, clarifications }) => clarifications.map((entry) => ({ stage, ...entry }))) },
    host: run.host, grade: null })
}

// ---- running ----

function plannedTrial(trial, caseData, plan) {
  if (plan?.study !== 'engineering' || digest(trialOf(plan, trial?.key)) !== digest(trial)) fail('the trial is not an engineering trial of this plan')
  if (digest(caseData) !== trial.caseDigest) fail('the case differs from the planned one')
}

const newDirectory = () => mkdtempSync(path.join(tmpdir(), 'gusta-eval-trial-'))

export function hostInfo() {
  let git = null
  try { git = /\d+(\.\d+)+/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' }))?.[0] ?? null } catch { /* unknown */ }
  return { platform: process.platform, arch: process.arch, node: process.versions.node, git }
}

// A session as the record holds it. What the driver did not observe stays unknown.
const sessionOf = (session, stage) => ({ role: session?.role ?? null, stage, requested: session?.requested ?? null,
  dispatched: session?.dispatched ?? null, confirmed: session?.confirmed ?? null, usage: session?.usage ?? null, elapsedMs: session?.elapsedMs ?? null })

export async function runTrial(trial, caseData, deps) {
  const { plan, source, runStage, clock = () => performance.now(), makeDirectory = newDirectory, buildIndex = indexOf,
    probe = hostChecks, host = hostInfo, collect, signal } = deps
  // Everything is checked before the first launch.
  plannedTrial(trial, caseData, plan)
  if (![trial.method, 'replay', 'fixture'].includes(source)) fail(`a ${trial.condition} trial takes source ${trial.method}, replay or fixture`)
  const limits = plan.bounds
  const indexed = trial.aids.includes('index')
  const allocated = [], released = [], kept = []
  let files = checkFiles(caseData.files, limits.fileBytes)
  let spentMs = 0, used = 0, replayed = false

  function allocate() {
    const directory = makeDirectory()
    const inside = path.relative(realpathSync(KIT), realpathSync(directory))
    if (!(inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))) fail('a trial directory must be outside the kit')
    if (!lstatSync(directory).isDirectory() || readdirSync(directory).length) fail('a trial directory must be new and empty')
    allocated.push(directory)
    return directory
  }
  const remove = (directory) => {
    // A leftover directory must not cost the result of a run that already happened.
    try { rmSync(directory, { recursive: true, force: true }) } catch { /* left for the system to clean */ }
  }

  async function stageRun(stage) {
    const startedAt = clock()
    const now = () => Math.max(0, Math.round(clock() - startedAt))
    const event = (type, atMs, role, id, value) => ({ type, stage, atMs, role, id, text: value })
    const request = event('request', 0, null, null, stage === 1 ? caseData.request : caseData.followUp.request)
    const entry = { stage, status: 'completed', reason: null, link: { trial: trial.key, first: stage === 2 ? kept[0].after.hash : null },
      before: fileSet(files), after: null, sessions: [], events: [request], calls: 0, elapsedMs: null, clarifications: [] }
    const stop = (status, reason) => Object.assign(entry, { status, reason })
    const limit = () => signal?.aborted ? 'cancelled' : used >= limits.calls ? 'call limit' : spentMs >= limits.elapsedMs ? 'time limit' : null
    if (limit()) return stop('incomplete', limit())

    // The index of this stage's starting tree, timed once as part of its work.
    let index = null, inputs
    try {
      if (indexed) {
        const from = clock()
        try { index = await buildIndex(files) } catch (error) { throw Object.assign(new Error(`the code index failed: ${error?.message}`), { status: 'unavailable' }) }
        entry.events.push(event('index', now(), null, null, JSON.stringify({ kind: stage === 1 ? 'create' : 'refresh', ms: Math.max(0, Math.round(clock() - from)) })))
      }
      inputs = projectInputs(trial.condition, stage, { caseData, files, released, index })
    } catch (error) {
      if (error.status !== 'unavailable') throw error
      return stop('unavailable', error.message)
    }

    const directory = allocate()
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(directory, name)), { recursive: true })
      writeFileSync(path.join(directory, name), content, { flag: 'wx' })
    }

    let open = true
    const asked = []
    const release = (answer) => { if (!released.includes(answer)) released.push(answer) }
    const ask = (question) => {
      if (!open) return null
      const match = matchFacts(text(question), caseData.ownerAnswer)
      entry.clarifications.push(match)
      if (match.answer) {
        asked.push(event('owner-answer', now(), 'owner', null, match.answer))
        release(match.answer)
      }
      return match.answer
    }

    const setupMs = now()
    let result = null, error = null
    try {
      result = await runStage({ stage, method: trial.method, roles: structuredClone(trial.roles), directory, inputs: structuredClone(inputs),
        remainingMs: limits.elapsedMs - spentMs - setupMs, remainingCalls: limits.calls - used, signal, ask })
      if (!isObject(result)) fail('the session driver returned nothing')
    } catch (thrown) { error = thrown ?? new Error('the session failed') }
    open = false
    const workMs = Number.isSafeInteger(result?.elapsedMs) && result.elapsedMs >= 0 ? setupMs + result.elapsedMs : now()
    const outcome = error ?? result
    const launches = outcome?.launches === undefined ? 1 : outcome.launches
    entry.calls = launches
    used += launches ?? 1
    spentMs += workMs
    entry.elapsedMs = workMs
    if (result?.source === 'replay') replayed = true

    // What the driver reports is checked before it joins the record.
    let driverEvents = []
    try {
      const sessions = (outcome?.sessions ?? []).map((session) => sessionOf(session, stage))
      const events = (result?.events ?? []).map((item) => {
        if (!DRIVER_EVENTS.includes(item?.type)) fail(`a session cannot report a ${item?.type} event`)
        if (item.type === 'owner-answer' && item.text !== caseData.ownerAnswer?.answer) fail('a clarification supplies only the frozen owner fact')
        if (item.type === 'delivery' && !text(item.id)) fail('every delivery needs its own id')
        const atMs = item.atMs == null ? null : item.atMs + setupMs
        return event(item.type, atMs, item.role ?? null, item.type === 'delivery' ? `${stage}:${item.id}` : null, item.text ?? null)
      })
      validateRecord(plan, { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, source, status: 'incomplete', reason: 'check', calls: launches,
        sessions, events: [request, ...events],
        decision: null, stages: [], observations: null, host: null, grade: null })
      entry.sessions = sessions
      driverEvents = events
      for (const item of events) if (item.type === 'owner-answer') release(item.text)
    } catch (invalid) {
      stop('failed', invalid.message)
    }
    let last = 0
    entry.events.push(...[...asked, ...driverEvents].map((item) => ({ item, at: last = item.atMs ?? last }))
      .sort((a, b) => a.at - b.at).map(({ item }) => item))

    if (error) return stop(STATUSES.includes(error.status) && error.status !== 'completed' ? error.status : 'failed', text(error.message) ?? 'the session failed')
    if (entry.status !== 'completed') return entry
    if (result.status && result.status !== 'completed') return stop(STATUSES.includes(result.status) ? result.status : 'failed', text(result.reason) ?? `the session ended ${result.status}`)
    const cutoff = signal?.aborted ? 'cancelled' : used > limits.calls ? 'call limit' : spentMs > limits.elapsedMs ? 'time limit' : null
    if (cutoff) return stop('incomplete', cutoff)
    if (!entry.sessions.length) return stop('failed', 'no session was reported')
    try {
      let after
      if (result.after === undefined && result.before === undefined) after = readFiles(directory, limits.fileBytes)
      else {
        if (result.before === undefined) fail('a recorded result lacks its starting state')
        if (filesDigest(checkFiles(result.before, limits.fileBytes)) !== entry.before.hash) fail('the recorded starting state differs from this trial')
        after = checkFiles(result.after, limits.fileBytes)
      }
      entry.after = fileSet(after)
      files = after
    } catch (invalid) {
      return stop('failed', invalid.message)
    }
    entry.events.push(event('completion', Math.max(workMs, ...entry.events.map((item) => item.atMs ?? 0)), null, null, null))
    return entry
  }

  try {
    for (const stage of trial.stages) {
      // The first session leaves nothing behind for the second to find.
      allocated.forEach(remove)
      const entry = await stageRun(stage)
      kept.push(entry)
      if (entry.status !== 'completed') break
    }
    const snapshots = { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, caseDigest: trial.caseDigest, revision: plan.kit.revision,
      source: replayed ? 'replay' : source, host: await host(), stages: kept }
    const outcome = { record: await recordOf(plan, trial, snapshots, limits.fileBytes, probe), snapshots }
    // The driver holds the record and snapshots before any directory goes.
    await collect?.(structuredClone(outcome))
    return outcome
  } finally {
    allocated.forEach(remove)
  }
}

// The record of a kept run again, from its snapshots alone: no session, provider or original directory.
export async function replayTrial(trial, caseData, snapshots, { plan, probe = hostChecks } = {}) {
  plannedTrial(trial, caseData, plan)
  if (snapshots?.schemaVersion !== SCHEMA_VERSION || snapshots.plan !== plan.id || snapshots.key !== trial.key) fail('the snapshots belong to another trial')
  if (snapshots.caseDigest !== trial.caseDigest) fail('the snapshots belong to another case')
  if (snapshots.revision !== plan.kit.revision) fail('the snapshots belong to another revision')
  const [first, second, ...rest] = Array.isArray(snapshots.stages) ? snapshots.stages : []
  if (first?.stage !== 1 || rest.length || (second && second.stage !== 2)) fail('the snapshots lack their stages')
  if (!first.before) fail('the starting state is missing')
  if (first.before.hash !== filesDigest(caseData.files)) fail('the starting state differs from the case')
  if (first.status === 'completed' && !first.after) fail('the first result is missing')
  if (second) {
    if (first.status !== 'completed' || second.link?.trial !== trial.key || second.link.first !== first.after.hash || second.before?.hash !== first.after.hash) {
      fail('the follow-up is linked to another first result')
    }
    if (second.status === 'completed' && !second.after) fail('the follow-up result is missing')
  } else if (first.status === 'completed') fail('the follow-up is missing')
  return recordOf(plan, trial, { ...snapshots, source: 'replay' }, plan.bounds.fileBytes, probe)
}
