import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import extension from '../vscode/extension.cjs'
import { fixture } from './helpers/vibe-fixture.mjs'
import { readSetting } from '../src/settings.mjs'
import { installSkills } from '../src/installer.mjs'
import { coordinatorSkill } from '../src/orchestrator.mjs'

const pkg = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(path.join(pkg, 'vscode/package.json'), 'utf8'))
const noop = () => {}
const folder = root => ({ name: path.basename(root), uri: { fsPath: root } })

// Only the editor API is simulated. Views, edits and command previews use the package.
async function host(t, trusted = true, globalState, runtime) {
  const { root, temporary } = await fixture(t, 1)
  const prior = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    if (prior === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prior
  })
  const commands = {}, views = {}, answers = [], terminals = [], messages = [], actions = []
  const workspace = {
    isTrusted: trusted, workspaceFolders: [folder(root)], textDocuments: [], onDidChangeWorkspaceFolders: noop, onDidGrantWorkspaceTrust: noop,
    createFileSystemWatcher: () => ({ onDidChange: noop, onDidCreate: noop, onDidDelete: noop }),
  }
  const api = {
    workspace, FileType: { File: 1, Directory: 2 },
    Uri: { file: value => value, joinPath: (uri, ...parts) => remoteUri(path.posix.join(uri.path, ...parts)) }, TreeItemCollapsibleState: { Expanded: 2 },
    TreeItem: class { constructor(label) { this.label = label } }, ThemeIcon: class {},
    EventEmitter: class { fire() {} },
    commands: { executeCommand: name => actions.push(name), registerCommand: (name, callback) => { commands[name] = callback } },
    window: {
      registerWebviewViewProvider: (name, provider) => { api.chat = provider },
      registerTreeDataProvider: (name, provider) => { views[name] = provider },
      showQuickPick: options => { const label = answers.shift(); return options.find(item => item.label === label) },
      showWarningMessage: () => answers.shift(),
      showInputBox: () => answers.shift(),
      showOpenDialog: () => answers.shift(),
      showWorkspaceFolderPick: () => answers.shift(),
      showErrorMessage: error => assert.fail(error),
      showInformationMessage: (text, ...options) => { messages.push(text); if (options.length) return answers.shift() },
      createTerminal: options => ({ show: () => terminals.push(options), sendText: text => { options.sent = text } }),
    },
  }
  await extension.activate({ subscriptions: [], globalState }, api, pkg, runtime ?? { find: async () => path.join(pkg, 'bin/gusta.mjs') })
  return { root, temporary, views, commands, workspace, answers, terminals, messages, actions }
}

test('the local extension can show the sidebar in a remote or restricted window without running project commands', async t => {
  assert.equal(manifest.publisher + '.' + manifest.name, 'hetarho.gusta')
  assert.deepEqual(manifest.extensionKind, ['ui', 'workspace'])
  const container = manifest.contributes.viewsContainers.activitybar.find(view => view.id === 'gusta')
  assert.match(await readFile(path.join(pkg, 'vscode', container.icon), 'utf8'), /<svg/)
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, 'limited')
  const { commands, actions, terminals, views, workspace } = await host(t, false)
  await commands['gusta.showSidebar']()
  assert.deepEqual(actions, ['gusta.tasks.focus'])
  for (const [key, fn] of Object.entries(commands)) if (key !== 'gusta.showSidebar') await fn()
  assert.deepEqual(terminals, [])
  for (const view of Object.values(views)) assert.equal((await view.getChildren())[0].command.command, 'workbench.trust.manage')
  workspace.isTrusted = true
  await commands['gusta.refresh']()
  assert.match((await views['gusta.tasks'].getChildren())[0].label, /Example/)
  workspace.workspaceFolders.length = 0
  assert.equal((await views['gusta.tasks'].getChildren())[0].command.command, 'workbench.action.files.openFolder')
})

test('VS Code requires a confirmed global install, guides setup and creates from a window without a folder', async t => {
  let installs = 0
  const { commands, workspace, views, answers, actions, temporary } = await host(t, true, undefined, {
    find: async () => undefined,
    install: async () => {
      installs++
      // Another window installing now waits for this turn: two global npm installs at once leave no CLI.
      assert.deepEqual((await readdir(lock)).length, 1)
      return path.join(pkg, 'bin/gusta.mjs')
    },
  })
  const lock = path.join(temporary, 'config/gusta/install.lock')
  workspace.workspaceFolders.length = 0
  assert.equal((await views['gusta.tasks'].getChildren())[0].command.command, 'gusta.installGlobal')
  await commands['gusta.newProject']()
  assert.equal(installs, 0)
  answers.push('Install global CLI', 'English', 'codex', 'codex,claude', 'acceptEdits', 'Save')
  await commands['gusta.installGlobal']()
  assert.equal(installs, 1)
  assert.deepEqual(await readdir(lock), [])
  assert.equal(await readSetting({ root: temporary }, 'agents'), 'codex,claude')
  answers.push([{ fsPath: temporary }], 'new folder', 'slow feedback', 'first idea & literal', 'clarity', 'Confirm VISION', 'undecided')
  await commands['gusta.newProject']()
  const child = path.join(temporary, 'new folder')
  assert.match(await readFile(path.join(child, 'spec/ideation/initial.md'), 'utf8'), /first idea & literal/)
  assert.match(await readFile(path.join(child, 'spec/ssot/VISION.md'), 'utf8'), /gusta-first: \[1, 2, 3\][\s\S]*slow feedback[\s\S]*first idea & literal[\s\S]*clarity/)
  assert.match(await readFile(path.join(child, '.git/HEAD'), 'utf8'), /refs\/heads\//)
  assert.deepEqual(actions, ['vscode.openFolder'])
  answers.push(child)
  await commands['gusta.projects']()
  assert.deepEqual(actions, ['vscode.openFolder', 'vscode.openFolder'])
  assert.equal(answers.length, 0)
})

test('VS Code cancels before creation, supports VISION edits and preserves a draft on request', async t => {
  const { root, commands, answers, actions } = await host(t)
  answers.push('child', 'Initial', 'Plan', 'Value', undefined)
  await commands['gusta.newProject']()
  assert.deepEqual(actions, [])
  await assert.rejects(readFile(path.join(root, 'child/.git/HEAD')), { code: 'ENOENT' })
  answers.push('child', 'Initial', 'Plan', 'Value', 'Edit answers', 'Updated', 'Plan', '', 'Keep as draft', '')
  await commands['gusta.newProject']()
  assert.equal(answers.length, 0)
  assert.deepEqual(actions, ['vscode.openFolder'])
  const vision = await readFile(path.join(root, 'child/spec/ssot/VISION.md'), 'utf8')
  assert.match(vision, /gusta-first: \[\]/)
  assert.match(vision, /Draft: Updated/)
  assert.doesNotMatch(vision, /\[o\]/)
})

test('VS Code opens the task in the selected local root', async t => {
  const { workspace, root, views, commands, temporary, answers, terminals } = await host(t)
  for (const { command } of manifest.contributes.commands) assert.equal(typeof commands[command], 'function', command)
  for (const { id } of manifest.contributes.views.gusta) assert.ok(views[id])
  workspace.workspaceFolders.unshift(folder(temporary))
  const board = views['gusta.tasks']
  const groups = await board.getChildren()
  assert.equal(groups.length, 2)
  const [task] = await board.getChildren(groups[1])
  assert.equal(task.command.command, 'vscode.open')
  assert.equal(task.command.arguments[0], path.join(root, 'spec/tasks/T001.example.md'))
  await commands['gusta.open']()
  assert.equal(terminals.length, 0)
  answers.push(workspace.workspaceFolders[1])
  await commands['gusta.open']()
  assert.equal(terminals[0].cwd, root)
  assert.deepEqual(terminals[0].shellArgs, [path.join(pkg, 'bin/gusta.mjs'), 'tui'])
})

test('VS Code confirms install and scoped settings, restores inheritance, and launches without shell interpolation', async t => {
  const { root, views, commands, answers, terminals, messages } = await host(t)
  const click = async () => {
    const [first] = await views['gusta.config'].getChildren()
    assert.equal(first.label, 'orchestrator')
    await commands[first.command.command](...first.command.arguments)
  }
  answers.push('orchestrator', 'codex', 'Save')
  await commands['gusta.editGlobalConfig']()
  assert.equal(await readSetting({ root }, 'orchestrator'), 'codex')
  answers.push('off', undefined)
  await click()
  await assert.rejects(readFile(path.join(root, 'spec/SETTINGS.md')), { code: 'ENOENT' })
  answers.push('off', 'Save')
  await click()
  assert.equal(await readSetting({ root }, 'orchestrator'), 'off')
  answers.push('Reset to inherited value', 'Save')
  await click()
  assert.equal(await readSetting({ root }, 'orchestrator'), 'codex')
  await commands['gusta.install']()
  await assert.rejects(readFile(path.join(root, '.gusta-lock.json')), { code: 'ENOENT' })
  answers.push('Install')
  await commands['gusta.install']()
  await commands['gusta.check']()
  assert.match(messages.at(-1), /Skills in sync|스킬 동기화 상태 정상/)
  await commands['gusta.terminalChat']()
  assert.equal(terminals[0].shellPath, 'node')
  assert.deepEqual(terminals[0].shellArgs.slice(1), ['tui', '--chat'])
})

test('chat installation repairs the selected project and coordinator after a private-only install', async t => {
  const { root, commands, workspace, answers, temporary } = await host(t)
  workspace.workspaceFolders.unshift(folder(temporary))
  await installSkills({ targetRoot: root, agents: ['claude', 'codex'] })
  const entry = async () => (await coordinatorSkill(root, 'agy', 'gusta-yammy')).skill
  await commands['gusta.install'](root, 'agy')
  assert.equal(await entry(), undefined)
  answers.push('Install')
  await commands['gusta.install'](root, 'agy')
  assert.equal(await entry(), path.join('.agents', 'skills', 'gusta-yammy', 'SKILL.md'))
  assert.ok((await coordinatorSkill(root, 'claude')).skill)
  assert.ok((await coordinatorSkill(root, 'codex')).skill)
  await assert.rejects(readFile(path.join(temporary, '.gusta-lock.json')), { code: 'ENOENT' })
})

function remoteUri(pathname) {
  return {
    scheme: 'vscode-remote', authority: 'ssh-remote+example', path: pathname,
    get fsPath() { assert.fail('Remote folder accessed through the local filesystem') },
    toString() { return 'vscode-remote://ssh-remote+example' + pathname },
  }
}

test('locally installed sidebar uses remote URIs, never local paths, for board, settings and terminal actions', async t => {
  const { root, views, workspace, commands, terminals, answers } = await host(t)
  const uri = remoteUri('/work/project with space')
  workspace.workspaceFolders = [{ name: 'Remote', uri }]
  const docs = new Map()
  for (const name of ['spec/tasks/T001.example.md', 'spec/STATE.md']) {
    docs.set(uri.path + '/' + name, Buffer.from((await readFile(path.join(root, name), 'utf8')).replace('Example', 'Remote task')))
  }
  const missing = () => { throw Object.assign(new Error('Missing'), { code: 'FileNotFound' }) }
  workspace.fs = {
    readDirectory: dir => dir.path === uri.path + '/spec/tasks' ? [['T001.example.md', 1]] : missing(),
    readFile: file => docs.get(file.path) ?? missing(),
    createDirectory: dir => assert.equal(dir.path, uri.path + '/spec'),
    writeFile: (file, data) => docs.set(file.path, data),
  }
  const [task] = await views['gusta.tasks'].getChildren()
  assert.match(task.label, /Remote task/)
  assert.equal(task.command.arguments[0].toString(), uri.toString() + '/spec/tasks/T001.example.md')
  const entry = async () => (await views['gusta.config'].getChildren())[0]
  const choose = async (...values) => {
    const row = await entry()
    answers.push(...values)
    await commands[row.command.command](...row.command.arguments)
  }
  assert.match((await entry()).description, /Inherited on remote/)
  await choose('claude', undefined)
  const file = uri.path + '/spec/SETTINGS.md'
  assert.equal(docs.has(file), false)
  await choose('claude', 'Save')
  assert.match(docs.get(file).toString(), /orchestrator: claude/)
  assert.match((await entry()).description, /claude · file/)
  workspace.textDocuments.push({ uri: remoteUri(file), isDirty: true })
  await assert.rejects(choose('codex', 'Save'), /Remote settings have changed/)
  assert.match(docs.get(file).toString(), /orchestrator: claude/)
  workspace.textDocuments.length = 0
  await choose('Reset to inherited value', 'Save')
  assert.doesNotMatch(docs.get(file).toString(), /orchestrator: claude/)
  await assert.rejects(readFile(path.join(root, 'spec/SETTINGS.md')), { code: 'ENOENT' })
  for (const name of ['open', 'terminalChat', 'editGlobalConfig', 'check', 'install']) await commands['gusta.' + name]()
  answers.push('Install')
  await commands['gusta.install']()
  assert.deepEqual(terminals.map(t => t.sent), ['gusta tui', 'gusta tui --chat', 'gusta config --global', 'gusta check',
    'gusta install --dry-run', 'gusta install --dry-run', 'gusta install'])
  answers.push('Install')
  await commands['gusta.install'](uri.toString(), 'agy', true)
  assert.deepEqual(terminals.slice(-2).map(t => t.sent), ['gusta install --project-root --agent agy --dry-run', 'gusta install --project-root --agent agy'])
  await commands['gusta.install'](uri.toString(), 'agy && exit', false)
  assert.equal(terminals.at(-1).sent, 'gusta install --dry-run')
  for (const terminal of terminals) {
    assert.equal(terminal.cwd, uri)
    assert.equal(terminal.shellPath, undefined)
  }
})

test('VS Code can set a prototype priority and restore the shared default in Korean', async t => {
  const { views, commands, answers, root } = await host(t, true, { get: () => 'ko' })
  const pick = async label => {
    const entry = (await views['gusta.config'].getChildren()).find(row => row.label === 'ab-mode')
    answers.push(label, '저장')
    await commands[entry.command.command](...entry.command.arguments)
    return readSetting({ root }, 'ab-mode')
  }
  assert.equal(await pick('tokens'), 'tokens')
  assert.equal(await pick('speed'), 'speed')
  assert.equal(await pick('상속한 값으로 초기화'), 'balanced')
})

test('English is the default and the VS Code language preference follows the user across projects', async t => {
  const values = new Map()
  const store = { get: key => values.get(key), update: async (key, value) => values.set(key, value) }
  const first = await host(t, false, store)
  const label = async one => (await one.views['gusta.tasks'].getChildren())[0].label
  assert.equal(await label(first), 'Manage Workspace Trust')
  first.answers.push('한국어')
  await first.commands['gusta.changeLanguage']()
  assert.equal(await label(first), '작업 영역 신뢰 관리')
  const other = await host(t, false, store)
  assert.equal(await label(other), '작업 영역 신뢰 관리')
  other.answers.push('English')
  await other.commands['gusta.changeLanguage']()
  assert.equal(await label(other), 'Manage Workspace Trust')
  assert.deepEqual([...first.terminals, ...other.terminals], [])
})
