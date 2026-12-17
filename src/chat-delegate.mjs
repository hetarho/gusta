import { createHash } from 'node:crypto'
import { planUnits } from './task-graph.mjs'
import { activeAttempt, approvedTasks, unitTasks } from './work-policy.mjs'
import { coveredTasks } from './work-monitor.mjs'
import { SkillPackageError } from './errors.mjs'

// Resolve against the same commit as the preview. Recompute before creating
// anything so a new prerequisite or a competing claim invalidates approval.
export function delegatedScope(board, state, requested, t) {
  const ids = approvedTasks(requested)
  const fail = message => { throw new SkillPackageError(message) }
  if (!board.ok || board.warnings.length) fail(t('Resolve the board issues first. See /monitor.', '먼저 /monitor에서 작업 목록의 문제를 해결하세요.'))
  const units = planUnits(board.tasks, board.doneIds)
  const byTask = new Map(units.flatMap(unit => unit.ids.map(id => [id, unit])))
  const covered = coveredTasks(state)
  for (const entry of Object.values(state.attempts).filter(activeAttempt)) {
    for (const id of unitTasks(entry)) covered.set(id, { work: entry.group })
  }
  const selected = new Set()
  const queue = [...ids]
  for (const id of queue) {
    const unit = byTask.get(id)
    if (!unit) fail(id + t(' is not an active committed task. See /board.', '은 커밋된 활성 태스크가 아닙니다. /board에서 확인하세요.'))
    if (selected.has(unit)) continue
    for (const task of unit.tasks) {
      const owner = covered.get(task.id)
      if (owner) fail(task.id + t(' already belongs to an implementation plan. See /monitor ', '은 이미 실행 계획에 포함됩니다. 확인 명령은 /monitor ') + owner.work)
      if (task.st !== 'todo' || unit.mainSession) fail(task.id + t(' needs attention from the coordinator first. See /monitor.', '은 조정자가 먼저 처리해야 합니다. /monitor에서 확인하세요.'))
    }
    selected.add(unit)
    queue.push(...unit.waitingOn)
  }
  const tasks = units.filter(unit => selected.has(unit)).flatMap(unit => unit.ids)
  const hash = createHash('sha256').update(JSON.stringify([board.commit, tasks])).digest('hex').slice(0, 8)
  const work = 'plan-' + tasks[0].slice(0, 16).toLowerCase() + '-' + hash
  const added = tasks.filter(id => !ids.includes(id))
  return { work, tasks, added, workers: Math.min(4, selected.size) }
}
