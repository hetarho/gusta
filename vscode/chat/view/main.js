'use strict'
const vscode = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const names = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity (agy)' }
const input = $('#input')
const historyBox = $('#messages')
let state = {}, mode = 'chat', pending = false, keepDraft = false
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

function renderMessages(previous = []) {
  const thread = $('#thread')
  if (thread.dataset.revision === String(state.revision)) return
  // The host may trim old rows as it appends. Keep the overlapping rows in place
  // so selections and focused code controls survive the latest revision.
  const same = (a, b) => b && a.who === b.who && a.text === b.text && a.error === b.error
  const start = thread.dataset.revision === undefined ? -1 : previous.findIndex((item, i) =>
    previous.length - i <= state.messages.length && same(item, state.messages[0]) &&
    previous.slice(i).every((row, j) => same(row, state.messages[j])))
  if (start < 0) thread.replaceChildren()
  else for (let i = 0; i < start; i++) thread.firstChild.remove()
  thread.dataset.revision = String(state.revision)
  for (const item of state.messages.slice(start < 0 ? 0 : previous.length - start)) {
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
  return localTool(state.provider) && ['acceptEdits', 'bypass'].includes(state.access)
}
function updateComposer() {
  const busy = state.active || pending || state.connection !== 'ready'
  const yammy = mode === 'yammy'
  $('#yammy').ariaPressed = String(yammy)
  $('#yammy').disabled = busy
  $('#yammyInfo').hidden = !yammy
  if (yammy) {
    const info = canRunYammy()
      ? t('Your selected model coordinates Yammy. Project agents prepare improvements on separate branches and may push them.', '선택한 모델이 Yammy를 조정합니다. 프로젝트 설정에 따라 하위 에이전트가 별도 브랜치에 개선안을 만들고 원격에 올릴 수 있습니다.')
      : t('Choose Claude, Codex or Antigravity (agy) with Edit or Bypass access.', 'Claude, Codex 또는 Antigravity (agy)를 편집이나 바이패스 권한으로 선택하세요.')
    if ($('#yammyHint').textContent !== info) $('#yammyHint').textContent = info
  }
  $('#provider').disabled = busy
  const label = state.provider ? t('Message ' + names[state.provider], names[state.provider] + '에게 메시지 보내기') : t('Write a message', '메시지를 입력하세요')
  input.placeholder = yammy ? t('Time or focus (leave blank for defaults)', '시간이나 관심 영역 (비우면 설정값 사용)') : label
  $('#submit').disabled = !state.active && (busy || !yammy && !input.value.trim() && !attached.length)
  const yammyAction = canRunYammy() ? t('Send to Yammy (Enter)', 'Yammy로 보내기 (Enter)') : t('Choose a coordinator', '조정자 선택')
  $('#submit').title = state.active ? t('Stop (Esc)', '응답 중단 (Esc)') : yammy ? yammyAction : t('Send (Enter)', '보내기 (Enter)')
  $('#submit').setAttribute('aria-label', $('#submit').title)
  $('#submit use').setAttribute('href', state.active ? '#square' : '#send')
  $('#share').hidden = busy || !state.provider || !state.canShare
}

// A null position follows the latest reply. Hidden panels have no usable scroll range.
const jumpLatest = $('#jumpLatest')
let readingTop = null, lastScroll = null
function chatVisible() {
  return !document.hidden && !$('#chat').hidden && historyBox.clientHeight > 0 &&
    historyBox.clientWidth !== 0 && historyBox.scrollHeight > 0
}
// A scroll event can trail a host message or a resize. Read movement before
// changing the transcript, ignoring events from our own last scroll.
function captureChatScroll() {
  if (!lastScroll || !chatVisible()) return
  const { scrollTop, clientHeight, scrollHeight } = historyBox
  if (scrollTop === lastScroll.top) return
  const returned = scrollTop > lastScroll.top && Math.abs(scrollTop - lastScroll.end) <= 1
  readingTop = returned || scrollHeight - clientHeight - scrollTop <= 1 ? null : scrollTop
}
function syncChatScroll() {
  if (!chatVisible()) {
    lastScroll = null
    jumpLatest.hidden = true
    return
  }
  if (!state.active && !state.messages?.length) {
    readingTop = lastScroll = null
    jumpLatest.hidden = true
    return
  }
  if (!lastScroll || readingTop === null) historyBox.scrollTop = readingTop ?? historyBox.scrollHeight
  // scrollTop can be fractional while the element dimensions are rounded.
  lastScroll = { top: historyBox.scrollTop, end: historyBox.scrollHeight - historyBox.clientHeight }
  readingTop = lastScroll.end - lastScroll.top > 1 ? lastScroll.top : null
  jumpLatest.hidden = readingTop === null
}
function refreshChatScroll() {
  captureChatScroll()
  syncChatScroll()
}
historyBox.onscroll = refreshChatScroll
jumpLatest.onclick = () => {
  if (jumpLatest.hidden || !chatVisible()) return
  if (document.activeElement === jumpLatest) {
    const target = state.approval ? $('#reject') : historyBox
    target.focus({ preventScroll: true })
  }
  readingTop = null
  syncChatScroll()
}
document.addEventListener?.('visibilitychange', refreshChatScroll)
if (typeof ResizeObserver === 'function') new ResizeObserver(refreshChatScroll).observe(historyBox)
else window.addEventListener('resize', refreshChatScroll)

// Each image is fitted on this machine to the size the CLI accepts in one frame.
// The long edge stays within what the coordinators read at full detail.
const attached = []
let adding = Promise.resolve()
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
function encoded(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
async function fitImage(file, limit) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && IMAGE_TYPES.includes(file.type) && file.size <= limit) return file
    let width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale))
    for (let attempt = 0; attempt < 5; attempt++) {
      for (const [type, quality] of [['image/png'], ['image/jpeg', 0.9], ['image/jpeg', 0.75]]) {
        const canvas = element('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        // JPEG has no transparency: keep transparent areas white, not black.
        if (type === 'image/jpeg') {
          context.fillStyle = '#fff'
          context.fillRect(0, 0, width, height)
        }
        context.drawImage(bitmap, 0, 0, width, height)
        const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality))
        if (blob && blob.size <= limit) return blob
      }
      width = Math.max(1, Math.round(width * 0.75))
      height = Math.max(1, Math.round(height * 0.75))
    }
    return null
  } finally { bitmap.close() }
}
function drawImages() {
  const list = $('#attachments')
  list.replaceChildren()
  list.hidden = !attached.length
  attached.forEach((item, index) => {
    const label = t('Image ' + (index + 1), '이미지 ' + (index + 1))
    const figure = element('figure')
    const image = element('img')
    image.src = item.url
    image.alt = label
    const remove = element('button')
    remove.type = 'button'
    remove.title = t('Remove ' + label, label + ' 빼기')
    remove.setAttribute('aria-label', remove.title)
    remove.append(icon('close'))
    remove.onclick = () => {
      URL.revokeObjectURL(item.url)
      attached.splice(index, 1)
      drawImages()
      input.focus()
    }
    figure.append(image, element('span', String(index + 1)), remove)
    list.append(figure)
  })
  updateComposer()
}
function clearImages() {
  for (const item of attached.splice(0)) URL.revokeObjectURL(item.url)
  drawImages()
}
function addImages(files) {
  adding = adding.then(async () => {
    const limit = state.images
    if (!limit) return hint(t('Update GUSTA on the project machine to send images.', '이미지를 보내려면 프로젝트가 있는 기기의 GUSTA를 업데이트하세요.'))
    for (const file of files) {
      if (attached.length >= limit.count) {
        hint(t('Attach up to ' + limit.count + ' images to one message.', '한 메시지에 이미지를 ' + limit.count + '개까지 첨부할 수 있습니다.'))
        break
      }
      try {
        const blob = await fitImage(file, limit.bytes)
        if (!blob) {
          hint(t('This image is too large to send.', '이미지가 너무 커서 보낼 수 없습니다.'))
          continue
        }
        attached.push({ mediaType: blob.type, data: await encoded(blob), url: URL.createObjectURL(blob) })
      } catch { hint(t('Could not read this image.', '이미지를 읽지 못했습니다.')) }
    }
    drawImages()
  })
}

const picker = agentPicker(), gallery = choiceGallery(), panel = workPanel(), menus = chatMenus()

function setComposerMode(next) {
  mode = next
  hint('')
  updateComposer()
  input.focus()
}

function render(next) {
  const reset = state.generation !== next.generation
  const changed = state.language !== next.language
  if (changed) {
    localize(next.language)
    delete $('#thread').dataset.revision
  }
  const previous = state.messages
  const done = state.active && !next.active
  if (reset) {
    if (!keepDraft) {
      input.value = ''
      clearImages()
    }
    if (!keepDraft || mode !== 'yammy') mode = 'chat'
    keepDraft = false
    pending = false
    readingTop = null
    picker.reset()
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
  // A missing or outdated CLI is the way on: installing comes first, reconnecting after it.
  $('#offlineInstall').hidden = !state.trusted || state.connection !== 'offline'
  $('#offlineInstall').className = state.cli ? 'primary' : ''
  $('#reconnect').className = state.cli ? '' : 'primary'
  $('#offlineInstall').textContent = state.cli === 'outdated' ? t('Update GUSTA CLI', 'GUSTA CLI 업데이트') : state.cli === 'missing' ? t('Install GUSTA CLI', 'GUSTA CLI 설치') : t('Install global CLI', 'CLI 전역 설치')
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
  // The coordinator button carries its access too: the picker changes both.
  if (localTool(state.provider) && state.access) $('#provider').title += ' · ' + modeName(state.access)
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
    $('#approve').textContent = ({ reply: t('Approve and send', '승인하고 전달'), stop: t('Approve and stop', '승인하고 중단') })[approval.action] || t('Approve', '승인')
    $('#reject').focus({ preventScroll: true })
  }
  hint(state.error)
  renderMessages(previous)
  $('#waiting').hidden = !state.active
  $('#waiting strong').textContent = names[state.speaker] || 'GUSTA'
  $('#waiting .partial').textContent = state.partial
  $('#waiting small').textContent = state.speaker === 'GUSTA' ? t('Working…', '처리 중…') : t('Waiting for a response…', '답변을 기다리는 중…')
  updateComposer()
  syncChatScroll()
  const idleFocus = !document.activeElement || document.activeElement === document.body
  const welcome = !changed && !state.active && state.connection === 'ready' && !state.messages.length
  if ((reset || idleFocus && (done || welcome)) && readingTop === null && !state.approval &&
      chatVisible() && !$('#picker').open) input.focus({ preventScroll: true })
}

function submit(text, fromInput = false, expectedDecision) {
  text = text.trim()
  if (state.active || state.approval || pending || state.connection !== 'ready') return
  const images = fromInput ? attached.map(({ mediaType, data }) => ({ mediaType, data })) : []
  if (images.length && (mode === 'yammy' || text.startsWith('/'))) return hint(t('Send images with a message, not a command.', '이미지는 명령이 아닌 메시지와 함께 보내세요.'))
  if (fromInput) {
    const entry = /^[$/]gusta-yammy(?=\s|$)/
    if (mode === 'yammy' || entry.test(text)) {
      if (text.startsWith('/') && !entry.test(text)) return hint(t('Turn off Yammy to use other commands.', '다른 명령을 쓰려면 Yammy를 끄세요.'))
      if (!canRunYammy()) return $('#provider').click()
      text = ('/gusta-yammy ' + text.replace(entry, '').trim()).trimEnd()
    }
  }
  if (!text && !images.length) return
  if (text.length > 24000) return hint(t('Messages can contain up to 24,000 characters.', '한 번에 24,000자까지 보낼 수 있습니다.'))
  if (!text.startsWith('/') && (!state.provider || localTool(state.provider) && state.defaultAccess && !state.access)) {
    $('#provider').click()
    return
  }
  send('submit', { text, expectedDecision, ...(images.length ? { images } : {}) })
  if (fromInput) {
    input.value = ''
    clearImages()
    mode = 'chat'
  }
  pending = true
  updateComposer()
}

window.addEventListener('message', event => {
  const message = event.data
  if (message.type === 'state') {
    captureChatScroll()
    render(message)
  }
  if (message.type === 'focus') panel.chat()
  if (message.generation === state.generation) {
    if (message.type === 'models') picker.receive(message.models)
    if (message.type === 'choices') gallery.receive(message)
    if (message.type === 'monitor') panel.receive(message)
    if (message.type === 'questions') panel.questions(message.count)
    if (message.type === 'showQuestions') panel.jump(message.work)
    if (message.type === 'completed') panel.completed(message)
  }
  if (message.type === 'progress' && message.generation === state.generation) {
    captureChatScroll()
    $('#waiting .partial').textContent = message.text
    syncChatScroll()
  }
})
$('#language').onchange = () => send('language', { language: $('#language').value })
$('#startProject').onclick = () => send('project', { action: 'create' })
$('#globalInstall').onclick = $('#offlineInstall').onclick = () => send('project', { action: 'installGlobal' })
$('#folder').onclick = () => send('folder')
$('#action').onclick = () => send(state.trusted ? 'folder' : 'trust')
$('#provider').onclick = () => picker.open(state, choice => {
  if (choice.provider === state.provider && choice.model === state.model && choice.access === state.access) return input.focus()
  keepDraft = true
  send('provider', choice)
})
$('#reconnect').onclick = () => send('reconnect')
$('#yammy').onclick = () => setComposerMode(mode === 'yammy' ? 'chat' : 'yammy')
$('#openBoard').onclick = () => panel.openTasks()
for (const button of $$('[data-send]')) button.onclick = () => submit(button.dataset.send)
$('#share').onclick = () => submit('/share ' + t('Summarize this result and suggest next steps.', '이 결과를 요약하고 다음 단계를 추천해 줘'))
$('#approve').onclick = () => send('decision', { id: state.approval?.id, approve: true })
$('#reject').onclick = () => send('decision', { id: state.approval?.id, approve: false })
$('#submit').onclick = () => state.active ? send('interrupt') : submit(input.value, true)
input.oninput = () => { hint(''); updateComposer() }
// Paste or drop images as in the agent CLIs. They go with the next message.
const imageFiles = list => [...(list ?? [])].filter(file => file.type.startsWith('image/'))
input.onpaste = event => {
  const files = imageFiles(event.clipboardData?.files)
  if (!files.length) return
  event.preventDefault()
  addImages(files)
}
$('#box').ondragover = event => {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  $('#box').classList.add('dropping')
}
$('#box').ondragleave = () => $('#box').classList.remove('dropping')
$('#box').ondrop = event => {
  $('#box').classList.remove('dropping')
  const files = imageFiles(event.dataTransfer?.files)
  if (!files.length) return
  event.preventDefault()
  addImages(files)
}
input.onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    submit(input.value, true)
  } else if (e.key === 'Escape' && state.active) send('interrupt')
}
send('ready')
