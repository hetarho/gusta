import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { vibePlanApply } from '../src/spec-apply.mjs'
import { sections, tableRows } from '../src/spec-format.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { git } from '../src/workspace.mjs'
import { fixture } from './helpers/landing-fixture.mjs'

const task = key => ({ key, title: key, decisions: ['ARCH-2'], goal: 'Use the rule.', acceptance: ['Unit check.'] })
const apply = (root, data, io = {}, commit = false) => vibePlanApply({ targetRoot: root, file: '-', commit }, {
  stdin: Readable.from([JSON.stringify({ schemaVersion: 1, ...data })]), ...io,
})
const runtime = '.git/gusta-plan-apply'
async function snapshot(root) {
  const files = {}
  for (const dir of ['spec', runtime]) {
    for (const entry of await readdir(path.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath ?? entry.path, entry.name)
      files[path.relative(root, file)] = await readFile(file)
    }
  }
  files.refs = await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/gusta/task-ids'])
  return files
}

test('each temporary write and rename, including the repeat receipt, rolls back and permits retry', async t => {
  const { root } = await fixture(t, [])
  await mkdir(path.join(root, runtime))
  // Three documents plus the receipt, each written and then renamed.
  for (let step = 1; step <= 8; step++) {
    const before = await snapshot(root)
    const data = { decisions: [{ domain: 'ARCH', base: step, text: 'Rule ' + step, change: 'Add rule' }], tasks: [task('check-' + step)] }
    let calls = 0
    const inject = fn => async (...args) => {
      if (++calls === step) throw new Error('injected failure')
      return fn(...args)
    }
    await assert.rejects(apply(root, data, { writeFile: inject(writeFile), rename: inject(rename) }), error => error.details.includes('injected failure'))
    assert.deepEqual(await snapshot(root), before)
    const retry = await apply(root, data)
    assert.equal(retry.files.length, 3)
    assert.equal(retry.revisions.ARCH, step + 1)
  }
})

test('a failed commit restores the checkout, receipt and reservations', async t => {
  const { root } = await fixture(t, [])
  await mkdir(path.join(root, runtime))
  const before = await snapshot(root), lock = path.join(root, '.git/index.lock')
  await writeFile(lock, '')
  const data = { tasks: [task('only')] }
  await assert.rejects(apply(root, data, {}, true), error => error.details.some(line => line.includes('index.lock')))
  await rm(lock)
  assert.deepEqual(await snapshot(root), before)
  assert.equal(await git(root, ['status', '--porcelain']), '')
  assert.equal((await apply(root, data)).tasks[0].id, 'T001')
})

test('a dead owner is reclaimed and overlapping calls read the latest STATE inside the lock', async t => {
  const { root } = await fixture(t, [])
  await mkdir(path.join(root, runtime))
  await writeFile(path.join(root, runtime, 'lock.control'), JSON.stringify({ pid: 0, host: os.hostname() }))
  const answers = await Promise.all(['one', 'two'].map(key => apply(root, { tasks: [task(key)] })))
  const rows = tableRows(sections(await readFile(path.join(root, 'spec/STATE.md'), 'utf8')).get('tasks'))
  assert.deepEqual(rows.map(row => row[0]), ['T001', 'T002'])
  for (const { tasks: [{ id, key }] } of answers) {
    assert.ok(rows.some(row => row[0] === id && row[1] === key))
    assert.ok((await readFile(path.join(root, `spec/tasks/${id}.${key}.md`), 'utf8')).includes(`# ${id} ${key}`))
  }
  const lint = await lintSpec({ targetRoot: root })
  assert.deepEqual([...lint.errors, ...lint.warnings], [])
})
