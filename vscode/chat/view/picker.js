'use strict'

const modeName = mode => ({ plan: t('Read only', '읽기 전용'), acceptEdits: t('Edit', '편집'), bypass: t('Bypass', '바이패스') })[mode]
const roleLabel = role => ({ coordinator: t('coordinator', '조정자'), research: t('researcher', '조사 담당'),
  worker: t('worker', '구현 담당'), reviewer: t('reviewer', '검토 담당') })[role]
const localTool = provider => ['claude', 'codex'].includes(provider)

function icon(id) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + id)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

function agentToken({ provider, model }) {
  return provider + (model ? ':' + model : '')
}

function showAgent(button, agent, fallback) {
  const { provider, model } = agent || {}
  const title = names[provider] || fallback
  button.classList.add('agent')
  button.dataset.tool = provider || ''
  button.title = model ? title + ' · ' + model : title
  button.setAttribute('aria-haspopup', 'dialog')
  button.replaceChildren(icon(provider || 'spark'), element('span', title))
  if (model) button.append(element('small', model))
  button.append(icon('chevron'))
}

// One modal serves the conversation, each worker, the reviewer and each
// scout. Only Apply changes a selection. Escape leaves the caller untouched.
function agentPicker() {
  const dialog = $('#picker'), tools = $('#tools'), models = $('#models'), field = $('#customModel')
  const status = $('#modelStatus'), retry = $('#retryModels')
  let chosen, suggestions = {}, loading = false, fetchingGoogle = false, commit, role, access
  function showStatus(google, busy, count) {
    models.setAttribute('aria-busy', String(busy))
    status.classList.toggle('loading', busy)
    retry.hidden = !google || busy || count > 0
    if (busy) {
      status.textContent = google
        ? t('Loading agy models…\nThis can take a few seconds.', 'agy 모델 목록을 불러오는 중…\n몇 초 정도 걸릴 수 있습니다.')
        : t('Checking models…', '모델 확인 중…')
    } else if (!google) status.textContent = ''
    else if (count) status.textContent = t('Available models · ' + count, '사용 가능한 모델 ' + count + '개')
    else status.textContent = t('Could not load models. Check agy models in the project terminal.', '목록을 가져오지 못했습니다. 프로젝트 터미널에서 agy models를 확인하세요.')
  }
  function update() {
    const { provider, model } = chosen
    for (const button of tools.children) button.ariaPressed = String(provider === button.dataset.tool)
    for (const button of models.children) button.ariaPressed = String(model === button.value)
    $('#permissions').hidden = role !== 'coordinator' || !localTool(provider) || !state.defaultAccess
    for (const button of $('#modes').children) button.ariaPressed = String(access === button.value)
    $('#modeHint').textContent = access === 'bypass'
      ? t('Runs commands, edits files and changes Git without further approval. Can access the network and files outside this project.', '추가 승인 없이 명령을 실행하고 파일과 Git을 변경합니다. 프로젝트 밖과 네트워크에도 접근할 수 있습니다.')
      : access === 'acceptEdits' ? t('Can edit files and run commands within the limits of the chosen tool.', '파일을 편집합니다. 명령 실행은 도구가 허용하는 범위로 제한됩니다.') : t('Can read the project and propose tasks.', '프로젝트를 읽고 실행할 작업을 제안합니다.')
    const valid = !model || !/^sk-/i.test(model) && /^[a-z0-9][\w.-]*$/i.test(model)
    $('#apply').disabled = !valid
    field.setAttribute('aria-invalid', String(!valid))
    $('#pickHint').textContent = !valid ? t('Use letters, numbers, periods, underscores and hyphens.', '영문, 숫자, 점, 밑줄, 하이픈을 사용하세요.') :
      !state.modelSelection ? t('Update the project CLI to choose a model.', '모델을 선택하려면 프로젝트의 GUSTA CLI를 업데이트하세요.') :
      role === 'coordinator' && state.historyUnavailable ? $('#historyWarning').textContent :
      role === 'coordinator' && provider !== state.provider && state.messages.length && state.history
        ? t('Your chat stays here. Provider caches reset on switch. Your next message shares recent chat with ' + names[provider] + ', excluding local reports.',
            '대화 기록은 유지되고 제공자 캐시만 초기화됩니다. 다음 메시지를 보낼 때 ' + names[provider] + '에 최근 대화가 전달됩니다. 로컬 보고서는 제외합니다.') :
      role === 'coordinator' && state.messages.length && !state.history
        ? t('Your transcript stays visible. Update GUSTA to continue with prior context.', '대화 기록은 화면에 남습니다. 이전 맥락을 이어가려면 GUSTA를 업데이트하세요.') :
      role === 'coordinator' ? t('Keep this chat or use New chat to start separately.', '이 대화를 이어갑니다. 별도로 시작하려면 새 대화를 선택하세요.') :
      role === 'research' ? t('Research is read only.', '선택한 모델은 코드를 변경하지 않고 조사합니다.') : t('Review the selected models before starting.', '실행 전 배정안에서 모델을 확인할 수 있습니다.')
  }
  function list() {
    const { provider } = chosen
    const google = provider === 'google' && state.googleModels
    if (google && !suggestions.google && !fetchingGoogle) {
      fetchingGoogle = true
      send('models', { provider })
    }
    const ids = suggestions[provider] || []
    showStatus(google, google ? fetchingGoogle : localTool(provider) && loading, ids.length)
    models.replaceChildren()
    for (const id of ['', ...ids]) {
      const button = element('button', id || t('Default', '기본값'))
      button.type = 'button'
      button.value = id
      button.onclick = () => { chosen.model = id; field.value = ''; update() }
      models.append(button)
    }
    field.placeholder = t('Enter model ID', '모델 ID 직접 입력')
    if (document.activeElement !== field) field.value = ids.includes(chosen.model) ? '' : chosen.model
    update()
  }
  function open(title, current, save) {
    role = title
    commit = save
    access = state.access || state.defaultAccess
    chosen = { provider: current?.provider || state.provider || 'claude', model: current?.model || '' }
    if (chosen.provider === 'openrouter') chosen = { provider: 'claude', model: '' }
    $('#pickTitle').textContent = t('Choose a ' + roleLabel(role), roleLabel(role) + ' 선택')
    tools.replaceChildren()
    for (const [key, name] of Object.entries(names)) {
      const button = element('button')
      button.type = 'button'
      button.dataset.tool = key
      button.append(icon(key), element('span', name))
      if (key === 'openrouter') {
        button.disabled = true
        button.title = t('OpenRouter is currently unavailable in VS Code.', 'VS Code에서는 현재 OpenRouter를 사용할 수 없습니다.')
        button.setAttribute('aria-label', button.title)
        tools.append(button)
        continue
      }
      if (key === 'google') {
        button.title = 'Google · Antigravity (agy)'
        button.setAttribute('aria-label', button.title)
      }
      button.onclick = () => {
        if (chosen.provider === key) return
        chosen = { provider: key, model: key === current?.provider ? current.model || '' : '' }
        list()
      }
      tools.append(button)
    }
    $('#modelFields').hidden = !state.modelSelection
    if (state.modelSelection && !suggestions.claude && !suggestions.codex && !loading) {
      loading = true
      send('models')
    }
    list()
    dialog.showModal()
    tools.querySelector('[aria-pressed=true]').focus()
  }
  for (const button of $('#modes').children) button.onclick = () => { access = button.value; update() }
  retry.onclick = () => { delete suggestions.google; list() }
  field.oninput = () => { chosen.model = field.value.trim(); update() }
  $('#closePicker').onclick = () => dialog.close()
  dialog.onclick = e => { if (e.target === dialog) dialog.close() }
  $('#picker form').onsubmit = e => {
    e.preventDefault()
    if (!dialog.open || $('#apply').disabled) return
    dialog.close()
    commit({ provider: chosen.provider, ...(chosen.model ? { model: chosen.model } : {}), ...($('#permissions').hidden ? {} : { access }) })
  }
  return {
    open,
    receive(models) {
      suggestions = { ...suggestions, ...models }
      if (models?.google) fetchingGoogle = false
      else loading = false
      if (dialog.open && (models?.google ? chosen.provider === 'google' : localTool(chosen.provider))) list()
    },
    reset() { dialog.close(); suggestions = {}; loading = fetchingGoogle = false },
  }
}

// Each row maps to one position in the ordered assignment. A provider may
// appear twice with different models.
function agentListView(container, role, agents, max, change) {
  container.replaceChildren()
  agents.forEach((agent, index) => {
    const row = element('div', null, 'agentRow')
    const edit = element('button')
    showAgent(edit, agent)
    edit.setAttribute('aria-label', roleLabel(role) + ' ' + (index + 1) + ' · ' + edit.title)
    edit.onclick = () => picker.open(role, agent, next => change(agents.with(index, next)))
    const remove = element('button')
    remove.append(icon('close'))
    remove.setAttribute('aria-label', t('Remove ' + edit.title, edit.title + ' 제외'))
    remove.onclick = () => change(agents.filter((_, i) => i !== index))
    row.append(edit, remove)
    container.append(row)
  })
  if (agents.length < max) {
    const add = element('button', null, 'addAgent')
    add.append(icon('plus'), document.createTextNode(t('Add ' + roleLabel(role), roleLabel(role) + ' 추가')))
    add.onclick = () => picker.open(role, null, next => change([...agents, next]))
    container.append(add)
  }
}
