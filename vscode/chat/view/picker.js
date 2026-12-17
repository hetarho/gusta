'use strict'

const modeNames = { plan: '읽기 전용', acceptEdits: '편집', bypass: '바이패스' }
const localTool = provider => ['claude', 'codex', 'pi'].includes(provider)
const needsModel = provider => provider === 'pi' || provider === 'ollama'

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
  const fetching = new Set()
  let chosen, suggestions = {}, loading = false, commit, role, access
  function update() {
    const { provider, model } = chosen
    for (const button of tools.children) button.ariaPressed = String(provider === button.dataset.tool)
    for (const button of models.children) button.ariaPressed = String(model === button.value)
    $('#permissions').hidden = role !== '조정자' || !localTool(provider) || !state.defaultAccess
    for (const button of $('#modes').children) button.ariaPressed = String(access === button.value)
    $('#modeHint').textContent = access === 'bypass'
      ? '추가 승인 없이 명령을 실행하고 파일과 Git을 변경합니다. 프로젝트 밖과 네트워크에도 접근할 수 있습니다.'
      : access === 'acceptEdits' ? '파일을 편집합니다. 명령 실행은 도구가 허용하는 범위로 제한됩니다.' : '프로젝트를 읽고 실행할 작업을 제안합니다.'
    const remote = provider === 'openrouter' || provider === 'pi'
    const pattern = provider === 'ollama' ? /^(?!.*(?:-|:)cloud(?:$|[:.-]))(?:[a-z0-9][\w.-]*\/)*[a-z0-9][\w.-]*(?::[a-z0-9][\w.-]*)?$/i
      : provider === 'pi' ? /^(?!.*\/sk-)[a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)+$/i
      : remote ? /^[a-z0-9][\w.-]*\/[a-z0-9][\w.:-]*$/i : /^[a-z0-9][\w.-]*$/i
    const valid = !model ? !needsModel(provider) : !/^sk-/i.test(model) && pattern.test(model)
    $('#apply').disabled = !valid
    field.setAttribute('aria-invalid', String(!valid && Boolean(model)))
    $('#pickHint').textContent = provider === 'ollama' ? '프로젝트 컴퓨터에 설치된 로컬 모델을 선택하세요. 예) qwen3:8b' :
      provider === 'pi' ? 'Pi에 연결한 제공사/모델을 선택하세요. 제공사 요금이 발생할 수 있습니다.' :
      !valid ? (remote ? '제공사/모델 형식으로 입력하세요.' : '영문, 숫자, 점, 밑줄, 하이픈을 사용하세요.') :
      !state.modelSelection ? '모델을 선택하려면 프로젝트의 GUSTA CLI를 업데이트하세요.' :
      role === '조정자' ? '선택을 바꾸면 새 대화가 시작됩니다.' :
      role === '조사' ? '선택한 모델은 코드를 변경하지 않고 조사합니다.' : '실행 전 배정안에서 모델을 확인할 수 있습니다.'
  }
  function list() {
    const { provider } = chosen
    if (state.modelTools?.includes(provider) && !suggestions[provider] && !fetching.has(provider)) {
      fetching.add(provider)
      send('models', { provider })
    }
    models.replaceChildren()
    const ids = suggestions[provider] || []
    for (const id of needsModel(provider) ? ids : ['', ...ids]) {
      const button = element('button', id || '기본값')
      button.type = 'button'
      button.value = id
      button.onclick = () => { chosen.model = id; field.value = ''; update() }
      models.append(button)
    }
    if (loading && ['claude', 'codex'].includes(provider) || fetching.has(provider)) models.append(element('small', '모델 확인 중…'))
    if (provider === 'google' && suggestions.google?.length === 0) models.append(element('small', '목록을 가져오지 못했습니다. 프로젝트 터미널에서 agy models를 확인하세요.'))
    if (provider === 'pi' && suggestions.pi?.length === 0) models.append(element('small', '프로젝트 터미널에서 pi --list-models와 로그인을 확인하세요.'))
    if (provider === 'ollama' && suggestions.ollama?.length === 0) models.append(element('small', '프로젝트 터미널에서 ollama serve와 ollama list를 확인하세요.'))
    field.placeholder = provider === 'ollama' ? '이름:태그' : provider === 'pi' || provider === 'openrouter' ? '직접 입력 · 제공사/모델' : '모델 ID 직접 입력'
    if (document.activeElement !== field) field.value = ids.includes(chosen.model) ? '' : chosen.model
    update()
  }
  function open(title, current, save) {
    role = title
    commit = save
    access = state.access || state.defaultAccess
    const allowed = key => (!needsModel(key) || state.modelTools?.includes(key)) && (key !== 'pi' || role === '조정자')
    const provider = current?.provider || state.provider || 'claude'
    chosen = allowed(provider) ? { provider, model: current?.model || '' } : { provider: 'claude', model: '' }
    $('#pickTitle').textContent = title + ' 선택'
    tools.replaceChildren()
    for (const [key, name] of Object.entries(names)) {
      if (!allowed(key)) continue
      const button = element('button')
      button.type = 'button'
      button.dataset.tool = key
      button.append(icon(key), element('span', name))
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
      for (const tool of Object.keys(models)) fetching.delete(tool)
      if (!Object.keys(models).some(tool => state.modelTools?.includes(tool))) loading = false
      if (dialog.open) list()
    },
    reset() { dialog.close(); suggestions = {}; loading = false; fetching.clear() },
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
    edit.setAttribute('aria-label', role + ' ' + (index + 1) + ' · ' + edit.title)
    edit.onclick = () => picker.open(role, agent, next => change(agents.with(index, next)))
    const remove = element('button')
    remove.append(icon('close'))
    remove.setAttribute('aria-label', edit.title + ' 제외')
    remove.onclick = () => change(agents.filter((_, i) => i !== index))
    row.append(edit, remove)
    container.append(row)
  })
  if (agents.length < max) {
    const add = element('button', null, 'addAgent')
    add.append(icon('plus'), document.createTextNode(role + (role === '조사' ? ' 에이전트' : '') + ' 추가'))
    add.onclick = () => picker.open(role, null, next => change([...agents, next]))
    container.append(add)
  }
}
