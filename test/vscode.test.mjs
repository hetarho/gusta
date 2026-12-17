import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import extension from '../vscode/extension.cjs'
import { fixture } from './helpers/vibe-fixture.mjs'
import { readSetting } from '../src/settings.mjs'

const pkg = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(path.join(pkg, 'vscode/package.json'), 'utf8'))
const noop = () => {}
const folder = root => ({ name: path.basename(root), uri: { fsPath: root } })

// Only the editor API is simulated. Views, edits and command previews use the package.
async function host(t, trusted = true) {
  const { root, temporary } = await fixture(t, 1)
  const prior = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    if (prior === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prior
  })
  const commands = {}, views = {}, answers = [], terminals = [], messages = []
  const workspace = {
    isTrusted: trusted, workspaceFolders: [folder(root)], onDidChangeWorkspaceFolders: noop,
    createFileSystemWatcher: () => ({ onDidChange: noop, onDidCreate: noop, onDidDelete: noop }),
  }
  const api = {
    workspace, Uri: { file: value => value }, TreeItemCollapsibleState: { Expanded: 2 },
    TreeItem: class { constructor(label) { this.label = label } }, ThemeIcon: class {},
    EventEmitter: class { fire() {} },
    commands: { registerCommand: (name, callback) => { commands[name] = callback } },
    window: {
      registerTreeDataProvider: (name, provider) => { views[name] = provider },
      showQuickPick: options => { const label = answers.shift(); return options.find(item => item.label === label) },
      showWarningMessage: () => answers.shift(),
      showInputBox: () => answers.shift(),
      showWorkspaceFolderPick: () => answers.shift(),
      showErrorMessage: error => assert.fail(error),
      showInformationMessage: text => messages.push(text),
      createTerminal: options => ({ show: () => terminals.push(options) }),
    },
  }
  await extension.activate({ subscriptions: [] }, api, pkg)
  return { root, temporary, views, commands, workspace, answers, terminals, messages }
}

test('VS Code activates only for trusted workspaces and opens the task in the selected root', async t => {
  assert.equal(manifest.publisher + '.' + manifest.name, 'hetarho.gusta')
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false)
  assert.deepEqual((await host(t, false)).commands, {})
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
  assert.match(messages.at(-1), /스킬 동기화 상태 정상/)
  await commands['gusta.run']()
  assert.equal(terminals[0].shellPath, 'node')
  assert.deepEqual(terminals[0].shellArgs.slice(1), ['tui', '--chat'])
})
