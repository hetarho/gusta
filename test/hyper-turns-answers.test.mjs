import assert from 'node:assert/strict'
import test from 'node:test'
import { openTurns } from '../src/hyper-turns.mjs'

test('a cut turn keeps the answer that ended before its background work as a part of its own (ARCH-13)', () => {
  const frames = [
    { type: 'start', text: 'one', speaker: 'claude' },
    { type: 'progress', text: 'Start' },
    { type: 'answered', text: 'Started.', at: '2026-01-01T10:00:00.000Z' },
    { type: 'progress', text: '', activity: 'waiting' },
    { type: 'progress', text: 'It is' },
  ]
  const journal = { since: () => frames.map((data, index) => ({ stream: 'room:sample', kind: 'frame', at: `2026-01-01T09:59:0${index}.000Z`, data, conversation: 'c1' })) }
  const [turn] = openTurns(journal, () => true)
  assert.deepEqual(turn.parts, [{ messages: 1, text: 'Started.', at: '2026-01-01T10:00:00.000Z' }, { messages: 0, text: 'It is', start: '2026-01-01T10:00:00.000Z' }])
  assert.deepEqual([turn.request, turn.written], ['one', 'Started.\n\nIt is'])
})
