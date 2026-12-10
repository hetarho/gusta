import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { validateManifest, lintToolkit, inspectToolkit, templateErrors, renderText, compareVersions, satisfies, checkAnswer, applies } from '../src/toolkit-manifest.mjs'
import { KIT, kitCopy, template } from './helpers/toolkit-fixture.mjs'

const base = JSON.parse(await readFile(path.join(KIT, 'toolkit.json'), 'utf8'))
const changed = (edit) => { const manifest = structuredClone(base); return edit(manifest) ?? manifest }
async function scratch(t) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  return temporary
}

test('the fixture kit is a valid package', async () => {
  assert.deepEqual(validateManifest(base), [])
  const result = await lintToolkit({ path: KIT })
  assert.deepEqual(result, { schemaVersion: 1, ok: true, name: 'sample-kit', version: '1.0.0', tasks: 3, errors: [], warnings: [] })
})

// One case per manifest rule: the change that breaks it and the message naming the place.
const RULES = [
  ['an unknown top-level key is named', (m) => { m.pricing = { amount: 1 } }, /toolkit\.json: 알 수 없는 키 pricing/],
  ['schemaVersion is 1', (m) => { m.schemaVersion = 2 }, /^schemaVersion/],
  ['name is kebab-case', (m) => { m.name = 'Sample_Kit' }, /^name: kebab-case/],
  ['version is semver', (m) => { m.version = '1.0' }, /^version: semver/],
  ['title is required', (m) => { delete m.title }, /^title:/],
  ['description is one line', (m) => { m.description = 'one\ntwo' }, /^description:/],
  ['license is an object', (m) => { m.license = 'MIT' }, /^license: 객체/],
  ['license keys are known', (m) => { m.license.price = 3 }, /license: 알 수 없는 키 price/],
  ['license.terms stays inside the package', (m) => { m.license.terms = '../TERMS.md' }, /^license\.terms/],
  ['commerce is an object', (m) => { m.commerce = 'paid' }, /^commerce: 객체/],
  ['hooks keys are known', (m) => { m.hooks = { 'post-install': 'true' } }, /hooks: 알 수 없는 키 post-install/],
  ['hooks.license-check is a command', (m) => { m.hooks = { 'license-check': ['true'] } }, /^hooks\.license-check/],
  ['requires keys are known', (m) => { m.requires.node = '>=20.0.0' }, /requires: 알 수 없는 키 node/],
  ['requires.gusta is >=x.y.z only', (m) => { m.requires.gusta = '^0.18.0' }, /^requires\.gusta: >=x\.y\.z/],
  ['intake is an array', (m) => { m.intake = {} }, /^intake: 배열/],
  ['intake id shape', (m) => { m.intake[0].id = 'Label' }, /^intake\[0\]\.id/],
  ['intake ids are unique', (m) => { m.intake[1].id = 'label' }, /intake\[1\]\.id: 중복된 id label/],
  ['intake keys are known', (m) => { m.intake[0].hint = 'x' }, /intake\[0\]: 알 수 없는 키 hint/],
  ['intake question text', (m) => { m.intake[0].question = '' }, /^intake\[0\]\.question/],
  ['intake type', (m) => { m.intake[0].type = 'number' }, /^intake\[0\]\.type: text\|choice\|boolean/],
  ['choice needs options', (m) => { delete m.intake[1].options }, /^intake\[1\]\.options: 중복 없는/],
  ['options only on choice', (m) => { m.intake[0].options = ['a'] }, /^intake\[0\]\.options: choice 질문에만/],
  ['default is one of the options', (m) => { m.intake[1].default = 'gamma' }, /^intake\[1\]\.default: choice 값이 아닙니다 \(alpha\|beta\)/],
  ['boolean default', (m) => { m.intake[2].default = 'maybe' }, /^intake\[2\]\.default: boolean/],
  ['required is boolean', (m) => { m.intake[0].required = 'yes' }, /^intake\[0\]\.required/],
  ['when names a defined question', (m) => { m.intake[3].when = { nope: true } }, /intake\[3\]\.when: 앞에서 정의하지 않은 intake id nope/],
  ['when reads earlier questions only', (m) => { m.intake[0].when = { mode: 'alpha' } }, /intake\[0\]\.when: 앞에서 정의하지 않은 intake id mode/],
  ['when value fits the question', (m) => { m.intake[3].when = { mode: 'gamma' } }, /^intake\[3\]\.when\.mode: choice/],
  ['secret env is UPPER_SNAKE', (m) => { m.secrets[0].env = 'apiKey' }, /^secrets\[0\]\.env: 환경변수 이름은 UPPER_SNAKE/],
  ['secret env names are unique', (m) => { m.secrets[1].env = 'SAMPLE_KIT_API_KEY' }, /secrets\[1\]\.env: 중복된 env/],
  ['secret description', (m) => { delete m.secrets[0].description }, /^secrets\[0\]\.description/],
  ['secret keys are known (a value has no place)', (m) => { m.secrets[0].value = 'x' }, /secrets\[0\]: 알 수 없는 키 value/],
  ['secret when', (m) => { m.secrets[1].when = { mode: 'gamma' } }, /^secrets\[1\]\.when\.mode/],
  ['spendCap amount is positive', (m) => { m.secrets[0].spendCap.amount = 0 }, /^secrets\[0\]\.spendCap\.amount/],
  ['spendCap currency', (m) => { m.secrets[0].spendCap.currency = 'usd' }, /^secrets\[0\]\.spendCap\.currency/],
  ['spendCap meter is a project-relative JSON path', (m) => { m.secrets[0].spendCap.meter = '/var/meter.json' }, /^secrets\[0\]\.spendCap\.meter/],
  ['spendCap meter cannot leave the project', (m) => { m.secrets[0].spendCap.meter = '../meter.json' }, /^secrets\[0\]\.spendCap\.meter/],
  ['touches has no glob', (m) => { m.touches = ['out/*'] }, /^touches:/],
  ['touches is not absolute', (m) => { m.touches = ['/out'] }, /^touches:/],
  ['touches has no ..', (m) => { m.touches = ['out/../src'] }, /^touches:/],
  ['serial is boolean', (m) => { m.serial = 'yes' }, /^serial: true\|false/],
  ['tasks are required', (m) => { delete m.tasks }, /^tasks: 태스크가 하나 이상/],
  ['tasks are not empty', (m) => { m.tasks = [] }, /^tasks: 태스크가 하나 이상/],
  ['task key is kebab-case', (m) => { m.tasks[0].key = 'Prepare' }, /^tasks\[0\]\.key: kebab-case/],
  ['task keys are unique', (m) => { m.tasks[1].key = 'prepare'; m.tasks[2].dep = [] }, /tasks\[1\]\.key: 중복된 key prepare/],
  ['task keys are known', (m) => { m.tasks[0].lane = 'a' }, /tasks\[0\]: 알 수 없는 키 lane/],
  ['template is a package-relative .md', (m) => { m.tasks[0].template = 'templates/prepare.txt' }, /^tasks\[0\]\.template/],
  ['template cannot leave the package', (m) => { m.tasks[0].template = '../prepare.md' }, /^tasks\[0\]\.template/],
  ['judgment is high|low', (m) => { m.tasks[0].judgment = 'medium' }, /^tasks\[0\]\.judgment: high\|low/],
  ['explore is a timebox', (m) => { m.tasks[2].explore = '2d' }, /^tasks\[2\]\.explore/],
  ['task touches stay inside the kit roots', (m) => { m.tasks[0].touches = ['docs/'] }, /tasks\[0\]\.touches: docs\/이 kit touches 밖/],
  ['dep names a known key', (m) => { m.tasks[1].dep = ['setup'] }, /tasks\[1\]\.dep: 알 수 없는 key setup/],
  ['dep is not the task itself', (m) => { m.tasks[1].dep = ['build'] }, /tasks\[1\]\.dep: 자기 자신/],
  ['dep graph is acyclic', (m) => { m.tasks[0].dep = ['tune'] }, /tasks: dep 순환 prepare → tune → build → prepare/],
  ['serial deps point backwards', (m) => { m.serial = true; m.tasks[1].dep = []; m.tasks[2].dep = []; m.tasks[0].dep = ['build'] }, /tasks\[0\]\.dep: serial이면 앞에 나열한/],
  ['files.from stays inside the package', (m) => { m.files[0].from = '/etc/hosts' }, /^files\[0\]\.from/],
  ['files.to stays under the kit files', (m) => { m.files[0].to = '../../STATE.md' }, /^files\[0\]\.to/],
  ['files keys are known', (m) => { m.files[0].mode = '755' }, /files\[0\]: 알 수 없는 키 mode/],
  ['output ids are unique', (m) => { m.outputs.push({ ...m.outputs[0] }) }, /outputs\[1\]\.id: 중복된 id report/],
  ['output path is project-relative', (m) => { m.outputs[0].path = '../report.txt' }, /^outputs\[0\]\.path/],
  ['output kind', (m) => { delete m.outputs[0].kind }, /^outputs\[0\]\.kind/],
  ['verify keys are known', (m) => { m.verify.push = true }, /verify: 알 수 없는 키 push/],
  ['verify commands are plain one-line strings', (m) => { m.verify.commands = ['echo `id`'] }, /^verify\.commands/],
  ['verify.answers names intake ids', (m) => { m.verify.answers = { nope: 'x' } }, /verify\.answers: 알 수 없는 intake id nope/],
  ['verify.answers fit their question', (m) => { m.verify.answers = { mode: 'gamma' } }, /^verify\.answers\.mode: choice/],
  ['verify.sample stays inside the package', (m) => { m.verify.sample = '/tmp/sample' }, /^verify\.sample/],
]
for (const [title, edit, expected] of RULES) {
  test(`manifest rule: ${title}`, () => {
    const errors = validateManifest(changed(edit))
    assert.ok(errors.some((error) => expected.test(error)), `${expected} not in ${JSON.stringify(errors)}`)
  })
}

test('commerce is free-form: any keys pass and are never read', () => {
  assert.deepEqual(validateManifest(changed((m) => { m.commerce = { vendor: 'beta-vendor', tiers: [{ sku: 'B-1', seats: 5 }], anything: { nested: true } } })), [])
  assert.deepEqual(validateManifest(changed((m) => { delete m.commerce; delete m.license; delete m.requires; delete m.intake; delete m.secrets; delete m.files; delete m.verify; m.outputs = []; m.tasks = m.tasks.map(({ key, template: file }) => ({ key, template: file })) })), [])
})

test('a manifest that is not an object or not JSON is one clear error', async (t) => {
  assert.match(validateManifest([])[0], /JSON 객체/)
  const temporary = await scratch(t)
  assert.match((await lintToolkit({ path: temporary })).errors[0], /toolkit\.json이 없습니다/)
  await writeFile(path.join(temporary, 'toolkit.json'), '{ "name": ')
  const broken = await lintToolkit({ path: temporary })
  assert.equal(broken.ok, false); assert.match(broken.errors[0], /toolkit\.json을 읽을 수 없습니다/)
})

test('package files the manifest names must exist with the right kind', async (t) => {
  const temporary = await scratch(t)
  const kit = await kitCopy(temporary, 'kit', (m) => { m.tasks[0].template = 'templates/missing.md'; m.license.terms = 'NOPE.md'; m.verify.sample = 'TERMS.md'; m.files.push({ from: 'assets/nope', to: 'nope' }) })
  const { errors } = await lintToolkit({ path: kit })
  assert.ok(errors.some((error) => /tasks prepare: 템플릿 파일이 없습니다: templates\/missing\.md/.test(error)), JSON.stringify(errors))
  assert.ok(errors.some((error) => /license\.terms: 패키지에 파일이 없습니다: NOPE\.md/.test(error)))
  assert.ok(errors.some((error) => /verify\.sample: 패키지에 디렉터리가 없습니다: TERMS\.md/.test(error)))
  assert.ok(errors.some((error) => /files\[2\]\.from: 패키지에 파일이 없습니다: assets\/nope/.test(error)))
})

test('a package path that links out of the package is refused: nothing of this device is carried into a project', async (t) => {
  const temporary = await scratch(t), elsewhere = path.join(temporary, 'elsewhere')
  await mkdir(path.join(elsewhere, 'private'), { recursive: true }); await writeFile(path.join(elsewhere, 'private/credentials'), 'not the package\'s\n'); await writeFile(path.join(elsewhere, 'task.md'), template('Outside'))
  const kit = await kitCopy(temporary, 'linked', (m) => { m.files.push({ from: 'assets/creds', to: 'creds' }, { from: 'assets/home', to: 'home' }); m.tasks[0].template = 'templates/linked.md' })
  await symlink(path.join(elsewhere, 'private/credentials'), path.join(kit, 'assets/creds')); await symlink(path.join(elsewhere, 'private'), path.join(kit, 'assets/home')); await symlink(path.join(elsewhere, 'task.md'), path.join(kit, 'templates/linked.md'))
  // A link that stays inside the package is the package's own file.
  await symlink('guide.md', path.join(kit, 'assets/guide-link.md'))
  const result = await lintToolkit({ path: kit })
  assert.deepEqual(result.errors, ['tasks prepare: 패키지 밖을 가리키는 링크입니다: templates/linked.md', 'files[2].from: 패키지 밖을 가리키는 링크입니다: assets/creds', 'files[3].from: 패키지 밖을 가리키는 링크입니다: assets/home'])
  const inside = await kitCopy(temporary, 'inside', (m) => { m.files.push({ from: 'assets/guide-link.md', to: 'guide-copy.md' }) })
  await symlink('guide.md', path.join(inside, 'assets/guide-link.md'))
  assert.deepEqual((await lintToolkit({ path: inside })).errors, [])
})

test('a kit without outputs or a sample lints with warnings: verify cannot judge it alone', async (t) => {
  const kit = await kitCopy(await scratch(t), 'kit', (m) => { m.outputs = []; delete m.verify.sample })
  const result = await lintToolkit({ path: kit })
  assert.equal(result.ok, true); assert.equal(result.warnings.length, 2)
  assert.match(result.warnings.join('\n'), /outputs가 없습니다[\s\S]*--sample/)
})

// One case per template rule, judged as the `build` task (dep: prepare) or an explore task.
const task = base.tasks[1], explore = base.tasks[2]
const TEMPLATES = [
  ['a valid template', template('Build it'), task, null],
  ['a quote line is allowed: the installer replaces it', template('Build it').replace('\n\n## goal', '\n> st:todo | ssot:- | base:ARCH@1 | dep:-\n\n## goal'), task, null],
  ['the first line is the title', template('Build it').replace('# Build it', 'Build it'), task, /첫 줄은 `# <title>`/],
  ['the title carries no task ID', template('T012 Build it'), task, /태스크 ID를 쓰지 않습니다/],
  ['only a quote line may sit under the title', template('Build it').replace('\n\n## goal', '\nSome prose.\n\n## goal'), task, /인용줄만 둘 수 있습니다/],
  ['sections follow the task skeleton', template('Build it').replace('## impl notes', '## notes'), task, /섹션은 ## goal \/ ## acceptance \/ ## impl notes \/ ## result 순서/],
  ['no section beyond the skeleton', `${template('Build it')}\n## appendix\n- x\n`, task, /섹션은 ## goal/],
  ['goal is filled', template('Build it', { goal: '' }), task, /## goal이 비어/],
  ['acceptance has an open check', template('Build it', { acceptance: 'It works.' }), task, /`- \[ \]` 항목이 필요/],
  ['acceptance is not pre-checked', template('Build it', { acceptance: '- [ ] one\n- [v] two' }), task, /체크된 항목 금지/],
  ['result stays empty', `${template('Build it')}- outcome: done\n`, task, /## result는 비워/],
  ['an explore task carries its exit line', template('Tune it'), explore, /exit: …` 줄이 필요/],
  ['an explore task with an exit line', template('Tune it', { acceptance: '- [ ] measured\n- [ ] exit: record the measurement and finish' }), explore, null],
  ['an unknown intake placeholder', template('Build it', { goal: 'Use {{intake.color}}.' }), task, /풀 수 없는 자리표시자 \{\{intake\.color\}\}/],
  ['an unknown task placeholder', template('Build it', { goal: 'After {{task.setup}}.' }), task, /풀 수 없는 자리표시자 \{\{task\.setup\}\}/],
  ['an unknown kit placeholder', template('Build it', { goal: 'Kit {{kit.vendor}}.' }), task, /풀 수 없는 자리표시자 \{\{kit\.vendor\}\}/],
  ['a secret is named by its env only', template('Build it', { notes: '- key {{secret.api.value}}' }), task, /풀 수 없는 자리표시자 \{\{secret\.api\.value\}\}/],
  ['an unknown secret placeholder', template('Build it', { notes: '- key {{secret.other.env}}' }), task, /풀 수 없는 자리표시자 \{\{secret\.other\.env\}\}/],
  ['an unclosed placeholder', template('Build it', { goal: 'Use {{intake.label.' }), task, /닫히지 않은 자리표시자/],
  ['a raw task number names another project\'s task', template('Build it', { notes: '- as T204 did, reuse the helper' }), task, /태스크 번호를 직접 쓰지 않습니다\(T204\)[^\n]*\{\{task\.<key>\}\}/],
  ['every known placeholder resolves', template('Build {{kit.name}}', { goal: '{{intake.label}} {{intake.mode}} {{task.prepare}} {{kit.version}} {{kit.files}} {{ secret.api.env }}' }), task, null],
  ['a private key block is a secret literal', template('Build it', { notes: '- -----BEGIN RSA PRIVATE KEY-----' }), task, /비밀값처럼 보이는 리터럴/],
  ['a provider-style key is a secret literal', template('Build it', { notes: `- use sk-${'a1B2c3D4'.repeat(4)}` }), task, /비밀값처럼 보이는 리터럴/],
  ['an assigned token is a secret literal', template('Build it', { notes: `- API_KEY=${'9f8e7d6c'.repeat(4)}` }), task, /비밀값처럼 보이는 리터럴/],
  ['prose about a token is not a literal', template('Build it', { notes: '- token: read-it-from-the-environment-variable, never from a file' }), task, null],
]
for (const [title, text, entry, expected] of TEMPLATES) {
  test(`template rule: ${title}`, () => {
    const errors = templateErrors(text, entry, base)
    if (expected) assert.ok(errors.some((error) => expected.test(error)), `${expected} not in ${JSON.stringify(errors)}`)
    else assert.deepEqual(errors, [])
  })
}

test('a secret-looking literal is reported by its first characters only', () => {
  const literal = `sk-${'a1B2c3D4'.repeat(4)}`
  const [error] = templateErrors(template('Build it', { notes: `- use ${literal}` }), task, base)
  assert.ok(!error.includes(literal)); assert.match(error, /sk-a1B…/)
})

test('template errors carry the template path, and a broken template is not loaded', async (t) => {
  const kit = await kitCopy(await scratch(t), 'kit', () => {}, { 'templates/build.md': template('Build it', { goal: 'Use {{intake.color}}.' }) })
  const inspected = await inspectToolkit(kit)
  assert.deepEqual(inspected.errors, ['templates/build.md: 풀 수 없는 자리표시자 {{intake.color}}'])
  assert.deepEqual([...inspected.templates.keys()], ['prepare', 'tune'])
})

test('renderText fills placeholders and refuses a value it was not given', () => {
  const values = { kit: { name: 'sample-kit', version: '1.0.0', files: 'spec/kits/sample-kit/files' }, intake: { label: 'weekly', mode: 'alpha' }, task: { prepare: 'T007' }, secret: { api: 'SAMPLE_KIT_API_KEY' } }
  assert.equal(renderText('{{kit.name}}@{{kit.version}} {{intake.label}} after {{ task.prepare }} via {{secret.api.env}} in {{kit.files}}', values, base), 'sample-kit@1.0.0 weekly after T007 via SAMPLE_KIT_API_KEY in spec/kits/sample-kit/files')
  assert.throws(() => renderText('{{task.build}}', values, base), /풀 수 없는 자리표시자/)
})

test('versions compare as semver and requires.gusta is a floor', () => {
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0)
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('0.18.1', '0.19.0'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0+build.2', '1.0.0'), 0)
  assert.equal(satisfies('>=0.18.0', '0.18.1'), true)
  assert.equal(satisfies('>= 0.18.1', '0.18.1'), true)
  assert.equal(satisfies('>=0.19.0', '0.18.1'), false)
  assert.equal(satisfies('^0.18.0', '0.18.1'), false)
})

test('answers are judged in their question type and when compares the answers so far', () => {
  const [label, mode, tune] = base.intake
  assert.deepEqual(checkAnswer(label, '  weekly\n digest '), { value: 'weekly digest' })
  assert.ok(checkAnswer(label, '').error); assert.ok(checkAnswer(label, { a: 1 }).error)
  assert.deepEqual(checkAnswer(mode, 'beta'), { value: 'beta' }); assert.equal(checkAnswer(mode, 'gamma').error, 'alpha|beta')
  assert.deepEqual(checkAnswer(tune, 'yes'), { value: true }); assert.deepEqual(checkAnswer(tune, false), { value: false }); assert.ok(checkAnswer(tune, 'maybe').error)
  assert.equal(applies(undefined, {}), true)
  assert.equal(applies({ tune: true }, { tune: true }), true)
  assert.equal(applies({ tune: true }, { tune: false }), false)
  assert.equal(applies({ tune: true }, {}), false)
})
