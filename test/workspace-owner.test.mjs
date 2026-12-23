import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gitOperation, inspectWorkspace, showMany } from '../src/workspace.mjs'
import { refusedGit } from './helpers/project-user.mjs'

test('Git in a folder of the project user runs as that user, with input too, and is still refused elsewhere', { skip: process.platform !== 'linux' }, async t => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-owner-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x'])
  const received = refusedGit(t)
  assert.equal((await inspectWorkspace({ targetRoot: root })).git.root, root)
  assert.equal(await gitOperation(root), null)
  assert.deepEqual(await showMany(root, ['HEAD:missing']), [null])
  assert.ok(received().some(line => line.endsWith('cat-file --batch')))
  // Without the project user the refusal stays.
  process.env.PATH = process.env.PATH.split(path.delimiter).slice(1).join(path.delimiter)
  await assert.rejects(inspectWorkspace({ targetRoot: root }), /dubious ownership/)
})
