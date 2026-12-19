import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { MAX_INPUT, scoutFiles } from '../src/agent-files.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

test('scout batches only the named HEAD files, preserving order, literal paths and text checks', async t => {
  const { root, initial } = await fixture(t, 0)
  const files = [
    ['z [1].txt', '한글\n'], ['z 1.txt', 'unrequested'], ['empty', ''], ['same', '한글\n'],
    ['binary', Buffer.from([0])], ['invalid', Buffer.from([0xff])], ['big', 'x'.repeat(MAX_INPUT)],
  ]
  for (const [name, data] of files) await writeFile(path.join(root, name), data)
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'samples')
  await writeFile(path.join(root, 'same'), 'worktree only')
  const requested = ['z [1].txt', 'empty', 'same', 'z [1].txt']
  await assert.rejects(scoutFiles(root, requested, initial), /HEAD/)
  assert.deepEqual(await scoutFiles(root, requested), [
    { path: 'z [1].txt', content: '한글\n' }, { path: 'empty', content: '' }, { path: 'same', content: '한글\n' },
  ])
  for (const name of ['binary', 'invalid']) await assert.rejects(scoutFiles(root, ['same', name]), /UTF-8/)
  for (const name of ['missing', 'spec']) await assert.rejects(scoutFiles(root, ['same', name]), /일반 파일/)
  await assert.rejects(scoutFiles(root, ['big', 'same']), /범위/)
})
