import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startWork, claimWork, submitWork, integrateWork, releaseWork, syncWork } from '../src/work-groups.mjs'
import { nextWork } from '../src/work-wait.mjs'
import { runWork, workRunStatus } from '../src/work-runner.mjs'
import { inspectWork } from '../src/work-status.mjs'
import { execute, git, commit, always, fixture, implement, approve } from './helpers/landing-fixture.mjs'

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

const RECORD = 'spec/work/feature.json', ARCHIVE = 'spec/tasks/done/T001.first.md'
// Planning edits the open task after the point both devices share.
const planFurther = async (group) => {
  const open = path.join(group.path, 'spec/tasks/T001.first.md')
  await writeFile(open, (await readFile(open, 'utf8')).replace('- keep contracts', '- keep contracts and names'))
  await commit(group.path, 'plan T001 further')
}
// The other device's own progress record of the group.
const recordElsewhere = async (other) => {
  await mkdir(path.join(other, 'spec/work'), { recursive: true })
  await writeFile(path.join(other, RECORD), `${JSON.stringify({ schemaVersion: 1, group: { id: 'feature' }, history: [{ sequence: 1, at: 'elsewhere' }] }, null, 2)}\n`)
  await commit(other, 'progress elsewhere')
}
const sameArchive = async (group, other) => {
  assert.equal(await readFile(path.join(group.path, ARCHIVE), 'utf8'), await readFile(path.join(other, ARCHIVE), 'utf8'))
  assert.equal((await git(group.path, 'ls-files', 'spec/tasks')).stdout.trim(), ARCHIVE)
  assert.doesNotMatch(await readFile(path.join(group.path, 'spec/STATE.md'), 'utf8'), /^\| T001 /m)
}

test('양쪽이 진행 기록을 저장하고 열린 태스크도 고친 묶음: --merge-remote와 통합 모두 기록에서 멈추지 않고 보관본을 그대로 둔다', async (t) => {
  const { setup, group, other, publish, submitted } = await finishedElsewhere(t, [{ id: 'T001', title: 'first' }], ['T001'], planFurther)
  const attempt = await submitted('T001')
  await recordElsewhere(other)
  await publish()
  // What a run saves when it ends: this device's record, on a branch the remote has moved past.
  const saved = await syncWork({ ...setup, work: group.id })
  assert.match(saved.pushed.error, /rejected|fetch first|non-fast-forward/)
  await assert.rejects(integrateWork({ ...setup, attempt: attempt.id }), (error) => {
    assert.match(error.details.join('\n'), /T001: .*이미 완료·보관된 태스크/)
    return true
  })
  const synced = await syncWork({ ...setup, work: group.id, mergeRemote: true })
  assert.equal(synced.pushed.error, undefined)
  await sameArchive(group, other)
  const record = JSON.parse(await readFile(path.join(group.path, RECORD), 'utf8'))
  assert.deepEqual([record.summary.remaining, record.attempts.map((entry) => entry.id)], [0, [attempt.id]])
  await releaseWork({ ...setup, attempt: attempt.id })
  assert.equal((await nextWork({ ...setup, work: group.id, owner: 'a' })).action, 'complete')
})

test('발행 브랜치와 실제로 충돌하는 --merge-remote: 후보에 충돌만 남기고, 안내대로 해결하면 보관본이 그대로다', async (t) => {
  const { setup, group, other, publish } = await finishedElsewhere(t, [{ id: 'T001', title: 'first' }], ['T001'], async (group) => {
    await writeFile(path.join(group.path, 'shared.txt'), 'ours\n')
    await planFurther(group)
  })
  await writeFile(path.join(other, 'shared.txt'), 'theirs\n')
  await recordElsewhere(other)
  await publish()
  await syncWork({ ...setup, work: group.id })
  const before = (await git(group.path, 'rev-parse', 'HEAD')).stdout.trim()
  let candidate
  await assert.rejects(syncWork({ ...setup, work: group.id, mergeRemote: true }), (error) => {
    candidate = error.details[0]
    const text = error.details.join('\n')
    assert.ok(text.includes('충돌 파일: shared.txt'), text)
    for (const part of [candidate, group.path, 'git merge --ff-only', `work sync --work ${group.id} --merge-remote`]) assert.ok(error.details[1].includes(part), text)
    return true
  })
  assert.deepEqual([(await git(group.path, 'rev-parse', 'HEAD')).stdout.trim(), (await git(group.path, 'status', '--porcelain')).stdout], [before, ''])
  assert.equal((await git(candidate, 'diff', '--name-only', '--diff-filter=U')).stdout.trim(), 'shared.txt')
  await writeFile(path.join(candidate, 'shared.txt'), 'both\n')
  await git(group.path, 'merge', '-q', '--ff-only', await commit(candidate, 'resolve shared.txt'))
  assert.equal((await syncWork({ ...setup, work: group.id, mergeRemote: true })).pushed.error, undefined)
  await sameArchive(group, other)
  assert.equal(await readFile(path.join(group.path, 'shared.txt'), 'utf8'), 'both\n')
})

test('work run: 다른 단위의 통합이 가져온 보관본의 단위는 해제 명령과 함께 막히고, 해제하기 전에는 completed가 아니다', async (t) => {
  const { setup, group, publish, submitted, attemptNow } = await finishedElsewhere(t, [{ id: 'T001', title: 'first' }, { id: 'T002', title: 'second' }], ['T001'])
  const attempt = await submitted('T001', { 'one.txt': 'one\n' })
  await publish()
  const adapter = path.join(setup.temporary, 'adapter.mjs'), config = path.join(setup.temporary, 'adapter.json')
  await writeFile(adapter, `import fs from 'node:fs'; import { execFileSync } from 'node:child_process'
let input = ''; for await (const chunk of process.stdin) input += chunk
const job = JSON.parse(input)
if (job.role === 'worker') {
  const file = 'spec/tasks/' + fs.readdirSync('spec/tasks').find((name) => name.startsWith(job.taskId + '.'))
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ]', '- [v]') + '- outcome: implemented\\n- at: -\\n- verified: pending\\n- limits: -\\n')
  fs.writeFileSync(job.taskId + '.txt', 'done')
  execFileSync('git', ['add', '.']); execFileSync('git', ['commit', '-q', '-m', 'implement ' + job.taskId])
  process.stdout.write(JSON.stringify({ outcome: 'completed' }))
} else process.stdout.write(JSON.stringify({ verdict: 'approved', summary: 'reviewed', findings: [] }))
`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [adapter] }))
  const run = () => runWork({ ...setup, work: group.id, adapter: config, verify: [always], pollMs: 20 })
  const first = await run()
  // The approved unit is refused first; T002's integration then brings its archive in and leaves no open task.
  assert.equal(first.failures.filter((entry) => entry.role === 'integration' && entry.attempt === attempt.id).length, 1, JSON.stringify(first))
  assert.deepEqual([first.remaining, first.outcome], [[], 'needs-attention'], JSON.stringify(first))
  const after = await attemptNow(attempt)
  assert.equal(after.status, 'blocked')
  assert.ok(first.hint.includes(`work release --attempt ${attempt.id}`), first.hint)
  assert.equal((await workRunStatus({ ...setup, work: group.id })).outcome, 'needs-attention')
  await releaseWork({ ...setup, attempt: attempt.id })
  assert.equal((await run()).outcome, 'completed')
})
