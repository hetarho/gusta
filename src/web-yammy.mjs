// The talk of a Yammy run under the always-on server (ARCH-50, ARCH-51, WEB-64). A route or `/gusta-yammy` starts a run in a
// conversation of its own. From there one loop for each run gives the planning agent's message to the coordinator and the
// coordinator's answer to the planning agent, until the run ends, and then asks the owner once.
// The run file (src/yammy-run.mjs) says how far the run is and the saved history who wrote what, so a restart goes on from
// both. What stands here in memory is only what the devices are shown.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { typedText } from './chat.mjs'
import { openConversation, PLANNER } from './conversations.mjs'
import { MESSAGE_LIMIT } from './editor-chat.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { projectLauncher } from './host-launch.mjs'
import { projectAccess } from './host-users.mjs'
import { LIMIT_KINDS, limitsRuntime } from './provider-limits.mjs'
import { YAMMY_LEVELS } from './providers.mjs'
import { readSettings } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { CONTRACT } from './web-contract.mjs'
import { isHeld, oneLine } from './web-kit.mjs'
import { runnerHealth, workRun } from './work-runner.mjs'
import { readRuntime, runtimeRoot } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'
import { startsRun, yammyCommand } from './yammy-command.mjs'
import { changeYammyRun, readYammyRun, short, startRefusal, vibeYammyRun, workingRuns } from './yammy-run.mjs'

// lookMs: how often a loop asks whether the conversation rests. readMs: how often it reads the run file meanwhile, which a
// command can change. waitMs: before a restart or while a proposal is taken back. heldMs: while the room is held. halts: how
// often the end of a turn is asked for. tries: failures in a row before a loop gives up. answerBytes: what the planning
// agent gets of an answer.
export const YAMMY = { lookMs: 250, readMs: 60_000, waitMs: 5000, heldMs: 30_000, halts: 240, tries: 8, answerBytes: 60_000, stopMs: 10_000 }
// What a step answers beside a time: the loop ends, or the room is held and the run waits for its update.
const END = null, HELD = 'held'
const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const placeOf = id => `room:${id}`
// Whether two texts are the same line of the server: the history takes control characters and spaces out of what it was given.
const bare = text => String(text ?? '').replace(/[^\p{L}\p{N}]+/gu, '')
const same = (one, other) => bare(one) === bare(other) && (bare(one) !== '' || String(one).trim() === String(other).trim())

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

// One message of the planning agent: `gusta vibe yammy run-next` in a process of its own, as the project user where there is
// one. Resolves to its receipt. `signal` kills it with the session it started, before it can record that as a failure.
export async function askPlanner({ root, id, launcher, env, signal }) {
  const args = ['vibe', 'yammy', 'run-next', '--target', root, '--id', id, '--json']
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
  if (!receipt || receipt.error) throw new Error(receipt?.error || errors.trim() || 'The planning agent gave no answer.')
  return receipt
}

export function create(context) {
  const { env, journal, services, deps = {}, clock = Date.now } = context
  const { rooms, conversations } = services
  const access = () => (deps.projectAccess ?? projectAccess)({ env })
  const launcherOf = users => projectLauncher({ users, env: { ...env, ...underBothNames({ [ENV.mark]: '1' }) }, shared: deps.sharedSignIns })
  const planner = deps.askPlanner ?? askPlanner
  const words = async () => translator(await readUiLanguage())
  // Run id → the run whose loop works: { project, id, conversation, startedAt, deadline, step, focus, ... }. `shown`: the devices see it as
  // working. `waits`: its room is held (WEB-46). `stopped`: the owner pressed Stop. `gone`: the loop has nothing to do there any more.
  const entries = new Map()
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
  const read = async entry => call(readYammyRun, './yammy-run.mjs', entry.runtime)
  const change = (entry, step, input = {}) => call(changeYammyRun, './yammy-run.mjs', entry.runtime, step, { id: entry.id, ...input })
  const runsOf = state => [state.run, ...state.earlier].filter(Boolean)
  const find = (project, conversation) => [...entries.values()].findLast(entry => entry.project.id === project && (!conversation || entry.conversation === conversation))
  const changed = entry => rooms.yammyChanged(entry.project.id, entry.conversation).catch(error => {
    if (error.statusCode !== 404) process.emitWarning(`A Yammy run is not shown: ${error.message}`)
  })

  async function show(entry, now) {
    if (Object.entries(now).every(([key, value]) => entry[key] === value)) return
    Object.assign(entry, now)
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
  // restart ended the turn for good, and `text` says so.
  async function answerTo(entry, id) {
    const { turns } = await history(entry), from = turns.findLastIndex(({ message }) => message === id)
    const mine = from < 0 ? [] : turns.slice(from), last = mine.at(-1)
    if (last?.answer) return { text: cut(mine.map(({ answer }) => answer).filter(Boolean).join('\n\n')) }
    if (last?.ended === 'cut') return { cut: true, text: `(A restart of the server cut this turn, so it has no whole answer.)${last.written ? `\n\n${cut(last.written)}` : ''}` }
    const frame = framesOf(entry).findLast(({ type }) => ['answer', 'fatal'].includes(type))
    if (last?.ended === 'stopped' || frame?.stopped) return { stopped: true }
    return { failed: frame?.text || 'The session of the conversation ended without an answer.', kind: frame?.failure?.kind }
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
    if (run.state === 'complete') return request(entry, state, run)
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
    let sent
    try { sent = await rooms.send(entry.project.id, next.text, entry.conversation, { author: PLANNER, message: next.id }) } catch (error) {
      if (disposed || entry.gone) return END
      return error.held || await held(entry) ? HELD : stopRun(entry, 'error', oneLine(error))
    }
    if (sent.ok) await change(entry, 'deliver', { message: next.id })
    return sent.ok ? 0 : sent.reason === 'text' ? stopRun(entry, 'error', 'The message of the planning agent cannot be sent.') : later(entry, sent)
  }
  // A proposal of the coordinator is taken back. A restart that is near, and a turn that works, are waited for.
  async function later(entry, { reason }) {
    if (reason !== 'busy') return YAMMY.waitMs
    await rooms.decline(entry.project.id, entry.conversation)
    return YAMMY.lookMs
  }

  // The coordinator has the message: its answer goes to the planning agent once its turn has ended.
  async function hear(entry, state, next) {
    if (entry.heard !== next.id) {
      if (next.pick) await pick(entry, state, next.pick)
      entry.heard = next.id
      await look(entry, await read(entry))
    }
    if (!await rest(entry, Date.parse(entry.deadline))) return 0
    const answer = await answerTo(entry, next.id)
    if (answer.stopped) return stopRun(entry, 'owner')
    let { text } = answer
    if (answer.failed) {
      // An automatic conversation goes on with another tool at its next message (ARCH-52), while one is left.
      const limited = LIMIT_KINDS.includes(answer.kind)
      if (!limited || !await rooms.startable(entry.project.id).catch(() => null)) return stopRun(entry, limited ? 'usage-limit' : 'error', oneLine(new Error(answer.failed)))
      text = `(This turn has no answer: ${oneLine(new Error(answer.failed))} The next message goes to another account or tool.)`
    }
    await change(entry, 'answer', { text })
    await look(entry, await read(entry))
    return 0
  }

  const linkTo = (entry, topic) => `/rooms/${encodeURIComponent(entry.project.id)}?view=showcase&topic=${encodeURIComponent(topic.slug)}`
  const linked = (entry, topic) => `[${topic.title.replace(/[[\]]/g, '')}](${linkTo(entry, topic)})`

  // The result is complete: the coordinator is asked for the request to the owner, and its answer is the one question of the run.
  async function request(entry, state, run) {
    // The owner stopped it meanwhile, and the next step reads that.
    if (entry.stopped) return 0
    await show(entry, { step: 'asking', shown: true })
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
    entry.shown = false
    await ask(entry.project.id, entry.conversation)
    return END
  }
  const requestLine = (entry, run, showcases) => [
    `GUSTA server: the Yammy run ${run.id} is complete: ${run.title}. The planning agent has left.`,
    'Write the request to the owner now, in the owner\'s language, and do nothing else. It is the last message of the run. Say what was made, why, where it is seen and what does not work yet. Ask the owner to look at it, without option buttons.',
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

  // The run stopped or found nothing. The turn that works is cut, the work runs end and the last message says why.
  async function finish(entry, state, run) {
    await show(entry, { shown: false })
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
      const why = {
        owner: () => t('The owner stopped this Yammy run.', '소유자가 이 Yammy 실행을 멈췄습니다.'),
        'time-limit': () => t('This Yammy run stopped at its time limit.', '이 Yammy 실행은 제한 시간이 되어 멈췄습니다.'),
        'usage-limit': () => t(`This Yammy run stopped: no allowed account has quota left. ${detail}`, `쓸 수 있는 계정의 한도가 남지 않아 이 Yammy 실행을 멈췄습니다. ${detail}`),
        repeat: () => t('This Yammy run stopped because the talk repeated itself or grew too long.', '대화가 되풀이되거나 너무 길어져 이 Yammy 실행을 멈췄습니다.'),
        question: () => t(`This Yammy run stopped at a question that only you can answer: ${detail}`, `소유자만 답할 수 있는 질문이 있어 이 Yammy 실행을 멈췄습니다: ${detail}`),
      }[run.reason] ?? (() => t(`This Yammy run stopped by an error. ${detail}`, `오류로 이 Yammy 실행을 멈췄습니다. ${detail}`))
      text = `${why().trim()} ${await made(entry, await topicsOf(entry, state), run)}`
    }
    if (entry.gone) return END
    if (!await wasTold(entry, text)) await rooms.tell(entry.project.id, text, entry.conversation)
    if (run.state === 'stopped' && run.reason !== 'owner') await services.notices?.yammy(entry.project.id, { run: run.id, conversation: entry.conversation, text })
    // Nobody has to look at a run that found nothing. The mark is there until the owner writes.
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
    if (!disposed) await changed(entry)
  }

  // Follows a run of the file. `tool`: one that can run it, for its first session.
  function follow(project, runtime, run, tool = null) {
    const entry = { project, runtime, id: run.id, conversation: run.conversation, startedAt: run.startedAt, deadline: run.deadline ?? run.endedAt, focus: short(run.focus) || null, step: run.talk?.length ? 'planning' : 'looking', shown: run.state === 'working', waits: false, tool }
    entries.set(run.id, entry)
    const done = changed(entry).then(() => loop(entry)).finally(() => loops.delete(done))
    loops.add(done)
  }
  function leave(entry) {
    entry.gone = true
    entry.shown = false
    entries.delete(entry.id)
    entry.planner?.abort()
    wake(entry)
  }

  async function begin(project, { hours, level, text }, { external, interval }) {
    const t = await words(), { id, root } = project, place = placeOf(id)
    const { values } = await readSettings({ root }), bad = message => refuse(400, message, { reason: 'value' })
    const allowed = [...CONTRACT.yammyHours, Number(values['yammy-hours'])]
    if (hours !== undefined && !allowed.includes(hours)) throw bad(`hours must be one of: ${allowed.join(', ')}.`)
    if (level !== undefined && !YAMMY_LEVELS.includes(level)) throw bad(`level must be one of: ${YAMMY_LEVELS.join(', ')}.`)
    if (text !== undefined && (typeof text !== 'string' || text.length > MESSAGE_LIMIT)) throw bad(t('The text can contain up to 24,000 characters.', '내용은 24,000자까지 쓸 수 있습니다.'))
    const runtime = await runtimeOf(project)
    if (!runtime) throw refuse(409, t('This project is no Git project, so no Yammy run can start.', 'Git 프로젝트가 아니어서 Yammy를 시작할 수 없습니다.'), { reason: 'failed' })
    // Only `working` names a run, the newest one.
    const refused = ({ reason, run, message }) => refuse(reason === 'failed' ? 424 : 409, {
      working: interval ? t('A Yammy run already works in this project.', '이 프로젝트에서 이미 Yammy가 실행 중입니다.')
        : t('Two Yammy runs already work in this project. Another can start once one of them ends.', '이 프로젝트에서 이미 Yammy 두 개가 실행 중입니다. 하나가 끝나면 시작할 수 있습니다.'),
      focus: t('A Yammy run works in this project, so a second one needs a focus.', '이 프로젝트에서 Yammy가 실행 중이라 두 번째 실행에는 초점이 필요합니다.'),
      'same-focus': t('A Yammy run already works on this focus. Give another one.', '같은 초점의 Yammy가 이미 실행 중입니다. 다른 초점을 적으세요.'),
    }[reason] ?? message, { reason, ...(reason === 'working' && { conversation: run.conversation }) })
    // Asked before a conversation is opened, and run-start decides again. The interval starts no second run, and its timer
    // logs the reason, so it is not asked for a focus.
    const state = await read({ runtime }), working = workingRuns(state)
    const early = interval && working.length ? { reason: 'working', run: working.at(-1) } : startRefusal(state, text?.trim())
    if (early) throw refused(early)
    const tool = await rooms.startable(id)
    if (!tool) throw refuse(409, t('No allowed account can run now: each is at a usage limit or signed out.', '지금 실행할 수 있는 허용된 계정이 없습니다. 모두 사용량 한도에 있거나 로그인되지 않았습니다.'), { reason: 'quota' })
    const { id: conversation } = await conversations.startRun(place)
    let begun
    try {
      if (external) await rooms.markExternal(id, conversation)
      begun = await call(vibeYammyRun, './yammy-run.mjs', { step: 'run-start', targetRoot: root, conversation, ...(hours !== undefined && { hours }), ...(level && { level }), ...(text?.trim() && { focus: text.trim() }), ...(interval && { interval: true }) })
    } catch (error) { begun = { ok: false, reason: 'failed', message: oneLine(error) } }
    if (!begun.ok) {
      // Nothing was written there: it is no past conversation either.
      conversations.unmark(place, conversation)
      await conversations.setOpen(place, conversation, false).catch(() => { /* It was no tab any more. */ })
      throw refused(begun)
    }
    tabs.set(conversation, true)
    follow(project, runtime, begun.run, tool)
    return conversations.read(place, conversation)
  }

  // The tab of a waiting proposal closes: the wait ends (ARCH-50).
  async function tabClosed(project, conversation) {
    if (find(project, conversation)) return
    const found = await services.projects.find(project), runtime = found && await runtimeOf(found)
    if (!runtime) return
    await call(changeYammyRun, './yammy-run.mjs', runtime, 'close', { conversation })
    await ask(project, conversation, false)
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
    const state = await read({ runtime })
    if (!state.run) return
    const { conversations: all } = await conversations.list(placeOf(project.id), { limit: Infinity })
    // The conversation of a run that a command started elsewhere has no mark here, and that session goes on with it.
    const marked = new Map(all.filter(({ mark }) => mark).map(({ id, open }) => [id, open]))
    for (const [id, open] of marked) tabs.set(id, open)
    for (const run of runsOf(state).filter(({ conversation, takenAt }) => marked.has(conversation) && !takenAt)) {
      if (!run.told) follow(project, runtime, run)
      else if (run.state === 'complete' && !run.closed && !run.refused) await ask(project.id, run.conversation)
    }
  }

  return {
    // The working runs of a room for every device (WEB-64), the oldest first: { conversation, deadline, step, focus } each.
    now: project => [...entries.values()].filter(entry => entry.project.id === project && entry.shown)
      .sort((one, other) => one.startedAt.localeCompare(other.startedAt))
      .map(({ conversation, deadline, step, focus }) => ({ conversation, deadline, step, focus })),
    // The conversations of the runs in the project whose planning agent writes now. A run that waits has none.
    writes: project => [...entries.values()].filter(entry => entry.project.id === project && entry.planner).map(({ conversation }) => conversation),
    // Whether the run of the conversation waits because the room is held: the update does not wait for it (WEB-64).
    waits: (project, conversation) => Boolean(find(project, conversation)?.waits),
    // Whether what happens in the conversation belongs to a run, whose end has a notice of its own.
    speaks: (project, conversation) => Boolean(conversation && find(project, conversation)),
    // Whether a message that is typed in a room starts a run (WEB-28).
    starts: text => typeof text === 'string' && startsRun(typedText(text)),
    // Starts the run that `/gusta-yammy` asks for: with the project's settings, and the rest of the line as its text.
    async typed(id, { text, images = 0 }, options) {
      if (images > 0) throw refuse(409, (await words())('A Yammy run takes no photos. Send /gusta-yammy without them.', 'Yammy는 사진을 받지 않습니다. 사진 없이 /gusta-yammy를 보내세요.'), { reason: 'value' })
      const line = typedText(text).replace(yammyCommand, '').trim(), [, hours, level, focus] = SHEET.exec(line) ?? []
      return this.start(id, hours ? { hours: Number(hours), level, text: focus } : { text: line }, options)
    },
    // Yammy now: a run of `hours` at `level` with the owner's `text`, each optional. Answers its conversation with the first
    // page. A refusal has one of CONTRACT.yammyRefusals as its `reason`, and `conversation` while a run works. `external`: from an
    // external session, which marks the conversation and the room (WEB-33). `interval`: only when a run is due.
    async start(id, { hours, level, text } = {}, { external = false, interval = false } = {}) {
      const project = await services.projects.find(id)
      if (project?.id !== id) throw refuse(404, 'There is no such room.')
      if (starting.has(id)) throw refuse(409, (await words())('A Yammy run is already starting in this project.', '이 프로젝트에서 이미 Yammy를 시작하고 있습니다.'), { reason: 'working' })
      starting.add(id)
      try { return await begin(project, { hours, level, text }, { external, interval }) } finally { starting.delete(id) }
    },
    // The owner's Stop. False: no run works in the conversation.
    async stop(project, conversation) {
      const entry = find(project, conversation)
      if (!entry?.shown) return false
      // Also while the coordinator of a complete run writes the request to the owner.
      const { ok, run } = await change(entry, 'stop', { reason: 'owner', asking: true })
      // The request to the owner is settled already, so nothing is left to stop.
      if (!ok && run?.state === 'complete') return true
      entry.stopped = true
      entry.planner?.abort()
      rooms.halt(project, conversation)
      await show(entry, { shown: false })
      wake(entry)
      return true
    },
    // The owner wrote in the conversation. It is theirs, and the run file says so already.
    taken(project, conversation) {
      const entry = find(project, conversation)
      if (entry) {
        leave(entry)
        changed(entry)
      }
      unasked(project, conversation)
    },
    // The project is removed: its run ends with its sessions.
    async forget(project) {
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
    },
    // The run goes on with the next server.
    async dispose() {
      disposed = true
      unsubscribe()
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
  return [{ ...CONTRACT.routes.startYammy, handler: ({ params, body }) => service.start(params.id, body ?? {}) }]
}
