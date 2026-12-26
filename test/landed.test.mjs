import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { landedState, worktreeClean } from '../src/landed.mjs'

const execute = promisify(execFile)
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const git = async (cwd, args) => (await execute('git', ['-C', cwd, ...args], { encoding: 'utf8', env })).stdout

// A repository with `main` (base.txt) and `work` branched from it with two commits (a.txt, b.txt), checked out on main.
async function repository(t) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'gusta-landed-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const commit = async (file, text, message = file) => {
    await writeFile(path.join(cwd, file), text)
    await git(cwd, ['add', '-A']); await git(cwd, ['commit', '-q', '-m', message])
  }
  await git(cwd, ['init', '-q', '-b', 'main'])
  await commit('base.txt', 'base\n')
  await git(cwd, ['checkout', '-q', '-b', 'work'])
  await commit('a.txt', 'a\n'); await commit('b.txt', 'b\n')
  await git(cwd, ['checkout', '-q', 'main'])
  return { cwd, commit }
}
const state = cwd => landedState({ cwd, branch: 'work', land: 'main', git })

test('landedState: a merge landing holds every commit of the branch', async (t) => {
  const { cwd, commit } = await repository(t)
  await commit('other.txt', 'other\n')
  await git(cwd, ['merge', '-q', '--no-ff', '-m', 'merge work', 'work'])
  assert.deepEqual(await state(cwd), { state: 'landed', empty: true, commits: 0 })
})

test('landedState: a branch with nothing beyond land has landed, also when land moved on', async (t) => {
  const { cwd, commit } = await repository(t)
  await git(cwd, ['branch', 'fresh'])
  await commit('other.txt', 'other\n')
  assert.deepEqual(await landedState({ cwd, branch: 'fresh', land: 'main', git }), { state: 'landed', empty: true, commits: 0 })
})

test('landedState: a squash landing holds the same changes in one commit', async (t) => {
  const { cwd, commit } = await repository(t)
  await commit('other.txt', 'other\n')
  await git(cwd, ['merge', '-q', '--squash', 'work']); await git(cwd, ['commit', '-q', '-m', 'squash work'])
  await commit('later.txt', 'later\n')
  assert.deepEqual(await state(cwd), { state: 'landed', empty: false, commits: 2 })
})

test('landedState: a rebase landing holds the same patches, also after land changed those files again', async (t) => {
  const { cwd, commit } = await repository(t)
  await commit('other.txt', 'other\n')
  await git(cwd, ['cherry-pick', 'work~1', 'work'])
  await commit('a.txt', 'a changed later\n', 'later edit')
  assert.deepEqual(await state(cwd), { state: 'landed', empty: false, commits: 2 })
})

test('landedState: a change made in a merge commit of the branch keeps it ahead when only its patches landed', async (t) => {
  // work merges main; main then takes the two ordinary commits of work, so `git cherry` matches every patch.
  const build = async (resolve) => {
    const { cwd, commit } = await repository(t)
    await commit('other.txt', 'other\n')
    await git(cwd, ['checkout', '-q', 'work'])
    await git(cwd, ['merge', '-q', '--no-ff', '--no-commit', 'main'])
    if (resolve) { await writeFile(path.join(cwd, 'a.txt'), 'a\nadded while merging\n'); await git(cwd, ['add', '-A']) }
    await git(cwd, ['commit', '-q', '-m', 'merge main'])
    await git(cwd, ['checkout', '-q', 'main'])
    await git(cwd, ['cherry-pick', 'work^1~1', 'work^1'])
    assert.match(await git(cwd, ['cherry', 'main', 'work']), /^(- [0-9a-f]+\n)+$/)
    return cwd
  }
  assert.deepEqual(await state(await build(true)), { state: 'ahead', empty: false, commits: 3 })
  assert.deepEqual(await state(await build(false)), { state: 'landed', empty: false, commits: 3 })
})

test('landedState: one change land lacks keeps the branch ahead', async (t) => {
  const { cwd, commit } = await repository(t)
  assert.deepEqual(await state(cwd), { state: 'ahead', empty: false, commits: 2 })
  // Squash-landed, then one more commit on the branch.
  await git(cwd, ['merge', '-q', '--squash', 'work']); await git(cwd, ['commit', '-q', '-m', 'squash work'])
  await git(cwd, ['checkout', '-q', 'work']); await commit('c.txt', 'c\n'); await git(cwd, ['checkout', '-q', 'main'])
  assert.deepEqual(await state(cwd), { state: 'ahead', empty: false, commits: 3 })
})

test('landedState: a change that conflicts with land is ahead, and a landing land reverted is ahead', async (t) => {
  const { cwd, commit } = await repository(t)
  await commit('a.txt', 'different\n', 'land writes a.txt its own way')
  assert.equal((await state(cwd)).state, 'ahead')
  const second = await repository(t)
  await git(second.cwd, ['merge', '-q', '--squash', 'work']); await git(second.cwd, ['commit', '-q', '-m', 'squash work'])
  await git(second.cwd, ['revert', '--no-edit', 'HEAD'])
  assert.equal((await state(second.cwd)).state, 'ahead')
})

test('landedState: a failing Git command is unknown, never landed', async (t) => {
  const { cwd } = await repository(t)
  const unknown = { state: 'unknown', empty: false, commits: 0 }
  assert.deepEqual(await landedState({ cwd, branch: 'gone', land: 'main', git }), unknown)
  assert.deepEqual(await landedState({ cwd, branch: 'work', land: 'nowhere', git }), unknown)
  assert.deepEqual(await landedState({ cwd, branch: 'work', land: null, git }), unknown)
  assert.deepEqual(await landedState({ cwd: path.join(cwd, 'missing'), branch: 'work', land: 'main', git }), unknown)
  // Each later command failing (no exit status, as a runner under another user may report it).
  for (const failing of ['rev-list', 'cherry', 'merge-tree']) {
    const broken = (dir, args) => args[0] === failing ? Promise.reject(new Error('git failed')) : git(dir, args)
    assert.deepEqual(await landedState({ cwd, branch: 'work', land: 'main', git: broken }), unknown, failing)
  }
  const silent = async () => ''
  assert.equal((await landedState({ cwd, branch: 'work', land: 'main', git: silent })).state, 'unknown')
})

test('worktreeClean: changed and untracked files are not clean, ignored files are', async (t) => {
  const { cwd, commit } = await repository(t)
  await commit('.gitignore', 'ignored/\n*.log\n')
  assert.equal(await worktreeClean({ cwd, git }), true)
  await writeFile(path.join(cwd, 'run.log'), 'ignored\n')
  assert.equal(await worktreeClean({ cwd, git }), true)
  await writeFile(path.join(cwd, 'new.txt'), 'untracked\n')
  assert.equal(await worktreeClean({ cwd, git }), false)
  await rm(path.join(cwd, 'new.txt'))
  await writeFile(path.join(cwd, 'base.txt'), 'changed\n')
  assert.equal(await worktreeClean({ cwd, git }), false)
  assert.equal(await worktreeClean({ cwd: path.join(cwd, 'missing'), git }), false)
})
