'use strict'

// A selection includes prerequisite units and all the tasks of each lane.
// Keep the explicit choices separate so unchecking a dependent removes only
// those prerequisites the user didn't also ask for.
function selection(tasks, choices) {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const lanes = new Map()
  for (const t of tasks) if (t.lane) {
    if (!lanes.has(t.lane)) lanes.set(t.lane, [])
    lanes.get(t.lane).push(t.id)
  }
  const pending = [...choices], ids = new Set(), blocked = []
  while (pending.length) {
    const id = pending.pop()
    if (ids.has(id)) continue
    ids.add(id)
    const t = byId.get(id)
    if (!t || t.assignment || t.mainSession || t.st !== 'todo') blocked.push(id)
    if (t) pending.push(...t.waitingOn, ...(lanes.get(t.lane) || []))
  }
  return { ids, blocked }
}

function workPanel() {
  const board = $('#board'), groups = $('#groups'), notice = $('#workNotice')
  const choices = new Set(), drafts = new Map()
  const states = { starting: '시작 중', doing: '진행 중', approved: '검토 통과', blocked: '차단', reviewing: '검토 중', ready: '검토 대기', integrating: '통합 중',
    integrated: '통합 완료', verifying: '검증 중', committing: '저장 중', preparing: '준비 중', released: '해제', changes_requested: '수정 요청',
    running: '실행 중', stopped: '실행 종료', idle: '실행 전', 'host-lost': '실행기 종료 감지', 'unknown-host': '다른 기기', 'heartbeat-stale': '응답 지연',
    active: '활성', failed: '실패', completed: '실행 완료', interrupted: '중단', 'needs-attention': '확인 필요', 'decision-wait': '답변 대기 만료',
    'dispatch-limit': '배정 한도 도달', 'usage-limit': '사용량 한도 도달', 'main-session': '메인 세션 작업', finished: '종료',
    cleaning: '정리 중', recovered: '실행기 복구', 'target-lost': '작업 공간 확인 필요', cancelled: '취소됨' }
  const status = key => Object.hasOwn(states, key) ? states[key] : key
  const busy = () => state.active || state.approval || pending || state.connection !== 'ready'
  const visible = () => !$('#work').hidden
  let viewing = false, ready = false, selected = null, request = 0, timer, snapshot, previous = '', name = '', workers = [], reviewer = []
  let watch = false, autoOpen = false, capacity = '4', budget = '200'
  let workerNote = '', originalDraft = ''
  const label = text => element('div', text, 'sub')
  const when = at => new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  function action(text, click, style = '') {
    const button = element('button', text, style)
    button.onclick = click
    return button
  }
  function tabs() {
    $('#chatTab').ariaPressed = String(!viewing)
    $('#workTab').ariaPressed = String(viewing)
    $('#work').hidden = !viewing || !ready
    $('#chat').hidden = !$('#startup').hidden || visible()
  }
  function chat() {
    viewing = false
    tabs()
    if (!$('#chat').hidden && !state.approval) input.focus()
  }
  function refresh() {
    clearTimeout(timer)
    if (!ready || document.hidden || (!viewing && !watch)) return
    $('#reload').disabled = true
    if (!snapshot) notice.textContent = '작업을 불러오는 중…'
    send('monitor', { work: selected, request: ++request, fingerprint: previous })
    timer = setTimeout(() => {
      $('#reload').disabled = false
      notice.textContent = '응답이 지연됩니다. 연결을 확인한 후 새로 고침을 눌러 주세요.'
    }, 20000)
  }
  function switchGroup(work) {
    if (work !== selected) {
      selected = work
      previous = ''
      snapshot = null
      board.replaceChildren()
      workers = reviewer = []
      budget = '200'
      board.scrollTop = 0
    }
    viewing = true
    tabs()
    refresh()
  }
  $('#chatTab').onclick = chat
  $('#workTab').onclick = () => switchGroup(selected)
  function assign(draft) {
    if (busy()) return
    if (draft && !state.modelSelection) return hint('입력한 요청을 작업자에게 보내려면 프로젝트의 GUSTA CLI를 업데이트하세요.')
    if (draft.length > 4000) return hint('작업자에게 보낼 요청을 4,000자 이내로 줄여 주세요.')
    workerNote = originalDraft = draft
    switchGroup(null)
    board.scrollTop = 0
    groups.focus()
  }
  $('#reload').onclick = refresh
  groups.onchange = () => switchGroup(groups.value || null)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })

  function questions(count) {
    $('#badge').textContent = String(count)
    $('#badge').hidden = !count
  }
  function jump(work) {
    if (!ready) return
    switchGroup(work)
    board.scrollTop = 0
  }

  function sync({ gate, reset }) {
    if (reset) {
      clearTimeout(timer)
      viewing = watch = autoOpen = false
      selected = snapshot = null
      choices.clear()
      drafts.clear()
      name = previous = ''
      workers = reviewer = []
      workerNote = originalDraft = ''
      capacity = '4'
      budget = '200'
      groups.replaceChildren(new Option('프로젝트 전체', ''))
      board.replaceChildren()
      notice.textContent = ''
      questions(state.questions?.count || 0)
    }
    ready = !gate && state.connection === 'ready'
    if (!ready) viewing = false
    $('#tabs').hidden = !ready
    tabs()
    if (autoOpen && ready && !busy()) {
      autoOpen = false
      switchGroup(selected)
    }
    if (ready) for (const button of $$('#work .propose')) button.disabled = !!busy() || button.dataset.invalid === 'true'
  }
  function proposal(button, valid) {
    button.classList.add('propose')
    button.dataset.invalid = String(!valid)
    button.disabled = !valid || !!busy()
  }
  function propose(command, key) {
    if (busy()) return
    chat()
    submit(command, false, key)
  }
  function completed(event) {
    if (!event.work || !['start', 'run', 'reply', 'stop', 'check'].includes(event.action)) return
    if (event.action === 'start') {
      choices.clear()
      name = ''
    }
    if (event.action === 'run') {
      if (input.value.trim() === originalDraft && workerNote === originalDraft) input.value = ''
      workerNote = originalDraft = ''
    }
    if (event.work !== selected) {
      previous = ''
      workers = reviewer = []
      budget = '200'
      snapshot = null
      board.replaceChildren()
    }
    selected = event.work
    autoOpen = true
  }
  function teamState(group) {
    const phase = group.state === 'stopped' && group.outcome ? group.outcome : group.state
    return [group.limitedUntil ? '한도 해제 ' + when(group.limitedUntil) : group.waitingUntil && group.questions ? '답변 대기 · ' + when(group.waitingUntil) + '까지' :
      group.status === 'active' ? status(phase) : status(group.status),
      group.questions ? '질문 ' + group.questions : '', group.blocked > group.questions ? '차단 ' + (group.blocked - group.questions) : ''].filter(Boolean).join(' · ')
  }
  function taskRow(task, pick) {
    const row = pick ? element('label', null, 'task') :
      action('', () => propose('/monitor ' + selected + ' ' + task.id), 'task')
    if (!pick) {
      row.title = '목표, 완료 조건과 변경 파일 보기'
      proposal(row, true)
    }
    const a = task.assignment
    if (pick) {
      const checkbox = element('input')
      checkbox.type = 'checkbox'
      checkbox.value = task.id
      checkbox.disabled = !!a || task.mainSession || task.st !== 'todo'
      checkbox.dataset.unavailable = String(checkbox.disabled)
      row.append(checkbox)
    }
    const body = element('div')
    const title = element('div', null, 'taskTitle')
    title.append(element('span', task.id), document.createTextNode('  ' + task.title))
    const detail = [task.lane && '묶음 ' + task.lane,
      a ? status(a.status) : task.covered ? task.covered.work + (task.covered.integrated ? '에 이미 통합됨' : '에 포함됨') : task.mainSession ? '메인 세션 전용' : task.ready ? '배정 가능' : task.st !== 'todo' ? task.st : '대기',
      a && a.group !== selected && a.group,
      task.waitingOn.length && '선행 ' + task.waitingOn.join(' '),
      task.conflicts.length && '경로 중복 ' + task.conflicts.join(' '),
      a?.queued && '전달 대기'].filter(Boolean)
    if (a?.taskId && a.taskId !== task.id) detail.push('현재 ' + a.taskId)
    if (a?.dispatch) {
      const d = a.dispatch
      detail.push((d.role === 'reviewer' ? '검토 ' : '담당 ') + (names[d.provider] || d.provider) + ' #' + d.slot + (d.model ? ' · ' + d.model : ''))
      if (d.handoffs?.length) detail.push('인계 ' + d.handoffs.join(' '))
      if (d.role === 'reviewer' && a.worker) detail.push('구현 ' + (names[a.worker] || a.worker))
    } else if (a?.owner) detail.push(a.owner)
    body.append(title, label(detail.join(' · ')))
    if (a?.status === 'blocked') row.classList.add('blocked')
    if (a && a.taskId === task.id) {
      const summary = a.review?.summary || (a.decision ? '' : a.reason || a.dispatch?.summary)
      if (summary) body.append(label(summary + (a.review?.findings ? ' · 지적 ' + a.review.findings + '건' : '')))
    }
    row.append(body)
    return row
  }
  function project(data) {
    board.append(element('h2', '구현 맡기기', 'sectionTitle'),
      label('작업자가 별도 공간에서 코드를 수정하고 검토자가 변경 사항을 확인합니다.'))
    if (workerNote) board.append(label('작성한 요청은 작업자 배정 단계에서 확인하고 수정할 수 있습니다.'))
    if (data.groups.length) {
      board.append(element('h2', '기존 작업 이어가기'))
      for (const g of data.groups.slice(0, 6)) {
        const button = action('', () => switchGroup(g.id), 'groupLink')
        button.append(element('b', g.id), label(teamState(g)))
        board.append(button)
      }
    }
    if (!data.tasks.length) {
      if (!data.errors.length) board.append(label(data.groups.length ? '현재 브랜치에 열린 태스크가 없습니다. 묶음을 선택해 통합 기록과 검증 결과를 확인하세요.' :
        '아직 배정할 태스크가 없습니다. /gusta sketch에서 작업을 나누고 태스크를 커밋한 뒤 새로 고침하세요.'))
      return
    }
    board.append(element('h2', '새 작업 묶음'), label('구현할 태스크를 고르세요. 묶음을 만든 뒤 작업자와 모델을 지정합니다.'))
    const field = element('input')
    field.placeholder = '묶음 이름  ·  예) feature'
    field.setAttribute('aria-label', '새 작업 묶음 이름')
    field.type = 'text'
    field.maxLength = 60
    field.value = name
    field.dataset.key = 'name'
    board.append(field)
    selectTool('동시 작업자', { 1: '1명', 2: '2명', 3: '3명', 4: '4명', 6: '6명', 8: '8명' }, capacity, value => { capacity = value })
    const list = element('div', null, 'pickList')
    for (const task of data.tasks) list.append(taskRow(task, true))
    const info = label('')
    let current
    const start = action('생성안 확인', () => propose('/start ' + name + ' ' + [...current.ids].join(' ') + ' --workers ' + capacity), 'primary')
    function update() {
      name = field.value
      current = selection(data.tasks, choices)
      const valid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && !data.groups.some(group => group.id === name)
      for (const box of list.querySelectorAll('input')) {
        box.checked = current.ids.has(box.value)
        const required = box.checked && !choices.has(box.value)
        box.disabled = required || box.dataset.unavailable === 'true'
      }
      const extra = [...current.ids].filter(id => !choices.has(id))
      info.textContent = current.blocked.length ? '선택할 수 없는 선행 작업  ' + current.blocked.join(' ') :
        !valid && name ? '기존 이름과 다른 영문 소문자, 숫자, 하이픈 조합을 사용하세요.' :
        extra.length ? '선행 작업과 같은 lane 포함  ' + extra.join(' ') : '선행 작업과 같은 lane이 함께 선택됩니다.'
      start.textContent = current.ids.size ? current.ids.size + '개 태스크로 묶음 만들기' : '태스크를 선택하세요'
      proposal(start, valid && current.ids.size > 0 && !current.blocked.length && !data.errors.length && !data.warnings.length && !data.omitted.tasks)
    }
    list.onchange = event => {
      const box = event.target
      if (box.checked) choices.add(box.value)
      else choices.delete(box.value)
      update()
    }
    field.oninput = update
    board.append(list, info, start)
    update()
  }
  function question(task) {
    const decision = task.assignment.decision
    const box = element('div', null, 'decision')
    box.append(element('b', task.id + ' · 결정 요청'), element('div', decision.question))
    if (decision.recommendation) box.append(label('추천  ' + decision.recommendation))
    if (!decision.key) {
      box.append(label('이미 전달 대기 중인 지시가 있습니다. 작업 이력을 확인하세요.'))
      board.append(box)
      return
    }
    const field = element('textarea')
    field.placeholder = '워커에게 전달할 답변'
    field.setAttribute('aria-label', task.id + ' 답변')
    field.rows = 2
    field.maxLength = 4000
    field.dataset.key = decision.key
    field.value = drafts.get(decision.key) || ''
    const reply = action('답변 확인', () => propose('/reply ' + selected + ' ' + task.id + ' ' + field.value, decision.key), 'primary')
    const update = () => {
      drafts.set(decision.key, field.value)
      proposal(reply, !!field.value.trim())
    }
    const options = element('div', null, 'answerChoices')
    for (const option of decision.options) {
      const button = action(option, () => { field.value = option; update(); field.focus() })
      button.disabled = option.endsWith('…')
      options.append(button)
    }
    field.oninput = update
    update()
    box.append(options, field, reply)
    board.append(box)
  }
  function selectTool(caption, values, value, callback) {
    const row = element('label', null, 'row')
    const select = element('select')
    select.setAttribute('aria-label', caption)
    select.dataset.key = caption
    for (const [id, name] of Object.entries(values)) select.append(new Option(name, id))
    select.value = value
    select.onchange = () => callback(select.value)
    row.append(element('span', caption), select)
    board.append(row)
    return select
  }
  function team(data, group) {
    if (!group) return
    const s = data.summary
    board.append(element('h2', teamState(group)), label(group.branch))
    if (s) {
      const progress = element('progress')
      progress.max = s.total || 1
      progress.value = s.completed
      progress.setAttribute('aria-label', '통합된 작업')
      board.append(progress, label(['통합 ' + s.completed + '/' + s.total, '진행 ' + s.running, '검토 ' + s.review, '차단 ' + s.blocked].join(' · ')))
    }
    if (group.maxDispatches) board.append(label('배정 ' + group.dispatched + '/' + group.maxDispatches + '회'))
    if (data.finalCheck) {
      const { state, reason } = data.finalCheck
      const caption = { passed: '통과', running: '진행 중', failed: '실패', pending: '대기', outdated: '변경 후 재검증 필요', 'not-run': '실행 전', 'not-configured': '미등록' }
      const detail = { 'land-unset': '통합 브랜치 미설정', 'owning-session-working': '상위 세션 작업 중' }
      board.append(label(['최종 검증', caption[state], detail[reason] || reason].filter(Boolean).join(' · ')))
    }
    const waiting = data.tasks.filter(task => task.assignment?.decision && task.assignment.taskId === task.id)
    waiting.sort((a, b) => String(a.assignment.decision.at).localeCompare(String(b.assignment.decision.at)))
    for (const task of waiting) question(task)
    if (group.state === 'running') {
      const stop = action('실행 중단 요청', () => propose('/stop ' + selected), 'secondary')
      board.append(stop)
      proposal(stop, true)
    } else if (group.status === 'active' && ['idle','stopped'].includes(group.state) && s?.remaining && !data.errors.length) {
      if (data.needsCheck) {
        board.append(element('h2', '단위 검사 선택'))
        if (data.checks.length) {
          board.append(label('통합할 때마다 실행할 검사를 고르세요. 승인하기 전에 스크립트 내용을 확인할 수 있습니다.'))
          for (const check of data.checks) {
            const save = action(check + ' 등록안 확인', () => propose('/check ' + selected + ' ' + check), 'secondary')
            proposal(save, true)
            board.append(save)
          }
        } else board.append(label('등록된 단위 검사가 없습니다. 터미널에서 아래 명령의 <검사 명령>을 바꿔 실행하고 새로 고침하세요.'),
          element('pre', 'gusta work configure --work ' + selected + ' --verify "<검사 명령>"'))
      } else {
        board.append(element('h2', '구현 에이전트 배정', 'sectionTitle'))
        const automatic = data.agents.length > 0
        const max = Math.min(8, data.limits.workers)
        if (state.modelSelection) {
          const field = element('textarea')
          field.dataset.key = 'workerNote'
          field.placeholder = '작업자에게 추가할 요청 (선택)'
          field.setAttribute('aria-label', '작업자 요청')
          field.rows = 2
          field.maxLength = 4000
          field.value = workerNote
          field.oninput = () => { workerNote = field.value }
          board.append(field, label('이번 실행의 모든 작업자에게 전달합니다. 승인한 태스크 범위에서만 구현합니다.'))
        }
        const run = action('구현 배정안 확인', () => propose(['/run', selected, workers.map(agentToken).join(',') || 'auto',
          ...reviewer.map(agentToken), '--max-dispatches', budget, ...(workerNote.trim() ? ['--note', workerNote.trim()] : [])].join(' ')), 'primary')
        const roster = element('div', null, 'roster')
        board.append(roster)
        const update = () => {
          if (selected !== group.id || !roster.isConnected) return
          roster.replaceChildren()
          const people = element('div'), review = element('div')
          roster.append(element('h3', '작업자'), people)
          agentListView(people, '작업자', workers, max, next => { workers = next; update() })
          if (!workers.length) roster.append(label(automatic ? '자동 배정 · ' + data.agents.map(agent => names[agent]).join(' → ') : '구현을 맡길 작업자를 추가하세요.'))
          else if (workers.length < data.limits.workers) roster.append(label('동시 작업자 ' + data.limits.workers + '명까지 목록 순서대로 반복 배정합니다.'))
          roster.append(element('h3', '검토자'), review)
          agentListView(review, '검토자', reviewer, 1, next => { reviewer = next; update() })
          if (!reviewer.length) roster.append(label('미지정 시 기본 검토 정책을 따릅니다.'))
          proposal(run, (automatic || !!workers.length) && workers.length <= max && !data.warnings.length && !data.omitted.tasks)
        }
        selectTool('총 배정 한도', { 1: '1회', 5: '5회', 10: '10회', 20: '20회', 50: '50회', 100: '100회', 200: '200회' }, budget, value => { budget = value })
        board.append(label('작업과 검토, 재시도 횟수를 합산합니다.'))
        board.append(label('동시 작업자 최대 ' + data.limits.workers + '명 · 검토자 최대 ' + data.limits.reviewers + '명'))
        board.append(run)
        update()
      }
    } else if (group.state === 'host-lost') board.append(label('실행기 종료를 확인하고 터미널의 gusta work runner-recover 명령으로 복구하세요.'))
    if (data.tasks.length) board.append(element('h2', '작업별 진행 상태'))
    for (const task of data.tasks) board.append(taskRow(task, false))
    if (data.integrated?.length) {
      board.append(element('h2', '통합 기록'))
      for (const task of data.integrated) {
        const button = action('', () => propose('/monitor ' + selected + ' ' + task.id), 'groupLink')
        button.append(element('b', task.id), label([names[task.worker], task.commit?.slice(0, 8), '상세 보기'].filter(Boolean).join(' · ')))
        proposal(button, true)
        board.append(button)
      }
    }
  }
  function draw(data) {
    const scroll = board.scrollTop
    const active = document.activeElement
    const key = active?.dataset.key
    groups.replaceChildren(new Option('프로젝트 전체', ''))
    for (const g of data.groups) groups.append(new Option(g.id + (g.questions ? ' · 질문 ' + g.questions : ''), g.id))
    groups.value = selected || ''
    board.replaceChildren()
    for (const text of [...data.errors, ...data.warnings]) board.append(element('div', text, 'warn'))
    if (data.omitted.groups || data.omitted.tasks) board.append(label('묶음 ' + data.omitted.groups + '개, 작업 ' + data.omitted.tasks + '개 생략 · 전체 목록은 gusta work monitor로 확인하세요.'))
    if (selected) team(data, data.groups.find(group => group.id === selected))
    else project(data)
    if (data.history.length) {
      board.append(element('h2', '최근 활동'))
      let last
      for (const e of data.history) {
        const role = e.role === 'reviewer' ? '검토' : e.role === 'worker' ? '구현' : ''
        const detail = [when(e.at), !selected && e.group, e.taskId, names[e.provider] || e.provider, role,
          status(e.verdict || e.outcome || e.dispatch || e.status)].filter(Boolean).join(' · ')
        if (detail !== last) board.append(label(detail))
        last = detail
      }
    }
    if (key) {
      const field = [...board.querySelectorAll('[data-key]')].find(node => node.dataset.key === key)
      field?.focus({ preventScroll: true })
      if (field?.setSelectionRange) field.setSelectionRange(active.selectionStart, active.selectionEnd)
    }
    board.scrollTop = scroll
  }
  function receive(message) {
    if (message.request !== request || !ready) return
    clearTimeout(timer)
    $('#reload').disabled = false
    if (message.error) {
      notice.textContent = message.error
      snapshot = null
      previous = ''
      board.replaceChildren()
      if (selected) board.append(action('프로젝트 전체로 돌아가기', () => switchGroup(null)))
      return
    }
    const data = message.unchanged && previous && previous === message.fingerprint ? snapshot : message.result
    if (!data || data.work !== selected) return
    snapshot = data
    questions(data.groups.reduce((count, g) => count + g.questions, 0))
    watch = data.groups.some(g => g.state === 'running')
    notice.textContent = (watch ? '자동 갱신 중' : '마지막 갱신') + ' · ' + when(Date.now())
    if (!message.unchanged) draw(data)
    previous = message.fingerprint || ''
    if (watch || viewing && selected) timer = setTimeout(refresh, watch ? 5000 : 15000)
  }
  return { sync, receive, completed, visible, chat, questions, jump, assign }
}
