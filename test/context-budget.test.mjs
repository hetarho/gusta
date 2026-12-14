import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { agentPrompt } from '../src/agent-adapter.mjs'

// Skill text is paid every time it is loaded (CLAUDE.md principle 14). These ceilings sit just above
// today's sizes: raising one needs the same change to cut as much somewhere else.
const BUDGET = {
  description: 340, // each frontmatter description: rides in every target session
  descriptions: 4200, // all of them together
  router: 2800, // the single entry point
  line: 300, // characters per instruction line
  commonRules: 1600, // the five common rules, repeated in every spec skill
  skill: 11200, // one SKILL.md
  skills: 122000, // every SKILL.md together
  unitContract: 3800, // gusta-start/references/unit.md
  taskUnitPrompt: 12800, // the prompt of one loop unit with a task (contract + gusta-implement-task)
  unitPrompt: 6000, // the prompt of one loop unit without a task
  claudeMd: 11000, // this repository's CLAUDE.md, loaded in every development session
  references: 131400, // every skills/*/references/*.md together: each is read on demand, then paid in full
  verificationRef: 6800, // gusta-start/references/verification.md: linked from gusta-start's close and the implementation skills
  loopControlRef: 4900, // gusta-start/references/loop-control.md
  sessionRef: 5300, // gusta-start/references/session.md
  coordinatorRef: 6700, // gusta-start/references/coordinator.md
  runnerRef: 8100, // gusta-manage-work/references/runner.md
  workflowRef: 9100, // gusta-manage-work/references/workflow.md
  projectRulesRef: 8500, // gusta-update/references/project-rules.md
}
// The references each ceiling above names.
const REFERENCES = {
  verificationRef: 'gusta-start/references/verification.md', loopControlRef: 'gusta-start/references/loop-control.md',
  sessionRef: 'gusta-start/references/session.md', coordinatorRef: 'gusta-start/references/coordinator.md',
  runnerRef: 'gusta-manage-work/references/runner.md', workflowRef: 'gusta-manage-work/references/workflow.md',
  projectRulesRef: 'gusta-update/references/project-rules.md',
}

const root = new URL('../', import.meta.url)
const bytes = (text) => Buffer.byteLength(text, 'utf8')
const over = (what, size, limit) => `${what}: ${size}B > ${limit}B — 상한을 올리기 전에 같은 변경에서 줄일 곳을 찾는다 (CLAUDE.md 원칙 14)`

async function skills() {
  const result = []
  for (const entry of await readdir(new URL('skills/', root), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const text = await readFile(new URL(`skills/${entry.name}/SKILL.md`, root), 'utf8')
    const description = text.match(/^---\n[\s\S]*?\ndescription: >-\n((?: {2}[^\n]*\n)+)/)?.[1] ?? ''
    result.push({ name: entry.name, text, description: description.replace(/^ {2}/gm, '').trim() })
  }
  return result
}

test('스킬 설명은 언제 부를지만 말한다: 하나와 전체의 상한', async () => {
  const all = await skills()
  for (const { name, description } of all) {
    assert.ok(description, `${name}: description 없음`)
    assert.ok(bytes(description) <= BUDGET.description, over(`${name} description`, bytes(description), BUDGET.description))
  }
  const total = all.reduce((sum, { description }) => sum + bytes(description), 0)
  assert.ok(total <= BUDGET.descriptions, over('descriptions', total, BUDGET.descriptions))
})

test('SKILL.md 본문과 공통 규칙의 상한', async () => {
  const all = await skills()
  for (const { name, text } of all) {
    const limit = name === 'gusta' ? BUDGET.router : BUDGET.skill
    assert.ok(bytes(text) <= limit, over(`${name}/SKILL.md`, bytes(text), limit))
    // Both bootstrap exceptions have their own first line. Measure every actual block.
    const lines = text.split('\n')
    const start = lines.indexOf('## 공통 규칙 (모든 spec 스킬)')
    if (start < 0) continue
    const size = bytes(lines.slice(start, start + 6).join('\n'))
    assert.ok(size <= BUDGET.commonRules, over(`${name} common rules`, size, BUDGET.commonRules))
  }
  const total = all.reduce((sum, { text }) => sum + bytes(text), 0)
  assert.ok(total <= BUDGET.skills, over('SKILL.md total', total, BUDGET.skills))
})

test('SKILL.md와 단위 계약의 지침을 긴 한 줄로 합치지 않는다', async () => {
  const files = await skills()
  files.push({ name: 'gusta-start/references/unit.md', text: await readFile(new URL('skills/gusta-start/references/unit.md', root), 'utf8') })
  for (const { name, text } of files) {
    for (const [i, line] of text.split('\n').entries()) {
      const length = [...line].length
      assert.ok(length <= BUDGET.line, `${name}:${i + 1} — ${length}자 > ${BUDGET.line}자`)
    }
  }
})

test('loop 단위 프롬프트는 단위 계약만 싣는다: 계약·태스크 단위·태스크 없는 단위의 상한', async () => {
  const contract = await readFile(new URL('skills/gusta-start/references/unit.md', root), 'utf8')
  assert.ok(bytes(contract) <= BUDGET.unitContract, over('unit.md', bytes(contract), BUDGET.unitContract))
  const task = await agentPrompt({ role: 'unit', workspace: '/tmp/w', tag: 't1', brief: { taskId: 'T001' } })
  assert.ok(bytes(task) <= BUDGET.taskUnitPrompt, over('task unit prompt', bytes(task), BUDGET.taskUnitPrompt))
  const planning = await agentPrompt({ role: 'unit', workspace: '/tmp/w', tag: 't1' })
  assert.ok(bytes(planning) <= BUDGET.unitPrompt, over('unit prompt', bytes(planning), BUDGET.unitPrompt))
})

test('이 저장소 CLAUDE.md의 상한', async () => {
  const text = await readFile(new URL('CLAUDE.md', root), 'utf8')
  assert.ok(bytes(text) <= BUDGET.claudeMd, over('CLAUDE.md', bytes(text), BUDGET.claudeMd))
})

test('references의 상한: 이름 붙인 파일 하나씩과 skills/*/references/*.md 전체', async () => {
  for (const [key, file] of Object.entries(REFERENCES)) {
    const text = await readFile(new URL(`skills/${file}`, root), 'utf8')
    assert.ok(bytes(text) <= BUDGET[key], over(file, bytes(text), BUDGET[key]))
  }
  let total = 0
  for (const entry of await readdir(new URL('skills/', root), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const directory = new URL(`skills/${entry.name}/references/`, root)
    for (const name of await readdir(directory).catch(() => [])) if (name.endsWith('.md')) total += bytes(await readFile(new URL(name, directory), 'utf8'))
  }
  assert.ok(total <= BUDGET.references, over('references total', total, BUDGET.references))
})
