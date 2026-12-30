// The owner's answer to inbox entries (ARCH-49): approve or reject, what each does to a line, the text of the request it
// can leave, and the record of an answer in the message of its commit, which is all that taking it back needs.
// Text in, text out: no file, no process, no session and no model.
import { UNTIL_CLAUSE, inLang } from './inbox-level.mjs'

export const ANSWERS = ['approve', 'reject']
// Whether the task a rejected decision names is done and landed.
export const BUILT = ['built', 'not-built', 'unknown']
// The levels one answer can cover: never level 1, never a line without a level.
export const ANSWER_LEVELS = [2, 3, 4]
export const TAKEN_BY_COMMAND = 'until-command'
const LOG_CHARS = 200

const LEAVES = { decided: 'approve', suggest: 'reject' }
// What a request asks for, as [English, Korean].
const ASKS = {
  'reject decided': ['The owner rejects this decision. Change it to another option.', '소유자가 이 결정을 거절했다. 다른 안으로 바꾼다.'],
  'approve suggest': ['The owner approves this suggestion. Make a task of it.', '소유자가 이 제안을 승인했다. 태스크로 만든다.'],
  approve: ['The owner approves. Go on with the recommended option of this entry.', '소유자가 승인했다. 이 줄이 추천한 안으로 이어 간다.'],
  reject: ['The owner rejects the recommended option. Settle this entry another way.', '소유자가 추천한 안을 거절했다. 다른 방법으로 정한다.'],
}
const BUILT_SAYS = {
  built: ['It is built and landed already: the change replaces working code.', '이미 구현되어 반영됐다. 동작하는 코드를 바꾸는 일이다.'],
  'not-built': ['It is not built and landed yet.', '아직 구현되어 반영되지 않았다.'],
  unknown: ['Whether it is built is not known: the entry does not name exactly one task.', '구현 여부는 알 수 없다. 이 줄이 태스크 하나를 가리키지 않는다.'],
}
const ALONE = ['This approval covers this entry alone: no other entry and no later case.', '이 승인은 이 줄에만 해당한다. 다른 줄이나 나중의 다른 경우를 승인한 것이 아니다.']

// What one answer asks of planning: the sentences, then the entry exactly as it was saved.
export function requestText({ answer, entry, built = null }, lang) {
  const says = [ASKS[`${answer} ${entry.kind}`] ?? ASKS[answer], ...(built ? [BUILT_SAYS[built]] : []), ...(answer === 'approve' && entry.level === 1 ? [ALONE] : [])]
  return `${says.map((text) => inLang(text, lang)).join(' ')}\n${entry.line}`
}
// Several requests as the one request text that planning starts from, oldest first.
export const takenText = (requests, lang) => requests.map((request, index) => `${index + 1}. ${requestText(request, lang).replace('\n', '\n   ')}`).join('\n')

// Pure: what `answer` does to each entry. `leave` carries the text of its log line, `request` its text and, for a rejected
// decision, its built mark (built(entry) → one of BUILT), `refused` the reason.
export function answerPlan(entries, answer, { lang, built = () => 'unknown' } = {}) {
  return entries.map((entry) => {
    if (entry.kind === 'waiting' && UNTIL_CLAUSE.test(entry.text)) return { entry, outcome: 'refused', reason: TAKEN_BY_COMMAND }
    if (LEAVES[entry.kind] === answer) return { entry, outcome: 'leave', log: `inbox ${answer}: ${entry.kind} ${entry.refs.join(' ')} ${entry.detail ?? entry.text}`.slice(0, LOG_CHARS).trim() }
    const mark = entry.kind === 'decided' ? { built: built(entry) } : {}
    return { entry, outcome: 'request', ...mark, text: requestText({ answer, entry, ...mark }, lang) }
  })
}

// The commit messages of the three events, one paragraph for each fact. before: the lines that left the inbox, each with
// its place there. log: the log lines the answer wrote.
export const answerMessage = ({ id, answer, before, log }) => [`gusta: inbox ${answer}`, `answer ${id}`, ...before.map(({ index, line }) => `before ${index} ${line}`), ...log.map((line) => `log ${line}`)]
export const undoMessage = (id) => ['gusta: inbox undo', `undo ${id}`]
// title: the first line. settled: requests ({ answerId, entry }) that ended without a planning, each named with its answer.
export const settleMessage = (title, settled) => [title, ...settled.map(({ answerId, entry }) => `settled ${answerId} ${entry.line}`)]
export const takeMessage = (ids) => ['gusta: inbox requests taken', `taken ${ids.join(' ')}`]

// What became of answer `id`, from the messages of the branch, newest first: { state: 'taken' | 'undone' }, or
// { state: 'open', before, log, settled }. before: without the lines settled since, and with the places the others have
// without them. settled: how many those are. null: no such answer.
export function answerRecord(messages, id) {
  const settled = new Set()
  for (const message of messages) {
    const lines = message.split('\n')
    if (lines.some((line) => line.startsWith('taken ') && line.split(' ').includes(id))) return { state: 'taken' }
    if (lines.includes(`undo ${id}`)) return { state: 'undone' }
    for (const line of lines) if (line.startsWith(`settled ${id} `)) settled.add(line.slice(`settled ${id} `.length))
    if (!lines.includes(`answer ${id}`)) continue
    const all = lines.map((line) => line.match(/^before (\d+) (- .+)$/)).filter(Boolean).map(([, index, line]) => ({ index: Number(index), line })), gone = all.filter(({ line }) => settled.has(line))
    return { state: 'open', before: all.filter((entry) => !gone.includes(entry)).map(({ index, line }) => ({ index: index - gone.filter((entry) => entry.index < index).length, line })), settled: gone.length,
      log: lines.filter((line) => line.startsWith('log - ')).map((line) => line.slice(4)) }
  }
  return null
}
