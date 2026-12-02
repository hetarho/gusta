import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { vibePrune } from '../src/prune.mjs'
import { archiveTask, git, machines, execute } from './helpers/vibe-fixture.mjs'

const doneTask = (id, ref) => `# ${id} example\n> st:done@261112 | ssot:ARCH-1 | base:ARCH@1 | dep:- | ref:${ref}\n\n## goal\nimplement ${id}\n\n## acceptance\n- [v] works\n\n## impl notes\n- -\n\n## result\n- outcome: done\n- at: -\n- verified: unit tests\n- limits: -\n`
const cite = async (root, file, ref) => {
  const where = path.join(root, 'spec/tasks', file)
  await writeFile(where, (await readFile(where, 'utf8')).replace('dep:-', `dep:- | ref:${ref}`))
}
// The prototype branches a clone and the remote hold (sketch/* and the one non-sketch reference).
const prototypes = (listing) => listing.split('\n').filter((name) => /^(sketch|proto)\//.test(name)).sort()
const heads = async (root) => prototypes(await git(root, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'))
const remoteHeads = async (remote) => prototypes((await execute('git', ['--git-dir', remote, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'], { encoding: 'utf8' })).stdout)

test('prune: sketch/ 시안 브랜치는 완료 태스크만 ref로 인용할 때 로컬·원격 모두 지우고, 인용 전·활성 인용·사용 중이면 보존한다', async (t) => {
  const { a, remote, temporary } = await machines(t)
  // Stage 3 kept prototypes: each a branch with its own (unmerged) commit, pushed to the remote.
  for (const name of ['sketch/alpha', 'sketch/beta', 'sketch/gamma', 'sketch/delta', 'sketch/epsilon', 'proto/x']) {
    await git(a, 'checkout', '-q', '-b', name, 'main')
    await writeFile(path.join(a, 'variant.txt'), `${name}\n`)
    await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', name)
  }
  await git(a, 'checkout', '-q', 'main')
  await git(a, 'push', '-q', 'origin', 'sketch/alpha', 'sketch/beta', 'sketch/gamma', 'sketch/delta', 'sketch/epsilon', 'proto/x')
  // epsilon lives only on the remote; delta is checked out in another worktree.
  await git(a, 'branch', '-D', 'sketch/epsilon')
  await git(a, 'worktree', 'add', '-q', path.join(temporary, 'delta'), 'sketch/delta')
  await cite(a, 'T001.first.md', 'sketch/alpha')
  await cite(a, 'T002.second.md', 'sketch/alpha')
  assert.equal(await archiveTask(a, 'T001'), true)
  await writeFile(path.join(a, 'spec/tasks/done/T003.third.md'), doneTask('T003', 'sketch/beta'))
  await writeFile(path.join(a, 'spec/tasks/done/T004.fourth.md'), doneTask('T004', 'sketch/delta'))
  await writeFile(path.join(a, 'spec/tasks/done/T005.fifth.md'), doneTask('T005', 'sketch/epsilon'))
  await writeFile(path.join(a, 'spec/tasks/done/T006.sixth.md'), doneTask('T006', 'proto/x'))
  await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'tasks cite the kept prototypes')

  let result = await vibePrune({ targetRoot: a })
  assert.deepEqual(result.pruned.filter((ref) => ref.includes('sketch/')).sort(), ['origin/sketch/beta', 'origin/sketch/epsilon', 'sketch/beta'])
  const reasons = Object.fromEntries(result.kept.filter((entry) => entry.ref?.startsWith('sketch/')).map((entry) => [entry.ref, entry.reason]))
  assert.match(reasons['sketch/alpha'], /활성 태스크 T002가 ref로 인용합니다/)
  assert.match(reasons['sketch/gamma'], /아직 이 시안을 ref로 인용한 태스크가 없습니다/)
  assert.match(reasons['sketch/delta'], /다른 작업 공간이 사용 중/)
  assert.deepEqual(await heads(a), ['proto/x', 'sketch/alpha', 'sketch/delta', 'sketch/gamma'])
  assert.deepEqual(await remoteHeads(remote), ['proto/x', 'sketch/alpha', 'sketch/delta', 'sketch/gamma'])

  // The last task citing alpha is done: alpha goes, on the remote too; a second sweep finds nothing more.
  assert.equal(await archiveTask(a, 'T002'), true)
  await git(a, 'add', '-A'); await git(a, 'commit', '-q', '-m', 'T002 done')
  result = await vibePrune({ targetRoot: a })
  assert.deepEqual(result.pruned.filter((ref) => ref.includes('sketch/')).sort(), ['origin/sketch/alpha', 'sketch/alpha'])
  assert.deepEqual(await heads(a), ['proto/x', 'sketch/delta', 'sketch/gamma'])
  assert.deepEqual(await remoteHeads(remote), ['proto/x', 'sketch/delta', 'sketch/gamma'])
  result = await vibePrune({ targetRoot: a })
  assert.deepEqual(result.pruned.filter((ref) => ref.includes('sketch/')), [])
  assert.deepEqual(result.kept.filter((entry) => entry.ref?.startsWith('sketch/')).map((entry) => entry.ref).sort(), ['sketch/delta', 'sketch/gamma'])
})
