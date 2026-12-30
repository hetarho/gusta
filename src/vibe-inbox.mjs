// vibe inbox · vibe log: the owner's inbox and the activity log, written to the coordination
// branch in one call each (no file to edit, nothing for the caller to commit). SESSIONS.md is not
// in the tree, so lint never sees these lines: format and references are checked here, when a
// line is written, against the checkout that writes it. Only a target without Git keeps both in
// STATE: a repository without a commit yet writes the branch too (an orphan needs no HEAD).
import { createHash } from 'node:crypto'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { inspectWorkspace } from './workspace.mjs'
import { sections, tableRows, parseSsot, yymmdd, INBOX_LINE, SESSION_TAG, TASK_ID } from './spec-format.mjs'
import { readSessions, applyEvent, inboxEntries, requestEntries, lineId, rewriteLine } from './coord-doc.mjs'
import { ANSWERS, ANSWER_LEVELS, answerMessage, answerPlan, answerRecord, requestText, settleMessage, takeMessage, takenText, undoMessage } from './inbox-answer.mjs'
import { cfgOf, vibeSession } from './vibe.mjs'
import { coordFor, coordWrite, coordView, assertCoordinator, assertSessionTag } from './vibe-coord.mjs'
import { SkillPackageError } from './errors.mjs'
import { waitText, waitOf } from './external-wait.mjs'
import { refuseSecrets } from './secret-guard.mjs'
import { INBOX_LEVELS, INBOX_PARTS, INBOX_SUBJECTS, PART_RULES, PART_SEPARATOR, UNTIL_CLAUSE, countByLevel, gradedText, levelName, levelOf, partProblems, readGraded } from './inbox-level.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
// A refusal a caller can tell apart by its `reason`.
const refuse = (reason, message, details = []) => { throw Object.assign(new SkillPackageError(message, details), { reason }) }
const KINDS = ['decided', 'parked', 'suggest', 'waiting']
const STATE = 'spec/STATE.md'
const USAGE = 'vibe inbox add --kind decided|parked|suggest|waiting [--ref <T###|ID-n|review/<slug>|ideation/<slug>> ...] --about <subject> (--why <text> --result <text> --detail <text> | --file <path>) [--until <command>] | vibe inbox resolve (--id <id> ... | --line <line> | --file <path>) [--log <text>] | vibe inbox rewrite --file <path> (한 줄에 `<id> <새 본문>`) | vibe inbox list [--kind <kind>] [--ref <ref>] [--level 1|2|3|4|none] [--answers] | vibe inbox approve (--id <id> ... | --level 2|3|4 (--dry-run | --yes | --ids <id,...>)) | vibe inbox reject --id <id> ... | vibe inbox undo --answer <answer-id> | vibe inbox requests [--take]'

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

// --text, or --file for a body that quotes, pipes or backticks would break on a command line.
async function body(options, name = 'text') {
  if (options[name] !== undefined && options.file !== undefined) fail(`--${name}와 --file은 함께 쓰지 않습니다.`)
  const raw = options.file === undefined ? options[name] : await readFile(path.resolve(options.file), 'utf8').catch((error) => fail('--file을 읽지 못했습니다.', [options.file, error.code ?? error.message]))
  return raw === undefined ? null : `${raw}`.replace(/\r\n/g, '\n').trim()
}
const oneLine = (text, what) => {
  if (!text) fail(`${what} 본문이 비어 있습니다.`)
  if (/\n/.test(text)) fail(`${what}는 한 줄입니다 — 줄바꿈 없이 쓰세요.`, [text.split('\n')[0]])
  return text
}

// The text of a new line from --about and its three parts (options, or the lines of --file). One refusal names
// everything that is missing or wrong, so a session needs one more call and not four.
function gradedBody(options, given) {
  const wrong = []
  let parts = Object.fromEntries(INBOX_PARTS.map((name) => [name, options[name] === undefined ? undefined : `${options[name]}`.trim()]))
  if (options.text !== undefined) wrong.push('--text는 받지 않습니다')
  if (options.file !== undefined) {
    if (INBOX_PARTS.some((name) => options[name] !== undefined)) wrong.push('--file은 --why·--result·--detail과 함께 쓰지 않습니다')
    parts = {}
    for (const line of given ? given.split('\n') : []) {
      const [, name, value] = line.match(/^([a-z]+):(.*)$/) ?? []
      if (!INBOX_PARTS.includes(name)) wrong.push(`--file에 why:·result:·detail:이 아닌 줄이 있습니다: "${line.slice(0, 60)}"`)
      else if (Object.hasOwn(parts, name)) wrong.push(`--file에 ${name}:이 두 번 있습니다`)
      else parts[name] = value.trim()
    }
  }
  const problems = partProblems(parts)
  const missing = [...(options.about ? [] : ['about']), ...problems.missing]
  if (options.about && levelOf(options.about) === null) wrong.unshift(`모르는 주제: ${options.about}`)
  wrong.push(...problems.wrong)
  if (missing.length || wrong.length) refuseParts([...(missing.length ? [`빠진 부분: ${missing.join('·')}`] : []), ...wrong])
  const text = gradedText(options.about, parts)
  return options.until === undefined ? text : waitText(text, `${options.until}`)
}
// The text of a whole line: only one a level can be read from, by the rules of the options.
function wholeBody(line) {
  const text = line.match(INBOX_LINE)?.[4]
  if (text === undefined || /[\r\n]/.test(line)) fail('inbox 줄 형식 오류 (- YYMMDD decided|parked|suggest|waiting <refs>: <text>)', [line])
  const graded = readGraded(text)
  if (!graded.level) refuseParts([`완성된 줄의 본문은 L<단계> <주제> ${INBOX_PARTS.map((name) => `${PART_SEPARATOR} <${name}>`).join(' ')}이고 단계는 주제의 단계입니다(${Object.entries(INBOX_SUBJECTS).map(([name, level]) => `${name} ${level}`).join('·')})`])
  const { wrong } = partProblems(graded)
  if (wrong.length) refuseParts(wrong)
  return text
}
const refuseParts = (problems) => fail(`inbox 줄에 주제와 세 부분이 필요합니다. 기록하지 않았습니다 — ${problems.join('; ')}.`, PART_RULES)

// A reference names something this checkout has: a decision, a task (open or archived) or a
// review/ideation document. The same rule lint applied to STATE's inbox.
async function missingRefs(root, refs) {
  const names = async (directory) => readdir(path.join(root, 'spec', directory)).catch(() => [])
  const rows = new Set(tableRows(sections((await readOptional(path.join(root, STATE))) ?? '').get('tasks')).map(([id]) => id))
  const problems = []
  for (const ref of refs) {
    const decision = ref.match(/^([A-Z]{2,6})-(\d+)$/)
    const doc = ref.match(/^(review|ideation)\/(.+)$/)
    if (decision) {
      const ssot = await readOptional(path.join(root, 'spec/ssot', `${decision[1]}.md`))
      if (!ssot || !parseSsot(ssot).decisions.has(ref)) problems.push(`${ref}: 이 checkout의 ssot에 없는 결정입니다.`)
    } else if (TASK_ID.test(ref)) {
      if (!rows.has(ref) && ![...await names('tasks'), ...await names('tasks/done')].some((name) => name.startsWith(`${ref}.`))) problems.push(`${ref}: 이 checkout의 tasks 표에도 tasks/·tasks/done/에도 없습니다.`)
    } else if (doc) {
      const files = doc[1] === 'review' ? await names('review') : [...await names('ideation'), ...await names('ideation/done')]
      if (!files.includes(`${doc[2].replace(/^done\//, '')}.md`)) problems.push(`${ref}: 문서가 없습니다.`)
    } else problems.push(`${ref}: 알 수 없는 참조입니다 (<ID>-n|T###|review/<slug>|ideation/<slug>).`)
  }
  return problems
}

// Where the lines go: the coordination branch of a Git repository, else this target's STATE.
async function backend(options, command, injected) {
  const workspace = await inspectWorkspace(options)
  const root = workspace.git?.root ?? workspace.targetRoot
  if (options.tag !== undefined && !SESSION_TAG.test(options.tag)) fail('--tag에는 영숫자 2-8자의 세션 tag가 필요합니다.')
  if (options.tag !== undefined) assertSessionTag(options.tag)
  if (!workspace.git) {
    const file = path.join(root, STATE)
    const text = await readOptional(file)
    if (text === null) fail('spec/STATE.md가 없습니다.')
    return { root, text,
      read: async () => ({ doc: readSessions(text), sessions: readSessions(text), coordination: { backend: 'state' } }),
      write: async (mutate) => {
        const value = mutate(text, { now: `${new Date().toISOString().slice(0, 16)}Z` })
        const changed = value.changed !== false && value.text !== text
        if (changed) await writeFile(file, value.text)
        return { value, changed, coordination: { backend: 'state', changed } }
      } }
  }
  const context = await vibeSession({ ...options, inspection: workspace }, { unborn: true })
  await assertCoordinator(context, command)
  return { root, text: context.state ?? '',
    // latest: for an answer and its undo (ARCH-49). They stand on what another clone settled or took, so the remote is asked
    // even while it backs off, and one that does not answer refuses them. Without a shared remote the record here is it.
    read: async ({ latest = false } = {}) => {
      const view = await coordView(context, { fetch: latest || options.fetch !== false, force: latest, tag: options.tag ?? null, injected })
      if (view.error) fail(view.error)
      if (latest && view.sync.error) refuse('remote', '원격의 최신 조정 기록을 확인하지 못해 기록하지 않았습니다. 원격에 연결된 뒤 다시 실행하세요.', [view.sync.reason, view.sync.error])
      return { doc: view.doc, sessions: view.sessions, coordination: { branch: view.branch, legacy: view.legacy, sync: view.sync, push: view.push } }
    },
    messages: async (word, commit) => commit ? (await coordFor(context, injected)).store.messages(word, commit) : [],
    history: async () => (await (await coordFor(context, injected)).store.history()).lines,
    write: (mutate, settings) => coordWrite(context, mutate, { tag: options.tag ?? null, injected, ...settings }) }
}

// rewrite: saved lines are replaced in one write, on the owner's request: a translation, or the grading of lines saved
// without a level (ARCH-48). The file holds one entry per line, in one of two forms. `<id> <new text>`, for a line without
// a level: the rest of the line is the text as it stands, so quotes and | need no escaping, and the line gets no level.
// Or one JSON object, `{"id","about","why","result","detail"}`: `about` grades a line without a level; without it, the
// three parts replace those of a graded line, whose level and subject stay. An until clause is the saved one whatever the
// new text holds, since the loop host runs it.
const REWRITE_FORM = `\`<id> <새 본문>\` 또는 {"id","about",${INBOX_PARTS.map((name) => `"${name}"`).join(',')}} JSON`
const ROW_KEYS = ['id', 'about', ...INBOX_PARTS]
const LINE_ID = /^[0-9a-f]{8}$/
// bad: why this line of the file is skipped before any saved line is looked at. row: its number, where it gives no id.
function rewriteRow(line, row) {
  if (!line.startsWith('{')) {
    const [, id, text = ''] = line.match(/^([0-9a-f]{8})(?:\s+(.*))?$/) ?? fail(`rewrite 항목은 한 줄에 ${REWRITE_FORM}입니다(id는 vibe inbox list의 8자).`, [line])
    return { id, text }
  }
  let fields
  try { fields = JSON.parse(line) } catch { return { id: null, bad: { reason: 'format', part: 'json', row } } }
  const id = LINE_ID.test(fields.id) ? fields.id : null
  if (!id) return { id, bad: { reason: 'format', part: 'id', row } }
  // Above all `level`: it follows from the subject.
  const unknown = Object.keys(fields).find((name) => !ROW_KEYS.includes(name))
  if (unknown !== undefined) return { id, bad: { reason: 'key', part: unknown } }
  const odd = ROW_KEYS.find((name) => fields[name] !== undefined && typeof fields[name] !== 'string')
  return odd ? { id, bad: { reason: 'format', part: odd } } : { id, fields }
}
// The new words of a saved line from the parts of a JSON entry: { words }, or why not.
function regraded(entry, { about, ...given }) {
  if (about !== undefined && entry.level) return { reason: 'graded' }
  const subject = entry.level ? entry.subject : about
  if (levelOf(subject) === null) return { reason: 'format', part: 'about' }
  const parts = Object.fromEntries(INBOX_PARTS.map((name) => [name, given[name]?.trim() ?? '']))
  const { missing, wrong } = partProblems(parts)
  // Each sentence of `wrong` starts with the name of its part.
  const part = missing[0] ?? wrong[0]?.match(/^[a-z]+/)[0]
  return part ? { reason: 'format', part } : { words: gradedText(subject, parts) }
}
// The same from free text, which gives no level and takes none away.
function retexted(entry, text) {
  const words = text.replace(UNTIL_CLAUSE, '').trim()
  // A clause the saved line never had would turn the line into a wait.
  if (entry.level || !words || text.includes(PART_SEPARATOR) || (!waitOf(entry) && waitOf({ text }))) return { reason: 'format' }
  return { words }
}
function rewritten(line, { text, fields }) {
  const [entry] = inboxEntries([line])
  const saved = waitOf(entry)
  const made = fields ? regraded(entry, fields) : retexted(entry, text)
  if (!made.words) return made
  const next = rewriteLine(line, `${made.words}${saved ? entry.text.slice(saved.what.length) : ''}`)
  if (!next) return { reason: 'format' }
  // The finished line is read the way the loop host reads it: text that holds a clause
  // before its end would run another command on another host.
  const wait = waitOf(inboxEntries([next])[0])
  if (wait?.host !== saved?.host || wait?.command !== saved?.command) return { reason: 'format' }
  return next === line.trim() ? { reason: 'unchanged' } : { next }
}
async function rewrite(options, target) {
  if (options.file === undefined) fail(`바꿀 줄을 --file <path>로 지정하세요: 한 줄에 ${REWRITE_FORM}.`, [USAGE])
  const entries = (await body({ file: options.file })).split('\n').map((line, index) => [line.trim(), index + 1]).filter(([line]) => line).map(([line, row]) => rewriteRow(line, row))
  if (!entries.length) fail(`--file에 항목이 없습니다: 한 줄에 ${REWRITE_FORM}.`)
  const twice = [...new Set(entries.map((entry) => entry.id).filter((id, index, ids) => id && ids.indexOf(id) !== index))]
  if (twice.length) fail('같은 id가 두 번 있습니다. 기록하지 않았습니다.', twice)
  for (const { text, fields } of entries) {
    for (const value of fields ? [fields.about, ...INBOX_PARTS.map((name) => fields[name])] : [text]) if (value) await refuseSecrets(target.root, value, 'inbox 줄')
  }
  let replaced = []
  let skipped = []
  const written = await target.write((current) => {
    const saved = readSessions(current).inbox
    const taken = new Set(saved.map((line) => line.trim()))
    replaced = []
    skipped = []
    for (const row of entries) {
      const { id, bad } = row
      if (bad) { skipped.push({ id, ...bad }); continue }
      const line = saved.find((entry) => lineId(entry) === id)
      const { next, reason, part } = line ? rewritten(line, row) : { reason: 'missing' }
      if (!next || taken.has(next)) { skipped.push({ id, reason: reason ?? 'duplicate', ...(part ? { part } : {}) }); continue }
      taken.add(next)
      replaced.push({ id, newId: lineId(next), line: next, from: line })
    }
    return replaced.length ? applyEvent(current, { type: 'inbox-rewrite', lines: replaced.map(({ from, line }) => ({ line: from, next: line })) }) : { text: current, changed: false }
  }, { message: `gusta${options.tag ? ` ${options.tag}` : ''}: inbox rewrite`, flush: 'unregistered' })
  // missing: settled or changed since it was read (or still only in STATE's old inbox). format: the new text makes no
  // line, and part names what is wrong. key: part is a key the CLI does not take. graded: `about` for a line that has a
  // level. unchanged: the same text. duplicate: another line already says it.
  return { schemaVersion: 1, ok: true, replaced: replaced.map(({ from, ...entry }) => entry), skipped, coordination: written.coordination }
}

// (sessions) => (entry) => whether the one task the entry names is built: done in this checkout, and not waiting to land.
async function builtReader(root) {
  const finished = new Set((await readdir(path.join(root, 'spec/tasks/done')).catch(() => [])).map((name) => name.split('.')[0]))
  return ({ unlanded }) => ({ refs }) => {
    const tasks = refs.filter((ref) => TASK_ID.test(ref))
    return tasks.length !== 1 ? 'unknown' : finished.has(tasks[0]) && !unlanded.some(({ id }) => id === tasks[0]) ? 'built' : 'not-built'
  }
}
// Lines still only in STATE's old inbox pass through the branch, in a commit of their own. Its history then holds them, so
// neither a read nor gusta migrate takes them from STATE again once they are settled. One it held before was settled since.
async function adoptLegacy(target, lines) {
  if (!lines.length) return
  for (const line of lines) await refuseSecrets(target.root, line, 'inbox 줄')
  await target.write(async (current) => {
    const held = new Set(await target.history())
    return { text: lines.filter((line) => !held.has(line)).reduce((text, line) => applyEvent(text, { type: 'inbox-add', line }).text, current) }
  }, { message: 'gusta: inbox line from STATE', publish: false })
}

// What each answer would do to every entry: id → { approve, reject }, each { outcome, reason, built } without what is
// empty.
async function answersOf(root, inbox, sessions) {
  const built = (await builtReader(root))(sessions)
  const plans = ANSWERS.map((answer) => [answer, answerPlan(inbox, answer, { built })])
  return new Map(inbox.map((entry, index) => [entry.id, Object.fromEntries(plans.map(([answer, plan]) => {
    const { outcome, reason, built: mark } = plan[index]
    return [answer, { outcome, ...(reason ? { reason } : {}), ...(mark ? { built: mark } : {}) }]
  }))]))
}

// approve · reject: the owner's answer to the named entries, or approve to a whole level (ARCH-49), in one event. What
// other devices settled is read first. A line that is not there any more is skipped, and the others are still answered.
// A line of STATE's old inbox is answered like any other, and STATE stays as it is.
async function answerInbox(options, target, injected) {
  const answer = options.step, ids = [options.id ?? []].flat(), level = options.level === undefined ? null : `${options.level}`
  const pinned = options.ids === undefined ? null : `${options.ids}`.split(/[\s,]+/).filter(Boolean)
  if ((level === null) === !ids.length) fail('답할 줄을 --id <id>로, 또는 승인할 단계를 --level <n>으로 지정하세요(둘 중 하나).', [USAGE])
  if (level !== null && answer === 'reject') fail('거절은 한 줄씩 --id로 합니다. 단계 전체에는 승인만 있습니다.')
  if (level !== null && !ANSWER_LEVELS.map(String).includes(level)) fail(`한 번에 승인하는 단계는 ${ANSWER_LEVELS.join('|')}입니다. 1단계와 단계 없는 줄은 하나씩 --id로 답합니다.`)
  if (level === null && (pinned || options.dryRun || options.yes)) fail('--dry-run·--yes·--ids는 --level과 함께 씁니다.')
  if (pinned && !pinned.length) fail('--ids에는 --dry-run이 준 id를 쉼표로 잇습니다.')
  const wanted = [...new Set(level === null ? ids : pinned ?? [])], lang = cfgOf(target.text).get('lang')
  const counting = level !== null && (options.dryRun || (!options.yes && !pinned))
  const { doc, sessions, coordination } = await target.read({ latest: !counting })
  const builtIn = await builtReader(target.root)
  const plan = (current) => {
    const all = inboxEntries(current.inbox), inLevel = (entry) => level === null || `${entry.level}` === level
    const chosen = wanted.length ? wanted.map((id) => all.find((entry) => entry.id === id)).filter((entry) => entry && inLevel(entry)) : all.filter(inLevel)
    // missing: settled or changed since it was read. level: of another level.
    const skipped = wanted.filter((id) => !chosen.some((entry) => entry.id === id)).map((id) => ({ id, reason: all.some((entry) => entry.id === id) ? 'level' : 'missing' }))
    return { rows: answerPlan(chosen, answer, { lang, built: builtIn(current) }), skipped }
  }
  // stay: takes no answer, so it stays in the inbox. leave: goes with a log line. requests: waits as a request.
  const report = ({ rows, skipped }) => {
    const count = (outcome) => rows.filter((row) => row.outcome === outcome).length
    return { stay: count('refused'), leave: count('leave'), requests: count('request'), skipped: skipped.length,
      entries: [...rows.map(({ entry, outcome, reason, built, text }) => ({ id: entry.id, outcome, ...(reason ? { reason } : {}), ...(built ? { built } : {}), ...(text ? { text } : {}), line: entry.line })), ...skipped.map((entry) => ({ ...entry, outcome: 'skipped' }))] }
  }
  const seen = plan({ ...sessions, inbox: doc.inbox })
  if (counting) {
    return { schemaVersion: 1, ok: true, answer, level: Number(level), applied: false, ...report(seen), skipped: null,
      note: 'skipped는 답을 기록할 때 정해집니다.', next: '이 줄들만 승인하려면 --ids <id,...>, 그때 이 단계에 있는 줄을 모두 승인하려면 --yes를 붙입니다.', coordination }
  }
  const old = seen.rows.filter(({ entry }) => !sessions.inbox.includes(entry.line))
  await adoptLegacy(target, old.filter(({ outcome }) => outcome !== 'refused').map(({ entry }) => entry.line))
  // What takes no answer stays in STATE and is reported as refused.
  const staying = old.filter(({ outcome }) => outcome === 'refused').map(({ entry }) => entry.line)
  const at = (injected.coord?.now?.() ?? new Date()).toISOString()
  let planned, answerId
  const written = await target.write((current, { now }) => {
    const saved = readSessions(current)
    planned = plan({ ...saved, inbox: [...saved.inbox, ...staying] })
    const rows = planned.rows.filter(({ outcome }) => outcome !== 'refused')
    answerId = createHash('sha1').update([at, ...rows.map(({ entry }) => entry.id).sort()].join('\n')).digest('hex').slice(0, 8)
    return applyEvent(current, { type: 'inbox-answer', id: answerId, answer, now, lines: rows.map(({ entry }) => entry.line),
      requests: rows.filter(({ outcome }) => outcome === 'request').map(({ entry, built }) => ({ line: entry.line, built })), log: rows.filter(({ outcome }) => outcome === 'leave').map(({ log }) => log) })
  }, { message: ({ before, log }) => answerMessage({ id: answerId, answer, before, log }), flush: 'unregistered' })
  const result = report(planned)
  return { schemaVersion: 1, ok: written.changed || !(result.stay + result.skipped), answer, ...(level === null ? {} : { level: Number(level) }), applied: written.changed, answerId: written.changed ? answerId : null, ...result, coordination: written.coordination }
}

// undo: the lines of one answer return to the inbox and its requests go, unless a planning took one of them. A refusal
// carries `reason`: gone (no such answer), taken, undone or remote (its latest record could not be read).
async function undoAnswer(options, target) {
  const id = `${options.answer ?? ''}`
  if (!/^[0-9a-f]{8}$/.test(id)) fail('되돌릴 답을 --answer <answer-id>로 지정하세요(approve·reject 결과의 answerId).', [USAGE])
  await target.read({ latest: true })
  const written = await target.write(async (current, { commit }) => {
    const record = answerRecord(await target.messages(id, commit), id)
    if (!record) refuse('gone', '조정 브랜치에 그 답이 없습니다.', [id])
    if (record.state === 'taken') refuse('taken', '이 답의 요청을 기획이 이미 가져가 되돌리지 않습니다. 바꿀 것은 /gusta sketch에서 정하세요.', [id])
    if (record.state === 'undone') refuse('undone', '이미 되돌린 답입니다.', [id])
    return { ...applyEvent(current, { type: 'inbox-undo', id, before: record.before, log: record.log }), wrote: record.log.length, settled: record.settled }
  }, { message: undoMessage(id), flush: 'unregistered' })
  const { restored = [], requests, logged, wrote, settled } = written.value
  const notes = [...(settled ? [`그사이 정리된 줄 ${settled}개는 돌아오지 않습니다.`] : []), ...(wrote ? ['활동 기록은 20줄만 남으므로, 이 답의 기록에 밀려난 예전 줄은 돌아오지 않습니다.'] : [])]
  return { schemaVersion: 1, ok: true, answerId: id, restored: restored.map((line) => ({ id: lineId(line), line })), requestsRemoved: requests, logRemoved: logged,
    ...(notes.length ? { note: notes.join(' ') } : {}), coordination: written.coordination }
}

// requests: what the answers left for planning, also as one request text: a start previews its run with it before it
// takes them. --take removes them, in one event, and gives the text of what it removed.
async function waitingRequests(options, target) {
  const lang = cfgOf(target.text).get('lang')
  const shown = (requests) => requests.map(({ entry, ...request }) => ({ ...request, entry, text: requestText({ ...request, entry }, lang) }))
  const { sessions, coordination } = await target.read()
  if (!options.take) {
    const requests = shown(requestEntries(sessions.requests))
    return { schemaVersion: 1, ok: true, count: requests.length, text: takenText(requests, lang), requests, coordination }
  }
  const written = await target.write((current) => applyEvent(current, { type: 'requests-take' }),
    { message: ({ requests }) => takeMessage([...new Set(requests.map(({ answerId }) => answerId))]), flush: 'unregistered' })
  const { requests } = written.value
  return { schemaVersion: 1, ok: true, taken: requests.length, text: takenText(requests, lang), requests: shown(requests), coordination: written.coordination }
}
const ANSWER_STEPS = { approve: answerInbox, reject: answerInbox, undo: undoAnswer, requests: waitingRequests }

export async function vibeInbox(options = {}, injected = {}) {
  if (!['add', 'resolve', 'rewrite', 'list', ...Object.keys(ANSWER_STEPS)].includes(options.step)) fail(USAGE)
  const target = await backend(options, 'inbox', injected)
  if (Object.hasOwn(ANSWER_STEPS, options.step)) {
    // An answer is taken back from the history of the branch.
    if (!target.messages) fail('승인·거절과 요청은 Git 저장소의 조정 브랜치에 기록합니다. git init 뒤 다시 실행하세요.')
    return ANSWER_STEPS[options.step](options, target, injected)
  }
  if (options.step === 'rewrite') return rewrite(options, target)
  if (options.step === 'list') {
    if (options.kind !== undefined && !KINDS.includes(options.kind)) fail(`--kind는 ${KINDS.join('|')}입니다.`)
    if (options.level !== undefined && ![...INBOX_LEVELS.map(String), 'none'].includes(`${options.level}`)) fail(`--level은 ${INBOX_LEVELS.join('|')}|none입니다.`)
    const { doc, sessions, coordination } = await target.read()
    const refs = [options.ref ?? []].flat()
    const found = inboxEntries(doc.inbox).filter((entry) => (!options.kind || entry.kind === options.kind) && refs.every((ref) => entry.refs.includes(ref)))
      // legacy: still only in STATE's old inbox — read and answered here, resolved after gusta migrate moves it.
      .map((entry) => sessions.inbox.some((line) => line.trim() === entry.line) ? entry : { ...entry, legacy: true })
    // counts: by level, of what --kind and --ref leave.
    const inbox = options.level === undefined ? found : found.filter((entry) => levelName(entry) === `${options.level}`)
    const result = { schemaVersion: 1, ok: true, count: inbox.length, counts: countByLevel(found), inbox, coordination }
    if (!options.answers) return result
    // answers (--answers, and the web client): what each answer would do and how many requests wait.
    const answers = await answersOf(target.root, inbox, sessions)
    return { ...result, inbox: inbox.map((entry) => ({ ...entry, answers: answers.get(entry.id) })), requests: requestEntries(sessions.requests).length }
  }
  if (options.step === 'add') {
    const partsGiven = ['about', ...INBOX_PARTS].some((name) => options[name] !== undefined)
    if (options.line !== undefined && (partsGiven || ['kind', 'ref', 'text', 'file'].some((name) => options[name] !== undefined))) fail('--line은 완성된 한 줄입니다 — 다른 본문 옵션과 --kind·--ref 없이 씁니다.')
    const given = options.line === undefined ? await body(options) : null
    // A body that already is a whole FORMAT line (often a file written for its quotes) is that line.
    const complete = given !== null && !given.includes('\n') && INBOX_LINE.test(given)
    if (complete && (partsGiven || options.kind !== undefined || options.ref !== undefined)) fail('본문이 이미 완성된 inbox 줄입니다 — --kind·--ref·--about·--why·--result·--detail 없이 그 줄만 넘기세요.', [given])
    const whole = options.line?.trim() ?? (complete ? given : undefined)
    // --until: the command that exits 0, on this machine, once the cause is gone; the loop host
    // checks it and resolves the line. A waiting line is nothing but such a wait.
    if (options.until !== undefined && (whole !== undefined || !['parked', 'waiting'].includes(options.kind))) fail('--until은 --kind parked|waiting에 --about·--why·--result·--detail과 함께 씁니다.')
    if (options.until !== undefined && !`${options.until}`.trim()) fail('--until에는 끝났을 때 0으로 끝나는 명령이 필요합니다.')
    if (whole === undefined && !KINDS.includes(options.kind)) fail(`--kind는 ${KINDS.join('|')}입니다. 완성된 줄(- YYMMDD kind refs: L<단계> <주제> ¦ why ¦ result ¦ detail)은 --line이나 그 한 줄만 담은 --file로 넘깁니다.`, [USAGE])
    const text = whole === undefined ? gradedBody(options, given) : wholeBody(whole)
    if ((options.kind ?? whole.match(INBOX_LINE)[2]) === 'waiting' && !waitOf({ text })) fail('waiting 줄에는 완료 조건이 필요합니다: --until <끝났을 때 0으로 끝나는 명령>. 사람만 풀 수 있으면 --kind parked입니다.')
    // --ref takes one reference or a list (spaces or commas), like a task header's ssot: field.
    const refs = whole === undefined ? [options.ref ?? []].flat().flatMap((ref) => `${ref}`.split(/[\s,]+/)).filter(Boolean) : (whole.match(INBOX_LINE)?.[3] ?? '').split(/\s+/).filter((ref) => ref && ref !== '-')
    if (refs.some((ref) => /[\s:|]/.test(ref) || ref === '-')) fail('--ref에는 참조 하나씩 씁니다(없으면 생략).', refs)
    const problems = await missingRefs(target.root, refs)
    if (problems.length) fail('inbox 참조가 이 checkout에 없습니다. 기록하지 않았습니다.', problems)
    // The inbox is pushed with the coordination branch: a secret value never goes into a line.
    await refuseSecrets(target.root, whole ?? text, 'inbox 줄')
    let line = whole
    const written = await target.write((current, { now }) => {
      line = whole ?? `- ${yymmdd(new Date(now))} ${options.kind} ${refs.join(' ') || '-'}: ${text}`
      if (!INBOX_LINE.test(line) || /[\r\n]/.test(line)) fail('inbox 줄 형식 오류 (- YYMMDD decided|parked|suggest|waiting <refs>: <text>)', [line])
      return applyEvent(current, { type: 'inbox-add', line })
    // A line left for the person is where a session stops or parks: it does not wait out the remote backoff.
    }, { message: `gusta${options.tag ? ` ${options.tag}` : ''}: inbox ${options.kind ?? 'line'}`, flush: true })
    return { schemaVersion: 1, ok: true, added: written.changed, id: lineId(line), line, coordination: written.coordination }
  }
  // resolve: the owner settled these lines — they go, and --log leaves the one line that says so.
  if (options.line !== undefined && options.file !== undefined) fail('--line과 --file은 함께 쓰지 않습니다.')
  const ids = [options.id ?? []].flat()
  const given = options.line !== undefined ? [options.line.trim()] : options.file !== undefined ? (await body({ file: options.file })).split('\n').map((line) => line.trim()).filter(Boolean) : []
  if (!ids.length && !given.length) fail('해소할 줄을 --id <id>(vibe inbox list의 id), --line 또는 --file로 지정하세요.', [USAGE])
  const note = options.log === undefined ? null : oneLine(`${options.log}`.trim(), 'log')
  if (note) await refuseSecrets(target.root, note, 'log 줄')
  const wanted = (line) => ids.includes(lineId(line)) || given.includes(line.trim())
  // settleLegacy: a line still only in STATE's old inbox is resolved too.
  if (options.settleLegacy) {
    const { doc, sessions } = await target.read()
    await adoptLegacy(target, doc.inbox.filter((line) => wanted(line) && !sessions.inbox.includes(line)))
  }
  // answered: a line that waits as a request is resolved too, by the host that carried the request out.
  let resolved = [], requests = []
  const written = await target.write((current, { now }) => {
    const saved = readSessions(current)
    requests = options.answered ? requestEntries(saved.requests).filter(({ entry }) => wanted(entry.line)) : []
    resolved = [...new Set([...saved.inbox.filter(wanted), ...requests.map(({ entry }) => entry.line)])]
    let { text } = applyEvent(current, { type: 'requests-settle', lines: requests.map(({ line }) => line) })
    for (const line of resolved) text = applyEvent(text, { type: 'inbox-resolve', line }).text
    if (resolved.length && note) text = applyEvent(text, { type: 'log', line: `- ${yymmdd(new Date(now))} ${note}` }).text
    return { text, changed: text !== current }
  }, { message: () => settleMessage(`gusta${options.tag ? ` ${options.tag}` : ''}: inbox resolve`, requests), flush: 'unregistered' })
  // What was asked for and is not there: gone already, or still in STATE's old inbox, which this
  // command does not edit (writes go to the branch only).
  const settled = new Set([...resolved.map(lineId), ...resolved.map((line) => line.trim())])
  const old = target.text && written.coordination.backend !== 'state' ? readSessions(target.text).inbox.filter((line) => wanted(line) && !resolved.includes(line)) : []
  const legacy = new Set([...old.map(lineId), ...old.map((line) => line.trim())])
  const missing = [...ids, ...given].filter((entry) => !settled.has(entry) && !legacy.has(entry))
  return { schemaVersion: 1, ok: !missing.length && !old.length, resolved, missing, ...(old.length ? { legacy: old, hint: '이 줄은 spec/STATE.md의 옛 inbox에 있습니다 — gusta migrate로 조정 브랜치로 옮긴 뒤 해소하세요.' } : {}),
    logged: Boolean(resolved.length && note), coordination: written.coordination }
}

// vibe log --text <text> | --file <path>: one activity line, newest on top (20 kept). Without a
// body it lists the log. A line of a session that has a row waits for that session's next event (its
// end at the latest); any other line has no later event to ride on and is published now.
export async function vibeLog(options = {}, injected = {}) {
  const target = await backend(options, 'log', injected)
  const text = await body(options)
  if (text === null) {
    const { doc, coordination } = await target.read()
    return { schemaVersion: 1, ok: true, log: doc.log, coordination }
  }
  const note = oneLine(text, 'log')
  await refuseSecrets(target.root, note, 'log 줄')
  let line
  const written = await target.write((current, { now }) => {
    line = `- ${yymmdd(new Date(now))} ${note}`
    return applyEvent(current, { type: 'log', line })
  }, { message: `gusta${options.tag ? ` ${options.tag}` : ''}: log`, publish: false, flush: 'unregistered' })
  return { schemaVersion: 1, ok: true, line, coordination: written.coordination }
}
