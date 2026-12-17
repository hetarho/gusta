import { homedir } from 'node:os'
import path from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { inspectWorkspace } from './workspace.mjs'
import { configEntries, vibeSettings } from './settings.mjs'
import { installedAgents, installSkills } from './installer.mjs'
import { readTaskBoard } from './task-board.mjs'
import { projectPicker, recentFile, recentProjects, shortPath, updateRecent } from './tui-projects.mjs'
import { SkillPackageError } from './errors.mjs'

const row = (label, hint, choose, command) => ({ label, hint, choose, command })
const scope = global => global ? '전역' : '프로젝트'

// Only external skill hosts take over stdin, after the terminal has been restored.
export async function createMenu({ targetRoot, screen, global, file = recentFile(), env = process.env } = {}) {
  const ui = { page: null, done: false }
  let root, project, chat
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

  let draft = ''
  const previous = () => recentProjects(file).catch(() => [])
  async function openFolder(folder) {
    const workspace = await inspectWorkspace({ targetRoot: folder })
    const directory = workspace.git?.root ?? workspace.targetRoot
    if (!(await stat(directory)).isDirectory()) throw new SkillPackageError('폴더를 선택하세요.')
    const spec = (await stat(path.join(directory, 'spec')).catch(() => null))?.isDirectory()
    const settings = await vibeSettings({ root: directory })
    root = directory
    project = Boolean(workspace.git || spec)
    ui.root = root
    ui.location = shortPath(root)
    ui.branch = workspace.git?.branch
    ui.tool = settings.settings.find(entry => entry.key === 'orchestrator').value
  }

  async function changeFolder() {
    async function open(folder) {
      const before = root
      await openFolder(folder)
      if (before !== root) { draft = ''; chat = undefined }
      const saved = await updateRecent(file, root).catch(() => null)
      await home()
      if (!saved) ui.page.message = '폴더를 열었지만 최근 목록을 저장하지 못했습니다.'
    }
    function direct(picker) {
      const restore = () => { ui.page = picker }
      input('경로로 열기', '현재 폴더  ' + shortPath(picker.directory), value => {
        if (!value) return restore()
        return open(path.resolve(picker.directory, value.replace(/^~(?=[/\\]|$)/, () => homedir())))
      }, restore)
    }
    const last = ui.page
    ui.page = await projectPicker({ root, project, file, recent: await previous(), back: () => {
      if (last.kind === 'home') return home()
      ui.page = last
    }, open, direct })
  }

  function launch(request) {
    ui.launch = { targetRoot: root, request }
    quit()
  }
  async function home() {
    let installationError
    const [settings, installed, recent, tasks] = await Promise.all([
      vibeSettings({ root }),
      installedAgents(root).catch(error => { installationError = error.message; return [] }),
      previous(),
      stat(path.join(root, 'spec/tasks')).then(() => readTaskBoard({ targetRoot: root })).catch(() => null),
    ])
    const tool = settings.settings.find(entry => entry.key === 'orchestrator').value
    const configured = settings.ok && tool !== 'off'
    if (chat?.provider !== tool) chat = undefined
    ui.tool = tool
    const agents = settings.settings.find(entry => entry.key === 'agents').value
    ui.summary = { installed, recent, tasks, project, agents }
    async function start(request, team = false) {
      if (tool === 'off' && (team || request.startsWith('/'))) {
        const { conversation } = await import('./tui-chat.mjs')
        chat ??= conversation(ui, { root, orchestrator: null, env, back: home, open: changeFolder })
        if (team) return chat.team()
        ui.page = chat
        return chat.submit(request)
      }
      if (!configured) {
        await config(!project)
        if (settings.ok) ui.page.items[0].choose()
        return
      }
      const { terminalSession } = await import('./orchestrator.mjs')
      const plan = await terminalSession({ targetRoot: root, embedded: true }, { env })
      if (plan.orchestrator !== tool || plan.root !== root) {
        await home()
        ui.page.message = '프로젝트 또는 조정자가 바뀌었습니다. 확인 후 다시 시도하세요.'
        return
      }
      if (plan.external) {
        if (team || request.startsWith('/')) throw new SkillPackageError('에이전트 협업에는 Claude, Codex, Google 또는 OpenRouter를 선택하세요.')
        if (request) return launch(request)
        return input('외부 대화  ·  ' + tool, '요청을 입력하세요. 빈칸으로 시작하면 남은 작업을 바로 실행할 수 있습니다.', launch, home)
      }
      const { conversation } = await import('./tui-chat.mjs')
      chat ??= conversation(ui, { ...plan, env, back: home, open: changeFolder })
      ui.page = chat
      draft = ''
      if (team) return chat.team()
      if (request) await chat.submit(request)
    }
    const commands = [
      row(configured ? `대화 시작  ·  ${tool}` : '대화 도구 선택', configured ? '메시지를 입력하거나 남은 작업을 이어갑니다.' : '대화를 열 도구를 고르세요. 설정에서 언제든 바꿀 수 있습니다.', () => start(''), '/run'),
      row('작업 보드', '진행 상태와 선행 작업을 살펴봅니다.', board, '/board'),
      row('설정', '프로젝트와 전역 설정을 확인하고 바꿉니다.', () => config(!project), '/config'),
      row('스킬 설치', '설치 또는 업데이트 계획을 먼저 확인합니다.', install, '/install'),
      row('프로젝트 열기', '폴더를 탐색하거나 최근 프로젝트에서 선택합니다.', changeFolder, '/open'),
      row('에이전트 협업', '도구 상태와 병렬 탐색, 작업자·리뷰어 배정 방법을 봅니다.', () => start('', true), '/team'),
      row('종료', '셸로 돌아갑니다.', quit, '/quit'),
    ]
    const slashCommands = [...commands,
      row('도구 상태', '사용할 수 있는 에이전트를 확인합니다.', () => start('/agents'), '/agents'),
      row('병렬 탐색', '다른 도구에 의견을 요청합니다.', () => start('', true), '/scout'),
      row('팀 작업 현황', '작업과 담당을 봅니다. Ctrl+G에서 팀 작업을 관리합니다.', () => start('/monitor'), '/monitor'),
      row('진행 상황', '작업 묶음과 실행 상태를 봅니다.', () => start('/status'), '/status'),
      row('대화 명령', '조정자에게 요청할 수 있는 명령을 봅니다.', () => start('/help'), '/help'),
    ]
    const index = !project && !draft ? 4 : 0
    show('홈', commands, quit, { kind: 'home', text: draft, index, open: changeFolder, message: settings.errors[0] ?? installationError })
    const page = ui.page
    page.start = start
    page.team = () => start('', true)
    page.filter = text => {
      page.text = text
      const slash = text.startsWith('/')
      draft = slash ? '' : text
      page.items = slash ? slashCommands.filter(item => item.command.startsWith(text.trim().split(/\s+/)[0].toLowerCase())) : commands
      page.index = text ? 0 : index
    }
    page.submit = () => {
      if (page.text.startsWith('/')) {
        const [action, ...args] = page.text.trim().split(/\s+/)
        if (action === '/scout' && !args.length) return start('', true)
        if (['/agents', '/scout', '/status', '/monitor', '/reply', '/check', '/retry', '/crosscheck', '/share', '/approve', '/cancel', '/start', '/stop', '/clear', '/usage'].includes(action)) return start(page.text)
        if (action === '/run') { draft = args.join(' '); return start(draft) }
        if (args.length || !page.items.length) throw new SkillPackageError('명령을 확인하세요. / 로 목록을 열 수 있습니다.')
        return page.items[page.index].choose()
      }
      if (draft.trim()) return start(draft.trim())
      return page.items[page.index]?.choose()
    }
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
      return { ...row(key, key === 'orchestrator' ? coordinatorHint(value) : note, choose), value, source }
    })
    show('설정  /  ' + scope(isGlobal), items, screen === 'config' ? quit : home, {
      kind: 'config', index, subtitle: settings.file, toggle: () => config(!isGlobal, index),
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
    function detail(title, subtitle, content) {
      const list = ui.page
      show(title, [], () => { ui.page = list }, { kind: 'detail', subtitle, content, offset: 0 })
    }
    const items = result.tasks.map(task => {
      const wait = task.waitingOn.length ? '선행 작업 대기  ' + task.waitingOn.join(', ') : task.dependencyReady ? '선행 작업 충족' : task.st
      return row(`${task.id}  ${task.st}  ${task.title}`, `${wait}\n${task.file}`, async () => {
        const body = await readFile(path.join(result.root, task.file), 'utf8')
        detail('작업 상세  /  ' + task.id, task.file, `${wait}\n\n${body}`)
      })
    })
    if (!items.length) {
      items.push(row('프로젝트 열기', '작업 보드가 있는 프로젝트를 선택합니다.', changeFolder))
      items.push(row('홈으로 돌아가기', '대화에서 작업할 내용을 설명하세요.', home))
    }
    for (const issue of [...result.errors, ...result.warnings]) {
      items.push(row('!  ' + issue, issue, () => detail('보드 진단', result.root, issue)))
    }
    show(`작업 보드  /  남은 작업 ${result.tasks.length}  ·  완료 ${result.doneIds.length}`, items, home, {
      kind: 'board', open: changeFolder,
      subtitle: result.tasks.length ? undefined : result.errors.length ? '작업 보드를 불러올 수 없습니다. 아래 진단을 확인하세요.' : '남은 작업이 없습니다.',
    })
  }

  await openFolder(targetRoot)
  if (screen === 'config') await config(global ?? (!project && !targetRoot))
  else {
    await home()
    if (screen === 'chat') {
      try { await ui.page.start('') } catch (error) { ui.page.message = error.message }
    }
  }
  return ui
}

function coordinatorHint(tool) {
  if (tool === 'off') return '기본 대화 도구를 아직 고르지 않았습니다. 작업을 맡길 도구는 agents에서 따로 정합니다.'
  if (['claude', 'codex'].includes(tool)) return `${tool} CLI로 GUSTA 안에서 대화하고 다른 도구에 작업을 맡깁니다.`
  if (tool === 'ollama') return 'GUSTA_OLLAMA_MODEL에 지정한 프로젝트 컴퓨터의 로컬 모델로 대화합니다.'
  if (tool === 'google') return '로그인한 Antigravity CLI 계정으로 GUSTA 내장 대화를 엽니다.'
  if (tool === 'openrouter') return 'OpenRouter API 키와 모델로 GUSTA 내장 대화를 엽니다.'
  return `${tool}에서 이 프로젝트에 설치한 GUSTA 스킬을 엽니다. 대화 도구를 바꿔도 작업 배정은 유지됩니다.`
}
