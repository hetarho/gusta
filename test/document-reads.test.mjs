import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { headerReader } from '../src/document-headers.mjs'
import { setImmediate } from 'node:timers/promises'
import { quoteLine } from '../src/spec-format.mjs'
import { assembleTaskBoard } from '../src/task-board.mjs'

test('the first quote must start a line and ends at LF or the end of the file', () => {
  for (const [text, expected] of [
    ['', null], ['> ', ''], ['>  x \r\n> y', 'x'], ['a\r\n>  one | two  ', 'one | two'],
    ['a\r> x\u2028> y\u2029> z', null], [' > a\n>\tb\n> c\rd\n> e', 'c\rd'],
    ['\ufeff> x\n> y\n' + 'body\n'.repeat(1024), 'y'],
  ]) assert.equal(quoteLine(text), expected)
})

test('a split quote, UTF-8 character or late title is never taken for a complete header', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'gusta-header-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = 'task.md'
  const put = text => writeFile(path.join(root, file), text)
  const read = await headerReader(root, [file])
  const title = await headerReader(root, [file], /^# .+$/m)
  assert.equal(await read(file), null)
  for (const line of ['> ', '# Name\n> ', '> x\n# ']) {
    const text = line.padEnd(8191, 'a') + '🌱 끝\r\n'
    await put(text)
    assert.equal(await title(file), text)
    assert.equal(quoteLine(await read(file)), quoteLine(text))
  }
  await put('> value\n' + 'x'.repeat(8200) + '\n# Late title')
  assert.equal(await read(file), '> value\n')
  assert.match(await title(file), /# Late title$/)
  await put('# Example\r\n> st:todo\r\n' + 'body'.repeat(10000))
  assert.equal(await title(file), '# Example\r\n> st:todo\r\n')
  await put('> tail without newline')
  assert.equal(await read(file), '> tail without newline')
  await put('')
  assert.equal(await read(file), '')
})

test('a header buffer cannot contribute a previous document to a short or concurrent read', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'gusta-reuse-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const values = ['# heading\n> previous\n' + 'x'.repeat(8192), '', '# next\n', '> short', '한글\r\n> 새 값\r\n']
  const files = values.map((_, i) => `sample-${i}.md`)
  await Promise.all(files.map((file, i) => writeFile(path.join(root, file), values[i])))
  const read = await headerReader(root, files)
  const expected = ['# heading\n> previous\n', ...values.slice(1)]
  for (const [i, file] of files.entries()) assert.equal(await read(file), expected[i])
  assert.deepEqual(await Promise.all(files.map(read)), expected)
  const broken = await headerReader(root, files, { test() { throw new Error('bad title') } })
  await assert.rejects(broken(files[0]), /bad title/)
  assert.equal(await read(files[1]), '')
})

const names = Array.from({ length: 41 }, (_, n) => `T${String(n + 1).padStart(3, '0')}.sample.md`)

test('board document reads are bounded, ordered and complete before STATE is read', async () => {
  let active = 0, peak = 0, finished = 0
  const result = await assembleTaskBoard({ files: names, archive: [], read: async relative => {
    if (relative === 'spec/STATE.md') {
      assert.equal(finished, names.length)
      return null
    }
    const id = relative.split('/').pop().split('.')[0]
    peak = Math.max(peak, ++active)
    if (Number(id.slice(1)) % 2) await setImmediate()
    finished++
    active--
    return `> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/\n# ${id} Late title\n`
  } })
  assert.ok(peak > 1 && peak <= 16)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.tasks.map(t => t.file), names.map(name => 'spec/tasks/' + name))
  assert.ok(result.tasks.every(t => t.title === 'Late title'))
})

test('a later read failing faster cannot mask the first board error or start the next batch', async () => {
  const started = [], finished = []
  await assert.rejects(assembleTaskBoard({ files: names, archive: [], read: async file => {
    started.push(file)
    if (file.endsWith(names[0])) await setImmediate()
    finished.push(file)
    throw new Error(file)
  } }), { message: 'spec/tasks/' + names[0] })
  assert.ok(started.length <= 16)
  assert.equal(finished.length, started.length)
})
