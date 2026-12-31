import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { copyFile, FILE_LIMITS, filesIn, labelOf, listFiles, removeFile, saveFile, sweepFiles, useFiles } from '../src/chat-files.mjs'
import { ownProcess } from '../src/process-identity.mjs'

const MB = 1024 * 1024, DAY = 24 * 60 * 60 * 1000, START = Date.parse('2030-01-01T00:00:00Z')
const CONVERSATION = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222'
const unix = process.platform !== 'win32'

async function store(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { time: START }
  const folder = path.join(root, 'files')
  const save = (name = 'a.txt', content = 'abc', options) => saveFile({ folder, name, stream: Readable.from([Buffer.from(content)]), now: () => clock.time, ...options })
  return { root, folder, save, clock, now: () => clock.time }
}
// A sparse file among what was unpacked: it counts with its size and takes no room on the disk.
async function unpack(file, bytes, name = 'big') {
  const dir = path.join(path.dirname(file.path), 'unpacked')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, name), '')
  await truncate(path.join(dir, name), bytes)
}
const live = async folder => (await listFiles({ folder })).filter(file => !file.removedAt).map(file => file.name)
const mode = async file => (await stat(file)).mode & 0o777
const coded = code => error => error.code === code

test('a stream is saved under a new id with a safe name, private to its user', async t => {
  const { folder, save } = await store(t)
  const first = await save('../up\\dir/re[port]·\n.pdf'), second = await save('report.pdf')
  assert.equal(first.name, 'report.pdf')
  assert.notEqual(first.id, second.id)
  assert.equal(first.path, path.join(folder, first.id, 'report.pdf'))
  assert.deepEqual([first.bytes, first.conversation, first.removedAt, first.at, first.usedAt],
    [3, null, null, new Date(START).toISOString(), new Date(START).toISOString()])
  assert.equal(await readFile(first.path, 'utf8'), 'abc')
  if (unix) assert.deepEqual([await mode(path.dirname(first.path)), await mode(first.path), await mode(folder)], [0o700, 0o600, 0o700])
  assert.deepEqual((await readdir(folder)).sort(), [first.id, second.id].sort())
  for (const [given, kept] of [['', 'file'], ['a/', 'file'], ['..', 'file'], ['.', 'file'], ['File.json', 'file-File.json'], ['unpacked', 'file-unpacked']]) {
    assert.equal((await save(given)).name, kept, given)
  }
  const nested = path.join(folder, '..', 'runtime', 'files')
  await saveFile({ folder: nested, name: 'a', stream: Readable.from([]) })
  if (unix) assert.equal(await mode(path.dirname(nested)), 0o777 & ~process.umask())
  const long = await save(`${'x'.repeat(200)}.tar.gz`)
  assert.deepEqual([[...long.name].length, long.name.endsWith('.gz')], [120, true])
  // 120 letters of three bytes each are more than a file system takes for one name.
  const wide = await save(`${'가'.repeat(200)}.zip`)
  assert.ok(Buffer.byteLength(wide.name) <= 255 && wide.name.endsWith('.zip'))
})

test('a stream that passes the file limit is refused and leaves nothing behind', async t => {
  const { folder, now } = await store(t)
  const stream = bytes => Readable.from((function* () {
    for (let left = bytes; left > 0; left -= MB) yield Buffer.alloc(Math.min(left, MB))
  })())
  await assert.rejects(saveFile({ folder, name: 'a', stream: stream(FILE_LIMITS.bytes + 1), now }), coded('FILE_TOO_LARGE'))
  assert.deepEqual(await readdir(folder), [])
  assert.equal((await saveFile({ folder, name: 'a', stream: stream(FILE_LIMITS.bytes), now })).bytes, FILE_LIMITS.bytes)
})

test('a file goes 7 days after its last use, and one of a busy conversation stays', async t => {
  const { folder, save, clock, now } = await store(t)
  const unsent = await save('unsent'), sent = await save('sent'), busy = await save('busy')
  clock.time += 3 * DAY
  assert.deepEqual(await useFiles({ folder, ids: [sent.id], conversation: CONVERSATION, now }), { bound: 1, renewed: 1 })
  assert.deepEqual(await useFiles({ folder, ids: [busy.id, sent.id, 'nothing'], conversation: OTHER, now }), { bound: 1, renewed: 1 })
  clock.time = START + FILE_LIMITS.keepMs - 1
  assert.deepEqual(await sweepFiles({ folder, busy: [], now }), { removed: 0, freedBytes: 0 })
  clock.time += 1
  assert.deepEqual(await sweepFiles({ folder, busy: [], now }), { removed: 1, freedBytes: 3 })
  assert.deepEqual((await live(folder)).sort(), ['busy', 'sent'])
  assert.ok(!existsSync(unsent.path))
  // A later message of the conversation renews all its files.
  clock.time = START + 8 * DAY
  assert.deepEqual(await useFiles({ folder, ids: [], conversation: CONVERSATION, now }), { bound: 0, renewed: 1 })
  clock.time = START + 3 * DAY + FILE_LIMITS.keepMs
  // Without the list of the busy conversations no file of a conversation goes.
  assert.equal((await sweepFiles({ folder, now })).removed, 0)
  assert.equal((await sweepFiles({ folder, busy: [OTHER], now })).removed, 0)
  assert.equal((await sweepFiles({ folder, busy: [], now })).removed, 1)
  assert.deepEqual(await live(folder), ['sent'])
  const gone = (await listFiles({ folder })).find(file => file.id === busy.id)
  assert.deepEqual([gone.name, gone.removedAt], ['busy', new Date(clock.time).toISOString()])
  clock.time += 90 * DAY
  await sweepFiles({ folder, busy: [CONVERSATION], now })
  assert.deepEqual((await listFiles({ folder })).map(file => file.name), ['sent'])
})

test('a sweep removes a half-written folder after an hour and leaves a folder it cannot read', async t => {
  const { folder, save, clock, now } = await store(t)
  await save()
  const part = path.join(folder, '.part-x'), damaged = path.join(folder, '33333333-3333-4333-8333-333333333333')
  await mkdir(part)
  await mkdir(damaged)
  await writeFile(path.join(part, 'a'), 'a')
  await writeFile(path.join(damaged, 'file.json'), '{')
  await utimes(part, new Date(START), new Date(START))
  await utimes(path.join(part, 'a'), new Date(START), new Date(START))
  clock.time = START + 60 * 60 * 1000
  await sweepFiles({ folder, busy: [], now })
  assert.ok(existsSync(part))
  clock.time += 1
  await sweepFiles({ folder, busy: [], now })
  assert.deepEqual([existsSync(part), existsSync(damaged), (await listFiles({ folder })).length], [false, true, 1])
})

test('a new file that does not fit removes the files used longest ago first', async t => {
  const { folder, save, clock, now } = await store(t)
  const half = FILE_LIMITS.total / 2
  const older = await save('older')
  await unpack(older, half - 10)
  clock.time += DAY
  const newer = await save('newer')
  await unpack(newer, half - 10)
  clock.time += DAY
  await save('fits', 'x'.repeat(14))
  assert.deepEqual((await live(folder)).sort(), ['fits', 'newer', 'older'])
  await save('more')
  assert.deepEqual((await live(folder)).sort(), ['fits', 'more', 'newer'])
  assert.ok(!existsSync(path.join(path.dirname(older.path), 'unpacked')))
  await useFiles({ folder, ids: [newer.id], conversation: CONVERSATION, now })
  await unpack(newer, FILE_LIMITS.total - 30)
  // Only protected files would be left to make room for these bytes, so not even the others go.
  const before = await live(folder)
  await assert.rejects(save('late', 'x'.repeat(40), { busy: [CONVERSATION] }), coded('FILE_NO_ROOM'))
  await assert.rejects(save('late', 'x'.repeat(40)), coded('FILE_NO_ROOM'))
  assert.deepEqual(await live(folder), before)
  assert.equal((await readdir(folder)).filter(name => name.startsWith('.')).length, 0)
  await save('late', 'x'.repeat(40), { busy: [] })
  assert.deepEqual((await live(folder)).sort(), ['fits', 'late', 'more'])
})

test('two saves at once do not pass the total together, and an abandoned lock is taken over', async t => {
  const { folder, save } = await store(t)
  const big = await save('big')
  await unpack(big, FILE_LIMITS.total - 8)
  await useFiles({ folder, ids: [big.id], conversation: CONVERSATION })
  await writeFile(path.join(folder, '.store.lock'), JSON.stringify({ pid: 2 ** 30, space: ownProcess.space }))
  const both = await Promise.all([save('one', '12345', { busy: [CONVERSATION] }), save('two', '12345', { busy: [CONVERSATION] })])
  // Either fits alone, so the later one takes the place of the earlier one, which was never sent.
  assert.equal(both.length, 2)
  assert.equal((await live(folder)).length, 2)
  assert.equal((await readdir(folder)).filter(name => name.startsWith('.')).length, 0)
})

test('a symbolic link counts as itself and is never followed', { skip: !unix }, async t => {
  const { root, folder, save, now } = await store(t)
  const outside = path.join(root, 'outside')
  await mkdir(outside)
  await writeFile(path.join(outside, 'kept'), '')
  await truncate(path.join(outside, 'kept'), FILE_LIMITS.total)
  const file = await save()
  await unpack(file, 100)
  const unpacked = path.join(path.dirname(file.path), 'unpacked')
  await symlink(outside, path.join(unpacked, 'folder'))
  await symlink(path.join(outside, 'kept'), path.join(unpacked, 'file'))
  // An archive can hold a folder that its owner may not change.
  await mkdir(path.join(unpacked, 'shut'))
  await writeFile(path.join(unpacked, 'shut', 'in'), 'in')
  await chmod(path.join(unpacked, 'shut'), 0o500)
  // Followed, the links would leave no room.
  await save('next')
  assert.deepEqual((await live(folder)).sort(), ['a.txt', 'next'])
  const links = outside.length + path.join(outside, 'kept').length
  assert.deepEqual(await removeFile({ folder, id: file.id, now }), { removed: 1, freedBytes: 3 + 100 + 2 + links })
  assert.deepEqual(await readdir(path.dirname(file.path)), ['file.json'])
  assert.equal((await stat(path.join(outside, 'kept'))).size, FILE_LIMITS.total)
  assert.deepEqual(await removeFile({ folder, id: file.id, now }), { removed: 0, freedBytes: 0 })
  for (const id of ['../outside', '44444444-4444-4444-8444-444444444444']) await assert.rejects(removeFile({ folder, id }), coded('FILE_NOT_FOUND'))
})

test('a copy is the uploaded file alone, as new', async t => {
  const { root, save, clock, now } = await store(t)
  const file = await save('a.zip')
  await unpack(file, 100)
  await useFiles({ folder: path.dirname(path.dirname(file.path)), ids: [file.id], conversation: CONVERSATION, now })
  clock.time += DAY
  const folder = path.join(root, 'project'), from = path.dirname(path.dirname(file.path))
  const copy = await copyFile({ from, id: file.id, folder, now })
  assert.deepEqual([copy.name, copy.bytes, copy.conversation, copy.at], ['a.zip', 3, null, new Date(clock.time).toISOString()])
  assert.notEqual(copy.id, file.id)
  assert.deepEqual((await readdir(path.dirname(copy.path))).sort(), ['a.zip', 'file.json'])
  await removeFile({ folder: from, id: file.id, now })
  await assert.rejects(copyFile({ from, id: file.id, folder, now }), coded('FILE_NOT_FOUND'))
})

test('the label of a file is read back, and text that only looks like one gives no file', async t => {
  const { folder, save } = await store(t)
  const one = await save('a b.txt'), two = await save('보고 (1).pdf')
  const read = ({ id, name, path }) => ({ id, name, path })
  const labels = `${labelOf(one)}\n${labelOf(two)}`
  assert.deepEqual(filesIn(`Look at these.\n\n${labels}\n${labelOf(one)}\n`, { folder }), [read(two), read(one)].reverse())
  assert.deepEqual(filesIn(labelOf(one)), [read(one)])
  assert.deepEqual(filesIn(`${labelOf(one)}\nand then text`), [])
  assert.deepEqual(filesIn(`${labelOf(one)}\nbroken\n${labelOf(two)}`), [read(two)])
  assert.deepEqual(filesIn(labelOf(one), { folder: path.join(folder, 'other') }), [])
  for (const line of [
    `> ${labelOf(one)}`, `${labelOf(one)} and more`, '[File a · a]', `[File a · ${path.join(folder, 'no-id', 'a')}]`,
    `[File other · ${one.path}]`, `[File a b.txt · ${folder}${path.sep}x${path.sep}..${path.sep}${one.id}${path.sep}a b.txt]`,
    `[File file.json · ${path.join(folder, one.id, 'file.json')}]`, `[Photo a b.txt · ${one.path}]`,
  ]) assert.deepEqual(filesIn(line), [], line)
  assert.deepEqual(filesIn(undefined), [])
})
