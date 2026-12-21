'use strict'

// Show known blockers first. Older monitors omit ready, so only an explicit
// false holds an otherwise free task outside the dependency steps.
function taskOrder(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const blockers = task => [...new Set([...task.waitingOn, ...(task.conflicts || [])])]
  function kind(task) {
    const st = String(task.st)
    if (task.assignment || task.covered || st.startsWith('doing@')) return 'active'
    if (st.startsWith('blocked@')) return 'blocked'
    if (blockers(task).length) return 'waiting'
    return task.ready === false ? 'held' : 'ready'
  }
  const kinds = new Map(tasks.map(task => [task.id, kind(task)]))
  // Each waiting task sits one step after its latest prerequisite.
  const steps = new Map(), trail = new Set()
  function step(id) {
    if (kinds.get(id) !== 'waiting' || trail.has(id)) return 0
    if (!steps.has(id)) {
      trail.add(id)
      steps.set(id, 1 + Math.max(0, ...blockers(byId.get(id)).map(other => step(other))))
      trail.delete(id)
    }
    return steps.get(id)
  }
  // A lane runs as one unit, so its tasks stay together in board order.
  const unit = task => task.lane ? 'lane:' + task.lane : task.id
  const first = new Map()
  for (const task of tasks) if (!first.has(unit(task))) first.set(unit(task), first.size)
  const ordered = tasks.toSorted((a, b) => first.get(unit(a)) - first.get(unit(b)))
  const of = kind => ordered.filter(task => kinds.get(task.id) === kind)
  const waiting = []
  for (const task of of('waiting')) (waiting[step(task.id) - 1] ??= []).push(task)
  return { ready: of('ready'), active: of('active'), held: of('held'), waiting: waiting.filter(Boolean), blocked: of('blocked'), kinds, byId }
}

function workPanel() {
  const board = $('#board'), groups = $('#groups'), notice = $('#workNotice')
  const drafts = new Map()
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
  let viewing = false, choosing = false, ready = false, selected = null, request = 0, timer, snapshot, previous = ''
  let watch = false, autoOpen = false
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
  $('#reload').onclick = refresh
  groups.onchange = () => switchGroup(groups.value || null)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
  function openTasks() {
    if (ready) switchGroup(null)
  }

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
      choosing = viewing = watch = autoOpen = false
      selected = snapshot = null
      drafts.clear()
      previous = ''
      groups.replaceChildren(new Option(t('Remaining tasks', '남은 작업'), ''))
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
  // Return to the plan after approving a reply or a stop proposed here.
  function completed(event) {
    if (!event.work || !['reply', 'stop'].includes(event.action)) return
    if (event.work !== selected) {
      previous = ''
      snapshot = null
      board.replaceChildren()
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
  const coordinatorOnly = () => t('Coordinator only', '조정자 전용')
  function stateOf(task, kind) {
    const a = task.assignment, covered = task.covered
    if (a) return status(a.status) + (a.group !== selected ? ' · ' + a.group : '')
    if (covered) return covered.integrated ? t('Merged in ' + covered.work, covered.work + '에 통합됨') : t('In plan ' + covered.work, covered.work + '에 포함됨')
    if (kind === 'held') return task.mainSession ? coordinatorOnly() : t('Not ready', '배정 불가')
    return { active: t('In progress', '진행 중'), blocked: t('Blocked', '차단'), waiting: t('Waiting', '대기'), ready: t('Ready', '시작 가능') }[kind] || ''
  }
  // Tasks in a plan open their goal, acceptance criteria and reviews in chat.
  function taskRow(task, order) {
    const a = task.assignment, kind = order.kinds.get(task.id)
    const plan = selected || a?.group || task.covered?.work
    const row = plan ? action('', () => propose('/monitor ' + plan + ' ' + task.id), 'task') : element('div', null, 'task')
    if (plan) {
      row.title = t('View goal, acceptance criteria and reviews', '목표, 완료 조건과 검토 보기')
      proposal(row, true)
    }
    const body = element('div')
    const title = element('div', null, 'taskTitle')
    title.append(element('span', task.id), document.createTextNode('  ' + task.title))
    const prerequisite = id => order.byId.has(id) ? id + ' (' + stateOf(order.byId.get(id), order.kinds.get(id)) + ')' : id
    const detail = [['active', 'blocked'].includes(kind) && stateOf(task, kind),
      kind === 'waiting' && task.waitingOn.length && t('Waits on ', '선행 ') + task.waitingOn.map(prerequisite).join(', '),
      kind === 'waiting' && task.conflicts?.length && t('Shares files with ', '경로 중복 ') + task.conflicts.map(prerequisite).join(', '),
      task.mainSession && coordinatorOnly(),
      task.lane && t('Lane ', '연결 작업 ') + task.lane,
      a?.queued && t('Reply queued', '전달 대기')].filter(Boolean)
    if (a?.taskId && a.taskId !== task.id) detail.push(t('Current task ', '현재 ') + a.taskId)
    if (a?.dispatch) {
      const d = a.dispatch
      detail.push((d.role === 'reviewer' ? t('Review by ', '검토 ') : t('Assigned to ', '담당 ')) + (names[d.provider] || d.provider) + ' #' + d.slot + (d.model ? ' · ' + d.model : ''))
      if (d.handoffs?.length) detail.push(t('Handoff from ', '인계 ') + d.handoffs.join(' '))
      if (d.role === 'reviewer' && a.worker) detail.push(t('Built by ', '구현 ') + (names[a.worker] || a.worker))
    } else if (a?.owner) detail.push(a.owner)
    body.append(title)
    if (detail.length) body.append(label(detail.join(' · ')))
    if (a?.status === 'blocked' || kind === 'blocked') row.classList.add('blocked')
    if (a && a.taskId === task.id) {
      const summary = a.review?.summary || (a.decision ? '' : a.reason || a.dispatch?.summary)
      if (summary) body.append(label(summary + (a.review?.findings ? t(' · Findings ' + a.review.findings, ' · 지적 ' + a.review.findings + '건') : '')))
    }
    row.append(body)
    return row
  }
  function remaining(data, group) {
    const order = taskOrder(data.tasks)
    const issues = data.errors.length || data.warnings.length
    const rows = (parent, list) => { for (const task of list) parent.append(taskRow(task, order)) }
    const now = element('section', null, 'readyNow')
    now.append(element('h2', t('Ready now', '지금 시작 가능') + ' · ' + order.ready.length))
    if (issues) now.append(label(t('Resolve the issues above first.', '위 문제를 먼저 해결하세요.')))
    else if (!order.ready.length) now.append(label(t('No tasks are ready for assignment.', '지금 배정할 수 있는 작업이 없습니다.')))
    else if (!group) now.append(label(t('Ask the coordinator in Chat to start them.', '대화에서 조정자에게 시작을 요청하세요.')))
    rows(now, order.ready)
    board.append(now)
    if (order.active.length) {
      board.append(element('h2', t('In progress', '진행 중') + ' · ' + order.active.length))
      rows(board, order.active)
    }
    if (order.held.length) {
      board.append(element('h2', t('Not ready for assignment', '배정 불가') + ' · ' + order.held.length))
      if (!issues) board.append(label(t('Ask the coordinator in Chat what’s needed to start.', '대화에서 조정자에게 시작 조건을 확인하세요.')))
      rows(board, order.held)
    }
    if (order.waiting.length) {
      board.append(element('h2', t('Waiting', '대기') + ' · ' + order.waiting.flat().length))
      order.waiting.forEach((layer, index) => {
        board.append(element('h3', index ? t('After ' + (index + 1) + ' steps', (index + 1) + '단계 뒤') : t('Next', '다음 차례'), 'step'))
        rows(board, layer)
      })
    }
    if (order.blocked.length) {
      board.append(element('h2', t('Blocked', '차단') + ' · ' + order.blocked.length))
      rows(board, order.blocked)
    }
  }
  function project(data) {
    if (data.tasks.length) remaining(data)
    else if (data.groups.length) board.append(label(t('No open tasks on this branch. Choose a plan to see its progress and checks.',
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
    if (data.groups.length) {
      board.append(element('h2', t('Implementation plans', '실행 계획')))
      for (const g of data.groups.slice(0, 6)) {
        const button = action('', () => switchGroup(g.id), 'groupLink')
        button.append(element('b', g.id), label(teamState(g)), icon('arrow'))
        board.append(button)
      }
    }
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
    } else if (group.state === 'host-lost') board.append(label(t('Confirm the runner has stopped, then run gusta work runner-recover in your terminal.', '실행기 종료를 확인하고 터미널의 gusta work runner-recover 명령으로 복구하세요.')))
    else if (group.status === 'active' && ['idle', 'stopped'].includes(group.state) && s?.remaining) board.append(label(t('Ask the coordinator in Chat to run this plan.', '대화에서 조정자에게 이 실행 계획의 실행을 요청하세요.')))
    if (data.tasks.length) remaining(data, group)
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
    groups.replaceChildren(new Option(t('Remaining tasks', '남은 작업'), ''))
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
      if (selected) board.append(action(t('Back to remaining tasks', '남은 작업으로 돌아가기'), () => switchGroup(null)))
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
  return { sync, receive, completed, chat, questions, jump, openTasks, openGallery }
}
