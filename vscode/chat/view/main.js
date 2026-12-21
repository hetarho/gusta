'use strict'
const vscode = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const names = { claude: 'Claude', codex: 'Codex', google: 'Google · agy', openrouter: 'OpenRouter' }
const input = $('#input')
const historyBox = $('#messages')
let state = {}, mode = 'chat', pending = false, keepDraft = false
let scouts = [], files = []
const send = (type, data = {}) => vscode.postMessage({ type, generation: state.generation, ...data })

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}

// Model output is never HTML. Only plain text, inline code, emphasis and
// fenced code blocks are constructed, without remote images or command links.
function markdown(parent, text) {
  const pattern = /```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`|\*\*([^*\n]+)\*\*/g
  let start = 0
  for (const match of text.matchAll(pattern)) {
    parent.append(text.slice(start, match.index))
    if (match[1] !== undefined) {
      const code = match[1].replace(/\n$/, '')
      const copy = element('button', t('Copy code', '코드 복사'), 'copy')
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(code); copy.textContent = t('Copied', '복사했습니다') }
        catch { copy.textContent = t('Select and copy manually', '직접 선택해 복사하세요') }
      }
      parent.append(element('pre', code), copy)
    } else parent.append(element(match[2] ? 'code' : 'b', match[2] ?? match[3]))
    start = match.index + match[0].length
  }
  parent.append(text.slice(start))
}

function renderMessages() {
  const thread = $('#thread')
  if (thread.dataset.revision === String(state.revision)) return
  thread.replaceChildren()
  thread.dataset.revision = String(state.revision)
  for (const item of state.messages) {
    const mine = item.who === 'user'
    const row = element('article', null, mine ? 'mine' : item.error ? 'error' : '')
    if (!mine) row.append(element('strong', names[item.who] || 'GUSTA'))
    if (mine || item.error || !names[item.who]) row.append(item.text)
    else markdown(row, item.text)
    thread.append(row)
  }
}

function hint(text) {
  $('#notice').textContent = text
  $('#notice').hidden = !text
}
function canRunYammy() {
  return state.agyYammy || localTool(state.provider) && ['acceptEdits', 'bypass'].includes(state.access)
}
function updateComposer() {
  const busy = state.active || pending || state.connection !== 'ready'
  const team = mode === 'research', yammy = mode === 'yammy'
  $('#team').ariaPressed = String(team)
  $('#team').disabled = busy
  $('#choices').hidden = !team
  $('#yammy').ariaPressed = String(yammy)
  $('#yammy').disabled = busy
  $('#yammyInfo').hidden = !yammy
  if (yammy) {
    const info = state.agyYammy
      ? t('Your selected agy model coordinates Yammy. Subagents follow project settings. Review permissions before running.', '선택한 agy 모델이 Yammy를 조정합니다. 하위 에이전트는 프로젝트 설정을 따릅니다. 전송 후 권한을 확인하세요.')
      : canRunYammy()
      ? t('Your selected model coordinates Yammy. Project agents prepare improvements on separate branches and may push them.', '선택한 모델이 Yammy를 조정합니다. 프로젝트 설정에 따라 하위 에이전트가 별도 브랜치에 개선안을 만들고 원격에 올릴 수 있습니다.')
      : t('Choose Google · agy, or Claude or Codex with Edit or Bypass access.', 'Google · agy를 선택하거나 Claude 또는 Codex에 편집이나 바이패스 권한을 설정하세요.')
    if ($('#yammyHint').textContent !== info) $('#yammyHint').textContent = info
  }
  $('#provider').disabled = busy
  const access = $('#access')
  access.hidden = team || !localTool(state.provider)
  access.disabled = busy
  access.dataset.mode = state.access || ''
  access.textContent = modeName(state.access) || (state.defaultAccess ? t('Access', '권한 선택') : t('Read only', '읽기 전용'))
  access.title = state.defaultAccess ? t('Change coordinator access', '조정자 권한 변경') : t('Update the project CLI to choose access.', '권한을 선택하려면 프로젝트의 GUSTA CLI를 업데이트하세요.')
  $('#implement').disabled = busy
  const label = team ? t('Ask the research team', '여러 에이전트에게 보낼 질문') : state.provider ? t('Message ' + names[state.provider], names[state.provider] + '에게 메시지 보내기') : t('Write a message', '메시지를 입력하세요')
  input.placeholder = yammy ? t('Time or focus (leave blank for defaults)', '시간이나 관심 영역 (비우면 설정값 사용)') : label
  $('#submit').disabled = !state.active && (busy || !yammy && !input.value.trim() || team && !scouts.length)
  const yammyAction = state.agyYammy ? t('Review agy request (Enter)', 'agy 실행안 확인 (Enter)')
    : canRunYammy() ? t('Send to Yammy (Enter)', 'Yammy로 보내기 (Enter)') : t('Choose a coordinator', '조정자 선택')
  $('#submit').title = state.active ? t('Stop (Esc)', '응답 중단 (Esc)') : yammy ? yammyAction : t('Send (Enter)', '보내기 (Enter)')
  $('#submit').setAttribute('aria-label', $('#submit').title)
  $('#submit use').setAttribute('href', state.active ? '#square' : '#send')
  $('#retry').hidden = busy || !state.nextRound?.retry || team
  $('#crosscheck').hidden = busy || !state.nextRound?.check || team
  $('#share').hidden = busy || !state.provider || !state.canShare || team
}
function scrollEnd() { historyBox.scrollTop = historyBox.scrollHeight }
function nearEnd() { return historyBox.scrollHeight - historyBox.clientHeight - historyBox.scrollTop < 55 }

const picker = agentPicker(), gallery = choiceGallery(), panel = workPanel(), menus = chatMenus()

function showFiles() {
  const useFiles = scouts.some(agent => agent.provider === 'google')
  $('#attachments').hidden = !useFiles
  if (!useFiles) files = []
  $('#includedFiles').replaceChildren(...files.map(file => {
    const remove = element('button')
    remove.append(element('span', file), icon('close'))
    remove.setAttribute('aria-label', t('Remove ', '제외 · ') + file)
    remove.onclick = () => { files = files.filter(path => path !== file); showFiles() }
    return remove
  }))
}
function setScouts(next) {
  scouts = next
  showFiles()
  agentListView($('#participants'), 'research', scouts, 8, setScouts)
  updateComposer()
}
function setComposerMode(next) {
  mode = next
  if (mode !== 'research') files = []
  hint('')
  setScouts(scouts)
  input.focus()
}

function render(next) {
  const reset = state.generation !== next.generation
  const changed = state.language !== next.language
  if (changed) {
    localize(next.language)
    delete $('#thread').dataset.revision
  }
  const stick = reset || nearEnd() || !state.active && next.active
  const done = state.active && !next.active
  if (reset) {
    if (!keepDraft) input.value = ''
    if (!keepDraft || mode !== 'yammy') mode = 'chat'
    keepDraft = false
    files = []
    pending = false
    picker.reset()
    scouts = [{ provider: 'claude' }, { provider: 'codex' }]
    $('#thread').replaceChildren()
    delete $('#thread').dataset.revision
  }
  state = next
  $('#folder span').textContent = state.folder ? (state.remote ? t('Remote · ', '원격 · ') : '') + state.folder : t('Choose project', '프로젝트 선택')
  $('#folder').title = state.multiple ? t('Switch projects in a new chat', '폴더 전환 · 새 대화 시작') : state.folder || t('Open folder', '폴더 열기')
  $('#folder').disabled = !!state.active || !state.trusted || !!state.folder && !state.multiple
  const gate = !state.trusted || !state.folder || ['idle','connecting'].includes(state.connection)
  $('#startup').hidden = !gate
  $('#startProject').hidden = $('#globalInstall').hidden = !state.trusted || !!state.folder
  $('#offlineInstall').hidden = !state.trusted || state.connection !== 'offline'
  if (changed && mode === 'research') setScouts(scouts)
  menus.sync({ gate, reset, changed })
  panel.sync({ gate, reset, changed })
  gallery.sync({ gate, reset, changed })
  if (gate) {
    $('#startup p').textContent = !state.trusted ? t('Trust this folder to use GUSTA.', '이 폴더를 신뢰하면 GUSTA를 사용할 수 있습니다.') : !state.folder ? t('Open a project folder to get started.', '대화할 프로젝트를 열어 주세요.') : t('Connecting to GUSTA…', 'GUSTA에 연결하는 중…')
    $('#action').hidden = !!state.trusted && !!state.folder
    $('#action').textContent = !state.trusted ? t('Manage Workspace Trust', '작업 영역 신뢰 관리') : state.multiple ? t('Choose project', '프로젝트 선택') : t('Open folder', '폴더 열기')
    return
  }
  pending = false
  const offline = state.connection === 'offline'
  $('#welcome').hidden = !!state.messages.length || !!state.active || offline
  showAgent($('#provider'), state, t('Coordinator', '조정자 선택'))
  $('#provider').setAttribute('aria-label', state.provider ? t('Choose a coordinator · ', '조정자 선택 · ') + $('#provider').title : t('Coordinator', '조정자 선택'))
  if (offline || state.active || state.approval) $('#picker').close()
  $('#reconnect').hidden = !offline
  $('#approval').hidden = !state.approval
  $('#composer').hidden = !!state.approval || offline
  const approval = state.approval
  if (approval && (changed || $('#approval').dataset.id !== approval.id)) {
    $('#approval').dataset.id = approval.id
    $('#approval pre').textContent = approval.preview
    $('#approval pre').scrollTop = 0
    $('#approve').textContent = ({ yammy: t('Run with agy', 'agy로 실행'), reply: t('Approve and send', '승인하고 전달'), start: t('Approve and create', '승인하고 만들기'), stop: t('Approve and stop', '승인하고 중단'), check: t('Approve and save', '승인하고 등록') })[approval.action] || t('Approve and run', '승인하고 실행')
    $('#reject').focus({ preventScroll: true })
  }
  hint(state.error)
  renderMessages()
  $('#waiting').hidden = !state.active
  $('#waiting strong').textContent = names[state.speaker] || 'GUSTA'
  $('#waiting .partial').textContent = state.partial
  $('#waiting small').textContent = state.scouts.length ? t('Collecting reports…', '탐색 결과를 모으는 중…') : state.speaker === 'GUSTA' ? t('Working…', '처리 중…') : t('Waiting for a response…', '답변을 기다리는 중…')
  const status = { running: t('Researching', '탐색 중'), completed: t('Done', '완료'), failed: t('Failed', '실패'), cancelled: t('Stopped', '중단') }
  $('#scouts').replaceChildren(...state.scouts.map(slot => {
    const row = element('div', '#' + slot.slot + '  ' + names[slot.provider] + (slot.model ? ' · ' + slot.model : ''))
    row.append(element('span', status[slot.status]))
    return row
  }))
  updateComposer()
  if (stick) scrollEnd()
  if ((done || reset || !changed && state.connection === 'ready' && !state.messages.length) && !$('#chat').hidden && !$('#picker').open) input.focus()
}

function submit(text, fromInput = false, expectedDecision) {
  text = text.trim()
  if (state.active || state.approval || pending || state.connection !== 'ready') return
  if (fromInput && mode !== 'research') {
    const entry = /^[$/]gusta-yammy(?=\s|$)/
    if (mode === 'yammy' || entry.test(text)) {
      if (text.startsWith('/') && !entry.test(text)) return hint(t('Turn off Yammy to use other commands.', '다른 명령을 쓰려면 Yammy를 끄세요.'))
      if (!canRunYammy()) return $('#provider').click()
      text = ('/gusta-yammy ' + text.replace(entry, '').trim()).trimEnd()
    }
  }
  if (!text) return
  if (fromInput && mode === 'research') {
    const tools = scouts.map(agentToken)
    if (!tools.length) return hint(t('Choose at least one agent.', '한 개 이상의 도구를 선택해 주세요.'))
    if (/^--context(?:\s|$)/.test(text)) return hint(t('Choose files using the file picker.', '파일 선택 버튼으로 파일을 추가하세요.'))
    text = '/scout ' + tools.join(',') + files.map(file => ' --context ' + file).join('') + ' ' + text
  }
  if (text.length > 24000) return hint(t('Messages can contain up to 24,000 characters.', '한 번에 24,000자까지 보낼 수 있습니다.'))
  if (!text.startsWith('/') && (!state.provider || localTool(state.provider) && state.defaultAccess && !state.access)) {
    $('#provider').click()
    return
  }
  send('submit', { text, expectedDecision })
  if (fromInput) {
    input.value = ''
    mode = 'chat'
    files = []
  }
  pending = true
  updateComposer()
}

window.addEventListener('message', event => {
  const message = event.data
  if (message.type === 'state') render(message)
  if (message.type === 'focus') panel.chat()
  if (message.generation === state.generation) {
    if (message.type === 'models') picker.receive(message.models)
    if (message.type === 'files' && mode === 'research' && !state.active && !pending) {
      files = [...new Set([...files, ...message.paths])]
      showFiles()
    }
    if (message.type === 'choices') gallery.receive(message)
    if (message.type === 'monitor') panel.receive(message)
    if (message.type === 'questions') panel.questions(message.count)
    if (message.type === 'showQuestions') panel.jump(message.work)
    if (message.type === 'completed') panel.completed(message)
  }
  if (message.type === 'progress' && message.generation === state.generation) {
    const stick = nearEnd()
    $('#waiting .partial').textContent = message.text
    if (stick) scrollEnd()
  }
})
$('#language').onchange = () => send('language', { language: $('#language').value })
$('#startProject').onclick = () => send('project', { action: 'create' })
$('#globalInstall').onclick = $('#offlineInstall').onclick = () => send('project', { action: 'installGlobal' })
$('#folder').onclick = () => send('folder')
$('#action').onclick = () => send(state.trusted ? 'folder' : 'trust')
$('#access').onclick = $('#provider').onclick = () => picker.open('coordinator', state, choice => {
  if (choice.provider === state.provider && choice.model === state.model && choice.access === state.access) return input.focus()
  keepDraft = true
  send('provider', choice)
})
$('#reconnect').onclick = () => send('reconnect')
$('#pickFiles').onclick = () => send('files')
$('#team').onclick = () => setComposerMode(mode === 'research' ? 'chat' : 'research')
$('#yammy').onclick = () => setComposerMode(mode === 'yammy' ? 'chat' : 'yammy')
$('#invite').onclick = () => setComposerMode('research')
$('#endScout').onclick = () => setComposerMode('chat')
$('#implement').onclick = $('#openBoard').onclick = () => { setComposerMode('chat'); panel.assign(input.value.trim()) }
for (const button of $$('[data-send]')) button.onclick = () => submit(button.dataset.send)
$('#share').onclick = () => submit('/share ' + t('Summarize points of agreement, disagreements and your recommendation.', '공통점과 의견 차이를 구분하고 다음 단계를 추천해 줘'))
$('#approve').onclick = () => send('decision', { id: state.approval?.id, approve: true })
$('#reject').onclick = () => send('decision', { id: state.approval?.id, approve: false })
$('#submit').onclick = () => state.active ? send('interrupt') : submit(input.value, true)
input.oninput = () => { hint(''); updateComposer() }
input.onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    submit(input.value, true)
  } else if (e.key === 'Escape' && state.active) send('interrupt')
}
send('ready')
