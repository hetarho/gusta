import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { finalizeIntegration, mergeIntegration, vibeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openClosing } from '../src/integration-closing.mjs'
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
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- push: false\n- deploy: live\n- coord: session-ledger\n${settings}`)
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

// The full checks that ran, one line each, and the git tree they are counted for.
const counted = async (root, temporary) => {
  const file = path.join(temporary, 'full-checks'), arch = path.join(root, 'spec/ssot/ARCH.md'), script = path.join(temporary, 'full-check.mjs')
  await writeFile(script, `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(file)}, 'F')\n`)
  await writeFile(arch, (await readFile(arch, 'utf8')).replace('batch: `node --version`', `batch: \`node ${script}\``))
  await git(root, 'commit', '-qam', 'count full checks')
  return async () => (await readFile(file, 'utf8').catch(() => '')).length
}

test('an open required observation ends the closing session, and approve lands the checked commit without a second full check', async (t) => {
  const { root, temporary } = await project(t, { runner: true }), runs = await counted(root, temporary)
  const work = await session(root, 'look0001'), before = await git(root, 'rev-parse', 'delivery')
  const waiting = await finalizeIntegration({ targetRoot: work, tag: 'look0001', agentChecks: [check('auto-view', { owner: 'runner' }), check('look', { owner: 'human' })] })
  assert.deepEqual([waiting.reason, waiting.gate.runner.attempted, waiting.gate.observing, await runs()], ['waiting-agent', ['auto-view'], undefined, 1], JSON.stringify(waiting))
  assert.match(waiting.nextAction, /the next closing takes this work and its open checks over/)
  assert.equal(await git(root, 'rev-parse', 'delivery'), before)
  const shared = await store(root), { participants } = (await shared.read()).state
  assert.deepEqual(Object.values(participants).map(({ status, reason }) => [status, reason]), [['paused', 'merged']])
  const [item] = (await vibeStatus({ targetRoot: root })).attention
  assert.deepEqual([item.kind, item.checks.map(({ id }) => id)], ['gate-waiting-agent', ['look']])
  assert.match(item.commands.join('\n'), /approve --token \S+ --file[\s\S]*approve --token \S+ --waive <id>/)
  // No deadline ends the wait, and finishing again with nothing new keeps the checked commit.
  await shared.transaction((state) => { state.gate.deadline = '2000-01-01T00:00:00Z'; return {} })
  assert.equal(gateExpired((await shared.read()).state.gate), false)
  assert.equal((await finalizeIntegration({ targetRoot: work, tag: 'look0001' })).gate.token, waiting.gate.token)
  const waived = await vibeIntegration({ targetRoot: root, step: 'approve', token: waiting.gate.token, waive: ['look'] })
  assert.deepEqual([waived.ok, waived.landed, await git(root, 'rev-parse', 'delivery'), await runs()], [true, waiting.gate.candidate, waiting.gate.candidate, 1], JSON.stringify(waived))
})

test('the next closing replaces the waiting one: newer work, a full check of its own and the open observation', async (t) => {
  const { root, temporary } = await project(t), runs = await counted(root, temporary)
  const first = await session(root, 'gone0001')
  const waiting = await finalizeIntegration({ targetRoot: first, tag: 'gone0001', agentChecks: [check('in-game')] })
  assert.equal(waiting.reason, 'waiting-agent')
  // A repair may have added a check that only the gate names.
  const shared = await store(root), added = { ...waiting.gate.agentChecks[0], id: 'repaired' }
  await shared.transaction((state) => { state.gate.cohort[0].agentChecks.push(added); state.gate.agentChecks.push(added); return {} })
  const last = await session(root, 'last0001')
  const next = await finalizeIntegration({ targetRoot: last, tag: 'last0001' })
  assert.deepEqual([next.reason, next.gate.owner, next.gate.token === waiting.gate.token, await runs()], ['waiting-agent', 'last0001', false, 2], JSON.stringify(next))
  assert.deepEqual([next.gate.cohort.map(({ tag }) => tag).sort(), next.gate.agentChecks.map(({ id }) => id).sort()], [['gone0001', 'last0001'], ['in-game', 'repaired']])
  assert.equal((await git(root, 'show', `${next.gate.candidate}:last0001.txt`)).trim(), 'last0001')
  const { history } = (await shared.read()).state
  assert.deepEqual([history[0].token, history[0].phase, history[0].reason], [waiting.gate.token, 'abandoned', 'next-closing'])
  // What somebody still records for the former one is refused and says where to look.
  const late = await shared.approve({ token: waiting.gate.token, candidate: waiting.gate.candidate, waive: ['in-game'] })
  assert.deepEqual([late.reason, /vibe integration pending/.test(late.nextAction)], ['integration-owner-changed', true])
  // A session that comes back with newer work of its own is a next closing too.
  await writeFile(path.join(last, 'more.txt'), 'more\n'); await git(last, 'add', '.'); await git(last, 'commit', '-qm', 'more')
  const again = await finalizeIntegration({ targetRoot: last, tag: 'last0001' })
  assert.deepEqual([again.reason, again.gate.token === next.gate.token, again.gate.agentChecks.length, await runs()], ['waiting-agent', false, 2, 3], JSON.stringify(again))
  const landed = await vibeIntegration({ targetRoot: root, step: 'approve', waive: ['in-game', 'repaired'] })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  for (const work of [first, last]) assert.equal(await landedIn(root, await git(work, 'rev-parse', 'HEAD')), true)
})

test('while the agent-runner has its turn no closing replaces the gate, and the session then closes the work merged meanwhile', async (t) => {
  const { root } = await project(t, { runner: true })
  const first = await session(root, 'runs0001'), meanwhile = []
  const result = await finalizeIntegration({ targetRoot: first, tag: 'runs0001', agentChecks: [check('auto-view', { owner: 'runner' }), check('look', { owner: 'human' })] }, { runner: async () => {
    if (!meanwhile.length) {
      meanwhile.push('started')
      const other = await session(root, 'late0001')
      meanwhile.push(await finalizeIntegration({ targetRoot: other, tag: 'late0001' }))
    }
    return {}
  } })
  assert.deepEqual([meanwhile[1].reason, meanwhile[1].closing?.owner], ['merged', 'runs0001'], JSON.stringify(meanwhile[1]))
  assert.deepEqual([result.reason, result.gate.cohort.map(({ tag }) => tag).sort(), result.gate.agentChecks.map(({ id }) => id).sort()], ['waiting-agent', ['late0001', 'runs0001'], ['auto-view', 'look']], JSON.stringify(result))
})

test('a session an earlier version held out is read as one that ended with its work not merged', async (t) => {
  const { root } = await project(t), work = await session(root, 'held0001')
  const own = await store(work), id = await own.participantId('held0001')
  await own.register({ tag: 'held0001' })
  await own.transaction((state) => { Object.assign(state.participants[id], { status: 'paused', reason: 'agent-checks-not-run', hold: { token: 'old', checks: ['look'], at: '2026-01-01T00:00:00Z' } }); return {} })
  const { state } = await own.read()
  assert.deepEqual([state.participants[id].status, state.participants[id].reason, state.participants[id].hold, integrationAttention(state)], ['paused', 'session-ended', undefined, []])
  const landed = await finalizeIntegration({ targetRoot: work, tag: 'held0001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.equal(await landedIn(root, await git(work, 'rev-parse', 'HEAD')), true)
})

test('two sessions on different tasks that share only spec/STATE.md both land', async (t) => {
  const { root } = await project(t, { count: 2 })
  const done = async (tag, id, file) => {
    const opened = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
    await writeFile(path.join(opened.root, file), `${id}\n`)
    assert.equal(await archiveTask(opened.root, id), true)
    await git(opened.root, 'add', '-A'); await git(opened.root, 'commit', '-qm', `${id} done`)
    return opened.root
  }
  const one = await done('now00001', 'T001', 'one.txt'), two = await done('now00002', 'T002', 'two.txt')
  const first = await finalizeIntegration({ targetRoot: one, tag: 'now00001', closeNow: true })
  assert.equal(first.ok, true, JSON.stringify(first))
  const early = await git(root, 'show', 'delivery:spec/STATE.md')
  assert.doesNotMatch(early, /\| T001 \|/); assert.match(early, /\| T002 \|/)
  // The second builds on the land the first advanced: STATE merges by section, both rows gone.
  const second = await finalizeIntegration({ targetRoot: two, tag: 'now00002' })
  assert.equal(second.ok, true, JSON.stringify(second))
  const state = await git(root, 'show', 'delivery:spec/STATE.md')
  assert.doesNotMatch(state, /\| T00[12] \|/)
  assert.deepEqual((await git(root, 'ls-tree', '--name-only', 'delivery')).split('\n').filter((name) => /^(one|two)\.txt$/.test(name)), ['one.txt', 'two.txt'])
})

test('a closing whose checking process on this machine is gone is released at the next finish; a live one is not', async (t) => {
  const { root } = await project(t)
  const work = await session(root, 'crash001')
  const context = await vibeSession({ targetRoot: work }), shared = await openIntegration(context)
  const { gate } = (await openClosing(context, shared).endMerged({ tag: 'crash001' })).value ?? {}
  assert.equal(gate, undefined, 'an unmerged head is not closed')
  assert.equal((await mergeIntegration({ targetRoot: work, tag: 'crash001' })).ok, true)
  const claimed = (await openClosing(context, shared).endMerged({ tag: 'crash001' })).value.gate
  assert.equal(claimed.phase, 'preparing')
  assert.equal((await finalizeIntegration({ targetRoot: work, tag: 'crash001' })).reason, 'integration-preparing')
  const again = await finalizeIntegration({ targetRoot: work, tag: 'crash001' }, { store: { alive: () => false } })
  assert.equal(again.ok, true, JSON.stringify(again))
  assert.notEqual(again.gate.token, claimed.token)
  const released = (await shared.read()).state.history.find((entry) => entry.token === claimed.token)
  assert.deepEqual([released.phase, released.reason], ['abandoned', 'executor-exited'])
  assert.equal(integrationAttention({ gate: null, participants: {} }).length, 0)
})
