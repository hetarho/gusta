// The turns a stop or a restart of the hyper server cuts (HYPER-9): their agents end with the server, and the next
// start shows them as cut.
import { readFileSync } from 'node:fs'
import { openConversation, WRITTEN } from './conversations.mjs'
import { PROJECT_ENV } from './hyper-contract.mjs'
import { agentGuard } from './secret-guard.mjs'
import { languageFile, translator } from './ui-language.mjs'

// What a session finds in its environment: the id of its conversation. It names a place and gives no right.
export const CONVERSATION_ENV = PROJECT_ENV.conversation

// Ends the cut turns of the streams that `belongs` picks, before any of them is served. The server that ran a turn
// writes no end for it: a killed one cannot. Each conversation of a stream can have one. An event of an earlier
// version names none, and its `conversation` stays undefined here.
// `request`: the owner's message with the passed ones its session had read, or null for a local command.
// `written`: the last progress text the journal holds. It ends where the engine cuts a progress frame. The frame made
// here does not carry it, as nothing has checked it for secrets.
/** @returns {{stream: string, conversation?: string, at: string, request: string | null, written?: string}[]} */
export function endCutTurns(journal, belongs) {
  const open = new Map()
  for (const { stream, kind, at, data, conversation } of journal.since(0)) {
    if (kind !== 'frame' || !belongs(stream)) continue
    const key = JSON.stringify([stream, conversation])
    if (data?.type === 'start') open.set(key, { stream, conversation, at, data, passed: new Map(), read: [] })
    else if (['answer', 'fatal'].includes(data?.type)) open.delete(key)
    else if (data?.type === 'progress') {
      const turn = open.get(key)
      if (turn) turn.written = data.text
    } else if (data?.type === 'passed') {
      const turn = open.get(key)
      if (data.text !== undefined) turn?.passed.set(data.id, data.text)
      else if (data.read && turn?.passed.has(data.id)) turn.read.push(turn.passed.get(data.id))
    }
  }
  if (!open.size) return []
  let language
  try { language = readFileSync(languageFile(), 'utf8').trim() } catch { /* English. */ }
  const text = translator(language)('This turn was cut because the server restarted. Send a message to go on.', '서버가 재시작되어 이 턴이 끊겼습니다. 이어 가려면 메시지를 보내세요.')
  return [...open.values()].map(({ stream, conversation, at, data, read, written }) => {
    journal.append(stream, 'frame', { type: 'answer', error: true, cut: true, text }, conversation)
    return { stream, conversation, at, request: data.speaker ? [data.text, ...read].join('\n\n') : null, [WRITTEN]: written }
  })
}

// Saves one of them in the history of the folder `root`: the engine leaves a turn that ended with its server to the next
// one (HYPER-25).
export async function saveCutTurn(root, env, { conversation, at, request, [WRITTEN]: written }) {
  if (!conversation || request === null) return
  // A message that holds a secret is never kept. The engine may not have come to refuse it.
  let guard
  try {
    guard = await agentGuard(root, env)
    guard(request)
  } catch { return }
  try { if (written) guard(written) } catch { written = undefined }
  const chat = await openConversation(root, conversation, { keepId: true })
  const last = (await chat.read(conversation))?.turns.at(-1)
  // Its answer was saved just before the server ended.
  if (last && !last.ended && last.at >= at) return
  await chat.appendEnded({ request, at, ended: 'cut', written })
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
