import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, machines, execute } from './helpers/vibe-fixture.mjs'
import { finalizeIntegration, vibeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession, vibeBeat, vibePush, vibeStatus } from '../src/vibe.mjs'
import { vibePlanPush } from '../src/vibe-plan.mjs'
import { runVibeCheck } from '../src/vibe-check.mjs'
import { validateAgentAcceptance } from '../src/agent-acceptance.mjs'
import { assertImplementationWorkspace, prepareSessionWorkspace } from '../src/session-workspace.mjs'
import { recordTaskDone, coordView } from '../src/vibe-coord.mjs'
import { archiveTask } from './helpers/vibe-fixture.mjs'
import { writeInteractive } from '../src/interactive-state.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { fileURLToPath } from 'node:url'
import { startWork, finishWork, inspectWork } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { withHeavyLock } from '../src/check-cache.mjs'

const shell = (value) => `'${value.replaceAll("'", "'\\''")}'`
const node = (code) => `node -e ${shell(code)}`
async function project(t, { plan, version = false, count = 0 } = {}) {
  const value = await fixture(t, count), { root } = value
  if (version) {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'verification-fixture', version: '1.0.0' }))
    await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'version baseline')
  }
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- push: false\n- coord: session-ledger\n${version ? '- version: auto\n' : ''}`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n' + (plan ? '  - plan: `checks.json`\n' : '  - task: `node --version`.\n  - batch: `node --version`.\n  - CI: workflow.\n') + '\n## chg\n- r1 261101 initial\n')
  if (plan) await writeFile(path.join(root, 'checks.json'), JSON.stringify(plan))
  if (version) await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'verification-fixture', version: '1.0.0' }))
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  return value
}
const agent = (extra = {}) => ({ id: 'view-flow', scenario: 'Open the view', steps: ['Open candidate view'], expected: 'The view renders', status: 'not-run', reason: 'No computer-use tool in this worker', ...extra })

test('failed named check repairs reuse valid successes and keep the same token/base/deadline', async (t) => {
  const initial = await fixture(t, 0), counter = path.join(initial.temporary, 'counter')
  // Use the project helper's clean Git checkout while keeping the counter outside its tree.
  const plan = { schemaVersion: 1, checks: [
    { id: 'alpha', tier: 'batch', inputs: ['alpha.txt'], command: node(`require('node:fs').appendFileSync(${JSON.stringify(counter)},'A')`) },
    { id: 'beta', tier: 'batch', inputs: ['beta.txt'], command: node(`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(counter)},'B');if(fs.readFileSync('beta.txt','utf8')!=='good')process.exit(1)`) },
  ] }
  const { root } = await project(t, { plan })
  await writeFile(path.join(root, 'alpha.txt'), 'stable'); await writeFile(path.join(root, 'beta.txt'), 'bad')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'verification inputs')
  const first = await finalizeIntegration({ targetRoot: root, tag: 'repair01' })
  assert.equal(first.reason, 'integration-failed')
  assert.equal(await readFile(counter, 'utf8'), 'AB')
  const gate = first.gate
  await writeFile(path.join(gate.path, 'beta.txt'), 'good')
  await git(gate.path, 'add', 'beta.txt'); await git(gate.path, 'commit', '-qm', 'repair beta only')
  const repaired = await finalizeIntegration({ targetRoot: gate.path, token: gate.token, repair: true })
  assert.equal(repaired.ok, true, JSON.stringify(repaired))
  assert.equal(await readFile(counter, 'utf8'), 'ABB')
  assert.equal(repaired.gate.token, gate.token); assert.equal(repaired.gate.base, gate.base); assert.equal(repaired.gate.deadline, gate.deadline)
  assert.deepEqual(repaired.gate.checks[0].checks.map(({ id, status }) => [id, status]), [['alpha', 'cached'], ['beta', 'passed']])
})

test('required unit acceptance is not silently dropped or turned into integration-stage success', async (t) => {
  const { root } = await project(t)
  const result = await finalizeIntegration({ targetRoot: root, tag: 'unitac01', agentChecks: [agent({ stage: 'unit', required: true })] })
  assert.equal(result.reason, 'waiting-unit-agent')
  const state = await (await openIntegration(await vibeSession({ targetRoot: root }))).read()
  assert.equal(state.state.gate, null)
  assert.equal(Object.values(state.state.participants)[0].status, 'working')
  assert.equal(await git(root, 'show', 'delivery:spec/SETTINGS.md').catch(() => ''), '')
})

test('a post-land check never holds the gate: the landing hands it on as work after landing', async (t) => {
  const { root } = await project(t)
  const result = await finalizeIntegration({ targetRoot: root, tag: 'postland', agentChecks: [agent({ id: 'ci-browser', stage: 'post-land', reason: 'Browser coverage runs only in CI after the land push' })] })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.landed, result.gate.candidate)
  assert.deepEqual(result.postLand, [{ id: 'ci-browser', scenario: 'Open the view', owner: 'host' }])
  assert.match(result.postLandAction, /vibe ci wait/)
})

test('CI-only explicit plan has no synthesized local batch or browser execution', async (t) => {
  const { root } = await project(t, { plan: { schemaVersion: 1, checks: [{ id: 'compatibility', tier: 'ci', command: 'node --version' }] } })
  const result = await finalizeIntegration({ targetRoot: root, tag: 'cionly01' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(result.gate.checks, [])
})

test('candidate spec structure and open design still prevent actual default landing', async (t) => {
  const { root } = await project(t)
  await writeFile(path.join(root, 'spec/STATE.md'), '# invalid state\n')
  await git(root, 'add', 'spec/STATE.md'); await git(root, 'commit', '-qm', 'invalid state')
  const before = await git(root, 'rev-parse', 'delivery')
  const result = await finalizeIntegration({ targetRoot: root, tag: 'specfail' })
  assert.equal(result.reason, 'spec', JSON.stringify(result))
  assert.ok(result.errors.length); assert.match(result.nextAction, /Repair the listed spec errors/)
  assert.equal(await git(root, 'rev-parse', 'delivery'), before)
  // Nothing was merged either: the branch is where it was made, and no gate was claimed.
  assert.deepEqual([await git(root, 'rev-parse', 'delivery-next'), (await sessionStore(root).then((store) => store.read())).state.gate], [before, null])
  const other = await project(t)
  await writeInteractive(await inspectWorkspace({ targetRoot: other.root }), { design: { tag: 'design01' } })
  await assert.rejects(finalizeIntegration({ targetRoot: other.root, tag: 'design01' }), /디자인/)
})

test('old candidate observations cannot be relabeled as the current candidate even through the primitive API', async (t) => {
  const { root } = await project(t)
  const waiting = await finalizeIntegration({ targetRoot: root, tag: 'agent001', agentChecks: [agent()] })
  assert.equal(waiting.reason, 'waiting-agent')
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  const stale = waiting.gate.agentChecks.map((entry) => ({ ...entry, status: 'pass', candidate: 'b'.repeat(40), observed: 'Old view', evidence: ['old.png'], reason: '' }))
  assert.equal((await store.accept({ token: waiting.gate.token, candidate: waiting.gate.candidate, checks: stale })).reason, 'acceptance-candidate-mismatch')
  assert.equal((await store.read()).state.gate.phase, 'waiting-agent')
})

for (const legacy of [false, true]) test(`repair accepts a descendant after a required browser failure (${legacy ? 'saved waiting-agent record' : 'accept receipt'}) and requires evidence on its SHA`, async (t) => {
  const { root, temporary } = await project(t)
  const session = { targetRoot: root, tag: 'browser' }
  const finish = () => vibeIntegration({ ...session, step: 'finish' })
  const first = await vibeIntegration({ ...session, step: 'finish', agentChecks: [agent(), agent({ id: 'second-view' })] })
  assert.equal(first.reason, 'waiting-agent')
  const { gate } = first
  const submit = async (candidate, checks) => {
    const file = path.join(temporary, 'receipt.json')
    await writeFile(file, JSON.stringify({ token: gate.token, candidate, checks }))
    return vibeIntegration({ targetRoot: root, step: 'accept', file })
  }
  const failed = { ...gate.agentChecks[0], candidate: gate.candidate, status: 'fail', observed: 'View did not render', evidence: ['failure.png'], reason: '' }
  const pending = { ...gate.agentChecks[1], candidate: gate.candidate }
  if (legacy) {
    const store = await openIntegration(await vibeSession(session))
    await store.transaction((state) => { state.gate.agentChecks = [failed, pending] })
    const raw = JSON.parse(await git(root, 'show', `${store.ref}:INTEGRATION.json`))
    assert.equal(raw.gate.phase, 'waiting-agent')
  } else {
    const accepted = await submit(gate.candidate, [failed, pending])
    assert.equal(accepted.ok, true)
    assert.equal(accepted.value.gate.phase, 'failed')
    assert.match(accepted.nextAction, new RegExp(`vibe integration repair --token ${gate.token}`))
    const beforeRepair = await finish()
    assert.equal(beforeRepair.reason, 'integration-failed')
    assert.match(beforeRepair.nextAction, /vibe integration repair/)
  }

  await writeFile(path.join(gate.path, 'view.txt'), 'repaired\n')
  await git(gate.path, 'add', 'view.txt')
  await git(gate.path, 'commit', '-qm', 'repair the view')
  const next = await git(gate.path, 'rev-parse', 'HEAD')
  const repaired = await vibeIntegration({ targetRoot: gate.path, token: gate.token, step: 'repair' })
  assert.equal(repaired.reason, 'waiting-agent')
  assert.equal(repaired.gate.token, gate.token)
  assert.equal(repaired.gate.candidate, next)
  assert.equal(repaired.gate.deadline, gate.deadline)
  assert.deepEqual(repaired.gate.rounds[0].agentChecks, [failed, pending])
  await assert.rejects(submit(gate.candidate, [failed]), /현재 고정 통합 후보와 다릅니다/)

  const pass = (entry) => ({ ...entry, candidate: next, status: 'pass', observed: 'View rendered', evidence: ['repaired.png'], reason: '' })
  await submit(next, [pass(repaired.gate.agentChecks[0])])
  const partial = await finish()
  assert.equal(partial.reason, 'waiting-agent')
  assert.equal(partial.acceptance.notRun, 1)
  assert.equal(await git(root, 'rev-parse', 'delivery'), gate.base)
  await submit(next, [pass(repaired.gate.agentChecks[1])])
  const landed = await finish()
  assert.equal(landed.landed, next)
  assert.equal(await git(root, 'rev-parse', 'delivery'), next)
  assert.ok(landed.gate.agentChecks.every((entry) => entry.candidate === next && entry.status === 'pass'))
})

test('pending required checks and an optional failure never authorize repair', async (t) => {
  const { root } = await project(t)
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  const result = await finalizeIntegration({ targetRoot: root, tag: 'optional', agentChecks: [agent(), agent({ id: 'optional-view', required: false })] })
  const { token, candidate, path: checkout, agentChecks } = result.gate
  const repair = () => store.repair({ token, candidate, root: checkout })
  assert.equal((await repair()).reason, 'repair-requires-failed-receipt')
  const observation = { candidate, observed: 'Observed the view', evidence: ['view.png'], reason: '' }
  const accept = (check) => store.accept({ token, candidate, checks: [{ ...check, ...observation }] })
  assert.equal((await accept({ ...agentChecks[1], status: 'fail' })).value.gate.phase, 'waiting-agent')
  assert.equal((await repair()).reason, 'repair-requires-failed-receipt')
  assert.equal((await accept({ ...agentChecks[0], status: 'pass' })).value.gate.phase, 'verified')
  assert.equal((await repair()).reason, 'repair-requires-failed-receipt')
  assert.equal((await finalizeIntegration({ targetRoot: root, tag: 'optional' })).landed, candidate)
})

test('finish recognizes a required failure handed in for its exact SHA and waits on a stale failure after repair', async (t) => {
  const { root } = await project(t)
  const candidate = await git(root, 'rev-parse', 'HEAD')
  const failed = agent({ status: 'fail', candidate, observed: 'Blank view', evidence: ['blank.png'] })
  const first = await finalizeIntegration({ targetRoot: root, tag: 'handoff', agentChecks: [failed, agent({ id: 'pending' })] })
  assert.equal(first.reason, 'integration-failed')
  assert.match(first.nextAction, /vibe integration repair/)
  const { gate } = first
  await git(gate.path, 'commit', '--allow-empty', '-qm', 'new candidate')
  const next = await vibeIntegration({ targetRoot: gate.path, token: gate.token, step: 'repair' })
  assert.equal(next.reason, 'waiting-agent')
  assert.equal(next.acceptance.stale, 1)
  assert.equal(next.acceptance.failed, 0)
})

test('active idle display fields cannot impersonate the durable ready participant identity', async (t) => {
  const { root } = await project(t), context = await vibeSession({ targetRoot: root }), store = await openIntegration(context)
  const ready = await store.ready({ tag: 'owner001', host: 'same-host' }), participant = ready.state.participants[ready.value.id]
  const unknown = { tag: participant.tag, branch: participant.branch, host: participant.host, commit: participant.head, doing: '-', at: new Date().toISOString().slice(0, 16) + 'Z' }
  const refused = await store.claim({ tag: 'owner001', active: [unknown] })
  assert.equal(refused.reason, 'unregistered-sessions')
  assert.deepEqual(refused.participants, [{ tag: participant.tag, branch: participant.branch, cause: 'no matching participant' }])
  assert.match(refused.nextAction, /vibe integration ready --tag <tag>/)
  assert.equal((await store.claim({ tag: 'owner001', active: [{ ...unknown, session: participant.id, doing: 'T001' }] })).participants[0].cause, 'doing T001')
  const claimed = await store.claim({ tag: 'owner001', active: [{ ...unknown, session: participant.id }] })
  assert.equal(claimed.ok, true)
})

test('upgraded presence carries the exact participant ID through beat and ready mapping', async (t) => {
  const { root } = await project(t)
  const beat = await vibeBeat({ targetRoot: root, tag: 'owner001', mode: 'pair' })
  assert.match(beat.row.session, /^[a-f0-9]{24}$/)
  const result = await finalizeIntegration({ targetRoot: root, tag: 'owner001' })
  assert.equal(result.ok, true, JSON.stringify(result))
})

test('fixed land permits an ordinary child; ambiguous commit-only default requires an owned linked session', async (t) => {
  const { root } = await project(t)
  await assertImplementationWorkspace({ targetRoot: root })
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: current\n- plan: planning\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'commit-only planning')
  await assert.rejects(assertImplementationWorkspace({ targetRoot: root }), /하위 작업 브랜치/)
  const child = await prepareSessionWorkspace({ targetRoot: root, tag: 'owned001' })
  await assertImplementationWorkspace({ targetRoot: child.root, requireLinked: true })
})

test('version auto is prepared on the fixed candidate before its one actual command and returned to the caller', async (t) => {
  const { root } = await project(t, { version: true })
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('batch: `node --version`', 'batch: `' + node("if(require('./package.json').version!=='1.0.1')process.exit(1)") + '`'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'check bumped candidate')
  const result = await finalizeIntegration({ targetRoot: root, tag: 'version1' })
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.version.to, '1.0.1')
  assert.equal(JSON.parse(await git(root, 'show', 'delivery:package.json')).version, '1.0.1')
  assert.equal((await finalizeIntegration({ targetRoot: root, tag: 'version1' })).alreadyLanded, true)
})

test('two real session-open CLI calls announce work before any beat, and empty close unblocks the one fixed gate', async (t) => {
  const { a, b, temporary } = await machines(t), counter = path.join(temporary, 'opened-counter')
  await writeFile(path.join(a, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await writeFile(path.join(a, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `' + node(`require('node:fs').appendFileSync(${JSON.stringify(counter)},'X')`) + '`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n')
  await git(a, 'add', '.'); await git(a, 'commit', '-qm', 'shared policy')
  await git(a, 'branch', 'delivery'); await git(a, 'push', '-q', 'origin', 'HEAD:main', 'delivery')
  await git(b, 'fetch', '-q', 'origin'); await git(b, 'merge', '--ff-only', '-q', 'origin/main')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const call = async (root, ...args) => JSON.parse((await execute(process.execPath, [cli, 'vibe', ...args, '--target', root], { encoding: 'utf8' })).stdout)
  const first = await call(a, 'session', 'open', '--kind', 'self-improve', '--tag', 'opened01')
  const second = await call(b, 'session', 'open', '--kind', 'self-improve', '--tag', 'opened02')
  const state = await (await openIntegration(await vibeSession({ targetRoot: first.root }))).read()
  assert.equal(Object.values(state.state.participants).filter((entry) => entry.status === 'working').length, 2)
  const blocked = await finalizeIntegration({ targetRoot: first.root, tag: 'opened01' })
  assert.equal(blocked.reason, 'sessions-working')
  await assert.rejects(readFile(counter), { code: 'ENOENT' })
  const closed = await call(second.root, 'integration', 'close', '--tag', 'opened02')
  assert.equal(closed.value.status, 'withdrawn')
  const completed = await finalizeIntegration({ targetRoot: first.root, tag: 'opened01' })
  assert.equal(completed.ok, true, JSON.stringify(completed))
  assert.equal(await readFile(counter, 'utf8'), 'X')
})

test('nested worker acceptance and required group commands are handed to the owning session without an extra full gate', async (t) => {
  const { root, temporary } = await project(t, { count: 1 }), counter = path.join(temporary, 'nested-counter')
  const parent = await openSessionWorkspace({ targetRoot: root, kind: 'self-improve', tag: 'parent01' })
  const command = node(`require('node:fs').appendFileSync(${JSON.stringify(counter)},'G')`)
  const group = await startWork({ targetRoot: parent.root, name: 'nested', groupVerify: [command] })
  const adapterFile = path.join(temporary, 'worker.mjs'), config = path.join(temporary, 'worker.json')
  await writeFile(adapterFile, `import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';
let input='';for await(const chunk of process.stdin)input+=chunk;const job=JSON.parse(input);
if(job.role==='worker'){
const name=fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
const file=path.join('spec/tasks',name);fs.writeFileSync(file,fs.readFileSync(file,'utf8').replaceAll('- [ ]','- [v]')+'- outcome: implemented\\n- at: -\\n- verified: affected checks\\n- limits: -\\n');
fs.mkdirSync('src',{recursive:true});fs.writeFileSync('src/result.txt','done');execFileSync('git',['add','.']);execFileSync('git',['commit','-qm','worker complete']);
console.log(JSON.stringify({outcome:'completed',summary:'done',agentChecks:[${JSON.stringify(agent())}]}));
}else console.log(JSON.stringify({verdict:'approved',summary:'reviewed',findings:[]}));`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [adapterFile] }))
  const run = await runWork({ targetRoot: parent.root, work: group.id, adapter: config, verify: ['node --version'], groupVerify: [command] })
  assert.equal(run.outcome, 'completed', JSON.stringify(run))
  await assert.rejects(readFile(counter), { code: 'ENOENT' })
  const current = (await inspectWork({ targetRoot: parent.root })).groups.find((entry) => entry.id === group.id)
  assert.equal(current.agentChecks.length, 1)
  assert.equal(current.ready.verified, false)
  const store = await openIntegration(await vibeSession({ targetRoot: parent.root })), before = await store.read()
  assert.equal(Object.values(before.state.participants).length, 1)
  assert.equal(Object.values(before.state.participants)[0].status, 'working')
  assert.ok(Object.values(before.state.participants)[0].verificationCommands.includes(command))
  const final = await finalizeIntegration({ targetRoot: parent.root, tag: 'parent01' })
  assert.equal(final.reason, 'waiting-agent', JSON.stringify(final))
  assert.equal(final.gate.agentChecks.length, 1)
  assert.equal(await readFile(counter, 'utf8'), 'G')
})

for (const publication of [
  { push: true, via: 'merge', solo: true, name: 'an improvement session, which stays outside the integration branch, never lands directly' },
  { push: false, via: 'pr', name: 'configured PR strategy permits working branch publication with direct push disabled' },
]) test(`${publication.name}; post-merge reconciliation does not recheck`, async (t) => {
  const { root, temporary } = await project(t), remote = path.join(temporary, 'origin.git')
  await execute('git', ['init', '--bare', '-q', remote])
  await git(root, 'remote', 'add', 'origin', remote); await git(root, 'push', '-q', 'origin', 'delivery')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- push: ${publication.push}\n- land-via: ${publication.via}\n- coord: session-ledger\n`)
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'published session policy')
  const original = (await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0]
  const proposal = await openSessionWorkspace({ targetRoot: root, kind: 'self-improve-remote', tag: 'remote01' })
  const ordinary = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'normal01' })
  await vibeIntegration({ targetRoot: proposal.root, step: 'ready', tag: 'remote01' })
  const closing = publication.solo ? { targetRoot: proposal.root, tag: 'remote01', solo: true } : { targetRoot: ordinary.root, tag: 'normal01' }
  let prs = 0
  const pr = { open: async () => { prs++; return 'https://example.invalid/pull/1' }, state: async () => null }
  const waiting = await finalizeIntegration(closing, { pr })
  assert.equal(waiting.reason, 'waiting-pr', JSON.stringify(waiting)); assert.equal(waiting.gate.via, 'pr')
  assert.equal((await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0], original)
  const store = await openIntegration(await vibeSession({ targetRoot: ordinary.root }))
  assert.equal((await store.complete({ token: waiting.gate.token, candidate: waiting.gate.candidate })).reason, publication.solo ? 'pr-required' : 'integration-owner-changed')
  await git(root, 'push', '-q', 'origin', `${waiting.gate.candidate}:refs/heads/delivery`)
  const settled = await finalizeIntegration(closing, { pr })
  assert.equal(settled.ok, true, JSON.stringify(settled)); assert.equal(prs, 1)
  const { state } = await store.read()
  assert.deepEqual([state.gate, state.history[0].phase, state.history[0].rounds.length], [null, 'landed', 1])
})

test('the default isolated loop observes its exact published CI failure once and reports pending repair', async (t) => {
  const { root, temporary } = await project(t, { count: 1 }), remote = path.join(temporary, 'ci-origin.git')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'CI publication')
  let calls = 0
  const result = await vibeLoop({ targetRoot: root, tag: 'cifail01', provider: 'codex', maxUnits: 1 }, {
    preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null,
    execute: async (options, job) => {
      const id = job.brief.taskId, source = options.targetRoot
      await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
      const file = path.join(source, 'spec/tasks', `${id}.example.md`)
      await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: affected check\n- limits: -\n'))
      await writeFile(path.join(source, 'feature.txt'), 'done')
      await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'done' })
      await git(source, 'add', '.'); await git(source, 'commit', '-qm', 'implementation complete')
      return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
    },
    ci: async (options) => {
      calls++; assert.equal(options.branch, 'delivery')
      assert.equal((await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0], options.commit)
      return { ok: false, outcome: 'failed', commit: options.commit, runUrl: 'https://example.invalid/check/1', jobs: [{ name: 'supported-browser', conclusion: 'failure' }], ms: 1 }
    },
  })
  assert.equal(calls, 1, JSON.stringify(result))
  assert.equal(result.ok, false); assert.equal(result.integration.ci.ok, false)
  assert.equal(result.integration.gate.rounds.length, 1)
  assert.ok(result.priorityTask)
  assert.match(await readFile(path.join(result.sessionWorkspace.root, result.report), 'utf8'), /CI .*failed/)
})

test('default vibe push --wait-ci cannot return success after the published candidate CI fails', async (t) => {
  const { root, temporary } = await project(t), remote = path.join(temporary, 'wait-origin.git')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote); await git(root, 'push', '-q', 'origin', 'delivery')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'CI publication')
  let calls = 0
  const result = await vibePush({ targetRoot: root, waitCi: true }, { ci: async (options) => { calls++; return { ok: false, outcome: 'failed', commit: options.commit } } })
  assert.equal(calls, 1); assert.equal(result.ok, false); assert.equal(result.ci.ok, false)
})

test('a legacy CI-only command handed off by a group is deferred and remains a visible CI obligation', async (t) => {
  const { root, temporary } = await project(t), marker = path.join(temporary, 'ci-only-counter')
  const command = node(`require('node:fs').appendFileSync(${JSON.stringify(marker)},'X')`)
  const arch = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(arch, (await readFile(arch, 'utf8')).replace('  - CI: workflow.', `  - CI: remote checks.\n    - \`${command}\``))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'CI-only coverage')
  const result = await finalizeIntegration({ targetRoot: root, tag: 'cidefer1', verify: [command] })
  assert.equal(result.ok, true, JSON.stringify(result))
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
  assert.ok(result.gate.ciCommands.includes(command))
  assert.equal(result.ci.outcome, 'pending')
})

test('an ended session is no reason to go on: no work withdraws it, unmerged work stays on its branch until it finishes itself', async (t) => {
  const { root } = await project(t)
  const open = (tag) => openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
  const first = await open('first001'), second = await open('second01'), third = await open('third001')
  // Ending with nothing changed withdraws the participant (it used to stay working for good).
  assert.equal((await vibeBeat({ targetRoot: second.root, tag: 'second01', end: true })).integration.status, 'withdrawn')
  // Ending with work pauses it: it is deferred, not waited for, and keeps its branch.
  await writeFile(path.join(third.root, 'third.txt'), 'third\n'); await git(third.root, 'add', '.'); await git(third.root, 'commit', '-qm', 'third work')
  const thirdHead = (await git(third.root, 'rev-parse', 'HEAD')).trim()
  assert.equal((await vibeBeat({ targetRoot: third.root, tag: 'third001', end: true })).integration.status, 'paused')
  const landed = await finalizeIntegration({ targetRoot: first.root, tag: 'first001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.equal(landed.gate.cohort.some((entry) => entry.tag === 'third001'), false)
  assert.equal((await git(third.root, 'rev-parse', 'HEAD')).trim(), thirdHead)
  // The landed session stays live and idle: without new work it does not count as working.
  await vibeBeat({ targetRoot: first.root, tag: 'first001', mode: 'pair' })
  const next = await finalizeIntegration({ targetRoot: third.root, tag: 'third001' })
  assert.equal(next.ok, true, JSON.stringify(next))
  assert.equal((await git(root, 'merge-base', '--is-ancestor', thirdHead, 'delivery').catch(() => 'no')), '')
})

test('a live session is named and nobody waits for it; one with no signal for the stale window does not count, and its owner can still withdraw it', async (t) => {
  const { root } = await project(t)
  const first = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'live0001' })
  const away = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'away0001' })
  const ended = await finalizeIntegration({ targetRoot: first.root, tag: 'live0001' })
  assert.deepEqual([ended.ok, ended.reason, ended.landed, ended.gate, ended.working.map(({ tag }) => tag)], [true, 'merged', undefined, undefined, ['away0001']])
  assert.match(ended.nextAction, /away0001@.*vibe integration finish --now/)
  // The other device went to sleep: its record has not moved for longer than the stale window.
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  const id = Object.values((await store.read()).state.participants).find((entry) => entry.tag === 'away0001').id
  await store.transaction((state) => { state.participants[id].at = new Date(Date.now() - 3 * 3600000).toISOString(); return { id } })
  const landed = await finalizeIntegration({ targetRoot: first.root, tag: 'live0001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  // Its recorded head is the shared start, which the landing carried.
  assert.equal((await store.read()).state.participants[id].status, 'landed')
  const other = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'away0002' })
  await commitIn(other.root, 'away.txt'); await (await sessionStore(other.root)).register({ tag: 'away0002' })
  assert.equal((await vibeIntegration({ targetRoot: other.root, step: 'withdraw', tag: 'away0002' })).value.status, 'withdrawn')
})

test('withdrawing a participant whose head land already holds records it landed outside the gate, unverified', async (t) => {
  const { root } = await project(t)
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'outside1' })
  const head = (await git(session.root, 'rev-parse', 'HEAD')).trim()
  // Its work reached land without the gate (a direct fast-forward).
  await git(root, 'branch', '-f', 'delivery', head)
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  const id = Object.values((await store.read()).state.participants).find((entry) => entry.tag === 'outside1').id
  const result = await vibeIntegration({ targetRoot: root, step: 'withdraw', participant: id, reason: 'pushed directly' })
  assert.deepEqual([result.value.status, result.value.contained], ['landed', true])
  const entry = (await store.read()).state.participants[id]
  assert.deepEqual([entry.landed, entry.reconciled.verified, entry.reconciled.reason, entry.reconciled.from], [head, false, 'pushed directly', 'working'])
  assert.equal((await vibeIntegration({ targetRoot: root, step: 'withdraw', participant: 'f'.repeat(24) })).reason, 'participant-unknown')
})

test('vibe push in a session worktree submits under that session tag, not a second participant', async (t) => {
  const { root } = await project(t)
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'pushtag1' })
  let seen
  await vibePush({ targetRoot: session.root }, { integration: async (options) => { seen = options.tag; return { ok: true } }, assertWorkspace: async () => {} })
  assert.equal(seen, 'pushtag1')
})

test('the fixed candidate lives outside .git and is prepared (ARCH prepare) before its checks', async (t) => {
  const { root } = await project(t)
  await writeFile(path.join(root, '.gitignore'), 'deps/\n')
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('  - task: `node --version`.\n', '  - prepare: `' + node("require('fs').mkdirSync('deps',{recursive:true});require('fs').writeFileSync('deps/ready','x')") + '`.\n  - task: `node --version`.\n')
    .replace('batch: `node --version`', 'batch: `' + node("require('fs').accessSync('deps/ready')") + '`'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'checks need prepared dependencies')
  const result = await finalizeIntegration({ targetRoot: root, tag: 'prep0001' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.match(result.gate.path, /\.gusta-worktrees/); assert.doesNotMatch(result.gate.path, /[\\/]\.git[\\/]/)
})

// A closing that ended without a landing: the gate is free, land is where it was and the work is merged.
async function freed(root, result, ended) {
  const { gate, history } = (await (await sessionStore(root)).read()).state
  assert.deepEqual([result.ended, result.released, gate, history[0].token, history[0].phase, history[0].reason], [ended, true, null, result.gate.token, 'abandoned', `closing-${ended}`])
  assert.deepEqual([await git(root, 'rev-parse', 'delivery'), await git(root, 'rev-parse', 'delivery-next')], [result.gate.base, result.gate.closing.tip])
  assert.match(result.nextAction, /Nothing landed.*stays on delivery-next/)
}

test('a candidate that cannot be prepared fails as the environment, with no check run against it', async (t) => {
  const { root } = await project(t)
  const counter = path.join(root, '..', 'batch-runs')
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('  - task: `node --version`.\n', '  - prepare: `' + node('process.exit(4)') + '`.\n  - task: `node --version`.\n')
    .replace('batch: `node --version`', 'batch: `' + node(`require('fs').appendFileSync(${JSON.stringify(counter)},'X')`) + '`'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'broken prepare')
  const failed = await finalizeIntegration({ targetRoot: root, tag: 'prep0002' })
  assert.equal(failed.reason, 'integration-failed')
  assert.deepEqual([failed.gate.checks[0].command, failed.gate.checks[0].environment, failed.gate.checks.length], ['workspace prepare', true, 1])
  assert.match(failed.nextAction, /ARCH prepare.*not the implementation/)
  await freed(root, failed, 'environment')
  await assert.rejects(readFile(counter), { code: 'ENOENT' })
})

test('candidate preparation and every later gate command spend the original deadline', async (t) => {
  const { root } = await project(t)
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('  - batch: `node --version`.\n', '  - batch:\n    - `node --version`\n    - `node --help`\n'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'two gate commands')
  let now = Date.now()
  const deadline = now + 10000, seen = []
  const result = await finalizeIntegration({ targetRoot: root, tag: 'budget01', timeoutMs: 10000, deadline: new Date(deadline).toISOString() }, {
    now: () => now,
    prepareWorkspace: async (root, commands, options) => {
      assert.equal(options.deadline, deadline)
      now += 6000
      return { ok: true, steps: [] }
    },
    check: async (options, command) => { seen.push([command, options.timeoutMs]); now += 5000; return { ok: true } },
  })
  assert.equal(result.reason, 'integration-failed')
  assert.deepEqual(seen, [['node --version', 4000]])
  assert.equal(result.gate.deadline, new Date(deadline).toISOString())
  assert.deepEqual(result.gate.checks.map(({ command, status, timedOut }) => [command, status, timedOut]), [
    ['node --version', undefined, undefined], ['node --help', 'not-run', true],
  ])
  assert.match(result.nextAction, /time budget ended.*original deadline/)
  await freed(root, result, 'no-time')
})

for (const stopped of ['cancelled', 'timedOut']) test(`preparation ${stopped} is reported without suggesting an environment repair`, async (t) => {
  const { root } = await project(t)
  const result = await finalizeIntegration({ targetRoot: root, tag: 'prepstop' }, {
    prepareWorkspace: async () => ({ ok: false, steps: [{ command: 'prepare', ok: false, [stopped]: true }] }),
    check: () => assert.fail('no check starts after preparation stopped'),
  })
  assert.equal(result.reason, 'integration-failed')
  assert.equal(result.gate.checks[0][stopped], true)
  assert.equal(result.gate.checks[0].environment, false)
  assert.doesNotMatch(result.nextAction, /fix the environment|empty commit/)
})

for (const stopped of ['cancelled', 'timedOut']) test(`heavy-lock wait ${stopped} retains earlier receipts and stops without an implementation repair`, async (t) => {
  const { root, temporary } = await project(t)
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('  - batch: `node --version`.\n', '  - batch:\n    - `node --version`\n    - `node --help`\n    - `node --v8-options`\n'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'three gate commands')
  const controller = new AbortController()
  let release, acquired, runs = 0
  const ready = new Promise((resolve) => { acquired = resolve })
  const holding = withHeavyLock(temporary, 'another owned check', () => new Promise((resolve) => { release = resolve; acquired() }))
  await ready
  try {
    const result = await finalizeIntegration({ targetRoot: root, tag: 'waitstop', signal: controller.signal }, {
      check: async () => ++runs === 1 ? { ok: true } : withHeavyLock(temporary, 'waiting gate', () => assert.fail('the other check still holds the lock'), {
        timeoutMs: 30, pollMs: 5, signal: controller.signal,
        onWait: () => { if (stopped === 'cancelled') controller.abort() },
      }),
    })
    assert.equal(result.reason, 'integration-failed')
    assert.equal(runs, 2, 'no later command starts after the lock wait stops')
    assert.equal(result.gate.checks.length, 2)
    assert.equal(result.gate.checks[0].ok, true)
    assert.equal(result.gate.checks[1].ok, false)
    assert.equal(result.gate.checks[1].status, 'not-run')
    assert.equal(result.gate.checks[1][stopped], true)
    assert.match(result.nextAction, stopped === 'cancelled' ? /cancelled.*latest user instruction/ : /time budget ended.*original deadline/)
    assert.doesNotMatch(result.nextAction, /Repair only|commit, then vibe integration repair/)
  } finally { release(); await holding }
})

test('landing through the shared gate clears the unlanded rows it carries and removes its own candidate', async (t) => {
  const { root } = await project(t, { count: 1 })
  const { readSessions } = await import('../src/coord-doc.mjs')
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'landed01' })
  await vibeTask({ targetRoot: session.root, tag: 'landed01', task: 'T001', step: 'start' }, { env: { GUSTA_VIBE_UNIT: '1' } })
  const file = path.join(session.root, 'spec/tasks/T001.example.md')
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: affected check\n- limits: -\n'))
  await writeFile(path.join(session.root, 'feature.txt'), 'done\n')
  await vibeTask({ targetRoot: session.root, tag: 'landed01', task: 'T001', step: 'done' })
  await git(session.root, 'add', '.'); await git(session.root, 'commit', '-qm', 'T001 done')
  const unlanded = async () => readSessions(await git(root, 'show', 'session-ledger:SESSIONS.md')).unlanded.map((row) => row.id)
  assert.deepEqual(await unlanded(), ['T001'])
  const result = await finalizeIntegration({ targetRoot: session.root, tag: 'landed01' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(await unlanded(), [])
  assert.deepEqual(result.coordination.landed, ['T001'])
  assert.ok(result.cleanup.pruned.includes(result.gate.path), JSON.stringify(result.cleanup))
  await assert.rejects(readFile(path.join(result.gate.path, 'feature.txt')), { code: 'ENOENT' })
  assert.equal((await git(root, 'branch', '--list', 'integration/*')).trim(), '')
  // The landed session's worktree and branch go with the next prune from another checkout; a session
  // with work land lacks stays, with the reason.
  const other = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'pending1' })
  await writeFile(path.join(other.root, 'more.txt'), 'more\n'); await git(other.root, 'add', '.'); await git(other.root, 'commit', '-qm', 'not landed')
  const { vibePrune } = await import('../src/prune.mjs')
  assert.ok((await vibePrune({ targetRoot: root })).kept.some((entry) => entry.branch === session.branch && /살아 있는 세션 행/.test(entry.reason)))
  await vibeBeat({ targetRoot: session.root, tag: 'landed01', end: true })
  const swept = await vibePrune({ targetRoot: root })
  assert.ok(swept.pruned.includes(session.root) && swept.pruned.includes(session.branch), JSON.stringify(swept))
  assert.ok(swept.kept.some((entry) => entry.branch === other.branch && /없는 커밋/.test(entry.reason)), JSON.stringify(swept.kept))
  await assert.rejects(readFile(path.join(session.root, 'feature.txt')), { code: 'ENOENT' })
})

test('prune keeps a live session worktree whose HEAD land already holds, and the group that adopted it', async (t) => {
  const { root } = await project(t)
  await git(root, 'branch', '-f', 'delivery', 'HEAD')
  // A self-improve session that has only planned so far: nothing land lacks, no session row, no loop.
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'self-improve', tag: 'live0001' })
  const { vibePrune } = await import('../src/prune.mjs')
  const first = await vibePrune({ targetRoot: root })
  assert.ok(!first.pruned.includes(session.root), JSON.stringify(first))
  assert.match(first.kept.find((entry) => entry.branch === session.branch)?.reason ?? '', /공동 통합 참여자\(working\).*withdraw --participant/)
  // Its work group adopts the checkout: once the participant is closed, the group still holds it.
  await startWork({ targetRoot: session.root, name: 'adopted-session', workspace: 'current' })
  await (await openIntegration(await vibeSession({ targetRoot: session.root }))).withdraw({ tag: 'live0001' })
  const second = await vibePrune({ targetRoot: root })
  assert.ok(!second.pruned.includes(session.root), JSON.stringify(second))
  assert.ok(second.kept.some((entry) => entry.branch === session.branch && /활성 작업 묶음 adopted-session/.test(entry.reason)), JSON.stringify(second.kept))
  assert.equal(await readFile(path.join(session.root, 'spec/STATE.md'), 'utf8').then(Boolean), true)
})

test('finish --solo lands this session alone unless another live session changes or declares the same files', async (t) => {
  const { root } = await project(t, { count: 1 })
  // A live session doing T001 (touches src/) with nothing committed yet.
  const busy = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'busy0001' })
  await vibeTask({ targetRoot: busy.root, tag: 'busy0001', task: 'T001', step: 'start' }, { env: { GUSTA_VIBE_UNIT: '1' } })
  const overlapping = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'solo0001' })
  await writeFile(path.join(overlapping.root, 'src.txt'), 'not under src/\n')
  await git(overlapping.root, 'add', '.'); await git(overlapping.root, 'commit', '-qm', 'outside src')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(path.join(overlapping.root, 'src')))
  await writeFile(path.join(overlapping.root, 'src/app.js'), '// app\n')
  await git(overlapping.root, 'add', '.'); await git(overlapping.root, 'commit', '-qm', 'app')
  const refused = await finalizeIntegration({ targetRoot: overlapping.root, tag: 'solo0001', solo: true })
  assert.equal(refused.reason, 'solo-overlap', JSON.stringify(refused))
  assert.deepEqual(refused.blocking.map(({ tag, doing, declared, overlap }) => [tag, doing, declared, overlap]), [['busy0001', 'T001', ['src/'], ['src/app.js']]])
  // A session whose changes touch neither lands alone; the others keep their status for a later integration.
  const disjoint = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'solo0002' })
  await writeFile(path.join(disjoint.root, 'notes.txt'), 'notes\n')
  await git(disjoint.root, 'add', '.'); await git(disjoint.root, 'commit', '-qm', 'notes')
  const landed = await finalizeIntegration({ targetRoot: disjoint.root, tag: 'solo0002', solo: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag), ['solo0002'])
  assert.deepEqual(landed.gate.deferred.filter((entry) => entry.reason === 'solo').map((entry) => entry.tag).sort(), ['busy0001', 'solo0001'])
  const state = (await (await openIntegration(await vibeSession({ targetRoot: root }))).read()).state
  assert.deepEqual(Object.values(state.participants).map((entry) => [entry.tag, entry.status]).sort(), [['busy0001', 'working'], ['solo0001', 'ready'], ['solo0002', 'landed']])
})

test('coordination-unknown names its cause instead of carrying the whole coordination view', async (t) => {
  const { root } = await project(t)
  const view = async () => ({ doc: { active: [{ tag: 'x' }], inbox: ['- 261130 decided -: long'] }, branch: 'session-ledger', sync: { action: 'none' }, push: { enabled: true, backoff: { reason: 'timeout', until: '2026-11-30T10:30Z' } } })
  const result = await finalizeIntegration({ targetRoot: root, tag: 'cause001', solo: true }, { view })
  assert.deepEqual([result.reason, result.cause], ['coordination-unknown', 'push-backoff'], JSON.stringify(result))
  assert.match(result.nextAction, /2026-11-30T10:30Z/)
  assert.equal(result.coordination.doc, undefined)
})

test('a gate command the candidate does not have stops the gate as an environment failure', async (t) => {
  const { root } = await project(t)
  const counter = path.join(root, '..', 'later-runs')
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('  - batch: `node --version`.\n', '  - batch:\n    - `gusta-missing-tool-xyz --run`\n    - `' + node(`require('fs').appendFileSync(${JSON.stringify(counter)},'X')`) + '`\n'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'tool missing')
  const failed = await finalizeIntegration({ targetRoot: root, tag: 'missing1' })
  assert.equal(failed.reason, 'integration-failed', JSON.stringify(failed))
  assert.deepEqual(failed.gate.checks.map((entry) => [entry.exitCode, entry.environment]), [[127, true]])
  assert.match(failed.nextAction, /command not found/)
  await assert.rejects(readFile(counter), { code: 'ENOENT' })
})

test('finish --no-push lands the verified candidate on the local land only; the next finish publishes it as verified', async (t) => {
  const { root, temporary } = await project(t), remote = path.join(temporary, 'held-origin.git')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'publish to origin')
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'hold0001' })
  await writeFile(path.join(session.root, 'held.txt'), 'held\n'); await git(session.root, 'add', '.'); await git(session.root, 'commit', '-qm', 'design result')
  const remoteTip = async () => (await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0]
  const before = await remoteTip()
  const held = await finalizeIntegration({ targetRoot: session.root, tag: 'hold0001', noPush: true })
  assert.equal(held.ok, true, JSON.stringify(held))
  assert.deepEqual([held.held, held.pushed, await remoteTip()], [true, null, before])
  assert.equal((await git(root, 'rev-parse', 'delivery')).trim(), held.landed)
  const other = await finalizeIntegration({ targetRoot: session.root, tag: 'pick0001', solo: true })
  assert.deepEqual([other.reason, await remoteTip()], ['solo-other-landing', before])
  const published = await finalizeIntegration({ targetRoot: session.root, tag: 'hold0001' })
  assert.equal(published.ok, true, JSON.stringify(published))
  assert.equal(await remoteTip(), held.landed)
})

test('planning published while the batch check runs joins the verified landing without a second batch', async (t) => {
  const { root, temporary } = await project(t), remote = path.join(temporary, 'planning-origin.git')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- plan: delivery\n- push: true\n- coord: session-ledger\n')
  await git(root, 'add', 'spec/SETTINGS.md'); await git(root, 'commit', '-qm', 'publication settings')
  await git(root, 'update-ref', 'refs/heads/delivery', 'HEAD'); await git(root, 'push', '-q', 'origin', 'delivery')
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'during01' })
  await writeFile(path.join(session.root, 'feature.txt'), 'verified code\n')
  await git(session.root, 'add', 'feature.txt'); await git(session.root, 'commit', '-qm', 'feature')
  const planningRoot = path.join(temporary, 'planning-work')
  await git(root, 'worktree', 'add', '-q', '-b', 'planning-work', planningRoot, 'delivery')
  await mkdir(path.join(planningRoot, 'spec/notes'), { recursive: true })
  await writeFile(path.join(planningRoot, 'spec/notes/plan.md'), '# Plan\n')
  await git(planningRoot, 'add', 'spec'); await git(planningRoot, 'commit', '-qm', 'planning')
  const planning = await git(planningRoot, 'rev-parse', 'HEAD')
  let runs = 0
  const check = async (options, command) => {
    runs++
    const authority = await openIntegration(await vibeSession({ targetRoot: session.root }))
    const before = (await authority.read()).state.gate
    assert.equal(before.phase, 'checking')
    const publication = await vibePlanPush({ targetRoot: planningRoot })
    assert.deepEqual([publication.ok, publication.published], [true, planning], JSON.stringify(publication))
    const after = (await authority.read()).state.gate
    assert.deepEqual([after.token, after.phase, after.candidate], [before.token, before.phase, before.candidate])
    return runVibeCheck(options, command)
  }
  const result = await finalizeIntegration({ targetRoot: session.root, tag: 'during01' }, { check })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(runs, 1)
  const landed = (await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0]
  assert.equal(landed, result.landed)
  for (const commit of [result.gate.candidate, planning]) await git(root, 'merge-base', '--is-ancestor', commit, landed)
  assert.equal(await git(root, 'show', `${landed}:feature.txt`), 'verified code')
  assert.equal(await git(root, 'show', `${landed}:spec/notes/plan.md`), '# Plan')
})

// Field report: an unattended run stuck behind a failed gate that the cohort could not fix.
const commitIn = async (root, file) => { await writeFile(path.join(root, file), `${file}\n`); await git(root, 'add', '.'); await git(root, 'commit', '-qm', file); return git(root, 'rev-parse', 'HEAD') }
const sessionStore = async (root) => openIntegration(await vibeSession({ targetRoot: root }))

// push: false with a remote lands on this clone's land branch, which the remote land does not follow.
async function localLandingProject(t) {
  const value = await project(t), { root, temporary } = value, remote = path.join(temporary, 'local-origin.git')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery')
  const remoteTip = async () => (await git(root, 'ls-remote', '--heads', 'origin', 'delivery')).split(/\s/)[0]
  // A push from another device (a planning push): the remote land gains a commit this clone's land lacks.
  const planningPush = async (name) => {
    const tree = path.join(temporary, `planning-${name}`), tip = await remoteTip()
    await git(root, 'fetch', '-q', 'origin', 'delivery'); await git(root, 'worktree', 'add', '-q', '--detach', tree, tip)
    const commit = await commitIn(tree, `${name}.txt`)
    await git(root, 'push', '-q', 'origin', `${commit}:refs/heads/delivery`); await git(root, 'worktree', 'remove', '--force', tree)
    return commit
  }
  return { ...value, remoteTip, planningPush }
}

test('with push false and a remote, a gate builds on the land this clone advanced and merges what the remote land gained', async (t) => {
  const { root, remoteTip, planningPush } = await localLandingProject(t)
  // Both sessions start from the same land, so the second does not hold the first one's landing.
  const first = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'local001' }), second = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'local002' })
  await commitIn(first.root, 'first.txt')
  const published = await remoteTip()
  const one = await finalizeIntegration({ targetRoot: first.root, tag: 'local001', noPush: true, solo: true })
  assert.equal(one.ok, true, JSON.stringify(one))
  assert.deepEqual([(await git(root, 'rev-parse', 'delivery')), await remoteTip()], [one.landed, published])
  const planning = await planningPush('next')
  const head = await commitIn(second.root, 'second.txt')
  const two = await finalizeIntegration({ targetRoot: second.root, tag: 'local002', noPush: true, solo: true })
  assert.equal(two.ok, true, JSON.stringify(two))
  assert.deepEqual([two.gate.base, two.gate.upstream], [one.landed, planning])
  const land = await git(root, 'rev-parse', 'delivery')
  for (const commit of [one.landed, planning, head]) await git(root, 'merge-base', '--is-ancestor', commit, land)
  assert.equal(await remoteTip(), planning)
})

test('a local landing leaves the landed commits on the remote as a work copy, never as land, and says where', async (t) => {
  const { root, remoteTip, planningPush } = await localLandingProject(t)
  const remoteHead = async (branch) => (await git(root, 'ls-remote', '--heads', 'origin', branch)).split(/\s/)[0]
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'copy0001' }), branch = await git(session.root, 'branch', '--show-current')
  const head = await commitIn(session.root, 'work.txt'), planning = await planningPush('plan')
  const landed = await finalizeIntegration({ targetRoot: session.root, tag: 'copy0001', noPush: true, solo: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  // The candidate merges what the remote land gained: it is more than the head ready published.
  assert.notEqual(landed.landed, head)
  assert.deepEqual(landed.landedCopy, { pushed: true, remote: 'origin', branch, head: landed.landed })
  assert.deepEqual([await remoteHead(branch), await git(session.root, 'rev-parse', 'HEAD'), await git(root, 'rev-parse', 'delivery'), await remoteTip()], [landed.landed, landed.landed, landed.landed, planning])
  assert.equal(await git(root, 'ls-remote', '--heads', 'origin', 'integration/*'), '')
  // Standing on the landed commit is nothing new: finishing again neither claims a gate nor reruns checks.
  assert.equal((await finalizeIntegration({ targetRoot: session.root, tag: 'copy0001', noPush: true, solo: true })).alreadyLanded, true)

  // A checkout that cannot take the landed commits (uncommitted edits made meanwhile) is left alone:
  // the candidate goes up under its own branch and stays there as the landing's only copy.
  const busy = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'copy0002' }), busyBranch = await git(busy.root, 'branch', '--show-current')
  const busyHead = await commitIn(busy.root, 'more.txt'), next = await planningPush('later')
  const kept = await finalizeIntegration({ targetRoot: busy.root, tag: 'copy0002', noPush: true, solo: true }, { localLand: async (context, gate) => {
    await git(root, 'update-ref', 'refs/heads/delivery', gate.candidate)
    await writeFile(path.join(busy.root, 'scratch.txt'), 'not committed\n')
    return { ok: true, landed: gate.candidate, mode: 'local' }
  } })
  assert.equal(kept.ok, true, JSON.stringify(kept))
  assert.deepEqual(kept.landedCopy, { pushed: true, remote: 'origin', branch: kept.gate.branch, head: kept.landed })
  assert.match(kept.gate.branch, /^integration\//)
  assert.deepEqual([await remoteHead(kept.gate.branch), await remoteHead(busyBranch), await git(busy.root, 'rev-parse', 'HEAD'), await remoteTip()], [kept.landed, busyHead, busyHead, next])
  assert.ok(!kept.cleanup.pruned.includes(`origin/${kept.gate.branch}`))
})

test('a local landing finished from a protected branch does not move that branch: the candidate carries the copy', async (t) => {
  const { root, remoteTip } = await localLandingProject(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n- plan: roadmap\n- coord: session-ledger\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'planning branch')
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'guard001' })
  await commitIn(session.root, 'work.txt')
  // Verified, and waiting for the word to land: the person lands it from the planning checkout.
  const waiting = await finalizeIntegration({ targetRoot: session.root, tag: 'guard001', solo: true })
  assert.deepEqual([waiting.reason, waiting.gate.phase], ['waiting-publication', 'verified'])
  await git(root, 'switch', '-qc', 'roadmap')
  const planning = await git(root, 'rev-parse', 'HEAD'), published = await remoteTip()
  const landed = await finalizeIntegration({ targetRoot: root, tag: 'guard001', token: waiting.gate.token, noPush: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.landedCopy, { pushed: true, remote: 'origin', branch: waiting.gate.branch, head: landed.landed })
  assert.deepEqual([await git(root, 'rev-parse', 'roadmap'), await git(root, 'rev-parse', 'delivery'), await remoteTip()], [planning, landed.landed, published])
  assert.equal(await git(root, 'ls-remote', '--heads', 'origin', 'roadmap'), '')
  assert.equal((await git(root, 'ls-remote', '--heads', 'origin', waiting.gate.branch)).split(/\s/)[0], landed.landed)
})

test('with session-push false, or without a remote, a local landing stays on this device and the result says so', async (t) => {
  const { root, remoteTip } = await localLandingProject(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n- session-push: false\n- coord: session-ledger\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'local-only code')
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'quiet001' }), published = await remoteTip()
  await commitIn(session.root, 'work.txt')
  const landed = await finalizeIntegration({ targetRoot: session.root, tag: 'quiet001', noPush: true, solo: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual([landed.landedCopy, await git(root, 'rev-parse', 'delivery'), await remoteTip()], [{ pushed: false, reason: 'push-disabled' }, landed.landed, published])
  assert.deepEqual((await git(root, 'ls-remote', '--heads', 'origin')).split('\n').map((line) => line.split('refs/heads/')[1]).sort(), ['delivery', 'session-ledger-integration'])
  const alone = await project(t), one = await openSessionWorkspace({ targetRoot: alone.root, kind: 'start', tag: 'alone001' })
  await commitIn(one.root, 'work.txt')
  assert.deepEqual((await finalizeIntegration({ targetRoot: one.root, tag: 'alone001', solo: true })).landedCopy, { pushed: false, reason: 'no-remote' })
})

test('a verified gate land already holds is recorded landed by another session\'s finish, which then lands its own work', async (t) => {
  const { root, remoteTip } = await localLandingProject(t)
  const stuck = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'stuck001' })
  await commitIn(stuck.root, 'stuck.txt')
  const waiting = await finalizeIntegration({ targetRoot: stuck.root, tag: 'stuck001', solo: true })
  assert.deepEqual([waiting.reason, waiting.gate.phase], ['waiting-publication', 'verified'])
  // Its owner ended; the work reached land outside the gate (merged and pushed by hand).
  await git(root, 'push', '-q', 'origin', `${waiting.gate.candidate}:refs/heads/delivery`)
  const other = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'other001' })
  await commitIn(other.root, 'other.txt')
  const landed = await finalizeIntegration({ targetRoot: other.root, tag: 'other001', noPush: true, solo: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag), ['other001'])
  const history = (await sessionStore(root).then((store) => store.read())).state.history
  const settled = history.find((entry) => entry.token === waiting.gate.token)
  assert.deepEqual([settled.phase, settled.contained], ['landed', await remoteTip()])
})

test('a --verify command naming one device\'s paths is refused; one an older version recorded on another device is reported not run', async (t) => {
  const { root } = await project(t)
  const npx = 'node /home/someone/.npm/_npx/0a1b2c/node_modules/@haeram/gusta/bin/gusta.mjs lint'
  await assert.rejects(vibeIntegration({ targetRoot: root, step: 'ready', tag: 'local001', verify: [npx] }), (error) => /이 기기에만 있는 경로/.test(error.message) && error.details.includes('/home/someone/.npm/_npx/0a1b2c/node_modules/@haeram/gusta/bin/gusta.mjs'))
  await assert.rejects(vibeIntegration({ targetRoot: root, step: 'finish', tag: 'local001', verify: ['node --import tsx /tmp/check-script.mjs .'] }), /이 기기에만 있는 경로/)
  const away = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'away0001' }), local = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'local001' })
  await commitIn(away.root, 'away.txt'); await commitIn(local.root, 'local.txt')
  // ready --verify records a portable command.
  const recorded = await vibeIntegration({ targetRoot: local.root, step: 'ready', tag: 'local001', verify: ['node --version 2>/dev/null'] })
  assert.ok(recorded.state.participants[recorded.value.id].verificationCommands.includes('node --version 2>/dev/null'))
  // A display label (--host) on this device is not another device: its participant names this machine.
  const awayStore = await sessionStore(away.root), awayId = (await awayStore.ready({ tag: 'away0001', host: 'label-only' })).value.id
  assert.equal((await awayStore.read()).state.participants[awayId].host, 'label-only')
  assert.equal((await finalizeIntegration({ targetRoot: away.root, tag: 'away0001' })).reason, 'merged')
  // An older version on another device stored its own absolute path (its record has no device field).
  await awayStore.transaction((state) => { Object.assign(state.participants[awayId], { host: 'other-device', verificationCommands: [npx] }); delete state.participants[awayId].device; return {} })
  const landed = await finalizeIntegration({ targetRoot: local.root, tag: 'local001' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.notRun.map((entry) => [entry.command, entry.reason, entry.participants.map((owner) => [owner.tag, owner.device])]), [[npx, 'not-portable', [['away0001', 'other-device']]]])
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag).sort(), ['away0001', 'local001'])
})

test('another ready session whose head land already holds is recorded landed before the cohort forms, and its commands do not run', async (t) => {
  const { root, temporary } = await project(t), counter = path.join(temporary, 'contained-runs')
  const done = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'done0001' })
  const doneHead = await commitIn(done.root, 'done.txt')
  await (await sessionStore(done.root)).ready({ tag: 'done0001', verificationCommands: [node(`require('node:fs').appendFileSync(${JSON.stringify(counter)},'X')`)] })
  // Its work reached land outside the gate (fast-forwarded by hand).
  await git(root, 'branch', '-f', 'delivery', doneHead)
  const next = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'next0001' })
  await commitIn(next.root, 'next.txt')
  const landed = await finalizeIntegration({ targetRoot: next.root, tag: 'next0001', solo: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag), ['next0001'])
  assert.deepEqual(landed.gate.reconciled.map((entry) => [entry.tag, entry.head, entry.landed]), [['done0001', doneHead, doneHead]])
  await assert.rejects(readFile(counter), { code: 'ENOENT' })
  const entry = Object.values((await sessionStore(root).then((store) => store.read())).state.participants).find((item) => item.tag === 'done0001')
  assert.deepEqual([entry.status, entry.reconciled.reason, entry.reconciled.verified, entry.reconciled.from], ['landed', 'head-in-land', false, 'ready'])
  // Its own finish reports it landed, not verified by a gate.
  const own = await finalizeIntegration({ targetRoot: done.root, tag: 'done0001' })
  assert.deepEqual([own.ok, own.alreadyLanded, own.verified], [true, true, false])
})

test('a participant command whose own script is missing on the candidate fails as the environment, not the implementation', async (t) => {
  const { root } = await project(t)
  const failed = await finalizeIntegration({ targetRoot: root, tag: 'absent01', verify: ['node scripts/absent-check.mjs'] })
  assert.equal(failed.reason, 'integration-failed', JSON.stringify(failed))
  const entry = failed.gate.checks.find((check) => check.command === 'node scripts/absent-check.mjs')
  assert.deepEqual([entry.environment, entry.missingTarget], [true, path.join(failed.gate.path, 'scripts/absent-check.mjs')])
  assert.match(failed.nextAction, /missing script\/package.*not the implementation/)
  await freed(root, failed, 'environment')
})

async function failedCohort(t) {
  const { root } = await project(t)
  const away = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'away0002' }), owner = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'owner002' })
  await commitIn(away.root, 'away.txt'); await commitIn(owner.root, 'owner.txt')
  const awayStore = await sessionStore(away.root)
  assert.equal((await finalizeIntegration({ targetRoot: away.root, tag: 'away0002', verify: [node('process.exit(3)')] })).reason, 'merged')
  const id = await awayStore.participantId('away0002')
  const failed = await finalizeIntegration({ targetRoot: owner.root, tag: 'owner002' })
  assert.equal(failed.reason, 'integration-failed', JSON.stringify(failed))
  const frozen = await vibeIntegration({ targetRoot: root, step: 'withdraw', participant: id })
  assert.equal(frozen.reason, 'candidate-frozen'); assert.match(frozen.nextAction, /vibe integration abandon --token/)
  return { root, owner, id, failed, store: awayStore }
}

test('the owner abandons a failed gate its cohort cannot fix; withdrawing the participant lets the next finish land', async (t) => {
  const { root, owner, id, failed, store } = await failedCohort(t)
  const released = await vibeIntegration({ targetRoot: root, step: 'abandon', token: failed.gate.token, reason: 'participant command fails here' })
  assert.deepEqual([released.ok, released.gate.phase, released.gate.from], [true, 'abandoned', 'failed'])
  assert.match(released.nextAction, /withdraw --participant/)
  assert.equal((await vibeIntegration({ targetRoot: root, step: 'abandon', token: failed.gate.token })).unchanged, true)
  const history = (await store.read()).state.history[0]
  assert.deepEqual([history.token, history.phase, history.checks.length], [failed.gate.token, 'abandoned', failed.gate.checks.length])
  assert.equal((await vibeIntegration({ targetRoot: root, step: 'withdraw', participant: id })).value.status, 'withdrawn')
  const landed = await finalizeIntegration({ targetRoot: owner.root, tag: 'owner002' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag), ['owner002'])
})

test('a failed gate past its deadline no longer freezes withdraw or finish: it moves to history as expired', async (t) => {
  const { root, owner, id, failed, store } = await failedCohort(t)
  await store.transaction((state) => { state.gate.deadline = new Date(Date.now() - 60000).toISOString(); return {} })
  const late = await finalizeIntegration({ targetRoot: owner.root, tag: 'owner002', token: failed.gate.token, repair: true })
  assert.equal(late.reason, 'integration-deadline'); assert.match(late.nextAction, /vibe integration finish moves this gate to history/)
  const withdrawn = await vibeIntegration({ targetRoot: root, step: 'withdraw', participant: id })
  assert.deepEqual([withdrawn.ok, withdrawn.value.status, withdrawn.value.expired], [true, 'withdrawn', failed.gate.token])
  const expired = (await store.read()).state.history[0]
  assert.deepEqual([expired.token, expired.phase, expired.from, expired.checks.length], [failed.gate.token, 'expired', 'failed', failed.gate.checks.length])
  const landed = await finalizeIntegration({ targetRoot: owner.root, tag: 'owner002' })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.notEqual(landed.gate.token, failed.gate.token)
})

test('finish itself moves an expired failed gate to history and claims a fresh candidate', async (t) => {
  const { owner, failed, store } = await failedCohort(t)
  await store.transaction((state) => { state.gate.deadline = new Date(Date.now() - 60000).toISOString(); return {} })
  // The participant's command still fails: a fresh gate with a new deadline, not the stuck one.
  const again = await finalizeIntegration({ targetRoot: owner.root, tag: 'owner002' })
  assert.equal(again.reason, 'integration-failed', JSON.stringify(again))
  assert.notEqual(again.gate.token, failed.gate.token)
  assert.deepEqual((await store.read()).state.history.map((entry) => [entry.token, entry.phase]), [[failed.gate.token, 'expired']])
})

test('the shared gate records an E2E-only tier as not run without queuing a repair', async (t) => {
  const plan = { schemaVersion: 1, checks: [{ id: 'browser', tier: 'batch', command: 'playwright test' }] }
  const { root } = await project(t, { plan })
  const result = await finalizeIntegration({ targetRoot: root, tag: 'skip01' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.gate.checks[0].status, 'skipped')
  assert.deepEqual(result.notRun.map(({ command, reason }) => [command, reason]), [['playwright test', 'e2e-policy']])
  assert.equal(result.gate.checks[0].cached, false)
})

test('a held local result already in remote history does not block an unrelated solo finish', async (t) => {
  const { root, temporary } = await project(t)
  const remote = path.join(temporary, 'held-origin.git')
  await execute('git', ['init', '--bare', '-q', '-b', 'delivery', remote])
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: true\n- coord: session-ledger\n')
  await git(root, 'commit', '-qam', 'publish')
  const first = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'first01' })
  await commitIn(first.root, 'first.txt')
  const held = await finalizeIntegration({ targetRoot: first.root, tag: first.tag, noPush: true })
  assert.ok(held.ok && held.held)
  const peer = path.join(temporary, 'peer')
  await git(root, 'worktree', 'add', '-qb', 'peer', peer, held.landed)
  const other = await commitIn(peer, 'already-published.txt')
  await git(peer, 'push', '-q', 'origin', 'HEAD:delivery')
  const next = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'later01' })
  await commitIn(next.root, 'independent.txt')
  const result = await finalizeIntegration({ targetRoot: next.root, tag: next.tag, solo: true })
  assert.ok(result.ok, result.reason)
  assert.equal(await git(remote, 'merge-base', '--is-ancestor', other, 'delivery'), '')
  assert.equal(await git(remote, 'show', 'delivery:independent.txt'), 'independent.txt')
})

test('finish --solo does not wait for a session that began after the work was ready, though both change one file', async (t) => {
  const { root } = await project(t, { count: 1 })
  const change = async (session, text) => {
    await mkdir(path.join(session.root, 'src'), { recursive: true })
    await writeFile(path.join(session.root, 'src/app.js'), `// ${text}\n`)
    await git(session.root, 'add', '.'); await git(session.root, 'commit', '-qm', text)
    return git(session.root, 'rev-parse', 'HEAD')
  }
  const first = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'early001' })
  await change(first, 'first')
  assert.equal((await vibeIntegration({ targetRoot: first.root, step: 'ready', tag: 'early001' })).ok, true)
  const next = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'later001' })
  await vibeTask({ targetRoot: next.root, tag: 'later001', task: 'T001', step: 'start' }, { env: { GUSTA_VIBE_UNIT: '1' } })
  const head = await change(next, 'next')
  await vibeBeat({ targetRoot: next.root, tag: 'later001' })
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  const seen = async () => ({ record: Object.values((await store.read()).state.participants).find((entry) => entry.tag === 'later001'),
    row: (await git(root, 'show', 'session-ledger:SESSIONS.md')).split('\n').filter((line) => line.includes('later001')), head: await git(next.root, 'rev-parse', 'HEAD') })
  const before = await seen()
  assert.deepEqual([before.record.status, before.record.head, before.row.some((line) => line.includes('T001'))], ['working', head, true])
  const landed = await finalizeIntegration({ targetRoot: first.root, tag: 'early001', solo: true })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual(landed.gate.cohort.map((entry) => entry.tag), ['early001'])
  assert.deepEqual(landed.gate.deferred.map((entry) => [entry.tag, entry.reason]), [['later001', 'began-later']])
  assert.deepEqual(await seen(), before)
})

test('planning that reaches land after the candidate was fixed lands with it: one batch run, observed acceptance kept', async (t) => {
  const { root, temporary } = await project(t), counter = path.join(temporary, 'batch-runs')
  const arch = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(arch, (await readFile(arch, 'utf8')).replace('batch: `node --version`', `batch: \`${node(`require("node:fs").appendFileSync(${JSON.stringify(counter)},"B")`)}\``))
  await git(root, 'commit', '-qam', 'count batch runs')
  const session = { targetRoot: root, tag: 'plan0001' }
  const waiting = await vibeIntegration({ ...session, step: 'finish', agentChecks: [agent()] })
  assert.equal(waiting.reason, 'waiting-agent', JSON.stringify(waiting))
  const { gate } = waiting, file = path.join(temporary, 'receipt.json')
  await writeFile(file, JSON.stringify({ token: gate.token, candidate: gate.candidate, checks: [{ ...gate.agentChecks[0], candidate: gate.candidate, status: 'pass', observed: 'The view renders', evidence: ['view.png'], reason: '' }] }))
  assert.equal((await vibeIntegration({ ...session, step: 'accept', file })).ok, true)
  const tree = path.join(temporary, 'planning')
  await git(root, 'worktree', 'add', '-q', '--detach', tree, 'delivery')
  await mkdir(path.join(tree, 'spec/notes'), { recursive: true }); await writeFile(path.join(tree, 'spec/notes/next.md'), '# next\n')
  await git(tree, 'add', '-A'); await git(tree, 'commit', '-qm', 'planning')
  const planning = await git(tree, 'rev-parse', 'HEAD')
  await git(root, 'update-ref', 'refs/heads/delivery', planning)
  const result = await vibeIntegration({ ...session, step: 'finish' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.notEqual(result.landed, gate.candidate)
  assert.deepEqual([result.gate.candidate, result.acceptance.verified, await git(root, 'rev-parse', 'delivery')], [gate.candidate, true, result.landed])
  assert.equal(await git(root, 'diff', '--name-only', gate.candidate, result.landed), 'spec/notes/next.md')
  for (const commit of [planning, gate.candidate]) await git(root, 'merge-base', '--is-ancestor', commit, result.landed)
  const again = await vibeIntegration({ ...session, step: 'finish' })
  assert.deepEqual([again.ok, again.alreadyLanded, again.landed], [true, true, result.landed])
  assert.equal(await readFile(counter, 'utf8'), 'B')
})

// The end of a session and the closing by the last one (ARCH-30).
const NEXT = 'delivery-next'
const counted = async (value, settings = '- push: true\n') => {
  const { root, temporary } = value, counter = path.join(temporary, 'batch-runs'), remote = path.join(temporary, 'origin.git'), arch = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(arch, (await readFile(arch, 'utf8')).replace('batch: `node --version`', `batch: \`${node(`require("node:fs").appendFileSync(${JSON.stringify(counter)},"B")`)}\``))
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n${settings}- coord: session-ledger\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'closing policy'); await git(root, 'branch', '-f', 'delivery', 'HEAD')
  await execute('git', ['init', '--bare', '-q', '-b', 'delivery', remote]); await git(root, 'remote', 'add', 'origin', remote); await git(root, 'push', '-q', 'origin', 'delivery')
  const onRemote = (branch) => git(remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => null)
  return { ...value, remote, onRemote, runs: () => readFile(counter, 'utf8').catch(() => ''), shows: (branch, file) => git(remote, 'show', `${branch}:${file}`).catch(() => null) }
}
const opened = async (root, tag) => openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
const holds = (root, ref, commit) => git(root, 'merge-base', '--is-ancestor', commit, ref).then(() => true, () => false)

test('two loops: the first ends after its last merge and names the one that works; the second runs the full check once and lands both', async (t) => {
  const { root, runs, shows, onRemote } = await counted(await project(t, { count: 2 })), land = await onRemote('delivery')
  const base = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, ci: async ({ commit }) => ({ ok: true, outcome: 'success', commit, ms: 1 }), sleep: async () => assert.fail('no finished loop sleeps') }
  const done = async (options, id) => {
    const { archiveTask } = await import('./helpers/vibe-fixture.mjs')
    await archiveTask(options.targetRoot, id); await writeFile(path.join(options.targetRoot, `${id}.txt`), 'done')
    await git(options.targetRoot, 'add', '-A'); await git(options.targetRoot, 'commit', '-qm', `${id} complete`)
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
  }
  const loop = (tag, id, execute) => vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 3, tasks: [id] }, { ...base, execute })
  let first, meanwhile
  const second = await loop('late0001', 'T002', async (options) => {
    first = await loop('early001', 'T001', (own) => done(own, 'T001'))
    meanwhile = [await runs(), await onRemote('delivery'), await shows(NEXT, 'T001.txt')]
    return done(options, 'T002')
  })
  assert.deepEqual([first.ok, first.objectiveComplete, first.continuation.kind], [true, true, 'done'], JSON.stringify([first.error, first.continuation, first.integration]))
  assert.deepEqual([first.integration.reason, first.integration.landed, first.integration.working.map(({ tag }) => tag)], ['merged', undefined, ['late0001']])
  assert.match(first.continuation.next, /late0001@/)
  assert.match(await git(first.sessionWorkspace.root, 'show', `HEAD:${first.report}`), /shared integration: merged into delivery-next.*late0001@/)
  assert.deepEqual(meanwhile, ['', land, 'done'], 'no full check and no landing while the other loop works')
  assert.deepEqual([second.objectiveComplete, second.integration.landed, await runs()], [true, await onRemote('delivery'), 'B'], JSON.stringify([second.error, second.continuation, second.integration]))
  assert.deepEqual([await shows('delivery', 'T001.txt'), await shows('delivery', 'T002.txt')], ['done', 'done'])
  assert.deepEqual(second.integration.gate.cohort.map(({ tag }) => tag).sort(), ['early001', 'late0001'])
  const { participants } = (await (await sessionStore(root)).read()).state
  assert.deepEqual(Object.values(participants).map(({ tag, status }) => [tag, status]).filter(([tag]) => tag === 'early001'), [['early001', 'landed']], 'the closing report after its end did not make it work again')
})

test('what opens or merges during the check stays out of the checked commit; both branches hold the landed one afterwards', async (t) => {
  const { root, runs, shows, onRemote } = await counted(await project(t, { version: true }), '- push: true\n- version: auto\n')
  const session = await opened(root, 'close001'); await commitIn(session.root, 'one.txt')
  let checked, late, merged
  const landed = await finalizeIntegration({ targetRoot: session.root, tag: 'close001' }, { check: async (options, command) => {
    checked = await git(options.targetRoot, 'rev-parse', 'HEAD')
    late = await opened(root, 'later001'); await commitIn(late.root, 'two.txt')
    merged = await vibeIntegration({ targetRoot: late.root, tag: 'later001', step: 'merge' })
    return runVibeCheck(options, command)
  } })
  assert.equal(landed.ok, true, JSON.stringify(landed)); assert.equal(merged.ok, true, JSON.stringify(merged))
  assert.deepEqual([landed.landed, landed.gate.candidate, await onRemote('delivery'), await runs()], [checked, checked, checked, 'B'])
  assert.deepEqual([await shows('delivery', 'one.txt'), await shows('delivery', 'two.txt')], ['one.txt', null])
  // The version bump exists on the candidate alone: the integration branch had to take it in beside the newer merge.
  assert.notEqual(landed.landed, landed.gate.closing.tip)
  const next = await onRemote(NEXT)
  assert.deepEqual([await holds(root, next, landed.landed), await holds(root, next, merged.merged), landed.integrationBranch.head], [true, true, next])
  assert.deepEqual([await git(session.root, 'rev-parse', 'HEAD'), landed.checkout.ok], [landed.landed, true])
})

test('finish --now lands what is merged while others work; without it, and from a checkout without a session, it names them', async (t) => {
  const { root, runs, shows, onRemote } = await counted(await project(t)), land = await onRemote('delivery')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const plain = async (cwd, ...flags) => JSON.parse((await execute(process.execPath, [cli, 'vibe', 'integration', 'finish', '--json', ...flags], { cwd }).catch((error) => error)).stdout)
  const busy = await opened(root, 'busy0001'), one = await opened(root, 'one00001'), two = await opened(root, 'two00001')
  await commitIn(busy.root, 'busy.txt'); await commitIn(one.root, 'one.txt')
  const ended = await plain(one.root, '--tag', 'one00001')
  assert.deepEqual([ended.reason, ended.working.map(({ tag }) => tag).sort(), await onRemote('delivery'), await runs()], ['merged', ['busy0001', 'two00001'], land, ''])
  // A checkout without a session: nothing of its own takes part, and the live sessions keep the closing.
  const asked = await plain(root)
  assert.deepEqual([asked.ok, asked.reason, asked.working.map(({ tag }) => tag).sort(), await runs()], [false, 'others-work', ['busy0001', 'two00001'], ''])
  await commitIn(two.root, 'two.txt')
  const now = await plain(two.root, '--tag', 'two00001', '--now')
  assert.deepEqual([now.ok, now.landed, await runs()], [true, await onRemote('delivery'), 'B'], JSON.stringify(now))
  assert.deepEqual(await Promise.all(['one.txt', 'two.txt', 'busy.txt'].map((file) => shows('delivery', file))), ['one.txt', 'two.txt', null])
  const store = await sessionStore(root), of = async (tag) => Object.values((await store.read()).state.participants).find((entry) => entry.tag === tag).status
  assert.equal(await of('busy0001'), 'working')
  // The session that goes on merges and is cut off: whoever runs finish later closes for it.
  assert.equal((await vibeIntegration({ targetRoot: busy.root, tag: 'busy0001', step: 'merge' })).ok, true)
  await vibeBeat({ targetRoot: busy.root, tag: 'busy0001', end: true })
  const closed = await plain(root)
  assert.deepEqual([closed.ok, closed.landed, await shows('delivery', 'busy.txt'), await runs()], [true, await onRemote('delivery'), 'busy.txt', 'BB'], JSON.stringify(closed))
  const nothing = await plain(root)
  assert.deepEqual([nothing.ok, nothing.reason, nothing.landed, await runs()], [true, 'nothing-merged', null, 'BB'])
})

test('push false: the landing moves land on this device alone, the integration branch goes to the remote, and planning meanwhile needs no second check', async (t) => {
  const { root, temporary, runs, shows, onRemote } = await counted(await project(t), '- push: false\n'), published = await onRemote('delivery')
  const session = await opened(root, 'local001'); await commitIn(session.root, 'work.txt')
  let planning
  const landed = await finalizeIntegration({ targetRoot: session.root, tag: 'local001', noPush: true }, { check: async (options, command) => {
    const receipt = await runVibeCheck(options, command), tree = path.join(temporary, 'planning')
    await git(root, 'worktree', 'add', '-q', '--detach', tree, 'delivery')
    await mkdir(path.join(tree, 'spec/notes'), { recursive: true }); planning = await commitIn(tree, 'spec/notes/next.md')
    await git(root, 'update-ref', 'refs/heads/delivery', planning)
    return receipt
  } })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual([await git(root, 'rev-parse', 'delivery'), await onRemote('delivery'), await runs()], [landed.landed, published, 'B'])
  assert.deepEqual([await holds(root, landed.landed, planning), await holds(root, landed.landed, landed.gate.candidate)], [true, true])
  assert.deepEqual([await onRemote(NEXT), await shows(NEXT, 'spec/notes/next.md'), await git(session.root, 'rev-parse', 'HEAD')], [landed.landed, 'spec/notes/next.md', landed.landed])
})

test('push false: the command status offers for merged work nobody closes lands it', async (t) => {
  const { root, runs, onRemote } = await counted(await project(t), '- push: false\n'), published = await onRemote('delivery')
  const session = await opened(root, 'gone0001'), work = await commitIn(session.root, 'work.txt')
  assert.equal((await vibeIntegration({ targetRoot: session.root, tag: 'gone0001', step: 'merge' })).ok, true)
  await vibeBeat({ targetRoot: session.root, tag: 'gone0001', end: true })
  const [{ kind, commands }] = (await vibeStatus({ targetRoot: root })).attention
  assert.equal(kind, 'merged-not-landed')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)), words = commands[0].split('#')[0].trim().split(' ')
  const landed = JSON.parse((await execute(process.execPath, [cli, ...words, '--json'], { cwd: root }).catch((error) => error)).stdout)
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual([await git(root, 'rev-parse', 'delivery'), await holds(root, 'delivery', work), await onRemote('delivery'), await runs()], [landed.landed, true, published, 'B'])
  assert.equal((await vibeStatus({ targetRoot: root })).attention, undefined)
})

for (const live of [true, false]) test(`work merged during the check ${live ? 'waits for the session that still works' : 'is closed by the same session when nobody works'}`, async (t) => {
  const { root, runs, shows, onRemote } = await counted(await project(t))
  const session = await opened(root, 'close002'); await commitIn(session.root, 'one.txt')
  let late
  const landed = await finalizeIntegration({ targetRoot: session.root, tag: 'close002' }, { check: async (options, command) => {
    if (!late) {
      late = await opened(root, 'later002'); await commitIn(late.root, 'two.txt')
      assert.equal((await vibeIntegration({ targetRoot: late.root, tag: 'later002', step: 'merge' })).ok, true)
      if (!live) await vibeIntegration({ targetRoot: late.root, tag: 'later002', step: 'close' })
    }
    return runVibeCheck(options, command)
  } })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual([await shows('delivery', 'one.txt'), await shows('delivery', 'two.txt'), await runs()], ['one.txt', live ? null : 'two.txt', live ? 'B' : 'BB'])
  assert.deepEqual([landed.landed, landed.earlierLandings?.length], [await onRemote('delivery'), live ? undefined : 1])
  assert.equal((await (await sessionStore(root)).read()).state.gate, null)
})

test('another closing does not start when the time left is shorter than the last full check', async (t) => {
  const { root, runs, shows } = await counted(await project(t))
  const session = await opened(root, 'close003'); await commitIn(session.root, 'one.txt')
  const landed = await finalizeIntegration({ targetRoot: session.root, tag: 'close003', timeoutMs: 600000 }, { check: async (options, command) => {
    const late = await opened(root, 'later003'); await commitIn(late.root, 'two.txt')
    await vibeIntegration({ targetRoot: late.root, tag: 'later003', step: 'merge' }); await vibeIntegration({ targetRoot: late.root, tag: 'later003', step: 'close' })
    return { ...await runVibeCheck(options, command), ms: 700000 }
  } })
  assert.equal(landed.ok, true, JSON.stringify(landed))
  assert.deepEqual([await shows('delivery', 'two.txt'), await runs()], [null, 'B'])
  assert.match(landed.nextAction, /does not fit another full check/)
})

// The pull request of the closings (land-via: pr). host: what the Git host answers, and every call of it.
const PULL = '- push: false\n- land-via: pr\n'
async function pulled(t, count = 0) {
  const value = await counted(await project(t, { count }), PULL), { root, onRemote } = value, calls = [], host = { state: 'OPEN' }
  // A push that is no fast-forward fails, forced or not.
  await git(value.remote, 'config', 'receive.denyNonFastForwards', 'true')
  const pr = { open: async (request) => { calls.push(request); return `https://example.invalid/pull/${calls.length}` }, state: async () => host.state && { state: host.state, commit: host.commit, head: host.head } }
  const close = async (tag, work, injected = {}) => {
    const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag }, { pr })
    const head = await work(session.root)
    return { session, head, result: await finalizeIntegration({ targetRoot: session.root, tag }, { pr, ...injected }) }
  }
  const store = async () => (await (await sessionStore(root)).read()).state
  // A commit on land that has the tree of another one, as a squash merge makes it.
  const squash = async (commit, parent) => {
    const made = await git(root, 'commit-tree', `${commit}^{tree}`, '-p', parent, '-m', 'squashed')
    await git(root, 'push', '-q', 'origin', `${made}:refs/heads/delivery`)
    return made
  }
  return { ...value, pr, calls, host, close, store, squash, onRemote }
}
const write = (file, text) => async (root) => { await writeFile(path.join(root, file), text); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', `write ${file}`); return git(root, 'rev-parse', 'HEAD') }

test('land-via pr: a closing opens one pull request and ends; the next one moves it forward with the repairs, without force', async (t) => {
  const { root, calls, close, store, runs, onRemote, pr } = await pulled(t), land = await onRemote('delivery')
  const one = await close('pull0001', write('one.txt', 'one'))
  assert.deepEqual([one.result.reason, one.result.pr, one.result.pullRequest.moved, await onRemote('delivery'), await runs()], ['waiting-pr', 'https://example.invalid/pull/1', false, land, 'B'], JSON.stringify(one.result))
  const { branch, candidate } = one.result.pullRequest, state = await store()
  assert.deepEqual([state.gate, state.pull.branch, await onRemote(branch), await holds(root, await onRemote(NEXT), candidate), calls[0].land], [null, branch, candidate, true, 'delivery'])
  // Finishing again has nothing to check: the pull request holds all of it.
  const again = await finalizeIntegration({ targetRoot: one.session.root, tag: 'pull0001' }, { pr })
  assert.deepEqual([again.reason, again.pr, await runs()], ['waiting-pr', one.result.pr, 'B'], JSON.stringify(again))
  assert.deepEqual((await vibeStatus({ targetRoot: root }, { pr })).attention.map(({ kind, pr: url }) => [kind, url]), [['pull-request-open', one.result.pr]])

  // The next closing fails first, and its repair is on the candidate alone.
  let fail = true
  const failing = async (options, command) => { if (!fail) return runVibeCheck(options, command); fail = false; return { ok: false } }
  const two = await close('pull0002', write('two.txt', 'two'), { check: failing })
  assert.equal(two.result.reason, 'integration-failed', JSON.stringify(two.result))
  await write('fix.txt', 'fix')(two.result.gate.path)
  const moved = await finalizeIntegration({ targetRoot: two.result.gate.path, token: two.result.gate.token, repair: true }, { pr })
  assert.deepEqual([moved.reason, moved.pr, moved.pullRequest.moved, moved.pullRequest.branch, calls.length], ['waiting-pr', one.result.pr, true, branch, 1], JSON.stringify(moved))
  const newer = moved.pullRequest.candidate
  assert.deepEqual([await onRemote(branch), await holds(root, newer, candidate), await holds(root, await onRemote(NEXT), newer)], [newer, true, true])
  // The candidate's own branch and worktree go once the pull request has the commit.
  const { result: third } = await close('pull0007', write('three.txt', 'three'))
  assert.deepEqual([third.pullRequest.moved, await onRemote(third.gate.branch), third.cleanup.kept, third.cleanup.pruned.includes(third.gate.path)], [true, null, [], true], JSON.stringify(third))
  const { pull } = await store()
  assert.deepEqual([pull.heads.length, pull.gate.cohort.map(({ tag }) => tag).sort(), calls.length], [3, ['pull0001', 'pull0002', 'pull0007'], 1])
})

for (const by of ['status', 'the next session']) test(`a merged pull request is recorded by ${by}, and its finished tasks leave unlanded`, async (t) => {
  const { root, host, close, store, onRemote, pr } = await pulled(t, 1)
  const { session, result } = await close('pull0003', async (at) => {
    await archiveTask(at, 'T001'); const head = await write('one.txt', 'one')(at)
    await recordTaskDone(await vibeSession({ targetRoot: at }), { tag: 'pull0003', task: 'T001', commit: head })
    return head
  })
  const unlanded = async () => (await coordView(await vibeSession({ targetRoot: root }))).doc.unlanded.map(({ id }) => id)
  assert.deepEqual([result.reason, await unlanded()], ['waiting-pr', ['T001']], JSON.stringify(result))
  const { candidate, branch } = result.pullRequest, merge = await git(root, 'commit-tree', `${candidate}^{tree}`, '-p', await onRemote('delivery'), '-p', candidate, '-m', 'merged')
  await git(root, 'push', '-q', 'origin', `${merge}:refs/heads/delivery`); Object.assign(host, { state: 'MERGED', commit: merge, head: candidate })
  if (by === 'status') assert.equal((await vibeStatus({ targetRoot: root }, { pr })).attention, undefined)
  else assert.equal(await holds(root, await git((await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'next0001' }, { pr })).root, 'rev-parse', 'HEAD'), merge), true)
  const state = await store(), entry = Object.values(state.participants).find(({ tag }) => tag === 'pull0003')
  assert.deepEqual([state.pull, state.history[0].phase, state.history[0].landed, entry.status, await unlanded(), await onRemote(branch)], [undefined, 'landed', merge, 'landed', [], null])
  assert.equal(await holds(root, await onRemote(NEXT), merge), true)
  if (by !== 'status') return
  const again = await finalizeIntegration({ targetRoot: session.root, tag: 'pull0003' }, { pr })
  assert.deepEqual([again.ok, again.alreadyLanded], [true, true], JSON.stringify(again))
})

for (const how of ['squash', 'squash over planning', 'rebase']) test(`a ${how} merge with the content of the checked commit is recognised without the Git host, and land comes in without a conflict`, async (t) => {
  const { root, temporary, host, calls, close, store, squash, onRemote, runs, pr } = await pulled(t)
  const { result } = await close('pull0004', async (at) => { await write('shared.txt', 'first\n')(at); return write('shared.txt', 'second\n')(at) })
  const { candidate } = result.pullRequest, base = await onRemote('delivery')
  // Newer work on the same lines is merged while the pull request is open.
  const late = await opened(root, 'later004'); const newer = await write('shared.txt', 'third\n')(late.root)
  assert.equal((await vibeIntegration({ targetRoot: late.root, tag: 'later004', step: 'merge' })).ok, true)
  host.state = null
  let onLand
  if (how === 'squash') onLand = await squash(candidate, base)
  else {
    const tree = path.join(temporary, 'land'); await git(root, 'worktree', 'add', '-q', '--detach', tree, base)
    if (how === 'rebase') await write('shared.txt', 'first\n')(tree)
    else { await mkdir(path.join(tree, 'spec/notes'), { recursive: true }); await write('spec/notes/next.md', '# next\n')(tree) }
    onLand = await write('shared.txt', 'second\n')(tree); await git(root, 'push', '-q', 'origin', `${onLand}:refs/heads/delivery`)
  }
  assert.equal(await holds(root, onLand, candidate), false)
  await vibeStatus({ targetRoot: root }, { pr })
  const state = await store(), next = await onRemote(NEXT)
  assert.deepEqual([state.pull, state.history[0].landed, await holds(root, next, onLand), await holds(root, next, newer)], [undefined, onLand, true, true], JSON.stringify(state.pull))
  assert.equal(await git(root, 'show', `${next}:shared.txt`), 'third')
  // Only the newer work is left, and it goes out in a pull request of its own that land can take.
  const rest = await finalizeIntegration({ targetRoot: late.root, tag: 'later004' }, { pr })
  assert.deepEqual([rest.reason, rest.pullRequest.moved, calls.length, await runs()], ['waiting-pr', false, 2, 'BB'], JSON.stringify(rest))
  assert.equal(await holds(root, rest.pullRequest.candidate, onLand), true)
})

test('a pull request closed without a merge leaves its work on the integration branch, and the next closing opens a new one', async (t) => {
  const { root, host, calls, close, store, onRemote, pr } = await pulled(t)
  const { session, head, result } = await close('pull0005', write('one.txt', 'one'))
  host.state = 'CLOSED'
  const { attention } = await vibeStatus({ targetRoot: root }, { pr })
  assert.deepEqual(attention.map(({ kind }) => kind), ['merged-not-landed'])
  const { pull, history } = await store()
  assert.deepEqual([pull, history[0].phase, await holds(root, await onRemote(NEXT), head)], [undefined, 'closed', true])
  host.state = 'OPEN'
  const next = await finalizeIntegration({ targetRoot: session.root, tag: 'pull0005' }, { pr })
  assert.deepEqual([next.reason, next.pr, next.pullRequest.moved, calls.length], ['waiting-pr', 'https://example.invalid/pull/2', false, 2], JSON.stringify(next))
  assert.notEqual(next.pullRequest.branch, result.pullRequest.branch)
  assert.equal(await holds(root, next.pullRequest.candidate, head), true)
})

test('a pull request that cannot be opened keeps the verified candidate, and the next finish opens it without another check', async (t) => {
  const { close, runs, pr } = await pulled(t)
  const { session, result } = await close('pull0006', write('one.txt', 'one'), { pr: { ...pr, open: async () => { throw new Error('host away') } } })
  assert.deepEqual([result.reason, result.error, await runs()], ['waiting-publication', 'host away', 'B'], JSON.stringify(result))
  const next = await finalizeIntegration({ targetRoot: session.root, tag: 'pull0006' }, { pr })
  assert.deepEqual([next.reason, await runs()], ['waiting-pr', 'B'], JSON.stringify(next))
})
