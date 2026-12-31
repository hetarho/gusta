import assert from 'node:assert/strict'
import path from 'node:path'
import { Readable } from 'node:stream'
import { writeFile } from 'node:fs/promises'
import test from 'node:test'
import { FILE_LIMITS, listFiles, saveFile, sweepFiles, useFiles } from '../src/chat-files.mjs'
import { vibePrune } from '../src/prune.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { git, machines } from './helpers/vibe-fixture.mjs'
import { createConversations } from '../src/web-conversations.mjs'

test('a stored active run without an engine protects expired files', async t => {
  const { a: root } = await machines(t)
  const folder = path.join(runtimeRoot(await inspectWorkspace({ targetRoot: root })), 'files')
  const start = Date.parse('2030-01-01T00:00:00Z'), now = () => start + FILE_LIMITS.keepMs
  const file = await saveFile({ folder, name: 'run.txt', stream: Readable.from(['abc']), now: () => start })
  await useFiles({ folder, ids: [file.id], conversation: 'run', now: () => start })
  const journal = { since: () => [], subscribe: () => () => {}, append() {} }
  const service = createConversations({ dir: path.join(root, 'state'), journal, store: async () => ({ list: async () => ({ conversations: [{ id: 'run' }] }), runs: async id => id === 'run' }) })
  service.waitingSource('rooms', () => [])
  assert.deepEqual(await sweepFiles({ folder, busy: await service.busy('room:p1'), now }), { removed: 0, freedBytes: 0 })
  await service.dispose()
})

test('prune counts expired files, protects busy conversations and skips comparisons', async t => {
  const { a: root } = await machines(t)
  const workspace = await inspectWorkspace({ targetRoot: root })
  const folder = path.join(runtimeRoot(workspace), 'files')
  const start = Date.parse('2030-01-01T00:00:00Z'), now = () => start + FILE_LIMITS.keepMs
  const save = name => saveFile({ folder, name, stream: Readable.from(['abc']), now: () => start })
  const unsent = await save('unsent'), idle = await save('idle'), busy = await save('busy')
  await useFiles({ folder, ids: [idle.id], conversation: 'idle', now: () => start })
  await useFiles({ folder, ids: [busy.id], conversation: 'busy', now: () => start })
  const calls = [], options = { targetRoot: root, now, git: async (...args) => calls.push(args) }
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n- prune-branches: false\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'settings')
  await vibePrune({ ...options, comparisons: true })
  assert.equal((await listFiles({ folder })).filter(file => file.removedAt).length, 0)
  const first = await vibePrune(options)
  assert.equal(first.files, 1)
  assert.match(first.summary, /첨부 파일 1 · 1 KB 확보/)
  assert.equal(first.freedBytes, 3)
  assert.equal(calls.length, 0)
  const second = await vibePrune({ ...options, busyConversations: ['busy'] })
  assert.equal(second.files, 1)
  assert.deepEqual((await listFiles({ folder })).filter(file => !file.removedAt).map(file => file.id), [busy.id])
  const again = await save('again')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n- prune-branches: true\n')
  const third = await vibePrune({ ...options, busyConversations: ['busy'] })
  assert.equal(third.files, 1)
  assert.equal((await listFiles({ folder })).find(file => file.id === again.id).removedAt !== null, true)
  assert.equal((await listFiles({ folder })).find(file => file.id === unsent.id).removedAt !== null, true)
})
