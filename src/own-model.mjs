// The model in a tool's own setting, read without a model call. A resumed session stays on its last model, so a
// coordinator that goes back to automatic has to name this one. What was measured: docs/design-notes.md (Chat).
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { accountArguments } from './accounts.mjs'
import { providerEnvironment } from './agent-adapter.mjs'

const OWN_MODEL_TIMEOUT_MS = 15_000

const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, params })

// Per tool: the arguments, the first input and how to read one line of output. `read` returns the model, null when
// the tool gave none, or undefined to go on. agy is not here: resumed without a model it takes its own setting.
const READERS = {
  // The setting sources stay: the setting is what is asked for.
  claude: {
    args: ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--tools', ''],
    read: event => event.type === 'system' && event.subtype === 'init' ? event.model ?? null : undefined,
  },
  // The app-server drops requests that are open when its input ends, so the input stays open until the reply.
  codex: {
    args: ['app-server'],
    input: [
      request(1, 'initialize', { clientInfo: { name: 'gusta', version: '1' }, capabilities: {} }),
      { jsonrpc: '2.0', method: 'initialized' },
      request(2, 'config/read', { includeLayers: false }),
    ],
    read(event, send) {
      if (event.error && [1, 2, 3].includes(event.id)) return null
      if (event.id === 2) {
        const model = event.result?.config?.model
        if (model) return model
        send(request(3, 'model/list', {}))
      }
      if (event.id === 3) return event.result?.data?.find(entry => entry.isDefault)?.model ?? null
    },
  },
}

// It becomes an argument of the tool. A setting may hold more than a plain ID, such as a suffix in brackets.
const usable = model => typeof model === 'string' && /^[^\s\p{Cc}-][^\s\p{Cc}]{0,255}$/u.test(model) ? model : null

// `start(args, signal)` starts the tool as a turn of the conversation does: its folder, account and launcher. It
// resolves to { child, end }, and an aborted signal stops the process. null = the model could not be read in time.
export async function ownModel({ tool, start, signal, timeout = OWN_MODEL_TIMEOUT_MS }) {
  const reader = READERS[tool]
  if (!reader) return null
  signal.throwIfAborted()
  const done = new AbortController()
  const stop = AbortSignal.any([signal, done.signal])
  const stopped = new Promise(resolve => stop.addEventListener('abort', resolve, { once: true }))
  const timer = setTimeout(() => done.abort(), timeout)
  let found = null
  async function read() {
    const { child, end } = await start(reader.args, stop)
    try {
      child.stderr.resume()
      child.stdin.on('error', () => {})
      const send = message => child.stdin.write(JSON.stringify(message) + '\n')
      if (reader.input) reader.input.forEach(send)
      else child.stdin.end()
      for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
        let event
        try { event = JSON.parse(line) } catch { continue }
        const model = event && reader.read(event, send)
        if (model === undefined) continue
        found = usable(model)
        break
      }
    } finally {
      // The answer is all that is needed: the process does not have to finish.
      done.abort()
      end()
      // Unread output would keep the process from closing.
      child.stdout.resume()
    }
  }
  try {
    await Promise.race([read().catch(() => {}), stopped])
    signal.throwIfAborted()
    return found
  } finally {
    clearTimeout(timer)
    done.abort()
  }
}

// The own model of a tool as a session in `cwd` has it, for a screen: with the default account, and through the
// launcher of a hyper server if there is one. null = it could not be read.
export function ownSetting({ tool, cwd, env = process.env, launcher, spawn: launch = spawn, timeout }) {
  async function start(args, signal) {
    const stdio = { stdio: 'pipe', shell: false, windowsHide: true }
    const launched = await launcher?.prepare({ tool, args, cwd, values: {} })
    if (signal.aborted) launched?.release()
    signal.throwIfAborted()
    const child = launched
      ? launch(launched.command, launched.args, { env: launched.env, ...stdio })
      : launch(tool, [...accountArguments(tool), ...args], { cwd, env: providerEnvironment(tool, env), ...stdio })
    let timer
    const closed = new Promise(resolve => {
      // A tool that cannot start says so here. Its output then ends without a model.
      child.on('error', () => {})
      child.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    const cancel = () => {
      if (launched) return void launched.stop(closed)
      child.kill('SIGTERM')
      timer = setTimeout(() => child.kill('SIGKILL'), 1500)
      timer.unref()
    }
    signal.addEventListener('abort', cancel, { once: true })
    return { child, end() {
      signal.removeEventListener('abort', cancel)
      launched?.release()
    } }
  }
  return ownModel({ tool, start, signal: new AbortController().signal, timeout }).catch(() => null)
}
