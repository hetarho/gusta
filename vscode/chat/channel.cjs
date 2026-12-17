const { spawn } = require('node:child_process')

const remoteHelp = '원격 터미널에서 gusta --version과 셸 통합을 확인하세요. npm install -g @haeram/gusta@latest 로 CLI를 업데이트할 수 있습니다.'
const localHelp = '프로젝트가 있는 컴퓨터에서 Node.js 20 이상을 설치하고 VS Code를 다시 열어 주세요.'

// One connection per conversation, never a generic command runner. The CLI
// verifies its own cwd before it accepts the first message.
function connectChat({ vscode, cli, protocol, folder, provider, model, access, receive, spawnChild = spawn, timeout = 15000 }) {
  const remote = folder.uri.scheme === 'vscode-remote'
  const cwd = remote ? folder.uri.path : folder.uri.fsPath
  const help = remote ? remoteHelp : localHelp
  const subscriptions = []
  let closed = false, greeted = false, ready = false, write, shutdown
  const timer = setTimeout(() => fail('GUSTA에 연결하지 못했습니다. ' + help), timeout)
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
      fail('대화 메시지를 보낼 수 없습니다. ' + help)
      return false
    }
  }
  const decode = protocol.chatDecoder(event => {
    if (closed) return
    if (event.type === 'hello' && !greeted) {
      if (event.version !== 1) return fail('지원하지 않는 연결 버전입니다. ' + help)
      greeted = true
      write(protocol.chatFrame({ type: 'open', cwd, provider, model, access }))
    } else if (event.type === 'fatal') fail(event.text)
    else if (event.type === 'ready' && greeted && !ready) {
      if (model && event.model !== model) return fail('선택한 모델을 적용할 수 없습니다. ' + help)
      if (event.access !== access || access && event.provider !== provider) return fail('선택한 조정자 권한을 적용할 수 없습니다. ' + help)
      clearTimeout(timer)
      ready = true
      receive(event)
    } else if (ready) receive(event)
  })
  function read(chunk) {
    if (closed) return
    try { decode(chunk) } catch { fail('GUSTA 연결 데이터를 읽을 수 없습니다. ' + help) }
  }
  const ended = () => fail(ready ? '대화 연결이 종료되었습니다. 실행 상태를 확인한 뒤 다시 연결하세요.' : help)

  if (remote) {
    const { window } = vscode
    const term = window.createTerminal({ name: 'GUSTA Chat', cwd: folder.uri, hideFromUser: true, isTransient: true })
    shutdown = () => term.dispose()
    write = frame => term.sendText(frame, true)
    let launched = false, reading = false
    function launch(integration) {
      if (!integration || launched || closed) return
      launched = true
      try { integration.executeCommand('gusta chat --stdio') } catch { ended() }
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
