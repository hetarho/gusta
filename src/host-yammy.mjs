// The interval of Yammy as a timer (ARCH-43, ARCH-50): once a move is over and then every YAMMY_TIMER.checkMs, the server
// asks the core whether a run of each project is due and starts it as Yammy now does, with no text. A check calls no model.
import { projectAccess } from './host-users.mjs'
import { vibeYammyRun } from './yammy-run.mjs'

export const YAMMY_TIMER = { checkMs: 10 * 60 * 1000 }

// `deps.yammyTimer`: `due(options)` in place of the core's run-due, and `timers`. A project's user runs the core there (ARCH-18).
export function create({ env, services, log = () => {}, clock = Date.now, deps: injected }) {
  const given = injected?.yammyTimer ?? {}
  const timers = given.timers ?? { set: (run, ms) => setInterval(run, ms), clear: clearInterval }
  const checks = new Map() // project id → its check that is under way
  const said = new Map() // project id → the line logged last, so that a state that stays gives one line
  let timer, stopped = false

  async function due(root) {
    const options = { step: 'run-due', targetRoot: root }
    if (given.due) return given.due(options)
    const users = await (injected?.projectAccess ?? projectAccess)({ env })
    return users ? users.invoke('./yammy-run.mjs', 'vibeYammyRun', options) : vibeYammyRun(options)
  }

  function say(id, line) {
    if (said.get(id) !== line) log(`${line}\n`)
    said.set(id, line)
  }
  const putOff = (id, reason) => say(id, `The Yammy run at the interval is put off in project ${id}: ${reason}.`)
  // A move that is told of starts nothing: the next server checks again.
  const idle = () => stopped || Boolean(services.owner?.paused?.())

  async function ask({ id, root }) {
    if (idle()) return
    try {
      const found = await due(root)
      if (idle()) return
      // Past its time and not due: something is in the way.
      if (!found.due) return found.dueAt && Date.parse(found.dueAt) <= clock() ? putOff(id, found.reason) : void said.delete(id)
      await services.yammy.start(id, {}, { interval: true })
      said.delete(id)
    } catch (error) {
      // A held room, or what changed since the question. Any other message stays out of the log, which is not the project user's.
      if (error.statusCode === 409) putOff(id, error.data?.reason)
      else say(id, `The Yammy run at the interval did not start in project ${id}. The next check tries again.`)
    }
  }

  // One check of a project at a time, and none waits for another project's.
  function check(project, after) {
    if (!checks.has(project.id)) checks.set(project.id, Promise.resolve(after).then(() => ask(project)).finally(() => checks.delete(project.id)))
    return checks.get(project.id)
  }

  async function pass(tries) {
    try {
      const projects = await services.projects.list()
      await Promise.all(projects.map(project => check(project, tries?.get(project.id))))
    } catch { log('The interval of Yammy was not checked.\n') }
  }

  return {
    // The first check, and the timer for the later ones. `tries`: project id → the update of its GUSTA that its first check
    // follows (WEB-46). Resolves when that check of every project has ended.
    async begin(tries) {
      if (stopped || timer) return
      timer = timers.set(() => pass(), YAMMY_TIMER.checkMs)
      timer?.unref?.()
      await pass(tries)
    },
    dispose() {
      stopped = true
      if (timer) timers.clear(timer)
    },
  }
}
