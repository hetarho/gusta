import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop, unitWorkspace } from './helpers/unit-policy.mjs'
import { vibeLoop as realLoop } from '../src/vibe-loop.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { loopContinuation, objectiveBlockers, loopCommand, dueContinuation, lostContinuation, finishedSummary, LOOP_HINTS, LAUNCH_WAIT, CLEAN_ENDS } from '../src/loop-control.mjs'

// The stop receipt (continuation): what the conversation that launched a run does with its end.
const COMMAND = 'vibe loop --tag ab12 --json --deadline 2026-01-01T08:00:00.000Z --max-units 5'
const room = { remainingMs: 3600000, remainingUnits: 5, roomMs: 1800000, deadline: '2026-01-01T08:00:00.000Z', command: COMMAND, waitCommand: 'vibe loop --tag ab12 --json --wait-event finished' }
const stopped = (reason, extra = {}) => loopContinuation({ ...room, reason, blocking: [`ended: ${reason}`], ...extra })
// Nothing in a receipt or a hint hands the work to its reader.
const SELF = /\b(?:this|the existing|the same|your) (?:session|conversation|chat)\b|reconcile|continue within|이 세션|기존 세션|시작 대화에서/

// Every stop reason the host can end on (each `reason = '…'` of vibe-loop.mjs, the watcher's host-lost
// ), with the facts that decide between two kinds.
const TABLE = [
  ['no-work', { blocking: [] }, 'done', /^none: the requested scope is complete/],
  ['scope-done', { blocking: [] }, 'done', /report the result to the user/],
  ['final-window', { blocking: [] }, 'done', /report the result to the user/],
  ['max-units', { blocking: [], remainingUnits: 0 }, 'done', /report the result to the user/],
  ['no-work', { blocking: ['units: T002'] }, 'user', /objective not complete — units: T002/],
  ['final-window', { blocking: ['tasks-left: T002 T003'], roomMs: -1 }, 'user', /tasks-left: T002 T003/],
  ['max-units', { blocking: ['tasks-left: T002'], remainingUnits: 0 }, 'user', /tasks-left: T002/],
  ['failed', { rerunTasks: ['T004'], blocking: ['gate: repair T004'] }, 'run', /fresh unit for the queued repair T004/],
  ['gate-failed', { stopReason: 'stop-after-unit', rerunTasks: ['T004'] }, 'user', /--stop-after-unit/],
  ['gate-failed', { rerunTasks: ['T004'], blocking: ['integration: integration-failed'] }, 'run', /queued repair T004/],
  ['no-work', { rerunTasks: ['T004'], blocking: ['gate: repair T004'] }, 'run', /queued repair T004/],
  ['failed', { rerunTasks: ['T004'], blocking: ['gate: repair T004'], roomMs: 0 }, 'user', /no room for its unit/],
  ['max-units', { rerunTasks: ['T004'], blocking: ['gate: repair T004'], remainingUnits: 0 }, 'user', /unit budget leaves no room/],
  ['gate-failed', { gateRepair: { again: true }, integration: { reason: 'integration-failed', gate: { candidate: 'c0ffee' } }, blocking: ['integration: integration-failed'] }, 'user', /final gate failed and the closing ended without a landing on candidate c0ffee/],
  ['usage-limit', { limit: { resetAt: '2026-01-01T03:00:00.000Z', now: Date.parse('2026-01-01T04:00:00.000Z') } }, 'run', /usage limits have reset/],
  ['usage-limit', { limit: { resetAt: '2026-01-01T09:00:00.000Z', now: Date.parse('2026-01-01T04:00:00.000Z') } }, 'user', /usage limit until 2026-01-01T09:00:00\.000Z/],
  ['needs-sketch', {}, 'user', /\/gusta sketch/],
  ['needs-login', {}, 'user', /signs in \(gusta agents/],
  ['design', {}, 'user', /\/gusta design-mode/],
  ['parked-only', {}, 'user', /owner's decision in the inbox/],
  ['scope-blocked', { tasksLeft: ['T002'] }, 'user', /cannot start \(T002\)/],
  ['held-by-others', { heldByOthers: [{ task: 'T002', owner: 'bbbb', reason: 'files', file: 'a.js' }, { task: 'T003', owner: 'cccc', reason: 'reserved', lane: 'alpha' }, { task: 'T004', owner: 'cccc', reason: 'claimed', dep: 'T003' }] }, 'user', /T002: session bbbb holds a\.js; T003: session cccc reserved it \(lane alpha\); T004 needs T003: session cccc is working on it/],
  ['claim-unpublished', { unpublished: { reason: 'push-failed', error: 'protected branch' }, unreleased: { tag: 'ab12', lanes: ['alpha'], tasks: ['T002'], reason: 'push-failed', command: 'vibe beat --tag ab12 --end' } }, 'user', /did not take the coordination branch \(push-failed: protected branch\).*still shows session ab12 holding lane alpha T002.*vibe beat --tag ab12 --end/],
  ['external-wait', {}, 'user', /outside the session is still running/],
  ['land-conflict', { landConflict: { conflicts: ['src/a.js'] } }, 'user', /conflict with the session branch \(src\/a\.js\) and one merge unit did not resolve/],
  ['secret-leak', {}, 'user', /secret value/],
  ['session-failures', { rerunTasks: ['T004'], error: 'unit crashed' }, 'user', /two units in a row failed \(unit crashed\)/],
  ['no-progress', { rerunTasks: ['T004'] }, 'user', /changed nothing/],
  ['explore-no-time', {}, 'user', /whole timebox/],
  ['spec-repair-unavailable', {}, 'user', /another session holds/],
  ['stop-file', { rerunTasks: ['T004'] }, 'user', /stopped on request \(--stop\)/],
  ['stop-after-unit', {}, 'user', /--stop-after-unit/],
  ['signal', {}, 'user', /interrupted by a signal/],
  ['signal', { signal: 'SIGINT' }, 'user', /interrupted by a signal/],
  ['signal', { signal: 'SIGTERM' }, 'run', /goes on where it stopped/],
  ['signal', { signal: 'SIGTERM', roomMs: 0 }, 'user', /interrupted by a signal/],
  ['signal', { signal: 'SIGTERM', remainingMs: 0 }, 'user', /interrupted by a signal/],
  ['signal', { signal: 'SIGTERM', remainingUnits: 0 }, 'user', /interrupted by a signal/],
  ['signal', { signal: 'SIGTERM', secretLeak: true }, 'user', /^report to the user/],
  // The owner's stop came first: a restart after it starts nothing.
  ['stop-file', { signal: 'SIGTERM' }, 'user', /stopped on request/],
  ['cancelled', {}, 'user', /was cancelled/],
  ['max-hours', { remainingMs: 0, rerunTasks: ['T004'] }, 'user', /reached its deadline/],
  ['operational-error', {}, 'user', /could not keep its own records/],
  ['host-lost', {}, 'user', /ended without closing the run: vibe loop --recover-metadata closes its record and puts the committed work on the remote/],
  ['session-moved', {}, 'user', /another device went on with the session/],
  ['integration-waiting', { integration: { reason: 'waiting-agent', gate: { candidate: 'c0ffee' } } }, 'user', /required acceptance nobody has observed on candidate c0ffee/],
  ['integration-waiting', { integration: { reason: 'integration-owned' } }, 'user', /vibe status/],
  ['integration-waiting', { integration: { reason: 'remote-unreachable', branch: 'gusta-session-start-ab12' } }, 'user', /remote did not answer.*gusta-session-start-ab12 of this device/],
  ['integration-waiting', { integration: { reason: 'conflict', from: 'refs/heads/main-next', conflicts: ['a.txt'] } }, 'user', /conflicts with refs\/heads\/main-next \(a\.txt\)/],
  ['no-work', { integration: { ok: true, merged: 'abc', nextAction: 'The work is on main-next. late@there still work.' }, blocking: [] }, 'done', /Not on land yet: The work is on main-next\. late@there/],
  ['integration-waiting', { integration: { reason: 'land-unset' } }, 'user', /\/gusta init/],
  ['integration-waiting', { integration: { reason: 'integration-failed', gate: { candidate: 'c0ffee' }, failure: { summary: 'cancelled' } } }, 'user', /final gate failed on candidate c0ffee \(cancelled\)/],
  ['failed', { error: 'push refused' }, 'user', /the run failed \(push refused\)/],
  ['some-new-reason', {}, 'user', /stopped \(some-new-reason\)/],
]

test('every stop reason is one of done, run or user: run carries the exact command, user names what to report', () => {
  for (const [reason, facts, kind, next] of TABLE) {
    const receipt = stopped(reason, facts), label = `${reason} ${JSON.stringify(facts)}`
    assert.equal(receipt.kind, kind, label)
    assert.match(receipt.next, next, label)
    assert.equal(receipt.objectiveComplete, kind === 'done', label)
    assert.equal(receipt.command, kind === 'run' ? COMMAND : undefined, label)
    if (kind === 'user') assert.match(receipt.next, /^report to the user: /, label)
    assert.doesNotMatch(receipt.next, SELF, label)
    // The fields a reader had before the kind are still there.
    assert.deepEqual([receipt.reason, receipt.deadline, receipt.remainingUnits, receipt.recoverable, receipt.hardStop].map((value) => typeof value), ['string', 'string', 'number', 'boolean', 'boolean'], label)
  }
  // The table names every reason the host assigns.
  const named = new Set(TABLE.map(([reason]) => reason))
  return readFile(new URL('../src/vibe-loop.mjs', import.meta.url), 'utf8').then((source) => {
    for (const [, reason] of source.matchAll(/reason = '([a-z-]+)'/g)) assert.ok(named.has(reason), `stop reason ${reason} has no row`)
    for (const reason of ['parked-only', 'scope-done', 'scope-blocked', 'external-wait', 'no-work', 'needs-sketch', 'signal', 'operational-error', 'cancelled']) assert.ok(named.has(reason) && source.includes(`'${reason}'`), reason)
  })
})

test('a running host answers run with its wait line; a lost host and a pre-run stop answer user', () => {
  const running = loopContinuation({ ...room, running: true, reason: null, blocking: ['running'] })
  assert.deepEqual([running.kind, running.command], ['run', 'vibe loop --tag ab12 --json --wait-event finished'])
  assert.match(running.next, /never sleep-and-poll/)
  const lost = lostContinuation({ deadline: new Date(Date.now() + 3600000).toISOString(), limits: { maxUnits: 5 }, units: 2, continuation: { ...running, pendingRepairTasks: ['T004'] } })
  assert.deepEqual([lost.kind, lost.reason, lost.command, lost.remainingUnits, lost.pendingRepairTasks], ['user', 'host-lost', undefined, 3, ['T004']])
  // A run with no command to give is the owner's to start again, never a bare "run".
  assert.equal(loopContinuation({ ...room, command: null, reason: 'failed', rerunTasks: ['T004'], blocking: ['gate'] }).kind, 'user')
})

test('a usage-limit receipt becomes its rerun once the reset has passed, while a unit still fits', () => {
  const limit = { resetAt: '2026-01-01T05:00:00.000Z', now: Date.parse('2026-01-01T04:00:00.000Z'), latestStart: '2026-01-01T07:00:00.000Z' }
  const before = stopped('usage-limit', { limit })
  assert.deepEqual([before.kind, before.command, before.after], ['user', undefined, { at: limit.resetAt, until: limit.latestStart, command: COMMAND }])
  assert.equal(dueContinuation(before, Date.parse('2026-01-01T04:30:00.000Z')), before)
  const due = dueContinuation(before, Date.parse('2026-01-01T05:00:01.000Z'))
  assert.deepEqual([due.kind, due.command, due.after], ['run', COMMAND, undefined])
  assert.equal(dueContinuation(before, Date.parse('2026-01-01T07:30:00.000Z')).kind, 'user')
  // A reset past the last moment a unit may start has no rerun inside this run's budget.
  assert.equal(stopped('usage-limit', { limit: { ...limit, resetAt: '2026-01-01T07:30:00.000Z' } }).after, undefined)
})

test('a review without a verdict names the run command while another run can review, else the owner', () => {
  const facts = { openReviews: ['T001'], reviewAgain: true, blocking: ['reviews: T001 not-run'] }
  for (const reason of ['scope-done', 'parked-only']) {
    const next = stopped(reason, facts)
    assert.deepEqual([next.kind, next.command, next.blocking], ['run', COMMAND, facts.blocking]); assert.match(next.next, /T001/)
  }
  for (const [reason, more] of [['scope-done', { reviewAgain: false }], ['final-window', { roomMs: 0 }], ['max-units', { remainingUnits: 0 }]]) {
    const next = stopped(reason, { ...facts, ...more })
    assert.deepEqual([next.kind, next.command], ['user', undefined], reason); assert.match(next.next, /T001.*--review.*vibe inbox/)
  }
  // A stop for another reason keeps its own words.
  assert.doesNotMatch(stopped('needs-login', facts).next, /T001/)
})

test('the objective is complete only with evidence for every term; an unreadable fact counts against it', () => {
  const clean = { running: false, ended: 'no-work', closed: true, error: null, operationalErrors: 0, tasksLeft: [], untasked: false, unsettled: [], gate: { failedCommit: null, pendingRepairTasks: [] },
    integration: { ok: true, landed: 'abc' }, specErrors: 0, ci: { ok: true, outcome: 'success' }, externalWaits: [], secretLeak: false, agentChecks: [], reviews: [] }
  assert.deepEqual(objectiveBlockers(clean), [])
  assert.deepEqual(objectiveBlockers({ ...clean, integration: null, ci: null }), [], 'a run that changed nothing submits nothing')
  const merged = { ok: true, reason: 'merged', merged: 'abc', branch: 'main-next', verified: false, working: [{ tag: 'late', host: 'there' }] }
  assert.deepEqual(objectiveBlockers({ ...clean, integration: merged, ci: null }), [], 'a session that is not last is complete after its last merge')
  assert.deepEqual(finishedSummary({ status: 'stopped', reason: 'no-work', integration: merged }).merged, { branch: 'main-next', commit: 'abc', working: ['late@there'] })
  for (const ended of CLEAN_ENDS) assert.deepEqual(objectiveBlockers({ ...clean, ended }), [])
  const cases = [
    [{ running: true }, 'running'], [{ ended: 'parked-only' }, 'ended: parked-only'], [{ ended: null }, 'ended: unknown'], [{ closed: false }, 'not-closed'],
    [{ error: 'boom' }, 'error: boom'], [{ operationalErrors: 2 }, 'operational-errors: 2'], [{ tasksLeft: ['T002'] }, 'tasks-left: T002'], [{ tasksLeft: null }, 'tasks-unknown'],
    [{ parked: ['T002'] }, 'parked: T002'], [{ untasked: true }, 'untasked'], [{ untasked: null }, 'untasked-unknown'], [{ unsettled: ['T001'] }, 'units: T001'],
    [{ gate: { failedCommit: 'abcdef0123456789', pendingRepairTasks: [] } }, 'gate: failed on abcdef012345'], [{ gate: { failedCommit: null, pendingRepairTasks: ['T004'] } }, 'gate: repair T004'],
    [{ integration: { ok: false, waiting: true, reason: 'waiting-agent' } }, 'integration: waiting-agent'], [{ integration: { ok: true, pending: true, reason: 'land-unset' } }, 'integration: land-unset'],
    [{ integration: { ok: true, verified: false } }, 'integration: not verified'],
    [{ specErrors: 1 }, 'spec: 1 error(s)'], [{ specErrors: null }, 'spec-unknown'], [{ ci: { ok: false, outcome: 'failure' } }, 'ci: failure'], [{ ci: { ok: true, outcome: 'unchecked' } }, 'ci: unchecked'],
    [{ ci: { ok: false, outcome: 'pending' } }, 'ci: pending'], [{ externalWaits: ['T003'] }, 'external-wait: T003'], [{ secretLeak: true }, 'secret-leak'],
    [{ agentChecks: ['T001-AC1'] }, 'agent-checks: T001-AC1'], [{ reviews: ['T001 not-run'] }, 'reviews: T001 not-run'],
  ]
  for (const [fact, blocker] of cases) assert.deepEqual(objectiveBlockers({ ...clean, ...fact }), [blocker])
  assert.ok(objectiveBlockers({}).length >= 5, 'no facts, no claim')
})

test('the loop line repeats the run\'s choices as the CLI spells them, quoted for a shell', () => {
  assert.equal(loopCommand({ tag: 'ab12' }), 'vibe loop --tag ab12 --json')
  assert.equal(loopCommand({ tag: 'ab12', targetRoot: '/tmp/my app', provider: 'codex', maxHours: 2, tasks: ['T001', 'T002'], verify: ['npm test', 'npm run lint'], allowTool: ['Bash(make *)'], notifyCommand: "say 'done'", pushEachUnit: false, requestFile: 'request.md', dryRun: true, detach: true, json: true, env: { A: '1' } }),
    "vibe loop --tag ab12 --json --target '/tmp/my app' --provider codex --max-hours 2 --tasks T001,T002 --notify-command 'say '\\''done'\\''' --request-file request.md --allow-tool 'Bash(make *)' --verify 'npm test' --verify 'npm run lint' --no-push-each-unit")
  assert.equal(loopCommand({ tag: 'ab12', effort: 'high', review: 'all', reviewerEffort: 'medium' }), 'vibe loop --tag ab12 --json --effort high --review all --reviewer-effort medium')
  assert.equal(loopCommand({ tag: 'ab12', maxHours: 8, requestFile: 'request.md' }, { maxHours: undefined, deadline: '2026-01-01T08:00:00.000Z', requestFile: undefined, tasks: ['T005'] }), 'vibe loop --tag ab12 --json --deadline 2026-01-01T08:00:00.000Z --tasks T005')
  assert.match(LAUNCH_WAIT, /background tool that notifies on exit.*otherwise as one blocking call.*never sleep-and-poll/)
})

test('no hint hands the work to its reader, and the finished notice carries the receipt\'s verdict', () => {
  for (const [reason, hint] of Object.entries(LOOP_HINTS)) assert.doesNotMatch(hint, SELF, reason)
  for (const reason of ['design', 'land-conflict', 'gate-failed', 'gate-failed-again', 'needs-sketch']) assert.ok(LOOP_HINTS[reason], reason)
  assert.match(LOOP_HINTS.design, /\/gusta design-mode/)
  assert.match(LOOP_HINTS['land-conflict'], /병합 단위 세션/); assert.doesNotMatch(LOOP_HINTS['land-conflict'], /worktree에서|merge해/)
  const done = finishedSummary({ status: 'stopped', reason: 'no-work', continuation: stopped('no-work', { blocking: [] }) })
  assert.deepEqual([done.objectiveComplete, done.continuation.kind], [true, 'done'])
  assert.equal(finishedSummary({ status: 'stopped', reason: 'parked-only', continuation: stopped('parked-only') }).objectiveComplete, false)
})

const passed = async () => ({ ok: true, checks: [] })
const opts = (root, extra = {}) => ({ targetRoot: root, tag: 'rc01', provider: 'codex', maxUnits: 6, ...extra })
async function complete(root, id) {
  await archiveTask(root, id)
  await writeFile(path.join(root, `${id}.js`), `// ${id}\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', `complete ${id}`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
}

test('a run that finishes its queue and closes cleanly ends done; one that leaves tasks ends user; while running it says wait', async (t) => {
  const { root } = await fixture(t, 2)
  let during
  const limited = await vibeLoop(opts(root, { maxUnits: 1 }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => { during = await vibeLoop({ targetRoot: root, tag: 'rc01', status: true }); return complete(root, job.brief.taskId) } })
  assert.deepEqual([during.continuation.kind, during.continuation.objectiveComplete], ['run', false])
  assert.equal(during.continuation.command, `vibe loop --tag rc01 --json --target ${root} --wait-event finished --run ${during.runId}`)
  assert.deepEqual([limited.reason, limited.objectiveComplete, limited.continuation.kind, limited.continuation.command], ['max-units', false, 'user', undefined])
  assert.deepEqual(limited.continuation.blocking, ['tasks-left: T002'])
  assert.match(limited.continuation.next, /^report to the user: .*tasks-left: T002/)
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }), execute: async (options, job) => complete(root, job.brief.taskId) })
  assert.deepEqual([result.reason, result.objectiveComplete, result.continuation.objectiveComplete, result.continuation.kind, result.continuation.command, result.continuation.blocking], ['no-work', true, true, 'done', undefined, undefined])
  assert.equal(result.continuation.next, 'none: the requested scope is complete — report the result to the user')
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.equal(manifest.objectiveComplete, true)
  assert.deepEqual(manifest.continuation, result.continuation)
  const terminal = JSON.parse(await readFile(result.notification.terminalEvent, 'utf8'))
  assert.deepEqual([terminal.objectiveComplete, terminal.continuation], [true, result.continuation])
  // The status of the finished run reads the same receipt.
  assert.equal((await vibeLoop({ targetRoot: root, tag: 'rc01', status: true })).continuation.kind, 'done')
  const late = await vibeLoop({ targetRoot: root, tag: 'rc01', run: result.runId, waitEvent: 'finished', waitMs: 0 })
  assert.deepEqual([late.ended, late.objectiveComplete, late.continuation], [true, true, result.continuation])
  const waited = await vibeLoop({ targetRoot: root, tag: 'rc01', run: result.runId, after: 0, waitEvent: 'finished', waitMs: 0 })
  assert.deepEqual([waited.event.type, waited.objectiveComplete, waited.continuation], ['finished', true, result.continuation])
})

test('a run that a termination signal ended names the command that goes on; SIGINT, --stop and no time left stay with the owner', async (t) => {
  const end = async (tag, stop, extra = {}) => {
    const { root } = await fixture(t)
    const result = await vibeLoop({ targetRoot: root, tag, provider: 'claude', maxUnits: 5, ...extra }, { preflight: async () => ({ ok: true, checks: [] }),
      execute: async () => { await stop(root); return { exitCode: 1, stopped: null, result: null } } })
    return { result, record: JSON.parse(await readFile(result.manifest, 'utf8')) }
  }
  // The newest listener is the run's own. The test runner has one too, which a real signal would reach.
  const signal = (name) => async () => { process.listeners(name).at(-1)(name) }
  const { result: cut, record } = await end('cut01', signal('SIGTERM'))
  assert.deepEqual([cut.reason, cut.signal, record.reason, record.signal], ['signal', 'SIGTERM', 'signal', 'SIGTERM'])
  const { kind, command, recoverable, hardStop, objectiveComplete, deadline } = cut.continuation
  assert.deepEqual([kind, recoverable, hardStop, objectiveComplete], ['run', true, false, false])
  assert.match(command, new RegExp(`^vibe loop --tag cut01 --json .*--provider claude .*--deadline ${deadline}`))
  assert.deepEqual([record.continuation.command, cut.finishedSummary.continuation.command, record.rerun], [command, command, undefined])

  const { result: keyboard } = await end('cut02', signal('SIGINT'))
  assert.deepEqual([keyboard.reason, keyboard.signal, keyboard.continuation.kind, keyboard.continuation.hardStop], ['signal', 'SIGINT', 'user', true])
  const { result: asked } = await end('cut03', async (root) => { await vibeLoop({ targetRoot: root, tag: 'cut03', stop: true }); await new Promise((resolve) => setTimeout(resolve, 1150)); await signal('SIGTERM')() })
  assert.deepEqual([asked.reason, asked.signal, asked.continuation.kind], ['stop-file', undefined, 'user'])
  let now = Date.now()
  const { root } = await fixture(t)
  const late = await vibeLoop({ targetRoot: root, tag: 'cut04', provider: 'claude', maxUnits: 5, maxHours: 2 }, { preflight: async () => ({ ok: true, checks: [] }), now: () => now,
    execute: async () => { await signal('SIGTERM')(); now += 2 * 3600000 - 1000; return { exitCode: 1, stopped: null, result: null } } })
  assert.deepEqual([late.reason, late.continuation.kind], ['signal', 'user'])
})

test('a unit that parks its task leaves the run for the owner, never done', async (t) => {
  const { root } = await fixture(t, 1)
  const result = await vibeLoop(opts(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => ({ exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'parked', pushed: false, next: '' } }) })
  assert.deepEqual([result.objectiveComplete, result.continuation.kind], [false, 'user'])
  assert.ok(result.continuation.blocking.some((line) => /^(tasks-left|units): T001/.test(line)), JSON.stringify(result.continuation))
})

test('a CI failure at the close queues its repair and ends run; the command reruns inside the same budget and ends done', async (t) => {
  const { root } = await fixture(t, 1)
  let units = 0, ci = 0
  const deps = { prepareWorkspace: unitWorkspace, preflight: passed, catalog: async () => null, execute: async (options, job) => { units++; return complete(root, job.brief.taskId) },
    integration: async () => { const head = await git(root, 'rev-parse', 'HEAD'); return { ok: true, verified: true, landed: head, pushed: head, target: 'main', gate: { candidate: head, base: head } } },
    ci: async () => ++ci === 1 ? { ok: false, outcome: 'failure', runUrl: 'https://example.test/run/1', jobs: [{ name: 'unit', conclusion: 'failure' }] } : { ok: true, outcome: 'success' } }
  const first = await realLoop(opts(root, { maxHours: 4 }), deps)
  assert.deepEqual([first.reason, first.objectiveComplete, first.continuation.kind, first.continuation.pendingRepairTasks], ['failed', false, 'run', ['T002']])
  assert.match(first.continuation.next, /fresh unit for the queued repair T002/)
  assert.equal(first.continuation.command, `vibe loop --tag rc01 --json --target ${root} --provider codex --max-units 5 --deadline ${first.deadline}`)
  // The command as the CLI would parse it: the same deadline, the units left, no new budget.
  const second = await realLoop(opts(root, { maxUnits: 5, deadline: first.deadline }), deps)
  assert.deepEqual([units, second.reason, second.objectiveComplete, second.continuation.kind, second.deadline], [2, 'no-work', true, 'done', first.deadline])
})

test('a request that is planned is not planned again: the rerun line names its tasks instead of the request file', async (t) => {
  const { root, temporary } = await fixture(t, 0)
  const request = path.join(temporary, 'request.md')
  await writeFile(request, 'Add a greeting.\n')
  let ci = 0
  const state = path.join(root, 'spec/STATE.md')
  const plan = async () => {
    await writeFile(path.join(root, 'spec/tasks/T001.greeting.md'), '# T001 Greeting\n> st:todo | ssot:- | base:ARCH@1 | dep:-\n\n## goal\nGreet.\n\n## acceptance\n- [ ] Greets.\n\n## impl notes\n- none\n\n## result\n')
    await writeFile(state, (await readFile(state, 'utf8')).replace(/(## tasks\n[\s\S]*?)(?=\n## |$)/, (section) => `${section.trimEnd()}\n| T001 | Greeting | ARCH | - | todo |\n`))
    await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'plan request')
    return { exitCode: 0, result: { kind: 'planning', id: '-', outcome: 'completed', pushed: false, next: '' } }
  }
  const first = await realLoop(opts(root, { requestFile: request, maxHours: 4 }), { prepareWorkspace: unitWorkspace, preflight: passed, catalog: async () => null,
    execute: async (options, job) => job.recovery?.reason === 'request' ? plan() : complete(root, job.brief.taskId),
    integration: async () => { const head = await git(root, 'rev-parse', 'HEAD'); return { ok: true, verified: true, landed: head, pushed: head, target: 'main', gate: { candidate: head, base: head } } },
    ci: async () => ++ci === 1 ? { ok: false, outcome: 'failure', jobs: [] } : { ok: true, outcome: 'success' } })
  assert.equal(first.continuation.kind, 'run', JSON.stringify(first.continuation))
  assert.doesNotMatch(first.continuation.command, /--request-file/)
  assert.match(first.continuation.command, / --tasks T002$/, 'the open repair is the scope; the finished task is not listed')
})

test('dry-run gives the exact CLI launch line, preserving scope, repeated options and quoting', async (t) => {
  const { root } = await fixture(t, 2)
  const plan = await realLoop(opts(root, { tasks: ['T001', 'T002'], dryRun: true, json: true, detach: true, maxHours: 3, verify: ['npm test', 'npm run lint'], pushEachUnit: false }), {
    prepareWorkspace: () => assert.fail('no workspace'), execute: () => assert.fail('no unit'), catalog: async () => null,
  })
  assert.deepEqual(plan.launch, { command: `vibe loop --tag rc01 --json --target ${root} --provider codex --max-units 6 --max-hours 3 --tasks T001,T002 --verify 'npm test' --verify 'npm run lint' --no-push-each-unit`, wait: LAUNCH_WAIT })
})

test('a request whose planning unit never fit in the work window is incomplete even with an empty queue', async (t) => {
  const { root, temporary } = await fixture(t, 0)
  const requestFile = path.join(temporary, 'request.md')
  await writeFile(requestFile, 'Plan a greeting.\n')
  const result = await vibeLoop(opts(root, { requestFile, maxHours: 0.1, finalReserveHours: 0 }), { preflight: passed, execute: () => assert.fail('no room to plan'), check: passed, push: passed })
  assert.deepEqual([result.reason, result.objectiveComplete, result.continuation.kind], ['final-window', false, 'user'])
  assert.ok(result.continuation.blocking.includes('untasked'))
})

test('a scoped run can finish when work outside the scope remains', async (t) => {
  const { root } = await fixture(t, 2)
  const result = await vibeLoop(opts(root, { tasks: ['T001'] }), { preflight: passed, execute: async (options, job) => complete(root, job.brief.taskId), check: passed, push: passed })
  assert.deepEqual([result.units, result.reason, result.objectiveComplete, result.continuation.kind], [1, 'scope-done', true, 'done'])
})
