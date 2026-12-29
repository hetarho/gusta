import test from 'node:test'
import assert from 'node:assert/strict'
import { readRanking, scoreLines, scoreRows } from '../src/route-score.mjs'
import { minPaceFromSettings } from '../src/agent-policy.mjs'

const parts = (given = {}) => ({ performance: 90, room: 1.0333, independence: 1, keeping: 1, preference: 1, ...given })

test('a result holds every account and one line per tool: its best account with the total, or why the tool dropped out', () => {
  const rows = scoreRows({
    candidates: [
      { tool: 'claude', account: 'work', model: 'opus', effort: 'high', total: 102.297, parts: parts({ preference: 1.1 }) },
      { tool: 'claude', account: 'home', model: 'opus', effort: 'high', total: 76.5, parts: parts({ room: 0.85 }) },
      { tool: 'codex', model: 'sol', effort: 'high', total: 80, parts: parts() },
      { tool: 'codex', model: 'terra', effort: 'high' },
    ],
    skipped: [{ option: { tool: 'codex', model: 'astra', effort: 'max' }, reason: 'effort-unsupported' }, { option: { tool: 'claude', account: 'home' }, reason: 'low-pace' },
      { option: { tool: 'codex' }, reason: 'five-hour-full' }, { option: { tool: 'agy' }, reason: 'not-logged-in' }],
  })
  assert.deepEqual(rows.map(({ tool, account, total, reasons }) => [tool, account, total, reasons]), [
    ['claude', 'work', 102.3, undefined], ['claude', 'home', 76.5, ['low-pace']], ['codex', 'default', 80, ['five-hour-full']], ['agy', undefined, undefined, ['not-logged-in']]])
  assert.deepEqual(scoreLines(rows), ['claude[work]/opus@high: 102.3 = 성능 90 × 여유 1.03 × 선호 1.1', 'codex: 제외 — default five-hour-full', 'agy: 제외 — not-logged-in'])
  assert.match(scoreLines(rows, { ranked: false })[0], /성능 90\(순위 없음\)/)
  // An answer without scores shows none.
  assert.deepEqual(scoreRows({ candidates: [{ tool: 'claude' }], skipped: [{ option: { tool: 'codex' }, reason: 'not-installed' }] }), [])
})

test('a ranking that cannot be read is null, and the minimum pace is the number of the setting', async () => {
  assert.equal(await readRanking(async () => { throw new Error('broken') }), null)
  assert.deepEqual(await readRanking(async () => ({ ranking: { scores: { code: {} } } })), { code: {} })
  assert.deepEqual([[{ key: 'agents-min-pace', value: '0' }], [{ key: 'agents-min-pace', value: '12.5' }], []].map(minPaceFromSettings), [0, 12.5, null])
})
