import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { machines, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { openClosing, stalledRepairs, closingEnd } from '../src/integration-closing.mjs'
import { openIntegrationBranch } from '../src/integration-branch.mjs'
import { recordLanded, recordTaskDone, coordView } from '../src/vibe-coord.mjs'
import { runRemote } from '../src/session-publish.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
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
async function project(t) {
  const value = await machines(t), { a, b } = value
  await commit(a, 'spec/SETTINGS.md', '# SETTINGS\n- land: main\n- push: true\n')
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
  // A session of an older GUSTA leaves the ended one out instead of waiting for it.
  assert.deepEqual((await one.store.claim({ tag: 'older', active: [] })).deferred.map(({ tag, reason }) => [tag, reason]), [['one', 'session-ended']])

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

test('a closing whose observation nobody made by its deadline holds no session, and the next one takes both over', async (t) => {
  const { a, b } = await project(t), required = { ...CHECK, required: true }
  const one = await session(a, 'one'), two = await session(b, 'two')
  await merge(a, 'one.txt')
  const { gate } = (await one.closing.endMerged({ tag: 'one', agentChecks: [required], deadline: ago(1) })).value
  await one.store.candidate(gate.token)
  assert.equal((await one.store.checked(gate.token, [{ ok: true, command: 'full check' }], [required])).value.gate.phase, 'waiting-agent')
  const tip = await merge(b, 'two.txt')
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
    state.gate = { token: 'old-gate', owner: 'old', ownerId: old.id, agentExpiry: 'exclude', via: 'merge', executor: { host: 'elsewhere', pid: 1 }, phase: 'preparing', land: 'main', base: member.base, cohort: [{ id: old.id, tag: 'old', host: member.host, branch: 'old', head, agentChecks: [], verificationCommands: [], publication: 'merge' }], at: NOW, deadline: null, candidate: null, checks: [], agentChecks: [], rounds: [], ...fields }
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
