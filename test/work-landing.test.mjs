import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { vibePush } from './helpers/unit-policy.mjs'
import { promisify } from 'node:util'
import { startWork, claimWork, claimNextWork, submitWork, integrateWork, releaseWork, workBoard, workBrief, updateWork, syncWork } from '../src/work-groups.mjs'
import { finishWork } from './helpers/group-unit-policy.mjs'
import { nextWork } from '../src/work-wait.mjs'
import { claimReview, finishReview, resumeWork } from '../src/work-review.mjs'
import { inspectWork } from '../src/work-status.mjs'
import { vibeStatus, vibeClaim } from '../src/vibe.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { readSessions } from '../src/coord-doc.mjs'

const execute = promisify(execFile)
const git = (cwd, ...args) => execute('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const commit = async (cwd, message = 'change') => {
  await git(cwd, 'add', '-A')
  await git(cwd, 'commit', '-q', '-m', message)
  return (await git(cwd, 'rev-parse', 'HEAD')).stdout.trim()
}
const always = 'node -e "0"'

const taskFile = (id, { dep = '-', touches = '-', explore = '', acceptance = '- [ ] result exists' } = {}) =>
  `# ${id} example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:${dep} | touches:${touches}${explore ? ` | explore:${explore}` : ''}\n\n## goal\nimplement ${id}\n\n## acceptance\n${acceptance}\n\n## impl notes\n- keep contracts\n\n## result\n`

// tasks: [{ id, title, ...taskFile options }]
async function fixture(t, tasks) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-landing-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'repo')
  await mkdir(path.join(root, 'spec/tasks'), { recursive: true })
  await mkdir(path.join(root, 'spec/ssot'), { recursive: true })
  await git(temporary, 'init', '-q', '-b', 'trunk', root)
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', path.join(temporary, 'no-hooks')]]) await git(root, 'config', key, value)
  const rows = tasks.map((task) => `| ${task.id} | ${task.title} | ARCH | ${task.dep ?? '-'} | todo |`).join('\n')
  await writeFile(path.join(root, 'spec/FORMAT.md'), '# FORMAT\n')
  await writeFile(path.join(root, 'spec/STATE.md'), `# STATE\n\n## cfg\n- level: expert\n- lang: ko\n- docs: en\n- push: trunk\n\n## ssot\n| id | rev | tasked | pending | [?] |\n|---|---|---|---|---|\n| ARCH | 1 | 1 | - | 0 |\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n${rows}\n\n## next\n- gusta-implement-task\n\n## log\n- 261012 gusta-create-task ARCH\n`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH architecture\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] runtime: node\n  - only LTS releases\n- ARCH-2 [o] tests: node --test\n\n## chg\n- r1 260924 initial\n')
  for (const task of tasks) await writeFile(path.join(root, `spec/tasks/${task.id}.${task.title}.md`), taskFile(task.id, task))
  await commit(root, 'spec')
  return { temporary, root, targetRoot: root }
}

async function implement(attempt, files = { 'one.txt': 'result\n' }) {
  const name = (await execute('ls', [path.join(attempt.workspace, 'spec/tasks')], { encoding: 'utf8' })).stdout.split('\n').find((entry) => entry.startsWith(`${attempt.taskId}.`))
  const file = path.join(attempt.workspace, 'spec/tasks', name)
  const content = await readFile(file, 'utf8')
  if (!content.includes('- outcome:')) await writeFile(file, content.replaceAll('- [ ]', '- [v]') + '- outcome: implemented\n- at: -\n- verified: pending submit\n- limits: -\n')
  for (const [relative, value] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(attempt.workspace, relative)), { recursive: true })
    await writeFile(path.join(attempt.workspace, relative), value)
  }
  return commit(attempt.workspace, `implement ${attempt.taskId}`)
}

async function approve(setup, attempt) {
  const review = await claimReview({ ...setup, work: attempt.group, attempt: attempt.id, owner: 'reviewer' })
  assert.ok(review.id, JSON.stringify(review))
  return finishReview({ ...setup, review: review.id, result: { verdict: 'approved', summary: 'reviewed', findings: [] } })
}

test('explore 태스크와 그 후속은 배정하지 않고, 묶음은 그 둘을 남긴 채 main-session으로 끝난다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'calibrate', explore: '2h', acceptance: '- [ ] bands measured\n- [ ] exit: record the table and finish' }, { id: 'T003', title: 'after', dep: 'T002' }])
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  await assert.rejects(claimWork({ ...setup, work: group.id, task: 'T002' }), /explore 태스크와 그 후속/)
  const first = await claimNextWork({ ...setup, work: group.id, owner: 'a' })
  assert.equal(first.taskId, 'T001')
  assert.equal((await claimNextWork({ ...setup, work: group.id, owner: 'b' })).reason, 'no-eligible-task')
  const board = await workBoard({ ...setup, work: group.id })
  assert.deepEqual(board.tasks.filter((task) => task.mainSession).map((task) => task.id), ['T002', 'T003'])
  await implement(first)
  await submitWork({ ...setup, attempt: first.id })
  await approve(setup, first)
  await integrateWork({ ...setup, attempt: first.id })
  const next = await nextWork({ ...setup, work: group.id, owner: 'a' })
  assert.equal(next.action, 'main-session')
  assert.deepEqual(next.tasks, ['T002', 'T003'])
  const finished = await finishWork({ ...setup, work: group.id, verify: [always] })
  assert.ok(finished.verified.commit)
})

test('단위는 소유 작업 브랜치로만 발행하고 그 원격 변경을 합치며 land는 보존한다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }])
  const remote = path.join(setup.temporary, 'remote.git')
  await execute('git', ['init', '-q', '--bare', '-b', 'trunk', remote])
  await git(setup.root, 'remote', 'add', 'origin', remote)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  const landBase = (await git(setup.root, 'rev-parse', 'HEAD')).stdout.trim()
  const group = await startWork({ ...setup, name: 'feature', verify: [always], push: 'trunk' })
  assert.equal(group.push, 'trunk')
  const first = await claimWork({ ...setup, work: group.id, task: 'T001' })
  await implement(first)
  await submitWork({ ...setup, attempt: first.id })
  await approve(setup, first)
  const landed = await integrateWork({ ...setup, attempt: first.id })
  assert.equal(landed.pushed.error, undefined)
  assert.equal(landed.pushed.branch, group.branch)
  assert.equal(landed.pushed.requestedTarget, 'trunk')
  assert.equal((await execute('git', ['--git-dir', remote, 'rev-parse', group.branch], { encoding: 'utf8' })).stdout.trim(), landed.integratedCommit)
  assert.equal((await execute('git', ['--git-dir', remote, 'rev-parse', 'trunk'], { encoding: 'utf8' })).stdout.trim(), landBase)
  // Publishing a working branch is not landing: the task remains held for the shared candidate.
  const shared = async () => readSessions((await execute('git', ['--git-dir', remote, 'show', 'gusta:SESSIONS.md'], { encoding: 'utf8' })).stdout)
  assert.deepEqual([landed.coordination.landed ?? [], landed.coordination.unlanded, (await shared()).unlanded.map((entry) => entry.id)], [[], ['T001'], ['T001']])
  // Another machine advances this working branch and logs it in STATE.
  const other = path.join(setup.temporary, 'other')
  await execute('git', ['clone', '-q', remote, other])
  for (const [key, value] of [['user.name', 'Other'], ['user.email', 'other@example.com'], ['commit.gpgsign', 'false']]) await git(other, 'config', key, value)
  await git(other, 'switch', '-q', '-c', 'colleague', `origin/${group.branch}`)
  await writeFile(path.join(other, 'elsewhere.txt'), 'from the other machine\n')
  const state = path.join(other, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('## log\n', '## log\n- 261013 other machine: hotfix\n'))
  await commit(other, 'hotfix elsewhere')
  await git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${group.branch}`)
  // The local group checkpoint now diverges from its remote branch: refusal is recorded.
  const saved = await syncWork({ ...setup, work: group.id })
  assert.match(saved.pushed.error, /rejected|fetch first|non-fast-forward/)
  assert.equal(saved.coordination, undefined)
  const second = await claimWork({ ...setup, work: group.id, task: 'T002' })
  await implement(second, { 'two.txt': 'second\n' })
  await submitWork({ ...setup, attempt: second.id })
  await approve(setup, second)
  const both = await integrateWork({ ...setup, attempt: second.id, verify: ['node -e "require(\'fs\').accessSync(\'elsewhere.txt\')"'] })
  assert.equal(both.pushed.error, undefined)
  const working = (await execute('git', ['--git-dir', remote, 'show', `${group.branch}:spec/STATE.md`], { encoding: 'utf8' })).stdout
  assert.match(working, /- 261013 other machine: hotfix/)
  // Integration logs on the coordination branch (published with the event), never in STATE.
  assert.doesNotMatch(working, /integrated/)
  const after = await shared()
  assert.deepEqual([after.log.map((line) => line.replace(/^- \d{6} /, '')), after.unlanded.map((entry) => entry.id).sort(), both.coordination.landed ?? []], [['T002 integrated', 'T001 integrated'], ['T001', 'T002'], []])
  assert.equal((await execute('git', ['--git-dir', remote, 'show', `${group.branch}:elsewhere.txt`], { encoding: 'utf8' })).stdout, 'from the other machine\n')
  assert.equal((await execute('git', ['--git-dir', remote, 'rev-parse', 'trunk'], { encoding: 'utf8' })).stdout.trim(), landBase)
  assert.equal((await git(setup.root, 'rev-parse', 'HEAD')).stdout.trim(), landBase)
})

test('risky 정책: touches 안의 작은 변경에 테스트가 있으면 정책 승인, 아니면 리뷰로 간다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first', touches: 'src/' }, { id: 'T002', title: 'second', touches: 'lib/' }])
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  const safe = await claimWork({ ...setup, work: group.id, task: 'T001' })
  await implement(safe, { 'src/sum.js': 'module.exports = (a, b) => a + b\n', 'src/sum.test.js': "require('assert').equal(require('./sum')(1, 2), 3)\n" })
  const approved = await submitWork({ ...setup, attempt: safe.id })
  assert.equal(approved.status, 'approved')
  assert.equal(approved.review.owner, 'policy')
  assert.equal(approved.risk.risky, false)
  const risky = await claimWork({ ...setup, work: group.id, task: 'T002' })
  await implement(risky, { 'lib/a.js': 'x\n', 'outside.txt': 'y\n' })
  const ready = await submitWork({ ...setup, attempt: risky.id })
  assert.equal(ready.status, 'ready')
  assert.deepEqual(ready.risk.reasons, ['outside touches: outside.txt', 'no test file changed'])
  const all = await startWork({ ...setup, name: 'strict', verify: [always], review: 'all' })
  assert.equal(all.review, 'all')
})

test('재제출은 고친 커밋부터의 변경만 GUSTA_DIFF_BASE로 넘기고, 같은 트리의 검사는 다시 돌리지 않는다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }])
  const record = path.join(setup.temporary, 'bases.txt')
  const taskVerify = `node -e "require('fs').appendFileSync('${record}', process.env.GUSTA_DIFF_BASE + '\\n')"`
  const counted = path.join(setup.temporary, 'runs.txt')
  const plain = `node -e "require('fs').appendFileSync('${counted}', 'x')"`
  const group = await startWork({ ...setup, name: 'feature', verify: [always], taskVerify: [taskVerify, plain] })
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const firstCommit = await implement(attempt)
  await submitWork({ ...setup, attempt: attempt.id })
  // The same commit submitted again: the plain check passed on this tree already.
  await updateWork({ ...setup, attempt: attempt.id, status: 'doing' })
  const again = await submitWork({ ...setup, attempt: attempt.id })
  assert.equal((await readFile(counted, 'utf8')).length, 1)
  assert.ok(again.verification.find((entry) => entry.command === plain).cached)
  const review = await claimReview({ ...setup, work: group.id, owner: 'reviewer' })
  await finishReview({ ...setup, review: review.id, result: { verdict: 'changes_requested', summary: 'fix', findings: [{ priority: 'P2', where: 'one.txt', message: 'wrong' }] } })
  await resumeWork({ ...setup, work: group.id, owner: 'worker' })
  await implement(attempt, { 'one.txt': 'fixed\n' })
  await submitWork({ ...setup, attempt: attempt.id })
  const bases = (await readFile(record, 'utf8')).trim().split('\n')
  assert.equal(bases.at(-1), firstCommit)
  assert.notEqual(bases[0], firstCommit)
})

test('work brief는 단위의 태스크, 인용한 결정 블록, 저장된 검증 명령을 준다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }])
  const group = await startWork({ ...setup, name: 'feature', verify: ['npm test'], taskVerify: ['npm run lint'] })
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const brief = await workBrief({ ...setup, attempt: attempt.id })
  assert.equal(brief.tasks.length, 1)
  assert.match(brief.tasks[0].content, /## result/)
  // pre-0.7 fields keep their meaning; each decision now also says why and where it came from
  assert.deepEqual(brief.decisions[0], { ...brief.decisions[0], id: 'ARCH-1', text: '- ARCH-1 [o] runtime: node\n  - only LTS releases' })
  assert.deepEqual(brief.decisions.map((entry) => [entry.id, entry.via[0].kind]), [['ARCH-1', 'cited'], ['ARCH-2', 'always']])
  assert.deepEqual(brief.verify, { stage: 'undeclared', task: ['npm run lint'], unit: ['npm test'] })
  assert.equal(brief.taskId, 'T001')
  assert.deepEqual([brief.source.kind, brief.source.commit, brief.complete], ['commit', brief.commit, true])
  assert.equal(brief.domains[0].path, 'spec/ssot/ARCH.md')
})

test('통합된 단위의 태스크는 다른 checkout에서 unlanded로 잡혀 있고, 묶음이 land에 반영되면 풀린다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }])
  // A migrated project: STATE keeps no log, SETTINGS names the land branch (nothing is pushed).
  const stateFile = path.join(setup.root, 'spec/STATE.md')
  await writeFile(stateFile, (await readFile(stateFile, 'utf8')).replace('- push: trunk\n', '').replace(/\n## log\n[\s\S]*$/, ''))
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: trunk\n- push: false\n')
  await commit(setup.root, 'migrated state and settings')
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  const deliver = async (id, file) => {
    const attempt = await claimWork({ ...setup, work: group.id, task: id })
    await implement(attempt, { [file]: `${id}\n` })
    await submitWork({ ...setup, attempt: attempt.id })
    await approve(setup, attempt)
    return { attempt, integrated: await integrateWork({ ...setup, attempt: attempt.id }) }
  }
  const first = await deliver('T001', 'one.txt')
  assert.deepEqual([first.integrated.coordination.error, first.integrated.coordination.unlanded, first.integrated.coordination.branch], [undefined, ['T001'], 'gusta'])
  // The main checkout (the land branch) still lists T001 todo. A session there sees it held, cannot
  // claim it, and is offered the task the group has not finished.
  const held = async () => { const status = await vibeStatus({ targetRoot: setup.root, tag: 'zz99', fetch: false }); return [status.held.map((entry) => `${entry.id} ${entry.tag} ${entry.reason}`), status.runnable, status.unlanded.map((row) => `${row.id} ${row.branch}`)] }
  assert.deepEqual(await held(), [['T001 work unlanded'], ['T002'], ['T001 work/feature']])
  await assert.rejects(vibeClaim({ targetRoot: setup.root, tag: 'zz99', mode: 'pair', task: 'T001' }), (error) => error.name === 'ClaimError' && error.reason === 'unlanded' && error.owner === 'work')
  // Integration left STATE without a log; the line is the coordination branch's.
  assert.doesNotMatch(await readFile(path.join(group.path, 'spec/STATE.md'), 'utf8'), /^## (log|inbox|active)\b/m)
  const doc = async () => readSessions((await git(setup.root, 'show', 'gusta:SESSIONS.md')).stdout)
  assert.deepEqual((await doc()).log.map((line) => line.replace(/^- \d{6} /, '')), ['T001 integrated'])
  // Workers and reviewers never write the coordination branch; the record came from the planning checkout.
  const second = await claimWork({ ...setup, work: group.id, task: 'T002' })
  await assert.rejects(vibeInbox({ targetRoot: second.workspace, step: 'add', kind: 'parked', ref: ['T002'], text: 'from a worker' }), /워커·리뷰어 checkout/)
  // What the coordinator leaves in the inbox about a unit reaches its brief, with the branch named as the origin.
  await vibeInbox({ targetRoot: group.path, step: 'add', kind: 'decided', ref: ['T002'], text: 'keep the old name (alt: rename)' })
  const brief = await workBrief({ ...setup, attempt: second.id })
  assert.deepEqual([brief.inbox.map((line) => line.replace(/^- \d{6} /, '')), brief.source.kind, brief.source.inbox.branch, brief.source.inbox.commit], [['decided T002: keep the old name (alt: rename)'], 'commit', 'gusta', (await git(setup.root, 'rev-parse', 'gusta')).stdout.trim()])
  await implement(second, { 'two.txt': 'T002\n' })
  await submitWork({ ...setup, attempt: second.id })
  await approve(setup, second)
  // The gate may run from any checkout — a worker's here: the coordination write is still the planning checkout's.
  const both = await integrateWork({ ...setup, targetRoot: second.workspace, attempt: second.id })
  assert.deepEqual([both.coordination.error, both.coordination.unlanded], [undefined, ['T002']])
  assert.deepEqual(await held(), [['T001 work unlanded', 'T002 work unlanded'], [], ['T001 work/feature', 'T002 work/feature']])
  // The coordinator lands the group from its planning checkout: both tasks leave unlanded.
  const finished = await finishWork({ ...setup, work: group.id, verify: [always] })
  const landed = await vibePush({ targetRoot: group.path, verifiedCommit: finished.verified.commit })
  assert.deepEqual([landed.mode, landed.target, landed.coordination.landed], ['local', 'trunk', ['T001', 'T002']])
  assert.deepEqual(await held(), [[], [], []])
  assert.deepEqual((await doc()).unlanded, [])
  assert.deepEqual((await git(setup.root, 'ls-tree', '--name-only', 'trunk:spec/tasks/done')).stdout.trim().split('\n'), ['T001.first.md', 'T002.second.md'])
})

test('조정 브랜치를 쓸 수 없어도 통합과 브리핑은 끝나고, 사유만 결과에 싣는다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }])
  // A code branch that happens to carry the coordination branch's name: never read, written or overwritten.
  await git(setup.root, 'branch', 'gusta')
  const code = (await git(setup.root, 'rev-parse', 'gusta')).stdout.trim()
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const brief = await workBrief({ ...setup, attempt: attempt.id })
  assert.deepEqual([brief.complete, brief.source.inbox, brief.issues.map((entry) => `${entry.level} ${entry.code}`)], [true, undefined, ['warn inbox-unavailable']])
  await implement(attempt)
  await submitWork({ ...setup, attempt: attempt.id })
  await approve(setup, attempt)
  const integrated = await integrateWork({ ...setup, attempt: attempt.id })
  assert.equal(integrated.status, 'integrated')
  assert.match(integrated.coordination.error, /다른 용도로 있습니다/)
  assert.equal((await git(setup.root, 'rev-parse', 'gusta')).stdout.trim(), code)
  assert.equal((await nextWork({ ...setup, work: group.id, owner: 'a' })).action, 'complete')
})

test('발행 브랜치가 그룹이 아카이브한 태스크를 열린 채 실어 와도 통합은 아카이브만 남긴다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }])
  const remote = path.join(setup.temporary, 'remote.git')
  await execute('git', ['init', '-q', '--bare', '-b', 'trunk', remote])
  await git(setup.root, 'remote', 'add', 'origin', remote)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  const group = await startWork({ ...setup, name: 'feature', verify: [always], push: 'trunk' })
  const first = await claimWork({ ...setup, work: group.id, task: 'T001' })
  await implement(first)
  await submitWork({ ...setup, attempt: first.id })
  await approve(setup, first)
  const archived = (await integrateWork({ ...setup, attempt: first.id })).integratedCommit
  // Planning published from before the work was done replaces the push branch: T001 is open there.
  const other = path.join(setup.temporary, 'other')
  await execute('git', ['clone', '-q', remote, other])
  for (const [key, value] of [['user.name', 'Other'], ['user.email', 'other@example.com'], ['commit.gpgsign', 'false']]) await git(other, 'config', key, value)
  const open = path.join(other, 'spec/tasks/T001.first.md')
  await writeFile(open, (await readFile(open, 'utf8')).replace('- keep contracts\n', '- keep contracts\n- published again\n'))
  await commit(other, 'planning published again')
  await git(other, 'push', '-q', 'origin', `+HEAD:refs/heads/${group.branch}`)
  const second = await claimWork({ ...setup, work: group.id, task: 'T002' })
  await implement(second, { 'two.txt': 'second\n' })
  await submitWork({ ...setup, attempt: second.id })
  await approve(setup, second)
  const both = await integrateWork({ ...setup, attempt: second.id })
  assert.equal(both.status, 'integrated')
  const tree = async (ref, ...args) => (await git(setup.root, ...args, ref)).stdout
  assert.deepEqual((await tree(both.integratedCommit, 'ls-tree', '-r', '--name-only')).split('\n').filter((file) => file.startsWith('spec/tasks/')),
    ['spec/tasks/done/T001.first.md', 'spec/tasks/done/T002.second.md'])
  assert.equal(await tree(`${both.integratedCommit}:spec/tasks/done/T001.first.md`, 'show'), await tree(`${archived}:spec/tasks/done/T001.first.md`, 'show'))
  assert.doesNotMatch(await tree(`${both.integratedCommit}:spec/STATE.md`, 'show'), /^\| T001 \|/m)
})

test('발행 브랜치와 실제로 충돌하면 통합은 거절하고 기획 공간은 그대로다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }])
  const remote = path.join(setup.temporary, 'remote.git')
  await execute('git', ['init', '-q', '--bare', '-b', 'trunk', remote])
  await git(setup.root, 'remote', 'add', 'origin', remote)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  const group = await startWork({ ...setup, name: 'feature', verify: [always], push: 'trunk' })
  const first = await claimWork({ ...setup, work: group.id, task: 'T001' })
  await implement(first)
  await submitWork({ ...setup, attempt: first.id })
  await approve(setup, first)
  await integrateWork({ ...setup, attempt: first.id })
  // The push branch is replaced from the old base and adds the same file the group now holds.
  const other = path.join(setup.temporary, 'other')
  await execute('git', ['clone', '-q', remote, other])
  for (const [key, value] of [['user.name', 'Other'], ['user.email', 'other@example.com'], ['commit.gpgsign', 'false']]) await git(other, 'config', key, value)
  await writeFile(path.join(other, 'one.txt'), 'other\n')
  await commit(other, 'other result')
  await git(other, 'push', '-q', 'origin', `+HEAD:refs/heads/${group.branch}`)
  const second = await claimWork({ ...setup, work: group.id, task: 'T002' })
  await implement(second, { 'two.txt': 'second\n' })
  await submitWork({ ...setup, attempt: second.id })
  await approve(setup, second)
  const head = (await git(group.path, 'rev-parse', 'HEAD')).stdout.trim()
  await assert.rejects(integrateWork({ ...setup, attempt: second.id }), (error) => error.details.some((line) => /합치다 충돌했습니다/.test(line)))
  assert.equal((await git(group.path, 'rev-parse', 'HEAD')).stdout.trim(), head)
  assert.equal((await git(group.path, 'status', '--porcelain', '--untracked-files=no')).stdout, '')
})

test('같은 파일을 쓴 두 단위: 둘째의 통합 거절과 자동 수정 요청이 충돌 파일을 말한다', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }])
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  const first = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const second = await claimWork({ ...setup, work: group.id, task: 'T002' })
  for (const [attempt, text] of [[first, 'first\n'], [second, 'second\n']]) {
    await implement(attempt, { 'shared.txt': text })
    await submitWork({ ...setup, attempt: attempt.id })
  }
  await approve(setup, first)
  await integrateWork({ ...setup, attempt: first.id })
  await approve(setup, second)
  const head = (await git(group.path, 'rev-parse', 'HEAD')).stdout.trim()
  const named = (error) => error.details.includes('충돌 파일: shared.txt') && error.details.some((line) => /합치지 못했습니다.*merge해 해결/.test(line))
  await assert.rejects(integrateWork({ ...setup, attempt: second.id }), named)
  await assert.rejects(integrateWork({ ...setup, attempt: second.id, autoCorrect: true }), named)
  const after = (await inspectWork(setup)).attempts.find((entry) => entry.id === second.id)
  assert.equal(after.status, 'changes_requested')
  assert.match(after.review.findings[0].message, /충돌 파일: shared\.txt/)
  assert.equal((await git(group.path, 'rev-parse', 'HEAD')).stdout.trim(), head)
})

// A group published on a remote, whose branch another device moved on: it finished `ids` there.
async function finishedElsewhere(t, tasks, ids, plan = async () => {}) {
  const setup = await fixture(t, tasks)
  const remote = path.join(setup.temporary, 'remote.git')
  await execute('git', ['init', '-q', '--bare', '-b', 'trunk', remote])
  await git(setup.root, 'remote', 'add', 'origin', remote)
  await git(setup.root, 'push', '-q', 'origin', 'trunk')
  const group = await startWork({ ...setup, name: 'feature', verify: [always], push: 'trunk' })
  await plan(group)
  const other = path.join(setup.temporary, 'other')
  await execute('git', ['clone', '-q', remote, other])
  for (const [key, value] of [['user.name', 'Other'], ['user.email', 'other@example.com'], ['commit.gpgsign', 'false']]) await git(other, 'config', key, value)
  await mkdir(path.join(other, 'spec/tasks/done'))
  const state = path.join(other, 'spec/STATE.md')
  for (const { id, title } of tasks.filter((task) => ids.includes(task.id))) {
    await git(other, 'mv', `spec/tasks/${id}.${title}.md`, `spec/tasks/done/${id}.${title}.md`)
    const archive = path.join(other, `spec/tasks/done/${id}.${title}.md`)
    await writeFile(archive, (await readFile(archive, 'utf8')).replace('st:todo', 'st:done@261012'))
    await writeFile(state, (await readFile(state, 'utf8')).replace(new RegExp(`^\\| ${id} .*\\n`, 'm'), ''))
  }
  await commit(other, 'finished elsewhere')
  const publish = () => git(other, 'push', '-q', 'origin', `+HEAD:refs/heads/${group.branch}`)
  const submitted = async (task, files) => {
    const attempt = await claimWork({ ...setup, work: group.id, task })
    await implement(attempt, files)
    await submitWork({ ...setup, attempt: attempt.id })
    await approve(setup, attempt)
    return attempt
  }
  const attemptNow = async (attempt) => (await inspectWork(setup)).attempts.find((entry) => entry.id === attempt.id)
  return { setup, group, other, publish, submitted, attemptNow }
}

test('발행 브랜치가 보관한 태스크의 단위: 이유와 할 일을 말하고, 안내한 명령은 갈라진 브랜치에서도 보관본을 그대로 둔다', async (t) => {
  // Planning edits the open task after the point both sides share, so the branches really diverge.
  const { setup, group, other, publish, submitted, attemptNow } = await finishedElsewhere(t, [{ id: 'T001', title: 'first' }], ['T001'], async (group) => {
    const open = path.join(group.path, 'spec/tasks/T001.first.md')
    await writeFile(open, (await readFile(open, 'utf8')).replace('- keep contracts', '- keep contracts and names'))
    await commit(group.path, 'plan T001 further')
  })
  const attempt = await submitted('T001')
  await publish()
  const head = (await git(group.path, 'rev-parse', 'HEAD')).stdout.trim()
  await assert.rejects(integrateWork({ ...setup, attempt: attempt.id, autoCorrect: true }), (error) => {
    const text = error.details.join('\n')
    assert.match(text, /T001: .*이미 완료·보관된 태스크/)
    assert.ok(text.includes(`work sync --work ${group.id} --merge-remote`), text)
    assert.ok(text.includes(`work release --attempt ${attempt.id}`), text)
    assert.doesNotMatch(text, /ENOENT/)
    return true
  })
  assert.equal((await git(group.path, 'rev-parse', 'HEAD')).stdout.trim(), head)
  assert.match(await readFile(path.join(group.path, 'spec/tasks/T001.first.md'), 'utf8'), /st:todo/)
  // Nothing for the worker to correct: the unit waits, and following the message settles it.
  const after = await attemptNow(attempt)
  assert.deepEqual([after.status, after.prepareFailure.reason], ['approved', 'task-archived'])
  const synced = await syncWork({ ...setup, work: group.id, mergeRemote: true })
  assert.deepEqual([synced.merged, synced.pushed.error], [(await git(other, 'rev-parse', 'HEAD')).stdout.trim(), undefined])
  const record = 'spec/tasks/done/T001.first.md'
  assert.equal(await readFile(path.join(group.path, record), 'utf8'), await readFile(path.join(other, record), 'utf8'))
  assert.equal((await git(group.path, 'ls-files', 'spec/tasks')).stdout.trim(), record)
  assert.doesNotMatch(await readFile(path.join(group.path, 'spec/STATE.md'), 'utf8'), /^\| T001 /m)
  assert.equal((await releaseWork({ ...setup, attempt: attempt.id })).status, 'released')
  assert.equal((await nextWork({ ...setup, work: group.id, owner: 'a' })).action, 'complete')
})

test('다른 단위의 통합이 보관본을 가져온 뒤에도 보관된 단위는 해제 안내와 함께 멈추고, 해제하면 묶음이 끝난다', async (t) => {
  const { setup, group, publish, submitted, attemptNow } = await finishedElsewhere(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }, { id: 'T003', title: 'third' }], ['T001', 'T003'])
  const tried = await submitted('T001', { 'one.txt': 'one\n' })
  const open = await submitted('T002', { 'two.txt': 'two\n' })
  const untried = await submitted('T003', { 'three.txt': 'three\n' })
  await publish()
  await assert.rejects(integrateWork({ ...setup, attempt: tried.id, autoCorrect: true }))
  assert.equal((await attemptNow(tried)).prepareFailure.reason, 'task-archived')
  // The independent unit integrates, and its candidate brings both archives into the group branch.
  assert.equal((await integrateWork({ ...setup, attempt: open.id })).status, 'integrated')
  const told = (attempt) => (text) => text.includes(`${attempt.taskId}: `) && /이미 완료·보관된 태스크/.test(text) && text.includes(`work release --attempt ${attempt.id}`)
  await assert.rejects(integrateWork({ ...setup, attempt: tried.id, autoCorrect: true }), (error) => error.details.some(told(tried)))
  const blocked = await attemptNow(tried)
  assert.deepEqual([blocked.status, blocked.prepareFailure, told(tried)(blocked.reason)], ['blocked', undefined, true])
  // The session loop finds the one nobody tried again, offers no review of it and says the same.
  const next = await nextWork({ ...setup, work: group.id, owner: 'reviewer-2' })
  assert.equal(next.action, 'stalled', JSON.stringify(next))
  assert.deepEqual(next.blocked.map((entry) => entry.attempt).sort(), [tried.id, untried.id].sort())
  for (const attempt of [tried, untried]) assert.ok(told(attempt)(next.blocked.find((entry) => entry.attempt === attempt.id).reason))
  await assert.rejects(submitWork({ ...setup, attempt: untried.id }), (error) => told(untried)(error.message))
  for (const attempt of [tried, untried]) await releaseWork({ ...setup, attempt: attempt.id })
  assert.equal((await nextWork({ ...setup, work: group.id, owner: 'reviewer-2' })).action, 'complete')
})
