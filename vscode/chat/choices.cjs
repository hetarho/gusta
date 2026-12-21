// VS Code's integrated browser is an internal command, not extension API, and
// older versions lack it. Use it only when it exists. Otherwise, and when the
// command fails, open the default browser.
const BROWSER = 'workbench.action.browser.open'

// Keep choice cards out of the model's transcript. Only submit identifiers
// bound to the last revision shown by this project's CLI.
function choiceBridge({ vscode, send, post, current, t, local = false }) {
  let catalog = [], writing = false
  const pending = new Map()
  // A remote window's integrated browser loads pages from this machine or,
  // when VS Code proxies it, from the remote host. Forward the port and report
  // whether both reach it at the same address.
  async function forwarded(uri) {
    const external = await vscode.env.asExternalUri(uri)
    const [host, port] = external.authority.split(':')
    return external.scheme === 'http' && ['127.0.0.1', 'localhost'].includes(host) && port === uri.authority.split(':')[1]
  }
  async function open(uri, url, ports) {
    try {
      let same = true
      if (!local || vscode.env.remoteName) {
        same = await forwarded(uri)
        // The page links to or frames these ports. One that cannot keep its
        // number stays blank there, and the page says so.
        await Promise.allSettled(ports.map(port => forwarded(vscode.Uri.parse('http://localhost:' + port + '/'))))
      }
      if (same && (await vscode.commands.getCommands(true)).includes(BROWSER)) {
        // Reuse the tab when it is already open.
        await vscode.commands.executeCommand(BROWSER, { url, reuseUrlFilter: url })
        return true
      }
    } catch { /* Fall back to the default browser. */ }
    return vscode.env.openExternal(uri)
  }
  const fail = (request, error) => post({ type: 'choices', request, error })
  const busy = () => t('Refresh Choices before trying again.', '선택 목록을 새로 고친 뒤 다시 시도하세요.')
  const valid = (value, length) => typeof value === 'string' && value.length > 0 && value.length <= length && !/[\x00-\x1f\x7f]/.test(value)
  const available = () => current() && vscode.workspace.isTrusted

  async function request({ action, request, id, revision, selected }) {
    if (!available() || !Number.isSafeInteger(request) || request < 0 || pending.has(request)) return
    if (!['list', 'preview', 'select', 'clear', 'prepare', 'dismiss', 'discard'].includes(action)) return
    if (writing || pending.size >= 4) return fail(request, busy())
    const frame = { type: 'choices', request, action }
    if (action !== 'list' && !(action === 'preview' && id === undefined)) {
      const group = catalog.find(g => g.id === id)
      if (!group || !valid(id, 130) || !valid(revision, 64) || !/^[a-f0-9]{64}$/.test(revision) || revision !== group.revision) return fail(request, busy())
      Object.assign(frame, { id, revision })
      if (action === 'select') {
        const ids = new Set(group.options.map(o => o.id))
        if (!Array.isArray(selected) || !selected.length || selected.length > (group.kind === 'showcase' ? 1 : 64) ||
            new Set(selected).size !== selected.length || !selected.every(key => valid(key, 160) && ids.has(key))) return fail(request, busy())
        frame.selected = selected
        if (vscode.window.showInputBox) {
          writing = true
          let why
          try {
            why = await vscode.window.showInputBox({
              title: t('Why did you choose this?', '이 안을 선택한 이유가 있나요?'),
              prompt: t('Optional · Saved locally. Press Enter to skip.', '선택 사항 · 이 기기에 저장합니다. Enter로 건너뛸 수 있습니다.'),
              validateInput: text => text.length > 140 || /[|\r\n]/.test(text) ? t('Up to 140 characters without pipes.', '세로줄 없이 140자 이내로 입력하세요.') : undefined,
            })
          } finally { writing = false }
          if (!available()) return
          if (why === undefined) return post({ type: 'choices', request, cancelled: true })
          if (!catalog.includes(group)) return fail(request, busy())
          if (why.trim()) frame.why = why.trim()
        }
      }
      if (action === 'prepare' && (group.kind !== 'yammy' || !group.selected.length)) return fail(request, busy())
      const [accept, question, effect] = {
        prepare: [t('Prepare', '검토 준비'), t('Prepare the saved changes for review?', '저장한 변경을 검토할까요?'),
          t('GUSTA will create an isolated worktree. Your current branch stays unchanged.', '별도 작업 폴더를 만듭니다. 현재 브랜치는 변경하지 않습니다.')],
        dismiss: [t('Archive', '보관'), t('Archive this set?', '이 목록을 보관할까요?'),
          t('This removes the set from Choices and keeps the work.', '선택 목록에서 숨기고 작업 결과는 남깁니다.')],
        discard: [t('Discard all', '모두 버리기'), t('Discard every option in this set?', '이 목록의 후보를 모두 버릴까요?'),
          t('Choices closes this set, on your other devices too when it is shared. This step deletes no files or branches.', '이 목록을 Choices에서 닫습니다. 공유 중이면 다른 기기에서도 닫힙니다. 이 단계에서는 파일과 브랜치를 지우지 않습니다.')],
      }[action] ?? []
      if (accept && !(action === 'prepare' && group.prepared)) {
        const shown = action === 'discard' ? group.options : group.options.filter(o => group.selected.includes(o.id))
        const detail = [id, group.title, ...shown.map(o => '• ' + o.title), '', effect].join('\n')
        writing = true
        let answer
        try { answer = await vscode.window.showWarningMessage(question, { modal: true, detail }, accept) }
        finally { writing = false }
        if (!available()) return
        if (answer !== accept) return post({ type: 'choices', request, cancelled: true })
        if (!catalog.includes(group)) return fail(request, busy())
      }
    }
    writing = !['list', 'preview'].includes(action)
    pending.set(request, action)
    if (send(frame) === false) {
      pending.delete(request)
      writing = false
      fail(request, busy())
    }
  }

  async function receive({ request, result, error }) {
    if (!available() || !pending.has(request)) return
    const action = pending.get(request)
    pending.delete(request)
    if (!['list', 'preview'].includes(action)) writing = false
    if (error) return fail(request, error)
    if (action === 'preview') {
      // A remote host can only ask VS Code to open these exact forms of
      // loopback URL, the gallery or a prototype hub, and to forward a few
      // unprivileged ports, in response to a user-initiated request.
      try {
        const url = typeof result?.url === 'string' ? result.url : ''
        const hub = /^http:\/\/localhost:[0-9]{1,5}$/.test(url)
        if ((hub || /^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/[a-f0-9]{48}\/$/.test(url)) && Number(new URL(url).port) > 0) {
          const uri = vscode.Uri.parse(url)
          const ports = [...new Set(Array.isArray(result.forward) ? result.forward : [])].filter(port => Number.isInteger(port) && port >= 1024 && port <= 65535).slice(0, 16)
          // openExternal takes the original URI: a workspace extension host
          // forwards it again. Do not expose the URL in chat history.
          const port = uri.authority.split(':')[1]
          if (await open(uri, url, ports)) return post({ type: 'choices', request, opened: true, ...(hub ? { hub: true, port: [port, ...ports].join(', ') } : { port }) })
        }
      } catch { /* Do not print a URL containing a preview token. */ }
      return fail(request, t('Could not open the preview. Refresh and try again.', '미리보기를 열지 못했습니다. 새로 고침 후 다시 시도하세요.'))
    }
    if (!Array.isArray(result?.groups) || !result.groups.every(group =>
      valid(group?.id, 130) && ['sketch', 'showcase', 'yammy'].includes(group.kind) &&
      /^[a-f0-9]{64}$/.test(group.revision) && typeof group.title === 'string' && Array.isArray(group.selected) &&
      Array.isArray(group.options) && group.options.every(o => valid(o?.id, 160) && typeof o.title === 'string' &&
        (o.files === undefined || Array.isArray(o.files))))) return fail(request, busy())
    catalog = result.groups
    post({ type: 'choices', request, result })
  }
  return { request, receive }
}

module.exports = { choiceBridge }
