// The talk of a Yammy run under the always-on server (ARCH-50, ARCH-51, WEB-64). A route or `/gusta-yammy` starts a run, which
// makes one proposal after another, each in a conversation of its own. One loop for each proposal gives the planning agent's
// message to the coordinator and the coordinator's answer to the planning agent, until the proposal ends, and then asks the
// owner once. `advance` then opens the conversation of the next one, until the run ends.
// A step of an omakase project (ARCH-59) is one proposal of the same loop: `propose` gives its end to src/web-omakase.mjs in
// place of the owner.
// The run file (src/yammy-run.mjs) says how far the run is and the saved history who wrote what, so a restart goes on from
// both. What stands here in memory is only what the devices are shown.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { typedText } from './chat.mjs'
import { openConversation, PLANNER, SERVER } from './conversations.mjs'
import { MESSAGE_LIMIT } from './editor-chat.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { projectLauncher } from './host-launch.mjs'
import { projectAccess } from './host-users.mjs'
import { nextOmakase, omakaseLanguage, readOmakase } from './omakase.mjs'
import { LIMIT_KINDS, limitsRuntime } from './provider-limits.mjs'
import { YAMMY_LEVELS } from './providers.mjs'
import { readSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { CONTRACT, topicAddress } from './web-contract.mjs'
import { isHeld, oneLine } from './web-kit.mjs'
import { runnerHealth, workRun } from './work-runner.mjs'
import { readRuntime, runtimeRoot } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'
import { startsRun, yammyCommand } from './yammy-command.mjs'
import { changeYammyRun, nextRefusal, proposalsOf, readYammyRun, short, startRefusal, vibeYammyRun, workingRuns } from './yammy-run.mjs'

// lookMs: how often a loop asks whether the conversation rests. readMs: how often it reads the run file meanwhile, which a
// command can change. waitMs: before a restart or while a proposal is taken back. heldMs: while the room is held. halts: how
// often the end of a turn is asked for. tries: failures in a row before a loop gives up. answerBytes: what the planning
// agent gets of an answer.
export const YAMMY = { lookMs: 250, readMs: 60_000, waitMs: 5000, heldMs: 30_000, halts: 240, tries: 8, answerBytes: 60_000, stopMs: 10_000 }
// What a step answers beside a time: the loop ends, or the room is held and waits for its update.
const END = null, HELD = 'held'
const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const placeOf = id => `room:${id}`
// Whether two texts are the same line of the server: the history takes control characters and spaces out of what it was given.
const bare = text => String(text ?? '').replace(/[^\p{L}\p{N}]+/gu, '')
const same = (one, other) => bare(one) === bare(other) && (bare(one) !== '' || String(one).trim() === String(other).trim())

const runsOf = state => [state.run, ...state.earlier].filter(Boolean)
// A proposal as the devices see it. The request of a complete one is still written until it is told.
const proposalOf = ({ id, conversation, number, title, state, told, takenAt, closed, refused }) => ({ id, conversation, number, title: title ?? null,
  state: takenAt ? 'taken' : state === 'working' || state === 'complete' && !told ? 'working' : state !== 'complete' || closed || refused ? 'stopped' : 'waiting' })
// Whether the run of a proposal that ended works on: its next one works already or can begin.
const worksOn = (state, { series }, at) => Boolean(series) && state.series?.id === series && state.series.state === 'working' &&
  (workingRuns(state).length > 0 || !nextRefusal(state, at))

// What the sheet of an earlier client sends in place of the route.
const SHEET = /^(\d+(?:\.\d+)?)h level:([a-z]+)(?:\s*\n([^]*))?$/

// The work runs that sessions of the conversation started, with those of `known`.
async function worksOf(root, conversation, known) {
  const { groups } = await readRuntime(runtimeRoot(await inspectWorkspace({ targetRoot: root })))
  return Object.values(groups).filter(group => group.conversation === conversation || known.includes(group.id))
}
// They are told to stop. Runs as the project user where there is one. A run that ended is none to stop.
export async function endWorks(root, conversation, known = []) {
  const works = (await worksOf(root, conversation, known)).filter(group => group.runner && runnerHealth(group.runner) === 'running').map(({ id }) => id)
  for (const work of works) await workRun({ targetRoot: root, work, stop: true }).catch(error => process.emitWarning(`The work run ${work} was not stopped: ${error.message}`))
  return works
}

// The branches of those work runs that hold commits of their own. Runs as the project user where there is one.
export async function workBranches(root, conversation, known = []) {
  const found = []
  for (const { branch, baseCommit, status } of await worksOf(root, conversation, known)) {
    if (!branch || !baseCommit || status === 'pruned') continue
    // null: the branch is gone.
    const ahead = await git(root, ['rev-list', '--count', `${baseCommit}..refs/heads/${branch}`, '--'], [128])
    if (Number(ahead) > 0) found.push(branch)
  }
  return found
}

// One message of the planning agent: `gusta vibe yammy run-next`.
export const askPlanner = ({ root, id, ...rest }) => askCore({ root, args: ['vibe', 'yammy', 'run-next', '--target', root, '--id', id, '--json'], ...rest })

// A command of the core that runs a session, in a process of its own, as the project user where there is one. Resolves to its
// receipt. `signal` kills it with the session it started, before it can record that as a failure.
export async function askCore({ root, args, launcher, env, signal }) {
  const { GUSTA_ORCHESTRATOR, GUSTA_VIBE_UNIT, GUSTA_ROLE, ...own } = env
  const start = launcher ? await launcher.prepareCli({ args, cwd: root }) : { command: process.execPath, args: [CLI, ...args], env: own }
  if (signal.aborted) return void start.release?.()
  const child = spawn(start.command, start.args, { cwd: launcher ? undefined : root, env: start.env, stdio: ['ignore', 'pipe', 'pipe'], detached: !launcher })
  let output = '', errors = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-2000) })
  const ended = new Promise(resolve => child.on('close', resolve).on('error', error => { errors ||= error.message; resolve() }))
  const kill = () => {
    if (launcher) return void start.stop(ended)
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* It has ended. */ }
  }
  signal.addEventListener('abort', kill, { once: true })
  if (signal.aborted) kill()
  try { await ended } finally {
    signal.removeEventListener('abort', kill)
    start.release?.()
  }
  let receipt
  try { receipt = JSON.parse(output) } catch { /* It broke before it could write one. */ }
  if (!receipt || receipt.error) throw new Error(receipt?.error || errors.trim() || 'The session gave no answer.')
  return receipt
}

export function create(context) {
  const { env, journal, services, deps = {}, clock = Date.now } = context
  const { rooms, conversations } = services
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const launcherOf = users => projectLauncher({ users, env: { ...env, ...underBothNames({ [ENV.mark]: '1' }) }, shared: deps.sharedSignIns })
  const planner = deps.askPlanner ?? askPlanner
  const words = async () => translator(await readUiLanguage())
  // Proposal id → the proposal whose loop works: { project, id, series, conversation, startedAt, deadline, step, focus, ... }. `shown`: the
  // devices see it as working. `waits`: its room is held (WEB-46). `stopped`: the owner pressed Stop. `gone`: the loop has nothing to do there any more.
  const entries = new Map()
  // Project id → its newest run with several proposals, as the run file was last read: { project, runtime, id, deadline, focus,
  // works, proposals }, see `proposalOf`. `going`: the step to its next proposal while that is under way. `writes`: counts the
  // changes, so that a reading that began before one does not undo it.
  const runs = new Map()
  // The projects where a start is under way.
  const starting = new Set()
  // The conversations whose request waits for the owner, and whether the tab of each marked conversation is open.
  const asking = new Set(), tabs = new Map()
  const loops = new Set()
  let disposed = false

  const paused = () => Boolean(services.owner?.paused?.())
  // `work` is an exported function of `module`, which runs as the project user where there is one (ARCH-18).
  async function call(work, module, ...args) {
    const users = await access()
    return users ? users.invoke(module, work.name, ...args) : work(...args)
  }
  const runtimeOf = project => call(limitsRuntime, './provider-limits.mjs', project.root)
  async function read({ project, runtime }) {
    const run = runs.get(project.id), writes = run?.writes
    const state = await call(readYammyRun, './yammy-run.mjs', runtime)
    if (run && run.writes === writes) keep(run, state)
    return state
  }
  function keep(run, state) {
    const mine = state.series?.id === run.id
    run.works = mine && state.series.state === 'working'
    if (!mine) return
    const all = runsOf(state)
    run.proposals = proposalsOf(state).map(({ id }) => proposalOf(all.find(run => run.id === id)))
    for (const proposal of run.proposals) hide(proposal)
  }
  function hide({ id, state }) {
    const entry = entries.get(id)
    if (entry && state !== 'working') entry.shown = false
  }
  // The record of a proposal after a change.
  function put(project, record) {
    const run = runs.get(project), proposal = proposalOf(record)
    hide(proposal)
    if (!run || record.series !== run.id) return
    run.writes++
    const at = run.proposals.findIndex(({ id }) => id === record.id)
    run.proposals.splice(at < 0 ? run.proposals.length : at, 1, proposal)
  }
  async function change({ project, runtime, id }, step, input = {}) {
    const result = await call(changeYammyRun, './yammy-run.mjs', runtime, step, { id, ...input })
    if (result.run) put(project.id, result.run)
    return result
  }
  const find = (project, conversation) => [...entries.values()].findLast(entry => entry.project.id === project && (!conversation || entry.conversation === conversation))
  const changed = entry => rooms.yammyChanged(entry.project.id, entry.conversation).catch(error => {
    if (error.statusCode !== 404) process.emitWarning(`A Yammy run is not shown: ${error.message}`)
  })
  const lastOf = ({ project, proposals }) => ({ project, conversation: proposals.at(-1).conversation })

  // The working run of a project, or null: { conversation, deadline, step, focus, proposals }. Between two proposals its step
  // is `next`. Two runs of a file of the version before stand in it as two proposals.
  function now(project) {
    const live = [...entries.values()].filter(entry => entry.project.id === project && entry.shown).sort((one, other) => one.startedAt.localeCompare(other.startedAt))
    const newest = live.at(-1), run = runs.get(project)
    const between = run?.works && Date.parse(run.deadline) > clock() && !run.proposals.some(({ state }) => state === 'working')
    const mine = Boolean(run) && (between || newest?.series === run.id)
    if (!mine && !newest) return null
    const { deadline, focus } = mine ? run : newest
    const proposals = mine ? run.proposals.map(({ conversation, number, title, state }) => ({ conversation, number, title, state }))
      : live.map(({ conversation }, index) => ({ conversation, number: index + 1, title: null, state: 'working' }))
    return { conversation: proposals.at(-1).conversation, deadline, step: newest?.step ?? 'next', focus, proposals }
  }

  // Tells the devices when something they see has changed.
  async function show(entry, fields = {}) {
    Object.assign(entry, fields)
    const seen = JSON.stringify([now(entry.project.id), entry.shown, entry.waits])
    if (entry.seen === seen) return
    entry.seen = seen
    await changed(entry)
  }

  function sleep(entry, ms) {
    return new Promise(resolve => {
      const timer = setTimeout(done, Math.max(0, ms))
      timer.unref?.()
      function done() {
        clearTimeout(timer)
        entry.wake = null
        resolve()
      }
      entry.wake = done
    })
  }
  // The loop reads the run again now.
  function wake(entry) {
    entry.woken = true
    entry.wake?.()
  }
  const left = entry => Date.parse(entry.deadline) - clock()

  // Waits until nothing answers in the conversation. False: the run is to be read again first. `until` in ms.
  async function rest(entry, until = Infinity) {
    const end = Math.min(clock() + YAMMY.readMs, until)
    entry.woken = false
    while (!rooms.rests(entry.project.id, entry.conversation)) {
      if (disposed || entry.gone || entry.woken || clock() >= end) return false
      if (entry.look) await look(entry, await read(entry))
      await sleep(entry, YAMMY.lookMs)
    }
    return true
  }

  // The sketches and showcases of the run: those its conversation opened or whose planning it holds. null: not readable.
  async function topicsOf({ project, conversation }, state) {
    const held = new Set(state.topics.filter(topic => topic.conversation === conversation).map(({ slug }) => slug))
    const mine = topic => topic.conversation === conversation || held.has(topic.slug)
    try {
      const { sketch, showcase } = await services.exhibits.exhibits(project.id)
      const unsaved = (sketch.unsaved ?? []).map(topic => ({ ...topic, title: topic.slug, options: [] }))
      return { sketch: [...sketch.waiting, ...unsaved].filter(mine), showcase: showcase.waiting.filter(mine) }
    } catch { return null }
  }

  // The step the run is at, for its band.
  async function look(entry, state) {
    entry.look = false
    const run = runsOf(state).find(({ id }) => id === entry.id)
    if (run?.state !== 'working') return
    if (!run.talk?.length) return show(entry, { step: 'looking' })
    const topics = await topicsOf(entry, state)
    if (!topics) return
    // The pick of a wireframe is the go for the showcase.
    const picked = run.next?.pick?.kind === 'sketch' || state.picks.some(({ kind, slug }) => kind === 'sketch' && topics.sketch.some(topic => topic.slug === slug))
    await show(entry, { step: topics.showcase.length || picked ? 'showcase' : topics.sketch.length ? 'sketching' : 'planning' })
  }

  const framesOf = ({ project, conversation }) => journal.since(0, [placeOf(project.id)]).filter(event => event.kind === 'frame' && event.conversation === conversation).map(({ data }) => data)
  const history = async ({ project, conversation }) =>
    await (await (deps.openConversation ?? openConversation)(project.root, conversation, { keepId: true })).read(conversation) ?? { turns: [] }
  // Whether the message with this id has reached the coordinator already. A server that ended between the delivery and its
  // record does not know it otherwise. Never by its text: two messages can say the same.
  const isOut = async (entry, id) => framesOf(entry).some(({ type, message }) => type === 'start' && message === id) || (await history(entry)).turns.some(({ message }) => message === id)
  // The same for a line of the server.
  const wasTold = async (entry, text) => framesOf(entry).some(frame => frame.type === 'notice' && same(frame.text, text)) ||
    (await history(entry)).turns.some(turn => (turn.told ?? []).some(line => same(line, text)))

  // What the coordinator answered to the message with this id: { text }, { stopped } by the owner, or { failed, kind }. `cut`: a
  // restart ended the turn for good, and `text` says so. `planned`: what was answered before the server's message that began
  // the building in a new session (ARCH-75). The rest is then of that turn, which is found by its author: one that failed is
  // kept without the id of its message.
  async function answerTo(entry, id) {
    const { turns } = await history(entry), from = turns.findLastIndex(({ message }) => message === id)
    const since = from < 0 ? [] : turns.slice(from), build = since.findIndex(({ parts }, index) => index && parts?.[0].authors?.[0] === SERVER)
    const mine = build > 0 ? since.slice(build) : since, last = mine.at(-1)
    const answers = list => cut(list.map(({ answer }) => answer).filter(Boolean).join('\n\n'))
    const planned = build > 0 ? answers(since.slice(0, build)) : ''
    if (last?.answer) return { planned, text: answers(mine) }
    if (last?.ended === 'cut') return { planned, cut: true, text: `(A restart of the server cut this turn, so it has no whole answer.)${last.written ? `\n\n${cut(last.written)}` : ''}` }
    const frame = framesOf(entry).findLast(({ type }) => ['answer', 'fatal'].includes(type))
    if (last?.ended === 'stopped' || frame?.stopped) return { stopped: true }
    return { planned, failed: frame?.text || 'The session of the conversation ended without an answer.', kind: frame?.failure?.kind }
  }
  function cut(text) {
    const bytes = Buffer.from(text)
    return bytes.length <= YAMMY.answerBytes ? text : `${bytes.subarray(0, YAMMY.answerBytes).toString().replace(/\uFFFD+$/, '')} […cut]`
  }

  // The provisional pick of a message that is out (ARCH-51). An option that the run's topic does not have records nothing.
  async function pick(entry, state, { kind, slug, option }) {
    const topic = (await topicsOf(entry, state))?.[kind]?.find(topic => topic.slug === slug)
    const found = topic?.options.find(({ name }) => name === option) ?? topic?.options.find(({ name }) => name.toLowerCase() === option.trim().toLowerCase())
    if (found) await change(entry, 'pick', { kind, slug, option: found.name })
  }

  const held = async ({ project }) => isHeld(await rooms.kit(project.id))
  async function stopRun(entry, reason, detail) {
    entry.detail = detail
    await change(entry, 'stop', { reason, detail })
    return 0
  }

  // One step of a run. Answers how long the next one waits in ms, HELD or END.
  async function step(entry) {
    const state = await read(entry), run = runsOf(state).find(({ id }) => id === entry.id)
    if (entry.gone || !run || run.takenAt || run.told) return END
    if (run.state === 'complete') return entry.omakase ? close(entry, run) : request(entry, state, run)
    if (run.state !== 'working') return finish(entry, state, run)
    const { next } = run
    if (next?.delivered && run.talk?.at(-1)?.by === 'planner') return hear(entry, state, next)
    if (paused()) return YAMMY.waitMs
    return next && !next.delivered ? say(entry, next) : think(entry, state)
  }

  // The planning agent writes the next message, or ends the run.
  async function think(entry, state) {
    // A held room starts nothing. The run waits, and the update of the project's GUSTA does not wait for it (WEB-46).
    if (await held(entry)) return HELD
    await show(entry, { waits: false })
    if (entry.omakase) {
      // No allowed account can run: the record says until when, also after a restart, and no model is asked before.
      const { step, until } = nextOmakase(await call(readOmakase, './omakase.mjs', entry.runtime), clock())
      if (step === 'wait') return Math.max(0, Date.parse(until) - clock())
    }
    await look(entry, state)
    const users = await access(), launcher = launcherOf(users)
    // The first run of a project can come before any turn there.
    if (entry.tool) await launcher?.ensure(entry.tool)
    entry.tool = null
    if (entry.gone || entry.stopped) return 0
    // In one step with the mark that `writes` reads: no update begins beside the session, and the session beside none.
    if (paused() || rooms.changesKit(entry.project.id)) return YAMMY.waitMs
    const { signal } = entry.planner = new AbortController()
    try {
      const receipt = await planner({ root: entry.project.root, id: entry.id, launcher, env, signal })
      if (signal.aborted) return 0
      if (receipt.text) entry.last = receipt.text
      // A run that ended meanwhile takes no answer, and the next step says so.
      return receipt.ok || receipt.reason === 'ended' ? 0 : stopRun(entry, 'error', oneLine(new Error(receipt.message)))
    } catch (error) {
      return signal.aborted ? 0 : stopRun(entry, 'error', oneLine(error))
    } finally {
      entry.planner = null
      entry.changed?.()
      // An update of the project's GUSTA can have waited for it (WEB-46).
      services.kit?.workEnded?.(entry.project.id)
    }
  }

  // Gives the message to the coordinator, once.
  async function say(entry, next) {
    if (await isOut(entry, next.id)) {
      await change(entry, 'deliver', { message: next.id })
      return 0
    }
    return give(entry, 'deliver', { message: next.id }, () => rooms.send(entry.project.id, next.text, entry.conversation, { author: PLANNER, message: next.id }))
  }
  // `step`: what records in the run file that the message is out.
  async function give(entry, step, input, send) {
    let sent
    try { sent = await send() } catch (error) {
      if (disposed || entry.gone) return END
      return error.held || await held(entry) ? HELD : stopRun(entry, 'error', oneLine(error))
    }
    if (sent.ok) await change(entry, step, input)
    return sent.ok ? 0 : sent.reason === 'text' ? stopRun(entry, 'error', `The message of ${step === 'built' ? 'the server' : 'the planning agent'} cannot be sent.`) : later(entry, sent)
  }
  // A proposal of the coordinator is taken back. A restart that is near, and a turn that works, are waited for.
  async function later(entry, { reason }) {
    if (reason !== 'busy') return YAMMY.waitMs
    await rooms.decline(entry.project.id, entry.conversation)
    return YAMMY.lookMs
  }

  // The coordinator asked for a new session that builds the tasks, and its turn has ended (ARCH-75).
  async function beginBuild(entry, run) {
    const { id } = run.build
    if (!await isOut(entry, id)) return give(entry, 'built', { id: run.id }, () => rooms.lineOfRun(entry.project.id, buildLine(run), entry.conversation, id))
    await change(entry, 'built', { id: run.id })
    return 0
  }
  const buildLine = run => [
    `GUSTA server: this new session builds the proposal ${run.id}: ${run.title ?? short(run.talk?.find(({ by }) => by === 'planner')?.text)}`,
    'The orchestrator adopted it, with its implementation, its independent review and its landing. That is the go-ahead for these and for their provider quota: do not ask for it again, and ask the owner nothing. The session that planned it has ended.',
    `Its tasks are on the plan branch: ${run.build.tasks.join(', ')}. Read each with \`vibe brief <T###>\`, which also gives the decisions in \`spec/ssot/\` that it rests on. Open no picture and no comparison of the planning again, unless a task needs it.`,
    'Follow `references/omakase.md` of the gusta-sketch skill from its step that runs the tasks of an adopted proposal. Go on until all of them have landed, and answer with the landed commit.',
  ].join('\n')

  // The coordinator has the message: its answer goes to the planning agent once its turn has ended.
  async function hear(entry, state, next) {
    if (entry.heard !== next.id) {
      if (next.pick) await pick(entry, state, next.pick)
      entry.heard = next.id
      await look(entry, await read(entry))
    }
    if (!await rest(entry, Date.parse(entry.deadline))) return 0
    // The turn can have asked for the building in a new session.
    const run = runsOf(await read(entry)).find(({ id }) => id === entry.id), building = run?.build
    if (run?.state !== 'working' || run.takenAt) return 0
    const answer = await answerTo(entry, next.id)
    if (answer.stopped) return stopRun(entry, 'owner')
    if (building && !building.sent && !answer.failed) return beginBuild(entry, run)
    let { text } = answer
    if (answer.failed) {
      // An automatic conversation goes on with another tool at its next message (ARCH-52), while one is left.
      const limited = LIMIT_KINDS.includes(answer.kind)
      const other = limited && await rooms.startable(entry.project.id).catch(() => null)
      // A proposal of an omakase project does not end there: `think` waits for an account.
      const waits = limited && !other && entry.omakase && (await change(entry, 'stop', { reason: 'usage-limit' })).waits
      if (!other && !waits) return stopRun(entry, limited ? 'usage-limit' : 'error', oneLine(new Error(answer.failed)))
      text = `(This turn has no answer: ${oneLine(new Error(answer.failed))} The next message goes to another account or tool.)`
      // A failed turn leaves no native session, so the next message starts a new one. A repeated `run-build` then says to build there.
      if (building && !building.sent) await change(entry, 'built', { id: run.id })
    }
    if (answer.planned) text = `${answer.planned}\n\n${text}`
    await change(entry, 'answer', { text })
    await look(entry, await read(entry))
    return 0
  }

  // The work of a proposal of an omakase project has landed. Nobody is asked: the proposal waits for no answer.
  async function close(entry, run) {
    // The language as it is recorded now (WEB-68). One that cannot be read never holds the end of the proposal.
    const record = await call(readOmakase, './omakase.mjs', entry.runtime).catch(() => null), language = await omakaseLanguage(record).catch(() => 'en')
    const lines = { en: `Done: ${run.title}`, ko: `마쳤습니다: ${run.title}` }, text = lines[language]
    // The language can have changed since a restart cut this step.
    if (!await wasTold(entry, lines.en) && !await wasTold(entry, lines.ko)) await rooms.tell(entry.project.id, text, entry.conversation)
    await change(entry, 'close', { id: run.id })
    await change(entry, 'note', { told: true })
    return END
  }

  const linked = (entry, topic) => `[${topic.title.replace(/[[\]]/g, '')}](${topicAddress(entry.project.id, 'showcase', topic.slug)})`

  // The result is complete: the coordinator is asked for the request to the owner, and its answer is the one question of the run.
  async function request(entry, state, run) {
    // The owner stopped it meanwhile, and the next step reads that.
    if (entry.stopped) return 0
    await show(entry, { step: 'asking' })
    const topics = await topicsOf(entry, state), showcases = topics?.showcase ?? []
    if (!run.asked) {
      if (!await isOut(entry, run.id)) {
        if (!await rest(entry)) return 0
        if (paused()) return YAMMY.waitMs
        const sent = await rooms.lineOfRun(entry.project.id, requestLine(entry, run, showcases), entry.conversation, run.id).catch(error => ({ ok: false, error }))
        if (entry.gone || disposed) return END
        if (sent.error && (sent.error.held || await held(entry))) return HELD
        if (!sent.ok && !sent.error && sent.reason !== 'text') return later(entry, sent)
      }
      await change(entry, 'note', { asked: true })
      return 0
    }
    if (!await rest(entry)) return 0
    let { text, cut } = await answerTo(entry, run.id)
    const own = !text || cut
    if (own) {
      const t = await words()
      text = `${t(`A result is ready to look at: ${run.title}.`, `확인할 결과가 준비됐습니다: ${run.title}.`)} ${await made(entry, topics, run)}`
    }
    if (entry.gone) return END
    // Before anything goes out: of the owner's Stop and the request the first one in the run file counts, and the other does nothing.
    if (!(await change(entry, 'note', { settled: true, state: 'complete' })).ok) return 0
    if (entry.gone) return END
    if (own && !await wasTold(entry, text)) await rooms.tell(entry.project.id, text, entry.conversation)
    await services.notices?.yammy(entry.project.id, { run: run.id, conversation: entry.conversation, text, asks: true })
    await change(entry, 'note', { told: true })
    if (entry.gone) return END
    await ask(entry.project.id, entry.conversation)
    return END
  }
  const requestLine = (entry, run, showcases) => [
    `GUSTA server: the Yammy run ${run.id} is complete: ${run.title}. The planning agent has left.`,
    'Write the request to the owner now, in the owner\'s language, and do nothing else. It is the last message of this proposal. Say what was made, why, where it is seen and what does not work yet. If a screen was not seen, say which one and why. Name any states that were not seen. Ask the owner to look at it, without option buttons.',
    'Use one message, no scores. Count every showcase variant, marking unfinished ones. Only without a showcase count wireframes and label them as drawings that were never run.',
    'For two or more options across the run, compare each showcase separately in display order. Give each option at most two short lines: best use case, trade-off and what was seen or measured. Use names and picks from the conversation. After the options give the planning agent’s provisional pick on its own line with the reason from its messages, or say if none was given.',
    'Only for one result in the entire run, say what changes for the owner and the strongest reason against adoption. Label expected effects as expected. If no real difference or objection was found, say so without inventing one.',
    showcases.length ? `A showcase was made: put this link into the message as it stands: ${showcases.map(topic => linked(entry, topic)).join(', ')}`
      : 'There is no showcase: name the branch and its measurement before and after instead of a link.',
  ].join('\n')

  // What the run leaves, for a last message that no coordinator writes.
  async function made(entry, topics, run) {
    const t = await words(), branches = await branchesOf(entry, run).catch(error => process.emitWarning(`The branches of a Yammy run could not be read: ${error.message}`))
    const names = [...(topics?.sketch ?? []).map(({ title }) => t(`the sketch "${title}"`, `스케치 "${title}"`)), ...(topics?.showcase ?? []).map(topic => {
      // Without an address no one can look at it.
      const open = topic.options.length && topic.options.every(({ address }) => address)
      return t(`the showcase ${linked(entry, topic)}`, `쇼케이스 ${linked(entry, topic)}`) + (open ? '' : t(' (unfinished)', ' (미완성)'))
    }), ...(branches ?? []).map(branch => t(`the branch ${branch}`, `브랜치 ${branch}`))]
    if (names.length) return t(`It leaves: ${names.join(', ')}.`, `남은 것: ${names.join(', ')}.`)
    return topics && branches ? t('Nothing was made.', '만든 것은 없습니다.') : t('What it made could not be read.', '만든 것을 읽지 못했습니다.')
  }
  // The branches with work of the run: that of the conversation's work folder and those of its work runs.
  async function branchesOf({ project, conversation }, { works }) {
    const own = await rooms.branchOf(project.id, conversation)
    return [...new Set([...(own ? [own] : []), ...await call(workBranches, './web-yammy.mjs', project.root, conversation, works)])]
  }

  // The proposal stopped or found nothing. The turn that works is cut, the work runs end and the last message says why.
  async function finish(entry, state, run) {
    await show(entry)
    if (!rooms.rests(entry.project.id, entry.conversation) && (entry.halts = (entry.halts ?? 0) + 1) < YAMMY.halts) {
      rooms.halt(entry.project.id, entry.conversation)
      return YAMMY.lookMs
    }
    const t = await words()
    let text
    if (run.state === 'empty') text = entry.last || t('Nothing worth proposing was found.', '제안할 만한 것을 찾지 못했습니다.')
    else {
      await call(endWorks, './web-yammy.mjs', entry.project.root, entry.conversation, run.works).catch(error => process.emitWarning(`The work runs of a Yammy run were not stopped: ${error.message}`))
      const detail = entry.last && run.reason === 'question' ? entry.last : entry.detail ?? run.detail ?? ''
      // Read once, so that a step that is tried again has the same words.
      const goes = entry.goes ??= worksOn(state, run, clock())
      const what = goes || entry.omakase ? t('proposal', '제안을') : t('Yammy run', 'Yammy 실행을')
      const why = {
        owner: () => t(`The owner stopped this ${what}.`, `소유자가 이 ${what} 멈췄습니다.`),
        'time-limit': () => t('This Yammy run stopped at its time limit.', '이 Yammy 실행은 제한 시간이 되어 멈췄습니다.'),
        'usage-limit': () => t(`This Yammy run stopped: no allowed account has quota left. ${detail}`, `쓸 수 있는 계정의 한도가 남지 않아 이 Yammy 실행을 멈췄습니다. ${detail}`),
        repeat: () => t(`This ${what} stopped because the talk repeated itself or grew too long.`, `대화가 되풀이되거나 너무 길어져 이 ${what} 멈췄습니다.`),
        leave: () => t(`This proposal was left out: ${detail}`, `이 제안은 제외했습니다: ${detail}`),
        question: () => t(`This ${what} stopped at a question that only you can answer: ${detail}`, `소유자만 답할 수 있는 질문이 있어 이 ${what} 멈췄습니다: ${detail}`),
      }[run.reason] ?? (() => t(`This Yammy run stopped by an error. ${detail}`, `오류로 이 Yammy 실행을 멈췄습니다. ${detail}`))
      text = `${why().trim()} ${await made(entry, await topicsOf(entry, state), run)}`
      if (goes) text += t(' Yammy goes on with its next proposal in another conversation.', ' Yammy는 다른 대화에서 다음 제안을 이어 갑니다.')
    }
    if (entry.gone) return END
    if (!await wasTold(entry, text)) await rooms.tell(entry.project.id, text, entry.conversation)
    // An omakase project tells its owner nothing before the request at its end (WEB-68).
    if (run.state === 'stopped' && run.reason !== 'owner' && !entry.omakase) await services.notices?.yammy(entry.project.id, { run: run.id, conversation: entry.conversation, text })
    // Nobody has to look at a proposal that found nothing. The mark is there until the owner writes.
    const place = placeOf(entry.project.id)
    if (run.state === 'empty') {
      const { conversation: { mark, open } } = await conversations.read(place, entry.conversation)
      if (mark && open && !entry.gone) await conversations.setOpen(place, entry.conversation, false)
    }
    await change(entry, 'note', { told: true })
    return END
  }

  // The conversation needs the owner's answer, or no longer.
  async function ask(project, conversation, on = true) {
    if (asking.has(conversation) === on) return
    asking[on ? 'add' : 'delete'](conversation)
    await rooms.flag(project, 'yammy', on, conversation)
  }
  const unasked = (project, conversation) => ask(project, conversation, false).catch(error => process.emitWarning(`A Yammy request still shows as open: ${error.message}`))

  async function loop(entry) {
    let failures = 0
    while (!disposed && !entry.gone) {
      let wait
      entry.woken = false
      try {
        wait = await step(entry)
        await show(entry, { waits: wait === HELD })
        if (wait === HELD) wait = YAMMY.heldMs
        failures = 0
      } catch (error) {
        if (disposed || entry.gone) break
        process.emitWarning(`A step of a Yammy run failed: ${error.message}`)
        wait = ++failures < YAMMY.tries ? YAMMY.waitMs * failures : END
      }
      if (wait === END) break
      if (wait && !entry.woken) await sleep(entry, left(entry) > 0 ? Math.min(wait, left(entry) + 20) : wait)
    }
    if (entries.get(entry.id) === entry) entries.delete(entry.id)
    entry.shown = false
    if (disposed) return
    await changed(entry)
    const run = runs.get(entry.project.id)
    if (run && run.id === entry.series) advance(run)
  }

  // The run in memory from its record in the run file.
  function begins(project, runtime, state) {
    const { id, deadline, focus } = state.series
    const run = { project, runtime, id, deadline, focus: short(focus) || null, works: false, proposals: [], writes: 0, going: null }
    runs.set(project.id, run)
    keep(run, state)
    return run
  }

  // Goes on to the next proposal of the run. The run file decides whether there is one, so a call too many does nothing.
  // One at a time: a call meanwhile has the run read again.
  function advance(run) {
    wake(run)
    if (run.going || disposed || run.gone) return
    const seen = JSON.stringify(now(run.project.id))
    const going = run.going = steps(run).then(async () => {
      if (!disposed && !run.gone && JSON.stringify(now(run.project.id)) !== seen) await changed(lastOf(run))
    }).catch(error => process.emitWarning(`A Yammy run does not go on: ${error.message}`)).finally(() => {
      run.going = null
      loops.delete(going)
    })
    loops.add(going)
  }
  async function steps(run) {
    let failures = 0
    while (!disposed && !run.gone) {
      let wait
      run.woken = false
      try {
        wait = await openNext(run)
        failures = 0
      } catch (error) {
        if (disposed || run.gone) break
        process.emitWarning(`The next proposal of a Yammy run did not begin: ${error.message}`)
        if (++failures === YAMMY.tries) return endRun(run, 'error', oneLine(error))
        wait = YAMMY.waitMs * failures
      }
      if (run.woken) continue
      if (wait === END) break
      await sleep(run, wait === HELD ? YAMMY.heldMs : wait)
    }
  }

  // Opens the conversation of the next proposal once the one before is over. Answers as `step` does. A run that gets no
  // further proposal opens none.
  async function openNext(run) {
    const { project, runtime } = run, state = await read(run), last = runsOf(state).find(({ id }) => id === run.proposals.at(-1)?.id)
    if (!run.works || workingRuns(state).length || !last || !(last.told || last.takenAt)) return END
    const refused = nextRefusal(state, clock())
    if (refused) return endRun(run, refused)
    // As in `think`: a move that is near and a held room are waited for, and neither waits for the run.
    if (paused() || rooms.changesKit(project.id)) return YAMMY.waitMs
    if (await held(run)) return HELD
    let tool
    try { tool = await rooms.startable(project.id) } catch (error) {
      if (error.data?.reason === 'held') return HELD
      throw error
    }
    if (!tool) return endRun(run, 'usage-limit')
    // The owner can have stopped the run meanwhile, and a move can have been told of.
    if (disposed || run.gone || run.woken) return 0
    if (paused()) return YAMMY.waitMs
    // The words that steer the run came from an external session (WEB-33).
    const commanded = services.rights?.commanded?.(project.id) ?? [], external = run.proposals.some(({ conversation }) => commanded.includes(conversation))
    const { conversation, begun } = await openFor(project, external, { step: 'run-continue' })
    if (!begun.ok) {
      if (begun.reason === 'failed') throw new Error(begun.message)
      return 0
    }
    put(project.id, begun.run)
    tabs.set(conversation, true)
    if (!disposed) follow(project, runtime, begun.run, tool)
    return END
  }

  // A new conversation with the proposal that `options` start in it. A refused one leaves no conversation.
  async function openFor(project, external, options, replaceEmpty) {
    let begun
    const tab = await conversations.startRun(placeOf(project.id), {
      replaceEmpty: external || options.interval ? undefined : replaceEmpty,
      async accept(conversation) {
        try {
          if (external) await rooms.markExternal(project.id, conversation)
          begun = await call(vibeYammyRun, './yammy-run.mjs', { targetRoot: project.root, conversation, ...options })
        } catch (error) { begun = { ok: false, reason: 'failed', message: oneLine(error) } }
        return begun.ok
      },
    })
    return { conversation: tab?.id, replaced: tab?.replaced, begun }
  }

  // The run ends between two proposals. The owner is told where it stopped by a limit or an error: a run that had too little
  // time left, or that got stuck, ended as it should.
  async function endRun(run, reason, detail = '') {
    await call(changeYammyRun, './yammy-run.mjs', run.runtime, 'stop', { all: true, reason, detail })
    run.writes++
    run.works = false
    if (!['usage-limit', 'error'].includes(reason)) return END
    const t = await words(), { conversation } = lastOf(run)
    const text = reason === 'error' ? t(`This Yammy run stopped by an error before its next proposal. ${detail}`, `다음 제안을 시작하기 전에 오류로 이 Yammy 실행을 멈췄습니다. ${detail}`).trim()
      : t('This Yammy run stopped before its next proposal: no allowed account has quota left.', '쓸 수 있는 계정의 한도가 남지 않아 다음 제안을 시작하지 않고 이 Yammy 실행을 멈췄습니다.')
    // The run has ended already, so neither is tried again with it.
    await rooms.tell(run.project.id, text, conversation).catch(error => process.emitWarning(`The end of a Yammy run was not written: ${error.message}`))
    await services.notices?.yammy(run.project.id, { run: run.id, conversation, text }).catch(error => process.emitWarning(`The end of a Yammy run was not told: ${error.message}`))
    return END
  }

  // Follows a proposal of the file. `tool`: one that can run it, for its first session.
  // `changed`: called after each session of the orchestrator, which can have written in the omakase record.
  function follow(project, runtime, run, tool = null, changed = null) {
    const entry = { omakase: run.omakase ?? null, changed, project, runtime, id: run.id, series: run.series ?? null, conversation: run.conversation, startedAt: run.startedAt, deadline: run.deadline ?? run.endedAt, focus: short(run.focus) || null, step: run.talk?.length ? 'planning' : 'looking', shown: proposalOf(run).state === 'working', waits: false, tool }
    entries.set(run.id, entry)
    const done = entry.done = show(entry).then(() => loop(entry)).finally(() => loops.delete(done))
    loops.add(done)
    return entry
  }
  function leave(entry) {
    entry.gone = true
    entry.shown = false
    entries.delete(entry.id)
    entry.planner?.abort()
    wake(entry)
  }
  // The owner stopped the proposal: what works in its conversation is cut, and its loop writes the last message.
  async function halt(entry) {
    entry.stopped = true
    entry.planner?.abort()
    rooms.halt(entry.project.id, entry.conversation)
    await show(entry)
    wake(entry)
  }

  async function begin(project, { hours, level, text, replaceEmpty }, { external, interval }) {
    const t = await words(), { id, root } = project, place = placeOf(id), omakase = services.omakase?.now(id)
    if (omakase) throw refuse(409, t('Yammy Omakase works in this project until you take it over.', '넘겨받기 전까지 이 프로젝트에서는 오마카세가 진행합니다.'), { reason: 'working', conversation: omakase.conversation })
    const { values } = await readSettings({ root }), bad = message => refuse(400, message, { reason: 'value' })
    const allowed = [...CONTRACT.yammyHours, Number(values['yammy-hours'])]
    if (hours !== undefined && !allowed.includes(hours)) throw bad(`hours must be one of: ${allowed.join(', ')}.`)
    if (level !== undefined && !YAMMY_LEVELS.includes(level)) throw bad(`level must be one of: ${YAMMY_LEVELS.join(', ')}.`)
    if (text !== undefined && (typeof text !== 'string' || text.length > MESSAGE_LIMIT)) throw bad(t('The text can contain up to 24,000 characters.', '내용은 24,000자까지 쓸 수 있습니다.'))
    const runtime = await runtimeOf(project)
    if (!runtime) throw refuse(409, t('This project is no Git project, so no Yammy run can start.', 'Git 프로젝트가 아니어서 Yammy를 시작할 수 없습니다.'), { reason: 'failed' })
    // Only `working` names a conversation, that of the newest proposal.
    const refused = ({ reason, run, message }) => refuse(reason === 'failed' ? 424 : 409, {
      working: t('A Yammy run already works in this project.', '이 프로젝트에서 이미 Yammy가 실행 중입니다.'),
    }[reason] ?? message, { reason, ...(reason === 'working' && { conversation: run.conversation }) })
    // Asked before a conversation is opened, and run-start decides again.
    const early = startRefusal(await read({ project, runtime }))
    if (early) throw refused(early)
    const tool = await rooms.startable(id)
    if (!tool) throw refuse(409, t('No allowed account can run now: each is at a usage limit or signed out.', '지금 실행할 수 있는 허용된 계정이 없습니다. 모두 사용량 한도에 있거나 로그인되지 않았습니다.'), { reason: 'quota' })
    const { conversation, begun, replaced } = await openFor(project, external, { step: 'run-start', series: true, ...(hours !== undefined && { hours }), ...(level && { level }), ...(text?.trim() && { focus: text.trim() }), ...(interval && { interval: true }) }, replaceEmpty)
    if (!begun.ok) throw refused(begun)
    begins(project, runtime, { series: begun.series, run: begun.run, earlier: [] })
    tabs.set(conversation, true)
    follow(project, runtime, begun.run, tool)
    const page = await conversations.read(place, conversation)
    return replaced ? { ...page, replaced } : page
  }

  // The one proposal of an omakase project for its step `omakase`, see `propose` below.
  async function proposeFor(project, { omakase, title, text, provider, language, changed }) {
    const { id } = project, runtime = await runtimeOf(project)
    let entry = find(id)
    if (entry) entry.changed = changed
    else {
      const tool = await rooms.startable(id)
      if (!tool) throw refuse(409, 'No allowed account can run now.', { reason: 'quota' })
      // A server that ended before the tab of a proposal was stored left it without one: it begins again in another.
      for (const run of workingRuns(await read({ project, runtime }))) if (run.omakase) await change({ project, runtime, id: run.id }, 'stop', { reason: 'owner' })
      const { conversation, begun } = await openFor(project, false, { step: 'run-start', omakase })
      if (!begun.ok) throw refuse(409, begun.message, { reason: begun.reason })
      tabs.set(conversation, true)
      // The first turn gives the tab its title.
      await rooms.write(id, conversation, { message: begun.run.series, messages: [title], answer: text, provider, language })
        .catch(error => process.emitWarning(`The title of an omakase proposal was not written: ${oneLine(error)}`))
      if (disposed) return null
      entry = follow(project, runtime, begun.run, tool, changed)
    }
    await entry.done
    return disposed ? null : runsOf(await read({ project, runtime })).find(run => run.id === entry.id) ?? null
  }

  // The tab of a waiting proposal closes: the wait ends (ARCH-50).
  async function tabClosed(project, conversation) {
    if (find(project, conversation)) return
    const found = await services.projects.find(project), runtime = found && await runtimeOf(found)
    if (!runtime) return
    await change({ project: found, runtime }, 'close', { conversation })
    await ask(project, conversation, false)
    await changed({ project: found, conversation })
  }
  const unsubscribe = journal.subscribe(event => {
    // A sketch or a showcase opened or closed.
    if (event.kind === 'previews') for (const entry of entries.values()) entry.look = true
    if (event.kind !== 'conversations' || !event.stream.startsWith('room:') || !event.data?.mark) return
    const { id, open } = event.data, was = tabs.get(id)
    tabs.set(id, open)
    if (was && !open) tabClosed(event.stream.slice(5), id).catch(error => process.emitWarning(`A Yammy proposal still waits after its tab was closed: ${error.message}`))
  })

  async function resumeIn(project) {
    const runtime = await runtimeOf(project)
    if (!runtime) return
    const state = await read({ project, runtime })
    if (!state.run) return
    const { conversations: all } = await conversations.list(placeOf(project.id), { limit: Infinity })
    // The conversation of a run that a command started elsewhere has no mark here, and that session goes on with it.
    const marked = new Map(all.filter(({ mark }) => mark).map(({ id, open }) => [id, open]))
    for (const [id, open] of marked) tabs.set(id, open)
    // The same for a run: this server's has its mark in each conversation that the owner did not take over.
    const own = proposalsOf(state).filter(({ conversation }) => all.some(({ id }) => id === conversation))
    // One of an omakase project has no next proposal here.
    const run = !state.series?.omakase && own.length && own.every(({ conversation, takenAt }) => takenAt || marked.has(conversation)) ? begins(project, runtime, state) : null
    for (const run of runsOf(state).filter(({ conversation, takenAt }) => marked.has(conversation) && !takenAt)) {
      if (!run.told) follow(project, runtime, run)
      else if (run.state === 'complete' && !run.closed && !run.refused && !run.omakase) await ask(project.id, run.conversation)
    }
    if (run?.works && !find(project.id)) advance(run)
  }

  return {
    // The working run of a room for every device (WEB-64), or null, see the function of this name.
    now,
    // The conversations of the runs in the project whose planning agent writes now. A run that waits has none.
    writes: project => [...entries.values()].filter(entry => entry.project.id === project && entry.planner).map(({ conversation }) => conversation),
    // Whether the run of the conversation waits because the room is held: the update does not wait for it (WEB-64).
    waits: (project, conversation) => Boolean(find(project, conversation)?.waits),
    // Whether what happens in the conversation belongs to a run, whose end has a notice of its own.
    // The same for the conversations of an omakase project at work.
    speaks: (project, conversation) => Boolean(conversation && (find(project, conversation) || services.omakase?.speaks(project, conversation))),
    // Whether a message that is typed in a room starts a run (WEB-28).
    starts: text => typeof text === 'string' && startsRun(typedText(text)),
    // Starts the run that `/gusta-yammy` asks for: with the project's settings, and the rest of the line as its text.
    async typed(id, { text, images = 0, replaceEmpty }, options) {
      if (images > 0) throw refuse(409, (await words())('A Yammy run takes no photos. Send /gusta-yammy without them.', 'Yammy는 사진을 받지 않습니다. 사진 없이 /gusta-yammy를 보내세요.'), { reason: 'value' })
      const line = typedText(text).replace(yammyCommand, '').trim(), [, hours, level, focus] = SHEET.exec(line) ?? []
      return this.start(id, hours ? { hours: Number(hours), level, text: focus, replaceEmpty } : { text: line, replaceEmpty }, options)
    },
    // Yammy now: a run of `hours` at `level` with the owner's `text`, each optional. Answers its conversation with the first
    // page. A refusal has one of CONTRACT.yammyRefusals as its `reason`, and `conversation` while a run works. `external`: from an
    // external session, which marks the conversation and the room (WEB-33). `interval`: only when a run is due.
    async start(id, { hours, level, text, replaceEmpty } = {}, { external = false, interval = false } = {}) {
      const project = await services.projects.find(id)
      if (project?.id !== id) throw refuse(404, 'There is no such room.')
      if (starting.has(id)) throw refuse(409, (await words())('A Yammy run is already starting in this project.', '이 프로젝트에서 이미 Yammy를 시작하고 있습니다.'), { reason: 'working' })
      starting.add(id)
      try { return await begin(project, { hours, level, text, replaceEmpty }, { external, interval }) } finally { starting.delete(id) }
    },
    // Carries out the step `omakase` of an omakase project (ARCH-59), by the name that `run-start --omakase` takes, as one
    // proposal in a marked conversation of its own. One that works already, after a restart, is followed to its end.
    // `title`, `text`, `provider` and `language`: its first turn, see `write` of web-rooms.mjs. `changed` is called whenever the omakase
    // record can have changed. Resolves to the record of the proposal in the run file once its last message stands, or to
    // null when the server stops. The owner is not asked. Refuses with a `reason`: `held`, `quota` or one of run-start.
    propose: proposeFor,
    // Whether the run of the conversation works on after its proposal there ended.
    async goesOn(project, conversation) {
      const run = runs.get(project), state = run && await read(run)
      const proposal = state && runsOf(state).find(run => run.conversation === conversation)
      return Boolean(proposal) && worksOn(state, proposal, clock())
    },
    // The owner's Stop of one proposal: the run goes on with the next. False: none works in the conversation.
    async stop(project, conversation) {
      const entry = find(project, conversation)
      if (!entry?.shown) return false
      // Also while the coordinator of a complete run writes the request to the owner.
      const { ok, run } = await change(entry, 'stop', { reason: 'owner', asking: true })
      // The request to the owner is settled already, so nothing is left to stop.
      if (!ok && run?.state === 'complete') return true
      await halt(entry)
      return true
    },
    // The owner's Stop of the whole run, also between two proposals. Answers the state of the room.
    async stopAll(id) {
      const project = await services.projects.find(id)
      if (project?.id !== id) throw refuse(404, 'There is no such room.')
      if (!now(id)) throw refuse(409, (await words())('No Yammy run works in this project.', '이 프로젝트에서 실행 중인 Yammy가 없습니다.'), { ...rooms.shown(id), reason: 'no-run' })
      const run = runs.get(id), live = [...entries.values()].filter(entry => entry.project.id === id && entry.shown)
      if (run?.works || live.some(({ series }) => run && series === run.id)) {
        const { run: stopped } = await change(run, 'stop', { id: undefined, all: true, reason: 'owner', asking: true })
        run.writes++
        run.works = false
        wake(run)
        const entry = stopped && entries.get(stopped.id)
        // The next proposal can have begun in this moment.
        if (entry) await halt(entry)
        else await changed(lastOf(run))
      } else for (const { conversation } of live) await this.stop(id, conversation)
      return rooms.shown(id)
    },
    // The owner wrote in the conversation. It is theirs, and the run file says so already: `record` is the proposal there.
    taken(project, conversation, record) {
      const entry = find(project, conversation), run = runs.get(project)
      if (entry) leave(entry)
      if (record) put(project, record)
      changed(entry ?? { project: { id: project }, conversation })
      unasked(project, conversation)
      if (run) advance(run)
    },
    // The project is removed: its run ends with its sessions.
    async forget(project) {
      const run = runs.get(project)
      if (run) {
        run.gone = true
        wake(run)
        await run.going
        await call(changeYammyRun, './yammy-run.mjs', run.runtime, 'stop', { all: true, reason: 'owner' }).catch(error => process.emitWarning(`The Yammy run of a removed project was not stopped: ${error.message}`))
        runs.delete(project)
      }
      for (const entry of [...entries.values()].filter(entry => entry.project.id === project)) {
        leave(entry)
        await change(entry, 'stop', { reason: 'owner' }).catch(error => process.emitWarning(`The Yammy run of a removed project was not stopped: ${error.message}`))
      }
    },
    // Goes on with the runs that the last server left.
    async resume() {
      await rooms.cutSaved()
      const launcher = launcherOf(await access())
      await launcher?.endCli()
      for (const project of await services.projects.list()) {
        if (disposed) return
        await resumeIn(project).catch(error => process.emitWarning(`The Yammy run of a project does not go on: ${error.message}`))
      }
      // After them: a proposal that works is followed, and no second one begins.
      await services.omakase?.resume()
    },
    // The run goes on with the next server.
    async dispose() {
      disposed = true
      unsubscribe()
      for (const run of runs.values()) wake(run)
      for (const entry of entries.values()) {
        entry.planner?.abort()
        wake(entry)
      }
      let timer
      await Promise.race([Promise.allSettled(loops), new Promise(resolve => { timer = setTimeout(resolve, YAMMY.stopMs) })])
      clearTimeout(timer)
    },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.startYammy, handler: ({ params, body }) => service.start(params.id, body ?? {}) },
    { ...CONTRACT.routes.stopYammy, handler: ({ params }) => service.stopAll(params.id) },
  ]
}
