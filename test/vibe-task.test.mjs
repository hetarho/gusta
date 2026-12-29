import test from 'node:test'
import { vibeTask, vibeLoop } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir, rm, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'

import { vibeBeat } from '../src/vibe.mjs'
import { prepareSessionWorkspace } from '../src/session-workspace.mjs'
import { closeTasks, dropDoneTasks, reopenTasks, taskRow, updateTaskNext } from '../src/state-doc.mjs'
import { readSessions } from '../src/coord-doc.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { withSt } from '../src/task-doc.mjs'
import { quoteFields, quoteLine } from '../src/spec-format.mjs'
import { startWork, claimWork, workBoard } from '../src/work-groups.mjs'
const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

const clock = { now: () => new Date('2026-10-20T09:00:00Z') }
const run = (root, step, task, extra = {}) => vibeTask({ targetRoot: root, step, task, ...extra }, clock)
const read = (root, file) => readFile(path.join(root, file), 'utf8')
async function edit(root, file, change) { await writeFile(path.join(root, file), change(await read(root, file))) }
const rejects = (promise, pattern) => assert.rejects(promise, (error) => pattern.test(`${error.message} ${JSON.stringify(error.details)}`))
const sessions = async (root) => readSessions(await git(root, 'show', 'gusta:SESSIONS.md'))
const finish = (content) => content.replace('- [ ] Works', '- [v] Works').replace(/## result\n$/, '## result\n- outcome: works\n- at: -\n- verified: `node --version`\n- limits: -\n')

test('start writes doing@date.tag in the task file and STATE row, takes the task on the coordination branch, and is idempotent', async (t) => {
  const { root } = await fixture(t)
  // A session that never registered is registered (pair) and claims: a start is never left unclaimed.
  const unregistered = await run(root, 'start', 'T003', { tag: 'cd34' })
  const { coordination: claimed, ...written } = unregistered
  assert.deepEqual(written, { schemaVersion: 1, task: 'T003', st: 'doing@261020.cd34', changed: true, files: ['spec/tasks/T003.example.md', 'spec/STATE.md'] })
  assert.deepEqual([claimed.skipped, claimed.changed], [undefined, true])
  assert.deepEqual((await sessions(root)).active.map((row) => `${row.tag} ${row.mode} ${row.doing}`), ['cd34 pair T003'])
  await vibeBeat({ targetRoot: root, tag: 'cd34', end: true })
  await vibeBeat({ targetRoot: root, tag: 'ab12', mode: 'pair', host: 'mbp' })
  const head = await git(root, 'rev-parse', '--short=12', 'HEAD')
  const started = await run(root, 'start', 'T001', { tag: 'ab12' })
  const { coordination, ...files } = started
  assert.deepEqual(files, { schemaVersion: 1, task: 'T001', st: 'doing@261020.ab12', changed: true, files: ['spec/tasks/T001.example.md', 'spec/STATE.md'] })
  assert.deepEqual(coordination, { branch: 'gusta', changed: true, push: { pushed: false, reason: 'no-remote' }, lost: [], unpublished: false })
  assert.match(await read(root, 'spec/tasks/T001.example.md'), /^> st:doing@261020\.ab12 \| ssot:ARCH-1/m)
  const state = await read(root, 'spec/STATE.md')
  assert.equal(taskRow(state, 'T001').st, 'doing@261020.ab12')
  // The session's row is the coordination branch's: STATE gets no active table.
  assert.doesNotMatch(state, /## active/)
  assert.deepEqual((await sessions(root)).active.map((row) => [row.tag, row.host, row.mode, row.doing, row.branch, row.commit]), [['ab12', 'mbp', 'pair', 'T001', 'main', head]])
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  const again = await run(root, 'start', 'T001', { tag: 'ab12' })
  assert.deepEqual([again.changed, again.coordination.changed], [false, false])
  await rejects(run(root, 'start', 'T001', { tag: 'zz99' }), /다른 세션/)
  // Another registered session holds T002 on the coordination branch: start is refused before any file is written.
  await vibeBeat({ targetRoot: root, tag: 'zz99', mode: 'autopilot', doing: 'T002' })
  const before = await read(root, 'spec/tasks/T002.example.md')
  await assert.rejects(run(root, 'start', 'T002', { tag: 'ab12' }), (error) => error.name === 'ClaimError' && error.owner === 'zz99' && error.reason === 'claimed')
  assert.equal(await read(root, 'spec/tasks/T002.example.md'), before)
  assert.equal(taskRow(await read(root, 'spec/STATE.md'), 'T002').st, 'todo')
})

test('start keeps a remote claim on the STATE row and only completes the task file', async (t) => {
  const { root } = await fixture(t)
  await edit(root, 'spec/STATE.md', (text) => text.replace('| T002 | example | ARCH | - | todo |', '| T002 | example | ARCH | - | doing@261019.ab12 |'))
  const started = await run(root, 'start', 'T002', { tag: 'ab12' })
  assert.equal(started.st, 'doing@261019.ab12')
  assert.deepEqual(started.files, ['spec/tasks/T002.example.md'])
})

test('start and done write st wherever it sits in the quote line', async (t) => {
  const { root } = await fixture(t)
  const file = 'spec/tasks/T001.example.md'
  await edit(root, file, (text) => text.replace('> st:todo | ssot:ARCH-1 |', '> ssot:ARCH-1 | st:todo |'))
  const started = await run(root, 'start', 'T001', { tag: 'ab12' })
  assert.deepEqual([started.changed, started.files], [true, [file, 'spec/STATE.md']])
  assert.match(await read(root, file), /^> ssot:ARCH-1 \| st:doing@261020\.ab12 \| base:ARCH@1 \| dep:- \| touches:src\/$/m)
  await edit(root, file, finish)
  const closed = await run(root, 'done', 'T001', { tag: 'ab12' })
  assert.equal(closed.st, 'done@261020')
  assert.match(await read(root, 'spec/tasks/done/T001.example.md'), /^> ssot:ARCH-1 \| st:done@261020 \| base:ARCH@1/m)
})

test('withSt rewrites the st the readers see when the quote line repeats it', async (t) => {
  const dup = '# T001\r\n> ssot:ARCH-1 | st:blocked@261019 | base:ARCH@1 | dep:- | st:todo\r\nbody\r\n'
  const written = withSt(dup, 'doing@261020.ab12')
  assert.equal(quoteFields(quoteLine(written)).get('st'), 'doing@261020.ab12')
  assert.equal(written, dup.replace('st:todo', 'st:doing@261020.ab12'))
  const { root } = await fixture(t)
  const file = 'spec/tasks/T001.example.md'
  await edit(root, file, (text) => text.replace('> st:todo | ssot:ARCH-1 |', '> ssot:ARCH-1 | st:blocked@261019 |').replace('touches:src/', 'touches:src/ | st:todo'))
  await run(root, 'start', 'T001', { tag: 'ab12' })
  assert.equal(quoteFields(quoteLine(await read(root, file))).get('st'), 'doing@261020.ab12')
})

test('start refuses unfinished deps and tasks that are not todo', async (t) => {
  const { root } = await fixture(t)
  await edit(root, 'spec/tasks/T002.example.md', (text) => text.replace('dep:-', 'dep:T001'))
  await edit(root, 'spec/STATE.md', (text) => text.replace('| T002 | example | ARCH | - | todo |', '| T002 | example | ARCH | T001 | todo |')
    .replace('| T003 | example | ARCH | - | todo |', '| T003 | example | ARCH | - | blocked@261019 |'))
  await edit(root, 'spec/tasks/T003.example.md', (text) => text.replace('st:todo', 'st:blocked@261019'))
  await rejects(run(root, 'start', 'T002', { tag: 'ab12' }), /dep.*T001/)
  await rejects(run(root, 'start', 'T003', { tag: 'ab12' }), /todo가 아니거나/)
  await rejects(run(root, 'start', 'T001', {}), /--tag/)
  await rejects(run(root, 'start', 'T009', { tag: 'ab12' }), /파일이 없습니다/)
  assert.equal(taskRow(await read(root, 'spec/STATE.md'), 'T002').st, 'todo')
})

test('done refuses unchecked acceptance or an empty result, then archives with next and log', async (t) => {
  const { root } = await fixture(t)
  await edit(root, 'spec/tasks/T002.example.md', (text) => text.replace('dep:-', 'dep:T001'))
  await edit(root, 'spec/STATE.md', (text) => text.replace('| T002 | example | ARCH | - | todo |', '| T002 | example | ARCH | T001 | todo |'))
  await vibeBeat({ targetRoot: root, tag: 'ab12', mode: 'pair', host: 'mbp' })
  await rejects(run(root, 'done', 'T001', { tag: 'ab12' }), /doing 태스크만/)
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await rejects(run(root, 'done', 'T001', { tag: 'ab12' }), /acceptance - \[ \] Works.*result: empty/)
  // template placeholders are not a result, and the at line --at writes does not fill one
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('- [ ] Works', '- [v] Works').replace(/## result\n$/, '## result\n- outcome: <what works now>\n'))
  await rejects(run(root, 'done', 'T001', { tag: 'ab12', at: 'HEAD' }), /result: empty.*outcome: <what works now>/)
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('- outcome: <what works now>\n', '- outcome: works\n- at: -\n- verified: <the checks that actually ran>\n- limits: -\n'))
  await rejects(run(root, 'done', 'T001', { tag: 'ab12' }), /result - verified: <the checks/)
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('<the checks that actually ran>', '`node --version`'))
  // only the owner closes it, unless the user ordered a takeover
  await rejects(run(root, 'done', 'T001'), /--tag/)
  await rejects(run(root, 'done', 'T001', { tag: 'zz99' }), /다른 세션.*--force-other/)
  const head = await git(root, 'rev-parse', 'HEAD')
  const closed = await run(root, 'done', 'T001', { tag: 'ab12', at: 'HEAD' })
  assert.equal(closed.st, 'done@261020')
  assert.deepEqual(closed.files, ['spec/tasks/T001.example.md', 'spec/tasks/done/T001.example.md', 'spec/STATE.md'])
  assert.deepEqual(closed.runnable, ['T002', 'T003'])
  assert.deepEqual(closed.next, ['- gusta-implement-task T002 T003', '- finish gusta-create-architecture interview'])
  const archived = await read(root, 'spec/tasks/done/T001.example.md')
  assert.match(archived, /^> st:done@261020 \|/m)
  assert.match(archived, new RegExp(`^- at: ${head}$`, 'm'))
  assert.deepEqual(await readdir(path.join(root, 'spec/tasks')).then((names) => names.filter((name) => name.startsWith('T001'))), [])
  const state = await read(root, 'spec/STATE.md')
  assert.equal(taskRow(state, 'T001'), null)
  // The log line, the released claim and the finished task waiting to land are the coordination branch's.
  assert.doesNotMatch(state, /## (log|active|inbox)/)
  assert.deepEqual([closed.coordination.branch, closed.coordination.changed], ['gusta', true])
  const doc = await sessions(root)
  assert.deepEqual(doc.log, ['- 261020 T001 done'])
  assert.deepEqual(doc.active.map((row) => [row.tag, row.doing]), [['ab12', '-']])
  assert.deepEqual(doc.unlanded, [{ id: 'T001', tag: 'ab12', branch: 'main', commit: head.slice(0, 12), at: '2026-10-20T09:00Z' }])
  const lint = await lintSpec({ targetRoot: root })
  assert.deepEqual(lint.errors, [])
  assert.deepEqual(lint.warnings.filter((warning) => /T001|next|log|active/.test(warning)), [])
  const again = await run(root, 'done', 'T001', { tag: 'ab12' })
  assert.deepEqual(again, { schemaVersion: 1, task: 'T001', st: 'done', changed: false, files: [] })
})

test('done of the last task leaves a gusta-sketch next, an explore exit closes it and --force-other takes another tag', async (t) => {
  const { root } = await fixture(t, 1)
  // Older generated lines are regenerated in the current wording.
  await edit(root, 'spec/STATE.md', (text) => text.replace('- finish gusta-create-architecture interview', '- no runnable task: plan next with ideation or gusta-create-task\n- no runnable task: plan next with gusta-plan'))
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('touches:src/', 'touches:src/ | explore:1h')
    .replace('- [ ] Works with a regression test.', '- [ ] Works with a regression test.\n- [v] exit: record the measured values'))
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace(/## result\n$/, '## result\n- outcome: measured\n- at: -\n- verified: -\n- limits: target unmet\n'))
  const closed = await run(root, 'done', 'T001', { forceOther: true })
  assert.deepEqual(closed.next, ['- no runnable task: plan next with gusta-sketch'])
  // No --tag: the closing tag is the one that held the task.
  const doc = await sessions(root)
  assert.deepEqual(doc.log, ['- 261020 T001 done'])
  assert.deepEqual(doc.unlanded.map((row) => [row.id, row.tag]), [['T001', 'ab12']])
  assert.doesNotMatch(await read(root, 'spec/STATE.md'), /## log/)
})

test('done preserves other tasks and free-form next handoffs without truncating them to three lines', async (t) => {
  const { root } = await fixture(t)
  const handoffs = [
    '- compare T001 output before continuing T003',
    '  - keep the saved reproduction',
    '- resume T002 after the external answer',
    '- no runnable task: check the saved instructions for T003',
    '- revisit supporting docs',
  ]
  await edit(root, 'spec/STATE.md', (text) => text.replace(/## next\n[\s\S]*?(?=\n## |$)/,
    `## next\n- gusta-implement-task T001 T002\n${handoffs.join('\n')}\n`))
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await edit(root, 'spec/tasks/T001.example.md', finish)
  const closed = await run(root, 'done', 'T001', { tag: 'ab12', at: 'HEAD' })
  assert.deepEqual(closed.next, ['- gusta-implement-task T003', '- gusta-implement-task T002', ...handoffs.filter((line) => line.startsWith('- '))])
  const state = await read(root, 'spec/STATE.md')
  assert.ok(state.includes(handoffs.join('\n')))
  assert.doesNotMatch(state, /^- gusta-implement-task T001\b/m)
  assert.equal(taskRow(state, 'T001'), null)
  assert.equal(taskRow(state, 'T002').st, 'todo')
  assert.equal(taskRow(state, 'T003').st, 'todo')
})

test('a target without Git keeps the session row and the log in STATE', async (t) => {
  const { root } = await fixture(t, 1)
  await rm(path.join(root, '.git'), { recursive: true, force: true })
  await vibeBeat({ targetRoot: root, tag: 'ab12', mode: 'pair', host: 'mbp' })
  const started = await run(root, 'start', 'T001', { tag: 'ab12' })
  assert.deepEqual(started, { schemaVersion: 1, task: 'T001', st: 'doing@261020.ab12', changed: true, files: ['spec/tasks/T001.example.md', 'spec/STATE.md'] })
  assert.match(await read(root, 'spec/STATE.md'), /\| ab12 \| mbp \| pair \| [^|]+ \| [^|]+ \| T001 \|/)
  await edit(root, 'spec/tasks/T001.example.md', finish)
  const closed = await run(root, 'done', 'T001', { tag: 'ab12' })
  assert.equal(closed.coordination, undefined)
  const state = await read(root, 'spec/STATE.md')
  assert.match(state, /## log\n- 261020 T001 done\n$/)
  assert.match(state, /\| ab12 \| mbp \| pair \| [^|]+ \| [^|]+ \| - \|/)
})

test('closeTasks keeps 20 log lines, replaces generated next lines and reports missing rows', () => {
  const log = Array.from({ length: 20 }, (_, index) => `- 2610${String(index).padStart(2, '0')} older ${index}`).join('\n')
  const text = `# STATE\n\n## active\n| tag | host | mode | since | at | doing |\n|---|---|---|---|---|---|\n| ab | mbp | pair | 2026-10-20T08:00Z | 2026-10-20T08:00Z | T001 |\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n| T001 | a | ARCH | - | doing@261020.ab |\n\n## next\n- gusta-implement-task T001\n\n## log\n${log}\n`
  const closed = closeTasks(text, ['T001', 'T002'], { log: '- 261020 T001 done', next: ['- inspect work board for remaining tasks'] })
  assert.deepEqual(closed.missing, ['T002'])
  assert.match(closed.text, /## next\n- inspect work board for remaining tasks\n\n## log\n- 261020 T001 done\n/)
  assert.equal(closed.text.split('\n').filter((line) => line.startsWith('- 26')).length, 20)
  assert.doesNotMatch(closed.text, /older 19/)
  // an active row doing a closed task (solo done or work-group integration) goes back to -
  assert.match(closed.text, /\| ab \| mbp \| pair \| 2026-10-20T08:00Z \| 2026-10-20T08:00Z \| - \|/)
})

test('updateTaskNext drops a closed task from an execution list with trailing or repeated spaces', () => {
  assert.deepEqual(updateTaskNext(['- gusta-implement-task T001 '], ['T001']), [])
  assert.deepEqual(updateTaskNext(['- gusta-implement-task T001  T002\t'], ['T001'], ['- gusta-implement-task T002  T003 ']),
    ['- gusta-implement-task T003', '- gusta-implement-task T002'])
  assert.deepEqual(updateTaskNext(['- no runnable task: resolve blocked, parked or deps '], ['T001'], ['- gusta-implement-task T002']), ['- gusta-implement-task T002'])
  // prose and a nested handoff are not plain execution lists
  const kept = ['- gusta-implement-task T001 after the review ', '- gusta-implement-task T001 ', '  - keep the saved reproduction']
  assert.deepEqual(updateTaskNext(kept, ['T001']), kept)
})

const board = (rows, next) => `# STATE\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n${rows.map((id) => `| ${id} | a | ARCH | - | todo |\n`).join('')}\n## next\n${next.map((line) => `${line}\n`).join('')}`

test('dropDoneTasks clears rows and next of done tasks, and leaves a STATE without them as it is', () => {
  const none = '- no runnable task: resolve blocked, parked or deps'
  assert.equal(dropDoneTasks(board(['T001', 'T002'], ['- gusta-implement-task T002 T001']), ['T002']), board(['T001'], ['- gusta-implement-task T001']))
  // the row went already and only the line is left
  assert.equal(dropDoneTasks(board(['T001'], ['- gusta-implement-task T002', none]), ['T002']), board(['T001'], [none]))
  assert.equal(dropDoneTasks(board([], ['- gusta-implement-task T002']), ['T002']), board([], ['- no runnable task: plan next with gusta-sketch']))
  const other = `${board(['T001'], [none])}\n\n`
  assert.equal(dropDoneTasks(other, ['T002']), other)
})

test('reopenTasks undoes a close exactly and keeps the planning written with it', () => {
  const before = board(['T001', 'T002', 'T003'], ['- gusta-implement-task T002 T001', '- ask the owner'])
  const close = (text) => closeTasks(text, ['T002'], { next: (lines) => updateTaskNext(lines, ['T002'], ['- gusta-implement-task T001 T003']) }).text
  assert.equal(reopenTasks(close(before), before, ['T002']), before)
  const planned = close(before).replace('\n\n## next\n', '\n| T004 | a | ARCH | - | todo |\n\n## next\n- gusta-implement-task T004\n- a new note\n').replace('- ask the owner\n', '')
  assert.equal(reopenTasks(planned, before, ['T002']), board(['T001', 'T002', 'T003', 'T004'], ['- gusta-implement-task T004', '- gusta-implement-task T002 T001', '- a new note']))
})

test('done refuses at and limits placeholders unless --at replaces at', async (t) => {
  const { root } = await fixture(t, 1)
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('- [ ] Works', '- [v] Works')
    .replace(/## result\n$/, '## result\n- outcome: works\n- at: <git commit SHA>\n- verified: `node --version`\n- limits: <what is still open, or ->\n'))
  await rejects(run(root, 'done', 'T001', { tag: 'ab12' }), /result - at: <git commit SHA>.*result - limits: </)
  await rejects(run(root, 'done', 'T001', { tag: 'ab12', at: '-' }), /^(?!.*- at: <).*result - limits: </)
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('- limits: <what is still open, or ->', '- limits: -'))
  const closed = await run(root, 'done', 'T001', { tag: 'ab12', at: '-' })
  assert.match(await read(root, closed.files[1]), /^- at: -$/m)
})

test('done refuses --at when the task has no result section', async (t) => {
  const { root } = await fixture(t, 1)
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await edit(root, 'spec/tasks/T001.example.md', (text) => text.replace('- [ ] Works', '- [v] Works').replace(/\n## result\n$/, ''))
  await rejects(run(root, 'done', 'T001', { tag: 'ab12', at: 'HEAD' }), /result: empty/)
  assert.doesNotMatch(await read(root, 'spec/tasks/T001.example.md'), /## result/)
})

test('vibe task CLI prints JSON and errors as JSON', async (t) => {
  const source = await fixture(t)
  const { root } = await prepareSessionWorkspace({ targetRoot: source.root, tag: 'ab12' })
  // The session worktree of a start session: the conversation that opened it is refused (exit 1, JSON),
  // a unit session of its loop (GUSTA_VIBE_UNIT=1) starts the task. done is never guarded.
  const conversation = { ...process.env, GUSTA_VIBE_UNIT: '' }, unit = { ...process.env, GUSTA_VIBE_UNIT: '1' }
  const inline = await execute(process.execPath, [cli, 'vibe', 'task', 'start', 'T001', '--tag', 'ab12', '--target', root], { env: conversation }).catch((error) => error)
  assert.equal(inline.code, 1)
  assert.match(JSON.parse(inline.stdout).error, /시작 대화는 태스크를 직접 시작하지 않습니다/)
  assert.match(JSON.parse(inline.stdout).details[0], /^vibe loop --tag ab12 --json /)
  const started = await execute(process.execPath, [cli, 'vibe', 'task', 'start', 'T001', '--tag', 'ab12', '--target', root], { env: unit })
  assert.equal(JSON.parse(started.stdout).st.startsWith('doing@'), true)
  const refused = await execute(process.execPath, [cli, 'vibe', 'task', 'done', 'T001', '--tag', 'ab12', '--target', root], { env: conversation }).catch((error) => error)
  assert.equal(refused.code, 1)
  assert.match(JSON.parse(refused.stdout).error, /acceptance/)
})

// The conversation that opened a start session delegates; it does not start a task.
test('start is refused for the start conversation in its session worktree, and only there', async (t) => {
  const source = await fixture(t, 3, { apart: true })
  const { root } = await prepareSessionWorkspace({ targetRoot: source.root, kind: 'start', tag: 'ab12' })
  const start = (target, tag, env, task = 'T001') => vibeTask({ targetRoot: target, step: 'start', task, tag }, { ...clock, env })
  const before = await read(root, 'spec/STATE.md')
  await assert.rejects(start(root, 'ab12', {}), (error) => {
    assert.match(error.message, /^시작 대화는 태스크를 직접 시작하지 않습니다\. 구현은 호스트\(vibe loop\)가 띄우는 단위 세션에 맡기세요\.$/)
    assert.match(error.details[0], /^vibe loop --tag ab12 --json .*--tasks T001/)
    assert.match(error.details[1], /경량 경로.*태스크 없이/)
    return true
  })
  // Refused before anything is written or claimed.
  assert.equal(await read(root, 'spec/STATE.md'), before)
  assert.match(await read(root, 'spec/tasks/T001.example.md'), /^> st:todo /m)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.deepEqual((await sessions(root).catch(() => ({ active: [] }))).active.filter((row) => row.doing === 'T001'), [])
  // A unit session of the loop starts its task in the same worktree.
  assert.match((await start(root, 'ab12', { GUSTA_VIBE_UNIT: '1' })).st, /^doing@261020\.ab12$/)
  // So does a unit whose tool dropped the environment: this tag's loop host is alive.
  const runtime = path.join(await git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'gusta/v1/loops/ab12')
  await mkdir(runtime, { recursive: true })
  await writeFile(path.join(runtime, 'loop.json'), JSON.stringify({ runId: 'r1', tag: 'ab12', cwd: root, running: true, pid: process.pid }))
  assert.match((await start(root, 'ab12', {}, 'T002')).st, /^doing@261020\.ab12$/)
  // A loop that ended is not a unit: refused again.
  await writeFile(path.join(runtime, 'loop.json'), JSON.stringify({ runId: 'r1', tag: 'ab12', cwd: root, running: false, pid: process.pid }))
  await assert.rejects(start(root, 'ab12', {}, 'T003'), /시작 대화는 태스크를 직접 시작하지 않습니다/)
  // Closing is not implementing: done reaches its own checks (here: acceptance still open).
  await rejects(vibeTask({ targetRoot: root, step: 'done', task: 'T001', tag: 'ab12' }, { ...clock, env: {} }), /acceptance/)
  // Another tag in that worktree is not the session that opened it (a group or attempt worktree
  // carries a start marker of its own tag), and a checkout without a marker is a plain interactive session.
  assert.match((await start(root, 'cd34', {}, 'T003')).st, /^doing@261020\.cd34$/)
  const plain = await fixture(t)
  assert.match((await start(plain.root, 'ab12', {})).st, /^doing@261020\.ab12$/)
  // Another kind of session (self-improve) implements in its own worktree.
  const other = await fixture(t)
  const improve = await prepareSessionWorkspace({ targetRoot: other.root, kind: 'self-improve', tag: 'ef56' })
  assert.match((await start(improve.root, 'ef56', {})).st, /^doing@261020\.ef56$/)
})

// The refusal points to `vibe loop`, so it never fires where `vibe loop` itself refuses: a checkout
// whose work mode is not single. A work group adopted in the session worktree keeps it in mode
// `group`, and what that group leaves to its owner session (work next `main-session`) starts there.
test('start is allowed for the start conversation while a work group is adopted in its session worktree', async (t) => {
  const source = await fixture(t, 3, { apart: true })
  await edit(source.root, 'spec/tasks/T003.example.md', (text) => text.replace('touches:src/T003.js', 'touches:src/T003.js | explore:1h')
    .replace('- [ ] Works with a regression test.', '- [ ] Works with a regression test.\n- [ ] exit: record the measured values'))
  await git(source.root, 'commit', '-qam', 'explore task')
  const { root } = await prepareSessionWorkspace({ targetRoot: source.root, kind: 'start', tag: 'ab12' })
  const start = (target, task, injected = {}, tag = 'ab12') => vibeTask({ targetRoot: target, step: 'start', task, tag }, { ...clock, env: {}, ...injected })
  const mode = (value, seen = []) => ({ inspectWork: async (options) => { seen.push(options.targetRoot); return { mode: value } } })
  const unread = { inspectWork: () => assert.fail('the work mode is read only when every other sign says start conversation') }
  // Work mode single (vibe loop runs here): still refused. The mode is read for this checkout.
  const seen = []
  await assert.rejects(start(root, 'T003', mode('single', seen)), /시작 대화는 태스크를 직접 시작하지 않습니다/)
  assert.deepEqual(seen, [root])
  await assert.rejects(start(root, 'T003'), /시작 대화는 태스크를 직접 시작하지 않습니다/)
  // The session adopts a work group: the checkout is the group's planning space, where vibe loop refuses to run.
  const group = await startWork({ targetRoot: root, name: 'feature', verify: ['node --version'] })
  assert.deepEqual([group.path, group.managed], [root, false])
  assert.deepEqual((await workBoard({ targetRoot: root, work: group.id })).tasks.filter((task) => task.mainSession).map((task) => task.id), ['T003'])
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'ab12', provider: 'claude', maxUnits: 1 }, { execute: () => assert.fail('no unit starts') }), /vibe loop는 단독 checkout에서 실행하세요/)
  // So the conversation starts the explore task the group left to it.
  assert.match((await start(root, 'T003')).st, /^doing@261020\.ab12$/)
  // The other signs decide before the work mode, as before: a unit session, another tag in this
  // worktree, a work-group worker's checkout and a plain interactive checkout never read it.
  assert.match((await start(root, 'T001', { ...unread, env: { GUSTA_VIBE_UNIT: '1' } })).st, /^doing@261020\.ab12$/)
  assert.match((await start(root, 'T002', unread, 'cd34')).st, /^doing@261020\.cd34$/)
  const plain = await fixture(t)
  assert.match((await start(plain.root, 'T001', unread)).st, /^doing@261020\.ab12$/)
  const other = await fixture(t)
  const session = await prepareSessionWorkspace({ targetRoot: other.root, kind: 'start', tag: 'ef56' })
  const worker = await claimWork({ targetRoot: session.root, work: (await startWork({ targetRoot: session.root, name: 'lanes', verify: ['node --version'] })).id, task: 'T001', owner: 'w1' })
  const claimed = await start(worker.workspace, 'T001', unread, 'ef56')
  assert.deepEqual([claimed.st, claimed.coordination], ['doing@261020.ef56', { skipped: 'worker-checkout' }])
})

test('the CLI takes several tasks for gaps, lists the command, and keeps its options off the other steps', async (t) => {
  const { root } = await fixture(t)
  const call = async (...args) => {
    const { stdout, code = 0 } = await execute(process.execPath, [cli, 'vibe', ...args, '--target', root]).catch((error) => error)
    return { code, stdout }
  }
  const refused = async (...args) => {
    const { code, stdout } = await call('task', ...args)
    assert.equal(code, 1)
    return JSON.parse(stdout).error
  }
  // Both IDs arrive: the refusal names each.
  assert.match(await refused('gaps', 'T098', 'T099'), /T098, T099/)
  assert.match(await refused('gaps'), /vibe task gaps <T###>/)
  assert.match(await refused('unknown'), /vibe task gaps <T###>/)
  const before = await read(root, 'spec/tasks/T001.example.md')
  assert.match(await refused('done', 'T001', '--tag', 'ab12', '--dry-run', '--timeout-ms', '5'), /--timeout-ms, --dry-run.*vibe task gaps/)
  assert.equal(await read(root, 'spec/tasks/T001.example.md'), before)
  const difficulty = await execute(process.execPath, [cli, 'vibe', 'task', 'gaps', 'T001', '--difficulty', 'hard']).catch((error) => error)
  assert.equal(difficulty.code, 1)
  assert.match(`${difficulty.stdout}${difficulty.stderr}`, /지원하지 않는 옵션: --difficulty/)
  const help = (await execute(process.execPath, [cli, 'vibe', '--help'])).stdout
  const docs = await readFile(new URL('../docs/cli.md', import.meta.url), 'utf8')
  for (const text of [help, docs]) for (const word of ['vibe task gaps', '--provider', '--model', '--effort', '--parallel', '--timeout-ms', '--dry-run']) assert.ok(text.includes(word), word)
})
