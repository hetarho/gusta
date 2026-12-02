import test from 'node:test'
import { vibeTask } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'

import { vibeBeat } from '../src/vibe.mjs'
import { prepareSessionWorkspace } from '../src/session-workspace.mjs'
import { closeTasks, taskRow } from '../src/state-doc.mjs'
import { readSessions } from '../src/coord-doc.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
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
  const started = await execute(process.execPath, [cli, 'vibe', 'task', 'start', 'T001', '--tag', 'ab12', '--target', root])
  assert.equal(JSON.parse(started.stdout).st.startsWith('doing@'), true)
  const refused = await execute(process.execPath, [cli, 'vibe', 'task', 'done', 'T001', '--tag', 'ab12', '--target', root]).catch((error) => error)
  assert.equal(refused.code, 1)
  assert.match(JSON.parse(refused.stdout).error, /acceptance/)
})
