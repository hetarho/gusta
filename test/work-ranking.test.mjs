import assert from 'node:assert/strict'
import test from 'node:test'
import { changedRankingKinds, KIND_WEIGHTS, WORK_KINDS, workRanking } from '../src/work-ranking.mjs'

const row = (family, version, board, rank, effort = 'high') => ({
  id: `arena:${board}:${family}:${version ?? '-'}:${effort}`,
  source: 'arena', board, family, version, effort, rank, date: '2027-01-08',
})
const tb = (family, version, value, effort = 'max') => ({
  family, version,
  figures: [{ source: 'terminal-bench', board: 'Terminal-Bench 4.1', value, effort, date: '2026-12-27' }],
})

test('WORK_KINDS and KIND_WEIGHTS define the seven kinds and sum to 100 each', () => {
  assert.deepEqual(WORK_KINDS, ['orchestrate', 'plan', 'write', 'code', 'screen', 'review', 'search'])
  for (const kind of WORK_KINDS) {
    const sum = Object.values(KIND_WEIGHTS[kind]).reduce((total, weight) => total + weight, 0)
    assert.equal(sum, 100, kind)
  }
})

test('workRanking scores models per kind by a table of cases', () => {
  const cases = [
    {
      name: 'rank 1 gives 100 across full weights',
      rows: [row('alpha', '1', 'agent_steerability', 1), row('alpha', '1', 'agent', 1), row('alpha', '1', 'agent_tool_efficiency', 1)],
      entries: [],
      kind: 'orchestrate',
      expected: { 'alpha@1': 100 },
    },
    {
      name: 'rank 11 gives 80',
      rows: [row('alpha', '1', 'text', 11), row('alpha', '1', 'document', 11)],
      entries: [],
      kind: 'write',
      expected: { 'alpha@1': 80 },
    },
    {
      name: 'rank 60 floors at 0',
      rows: [row('alpha', '1', 'text', 60), row('alpha', '1', 'document', 60)],
      entries: [],
      kind: 'write',
      expected: { 'alpha@1': 0 },
    },
    {
      name: 'rank 1 (100), rank 11 (80) and rank 60 (0) combine by kind weights',
      rows: [row('alpha', '1', 'agent_steerability', 1), row('alpha', '1', 'agent', 11), row('alpha', '1', 'agent_tool_efficiency', 60)],
      entries: [],
      kind: 'orchestrate',
      // (100*50 + 80*30 + 0*20) / 100 = 74
      expected: { 'alpha@1': 74 },
    },
    {
      name: 'Terminal-Bench value counts as its share of the best figure across all table entries',
      rows: [
        row('alpha', '1', 'agent_task_outcome', 1), row('alpha', '1', 'agent_tool_efficiency', 1),
        row('beta', '2', 'agent_task_outcome', 11), row('beta', '2', 'agent_tool_efficiency', 11),
      ],
      // gamma is only in the table, not in rows: its value sets the best (80), and gamma gets no score.
      entries: [tb('alpha', '1', 60), tb('beta', '2', 40), tb('gamma', '3', 80)],
      kind: 'code',
      // alpha: ((60/80)*100*50 + 100*30 + 100*20) / 100 = (3750 + 5000)/100 = 87.5 -> 88
      // beta: ((40/80)*100*50 + 80*30 + 80*20) / 100 = (2500 + 4000)/100 = 65
      expected: { 'alpha@1': 88, 'beta@2': 65 },
    },
    {
      name: 'missing board leaves its weight out and normalizes by remaining weight',
      rows: [row('alpha', '1', 'agent_tool_efficiency', 1), row('alpha', '1', 'agent', 11)],
      entries: [],
      kind: 'search',
      // search missing (weight 20 left out): (100*40 + 80*40) / 80 = 90
      expected: { 'alpha@1': 90 },
    },
    {
      name: 'half of the weight or less yields no score',
      rows: [
        // orchestrate: agent (30) + agent_tool_efficiency (20) = 50 -> excluded
        row('half', '1', 'agent', 1), row('half', '1', 'agent_tool_efficiency', 1),
        // orchestrate: agent_steerability (50) alone -> excluded
        row('one', '1', 'agent_steerability', 1),
        // orchestrate: agent_steerability (50) + agent_tool_efficiency (20) = 70 > 50 -> included
        row('enough', '1', 'agent_steerability', 1), row('enough', '1', 'agent_tool_efficiency', 11),
      ],
      entries: [],
      kind: 'orchestrate',
      // enough: (100*50 + 80*20) / 70 = 6600 / 70 = 94.285... -> 94
      expected: { 'enough@1': 94 },
    },
    {
      name: 'write with only document (40 <= 50) gets no score while text (60 > 50) does',
      rows: [row('doconly', '1', 'document', 1), row('textonly', '1', 'text', 11)],
      entries: [],
      kind: 'write',
      expected: { 'textonly@1': 80 },
    },
    {
      name: 'best figure among multiple efforts counts for both Arena and Terminal-Bench',
      rows: [
        row('multi', '1', 'agent', 20, 'low'),
        row('multi', '1', 'agent', 1, 'max'),
        row('multi', '1', 'agent_steerability', 11, 'medium'),
        row('multi', '1', 'agent_steerability', 30, 'low'),
      ],
      entries: [{
        family: 'multi', version: '1',
        figures: [
          { source: 'terminal-bench', board: 'Terminal-Bench 4.1', value: 40, effort: 'low', date: '2026-12-27' },
          { source: 'terminal-bench', board: 'Terminal-Bench 4.1', value: 80, effort: 'max', date: '2026-12-27' },
        ],
      }],
      kind: 'review',
      // TB best 80/80=100 (40), agent #1=100 (40), steering #11=80 (20) -> (4000+4000+1600)/100 = 96
      expected: { 'multi@1': 96 },
    },
    {
      name: 'single rounding at the end avoids double-rounding drift',
      rows: [row('drift', '1', 'agent_task_outcome', 2), row('drift', '1', 'agent_tool_efficiency', 2)],
      // TB = 65.8 / 70.3 * 100 = 93.59886...; (93.59886*50 + 98*30 + 98*20)/100 = 95.7994 -> 96
      // (If TB were pre-rounded to 94: (94*50 + 4900)/100 = 96; test a case where pre-rounding differs:
      //  TB = 35.4 / 70 * 100 = 50.5714... (pre-rounded 51). With outcome rank 1 (100, 30) and tools rank 1 (100, 20):
      //  unrounded: (50.5714*50 + 5000)/100 = 75.2857 -> 75; pre-rounded 51 -> 75.5 -> 76!)
      entries: [tb('drift', '1', 35.4), tb('leader', '1', 70)],
      kind: 'code',
      // (50.5714*50 + 98*50)/100 = (2528.57 + 4900)/100 = 74.2857 -> 74 (pre-rounded 51 -> 74.5 -> 75!)
      expected: { 'drift@1': 74 },
    },
    {
      name: 'null version uses family@null key',
      rows: [row('helium', null, 'text', 1), row('helium', null, 'document', 11)],
      entries: [],
      kind: 'write',
      // (100*60 + 80*40)/100 = 92
      expected: { 'helium@null': 92 },
    },
  ]

  for (const { name, rows, entries, kind, expected } of cases) {
    const result = workRanking(rows, entries)
    assert.deepEqual(Object.keys(result), WORK_KINDS, name)
    assert.deepEqual(result[kind], expected, name)
  }
})

test('changedRankingKinds reports only kinds whose ranked model order changed', () => {
  const before = Object.fromEntries(WORK_KINDS.map(kind => [kind, {}]))
  before.code = { 'opus@5.6': 95, 'sonnet@5.6': 90 }
  before.review = { 'opus@5.6': 92, 'astra@6.3': 88 }
  before.write = { 'astra@6.3': 100 }

  const after = structuredClone(before)
  // Same order with different scores: not reported.
  after.code = { 'opus@5.6': 94, 'sonnet@5.6': 85 }
  // Swapped order: reported.
  after.review = { 'astra@6.3': 93, 'opus@5.6': 90 }
  // Added model: reported.
  after.write = { 'astra@6.3': 100, 'neon@4': 94 }

  assert.deepEqual(changedRankingKinds(before, after), ['write', 'review'])
})
