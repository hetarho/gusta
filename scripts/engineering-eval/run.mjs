// The maintainer's entry to the engineering study (not part of the published kit). See README.md.
// It writes only inside the study folder named by --out. Only `live --live` starts a model.
import { execFileSync } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { CASES } from './cases.mjs'
import { blindPackets, caseOf, joinGrades } from './grade.mjs'
import { indexOf, projectInputs } from './inputs.mjs'
import { buildPlan, canonicalJson, filesDigest } from './plan.mjs'
import { comparability, unstartedRecord, validateRecord } from './records.mjs'
import { report } from './report.mjs'
import { KIT, importConversation, importTrial, pinnedRoute, prepareProject, replayCoordination, resultOf, runCoordination, spentOf } from './sessions.mjs'
import { replayTrial } from './trial.mjs'

const fail = (message) => { throw new Error(message) }
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) { return fail(`cannot read ${file}: ${error.message}`) } }

// ---- the study folder ----
// plan.json, sessions/ (project copies), packets.json (for the assessor), shared/ (reports) and
// private/ (records, transcripts, snapshots, the grading key).

function openStudy(out) {
  if (!out) fail('--out <study folder> is required')
  const root = path.resolve(out)
  // The nearest existing folder decides, so that a link cannot lead back into the kit.
  let known = root
  while (!existsSync(known)) known = path.dirname(known)
  const inside = path.relative(realpathSync(KIT), path.join(realpathSync(known), path.relative(known, root)))
  if (!(inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))) fail('the study folder must be outside this repository')
  const at = (...names) => path.join(root, ...names)
  const write = (name, value) => {
    mkdirSync(path.dirname(at(name)), { recursive: true, mode: 0o700 })
    writeFileSync(at(name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  }
  const optional = (name) => existsSync(at(name)) ? readJson(at(name)) : null
  const study = { root, at, write, optional,
    plan: () => existsSync(at('plan.json')) ? readJson(at('plan.json')) : fail('this folder has no plan.json: run plan first'),
    name: (trial) => String(trial.order).padStart(3, '0'),
    records: () => existsSync(at('private/records')) ? readdirSync(at('private/records')).sort().map((file) => readJson(at('private/records', file))) : [],
    journal: () => existsSync(at('private/attempts.jsonl')) ? readFileSync(at('private/attempts.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [],
    save(trial, record, kept = null) {
      if (existsSync(at(`private/records/${study.name(trial)}.json`))) fail(`trial ${trial.order} already has a record`)
      if (kept) write(`private/kept/${study.name(trial)}.json`, kept)
      write(`private/records/${study.name(trial)}.json`, record)
    } }
  return study
}

export function kitOf() {
  const git = (args) => execFileSync('git', args, { cwd: KIT, encoding: 'utf8' }).trim()
  const files = git(['ls-files', '--', 'bin', 'src', 'skills', 'scripts/engineering-eval', 'package.json']).split('\n').filter((name) => existsSync(path.join(KIT, name)))
  return { version: readJson(path.join(KIT, 'package.json')).version, revision: git(['rev-parse', 'HEAD']),
    digest: filesDigest(Object.fromEntries(files.map((name) => [name, readFileSync(path.join(KIT, name))]))) }
}

function createPlan(study, { cases, ...config }) {
  if (existsSync(study.at('plan.json'))) fail('this study is frozen already: use a new folder')
  const chosen = cases === undefined ? CASES : cases.map((id) => CASES.find((item) => item.id === id) ?? fail(`unknown case ${id}`))
  const plan = buildPlan({ kit: kitOf(), ...config }, chosen)
  study.write('plan.json', plan)
  return plan
}

const pendingOf = (plan, records) => { const done = new Set(records.map((record) => record.key)); return plan.trials.filter((trial) => !done.has(trial.key)) }
const trialAt = (plan, order) => plan.trials.find((trial) => String(trial.order) === String(order)) ?? fail(`--trial must be 1 to ${plan.trials.length}`)

// What sessions run elsewhere have used of the plan-wide bounds.
function remainingOf(plan, records) {
  const calls = records.reduce((sum, record) => sum + (record.calls ?? record.sessions.length), 0)
  const elapsedMs = records.reduce((sum, record) => sum + (record.observations?.costs?.reduce((total, cost) => total + (cost.elapsedMs ?? 0), 0) ??
    Math.max(0, ...record.events.map((event) => event.atMs ?? 0))), 0)
  return { calls: plan.bounds.calls - calls, elapsedMs: plan.bounds.elapsedMs - elapsedMs }
}

// ---- sessions run elsewhere ----

const stageDirectory = (study, trial, stage) => `sessions/${study.name(trial)}/change-${stage}`
const TEMPLATE = { origin: null, requestAt: null, completedAt: null, launches: null, sessions: [], events: [], tools: [] }

// The project copy and the handoff of the next change of a trial. Returns the folder.
function prepareStage(study, plan, trial) {
  if (plan.study !== 'engineering') fail('only an engineering plan has project folders')
  const caseData = caseOf(trial)
  const stage = existsSync(study.at(stageDirectory(study, trial, 1))) ? 2 : 1
  const place = stageDirectory(study, trial, stage)
  if (existsSync(study.at(place))) fail(`both changes of trial ${trial.order} are prepared`)
  let files = caseData.files, released = []
  if (stage === 2) {
    const first = stageDirectory(study, trial, 1)
    // The first result is kept before the next request exists anywhere in the study folder.
    files = resultOf(study.at(first, 'project'), trial, plan.bounds.fileBytes)
    if (!readJson(study.at(first, 'session.json')).completedAt) fail('fill in session.json of change 1 first')
    study.write(`private/starts/${study.name(trial)}-1-after.json`, files)
    const answers = readJson(study.at(first, 'session.json')).events ?? []
    released = caseData.ownerAnswer && answers.some((event) => event.type === 'owner-answer' && event.text === caseData.ownerAnswer.answer) ? [caseData.ownerAnswer.answer] : []
  }
  const from = performance.now(), index = trial.aids.includes('index') ? indexOf(files) : null, indexMs = Math.round(performance.now() - from)
  const handoff = projectInputs(trial.condition, stage, { caseData, files, released, index })
  prepareProject(study.at(place, 'project'), trial, plan, files)
  study.write(`private/starts/${study.name(trial)}-${stage}.json`, { files, indexMs })
  study.write(`${place}/handoff.json`, handoff)
  study.write(`${place}/session.json`, TEMPLATE)
  return study.at(place)
}

async function importEngineering(study, plan, trial, remaining) {
  const caseData = caseOf(trial), kept = []
  for (const stage of [1, 2]) {
    const place = stageDirectory(study, trial, stage)
    if (!existsSync(study.at(place))) continue
    const project = study.at(place, 'project')
    kept.push({ start: study.optional(`private/starts/${study.name(trial)}-${stage}.json`), session: study.optional(`${place}/session.json`), project,
      after: (stage === 1 && study.optional(`private/starts/${study.name(trial)}-1-after.json`)) || resultOf(project, trial, plan.bounds.fileBytes) })
  }
  if (!kept.length) fail(`trial ${trial.order} is not prepared`)
  return importTrial(plan, trial, caseData, kept, remaining)
}

function describe(plan, trial, record) {
  const { reasons } = comparability(plan, record)
  return `trial ${trial.order} ${trial.caseId} ${trial.condition}: ${record.status} (${record.source})${record.reason ? ` - ${record.reason}` : ''}${reasons.length ? ` [not matched: ${reasons.join(', ')}]` : ''}`
}

const stopRest = (study, plan, reason) => pendingOf(plan, study.records()).map((trial) => {
  const source = plan.study === 'coordination' ? 'live-coordination' : trial.method
  const record = unstartedRecord(plan, trial.key, { source, reason })
  study.save(trial, record)
  return describe(plan, trial, record)
})

// ---- grading and reports ----

function exportPackets(study, plan) {
  if (existsSync(study.at('private/grades.json'))) fail('grades were applied already; new packets would not fit them')
  const { packets, key, withheld } = blindPackets(plan, study.records())
  study.write('packets.json', packets)
  study.write('private/key.json', key)
  study.write('private/withheld.json', withheld)
  return { packets, withheld }
}
function applyGrades(study, plan, assessments) {
  const key = study.optional('private/key.json') ?? fail('export the packets first')
  joinGrades(plan, study.records(), { key, assessments })
  study.write('private/grades.json', assessments)
}

// Live chat and completion-only runs measure different things, so each group has its own report.
function writeReports(study, plan) {
  const records = study.records(), key = study.optional('private/key.json'), assessments = study.optional('private/grades.json')
  const groupOf = (record) => record.observations?.measurement ?? null
  const groups = plan.study === 'engineering' ? ['work-time'] : [...new Set(records.map(groupOf).filter(Boolean))]
  return (groups.length ? groups : ['no-measurement']).map((group) => {
    const own = records.filter((record) => plan.study === 'engineering' || [null, group].includes(groupOf(record)))
    const keys = new Set(own.map((record) => record.key))
    const grades = key && assessments ? { key, assessments: assessments.filter((entry) => keys.has(key.entries[entry.id]?.trial)) } : null
    const { totals, markdown } = report(plan, own, grades)
    const simulated = own.some((record) => record.source === 'fixture'), replayed = own.some((record) => record.source === 'replay')
    const kind = simulated ? 'SIMULATED EXAMPLE' : replayed ? 'CONTAINS REPLAYS' : null
    const head = [...(kind ? [`> **${kind}.** This report cannot select a model or a workflow.`, ''] : []),
      `Measured as: ${group}.${records.length > own.length ? ` ${records.length - own.length} trials measured another way are in their own report and count as missing here.` : ''}`, '']
    study.write(`shared/report-${group}.md`, `${head.join('\n')}\n${markdown}`)
    study.write(`shared/report-${group}.json`, { measurement: group, simulated, replayed, ...totals })
    const answers = totals.comparisons.map((entry) => entry.outcome === 'inconclusive'
      ? `${group}: cannot answer ${entry.candidate} against ${entry.reference}: ${entry.reasons.map((item) => item.reason).join('; ')}`
      : `${group}: ${entry.candidate} against ${entry.reference}: ${entry.outcome}`)
    return { group, totals, lines: answers.length ? answers : [`${group}: cannot answer: the plan holds no comparable pair`], file: study.at(`shared/report-${group}.md`) }
  })
}

// Every kept run again from its own artifacts. Returns the orders whose observations differ.
async function replayStudy(study, plan) {
  const differ = [], skipped = []
  let same = 0
  for (const record of study.records()) {
    const trial = plan.trials.find((item) => item.key === record.key), kept = study.optional(`private/kept/${study.name(trial)}.json`)
    if (!kept) { skipped.push(trial.order); continue }
    const again = plan.study === 'engineering' ? await replayTrial(trial, caseOf(trial), kept, { plan }) : await replayCoordination(plan, trial, caseOf(trial), kept)
    if (canonicalJson({ ...record, source: 'replay' }) === canonicalJson(again)) same++
    else differ.push(trial.order)
  }
  return { same, differ, skipped }
}

async function runLive(study, plan, options) {
  const lock = study.at('private/live.lock')
  mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 })
  try { closeSync(openSync(lock, 'wx')) } catch { fail('another live run holds this study; delete private/live.lock if none does') }
  try {
    const lines = []
    const stopped = await runCoordination(plan, { ...options, caseFor: (trial) => caseOf(trial), done: new Set(study.records().map((record) => record.key)), journaled: study.journal(),
      journal: (entry) => appendFileSync(study.at('private/attempts.jsonl'), `${JSON.stringify(entry)}\n`, { mode: 0o600 }),
      save: (record, transcript) => {
        const trial = plan.trials.find((item) => item.key === record.key)
        study.save(trial, record, transcript)
        lines.push(describe(plan, trial, record))
      } })
    return { lines, stopped, spent: spentOf(study.journal()).spent }
  } finally { rmSync(lock, { force: true }) }
}

// ---- the offline example: every answer, change, time and grade below is made up ----

export const EXAMPLE_CONFIG = Object.freeze({
  // A moderate candidate and a strong reference with one fixed high-effort expert.
  study: 'coordination', cases: ['display-single', 'display-drift'], repetitions: 1,
  roles: { fast: { tool: 'claude', model: 'sonnet', effort: 'medium' }, reference: { tool: 'claude', model: 'opus', effort: 'high' }, expert: { tool: 'codex', model: 'gpt-6.3-astra', effort: 'high' } },
  bounds: { calls: 40, elapsedMs: 1_800_000, fileBytes: 200_000 },
})
const EXAMPLE_ROUTE = { tool: 'codex', model: 'gpt-6.3-astra', effort: 'high' }
const EXAMPLE_CONTROLS = { study: 'engineering', cases: ['display-single'], conditions: ['direct', 'current'], repetitions: 1, roles: { implementer: EXAMPLE_ROUTE },
  workflow: { policy: { tools: ['codex', 'claude'] }, routing: { reviewer: { tool: 'claude', model: 'opus', effort: 'high' } } }, bounds: { calls: 12, elapsedMs: 3_600_000, fileBytes: 200_000 } }

function simulatedProvider() {
  let time = 0
  return { clock: () => time, route: async (pin) => pin, flags: async () => ['--strict-mcp-config'],
    async execute({ model, job }) {
      const expert = job.prompt.includes('Read only;'), drift = job.prompt.includes('reads differently'), last = job.prompt.includes('Recommend in your own judgement')
      time += expert ? 9000 : model === 'opus' ? 4000 : 1500
      if (expert) return { summary: 'SIMULATED: three screens format an amount on their own. Give them one rule and leave the export.', proposals: [] }
      if (drift && !last) return { summary: 'refer: The screens disagree, so I will have the formatting checked first.\nquestion: Where is an amount formatted, and do the copies differ?', proposals: [] }
      return { proposals: [], summary: ['proceed: SIMULATED: I will show every amount with separators.', `recommendation: ${drift ? 'Give the three screens one amount rule and keep the export.' : 'Change the one label function.'}`,
        'rationale: The screens should share one rule.', 'uncertainty: None seen.', 'scope: minimal', 'evidence: DECISIONS.md MONEY-2'].join('\n') }
    } }
}
const LABEL = (shown) => `const digits = (cents) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })\nexport const priceLabel = (cents) => ${shown}\n`
const CHANGES = [LABEL('`$${digits(cents)}`'), LABEL('`${digits(cents)} USD`')]

function simulateSession(place, trial, stage) {
  writeFileSync(path.join(place, 'project/src/labels.mjs'), CHANGES[stage - 1])
  const at = (seconds) => new Date(Date.UTC(2000, 0, 1, 0, 0, seconds)).toISOString()
  const roles = trial.method === 'workflow' ? ['worker', 'reviewer'] : ['worker']
  writeFileSync(path.join(place, 'session.json'), `${JSON.stringify({ origin: 'simulated', requestAt: at(0), completedAt: at(120 * roles.length), launches: roles.length,
    sessions: roles.map((role) => ({ role, requested: trial.roles[role], dispatched: trial.roles[role], confirmed: null, usage: null, elapsedMs: 120_000 })),
    events: [{ type: 'delivery', at: at(5), role: 'worker', id: 'one', text: 'SIMULATED: I will change the one label function.' }],
    tools: roles.map((role) => ({ at: at(60), role, name: 'simulated-tool' })) }, null, 2)}\n`)
}

export async function example(out) {
  const top = openStudy(out)
  if (existsSync(top.root) && readdirSync(top.root).length) fail('the example needs a new or empty folder')
  const lines = ['SIMULATED EXAMPLE: no model was called. It shows the steps and selects nothing.']
  const assess = (study, plan) => {
    const { packets } = exportPackets(study, plan)
    applyGrades(study, plan, packets.map(({ id }) => ({ id, verdict: 'acceptable', evidence: ['SIMULATED assessment'], firstUseful: 'd1', findings: [] })))
    lines.push(`${plan.study}: ${packets.length} blind packets graded`, ...writeReports(study, plan).flatMap((entry) => [...entry.lines, `report: ${path.relative(top.root, entry.file)}`]))
  }

  const engineering = openStudy(top.at('engineering')), controls = createPlan(engineering, EXAMPLE_CONTROLS)
  for (const trial of controls.trials) {
    for (const stage of [1, 2]) simulateSession(prepareStage(engineering, controls, trial), trial, stage)
    const { record, snapshots } = await importEngineering(engineering, controls, trial, remainingOf(controls, engineering.records()))
    engineering.save(trial, record, snapshots)
    lines.push(describe(controls, trial, record))
  }
  assess(engineering, controls)

  const coordination = openStudy(top.at('coordination')), plan = createPlan(coordination, EXAMPLE_CONFIG)
  lines.push(...(await runLive(coordination, plan, { source: 'fixture', deps: simulatedProvider() })).lines)
  assess(coordination, plan)
  return lines
}

// ---- commands ----

const COMMANDS = {
  example: ({ out }) => example(out),
  plan({ out, config }) {
    const study = openStudy(out), plan = createPlan(study, config ? readJson(config) : fail('--config <file> is required'))
    return [`plan ${plan.id.slice(0, 12)}: ${plan.trials.length} trials, at most ${plan.bounds.calls} calls and ${plan.bounds.elapsedMs} ms`,
      ...plan.trials.map((trial) => `${trial.order} ${trial.caseId} ${trial.condition} #${trial.repetition}`)]
  },
  prepare({ out, trial: order }) {
    const study = openStudy(out), plan = study.plan(), records = study.records()
    const left = remainingOf(plan, records)
    if (left.calls <= 0 || left.elapsedMs <= 0) return stopRest(study, plan, left.calls <= 0 ? 'call limit' : 'time limit')
    const [next] = pendingOf(plan, records)
    const trial = order ? trialAt(plan, order) : next ?? fail('every trial has a record')
    if (records.some((record) => record.key === trial.key)) fail(`trial ${trial.order} already has a record`)
    return [`trial ${trial.order} ${trial.caseId} ${trial.condition}: ${prepareStage(study, plan, trial)}`, `left in the plan: ${left.calls} calls, ${left.elapsedMs} ms`]
  },
  async import({ out, trial: order, session }) {
    const study = openStudy(out), plan = study.plan(), records = study.records(), trial = trialAt(plan, order), left = remainingOf(plan, records)
    if (records.some((record) => record.key === trial.key)) fail(`trial ${trial.order} already has a record`)
    const { record, snapshots = null } = plan.study === 'engineering' ? await importEngineering(study, plan, trial, left)
      : { record: importConversation(plan, trial, caseOf(trial), readJson(session ?? fail('--session <file> is required')), left) }
    study.save(trial, validateRecord(plan, record), snapshots)
    return [describe(plan, trial, record)]
  },
  async live({ out, live, 'dry-run': dry, root }, deps = {}) {
    const study = openStudy(out), plan = study.plan()
    if (plan.study !== 'coordination') fail('only a coordination plan runs live')
    const settings = path.resolve(root ?? KIT)
    const route = deps.route ?? ((pin) => pinnedRoute(pin, { root: settings }))
    if (dry) {
      return Promise.all(Object.entries(plan.roles).map(async ([role, pin]) => {
        const named = `${role} ${pin.tool}/${pin.model}@${pin.effort}`
        try { await route(pin); return `${named}: available` } catch (error) { return `${named}: unavailable - ${error.message}` }
      }))
    }
    if (!live) fail('this starts paid model sessions: add --live, or --dry-run to check the routes')
    const cancel = new AbortController(), onSignal = () => cancel.abort()
    process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal)
    try {
      const { lines, stopped, spent } = await runLive(study, plan, { signal: deps.signal ?? cancel.signal, source: deps.source, deps: { ...deps, route } })
      return [...lines, `used ${spent.calls} of ${plan.bounds.calls} calls and ${spent.elapsedMs} of ${plan.bounds.elapsedMs} ms`, ...(stopped ? [`stopped: ${stopped}`] : [])]
    } finally { process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal) }
  },
  stop({ out, reason }) { const study = openStudy(out); return stopRest(study, study.plan(), reason ?? 'cancelled') },
  async replay({ out }) {
    const study = openStudy(out)
    const studies = existsSync(study.at('plan.json')) ? [study] : ['engineering', 'coordination'].map((name) => openStudy(study.at(name)))
    const lines = []
    for (const each of studies) {
      const plan = each.plan(), { same, differ, skipped } = await replayStudy(each, plan)
      if (differ.length) fail(`${plan.study}: the replay of trials ${differ.join(', ')} gives other observations`)
      lines.push(`${plan.study}: ${same} replays gave the same observations${skipped.length ? `; nothing was kept to replay for trials ${skipped.join(', ')}` : ''}`)
    }
    return lines
  },
  packets({ out }) {
    const study = openStudy(out), { packets, withheld } = exportPackets(study, study.plan())
    return [`${packets.length} packets for the assessor: ${study.at('packets.json')}`, ...(withheld.length ? [`${withheld.length} withheld: see private/withheld.json`] : [])]
  },
  grade({ out, grades }) { const study = openStudy(out); applyGrades(study, study.plan(), readJson(grades ?? fail('--grades <file> is required'))); return ['grades applied'] },
  report({ out }) { const study = openStudy(out); return writeReports(study, study.plan()).flatMap((entry) => [...entry.lines, `report: ${entry.file}`]) },
}

export async function main(argv, deps = {}) {
  const [command, ...rest] = argv
  if (!Object.hasOwn(COMMANDS, command ?? '')) fail(`usage: node scripts/engineering-eval/run.mjs <${Object.keys(COMMANDS).join('|')}> --out <study folder>`)
  const text = { type: 'string' }
  const { values } = parseArgs({ args: rest, options: { out: text, config: text, trial: text, session: text, grades: text, reason: text, root: text, live: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } })
  return COMMANDS[command](values, deps)
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try { console.log((await main(process.argv.slice(2))).join('\n')) } catch (error) { console.error(error.message); process.exitCode = 1 }
}
