import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { machines, fixture, git } from './helpers/vibe-fixture.mjs'
import { vibeSession } from '../src/vibe.mjs'
import { vibePlanPush } from '../src/vibe-plan.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { openClosing } from '../src/integration-closing.mjs'
import { openIntegrationBranch } from '../src/integration-branch.mjs'
import { runRemote } from '../src/session-publish.mjs'

async function remoteProject(t, { plan = 'delivery', remoteLand = true } = {}) {
  const context = await machines(t)
  await writeFile(path.join(context.a, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- plan: ${plan}\n- push: true\n- coord: session-ledger\n`)
  await git(context.a, 'add', 'spec/SETTINGS.md'); await git(context.a, 'commit', '-qm', 'planning configuration')
  const base = await git(context.a, 'rev-parse', 'HEAD')
  await git(context.a, 'branch', 'delivery')
  if (plan !== 'delivery') await git(context.a, 'branch', plan)
  await git(context.a, 'push', '-q', 'origin', 'main', ...(remoteLand ? ['delivery'] : []), ...(plan === 'delivery' ? [] : [plan]))
  await git(context.b, 'pull', '-q')
  await git(context.a, 'switch', '-qc', 'planning-work')
  await git(context.b, 'switch', '-qc', 'implementation-work')
  await writeFile(path.join(context.b, 'feature.js'), 'export const feature = true\n')
  await git(context.b, 'add', 'feature.js'); await git(context.b, 'commit', '-qm', 'implementation contribution')
  const session = await vibeSession({ targetRoot: context.b })
  // How the remote answered each write of the shared integration record from this session.
  const writes = []
  const injected = { remote: async (args) => {
    const write = args[0] === 'push' && args.some((arg) => arg.endsWith(':refs/heads/session-ledger-integration'))
    try {
      const output = await runRemote(session, args)
      if (write) writes.push('accepted')
      return output
    } catch (error) {
      if (write) writes.push('rejected')
      throw error
    }
  } }
  const authority = await openIntegration(session, injected)
  // The session's work is merged into the integration branch, so a closing has something to close.
  let merged = null
  if (remoteLand) {
    await openIntegrationBranch(session)
    await git(context.b, 'push', '-q', 'origin', 'HEAD:refs/heads/delivery-next')
    merged = await git(context.b, 'rev-parse', 'HEAD')
  }
  return { ...context, base, merged, writes, authority, closing: openClosing(session, authority, injected) }
}

// The last session of the integration branch ends and gets the gate of its closing.
async function close(closing) {
  const ended = await closing.endMerged({ tag: 'worker01' })
  assert.equal(ended.ok, true, JSON.stringify(ended))
  assert.ok(ended.value.gate, JSON.stringify(ended.value))
  return ended.value.gate
}

async function addPlanning(root, id = 'T003') {
  await writeFile(path.join(root, `spec/tasks/${id}.planned.md`), `# ${id} Planned\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:-\n\n## goal\nPlan a change.\n\n## acceptance\n- [ ] Works\n\n## impl notes\n- -\n\n## result\n`)
  const file = path.join(root, 'spec/STATE.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('\n## next', `\n| ${id} | planned | ARCH | - | todo |\n\n## next`))
  await git(root, 'add', 'spec'); await git(root, 'commit', '-qm', 'planning contribution')
  return git(root, 'rev-parse', 'HEAD')
}

async function waitForFile(file, done) {
  for (let attempt = 0; attempt < 3000; attempt++) {
    if (await readFile(file, 'utf8').catch(() => '') || done()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail('The planning publication did not reach its real Git pre-push boundary.')
}

async function blockPush(root, temporary, name, ref) {
  const hooks = path.join(temporary, `${name}-hooks`), entered = path.join(temporary, `${name}-entered`), release = path.join(temporary, `${name}-release`)
  await mkdir(hooks)
  await writeFile(path.join(hooks, 'pre-push'), `#!${process.execPath}\nconst fs=require('node:fs');let input='';process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',async()=>{if(!input.split('\\n').some(line=>line.split(/\\s+/)[2]===${JSON.stringify(ref)}))return;fs.writeFileSync(${JSON.stringify(entered)},'ready');for(let n=0;n<3000&&!fs.existsSync(${JSON.stringify(release)});n++)await new Promise(resolve=>setTimeout(resolve,10));if(!fs.existsSync(${JSON.stringify(release)}))process.exitCode=1;});\n`, { mode: 0o755 })
  await git(root, 'config', 'core.hooksPath', hooks)
  return { entered, release }
}

for (const phase of ['preparing', 'checking', 'waiting-agent', 'verified', 'failed']) test(`planning publishes during ${phase} without changing the gate`, async (t) => {
  const { a, b, remote, merged, authority, closing } = await remoteProject(t)
  await close(closing)
  const candidate = phase === 'preparing' ? null : await git(b, 'rev-parse', 'HEAD')
  const checks = phase === 'failed' ? [{ ok: false }] : [{ ok: true }]
  const agentChecks = phase === 'waiting-agent' ? [{ id: 'view', scenario: 'Inspect view', steps: ['Inspect'], expected: 'Visible', status: 'not-run', reason: 'Awaiting observer' }] : []
  await authority.transaction((state) => { Object.assign(state.gate, { phase, candidate, checks, agentChecks }); return {} })
  const before = (await authority.read()).state.gate
  assert.equal(before.phase, phase)
  assert.deepEqual(before.closing, { branch: 'delivery-next', tip: merged })
  const planning = await addPlanning(a)
  const result = await vibePlanPush({ targetRoot: a })
  assert.deepEqual([result.ok, result.published, result.pushed], [true, planning, planning], JSON.stringify(result))
  assert.equal(await git(remote, 'rev-parse', 'delivery'), planning)
  const after = (await authority.read()).state.gate
  assert.deepEqual([after.token, after.phase, after.candidate, after.closing], [before.token, before.phase, before.candidate, before.closing])
})

test('planning publication racing a closing preserves both outcomes', async (t) => {
  const { a, temporary, remote, base, authority, closing } = await remoteProject(t)
  const planning = await addPlanning(a)
  const { entered, release } = await blockPush(a, temporary, 'planning', 'refs/heads/delivery')
  let settled = false
  const publishing = vibePlanPush({ targetRoot: a }).then((result) => ({ result }), (error) => ({ error })).finally(() => { settled = true })
  try {
    await waitForFile(entered, () => settled)
    assert.equal(await readFile(entered, 'utf8').catch(() => ''), 'ready')
    await close(closing)
  } finally { await writeFile(release, 'continue') }
  const outcome = await publishing
  if (outcome.error) throw outcome.error
  assert.deepEqual([outcome.result.ok, outcome.result.published], [true, planning], JSON.stringify(outcome.result))
  assert.equal(await git(remote, 'rev-parse', 'delivery'), planning)
  assert.equal(await git(a, 'rev-parse', 'HEAD'), planning)
  assert.equal((await authority.read()).state.gate.base, base)
})

test('a closing racing a winning planning publication loses its write and succeeds on retry from the moved base', async (t) => {
  const { a, b, temporary, remote, merged, writes, authority, closing } = await remoteProject(t)
  await authority.register({ tag: 'worker01' })
  writes.length = 0
  const planning = await addPlanning(a)
  const { entered, release } = await blockPush(b, temporary, 'claim', 'refs/heads/session-ledger-integration')
  let settled = false
  const claiming = closing.closeNow({ tag: 'worker01' }).then((result) => ({ result }), (error) => ({ error })).finally(() => { settled = true })
  try {
    await waitForFile(entered, () => settled)
    assert.equal(await readFile(entered, 'utf8').catch(() => ''), 'ready')
    const result = await vibePlanPush({ targetRoot: a })
    assert.deepEqual([result.ok, result.published], [true, planning], JSON.stringify(result))
  } finally { await writeFile(release, 'continue') }
  const outcome = await claiming
  if (outcome.error) throw outcome.error
  assert.equal(outcome.result.ok, true, JSON.stringify(outcome.result))
  assert.deepEqual(writes, ['rejected', 'accepted'])
  const { gate } = outcome.result.value
  assert.deepEqual([gate.base, gate.closing.tip, gate.cohort.map((entry) => entry.tag), await git(remote, 'rev-parse', 'delivery')], [planning, merged, ['worker01'], planning])
})

test('a successful planning publication becomes the next gate base and keeps its spec-only receipt', async (t) => {
  const { a, remote, closing } = await remoteProject(t)
  const planning = await addPlanning(a)
  const result = await vibePlanPush({ targetRoot: a })
  assert.deepEqual([result.ok, result.remote, result.published, result.pushed], [true, true, planning, planning])
  assert.equal(await git(remote, 'rev-parse', 'delivery'), planning)
  assert.equal((await close(closing)).base, planning)
  assert.deepEqual(await vibePlanPush({ targetRoot: a }), { schemaVersion: 1, ok: true, pushed: null, reason: 'up-to-date', plan: 'delivery' })
})

test('a distinct plan branch keeps its canonical flow while land is frozen', async (t) => {
  const { a, remote, base, closing } = await remoteProject(t, { plan: 'planning' })
  await close(closing)
  const planning = await addPlanning(a)
  const result = await vibePlanPush({ targetRoot: a })
  assert.equal(result.ok, true)
  assert.equal(await git(remote, 'rev-parse', 'planning'), planning)
  assert.equal(await git(remote, 'rev-parse', 'delivery'), base)
})

test('an absent remote canonical branch stays local without creating a remote code branch', async (t) => {
  const { a, remote } = await remoteProject(t, { remoteLand: false })
  const planning = await addPlanning(a)
  const result = await vibePlanPush({ targetRoot: a })
  assert.deepEqual([result.ok, result.remote, result.pushed, result.local], [true, false, null, 'ff'])
  assert.equal(await git(a, 'rev-parse', 'delivery'), planning)
  await assert.rejects(git(remote, 'rev-parse', '--verify', 'refs/heads/delivery'))
})

test('a dirty local land preserves user files, releases its reservation and can be retried', async (t) => {
  const { root, temporary } = await fixture(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- plan: delivery\n- push: false\n- coord: session-ledger\n')
  await git(root, 'add', 'spec/SETTINGS.md'); await git(root, 'commit', '-qm', 'local planning configuration')
  await git(root, 'branch', '-m', 'delivery')
  const worktree = path.join(temporary, 'planning-work')
  await git(root, 'worktree', 'add', '-q', '-b', 'planning-work', worktree)
  const planned = await addPlanning(worktree, 'T004'), base = await git(root, 'rev-parse', 'HEAD')
  const file = path.join(root, 'spec/STATE.md'), original = await readFile(file, 'utf8'), dirty = `${original}\nUser work must survive.\n`
  await writeFile(file, dirty)
  await assert.rejects(vibePlanPush({ targetRoot: worktree }), /로컬 기획 브랜치 delivery/)
  assert.equal(await readFile(file, 'utf8'), dirty)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), base)
  const store = await openIntegration(await vibeSession({ targetRoot: worktree }))
  assert.equal((await store.read()).state.planning, undefined)
  await writeFile(file, original)
  const result = await vibePlanPush({ targetRoot: worktree })
  assert.deepEqual([result.ok, result.local, result.published], [true, 'ff', planned])
  assert.equal(await git(root, 'rev-parse', 'HEAD'), planned)
})

test('planning publishes during failure and moves an expired gate to history', async (t) => {
  const { a, remote, authority, closing } = await remoteProject(t)
  const gate = await close(closing)
  await authority.transaction((state) => { Object.assign(state.gate, { phase: 'failed', deadline: new Date(Date.now() + 3600000).toISOString() }); return {} })
  const first = await addPlanning(a)
  assert.deepEqual([(await vibePlanPush({ targetRoot: a })).ok, await git(remote, 'rev-parse', 'delivery')], [true, first])
  await authority.transaction((state) => { state.gate.deadline = new Date(Date.now() - 60000).toISOString(); return {} })
  const planning = await addPlanning(a, 'T004')
  const result = await vibePlanPush({ targetRoot: a })
  assert.deepEqual([result.ok, result.published], [true, planning], JSON.stringify(result))
  assert.equal(await git(remote, 'rev-parse', 'delivery'), planning)
  const state = (await authority.read()).state
  assert.equal(state.gate, null)
  assert.deepEqual([state.history[0].token, state.history[0].phase, state.history[0].from], [gate.token, 'expired', 'failed'])
})

test('the publication boundary refuses a range containing a reverted code change', async (t) => {
  const { b, remote, base, authority } = await remoteProject(t)
  await git(b, 'switch', '-qc', 'mixed-planning', base)
  await writeFile(path.join(b, 'temporary-code.js'), 'code\n')
  await git(b, 'add', 'temporary-code.js'); await git(b, 'commit', '-qm', 'code change')
  await git(b, 'rm', '-q', 'temporary-code.js'); await git(b, 'commit', '-qm', 'revert code')
  const planning = await addPlanning(b)
  const result = await authority.publishPlanning({ land: 'delivery', base, candidate: planning })
  assert.equal(result.reason, 'planning-outside-spec')
  assert.deepEqual(result.paths, ['temporary-code.js'])
  assert.equal(await git(remote, 'rev-parse', 'delivery'), base)
})

// Pure in-memory Git boundary: these tests exercise publication without a repository or a network.
function localPublication(phase, paths = ['spec/tasks/plan.md']) {
  const base = 'a'.repeat(40), candidate = 'b'.repeat(40), verified = 'c'.repeat(40)
  const agentChecks = phase === 'waiting-agent' ? [{ id: 'view', scenario: 'Inspect view', steps: ['Inspect'], expected: 'Visible', status: 'not-run', reason: 'Awaiting observer' }] : []
  const gate = { token: 'gate-token', land: 'landing', phase, candidate: phase === 'preparing' ? null : verified, cohort: [], checks: [{ ok: phase !== 'failed' }], agentChecks, deadline: '2099-01-01T00:00:00Z' }
  const initial = { schemaVersion: 1, participants: {}, gate, history: [] }, commits = new Map([['d'.repeat(40), initial]])
  const refs = new Map([['refs/heads/coord-integration', 'd'.repeat(40)], ['refs/heads/landing', base]])
  let staged, nextCommit = 0
  const git = async (_root, args) => {
    if (args[0] === 'merge-base') return ''
    if (args[0] === 'log') return `${paths.join('\0')}\0`
    if (args[0] === 'worktree') return ''
    if (args[0] === 'rev-parse') return refs.get(args.at(-1).replace(/\^\{commit\}$/, '')) ?? null
    if (args[0] === 'ls-tree') return 'INTEGRATION.json\0'
    if (args[0] === 'show') return JSON.stringify(commits.get(args[1].split(':')[0]))
    if (args[0] === '-c') {
      const id = (++nextCommit).toString(16).padStart(40, '0')
      commits.set(id, structuredClone(staged)); return id
    }
    if (args[0] === 'update-ref') { refs.set(args[1], args[2]); return '' }
    throw new Error(`Unexpected Git operation: ${args.join(' ')}`)
  }
  const gitInput = async (_root, args, value) => {
    if (args[0] === 'hash-object') { staged = JSON.parse(value); return Buffer.from('blob') }
    if (args[0] === 'mktree') return Buffer.from('tree')
    throw new Error(`Unexpected Git input operation: ${args.join(' ')}`)
  }
  const context = { root: '/unused', runtime: '/unused/runtime', branches: { coord: 'coord', land: 'landing', plan: 'landing', push: false, via: 'merge' } }
  return { base, candidate, gate, refs, open: () => openIntegration(context, { git, gitInput, now: () => '2026-01-01T00:00:00Z' }) }
}

test('unit: local planning reserves publication and preserves every active gate phase', async () => {
  for (const phase of ['preparing', 'checking', 'waiting-agent', 'verified', 'failed']) {
    const fixture = localPublication(phase), store = await fixture.open()
    const result = await store.publishPlanning({ land: 'landing', base: fixture.base, candidate: fixture.candidate }, { localOnly: true, localPublish: async () => {
      const state = (await store.read()).state
      assert.equal(state.planning.phase, 'publishing')
      assert.deepEqual([state.gate.token, state.gate.phase, state.gate.candidate], [fixture.gate.token, phase, fixture.gate.candidate])
      fixture.refs.set('refs/heads/landing', fixture.candidate)
      return { ok: true }
    } })
    assert.equal(result.ok, true, JSON.stringify(result))
    const state = (await store.read()).state
    assert.equal(state.planning, undefined)
    assert.deepEqual([state.gate.token, state.gate.phase, state.gate.candidate], [fixture.gate.token, phase, fixture.gate.candidate])
    assert.equal(state.lastPlanning.candidate, fixture.candidate)
  }
})

test('unit: publication rejects non-spec paths before reserving or writing land', async () => {
  const fixture = localPublication('checking', ['spec/plan.md', 'src/reverted.js', 'src/reverted.js']), store = await fixture.open()
  let invoked = false
  const result = await store.publishPlanning({ land: 'landing', base: fixture.base, candidate: fixture.candidate }, { localOnly: true, localPublish: async () => { invoked = true } })
  assert.deepEqual([result.reason, result.paths, invoked, fixture.refs.get('refs/heads/landing')], ['planning-outside-spec', ['src/reverted.js'], false, fixture.base])
  assert.equal((await store.read()).state.gate.phase, 'checking')
})
