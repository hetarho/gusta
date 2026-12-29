'use strict'

// One sheet edits the `agents` policy, the model per tool and the Yammy scope. It opens from the
// suggestion card under an answer. Nothing changes before Save: the CLI saves the
// scope and the models, and a changed policy goes to the coordinator as one chat message.
function setupSheet() {
  // The settings registry's limit for the policy text.
  const POLICY_LENGTH = 600
  const dialog = $('#setup'), field = $('#setupPolicy'), tools = $('#setupTools'), levels = $('#setupLevels')
  const accept = $('#setupAccept'), card = $('#suggestion')
  // The open sheet: the suggestion it was opened for, the last CLI reply and the owner's edits.
  let job = null, serial = 0, drawn = '', kept = ''

  const levelName = level => ({ performance: t('Performance', '성능'), quality: t('Quality', '품질'), design: t('Design', '디자인'),
    ux: t('User flows', '사용 흐름'), product: t('Product', '기획') })[level] || level
  // A tool list reads as tool names, any other policy as its own text.
  const policyName = value => {
    const list = String(value).split(',').map(tool => tool.trim())
    return list.every(localTool) ? list.map(tool => names[tool]).join(', ') : String(value)
  }
  const valueName = (key, value) => key === 'yammy-level' ? levelName(value) : policyName(value)
  const sourceName = source => ({ default: t('default policy', '기본 정책'), list: t('tool list', '도구 목록'),
    route: t('saved interpretation', '저장된 해석'), stale: t('default, the text is not interpreted yet', '기본값, 아직 해석되지 않은 문장') })[source] || source

  // '' is the tool's own setting. job.models holds what the owner picked, so a redraw keeps it.
  function modelControl({ tool, models, model: current, names: shown, own }) {
    const select = element('select')
    select.setAttribute('aria-label', t(names[tool] + ' model', names[tool] + ' 모델'))
    const setting = own ? ' (' + own.name + ')' : ''
    // A saved model the tool no longer lists stays visible, so the owner can replace it. An empty list says nothing about it.
    const unlisted = current && current !== 'difficulty' && !models.includes(current) ? current : null
    const gone = models.length ? unlisted : null
    for (const [value, label] of [['', t("Tool's setting", '도구 기본 설정') + setting], ['difficulty', t('By difficulty', '난이도에 맞춰')],
      ...models.map(model => [model, shown?.[model] ?? model]),
      ...(unlisted ? [[unlisted, (shown?.[unlisted] ?? unlisted) + (gone ? t(' (no longer listed)', ' (목록에 없음)') : '')]] : [])]) {
      const option = element('option', label)
      option.value = value
      select.append(option)
    }
    select.value = (Object.hasOwn(job.models, tool) ? job.models[tool] : current) ?? ''
    const note = element('p', null, 'setupNote')
    const refresh = () => {
      // By difficulty without a list runs the tool's own setting. Any other choice can be changed.
      select.disabled = !models.length && current === 'difficulty' || job.saving
      const ignored = gone !== null && select.value === gone
      note.textContent = ignored ? t('The tool no longer lists this model, so GUSTA picks one by the work.',
        '도구 목록에 없는 모델이라 하는 일에 따라 GUSTA가 모델을 고릅니다.') : t('GUSTA picks the model by the work.', '하는 일에 따라 GUSTA가 모델을 고릅니다.')
      note.hidden = !ignored && (!models.length || select.value !== 'difficulty')
    }
    refresh()
    select.onchange = () => { job.models[tool] = select.value || null; job.error = ''; update() }
    job.refresh.push(refresh)
    return [select, note]
  }
  // Only the tools whose choice differs from the saved one are sent.
  function pickedModels() {
    return Object.fromEntries((job.info?.tools ?? []).filter(entry => entry.models && Object.hasOwn(job.models, entry.tool) &&
      job.models[entry.tool] !== entry.model).map(entry => [entry.tool, job.models[entry.tool]]))
  }
  function build() {
    job.refresh = []
    tools.replaceChildren()
    levels.replaceChildren()
    const { info } = job
    for (const entry of info?.tools.filter(entry => localTool(entry.tool)) ?? []) {
      const { tool, available, usage, models } = entry
      const row = element('li')
      row.dataset.tool = tool
      const signed = available ? t('signed in', '로그인됨') : t('check sign-in or installation', '로그인·설치 확인')
      const used = usage ? Math.round(usage.percent) + '%' : t('unknown', '알 수 없음')
      row.append(icon(tool), element('span', names[tool]), element('small', signed + ' · ' + t('usage ', '사용량 ') + used))
      // A coordinator that sends no model list gets no control.
      if (models) row.append(...modelControl(entry))
      tools.append(row)
    }
    for (const level of info?.levels ?? []) {
      const button = element('button', levelName(level))
      button.type = 'button'
      button.value = level
      const mark = job.key === 'yammy-level' && level === job.value ? t('suggested', '제안') : level === info.yammyLevel ? t('current', '현재') : ''
      if (mark) button.append(element('small', mark))
      button.onclick = () => { job.level = level; job.error = ''; update() }
      levels.append(button)
    }
  }
  function changes() {
    const { info, level } = job
    const text = job.text.trim()
    return { text, policy: !!info && text !== info.policy.text.trim(), scope: !!info && level !== info.yammyLevel,
      models: pickedModels() }
  }
  // How the CLI reads the saved text, not the one being edited.
  function interpretation() {
    const policy = job.info?.policy
    $('#setupInterpretation').textContent = !policy ? '' : [
      t('Tools in order: ', '도구 순서: ') + (policy.tools.map(tool => names[tool]).join(' → ') || t('none', '없음')),
      t('Switches at: ', '전환 기준: ') + (policy.switchAt === null ? t('none', '없음') : t(policy.switchAt + '% usage', '사용량 ' + policy.switchAt + '%')),
      t('Source: ', '출처: ') + sourceName(policy.source),
    ].join('\n')
    $('#setupWarning').textContent = policy?.warning ?? ''
    $('#setupWarning').hidden = !policy?.warning
  }
  function update() {
    const { key, info, level, saving } = job
    const { text, policy, scope, models } = changes()
    const changed = policy || scope || Object.keys(models).length > 0
    $('#setupTitle').textContent = key === 'yammy-level' ? t('How far should Yammy look?', 'Yammy가 어디까지 살펴볼까요?') : t('How should GUSTA use AI tools?', 'AI 도구를 어떻게 쓸까요?')
    interpretation()
    field.disabled = !info || saving
    for (const refresh of job.refresh) refresh()
    for (const button of levels.children) {
      button.ariaPressed = String(level === button.value)
      button.disabled = saving
    }
    for (const [id, global] of [['#setupProject', false], ['#setupGlobal', true]]) {
      $(id).ariaPressed = String(job.global === global)
      $(id).disabled = saving
    }
    $('#setupRequest').textContent = job.request
    accept.disabled = !info || saving || !text || !changed
    $('#setupHint').textContent = job.error || (saving ? t('Saving…', '저장하는 중…') : !info ? t('Checking tools…', '도구 확인 중…')
      : !text ? t('Write a policy.', '정책을 입력하세요.') : !changed ? t('Nothing changed yet.', '바꾼 내용이 없습니다.')
      : policy ? t('The coordinator states how it reads the new text before acting.', '조정자가 새 문장의 해석을 알려 준 뒤 진행합니다.') : '')
    $('#setupHint').className = job.error ? 'warn' : ''
  }
  function open(suggestion) {
    cancel()
    const { key, value, request } = suggestion
    job = { request, key, value, info: null, models: {}, refresh: [], sent: {}, text: key === 'agents' ? value : '', level: '', global: false,
      saving: false, error: '', message: '', id: ++serial }
    field.value = job.text
    build()
    update()
    dialog.showModal()
    dialog.scrollTop = 0
  }
  function fill(info) {
    job.info = info
    job.text = field.value = job.key === 'agents' ? job.value : info.policy.text
    job.level = job.key === 'yammy-level' ? job.value : info.yammyLevel
    build()
    update()
  }
  function fail(text) {
    job.saving = false
    job.error = text
    update()
  }
  // Escape, the backdrop, Cancel and a lost connection give the request back to the composer.
  function cancel(restore = true) {
    const closing = job
    job = null
    if (dialog.open) dialog.close()
    if (closing?.request && restore) restoreDraft(closing.request)
  }
  function policyMessage(text, request, global) {
    const scope = global ? t('all projects', '모든 프로젝트') : t('this project', '이 프로젝트')
    return t('Change the agents policy for ' + scope + ' to: "' + text + '". Save it with its interpretation and state the interpretation' +
      (request ? ', then continue: ' + request : '.'),
    'agents 정책을 ' + scope + '에서 다음으로 바꿔 줘: "' + text + '". ' +
      (request ? '해석과 함께 저장하고 해석을 알려 준 뒤 이어서: ' + request : '해석과 함께 저장하고 해석을 알려 줘.'))
  }
  // One message leaves: the policy change with the request in it, or the request alone.
  function finish() {
    const text = job.message
    job = null
    dialog.close()
    submit(text)
  }
  function save() {
    const { level, global, request } = job
    const { text, policy, scope, models } = changes()
    const picked = Object.keys(models).length > 0
    job.error = ''
    if (needsCoordinator()) {
      return fail(t('Choose a coordinator first: Cancel, pick one in the message box, then open the card again.',
        '먼저 조정자를 선택하세요. 취소한 뒤 입력창에서 고르고 카드를 다시 여세요.'))
    }
    job.message = policy ? policyMessage(text, request, global) : request
    if (job.message.length > 24000) {
      return fail(t('The request is too long to send with a policy change. Cancel and shorten it.',
        '요청이 길어 정책 변경과 함께 보낼 수 없습니다. 취소하고 요청을 줄여 주세요.'))
    }
    if (!scope && !picked) return finish()
    job.sent = models
    job.id = ++serial
    job.saving = true
    update()
    send('saveSetup', { request: job.id, yammyLevel: level, global, ...(picked ? { models } : {}) })
  }
  function receive({ request, result, error, saved }) {
    if (!state.setup || !job || request !== job.id) return
    if (error) return fail(error)
    if (!saved) return fill(result)
    // A project value wins over the global one. Running again would only stop again.
    job.info = result
    const overridden = Object.entries(job.sent).some(([tool, model]) => result.tools.find(entry => entry.tool === tool)?.model !== model)
    if (result.yammyLevel !== job.level || overridden) {
      return fail(t('Saved for all projects, but this project has its own value. Choose This project to change it here.',
        '모든 프로젝트에 저장했지만 이 프로젝트에는 따로 정한 값이 있습니다. 여기서도 바꾸려면 이 프로젝트를 고르세요.'))
    }
    finish()
  }

  function drawCard() {
    const suggestion = state.setup && !state.active && !state.approval && !runWorking() && state.connection === 'ready' ? state.suggestion : null
    const id = suggestion ? [state.generation, state.revision, suggestion.key, suggestion.value].join(':') : ''
    card.hidden = !suggestion || kept === id
    // Redraw only for a new suggestion or language, so focus stays on its buttons.
    const next = id && id + ':' + state.language
    if (drawn === next) return
    drawn = next
    card.replaceChildren()
    if (!suggestion) return
    const { key, value, current, why } = suggestion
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
      open(suggestion)
      send('setup', { request: job.id })
    }
    const actions = element('div', null, 'row')
    actions.append(keep, accepted)
    card.append(element('div', '✦ ' + t('Suggested setting', '설정 제안'), 'eyebrow'), change, element('p', why), actions)
  }

  // The policy is one line.
  field.oninput = () => {
    if (!job) return
    const line = field.value.replace(/\s*[\r\n]+\s*/g, ' ').slice(0, POLICY_LENGTH)
    if (line !== field.value) field.value = line
    job.text = line
    job.error = ''
    update()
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
      if (job && (gate || reset || state.active || state.approval || runWorking() || state.connection !== 'ready')) cancel(keep)
      if (job && changed) {
        build()
        update()
      }
      drawCard()
    },
  }
}
