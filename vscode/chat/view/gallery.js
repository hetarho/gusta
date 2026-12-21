'use strict'

// The user's draft is bound to an exact revision. A refresh can update
// unrelated sets but must never carry a draft to changed candidates.
function choiceGallery() {
  const sets = $('#sets'), cards = $('#cards'), bar = $('#saveBar'), notice = $('#choiceNotice')
  const drafts = new Map(), asks = new Map(), sheet = choiceSheet()
  let ready = false, selected = '', groups = [], warnings = [], request = Date.now(), action, timer
  const current = () => groups.find(group => group.id === selected)
  const kind = group => ({ sketch: t('Sketch', '스케치'), showcase: t('Showcase', '쇼케이스'), yammy: 'Yammy' })[group.kind]
  const button = (text, click, style) => {
    const node = element('button', text, style)
    node.onclick = click
    return node
  }
  const question = group => ({
    sketch: t('Which options should we keep?', '어떤 안을 남길까요?'),
    showcase: t('Which approach should we build?', '어떤 방식으로 만들까요?'),
    yammy: t('Which improvements should we apply?', '어떤 개선을 반영할까요?'),
  })[group.kind]
  // Only validated identifiers reach the chat, never text from the catalog.
  const reference = group => /^(sketch|showcase|yammy):[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(group?.id) &&
    group.id.split(':')[0] === group.kind && /^[a-f0-9]{64}$/.test(group.revision) ? group.id + ', revision ' + group.revision : ''
  function report(text, error = false) {
    notice.textContent = text
    notice.classList.toggle('warn', error)
  }
  function busy(sending) {
    sets.disabled = !!sending || !groups.length
    $('#refreshChoices').disabled = !!sending || !ready
    // Keep untrusted content inert even when a refresh takes a while.
    cards.inert = bar.inert = !!sending
    $('#gallery').setAttribute('aria-busy', String(!!sending))
  }
  // A write waits for the person in the confirmation sheet. It is sent only
  // if the set the sheet showed is still the one in view.
  function run(command, picked, after) {
    if (!ready || action) return
    const group = current()
    if (!group || !sheet.asks(command, group)) return dispatch(command, picked, after)
    sheet.open({ command, group, picked, intent: after?.intent, label: kind(group) }, why => {
      if (current() !== group) return report(t('Options changed. Review the new set.', '후보가 변경됐습니다. 다시 확인하세요.'), true)
      dispatch(command, picked, after, why)
    })
  }
  // `after` is the chat request to send once the CLI confirms the set.
  function dispatch(command, picked, after, why) {
    if (!ready || action) return
    const group = current()
    const ref = command === 'list' || !group ? {} : { id: group.id, revision: group.revision }
    action = { command, after }
    busy(true)
    report(command === 'list' && !after ? t('Refreshing choices…', '선택 목록을 불러오는 중…') : t('Working…', '처리 중…'))
    send('choices', { request: ++request, action: command, ...ref, ...(picked ? { selected: picked } : {}), ...(why ? { why } : {}) })
    timer = setTimeout(() => {
      action = null
      busy(false)
      report(t('This is taking longer than expected. Refresh to check the result.', '응답이 늦어지고 있습니다. 새로 고쳐 결과를 확인하세요.'), true)
    }, 60000)
  }
  function indicators() {
    const pending = groups.filter(group => !group.selected.length)
    $('#choiceCount').hidden = !pending.length
    $('#choiceCount').textContent = String(pending.length)
    $('#pendingChoices').hidden = !pending.length
    const first = pending[0]
    if (!first) return
    const label = pending.length === 1 ? t('Review ' + kind(first) + ' options', kind(first) + ' 후보 고르기')
      : t('Review ' + pending.length + ' sets of options', '선택할 목록 ' + pending.length + '개 보기')
    $('#pendingChoices span').textContent = label
    $('#pendingChoices').onclick = () => { select(first.id); panel.openGallery() }
  }
  function canContinue() {
    if (pending || state.active || state.approval || state.connection !== 'ready') {
      report(t('Wait for the current reply, then try again.', '진행 중인 응답이 끝난 뒤 다시 누르세요.'), true)
      return false
    }
    // Pick a coordinator first. A discard closes the set before its request is sent.
    if (!state.provider || localTool(state.provider) && state.defaultAccess && !state.access) {
      $('#provider').click()
      return false
    }
    return true
  }
  // Re-read or change the set first. The request names only what the person saw.
  function followUp(command, group, intent, text) {
    if (canContinue()) run(command, null, { group, intent, text })
  }
  function nextStep(group) {
    if (!reference(group)) return null
    return button(group.kind === 'yammy' ? t('Verify and apply', '검증하고 반영하기') : t('Apply and continue', '선택 반영하고 다음 단계로'),
      () => followUp('list', group, 'continue'), 'primary')
  }
  // Prototypes are apps running on the project machine. Starting them runs project code, so the
  // coordinator does it. The request names only the set's id.
  function startPrototypes(group) {
    if (group.kind !== 'showcase' || !/^showcase:[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(group.id)) return null
    return button(t('Start prototypes', '프로토타입 띄우기'), () => {
      if (!canContinue()) return
      panel.chat()
      submit(t('Start the prototypes of ' + group.id + ' so I can compare them.', group.id + ' 프로토타입을 비교할 수 있게 띄워 줘.'))
    }, 'preview')
  }
  const requests = {
    continue: (group, ref) => group.kind === 'yammy'
      ? t('Verify and apply the Yammy selection saved in Choices (' + ref + ').', 'Choices에 저장한 Yammy 선택(' + ref + ')을 검수하고 반영해 줘.')
      : t('Continue planning with the selection saved in Choices (' + ref + ').', 'Choices에 저장한 선택(' + ref + ')을 반영해 다음 기획 단계로 진행해 줘.'),
    end: (group, ref) => t('I discarded every option in Choices (' + ref + '). End this planning.', 'Choices(' + ref + ')의 후보를 모두 버렸어. 이번 기획을 끝내 줘.'),
    renew: (group, ref) => t('I discarded every option in Choices (' + ref + '). Make new options.', 'Choices(' + ref + ')의 후보를 모두 버렸어. 새 후보를 만들어 줘.'),
    ask: (group, ref) => t('My request below is about the options in Choices (' + ref + ').', '아래 요청은 Choices(' + ref + ')의 후보에 관한 거야.'),
  }
  // The person's own words follow a fixed request. Catalog text never reaches the chat.
  function handoff({ group, intent, text }, result) {
    // A discarded set leaves the list. The CLI returns it with its new revision.
    const discarded = intent === 'end' || intent === 'renew'
    const latest = discarded ? result.group : groups.find(g => g.id === group.id)
    const ref = reference(latest)
    if (warnings.length || !ref || latest.id !== group.id || (discarded ? latest.discarded !== true
      : latest.revision !== group.revision || intent === 'continue' && !latest.selected.length)) {
      return report(t('Could not confirm this selection. Review Choices again.', '저장한 선택을 확인할 수 없습니다. 선택 목록을 다시 확인하세요.'), true)
    }
    if (!canContinue()) {
      if (discarded) report(t('Discarded every option. Tell the coordinator in chat what to do next.', '후보를 모두 버렸습니다. 다음 할 일은 대화에서 조정자에게 알려 주세요.'), true)
      return
    }
    panel.chat()
    const command = group.kind === 'yammy' && canRunYammy() ? '/gusta-yammy ' : ''
    submit(command + requests[intent](group, ref) + t(' Stop if the revision differs.', ' revision이 다르면 중단해 줘.') + (text ? '\n\n' + text : ''))
    if (text && pending) asks.delete(group.id)
  }
  function footer(group, picked) {
    const changed = picked.size !== group.selected.length || group.selected.some(id => !picked.has(id))
    bar.replaceChildren()
    // Choose this saves one option. The bar holds a combined draft or the saved selection.
    bar.hidden = !changed && !group.selected.length
    if (bar.hidden) return
    const clear = style => button(t('Clear selection', '선택 해제'), () => run('clear'), style)
    const count = t(picked.size + ' of ' + group.options.length + ' selected', group.options.length + '개 중 ' + picked.size + '개 선택')
    const row = element('div', null, 'row')
    row.append(element('span', count))
    if (changed) {
      row.append(button(t('Reset draft', '선택 되돌리기'), () => { drafts.delete(group.id); draw() }))
    } else row.append(clear())
    bar.append(row)
    if (!changed) {
      const next = nextStep(group)
      if (next) {
        bar.append(next, element('p', localTool(state.provider) && (!state.access || state.access === 'plan')
          ? t('The coordinator continues in chat. With read-only access it can plan but not edit files.', '조정자가 대화에서 이어 갑니다. 읽기 전용이면 계획만 세우고 파일은 고치지 않습니다.')
          : t('The coordinator continues in chat from your saved selection.', '조정자가 저장된 선택을 이어받아 대화에서 진행합니다.')))
      }
      if (group.kind === 'yammy') {
        const text = group.prepared ? t('Show review folder', '검토할 작업 폴더 확인') : t('Prepare for review', '별도 폴더에서 검토 준비')
        bar.append(button(text, () => run('prepare'), next ? 'secondary' : 'primary'))
      }
    } else if (!picked.size) {
      bar.append(clear('primary'))
    } else {
      const save = button(t('Save selection', '선택 저장'), () => run('select', [...picked]), 'primary')
      save.disabled = picked.size > 64
      bar.append(save)
      if (picked.size > 64) bar.append(element('p', t('Select up to 64 options.', '최대 64개까지 선택하세요.')))
    }
  }
  function optionCard(group, option, picked, index) {
    const chosen = group.selected.includes(option.id)
    const card = element('div', null, chosen ? 'optionCard picked' : 'optionCard')
    // A Showcase keeps one approach. Other sets can save several options together.
    const several = group.kind !== 'showcase'
    const head = element(several ? 'label' : 'div', null, 'optionHead')
    if (several) {
      const control = element('input')
      control.type = 'checkbox'
      control.name = 'candidate'
      control.checked = picked.has(option.id)
      control.onchange = () => {
        if (control.checked) picked.add(option.id)
        else picked.delete(option.id)
        drafts.set(group.id, { revision: group.revision, picked })
        footer(group, picked)
      }
      head.append(control)
    }
    const body = element('div')
    const number = element('span', String(index + 1).padStart(2, '0'), 'ordinal')
    body.append(number, element('strong', option.title))
    if (option.summary) body.append(element('p', option.summary))
    head.append(body)
    card.append(head)
    if (option.detail || option.files?.length) {
      const more = element('details')
      more.append(element('summary', t('Details', '자세히 보기') + (option.files?.length ? t(' · Files ' + option.files.length, ' · 파일 ' + option.files.length + '개') : '')))
      if (option.detail) more.append(element('div', option.detail))
      for (const file of option.files ?? []) more.append(element('code', file))
      card.append(more)
    }
    const choose = button(chosen ? t('Chosen', '선택함') : t('Choose this', '이 안 선택'), () => run('select', [option.id]), 'choose')
    choose.disabled = chosen
    if (chosen) choose.prepend(icon('check'))
    card.append(choose)
    return card
  }
  // What still needs a decision stays in view while another set is open.
  function decideNow(waiting, group) {
    const list = element('nav', null, 'decideNow')
    list.setAttribute('aria-label', t('Waiting for you', '결정을 기다리는 목록'))
    list.append(element('div', t('Waiting for you · ', '결정을 기다리는 목록 · ') + waiting.length, 'eyebrow'))
    for (const g of waiting) {
      const item = button(kind(g) + ' · ' + g.title, () => select(g.id))
      item.append(element('small', t(g.options.length + ' options', '후보 ' + g.options.length + '개')))
      if (g.id === group.id) item.setAttribute('aria-current', 'true')
      list.append(item)
    }
    return list
  }
  // When no option fits: the person's own words, new options, or the end of this planning.
  function alternatives(group) {
    const box = element('section', null, 'noneFit')
    const heading = t('None of these?', '마음에 드는 안이 없나요?')
    box.setAttribute('aria-label', heading)
    box.append(element('h3', heading))
    const words = element('textarea')
    words.rows = 2
    words.maxLength = 4000
    words.placeholder = t('Ask in your own words…', '원하는 것을 직접 말해 보세요…')
    words.setAttribute('aria-label', words.placeholder)
    words.value = asks.get(group.id) ?? ''
    const ask = button(t('Ask the coordinator', '조정자에게 보내기'), () => {
      const text = words.value.trim()
      if (text) followUp('list', group, 'ask', text)
    }, 'secondary')
    ask.disabled = !words.value.trim()
    words.oninput = () => {
      asks.set(group.id, words.value)
      ask.disabled = !words.value.trim()
    }
    words.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter' || event.shiftKey) return
      event.preventDefault()
      ask.onclick()
    }
    const renew = button(t('Discard all and ask for new options', '모두 버리고 새 후보 받기'), () => followUp('discard', group, 'renew'), 'discard')
    // A Yammy run has already closed. Discarding only records that nothing is applied.
    const end = group.kind === 'yammy'
      ? button(t('Discard all and end this run', '모두 버리고 이번 실행 끝내기'), () => run('discard'), 'discard')
      : button(t('Discard all and end this planning', '모두 버리고 이번 기획 끝내기'), () => followUp('discard', group, 'end'), 'discard')
    box.append(words, ask, renew, end)
    return box
  }
  function draw() {
    indicators()
    const group = current()
    sets.replaceChildren()
    for (const g of groups) {
      const name = (g.selected.length ? '✓ ' : '') + kind(g) + ' · ' + g.title
      sets.append(new Option(name, g.id))
    }
    sets.value = selected
    sets.title = ''
    if (!groups.length) sets.append(new Option(t('Choices', '선택'), ''))
    sets.disabled = !!action || !groups.length
    cards.replaceChildren()
    bar.hidden = !group
    for (const item of warnings) cards.append(element('div', item, 'warn'))
    if (!group) {
      const empty = element('div', null, 'center emptyGallery')
      empty.append(icon('spark'), element('h2', ready ? t('No choices yet', '아직 고를 후보가 없습니다') : t('Update GUSTA', 'GUSTA 업데이트')),
        element('p', ready
          ? t('Saved sketches, showcases and reviewed Yammy improvements appear here. Refresh after finishing work on another device.', '스케치, 쇼케이스, 검토를 마친 Yammy 결과가 여기에 표시됩니다. 다른 기기에서 작업했다면 새로 고치세요.')
          : t('Update the CLI on the project machine and reconnect to review choices.', '프로젝트가 있는 기기의 CLI를 업데이트한 뒤 다시 연결하세요.')))
      if (!ready) empty.append(element('code', 'npm install -g @haeram/gusta@latest'))
      cards.append(empty)
      return
    }
    const picked = drafts.get(group.id)?.picked ?? new Set(group.selected)
    const waiting = groups.filter(g => !g.selected.length)
    if (waiting.some(g => g.id !== group.id)) cards.append(decideNow(waiting, group))
    const label = group.prepared ? t('Ready to review', '검토 준비 완료')
      : group.selected.length ? t('Saved', '저장 완료') : t('Decide now', '지금 고를 것')
    const summary = element('div', null, 'setSummary')
    sets.title = group.title
    summary.append(element('div', label + ' · ' + kind(group) + (group.shared ? t(' · Shared', ' · 공유') : t(' · This device', ' · 이 기기')), 'eyebrow'),
      element('h2', question(group)), element('p', group.title, 'topic'))
    const how = group.kind === 'showcase' ? t('Choose one approach.', '한 가지 방식을 고르세요.') :
      t('Choose one, or tick several and save them together.', '하나를 고르거나 여러 개에 체크해 함께 저장하세요.')
    summary.append(element('p', group.prepared
      ? t('Changing your selection keeps the existing review branch · ', '선택을 바꿔도 기존 검토 브랜치를 유지합니다 · ') + group.prepared
      : group.selected.length ? t('Saved. Use the button below to carry it into the next step.', '저장했습니다. 아래 버튼으로 이 선택을 반영해 다음 단계로 넘어갑니다.')
      : how + t(' Saving records your choice without changing this branch.', ' 저장해도 이 브랜치에 바로 반영되지 않습니다.')))
    // A showcase is compared on its running prototypes, which the hub shows side by side.
    const prototypes = group.kind === 'showcase'
    if (prototypes && typeof group.hub !== 'string') {
      summary.append(element('p', t('Prototypes are not running on this device. Refresh after they start.', '이 기기에서 프로토타입이 실행 중이 아닙니다. 띄운 뒤 새로 고치세요.')))
      const start = startPrototypes(group)
      if (start) summary.append(start)
    } else {
      const preview = button(prototypes ? t('View prototypes', '프로토타입 보기') : t('Open in browser', '브라우저에서 보기'), () => run('preview'), 'preview')
      preview.prepend(icon('external'))
      summary.append(preview)
    }
    cards.append(summary)
    const grid = element('div', null, 'optionGrid')
    group.options.forEach((option, i) => grid.append(optionCard(group, option, picked, i)))
    const archive = button(t('Archive this set', '이 목록 보관하기'), () => run('dismiss'), 'archive')
    archive.title = t('Hide this set from Choices. Saved selections and work stay.', '선택 목록에서 숨깁니다. 저장한 선택과 작업 결과는 지우지 않습니다.')
    cards.append(grid, alternatives(group), archive)
    footer(group, picked)
  }
  function select(id) {
    selected = id
    report('')
    draw()
    cards.scrollTop = 0
  }
  function receive(message) {
    if (!ready || !action || request !== message.request) return
    clearTimeout(timer)
    const { command, after } = action
    action = null
    busy(false)
    if (message.error) return report(message.error, true)
    if (message.cancelled) return report('')
    if (message.opened && message.hub) return report(state.remote
      ? t('If a prototype stays blank, forward ports ' + message.port + ' in VS Code.', '화면이 비어 있으면 VS Code에서 ' + message.port + ' 포트를 전달하세요.')
      : t('Opened the prototypes. Compare them, then pick one here.', '프로토타입을 열었습니다. 비교한 뒤 여기서 하나를 고르세요.'))
    if (message.opened) return report(state.remote
      ? t('If the gallery does not open, forward port ' + message.port + ' in VS Code.', '갤러리가 열리지 않으면 VS Code에서 ' + message.port + ' 포트를 전달하세요.')
      : t('Opened the gallery. Refresh after making changes.', '브라우저에서 선택 후 새로 고치세요.'))
    const { result } = message
    if (!Array.isArray(result?.groups)) return report(t('Refresh Choices.', '선택 목록을 새로 고치세요.'), true)
    groups = result.groups
    warnings = Array.isArray(result.warnings) ? result.warnings : []
    if (command !== 'list') drafts.delete(selected)
    let stale = false
    for (const [id, draft] of drafts) {
      if (groups.find(g => g.id === id)?.revision !== draft.revision) {
        drafts.delete(id)
        stale = true
      }
    }
    for (const id of asks.keys()) if (!groups.some(g => g.id === id)) asks.delete(id)
    if (!current()) selected = (groups.find(g => !g.selected.length) ?? groups[0])?.id || ''
    draw()
    report(result.notice || (stale ? t('Options changed. Review the new set.', '후보가 변경됐습니다. 다시 확인하세요.') : ''), stale)
    if (after) handoff(after, result)
  }
  function sync({ gate, reset, changed }) {
    if (reset) {
      sheet.close()
      ready = false
      action = null
      groups = []
      warnings = []
      selected = ''
      drafts.clear()
      asks.clear()
      clearTimeout(timer)
      report('')
    }
    const before = ready
    ready = !gate && state.connection === 'ready' && state.choices
    if (!ready) sheet.close()
    if (reset || changed || before !== ready) draw()
    if (ready && !before) run('list')
    busy(!!action)
  }
  sets.onchange = () => select(sets.value)
  $('#refreshChoices').onclick = () => run('list')
  return { receive, sync, refresh() { run('list') } }
}

// Ask before a write, inside the panel. Catalog text is shown, never sent.
// Escape, the backdrop and Cancel leave the set unchanged.
function choiceSheet() {
  const dialog = $('#confirm'), list = $('#confirmOptions'), field = $('#whyInput'), accept = $('#confirmAccept')
  const shown = 6
  let done = null
  // A reason travels with a selection. The CLI keeps it on this device.
  function check() {
    const bad = field.value.length > 140 || /[|\r\n]/.test(field.value)
    field.setAttribute('aria-invalid', String(bad))
    $('#whyHint').textContent = bad ? t('Up to 140 characters without pipes.', '세로줄 없이 140자 이내로 입력하세요.')
      : t('Optional · Saved on this device.', '선택 사항 · 이 기기에 저장합니다.')
    accept.disabled = bad
  }
  function copy(command, group, picked, intent) {
    const saved = group.options.filter(o => group.selected.includes(o.id))
    if (command === 'select') {
      const options = group.options.filter(o => picked.includes(o.id))
      return { options, accept: t('Save', '저장'),
        title: options.length > 1 ? t('Save these ' + options.length + ' options?', options.length + '개 안을 저장할까요?') : t('Save this option?', '이 안을 저장할까요?'),
        effect: t('Saving records your choice. This branch stays unchanged.', '선택을 기록합니다. 이 브랜치는 바뀌지 않습니다.') }
    }
    if (command === 'clear') return { options: saved, accept: t('Clear selection', '선택 해제'),
      title: t('Clear your saved selection?', '저장한 선택을 해제할까요?'),
      effect: (group.shared ? t('Clears the selection on every device.', '모든 기기에서 선택을 해제합니다.')
        : t('Clears the selection on this device.', '이 기기에서 선택을 해제합니다.')) +
        t(' All options and work stay available.', ' 모든 후보와 작업 결과는 그대로 남습니다.') }
    if (command === 'prepare') return { options: saved, accept: t('Prepare', '검토 준비'),
      title: t('Prepare the saved changes for review?', '저장한 변경을 검토할 준비를 할까요?'),
      effect: t('GUSTA creates an isolated worktree. Your current branch stays unchanged.', '별도 작업 폴더를 만듭니다. 현재 브랜치는 바뀌지 않습니다.') }
    if (command === 'dismiss') return { options: saved, accept: t('Archive', '보관'),
      title: t('Archive this set?', '이 목록을 보관할까요?'),
      effect: t('Hides this set from Choices. Saved selections and work stay.', '선택 목록에서 숨깁니다. 저장한 선택과 작업 결과는 남습니다.') }
    const then = {
      renew: t(' Then the coordinator makes new options in chat.', ' 이어서 조정자가 대화에서 새 후보를 만듭니다.'),
      end: t(' Then the coordinator ends this planning in chat.', ' 이어서 조정자가 대화에서 이번 기획을 마칩니다.'),
    }[intent] ?? ''
    return { options: group.options, accept: t('Discard all', '모두 버리기'), danger: true,
      title: t('Discard every option in this set?', '이 목록의 후보를 모두 버릴까요?'),
      effect: (group.shared ? t('Closes this set in Choices on every device.', '모든 기기의 선택 목록에서 이 목록을 닫습니다.') : t('Closes this set in Choices.', '선택 목록에서 이 목록을 닫습니다.')) +
        t(' No files or branches are deleted.', ' 파일과 브랜치는 지우지 않습니다.') + then }
  }
  function open({ command, group, picked = [], intent, label }, next) {
    const { title, effect, options, danger, accept: text } = copy(command, group, picked, intent)
    $('#confirmSet').textContent = label + ' · ' + group.title
    $('#confirmTitle').textContent = title
    list.replaceChildren()
    for (const option of options.slice(0, shown)) {
      const item = element('li')
      item.append(element('span', String(group.options.indexOf(option) + 1).padStart(2, '0'), 'ordinal'), element('span', option.title))
      list.append(item)
    }
    if (options.length > shown) list.append(element('li', t('+ ' + (options.length - shown) + ' more', '외 ' + (options.length - shown) + '개'), 'more'))
    list.hidden = !options.length
    $('#confirmWhy').hidden = command !== 'select'
    field.value = ''
    check()
    $('#confirmEffect').textContent = effect
    accept.textContent = text
    accept.classList.toggle('danger', !!danger)
    done = next
    dialog.showModal()
    if (command === 'select') field.focus()
    else if (danger || command === 'clear') $('#confirmCancel').focus()
    else accept.focus()
  }
  function close() {
    done = null
    if (dialog.open) dialog.close()
  }
  field.oninput = check
  $('#confirmCancel').onclick = close
  dialog.onclick = event => { if (event.target === dialog) close() }
  dialog.oncancel = () => { done = null }
  $('#confirm form').onsubmit = event => {
    event.preventDefault()
    if (!dialog.open || accept.disabled || !done) return
    const next = done, why = $('#confirmWhy').hidden ? '' : field.value.trim()
    close()
    next(why)
  }
  return {
    open,
    close,
    asks: (command, group) => ['select', 'clear', 'dismiss', 'discard'].includes(command) || command === 'prepare' && !group.prepared,
  }
}
