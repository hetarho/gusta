import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { machines, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { openClosing, mergedWork, stalledRepairs, closingEnd, handEntry, enterWaiting } from '../src/integration-closing.mjs'
import { openIntegrationBranch } from '../src/integration-branch.mjs'
import { recordLanded, recordTaskDone, coordView } from '../src/vibe-coord.mjs'
import { runRemote } from '../src/session-publish.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { gitInput as input } from '../src/workspace.mjs'
import { finalizeIntegration } from '../src/integration-run.mjs'
import { STALE_MINUTES } from '../src/coord-doc.mjs'

const NAME = 'main-next', NOW = '2026-01-10T12:00:00.000Z'
const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60000).toISOString()
const commit = async (root, file, text = `${file}\n`) => {
  await writeFile(path.join(root, file), text)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', `edit ${file}`)
  return git(root, 'rev-parse', 'HEAD')
}
const holds = (root, ref, sha) => git(root, 'merge-base', '--is-ancestor', sha, ref).then(() => true, () => false)
// A session of a clone on its own branch: its store and the rules of its end. at: the time of its writes.
async function session(root, tag, { at = NOW, ...injected } = {}) {
  await git(root, 'switch', '-q', '-C', tag)
  const context = await vibeSession({ targetRoot: root }), deps = { now: () => at, ...injected }
  const store = await openIntegration(context, deps)
  return { root, tag, context, store, id: await store.participantId(tag), closing: openClosing(context, store, deps) }
}
// What a session does before it ends: take the integration branch in, then push its own work there.
async function merge(root, file) {
  await git(root, 'fetch', '-q', 'origin')
  await git(root, 'merge', '-q', '--no-edit', `origin/${NAME}`)
  if (file) await commit(root, file)
  await git(root, 'push', '-q', 'origin', `HEAD:refs/heads/${NAME}`)
  return git(root, 'rev-parse', 'HEAD')
}
// Two clones of a project that lands on main, with the integration branch GUSTA created.
async function project(t, { push = true, deploy = 'live' } = {}) {
  const value = await machines(t), { a, b } = value
  await commit(a, 'spec/SETTINGS.md', `# SETTINGS\n- land: main\n- push: ${push}\n${deploy ? `- deploy: ${deploy}\n` : ''}`)
  await git(a, 'push', '-q', 'origin', 'main'); await git(b, 'pull', '-q', '--ff-only')
  await openIntegrationBranch(await vibeSession({ targetRoot: a }))
  return { ...value, land: await git(a, 'rev-parse', 'HEAD') }
}
const participants = async ({ store }) => (await store.read()).state.participants
// Check the candidate of a claim and land it.
async function land({ store }, gate) {
  const built = await store.candidate(gate.token)
  assert.equal(built.ok, true, JSON.stringify(built))
  assert.equal((await store.checked(gate.token, [{ ok: true, command: 'full check' }])).value.gate.phase, 'verified')
  const landed = await store.complete({ token: gate.token, candidate: built.gate.candidate })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  return { candidate: built.gate.candidate, landed: landed.value.landed }
}
const CHECK = { id: 'flow', scenario: 'Open the view', steps: ['Open the candidate'], expected: 'It renders', status: 'not-run', reason: 'Needs a host', required: false }

test('the first session to end names the one that works; the last gets one fixed commit with both and lands it', async (t) => {
  const { a, b, remote } = await project(t)
  const one = await session(a, 'one'), two = await session(b, 'two')
  await archiveTask(a, 'T001')
  const first = await merge(a, 'one.txt')
  await recordTaskDone(one.context, { tag: 'one', task: 'T001', commit: first })
  await two.store.register({ tag: 'two' })
  const ended = await one.closing.endMerged({ tag: 'one', verificationCommands: ['node --version'], agentChecks: [CHECK] })
  assert.deepEqual([ended.ok, ended.value], [true, { id: one.id, working: [{ id: two.id, tag: 'two', host: ended.value.working[0].host, branch: 'two', at: NOW }] }])
  assert.deepEqual([(await participants(one))[one.id].status, (await participants(one))[one.id].reason, (await one.store.read()).state.gate], ['paused', 'merged', null])

  const tip = await merge(b, 'two.txt')
  const { gate, working } = (await two.closing.endMerged({ tag: 'two' })).value
  assert.deepEqual([working, gate.owner, gate.ownerId, gate.phase, gate.closing], [[], 'two', two.id, 'preparing', { branch: NAME, tip }])
  assert.deepEqual(gate.cohort.map((entry) => [entry.tag, entry.head, entry.verificationCommands, entry.agentChecks.map(({ id }) => id)]).sort(), [['one', first, ['node --version'], ['flow']], ['two', tip, [], []]])
  // What is merged from here on belongs to the next closing: also newer work of a listed session.
  await archiveTask(a, 'T002')
  const newer = await merge(a, 'newer.txt')
  await recordTaskDone(one.context, { tag: 'one', task: 'T002', commit: newer })
  const during = await one.closing.endMerged({ tag: 'one' })
  assert.deepEqual([during.value.working, during.value.gate, during.value.closing], [[], undefined, { token: gate.token, owner: 'two', phase: 'preparing' }])

  const { candidate, landed } = await land(two, gate)
  assert.deepEqual([candidate, landed, await git(remote, 'rev-parse', 'main')], [tip, tip, tip])
  const after = await participants(two)
  assert.deepEqual([after[two.id].status, after[two.id].landed, after[one.id].status, after[one.id].reason, after[one.id].head, after[one.id].landed], ['landed', tip, 'paused', 'merged', newer, undefined])
  assert.deepEqual((await recordLanded(two.context, landed)).landed, ['T001'])
  assert.deepEqual((await coordView(two.context)).doc.unlanded.map(({ id }) => id), ['T002'])
  // The newer work is closed by whoever ends last after that.
  const again = (await two.closing.endMerged({ tag: 'two' })).value.gate
  assert.deepEqual([again.closing.tip, again.cohort.map(({ tag }) => tag)], [newer, ['one']])
  // A repair by the closing session can bring a check of its own, though none of its work is in there.
  const built = await two.store.candidate(again.token)
  await two.store.checked(again.token, [{ ok: false, command: 'full check' }])
  const fix = await commit(built.root, 'fix.txt')
  const repaired = await two.store.repair({ token: again.token, candidate: fix, root: built.root, expected: built.gate.candidate, reuse: true, agentChecks: [{ ...CHECK, id: 'fix-view' }] })
  assert.deepEqual([repaired.ok, repaired.value?.gate.cohort.map(({ tag, agentChecks }) => [tag, agentChecks.map(({ id }) => id)])], [true, [['one', ['flow']], ['two', ['fix-view']]]], JSON.stringify(repaired))
})

test('of two sessions that end at once exactly one gets the closing, whichever write is first', async (t) => {
  for (const order of [['one', 'two'], ['two', 'one']]) await t.test(`${order[0]} is first`, async (t) => {
    const { a, b } = await project(t)
    // The late session has read the record with the other one still working when that one ends.
    let race = null
    const late = async (args) => {
      if (race && args.includes('--atomic')) { const other = race; race = null; await other() }
      return runRemote(await vibeSession({ targetRoot: b }), args)
    }
    const early = await session(a, order[0]), last = await session(b, order[1], { remote: late })
    await early.store.register({ tag: early.tag }); await last.store.register({ tag: last.tag })
    await merge(a, 'early.txt'); const tip = await merge(b, 'late.txt')
    let first
    const register = last.store.register
    last.store.register = async (options) => { const value = await register(options); race = async () => { first = await early.closing.endMerged({ tag: early.tag }) }; return value }
    const second = await last.closing.endMerged({ tag: last.tag })
    assert.deepEqual([first.ok, first.value.working.map(({ tag }) => tag), first.value.gate], [true, [last.tag], undefined])
    assert.deepEqual([second.ok, second.value.working, second.value.gate.closing.tip, second.value.gate.cohort.length], [true, [], tip, 2])
  })
  await t.test('with no order given', async (t) => {
    const { a, b } = await project(t), pair = [await session(a, 'one'), await session(b, 'two')]
    for (const one of pair) { await one.store.register({ tag: one.tag }); await merge(one.root, `${one.tag}.txt`) }
    const ends = await Promise.all(pair.map(({ closing, tag }) => closing.endMerged({ tag })))
    assert.equal(ends.filter((entry) => entry.ok).length, 2, JSON.stringify(ends))
    assert.equal(ends.filter((entry) => entry.value.gate).length, 1)
  })
})

test('a quiet, ended, withdrawn, unregistered or outside session does not count as working', async (t) => {
  const { a, b } = await project(t)
  const quiet = await session(b, 'quiet', { at: ago(STALE_MINUTES) }); await quiet.store.register({ tag: 'quiet' })
  const ended = await session(b, 'ended'); await ended.store.register({ tag: 'ended' }); await ended.store.close({ tag: 'ended' })
  const improvement = await session(b, 'improvement'); await improvement.store.register({ tag: 'improvement', kind: 'self-improve-remote' })
  const live = await session(b, 'live', { at: ago(STALE_MINUTES - 1) }); await live.store.register({ tag: 'live' })
  const past = await session(b, 'past'); const ahead = await commit(b, 'past.txt'); await past.store.register({ tag: 'past' }); await past.store.close({ tag: 'past' })
  const gone = await session(b, 'gone'); await commit(b, 'gone.txt'); await gone.store.register({ tag: 'gone' }); await gone.store.withdraw({ tag: 'gone' })
  const stranger = await session(b, 'stranger'); await commit(b, 'stranger.txt')
  const last = await session(a, 'last')
  assert.deepEqual([(await last.closing.endMerged({ tag: 'last' })).value.working.map(({ tag }) => tag), (await last.store.read()).state.gate], [['live'], null])
  await live.store.close({ tag: 'live' })
  assert.deepEqual((await last.closing.endMerged({ tag: 'last' })).value, { id: last.id, working: [], nothing: true })
  const tip = await merge(a, 'last.txt')
  const { gate } = (await last.closing.endMerged({ tag: 'last' })).value
  assert.equal(gate.via, 'merge')
  // A session with commits past the fixed one is not in it and keeps its state.
  assert.deepEqual(gate.cohort.map(({ tag }) => tag).sort(), ['ended', 'last', 'live', 'quiet'])
  await land(last, gate)
  const after = await participants(last)
  assert.deepEqual([after[past.id].status, after[past.id].head, after[improvement.id].status, after[gone.id].status, after[quiet.id].status, after[last.id].landed, after[stranger.id]], ['paused', ahead, 'working', 'withdrawn', 'landed', tip, undefined])
})

test('the fixed commit has land taken in, and work the branch lacks ends nothing', async (t) => {
  const { a, b } = await project(t)
  const one = await session(a, 'one')
  const own = await commit(a, 'one.txt')
  assert.equal((await one.closing.endMerged({ tag: 'one' })).reason, 'head-not-merged')
  assert.equal((await participants(one))[one.id].status, 'working')
  const tip = await merge(a)
  assert.equal(tip, own)
  const planned = await commit(b, 'planned.txt'); await git(b, 'push', '-q', 'origin', 'HEAD:main')
  const { gate } = (await one.closing.endMerged({ tag: 'one' })).value
  assert.deepEqual([gate.base, gate.closing.tip], [planned, tip])
  const { landed } = await land(one, gate)
  assert.deepEqual([await holds(a, landed, planned), await holds(a, landed, tip)], [true, true])
})

test('closeNow closes what is merged and leaves the sessions that work as they are', async (t) => {
  const { a, b } = await project(t)
  const one = await session(a, 'one'), two = await session(b, 'two')
  const merged = await merge(b, 'two.txt')
  await one.store.register({ tag: 'one' }); await two.store.register({ tag: 'two' })
  const before = await participants(one)
  const { gate } = (await one.closing.closeNow({ tag: 'one' })).value
  assert.deepEqual([gate.closing.tip, gate.cohort.map(({ tag }) => tag).sort()], [merged, ['one', 'two']])
  assert.deepEqual(await participants(one), before)
  assert.equal((await two.closing.closeNow({ tag: 'two' })).reason, 'integration-owned')
  // The listed session goes on during the closing: its signal and its new commits are recorded.
  const next = await commit(b, 'next.txt')
  assert.equal((await two.store.register({ tag: 'two' })).ok, true)
  await land(one, gate)
  const after = await participants(one)
  assert.deepEqual([after[one.id], after[two.id].status, after[two.id].head], [before[one.id], 'working', next])
  assert.deepEqual((await one.closing.closeNow({ tag: 'one' })).value, { nothing: true })
})

test('a session that went on after its merge is in the closing with the head, observations and commands of that merge', async (t) => {
  const { a, b } = await project(t), required = { ...CHECK, required: true }
  const one = await session(a, 'one'), two = await session(b, 'two')
  const merged = await merge(b, 'two.txt')
  await two.store.register({ tag: 'two', verificationCommands: ['node --version'] })
  assert.equal((await two.closing.recordMerged({ tag: 'two', head: merged, agentChecks: [required] })).ok, true)
  const next = await commit(b, 'next.txt')
  await two.store.register({ tag: 'two' })
  await one.store.register({ tag: 'one' })
  const { gate } = (await one.closing.closeNow({ tag: 'one' })).value, member = gate.cohort.find(({ tag }) => tag === 'two')
  assert.deepEqual([member.head, member.agentChecks.map(({ id }) => id), member.verificationCommands], [merged, ['flow'], ['node --version']])
  await land(one, gate)
  const after = (await participants(one))[two.id]
  assert.deepEqual([after.status, after.head], ['working', next])
  // Land holds that merge now, so the next closing does not ask for its observation again.
  await merge(a, 'one.txt')
  assert.deepEqual((await one.closing.closeNow({ tag: 'one' })).value.gate.cohort.map(({ tag }) => tag), ['one'])
})

test('a merge keeps its observation in the closing also when the session registered no newer head after it', async (t) => {
  const reported = { ...CHECK, required: true }
  // The session has its last signal before the merge, one at the merged head, or ends without naming the check again.
  const signals = { before: async () => {}, 'at the merge': ({ store }) => store.register({ tag: 'two' }), 'at its end': ({ closing }) => closing.endMerged({ tag: 'two' }) }
  for (const [name, signal] of Object.entries(signals)) await t.test(`signal ${name}`, async (t) => {
    const { a, b } = await project(t), one = await session(a, 'one'), two = await session(b, 'two')
    await one.store.register({ tag: 'one' }); await two.store.register({ tag: 'two' })
    const merged = await merge(b, 'two.txt')
    await two.closing.recordMerged({ tag: 'two', head: merged, agentChecks: [reported] })
    await signal(two)
    const { gate } = (await one.closing.closeNow({ tag: 'one' })).value
    assert.deepEqual(gate.cohort.flatMap(({ agentChecks }) => agentChecks.map(({ id }) => id)), ['flow'])
    await land(one, gate)
    // Land holds that merge now, so work of the others does not bring the observation back.
    await merge(a, 'one.txt')
    assert.deepEqual((await one.closing.closeNow({ tag: 'one' })).value.gate.cohort.flatMap(({ agentChecks }) => agentChecks), [])
  })
})

test('a check the session had on record is in the closing as its merge reported it last', async (t) => {
  const { a, b } = await project(t), one = await session(a, 'one'), two = await session(b, 'two')
  await one.store.register({ tag: 'one' })
  await two.store.register({ tag: 'two', agentChecks: [CHECK] })
  const head = await merge(b, 'two.txt')
  await two.closing.recordMerged({ tag: 'two', head, agentChecks: [{ ...CHECK, scenario: 'Open the new view', required: true }] })
  const { gate } = (await one.closing.closeNow({ tag: 'one' })).value
  assert.deepEqual(gate.cohort.flatMap(({ agentChecks }) => agentChecks.map(({ id, scenario, required }) => [id, scenario, required])), [['flow', 'Open the new view', true]])
})

test('the session that closes stays ended, and a claim whose answer was lost is given again', async (t) => {
  const { a } = await project(t)
  let lose = false
  const one = await session(a, 'one', { remote: async (args) => {
    const output = await runRemote(await vibeSession({ targetRoot: a }), args)
    if (lose && args.includes('--atomic')) { lose = false; throw new Error('connection reset') }
    return output
  } })
  const tip = await merge(a, 'one.txt'), register = one.store.register
  one.store.register = async (options) => { const value = await register(options); lose = true; return value }
  assert.equal((await one.closing.endMerged({ tag: 'one' })).reason, 'coordination-unknown')
  one.store.register = register
  const { gate } = (await one.closing.endMerged({ tag: 'one' })).value
  assert.equal(gate.closing.tip, tip)
  await one.store.register({ tag: 'one' }); await one.store.end({ tag: 'one' })
  assert.deepEqual([(await participants(one))[one.id].status, (await participants(one))[one.id].reason], ['paused', 'merged'])
  await land(one, gate)
  assert.equal((await participants(one))[one.id].status, 'landed')
})

test('a closing whose observation nobody made holds no session, and the next one takes both over', async (t) => {
  const { a, b } = await project(t), required = { ...CHECK, required: true }
  const one = await session(a, 'one'), two = await session(b, 'two')
  await merge(a, 'one.txt')
  const { gate } = (await one.closing.endMerged({ tag: 'one', agentChecks: [required] })).value
  await one.store.candidate(gate.token)
  assert.equal((await one.store.checked(gate.token, [{ ok: true, command: 'full check' }], [required])).value.gate.phase, 'waiting-agent')
  const closing = async () => (await mergedWork(two.context, (await two.store.read()).state, { now: () => NOW })).closing?.phase
  await git(b, 'fetch', '-q', 'origin')
  assert.equal(await closing(), 'waiting-agent')
  const tip = await merge(b, 'two.txt')
  assert.equal(await closing(), undefined, 'the waiting closing does not hold the newer work')
  const next = (await two.closing.endMerged({ tag: 'two' })).value.gate
  assert.deepEqual([next.closing.tip, next.cohort.map((entry) => [entry.tag, entry.agentChecks.map(({ id }) => id)]).sort()], [tip, [['one', ['flow']], ['two', []]]])
  const ended = (await participants(two))[one.id]
  assert.deepEqual([ended.status, ended.reason, ended.hold], ['paused', 'merged', undefined])
})

test('a gate of a previous version is read, finished and released', async (t) => {
  const { a, b } = await project(t)
  const old = await session(b, 'old'), one = await session(a, 'one')
  const head = await commit(b, 'old.txt')
  await old.store.ready({ tag: 'old' })
  // As that version wrote it: the candidate is made of the heads of its cohort.
  const claimed = async (fields = {}) => old.store.transaction((state) => {
    const member = state.participants[old.id]
    state.gate = { token: 'old-gate', owner: 'old', ownerId: old.id, via: 'merge', executor: { host: 'elsewhere', pid: 1 }, phase: 'preparing', land: 'main', base: member.base, cohort: [{ id: old.id, tag: 'old', host: member.host, branch: 'old', head, agentChecks: [], verificationCommands: [], publication: 'merge' }], at: NOW, deadline: null, candidate: null, checks: [], agentChecks: [], rounds: [], ...fields }
    return {}
  })
  const base = await git(b, 'rev-parse', 'origin/main')
  await claimed({ base })
  await merge(a, 'one.txt')
  assert.equal((await one.closing.endMerged({ tag: 'one' })).value.closing.token, 'old-gate')
  // Its members stay frozen, as before.
  await commit(b, 'later.txt')
  assert.equal((await old.store.register({ tag: 'old' })).reason, 'candidate-frozen')
  await git(b, 'reset', '-q', '--hard', head)
  const { landed } = await land(old, (await old.store.read()).state.gate)
  assert.deepEqual([landed, (await participants(old))[old.id].status, (await old.store.read()).state.gate], [head, 'landed', null])
  // A failed one past its deadline goes to history, and the closing takes its place.
  await claimed({ token: 'old-failed', base: head, phase: 'failed', deadline: ago(1), checks: [{ ok: false, command: 'full check' }] })
  const { gate } = (await one.closing.endMerged({ tag: 'one' })).value, { history } = (await one.store.read()).state
  assert.deepEqual([gate.owner, gate.base, history[0].token, history[0].phase], ['one', head, 'old-failed', 'expired'])
})

test('without a remote the sessions of this clone decide it among themselves', async (t) => {
  const { a } = await project(t)
  await git(a, 'remote', 'remove', 'origin')
  await openIntegrationBranch(await vibeSession({ targetRoot: a }))
  const two = await session(a, 'two'); await two.store.register({ tag: 'two' })
  const one = await session(a, 'one'), tip = await commit(a, 'one.txt')
  await git(a, 'branch', '-f', NAME, tip)
  assert.deepEqual((await one.closing.endMerged({ tag: 'one' })).value.working.map(({ tag }) => tag), ['two'])
  assert.equal((await one.closing.closeNow({ tag: 'one' })).value.gate.closing.tip, tip)
})

test('a repair counts as progress when fewer checks or fewer tests fail than ever before', () => {
  const round = (...tests) => ({ checks: [{ ok: false, checks: [{ ok: true, status: 'cached' }, { ok: false, status: 'not-run' }, ...tests.map((count) => ({ ok: false, status: 'failed', failedTests: Array(count).fill('not ok') }))] }] })
  assert.equal(stalledRepairs([round(3, 1)]), 0)
  assert.equal(stalledRepairs([round(3, 1), round(2, 1), round(2)]), 0, 'fewer tests, then fewer checks')
  assert.equal(stalledRepairs([round(2), round(2), round(1)]), 0, 'progress after a repair without it starts the count again')
  assert.equal(stalledRepairs([round(2), round(2), round(3)]), 2)
  assert.equal(stalledRepairs([round(2), round(1), round(2), round(1)]), 2, 'going back and forth is no progress')
  assert.equal(stalledRepairs([round(1), { checks: [{ ok: true }] }, round(1)]), 1, 'a round whose checks passed counts for nothing')
})

test('a failed gate ends its closing for the environment, the time, a cancellation or two repairs without progress', () => {
  const failed = { ok: false, command: 'suite' }, gate = (checks, rounds = 1, deadline = NOW) => ({ deadline, checks, rounds: Array(rounds).fill({ checks }) }), at = Date.parse(NOW) - 1
  assert.deepEqual([1, 2, 3].map((rounds) => closingEnd(gate([failed], rounds), at)), [null, null, 'no-progress'])
  assert.deepEqual(['environment', 'timedOut', 'cancelled'].map((fact) => closingEnd(gate([{ ...failed, [fact]: true }]), at)), ['environment', 'no-time', 'cancelled'])
  assert.equal(closingEnd(gate([failed]), Date.parse(NOW)), 'no-time')
})

// A clock the sessions of a test share, in minutes from NOW.
const clock = () => { const value = { minutes: 0, now: () => ago(-value.minutes), ms: () => Date.parse(value.now()) }; return value }

test('a quiet closing is taken over by the next session that ends last or by finish, and its late results are refused', async (t) => {
  for (const [name, phase, take] of [
    ['checking, by the last session', 'checking', ({ closing }) => closing.endMerged({ tag: 'two' })],
    ['preparing, by finish', 'preparing', ({ closing }) => closing.closeNow({ tag: 'idle', whenIdle: true })],
    ['failed, by finish --now', 'failed', ({ closing }) => closing.closeNow({ tag: 'two' })],
  ]) await t.test(name, async (t) => {
    const { a, b } = await project(t), time = clock(), deps = { now: time.now }
    const one = await session(a, 'one', deps), two = await session(b, 'two', deps)
    await merge(a, 'one.txt')
    const { gate } = (await one.closing.endMerged({ tag: 'one' })).value
    const built = phase === 'preparing' ? null : await one.store.candidate(gate.token)
    if (phase === 'failed') await one.store.checked(gate.token, [{ ok: false, command: 'full check' }])
    const tip = await merge(b, 'two.txt')
    time.minutes = STALE_MINUTES - 1
    assert.equal((await two.closing.closeNow({ tag: 'two' })).reason, 'integration-owned')
    time.minutes = STALE_MINUTES
    // A session that is not last leaves it, and a signal of somebody else does not release it.
    const three = await session(b, 'three', deps); await three.store.register({ tag: 'three' })
    assert.deepEqual((await two.closing.endMerged({ tag: 'two' })).value.working.map(({ tag }) => tag), ['three'])
    assert.equal((await one.store.read()).state.gate.token, gate.token)
    await three.store.close({ tag: 'three' }); await git(b, 'switch', '-q', 'two')
    const taken = (await take(two)).value.gate, { state } = await one.store.read()
    assert.deepEqual([taken.closing.tip, taken.cohort.map(({ tag }) => tag).filter((tag) => tag !== 'three').sort(), taken.token === gate.token], [tip, ['one', 'two'], false])
    assert.deepEqual([state.history[0].token, state.history[0].phase, state.history[0].reason, state.gate.token], [gate.token, 'abandoned', 'no-signal', taken.token])
    const late = [await one.store.signal(gate.token), await one.store.candidate(gate.token), await one.store.checked(gate.token, [{ ok: true, command: 'full check' }]), await one.store.complete({ token: gate.token, candidate: built?.gate.candidate ?? tip })]
    assert.deepEqual(late.map(({ ok, reason }) => [ok, reason]), late.map(() => [false, 'integration-owner-changed']))
    assert.match(late[2].nextAction, /another one took it over.*vibe integration finish/)
    assert.equal((await land(two, taken)).landed, tip)
  })
})

test('a verified closing goes on under the session that takes it over; only a quiet one refuses its former session', async (t) => {
  for (const quiet of [true, false]) await t.test(quiet ? 'quiet' : 'its session gave a signal', async (t) => {
    const { a, b, remote } = await project(t), time = clock(), deps = { now: time.now }
    const one = await session(a, 'one', deps), two = await session(b, 'two', deps), tip = await merge(a, 'one.txt')
    const { gate } = (await one.closing.endMerged({ tag: 'one' })).value
    await one.store.candidate(gate.token); await one.store.checked(gate.token, [{ ok: true, command: 'full check' }])
    time.minutes = STALE_MINUTES
    if (!quiet) await one.store.register({ tag: 'one' })
    assert.equal((await two.closing.closeNow({ tag: 'two' })).reason, 'integration-owned')
    const adopted = (await two.store.adopt({ token: gate.token, tag: 'two', participant: two.id })).value.gate
    assert.deepEqual([adopted.owner, adopted.candidate, adopted.token === gate.token], ['two', tip, !quiet])
    if (quiet) {
      const late = await one.store.complete({ token: gate.token, candidate: tip })
      assert.equal(late.reason, 'integration-owner-changed'); assert.match(late.nextAction, /took it over/)
    }
    await git(b, 'fetch', '-q', 'origin')
    assert.equal((await two.store.complete({ token: adopted.token, candidate: tip })).ok, true)
    assert.equal(await git(remote, 'rev-parse', 'main'), tip)
  })
})

test('between two checks the signals of the closing session keep its gate, during a check only the check does', async (t) => {
  const { a, b } = await project(t), time = clock(), deps = { now: time.now }
  const one = await session(a, 'one', deps), two = await session(b, 'two', deps)
  await merge(a, 'one.txt')
  const { gate } = (await one.closing.endMerged({ tag: 'one' })).value, signal = async () => (await one.store.read()).state.gate.signal
  time.minutes = 10; await one.store.register({ tag: 'one' })
  assert.equal(await signal(), NOW)
  await one.store.candidate(gate.token); await one.store.checked(gate.token, [{ ok: false, command: 'full check' }])
  time.minutes = 80; await two.store.register({ tag: 'two' })
  assert.equal(await signal(), ago(-10))
  await one.store.register({ tag: 'one' })
  time.minutes = 80 + STALE_MINUTES - 1
  assert.equal((await two.closing.closeNow({ tag: 'two' })).reason, 'integration-owned')
  time.minutes = 80 + STALE_MINUTES
  assert.equal((await two.closing.closeNow({ tag: 'two' })).value.gate.owner, 'two')
})

const VERIFIED = '# ARCH architecture\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node --version`.\n\n## chg\n- r1 261012 initial\n'

test('a check that runs longer than the quiet time keeps its closing', async (t) => {
  const { a, b } = await project(t), time = clock(), deps = { now: time.now }
  const one = await session(a, 'one', deps), two = await session(b, 'two', deps)
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED); await commit(a, 'one.txt')
  let during
  const landed = await finalizeIntegration({ targetRoot: a, tag: 'one', timeoutMs: 24 * 3600000 }, { now: time.ms, store: deps, signalMs: 5, check: async () => {
    for (let step = 0; step < 4; step++) {
      time.minutes += STALE_MINUTES / 2
      for (let tries = 0; (await one.store.read()).state.gate.signal !== time.now(); tries++) { assert.ok(tries < 200, 'no signal'); await new Promise((done) => setTimeout(done, 25)) }
    }
    during = [await two.closing.closeNow({ tag: 'two' }), (await one.store.read()).state.gate.phase]
    return { ok: true }
  } })
  assert.deepEqual([during[0].reason, during[1], time.minutes], ['integration-owned', 'checking', 2 * STALE_MINUTES])
  assert.equal(landed.ok, true, JSON.stringify(landed)); assert.equal(await holds(b, 'origin/main', landed.landed) || landed.pushed === landed.landed, true)
})

test('a quiet closing whose checked candidate never left its device is closed again on another one', async (t) => {
  const { a, b } = await project(t, { push: false }), time = clock(), deps = { now: time.now }
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED); await git(a, 'push', '-q', 'origin', 'main'); await git(b, 'pull', '-q', '--ff-only')
  const one = await session(a, 'one', deps), two = await session(b, 'two', deps)
  await merge(a, 'one.txt')
  // Land of this device alone has a commit, so the candidate is a merge no branch of the remote holds.
  await git(a, 'switch', '-q', 'main'); await commit(a, 'here.txt'); await git(a, 'switch', '-q', 'one')
  const { gate } = (await one.closing.endMerged({ tag: 'one' })).value
  await one.store.candidate(gate.token); await one.store.checked(gate.token, [{ ok: true, command: 'full check' }])
  let checks = 0
  const finish = () => finalizeIntegration({ targetRoot: b, tag: 'two', noPush: true }, { now: time.ms, store: deps, check: async () => { checks++; return { ok: true } } })
  await commit(b, 'two.txt')
  const early = await finish()
  assert.deepEqual([early.reason, early.closing.token, checks], ['merged', gate.token, 0], JSON.stringify(early))
  time.minutes = STALE_MINUTES
  const landed = await finish()
  assert.deepEqual([landed.ok, checks, await git(b, 'rev-parse', 'main')], [true, 1, landed.landed], JSON.stringify(landed))
  assert.deepEqual([await holds(b, 'main', await git(a, 'rev-parse', 'one')), (await one.store.complete({ token: gate.token, candidate: gate.closing.tip })).reason], [true, 'integration-owner-changed'])
})

test('when the last session died before its final merge, the next one that ends last or finish closes the work of the others', async (t) => {
  for (const by of ['the next session', 'finish']) await t.test(by, async (t) => {
    const { a, b } = await project(t), time = clock(), deps = { now: time.now }
    const one = await session(a, 'one', deps), dead = await session(b, 'dead', deps)
    await dead.store.register({ tag: 'dead' })
    const tip = await merge(a, 'one.txt')
    assert.deepEqual((await one.closing.endMerged({ tag: 'one' })).value.working.map(({ tag }) => tag), ['dead'])
    const next = await session(b, 'next', deps)
    assert.deepEqual((await next.closing.closeNow({ tag: 'idle', whenIdle: true })).value.working.map(({ tag }) => tag), ['dead'])
    time.minutes = STALE_MINUTES
    const { gate } = (await (by === 'finish' ? next.closing.closeNow({ tag: 'idle', whenIdle: true }) : next.closing.endMerged({ tag: 'next' }))).value
    assert.deepEqual([gate.closing.tip, gate.cohort.some(({ tag }) => tag === 'one')], [tip, true])
    assert.equal((await land(next, gate)).landed, tip)
  })
})

test('with push false, what another device landed is not closed again here', async (t) => {
  const { a, b } = await project(t, { push: false }), one = await session(a, 'one')
  const tip = await merge(a, 'one.txt'), { gate } = (await one.closing.endMerged({ tag: 'one' })).value
  const built = await one.store.candidate(gate.token); await one.store.checked(gate.token, [{ ok: true, command: 'full check' }])
  await one.store.complete({ token: gate.token, candidate: built.gate.candidate }, { localLand: async ({ landed }) => { await git(a, 'update-ref', 'refs/heads/main', landed); return { ok: true } } })
  await git(b, 'fetch', '-q', 'origin')
  const two = await session(b, 'two')
  assert.equal(await holds(b, 'main', tip), false)
  assert.deepEqual((await two.closing.closeNow({ tag: 'two' })).value, { nothing: true })
  const newer = await merge(b, 'two.txt')
  assert.equal((await two.closing.endMerged({ tag: 'two' })).value.gate.closing.tip, newer)
})

test('with push false, a closing taken over is told the finish that lands here', async (t) => {
  const { a, b } = await project(t, { push: false }), one = await session(a, 'one', { at: ago(STALE_MINUTES) })
  await merge(a, 'one.txt')
  const { gate } = (await one.closing.endMerged({ tag: 'one' })).value, two = await session(b, 'two')
  await merge(b, 'two.txt')
  assert.notEqual((await two.closing.endMerged({ tag: 'two' })).value.gate.token, gate.token)
  assert.match((await one.store.candidate(gate.token)).nextAction, /another one took it over.*vibe integration finish --no-push closes/)
})

const releases = (root, commit) => git(root, 'show', `${commit}:spec/RELEASES.md`)
test('a closing lands one waiting entry per finished task with the code, in a commit that changes the release record alone', async (t) => {
  const { a } = await project(t), one = await session(a, 'one')
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED)
  await assert.rejects(handEntry(one.context, one.store, { task: 'T001', text: 'early' }), /T001 is not a finished task of the candidate.*no finished task/)
  await archiveTask(a, 'T001'); await archiveTask(a, 'T002'); await commit(a, 'one.txt')
  const title = (await git(a, 'show', 'HEAD:spec/tasks/done/' + (await git(a, 'ls-tree', '--name-only', 'HEAD', 'spec/tasks/done/')).split('\n').find((file) => file.includes('T002.')).split('/').at(-1))).split('\n')[0].replace('# T002 ', '')
  const handed = await handEntry(one.context, one.store, { task: 'T001', text: ' 목록을 \n 이름으로 찾는다 ' })
  assert.deepEqual(handed.value.tasks.map(({ task, text }) => [task, text]), [['T001', '목록을 이름으로 찾는다'], ['T002', null]])
  await assert.rejects(handEntry(one.context, one.store, { task: 'T003', text: 'open' }), /T003 is not a finished task of the candidate.*T001 T002/)
  let checks = 0, specChecks = 0
  const { assertSpecClose } = await import('../src/vibe.mjs')
  const result = await finalizeIntegration({ targetRoot: a, tag: 'one' }, { store: { checkSpec: async (sha) => { specChecks++; return assertSpecClose(a, sha) } }, check: async () => { checks++; return { ok: true } } })
  assert.equal(result.ok, true, JSON.stringify(result))
  const { landed, gate: { candidate } } = result
  assert.equal(await releases(a, landed), `---\ngusta-kind: releases\n---\n# RELEASES\n\n## waiting\n- T001 목록을 이름으로 찾는다\n- T002 ${title}`)
  assert.deepEqual([await git(a, 'diff', '--name-only', candidate, landed), await git(a, 'rev-parse', `${landed}^`), await git(a, 'rev-parse', 'origin/main')], ['spec/RELEASES.md', candidate, landed])
  assert.deepEqual([checks, specChecks, result.releaseEntries, (await one.store.read()).state.releaseNotes], [1, 1, { ok: true, tasks: ['T001', 'T002'] }, {}])

  // Planning alone enters nothing, and the next finished task joins the entries that wait.
  await commit(a, 'spec/SETTINGS.md', '# SETTINGS\n- land: main\n- push: true  # as before\n- deploy: live\n')
  const planning = await finalizeIntegration({ targetRoot: a, tag: 'one' }, { check: async () => ({ ok: true }) })
  assert.equal(planning.ok, true, JSON.stringify(planning))
  assert.deepEqual([planning.ok, planning.landed, planning.releaseEntries, await releases(a, planning.landed)], [true, planning.gate.candidate, undefined, await releases(a, landed)])
})

test('a release record that cannot be written lands nothing and keeps the verified candidate and the handed text', async (t) => {
  const { a, land } = await project(t), one = await session(a, 'one')
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED)
  await archiveTask(a, 'T001'); await commit(a, 'one.txt')
  await handEntry(one.context, one.store, { task: 'T001', text: 'handed' })
  let checks = 0, broken = true
  const gitInput = async (root, args, data) => { if (broken && args.join(' ') === 'mktree -z') throw new Error('the object store refused the tree'); return input(root, args, data) }
  const injected = { store: { gitInput }, check: async () => { checks++; return { ok: true } } }
  for (const attempt of [1, 2]) {
    const refused = await finalizeIntegration({ targetRoot: a, tag: 'one' }, injected)
    assert.deepEqual([attempt, refused.ok, refused.reason, refused.verified, refused.gate?.phase, refused.error, checks], [attempt, false, 'release-entries-failed', true, 'verified', 'the object store refused the tree', 1], JSON.stringify(refused))
  }
  await git(a, 'fetch', '-q', 'origin')
  assert.deepEqual([await git(a, 'rev-parse', 'origin/main'), (await one.store.read()).state.releaseNotes], [land, { T001: 'handed' }])
  broken = false
  const result = await finalizeIntegration({ targetRoot: a, tag: 'one' }, injected)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.match(await releases(a, result.landed), /## waiting\n- T001 handed$/)
  assert.deepEqual([checks, (await one.store.read()).state.releaseNotes], [1, {}])
})

test('a text handed while a verified candidate waits for its landing is the entry that lands', async (t) => {
  const { a } = await project(t, { push: false }), one = await session(a, 'one')
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED)
  await archiveTask(a, 'T001'); await archiveTask(a, 'T002'); await commit(a, 'one.txt')
  const injected = { check: async () => ({ ok: true }) }
  const waiting = await finalizeIntegration({ targetRoot: a, tag: 'one' }, injected)
  assert.deepEqual([waiting.ok, waiting.reason, (await one.store.read()).state.gate.landings], [false, 'waiting-publication', undefined], JSON.stringify(waiting))
  // Entries written for a landing that did not happen are written again once a text differs.
  const { gate } = (await one.store.read()).state
  const titled = await enterWaiting(one.context, one.store, gate)
  assert.deepEqual(titled.tasks, ['T001', 'T002'])
  const kept = (await one.store.read()).state.gate
  assert.deepEqual(await enterWaiting(one.context, one.store, kept), { head: titled.head, tasks: [] })
  await handEntry(one.context, one.store, { task: 'T001', text: 'handed later' })
  const result = await finalizeIntegration({ targetRoot: a, tag: 'one', noPush: true }, injected)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.notEqual(result.landed, titled.head)
  assert.match(await releases(a, result.landed), /## waiting\n- T001 handed later\n- T002 /)
  assert.deepEqual([await git(a, 'rev-parse', 'main'), result.releaseEntries], [result.landed, { ok: true, tasks: ['T001', 'T002'] }])
})

test('where land is the release branch the closing that vibe push delegates to records the release with the entries it enters', async (t) => {
  const { a } = await project(t, { deploy: null }), one = await session(a, 'one')
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED)
  await archiveTask(a, 'T001'); await commit(a, 'one.txt')
  await handEntry(one.context, one.store, { task: 'T001', text: 'handed' })
  const { vibePush } = await import('../src/vibe.mjs')
  const time = clock(), today = '260110', injected = { now: time.ms, store: { now: time.now }, check: async () => ({ ok: true }) }
  // The real delegation of vibe push: finalizeIntegration, with its check and clock injected.
  const result = await vibePush({ targetRoot: a, tag: 'one' }, { integration: (options) => finalizeIntegration(options, injected), assertWorkspace: async () => {} })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual([result.release, result.releaseEntries], [{ name: today, date: today, entries: 1 }, { ok: true, tasks: ['T001'] }])
  assert.equal(await releases(a, result.landed), `---\ngusta-kind: releases\n---\n# RELEASES\n\n## waiting\n- -\n\n## ${today} | ${today}\n- T001 handed`)
  assert.deepEqual([await git(a, 'diff', '--name-only', result.gate.candidate, result.landed), await git(a, 'rev-parse', 'origin/main')], ['spec/RELEASES.md', result.landed])
  // A later landing of code is the next release, without entries; a second one on the same day has another name.
  await commit(a, 'two.txt')
  const next = await finalizeIntegration({ targetRoot: a, tag: 'one' }, injected)
  assert.deepEqual([next.ok, next.release, next.releaseEntries], [true, { name: `${today}.2`, date: today, entries: 0 }, undefined], JSON.stringify(next))
})

test('a design-mode closing lands one waiting entry without a task: the handed text, or the subject of its commit', async (t) => {
  const { vibeDesign } = await import('../src/vibe-design.mjs')
  const { a, land } = await project(t), one = await session(a, 'one')
  await commit(a, 'spec/ssot/ARCH.md', VERIFIED)
  await vibeDesign({ targetRoot: a, step: 'start', tag: 'one', scope: 'hero' })
  await writeFile(path.join(a, 'hero.txt'), 'wider\n')
  assert.equal((await vibeDesign({ targetRoot: a, step: 'end' })).ended, true)
  const design = await commit(a, 'hero.txt', 'wider\n')
  await assert.rejects(handEntry(one.context, one.store, { commit: land, text: 'landed' }), /has landed already/)
  await assert.rejects(handEntry(one.context, one.store, { commit: design, task: 'T001', text: 'both' }), /not both/)
  const handed = await handEntry(one.context, one.store, { commit: 'HEAD', text: ' 첫 화면이 \n 넓어졌다 ' })
  assert.deepEqual(handed.value.code, [{ commit: design, text: '첫 화면이 넓어졌다' }])
  const injected = { check: async () => ({ ok: true }) }
  const result = await finalizeIntegration({ targetRoot: a, tag: 'one' }, injected)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.match(await releases(a, result.landed), /## waiting\n- - 첫 화면이 넓어졌다$/)
  assert.deepEqual([await git(a, 'diff', '--name-only', result.gate.candidate, result.landed), result.releaseEntries, (await one.store.read()).state.codeNotes], ['spec/RELEASES.md', { ok: true, tasks: ['-'] }, {}])

  // Without a handed text the entry is the commit's subject, beside the one that waits already.
  const next = await commit(a, 'footer.txt')
  await handEntry(one.context, one.store, { commit: next })
  const second = await finalizeIntegration({ targetRoot: a, tag: 'one' }, injected)
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.match(await releases(a, second.landed), /## waiting\n- - 첫 화면이 넓어졌다\n- - edit footer\.txt$/)
})

test('a branch that lands by a pull request no closing opens gets its waiting entries in its own head before the request', async (t) => {
  const { enterHere } = await import('../src/integration-closing.mjs')
  const { a, land } = await project(t), one = await session(a, 'improve')
  await archiveTask(a, 'T001'); await archiveTask(a, 'T002')
  const code = await commit(a, 'fast.txt')
  await handEntry(one.context, one.store, { task: 'T001', text: '목록이 빨라졌다' })
  await handEntry(one.context, one.store, { commit: code, text: '검사가 줄었다' })
  const before = await git(a, 'rev-parse', 'HEAD')
  const entered = await enterHere(one.context, one.store)
  assert.equal(entered.ok, true, JSON.stringify(entered))
  // The head of the pull request is the branch's own tip, one commit that changes the record alone.
  assert.deepEqual([await git(a, 'rev-parse', 'HEAD'), await git(a, 'rev-parse', 'HEAD^'), await git(a, 'diff', '--name-only', before, 'HEAD'), await git(a, 'status', '--porcelain')], [entered.value.head, before, 'spec/RELEASES.md', ''])
  assert.match(await releases(a, entered.value.head), /## waiting\n- T001 목록이 빨라졌다\n- T002 .+\n- - 검사가 줄었다$/)
  assert.deepEqual(entered.value.entered.map(({ task }) => task), ['T001', 'T002', null])
  const state = (await one.store.read()).state
  assert.deepEqual([state.releaseNotes, state.codeNotes], [{}, {}])
  // A repeated call enters nothing, and a resubmission that hands the same text again enters nothing
  // either: waiting, not entered, is what names every entry the head holds.
  const held = (value) => value.waiting.map(({ task, text }) => [task, text])
  const repeated = (await enterHere(one.context, one.store)).value
  assert.deepEqual([repeated.entered, await git(a, 'rev-parse', 'HEAD'), held(repeated)], [[], entered.value.head, held(entered.value)])
  await handEntry(one.context, one.store, { task: 'T001', text: '목록이 빨라졌다' })
  const same = (await enterHere(one.context, one.store)).value
  assert.deepEqual([same.entered, same.head, held(same)[0]], [[], entered.value.head, ['T001', '목록이 빨라졌다']])
  // A text handed since replaces its entry in place.
  await handEntry(one.context, one.store, { task: 'T002', text: '고쳐 쓴 글' })
  const again = await enterHere(one.context, one.store)
  assert.match(await releases(a, again.value.head), /## waiting\n- T001 목록이 빨라졌다\n- T002 고쳐 쓴 글\n- - 검사가 줄었다$/)
  // A task finished after the first submission is entered beside the ones that wait: entered names it
  // alone, waiting names them all with their texts.
  await commit(a, 'spec/tasks/done/T003.third.md', '# T003 third\n> st:done@261112 | ssot:- | base:ARCH@1 | dep:-\n')
  await handEntry(one.context, one.store, { task: 'T003', text: '새 항목' })
  const mixed = (await enterHere(one.context, one.store)).value
  assert.deepEqual([mixed.entered.map(({ task }) => task), mixed.head, held(mixed)], [['T003'], await git(a, 'rev-parse', 'HEAD'), [['T001', '목록이 빨라졌다'], ['T002', '고쳐 쓴 글'], [null, '검사가 줄었다'], ['T003', '새 항목']]])
  // Land takes its entries from the closing, never from this command.
  await git(a, 'switch', '-q', 'main')
  await assert.rejects(async () => enterHere(await vibeSession({ targetRoot: a }), one.store), /not on main/)
  assert.equal(await git(a, 'rev-parse', 'main'), land)
})
