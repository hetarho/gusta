import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { localAction, prepareAction } from './chat-actions.mjs'
import { nextRound } from './scout-round.mjs'
import { agentGuard } from './secret-guard.mjs'
import { SkillPackageError } from './errors.mjs'
import { readSettings } from './settings.mjs'
import { translator } from './ui-language.mjs'

export const yammyCommand = /^\/gusta-yammy(?=\s|$)/u

function help(t, inline) {
  return [
    t('Type a question for your coordinator. Local results stay private until you use /share.',
      '질문을 입력하면 조정자에게 보냅니다. 조회 결과를 조정자에게 보내려면 /share를 사용하세요.'),
    '',
    '  /agents                      ' + t('Available tools', '도구 상태'),
    '  /config [key]                ' + t('Settings and sources', '현재 설정과 출처'),
    '  /choices                     ' + t('Review pending and saved choices', '남은 선택지와 저장한 선택 확인'),
    ...(!inline ? ['  /gusta-yammy [request]       ' + t('Find improvements with your coordinator', '선택한 조정자로 개선안 찾기')] : []),
    '  /board [plan]                ' + t('Tasks and prerequisites', '태스크와 의존성'),
    '  /status [plan]               ' + t('Assignments and final verification', '배정 상태와 최종 검증'),
    '  /monitor [plan] [task]       ' + t('Owners, questions, reviews and changes', '담당·질문·검토·변경 파일'),
    '  /share [question]            ' + t('Send the last local result to the coordinator', '직전 로컬 결과를 조정자에게 전송'),
    '',
    '  /delegate <task IDs> [--with <workers> [reviewer]]',
    '    ' + t('Include prerequisites, prepare a plan, then review worker assignments.', '선행 작업까지 포함해 실행 계획을 만들고 담당 에이전트를 확인합니다.'),
    '  /start <plan> <task IDs> [--workers N]   ' + t('Prepare a separate worktree', '새 작업 공간 제안'),
    '  /run <plan> [workers] [reviewer] [--max-dispatches N] [--note <text>]',
    '    ' + t('Review background execution. The note goes to every worker in this run.', '백그라운드 실행 제안. --note로 이번 실행의 모든 작업자에게 요청 전달'),
    '  /check <plan> <script>       ' + t('Select a missing integration check', '등록된 단위 검사가 없을 때 선택'),
    '  /reply <plan> <task> <text>  ' + t('Respond to a worker', '작업자의 결정 요청에 답변 제안'),
    '  /stop <plan>                 ' + t('Request a stop', '실행 중단 제안'),
    '',
    '  /scout <tools> <question>   ' + t('Read-only investigation', '읽기 전용 조사'),
    '  /retry     ' + t('Retry failed scouts', '실패한 탐색만 재요청') + '  /crosscheck  ' + t('Peer review', '서로의 보고서 검토'),
    '  ' + t('Tools can specify models, e.g. claude:sonnet,codex', '도구별 모델 지정 가능. 예) claude:sonnet,codex'),
    '  ' + (inline ? t('/approve   Approve once       /cancel   Cancel', '/approve   제안 1회 승인       /cancel   제안 취소')
      : t('Review each proposal using the approve and cancel buttons.', '실행안은 승인 또는 취소 버튼으로 결정합니다.')),
    '  /usage    ' + t('Coordinator replies', '조정자 응답 수') + '    /clear    ' + t('Clear chat', '대화 지우기') + '    /help    ' + t('Commands', '명령 보기') + (inline ? '    /exit    ' + t('Quit', '대화 종료') : ''),
  ].join('\n')
}
const fail = message => { throw new SkillPackageError(message) }
const clean = value => stripVTControlCharacters(value).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
const visible = (value, t) => {
  const text = clean(value)
  return text.length <= 12000 ? text : text.slice(0, 12000) + t('\n… (truncated)', '\n… (이후 생략)')
}

export function createChat({ root, provider, env, coordinator, onScout, inlinePreview = true, language = 'en', conversation }) {
  let pending, last, round, exchange, cachedTurn
  const t = translator(language)
  let calls = 0
  function local(text) {
    last = visible(text, t)
    return last
  }
  async function ask(request, shared, signal, yammy = false) {
    if (!coordinator) fail(t('Choose a coordinator first.', '대화할 조정자를 먼저 선택하세요.'))
    const prior = await conversation?.context(root)
    const history = prior?.history ?? []
    const guard = await agentGuard(root, env)
    guard(request)
    guard(clean(request))
    if (shared) guard(shared)
    for (const item of history) {
      guard(item.request)
      guard(item.answer)
    }
    if (prior) {
      // A different client may have appended or cleared this chat. Never
      // continue a native session whose latest exchange is now stale.
      if (prior.last !== cachedTurn) coordinator?.clear?.()
      cachedTurn = prior.last
    }
    let text
    try {
      text = yammy ? await coordinator.askYammy(request, signal) : await coordinator.ask(request, shared, signal, history)
      guard(text)
      guard(clean(text))
    } catch (error) {
      if (!yammy) coordinator.clear?.()
      throw error
    }
    calls++
    if (yammy) return { action: 'answer', message: text }
    const proposal = text.match(/(?:^|\n)GUSTA_ACTION (\/(?:scout|delegate|start|run|stop|board|status)(?: [^\n]+)?)$/u)
    if (!proposal) return { action: 'answer', message: text }
    return { ...localAction(proposal[1], { manual: false, language }), message: text.slice(0, proposal.index).trim() }
  }

  // Setup and dispatch have distinct previews. Even if the language changes,
  // approval rechecks the exact proposal in the language the user reviewed.
  async function stage(intent, options, prefix) {
    const plan = await prepareAction(intent, options)
    options.signal?.throwIfAborted()
    if (plan.result !== undefined) return prefix + local(plan.result)
    if (clean(plan.preview) !== plan.preview || plan.preview.length > 12000) fail(t('Cannot display the complete proposal. Narrow its scope.', '제안을 온전히 표시할 수 없습니다. 범위를 줄이세요.'))
    pending = { intent, action: plan.action ?? intent.action, work: plan.work ?? intent.work,
      preview: plan.preview, binding: plan.binding, language: options.language }
    if (!inlinePreview) return prefix.trimEnd()
    return prefix + t('Review before running', '실행 전 확인') + '\n' + plan.preview + '\n\n' + t('/approve Approve  ·  /cancel Cancel', '/approve 승인  ·  /cancel 취소')
  }

  async function turn(line, signal, expectedDecision) {
    exchange = undefined
    const input = line.trim()
    if (!input) return ''
    if (input === '/help') return help(t, inlinePreview)
    if (input === '/usage') return t(`Coordinator replies ${calls}`, `조정자 응답 ${calls}회`)
    if (input === '/clear') {
      pending = last = round = undefined
      cachedTurn = undefined
      coordinator?.clear()
      return t('Cleared the conversation and proposal.', '대화와 제안을 지웠습니다.')
    }
    if (input === '/cancel') {
      const message = pending ? t('Proposal cancelled.', '제안을 취소했습니다.') : t('No pending proposal.', '대기 중인 제안이 없습니다.')
      pending = undefined
      return message
    }
    const options = { root, env, signal, onScout, round, language: t('en', 'ko') }
    if (input === '/approve') {
      if (!pending) fail(t('No proposal to approve.', '승인할 제안이 없습니다.'))
      const { intent, preview, binding, language: reviewed } = pending
      pending = undefined
      const current = await prepareAction(intent, { ...options, language: reviewed })
      if (current.preview !== preview || current.binding !== binding) fail(t('The proposal changed. Request a fresh preview.', '제안 내용이 변경됐습니다. 다시 요청하세요.'))
      signal?.throwIfAborted()
      const result = await current.execute()
      round = result.round
      if (result.next) {
        // A failed preview must not hide a plan that has already been created.
        try { return await stage(result.next, options, result.text + '\n\n') }
        catch (error) {
          return local([result.text, t('No workers started.', '아직 작업자가 시작되지 않았습니다.'), error.message, '/monitor ' + result.next.work].join('\n'))
        }
      }
      return local(result.text ?? result)
    }
    if (pending) fail(t('Approve or cancel the current proposal first.', '먼저 /approve로 승인하거나 /cancel로 제안을 취소하세요.'))
    if (input === '/choices') {
      const { choices } = await import('./choices.mjs')
      const { groups, warnings = [] } = await choices({ targetRoot: root, language: options.language, signal })
      const entries = groups.map(({ id, revision, title, selected, options }) => [
        id + '  ' + JSON.stringify(title), t('Revision  ', '리비전  ') + revision,
        ...options.map(item => (selected.includes(item.id) ? '[✓] ' : '[ ] ') + item.id + '  ' + JSON.stringify(item.title)),
      ].join('\n'))
      return local([...warnings, ...entries].join('\n\n') || t('No pending choices.', '남은 선택지가 없습니다.'))
    }
    if (/^\/config(?:\s|$)/.test(input)) {
      const key = input.slice('/config'.length).trim()
      const { settings } = await readSettings({ root })
      const entries = settings.filter(entry => !key || entry.key === key)
      if (!entries.length) fail(t('Unknown key. Use /config to list settings.', '설정 키를 확인하세요. /config로 목록을 볼 수 있습니다.'))
      return local(entries.map(entry => `${entry.key}  ${entry.value}  ·  ${entry.source}`).join('\n'))
    }
    const share = /^\/share(?:\s|$)/.test(input)
    const yammy = yammyCommand.test(input)
    if (yammy && !coordinator?.askYammy) fail(t('Choose Claude, Codex or Antigravity (agy) with Edit or Bypass access.',
      'Claude, Codex 또는 Antigravity (agy)를 편집이나 바이패스 권한으로 선택하세요.'))
    if (share && !last) fail(t('No local result to share.', '공유할 로컬 결과가 없습니다.'))
    const shared = share ? last : undefined
    last = undefined
    const request = share ? input.slice(6).trim() || t('Summarize this result and suggest next steps.', '공유한 결과를 요약하고 다음 단계를 알려주세요.') : input
    const intent = input.startsWith('/') && !share && !yammy ? localAction(input, options) : await ask(request, shared, signal, yammy)
    if (intent.action === 'reply' && expectedDecision) intent.expectedDecision = expectedDecision
    const answer = intent.message ? visible(intent.message, t) : ''
    const result = intent.action === 'answer' ? answer : await stage(intent, options, answer ? answer + '\n\n' : '')
    if (conversation && !input.startsWith('/') && answer.trim()) {
      exchange = { id: randomUUID(), previous: cachedTurn, provider, request: clean(input).trim(), answer: answer.trim() }
      cachedTurn = exchange.id
    }
    return result
  }
  return {
    turn,
    get history() { return exchange },
    get pending() { return Boolean(pending) },
    get proposal() {
      return pending && { action: pending.action, work: pending.work, preview: pending.preview }
    },
    get nextRound() { return nextRound(round) },
    get canShare() { return Boolean(last) },
  }
}
