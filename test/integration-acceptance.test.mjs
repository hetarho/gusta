import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { finalizeIntegration, vibeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration, integrationAttention, gateExpired } from '../src/integration-gate.mjs'
import { vibeSession, vibeStatus } from '../src/vibe.mjs'
import { ownerKind } from '../src/agent-acceptance.mjs'

// A project whose gate can execute agent acceptance itself: ARCH declares an agent-runner command that
// observes every check whose id starts with auto- and leaves the rest for a host or the owner.
const RUNNER = `import { readFileSync, writeFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(process.env.GUSTA_AGENT_CHECKS, 'utf8'))
writeFileSync(process.env.GUSTA_AGENT_RESULTS, JSON.stringify({ checks: input.checks.filter((entry) => entry.id.startsWith('auto-'))
  .map((entry) => ({ id: entry.id, status: 'pass', observed: 'rendered: ' + entry.expected, evidence: [process.env.GUSTA_AGENT_EVIDENCE + '/' + entry.id + '.png'] })) }))
`
async function project(t, { runner = false, settings = '', count = 0 } = {}) {
  const value = await fixture(t, count), { root } = value
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- push: false\n- coord: session-ledger\n${settings}`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), `# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: \`node --version\`.\n  - batch: \`node --version\`.\n  - CI: workflow.\n${runner ? '  - agent-runner: `node tools/agent-runner.mjs`.\n' : ''}\n## chg\n- r1 261101 initial\n`)
  if (runner) { await mkdir(path.join(root, 'tools')); await writeFile(path.join(root, 'tools/agent-runner.mjs'), RUNNER) }
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  return value
}
const check = (id, extra = {}) => ({ id, scenario: `Open ${id}`, steps: ['Open the candidate view'], expected: 'The view renders', status: 'not-run', reason: 'No computer-use tool in this unit', ...extra })
const session = async (root, tag, file = `${tag}.txt`) => {
  const opened = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
  await writeFile(path.join(opened.root, file), `${tag}\n`); await git(opened.root, 'add', '.'); await git(opened.root, 'commit', '-qm', `${tag} work`)
  return opened.root
}
const store = async (root) => openIntegration(await vibeSession({ targetRoot: root }))
const landedIn = async (root, commit) => git(root, 'merge-base', '--is-ancestor', commit, 'delivery').then(() => true, () => false)
const observed = (gate, id, status = 'pass') => ({ ...gate.agentChecks.find((entry) => entry.id === id), status, observed: `saw ${id} ${status}`, evidence: [`${id}.png`], reason: '', candidate: gate.candidate })

test('owner kinds: unit, runner, host and human; anything unrecognized is a host check', () => {
  assert.deepEqual(['unit', 'runner', 'gate', 'host', 'capable host', 'human', 'owner', undefined].map(ownerKind), ['unit', 'runner', 'runner', 'host', 'host', 'human', 'human', 'host'])
})

test('the gate owner runs the declared agent-runner on the candidate: runner-executable checks finish with nobody present', async (t) => {
  const { root } = await project(t, { runner: true })
  const work = await session(root, 'auto0001')
  const landed = await finalizeIntegration({ targetRoot: work, tag: 'auto0001', agentChecks: [check('auto-view', { owner: 'runner' }), check('auto-flow')] })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.runner.observed, [{ id: 'auto-view', status: 'pass' }, { id: 'auto-flow', status: 'pass' }])
  assert.deepEqual(landed.gate.agentChecks.map(({ id, status, candidate }) => [id, status, candidate === landed.gate.candidate]), [['auto-view', 'pass', true], ['auto-flow', 'pass', true]])
  assert.equal(await landedIn(root, landed.landed), true)
  // The runner's captures and log stay outside the candidate tree.
  assert.match(landed.gate.agentChecks[0].evidence[0], /integration\/.+\/evidence\/auto-view\.png$/)
})

test('a human-only check: status shows what to do first, and one approve command lands the gate', async (t) => {
  const { root } = await project(t, { runner: true })
  const work = await session(root, 'human001')
  const waiting = await finalizeIntegration({ targetRoot: work, tag: 'human001', agentChecks: [check('auto-view', { owner: 'runner' }), check('look', { owner: 'human', reason: 'Only a person can judge the look' })] })
  assert.equal(waiting.reason, 'waiting-agent', JSON.stringify(waiting))
  // The runner did its part; only the human check is open, and it was never handed to the runner.
  assert.deepEqual(waiting.attention[0].checks.map(({ id, owner, status }) => [id, owner, status]), [['look', 'human', 'not-run']])
  assert.deepEqual(waiting.gate.runner.attempted, ['auto-view'])
  const status = await vibeStatus({ targetRoot: root })
  assert.equal(Object.keys(status)[1], 'attention')
  assert.equal(status.attention[0].kind, 'gate-waiting-agent')
  assert.match(status.attention[0].commands.join('\n'), new RegExp(`vibe integration approve --token ${waiting.gate.token}`))
  // The generated accept file is outside the tree; the owner fills in what they saw.
  assert.equal((await git(work, 'status', '--porcelain')).trim(), '')
  const pending = await vibeIntegration({ targetRoot: root, step: 'pending' })
  assert.equal(pending.acceptFile, waiting.acceptFile)
  const file = JSON.parse(await readFile(pending.acceptFile, 'utf8'))
  assert.deepEqual(file.checks.map((entry) => entry.id), ['look'])
  Object.assign(file.checks[0], { status: 'pass', observed: 'The board looks right at 390 wide', evidence: ['look-390.png'] })
  await writeFile(pending.acceptFile, JSON.stringify(file))
  const approved = await vibeIntegration({ targetRoot: root, step: 'approve', token: waiting.gate.token, file: pending.acceptFile })
  assert.equal(approved.ok, true, JSON.stringify(approved))
  assert.deepEqual(approved.approval.applied, [{ id: 'look', status: 'pass', from: 'owner' }])
  assert.equal(await landedIn(root, waiting.gate.candidate), true)
  assert.equal((await vibeStatus({ targetRoot: root })).attention, undefined)
})

test('another session proposes its own observation; conflicting observations are shown and wait for the owner', async (t) => {
  const { root, temporary } = await project(t)
  const work = await session(root, 'impl0001')
  const waiting = await finalizeIntegration({ targetRoot: work, tag: 'impl0001', agentChecks: [check('layout'), check('motion')] })
  assert.equal(waiting.reason, 'waiting-agent')
  const propose = async (tag, checks) => {
    const file = path.join(temporary, `${tag}.json`)
    await writeFile(file, JSON.stringify({ candidate: waiting.gate.candidate, checks }))
    return vibeIntegration({ targetRoot: root, step: 'propose', tag, file })
  }
  // An observation of another commit, or one with no evidence, is not a proposal.
  await assert.rejects(vibeIntegration({ targetRoot: root, step: 'propose', tag: 'seen0001', file: await writeFile(path.join(temporary, 'old.json'), JSON.stringify({ candidate: 'a'.repeat(40), checks: [] })).then(() => path.join(temporary, 'old.json')) }), /candidate/)
  assert.equal((await propose('seen0001', [{ id: 'layout', status: 'pass', observed: 'ok', evidence: [] }])).reason, 'proposal-needs-observation')
  assert.deepEqual((await propose('seen0001', [{ id: 'layout', status: 'pass', observed: 'Seats fit at 1280', evidence: ['layout-1280.png'] }, { id: 'motion', status: 'pass', observed: 'Cup motion is smooth', evidence: ['motion.mp4'] }])).conflicts, [])
  const disputed = await propose('seen0002', [{ id: 'layout', status: 'fail', observed: 'Seat labels are cut off at 390 wide', evidence: ['layout-390.png'] }])
  assert.deepEqual(disputed.conflicts, ['layout'])
  // Proposals change no accepted result: the gate still waits, and shows both sides.
  const [attention] = (await vibeIntegration({ targetRoot: root, step: 'status' })).attention
  assert.deepEqual(attention.checks.map(({ id, status, conflict }) => [id, status, Boolean(conflict)]), [['layout', 'not-run', true], ['motion', 'not-run', false]])
  assert.match(attention.checks[0].proposals.join('\n'), /pass by seen0001.*\n.*fail by seen0002/)
  // One approve takes what agrees and leaves the conflict for an explicit side.
  const partial = await vibeIntegration({ targetRoot: root, step: 'approve', token: waiting.gate.token })
  assert.deepEqual([partial.reason, partial.approval.applied.map((entry) => entry.id), partial.approval.conflicts], ['waiting-agent', ['motion'], ['layout']])
  assert.equal(await landedIn(root, waiting.gate.candidate), false)
  const decided = await vibeIntegration({ targetRoot: root, step: 'approve', token: waiting.gate.token, decide: ['layout=fail'] })
  assert.equal(decided.reason, 'integration-failed', JSON.stringify(decided))
  assert.match(decided.nextAction, /vibe integration repair/)
})

test('an accepted pass another session contradicts holds the gate until the owner decides or waives', async (t) => {
  const { root, temporary } = await project(t)
  const work = await session(root, 'self0001')
  const waiting = await finalizeIntegration({ targetRoot: work, tag: 'self0001', agentChecks: [check('cup-size')] })
  const accept = path.join(temporary, 'accept.json')
  await writeFile(accept, JSON.stringify({ token: waiting.gate.token, candidate: waiting.gate.candidate, checks: [observed(waiting.gate, 'cup-size')] }))
  assert.equal((await vibeIntegration({ targetRoot: work, step: 'accept', file: accept })).value.gate.phase, 'verified')
  const file = path.join(temporary, 'dispute.json')
  await writeFile(file, JSON.stringify({ candidate: waiting.gate.candidate, checks: [{ id: 'cup-size', status: 'fail', observed: 'The cup is below the minimum size at 844x390', evidence: ['cup-844x390.png'] }] }))
  const disputed = await vibeIntegration({ targetRoot: root, step: 'propose', tag: 'seen0003', file })
  assert.deepEqual([disputed.phase, disputed.conflicts], ['waiting-agent', ['cup-size']])
  assert.equal((await finalizeIntegration({ targetRoot: work, tag: 'self0001' })).reason, 'waiting-agent')
  const waived = await vibeIntegration({ targetRoot: root, step: 'approve', token: waiting.gate.token, waive: ['cup-size'], reason: 'accepted for this release' })
  assert.equal(waived.ok, true, JSON.stringify(waived))
  assert.deepEqual([waived.approval.waived, waived.waived.map(({ id, reason }) => [id, reason])], [['cup-size'], [['cup-size', 'accepted for this release']]])
})

test('at the deadline the sessions with unobserved checks are held out and the rest of the cohort lands', async (t) => {
  const { root } = await project(t)
  const blocked = await session(root, 'held0001'), free = await session(root, 'free0001')
  assert.equal((await vibeIntegration({ targetRoot: blocked, step: 'ready', tag: 'held0001', agentChecks: [check('look', { owner: 'human' })] })).ok, true)
  const waiting = await finalizeIntegration({ targetRoot: free, tag: 'free0001' })
  assert.deepEqual([waiting.reason, waiting.gate.cohort.map((entry) => entry.tag).sort(), waiting.gate.agentExpiry], ['waiting-agent', ['free0001', 'held0001'], 'exclude'])
  assert.match(waiting.nextAction, /held out and the rest lands/)
  // Before the deadline nothing is released.
  assert.equal((await finalizeIntegration({ targetRoot: free, tag: 'free0001' })).reason, 'waiting-agent')
  const shared = await store(root)
  await shared.transaction((state) => { state.gate.deadline = new Date(Date.now() - 1000).toISOString(); return { moved: true } })
  const landed = await finalizeIntegration({ targetRoot: free, tag: 'free0001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag), ['free0001'])
  assert.deepEqual(landed.gate.deferred.map(({ tag, reason, checks }) => [tag, reason, checks]), [['held0001', 'agent-checks-held', ['look']]])
  const state = (await shared.read()).state
  const expired = state.history.find((entry) => entry.token === waiting.gate.token)
  assert.deepEqual([expired.phase, expired.reason, expired.held.map((entry) => entry.tag), expired.unresolved], ['expired', 'agent-checks-not-run', ['held0001'], [{ id: 'look', owner: 'human', status: 'not-run' }]])
  // The held session is the owner's next action, never silently dropped or landed.
  const [held] = (await vibeStatus({ targetRoot: root })).attention
  assert.deepEqual([held.kind, held.tag, held.checks], ['acceptance-held', 'held0001', ['look']])
  assert.equal(await landedIn(root, await git(blocked, 'rev-parse', 'HEAD')), false)
  // Its own finish does not rejoin it (the same wait would repeat); --rejoin does.
  assert.equal((await finalizeIntegration({ targetRoot: blocked, tag: 'held0001' })).reason, 'agent-checks-held')
  assert.equal((await vibeIntegration({ targetRoot: blocked, step: 'ready', tag: 'held0001', rejoin: true })).value.id, held.participant)
  assert.equal((await finalizeIntegration({ targetRoot: blocked, tag: 'held0001' })).reason, 'waiting-agent')
})

test('agent-check-expiry hold keeps a waiting gate for the owner past its deadline', async (t) => {
  const { root } = await project(t, { settings: '- agent-check-expiry: hold\n' })
  const work = await session(root, 'hold0001')
  const waiting = await finalizeIntegration({ targetRoot: work, tag: 'hold0001', agentChecks: [check('look', { owner: 'human' })] })
  assert.equal(waiting.gate.agentExpiry, 'hold')
  assert.equal(gateExpired({ ...waiting.gate, deadline: '2000-01-01T00:00:00Z' }), false)
  assert.equal(gateExpired({ ...waiting.gate, agentExpiry: 'exclude', deadline: '2000-01-01T00:00:00Z' }), true)
  assert.match(waiting.nextAction, /waits for the owner/)
})

test('a session that finishes while a waiting gate\'s owner is gone takes it over, lands that cohort, then its own work', async (t) => {
  const { root, temporary } = await project(t)
  const first = await session(root, 'gone0001'), last = await session(root, 'last0001')
  // The other session is still working, so the first finisher claims alone.
  const waiting = await finalizeIntegration({ targetRoot: first, tag: 'gone0001', solo: true, agentChecks: [check('in-game')] })
  assert.deepEqual([waiting.reason, waiting.gate.owner], ['waiting-agent', 'gone0001'])
  const alone = await finalizeIntegration({ targetRoot: last, tag: 'last0001', solo: true })
  assert.deepEqual([alone.reason, alone.gate.owner], ['solo-other-gate', 'gone0001'])
  // Its loop ended (no live row). The last session to finish becomes the owner of the same gate.
  const adopted = await finalizeIntegration({ targetRoot: last, tag: 'last0001' })
  assert.deepEqual([adopted.reason, adopted.gate.token, adopted.gate.owner, adopted.adopted.from], ['waiting-agent', waiting.gate.token, 'last0001', 'gone0001'])
  // As owner it records what it observed itself on that candidate.
  const accept = path.join(temporary, 'accept.json')
  await writeFile(accept, JSON.stringify({ token: waiting.gate.token, candidate: waiting.gate.candidate, checks: [observed(waiting.gate, 'in-game')] }))
  assert.equal((await vibeIntegration({ targetRoot: last, step: 'accept', file: accept })).ok, true)
  const landed = await finalizeIntegration({ targetRoot: last, tag: 'last0001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual([landed.adoptedLanding.from, landed.adoptedLanding.landed, landed.gate.cohort.map((entry) => entry.tag)], ['gone0001', waiting.gate.candidate, ['last0001']])
  for (const root of [first, last]) assert.equal(await landedIn(root, await git(root, 'rev-parse', 'HEAD')), true)
})

test('finish --solo lands when two sessions on different tasks share only spec/STATE.md', async (t) => {
  const { root } = await project(t, { count: 2 })
  const done = async (tag, id, file) => {
    const opened = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
    await writeFile(path.join(opened.root, file), `${id}\n`)
    assert.equal(await archiveTask(opened.root, id), true)
    await git(opened.root, 'add', '-A'); await git(opened.root, 'commit', '-qm', `${id} done`)
    return opened.root
  }
  const one = await done('solo0001', 'T001', 'one.txt'), two = await done('solo0002', 'T002', 'two.txt')
  const first = await finalizeIntegration({ targetRoot: one, tag: 'solo0001', solo: true })
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.deepEqual(first.gate.deferred.map(({ tag, reason }) => [tag, reason]), [['solo0002', 'solo']])
  // The second builds on the land the first advanced: STATE merges by section, both rows gone.
  const second = await finalizeIntegration({ targetRoot: two, tag: 'solo0002', solo: true })
  assert.equal(second.ok, true, JSON.stringify(second))
  const state = await git(root, 'show', 'delivery:spec/STATE.md')
  assert.doesNotMatch(state, /\| T00[12] \|/)
  assert.deepEqual((await git(root, 'ls-tree', '--name-only', 'delivery')).split('\n').filter((name) => /^(one|two)\.txt$/.test(name)), ['one.txt', 'two.txt'])
})

test('a gate whose checking process on this machine is gone is released at the next claim; a live one is not', async (t) => {
  const { root } = await project(t)
  const work = await session(root, 'crash001')
  const context = await vibeSession({ targetRoot: work }), live = await openIntegration(context)
  await live.ready({ tag: 'crash001' })
  const gate = (await live.claim({ tag: 'crash001' })).value.gate
  assert.equal(gate.phase, 'preparing')
  assert.equal((await live.claim({ tag: 'crash001' })).reason, 'integration-owned')
  const after = await openIntegration(context, { alive: () => false })
  const again = await after.claim({ tag: 'crash001' })
  assert.equal(again.ok, true, JSON.stringify(again))
  assert.deepEqual([again.expired.token, again.expired.reason, again.value.gate.token !== gate.token], [gate.token, 'executor-exited', true])
  assert.equal(integrationAttention({ gate: null, participants: {} }).length, 0)
})
