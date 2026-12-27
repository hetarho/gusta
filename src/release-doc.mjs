import { SkillPackageError } from './errors.mjs'
import { TASK_ID } from './spec-format.mjs'

// The release record, spec/RELEASES.md (ARCH-37): what waits for the next release and what each
// release held, newest first. Pure text in and text out; callers inject the file and Git. The
// notation gives a branch or a commit no place.
//
// doc = { waiting: [entry], releases: [{ name, date, entries: [entry] }], errors: [string] }
// entry = { task: 'T###' or null (code that landed without a task), text }
const HEADER = '---\ngusta-kind: releases\n---\n# RELEASES\n'
const WAITING = 'waiting'
const EMPTY = '- -'
const ENTRY = /^- (\S+) (\S.*)$/
const DATE = /^\d{6}$/

const nameProblem = (name) => typeof name !== 'string' || !name || name !== name.trim() || /[|\r\n]/.test(name) || name === WAITING
  ? 'a release name is one line without `|` and is not `waiting`' : null
const dateProblem = (date) => DATE.test(date ?? '') ? null : 'a release date is YYMMDD'

// A missing record (null) is an empty one: the first landing or release creates the file.
// Blank lines are free; everything else that is not the skeleton is listed in errors.
export function parseReleases(text) {
  const doc = { waiting: [], releases: [], errors: [] }
  if (text === null || text === undefined) return doc
  const lines = text.split(/\r?\n/)
  const head = HEADER.trimEnd().split('\n')
  if (head.some((line, index) => lines[index] !== line)) doc.errors.push('starts with frontmatter `gusta-kind: releases` and `# RELEASES`')
  let part = null // { title, entries, empty }
  const parts = []
  for (const line of lines.slice(doc.errors.length ? 0 : head.length)) {
    if (!line.trim()) continue
    if (line.startsWith('## ')) {
      parts.push(part = { title: line.slice(3), entries: [], empty: false })
      continue
    }
    if (line.startsWith('# ') || line === '---' || line.startsWith('gusta-')) {
      if (!doc.errors.length) doc.errors.push(`unexpected line: ${line}`)
      continue
    }
    if (!part) { doc.errors.push(`a line before ## ${WAITING}: ${line}`); continue }
    if (line === EMPTY) { part.empty = true; continue }
    const [, ref, entryText] = line.match(ENTRY) ?? []
    if (!entryText || (ref !== '-' && !TASK_ID.test(ref))) { doc.errors.push(`## ${part.title}: not an entry line \`- <T### or -> <text>\`: ${line}`); continue }
    part.entries.push({ task: ref === '-' ? null : ref, text: entryText.trimEnd() })
  }
  if (parts[0]?.title !== WAITING) doc.errors.push(`the first part is ## ${WAITING}`)
  for (const [index, { title, entries, empty }] of parts.entries()) {
    if (empty === entries.length > 0) doc.errors.push(`## ${title}: holds entries, or \`${EMPTY}\` alone`)
    if (title === WAITING) {
      if (index > 0) doc.errors.push(`## ${WAITING} appears once, first`)
      else doc.waiting = entries
      continue
    }
    const at = title.lastIndexOf(' | ')
    const name = at < 0 ? title : title.slice(0, at), date = at < 0 ? '' : title.slice(at + 3)
    const problem = at < 0 ? 'a release heading is `## <name> | <YYMMDD>`' : nameProblem(name) ?? dateProblem(date)
    if (problem) { doc.errors.push(`## ${title}: ${problem}`); continue }
    const newer = doc.releases.at(-1)
    if (newer && newer.date < date) doc.errors.push(`## ${title}: releases stand newest first`)
    doc.releases.push({ name, date, entries })
  }
  return doc
}

const partText = (title, entries) => `\n## ${title}\n` + (entries.length ? entries.map(({ task, text }) => `- ${task ?? '-'} ${text}`).join('\n') : EMPTY) + '\n'

export function formatReleases(doc) {
  return HEADER + partText(WAITING, doc.waiting) + doc.releases.map(({ name, date, entries }) => partText(`${name} | ${date}`, entries)).join('')
}

function entry({ task = null, text } = {}) {
  const ref = task === '-' ? null : task
  if (ref !== null && !TASK_ID.test(ref)) throw new SkillPackageError(`A release entry names a task (T###) or none: ${task}`)
  const line = String(text ?? '').split(/\s+/).filter(Boolean).join(' ')
  if (!line) throw new SkillPackageError(`A release entry needs a text${ref ? ': ' + ref : ''}`)
  return { task: ref, text: line }
}

// Entries join the waiting part in the order given. A task has one waiting entry: a second text
// for the same task replaces the first in its place.
export function addWaiting(doc, entries) {
  const waiting = [...doc.waiting]
  for (const added of entries.map(entry)) {
    const at = added.task ? waiting.findIndex(({ task }) => task === added.task) : -1
    if (at < 0) waiting.push(added)
    else waiting[at] = added
  }
  return { ...doc, waiting }
}

// Everything waiting moves under a new release, the newest; with nothing waiting the release
// stands without entries.
export function release(doc, { name, date } = {}) {
  const problem = nameProblem(name) ?? dateProblem(date)
  if (problem) throw new SkillPackageError(`Invalid release: ${problem}`)
  return { ...doc, waiting: [], releases: [{ name, date, entries: doc.waiting }, ...doc.releases] }
}

// A release name the record does not hold yet: `wanted`, or `wanted.2`, `wanted.3`… for a later
// release that would repeat it (a second move on one day where the CLI sets no version).
export function freeName(doc, wanted) {
  const taken = new Set(doc.releases.map(({ name }) => name))
  for (let count = 1; ; count += 1) {
    const name = count === 1 ? wanted : `${wanted}.${count}`
    if (!taken.has(name)) return name
  }
}
