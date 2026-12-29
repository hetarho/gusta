import { YAMMY_LEVELS } from './providers.mjs'
import { acceptsPolicy, agentList } from './agent-policy.mjs'
import { TASK_ID } from './spec-format.mjs'
export { validChatModel } from './providers.mjs'
export { MAX_POLICY_LENGTH } from './agent-policy.mjs'

// A remote VS Code terminal carries terminal escapes, partial lines and CRs.
// Each complete line contains one data frame. The alphabet excludes shell
// syntax, raw control characters, terminal directives and prompt newlines.
const prefix = 'GUSTA1_'
const limit = 1024 * 1024

export function chatFrame(message) {
  const body = Buffer.from(JSON.stringify(message)).toString('base64url')
  if (body.length > limit) throw new Error('한 번에 보낼 내용이 너무 큽니다. 범위를 줄이세요.')
  return prefix + body
}

export function chatDecoder(receive) {
  let tail = ''
  return chunk => {
    const lines = (tail + chunk).split(/[\r\n]/)
    tail = lines.pop()
    if (tail.length > limit + 256) throw new Error('GUSTA 대화 메시지의 크기 제한을 넘었습니다.')
    for (const line of lines) {
      const index = line.indexOf(prefix)
      if (index < 0) continue
      const body = line.slice(index + prefix.length)
      if (body.length > limit || !/^[a-zA-Z0-9_-]+$/.test(body)) throw new Error('GUSTA 대화 프레임을 읽을 수 없습니다.')
      let value
      try { value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) }
      catch { throw new Error('GUSTA 대화 데이터가 손상되었습니다.') }
      if (!value || typeof value.type !== 'string') throw new Error('GUSTA 대화 메시지 종류가 없습니다.')
      receive(value)
    }
  }
}

const unprintable = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u

// ARCH-23: a coordinator marks the options of a question as a fenced `choices` block at the very end of its answer.
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/
// A question that takes several options is marked by the word `several` after the language.
const kinds = new Map([['choices', { several: false }], ['choices several', { several: true }]])
const kind = language => kinds.get(language.trim().split(/ +/).join(' ')) ?? null
// An opening line of that block that is still being written.
const halfFence = /^ {0,3}(?:`{1,2}|~{1,2})$/, written = /^ {0,3}(?:`{3,}|~{3,}) *(.*)$/
const halfOpening = { test: line => halfFence.test(line) || 'choices several'.startsWith(written.exec(line)?.[1].replace(/ +/g, ' ') ?? '\n') }
const closes = (line, opening) => {
  const [, marks, rest] = fence.exec(line) ?? []
  return Boolean(marks) && marks[0] === opening[0] && marks.length >= opening.length && !rest.trim()
}

function choiceBlock(text) {
  const lines = text.trimEnd().split(/\r?\n/)
  const last = fence.exec(lines.at(-1))
  if (!last || last[2].trim()) return null
  for (let index = lines.length - 2; index >= 0; index--) {
    const [, marks, language] = fence.exec(lines[index]) ?? []
    if (!marks || marks[0] !== last[1][0]) continue
    const found = kind(language)
    if (!found || !closes(lines.at(-1), marks)) return null
    return { ...found, head: lines.slice(0, index).join('\n').trimEnd(), block: lines.slice(index).join('\n'),
      options: lines.slice(index + 1, -1).map(line => line.trim()).filter(Boolean) }
  }
  return null
}

const after = (text, list) => [text, list.join('\n')].filter(Boolean).join('\n\n')

// The answer without its block, and the options that may become buttons. Options outside the limits,
// or one that reads as a command, stay in the text as a plain list.
export function splitChoices(text) {
  const found = choiceBlock(text)
  if (!found) return { text }
  const { head, options, several } = found
  const usable = options.length >= 2 && options.length <= 6 &&
    options.every(option => option.length <= 80 && !option.startsWith('/') && !unprintable.test(option))
  return usable ? { text: head, choices: options, ...(several ? { several } : {}) } : { text: after(head, options.map(option => '- ' + option)) }
}

// What a client is given: the options as data when it shows buttons, else as a numbered list.
// A question that takes several is data only for a client that also shows ticking (`several`).
export function showChoices(text, buttons = false, several = false) {
  const split = splitChoices(text)
  if (!split.choices || (buttons && (several || !split.several))) return split
  return { text: after(split.text, split.choices.map((option, index) => `${index + 1}. ${option}`)) }
}

// An answer that is still being written, without the block or its half-written start.
export function hideChoices(text) {
  const lines = text.split('\n')
  const half = halfOpening.test(lines.at(-1))
  if (half) lines.pop()
  for (let index = lines.length - 1; index >= 0; index--) {
    const [, marks, language] = fence.exec(lines[index]) ?? []
    if (!marks || !kind(language)) continue
    const end = lines.findIndex((line, at) => at > index && closes(line, marks))
    // A block with text after it does not end the answer: it is ordinary text.
    if (end >= 0 && lines.slice(end + 1).join('').trim()) break
    return lines.slice(0, index).join('\n').trimEnd()
  }
  return half ? lines.join('\n').trimEnd() : text
}

// Adds a note to an answer without moving its block away from the end.
export function withNote(answer, note) {
  const found = choiceBlock(answer)
  return found ? [found.head, note, found.block].filter(Boolean).join('\n\n') : answer + '\n\n' + note
}

// A suggestion only fills a card. Nothing changes until the owner saves it.
export function settingSuggestion(value) {
  const { key, value: suggested, why } = value ?? {}
  if (typeof suggested !== 'string' || typeof why !== 'string' || unprintable.test(why)) return null
  const reason = why.trim()
  if (!reason || reason.length > 160) return null
  if (key === 'yammy-level') return YAMMY_LEVELS.includes(suggested) ? { key, value: suggested, why: reason } : null
  if (key !== 'agents') return null
  // Policy text under the settings registry's rule, printable. A tool list is written one way.
  if (suggested === '?' || unprintable.test(suggested) || !acceptsPolicy(suggested)) return null
  return { key, value: agentList(suggested)?.join(',') ?? suggested, why: reason }
}

// Re-project at both boundaries. The plan is display-only text. Commands, logs,
// private paths and unrelated fields from a producer never enter the view.
const DELEGATED_PHASES = ['implementation', 'review', 'integration', 'verification']
const DELEGATED_LIMIT = 32
export const PLAN_STEPS = 12, STEP_TASKS = 32, STEP_TITLE = 100
export const validTask = id => typeof id === 'string' && id.length <= 12 && TASK_ID.test(id)
export const validStepTitle = title => typeof title === 'string' && Boolean(title.trim()) && title.length <= STEP_TITLE && !unprintable.test(title)
export function turnProgress(value) {
  const { plan, work, check, setting, delegated } = value ?? {}
  const result = { plan: null, work: null, check: null, setting: settingSuggestion(setting), delegated: [] }
  const count = n => Number.isSafeInteger(n) && n >= 0
  // Delegated work a turn waits for: one entry per running task, each task once.
  for (const entry of Array.isArray(delegated) ? delegated.slice(0, DELEGATED_LIMIT) : []) {
    if (!validTask(entry?.task) || !DELEGATED_PHASES.includes(entry.phase) || !count(entry.completed) || !count(entry.total) ||
        entry.total < 1 || entry.completed > entry.total || result.delegated.some(kept => kept.task === entry.task)) continue
    result.delegated.push({ task: entry.task, phase: entry.phase, completed: entry.completed, total: entry.total })
  }
  if (Array.isArray(plan?.steps) && plan.steps.length > 0 && plan.steps.length <= PLAN_STEPS &&
      plan.steps.every(validStepTitle) && count(plan.completed) && plan.completed <= plan.steps.length) {
    const { completed, tasks, done } = plan
    result.plan = { steps: plan.steps.map(s => s.trim()), completed }
    // The tasks of each step and the integrated ones of the current step. Invalid, the steps stand without them.
    if (Array.isArray(tasks) && tasks.length === plan.steps.length && tasks.every(n => count(n) && n <= STEP_TASKS) &&
        count(done) && done <= (tasks[completed] ?? 0)) Object.assign(result.plan, { tasks: [...tasks], done })
  }
  if (work && [work.completed, work.total, work.running, work.review, work.blocked].every(count) &&
      work.total > 0 && work.completed + work.running + work.review + work.blocked <= work.total) {
    const { completed, total, running, review, blocked } = work
    result.work = { completed, total, running, review, blocked }
  }
  if (check && ['prepare', 'task', 'unit', 'group', 'batch', 'ci'].includes(check.tier) &&
      [check.index, check.total, check.bytes, check.elapsed, check.quiet].every(count) &&
      check.index > 0 && check.index <= check.total && check.quiet <= check.elapsed) {
    const { tier, index, total, bytes, elapsed, quiet } = check
    result.check = { tier, index, total, bytes, elapsed, quiet, ...(validTask(check.task) ? { task: check.task } : {}) }
  }
  return result
}
