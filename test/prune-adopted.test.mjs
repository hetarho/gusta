import assert from 'node:assert/strict'
import { access, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startWork, claimWork, submitWork, integrateWork, releaseWork } from '../src/work-groups.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { pruneWork, vibePrune } from '../src/prune.mjs'
import { runtimeRoot, readRuntime, transaction } from '../src/work-runtime.mjs'
import { workMonitor } from '../src/work-monitor.mjs'
import { vibeBeat } from '../src/vibe.mjs'
import { openSessionWorkspace } from '../src/integration-run.mjs'
import { git, checks, fixture, implement, approve } from './helpers/work-fixture.mjs'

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

test('an adopted group without an owner session closes its record once its scope is integrated, keeping the checkout', async (t) => {
  const setup = await fixture(t)
  const external = path.join(setup.temporary, 'external-plan')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'feature/from-tool', external)
  const group = await startWork({ targetRoot: external, name: 'adopted', tasks: 'T001' })
  assert.equal(group.managed, false)
  assert.equal(group.ownerSession, null)
  let result = await pruneWork({ targetRoot: setup.root, groups: true })
  assert.deepEqual(result.closed, [])
  assert.match(result.kept.find((entry) => entry.work === 'adopted').reason, /남은 태스크/)
  const attempt = await claimWork({ ...setup, work: 'adopted', task: 'T001' })
  await implement(attempt)
  await submitWork({ ...setup, attempt: attempt.id, verify: checks })
  await approve(setup, attempt)
  await integrateWork({ ...setup, attempt: attempt.id, verify: checks })
  result = await pruneWork({ targetRoot: setup.root, groups: true })
  assert.deepEqual(result.closed, ['adopted'])
  assert.equal((await groupOf(setup.root, 'adopted')).status, 'pruned')
  assert.match((await groupOf(setup.root, 'adopted')).branchKept, /소유자가 정리/)
  // The checkout and its branch belong to whoever made them.
  await access(external)
  assert.match((await git(setup.root, 'branch', '--list', 'feature/from-tool')).stdout, /feature\/from-tool/)
  assert.deepEqual((await pruneWork({ targetRoot: setup.root, groups: true })).closed, [])
})

test('a session-owned group lives as long as its session; an unmerged unit keeps its workspace after the group closes', async (t) => {
  const setup = await fixture(t)
  const { tree, branch } = await sessionCheckout(setup, 'demo')
  const group = await startWork({ targetRoot: tree, name: 'owned', workspace: 'current', tasks: 'T001 T002' })
  assert.deepEqual(group.ownerSession, { root: tree, branch, tag: 'demo' })
  const attempt = await claimWork({ ...setup, work: 'owned', task: 'T002' })
  await implement(attempt, 'two.txt')
  await releaseWork({ ...setup, attempt: attempt.id, reason: 'paused' })
  const asked = []
  const live = async (...args) => { asked.push(args); return '살아 있는 세션 행이 있습니다.' }
  let result = await pruneWork({ targetRoot: setup.root, groups: true, activity: live })
  assert.deepEqual(asked, [[branch, 'demo']])
  assert.deepEqual(result.closed, [])
  assert.equal(result.kept.find((entry) => entry.work === 'owned').reason, '살아 있는 세션 행이 있습니다.')
  result = await pruneWork({ targetRoot: setup.root, groups: true })
  assert.match(result.kept.find((entry) => entry.work === 'owned').reason, /소유 세션의 상태/)
  assert.equal((await groupOf(setup.root, 'owned')).status, 'active')
  // The monitor lists current plans only; a closed plan stays readable by name.
  assert.deepEqual((await workMonitor({ targetRoot: setup.root })).groups.map((entry) => entry.id), ['owned'])
  // With no sign from the session, a group that moved within the stale window still counts as one.
  result = await pruneWork({ targetRoot: setup.root, groups: true, activity: async () => null })
  assert.match(result.kept.find((entry) => entry.work === 'owned').reason, /최근 90분/)
  await age(setup.root, 'owned')
  result = await pruneWork({ targetRoot: setup.root, groups: true, activity: async () => null })
  assert.deepEqual(result.closed, ['owned'])
  const unit = result.kept.find((entry) => entry.attempt === attempt.id)
  assert.equal(unit.path, attempt.workspace)
  assert.match(unit.reason, /보존/)
  await access(attempt.workspace)
  await access(tree)
  assert.deepEqual((await workMonitor({ targetRoot: setup.root })).groups, [])
  assert.equal((await workMonitor({ targetRoot: setup.root, work: 'owned' })).groups[0].status, 'pruned')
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
  assert.equal((await groupOf(setup.root, 'session')).status, 'pruned')
})
