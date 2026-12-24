// The solo task lifecycle, written by the CLI instead of hand-edited STATE and task files:
// start = todo → doing@date.tag (task file, STATE row) and the task taken for this session;
// done = done@date, archive into tasks/done/, STATE row out, next updated, one log line.
// The model still decides acceptance checks and result — written by hand, or handed to done
// (--accept-all, --result-file); the caller commits the working tree unless done is given --commit.
// What other sessions coordinate on — who holds the task, the finished task waiting to land, the
// log — goes to the coordination branch (src/vibe-coord.mjs); a target without Git keeps it in STATE.
import { reserveTaskIds } from './vibe-plan.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readTaskBoard } from './task-board.mjs'
import { inspectWorkspace, git } from './workspace.mjs'
import { sections, openChecks, resultLines, yymmdd, SESSION_TAG, TASK_ID, EXIT_LINE } from './spec-format.mjs'
import { activeRows, upsertActive, taskRow, setTaskSt, closeTasks, updateTaskNext } from './state-doc.mjs'
import { withSt, withResultLine, archiveTaskFile } from './task-doc.mjs'
import { inboxEntries, readSessions, ClaimError } from './coord-doc.mjs'
import { vibeSession } from './vibe.mjs'
import { claimSession, recordTaskDone, coordView, isDelegated, assertSessionTag } from './vibe-coord.mjs'
import { SkillPackageError } from './errors.mjs'
import { assertImplementationWorkspace as assertTaskWorkspace } from './session-workspace.mjs'
import { processAlive } from './loop-control.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const STATE = 'spec/STATE.md'
const NEXT_LIMIT = 3
// result lines still holding the template text (`at` is fine when --at replaces it).
const UNFILLED = /^- (outcome|at|verified|limits): <[^>]*>$/

// The work mode of a checkout (single | group | worker | reviewer), read only when every other sign says start conversation.
const checkoutWork = async (options) => (await import('./work-groups.mjs')).inspectWork(options)
// The spec lint of a target, read only by a close that commits (--commit).
const specLint = async (options) => (await import('./spec-lint.mjs')).lintSpec(options)

export async function vibeTask(options = {}, { now = () => new Date(), coord, assertImplementationWorkspace = assertTaskWorkspace, env = process.env, inspectWork = checkoutWork, lint = specLint } = {}) {
  if (options.step === 'reserve') return reserveTaskIds(options)
  if (!['start', 'done'].includes(options.step) || !TASK_ID.test(options.task ?? '')) fail('vibe task start T### --tag <tag> | vibe task done T### --tag <tag> [--at <sha>] [--accept-all] [--result-file <path>] [--commit <message>] [--force-other] | vibe task reserve --tag <tag> [--count n]')
  const inspection = await inspectWorkspace({ targetRoot: options.targetRoot })
  if (options.step === 'start') await assertImplementationWorkspace({ ...options, workspace: inspection })
  const board = await readTaskBoard({ targetRoot: options.targetRoot, inspection })
  const root = board.root
  const state = await readFile(path.join(root, STATE), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') fail('spec/STATE.md가 없습니다.')
    throw error
  })
  const context = { options, board, root, state, id: options.task, date: yymmdd(now()), injected: { coord: { now, ...coord } },
    coordination: await coordinationOf(options, inspection), lint }
  if (options.step === 'start' && await startConversation(options, inspection, context.coordination, env, inspectWork)) fail('시작 대화는 태스크를 직접 시작하지 않습니다. 구현은 호스트(vibe loop)가 띄우는 단위 세션에 맡기세요.',
    [`vibe loop --tag ${options.tag} --json (새 단위 세션이 태스크를 구현하고 닫습니다. 이 태스크만 맡기려면 --tasks ${options.task})`, '경량 경로(작은 버그·문구·스타일 수정)는 태스크 없이 진행하므로 vibe task start가 필요 없습니다'])
  return options.step === 'start' ? start(context) : done(context)
}

// The conversation that opened a start session (the marker `vibe session open --kind start` left in
// this checkout's Git directory) judges and delegates: a task starts there only inside a unit session.
// True only when every sign agrees — in doubt the start goes through:
//   the marker is kind start and names this tag (a work group's integration and attempt worktrees
//   carry a marker of their own tag; a checkout without one is a plain interactive session)
//   this is not a unit session (GUSTA_VIBE_UNIT=1, or this tag's loop host is alive — a unit of a tool
//   that drops the environment) and not a work-group worker's checkout
//   `vibe loop` can run here: the refusal points to it, and it refuses a checkout whose work mode is
//   not single (the same test as its own guard). A work group adopted in this session worktree keeps
//   the mode `group`, so what that group leaves to its owner session still starts here.
// `vibe task done` is never refused: closing is not implementing.
async function startConversation(options, inspection, coordination, env, inspectWork) {
  if (env.GUSTA_VIBE_UNIT === '1' || coordination.skipped === 'worker-checkout' || !inspection.git?.gitDir || !coordination.session?.runtime) return false
  const read = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null)
  const marker = await read(path.join(inspection.git.gitDir, 'gusta-session.json'))
  if (marker?.kind !== 'start' || marker.tag !== options.tag) return false
  const loop = await read(path.join(coordination.session.runtime, 'loops', options.tag, 'loop.json'))
  if (loop?.running && processAlive(loop.pid)) return false
  return (await inspectWork({ targetRoot: options.targetRoot })).mode === 'single'
}

// The coordination side of this checkout: { session }, or why there is none — no Git (STATE keeps
// the sections), a work-group worker's checkout, or settings that cannot be read. The task
// lifecycle never waits on it. A repository without a commit yet has it like any other.
async function coordinationOf(options, inspection) {
  if (!inspection.git) return { skipped: 'no-git' }
  try {
    const session = await vibeSession({ targetRoot: options.targetRoot, inspection }, { unborn: true })
    return await isDelegated(session) ? { skipped: 'worker-checkout' } : { session }
  } catch (error) {
    if (!(error instanceof SkillPackageError)) throw error
    return { error: error.message }
  }
}
// Coordination must not stop a task's own files from being written: its failure is reported in
// the result. A refused claim is not a failure — it is the answer, and goes to the caller.
const reported = (write) => write.catch((error) => {
  if (error instanceof ClaimError) throw error
  return { error: error.message }
})

async function start({ options, board, root, state, id, date, injected, coordination }) {
  const { tag } = options
  if (!SESSION_TAG.test(tag ?? '')) fail('--tag에는 영숫자 2-8자의 세션 tag가 필요합니다.')
  assertSessionTag(tag)
  const task = board.tasks.find((entry) => entry.id === id)
  if (!task) fail(board.doneIds.includes(id) ? '이미 완료된 태스크입니다.' : 'tasks/에 그 태스크 파일이 없습니다.', [id])
  const row = taskRow(state, id)
  if (!row) fail('STATE tasks 표에 그 태스크 행이 없습니다.', [id])
  // A claim (vibe claim) may already hold the row; it keeps its date.
  const own = (st) => new RegExp(`^doing@\\d{6}\\.${tag}$`).test(st ?? '')
  const mine = [row.st, task.st].find(own)
  if (![task.st, row.st].every((st) => st === 'todo' || own(st))) fail('todo가 아니거나 다른 세션이 선점한 태스크입니다.', [id, `file ${task.st}`, `STATE ${row.st}`])
  if (task.waitingOn.length) fail('끝나지 않은 dep이 있습니다.', task.waitingOn)
  const st = mine ?? `doing@${date}.${tag}`
  // The session takes the task on the coordination branch first — registered again if its row is
  // gone (never skipped: another worktree would start the same task). Refused there (another live
  // session holds it, or its finished copy waits to land), nothing is written here.
  const { session } = coordination
  const claim = session ? await reported(claimSession(session, { tag, task: id }, { check: false, injected })) : coordination
  const files = []
  if (task.st !== st) {
    await writeFile(path.join(root, task.file), withSt(await readFile(path.join(root, task.file), 'utf8'), st))
    files.push(task.file)
  }
  let text = row.st === st ? state : setTaskSt(state, id, st)
  // Without Git the session's row is STATE's.
  const presence = session ? null : activeRows(text).find((entry) => entry.tag === tag)
  if (presence && presence.doing !== id) text = upsertActive(text, { ...presence, doing: id })
  if (text !== state) {
    await writeFile(path.join(root, STATE), text)
    files.push(STATE)
  }
  return { schemaVersion: 1, task: id, st, changed: files.length > 0, files, ...(coordination.skipped === 'no-git' ? {} : { coordination: claim.coordination ?? claim }) }
}

async function done({ options, board, root, state, id, date, injected, coordination, lint }) {
  const task = board.tasks.find((entry) => entry.id === id)
  if (!task) {
    if (board.doneIds.includes(id) && !taskRow(state, id)) return { schemaVersion: 1, task: id, st: 'done', changed: false, files: [] }
    fail('tasks/에 그 태스크 파일이 없습니다.', [id])
  }
  if (!task.st?.startsWith('doing@')) fail('doing 태스크만 완료합니다 — 먼저 vibe task start.', [id, task.st])
  // Another session's task closes only on the user's instruction.
  if (!options.forceOther) {
    if (!SESSION_TAG.test(options.tag ?? '')) fail('--tag에는 선점한 세션 tag가 필요합니다.')
    if (task.st.split('.')[1] !== options.tag) fail('다른 세션이 선점한 태스크입니다 — 사용자가 지시했을 때만 --force-other.', [id, task.st])
  }
  if (!taskRow(state, id)) fail('STATE tasks 표에 그 태스크 행이 없습니다.', [id])
  if (options.commit !== undefined && !String(options.commit).trim()) fail('--commit에는 커밋 메시지가 필요합니다.')
  let content = await readFile(path.join(root, task.file), 'utf8')
  // The caller's checks and result lines, judged below like hand-written ones.
  if (options.acceptAll) content = acceptAll(content)
  if (options.resultFile !== undefined) content = withResultLines(content, await readFile(path.resolve(options.resultFile), 'utf8')
    .catch((error) => fail('--result-file을 읽지 못했습니다.', [options.resultFile, error.code ?? error.message])), options.at)
  // The result is judged as the model wrote it: the `at` line --at writes proves nothing.
  const filled = resultLines(content).filter((line) => !line.startsWith('- at:'))
  const unfilled = (sections(content).get('result') ?? []).map((line) => line.trim()).filter((line) => UNFILLED.test(line) && !(options.at !== undefined && line.startsWith('- at:')))
  const problems = [...openChecks(content).map((line) => `acceptance ${line}`), ...(filled.length ? [] : ['result: empty']), ...unfilled.map((line) => `result ${line}`)]
  if (problems.length) fail('acceptance를 모두 체크하고 result를 채운 뒤 다시 실행하세요.', problems)
  const { session } = coordination
  // The inbox as this clone has it (nothing is fetched): the branch's, with STATE's old section merged in.
  const inbox = session ? (await reported(coordView(session, { fetch: false, injected }))).doc?.inbox : null
  const parked = new Set(inboxEntries(inbox ?? readSessions(state).inbox).filter((entry) => entry.kind === 'parked').flatMap((entry) => entry.refs))
  const at = options.at === undefined ? undefined : await commitOf(root, options.at)
  if (at !== undefined) content = withResultLine(content, 'at', at)
  const archived = await archiveTaskFile(root, task.file, withSt(content, `done@${date}`))
  const runnable = board.tasks.filter((entry) => entry.id !== id && entry.st === 'todo' && !parked.has(entry.id)
    && entry.waitingOn.every((dep) => dep === id)).map((entry) => entry.id)
  const remaining = board.tasks.length - 1
  const next = (lines) => {
    const lead = runnable.length ? `- gusta-implement-task ${runnable.slice(0, NEXT_LIMIT).join(' ')}` : remaining ? '- no runnable task: resolve blocked, parked or deps' : null
    const result = updateTaskNext(lines, [id], lead ? [lead] : [])
    return result.some((line) => line.trim()) ? result : ['- no runnable task: plan next with gusta-sketch']
  }
  const log = `- ${date} ${id} done`
  const closed = closeTasks(state, [id], { ...(session ? {} : { log }), next })
  await writeFile(path.join(root, STATE), closed.text)
  // The finished task waits in unlanded until vibe push lands it; whoever closed it is its tag.
  const tag = SESSION_TAG.test(options.tag ?? '') ? options.tag : task.st.split('.')[1]
  const recorded = !session ? coordination : !SESSION_TAG.test(tag ?? '') ? { skipped: 'no-tag' }
    : await reported(recordTaskDone(session, { tag, task: id, commit: at && at !== '-' ? at.slice(0, 12) : undefined, log }, injected))
  const result = { schemaVersion: 1, task: id, st: `done@${date}`, changed: true, files: [task.file, archived, STATE], runnable, next: sections(closed.text).get('next').filter((line) => line.startsWith('- ')),
    ...(coordination.skipped === 'no-git' ? {} : { coordination: recorded }) }
  return options.commit === undefined ? result : { ...result, ...await commitClose(root, result.files, options.commit, lint) }
}

// --accept-all: every open box the close would refuse becomes [v] — the caller's statement that each
// acceptance item is met. An explore task's unchecked exit line is not owed (openChecks) and stays open.
function acceptAll(content) {
  let inside = false
  return content.split('\n').map((line) => {
    if (/^##\s/.test(line)) inside = /^##\s+acceptance\s*$/.test(line)
    const item = line.trim()
    return inside && item.startsWith('- [ ]') && !EXIT_LINE.test(item) ? line.replace('- [ ]', '- [v]') : line
  }).join('\n')
}

// --result-file: the caller's result lines. The file's first line of each key replaces the task's own
// (a key ## result lacks is added); every other line is ignored, and `- at:` stays --at's.
// A task without ## result is given none: the close refuses it as it always did.
const RESULT_FILE_KEYS = ['outcome', 'verified', 'limits', 'agent-acceptance']
function withResultLines(content, text, at) {
  if (!sections(content).has('result')) return content
  const lines = text.split(/\r?\n/).map((line) => line.trim())
  return RESULT_FILE_KEYS.reduce((written, key) => {
    const line = lines.find((entry) => entry.startsWith(`- ${key}:`))
    const next = line === undefined ? written : withResultLine(written, key, line.slice(key.length + 3).trim())
    // The line --at writes later holds its FORMAT place, after outcome, in a result that has none yet.
    return key === 'outcome' && at !== undefined ? withResultLine(next, 'at', '-') : next
  }, content)
}

// --commit: one commit holding exactly the files the close wrote, then the target's spec lint.
// The moved task file is named only where Git has it: one never added has nothing to stage, one never
// committed nothing to commit. A failed commit leaves the close on disk for the caller to commit.
const LINT_LINES = 5
async function commitClose(root, files, message, lint) {
  const [moved, ...written] = files
  try {
    await git(root, ['rm', '--quiet', '--cached', '--ignore-unmatch', '--', moved])
    await git(root, ['add', '--', ...written])
    const paths = (await git(root, ['diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...files])).split('\0').filter(Boolean)
    await git(root, ['commit', '--quiet', '--only', '-m', message, '--', ...paths])
  } catch (error) {
    fail('마감 커밋을 만들지 못했습니다 — 태스크는 닫혔으니 원인을 고친 뒤 이 파일들만 직접 커밋하세요.', [...files, String(error.stderr || error.message).trim().slice(-400)])
  }
  const commit = (await git(root, ['rev-parse', 'HEAD'])).trim()
  const { ok, errors } = await lint({ targetRoot: root })
  return { commit, lint: { ok, errors: errors.length, ...(ok ? {} : { lines: errors.slice(0, LINT_LINES) }) } }
}

// `--at` takes a SHA, `-` or any ref this checkout resolves.
async function commitOf(root, at) {
  if (at === '-' || /^[0-9a-f]{7,64}$/.test(at)) return at
  const resolved = await git(root, ['rev-parse', '--verify', '--quiet', `${at}^{commit}`], [1]).catch(() => null)
  if (!resolved?.trim()) fail('--at은 커밋 SHA, - 또는 이 checkout의 ref입니다.', [at])
  return resolved.trim()
}
