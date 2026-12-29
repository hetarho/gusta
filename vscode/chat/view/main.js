'use strict'
const vscode = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const names = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity (agy)' }
// Named in earlier chats only.
const retired = { openrouter: 'OpenRouter' }
const input = $('#input')
const historyBox = $('#messages')
const yammyEntry = /^[$/]gusta-yammy(?=\s|$)/
let state = {}, mode = 'chat', pending = false
const send = (type, data = {}) => vscode.postMessage({ type, generation: state.generation, ...data })

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}

// The options of a question (ARCH-23). Once a message follows it, they only show which the owner answered.
// A question that takes several: an option is ticked, and Send under the options sends the ticked ones.
let answerable = []
function options({ choices, several }, later) {
  const box = element('div', null, 'options')
  // What another than the owner wrote answers nothing (ARCH-51).
  const answer = later.find(item => item.who === 'user' && !item.author)?.text.trim()
  const lines = several ? answer?.split('\n').map(line => line.trim()) ?? [] : [answer]
  const ticked = new Set(), open = later.every(item => item.author)
  const mark = (button, option, chosen) => {
    button.textContent = (chosen ? '✓ ' : '') + option
    button.className = chosen ? 'chosen' : ''
  }
  const sendTicked = open && several && element('button', t('Send', '보내기'), 'primary')
  for (const option of choices) {
    const chosen = lines.includes(option)
    const button = element('button')
    mark(button, option, chosen)
    if (chosen) button.setAttribute('aria-label', option + t(' (chosen)', ' (선택함)'))
    button.disabled = true
    if (open) {
      if (several) button.setAttribute('aria-pressed', 'false')
      button.onclick = !several ? () => submit(option) : () => {
        const on = !ticked.delete(option)
        if (on) ticked.add(option)
        mark(button, option, on)
        button.setAttribute('aria-pressed', String(on))
        sendTicked.disabled = !ticked.size
      }
      answerable.push(button)
    }
    box.append(button)
  }
  if (!sendTicked) return [box]
  sendTicked.disabled = true
  sendTicked.idle = () => !ticked.size
  sendTicked.onclick = () => submit(choices.filter(option => ticked.has(option)).join('\n'))
  answerable.push(sendTicked)
  return [box, sendTicked]
}

function renderMessages() {
  const thread = $('#thread')
  if (thread.dataset.revision === String(state.revision)) return
  thread.replaceChildren()
  thread.dataset.revision = String(state.revision)
  answerable = []
  for (const [index, item] of state.messages.entries()) {
    // The planning agent of a Yammy run stands on the owner's side with its name. A line of the server does not.
    const mine = item.who === 'user' && item.author !== 'server'
    const row = element('article', null, mine ? 'mine' : item.error ? 'error' : '')
    if (!mine) row.append(element('strong', names[item.who] || retired[item.who] || 'GUSTA'))
    if (item.author === 'planner') row.append(element('strong', t('planning agent', '기획 에이전트')))
    if (mine || item.error || !names[item.who]) row.append(item.text)
    else markdown(row, item.text)
    if (item.choices) row.append(...options(item, state.messages.slice(index + 1)))
    if (item.passed) row.append(element('small', item.passed.read ? t('Read', '읽음') : t('Passed on', '전달함'), 'passedMark'))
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
// A Yammy run this chat started. With an older CLI, Chat takes no message while it works.
const runWorking = () => state.run?.state === 'working'
function needsCoordinator() {
  return !state.provider || localTool(state.provider) && state.defaultAccess && !state.access
}
let summarized = ''
function clock(deadline) {
  const date = new Date(deadline ?? NaN)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(state.language === 'ko' ? 'ko' : 'en', { hour: '2-digit', minute: '2-digit' })
}
// The band stands above the composer. The card sums up an ended run under the last answer.
function showRun(offline) {
  const run = state.run
  $('#runBand').hidden = !runWorking() || offline
  // A run that cannot be read or stopped must not hold the chat. Closing stops nothing (ARCH-13).
  $('#runClose').hidden = !(runWorking() && (run.unreadable || run.stopFailed))
  if (runWorking()) {
    const { status, unreadable } = run, until = clock(status?.deadline)
    const words = unreadable ? [unreadable.reason || t('Unknown error', '알 수 없는 오류')]
      : status ? [until && t('until ' + until, until + '까지'), t('saved ' + status.saved, '저장 ' + status.saved),
        t('held ' + status.held, '보류 ' + status.held), status.step] : [t('working', '실행 중')]
    const line = ['Yammy', ...words].filter(Boolean).join(' · ')
    // A reason is read in full. The status stays on one line.
    $('#runStatus').className = unreadable ? 'full' : ''
    if ($('#runStatus').textContent !== line) $('#runStatus').textContent = $('#runStatus').title = line
  }
  const card = $('#runSummary')
  const summary = run?.state === 'ended' && !state.active && !offline ? run.summary : null
  card.hidden = !summary
  // Redraw only for a new result or language, so focus stays on its button.
  const next = summary ? state.language + JSON.stringify(summary) : ''
  if (summarized === next) return
  summarized = next
  card.replaceChildren()
  if (!summary) return
  const { saved, held, unavailable } = summary
  card.append(element('div', '✦ ' + t('Yammy run ended', 'Yammy 실행 종료'), 'eyebrow'),
    element('p', unavailable ? t('Could not list the saved candidates.', '저장한 후보를 불러오지 못했습니다.')
      : saved.length ? t('Saved candidates: ' + saved.length, '저장한 후보 ' + saved.length + '개') : t('No candidates were saved.', '저장한 후보가 없습니다.')))
  if (saved.length) {
    const list = element('ul')
    for (const title of saved) list.append(element('li', title || t('Untitled candidate', '제목 없는 후보')))
    card.append(list)
  }
  const choices = element('button', t('Open Choices', '선택 탭 열기'), 'primary')
  choices.onclick = () => $('#galleryTab').click()
  const actions = element('div', null, 'row')
  actions.append(choices)
  card.append(element('p', t('Held: ' + held, '보류 ' + held + '개')), actions)
}
// Messages sent during a turn and not yet delivered, in the order sent.
let queued = ''
function showQueued() {
  const list = state.waiting ?? []
  // Redraw only for a changed list or language, so focus stays on its buttons.
  const next = list.length ? state.language + JSON.stringify(list) : ''
  if (queued === next) return
  queued = next
  const box = $('#queued')
  box.replaceChildren()
  for (const { id, text } of list) {
    const row = element('article', null, 'mine queued')
    const mark = element('div', null, 'row queuedMark')
    const withdraw = element('button', t('Withdraw', '철회'))
    withdraw.onclick = () => send('withdraw', { id })
    mark.append(element('small', t('Waiting', '대기 중')), withdraw)
    row.append(element('div', text), mark)
    box.append(row)
  }
}
// What the engine would refuse with a notice instead of keeping it waiting. Unsent, the draft and images stay.
function cannotWait(text, images) {
  const waiting = state.waiting ?? []
  if (!state.canWait || !state.active && !waiting.length) return ''
  // An older CLI refuses them.
  if (images && !state.canWaitImages) return t('Images cannot wait. Send them after the response ends.', '이미지는 대기할 수 없습니다. 응답이 끝난 뒤 보내세요.')
  if (text.startsWith('/')) return state.active ? t('Commands cannot wait. Send this after the response ends.', '명령은 대기할 수 없습니다. 응답이 끝난 뒤 보내세요.') : ''
  // Passed messages that were not read may come back and wait too.
  const unread = state.messages.filter(({ passed }) => passed && !passed.read)
  return [...unread, ...waiting].map(entry => entry.text).concat(text).join('\n\n').length > 24000
    ? t('Waiting messages can contain up to 24,000 characters in total.', '대기 중인 메시지는 모두 합쳐 24,000자까지 보낼 수 있습니다.') : ''
}
function updateComposer() {
  // An older CLI takes nothing during a turn: the send button is its Stop.
  const stops = state.active && !state.canWait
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
  // An option answers only a free conversation: no turn, proposal or waiting message, and a CLI that takes a message.
  const held = busy || !!state.approval || !!state.waiting?.length || runWorking() && !state.canWait
  for (const button of answerable) button.disabled = held || !!button.idle?.()
  const label = state.provider ? t('Message ' + names[state.provider], names[state.provider] + '에게 메시지 보내기') : t('Write a message', '메시지를 입력하세요')
  input.placeholder = yammy ? t('Time or focus (leave blank for defaults)', '시간이나 관심 영역 (비우면 설정값 사용)') : label
  const status = imageQueue ? t('Preparing images…', '이미지 준비 중…') : ''
  if ($('#imageStatus').textContent !== status) $('#imageStatus').textContent = status
  $('#submit').disabled = !stops && (pending || state.connection !== 'ready' || !!imageQueue || !yammy && !input.value.trim() && !attached.length)
  const yammyAction = canRunYammy() ? t('Send to Yammy (Enter)', 'Yammy로 보내기 (Enter)') : t('Choose a coordinator', '조정자 선택')
  $('#submit').title = stops ? t('Stop (Esc)', '응답 중단 (Esc)') : yammy ? yammyAction : t('Send (Enter)', '보내기 (Enter)')
  $('#submit').setAttribute('aria-label', $('#submit').title)
  $('#submit use').setAttribute('href', stops ? '#square' : '#send')
  $('#stop').hidden = !(state.active && state.canWait)
  $('#share').hidden = busy || !state.provider || !state.canShare
}
// The waiting line names what the coordinator is doing and how long the turn has run.
const ACTIVITY = {
  thinking: ['Thinking', '생각하는 중'], answering: ['Writing the answer', '답변을 쓰는 중'],
  reading: ['Reading files', '파일을 읽는 중'], searching: ['Searching', '찾는 중'], editing: ['Editing files', '파일을 고치는 중'],
  running: ['Running a command', '명령을 실행하는 중'], web: ['Checking the web', '웹을 확인하는 중'],
  agent: ['Working with an agent', '에이전트와 작업하는 중'], tool: ['Using a tool', '도구를 쓰는 중'],
  waiting: ['Waiting for background work', '맡긴 작업을 기다리는 중'],
}
let since = 0, updated = 0, ticker = null
function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000)), minutes = Math.floor(seconds / 60)
  return minutes ? t(minutes + 'm ' + seconds % 60 + 's', minutes + '분 ' + seconds % 60 + '초') : t(seconds + 's', seconds + '초')
}
function showPlan() {
  const { plan, work, check } = state.snapshot || {}
  $('#turnPlan').hidden = !state.active || !(plan || work || check)
  $('#planCounts').hidden = !plan && !work
  $('#planSteps').hidden = !plan
  $('#planWork').hidden = !work
  $('#planCheck').hidden = !check
  if (plan || work) {
    const total = plan ? plan.steps.length : work.total
    const done = (plan || work).completed
    const title = plan ? t('Plan', '작업 계획') : t('Tasks integrated', '태스크 통합')
    const summary = title + ' · ' + done + '/' + total
    if ($('#planSummary').textContent !== summary) $('#planSummary').textContent = summary
    $('#planPercent').textContent = Math.floor(100 * done / total) + '%'
    $('#planBar').max = total
    $('#planBar').value = done
  }
  if (plan) {
    $('#planCurrent').textContent = plan.steps[plan.completed] ?? t('Plan complete', '계획 완료')
    $('#planList').textContent = plan.steps.map((step, index) =>
      (index < plan.completed ? '✓  ' : index === plan.completed ? '▶  ' : '○  ') + step).join('\n')
  }
  if (work) {
    const counts = [
      plan && t('Integrated ', '통합 ') + work.completed + '/' + work.total,
      work.running && t('Running ', '진행 ') + work.running,
      work.review && t('In review ', '검토 ') + work.review,
      work.blocked && t('Blocked ', '차단 ') + work.blocked,
    ].filter(Boolean)
    $('#planWork').hidden = !counts.length
    $('#planWork').textContent = counts.join(' · ')
  }
  if (check) {
    const phase = { prepare: t('Setup', '준비'), task: t('Task check', '태스크 검사'), unit: t('Unit check', '단위 검사'),
      group: t('Group check', '묶음 검사'), batch: t('Final check', '최종 검사'), ci: 'CI' }[check.tier]
    const output = check.bytes ? t('Output ', '출력 ') + (check.bytes < 1024 ? check.bytes + ' B' : Math.round(check.bytes / 1024) + ' KiB') +
      t(' · last output ' + duration(check.quiet) + ' ago', ' · 마지막 출력 ' + duration(check.quiet) + ' 전') : t('No output yet', '아직 출력 없음')
    $('#planCheck').textContent = phase + ' ' + check.index + '/' + check.total + ' · ' + duration(check.elapsed) + ' · ' + output
  }
}
function showWaiting() {
  const words = Object.hasOwn(ACTIVITY, state.activity ?? '') && ACTIVITY[state.activity]
  const label = words ? t(...words) : state.speaker === 'GUSTA' ? t('Working', '처리 중') : t('Waiting for a response', '답변을 기다리는 중')
  // Only the activity is announced. The ticking time stays out of the live region.
  if ($('#waiting .activity').textContent !== label + '…') $('#waiting .activity').textContent = label + '…'
  $('#waiting .elapsed').textContent = ' · ' + duration(Date.now() - since)
  const quiet = Date.now() - updated
  $('#turnQuiet').hidden = quiet < 30000
  if (quiet >= 30000) $('#turnQuiet').textContent = t('Last update ' + duration(quiet) + ' ago', '마지막 업데이트 ' + duration(quiet) + ' 전')
}
function trackWaiting(active, elapsed) {
  if (!active) {
    since = 0
    $('#turnPlan').hidden = $('#turnQuiet').hidden = true
    $('#planSteps').open = false
    $('#planList').textContent = $('#planCurrent').textContent = ''
    clearInterval(ticker)
    ticker = null
    return
  }
  since = Date.now() - (Number(elapsed) || 0)
  updated = Date.now() - (state.updateAge ?? elapsed ?? 0)
  ticker ??= setInterval(showWaiting, 1000)
  showPlan()
  showWaiting()
}

function scrollEnd() { historyBox.scrollTop = historyBox.scrollHeight }
function nearEnd() { return historyBox.scrollHeight - historyBox.clientHeight - historyBox.scrollTop < 55 }

// Each image is fitted on this machine to the size the CLI accepts in one frame.
// The long edge stays within what the coordinators read at full detail.
const attached = []
let imageQueue = null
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
  imageQueue = null
  for (const item of attached.splice(0)) URL.revokeObjectURL(item.url)
  drawImages()
}
async function addImages(files) {
  const limit = state.images
  if (!limit) return hint(t('Update GUSTA on the project machine to send images.', '이미지를 보내려면 프로젝트가 있는 기기의 GUSTA를 업데이트하세요.'))
  // A single loop drains successive pastes and drops. Clearing the draft detaches its queue.
  if (imageQueue) {
    imageQueue.push(...files)
    return
  }
  imageQueue = files
  updateComposer()
  for (const file of files) {
    if (attached.length >= limit.count) {
      hint(t('Attach up to ' + limit.count + ' images to one message.', '한 메시지에 이미지를 ' + limit.count + '개까지 첨부할 수 있습니다.'))
      break
    }
    try {
      const blob = await fitImage(file, limit.bytes)
      if (imageQueue !== files) return
      if (!blob) {
        hint(t('This image is too large to send.', '이미지가 너무 커서 보낼 수 없습니다.'))
        continue
      }
      const data = await encoded(blob)
      if (imageQueue !== files) return
      attached.push({ mediaType: blob.type, data, url: URL.createObjectURL(blob) })
    } catch {
      if (imageQueue !== files) return
      hint(t('Could not read this image.', '이미지를 읽지 못했습니다.'))
      continue
    }
    drawImages()
  }
  imageQueue = null
  updateComposer()
}

// Up and Down recall sent messages, as in a terminal. They survive a hidden or reloaded view.
// Past the newest entry the unsent draft comes back.
let sent = (vscode.getState?.()?.sent ?? []).filter(text => typeof text === 'string')
let recalled = -1, draft = ''
function remember(text) {
  if (!text) return
  sent = sent.filter(entry => entry !== text).concat(text).slice(-100)
  while (sent.length > 1 && sent.reduce((size, entry) => size + entry.length, 0) > 200000) sent.shift()
  vscode.setState?.({ ...vscode.getState?.(), sent })
  recalled = -1
  draft = ''
}
function recall(step) {
  const { value, selectionStart: start, selectionEnd: end } = input
  if (start !== end) return false
  if (step < 0 ? value.slice(0, start).includes('\n') : value.slice(end).includes('\n')) return false
  const next = recalled < 0 ? (step < 0 ? sent.length - 1 : -1) : recalled + step
  if (next < 0) return step < 0 && recalled >= 0
  if (recalled < 0) draft = value
  recalled = next < sent.length ? next : -1
  input.value = recalled < 0 ? draft : sent[recalled]
  // Keep the caret where the next press continues: a long entry opens at its top going up.
  const caret = step < 0 && input.value.includes('\n') ? 0 : input.value.length
  input.setSelectionRange?.(caret, caret)
  hint('')
  updateComposer()
  return true
}

const picker = agentPicker(), gallery = choiceGallery(), panel = workPanel(), menus = chatMenus(), setup = setupSheet()

function setComposerMode(next) {
  mode = next
  hint('')
  updateComposer()
  input.focus()
}

// Give back a request that was never sent, ahead of anything typed since.
function restoreDraft(text) {
  mode = yammyEntry.test(text) ? 'yammy' : 'chat'
  // The first line of a message keeps its indent, as when it was sent.
  const body = mode === 'yammy' ? text.replace(yammyEntry, '').trim() : text
  // A request given back twice stays there once.
  if (input.value !== body && !input.value.startsWith(body + '\n')) input.value = [body, input.value].filter(Boolean).join('\n')
  updateComposer()
  input.focus()
}

// A withdrawn message returns with its images, ahead of those attached since.
function restoreMessage({ text, images }) {
  attached.unshift(...images.map(({ mediaType, data }) => {
    const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0))
    return { mediaType, data, url: URL.createObjectURL(new Blob([bytes], { type: mediaType })) }
  }))
  drawImages()
  restoreDraft(text)
}

function render(next) {
  const reset = state.generation !== next.generation || state.trusted !== next.trusted
  const changed = state.language !== next.language
  if (changed) {
    localize(next.language)
    delete $('#thread').dataset.revision
  }
  const stick = reset || nearEnd() || !state.active && next.active
  const done = state.active && !next.active
  const keep = !reset || state.trusted && next.trusted && next.draftFrom === state.generation
  if (reset) {
    if (!keep) {
      input.value = ''
      mode = 'chat'
      clearImages()
    }
    pending = false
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
  setup.sync({ gate, reset, changed, keep })
  if (gate) {
    trackWaiting(false)
    showQueued()
    $('#startup p').textContent = !state.trusted ? t('Trust this folder to use GUSTA.', '이 폴더를 신뢰하면 GUSTA를 사용할 수 있습니다.') : !state.folder ? t('Open a project folder to get started.', '대화할 프로젝트를 열어 주세요.') : t('Connecting to GUSTA…', 'GUSTA에 연결하는 중…')
    $('#action').hidden = !!state.trusted && !!state.folder
    $('#action').textContent = !state.trusted ? t('Manage Workspace Trust', '작업 영역 신뢰 관리') : state.multiple ? t('Choose project', '프로젝트 선택') : t('Open folder', '폴더 열기')
    return
  }
  pending = false
  const offline = state.connection === 'offline'
  // With an older CLI a working run takes the composer's place.
  const taken = runWorking() && !state.canWait
  $('#welcome').hidden = !!state.messages.length || !!state.active || offline || !!state.run || !!state.waiting?.length
  showAgent($('#provider'), state, t('Coordinator', '조정자 선택'))
  // The coordinator button carries its access too: the picker changes both.
  if (localTool(state.provider) && state.access) $('#provider').title += ' · ' + modeName(state.access)
  $('#provider').setAttribute('aria-label', state.provider ? t('Choose a coordinator · ', '조정자 선택 · ') + $('#provider').title : t('Coordinator', '조정자 선택'))
  if (offline || state.active || state.approval || taken) $('#picker').close()
  $('#reconnect').hidden = !offline
  $('#approval').hidden = !state.approval || taken
  $('#composer').hidden = !!state.approval || offline || taken
  showRun(offline)
  const approval = state.approval
  if (approval && (changed || $('#approval').dataset.id !== approval.id)) {
    $('#approval').dataset.id = approval.id
    $('#approval pre').textContent = approval.preview
    $('#approval pre').scrollTop = 0
    $('#approve').textContent = ({ reply: t('Approve and send', '승인하고 전달'), stop: t('Approve and stop', '승인하고 중단') })[approval.action] || t('Approve', '승인')
    $('#reject').focus({ preventScroll: true })
  }
  hint(state.error)
  renderMessages()
  $('#waiting').hidden = !state.active
  $('#waiting strong').textContent = names[state.speaker] || 'GUSTA'
  $('#waiting .partial').textContent = state.partial
  trackWaiting(state.active, state.elapsed)
  showQueued()
  updateComposer()
  if (stick) scrollEnd()
  if ((done || reset || !changed && state.connection === 'ready' && !state.messages.length) && !$('#chat').hidden && !$('#picker').open) input.focus()
}

function submit(typed, fromInput = false, expectedDecision) {
  let text = typed.trim()
  // A server that keeps messages waiting takes the composer's message during a turn (ARCH-13).
  if (state.active && !(state.canWait && fromInput) || state.approval || pending || state.connection !== 'ready') return
  if (runWorking() && !state.canWait) {
    // A request from another tab waits in the composer until the run ends.
    if (!fromInput && text) restoreDraft(text)
    return hint(t('Yammy is still working. Wait for it to end or stop it.', 'Yammy가 실행 중입니다. 끝날 때까지 기다리거나 중단하세요.'))
  }
  if (fromInput && imageQueue) return
  const images = fromInput ? attached.map(({ mediaType, data }) => ({ mediaType, data })) : []
  if (fromInput) {
    const yammy = mode === 'yammy' || yammyEntry.test(text)
    if (images.length && (yammy || text.startsWith('/'))) return hint(t('Send images with a message, not a command.', '이미지는 명령이 아닌 메시지와 함께 보내세요.'))
    if (yammy) {
      if (text.startsWith('/') && !yammyEntry.test(text)) return hint(t('Turn off Yammy to use other commands.', '다른 명령을 쓰려면 Yammy를 끄세요.'))
      if (!canRunYammy()) return $('#provider').click()
      text = ('/gusta-yammy ' + text.replace(yammyEntry, '').trim()).trimEnd()
    }
  }
  if (!text && !images.length) return
  // The first line of a message keeps its indent: it can be code.
  if (!text.startsWith('/')) text = typed.trimEnd()
  if (text.length > 24000) return hint(t('Messages can contain up to 24,000 characters.', '한 번에 24,000자까지 보낼 수 있습니다.'))
  const refusal = cannotWait(text, images.length)
  if (refusal) return hint(refusal)
  if (!text.startsWith('/') && needsCoordinator()) {
    $('#provider').click()
    return
  }
  // A reconnect can change the CLI's limits after the images were prepared.
  if (images.length) {
    const limit = state.images
    if (!limit) return hint(t('This connection cannot send images. Remove the images to send your message.',
      '현재 연결에서는 이미지를 보낼 수 없습니다. 이미지를 빼고 메시지를 보내 주세요.'))
    if (images.length > limit.count) return hint(t('Remove extra images to stay within the limit of ' + limit.count + ' per message.',
      '한 번에 이미지를 ' + limit.count + '개까지 보낼 수 있습니다. 초과한 이미지를 빼 주세요.'))
    const large = images.findIndex(({ data }) => {
      const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
      return data.length / 4 * 3 - padding > limit.bytes
    })
    if (large !== -1) return hint(t('Remove image ' + (large + 1) + ' or attach a smaller version.',
      (large + 1) + '번 이미지를 빼거나 더 작은 이미지로 바꿔 주세요.'))
  }
  send('submit', { text, expectedDecision, ...(images.length ? { images } : {}) })
  if (fromInput) {
    remember(text)
    input.value = ''
    clearImages()
    mode = 'chat'
  }
  pending = true
  updateComposer()
}

window.addEventListener('message', event => {
  const message = event.data
  if (message.type === 'state') render(message)
  if (message.type === 'focus') panel.chat()
  if (message.generation === state.generation) {
    if (message.type === 'restore') restoreMessage(message)
    if (message.type === 'models') picker.receive(message.models)
    if (message.type === 'setup') setup.receive(message)
    if (message.type === 'choices') gallery.receive(message)
    if (message.type === 'monitor') panel.receive(message)
    if (message.type === 'questions') panel.questions(message.count)
    if (message.type === 'showQuestions') panel.jump(message.work)
    if (message.type === 'completed') panel.completed(message)
  }
  if (state.active && ['progress', 'plan'].includes(message.type) && message.generation === state.generation) {
    const stick = nearEnd()
    updated = Date.now()
    if (message.type === 'plan') {
      state.snapshot = message.snapshot
      showPlan()
    } else {
      $('#waiting .partial').textContent = message.text
      state.activity = message.activity
    }
    showWaiting()
    if (stick) scrollEnd()
  }
})
$('#language').onchange = () => send('language', { language: $('#language').value })
$('#startProject').onclick = () => send('project', { action: 'create' })
$('#globalInstall').onclick = $('#offlineInstall').onclick = () => send('project', { action: 'installGlobal' })
$('#folder').onclick = () => send('folder')
$('#action').onclick = () => send(state.trusted ? 'folder' : 'trust')
$('#provider').onclick = () => picker.open(state, choice => {
  if (choice.provider === state.provider && choice.model === state.model && choice.access === state.access) return input.focus()
  send('provider', choice)
})
$('#reconnect').onclick = () => send('reconnect')
$('#yammy').onclick = () => setComposerMode(mode === 'yammy' ? 'chat' : 'yammy')
$('#openBoard').onclick = () => panel.openTasks()
for (const button of $$('[data-send]')) button.onclick = () => submit(button.dataset.send)
$('#share').onclick = () => submit('/share ' + t('Summarize this result and suggest next steps.', '이 결과를 요약하고 다음 단계를 추천해 줘'))
$('#runStop').onclick = () => send('stopRun')
$('#runClose').onclick = () => send('dismissRun')
$('#stop').onclick = () => send('interrupt')
$('#approve').onclick = () => send('decision', { id: state.approval?.id, approve: true })
$('#reject').onclick = () => send('decision', { id: state.approval?.id, approve: false })
$('#submit').onclick = () => state.active && !state.canWait ? send('interrupt') : submit(input.value, true)
input.oninput = () => { recalled = -1; hint(''); updateComposer() }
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
    if (!e.repeat) submit(input.value, true)
  } else if (e.key === 'Escape' && state.active) send('interrupt')
  else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (recall(e.key === 'ArrowUp' ? -1 : 1)) e.preventDefault()
  }
}
send('ready')
