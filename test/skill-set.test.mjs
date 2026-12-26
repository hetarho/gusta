import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { discoverSkills, SkillPackageError } from '../src/index.mjs'

// The folder goes with the test that made it, also when that test fails (ARCH-34).
async function temporarySkillsRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-skill-set-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function addSkill(root, folderName, frontmatterName = folderName) {
  const skillRoot = path.join(root, folderName)
  await mkdir(skillRoot, { recursive: true })
  await writeFile(
    path.join(skillRoot, 'SKILL.md'),
    `---\nname: ${frontmatterName}\ndescription: Test skill\n---\n\n# Test\n`,
  )
}

test('유효한 스킬 폴더를 발견하고 정렬한다', async t => {
  const root = await temporarySkillsRoot(t)
  await addSkill(root, 'second-skill')
  await addSkill(root, 'first-skill')

  const skills = await discoverSkills({ skillsRoot: root })

  assert.deepEqual(
    skills.map((skill) => skill.name),
    ['first-skill', 'second-skill'],
  )
})

test('폴더명과 frontmatter name이 다르면 거부한다', async t => {
  const root = await temporarySkillsRoot(t)
  await addSkill(root, 'folder-name', 'different-name')

  await assert.rejects(
    discoverSkills({ skillsRoot: root }),
    (error) => error instanceof SkillPackageError && /일치하지 않습니다/.test(error.message),
  )
})

test('여러 스킬에 오류가 있으면 이름순으로 첫 오류를 돌려준다', async t => {
  const root = await temporarySkillsRoot(t)
  await addSkill(root, 'alpha', 'mismatch')
  await mkdir(path.join(root, 'zulu'))
  await assert.rejects(discoverSkills({ skillsRoot: root }), /alpha\/SKILL.md/)
})

test('allowEmpty가 없으면 빈 배포를 거부한다', async t => {
  const root = await temporarySkillsRoot(t)

  await assert.rejects(discoverSkills({ skillsRoot: root }), SkillPackageError)
  assert.deepEqual(await discoverSkills({ skillsRoot: root, allowEmpty: true }), [])
})

