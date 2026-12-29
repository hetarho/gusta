// The repair task of a failure older than the task that met it (ARCH-41), for the loop and for the host of a
// work group: how it names the failures, how an open one is found again, and how its files are written.
import { readdir, readFile, writeFile } from 'node:fs/promises'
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

// One line for each failure. A host keeps nothing in memory over a restart, so it and another session find
// the task again by these lines.
const failingLine = ({ command, test }) => `failing: ${oneSpaced(command)} :: ${test ? oneSpaced(test) : '-'}`
// Whether a task's text names the failure: by its test, whatever command ran it, since each task chooses
// its own test files. Where the output named no test, by the command. Pure.
const namesFailure = (text, { command, test }) => [...text.matchAll(/^- failing: (.*?) :: (.*)$/gm)]
  .some(([, named, failed]) => test ? failed.trim() === oneSpaced(test) : failed.trim() === '-' && named === oneSpaced(command))

// Writes task `id` and its STATE row in the checkout `root` and commits those two files.
// first: it is the next task to run, else an open task behind the ones that wait.
// run, kind: the planned `run:` and the `kind:` it carries (those of the task it fixes), null for none.
export async function writeRepairTask(root, id, { slug, title, goal, notes, acceptance, first = false, run = null, kind = null }) {
  const file = path.join(root, 'spec/STATE.md')
  let text = await readFile(file, 'utf8')
  const rev = tableRows(sections(text).get('ssot')).find(([domain]) => domain === 'ARCH')?.[1] ?? '1'
  const taskPath = `spec/tasks/${id}.${slug}.md`
  await writeFile(path.join(root, taskPath), `---\ngusta-kind: task\n---\n# ${id} ${title}\n> st:todo | ssot:- | base:ARCH@${rev} | dep:- | run:${run ?? '-'}${kind ? ` | kind:${kind}` : ''}\n\n## goal\n${goal}\n\n## acceptance\n- [ ] ${acceptance}\n\n## impl notes\n${notes.map((note) => `- ${note}`).join('\n')}\n\n## result\n`)
  // The first line of next runs first, so there it would pass the tasks already waiting.
  const listed = first || !tableRows(sections(text).get('tasks') ?? []).some((row) => row.at(-1) === 'todo')
  text = text.replace(/(## tasks\n[\s\S]*?)(?=\n## |$)/, (section) => `${section.trimEnd()}\n| ${id} | ${title} | ARCH | - | todo |\n`)
  if (listed) text = closeTasks(text, [], { next: (lines) => updateTaskNext(lines, [], [`- gusta-implement-task ${id}`]) }).text
  await writeFile(file, text)
  await git(root, ['add', '--', file, taskPath])
  await git(root, ['commit', '--quiet', '--only', '-m', `gusta-create-task ${id}: ${title}`, '--', file, taskPath])
}

// The repair tasks of failures older than task `id`, in words for its report. An open task that names a
// failed test keeps it; what no open task names goes into one new task, made by create({ slug, title, goal,
// notes, acceptance }), which answers with its own words. A repair task that ends with its own failure left
// gets no successor here: a run over all the remaining work would never end.
export async function repairOlder({ root, id, older, commit, create }) {
  const read = async (folder) => Promise.all((await readdir(path.join(root, folder)).catch(() => [])).filter((name) => /^T\d+\..*\.md$/.test(name))
    .map(async (name) => ({ id: name.split('.')[0], text: await readFile(path.join(root, folder, name), 'utf8') })))
  // The loop has archived the task by now. A work group archives it when it integrates the work.
  const tasks = await read('spec/tasks'), open = tasks.filter((task) => task.id !== id)
  const own = tasks.find((task) => task.id === id) ?? (await read('spec/tasks/done')).find((task) => task.id === id)
  const named = new Set(), fresh = []
  let remains = false
  for (const failure of older) {
    const holder = open.find((task) => namesFailure(task.text, failure))
    if (holder) named.add(holder.id)
    else if (own && namesFailure(own.text, failure)) remains = true
    else fresh.push(failure)
  }
  const created = fresh.length ? await create({ slug: 'older-failure', title: `Repair a check that failed before ${id}`, goal: `Repair the failure that ${id} met and did not cause: ${failureText(fresh)}.`,
    notes: [`The failure was seen on ${commit}, the commit before ${id}.`, ...new Set(fresh.map(failingLine))],
    acceptance: 'Each failure named in impl notes is gone: its test (or its command, where `-` stands for the test) passes, or a test that cannot pass where the sessions run is changed so that it does, with the reason in result.' }) : null
  return [...(created ? [created] : []), ...(named.size ? [`already in open repair task ${[...named].join(', ')}`] : []), ...(remains ? [`${id} was to repair it and closed with it left`] : [])].join('; ')
}
