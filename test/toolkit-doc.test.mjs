import assert from 'node:assert/strict'
import { readFile, writeFile, rm, rename, mkdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { renderKit, parseKit, renderIntake, parseIntake, readKits, cell, kitDir, kitFilesDir } from '../src/toolkit-doc.mjs'
import { parseKitRef, kitValue } from '../src/spec-format.mjs'
import { toolkitAdd } from '../src/toolkit.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { readTaskBoard } from '../src/task-board.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'

const RECORD = { name: 'sample-kit', version: '1.2.0', st: 'installed@261210', source: 'kits/sample-kit', ssot: 'ARCH-1', vendor: 'alpha-vendor', sku: 'SK-1',
  tasks: [{ key: 'prepare', task: 'T003', version: '1.0.0', st: 'done@261101' }, { key: 'build', task: 'T004', version: '1.2.0', st: 'todo' }],
  outputs: [{ id: 'report', path: 'out/report.txt', kind: 'text report' }], verify: ['node check.js --strict'] }

test('KIT.md renders to its fixed skeleton and parses back', () => {
  const text = renderKit(RECORD)
  assert.equal(text, ['---', 'gusta-kind: kit', '---', '# KIT sample-kit', '> v:1.2.0 | st:installed@261210 | source:kits/sample-kit | ssot:ARCH-1 | vendor:alpha-vendor | sku:SK-1', '', '## tasks', '| key | task | version | st-at-install |', '|---|---|---|---|',
    '| prepare | T003 | 1.0.0 | done@261101 |', '| build | T004 | 1.2.0 | todo |', '', '## outputs', '- report: out/report.txt (text report)', '', '## verify', '- `node check.js --strict`', ''].join('\n'))
  assert.deepEqual(parseKit(text), { ...RECORD, sections: ['tasks', 'outputs', 'verify'] })
  // Nothing bound, no vendor, nothing to list: `-` everywhere, never a blank.
  const bare = renderKit({ ...RECORD, ssot: null, vendor: null, sku: null, tasks: [], outputs: [], verify: [] })
  assert.match(bare, /^> v:1\.2\.0 \| st:installed@261210 \| source:kits\/sample-kit \| ssot:-$/m)
  assert.match(bare, /## outputs\n- -\n\n## verify\n- -\n$/)
  assert.deepEqual(parseKit(bare), { ...RECORD, ssot: null, vendor: null, sku: null, tasks: [], outputs: [], verify: [], sections: ['tasks', 'outputs', 'verify'] })
})

test('INTAKE.md keeps one line per answer and per secret — a name and a state, with no field for a value', () => {
  const answers = [{ id: 'label', value: 'weekly | digest\nsecond line' }, { id: 'mode', value: 'alpha' }, { id: 'budget', value: '-' }]
  const secrets = [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', state: 'provided', spendCap: { amount: 2.5, currency: 'USD', meter: 'out/meter.json' }, value: SECRET }, { id: 'extra', env: 'SAMPLE_KIT_EXTRA', state: 'missing', spendCap: null, value: null }]
  const text = renderIntake({ name: 'sample-kit', version: '1.2.0', answers, secrets })
  assert.ok(!text.includes(SECRET))
  assert.match(text, /^---\ngusta-kind: intake\n---\n# INTAKE /); assert.deepEqual(text.split('\n').slice(6), ['- label: weekly / digest second line', '- mode: alpha', '- budget: -', '- secret api: env SAMPLE_KIT_API_KEY | provided | cap 2.5 USD | meter out/meter.json', '- secret extra: env SAMPLE_KIT_EXTRA | missing | cap -', ''])
  const parsed = parseIntake(text)
  assert.equal(parsed.name, 'sample-kit'); assert.equal(parsed.kit, 'sample-kit@1.2.0'); assert.deepEqual(parsed.malformed, [])
  assert.deepEqual(parsed.answers, [{ id: 'label', value: 'weekly / digest second line' }, { id: 'mode', value: 'alpha' }, { id: 'budget', value: '-' }])
  assert.deepEqual(parsed.secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', state: 'provided', spendCap: { amount: 2.5, currency: 'USD', meter: 'out/meter.json' } }, { id: 'extra', env: 'SAMPLE_KIT_EXTRA', state: 'missing', spendCap: null }])
  // A secret line carrying anything more is malformed, not an answer.
  assert.deepEqual(parseIntake(`${text}- secret api: env SAMPLE_KIT_API_KEY | provided | cap - | value abc\n- Not a line\n`).malformed, ['- secret api: env SAMPLE_KIT_API_KEY | provided | cap - | value abc', '- Not a line'])
})

test('helpers: a cell is one line without a separator, kit paths live under spec/kits, kit refs are name@semver', () => {
  assert.equal(cell('a | b\n c'), 'a / b c'); assert.equal(cell('red\u001b[31m\ttext'), 'red [31m text'); assert.equal(cell(''), '-'); assert.equal(cell(undefined), '-'); assert.equal(cell(false), 'false')
  assert.equal(kitDir('sample-kit'), 'spec/kits/sample-kit'); assert.equal(kitFilesDir('sample-kit'), 'spec/kits/sample-kit/files')
  assert.deepEqual(parseKitRef('sample-kit@1.2.0'), { name: 'sample-kit', version: '1.2.0' })
  assert.deepEqual(parseKitRef('sample-kit@1.2.0-rc.1'), { name: 'sample-kit', version: '1.2.0-rc.1' })
  for (const bad of ['sample-kit', 'Sample@1.0.0', 'sample-kit@1.0', 'sample-kit@1.0.0@x', '@1.0.0', '-', '']) assert.equal(parseKitRef(bad), null, bad)
  assert.equal(kitValue('-'), null); assert.equal(kitValue(undefined), null); assert.equal(kitValue('a@1.0.0'), 'a@1.0.0')
})

async function installed(t) {
  const { root, temporary } = await fixture(t, 1)
  await toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  const file = (name) => path.join(root, 'spec/kits/sample-kit', name)
  const edit = async (target, change) => { const text = await readFile(target, 'utf8'), next = change(text); assert.notEqual(next, text, 'the edit changed nothing'); await writeFile(target, next) }
  const errors = async () => (await lintSpec({ targetRoot: root })).errors
  return { root, file, edit, errors }
}

test('lint accepts what add wrote and reads the records back', async (t) => {
  const { root, errors } = await installed(t)
  assert.deepEqual(await errors(), [])
  const [entry] = await readKits(root)
  assert.equal(entry.name, 'sample-kit'); assert.equal(entry.kit.tasks.length, 3); assert.equal(entry.intake.secrets.length, 1)
  assert.deepEqual(await readKits(path.join(root, 'spec')), [])
})

// One case per rule of the kit skeleton: the edit to KIT.md and the lint error it must raise.
const KIT_RULES = [
  ['title names the folder', (text) => text.replace('# KIT sample-kit', '# KIT other-kit'), /kits\/sample-kit\/KIT\.md: 제목이 '# KIT sample-kit'가 아닙니다/],
  ['v is semver', (text) => text.replace('v:1.0.0', 'v:1.0'), /KIT\.md: v 형식 오류: 1\.0 \(semver\)/],
  ['st is installed or removed with a date', (text) => text.replace(/st:installed@\d{6}/, 'st:active'), /KIT\.md: st 형식 오류: active/],
  ['source is recorded', (text) => text.replace(' | source:sample-kit', ''), /KIT\.md: 인용줄에 source: 필드가 없습니다/],
  ['ssot is a decision ID', (text) => text.replace('ssot:-', 'ssot:ARCH'), /KIT\.md: ssot 형식 오류: ARCH/],
  ['ssot names an existing decision', (text) => text.replace('ssot:-', 'ssot:ARCH-9'), /KIT\.md: 존재하지 않는 결정 참조: ARCH-9/],
  ['no section beyond the skeleton', (text) => `${text}\n## notes\n- x\n`, /KIT\.md: FORMAT 골격 밖 섹션이 있습니다: ## notes/],
  ['every skeleton section is present', (text) => text.replace(/## verify\n[\s\S]*$/, ''), /KIT\.md에 ## verify 섹션이 없습니다/],
  ['a row names an existing task', (text) => text.replace('| tune | T004 |', '| tune | T099 |'), /KIT\.md: tune → T099가 tasks 표에도 tasks\/done\/에도 없습니다/],
  ['a row task is a task ID', (text) => text.replace('| tune | T004 |', '| tune | 4 |'), /KIT\.md: tasks 행 tune의 task 형식 오류: 4/],
  ['row keys are unique', (text) => text.replace('| tune | T004 |', '| build | T004 |'), /KIT\.md: tasks 행의 key가 잘못됐거나 중복입니다: build/],
  ['a row version is semver', (text) => text.replace('| tune | T004 | 1.0.0 |', '| tune | T004 | latest |'), /KIT\.md: tasks 행 tune의 version 형식 오류: latest/],
]
for (const [title, change, expected] of KIT_RULES) {
  test(`kit record rule: ${title}`, async (t) => {
    const { file, edit, errors } = await installed(t)
    await edit(file('KIT.md'), change)
    const found = await errors()
    assert.ok(found.some((error) => expected.test(error)), `${expected} not in ${JSON.stringify(found)}`)
  })
}

test('kit folder rules: the record must exist, the folder is the kit name, INTAKE lines keep their shape', async (t) => {
  const { root, file, edit, errors } = await installed(t)
  await edit(file('INTAKE.md'), (text) => `${text.replace('# INTAKE sample-kit', '# INTAKE other')}- secret api: env SAMPLE_KIT_API_KEY | provided | cap - | value abcdefgh\n`)
  let found = await errors()
  assert.ok(found.some((error) => /kits\/sample-kit\/INTAKE\.md: 제목이 '# INTAKE sample-kit'가 아닙니다/.test(error)), JSON.stringify(found))
  assert.ok(found.some((error) => /kits\/sample-kit\/INTAKE\.md: 줄 형식 오류: "- secret api …"/.test(error)), JSON.stringify(found))
  assert.ok(!found.join('\n').includes('abcdefgh'))
  await rm(file('KIT.md'))
  found = await errors()
  assert.ok(found.some((error) => /kits\/sample-kit\/KIT\.md이 없습니다/.test(error)), JSON.stringify(found))
  await mkdir(path.join(root, 'spec/kits/Bad_Name'))
  await rename(file('INTAKE.md'), path.join(root, 'spec/kits/Bad_Name/INTAKE.md'))
  assert.ok((await errors()).some((error) => /kits\/Bad_Name\/: 폴더 이름은 kebab-case 툴킷 이름입니다/.test(error)))
})

test('a task kit: field is checked for shape only, by lint and by the task board', async (t) => {
  const { root, edit, errors } = await installed(t)
  const task = path.join(root, 'spec/tasks/T003.sample-kit-build.md')
  assert.equal((await readTaskBoard({ targetRoot: root })).tasks.find((entry) => entry.id === 'T003').kit, 'sample-kit@1.0.0')
  // A kit that is not installed is still a valid shape: the field is provenance, not a link lint follows.
  await edit(task, (text) => text.replace('kit:sample-kit@1.0.0', 'kit:other-kit@3.1.4'))
  assert.deepEqual(await errors(), [])
  await edit(task, (text) => text.replace('kit:other-kit@3.1.4', 'kit:other-kit'))
  assert.ok((await errors()).some((error) => /tasks\/T003\.sample-kit-build\.md: kit 형식 오류: other-kit \(<name>@<version>\|-\)/.test(error)))
  const board = await readTaskBoard({ targetRoot: root })
  assert.equal(board.ok, false); assert.ok(board.errors.some((error) => /kit 형식 오류: other-kit/.test(error)))
  await edit(task, (text) => text.replace('kit:other-kit', 'kit:-'))
  assert.deepEqual(await errors(), [])
  assert.equal((await readTaskBoard({ targetRoot: root })).tasks.find((entry) => entry.id === 'T003').kit, null)
})
