import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { embeddedChat } from './embedded-chat.mjs'
import { ACTIVITIES } from './chat-activity.mjs'
import { FILE_LIMITS, filesIn } from './chat-files.mjs'
import { hideChoices, showChoices } from './chat-frames.mjs'
import { typedText } from './chat.mjs'
import { editorMonitor, workMonitor, watchQuestions, monitorTaskReader } from './work-monitor.mjs'
import { checkCoordinatorEnvironment, coordinatorSkill } from './orchestrator.mjs'
import { AGENT_TOOLS, validChatModel } from './providers.mjs'
import { agentCatalog, modelName } from './agent-catalog.mjs'
import { agentList, readSettings } from './settings.mjs'
import { readSetup, saveSetup } from './chat-setup.mjs'
import { ownSetting } from './own-model.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { SkillPackageError } from './errors.mjs'
import { translator } from './ui-language.mjs'
import { answerFacts, authorOf, CONVERSATION_LIMITS, openConversation, OWNER, validAnswerModel, WRITTEN } from './conversations.mjs'
import { readLimits } from './provider-limits.mjs'
import { inspectProviders } from './work-providers.mjs'
import { runState, stopRun, runSummary, failureReason, RUN_POLL_MS } from './chat-yammy.mjs'
import { yammyCommand } from './yammy-command.mjs'

export const editorProviders = AGENT_TOOLS
const plain = value => stripVTControlCharacters(String(value)).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
const fail = message => { throw new SkillPackageError(message) }

// A pasted image arrives in its own frame before the message it belongs to.
// One frame stays under the frame limit, so the editor sends at most this much.
export const IMAGE_LIMIT = { count: 4, bytes: 520 * 1024 }
// Text alone is sent once in this many milliseconds while a turn works.
const PROGRESS_MS = 75
// The longest message a turn takes.
export const MESSAGE_LIMIT = 24000
export function fileCountRefusal(text, t = english => english) {
  if (typeof text !== 'string' || filesIn(text).length <= FILE_LIMITS.count) return ''
  return t(`A message can have at most ${FILE_LIMITS.count} files.`, `메시지에 파일을 최대 ${FILE_LIMITS.count}개까지 첨부할 수 있습니다.`)
}
const SIGNATURES = {
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  'image/gif': bytes => ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('latin1')),
  'image/webp': bytes => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP',
}
export function readImage({ mediaType, data } = {}) {
  if (!Object.hasOwn(SIGNATURES, mediaType) || typeof data !== 'string' || data.length > Math.ceil(IMAGE_LIMIT.bytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null
  const bytes = Buffer.from(data, 'base64')
  return bytes.length > 12 && bytes.length <= IMAGE_LIMIT.bytes && SIGNATURES[mediaType](bytes) ? { mediaType, bytes } : null
}

// The transcript and the saved chat name each image as the CLIs do. `before`: the images named ahead of these.
const withLabels = (text, count, before = 0) =>
  [text, Array.from({ length: count }, (_, index) => `[Image ${before + index + 1}]`).join(' ')].filter(Boolean).join('\n')

// A waiting message: { id, text, images: [{ mediaType, bytes }], key, author }. These show it and give it back to its writer.
export const waitingFrame = ({ id, text, images, key, author }) => ({ type: 'waiting', id, text: withLabels(text, images.length),
  ...(images.length ? { images: images.length } : {}), ...(key === undefined ? {} : { key }), ...(author ? { author } : {}) })
export const asSent = ({ text, images }) => ({ text, photos: images.map(({ mediaType, bytes }) => ({ mediaType, data: bytes.toString('base64') })) })

// Only the user-selected terminal cwd identifies the workspace. VS Code can
// report a symlink or a Windows drive as /C:/... in a remote window.
export async function checkChatFolder(requested, cwd) {
  if (typeof requested !== 'string' || !requested) fail('대화할 폴더를 열어 주세요.')
  const expected = process.platform === 'win32' ? requested.replace(/^\/(?=[a-z]:\/)/i, '') : requested
  if (!path.isAbsolute(expected) || await realpath(expected) !== await realpath(cwd)) {
    fail('VS Code에서 선택한 폴더와 터미널 폴더가 다릅니다. 프로젝트를 다시 열어 주세요.')
  }
}

// `instructions`: the coordinator's whole role as text. It replaces the GUSTA entry skill and the project rules, and
// the conversation runs in `targetRoot` itself: a plain folder, whatever repository surrounds it.
// `launcher` starts the coordinator as the project user of a host (src/host-launch.mjs).
// `accepts`: what the client can show beyond text. `choices`: buttons for the options of a question (ARCH-23).
// `several`: ticking and one Send for a question that takes several options. It counts only beside `choices`.
// `passed`: a message handed to the working session (ARCH-13). Without it, a message sent during a turn waits.
// `model`: the model a turn ran, in its `answer` frame when it is known (WEB-38).
//   With it comes `cache`, how long the next message still reads the prompt cache (WEB-65, src/prompt-cache.mjs).
// `runs`: the client places the questions of work runs itself (WEB-39): the `questions` frame has `runs`.
// `modelChoice()` and `storedLimits()`: see src/embedded-chat.mjs.
// `mayDeliver()`: asked before a turn starts with the messages that waited. Unless it resolves to true, none starts.
// The caller then withdraws them, or leaves them waiting: the next message or the end of the next turn asks again.
// `paused()`: whether no turn may start now, because the server is about to stop (WEB-20). What is sent then waits, also
// for a turn that works. The caller asks for it with `carry()` when that is over.
// `project`: the folder the conversation belongs to, when its coordinator runs in another one, `targetRoot`: its
// history, stored run and settings are used (WEB-41).
// `guarded()`: see conversationGuard in src/secret-guard.mjs.
// `keepId`: see openConversation in src/conversations.mjs.
// `onSession({ tool, id })`: see src/embedded-chat.mjs. A `whole` Chat alone tells it, and it alone gives the `resume` of a carried
// entry that goes on after a restart to its tool (WEB-9, `goingOn` in src/web-turns.mjs).
// `learned()`: the candidate that waits for the owner's answer in this conversation, { id, line, days, at }, if any
// (WEB-56). The `answer` frame of the turn that counted it has it as `learned`, without `at`.
// `whole`: nothing is cut (WEB-25). The `answer` frame has the whole text. The `history` frame has the newest turns
// whole, and with earlier ones `more: true` and `before`, the cursor for `read()` of the store. A turn that failed or
// was stopped is saved too: its message has `ended`. That message and the `answer` frame of such a turn have
// `written`, the answer text written until then, if there is any. A turn that `dispose()` ends is left to the caller: it was cut.
// Each answer goes with the messages it followed (ARCH-13). The `passed` frame that reports a read has `written`, the text
// since the read before it, and later `progress` frames have only the text after it. The `answer` frame of a turn whose
// session read several messages has their `parts` (src/conversations.mjs), and `history` has these messages one by one.
// Each answer of a turn is one of these parts, with `at`, the time it was written. An answer that ends while the turn goes on
// is told at once with the frame `answered` { text, at }, and later `progress` frames have only the text after it.
// Who wrote a message (ARCH-51): the caller alone says so, with the second argument of `receive`, and with `author` of an
// entry of `carry`. The frames, `parts` and `history` name the author of a message that is not the owner's.
export async function editorChat({ targetRoot, project, guarded, whole = false, env = process.env, emit, provider: choice, model, modelChoice, mayDeliver, paused = () => false, account, selectRoute, lobby = false, limitsDirectory, storedLimits, launcher, access, instructions, onSession, language = 'en', learned, conversation: requested, keepId, accepts = [], otherWork, deps = {} }) {
  checkCoordinatorEnvironment(env)
  const t = translator(() => language)
  const inspect = async folder => instructions ? { targetRoot: await realpath(folder), git: null } : inspectWorkspace({ targetRoot: folder })
  const rootOf = ({ git, targetRoot }) => git?.root ?? targetRoot
  const workspace = await inspect(targetRoot)
  const root = rootOf(workspace)
  const home = project === undefined ? root : rootOf(await inspect(project))
  const { values } = await readSettings({ root: home })
  const configured = values.orchestrator
  const provider = choice || (editorProviders.includes(configured) ? configured : null)
  if (provider && !editorProviders.includes(provider)) fail('지원하는 대화 도구를 선택하세요.')
  if (model !== undefined && !validChatModel(provider, model)) fail('조정자의 모델 ID를 확인하세요.')
  // SETTINGS suggests a selection. Only an explicit choice in the opening
  // frame enables writing. Earlier clients and legacy conversations stay read-only.
  if (access !== undefined && (!AGENT_TOOLS.includes(choice) || !['plan', 'acceptEdits', 'bypass'].includes(access))) fail('조정자의 실행 권한을 확인하세요.')
  const { skill } = provider && !instructions ? await coordinatorSkill(root, provider) : {}
  let active, approval, suggestion = null, disposed = false
  let painted = 0, shown, ranModel, ranCache, turnModels
  let route, reportedModel, facts, finished
  // Freeze the evidence at the first answer. The picker has its own model and can keep an alias.
  function answerInfo() {
    if (!route) return {}
    const { tool, effort } = route
    const model = modelName(tool, reportedModel ?? ranModel)
    return facts ??= answerFacts({ tool, model, effort })
  }
  // Only checked texts that actually survived in the ended turn count. Its open tail may have vanished entirely.
  function endedInfo(parts, written) {
    const texts = parts ? parts.map(part => part.text).filter(Boolean) : [written]
    let completedAnswers = 0
    for (const text of finished) {
      if (texts[completedAnswers] === text) completedAnswers++
    }
    return completedAnswers ? { ...answerInfo(), completedAnswers } : {}
  }
  const send = event => { if (!disposed) emit(event) }
  const shows = name => Array.isArray(accepts) && accepts.includes(name)
  const buttons = shows('choices'), ticks = shows('several'), passes = shows('passed'), namesModel = shows('model')
  // The store keeps the raw answer, so the next native session reads the options.
  const viewed = snapshot => ({ ...snapshot, messages: snapshot.messages.map(message =>
    message.who === 'user' ? message : { ...message, ...showChoices(message.text, buttons, ticks) }) })
  // No button belongs to text that the conversation went past: its options stay as a list, and a half-written block goes.
  const listed = text => hideChoices(showChoices(text).text)
  const viewParts = (parts, view) => parts?.map(({ messages, authors, text, at }, index) => {
    const seen = text && view(text, index)
    return { messages, ...(authors ? { authors } : {}), ...(seen ? { text: seen, ...(at ? { at } : {}) } : {}) }
  })
  // The parts of an answered turn as the client is shown its answer: buttons can only follow the last text.
  function answeredParts(parts) {
    const last = parts?.findLastIndex(({ text }) => text)
    return viewParts(parts, (text, index) => showChoices(text, buttons && index === last, ticks).text)
  }
  const toldMessages = (told = []) => told.map(text => ({ who: 'assistant', text }))
  // A saved turn as messages. An ended one has its mark, and the text it was still writing, on the owner's last message.
  // The lines the server told before it come first, and those told while it worked below the messages of their part, as its
  // notices did (WEB-48).
  function turnMessages({ request, provider = 'assistant', answer, ended, told, [WRITTEN]: written, parts = [{ messages: [request], text: ended ? written : answer }] }) {
    const last = parts.findLastIndex(({ text }) => text)
    return [...toldMessages(told), ...parts.flatMap(({ messages, authors = [], text, at, told }, index) => {
      const said = messages.map((message, index) => ({ who: 'user', text: message, ...(authorOf(authors[index]) === OWNER ? {} : { author: authors[index] }) })), lines = toldMessages(told)
      // Only the last answer has the turn's choices (ARCH-13).
      if (!ended || index < parts.length - 1) return [...said, ...lines, ...(text ? [{ who: provider, text: index < last ? listed(text) : text, ...(at ? { at } : {}) }] : [])]
      // The lines stand above the text, so it is a message of its own. So is the text of a part that no message brought.
      if (text && (lines.length || !said.length)) return [...said, ...lines, { who: 'assistant', text, ended }]
      if (!said.length) return lines
      return [...said.slice(0, -1), { ...said.at(-1), ended, ...(text ? { [WRITTEN]: text } : {}) }, ...lines]
    })]
  }
  // The newest page goes into every `history` frame, so it is bounded: whole turns, at least one.
  async function history() {
    const snapshot = await conversation.snapshot()
    if (!whole) return viewed(snapshot)
    const { turns, next, told } = await conversation.read(conversation.id) ?? { turns: [], next: null }
    let first = turns.length, size = 0
    while (first > 0) {
      size += Buffer.byteLength(JSON.stringify(turns[first - 1]))
      if (size > CONVERSATION_LIMITS.bytes && first < turns.length) break
      first--
    }
    const messages = [...turns.slice(first).flatMap(turnMessages), ...toldMessages(told)]
    return viewed({ ...snapshot, messages, ...(first > 0 || next ? { more: true, before: turns[first].id } : {}) })
  }
  // A new activity is sent at once. Text alone waits out the throttle: the latest is sent when the window ends, also when
  // nothing follows it (ARCH-13). The text passes the check of a whole answer first, at the time it is sent:
  // the always-on server also writes this frame to its journal.
  // `open`: the text after the last read message.
  const clock = { now: Date.now, setTimeout, clearTimeout, ...deps.clock }
  let held = null, trailing
  // An answer ended and the turn goes on: it is told whole and at once, as a read tells the text before it.
  function answered() {
    const answer = chat.endedAnswer()
    const text = answer && listed(answer.text)
    if (!text) return
    const completed = route?.previousAnswered()
    const details = completed ? answerInfo() : {}
    if (completed) finished.push(text)
    send({ type: 'answered', text, ...(answer.at ? { at: answer.at } : {}), ...(namesModel ? details : {}) })
  }
  function paint(text, activity, open) {
    painted = clock.now()
    shown = activity
    send({ type: 'progress', text: hideChoices(plain(chat.openText(whole ? open : text, open))).slice(0, 12000), ...(ACTIVITIES.includes(activity) ? { activity } : {}) })
  }
  // Called where the turn's session ends, where the turn is stopped and where the chat is disposed: no frame follows.
  function dropHeld() {
    clock.clearTimeout(trailing)
    held = trailing = null
  }
  function progress(text, activity, open, ended) {
    if (!active || active.signal.aborted) return
    if (ended && whole) answered()
    const rest = PROGRESS_MS - (clock.now() - painted)
    if (activity !== shown || rest <= 0) {
      dropHeld()
      paint(text, activity, open)
      if (activity === 'waiting' && holding) {
        holding = false
        passWaiting()
      }
      return
    }
    held = [text, activity, open]
    if (trailing) return
    trailing = clock.setTimeout(() => {
      const latest = held
      held = trailing = null
      if (latest && active && !active.signal.aborted) paint(...latest)
    }, rest)
    trailing?.unref?.()
  }
  const conversation = await openConversation(home, requested, { keepId })
  // The Yammy run this chat started. While it works, a message starts a turn that carries its status (ARCH-13).
  const yammy = { runState, stopRun, runSummary, pollMs: RUN_POLL_MS, ...deps }
  let run = null, reported = null, interrupted = false, timer, runQueue = Promise.resolve()
  const locked = () => run?.state === 'working'
  // Where a run belongs, with every folder whose secrets its card may not show.
  const runPlace = async () => ({ root, project: home, guarded: await guarded?.() ?? [], env })
  const runFailure = error => runPlace().then(place => failureReason(error, place)).catch(() => '')
  const inOrder = task => runQueue = runQueue.then(task).catch(() => {})
  const onPlan = ({ yammy: started, ...snapshot }) => {
    if (!active || active.signal.aborted) return
    // Keep the run as soon as it is known: Chat may close before the turn ends.
    // During another run, the end of the turn decides which one is kept.
    if (started && JSON.stringify(started) !== JSON.stringify(reported)) {
      reported = started
      if (!locked()) inOrder(() => conversation.runs(conversation.id, started))
    }
    suggestion = snapshot.setting ?? null
    send({ type: 'plan', snapshot })
  }
  const chat = embeddedChat({ root, project: home, guarded, whole, orchestrator: provider, model, modelChoice: modelChoice && (() => turnModels), account, selectRoute, lobby, limitsDirectory, storedLimits, launcher, access, env, skill, instructions, progress, onPlan: instructions ? undefined : onPlan,
    effortChoice: deps.effortChoice, modelCatalog: deps.modelCatalog,
    onTurn: selected => { route = selected },
    onReportedModel: name => { if (validAnswerModel(name)) reportedModel = name },
    onModel: name => { ranModel = name }, onCache: cache => { ranCache = cache }, onSession: whole ? onSession : undefined, notify: text => send({ type: 'notice', text, private: true }), inlinePreview: false, language: () => language, conversation })
  // A cut turn that goes on is the server's, not a message of the owner.
  if (otherWork) chat.hearOtherWork(() => goingOn ? [] : otherWork())
  const initial = await history()
  const stored = await conversation.runs(conversation.id)
  if (stored) run = { ...stored, state: 'working' }
  send({ type: 'ready', provider, model, modelSelection: true, choices: true, several: true, history: true, setup: true, run: true, waiting: true, waitingImages: true, projectRootInstall: true, images: IMAGE_LIMIT,
    conversation: conversation.id, access, defaultAccess: values['permission-mode'], configured, name: path.basename(home) })
  send({ type: 'history', ...initial })
  // Frames: `run` { state: 'working', status } or, when it cannot be read, { state: 'working', unreadable: { reason } },
  // both with `stopFailed: true` and, when known, `stopReason` after a failed Stop.
  // Then { state: 'ended', summary } or, closed by the owner, { state: 'dismissed' }.
  function runEvent() {
    if (!run) return
    const { state, status = null, unreadable, stopFailed, stopReason, summary } = run
    send({ type: 'run', state, ...(locked() ? { ...(unreadable ? { unreadable } : { status }), ...(stopFailed ? { stopFailed, ...(stopReason ? { stopReason } : {}) } : {}) } : { summary }) })
  }
  // Reads a working run once and says whether it changed. `seen`: the coordinator finished its
  // turn knowing the run had ended, so the result is not carried to it again.
  async function look(seen) {
    const current = run
    if (current?.state !== 'working') return false
    const { tag, works } = current
    const shown = () => JSON.stringify([current.status, current.unreadable])
    const before = shown()
    let summary
    try {
      const { working, ...status } = await yammy.runState({ root, tag, works })
      if (working) {
        current.status = status
        current.unreadable = undefined
        return run === current && shown() !== before
      }
      summary = await yammy.runSummary({ ...await runPlace(), tag, works })
    } catch (error) {
      current.unreadable = { reason: await runFailure(error) || t('Unknown error', '알 수 없는 오류') }
      return run === current && shown() !== before
    }
    if (run !== current) return false
    run = { tag, works, state: 'ended', summary }
    if (seen) await conversation.runs(conversation.id, null)
    else chat.carry(summary)
    return true
  }
  async function check({ seen = false, always = false } = {}) {
    if (await look(seen) || always) runEvent()
    clearTimeout(timer)
    if (locked() && !disposed) timer = setTimeout(() => inOrder(() => check()), yammy.pollMs)
  }
  async function stopYammy() {
    if (!locked()) return
    const current = run, { tag, works } = current
    try {
      await yammy.stopRun({ root, tag, works })
      current.stopFailed = false
    } catch (error) {
      const reason = await runFailure(error)
      current.stopFailed = true
      current.stopReason = reason
      send({ type: 'notice', text: reason ? t(`Could not stop the Yammy run: ${reason}`, `Yammy 실행을 중단하지 못했습니다: ${reason}`)
        : t('Could not stop the Yammy run. Try Stop again.', 'Yammy 실행을 중단하지 못했습니다. 다시 중단하세요.') })
    }
  }
  // Drops a run that cannot be read or stopped from the conversation. It stops nothing, and it does not wait for a read.
  async function dismissYammy() {
    if (!locked() || !run.unreadable && !run.stopFailed) return
    run = null
    clearTimeout(timer)
    send({ type: 'run', state: 'dismissed' })
    await conversation.runs(conversation.id, null)
  }
  // The new run this turn reported, or null. `followed`: the run that worked when the turn began. It keeps its
  // place while it works, and may have been closed in this turn to make room for the new one.
  async function startedRun(followed) {
    if (!reported) return null
    if (locked()) {
      if (reported.tag === run.tag) {
        run.works = [...new Set([...run.works, ...reported.works])].slice(-20)
        const { tag, works } = run
        inOrder(() => conversation.runs(conversation.id, { tag, works }))
      }
      await inOrder(() => check())
    }
    if (reported.tag === followed) return null
    if (!locked()) return reported
    send({ type: 'notice', text: t(`This chat still follows the Yammy run ${run.tag}. The new run ${reported.tag} is not shown here: ask the coordinator to stop it.`,
      `이 대화는 실행 중인 Yammy ${run.tag}을(를) 계속 표시합니다. 새 실행 ${reported.tag}은(는) 여기에 표시되지 않으니 조정자에게 중단을 요청하세요.`) })
    return null
  }
  function interrupt() {
    if (!active) return
    interrupted = true
    dropHeld()
    active.abort()
  }
  // Choices are structured UI events, never fed to a provider or interpreted as commands.
  let browsing = false
  const discovery = new AbortController()
  async function browse({ action, request, id, revision, selected, why }) {
    if (!Number.isSafeInteger(request) || request < 0 || !['list', 'select', 'prepare', 'clear', 'dismiss', 'discard', 'preview'].includes(action)) return
    const reply = fields => send({ type: 'choices', request, ...fields })
    if (browsing) return reply({ error: t('Already refreshing. Try again shortly.', '목록을 새로 고치는 중입니다. 잠시 후 다시 시도하세요.') })
    browsing = true
    try {
      const { choices } = await import('./choices.mjs')
      if (disposed) return
      const { prepared, ...result } = await choices({ targetRoot: root, action, id, revision, selected, why, language, signal: discovery.signal })
      // Keep verification commands local. Bound large catalogs before framing over a remote PTY.
      if (Buffer.byteLength(JSON.stringify(result)) > 740000) {
        return reply({ error: t('Use gusta choices serve to review this large collection.', '목록이 큽니다. gusta choices serve로 확인하세요.') })
      }
      reply({ result })
    } catch (error) {
      reply({ error: plain(error instanceof SkillPackageError ? error.message : t('Could not read Choices.', '선택 목록을 열지 못했습니다.')).slice(0, 800) })
    } finally { browsing = false }
  }
  // Under a launcher this process has rights a project must not reach, so no tool runs in the project's folder.
  async function outsideCatalog() {
    const { values } = await readSettings({ root: home })
    return agentCatalog({ targetRoot: launcher.outside, env }, { agents: values.agents, route: values['agents-route'], limits: () => readLimits(limitsDirectory) })
  }
  const toolCatalog = launcher ? outsideCatalog : () => agentCatalog({ targetRoot: home, env })
  // The own setting of a tool is asked where the conversation's sessions run: through the launcher if there is one.
  const own = tool => (deps.ownModel ?? ownSetting)({ tool, cwd: home, env, launcher })
  const currentSetup = () => readSetup({ root: home, env }, { own, ...(launcher && { inspect: () => inspectProviders({ targetRoot: launcher.outside, env }), catalog: outsideCatalog }) })
  let catalog
  async function models(tool) {
    if (tool !== undefined) return
    // Discover on demand on the project machine. Never forward auth or CLI output.
    catalog ??= toolCatalog().then(({ tools }) => Object.fromEntries(tools.map(({ tool, models }) =>
      [tool, models.filter(m => !m.superseded && validChatModel(tool, m.model)).slice(0, 64).map(m => m.model)]))).catch(() => ({}))
    send({ type: 'models', models: await catalog })
  }
  const byRun = shows('runs')
  const unwatch = watchQuestions(workspace, (questions, runs) => send({ type: 'questions', questions, ...(byRun && { runs }) }), { byRun })
  const readTasks = monitorTaskReader()
  let reading = false, queued
  // Keep status reads separate from the turn queue, model history and /share.
  // A fast group switch supersedes a queued refresh, never a user turn.
  async function monitor(message) {
    if (!Number.isSafeInteger(message.request)) return
    queued = message
    if (reading) return
    reading = true
    try {
      while (queued && !disposed) {
        const { work, request, fingerprint: previous } = queued
        queued = null
        try {
          const result = editorMonitor(await workMonitor({ targetRoot: root, work }, { readTasks }))
          const fingerprint = createHash('sha256').update(JSON.stringify(result)).digest('hex')
          send({ type: 'monitor', request, fingerprint, ...(fingerprint === previous ? { unchanged: true } : { result }) })
        } catch (error) {
          send({ type: 'monitor', request, error: plain(error.message).slice(0, 800) })
        }
      }
    } finally { reading = false }
  }
  // The policy sheet reads and saves outside the turn queue and model history.
  const setupError = error => plain(error instanceof SkillPackageError ? error.message : t('Could not open the settings.', '설정을 열지 못했습니다.')).slice(0, 800)
  async function setup({ type, request, ...fields }) {
    if (!Number.isSafeInteger(request) || request < 0) return
    const saving = type === 'saveSetup'
    try {
      if (saving) {
        if (active) fail(t('Stop the current response first.', '진행 중인 응답을 먼저 중단하세요.'))
        // The sheet's own catalog: under a launcher no tool runs in the project's folder.
        await saveSetup({ ...fields, root: home }, { write: deps.saveSettings, catalog: toolCatalog })
      }
      send({ type: 'setup', request, result: await currentSetup(), ...(saving ? { saved: true } : {}) })
    } catch (error) { send({ type: 'setup', request, error: setupError(error) }) }
  }
  // Compare with the value at answer time: the turn or another client may have changed it.
  async function suggested() {
    if (!suggestion) return
    const settings = await readSettings({ root: home }).catch(() => null)
    if (!settings) return
    const current = String(settings.values[suggestion.key])
    const comparable = agentList(current)?.join(',') ?? current
    return comparable === suggestion.value ? undefined : { ...suggestion, current }
  }
  // The card of a candidate belongs to the turn that counted its third conversation. It is context: a failed read shows none.
  async function asked(since) {
    const { at, ...card } = await learned?.().catch(() => undefined) ?? {}
    return at >= since ? card : undefined
  }
  // Messages that cannot be passed now, in the order sent. They live in this process only (ARCH-13): see `park`.
  // An entry keeps the images of its own message. The saved conversation has their labels only.
  // `author`: of one that is not the owner's. `line`: see `receive`.
  // Frames: `waiting` { id, text, images: how many, key: that of its `send` }, then { id, withdrawn: true } or { id, delivered: true }.
  // `delivered` says that the next turn starts with it, so a message passed to the working turn leaves the list as
  // `withdrawn`.
  let waiting = []
  // The working turn is a cut one that goes on after a restart.
  let goingOn = false
  // That turn has not answered and waited for background work yet: what waits stays behind its first answer (WEB-9).
  let holding = false
  const fits = entries => entries.map(entry => entry.text).join('\n\n').length <= MESSAGE_LIMIT
  const tooMuch = () => t('Waiting messages can contain up to 24,000 characters in total.', '대기 중인 메시지는 모두 합쳐 24,000자까지 보낼 수 있습니다.')
  // The working turn's own message and those passed to its session, in the order sent.
  // Frames: `passed` { id, text }, then { id, read: true, written } or { id, returned: true }, which starts to wait under its id.
  let sent = []
  // Each entry's place in the order sent: one that comes back unread can be older or newer than one with images that waits.
  const places = new WeakMap()
  let placed = 0
  const place = entry => { places.set(entry, placed++) }
  const unread = () => sent.filter(entry => !entry.read)
  // A message with images waits for the next turn and holds no other one.
  const passable = () => waiting.filter(entry => !entry.images.length)
  function take(message, images, line, onAccepted, attached) {
    const text = typedText(message.text)
    const entry = { id: randomUUID(), text, images, ...(Number.isSafeInteger(message.key) ? { key: message.key } : {}), ...(line ? { line } : {}),
      ...(attached && { attached }) }
    place(entry)
    // The planning agent leaves when the message is sent, not when it is read (ARCH-51).
    const claim = chat.claim(text, images.length)
    return claim || claims || onAccepted ? takeAfter(entry, claim, onAccepted) : accept(entry)
  }
  // Messages whose take-over is still to come. Later ones go behind them, in the order sent.
  let claims = 0, claimed = Promise.resolve()
  function takeAfter(entry, claim, onAccepted) {
    const failed = Promise.resolve(claim).then(() => null, error => error)
    const checked = onAccepted && chat.checkRequest(entry.text).then(() => null, error => error)
    claims++
    let accepted
    claimed = claimed.then(async () => {
      const error = await failed
      const refused = checked && await checked
      claims--
      if (disposed) return
      if (refused) return send({ type: 'notice', text: plain(refused.message).slice(0, 2400) })
      // The turn of an accepted message is not awaited here: the next one can be passed to it.
      if (!error) accepted = accept(entry, onAccepted)
      else giveBack(entry, error)
    })
    return claimed.then(() => accepted)
  }
  // A message whose take-over failed is not kept: it returns to its writer, as a withdrawn one, with the reason.
  function giveBack(entry, error) {
    announce(entry)
    send({ type: 'waiting', id: entry.id, withdrawn: true, refused: true })
    send({ type: 'notice', text: plain(error.message).slice(0, 2400) })
  }
  function accept(entry, onAccepted) {
    // Behind a message that waits to be passed it waits too: the session gets them in the order sent.
    if (entry.images.length || passable().length || !pass(entry, undefined, onAccepted)) hold(entry, onAccepted)
    // Nothing works when the turn of the waiting ones was refused before: this message asks again.
    return deliver()
  }
  const announce = entry => send(waitingFrame(entry))
  function hold(entry, onAccepted) {
    // Unread messages may come back and wait too.
    if (!fits([...unread(), ...waiting, entry])) return send({ type: 'notice', text: tooMuch() })
    waiting.push(entry)
    announce(entry)
    onAccepted?.()
  }
  // Returns false when the message has to wait. `leave` is called first when it does not.
  function pass(entry, leave, onAccepted) {
    // A turn stays within the length of one message.
    if (!passes || !active || paused() || !fits([...sent, entry])) return false
    try {
      const taken = chat.pass(entry.text, before => {
        entry.read = true
        // The read frame has the text before it. What is held was written before the read too.
        if (whole && held) held[2] = ''
        const written = whole && before ? listed(before) : ''
        if (written && route?.previousAnswered()) finished.push(written)
        send({ type: 'passed', id: entry.id, read: true, ...(written ? { [WRITTEN]: written } : {}) })
      }, entry.line, entry.attached)
      if (!taken) return false
    } catch (error) {
      // It holds a secret. Waiting would only fail the next turn.
      leave?.()
      send({ type: 'notice', text: plain(error.message).slice(0, 2400) })
      return true
    }
    leave?.()
    sent.push(entry)
    send({ type: 'passed', id: entry.id, text: entry.text })
    onAccepted?.()
    return true
  }
  function leave(entry) {
    waiting = waiting.filter(other => other !== entry)
    send({ type: 'waiting', id: entry.id, withdrawn: true })
  }
  // Called whenever the session may take what waits: once it is ready, when a message in front was withdrawn, and when a
  // cut turn that goes on first waits for background work. If that turn never does, what waits starts the next one.
  function passWaiting() {
    if (holding) return
    for (const entry of passable()) if (!pass(entry, () => leave(entry))) return
  }
  // Ends the exchange of the turn: what its session has not read waits, in the order sent.
  function takeBack() {
    const returned = unread()
    sent = []
    waiting = [...returned, ...waiting].sort((a, b) => places.get(a) - places.get(b))
    for (const entry of returned) {
      send({ type: 'passed', id: entry.id, returned: true })
      announce(entry)
    }
  }
  function withdraw({ id }) {
    const entry = waiting.find(entry => entry.id === id)
    if (!entry) return
    leave(entry)
    passWaiting()
  }
  // The four below are for the caller, not for a client.
  // A message that waits, as its writer sent it: { text, photos }. undefined when it does not wait.
  function waits(id) {
    const entry = waiting.find(entry => entry.id === id)
    return entry && asSent(entry)
  }
  // Gives away what waits, and the images whose message is still to come, without a frame: the caller hands both to
  // another engine of this conversation with `carry`.
  function release() {
    const given = { entries: waiting, images: staged }
    waiting = []
    staged = []
    return given
  }
  // For a caller about to dispose of a working engine: ends the exchange as the end of the turn would and returns all that
  // waits then, in the order sent. An engine of the next process takes it with `carry`.
  function park() {
    takeBack()
    return release().entries
  }
  // Takes what another engine released. Without it, what waits here is asked for again.
  async function carry({ entries = [], images = [] } = {}) {
    if (disposed) return
    entries.forEach(place)
    waiting.push(...entries)
    staged.push(...images)
    entries.forEach(announce)
    return deliver()
  }
  // An open proposal refuses every message, so they wait for its decision too.
  let asking = false
  async function deliver() {
    const ready = () => !disposed && !paused() && !active && !chat.pending && waiting.length > 0
    if (asking || !ready()) return
    if (mayDeliver) {
      // What is sent meanwhile waits behind the others. A command can run, so the state is read again.
      asking = true
      try { if (!await mayDeliver()) return } finally { asking = false }
      if (!ready()) return
    }
    // A cut turn that goes on after a restart of the server is a turn of its own, before what waited (WEB-9). So are the
    // messages of another author: the owner's words and the planning agent's never become one message (ARCH-51).
    const { again, author, message: waited } = waiting[0], other = waiting.findIndex(entry => entry.author !== author)
    const delivered = again ? [waiting[0]] : other < 0 ? waiting : waiting.slice(0, other), images = []
    waiting = waiting.slice(delivered.length)
    const attached = delivered.some(entry => entry.attached || filesIn(entry.text).length > 0)
    // The labels count through the whole turn.
    const line = delivered.map(entry => withLabels(entry.text, entry.images.length, images.push(...entry.images) - entry.images.length)).join('\n\n')
    await turn(line, { images, attached, delivered, author, message: waited, takenOver: delivered.some(({ line }) => line) })
  }
  let staged = []
  function attach(message) {
    const image = staged.length < IMAGE_LIMIT.count && message.index === staged.length && readImage(message)
    if (image) staged.push(image)
    else {
      staged = []
      send({ type: 'notice', text: t('Could not attach this image. Paste it again.', '이미지를 첨부하지 못했습니다. 다시 붙여 넣으세요.') })
    }
  }
  // A message of the planning agent (ARCH-51), or a line of the server to the coordinator. It starts a turn or is refused to
  // the caller alone, with false: it answers no proposal, runs no command, waits for nothing and reaches no turn that works.
  function plan({ type, text }, { author, message, afresh, onAccepted }) {
    const line = type === 'send' && typeof text === 'string' ? typedText(plain(text)) : ''
    if (!line || line.startsWith('/') || line.length > MESSAGE_LIMIT || disposed || active || paused() || chat.pending || waiting.length) return false
    return turn(line, { author, message, afresh, onAccepted }).then(() => true)
  }
  // Whether a message waits now or is passed to the working turn. A command between turns runs or is refused at once.
  const queues = text => Boolean(active || (claims || paused() || chat.pending || waiting.length) && !text.trim().startsWith('/'))
  // Why a `send` frame is not taken now, '' for one that says nothing, null for one that is taken.
  // `photos`: the images that came for it.
  function refusal({ text, images: count = 0 }, photos = staged) {
    if (count !== photos.length) return t('Could not attach the images. Paste them again.', '이미지를 첨부하지 못했습니다. 다시 붙여 넣으세요.')
    const typed = typeof text === 'string' ? typedText(text) : ''
    if (typeof text !== 'string' || !typed && !photos.length) return ''
    const tooMany = fileCountRefusal(typed, t)
    if (tooMany) return tooMany
    if (queues(text)) {
      // Joined with other messages, a command would no longer be one.
      if (typed.startsWith('/')) return t('Commands cannot wait. Send this after the response ends.', '명령은 대기할 수 없습니다. 응답이 끝난 뒤 보내세요.')
      const entry = { text: typed }, passed = passes && active && !paused() && !photos.length && !passable().length && fits([...sent, entry])
      return passed || fits([...unread(), ...waiting, entry]) ? null : tooMuch()
    }
    if (paused()) return t('The server is about to restart. Send this again after it.', '서버가 곧 재시작됩니다. 재시작이 끝난 뒤 다시 보내세요.')
    if (typed === '/approve' && !photos.length) return t('Review the plan and use the Approve button.', '실행안을 읽고 승인 버튼을 눌러 주세요.')
    return typed.length > MESSAGE_LIMIT ? t('Messages can contain up to 24,000 characters.', '메시지는 24,000자까지 보낼 수 있습니다.') : null
  }
  // `secured`: what `secure` gave for this message. The images staged since then belong to another one.
  async function submit(message, { takeOver, photos: secured, onAccepted, attached } = {}) {
    if (disposed) return void (staged = [])
    const sends = message.type === 'send', photos = secured ?? staged, refused = sends ? refusal(message, photos) : null
    const images = sends ? photos : []
    if (!secured) staged = []
    if (refused !== null) {
      if (refused) send({ type: 'notice', text: refused })
      return
    }
    // Between turns a message waits only for the decision on an open proposal, behind those that already do (ARCH-13), or
    // while the caller lets no turn start.
    if (sends && queues(message.text)) return take(message, images, takeOver, onAccepted, attached)
    if (active) return
    if (paused()) {
      send({ type: 'notice', text: t('The server is about to restart. Send this again after it.', '서버가 곧 재시작됩니다. 재시작이 끝난 뒤 다시 보내세요.') })
      return
    }
    let line = message.text
    if (message.type === 'decision') {
      if (!approval || message.id !== approval.id || typeof message.approve !== 'boolean') return
      // An approval could start a second run. A cancelled proposal starts nothing and frees the conversation.
      if (message.approve && locked()) {
        send({ type: 'notice', text: t('A Yammy run still works. Approve after it ends, or cancel the proposal.', 'Yammy가 실행 중입니다. 끝난 뒤 승인하거나 제안을 취소하세요.') })
        return
      }
      line = message.approve ? '/approve' : '/cancel'
    } else if (!sends) return
    line = typedText(line)
    attached ||= filesIn(line).length > 0
    line = withLabels(line, images.length)
    return turn(line, { approved: line === '/approve' ? approval : null, expectedDecision: message.expectedDecision, images, attached, onAccepted, takenOver: Boolean(takeOver) })
  }
  // `takenOver`: the owner's message ended the Yammy run here. The line of `receive` says so in place of its status.
  // `message`: see `receive`.
  async function turn(line, { approved = null, expectedDecision, images = [], attached, delivered = [], author = OWNER, message, afresh, onAccepted, takenOver = false }) {
    const fromCoordinator = !line.startsWith('/') || /^\/share(?:\s|$)/.test(line) || yammyCommand.test(line)
    const speaker = fromCoordinator ? provider : null
    active = new AbortController()
    painted = 0
    shown = ranModel = ranCache = route = reportedModel = facts = undefined
    finished = []
    suggestion = null
    reported = null
    interrupted = false
    sent = [{ text: line, read: true }]
    goingOn = holding = delivered[0]?.again === true
    const { signal } = active, at = new Date().toISOString()
    // The turn keeps the choices it starts with, whatever it waits for before its tool runs (WEB-38).
    turnModels = fromCoordinator ? modelChoice?.() : undefined
    turnModels?.catch(() => {}) // A failure is reported when the turn takes them.
    for (const { id } of delivered) send({ type: 'waiting', id, delivered: true })
    // The caller names the authors and the id of a cut turn that goes on (`goingOn` in src/web-turns.mjs).
    // The journal needs the attachment fact from before messages were joined or image labels were added.
    send({ type: 'start', text: line, speaker, ...(whole && attached && { attached: true }),
      ...(goingOn ? {} : { ...(author === OWNER ? {} : { author }), ...(message ? { message } : {}) }) })
    let text, setting, card, failure, started, followed, ended, written, parts, error = false, details = {}
    try {
      if (fromCoordinator && locked()) {
        // The status as of this message. Stop does not wait for a slow read.
        await Promise.race([inOrder(() => check()), new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))])
      }
      followed = locked() ? run.tag : null
      // The session of the cut turn belongs to this turn alone.
      if (whole && delivered[0]?.resume) chat.resume(delivered[0].resume)
      text = await chat.turn(line, signal, expectedDecision, images, followed && !takenOver ? run : undefined, passWaiting, { author, again: goingOn, afresh, attached, onAccepted }).finally(dropHeld)
      if (fromCoordinator && text) details = answerInfo()
      if (line === '/clear' || chat.history) {
        if (line === '/clear') await conversation.clear()
        else await conversation.append({ user: chat.history?.request ?? line, answer: text, provider: chat.provider, history: chat.history, at, message, ...details })
        send({ type: 'history', updated: true, ...await history() })
      }
      if (whole) parts = answeredParts(chat.parts)
      setting = await suggested()
      if (fromCoordinator) card = await asked(at)
    } catch (reason) {
      error = true
      details = {}
      ended = disposed ? null : signal.aborted ? 'stopped' : 'failed'
      failure = signal.aborted ? null : reason.failure
      if (whole && ended) {
        if (chat.written) written = listed(chat.written)
        parts = viewParts(chat.parts, listed)
        details = endedInfo(parts, written)
      }
      text = signal.aborted ? t('Request stopped.', '요청을 중단했습니다.') : plain(reason.message).slice(0, 2400)
    } finally {
      started = await startedRun(followed)
      takeBack()
      goingOn = false
      if (whole && ended && chat.unanswered) await conversation.appendEnded({ request: chat.unanswered, at, ended, written, parts, starts: chat.starts, message, ...details })
      active = null
    }
    // Keep the run before anything else can arrive. Without a new run, a message moves past an ended one
    // unless its result still waits for the coordinator.
    const passed = !started && run?.state === 'ended' && !chat.carrying
    if (started) run = { ...started, state: 'working' }
    else if (passed) run = null
    // A button is bound to one particular preview in one live process.
    approval = chat.pending ? (!approved && approval) || { id: randomUUID(), ...chat.proposal } : null
    // `tool` is the one that answered: the lobby's route can leave the one this engine started with.
    send({ type: 'answer', ...(namesModel ? details : {}), ...(fromCoordinator && !error ? showChoices(text, buttons, ticks) : { text }), error, ...(written ? { [WRITTEN]: written } : {}), ...(parts ? { parts } : {}), approval, canShare: chat.canShare, ...(namesModel && ranModel ? { model: ranModel, tool: chat.provider, ...(ranCache ? { cache: ranCache } : {}) } : {}), ...(setting ? { setting } : {}), ...(card ? { learned: card } : {}),
      // Why the tool failed, for a client that acts on it. The message of the tool stays out.
      ...(failure ? { failure: { kind: failure.kind, tool: failure.tool, account: failure.account, resetAt: failure.resetAt } } : {}),
      ...(!error && approved ? { completed: { action: approved.action, work: approved.work } } : {}) })
    let kept
    if (passed) kept = inOrder(() => conversation.runs(conversation.id, null))
    if (started) {
      const stop = interrupted
      kept = inOrder(async () => {
        await conversation.runs(conversation.id, started)
        if (stop) await stopYammy()
        if (!disposed) await check({ seen: !error && !stop, always: true })
      })
    }
    // What waits does not wait for the read of the new run: its turn reads the status behind it.
    await deliver()
    await kept
  }
  // A closed Chat leaves the run working: reopening it finds the run again.
  if (stored) inOrder(() => check({ always: true }))
  return {
    // `message`: a client's frame. The second argument is the server's own: `author` of a message that is not the owner's,
    // `takeOver`, the line that the server just told in the conversation because this message of the owner took it over
    // from the planning agent (ARCH-51), and `photos`: what `secure` gave for this message, from this
    // engine or an earlier one. `attached` marks files detected before waiting messages were joined. `onAccepted` runs once
    // after a message passes intake checks. A message of another author
    // resolves to whether it started a turn. The `start` frame and the
    // saved turn of such a one have its `message`, an id of the caller's. With `afresh` it starts a new native session (ARCH-75).
    async receive(message, { author, message: id, afresh, takeOver, photos, onAccepted, attached } = {}) {
      if (authorOf(author) !== OWNER) return plan(message, { author, message: id, afresh, onAccepted })
      if (disposed) return
      if (Object.hasOwn(message, 'author')) return send({ type: 'notice', text: t('A message cannot name its author.', '메시지는 작성자를 지정할 수 없습니다.') })
      if (message.type === 'language') {
        if (['en', 'ko'].includes(message.language)) language = message.language
        return
      }
      if (message.type === 'choices') return browse(message)
      if (message.type === 'interrupt') return interrupt()
      // The same Stop applies during the Yammy turn and after it.
      if (message.type === 'stopRun') {
        if (!locked()) return reported ? interrupt() : undefined
        return inOrder(async () => {
          if (!locked()) return
          await stopYammy()
          await check({ always: true })
        })
      }
      if (message.type === 'dismissRun') return dismissYammy()
      if (message.type === 'runStatus') return inOrder(() => locked() ? check({ always: true }) : runEvent())
      if (message.type === 'models') return models(message.provider)
      if (message.type === 'monitor') return monitor(message)
      if (message.type === 'setup' || message.type === 'saveSetup') return setup(message)
      if (message.type === 'attach') return attach(message)
      if (message.type === 'withdraw') return withdraw(message)
      return submit(message, { takeOver, photos, onAccepted, attached })
    },
    // For a caller that must know before it hands a `send` frame over whether it would be taken. null: it would be refused.
    // Otherwise the images of the message, which leave the engine, so that no other client changes them until `receive`.
    secure(message) {
      if (disposed || refusal(message) !== null) return null
      const photos = staged
      staged = []
      return photos
    },
    waits, release, carry, park,
    dispose() { disposed = true; waiting = []; clearTimeout(timer); dropHeld(); unwatch(); active?.abort(); discovery.abort() },
  }
}
