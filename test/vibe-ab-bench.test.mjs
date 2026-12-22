import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, signedIn } from './helpers/vibe-fixture.mjs'
import { abStart, abRun, abBench, abStop } from '../src/vibe-ab.mjs'
import { persistUsage } from '../src/usage-measurement.mjs'

const exists = (file) => access(file).then(() => true, () => false)
const providers = async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }] })
const noFlags = async () => []
const tokens = (processedInput) => ({ input: processedInput, output: 5, cacheRead: 0, cacheWrite: 0, processedInput })

test('bench runs the same task on every variant in rotating order, measures it and puts each worktree back', async (t) => {
  let root = null
  t.after(async () => { if (root) await abStop({ targetRoot: root, slug: 'split', remove: true }).catch(() => {}) })
  const made = await fixture(t)
  root = made.root
  const started = await abStart({ targetRoot: root, slug: 'split', variants: 2, basePort: 4741 })
  const where = Object.fromEntries(started.variants.map((entry) => [entry.variant, entry.path]))
  const approach = path.join(made.temporary, 'b.md')
  await writeFile(approach, 'split the module')
  await abRun({ targetRoot: root, slug: 'split', variant: 'b', promptFile: approach }, { inspect: providers, catalog: signedIn, flags: noFlags, execute: async ({ job }) => {
    await writeFile(path.join(job.workspace, 'small.js'), 'module.exports = 1\n')
    return { outcome: 'completed', summary: 'split', view: '', path: '' }
  } })
  const task = path.join(made.temporary, 'task.md')
  await writeFile(task, 'add a log line to the module')
  const order = [], heads = {}
  // A fake bench session: edits a tracked file, leaves untracked files behind and reports its tokens.
  const execute = async ({ job }) => {
    const name = Object.keys(where).find((key) => where[key] === job.workspace)
    order.push(name)
    heads[name] ??= (await git(job.workspace, 'rev-parse', 'HEAD')).trim()
    assert.equal(job.role, 'bench'); assert.equal(job.prompt, 'add a log line to the module')
    await writeFile(path.join(job.workspace, 'README.md'), 'edited by the bench\n')
    await mkdir(path.join(job.workspace, 'scratch'), { recursive: true })
    await writeFile(path.join(job.workspace, 'scratch', 'notes.txt'), 'tmp\n')
    await persistUsage(job.usageMeasurement, { tokens: tokens(name === 'a' ? 100 : 60), models: ['m'], status: 'complete' }, { provider: 'claude', job })
    return { outcome: 'completed', summary: 'done' }
  }
  const result = await abBench({ targetRoot: root, slug: 'split', promptFile: task, repeat: 2, command: 'node -e "process.exit(0)"' }, { inspect: providers, catalog: signedIn, flags: noFlags, execute })
  assert.deepEqual(order, ['a', 'b', 'b', 'a'])
  assert.equal(result.ok, true)
  const [a, b] = result.variants
  assert.equal(a.runs, 2); assert.equal(a.completed, 2); assert.equal(a.passed, 2)
  assert.equal(a.processedInput.median, 100); assert.equal(b.processedInput.median, 60)
  assert.equal(b.vsFirst.processedInput, 0.6); assert.equal(a.vsFirst, undefined)
  for (const entry of result.variants) {
    const cwd = where[entry.variant]
    assert.equal((await git(cwd, 'status', '--porcelain')).trim(), '')
    assert.equal((await git(cwd, 'rev-parse', 'HEAD')).trim(), heads[entry.variant]); assert.equal(entry.commit, heads[entry.variant])
    assert.ok(!(await exists(path.join(cwd, 'scratch', 'notes.txt'))))
    assert.notEqual(await readFile(path.join(cwd, 'README.md'), 'utf8').catch(() => ''), 'edited by the bench\n')
  }
  // Uncommitted work in a variant would be lost to the reset: bench refuses before running anything.
  await writeFile(path.join(where.a, 'wip.txt'), 'mine\n')
  await assert.rejects(abBench({ targetRoot: root, slug: 'split', promptFile: task }, { inspect: providers, catalog: signedIn, flags: noFlags, execute }), /커밋되지 않은 변경/)
  assert.equal(order.length, 4)
  await assert.rejects(abBench({ targetRoot: root, slug: 'split', promptFile: task, repeat: 0 }, { inspect: providers, catalog: signedIn, flags: noFlags, execute }), /repeat/)
})
