// SESSIONS.md: what running sessions coordinate on — who is working, which task each holds, the
// owner's inbox and the requests its answers left, the tasks each session reserved, the log and the
// finished tasks not landed yet. It lives alone on the coordination branch (src/coord-branch.mjs),
// not in spec/STATE.md. Everything here is text in, text out.
import { createHash } from 'node:crypto'
import { SkillPackageError } from './errors.mjs'
import { tableRows, yymmdd, INBOX_LINE, ISO_UTC, SESSION_TAG, TASK_ID } from './spec-format.mjs'
import { LANE, byId } from './task-graph.mjs'
import { readGraded } from './inbox-level.mjs'
import { SESSION_ACTIVE_HEADER, parseState, renderState, upsertActive, appendInbox, closeTasks, mergeState } from './state-doc.mjs'

export const SESSIONS_FILE = 'SESSIONS.md'
export const EMPTY_SESSIONS = '---\ngusta-kind: sessions\n---\n# SESSIONS\n> Running sessions, their claims, the inbox and the log. Written by the gusta CLI on its own branch; never merged into a code branch.\n'
export const UNLANDED_HEADER = ['| id | tag | branch | commit | at |', '|---|---|---|---|---|']
const RESERVED_HEADER = ['| tag | at | lanes | tasks |', '|---|---|---|---|']
// Columns only a record that needs them has. working: what a session of several workers has at work, which its one
// `doing` cell cannot hold. files: what tasks of the row declare (`T001:src/a/,src/b.mjs`), since one that was planned
// during a run may be in no planning copy another device has.
const RESERVED_EXTRA = ['working', 'files']
export const STALE_MINUTES = 90
// A heartbeat that only moves `at` is committed once the row is this old: well before the row
// would read as stale elsewhere, and rarely enough that heartbeats do not fill the branch.
export const REFRESH_MINUTES = STALE_MINUTES / 3
export const isoMinute = (date = new Date()) => `${new Date(date).toISOString().slice(0, 16)}Z`
// The tag of the unlanded rows a work group leaves (src/work-groups.mjs): no session may take it,
// or the group's finished tasks would read as that session's own.
export const GROUP_TAG = 'work'
export const RESERVED_TAGS = [GROUP_TAG]

const WIDE = { header: SESSION_ACTIVE_HEADER }
const INTEGRATION_ACTIVE_HEADER = ['| tag | host | mode | since | at | doing | branch | commit | session |', '|---|---|---|---|---|---|---|---|---|']
const wide = (row) => row.session ? { header: INTEGRATION_ACTIVE_HEADER } : WIDE
const ACTIVE_KEYS = ['tag', 'host', 'mode', 'since', 'at', 'doing', 'branch', 'commit']
const UNLANDED_KEYS = ['id', 'tag', 'branch', 'commit', 'at']
const need = (ok, message, details = []) => { if (!ok) throw new SkillPackageError(message, details) }
const timed = (now) => { need(ISO_UTC.test(now ?? ''), 'now는 ISO UTC 시각(2026-10-13T07:44Z)이어야 합니다.'); return now }
const dated = (now) => yymmdd(new Date(timed(now)))
// A table cell holds no `|` and no whitespace run that would break the row.
const cell = (value) => `${value ?? '-'}`.trim().replace(/[|\s]+/g, '-') || '-'
const rowLine = (values) => `| ${values.join(' | ')} |`
const padded = (row, width) => [...row, ...Array(width).fill('-')].slice(0, width).map((value) => value || '-')
const record = (keys) => (row) => Object.fromEntries(padded(row, keys.length).map((value, index) => [keys[index], value]))

// The names of a reservation, each once and in order: refused as a whole when one is no such name.
const names = (values, pattern) => {
  const list = [...new Set([values ?? []].flat())]
  const wrong = list.filter((value) => !pattern.test(value))
  need(!wrong.length, `예약할 수 없는 ${pattern === LANE ? 'lane 이름' : '태스크 ID'}입니다: ${wrong.join(', ')}`, wrong)
  return list.sort(byId)
}
// A lanes or tasks cell of `## reserved`: names with a space between, `-` for none.
const nameCell = (values, pattern) => names(values, pattern).join(' ') || '-'
const readNames = (value, pattern) => value.split(/\s+/).filter((name) => pattern.test(name))
// working: task IDs. files: what the tasks of the row that declare any declare, by ID.
const withWorking = ({ tag, at, lanes, tasks }, working, files = {}) => {
  const declared = [...new Set([...tasks, ...working])].sort(byId).filter((id) => files[id]?.length).map((id) => [id, files[id]])
  return { tag, at, lanes, tasks, ...(working.length ? { working } : {}), ...(declared.length ? { files: Object.fromEntries(declared) } : {}) }
}
const filesCell = (files = {}) => Object.entries(files).map(([id, list]) => `${id}:${list.map((file) => file.replace(/[%|,\s]/g, encodeURIComponent)).join(',')}`).join(' ') || '-'
const readFiles = (value) => Object.fromEntries(value.split(/\s+/).map((entry) => /^([^:]+):(.+)$/.exec(entry)).filter((found) => found && TASK_ID.test(found[1]))
  .map(([, id, list]) => [id, list.split(',').filter(Boolean).map((file) => file.replace(/%(?:25|7C|2C|20)/gi, decodeURIComponent))]))
const reservation = (row) => {
  const [tag, at, lanes, tasks, working, files] = padded(row, 6)
  return withWorking({ tag, at, lanes: readNames(lanes, LANE), tasks: readNames(tasks, TASK_ID) }, readNames(working, TASK_ID), readFiles(files))
}
const standsFor = ({ lanes, tasks, working = [] }) => lanes.length + tasks.length + working.length > 0

// A task this session may not take. owner is the tag holding it, reason how: `claimed` (a live
// session is doing it), `unlanded` (finished, waiting to land) or `reserved` (a live session
// reserved it, `lane` when by its lane) or `files` (it holds `file`, which the task declares too).
// lost: the claim was made here and the remote had the task first.
export class ClaimError extends SkillPackageError {
  constructor(message, { task, owner, reason, row = null, lost = false, lane, file }) {
    super(message, [task, owner])
    Object.assign(this, { name: 'ClaimError', task, owner, reason, row, lost, ...(lane ? { lane } : {}), ...(file ? { file } : {}) })
  }
}

const activeRows = (body) => tableRows(body).map((row) => ({ ...record(ACTIVE_KEYS)(row), ...(row[8] && row[8] !== '-' ? { session: row[8] } : {}) }))

// The session rows alone: no line of another section is read as data.
export const readActive = (text) => activeRows(parseState(text ?? '').find((block) => block.name === 'active')?.body ?? [])

// The sections as data. A six-cell active row (carried over from STATE) reads with `-` in
// the cells it lacks.
export function readSessions(text) {
  const blocks = parseState(text ?? '')
  const body = (name) => blocks.find((block) => block.name === name)?.body ?? []
  const bullets = (name) => body(name).map((line) => line.trimEnd()).filter((line) => line.startsWith('- '))
  return { active: activeRows(body('active')), inbox: bullets('inbox'), requests: bullets('requests'), log: bullets('log'),
    reserved: tableRows(body('reserved')).map(reservation), unlanded: tableRows(body('unlanded')).map(record(UNLANDED_KEYS)) }
}

const sectionPattern = (name) => new RegExp(`^##[ \\t]+${name}[ \\t]*(?:\\r?\\n|(?![\\s\\S]))[\\s\\S]*?(?=^##[ \\t]|(?![\\s\\S]))`, 'm')

// The sections a STATE text still keeps from before they moved to SESSIONS.md.
export const LEGACY_SECTIONS = ['active', 'inbox', 'log']
export const legacySections = (stateText) => LEGACY_SECTIONS.filter((name) => sectionPattern(name).test(stateText ?? ''))

// What a project that has not moved those sections yet coordinates on: SESSIONS first, then what
// only STATE says — a session row SESSIONS lacks (marked legacy), inbox and log lines it lacks.
// Lines come from `stateText`; rows also from `activeFrom` (another copy of STATE, e.g. the
// remote's), earlier texts first. `settled`: inbox lines SESSIONS once held; STATE's copy of one is stale.
export function mergeLegacy(doc, stateText, { activeFrom = [], settled = [] } = {}) {
  const merged = { active: [...doc.active], inbox: [...doc.inbox], requests: [...doc.requests], log: [...doc.log], reserved: [...doc.reserved], unlanded: [...doc.unlanded] }
  for (const text of [...activeFrom, stateText]) {
    for (const row of readSessions(text ?? '').active) if (!merged.active.some((entry) => entry.tag === row.tag)) merged.active.push({ ...row, legacy: true })
  }
  const old = readSessions(stateText ?? '')
  merged.inbox.push(...old.inbox.filter((line) => !merged.inbox.includes(line) && !settled.includes(line)))
  const stamp = (line) => line.match(/^- (\d{6})\b/)?.[1] ?? ''
  // YYMMDD or '': a plain comparison orders them, without the collator localeCompare loads first.
  const newer = (x, y) => x < y ? 1 : x > y ? -1 : 0
  merged.log = [...merged.log, ...old.log.filter((line) => !merged.log.includes(line))].map((line, index) => ({ line, index }))
    .sort((a, b) => newer(stamp(a.line), stamp(b.line)) || a.index - b.index).map(({ line }) => line)
  return merged
}

// Inbox lines as data. id names a line without quoting it (`vibe inbox resolve --id`). text is the whole text as
// stored; level, subject and the parts are null for a line saved without them (ARCH-48).
export const lineId = (line) => createHash('sha1').update(line.trim()).digest('hex').slice(0, 8)
export const inboxEntries = (lines) => lines.map((line) => line.trim().match(INBOX_LINE)).filter(Boolean)
  .map(([line, date, kind, refs, text]) => ({ id: lineId(line), line, date, kind, refs: refs.split(/\s+/), text, ...readGraded(text) }))

// A line of `## requests`: the day, the answer, its id, for a rejected decision whether it is built, and the entry
// exactly as it was saved.
const REQUEST_LINE = /^- (\d{6}) (approve|reject) ([0-9a-f]{8})(?: (built|not-built|unknown))?: (- .+)$/
const requestLine = ({ date, answer, answerId, built, line }) => `- ${date} ${answer} ${answerId}${built ? ` ${built}` : ''}: ${line}`
export const requestEntries = (lines) => lines.map((line) => line.trim().match(REQUEST_LINE)).filter(Boolean)
  .map(([line, date, answer, answerId, built, saved]) => ({ id: lineId(line), line, date, answer, answerId, ...(built ? { built } : {}), entry: inboxEntries([saved])[0] })).filter(({ entry }) => entry)

// The entries whose tasks nobody starts now: parked for the owner, waiting on work outside any session, or answered with
// a request that no planning has taken yet.
export const heldEntries = (doc) => [...inboxEntries(doc.inbox).filter(({ kind }) => ['parked', 'waiting'].includes(kind)), ...requestEntries(doc.requests).map(({ entry }) => entry)]

// The literal of a line about a review without a verdict (ARCH-55). The task is the original one: the line names a fix
// task under review beside it.
export const reviewMissing = (task) => `review-missing@${task}`
const REVIEW_MISSING = /review-missing@(T\d{3,})/
// The original task whose missing verdict the entry holds the merge for, or null.
export const missingReview = ({ kind, line }) => kind === 'parked' ? line.match(REVIEW_MISSING)?.[1] ?? null : null

// A saved inbox line with another text: the date, the kind and the refs stay as written. null
// when the result is not an inbox line (an empty text, a line break).
export function rewriteLine(line, text) {
  const saved = `${line ?? ''}`.trim().match(INBOX_LINE)
  const next = saved ? `- ${saved[1]} ${saved[2]} ${saved[3]}: ${`${text ?? ''}`.trim()}` : ''
  return INBOX_LINE.test(next) && !/[\r\n]/.test(next) ? next : null
}

// Take active, inbox and log out of a STATE text. `state` keeps every other byte (a section cut
// from the end takes the blank line before it along); `sessions` is the SESSIONS.md they make,
// active widened to eight cells; `moved` names the sections found. rows: false and line(text) →
// false leave those rows and inbox·log lines out of `sessions` (they still leave STATE).
export function splitState(stateText, { rows: withRows = true, line: keepLine = () => true } = {}) {
  const source = parseState(stateText)
  const from = (name) => source.find((block) => block.name === name)?.body ?? []
  let state = stateText
  const moved = []
  for (const name of LEGACY_SECTIONS) {
    const found = state.match(sectionPattern(name))
    if (!found) continue
    moved.push(name)
    const before = state.slice(0, found.index)
    const after = state.slice(found.index + found[0].length)
    state = after ? before + after : before.replace(/(\r?\n)(?:[ \t]*\r?\n)+$/, '$1')
  }
  const blocks = parseState(EMPTY_SESSIONS)
  const rows = withRows ? tableRows(from('active')) : []
  if (rows.length) {
    const width = rows.some((row) => row.length > ACTIVE_KEYS.length) ? ACTIVE_KEYS.length + 1 : ACTIVE_KEYS.length
    blocks.push({ name: 'active', body: [...(width === 9 ? INTEGRATION_ACTIVE_HEADER : SESSION_ACTIVE_HEADER), ...rows.map((row) => rowLine(padded(row, width)))] })
  }
  for (const name of ['inbox', 'log']) {
    const lines = from(name).filter((line) => line.trim() !== '' && (!line.startsWith('- ') || keepLine(line.trimEnd())))
    if (lines.length) blocks.push({ name, body: lines })
  }
  return { state, sessions: renderState(blocks), moved }
}

const rowOf = (rows, tag) => rows.find((row) => row.tag === tag)
// The row with `tasks` alone: one it lost is no longer its own at work either.
const keepTasks = (row, tasks) => withWorking({ ...row, tasks }, (row.working ?? []).filter((id) => tasks.includes(id) || !row.tasks.includes(id)), row.files)
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

// The log line of a reservation its session ended itself, as against one released as stale. → tag, time and,
// from the second end of that minute on, its number: a merge knows an end by its line.
const ENDED = /^- \d{6} ended the reservation of (\S+) at (\S+)(?: \((\d+)\))?$/
// The last time a side ended the reservation of `tag` since the merge base, or ''.
const endedSince = (base, side, tag) => side.log.filter((line) => !base.log.includes(line)).map((line) => ENDED.exec(line))
  .filter((found) => found?.[1] === tag).map((found) => found[2]).sort().at(-1) ?? ''

// Reservations merge by tag. A row both sides changed is the union of the two, first made at the
// earlier time; what is at work follows the side that changed it. A row one side removed stays removed,
// unless the other side changed it or saw its session alive since: then it was released as stale too
// early. A reservation its session ended on one side is gone, whatever the other side did with it.
function mergeReserved(base, ours, theirs) {
  const seen = (doc, tag) => rowOf(doc.active, tag)?.at ?? ''
  return [...new Set([...ours.reserved, ...theirs.reserved].map(({ tag }) => tag))].flatMap((tag) => {
    const [ourEnd, theirEnd] = [ours, theirs].map((side) => endedSince(base, side, tag))
    const standing = (doc, end) => { const row = rowOf(doc.reserved, tag); return row && !(end && row.at <= end) ? row : undefined }
    const before = standing(base, ourEnd > theirEnd ? ourEnd : theirEnd), our = standing(ours, theirEnd), their = standing(theirs, ourEnd)
    if (!our && !their) return []
    if (our && their) {
      if (same(before, our)) return [their]
      if (same(before, their)) return [our]
      const [was, here, there] = [before, our, their].map((row) => row?.working ?? [])
      // The files of a task follow the side that changed them.
      const files = [...our.tasks, ...their.tasks, ...here, ...there].map((id) => [id, (same(our.files?.[id], before?.files?.[id]) ? their : our).files?.[id]])
      return [withWorking({ tag, at: our.at < their.at ? our.at : their.at, lanes: names([...our.lanes, ...their.lanes], LANE), tasks: names([...our.tasks, ...their.tasks], TASK_ID) },
        names([...here, ...there].filter((id) => !was.includes(id) || (here.includes(id) && there.includes(id))), TASK_ID), Object.fromEntries(files))]
    }
    const kept = our ?? their
    return !same(before, kept) || seen(our ? ours : theirs, tag) > seen(base, tag) ? [kept] : []
  })
}

// The lines of reviews without a verdict that a side holds, in the inbox or as a request.
const reviewHolds = (doc) => [...inboxEntries(doc.inbox), ...requestEntries(doc.requests).map(({ entry }) => entry)].filter(missingReview).map(({ line }) => line)
// Those that the merge base held and one side holds nowhere any more: a verdict or the owner ended them there. An answer,
// a taken request and an undo only move such a line, so the side that moved it does not bring it back (ARCH-55).
function endedHolds(base, ours, theirs) {
  const sides = [ours, theirs].map(reviewHolds)
  return [...new Set(reviewHolds(base))].filter((line) => sides.some((held) => !held.includes(line)))
}

// Three-way merge of SESSIONS.md by the STATE section rules (log and inbox lines unioned, rows by
// ID, the later `at` wins a row both sides moved), with nothing left for a person to resolve:
// what no rule settles goes to theirs. One task held on both sides is theirs too — the remote is
// who claimed first. Our session lets go (doing `-`) and is reported in `lost` with the owner,
// whether the remote holds the task in active, already finished it into unlanded or reserved it.
// A reservation of ours loses such a task alone and keeps the rest.
export function mergeSessions(base, ours, theirs) {
  let { text } = mergeState(base ?? '', ours || EMPTY_SESSIONS, theirs || EMPTY_SESSIONS, { prefer: 'theirs' })
  const remote = readSessions(theirs)
  for (const line of endedHolds(readSessions(base), readSessions(ours), remote)) {
    text = applyEvent(text, { type: 'requests-settle', lines: requestEntries(readSessions(text).requests).filter(({ entry }) => entry.line === line).map((request) => request.line) }).text
    text = applyEvent(text, { type: 'inbox-resolve', line }).text
  }
  const merged = readSessions(text)
  const backed = (row) => remote.active.some((other) => other.tag === row.tag && other.doing === row.doing)
  const reservedThere = (tag, task) => Boolean(rowOf(remote.reserved, tag)?.tasks.includes(task))
  const holders = merged.active.filter((row) => row.doing !== '-')
  const reserved = mergeReserved(readSessions(base), readSessions(ours), remote)
  const lost = []
  // Whether the remote has the task under another tag; the loss is recorded once a session and task.
  const loses = (tag, task) => {
    if (lost.some((entry) => entry.tag === tag && entry.task === task)) return true
    const [owner, reason] = [
      [holders.find((other) => other.tag !== tag && other.doing === task && backed(other)), 'claimed'],
      [remote.unlanded.find((entry) => entry.tag !== tag && entry.id === task), 'unlanded'],
      [reserved.find((other) => other.tag !== tag && other.tasks.includes(task) && reservedThere(other.tag, task)), 'reserved'],
    ].find(([row]) => row) ?? []
    if (owner) lost.push({ task, owner: owner.tag, tag, reason })
    return Boolean(owner)
  }
  for (const row of holders) if (!backed(row) && loses(row.tag, row.doing)) text = upsertActive(text, { ...row, doing: '-' }, WIDE)
  const kept = reserved.map((row) => keepTasks(row, row.tasks.filter((task) => reservedThere(row.tag, task) || !loses(row.tag, task)))).filter(standsFor)
  if (!same(kept, merged.reserved)) text = writeReserved(text, kept)
  return { text, lost }
}

// No sign of life for STALE_MINUTES. A row whose `at` cannot be read is not called stale.
export const isStale = (row, now) => (Date.parse(now) - Date.parse(row.at)) / 60000 > STALE_MINUTES
const liveness = (live, now) => typeof live === 'function' ? live
  : live ? (row) => [...live].includes(row.tag)
  : (row) => !isStale(row, now)

// Whether a beat that changed nothing but `at` is still worth a commit: the session's row is
// REFRESH_MINUTES old (a session back after a pause, or one that keeps beating through a long task).
export function refreshDue(text, tag, now) {
  const row = readSessions(text).active.find((entry) => entry.tag === tag)
  return Boolean(row) && (Date.parse(now) - Date.parse(row.at)) / 60000 >= REFRESH_MINUTES
}

// Rows of sessions that are gone — stale, holding no task and no reservation — leave when another
// session writes. `keep` is the writer's own tag (or tags: also a session whose hold this write just
// released, so the row that says who had the task outlives the write). A stale row still holding a
// task or a reservation stays: it says who to ask, and whoever takes the task releases it.
export function sweepStale(text, { now, keep = [] } = {}) {
  timed(now)
  const doc = readSessions(text)
  const kept = new Set([keep, doc.reserved.map(({ tag }) => tag)].flat())
  let next = text
  const removed = []
  for (const row of doc.active) {
    if (kept.has(row.tag) || row.doing !== '-' || !isStale(row, now)) continue
    next = upsertActive(next, { tag: row.tag }, { ...WIDE, remove: true })
    removed.push(row.tag)
  }
  return { text: next, removed }
}

// Who else holds a task → { row, reason }, or undefined. A reservation is as alive as its session's active row.
function holding(doc, task, tag, alive) {
  const find = (rows, test) => rows.find((row) => row.tag !== tag && test(row))
  const living = (row) => Boolean(row) && alive(row)
  return [
    { reason: 'claimed', row: find(doc.active, (row) => row.doing === task && living(row)) },
    { reason: 'unlanded', row: find(doc.unlanded, (row) => row.id === task) },
    { reason: 'reserved', row: find(doc.reserved, (row) => row.tasks.includes(task) && living(rowOf(doc.active, row.tag))) },
  ].find(({ row }) => row)
}
const REFUSED = {
  claimed: (task, { tag }) => `${task}는 ${tag} 세션이 선점했습니다.`,
  unlanded: (task, { tag, branch, commit }) => `${task}는 ${tag} 세션이 끝냈고 아직 반영되지 않았습니다(${branch} ${commit}).`,
  reserved: (task, { tag }) => `${task}는 ${tag} 세션이 예약했습니다.`,
}

// Free `tasks` for `tag`: refused while another session holds one of them, else what dead sessions
// still have on them is released — the claim, and a reservation as a whole — with one log line each.
function takeOver(text, { tag, tasks, now, live }) {
  const doc = readSessions(text), alive = liveness(live, now)
  for (const task of tasks) {
    const held = holding(doc, task, tag, alive)
    if (held) throw new ClaimError(REFUSED[held.reason](task, held.row), { task, owner: held.row.tag, reason: held.reason, row: held.row })
  }
  const claims = doc.active.filter((row) => row.tag !== tag && tasks.includes(row.doing))
  const reservations = doc.reserved.filter((row) => row.tag !== tag && row.tasks.some((task) => tasks.includes(task)))
  const released = [...new Set([...claims, ...reservations].map((row) => row.tag))]
  let next = text
  for (const row of claims) next = upsertActive(next, { ...row, doing: '-' }, WIDE)
  if (reservations.length) next = writeReserved(next, doc.reserved.filter((row) => !reservations.includes(row)))
  for (const gone of released) {
    const had = names([...claims.filter((row) => row.tag === gone).map((row) => row.doing), ...rowOf(reservations, gone)?.tasks ?? []], TASK_ID)
    next = applyEvent(next, { type: 'log', text: `released stale ${gone} from ${had.join(' ')}`, now }).text
  }
  return { text: next, released }
}

// Take a task for this session (its row is created or moved like a beat: host and mode for a new
// row, branch and commit when known). Refused with a ClaimError while another live session is
// doing it or reserved it, or while another session's finished copy waits in unlanded. `live` decides who is
// alive — a predicate on the active row, or the live tags; by default a row whose `at` is within
// STALE_MINUTES of now. A dead session's hold is released, named in `released` and logged
// (`released stale <tag> from <task>`): whoever finds the task taken over can tell who had it.
export function claimTask(text, { tag, task, now, live, host, mode, branch, commit, session } = {}) {
  need(SESSION_TAG.test(tag ?? '') && TASK_ID.test(task ?? ''), '선점에는 세션 tag와 태스크 T###가 필요합니다.')
  timed(now)
  const { text: next, released } = takeOver(text || EMPTY_SESSIONS, { tag, tasks: [task], now, live })
  const beat = applyEvent(next, { type: 'beat', tag, now, doing: task, host, mode, branch, commit, session })
  return { text: beat.text, changed: beat.changed || released.length > 0, released }
}

// Replace a section. An empty body leaves none; a new one goes before the first of `before` there is.
function writeSection(text, name, body, before) {
  const blocks = parseState(text)
  const index = blocks.findIndex((block) => block.name === name)
  if (!body.length) { if (index !== -1) blocks.splice(index, 1) }
  else if (index !== -1) blocks[index].body = body
  else {
    const next = blocks.findIndex((block) => before.includes(block.name))
    blocks.splice(next === -1 ? blocks.length : next, 0, { name, body })
  }
  return renderState(blocks)
}
const writeUnlanded = (text, rows) => writeSection(text, 'unlanded', rows.length ? [...UNLANDED_HEADER, ...rows.map((row) => rowLine(UNLANDED_KEYS.map((key) => row[key])))] : [], ['log'])
const writeRequests = (text, lines) => writeSection(text, 'requests', lines, ['reserved', 'unlanded', 'log'])
const reservedTable = (rows) => {
  const extra = RESERVED_EXTRA.slice(0, rows.some((row) => row.files) ? 2 : rows.some((row) => row.working) ? 1 : 0)
  const [head, line] = RESERVED_HEADER
  return [`${head}${extra.map((name) => ` ${name} |`).join('')}`, `${line}${'---|'.repeat(extra.length)}`,
    ...rows.map((row) => rowLine([row.tag, row.at, nameCell(row.lanes, LANE), nameCell(row.tasks, TASK_ID), ...[nameCell(row.working, TASK_ID), filesCell(row.files)].slice(0, extra.length)]))]
}
const writeReserved = (text, rows) => writeSection(text, 'reserved', rows.length ? reservedTable(rows) : [], ['unlanded', 'log'])

const EVENTS = {
  // This session's row. `changed` is false when only `at` moved: the text carries the new time,
  // and the caller decides whether a bare heartbeat is worth a commit.
  beat(text, { tag, now, host, mode, doing, branch, commit, session }) {
    need(SESSION_TAG.test(tag ?? ''), '세션 tag는 영숫자 2-8자입니다.')
    timed(now)
    need(mode === undefined || ['pair', 'autopilot'].includes(mode), 'mode는 pair 또는 autopilot입니다.')
    need(doing === undefined || doing === '-' || TASK_ID.test(doing), 'doing은 T### 또는 -입니다.')
    need(session === undefined || /^[0-9a-f]{24}$/.test(session), 'session은 통합 참여자의 정확한 ID여야 합니다.')
    const previous = readSessions(text).active.find((row) => row.tag === tag)
    need(previous || (host && mode), '새 세션 행에는 host와 mode가 필요합니다.')
    const row = { tag, host: cell(host ?? previous.host), mode: mode ?? previous.mode, since: previous?.since ?? now, at: now,
      doing: doing ?? previous?.doing ?? '-', branch: cell(branch ?? previous?.branch), commit: cell(commit ?? previous?.commit), ...(session ?? previous?.session ? { session: session ?? previous.session } : {}) }
    const changed = !previous || [...ACTIVE_KEYS, 'session'].some((key) => key !== 'at' && row[key] !== previous[key])
    if (!changed && previous.at === now) return { text, changed }
    return { text: upsertActive(text, row, wide(row)), changed }
  },
  // With a task: let go of that task only. Without: the session ended, its row and its reservation go.
  release(text, { tag, task, now }) {
    const row = rowOf(readSessions(text).active, tag)
    if (!task) {
      const left = EVENTS.unreserve(text, { tag, now: rowOf(readSessions(text).reserved, tag) ? now : undefined })
      return row ? { text: upsertActive(left.text, { tag }, { ...WIDE, remove: true }), changed: true } : left
    }
    if (row?.doing !== task) return { text, changed: false }
    return { text: upsertActive(text, { ...row, doing: '-', at: now ?? row.at }, WIDE), changed: true }
  },
  // Lanes and tasks for this session, all of them or none (ClaimError). `tasks` names those of the lanes too:
  // no task file is read here. More for the same session joins its row, which keeps the time it was first made.
  // files: what tasks declare, by ID, null for one that now declares none; the others keep theirs.
  // `live` and `released` are those of claimTask.
  reserve(text, { tag, lanes, tasks, files, now, live }) {
    timed(now)
    const wanted = { lanes: names(lanes, LANE), tasks: names(tasks, TASK_ID) }
    need(wanted.lanes.length || wanted.tasks.length, '예약할 lane이나 태스크가 필요합니다.')
    need(rowOf(readSessions(text).active, tag), `예약하려면 세션 ${tag}의 행이 먼저 있어야 합니다.`)
    const { text: free, released } = takeOver(text, { tag, tasks: wanted.tasks, now, live })
    const rows = readSessions(free).reserved, previous = rowOf(rows, tag)
    const row = withWorking({ tag, at: previous?.at ?? now, lanes: names([...previous?.lanes ?? [], ...wanted.lanes], LANE), tasks: names([...previous?.tasks ?? [], ...wanted.tasks], TASK_ID) }, previous?.working ?? [], { ...previous?.files, ...files })
    if (same(previous, row)) return { text: free, changed: released.length > 0, released }
    return { text: writeReserved(free, previous ? rows.map((entry) => entry === previous ? row : entry) : [...rows, row]), changed: true, released }
  },
  // All the tasks a session of several workers has at work now, with `files` as `reserve` takes them. They hold those
  // like the `doing` of a row, also one that this session has not reserved itself.
  'at-work'(text, { tag, tasks, files, now }) {
    timed(now)
    const rows = readSessions(text).reserved, previous = rowOf(rows, tag), working = names(tasks, TASK_ID)
    const row = withWorking(previous ?? { tag, at: now, lanes: [], tasks: [] }, working, { ...previous?.files, ...files })
    if (same([previous?.working, previous?.files], [row.working, row.files])) return { text, changed: false }
    need(rowOf(readSessions(text).active, tag), `작업 중인 태스크를 적으려면 세션 ${tag}의 행이 먼저 있어야 합니다.`)
    return { text: writeReserved(text, (previous ? rows.map((entry) => entry === previous ? row : entry) : [...rows, row]).filter(standsFor)), changed: true }
  },
  // The reservation ends and the session goes on. With `now` the end is logged, also where this copy holds no row:
  // a merge then ends the one it has not seen.
  unreserve(text, { tag, now }) {
    const rows = readSessions(text).reserved, kept = rows.filter((row) => row.tag !== tag)
    const freed = kept.length === rows.length ? text : writeReserved(text, kept)
    if (!now) return { text: freed, changed: freed !== text }
    timed(now)
    const earlier = readSessions(freed).log.map((line) => ENDED.exec(line)).filter((found) => found?.[1] === tag && found[2] === now)
    const nth = Math.max(0, ...earlier.map((found) => Number(found[3] ?? 1))) + 1
    return { text: EVENTS.log(freed, { text: `ended the reservation of ${tag} at ${now}${nth > 1 ? ` (${nth})` : ''}`, now }).text, changed: true }
  },
  // What a lane reservation another device made first leaves of this one. Nothing left ends the row.
  'reserved-keep'(text, { tag, lanes, tasks }) {
    const rows = readSessions(text).reserved
    const next = rows.map((row) => row.tag === tag ? keepTasks({ ...row, lanes }, tasks) : row).filter(standsFor)
    return same(rows, next) ? { text, changed: false } : { text: writeReserved(text, next), changed: true }
  },
  // `line`, or kind·refs·text·now to build it. A line already there is not added twice.
  'inbox-add'(text, { line, kind, refs, text: note, now }) {
    const entry = line ?? `- ${dated(now)} ${kind} ${[refs].flat().join(' ') || '-'}: ${note}`
    need(INBOX_LINE.test(entry) && !/[\r\n]/.test(entry), 'inbox 줄 형식 오류 (- YYMMDD decided|parked|suggest|waiting <refs>: <text>)', [entry])
    if (readSessions(text).inbox.includes(entry)) return { text, changed: false }
    return { text: appendInbox(text, entry), changed: true }
  },
  // The owner settled a line: it goes (the caller logs it).
  'inbox-resolve'(text, { line }) {
    const blocks = parseState(text)
    const block = blocks.find((entry) => entry.name === 'inbox')
    const kept = block?.body.filter((entry) => entry.trim() !== `${line ?? ''}`.trim()) ?? []
    if (!block || kept.length === block.body.length) return { text, changed: false }
    if (kept.some((entry) => entry.trim() !== '')) block.body = kept
    else blocks.splice(blocks.indexOf(block), 1)
    return { text: renderState(blocks), changed: true }
  },
  // Saved lines get a new text where they stand: `lines` pairs each saved line with its
  // replacement (rewriteLine). A pair whose line is not there changes nothing.
  'inbox-rewrite'(text, { lines = [] }) {
    const blocks = parseState(text)
    const block = blocks.find((entry) => entry.name === 'inbox')
    const next = new Map(lines.map(({ line, next: entry }) => [line.trim(), entry]))
    for (const entry of next.values()) need(INBOX_LINE.test(entry) && !/[\r\n]/.test(entry), 'inbox 줄 형식 오류 (- YYMMDD decided|parked|suggest|waiting <refs>: <text>)', [entry])
    const body = block?.body.map((entry) => next.get(entry.trim()) ?? entry) ?? []
    if (!block || body.every((entry, index) => entry === block.body[index])) return { text, changed: false }
    block.body = body
    return { text: renderState(blocks), changed: true }
  },
  // The owner's answer: every line of `lines` leaves the inbox, those of `requests` ({ line, built? }) wait as requests of
  // answer `id`, and each of `log` is a log line. `before` and `log` in the result are what taking it back needs.
  'inbox-answer'(text, { id, answer, lines, requests = [], log = [], now }) {
    const { inbox, requests: waiting } = readSessions(text), date = dated(now), gone = new Set(lines)
    const before = inbox.map((line, index) => ({ index, line })).filter(({ line }) => gone.has(line))
    if (!before.length) return { text, changed: false, before, log: [] }
    let next = before.reduce((current, { line }) => EVENTS['inbox-resolve'](current, { line }).text, text)
    if (requests.length) next = writeRequests(next, [...waiting, ...requests.map((request) => requestLine({ ...request, date, answer, answerId: id }))])
    const written = log.map((note) => `- ${date} ${note}`)
    for (const line of written) next = EVENTS.log(next, { line }).text
    return { text: next, changed: true, before, log: written }
  },
  // An answer taken back: its lines stand where they stood (at the end when that place is gone), its requests and what
  // the log still keeps of it go.
  'inbox-undo'(text, { id, before, log = [] }) {
    const doc = readSessions(text), body = [...(parseState(text).find((block) => block.name === 'inbox')?.body ?? [])], kept = [...doc.log]
    const restored = before.filter(({ line }) => !doc.inbox.includes(line)).map(({ line }) => line)
    for (const { index, line } of before) {
      if (!restored.includes(line)) continue
      const places = body.flatMap((entry, place) => entry.startsWith('- ') ? [place] : [])
      body.splice(places[index] ?? body.length, 0, line)
    }
    for (const line of log) if (kept.includes(line)) kept.splice(kept.indexOf(line), 1)
    const ours = new Set(requestEntries(doc.requests).filter(({ answerId }) => answerId === id).map(({ line }) => line))
    const next = writeSection(writeRequests(writeSection(text, 'inbox', body, ['requests', 'reserved', 'unlanded', 'log']), doc.requests.filter((line) => !ours.has(line))), 'log', kept, [])
    return { text: next, changed: next !== text, restored, requests: ours.size, logged: doc.log.length - kept.length }
  },
  // A planning takes the waiting requests: they leave the record, whose history keeps them. The line of a review without
  // a verdict goes back to the inbox: no answer to it releases the merge it holds (ARCH-55).
  'requests-take'(text) {
    const requests = requestEntries(readSessions(text).requests)
    const { text: left, changed } = EVENTS['requests-settle'](text, { lines: requests.map(({ line }) => line) })
    return { text: requests.filter(({ entry }) => missingReview(entry)).reduce((next, { entry }) => EVENTS['inbox-add'](next, { line: entry.line }).text, left), changed, requests }
  },
  // These requests are over. The others of the same answer stay as they are.
  'requests-settle'(text, { lines }) {
    const { requests } = readSessions(text), left = requests.filter((line) => !lines.includes(line))
    return left.length === requests.length ? { text, changed: false } : { text: writeRequests(text, left), changed: true }
  },
  // `line`, or text·now to build it. Newest on top, the STATE log limit kept.
  log(text, { line, text: note, now }) {
    const entry = line ?? `- ${dated(now)} ${note}`
    need(/^- \d{6} \S/.test(entry) && !/[\r\n]/.test(entry), 'log 줄 형식 오류 (- YYMMDD <text>)', [entry])
    return { text: closeTasks(text, [], { log: entry }).text, changed: true }
  },
  // A finished task waits in unlanded until it lands; the session's hold on it ends.
  'task-done'(text, { tag, task, branch, commit, now }) {
    need(SESSION_TAG.test(tag ?? '') && TASK_ID.test(task ?? ''), 'task-done에는 세션 tag와 태스크 T###가 필요합니다.')
    timed(now)
    const doc = readSessions(text)
    const row = { id: task, tag, branch: cell(branch), commit: cell(commit), at: now }
    let next = text
    const session = doc.active.find((entry) => entry.tag === tag)
    if (session?.doing === task) next = upsertActive(next, { ...session, doing: '-', at: now, ...(branch ? { branch: row.branch } : {}), ...(commit ? { commit: row.commit } : {}) }, WIDE)
    const previous = doc.unlanded.find((entry) => entry.id === task)
    if (!previous) next = writeUnlanded(next, [...doc.unlanded, row])
    else if (UNLANDED_KEYS.some((key) => previous[key] !== row[key])) next = writeUnlanded(next, doc.unlanded.map((entry) => entry === previous ? row : entry))
    return { text: next, changed: next !== text }
  },
  // The land branch holds these tasks now: their unlanded rows go.
  landed(text, { task, tasks = task ? [task] : [] }) {
    const rows = readSessions(text).unlanded
    const kept = rows.filter((row) => !tasks.includes(row.id))
    return kept.length === rows.length ? { text, changed: false } : { text: writeUnlanded(text, kept), changed: true }
  },
}

// One coordination event applied to SESSIONS.md → { text, changed }. An event that changes
// nothing returns the text it was given, so a compare-and-swap writer has nothing to commit.
export function applyEvent(text, event) {
  need(Object.hasOwn(EVENTS, event?.type ?? ''), `알 수 없는 조정 사건입니다: ${event?.type}`, Object.keys(EVENTS))
  return EVENTS[event.type](text || EMPTY_SESSIONS, event)
}
