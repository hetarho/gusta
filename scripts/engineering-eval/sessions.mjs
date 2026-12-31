// The sessions of a study (maintainer study, not part of the published kit): the bounded live driver of
// the coordination comparison, its replay, and the import of sessions a maintainer ran elsewhere.
// Models, routes, clock and folders arrive in deps, so a test or the offline example starts no provider.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { accountEnvironment } from '../../src/accounts.mjs'
import { claudeEffort, codexSession, executeAgentAdapter } from '../../src/agent-adapter.mjs'
import { agyEffort } from '../../src/agy.mjs'
import { BLOCKING, limitsRuntime } from '../../src/provider-limits.mjs'
import { STRICT_MCP } from '../../src/providers.mjs'
import { usageCollector } from '../../src/usage-measurement.mjs'
import { providerFlags, sessionRoute } from '../../src/work-providers.mjs'
import { coordinate } from './coordinate.mjs'
import { indexOf } from './inputs.mjs'
import { SCHEMA_VERSION, digest, isObject } from './plan.mjs'
import { STATUSES, trialOf, unstartedRecord, validateRecord } from './records.mjs'
import { hostInfo, readFiles, runTrial } from './trial.mjs'

export const KIT = path.resolve(import.meta.dirname, '../..')
// The adapter sends a rejected answer back once and has no switch for it.
export const WORST_LAUNCHES = 2
const REPAIR_NOTE = '\n[gusta] result rejected:'
const STOP_GRACE_MS = 5000

const fail = (message) => { throw new Error(`engineering-eval: ${message}`) }
const text = (value) => typeof value === 'string' && value.trim() !== '' ? value : null

// ---- answers ----

const LABELS = { 'question': 'question', 'reason': 'reason', 'recommendation': 'recommendation', 'rationale': 'rationale',
  'uncertainty': 'uncertainty', 'owner decision': 'ownerDecision', 'scope': 'scope', 'evidence': 'evidence' }
const FORM = 'Answer form: put the whole answer in summary and return proposals as []. Start summary with one tag and your line for the owner, "proceed: ...", "ask: ..." or "refer: ..." (a last recommendation starts with "proceed:"). ' +
  `Then give each field that applies on its own line after its label: ${Object.keys(LABELS).map((label) => `${label}:`).join(' ')} Repeat "evidence:" for each item.`
const EXPERT_FORM = 'The project is in this folder. Answer form: give the answer, the risk or why it is ruled out, your recommendation, the uncertainty and when to look again in summary. Give each option, keeping the structure included, as one proposal.'

export function promptOf(role, { instruction, files, ...input }) {
  return [instruction, role === 'expert' ? EXPERT_FORM : FORM, `Input (data):\n${JSON.stringify(input)}`].join('\n\n')
}

// The coordinator's scout answer as the reply coordinate() reads.
export function readCoordinator(answer) {
  const unreadable = (why) => fail(`unreadable coordinator answer: ${why}`)
  if (!Array.isArray(answer?.proposals) || answer.proposals.length) unreadable('proposals must be empty')
  const [head, ...rest] = String(answer.summary ?? '').trim().split(/\r?\n/)
  const tag = /^(proceed|ask|refer):\s*(\S.*)$/i.exec(head)
  if (!tag) unreadable('no leading proceed, ask or refer tag')
  const fields = [['line', tag[2]]]
  for (const row of rest) {
    const [, label, value] = /^\s*([a-z]+(?: [a-z]+)?):\s*(.*)$/i.exec(row) ?? []
    const name = Object.hasOwn(LABELS, label?.toLowerCase() ?? '') ? LABELS[label.toLowerCase()] : null
    if (name) fields.push([name, value])
    else if (row.trim()) fields.at(-1)[1] += `\n${row.trim()}`
  }
  const reply = { action: tag[1].toLowerCase() }
  for (const [name, raw] of fields) {
    const value = raw.trim()
    if (!value) continue
    if (name === 'evidence') (reply.evidence ??= []).push(value)
    else if (Object.hasOwn(reply, name)) unreadable(`${name} is given twice`)
    else reply[name] = name === 'scope' ? value.toLowerCase() : value
  }
  return reply
}

// ---- one provider call ----

// Where the session files of an account are.
export function sessionFolder(tool, account) {
  const env = accountEnvironment(tool, account)
  return tool === 'claude' ? path.join(env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'projects')
    : tool === 'codex' ? path.join(env.CODEX_HOME || path.join(homedir(), '.codex'), 'sessions') : null
}
const SESSION_FILE = {
  claude: (folder, id) => readdirSync(folder).map((name) => path.join(folder, name, `${id}.jsonl`)).find((file) => existsSync(file)),
  codex: (folder, id) => readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(`-${id}.jsonl`)).map((name) => path.join(folder, name))[0],
}
// The settings one row of a session file names. Claude writes its own notices under a name in angle brackets.
const SETTINGS_OF = {
  claude: (row) => row.type === 'assistant' && !row.message?.model?.startsWith('<') ? { model: row.message?.model, effort: row.effort } : null,
  codex: (row) => row.type === 'turn_context' ? { model: row.payload?.model, effort: row.payload?.effort } : null,
}
// The one model and effort the tool recorded in its own files of these sessions. The stream carries no
// effort, and Codex no model either. A missing file, a missing value or two settings confirm nothing.
function recordedSettings(tool, ids, folder) {
  const found = new Map()
  try {
    for (const id of ids) {
      if (!/^[\w-]+$/.test(id)) return null
      for (const line of readFileSync(SESSION_FILE[tool](folder, id), 'utf8').split('\n')) {
        let settings = null
        try { settings = SETTINGS_OF[tool](JSON.parse(line)) } catch { /* not a row */ }
        if (settings) found.set(digest([settings.model ?? null, settings.effort ?? null]), settings)
      }
    }
  } catch { return null }
  const [settings] = found.values()
  return found.size === 1 && text(settings.model) && text(settings.effort) ? { tool, model: settings.model, effort: settings.effort } : null
}

// Counters and the names the tool itself reported; no transcript is kept.
function observer(tool, model, folder) {
  const usage = usageCollector(tool, model), ids = new Set()
  let partial = ''
  return {
    push(chunk) {
      usage.push(chunk)
      const lines = (partial + chunk).split('\n')
      partial = lines.pop()
      for (const line of lines) {
        const id = /"(session|thread)_id"/.test(line) ? codexSession(line) : null
        if (id) ids.add(id)
      }
    },
    finish(ok) {
      const { tokens, models } = usage.finish({ ok })
      const counts = Object.fromEntries(['input', 'cacheWrite', 'cacheRead', 'output'].map((part) => [part, tokens[part] ?? null]))
      // Without a readable session file the stream names the model at most, and the effort stays unknown.
      return { confirmed: recordedSettings(tool, ids, folder) ?? (models.length === 1 ? { tool, model: models[0], effort: null } : null),
        usage: Object.values(counts).every((value) => value === null) ? null : counts }
    },
  }
}

// The exact pinned combination under the current policy, or a refusal. It calls no model.
export async function pinnedRoute(pin, { root = KIT } = {}) {
  return sessionRoute({ targetRoot: root, provider: pin.tool, model: pin.model, effort: pin.effort }, 'scout', { root, runtime: await limitsRuntime(root) })
}
const EFFORT_AS = { claude: claudeEffort, agy: agyEffort }
function dispatchOf(pin, routed) {
  const effort = EFFORT_AS[pin.tool]?.(pin.effort) ?? pin.effort
  if (routed?.tool !== pin.tool || routed.model !== pin.model || routed.effort !== effort) fail('the route differs from the pinned combination')
  return { tool: pin.tool, model: pin.model, effort }
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
export function writeProject(directory, files) {
  mkdirSync(directory, { recursive: true })
  if (readdirSync(directory).length) fail('a project folder must be new and empty')
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true })
    writeFileSync(path.join(directory, name), content, { flag: 'wx' })
  }
}
// The files with what a reader could change in Git. A link or an unreadable file counts as a change too.
function stateOf(directory, maxBytes) {
  try {
    return digest([readFiles(directory, maxBytes), readFileSync(path.join(directory, '.git/HEAD'), 'utf8'), readFileSync(path.join(directory, '.git/config'), 'utf8'),
      git(directory, ['for-each-ref'])])
  } catch (error) { return `changed: ${error.message}` }
}

// ---- the live comparison ----

// What earlier runs of a study used. An attempt without an end counts with all it had reserved.
export function spentOf(journal) {
  const open = new Map(), spent = { calls: 0, elapsedMs: 0 }, interrupted = new Set()
  let inTrial = 0
  for (const entry of journal) {
    if (entry.type === 'start') { open.set(entry.id, entry); interrupted.add(entry.trial) }
    if (entry.type === 'end') { open.delete(entry.id); spent.calls += entry.launches; inTrial += entry.elapsedMs }
    if (entry.type === 'trial') { spent.elapsedMs += entry.elapsedMs; interrupted.delete(entry.trial); inTrial = 0 }
  }
  for (const entry of open.values()) { spent.calls += entry.reserved; inTrial += entry.remainingMs }
  spent.elapsedMs += inTrial
  return { spent, interrupted }
}

const measured = (plan, record, measurement, host) => validateRecord(plan, { ...record, host, observations: { ...record.observations, measurement } })

// Runs every trial without a record, in plan order, inside the plan-wide bounds. save(record, transcript)
// gets a row for every trial, also for one that never started. Returns why it stopped early, or null.
export async function runCoordination(plan, { caseFor, done = new Set(), journaled = [], source = 'live-coordination', signal, save, journal = () => {}, deps = {} }) {
  const { route = pinnedRoute, flags = providerFlags, execute = executeAgentAdapter, clock = () => performance.now(), host = hostInfo, graceMs = STOP_GRACE_MS, sessions = sessionFolder,
    makeWorkspace = () => mkdtempSync(path.join(tmpdir(), 'reader-')) } = deps
  if (plan?.study !== 'coordination') fail('only a coordination plan runs live')
  const pending = plan.trials.filter((trial) => !done.has(trial.key))
  if (!pending.length) return null
  trialOf(plan, pending[0].key)
  const row = (trial, { status, reason }) => save(unstartedRecord(plan, trial.key, { source, status, reason }), null)
  const { calls: maxCalls, elapsedMs: maxMs, fileBytes } = plan.bounds ?? {}
  let halt = [maxCalls, maxMs, fileBytes].every((value) => Number.isSafeInteger(value) && value > 0) ? null : { status: 'incomplete', reason: 'missing bounds' }

  const { spent, interrupted } = spentOf(journaled)
  const began = clock(), stop = new AbortController()
  let used = spent.calls, attempt = journaled.length
  const left = () => ({ calls: maxCalls - used, elapsedMs: Math.floor(maxMs - spent.elapsedMs - (clock() - began)) })
  const end = (reason, status = 'incomplete') => { halt ??= { status, reason }; stop.abort() }
  const limit = () => {
    if (!halt && left().elapsedMs <= 0) end('time limit')
    if (!halt && left().calls < WORST_LAUNCHES) end('call limit')
    return halt
  }
  const cancel = () => end('cancelled')
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  const timer = halt ? null : setTimeout(() => end('time limit'), Math.min(Math.max(left().elapsedMs, 0), 2 ** 31 - 1))

  // Settles with the work, or soon after the study stops when the work does not end itself.
  const within = (work, grace = 0) => new Promise((resolve, reject) => {
    let wait
    const cut = () => { wait = setTimeout(() => reject(new Error(halt.reason)), grace) }
    if (stop.signal.aborted) cut()
    else stop.signal.addEventListener('abort', cut, { once: true })
    Promise.resolve(work).then(resolve, reject).finally(() => { clearTimeout(wait); stop.signal.removeEventListener('abort', cut) })
  })

  async function launch(trial, broken, { role, turn, route: pin, input }) {
    const refused = broken.reason ? broken : limit()
    if (refused) throw Object.assign(new Error(refused.reason), { status: refused.status, launches: 0 })
    const id = ++attempt, from = clock(), remainingMs = left().elapsedMs
    // Written before the launch: a killed run still counts.
    used += WORST_LAUNCHES
    journal({ type: 'start', id, trial: trial.key, role, turn, reserved: WORST_LAUNCHES, remainingMs })
    let launches = 0, dispatched = null, collector = null, workspace = null, ok = false, status = 'failed'
    const seen = () => launches ? { launches, dispatched, ...collector.finish(ok) } : { launches }
    try {
      let options
      try {
        const routed = await within(route(pin))
        dispatched = dispatchOf(pin, routed)
        workspace = makeWorkspace(role)
        // The coordinator's folder holds nothing of the project.
        writeProject(workspace, role === 'expert' ? input.files : {})
        git(workspace, ['init', '-q'])
        options = { account: routed.account, flags: await within(flags(pin.tool, { cwd: workspace, env: process.env })) }
        if (pin.tool === 'claude' && !options.flags.includes(STRICT_MCP)) fail('this CLI cannot leave its MCP servers out')
      } catch (error) {
        if (!halt) end(`pinned combination unavailable: ${error.message}`, 'unavailable')
        throw error
      }
      const before = stateOf(workspace, fileBytes)
      const timeoutMs = left().elapsedMs
      if (timeoutMs <= 0) end('time limit')
      if (halt) throw new Error(halt.reason)
      collector = observer(pin.tool, dispatched.model, sessions(pin.tool, options.account))
      launches = 1
      const log = (chunk) => { if (String(chunk).startsWith(REPAIR_NOTE)) launches = WORST_LAUNCHES; else collector.push(String(chunk)) }
      let answer
      try {
        answer = await within(execute({ provider: pin.tool, model: dispatched.model, effort: dispatched.effort, ...options, log, signal: stop.signal,
          job: { schemaVersion: 1, role: 'scout', workspace, prompt: promptOf(role, input), timeoutMs, headlessMcp: 'isolate' } }), graceMs)
      } catch (error) {
        if (error?.code === 'ENOENT' && String(error.syscall).startsWith('spawn')) launches = 0
        if (!launches || BLOCKING.includes(error?.failure?.kind)) end(`pinned combination unavailable: ${error.message}`, 'unavailable')
        throw error
      } finally {
        if (stateOf(workspace, fileBytes) !== before) Object.assign(broken, { status: 'failed', reason: `the ${role} changed its folder` })
      }
      if (broken.reason) throw new Error(broken.reason)
      const reply = role === 'coordinator' ? readCoordinator(answer) : { summary: answer.summary, proposals: answer.proposals }
      ok = true
      status = 'completed'
      return { reply, ...seen() }
    } catch (error) {
      // The tool's own timeout may end the call just before the timer here.
      if (left().elapsedMs <= 0) end('time limit')
      const problem = broken.reason ? broken : halt ?? { status: 'failed', reason: text(error?.message) ?? 'call failed' }
      status = problem.status
      throw Object.assign(new Error(problem.reason), { status, ...seen() })
    } finally {
      used += launches - WORST_LAUNCHES
      journal({ type: 'end', id, trial: trial.key, role, turn, status, launches, elapsedMs: Math.max(0, Math.round(clock() - from)) })
      if (workspace) rmSync(workspace, { recursive: true, force: true })
    }
  }

  try {
    // Every combination is checked before the first launch.
    const refused = new Map()
    const pins = new Map(pending.flatMap((trial) => Object.values(trial.roles)).filter(Boolean).map((pin) => [digest(pin), pin]))
    for (const [id, pin] of halt ? [] : pins) {
      try { dispatchOf(pin, await within(route(pin))) } catch (error) { if (!halt) refused.set(id, error.message) }
    }
    if (refused.size) {
      for (const trial of pending) {
        const reasons = Object.values(trial.roles).filter(Boolean).map((pin) => refused.get(digest(pin))).filter(Boolean)
        await row(trial, reasons.length ? { status: 'unavailable', reason: `pinned combination unavailable: ${reasons[0]}` } : { status: 'incomplete', reason: 'stopped: another pinned combination is unavailable' })
      }
      return 'a pinned combination is unavailable'
    }
    for (const trial of pending) {
      if (interrupted.has(trial.key)) { await row(trial, { status: 'incomplete', reason: 'interrupted' }); continue }
      if (limit()) { await row(trial, { status: 'incomplete', reason: halt.status === 'incomplete' ? halt.reason : `stopped: ${halt.reason}` }); continue }
      const from = clock(), broken = { status: null, reason: null }
      const transcript = { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, host: host(), limits: left(), clock: [], calls: [] }
      const record = await coordinate(trial, caseFor(trial), { plan, source, limits: transcript.limits,
        clock: () => { const at = clock(); transcript.clock.push(at); return at },
        call: async (request) => {
          const kept = { role: request.role, turn: request.turn, error: null, outcome: null }
          transcript.calls.push(kept)
          try { return kept.outcome = await launch(trial, broken, request) } catch (error) {
            const { message, status, launches, dispatched = null, confirmed = null, usage = null } = error
            Object.assign(kept, { error: message, outcome: { status, launches, dispatched, confirmed, usage } })
            throw error
          }
        } })
      await save(measured(plan, record, 'completion-only', transcript.host), transcript)
      journal({ type: 'trial', trial: trial.key, elapsedMs: Math.max(0, Math.round(clock() - from)) })
    }
    return halt?.reason ?? null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

// The same record from what was kept of a live run: its answers and clock readings, no provider.
export async function replayCoordination(plan, trial, caseData, transcript) {
  if (transcript?.plan !== plan.id || transcript.key !== trial.key) fail('the transcript belongs to another trial')
  let tick = 0, turn = 0
  const record = await coordinate(trial, caseData, { plan, source: 'replay', limits: transcript.limits,
    clock: () => transcript.clock[Math.min(tick++, transcript.clock.length - 1)],
    call: async (request) => {
      const kept = transcript.calls[turn++]
      if (kept?.role !== request.role || kept.turn !== request.turn) fail('the transcript has no such call')
      if (kept.error !== null) throw Object.assign(new Error(kept.error), kept.outcome)
      return structuredClone(kept.outcome)
    } })
  return measured(plan, record, 'completion-only', transcript.host)
}

// ---- sessions run elsewhere ----

const ORIGINS = { 'session': null, 'prompt-replay': 'replay', 'simulated': 'fixture' }
const timeOf = (value) => { const at = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isFinite(at) ? at : null }
const asList = (value) => Array.isArray(value) ? value : []

// Host files of a workflow project: how GUSTA was set up there, never part of a result.
const SETUP = ['.agents', '.claude', '.codex', '.gusta-lock.json', 'AGENTS.md', 'CLAUDE.md']
const SETTINGS = 'spec/SETTINGS.md'
const LOCAL_ONLY = { 'push': 'false', 'session-push': 'false', 'coord-push': 'false' }
export const settingsText = ({ policy, settings }) => `${['# SETTINGS', ...Object.entries({ ...settings, agents: policy.tools.join(','), ...LOCAL_ONLY })
  .map(([key, value]) => `- ${key}: ${value}`)].join('\n')}\n`

export function resultOf(project, trial, fileBytes) {
  if (trial.method !== 'workflow') return readFiles(project, fileBytes)
  const { [SETTINGS]: _, ...files } = readFiles(project, fileBytes, SETUP)
  return files
}
export function prepareProject(project, trial, plan, files) {
  writeProject(project, trial.method === 'workflow' ? { ...files, [SETTINGS]: settingsText(plan.workflow) } : files)
  git(project, ['init', '-q'])
  git(project, ['add', '-A'])
  git(project, ['-c', 'user.name=study', '-c', 'user.email=study@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Start'])
}

const USES_GUSTA = /(^|[^\w-])\$?\/?gusta(-[a-z]+)*(\.mjs)?($|[^\w-])/i
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return null } }

// What is missing before a kept session may count as the run its condition names.
function unverified(plan, trial, session, project) {
  if (!isObject(session)) return ['no session file']
  const missing = [], need = (held, reason) => { if (!held) missing.push(reason) }
  const start = timeOf(session.requestAt), finish = timeOf(session.completedAt)
  need(Object.hasOwn(ORIGINS, session.origin ?? ''), `origin must be ${Object.keys(ORIGINS).join(', ')}`)
  need(start !== null && finish !== null && finish >= start, 'no request and completion time of one clock')
  const sessions = asList(session.sessions), events = asList(session.events), tools = asList(session.tools)
  const roles = new Set(sessions.map((entry) => text(entry?.role)))
  need(sessions.length && !roles.has(null), 'role metadata is missing from the sessions')
  need(events.length && events.every((event) => text(event?.role)), 'no role events')
  need(events.every((event) => event?.at == null || timeOf(event.at) !== null), 'an event time is unreadable')
  need(tools.length && tools.every((tool) => text(tool?.role) && text(tool.name) && timeOf(tool.at) !== null), 'no tool records with role, name and time')
  const actors = [...events, ...tools].map((entry) => text(entry?.role)).filter((role) => role && role !== 'owner')
  need(actors.every((role) => roles.has(role)), 'a role acted without its own session entry')
  need(session.launches == null || (Number.isSafeInteger(session.launches) && session.launches >= sessions.length), 'fewer launches than sessions')
  if (session.origin !== 'session') return missing

  const gusta = tools.some((tool) => USES_GUSTA.test(`${tool?.name} ${typeof tool?.detail === 'string' ? tool.detail : JSON.stringify(tool?.detail ?? '')}`))
  const lock = read(path.join(project, '.gusta-lock.json'))
  need(!/\[remote /.test(read(path.join(project, '.git/config')) ?? ''), 'the project has a remote')
  if (trial.method === 'workflow') {
    let version = null
    try { version = JSON.parse(lock).packageVersion } catch { /* not installed */ }
    need(version === plan.kit.version, `GUSTA ${plan.kit.version} is not installed in the project`)
    need(gusta, 'no tool record of the installed GUSTA, so this may be a prompt replay')
    const settings = read(path.join(project, SETTINGS)) ?? ''
    need(Object.entries(LOCAL_ONLY).every(([key, value]) => new RegExp(`^- ${key}: ${value}\\b`, 'm').test(settings)), 'push, session-push and coord-push must stay off')
  } else {
    need(!gusta && lock === null, 'a direct session must not use GUSTA')
  }
  return missing
}

// Role sessions as a record holds them; one without a role cannot be recorded.
const sessionsOf = (kept, stage) => asList(kept?.sessions).filter((entry) => text(entry?.role)).map((entry) => ({ role: entry.role, stage, requested: entry.requested ?? null,
  dispatched: entry.dispatched ?? null, confirmed: entry.confirmed ?? null, usage: entry.usage ?? null, elapsedMs: entry.elapsedMs ?? null }))
const relative = (event, start) => event.at == null ? null : timeOf(event.at) - start

function unmeasured(plan, trial, source, reasons, sessions) {
  return validateRecord(plan, { ...unstartedRecord(plan, trial.key, { source, status: 'unmeasured', reason: `unverified: ${reasons.join('; ')}` }), calls: null, sessions,
    observations: { unverified: reasons } })
}
const sourceOf = (origins, live) => origins.map((origin) => ORIGINS[origin]).find(Boolean) ?? live

// kept: per stage { start: { files, indexMs }, session, project, after }. remaining: what the plan-wide
// bounds leave. Returns { record, snapshots }; snapshots is null when the run could not be verified.
export async function importTrial(plan, trial, caseData, kept, remaining = plan.bounds) {
  const source = sourceOf(kept.map((stage) => stage.session?.origin), trial.method)
  const reasons = kept.flatMap((stage, index) => unverified(plan, trial, stage.session, stage.project).map((reason) => `change ${index + 1}: ${reason}`))
  if (kept.length < 2) reasons.push('change 2: no session file')
  if (reasons.length) return { record: unmeasured(plan, trial, source, reasons, kept.flatMap((stage, index) => sessionsOf(stage.session, index + 1))), snapshots: null }
  // The clock stands still: the recorded times are the only ones.
  let now = 0, calls = 0, elapsedMs = 0, building = 0
  return runTrial(trial, caseData, { plan, source, clock: () => now,
    buildIndex: (files) => { now += kept[building++].start.indexMs; return indexOf(files) },
    async runStage({ stage }) {
      const { start, session, after } = kept[stage - 1]
      const from = timeOf(session.requestAt), took = timeOf(session.completedAt) - from
      calls += session.launches ?? asList(session.sessions).length
      elapsedMs += took
      const over = calls > remaining.calls ? 'call limit' : elapsedMs > remaining.elapsedMs ? 'time limit' : null
      return { sessions: sessionsOf(session, stage), launches: session.launches ?? null, elapsedMs: took, before: start.files, after,
        events: session.events.map((event) => ({ ...event, atMs: relative(event, from) })), ...(over ? { status: 'incomplete', reason: over } : {}) }
    } })
}

// A real conversation with a coordinator, whose messages carry the times of one clock.
export function importConversation(plan, trial, caseData, kept, remaining = plan.bounds) {
  if (plan.study !== 'coordination') fail('a conversation belongs to a coordination plan')
  const source = sourceOf([kept?.origin], 'live-coordination')
  const start = timeOf(kept?.requestAt), events = asList(kept?.events), sessions = sessionsOf(kept, 1)
  const reasons = [
    !Object.hasOwn(ORIGINS, kept?.origin ?? '') && `origin must be ${Object.keys(ORIGINS).join(', ')}`,
    start === null && 'no request time',
    !(asList(kept?.sessions).length && sessions.length === kept.sessions.length) && 'role metadata is missing from the sessions',
    !events.some((event) => event?.type === 'delivery') && 'no delivered message',
    events.some((event) => !text(event?.role) || (event.at != null && timeOf(event.at) === null)) && 'an event lacks its role or a readable time',
  ].filter(Boolean)
  if (reasons.length) return unmeasured(plan, trial, source, reasons, sessions)
  if (events.some((event) => event.type === 'owner-answer' && event.text !== caseData.ownerAnswer?.answer)) fail('a clarification supplies only the frozen owner fact')
  let messages = 0
  const said = events.map((event) => ({ type: event.type, stage: 1, atMs: relative(event, start), role: event.role, id: event.type === 'delivery' ? `m${++messages}` : null, text: event.text ?? null }))
  const recommendation = text(said.find((event) => event.type === 'recommendation')?.text)
  const { action = null, question = null, evidence = null, uncertainty = null, ownerDecision = null, scope = null, rationale = null } = kept.decision ?? {}
  const reviewed = said.some((event) => event.type === 'review-start')
  const status = kept.status ?? (recommendation ? 'completed' : 'incomplete')
  if (!STATUSES.includes(status)) fail('unknown status')
  const took = said.map((event) => event.atMs ?? 0).reduce((most, at) => Math.max(most, at), 0)
  const over = took > remaining.elapsedMs || (kept.launches ?? sessions.length) > remaining.calls
  return validateRecord(plan, { schemaVersion: SCHEMA_VERSION, plan: plan.id, key: trial.key, source, status: over ? 'incomplete' : status,
    reason: over ? 'above the plan bounds' : status === 'completed' ? null : text(kept.reason) ?? 'no recommendation', calls: kept.launches ?? null, sessions,
    events: [{ type: 'request', stage: 1, atMs: 0, role: null, id: null, text: caseData.request }, ...said],
    decision: { action, question, referral: trial.referral === 'prescribed' ? 'prescribed' : reviewed ? 'chosen' : null, evidence, recommendation, uncertainty, ownerDecision, scope },
    stages: [], observations: { measurement: 'live-chat', conclusion: { rationale }, ...(kept.review ? { review: { evidence: kept.review } } : {}) }, host: null, grade: null })
}
