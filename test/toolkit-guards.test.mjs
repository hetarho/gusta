import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { toolkitAdd } from '../src/toolkit.mjs'
import { resolveIntake } from '../src/toolkit-intake.mjs'
import { parseIntake } from '../src/toolkit-doc.mjs'
import { storedSecrets, writeKitSecrets } from '../src/toolkit-secrets.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, ANSWERS, injected, kitCopy, grepRepo, cli } from './helpers/toolkit-fixture.mjs'

const read = (root, file) => readFile(path.join(root, file), 'utf8')
const present = (file) => access(file).then(() => true, () => false)
const add = (root, temporary, options = {}, extra = {}) => toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`], ...options }, injected(temporary, extra))
const manifest = JSON.parse(await readFile(path.join(KIT, 'toolkit.json'), 'utf8'))
// Nothing of a refused install may remain: same commit, clean tree, no kit folder, no kit task.
async function untouched(root, head) {
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(await present(path.join(root, 'spec/kits')), false)
  assert.deepEqual((await readdir(path.join(root, 'spec/tasks'))).filter((name) => name.includes('sample-kit')), [])
}

test('without a terminal every required answer and secret must be given: the refusal names exactly what is missing', async (t) => {
  const { root, temporary, initial } = await fixture(t, 1)
  const refused = await toolkitAdd({ path: KIT, targetRoot: root, answersValue: { tune: true } }, injected(temporary)).catch((error) => error)
  assert.match(refused.message, /필수 intake 답이나 secret이 없습니다/)
  // label has no default; budget became required because tune is true; mode has a default; extra applies to beta only.
  assert.deepEqual(refused.details, ['intake label', 'intake budget', 'secret api (env SAMPLE_KIT_API_KEY)'])
  assert.deepEqual(refused.missing, { intake: ['label', 'budget'], secrets: ['api'] })
  await untouched(root, initial)
  await assert.rejects(add(root, temporary, { answersValue: { ...ANSWERS, colour: 'red' } }), (error) => { assert.deepEqual(error.details, ['intake colour']); return true })
  await assert.rejects(add(root, temporary, { answersValue: { ...ANSWERS, mode: 'gamma' } }), (error) => { assert.deepEqual(error.details, ['mode: alpha|beta']); return true })
  await assert.rejects(add(root, temporary, { secret: [`OTHER_KEY=${SECRET}`] }), (error) => { assert.deepEqual(error.details, ['secret OTHER_KEY']); assert.ok(!JSON.stringify([error.message, error.details]).includes(SECRET)); return true })
  await assert.rejects(add(root, temporary, { secret: ['SAMPLE_KIT_API_KEY'] }), (error) => /--secret은 <ENV>=<값>/.test(error.message))
  await untouched(root, initial)
})

test('a secret may come from --secret, the environment variable, or the value this device already holds', async (t) => {
  const fromEnv = await fixture(t, 1)
  const base = injected(fromEnv.temporary)
  const first = await toolkitAdd({ path: KIT, targetRoot: fromEnv.root, answersValue: { ...ANSWERS, mode: 'beta' } }, { ...base, env: { ...base.env, SAMPLE_KIT_API_KEY: SECRET } })
  // beta mode brings the optional second secret into scope: recorded as missing, not required.
  assert.deepEqual(first.secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', state: 'provided', required: true }, { id: 'extra', env: 'SAMPLE_KIT_EXTRA', state: 'missing', required: false }])
  assert.deepEqual(await storedSecrets(fromEnv.root, 'sample-kit', { env: base.env }), { SAMPLE_KIT_API_KEY: SECRET })
  assert.match(await read(fromEnv.root, first.intake), /^- secret extra: env SAMPLE_KIT_EXTRA \| missing \| cap -$/m)
  assert.deepEqual(await grepRepo(fromEnv.root, SECRET), [])

  const stored = await fixture(t, 1)
  const env = injected(stored.temporary).env
  await writeKitSecrets(stored.root, 'sample-kit', { SAMPLE_KIT_API_KEY: SECRET }, { env })
  const second = await toolkitAdd({ path: KIT, targetRoot: stored.root, answersValue: ANSWERS }, injected(stored.temporary))
  assert.equal(second.secrets[0].state, 'provided')
  assert.deepEqual(await grepRepo(stored.root, SECRET), [])
})

test('at a terminal the intake is asked in order: defaults on Enter, retries on a wrong value, `when` skips, secrets too', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  const asked = [], replies = { label: ['', 'release notes'], mode: ['gamma', 'beta'], tune: [''], api: [SECRET], extra: [''] }
  const ask = async (item) => { asked.push(`${item.kind}:${item.id}`); return replies[item.id].shift() }
  const result = await toolkitAdd({ path: KIT, targetRoot: root }, injected(temporary, { ask }))
  // label: empty then answered (required, no default) · mode: invalid then valid · tune: Enter = default false, so budget is never asked.
  assert.deepEqual(asked, ['intake:label', 'intake:label', 'intake:mode', 'intake:mode', 'intake:tune', 'secret:api', 'secret:extra'])
  assert.deepEqual(parseIntake(await read(root, result.intake)).answers, [{ id: 'label', value: 'release notes' }, { id: 'mode', value: 'beta' }, { id: 'tune', value: 'false' }, { id: 'budget', value: '-' }])
  assert.deepEqual(result.secrets.map((secret) => secret.state), ['provided', 'missing'])
  assert.deepEqual(await grepRepo(root, SECRET), [])
})

test('resolveIntake: an answer kept from the installed version wins, and what was given is never asked', async () => {
  const asked = []
  const resolved = await resolveIntake({ manifest, given: { label: 'new label', tune: true, budget: 'two hours' }, kept: { label: 'old label', mode: '-', budget: '-' }, secretsGiven: {}, stored: { SAMPLE_KIT_API_KEY: SECRET }, env: {},
    ask: async (item) => { asked.push(item.id); return item.id === 'mode' ? 'beta' : '' } })
  assert.deepEqual(resolved.answers, [{ id: 'label', value: 'old label' }, { id: 'mode', value: 'beta' }, { id: 'tune', value: 'true' }, { id: 'budget', value: 'two hours' }])
  assert.deepEqual(asked, ['mode', 'extra'])
  assert.deepEqual(resolved.missing, { intake: [], secrets: [] })
  assert.deepEqual(resolved.secrets.map(({ id, state, value }) => ({ id, state, has: value !== null })), [{ id: 'api', state: 'provided', has: true }, { id: 'extra', state: 'missing', has: false }])
})

test('a lint failure after writing undoes every file; the reserved numbers stay burned', async (t) => {
  const { root, temporary, initial } = await fixture(t, 2)
  let calls = 0
  const lint = async (options) => { const result = await lintSpec(options); calls += 1; return calls === 2 ? { ...result, errors: [...result.errors, 'tasks/T003.sample-kit-prepare.md: injected failure'] } : result }
  const failed = await add(root, temporary, {}, { lint }).catch((error) => error)
  assert.match(failed.message, /spec lint를 통과하지 못해 모두 되돌렸습니다/)
  assert.deepEqual(failed.details, ['tasks/T003.sample-kit-prepare.md: injected failure'])
  await untouched(root, initial)
  assert.equal(await read(root, 'spec/STATE.md'), await git(root, 'show', 'HEAD:spec/STATE.md') + '\n')
  // The value is stored only after the documents pass.
  assert.deepEqual(await storedSecrets(root, 'sample-kit', { env: injected(temporary).env }), {})
  const again = await add(root, temporary)
  assert.deepEqual(again.tasks.map((task) => task.id), ['T006', 'T007', 'T008'])
})

test('a secret value can never be written into the repository, whatever carries it', async (t) => {
  const { root, temporary, initial } = await fixture(t, 1)
  const leaked = await add(root, temporary, { answersValue: { label: `label ${SECRET}` } }).catch((error) => error)
  assert.match(leaked.message, /secret 값이 저장소에 쓰일 파일에 들어 있어 모두 되돌렸습니다/)
  assert.ok(leaked.details.includes('spec/kits/sample-kit/INTAKE.md')); assert.ok(!JSON.stringify([leaked.message, leaked.details]).includes(SECRET))
  await untouched(root, initial)
  assert.deepEqual(await grepRepo(root, SECRET), [])
  // The same guard covers a package file.
  const kit = await kitCopy(temporary, 'leaky', () => {}, { 'assets/data/notes.txt': `copied by mistake: ${SECRET}\n` })
  const second = await add(root, temporary, { path: kit }).catch((error) => error)
  assert.deepEqual(second.details, ['spec/kits/sample-kit/files/data/notes.txt'])
  await untouched(root, initial)
})

test('the license-check hook runs in the package with the install named in its environment, and a non-zero exit refuses', async (t) => {
  const { root, temporary, initial } = await fixture(t, 1)
  const seen = path.join(temporary, 'hook-seen.txt')
  const hook = (code) => `node -e "const fs=require('node:fs');fs.writeFileSync(process.env.HOOK_SEEN,[process.env.GUSTA_TOOLKIT_NAME,process.env.GUSTA_TOOLKIT_VERSION,process.env.GUSTA_TOOLKIT_TARGET,fs.existsSync('toolkit.json')].join('|'));console.log('license line 1');console.error('license: not activated');process.exit(${code})"`
  const env = { ...injected(temporary).env, HOOK_SEEN: seen }
  const refusing = await kitCopy(temporary, 'refusing', (m) => { m.hooks = { 'license-check': hook(3) } })
  const refused = await add(root, temporary, { path: refusing }, { env }).catch((error) => error)
  assert.match(refused.message, /license-check가 설치를 거절했습니다 \(종료 코드 3\)/)
  assert.deepEqual(refused.details, ['license line 1', 'license: not activated'])
  assert.equal(await readFile(seen, 'utf8'), `sample-kit|1.0.0|${root}|true`)
  await untouched(root, initial)
  // Refused before anything was reserved: the next install starts at the next free number.
  const passing = await kitCopy(temporary, 'passing', (m) => { m.hooks = { 'license-check': hook(0) } })
  const result = await add(root, temporary, { path: passing }, { env })
  assert.equal(result.licenseCheck.result, 'passed'); assert.equal(result.licenseCheck.command, hook(0)); assert.deepEqual(result.tasks.map((task) => task.id), ['T002', 'T003', 'T004'])
})

test('requires.gusta, an installed kit, a dirty tree and a project without spec are refused before anything changes', async (t) => {
  const { root, temporary, initial } = await fixture(t, 1)
  await assert.rejects(add(root, temporary, {}, { packageVersion: async () => '0.17.9' }), /gusta >=0\.18\.0가 필요합니다 \(실행 중 0\.17\.9\)/)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), `${await read(root, 'spec/ssot/ARCH.md')}\n`)
  await assert.rejects(add(root, temporary), /커밋하지 않은 변경이 있습니다/)
  await git(root, 'checkout', '-q', '--', 'spec/ssot/ARCH.md')
  await untouched(root, initial)
  const broken = await kitCopy(temporary, 'broken', (m) => { m.tasks[1].dep = ['nope'] })
  await assert.rejects(add(root, temporary, { path: broken }), (error) => /gusta toolkit lint/.test(error.message) && /알 수 없는 key nope/.test(error.details.join('\n')))
  await untouched(root, initial)
  await add(root, temporary)
  const head = await git(root, 'rev-parse', 'HEAD')
  await assert.rejects(add(root, temporary), /sample-kit은 이미 설치돼 있습니다\(1\.0\.0\) — 새 버전은 gusta toolkit update <path>/)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  await assert.rejects(toolkitAdd({ path: KIT, targetRoot: temporary }, injected(temporary)), /Git checkout이 필요합니다|Git 저장소/)
})

test('--dry-run shows the plan and changes nothing: no file, no commit, no reserved number, no hook', async (t) => {
  const { root, temporary, initial } = await fixture(t, 1)
  const kit = await kitCopy(temporary, 'hooked', (m) => { m.hooks = { 'license-check': 'exit 9' } })
  const plan = await add(root, temporary, { path: kit, dryRun: true }, { reserve: () => assert.fail('dry-run reserves nothing'), planSync: () => assert.fail('dry-run merges nothing') })
  assert.equal(plan.dryRun, true); assert.deepEqual(plan.licenseCheck, { command: 'exit 9', result: 'skipped (dry-run)' })
  assert.deepEqual(plan.tasks.map(({ key, action, id, dep }) => ({ key, action, id, dep })), [{ key: 'prepare', action: 'new', id: null, dep: [] }, { key: 'build', action: 'new', id: null, dep: ['prepare'] }, { key: 'tune', action: 'new', id: null, dep: ['build'] }])
  assert.deepEqual(plan.secrets, [{ id: 'api', env: 'SAMPLE_KIT_API_KEY', state: 'provided', required: true }])
  await untouched(root, initial)
  assert.deepEqual(await storedSecrets(root, 'sample-kit', { env: injected(temporary).env }), {})
  assert.equal(await git(root, 'for-each-ref', 'refs/gusta/task-ids'), '')
})

test('CLI: add prints what is ready and never the secret; a missing answer exits 1 naming it', async (t) => {
  const { root, temporary, initial } = await fixture(t, 1)
  const env = { ...process.env, GUSTA_SECRETS_HOME: path.join(temporary, 'config-home'), SAMPLE_KIT_API_KEY: '' }
  const answers = path.join(temporary, 'answers.json')
  await writeFile(answers, JSON.stringify(ANSWERS))

  const refused = await cli(['add', KIT, '--target', root], { env })
  assert.equal(refused.code, 1); assert.equal(refused.stdout, '')
  assert.match(refused.stderr, /오류: 필수 intake 답이나 secret이 없습니다[\s\S]*  - intake label\n  - secret api \(env SAMPLE_KIT_API_KEY\)\n$/)
  const refusedJson = JSON.parse((await cli(['add', KIT, '--target', root, '--json', '--secret', `SAMPLE_KIT_API_KEY=${SECRET}`], { env })).stdout)
  assert.deepEqual([refusedJson.ok, refusedJson.details], [false, ['intake label']])
  const typo = await cli(['add', KIT, '--target', root, `--secrets=SAMPLE_KIT_API_KEY=${SECRET}`], { env })
  assert.equal(typo.code, 1); assert.match(typo.stderr, /지원하지 않는 옵션: --secrets\n/); assert.ok(!typo.stderr.includes(SECRET))
  await untouched(root, initial)

  const dry = await cli(['add', KIT, '--target', root, '--answers', answers, '--secret', `SAMPLE_KIT_API_KEY=${SECRET}`, '--dry-run'], { env })
  assert.equal(dry.code, 0, dry.stderr); assert.match(dry.stdout, /^계획: sample-kit@1\.0\.0 — Sample kit\n/)
  await untouched(root, initial)

  const done = await cli(['add', KIT, '--target', root, '--answers', answers, '--secret', `SAMPLE_KIT_API_KEY=${SECRET}`], { env })
  assert.equal(done.code, 0, done.stderr)
  assert.match(done.stdout, /^설치: sample-kit@1\.0\.0 — Sample kit\n라이선스: MIT · TERMS\.md\ncommerce vendor: alpha-vendor\n/)
  assert.match(done.stdout, /  T002 prepare \[new\][^\n]*\n  T003 build \[new\] dep:T002[^\n]*\n  T004 tune \[new\] dep:T003\n/)
  assert.match(done.stdout, /  SAMPLE_KIT_API_KEY: provided \(필수\)\n/)
  assert.match(done.stdout, /기록: spec\/kits\/sample-kit\/KIT\.md · 답: spec\/kits\/sample-kit\/INTAKE\.md · 파일 2개: spec\/kits\/sample-kit\/files\n/)
  assert.match(done.stdout, /다음: \/gusta start\n$/)
  for (const output of [done, dry]) assert.ok(!`${output.stdout}${output.stderr}`.includes(SECRET))
  assert.deepEqual(await grepRepo(root, SECRET), [])

  const status = await cli(['status', '--target', root], { env })
  assert.match(status.stdout, /^sample-kit@1\.0\.0 \(installed@\d{6}\) ssot:- vendor:alpha-vendor\n  T002 prepare st:todo\n/)
  assert.match(status.stdout, /  output report: out\/report\.txt — 없음\n  SAMPLE_KIT_API_KEY: provided · 0\/5 USD\n$/)
  const statusJson = await cli(['status', '--target', root, '--json'], { env })
  assert.equal(JSON.parse(statusJson.stdout).kits[0].tasks.length, 3)
  for (const output of [status, statusJson]) assert.ok(!`${output.stdout}${output.stderr}`.includes(SECRET))

  const again = await cli(['add', KIT, '--target', root, '--answers', answers, '--json'], { env })
  assert.equal(again.code, 1); assert.match(JSON.parse(again.stdout).error, /이미 설치돼 있습니다/)
})

test('CLI: lint reports every violation and exits 1; unknown commands and options are refused', async (t) => {
  const { temporary } = await fixture(t, 0)
  const bad = await kitCopy(temporary, 'bad', (m) => { m.price = 5; m.tasks[0].judgment = 'medium' })
  const failed = await cli(['lint', bad])
  assert.equal(failed.code, 1); assert.match(failed.stderr, /오류: 툴킷 패키지가 규칙을 위반합니다\.\n  - toolkit\.json: 알 수 없는 키 price\n  - tasks\[0\]\.judgment: high\|low\n/)
  const json = await cli(['lint', bad, '--json'])
  assert.equal(json.code, 1); assert.equal(JSON.parse(json.stdout).errors.length, 2)
  assert.match((await cli(['lint', KIT])).stdout, /^통과: sample-kit@1\.0\.0 — 태스크 3개\n다음: [^\n]*gusta toolkit verify [^\n]*\n$/)
  assert.match((await cli(['install', KIT])).stderr, /알 수 없는 toolkit 명령: install/)
  assert.match((await cli(['lint'])).stderr, /toolkit lint <path>이 필요합니다/)
  assert.match((await cli(['lint', KIT, '--bind', 'ARCH-1'])).stderr, /지원하지 않는 옵션: --bind/)
  assert.match((await cli(['--help'])).stdout, /toolkit add <path>/)
})
