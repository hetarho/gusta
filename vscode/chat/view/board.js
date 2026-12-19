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
  const english = { starting: 'Starting', doing: 'In progress', approved: 'Approved', blocked: 'Blocked', reviewing: 'In review',
    ready: 'Awaiting review', integrating: 'Merging', integrated: 'Merged', verifying: 'Checking', committing: 'Committing',
    preparing: 'Preparing', released: 'Released', changes_requested: 'Changes requested', running: 'Running', stopped: 'Stopped',
    idle: 'Ready to start', 'host-lost': 'Runner offline', 'unknown-host': 'On another device', 'heartbeat-stale': 'Runner delayed',
    active: 'Active', failed: 'Failed', completed: 'Completed', interrupted: 'Interrupted', 'needs-attention': 'Needs attention',
    'decision-wait': 'Reply timed out', 'dispatch-limit': 'Assignment limit reached', 'usage-limit': 'Usage limit reached',
    'main-session': 'Coordinator only', finished: 'Finished', cleaning: 'Cleaning up', recovered: 'Runner recovered',
    'target-lost': 'Check workspace', cancelled: 'Cancelled' }
  const korean = { starting: '시작 중', doing: '진행 중', approved: '검토 통과', blocked: '차단', reviewing: '검토 중', ready: '검토 대기', integrating: '통합 중',
    integrated: '통합 완료', verifying: '검증 중', committing: '저장 중', preparing: '준비 중', released: '해제', changes_requested: '수정 요청',
    running: '실행 중', stopped: '실행 종료', idle: '실행 전', 'host-lost': '실행기 종료 감지', 'unknown-host': '다른 기기', 'heartbeat-stale': '응답 지연',
    active: '활성', failed: '실패', completed: '실행 완료', interrupted: '중단', 'needs-attention': '확인 필요', 'decision-wait': '답변 대기 만료',
    'dispatch-limit': '배정 한도 도달', 'usage-limit': '사용량 한도 도달', 'main-session': '메인 세션 작업', finished: '종료',
    cleaning: '정리 중', recovered: '실행기 복구', 'target-lost': '작업 공간 확인 필요', cancelled: '취소됨' }
  const status = key => Object.hasOwn(english, key) ? t(english[key], korean[key]) : key
  const busy = () => state.active || state.approval || pending || state.connection !== 'ready'
  const visible = () => !$('#work').hidden
  let viewing = false, choosing = false, custom = false, ready = false, selected = null, request = 0, timer, snapshot, previous = '', name = '', workers = [], reviewer = []
  let watch = false, autoOpen = false, capacity = '4', budget = '200'
  let workerNote = '', originalDraft = ''
  let draftWorkers = [], draftReviewer = [], pickingAgents = false
  const label = text => element('div', text, 'sub')
  function when(at) {
    const date = new Date(at)
    const older = date.toDateString() !== new Date().toDateString()
    return date.toLocaleString(t('en-US', 'ko-KR'), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      ...(older ? { month: 'short', day: 'numeric' } : {}) })
  }
  function action(text, click, style = '') {
    const button = element('button', text, style)
    button.onclick = click
    return button
  }
  function tabs() {
    $('#chatTab').ariaPressed = String(!viewing && !choosing)
    $('#workTab').ariaPressed = String(viewing)
    $('#galleryTab').ariaPressed = String(choosing)
    $('#work').hidden = !viewing || !ready
    $('#gallery').hidden = !choosing || !ready
    $('#chat').hidden = !$('#startup').hidden || visible() || !$('#gallery').hidden
  }
  function openGallery() {
    viewing = false
    choosing = true
    tabs()
    gallery.refresh()
  }
  function chat() {
    viewing = choosing = false
    tabs()
    if (!$('#chat').hidden && !state.approval) input.focus()
  }
  function refresh() {
    clearTimeout(timer)
    if (!ready || document.hidden || (!viewing && !watch)) return
    $('#reload').disabled = true
    if (!snapshot) notice.textContent = t('Loading tasks…', '작업을 불러오는 중…')
    send('monitor', { work: selected, request: ++request, fingerprint: previous })
    timer = setTimeout(() => {
      $('#reload').disabled = false
      notice.textContent = t('Check your connection and refresh to try again.', '응답이 지연됩니다. 연결을 확인한 후 새로 고침을 눌러 주세요.')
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
    choosing = false
    tabs()
    refresh()
  }
  $('#chatTab').onclick = chat
  $('#galleryTab').onclick = openGallery
  $('#workTab').onclick = () => switchGroup(selected)
  function assign(draft) {
    if (busy()) return
    if (draft && !state.modelSelection) return hint(t('Update the project CLI to share instructions with workers.', '입력한 요청을 작업자에게 보내려면 프로젝트의 GUSTA CLI를 업데이트하세요.'))
    if (draft.length > 4000) return hint(t('Keep instructions under 4,000 characters.', '작업자에게 보낼 요청을 4,000자 이내로 줄여 주세요.'))
    workerNote = originalDraft = draft
    custom = !!draft
    if (!selected && snapshot) draw(snapshot)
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

  function sync({ gate, reset, changed }) {
    if (reset) {
      clearTimeout(timer)
      choosing = viewing = watch = autoOpen = custom = false
      selected = snapshot = null
      choices.clear()
      drafts.clear()
      name = previous = ''
      workers = reviewer = []
      workerNote = originalDraft = ''
      draftWorkers = draftReviewer = []
      pickingAgents = false
      capacity = '4'
      budget = '200'
      groups.replaceChildren(new Option(t('All tasks', '프로젝트 전체'), ''))
      board.replaceChildren()
      notice.textContent = ''
      questions(state.questions?.count || 0)
    }
    ready = !gate && state.connection === 'ready'
    if (!ready) viewing = choosing = false
    if (changed && snapshot) {
      draw(snapshot)
      notice.textContent = ''
    }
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
    if (event.action === 'start') {
      if (!custom && !workerNote && state.delegate) {
        workers = draftWorkers
        reviewer = draftReviewer
      }
      draftWorkers = draftReviewer = []
      pickingAgents = custom = false
    }
    selected = event.work
    autoOpen = true
  }
  function teamState(group) {
    const phase = group.state === 'stopped' && group.outcome ? group.outcome : group.state
    return [group.limitedUntil ? t('Limit resets at ', '한도 해제 ') + when(group.limitedUntil) : group.waitingUntil && group.questions ? t('Awaiting reply until ' + when(group.waitingUntil), '답변 대기 · ' + when(group.waitingUntil) + '까지') :
      group.status === 'active' ? status(phase) : status(group.status),
      group.questions ? t('Questions ', '질문 ') + group.questions : '', group.blocked > group.questions ? t('Blocked ', '차단 ') + (group.blocked - group.questions) : ''].filter(Boolean).join(' · ')
  }
  function taskRow(task, pick) {
    const row = pick ? element('label', null, 'task') :
      action('', () => propose('/monitor ' + selected + ' ' + task.id), 'task')
    if (!pick) {
      row.title = t('View goal, acceptance criteria and changed files', '목표, 완료 조건과 변경 파일 보기')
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
    const detail = [task.lane && t('Lane ', '연결 작업 ') + task.lane,
      a ? status(a.status) : task.covered ? t((task.covered.integrated ? 'Merged in ' : 'In plan ') + task.covered.work,
        task.covered.work + (task.covered.integrated ? '에 이미 통합됨' : '에 포함됨')) : task.mainSession ? t('Coordinator only', '메인 세션 전용') : task.ready ? t('Available', '배정 가능') : task.st !== 'todo' ? task.st : t('Waiting', '대기'),
      a && a.group !== selected && a.group,
      task.waitingOn.length && t('Requires ', '선행 ') + task.waitingOn.join(' '),
      task.conflicts.length && t('Shares files with ', '경로 중복 ') + task.conflicts.join(' '),
      a?.queued && t('Reply queued', '전달 대기')].filter(Boolean)
    if (a?.taskId && a.taskId !== task.id) detail.push(t('Current task ', '현재 ') + a.taskId)
    if (a?.dispatch) {
      const d = a.dispatch
      detail.push((d.role === 'reviewer' ? t('Review by ', '검토 ') : t('Assigned to ', '담당 ')) + (names[d.provider] || d.provider) + ' #' + d.slot + (d.model ? ' · ' + d.model : ''))
      if (d.handoffs?.length) detail.push(t('Handoff from ', '인계 ') + d.handoffs.join(' '))
      if (d.role === 'reviewer' && a.worker) detail.push(t('Built by ', '구현 ') + (names[a.worker] || a.worker))
    } else if (a?.owner) detail.push(a.owner)
    body.append(title, label(detail.join(' · ')))
    if (a?.status === 'blocked') row.classList.add('blocked')
    if (a && a.taskId === task.id) {
      const summary = a.review?.summary || (a.decision ? '' : a.reason || a.dispatch?.summary)
      if (summary) body.append(label(summary + (a.review?.findings ? t(' · Findings ' + a.review.findings, ' · 지적 ' + a.review.findings + '건') : '')))
    }
    row.append(body)
    return row
  }
  const delegate = ids => ['/delegate', ...ids, ...(draftWorkers.length ? ['--with', draftWorkers.map(agentToken).join(','), ...draftReviewer.map(agentToken)] : [])].join(' ')
  // One task straight to a new plan: the same reviewed /delegate proposal as picking it below.
  // Its prerequisites and lane tasks come along, so offer it only when all of them can start.
  function startControl(task, data) {
    if (task.covered && !task.covered.integrated) {
      const open = action(t('Open plan', '계획 열기'), () => switchGroup(task.covered.work), 'secondary')
      open.title = t('Continue ' + task.id + ' in ' + task.covered.work, task.covered.work + '에서 ' + task.id + ' 이어 가기')
      return open
    }
    if (!state.delegate || task.covered) return null
    const scope = selection(data.tasks, [task.id])
    if (scope.blocked.length || data.tasks.some(other => scope.ids.has(other.id) && other.covered)) return null
    const start = action(t('Start', '구현 시작'), () => propose(delegate([task.id])), 'secondary')
    const ids = [...scope.ids].join(' ')
    start.title = scope.ids.size > 1 ? t('Review a plan for ' + ids, ids + ' 실행 계획 검토') : t('Review a plan for ' + task.id, task.id + ' 실행 계획 검토')
    proposal(start, !data.errors.length && !data.warnings.length && !data.omitted.tasks)
    return start
  }
  function project(data) {
    board.append(element('h2', t('Assign coding tasks', '구현 맡기기'), 'sectionTitle'),
      label(t('A plan gives your team a separate workspace. Workers implement tasks, reviewers check each change and GUSTA coordinates the handoffs.',
        '실행 계획마다 별도 작업 공간을 만듭니다. 구현 담당이 코드를 작성하면 검토 담당이 확인하고 GUSTA가 다음 작업을 배정합니다.')))
    if (data.groups.length) {
      board.append(element('h2', t('Implementation plans', '실행 계획')))
      for (const g of data.groups.slice(0, 6)) {
        const button = action('', () => switchGroup(g.id), 'groupLink')
        button.append(element('b', g.id), label(teamState(g)), icon('arrow'))
        board.append(button)
      }
    }
    if (!data.tasks.length) {
      if (data.groups.length) board.append(label(t('No open tasks on this branch. Choose a plan to see its progress and checks.',
        '현재 브랜치에 열린 작업이 없습니다. 실행 계획을 선택하면 진행 상황과 검사 결과를 볼 수 있습니다.')))
      else if (!data.errors.length) {
        const empty = element('div', null, 'emptyPlan')
        empty.append(element('h3', t('Start with a task', '작업부터 준비하세요')),
          label(t('Use the GUSTA sketch skill to turn your idea into tasks. Commit them to this Git branch, then refresh.',
            'GUSTA 스케치로 아이디어를 작업으로 나누세요. 이 브랜치에 작업 문서를 커밋한 뒤 새로 고치세요.')),
          action(t('Plan with coordinator', '조정자와 계획 세우기'), () => {
            chat()
            setComposerMode('chat')
            if (!input.value.trim()) input.value = t('Help me break this idea into GUSTA tasks. ', '이 아이디어를 GUSTA 작업으로 나눠 줘. ')
            updateComposer()
          }, 'secondary'))
        board.append(empty)
      }
      return
    }
    board.append(element('h2', t('Choose tasks for a new plan', '새 실행 계획에 넣을 작업 선택')))
    if (state.delegate) board.append(label(t('Start one task right away, or check several and review them as one plan.', '작업 하나는 구현 시작으로 바로, 여러 개는 체크한 뒤 한 실행 계획으로 검토하세요.')))
    const list = element('div', null, 'pickList')
    for (const task of data.tasks) {
      const row = element('div', null, 'taskPick')
      const control = startControl(task, data)
      row.append(taskRow(task, true), ...(control ? [control] : []))
      list.append(row)
    }
    const info = label('')
    const options = element('div', null, 'planOptions')
    const manual = element('input')
    manual.type = 'checkbox'
    manual.checked = custom || !state.delegate || !!workerNote
    const roster = element('details', null, 'draftRoster')
    if (state.delegate && !workerNote) {
      const mode = element('label', null, 'row')
      mode.append(manual, t('Set a plan name and worker limit', '계획 이름과 동시 구현 인원 직접 설정'))
      board.append(list, info, roster, mode)
      roster.open = pickingAgents
      roster.ontoggle = () => { if (roster.isConnected) pickingAgents = roster.open }
      const summary = element('summary')
      const people = element('div'), review = element('div')
      roster.append(summary, element('h3', t('Workers · implement tasks', '구현 담당 · 코드 작성')), people, review)
      const redraw = () => {
        if (!roster.isConnected) return
        summary.textContent = draftWorkers.length
          ? t('Team · ', '담당 팀 · ') + [...draftWorkers, ...draftReviewer].map(agent => names[agent.provider]).join(', ')
          : t('Choose agents and models', '담당 에이전트와 모델 선택')
        agentListView(people, 'worker', draftWorkers, 8, next => { draftWorkers = next; redraw() })
        review.replaceChildren()
        if (draftWorkers.length) {
          const reviewers = element('div')
          review.append(element('h3', t('Reviewer · check changes', '검토 담당 · 변경 사항 확인')), reviewers)
          agentListView(reviewers, 'reviewer', draftReviewer, 1, next => { draftReviewer = next; redraw() })
          if (!draftReviewer.length) review.append(label(t('Uses the project review policy by default.', '미지정 시 기본 검토 정책을 따릅니다.')))
        } else {
          draftReviewer = []
          review.append(label(t('Leave empty to use the project team. Add a worker to choose a reviewer.', '비워 두면 프로젝트 설정을 사용합니다. 구현 담당을 추가하면 검토 담당도 고를 수 있습니다.')))
        }
      }
      redraw()
    } else board.append(list, info)
    const field = element('input')
    field.placeholder = t('Plan name · e.g. feature', '실행 계획 이름 · 예) feature')
    field.setAttribute('aria-label', t('Plan name', '실행 계획 이름'))
    field.type = 'text'
    field.maxLength = 60
    field.value = name
    field.dataset.key = 'name'
    options.append(field)
    selectTool(t('Parallel workers', '동시 구현 담당'), [1, 2, 3, 4, 6, 8], capacity, value => { capacity = value }, options)
    options.append(label(t('Choose agents and models after creating the plan.', '실행 계획을 만든 뒤 담당 에이전트와 모델을 고르세요.')))
    if (workerNote) options.append(label(t('You can edit your request before sending it to the workers.', '구현 담당에게 보낼 요청을 배정 단계에서 수정할 수 있습니다.')))
    let current
    const start = action('', () => propose(manual.checked
      ? '/start ' + name + ' ' + [...current.ids].join(' ') + ' --workers ' + capacity
      : delegate([...choices])), 'primary')
    const hint = label('')
    function update() {
      name = field.value
      options.hidden = !manual.checked
      roster.hidden = manual.checked
      current = selection(data.tasks, choices)
      const valid = !manual.checked || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && !data.groups.some(group => group.id === name)
      for (const box of list.querySelectorAll('input')) {
        box.checked = current.ids.has(box.value)
        const required = box.checked && !choices.has(box.value)
        box.disabled = required || box.dataset.unavailable === 'true'
      }
      const extra = [...current.ids].filter(id => !choices.has(id))
      const covered = !manual.checked && data.tasks.filter(task => current.ids.has(task.id) && task.covered).map(task => task.id)
      info.textContent = current.blocked.length ? t('Unavailable tasks · ', '배정할 수 없는 작업 · ') + current.blocked.join(' ') :
        covered?.length ? t('Open the existing plan for ', '기존 실행 계획에서 이어 가세요 · ') + covered.join(' ') :
        extra.length ? t('Included related tasks · ', '함께 필요한 작업 · ') + extra.join(' ') :
        t('Prerequisites and tasks that must stay together are included automatically.', '선행 작업과 함께 구현해야 하는 작업은 자동으로 포함됩니다.')
      hint.textContent = !valid ? t('Enter a unique name using lowercase letters, digits and hyphens.', '겹치지 않는 영문 소문자, 숫자, 하이픈 조합으로 이름을 입력하세요.') :
        manual.checked ? '' : t('Review the plan first, then approve the team before it starts.', '실행 계획을 검토한 다음 담당 팀의 작업 시작을 따로 승인하세요.')
      start.textContent = current.ids.size ? t('Review plan · ' + current.ids.size, '실행 계획 검토 · 작업 ' + current.ids.size + '개') :
        t('Select tasks to continue', '작업을 선택하세요')
      proposal(start, valid && current.ids.size > 0 && !current.blocked.length && !covered?.length && !data.errors.length && !data.warnings.length && !data.omitted.tasks)
    }
    list.onchange = event => {
      const box = event.target
      if (box.checked) choices.add(box.value)
      else choices.delete(box.value)
      update()
    }
    manual.onchange = () => { custom = manual.checked; update() }
    field.oninput = update
    board.append(options, hint, start)
    update()
  }
  function question(task) {
    const decision = task.assignment.decision
    const box = element('div', null, 'decision')
    box.append(element('b', task.id + t(' · Reply needed', ' · 결정 요청')), element('div', decision.question))
    if (decision.recommendation) box.append(label(t('Suggested · ', '추천  ') + decision.recommendation))
    if (!decision.key) {
      box.append(label(t('A reply is already queued. Check the assignment history.', '이미 전달 대기 중인 지시가 있습니다. 작업 이력을 확인하세요.')))
      board.append(box)
      return
    }
    const field = element('textarea')
    field.placeholder = t('Reply to the worker', '구현 담당에게 전달할 답변')
    field.setAttribute('aria-label', task.id + t(' reply', ' 답변'))
    field.rows = 2
    field.maxLength = 4000
    field.dataset.key = decision.key
    field.value = drafts.get(decision.key) || ''
    const reply = action(t('Review reply', '답변 확인'), () => propose('/reply ' + selected + ' ' + task.id + ' ' + field.value, decision.key), 'primary')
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
  function selectTool(caption, values, value, callback, parent = board) {
    const row = element('label', null, 'row')
    const select = element('select')
    select.setAttribute('aria-label', caption)
    select.dataset.key = caption
    for (const count of values) select.append(new Option(String(count), String(count)))
    select.value = value
    select.onchange = () => callback(select.value)
    row.append(element('span', caption), select)
    parent.append(row)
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
      progress.setAttribute('aria-label', t('Merged tasks', '통합된 작업'))
      board.append(progress, label([t('Merged ', '통합 ') + s.completed + '/' + s.total, t('In progress ', '진행 ') + s.running, t('In review ', '검토 ') + s.review, t('Blocked ', '차단 ') + s.blocked].join(' · ')))
    }
    if (group.maxDispatches) board.append(label(t('Assignments ', '누적 배정 ') + group.dispatched + '/' + group.maxDispatches))
    if (data.finalCheck) {
      const { state, reason } = data.finalCheck
      const caption = { passed: t('Passed', '통과'), running: t('In progress', '진행 중'), failed: t('Failed', '실패'), pending: t('Waiting', '대기'), outdated: t('Recheck required', '변경 후 재검증 필요'), 'not-run': t('Not started', '실행 전'), 'not-configured': t('Not configured', '미등록') }
      const detail = { 'land-unset': t('Target branch missing', '통합 브랜치 미설정'), 'owning-session-working': t('Coordinator active', '상위 세션 작업 중') }
      board.append(label([t('Final verification', '최종 검증'), caption[state], detail[reason] || reason].filter(Boolean).join(' · ')))
    }
    const waiting = data.tasks.filter(task => task.assignment?.decision && task.assignment.taskId === task.id)
    waiting.sort((a, b) => String(a.assignment.decision.at).localeCompare(String(b.assignment.decision.at)))
    for (const task of waiting) question(task)
    if (group.state === 'running') {
      const stop = action(t('Stop run', '실행 중단 요청'), () => propose('/stop ' + selected), 'secondary')
      board.append(stop)
      proposal(stop, true)
    } else if (group.status === 'active' && ['idle','stopped'].includes(group.state) && s?.remaining && !data.errors.length) {
      if (data.needsCheck) {
        board.append(element('h2', t('Choose a check', '단위 검사 선택')))
        if (data.checks.length) {
          board.append(label(t('Choose a check to run after each merge. Review the script before approving.', '통합할 때마다 실행할 검사를 고르세요. 승인하기 전에 스크립트 내용을 확인할 수 있습니다.')))
          for (const check of data.checks) {
            const save = action(t('Review ', '') + check + t(' script', ' 검사 등록안 확인'), () => propose('/check ' + selected + ' ' + check), 'secondary')
            proposal(save, true)
            board.append(save)
          }
        } else board.append(label(t('Set a check from your terminal. Replace the placeholder, run the command and refresh.', '등록된 단위 검사가 없습니다. 터미널에서 아래 명령의 <검사 명령>을 바꿔 실행하고 새로 고침하세요.')),
          element('pre', 'gusta work configure --work ' + selected + t(' --verify "<check command>"', ' --verify "<검사 명령>"')))
      } else {
        board.append(element('h2', t('Choose your team', '담당 에이전트 선택'), 'sectionTitle'))
        const automatic = data.agents.length > 0
        const max = Math.min(8, data.limits.workers)
        if (state.modelSelection) {
          const field = element('textarea')
          field.dataset.key = 'workerNote'
          field.placeholder = t('Instructions for workers (optional)', '구현 담당에게 보낼 요청 (선택)')
          field.setAttribute('aria-label', t('Worker instructions', '구현 담당 요청'))
          field.rows = 2
          field.maxLength = 4000
          field.value = workerNote
          field.oninput = () => { workerNote = field.value }
          board.append(field, label(t('All workers receive this message within the approved scope.', '이번 실행의 모든 작업자에게 전달합니다. 승인한 태스크 범위에서만 구현합니다.')))
        }
        const run = action(t('Review assignments', '구현 배정안 확인'), () => propose(['/run', selected, workers.map(agentToken).join(',') || 'auto',
          ...reviewer.map(agentToken), '--max-dispatches', budget, ...(workerNote.trim() ? ['--note', workerNote.trim()] : [])].join(' ')), 'primary')
        const roster = element('div', null, 'roster')
        board.append(roster)
        const update = () => {
          if (selected !== group.id || !roster.isConnected) return
          roster.replaceChildren()
          const people = element('div'), review = element('div')
          roster.append(element('h3', t('Workers · implement tasks', '구현 담당 · 코드 작성')), people)
          agentListView(people, 'worker', workers, max, next => { workers = next; update() })
          if (!workers.length) roster.append(label(automatic ? t('Automatic · ', '자동 배정 · ') + data.agents.map(agent => names[agent]).join(' → ') : t('Choose an agent to implement the tasks.', '구현을 맡길 에이전트를 선택하세요.')))
          else if (workers.length < data.limits.workers) roster.append(label(t('GUSTA cycles through these workers, up to ' + data.limits.workers + ' in parallel.',
            '목록 순서대로 최대 ' + data.limits.workers + '명까지 동시에 배정합니다.')))
          roster.append(element('h3', t('Reviewer · check changes', '검토 담당 · 변경 사항 확인')), review)
          agentListView(review, 'reviewer', reviewer, 1, next => { reviewer = next; update() })
          if (!reviewer.length) roster.append(label(t('Uses the project review policy by default.', '미지정 시 기본 검토 정책을 따릅니다.')))
          proposal(run, (automatic || !!workers.length) && workers.length <= max && !data.warnings.length && !data.omitted.tasks)
        }
        selectTool(t('Assignment limit', '총 배정 한도'), [1, 5, 10, 20, 50, 100, 200], budget, value => { budget = value })
        board.append(label(t('Each assignment, review and retry counts toward the limit.', '작업과 검토, 재시도 횟수를 합산합니다.')))
        board.append(label(t('Parallel limits · Workers ' + data.limits.workers + ' · Reviewers ' + data.limits.reviewers,
          '동시 배정 한도 · 구현 ' + data.limits.workers + '명 · 검토 ' + data.limits.reviewers + '명')))
        board.append(run)
        update()
      }
    } else if (group.state === 'host-lost') board.append(label(t('Confirm the runner has stopped, then run gusta work runner-recover in your terminal.', '실행기 종료를 확인하고 터미널의 gusta work runner-recover 명령으로 복구하세요.')))
    if (data.tasks.length) board.append(element('h2', t('Task progress', '작업별 진행 상태')))
    for (const task of data.tasks) board.append(taskRow(task, false))
    if (data.integrated?.length) {
      board.append(element('h2', t('Merged tasks', '통합 기록')))
      for (const task of data.integrated) {
        const button = action('', () => propose('/monitor ' + selected + ' ' + task.id), 'groupLink')
        button.append(element('b', task.id), label([names[task.worker], task.commit?.slice(0, 8), t('View details', '상세 보기')].filter(Boolean).join(' · ')))
        proposal(button, true)
        board.append(button)
      }
    }
    const reports = element('details', null, 'planReports')
    reports.append(element('summary', t('View plan reports in chat', '대화에서 실행 계획 보고서 보기')))
    for (const [command, title] of [
      ['/status', t('Assignments and final checks', '배정과 최종 검증')],
      ['/board', t('Task dependencies', '작업 의존성')],
      ['/monitor', t('Progress and decisions', '진행 상황과 결정')],
    ]) {
      const show = action(title, () => propose(command + ' ' + selected), 'secondary')
      proposal(show, true)
      reports.append(show)
    }
    board.append(reports)
  }
  function draw(data) {
    const scroll = board.scrollTop
    const active = document.activeElement
    const key = active?.dataset.key
    groups.replaceChildren(new Option(t('All tasks', '프로젝트 전체'), ''))
    for (const g of data.groups) groups.append(new Option(g.id + (g.questions ? t(' · Questions ', ' · 질문 ') + g.questions : ''), g.id))
    groups.value = selected || ''
    board.replaceChildren()
    for (const text of [...data.errors, ...data.warnings]) board.append(element('div', text, 'warn'))
    if (data.omitted.groups || data.omitted.tasks) board.append(label(t('Omitted plans ' + data.omitted.groups + ', tasks ' + data.omitted.tasks + '. Run gusta work monitor for the full list.',
      '실행 계획 ' + data.omitted.groups + '개, 작업 ' + data.omitted.tasks + '개 생략 · 전체 목록은 gusta work monitor로 확인하세요.')))
    if (selected) team(data, data.groups.find(group => group.id === selected))
    else project(data)
    if (data.history.length) {
      board.append(element('h2', t('Assignment and review history', '배정·검토 이력')))
      let last
      for (const e of data.history) {
        const role = e.role === 'reviewer' ? t('Review', '검토') : e.role === 'worker' ? t('Implementation', '구현') : ''
        const stage = status(e.verdict || e.outcome || e.dispatch || e.status)
        const detail = [e.taskId, role, names[e.provider] || e.provider, stage].filter(Boolean).join(' · ')
        const context = [when(e.at), !selected && e.group].filter(Boolean).join(' · ')
        if (detail && detail + context !== last) {
          const row = element('div', null, 'historyEntry')
          row.append(element('div', detail), label(context))
          board.append(row)
        }
        last = detail + context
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
      if (selected) board.append(action(t('Back to all tasks', '프로젝트 전체로 돌아가기'), () => switchGroup(null)))
      return
    }
    const data = message.unchanged && previous && previous === message.fingerprint ? snapshot : message.result
    if (!data || data.work !== selected) return
    snapshot = data
    questions(data.groups.reduce((count, g) => count + g.questions, 0))
    watch = data.groups.some(g => g.state === 'running')
    notice.textContent = (watch ? t('Auto-refresh', '자동 갱신 중') : t('Last refreshed', '마지막 갱신')) + ' · ' + when(Date.now())
    if (!message.unchanged) draw(data)
    previous = message.fingerprint || ''
    if (watch || viewing && selected) timer = setTimeout(refresh, watch ? 5000 : 15000)
  }
  return { sync, receive, completed, chat, questions, jump, assign, openGallery }
}
