import { spawn } from 'node:child_process'

// ARCH-34: how long a probe that was told to end may take before it is killed.
export const PROBE_KILL_GRACE_MS = 2000

// Runs a tool to ask it something (version, model list, sign-in state) and never leaves it behind.
// Resolves { stdout, stderr } like a promisified execFile and rejects with the same error fields
// (code, signal, killed, stdout, stderr); `.child` is the process. It settles after the child is gone.
export function runProbe(command, args = [], { timeoutMs, maxBuffer = 1024 * 1024, cwd, env } = {}) {
  let child
  const result = new Promise((resolve, reject) => {
    child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const output = { stdout: '', stderr: '' }
    let size = 0, ended = null, limit, forced, spawnError
    // The signal that can be ignored first, the one that cannot when the child is still there.
    const end = (reason) => {
      if (ended) return
      ended = reason
      child.kill('SIGTERM')
      forced = setTimeout(() => child.kill('SIGKILL'), PROBE_KILL_GRACE_MS)
    }
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8')
      child[name].on('data', (chunk) => {
        if (ended) return
        size += Buffer.byteLength(chunk)
        if (size > maxBuffer) return end('ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        output[name] += chunk
      })
    }
    child.stdin.on('error', () => {})
    if (timeoutMs > 0) limit = setTimeout(() => end('timeout'), timeoutMs)
    child.on('error', (error) => { spawnError ??= error })
    // A cut probe's output is not waited for: something else may still hold its pipes.
    child.on('exit', () => { if (ended) { child.stdout.destroy(); child.stderr.destroy() } })
    child.on('close', (code, signal) => {
      clearTimeout(limit)
      clearTimeout(forced)
      if (!ended && !spawnError && code === 0) return resolve(output)
      const error = spawnError ?? new Error(`Probe failed: ${command} ${args.join(' ')}`)
      if (!spawnError) Object.assign(error, { code: ended && ended !== 'timeout' ? ended : code, signal })
      reject(Object.assign(error, { killed: Boolean(ended), cmd: [command, ...args].join(' '), ...output }))
    })
  })
  return Object.assign(result, { child })
}
