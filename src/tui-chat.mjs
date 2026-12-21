import { researchPicker, workPicker } from './tui-work.mjs'
import { embeddedChat } from './embedded-chat.mjs'
import { toolLabel } from './providers.mjs'

export function conversation(ui, { root, orchestrator: provider, model, skill, env, back, open, thread, snapshot, controls }) {
  const { t } = ui
  const welcome = () => t(
    'Describe what to build, or ask a question.\n\nTab     Show chat actions\nCtrl+G  Assign tasks or ask multiple agents\nCtrl+P  Choose coordinator',
    '만들고 싶은 것을 설명하거나 질문하세요.\n\nTab     대화 메뉴\nCtrl+G  작업 배정 또는 여러 에이전트에게 질문\nCtrl+P  조정자 선택')
  const author = name => name === 'user' ? t('› You   ', '› 나   ') : '● ' + (toolLabel(name) ?? 'GUSTA') + '\n'
  let history = snapshot.messages.map(item => author(item.who) + item.text + '\n\n').join('')
  const page = {
    kind: 'chat', team, restore, toggle: actions, ...controls, get title() { return t('Chat', '대화') }, provider, back, open, submit, text: '', index: 0, items: [], offset: Infinity,
    content: history || welcome(), subtitle: model ?? undefined,
    savedAt: snapshot.conversations.find(item => item.id === thread.id)?.at,
  }
  const chat = embeddedChat({ root, orchestrator: provider, model, skill, env, progress, conversation: thread, language: () => ui.language })
  let prefix = '', painted = 0
  function progress(text) {
    if (ui.done || !ui.abort || ui.abort.signal.aborted) return
    if (Date.now() - painted < 60) return
    painted = Date.now()
    page.content = prefix + text.slice(0, 12000)
    ui.redraw?.()
  }
  function restore() {
    if (!history) page.content = welcome()
    page.hint = chat.pending ? t('Tab  Review, approve or cancel this step', 'Tab  실행안 확인, 승인 또는 취소') : page.notice
    ui.page = page
  }
  function send(command, key) {
    restore()
    return submit(command, key)
  }
  function clear() {
    const hint = t('Delete this saved conversation and discard its proposal.', '현재 대화 기록과 실행안을 삭제합니다.')
    ui.page = {
      title: t('Clear this chat?', '이 대화를 지울까요?'), index: 0, back: actions,
      items: [
        { label: t('Cancel', '취소'), hint, choose: restore },
        { label: t('Clear this chat', '현재 대화 지우기'), hint, choose: () => send('/clear') },
      ],
    }
  }
  function actions() {
    if (chat.pending) return team()
    const items = [
      ...controls.rows(),
      { label: t('Agent team', '에이전트 협업'), shortcut: 'Ctrl+G', choose: team },
      ui.choices.shortcut(() => ui.choices.open(restore)),
      { label: t('Summarize choices', '선택지 요약'), hint: t('To share the summary, choose Agent team → Ask for a recommendation.', '요약을 공유하려면 에이전트 협업 → 결과 종합 요청을 선택하세요.'), choose: () => send('/choices') },
      { label: t('Task board', '작업 보드'), choose: () => controls.board(restore) },
      { label: t('Usage', '사용량'), choose: () => send('/usage') },
      { label: t('Language', '언어'), hint: 'English  ·  한국어', choose: () => ui.languages(restore) },
      { label: t('Settings', '설정'), hint: t('Edit project or global settings, then return home.', '프로젝트와 전역 설정을 확인하고 홈으로 돌아갑니다.'), choose: controls.settings },
      { label: t('Open project', '프로젝트 열기'), shortcut: 'Ctrl+O', choose: open },
      { label: t('Clear this chat', '현재 대화 지우기'), choose: clear },
    ]
    ui.page = { title: t('Chat actions', '대화 메뉴'), items, index: 0, back: restore, team, open, ...controls }
  }
  function team() {
    function prompt(title, prefix, hint) {
      ui.page = {
        title, hint, text: '', items: [], index: 0, back: team,
        submit: value => value ? send(prefix + ' ' + value) : team(),
      }
    }
    const items = chat.pending ? [
      { label: t('Read proposal', '실행안 확인'), hint: t('Read the proposed action, then press Tab to approve or cancel.', '대화에서 실행안을 확인한 후 Tab을 눌러 승인 또는 취소하세요.'), choose: restore },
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
      { label: t('Select research agents', '조사 담당 선택'),
        hint: t('Compare independent answers from the agents you choose.', '직접 선택한 에이전트들의 독립적인 답변을 비교합니다.'),
        choose: () => researchPicker(ui, { back: team, send }) },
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
    if (!line.startsWith('/') || page.text.trim() === line) {
      page.text = ''
      page.cursor = 0
    }
    if (line === '/menu') return actions()
    const shortcut = controls.rows().find(row => row.command === line)
    if (shortcut) return shortcut.choose()
    if (!provider && !line.startsWith('/')) {
      page.text = line
      page.cursor = [...line].length
      return controls.providers()
    }
    if (line === '/team') return team()
    if (line === '/gallery') return ui.choices.open(restore)
    if (line === '/language') return ui.languages(restore)
    if (['/exit', '/quit'].includes(line)) return back()
    const controller = new AbortController()
    ui.abort = controller
    page.offset = Infinity
    const speaker = !line.startsWith('/') || /^\/share(?:\s|$)/.test(line) ? provider : 'GUSTA'
    prefix = history + author('user') + line + '\n\n' + author(speaker)
    page.content = prefix
    page.hint = t('Working…    Esc to interrupt', '진행 중…    Esc 중단')
    ui.redraw?.()
    try {
      const result = await chat.turn(line, controller.signal, expectedDecision)
      page.content = line === '/clear' ? result : prefix + result
      if (line === '/clear' || chat.history) {
        page.notice = ''
        page.message = ''
        // A save error cannot turn a successful reply into a retry.
        try {
          if (line === '/clear') await thread.clear()
          else await thread.append({ user: line, answer: result, provider, history: chat.history })
          const state = await thread.snapshot()
          page.savedAt = state.conversations.find(item => item.id === thread.id)?.at
          if (state.historyUnavailable) page.message = t('History is unavailable. Changes stay in memory.', '기록을 저장할 수 없습니다. 이번 변경은 메모리에만 유지됩니다.')
        } catch {
          page.message = t('Could not save this change to chat history.', '변경한 대화 기록을 저장하지 못했습니다.')
        }
      }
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
