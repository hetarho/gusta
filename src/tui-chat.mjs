import { workPicker } from './tui-work.mjs'
import { embeddedChat } from './embedded-chat.mjs'

export function conversation(ui, { root, orchestrator: provider, model, skill, env, back, open }) {
  const { t } = ui
  const welcome = () => t(
    'Describe what to build, or ask a question.\n\nCtrl+G  Assign tasks or ask multiple agents\n/gallery  Compare choices     /help  Commands',
    '만들고 싶은 것을 설명하거나 질문하세요.\n\nCtrl+G  작업 배정 또는 여러 에이전트에게 질문\n/gallery  후보 비교     /help  명령 보기')
  const page = {
    kind: 'chat', team, get title() { return t('Chat', '대화') }, provider, back, open, submit, text: '', index: 0, items: [], offset: Infinity,
    content: welcome(),
  }
  const chat = embeddedChat({ root, orchestrator: provider, model, skill, env, progress, language: () => ui.language })
  let history = '', prefix = '', painted = 0
  function progress(text) {
    if (ui.done || !ui.abort || ui.abort.signal.aborted) return
    if (Date.now() - painted < 60) return
    painted = Date.now()
    page.content = prefix + text.slice(0, 12000)
    ui.redraw?.()
  }
  function restore() {
    if (!history) page.content = welcome()
    page.hint = chat.pending ? t('Ctrl+G review    /approve approve    /cancel cancel', 'Ctrl+G 승인·취소    /approve 승인    /cancel 취소') : ''
    ui.page = page
  }
  function team() {
    const send = (command, key) => { restore(); return submit(command, key) }
    function prompt(title, prefix, hint) {
      ui.page = {
        title, hint, text: '', items: [], index: 0, back: team,
        submit: value => value ? send(prefix + ' ' + value) : team(),
      }
    }
    const items = chat.pending ? [
      { label: t('Read proposal', '실행안 확인'), hint: t('Read the proposed action, then use /approve or /cancel.', '대화로 돌아가 실행할 내용을 확인하고 /approve로 승인하세요.'), choose: restore },
      { label: t('Approve this step', '확인한 실행안 승인'), hint: t('Approve only the proposal shown in chat.', '대화에 표시된 실행안을 한 번만 승인합니다.'), choose: () => send('/approve') },
      { label: t('Cancel proposal', '제안 취소'), hint: t('Discard the proposal without running it.', '실행하지 않고 제안을 취소합니다.'), choose: () => send('/cancel') },
    ] : [
      { label: t('Assign and track tasks', '구현 맡기기와 진행 확인'), command: '/monitor',
        hint: t('Choose tasks, assign implementation and review, or answer an agent’s question.', '작업을 골라 구현과 검토를 맡기거나 에이전트의 질문에 답합니다.'),
        choose: () => workPicker(ui, { root, back: team, send }) },
      { label: t('Ask Claude and Codex together', 'Claude와 Codex에 같이 묻기'),
        hint: t('After approval, both tools will inspect the project independently in read-only mode.', '읽기 전용으로 병렬 조사를 제안합니다. 승인 후 두 도구가 프로젝트를 읽습니다.'),
        choose: () => prompt(t('Ask both agents', '병렬 조사'), '/scout claude,codex', t('Enter a question for both agents. Press Enter to review.', 'Claude와 Codex에 함께 보낼 질문을 입력하세요. Enter로 실행안을 확인합니다.')) },
      { label: t('Ask for a recommendation', '결과 종합 요청'), command: '/share',
        hint: t('Share the latest local result with the coordinator, along with your question.', '직전 결과를 현재 조정자에게 공유하고 추천안을 받습니다.'),
        choose: () => prompt(t('Share results', '결과 종합'), '/share', t('What should the coordinator compare or recommend?', '직전 로컬 결과와 함께 보낼 요청을 입력하세요.')) },
      ...(chat.nextRound?.retry ? [{ label: t('Retry failed research', '실패한 조사만 다시 요청'), command: '/retry',
        hint: t('Keep successful replies.', '성공한 결과는 유지합니다.'), choose: () => send('/retry') }] : []),
      ...(chat.nextRound?.check ? [{ label: t('Cross-check reports', '서로의 제안 검토'), command: '/crosscheck',
        hint: t('Review the excerpts before sharing them across agents.', '다른 참여자의 보고서 발췌를 공유하기 전에 검토합니다.'), choose: () => send('/crosscheck') }] : []),
      { label: t('Plan status', '실행 계획 현황'), command: '/status',
        hint: t('See which implementation plans and agents are running.', '실행 계획과 에이전트 실행 상태를 확인합니다.'), choose: () => send('/status') },
      { label: t('Agent status', '도구 상태'), command: '/agents',
        hint: t('Check installed tools and account status.', '설치된 CLI와 연결 상태를 확인합니다.'), choose: () => send('/agents') },
      { label: t('Choices', '선택'), command: '/gallery',
        hint: t('Compare Sketch, Showcase and Yammy. Use /choices in chat to get a shareable summary.', '후보를 비교합니다. 조정자에게 공유할 요약은 대화에서 /choices로 확인하세요.'), choose: () => ui.choices.open(restore) },
      { label: t('Chat commands', '모든 대화 명령'), command: '/help', hint: t('Show the full command list.', '대화 명령을 확인합니다.'), choose: () => send('/help') },
    ]
    ui.page = { title: t('Agent team', '에이전트 협업'), items, index: 0, back: restore }
  }
  async function submit(value, expectedDecision) {
    const line = value.trim()
    if (!line) return
    page.text = ''
    page.cursor = 0
    if (line === '/team') return team()
    if (line === '/gallery') return ui.choices.open(restore)
    if (line === '/language') return ui.languages(restore)
    if (['/exit', '/quit'].includes(line)) return back()
    const controller = new AbortController()
    ui.abort = controller
    page.offset = Infinity
    const speaker = !line.startsWith('/') || /^\/share(?:\s|$)/.test(line) ? provider : 'GUSTA'
    prefix = history + t('› You   ', '› 나   ') + line + '\n\n● ' + (speaker ?? 'GUSTA') + '\n'
    page.content = prefix
    page.hint = t('Working…    Esc to interrupt', '진행 중…    Esc 중단')
    ui.redraw?.()
    try {
      const result = await chat.turn(line, controller.signal, expectedDecision)
      page.content = line === '/clear' ? result : prefix + result
    } catch (error) {
      page.content = prefix + (controller.signal.aborted ? t('Request interrupted.', '요청을 중단했습니다.') : t('Error  ', '오류  ') + error.message)
      if (!controller.signal.aborted && !line.startsWith('/')) {
        page.text = line
        page.cursor = [...line].length
      }
    } finally {
      history = page.content.slice(-96000) + '\n\n'
      ui.abort = null
      restore()
    }
  }
  return page
}
