// The turns a stop or a restart of the hyper server cuts (HYPER-9): their agents end with the server, and the next
// start shows them as cut.
import { readFileSync } from 'node:fs'
import { guardText, keptTurn } from './chat.mjs'
import { openConversation, WRITTEN } from './conversations.mjs'
import { PROJECT_ENV } from './hyper-contract.mjs'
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
// `messages`: the owner's message with the passed ones its session had read. `request`: those joined, or null for a local
// command. `parts`: as `keptTurn` takes them, from the text of each read and the last progress text after it. That one ends
// where the engine cuts a progress frame. `written`: those texts joined. `times`: when each message after the first was passed.
export function openTurns(journal, belongs) {
  const open = new Map()
  for (const { stream, kind, at, data, conversation } of journal.since(0)) {
    if (kind !== 'frame' || !belongs(stream)) continue
    const key = JSON.stringify([stream, conversation])
    if (data?.type === 'start') open.set(key, { stream, conversation, at, passed: new Map(), speaker: data.speaker, messages: [data.text], times: [], parts: [{ messages: 1, text: '' }] })
    else if (['answer', 'fatal'].includes(data?.type)) open.delete(key)
    else if (data?.type === 'progress') {
      const turn = open.get(key)
      if (turn) turn.parts.at(-1).text = data.text
    } else if (data?.type === 'answered') {
      // An answer ended and the turn went on: the next text is a part of its own, with or without a message.
      const turn = open.get(key)
      if (turn && data.text) {
        Object.assign(turn.parts.at(-1), { text: data.text, at: data.at })
        turn.parts.push({ messages: 0, text: '', start: data.at })
      }
    } else if (data?.type === 'passed') {
      const turn = open.get(key)
      if (data.text !== undefined) turn?.passed.set(data.id, { text: data.text, at })
      else if (data.read && turn?.passed.has(data.id)) {
        const message = turn.passed.get(data.id)
        turn.messages.push(message.text)
        turn.times.push(message.at)
        const part = turn.parts.at(-1)
        if (data[WRITTEN]) {
          part.text = data[WRITTEN]
          turn.parts.push({ messages: 1, text: '' })
        } else part.messages++
      }
    }
  }
  return [...open.values()].map(({ stream, conversation, at, speaker, messages, times, parts }) => ({ stream, conversation, at,
    request: speaker ? messages.join('\n\n') : null, [WRITTEN]: parts.map(({ text }) => text).filter(Boolean).join('\n\n'), messages, times, parts }))
}

// Ends the cut turns of the streams that `belongs` picks and saves them. The server that ran a turn writes no end for
// it: a killed one cannot.
// `conversationOf(stream)`: the conversation of a turn that names none.
// `foldersOf(turn)`: what `saveCutTurn` takes, or null when the project is gone. The turn is then only ended.
// `streams`: those that had a cut turn. `shown`: every cut turn has its end. No stream may be served before, and no
// service that hears the journal may start. `saved`: they are in the history too. Neither promise rejects.
/** @returns {{streams: Set<string>, shown: Promise<void>, saved: Promise<void>}} */
export function endCutTurns(journal, belongs, { env, conversationOf, foldersOf }) {
  const turns = openTurns(journal, belongs)
  const streams = new Set(turns.map(({ stream }) => stream))
  if (!turns.length) return { streams, shown: Promise.resolve(), saved: Promise.resolve() }
  const text = translatorNow()('This turn was cut because the server restarted. Send a message to go on.', '서버가 재시작되어 이 턴이 끊겼습니다. 이어 가려면 메시지를 보내세요.')
  const warned = done => done.catch(error => process.emitWarning(`The hyper orchestrator cannot save a cut turn: ${error.code ?? error.name}`))
  const shown = [], saved = []
  for (const turn of turns) {
    const { stream, request, messages, [WRITTEN]: written } = turn
    const end = ({ [WRITTEN]: kept, parts } = {}) => journal.append(stream, 'frame',
      { type: 'answer', error: true, cut: true, text, ...(kept ? { [WRITTEN]: kept } : {}), ...(parts ? { parts } : {}) }, turn.conversation)
    const named = { ...turn, conversation: turn.conversation ?? conversationOf(stream) }
    // Only text and parts have to wait for the check for secrets. A local command's are not kept.
    const waits = request !== null && (Boolean(written) || messages.length > 1)
    if (!waits) end()
    const checking = (async () => {
      let folders, checked
      try {
        folders = await foldersOf(named)
        checked = folders && await checkedTurn(folders, env, named)
      } finally { if (waits) end(checked ?? undefined) }
      return checked && { root: folders[0], turn: checked }
    })()
    shown.push(warned(checking))
    saved.push(warned(checking.then(found => found && store(found.root, found.turn), () => { /* Told above. */ })))
  }
  const all = promises => Promise.all(promises).then(() => {})
  return { streams, shown: all(shown), saved: all(saved) }
}

// The turn as it may be kept, or null. The engine may not have come to refuse a message that holds a secret.
async function checkedTurn(folders, env, { conversation, at, request, messages = [request], times, parts = [] }) {
  if (request === null) return null
  let guard
  try {
    guard = await agentGuard(folders, env)
    guardText(request, guard)
  } catch { return null }
  return { conversation, at, request, ...keptTurn(messages, parts, guard, times) }
}

// The engine leaves a turn that ended with its server to the next one (HYPER-25).
async function store(root, { conversation, at, request, [WRITTEN]: written, parts, starts }) {
  if (!conversation) return
  const chat = await openConversation(root, conversation, { keepId: true })
  const last = (await chat.read(conversation))?.turns.at(-1)
  // Its answer was saved just before the server ended.
  if (last && !last.ended && last.at >= at) return
  await chat.appendEnded({ request, at, ended: 'cut', written, parts, starts })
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
