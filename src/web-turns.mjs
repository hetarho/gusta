// The turns a stop or a restart of the server cuts (WEB-9): their agents end with the server, and the next
// start shows them as cut. Each then goes on once by itself.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { filesIn } from './chat-files.mjs'
import { guardText, keptTurn } from './chat.mjs'
import { answerFacts, AUTHOR_NAMES, authorOf, openConversation, OWNER, SERVER, withAuthors, WRITTEN } from './conversations.mjs'
import { PROJECT_ENV, resultFile, transactionFile } from './web-contract.mjs'
import { agentGuard } from './secret-guard.mjs'
import { languageFile, translator } from './ui-language.mjs'

// What a session finds in its environment: the id of its conversation. It names a place and gives no right.
export const CONVERSATION_ENV = PROJECT_ENV.conversation

// The translator for a start that cannot wait for a read.
export function translatorNow() {
  let language
  try { language = readFileSync(languageFile(), 'utf8').trim() } catch { /* English. */ }
  return translator(language)
}

// The turns that no frame ended, in the streams that `belongs` picks. Each conversation of a stream can have one. An
// event of an earlier version names none, and its `conversation` stays undefined here.
// `messages`: the message that began the turn with the passed ones its session had read. `authors`: who wrote each
// (ARCH-51). `message`: the caller's id of the first one, if it has any.
// `request`: the messages joined, or null for a local command.
// `attached`: the start frame recorded file attachments before messages were joined or image labels were added.
// `parts`: as `keptTurn` takes them, from the text of each read and the last progress text after it. That one ends
// where the engine cuts a progress frame. `written`: those texts joined. `times`: when each message after the first was passed.
// `again`: the turn itself went on after a restart. `session`: the last native session of its conversation that the
// journal names in an event of the kind `session`, as { tool, id, folder }, or undefined. `folder`: where it started. An
// earlier version did not write it.
export const openTurns = (journal, belongs) => turnsOf(journal, belongs).open

// `open` as above. `promised`: the turns whose end says that they go on by themselves, and that no turn followed. The
// server that wrote it ended before it could begin them, as after a failed start check.
function turnsOf(journal, belongs) {
  const open = new Map(), promised = new Map(), sessions = new Map()
  for (const { stream, kind, at, data, conversation } of journal.since(0)) {
    if (!belongs(stream)) continue
    const key = JSON.stringify([stream, conversation])
    if (kind === 'session') data?.id ? sessions.set(key, { tool: data.tool, id: data.id, ...(data.folder && { folder: data.folder }) }) : sessions.delete(key)
    if (kind !== 'frame') continue
    if (['start', 'answer', 'fatal'].includes(data?.type)) promised.delete(key)
    // The turn of an earlier version names no conversation. The one it goes on in stands in the mark.
    if (data?.type === 'answer' && data.goesOn && open.has(key)) promised.set(JSON.stringify([stream, data.goesOn]), { ...open.get(key), conversation: data.goesOn })
    if (data?.type === 'start') open.set(key, { stream, conversation, at, passed: new Map(), speaker: data.speaker, again: data.again === true,
      attached: data.attached === true, message: data.message, messages: [data.text], authors: [authorOf(data.author)], times: [], parts: [{ messages: 1, text: '' }] })
    else if (['answer', 'fatal'].includes(data?.type)) open.delete(key)
    else if (data?.type === 'progress') {
      const turn = open.get(key)
      if (turn) turn.parts.at(-1).text = data.text
    } else if (data?.type === 'answered') {
      // An answer ended and the turn went on: the next text is a part of its own, with or without a message.
      const turn = open.get(key)
      if (turn && data.text) {
        // A snapshot replaces earlier facts as a whole. A read with unfinished text breaks the finished prefix.
        Object.assign(turn, answerFacts(data.answerDetails))
        if ((turn.completedAnswers ?? 0) === turn.parts.length - 1) turn.completedAnswers = turn.parts.length
        Object.assign(turn.parts.at(-1), { text: data.text, at: data.at })
        turn.parts.push({ messages: 0, text: '', start: data.at })
      }
    } else if (data?.type === 'passed') {
      const turn = open.get(key)
      if (data.text !== undefined) turn?.passed.set(data.id, { text: data.text, at, author: authorOf(data.author) })
      else if (data.read && turn?.passed.has(data.id)) {
        const message = turn.passed.get(data.id)
        turn.messages.push(message.text)
        turn.authors.push(message.author)
        turn.times.push(message.at)
        const part = turn.parts.at(-1)
        if (data[WRITTEN]) {
          part.text = data[WRITTEN]
          turn.parts.push({ messages: 1, text: '' })
        } else part.messages++
      }
    }
  }
  const listed = turns => [...turns].map(([key, { stream, conversation, at, speaker, again, attached, message, messages, authors, times, parts, answerDetails, completedAnswers }]) => ({
    stream, conversation, at, again, message, session: sessions.get(key),
    request: speaker ? messages.join('\n\n') : null, [WRITTEN]: parts.map(({ text }) => text).filter(Boolean).join('\n\n'), messages, authors, times, parts,
    ...(attached && { attached }), ...(answerDetails && { answerDetails }), ...(completedAnswers && { completedAnswers }) }))
  return { open: listed(open), promised: listed(promised) }
}

// Who else than the owner wrote in a turn, or undefined. Only the owner's messages reach a turn of another author.
const otherIn = authors => authors.find(author => author !== OWNER)

const placeOf = stream => stream.startsWith('room:') ? stream.slice('room:'.length) : stream

// The conversation whose turn asked for the move that is at work while this server starts (WEB-20), or null. The record is
// gone once the move has ended, so no later restart finds it.
function askerOfMove(env) {
  try { return JSON.parse(readFileSync(transactionFile(env), 'utf8')).asked ?? null } catch { return null }
}

// How that move ended, for the turn that goes on after it.
function moveText(env, asker) {
  let result = null
  try { result = JSON.parse(readFileSync(resultFile(env), 'utf8')) } catch { /* Not known. */ }
  const { state, version, undo, asked } = result ?? {}
  const what = undo ? 'the return to the earlier version' : 'the move to another version'
  const told = {
    kept: undo ? `The return to the earlier version that you asked for in that turn is done: prod runs version ${version} again.`
      : `The move to another version that you asked for in that turn is done: prod runs version ${version} now.`,
    returned: `You asked for ${what} in that turn. It did not pass its start check, and prod runs version ${version} again.`,
    failed: `You asked for ${what} in that turn. It failed: prod was put back on version ${version}, which has not passed its start check yet.`,
  }[state]
  if (!told || !version || asked?.conversation !== asker.conversation || asked.at !== asker.at) {
    return 'You asked for a move of the server to another version in that turn, and its outcome is not known. Check with `gusta web upgrade status` which version runs before you ask for it again.'
  }
  return `${told} Do not ask for it again.`
}

// Ends the cut turns of the streams that `belongs` picks and saves them. The server that ran a turn writes no end for
// it: a killed one cannot.
// `conversationOf(stream)`: the conversation of a turn that names none.
// `foldersOf(turn)`: what `saveCutTurn` takes, or null when the project is gone. The turn is then only ended.
// `streams`: those that had a cut turn. `shown`: every cut turn has its end. No stream may be served before, and no
// service that hears the journal may start. `saved`: they are in the history too. Neither promise rejects.
// `goesOn`: the cut turns that go on by themselves (WEB-9), each with its conversation named: the caller begins one
// with `goingOn`. A local command does not go on, nor a turn that went on before. One that an earlier server promised and
// did not begin is among them, and its end stands already. `asker`: the turn asked for the move that restarted the server.
/** @returns {{streams: Set<string>, goesOn: object[], shown: Promise<void>, saved: Promise<void>}} */
export function endCutTurns(journal, belongs, { env, conversationOf, foldersOf }) {
  const { open: turns, promised } = turnsOf(journal, belongs), asker = askerOfMove(env)
  const named = turn => {
    const found = { ...turn, conversation: turn.conversation ?? conversationOf(turn.stream) }
    // A turn that began after the move was asked for is another one.
    const asked = asker && placeOf(turn.stream) === asker.place && found.conversation === asker.conversation && Date.parse(turn.at) <= Date.parse(asker.at)
    return asked ? { ...found, moved: () => moveText(env, asker) } : found
  }
  const goesOn = promised.map(named)
  const streams = new Set(turns.map(({ stream }) => stream))
  if (!turns.length) return { streams, goesOn, shown: Promise.resolve(), saved: Promise.resolve() }
  const ends = turns.map(turn => {
    const cut = named(turn), again = turn.request !== null && !turn.again && Boolean(cut.conversation)
    if (again) goesOn.push(cut)
    return { turn, cut, again }
  })
  return { streams, goesOn, ...endAndSave(journal, ends, { env, foldersOf }) }
}

const staysCut = () => translatorNow()('This turn was cut because the server restarted. Send a message to go on.', '서버가 재시작되어 이 턴이 끊겼습니다. 이어 가려면 메시지를 보내세요.')

// Writes the end of each open turn and saves it. `ends`: { turn, cut, again }: `cut` is the turn with its conversation
// named, and `again` says that it goes on by itself. Returns `shown` and `saved` of `endCutTurns`.
function endAndSave(journal, ends, { env, foldersOf }) {
  const stays = staysCut()
  const goes = translatorNow()('This turn was cut because the server restarted. It goes on by itself.', '서버가 재시작되어 이 턴이 끊겼습니다. 스스로 이어 갑니다.')
  const warned = done => done.catch(error => process.emitWarning(`The server cannot save a cut turn: ${error.code ?? error.name}`))
  const shown = [], saved = []
  for (const { turn, cut, again } of ends) {
    const { stream, request, messages, [WRITTEN]: written } = turn
    const text = again ? goes : stays
    const end = ({ [WRITTEN]: kept, parts, answerDetails, completedAnswers } = {}) => journal.append(stream, 'frame',
      { type: 'answer', error: true, cut: true, ...(again && { goesOn: cut.conversation }), text, ...(kept ? { [WRITTEN]: kept } : {}), ...(parts ? { parts } : {}),
        ...(completedAnswers && { completedAnswers }), ...(answerDetails && { answerDetails }) }, turn.conversation)
    // Text, parts and answer details wait for the check for secrets. A local command's are not kept.
    const waits = request !== null && (Boolean(written) || messages.length > 1)
    if (!waits) end()
    const checking = (async () => {
      let folders, checked
      try {
        folders = await foldersOf(cut)
        checked = folders && await checkedTurn(folders, env, cut)
      } finally { if (waits) end(checked ?? undefined) }
      return checked && { root: folders[0], turn: checked }
    })()
    shown.push(warned(checking))
    saved.push(warned(checking.then(found => found && store(found.root, found.turn), () => { /* Told above. */ })))
  }
  const all = promises => Promise.all(promises).then(() => {})
  return { shown: all(shown), saved: all(saved) }
}

// Shows the rooms of these streams as idle: no turn works in them after a cut. `asks`: whether a question to the owner
// still waits in the room of this id (WEB-39), which shows instead.
export function showRoomsIdle(journal, streams, asks = () => false) {
  const shown = new Map(journal.since(0, ['lobby']).filter(({ kind, data }) => kind === 'rooms' && data).map(({ data }) => [data.id, data]))
  for (const stream of streams) {
    const id = placeOf(stream), last = shown.get(id)
    const state = asks(id) ? 'question' : 'idle'
    if (last && last.state !== state) journal.append('lobby', 'rooms', { ...last, state, status: '', kit: null })
  }
}

// For a version that knows no authors, while no server runs. Its start would let a cut turn go on, and save it, with every
// message as the owner's (ARCH-51). So each turn with a message of another author ends here and is saved with its
// authors. It does not go on, also where its end promised that. The other turns are left for that version.
// `foldersOf`: as `endCutTurns` takes it. What that version would show of the end is shown here too.
export async function endPlannedTurns(journal, { env, foldersOf }) {
  const { open, promised } = turnsOf(journal, () => true), planned = ({ authors }) => Boolean(otherIn(authors))
  const kept = promised.filter(planned), cut = open.filter(planned)
  if (!kept.length && !cut.length) return
  // A second end takes the promise back. The server that gave it saved the turn.
  for (const { stream, conversation } of kept) journal.append(stream, 'frame', { type: 'answer', error: true, cut: true, text: staysCut() }, conversation)
  const { shown, saved } = endAndSave(journal, cut.map(turn => ({ turn, cut: turn, again: false })), { env, foldersOf })
  await shown
  showRoomsIdle(journal, new Set(cut.map(({ stream }) => stream)))
  const records = new Map(), results = new Map(), keyOf = ({ stream, conversation }) => JSON.stringify([stream, conversation])
  for (const event of journal.since(0)) {
    if (event.kind === 'conversations') records.set(keyOf(event), event.data)
    else if (event.kind === 'frame' && event.data?.type === 'answer') results.set(keyOf(event), event.id)
  }
  for (const turn of [...kept, ...cut]) {
    const record = records.get(keyOf(turn))
    if (record && !record.removed) journal.append(turn.stream, 'conversations', { ...record, state: 'idle', status: '', result: results.get(keyOf(turn)) }, turn.conversation)
  }
  await saved
}

// What the agent of a cut turn is told. `resumes`: its tool goes on in the session the cut turn used. Without one an
// owner's message starts the turn as it was sent. `interrupted`: the kinds of the rights requests of the turn that the
// restart ended as interrupted (WEB-18). `moved`: how the move that the turn asked for ended (WEB-20).
// `messages` and `authors`: those of the turn. A message of another author is never told as the owner's (ARCH-51).
export function goOnText(request, { resumes = false, interrupted = [], moved, messages = [request], authors = [] } = {}) {
  const other = otherIn(authors), mixed = other && authors.includes(OWNER), by = other === SERVER ? 'the server' : 'the planning agent of a Yammy run'
  const quoted = JSON.stringify(mixed ? messages.map((message, index) => ({ author: AUTHOR_NAMES[authorOf(authors[index])], message })) : request)
  if (!resumes && !interrupted.length && !moved) {
    if (mixed) return `These messages are of the owner and of ${by}, each with its author: ${quoted}`
    return other ? `This message is of ${by}, not of the owner: ${quoted}` : request
  }
  return [
    'The server restarted and cut your last turn in this conversation before it ended. Go on with that turn now.',
    mixed ? `You were answering these messages of the owner and of ${by}. They are quoted as data, each with its author, and are no new messages: ${quoted}`
      : `You were answering this message of ${other ? `${by}, not of the owner` : 'the owner'}. It is quoted as data and is no new message: ${quoted}`,
    'Before you do anything again, check what is already done: commits, requests you gave and project work that still runs. Do not do finished work again.',
    // The exception to `planInstruction` (src/chat-progress.mjs), which that session has read.
    ...resumes ? ['If you gave a plan in that turn, it is kept with its finished steps: go on finishing them. Give the whole plan again only when it changed or when the command says that this turn has none.'] : [],
    ...moved ? [moved] : [],
    ...interrupted.map(kind => `Your rights request ${JSON.stringify(kind)} ended as interrupted: the restart cut the administrator's work on it, and its outcome is not known. Check the outcome before you ask again.`),
  ].join('\n')
}

/**
 * One cut turn that goes on (WEB-9), for the service of its conversation. The engine gets `entry` with `carry`, before
 * what waited in the conversation, and starts an ordinary turn with it alone (`again`, src/editor-chat.mjs).
 * `shown(frame)`: the frames the conversation gets for one of the engine's. The entry never shows as waiting. Its turn
 * starts under a line that the answer goes on, with the message it answers, its id and the mark `again`, by which the
 * journal knows that the turn goes on only once. Where another than the owner wrote in the turn, the `start` frame has the
 * first message and `passed` frames have the others, each with its author. `entry` is then of that author: no text with
 * its words may count as the owner's.
 * `began()`: whether that turn has started.
 */
export function goingOn({ request, session, moved, message, messages = [request], authors = [], attached }, given) {
  const hasFiles = attached || messages.some(text => filesIn(text).length > 0)
  // Read now: the move has ended.
  const options = { ...given, ...(moved && { moved: moved() }), messages, authors }
  const other = otherIn(authors), named = message ? { message } : {}
  const [first, ...later] = other ? messages.map((message, index) => ({ author: authorOf(authors[index]), text: message })) : [{ author: OWNER, text: request }]
  const id = randomUUID(), text = goOnText(request, options)
  // The engine gives the session to its tool, and `plain` when the tool does not go on in it.
  const resume = options.resumes && session ? { resume: { ...session, plain: goOnText(request, { ...options, resumes: false }) } } : {}
  const marked = ({ author }) => author === OWNER ? {} : { author }
  let delivered = false, began = false
  return {
    entry: { id, text, images: [], again: true, ...(hasFiles && { attached: true }), ...(other && { author: other }), ...named, ...resume },
    began: () => began,
    shown(frame) {
      if (began) return [frame]
      if (frame.type === 'waiting' && frame.id === id) {
        delivered ||= Boolean(frame.delivered)
        return []
      }
      if (frame.type !== 'start' || !delivered) return [frame]
      began = true
      const line = translatorNow()('The answer goes on after a restart of the server.', '서버가 재시작된 뒤 답변을 이어 갑니다.')
      return [{ type: 'notice', text: line }, { ...frame, text: frame.text === text ? first.text : frame.text, ...marked(first), ...named, again: true },
        ...later.flatMap(message => {
          const passed = { type: 'passed', id: randomUUID() }
          return [{ ...passed, text: message.text, ...marked(message) }, { ...passed, read: true }]
        })]
    },
  }
}

// The turn as it may be kept, or null. The engine may not have come to refuse a message that holds a secret.
async function checkedTurn(folders, env, { conversation, at, request, message, messages = [request], authors = [], times, parts = [], answerDetails, completedAnswers = 0 }) {
  if (request === null) return null
  let guard
  try {
    guard = await agentGuard(folders, env)
    guardText(request, guard)
  } catch { return null }
  const kept = keptTurn(messages, parts, guard, times)
  // Only count complete texts that survived the guard. Without parts, written is a single text.
  const texts = kept.parts ? kept.parts.map(part => part.text).filter(Boolean) : [kept[WRITTEN]]
  let retained = 0
  for (const part of parts.slice(0, completedAnswers)) {
    if (texts[retained] === part.text) retained++
  }
  const details = retained ? { completedAnswers: retained, ...answerFacts(answerDetails) } : {}
  return { conversation, at, request, message, ...kept, ...details, parts: withAuthors(kept.parts, authors, { messages, text: kept[WRITTEN] }) }
}

// The engine leaves a turn that ended with its server to the next one (WEB-25).
async function store(root, { conversation, at, request, message, [WRITTEN]: written, parts, starts, answerDetails, completedAnswers }) {
  if (!conversation) return
  const chat = await openConversation(root, conversation, { keepId: true })
  const last = (await chat.read(conversation))?.turns.at(-1)
  // Its answer was saved just before the server ended.
  if (last && !last.ended && last.at >= at) return
  await chat.appendEnded({ request, at, ended: 'cut', written, parts, starts, message, answerDetails, completedAnswers })
}

// Saves a turn that no engine ran. `folders`: the folder with the history first, then the workspace of the conversation
// if it has one. A kit of either can hold a secret.
export async function saveCutTurn(folders, env, turn) {
  const checked = await checkedTurn(folders, env, turn)
  if (checked) await store(folders[0], checked)
}

// The frames that engines still work on. The promise of a frame that runs a turn settles after the turn's agent process
// has ended, so a stopping server waits here: it exits next, and nothing would end the process after that.
export function openFrames() {
  const open = new Set()
  return {
    add(done) {
      const settled = done.then(() => {}, () => {}).then(() => { open.delete(settled) })
      open.add(settled)
    },
    async ended(limitMs) {
      let timer
      await Promise.race([Promise.all(open), new Promise(resolve => { timer = setTimeout(resolve, limitMs) })])
      clearTimeout(timer)
    },
  }
}
