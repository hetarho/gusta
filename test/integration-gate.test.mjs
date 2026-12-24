import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { archiveTask, machines, git } from './helpers/vibe-fixture.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { openIntegration, gateExpired } from '../src/integration-gate.mjs'
import { finalizeIntegration, vibeIntegration, machinePaths, targetMissing } from '../src/integration-run.mjs'
import { runVibeCheck } from '../src/vibe-check.mjs'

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
