import { workMonitor, monitorText, runOutcome, verificationText } from './work-monitor.mjs'
import { conversationGuard } from './secret-guard.mjs'
import { SkillPackageError } from './errors.mjs'
import { inspectProviders } from './work-providers.mjs'
import { workStatus, workBoard, updateWork, decisionKey } from './work-groups.mjs'
import { workRun, workRunStatus } from './work-runner.mjs'
import { readTaskBoard } from './task-board.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { branchPlan, readSettings } from './settings.mjs'
import { translator } from './ui-language.mjs'

const actions = ['agents', 'board', 'status', 'monitor', 'stop', 'reply']
const groupRequired = ['stop', 'reply']

const fail = message => { throw new SkillPackageError(message) }
// Chat commands show local state, stop a run or answer a running worker's question.
// The coordinator session starts and runs work itself through the GUSTA skill.
export function localAction(input, { language } = {}) {
  const t = translator(language)
  const [command, ...args] = input.trim().split(/\s+/)
  const action = command.slice(1)
  const [work] = args
  if (action === 'agents' && !args.length) return { action }
  if (action === 'monitor' && args.length <= 2) return { action, work, task: args[1] }
  if (['board', 'status', 'stop'].includes(action) && args.length <= 1) return { action, work }
  if (action === 'reply') {
    const match = input.trim().match(/^\/reply\s+(\S+)\s+(T\d+)\s+([\s\S]+)$/)
    if (!match) fail(t('Use /reply <plan> <task> <answer>.', '/reply <계획> <태스크> <답변> 형식으로 입력하세요.'))
    return { action, work: match[1], task: match[2], note: match[3].trim() }
  }
  fail(t('Check the command and arguments. See /help.', '명령과 인자를 확인하세요. /help로 사용법을 볼 수 있습니다.'))
}

const column = value => String(value ?? '').replace(/\s+/gu, ' ').trim()
const slots = entries => entries.map(s => `${s.role ?? 'scout'} #${s.slot}  ${s.provider === 'route' ? 'auto' : s.provider}${s.model ? ' · ' + s.model : ''}`)
const stateLine = (s, t) => `${s.work}  ${s.state}${s.outcome ? ' · ' + runOutcome(s.outcome, t) : ''}`
const preview = (lines, execute, binding) => ({ preview: lines.join('\n'), execute, binding })
function publicationLine(settings, t) {
  const policy = branchPlan(settings)
  return t('Remote backup  ', '원격 작업 사본  ') + (policy.sessionPush ? t('on', '켜짐') : t('off', '꺼짐')) + t(' · Coordination log ', ' · 조정 기록 ') + (policy.coordPush ? t('on', '켜짐') : t('off', '꺼짐'))
}

// Only construct options here. A model never supplies a shell command,
// environment, adapter, filesystem root, launch flag, or permission mode.
export async function prepareAction(intent, { root, project = root, guarded, env, language }) {
  const { action, work } = intent
  const t = translator(language)
  const rows = items => items.length ? items.join('\n') : t('No items to show.', '표시할 항목이 없습니다.')
  if (!actions.includes(action)) fail(t('Unsupported action.', '실행할 수 없는 요청입니다.'))
  if ((groupRequired.includes(action) || work) && (!work || work.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work))) fail(t('Use a plan name with lowercase letters, digits and hyphens.', '실행 계획 이름을 확인하세요.'))
  const target = { targetRoot: root }
  const group = { ...target, work: work || undefined }

  if (action === 'agents') {
    const cli = await inspectProviders({ ...target, env })
    return { result: rows(cli.providers.map(s => `${s.provider}  ${s.compatible ? t('available', '사용 가능') : t('check installation and compatibility', '설치·호환성 확인 필요')}`)) }
  }
  if (action === 'monitor') return { result: monitorText(await workMonitor({ ...group, task: intent.task }), language) }
  if (action === 'board') {
    const inspection = work ? null : await inspectWorkspace(target)
    const board = work ? await workBoard(group) : await readTaskBoard({ ...target, inspection, ref: inspection.git?.head })
    return { result: rows([
      `${work || board.commit?.slice(0, 12) || t('Current workspace', '현재 작업 공간')}  ${t('Tasks', '태스크')} ${board.tasks.length} · ${t('Done', '완료')} ${board.doneIds.length}`,
      ...board.tasks.map(item => `${item.id}  ${item.runtimeStatus ?? item.st}  ${column(item.title)}${item.waitingOn.length ? t(' · waiting on ', ' · 대기 ') + item.waitingOn.join(', ') : ''}`),
      ...board.errors.map(e => t('Error  ', '오류  ') + column(e)), ...board.warnings.map(e => t('Warning  ', '경고  ') + column(e)),
      ...(!work && board.commit && board.tasks.length ? [t('Ask your coordinator in chat to implement tasks.', '구현은 대화에서 조정자에게 요청하세요.')] : []),
    ]) }
  }
  if (action === 'status' && !work) {
    const state = await workStatus(target)
    return { result: rows([...state.groups.map(g => `${g.id}  ${g.status}`),
      ...state.attempts.map(a => `  ${a.group} · ${a.taskId}  ${a.status}  ${a.dispatch?.provider ?? ''}`)]) }
  }
  if (action === 'status' || action === 'stop') {
    const status = await workRunStatus(group)
    if (action === 'status') {
      const monitor = await workMonitor(group)
      const gate = monitor.finalCheck
      return { result: rows([stateLine(status, t),
        ...status.dispatches.map(d => `${d.taskId}  ${slots([d])[0]} · ${d.status}`),
        ...(status.next ? [status.next] : []),
        ...(status.result ? [t(`Assignments ${status.result.dispatched ?? '-'} · Failures ${status.result.failures ?? '-'} · Remaining ${status.result.remaining ?? '-'}`, `실행 ${status.result.dispatched ?? '-'} · 실패 ${status.result.failures ?? '-'} · 남음 ${status.result.remaining ?? '-'}`)] : []),
        ...(gate ? [verificationText(gate, t)] : []),
        ...monitor.errors,
        ...(monitor.tasks.length || (gate && gate.state !== 'passed') ? ['/monitor ' + work] : []),
      ]) }
    }
    if (!status.running) fail(t('No active run to stop.', '중단할 실행기가 없습니다.'))
    return preview([t(`Stop run  ${work}`, `실행 중단  ${work}`), t(`Run ID  ${status.runId}`, `실행 ID  ${status.runId}`)], async () => {
      await workRun({ ...group, stop: true, expectedRunId: status.runId })
      return t(`Requested a stop for ${work}. Check /status ${work}.`, `${work}에 중단을 요청했습니다. /status ${work}로 종료 여부를 확인하세요.`)
    })
  }
  // reply
  const publication = publicationLine((await readSettings({ root })).values, t)
  const board = await workBoard(group)
  const attempt = board.attempts.find(a => a.taskId === intent.task && decisionKey(a))
  if (!attempt) fail(t('No open question, or an answer is already queued.', '답변을 기다리는 질문이 없거나 전달 대기 중인 지시가 있습니다.'))
  const expectedDecision = decisionKey(attempt)
  if (intent.expectedDecision && intent.expectedDecision !== expectedDecision) fail(t('The question changed. Review it again.', '질문이 변경됐습니다. 다시 확인해 주세요.'))
  const { question, options, recommendation, at } = attempt.decision
  const guard = await conversationGuard({ root, project, guarded, env })
  guard(intent.note)
  guard(JSON.stringify(attempt.decision))
  return preview([t(`Respond to a worker  ${work} · ${intent.task} · ${at}`, `결정 답변  ${work} · ${intent.task} · ${at}`), t(`Question  ${JSON.stringify(question)}`, `질문  ${JSON.stringify(question)}`),
    t(`Options  ${JSON.stringify(options)}`, `선택지  ${JSON.stringify(options)}`), t(`Recommendation  ${JSON.stringify(recommendation)}`, `추천  ${JSON.stringify(recommendation)}`), t(`Your answer  ${JSON.stringify(intent.note)}`, `내 답변  ${JSON.stringify(intent.note)}`),
    t('This answer goes to the next worker and into plan history. Commit planning changes first.', '다음 워커에게 전달하고 작업 기록에 저장합니다. 기획 변경은 먼저 커밋하세요.'), publication,
    t(`Plan  ${board.commit.slice(0, 12)} · Request ${expectedDecision.slice(0, 10)}`, `기획  ${board.commit.slice(0, 12)} · 요청 ${expectedDecision.slice(0, 10)}`)], async () => {
    await updateWork({ ...target, attempt: attempt.id, status: 'doing', note: intent.note, expectedDecision })
    return t(`Answer saved for the next worker on ${intent.task}. Check /monitor ${work}. If the run stopped, ask your coordinator to resume ${work}.`, `${intent.task} 답변 저장 완료 · 다음 배정 때 전달합니다. /monitor ${work} 로 확인하고, 실행기가 멈췄다면 조정자에게 ${work} 재개를 요청하세요.`)
  }, board.commit + ':' + expectedDecision)
}
