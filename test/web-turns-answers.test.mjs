import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { endCutTurns, goingOn, openTurns } from '../src/web-turns.mjs'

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
  assert.equal(turn.answerDetails, undefined, 'an older journal establishes nothing from the speaker')
  assert.deepEqual(turn.parts, [{ messages: 1, text: 'Started.', at: '2026-01-01T10:00:00.000Z' }, { messages: 0, text: 'It is', start: '2026-01-01T10:00:00.000Z' }])
  assert.deepEqual([turn.request, turn.written], ['one', 'Started.\n\nIt is'])
})

test('replay and reopened history keep only checked, finished answers of the cut turn (WEB-67)', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-answers-')), dir = path.join(base, 'events')
  const root = path.join(base, 'project')
  mkdirSync(root)
  const previous = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(base, 'state')
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previous
    rmSync(base, { recursive: true, force: true })
  })
  const journal = createJournal({ dir }), env = { OPENAI_API_KEY: 'hidden-test-value' }
  const answerDetails = { tool: 'codex', model: 'gpt-5.4', effort: 'high' }
  const first = { type: 'answered', text: 'Done.', answerDetails }
  function start(stream, ...frames) {
    const id = randomUUID()
    journal.append(stream, 'frame', { type: 'start', text: 'go', speaker: 'claude' }, id)
    for (const frame of frames) journal.append(stream, 'frame', frame, id)
    return id
  }
  const room = start('room:a', first, { type: 'progress', text: 'Still writing' })
  const lobby = start('lobby', first)
  const several = start('room:a', first, { type: 'answered', text: 'More.', answerDetails: { effort: 'low', model: 'unknown' } },
    { type: 'answered', text: 'Last.', answerDetails: { tool: 'invalid' } })
  const hidden = start('lobby', { ...first, text: env.OPENAI_API_KEY })
  const restarted = createJournal({ dir })
  const cut = endCutTurns(restarted, () => true, { env, foldersOf: () => [root] })
  await cut.saved
  const replay = createJournal({ dir }).since(0)
  for (const [id, details, count] of [[room, answerDetails, 1], [lobby, answerDetails, 1], [several, { effort: 'low' }, 3], [hidden, undefined, undefined]]) {
    const frame = replay.find(event => event.conversation === id && event.data.cut).data
    const [turn] = (await (await openConversation(root, id)).read(id)).turns
    for (const item of [frame, turn]) {
      assert.deepEqual(item.answerDetails, details)
      assert.equal(item.completedAnswers, count)
      if (id === room) assert.deepEqual(item.parts, [{ messages: ['go'], text: 'Done.' }, { messages: [], text: 'Still writing' }])
      if (id === lobby) assert.deepEqual([item.parts, item.written], [undefined, 'Done.'])
      if (id === hidden) assert.equal(item.written, undefined)
    }
    const { entry } = goingOn(cut.goesOn.find(turn => turn.conversation === id))
    assert.equal(entry.text, 'go')
    assert.ok(!('answerDetails' in entry || 'completedAnswers' in entry))
  }
})
