// The words that name the failures of task checks (ARCH-41), for the loop and for the host of a work group,
// and how the files of a repair task that the loop makes are written.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { git } from './workspace.mjs'
import { closeTasks, updateTaskNext } from './state-doc.mjs'
import { sections, tableRows } from './spec-format.mjs'

export const oneSpaced = (text) => text.trim().replace(/\s+/g, ' ')

// The failures of a comparison in one line, by command: `npm test` (first test; second test). Pure.
export function failureText(failures, limit = 10, lang = 'en') {
  const [more, unnamed] = lang === 'ko' ? [(n) => `외 ${n}개`, '출력에 실패한 테스트 이름이 없다'] : [(n) => `and ${n} more`, 'its output names no test']
  const by = new Map()
  for (const { command, test } of failures) by.set(command, [...(by.get(command) ?? []), ...(test ? [test] : [])])
  return [...by].map(([command, tests]) => `\`${command}\` (${tests.length ? `${tests.slice(0, limit).join('; ')}${tests.length > limit ? `; ${more(tests.length - limit)}` : ''}` : unnamed})`).join(', ').replace(/\s+/g, ' ')
}

// Writes task `id`, the next one to run, and its STATE row in the checkout `root` and commits those two files.
// run, kind: the planned `run:` and the `kind:` it carries (those of the task it fixes), null for none.
export async function writeRepairTask(root, id, { slug, title, goal, notes, acceptance, run = null, kind = null }) {
  const file = path.join(root, 'spec/STATE.md')
  let text = await readFile(file, 'utf8')
  const rev = tableRows(sections(text).get('ssot')).find(([domain]) => domain === 'ARCH')?.[1] ?? '1'
  const taskPath = `spec/tasks/${id}.${slug}.md`
  await writeFile(path.join(root, taskPath), `---\ngusta-kind: task\n---\n# ${id} ${title}\n> st:todo | ssot:- | base:ARCH@${rev} | dep:- | run:${run ?? '-'}${kind ? ` | kind:${kind}` : ''}\n\n## goal\n${goal}\n\n## acceptance\n- [ ] ${acceptance}\n\n## impl notes\n${notes.map((note) => `- ${note}`).join('\n')}\n\n## result\n`)
  text = text.replace(/(## tasks\n[\s\S]*?)(?=\n## |$)/, (section) => `${section.trimEnd()}\n| ${id} | ${title} | ARCH | - | todo |\n`)
  text = closeTasks(text, [], { next: (lines) => updateTaskNext(lines, [], [`- gusta-implement-task ${id}`]) }).text
  await writeFile(file, text)
  await git(root, ['add', '--', file, taskPath])
  await git(root, ['commit', '--quiet', '--only', '-m', `gusta-create-task ${id}: ${title}`, '--', file, taskPath])
}
