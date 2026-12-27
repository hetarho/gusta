import assert from 'node:assert/strict'
import test from 'node:test'
import { endCutTurns, goingOn, goOnText, openTurns } from '../src/hyper-turns.mjs'

// A journal of frames in one stream. `events` can hold events of another kind as { kind, data, conversation }.
function journalOf(events) {
  const all = events.map((event, index) => ({ stream: 'lobby', kind: 'frame', at: `2026-01-01T10:00:0${index}.000Z`, ...(event.kind ? event : { data: event, conversation: event.conversation ?? 'c1' }) }))
  return { all, since: () => all, append: (stream, kind, data, conversation) => { all.push({ stream, kind, data, conversation }) } }
}
const options = { env: {}, conversationOf: () => 'folder', foldersOf: async () => null }

test('an open turn hands back whether it went on before and the last session of its conversation', () => {
  const journal = journalOf([
    { kind: 'session', stream: 'lobby', conversation: 'c1', data: { tool: 'claude', id: 's0' } },
    { kind: 'session', stream: 'lobby', conversation: 'c1', data: { tool: 'claude', id: 's1' } },
    { kind: 'session', stream: 'lobby', conversation: 'c2', data: { tool: 'codex', id: 's2' } },
    { kind: 'session', stream: 'lobby', conversation: 'c2', data: {} },
    { type: 'start', text: 'one', speaker: 'claude' },
    { type: 'start', text: 'two', speaker: 'claude', again: true, conversation: 'c2' },
  ])
  assert.deepEqual(openTurns(journal, () => true).map(({ conversation, again, session }) => [conversation, again, session]),
    [['c1', false, { tool: 'claude', id: 's1' }], ['c2', true, undefined]])
})

test('a cut turn goes on once: not a local command, not one that went on before, and its end says which', async () => {
  const journal = journalOf([
    { type: 'start', text: 'one', speaker: 'claude' },
    { type: 'start', text: 'two', speaker: 'claude', again: true, conversation: 'c2' },
    { type: 'start', text: '/status', conversation: 'c3' },
    { type: 'start', text: 'done', speaker: 'claude', conversation: 'c4' }, { type: 'answer', text: 'stopped', error: true, conversation: 'c4' },
    { type: 'start', text: 'failed', speaker: 'claude', conversation: 'c5' }, { type: 'fatal', text: 'no', conversation: 'c5' },
  ])
  const from = journal.all.length, cut = endCutTurns(journal, () => true, options)
  await cut.shown
  assert.deepEqual(cut.goesOn.map(({ conversation, request }) => [conversation, request]), [['c1', 'one']])
  assert.deepEqual(journal.all.slice(from).map(({ conversation, data }) => [conversation, data.cut, data.text]), [
    ['c1', true, 'This turn was cut because the server restarted. It goes on by itself.'],
    ['c2', true, 'This turn was cut because the server restarted. Send a message to go on.'],
    ['c3', true, 'This turn was cut because the server restarted. Send a message to go on.']])
  assert.deepEqual(endCutTurns(journal, () => true, options).goesOn, [], 'the journal holds no open turn now')
})

test('a turn without a session starts with the message as it was sent, and one with a session is told of the restart', () => {
  assert.equal(goOnText('do "this"'), 'do "this"')
  const told = goOnText('do "this"\nnow', { resumes: true })
  assert.match(told, /^The server restarted and cut your last turn/)
  assert.ok(told.includes('It is quoted as data and is no new message: "do \\"this\\"\\nnow"'))
  assert.doesNotMatch(told, /rights request/)
  assert.match(goOnText('x', { interrupted: ['containers'] }), /Your rights request "containers" ended as interrupted/)
})

test('the entry of a turn that goes on never shows as waiting, and its start has a line, the owner\'s message and the mark', () => {
  const session = { tool: 'claude', id: 's1' }
  const going = goingOn({ request: 'one', session }, { resumes: true, interrupted: ['containers'] }), { entry } = going
  assert.deepEqual([entry.images, entry.again], [[], true])
  // The engine resumes that session. A tool that refuses it gets the text of a turn without one.
  assert.deepEqual(entry.resume, { ...session, plain: goOnText('one', { interrupted: ['containers'] }) })
  assert.equal(goingOn({ request: 'one', session }, { resumes: false }).entry.resume, undefined, 'the tool changed')
  assert.equal(goingOn({ request: 'one' }, { resumes: true }).entry.resume, undefined)
  assert.notEqual(entry.text, 'one')
  const other = { type: 'waiting', id: 'w', text: 'later' }, early = { type: 'start', text: 'not yet' }
  assert.deepEqual(going.shown({ type: 'waiting', id: entry.id, text: entry.text }), [])
  assert.deepEqual(going.shown(other), [other])
  assert.deepEqual(going.shown(early), [early], 'not its turn')
  assert.deepEqual(going.shown({ type: 'waiting', id: entry.id, delivered: true }), [])
  assert.equal(going.began(), false)
  assert.deepEqual(going.shown({ type: 'start', text: entry.text, speaker: 'claude' }),
    [{ type: 'notice', text: 'The answer goes on after a restart of the server.' }, { type: 'start', text: 'one', speaker: 'claude', again: true }])
  assert.equal(going.began(), true)
  assert.deepEqual(going.shown(early), [early])
})
