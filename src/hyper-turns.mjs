// The turns a stop or a restart of the hyper server cuts (HYPER-9): their agents end with the server, and the next
// start shows them as cut.
import { readFileSync } from 'node:fs'
import { languageFile, translator } from './ui-language.mjs'

// Ends the cut turns of the streams that `belongs` picks, before any of them is served. The server that ran a turn
// writes no end for it: a killed one cannot. Returns the streams that had one.
export function closeCutTurns(journal, belongs) {
  const last = new Map()
  for (const { stream, kind, data } of journal.since(0)) {
    if (kind === 'frame' && belongs(stream) && ['start', 'answer', 'fatal'].includes(data?.type)) last.set(stream, data.type)
  }
  const cut = [...last].filter(([, type]) => type === 'start').map(([stream]) => stream)
  if (!cut.length) return cut
  let language
  try { language = readFileSync(languageFile(), 'utf8').trim() } catch { /* English. */ }
  const text = translator(language)('This turn was cut because the server restarted. Send a message to go on.', '서버가 재시작되어 이 턴이 끊겼습니다. 이어 가려면 메시지를 보내세요.')
  for (const stream of cut) journal.append(stream, 'frame', { type: 'answer', error: true, cut: true, text })
  return cut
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
