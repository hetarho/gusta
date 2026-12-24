// Which task a session takes first when others are at work: one whose declared files none of the
// live sessions' tasks declare (ARCH-27). Only the order changes; nothing waits and nothing is held
// back. Ordering and overlap are pure; declaredTouches and liveFiles read the task files.
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { git } from './workspace.mjs'
import { quoteLine, quoteFields, TASK_ID } from './spec-format.mjs'
import { overlaps } from './work-policy.mjs'
import { readInOrder } from './read-in-order.mjs'

// Records every task session edits: they merge by section (STATE) or are one file per run
// (reports), so two sessions changing them do not make their work overlap.
const SHARED_RECORDS = ['spec/STATE.md', 'spec/reports/']
const sharedRecord = (file) => SHARED_RECORDS.some((entry) => entry.endsWith('/') ? `${file}/`.startsWith(entry) : file === entry)
const ownWork = (files) => files.filter((file) => !sharedRecord(file))

// A touches field as declared files; null when it declares none (unknown).
export function declaredFiles(touches) {
  const files = String(touches ?? '').split(/\s+/).filter((file) => file && file !== '-')
  return files.length ? files : null
}

// What a task declares it touches: its file in this checkout, else on the plan branch.
export async function declaredTouches(context, taskId) {
  if (!TASK_ID.test(taskId ?? '')) return null
  const read = (text) => declaredFiles(quoteFields(quoteLine(text) ?? '').get('touches'))
  const mine = (name) => path.basename(name).startsWith(`${taskId}.`) && name.endsWith('.md')
  for (const directory of ['spec/tasks', 'spec/tasks/done']) {
    const name = (await readdir(path.join(context.root, directory)).catch(() => [])).find(mine)
    if (name) return read(await readFile(path.join(context.root, directory, name), 'utf8'))
  }
  const plan = context.branches.plan
  for (const ref of plan ? [...(context.remote ? [`refs/remotes/${context.remote}/${plan}`] : []), `refs/heads/${plan}`] : []) {
    const listed = await git(context.root, ['ls-tree', '--name-only', ref, 'spec/tasks/', 'spec/tasks/done/'], [128]).catch(() => null)
    const name = listed?.split('\n').find(mine)
    if (name) return read(await git(context.root, ['show', `${ref}:${name}`]))
  }
  return null
}

// Each live session's row with the files its task declares ([] without a task, null when the task
// declares none or cannot be read). A quiet (stale) session's row stays as it is.
export const liveFiles = (context, rows) => readInOrder(rows, async (row) =>
  row.stale ? row : { ...row, files: TASK_ID.test(row.doing ?? '') ? await declaredTouches(context, row.doing).catch(() => null) : [] }, 4)

// The files two declarations share: of a directory and a file inside it, the file.
export function sharedFiles(left, right) {
  const other = ownWork(right ?? [])
  return [...new Set(ownWork(left ?? []).flatMap((file) =>
    other.filter((entry) => overlaps([file], [entry])).map((entry) => entry.length > file.length ? entry : file)))]
}

// The live sessions a task with these files shares work with: rows as liveFiles returns them.
export const overlapping = (files, rows) => rows.flatMap((row) => {
  const shared = row.stale ? [] : sharedFiles(files, row.files)
  return shared.length ? [{ task: row.doing, tag: row.tag, host: row.host, files: shared }] : []
})

// The usual order: the task STATE's next names first, then the rest as they stand. Closing a task
// writes that line from the table, so the name ranks a task but does not outrank the overlap.
export function usualOrder(runnable, next = []) {
  const named = next[0]?.match(/^- gusta-implement-task (T\d+)\b/)?.[1]
  return runnable.includes(named) ? [named, ...runnable.filter((id) => id !== named)] : [...runnable]
}

// runnable: task IDs in the usual order; files: ID → declared files or null. Tasks known to share
// nothing with a live session go first. A task that declares nothing is never known to be free, so
// with none known free the usual order stands.
export function orderTasks(runnable, { live = [], files = new Map() } = {}) {
  const busy = live.filter((row) => !row.stale).flatMap((row) => ownWork(row.files ?? []))
  if (!busy.length) return [...runnable]
  const free = new Set(runnable.filter((id) => files.get(id) && !sharedFiles(files.get(id), busy).length))
  return [...free, ...runnable.filter((id) => !free.has(id))]
}
