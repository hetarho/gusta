import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { heldParts, joinParts, savedParts, settledParts, unitParts } from '../src/task-parts.mjs'

const commit = async (root, file) => {
  await writeFile(path.join(root, file), `${file}\n`)
  await git(root, 'add', file); await git(root, 'commit', '-q', '-m', file)
  return git(root, 'rev-parse', 'HEAD')
}

test('parts join only where one ends and the next starts, and a damaged record is dropped', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => name.repeat(40))
  assert.deepEqual(joinParts([{ base: a, head: b }, { base: b, head: c }]), [{ base: a, head: c }])
  assert.deepEqual(joinParts([{ base: a, head: b }, { base: c, head: d }]), [{ base: a, head: b }, { base: c, head: d }])
  assert.deepEqual([...savedParts({ T001: { parts: [{ base: a, head: b }, { base: '--all', head: b }] }, bad: { parts: [] }, T002: null })], [['T001', { parts: [{ base: a, head: b }], decided: false }]])
})

test('a fast-forward to shared work is not the unit\'s, and a merge of its own branch is', async (t) => {
  const { root, initial } = await fixture(t, 1)
  await git(root, 'checkout', '-q', '-b', 'session')
  await git(root, 'checkout', '-q', 'main')
  const shared = await commit(root, 'shared.js')
  await git(root, 'checkout', '-q', 'session')
  const context = { root, branch: 'session', remote: null, branches: { land: 'main', integration: 'main-next', plan: 'main', deploy: null } }
  await git(root, 'merge', '-q', '--ff-only', 'main')
  assert.deepEqual(await unitParts(context, initial, shared), [])
  await git(root, 'checkout', '-q', '-b', 'helper'); await commit(root, 'own.js')
  await git(root, 'checkout', '-q', 'session'); await git(root, 'merge', '-q', '--no-ff', '--no-edit', 'helper')
  const head = await git(root, 'rev-parse', 'HEAD')
  assert.deepEqual(await unitParts(context, initial, head), [{ base: shared, head }])
})

test('a part whose newest commits were rewritten is held up to there and joins with what replaced them', async (t) => {
  const { root, initial } = await fixture(t, 1)
  await git(root, 'checkout', '-q', '-b', 'session')
  const context = { root, branch: 'session', remote: null, branches: { land: 'main', integration: 'main-next', plan: 'main', deploy: null } }
  const first = await commit(root, 'first.js'), second = await commit(root, 'second.js')
  await git(root, 'commit', '-q', '--amend', '-m', 'rewritten')
  const head = await git(root, 'rev-parse', 'HEAD'), made = await unitParts(context, second, head)
  assert.deepEqual(made, [{ base: first, head }])
  assert.deepEqual(await heldParts(root, [{ base: initial, head: second }, ...made], head), { held: [{ base: initial, head }], lost: [{ base: first, head: second }] })
  // Dropped without a replacement, and a part of which nothing is left.
  assert.deepEqual(await heldParts(root, [{ base: initial, head: second }], first), { held: [{ base: initial, head: first }], lost: [{ base: first, head: second }] })
  assert.deepEqual(await heldParts(root, [{ base: first, head: second }], initial), { held: [], lost: [{ base: first, head: second }] })
  // What another device gets: the cut is made, a later unit joins what is left, and settling again changes nothing.
  const settled = await settledParts(root, { T001: { parts: [{ base: initial, head: second }, ...made], decided: true } }, head)
  assert.deepEqual(settled, { T001: { parts: [{ base: first, head: second }, { base: initial, head }], decided: true } })
  assert.deepEqual(await settledParts(root, settled, head), settled)
  const next = await commit(root, 'third.js')
  assert.deepEqual(joinParts([...settled.T001.parts, { base: head, head: next }]), [{ base: first, head: second }, { base: initial, head: next }])
})
