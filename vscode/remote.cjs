// A local UI extension sees remote folders as URIs. Never use their fsPath in
// local Git, node:fs, a Node child process, or a shell command string.
function remoteProject(vscode, load, t) {
  const { workspace, window, Uri, FileType } = vscode
  const file = (root, relative) => Uri.joinPath(root, ...relative.split('/'))
  const optional = async (operation, fallback) => {
    try { return await operation() } catch (error) {
      if (error.code === 'FileNotFound') return fallback
      throw error
    }
  }
  const read = async uri => optional(async () => Buffer.from(await workspace.fs.readFile(uri)).toString('utf8'), null)

  async function board(root) {
    const { assembleTaskBoard } = await load('task-board')
    const errors = []
    async function list(relative) {
      const entries = await optional(() => workspace.fs.readDirectory(file(root, relative)), null)
      if (!entries) return null
      const files = []
      for (const [name, type] of entries) {
        if (!name.endsWith('.md')) continue
        if (type !== FileType.File || !/^T\d{3,}\.[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)) {
          errors.push(`${relative}/${name} · ` + t('Invalid task file', '잘못된 작업 파일'))
        } else files.push(name)
      }
      return files.sort()
    }
    const files = await list('spec/tasks')
    if (!files) return null
    const archive = await list('spec/tasks/done') ?? []
    return assembleTaskBoard({ files, archive, root, errors, read: relative => read(file(root, relative)) })
  }

  async function settings(root, edit, previous) {
    const { effectiveSettings, projectSettingsEdit, SETTINGS_FILE } = await load('settings')
    const uri = file(root, SETTINGS_FILE)
    let [text, state] = await Promise.all([read(uri), read(file(root, 'spec/STATE.md'))])
    if (edit) {
      if (previous !== text || workspace.textDocuments.some(doc => doc.uri.toString() === uri.toString() && doc.isDirty)) {
        throw new Error(t('Remote settings have changed. Save your edits and refresh GUSTA before trying again.', '원격 설정이 바뀌었습니다. 편집 내용을 저장하고 GUSTA를 새로 고쳐 주세요.'))
      }
      const plan = projectSettingsEdit(text, edit)
      if (plan.changed.length) {
        await workspace.fs.createDirectory(file(root, 'spec'))
        await workspace.fs.writeFile(uri, Buffer.from(plan.text))
        text = plan.text
      }
    }
    const result = effectiveSettings(text, state)
    // Only the remote shell knows the remote user's global settings file.
    for (const entry of result.settings) if (entry.source === 'default') entry.source = 'inherited'
    return { ...result, ok: !result.errors.length, text, file: uri.toString() }
  }

  async function terminal(root, command) {
    const term = window.createTerminal({ name: 'GUSTA', cwd: root })
    term.show()
    // All commands are fixed extension actions. No project text enters the shell.
    term.sendText(command)
  }

  async function install(root, agent, projectRoot) {
    const target = projectRoot ? ' --project-root' : ''
    const command = 'gusta install' + target + (['claude', 'codex', 'agy'].includes(agent) ? ' --agent ' + agent : '')
    await terminal(root, command + ' --dry-run')
    const confirm = t('Install', '설치')
    const location = projectRoot ? t('the project root for ', '프로젝트 루트 · ') + root.path : root.path
    const chosen = await window.showInformationMessage(t('Review the remote installation plan in the GUSTA terminal. Install the skills in ' + location + '?',
      '터미널에서 설치 계획을 확인하세요. ' + location + '에 스킬을 설치할까요?'), confirm)
    if (chosen === confirm && workspace.isTrusted) await terminal(root, command)
  }

  return { board, settings, file, terminal, install }
}

module.exports = { remoteProject }
