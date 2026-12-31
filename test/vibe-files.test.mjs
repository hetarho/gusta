import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useFiles } from '../src/chat-files.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
const call = (cwd, ...args) => {
  const result = spawnSync(process.execPath, [cli, 'vibe', 'files', ...args], { cwd, encoding: 'utf8' })
  return { status: result.status, body: JSON.parse(result.stdout) }
}

test('files commands share a store across a clone and linked worktree', async t => {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'vibe-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repo = path.join(root, 'repo'), linked = path.join(root, 'linked')
  await mkdir(repo)
  git(repo, 'init', '-q')
  await writeFile(path.join(repo, 'sample.txt'), 'hello')
  await symlink('sample.txt', path.join(repo, 'link.txt'))
  const added = call(repo, 'add', 'link.txt')
  assert.equal(added.status, 0)
  assert.deepEqual({ ...added.body, id: 'id', label: 'label' }, { schemaVersion: 1, ok: true, id: 'id', name: 'link.txt', bytes: 5, label: 'label' })
  const folder = path.join(await realpath(path.join(repo, '.git')), 'gusta', 'v1', 'files')
  const file = path.join(folder, added.body.id, 'link.txt')
  assert.equal(added.body.label, `[File link.txt · ${file}]`)
  assert.equal(await readFile(file, 'utf8'), 'hello')
  assert.equal(call(repo, 'add', '.').status, 1)
  assert.equal(call(repo, 'add', 'missing').status, 1)
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial')
  git(repo, 'worktree', 'add', '-qb', 'other', linked)
  const listed = call(linked, 'list').body.files
  assert.equal(listed.length, 1)
  assert.equal(listed[0].path, file)
  assert.equal(listed[0].label, added.body.label)
  assert.equal(listed[0].conversation, null)
  assert.equal(listed[0].removed, false)
  assert.ok(Number.isFinite(Date.parse(listed[0].removesAt)))
  assert.deepEqual(call(linked, 'remove', added.body.id).body, { schemaVersion: 1, ok: true, id: added.body.id, removed: 1, freedBytes: 5 })
  assert.equal(call(repo, 'remove', added.body.id).body.freedBytes, 0)
  const removed = call(repo, 'list').body.files[0]
  assert.equal(removed.removed, true)
  assert.equal(removed.removesAt, null)
  assert.equal('path' in removed, false)
  assert.equal('label' in removed, false)
  const unknown = call(repo, 'remove', 'unknown')
  assert.equal(unknown.status, 1)
  assert.equal(unknown.body.code, 'FILE_NOT_FOUND')
  const sent = call(repo, 'add', 'sample.txt').body
  await useFiles({ folder, ids: [sent.id], conversation: 'conversation' })
  assert.equal(call(linked, 'remove', sent.id).status, 1)
  assert.equal((await readFile(path.join(folder, sent.id, sent.name), 'utf8')), 'hello')
})
