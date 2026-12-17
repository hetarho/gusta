'use strict'
const vscode = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const names = { claude: 'Claude', codex: 'Codex', google: 'Google', openrouter: 'OpenRouter', ollama: 'Ollama', pi: 'Pi' }
const input = $('#input')
const historyBox = $('#messages')
let state = {}, team = false, pending = false, keepDraft = false
let scouts = []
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
      const copy = element('button', '코드 복사', 'copy')
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(code); copy.textContent = '복사했습니다' }
        catch { copy.textContent = '직접 선택해 복사하세요' }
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
    const mine = item.who === '나'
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
function updateComposer() {
  const busy = state.active || pending || state.connection !== 'ready'
  $('#team').ariaPressed = String(team)
  $('#team').disabled = busy
  $('#choices').hidden = !team
  $('#provider').disabled = busy
  const access = $('#access')
  access.hidden = team || !localTool(state.provider)
  access.disabled = busy
  access.dataset.mode = state.access || ''
  access.textContent = modeNames[state.access] || (state.defaultAccess ? '권한 선택' : '읽기 전용')
  access.title = state.defaultAccess ? '조정자 권한 변경 · 새 대화 시작' : '권한을 선택하려면 프로젝트의 GUSTA CLI를 업데이트하세요.'
  $('#implement').disabled = busy
  const label = team ? '여러 에이전트에게 보낼 질문' : state.provider ? names[state.provider] + '에게 메시지 보내기' : '메시지를 입력하세요'
  input.placeholder = label
  $('#submit').disabled = !state.active && (busy || !input.value.trim() || team && !scouts.length)
  $('#submit').title = state.active ? '응답 중단 (Esc)' : '보내기 (Enter)'
  $('#submit').setAttribute('aria-label', $('#submit').title)
  $('#submit use').setAttribute('href', state.active ? '#square' : '#send')
  $('#retry').hidden = busy || !state.nextRound?.retry || team
  $('#crosscheck').hidden = busy || !state.nextRound?.check || team
  $('#share').hidden = busy || !state.provider || !state.canShare || team
}
function scrollEnd() { historyBox.scrollTop = historyBox.scrollHeight }
function nearEnd() { return historyBox.scrollHeight - historyBox.clientHeight - historyBox.scrollTop < 55 }

const picker = agentPicker(), panel = workPanel()

function setScouts(next) {
  scouts = next
  agentListView($('#participants'), '조사', scouts, 8, setScouts)
  updateComposer()
}
function startScout(active) {
  team = active
  setScouts(scouts)
  input.focus()
}

function render(next) {
  const reset = state.generation !== next.generation
  const stick = reset || nearEnd() || !state.active && next.active
  const done = state.active && !next.active
  if (reset) {
    if (!keepDraft) input.value = ''
    keepDraft = false
    team = false
    pending = false
    picker.reset()
    scouts = [{ provider: 'claude' }, { provider: 'codex' }]
    $('#thread').replaceChildren()
    delete $('#thread').dataset.revision
  }
  state = next
  $('#folder span').textContent = state.folder ? (state.remote ? '원격 · ' : '') + state.folder : '프로젝트 선택'
  $('#folder').title = state.multiple ? '폴더 전환 · 새 대화 시작' : state.folder || '폴더 열기'
  $('#folder').disabled = !!state.active || !state.trusted || !!state.folder && !state.multiple
  const gate = !state.trusted || !state.folder || ['idle','connecting'].includes(state.connection)
  $('#startup').hidden = !gate
  panel.sync({ gate, reset })
  if (gate) {
    $('#startup p').textContent = !state.trusted ? '이 폴더를 신뢰하면 GUSTA를 사용할 수 있습니다.' : !state.folder ? '대화할 프로젝트를 열어 주세요.' : 'GUSTA에 연결하는 중…'
    $('#action').hidden = !!state.trusted && !!state.folder
    $('#action').textContent = !state.trusted ? '작업 영역 신뢰 관리' : state.multiple ? '프로젝트 선택' : '폴더 열기'
    return
  }
  pending = false
  const offline = state.connection === 'offline'
  $('#welcome').hidden = !!state.messages.length || !!state.active || offline
  showAgent($('#provider'), state, '조정자 선택')
  $('#provider').setAttribute('aria-label', state.provider ? '조정자 선택 · ' + $('#provider').title : '조정자 선택')
  if (offline || state.active || state.approval) $('#picker').close()
  $('#reconnect').hidden = !offline
  $('#approval').hidden = !state.approval
  $('#composer').hidden = !!state.approval || offline
  const approval = state.approval
  if (approval && $('#approval').dataset.id !== approval.id) {
    $('#approval').dataset.id = approval.id
    $('#approval pre').textContent = approval.preview
    $('#approval pre').scrollTop = 0
    $('#approve').textContent = ({ reply: '승인하고 전달', start: '승인하고 만들기', stop: '승인하고 중단', check: '승인하고 등록' })[approval.action] || '승인하고 실행'
    $('#reject').focus({ preventScroll: true })
  }
  hint(state.error)
  renderMessages()
  $('#waiting').hidden = !state.active
  $('#waiting strong').textContent = names[state.speaker] || 'GUSTA'
  $('#waiting .partial').textContent = state.partial
  $('#waiting small').textContent = state.scouts.length ? '탐색 결과를 모으는 중…' : state.speaker === 'GUSTA' ? '처리 중…' : '답변을 기다리는 중…'
  const status = { running: '탐색 중', completed: '완료', failed: '실패', cancelled: '중단' }
  $('#scouts').replaceChildren(...state.scouts.map(slot => {
    const row = element('div', '#' + slot.slot + '  ' + names[slot.provider] + (slot.model ? ' · ' + slot.model : ''))
    row.append(element('span', status[slot.status]))
    return row
  }))
  updateComposer()
  if (stick) scrollEnd()
  if ((done || reset || state.connection === 'ready' && !state.messages.length) && !panel.visible() && !$('#picker').open) input.focus()
}

function submit(text, fromInput = false, expectedDecision) {
  text = text.trim()
  if (!text || state.active || state.approval || pending || state.connection !== 'ready') return
  if (fromInput && team) {
    const tools = scouts.map(agentToken)
    if (!tools.length) return hint('한 개 이상의 도구를 선택해 주세요.')
    text = '/scout ' + tools.join(',') + ' ' + text
  }
  if (text.length > 24000) return hint('한 번에 24,000자까지 보낼 수 있습니다.')
  if (!text.startsWith('/') && (!state.provider || needsModel(state.provider) && !state.model || localTool(state.provider) && state.defaultAccess && !state.access)) {
    $('#provider').click()
    return
  }
  send('submit', { text, expectedDecision })
  if (fromInput) {
    input.value = ''
    team = false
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
$('#folder').onclick = () => send('folder')
$('#action').onclick = () => send(state.trusted ? 'folder' : 'trust')
$('#access').onclick = $('#provider').onclick = () => picker.open('조정자', state, choice => {
  if (choice.provider === state.provider && choice.model === state.model && choice.access === state.access) return input.focus()
  keepDraft = true
  send('provider', choice)
})
$('#reconnect').onclick = () => send('new')
$('#team').onclick = () => startScout(!team)
$('#invite').onclick = () => startScout(true)
$('#endScout').onclick = () => startScout(false)
$('#implement').onclick = $('#openBoard').onclick = () => { startScout(false); panel.assign(input.value.trim()) }
for (const button of $$('[data-send]')) button.onclick = () => submit(button.dataset.send)
$('#share').onclick = () => submit('/share 공통점과 의견 차이를 구분해서 정리하고 다음 단계를 추천해 줘')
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
