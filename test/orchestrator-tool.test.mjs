import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { conversationTools, runnableLabels, scoreConversation, toolOrder } from '../src/orchestrator-tool.mjs'

const DAY = 86_400_000, NOW = Date.parse('2026-01-05T00:00:00Z'), at = new Date(NOW - 1000).toISOString()
const windowsOf = (pace, fiveHour) => {
  const percent = 100 - pace, resetAt = new Date(NOW + DAY).toISOString()
  return { percent, resetAt, windows: [{ spanMs: 7 * DAY, percent, resetAt },
    ...(fiveHour === undefined ? [] : [{ spanMs: 5 * 3_600_000, percent: fiveHour, resetAt: new Date(NOW + 3_600_000).toISOString() }])] }
}
// One day is left of the week, so the pace is the unused percent.
// `figures`: a pace in percent a day, [pace, five-hour share] or null for none, by tool or tool/account, in the order of
// the policy. `limited`: the keys that a recorded limit holds.
function score(figures, { limited = [], ...options } = {}) {
  const keys = Object.keys(figures), idOf = key => key.includes('/') ? key : `${key}/default`
  const tools = [...new Set(keys.map(key => key.split('/')[0]))].map(tool => ({ tool, labels: keys.filter(key => key.split('/')[0] === tool).map(key => idOf(key).split('/')[1]) }))
  const usage = Object.fromEntries(keys.filter(key => figures[key] !== null).map(key => [idOf(key), { at, ...windowsOf(...[figures[key]].flat()) }]))
  const entries = limited.map(key => ({ tool: idOf(key).split('/')[0], account: idOf(key).split('/')[1], reason: 'usage-limit', resetAt: new Date(NOW + DAY).toISOString() }))
  return scoreConversation({ tools, limits: { entries, usage }, now: NOW, ...options })
}
const first = (...input) => score(...input).scores[0]
const best = (...input) => first(...input).tool
const reasons = (...input) => Object.fromEntries(score(...input).scores.map(({ tool, account, reasons }) => [`${tool}/${account}`, reasons ?? []]))

test('a new conversation takes the highest score of the figures and of the ranking', () => {
  assert.equal(best({ claude: 10, codex: 18 }), 'codex')
  assert.equal(best({ claude: 21, codex: 90 }), 'claude', 'the room ends at 21, and a tie follows the policy')
  const ranking = { orchestrate: { 'fable@5.2': 100, 'astra@6.3': 80, 'opus@5.6': 60 } }
  assert.equal(best({ codex: null, claude: null }, { ranking }), 'claude', 'by the largest class of each tool')
  assert.equal(best({ codex: null, claude: null }, { ranking, models: { claude: 'opus' } }), 'codex', 'by the model that was chosen')
  const { kind, scores: [{ model, total, parts }] } = score({ claude: 21 }, { ranking, current: 'claude' })
  assert.deepEqual([kind, model, total, parts], ['orchestrate', null, 126.5, { performance: 100, room: 1.15, independence: 1, keeping: 1.1, preference: 1 }])
})

test('a conversation stays within the keeping factor, and the setting raises its tool without deciding alone', () => {
  // 1.0 x 1.1 at 14 a day against 1.086 at 18 and 1.15 at 21.
  assert.deepEqual([18, 21].map(pace => best({ claude: pace, codex: 14 }, { current: 'codex' })), ['codex', 'claude'])
  assert.deepEqual([18, 21].map(pace => best({ claude: pace, codex: 14 }, { preferred: 'codex' })), ['codex', 'claude'])
  // Both factors are alike, so the usage decides, and a tie stays.
  assert.deepEqual([13, 14, 16].map(pace => best({ claude: pace, codex: 14 }, { current: 'codex', preferred: 'claude' })), ['codex', 'codex', 'claude'])
})

test('without figures and a ranking the current tool stays, and a new conversation takes the tool of the setting, else the first of the policy', () => {
  const none = { claude: null, codex: null, agy: null }
  assert.deepEqual([{ current: 'agy', preferred: 'codex' }, { preferred: 'codex' }, { preferred: 'off' }, {}].map(options => best(none, options)), ['agy', 'codex', 'claude', 'claude'])
  assert.equal(scoreConversation({ tools: [{ tool: 'claude', labels: ['default'] }], limits: null, now: NOW }).scores[0].tool, 'claude')
})

test('an account drops out by its pace, its five hours, the switch rule or a limit, with the reason', () => {
  assert.deepEqual(reasons({ claude: 6.9, codex: [20, 90], agy: 8 }), { 'agy/default': [], 'claude/default': ['low-pace'], 'codex/default': ['five-hour-full'] })
  assert.equal(best({ claude: 9, codex: 8 }, { minPace: 10, current: 'codex' }), 'claude', 'with none left the highest pace runs')
  assert.equal(first({ claude: 5, codex: 6 }).lastResort, true)
  assert.equal(best({ claude: 5, codex: 6 }, { minPace: 0, current: 'claude' }), 'claude', '0 turns the drop by pace off')
  assert.deepEqual(reasons({ claude: 8, codex: 10 }, { switchAt: 91, current: 'claude' }), { 'codex/default': [], 'claude/default': ['over-switch'] })
  assert.deepEqual(reasons({ claude: 8, codex: 7.5 }, { switchAt: 60 }), { 'claude/default': [], 'codex/default': [] }, 'no other one is under it')
  assert.deepEqual(reasons({ claude: 20, codex: 2.9 }, { limited: ['claude'], current: 'claude' }), { 'codex/default': ['low-pace', 'nearly-empty'], 'claude/default': ['usage-limit'] })
  // Nothing can run: the current tool stays, then that of the setting.
  const all = { limited: ['claude', 'codex', 'agy'] }
  assert.deepEqual(toolOrder(score({ claude: 20, codex: 20, agy: 20 }, { ...all, current: 'agy', preferred: 'codex' })), ['agy', 'codex', 'claude'])
})

test('the best account stands for its tool, and a model of a group goes by the windows of its group', () => {
  const { tool, account } = first({ claude: 8, 'claude/backup': 19, codex: 14 })
  assert.deepEqual([tool, account], ['claude', 'backup'])
  const own = windowsOf(20, 95), group = windowsOf(5)
  const agy = model => scoreConversation({ tools: ['agy', 'claude'].map(tool => ({ tool, labels: ['default'] })), models: model && { agy: model }, now: NOW,
    limits: { entries: [], usage: { 'agy/default': { at, ...own, groups: [{ id: '3p', ...group }] } } } }).scores.find(({ tool }) => tool === 'agy').reasons
  assert.deepEqual([agy(), agy('gemini-neon'), agy('claude-opus-5-5')], [['five-hour-full'], ['five-hour-full'], ['low-pace']])
})

test('the accounts of a catalog that can run are neither signed out nor excluded nor refused', () => {
  const catalog = { tools: [{ tool: 'claude', accounts: ['default', 'a', 'b', 'c'].map(label => ({ label, loggedIn: label === 'a' ? false : null })) }] }
  assert.deepEqual(runnableLabels(catalog, 'claude', { excludedAccounts: ['claude/b'], signedOut: [{ tool: 'claude' }] }), ['c'])
  assert.deepEqual(runnableLabels(catalog, 'codex'), ['default'])
})

test('the tool of a conversation is stored, and a file without it or a damaged one says none', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-tools-')), file = path.join(folder, 'state/tools.json')
  t.after(() => rm(folder, { recursive: true, force: true }))
  const tools = conversationTools({ file })
  assert.equal(tools.get('app/one'), null)
  tools.set('app/one', 'codex')
  tools.set('app/two', 'claude')
  tools.set('other/one', 'agy')
  tools.set('app/two', null)
  const again = conversationTools({ file })
  assert.deepEqual(['app/one', 'app/two', 'other/one'].map(again.get), ['codex', null, 'agy'])
  again.forget('app')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { 'other/one': 'agy' })
  for (const text of ['{', 'null', '{"other/one":"unknown"}']) {
    await writeFile(file, text)
    assert.equal(conversationTools({ file }).get('other/one'), null)
  }
})
