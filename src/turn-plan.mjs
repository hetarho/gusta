// `gusta vibe turn-plan`: the coordinator of a Chat turn gives its plan, and the CLI counts the finished steps
// (ARCH-8). The plan is a file in the turn's directory, which `watchTurn` in src/chat-progress.mjs reads.
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { PLAN_STEPS, STEP_TASKS, STEP_TITLE, validStepTitle, validTask } from './chat-frames.mjs'
import { PLAN_FILE, TURN_FILE_LIMIT, keep, planRecord, planSnapshot, readIntegrated, readTurnFile, turnDirectory } from './chat-progress.mjs'
import { SkillPackageError } from './errors.mjs'
import { quoteFields, quoteLine } from './spec-format.mjs'
import { inspectWorkspace } from './workspace.mjs'

const USAGE = "vibe turn-plan --step '<제목>[=T001,T002]' (단계마다 한 번) | --finish <단계 번호>"

// `title=T001,T002`, split at the last `=`. A value without one is a step without tasks.
function parseStep(value) {
  const at = value.lastIndexOf('=')
  const title = (at < 0 ? value : value.slice(0, at)).trim()
  const list = at < 0 ? '' : value.slice(at + 1).trim()
  const tasks = list ? [...new Set(list.split(',').map(id => id.trim()))] : []
  if (!tasks.every(validTask)) throw new SkillPackageError(`마지막 = 뒤는 쉼표로 나눈 태스크 ID 목록이어야 합니다: ${value}`)
  if (!validStepTitle(title)) throw new SkillPackageError(`단계 제목은 1~${STEP_TITLE}자의 한 줄이어야 합니다: ${value}`)
  if (tasks.length > STEP_TASKS) throw new SkillPackageError(`한 단계의 태스크는 ${STEP_TASKS}개까지입니다: ${title}`)
  return { title, tasks }
}

function parsePlan(values) {
  if (values.length < 2 || values.length > PLAN_STEPS) throw new SkillPackageError(`계획은 2~${PLAN_STEPS}단계입니다.`)
  const steps = values.map(parseStep), named = steps.flatMap(step => step.tasks)
  const twice = named.find((id, index) => named.indexOf(id) !== index)
  if (twice) throw new SkillPackageError(`태스크는 한 단계에만 속합니다: ${twice}`)
  return steps
}

// The named tasks whose archive in this checkout says done. One that cannot be read counts as not finished.
async function archived(targetRoot, ids) {
  if (!ids.length) return []
  try {
    const workspace = await inspectWorkspace({ targetRoot })
    const directory = path.join(workspace.git?.root ?? workspace.targetRoot, 'spec/tasks/done')
    const names = await readdir(directory)
    const done = await Promise.all(ids.map(async id => {
      const name = names.find(file => file.startsWith(id + '.') && file.endsWith('.md'))
      if (!name) return false
      const content = await readFile(path.join(directory, name), 'utf8').catch(() => '')
      return Boolean(quoteFields(quoteLine(content) ?? '').get('st')?.startsWith('done@'))
    }))
    return ids.filter((_, index) => done[index])
  } catch { return [] }
}

async function give(directory, values, targetRoot) {
  const steps = parsePlan(values), tasks = steps.map(step => step.tasks)
  const record = { steps: steps.map(step => step.title), tasks, finished: [], integrated: await archived(targetRoot, tasks.flat()) }
  // Room for every finish the plan can still take, so that none passes the limit later.
  const full = { ...record, finished: tasks.flatMap((list, index) => list.length ? [] : [index + 1]) }
  if (Buffer.byteLength(JSON.stringify(full)) > TURN_FILE_LIMIT) {
    throw new SkillPackageError(`계획이 ${TURN_FILE_LIMIT}바이트를 넘습니다. 단계 제목을 줄이거나 태스크를 덜 적으세요.`)
  }
  return record
}

async function finish(directory, value) {
  if (!/^[1-9]\d*$/.test(value)) throw new SkillPackageError(`--finish는 1부터 세는 단계 번호입니다: ${value}`)
  const record = planRecord(await readTurnFile(path.join(directory, PLAN_FILE)))
  if (!record) throw new SkillPackageError('이 턴에는 계획이 없습니다. 먼저 --step으로 계획을 주세요.')
  const number = Number(value)
  if (number > record.steps.length) throw new SkillPackageError(`${number}번 단계가 없습니다. 계획은 ${record.steps.length}단계입니다.`)
  const integrated = await readIntegrated(directory, await readdir(directory))
  const { completed } = planSnapshot(record, integrated)
  if (number <= completed) return record
  if (record.tasks[number - 1].length) throw new SkillPackageError(`${number}번 단계는 태스크를 담고 있습니다. 태스크가 모두 통합되면 CLI가 끝냅니다.`)
  if (number > completed + 1) throw new SkillPackageError(`${number}번 앞의 ${completed + 1}번 단계가 끝나지 않았습니다.`)
  return { ...record, finished: [...new Set([...record.finished, number])] }
}

// Outside a turn and in a delegated session there is no plan to write: the command does nothing and succeeds.
export async function vibeTurnPlan({ step, finish: number, targetRoot } = {}, env = process.env) {
  const hidden = { schemaVersion: 1, ok: true, shown: false }
  const directory = turnDirectory(env)
  if (!directory || env.GUSTA_CHAT_TASK) return hidden
  if (Boolean(step) === (number !== undefined)) throw new SkillPackageError(USAGE)
  const record = step ? await give(directory, step, targetRoot) : await finish(directory, number)
  if (!await keep(directory, PLAN_FILE, record)) return hidden
  const plan = planSnapshot(record, await readIntegrated(directory, await readdir(directory)))
  return { schemaVersion: 1, ok: true, shown: true, plan }
}
