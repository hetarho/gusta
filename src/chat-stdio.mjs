import { chatFrame, chatDecoder } from './chat-frames.mjs'
import { checkChatFolder, editorChat } from './editor-chat.mjs'
import { getPackageInfo } from './package-info.mjs'

// Both local pipes and the dedicated remote PTY run the same session. Never
// print a prompt, model diagnostics or application data outside framed output.
export async function serveChat({ input = process.stdin, output = process.stdout, cwd = process.cwd(), env = process.env } = {}) {
  let session, opening = false, closed = false
  const send = message => { if (!closed) output.write(chatFrame(message) + '\n') }
  function close() {
    if (closed) return
    closed = true
    session?.dispose()
    if (input.isTTY) input.setRawMode(false)
    input.pause()
    input.unref?.()
    input.off('data', data)
    input.off('end', close)
    input.off('close', close)
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.off(signal, close)
  }
  function fail(error) {
    send({ type: 'fatal', text: error.message.slice(0, 1000) })
    close()
  }
  async function handle(message) {
    if (closed) return
    if (message.type === 'close') return close()
    if (session) return session.receive(message)
    if (opening || message.type !== 'open') return
    opening = true
    await checkChatFolder(message.cwd, cwd)
    await (await import('./project-registry.mjs')).registerProject({ targetRoot: cwd, optional: true, mark: false })
    session = await editorChat({ targetRoot: cwd, env, emit: send, provider: message.provider, model: message.model, access: message.access,
      language: message.language, conversation: message.conversation, accepts: message.accepts })
    if (closed) session.dispose()
  }
  const decode = chatDecoder(message => { handle(message).catch(fail) })
  function data(chunk) {
    try {
      const text = chunk.toString()
      if (text.includes('\x03') || text.includes('\x04')) return close()
      decode(text)
    } catch (error) { fail(error) }
  }
  if (input.isTTY) input.setRawMode(true)
  input.on('data', data).once('end', close).once('close', close)
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.once(signal, close)
  // cli: the editor offers an update before opening when this release is older than it needs.
  send({ type: 'hello', version: 1, cli: (await getPackageInfo()).version })
}
