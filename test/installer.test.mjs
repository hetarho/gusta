import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { checkSkills, installedAgents, installSkills, LOCK_FILE, packageVersions, SkillPackageError } from '../src/index.mjs'

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-installer-'))
  const skillsRoot = path.join(root, 'source')
  const targetRoot = path.join(root, 'target')
  const skillRoot = path.join(skillsRoot, 'create-plan')

  await mkdir(path.join(skillRoot, 'agents'), { recursive: true })
  await mkdir(path.join(skillRoot, 'scripts'), { recursive: true })
  await mkdir(targetRoot, { recursive: true })
  await writeFile(
    path.join(skillRoot, 'SKILL.md'),
    '---\nname: create-plan\ndescription: Create a plan\n---\n\n# Create plan\n',
  )
  await writeFile(path.join(skillRoot, 'agents', 'openai.yaml'), 'interface:\n  display_name: Plan\n')
  await writeFile(path.join(skillRoot, 'scripts', 'run.sh'), '#!/bin/sh\necho plan\n')
  await chmod(path.join(skillRoot, 'scripts', 'run.sh'), 0o755)

  return { root, skillsRoot, targetRoot, skillRoot }
}

test('새 프로젝트에 Claude, Codex와 공용 스킬을 설치한다', async () => {
  const fixture = await createFixture()
  const result = await installSkills({
    skillsRoot: fixture.skillsRoot,
    targetRoot: fixture.targetRoot,
    packageVersion: '1.0.0',
  })

  assert.equal(result.counts.create, 5)
  assert.match(
    await readFile(path.join(fixture.targetRoot, '.claude/skills/create-plan/SKILL.md'), 'utf8'),
    /Create plan/,
  )
  await assert.rejects(
    readFile(path.join(fixture.targetRoot, '.claude/skills/create-plan/agents/openai.yaml')),
    { code: 'ENOENT' },
  )
  assert.match(
    await readFile(
      path.join(fixture.targetRoot, '.agents/skills/create-plan/agents/openai.yaml'),
      'utf8',
    ),
    /display_name/,
  )
  const lock = JSON.parse(await readFile(path.join(fixture.targetRoot, LOCK_FILE), 'utf8'))
  assert.equal(lock.packageVersion, '1.0.0')
  assert.deepEqual(lock.agents, ['claude', 'shared'])
  await assert.rejects(readdir(path.join(fixture.targetRoot, '.codex/skills')), { code: 'ENOENT' })
})

test('Codex에는 두 진입점만 보이고 두 진입점에서 내부 스킬과 자료를 읽을 수 있다', async (t) => {
  const targetRoot = await mkdtemp(path.join(os.tmpdir(), 'gusta-layout-'))
  t.after(() => rm(targetRoot, { recursive: true, force: true }))
  const { skillNames } = await installSkills({ targetRoot, agents: ['claude', 'codex'] })
  const entries = ['gusta', 'gusta-yammy']
  const internal = skillNames.filter((name) => !entries.includes(name))
  const list = async (root) => (await readdir(path.join(targetRoot, root))).sort()
  const read = (file) => readFile(path.join(targetRoot, file), 'utf8')
  assert.deepEqual(await list('.claude/skills'), [...skillNames].sort())
  assert.deepEqual(await list('.codex/skills'), entries)
  assert.deepEqual(await list('.codex/gusta'), internal.sort())
  assert.equal(internal.length, 22)
  const router = await read('.codex/skills/gusta/SKILL.md')
  const yammy = await read('.codex/skills/gusta-yammy/SKILL.md')
  assert.ok(router.includes('../gusta-yammy/SKILL.md'))
  assert.ok(router.includes('.codex/gusta/gusta-<name>/SKILL.md'))
  assert.ok(yammy.includes('.codex/gusta/gusta-self-improve/SKILL.md'))
  for (const name of internal) {
    assert.equal(await read(`.codex/gusta/${name}/SKILL.md`), await read(`.claude/skills/${name}/SKILL.md`))
  }
  for (const file of ['gusta-start/references/request.md', 'gusta-create-architecture/assets/FORMAT.md', 'gusta-self-improve-remote/scripts/experiment.mjs']) {
    assert.equal(await read(`.codex/gusta/${file}`), await read(`.claude/skills/${file}`))
  }
  assert.equal((await checkSkills({ targetRoot })).ok, true)
  assert.deepEqual(await installedAgents(targetRoot), ['claude', 'codex'])
})

test('Codex 갱신은 잠금 파일에 기록된 내부 스킬만 옮기며 로컬 수정과 다른 도구를 보존한다', async (t) => {
  const fixture = await createFixture()
  t.after(() => rm(fixture.root, { recursive: true, force: true }))
  const { targetRoot, skillRoot } = fixture
  const codex = { ...fixture, agents: ['codex'] }
  const old = path.join(targetRoot, '.codex/skills/create-plan')
  const moved = path.join(targetRoot, '.codex/gusta/create-plan')
  const lock = () => readFile(path.join(targetRoot, LOCK_FILE), 'utf8')
  await installSkills({ ...fixture, agents: ['claude', 'codex'] })
  const before = await lock()
  const original = await readFile(path.join(skillRoot, 'SKILL.md'), 'utf8')
  await writeFile(path.join(skillRoot, 'SKILL.md'), original.replace('description:', 'user-invocable: false\ndescription:'))
  await writeFile(path.join(old, 'notes.md'), 'local notes')
  const plan = await installSkills({ ...codex, dryRun: true })
  assert.deepEqual(plan.counts, { create: 3, remove: 3, update: 0, unchanged: 0 })
  assert.equal(await lock(), before)
  assert.deepEqual(new Set((await checkSkills(codex)).mismatches.map(({ type }) => type)), new Set(['missing', 'stale']))
  await writeFile(path.join(old, 'SKILL.md'), 'local edit')
  await assert.rejects(installSkills(codex), /충돌/)
  assert.equal(await readFile(path.join(old, 'SKILL.md'), 'utf8'), 'local edit')
  assert.equal(await lock(), before)
  await assert.rejects(readdir(moved), { code: 'ENOENT' })
  await writeFile(path.join(old, 'SKILL.md'), original)
  assert.deepEqual((await installSkills(codex)).counts, plan.counts)
  assert.deepEqual(await readdir(old), ['notes.md'])
  assert.deepEqual((await readdir(moved)).sort(), ['SKILL.md', 'agents', 'scripts'])
  assert.equal(await readFile(path.join(targetRoot, '.claude/skills/create-plan/SKILL.md'), 'utf8'), original)
  assert.equal((await checkSkills(codex)).ok, true)
  assert.deepEqual((await installSkills(codex)).counts, { create: 0, remove: 0, update: 0, unchanged: 3 })
  await installSkills({ ...fixture, agents: ['claude'] })
  assert.deepEqual(await installedAgents(targetRoot), ['claude', 'codex'])
  assert.equal((await checkSkills(fixture)).ok, true)
  // Publishing the skill again must also retire its internal copy.
  await writeFile(path.join(skillRoot, 'SKILL.md'), original)
  assert.equal((await installSkills(codex)).counts.remove, 3)
  await assert.rejects(readdir(moved), { code: 'ENOENT' })
  assert.equal((await checkSkills(codex)).ok, true)
})

test('Codex 내부 경로의 심볼릭 링크는 --force로도 따라가지 않는다', async (t) => {
  const { targetRoot, root } = await createFixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(targetRoot, '.codex'))
  await symlink(root, path.join(targetRoot, '.codex/gusta'), 'junction')
  const options = { targetRoot, agents: ['codex'], force: true }
  await assert.rejects(installSkills(options), /심볼릭 링크/)
  await assert.rejects(checkSkills(options), /심볼릭 링크/)
})

test('패키지가 설치한 변경 전 파일은 다음 버전으로 자동 갱신한다', async () => {
  const fixture = await createFixture()
  await installSkills({
    skillsRoot: fixture.skillsRoot,
    targetRoot: fixture.targetRoot,
    packageVersion: '1.0.0',
  })
  await writeFile(
    path.join(fixture.skillRoot, 'SKILL.md'),
    '---\nname: create-plan\ndescription: Create a plan\n---\n\n# Updated plan\n',
  )

  const result = await installSkills({
    skillsRoot: fixture.skillsRoot,
    targetRoot: fixture.targetRoot,
    packageVersion: '1.1.0',
  })

  assert.equal(result.counts.update, 2)
  assert.equal((await checkSkills(fixture)).ok, true)
})

test('소비자 프로젝트의 로컬 수정은 --force 없이는 덮어쓰지 않는다', async () => {
  const fixture = await createFixture()
  await installSkills({
    skillsRoot: fixture.skillsRoot,
    targetRoot: fixture.targetRoot,
    packageVersion: '1.0.0',
  })
  const installedSkill = path.join(fixture.targetRoot, '.agents/skills/create-plan/SKILL.md')
  await writeFile(installedSkill, 'local edit\n')

  await assert.rejects(
    installSkills({
      skillsRoot: fixture.skillsRoot,
      targetRoot: fixture.targetRoot,
      agents: ['codex'],
      packageVersion: '1.0.0',
    }),
    (error) => error instanceof SkillPackageError && /충돌/.test(error.message),
  )

  await installSkills({
    skillsRoot: fixture.skillsRoot,
    targetRoot: fixture.targetRoot,
    agents: ['codex'],
    force: true,
    packageVersion: '1.0.0',
  })
  assert.match(await readFile(installedSkill, 'utf8'), /Create plan/)
})

test('잠금 파일의 대상 밖 경로를 거부한다', async () => {
  const fixture = await createFixture()
  await writeFile(
    path.join(fixture.targetRoot, LOCK_FILE),
    `${JSON.stringify({
      schemaVersion: 1,
      packageName: '@haeram/gusta',
      files: {
        '.codex/skills/../../../outside.txt': { sha256: 'a'.repeat(64) },
      },
    })}\n`,
  )

  await assert.rejects(
    installSkills({
      skillsRoot: fixture.skillsRoot,
      targetRoot: fixture.targetRoot,
      packageVersion: '1.0.0',
    }),
    (error) => error instanceof SkillPackageError && /안전하지 않거나/.test(error.message),
  )
})

test('0.5 → 0.6 lock upgrades both agents and new references without overwriting project FORMAT', async () => {
  const fixture = await createFixture()
  await mkdir(path.join(fixture.targetRoot, 'spec'), { recursive: true })
  const format = path.join(fixture.targetRoot, 'spec/FORMAT.md')
  await writeFile(format, '# Project notation\ncustom contracts\n')
  await installSkills({ ...fixture, agents: ['claude', 'codex'], packageVersion: '0.5.0' })
  await mkdir(path.join(fixture.skillRoot, 'references'))
  await writeFile(path.join(fixture.skillRoot, 'references/tiers.md'), '# Conditional verification\n')
  await installSkills({ ...fixture, packageVersion: '0.6.0' })
  const lock = JSON.parse(await readFile(path.join(fixture.targetRoot, LOCK_FILE), 'utf8'))
  assert.equal(lock.packageVersion, '0.6.0')
  for (const agent of ['claude', 'codex']) assert.ok(lock.files[`.${agent}/skills/create-plan/references/tiers.md`])
  assert.equal(await readFile(format, 'utf8'), '# Project notation\ncustom contracts\n')
  assert.equal((await checkSkills(fixture)).ok, true)
})

test('CRLF checkouts match LF skills while real edits still block automatic updates', async () => {
  const fixture = await createFixture()
  await installSkills(fixture)
  const local = path.join(fixture.targetRoot, '.claude/skills/create-plan/SKILL.md')
  const crlf = (await readFile(local, 'utf8')).replaceAll('\n', '\r\n')
  await writeFile(local, crlf)
  assert.ok((await checkSkills(fixture)).ok)
  assert.equal((await installSkills(fixture)).counts.update, 0)
  assert.equal(await readFile(local, 'utf8'), crlf)
  await writeFile(path.join(fixture.skillRoot, 'SKILL.md'), crlf.replaceAll('\r\n', '\n') + '\n## Notes\n')
  assert.equal((await installSkills({ ...fixture, dryRun: true })).counts.update, 2)
  await writeFile(local, crlf + 'my change\r\n')
  assert.equal((await checkSkills(fixture)).ok, false)
  await assert.rejects(installSkills(fixture), /충돌/)
})

test('partial upgrades keep the version of an unselected agent even on legacy locks', async () => {
  const fixture = await createFixture()
  const file = path.join(fixture.targetRoot, LOCK_FILE)
  const check = () => packageVersions({ targetRoot: fixture.targetRoot }, { view: async () => '1.1.0' })
  await installSkills({ ...fixture, agents: ['claude', 'codex'], packageVersion: '1.0.0' })
  const lock = JSON.parse(await readFile(file, 'utf8'))
  delete lock.agentVersions
  await writeFile(file, JSON.stringify(lock))
  await installSkills({ ...fixture, agents: ['codex'], packageVersion: '1.1.0' })
  const partial = await check()
  assert.deepEqual(partial.agentVersions, { claude: '1.0.0', codex: '1.1.0' })
  assert.deepEqual([partial.installed, partial.mixed, partial.outdated], ['1.0.0', true, true])
  await installSkills({ ...fixture, agents: ['claude'], packageVersion: '1.1.0' })
  const both = await check()
  assert.deepEqual([both.installed, both.mixed, both.outdated], ['1.1.0', false, false])
})

test('공용 설치로 전환하면 Codex의 중복 진입점만 정리하고 수정본과 관리 밖 파일을 보존한다', async t => {
  const fixture = await createFixture()
  t.after(() => rm(fixture.root, { recursive: true, force: true }))
  const file = path.join(fixture.targetRoot, '.codex/skills/create-plan/SKILL.md')
  const note = path.join(path.dirname(file), 'notes.md')
  await installSkills({ ...fixture, agents: ['codex'] })
  const original = await readFile(file)
  await writeFile(note, 'owner notes')
  await writeFile(file, 'custom')
  const shared = { ...fixture, agents: ['shared'] }
  await assert.rejects(installSkills(shared), /충돌/)
  assert.equal(await readFile(file, 'utf8'), 'custom')
  await writeFile(file, original)
  assert.equal((await installSkills({ ...shared, dryRun: true })).counts.remove, 3)
  assert.deepEqual(await installedAgents(fixture.targetRoot), ['codex'])
  await installSkills(shared)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal(await readFile(note, 'utf8'), 'owner notes')
  assert.deepEqual(await installedAgents(fixture.targetRoot), ['shared'])
  assert.ok((await checkSkills({ ...fixture, agents: ['codex'] })).ok)
  assert.equal((await installSkills({ ...fixture, agents: ['codex'] })).counts.create, 0)
})

const installFixture = (fixture, packageVersion = '1.0.0') =>
  installSkills({ skillsRoot: fixture.skillsRoot, targetRoot: fixture.targetRoot, packageVersion })

test('two installs of one version at different times write byte-identical locks without a clock value', async (t) => {
  const locks = []
  for (const now of ['2026-01-01T00:00:00.000Z', '2027-06-15T12:34:56.789Z']) {
    const fixture = await createFixture()
    t.after(() => rm(fixture.root, { recursive: true, force: true }))
    t.mock.timers.enable({ apis: ['Date'], now: new Date(now) })
    await installFixture(fixture)
    t.mock.timers.reset()
    locks.push(await readFile(path.join(fixture.targetRoot, LOCK_FILE), 'utf8'))
  }

  assert.equal(locks[0], locks[1])
  assert.deepEqual(Object.keys(JSON.parse(locks[0])), [
    'schemaVersion', 'packageName', 'packageVersion', 'agents', 'agentVersions', 'files',
  ])
  assert.doesNotMatch(locks[0], /installedAt|20\d\d-\d\d-\d\dT/)
  assert.ok(!locks[0].includes(os.tmpdir()) && !locks[0].includes(os.hostname()))
})

test('the next install drops installedAt from an older lock and leaves an up-to-date lock unwritten', async (t) => {
  const fixture = await createFixture()
  t.after(() => rm(fixture.root, { recursive: true, force: true }))
  const lockPath = path.join(fixture.targetRoot, LOCK_FILE)
  await installFixture(fixture)
  const written = await readFile(lockPath, 'utf8')
  const { schemaVersion, packageName, packageVersion, ...rest } = JSON.parse(written)
  const legacy = { schemaVersion, packageName, packageVersion, installedAt: '2026-01-01T00:00:00.000Z', ...rest }
  await writeFile(lockPath, `${JSON.stringify(legacy, null, 2)}\n`)

  const result = await installFixture(fixture)
  assert.equal(result.counts.unchanged, 5)
  assert.equal(await readFile(lockPath, 'utf8'), written)

  // A read-only lock makes any write fail, so a passing install proves the file was left alone.
  await chmod(lockPath, 0o444)
  const { mtimeMs } = await stat(lockPath)
  await installFixture(fixture)
  assert.equal((await stat(lockPath)).mtimeMs, mtimeMs)
  assert.equal(await readFile(lockPath, 'utf8'), written)
})

test('two branches that install the same version over an older lock merge without a lock conflict', async (t) => {
  const fixture = await createFixture()
  t.after(() => rm(fixture.root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: fixture.targetRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const commitAll = (message) => { git('add', '-A'); git('commit', '-q', '-m', message) }

  git('init', '-q', '-b', 'base')
  await installFixture(fixture, '1.0.0')
  const lockPath = path.join(fixture.targetRoot, LOCK_FILE)
  const old = JSON.parse(await readFile(lockPath, 'utf8'))
  await writeFile(lockPath, `${JSON.stringify({ ...old, installedAt: '2026-01-01T00:00:00.000Z' }, null, 2)}\n`)
  commitAll('base')

  for (const [branch, now] of [['one', '2026-02-01T00:00:00.000Z'], ['two', '2026-03-01T00:00:00.000Z']]) {
    git('checkout', '-q', '-b', branch, 'base')
    t.mock.timers.enable({ apis: ['Date'], now: new Date(now) })
    await installFixture(fixture, '1.1.0')
    t.mock.timers.reset()
    await writeFile(path.join(fixture.targetRoot, `${branch}.txt`), branch)
    commitAll(branch)
  }

  git('merge', '-q', '--no-edit', 'one')
  assert.equal(git('status', '--porcelain'), '')
  const merged = JSON.parse(await readFile(lockPath, 'utf8'))
  assert.equal(merged.packageVersion, '1.1.0')
  assert.equal('installedAt' in merged, false)
})
