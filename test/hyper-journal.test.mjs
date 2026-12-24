import assert from 'node:assert/strict'
import nodeFs, { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createJournal } from '../src/hyper-journal.mjs'

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-journal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'events')
}
const ids = events => events.map(event => event.id)
const newest = dir => path.join(dir, readdirSync(dir).sort().at(-1))

test('events get increasing ids, are read back by stream and survive a reopen', t => {
  const dir = folder(t)
  const options = { dir, clock: () => 0 }
  const journal = createJournal(options)
  assert.deepEqual(journal.since(0), [])
  assert.deepEqual([journal.append('lobby', 'frame', { text: '첫 줄\n둘째' }), journal.append('room:a', 'frame'), journal.append('system', 'rooms', {})], [1, 2, 3])
  const again = createJournal(options)
  assert.deepEqual(again.since(0, ['lobby']), [{ id: 1, at: '1970-01-01T00:00:00.000Z', stream: 'lobby', kind: 'frame', data: { text: '첫 줄\n둘째' } }])
  assert.deepEqual(ids(again.since(1, ['room:a', 'system'])), [2, 3])
  assert.equal(again.append('lobby', 'frame'), 4)
  assert.deepEqual(ids(again.since(3)), [4])
  assert.deepEqual(again.since(4), [])
})

test('an event names its conversation beside its data, and one without keeps its form', t => {
  const dir = folder(t), seen = []
  const journal = createJournal({ dir, clock: () => 0 })
  journal.subscribe(event => seen.push(event))
  journal.append('lobby', 'frame', { type: 'start' }, 'c1')
  journal.append('lobby', 'frame', { type: 'answer' })
  const at = '1970-01-01T00:00:00.000Z'
  const events = [
    { id: 1, at, stream: 'lobby', kind: 'frame', data: { type: 'start' }, conversation: 'c1' },
    { id: 2, at, stream: 'lobby', kind: 'frame', data: { type: 'answer' } },
  ]
  assert.deepEqual(seen, events)
  assert.deepEqual(createJournal({ dir }).since(0), events)
})

test('a torn or damaged end is cut and the next event takes its id', t => {
  const dir = folder(t)
  createJournal({ dir }).append('lobby', 'frame', 1)
  for (const tail of ['{"id":2,"at":"x","str', '\0\0\0\n', '{"id":2}']) {
    const whole = readFileSync(newest(dir), 'utf8')
    appendFileSync(newest(dir), tail)
    const journal = createJournal({ dir })
    assert.equal(readFileSync(newest(dir), 'utf8'), whole)
    assert.deepEqual(ids(journal.since(0)), [1])
  }
  assert.equal(createJournal({ dir }).append('lobby', 'frame', 2), 2)
  assert.deepEqual(ids(createJournal({ dir }).since(0)), [1, 2])
})

test('the limit drops the oldest file and ids keep growing after a reopen', t => {
  const dir = folder(t)
  const journal = createJournal({ dir, limit: 8 })
  for (let i = 0; i < 9; i++) journal.append('lobby', 'frame', i)
  assert.deepEqual(ids(journal.since(0)), [3, 4, 5, 6, 7, 8, 9])
  assert.equal(readdirSync(dir).length, 4)
  const again = createJournal({ dir, limit: 8 })
  assert.equal(again.append('lobby', 'frame'), 10)
  assert.deepEqual(ids(again.since(7)), [8, 9, 10])
})

test('subscribers see events in order, even when one appends, fails or leaves', async t => {
  const journal = createJournal({ dir: folder(t) })
  const seen = []
  const warned = new Promise(resolve => process.once('warning', resolve))
  const leave = journal.subscribe(event => {
    seen.push(['a', event.id])
    if (event.id === 1) journal.append('system', 'notice')
  })
  journal.subscribe(event => {
    seen.push(['b', event.id])
    if (event.id === 1) throw new Error('subscriber failed')
  })
  journal.append('lobby', 'frame')
  assert.deepEqual(seen, [['a', 1], ['b', 1], ['a', 2], ['b', 2]])
  assert.match((await warned).message, /subscriber failed/)
  leave()
  journal.append('lobby', 'frame')
  assert.deepEqual(seen.slice(4), [['b', 3]])
})

// Fails after `keep(text)` reached the disk. `stuck` also breaks every cleanup.
function faulty() {
  const fault = { keep: null, stuck: false }
  const write = name => (file, text, options) => {
    if (!fault.keep) return nodeFs[name](file, text, options)
    const kept = fault.keep(text)
    if (kept !== null) nodeFs[name](file, kept, options)
    throw new Error('ENOSPC')
  }
  const clean = name => (...args) => {
    if (fault.stuck) throw new Error('EIO')
    return nodeFs[name](...args)
  }
  return { fault, fs: { ...nodeFs, writeFileSync: write('writeFileSync'), appendFileSync: write('appendFileSync'), truncateSync: clean('truncateSync'), rmSync: clean('rmSync') } }
}
const failures = { nothing: () => null, half: text => text.slice(0, 5), 'no newline': text => text.replace(/\n$/, ''), whole: text => text }

for (const [place, stored] of [['rotation', 2], ['append', 3]]) {
  for (const [name, keep] of Object.entries(failures)) {
    for (const stuck of [false, true]) {
      test(`a failed ${place} (${name} written, cleanup ${stuck ? 'fails' : 'works'}) is never replayed`, t => {
        const dir = folder(t)
        const { fault, fs } = faulty()
        const options = { dir, limit: 8, fs } // two events per file
        const journal = createJournal(options)
        const kept = Array.from({ length: stored }, () => journal.append('lobby', 'frame', 'stored'))
        const before = readdirSync(dir)
        Object.assign(fault, { keep, stuck })
        assert.throws(() => journal.append('lobby', 'frame', 'failed'), /ENOSPC/)
        if (!stuck) assert.deepEqual(readdirSync(dir), before)
        assert.deepEqual(ids(journal.since(0)), kept)
        assert.deepEqual(ids(createJournal(options).since(0)), kept)
        Object.assign(fault, { keep: null, stuck: false })
        for (const next of [journal.append('lobby', 'frame', 'stored'), journal.append('lobby', 'frame', 'stored')]) kept.push(next)
        for (const reader of [journal, createJournal(options)]) {
          assert.deepEqual(reader.since(0).map(event => [event.id, event.data]), kept.map(id => [id, 'stored']))
        }
        assert.deepEqual(kept, kept.map((_, index) => index + 1))
      })
    }
  }
}

test('a rename that fails keeps the event out of the journal', t => {
  const dir = folder(t)
  const journal = createJournal({ dir, fs: { ...nodeFs, renameSync() { throw new Error('EIO') } } })
  assert.throws(() => journal.append('lobby', 'frame'), /EIO/)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(createJournal({ dir }).append('lobby', 'frame'), 1)
})

test('an old file that cannot be deleted stays readable, delivery goes on and deletion is retried', t => {
  const dir = folder(t)
  let locked = true
  const fs = { ...nodeFs, rmSync(...args) {
    if (locked) throw new Error('EACCES')
    nodeFs.rmSync(...args)
  } }
  const journal = createJournal({ dir, limit: 4, fs })
  const seen = []
  journal.subscribe(event => seen.push(event.id))
  for (let i = 0; i < 6; i++) journal.append('lobby', 'frame')
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6])
  assert.deepEqual(ids(journal.since(0)), seen)
  assert.deepEqual(ids(createJournal({ dir, limit: 4 }).since(0)), seen)
  locked = false
  journal.append('lobby', 'frame')
  assert.deepEqual(ids(journal.since(0)), [4, 5, 6, 7])
})

test('a subscriber may throw any value without stopping later events', t => {
  const journal = createJournal({ dir: folder(t) })
  const seen = []
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  const thrown = [null, undefined, Symbol('x'), Object.create(null), proxy, Object.assign(new Error(), { stack: Object.create(null) })]
  journal.subscribe(event => { throw thrown[event.id - 1] })
  journal.subscribe(event => seen.push(event.id))
  for (let i = 0; i < thrown.length; i++) journal.append('lobby', 'frame')
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6])
})
