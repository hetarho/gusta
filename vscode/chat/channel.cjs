const { spawn } = require('node:child_process')
const { launcher } = require('./runtime.cjs')

// One connection per conversation, never a generic command runner. The CLI
// verifies its own cwd before it accepts the first message.
function connectChat({ vscode, cli, protocol, folder, provider, model, access, language, conversation, receive, spawnChild = spawn, timeout = 15000 }) {
  const remote = folder.uri.scheme === 'vscode-remote'
  const cwd = remote ? folder.uri.path : folder.uri.fsPath
  const t = language?.t ?? (english => english)
  const help = () => remote
    ? t('Check Node.js 20+, shell integration and write access to the remote user cache.',
        '원격 서버의 Node.js 20 이상, 셸 통합, 사용자 캐시 쓰기 권한을 확인하세요.')
    : t('Install Node.js 20+ on the project machine and reopen VS Code.', '프로젝트가 있는 컴퓨터에서 Node.js 20 이상을 설치하고 VS Code를 다시 열어 주세요.')
  const subscriptions = []
  const runtime = remote && cli ? launcher(vscode, folder.uri, cli, 'chat --stdio') : null
  let closed = false, greeted = false, ready = false, write, shutdown
  const timer = setTimeout(() => fail(t('Could not connect to GUSTA. ', 'GUSTA에 연결하지 못했습니다. ') + help()), runtime ? 45000 : timeout)
  timer.unref()
  function dispose() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    for (const item of subscriptions) item.dispose()
    shutdown?.()
  }
  function fail(text) {
    if (closed) return
    dispose()
    receive({ type: 'fatal', text })
  }
  function send(message) {
    if (closed || !ready) return false
    try {
      write(protocol.chatFrame(message))
      return true
    } catch {
      fail(t('Could not send this message. ', '대화 메시지를 보낼 수 없습니다. ') + help())
      return false
    }
  }
  const decode = protocol.chatDecoder(event => {
    if (closed) return
    if (event.type === 'stage' && runtime && !greeted) {
      runtime.stage(event).catch(() => fail(help()))
      return
    }
    if (event.type === 'hello' && !greeted) {
      if (event.version !== 1) return fail(t('Unsupported protocol version. ', '지원하지 않는 연결 버전입니다. ') + help())
      greeted = true
      write(protocol.chatFrame({ type: 'open', cwd, provider, model, access, conversation, language: language?.value }))
    } else if (event.type === 'fatal') fail(event.text)
    else if (event.type === 'ready' && greeted && !ready) {
      if (model && event.model !== model) return fail(t('Could not apply the selected model. ', '선택한 모델을 적용할 수 없습니다. ') + help())
      if (event.access !== access || access && event.provider !== provider) return fail(t('Could not apply the selected coordinator access. ', '선택한 조정자 권한을 적용할 수 없습니다. ') + help())
      clearTimeout(timer)
      ready = true
      receive(event)
    } else if (ready) receive(event)
  })
  function read(chunk) {
    if (closed) return
    try { decode(chunk) } catch { fail(t('Could not read GUSTA connection data. ', 'GUSTA 연결 데이터를 읽을 수 없습니다. ') + help()) }
  }
  const ended = () => fail(ready ? t('Chat disconnected. Check progress before reconnecting.', '대화 연결이 종료되었습니다. 실행 상태를 확인한 뒤 다시 연결하세요.') : help())

  if (remote) {
    const { window } = vscode
    const term = window.createTerminal({ name: 'GUSTA Chat', cwd: folder.uri, hideFromUser: true, isTransient: true })
    shutdown = () => term.dispose()
    write = frame => term.sendText(frame, true)
    let launched = false, reading = false
    function launch(integration) {
      if (!integration || launched || closed) return
      launched = true
      try { integration.executeCommand(runtime?.command ?? 'gusta chat --stdio') } catch { ended() }
    }
    subscriptions.push(
      window.onDidCloseTerminal(terminal => { if (terminal === term) ended() }),
      // Some shells decorate the command line. Read the actual execution
      // reported by VS Code, which may differ from executeCommand's return.
      window.onDidStartTerminalShellExecution(async ({ terminal, execution }) => {
        if (terminal !== term || !launched || reading || closed) return
        reading = true
        try {
          for await (const chunk of execution.read()) {
            if (closed) break
            read(chunk)
          }
        } catch { /* A disconnected terminal also ends the session. */ }
        ended()
      }),
      window.onDidChangeTerminalShellIntegration(({ terminal, shellIntegration }) => {
        if (terminal === term) launch(shellIntegration)
      }),
    )
    launch(term.shellIntegration)
  } else {
    const child = spawnChild('node', [cli, 'chat', '--stdio'], { cwd, shell: false, windowsHide: true, stdio: 'pipe' })
    write = frame => child.stdin.write(frame + '\n')
    shutdown = () => {
      if (child.exitCode !== null || child.signalCode) return
      child.stdin.end()
      // Permit the session to cancel its own in-flight provider before exit.
      const reap = setTimeout(() => child.kill(), 3500)
      reap.unref()
      child.once('close', () => clearTimeout(reap))
    }
    child.once('error', ended).once('close', ended)
    child.stdin.on('error', ended)
    child.stderr.resume()
    child.stdout.on('data', read)
  }
  return { send, dispose }
}

module.exports = { connectChat }
