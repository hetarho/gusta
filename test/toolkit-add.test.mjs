import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, access, mkdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { toolkitAdd, toolkitStatus } from '../src/toolkit.mjs'
import { kitRun } from '../src/toolkit-project.mjs'
import { parseKit, parseIntake } from '../src/toolkit-doc.mjs'
import { storedSecrets } from '../src/toolkit-secrets.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { readTaskBoard } from '../src/task-board.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibePlanSync, vibePlanPush } from '../src/vibe-plan.mjs'
import { vibeLog } from '../src/vibe-inbox.mjs'
import { fixture, git, machines } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, ANSWERS, CATALOG, injected, kitCopy, template, grepRepo } from './helpers/toolkit-fixture.mjs'

const read = (root, file) => readFile(path.join(root, file), 'utf8')
const present = (file) => access(file).then(() => true, () => false)
const quote = (text) => text.split('\n').find(line => line.startsWith('> '))
const add = (root, temporary, options = {}, extra = {}) => toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`], ...options }, injected(temporary, extra))

test('add installs the kit as tasks, records and payload in one spec-only planning commit', async (t) => {
  const { root, temporary, initial } = await fixture(t, 2)
  const result = await add(root, temporary)
  assert.equal(result.ok, true); assert.equal(result.action, 'add')
  assert.deepEqual(result.kit, { name: 'sample-kit', version: '1.0.0', title: 'Sample kit' })
  // commerce is shown as the package gave it and nothing in it is acted on.
  assert.equal(result.commerce.vendor, 'alpha-vendor'); assert.deepEqual(result.license, { spdx: 'MIT', terms: 'TERMS.md' })
  assert.deepEqual(result.tasks.map(({ key, id, action, dep }) => ({ key, id, action, dep })), [
    { key: 'prepare', id: 'T003', action: 'new', dep: [] }, { key: 'build', id: 'T004', action: 'new', dep: ['T003'] }, { key: 'tune', id: 'T005', action: 'new', dep: ['T004'] }])
  assert.equal(result.next, '/gusta start')

  // Task documents: the installer's quote line, the template body with every placeholder filled.
  const prepare = await read(root, 'spec/tasks/T003.sample-kit-prepare.md'), build = await read(root, 'spec/tasks/T004.sample-kit-build.md'), tune = await read(root, 'spec/tasks/T005.sample-kit-tune.md')
  assert.equal(prepare.split('\n').find(line => line.startsWith('# ')), '# T003 Prepare sample-kit inputs')
  assert.equal(quote(prepare), '> st:todo | ssot:- | base:ARCH@1 | dep:- | touches:out/ | explore:- | run:- | kit:sample-kit@1.0.0')
  assert.equal(quote(build), '> st:todo | ssot:- | base:ARCH@1 | dep:T003 | touches:out/ src/sample/ | explore:- | run:- | kit:sample-kit@1.0.0')
  assert.equal(quote(tune), '> st:todo | ssot:- | base:ARCH@1 | dep:T004 | touches:out/ src/sample/ | explore:30m | run:- | kit:sample-kit@1.0.0')
  assert.match(prepare, /the label `weekly digest` and the mode `alpha`, following `spec\/kits\/sample-kit\/files\/guide\.md`/)
  assert.match(prepare, /environment variable `SAMPLE_KIT_API_KEY`/)
  assert.match(build, /from the input T003 prepared/); assert.match(build, /Kit sample-kit@1\.0\.0; rows come from `spec\/kits\/sample-kit\/files\/data\/table\.json`/)
  assert.match(tune, /built by T004/); assert.match(tune, /- \[ \] exit: record/)
  for (const text of [prepare, build, tune]) { assert.doesNotMatch(text, /\{\{|\}\}/); assert.match(text, /## result\n$/) }

  // STATE: rows after the existing ones, the first runnable kit task on top of next.
  const state = await read(root, 'spec/STATE.md')
  assert.match(state, /\| T002 \| example \| ARCH \| - \| todo \|\n\| T003 \| Prepare sample-kit inputs \| ARCH \| - \| todo \|\n\| T004 \| Build the report \| ARCH \| T003 \| todo \|\n\| T005 \| Tune the report \| ARCH \| T004 \| todo \|/)
  assert.match(state, /## next\n- gusta-implement-task T003\n/)

  // KIT.md: the import record.
  const kit = parseKit(await read(root, result.record))
  assert.equal(result.record, 'spec/kits/sample-kit/KIT.md')
  assert.deepEqual({ ...kit, st: kit.st.replace(/\d{6}/, 'DATE') }, { name: 'sample-kit', version: '1.0.0', st: 'installed@DATE', source: 'sample-kit', ssot: null, vendor: 'alpha-vendor', sku: 'SK-1',
    tasks: [{ key: 'prepare', task: 'T003', version: '1.0.0', st: 'todo' }, { key: 'build', task: 'T004', version: '1.0.0', st: 'todo' }, { key: 'tune', task: 'T005', version: '1.0.0', st: 'todo' }],
    outputs: [{ id: 'report', path: 'out/report.txt', kind: 'text report' }], verify: ['node -e "require(\'node:fs\').accessSync(\'out/report.txt\')"'], sections: ['tasks', 'outputs', 'verify'] })

  // INTAKE.md: every answer fixed (default taken, a question that does not apply is `-`), secrets by name and state only.
  const intakeText = await read(root, result.intake), intake = parseIntake(intakeText)
  assert.deepEqual(intake.answers, [{ id: 'label', value: 'weekly digest' }, { id: 'mode', value: 'alpha' }, { id: 'tune', value: 'false' }, { id: 'budget', value: '-' }])
  assert.deepEqual(intake.secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', state: 'provided', spendCap: { amount: 5, currency: 'USD', meter: 'out/meter.json' } }])
  assert.match(intakeText, /^- secret api: env SAMPLE_KIT_API_KEY \| provided \| cap 5 USD \| meter out\/meter\.json$/m)
  assert.equal(intake.kit, 'sample-kit@1.0.0'); assert.deepEqual(intake.malformed, [])

  // Payload under spec/ so the planning commit carries it.
  assert.deepEqual(result.payload, { dir: 'spec/kits/sample-kit/files', files: 2 })
  assert.equal(await read(root, 'spec/kits/sample-kit/files/guide.md'), await readFile(path.join(KIT, 'assets/guide.md'), 'utf8'))
  assert.equal(await read(root, 'spec/kits/sample-kit/files/data/table.json'), await readFile(path.join(KIT, 'assets/data/table.json'), 'utf8'))

  // One commit, spec only, nothing left uncommitted, the spec still lints.
  assert.equal(await git(root, 'rev-parse', 'HEAD'), result.commit); assert.equal(await git(root, 'rev-parse', 'HEAD~1'), initial)
  assert.equal(await git(root, 'log', '-1', '--format=%s'), 'gusta toolkit add sample-kit@1.0.0: T003–T005')
  const files = (await git(root, 'diff', '--name-only', 'HEAD~1', 'HEAD')).split('\n')
  assert.ok(files.every((file) => file.startsWith('spec/'))); assert.equal(files.length, 8)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(result.planPush.ok, true)
  const lint = await lintSpec({ targetRoot: root })
  assert.deepEqual(lint.errors, [])
  const board = await readTaskBoard({ targetRoot: root })
  assert.equal(board.tasks.find((task) => task.id === 'T004').kit, 'sample-kit@1.0.0'); assert.equal(board.tasks.find((task) => task.id === 'T001').kit ?? null, null)
  assert.ok((await vibeLog({ targetRoot: root })).log.some((line) => /gusta toolkit add sample-kit@1\.0\.0 T003–T005$/.test(line)))

  // The secret: on this device outside the repository, and nowhere else — not in a file of the
  // checkout (its Git directory included), not in the result.
  assert.deepEqual(await storedSecrets(root, 'sample-kit', { env: injected(temporary).env }), { SAMPLE_KIT_API_KEY: SECRET })
  assert.ok(path.relative(root, result.secretsFile).startsWith('..'))
  assert.deepEqual(await grepRepo(root, SECRET), [])
  assert.ok(!JSON.stringify(result).includes(SECRET))
  assert.deepEqual(result.secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', state: 'provided', required: true }])

  const status = await toolkitStatus({ targetRoot: root }, injected(temporary))
  assert.ok(!JSON.stringify(status).includes(SECRET))
  assert.deepEqual(status.kits[0].secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', present: true, cap: { amount: 5, currency: 'USD' }, spent: 0, exceeded: false }])
  assert.deepEqual(status.kits[0].outputs, [{ id: 'report', path: 'out/report.txt', kind: 'text report', present: false }])
})

test('task numbers come from the shared reservation: a number another clone took first is never reused', async (t) => {
  const { a, b, temporary } = await machines(t)
  // B publishes T003 and then reserves T004 without publishing anything yet. A's checkout knows
  // neither: continuing its local maximum (T002) would hand out T003 and T004 again.
  const [published] = (await vibeTask({ step: 'reserve', targetRoot: b, tag: 'bb' })).ids
  assert.equal(published, 'T003')
  const taskText = (id) => template(`${id} other`).replace(`# ${id} other\n`, `# ${id} other\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:-\n`)
  const row = (id) => `| ${id} | other | ARCH | - | todo |\n`
  await writeFile(path.join(b, 'spec/tasks/T003.other.md'), taskText('T003'))
  await writeFile(path.join(b, 'spec/STATE.md'), (await read(b, 'spec/STATE.md')).replace('\n## next', `${row('T003')}\n## next`))
  await git(b, 'add', '-A'); await git(b, 'commit', '-q', '-m', 'plan T003')
  assert.equal((await vibePlanPush({ targetRoot: b })).ok, true)
  const [held] = (await vibeTask({ step: 'reserve', targetRoot: b, tag: 'bb' })).ids
  assert.equal(held, 'T004')
  assert.equal(await present(path.join(a, 'spec/tasks/T003.other.md')), false)

  const result = await add(a, temporary)
  assert.deepEqual(result.tasks.map((task) => task.id), ['T005', 'T006', 'T007'])
  assert.deepEqual(result.tasks.map((task) => task.dep), [[], ['T005'], ['T006']])
  // plan-sync ran first: B's published task is in A now, next to the kit's.
  assert.equal(await present(path.join(a, 'spec/tasks/T003.other.md')), true)
  assert.equal(result.planPush.ok, true); assert.ok(!result.nextAction)
  assert.match(await git(a, 'ls-tree', '-r', '--name-only', 'origin/main', 'spec/tasks'), /T005\.sample-kit-prepare\.md[\s\S]*T007\.sample-kit-tune\.md/)

  // B's held number is still its own: it publishes T004 without a collision, and both merge clean.
  await vibePlanSync({ targetRoot: b })
  await writeFile(path.join(b, 'spec/tasks/T004.other.md'), taskText('T004'))
  await writeFile(path.join(b, 'spec/STATE.md'), (await read(b, 'spec/STATE.md')).replace('\n## next', `${row('T004')}\n## next`))
  await git(b, 'add', '-A'); await git(b, 'commit', '-q', '-m', 'plan T004')
  assert.equal((await vibePlanPush({ targetRoot: b })).ok, true)
  await vibePlanSync({ targetRoot: a })
  const names = (await readdir(path.join(a, 'spec/tasks'))).filter((name) => /^T\d+/.test(name)).map((name) => name.split('.')[0])
  assert.deepEqual(names, ['T001', 'T002', 'T003', 'T004', 'T005', 'T006', 'T007'])
  assert.deepEqual((await lintSpec({ targetRoot: a })).errors, [])
  assert.deepEqual(await grepRepo(a, SECRET), []); assert.deepEqual(await grepRepo(b, SECRET), [])
  // The record travelled with the planning commit; the value did not: B has the names and no value.
  const there = await toolkitStatus({ targetRoot: b }, injected(path.join(temporary, 'device-b')))
  assert.deepEqual(there.kits[0].secrets.map(({ env, present: has }) => ({ env, has })), [{ env: 'SAMPLE_KIT_API_KEY', has: false }])
})

test('serial chains the tasks in listed order on top of their own deps', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const tasks = (keys) => (manifest) => { manifest.tasks = keys.map(([key, dep]) => ({ key, template: `templates/${key}.md`, ...(dep ? { dep } : {}) })); manifest.outputs = []; manifest.name = 'chain-kit' }
  const files = Object.fromEntries(['alpha', 'beta', 'gamma', 'delta'].map((key) => [`templates/${key}.md`, template(`Step ${key}`)]))
  const serial = await kitCopy(temporary, 'serial', (manifest) => { tasks([['alpha'], ['beta'], ['gamma', ['alpha']], ['delta', ['beta', 'gamma']]])(manifest); manifest.serial = true }, files)
  const result = await add(root, temporary, { path: serial })
  assert.deepEqual(result.tasks.map((task) => [task.id, task.dep]), [['T002', []], ['T003', ['T002']], ['T004', ['T002', 'T003']], ['T005', ['T003', 'T004']]])
  assert.match(quote(await read(root, 'spec/tasks/T004.chain-kit-gamma.md')), /\| dep:T002 T003 \|/)
  const state = await read(root, 'spec/STATE.md')
  assert.match(state, /\| T004 \| Step gamma \| ARCH \| T002 T003 \| todo \|/)
  // Only the head of the chain can run, so only it is suggested.
  assert.match(state, /## next\n- gusta-implement-task T002\n/)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])

  // Without serial the same tasks keep only the deps they declare, and every root is runnable.
  const other = await fixture(t, 1)
  const parallel = await kitCopy(other.temporary, 'parallel', tasks([['alpha'], ['beta'], ['gamma', ['alpha']], ['delta', ['beta', 'gamma']]]), files)
  const free = await add(other.root, other.temporary, { path: parallel })
  assert.deepEqual(free.tasks.map((task) => task.dep), [[], [], ['T002'], ['T003', 'T004']])
  assert.match(await read(other.root, 'spec/STATE.md'), /## next\n- gusta-implement-task T002 T003\n/)
})

test('judgment maps to run within the project agents: high the most capable, low the cheapest', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'agents')
  let calls = 0
  const result = await add(root, temporary, {}, { catalog: async () => { calls += 1; return CATALOG } })
  assert.equal(calls, 1)
  // prepare is low, build is high, tune names no judgment. An unlisted model is never planned.
  assert.deepEqual(result.tasks.map((task) => task.run), ['codex/small@low', 'claude/top@high', '-'])
  assert.match(quote(await read(root, 'spec/tasks/T002.sample-kit-prepare.md')), /\| run:codex\/small@low \|/)
  assert.match(quote(await read(root, 'spec/tasks/T003.sample-kit-build.md')), /\| run:claude\/top@high \|/)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
})

test('kitRun picks only what the agents can run now, and `-` when that cannot be known', () => {
  assert.equal(kitRun('high', ['claude', 'codex'], CATALOG), 'claude/top@high')
  assert.equal(kitRun('low', ['claude', 'codex'], CATALOG), 'codex/small@low')
  assert.equal(kitRun('high', ['codex'], CATALOG), 'codex/large@high')
  assert.equal(kitRun('low', ['claude'], CATALOG), 'claude/mid@medium')
  const loggedOut = { ...CATALOG, tools: [{ tool: 'claude', installed: true, loggedIn: false, status: 'ok' }, CATALOG.tools[1]] }
  assert.equal(kitRun('high', ['claude', 'codex'], loggedOut), 'codex/large@high')
  const missing = { ...CATALOG, tools: [{ tool: 'claude', installed: false, loggedIn: null, status: 'missing' }, { tool: 'codex', installed: true, loggedIn: true, status: 'error' }] }
  assert.equal(kitRun('high', ['claude', 'codex'], missing), '-')
  assert.equal(kitRun(undefined, ['claude'], CATALOG), '-')
  assert.equal(kitRun('high', null, CATALOG), '-')
  assert.equal(kitRun('high', ['claude'], null), '-')
  // Equal score: the cheaper one; equal cost: the more capable one.
  const ties = { tools: CATALOG.tools, options: [{ tool: 'claude', model: 'a', effort: 'high', score: 90, cost: 9 }, { tool: 'codex', model: 'b', effort: 'high', score: 90, cost: 5 }, { tool: 'claude', model: 'c', effort: 'low', score: 30, cost: 1 }, { tool: 'codex', model: 'd', effort: 'low', score: 40, cost: 1 }] }
  assert.equal(kitRun('high', ['claude', 'codex'], ties), 'codex/b@high'); assert.equal(kitRun('low', ['claude', 'codex'], ties), 'codex/d@low')
  assert.equal(kitRun('high', ['claude'], { tools: CATALOG.tools, options: [{ tool: 'claude', model: 'bad model', effort: 'high', score: 1, cost: 1 }] }), '-')
})

test('run stays `-` when agents are undecided or the catalog cannot be read: no model call, no failure', async (t) => {
  const undecided = await fixture(t, 1)
  const first = await add(undecided.root, undecided.temporary, {}, { catalog: () => assert.fail('agents are undecided: the catalog is not read') })
  assert.deepEqual(first.tasks.map((task) => task.run), ['-', '-', '-'])
  const broken = await fixture(t, 1)
  await writeFile(path.join(broken.root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n')
  await git(broken.root, 'add', '-A'); await git(broken.root, 'commit', '-q', '-m', 'agents')
  const second = await add(broken.root, broken.temporary, {}, { catalog: async () => { throw new Error('catalog unreadable') } })
  assert.equal(second.ok, true); assert.deepEqual(second.tasks.map((task) => task.run), ['-', '-', '-'])
})

test('--bind ties the kit to a decision: ssot is that decision, base its domain at the current rev', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await writeFile(path.join(root, 'spec/ssot/BM.md'), '# BM Billing\n> r3 | Billing\n\n## decisions\n- BM-1 [o] reports are free\n- BM-2 [x] reports are paid ← replaced by BM-1\n\n## chg\n- r3 261101 BM-1✎ paid→free\n- r2 261020 BM-2-\n- r1 261019 initial\n')
  await writeFile(path.join(root, 'spec/STATE.md'), (await read(root, 'spec/STATE.md')).replace('| ARCH | 1 | 1 | - | 0 |', '| ARCH | 1 | 1 | - | 0 |\n| BM | 3 | 3 | - | 0 |'))
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'BM')
  for (const [bind, message] of [['BM-9', /BM-9는 spec\/ssot에 없습니다/], ['BM-2', /BM-2는 \[x\] 결정입니다/], ['XY-1', /STATE ssot 표에 XY 도메인이 없습니다/], ['bm-1', /--bind에는 결정 ID/]]) {
    await assert.rejects(add(root, temporary, { bind }), message)
  }
  assert.equal(await git(root, 'status', '--porcelain'), '')
  const result = await add(root, temporary, { bind: 'BM-1' })
  assert.equal(quote(await read(root, result.tasks[0].file)), '> st:todo | ssot:BM-1 | base:BM@3 | dep:- | touches:out/ | explore:- | run:- | kit:sample-kit@1.0.0')
  assert.match(await read(root, 'spec/STATE.md'), /\| T002 \| Prepare sample-kit inputs \| BM \| - \| todo \|/)
  assert.equal(parseKit(await read(root, result.record)).ssot, 'BM-1')
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
  assert.equal((await toolkitStatus({ targetRoot: root }, injected(temporary))).kits[0].ssot, 'BM-1')
})

test('with SETTINGS plan `-` there is no planning branch: numbers continue this checkout\'s own', async (t) => {
  const { root, temporary } = await fixture(t, 2)
  await mkdir(path.join(root, 'spec/tasks/done'), { recursive: true })
  await writeFile(path.join(root, 'spec/tasks/done/T007.old.md'), template('T007 old').replace('# T007 old\n', '# T007 old\n> st:done@261101 | ssot:ARCH-1 | base:ARCH@1 | dep:-\n').replace('- [ ]', '- [v]').replace(/## result\n$/, '## result\n- outcome: done\n- at: -\n- verified: unit tests\n- limits: -\n'))
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- plan: -\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'local planning')
  const result = await add(root, temporary, {}, { reserve: () => assert.fail('no planning branch to reserve on') })
  assert.deepEqual(result.tasks.map((task) => task.id), ['T008', 'T009', 'T010'])
  assert.equal(result.planPush.reason, 'plan-disabled'); assert.ok(result.commit); assert.ok(!result.nextAction)
  assert.deepEqual((await lintSpec({ targetRoot: root })).errors, [])
})
