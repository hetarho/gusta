const { spawn } = require('node:child_process')
const { minimumCli, olderCli } = require('./runtime.cjs')

// One connection per conversation, never a generic command runner. The CLI
// verifies its own cwd before it accepts the first message.
function connectChat({ vscode, cli, protocol, folder, provider, model, access, language, conversation, receive, spawnChild = spawn, timeout = 15000 }) {
  const remote = folder.uri.scheme === 'vscode-remote'
  const cwd = remote ? folder.uri.path : folder.uri.fsPath
  const t = language?.t ?? (english => english)
  const help = () => remote
    ? t('Run GUSTA: Install or Update Global CLI on the remote host. Check Node.js 20+ and shell integration.',
        '원격 서버의 GUSTA 전역 설치, Node.js 20 이상과 셸 통합을 확인하세요.')
    : t('Install Node.js 20+ on the project machine and reopen VS Code.', '프로젝트가 있는 컴퓨터에서 Node.js 20 이상을 설치하고 VS Code를 다시 열어 주세요.')
  const subscriptions = []
  if (!remote && typeof cli === 'function') cli = cli()
  const missing = remote ? t('GUSTA CLI is not installed on the remote host. Install it, then reconnect.', '원격 서버에 GUSTA CLI가 설치되어 있지 않습니다. 설치한 뒤 다시 연결하세요.')
    : t('Install the global GUSTA CLI to start chat.', '대화를 시작하려면 GUSTA CLI를 전역 설치하세요.')
  if (!remote && !cli) throw Object.assign(new Error(missing), { cli: 'missing' })
  let closed = false, greeted = false, ready = false, write, shutdown
  const timer = setTimeout(() => fail(t('Could not connect to GUSTA. ', 'GUSTA에 연결하지 못했습니다. ') + help()), remote ? 45000 : timeout)
  timer.unref()
  function dispose() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    for (const item of subscriptions) item.dispose()
    shutdown?.()
  }
  // cli: 'missing' or 'outdated' when installing or updating the CLI is the way on.
  function fail(text, cli) {
    if (closed) return
    dispose()
    receive({ type: 'fatal', text, ...(cli ? { cli } : {}) })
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
    if (event.type === 'hello' && !greeted) {
      if (event.version !== 1) return fail(t('Unsupported protocol version. ', '지원하지 않는 연결 버전입니다. ') + help())
      if (olderCli(event.cli)) {
        const found = event.cli ? 'GUSTA CLI ' + event.cli : t('an older GUSTA CLI', '이전 버전의 GUSTA CLI')
        return fail(t(`This machine runs ${found}; this extension needs ${minimumCli} or later. Update it, then reconnect.`,
          `이 컴퓨터의 CLI는 ${found}입니다. 이 확장에는 ${minimumCli} 이상이 필요합니다. 업데이트한 뒤 다시 연결하세요.`) + (remote
          ? t(' If it stays old after updating, the install terminal names the older gusta on PATH and how to remove it.', ' 업데이트해도 그대로면 설치 터미널에 PATH에서 앞서는 이전 gusta와 지우는 명령이 나옵니다.') : ''), 'outdated')
      }
      greeted = true
      write(protocol.chatFrame({ type: 'open', cwd, provider, model, access, conversation, language: language?.value,
        accepts: ['choices', 'several', 'passed'] }))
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
    let launched = false, reading = false, exitCode, exited
    const ending = new Promise(resolve => { exited = resolve })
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
        // The shell's "command not found" (127) arrives with the end of the execution.
        if (!greeted) await Promise.race([ending, new Promise(resolve => setTimeout(resolve, 1000))])
        if (!greeted && exitCode === 127) return fail(missing, 'missing')
        ended()
      }),
      ...(window.onDidEndTerminalShellExecution ? [window.onDidEndTerminalShellExecution(({ terminal, exitCode: code }) => {
        if (terminal !== term) return
        exitCode = code
        exited()
      })] : []),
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
