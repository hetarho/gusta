import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { vibeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { holdIntegration, waitIntegrationChange, publishSessionBranch } from '../src/loop-integration.mjs'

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
const base = { preflight: async () => ({ ok: true, checks: [] }), ci: async (options) => ({ ok: true, outcome: 'success', commit: options.commit, ms: 1 }) }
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

test('the session branch is never published where code push is off or the branch is land', async () => {
  const context = (branch, branches) => ({ root: '/nowhere', remote: 'origin', branch, branches: { land: 'delivery', coord: 'ledger', push: true, via: 'merge', ...branches } })
  assert.deepEqual(await publishSessionBranch(context('gusta/start/x', { push: false })), { pushed: false, reason: 'push-disabled' })
  assert.deepEqual(await publishSessionBranch(context('delivery')), { pushed: false, reason: 'not-a-session-branch', branch: 'delivery' })
  assert.deepEqual(await publishSessionBranch({ ...context('gusta/start/x'), remote: null }), { pushed: false, reason: 'no-remote' })
})
