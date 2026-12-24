import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, rename, realpath, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { archiveTask, execute, fixture, git, machines } from './helpers/vibe-fixture.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { syncLand } from '../src/vibe.mjs'
import { mergeTree } from '../src/git-merge.mjs'
import { reserveTaskIds, unpublishedPlanning, RESERVATION_PREFIX, vibePlanSync, vibePlanPush } from '../src/vibe-plan.mjs'

const STATE = `# STATE
> state

## cfg
- level: expert
- lang: ko
- docs: en
- push: -
- plan: main

## ssot
| id | rev | tasked | pending | [?] |
|---|---|---|---|---|
| ARCH | 1 | 1 | - | 0 |

## tasks
| id | title | ssot | dep | st |
|---|---|---|---|---|
| T001 | first | ARCH | - | todo |

## next
- gusta-implement-task T001

## log
- 261012 gusta-create-task ARCH
`
const task = (id, title) => `# ${id} ${title}\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:-\n\n## goal\n${title}\n\n## acceptance\n- [ ] works\n\n## impl notes\n- -\n\n## result\n`
const present = (file) => access(file).then(() => true, () => false)

async function configure(root, temporary) {
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', path.join(temporary, 'no-hooks')]]) await git(root, 'config', key, value)
}

// A main checkout and two feature worktrees, optionally sharing a bare remote.
async function project(t, { remote = true } = {}) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-plan-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const main = path.join(temporary, 'main')
  await execute('git', ['init', '-q', '-b', 'main', main])
  await configure(main, temporary)
  await mkdir(path.join(main, 'spec/tasks/done'), { recursive: true })
  await mkdir(path.join(main, 'src'), { recursive: true })
  await writeFile(path.join(main, 'spec/STATE.md'), STATE)
  await writeFile(path.join(main, 'spec/tasks/T001.first.md'), task('T001', 'first'))
  await writeFile(path.join(main, 'spec/tasks/done/.keep'), '')
  await writeFile(path.join(main, 'src/app.js'), 'export const app = 1\n')
  await git(main, 'add', '-A'); await git(main, 'commit', '-q', '-m', 'init')
  let origin = null
  if (remote) {
    origin = path.join(temporary, 'origin.git')
    await execute('git', ['init', '-q', '--bare', '-b', 'main', origin])
    await git(main, 'remote', 'add', 'origin', origin)
    await git(main, 'push', '-q', 'origin', 'main')
  }
  const worktree = async (name) => {
    const directory = path.join(temporary, name)
    await git(main, 'worktree', 'add', '-q', '-b', name, directory)
    return directory
  }
  return { temporary, main, origin, one: await worktree('feat-one'), two: await worktree('feat-two') }
}

// What gusta-create-task writes: one task file and its STATE row, committed alone.
async function planTask(root, id, title) {
  await writeFile(path.join(root, `spec/tasks/${id}.${title}.md`), task(id, title))
  const state = await readFile(path.join(root, 'spec/STATE.md'), 'utf8')
  await writeFile(path.join(root, 'spec/STATE.md'), state.replace('\n\n## next', `\n| ${id} | ${title} | ARCH | - | todo |\n\n## next`))
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `gusta-create-task ${id}`)
}

test('두 worktree가 같은 번호를 만들면 먼저 올린 쪽이 이기고, 진 쪽은 다시 채번해 올린다', async (t) => {
  const { main, origin, one, two } = await project(t)
  await planTask(one, 'T002', 'alpha')
  await planTask(two, 'T002', 'beta')
  // Code in a worktree stays there; only the spec commit reaches main.
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 2\n')
  await git(one, 'commit', '-qam', 'code')
  await assert.rejects(vibePlanPush({ targetRoot: one }), /spec\/ 밖 변경/)
  const first = await vibePlanPush({ targetRoot: one, commit: ['HEAD~1'] })
  assert.equal(first.ok, true)
  assert.equal(first.remote, true)
  assert.equal(first.local, 'ff')
  assert.equal(await git(origin, 'rev-parse', 'main'), first.published)
  assert.equal(await git(origin, 'show', 'main:src/app.js'), 'export const app = 1')
  // A planning commit straight on main is published as is; the clean main checkout follows.
  assert.equal(first.published, await git(one, 'rev-parse', 'HEAD~1'))
  assert.equal(first.merge, 'none')
  assert.ok(await present(path.join(main, 'spec/tasks/T002.alpha.md')))

  // The refused planning commit does not stay on this device alone: its spec/ is kept on the remote, and the refusal says where.
  let copy
  await assert.rejects(vibePlanPush({ targetRoot: two }), (error) => {
    copy = error.details.map((line) => line.match(/spec\/ 사본: origin\/(gusta-plan-[0-9a-f]{12}) \(([0-9a-f]{12})\)/)).find(Boolean)
    return /태스크 ID 충돌/.test(error.message) && error.details.some((line) => line.startsWith('T002:')) && Boolean(copy)
  })
  assert.ok((await git(origin, 'rev-parse', copy[1])).startsWith(copy[2]))
  assert.deepEqual([await git(origin, 'ls-tree', '--name-only', copy[1]), await git(origin, 'show', `${copy[1]}:spec/tasks/T002.beta.md`)], ['spec', task('T002', 'beta').trim()])
  assert.equal(await git(origin, 'rev-parse', 'main'), first.published)
  await assert.rejects(vibePlanSync({ targetRoot: two }), /태스크 ID 충돌/)
  // Renumber the unpublished planning commit and publish again.
  await rename(path.join(two, 'spec/tasks/T002.beta.md'), path.join(two, 'spec/tasks/T003.beta.md'))
  await writeFile(path.join(two, 'spec/tasks/T003.beta.md'), task('T003', 'beta'))
  const state = await readFile(path.join(two, 'spec/STATE.md'), 'utf8')
  await writeFile(path.join(two, 'spec/STATE.md'), state.replace('| T002 | beta |', '| T003 | beta |'))
  await git(two, 'add', '-A'); await git(two, 'commit', '-q', '--amend', '--no-edit')
  const second = await vibePlanPush({ targetRoot: two })
  assert.deepEqual([second.ok, second.merge], [true, 'merge'])
  assert.notEqual(second.published, await git(two, 'rev-parse', 'HEAD^1'))
  const remoteState = await git(origin, 'show', 'main:spec/STATE.md')
  assert.match(remoteState, /\| T002 \| alpha \|[\s\S]*\| T003 \| beta \|/)
  assert.match(await readFile(path.join(two, 'spec/STATE.md'), 'utf8'), /\| T002 \| alpha \|/)
  assert.deepEqual(await vibePlanPush({ targetRoot: two, commit: [second.published] }), { schemaVersion: 1, ok: true, pushed: null, reason: 'up-to-date', plan: 'main' })
  // The first worktree picks up the newer planning before its next numbering.
  assert.equal((await vibePlanSync({ targetRoot: one })).action, 'merge')
  assert.ok(await present(path.join(one, 'spec/tasks/T003.beta.md')))
  assert.equal(await readFile(path.join(one, 'src/app.js'), 'utf8'), 'export const app = 2\n')
})

test('a planning commit larger than a git output buffer is checked and published, adding or removing sketches', async (t) => {
  const { main, one } = await project(t, { remote: false })
  const folder = path.join(one, 'spec/ideation/large')
  await mkdir(folder, { recursive: true })
  // Three 2 MB sketches: the commit's diff is past the 4 MB a buffered git read holds.
  for (const name of ['a', 'b', 'c']) await writeFile(path.join(folder, name + '.html'), '<p>wireframe</p>\n'.repeat(130000))
  await git(one, 'add', '-A'); await git(one, 'commit', '-q', '-m', 'sketch: large wireframes')
  let result = await vibePlanPush({ targetRoot: one })
  assert.equal(result.ok, true)
  assert.ok(await present(path.join(main, 'spec/ideation/large/a.html')))
  await rm(folder, { recursive: true })
  await git(one, 'add', '-A'); await git(one, 'commit', '-q', '-m', 'sketch: drop large wireframes')
  result = await vibePlanPush({ targetRoot: one })
  assert.equal(result.ok, true)
  assert.equal(await present(path.join(main, 'spec/ideation/large')), false)
})

test('원격이 없으면 로컬 main에 반영하고, main checkout이 더러우면 거절한다', async (t) => {
  const { main, one } = await project(t, { remote: false })
  await planTask(one, 'T002', 'alpha')
  await writeFile(path.join(main, 'src/app.js'), 'export const app = 9\n')
  await assert.rejects(vibePlanPush({ targetRoot: one }), /로컬 기획 브랜치 main/)
  await git(main, 'checkout', '-q', '--', 'src/app.js')
  const result = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([result.ok, result.pushed, result.local, result.merge], [true, null, 'ff', 'none'])
  assert.equal(await git(main, 'rev-parse', 'HEAD'), result.published)
  assert.ok(await present(path.join(main, 'spec/tasks/T002.alpha.md')))
  // Planning on main itself has nothing to publish.
  await planTask(main, 'T003', 'beta')
  assert.equal((await vibePlanPush({ targetRoot: main })).reason, 'up-to-date')
})

test('발행 뒤 worktree가 태스크를 완료 처리해도 main에 합칠 때 todo가 되살아나지 않는다', async (t) => {
  const { main, one } = await project(t)
  await planTask(one, 'T002', 'alpha')
  await vibePlanPush({ targetRoot: one })
  await rename(path.join(one, 'spec/tasks/T002.alpha.md'), path.join(one, 'spec/tasks/done/T002.alpha.md'))
  const state = await readFile(path.join(one, 'spec/STATE.md'), 'utf8')
  await writeFile(path.join(one, 'spec/STATE.md'), state.replace('| T002 | alpha | ARCH | - | todo |\n', ''))
  await git(one, 'add', '-A'); await git(one, 'commit', '-q', '-m', 'archive T002')
  await git(main, 'merge', '-q', '--no-edit', 'feat-one')
  assert.equal(await present(path.join(main, 'spec/tasks/T002.alpha.md')), false)
  assert.ok(await present(path.join(main, 'spec/tasks/done/T002.alpha.md')))
  assert.doesNotMatch(await readFile(path.join(main, 'spec/STATE.md'), 'utf8'), /\| T002 \|/)
})

test('cfg plan이 -이면 기획 브랜치에는 아무것도 하지 않고, 기획 커밋의 spec/ 사본만 원격에 남긴다', async (t) => {
  const { one, origin } = await project(t)
  const state = await readFile(path.join(one, 'spec/STATE.md'), 'utf8')
  await writeFile(path.join(one, 'spec/STATE.md'), state.replace('- plan: main', '- plan: -'))
  await git(one, 'commit', '-qam', 'opt out')
  const main = await git(origin, 'rev-parse', 'main')
  assert.equal((await vibePlanSync({ targetRoot: one })).reason, 'plan-disabled')
  await planTask(one, 'T002', 'alpha')
  const kept = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([kept.ok, kept.pushed, kept.reason, kept.planBackup.pushed], [true, null, 'plan-disabled', true])
  assert.deepEqual([await git(origin, 'ls-tree', '--name-only', kept.planBackup.branch), await git(origin, 'rev-parse', kept.planBackup.branch), await git(origin, 'rev-parse', 'main')], ['spec', kept.planBackup.head, main])
  assert.match(await git(origin, 'show', `${kept.planBackup.branch}:spec/STATE.md`), /\| T002 \| alpha \|/)
  assert.deepEqual((await git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n').sort(), [kept.planBackup.branch, 'main'])
  // session-push false: 이 checkout에만 남는다.
  await writeFile(path.join(one, 'spec/SETTINGS.md'), '# SETTINGS\n- session-push: false\n')
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'local only')
  assert.deepEqual(await vibePlanPush({ targetRoot: one }), { schemaVersion: 1, ok: true, pushed: null, reason: 'plan-disabled' })
  assert.equal(await git(origin, 'rev-parse', kept.planBackup.branch), kept.planBackup.head)
  // 원격이 없어도 마찬가지다.
  const { one: alone } = await project(t, { remote: false })
  await writeFile(path.join(alone, 'spec/STATE.md'), state.replace('- plan: main', '- plan: -'))
  await git(alone, 'commit', '-qam', 'opt out')
  assert.deepEqual(await vibePlanPush({ targetRoot: alone }), { schemaVersion: 1, ok: true, pushed: null, reason: 'plan-disabled' })
})

test('기획 브랜치에 올리지 못한 기획 커밋(내용 충돌·기획 브랜치 없음)도 spec/ 사본이 원격에 남고, 거절이 그 위치를 알린다', async (t) => {
  const { origin, one, two } = await project(t)
  const reword = async (root, goal) => {
    const file = path.join(root, 'spec/tasks/T001.first.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('## goal\nfirst', `## goal\n${goal}`))
    await git(root, 'commit', '-qam', `goal: ${goal}`)
  }
  const copied = (found) => (line) => { const match = line.match(/spec\/ 사본: origin\/(gusta-plan-[0-9a-f]{12}) \(([0-9a-f]{12})\)/); if (match) found.push(match[1]); return Boolean(match) }
  await reword(one, 'ship it'); await reword(two, 'drop it')
  const published = (await vibePlanPush({ targetRoot: one })).published
  const found = []
  await assert.rejects(vibePlanPush({ targetRoot: two }), (error) => /충돌했습니다/.test(error.message) && error.details.includes('spec/tasks/T001.first.md') && error.details.some(copied(found)))
  assert.match(await git(origin, 'show', `${found[0]}:spec/tasks/T001.first.md`), /## goal\ndrop it/)
  assert.equal(await git(origin, 'rev-parse', 'main'), published)
  // SETTINGS가 가리키는 기획 브랜치가 어디에도 없을 때.
  await writeFile(path.join(two, 'spec/SETTINGS.md'), '# SETTINGS\n- plan: roadmap\n')
  await git(two, 'add', '-A'); await git(two, 'commit', '-qm', 'choose plan')
  await planTask(two, 'T009', 'later')
  await assert.rejects(vibePlanPush({ targetRoot: two }), (error) => /기획 브랜치 roadmap이 없습니다/.test(error.message) && error.details.some(copied(found)))
  assert.match(await git(origin, 'show', `${found[1]}:spec/STATE.md`), /\| T009 \| later \|/)
  assert.equal(await git(origin, 'branch', '--list', 'roadmap'), '')
  // session-push false면 사본도 올리지 않고, 거절 문구는 그대로다.
  await writeFile(path.join(two, 'spec/SETTINGS.md'), '# SETTINGS\n- plan: roadmap\n- session-push: false\n')
  await git(two, 'add', '-A'); await git(two, 'commit', '-qm', 'local only')
  const tip = await git(origin, 'rev-parse', found[1])
  await assert.rejects(vibePlanPush({ targetRoot: two }), (error) => /기획 브랜치 roadmap이 없습니다/.test(error.message) && error.details.length === 0)
  assert.equal(await git(origin, 'rev-parse', found[1]), tip)
})

test('vibe status shows reserved tasks committed here but never published to the plan branch, until plan-push', async (t) => {
  const { one } = await project(t)
  const { vibeStatus } = await import('../src/vibe.mjs')
  const { ids } = await reserveTaskIds({ targetRoot: one, tag: 'aaaa' })
  assert.deepEqual(ids, ['T002'])
  // reserved, not committed yet: planning still being written
  assert.equal((await vibeStatus({ targetRoot: one, tag: 'aaaa' })).unpublishedPlanning, undefined)
  await planTask(one, 'T002', 'second')
  const status = await vibeStatus({ targetRoot: one, tag: 'aaaa' })
  assert.equal(status.unpublishedPlanning.plan, 'main')
  assert.deepEqual(status.unpublishedPlanning.tasks.map(({ id, tag, branches }) => ({ id, tag, branches })), [{ id: 'T002', tag: 'aaaa', branches: ['feat-one'] }])
  assert.match(status.unpublishedPlanning.tasks[0].reservedAt, /^\d{4}-\d\d-\d\dT/)
  assert.match(status.unpublishedPlanning.nextAction, /plan-push/)
  assert.ok((await vibePlanPush({ targetRoot: one })).pushed)
  assert.equal((await vibeStatus({ targetRoot: one, tag: 'aaaa' })).unpublishedPlanning, undefined)
})

test('vibe task reserve hands each number out once: across devices through the remote, past this clone\'s unpublished tasks', async (t) => {
  const { a, b } = await machines(t)
  const first = await reserveTaskIds({ targetRoot: a, tag: 'aaaa', count: 2 })
  assert.deepEqual([first.ids, first.published], [['T003', 'T004'], true])
  // The other device has not fetched anything: the remote reservations still keep it off those numbers.
  const second = await reserveTaskIds({ targetRoot: b, tag: 'bbbb' })
  assert.deepEqual(second.ids, ['T005'])
  // A task written in a worktree of this clone (not planned or pushed yet) counts too.
  await writeFile(path.join(b, 'spec/tasks/T009.local.md'), '# T009 local\n')
  assert.deepEqual((await reserveTaskIds({ targetRoot: b, tag: 'bbbb' })).ids, ['T010'])
  await assert.rejects(reserveTaskIds({ targetRoot: a, tag: 'x' }), /--tag/)
  // Once the plan branch has T003, its reservation goes (here and on the remote); T004 stays.
  await writeFile(path.join(a, 'spec/tasks/T003.planned.md'), '# T003 planned\n'); await git(a, 'add', '-A'); await git(a, 'commit', '-qm', 'plan T003'); await git(a, 'push', '-q', 'origin', 'main')
  const { pruneReservations } = await import('../src/vibe-plan.mjs')
  const pruned = await pruneReservations({ targetRoot: a })
  assert.ok(pruned.pruned.includes('refs/gusta/task-ids/T003') && pruned.pruned.some((ref) => ref.endsWith('/refs/gusta/task-ids/T003')), JSON.stringify(pruned))
  assert.doesNotMatch(await git(a, 'ls-remote', 'origin', 'refs/gusta/task-ids/*'), /T003/)
  assert.match(await git(a, 'ls-remote', 'origin', 'refs/gusta/task-ids/*'), /T004/)
})

test('full status flags a newer task list on the planning branch until it is synced, even without land push', async (t) => {
  const { one, two } = await project(t)
  const { vibeStatus } = await import('../src/vibe.mjs')
  await planTask(one, 'T002', 'another')
  await vibePlanPush({ targetRoot: one })
  assert.equal((await vibeStatus({ targetRoot: two })).planAhead, 'main')
  await vibePlanSync({ targetRoot: two })
  const current = await vibeStatus({ targetRoot: two })
  assert.equal(current.planAhead, undefined)
  assert.ok(current.runnable.includes('T002'))
})

test('a local-only planning branch saves a remote spec-only history and retry never publishes local product commits', async (t) => {
  const { main, one, origin } = await project(t)
  const original = await git(origin, 'rev-parse', 'main')
  await git(main, 'switch', '-qc', 'planning')
  await writeFile(path.join(main, 'src/app.js'), 'unpublished edit\n')
  await git(main, 'commit', '-qam', 'local product change')
  await writeFile(path.join(one, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- plan: planning\n')
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'choose plan')
  await planTask(one, 'T002', 'next')
  const commit = [await git(one, 'rev-parse', 'HEAD')]
  const first = await vibePlanPush({ targetRoot: one, commit })
  assert.equal(first.ok, true, JSON.stringify(first))
  const { branch, head } = first.planBackup
  assert.deepEqual([first.pushed, first.planBackup.pushed, await git(origin, 'rev-parse', branch)], [null, true, head])
  assert.equal(await git(origin, 'ls-tree', '--name-only', branch), 'spec')
  assert.equal(await git(origin, 'rev-list', '--count', branch), '1')
  assert.match(await git(origin, 'show', branch + ':spec/STATE.md'), /T002/)
  assert.deepEqual((await vibePlanPush({ targetRoot: one, commit })).planBackup, first.planBackup)
  await planTask(one, 'T003', 'later')
  const next = await vibePlanPush({ targetRoot: one })
  assert.equal(next.planBackup.branch, branch)
  assert.equal(await git(origin, 'rev-parse', branch + '^'), head)
  assert.equal(await git(origin, 'rev-parse', 'main'), original)
  assert.equal(await git(origin, 'branch', '--list', 'planning'), '')
})

test('reserved work on shared task trees lists every local branch except Yammy', async (t) => {
  const { one } = await project(t, { remote: false })
  const { ids: [id] } = await reserveTaskIds({ targetRoot: one, tag: 'tree01' })
  await writeFile(path.join(one, 'spec/tasks', `${id}.item.md`), 'example')
  await git(one, 'add', '.')
  await git(one, 'commit', '-qm', 'plan')
  await git(one, 'branch', 'shared')
  await git(one, 'branch', 'yammy/test01/1')
  for (const base of [null, 'main', 'missing']) {
    const tasks = await unpublishedPlanning(one, base)
    assert.deepEqual(tasks.map((item) => item.branches), [['feat-one', 'shared']])
  }
  assert.deepEqual(await unpublishedPlanning(one, 'shared'), [])
})

test('a remote policy refusal releases local reservations and reports the real failure', async (t) => {
  const { a, remote } = await machines(t)
  await mkdir(path.join(remote, 'hooks'), { recursive: true })
  await writeFile(path.join(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await assert.rejects(reserveTaskIds({ targetRoot: a, tag: 'deny01', count: 2 }), /원격 정책/)
  assert.equal(await git(a, 'for-each-ref', '--format=%(refname)', RESERVATION_PREFIX), '')
})

test('a single local planning writer can reserve successive numbers with plan disabled', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const origin = path.join(temporary, 'remote.git')
  await execute('git', ['init', '-q', '--bare', origin])
  await git(root, 'remote', 'add', 'origin', origin)
  await vibeSettings({ root, set: ['plan=-'] })
  const options = { targetRoot: root, tag: 'test01' }
  const first = await reserveTaskIds(options)
  const next = await reserveTaskIds(options)
  assert.equal(first.published, false)
  assert.equal(next.published, false)
  assert.equal(first.ids.length, 1)
  assert.equal(next.ids.length, 1)
  assert.notEqual(first.ids[0], next.ids[0])
  assert.equal(await git(origin, 'for-each-ref', '--format=%(refname)'), '')
})

// A branch plans T002, finishes and archives it; the planning commit alone is what land may get later.
async function finished(t) {
  const made = await project(t), { one, main } = made
  await mkdir(path.join(main, 'spec/ssot'), { recursive: true })
  await writeFile(path.join(main, 'spec/ssot/ARCH.md'), '# ARCH architecture\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] runtime: node\n\n## chg\n- r1 261012 initial\n')
  await writeFile(path.join(main, 'spec/FORMAT.md'), '# FORMAT\n')
  await writeFile(path.join(main, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- plan: main\n')
  await git(main, 'add', '-A'); await git(main, 'commit', '-qm', 'documents'); await git(main, 'push', '-q', 'origin', 'main')
  await git(one, 'merge', '-q', '--ff-only', 'main')
  await planTask(one, 'T002', 'alpha')
  const planned = await git(one, 'rev-parse', 'HEAD')
  await archiveTask(one, 'T002')
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'done T002')
  return { ...made, planned, archived: await readFile(path.join(one, 'spec/tasks/done/T002.alpha.md'), 'utf8') }
}
async function assertArchived(root, archived) {
  assert.equal(await present(path.join(root, 'spec/tasks/T002.alpha.md')), false)
  assert.equal(await readFile(path.join(root, 'spec/tasks/done/T002.alpha.md'), 'utf8'), archived)
  assert.doesNotMatch(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /\| T002 \||<<<<<<</)
  assert.equal(await git(root, 'status', '--porcelain'), '')
}
const parents = async (root) => (await git(root, 'show', '-s', '--format=%P', 'HEAD')).split(' ')

test('planning that reaches land after the task was archived does not open it again in syncLand', async (t) => {
  const { main, one, planned, archived } = await finished(t)
  const before = (await lintSpec({ targetRoot: one })).errors
  const head = await git(one, 'rev-parse', 'HEAD')
  // Land takes the plan as a commit of its own, beside another new task.
  await planTask(main, 'T003', 'beta')
  await git(main, 'checkout', '-q', planned, '--', 'spec/tasks/T002.alpha.md')
  const state = await readFile(path.join(main, 'spec/STATE.md'), 'utf8')
  await writeFile(path.join(main, 'spec/STATE.md'), state.replace('| T003 |', '| T002 | alpha | ARCH | - | todo |\n| T003 |'))
  await git(main, 'add', '-A'); await git(main, 'commit', '-qm', 'planning'); await git(main, 'push', '-q', 'origin', 'main')
  const result = await syncLand({ targetRoot: one })
  assert.deepEqual([result.ok, result.action], [true, 'merge'], JSON.stringify(result))
  await assertArchived(one, archived)
  assert.deepEqual(await parents(one), [head, await git(main, 'rev-parse', 'HEAD')])
  assert.match(await git(one, 'show', '-s', '--format=%s', 'HEAD'), /^Merge /)
  assert.match(await readFile(path.join(one, 'spec/STATE.md'), 'utf8'), /\| T003 \| beta \|/)
  assert.deepEqual((await lintSpec({ targetRoot: one })).errors, before)
  assert.deepEqual(before, [])
})

test('the branch that finished a task publishes its planning late and keeps the task archived', async (t) => {
  const { main, one, origin, planned, archived } = await finished(t)
  // Land moved on, so the planning commit is replayed and comes back as a merge.
  await writeFile(path.join(main, 'src/app.js'), 'export const app = 5\n')
  await git(main, 'commit', '-qam', 'land moved'); await git(main, 'push', '-q', 'origin', 'main')
  const result = await vibePlanPush({ targetRoot: one, commit: [planned] })
  assert.deepEqual([result.ok, result.merge, result.details], [true, 'merge', undefined], JSON.stringify(result))
  await assertArchived(one, archived)
  // Land holds the planned task still open: its work has not landed.
  assert.match(await git(origin, 'show', 'main:spec/tasks/T002.alpha.md'), /st:todo/)
  // Later planning on the branch says nothing about T002, so land keeps it open.
  await planTask(one, 'T003', 'beta')
  assert.equal((await vibePlanPush({ targetRoot: one })).ok, true)
  assert.match(await git(origin, 'show', 'main:spec/tasks/T002.alpha.md'), /st:todo/)
  assert.match(await git(origin, 'show', 'main:spec/STATE.md'), /\| T002 \|[\s\S]*\| T003 \|/)
  await assertArchived(one, archived)
})

for (const [name, edit] of [
  ['an edit Git merges cleanly', (text) => text.replace('# T002 alpha', '# T002 alpha, reworded')],
  ['an edit that conflicts', (text) => text.replace('- [ ] works', '- [ ] works twice').replace('st:todo', 'st:blocked')],
]) test(`an open copy the other side changed leaves the archived file as it is: ${name}`, async (t) => {
  const { main, one, two, planned, archived } = await finished(t)
  await git(main, 'merge', '-q', '--ff-only', planned)
  const file = path.join(main, 'spec/tasks/T002.alpha.md'), stateFile = path.join(main, 'spec/STATE.md')
  await writeFile(file, edit(await readFile(file, 'utf8')))
  await writeFile(stateFile, (await readFile(stateFile, 'utf8')).replace('| T002 | alpha |', '| T002 | reworded |'))
  await git(main, 'commit', '-qam', 'reword'); await git(main, 'push', '-q', 'origin', 'main')
  await git(two, 'merge', '-q', '--ff-only', 'feat-one')
  const head = await git(one, 'rev-parse', 'HEAD')
  const result = await syncLand({ targetRoot: one })
  assert.equal(result.ok, true, JSON.stringify(result))
  await assertArchived(one, archived)
  assert.deepEqual(await parents(one), [head, await git(main, 'rev-parse', 'HEAD')])
  assert.doesNotMatch(await git(one, 'log', '-1', '--format=%B'), /Conflicts/)
  // The form without a checkout gives the same tree, from either side.
  assert.equal((await vibePlanSync({ targetRoot: two })).action, 'merge')
  await assertArchived(two, archived)
  const tree = await git(one, 'rev-parse', 'HEAD^{tree}')
  assert.equal(await git(two, 'rev-parse', 'HEAD^{tree}'), tree)
  const other = await mergeTree(one, path.join(path.dirname(one), 'runtime'), 'main', head)
  assert.deepEqual(other.conflicts, [])
  assert.equal(await git(one, 'rev-parse', `${other.tree}:spec/tasks`), await git(one, 'rev-parse', 'HEAD:spec/tasks'))
})

test('a settled task does not hide a real conflict: the branch stays as it was and only the real file is named', async (t) => {
  const { main, one, planned } = await finished(t)
  await git(main, 'merge', '-q', '--ff-only', planned)
  const file = path.join(main, 'spec/tasks/T002.alpha.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('st:todo', 'st:blocked'))
  await writeFile(path.join(main, 'src/app.js'), 'export const app = 5\n')
  await git(main, 'commit', '-qam', 'both'); await git(main, 'push', '-q', 'origin', 'main')
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 6\n'); await git(one, 'commit', '-qam', 'mine')
  const head = await git(one, 'rev-parse', 'HEAD')
  const result = await syncLand({ targetRoot: one })
  assert.deepEqual([result.ok, result.reason, result.conflicts], [false, 'conflict', ['src/app.js']])
  await assert.rejects(vibePlanSync({ targetRoot: one }), (error) => /충돌했습니다/.test(error.message) && error.details.join() === 'src/app.js')
  assert.equal(await git(one, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(one, 'status', '--porcelain'), '')
})

test('the same number under another file name is refused by every merge, archived or not', async (t) => {
  const { main, one, planned } = await finished(t)
  await planTask(main, 'T002', 'beta'); await git(main, 'push', '-q', 'origin', 'main')
  const head = await git(one, 'rev-parse', 'HEAD')
  const both = ['spec/tasks/done/T002.alpha.md', 'spec/tasks/T002.beta.md']
  const result = await syncLand({ targetRoot: one })
  assert.deepEqual([result.ok, result.reason, result.conflicts], [false, 'conflict', both])
  await assert.rejects(vibePlanSync({ targetRoot: one }), (error) => /태스크 ID 충돌/.test(error.message) && error.details.includes(`T002: ${both.join(' ')}`))
  await assert.rejects(vibePlanPush({ targetRoot: one, commit: [planned] }), /태스크 ID 충돌/)
  assert.equal(await git(one, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(one, 'status', '--porcelain'), '')
})

// Land archived T002 too, with its own record, and still carries an open copy and its row.
async function archivedTwice(t, record) {
  const made = await finished(t), { main, planned, archived } = made
  await git(main, 'merge', '-q', '--ff-only', planned)
  await mkdir(path.join(main, 'spec/tasks/done'), { recursive: true })
  await writeFile(path.join(main, 'spec/tasks/done/T002.alpha.md'), record(archived))
  const file = path.join(main, 'spec/tasks/T002.alpha.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('# T002 alpha', '# T002 alpha, reworded'))
  await git(main, 'add', '-A'); await git(main, 'commit', '-qm', 'archived here too'); await git(main, 'push', '-q', 'origin', 'main')
  return made
}

test('two equal archives and an open copy leave the archive alone', async (t) => {
  const { one, archived } = await archivedTwice(t, (text) => text)
  const result = await syncLand({ targetRoot: one })
  assert.equal(result.ok, true, JSON.stringify(result))
  await assertArchived(one, archived)
})

test('two different archives and an open copy are a reported conflict in both forms, never one side alone', async (t) => {
  const { main, one } = await archivedTwice(t, (text) => text.replace('- outcome: done', '- outcome: done on land'))
  const head = await git(one, 'rev-parse', 'HEAD'), done = ['spec/tasks/done/T002.alpha.md']
  const result = await syncLand({ targetRoot: one })
  assert.deepEqual([result.ok, result.reason, result.conflicts], [false, 'conflict', done])
  assert.equal(await git(one, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(one, 'status', '--porcelain'), '')
  for (const sides of [[head, 'main'], ['main', head]]) {
    const merged = await mergeTree(one, path.join(path.dirname(one), 'runtime'), ...sides)
    assert.deepEqual([merged.tree, merged.conflicts, merged.duplicates], [null, done, []])
  }
})

test('different edits of an archive both sides had merge as Git merges them, and the open copy goes', async (t) => {
  const { main, one, archived } = await finished(t)
  await git(main, 'merge', '-q', '--ff-only', 'feat-one'); await git(main, 'push', '-q', 'origin', 'main')
  const done = 'spec/tasks/done/T002.alpha.md'
  await writeFile(path.join(one, done), archived.replace('# T002 alpha', '# T002 alpha one')); await git(one, 'commit', '-qam', 'title')
  await writeFile(path.join(main, done), archived.replace('- limits: -', '- limits: land'))
  await writeFile(path.join(main, 'spec/tasks/T002.alpha.md'), archived.replace('st:done@261112', 'st:todo'))
  const state = path.join(main, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('| T001 |', '| T002 | alpha | ARCH | - | todo |\n| T001 |'))
  await git(main, 'add', '-A'); await git(main, 'commit', '-qm', 'open copy'); await git(main, 'push', '-q', 'origin', 'main')
  const result = await syncLand({ targetRoot: one })
  assert.equal(result.ok, true, JSON.stringify(result))
  await assertArchived(one, archived.replace('# T002 alpha', '# T002 alpha one').replace('- limits: -', '- limits: land'))
})

test('a task archived in the common past and opened again on one side stays open', async (t) => {
  const { main, one } = await finished(t)
  await git(main, 'merge', '-q', '--ff-only', 'feat-one')
  await git(main, 'revert', '--no-edit', 'HEAD'); await git(main, 'push', '-q', 'origin', 'main')
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 7\n'); await git(one, 'commit', '-qam', 'mine')
  const result = await syncLand({ targetRoot: one })
  assert.deepEqual([result.ok, result.action], [true, 'merge'], JSON.stringify(result))
  assert.equal(await present(path.join(one, 'spec/tasks/done/T002.alpha.md')), false)
  assert.match(await readFile(path.join(one, 'spec/tasks/T002.alpha.md'), 'utf8'), /st:todo/)
  assert.match(await readFile(path.join(one, 'spec/STATE.md'), 'utf8'), /\| T002 \|/)
})

const edit = async (file, change) => writeFile(file, change(await readFile(file, 'utf8')))
const landed = (origin, file) => git(origin, 'show', `main:spec/${file}`)
// T002 is planned on land; the branch commits its code, then closes it in a spec-only commit of its
// own, as vibe task done writes it. `plan` adds planning to that same commit.
async function closed(t, { plan } = {}) {
  const made = await project(t), { one } = made
  await edit(path.join(one, 'spec/STATE.md'), (text) => text.replace('- gusta-implement-task T001', '- gusta-implement-task T002\n- ask the owner about T001'))
  await planTask(one, 'T002', 'alpha')
  assert.equal((await vibePlanPush({ targetRoot: one })).ok, true)
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 2\n'); await git(one, 'commit', '-qam', 'code of T002')
  await archiveTask(one, 'T002')
  await edit(path.join(one, 'spec/STATE.md'), (text) => text.replace('- gusta-implement-task T002', '- gusta-implement-task T001'))
  if (plan) await plan(one)
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'close T002')
  return { ...made, archived: await readFile(path.join(one, 'spec/tasks/done/T002.alpha.md'), 'utf8') }
}

test('a done commit published as planning leaves land as it was until the code of the task lands', async (t) => {
  const { one, origin, archived } = await closed(t)
  const land = await git(origin, 'rev-parse', 'main'), head = await git(one, 'rev-parse', 'HEAD')
  const result = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([result.ok, result.pushed, result.reason, result.leftOpen.tasks], [true, null, 'up-to-date', ['T002']])
  assert.equal(await git(origin, 'rev-parse', 'main'), land)
  assert.equal(await git(one, 'rev-parse', 'HEAD'), head)
  await assertArchived(one, archived)
  // The code landed without the closing commit: now that commit says what land holds.
  await git(one, 'push', '-q', 'origin', 'HEAD~1:main')
  const after = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([after.ok, after.pushed, after.leftOpen], [true, head, undefined])
  assert.equal(await landed(origin, 'tasks/done/T002.alpha.md'), archived.trimEnd())
})

for (const moved of [false, true]) test(`planning in the commit that closes a task reaches land with the task still open${moved ? ', land moved on' : ''}`, async (t) => {
  const { main, one, origin, archived } = await closed(t, { plan: async (root) => {
    await writeFile(path.join(root, 'spec/tasks/T003.beta.md'), task('T003', 'beta'))
    await edit(path.join(root, 'spec/STATE.md'), (text) => text.replace('\n\n## next\n- gusta-implement-task T001', '\n| T003 | beta | ARCH | - | todo |\n\n## next\n- gusta-implement-task T003 T001'))
  } })
  if (moved) {
    await git(main, 'pull', '-q', 'origin', 'main')
    await writeFile(path.join(main, 'src/other.js'), 'export const other = 1\n')
    await git(main, 'add', '-A'); await git(main, 'commit', '-qm', 'land moved'); await git(main, 'push', '-q', 'origin', 'main')
  }
  const result = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([result.ok, result.merge, result.leftOpen.tasks], [true, 'merge', ['T002']], JSON.stringify(result))
  assert.match(await landed(origin, 'tasks/T002.alpha.md'), /st:todo/)
  assert.match(await landed(origin, 'tasks/T003.beta.md'), /st:todo/)
  await assert.rejects(landed(origin, 'tasks/done/T002.alpha.md'))
  assert.match(await landed(origin, 'STATE.md'), /\| T001 \|.*\n\| T002 \| alpha \| ARCH \| - \| todo \|\n\| T003 \|.*\n\n## next\n- gusta-implement-task T003\n- gusta-implement-task T002\n- ask the owner about T001\n/)
  assert.equal(await git(origin, 'show', 'main:src/app.js'), 'export const app = 1')
  await assertArchived(one, archived)
  const state = await readFile(path.join(one, 'spec/STATE.md'), 'utf8')
  assert.match(state, /\| T003 \| beta \|/)
  assert.doesNotMatch(state.slice(state.indexOf('## next')), /T002/)
  // Landing the branch closes the task there.
  const merged = await mergeTree(one, path.join(path.dirname(one), 'runtime'), 'origin/main', 'HEAD')
  assert.equal(await git(one, 'ls-tree', '-r', '--name-only', merged.tree, '--', 'spec/tasks'), ['spec/tasks/T001.first.md', 'spec/tasks/T003.beta.md', 'spec/tasks/done/.keep', 'spec/tasks/done/T002.alpha.md'].join('\n'))
})

test('closing a task whose planning never reached land is refused alone and left open beside that planning', async (t) => {
  const { one, origin, planned, archived } = await finished(t)
  const land = await git(origin, 'rev-parse', 'main')
  await assert.rejects(vibePlanPush({ targetRoot: one }), (error) => /만든 기획 커밋을 --commit/.test(error.message) && error.details.includes('T002') && error.details.some((line) => /사본/.test(line)))
  assert.equal(await git(origin, 'rev-parse', 'main'), land)
  const result = await vibePlanPush({ targetRoot: one, commit: [planned, 'HEAD'] })
  assert.deepEqual([result.ok, result.leftOpen?.tasks], [true, ['T002']], JSON.stringify(result))
  assert.match(await landed(origin, 'tasks/T002.alpha.md'), /st:todo/)
  await assertArchived(one, archived)
})

// The open file goes in the code commit (with its STATE row or not), or stays beside the archive: the
// spec commit still is what closes T002.
for (const [name, { row = false, kept = false }] of Object.entries({
  'the open file went with the code': {}, 'the open file and its row went with the code': { row: true }, 'the open copy stayed': { kept: true },
})) for (const planning of [false, true]) test(`an archive new in a planning commit leaves land's task open: ${name}${planning ? ', with new planning' : ''}`, async (t) => {
  const { one, origin } = await project(t)
  await planTask(one, 'T002', 'alpha')
  assert.equal((await vibePlanPush({ targetRoot: one })).ok, true)
  const land = await git(origin, 'rev-parse', 'main'), open = path.join(one, 'spec/tasks/T002.alpha.md'), state = path.join(one, 'spec/STATE.md')
  const copy = await readFile(open, 'utf8'), before = await readFile(state, 'utf8')
  await archiveTask(one, 'T002')
  const archive = path.join(one, 'spec/tasks/done/T002.alpha.md'), archived = await readFile(archive, 'utf8'), after = await readFile(state, 'utf8')
  await rm(archive)
  if (kept) await writeFile(open, copy)
  if (!row) await writeFile(state, before)
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 2\n')
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'code of T002')
  await writeFile(archive, archived); await writeFile(state, after)
  if (planning) await planTask(one, 'T003', 'beta')
  else { await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'close T002') }
  const result = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([result.ok, result.leftOpen?.tasks], [true, ['T002']], JSON.stringify(result))
  if (!planning) assert.equal(await git(origin, 'rev-parse', 'main'), land)
  assert.equal(await landed(origin, 'tasks/T002.alpha.md'), copy.trimEnd())
  await assert.rejects(landed(origin, 'tasks/done/T002.alpha.md'))
  assert.match(await landed(origin, 'STATE.md'), planning ? /\| T002 \| alpha \|.*\n\| T003 \| beta \|/ : /\| T002 \| alpha \|/)
  assert.equal(await readFile(archive, 'utf8'), archived)
})

test('an archive of a task no planning branch holds is refused until its code lands', async (t) => {
  const { one, origin, planned } = await finished(t)
  // One commit plans and closes T002 on top of code that land does not have.
  await git(one, 'reset', '-q', '--soft', `${planned}~1`)
  await git(one, 'reset', '-q')
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 2\n'); await git(one, 'commit', '-qm', 'code', '--', 'src')
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'plan and close T002')
  const land = await git(origin, 'rev-parse', 'main')
  await assert.rejects(vibePlanPush({ targetRoot: one }), (error) => /없는 태스크를 완료한 커밋/.test(error.message) && error.details.includes('T002'))
  assert.equal(await git(origin, 'rev-parse', 'main'), land)
  await git(one, 'push', '-q', 'origin', 'HEAD~1:main')
  assert.equal((await vibePlanPush({ targetRoot: one })).pushed, await git(one, 'rev-parse', 'HEAD'))
  assert.match(await landed(origin, 'tasks/done/T002.alpha.md'), /st:done@/)
})

for (const planning of [false, true]) test(`closing a task whose number another checkout published first is refused${planning ? ' with the planning beside it' : ''}`, async (t) => {
  const { one, two, origin } = await project(t)
  await planTask(two, 'T002', 'alpha')
  assert.equal((await vibePlanPush({ targetRoot: two })).ok, true)
  const land = await git(origin, 'rev-parse', 'main')
  await planTask(one, 'T002', 'beta')
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 2\n'); await git(one, 'commit', '-qam', 'code of T002')
  await archiveTask(one, 'T002')
  if (planning) await planTask(one, 'T003', 'gamma')
  else { await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'close T002') }
  const head = await git(one, 'rev-parse', 'HEAD')
  await assert.rejects(vibePlanPush({ targetRoot: one }), (error) => /태스크 ID 충돌/.test(error.message) && error.details.includes('T002: spec/tasks/T002.alpha.md spec/tasks/T002.beta.md'))
  assert.equal(await git(origin, 'rev-parse', 'main'), land)
  assert.equal(await git(one, 'rev-parse', 'HEAD'), head)
})

test('a planning branch apart from land takes a done task only once land holds its code', async (t) => {
  const { main, one, origin } = await project(t)
  await writeFile(path.join(main, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- plan: planning\n')
  await git(main, 'add', '-A'); await git(main, 'commit', '-qm', 'settings'); await git(main, 'push', '-q', 'origin', 'main', 'main:planning')
  await git(one, 'merge', '-q', '--ff-only', 'main')
  await planTask(one, 'T002', 'alpha')
  assert.equal((await vibePlanPush({ targetRoot: one })).ok, true)
  await writeFile(path.join(one, 'src/app.js'), 'export const app = 2\n'); await git(one, 'commit', '-qam', 'code of T002')
  await archiveTask(one, 'T002')
  await git(one, 'add', '-A'); await git(one, 'commit', '-qm', 'close T002')
  assert.deepEqual((await vibePlanPush({ targetRoot: one })).leftOpen.tasks, ['T002'])
  const names = () => git(origin, 'ls-tree', '-r', '--name-only', 'planning', '--', 'spec/tasks')
  assert.match(await names(), /tasks\/T002/)
  await git(one, 'push', '-q', 'origin', 'HEAD:main')
  const result = await vibePlanPush({ targetRoot: one })
  assert.deepEqual([result.ok, result.leftOpen], [true, undefined], JSON.stringify(result))
  assert.match(await names(), /tasks\/done\/T002/)
  assert.doesNotMatch(await names(), /tasks\/T002/)
})

test('late planning leaves no line in STATE next for a task that is done', async (t) => {
  const { main, one, planned, archived } = await finished(t)
  await edit(path.join(one, 'spec/STATE.md'), (text) => text.replace('- gusta-implement-task T001', '- no runnable task: resolve blocked, parked or deps'))
  await git(one, 'commit', '-qam', 'next')
  await git(main, 'merge', '-q', '--ff-only', planned)
  await edit(path.join(main, 'spec/STATE.md'), (text) => text.replace('- gusta-implement-task T001', '- gusta-implement-task T002'))
  await git(main, 'commit', '-qam', 'T002 is next'); await git(main, 'push', '-q', 'origin', 'main')
  assert.equal((await syncLand({ targetRoot: one })).ok, true)
  await assertArchived(one, archived)
  assert.match(await readFile(path.join(one, 'spec/STATE.md'), 'utf8'), /## next\n- no runnable task: resolve blocked, parked or deps\n\n/)
})
