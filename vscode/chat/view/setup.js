'use strict'

// One sheet settles `agents` and `yammy-level`. It opens for a request the CLI
// held, or from the suggestion card under an answer. Nothing changes before Save.
function setupSheet() {
  const dialog = $('#setup'), tools = $('#setupTools'), levels = $('#setupLevels'), accept = $('#setupAccept'), card = $('#suggestion')
  // The open sheet: what it was opened for, the last CLI reply and the owner's picks.
  let job = null, serial = 0, drawn = '', kept = ''

  const levelName = level => ({ performance: t('Performance', '성능'), quality: t('Quality', '품질'), design: t('Design', '디자인'),
    ux: t('User flows', '사용 흐름'), product: t('Product', '기획') })[level] || level
  const toolList = value => String(value ?? '').split(',').map(tool => tool.trim()).filter(localTool)
  const valueName = (key, value) => key === 'yammy-level' ? levelName(value)
    : toolList(value).map(tool => names[tool]).join(', ') || t('Not set', '미정')
  // Korean takes 로 after a vowel or ㄹ, and 으로 after any other final consonant.
  const toward = word => {
    const final = (word.charCodeAt(word.length - 1) - 0xac00) % 28
    return word + (final > 0 && final !== 8 ? '으로' : '로')
  }

  function toggle(tool) {
    job.chosen = job.chosen.includes(tool) ? job.chosen.filter(other => other !== tool) : [...job.chosen, tool]
    job.error = ''
    update()
  }
  function build() {
    tools.replaceChildren()
    levels.replaceChildren()
    for (const { tool, available } of job.info?.tools.filter(entry => localTool(entry.tool)) ?? []) {
      const button = element('button')
      button.type = 'button'
      button.dataset.tool = tool
      button.dataset.available = String(available)
      const label = element('span', names[tool])
      if (!available) label.append(element('small', t('check installation', '설치 확인')))
      button.append(icon(tool), label, element('b', '', 'badge'))
      button.onclick = () => toggle(tool)
      tools.append(button)
    }
    for (const level of job.info?.levels ?? []) {
      const button = element('button', levelName(level))
      button.type = 'button'
      button.value = level
      const mark = job.key === 'yammy-level' && level === job.value ? t('suggested', '제안') : level === job.info.yammyLevel ? t('current', '현재') : ''
      if (mark) button.append(element('small', mark))
      button.onclick = () => { job.level = level; job.error = ''; update() }
      levels.append(button)
    }
  }
  function update() {
    const { held, key, info, chosen, level, saving } = job
    $('#setupEyebrow').textContent = held ? t('Before sending', '보내기 전에 한 번만') : t('Suggested setting', '설정 제안')
    $('#setupTitle').textContent = key === 'yammy-level' ? t('How far should Yammy look?', 'Yammy가 어디까지 살펴볼까요?') : t('Which AI tools should GUSTA use?', '어떤 AI 도구를 쓸까요?')
    for (const button of tools.children) {
      const order = chosen.indexOf(button.dataset.tool) + 1
      button.ariaPressed = String(order > 0)
      // A chosen tool that went missing can still be taken out.
      button.disabled = saving || button.dataset.available !== 'true' && !order
      const badge = button.children[button.children.length - 1]
      badge.textContent = order ? String(order) : ''
      badge.hidden = !order
    }
    $('#setupScope').hidden = !job.yammy || !info
    for (const button of levels.children) {
      button.ariaPressed = String(level === button.value)
      button.disabled = saving
    }
    for (const [id, global] of [['#setupProject', false], ['#setupGlobal', true]]) {
      $(id).ariaPressed = String(job.global === global)
      $(id).disabled = saving
    }
    $('#setupRequest').textContent = job.request
    accept.disabled = !info || saving || !chosen.length
    const picked = key && valueName(key, key === 'agents' ? chosen.join(',') : level)
    accept.textContent = held ? t('Save and send', '저장하고 보내기') : !info || !chosen.length ? t('Change and run again', '바꾸고 다시 실행')
      : t('Change to ' + picked + ' and run again', toward(picked) + ' 바꾸고 다시 실행')
    $('#setupHint').textContent = job.error || (saving ? t('Saving…', '저장하는 중…') : !info ? t('Checking tools…', '도구 확인 중…')
      : !chosen.length ? t('Choose at least one tool.', '도구를 하나 이상 고르세요.') : '')
    $('#setupHint').className = job.error ? 'warn' : ''
  }
  function open(request, suggestion) {
    cancel()
    job = { request, held: !suggestion, key: suggestion?.key, value: suggestion?.value, yammy: suggestion?.key === 'yammy-level' || yammyEntry.test(request),
      info: null, chosen: [], level: '', global: false, saving: false, error: '', id: ++serial }
    build()
    update()
    dialog.showModal()
    dialog.scrollTop = 0
  }
  function fill(info) {
    job.info = info
    job.chosen = toolList(job.key === 'agents' ? job.value : info.agents)
    job.level = job.key === 'yammy-level' ? job.value : info.yammyLevel
    build()
    update()
  }
  function fail(text) {
    job.saving = false
    job.error = text
    update()
  }
  // Escape, the backdrop, Cancel and a lost connection all give a held request back.
  function cancel(restore = true) {
    const closing = job
    job = null
    if (dialog.open) dialog.close()
    if (closing?.held && restore) restoreDraft(closing.request)
  }
  function save() {
    const { held, key, info, level } = job
    const agents = job.chosen.join(',')
    // A suggestion saves its own key and whatever the owner changed beside it.
    job.values = {
      ...(held || key === 'agents' || agents !== toolList(info.agents).join(',') ? { agents } : {}),
      ...(job.yammy && (held || key === 'yammy-level' || level !== info.yammyLevel) ? { yammyLevel: level } : {}),
    }
    job.id = ++serial
    job.saving = true
    job.error = ''
    update()
    send('saveSetup', { request: job.id, ...job.values, global: job.global })
  }
  function receive({ held, request, result, error, saved }) {
    if (!state.setup) return
    if (typeof held === 'string') {
      // The CLI started no turn, so no state message will release the composer.
      pending = false
      updateComposer()
      open(held)
    } else if (!job || request !== job.id) return
    if (error) return fail(error)
    if (!saved) return fill(result)
    // A project value wins over the global one. Sending now would only stop again.
    const { agents, yammyLevel } = job.values
    job.info = result
    if (agents !== undefined && agents !== toolList(result.agents).join(',') || yammyLevel !== undefined && yammyLevel !== result.yammyLevel) {
      return fail(t('Saved for all projects, but this project has its own value. Choose This project to change it here.',
        '모든 프로젝트에 저장했지만 이 프로젝트에는 따로 정한 값이 있습니다. 여기서도 바꾸려면 이 프로젝트를 고르세요.'))
    }
    const text = job.request
    job = null
    dialog.close()
    submit(text)
  }

  function drawCard() {
    const suggestion = state.setup && !state.active && !state.approval && state.connection === 'ready' ? state.suggestion : null
    const id = suggestion ? [state.generation, state.revision, suggestion.key, suggestion.value].join(':') : ''
    card.hidden = !suggestion || kept === id
    // Redraw only for a new suggestion or language, so focus stays on its buttons.
    const next = id && id + ':' + state.language
    if (drawn === next) return
    drawn = next
    card.replaceChildren()
    if (!suggestion) return
    const { key, value, current, why, request } = suggestion
    const change = element('p', key === 'agents' ? t('AI tools', 'AI 도구') : t('Yammy scope', 'Yammy 범위'))
    change.append(' ', element('span', valueName(key, current), 'chip'), ' → ', element('span', valueName(key, value), 'chip'))
    const keep = element('button', t('Keep', '그대로 두기'))
    keep.onclick = () => {
      kept = id
      card.hidden = true
      input.focus()
    }
    const accepted = element('button', t('Change and run again', '바꾸고 다시 실행'), 'primary')
    accepted.onclick = () => {
      if (pending || state.active) return
      open(request, suggestion)
      send('setup', { request: job.id })
    }
    const actions = element('div', null, 'row')
    actions.append(keep, accepted)
    card.append(element('div', '✦ ' + t('Suggested setting', '설정 제안'), 'eyebrow'), change, element('p', why), actions)
  }

  $('#setupProject').onclick = () => { job.global = false; job.error = ''; update() }
  $('#setupGlobal').onclick = () => { job.global = true; job.error = ''; update() }
  $('#setupCancel').onclick = () => cancel()
  dialog.onclick = event => { if (event.target === dialog) cancel() }
  dialog.oncancel = () => cancel()
  $('#setup form').onsubmit = event => {
    event.preventDefault()
    if (job && !accept.disabled) save()
  }
  return {
    receive,
    sync({ gate, reset, changed, keep }) {
      if (job && (gate || reset || state.active || state.approval || state.connection !== 'ready')) cancel(keep)
      if (job && changed) {
        build()
        update()
      }
      drawCard()
    },
  }
}
