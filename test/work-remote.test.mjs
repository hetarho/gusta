import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, access, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { machines, git, execute } from './helpers/vibe-fixture.mjs'
import { startWork, claimWork, updateWork, submitWork, workBoard } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { readRuntime } from '../src/work-runtime.mjs'
import { publishWork } from '../src/work-remote.mjs'
import { pullWork, mergePlan } from '../src/work-pull.mjs'
import { pruneWork } from '../src/prune.mjs'
import { renderIntake } from '../src/toolkit-doc.mjs'
import { writeKitSecrets } from '../src/toolkit-secrets.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const exists = (file) => access(file).then(() => true, () => false)
// The work copies on the remote (the coordination branches follow their own setting, coord-push, and
// main-next is the integration branch a group starts from).
const heads = async (remote) => (await git(remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/')).split('\n').filter((name) => name && name !== 'main-next' && !name.startsWith('gusta'))
const runtime = (root) => readRuntime(path.join(root, '.git/gusta/v1'))
const unit = async (root, task) => Object.values((await runtime(root)).attempts).find((entry) => entry.taskId === task)
const verify = ['node -e "require(\'fs\').accessSync(\'spec/ssot/ARCH.md\')"']
const plain = (id) => `# ${id} example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/${id}/\n\n## goal\nimplement ${id}\n\n## acceptance\n- [ ] works\n\n## impl notes\n- -\n\n## result\n`

// Two clones of one remote with two independent tasks: the device a group starts on and the one it
// goes on from. Land is never pushed (push: false): only the work copies of SETTINGS session-push go.
async function devices(t, settings = '') {
  const made = await machines(t), { a, b } = made
  await writeFile(path.join(a, 'spec/tasks/T001.first.md'), plain('T001')); await writeFile(path.join(a, 'spec/tasks/T002.second.md'), plain('T002'))
  await writeFile(path.join(a, 'spec/SETTINGS.md'), `# SETTINGS\n- land: main\n- push: false\n${settings}`)
  await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'plan'); await git(a, 'push', '-q', 'origin', 'main'); await git(b, 'pull', '-q')
  return made
}
// A headless worker and reviewer. T001 is finished and committed. T002 leaves half a file uncommitted
// and asks for a planning decision, until the decision is answered (job.directive): then it finishes.
async function adapter(temporary) {
  const script = path.join(temporary, 'adapter.mjs'), config = path.join(temporary, 'adapter.json')
  await writeFile(script, `import fs from 'node:fs'; import {execFileSync} from 'node:child_process';
let input=''; for await(const chunk of process.stdin) input+=chunk;
const job=JSON.parse(input);
if(job.role!=='worker') process.stdout.write(JSON.stringify({verdict:'approved',summary:'reviewed',findings:[]}));
else if(job.taskId==='T002' && !job.directive) {
 fs.writeFileSync('half.txt','half\\n');
 process.stdout.write(JSON.stringify({outcome:'blocked',summary:'needs a decision',decision:{question:'Which store?',options:['file','memory'],recommendation:'file'}}));
} else {
 const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
 fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('- [ ]','- [v]').split('## result')[0]+'## result\\n- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
 fs.mkdirSync('src/'+job.taskId,{recursive:true}); fs.writeFileSync('src/'+job.taskId+'/done.test.js',(job.directive?job.directive.note:'done')+'\\n');
 execFileSync('git',['add','.']);execFileSync('git',['commit','-q','-m','implement '+job.taskId]);
 process.stdout.write(JSON.stringify({outcome:'completed',summary:'done'}));
}`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [script] }))
  return config
}

test('a run that stops with a unit waiting on a decision is on the remote, and another device pulls it, finishes it and hands it back', async (t) => {
  const { a, b, remote, temporary } = await devices(t)
  const config = await adapter(temporary)
  const group = await startWork({ targetRoot: a, name: 'feature', verify })
  const stopped = await runWork({ targetRoot: a, work: 'feature', adapter: config, verify })
  assert.deepEqual([stopped.outcome, stopped.decisions.length, stopped.published.pushed, stopped.published.remote], ['needs-attention', 1, true, 'origin'], JSON.stringify(stopped))
  const waiting = await unit(a, 'T002')
  // The group branch with the integrated unit, the waiting unit's uncommitted file and the record.
  assert.deepEqual(await heads(remote), ['main', 'wip/' + waiting.id.slice(0, 8), 'work-record/feature', 'work/feature'].sort())
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/work/feature'), await git(a, 'rev-parse', 'refs/heads/work/feature'))
  assert.equal(await git(remote, 'show', `refs/heads/wip/${waiting.id.slice(0, 8)}:half.txt`), 'half')
  assert.equal(await git(waiting.workspace, 'status', '--porcelain'), '?? half.txt')
  // What only the first device can use stays on it: no path of that device is in the record.
  const shared = await git(remote, 'show', 'refs/heads/work-record/feature:record.json')
  assert.ok(!shared.includes(temporary)); assert.match(shared, /"question": "Which store\?"/); assert.match(shared, /"outcome": "needs-attention"/)
  // Nothing new since: a second publish pushes nothing.
  assert.deepEqual(await publishWork({ targetRoot: a, work: 'feature' }), { pushed: true, remote: 'origin', refs: [] })

  // The other device is told where the group is, by the command that misses it and by a second start.
  const missed = await execute(process.execPath, [cli, 'work', 'board', '--work', 'feature', '--target', b, '--json']).then(() => null, (error) => JSON.parse(error.stdout))
  assert.match(missed.error, /원격 origin에 있습니다: work pull --work feature/)
  await assert.rejects(startWork({ targetRoot: b, name: 'feature', verify }), /원격 origin에 있습니다\. work pull --work feature/)
  const pulled = await execute(process.execPath, [cli, 'work', 'pull', '--work', 'feature', '--target', b, '--json']).then(({ stdout }) => JSON.parse(stdout))
  assert.deepEqual([pulled.ok, pulled.restored, pulled.built.length, pulled.published.pushed], [true, true, 1, true], JSON.stringify(pulled))
  assert.ok(pulled.path.startsWith(temporary) && !pulled.path.includes('machine a') && pulled.path !== group.path)
  assert.ok(await exists(path.join(pulled.path, 'src/T001/done.test.js')))
  const there = await unit(b, 'T002')
  assert.deepEqual([there.id, there.status, there.decision.question, there.branch], [waiting.id, 'blocked', 'Which store?', waiting.branch])
  assert.ok(there.workspace !== waiting.workspace && !there.workspace.includes('machine a'))
  assert.equal(await git(there.workspace, 'status', '--porcelain'), '?? half.txt')
  assert.deepEqual((await workBoard({ targetRoot: b, work: 'feature' })).summary, (await workBoard({ targetRoot: a, work: 'feature' })).summary)

  // The decision is answered on the second device and its runner finishes the unit there.
  await updateWork({ targetRoot: b, attempt: there.id, status: 'doing', note: 'file store' })
  const finished = await runWork({ targetRoot: b, work: 'feature', adapter: config, verify })
  assert.deepEqual([finished.outcome, finished.published.pushed], ['completed', true], JSON.stringify(finished))
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/work/feature'), await git(b, 'rev-parse', 'refs/heads/work/feature'))
  assert.equal(await git(remote, 'show', 'refs/heads/work/feature:src/T002/done.test.js'), 'file store')
  assert.equal(await git(remote, 'show', 'refs/heads/work/feature:half.txt'), 'half')
  // The unit's branch and snapshot were removed there once integrated: their remote copies went too.
  assert.deepEqual(await heads(remote), ['main', 'work-record/feature', 'work/feature'])

  // Back on the first device: its run is refused until it has what the other device did.
  await assert.rejects(runWork({ targetRoot: a, work: 'feature', adapter: config, verify }), /다른 기기가 진행했습니다\. work pull --work feature/)
  assert.deepEqual(await publishWork({ targetRoot: a, work: 'feature' }).then(({ pushed, reason, next }) => [pushed, reason, next]), [false, 'remote-ahead', 'work pull --work feature'])
  const back = await pullWork({ targetRoot: a, work: 'feature' })
  assert.deepEqual([back.ok, back.restored, back.taken, back.built, back.published.pushed], [true, false, [waiting.id], [], true], JSON.stringify(back))
  assert.equal(await git(a, 'rev-parse', 'refs/heads/work/feature'), await git(b, 'rev-parse', 'refs/heads/work/feature'))
  assert.deepEqual([(await unit(a, 'T002')).status, (await unit(a, 'T002')).workspace, await git(waiting.workspace, 'status', '--porcelain')], ['integrated', waiting.workspace, ''])
  assert.deepEqual((await workBoard({ targetRoot: a, work: 'feature' })).summary, { total: 2, completed: 2, remaining: 0, running: 0, review: 0, blocked: 0, unassigned: 0 })

  // The group ends where its branch is merged: the remote copy goes with the local one, the group
  // branch only once the remote's base holds it.
  await git(a, 'merge', '-q', '--no-edit', 'work/feature')
  const swept = await pruneWork({ targetRoot: a, groups: true })
  assert.ok(swept.pruned.includes('work/feature') && swept.pruned.includes('origin/work-record/feature'), JSON.stringify(swept))
  assert.deepEqual(await heads(remote), ['main', 'work/feature'])
  assert.match(swept.kept.find((entry) => entry.work === 'feature').reason, /origin\/work\/feature: 원격의 기준 브랜치에 아직 합쳐지지 않아/)
  await git(a, 'push', '-q', 'origin', 'main')
  assert.ok((await pruneWork({ targetRoot: a, groups: true })).pruned.includes('origin/work/feature'))
  assert.deepEqual(await heads(remote), ['main'])
  assert.equal(await git(a, 'for-each-ref', 'refs/gusta/work-records/'), '')
  await assert.rejects(pullWork({ targetRoot: b, work: 'feature' }), /다른 기기에서 끝났습니다.*vibe prune --work feature/)
})

test('SETTINGS session-push false keeps the group on this device and the run says so', async (t) => {
  const { a, remote, temporary } = await devices(t, '- session-push: false\n')
  await startWork({ targetRoot: a, name: 'local', verify })
  const stopped = await runWork({ targetRoot: a, work: 'local', adapter: await adapter(temporary), verify })
  assert.deepEqual(stopped.published, { pushed: false, reason: 'push-disabled', remote: 'origin' })
  assert.deepEqual(await heads(remote), ['main'])
})

test('a submission through the CLI reaches the remote, and units changed apart on two devices are named instead of overwritten', async (t) => {
  const { a, b, remote } = await devices(t)
  await startWork({ targetRoot: a, name: 'apart', verify })
  const attempt = await claimWork({ targetRoot: a, work: 'apart', task: 'T001' })
  const implement = async (workspace, text) => {
    const file = path.join(workspace, 'spec/tasks/T001.first.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('- [ ]', '- [v]').split('## result')[0] + '## result\n- outcome: implemented\n- at: -\n- verified: fixture\n- limits: -\n')
    await writeFile(path.join(workspace, 'one.txt'), text)
    await git(workspace, 'add', '-A'); await git(workspace, 'commit', '-q', '-m', text)
  }
  await writeFile(path.join(attempt.workspace, 'one.txt'), 'first\n'); await git(attempt.workspace, 'add', '-A'); await git(attempt.workspace, 'commit', '-q', '-m', 'first')
  // A stopped session that ran no work command of its own: publish by hand.
  const first = await execute(process.execPath, [cli, 'work', 'publish', '--work', 'apart', '--target', a, '--json']).then(({ stdout }) => JSON.parse(stdout))
  assert.deepEqual([first.ok, first.published.refs.sort()], [true, [attempt.branch, 'work-record/apart', 'work/apart'].sort()])
  const pulled = await pullWork({ targetRoot: b, work: 'apart' })
  assert.equal(await readFile(path.join(pulled.built[0].workspace, 'one.txt'), 'utf8'), 'first\n')

  await implement(pulled.built[0].workspace, 'from b\n')
  const submitted = await execute(process.execPath, [cli, 'work', 'submit', '--attempt', attempt.id, '--target', b, '--json']).then(({ stdout }) => JSON.parse(stdout))
  assert.deepEqual([submitted.status, submitted.published.pushed], ['ready', true], JSON.stringify(submitted))
  assert.equal(await git(remote, 'rev-parse', `refs/heads/${attempt.branch}`), await git(pulled.built[0].workspace, 'rev-parse', 'HEAD'))

  await implement(attempt.workspace, 'from a\n')
  const mine = await submitWork({ targetRoot: a, attempt: attempt.id })
  assert.equal(mine.status, 'ready')
  const refused = await publishWork({ targetRoot: a, work: 'apart' })
  assert.deepEqual(refused, { pushed: false, reason: 'remote-ahead', remote: 'origin', refs: ['work-record/apart', attempt.branch], next: 'work pull --work apart' })
  assert.equal(await git(remote, 'show', `refs/heads/${attempt.branch}:one.txt`), 'from b')
  await assert.rejects(pullWork({ targetRoot: a, work: 'apart' }), (error) => { assert.match(error.message, new RegExp(`갈라졌습니다: T001 \\(${attempt.id.slice(0, 8)}\\).*아무것도 바꾸지 않았습니다`)); return true })
  assert.equal(await readFile(path.join(attempt.workspace, 'one.txt'), 'utf8'), 'from a\n')
  assert.equal((await unit(a, 'T001')).verifiedCommit, mine.verifiedCommit)
})

test('a snapshot holding a kit secret is never pushed, and neither is a branch SETTINGS keeps for landing or planning', async (t) => {
  const { a, remote, temporary } = await devices(t)
  const value = 'fixture-secret-0123456789-abcdef'
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  t.after(() => { delete process.env.GUSTA_SECRETS_HOME })
  await startWork({ targetRoot: a, name: 'held', verify })
  const attempt = await claimWork({ targetRoot: a, work: 'held', task: 'T001' })
  await mkdir(path.join(attempt.workspace, 'spec/kits/sample'), { recursive: true })
  await writeFile(path.join(attempt.workspace, 'spec/kits/sample/INTAKE.md'), renderIntake({ name: 'sample', version: '1.0.0', answers: [], secrets: [{ id: 'api', env: 'SAMPLE_API_KEY', state: 'provided', spendCap: null }] }))
  await git(attempt.workspace, 'add', '-A'); await git(attempt.workspace, 'commit', '-q', '-m', 'kit intake')
  await git(a, 'merge', '-q', '--no-edit', attempt.branch)
  await writeKitSecrets(a, 'sample', { SAMPLE_API_KEY: value })
  await writeFile(path.join(attempt.workspace, 'request.json'), JSON.stringify({ key: value }))
  const refused = await publishWork({ targetRoot: a, work: 'held' })
  assert.deepEqual(refused, { pushed: false, reason: 'secret-leak', remote: 'origin', ref: `wip/${attempt.id.slice(0, 8)}` })
  assert.deepEqual(await heads(remote), ['main'])
  // The value is taken out of the file: the next snapshot does not carry the one that held it.
  await writeFile(path.join(attempt.workspace, 'request.json'), JSON.stringify({ key: '$SAMPLE_API_KEY' }))
  assert.equal((await publishWork({ targetRoot: a, work: 'held' })).pushed, true)
  assert.deepEqual(await heads(remote), [attempt.branch, `wip/${attempt.id.slice(0, 8)}`, 'work-record/held', 'work/held'].concat('main').sort())
  assert.ok(!(await git(remote, 'log', '--all', '-p', '--text', '--format=%H %B')).includes(value))

  // A group branch that SETTINGS now names as the plan branch is not a work copy.
  await writeFile(path.join(attempt.workspace, 'more.txt'), 'more\n'); await git(attempt.workspace, 'add', '-A'); await git(attempt.workspace, 'commit', '-q', '-m', 'more')
  await writeFile(path.join(a, 'spec/SETTINGS.md'), `# SETTINGS\n- land: main\n- push: false\n- plan: ${attempt.branch}\n`)
  assert.deepEqual(await publishWork({ targetRoot: a, work: 'held' }), { pushed: false, reason: 'not-a-session-branch', remote: 'origin', branch: attempt.branch })
  assert.notEqual(await git(remote, 'rev-parse', `refs/heads/${attempt.branch}`), await git(attempt.workspace, 'rev-parse', 'HEAD'))
})

test('merging two devices: each unit follows the side that changed it, a released side gives way, and both changing one is apart', () => {
  const attempt = (status, extra = {}) => ({ id: 'x', taskId: 'T001', status, ...extra })
  const record = (attempts, group = {}, history = []) => ({ group: { id: 'g', limits: { workers: 4 }, ...group }, attempts, history })
  const base = record({ one: attempt('doing'), two: attempt('doing'), three: attempt('doing'), four: attempt('doing') }, {}, [{ at: '2026-01-01T00:00:00.000Z', type: 'group', group: 'g', status: 'active' }])
  const mine = record({ one: attempt('doing'), two: attempt('ready'), three: attempt('released'), four: attempt('ready') }, { limits: { workers: 2 }, lastRun: { stoppedAt: '2026-01-02T00:00:00.000Z', outcome: 'needs-attention' } },
    [...base.history, { at: '2026-01-02T00:00:00.000Z', type: 'attempt', attemptId: 'two', status: 'ready' }])
  const theirs = record({ one: attempt('integrated'), two: attempt('doing'), three: attempt('ready'), four: attempt('blocked'), five: attempt('doing') }, { lastRun: { stoppedAt: '2026-01-03T00:00:00.000Z', outcome: 'completed' } },
    [...base.history, { at: '2026-01-01T12:00:00.000Z', type: 'attempt', attemptId: 'one', status: 'integrated' }])
  const plan = mergePlan(base, mine, theirs)
  assert.deepEqual(plan.taken, ['one', 'three', 'five'])
  assert.deepEqual(plan.apart, ['T001 (four)'])
  assert.deepEqual([plan.group.limits, plan.group.lastRun.outcome], [{ workers: 2 }, 'completed'])
  assert.deepEqual(plan.history.map((entry) => entry.attemptId ?? 'g'), ['g', 'one', 'two'])
  assert.deepEqual(mergePlan(base, record(base.attempts, { limits: { workers: 2 } }), record(base.attempts, { limits: { workers: 8 } })).apart, ['group limits'])
})
