import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { vibePush } from './helpers/unit-policy.mjs'
import { startWork, claimWork, claimNextWork, submitWork, integrateWork, workBoard, workBrief, updateWork, syncWork } from '../src/work-groups.mjs'
import { finishWork } from './helpers/group-unit-policy.mjs'
import { finishWork as finishShared } from '../src/work-groups.mjs'
import { finalizeIntegration, mergeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { publishWork } from '../src/work-remote.mjs'
import { pullWork } from '../src/work-pull.mjs'
import { vibePrune } from '../src/prune.mjs'
import { mergeCheckout } from '../src/git-merge.mjs'
import { runWork } from '../src/work-runner.mjs'
import { nextWork } from '../src/work-wait.mjs'
import { claimReview, finishReview, resumeWork } from '../src/work-review.mjs'
import { inspectWork } from '../src/work-status.mjs'
import { vibeStatus, vibeClaim } from '../src/vibe.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { readSessions } from '../src/coord-doc.mjs'
import { execute, git, commit, always, fixture, implement, approve } from './helpers/landing-fixture.mjs'
import { said, saidText } from './helpers/inbox.mjs'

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
  await assert.rejects(vibeInbox({ targetRoot: second.workspace, step: 'add', kind: 'parked', ref: ['T002'], ...said('from a worker') }), /워커·리뷰어 checkout/)
  // What the coordinator leaves in the inbox about a unit reaches its brief, with the branch named as the origin.
  await vibeInbox({ targetRoot: group.path, step: 'add', kind: 'decided', ref: ['T002'], ...said('keep the old name (alt: rename)') })
  const brief = await workBrief({ ...setup, attempt: second.id })
  assert.deepEqual([brief.inbox.map((line) => line.replace(/^- \d{6} /, '')), brief.source.kind, brief.source.inbox.branch, brief.source.inbox.commit], [[`decided T002: ${saidText('keep the old name (alt: rename)')}`], 'commit', 'gusta', (await git(setup.root, 'rev-parse', 'gusta')).stdout.trim()])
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

test('a unit brief leaves out a line of the group commit\'s old inbox once the coordination branch settled it', async (t) => {
  const setup = await fixture(t, [{ id: 'T001', title: 'first' }])
  const stateFile = path.join(setup.root, 'spec/STATE.md')
  const lines = ['- 260101 decided T001: keep the old name', '- 260101 parked T001: needs the owner']
  await writeFile(stateFile, `${(await readFile(stateFile, 'utf8')).trimEnd()}\n\n## inbox\n${lines.join('\n')}\n`)
  await commit(setup.root, 'old inbox')
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  const inbox = async () => (await workBrief({ ...setup, attempt: attempt.id })).inbox
  assert.deepEqual(await inbox(), lines)
  await vibeInbox({ targetRoot: setup.root, step: 'resolve', line: lines[0], settleLegacy: true })
  assert.deepEqual(await inbox(), [lines[1]])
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

// A project whose sessions share trunk-next on a remote. ran(): the full check (B) and the group's own
// command (G), in the order they ran.
async function sharedProject(t, tasks) {
  const setup = await fixture(t, tasks), { root, temporary } = setup, log = path.join(temporary, 'ran'), remote = path.join(temporary, 'remote.git')
  const mark = (letter) => `node -e "require('fs').appendFileSync('${log}', '${letter}')"`
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: trunk\n- push: true\n- version: off\n')
  const arch = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(arch, (await readFile(arch, 'utf8')).replace('- ARCH-2 [o] tests: node --test\n', `- ARCH-2 [o] Verification\n  - task: \`node --version\`\n  - batch: \`${mark('B')}\`\n`))
  await commit(root, 'verification')
  await execute('git', ['init', '-q', '--bare', '-b', 'trunk', remote])
  await git(root, 'remote', 'add', 'origin', remote); await git(root, 'push', '-q', 'origin', 'trunk')
  const at = async (ref) => (await execute('git', ['--git-dir', remote, 'rev-parse', ref], { encoding: 'utf8' })).stdout.trim()
  const participants = async (targetRoot = root) => Object.values((await (await openIntegration(await vibeSession({ targetRoot }))).read()).state.participants)
  return { ...setup, setup: { root, targetRoot: root }, remote, groupVerify: [mark('G')], at, participants, ran: () => readFile(log, 'utf8').catch(() => ''),
    has: (ref, sha) => execute('git', ['--git-dir', remote, 'merge-base', '--is-ancestor', sha, ref]).then(() => true, () => false),
    unlanded: async () => (await vibeStatus({ targetRoot: root, tag: 'zz99', fetch: false })).unlanded.map((row) => row.id) }
}
async function deliverUnit(setup, group, task, files) {
  const attempt = await claimWork({ ...setup, work: group.id, task })
  await implement(attempt, files)
  await submitWork({ ...setup, attempt: attempt.id })
  await approve(setup, attempt)
  return integrateWork({ ...setup, attempt: attempt.id })
}
// Another session merges a file and a task it has only planned.
async function planElsewhere(session, id, files) {
  const state = path.join(session.root, 'spec/STATE.md'), source = path.join(session.root, 'spec/tasks/T001.first.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('\n\n## next', `\n| ${id} | later | ARCH | - | todo |\n\n## next`))
  await writeFile(path.join(session.root, `spec/tasks/${id}.later.md`), (await readFile(source, 'utf8')).replaceAll('T001', id))
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(session.root, file), text)
  await commit(session.root, `plan ${id}`)
  const merged = await mergeIntegration({ targetRoot: session.root, tag: session.tag })
  assert.equal(merged.ok, true, JSON.stringify(merged))
}

test('a finished group merges and ends while another session works; the last closing runs its command, lands it and lets it go', async (t) => {
  const project = await sharedProject(t, [{ id: 'T001', title: 'first' }]), { setup, root, temporary } = project
  const other = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag: 'other001' })
  await writeFile(path.join(other.root, 'early.txt'), 'early\n'); await commit(other.root, 'early work')
  assert.equal((await mergeIntegration({ targetRoot: other.root, tag: 'other001' })).ok, true)
  // The group starts from what is merged, not from the land branch of the checkout that opens it.
  const group = await startWork({ ...setup, name: 'feature', verify: [always], groupVerify: project.groupVerify })
  assert.deepEqual([group.baseCommit, group.integrationBranch.name, await readFile(path.join(group.path, 'early.txt'), 'utf8')], [await project.at('trunk-next'), 'trunk-next', 'early\n'])
  const integrated = await deliverUnit(setup, group, 'T001', { 'one.txt': 'one\n' })
  assert.equal(await project.has('trunk-next', integrated.integratedCommit), false)
  await planElsewhere(other, 'T009', { 'later.txt': 'later\n' })

  const finished = await finishShared({ ...setup, work: group.id })
  assert.deepEqual([finished.verified, finished.integration.reason, finished.integration.working.map(({ tag }) => tag), finished.ready.merged], [undefined, 'merged', ['other001'], await project.at('trunk-next')], JSON.stringify(finished))
  assert.equal(await project.has('trunk-next', integrated.integratedCommit), true)
  assert.equal(await project.ran(), '')
  const recorded = (await inspectWork(setup)).groups.find(({ id }) => id === group.id)
  assert.deepEqual([recorded.integration.reason, recorded.integration.merged], ['merged', finished.ready.merged])
  // T009 came in with the other session's work: the group has ended and does not take it.
  for (const owner of ['a', 'b']) assert.deepEqual(await nextWork({ ...setup, work: group.id, owner }).then(({ action, ready }) => [action, ready.merged]), ['complete', finished.ready.merged])

  // On another device the ended group is no session at work either.
  assert.equal((await publishWork({ ...setup, work: group.id })).pushed, true)
  const clone = path.join(temporary, 'clone')
  await execute('git', ['clone', '-q', project.remote, clone])
  for (const [key, value] of [['user.name', 'Other'], ['user.email', 'other@example.com'], ['commit.gpgsign', 'false']]) await git(clone, 'config', key, value)
  await pullWork({ targetRoot: clone, work: group.id })
  assert.deepEqual((await project.participants()).map(({ tag, status }) => [tag, status]).sort(), [[group.integrationTag, 'paused'], ['other001', 'working']].sort())

  // Until land holds it the task stays held and the group stays.
  assert.deepEqual(await project.unlanded(), ['T001'])
  const early = await vibePrune({ targetRoot: root })
  assert.deepEqual(early.closed, [])
  assert.match(early.kept.find((entry) => entry.work === group.id).reason, /trunk에 아직/)
  const closing = await finalizeIntegration({ targetRoot: other.root, tag: 'other001' })
  assert.ok(closing.verified && closing.landed, JSON.stringify(closing))
  assert.deepEqual([...await project.ran()].sort(), ['B', 'G'])
  assert.equal(await project.has('trunk', finished.ready.merged), true)
  assert.deepEqual(await project.unlanded(), [])
  const swept = await vibePrune({ targetRoot: root })
  assert.deepEqual(swept.closed, [group.id], JSON.stringify(swept.kept))
  assert.ok(swept.pruned.includes(group.branch) && swept.pruned.includes(`origin/${group.branch}`), JSON.stringify(swept))
})

test('a group that ends last closes: the full check and its command run once and it lands', async (t) => {
  const project = await sharedProject(t, [{ id: 'T001', title: 'first' }]), { setup } = project
  const group = await startWork({ ...setup, name: 'feature', verify: [always], groupVerify: project.groupVerify })
  await deliverUnit(setup, group, 'T001', { 'one.txt': 'one\n' })
  const finished = await finishShared({ ...setup, work: group.id })
  assert.equal(finished.verified?.commit, await project.at('trunk'), JSON.stringify(finished))
  assert.deepEqual([...await project.ran()].sort(), ['B', 'G'])
  assert.equal((await nextWork({ ...setup, work: group.id, owner: 'a' })).action, 'complete')
  assert.deepEqual((await vibePrune(setup)).closed, [group.id])
})

test('a group that conflicts stays unmerged; once resolved it finishes although open tasks of others came along', async (t) => {
  const project = await sharedProject(t, [{ id: 'T001', title: 'first' }]), { setup } = project
  const other = await openSessionWorkspace({ targetRoot: setup.root, kind: 'start', tag: 'other001' })
  const group = await startWork({ ...setup, name: 'feature', verify: [always] })
  await deliverUnit(setup, group, 'T001', { 'same.txt': 'group\n' })
  await planElsewhere(other, 'T009', { 'same.txt': 'other\n' })
  const refused = await finishShared({ ...setup, work: group.id })
  assert.deepEqual([refused.integration.reason, refused.integration.conflicts, refused.ready.merged], ['conflict', ['same.txt'], undefined], JSON.stringify(refused))
  // work next starts a finish in the background, so its answer is all a coordinator sees of the refusal.
  const next = await nextWork({ ...setup, work: group.id, owner: 'a', autopilot: true })
  assert.deepEqual([next.integration.conflicts, next.integration.nextAction], [['same.txt'], refused.integration.nextAction])
  assert.match(next.instruction, /합쳐지지 않았다/)
  // A runner that finishes it does not call the run completed either.
  // Nothing is dispatched, so the adapter never runs: without one the runner looks for an installed agent tool.
  const adapter = path.join(project.temporary, 'adapter.json')
  await writeFile(adapter, JSON.stringify({ command: process.execPath, args: ['-e', 'process.exit(1)'] }))
  const run = await runWork({ ...setup, work: group.id, adapter, verify: [always], groupVerify: project.groupVerify })
  assert.deepEqual([run.outcome, run.dispatched, run.finish.unmerged], ['needs-attention', 0, 'conflict'], JSON.stringify(run))
  assert.match(run.finishError, /conflict.*Nothing was merged/)
  await git(group.path, 'fetch', '-q', 'origin')
  await assert.rejects(mergeCheckout(group.path, (await vibeSession({ targetRoot: group.path })).runtime, ['--no-edit'], 'origin/trunk-next', { keepConflicts: true }))
  await writeFile(path.join(group.path, 'same.txt'), 'both\n')
  await commit(group.path, 'resolve')
  const finished = await finishShared({ ...setup, work: group.id })
  assert.deepEqual([finished.integration.reason, finished.ready.merged], ['merged', await project.at('trunk-next')], JSON.stringify(finished))
})

test('a group of a session hands its command to that session and is no second participant', async (t) => {
  const project = await sharedProject(t, [{ id: 'T001', title: 'first' }])
  const session = await openSessionWorkspace({ targetRoot: project.root, kind: 'start', tag: 'owner001' }), setup = { targetRoot: session.root }
  const group = await startWork({ ...setup, name: 'feature', workspace: 'current', verify: [always], groupVerify: project.groupVerify })
  await deliverUnit(setup, group, 'T001', { 'one.txt': 'one\n' })
  const finished = await finishShared({ ...setup, work: group.id })
  assert.deepEqual([finished.integration.reason, await project.ran()], ['owning-session-working', ''])
  assert.deepEqual((await project.participants()).map(({ tag, status }) => [tag, status]), [['owner001', 'working']])
  const closing = await finalizeIntegration({ ...setup, tag: 'owner001' })
  assert.ok(closing.verified && closing.landed, JSON.stringify(closing))
  assert.deepEqual([[...await project.ran()].sort(), (await project.participants()).length], [['B', 'G'], 1])
})
