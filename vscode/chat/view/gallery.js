'use strict'

// The user's draft is bound to an exact revision. A refresh can update
// unrelated sets but must never carry a draft to changed candidates.
function choiceGallery() {
  const sets = $('#sets'), cards = $('#cards'), bar = $('#saveBar'), notice = $('#choiceNotice')
  const drafts = new Map()
  let ready = false, selected = '', groups = [], warnings = [], request = Date.now(), action, timer
  const current = () => groups.find(group => group.id === selected)
  const kind = group => ({ sketch: t('Sketch', '스케치'), showcase: t('Showcase', '쇼케이스'), yammy: 'Yammy' })[group.kind]
  const button = (text, click, style) => {
    const node = element('button', text, style)
    node.onclick = click
    return node
  }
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
  function run(next, picked) {
    if (!ready || action) return
    const group = current()
    const command = next === 'continue' ? 'list' : next
    const ref = command === 'list' || !group ? {} : { id: group.id, revision: group.revision }
    action = { command, handoff: next === 'continue' ? group : null }
    busy(true)
    report(next === 'list' ? t('Refreshing choices…', '선택 목록을 불러오는 중…') : t('Working…', '처리 중…'))
    send('choices', { request: ++request, action: command, ...ref, ...(picked ? { selected: picked } : {}) })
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
    if (!pending && !state.active && !state.approval && state.connection === 'ready') return true
    report(t('Wait for the current reply, then try again.', '진행 중인 응답이 끝난 뒤 다시 누르세요.'), true)
    return false
  }
  function nextStep(group) {
    if (!/^(sketch|showcase|yammy):[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(group.id) ||
        group.id.split(':')[0] !== group.kind || !/^[a-f0-9]{64}$/.test(group.revision)) return null
    return button(group.kind === 'yammy' ? t('Verify and apply', '검증하고 반영하기') : t('Apply and continue', '선택 반영하고 다음 단계로'), () => {
      if (canContinue()) run('continue')
    }, 'primary')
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
  // Send only the validated identifiers the person saw, never text from the catalog.
  function handoff(group) {
    const latest = current()
    if (warnings.length || latest?.id !== group.id || latest.revision !== group.revision || !latest.selected.length) {
      return report(t('Could not confirm this selection. Review Choices again.', '저장한 선택을 확인할 수 없습니다. 선택 목록을 다시 확인하세요.'), true)
    }
    if (!canContinue()) return
    const ref = group.id + ', revision ' + group.revision
    const text = group.kind === 'yammy'
      ? t('Verify and apply the Yammy selection saved in Choices (' + ref + ').', 'Choices에 저장한 Yammy 선택(' + ref + ')을 검수하고 반영해 줘.')
      : t('Continue planning with the selection saved in Choices (' + ref + ').', 'Choices에 저장한 선택(' + ref + ')을 반영해 다음 기획 단계로 진행해 줘.')
    panel.chat()
    const command = group.kind === 'yammy' && state.codexYammy ? '/gusta-yammy ' : ''
    submit(command + text + t(' Stop if the revision differs.', ' revision이 다르면 중단해 줘.'))
  }
  function footer(group, picked) {
    const changed = picked.size !== group.selected.length || group.selected.some(id => !picked.has(id))
    bar.replaceChildren()
    const count = t(picked.size + ' of ' + group.options.length + ' selected', group.options.length + '개 중 ' + picked.size + '개 선택')
    const row = element('div', null, 'row')
    row.append(element('span', count))
    if (changed) {
      row.append(button(t('Reset draft', '선택 되돌리기'), () => { drafts.delete(group.id); draw() }))
    } else if (group.selected.length) {
      row.append(button(t('Clear selection', '선택 해제'), () => run('clear')))
    }
    bar.append(row)
    if (group.selected.length && !changed) {
      const next = nextStep(group)
      if (next) {
        bar.append(next, element('p', group.kind === 'yammy' && state.codexYammy
          ? t('Review and approve a separate Codex CLI session to apply this selection.', '저장한 선택을 반영할 별도 Codex CLI 세션을 확인하고 승인하세요.')
          : localTool(state.provider) && (!state.access || state.access === 'plan')
          ? t('The coordinator continues in chat. With read-only access it can plan but not edit files.', '조정자가 대화에서 이어 갑니다. 읽기 전용이면 계획만 세우고 파일은 고치지 않습니다.')
          : t('The coordinator continues in chat from your saved selection.', '조정자가 저장된 선택을 이어받아 대화에서 진행합니다.')))
      }
      if (group.kind === 'yammy') {
        const text = group.prepared ? t('Show review folder', '검토할 작업 폴더 확인') : t('Prepare for review', '별도 폴더에서 검토 준비')
        bar.append(button(text, () => run('prepare'), next ? 'secondary' : 'primary'))
      }
    } else {
      const save = button(t('Save selection', '선택 저장'), () => run('select', [...picked]), 'primary')
      save.disabled = !changed || !picked.size || picked.size > 64
      bar.append(save)
      if (picked.size > 64) bar.append(element('p', t('Select up to 64 options.', '최대 64개까지 선택하세요.')))
    }
  }
  function optionCard(group, option, picked, index) {
    const card = element('div', null, 'optionCard')
    const label = element('label')
    const control = element('input')
    control.type = group.kind === 'showcase' ? 'radio' : 'checkbox'
    control.name = 'candidate'
    control.checked = picked.has(option.id)
    control.onchange = () => {
      if (control.type === 'radio') picked.clear()
      if (control.checked) picked.add(option.id)
      else picked.delete(option.id)
      drafts.set(group.id, { revision: group.revision, picked })
      footer(group, picked)
    }
    const body = element('div')
    const number = element('span', String(index + 1).padStart(2, '0'), 'ordinal')
    body.append(number, element('strong', option.title))
    if (option.summary) body.append(element('p', option.summary))
    label.append(control, body)
    card.append(label)
    if (option.detail || option.files?.length) {
      const more = element('details')
      more.append(element('summary', t('Details', '자세히 보기') + (option.files?.length ? t(' · Files ' + option.files.length, ' · 파일 ' + option.files.length + '개') : '')))
      if (option.detail) more.append(element('div', option.detail))
      for (const file of option.files ?? []) more.append(element('code', file))
      card.append(more)
    }
    return card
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
    const label = group.prepared ? t('Ready to review', '검토 준비 완료')
      : group.selected.length ? t('Saved', '저장 완료') : t('Awaiting selection', '선택 대기')
    const title = group.kind === 'sketch' ? t('Compare designs', '시안 비교') :
      group.kind === 'yammy' ? t('Review improvements', '개선 사항 검토') : t('Compare approaches', '구현 방식 비교')
    const summary = element('div', null, 'setSummary')
    sets.title = group.title
    summary.append(element('div', label + (group.shared ? t(' · Shared', ' · 공유') : t(' · This device', ' · 이 기기')), 'eyebrow'), element('h2', title))
    const how = group.kind === 'showcase' ? t('Pick one approach.', '한 가지 방식을 선택하세요.') :
      t('Pick one or more options.', '원하는 후보를 모두 고르세요.')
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
    cards.append(grid, archive)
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
    const { command, handoff: requested } = action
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
    if (!current()) selected = (groups.find(g => !g.selected.length) ?? groups[0])?.id || ''
    draw()
    if (requested) return handoff(requested)
    report(result.notice || (stale ? t('Options changed. Review the new set.', '후보가 변경됐습니다. 다시 확인하세요.') : ''), stale)
  }
  function sync({ gate, reset, changed }) {
    if (reset) {
      ready = false
      action = null
      groups = []
      warnings = []
      selected = ''
      drafts.clear()
      clearTimeout(timer)
      report('')
    }
    const before = ready
    ready = !gate && state.connection === 'ready' && state.choices
    if (reset || changed || before !== ready) draw()
    if (ready && !before) run('list')
    busy(!!action)
  }
  sets.onchange = () => select(sets.value)
  $('#refreshChoices').onclick = () => run('list')
  return { receive, sync, refresh() { run('list') } }
}
