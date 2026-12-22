const path = require('node:path')
const { homedir } = require('node:os')
const { globalRuntime, installCommand, installAndSetup } = require('./chat/runtime.cjs')
const { remoteProject } = require('./remote.cjs')
const { displayLanguage } = require('./chat/language.cjs')
const { registerChat } = require('./chat/host.cjs')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { existsSync } = require('node:fs')
const execute = promisify(require('node:child_process').execFile)

// The VSIX contains editor-side parsers only. The host's global CLI runs commands.
async function activate(context, vscode = require('vscode'), bundle = path.join(context.extensionPath, 'cli'), runtime = globalRuntime()) {
  const { window, workspace, commands, TreeItem, ThemeIcon, Uri } = vscode
  const load = name => import(pathToFileURL(path.join(bundle, 'src', name + '.mjs')).href)
  const { vibeSettings, settingsRoot, configEntries } = await load('settings')
  let cli
  const globalModule = name => import(pathToFileURL(path.resolve(cli, '../../src', name + '.mjs')).href)
  const language = displayLanguage(context.globalState)
  const { t } = language
  const remote = remoteProject(vscode, load, t)
  const isRemote = uri => uri?.scheme === 'vscode-remote'
  const folderId = folder => isRemote(folder.uri) ? folder.uri.toString() : folder.uri.fsPath
  const projectRoot = async folder => isRemote(folder.uri) ? folder.uri : settingsRoot({ targetRoot: folder.uri.fsPath })
  const settingLabel = entry => {
    if (entry.source === 'inherited') return t('Inherited on remote host', '원격 호스트 설정 상속')
    const source = t(entry.source, ({ file: '프로젝트', global: '전역', default: '기본값' })[entry.source] || entry.source)
    return `${entry.value} · ${source}`
  }
  const changed = new vscode.EventEmitter()
  const refresh = () => changed.fire(undefined)
  const add = (...items) => context.subscriptions.push(...items)
  const folders = () => workspace.workspaceFolders ?? []
  const remoteFolder = () => folders().find(folder => isRemote(folder.uri))
  const installLabel = () => t('Install global CLI', 'CLI 전역 설치')
  const message = error => [error.message, ...(error.details ?? [])].join('\n')
  const command = (name, handler) => add(commands.registerCommand('gusta.' + name, async (...args) => {
    if (!workspace.isTrusted && !['showSidebar', 'openChat', 'changeLanguage'].includes(name)) return
    try {
      if (!['showSidebar', 'openChat', 'changeLanguage', 'installGlobal', 'refresh'].includes(name) && !remoteFolder() && !cli) {
        if (!await installGlobal(name !== 'setup')) return
      }
      await handler(...args)
    } catch (error) { await window.showErrorMessage(message(error)) }
  }))
  const withProject = callback => async () => {
    if (!folders().length) return window.showInformationMessage(t('Open a project folder to use GUSTA.', 'GUSTA를 사용하려면 프로젝트 폴더를 열어 주세요.'))
    const folder = folders().length === 1 ? folders()[0] : await window.showWorkspaceFolderPick()
    if (folder) await callback(await projectRoot(folder))
  }

  function item(label, icon, description, tooltip) {
    const tree = new TreeItem(label)
    tree.iconPath = new ThemeIcon(icon)
    tree.description = description
    tree.tooltip = tooltip
    return tree
  }

  async function tasks(folder) {
    const { readTaskBoard } = await load('task-board')
    const viaUri = isRemote(folder.uri)
    const board = viaUri ? await remote.board(folder.uri) : await readTaskBoard({ targetRoot: folder.uri.fsPath })
    if (!board || (!viaUri && !existsSync(path.join(board.root, 'spec', 'tasks')))) {
      const open = item(t('Open GUSTA', 'GUSTA 열기'), 'terminal', t('No task board yet', '아직 작업이 없습니다'), t('Choose a coordinator and install project skills.', '조정자를 고르고 프로젝트 스킬을 설치하세요.'))
      open.command = { command: 'gusta.open', title: t('Open Terminal UI', '터미널 화면 열기') }
      return [open]
    }
    const rows = board.tasks.map(task => {
      const icon = task.dependencyReady ? 'circle-outline' : task.st?.startsWith('doing') ? 'sync' : 'clock'
      const status = task.waitingOn.length ? t('Waiting for ', '선행 작업 대기 · ') + task.waitingOn.join(', ') : task.st
      const row = item(task.id + '  ' + task.title, icon, status, task.file + '\n' + status)
      row.command = { command: 'vscode.open', title: t('Open Task', '작업 열기'), arguments: [viaUri ? remote.file(folder.uri, task.file) : Uri.file(path.join(board.root, task.file))] }
      return row
    })
    for (const issue of board.errors) rows.push(item(issue, 'error', '', issue))
    for (const issue of board.warnings) rows.push(item(issue, 'warning', '', issue))
    if (!rows.length) rows.push(item(t('No pending tasks', '남은 작업이 없습니다'), 'check', t(board.doneIds.length + ' completed', board.doneIds.length + '개 완료')))
    return rows
  }

  async function config(folder) {
    const settings = isRemote(folder.uri) ? await remote.settings(folder.uri) : await vibeSettings({ targetRoot: folder.uri.fsPath })
    const rows = settings.errors.map(error => item(error, 'error', '', error))
    for (const entry of configEntries(settings, false, t)) {
      const row = item(entry.key, entry.key === 'orchestrator' ? 'terminal' : 'settings',
        settingLabel(entry), entry.note + '\n' + entry.values)
      row.command = { command: 'gusta.editEntry', title: t('Edit Project Config', '프로젝트 설정 변경'), arguments: [folderId(folder), entry.key] }
      rows.push(row)
    }
    return rows
  }

  function registerView(id, read) {
    add(window.registerTreeDataProvider('gusta.' + id, {
      onDidChangeTreeData: changed.event,
      getTreeItem: node => node,
      async getChildren(parent) {
        if (!workspace.isTrusted) {
          const trust = item(t('Manage Workspace Trust', '작업 영역 신뢰 관리'), 'shield', t('Restricted Mode', '제한 모드'), t('Trust a known folder to use GUSTA.', '신뢰할 수 있는 폴더에서 GUSTA를 사용하세요.'))
          trust.command = { command: 'workbench.trust.manage', title: t('Manage Workspace Trust', '작업 영역 신뢰 관리') }
          return [trust]
        }
        if (!remoteFolder() && !cli) {
          const install = item(installLabel(), 'cloud-download')
          install.command = { command: 'gusta.installGlobal', title: installLabel() }
          return [install]
        }
        if (!folders().length) {
          const open = item(t('Open a project folder', '프로젝트 폴더 열기'), 'folder-open')
          open.command = { command: 'workbench.action.files.openFolder', title: t('Open Folder', '폴더 열기') }
          return [open]
        }
        if (!parent && folders().length > 1) return folders().map(folder => {
          const group = new TreeItem(folder.name, vscode.TreeItemCollapsibleState.Expanded)
          group.folder = folder
          return group
        })
        try { return await read(parent?.folder ?? folders()[0]) }
        catch (error) { return [item(message(error), 'error', '', message(error))] }
      },
    }))
  }

  async function edit(root, key) {
    const global = !root
    const options = global ? { global: true } : { root }
    const scope = global ? t('Global', '전역') : t('Project', '프로젝트')
    const settings = isRemote(root) ? await remote.settings(root) : await vibeSettings(options)
    const entries = configEntries(settings, global, t).map(entry => ({
      label: entry.key, description: settingLabel(entry), detail: entry.note, entry,
    }))
    const picked = key ? entries.find(item => item.label === key)
      : await window.showQuickPick(entries, { title: scope + t(' Config', ' 설정'), matchOnDetail: true })
    if (!picked) return
    const entry = picked.entry
    const title = scope + '  /  ' + entry.key + '  ·  ' + settingLabel(entry)
    const choices = !entry.choices.length
      ? [{ label: t('Enter a value…', '값 입력…'), input: true, description: entry.values }]
      : entry.choices.map(label => ({
        label, detail: entry.choiceHints?.[label],
        description: entry.source !== 'inherited' && label === String(entry.value) ? t('Current', '현재 값') : '',
      }))
    if (entry.canReset) choices.push({ label: t('Reset to inherited value', '상속한 값으로 초기화'), reset: true })
    const choice = await window.showQuickPick(choices, { title, placeHolder: entry.note })
    if (!choice) return
    const value = choice.input ? await window.showInputBox({ title, prompt: entry.values, value: entry.source === 'inherited' ? '' : String(entry.value) }) : choice.label
    if (value === undefined) return
    const file = global || isRemote(root) ? settings.file : path.join(root, settings.file)
    const action = choice.reset ? t('Reset ' + entry.key, entry.key + ' 초기화') : `${entry.key} = ${value}`
    const detail = [file, global && t('Applies to all projects inheriting this key.', '이 설정을 상속하는 모든 프로젝트에 적용됩니다.'), entry.note].filter(Boolean).join('\n\n')
    const save = t('Save', '저장')
    if (await window.showWarningMessage(action, { modal: true, detail }, save) !== save) return
    const change = choice.reset ? { unset: [entry.key] } : { set: [entry.key + '=' + value] }
    const result = isRemote(root) ? await remote.settings(root, change, settings.text) : await vibeSettings({ ...options, ...change })
    refresh()
    if (!result.ok) throw new Error(result.errors.join('\n'))
    const saved = result.settings.find(item => item.key === entry.key)
    await window.showInformationMessage(`${scope} · ${saved.key} = ${settingLabel(saved)}`)
  }

  function terminal(root, chat = false) {
    if (isRemote(root)) return remote.terminal(root, chat ? 'gusta tui --chat' : 'gusta tui')
    const args = chat ? ['tui', '--chat'] : ['tui']
    window.createTerminal({ name: 'GUSTA', cwd: root, env: { GUSTA_VSCODE: '1' }, shellPath: 'node', shellArgs: [cli, ...args] }).show()
  }
  async function run(root, ...args) {
    try { return (await execute('node', [cli, ...args], { cwd: root, windowsHide: true })).stdout.trim() }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error(t('GUSTA requires Node.js 20+ on the workspace PATH.', '작업 영역 PATH에 Node.js 20 이상이 필요합니다.'))
      throw new Error(error.stderr?.trim() || error.message)
    }
  }

  command('showSidebar', () => commands.executeCommand('gusta.tasks.focus'))
  const chat = registerChat({ context, vscode, cli: () => cli, protocol: await load('chat-frames'), refresh, language })
  async function setup() {
    const folder = remoteFolder()
    if (folder) return remote.terminal(folder.uri, 'gusta setup')
    const { setupQuestions, saveSetup } = await globalModule('onboarding')
    const answers = {}
    const translate = (en, ko) => answers.language ? answers.language === 'ko' ? ko : en : t(en, ko)
    for (let index = 0; ; index++) {
      const fields = await setupQuestions(translate)
      if (index >= fields.length) break
      const { key, choices, title, current } = fields[index]
      const rows = choices.map(value => ({ label: ({ en: 'English', ko: '한국어' })[value] ?? value, value,
        description: value === current ? translate('Current', '현재 값') : undefined }))
      const pick = await window.showQuickPick(rows, { title: 'GUSTA ' + (index + 1) + '/' + fields.length + ' · ' + title })
      if (!pick) return
      answers[key] = pick.value
    }
    const save = translate('Save', '저장')
    const detail = Object.entries(answers).map(([key, value]) => key + ' = ' + value).join('\n')
    if (await window.showWarningMessage(translate('Save global settings?', '전역 설정을 저장할까요?'), { modal: true, detail }, save) !== save || !workspace.isTrusted) return
    await saveSetup(answers)
    await chat.changeLanguage(answers.language)
    refresh()
  }

  async function installGlobal(offerSetup = true) {
    const folder = remoteFolder()
    if (!folder && vscode.env?.remoteName && !folders().length) {
      await window.showInformationMessage(t('Open a remote folder first.', '먼저 원격 폴더를 열어 주세요.'))
      return false
    }
    const install = installLabel()
    const detail = folder ? folder.uri.authority + '\n' + installAndSetup : installCommand
    if (await window.showWarningMessage(t('Install or update GUSTA for this user?', '이 사용자의 전역 GUSTA를 설치하거나 업데이트할까요?'), { modal: true, detail }, install) !== install || !workspace.isTrusted) return false
    if (folder) {
      await remote.terminal(folder.uri, installAndSetup)
      return false
    }
    // Another window may be installing too. Two global npm installs at once leave no CLI.
    const { installLock } = await load('install-lock')
    cli = await installLock(() => runtime.install())
    refresh()
    if (offerSetup && await (await globalModule('onboarding')).needsSetup()) await setup()
    await window.showInformationMessage(t('Global CLI ready. Reconnect chat to use the new version.', '전역 CLI가 준비되었습니다. 대화를 다시 연결하면 새 버전이 적용됩니다.'))
    return true
  }

  async function discover() {
    if (!workspace.isTrusted || remoteFolder() || (!folders().length && vscode.env?.remoteName)) return
    cli = await runtime.find().catch(() => undefined)
    refresh()
    if (!cli || !workspace.isTrusted) return
    const { needsSetup } = await globalModule('onboarding')
    if (await needsSetup()) {
      const start = t('Set up', '설정 시작')
      void Promise.resolve(window.showInformationMessage(t('Choose your global GUSTA preferences.', 'GUSTA 전역 설정을 시작하세요.'), start))
        .then(async choice => { if (choice === start && workspace.isTrusted && await needsSetup()) await setup() })
        .catch(error => window.showErrorMessage(message(error)))
    }
  }

  command('installGlobal', () => installGlobal())
  command('setup', setup)
  command('newProject', async () => {
    let folder = folders().length > 1 ? await window.showWorkspaceFolderPick() : folders()[0]
    if (!folder && !folders().length) {
      const selected = await window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: t('Choose parent folder', '상위 폴더 선택') })
      if (selected?.[0]) folder = { uri: selected[0] }
    }
    if (!folder) return
    if (isRemote(folder.uri)) return remote.terminal(folder.uri, 'gusta new')
    const { projectQuestions, validateAnswer, visionReview } = await globalModule('new-project')
    const fields = projectQuestions(t)
    const answers = {}
    let confirmed = false
    for (let index = 0; index < fields.length; index++) {
      const [key, title] = fields[index]
      const prompt = key === 'name' || !visionReview ? folder.uri.fsPath : t('Leave blank if undecided.', '미정이면 비워 두세요.')
      const value = await window.showInputBox({ title, prompt, value: answers[key], ignoreFocusOut: true })
      if (value === undefined || !workspace.isTrusted) return
      answers[key] = validateAnswer(key, value)
      // An older global CLI only supports drafts.
      if (key === 'value' && visionReview) {
        const review = visionReview(answers, t)
        const action = await window.showInformationMessage(review.title, { modal: true, detail: review.summary },
          ...[review.confirm, review.draft, review.edit].filter(Boolean))
        if (!action || !workspace.isTrusted) return
        if (action === review.edit) { index = fields.findIndex(([key]) => key === 'problem') - 1; continue }
        confirmed = action === review.confirm
      }
    }
    if (!workspace.isTrusted) return
    const result = JSON.parse(await run(folder.uri.fsPath, 'new', answers.name, '--stack=' + answers.stack, '--plan=' + answers.plan,
      '--problem=' + answers.problem, '--value=' + answers.value, ...confirmed ? ['--confirm-vision'] : [], '--json'))
    await commands.executeCommand('vscode.openFolder', Uri.file(result.root), { forceNewWindow: true })
  })
  command('projects', async () => {
    const folder = remoteFolder()
    if (folder) return remote.terminal(folder.uri, 'gusta projects list')
    const { projects } = JSON.parse(await run(homedir(), 'projects', 'list', '--json'))
    const rows = projects.map(entry => ({ label: entry.root ?? entry.record, description: entry.available ? entry.update?.branch ?? entry.update?.status : t('Unavailable', '경로 확인 필요'), detail: entry.update?.error ?? entry.error, entry }))
    const pick = await window.showQuickPick(rows, { title: t('Registered projects', '등록 프로젝트') })
    if (pick?.entry.available) await commands.executeCommand('vscode.openFolder', Uri.file(pick.entry.root), { forceNewWindow: true })
  })
  command('changeLanguage', async () => {
    const choice = await window.showQuickPick([{ label: 'English', value: 'en' }, { label: '한국어', value: 'ko' }], { title: 'GUSTA · Language / 언어' })
    if (choice) await chat.changeLanguage(choice.value)
  })
  command('openChat', chat.open)
  command('run', chat.open)
  command('newChat', chat.newChat)
  command('open', withProject(terminal))
  command('terminalChat', withProject(root => terminal(root, true)))
  command('install', async (selected, provider, projectRootInstall) => {
    // Only the current workspace can supply a target. A palette install keeps CLI defaults.
    const folder = selected === undefined ? null : folders().find(item => folderId(item) === selected)
    if (selected !== undefined && !folder) return
    const agent = folder && ['claude', 'codex', 'agy'].includes(provider) ? provider : null
    const installIn = async root => {
      if (isRemote(root)) return remote.install(root, agent, projectRootInstall === true)
      const args = agent ? ['install', '--agent', agent] : ['install']
      const detail = await run(root, ...args, '--dry-run')
      const install = t('Install', '설치')
      if (await window.showWarningMessage(t('Install GUSTA skills?', 'GUSTA 스킬을 설치할까요?'), { modal: true, detail }, install) !== install || !workspace.isTrusted) return
      const result = await run(root, ...args)
      refresh()
      await window.showInformationMessage(result.split('\n')[0])
    }
    return folder ? installIn(await projectRoot(folder)) : withProject(installIn)()
  })
  command('check', withProject(async root => isRemote(root) ? remote.terminal(root, 'gusta check') : window.showInformationMessage(await run(root, 'check'))))
  command('editEntry', async (targetRoot, key) => {
    const folder = folders().find(candidate => folderId(candidate) === targetRoot)
    if (folder) await edit(await projectRoot(folder), key)
  })
  command('editConfig', withProject(root => edit(root)))
  command('editGlobalConfig', () => {
    const remoteFolder = folders().find(folder => isRemote(folder.uri))
    if (remoteFolder) return remote.terminal(remoteFolder.uri, 'gusta config --global')
    if (!folders().length && vscode.env?.remoteName) return window.showInformationMessage(t('Open a remote folder first.', '먼저 원격 폴더를 열어 주세요.'))
    return edit()
  })
  command('refresh', async () => { if (!cli) await discover(); refresh() })
  registerView('tasks', tasks)
  registerView('config', config)
  const watcher = workspace.createFileSystemWatcher('**/spec/{STATE.md,SETTINGS.md,tasks/**/*.md}')
  add(changed, watcher, watcher.onDidChange(refresh), watcher.onDidCreate(refresh), watcher.onDidDelete(refresh),
    workspace.onDidChangeWorkspaceFolders(refresh), workspace.onDidGrantWorkspaceTrust(() => discover().catch(error => window.showErrorMessage(message(error)))))
  await discover()
}

module.exports = { activate }
