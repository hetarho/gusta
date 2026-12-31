// The check of the text a working turn shows as it was before src/chat.mjs kept what it had read (T389, T393): all of the
// turn, from its first letter, at every look. It is what the faster one is compared with, so it stays as it is.
import { stripVTControlCharacters } from 'node:util'

const clean = value => stripVTControlCharacters(value).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
// What is shown and saved keeps its tabs: they indent code. Each screen draws them its own way.
const spoken = value => stripVTControlCharacters(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
// Throws when a text holds a secret as it is, or once the characters that no view shows are gone.
function guardText(text, guard) {
  guard(text)
  guard(clean(text))
}
// A terminal sequence at the end of a text that is still being written. Its rest would else show as text for a moment.
const openSequence = /[\x1b\x9b](?:[[\]()#;?\d]*|\][^\x07\x1b\x9c\n]*\x1b?)$/u
const closed = text => text.replace(openSequence, '')
const openShown = text => spoken(closed(text))
// What a secret is looked for in: a text as written and as shown, both without blanks. Blank lines join the texts of a turn,
// and blanks or tabs can stand between any letters.
const unspaced = text => closed(text).replace(/\s/gu, '')
const letters = text => unspaced(openShown(text))
// A text without its last `count` letters. Blanks are no letters.
function cut(text, count) {
  let end = text.length
  while (count && end) if (/\S/u.test(text[--end])) count--
  return text.slice(0, end)
}
// A text without the end that `ending` is, whatever the blanks of both. undefined: it ends in another way.
function withoutEnd(text, ending) {
  const bare = value => value.replace(/\s/gu, ''), end = bare(ending)
  return bare(text).endsWith(end) ? cut(text, end.length) : undefined
}
// Where the parts of a turn hold letters of a secret. A part is { text, texts } as src/tui-coordinator.mjs holds it: `texts`
// has all that was written, also what an answer replaced in `text`. The texts of all parts are read in that order as one
// text, so a secret is found wherever a read message, a tool call or a finished answer split it.
// Each count is a pair: letters as written, and as shown.
// `held`: how many at the end of the `text` of each part may be of a secret, Infinity for one with a letter of a whole one.
// What may have begun where a part ends is held for good, as it was when the text was told with a read.
// `tail`: how many at the end of them all may be the beginning of a secret.
// `split`: whether an answer has a letter of a whole secret that goes over the end of a part.
function findSecrets(parts, guard) {
  const held = parts.map(({ text }) => { try { guardText(text, guard); return [0, 0] } catch { return [Infinity, Infinity] } }), tail = [0, 0]
  const pieces = parts.flatMap(({ text, texts }, part) => (texts?.length ? texts : [{ text }]).map((piece, index, all) => ({ ...piece, part, ends: index === all.length - 1 })))
  const texts = pieces.map(({ text }) => text)
  let raw = '', apart = '', split = false
  const joined = texts.map(text => raw += text)
  // Each reading: the index of its count, the text up to the end of each one, and what a secret goes through to be found.
  const readings = [[0, joined.map(unspaced), unspaced], [1, texts.map(text => apart += letters(text)), letters]]
  // A terminal sequence that a text leaves open takes its end from the next one, or was never one. Both can show a secret.
  if (texts.slice(0, -1).some(text => openSequence.test(text))) readings.push([1, joined.map(letters), letters])
  for (const [kind, streams, view] of texts.length ? readings : []) {
    const ends = streams.flatMap((stream, index) => pieces[index].ends ? [{ index, length: stream.length, ...guard.find(stream, view) }] : [])
    const { whole, begun } = ends.at(-1), counts = parts.map(() => 0)
    tail[kind] = Math.max(tail[kind], streams.at(-1).length - begun)
    streams.forEach(({ length: end }, index) => {
      const { part, answer, replaced } = pieces[index], start = streams[index - 1]?.length ?? 0
      if (replaced) return
      const touching = whole.filter(([from, to]) => from < end && to > start)
      if (touching.length) held[part] = [Infinity, Infinity]
      if (answer) split ||= touching.some(([from, to]) => ends.some(({ length }) => from < length && length < to))
      const first = Math.min(...ends.filter(found => found.index >= index).map(({ begun }) => begun))
      counts[part] += end - Math.min(end, Math.max(start, first))
    })
    counts.forEach((count, part) => { held[part][kind] = Math.max(held[part][kind], count) })
  }
  return { held, tail, split }
}
// A text as the views show it, without the letters at its end that `count` gives as written and as shown.
function withoutLetters(text, [written, seen]) {
  const [one, other] = [spoken(cut(closed(text), written)), cut(openShown(text), seen)]
  return one.length < other.length ? one : other
}
// `parts`: those of the coordinator. `text` and `open`: as `openText` gets them.
export function wholeOpenText(parts, checked, text, open = text) {
  const before = [...parts], last = before.pop()
  const rest = withoutEnd((last?.texts ?? []).map(({ text }) => text).join('\n\n'), open)
  if (rest) before.push({ text: rest })
  const { held, tail } = findSecrets([...before, { text: open }], checked)
  if (text === open) return withoutLetters(text, held.at(-1))
  const [own] = findSecrets([{ text }], checked).held
  return withoutLetters(text, own.map((count, kind) => held.flat().includes(Infinity) ? Infinity : Math.max(tail[kind], count)))
}
