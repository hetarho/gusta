const path = require('node:path')
const { remoteProject } = require('./remote.cjs')
const { displayLanguage } = require('./chat/language.cjs')
const { registerChat } = require('./chat/host.cjs')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { existsSync } = require('node:fs')
const execute = promisify(require('node:child_process').execFile)

// Load only the copy shipped in the VSIX, even when the workspace has its own CLI.
async function activate(context, vscode = require('vscode'), bundle = path.join(context.extensionPath, 'cli')) {
  const { window, workspace, commands, TreeItem, ThemeIcon, Uri } = vscode
  const load = name => import(pathToFileURL(path.join(bundle, 'src', name + '.mjs')).href)
  const { vibeSettings, settingsRoot, configEntries } = await load('settings')
  const cli = path.join(bundle, 'bin/gusta.mjs')
  const language = displayLanguage(context.globalState)
  const { t } = language
  const remote = remoteProject(vscode, load, t, cli)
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
  const message = error => [error.message, ...(error.details ?? [])].join('\n')
  const command = (name, handler) => add(commands.registerCommand('gusta.' + name, async (...args) => {
    if (!workspace.isTrusted && !['showSidebar', 'openChat', 'changeLanguage'].includes(name)) return
    try { await handler(...args) } catch (error) { await window.showErrorMessage(message(error)) }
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
  const chat = registerChat({ context, vscode, cli, protocol: await load('chat-frames'), refresh, language })
  command('changeLanguage', async () => {
    const choice = await window.showQuickPick([{ label: 'English', value: 'en' }, { label: '한국어', value: 'ko' }], { title: 'GUSTA · Language / 언어' })
    if (choice) await chat.changeLanguage(choice.value)
  })
  command('openChat', chat.open)
  command('run', chat.open)
  command('newChat', chat.newChat)
  command('open', withProject(terminal))
  command('terminalChat', withProject(root => terminal(root, true)))
  command('install', withProject(async root => {
    if (isRemote(root)) return remote.install(root)
    const detail = await run(root, 'install', '--dry-run')
    const install = t('Install', '설치')
    if (await window.showWarningMessage(t('Install GUSTA skills?', 'GUSTA 스킬을 설치할까요?'), { modal: true, detail }, install) !== install) return
    const result = await run(root, 'install')
    refresh()
    await window.showInformationMessage(result.split('\n')[0])
  }))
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
  command('refresh', refresh)
  registerView('tasks', tasks)
  registerView('config', config)
  const watcher = workspace.createFileSystemWatcher('**/spec/{STATE.md,SETTINGS.md,tasks/**/*.md}')
  add(changed, watcher, watcher.onDidChange(refresh), watcher.onDidCreate(refresh), watcher.onDidDelete(refresh),
    workspace.onDidChangeWorkspaceFolders(refresh), workspace.onDidGrantWorkspaceTrust(refresh))
}

module.exports = { activate }
