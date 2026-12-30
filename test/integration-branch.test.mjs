import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { machines, git, execute, archiveTask } from './helpers/vibe-fixture.mjs'
import { prepareSessionWorkspace } from '../src/session-workspace.mjs'
import { reviewMissing } from '../src/coord-doc.mjs'
import { openIntegrationBranch, mergeSession, reviewRepair, reviewRemains, checkRemains, mergeHold, heldCommit, MERGE_ATTEMPTS } from '../src/integration-branch.mjs'
import { mergeIntegration } from '../src/integration-run.mjs'
import { runRemote } from '../src/session-publish.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { said } from './helpers/inbox.mjs'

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

// Merging a session's finished work (vibe integration merge).
const merge = (session, tag, injected) => mergeIntegration({ targetRoot: session.root, tag }, injected)
const remoteOf = async (root) => { const context = await vibeSession({ targetRoot: root }); return (args) => runRemote(context, args) }

test('a merge takes in what the others merged and what land gained, then moves the branch to the session', async (t) => {
  const { a, b, remote } = await project(t)
  const [first, second] = [await open(a, 'aa'), await open(b, 'bb')]
  const one = await commit(first.root, 'one.txt', 'one\n'), merged = await merge(first, 'aa')
  assert.deepEqual([merged.ok, merged.branch, merged.scope, merged.merged, merged.took], [true, NAME, 'remote', one, []], JSON.stringify(merged))
  assert.equal(await tipOf(remote), one)
  // Planning published on land reaches the integration branch with the next merge of any session.
  const planned = await commit(a, 'spec/plan.md', '# plan\n'); await git(a, 'push', '-q', 'origin', 'main')
  const two = await commit(second.root, 'two.txt', 'two\n'), both = await merge(second, 'bb')
  assert.deepEqual([both.ok, both.took.map((entry) => [entry.ref, entry.merged])], [true, [[`refs/remotes/origin/${NAME}`, one], ['refs/remotes/origin/main', planned]]], JSON.stringify(both))
  for (const sha of [one, two, planned]) assert.ok(await holds(remote, `refs/heads/${NAME}`, sha))
  assert.equal((await merge(second, 'bb')).unchanged, true)
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/main'), planned)
})

for (const losses of [2, MERGE_ATTEMPTS]) test(`a merge that loses ${losses} times in a row ${losses < MERGE_ATTEMPTS ? 'gets in after taking those in' : 'waits for the next boundary'}, never by force`, async (t) => {
  const { a, b, remote } = await project(t)
  const session = await open(a, 'aa'), own = await commit(session.root, 'own.txt', 'own\n'), run = await remoteOf(session.root), pushes = []
  const result = await merge(session, 'aa', { remote: async (args) => {
    if (args[0] === 'push' && args.at(-1).endsWith(`:refs/heads/${NAME}`)) {
      pushes.push(args)
      if (pushes.length <= losses) {
        // Another session's merge arrives just before this one's.
        await git(b, 'fetch', '-q', 'origin'); await git(b, 'switch', '-q', '--detach', `origin/${NAME}`)
        await commit(b, `other${pushes.length}.txt`, 'other\n'); await git(b, 'push', '-q', 'origin', `HEAD:refs/heads/${NAME}`)
      }
    }
    return run(args)
  } })
  assert.equal(pushes.some((args) => args.some((arg) => arg.startsWith('--force') || arg.startsWith('+'))), false)
  assert.equal(result.took.length, Math.min(losses, MERGE_ATTEMPTS - 1))
  for (let i = 1; i <= losses; i++) assert.equal(await git(remote, 'show', `refs/heads/${NAME}:other${i}.txt`), 'other')
  if (losses < MERGE_ATTEMPTS) assert.deepEqual([result.ok, result.attempts, await tipOf(remote)], [true, losses + 1, result.merged])
  else {
    assert.deepEqual([result.ok, result.reason, pushes.length, await holds(remote, `refs/heads/${NAME}`, own)], [false, 'outpaced', MERGE_ATTEMPTS, false])
    assert.equal((await merge(session, 'aa')).ok, true)
    assert.ok(await holds(remote, `refs/heads/${NAME}`, own))
  }
})

test('a merge the remote refuses for another reason, or whose answer is lost, is told apart from a lost race', async (t) => {
  const { a, remote } = await project(t)
  const session = await open(a, 'aa'), run = await remoteOf(session.root)
  await commit(session.root, 'own.txt', 'own\n')
  const failing = (after) => ({ remote: async (args) => {
    if (args[0] !== 'push' || !args.at(-1).endsWith(`:refs/heads/${NAME}`)) return run(args)
    if (after) await run(args)
    throw new Error('the connection was closed')
  } })
  const refused = await merge(session, 'aa', failing(false))
  assert.deepEqual([refused.reason, refused.error], ['push-failed', 'the connection was closed'])
  const lost = await merge(session, 'aa', failing(true))
  assert.deepEqual([lost.ok, lost.merged], [true, await tipOf(remote)])
})

test('a conflict merges nothing, names the files and leaves the session as it was', async (t) => {
  const { a, b, remote } = await project(t)
  const [first, second] = [await open(a, 'aa'), await open(b, 'bb')]
  const theirs = await commit(first.root, 'same.txt', 'first\n'); await merge(first, 'aa')
  const own = await commit(second.root, 'same.txt', 'second\n'), result = await merge(second, 'bb')
  assert.deepEqual([result.ok, result.reason, result.conflicts, result.behind], [false, 'conflict', ['same.txt'], theirs])
  assert.deepEqual([await git(second.root, 'rev-parse', 'HEAD'), await git(second.root, 'status', '--porcelain'), await tipOf(remote)], [own, '', theirs])
  assert.match(result.nextAction, new RegExp(theirs))
})

test('unfinished work is not merged: a task the session is doing, an open review repair, open findings, an open unit observation', async (t) => {
  const { a, remote, land } = await project(t)
  const session = await open(a, 'aa'), { root } = session
  const held = async () => { const { ok, reason, held: why } = await merge(session, 'aa'); return [ok, reason, why?.reason, why?.task ?? why?.checks] }
  const state = path.join(root, 'spec/STATE.md'), text = await readFile(state, 'utf8')
  await commit(root, 'spec/STATE.md', text.replace('| T001 | first | ARCH | - | todo |', '| T001 | first | ARCH | - | doing@261224.aa |'))
  assert.deepEqual(await held(), [false, 'held', 'task-open', 'T001'])
  await commit(root, 'spec/STATE.md', text)
  // The repair of T001's review, as the loop queues it, and later work on top.
  await archiveTask(root, 'T001')
  const repair = (await readFile(path.join(root, 'spec/tasks/T002.second.md'), 'utf8')).replace('# T002 example', '# T003 Fix')
  await writeFile(path.join(root, `spec/tasks/T003.${reviewRepair('T001')}.md`), repair)
  await commit(root, 'spec/STATE.md', (await readFile(state, 'utf8')).replace('\n\n## next', '\n| T003 | fix | ARCH | - | todo |\n\n## next'))
  await commit(root, 'later.txt', 'later\n')
  assert.deepEqual(await held(), [false, 'held', 'review-repair', 'T003'])
  // Planning alone publishes the repair task, not the work it repairs.
  const file = `spec/tasks/T003.${reviewRepair('T001')}.md`
  await commit(a, file, repair); await git(a, 'push', '-q', 'origin', 'main')
  assert.deepEqual(await held(), [false, 'held', 'review-repair', 'T003'])
  await archiveTask(root, 'T003'); await commit(root, 'fixed.txt', 'fixed\n')
  // Out of repair rounds: the owner's open inbox line holds it.
  const inbox = await vibeInbox({ targetRoot: root, step: 'add', tag: 'aa', kind: 'parked', ref: ['T001'], ...said('T001: review findings remain after 2 fix rounds (P2 a.js:1); decide how to proceed') })
  assert.deepEqual(await held(), [false, 'held', 'review-findings', 'T001'], JSON.stringify(inbox))
  const [line] = (await vibeInbox({ targetRoot: root, step: 'list' })).inbox
  await vibeInbox({ targetRoot: root, step: 'resolve', tag: 'aa', id: [line.id] })
  // A unit reported an observation nobody made yet. The shared record keeps it for the next merge.
  const look = { id: 'T001-AC1', scenario: 'Open the page', steps: ['Open it'], expected: 'It shows', status: 'not-run', reason: 'no tool here', owner: 'host', stage: 'unit' }
  assert.equal((await mergeIntegration({ targetRoot: root, tag: 'aa', agentChecks: [look] })).held?.reason, 'unit-observation')
  assert.deepEqual(await held(), [false, 'held', 'unit-observation', ['T001-AC1']])
  assert.equal(await tipOf(remote), land)
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  await store.register({ tag: 'aa', agentChecks: [{ ...look, status: 'pass', reason: '', observed: 'It shows', evidence: ['page.png'] }] })
  const done = await merge(session, 'aa')
  assert.deepEqual([done.ok, await tipOf(remote)], [true, await git(root, 'rev-parse', 'HEAD')], JSON.stringify(done))
})

test('what another session landed with an open review repair or open findings holds no other session', async (t) => {
  const { a, b, remote } = await project(t)
  const session = await open(b, 'bb')
  // The final gate lands a run that ended before its repair, or that ran out of repair rounds.
  await archiveTask(a, 'T001')
  const repair = (await readFile(path.join(a, 'spec/tasks/T002.second.md'), 'utf8')).replace('# T002 example', '# T003 Fix')
  await writeFile(path.join(a, `spec/tasks/T003.${reviewRepair('T001')}.md`), repair)
  const landed = await commit(a, 'spec/STATE.md', (await readFile(path.join(a, 'spec/STATE.md'), 'utf8')).replace('\n\n## next', '\n| T003 | fix | ARCH | - | todo |\n\n## next'))
  await git(a, 'push', '-q', 'origin', 'main')
  await vibeInbox({ targetRoot: a, step: 'add', tag: 'aa', kind: 'parked', ref: ['T001'], ...said(`T001: 리뷰 지적이 남았다 (P2 a.js:1) [${reviewRemains('T001')}]`) })
  await commit(session.root, 'own.txt', 'own\n')
  const merged = await merge(session, 'bb')
  assert.deepEqual([merged.ok, merged.held, await holds(remote, `refs/heads/${NAME}`, landed)], [true, undefined, true], JSON.stringify(merged))
})

test('a review without a verdict holds the branch that has the task done until its line is settled, and never what is shared already', async (t) => {
  const { a, b, remote } = await project(t)
  const [first, second] = [await open(a, 'aa'), await open(b, 'bb')]
  const add = (root, refs, origin) => vibeInbox({ targetRoot: root, step: 'add', tag: 'aa', kind: 'parked', ref: refs, ...said(`리뷰가 판정을 내지 못했다 [${reviewMissing(origin)}]`) })
  const settle = async (root) => { for (const { id } of (await vibeInbox({ targetRoot: root, step: 'list' })).inbox) await vibeInbox({ targetRoot: root, step: 'resolve', tag: 'aa', id: [id] }) }
  await archiveTask(first.root, 'T001'); await commit(first.root, 'one.txt', 'one\n')
  await add(first.root, ['T001'], 'T001')
  const held = await merge(first, 'aa')
  assert.deepEqual([held.ok, held.held], [false, { reason: 'review-missing', task: 'T001' }], JSON.stringify(held))
  assert.match(held.nextAction, /vibe loop --tag aa --review all.*vibe inbox resolve/)
  // Another session, whose branch lacks the task, merges.
  await commit(second.root, 'two.txt', 'two\n')
  assert.equal((await merge(second, 'bb')).ok, true)
  await settle(first.root)
  assert.equal((await merge(first, 'aa')).ok, true)
  // The tip holds the task now: the same line holds nobody. A fix task that only this branch has is held.
  await add(first.root, ['T001'], 'T001')
  await commit(first.root, 'more.txt', 'more\n')
  assert.equal((await merge(first, 'aa')).ok, true)
  await settle(first.root); await archiveTask(first.root, 'T002'); await commit(first.root, 'fix.txt', 'fix\n')
  await add(first.root, ['T001', 'T002'], 'T001')
  const before = await tipOf(remote)
  assert.deepEqual([(await merge(first, 'aa')).held, await tipOf(remote)], [{ reason: 'review-missing', task: 'T002' }, before])
})

test('a spec error of the session stops the merge, one the branch already has does not', async (t) => {
  const { a, remote } = await project(t)
  const session = await open(a, 'aa'), file = 'spec/tasks/T002.second.md', text = await readFile(path.join(session.root, file), 'utf8')
  const before = await tipOf(remote)
  await commit(session.root, file, text.replace('ssot:ARCH-1', 'ssot:ARCH-9'))
  const refused = await merge(session, 'aa')
  assert.deepEqual([refused.ok, refused.reason, await tipOf(remote)], [false, 'spec', before], JSON.stringify(refused))
  assert.match(refused.errors.join('\n'), /ARCH-9/)
  await git(session.root, 'push', '-q', 'origin', `HEAD:refs/heads/${NAME}`)
  await commit(session.root, 'more.txt', 'more\n')
  assert.equal((await merge(session, 'aa')).ok, true)
})

test('a commit that holds a secret value is never pushed, also once a later commit removed it', async (t) => {
  const { a, remote } = await project(t), secret = 'k1t-s3cret-value-0123456789'
  const session = await open(a, 'aa'), before = await tipOf(remote)
  await commit(session.root, 'leak.txt', secret); await commit(session.root, 'leak.txt', 'removed\n')
  const context = await vibeSession({ targetRoot: session.root })
  const result = await mergeSession(context, { check: async () => [], takeIn: async () => ({ ok: true, taken: [], integration: await openIntegrationBranch(context) }) }, { secrets: async () => [{ id: 'KEY', value: secret }] })
  assert.deepEqual([result.ok, result.reason, await tipOf(remote)], [false, 'secret-leak', before])
  assert.equal(JSON.stringify(result).includes(secret), false)
})

for (const setting of ['session-push', null]) test(`${setting ? `with ${setting} off` : 'without a remote'} a merge moves the branch of this clone, forward only`, async (t) => {
  const { a, remote } = await project(t, setting ? `- ${setting}: false\n- push: true\n` : '')
  if (!setting) await git(a, 'remote', 'remove', 'origin')
  const before = await git(remote, 'for-each-ref', 'refs/heads'), [first, second] = [await open(a, 'aa'), await open(a, 'bb')]
  const one = await commit(first.root, 'one.txt', 'one\n'), merged = await merge(first, 'aa')
  assert.deepEqual([merged.ok, merged.scope, await tipOf(a)], [true, 'clone', one], JSON.stringify(merged))
  await commit(second.root, 'two.txt', 'two\n')
  const both = await merge(second, 'bb')
  assert.deepEqual([both.ok, await tipOf(a), await holds(a, `refs/heads/${NAME}`, one)], [true, both.merged, true])
  // Someone has the branch checked out with changes: they stay, and the merge says so.
  const holder = path.join(path.dirname(a), 'holder'); await git(a, 'worktree', 'add', '-q', holder, NAME); await writeFile(path.join(holder, 'one.txt'), 'edited\n')
  await commit(second.root, 'three.txt', 'three\n')
  const dirty = await merge(second, 'bb')
  assert.deepEqual([dirty.reason, await tipOf(a), await readFile(path.join(holder, 'one.txt'), 'utf8')], ['push-failed', both.merged, 'edited\n'])
  if (setting) assert.equal(await git(remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), before.split('\n').map((line) => line.split('refs/heads/')[1]).join('\n'))
})

test('a project branch, an improvement pull request and a project without the branch merge nothing', async (t) => {
  const { a, remote, land } = await project(t)
  await open(a, 'aa')
  const improvement = await open(a, 'dd', { kind: 'self-improve-remote' }); await commit(improvement.root, 'idea.txt', 'idea\n')
  assert.deepEqual([(await merge({ root: a }, 'aa')).reason, (await merge(improvement, 'dd')).reason, await tipOf(remote)], ['not-a-session-branch', 'outside-until-picked', land])
  await assert.rejects(mergeIntegration({ targetRoot: a }), /--tag/)
  const cli = await execute(process.execPath, [fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)), 'vibe', 'integration', 'merge', '--tag', 'dd'], { cwd: improvement.root }).catch((error) => error)
  assert.equal(JSON.parse(cli.stdout).reason, 'outside-until-picked')
})

test('a failed check line holds its session by literals in any language, and lines saved in English words still count', () => {
  const commit = 'a'.repeat(40)
  for (const text of [`검사가 실패한다 [${checkRemains(commit)}] 합쳐지지 않는다 [${mergeHold('aa')}]`, `a task check it broke still fails at ${commit}: x. Nothing of session aa merges until this line is resolved`]) {
    assert.deepEqual([heldCommit(text, 'aa'), heldCommit(text, 'a'), heldCommit(text, 'bb')], [commit, null, null], text)
  }
})
