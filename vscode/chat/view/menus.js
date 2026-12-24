'use strict'

function chatMenus() {
  const dialog = $('#menu'), content = $('#menuItems'), history = $('#history')
  const toolbar = $('.conversations')
  const heading = text => content.append(element('h3', text))
  const item = (symbol, text, choose, info) => {
    const button = element('button')
    const title = element('span', text)
    if (info) title.append(element('small', info))
    button.append(icon(symbol), title)
    button.onclick = () => { dialog.close(); choose() }
    content.append(button)
    return button
  }
  function open(title, trigger = $('#actions')) {
    $('#menuTitle').textContent = title
    content.replaceChildren()
    dialog.showModal()
    place(dialog, trigger)
    dialog.scrollTop = 0
  }
  function openHistory() {
    open(t('Chat history', '대화 기록'), history)
    item('plus', t('New chat', '새 대화'), () => send('new'))
    if (state.historyUnavailable) {
      content.append(element('p', $('#historyWarning').textContent))
      return
    }
    if (!state.history) {
      content.append(element('p', t('Update GUSTA to save chats on the project machine.', '프로젝트 기기에 대화를 저장하려면 GUSTA를 업데이트하세요.')))
      return
    }
    const list = state.conversations || []
    if (!list.length) {
      content.append(element('p', t('Saved chats appear here after your first exchange with a coordinator.', '조정자와 첫 대화를 주고받으면 여기에 저장됩니다.')))
      return
    }
    const search = element('input')
    search.type = 'search'
    search.placeholder = t('Find a chat', '대화 찾기')
    search.setAttribute('aria-label', search.placeholder)
    const results = element('div')
    content.append(search, results)
    function navigate(event) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const { key, currentTarget } = event
      if (key === 'Enter' && currentTarget === search && search.value.trim()) {
        const matches = results.querySelectorAll('button')
        if (matches.length !== 1) return
        event.preventDefault()
        matches[0].click()
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        const controls = [search, ...results.querySelectorAll('button')]
        const next = controls[controls.indexOf(currentTarget) + (key === 'ArrowDown' ? 1 : -1)]
        if (!next) return
        event.preventDefault()
        next.focus()
      }
    }
    const draw = () => {
      results.replaceChildren()
      const query = search.value.toLowerCase().trim()
      for (const entry of list) {
        if (!entry.title.toLowerCase().includes(query)) continue
        const current = state.conversation === entry.id
        const date = new Date(entry.at).toLocaleString(t('en-US', 'ko-KR'), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        const info = [date, names[entry.provider] || retired[entry.provider]].filter(Boolean).join(' · ')
        const button = element('button')
        const label = element('span', entry.title || t('Untitled chat', '제목 없는 대화'))
        label.append(element('small', info))
        button.append(icon(current ? 'check' : 'recent'), label)
        button.setAttribute('aria-current', String(current))
        button.onkeydown = navigate
        button.onclick = () => {
          dialog.close()
          if (!current) send('conversation', { id: entry.id })
        }
        results.append(button)
      }
      if (!results.children.length) results.append(element('p', t('No matching chats.', '검색 결과가 없습니다.')))
    }
    search.onkeydown = navigate
    search.oninput = draw
    draw()
    search.focus()
  }
  function share() {
    open(t('Share with coordinator', '조정자에게 공유'))
    const note = element('textarea')
    note.rows = 3
    note.maxLength = 12000
    note.placeholder = t('Question or instructions (optional)', '질문 또는 요청 (선택)')
    note.setAttribute('aria-label', note.placeholder)
    content.append(element('p', t('This sends the last local result to ', '직전 로컬 결과를 다음 조정자에게 보냅니다 · ') + names[state.provider]), note)
    item('send', t('Send result', '결과 전송'), () => submit('/share ' + note.value.trim())).className = 'primary'
    note.focus()
  }
  function clear() {
    open(t('Clear this conversation?', '이 대화를 지울까요?'))
    content.append(element('p', t('Use New chat to keep this conversation for later.', '대화를 보관하려면 새 대화를 시작하세요.')))
    item('arrow', t('Clear conversation', '대화 지우기'), () => submit('/clear'))
  }
  function openActions() {
    const run = command => () => submit(command)
    const project = action => () => send('project', { action })
    open(t('Actions', '기능'))
    heading(t('Team', '에이전트 팀'))
    item('spark', t('Choose coordinator and model', '조정자와 모델 선택'), () => $('#provider').click())
    if (state.canShare && state.provider) item('send', t('Share the last local result…', '직전 로컬 결과 공유…'), share)
    item('group', t('Check agent availability', '에이전트 상태 확인'), run('/agents'))
    heading(t('Progress and decisions', '진행 상황과 결정'))
    if (state.questions) item('arrow', t('Reply to workers', '구현 담당에게 답변'), () => panel.jump(state.questions.work))
    item('list', t('See remaining tasks', '남은 작업 보기'), panel.openTasks)
    item('spark', t('Compare choices', '후보 비교'), panel.openGallery)
    item('list', t('Show choices in chat', '대화에 선택 목록 표시'), run('/choices'))
    item('check', t('Show all assignments', '전체 배정 현황 보기'), run('/status'))
    item('list', t('Show progress in chat', '대화에 진행 상황 표시'), run('/monitor'))
    item('list', t('Show task dependencies', '작업 의존성 보기'), run('/board'))
    heading(t('Project', '프로젝트'))
    item('plus', t('New project…', '새 프로젝트 시작…'), project('create'))
    item('directory', t('Registered projects…', '등록 프로젝트…'), project('projects'))
    item('settings', t('Global setup…', '전역 설정 시작…'), project('setup'))
    item('plus', t('Install or update global CLI…', 'CLI 전역 설치 또는 업데이트…'), project('installGlobal'))
    item('settings', t('Edit project settings', '프로젝트 설정 변경'), project('settings'))
    item('settings', t('Edit global settings', '전역 설정 변경'), project('globalSettings'))
    item('list', t('Show effective settings', '적용된 설정 보기'), run('/config'))
    item('file', t('Open task documents', '작업 문서 열기'), project('tasks'))
    item('plus', t('Install skills…', '스킬 설치…'), project('install'))
    item('check', t('Check installed skills', '설치된 스킬 확인'), project('check'))
    heading(t('Conversation', '대화'))
    item('recent', t('Chat history', '대화 기록'), openHistory)
    item('list', t('Coordinator usage', '조정자 사용량'), run('/usage'))
    item('list', t('Keyboard commands', '키보드 명령어'), run('/help'))
    item('close', t('Clear conversation…', '대화 지우기…'), clear)
  }
  $('#newChat').onclick = () => send('new')
  $('#actions').onclick = openActions
  history.onclick = openHistory
  $('#closeMenu').onclick = () => dialog.close()
  dialog.onclick = event => { if (event.target === dialog) dialog.close() }
  return {
    sync({ gate, reset, changed }) {
      const busy = gate || state.active || state.approval || state.connection !== 'ready'
      if (reset || changed || busy) dialog.close()
      toolbar.hidden = gate
      $('#historyWarning').hidden = gate || !state.historyUnavailable
      const title = state.conversations?.find(chat => chat.id === state.conversation)?.title
      $('#history span').textContent = title || t('Chat history', '대화 기록')
      history.title = title || t('Chat history', '대화 기록')
      history.disabled = !!busy
      $('#actions').disabled = !!busy
      $('#newChat').disabled = !!state.active
    },
  }
}
