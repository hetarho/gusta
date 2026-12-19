import test from 'node:test'
import assert from 'node:assert/strict'
import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { fixture, execute } from './helpers/vibe-fixture.mjs'
import { vibeBrief } from '../src/vibe-brief.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

test('a working-tree brief is read where the Git directory cannot be written, and the start record is kept where it can', async (t) => {
  const { root, initial } = await fixture(t, 1)
  const gitDir = path.join(root, '.git'), record = path.join(gitDir, 'gusta-task-start.json')
  const options = { targetRoot: root, task: 'T001' }
  await chmod(gitDir, 0o555)
  let readOnly
  // Permissions come back before the fixture's own cleanup removes the directory.
  try {
    // root, or a file system without modes, can still write: nothing to check there.
    const probe = path.join(gitDir, 'probe')
    if (await writeFile(probe, '').then(() => true, () => false)) {
      await rm(probe)
      return t.skip('this user can write into a directory without write permission')
    }
    readOnly = await vibeBrief(options)
    await assert.rejects(access(record), { code: 'ENOENT' })
    // The command a reviewer starts with, without --ref.
    assert.match((await execute(process.execPath, [cli, 'vibe', 'brief', 'T001', '--summary', '--target', root])).stdout, /view:summary/)
  } finally {
    await chmod(gitDir, 0o755)
  }
  assert.deepEqual(await vibeBrief(options), readOnly)
  assert.equal(await readFile(record, 'utf8'), JSON.stringify({ task: 'T001', diffBase: initial }))
})

test('a start record that fails for another reason still fails the read', async (t) => {
  const { root } = await fixture(t, 1)
  await mkdir(path.join(root, '.git/gusta-task-start.json'))
  await assert.rejects(vibeBrief({ targetRoot: root, task: 'T001' }), { code: 'EISDIR' })
})
