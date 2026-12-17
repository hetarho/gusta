import { workMonitor, monitorText, monitorTaskReader } from './work-monitor.mjs'
import { AGENT_TOOLS, CHAT_TOOLS } from './providers.mjs'

const row = (label, hint, choose, command) => ({ label, hint, choose, command })
const tools = [...AGENT_TOOLS, ...CHAT_TOOLS]
const label = tool => ({ claude: 'Claude', codex: 'Codex', google: 'Google', openrouter: 'OpenRouter', ollama: 'Ollama' })[tool] ?? tool

// Navigation stays local. Only a finished choice enters the normal chat
// preview, with the same stale-proposal checks as a typed command.
export async function workPicker(ui, { root, back, send }) {
  const readTasks = monitorTaskReader()
  const read = work => workMonitor({ targetRoot: root, work }, { readTasks })
  const menu = (title, items, previous, extra = {}) => {
    ui.page = { title, items, index: 0, back: previous, ...extra }
  }
  const detail = (title, content, previous) => menu(title, [], previous, { kind: 'detail', content, offset: 0 })
  const prompt = (title, hint, submit, previous) => menu(title, [], previous, { text: '', hint, submit })

  function create(board) {
    const chosen = new Set()
    const byId = new Map(board.tasks.map(t => [t.id, t]))
    const unavailable = t => !t || t.mainSession || t.st !== 'todo' || t.assignment
    const show = (index = 0) => {
      const ids = new Set(chosen)
      for (const id of ids) {
        const task = byId.get(id)
        if (!task) continue
        for (const dep of task.waitingOn) ids.add(dep)
        if (task.lane) for (const sibling of board.tasks) if (sibling.lane === task.lane) ids.add(sibling.id)
      }
      const invalid = [...ids].filter(id => unavailable(byId.get(id)))
      const items = board.tasks.map((task, i) => {
        const { id, title, waitingOn, lane, assignment } = task
        const mark = chosen.has(id) ? '[✓]' : ids.has(id) ? '[+]' : unavailable(task) ? '[–]' : '[ ]'
        const hint = [assignment && '소유 ' + assignment.group, task.mainSession && '메인 세션 전용', lane && 'lane ' + lane,
          waitingOn.length && '선행 ' + waitingOn.join(' '), 'Enter 선택·해제 · [+]는 함께 필요한 작업'].filter(Boolean).join(' · ')
        return row(mark + '  ' + id + '  ' + title, hint, () => {
          if (unavailable(task)) { ui.page.message = '지금 배정할 수 없는 작업입니다.'; return }
          if (ids.has(id) && !chosen.has(id)) { ui.page.message = '이 항목을 필요로 하는 작업부터 해제하세요.'; return }
          if (!chosen.delete(id)) chosen.add(id)
          show(i)
        })
      })
      items.push(row('선택 완료  ·  ' + ids.size + '개', [...ids].join(' ') || '작업을 먼저 선택하세요.', () => {
        if (!ids.size || invalid.length) { ui.page.message = invalid.length ? '배정할 수 없는 선행 작업  ' + invalid.join(' ') : '작업을 먼저 선택하세요.'; return }
        const askName = () => prompt('새 묶음 이름', '영문 소문자, 숫자, 하이픈으로 입력하세요.  ' + [...ids].join(' '), name => {
          if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 60) { ui.page.message = '묶음 이름을 확인하세요.'; return }
          menu('동시 작업자 수', [1, 2, 3, 4, 6, 8].map(count => row('최대 ' + count + '명' + (count === 4 ? '  ·  기본' : ''),
            '의존성과 작업 경로가 겹치지 않는 작업을 동시에 진행합니다.',
            () => send(['/start', name, ...ids, '--workers', count].join(' ')))), askName, { index: 3, subtitle: name + '  ·  ' + ids.size + '개 작업' })
        }, () => show(index))
        askName()
      }, 'End → Enter'))
      menu('작업 선택  ·  ' + ids.size + '개', items, overview, { index, subtitle: '선행 작업과 같은 lane도 포함됩니다. 선택을 마치면 End → Enter' })
    }
    show()
  }

  function decide(work, task, previous) {
    const { decision } = task.assignment
    const reply = value => value ? send('/reply ' + work + ' ' + task.id + ' ' + value, decision.key) : previous()
    const entries = [
      row('질문과 추천안 보기', decision.question, () => detail('결정 요청', [decision.question, ...decision.options.map(text => '• ' + text),
        '추천  ' + decision.recommendation].join('\n\n'), () => decide(work, task, previous))),
      ...decision.options.filter(option => option.trim() && !option.endsWith('…')).map(option => row(option, decision.question, () => reply(option))),
      row('직접 답변', decision.question, () => prompt('답변 작성', decision.question, reply, previous)),
    ]
    menu(task.id + '  ·  결정 요청', entries, previous, { subtitle: decision.question })
  }
  function assign(work, data, previous) {
    const chooseReviewer = workers => {
      const run = reviewer => menu('총 배정 한도', [1, 5, 10, 20, 50, 100, 200].map(count =>
        row(count + '회' + (count === 200 ? '  ·  기본' : ''), '한도에 도달하면 실행을 마치고 진행한 내용을 보존합니다.',
          () => send(['/run', work, workers || (reviewer && 'auto'), reviewer, '--max-dispatches', count].filter(Boolean).join(' ')))),
        () => chooseReviewer(workers), { index: 6, subtitle: '작업, 검토와 재시도를 합산합니다. 결제 금액 한도가 아닙니다.' })
      menu('검토자 선택', [row('기본 정책', '자동 배정이면 다른 도구를 우선하고, 고정 배정이면 첫 워커 도구를 씁니다.', () => run()),
        ...tools.map(tool => row(label(tool), '검토 도구를 고정합니다. 배정 전에 전송 범위를 확인하세요.', () => run(tool)))], () => assign(work, data, previous))
    }
    const options = [...(data.limits.workers > 1 ? ['claude,codex', 'codex,claude'] : []), ...tools]
    menu('작업자 선택  ·  최대 ' + data.limits.workers + '명', [
      ...(data.agents.length ? [row('자동 배정', data.agents.join(' → '), () => chooseReviewer())] : []),
      ...options.map(value => row(value.split(',').map(label).join(' + '), '선택한 순서로 작업자를 배정합니다.', () => chooseReviewer(value))),
    ], previous)
  }
  async function team(work) {
    const data = await read(work)
    const group = data.groups.find(g => g.id === work)
    const reload = () => team(work)
    const items = data.tasks.filter(t => t.assignment?.decision?.key && t.assignment.taskId === t.id).map(task =>
      row('답변  ·  ' + task.id + '  ' + task.assignment.decision.question, '추천  ' + task.assignment.decision.recommendation, () => decide(work, task, reload)))
    items.push(row('진행 상태와 최근 활동', group.branch, async () => {
      const refresh = async () => monitorText(await read(work))
      menu(work, [], reload, { kind: 'detail', content: await refresh(), offset: 0, refresh,
        subtitle: '5초마다 자동 갱신 · 질문에 답하려면 Enter로 돌아가세요.' })
    }))
    if (group.state === 'running') items.push(row('실행 중단', '워커 중단과 변경 보존을 요청합니다.', () => send('/stop ' + work)))
    else if (group.status === 'active' && ['idle', 'stopped'].includes(group.state) && data.summary?.remaining) {
      if (data.needsCheck) {
        for (const name of data.checks) items.push(row('단위 검사 등록  ·  ' + name, '검사 내용을 확인한 후 승인하세요.', () => send('/check ' + work + ' ' + name)))
        if (!data.checks.length) items.push(row('단위 검사 설정 안내', '검사 등록 후 새로 고침하세요.', () => detail('단위 검사 설정', monitorText(data), reload)))
      } else items.push(row('작업자와 검토자 배정', '도구와 전송 범위를 확인하고 배경 실행을 제안합니다.', () => assign(work, data, reload)))
    }
    for (const task of [...data.tasks, ...(data.integrated ?? []).slice(0, 60)]) {
      items.push(row(task.id + '  ' + (task.title || '통합 기록'), '목표, 완료 조건, 검토와 변경 파일을 확인합니다.', async () => {
        const result = await workMonitor({ targetRoot: root, work, task: task.id })
        return detail(task.id, monitorText(result), reload)
      }))
    }
    items.push(row('새로 고침', '실행 기록을 다시 불러옵니다.', reload))
    menu(work + '  ·  ' + (group.outcome || group.state), items, overview, { subtitle: '담당 ' + group.active + '  ·  차단 ' + group.blocked + '  ·  질문 ' + group.questions })
  }
  async function overview() {
    const board = await read()
    const items = board.groups.map(g => row(g.id + '  ·  ' + (g.outcome || g.state), g.branch + '  ·  차단 ' + g.blocked + '  ·  질문 ' + g.questions, () => team(g.id), g.questions ? '질문 ' + g.questions : ''))
    items.unshift(row('새 묶음 만들기', '작업을 선택하고 필요한 선행 작업을 함께 확인합니다.', () => {
      if (!board.tasks.length || board.errors.length || board.warnings.length) return detail('작업 확인', monitorText(board), overview)
      create(board)
    }))
    items.push(row('프로젝트 현황', '커밋된 작업과 담당을 봅니다.', () => detail('프로젝트 현황', monitorText(board), overview)))
    menu('팀 작업 관리', items, back)
  }
  return overview()
}
