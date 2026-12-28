import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, git, execute, archiveTask } from './helpers/vibe-fixture.mjs'
import { vibeIntegration, mergeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { holdIntegration, UNREACHABLE_LIMIT_MS } from '../src/loop-integration.mjs'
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

test('push-each-unit publishes the session branch after every unit, and a session that is not last ends without waiting and says who works', async (t) => {
  const { root } = await project(t, 2)
  const peer = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'peer0002' })
  await writeFile(path.join(peer.root, 'peer.txt'), 'peer\n'); await git(peer.root, 'add', '.'); await git(peer.root, 'commit', '-qm', 'peer work')
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'push0001', provider: 'codex', maxUnits: 2, pushEachUnit: true, integrationPollMs: 1 }, { ...base,
    execute: async (options, job) => {
      // What the remote holds when the next unit starts: everything the earlier units and the host committed.
      const branch = await git(options.targetRoot, 'symbolic-ref', '--short', 'HEAD')
      seen.push([await git(options.targetRoot, 'rev-parse', 'HEAD'), await remoteHead(root, branch)])
      return complete(options, job)
    },
    sleep: async () => assert.fail('a finished loop does not wait for the peer') })
  assert.equal(seen.length, 2)
  assert.equal(seen[0][1], null)
  assert.equal(seen[1][1], seen[1][0], 'after the first unit the remote session branch equals the local head')
  assert.deepEqual([result.integration.reason, result.integration.working.map(({ tag }) => tag)], ['merged', ['peer0002']], JSON.stringify(result.integration))
  const session = result.sessionWorkspace.root, branch = await git(session, 'symbolic-ref', '--short', 'HEAD')
  assert.equal(await remoteHead(root, branch), await git(session, 'rev-parse', 'HEAD'), 'the closing report is on the remote too')
  assert.notEqual(await remoteHead(root, 'delivery'), result.integration.landed ?? 'never-landed')
  const report = await readFile(path.join(session, result.report), 'utf8')
  assert.match(report, /- shared integration: merged into delivery-next.*peer0002@/)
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

test('after finish: a lost race is tried again at once, only a remote that does not answer is waited for, ten minutes at most', async () => {
  let clock = 0
  const sleeps = [], told = []
  const run = async (first, results, extra = {}) => {
    clock = 0; sleeps.length = told.length = 0
    return holdIntegration(first, { finish: async () => results.length > 1 ? results.shift() : results[0], sleep: async (ms) => { sleeps.push(ms); clock += ms }, now: () => clock, deadline: () => 7200000, onWait: async (state) => told.push(state.reason), ...extra })
  }
  // What another session or the owner has to do is waited for by nobody.
  for (const reason of ['integration-failed', 'integration-owned', 'integration-checking', 'waiting-agent', 'waiting-pr', 'conflict', 'held', 'others-work']) {
    const first = { ok: false, waiting: true, reason }
    assert.deepEqual([await run(first, [{ ok: true }]), sleeps.length], [{ result: first, retries: 0, waited: false }, 0], reason)
  }
  assert.deepEqual([(await run({ ok: false, reason: 'land-moved' }, [{ ok: false, reason: 'outpaced' }, { ok: true, landed: 'x' }])).retries, sleeps.length], [2, 0])
  assert.deepEqual([(await run({ ok: false, reason: 'outpaced' }, [{ ok: false, reason: 'outpaced' }])).retries, sleeps.length], [5, 0])
  const back = await run({ ok: false, reason: 'unavailable' }, [{ ok: false, reason: 'coordination-unknown' }, { ok: true, landed: 'x' }])
  assert.deepEqual([back.result.ok, back.retries, told, sleeps], [true, 2, ['unavailable'], [30000, 30000]])
  const gone = await run({ ok: false, reason: 'push-failed' }, [{ ok: false, reason: 'push-failed' }])
  assert.deepEqual([gone.result.reason, clock, UNREACHABLE_LIMIT_MS, told.length], ['push-failed', 600000, 600000, 1])
  assert.deepEqual([(await run({ ok: false, reason: 'push-failed' }, [{ ok: false, reason: 'push-failed' }], { deadline: () => 45000 })).result.ok, clock], [false, 45000])
  // The settings keep the record from this device: waiting changes nothing.
  assert.equal((await run({ ok: false, reason: 'coordination-unknown', cause: 'push-disabled' }, [])).waited, false)
})

test('a remote that stays away ends the loop after ten minutes, with the work on its own branch and the run saying so', async (t) => {
  const { root, temporary } = await project(t), origin = path.join(temporary, 'origin.git')
  let ahead = 0
  const result = await vibeLoop({ targetRoot: root, tag: 'away0001', provider: 'codex', maxUnits: 1 }, { ...base, now: () => Date.now() + ahead, sleep: async (ms) => { ahead += ms },
    execute: async (options, job) => { const done = await complete(options, job); await rename(origin, `${origin}.away`); return done } })
  assert.deepEqual([result.reason, result.integration.reason, result.integration.branch], ['integration-waiting', 'remote-unreachable', result.sessionWorkspace.branch], JSON.stringify([result.error, result.integration]))
  assert.ok(ahead > UNREACHABLE_LIMIT_MS - 60000 && ahead <= UNREACHABLE_LIMIT_MS, `${ahead} ms`)
  assert.match(result.continuation.next, new RegExp(`remote did not answer.*${result.sessionWorkspace.branch}`))
  assert.match(await readFile(path.join(result.sessionWorkspace.root, result.report), 'utf8'), /landing waits: remote-unreachable.*vibe integration finish --tag away0001/)
  assert.equal(await git(result.sessionWorkspace.root, 'show', 'HEAD:T001.txt'), 'done')
  // Once it answers, one finish in that worktree does the rest.
  await rename(`${origin}.away`, origin)
  const landed = await vibeIntegration({ targetRoot: result.sessionWorkspace.root, step: 'finish', tag: 'away0001' })
  assert.deepEqual([landed.ok, await remoteHead(root, 'delivery')], [true, landed.landed], JSON.stringify(landed))
})

test('a loop stopped at once merges nothing new and does not close; one stopped after its unit does both when it is the last', async (t) => {
  for (const [stop, tag] of [['stop', 'halt0001'], ['stopAfterUnit', 'soft0001']]) await t.test(stop, async (t) => {
    const { root } = await project(t, 2), land = await remoteHead(root, 'delivery')
    const result = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 2 }, { ...base, execute: async (options, job) => {
      const done = await complete(options, job)
      await vibeLoop({ targetRoot: options.targetRoot, tag, [stop]: true })
      return done
    } })
    assert.equal(result.units, 1, result.error)
    const holds = async (branch) => git(root, 'show', `${await remoteHead(root, branch)}:T001.txt`).catch(() => null)
    if (stop === 'stop') assert.deepEqual([result.integration, await holds('delivery-next'), await remoteHead(root, 'delivery')], [null, null, land])
    else assert.deepEqual([result.reason, result.integration.landed, await holds('delivery'), await holds('delivery-next')], ['stop-after-unit', await remoteHead(root, 'delivery'), 'done', 'done'], JSON.stringify([result.error, result.integration]))
  })
})

test('a run that ends in the middle of a task lands what it finished before, and the open task stays on its branch', async (t) => {
  const { root } = await project(t, 2)
  const result = await vibeLoop({ targetRoot: root, tag: 'half0001', provider: 'codex', maxUnits: 2 }, { ...base, execute: async (options, job) => {
    const id = job.brief.taskId, source = options.targetRoot
    if (id === 'T001') return complete(options, job)
    await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
    await writeFile(path.join(source, 'half.txt'), 'half'); await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} half`)
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'continue', pushed: false, next: 'the rest' } }
  } })
  assert.equal(result.error, null)
  assert.deepEqual([result.integration.ok, result.integration.landed, result.integration.unfinished?.held], [true, await remoteHead(root, 'delivery'), { reason: 'task-open', task: 'T002' }], JSON.stringify(result.integration))
  assert.deepEqual([await git(root, 'show', `${result.integration.landed}:T001.txt`), await git(root, 'show', `${result.integration.landed}:half.txt`).catch(() => null)], ['done', null])
  assert.equal(await git(result.sessionWorkspace.root, 'show', 'HEAD:half.txt'), 'half')
  assert.equal(result.objectiveComplete, false)
})

test('what a run merged before it ended inside a task never lands without the observation that work requires', async (t) => {
  const { root } = await project(t, 2), land = await remoteHead(root, 'delivery')
  const look = { id: 'T001-look', scenario: 'Open the view', steps: ['Open the candidate'], expected: 'It renders', status: 'not-run', reason: 'Needs a host', stage: 'integration', required: true, owner: 'human' }
  const result = await vibeLoop({ targetRoot: root, tag: 'half0002', provider: 'codex', maxUnits: 2 }, { ...base, execute: async (options, job) => {
    const id = job.brief.taskId, source = options.targetRoot
    if (id === 'T001') { const done = await complete(options, job); return { ...done, result: { ...done.result, agentChecks: [look] } } }
    await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
    await writeFile(path.join(source, 'half.txt'), 'half'); await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} half`)
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'continue', pushed: false, next: 'the rest' } }
  } })
  assert.equal(result.error, null)
  assert.deepEqual([result.integration.reason, result.integration.gate?.agentChecks.map(({ id }) => id), await remoteHead(root, 'delivery')], ['waiting-agent', ['T001-look'], land], JSON.stringify(result.integration))
  const waived = await vibeIntegration({ targetRoot: root, step: 'approve', token: result.integration.gate.token, waive: ['T001-look'] })
  assert.deepEqual([waived.ok, await git(root, 'show', `${await remoteHead(root, 'delivery')}:T001.txt`)], [true, 'done'], JSON.stringify(waived))
})

test('the last session closes the work of others also when it did nothing itself', async (t) => {
  const { root } = await project(t, 1)
  const idle = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'idle0001' }), peer = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'peer0003' })
  await writeFile(path.join(peer.root, 'peer.txt'), 'peer'); await git(peer.root, 'add', '.'); await git(peer.root, 'commit', '-qm', 'peer work')
  assert.equal((await vibeIntegration({ targetRoot: peer.root, step: 'finish', tag: 'peer0003' })).reason, 'merged')
  const result = await vibeLoop({ targetRoot: root, tag: 'idle0001', provider: 'codex', maxUnits: 1, tasks: ['T001'] }, { ...base, execute: async (options, job) => {
    await vibeInbox({ targetRoot: options.targetRoot, step: 'add', tag: options.tag, kind: 'parked', ref: [job.brief.taskId], text: 'needs the owner' })
    return { exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'parked', pushed: false, next: '' } }
  } })
  assert.equal(result.sessionWorkspace.root, idle.root)
  const landed = await remoteHead(root, 'delivery')
  assert.deepEqual([result.integration?.landed, await git(root, 'show', `${landed}:peer.txt`)], [landed, 'peer'], JSON.stringify([result.error, result.reason, result.integration]))
})

test('a loop whose closing needs a human-only check tells the owner once and ends; one approve command lands it', async (t) => {
  const { root } = await project(t)
  const look = { id: 'look', scenario: 'Open the board', steps: ['Open the candidate view at 390 wide'], expected: 'The board looks right', status: 'not-run', reason: 'Only a person can judge the look', owner: 'human' }
  const result = await vibeLoop({ targetRoot: root, tag: 'look0001', provider: 'codex', maxUnits: 1 }, { ...base, sleep: async () => assert.fail('nobody waits for the observation'),
    execute: async (options, job) => ({ ...(await complete(options, job)), result: { kind: 'task', id: job.brief.taskId, outcome: 'completed', pushed: false, next: '', agentChecks: [look] } }) })
  assert.deepEqual([result.reason, result.integration.reason, result.objectiveComplete], ['integration-waiting', 'waiting-agent', false], JSON.stringify([result.error, result.integration]))
  const notices = (await events(result)).filter((entry) => entry.type === 'integration-attention')
  assert.equal(notices.length, 1)
  assert.deepEqual(notices[0].attention[0].checks.map(({ id, owner }) => [id, owner]), [['look', 'human']])
  assert.match(notices[0].attention[0].commands.join('\n'), /vibe integration approve --token \S+ --file <accept file>/)
  // The owner reads the notice, fills in the generated accept file and pastes one command.
  const pending = await vibeIntegration({ targetRoot: root, step: 'pending' }), file = JSON.parse(await readFile(pending.acceptFile, 'utf8'))
  Object.assign(file.checks[0], { status: 'pass', observed: 'The board looks right at 390 wide', evidence: ['look-390.png'] })
  await writeFile(pending.acceptFile, JSON.stringify(file))
  const approved = await vibeIntegration({ targetRoot: root, step: 'approve', file: pending.acceptFile })
  assert.deepEqual([approved.ok, await remoteHead(root, 'delivery')], [true, approved.landed], JSON.stringify(approved))
  assert.equal(await git(root, 'show', `${approved.landed}:T001.txt`), 'done')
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

// What a finished run leaves: its session branch, what the land branch holds and the record under the Git directory.
const left = async (root, result) => {
  const session = result.sessionWorkspace.root
  return { head: await git(session, 'rev-parse', 'HEAD'), dirty: await git(session, 'status', '--porcelain'),
    ahead: await git(session, 'log', '--format=%s', `${result.integration.landed}..HEAD`),
    record: JSON.parse(await readFile(result.manifest, 'utf8')), report: await git(root, 'show', `${result.integration.landed}:${result.report}`) }
}

for (const push of [true, false]) test(`after a ${push ? 'pushed' : 'local'} landing the loop commits nothing more: the run record holds the reason and the landed report names it`, async (t) => {
  const { root } = await project(t)
  if (!push) {
    await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- coord: session-ledger\n')
    await git(root, 'commit', '-qam', 'default publication settings')
  }
  const result = await vibeLoop({ targetRoot: root, tag: 'done0001', provider: 'codex', maxUnits: 3 }, { ...base, execute: complete })
  const { head, dirty, ahead, record, report } = await left(root, result)
  assert.deepEqual([head, dirty, ahead], [result.integration.landed, '', ''], JSON.stringify([result.error, result.reason]))
  assert.equal(await git(root, 'rev-list', '--count', `${push ? await remoteHead(root, 'delivery') : 'delivery'}..${head}`), '0')
  // Nothing new goes out after a pushed landing; a local one is still copied at its landed head.
  const copied = await remoteHead(root, result.sessionWorkspace.branch)
  if (push) assert.equal(await git(result.sessionWorkspace.root, 'rev-list', '--count', `${head}..${copied}`), '0')
  else assert.equal(copied, head)
  assert.equal(result.objectiveComplete, true, JSON.stringify(result.continuation))
  assert.deepEqual([result.reason, record.reason, (await events(result)).find((entry) => entry.type === 'stopped').reason], ['no-work', 'no-work', 'no-work'])
  assert.match(report, /^- loop stopped: no-work/m)
  assert.doesNotMatch(report, /\bto:-/)
  assert.equal(record.reportLines, undefined)
})

test('what is known only after the landing goes to the run record, not to a commit', async (t) => {
  const { root } = await project(t)
  const look = { id: 'T001-live', scenario: 'Open the released view', steps: ['Open it'], expected: 'It renders', status: 'not-run', reason: 'Needs the landed build', stage: 'post-land', required: true, owner: 'human' }
  const result = await vibeLoop({ targetRoot: root, tag: 'post0001', provider: 'codex', maxUnits: 1 }, { ...base,
    execute: async (options, job) => { const done = await complete(options, job); return { ...done, result: { ...done.result, agentChecks: [look] } } },
    ci: async ({ commit }) => ({ ok: true, outcome: 'unchecked', reason: 'no-auth', hint: 'No authenticated transport.', commit, runUrl: null, checkUrl: 'https://example.test/commit' }) })
  const { head, ahead, record, report } = await left(root, result)
  assert.deepEqual([head, ahead], [result.integration.landed, ''], JSON.stringify([result.error, result.reason]))
  assert.deepEqual(record.reportLines, [`- check CI later: ${head} https://example.test/commit — No authenticated transport.`,
    `- post-land check T001-live: Open the released view — CI ${head} unchecked https://example.test/commit`])
  assert.match(report, /^- post-land check T001-live: Open the released view — after the next land push$/m)
  assert.doesNotMatch(report, /check CI later|unchecked/)
})

test('a CI wait cancelled after the landing leaves the branch as landed: the run record holds the final reason', async (t) => {
  const { root } = await project(t)
  const result = await vibeLoop({ targetRoot: root, tag: 'cut00001', provider: 'codex', maxUnits: 1 }, { ...base, execute: complete, ci: async () => ({ ok: false, outcome: 'cancelled' }) })
  const { head, ahead, record, report } = await left(root, result)
  assert.deepEqual([head, ahead, result.reason, record.reason], [await remoteHead(root, 'delivery'), '', 'failed', 'failed'], JSON.stringify(result.error))
  assert.match(report, /^- loop stopped: max-units/m)
})

test('a repair queued after a failed CI run is new work: its commit and the report commit stay and are copied', async (t) => {
  const { root } = await project(t)
  const result = await vibeLoop({ targetRoot: root, tag: 'red00001', provider: 'codex', maxUnits: 1 }, { ...base, execute: complete, ci: async () => ({ ok: false, outcome: 'failure', jobs: [] }) })
  const { head, record } = await left(root, result)
  const ahead = (await git(result.sessionWorkspace.root, 'log', '--reverse', '--format=%s', `${result.integration.landed}..HEAD`)).split('\n')
  assert.match(ahead[0], /^gusta-create-task T002: Fix CI failure/, JSON.stringify([result.error, ahead]))
  assert.deepEqual(ahead.slice(1), ['vibe red00001: stopped (failed)'])
  assert.equal(await remoteHead(root, result.sessionWorkspace.branch), head)
  assert.match(await git(root, 'show', `${head}:${result.report}`), /^- loop stopped: failed/m)
  assert.equal(record.reportLines, undefined)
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
  // Another session works, so this one merges without a landing and still has a closing commit to copy.
  await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'peer0004' })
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
