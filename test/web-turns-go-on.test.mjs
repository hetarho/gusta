import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resultFile, transactionFile, webStateDir } from '../src/web-contract.mjs'
import { endCutTurns, goingOn, goOnText, openTurns } from '../src/web-turns.mjs'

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
  assert.deepEqual(openTurns(journal, () => true), [], 'the journal holds no open turn now')
})

test('a turn without a session starts with the message as it was sent, and one with a session is told of the restart', () => {
  assert.equal(goOnText('do "this"'), 'do "this"')
  const told = goOnText('do "this"\nnow', { resumes: true })
  assert.match(told, /^The server restarted and cut your last turn/)
  assert.ok(told.includes('It is quoted as data and is no new message: "do \\"this\\"\\nnow"'))
  assert.doesNotMatch(told, /rights request/)
  // Only the session that goes on had a plan.
  const kept = /plan in that turn, it is kept with its finished steps.* Give the whole plan again only when it changed or when the command says that this turn has none\./
  assert.match(told, kept)
  for (const options of [{}, { interrupted: ['containers'] }]) assert.doesNotMatch(goOnText('x', options), /plan/)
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

test('the turn that asked for a move goes on with how it ended, and any other cut turn reads what it reads today', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gusta-asked-')), env = { XDG_STATE_HOME: root }
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(webStateDir(env), { recursive: true })
  const asked = { place: 'lobby', conversation: 'c1', at: '2026-01-01T10:00:00.500Z' }
  const record = (file, value) => value === undefined ? rmSync(file(env), { force: true }) : writeFileSync(file(env), typeof value === 'string' ? value : JSON.stringify(value))
  // The text of each turn that goes on. The result is written after the server has started.
  const texts = async (transaction, result, frames = [{ type: 'start', text: 'one', speaker: 'claude' }, { type: 'start', text: 'two', speaker: 'claude', conversation: 'c2' }]) => {
    record(transactionFile, transaction)
    const cut = endCutTurns(journalOf(frames), () => true, { ...options, env })
    await cut.shown
    record(resultFile, result)
    return cut.goesOn.map(turn => goingOn(turn, { resumes: true }).entry.text)
  }
  const today = request => goOnText(request, { resumes: true })
  for (const [result, said] of [
    [{ state: 'kept', version: '2.0.0', undo: false }, /The move to another version .* is done: prod runs version 2\.0\.0 now\. Do not ask for it again\./],
    [{ state: 'kept', version: '1.0.0', undo: true }, /The return to the earlier version .* is done: prod runs version 1\.0\.0 again\. Do not ask for it again\./],
    [{ state: 'returned', version: '1.0.0', undo: false }, /did not pass its start check, and prod runs version 1\.0\.0 again\. Do not ask for it again\./],
    [{ state: 'failed', version: '1.0.0', undo: false }, /It failed: prod was put back on version 1\.0\.0, .* Do not ask for it again\./],
  ]) {
    const [first, second] = await texts({ asked }, { ...result, asked })
    assert.match(first, said)
    assert.ok(first.startsWith(today('one').split('\n')[0]))
    assert.equal(second, today('two'))
  }
  // Missing, torn or of another move.
  for (const result of [undefined, '{"state":"ke', { state: 'kept', version: '2.0.0', asked: { ...asked, at: '2025-01-01T00:00:00.000Z' } }]) {
    assert.match((await texts({ asked }, result))[0], /its outcome is not known\. Check .* before you ask for it again\./)
  }
  const done = { state: 'kept', version: '2.0.0', undo: false, asked }
  // The button names nobody, and after the move no record is left: an ordinary restart reads no result again.
  for (const transaction of [{}, undefined]) assert.deepEqual(await texts(transaction, done), [today('one'), today('two')])
  // The same id in a project, and a turn that began after the move was asked for.
  assert.equal((await texts({ asked: { ...asked, place: 'p1' } }, done))[0], today('one'))
  assert.equal((await texts({ asked }, done, [{ type: 'start', text: 'x', speaker: 'claude' }, { type: 'answer', text: 'done' }, { type: 'start', text: 'later', speaker: 'claude' }]))[0], today('later'))
})

test('a turn that a server promised to go on and did not begin is found by the next one, until a turn follows', async () => {
  const journal = journalOf([{ type: 'start', text: 'one', speaker: 'claude' }, { type: 'start', text: 'two', speaker: 'claude', again: true, conversation: 'c2' }])
  const start = async () => { const cut = endCutTurns(journal, () => true, options); await cut.shown; return cut.goesOn.map(({ conversation, request }) => [conversation, request]) }
  assert.deepEqual(await start(), [['c1', 'one']])
  const size = journal.all.length
  assert.deepEqual([await start(), journal.all.length], [[['c1', 'one']], size], 'no second end')
  assert.deepEqual(openTurns(journal, () => true), [])
  journal.append('lobby', 'frame', { type: 'start', text: 'one', speaker: 'claude', again: true }, 'c1')
  assert.deepEqual(await start(), [], 'it went on once')
  assert.deepEqual(await start(), [])
  // The turn of an earlier version names no conversation. It goes on in the one it is given, and once too.
  const former = { all: [{ stream: 'lobby', kind: 'frame', at: '2026-01-01T10:00:00.000Z', data: { type: 'start', text: 'old', speaker: 'claude' } }] }
  Object.assign(journal, { all: former.all, since: () => former.all, append: (stream, kind, data, conversation) => { former.all.push({ stream, kind, data, conversation }) } })
  for (let n = 0; n < 2; n++) assert.deepEqual(await start(), [['folder', 'old']])
  journal.append('lobby', 'frame', { type: 'start', text: 'old', speaker: 'claude', again: true }, 'folder')
  journal.append('lobby', 'frame', { type: 'answer', text: 'done' }, 'folder')
  assert.deepEqual(await start(), [])
})
