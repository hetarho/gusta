import { readFile, writeFile, mkdir, rename, rm, readdir, appendFile, open } from 'node:fs/promises'
import { openSync, writeFileSync, closeSync, readFileSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { sections, tableRows, INBOX_LINE, TASK_ID } from './spec-format.mjs'

export const processAlive = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}
export async function readJSON(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
export async function atomicJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try { await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); await rename(temporary, file) }
  finally { await rm(temporary, { force: true }) }
}

// Short control transactions serialize stale-owner reclamation with acquisition.
// Synchronous creation+write avoids exposing an empty lock to another JS turn.
export async function controlTransaction(lock, run) {
  const guard = `${lock}.control`, arbiter = `${lock}.arbiter`
  await mkdir(path.dirname(lock), { recursive: true })
  let acquired = false
  for (let attempt = 0; attempt < 100; attempt++) {
    let fd
    try {
      fd = openSync(arbiter, 'wx', 0o600)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      await new Promise((resolve) => setTimeout(resolve, 20))
      continue
    }
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() }))
      let owner = null
      try { owner = JSON.parse(readFileSync(guard, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (owner?.host === os.hostname() && !processAlive(owner.pid)) { unlinkSync(guard); owner = null }
      if (!owner) {
        const guardFD = openSync(guard, 'wx', 0o600)
        try { writeFileSync(guardFD, JSON.stringify({ pid: process.pid, host: os.hostname() })) } finally { closeSync(guardFD) }
        acquired = true
      }
    } finally { closeSync(fd); unlinkSync(arbiter) }
    if (acquired) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (!acquired) throw new SkillPackageError('loop control transaction is busy; preserve abandoned control records for inspection', [guard, arbiter])
  try { return await run() } finally { await rm(guard, { force: true }) }
}

export async function acquireLoop(lock, owner) {
  return controlTransaction(lock, async () => {
    const previous = await readJSON(lock)
    if (previous && (previous.host !== os.hostname() || processAlive(previous.pid))) throw new SkillPackageError('이 checkout에서 vibe loop가 실행 중입니다.', [JSON.stringify(previous)])
    await atomicJSON(lock, owner)
    return previous
  })
}
export async function bindLoopDirectory(directory, root) {
  await controlTransaction(path.join(directory, 'tag'), async () => {
    const file = path.join(directory, 'binding.json')
    const binding = await readJSON(file), state = await readJSON(path.join(directory, 'loop.json'))
    const existing = binding?.cwd ?? state?.cwd
    if (existing && existing !== root) throw new SkillPackageError('이 tag는 다른 checkout 소유입니다.', [existing])
    await atomicJSON(file, { cwd: root })
  })
}
export async function releaseLoop(lock, runId) {
  await controlTransaction(lock, async () => { if ((await readJSON(lock))?.runId === runId) await rm(lock, { force: true }) })
}

// Events that reach the owner, by level: failure (something broke) · attention (a judgment waits) ·
// info (the run ended, nothing waits). `finished` carries its own level. No per-unit or heartbeat notice.
export const NOTIFY_LEVELS = { failed: 'failure', 'host-lost': 'failure', 'heartbeat-stale': 'failure', 'metadata-error': 'failure', 'supervisor-error': 'failure', 'needs-judgment': 'attention', 'integration-attention': 'attention', 'secret-leak': 'attention', finished: 'info' }
export const NOTIFY_CAP = 10
// What the owner does next after a stop reason that only a person can resolve (report, notice, result).
// needs-sketch: nothing runnable while untasked SSOT deltas, reviews or ideation remain.
// needs-init: SETTINGS agents is undecided, so the CLI has no AI tool to route units to.
// usage-limit: every allowed tool is at a usage limit past the work window (the run names tools and
// reset times in its own hint). needs-login: the tools left failed sign-in.
export const LOOP_HINTS = { 'needs-sketch': '/gusta-sketch로 태스크까지 만든 뒤 다시 실행하세요', 'needs-init': '/gusta-init으로 쓸 AI 목록(SETTINGS agents)을 정한 뒤 다시 실행하세요',
  'usage-limit': 'AI 도구 사용량 한도 — 리셋 시각 뒤 다시 실행하세요', 'needs-login': 'agents의 도구에 로그인한 뒤(gusta agents로 확인) 다시 실행하세요',
  'secret-leak': '단위가 secret 값을 저장소에 썼습니다 — 그 작업은 이 기기의 로컬 ref로 떼어 두었고 아무것도 내보내지 않았습니다. 보고서의 secret leak 줄을 확인하세요',
  'integration-waiting': '공동 반영이 끝나지 않았습니다 — 보고서 next의 landing waits(이유·명령)나 vibe status의 attention을 확인하세요',
  'external-wait': '세션 밖에서 도는 작업을 기다리는 태스크가 남았습니다 — 끝난 뒤 다시 실행하면 완료 조건을 확인해 이어서 합니다',
  'land-conflict': '그사이 land에 반영된 변경과 충돌합니다 — 이 세션 worktree에서 landConflict.land를 merge해 충돌을 풀고 커밋한 뒤(rebase 금지) 다시 실행하세요' }
export const loopHint = (reason) => LOOP_HINTS[reason] ?? null

// A hook is a bridge candidate, not proof that a person (or the parent chat) received anything.
export const notificationCapability = (directory, command) => ({ transport: command ? 'command' : 'local-file', hookConfigured: Boolean(command),
  userDelivery: command ? 'unconfirmed' : 'unavailable', externalDelivered: false,
  directory: path.join(directory, 'notifications'), terminalEvent: path.join(directory, 'terminal-event.json') })

export function loopDeadline(value) {
  if (typeof value !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) throw new SkillPackageError('--deadline에는 시간대가 포함된 ISO 날짜·시간이 필요합니다.')
  return Date.parse(value)
}

export function requestedLoopConfig(options) {
  const requested = {}
  if (options.pushEachUnit !== undefined) {
    if (typeof options.pushEachUnit !== 'boolean') throw new SkillPackageError('push-each-unit은 boolean이어야 합니다.')
    requested.pushEachUnit = options.pushEachUnit
  }
  if (options.deadline !== undefined) requested.deadline = new Date(loopDeadline(options.deadline)).toISOString()
  if (options.finalReserveHours !== undefined) {
    const hours = Number(options.finalReserveHours)
    if (!Number.isFinite(hours) || hours < 0) throw new SkillPackageError('final-reserve-hours: 0 이상의 값이 필요합니다.')
    requested.finalReserveHours = hours
  }
  if (!Object.keys(requested).length) throw new SkillPackageError('--configure에는 --deadline, --final-reserve-hours 또는 --[no-]push-each-unit이 필요합니다.')
  return requested
}

// What a unit left for the owner to judge, from before/after views `{ inbox, state }`: inbox is the
// owner's inbox lines (the coordination branch's, merged with the section a STATE that has not
// moved it still carries), state the STATE text. Items are the decided/parked lines it added, the
// open decisions ([?] count per SSOT row of STATE) it added, and a task it reported parked without
// an inbox line. With an empty `before` it is everything awaiting judgment now.
// foreign: task IDs another session owns; a line about those only came from that session meanwhile.
export function judgmentItems(before = {}, after = {}, result = null, { foreign = new Set() } = {}) {
  const inbox = (view) => (view?.inbox ?? []).map((line) => line.trim().match(INBOX_LINE)).filter((entry) => entry && !['suggest', 'waiting'].includes(entry[2]))
  const seen = new Set(inbox(before).map(([line]) => line))
  const others = (refs) => refs.some((ref) => TASK_ID.test(ref)) && refs.filter((ref) => TASK_ID.test(ref)).every((ref) => foreign.has(ref))
  const items = inbox(after).filter(([line, , , refs]) => !seen.has(line) && !others(refs.split(/\s+/)))
    .map(([, , kind, refs, text]) => ({ kind, refs: refs.split(/\s+/), text: text.length > 80 ? `${text.slice(0, 79)}…` : text }))
  const open = (view) => new Map(tableRows(sections(view?.state ?? '').get('ssot')).map(([id, , , , count]) => [id, Number(count) || 0]))
  const was = open(before)
  for (const [id, count] of open(after)) if (count > (was.get(id) ?? 0)) items.push({ kind: 'open', refs: [id], count: count - (was.get(id) ?? 0) })
  const id = result?.outcome === 'parked' && result.id && result.id !== '-' ? result.id : null
  if (id && !items.some((item) => item.kind === 'parked' && item.refs.includes(id))) items.push({ kind: 'parked', refs: [id] })
  return items
}
// Tasks another session owns: its claim in STATE (doing@<date>.<tag>), its live row on the
// coordination branch, or its finished copy waiting to land.
export function foreignTasks(stateText, coordination = {}, tag) {
  const owned = new Set()
  for (const row of tableRows(sections(stateText ?? '').get('tasks'))) {
    const claim = String(row[4] ?? '').match(/^doing@\d{6}\.([A-Za-z0-9]{2,8})$/)
    if (claim && claim[1] !== tag) owned.add(row[0])
  }
  for (const row of coordination.active ?? []) if (row.tag !== tag && TASK_ID.test(row.doing ?? '')) owned.add(row.doing)
  for (const entry of coordination.unlanded ?? []) if (entry.tag !== tag && TASK_ID.test(entry.id ?? '')) owned.add(entry.id)
  return owned
}
const capped = (items) => ({ count: items.length, items: items.slice(0, NOTIFY_CAP), more: Math.max(0, items.length - NOTIFY_CAP) })

// The one end-of-run notice: outcome, what waits for the owner, and whether the work went out.
// state: the closing manifest (status, reason, error, units, publication) with report=null when absent.
// now: what waits for the owner at the end, `{ inbox, state }` as judgmentItems reads it.
export function finishedSummary(state, now = {}) {
  const waiting = judgmentItems({}, now), status = state.status ?? 'failed', last = state.publication
  const push = last?.pushed ? { pushed: true, commit: last.pushed, target: last.target ?? null }
    : { pushed: false, reason: last?.reason ?? (last?.landed ? 'local' : status === 'stopped' ? 'not-attempted' : status), ...(last?.landed ? { landed: last.landed, target: last.target ?? null } : {}) }
  const ciUnchecked = (state.batches ?? []).filter((entry) => entry.ci?.outcome === 'unchecked').map((entry) => ({ commit: entry.ci.commit ?? null, url: entry.ci.checkUrl ?? null }))
  const hint = state.hint ?? loopHint(state.reason)
  return { level: status === 'failed' ? 'failure' : waiting.length || ciUnchecked.length || hint ? 'attention' : 'info', status, reason: state.reason ?? null, ...(hint ? { hint } : {}), ...(state.error ? { error: state.error } : {}),
    units: state.units ?? 0, judgment: capped(waiting), parked: waiting.filter((item) => item.kind === 'parked').length, push, ...(ciUnchecked.length ? { ciUnchecked } : {}), report: state.report ?? null,
    ...(state.measurement ? { measurement: state.measurement } : {}),
    ...(state.gate ? { verification: state.gate } : {}), ...(state.continuation ? { objectiveComplete: false, continuation: state.continuation } : {}),
    ...(state.deadline ? { deadline: state.deadline, workDeadline: state.workDeadline, reserve: state.reserve } : {}) }
}
export const judgmentNotice = (unit, task, items) => ({ unit, task: task ?? null, ...capped(items) })

// At most one finished notice per run: the host on its way out, or the supervisor for a lost host.
// A write that fails before the outbox record exists releases the claim, so a later close can retry;
// once the record exists the hook may have run, and the claim stays.
export async function finishedEvent(directory, state, detail) {
  const claim = path.join(directory, `finished-${state.runId}.claim`), id = randomUUID()
  try { await (await open(claim, 'wx', 0o600)).close() }
  catch (error) { if (error.code === 'EEXIST') return null; throw error }
  try { return await loopEvent(directory, state, 'finished', detail, { id }) }
  catch (error) {
    if (await readJSON(path.join(directory, 'notifications', `${id}.json`)).catch(() => null) === null) await rm(claim, { force: true })
    throw error
  }
}

export async function loopEvent(directory, state, type, detail = {}, { id = randomUUID() } = {}) {
  const level = NOTIFY_LEVELS[type]
  const event = { schemaVersion: 1, id, runId: state.runId, tag: state.tag, at: new Date().toISOString(), type, ...(level ? { level } : {}), ...detail }
  await appendFile(path.join(directory, 'events.jsonl'), `${JSON.stringify(event)}\n`, { mode: 0o600 })
  // This local, durable outbox is the notification transport. No external delivery is claimed.
  if (level) {
    const receiptPath = path.join(directory, 'notifications', `${event.id}.json`)
    let receipt = { ...event, transport: state.notifyCommand ? 'command' : 'local-file', delivery: state.notifyCommand ? 'pending' : 'recorded-locally', deliveredToHook: false, externalDelivered: false }
    await atomicJSON(receiptPath, receipt)
    const summary = type === 'needs-judgment' ? `${detail.count} item(s)` : type === 'finished' ? `${detail.status} (${detail.reason})${detail.hint ? ` — ${detail.hint}` : ''}` : type === 'secret-leak' ? `${detail.task ?? `unit ${detail.unit}`} wrote ${(detail.secrets ?? []).join(', ') || 'a secret value'}${detail.ref ? `, set aside at ${detail.ref}` : ''}` : detail.error ?? detail.reason ?? ''
    process.stderr.write(`vibe loop ${state.tag}: ${type}: ${summary} (${directory})\n`)
    if (state.notifyCommand) {
      const log = await open(path.join(directory, 'notification.log'), 'a', 0o600)
      try {
        const acknowledged = await new Promise((resolve) => {
          const child = spawn(state.notifyCommand, { shell: true, cwd: state.cwd ?? directory, detached: process.platform !== 'win32', stdio: ['pipe', log.fd, log.fd] })
          let timedOut = false
          const timer = setTimeout(() => {
            timedOut = true
            try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL') } catch {}
          }, 10000)
          child.once('error', () => { clearTimeout(timer); resolve(false) })
          child.once('close', (code) => { clearTimeout(timer); resolve(code === 0 && !timedOut) })
          child.stdin.on('error', () => {})
          child.stdin.end(`${JSON.stringify(event)}\n`)
        })
        receipt = { ...receipt, delivery: acknowledged ? 'hook-acknowledged' : 'failed', deliveredToHook: acknowledged, attemptedAt: new Date().toISOString() }
      } finally { await log.close() }
      await atomicJSON(receiptPath, receipt)
    }
    if (type === 'finished') await atomicJSON(path.join(directory, 'terminal-event.json'), { ...receipt, receipt: receiptPath })
  }
  return event
}

export async function inspectLoop(directory, root) {
  let state = await readJSON(path.join(directory, 'loop.json'))
  if (!state) throw new SkillPackageError('loop 상태가 없습니다.', [directory])
  const terminal = await readJSON(path.join(directory, 'terminal.json'))
  if (terminal?.runId === state.runId) state = { ...state, ...terminal }
  if (state.cwd !== root) throw new SkillPackageError('이 tag는 다른 checkout 소유입니다.', [state.cwd])
  let health = state.running ? 'running' : 'stopped'
  if (state.running) {
    if (state.host && state.host !== os.hostname()) health = 'unknown-host'
    else if (!processAlive(state.pid)) health = 'host-lost'
    else if (!(Date.now() - Date.parse(state.heartbeatAt ?? state.startedAt) <= 60000)) health = 'heartbeat-stale'
  }
  const requests = await readRequests(directory, state.runId)
  if (['running', 'heartbeat-stale'].includes(health) && state.supervisor?.pid && !processAlive(state.supervisor.pid)) health = 'supervisor-lost'
  const requestedConfig = requests.filter((request) => request.status === 'pending' && request.type === 'configure').at(-1)?.requested ?? state.requestedConfig
  const terminalEvent = await readJSON(path.join(directory, 'terminal-event.json'))
  const delivery = terminalEvent && terminalEvent.runId === state.runId ? { delivery: terminalEvent.delivery, deliveredToHook: terminalEvent.deliveredToHook, receipt: terminalEvent.receipt } : {}
  return { ...state, requestedConfig, health, running: health === 'host-lost' ? false : state.running, requests, ok: !['host-lost', 'heartbeat-stale', 'unknown-host', 'supervisor-lost'].includes(health) && state.status !== 'failed' && !state.error && !(state.operationalErrors?.length), notification: { ...notificationCapability(directory, state.notifyCommand), ...delivery } }
}
export async function readRequests(directory, runId) {
  const dir = path.join(directory, 'requests')
  const names = await readdir(dir).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
  const requests = []
  for (const name of names.filter((name) => name.endsWith('.json')).sort()) {
    const request = await readJSON(path.join(dir, name))
    if (request?.runId === runId) requests.push(request)
  }
  return requests
}
export const requestPath = (directory, request) => path.join(directory, 'requests', `${request.id}.json`)

// vibe loop --tag <tag> --wait-event unit-finished,needs-judgment,finished [--after <cursor>] [--run <runId>] [--wait-ms]:
// the CLI (not a model) blocks until the run records one of these events after the cursor, ends, or
// the wait runs out. A host leaves it in the background and reports one line each time it returns,
// then waits again from the returned cursor. Only one run's events count: --run, else the run
// loop.json names now; an earlier run of the same tag is passed over (a restart waits for its own).
// A unit's judgment rides on its unit-finished line, so a host waiting for both reports that unit once.
// A run started in the background a moment ago may not have written loop.json yet (or still names
// the run before it): without --run, the wait gives it START_GRACE_MS to appear.
export const WAIT_EVENTS = { 'unit-finished': ['unit-finished'], 'needs-judgment': ['needs-judgment', 'integration-attention'], finished: ['finished', 'stopped'], failed: ['failed'] }
export const START_GRACE_MS = 120000
export async function waitLoopEvent(directory, root, options, { sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), pollMs = 1000, graceMs = START_GRACE_MS } = {}) {
  const wanted = String(options.waitEvent).split(/[\s,|]+/).filter(Boolean)
  const unknown = wanted.filter((name) => !Object.hasOwn(WAIT_EVENTS, name))
  if (!wanted.length || unknown.length) throw new SkillPackageError(`--wait-event는 ${Object.keys(WAIT_EVENTS).join('|')} 중에서 쉼표로 고릅니다.`, unknown)
  const types = new Set(wanted.flatMap((name) => WAIT_EVENTS[name]))
  const waitMs = Number(options.waitMs ?? 3300000)
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new SkillPackageError('--wait-ms에는 0 이상의 값이 필요합니다.')
  const file = path.join(directory, 'events.jsonl')
  const lines = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  let cursor = options.after === undefined ? (await lines()).length : Number(options.after)
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new SkillPackageError('--after에는 이전 응답의 cursor가 필요합니다.')
  if (options.run !== undefined && (typeof options.run !== 'string' || !options.run.trim())) throw new SkillPackageError('--run에는 loop 시작 출력의 runId가 필요합니다.')
  const until = Date.now() + waitMs, starting = Math.min(until, Date.now() + graceMs)
  const initial = options.run === undefined ? (await readJSON(path.join(directory, 'loop.json')))?.runId ?? null : undefined
  const view = (state, run, extra) => ({ schemaVersion: 1, ok: true, cursor, runId: run, running: state.runId === run && Boolean(state.running), phase: state.runId === run ? state.phase ?? null : null, units: state.runId === run ? state.units ?? 0 : 0, reason: state.runId === run ? state.reason ?? null : null, report: state.report ?? null, ...extra })
  for (;;) {
    if (Date.now() < starting && !(await readJSON(path.join(directory, 'loop.json')))) { await sleep(Math.min(pollMs, Math.max(1, starting - Date.now()))); continue }
    // Lines before the state: a run writes loop.json before its first event, so every line read here
    // belongs to a run the state already names (or an earlier one), never one it does not know yet.
    const all = await lines()
    const state = await inspectLoop(directory, root)
    const run = options.run ?? state.runId
    for (let index = cursor; index < all.length; index++) {
      let event
      try { event = JSON.parse(all[index]) } catch { continue }
      if (event.runId !== run || !types.has(event.type) || (event.type === 'needs-judgment' && types.has('unit-finished'))) continue
      cursor = index + 1
      const { schemaVersion, id, runId, tag, ...detail } = event
      return view(state.runId === run ? await inspectLoop(directory, root) : state, run, { event: detail })
    }
    cursor = all.length
    // A named run loop.json does not name has ended when it recorded its stop; until then it has not
    // started yet (loop.json still names the run before it), and is waited for.
    const ended = state.runId === run ? !state.running : all.some((line) => line.includes(`"runId":${JSON.stringify(run)}`) && line.includes('"type":"stopped"'))
    // The run named when the wait began has ended: a new one may be starting in the background.
    const awaitingStart = Date.now() < starting && options.run === undefined && state.runId === initial
    if (ended && !awaitingStart) return view(state, run, { event: null, ended: true })
    if (Date.now() >= until) return view(state, run, { event: null, timedOut: true })
    await sleep(Math.min(pollMs, Math.max(1, until - Date.now())))
  }
}

export async function requestControl(directory, root, options) {
  const waitMs = Number(options.waitMs ?? 0)
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new SkillPackageError('--wait-ms에는 0 이상의 값이 필요합니다.')
  if (options.status) return inspectLoop(directory, root)
  const request = await controlTransaction(path.join(directory, 'requests-control'), async () => {
    const state = await inspectLoop(directory, root)
    if (state.controlVersion !== 1 || !state.runId) throw new SkillPackageError('이 호스트는 실행 중 제어를 지원하지 않습니다. 기존 실행을 보존하고 다음 명시적 실행부터 새 버전을 사용하세요.')
    if (!state.running || state.health !== 'running') throw new SkillPackageError('실행 중인 건강한 loop에만 요청할 수 있습니다.', [state.health])
    const type = options.stopAfterUnit ? 'stop-after-unit' : 'configure'
    const requested = type === 'configure' ? requestedLoopConfig(options) : null
    if (state.host !== os.hostname()) throw new SkillPackageError('동일 호스트의 loop에만 제어 요청을 적용합니다.')
    if (requested?.deadline && loopDeadline(requested.deadline) <= Date.now()) throw new SkillPackageError('--deadline은 미래여야 합니다.')
    const sequence = Math.max(0, ...state.requests.map((request) => request.sequence ?? 0)) + 1
    const request = { schemaVersion: 1, id: `${String(sequence).padStart(8, '0')}-${randomUUID()}`, sequence, runId: state.runId, type, requestedAt: new Date().toISOString(), status: 'pending', ...(requested ? { requested } : {}) }
    await atomicJSON(requestPath(directory, request), request)
    return request
  })
  const until = Date.now() + waitMs
  let receipt = request
  while (receipt.status === 'pending' && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, until - Date.now())))
    receipt = await readJSON(requestPath(directory, request))
    const current = await inspectLoop(directory, root)
    if (!current.running) break
  }
  return { schemaVersion: 1, ok: !['cancelled', 'failed'].includes(receipt.status), runId: request.runId, request: receipt, applied: receipt.status === 'applied', effectiveAt: 'unit-boundary', receipt: requestPath(directory, request) }
}

// The owner's inbox of a checkout as its clone has it now (nothing is fetched): the coordination
// branch's lines plus a STATE section not moved yet. Loaded on demand — the vibe commands import
// this module. A checkout that cannot be read has no lines to report.
async function checkoutInbox(root) {
  if (!root) return []
  try {
    const { vibeStatus } = await import('./vibe.mjs')
    return ((await vibeStatus({ targetRoot: root, section: 'inbox', fetch: false })).inbox ?? []).map((entry) => entry.line)
  } catch { return [] }
}

// Independent process: observes a host, never restarts a worker or clears a stop request.
// inbox(root) → inbox lines, for the finished notice of a lost host.
export async function watchLoop(directory, runId, { intervalMs = 1000, inbox = checkoutInbox } = {}) {
  await atomicJSON(path.join(directory, `supervisor-${runId}.json`), { runId, pid: process.pid, ready: true })
  let warned = false
  for (;;) {
    const state = await readJSON(path.join(directory, 'loop.json'))
    if (!state || state.runId !== runId || !state.running) return
    if ((await readJSON(path.join(directory, 'terminal.json')))?.runId === runId) return
    if (state.host !== os.hostname()) throw new Error('supervisor host mismatch')
    if (!processAlive(state.pid)) {
      const stopped = await controlTransaction(path.join(directory, 'requests-control'), () => controlTransaction(path.join(directory, 'state'), async () => {
        const current = await readJSON(path.join(directory, 'loop.json'))
        if (current?.runId !== runId || !current.running) return null
        const stopped = { ...current, running: false, status: 'failed', reason: 'host-lost', error: 'loop host exited without finalization', endedAt: new Date().toISOString() }
        for (const request of await readRequests(directory, runId)) if (request.status === 'pending') await atomicJSON(requestPath(directory, request), { ...request, status: 'cancelled', reason: 'host-lost' })
        await atomicJSON(path.join(directory, 'loop.json'), stopped)
        return stopped
      }))
      if (stopped) {
        await loopEvent(directory, stopped, 'host-lost', { error: stopped.error })
        // The lost host cannot close its run: the supervisor sends the one finished notice.
        const read = (file) => stopped.cwd && file ? readFile(path.join(stopped.cwd, file), 'utf8').catch(() => null) : null
        const report = await read(stopped.report) === null ? null : stopped.report
        await finishedEvent(directory, stopped, finishedSummary({ ...stopped, report }, { inbox: await inbox(stopped.cwd), state: await read('spec/STATE.md') ?? '' }))
      }
      return
    }
    if (!warned && Date.now() - Date.parse(state.heartbeatAt) > 60000) { warned = true; await loopEvent(directory, state, 'heartbeat-stale') }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
export async function startLoopMonitor(directory, runId) {
  const log = await open(path.join(directory, 'supervisor.log'), 'a', 0o600)
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/gusta-vibe-watch.mjs', import.meta.url)), directory, runId], { detached: true, stdio: ['ignore', log.fd, log.fd] })
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    child.unref()
    const until = Date.now() + 5000
    while (Date.now() < until) {
      if ((await readJSON(path.join(directory, `supervisor-${runId}.json`)))?.ready) return { pid: child.pid, ready: true, log: path.join(directory, 'supervisor.log') }
      if (child.exitCode !== null) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('independent supervisor did not acknowledge readiness')
  } finally { await log.close() }
}
