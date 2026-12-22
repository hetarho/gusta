import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, access, mkdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { toolkitAdd, toolkitUpdate, toolkitRemove, toolkitStatus } from '../src/toolkit.mjs'
import { parseKit, parseIntake } from '../src/toolkit-doc.mjs'
import { storedSecrets } from '../src/toolkit-secrets.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, ANSWERS, injected, kitCopy, template, grepRepo, cli } from './helpers/toolkit-fixture.mjs'

const read = (root, file) => readFile(path.join(root, file), 'utf8')
const present = (file) => access(file).then(() => true, () => false)
const quote = (text) => text.split('\n').find(line => line.startsWith('> '))
const add = (root, temporary, options = {}, extra = {}) => toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`], ...options }, injected(temporary, extra))
const commit = async (root, message) => { await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', message) }
const EXPLORE = '- [ ] measured. Method: deterministic check at the task stage.\n- [ ] exit: record the measurement and finish'

// What a session leaves in a checkout when it starts a task: doing in the file and in the STATE row.
async function markDoing(root, id, tag = 'ab') {
  const name = (await readdir(path.join(root, 'spec/tasks'))).find((file) => file.startsWith(`${id}.`))
  await writeFile(path.join(root, 'spec/tasks', name), (await read(root, `spec/tasks/${name}`)).replace('st:todo', `st:doing@261210.${tag}`))
  await writeFile(path.join(root, 'spec/STATE.md'), (await read(root, 'spec/STATE.md')).replace(new RegExp(`^(\\| ${id} \\|.*\\|) todo \\|$`, 'm'), `$1 doing@261210.${tag} |`))
}
// Version 2: every template reworded, a new question, a new task after tune, one payload file replaced, one dropped, one added.
const v2 = (temporary, edit = () => {}) => kitCopy(temporary, 'v2', (m) => {
  m.version = '2.0.0'
  m.intake.push({ id: 'channel', question: 'Where is the report published?', type: 'text', required: true })
  m.tasks.push({ key: 'publish', template: 'templates/publish.md', dep: ['tune'] })
  m.files = [{ from: 'assets/guide.md', to: 'guide.md' }, { from: 'assets/extra.md', to: 'extra.md' }]
  edit(m)
}, {
  'templates/prepare.md': template('Prepare inputs again', { goal: 'Version 2 prepare.' }),
  'templates/build.md': template('Build the report again', { goal: 'Version 2 build after {{task.prepare}}.' }),
  'templates/tune.md': template('Tune for {{intake.channel}}', { goal: 'Version 2 tune after {{task.build}}, kit {{kit.version}}.', acceptance: EXPLORE }),
  'templates/publish.md': template('Publish the report', { goal: 'Publish `{{intake.label}}` to {{intake.channel}} after {{task.tune}}.' }),
  'assets/guide.md': '# Guide\nVersion 2.\n', 'assets/extra.md': '# Extra\n',
})
// prepare done (T002, archived), build doing (T003), tune untouched (T004).
async function inProgress(t) {
  const project = await fixture(t, 1)
  await add(project.root, project.temporary)
  await archiveTask(project.root, 'T002')
  await markDoing(project.root, 'T003')
  await commit(project.root, 'T002 done, T003 started')
  return project
}

test('update rewrites only tasks that were not started: a doing and a done task keep every byte and their version', async (t) => {
  const { root, temporary } = await inProgress(t)
  const before = { done: await read(root, 'spec/tasks/done/T002.sample-kit-prepare.md'), doing: await read(root, 'spec/tasks/T003.sample-kit-build.md'), todo: await read(root, 'spec/tasks/T004.sample-kit-tune.md'), row: (await read(root, 'spec/STATE.md')).match(/^\| T003 .*$/m)[0] }
  const kit = await v2(temporary)

  // The new required question has no answer yet: refused, naming it, with nothing changed.
  const head = await git(root, 'rev-parse', 'HEAD')
  const refused = await toolkitUpdate({ path: kit, targetRoot: root }, injected(temporary)).catch((error) => error)
  assert.deepEqual(refused.details, ['intake channel'])
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head); assert.equal(await git(root, 'status', '--porcelain'), '')

  // label is given again with another value: the answer fixed at install stays. The secret is the stored one.
  const result = await toolkitUpdate({ path: kit, targetRoot: root, answersValue: { label: 'changed label', channel: 'the weekly list' } }, injected(temporary))
  assert.deepEqual(result.kit, { name: 'sample-kit', version: '2.0.0', title: 'Sample kit', from: '1.0.0' })
  assert.deepEqual(result.tasks.map(({ key, id, action, st, version }) => ({ key, id, action, st, version })), [
    { key: 'prepare', id: 'T002', action: 'keep', st: 'done@261112', version: '1.0.0' },
    { key: 'build', id: 'T003', action: 'keep', st: 'doing@261210.ab', version: '1.0.0' },
    { key: 'tune', id: 'T004', action: 'rewrite', st: 'todo', version: '2.0.0' },
    { key: 'publish', id: 'T005', action: 'new', st: 'todo', version: '2.0.0' }])

  // Started and finished: byte for byte, still at the version they were written from.
  assert.equal(await read(root, 'spec/tasks/done/T002.sample-kit-prepare.md'), before.done)
  assert.equal(await read(root, 'spec/tasks/T003.sample-kit-build.md'), before.doing)
  assert.match(quote(before.doing), /st:doing@261210\.ab .* kit:sample-kit@1\.0\.0$/)
  assert.equal((await read(root, 'spec/STATE.md')).match(/^\| T003 .*$/m)[0], before.row)
  // Not started: same number, new text, new version, deps over the final set.
  const tune = await read(root, 'spec/tasks/T004.sample-kit-tune.md')
  assert.notEqual(tune, before.todo)
  assert.equal(tune.split('\n').find(line => line.startsWith('# ')), '# T004 Tune for the weekly list')
  assert.equal(quote(tune), '> st:todo | ssot:- | base:ARCH@1 | dep:T003 | touches:out/ src/sample/ | explore:30m | run:- | kit:sample-kit@2.0.0')
  assert.match(tune, /Version 2 tune after T003, kit 2\.0\.0\./)
  const publish = await read(root, 'spec/tasks/T005.sample-kit-publish.md')
  assert.equal(quote(publish), '> st:todo | ssot:- | base:ARCH@1 | dep:T004 | touches:out/ src/sample/ | explore:- | run:- | kit:sample-kit@2.0.0')
  assert.match(publish, /Publish `weekly digest` to the weekly list after T004\./)
  const state = await read(root, 'spec/STATE.md')
  assert.match(state, /\| T004 \| Tune for the weekly list \| ARCH \| T003 \| todo \|\n\| T005 \| Publish the report \| ARCH \| T004 \| todo \|/)

  // Records: the kit at 2.0.0, each task at the version its text came from.
  const record = parseKit(await read(root, 'spec/kits/sample-kit/KIT.md'))
  assert.equal(record.version, '2.0.0'); assert.match(record.st, /^installed@\d{6}$/)
  assert.deepEqual(record.tasks, [{ key: 'prepare', task: 'T002', version: '1.0.0', st: 'done@261112' }, { key: 'build', task: 'T003', version: '1.0.0', st: 'doing@261210.ab' },
    { key: 'tune', task: 'T004', version: '2.0.0', st: 'todo' }, { key: 'publish', task: 'T005', version: '2.0.0', st: 'todo' }])
  const intake = parseIntake(await read(root, 'spec/kits/sample-kit/INTAKE.md'))
  assert.equal(intake.kit, 'sample-kit@2.0.0')
  assert.deepEqual(intake.answers, [{ id: 'label', value: 'weekly digest' }, { id: 'mode', value: 'alpha' }, { id: 'tune', value: 'false' }, { id: 'budget', value: '-' }, { id: 'channel', value: 'the weekly list' }])
  assert.equal(intake.secrets[0].state, 'provided')

  // Payload: replaced and added; the file version 2 dropped stays while a started task may still read it.
  assert.equal(await read(root, 'spec/kits/sample-kit/files/guide.md'), '# Guide\nVersion 2.\n')
  assert.equal(await present(path.join(root, 'spec/kits/sample-kit/files/extra.md')), true)
  assert.equal(await present(path.join(root, 'spec/kits/sample-kit/files/data/table.json')), true)
  assert.deepEqual(result.payload, { dir: 'spec/kits/sample-kit/files', files: 2, kept: ['data/table.json'] })

  assert.equal(await git(root, 'log', '-1', '--format=%s'), 'gusta toolkit update sample-kit@2.0.0: T004 T005')
  assert.ok((await git(root, 'diff', '--name-only', 'HEAD~1', 'HEAD')).split('\n').every((file) => file.startsWith('spec/')))
  assert.equal(await git(root, 'status', '--porcelain'), ''); assert.equal(result.planPush.ok, true)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  assert.deepEqual(await grepRepo(root, SECRET), [])

  const status = (await toolkitStatus({ targetRoot: root }, injected(temporary))).kits[0]
  assert.deepEqual(status.tasks.map(({ id, version, st }) => `${id} ${version} ${st}`), ['T002 1.0.0 done@261112', 'T003 1.0.0 doing@261210.ab', 'T004 2.0.0 todo', 'T005 2.0.0 todo'])
})

test('update refuses a version that is not newer, a kit that is not installed, and an invalid package', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await assert.rejects(toolkitUpdate({ path: KIT, targetRoot: root, answersValue: ANSWERS }, injected(temporary)), /sample-kit이 설치돼 있지 않습니다 — gusta toolkit add/)
  await add(root, temporary)
  const head = await git(root, 'rev-parse', 'HEAD')
  await assert.rejects(toolkitUpdate({ path: KIT, targetRoot: root }, injected(temporary)), /설치된 버전\(1\.0\.0\)보다 새 버전이 필요합니다: 1\.0\.0/)
  const older = await kitCopy(temporary, 'older', (m) => { m.version = '0.9.0' })
  await assert.rejects(toolkitUpdate({ path: older, targetRoot: root }, injected(temporary)), /새 버전이 필요합니다: 0\.9\.0/)
  const invalid = await kitCopy(temporary, 'invalid', (m) => { m.version = '2.0.0'; m.tasks[0].judgment = 'medium' })
  await assert.rejects(toolkitUpdate({ path: invalid, targetRoot: root }, injected(temporary)), /gusta toolkit lint/)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head); assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('update leaves alone a task another session holds on the coordination branch, though this checkout still says todo', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n')
  await commit(root, 'land')
  await add(root, temporary)
  // A session in its own worktree starts the kit's first task: only the coordination branch knows.
  const session = path.join(temporary, 'session')
  await git(root, 'worktree', 'add', '-q', '-b', 'work-ab', session)
  const started = await vibeTask({ step: 'start', task: 'T002', tag: 'ab', targetRoot: session })
  assert.match(started.st, /^doing@\d{6}\.ab$/)
  assert.match(quote(await read(root, 'spec/tasks/T002.sample-kit-prepare.md')), /st:todo/)
  const before = await read(root, 'spec/tasks/T002.sample-kit-prepare.md')
  const result = await toolkitUpdate({ path: await v2(temporary), targetRoot: root, answersValue: { channel: 'the weekly list' } }, injected(temporary))
  assert.deepEqual(result.tasks.map(({ id, action, version }) => `${id} ${action} ${version}`), ['T002 keep 1.0.0', 'T003 rewrite 2.0.0', 'T004 rewrite 2.0.0', 'T005 new 2.0.0'])
  assert.equal(await read(root, 'spec/tasks/T002.sample-kit-prepare.md'), before)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
})

test('update drops a removed key only when its task was not started and nothing that stays waits on it', async (t) => {
  const { root, temporary } = await inProgress(t)
  // A task planned by hand waits on the kit's tune (T004).
  await writeFile(path.join(root, 'spec/tasks/T009.follow.md'), template('T009 follow up').replace('# T009 follow up\n', '# T009 follow up\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:T004\n'))
  await writeFile(path.join(root, 'spec/STATE.md'), (await read(root, 'spec/STATE.md')).replace('\n## next', '| T009 | follow up | ARCH | T004 | todo |\n\n## next'))
  await commit(root, 'T009')
  const slim = (name, version, keys) => kitCopy(temporary, name, (m) => { m.version = version; m.tasks = m.tasks.filter((task) => keys.includes(task.key)).map((task) => ({ ...task, dep: (task.dep ?? []).filter((dep) => keys.includes(dep)) })) })
  // 1.1.0 has prepare only. build is doing (stays), tune is todo but T009 waits on it (stays).
  const first = await toolkitUpdate({ path: await slim('v11', '1.1.0', ['prepare']), targetRoot: root }, injected(temporary))
  assert.deepEqual(first.dropped, []); assert.deepEqual(first.tasks.map(({ id, action }) => `${id} ${action}`), ['T002 keep'])
  assert.deepEqual(parseKit(await read(root, 'spec/kits/sample-kit/KIT.md')).tasks.map(({ key, task, version, st }) => `${key} ${task} ${version} ${st}`),
    ['prepare T002 1.0.0 done@261112', 'build T003 1.0.0 doing@261210.ab', 'tune T004 1.0.0 todo'])
  assert.equal(await present(path.join(root, 'spec/tasks/T004.sample-kit-tune.md')), true)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])

  // Once nothing waits on it, the next update removes the not-started task: file, STATE row, record row.
  await writeFile(path.join(root, 'spec/tasks/T009.follow.md'), (await read(root, 'spec/tasks/T009.follow.md')).replace('dep:T004', 'dep:-'))
  await writeFile(path.join(root, 'spec/STATE.md'), (await read(root, 'spec/STATE.md')).replace('| T009 | follow up | ARCH | T004 | todo |', '| T009 | follow up | ARCH | - | todo |'))
  await commit(root, 'T009 free')
  const second = await toolkitUpdate({ path: await slim('v12', '1.2.0', ['prepare']), targetRoot: root }, injected(temporary))
  assert.deepEqual(second.dropped, [{ key: 'tune', id: 'T004' }])
  assert.equal(await present(path.join(root, 'spec/tasks/T004.sample-kit-tune.md')), false)
  assert.doesNotMatch(await read(root, 'spec/STATE.md'), /\| T004 \|/)
  assert.deepEqual(parseKit(await read(root, 'spec/kits/sample-kit/KIT.md')).tasks.map(({ key, task }) => `${key} ${task}`), ['prepare T002', 'build T003'])
  assert.equal(await read(root, 'spec/tasks/T003.sample-kit-build.md').then(quote), '> st:doing@261210.ab | ssot:- | base:ARCH@1 | dep:T002 | touches:out/ src/sample/ | explore:- | run:claude/top@high | kit:sample-kit@1.0.0')
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
})

test('remove takes the not-started tasks away and keeps what was started or finished, with the record marked removed', async (t) => {
  const { root, temporary } = await inProgress(t)
  const env = injected(temporary).env
  const plan = await toolkitRemove({ name: 'sample-kit', targetRoot: root, dryRun: true }, injected(temporary))
  assert.deepEqual([plan.removed, plan.record, plan.dryRun], [[{ key: 'tune', id: 'T004' }], 'removed', true])
  assert.equal(await git(root, 'status', '--porcelain'), '')
  const before = { done: await read(root, 'spec/tasks/done/T002.sample-kit-prepare.md'), doing: await read(root, 'spec/tasks/T003.sample-kit-build.md') }

  const result = await toolkitRemove({ name: 'sample-kit', targetRoot: root }, injected(temporary))
  assert.deepEqual(result.removed, [{ key: 'tune', id: 'T004' }])
  assert.deepEqual(result.kept, [{ key: 'prepare', id: 'T002', st: 'done@261112' }, { key: 'build', id: 'T003', st: 'doing@261210.ab' }])
  assert.equal(await present(path.join(root, 'spec/tasks/T004.sample-kit-tune.md')), false)
  assert.doesNotMatch(await read(root, 'spec/STATE.md'), /\| T004 \|/)
  assert.equal(await read(root, 'spec/tasks/done/T002.sample-kit-prepare.md'), before.done)
  assert.equal(await read(root, 'spec/tasks/T003.sample-kit-build.md'), before.doing)
  const record = parseKit(await read(root, 'spec/kits/sample-kit/KIT.md'))
  assert.match(record.st, /^removed@\d{6}$/); assert.deepEqual(record.tasks.map((row) => row.task), ['T002', 'T003'])
  // The doing task may still read the answers and the payload.
  assert.equal(await present(path.join(root, 'spec/kits/sample-kit/INTAKE.md')), true)
  assert.equal(await present(path.join(root, 'spec/kits/sample-kit/files/guide.md')), true)
  assert.equal(await git(root, 'log', '-1', '--format=%s'), 'gusta toolkit remove sample-kit@1.0.0: T004')
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  // The value on this device stays unless asked.
  assert.deepEqual(result.secrets.purged, false)
  assert.deepEqual(await storedSecrets(root, 'sample-kit', { env }), { SAMPLE_KIT_API_KEY: SECRET })
  assert.match((await toolkitStatus({ targetRoot: root }, injected(temporary))).kits[0].st, /^removed@/)

  // A removed record is revived by update (same version allowed): tune comes back under a new number.
  await assert.rejects(add(root, temporary), /이미 설치돼 있습니다/)
  const revived = await toolkitUpdate({ path: KIT, targetRoot: root }, injected(temporary))
  assert.deepEqual(revived.tasks.map(({ key, id, action }) => `${key} ${id} ${action}`), ['prepare T002 keep', 'build T003 keep', 'tune T005 new'])
  assert.match(parseKit(await read(root, 'spec/kits/sample-kit/KIT.md')).st, /^installed@/)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
})

test('remove of a kit nobody started deletes its tasks and its whole record; --purge-secrets deletes the value too', async (t) => {
  const { root, temporary, state } = await fixture(t, 0)
  const env = injected(temporary).env
  await assert.rejects(toolkitRemove({ name: 'sample-kit', targetRoot: root }, injected(temporary)), /sample-kit이 설치돼 있지 않습니다/)
  await assert.rejects(toolkitRemove({ targetRoot: root }, injected(temporary)), /toolkit remove <name>/)
  await add(root, temporary)
  const result = await toolkitRemove({ name: 'sample-kit', targetRoot: root, purgeSecrets: true }, injected(temporary))
  assert.deepEqual(result.removed.map((task) => task.id), ['T001', 'T002', 'T003']); assert.deepEqual(result.kept, []); assert.equal(result.record, 'deleted')
  assert.equal(await present(path.join(root, 'spec/kits')), false)
  assert.deepEqual((await readdir(path.join(root, 'spec/tasks'))).filter((name) => name.endsWith('.md')), [])
  const now = await read(root, 'spec/STATE.md')
  assert.doesNotMatch(now, /sample-kit|T00\d/)
  // Apart from blank lines, everything above next is as it was before the kit came.
  const above = (text) => text.slice(0, text.indexOf('## next')).split('\n').filter((line) => line.trim())
  assert.deepEqual(above(now), above(state))
  assert.deepEqual(result.secrets, { purged: true })
  assert.deepEqual(await storedSecrets(root, 'sample-kit', { env }), {})
  assert.equal(await git(root, 'log', '-1', '--format=%s'), 'gusta toolkit remove sample-kit@1.0.0: T001–T003')
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  // The numbers are spent: a new install takes the next ones.
  assert.deepEqual((await add(root, temporary)).tasks.map((task) => task.id), ['T004', 'T005', 'T006'])
})

test('status shows each task as it stands now, outputs on disk, secrets on this device and spend against the cap', async (t) => {
  const { root, temporary } = await inProgress(t)
  assert.deepEqual((await toolkitStatus({ targetRoot: (await fixture(t, 1)).root }, injected(temporary))).kits, [])
  await mkdir(path.join(root, 'out'))
  await writeFile(path.join(root, 'out/report.txt'), 'weekly digest\n')
  await writeFile(path.join(root, 'out/meter.json'), JSON.stringify({ spent: 5.5 }))
  const [kit] = (await toolkitStatus({ targetRoot: root }, injected(temporary))).kits
  assert.deepEqual(kit.tasks, [{ key: 'prepare', id: 'T002', version: '1.0.0', st: 'done@261112' }, { key: 'build', id: 'T003', version: '1.0.0', st: 'doing@261210.ab' }, { key: 'tune', id: 'T004', version: '1.0.0', st: 'todo' }])
  assert.deepEqual(kit.outputs, [{ id: 'report', path: 'out/report.txt', kind: 'text report', present: true }])
  assert.deepEqual(kit.secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', present: true, cap: { amount: 5, currency: 'USD' }, spent: 5.5, exceeded: true }])
  assert.deepEqual(kit.answers[0], { id: 'label', value: 'weekly digest' })
  // Another device: the same records, no value.
  const other = (await toolkitStatus({ targetRoot: root }, injected(path.join(temporary, 'other-device')))).kits[0]
  assert.equal(other.secrets[0].present, false)
  const printed = await cli(['status', '--target', root], { env: injected(temporary).env })
  assert.match(printed.stdout, /  T002 prepare st:done@261112\n  T003 build st:doing@261210\.ab\n  T004 tune st:todo\n  output report: out\/report\.txt — 있음\n  SAMPLE_KIT_API_KEY: provided · 5\.5\/5 USD \(상한 도달\)\n$/)
  assert.ok(!printed.stdout.includes(SECRET))
  const removed = await cli(['remove', 'sample-kit', '--target', root, '--purge-secrets'], { env: injected(temporary).env })
  assert.match(removed.stdout, /^제거: sample-kit@1\.0\.0\n  T004 tune \[removed\]\n  T002 prepare \[kept\] st:done@261112\n  T003 build \[kept\] st:doing@261210\.ab\n/)
  assert.match(removed.stdout, /이 기기의 secret 값을 지웠습니다\.\n$/)
})
