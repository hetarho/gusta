import { workMonitor, monitorText, monitorTaskReader } from './work-monitor.mjs'
import { AGENT_TOOLS, CHAT_TOOLS } from './providers.mjs'

const row = (label, hint, choose, command) => ({ label, hint, choose, command })
const tools = [...AGENT_TOOLS, ...CHAT_TOOLS]
const label = tool => ({ claude: 'Claude', codex: 'Codex', google: 'Antigravity (agy)', openrouter: 'OpenRouter', ollama: 'Ollama' })[tool] ?? tool

export function researchPicker(ui, { back, send }) {
  const { t } = ui
  const selected = new Set()
  function show(index = 0) {
    const items = tools.map((tool, i) => {
      function toggle() {
        if (!selected.delete(tool)) selected.add(tool)
        show(i)
      }
      return {
        label: (selected.has(tool) ? '[✓]  ' : '[ ]  ') + label(tool), choose: toggle, toggle,
        hint: CHAT_TOOLS.includes(tool) ? t('Receives your question only.', '질문만 전달합니다.')
          : t('Can read this workspace directly.', '현재 작업 공간을 직접 읽을 수 있습니다.'),
      }
    })
    items.push(row(t('Write question', '질문 작성'), [...selected].map(label).join(' + '), () => {
      if (!selected.size) {
        ui.page.message = t('Choose one or more agents.', '하나 이상의 에이전트를 선택하세요.')
        return
      }
      const prefix = '/scout ' + [...selected].join(',')
      ui.page = {
        title: t('Research question', '조사 질문'), hint: t('Press Enter to review recipients and question.', 'Enter로 받는 도구와 질문을 확인합니다.'),
        text: '', index: 0, items: [], back: () => show(index),
        submit: question => {
          if (!question) return show(index)
          if (/^--context(?:\s|$)/.test(question)) {
            ui.page.message = t('Enter a question without file options.', '파일 옵션 없이 질문을 입력하세요.')
            return
          }
          return send(prefix + ' ' + question)
        },
      }
    }, 'End → Enter'))
    ui.page = { title: t('Select research agents', '조사 담당 선택'), items, back, index,
      subtitle: t('Space to mark agents. End → Enter to continue.', 'Space로 선택 후 End → Enter로 계속합니다.') }
  }
  show()
}

// Navigation stays local. Only a finished choice enters the normal chat
// preview, with the same stale-proposal checks as a typed command.
export async function workPicker(ui, { root, back, send }) {
  const { t } = ui
  const readTasks = monitorTaskReader()
  const read = work => workMonitor({ targetRoot: root, work }, { readTasks })
  const describe = result => monitorText(result, ui.language)
  const menu = (title, items, previous, extra = {}) => {
    ui.page = { title, items, index: 0, back: previous, ...extra }
  }
  const detail = (title, content, previous) => menu(title, [], previous, { kind: 'detail', content, offset: 0 })
  const prompt = (title, hint, submit, previous) => menu(title, [], previous, { text: '', hint, submit })
  const question = t('Question for you', '답변이 필요한 질문')
  const recommendation = t('Recommended  ', '추천  ')
  const counts = g => [t('Active ', '진행 ') + g.active, t('Blocked ', '차단 ') + g.blocked, t('Questions ', '질문 ') + g.questions].join('  ·  ')

  function create(board) {
    const chosen = new Set()
    const byId = new Map(board.tasks.map(task => [task.id, task]))
    const unavailable = task => !task || task.mainSession || task.st !== 'todo' || task.assignment || task.covered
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
        const { id, title, waitingOn, lane } = task
        const mark = chosen.has(id) ? '[✓]' : ids.has(id) ? '[+]' : unavailable(task) ? '[–]' : '[ ]'
        const owner = task.assignment?.group ?? task.covered?.work
        const hint = [owner && t('Plan ', '실행 계획 ') + owner, task.mainSession && t('Coordinator only', '조정자 전용'),
          lane && t('Shared review ', '함께 검토 ') + lane, waitingOn.length && t('Requires ', '선행 ') + waitingOn.join(' '),
          t('Enter to toggle. [+] required together.', 'Enter 선택·해제 · [+]는 함께 필요한 작업')].filter(Boolean).join(' · ')
        return row(mark + '  ' + id + '  ' + title, hint, () => {
          if (unavailable(task)) { ui.page.message = t('This task cannot be assigned right now.', '지금 배정할 수 없는 작업입니다.'); return }
          if (ids.has(id) && !chosen.has(id)) { ui.page.message = t('Deselect the dependent task first.', '이 항목을 필요로 하는 작업부터 해제하세요.'); return }
          if (!chosen.delete(id)) chosen.add(id)
          show(i)
        })
      })
      const empty = t('Choose at least one task.', '작업을 먼저 선택하세요.')
      items.push(row(t('Review plan', '실행 계획 확인') + '  ·  ' + ids.size, [...ids].join(' ') || empty, () => {
        if (!ids.size || invalid.length) {
          ui.page.message = invalid.length ? t('Unavailable prerequisites  ', '배정할 수 없는 선행 작업  ') + invalid.join(' ') : empty
          return
        }
        const review = () => menu(t('Implementation plan', '실행 계획'), [
          row(t('Use project defaults', '프로젝트 기본값 사용'), t('Review setup first. Confirm worker and reviewer assignments separately.', '준비 내용을 확인한 뒤 구현과 검토 담당 배정을 따로 승인합니다.'),
            () => send('/delegate ' + [...chosen].join(' '))),
          row(t('Customize plan', '실행 계획 직접 설정'), t('Name the plan and set the worker limit. Assign agents later.', '실행 계획 이름과 동시 구현 한도를 정하고 담당은 나중에 배정합니다.'), askName),
        ], () => show(index), { subtitle: [...ids].join('  ') })
        const askName = () => prompt(t('Name this plan', '실행 계획 이름'), t('Use lowercase letters, numbers and hyphens.', '영문 소문자, 숫자, 하이픈으로 입력하세요.'), name => {
          if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 60) { ui.page.message = t('Use a valid plan name up to 60 characters.', '실행 계획 이름을 60자 이내로 확인하세요.'); return }
          menu(t('Parallel workers', '동시 구현 담당 수'), [1, 2, 3, 4, 6, 8].map(count =>
            row(t('Up to ' + count, '최대 ' + count + '명') + (count === 4 ? t('  ·  default', '  ·  기본') : ''),
              t('Run independent tasks in parallel when their files do not overlap.', '의존성과 작업 경로가 겹치지 않는 작업을 동시에 진행합니다.'),
              () => send(['/start', name, ...ids, '--workers', count].join(' ')))), askName, { index: 3, subtitle: name + '  ·  ' + ids.size + t(' tasks', '개 작업') })
        }, review)
        review()
      }, 'End → Enter'))
      menu(t('Choose tasks  ·  ', '작업 선택  ·  ') + ids.size, items, overview, { index,
        subtitle: t('Includes prerequisites and related tasks. End → Enter to review.', '선행 작업과 함께 검토할 작업도 포함됩니다. End → Enter로 확인하세요.') })
    }
    show()
  }

  function decide(work, task, previous) {
    const { decision } = task.assignment
    const reply = value => value ? send('/reply ' + work + ' ' + task.id + ' ' + value, decision.key) : previous()
    const entries = [
      row(t('Read question and recommendation', '질문과 추천안 보기'), decision.question,
        () => detail(question, [decision.question, ...decision.options.map(text => '• ' + text),
          recommendation + decision.recommendation].join('\n\n'), () => decide(work, task, previous))),
      ...decision.options.filter(option => option.trim() && !option.endsWith('…')).map(option => row(option, decision.question, () => reply(option))),
      row(t('Write your own answer', '직접 답변'), decision.question, () => prompt(t('Your reply', '답변 작성'), decision.question, reply, previous)),
    ]
    menu(task.id + '  ·  ' + question, entries, previous, { subtitle: decision.question })
  }
  function assign(work, data, previous) {
    const chooseReviewer = workers => {
      const run = reviewer => menu(t('Total assignment limit', '총 배정 한도'), [1, 5, 10, 20, 50, 100, 200].map(count =>
        row(count + t(' assignments', '회') + (count === 200 ? t('  ·  default', '  ·  기본') : ''),
          t('Stop when the limit is reached and save progress.', '한도에 도달하면 실행을 마치고 진행한 내용을 보존합니다.'),
          () => send(['/run', work, workers || (reviewer && 'auto'), reviewer, '--max-dispatches', count].filter(Boolean).join(' ')))),
        () => chooseReviewer(workers), { index: 6, subtitle: t('Counts implementation, reviews and retries. Costs may vary.', '구현, 검토와 재시도를 합산합니다. 결제 금액은 달라질 수 있습니다.') })
      menu(t('Choose a reviewer', '검토 담당 선택'), [row(t('Use defaults', '기본 정책'),
        t('Auto routing prefers another tool. A fixed team uses its first tool.', '자동 배정이면 다른 도구를 우선하고, 직접 배정하면 첫 번째 도구를 씁니다.'), () => run()),
        ...tools.map(tool => row(label(tool), t('Use this reviewer. Check what will be shared before approval.', '검토 도구를 고정합니다. 승인 전에 전송 범위를 확인하세요.'), () => run(tool)))], () => assign(work, data, previous))
    }
    const options = [...(data.limits.workers > 1 ? ['claude,codex', 'codex,claude'] : []), ...tools]
    menu(t('Choose workers  ·  max ', '구현 담당 선택  ·  최대 ') + data.limits.workers, [
      ...(data.agents.length ? [row(t('Assign automatically', '자동 배정'), data.agents.join(' → '), () => chooseReviewer())] : []),
      ...options.map(value => row(value.split(',').map(label).join(' + '), t('Assign implementation tools in this order.', '선택한 순서로 구현을 배정합니다.'), () => chooseReviewer(value))),
    ], previous)
  }
  async function team(work) {
    const data = await read(work)
    const group = data.groups.find(g => g.id === work)
    const reload = () => team(work)
    const items = data.tasks.filter(task => task.assignment?.decision?.key && task.assignment.taskId === task.id).map(task =>
      row(t('Reply  ·  ', '답변  ·  ') + task.id + '  ' + task.assignment.decision.question,
        recommendation + task.assignment.decision.recommendation, () => decide(work, task, reload)))
    items.push(row(t('Task progress and review history', '작업 진행과 검토 기록'), group.branch, async () => {
      const refresh = async () => describe(await read(work))
      menu(work, [], reload, { kind: 'detail', content: await refresh(), offset: 0, refresh,
        subtitle: t('Updates every 5 seconds. Press Enter to return and answer questions.', '5초마다 갱신합니다. 질문에 답하려면 Enter로 돌아가세요.') })
    }))
    if (group.state === 'running') items.push(row(t('Stop agents', '실행 중단'), t('Request a stop and preserve changes.', '구현 중단과 변경 보존을 요청합니다.'), () => send('/stop ' + work)))
    else if (group.status === 'active' && ['idle', 'stopped'].includes(group.state) && data.summary?.remaining) {
      if (data.needsCheck) {
        for (const name of data.checks) items.push(row(t('Register check  ·  ', '단위 검사 등록  ·  ') + name, t('Review the check before approval.', '검사 내용을 확인한 후 승인하세요.'), () => send('/check ' + work + ' ' + name)))
        if (!data.checks.length) items.push(row(t('Set up the required check', '단위 검사 설정 안내'), t('Refresh after registering a check.', '검사 등록 후 새로 고침하세요.'), () => detail(t('Required check', '단위 검사 설정'), describe(data), reload)))
      } else items.push(row(t('Assign workers and reviewer', '구현과 검토 담당 배정'),
        t('Check agents and shared information before starting in the background.', '도구와 전송 범위를 확인하고 배경 실행을 제안합니다.'), () => assign(work, data, reload)))
    }
    for (const task of [...data.tasks, ...(data.integrated ?? []).slice(0, 60)]) {
      items.push(row(task.id + '  ' + (task.title || t('Integration record', '통합 기록')),
        t('Read goals, acceptance criteria, reviews and changed files.', '목표, 완료 조건, 검토와 변경 파일을 확인합니다.'), async () => {
          const result = await workMonitor({ targetRoot: root, work, task: task.id })
          return detail(task.id, describe(result), reload)
        }))
    }
    items.push(row(t('Refresh', '새로 고침'), t('Reload agent history.', '실행 기록을 다시 불러옵니다.'), reload))
    menu(work + '  ·  ' + (group.outcome || group.state), items, overview, { subtitle: counts(group) })
  }
  async function overview() {
    const board = await read()
    const items = board.groups.map(g => row(g.id + '  ·  ' + (g.outcome || g.state), g.branch + '  ·  ' + counts(g),
      () => team(g.id), g.questions ? t('Questions ', '질문 ') + g.questions : ''))
    const canStart = board.tasks.length && !board.errors.length && !board.warnings.length
    if (canStart) {
      items.unshift(row(t('Choose tasks', '맡길 작업 선택'), t('Review committed tasks and any prerequisites together.', '커밋된 작업을 선택하고 필요한 선행 작업을 함께 확인합니다.'), () => create(board)))
    }
    items.push(row(t('Tasks and owners', '작업과 담당자'), t('See committed tasks and current assignments.', '커밋된 작업과 담당을 봅니다.'),
      () => detail(t('Tasks and owners', '작업과 담당자'), describe(board), overview)))
    const empty = board.errors.length || board.warnings.length
      ? t('Review task issues before assigning work.', '작업을 맡기기 전에 작업 목록의 문제를 확인하세요.')
      : t('No open tasks. Plan and commit tasks with /gusta sketch first.', '남은 작업이 없습니다. /gusta sketch로 계획을 세우고 작업을 커밋하세요.')
    menu(t('Implementation plans', '실행 계획'), items, back, {
      subtitle: canStart ? t('A plan groups tasks for implementation and review.', '실행 계획은 함께 구현하고 검토할 작업 목록입니다.') : empty,
    })
  }
  return overview()
}
