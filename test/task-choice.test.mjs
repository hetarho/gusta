import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { declaredFiles, declaredTouches, liveFiles, orderTasks, overlapping, sharedFiles, usualOrder } from '../src/task-choice.mjs'

const row = (tag, doing, files, more = {}) => ({ tag, host: 'host', doing, files, stale: false, ...more })
const files = (entries) => new Map(Object.entries(entries).map(([id, value]) => [id, declaredFiles(value)]))

test('a task that shares no file with a live session goes first, the rest keep the usual order', () => {
  const live = [row('aaaa', 'T009', ['src/a.mjs'])]
  assert.deepEqual(orderTasks(['T001', 'T002', 'T003', 'T004'], { live, files: files({ T001: 'src/a.mjs', T002: 'src/b.mjs', T003: 'src/', T004: 'src/c.mjs' }) }), ['T002', 'T004', 'T001', 'T003'])
  // All overlap: the usual order, nothing is held back.
  assert.deepEqual(orderTasks(['T001', 'T002'], { live, files: files({ T001: 'src/a.mjs', T002: 'src/' }) }), ['T001', 'T002'])
  assert.deepEqual(orderTasks(['T001', 'T002'], { files: files({ T001: 'src/a.mjs', T002: 'src/b.mjs' }) }), ['T001', 'T002'])
})

test('a task without declared files goes after one known to be free, and keeps its place when none is', () => {
  const live = [row('aaaa', 'T009', ['src/a.mjs'])]
  assert.deepEqual(orderTasks(['T001', 'T002', 'T003'], { live, files: files({ T001: '-', T002: 'src/a.mjs', T003: 'src/b.mjs' }) }), ['T003', 'T001', 'T002'])
  assert.deepEqual(orderTasks(['T001', 'T002'], { live, files: files({ T001: 'src/a.mjs', T002: '-' }) }), ['T001', 'T002'])
  assert.deepEqual(orderTasks(['T001', 'T002'], { live, files: files({ T001: '-', T002: 'src/a.mjs' }) }), ['T001', 'T002'])
  // Live work that declares nothing leaves nothing to avoid.
  assert.deepEqual(orderTasks(['T001', 'T002'], { live: [row('aaaa', 'T009', null)], files: files({ T001: '-', T002: 'src/b.mjs' }) }), ['T001', 'T002'])
})

test('the task next names leads the usual order only while it can run', () => {
  assert.deepEqual(usualOrder(['T001', 'T002', 'T003'], ['- gusta-implement-task T003 T002', '- gusta-implement-task T002']), ['T003', 'T001', 'T002'])
  for (const next of [undefined, ['- ask the owner', '- gusta-implement-task T002'], ['- gusta-implement-task T009']]) assert.deepEqual(usualOrder(['T001', 'T002'], next), ['T001', 'T002'])
})

test('a quiet session does not count, and the shared records never make work overlap', () => {
  const quiet = [row('aaaa', 'T009', ['src/a.mjs'], { stale: true })]
  assert.deepEqual(orderTasks(['T001', 'T002'], { live: quiet, files: files({ T001: 'src/a.mjs', T002: 'src/b.mjs' }) }), ['T001', 'T002'])
  assert.deepEqual(overlapping(['src/a.mjs'], quiet), [])
  assert.deepEqual(sharedFiles(['spec/STATE.md', 'spec/reports/', 'spec/reports/261201-a.md'], ['spec/STATE.md', 'spec/reports/', 'spec/']), [])
  // Of a directory and a file inside it, the file is named.
  assert.deepEqual(sharedFiles(['src/', 'docs/x.md'], ['src/a.mjs', 'docs/']), ['src/a.mjs', 'docs/x.md'])
  assert.deepEqual(overlapping(['src/a.mjs'], [row('aaaa', 'T009', ['src/']), row('bbbb', 'T008', ['src/b.mjs'])]), [{ task: 'T009', tag: 'aaaa', host: 'host', files: ['src/a.mjs'] }])
})

test('a task declares its files in this checkout, else on the plan branch', async (t) => {
  const { root } = await fixture(t, 2)
  await git(root, 'branch', 'planning')
  const context = { root, remote: null, branches: { plan: 'planning' } }
  await rm(path.join(root, 'spec/tasks/T001.example.md'))
  assert.deepEqual(await declaredTouches(context, 'T001'), ['src/'])
  await writeFile(path.join(root, 'spec/tasks/T002.example.md'), '# T002 Example\n> st:todo | touches:src/b.mjs src/c.mjs\n')
  assert.deepEqual(await declaredTouches(context, 'T002'), ['src/b.mjs', 'src/c.mjs'])
  assert.equal(await declaredTouches(context, 'T003'), null)
  assert.equal(await declaredTouches({ ...context, branches: {} }, 'T001'), null)
  const rows = await liveFiles(context, [{ tag: 'aaaa', doing: 'T002' }, { tag: 'bbbb', doing: '-' }, { tag: 'cccc', doing: 'T002', stale: true }])
  assert.deepEqual(rows.map((entry) => entry.files), [['src/b.mjs', 'src/c.mjs'], [], undefined])
})
