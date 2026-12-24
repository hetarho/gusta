import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { machines, git } from './helpers/vibe-fixture.mjs'
import { prepareSessionWorkspace } from '../src/session-workspace.mjs'
import { openIntegrationBranch } from '../src/integration-branch.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe-session.mjs'

const NAME = 'main-next'
const commit = async (root, file, text) => {
  await writeFile(path.join(root, file), text)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', `edit ${file}`)
  return git(root, 'rev-parse', 'HEAD')
}
// Two clones of a project that lands on main. SETTINGS lacks the integration key.
async function project(t, settings = '') {
  const value = await machines(t), { a, b } = value
  await commit(a, 'spec/SETTINGS.md', `# SETTINGS\n- land: main\n${settings}`)
  await git(a, 'push', '-q', 'origin', 'main'); await git(b, 'pull', '-q', '--ff-only')
  return { ...value, land: await git(a, 'rev-parse', 'HEAD') }
}
const heads = async (root) => (await git(root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n').filter(Boolean)
const tipOf = (root, name = NAME) => git(root, 'rev-parse', `refs/heads/${name}`)
const holds = (root, ref, sha) => git(root, 'merge-base', '--is-ancestor', sha, ref).then(() => true, () => false)
const open = (root, tag, options = {}) => prepareSessionWorkspace({ targetRoot: root, tag, ...options })

test('the first session creates the branch from the land of the remote and later ones start at its tip', async (t) => {
  const { a, b, remote, land } = await project(t)
  // The opening clone has not seen the newest land yet.
  const newer = await commit(b, 'later.txt', 'later\n'); await git(b, 'push', '-q', 'origin', 'main')
  const first = await open(a, 'aa')
  assert.deepEqual(first.integrationBranch, { name: NAME, scope: 'remote', created: true, tip: newer })
  assert.equal(await tipOf(remote), newer); assert.equal(await git(first.root, 'rev-parse', 'HEAD'), newer)
  assert.equal(await git(a, 'rev-parse', 'HEAD'), land)
  // Work merged there reaches the next session, and nobody creates the branch again.
  await git(b, 'switch', '-qc', 'merged'); const merged = await commit(b, 'merged.txt', 'merged\n')
  await git(b, 'push', '-q', 'origin', `HEAD:refs/heads/${NAME}`); await git(b, 'switch', '-q', 'main')
  const second = await open(b, 'bb')
  assert.deepEqual([second.integrationBranch.created, second.sourceHead], [false, merged])
  // An explicit base and an improvement pull request stay outside the branch.
  const picked = await open(b, 'cc', { base: land }), improvement = await open(b, 'dd', { kind: 'self-improve-remote' })
  assert.deepEqual([picked.sourceHead, picked.integrationBranch, improvement.sourceHead, improvement.integrationBranch], [land, undefined, newer, undefined])
})

test('two sessions opened at once from two clones share one branch', async (t) => {
  const { a, b, remote, land } = await project(t)
  const opened = await Promise.all([open(a, 'aa'), open(b, 'bb')])
  assert.deepEqual(opened.map(({ sourceHead, integrationBranch: { tip, scope } }) => [sourceHead, tip, scope]), [[land, land, 'remote'], [land, land, 'remote']], JSON.stringify(opened.map((entry) => entry.integrationBranch)))
  assert.equal((await heads(remote)).filter((name) => name === NAME).length, 1)
})

test('the loser of the creation takes the tip of the winner and overwrites nothing', async (t) => {
  const { a, b, remote } = await project(t)
  await git(b, 'switch', '-qc', 'winner'); const winner = await commit(b, 'winner.txt', 'winner\n')
  const context = await vibeSession({ targetRoot: a })
  const { runRemote } = await import('../src/session-publish.mjs')
  const result = await openIntegrationBranch(context, { remote: async (args) => {
    // The other session's push arrives just before this one's.
    if (args[0] === 'push' && args.at(-1).endsWith(`:refs/heads/${NAME}`)) await git(b, 'push', '-q', 'origin', `HEAD:refs/heads/${NAME}`)
    return runRemote(context, args)
  } })
  assert.deepEqual(result, { name: NAME, scope: 'remote', tip: winner, created: false })
  assert.equal(await tipOf(remote), winner)
})

test('commits of the opening checkout that the branch lacks are in the session', async (t) => {
  const { a, b, remote } = await project(t)
  await open(a, 'aa')
  const planned = await commit(a, 'planned.txt', 'planned\n')
  assert.equal((await open(a, 'bb')).sourceHead, planned)
  await git(b, 'switch', '-qc', 'merged'); const merged = await commit(b, 'merged.txt', 'merged\n')
  await git(b, 'push', '-q', 'origin', `HEAD:refs/heads/${NAME}`)
  const both = await open(a, 'cc')
  assert.deepEqual([await holds(both.root, 'HEAD', planned), await holds(both.root, 'HEAD', merged)], [true, true])
  assert.equal(await git(both.root, 'status', '--porcelain'), '')
  // The opening checkout and the branch stay where they were.
  assert.deepEqual([await git(a, 'rev-parse', 'HEAD'), await tipOf(remote)], [planned, merged])
  // A conflict: the session starts from the checkout's commit and names the files.
  const conflicting = await commit(a, 'merged.txt', 'other\n'), stopped = await open(a, 'dd')
  assert.deepEqual([stopped.sourceHead, stopped.integrationBranch.conflicts, stopped.integrationBranch.tip], [conflicting, ['merged.txt'], merged])
})

test('a branch of that name that GUSTA did not create is refused and stays as it is', async (t) => {
  const { a, b, remote, land } = await project(t)
  await git(b, 'switch', '-qc', NAME); const own = await commit(b, 'own.txt', 'own\n')
  // Known only to the clone it was made in.
  await assert.rejects(open(b, 'aa'), /main-next.*integration/)
  assert.ok(!(await heads(remote)).includes(NAME))
  await git(b, 'push', '-q', 'origin', NAME)
  await assert.rejects(open(a, 'bb'), /main-next.*spec\/SETTINGS\.md integration/)
  assert.deepEqual([await tipOf(remote), await tipOf(b)], [own, own])
  assert.equal((await git(a, 'worktree', 'list')).split('\n').length, 1)
  // Another name works.
  await commit(a, 'spec/SETTINGS.md', '# SETTINGS\n- land: main\n- integration: shared-work\n')
  assert.equal((await open(a, 'cc')).integrationBranch.name, 'shared-work')
  assert.equal(await tipOf(remote, 'shared-work'), land)
})

for (const setting of ['session-push', 'coord-push', null]) test(`the branch stays in this clone ${setting ? `with ${setting} off` : 'without a remote'}`, async (t) => {
  const { a, remote, land } = await project(t, setting ? `- ${setting}: false\n- push: true\n` : '')
  if (!setting) await git(a, 'remote', 'remove', 'origin')
  const before = await heads(remote), first = await open(a, 'aa')
  assert.deepEqual(first.integrationBranch, { name: NAME, scope: 'clone', created: true, tip: land })
  assert.equal(await tipOf(a), land); assert.deepEqual(await heads(remote), before)
  assert.equal((await open(a, 'bb')).integrationBranch.created, false)
})

test('without a land branch a session opens from the checkout as before', async (t) => {
  const { a, remote } = await project(t)
  // The fixture's STATE names a land branch in the old way.
  const state = path.join(a, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('- push: main\n', ''))
  for (const [tag, text] of [['aa', '- land: current\n'], ['bb', '- land: ?\n']]) {
    const head = await commit(a, 'spec/SETTINGS.md', `# SETTINGS\n${text}`), opened = await open(a, tag)
    assert.deepEqual([opened.sourceHead, opened.integrationBranch], [head, undefined])
  }
  assert.deepEqual([(await heads(a)).includes(NAME), (await heads(remote)).includes(NAME)], [false, false])
})

test('a name another setting uses is refused at opening, and an unreachable remote does not stop it', async (t) => {
  const { a, temporary, remote, land } = await project(t)
  await commit(a, 'spec/SETTINGS.md', `# SETTINGS\n- land: main\n- deploy: ${NAME}\n`)
  await assert.rejects(open(a, 'aa'), /deploy.*integration/)
  assert.ok(!(await heads(remote)).includes(NAME))
  await git(a, 'reset', '-q', '--hard', land)
  await git(a, 'remote', 'set-url', 'origin', path.join(temporary, 'away.git'))
  const offline = await open(a, 'bb')
  assert.deepEqual([offline.sourceHead, offline.integrationBranch.reason, offline.integrationBranch.created], [land, 'unavailable', false])
})

test('the shared record lists the created branch and a branch that went missing is made again', async (t) => {
  const { a, b, remote, land } = await project(t)
  await open(a, 'aa')
  const { state } = await (await openIntegration(await vibeSession({ targetRoot: b }))).read()
  assert.deepEqual([Object.keys(state.branches), state.branches[NAME].land, state.branches[NAME].from], [[NAME], 'main', land])
  await git(remote, 'update-ref', '-d', `refs/heads/${NAME}`)
  assert.equal((await open(b, 'bb')).integrationBranch.created, true)
  assert.equal(await tipOf(remote), land)
})
