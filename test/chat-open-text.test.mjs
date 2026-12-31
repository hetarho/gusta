import test from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { createChat, framed } from '../src/chat.mjs'
import { agentGuard } from '../src/secret-guard.mjs'
import { fixture } from './helpers/work-fixture.mjs'
import { wholeOpenText } from './helpers/whole-secret-check.mjs'

const LONG = 'example-secret-0123456789abcdef', MARKS = 'pass/with+signs="and quotes"', CHAIN = 'abababababababab'
const HELD = { ANTHROPIC_API_KEY: LONG, OPENAI_API_KEY: MARKS, GEMINI_API_KEY: CHAIN }
const KEY = ['-----BEGIN RSA PRIVATE KEY-----', '\nMIIexampleexample\n', '-----END RSA PRIVATE KEY-----']

// The same numbers for a seed, so a failure can be run again.
function numbers(seed) {
  return limit => {
    seed = seed + 0x6d2b79f5 | 0
    let value = Math.imul(seed ^ seed >>> 15, 1 | seed)
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value
    return ((value ^ value >>> 14) >>> 0) % limit
  }
}

// A turn that is still being written, with the look at it.
async function working(t, held) {
  const { root } = await fixture(t), env = { ...process.env }
  for (const id of ['GOOGLE_API_KEY', ...Object.keys(HELD)]) delete env[id]
  Object.assign(env, held)
  let parts = [], done
  const coordinator = { get parts() { return parts }, ask: () => new Promise(resolve => { done = resolve }) }
  const chat = createChat({ root, env, whole: true, provider: 'claude', coordinator })
  const begin = async () => {
    parts = []
    done = undefined
    const turn = chat.turn('write')
    while (!done) await new Promise(resolve => setImmediate(resolve))
    return async () => { parts = []; done('Done'); await turn }
  }
  return { begin, guard: await agentGuard([root], env), look: (now, text, open) => { parts = now; return chat.openText(text, open) } }
}

// What a session can write, in pieces that need not end where a value does.
function written(pick, { sequences, keys }) {
  const value = [LONG, MARKS, CHAIN, Buffer.from(LONG).toString('base64'), encodeURIComponent(MARKS), JSON.stringify(MARKS).slice(1, -1)][pick(6)]
  const between = ['', ' ', '\t', '\n', '\n\n', '\u0007', '\u202e', '\r\n', ...sequences ? ['\x1b[31m', '\x1b[0m', '\x1b', '\x1b]0;title', '\x07', '\x9b1m'] : []]
  switch (pick(keys ? 9 : 8)) {
    case 0: return value
    case 1: return [...value].map(letter => pick(4) ? letter : letter + between[pick(between.length)]).join('')
    case 2: return value.slice(0, pick(value.length) + 1)
    case 3: return value.slice(pick(value.length))
    case 4: return between[pick(between.length)]
    case 5: return ['ab', 'a', 'example-', 'example-secret-', '----', '\u{1f600}', '비밀 값', 'exa'][pick(8)]
    case 8: return KEY[pick(3)]
    default: return ['Some words. ', 'const value = 1\n', '설명합니다.\n\n', '- item\n'][pick(4)]
  }
}

test('each look at a turn in progress gives letter for letter what reading all of it gives', { timeout: 120000 }, async t => {
  const chats = [await working(t, HELD), await working(t, {})]
  let looks = 0, hidden = 0
  for (let seed = 1; seed <= 240; seed++) {
    const pick = numbers(seed), { begin, guard, look } = chats[seed % 8 ? 0 : 1]
    const kinds = { sequences: seed % 5 === 0, keys: seed % 7 === 0 }, plain = seed % 3 ? 2 : 6
    // What the coordinator holds: finished texts and the one that is written, for each part.
    const turn = [{ finished: [], text: '' }], end = await begin()
    let queue = ''
    for (let step = 0; step < 60; step++) {
      const last = turn.at(-1)
      queue += pick(plain) ? 'Words here. '.slice(pick(8)) : written(pick, kinds)
      const size = pick(3) ? queue.length : pick(queue.length + 1)
      last.text += queue.slice(0, size)
      queue = queue.slice(size)
      const move = pick(24)
      if (move === 0) turn.push({ finished: [], text: '' })
      // An answer takes the place of what was streamed, or repeats it.
      else if (move === 1 && last.text.trim()) {
        const answer = pick(2) ? last.text : written(pick, kinds) || 'Answer'
        last.finished.push({ text: answer === last.text ? '' : last.text, replaced: true }, { text: answer, answer: true })
        last.text = ''
      }
      const parts = turn.map(({ finished, text }) => {
        const texts = [...finished, { text: framed(text) }].filter(({ text }) => text)
        return { messages: 1, text: texts.filter(({ replaced }) => !replaced).map(({ text }) => framed(text)).join('\n\n'), texts }
      })
      const open = turn.at(-1).text, all = turn.map(({ finished, text }) => finished.map(({ text }) => text).join('') + text).join('\n\n')
      // As the web shows it, as a terminal does, and as a tool of which only the end is held.
      for (const [text, end] of [[open, open], [all, open], [all.slice(-90), all.slice(-90)]].slice(seed % 3, seed % 3 + 1)) {
        const expected = wholeOpenText(parts, guard, text, end)
        assert.equal(look(parts, text, end), expected, `seed ${seed}, step ${step}`)
        looks++
        if (expected.length < text.trimEnd().length) hidden++
      }
    }
    await end()
  }
  assert.ok(looks > 14000 && hidden > looks / 10 && hidden < looks * 0.95, `${hidden} of ${looks} looks held something back`)
})

test('a value is held at every place it can be cut, also behind a long text and over a read message', async t => {
  const { begin, guard, look } = await working(t, HELD), before = 'Some words.\n'.repeat(400)
  for (const value of [LONG, [...LONG].join('\t'), KEY.join('')]) for (const divided of [false, true]) {
    const end = await begin()
    for (let at = 0; at <= value.length; at++) {
      const texts = divided && at > 5 ? [before + value.slice(0, 5), value.slice(5, at)] : [before + value.slice(0, at)]
      const parts = texts.map(text => ({ messages: 1, text, texts: [{ text }] })), open = texts.at(-1)
      const shown = look(parts, open, open)
      assert.equal(shown, wholeOpenText(parts, guard, open, open), `${at}`)
      if (value !== KEY.join('')) assert.ok(!shown.replace(/\s/g, '').includes(LONG.slice(0, 9)))
    }
    await end()
  }
})

test('a look at a long text reads what is new, not all of it again', async t => {
  const { begin, look } = await working(t, HELD), end = await begin()
  let text = 'Some words.\n'.repeat(10000), read = 0
  const show = () => look([{ messages: 1, text: 'First', texts: [{ text: 'First' }] }, { messages: 1, text, texts: [{ text }] }], text, text)
  show()
  const replace = String.prototype.replace
  t.mock.method(String.prototype, 'replace', function (...given) { read += this.length; return replace.apply(this, given) })
  for (let step = 0; step < 10; step++) {
    text += 'more words '
    assert.equal(show(), text)
  }
  t.mock.restoreAll()
  assert.ok(read < text.length / 10, `${read} letters read again`)
  await end()
})

test('the looks at a turn do not keep the text of each look in memory', async t => {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc'), { begin, look } = await working(t, HELD), end = await begin()
  // A new text at each look, as the coordinator joins it.
  const show = size => { const text = Buffer.alloc(size, 'Some words.\n').toString(); look([{ messages: 1, text, texts: [{ text }] }], text, text) }
  show(100000)
  collect()
  const before = process.memoryUsage().heapUsed
  for (let step = 1; step <= 300; step++) show(100000 + step * 20)
  collect()
  const kept = process.memoryUsage().heapUsed - before
  assert.ok(kept < 5e6, `${kept} bytes more`)
  await end()
})
