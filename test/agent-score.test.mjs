import assert from 'node:assert/strict'
import test from 'node:test'
import { SCORE_RULE, scoreRoutes } from '../src/agent-score.mjs'

const candidate = (tool, more = {}) => ({ tool, account: 'default', model: null, tier: 3, pace: 21, fiveHour: null, unused: null, order: 0, ...more })
const opus = (more) => candidate('claude', { model: 'opus', ...more })
const neon = (more) => candidate('agy', { model: 'gemini-4-neon', order: 1, ...more })
const sol = (more) => candidate('codex', { model: 'gpt-6.2-sol', order: 2, ...more })
const score = (candidates, options) => scoreRoutes(candidates, { kind: 'code', minPace: 7, ...options })
const names = (list) => list.map(({ tool, account }) => account === 'default' ? tool : `${tool}/${account}`)
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} ${actual} is not ${expected}`)
const partsOf = (entry, options) => score([entry], options).ordered[0].parts

test('an account drops out by its pace, its five-hour share and what is left, each at its exact bound', () => {
  for (const [figures, reasons] of [
    [{ pace: 6.9 }, ['low-pace']], [{ pace: 6.9999 }, ['low-pace']], [{ pace: 7 }, null],
    [{ fiveHour: 90 }, ['five-hour-full']], [{ fiveHour: 89 }, null], [{ fiveHour: 89.99 }, null], [{ fiveHour: null }, null],
    [{ unused: 2.9 }, ['nearly-empty']], [{ unused: 0 }, ['nearly-empty']], [{ unused: 3 }, null], [{ unused: null }, null],
    [{ pace: null }, null],
    [{ pace: 1, fiveHour: 95, unused: 1 }, ['low-pace', 'five-hour-full', 'nearly-empty']],
  ]) {
    const { ordered, dropped } = score([opus(figures), sol()]), text = JSON.stringify(figures)
    assert.equal(names(ordered).includes('claude'), !reasons, text)
    assert.deepEqual(dropped.map((entry) => [entry.tool, entry.reasons]), reasons ? [['claude', reasons]] : [], text)
  }
  // 0 turns the drop by pace off, and an account without a pace drops like one of even use.
  assert.deepEqual(score([opus({ pace: 0 })], { minPace: 0 }).dropped, [])
  assert.deepEqual(names(score([opus({ pace: null }), sol()], { minPace: 15 }).dropped), ['claude'])
})

test('when all drop out the account with the highest pace runs', () => {
  const { ordered, dropped } = score([opus({ pace: 2 }), sol({ pace: 6 }), neon({ pace: 30, unused: 1, account: 'b' }), neon({ pace: 4 })])
  assert.deepEqual(names(ordered), ['agy/b', 'codex', 'agy', 'claude'])
  assert.deepEqual(ordered.map(({ lastResort }) => lastResort), [true, undefined, undefined, undefined])
  assert.equal(dropped.length, 4)
  assert.ok(ordered.every(({ score: total, parts }) => total > 0 && parts.room >= SCORE_RULE.room.low))
  assert.equal(score([opus({ pace: 2 }), sol()]).ordered[0].lastResort, undefined)
  assert.deepEqual(score([]), { ordered: [], dropped: [] })
})

test('room grows from the minimum pace to the full one and stays there', () => {
  for (const [pace, minPace, room] of [[7, 7, 0.85], [14, 7, 1], [21, 7, 1.15], [40, 7, 1.15], [0, 0, 0.85], [10.5, 0, 1], [21, 21, 1.15], [30, 25, 1.15]]) {
    near(partsOf(opus({ pace }), { minPace }).room, room, `${pace} of ${minPace}`)
  }
  assert.equal(partsOf(opus({ pace: null })).room, partsOf(opus({ pace: 100 / 7 })).room)
  near(partsOf(opus({ pace: null })).room, 0.85 + 0.3 * (100 / 7 - 7) / 14)
})

test('independence holds for the tool of the author and for a model of the same maker on another tool', () => {
  const claude = { tool: 'claude', model: 'sonnet' }, onAgy = (model) => candidate('agy', { model })
  for (const [entry, author, independence] of [
    [opus(), null, 1], [opus(), claude, 0.8], [onAgy('claude-opus-5-6'), claude, 0.8], [neon(), claude, 1], [sol(), claude, 1],
    [opus(), { tool: 'agy', model: 'claude-opus-5-6' }, 0.8], [neon(), { tool: 'agy', model: 'claude-opus-5-6' }, 0.8],
    // Without a known family only the tool counts.
    [onAgy('unheard'), { tool: 'codex', model: 'unheard' }, 1], [onAgy('unheard'), { tool: 'agy', model: null }, 0.8],
  ]) assert.equal(partsOf(entry, { kind: 'review', author }).independence, independence, JSON.stringify([entry.model, author]))
})

test('keeping and preference each raise the score of what they name', () => {
  const { ordered } = score([opus(), sol(), neon()], { current: 'codex', preferred: ({ tool, model }) => tool === 'agy' && model === 'gemini-4-neon' })
  const parts = Object.fromEntries(ordered.map((entry) => [entry.tool, [entry.parts.keeping, entry.parts.preference]]))
  assert.deepEqual(parts, { claude: [1, 1], codex: [1.1, 1], agy: [1, 1.1] })
  assert.equal(ordered.at(-1).tool, 'claude')
  for (const entry of ordered) near(entry.score, Object.values(entry.parts).reduce((a, b) => a * b, 1))
})

test('performance is the score in the kind, else the lowest of the class, else the lowest of the kind, else 1', () => {
  const ranking = { code: { 'opus@5.6': 90, 'opus@5.5': 88, 'sol@6.2': 70, 'terra@6.1': 60, 'sonnet@5.6': 65, 'luna@6': 20, 'helium@null': 30 }, review: { 'opus@5.7': 99 }, plan: {} }
  for (const [entry, performance, options] of [
    [candidate('claude', { model: 'claude-opus-5-6-20261101[1m]' }), 90], [candidate('agy', { model: 'claude-opus-5-5' }), 88], [sol(), 70],
    [candidate('agy', { model: 'gemini-helium', tier: 1 }), 30],
    // An alias is the newest version of its family. That one has no score in code.
    [opus(), 70],
    [neon(), 70], [candidate('claude', { tier: 2 }), 60], [candidate('claude', { model: 'haiku', tier: 1 }), 20],
    [candidate('claude', { model: 'fable', tier: 4 }), 20],
    [opus(), 1, { kind: 'plan' }], [opus(), 1, { kind: 'write' }], [opus(), 1, { ranking: null }], [opus(), 1, { ranking: {} }],
  ]) assert.equal(partsOf(entry, { ranking, ...options }).performance, performance, JSON.stringify([entry.model, entry.tier, options]))
})

test('a tie follows the order of the policy, then the order of registration', () => {
  assert.deepEqual(names(score([sol(), neon(), opus()]).ordered), ['claude', 'agy', 'codex'])
  assert.deepEqual(names(score([opus({ account: 'b' }), opus({ account: 'a' }), sol()]).ordered), ['claude/b', 'claude/a', 'codex'])
  // Raw scores are compared: a difference no screen shows is no tie.
  assert.deepEqual(names(score([opus({ pace: 14 }), sol({ pace: 14.0001 })]).ordered), ['codex', 'claude'])
})

test('for plan and write the smaller class goes first of equal scores, and every other kind keeps the order of the policy', () => {
  const seats = [candidate('claude', { model: 'opus', tier: 3 }), candidate('codex', { model: 'terra', tier: 2, order: 1 }), candidate('claude', { model: 'sonnet', tier: 2 })]
  const order = (kind, list = seats, options) => score(list, { kind, ...options }).ordered.map(({ model }) => model)
  for (const kind of ['plan', 'write']) {
    assert.deepEqual(order(kind), ['sonnet', 'terra', 'opus'], kind)
    // Only a tie: the larger class with the higher score goes first.
    assert.deepEqual(order(kind, seats, { ranking: { [kind]: { 'opus@5.6': 90, 'terra@6.1': 80, 'sonnet@5.6': 80 } } }), ['opus', 'sonnet', 'terra'], kind)
    // Also of accounts that all dropped out.
    assert.deepEqual(order(kind, seats.map((entry) => ({ ...entry, pace: 1 }))), ['sonnet', 'terra', 'opus'], kind)
  }
  for (const kind of ['orchestrate', 'code', 'screen', 'review', 'search']) assert.deepEqual(order(kind), ['opus', 'sonnet', 'terra'], kind)
})

test('the example of 261229: code stays on claude, and the review of its work goes to agy', () => {
  const candidates = [opus({ pace: 12.8 }), neon({ pace: 28.2 }), sol({ pace: 5.4 })]
  const ranking = { code: { 'opus@5.6': 95.8, 'neon@4': 78.3, 'sol@6.2': 100 }, review: { 'opus@5.6': 95.6, 'neon@4': 88.5, 'sol@6.2': 100 } }
  const code = score(candidates, { ranking }), review = score(candidates, { ranking, kind: 'review', author: { tool: 'claude', model: 'opus' } })
  assert.deepEqual([names(code.ordered), names(review.ordered)], [['claude', 'agy'], ['agy', 'claude']])
  for (const { dropped } of [code, review]) assert.deepEqual(dropped.map(({ tool, reasons }) => [tool, reasons]), [['codex', ['low-pace']]])
})

test('an unknown kind and a minimum pace that is no number throw', () => {
  for (const kind of [undefined, 'design', 'toString']) assert.throws(() => score([opus()], { kind }), /unknown kind/)
  for (const minPace of [undefined, '7', NaN]) assert.throws(() => score([opus()], { minPace }), /minimum pace/)
})
