import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, git, execute, archiveTask } from './helpers/vibe-fixture.mjs'
import { vibeIntegration, mergeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { holdIntegration, waitIntegrationChange } from '../src/loop-integration.mjs'
import { publishSessionBranch, retrySessionPush } from '../src/session-publish.mjs'
import { recoveryText } from '../src/agent-adapter.mjs'

// A project that publishes: land `delivery` on a bare remote, push true.
async function project(t, count = 1) {
  const value = await fixture(t, count), { root, temporary } = value, remote = path.join(temporary, 'origin.git')
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node --version`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery')
  return value
}
const remoteHead = async (root, branch) => (await git(root, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`)).split(/\s/)[0] || null
// A unit that finishes its task the way gusta-implement-task leaves it.
const complete = async (options, job) => {
  const id = job.brief.taskId, source = options.targetRoot
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
  const file = path.join(source, 'spec/tasks', `${id}.example.md`)
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: affected check\n- limits: -\n'))
  await writeFile(path.join(source, `${id}.txt`), 'done')
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'done' })
  await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} complete`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
}
const base = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, ci: async (options) => ({ ok: true, outcome: 'success', commit: options.commit, ms: 1 }) }
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))

test('a loop whose closing gate waits on a live session holds it and lands when that session submits ready', async (t) => {
  const { root } = await project(t)
  // Another live session with work of its own, not ready yet.
  const peer = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'peer0001' })
  await writeFile(path.join(peer.root, 'peer.txt'), 'peer\n'); await git(peer.root, 'add', '.'); await git(peer.root, 'commit', '-qm', 'peer work')
  let waits = 0
  const result = await vibeLoop({ targetRoot: root, tag: 'hold0001', provider: 'codex', maxUnits: 1, integrationPollMs: 1 }, { ...base, execute: complete,
    // The wait is the host's (no model call): the peer finishes its work while this loop waits.
    sleep: async () => { if (waits++ === 0) await vibeIntegration({ targetRoot: peer.root, step: 'ready', tag: 'peer0001' }) } })
  assert.equal(result.ok, true, JSON.stringify({ reason: result.reason, error: result.error, integration: result.integration }))
  assert.notEqual(result.reason, 'integration-waiting')
  assert.deepEqual(result.integration.gate.cohort.map((entry) => entry.tag).sort(), ['hold0001', 'peer0001'])
  assert.equal(await remoteHead(root, 'delivery'), result.integration.landed)
  const log = await events(result)
  assert.deepEqual(log.filter((entry) => ['shared-integration', 'integration-waiting', 'integration-settled'].includes(entry.type)).map((entry) => [entry.type, entry.reason]),
    [['shared-integration', 'sessions-working'], ['integration-waiting', 'sessions-working'], ['shared-integration', 'landed'], ['integration-settled', 'landed']])
  assert.match(log.find((entry) => entry.type === 'integration-waiting').sessions.join(), /peer0001/)
})

test('push-each-unit publishes the session branch after every unit, and a gate that stays blocked leaves the work on the remote with what to do', async (t) => {
  const { root } = await project(t, 2)
  const peer = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'peer0002' })
  await writeFile(path.join(peer.root, 'peer.txt'), 'peer\n'); await git(peer.root, 'add', '.'); await git(peer.root, 'commit', '-qm', 'peer work')
  const seen = []
  let stopFile = null
  const result = await vibeLoop({ targetRoot: root, tag: 'push0001', provider: 'codex', maxUnits: 2, pushEachUnit: true, integrationPollMs: 1 }, { ...base,
    execute: async (options, job, directory, limits) => {
      stopFile = limits.stopFile
      // What the remote holds when the next unit starts: everything the earlier units and the host committed.
      const branch = await git(options.targetRoot, 'symbolic-ref', '--short', 'HEAD')
      seen.push([await git(options.targetRoot, 'rev-parse', 'HEAD'), await remoteHead(root, branch)])
      return complete(options, job)
    },
    // The peer never submits: after two polls the owner stops the wait.
    sleep: (() => { let polls = 0; return async () => { if (++polls === 2) await writeFile(stopFile, 'stop\n') } })() })
  assert.equal(seen.length, 2)
  assert.equal(seen[0][1], null)
  assert.equal(seen[1][1], seen[1][0], 'after the first unit the remote session branch equals the local head')
  assert.equal(result.integration.reason, 'sessions-working', JSON.stringify(result.integration))
  const session = result.sessionWorkspace.root, branch = await git(session, 'symbolic-ref', '--short', 'HEAD')
  assert.equal(await remoteHead(root, branch), await git(session, 'rev-parse', 'HEAD'), 'the closing report is on the remote too')
  assert.notEqual(await remoteHead(root, 'delivery'), result.integration.landed ?? 'never-landed')
  const report = await readFile(path.join(session, result.report), 'utf8')
  assert.match(report, /- landing waits: sessions-working/)
  assert.match(report, new RegExp(`- session branch on origin: ${branch}`))
  assert.equal(result.sessionBranch.branch, branch)
})

test('a task a unit parks is given back: its doing claim does not keep the session out of its own gate', async (t) => {
  const { root } = await project(t)
  const result = await vibeLoop({ targetRoot: root, tag: 'park0001', provider: 'codex', maxUnits: 1, integrationPollMs: 1 }, { ...base,
    execute: async (options, job) => {
      const id = job.brief.taskId, source = options.targetRoot
      await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
      await writeFile(path.join(source, 'partial.txt'), 'partial work\n')
      await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} partial`)
      await vibeInbox({ targetRoot: source, step: 'add', tag: options.tag, kind: 'parked', ref: [id], text: 'needs a credential only the owner has' })
      return { exitCode: 0, result: { kind: 'task', id, outcome: 'parked', pushed: false, next: '' } }
    } })
  assert.equal(result.integration?.ok, true, JSON.stringify({ reason: result.reason, integration: result.integration }))
  const landed = await remoteHead(root, 'delivery')
  assert.match(await git(root, 'show', `${landed}:spec/tasks/T001.example.md`), /^> st:todo \|/m)
  assert.match(await git(root, 'show', `${landed}:spec/STATE.md`), /\| T001 \|.*\| todo \|/)
  assert.ok((await events(result)).some((entry) => entry.type === 'task-released' && entry.task === 'T001'))
  assert.deepEqual([result.integration.landed, result.integration.gate.cohort.map((entry) => entry.tag)], [landed, ['park0001']])
  // The session's row named no task when it submitted: nothing in the history waited on it.
  const state = (await (await openIntegration(await vibeSession({ targetRoot: root }))).read()).state
  assert.equal(state.history.length, 1)
})

test('holding a gate: waits only on results that change without this session, retries on a change, stops at the deadline', async () => {
  let clock = 0, tip = 'a'
  const sleep = async (ms) => { clock += ms }
  const calls = []
  const run = (first, results, extra = {}) => holdIntegration(first, { finish: async () => { calls.push(clock); return results.shift() }, tips: async () => tip, sleep, now: () => clock, deadline: () => 100000, pollMs: 10, recheckMs: 50, ...extra })
  // A failed gate is the owner's to repair: no wait, no retry.
  assert.deepEqual(await run({ ok: false, reason: 'integration-failed' }, []), { result: { ok: false, reason: 'integration-failed' }, retries: 0, waited: false })
  // No change: read again after the recheck interval; a released gate is retried at once.
  const told = []
  const held = await run({ ok: false, reason: 'sessions-working' }, [{ ok: false, reason: 'land-moved' }, { ok: true, landed: 'x' }], { onWait: async (state) => told.push(state.reason) })
  assert.deepEqual([held.result.ok, held.retries, told, calls], [true, 2, ['sessions-working'], [50, 50]])
  // The deadline ends the wait with the last reason.
  clock = 99990
  assert.equal((await run({ ok: false, reason: 'waiting-agent', gate: { token: 't', deadline: new Date(200000).toISOString() } }, [])).result.reason, 'waiting-agent')
  // A shared record that moved ends the wait before the interval.
  clock = 0
  assert.equal(await waitIntegrationChange({ tips: async () => (clock >= 20 ? 'b' : 'a'), sleep, now: () => clock, until: 1000, pollMs: 10 }), 'changed')
  assert.equal(clock, 20)
})

test('a disabled session copy, protected branches and missing remotes never receive work', async () => {
  const context = (branch, branches) => ({ root: '/nowhere', remote: 'origin', branch, branches: { land: 'delivery', coord: 'ledger', push: true, via: 'merge', ...branches } })
  assert.deepEqual(await publishSessionBranch(context('gusta/start/x', { push: false, sessionPush: false })), { pushed: false, reason: 'push-disabled' })
  for (const branch of ['ledger', 'ledger-integration', 'planning', 'release']) {
    assert.equal((await publishSessionBranch(context(branch, { plan: 'planning', deploy: 'release' }))).reason, 'not-a-session-branch')
  }
  const defaultRef = await publishSessionBranch(context('trunk'), { head: 'a'.repeat(40), remote: async (args) => {
    assert.equal(args[0], 'ls-remote')
    return 'ref: refs/heads/trunk\tHEAD\n'
  } })
  assert.equal(defaultRef.reason, 'not-a-session-branch')
  const branch = 'gusta-session-example', head = 'a'.repeat(40)
  for (const isDefault of [true, false]) {
    const sent = await publishSessionBranch(context(branch), { head, remote: async ([command]) => {
      assert.equal(command, 'ls-remote')
      return isDefault ? `ref: refs/heads/${branch}\tHEAD\n` : `${head}\trefs/heads/${branch}\n`
    } })
    assert.equal(sent.pushed, !isDefault)
  }
  assert.deepEqual(await publishSessionBranch(context('delivery')), { pushed: false, reason: 'not-a-session-branch', branch: 'delivery' })
  assert.deepEqual(await publishSessionBranch({ ...context('gusta/start/x'), remote: null }), { pushed: false, reason: 'no-remote' })
})

// A unit that starts a long job outside the session and leaves the task waiting on it.
const startsOutsideJob = (artifact) => async (options, job) => {
  const id = job.brief.taskId, source = options.targetRoot
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
  await writeFile(path.join(source, 'launch.txt'), 'job launched\n')
  await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} launch the job`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'blocked', pushed: false, next: '', blocker: { dependency: 'the training job (8 checkpoints expected)', resume: 'collect the checkpoints and close the task', until: `test -f ${artifact}` } } }
}

test('a task waiting on outside work costs no session: the host checks its completion command, resumes the task and lands it in the same run', async (t) => {
  const { root, temporary } = await project(t), artifact = path.join(temporary, 'job.done')
  const units = []
  let polls = 0
  const result = await vibeLoop({ targetRoot: root, tag: 'wait0001', provider: 'codex', maxUnits: 3, waitPollMs: 1, integrationPollMs: 1 }, { ...base,
    execute: async (options, job) => {
      units.push(job.recovery?.reason ?? 'first')
      if (units.length === 1) return startsOutsideJob(artifact)(options, job)
      // The resumed unit is told what it waited for; it continues instead of starting over.
      assert.match(recoveryText(job.recovery), /Continuation unit for T001: the previous unit ended before finishing it \(it waited on work outside the session, which is now over\)\. It said what remains: the training job/)
      return complete(options, job)
    },
    // The job finishes while the host waits (third poll); no unit runs meanwhile.
    sleep: async () => { if (++polls === 3) await writeFile(artifact, 'done\n') } })
  assert.deepEqual(units, ['first', 'interrupted'])
  assert.equal(result.integration?.ok, true, JSON.stringify({ reason: result.reason, error: result.error, integration: result.integration }))
  const log = await events(result)
  assert.deepEqual(log.filter((entry) => ['external-wait', 'external-wait-idle', 'wait-over'].includes(entry.type)).map((entry) => entry.type), ['external-wait', 'external-wait-idle', 'wait-over'])
  // No recovery unit was spent on the blocked task, and nothing asked the owner for a judgment.
  assert.equal(log.filter((entry) => entry.type === 'needs-judgment').length, 0)
  assert.equal((await vibeInbox({ targetRoot: root, step: 'list' })).inbox.length, 0)
  // The task is closed on land: archived under tasks/done by the unit that resumed it.
  assert.match(await git(root, 'ls-tree', '-r', '--name-only', await remoteHead(root, 'delivery')), /spec\/tasks\/done\/T001\./)
})

test('outside work that outlasts the run: the run ends saying so, and the next run resumes the task by itself', async (t) => {
  const { root, temporary } = await project(t), artifact = path.join(temporary, 'job.done')
  const first = await vibeLoop({ targetRoot: root, tag: 'wait0002', provider: 'codex', maxUnits: 2, externalWait: false, integrationPollMs: 1 }, { ...base, execute: startsOutsideJob(artifact) })
  assert.equal(first.reason, 'external-wait', JSON.stringify({ reason: first.reason, error: first.error }))
  assert.equal(first.units, 1)
  assert.match(first.hint, /다시 실행하면 완료 조건을 확인해/)
  const report = await readFile(path.join(first.sessionWorkspace.root, first.report), 'utf8')
  assert.match(report, /- waits on outside work: T001 — the training job \(8 checkpoints expected\); resume: collect the checkpoints and close the task; the next run on \S+ resumes it once `test -f .*job\.done` exits 0/)
  const waiting = (await vibeInbox({ targetRoot: root, step: 'list' })).inbox
  assert.deepEqual(waiting.map((entry) => [entry.kind, entry.refs]), [['waiting', ['T001']]])
  // Still running: a second run starts nothing for it.
  const idle = await vibeLoop({ targetRoot: root, tag: 'wait0003', provider: 'codex', maxUnits: 2, externalWait: false, integrationPollMs: 1 }, { ...base, execute: () => assert.fail('no unit while the job runs') })
  assert.equal(idle.reason, 'external-wait')
  // The job ended: the next run reopens the task and finishes it, with nobody resolving anything by hand.
  await writeFile(artifact, 'done\n')
  const recoveries = []
  const resumed = await vibeLoop({ targetRoot: root, tag: 'wait0004', provider: 'codex', maxUnits: 2, integrationPollMs: 1 }, { ...base, execute: async (options, job) => { recoveries.push(job.recovery); return complete(options, job) } })
  assert.equal(recoveries.length, 1)
  assert.match(recoveryText(recoveries[0]), /Continuation unit for T001/)
  assert.equal(resumed.integration?.ok, true, JSON.stringify({ reason: resumed.reason, error: resumed.error, integration: resumed.integration }))
  assert.equal((await vibeInbox({ targetRoot: root, step: 'list' })).inbox.length, 0)
})

test('a parked line with a checkable cause is unparked by the host when the cause is gone; a waiting line needs its command', async (t) => {
  const { root, temporary } = await project(t), cause = path.join(temporary, 'credential')
  await vibeInbox({ targetRoot: root, step: 'add', kind: 'parked', ref: ['T001'], text: 'needs the staging credential file', until: `test -f ${cause}` })
  await assert.rejects(vibeInbox({ targetRoot: root, step: 'add', kind: 'waiting', ref: ['T001'], text: 'a job' }), /waiting 줄에는 완료 조건이 필요합니다/)
  await assert.rejects(vibeInbox({ targetRoot: root, step: 'add', kind: 'decided', ref: ['T001'], text: 'a → b', until: 'true' }), /--until은 --kind parked\|waiting/)
  const parked = await vibeLoop({ targetRoot: root, tag: 'park0002', provider: 'codex', maxUnits: 1, integrationPollMs: 1 }, { ...base, execute: () => assert.fail('parked: no unit') })
  assert.equal(parked.reason, 'parked-only')
  await writeFile(cause, 'present\n')
  const done = await vibeLoop({ targetRoot: root, tag: 'park0003', provider: 'codex', maxUnits: 1, integrationPollMs: 1 }, { ...base, execute: complete })
  assert.equal(done.integration?.ok, true, JSON.stringify({ reason: done.reason, error: done.error }))
  assert.ok((await events(done)).some((entry) => entry.type === 'wait-over' && entry.kind === 'parked' && entry.task === 'T001'))
})

test('a loop whose gate waits on a human-only check notifies the owner once, and one approve command lands it within the same run', async (t) => {
  const { root } = await project(t)
  const look = { id: 'look', scenario: 'Open the board', steps: ['Open the candidate view at 390 wide'], expected: 'The board looks right', status: 'not-run', reason: 'Only a person can judge the look', owner: 'human' }
  let polls = 0, approved = null
  const result = await vibeLoop({ targetRoot: root, tag: 'look0001', provider: 'codex', maxUnits: 1, integrationPollMs: 1 }, { ...base,
    execute: async (options, job) => ({ ...(await complete(options, job)), result: { kind: 'task', id: job.brief.taskId, outcome: 'completed', pushed: false, next: '', agentChecks: [look] } }),
    // The owner reads the notice, fills in the generated accept file and pastes one command.
    sleep: async () => {
      if (++polls !== 2) return
      const pending = await vibeIntegration({ targetRoot: root, step: 'pending' })
      const file = JSON.parse(await readFile(pending.acceptFile, 'utf8'))
      Object.assign(file.checks[0], { status: 'pass', observed: 'The board looks right at 390 wide', evidence: ['look-390.png'] })
      await writeFile(pending.acceptFile, JSON.stringify(file))
      approved = await vibeIntegration({ targetRoot: root, step: 'approve', file: pending.acceptFile })
    } })
  assert.equal(approved?.ok, true, JSON.stringify(approved))
  assert.equal(result.integration?.ok, true, JSON.stringify({ reason: result.reason, error: result.error, integration: result.integration }))
  assert.equal(await remoteHead(root, 'delivery'), approved.landed ?? result.integration.landed)
  const log = await events(result)
  const notices = log.filter((entry) => entry.type === 'integration-attention')
  assert.equal(notices.length, 1)
  assert.deepEqual(notices[0].attention[0].checks.map(({ id, owner }) => [id, owner]), [['look', 'human']])
  assert.match(notices[0].attention[0].commands.join('\n'), /vibe integration approve --token \S+ --file <accept file>/)
})

test('default remote copy includes the closing report without pushing land or changing the caller checkout', async (t) => {
  const { root } = await project(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- coord: session-ledger\n')
  await git(root, 'commit', '-qam', 'default publication settings')
  const original = await git(root, 'rev-parse', 'HEAD'), land = await remoteHead(root, 'delivery')
  const result = await vibeLoop({ targetRoot: root, tag: 'save01', provider: 'codex', maxUnits: 1 }, { ...base, execute: complete, ci: () => assert.fail('no land push') })
  assert.equal(result.objectiveComplete, true, JSON.stringify([result.error, result.continuation]))
  assert.equal(result.codePushed, false)
  assert.equal(await remoteHead(root, 'delivery'), land)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), original)
  const { branch, head, pushed, remote } = result.sessionBranch
  assert.deepEqual([branch, head, pushed, remote], [result.sessionWorkspace.branch, await git(result.sessionWorkspace.root, 'rev-parse', 'HEAD'), true, 'origin'])
  assert.equal(await remoteHead(root, branch), head)
  assert.match(await git(root, 'show', head + ':' + result.report), /loop stopped:/)
  assert.equal(await git(root, 'show', head + ':T001.txt'), 'done')
  // The copy left after the unit and again with the closing report; neither is a land push.
  assert.deepEqual((await events(result)).filter((entry) => entry.type === 'session-branch-pushed').map((entry) => entry.at), ['unit', 'close'])
})

test('a cancelled loop still leaves its committed work on the remote work branch', async (t) => {
  const { root } = await project(t, 2)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- coord: session-ledger\n')
  await git(root, 'commit', '-qam', 'default publication settings')
  const land = await remoteHead(root, 'delivery')
  const stopped = await vibeLoop({ targetRoot: root, tag: 'stop01', provider: 'codex', maxUnits: 2 }, { ...base, ci: () => assert.fail('no land push'), execute: async (options, job) => {
    const done = await complete(options, job)
    await vibeLoop({ targetRoot: options.targetRoot, tag: 'stop01', stop: true })
    await new Promise((resolve) => setTimeout(resolve, 1150))
    return done
  } })
  assert.equal(stopped.reason, 'stop-file', stopped.error)
  assert.deepEqual([stopped.sessionBranch.pushed, await remoteHead(root, stopped.sessionBranch.branch)], [true, await git(stopped.sessionWorkspace.root, 'rev-parse', 'HEAD')])
  assert.equal(await git(root, 'show', `${stopped.sessionBranch.head}:T001.txt`), 'done'); assert.equal(await remoteHead(root, 'delivery'), land)
})

test('a failed closing copy cannot reuse a successful ready receipt as proof of publication', async (t) => {
  const { root } = await project(t)
  const result = await vibeLoop({ targetRoot: root, tag: 'save02', provider: 'codex', maxUnits: 1 }, {
    ...base, execute: complete, publishSession: async (context) => ({ pushed: false, remote: context.remote, branch: context.branch, head: await git(context.root, 'rev-parse', 'HEAD'), reason: 'push-failed', error: 'remote unavailable' }),
  })
  assert.equal(result.integration.sessionBranch.pushed, true)
  assert.equal(result.sessionBranch.pushed, false)
  assert.equal(result.objectiveComplete, false)
  assert.equal(result.continuation.kind, 'user')
  assert.ok(result.operationalErrors.some((entry) => entry.operation === 'session-push'))
  assert.notEqual(await remoteHead(root, result.sessionBranch.branch), result.sessionBranch.head)
  const retry = { tag: result.tag, targetRoot: result.sessionWorkspace.root }
  await assert.rejects(retrySessionPush({ ...retry, targetRoot: root }), /실패 기록/)
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const retried = await execute(process.execPath, [cli, 'vibe', 'session', 'publish', '--tag', retry.tag, '--json'], { cwd: retry.targetRoot })
  assert.equal(JSON.parse(retried.stdout).ok, true)
  assert.equal(await remoteHead(root, result.sessionBranch.branch), result.sessionBranch.head)
  // The retry sends the rest of the work copy too: the record another device goes on from.
  assert.equal(JSON.parse(retried.stdout).sessionBranch.record.pushed, true)
  assert.match(await git(root, 'ls-remote', 'origin', `refs/gusta/loops/${retry.tag}`), /refs\/gusta\/loops\/save02$/)
  await git(retry.targetRoot, 'commit', '--allow-empty', '-qm', 'later work')
  await assert.rejects(retrySessionPush(retry), /실패 기록/)
})

// Every finished task goes into the integration branch at its boundary (ARCH-27).
const NEXT = 'delivery-next'
const shared = async (t, count, edit = async () => {}) => {
  const value = await project(t, count), { root, temporary } = value, other = path.join(temporary, 'other')
  await edit(root)
  if (await git(root, 'status', '--porcelain')) { await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'prepare') }
  await git(root, 'push', '-q', 'origin', 'HEAD:delivery'); await git(root, 'fetch', '-q', 'origin'); await git(root, 'branch', '-f', 'delivery', 'HEAD')
  await execute('git', ['clone', '-q', '-b', 'delivery', path.join(temporary, 'origin.git'), other])
  for (const [key, item] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) await git(other, 'config', key, item)
  return { ...value, other, land: await remoteHead(root, 'delivery') }
}
const onNext = (root, file) => git(path.join(path.dirname(root), 'origin.git'), 'show', `refs/heads/${NEXT}:${file}`).catch(() => null)
// Another session's merge, made in the other clone.
const elsewhere = async (other, change) => {
  await git(other, 'fetch', '-q', 'origin'); await git(other, 'switch', '-q', '--detach', `origin/${NEXT}`)
  await change(other)
  await git(other, 'add', '-A'); await git(other, 'commit', '-qm', 'another session'); await git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${NEXT}`)
}
const finish = async (options, id, files = {}) => {
  const source = options.targetRoot
  await archiveTask(source, id)
  for (const [file, text] of Object.entries({ [`${id}.txt`]: 'done', ...files })) await writeFile(path.join(source, file), text)
  await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} complete`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
}
const merges = async (result) => (await events(result)).filter((entry) => entry.type.startsWith('integration-merge'))

test('two clones, one loop each: a finished task is with the other loop before its next unit, and what depends on it runs there', async (t) => {
  const { root, other, land } = await shared(t, 3, async (source) => {
    const file = path.join(source, 'spec/tasks/T002.example.md'), state = path.join(source, 'spec/STATE.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:T001'))
    await writeFile(state, (await readFile(state, 'utf8')).replace('| T002 | example | ARCH | - |', '| T002 | example | ARCH | T001 |'))
  })
  const units = []
  let second, started
  const running = new Promise((resolve) => { started = resolve })
  const first = await vibeLoop({ targetRoot: root, tag: 'one00001', provider: 'codex', maxUnits: 1, integrationWait: false }, { ...base, execute: async (options, job) => {
    second = vibeLoop({ targetRoot: other, tag: 'two00001', provider: 'codex', maxUnits: 2, integrationWait: false }, { ...base, execute: async (options, job) => {
      const id = job.brief.taskId
      units.push([id, await readFile(path.join(options.targetRoot, 'T001.txt'), 'utf8').catch(() => null)])
      if (units.length === 1) {
        started()
        for (let i = 0; i < 600 && await onNext(root, 'T001.txt') === null; i++) await new Promise((resolve) => setTimeout(resolve, 50))
        assert.equal(await remoteHead(root, 'delivery'), land)
      }
      return finish(options, id)
    } })
    await Promise.race([running, second])
    return finish(options, job.brief.taskId)
  } })
  const last = await second
  assert.deepEqual(units, [['T003', null], ['T002', 'done']], JSON.stringify([first.error, last.error, last.reason]))
  assert.deepEqual((await merges(first)).map(({ type, task }) => [type, task]), [['integration-merged', 'T001']])
  assert.deepEqual((await merges(last)).map(({ type, task }) => [type, task]), [['integration-merged', 'T003'], ['integration-merged', 'T002']])
  for (const id of ['T001', 'T002', 'T003']) assert.equal(await onNext(root, `${id}.txt`), 'done')
})

test('a task whose review asked for a change stays off the integration branch until its repair is done', async (t) => {
  const { root } = await shared(t, 1), units = []
  const result = await vibeLoop({ targetRoot: root, tag: 'rev00001', provider: 'codex', maxUnits: 2, review: 'all', integrationWait: false }, { ...base, execute: async (options, job) => {
    if (job.role === 'reviewer') return { exitCode: 0, result: { verdict: job.taskId === 'T001' ? 'changes_requested' : 'approved', summary: 'reviewed', findings: job.taskId === 'T001' ? [{ priority: 'P1', where: 'T001.txt:1', message: 'Wrong.' }] : [] } }
    units.push([job.brief.taskId, await onNext(root, 'T001.txt')])
    return finish(options, job.brief.taskId)
  } })
  assert.deepEqual(units, [['T001', null], ['T002', null]], result.error)
  assert.deepEqual((await merges(result)).map(({ type, task, held }) => [type, task, held?.reason, held?.task]), [['integration-merge-waits', 'T001', 'review-repair', 'T002'], ['integration-merged', 'T002', undefined, undefined]])
  assert.deepEqual([await onNext(root, 'T001.txt'), await onNext(root, 'T002.txt')], ['done', 'done'])
})

test('every conflict with the integration branch gets one merge unit on the session branch, and the work is merged after it', async (t) => {
  const { root, other } = await shared(t, 2), units = []
  const result = await vibeLoop({ targetRoot: root, tag: 'con00001', provider: 'codex', maxUnits: 4, integrationWait: false }, { ...base, execute: async (options, job) => {
    units.push(job.recovery?.reason ?? job.brief.taskId)
    if (!job.recovery) {
      const id = job.brief.taskId
      await elsewhere(other, (clone) => writeFile(path.join(clone, `${id}.txt`), 'theirs'))
      return finish(options, id)
    }
    const { land, behind, conflicts: [file] } = job.recovery, source = options.targetRoot
    assert.equal(land, `refs/remotes/origin/${NEXT}`)
    await assert.rejects(git(source, 'merge', '--no-edit', behind))
    await writeFile(path.join(source, file), 'both'); await git(source, 'add', '.'); await git(source, 'commit', '-qm', 'resolve')
    return { exitCode: 0, result: { kind: 'fix', id: '-', outcome: 'completed', pushed: false, next: '' } }
  } })
  assert.deepEqual(units, ['T001', 'land-conflict', 'T002', 'land-conflict'], result.error)
  assert.deepEqual((await merges(result)).map(({ type, task, reason, conflicts }) => [type, task, reason, conflicts]), ['T001', 'T002'].flatMap((id) => [['integration-merge-waits', id, 'conflict', [`${id}.txt`]], ['integration-merged', id, undefined, undefined]]))
  assert.deepEqual([await onNext(root, 'T001.txt'), await onNext(root, 'T002.txt')], ['both', 'both'])
})

for (const repaired of [true, false]) test(`a spec error that only the merge has gets one repair unit, and nothing is merged before it is gone (${repaired ? 'repaired' : 'not repaired'})`, async (t) => {
  const arch = 'spec/ssot/ARCH.md', task = 'spec/tasks/T002.example.md', extra = '- ARCH-2 [o] Second rule.\n'
  const { root, other } = await shared(t, 2, async (source) => writeFile(path.join(source, arch), (await readFile(path.join(source, arch), 'utf8')).replace('\n## chg', `${extra}\n## chg`)))
  const units = [], swap = async (source, file, from, to) => writeFile(path.join(source, file), (await readFile(path.join(source, file), 'utf8')).replace(from, to))
  const result = await vibeLoop({ targetRoot: root, tag: 'lint0001', provider: 'codex', maxUnits: 2, integrationWait: false }, { ...base, execute: async (options, job) => {
    const source = options.targetRoot
    units.push([job.recovery?.reason ?? job.brief.taskId, await onNext(root, 'T001.txt')])
    if (job.recovery) {
      assert.match(job.recovery.violations.join('\n'), /ARCH-2/)
      if (repaired) await swap(source, task, 'ssot:ARCH-2', 'ssot:ARCH-1')
      await git(source, 'commit', '--allow-empty', '-qam', 'repair')
      return { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'completed', pushed: false, next: '' } }
    }
    // Each side is valid alone: they drop the rule, this one starts to use it.
    await elsewhere(other, (clone) => swap(clone, arch, extra, ''))
    await swap(source, task, 'ssot:ARCH-1', 'ssot:ARCH-2')
    return finish(options, 'T001')
  } })
  assert.deepEqual(units, [['T001', null], ['spec-gate', null]], result.error)
  assert.equal(await onNext(root, 'T001.txt'), repaired ? 'done' : null)
  assert.equal((await events(result)).filter((entry) => entry.type === 'task-parked').length, repaired ? 0 : 1)
})

test('work this session merged is still its own to land after another session merged on top of it', async (t) => {
  const { root, other } = await shared(t, 1)
  const result = await vibeLoop({ targetRoot: root, tag: 'top00001', provider: 'codex', maxUnits: 3, integrationPollMs: 1 }, { ...base, execute: (options, job) => finish(options, job.brief.taskId),
    merge: async (options) => {
      const merged = await mergeIntegration(options)
      await elsewhere(other, (clone) => writeFile(path.join(clone, 'top.txt'), 'top'))
      return merged
    } })
  assert.equal(result.integration?.ok, true, JSON.stringify([result.reason, result.error, result.integration]))
  assert.equal(await git(root, 'show', `${await remoteHead(root, 'delivery')}:T001.txt`), 'done')
})
