import { randomUUID } from 'node:crypto'
import { constants, closeSync, ftruncateSync, openSync, unlinkSync, writeSync } from 'node:fs'
import { lstat, mkdtemp, open, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { settingSuggestion, turnProgress } from './chat-frames.mjs'
import { agentGuard } from './secret-guard.mjs'

export const planInstruction = 'For each multi-step request, publish a short user-facing plan before work and update it after each step and before long checks. Overwrite $GUSTA_CHAT_PROGRESS/plan.json with JSON {"steps":["first step","next step"],"completed":0}. Use 2–12 concise titles in the user’s language and the count of finished steps in order. No secrets, logs or commands. The folder changes each turn. Skip if unavailable or denied. Never request more access for progress.'
export const settingInstruction = 'If a GUSTA skill stops because this request needs a different `agents` policy or a wider `yammy-level`, overwrite $GUSTA_CHAT_PROGRESS/setting.json with JSON {"key":"agents"|"yammy-level","value":"<policy text or level>","why":"<one short line in the user\'s language>"} and say in one line that Chat shows a card to change it. Change a setting only when the user asks. Skip if unavailable.'

// One bounded read. A writer may be halfway through replacing the contents.
const limit = 8192
async function read(file) {
  let handle
  try {
    if (!(await lstat(file)).isFile()) return
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) return
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(limit + 1), 0, limit + 1, 0)
    if (bytesRead <= limit) return JSON.parse(buffer.toString('utf8', 0, bytesRead))
  } catch { /* Missing or incomplete. */ }
  finally { await handle?.close().catch(() => {}) }
}

// A turn has its own private directory on the project machine. Only the
// coordinator writes plan.json and setting.json. Simultaneous checks each own one other file.
export async function watchTurn({ root, env, signal, notify, interval = 1000 }) {
  const guard = await agentGuard(root, env)
  const directory = await mkdtemp(path.join(tmpdir(), 'gusta-turn-'))
  let closed = false, pending, last = turnProgress()
  async function poll() {
    const entries = await readdir(directory)
    const next = { plan: last.plan }
    if (entries.includes('plan.json')) {
      const plan = turnProgress({ plan: await read(path.join(directory, 'plan.json')) }).plan
      if (plan) {
        try { guard(plan.steps.join('\n')); next.plan = plan } catch { /* Never forward a held secret. */ }
      }
    }
    if (entries.includes('setting.json')) {
      const setting = settingSuggestion(await read(path.join(directory, 'setting.json')))
      if (setting) {
        try { guard(setting.why); next.setting = setting } catch { /* Never forward a held secret. */ }
      }
    }
    for (const name of entries.filter(n => /^(work|check)-[a-f0-9-]{36}\.json$/.test(n)).slice(0, 32)) {
      const kind = name.split('-')[0]
      const item = turnProgress({ [kind]: await read(path.join(directory, name)) })[kind]
      if (item && (!next[kind] || item.elapsed > next[kind].elapsed)) next[kind] = item
    }
    const snapshot = turnProgress(next)
    if (closed || signal.aborted || JSON.stringify(snapshot) === JSON.stringify(last)) return
    last = snapshot
    notify(snapshot)
  }
  const refresh = () => pending ??= poll().catch(() => {}).finally(() => { pending = null })
  const timer = setInterval(refresh, interval)
  timer.unref()
  return {
    directory, refresh,
    async close() {
      clearInterval(timer)
      closed = true
      await pending
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    },
  }
}

// A reporter cannot create a directory or follow a file supplied by a project.
// Use its original descriptor throughout. Progress failures never fail the job.
export function turnReporter(kind, env = process.env) {
  const directory = env.GUSTA_CHAT_PROGRESS
  if (!directory || !path.isAbsolute(directory) || !/^gusta-turn-[\w-]+$/.test(path.basename(directory))) return
  const file = path.join(directory, kind + '-' + randomUUID() + '.json')
  let fd
  try { fd = openSync(file, 'wx', 0o600) } catch { return }
  return {
    update(data) {
      try {
        const bytes = Buffer.from(JSON.stringify(data))
        writeSync(fd, bytes, 0, bytes.length, 0)
        ftruncateSync(fd, bytes.length)
      } catch {}
    },
    close() {
      try { closeSync(fd) } catch {}
      try { unlinkSync(file) } catch {}
    },
  }
}

export function checkProgress(env, index = 1, total = 1) {
  const reporter = turnReporter('check', env)
  if (!reporter) return
  const started = Date.now()
  let last = started, bytes = 0
  function update() {
    const now = Date.now()
    reporter.update({ tier: env.GUSTA_TIER, index, total, bytes, elapsed: now - started, quiet: now - last })
  }
  update()
  const timer = setInterval(update, 5000)
  timer.unref()
  return {
    output(size) {
      last = Date.now()
      bytes += size
      if (bytes === size) update()
    },
    close() { clearInterval(timer); reporter.close() },
  }
}
