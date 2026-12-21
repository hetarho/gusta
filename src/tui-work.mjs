import { workMonitor, monitorText, monitorTaskReader } from './work-monitor.mjs'

const row = (label, hint, choose, command) => ({ label, hint, choose, command })

// Navigation stays local. A reply or stop enters the normal chat preview,
// with the same stale-proposal checks as a typed command. Starting work belongs to the coordinator.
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
    items.push(row(t('Tasks and owners', '작업과 담당자'), t('See committed tasks and current assignments.', '커밋된 작업과 담당을 봅니다.'),
      () => detail(t('Tasks and owners', '작업과 담당자'), describe(board), overview)))
    menu(t('Implementation plans', '실행 계획'), items, back, {
      subtitle: t('Ask your coordinator in chat to start or resume work.', '작업 시작과 재개는 대화에서 조정자에게 요청하세요.'),
    })
  }
  return overview()
}
