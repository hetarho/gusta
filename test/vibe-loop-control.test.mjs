import test from 'node:test'
import { vibeLoop, vibePush } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir, realpath, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { createInterface } from 'node:readline'
import os from 'node:os'
import path from 'node:path'
import { fixture, git, execute, archiveTask, runEnd } from './helpers/vibe-fixture.mjs'

import { atomicJSON, readJSON, watchLoop, acquireLoop, controlTransaction, releaseLoop, loopEvent, judgmentItems, foreignTasks, finishedSummary, finishedEvent, tellEnd, waitLoopEvent, processAlive } from '../src/loop-control.mjs'
import { appendInbox } from '../src/state-doc.mjs'
import { projectId } from '../src/web-contract.mjs'
import { readSessions } from '../src/coord-doc.mjs'

import { vibeInbox } from '../src/vibe-inbox.mjs'
import { said } from './helpers/inbox.mjs'

const options = (root) => ({ targetRoot: root, tag: 'ctrl01', provider: 'codex', maxUnits: 3 })
const passed = async () => ({ ok: true, checks: [] })
const receipt = { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'completed', pushed: false, next: 'implementation' } }
// What the summary of a run says about a unit that changed code and recorded no check of its own.
const NO_CHECK = 'task check T001: changed files outside spec/ with no task check besides the declared command'
// A report as an older version writes it: lint still reads its skeleton.
const oldReport = (name, line) => `---\ngusta-kind: report\n---\n# REPORT ${name}\n> mode:autopilot | host:old | from:2026-11-01T00:00Z | to:- | push:-\n\n## done\n- ${line}\n\n## decided\n\n## parked\n\n## checks\n\n## next\n- -\n`
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`
// A real notification hook: appends each stdin payload as one JSONL line.
async function hook(temporary) {
  const handler = path.join(temporary, 'notify-append.cjs'), received = path.join(temporary, 'notified.jsonl')
  await writeFile(handler, `let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>require('node:fs').appendFileSync(process.argv[2],input.trim()+'\\n'));`)
  return { command: [process.execPath, handler, received].map(shellQuote).join(' '), received: async () => (await readFile(received, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line)) }
}
// Successful unit fixtures close their selected task; verification mutations change code only.
async function code(root, n = 1, { close = true } = {}) {
  const done = structuredClone(receipt)
  if (close) {
    const name = (await readdir(path.join(root, 'spec/tasks'))).find((name) => /^T\d+\..*\.md$/.test(name))
    if (name) { done.result.id = name.split('.')[0]; await archiveTask(root, done.result.id) }
  }
  await writeFile(path.join(root, 'app.js'), `// unit ${n}\n`)
  await git(root, 'add', 'app.js', ...(close ? ['spec'] : []))
  await git(root, 'commit', '-q', '-m', `unit ${n}`)
  return done
}

test('a run that fails preflight names no report: it wrote none', async (t) => {
  const { root } = await fixture(t)
  const result = await vibeLoop(options(root), { preflight: async () => ({ ok: false, checks: [{ name: 'worker-probe', ok: false, detail: 'no agent answered' }] }), execute: () => assert.fail('no unit after a failed preflight') })
  assert.equal(result.ok, false); assert.match(result.error, /preflight/)
  assert.equal(result.report, null)
  assert.deepEqual((await readdir(path.join(root, 'spec/reports')).catch(() => [])).filter((name) => name.endsWith('-ctrl01.md')), [])
})

test('immediate cancellation after a successful unit never runs closing verification or dirties the tree', async (t) => {
  const { root } = await fixture(t)
  let checks = 0
  const result = await vibeLoop(options(root), { preflight: passed,
    execute: async () => {
      const done = await code(root)
      await vibeLoop({ targetRoot: root, tag: 'ctrl01', stop: true })
      await pause(1150)
      return done
    },
    check: async ({ signal }) => { checks++; if (signal.aborted) throw new Error('heavy check stopped'); return { ok: true } },
  })
  assert.equal(result.reason, 'stop-file', result.error)
  assert.equal(result.ok, true, result.error)
  assert.equal(checks, 0)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  const { record, checks: open } = await runEnd(result)
  assert.equal(record.reason, 'stop-file')
  assert.ok(open.includes('final gate node --version: not run (stop-file)'), JSON.stringify(open))
})

test('unit completion -> saved run record -> configuration acknowledgement -> exactly one next unit in the same host', async (t) => {
  const { root } = await fixture(t)
  const stateFile = path.join(root, 'spec/STATE.md')
  // Publication is a branch-strategy setting: land on main and push it.
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- push: true\n'); await git(root, 'add', 'spec/SETTINGS.md')
  await git(root, 'commit', '-qam', 'publication configuration')
  const seen = [], order = []; let request, originalStart, originalDeadline, pushedSHA, verifiedSHA, ciSHA
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed,
    execute: async (config, job, directory, limits) => {
      const n = seen.length + 1; seen.push({ pid: process.pid, config: config.pushEachUnit, deadline: limits.deadline })
      if (n === 1) {
        const queued = await vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit: true })
        request = queued.receipt
        assert.equal(queued.applied, false)
        const status = await vibeLoop({ targetRoot: root, tag: 'ctrl01', status: true })
        assert.deepEqual(status.requestedConfig, { pushEachUnit: true }); assert.deepEqual(status.appliedConfig, { pushEachUnit: false })
        originalStart = status.startedAt; originalDeadline = status.deadline
        assert.equal(limits.signal.aborted, false)
        const done = await code(root, n)
        order.push('completed')
        return done
      }
      assert.equal(await git(root, 'status', '--porcelain'), '')
      const ack = await readJSON(request)
      assert.equal(ack.status, 'applied'); assert.equal(ack.afterUnit, 1)
      assert.equal(config.pushEachUnit, true); assert.equal(limits.signal.aborted, false)
      const status = await vibeLoop({ targetRoot: root, tag: 'ctrl01', status: true })
      assert.equal(status.startedAt, originalStart); assert.equal(status.deadline, originalDeadline)
      assert.deepEqual(status.dispatches.map(({ outcome }) => outcome), ['completed'])
      order.push('next')
      return code(root, n)
    },
    sync: async () => ({ ok: true }),
    check: async ({ signal }) => { assert.equal(signal.aborted, false); verifiedSHA = await git(root, 'rev-parse', 'HEAD'); order.push('verify'); return { ok: true } },
    push: async (config) => {
      assert.equal(config.verifiedCommit, verifiedSHA)
      assert.equal(await git(root, 'diff', '--name-only', verifiedSHA, 'HEAD', '--', 'app.js'), '')
      pushedSHA = await git(root, 'rev-parse', 'HEAD'); order.push('push'); return { ok: true, pushed: pushedSHA }
    },
    ci: async ({ commit }) => { ciSHA = commit; order.push('ci'); return { ok: true, outcome: 'success', commit } },
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.units, 2)
  assert.deepEqual(seen.map((entry) => entry.config), [false, true])
  assert.equal(new Set(seen.map((entry) => entry.pid)).size, 1)
  assert.equal(new Set(seen.map((entry) => entry.deadline)).size, 1)
  assert.deepEqual(order.slice(0, 5), ['completed', 'verify', 'push', 'ci', 'next'])
  assert.ok(ciSHA); assert.equal(await git(root, 'diff', '--name-only', ciSHA, pushedSHA, '--', 'app.js'), '')
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

// A unit that reported completed yet left changes behind used to stop the run on a dirty tree (and
// every restart). They are kept aside whatever the outcome: never committed or published, never lost.
for (const file of ['app.js', 'spec/ssot/ARCH.md', 'spec/tasks/T002.example.md', 'spec/STATE.md', 'owner-notes.txt']) {
  test(`unknown changes after a completed unit are kept as its snapshot, never published, and the run goes on: ${file}`, async (t) => {
    const { root } = await fixture(t)
    let calls = 0, expected
    const pushed = []
    const result = await vibeLoop(options(root), { preflight: passed, check: async () => ({ ok: true }),
      execute: async () => {
        if (++calls > 1) return code(root, calls)
        await code(root)
        expected = (await readFile(path.join(root, file), 'utf8').catch(() => '')) + '\nuser content must survive\n'
        await writeFile(path.join(root, file), expected)
        return structuredClone(receipt)
      }, push: async () => { pushed.push(await git(root, 'rev-parse', 'HEAD')); return { ok: true, pushed: null } },
    })
    assert.equal(result.ok, true, result.error); assert.equal(calls, 3)
    assert.equal(await git(root, 'status', '--porcelain'), '')
    const [ref] = (await git(root, 'for-each-ref', '--format=%(refname)', 'refs/gusta/units')).split('\n')
    assert.equal(await git(root, 'show', `${ref}:${file}`), expected.trim())
    for (const commit of [...pushed, 'HEAD']) assert.doesNotMatch(await git(root, 'show', `${commit}:${file}`).catch(() => ''), /user content must survive/)
    assert.deepEqual((await runEnd(result)).record.snapshots.map((entry) => [entry.ref, entry.task, entry.fileCount]), [[ref, 'T001', 1]])
  })
}

test('graceful stop finishes the current unit and final validation without aborting either, and persists the user stop', async (t) => {
  const { root } = await fixture(t)
  let calls = 0, checks = 0, request
  const result = await vibeLoop(options(root), { preflight: passed,
    execute: async (config, job, directory, { signal }) => {
      calls++
      request = await vibeLoop({ targetRoot: root, tag: 'ctrl01', stopAfterUnit: true })
      assert.equal(signal.aborted, false)
      await pause(1050)
      assert.equal(signal.aborted, false)
      return code(root)
    },
    check: async ({ signal }) => { checks++; await pause(1100); assert.equal(signal.aborted, false); return { ok: true } },
    push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'stop-after-unit')
  assert.equal(calls, 1); assert.equal(checks, 1)
  assert.equal((await readJSON(request.receipt)).status, 'applied')
  await vibeLoop({ targetRoot: root, tag: 'ctrl01', recoverMetadata: true })
  const stopped = await vibeLoop(options(root), { execute: () => assert.fail('user stop must persist'), preflight: () => assert.fail('stop before preflight') })
  assert.equal(stopped.reason, 'stop-file')
})

test('a transient session-beat failure is retried and starts each unit once', async (t) => {
  const { root } = await fixture(t)
  let injected = false, calls = 0
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed,
    // session-beat: the release of the session row on the coordination branch, when the run closes.
    fault: async (name) => { if (calls === 2 && name === 'session-beat' && !injected) { injected = true; throw new Error('injected session-beat') } },
    execute: async () => code(root, ++calls), check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, true, result.error); assert.equal(calls, 2)
  assert.equal(injected, true)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.deepEqual(readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).active, [])
})

for (const point of ['config-before-apply', 'config-after-apply']) test(`failure at ${point} leaves accurate configuration/receipt, releases ownership and never launches a duplicate`, async (t) => {
  const { root } = await fixture(t)
  let calls = 0, request
  const result = await vibeLoop(options(root), { preflight: passed,
    fault: async (name) => { if (name === point) throw new Error(`injected ${point}`) },
    execute: async () => { calls++; request = await vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit: true }); return code(root) },
    push: () => assert.fail('failed transition cannot publish'),
  })
  assert.equal(result.ok, false); assert.equal(calls, 1); assert.match(result.error, new RegExp(point))
  const ack = await readJSON(request.receipt), state = await readJSON(result.manifest)
  assert.equal(ack.status, point === 'config-after-apply' ? 'applied' : 'cancelled')
  assert.equal(state.appliedConfig.pushEachUnit, point === 'config-after-apply')
  assert.equal(state.running, false); assert.equal(state.units, 1)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  await assert.rejects(readFile(path.join(root, '.git/gusta-vibe-loop.lock')), { code: 'ENOENT' })
})

test('exhausted metadata retries record a distinct operational error; explicit recovery releases the session and commits nothing', async (t) => {
  const { root } = await fixture(t)
  let calls = 0
  const result = await vibeLoop({ ...options(root), maxUnits: 1 }, { preflight: passed,
    fault: async (name) => { if (calls && name === 'session-beat') throw new Error('beat unavailable') },
    execute: async () => { calls++; return code(root) }, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, false); assert.equal(calls, 1)
  assert.ok(result.operationalErrors.some((entry) => entry.operation === 'active-end'))
  const directory = path.dirname(result.manifest)
  const notifications = await readdir(path.join(directory, 'notifications'))
  assert.ok(notifications.length)
  const notification = await readJSON(path.join(directory, 'notifications', notifications[0]))
  assert.equal(notification.externalDelivered, false); assert.equal(notification.delivery, 'recorded-locally')
  await writeFile(path.join(root, 'owner-notes.txt'), 'preserve me\n')
  const head = await git(root, 'rev-parse', 'HEAD')
  const recovered = await vibeLoop({ targetRoot: root, tag: 'ctrl01', recoverMetadata: true })
  assert.equal(recovered.implementationRestarted, false)
  assert.deepEqual([await git(root, 'status', '--porcelain'), await git(root, 'rev-parse', 'HEAD')], ['?? owner-notes.txt', head])
  // The host's session row is gone from the coordination branch; STATE never held one.
  assert.deepEqual(readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).active, [])
  assert.doesNotMatch(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /^## active\b/m)
})

test('cancellation while validation runs records cancelled separately from failed validation', async (t) => {
  const { root } = await fixture(t)
  const result = await vibeLoop({ ...options(root), maxUnits: 1 }, { preflight: passed,
    execute: () => code(root),
    check: async ({ signal }) => {
      assert.equal(signal.aborted, false)
      await vibeLoop({ targetRoot: root, tag: 'ctrl01', stop: true })
      await pause(1150)
      return { ok: false, log: 'fake interrupted check' }
    }, push: () => assert.fail('cancelled validation cannot publish'),
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'stop-file')
  assert.deepEqual((await runEnd(result)).checks, ['node --version: cancelled (log fake interrupted check)', NO_CHECK])
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('configuration and metadata retries preserve elapsed time and unit limits', async (t) => {
  const { root } = await fixture(t)
  let now = Date.now(), calls = 0
  const start = now
  const result = await vibeLoop({ ...options(root), maxHours: 1, maxUnits: 10 }, { preflight: passed, now: () => now,
    execute: async () => { calls++; now += 31 * 60000; await vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit: calls === 1 }); return code(root, calls) },
    check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.reason, 'max-hours'); assert.equal(calls, 2)
  const state = await readJSON(result.manifest)
  assert.equal(Date.parse(state.startedAt), start); assert.equal(Date.parse(state.deadline), start + 3600000)
})

test('independent supervisor observes an actually killed isolated host and emits durable failure; it never restarts a worker', async (t) => {
  const { root, temporary } = await fixture(t)
  const helper = path.join(temporary, 'host.mjs'), notify = await hook(temporary)
  const module = new URL('./helpers/unit-policy.mjs', import.meta.url).href
  await writeFile(helper, `import {vibeLoop} from ${JSON.stringify(module)}; await vibeLoop(${JSON.stringify({ ...options(root), notifyCommand: notify.command })}, {preflight:async()=>({ok:true,checks:[]}), execute:async()=>new Promise(()=>{})});`)
  const child = spawn(process.execPath, [helper], { stdio: 'ignore' })
  t.after(() => { try { child.kill('SIGKILL') } catch {} })
  const directory = path.join(root, '.git/gusta/v1/loops/ctrl01'), manifest = path.join(directory, 'loop.json')
  let state
  for (let n = 0; n < 200; n++) { state = await readJSON(manifest); if (state?.status === 'unit') break; await pause(25) }
  assert.equal(state.status, 'unit'); assert.equal(state.supervisor.ready, true)
  const requested = await vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit: true })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL'); await exited
  for (let n = 0; n < 150; n++) { state = await readJSON(manifest); if (!state.running) break; await pause(25) }
  assert.equal(state.running, false); assert.equal(state.reason, 'host-lost'); assert.equal(state.units, 0)
  assert.equal((await readJSON(requested.receipt)).status, 'cancelled')
  // The supervisor stops the manifest first and appends the event right after; under load that gap is visible.
  let events = '', notices = []
  for (let n = 0; n < 400; n++) {
    events = await readFile(path.join(directory, 'events.jsonl'), 'utf8')
    notices = await notify.received()
    if (notices.some((notice) => notice.type === 'finished') && (await readJSON(path.join(directory, 'terminal-event.json')))?.deliveredToHook) break
    await pause(25)
  }
  assert.match(events, /host-lost/)
  // The lost host cannot close its run: the supervisor sends host-lost, then the one finished summary.
  assert.deepEqual(notices.map(({ type, level }) => [type, level]), [['host-lost', 'failure'], ['finished', 'failure']])
  const finished = notices[1]
  assert.equal(finished.status, 'failed'); assert.equal(finished.reason, 'host-lost'); assert.equal(finished.units, 0)
  assert.deepEqual(finished.push, { pushed: false, reason: 'failed' }); assert.equal('report' in finished, false)
  assert.deepEqual([finished.finished, finished.inbox, finished.leftParked], [[], { decided: 0, parked: 0, suggest: 0, waiting: 0 }, []]); assert.match(finished.next, /--recover-metadata/)
  assert.equal((await readdir(path.join(directory, 'notifications'))).filter((name) => name.endsWith('.json')).length, 2)
  // The killed host could not release its session row: it is still on the coordination branch
  // (holding the task its unit was on) until the explicit recovery lets go.
  assert.deepEqual(readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).active.map((row) => `${row.tag} ${row.mode} ${row.doing}`), ['ctrl01 autopilot T001'])
  const result = await vibeLoop({ targetRoot: root, tag: 'ctrl01', recoverMetadata: true })
  assert.equal(result.implementationRestarted, false)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal((await readJSON(manifest)).units, 0)
  assert.deepEqual(readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).active, [])
})

test('a host that vanished in a restart of the machine leaves the command that goes on, and the next run needs no repair', async (t) => {
  const { root } = await fixture(t)
  const file = path.join(root, '.git/gusta/v1/loops/ctrl01/loop.json'), lock = path.join(root, '.git/gusta-vibe-loop.lock')
  // A real record and lock of a unit under way, put back after the run closed: what a lost host leaves.
  let left, held
  const run = await vibeLoop({ ...options(root), maxUnits: 4 }, { preflight: passed, execute: async () => {
    left = JSON.parse(await readFile(file, 'utf8')); held = await readFile(lock, 'utf8')
    await vibeLoop({ targetRoot: root, tag: 'ctrl01', stop: true })
    await pause(1150)
    return { exitCode: 1, stopped: 'stop-file', result: null }
  } })
  assert.equal(run.reason, 'stop-file')
  await rm(path.join(path.dirname(file), 'STOP'))
  assert.deepEqual([left.running, left.openUnit.task], [true, 'T001'])
  // A restart ends the supervisor too. This one looks once a second, and would take the record put back below for its own run.
  const { pid: watcher } = await readJSON(path.join(path.dirname(file), `supervisor-${left.runId}.json`))
  for (let waited = 0; processAlive(watcher); waited += 50) { assert.ok(waited < 20000, 'the supervisor of the closed run ends'); await pause(50) }
  await writeFile(path.join(root, 'app.js'), '// half of T001\n')
  await writeFile(lock, held)
  // This process has the pid of the lost host, as another one can after a restart.
  await atomicJSON(file, { ...left, supervisor: null, heartbeatAt: new Date().toISOString() })
  const status = (after, extra = {}) => vibeLoop({ targetRoot: root, tag: 'ctrl01', status: true, ...extra }, { bootedAt: () => Date.now() + after })
  const bytes = await readFile(file, 'utf8')
  const lost = await status(60000)
  assert.deepEqual([lost.health, lost.running, lost.continuation.kind, lost.continuation.recoverable, lost.continuation.hardStop], ['host-lost', false, 'run', true, false])
  assert.equal(lost.continuation.command, left.rerun.command)
  assert.match(lost.continuation.command, /^vibe loop --tag ctrl01 --json .*--provider codex --max-units 4 --deadline /)
  assert.equal(await readFile(file, 'utf8'), bytes)
  // Within the tolerance, and with the machine up all along, the live pid counts.
  for (const after of [2000, -3600000]) assert.equal((await status(after)).health, 'running')
  // The host is gone and the machine did not restart: the owner's. So is a restart after the deadline.
  const gone = spawn(process.execPath, ['-e', '']); await new Promise((resolve) => gone.once('exit', resolve))
  await atomicJSON(file, { ...JSON.parse(bytes), pid: gone.pid })
  const crashed = await status(-3600000)
  assert.deepEqual([crashed.health, crashed.continuation.kind, crashed.continuation.command], ['host-lost', 'user', undefined])
  await atomicJSON(file, { ...JSON.parse(bytes), deadline: new Date(Date.now() - 1000).toISOString() })
  assert.equal((await status(60000)).continuation.kind, 'user')

  await writeFile(file, bytes)
  const jobs = []
  const next = await vibeLoop({ ...options(root), maxUnits: 1 }, { preflight: passed, bootedAt: () => Date.now() + 60000, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (config, job) => { jobs.push(job); return code(root) } })
  assert.equal(next.ok, true, next.error)
  assert.deepEqual([jobs.length, jobs[0].brief.taskId, jobs[0].recovery.cause, jobs[0].recovery.snapshot.files], [1, 'T001', 'signal', ['app.js']])
  const events = (await readFile(path.join(path.dirname(file), 'events.jsonl'), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  assert.deepEqual(events.filter((event) => event.restarted).map(({ type, runId, reason, level }) => [type, runId, reason, level]), [['stopped', left.runId, 'host-lost', undefined]])
  assert.ok(!events.some(({ type }) => ['host-lost', 'failed'].includes(type)))
})

test('stale heartbeat is reported without stealing a live host or restarting after a user stop', async (t) => {
  const { root } = await fixture(t)
  const directory = path.join(root, '.git/gusta/v1/loops/stale1')
  const state = { runId: 'isolated', tag: 'stale1', cwd: await realpath(root), host: os.hostname(), pid: process.pid, running: true, heartbeatAt: new Date(0).toISOString(), startedAt: new Date(0).toISOString() }
  await atomicJSON(path.join(directory, 'loop.json'), state)
  const watching = watchLoop(directory, state.runId, { intervalMs: 20 })
  await pause(50)
  const status = await vibeLoop({ targetRoot: root, tag: 'stale1', status: true }, { bootedAt: () => 0 })
  assert.equal(status.health, 'heartbeat-stale'); assert.equal(status.ok, false)
  assert.match(await readFile(path.join(directory, 'events.jsonl'), 'utf8'), /heartbeat-stale/)
  await atomicJSON(path.join(directory, 'loop.json'), { ...state, running: false, reason: 'stop-file' })
  await watching
  assert.equal((await readJSON(path.join(directory, 'loop.json'))).reason, 'stop-file')
})

test('one checkout owner wins concurrent acquisition; tag controls cannot cross worktrees', async (t) => {
  const { root, temporary } = await fixture(t)
  const lock = path.join(root, '.git/test-loop.lock')
  const a = { runId: 'a', pid: process.pid, host: os.hostname() }, b = { ...a, runId: 'b' }
  const results = await Promise.allSettled([acquireLoop(lock, a), acquireLoop(lock, b)])
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1)
  const owner = await readJSON(lock)
  await releaseLoop(lock, owner.runId === 'a' ? 'b' : 'a')
  assert.equal((await readJSON(lock)).runId, owner.runId)
  await releaseLoop(lock, owner.runId)
  const worktree = path.join(temporary, 'other')
  await git(root, 'worktree', 'add', '-q', '-b', 'other', worktree)
  const directory = path.join(root, '.git/gusta/v1/loops/ctrl01')
  await atomicJSON(path.join(directory, 'loop.json'), { cwd: root, tag: 'ctrl01', running: true, host: os.hostname(), pid: process.pid })
  await assert.rejects(vibeLoop({ targetRoot: worktree, tag: 'ctrl01', stop: true }), /다른 checkout/)
  await assert.rejects(readFile(path.join(directory, 'STOP')), { code: 'ENOENT' })
})

// The owner removes its guard without the arbiter, so it can go at any moment of the check. The check asks for the
// process between the read of the guard and the rest: the guard goes there.
for (const [owner, alive] of [['a live owner', true], ['an owner that ended', false]]) {
  test(`a control guard that ${owner} removes during the check is free`, async (t) => {
    const { temporary } = await fixture(t), lock = path.join(temporary, 'gap.lock'), guard = `${lock}.control`
    await writeFile(guard, JSON.stringify({ pid: process.pid, host: os.hostname() }))
    const kill = t.mock.method(process, 'kill', () => {
      rmSync(guard)
      if (!alive) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
      return true
    }, { times: 1 })
    assert.equal(await controlTransaction(lock, () => 'ran'), 'ran')
    assert.equal(kill.mock.callCount(), 1)
  })
}

test('official CLI accepts configuration and emits a durable acknowledgement receipt', async (t) => {
  const { root } = await fixture(t)
  const cli = new URL('../bin/gusta.mjs', import.meta.url).pathname
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed,
    execute: async (config, job) => {
      if (!config.pushEachUnit) {
        const { stdout } = await execute(process.execPath, [cli, 'vibe', 'loop', '--target', root, '--tag', 'ctrl01', '--configure', '--push-each-unit', '--json'])
        assert.equal(JSON.parse(stdout).request.status, 'pending')
      }
      return code(root, config.pushEachUnit ? 2 : 1)
    }, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.appliedConfig.pushEachUnit, true)
})

for (const changeAfterVerification of [false, true]) test(`isolated bare publication preserves verification SHA and actual code-push CI contract; later code=${changeAfterVerification}`, async (t) => {
  const { root, temporary } = await fixture(t)
  const remote = path.join(temporary, 'remote.git')
  await git(root, 'init', '--bare', '-q', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  const file = path.join(root, 'spec/STATE.md')
  // Publication is a branch-strategy setting: land on main and push it.
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- push: true\n'); await git(root, 'add', 'spec/SETTINGS.md')
  await git(root, 'commit', '-qam', 'publication configuration')
  await git(root, 'push', '-q', 'origin', 'main')
  const original = await git(root, 'rev-parse', 'HEAD')
  const verified = [], published = [], waited = []
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed,
    execute: async (config) => {
      if (!config.pushEachUnit) await vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit: true })
      return code(root, config.pushEachUnit ? 2 : 1)
    },
    check: async ({ signal }) => {
      assert.equal(signal.aborted, false)
      verified.push(await git(root, 'rev-parse', 'HEAD'))
      if (changeAfterVerification) await code(root, 'changed-after-check', { close: false })
      return { ok: true }
    },
    push: async (config) => {
      assert.equal(config.verifiedCommit, verified.at(-1))
      const pushed = await vibePush(config)
      published.push(pushed.pushed)
      assert.equal(pushed.pushed, await git(root, '--git-dir', remote, 'rev-parse', 'main'))
      assert.equal(await git(root, 'diff', '--name-only', config.verifiedCommit, pushed.pushed, '--', 'app.js'), '')
      return pushed
    },
    ci: async ({ commit }) => { waited.push(commit); assert.equal(commit, published.at(-1)); return { ok: true, outcome: 'success', commit } },
  })
  if (changeAfterVerification) {
    assert.equal(result.ok, false); assert.match(result.error, /코드가 변경/)
    assert.equal(await git(root, '--git-dir', remote, 'rev-parse', 'main'), original)
    assert.deepEqual(waited, [])
  } else {
    assert.equal(result.ok, true, result.error); assert.equal(result.units, 2)
    assert.equal(verified.length, 2); assert.equal(waited.length, 2)
    assert.equal(await git(root, 'show', `${waited.at(-1)}:app.js`), '// unit 2')
  }
})

for (const succeeds of [true, false]) test(`notification command consumes the actual failure event; acknowledgement=${succeeds}`, async (t) => {
  const { root, temporary } = await fixture(t)
  const handler = path.join(temporary, 'notify.cjs'), received = path.join(temporary, 'received.json')
  await writeFile(handler, `let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{require('node:fs').writeFileSync(process.argv[2],input);process.exitCode=${succeeds ? 0 : 1};});`)
  const directory = path.join(root, '.git/notification-test')
  await atomicJSON(path.join(directory, 'fixture.json'), {})
  const event = await loopEvent(directory, { runId: 'isolated', tag: 'ctrl01', cwd: root, notifyCommand: [process.execPath, handler, received].map(shellQuote).join(' ') }, 'failed', { error: 'injected host failure' })
  assert.deepEqual(await readJSON(received), event)
  assert.equal(event.level, 'failure'); assert.equal(event.error, 'injected host failure')
  const receipt = await readJSON(path.join(directory, 'notifications', `${event.id}.json`))
  assert.equal(receipt.delivery, succeeds ? 'hook-acknowledged' : 'failed')
  assert.equal(receipt.deliveredToHook, succeeds)
  assert.equal(receipt.externalDelivered, false)
})

test('a report another session left here stays untouched, and what a unit writes to it is kept as its snapshot', async (t) => {
  const { root } = await fixture(t), tracked = 'spec/reports/261101-old1.md', open = 'spec/reports/261102-old2.md'
  const [asCommitted, stillWritten] = ['as committed', 'still being written'].map((line) => oldReport('261101-old1', line)), untracked = oldReport('261102-old2', 'open')
  await mkdir(path.join(root, 'spec/reports'), { recursive: true })
  await writeFile(path.join(root, tracked), asCommitted)
  await git(root, 'add', tracked); await git(root, 'commit', '-q', '-m', 'report of an older session')
  await writeFile(path.join(root, tracked), 'staged by the older session\n')
  await git(root, 'add', tracked)
  await writeFile(path.join(root, tracked), stillWritten); await writeFile(path.join(root, open), untracked)
  const seen = []
  const result = await vibeLoop(options(root), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (config, job) => {
      seen.push('report' in job)
      const id = `T00${seen.length}`, done = { exitCode: 0, result: { ...receipt.result, id } }
      await archiveTask(root, id); await writeFile(path.join(root, 'app.js'), `// ${id}\n`)
      const unitPaths = ['app.js', 'spec/tasks', 'spec/STATE.md']
      await git(root, 'add', ...unitPaths); await git(root, 'commit', '-q', '-m', id, '--', ...unitPaths)
      if (seen.length === 1) {
        await writeFile(path.join(root, 'unfinished.js'), '// ordinary leftover\n')
        await writeFile(path.join(root, open), 'edited by a unit\n')
        await writeFile(path.join(root, 'spec/reports/new.md'), 'new\n')
      }
      return done
    } })
  assert.equal(result.ok, true, result.error); assert.deepEqual(seen, [false, false, false])
  assert.deepEqual([await readFile(path.join(root, tracked), 'utf8'), await readFile(path.join(root, open), 'utf8')], [stillWritten, untracked])
  assert.deepEqual((await readdir(path.join(root, 'spec/reports'))).sort(), ['261101-old1.md', '261102-old2.md'])
  const kept = (await runEnd(result)).record.snapshots
  assert.equal(kept.length, 1, 'a report that was there already is no leftover of a unit')
  assert.deepEqual([await git(root, 'show', `${kept[0].ref}:${open}`), await git(root, 'show', `${kept[0].ref}:spec/reports/new.md`)], ['edited by a unit', 'new'])
  assert.equal(await git(root, 'show', `${kept[0].ref}:unfinished.js`), '// ordinary leftover')
  assert.equal(await git(root, 'show', `${kept[0].ref}:${tracked}`), asCommitted.trim())
  assert.equal((await git(root, 'show', '-s', '--format=%P', kept[0].ref)).split(' ').length, 1)
  assert.equal(await git(root, 'show', `:${tracked}`), 'staged by the older session')
  assert.equal((await git(root, 'diff', '--name-only', 'HEAD', '--', tracked)), tracked)
  assert.equal(await git(root, 'show', `HEAD:${tracked}`), asCommitted.trim())
})

test('a timed-out merge with a modify/delete conflict leaves the next unit a normal checkout', async (t) => {
  const { root } = await fixture(t, 1), file = 'conflicted.txt'
  await writeFile(path.join(root, file), 'base\n')
  await git(root, 'add', file); await git(root, 'commit', '-qm', 'base file')
  await git(root, 'switch', '-qc', 'other')
  await writeFile(path.join(root, file), 'other side\n')
  await git(root, 'commit', '-qam', 'modify file')
  await git(root, 'switch', '-q', 'main')
  await git(root, 'rm', file); await git(root, 'commit', '-qm', 'delete file')
  const parent = await git(root, 'rev-parse', 'HEAD')
  let calls = 0
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, {
    preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async () => {
      if (++calls === 1) {
        await assert.rejects(git(root, 'merge', '--no-edit', 'other'), { code: 1 })
        assert.match(await git(root, 'status', '--porcelain'), /^DU conflicted\.txt$/m)
        return { exitCode: 1, stopped: 'unit-timeout', result: null }
      }
      await assert.rejects(git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD'), { code: 1 })
      assert.equal(await git(root, 'status', '--porcelain'), '')
      const ref = await git(root, 'for-each-ref', '--format=%(refname)', 'refs/gusta/units')
      assert.equal(await git(root, 'show', `${ref}:${file}`), 'other side')
      return code(root)
    }
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(calls, 2)
  assert.equal(await git(root, 'show', '-s', '--format=%P', 'HEAD'), parent)
})

for (const permanent of [false, true]) test(`manifest write failure is retried without resetting units; permanent=${permanent}`, async (t) => {
  const { root } = await fixture(t)
  let calls = 0, failures = 0
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed,
    fault: async (point) => { if (point === 'manifest-write' && calls === 1 && (permanent || failures === 0)) { failures++; throw new Error('injected manifest failure') } },
    execute: async () => code(root, ++calls), check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, !permanent, result.error)
  assert.equal(calls, permanent ? 1 : 2)
  const status = await vibeLoop({ targetRoot: root, tag: 'ctrl01', status: true })
  assert.equal(status.running, false); assert.equal(status.units, calls)
  if (permanent) { assert.equal(status.status, 'failed'); assert.ok(status.operationalErrors.length); assert.equal(status.ok, false) }
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('wait-ms acknowledges actual boundary application and can disable per-unit publication', async (t) => {
  const { root } = await fixture(t)
  let waiting, calls = 0
  const result = await vibeLoop({ ...options(root), pushEachUnit: true, maxUnits: 2 }, { preflight: passed,
    execute: async (config) => {
      calls++
      if (calls === 1) {
        waiting = vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit: false, waitMs: 10000 })
        // Allow request persistence while this unit continues running.
        await pause(100)
      } else assert.equal(config.pushEachUnit, false)
      return code(root, calls)
    }, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, true, result.error)
  const acknowledgement = await waiting
  assert.equal(acknowledgement.applied, true); assert.equal(acknowledgement.request.afterUnit, 1)
  assert.equal(acknowledgement.request.actual.pushEachUnit, false)
})

test('unit timeout is recorded, never a silent success; idle cuts end the run as session failures', async (t) => {
  const { root } = await fixture(t)
  let calls = 0
  const result = await vibeLoop(options(root), { preflight: passed,
    execute: async () => { calls++; return { exitCode: 1, stopped: 'unit-timeout', result: null } },
    check: () => assert.fail('no code to verify'), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, false); assert.equal(result.reason, 'session-failures'); assert.equal(calls, 2)
  const events = await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')
  assert.match(events, /"type":"unit-cut"/); assert.match(events, /"type":"failed"/)
  assert.deepEqual((await runEnd(result)).record.dispatches.map(({ outcome }) => outcome), ['cut (unit-timeout)', 'cut (unit-timeout)'])
  assert.equal((await readJSON(result.manifest)).running, false)
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('legacy hosts reject unsupported in-place requests without touching their execution', async (t) => {
  const { root } = await fixture(t)
  const file = path.join(root, '.git/gusta/v1/loops/legacy/loop.json')
  const legacy = { schemaVersion: 1, cwd: await realpath(root), tag: 'legacy', running: true, pid: process.pid, startedAt: new Date().toISOString() }
  await atomicJSON(file, legacy)
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'legacy', configure: true, pushEachUnit: true }), /지원하지 않습니다/)
  assert.deepEqual(await readJSON(file), legacy)
})

test('multiple configuration requests preserve acceptance order even within the same timestamp', async (t) => {
  const { root } = await fixture(t)
  let calls = 0
  const requests = []
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed,
    execute: async (config) => {
      if (++calls === 1) {
        for (const pushEachUnit of [true, false, true, false]) requests.push(await vibeLoop({ targetRoot: root, tag: 'ctrl01', configure: true, pushEachUnit }))
      } else assert.equal(config.pushEachUnit, false)
      return code(root, calls)
    }, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
  })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(result.configHistory.map((request) => request.sequence), [1, 2, 3, 4])
  assert.equal(result.appliedConfig.pushEachUnit, false)
  for (const request of requests) assert.equal((await readJSON(request.receipt)).status, 'applied')
})

test('a stop requested before host startup binds its tag to that checkout without stopping another worktree', async (t) => {
  const { root, temporary } = await fixture(t)
  const other = path.join(temporary, 'other')
  await git(root, 'worktree', 'add', '-q', '-b', 'other', other)
  await vibeLoop({ targetRoot: root, tag: 'ctrl01', stop: true })
  await assert.rejects(vibeLoop({ targetRoot: other, tag: 'ctrl01', stop: true }), /다른 checkout/)
  await assert.rejects(vibeLoop({ ...options(other), maxUnits: 1 }, { execute: () => assert.fail('another checkout must not use the tag') }), /다른 checkout/)
  const own = await vibeLoop(options(root), { execute: () => assert.fail('user stop retained') })
  assert.equal(own.reason, 'stop-file')
})

test('a passed verification retains its actual pass when cancellation arrives before publication', async (t) => {
  const { root } = await fixture(t)
  const result = await vibeLoop({ ...options(root), maxUnits: 1 }, { preflight: passed,
    execute: () => code(root),
    check: async ({ signal }) => {
      await vibeLoop({ targetRoot: root, tag: 'ctrl01', stop: true })
      await pause(1100)
      assert.equal(signal.aborted, true)
      return { ok: true, exitCode: 0 }
    }, push: () => assert.fail('cancelled host cannot publish'),
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'stop-file')
  assert.deepEqual([(await runEnd(result)).record.batches.map(({ command, ok }) => [command, ok]), (await runEnd(result)).checks], [[['node --version', true]], [NO_CHECK]])
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('a run writes no report, commits only the work, and its record and summary say what it did', async (t) => {
  const { root } = await fixture(t, 3)
  // An older session of this very tag: its report has the old name and its journal a write that never happened.
  const now = Date.now(), report = `spec/reports/${new Date(now).toISOString().slice(2, 10).replaceAll('-', '')}-ctrl01.md`, directory = path.join(root, '.git/gusta/v1/loops/ctrl01')
  const older = oldReport(path.basename(report, '.md'), 'an older run')
  await mkdir(path.join(root, 'spec/reports'), { recursive: true }); await mkdir(directory, { recursive: true })
  await writeFile(path.join(root, report), older)
  await git(root, 'add', report); await git(root, 'commit', '-q', '-m', 'older report')
  await atomicJSON(path.join(directory, 'metadata.json'), { schemaVersion: 1, root, report, tag: 'ctrl01', operation: { path: report, before: older, after: 'a pending write\n' } })
  // Parked before the run, and by another session during it: neither is this run's.
  await vibeInbox({ targetRoot: root, step: 'add', tag: 'ctrl01', kind: 'parked', ref: ['T003'], ...said('from an earlier run') })
  const start = await git(root, 'rev-parse', 'HEAD')
  const checks = [{ id: 'T001-AC1', scenario: 'Open the board', steps: ['Open it'], expected: 'It renders', status: 'not-run', reason: 'no browser here', stage: 'integration' }]
  let calls = 0
  const result = await vibeLoop({ ...options(root), maxUnits: 2 }, { preflight: passed, check: async () => ({ ok: true, ms: 5 }), push: async () => ({ ok: true, pushed: await git(root, 'rev-parse', 'HEAD') }),
    ci: async ({ commit }) => ({ ok: true, outcome: 'success', commit, runUrl: 'https://example.test/run/3' }),
    execute: async (config) => {
      if (++calls === 1) {
        await vibeInbox({ targetRoot: root, step: 'add', tag: config.tag, kind: 'decided', ref: ['T001'], ...said('one retry (alt: two)') })
        await vibeInbox({ targetRoot: root, step: 'add', tag: 'other1', kind: 'decided', ref: ['T001'], ...said('of another session') })
        const done = await code(root); return { ...done, result: { ...done.result, agentChecks: checks } }
      }
      await vibeInbox({ targetRoot: root, step: 'add', tag: config.tag, kind: 'parked', ref: ['T002'], ...said('needs the owner') })
      return { exitCode: 0, result: { kind: 'task', id: 'T002', outcome: 'parked', pushed: false, next: '' } }
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual((await git(root, 'log', '--format=%s', `${start}..HEAD`)).split('\n'), ['unit 1'])
  assert.deepEqual([await readdir(path.join(root, 'spec/reports')), await readFile(path.join(root, report), 'utf8')], [[path.basename(report)], older])
  const { record, summary } = await runEnd(result)
  const waited = await vibeLoop({ targetRoot: root, tag: 'ctrl01', waitEvent: 'finished', run: result.runId, after: '0', waitMs: 0 })
  assert.equal(waited.event?.type, 'finished')
  assert.deepEqual(waited.finishedSummary, result.finishedSummary)
  assert.deepEqual([record.report, record.reason, record.dispatches.map(({ task, outcome, route: ran }) => [task, outcome, ran.tool])], [null, 'max-units', [['T001', 'completed', 'codex'], ['T002', 'parked', 'codex']]])
  assert.deepEqual(record.batches.map((entry) => entry.ci?.outcome ?? [entry.command, entry.ok]), [['node --version', true], 'success'])
  assert.equal(record.time.units.implementation.units, 2)
  assert.deepEqual([summary.finished, summary.inbox, summary.parked, summary.leftParked], [['T001'], { decided: 1, parked: 1, suggest: 0, waiting: 0 }, 1, ['T002']])
  assert.deepEqual(summary.judgment.items.map(({ text }) => text), ['one retry (alt: two)', 'needs the owner'])
  assert.deepEqual(summary.checks.items, ['agent check T001-AC1: not-run — Open the board (no browser here)', NO_CHECK])
  assert.equal(summary.next, record.continuation.next); assert.equal('report' in summary, false)
})

test('judgment items are only what a unit added for the owner: decided/parked lines, new open decisions, a parked result', () => {
  const ssot = (auth) => `# STATE\n\n## ssot\n| id | rev | tasked | pending | [?] |\n|---|---|---|---|---|\n| ARCH | 1 | 1 | - | 1 |\n${auth}\n`
  // inbox: the owner's inbox lines as the coordination branch has them; state: STATE for the [?] counts.
  const before = { inbox: ['- 261110 decided ARCH-1: old → a (alt: b)', '- 261110 suggest -: optional'], state: ssot('| AUTH | 2 | 2 | - | 0 |') }
  const after = { inbox: [...before.inbox, '- 261111 decided AUTH-3: Session length → 30 days (alt: 7 days | 1 day)', '- 261111 parked T004 AUTH-4: billing needs the owner', '- 261111 suggest -: next idea'], state: ssot('| AUTH | 3 | 2 | AUTH-4+ | 2 |') }
  assert.deepEqual(judgmentItems(before, after), [
    { kind: 'decided', refs: ['AUTH-3'], text: 'Session length → 30 days (alt: 7 days | 1 day)' },
    { kind: 'parked', refs: ['T004', 'AUTH-4'], text: 'billing needs the owner' },
    { kind: 'open', refs: ['AUTH'], count: 2 },
  ])
  assert.deepEqual(judgmentItems(after, after), [])
  // Resolved lines are not news; a parked result without its inbox line is, once.
  assert.deepEqual(judgmentItems(after, before, { kind: 'task', id: 'T009', outcome: 'parked' }), [{ kind: 'parked', refs: ['T009'] }])
  assert.equal(judgmentItems(before, after, { kind: 'task', id: 'T004', outcome: 'parked' }).filter((item) => item.kind === 'parked').length, 1)
  assert.deepEqual(judgmentItems(before, before, { kind: 'none', id: '', outcome: 'no_work' }), [])
  assert.equal(judgmentItems({}, { inbox: [`- 261111 decided X-1: ${'long '.repeat(40)}`] })[0].text.length, 80)
  // The inbox is read from the lines it is given, never from a `## inbox` in the STATE text.
  assert.deepEqual(judgmentItems({}, { state: '## inbox\n- 261111 parked T001: in STATE only\n' }), [])
})

test('judgment items leave out lines about tasks another session owns', () => {
  const state = '# STATE\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n| T001 | mine | ARCH | - | doing@261130.mine01 |\n| T002 | theirs | ARCH | - | doing@261130.other1 |\n'
  const foreign = foreignTasks(state, { active: [{ tag: 'other2', doing: 'T007' }, { tag: 'mine01', doing: 'T001' }], unlanded: [{ id: 'T008', tag: 'other3' }] }, 'mine01')
  assert.deepEqual([...foreign].sort(), ['T002', 'T007', 'T008'])
  const after = { inbox: ['- 261130 decided T001: kept the API', '- 261130 parked T002: theirs', '- 261130 decided T007 ARCH-1: theirs too', '- 261130 decided ARCH-1: shared'] }
  assert.deepEqual(judgmentItems({}, after, null, { foreign }).map((item) => item.text), ['kept the API', 'shared'])
})

test('--wait-event: a run starting in the background is waited for, and a unit judgment arrives once, on its unit-finished line', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-wait-'))), root = path.join(directory, 'checkout')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const state = { runId: 'run-1', tag: 'wait01', cwd: root, running: true, pid: process.pid, host: os.hostname(), heartbeatAt: new Date().toISOString(), startedAt: new Date().toISOString() }
  const line = (event) => JSON.stringify({ schemaVersion: 1, id: event.type, runId: 'run-1', tag: 'wait01', at: new Date().toISOString(), ...event }) + '\n'
  // No loop.json yet: the host started the loop in the background a moment ago.
  const waiting = waitLoopEvent(directory, root, { waitEvent: 'unit-finished,needs-judgment', waitMs: 5000 }, { pollMs: 5, graceMs: 5000 })
  await pause(30)
  await atomicJSON(path.join(directory, 'loop.json'), state)
  const judgment = { count: 1, items: [{ kind: 'decided', refs: ['T001'], text: 'picked A' }], more: 0 }
  await writeFile(path.join(directory, 'events.jsonl'), line({ type: 'needs-judgment', unit: 1, task: 'T001', ...judgment }) + line({ type: 'unit-finished', unit: 1, task: 'T001', outcome: 'completed', judgment }))
  const first = await waiting
  assert.deepEqual([first.event.type, first.event.unit, first.event.judgment.items[0].text], ['unit-finished', 1, 'picked A'], JSON.stringify(first))
  const again = await waitLoopEvent(directory, root, { waitEvent: 'unit-finished,needs-judgment', after: String(first.cursor), waitMs: 20 }, { pollMs: 5 })
  assert.deepEqual([again.event, again.timedOut], [null, true])
  // A host that waits only for judgment still gets the needs-judgment line.
  const only = await waitLoopEvent(directory, root, { waitEvent: 'needs-judgment', after: '0', waitMs: 0 }, { pollMs: 5 })
  assert.equal(only.event.type, 'needs-judgment')
  // An ended run is not reported ended while a new run may still be starting; the next run's events are.
  await atomicJSON(path.join(directory, 'loop.json'), { ...state, running: false })
  const restart = waitLoopEvent(directory, root, { waitEvent: 'unit-finished', waitMs: 5000 }, { pollMs: 5, graceMs: 5000 })
  await pause(30)
  await atomicJSON(path.join(directory, 'loop.json'), { ...state, runId: 'run-2' })
  await writeFile(path.join(directory, 'events.jsonl'), line({ type: 'unit-finished', unit: 1, task: 'T002', outcome: 'completed' }).replace('"run-1"', '"run-2"'), { flag: 'a' })
  const next = await restart
  assert.deepEqual([next.runId, next.event?.task], ['run-2', 'T002'], JSON.stringify(next))
  await atomicJSON(path.join(directory, 'loop.json'), { ...state, runId: 'run-2', running: false })
  const over = await waitLoopEvent(directory, root, { waitEvent: 'unit-finished', waitMs: 5000 }, { pollMs: 5, graceMs: 20 })
  assert.equal(over.ended, true)

  // The terminal manifest and stopped event can be visible before the notification is written.
  const ended = { ...state, running: false, endedAt: new Date().toISOString() }
  await atomicJSON(path.join(directory, 'loop.json'), ended)
  await writeFile(path.join(directory, 'events.jsonl'), line({ type: 'stopped', reason: 'no-work' }), { flag: 'a' })
  const summary = finishedSummary({ ...ended, reason: 'no-work', finished: ['T001'] })
  let polls = 0
  const finish = await waitLoopEvent(directory, root, { waitEvent: 'finished', run: state.runId, after: '0', waitMs: 5000 }, {
    sleep: async () => { polls++; await finishedEvent(directory, ended, summary) }
  })
  assert.equal(polls, 1)
  assert.deepEqual(finish.finishedSummary, summary)
  const late = await waitLoopEvent(directory, root, { waitEvent: 'finished', run: state.runId, waitMs: 0 })
  assert.deepEqual(late.finishedSummary, summary)
})

test('finished summary: level, the judgment this run added capped with IDs, parked count and publication', () => {
  const added = Array.from({ length: 12 }, (_, n) => `- 261111 ${n % 3 ? 'decided' : 'parked'} T${100 + n}: item ${n}`)
  const waiting = { added, inbox: ['- 261110 parked T099: of an earlier run', ...added] }
  const summary = finishedSummary({ status: 'stopped', reason: 'no-work', units: 4, finished: ['T200'], publication: { pushed: 'abc123', target: 'main' } }, waiting)
  assert.equal(summary.level, 'attention'); assert.equal(summary.parked, 4)
  assert.deepEqual([summary.finished, summary.inbox, summary.leftParked], [['T200'], { decided: 8, parked: 4, suggest: 0, waiting: 0 }, ['T100', 'T103', 'T106', 'T109']])
  assert.deepEqual([summary.judgment.count, summary.judgment.items.length, summary.judgment.more], [12, 10, 2])
  assert.deepEqual(summary.judgment.items[0], { kind: 'parked', refs: ['T100'], text: 'item 0' })
  assert.deepEqual(summary.push, { pushed: true, commit: 'abc123', target: 'main' })
  // A line settled during the run is counted as added, and waits for nobody.
  const settled = finishedSummary({ status: 'stopped', reason: 'no-work' }, { added: added.slice(0, 1), inbox: [] })
  assert.deepEqual([settled.level, settled.inbox.parked, settled.parked, settled.leftParked], ['info', 1, 0, []])
  // Without a start on record nothing is claimed about the inbox.
  assert.deepEqual(finishedSummary({ status: 'stopped', reason: 'max-units', units: 1, publication: { pushed: null, target: null, reason: 'land-unset' } }),
    { level: 'info', status: 'stopped', reason: 'max-units', units: 1, finished: [], inbox: null, judgment: { count: 0, items: [], more: 0 }, parked: 0, leftParked: [], checks: { count: 0, items: [], more: 0 }, next: null, push: { pushed: false, reason: 'land-unset' } })
  const failed = finishedSummary({ status: 'failed', reason: 'host-lost', error: 'loop host exited without finalization', units: 2 }, waiting)
  assert.equal(failed.level, 'failure'); assert.equal(failed.error, 'loop host exited without finalization'); assert.deepEqual(failed.push, { pushed: false, reason: 'failed' })
  assert.deepEqual(finishedSummary({ status: 'cancelled', reason: 'stop-file', units: 0, publication: { pushed: null, landed: 'def456', target: 'develop' } }).push, { pushed: false, reason: 'local', landed: 'def456', target: 'develop' })
  assert.deepEqual(finishedSummary({ status: 'stopped', reason: 'final-window', units: 3 }).push, { pushed: false, reason: 'not-attempted' })
  // Untasked planning waits for the owner's /gusta sketch: the notice says so and asks for attention.
  const sketch = finishedSummary({ status: 'stopped', reason: 'needs-sketch', units: 0 })
  assert.deepEqual([sketch.level, sketch.reason, sketch.hint], ['attention', 'needs-sketch', '/gusta sketch로 태스크까지 만든 뒤 다시 실행하세요'])
  // CI nobody could read is for the owner to check later: it raises the level and names the commit.
  const unchecked = finishedSummary({ status: 'stopped', reason: 'no-work', units: 1, batches: [{ ci: { outcome: 'unchecked', commit: 'abc123', checkUrl: 'https://github.com/o/p/commit/abc123' } }] })
  assert.equal(unchecked.level, 'attention'); assert.deepEqual(unchecked.ciUnchecked, [{ commit: 'abc123', url: 'https://github.com/o/p/commit/abc123' }])
})

test('a run has exactly one finished notice, whoever closes it', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-finished-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const state = { runId: 'run-1', tag: 'ctrl01' }
  const first = await finishedEvent(directory, state, { level: 'info', status: 'stopped', reason: 'no-work' })
  assert.equal(first.type, 'finished'); assert.equal(first.level, 'info')
  assert.equal(await finishedEvent(directory, state, { level: 'failure', status: 'failed', reason: 'host-lost' }), null)
  assert.equal((await readdir(path.join(directory, 'notifications'))).length, 1)
  assert.equal((await finishedEvent(directory, { ...state, runId: 'run-2' }, { level: 'info' })).runId, 'run-2')
})

const CONVERSATION = '11111111-2222-4333-8444-555555555555'
const session = { GUSTA_WEB: '1', GUSTA_WEB_PROJECT_TOKEN: 'token', GUSTA_WEB_CONVERSATION: CONVERSATION }

test('the server is told of the end of a run of its conversation alone, and a failure to tell it fails nothing', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-finished-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const { root } = await fixture(t), summary = finishedSummary({ status: 'stopped', reason: 'no-work' })
  const launched = [], end = (runId, env, launch = (...args) => launched.push(args)) => finishedEvent(directory, { runId, tag: 'ctrl01', cwd: root }, summary, { env, launch })
  // Outside a conversation or without the channel nothing starts.
  await end('run-1', {}); await end('run-2', { ...session, GUSTA_WEB_PROJECT_TOKEN: undefined })
  assert.deepEqual(launched, [])
  assert.equal((await end('run-3', session, () => { throw new Error('no process') })).type, 'finished')
  const event = await end('run-4', session)
  const file = path.join(directory, 'notifications', `${event.id}.json`)
  assert.deepEqual(launched, [[file, root, session]])
  const calls = [], call = async (route, body) => { calls.push([route, body]) }
  // A folder of another project tells nothing.
  await tellEnd(file, root, { env: { ...session, GUSTA_WEB_PROJECT: 'aaaaaaaaaaaa' }, call })
  assert.deepEqual(calls, [])
  await tellEnd(file, root, { env: { ...session, GUSTA_WEB_PROJECT: projectId(root) }, call })
  const { finished, inbox, leftParked, checks, next } = summary
  assert.deepEqual(calls, [['/project/runs', { run: 'run-4', conversation: CONVERSATION, summary: { finished, inbox, leftParked, checks, next } }]])
  await tellEnd(file, root, { env: session, call: async () => { throw new Error('unreachable') } })
})

// The server is stopped with its queue full, so the kernel drops each new connection as a firewall does. It goes on only
// after the process of the run has ended.
test('a server that takes no connection does not hold the process of the run, and is told once it does', { timeout: 60000, skip: process.platform !== 'linux' }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-finished-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const server = spawn(process.execPath, ['-e', `const server = require('node:http').createServer((req, res) => { let body = ''; req.on('data', (part) => { body += part }).on('end', () => { res.end('{}'); console.log(body) }) })
server.listen({ port: 0, host: '127.0.0.1', backlog: 1 }, () => console.log(server.address().port))`], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => server.kill('SIGKILL'))
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
  const port = Number((await lines.next()).value)
  server.kill('SIGSTOP')
  const waiting = Array.from({ length: 6 }, () => net.connect(port, '127.0.0.1').on('error', () => {}))
  t.after(() => waiting.forEach((socket) => socket.destroy()))
  await pause(300)
  assert.ok(waiting.some((socket) => socket.connecting), 'the queue is full')
  const script = `import { finishedEvent, finishedSummary } from ${JSON.stringify(new URL('../src/loop-control.mjs', import.meta.url).href)}
await finishedEvent(process.argv[1], { runId: 'run-1', tag: 'ctrl01' }, finishedSummary({ status: 'stopped', reason: 'no-work' }))`
  const run = spawn(process.execPath, ['--input-type=module', '-e', script, directory], { stdio: 'ignore', env: { ...process.env, ...session, GUSTA_WEB_CONTROL: `http://127.0.0.1:${port}` } })
  t.after(() => run.kill('SIGKILL'))
  assert.equal(await new Promise((resolve) => run.once('close', resolve)), 0)
  waiting.forEach((socket) => socket.destroy())
  server.kill('SIGCONT')
  assert.equal(JSON.parse((await lines.next()).value).run, 'run-1')
})

for (const blocked of ['events.jsonl', 'notifications']) test(`a finished notice whose ${blocked} write fails stays retryable, then is sent once`, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gusta-finished-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const state = { runId: 'run-1', tag: 'ctrl01' }
  // Injected write failure: a directory where the event log goes, or a file where the outbox goes.
  if (blocked === 'events.jsonl') await mkdir(path.join(directory, blocked)); else await writeFile(path.join(directory, blocked), '')
  await assert.rejects(finishedEvent(directory, state, { level: 'info', status: 'stopped', reason: 'no-work' }))
  await assert.rejects(readFile(path.join(directory, 'finished-run-1.claim')), { code: 'ENOENT' })
  await rm(path.join(directory, blocked), { recursive: true, force: true })
  const sent = await finishedEvent(directory, state, { level: 'info', status: 'stopped', reason: 'no-work' })
  assert.equal(sent.type, 'finished')
  assert.equal(await finishedEvent(directory, state, { level: 'failure', status: 'failed', reason: 'host-lost' }), null)
  assert.deepEqual(await readdir(path.join(directory, 'notifications')), [`${sent.id}.json`])
})

test('the hook gets one needs-judgment per unit that left judgment, none for others, and one finished summary', async (t) => {
  const { root, temporary } = await fixture(t)
  const notify = await hook(temporary), file = path.join(root, 'spec/STATE.md')
  let calls = 0
  const result = await vibeLoop({ ...options(root), maxUnits: 3, notifyCommand: notify.command }, { preflight: passed,
    execute: async (config) => {
      const n = ++calls
      let text = await readFile(file, 'utf8')
      // The decision the inbox cites and the open question STATE counts exist, so spec lint stays clean
      // (and the inbox call, which checks its references against this checkout, accepts the line).
      if (n === 1) { const arch = path.join(root, 'spec/ssot/ARCH.md'); await writeFile(arch, (await readFile(arch, 'utf8')).replace('\n\n## chg', '\n- ARCH-3 [o] Retry policy: exponential.\n- ARCH-4 [?] Retry cap.\n\n## chg')) }
      // What the owner must judge goes to the inbox on the coordination branch, one call a line.
      if (n === 1) { await vibeInbox({ targetRoot: root, step: 'add', tag: config.tag, kind: 'decided', ref: ['ARCH-3'], ...said('Retry policy → exponential (alt: fixed)') }); text = text.replace('| ARCH | 1 | 1 | - | 0 |', '| ARCH | 1 | 1 | - | 1 |') }
      if (n === 2) await vibeInbox({ targetRoot: root, step: 'add', tag: config.tag, kind: 'parked', ref: ['T002'], ...said('needs production credentials') })
      await writeFile(file, text); await writeFile(path.join(root, 'app.js'), `// unit ${n}\n`)
      if (n !== 2) await archiveTask(root, `T00${n}`)
      await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `unit ${n}`)
      return { exitCode: 0, result: { kind: 'task', id: `T00${n}`, outcome: n === 2 ? 'parked' : 'completed', pushed: false, next: 'implementation' } }
    }, check: async () => ({ ok: true }),
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.units, 3)
  const notices = await notify.received()
  assert.deepEqual(notices.map(({ type, level }) => [type, level]), [['needs-judgment', 'attention'], ['needs-judgment', 'attention'], ['finished', 'attention']])
  assert.deepEqual(notices.slice(0, 2).map(({ unit, task, count, items, more }) => ({ unit, task, count, items, more })), [
    { unit: 1, task: 'T001', count: 2, more: 0, items: [{ kind: 'decided', refs: ['ARCH-3'], text: 'Retry policy → exponential (alt: fixed)' }, { kind: 'open', refs: ['ARCH'], count: 1 }] },
    { unit: 2, task: 'T002', count: 1, more: 0, items: [{ kind: 'parked', refs: ['T002'], text: 'needs production credentials' }] },
  ])
  const { status, reason, units, judgment, parked, push } = notices[2]
  assert.deepEqual({ status, reason, units, count: judgment.count, parked, push }, { status: 'stopped', reason: 'max-units', units: 3, count: 3, parked: 1, push: { pushed: false, reason: 'land-unset' } })
  assert.deepEqual(judgment.items.map((item) => `${item.kind} ${item.refs.join(' ')}`), ['decided ARCH-3', 'parked T002', 'open ARCH'])
  const receipts = await Promise.all((await readdir(path.join(path.dirname(result.manifest), 'notifications'))).map((name) => readJSON(path.join(path.dirname(result.manifest), 'notifications', name))))
  assert.equal(receipts.length, 3); assert.ok(receipts.every((entry) => entry.delivery === 'hook-acknowledged' && entry.externalDelivered === false))
})

test('a failing or missing notification hook never fails the run', async (t) => {
  const { root, temporary } = await fixture(t)
  const result = await vibeLoop({ ...options(root), maxUnits: 1, notifyCommand: shellQuote(path.join(temporary, 'missing-hook')) }, { preflight: passed,
    execute: async () => {
      // An inbox line still in STATE (a project that has not moved the section) is judged too.
      const file = path.join(root, 'spec/STATE.md')
      await writeFile(file, appendInbox(await readFile(file, 'utf8'), '- 261111 parked T001: owner decides'))
      await git(root, 'add', file)
      return code(root)
    }, check: async () => ({ ok: true }),
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'max-units')
  const directory = path.dirname(result.manifest)
  const receipts = await Promise.all((await readdir(path.join(directory, 'notifications'))).map((name) => readJSON(path.join(directory, 'notifications', name))))
  assert.deepEqual(receipts.map((entry) => entry.type).sort(), ['finished', 'needs-judgment'])
  assert.ok(receipts.every((entry) => entry.delivery === 'failed' && entry.deliveredToHook === false))
})
