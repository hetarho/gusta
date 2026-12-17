// Offline replay against a fresh local fixture, with no remote or model calls.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, git } from '../../../test/helpers/vibe-fixture.mjs'
import { abStart, abKeep, abPublish } from '../../../src/vibe-ab.mjs'
import { tasks } from './tasks.mjs'
import { check, declarations } from './check.mjs'

const dir = process.argv[2]
if (!dir) throw Error('Supply the private directory from run.mjs')
const rows = (await readFile(join(dir, 'measured.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const samples = rows.filter((r) => r.arm === 'P' && r.checked.spans === 'pass')
const cleanups = []
try {
  const { root, initial, temporary } = await fixture({ after: (fn) => cleanups.push(fn) }, 0)
  const scaffoldPrompt = join(temporary, 'mock.txt')
  await writeFile(scaffoldPrompt, 'A local mock')
  const mock = {
    inspect: async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }] }),
    flags: async () => [],
    execute: async ({ job }) => {
      assert.equal(job.role, 'scaffold')
      await writeFile(join(job.workspace, 'mock.json'), '[]')
      return { outcome: 'completed', summary: 'Mock', view: '', path: '' }
    },
  }
  for (const [i, row] of samples.entries()) {
    const ids = Object.keys(row.checked)
    const set = ids.map((id) => tasks.find((t) => t.id === id))
    const read = async (arm) => JSON.parse(await readFile(join(dir, row.batch + '-' + arm + '.json'), 'utf8')).answer
    const [p, f, r] = await Promise.all(['P', 'F', 'R'].map(read))
    const helper = [...declarations(p)]
      .filter(([name]) => name.startsWith('prepare'))
      .map(([, src]) => src)
      .join('\n')
    const first = [...declarations(p)]
      .filter(([name]) => name.startsWith('view'))
      .map(([, src]) => src)
      .join('\n')
    const verify = (arm, code, source) => assert.ok(Object.values(check(set, arm, code, source)).every((v) => v === 'pass'))
    verify('P', p, p)
    verify('F', f, p)
    verify('R', r, helper)
    for (const variant of ['c', 'b']) {
      const ctx = { targetRoot: root, slug: 'compare-' + i + '-' + variant }
      const setup = await abStart({ ...ctx, variants: 4, scaffoldPrompt }, mock)
      assert.ok(setup.ok)
      const [a, b, c, d] = setup.variants.map((v) => v.path)
      await writeFile(join(a, 'prepare.js'), helper)
      await writeFile(join(a, 'first.js'), first)
      await writeFile(join(b, 'full.js'), f)
      await writeFile(join(d, 'full.js'), p)
      // No remote is configured. Only the local commit side effect is expected.
      assert.deepEqual((await abPublish(ctx)).committed, ['a', 'b', 'd'])
      const sha = await git(a, 'rev-parse', 'HEAD')
      await git(c, 'restore', '--source=' + sha, '--', 'prepare.js')
      await writeFile(join(c, 'next.js'), r)
      assert.deepEqual((await abPublish(ctx)).committed, ['c'])
      assert.equal(await git(c, 'rev-parse', 'HEAD:prepare.js'), await git(a, 'rev-parse', 'HEAD:prepare.js'))
      for (const tree of [b, d]) assert.equal(await git(tree, 'ls-files', 'prepare.js'), '')
      const result = await abKeep({ ...ctx, variant })
      const kept = (file) => git(root, 'show', result.commit + ':' + file)
      assert.equal(result.scaffoldIncluded, undefined)
      assert.equal(result.scaffoldResidue, undefined)
      assert.equal(
        await git(root, 'diff', '--name-only', initial, result.commit),
        variant === 'c' ? 'next.js\nprepare.js' : 'full.js',
      )
      if (variant === 'c') verify('R', await kept('next.js'), await kept('prepare.js'))
      else verify('F', await kept('full.js'), p)
      assert.equal(await git(root, 'rev-parse', 'HEAD'), initial)
      assert.equal(await git(root, 'status', '--porcelain'), '')
      console.log(row.model, variant, 'pass')
    }
  }
} finally {
  for (const cleanup of cleanups) await cleanup()
}
