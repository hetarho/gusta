import assert from 'node:assert/strict'
import { access, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startWork, claimWork, submitWork, integrateWork, releaseWork, finishWork } from '../src/work-groups.mjs'
import { publishWork } from '../src/work-remote.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { pruneWork, vibePrune } from '../src/prune.mjs'
import { runtimeRoot, readRuntime, transaction } from '../src/work-runtime.mjs'
import { workMonitor } from '../src/work-monitor.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeBeat, vibeSession } from '../src/vibe.mjs'
import { openSessionWorkspace } from '../src/integration-run.mjs'
import { git, commit, checks, fixture, implement, approve } from './helpers/work-fixture.mjs'

const runtimeOf = async (root) => runtimeRoot(await inspectWorkspace({ targetRoot: root }))
const groupOf = async (root, id) => (await readRuntime(await runtimeOf(root))).groups[id]
// A group that last moved two hours ago, past the window in which it counts as its session's sign of life.
async function age(root, id) {
  const then = new Date(Date.now() - 2 * 3600000).toISOString()
  await transaction(await runtimeOf(root), (state) => {
    state.groups[id].createdAt = then
    for (const event of state.history ?? []) if (event.group === id) event.at = then
  }, { history: false })
}

// A session worktree that adopts a group, as vibe session open leaves it: the marker names its root and branch.
async function sessionCheckout(setup, tag) {
  const branch = `gusta-session-start-${tag}-0000abcd`
  const tree = path.join(setup.temporary, 'session-' + tag)
  await git(setup.root, 'worktree', 'add', '-q', '-b', branch, tree)
  const gitDir = (await git(tree, 'rev-parse', '--absolute-git-dir')).stdout.trim()
  await writeFile(path.join(gitDir, 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag, branch, root: tree, sourceRoot: setup.root }))
  return { tree, branch }
}

async function withRemote(t) {
  const setup = await fixture(t)
  const remote = path.join(setup.temporary, 'origin.git')
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: trunk\n- version: off\n- push: true\n')
  await commit(setup.root)
  await git(setup.root, 'init', '--bare', '-q', '-b', 'trunk', remote)
  await git(setup.root, 'remote', 'add', 'origin', remote)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  return { ...setup, bare: remote }
}

async function integrateFirst(setup, group) {
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  await implement(attempt)
  await submitWork({ ...setup, attempt: attempt.id, verify: checks })
  await approve(setup, attempt)
  await integrateWork({ ...setup, attempt: attempt.id, verify: checks })
}

test('prune retains integration locally and remotely even when landed, and retains unlanded session work', async t => {
  const setup = await withRemote(t)
  const protectedTree = await sessionCheckout(setup, 'keep')
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: trunk\n- integration: ${protectedTree.branch}\n- version: off\n- push: true\n`)
  await commit(setup.root)
  await git(setup.root, 'push', '-q', 'origin', 'trunk', protectedTree.branch)
  const pending = await sessionCheckout(setup, 'pending')
  await writeFile(path.join(pending.tree, 'unlanded.txt'), 'not yet landed')
  await commit(pending.tree)
  const result = await vibePrune(setup)
  assert.ok(result.kept.some(entry => entry.branch === protectedTree.branch && /통합 브랜치/.test(entry.reason)))
  assert.ok(result.kept.some(entry => entry.branch === pending.branch && /없는 커밋/.test(entry.reason)))
  await access(protectedTree.tree)
  await access(pending.tree)
  await git(setup.root, 'show-ref', '--verify', `refs/heads/${protectedTree.branch}`)
  await git(setup.bare, 'show-ref', '--verify', `refs/heads/${protectedTree.branch}`)
})

test('an independent adopted group waits for finish, then releases its checkout without deleting its remote branch', async (t) => {
  const setup = await withRemote(t)
  const external = path.join(setup.temporary, 'external-plan')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'feature/from-tool', external)
  const group = await startWork({ targetRoot: external, name: 'adopted', tasks: 'T001', groupVerify: ['node --version'], push: 'trunk' })
  assert.equal(group.managed, false)
  assert.equal(group.ownerSession, null)
  let result = await pruneWork({ targetRoot: setup.root, groups: true })
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find((entry) => entry.work === 'adopted').reason, /남은 태스크/)
  const worker = path.join(setup.temporary, 'external-unit')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'feature/from-user', worker)
  const attempt = await claimWork({ targetRoot: worker, work: 'adopted', task: 'T001', workspace: 'current' })
  assert.equal(attempt.managed, false)
  await implement(attempt)
  await git(worker, 'push', '-q', 'origin', attempt.branch)
  await submitWork({ ...setup, attempt: attempt.id, verify: checks })
  await approve(setup, attempt)
  await integrateWork({ ...setup, attempt: attempt.id, verify: checks })
  result = await vibePrune(setup)
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find(entry => entry.work === 'adopted').reason, /work finish/)
  const finished = await finishWork({ ...setup, work: 'adopted' })
  assert.ok(finished.verified, JSON.stringify(finished.integration))
  await publishWork({ ...setup, work: 'adopted' })
  await git(setup.root, 'merge', '--ff-only', group.branch)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  await git(setup.bare, 'show-ref', '--verify', 'refs/heads/work-record/adopted')
  result = await vibePrune(setup)
  assert.deepEqual(result.closed, ['adopted'], JSON.stringify(result.kept))
  await git(setup.bare, 'show-ref', '--verify', 'refs/heads/feature/from-tool')
  await git(setup.bare, 'show-ref', '--verify', 'refs/heads/feature/from-user')
  await access(worker)
  await assert.rejects(git(setup.bare, 'show-ref', '--verify', 'refs/heads/work-record/adopted'))
  assert.equal((await groupOf(setup.root, 'adopted')).status, 'pruned')
  assert.match((await groupOf(setup.root, 'adopted')).branchKept, /소유자가 정리/)
  // The checkout and its branch belong to whoever made them.
  await access(external)
  assert.match((await git(setup.root, 'branch', '--list', 'feature/from-tool')).stdout, /feature\/from-tool/)
  assert.deepEqual((await pruneWork({ targetRoot: setup.root, groups: true })).closed, [])
  assert.equal((await startWork({ targetRoot: external, name: 'later', tasks: 'T002' })).managed, false)
})

test('an expired owner cannot retire a released unit with unsaved or unmerged work', async (t) => {
  const setup = await withRemote(t)
  const { tree, branch } = await sessionCheckout(setup, 'demo')
  const group = await startWork({ targetRoot: tree, name: 'owned', workspace: 'current', tasks: 'T001 T002' })
  assert.deepEqual(group.ownerSession, { root: tree, branch, tag: 'demo' })
  const asked = []
  const live = async (branch, tag) => { asked.push([branch, tag]); return '살아 있는 세션 행이 있습니다.' }
  let result = await pruneWork({ targetRoot: setup.root, groups: true, activity: live })
  assert.deepEqual(asked, [[branch, 'demo']])
  assert.deepEqual(result.closed, [])
  assert.equal(result.kept.find((entry) => entry.work === 'owned').reason, '살아 있는 세션 행이 있습니다.')
  result = await pruneWork({ targetRoot: setup.root, groups: true })
  assert.match(result.kept.find((entry) => entry.work === 'owned').reason, /소유 세션의 상태/)
  assert.equal((await groupOf(setup.root, 'owned')).status, 'active')
  assert.deepEqual((await workMonitor({ targetRoot: setup.root })).groups.map((entry) => entry.id), ['owned'])
  // With no sign from the session, a group that moved within the stale window still counts as one.
  result = await pruneWork({ targetRoot: setup.root, groups: true, activity: async () => null })
  assert.match(result.kept.find((entry) => entry.work === 'owned').reason, /최근 90분/)
  const attempt = await claimWork({ ...setup, work: 'owned', task: 'T002' })
  await implement(attempt, 'two.txt')
  await releaseWork({ ...setup, attempt: attempt.id, reason: 'paused' })
  const pending = path.join(attempt.workspace, 'pending.txt')
  await writeFile(pending, 'unsaved')
  const copy = await publishWork({ ...setup, work: 'owned' })
  assert.ok(copy.pushed, JSON.stringify(copy))
  await age(setup.root, 'owned')
  const prune = () => pruneWork({ targetRoot: setup.root, groups: true, activity: async () => null })
  result = await prune()
  assert.deepEqual(result.closed, [])
  assert.equal(result.kept.find(entry => entry.attempt === attempt.id).path, attempt.workspace)
  await git(attempt.workspace, 'clean', '-f', '--', 'pending.txt')
  result = await prune()
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find(entry => entry.attempt === attempt.id).reason, /보존/)
  await access(attempt.workspace)
  await access(tree)
  assert.equal((await groupOf(setup.root, 'owned')).status, 'active')
  assert.equal((await git(setup.bare, 'show', `wip/${attempt.id.slice(0, 8)}:pending.txt`)).stdout, 'unsaved')
  await git(setup.bare, 'show', 'work-record/owned:record.json')
})

test('vibe prune keeps a session-owned group while its session takes part in the gate and closes it after the session ends', async (t) => {
  const setup = await fixture(t)
  const session = await openSessionWorkspace({ targetRoot: setup.root, kind: 'start', tag: 'live0001' })
  const group = await startWork({ targetRoot: session.root, name: 'session', workspace: 'current', tasks: 'T001' })
  assert.equal(group.ownerSession.tag, 'live0001')
  let result = await vibePrune({ targetRoot: setup.root })
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find((entry) => entry.work === 'session').reason, /공동 통합 참여자\(working\)/)
  assert.equal((await vibeBeat({ targetRoot: session.root, tag: 'live0001', end: true })).integration.status, 'withdrawn')
  await age(setup.root, 'session')
  result = await vibePrune({ targetRoot: setup.root })
  assert.deepEqual(result.closed, ['session'])
  assert.deepEqual((await workMonitor(setup)).groups, [])
  assert.equal((await workMonitor({ ...setup, work: 'session' })).groups[0].status, 'pruned')
})

test('cleanup and subsequent publication never retire a newer snapshot from another device', async t => {
  const setup = await withRemote(t)
  const { tree } = await sessionCheckout(setup, 'snapshot')
  const group = await startWork({ targetRoot: tree, name: 'snapshot', tasks: 'T001', push: 'trunk' })
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const file = path.join(attempt.workspace, 'draft.txt')
  await writeFile(file, 'first')
  assert.ok((await publishWork({ ...setup, work: group.id })).pushed)
  const wip = 'wip/' + attempt.id.slice(0, 8)
  const other = path.join(setup.temporary, 'other')
  await git(setup.root, 'worktree', 'add', '-q', '--detach', other, 'origin/' + wip)
  await writeFile(path.join(other, 'draft.txt'), 'newer')
  await commit(other)
  await git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/' + wip)
  await git(attempt.workspace, 'clean', '-f', '--', 'draft.txt')
  await releaseWork({ ...setup, attempt: attempt.id, reason: 'done here' })
  const result = await pruneWork({ ...setup, groups: true })
  assert.deepEqual(result.cleaned, [attempt.id])
  assert.equal((await git(setup.bare, 'show', wip + ':draft.txt')).stdout, 'newer')
  await age(setup.root, group.id)
  const ended = await pruneWork({ ...setup, groups: true, activity: async () => null })
  assert.deepEqual(ended.closed, [group.id])
  assert.match(ended.kept.find(entry => entry.work === group.id).reason, /다른 기기/)
  await pruneWork({ ...setup, groups: true })
  await git(setup.bare, 'show-ref', '--verify', 'refs/heads/work-record/snapshot')
  assert.equal((await git(setup.bare, 'show', wip + ':draft.txt')).stdout, 'newer')
})

test('a recently paused owner protects a pending gate and reports how to withdraw', async t => {
  const setup = await fixture(t)
  const tag = 'held0001'
  const session = await openSessionWorkspace({ targetRoot: setup.root, kind: 'start', tag })
  const group = await startWork({ targetRoot: session.root, name: 'pending', tasks: 'T001', groupVerify: ['node --version'] })
  await integrateFirst(setup, group)
  const finished = await finishWork({ ...setup, work: group.id })
  assert.equal(finished.integration.pending, true)
  assert.equal((await vibeBeat({ targetRoot: session.root, tag, end: true })).integration.status, 'paused')
  await age(setup.root, group.id)
  const result = await vibePrune(setup)
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find(entry => entry.work === group.id).reason, /paused.*withdraw --participant/)
})

test('an owner who has already removed the checkout and branch can retire the empty record', async t => {
  const setup = await fixture(t)
  const targetRoot = path.join(setup.temporary, 'gone')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'gone', targetRoot)
  await startWork({ targetRoot, name: 'gone', tasks: 'T001' })
  await git(setup.root, 'worktree', 'remove', targetRoot)
  await git(setup.root, 'branch', '-d', 'gone')
  assert.deepEqual((await vibePrune(setup)).closed, ['gone'])
})

test('without a landing branch, finish stays pending until the owner explicitly withdraws', async t => {
  const setup = await fixture(t)
  const targetRoot = path.join(setup.temporary, 'personal')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'personal', targetRoot)
  const group = await startWork({ targetRoot, name: 'personal', tasks: 'T001', groupVerify: ['node --version'] })
  await integrateFirst(setup, group)
  const finished = await finishWork({ ...setup, work: group.id })
  assert.equal(finished.integration.reason, 'land-unset')
  const result = await vibePrune(setup)
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find(entry => entry.work === group.id).reason, /land.*withdraw --participant/)
  const store = await openIntegration(await vibeSession({ targetRoot }))
  assert.ok((await store.withdraw({ tag: group.integrationTag })).ok)
  assert.deepEqual((await vibePrune(setup)).closed, [group.id])
})

test('a peer can finish a submitted plan only at its exact gate input', async t => {
  const setup = await fixture(t)
  const targetRoot = path.join(setup.temporary, 'waiting')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'waiting', targetRoot)
  const group = await startWork({ targetRoot, name: 'waiting', tasks: 'T001', groupVerify: ['node --version'] })
  await integrateFirst(setup, group)
  const { ready } = await finishWork({ ...setup, work: group.id }, { integration: async () => ({ pending: true, reason: 'waiting' }) })
  const participant = { branch: group.branch, tag: group.integrationTag, status: 'landed', head: ready.commit }
  const prune = extra => pruneWork({ ...setup, groups: true, participants: [{ ...participant, ...extra }] })
  assert.deepEqual((await prune({ head: setup.initial })).closed, [])
  assert.deepEqual((await prune({ reconciled: { verified: false } })).closed, [])
  assert.deepEqual((await prune()).closed, [group.id])
})
