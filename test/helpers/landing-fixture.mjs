import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { claimReview, finishReview } from '../../src/work-review.mjs'

export const execute = promisify(execFile)
export const git = (cwd, ...args) => execute('git', ['-C', cwd, ...args], { encoding: 'utf8' })
export const commit = async (cwd, message = 'change') => {
  await git(cwd, 'add', '-A')
  await git(cwd, 'commit', '-q', '-m', message)
  return (await git(cwd, 'rev-parse', 'HEAD')).stdout.trim()
}
export const always = 'node -e "0"'

const taskFile = (id, { dep = '-', touches = '-', explore = '', acceptance = '- [ ] result exists' } = {}) =>
  `# ${id} example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:${dep} | touches:${touches}${explore ? ` | explore:${explore}` : ''}\n\n## goal\nimplement ${id}\n\n## acceptance\n${acceptance}\n\n## impl notes\n- keep contracts\n\n## result\n`

// tasks: [{ id, title, ...taskFile options }]
export async function fixture(t, tasks) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-landing-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'repo')
  await mkdir(path.join(root, 'spec/tasks'), { recursive: true })
  await mkdir(path.join(root, 'spec/ssot'), { recursive: true })
  await git(temporary, 'init', '-q', '-b', 'trunk', root)
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', path.join(temporary, 'no-hooks')]]) await git(root, 'config', key, value)
  const rows = tasks.map((task) => `| ${task.id} | ${task.title} | ARCH | ${task.dep ?? '-'} | todo |`).join('\n')
  await writeFile(path.join(root, 'spec/FORMAT.md'), '# FORMAT\n')
  await writeFile(path.join(root, 'spec/STATE.md'), `# STATE\n\n## cfg\n- level: expert\n- lang: ko\n- docs: en\n- push: trunk\n\n## ssot\n| id | rev | tasked | pending | [?] |\n|---|---|---|---|---|\n| ARCH | 1 | 1 | - | 0 |\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n${rows}\n\n## next\n- gusta-implement-task\n\n## log\n- 261012 gusta-create-task ARCH\n`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH architecture\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] runtime: node\n  - only LTS releases\n- ARCH-2 [o] tests: node --test\n\n## chg\n- r1 260924 initial\n')
  for (const task of tasks) await writeFile(path.join(root, `spec/tasks/${task.id}.${task.title}.md`), taskFile(task.id, task))
  await commit(root, 'spec')
  return { temporary, root, targetRoot: root }
}

export async function implement(attempt, files = { 'one.txt': 'result\n' }) {
  const name = (await execute('ls', [path.join(attempt.workspace, 'spec/tasks')], { encoding: 'utf8' })).stdout.split('\n').find((entry) => entry.startsWith(`${attempt.taskId}.`))
  const file = path.join(attempt.workspace, 'spec/tasks', name)
  const content = await readFile(file, 'utf8')
  if (!content.includes('- outcome:')) await writeFile(file, content.replaceAll('- [ ]', '- [v]') + '- outcome: implemented\n- at: -\n- verified: pending submit\n- limits: -\n')
  for (const [relative, value] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(attempt.workspace, relative)), { recursive: true })
    await writeFile(path.join(attempt.workspace, relative), value)
  }
  return commit(attempt.workspace, `implement ${attempt.taskId}`)
}

export async function approve(setup, attempt) {
  const review = await claimReview({ ...setup, work: attempt.group, attempt: attempt.id, owner: 'reviewer' })
  assert.ok(review.id, JSON.stringify(review))
  return finishReview({ ...setup, review: review.id, result: { verdict: 'approved', summary: 'reviewed', findings: [] } })
}
