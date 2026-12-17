import { homedir } from 'node:os'
import path from 'node:path'
import { stat } from 'node:fs/promises'
import { inspectWorkspace } from './workspace.mjs'
import { configEntries, vibeSettings } from './settings.mjs'
import { installedAgents, installSkills } from './installer.mjs'
import { readTaskBoard } from './task-board.mjs'
import { SkillPackageError } from './errors.mjs'

const row = (label, hint, choose) => ({ label, hint, choose })
const scope = global => global ? '전역' : '프로젝트'

// Each screen owns its selection and back action. Launch only returns a request,
// so the terminal can be restored before another CLI takes over stdin.
export async function createMenu({ targetRoot, screen, global } = {}) {
  const ui = { page: null, done: false }
  let root, project
  const quit = () => { ui.done = true }
  const show = (title, items, back, extra = {}) => {
    ui.page = { title, items, back, index: 0, ...extra }
  }
  function input(title, hint, submit, back) {
    show(title, [], back, { text: '', submit, hint })
  }
  function confirm(title, hint, action, back) {
    show(title, [row('취소', hint, back), row('확인', hint, action)], back)
  }

  async function openFolder(folder) {
    const workspace = await inspectWorkspace({ targetRoot: folder })
    const directory = workspace.git?.root ?? workspace.targetRoot
    if (!(await stat(directory)).isDirectory()) throw new SkillPackageError('폴더를 선택하세요.')
    root = directory
    const branch = workspace.git?.branch
    project = Boolean(workspace.git) || (await stat(path.join(root, 'spec')).catch(() => null))?.isDirectory()
    ui.location = [root, branch].filter(Boolean).join('  ·  ')
  }
  function changeFolder() {
    input('프로젝트 열기', '폴더 경로를 입력하세요. ~/ 또는 현재 폴더 기준의 상대 경로도 됩니다.', async value => {
      if (!value) return home()
      await openFolder(path.resolve(root, value.replace(/^~(?=\/|$)/, homedir())))
      await home()
    }, home)
  }
  function launch(request) {
    ui.launch = { targetRoot: root, request }
    quit()
  }
  async function home() {
    const settings = await vibeSettings({ root })
    const tool = settings.settings.find(entry => entry.key === 'orchestrator').value
    let installationError
    const installed = await installedAgents(root).catch(error => { installationError = error.message; return [] })
    const configured = settings.ok && tool !== 'off'
    show('홈', [
      row(configured ? `대화 시작  ·  ${tool}` : '대화 도구 선택', configured ? '요청을 입력하거나 남은 작업을 이어갑니다.' : '대화를 열 도구를 고르세요. 설정에서 언제든 바꿀 수 있습니다.', async () => {
        if (!configured) {
          await config(!project)
          if (settings.ok) ui.page.items[0].choose()
          return
        }
        const { terminalSession } = await import('./orchestrator.mjs')
        await terminalSession({ targetRoot: root, dryRun: true })
        input('대화 시작  ·  ' + tool, '요청을 입력하세요. 빈칸으로 시작하면 남은 작업을 바로 실행할 수 있습니다.', launch, home)
      }),
      row('작업 보드', '현재 작업 폴더의 태스크와 선행 작업을 확인합니다.', board),
      row('설정  ·  config', '프로젝트와 전역 설정의 값, 출처, 허용 범위를 확인하고 바꿉니다.', () => config(!project)),
      row('스킬 설치  ·  ' + (installed.join(', ') || '미설치'), '설치 또는 업데이트 계획을 먼저 확인합니다.', install),
      row('프로젝트 열기', '작업할 폴더를 바꿉니다.', changeFolder),
      row('종료', '셸로 돌아갑니다.', quit),
    ], quit, { message: settings.errors[0] ?? installationError })
  }

  async function config(isGlobal, index = 0, message) {
    const settings = await vibeSettings({ root, global: isGlobal })
    const entries = configEntries(settings, isGlobal)
    const items = entries.map((entry, i) => {
      const { key, value, source, values, note } = entry
      const back = () => config(isGlobal, i)
      async function save(next) {
        const edit = next === undefined ? { unset: [key] } : { set: [key + '=' + next] }
        const result = await vibeSettings({ root, global: isGlobal, ...edit })
        const current = result.settings.find(item => item.key === key)
        await config(isGlobal, i, result.errors[0] ?? `${scope(isGlobal)} · ${key} = ${current.value} (${current.source})`)
      }
      function choose() {
        const title = scope(isGlobal) + '  /  ' + key
        const options = entry.choices
        const choices = !options.length
          ? [row('값 입력', values, () => input(title, values, save, choose))]
          : options.map(option => row(option === String(value) ? option + '  ✓' : option,
            key === 'orchestrator' ? coordinatorHint(option) : note, () => save(option)))
        if (entry.canReset) {
          choices.push(row('상속 복원', '이 범위에 저장한 값만 지웁니다.', () => save()))
        }
        show(title, choices, back, {
          index: Math.max(0, options.indexOf(String(value))),
          subtitle: `현재 ${value}  ·  Enter로 ${scope(isGlobal)} 설정 저장`,
        })
      }
      return row(`${key.padEnd(21)} ${String(value).padEnd(16)} ${source}`, key === 'orchestrator' ? coordinatorHint(value) : note, choose)
    })
    show('설정  /  ' + scope(isGlobal), items, screen === 'config' ? quit : home, {
      index, subtitle: settings.file, toggle: () => config(!isGlobal, index),
      message: message ?? settings.errors[0],
    })
  }

  async function install() {
    const plan = await installSkills({ targetRoot: root, dryRun: true })
    const { create, update, remove } = plan.counts
    confirm(`스킬 설치  /  ${plan.agents.join(', ')}`, `생성 ${create}개  ·  갱신 ${update}개  ·  제거 ${remove}개\n${root}`, async () => {
      await installSkills({ targetRoot: root })
      await home()
      ui.page.message = '스킬을 설치했습니다. 변경 파일과 .gusta-lock.json을 확인하세요.'
    }, home)
  }
  async function board() {
    const result = await readTaskBoard({ targetRoot: root })
    const items = result.tasks.map(task => {
      const wait = task.waitingOn.length ? '선행 작업 대기  ' + task.waitingOn.join(', ') : task.dependencyReady ? '선행 작업 충족' : task.st
      return row(`${task.id}  ${task.st}  ${task.title}`, `${wait}\n${task.file}`)
    })
    for (const error of [...result.errors, ...result.warnings]) items.push(row('!  ' + error, error))
    if (!items.length) items.push(row('남은 작업이 없습니다.', 'Esc로 홈으로 돌아갑니다.', home))
    show(`작업 보드  /  진행 대상 ${result.tasks.length}  ·  완료 ${result.doneIds.length}`, items, home)
  }

  await openFolder(targetRoot)
  if (screen === 'config') await config(global ?? (!project && !targetRoot))
  else await home()
  return ui
}

function coordinatorHint(tool) {
  if (tool === 'off') return '기본 대화 도구를 아직 고르지 않았습니다. 작업을 맡길 도구는 agents에서 따로 정합니다.'
  if (tool === 'google') return '로그인한 Antigravity CLI 계정으로 GUSTA 내장 대화를 엽니다.'
  if (tool === 'openrouter') return 'OpenRouter API 키와 모델로 GUSTA 내장 대화를 엽니다.'
  return `${tool}에서 이 프로젝트에 설치한 GUSTA 스킬을 엽니다. 대화 도구를 바꿔도 작업 배정은 유지됩니다.`
}
