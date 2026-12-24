import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, readFile, mkdir, chmod } from 'node:fs/promises'
import path from 'node:path'
import { archiveTask, machines, git } from './helpers/vibe-fixture.mjs'
import { git as runGit, inspectWorkspace } from '../src/workspace.mjs'
import { runRemote } from '../src/session-publish.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { openIntegration, gateExpired } from '../src/integration-gate.mjs'
import { finalizeIntegration, vibeIntegration, machinePaths, targetMissing } from '../src/integration-run.mjs'
import { runVibeCheck } from '../src/vibe-check.mjs'
import { assertSpecClose } from '../src/vibe.mjs'
import { SkillPackageError } from '../src/errors.mjs'

async function setup(t, { push = true } = {}) {
  const fixture = await machines(t)
  await git(fixture.a, 'branch', 'delivery')
  await git(fixture.a, 'push', '-q', 'origin', 'delivery')
  const roots = [fixture.a, fixture.b], contexts = [], stores = []
  for (const [index, root] of roots.entries()) {
    await git(root, 'switch', '-qc', `work-${index}`)
    await writeFile(path.join(root, `feature-${index}.js`), `export const value = ${index}\n`)
    await git(root, 'add', '-A'); await git(root, 'commit', '-qm', `feature ${index}`)
    const workspace = await inspectWorkspace({ targetRoot: root })
    const context = { root, branch: workspace.git.branch, workspace, runtime: runtimeRoot(workspace), remote: 'origin', branches: { coord: 'session-ledger', coordPush: true, land: 'delivery', push, via: 'merge' } }
    contexts.push(context); stores.push(await openIntegration(context))
  }
  return { ...fixture, contexts, stores }
}

test('two remote coordinators elect one owner only after every registered session is explicitly ready', async (t) => {
  const { stores: [first, second], contexts } = await setup(t)
  await first.register({ tag: 'same', host: 'same-host' })
  await second.register({ tag: 'same', host: 'same-host' })
  await second.ready({ tag: 'same', host: 'same-host' })
  assert.equal((await second.claim({ tag: 'same' })).reason, 'sessions-working')
  await first.ready({ tag: 'same', host: 'same-host' })
  const claims = await Promise.all([first.claim({ tag: 'same' }), second.claim({ tag: 'same' })])
  assert.equal(claims.filter((entry) => entry.ok).length, 1)
  assert.equal(claims.find((entry) => !entry.ok).reason, 'integration-owned')
  const gate = claims.find((entry) => entry.ok).value.gate
  assert.equal(gate.cohort.length, 2)
  await git(contexts[1].root, 'switch', '-qc', 'next-work')
  const next = await openIntegration({ ...contexts[1], branch: 'next-work' })
  await next.register({ tag: 'next' })
  assert.equal((await first.read()).state.gate.cohort.length, 2)
  assert.equal(Object.values((await first.read()).state.participants).filter((entry) => entry.status === 'working').length, 1)
})

test('a tracking ref another process of the clone moves meanwhile neither hides the record nor undoes a landing', async (t) => {
  const { contexts: [context], stores: [store] } = await setup(t)
  await store.register({ tag: 'one' })
  for (const words of ['cannot lock ref', 'incorrect old value provided']) {
    let races = 1, fetches = 0
    const racing = await openIntegration(context, { remote: async (args) => {
      if (args[0] === 'fetch') { fetches++; if (races-- > 0) throw new Error(`error: fetching ref failed: ${words}`) }
      return runRemote(context, args)
    } })
    const seen = await racing.read()
    assert.deepEqual([seen.ok, fetches, Object.values(seen.state?.participants ?? {}).map(({ tag }) => tag)], [true, 2, ['one']], JSON.stringify(seen))
    races = Infinity; fetches = 0
    assert.deepEqual([(await racing.read()).reason, fetches], ['coordination-unknown', 3])
  }
  // The record and land are published in one push. A tracking ref that is held after it does not undo that.
  let refused = 0
  const held = await openIntegration(context, { git: async (root, args, ...rest) => {
    if (args[0] === 'update-ref' && args[1].startsWith('refs/remotes/')) { refused++; throw new Error('cannot lock ref') }
    return runGit(root, args, ...rest)
  } })
  await store.ready({ tag: 'one' })
  const { gate } = (await store.claim({ tag: 'one' })).value, built = await store.candidate(gate.token)
  await store.checked(gate.token, [{ ok: true, command: 'full check' }])
  const landed = await held.complete({ token: gate.token, candidate: built.gate.candidate })
  assert.deepEqual([landed.ok, refused > 0], [true, true], JSON.stringify(landed))
})

test('same tag, hostname and branch in separate clones cannot overwrite participant identity', async (t) => {
  const { contexts } = await setup(t)
  const stores = []
  for (const context of contexts) {
    await git(context.root, 'branch', 'same-work')
    stores.push(await openIntegration({ ...context, branch: 'same-work' }))
  }
  await stores[0].register({ tag: 'same', host: 'same-host' })
  await stores[1].register({ tag: 'same', host: 'same-host' })
  const participants = Object.values((await stores[0].read()).state.participants)
  assert.equal(participants.length, 2)
  assert.notEqual(participants[0].owner, participants[1].owner)
})

test('old working presence is deferred, never counted ready or landed; an unavailable remote is never proof of all-ready', async (t) => {
  const { contexts: [context], stores: [store] } = await setup(t)
  const old = await openIntegration(context, { now: () => '2000-01-01T00:00:00Z' })
  const registered = await old.register({ tag: 'old' })
  const idle = await store.claim({ tag: 'later', active: [] })
  assert.deepEqual([idle.reason, idle.deferred.map((entry) => [entry.tag, entry.reason])], ['no-ready-sessions', [['old', 'no-signal']]])
  await store.ready({ tag: 'later' })
  const claimed = await store.claim({ tag: 'later', active: [] })
  assert.deepEqual(claimed.value.gate.cohort.map((entry) => entry.tag), ['later'])
  assert.equal((await store.read()).state.participants[registered.participant].status, 'working')
  const unavailable = await openIntegration(context, { remote: async () => { throw new Error('network unavailable') } })
  const state = await unavailable.read()
  assert.equal(state.reason, 'coordination-unknown')
  assert.equal(state.scope, 'remote')
})

test('an authority branch with other files is refused without changing the remote', async (t) => {
  const { contexts: [context] } = await setup(t)
  const head = await git(context.root, 'rev-parse', 'HEAD')
  await git(context.root, 'push', '-q', 'origin', `HEAD:refs/heads/session-ledger-integration`)
  const store = await openIntegration(context)
  assert.equal((await store.ready({ tag: 'test' })).reason, 'coordination-unknown')
  assert.match(await git(context.root, 'ls-remote', '--heads', 'origin', 'session-ledger-integration'), new RegExp(`^${head}`))
})

test('the shared record refuses the name of the integration branch', async (t) => {
  const { contexts: [context] } = await setup(t)
  await assert.rejects(openIntegration({ ...context, branches: { ...context.branches, integration: 'session-ledger-integration' } }), /session-ledger-integration|충돌/)
})

test('candidate combines exact announced heads; a later branch tip is not substituted', async (t) => {
  const { stores: [first, second], contexts } = await setup(t)
  await first.ready({ tag: 'aaaa' }); await second.ready({ tag: 'bbbb' })
  const announced = await git(contexts[0].root, 'rev-parse', 'HEAD')
  await writeFile(path.join(contexts[0].root, 'later.js'), 'export const later = true\n')
  await git(contexts[0].root, 'add', 'later.js'); await git(contexts[0].root, 'commit', '-qm', 'later branch input')
  await git(contexts[0].root, 'push', '-q', 'origin', 'work-0')
  const claimed = await second.claim({ tag: 'bbbb' })
  assert.equal(claimed.ok, true)
  assert.ok(claimed.value.gate.cohort.some((entry) => entry.head === announced))
  const candidate = await second.candidate(claimed.value.gate.token)
  assert.equal(candidate.ok, true)
  assert.equal(await readFile(path.join(candidate.root, 'feature-0.js'), 'utf8'), 'export const value = 0\n')
  assert.equal(await readFile(path.join(candidate.root, 'feature-1.js'), 'utf8'), 'export const value = 1\n')
  await assert.rejects(readFile(path.join(candidate.root, 'later.js')), { code: 'ENOENT' })
  await second.checked(candidate.gate.token, [{ ok: true, command: 'deterministic gate' }])
  const completed = await second.complete({ token: candidate.gate.token, candidate: candidate.gate.candidate })
  assert.equal(completed.ok, true)
  assert.match(await git(contexts[0].root, 'ls-remote', '--heads', 'origin', 'delivery'), new RegExp(`^${candidate.gate.candidate}`))
  assert.equal((await first.read()).state.gate, null)
})

// Session work-0 archived T001; delivery (land) got `change` meanwhile.
async function archivedAgainst(t, change) {
  const { stores: [store], contexts: [{ root }] } = await setup(t)
  await archiveTask(root, 'T001')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'done T001')
  const head = await git(root, 'rev-parse', 'HEAD'), archived = await readFile(path.join(root, 'spec/tasks/done/T001.first.md'), 'utf8')
  await git(root, 'switch', '-q', 'delivery')
  await change(root)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'planning'); await git(root, 'push', '-q', 'origin', 'delivery')
  await git(root, 'switch', '-q', 'work-0')
  await store.ready({ tag: 'aaaa' })
  const claimed = await store.claim({ tag: 'aaaa' })
  assert.equal(claimed.ok, true, JSON.stringify(claimed))
  return { root, store, head, archived, built: await store.candidate(claimed.value.gate.token) }
}

test('a candidate from a land with the open task and a session that archived it holds the archived file alone', async (t) => {
  const { head, archived, built } = await archivedAgainst(t, async (root) => {
    const file = path.join(root, 'spec/tasks/T001.first.md'), state = path.join(root, 'spec/STATE.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('st:todo', 'st:blocked').replace('- [ ] works', '- [ ] works twice'))
    await writeFile(state, (await readFile(state, 'utf8')).replace('| T001 | first | ARCH | - | todo |', '| T001 | first | ARCH | - | blocked |'))
  })
  assert.equal(built.ok, true, JSON.stringify(built))
  assert.equal(await git(built.root, 'ls-files', 'spec/tasks/T001*', 'spec/tasks/done'), 'spec/tasks/done/T001.first.md')
  assert.equal(await readFile(path.join(built.root, 'spec/tasks/done/T001.first.md'), 'utf8'), archived)
  assert.doesNotMatch(await readFile(path.join(built.root, 'spec/STATE.md'), 'utf8'), /\| T001 \|/)
  assert.equal(await git(built.root, 'status', '--porcelain'), '')
  await git(built.root, 'merge-base', '--is-ancestor', head, 'HEAD')
})

test('a candidate refuses one number under two file names, names both paths and leaves its branch at land', async (t) => {
  const { root, built } = await archivedAgainst(t, async (root) => {
    await git(root, 'rm', '-q', 'spec/tasks/T001.first.md')
    await writeFile(path.join(root, 'spec/tasks/T001.other.md'), '# T001 other\n')
  })
  assert.deepEqual([built.ok, built.reason], [false, 'integration-conflict'])
  assert.match(built.error, /spec\/tasks\/T001\.other\.md/)
  assert.match(built.error, /spec\/tasks\/done\/T001\.first\.md/)
  assert.equal(await git(built.root, 'rev-parse', 'HEAD'), await git(root, 'rev-parse', 'delivery'))
  assert.equal(await git(built.root, 'status', '--porcelain'), '')
})

async function verifiedGate(t) {
  const fixture = await setup(t), [first, second] = fixture.stores
  await first.ready({ tag: 'aaaa' }); await second.ready({ tag: 'bbbb' })
  const claimed = await first.claim({ tag: 'aaaa' }), candidate = await first.candidate(claimed.value.gate.token)
  await first.checked(candidate.gate.token, [{ ok: true, command: 'once' }])
  const remoteTip = async () => (await git(fixture.contexts[0].root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0]
  return { ...fixture, first, gate: candidate.gate, remoteTip }
}

test('land that moved to a commit the verified candidate holds still fast-forwards to it', async (t) => {
  const { first, gate, contexts, remoteTip } = await verifiedGate(t)
  await git(contexts[1].root, 'push', '-q', 'origin', 'HEAD:delivery')
  const completed = await first.complete({ token: gate.token, candidate: gate.candidate })
  assert.equal(completed.ok, true, JSON.stringify(completed))
  assert.equal(await remoteTip(), gate.candidate)
})

test('land that moved to a commit the verified candidate lacks releases the gate with its receipts; the next claim starts from that land', async (t) => {
  const { first, gate, contexts, remoteTip } = await verifiedGate(t), a = contexts[0].root
  const outside = await git(a, 'commit-tree', 'delivery^{tree}', '-p', 'delivery', '-m', 'outside the gate')
  await git(a, 'push', '-q', 'origin', `${outside}:refs/heads/delivery`)
  const moved = await first.complete({ token: gate.token, candidate: gate.candidate })
  assert.deepEqual([moved.reason, moved.released, moved.actual, moved.automaticRecheck], ['land-moved', gate.token, outside, false])
  assert.match(moved.nextAction, /vibe integration finish claims a fresh candidate/)
  const after = (await first.read()).state
  assert.equal(after.gate, null)
  assert.deepEqual([after.history[0].token, after.history[0].phase, after.history[0].from, after.history[0].moved, after.history[0].checks.length], [gate.token, 'land-moved', 'verified', outside, 1])
  assert.equal(await remoteTip(), outside)
  const fresh = await first.claim({ tag: 'aaaa' })
  assert.equal(fresh.ok, true, JSON.stringify(fresh))
  assert.notEqual(fresh.value.gate.token, gate.token)
  assert.equal(fresh.value.gate.base, outside)
})

// Planning reaches land after the candidate was fixed (ARCH-26).
const withSpec = (context, extra = {}) => openIntegration(context, { checkSpec: (commit) => assertSpecClose(context.root, commit), ...extra })
// One commit on a land branch, made beside every checkout: files maps a path to its text. It goes to
// the remote land, or with local to this clone's land branch alone.
async function advanceLand(fixture, files, { local = false } = {}) {
  const root = fixture.contexts[0].root, tree = path.join(fixture.temporary, `land-${Math.random().toString(36).slice(2)}`)
  await git(root, 'fetch', '-q', 'origin', 'delivery')
  await git(root, 'worktree', 'add', '-q', '--detach', tree, local ? 'refs/heads/delivery' : 'FETCH_HEAD')
  for (const [file, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(tree, file)), { recursive: true }); await writeFile(path.join(tree, file), text) }
  await git(tree, 'add', '-A'); await git(tree, 'commit', '-qm', `land gains ${Object.keys(files).join(' ')}`)
  const commit = await git(tree, 'rev-parse', 'HEAD')
  if (local) await git(root, 'update-ref', 'refs/heads/delivery', commit)
  else await git(root, 'push', '-q', 'origin', `${commit}:refs/heads/delivery`)
  await git(root, 'worktree', 'remove', '--force', tree)
  return commit
}
const note = (name) => ({ [`spec/notes/${name}.md`]: `# ${name}\n` })
const outsideSpec = (root, from, to) => git(root, 'diff', '--name-only', from, to, '--', ':(top,exclude)spec/')

test('land that gained planning alone takes a merge of the verified candidate; the record names both commits', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
  const planning = await advanceLand(fixture, note('plan')), store = await withSpec(context)
  const completed = await store.complete({ token: gate.token, candidate: gate.candidate })
  assert.equal(completed.ok, true, JSON.stringify(completed))
  const { landed } = completed.value
  assert.notEqual(landed, gate.candidate)
  assert.equal(await remoteTip(), landed)
  for (const commit of [planning, gate.candidate]) await git(root, 'merge-base', '--is-ancestor', commit, landed)
  assert.equal(await outsideSpec(root, gate.candidate, landed), '')
  assert.equal(await git(root, 'show', `${landed}:spec/notes/plan.md`), '# plan')
  const { history: [entry], participants } = (await store.read()).state
  assert.deepEqual([entry.phase, entry.landed, entry.candidate], ['landed', landed, gate.candidate])
  assert.deepEqual(gate.cohort.map(({ id }) => [participants[id].status, participants[id].landed]), gate.cohort.map(() => ['landed', landed]))
})

test('code beside planning, also as a file moved into spec/, releases the gate and lands nothing', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
  const store = await withSpec(context)
  await advanceLand(fixture, note('plan'))
  const both = await advanceLand(fixture, { 'src/late.js': 'export const late = true\n' })
  const moved = await store.complete({ token: gate.token, candidate: gate.candidate })
  assert.deepEqual([moved.reason, moved.released, moved.actual, moved.error], ['land-moved', gate.token, both, undefined])
  assert.deepEqual([(await store.read()).state.history[0].reason, await remoteTip()], ['land-moved', both])
  // The next candidate holds that file; land then moves it under spec/: still a change outside spec/.
  const claimed = await store.claim({ tag: 'aaaa' }), next = (await store.candidate(claimed.value.gate.token)).gate
  await store.checked(next.token, [{ ok: true, command: 'once' }])
  const tree = path.join(fixture.temporary, 'rename')
  await git(root, 'worktree', 'add', '-q', '--detach', tree, both)
  await git(tree, 'mv', 'src/late.js', 'spec/late.js'); await git(tree, 'commit', '-qm', 'move'); await git(tree, 'push', '-q', 'origin', 'HEAD:delivery')
  assert.deepEqual([(await store.complete({ token: next.token, candidate: next.candidate })).released, await outsideSpec(root, both, await remoteTip())], [next.token, 'src/late.js'])
})

test('planning that conflicts with the candidate, or breaks the spec, lands nothing and the record names why', async (t) => {
  const fixture = await setup(t), { contexts: [context] } = fixture, { root } = context
  await writeFile(path.join(root, 'spec/ideation.md'), 'ours\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'session note')
  const store = await withSpec(context)
  const verified = async () => {
    await store.ready({ tag: 'aaaa' })
    const claimed = await store.claim({ tag: 'aaaa' })
    assert.equal(claimed.ok, true, JSON.stringify(claimed))
    const { gate } = await store.candidate(claimed.value.gate.token)
    await store.checked(gate.token, [{ ok: true, command: 'once' }])
    return gate
  }
  const refused = async (gate, tip, reason) => {
    const result = await store.complete({ token: gate.token, candidate: gate.candidate })
    assert.deepEqual([result.reason, result.released, result.actual], ['land-moved', gate.token, tip])
    assert.match(result.error, reason)
    const { state } = await store.read()
    assert.equal(state.gate, null)
    assert.match(state.history[0].reason, reason)
    assert.equal((await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0], tip)
  }
  const first = await verified()
  await refused(first, await advanceLand(fixture, { 'spec/ideation.md': 'theirs\n' }), /spec\/ideation\.md/)
  // The session takes land in, as the next action says, and a new candidate is claimed.
  await git(root, 'fetch', '-q', 'origin', 'delivery'); await git(root, 'merge', '-q', '-X', 'ours', '-m', 'take land in', 'FETCH_HEAD')
  const second = await verified()
  assert.notEqual(second.token, first.token)
  await refused(second, await advanceLand(fixture, { 'spec/STATE.md': '# broken\n' }), /spec lint[^]*STATE/)
})

test('planning that arrives between the merge and the push is merged again, three times at most, without force', async (t) => {
  for (const late of [3, 4]) {
    const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
    const arrivals = [], checks = []
    // The spec check runs between the merge and the push: planning reaches the remote land there.
    const store = await withSpec(context, { checkSpec: async (commit) => {
      checks.push(commit)
      if (arrivals.length < late) arrivals.push(await advanceLand(fixture, note(`late-${arrivals.length}`)))
    } })
    const first = await advanceLand(fixture, note('first'))
    const result = await store.complete({ token: gate.token, candidate: gate.candidate })
    assert.equal(checks.length, 4)
    if (late === 3) {
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(await remoteTip(), result.value.landed)
      for (const commit of [first, ...arrivals, gate.candidate]) await git(root, 'merge-base', '--is-ancestor', commit, result.value.landed)
    } else {
      assert.deepEqual([result.reason, result.released, await remoteTip()], ['land-moved', undefined, arrivals.at(-1)])
      assert.equal((await store.read()).state.gate.phase, 'verified')
      const again = await store.complete({ token: gate.token, candidate: gate.candidate })
      assert.equal(again.ok, true, JSON.stringify(again))
    }
  }
})

test('a merge held on this device with --no-push is found by its local tip and published as it landed', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
  const planning = await advanceLand(fixture, note('plan')), store = await withSpec(context)
  const held = await store.complete({ token: gate.token, candidate: gate.candidate }, { hold: true, localLand: async (entry) => { await git(root, 'update-ref', 'refs/heads/delivery', entry.landed) } })
  assert.equal(held.ok, true, JSON.stringify(held))
  assert.notEqual(held.value.landed, gate.candidate)
  assert.deepEqual([held.value.held, await remoteTip()], [true, planning])
  assert.equal((await store.publishHeld(held.value.landed)).value.published, held.value.landed)
  assert.equal(await remoteTip(), held.value.landed)
})

test('with push false the local land takes planning of either land, and leaves code only the remote land has', async (t) => {
  const run = async (change) => {
    const fixture = await setup(t, { push: false }), { contexts: [context] } = fixture, { root } = context
    const store = await withSpec(context)
    await store.ready({ tag: 'aaaa' })
    const { gate } = await store.candidate((await store.claim({ tag: 'aaaa' })).value.gate.token)
    await store.checked(gate.token, [{ ok: true, command: 'once' }])
    const commits = await change(fixture), published = (await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0]
    const result = await store.complete({ token: gate.token, candidate: gate.candidate }, { localLand: async (entry) => { await git(root, 'update-ref', 'refs/heads/delivery', entry.landed) } })
    assert.equal(result.ok, true, JSON.stringify(result))
    const { landed } = result.value
    assert.equal(await git(root, 'rev-parse', 'delivery'), landed)
    assert.equal((await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0], published)
    assert.equal(await outsideSpec(root, gate.candidate, landed), '')
    const holds = await Promise.all(commits.map((commit) => git(root, 'merge-base', '--is-ancestor', commit, landed).then(() => true, () => false)))
    return { holds, merged: landed !== gate.candidate }
  }
  assert.deepEqual(await run(async (fixture) => [await advanceLand(fixture, note('local'), { local: true }), await advanceLand(fixture, note('remote'))]), { holds: [true, true], merged: true })
  assert.deepEqual(await run(async (fixture) => [await advanceLand(fixture, note('remote'))]), { holds: [true], merged: true })
  assert.deepEqual(await run(async (fixture) => [await advanceLand(fixture, note('local'), { local: true }), await advanceLand(fixture, { 'late.js': '1\n' })]), { holds: [true, false], merged: true })
  assert.deepEqual(await run(async (fixture) => [await advanceLand(fixture, { 'late.js': '1\n' })]), { holds: [false], merged: false })
})

// plan-push from the land checkout: the remote land gains planning, and a merge brings it into this
// clone's land, whose own code the remote lacks.
async function planInLand(fixture, name) {
  const root = fixture.contexts[0].root, tree = path.join(fixture.temporary, `sync-${name}`)
  await advanceLand(fixture, note(`${name}-local`), { local: true })
  const published = await advanceLand(fixture, note(`${name}-remote`))
  await git(root, 'worktree', 'add', '-q', '--detach', tree, 'refs/heads/delivery')
  await git(tree, 'merge', '-q', '--no-ff', '-m', 'take planning in', published)
  const commit = await git(tree, 'rev-parse', 'HEAD')
  await git(root, 'update-ref', 'refs/heads/delivery', commit); await git(root, 'worktree', 'remove', '--force', tree)
  return commit
}

test('with push false a planning merge on a local land ahead of the remote takes the verified candidate as it is', async (t) => {
  // upstream: the remote land held planning before the claim too, so the candidate and the local land
  // have two best common ancestors, and only the local one holds the code landed here.
  for (const upstream of [false, true]) {
    const fixture = await setup(t, { push: false }), { contexts: [context] } = fixture, { root } = context
    await advanceLand(fixture, { 'src/landed.js': 'export const landed = true\n' }, { local: true })
    if (upstream) await advanceLand(fixture, note('before'))
    const store = await withSpec(context), localLand = async (entry) => { await git(root, 'update-ref', 'refs/heads/delivery', entry.landed) }
    await store.ready({ tag: 'aaaa' })
    const { gate } = await store.candidate((await store.claim({ tag: 'aaaa' })).value.gate.token)
    assert.equal(Boolean(gate.upstream), upstream)
    await store.checked(gate.token, [{ ok: true, command: 'once' }])
    const planning = await planInLand(fixture, 'during')
    if (upstream) assert.equal((await git(root, 'merge-base', '--all', gate.candidate, planning)).split('\n').length, 2)
    const result = await store.complete({ token: gate.token, candidate: gate.candidate }, { localLand })
    assert.equal(result.ok, true, JSON.stringify(result))
    const { landed } = result.value
    assert.equal(await git(root, 'rev-parse', 'delivery'), landed)
    for (const commit of [gate.candidate, planning]) await git(root, 'merge-base', '--is-ancestor', commit, landed)
    assert.equal(await outsideSpec(root, gate.candidate, landed), '')
  }
})

test('planning with a kept view lands; a file its view folder may not hold is a spec error on the merge', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
  const state = (await git(root, 'show', 'delivery:spec/STATE.md')).replace('## ssot', '## ideation\n| id | st |\n|---|---|\n| layout | open@261201 |\n\n## ssot')
  const text = '# IDEATION layout\n> st:open@261201 | stage:2 | Compare layouts\n\n## vision\nCompare layouts.\n\n## explored\n- [o] Compare\n\n## shape\n- flow: browse\n\n## views\n- [o] cards: Cards → layout/cards.html\n\n## domains\n- [?] VIEW: layouts\n\n## open\n- -\n'
  await advanceLand(fixture, { 'spec/STATE.md': `${state}\n`, 'spec/ideation/layout.md': text, 'spec/ideation/layout/cards.html': '<p>cards</p>\n' })
  const store = await withSpec(context), completed = await store.complete({ token: gate.token, candidate: gate.candidate })
  assert.equal(completed.ok, true, JSON.stringify(completed))
  assert.equal(await remoteTip(), completed.value.landed)
  const stray = await advanceLand(fixture, { 'spec/ideation/layout/data.json': '{}\n' })
  await assert.rejects(assertSpecClose(root, stray), (error) => /spec lint/.test(error.message) && error.details.some((line) => line.includes('ideation/layout/data.json')))
})

test('with commit.gpgsign the planning merge is signed; a failed signature lands nothing and keeps the verified gate', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
  const planning = await advanceLand(fixture, note('plan')), store = await withSpec(context), gpg = path.join(fixture.temporary, 'fake-gpg.sh')
  await writeFile(gpg, '#!/bin/sh\necho "gpg: signing failed: No secret key" >&2\nexit 2\n'); await chmod(gpg, 0o755)
  for (const [key, value] of [['commit.gpgsign', 'true'], ['gpg.program', gpg]]) await git(root, 'config', key, value)
  const refused = await store.complete({ token: gate.token, candidate: gate.candidate })
  assert.deepEqual([refused.ok, refused.reason, refused.candidate, await remoteTip()], [false, 'sign-failed', gate.candidate, planning])
  assert.match(refused.error, /sign|gpg/i)
  assert.match(refused.nextAction, /nothing landed[^]*vibe integration finish again/)
  assert.deepEqual([(await store.read()).state.gate.phase, (await store.read()).state.gate.token], ['verified', gate.token])
  await writeFile(gpg, '#!/bin/sh\ncat >/dev/null\nprintf \'\\n[GNUPG:] SIG_CREATED D 1 8 00 1700000000 0000\\n\' >&2\nprintf -- \'-----BEGIN PGP SIGNATURE-----\\n\\nZmFrZQ==\\n-----END PGP SIGNATURE-----\\n\'\n')
  const completed = await store.complete({ token: gate.token, candidate: gate.candidate })
  assert.equal(completed.ok, true, JSON.stringify(completed))
  assert.notEqual(completed.value.landed, gate.candidate)
  assert.equal(await remoteTip(), completed.value.landed)
  assert.match(await git(root, 'cat-file', 'commit', completed.value.landed), /^gpgsig /m)
})

// One verified session of this clone with planning on the remote land that the candidate lacks.
async function mergedLocally(t, options) {
  const fixture = await setup(t, options), { contexts: [context] } = fixture, { root } = context, store = await withSpec(context)
  await store.ready({ tag: 'aaaa' })
  const { token } = (await store.claim({ tag: 'aaaa' })).value.gate
  await store.candidate(token)
  const { gate } = (await store.checked(token, [{ ok: true, command: 'once' }])).value
  await advanceLand(fixture, note('plan'))
  const input = { token: gate.token, candidate: gate.candidate }, move = (entry) => git(root, 'update-ref', 'refs/heads/delivery', entry.landed)
  const recorded = async (landed) => {
    const { state } = await store.read(), entries = state.history.filter((entry) => entry.token === gate.token)
    assert.deepEqual([state.gate, entries.map((entry) => [entry.phase, entry.landed, entry.candidate])], [null, [['landed', landed, gate.candidate]]])
    assert.deepEqual(gate.cohort.map(({ id }) => [state.participants[id].status, state.participants[id].landed]), [['landed', landed]])
  }
  return { fixture, context, root, store, gate, input, move, recorded }
}

test('a finish that records a local landing before the one that made it names the merge, and both report it', async (t) => {
  const { context, root, store, gate, input, move, recorded } = await mergedLocally(t, { push: false }), other = await withSpec(context)
  let between = null
  const result = await store.complete(input, { localLand: async (entry) => { await move(entry); between = await other.settleContained(gate) } })
  const landed = await git(root, 'rev-parse', 'delivery')
  assert.notEqual(landed, gate.candidate)
  assert.deepEqual([between.ok, between.value.landed, result.ok, result.value.landed], [true, landed, true, landed], JSON.stringify(result))
  await recorded(landed)
})

test('a local landing whose record failed is recovered as its merge, and finishing from it claims nothing', async (t) => {
  const { context, root, store, gate, input, move, recorded } = await mergedLocally(t, { push: false })
  await assert.rejects(store.complete(input, { localLand: async (entry) => { await move(entry); throw new Error('stopped') } }), /stopped/)
  const landed = await git(root, 'rev-parse', 'delivery'), next = await withSpec(context)
  assert.equal((await next.read()).state.gate.phase, 'verified')
  const settled = await next.settleContained(gate)
  assert.deepEqual([settled.value.landed, settled.value.contained], [landed, landed])
  await recorded(landed)
  await git(root, 'merge', '-q', '--ff-only', landed)
  const again = await next.ready({ tag: 'aaaa' })
  assert.deepEqual([again.value.alreadyLanded, again.value.landed, (await next.read()).state.gate], [true, landed, null])
})

test('a held merge whose record failed is taken up again with the planning that came later, not made anew', async (t) => {
  const { fixture, root, store, input, move, recorded } = await mergedLocally(t)
  await assert.rejects(store.complete(input, { hold: true, localLand: async (entry) => { await move(entry); throw new Error('stopped') } }), /stopped/)
  const first = await git(root, 'rev-parse', 'delivery'), later = await advanceLand(fixture, note('later'))
  const held = await store.complete(input, { hold: true, localLand: async (entry) => { await git(root, 'merge-base', '--is-ancestor', 'delivery', entry.landed); await move(entry) } })
  assert.deepEqual([held.ok, held.value.held], [true, true], JSON.stringify(held))
  for (const commit of [first, later]) await git(root, 'merge-base', '--is-ancestor', commit, held.value.landed)
  await recorded(held.value.landed)
  assert.equal((await store.publishHeld(held.value.landed)).value.published, held.value.landed)
})

test('a held landing joins later remote planning, checks the merged spec and advances local land', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
  const checked = [], store = await withSpec(context, { checkSpec: async (commit) => { checked.push(commit); await assertSpecClose(root, commit) } })
  const held = await store.complete({ token: gate.token, candidate: gate.candidate }, { hold: true, localLand: async (entry) => { await git(root, 'update-ref', 'refs/heads/delivery', entry.landed) } })
  assert.equal(held.value.held, true)
  const planning = await advanceLand(fixture, note('after-hold'))
  const result = await store.publishHeld(held.value.landed)
  assert.equal(result.ok, true, JSON.stringify(result))
  const published = result.value.published
  assert.notEqual(published, held.value.landed)
  for (const commit of [held.value.landed, planning]) await git(root, 'merge-base', '--is-ancestor', commit, published)
  assert.deepEqual([await remoteTip(), await git(root, 'rev-parse', 'delivery'), await outsideSpec(root, gate.candidate, published), checked], [published, published, '', [published]])
  const entry = (await store.read()).state.history.find((item) => item.token === gate.token)
  assert.deepEqual([entry.candidate, entry.landed, entry.publishedCommit], [gate.candidate, held.value.landed, published])
})

test('a held landing refuses new remote code and names a failed spec check', async (t) => {
  for (const mode of ['code', 'spec-failure']) {
    const fixture = await verifiedGate(t), { gate, contexts: [context], remoteTip } = fixture, { root } = context
    const store = await withSpec(context, mode === 'spec-failure' ? { checkSpec: async () => { throw new SkillPackageError('spec lint failed', ['spec/STATE.md: invalid']) } } : {})
    const held = await store.complete({ token: gate.token, candidate: gate.candidate }, { hold: true, localLand: async (entry) => { await git(root, 'update-ref', 'refs/heads/delivery', entry.landed) } })
    const moved = await advanceLand(fixture, mode === 'code' ? { 'later.js': 'export default true\n' } : note('bad-spec'))
    const result = await store.publishHeld(held.value.landed)
    assert.equal(result.reason, 'held-land-diverged', JSON.stringify(result))
    if (mode === 'spec-failure') assert.match(result.error, /spec\/STATE\.md: invalid/)
    assert.deepEqual([await remoteTip(), await git(root, 'rev-parse', 'delivery')], [moved, held.value.landed])
    assert.equal((await store.read()).state.history.find((entry) => entry.token === gate.token).published, undefined)
  }
})

test('a published held merge can finish its local fast-forward after a dirty checkout is cleaned', async (t) => {
  const fixture = await verifiedGate(t), { gate, contexts: [context], temporary, remoteTip } = fixture, { root } = context
  let store = await withSpec(context)
  const held = await store.complete({ token: gate.token, candidate: gate.candidate }, { hold: true, localLand: async (entry) => { await git(root, 'update-ref', 'refs/heads/delivery', entry.landed) } })
  await advanceLand(fixture, note('after-hold'))
  const checkout = path.join(temporary, 'local-land')
  await git(root, 'worktree', 'add', '-q', checkout, 'delivery')
  context.workspace = await inspectWorkspace({ targetRoot: root })
  store = await withSpec(context)
  const file = path.join(checkout, 'spec/STATE.md'), original = await readFile(file, 'utf8')
  await writeFile(file, `${original}\nUncommitted work.\n`)
  const first = await store.publishHeld(held.value.landed)
  assert.equal(first.reason, 'held-local-land-not-advanced', JSON.stringify(first))
  assert.equal(await remoteTip(), first.published)
  assert.equal(await readFile(file, 'utf8'), `${original}\nUncommitted work.\n`)
  await writeFile(file, original)
  const retried = await store.publishHeld(held.value.landed)
  assert.deepEqual([retried.ok, retried.value.published, await git(root, 'rev-parse', 'delivery')], [true, first.published, first.published])
})

// An injected Git boundary makes the held-publication policy testable without a repository or network.
// forked: a merge on both sides left a second best common ancestor, listed first, without the code landed here.
function heldPublication({ paths = ['spec/notes/plan.md'], outside = [], failSpec = false, dirty = false, race = false, forked = false } = {}) {
  const base = '1'.repeat(40), behind = '5'.repeat(40), forks = forked ? [behind, base] : [base], candidate = '2'.repeat(40), planning = '3'.repeat(40), later = '4'.repeat(40)
  const parents = new Map([[base, []], [candidate, [base]], [planning, [base]], [later, [planning]]])
  const history = [{ token: 'held-token', phase: 'landed', held: true, land: 'landing', candidate, landed: candidate, cohort: [] }]
  let ledger = 'f'.repeat(40), land = planning, local = candidate, staged, number = 0, dirtyLocal = dirty, raceOnce = race
  const snapshots = new Map([[ledger, { schemaVersion: 1, participants: {}, gate: null, history }]])
  const refs = new Map(), checked = [], merged = []
  const ancestor = (old, next) => old === next || (parents.get(next) ?? []).some((parent) => ancestor(old, parent))
  const git = async (_root, args) => {
    if (args[0] === 'merge-base') return args[1] === '--is-ancestor' ? ancestor(args[2], args[3]) ? '' : null : args[1] === '--all' ? forks.join('\n') : forks[0]
    if (args[0] === 'rev-parse') {
      const name = args.at(-1).replace(/\^\{commit\}$/, '')
      return refs.get(name) ?? (parents.has(name) || snapshots.has(name) ? name : null)
    }
    if (args[0] === 'ls-tree') return 'INTEGRATION.json\0'
    if (args[0] === 'show') return JSON.stringify(snapshots.get(args[1].split(':')[0]))
    if (args[0] === 'worktree') return ''
    // What the remote land gained since the fork, then what the merge changes in the candidate.
    if (args[0] === 'diff-tree') return `${(args.at(-2) === behind ? [...paths, 'src/landed.js'] : args.at(-2) === base ? paths : ['spec/notes/plan.md', ...outside]).join('\0')}\0`
    if (args[0] === '-c') {
      const id = (++number + 10).toString(16).padStart(40, '0')
      snapshots.set(id, structuredClone(staged)); return id
    }
    if (args[0] === 'update-ref') { refs.set(args[1], args[2]); return '' }
    throw new Error(`Unexpected Git operation: ${args.join(' ')}`)
  }
  const gitInput = async (_root, args, value) => {
    if (args[0] === 'hash-object') { staged = JSON.parse(value); return Buffer.from('blob') }
    if (args[0] === 'mktree') return Buffer.from('tree')
    throw new Error(`Unexpected Git input operation: ${args.join(' ')}`)
  }
  const remote = async (args) => {
    if (args[0] === 'ls-remote') return `${args.at(-1).endsWith('/landing') ? land : ledger}\t${args.at(-1)}\n`
    if (args[0] === 'fetch') { refs.set('refs/remotes/origin/coord-integration', ledger); return '' }
    if (args[0] === 'push') {
      if (raceOnce) { raceOnce = false; land = later; throw new Error('stale info') }
      const updates = args.filter((arg) => arg.includes(':refs/heads/'))
      ledger = updates.find((arg) => arg.endsWith(':refs/heads/coord-integration')).split(':')[0]
      land = updates.find((arg) => arg.endsWith(':refs/heads/landing')).split(':')[0]
      return ''
    }
    throw new Error(`Unexpected remote operation: ${args.join(' ')}`)
  }
  const context = { root: '/unused', runtime: '/unused/runtime', remote: 'origin', workspace: { git: { worktrees: [] } }, branches: { coord: 'coord', coordPush: true, land: 'landing', plan: 'landing', push: true, via: 'merge' } }
  const injected = { git, gitInput, remote, now: () => '2026-01-01T00:00:00Z',
    mergeTree: async () => ({ tree: 'tree', conflicts: [], duplicates: [] }),
    commitTree: async (_root, _tree, input) => { const id = (100 + merged.length).toString(16).padStart(40, '0'); parents.set(id, input); merged.push(id); return id },
    checkSpec: async (commit) => { checked.push(commit); if (failSpec) throw new SkillPackageError('spec lint failed', ['spec/STATE.md: invalid']) },
    advanceBranch: async (_context, _branch, commit) => { if (dirtyLocal) return 'dirty'; local = commit; return 'ff' } }
  return { candidate, planning, later, checked, merged, open: () => openIntegration(context, injected), land: () => land, local: () => local, clean: () => { dirtyLocal = false } }
}

test('unit: held publication merges and spec-checks planning while retaining the verified candidate', async () => {
  const fixture = heldPublication(), store = await fixture.open()
  const result = await store.publishHeld(fixture.candidate)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual([result.value.published, fixture.land(), fixture.local(), fixture.checked], [fixture.merged[0], fixture.merged[0], fixture.merged[0], [fixture.merged[0]]])
  const entry = (await store.read()).state.history[0]
  assert.deepEqual([entry.candidate, entry.landed, entry.publishedCommit], [fixture.candidate, fixture.candidate, fixture.merged[0]])
})

test('unit: held publication takes planning that any best common ancestor shows as spec/ alone', async () => {
  const fixture = heldPublication({ forked: true }), store = await fixture.open()
  const result = await store.publishHeld(fixture.candidate)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual([result.value.published, fixture.land(), fixture.checked], [fixture.merged[0], fixture.merged[0], [fixture.merged[0]]])
})

test('unit: held publication refuses code or a failed merged spec without moving either land', async () => {
  for (const options of [{ paths: ['src/changed.js'] }, { paths: ['src/changed.js'], forked: true }, { outside: ['src/changed.js'] }, { failSpec: true }]) {
    const fixture = heldPublication(options), store = await fixture.open()
    const result = await store.publishHeld(fixture.candidate)
    assert.equal(result.reason, 'held-land-diverged', JSON.stringify(result))
    if (options.failSpec) assert.match(result.error, /spec\/STATE\.md: invalid/)
    assert.deepEqual([fixture.land(), fixture.local()], [fixture.planning, fixture.candidate])
    assert.equal((await store.read()).state.history[0].published, undefined)
  }
})

test('unit: held publication retries a concurrent planning advance and a dirty local land', async () => {
  const fixture = heldPublication({ race: true, dirty: true }), store = await fixture.open()
  const first = await store.publishHeld(fixture.candidate)
  assert.equal(first.reason, 'held-local-land-not-advanced', JSON.stringify(first))
  assert.equal(fixture.merged.length, 2)
  assert.deepEqual([fixture.land(), fixture.local(), fixture.checked], [fixture.merged[1], fixture.candidate, fixture.merged])
  fixture.clean()
  const retried = await store.publishHeld(fixture.candidate)
  assert.deepEqual([retried.ok, retried.value.published, fixture.local(), fixture.merged.length], [true, fixture.merged[1], fixture.merged[1], 2])
})

test('a verified candidate land already holds is recorded landed without another publication', async (t) => {
  const { first, gate, contexts, remoteTip } = await verifiedGate(t)
  await git(contexts[0].root, 'push', '-q', 'origin', `${gate.candidate}:refs/heads/delivery`)
  const completed = await first.complete({ token: gate.token, candidate: gate.candidate })
  assert.deepEqual([completed.ok, completed.value.landed, completed.value.contained], [true, gate.candidate, gate.candidate])
  const after = (await first.read()).state
  assert.deepEqual([after.gate, after.history[0].phase, after.history[0].contained], [null, 'landed', gate.candidate])
  assert.deepEqual(gate.cohort.map((entry) => after.participants[entry.id].status), ['landed', 'landed'])
  assert.equal(await remoteTip(), gate.candidate)
})

test('full deterministic coverage is retained while exact-candidate computer-use acceptance is handed to a capable host', async (t) => {
  const { a, temporary } = await machines(t)
  await git(a, 'branch', 'delivery'); await git(a, 'push', '-q', 'origin', 'delivery')
  await git(a, 'switch', '-qc', 'work-acceptance')
  await writeFile(path.join(a, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await writeFile(path.join(a, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node --version`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n')
  await git(a, 'add', 'spec'); await git(a, 'commit', '-qm', 'verification policy')
  const checks = [{ id: 'primary-flow', scenario: 'Open the view', steps: ['Open the candidate'], expected: 'The view renders', status: 'not-run', reason: 'Requires a computer-use host', replaces: ['old-browser-flow'] }]
  let runs = 0
  const check = async (options, command) => { runs++; return runVibeCheck(options, command) }
  const waiting = await finalizeIntegration({ targetRoot: a, tag: 'agent001', agentChecks: checks }, { check })
  assert.equal(waiting.reason, 'waiting-agent')
  assert.equal(runs, 1)
  const evidence = waiting.gate.agentChecks.map((entry) => ({ ...entry, candidate: waiting.gate.candidate, status: 'pass', observed: 'The candidate view rendered', evidence: ['screenshot.png'], reason: '' }))
  const file = path.join(temporary, 'acceptance.json')
  await writeFile(file, JSON.stringify({ token: waiting.gate.token, candidate: waiting.gate.candidate, checks: evidence }))
  const accepted = await vibeIntegration({ targetRoot: a, step: 'accept', file })
  assert.equal(accepted.ok, true)
  const completed = await finalizeIntegration({ targetRoot: a, tag: 'agent001' }, { check })
  assert.equal(completed.ok, true)
  assert.equal(runs, 1)
})

test('machine paths and a missing command target are told apart from portable commands and code defects', () => {
  assert.deepEqual(machinePaths('node /home/someone/.npm/_npx/0a1b/node_modules/@haeram/gusta/bin/gusta.mjs lint'), ['/home/someone/.npm/_npx/0a1b/node_modules/@haeram/gusta/bin/gusta.mjs'])
  assert.deepEqual(machinePaths('node --import tsx /tmp/check.mjs .'), ['/tmp/check.mjs'])
  assert.deepEqual(machinePaths('cd ~/work && $HOME/bin/tool --config=/var/folders/x/c.json'), ['~/work', '$HOME/bin/tool', '/var/folders/x/c.json'])
  for (const portable of ['npm test 2>/dev/null', 'node scripts/check.mjs', '/usr/bin/env node x.mjs', 'gusta lint', 'curl https://example.invalid/a/b', 'node --test --test-name-pattern=/integration/ test', 'grep -rn /api/v1/ src']) assert.deepEqual(machinePaths(portable), [], portable)
  // Any other absolute path counts where it exists on this machine (a checkout, /opt).
  assert.deepEqual(machinePaths('node /opt/tools/check.mjs', { exists: (value) => value === '/opt/tools/check.mjs' }), ['/opt/tools/check.mjs'])
  const root = '/work/candidate'
  assert.equal(targetMissing('node /tmp/check.mjs lint', "Error: Cannot find module '/tmp/check.mjs'\n  code: 'MODULE_NOT_FOUND'", root), '/tmp/check.mjs')
  assert.equal(targetMissing('node scripts/check.mjs', "Error: Cannot find module '/work/candidate/scripts/check.mjs'", root), '/work/candidate/scripts/check.mjs')
  assert.equal(targetMissing('node --import tsx scripts/a.mjs', "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'tsx' imported from /work/candidate/", root), 'tsx')
  assert.equal(targetMissing('python3 tools/a.py', "python3: can't open file '/work/candidate/tools/a.py': [Errno 2] No such file or directory", root), '/work/candidate/tools/a.py')
  // A module or file missing inside the code a command runs is the candidate's, not the environment's.
  assert.equal(targetMissing('node --test test/a.test.mjs', "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/candidate/src/gone.mjs' imported from /work/candidate/test/a.test.mjs", root), null)
  assert.equal(targetMissing('npm test', "Error: ENOENT: no such file or directory, open '/work/candidate/fixtures/a.json'", root), null)
})

test('only a failed or conflicted gate is released; one still preparing or checking never expires', async (t) => {
  const { stores: [store] } = await setup(t)
  await store.ready({ tag: 'aaaa' })
  const gate = (await store.claim({ tag: 'aaaa', deadline: '2000-01-01T00:00:00Z' })).value.gate
  assert.equal(gateExpired(gate), false)
  assert.equal((await store.abandon({ token: gate.token })).reason, 'integration-not-releasable')
  assert.equal((await store.claim({ tag: 'aaaa' })).reason, 'integration-owned')
  assert.equal(gateExpired({ ...gate, phase: 'failed' }), true)
  assert.equal(gateExpired({ ...gate, phase: 'failed', deadline: null }), false)
  assert.equal((await store.abandon({ token: 'f'.repeat(36) })).reason, 'integration-owner-changed')
})

const minute = (value) => `2026-12-01T10:${String(value).padStart(2, '0')}:30.000Z`
// Several sessions of one clone on one settable clock; each has its own branch and one own commit.
async function clocked(t, tags) {
  const { contexts: [context] } = await setup(t), clock = { at: minute(0) }, sessions = {}
  for (const tag of tags) {
    await git(context.root, 'switch', '-qc', `own-${tag}`, 'work-0')
    await writeFile(path.join(context.root, `${tag}.js`), `export const name = '${tag}'\n`)
    await git(context.root, 'add', '-A'); await git(context.root, 'commit', '-qm', tag)
    const head = await git(context.root, 'rev-parse', 'HEAD'), store = await openIntegration({ ...context, branch: `own-${tag}` }, { now: () => clock.at })
    const step = (name) => async (time, options = {}) => { clock.at = minute(time); return store[name]({ tag, head, ...options }) }
    sessions[tag] = { store, head, register: step('register'), ready: step('ready'), claim: step('claim'),
      record: async () => Object.values((await store.read()).state.participants).find((entry) => entry.tag === tag) }
  }
  return { context, clock, sessions }
}
const reasons = (list = []) => list.map((entry) => [entry.tag, entry.reason])

for (const claimer of ['aaaa', 'cccc']) test(`a session begun between two ready times is left out whoever claims (${claimer}); a later ready one joins`, async (t) => {
  const { sessions } = await clocked(t, ['aaaa', 'bbbb', 'cccc']), { aaaa, bbbb, cccc } = sessions
  await aaaa.register(1); await aaaa.ready(2)
  await bbbb.register(3); await cccc.register(4); await cccc.ready(5)
  await bbbb.register(6)
  const before = await bbbb.record()
  assert.deepEqual([before.since, before.at], [minute(3), minute(6)])
  const claimed = await sessions[claimer].claim(7)
  assert.equal(claimed.ok, true, JSON.stringify(claimed))
  assert.deepEqual(claimed.value.gate.cohort.map((entry) => entry.tag).sort(), ['aaaa', 'cccc'])
  assert.deepEqual(reasons(claimed.value.gate.deferred), [['bbbb', 'began-later']])
  assert.deepEqual(await bbbb.record(), before)
})

test('a session that began before the earliest ready time, or has no start time, is waited for', async (t) => {
  const { sessions: { aaaa, bbbb } } = await clocked(t, ['aaaa', 'bbbb'])
  await bbbb.register(1); await aaaa.ready(2)
  assert.equal((await aaaa.claim(3)).reason, 'sessions-working')
  const id = (await bbbb.record()).id
  await aaaa.store.transaction((state) => { state.participants[id].since = minute(3) })
  assert.equal((await aaaa.claim(4)).ok, true)
  await aaaa.store.transaction((state) => { state.gate = null; delete state.participants[id].since })
  assert.equal((await aaaa.claim(5)).reason, 'sessions-working')
  await bbbb.register(6)
  assert.equal((await bbbb.record()).since, undefined)
})

test('the ready time survives renewed signals, land merges and spec changes; own work and a new start set another', async (t) => {
  const { context, sessions: { aaaa } } = await clocked(t, ['aaaa']), { root } = context
  const commit = async (file, message) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), `${message}\n`)
    await git(root, 'add', '-A'); await git(root, 'commit', '-qm', message)
    return git(root, 'rev-parse', 'HEAD')
  }
  const readyAt = async (time, head) => { const result = await aaaa.ready(time, { head }); assert.equal(result.ok, true, JSON.stringify(result)); return (await aaaa.record()).readyAt }
  assert.equal(await readyAt(1, aaaa.head), minute(1))
  assert.equal(await readyAt(2, aaaa.head), minute(1))
  await git(root, 'switch', '-q', 'delivery'); await commit('landed.js', 'land work'); await git(root, 'push', '-q', 'origin', 'delivery')
  await git(root, 'switch', '-q', 'own-aaaa'); await git(root, 'merge', '-q', '--no-edit', 'delivery')
  assert.equal(await readyAt(3, await git(root, 'rev-parse', 'HEAD')), minute(1))
  assert.equal(await readyAt(4, await commit('spec/note.md', 'spec only')), minute(1))
  // The beat that announces the new commit comes before ready: the new time is still the ready one.
  const worked = await commit('own.js', 'own work')
  await aaaa.register(5, { head: worked })
  assert.deepEqual([(await aaaa.record()).status, (await aaaa.record()).readyAt], ['working', undefined])
  assert.equal(await readyAt(6, worked), minute(6))
  const id = (await aaaa.record()).id
  await aaaa.store.transaction((state) => { state.participants[id].head = 'a'.repeat(40) })
  assert.equal(await readyAt(7, worked), minute(7))
  assert.equal((await aaaa.record()).since, minute(1))
  for (const [index, status] of ['landed', 'withdrawn', 'paused'].entries()) {
    await aaaa.store.transaction((state) => { Object.assign(state.participants[id], { status, head: aaaa.head }) })
    assert.equal(await readyAt(10 + index, worked), minute(10 + index))
    assert.equal((await aaaa.record()).since, minute(10 + index))
  }
})

test('a session row without a participant record is judged by its start minute, one with a record by the record', async (t) => {
  const { sessions: { aaaa, bbbb } } = await clocked(t, ['aaaa', 'bbbb'])
  await aaaa.ready(2)
  const row = { tag: 'rowonly', host: 'elsewhere', branch: 'row-work', commit: '-', doing: 'T001', at: '2026-12-01T10:04Z' }
  for (const since of [undefined, '2026-12-01T10:01Z', '2026-12-01T10:02Z']) assert.equal((await aaaa.claim(4, { active: [{ ...row, since }] })).reason, 'unregistered-sessions', since)
  const left = await aaaa.claim(4, { active: [{ ...row, since: '2026-12-01T10:03Z' }] })
  assert.deepEqual(reasons(left.value.gate.deferred), [['rowonly', 'began-later']])
  await aaaa.store.transaction((state) => { state.gate = null })
  // Ready but still doing a task: a later one is left out, and its own old record decides over its row.
  await bbbb.ready(5)
  const record = await bbbb.record(), busy = { ...row, tag: 'bbbb', host: record.host, branch: record.branch, session: record.id, commit: bbbb.head, since: '2026-12-01T10:05Z' }
  const claimed = await aaaa.claim(6, { active: [busy] })
  assert.deepEqual([claimed.value.gate.cohort.map((entry) => entry.tag), reasons(claimed.value.gate.deferred)], [['aaaa'], [['bbbb', 'began-later']]])
  await aaaa.store.transaction((state) => { state.gate = null; delete state.participants[record.id].since })
  assert.equal((await aaaa.claim(7, { active: [busy] })).reason, 'unregistered-sessions')
})

test('when the pull request was merged before its newest commit arrived, only the older one is landed', async (t) => {
  const { contexts: [context] } = await setup(t), { root } = context
  const store = await openIntegration({ ...context, branches: { ...context.branches, via: 'pr' } })
  const { participant: id } = await store.register({ tag: 'aaaa' }), first = await git(root, 'rev-parse', 'HEAD'), base = await git(root, 'rev-parse', 'delivery')
  const verified = (token, candidate) => store.transaction((state) => { state.gate = { token, owner: 'aaaa', ownerId: id, via: 'pr', land: 'delivery', base, phase: 'verified', candidate, closing: { branch: 'delivery-next', tip: candidate }, cohort: [{ id, tag: 'aaaa', head: candidate }], checks: [], agentChecks: [], rounds: [] } })
  await verified('one', first)
  const hand = (token, candidate, moves) => store.handToPull({ token, candidate, branch: 'integration/one', pr: 'https://example.invalid/pull/1', moves })
  assert.equal((await hand('one', first, true)).reason, 'pull-request-changed')
  assert.equal((await hand('one', first, false)).ok, true)
  await writeFile(path.join(root, 'newer.js'), 'export {}\n'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'newer')
  const second = await git(root, 'rev-parse', 'HEAD')
  await store.register({ tag: 'aaaa' }); await verified('two', second)
  assert.equal((await hand('two', second, true)).ok, true)
  await git(root, 'push', '-q', 'origin', `${first}:refs/heads/delivery`)
  const { landed } = (await store.inspectPull(async () => assert.fail('land answers alone'))).value
  assert.deepEqual([landed.head.candidate, landed.commit, landed.direct], [first, first, true])
  await store.endPull({ branch: 'integration/one', landed })
  const { state } = await store.read()
  assert.deepEqual([state.pull, state.history[0].candidate, state.history[0].closing.tip, state.participants[id].status], [undefined, first, first, 'working'])
})
