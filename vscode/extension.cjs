const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { existsSync } = require('node:fs')
const execute = promisify(require('node:child_process').execFile)

// Load only the copy shipped in the VSIX, even when the workspace has its own CLI.
async function activate(context, vscode = require('vscode'), bundle = path.join(context.extensionPath, 'cli')) {
  const { window, workspace, commands, TreeItem, ThemeIcon, Uri } = vscode
  if (!workspace.isTrusted) return
  const load = name => import(pathToFileURL(path.join(bundle, 'src', name + '.mjs')).href)
  const { vibeSettings, settingsRoot, configEntries } = await load('settings')
  const cli = path.join(bundle, 'bin/gusta.mjs')
  const changed = new vscode.EventEmitter()
  const refresh = () => changed.fire(undefined)
  const add = (...items) => context.subscriptions.push(...items)
  const folders = () => workspace.workspaceFolders ?? []
  const message = error => [error.message, ...(error.details ?? [])].join('\n')
  const command = (name, handler) => add(commands.registerCommand('gusta.' + name, async (...args) => {
    try { await handler(...args) } catch (error) { await window.showErrorMessage(message(error)) }
  }))
  const withProject = callback => async () => {
    if (!folders().length) return window.showInformationMessage('Open a project folder to use GUSTA.')
    const folder = folders().length === 1 ? folders()[0] : await window.showWorkspaceFolderPick()
    if (folder) await callback(await settingsRoot({ targetRoot: folder.uri.fsPath }))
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
    const board = await readTaskBoard({ targetRoot: folder.uri.fsPath })
    if (!existsSync(path.join(board.root, 'spec', 'tasks'))) {
      const open = item('Open GUSTA', 'terminal', 'No task board yet', 'Choose a coordinator and install project skills.')
      open.command = { command: 'gusta.open', title: 'Open Terminal UI' }
      return [open]
    }
    const rows = board.tasks.map(task => {
      const icon = task.dependencyReady ? 'circle-outline' : task.st?.startsWith('doing') ? 'sync' : 'clock'
      const status = task.waitingOn.length ? 'Waiting for ' + task.waitingOn.join(', ') : task.st
      const row = item(task.id + '  ' + task.title, icon, status, task.file + '\n' + status)
      row.command = { command: 'vscode.open', title: 'Open Task', arguments: [Uri.file(path.join(board.root, task.file))] }
      return row
    })
    for (const issue of board.errors) rows.push(item(issue, 'error', '', issue))
    for (const issue of board.warnings) rows.push(item(issue, 'warning', '', issue))
    if (!rows.length) rows.push(item('No pending tasks', 'check', board.doneIds.length + ' completed'))
    return rows
  }

  async function config(folder) {
    const settings = await vibeSettings({ targetRoot: folder.uri.fsPath })
    const rows = settings.errors.map(error => item(error, 'error', '', error))
    for (const entry of configEntries(settings, false)) {
      const row = item(entry.key, entry.key === 'orchestrator' ? 'terminal' : 'settings',
        `${entry.value} · ${entry.source}`, entry.note + '\n' + entry.values)
      row.command = { command: 'gusta.editEntry', title: 'Edit Project Config', arguments: [folder.uri.fsPath, entry.key] }
      rows.push(row)
    }
    return rows
  }

  function registerView(id, read) {
    add(window.registerTreeDataProvider('gusta.' + id, {
      onDidChangeTreeData: changed.event,
      getTreeItem: node => node,
      async getChildren(parent) {
        if (!folders().length) return [item('Open a project folder', 'folder-open')]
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
    const scope = global ? 'Global' : 'Project'
    const settings = await vibeSettings(options)
    const entries = configEntries(settings, global).map(entry => ({
      label: entry.key, description: String(entry.value) + ' · ' + entry.source, detail: entry.note, entry,
    }))
    const picked = key ? entries.find(item => item.label === key)
      : await window.showQuickPick(entries, { title: scope + ' Config', matchOnDetail: true })
    if (!picked) return
    const entry = picked.entry
    const title = scope + '  /  ' + entry.key + '  ·  ' + entry.value
    const choices = !entry.choices.length
      ? [{ label: 'Enter a value…', input: true, description: entry.values }]
      : entry.choices.map(label => ({ label, description: label === String(entry.value) ? 'Current' : '' }))
    if (entry.canReset) choices.push({ label: 'Reset to inherited value', reset: true })
    const choice = await window.showQuickPick(choices, { title, placeHolder: entry.note })
    if (!choice) return
    const value = choice.input ? await window.showInputBox({ title, prompt: entry.values, value: String(entry.value) }) : choice.label
    if (value === undefined) return
    const file = global ? settings.file : path.join(root, settings.file)
    const action = choice.reset ? 'Reset ' + entry.key : `${entry.key} = ${value}`
    const detail = [file, global && 'Applies to all projects inheriting this key.', entry.note].filter(Boolean).join('\n\n')
    if (await window.showWarningMessage(action, { modal: true, detail }, 'Save') !== 'Save') return
    const change = choice.reset ? { unset: [entry.key] } : { set: [entry.key + '=' + value] }
    const result = await vibeSettings({ ...options, ...change })
    refresh()
    if (!result.ok) throw new Error(result.errors.join('\n'))
    const saved = result.settings.find(item => item.key === entry.key)
    await window.showInformationMessage(`${scope} · ${saved.key} = ${saved.value} (${saved.source})`)
  }

  function terminal(root, args) {
    window.createTerminal({ name: 'GUSTA', cwd: root, shellPath: 'node', shellArgs: [cli, ...args] }).show()
  }
  async function run(root, ...args) {
    try { return (await execute('node', [cli, ...args], { cwd: root, windowsHide: true })).stdout.trim() }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('GUSTA requires Node.js 20+ on the workspace PATH.')
      throw new Error(error.stderr?.trim() || error.message)
    }
  }

  command('open', withProject(root => terminal(root, ['tui'])))
  command('run', withProject(async root => {
    const plan = JSON.parse(await run(root, 'run', '--dry-run'))
    const request = await window.showInputBox({ title: 'Start Session · ' + plan.orchestrator,
      prompt: 'Enter a request. Leaving this empty can start pending work.' })
    if (request !== undefined) terminal(root, ['run', '--', request])
  }))
  command('install', withProject(async root => {
    const detail = await run(root, 'install', '--dry-run')
    if (await window.showWarningMessage('Install GUSTA skills?', { modal: true, detail }, 'Install') !== 'Install') return
    const result = await run(root, 'install')
    refresh()
    await window.showInformationMessage(result.split('\n')[0])
  }))
  command('check', withProject(async root => window.showInformationMessage(await run(root, 'check'))))
  command('editEntry', async (targetRoot, key) => {
    if (folders().some(folder => folder.uri.fsPath === targetRoot)) await edit(await settingsRoot({ targetRoot }), key)
  })
  command('editConfig', withProject(root => edit(root)))
  command('editGlobalConfig', () => edit())
  command('refresh', refresh)
  registerView('tasks', tasks)
  registerView('config', config)
  const watcher = workspace.createFileSystemWatcher('**/spec/{STATE.md,SETTINGS.md,tasks/**/*.md}')
  add(changed, watcher, watcher.onDidChange(refresh), watcher.onDidCreate(refresh), watcher.onDidDelete(refresh),
    workspace.onDidChangeWorkspaceFolders(refresh))
}

module.exports = { activate }
