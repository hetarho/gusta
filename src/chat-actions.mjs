import { workMonitor, monitorText, checkChoices, coveredTasks, runOutcome, verificationText } from './work-monitor.mjs'
import { agentGuard } from './structured-agent.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS, CHAT_TOOLS, validChatModel } from './providers.mjs'
import { requireGoogle } from './google.mjs'
import { inspectProviders, optionalProviders } from './work-providers.mjs'
import { prepareFollowup, scoutResult } from './scout-round.mjs'
import { workScout } from './work-scout.mjs'
import { workStatus, workBoard, startWork, updateWork, decisionKey, configureWork } from './work-groups.mjs'
import { workRun, workRunStatus } from './work-runner.mjs'
import { approvedTasks, scopedBoard } from './work-policy.mjs'
import { readTaskBoard } from './task-board.mjs'
import { readRuntime, runtimeRoot } from './work-runtime.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { readVerification } from './vibe-brief.mjs'
import { launchKey } from './work-launch.mjs'
import { branchPlan, readSettings } from './settings.mjs'
import { translator } from './ui-language.mjs'
import { delegatedScope } from './chat-delegate.mjs'
import { commitSource } from './spec-context.mjs'

const tools = [...AGENT_TOOLS, ...CHAT_TOOLS]
const actions = ['answer', 'board', 'status', 'agents', 'scout', 'start', 'delegate', 'run', 'stop']
const string = { type: 'string' }
const strings = { type: 'array', items: string }
const fields = { message: string, action: { type: 'string', enum: actions }, work: string, tasks: strings,
  providers: { type: 'array', items: { type: 'string', enum: tools } }, reviewer: { type: 'string', enum: ['', ...tools] }, question: string, context: strings }
export const actionSchema = { type: 'object', additionalProperties: false, required: Object.keys(fields), properties: fields }

const fail = message => { throw new SkillPackageError(message) }
// Only a user command can pin a model. Model-generated proposals keep the
// provider-only grammar, including when they come from a CLI coordinator.
function participants(value, reviewer, manual, t) {
  function parse(token) {
    const colon = token.indexOf(':')
    if (colon < 0) return { provider: token }
    const provider = token.slice(0, colon), model = token.slice(colon + 1)
    if (!manual || !validChatModel(provider, model)) fail(t('Check the provider and model ID, e.g. claude:sonnet.', '도구와 모델 ID를 확인하세요. 예) claude:sonnet'))
    return { provider, model }
  }
  const entries = value ? value.split(',').map(parse) : []
  const review = reviewer && parse(reviewer)
  return { providers: entries.map(entry => entry.provider),
    ...(entries.some(entry => entry.model) ? { models: entries.map(entry => entry.model) } : {}),
    ...(review ? { reviewer: review.provider, reviewerModel: review.model } : {}) }
}
export function localAction(input, { manual = true, language } = {}) {
  const t = translator(language)
  const note = manual && /^\/run\s/.test(input) && /\s+--note\s+([\s\S]+)$/.exec(input)
  const [command, ...args] = (note ? input.slice(0, note.index) : input).trim().split(/\s+/)
  const action = command.slice(1)
  let count
  const flag = action === 'start' ? '--workers' : action === 'run' ? '--max-dispatches' : null
  if (manual && flag && args.at(-2) === flag) {
    const value = args.pop()
    args.pop()
    const max = action === 'start' ? 100 : 200
    count = Number(value)
    if (!/^[1-9]\d*$/.test(value) || count > max) fail(flag + t(` must be an integer from 1 to ${max}.`, ` 값은 1~${max} 사이의 정수로 입력하세요.`))
  }
  const [work, providers, reviewer] = args
  if (['agents', 'retry', 'crosscheck'].includes(action) && !args.length) return { action }
  if (action === 'monitor' && args.length <= 2) return { action, work, task: args[1] }
  if (['board', 'status', 'stop'].includes(action) && args.length <= 1) return { action, work }
  if (action === 'check' && args.length === 2) return { action, work, script: args[1] }
  if (action === 'reply') {
    const match = input.trim().match(/^\/reply\s+(\S+)\s+(T\d+)\s+([\s\S]+)$/)
    if (!match) fail(t('Use /reply <plan> <task> <answer>.', '/reply <계획> <태스크> <답변> 형식으로 입력하세요.'))
    return { action, work: match[1], task: match[2], note: match[3].trim() }
  }
  if (action === 'delegate') {
    const index = args.indexOf('--with')
    if (index < 0) return { action, tasks: args }
    if (index < 1 || args.length < index + 2 || args.length > index + 3) fail('/delegate <task IDs> --with <workers> [reviewer]')
    return { action, tasks: args.slice(0, index), ...participants(args[index + 1], args[index + 2], manual, t) }
  }
  if (action === 'run' && args.length <= 3) return { action, work, ...participants(providers === 'auto' ? '' : providers, reviewer, manual, t), maxDispatches: count,
    ...(note ? { workerNote: note[1].trim() } : {}) }
  if (action === 'start') return { action, work, tasks: args.slice(1), workers: count }
  if (action === 'scout' && args.length > 1) {
    const context = []
    let index = 1
    while (args[index] === '--context') {
      const file = args[index + 1]
      if (!file || file === '--context') fail(t('Specify a HEAD file path after --context.', '--context 뒤에 HEAD 파일 경로를 지정하세요.'))
      context.push(file)
      index += 2
    }
    return { action, ...participants(args[0], null, manual, t), context, question: args.slice(index).join(' ') }
  }
  fail(t('Check the command and arguments. See /help.', '명령과 인자를 확인하세요. /help로 사용법을 볼 수 있습니다.'))
}

const groupRequired = ['start', 'run', 'stop', 'reply', 'check']
const column = value => String(value ?? '').replace(/\s+/gu, ' ').trim()
function checkAccess(status, t) {
  if (status.google) requireGoogle(status.google)
  if (status.openrouter && !status.openrouter.configured) fail(t('Set the OPENROUTER_API_KEY environment variable.', 'OPENROUTER_API_KEY 환경 변수가 필요합니다.'))
}
const slots = entries => entries.map(s => `${s.role ?? 'scout'} #${s.slot}  ${s.provider === 'route' ? 'auto' : s.provider}${s.model ? ' · ' + s.model : ''}`)
const stateLine = (s, t) => `${s.work}  ${s.state}${s.outcome ? ' · ' + runOutcome(s.outcome, t) : ''}`
const commands = (title, commands) => commands?.length ? [`${title}  ${JSON.stringify(commands)}`] : []
const preview = (lines, execute, binding) => ({ preview: lines.join('\n'), execute, binding })
function publicationLine(settings, t) {
  const policy = branchPlan(settings)
  return t('Remote backup  ', '원격 작업 사본  ') + (policy.sessionPush ? t('on', '켜짐') : t('off', '꺼짐')) + t(' · Coordination log ', ' · 조정 기록 ') + (policy.coordPush ? t('on', '켜짐') : t('off', '꺼짐'))
}
const revision = async root => (await inspectWorkspace({ targetRoot: root })).git?.head

// Only construct options here. A model never supplies a shell command,
// environment, adapter, filesystem root, launch flag, or permission mode.
export async function prepareAction(intent, { root, env, signal, onScout, round, language }) {
  const { action, work, providers = [], models, reviewer, reviewerModel, question, tasks = [], context = [] } = intent
  const t = translator(language)
  const rows = items => items.length ? items.join('\n') : t('No items to show.', '표시할 항목이 없습니다.')
  if (action === 'retry' || action === 'crosscheck') return prepareFollowup(action, round, { root, env, signal, onScout, revision, checkAccess, t })
  if ((!['monitor', 'reply', 'check'].includes(action) && !actions.includes(action)) || action === 'answer') fail(t('Unsupported action.', '실행할 수 없는 요청입니다.'))
  if ((groupRequired.includes(action) || work) && (!work || work.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work))) fail(t('Use a plan name with lowercase letters, digits and hyphens.', '실행 계획 이름을 확인하세요.'))
  if (providers.length > 8 || providers.some(name => !tools.includes(name)) || (reviewer && !tools.includes(reviewer))) fail(t('Choose up to eight supported tools.', '도구 목록을 확인하세요. 한 번에 8개까지 지정할 수 있습니다.'))
  if (providers.length && !['scout', 'run', 'delegate'].includes(action)) fail(t('Specify providers only for research or implementation.', '도구는 탐색·실행에만 지정할 수 있습니다.'))
  if (reviewer && !['run', 'delegate'].includes(action)) fail(t('Specify a reviewer only for implementation.', '리뷰어는 실행에만 지정할 수 있습니다.'))
  if (models && (!Array.isArray(models) || models.length !== providers.length ||
      models.some((model, i) => model !== undefined && !validChatModel(providers[i], model))) ||
      reviewerModel !== undefined && !validChatModel(reviewer, reviewerModel)) fail(t('Check the assigned model IDs.', '배정할 모델 ID를 확인하세요.'))
  if (tasks.length && action !== 'start' && action !== 'delegate') fail(t('Select the scope first with /delegate or /start.', '태스크를 지정하려면 /start로 승인 범위를 먼저 만드세요.'))
  if (context.length && action !== 'scout') fail(t('File paths are available only for research.', '파일 경로는 탐색에만 지정할 수 있습니다.'))
  const target = { targetRoot: root }
  const group = { ...target, work: work || undefined }
  const scoped = { ...target, env }

  if (action === 'agents') {
    const [cli, { google, ollama, pi, openrouter }] = await Promise.all([inspectProviders(scoped), optionalProviders(scoped)])
    return { result: rows([
      ...cli.providers.map(s => `${s.provider}  ${s.compatible ? t('available', '사용 가능') : t('check installation and compatibility', '설치·호환성 확인 필요')}`),
      `google  agy ${google.version ?? '-'} · ${google.compatible ? google.authentication : t('check installation and compatibility', '설치·호환성 확인 필요')}`,
      `openrouter  ${t('API key', 'API 키')} ${openrouter.configured ? t('configured', '설정됨') : t('missing', '미설정')}`,
      `ollama  ${t('local models', '로컬 모델')} · ${ollama.available ? ollama.installed : t('check server', '서버 확인 필요')}`,
      `pi  ${t('coordinator only', '조정자 전용')} · ${pi.models ?? t('check CLI', 'CLI 확인 필요')}`,
    ]) }
  }
  if (action === 'monitor') return { result: monitorText(await workMonitor({ ...group, task: intent.task }), language) }
  if (action === 'board') {
    const inspection = work ? null : await inspectWorkspace(target)
    const board = work ? await workBoard(group) : await readTaskBoard({ ...target, inspection, ref: inspection.git?.head })
    return { result: rows([
      `${work || board.commit?.slice(0, 12) || t('Current workspace', '현재 작업 공간')}  ${t('Tasks', '태스크')} ${board.tasks.length} · ${t('Done', '완료')} ${board.doneIds.length}`,
      ...board.tasks.map(item => `${item.id}  ${item.runtimeStatus ?? item.st}  ${column(item.title)}${item.waitingOn.length ? t(' · waiting on ', ' · 대기 ') + item.waitingOn.join(', ') : ''}`),
      ...board.errors.map(e => t('Error  ', '오류  ') + column(e)), ...board.warnings.map(e => t('Warning  ', '경고  ') + column(e)),
      ...(!work && board.commit && board.tasks.length ? [t('Choose tasks with /delegate <task IDs>.', '/delegate <태스크 ID들>로 구현을 맡기세요.')] : []),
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
  if (action === 'scout') {
    if (!question?.trim() || !providers.length) fail(t('Use /scout <providers> <question>.', '/scout <도구 목록> <질문> 형식으로 입력하세요.'))
    const guard = await agentGuard(root, env)
    guard(question)
    const expectedHead = context.length ? await revision(root) : null
    const options = { ...scoped, providers: providers.join(','), models, prompt: question, ...(context.length ? { context, expectedHead } : {}), signal }
    const plan = await workScout({ ...options, dryRun: true })
    checkAccess(plan, t)
    const remote = [...new Set(providers.filter(name => CHAT_TOOLS.includes(name)))]
    const changes = remote.length ? [
      ...(context.length ? [`HEAD  ${expectedHead}`] : []),
      `${remote.join(', ')}  ${context.length ? t('Shared files  ', '공유 파일  ') + JSON.stringify(plan.context) : t('question only', '질문만 전송')}`,
    ] : []
    if (providers.some(name => !CHAT_TOOLS.includes(name))) changes.push(t('Claude and Codex can read this workspace directly.', 'Claude·Codex는 작업 공간을 직접 읽을 수 있습니다.'))
    return preview([t(`Read-only research · up to ${plan.parallel} at once`, `병렬 탐색  최대 ${plan.parallel}개 동시 실행`), ...slots(plan.slots),
      t(`Question  ${JSON.stringify(question)}`, `질문  ${JSON.stringify(question)}`), ...changes], async () => {
      const result = await workScout({ ...options, onScout })
      return scoutResult(intent, result.slots, expectedHead, guard, t)
    })
  }

  const settings = (await readSettings({ root })).values
  const publication = publicationLine(settings, t)
  if (action === 'check') {
    const board = await workBoard(group)
    if (board.group.verify?.unit?.length || board.group.runner || board.group.operation) fail(t('The check is already configured or the plan is active.', '이미 단위 검사가 있거나 실행 중입니다.'))
    const choice = (await checkChoices(root, board.commit)).find(item => item.name === intent.script)
    if (!choice) fail(t('Choose a committed check from /monitor ', '커밋된 단위 검사 중에서 선택하세요. /monitor ') + work)
    const guard = await agentGuard(root, env)
    guard(JSON.stringify(choice.scripts))
    return preview([t('Register integration check  ', '단위 검사 등록  ') + work, t('Plan  ', '기획  ') + board.commit,
      t('Command  ', '명령  ') + choice.command, ...Object.entries(choice.scripts).map(([name, script]) => name + '  ' + JSON.stringify(script)),
      t('This check will run in a shell for every integration.', '저장 후 작업을 실행하면 단위 통합마다 셸에서 실행합니다.')], async () => {
      await configureWork({ ...group, verify: [choice.command], missingUnitOnly: true })
      return t('Saved the check. Review assignments with /run ', '단위 검사 등록 완료 · 실행안을 확인하려면 /run ') + work
    })
  }
  if (action === 'reply') {
    const board = await workBoard(group)
    const attempt = board.attempts.find(a => a.taskId === intent.task && decisionKey(a))
    if (!attempt) fail(t('No open question, or an answer is already queued.', '답변을 기다리는 질문이 없거나 전달 대기 중인 지시가 있습니다.'))
    const expectedDecision = decisionKey(attempt)
    if (intent.expectedDecision && intent.expectedDecision !== expectedDecision) fail(t('The question changed. Review it again.', '질문이 변경됐습니다. 다시 확인해 주세요.'))
    const { question, options, recommendation, at } = attempt.decision
    const guard = await agentGuard(root, env)
    guard(intent.note)
    guard(JSON.stringify(attempt.decision))
    return preview([t(`Respond to a worker  ${work} · ${intent.task} · ${at}`, `결정 답변  ${work} · ${intent.task} · ${at}`), t(`Question  ${JSON.stringify(question)}`, `질문  ${JSON.stringify(question)}`),
      t(`Options  ${JSON.stringify(options)}`, `선택지  ${JSON.stringify(options)}`), t(`Recommendation  ${JSON.stringify(recommendation)}`, `추천  ${JSON.stringify(recommendation)}`), t(`Your answer  ${JSON.stringify(intent.note)}`, `내 답변  ${JSON.stringify(intent.note)}`),
      t('This answer goes to the next worker and into plan history. Commit planning changes first.', '다음 워커에게 전달하고 작업 기록에 저장합니다. 기획 변경은 먼저 커밋하세요.'), publication,
      t(`Plan  ${board.commit.slice(0, 12)} · Request ${expectedDecision.slice(0, 10)}`, `기획  ${board.commit.slice(0, 12)} · 요청 ${expectedDecision.slice(0, 10)}`)], async () => {
      await updateWork({ ...target, attempt: attempt.id, status: 'doing', note: intent.note, expectedDecision })
      return t(`Answer saved for the next worker on ${intent.task}. Check /monitor ${work}. If paused, resume with /run ${work}.`, `${intent.task} 답변 저장 완료 · 다음 배정 때 전달합니다. /monitor ${work} 로 확인하고 실행기가 멈췄다면 /run ${work} 으로 재개하세요.`)
    }, board.commit + ':' + expectedDecision)
  }
  if (action === 'start' || action === 'delegate') {
    if (!tasks.length) fail(t('Choose committed task IDs from /board.', '/board에서 커밋된 태스크 ID를 선택하세요.'))
    if (action === 'delegate' && work) fail(t('Use /run for an existing plan.', '기존 실행 계획을 이어가려면 /run을 사용하세요.'))
    const workspace = await inspectWorkspace(target)
    const head = workspace.git?.head
    if (!head) fail(t('Open a Git project with a commit.', '커밋이 있는 Git 작업 공간이 필요합니다.'))
    const state = await readRuntime(runtimeRoot(workspace))
    const committed = await readTaskBoard({ ...target, inspection: workspace, ref: head })
    const delegated = action === 'delegate' ? delegatedScope(committed, state, tasks, t) : null
    const name = delegated?.work ?? work
    const ids = delegated?.tasks ?? approvedTasks(tasks)
    const board = scopedBoard(committed, { taskScope: ids })
    if (!board.ok || board.tasks.length !== ids.length) fail(t('Choose only active tasks from /board.', '승인 범위에 활성 태스크만 지정하세요. /board로 확인할 수 있습니다.'))
    const missing = [...new Set(board.tasks.flatMap(t => t.waitingOn.filter(id => !ids.includes(id))))]
    if (missing.length) fail(t('Include prerequisites too. ', '선행 작업도 함께 선택하세요. ') + missing.join(' '))
    const covered = coveredTasks(state)
    const overlaps = ids.filter(id => covered.has(id)).map(id => {
      const previous = covered.get(id)
      return id + '  ' + previous.work + (previous.integrated ? t(' already integrated this task', '에 이미 통합됨') : t(' already includes this task', '의 작업 범위와 중복'))
    })
    const source = commitSource(root, head)
    const verify = await readVerification(root, await source.read('spec/ssot/ARCH.md') ?? '', { readSource: source.read })
    const options = { ...target, name, expectedHead: head, workspace: 'new', workers: delegated ? Math.max(delegated.workers, providers.length) : (intent.workers ?? 4), tasks: ids, review: 'all', push: '-',
      verify: verify.task, groupVerify: verify.batch }
    const proposal = preview([t(`Create implementation plan  ${name} · separate worktree · review every submission · up to ${options.workers} workers`, `실행 계획 생성  ${name} · 새 worktree · 전체 리뷰 · 동시 작업자 최대 ${options.workers}명`), `HEAD  ${head}`,
      ...(delegated?.added.length ? [t('Included prerequisites and lane tasks  ', '함께 필요한 선행 작업과 같은 lane의 태스크  ') + delegated.added.join(', ')] : []),
      ...(delegated ? [t('After setup you can review the workers and approve dispatch separately.', '준비 후 담당 에이전트를 확인하고 실행을 따로 승인합니다.')] : []),
      ...board.tasks.map(t => `${t.id}  ${column(t.title)}`), ...overlaps, ...commands(t('Setup', '준비'), verify.prepare),
      ...commands(t('Integration checks', '단위 검사'), verify.task), ...commands(t('Final checks', '최종 검사'), verify.batch), publication,
      ...(!verify.task.length ? [t('Choose an integration check before dispatching workers.', '실행 전 work configure --verify로 단위 검사를 지정해야 합니다.')] : [])], async () => {
      const created = await startWork(options)
      const title = t('Created ' + name, name + ' 생성 완료') + ' · ' + created.branch
      if (created.prepare?.ok === false) return title + '\n' + t('Setup failed. Check the worktree before dispatching workers.', '준비가 실패했습니다. 실행 전에 worktree를 확인하세요.')
      if (!verify.task.length) return title + '\n' + t('Choose an integration check with /monitor ', '단위 검사를 선택하세요. /monitor ') + name
      if (!delegated) return title + '\n' + t('Start with /run ', '실행하려면 /run ') + name
      return { text: title, next: { action: 'run', work: name, providers, models, reviewer, reviewerModel } }
    })
    return { ...proposal, work: name, action: 'start' }
  }

  const { workerNote } = intent
  if (workerNote) {
    if (workerNote.length > 4000) fail(t('Keep worker instructions to 4,000 characters or fewer.', '작업자에게 보낼 요청을 4,000자 이내로 줄여 주세요.'))
    const guard = await agentGuard(root, env)
    guard(workerNote)
  }
  const options = { ...scoped, work, workerNote, handoff: true, waitForDecisions: true, maxDispatches: intent.maxDispatches ?? 200,
    ...(providers.length ? { workers: providers.map((provider, index) => ({ provider, model: models?.[index] })) } : {}),
    ...(reviewer ? { reviewerProvider: reviewer, reviewerModel } : {}) }
  const plan = await workRun({ ...options, dryRun: true })
  if (!plan.dryRun) fail(plan.reason === 'needs-init'
    ? t('Choose agents under Settings or specify a worker with /run ', '설정에서 agents를 지정하거나 도구를 지정하세요. /run ') + work + ' <provider>'
    : plan.hint ?? t('Check the worker configuration.', '실행기 설정을 확인하세요.'))
  if (providers.length > plan.limits.workers) fail(t('This plan allows fewer concurrent workers.', '작업자 수가 실행 계획의 동시 작업자 한도를 초과합니다.'))
  checkAccess(plan.adapter, t)
  const board = await workBoard(group)
  if (board.group.runner || board.group.operation) fail(t('This plan is running or integrating. See /monitor ', '이미 실행 또는 통합 중입니다. /monitor ') + work)
  const project = (await readSettings({ root: board.group.path })).values
  const policy = branchPlan(project, { branch: board.group.branch })
  const expectedLaunch = launchKey({ group: board.group, commit: board.commit, settings, project, slots: plan.slots, workerNote,
    maxDispatches: plan.adapter.maxDispatches, permissionMode: plan.permissionMode })
  const remote = plan.slots.filter(slot => CHAT_TOOLS.includes(slot.provider))
  const sent = [
    ...(remote.some(s => s.role === 'worker') ? [t('Worker access  Task, project rules and files declared in touches', '워커 전송  태스크·규칙과 touches 파일'), ...board.tasks.map(t => `  ${t.id}  ${JSON.stringify(t.touches)}`)] : []),
    ...(remote.some(s => s.role === 'reviewer') ? [t('Reviewer access  Task, project rules and the submitted diff', '리뷰어 전송  태스크·규칙과 제출 커밋 변경분')] : []),
  ]
  const details = [t(`Background run  ${work} · ${board.commit}`, `백그라운드 실행  ${work} · ${board.commit}`), `${t('Tasks', '대상')}  ${board.tasks.map(t => t.id).join(', ') || t('none', '없음')}`,
    ...slots(plan.slots), ...(workerNote ? [t('Instructions for every worker in this run  ', '이번 실행의 모든 작업자에게 전달  ') + JSON.stringify(workerNote)] : []),
    ...sent, t('When only questions remain, workers wait up to two hours. Respond with /reply.', '질문만 남으면 최대 2시간 답변 대기 · /reply로 재개'),
    ...(plan.slots.some(s => s.provider === 'route') ? [t('Automatic routing  ', '자동 배정  ') + plan.agents.join(', ')] : []),
    ...(plan.slots.some(s => s.role === 'worker' && !CHAT_TOOLS.includes(s.provider)) ? [t('CLI worker permissions  ', 'CLI 워커 권한  ') + plan.permissionMode, t('CLI workers receive the outcomes and limitations of direct prerequisites in this plan.', 'CLI 워커에게 같은 실행 계획의 직접 선행 작업 결과와 한계를 인계합니다.')] : []),
    t(`Review ${board.group.review} · up to ${plan.adapter.maxDispatches} assignments`, `리뷰 ${board.group.review} · 최대 ${plan.adapter.maxDispatches}회 배정`),
    ...commands(t('Task checks', '태스크 검사'), plan.taskVerify), ...commands(t('Integration checks', '단위 검사'), plan.verify), ...commands(t('Final checks', '최종 검사'), plan.groupVerify),
    ...(plan.slots.some(s => s.role === 'worker' && !CHAT_TOOLS.includes(s.provider)) ? [
      ...(plan.permissionMode === 'bypass' ? [t('Bypass allows commands and network access without approval prompts or sandboxing.', 'bypass는 승인 창과 샌드박스 없이 명령과 네트워크를 사용합니다.')] : []),
      'MCP  ' + plan.headlessMcp, ...commands(t('Allowed tools', '허용 도구'), board.group.allowTools),
    ] : []),
    publicationLine(project, t), `${t('Push per integration', '단위 push')}  ${board.group.push || t('off', '꺼짐')}`,
    ...(plan.groupVerify.length ? [`${t('Final integration', '최종 통합')}  ${policy.land || t('no target', '대상 없음')} · ${policy.via} · push ${policy.push ? t('on', '켜짐') : t('off', '꺼짐')}`,
      ...(policy.via === 'pr' ? [t('Opening a pull request pushes the work branch.', 'PR을 만들 때는 작업 브랜치를 원격에 올립니다.')] : [])] : [t('No final checks configured.', '최종 검사 미등록')])]
  return preview(details, async () => {
    const launched = await workRun({ ...options, detach: true, expectedLaunch })
    if (!launched.detached) fail(launched.hint ?? t('Could not start the runner.', '실행기 시작 실패'))
    return t(`Started ${work} · ${launched.runId}\nUse /status ${work} to check progress. Work continues after chat closes.`, `${work} 시작 · ${launched.runId}\n/status ${work} 로 확인하세요. 대화를 종료해도 실행이 계속됩니다.`)
  }, expectedLaunch)
}
