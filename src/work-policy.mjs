import { SkillPackageError } from './errors.mjs'
import { byId } from './task-graph.mjs'
import { TASK_ID } from './spec-format.mjs'

export function approvedTasks(value) {
  const ids = typeof value === 'string' ? value.trim().split(/\s+/) : value
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !TASK_ID.test(id)) || new Set(ids).size !== ids.length) throw new SkillPackageError('tasks: 중복 없는 태스크 ID 목록이 필요합니다.')
  return [...ids]
}

export function scopedBoard(board, group) {
  if (group.taskScope === undefined) return board
  const ids = new Set(approvedTasks(group.taskScope))
  const known = new Set([...board.tasks.map((task) => task.id), ...board.doneIds])
  const missing = [...ids].filter((id) => !known.has(id))
  if (missing.length) throw new SkillPackageError('승인 범위의 태스크가 없습니다.', missing)
  const lanes = new Set(board.tasks.filter((task) => ids.has(task.id) && task.lane).map((task) => task.lane))
  if (board.tasks.some((task) => lanes.has(task.lane) && !ids.has(task.id))) throw new SkillPackageError('같은 lane의 태스크는 함께 승인 범위에 포함해야 합니다.')
  return { ...board, tasks: board.tasks.filter((task) => ids.has(task.id)),
    excludedTasks: [...new Set([...(board.excludedTasks ?? []), ...board.tasks.filter((task) => !ids.has(task.id)).map((task) => task.id)])] }
}

// A restored worktree can be managed locally even when its branch was supplied by a user.
export const unitBranch = (group, lane, task, id) => `${lane ? 'lane' : 'task'}/${group}/${lane ?? task}-${id.slice(0, 8)}`
export const activeAttempt = (attempt) => !['released', 'failed', 'integrated'].includes(attempt.status)
export const workerBusy = (attempt) => ['preparing', 'doing', 'committing', 'verifying'].includes(attempt.status)
export const pendingReview = (attempt) => ['ready', 'reviewing', 'approved', 'integrating'].includes(attempt.status)

export function workLimits(options = {}) {
  const limits = {}
  for (const [key, fallback] of [['workers', 4], ['reviewers', 1], ['maxPending', 8]]) {
    const value = Number(options[key] ?? fallback)
    if (!Number.isSafeInteger(value) || value < 1 || value > 100) throw new SkillPackageError(`${key}: 1~100 사이 정수가 필요합니다.`)
    limits[key] = value
  }
  return limits
}

export function invalidateReview(attempt, reason) {
  if (attempt.review) {
    attempt.reviewHistory = [...(attempt.reviewHistory ?? []), { ...attempt.review, invalidatedAt: new Date().toISOString(), invalidationReason: reason }]
    delete attempt.review
  }
}

// Paths are repo-relative literals, not shell globs. Directory prefixes overlap.
export function touchesErrors(value) {
  if (!value || value === '-') return []
  return value.split(/\s+/).filter((item) => item.startsWith('/') || item.includes('\\') || /[*?\[\]:]/.test(item) || item.split('/').some((part, i, all) => part === '..' || part === '.' || (!part && i !== all.length - 1)))
}
// A path counts as a test by its place or name, never by what it runs (review policy, task size).
const TEST_FILE = [/(^|\/)(tests?|__tests__|e2e|spec)\//, /\.(test|spec)\.[cm]?[jt]sx?$/, /_test\.(go|py|dart|rb)$/, /(^|\/)test_[^/]+\.py$/]
export const isTestPath = (file) => TEST_FILE.some((pattern) => pattern.test(file))

// One task should fit one fresh session with room to spare (gusta-create-task 3): its full brief
// stays near 40k chars and it touches at most 5 non-test paths. Advisory — planning splits over it.
export const TASK_BUDGET = { briefChars: 40000, touches: 5 }
// over[] names only what splitting the task can shrink: its own text and the decisions it pulls in
// directly (taskChars). Shared rules, reference chains and referrers count as contextChars.
export function taskBudget({ briefChars, taskChars = briefChars, touches = [] }) {
  const code = touches.filter((item) => !isTestPath(item)).length
  const over = [...(taskChars > TASK_BUDGET.briefChars ? ['briefChars'] : []), ...(code > TASK_BUDGET.touches ? ['touches'] : [])]
  return { briefChars, taskChars, contextChars: briefChars - taskChars, touches: code, limits: { ...TASK_BUDGET }, over }
}
export function overlaps(left = [], right = []) {
  return left.some((a) => right.some((b) => {
    a = a.replace(/\/$/, ''); b = b.replace(/\/$/, '')
    return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  }))
}
// Attempts created before lanes carry only taskId.
export const unitTasks = (attempt) => attempt.tasks ?? [attempt.taskId]

// Those of ids a board holds as done, with no open file: a merge brought in the archive another
// device made (ARCH-28). A live unit with one can only be released.
export const archivedTasks = (board, ids) => ids.filter((id) => board.doneIds.includes(id) && !board.tasks.some((task) => task.id === id))

// Units that unlock the most outside work go first, then the oldest task ID.
export function rankedUnits(units, tasks) {
  const dependents = new Map()
  for (const { id, deps } of tasks) {
    for (const dep of deps) {
      if (!dependents.has(dep)) dependents.set(dep, [])
      dependents.get(dep).push(id)
    }
  }
  const unlocks = (ids) => {
    const seen = new Set(ids)
    const own = seen.size
    // Set iteration also visits newly added IDs, once per reachable task.
    for (const id of seen) {
      for (const next of dependents.get(id) ?? []) seen.add(next)
    }
    return seen.size - own
  }
  return units.map((unit) => ({ ...unit, unlocks: unlocks(unit.ids) }))
    .sort((a, b) => b.unlocks - a.unlocks || byId(a.ids[0], b.ids[0]))
}

// A work-group worker's or reviewer's checkout, by the runtime record: an attempt still open
// there, or a review that ran there. `state` is readRuntime's.
export const delegatedCheckout = (state, root) => Object.values(state.attempts).some((entry) =>
  (entry.workspace === root && !entry.cleanedAt) || [entry.review, ...(entry.reviewHistory ?? [])].some((review) => review?.workspace === root))
