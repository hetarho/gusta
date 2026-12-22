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

test('a failed write leaves no half line and uses no id', t => {
  const dir = folder(t)
  let full = false
  const fs = { ...nodeFs, appendFileSync(file, line, options) {
    if (!full) return appendFileSync(file, line, options)
    appendFileSync(file, line.slice(0, 5), options)
    throw new Error('ENOSPC')
  } }
  const journal = createJournal({ dir, fs })
  journal.append('lobby', 'frame')
  full = true
  assert.throws(() => journal.append('lobby', 'frame'), /ENOSPC/)
  full = false
  assert.equal(journal.append('lobby', 'frame'), 2)
  assert.deepEqual(ids(journal.since(0)), [1, 2])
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

test('a failed rotation or cleanup keeps replay whole and the next event readable', t => {
  const dir = folder(t)
  let mode = ''
  const fail = () => { throw new Error('ENOSPC') }
  const fs = { ...nodeFs,
    writeFileSync(file, line, options) {
      if (mode === 'absent') fail()
      nodeFs.writeFileSync(file, mode === 'half' ? line.slice(0, 5) : line, options)
      if (mode === 'half') fail()
    },
    appendFileSync(file, line, options) {
      appendFileSync(file, mode ? line.slice(0, 5) : line, options)
      if (mode) fail()
    },
    truncateSync: (...args) => mode ? fail() : nodeFs.truncateSync(...args),
  }
  const journal = createJournal({ dir, limit: 8, fs })
  journal.append('lobby', 'frame')
  journal.append('lobby', 'frame')
  for (mode of ['absent', 'half']) {
    assert.throws(() => journal.append('lobby', 'frame'), /ENOSPC/)
    assert.deepEqual(ids(journal.since(0)), [1, 2])
  }
  mode = ''
  assert.equal(journal.append('lobby', 'frame'), 3)
  mode = 'half'
  assert.throws(() => journal.append('lobby', 'frame'), /ENOSPC/)
  mode = ''
  assert.equal(journal.append('lobby', 'frame'), 4)
  assert.deepEqual(ids(journal.since(0)), [1, 2, 3, 4])
  assert.deepEqual(ids(createJournal({ dir, limit: 8 }).since(0)), [1, 2, 3, 4])
})

test('an event written without its newline is not replayed and its retry takes the id', t => {
  const dir = folder(t)
  let broken = false
  const fail = () => { throw new Error('ENOSPC') }
  const fs = { ...nodeFs,
    appendFileSync(file, line, options) {
      appendFileSync(file, broken ? line.slice(0, -1) : line, options)
      if (broken) fail()
    },
    truncateSync: (...args) => broken ? fail() : nodeFs.truncateSync(...args),
  }
  const journal = createJournal({ dir, fs })
  journal.append('lobby', 'frame', 'first')
  broken = true
  assert.throws(() => journal.append('lobby', 'frame', 'failed'), /ENOSPC/)
  assert.deepEqual(ids(journal.since(0)), [1])
  broken = false
  assert.equal(journal.append('lobby', 'frame', 'retry'), 2)
  for (const reader of [journal, createJournal({ dir })]) {
    assert.deepEqual(reader.since(0).map(event => [event.id, event.data]), [[1, 'first'], [2, 'retry']])
  }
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
  const thrown = [null, undefined, Symbol('x'), Object.create(null)]
  journal.subscribe(event => { throw thrown[event.id - 1] })
  journal.subscribe(event => seen.push(event.id))
  for (const value of thrown) journal.append('lobby', 'frame', typeof value)
  assert.deepEqual(seen, [1, 2, 3, 4])
})
