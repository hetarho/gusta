import { randomUUID } from 'node:crypto'
import { constants, closeSync, ftruncateSync, openSync, unlinkSync, writeSync } from 'node:fs'
import { lstat, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PLAN_STEPS, STEP_TASKS, settingSuggestion, turnProgress, validStepTitle, validTask } from './chat-frames.mjs'
import { conversationGuard } from './secret-guard.mjs'
import { SESSION_TAG } from './spec-format.mjs'

// `cli`: the path of the bundled CLI, named as the coordinator's other commands name it.
export const planInstruction = cli => `For each multi-step request, give the user-facing plan before work: run node ${JSON.stringify(cli)} vibe turn-plan --step '<title>=T001,T002' --step '<title>', once per step, 2–12 in order, with concise titles in the user's language. Every task you delegate belongs to a step: name its ID after =. The CLI finishes such a step when its tasks are integrated. Finish a step without tasks by the same command with --finish <number from 1> alone, after all before it and before you go on. Preparing, reporting and other short work is no step of its own. Give the whole plan again when tasks become known or change; then finish again. Each turn starts without a plan. No secrets, logs or commands in titles. Skip if unavailable or denied. Never request more access for progress.`
export const settingInstruction = 'If a GUSTA skill stops because this request needs a different `agents` policy or a wider `yammy-level`, overwrite $GUSTA_CHAT_PROGRESS/setting.json with JSON {"key":"agents"|"yammy-level","value":"<policy text or level>","why":"<one short line in the user\'s language>"} and say in one line that Chat shows a card to change it. Change a setting only when the user asks. Skip if unavailable.'

// One bounded read. A writer may be halfway through replacing the contents.
export const TURN_FILE_LIMIT = 8192
export async function readTurnFile(file) {
  const limit = TURN_FILE_LIMIT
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

// What a turn started: its Yammy run (yammy.json) and detached work runs (runs.json).
const workLimit = 20
const validTag = tag => typeof tag === 'string' && SESSION_TAG.test(tag)
const validWork = name => typeof name === 'string' && name.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
const worksOf = value => Array.isArray(value?.works) && value.works.length <= workLimit && value.works.every(validWork)
  ? [...new Set(value.works)] : undefined

// The plan as `vibe turn-plan` writes it (src/turn-plan.mjs): the titles, the tasks of each step, the steps
// without tasks that the coordinator finished and the tasks that were integrated when the plan was given.
export const PLAN_FILE = 'turn-plan.json'
export function planRecord(value) {
  const { steps, tasks, finished, integrated } = value ?? {}
  if (!Array.isArray(steps) || !steps.length || steps.length > PLAN_STEPS || !steps.every(validStepTitle)) return null
  if (!Array.isArray(tasks) || tasks.length !== steps.length ||
      !tasks.every(list => Array.isArray(list) && list.length <= STEP_TASKS && list.every(validTask))) return null
  if (!Array.isArray(finished) || !finished.every(n => Number.isSafeInteger(n) && n >= 1 && n <= steps.length)) return null
  if (!Array.isArray(integrated) || !integrated.every(validTask)) return null
  return { steps, tasks, finished, integrated }
}

// `reported`: the tasks the delegated commands of this turn integrated. `completed` is the first step that is not finished.
export function planSnapshot({ steps, tasks, finished, integrated }, reported = new Set()) {
  const closed = id => integrated.includes(id) || reported.has(id)
  const open = tasks.findIndex((list, index) => list.length ? !list.every(closed) : !finished.includes(index + 1))
  const completed = open < 0 ? steps.length : open
  return { steps, completed, tasks: tasks.map(list => list.length), done: tasks[completed]?.filter(closed).length ?? 0 }
}

// Adds what the delegated commands of the turn have integrated so far (`reportIntegrated`).
export async function readIntegrated(directory, entries, into = new Set()) {
  for (const name of entries.filter(n => /^integrated-[a-f0-9-]{36}\.json$/.test(n))) {
    const value = await readTurnFile(path.join(directory, name))
    for (const id of Array.isArray(value?.tasks) ? value.tasks : []) if (validTask(id)) into.add(id)
  }
  return into
}

// A turn has its own private directory on the project machine. The coordinator writes setting.json,
// its CLI commands turn-plan.json, yammy.json and runs.json. Simultaneous checks, loops and work runs each own one other file.
// `guarded()`: see conversationGuard in src/secret-guard.mjs.
// `launcher` starts the coordinator as another user, who gets the directory for the turn.
export async function watchTurn({ root, project = root, guarded, env, signal, notify, launcher, interval = 1000 }) {
  const guard = await conversationGuard({ root, project, guarded, env })
  const directory = await mkdtemp(path.join(tmpdir(), 'gusta-turn-'))
  const discard = async () => {
    await launcher?.take(directory)
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
  try { await launcher?.give(directory) } catch (error) { await discard(); throw error }
  let closed = false, pending, last = turnProgress()
  // Kept between polls: a file that cannot be read for a moment takes no finished step back.
  const integrated = new Set()
  async function poll() {
    const entries = await readdir(directory)
    const next = { plan: last.plan }
    let yammy = last.yammy
    if (entries.includes('yammy.json')) {
      const tag = (await readTurnFile(path.join(directory, 'yammy.json')))?.tag
      if (validTag(tag)) {
        const works = (entries.includes('runs.json') ? worksOf(await readTurnFile(path.join(directory, 'runs.json'))) : undefined) ??
          (yammy?.tag === tag ? yammy.works : [])
        try {
          guard([tag, ...works].join('\n'))
          yammy = { tag, works }
        } catch { /* Never forward a held secret. */ }
      }
    }
    await readIntegrated(directory, entries, integrated)
    if (entries.includes(PLAN_FILE)) {
      const record = planRecord(await readTurnFile(path.join(directory, PLAN_FILE)))
      const plan = record && turnProgress({ plan: planSnapshot(record, integrated) }).plan
      if (plan) {
        try { guard(plan.steps.join('\n')); next.plan = plan } catch { /* Never forward a held secret. */ }
      }
    }
    if (entries.includes('setting.json')) {
      const setting = settingSuggestion(await readTurnFile(path.join(directory, 'setting.json')))
      if (setting) {
        try { guard(setting.value + '\n' + setting.why); next.setting = setting } catch { /* Never forward a held secret. */ }
      }
    }
    const delegated = []
    for (const name of entries.filter(n => /^(work|check|loop)-[a-f0-9-]{36}\.json$/.test(n)).sort().slice(0, 32)) {
      const kind = name.split('-')[0], data = await readTurnFile(path.join(directory, name))
      // A loop writes its one running task. A work run lists its attempts beside its totals.
      if (kind === 'loop') { delegated.push(data); continue }
      if (kind === 'work' && Array.isArray(data?.delegated)) delegated.push(...data.delegated)
      const item = turnProgress({ [kind]: data })[kind]
      if (item && (!next[kind] || item.elapsed > next[kind].elapsed)) next[kind] = item
    }
    const running = turnProgress({ delegated }).delegated.sort((a, b) => a.task.localeCompare(b.task, 'en', { numeric: true }))
    try { guard(running.map(entry => entry.task + ' ' + entry.phase).join('\n')); next.delegated = running } catch { /* Never forward a held secret. */ }
    const snapshot = { ...turnProgress(next), ...(yammy ? { yammy } : {}) }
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
      await discard()
    },
  }
}

// The directory itself is closed to others. Its group is the server's when the two run as different users.
const REPORT_MODE = 0o640

export function turnDirectory(env) {
  const directory = env.GUSTA_CHAT_PROGRESS
  if (directory && path.isAbsolute(directory) && /^gusta-turn-[\w-]+$/.test(path.basename(directory))) return directory
}

// Only the coordinator's own commands tell the turn what it runs. A delegated session has the folder for its
// checks alone: a loop or work run below it is a fixture of the tests it runs, with task IDs of its own.
const ownDirectory = env => env.GUSTA_CHAT_TASK ? undefined : turnDirectory(env)

// A reporter cannot create a directory or follow a file supplied by a project.
// Use its original descriptor throughout. Progress failures never fail the job.
export function turnReporter(kind, env = process.env) {
  const directory = kind === 'check' ? turnDirectory(env) : ownDirectory(env)
  if (!directory) return
  const file = path.join(directory, kind + '-' + randomUUID() + '.json')
  let fd
  try { fd = openSync(file, 'wx', REPORT_MODE) } catch { return }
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

// These files outlive the command that writes them. The rename replaces the name and never follows it.
export async function keep(directory, name, value) {
  const draft = path.join(directory, randomUUID() + '.tmp')
  try {
    await writeFile(draft, JSON.stringify(value), { flag: 'wx', mode: REPORT_MODE })
    await rename(draft, path.join(directory, name))
    return true
  } catch {
    await rm(draft, { force: true }).catch(() => {})
    return false
  }
}

export async function reportYammy(tag, env = process.env) {
  const directory = ownDirectory(env)
  if (directory && validTag(tag)) await keep(directory, 'yammy.json', { tag })
}

// The newest names stay when a turn detaches more runs than the file holds.
export async function reportWorkRun(name, env = process.env) {
  const directory = ownDirectory(env)
  if (!directory || !validWork(name)) return
  const works = worksOf(await readTurnFile(path.join(directory, 'runs.json'))) ?? []
  await keep(directory, 'runs.json', { works: [...works.filter(work => work !== name), name].slice(-workLimit) })
}

// The tasks a delegated command integrated, for the plan of the turn. Each process has a file of its
// own and leaves it, so commands that write at once lose none: a reader takes the union.
const integratedName = 'integrated-' + randomUUID() + '.json'
const integratedLimit = PLAN_STEPS * STEP_TASKS // as many as a plan can name
let integrating

export function reportIntegrated(task, env = process.env) {
  const directory = ownDirectory(env)
  if (!directory || !validTask(task)) return
  return integrating = Promise.resolve(integrating).then(async () => {
    const value = await readTurnFile(path.join(directory, integratedName))
    const tasks = Array.isArray(value?.tasks) ? value.tasks.filter(id => validTask(id) && id !== task) : []
    await keep(directory, integratedName, { tasks: [...tasks, task].slice(-integratedLimit) })
  })
}

// The running task of one delegated command, written at each change of phase. `tasks` are the
// open tasks of its scope; a finished task stays counted after it leaves them.
export function delegatedReporter(kind, env) {
  const finished = new Set(), all = new Set()
  let reporter, opened = false
  return {
    finish(task) { finished.add(task); all.add(task) },
    tell(task, phase, tasks = []) {
      for (const id of tasks) all.add(id)
      if (!task) return
      all.add(task)
      if (!opened) { opened = true; reporter = turnReporter(kind, env) }
      reporter?.update({ task, phase, completed: finished.size, total: all.size })
    },
    close() { reporter?.close(); reporter = undefined; opened = true },
  }
}

// A session of delegated work has its task in GUSTA_CHAT_TASK. The coordinator's own turn has none.
export function checkProgress(env, index = 1, total = 1) {
  const reporter = turnReporter('check', env)
  if (!reporter) return
  const task = env.GUSTA_CHAT_TASK ?? process.env.GUSTA_CHAT_TASK
  const started = Date.now()
  let last = started, bytes = 0
  function update() {
    const now = Date.now()
    reporter.update({ tier: env.GUSTA_TIER, index, total, bytes, elapsed: now - started, quiet: now - last, ...(task ? { task } : {}) })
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
