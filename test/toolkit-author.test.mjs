import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { toolkitHarvest, toolkitLint } from '../src/toolkit-author.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { harvestLines } from '../src/toolkit-cli.mjs'
import { KEYS, MANIFEST_GUIDE } from '../src/toolkit-manifest.mjs'
import { cli, kitCopy } from './helpers/toolkit-fixture.mjs'

async function scratch(t) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-author-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  return temporary
}
const task = (id, title, { st = 'done@260110', ssot = 'CORE-1', base = 'CORE@3', dep = '-', touches = '-', explore = '-', goal = 'Do it.', acceptance = '- [v] It works.', notes = '- -', outcome = 'done' } = {}) =>
  `# ${id} ${title}\n> st:${st} | ssot:${ssot} | base:${base} | dep:${dep} | touches:${touches} | explore:${explore}\n\n## goal\n${goal}\n\n## acceptance\n${acceptance}\n\n## impl notes\n${notes}\n\n## result\n- outcome: ${outcome}\n- verified: unit check\n- limits: none\n`
const CORE = `# CORE Core rules
> r4 | Rules of the core.

## decisions
- CORE-1 [o] Rows are sorted by key before they are written. ← an unsorted file differs on every run
  - ties keep input order
- CORE-2 [x] Rows are written as they arrive. ← the output changed between two runs of the same input
- CORE-3 [o] Totals are whole numbers.

## chg
- r4 260112 CORE-4- the cache of written rows · CORE-1✎ sorted by name→sorted by key
- r3 260111 CORE-1✎ CORE-3✎ rounded per row→rounded once at the end
- r2 260110 CORE-2✎ [o]→[x] arrival order dropped; CORE-3+ totals
- r1 260109 initial
`
const SIDE = `# SIDE Side rules
> r1 | Rules of the side.

## decisions
- SIDE-1 [o] The side panel lists totals.

## chg
- r1 260109 initial
`
const REPORT = (name, decided, parked) => `# REPORT ${name}\n> mode:autopilot | host:h | from:- | to:- | push:-\n\n## done\n- T003\n\n## decided\n${decided.join('\n')}\n\n## parked\n${parked.join('\n')}\n\n## checks\n- -\n\n## next\n- T009: not a decision\n`
const INBOX = [
  '- 260112 decided CORE-1 T003: which order the rows take → by key, ties in input order (alt: by name | by arrival)',
  '- 260113 parked T004: whether the panel may call the pricing service',
  '- 260113 decided T004 SIDE-1: panel layout → one column',
  '- 260113 suggest T003: a faster sort',
  '- 260114 decided T009: something outside every scope → left as is',
  'not an inbox line',
]

// A project whose history has one correction (T003 redoes T001), one helper two later tasks lean on (T002) and one open follow-up.
async function project(t) {
  const root = await scratch(t)
  await mkdir(path.join(root, 'spec/tasks/done'), { recursive: true }); await mkdir(path.join(root, 'spec/ssot'), { recursive: true })
  await writeFile(path.join(root, 'spec/ssot/CORE.md'), CORE); await writeFile(path.join(root, 'spec/ssot/SIDE.md'), SIDE)
  const done = {
    'T001.write-rows': task('T001', 'Write the rows', { touches: 'src/rows.js' }),
    'T002.sum-helper': task('T002', 'Add the sum helper', { ssot: 'CORE-3', touches: 'src/sum.js', explore: '30m', outcome: 'per-row rounding drifts by one in a thousand rows',
      acceptance: '- [v] The helper sums a thousand rows.\n- [v] exit: record the drift measured so far and stop.' }),
    'T003.sort-rows': task('T003', 'Sort the rows by key', { st: 'done@260112', base: 'CORE@4', dep: 'T001', touches: 'src/rows.js src/sort.js',
      goal: 'T001 wrote rows as they arrived, so two runs of one input differed. Sort them by key first. T001 stays the writer.', notes: '- Keep the T002 helper as it is. Do not touch T009.' }),
    'T004.panel': task('T004', 'List totals in the side panel', { st: 'done@260113', ssot: 'SIDE-1 CORE-3', touches: 'src/panel.js',
      acceptance: '- [v] The panel shows the total the T002 helper returns. Later rows wait for T005.' }),
  }
  for (const [name, text] of Object.entries(done)) await writeFile(path.join(root, 'spec/tasks/done', `${name}.md`), text)
  await writeFile(path.join(root, 'spec/tasks/T005.follow-up.md'), task('T005', 'Round once', { st: 'todo', ssot: 'CORE-3', goal: 'The T002 helper still rounds per row.' }))
  await mkdir(path.join(root, 'spec/reports'), { recursive: true }); await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'spec/reports/260112-ab12.md'), REPORT('260112-ab12', ['- T003: sort in place (alt: a sorted copy | an index) — a copy doubled the memory', '  for a million rows.', '- T009: something outside every scope (alt: nothing)'], ['- T004 needs the pricing service']))
  await writeFile(path.join(root, 'spec/reports/260113-cd34.md'), REPORT('260113-cd34', ['- T003: sort in place (alt: a sorted copy | an index) — a copy doubled the memory for a million rows.', '- 260113 decided SIDE-1 T004: panel layout → one column (alt: two columns)', '- 260113 suggest T003: a faster sort'], ['- -']))
  await writeFile(path.join(root, 'spec/reports/notes.md'), '## decided\n- T003: not a session report\n')
  await writeFile(path.join(root, 'src/sum.js'), 'export const sum = () => 0\n')
  return root
}
const device = (events = [], subjects = '') => ({ workspace: async () => ({ git: { commonDir: '/nowhere/.git' } }), observations: async () => events, git: async () => subjects, inbox: async () => [] })
const offline = { workspace: async () => ({ git: null }), git: async () => { throw new Error('no git') }, inbox: async () => INBOX }

test('without a scope harvest lists each domain: finished tasks, tasks a later goal names, decisions, changes and rejections', async (t) => {
  const result = await toolkitHarvest({ targetRoot: await project(t) }, offline)
  assert.equal(result.scope, null); assert.equal(result.done, 4)
  assert.deepEqual(result.domains, [
    { domain: 'CORE', tasks: 4, named: 2, decisions: 3, modified: 4, rejected: 1 },
    { domain: 'SIDE', tasks: 1, named: 0, decisions: 1, modified: 0, rejected: 0 },
  ])
  assert.match(result.next, /--match <낱말>[^\n]*--ref <결정 ID\|도메인>/)
})

test('a scoped harvest tells corrected work from reused work and gives the whole record: namings, changes, dead ends, paths', async (t) => {
  const result = await toolkitHarvest({ targetRoot: await project(t), ref: ['CORE'] }, offline)
  assert.deepEqual(result.scope, { match: [], ref: ['CORE'], tasks: [], paths: [], count: 4, first: 'T001', last: 'T004', from: '260110', to: '260113' })
  const byId = new Map(result.tasks.map((entry) => [entry.id, entry]))
  // Once per pair, at the first place that names it, in the sentence that holds the name; a later or unknown number is not a naming.
  assert.deepEqual(byId.get('T001').namedBy, [{ by: 'T003', where: 'goal', text: 'T001 wrote rows as they arrived, so two runs of one input differed.', inScope: true }])
  // A naming by a task of the scope comes before one from outside it (here the open follow-up).
  assert.deepEqual(byId.get('T002').namedBy, [
    { by: 'T004', where: 'acceptance', text: 'The panel shows the total the T002 helper returns.', inScope: true },
    { by: 'T003', where: 'impl notes', text: 'Keep the T002 helper as it is.', inScope: true },
    { by: 'T005', where: 'goal', text: 'The T002 helper still rounds per row.', inScope: false },
  ])
  assert.deepEqual(result.tasks.map((entry) => entry.id), ['T001', 'T002', 'T003', 'T004'])
  assert.deepEqual([byId.get('T003').namedBy, byId.get('T004').namedBy], [[], []])
  assert.deepEqual(byId.get('T003').file, 'spec/tasks/done/T003.sort-rows.md')
  // Corrected: a later goal exists because of it. Reused: two later tasks lean on it outside their goal.
  assert.deepEqual([result.corrected, result.reused], [['T001', 'T002'], ['T002']])
  // A decision comes whole: its block and every change, so nothing else has to be opened to read it.
  assert.deepEqual(result.decisions, [
    { id: 'CORE-1', status: 'decided', head: 'Rows are sorted by key before they are written. ← an unsorted file differs on every run', file: 'spec/ssot/CORE.md',
      block: '- CORE-1 [o] Rows are sorted by key before they are written. ← an unsorted file differs on every run\n  - ties keep input order', tasks: 2, of: 2, modified: 2, during: 2,
      changes: [{ rev: 4, date: '260112', summary: 'sorted by name→sorted by key', during: true }, { rev: 3, date: '260111', summary: 'rounded per row→rounded once at the end', during: true }] },
    { id: 'CORE-3', status: 'decided', head: 'Totals are whole numbers.', file: 'spec/ssot/CORE.md', block: '- CORE-3 [o] Totals are whole numbers.', tasks: 2, of: 2, modified: 1, during: 1,
      changes: [{ rev: 3, date: '260111', summary: 'rounded per row→rounded once at the end', during: true }] },
    // Another domain's decision a task in scope also cites: its domain has no revision these tasks were written against.
    { id: 'SIDE-1', status: 'decided', head: 'The side panel lists totals.', file: 'spec/ssot/SIDE.md', block: '- SIDE-1 [o] The side panel lists totals.', tasks: 1, of: 1, modified: 0, during: 0, changes: [] },
  ])
  assert.deepEqual(result.matched, [])
  assert.deepEqual(result.rejected, [{ id: 'CORE-2', head: 'Rows are written as they arrive. ← the output changed between two runs of the same input' }])
  assert.deepEqual(result.removed, [{ id: 'CORE-4', rev: 4, date: '260112', summary: 'the cache of written rows' }])
  assert.deepEqual(result.paths, [{ path: 'src/rows.js', tasks: 2, exists: false, later: 0, lastLater: [] }, { path: 'src/panel.js', tasks: 1, exists: false, later: 0, lastLater: [] },
    { path: 'src/sort.js', tasks: 1, exists: false, later: 0, lastLater: [] }, { path: 'src/sum.js', tasks: 1, exists: true, later: 0, lastLater: [] }])
  // A path that is gone was moved or deleted by a later task that touched it.
  assert.deepEqual((await toolkitHarvest({ targetRoot: await project(t), tasks: ['T001'] }, offline)).paths, [{ path: 'src/rows.js', tasks: 1, exists: false, later: 1, lastLater: ['T003'] }])
  assert.deepEqual(result.explore, [{ id: 'T002', title: 'Add the sum helper', explore: '30m', exit: 'record the drift measured so far and stop.', outcome: 'per-row rounding drifts by one in a thousand rows' }])
  assert.deepEqual(result.device, { observed: false, commits: false }); assert.deepEqual(result.notes, [])
  assert.equal(byId.get('T001').units, null); assert.equal(byId.get('T001').commits, null)
  assert.match(result.next, /태스크 파일\(spec\/tasks\/done\/\)의 acceptance·result[^\n]*--json\(decisions\[\]\.block·changes, reports\[\]\)[^\n]*없어진 경로는 →의 태스크[^\n]*--ref <결정 ID>로 다시/)
  assert.doesNotMatch(result.next, /vibe brief/)
})

test('session reports keep what was decided and parked after the inbox was cleared: each line once, with the report that first says it', async (t) => {
  const root = await project(t)
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, ref: ['CORE'] }, offline)).reports, [
    // A wrapped line is one entry; a later report repeating it adds nothing; a line about a task outside the scope stays out.
    { file: 'spec/reports/260112-ab12.md', date: '260112', kind: 'decided', text: 'T003: sort in place (alt: a sorted copy | an index) — a copy doubled the memory for a million rows.', refs: ['T003'] },
    { file: 'spec/reports/260112-ab12.md', date: '260112', kind: 'parked', text: 'T004 needs the pricing service', refs: ['T004'] },
    // An inbox line a report carries as it stood keeps its own date and kind; a suggestion is not a decision.
    { file: 'spec/reports/260113-cd34.md', date: '260113', kind: 'decided', text: 'SIDE-1 T004: panel layout → one column (alt: two columns)', refs: ['SIDE-1', 'T004'] },
  ])
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, tasks: ['T001'] }, offline)).reports, [])
})

test('the inbox adds what an unattended session decided, the options it did not take and what it parked', async (t) => {
  const root = await project(t)
  // Lines about a task in scope or a decision that is mostly this scope's; suggestions and other scopes stay out.
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, ref: ['CORE'] }, offline)).inbox, [
    { date: '260112', kind: 'decided', refs: ['CORE-1', 'T003'], text: 'which order the rows take → by key, ties in input order (alt: by name | by arrival)' },
    { date: '260113', kind: 'parked', refs: ['T004'], text: 'whether the panel may call the pricing service' },
    { date: '260113', kind: 'decided', refs: ['T004', 'SIDE-1'], text: 'panel layout → one column' },
  ])
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, tasks: ['T001'] }, offline)).inbox.map((line) => line.refs), [['CORE-1', 'T003']])
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, tasks: ['T002'] }, offline)).inbox, [])
  // A clone that cannot read the inbox still harvests.
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, ref: ['CORE'] }, { workspace: offline.workspace, git: offline.git })).inbox, [])
})

test('a word, a decision, task numbers and paths are scopes; different kinds narrow each other', async (t) => {
  const root = await project(t)
  const ids = async (options) => (await toolkitHarvest({ targetRoot: root, ...options }, offline)).tasks.map((entry) => entry.id)
  assert.deepEqual(await ids({ ref: ['CORE-3'] }), ['T002', 'T004'])
  assert.deepEqual(await ids({ ref: ['CORE'], paths: ['src/rows.js'] }), ['T001', 'T003'])
  assert.deepEqual(await ids({ paths: ['src'] }), ['T001', 'T002', 'T003', 'T004'])
  assert.deepEqual(await ids({ tasks: ['T002..T003'] }), ['T002', 'T003'])
  assert.deepEqual(await ids({ tasks: ['T001', 'T004'], ref: ['SIDE'] }), ['T004'])
  // A word is looked for in the title and the goal, where a word starts, whatever its case.
  assert.deepEqual(await ids({ match: ['ROWS'] }), ['T001', 'T003'])
  assert.deepEqual(await ids({ match: ['row'] }), ['T001', 'T003'])
  assert.deepEqual(await ids({ match: ['sum', 'panel'] }), ['T002', 'T004'])
  assert.deepEqual(await ids({ match: ['total'], ref: ['SIDE'] }), ['T004'])
  await assert.rejects(ids({ match: ['ows'] }), /끝난\(done\) 태스크가 없습니다/)
  // The word also finds the decisions that say it, wherever its tasks are: first those whose opening line says it soonest,
  // the more cited first among them.
  assert.deepEqual((await toolkitHarvest({ targetRoot: root, match: ['rows', 'total'] }, offline)).matched, [
    { id: 'CORE-1', status: 'decided', head: 'Rows are sorted by key before they are written. ← an unsorted file differs on every run', hits: 1, tasks: 2 },
    { id: 'CORE-3', status: 'decided', head: 'Totals are whole numbers.', hits: 1, tasks: 2 },
    { id: 'CORE-2', status: 'rejected', head: 'Rows are written as they arrive. ← the output changed between two runs of the same input', hits: 1, tasks: 0 },
    { id: 'SIDE-1', status: 'decided', head: 'The side panel lists totals.', hits: 1, tasks: 1 },
  ])
  // An open task's goal is not finished work.
  await assert.rejects(ids({ match: ['rounds'] }), /끝난\(done\) 태스크가 없습니다/)
})

test('decisions come in the order they belong to the scope, and only the scope\'s own dead ends and changes count', async (t) => {
  const root = await project(t)
  const harvest = (options) => toolkitHarvest({ targetRoot: root, ...options }, offline)
  const order = async (options) => (await harvest(options)).decisions.map((entry) => entry.id)
  // The decision the scope names leads; then the one whose citing tasks are mostly in scope.
  assert.deepEqual(await order({ ref: ['CORE-3'] }), ['CORE-3', 'SIDE-1'])
  assert.deepEqual(await order({ ref: ['SIDE'] }), ['SIDE-1', 'CORE-3'])
  assert.deepEqual(await order({ ref: ['CORE-3', 'CORE-1'], tasks: ['T001..T004'] }), ['CORE-1', 'CORE-3', 'SIDE-1'])
  // T004 is the only task citing SIDE-1 (1²/1) and one of two citing CORE-3 (1²/2).
  assert.deepEqual(await order({ tasks: ['T004'] }), ['SIDE-1', 'CORE-3'])
  const narrow = await harvest({ ref: ['CORE-3'] })
  assert.deepEqual([narrow.rejected, narrow.removed], [[], []])
  // A change counts as made during the scope from the revision its first task was written against.
  const late = (await harvest({ tasks: ['T003'] })).decisions
  assert.deepEqual(late.map((entry) => [entry.id, entry.tasks, entry.of, entry.modified, entry.during]), [['CORE-1', 1, 2, 2, 1]])
  assert.deepEqual(late[0].changes.map((change) => [change.rev, change.during]), [[4, true], [3, false]])
})

test('this device adds what it saw: units run again, failed units, commits and the notes that name a task in scope', async (t) => {
  const events = [
    { at: '2026-01-10T01:00:00.000Z', kind: 'run', role: 'unit', task: 'T001', ms: 600000, ok: false },
    { at: '2026-01-10T02:00:00.000Z', kind: 'run', role: 'unit', task: 'T001', ms: 300000, ok: true },
    { at: '2026-01-10T03:00:00.000Z', kind: 'run', role: 'reviewer', task: 'T001', ms: 9, ok: true },
    { at: '2026-01-11T03:00:00.000Z', kind: 'note', text: 'T004: the panel check spends most of its time starting the browser' },
    { at: '2026-01-11T04:00:00.000Z', kind: 'note', text: 'T900 is another matter' },
  ]
  const result = await toolkitHarvest({ targetRoot: await project(t), ref: ['CORE'] }, device(events, 'Write rows (T001)\nClose T001\nvibe: report\nSort rows (T003) after T001\n'))
  const first = result.tasks.find((entry) => entry.id === 'T001')
  assert.deepEqual([first.units, first.failed, first.minutes, first.commits], [2, 1, 15, 3])
  assert.deepEqual(result.notes, [{ date: '260111', text: 'T004: the panel check spends most of its time starting the browser' }])
  assert.deepEqual(result.device, { observed: true, commits: true })
  // A task no later one names was still corrected when a unit ran again or failed here.
  const rerun = await toolkitHarvest({ targetRoot: await project(t), tasks: ['T003', 'T004'] }, device([...events, { kind: 'run', role: 'unit', task: 'T004', ms: 1, ok: true }, { kind: 'run', role: 'unit', task: 'T004', ms: 1, ok: true }]))
  assert.deepEqual([rerun.corrected, rerun.reused], [['T004'], []])
})

// The scaffold the authoring skill copies: every place to fill is a slot lint refuses, so an untouched copy never passes.
test('the authoring scaffold is refused until every slot is filled, and a filled copy is a valid package', async (t) => {
  const kit = fileURLToPath(new URL('../skills/gusta-create-toolkit/assets/kit', import.meta.url))
  const read = (file) => readFile(path.join(kit, file), 'utf8')
  const templates = `${await read('tasks/foundation.md')}${await read('tasks/first-slice.md')}${await read('tasks/wire-in.md')}`
  for (const pattern of [/^- Do: <fill: /m, /^- Not: <fill: [^\n]*<fill: why it failed>/m, /\{\{intake\.target\}\}/, /\{\{task\.foundation\}\}/, /\{\{task\.first-slice\}\}/, /\{\{kit\.files\}\}\/rules\.md/, /dependency order of the final structure/, /at the task stage/,
    /a number where a person used to look/, /^- Needs from the project: <fill: [^\n]*an intake answer, never a fixed path[^\n]*the stand-in/m, /the one task that changes the project's existing code/, /^- Values the project retunes: /m]) assert.match(templates, pattern)
  assert.match(await read('files/rules.md'), /first the premise[^\n]*every term of the source project explained[^\n]*starting points the installed project retunes[^\n]*Never the name, paths, wording or IDs of the project/)
  const untouched = await toolkitLint({ path: kit })
  assert.equal(untouched.ok, false); assert.equal(untouched.next, undefined)
  for (const where of ['title', 'description', 'intake[0].question', 'outputs[0].kind', 'verify.commands[0]']) assert.ok(untouched.errors.some((line) => line.startsWith(`${where}: 채우지 않은 골격 자리가 남아 있습니다 (<fill: `)), where)
  // With the manifest filled the templates are read too; every other file the package ships is read either way, the sample project included.
  const temporary = await scratch(t), copy = path.join(temporary, 'kit')
  const fill = async (file) => writeFile(path.join(copy, file), (await readFile(path.join(copy, file), 'utf8')).replace(/<fill:[^>]*>/g, 'filled'))
  await cp(kit, copy, { recursive: true })
  const rest = ['files/rules.md:2: <fill:', 'sample/README.md:1: <fill:', 'sample/spec/ssot/ARCH.md:10: <fill:', 'sample/spec/ssot/ARCH.md:12: <fill:', 'sample/spec/ssot/ARCH.md:13: <fill:']
  const cut = (errors) => errors.map((line) => line.replace(/\d+곳.*$/, 'N곳').replace(/<fill: .*$/, '<fill:'))
  assert.deepEqual(cut(untouched.errors).slice(-6), ['채우지 않은 골격 자리가 N곳', ...rest])
  await fill('toolkit.json')
  assert.deepEqual(cut((await toolkitLint({ path: copy })).errors), ['tasks/foundation.md: 채우지 않은 골격 자리가 N곳', 'tasks/first-slice.md: 채우지 않은 골격 자리가 N곳', 'tasks/wire-in.md: 채우지 않은 골격 자리가 N곳', '채우지 않은 골격 자리가 N곳', ...rest])
  for (const file of ['tasks/foundation.md', 'tasks/first-slice.md', 'tasks/wire-in.md', 'files/rules.md', 'sample/spec/ssot/ARCH.md']) await fill(file)
  await rm(path.join(copy, 'sample/README.md'))
  const done = await toolkitLint({ path: copy })
  assert.deepEqual([done.ok, done.errors, done.warnings, done.tasks], [true, [], [], 3])
  // The sample is a gusta project the kit can be installed into.
  await cp(fileURLToPath(new URL('../skills/gusta-create-architecture/assets/FORMAT.md', import.meta.url)), path.join(copy, 'sample/spec/FORMAT.md'))
  assert.deepEqual((await lintSpec({ targetRoot: path.join(copy, 'sample') })).errors, [])
  // Lint reads each file alone, so a pass names the two gates it cannot be: a reader, then a real run.
  assert.match(done.next, /lint는 파일을 하나씩만 봅니다[^\n]*패키지 폴더만 받은 새 세션[^\n]*어디서도 주지 않는 입력·서로 어긋나는 두 곳·따를 수 없는 지시나 검사[^\n]*gusta toolkit verify /)
})

test('toolkit manifest names every key the package check accepts', async () => {
  const guide = (await cli(['manifest'])).stdout
  assert.equal(guide, MANIFEST_GUIDE)
  for (const key of Object.values(KEYS).flat()) assert.match(guide, new RegExp(`(?<![\\w-])${key}(?![\\w-])`), key)
  for (const pattern of [/\{\{kit\.name\}\} \{\{kit\.version\}\} \{\{kit\.files\}\}/, /\{\{intake\.<id>\}\}/, /\{\{task\.<key>\}\}/, /\{\{secret\.<id>\.env\}\}/, /text\|choice\|boolean/, /high\|low/, /<N>m\|<N>h/, /- \[ \] exit: /,
    /## goal \/ ## acceptance \/ ## impl notes \/ ## result/, /<fill: …>/, /조건부 태스크는 없다/, /sample = 이 툴킷이 얹힐 가장 작은 프로젝트/]) assert.match(guide, pattern)
  assert.deepEqual(JSON.parse((await cli(['manifest', '--json'])).stdout), { schemaVersion: 1, ok: true, guide: MANIFEST_GUIDE })
})

test('harvest refuses a scope it cannot read and says how to find one', async (t) => {
  const root = await project(t)
  const refused = (options, pattern) => assert.rejects(toolkitHarvest({ targetRoot: root, ...options }, offline), (error) => pattern.test(`${error.message} ${(error.details ?? []).join(' ')}`))
  await refused({ ref: ['core'] }, /--ref 값은 도메인/)
  await refused({ ref: ['AUTH'] }, /AUTH 도메인이 없습니다.*도메인: CORE SIDE/)
  await refused({ tasks: ['T1'] }, /--tasks 값은 T###/)
  await refused({ tasks: ['T009..T001'] }, /--tasks 범위/)
  await refused({ match: [' '] }, /--match 값은 찾을 낱말/)
  // A word no finished task's title or goal has may still be a decision's word: the refusal names those decisions.
  await refused({ match: ['whole'] }, /끝난\(done\) 태스크가 없습니다\. 그 낱말이 있는 결정: CORE-3\(태스크 2\) — --ref <결정 ID>로 범위를 잡으세요\. 범위 없이/)
  await refused({ ref: ['SIDE'], paths: ['src/rows.js'] }, /끝난\(done\) 태스크가 없습니다.*도메인별/)
  await refused({ ref: ['CORE'], top: '0' }, /--top 값은 1 이상/)
  await assert.rejects(toolkitHarvest({ targetRoot: await scratch(t) }, offline), /spec\/tasks에 태스크가 없습니다/)
})

test('the command prints a bounded reading list and the whole record as JSON', async (t) => {
  const root = await project(t)
  const overview = (await cli(['harvest', '--target', root])).stdout
  assert.match(overview, /끝난 태스크 4개/); assert.match(overview, /^ {2}CORE: 4 · 2 · 3 · ✎4 · 1$/m); assert.match(overview, /^다음: gusta toolkit harvest --match <낱말>/m)
  const text = (await cli(['harvest', '--ref', 'CORE', '--top', '1', '--target', root])).stdout
  for (const pattern of [/^범위: 끝난 태스크 4개 \(T001–T004, 260110–260113\) · CORE\n {2}T001 260110 Write the rows \[고침\]\n {2}T002 260110 Add the sum helper \[고침\] \[기댐\] \[explore\]\n {2}T003 260112 Sort the rows by key\n {2}T004 260113 List totals in the side panel$/m,
    /^다시 고친 태스크 [^\n]*\n {2}T001 Write the rows\n {4}T003 goal: T001 wrote rows as they arrived, so two runs of one input differed\.$/m,
    /^나중 태스크들이 기대는 태스크 [^\n]*\n {2}T002 Add the sum helper\n {4}T004 acceptance: The panel shows the total the T002 helper returns\.\n {4}T003 impl notes: Keep the T002 helper as it is\.$/m,
    /… 외 1개 \(--top <n> 또는 --json\)/, /^ {2}CORE-1 · 2\/2 · ✎2 — Rows are sorted by key/m, /^ {4}r4 260112 sorted by name→sorted by key$/m, /^ {2}CORE-2 \[x\] Rows are written as they arrive/m,
    /^ {2}CORE-4 삭제 r4 260112 the cache of written rows$/m, /^맡김이 정한 것과 버린 대안·남긴 일 [^\n]*\n {2}260113 decided SIDE-1 T004: panel layout → one column \(alt: two columns\) \[260113-cd34\.md\]$/m,
    /^건드린 경로 \(태스크 수\): src\/rows\.js \(2, 없음\) · src\/panel\.js \(1, 없음\) · src\/sort\.js \(1, 없음\) · src\/sum\.js \(1\)$/m, /explore 태스크/, /^다음: 위 태스크 파일/m]) assert.match(text, pattern)
  assert.doesNotMatch(text, /CORE-3 ·/)
  const matched = (await cli(['harvest', '--match', 'rows', '--match', 'panel', '--target', root])).stdout
  assert.match(matched, /^범위: 끝난 태스크 3개 \(T001–T004, 260110–260113\) · rows panel$/m)
  assert.match(matched, /^이 낱말이 있는 결정 [^\n]*--ref로 범위를 다시 잡는다:\n {2}CORE-1 · 2 — Rows are sorted by key[^\n]*\n {2}CORE-2 \[x\] · 0 — Rows are written as they arrive/m)
  assert.doesNotMatch(text, /이 낱말이 있는 결정/)
  assert.match((await cli(['harvest', '--tasks', 'T001', '--target', root])).stdout, /^건드린 경로 \(태스크 수\): src\/rows\.js \(1, 없음 → T003\)$/m)
  const json = JSON.parse((await cli(['harvest', '--ref', 'CORE', '--ref', 'SIDE', '--json', '--target', root])).stdout)
  assert.deepEqual([json.ok, json.scope.ref, json.tasks.length], [true, ['CORE', 'SIDE'], 4])
  const refused = await cli(['harvest', '--ref', 'AUTH', '--json', '--target', root]).catch((error) => error)
  assert.equal(refused.code, 1); assert.match(JSON.parse(refused.stdout).error, /AUTH 도메인이 없습니다/)
})

test('the reading list puts the lines about the scope\'s own decisions and their untaken options first, reports and inbox together', async (t) => {
  const lines = harvestLines(await toolkitHarvest({ targetRoot: await project(t), ref: ['CORE'] }, offline))
  const at = lines.indexOf('맡김이 정한 것과 버린 대안·남긴 일 (세션 보고서 spec/reports/·결정함):')
  assert.deepEqual(lines.slice(at + 1, at + 7), [
    '  260113 decided SIDE-1 T004: panel layout → one column (alt: two columns) [260113-cd34.md]',
    '  260112 decided CORE-1 T003: which order the rows take → by key, ties in input order (alt: by name | by arrival)',
    '  260113 decided T004 SIDE-1: panel layout → one column',
    '  260112 decided T003: sort in place (alt: a sorted copy | an index) — a copy doubled the memory for a million rows. [260112-ab12.md]',
    '  260112 parked T004 needs the pricing service [260112-ab12.md]',
    '  260113 parked T004: whether the panel may call the pricing service',
  ])
  // A scope too large to read is not listed task by task.
  const many = { ...await toolkitHarvest({ targetRoot: await project(t), ref: ['CORE'] }, offline) }
  many.scope = { ...many.scope, count: 41 }
  assert.equal(harvestLines(many)[1], '  (태스크가 40개를 넘어 목록을 생략합니다 — 범위를 좁히거나 --json)')
})

test('lint --source refuses the source project\'s task and decision IDs and warns of its paths and name', async (t) => {
  const temporary = await scratch(t), root = await project(t)
  // What names the source: its package, and the files it tracks.
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: '@acme/row-writer' }))
  const tracked = { readFile, readdir, stat, git: async (_root, args) => args[0] === 'ls-files' ? 'README.md\nsrc/rows.js\npackages/engine/src/sort.js\n' : '' }
  const clean = await kitCopy(temporary, 'clean')
  const passed = await toolkitLint({ path: clean, source: root }, tracked)
  assert.deepEqual([passed.ok, passed.errors], [true, []])
  assert.deepEqual(await toolkitLint({ path: clean }), passed)
  // The sample project is the kit's own: its tasks, decisions and paths are not the source's.
  const leaked = await kitCopy(temporary, 'leaked', () => {}, {
    'assets/guide.md': '# Guide\nSort before writing (CORE-1), as T003 did.\nUTF-8 and T900 are not IDs of the source.\nThe sorter lives in packages/engine/src, next to src/rows.js. README.md and lib/rows.js are no source paths.\nLearned in Row-Writer (not in row-writers).\n',
    'sample/spec/notes.md': 'CORE-1 and T001 belong to the sample, like src/rows.js.\n',
  })
  // Its slots still have to be filled.
  const unbuilt = await kitCopy(temporary, 'unbuilt', () => {}, { 'sample/spec/ssot/ARCH.md': '# ARCH\n- ARCH-1 [o] runtime: <fill: the runtime>\n' })
  assert.deepEqual((await toolkitLint({ path: unbuilt, source: root }, tracked)).errors, ['채우지 않은 골격 자리가 1곳 남아 있습니다.', 'sample/spec/ssot/ARCH.md:2: <fill: the runtime>'])
  const result = await toolkitLint({ path: leaked, source: root }, tracked)
  assert.equal(result.ok, false); assert.equal(result.next, undefined)
  assert.match(result.errors[0], /원본 프로젝트의 ID가 2곳에 남아 있습니다[^\n]*\{\{task\.<key>\}\}/)
  assert.deepEqual(result.errors.slice(1), ['assets/guide.md:2: T003', 'assets/guide.md:2: CORE-1'])
  assert.deepEqual(result.warnings.slice(-2), [
    '원본 프로젝트의 경로가 2곳에 있습니다 — 설치될 프로젝트의 경로는 intake로 받습니다: assets/guide.md:4: packages/engine/src · assets/guide.md:4: src/rows.js',
    '원본 프로젝트의 이름이 1곳에 있습니다: assets/guide.md:5: Row-Writer',
  ])
  // Without the source there is nothing to compare with.
  assert.equal((await toolkitLint({ path: leaked })).ok, true)
  await assert.rejects(toolkitLint({ path: clean, source: temporary }), /--source [^\n]*읽지 못했습니다/)
  const refused = await cli(['lint', leaked, '--source', root]).catch((error) => error)
  assert.equal(refused.code, 1); assert.match(refused.stderr, /assets\/guide\.md:2: CORE-1/)
  const printed = (await cli(['lint', clean])).stdout
  assert.match(printed, /^통과: /m); assert.match(printed, /^다음: lint는 파일을 하나씩만 봅니다/m)
})
