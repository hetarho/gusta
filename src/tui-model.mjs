import { homedir } from 'node:os'
import path from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { inspectWorkspace } from './workspace.mjs'
import { configEntries, vibeSettings } from './settings.mjs'
import { installedAgents, installSkills } from './installer.mjs'
import { readTaskBoard } from './task-board.mjs'
import { projectPicker, recentFile, recentProjects, shortPath, updateRecent } from './tui-projects.mjs'
import { choiceBrowser } from './tui-choices.mjs'
import { chatSession } from './tui-conversations.mjs'
import { readUiLanguage, setUiLanguage, translator } from './ui-language.mjs'
import { newProject, projectQuestions, validateAnswer, visionReview } from './new-project.mjs'
import { needsSetup, saveSetup, setupQuestions } from './onboarding.mjs'
import { registerProject, registeredProjects } from './project-registry.mjs'
import { SkillPackageError } from './errors.mjs'

const row = (label, hint, choose, command, shortcut) => ({ label, hint, choose, command, shortcut })

// Only external skill hosts take over stdin, after the terminal has been restored.
export async function createMenu({ targetRoot, screen, projectName, onboard = false, global, file = recentFile(), env = process.env, choiceRequest } = {}) {
  const ui = { page: null, done: false, language: await readUiLanguage() }
  const t = ui.t = translator(() => ui.language)
  const scope = global => global ? t('Global', '전역') : t('Project', '프로젝트')
  let root, parent, project, session
  const quit = () => { ui.done = true }
  const show = (title, items, back, extra = {}) => {
    ui.page = { title, items, back, index: 0, ...extra }
  }
  function input(title, hint, submit, back) {
    show(title, [], back, { text: '', submit, hint })
  }
  function confirm(title, hint, action, back) {
    show(title, [row(t('Cancel', '취소'), hint, back), row(t('Confirm', '확인'), hint, action)], back)
  }

  ui.languages = (back = home) => {
    const options = [['en', 'English'], ['ko', '한국어']]
    show('Language  /  언어', options.map(([value, label]) =>
      row(label + (ui.language === value ? '  ✓' : ''), t('Remember this language on this machine.', '이 기기에서 사용할 언어를 저장합니다.'), async () => {
        ui.language = await setUiLanguage(value)
        return back()
      })), back, { index: options.findIndex(([value]) => value === ui.language) })
  }

  let draft = ''
  const previous = () => recentProjects(file).catch(() => [])
  async function openFolder(folder) {
    const workspace = await inspectWorkspace({ targetRoot: folder })
    const directory = workspace.git?.root ?? workspace.targetRoot
    if (!(await stat(directory)).isDirectory()) throw new SkillPackageError(t('Choose a folder.', '폴더를 선택하세요.'))
    const spec = (await stat(path.join(directory, 'spec')).catch(() => null))?.isDirectory()
    const settings = await vibeSettings({ root: directory })
    await registerProject({ targetRoot: directory, optional: true, mark: onboard })
    parent = workspace.targetRoot
    root = directory
    project = Boolean(workspace.git || spec)
    if (ui.root !== root) {
      ui.choices?.dispose()
      session = chatSession(ui, {
        root, env, home, open: changeFolder, external,
        board: back => board(session.start, back), settings: () => config(!project),
        clearDraft() {
          const typed = draft
          draft = ''
          return typed
        },
      })
      ui.choices = choiceBrowser(ui, { root, project: Boolean(workspace.git?.head), request: choiceRequest })
    }
    ui.root = root
    ui.location = shortPath(root)
    ui.branch = workspace.git?.branch
    session.configure(settings.settings.find(entry => entry.key === 'orchestrator').value)
  }

  async function changeFolder() {
    async function open(folder) {
      const before = root
      await openFolder(folder)
      if (before !== root) draft = ''
      const saved = await updateRecent(file, root).catch(() => null)
      await home()
      if (!saved) ui.page.message = t('Opened the folder but could not save the recent list.', '폴더를 열었지만 최근 목록을 저장하지 못했습니다.')
    }
    function direct(picker) {
      const restore = () => { ui.page = picker }
      input(t('Open by path', '경로로 열기'), t('Current folder  ', '현재 폴더  ') + shortPath(picker.directory), value => {
        if (!value) return restore()
        return open(path.resolve(picker.directory, value.replace(/^~(?=[/\\]|$)/, () => homedir())))
      }, restore)
    }
    const last = ui.page
    ui.page = await projectPicker({ root, project, file, language: ui.language, recent: await previous(), back: () => {
      if (last.kind === 'home') return home()
      ui.page = last
    }, open, direct })
  }

  async function registry() {
    const entries = await registeredProjects()
    const rows = entries.map(entry => {
      const summary = entry.available ? entry.update?.branch ?? entry.update?.status : t('Unavailable', '경로 확인 필요')
      return row([shortPath(entry.root ?? entry.record), summary].filter(Boolean).join(' · '),
        entry.update?.error ?? entry.error ?? entry.root, async () => {
          if (!entry.available) return
          await openFolder(entry.root)
          draft = ''
          await home()
        })
    })
    show(t('Registered projects', '등록 프로젝트'), [...rows, row(t('Back', '뒤로'), '', home)], home)
  }

  function create(name) {
    const answers = name ? { name: validateAnswer('name', name) } : {}
    const fields = projectQuestions(t)
    const first = fields.findIndex(([key]) => key === 'problem')
    const stack = fields.findIndex(([key]) => key === 'stack')
    function review() {
      const { title, summary, confirm, draft, edit } = visionReview(answers, t)
      const proceed = confirmed => { answers.confirmVision = confirmed; ask(stack) }
      const rows = [
        row(edit, summary, () => ask(first)),
        ...confirm ? [row(confirm, summary, () => proceed(true))] : [],
        row(draft, summary, () => proceed(false)),
        row(t('Read all answers', '답변 전체 보기'), summary, () =>
          show(title, [], review, { kind: 'detail', content: summary, offset: 0 })),
      ]
      show(title, rows, () => ask(stack - 1), { subtitle: 'spec/ssot/VISION.md' })
    }
    function ask(index) {
      const back = index === stack ? review : index ? () => ask(index - 1) : home
      if (index === fields.length) {
        const title = t('Create project', '프로젝트 만들기')
        const hint = [path.join(parent, answers.name), answers.confirmVision ? t('VISION confirmed', 'VISION 확정') : t('VISION draft', 'VISION 초안'),
          t('Initialize Git and create the first commit.', 'Git 저장소와 첫 커밋을 만듭니다.')].join('\n')
        return confirm(title, hint, async () => {
          const result = await newProject({ ...answers, targetRoot: parent })
          await openFolder(result.root)
          await updateRecent(file, root).catch(() => {})
          draft = ''
          await home()
          ui.page.message = (result.confirmed ? t('VISION confirmed. Next in your agent  ', 'VISION 확정. 에이전트에서 기획 이어가기  ')
            : t('Complete VISION in your agent  ', '에이전트에서 VISION 작성하기  ')) + result.next
        }, back)
      }
      const [key, title] = fields[index]
      const hint = key === 'name' ? shortPath(parent) : t('Leave blank if undecided.', '미정이면 비워 두세요.')
      input(title, hint, value => {
        answers[key] = validateAnswer(key, value)
        if (index + 1 === stack) return review()
        ask(index + 1)
      }, back)
      ui.page.text = answers[key] === 'undecided' && key !== 'name' ? '' : answers[key] ?? ''
    }
    ask(name ? first : 0)
  }

  async function setup(done = home) {
    const answers = {}
    const original = ui.language
    const cancel = () => { ui.language = original; return done() }
    async function ask(index) {
      const questions = await setupQuestions(t)
      const question = questions[index]
      const back = index ? () => ask(index - 1) : cancel
      if (!question) {
        const hint = Object.entries(answers).map(([key, value]) => key + ' = ' + value).join(' · ')
        return confirm(t('Save global settings?', '전역 설정을 저장할까요?'), hint, async () => {
          await saveSetup(answers)
          return done()
        }, cancel)
      }
      const { key, title, choices, current } = question
      const rows = choices.map(value => row(({ en: 'English', ko: '한국어' })[value] ?? value,
        t('Global settings · Esc to go back', '전역 설정 · Esc로 돌아가기'), () => {
          answers[key] = value
          if (key === 'language') ui.language = value
          return ask(index + 1)
        }))
      show('GUSTA  ' + (index + 1) + '/' + questions.length + '  ' + title, rows, back,
        { index: Math.max(0, choices.indexOf(answers[key] ?? current)) })
    }
    return ask(0)
  }

  function launch(request) {
    ui.launch = { targetRoot: root, request }
    quit()
  }
  function external(tool, request) {
    if (request) return launch(request)
    return input(t('External chat  ·  ', '외부 대화  ·  ') + tool, t('Enter a request. Leave blank to start remaining work.', '요청을 입력하세요. 빈칸으로 시작하면 남은 작업을 바로 실행할 수 있습니다.'), launch, home)
  }
  async function home() {
    let installationError
    const [settings, installed, recent, tasks] = await Promise.all([
      vibeSettings({ root }),
      installedAgents(root).catch(error => { installationError = error.message; return [] }),
      previous(),
      stat(path.join(root, 'spec/tasks')).then(() => readTaskBoard({ targetRoot: root })).catch(() => null),
    ])
    session.configure(settings.settings.find(entry => entry.key === 'orchestrator').value)
    const { controls } = session
    const tool = ui.tool
    const configured = settings.ok && tool !== 'off'
    const agents = settings.settings.find(entry => entry.key === 'agents').value
    ui.summary = { installed, recent, tasks, project, agents }
    function start(request, team = false) {
      if (!settings.ok) return config(!project)
      return session.start(request, team)
    }
    const commands = [
      row(configured ? t('Chat  ·  ', '대화 시작  ·  ') + (tool === 'google' ? 'Antigravity (agy)' : tool) : t('Choose coordinator', '조정자 선택'),
        configured ? t('Ask your coordinator a question or describe what to build.', '조정자에게 질문하거나 만들고 싶은 것을 설명하세요.')
          : t('Choose who leads the conversation. You can assign tasks to other agents.', '대화를 이끌 도구를 고르세요. 다른 도구에 구현과 검토를 맡길 수 있습니다.'), () => start(''), '/run', configured ? undefined : 'Ctrl+P'),
      row(t('Task board', '작업 보드'), t('Open a task to read the plan and its prerequisites.', '작업을 열어 계획과 선행 작업을 확인합니다.'), () => board(start), '/board'),
      ui.choices.shortcut(() => ui.choices.open(home)),
      row(t('Agent team', '에이전트 협업'), t('Assign tasks to agents, choose reviewers or ask for independent opinions.', '구현과 검토를 맡기거나 여러 에이전트의 의견을 받습니다.'), () => start('', true), '/team', 'Ctrl+G'),
      ...controls.rows().filter(item => configured || item.command !== '/provider'),
      row(t('Open project', '프로젝트 열기'), t('Browse folders or select a recent project.', '폴더를 탐색하거나 최근 프로젝트에서 선택합니다.'), changeFolder, '/open', 'Ctrl+O'),
      row(t('New project', '새 프로젝트'), shortPath(parent), create, '/new-project'),
      row(t('Registered projects', '등록 프로젝트'), t('Open a project on this machine.', '이 기기에 등록된 프로젝트를 엽니다.'), registry, '/projects'),
      row(t('Global setup', '최초 설정'), t('Choose language, coordinator, workers and permissions.', '언어, 조정자, 구현 도구와 권한을 고릅니다.'), () => setup(), '/setup'),
      row(t('Settings', '설정'), t('Manage project and global settings.', '프로젝트와 전역 설정을 확인하고 바꿉니다.'), () => config(!project), '/config'),
      row(t('Language', '언어'), 'English  ·  한국어', () => ui.languages(), '/language'),
      row(t('Install skills', '스킬 설치'), t('Review files before installing or updating.', '설치 또는 업데이트 계획을 먼저 확인합니다.'), install, '/install'),
      row(t('Quit', '종료'), t('Return to your shell.', '셸로 돌아갑니다.'), quit, '/quit'),
    ]
    const slashCommands = [...commands,
      ...controls.rows().filter(item => !configured && item.command === '/provider'),
      row(t('Agent status', '도구 상태'), t('See which agents are available.', '사용할 수 있는 에이전트를 확인합니다.'), () => start('/agents'), '/agents'),
      row(t('Get opinions', '병렬 조사'), t('Ask other agents for their perspectives.', '다른 에이전트의 의견을 요청합니다.'), () => start('', true), '/scout'),
      row(t('Assign tasks', '구현 맡기기'), t('Select committed tasks or enter /delegate followed by task IDs.', '커밋된 작업을 선택하거나 /delegate 뒤에 작업 ID를 입력하세요.'), () => start('', true), '/delegate'),
      row(t('Track tasks', '담당자와 진행 상황'), t('Check assignments. Press Ctrl+G to manage the team.', '작업과 담당을 확인합니다. Ctrl+G에서 팀 작업을 관리합니다.'), () => start('/monitor'), '/monitor'),
      row(t('Plan status', '실행 계획 현황'), t('Show implementation plans and running agents.', '실행 계획과 에이전트 실행 상태를 확인합니다.'), () => start('/status'), '/status'),
      row(t('Chat commands', '대화 명령'), t('Show available chat commands.', '조정자에게 요청할 수 있는 명령을 봅니다.'), () => start('/help'), '/help'),
    ]
    const index = !project && !draft ? commands.findIndex(item => item.command === '/open') : 0
    show(t('Home', '홈'), commands, quit, { kind: 'home', text: draft, index, open: changeFolder, message: settings.errors[0] ?? installationError })
    ui.choices.refresh()
    const page = ui.page
    Object.assign(page, controls)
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
        if (['/scout', '/delegate'].includes(action) && !args.length) return start('', true)
        if (['/agents', '/scout', '/delegate', '/status', '/monitor', '/reply', '/check', '/retry', '/crosscheck', '/share', '/approve', '/cancel', '/start', '/stop', '/clear', '/usage'].includes(action)) return start(page.text)
        if (action === '/run') { draft = args.join(' '); return start(draft) }
        if (args.length || !page.items.length) throw new SkillPackageError(t('Unknown command. Enter / for a list.', '명령을 확인하세요. / 로 목록을 열 수 있습니다.'))
        return page.items[page.index].choose()
      }
      if (draft.trim()) return start(draft.trim())
      return page.items[page.index]?.choose()
    }
  }

  async function config(isGlobal, index = 0, message) {
    const settings = await vibeSettings({ root, global: isGlobal })
    const entries = configEntries(settings, isGlobal, t)
    const items = entries.map((entry, i) => {
      const { key, value, source, values, note } = entry
      const back = () => config(isGlobal, i)
      async function save(next) {
        const edit = next === undefined ? { unset: [key] } : { set: [key + '=' + next] }
        const result = await vibeSettings({ root, global: isGlobal, ...edit })
        const current = result.settings.find(item => item.key === key)
        if (key === 'orchestrator') session.configure(current.value, true)
        await config(isGlobal, i, result.errors[0] ?? `${scope(isGlobal)} · ${key} = ${current.value} (${current.source})`)
      }
      function choose() {
        const title = scope(isGlobal) + '  /  ' + key
        const options = entry.choices
        const choices = !options.length
          ? [row(t('Enter value', '값 입력'), values, () => input(title, values, save, choose))]
          : options.map(option => row(option === String(value) ? option + '  ✓' : option,
            key === 'orchestrator' ? coordinatorHint(option, t) : entry.choiceHints?.[option] ?? note, () => save(option)))
        if (entry.canReset) {
          choices.push(row(t('Restore inheritance', '상속 복원'), t('Clear the override in this scope.', '이 범위에 저장한 값만 지웁니다.'), () => save()))
        }
        show(title, choices, back, {
          index: Math.max(0, options.indexOf(String(value))),
          subtitle: t(`Current ${value}  ·  Enter to save in ${scope(isGlobal)}`, `현재 ${value}  ·  Enter로 ${scope(isGlobal)} 설정 저장`),
        })
      }
      return { ...row(key, key === 'orchestrator' ? coordinatorHint(value, t) : note, choose), value, source }
    })
    show(t('Settings  /  ', '설정  /  ') + scope(isGlobal), items, screen === 'config' ? quit : home, {
      kind: 'config', index, subtitle: settings.file, toggle: () => config(!isGlobal, index),
      message: message ?? settings.errors[0],
    })
  }

  async function install() {
    const plan = await installSkills({ targetRoot: root, dryRun: true })
    const { create, update, remove } = plan.counts
    confirm(t(`Install skills  /  ${plan.agents.join(', ')}`, `스킬 설치  /  ${plan.agents.join(', ')}`), t(`Create ${create}  ·  Update ${update}  ·  Remove ${remove}\n${root}`, `생성 ${create}개  ·  갱신 ${update}개  ·  제거 ${remove}개\n${root}`), async () => {
      await installSkills({ targetRoot: root })
      await registerProject({ targetRoot: root })
      await home()
      ui.page.message = t('Skills installed. Review changes and .gusta-lock.json.', '스킬을 설치했습니다. 변경 파일과 .gusta-lock.json을 확인하세요.')
    }, home)
  }
  async function board(start, back = home) {
    const result = await readTaskBoard({ targetRoot: root })
    function detail(title, subtitle, content) {
      const list = ui.page
      show(title, [], () => { ui.page = list }, { kind: 'detail', subtitle, content, offset: 0 })
    }
    const items = result.tasks.map(task => {
      const wait = task.waitingOn.length ? t('Waiting for  ', '선행 작업 대기  ') + task.waitingOn.join(', ') : task.dependencyReady ? t('Prerequisites met', '선행 작업 충족') : task.st
      const item = row(`${task.id}  ${task.st}  ${task.title}`, `${wait}\n${task.file}`, async () => {
        const body = await readFile(path.join(result.root, task.file), 'utf8')
        detail(t('Task  /  ', '작업 상세  /  ') + task.id, task.file, `${wait}\n\n${body}`)
      })
      if (task.st === 'todo') item.delegate = () => start('/delegate ' + task.id)
      return item
    })
    if (!items.length) {
      items.push(row(t('Open project', '프로젝트 열기'), t('Select a project with a task board.', '작업 보드가 있는 프로젝트를 선택합니다.'), changeFolder))
      items.push(row(t('Back home', '홈으로 돌아가기'), t('Describe what to build in chat.', '대화에서 작업할 내용을 설명하세요.'), home))
    }
    for (const issue of [...result.errors, ...result.warnings]) {
      items.push(row('!  ' + issue, issue, () => detail(t('Board diagnostics', '보드 진단'), result.root, issue)))
    }
    show(t(`Task board  /  ${result.tasks.length} open  ·  ${result.doneIds.length} done`, `작업 보드  /  남은 작업 ${result.tasks.length}  ·  완료 ${result.doneIds.length}`), items, back, {
      kind: 'board', open: changeFolder,
      subtitle: result.tasks.length ? undefined : result.errors.length ? t('Could not load tasks. Read the diagnostics below.', '작업 보드를 불러올 수 없습니다. 아래 진단을 확인하세요.') : t('No open tasks.', '남은 작업이 없습니다.'),
    })
  }

  await openFolder(targetRoot)
  async function begin() {
    if (screen === 'new') return create(projectName)
    if (screen === 'config') return config(global ?? (!project && !targetRoot))
    await home()
    if (screen === 'chat') {
      try { await ui.page.start('') } catch (error) { ui.page.message = error.message }
    }
  }
  if (screen === 'setup') await setup(quit)
  else if (onboard && await needsSetup()) await setup(begin)
  else await begin()
  return ui
}

function coordinatorHint(tool, t) {
  if (tool === 'off') return t('No coordinator selected. Set implementation tools separately under agents.', '기본 대화 도구를 아직 고르지 않았습니다. 작업을 맡길 도구는 agents에서 따로 정합니다.')
  if (['claude', 'codex'].includes(tool)) return t(`Chat inside GUSTA using ${tool} CLI and delegate tasks to other agents.`, `${tool} CLI로 GUSTA 안에서 대화하고 다른 도구에 작업을 맡깁니다.`)
  if (tool === 'google' || tool === 'agy') return t('Chat inside GUSTA with your Antigravity CLI account.', '로그인한 Antigravity CLI 계정으로 GUSTA 내장 대화를 엽니다.')
  if (tool === 'openrouter') return t('Chat inside GUSTA with your OpenRouter API key and model.', 'OpenRouter API 키와 모델로 GUSTA 내장 대화를 엽니다.')
  return t(`Open this project’s GUSTA skill in ${tool}. Your assignments stay in place.`, `${tool}에서 이 프로젝트에 설치한 GUSTA 스킬을 엽니다. 대화 도구를 바꿔도 작업 배정은 유지됩니다.`)
}
