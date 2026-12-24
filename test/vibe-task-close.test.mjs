import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { vibeTask } from './helpers/unit-policy.mjs'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { taskRow } from '../src/state-doc.mjs'

// `vibe task done` closing in one call: --accept-all and --result-file write what the session would
// have written into the task file by hand, --commit commits exactly the files the close wrote and
// reports the spec lint. Without the three flags the command is the one test/vibe-task.test.mjs covers.
const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const clock = { now: () => new Date('2026-10-20T09:00:00Z') }
const run = (root, step, task, extra = {}, injected = {}) => vibeTask({ targetRoot: root, step, task, ...extra }, { ...clock, ...injected })
const read = (root, file) => readFile(path.join(root, file), 'utf8')
async function edit(root, file, change) { await writeFile(path.join(root, file), change(await read(root, file))) }
const TASK = 'spec/tasks/T001.example.md', ARCHIVE = 'spec/tasks/done/T001.example.md', STATE = 'spec/STATE.md'
// The result section as the task template leaves it: every line a placeholder.
const PLACEHOLDERS = '## result\n- outcome: <what works now>\n- at: <git commit SHA the checks ran on, or ->\n- verified: <the checks that actually ran>\n- limits: <what is still open, or ->\n'
const committedPaths = async (root) => (await git(root, 'diff-tree', '--no-commit-id', '--name-status', '-r', '--no-renames', 'HEAD')).split('\n')
const resultFile = async (temporary, text, name = 'result.md') => { const file = path.join(temporary, name); await writeFile(file, text); return file }

test('done --accept-all --result-file --commit closes a doing task in one call (CLI)', async (t) => {
  const { root, temporary } = await fixture(t)
  // A task of ordinary length: the close changes little of it, so Git reads the move as a rename.
  const notes = Array.from({ length: 30 }, (_, index) => `- note ${index + 1}: keep the parser pure and inject the clock`).join('\n')
  await edit(root, TASK, (text) => text.replace('- [ ] Works with a regression test.', '- [ ] Works with a regression test.\n  - [ ] Covers the empty input.\n- [x] Dropped by the SSOT.')
    .replace('## impl notes\n- -\n', `## impl notes\n${notes}\n`).replace(/## result\n$/, PLACEHOLDERS))
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await writeFile(path.join(root, 'app.js'), '// implementation\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'Implement T001')
  const implementation = await git(root, 'rev-parse', 'HEAD')
  // What the session staged or left lying around is not the close's to commit.
  await writeFile(path.join(root, 'staged.txt'), 'staged\n'); await git(root, 'add', 'staged.txt')
  await writeFile(path.join(root, 'scratch.txt'), 'scratch\n')
  // Only the first line of each result key is read; `- at:` is --at's, here the implementation commit.
  const file = await resultFile(temporary, 'notes to self\n- outcome: works\n- at: never read from here\n  - verified: `node --version`\n- limits: -\n- agent-acceptance: AC2 not-run (integration, owner)\n- outcome: a repeated key is ignored\n')
  const message = 'Close T001: example works\n\nSecond paragraph.'
  const { stdout } = await execute(process.execPath, [cli, 'vibe', 'task', 'done', 'T001', '--tag', 'ab12', '--at', 'HEAD', '--accept-all', '--result-file', file, '--commit', message, '--target', root])
  const closed = JSON.parse(stdout)
  assert.match(closed.st, /^done@\d{6}$/)
  assert.deepEqual(closed.files, [TASK, ARCHIVE, STATE])
  const archived = await read(root, ARCHIVE)
  assert.match(archived, /^> st:done@\d{6} \|/m)
  assert.ok(archived.includes('## acceptance\n- [v] Works with a regression test.\n  - [v] Covers the empty input.\n- [x] Dropped by the SSOT.\n'), archived)
  assert.ok(archived.endsWith(`## result\n- outcome: works\n- at: ${implementation}\n- verified: \`node --version\`\n- limits: -\n- agent-acceptance: AC2 not-run (integration, owner)\n`), archived)
  assert.deepEqual((await readdir(path.join(root, 'spec/tasks'))).filter((name) => name.startsWith('T001')), [])
  assert.equal(taskRow(await read(root, STATE), 'T001'), null)
  // One commit on top of the implementation, holding exactly the three files of the close.
  assert.match(closed.commit, /^[0-9a-f]{40,64}$/)
  assert.equal(closed.commit, await git(root, 'rev-parse', 'HEAD'))
  assert.equal(await git(root, 'rev-parse', 'HEAD^'), implementation)
  assert.equal(await git(root, 'log', '-1', '--format=%B'), message)
  assert.deepEqual(await committedPaths(root), [`M\t${STATE}`, `D\t${TASK}`, `A\t${ARCHIVE}`])
  assert.match(await git(root, 'show', '--format=', '--name-status', '-M', 'HEAD'), new RegExp(`^R\\d+\\t${TASK}\\t${ARCHIVE}$`, 'm'))
  assert.deepEqual((await git(root, 'status', '--porcelain')).split('\n'), ['A  staged.txt', '?? scratch.txt'])
  assert.deepEqual(closed.lint, { ok: true, errors: 0 })
})

test('done refuses an unreadable result file, a blank commit message and a result the file does not fill, before anything is written', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await run(root, 'start', 'T001', { tag: 'ab12' })
  await git(root, 'commit', '-qam', 'start T001')
  const before = await read(root, TASK), head = await git(root, 'rev-parse', 'HEAD')
  const flags = { tag: 'ab12', at: 'HEAD', acceptAll: true, commit: 'Close T001' }
  const missing = path.join(temporary, 'missing.md')
  await assert.rejects(run(root, 'done', 'T001', { ...flags, resultFile: missing }), (error) => {
    assert.equal(error.message, '--result-file을 읽지 못했습니다.')
    assert.deepEqual(error.details, [missing, 'ENOENT'])
    return true
  })
  const filled = await resultFile(temporary, '- outcome: works\n- verified: `node --version`\n- limits: -\n')
  await assert.rejects(run(root, 'done', 'T001', { ...flags, resultFile: filled, commit: ' \n' }), /--commit에는 커밋 메시지가 필요합니다/)
  // A file without result lines fills nothing: the close judges the task as it stands (boxes ticked, result empty).
  const empty = await resultFile(temporary, 'outcome: works\n- at: abc1234\n', 'no-lines.md')
  await assert.rejects(run(root, 'done', 'T001', { ...flags, resultFile: empty }), (error) => {
    assert.deepEqual(error.details, ['result: empty'])
    return true
  })
  // A task without ## result is not given one.
  await edit(root, TASK, (text) => text.replace(/\n## result\n$/, ''))
  await assert.rejects(run(root, 'done', 'T001', { ...flags, resultFile: filled }), (error) => error.details.includes('result: empty'))
  assert.doesNotMatch(await read(root, TASK), /## result|\[v\]/)
  await edit(root, TASK, () => before)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.equal(taskRow(await read(root, STATE), 'T001').st, 'doing@261020.ab12')
})

test('--accept-all leaves an explore exit line open, --result-file adds the lines an empty result lacks and --commit reports failing lint', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await edit(root, TASK, (text) => text.replace('touches:src/', 'touches:src/ | explore:1h')
    .replace('- [ ] Works with a regression test.', '- [ ] Works with a regression test.\n- [ ] exit: record the measured values')
    .replace('## impl notes\n- -\n', '## impl notes\n- [ ] a box outside acceptance stays as written\n'))
  await git(root, 'commit', '-qam', 'explore task')
  await run(root, 'start', 'T001', { tag: 'ab12' })
  const file = await resultFile(temporary, '- limits: -\r\n- at: abc1234\r\n- verified: -\r\n- outcome: measured\r\n')
  const errors = Array.from({ length: 7 }, (_, index) => `STATE.md: error ${index + 1}`)
  const linted = []
  const closed = await run(root, 'done', 'T001', { tag: 'ab12', acceptAll: true, resultFile: file, commit: 'Close T001: measured' },
    { lint: async (options) => { linted.push(options); return { ok: false, errors, warnings: [], reviewHints: [] } } })
  const archived = await read(root, ARCHIVE)
  assert.ok(archived.includes('## acceptance\n- [v] Works with a regression test.\n- [ ] exit: record the measured values\n\n## impl notes\n- [ ] a box outside acceptance stays as written\n'), archived)
  // Lines land in the FORMAT order whatever the file's order; no --at, no at line.
  assert.ok(archived.endsWith('## result\n- outcome: measured\n- verified: -\n- limits: -\n'), archived)
  assert.deepEqual(linted, [{ targetRoot: root }])
  assert.deepEqual(closed.lint, { ok: false, errors: 7, lines: errors.slice(0, 5) })
  // The start was never committed: the close commit still carries the task out of tasks/ and into done/.
  assert.equal(closed.commit, await git(root, 'rev-parse', 'HEAD'))
  assert.deepEqual(await committedPaths(root), [`M\t${STATE}`, `D\t${TASK}`, `A\t${ARCHIVE}`])
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('--commit names the moved task file only where Git has it, and a failed commit leaves the close on disk', async (t) => {
  const { root, temporary } = await fixture(t, 2)
  const file = await resultFile(temporary, '- outcome: works\n- verified: `node --version`\n- limits: -\n')
  const flags = { tag: 'ab12', at: 'HEAD', acceptAll: true, resultFile: file }
  // A task written in this checkout and never added: nothing of it to remove from the index.
  const fresh = 'spec/tasks/T009.fresh.md'
  await writeFile(path.join(root, fresh), (await read(root, TASK)).replace('# T001', '# T009'))
  await edit(root, STATE, (text) => text.replace('| T002 | example | ARCH | - | todo |', '| T002 | example | ARCH | - | todo |\n| T009 | fresh | ARCH | - | todo |'))
  await run(root, 'start', 'T009', { tag: 'ab12' })
  const base = await git(root, 'rev-parse', 'HEAD')
  const first = await run(root, 'done', 'T009', { ...flags, commit: 'Close T009: fresh' })
  assert.equal(first.commit, await git(root, 'rev-parse', 'HEAD'))
  assert.deepEqual(await committedPaths(root), [`M\t${STATE}`, 'A\tspec/tasks/done/T009.fresh.md'])
  // An empty result gets its lines in the FORMAT order: the line --at writes sits after outcome.
  assert.ok((await read(root, 'spec/tasks/done/T009.fresh.md')).endsWith(`## result\n- outcome: works\n- at: ${base}\n- verified: \`node --version\`\n- limits: -\n`))
  assert.equal(await git(root, 'status', '--porcelain'), '')
  // Git cannot take the index: the error names the files, and the close itself stands.
  await run(root, 'start', 'T001', { tag: 'ab12' })
  const head = await git(root, 'rev-parse', 'HEAD')
  const lock = path.join(root, '.git/index.lock')
  await writeFile(lock, '')
  await assert.rejects(run(root, 'done', 'T001', { ...flags, commit: 'Close T001: works' }), (error) => {
    assert.match(error.message, /^마감 커밋을 만들지 못했습니다 — 태스크는 닫혔으니/)
    assert.deepEqual(error.details.slice(0, 3), [TASK, ARCHIVE, STATE])
    assert.match(error.details[3], /index\.lock/)
    return true
  })
  await rm(lock)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.match(await read(root, ARCHIVE), /^> st:done@261020 \|/m)
  assert.equal(taskRow(await read(root, STATE), 'T001'), null)
  // The task is closed: another call has nothing to write or commit.
  assert.deepEqual(await run(root, 'done', 'T001', { ...flags, commit: 'Close T001: works' }), { schemaVersion: 1, task: 'T001', st: 'done', changed: false, files: [] })
})
