import { workPicker } from './tui-work.mjs'
import { embeddedChat } from './embedded-chat.mjs'

export function conversation(ui, { root, orchestrator: provider, model, skill, env, back, open }) {
  const page = {
    kind: 'chat', team, title: '대화', provider, back, open, submit, text: '', index: 0, items: [], offset: Infinity,
    content: '질문을 입력하세요. 대화와 에이전트 협업을 여기서 이어갑니다.\n\n' +
      'Ctrl+G  에이전트 협업      /help  명령 보기\n/scout claude,codex 두 관점에서 개선점을 찾아 줘',
  }
  const chat = embeddedChat({ root, orchestrator: provider, model, skill, env, progress })
  let history = '', prefix = '', painted = 0
  function progress(text) {
    if (ui.done || !ui.abort || ui.abort.signal.aborted) return
    if (Date.now() - painted < 60) return
    painted = Date.now()
    page.content = prefix + text.slice(0, 12000)
    ui.redraw?.()
  }
  function team() {
    const restore = () => { ui.page = page }
    const send = (command, key) => { restore(); return submit(command, key) }
    function prompt(title, prefix, hint) {
      ui.page = {
        title, hint, text: '', items: [], index: 0, back: team,
        submit: value => value ? send(prefix + ' ' + value) : team(),
      }
    }
    const items = chat.pending ? [
      { label: '실행안 확인', hint: '대화로 돌아가 실행할 내용을 확인하고 /approve로 승인하세요.', choose: restore },
      { label: '확인한 실행안 승인', hint: '대화에 표시된 실행안을 한 번만 승인합니다.', choose: () => send('/approve') },
      { label: '제안 취소', hint: '실행하지 않고 제안을 취소합니다.', choose: () => send('/cancel') },
    ] : [
      { label: '도구 상태', command: '/agents', hint: '설치된 CLI와 연결 상태를 확인합니다.', choose: () => send('/agents') },
      { label: 'Claude와 Codex에 같이 묻기', hint: '읽기 전용으로 병렬 탐색을 제안합니다. 승인 후 두 도구가 프로젝트를 읽습니다.',
        choose: () => prompt('병렬 탐색', '/scout claude,codex', 'Claude와 Codex에 함께 보낼 질문을 입력하세요. Enter로 실행안을 확인합니다.') },
      { label: '결과 종합 요청', command: '/share', hint: '직전 결과를 현재 조정자에게 공유하고 추천안을 받습니다.',
        choose: () => prompt('결과 종합', '/share', '직전 로컬 결과와 함께 보낼 요청을 입력하세요. 예) 의견 차이와 다음 단계를 정리해 줘') },
      ...(chat.nextRound?.retry ? [{ label: '실패한 탐색만 다시 요청', command: '/retry', hint: '성공한 결과는 유지합니다.', choose: () => send('/retry') }] : []),
      ...(chat.nextRound?.check ? [{ label: '서로의 제안 검토', command: '/crosscheck', hint: '다른 참여자의 보고서 발췌를 공유하기 전에 검토합니다.', choose: () => send('/crosscheck') }] : []),
      { label: '팀 작업 관리', command: '/monitor', hint: '작업 선택, 답변, 작업자·검토자 배정과 중단을 관리합니다.',
        choose: () => workPicker(ui, { root, back: team, send }) },
      { label: '진행 상황', command: '/status', hint: '작업 묶음과 에이전트 실행 상태를 확인합니다.', choose: () => send('/status') },
      { label: '모든 대화 명령', command: '/help', hint: '실행 중단과 다른 도구에 대한 명령도 확인할 수 있습니다.', choose: () => send('/help') },
    ]
    ui.page = { title: '에이전트 협업', items, index: 0, back: restore }
  }
  async function submit(value, expectedDecision) {
    const line = value.trim()
    if (!line) return
    if (line === '/team') return team()
    if (['/exit', '/quit'].includes(line)) return back()
    const controller = new AbortController()
    ui.abort = controller
    page.text = ''
    page.cursor = 0
    page.offset = Infinity
    const speaker = !line.startsWith('/') || /^\/share(?:\s|$)/.test(line) ? provider : 'GUSTA'
    prefix = history + '› 나   ' + line + '\n\n● ' + speaker + '\n'
    page.content = prefix
    page.hint = '진행 중…    Esc 중단'
    ui.redraw?.()
    try {
      const result = await chat.turn(line, controller.signal, expectedDecision)
      page.content = line === '/clear' ? result : prefix + result
    } catch (error) {
      page.content = prefix + (controller.signal.aborted ? '요청을 중단했습니다.' : '오류  ' + error.message)
      if (!controller.signal.aborted && !line.startsWith('/')) {
        page.text = line
        page.cursor = [...line].length
      }
    } finally {
      history = page.content.slice(-96000) + '\n\n'
      ui.abort = null
      page.hint = chat.pending ? 'Ctrl+G 승인·취소    /approve 승인    /cancel 취소' : ''
    }
  }
  return page
}
