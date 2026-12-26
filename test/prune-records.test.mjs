import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LANDED_MARK, RECORD_KEEP_MS, maintainClone, pruneRecords } from '../src/prune-records.mjs'
import { vibePrune } from '../src/prune.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { git, machines } from './helpers/vibe-fixture.mjs'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-06-01T00:00:00Z')
const OLD = NOW - RECORD_KEEP_MS - DAY, YOUNG = NOW - RECORD_KEEP_MS + DAY

// A file written `at`, with its folders.
async function put(root, name, at, text = 'x'.repeat(100)) {
  const file = path.join(root, name)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
  await utimes(file, new Date(at), new Date(at))
  return file
}
async function loop(root, tag, at, manifest = {}) {
  await put(root, `loops/${tag}/unit.log`, at)
  await put(root, `loops/${tag}/loop.json`, at, JSON.stringify({ tag, ...manifest }))
  // The folder's own time moves when a file is added: only the files date it in these fixtures.
  await utimes(path.join(root, 'loops', tag), new Date(at), new Date(at))
}
async function runtime(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-records-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const left = (root, names) => names.filter((name) => existsSync(path.join(root, name)))

test('RECORD_KEEP_MS is 14 days', () => assert.equal(RECORD_KEEP_MS, 14 * DAY))

test('a loop folder goes 14 days after its branch was found landed or gone, and stays for a live session or work not landed', async (t) => {
  const root = await runtime(t)
  const session = (branch) => ({ sessionWorkspace: { branch } })
  await loop(root, 'landed', OLD, session('s-landed'))
  await loop(root, 'gone', OLD, { sessionBranch: { branch: 's-gone' } })
  await loop(root, 'nobranch', OLD)
  await loop(root, 'young', YOUNG, session('s-landed'))
  await loop(root, 'ahead', OLD - 300 * DAY, session('s-ahead'))
  await loop(root, 'live', OLD - 300 * DAY, session('s-landed'))
  const tags = ['landed', 'gone', 'nobranch', 'young', 'ahead', 'live']
  const folders = tags.map((tag) => `loops/${tag}`)
  const run = (at) => pruneRecords({
    runtime: root, now: () => at,
    live: async (tag) => tag === 'live',
    branchState: async (branch) => ({ 's-landed': 'landed', 's-gone': 'missing', 's-ahead': 'ahead' })[branch] ?? 'unknown',
  })
  // Old work that lands today keeps its records: the landing is dated now, not by the files.
  let result = await run(NOW)
  assert.deepEqual(left(root, folders), folders.filter((name) => name !== 'loops/nobranch'))
  assert.deepEqual([result.removed, result.keptUnlanded], [1, 1])
  assert.deepEqual(left(root, tags.map((tag) => `loops/${tag}/${LANDED_MARK}`)), ['landed', 'gone', 'young'].map((tag) => `loops/${tag}/${LANDED_MARK}`))
  result = await run(NOW + RECORD_KEEP_MS - DAY)
  assert.deepEqual([result.removed, left(root, folders).length], [0, 5])
  result = await run(NOW + RECORD_KEEP_MS + DAY)
  assert.deepEqual(left(root, folders), ['loops/ahead', 'loops/live'])
  assert.deepEqual([result.removed, result.keptUnlanded], [3, 1])
  assert.equal(result.freedBytes > 300, true)
})

test('a file written after the landing keeps the folder 14 more days, and work resumed after it is dated by its next landing', async (t) => {
  const root = await runtime(t)
  await loop(root, 'touched', OLD, { sessionWorkspace: { branch: 's' } })
  await loop(root, 'resumed', OLD, { sessionWorkspace: { branch: 'r' } })
  let resumed = 'landed'
  const run = (at) => pruneRecords({ runtime: root, now: () => at, branchState: async (branch) => branch === 'r' ? resumed : 'landed' })
  await run(NOW)
  await put(root, 'loops/touched/late.log', NOW + 10 * DAY)
  await utimes(path.join(root, 'loops/touched'), new Date(NOW + 10 * DAY), new Date(NOW + 10 * DAY))
  resumed = 'ahead'
  let result = await run(NOW + RECORD_KEEP_MS + DAY)
  assert.deepEqual([result.removed, result.keptUnlanded, existsSync(path.join(root, 'loops/resumed', LANDED_MARK))], [0, 1, false])
  resumed = 'landed'
  result = await run(NOW + RECORD_KEEP_MS + 2 * DAY)
  assert.deepEqual([result.removed, left(root, ['loops/touched', 'loops/resumed']).length], [0, 2])
  result = await run(NOW + 2 * RECORD_KEEP_MS + 3 * DAY)
  assert.deepEqual([result.removed, left(root, ['loops/touched', 'loops/resumed'])], [2, []])
})

test('work resumed and landed again within the 14 days is kept 14 days from its second landing', async (t) => {
  const root = await runtime(t)
  await loop(root, 'again', OLD, { sessionWorkspace: { branch: 'r' } })
  let state = 'landed'
  const run = (at) => pruneRecords({ runtime: root, now: () => at, branchState: async () => state })
  const mark = path.join(root, 'loops/again', LANDED_MARK)
  await run(NOW)
  state = 'ahead'
  let result = await run(NOW + DAY)
  assert.deepEqual([result.removed, result.keptUnlanded, existsSync(mark)], [0, 0, false])
  state = 'landed'
  await run(NOW + 13 * DAY)
  assert.equal(existsSync(mark), true)
  result = await run(NOW + 15 * DAY)
  assert.deepEqual([result.removed, existsSync(path.join(root, 'loops/again'))], [0, true])
  result = await run(NOW + 13 * DAY + RECORD_KEEP_MS - DAY)
  assert.equal(result.removed, 0)
  result = await run(NOW + 13 * DAY + RECORD_KEEP_MS + DAY)
  assert.deepEqual([result.removed, existsSync(path.join(root, 'loops/again'))], [1, false])
})

test('a branch Git cannot judge keeps its loop folder', async (t) => {
  const root = await runtime(t)
  await loop(root, 'unknown', OLD, { sessionWorkspace: { branch: 's' } })
  await loop(root, 'fresh', YOUNG, { sessionWorkspace: { branch: 's' } })
  const result = await pruneRecords({ runtime: root, now: () => NOW, branchState: async () => 'unknown' })
  assert.deepEqual([result.removed, result.keptUnlanded, existsSync(path.join(root, 'loops/unknown'))], [0, 1, true])
})

test('check, run and group logs go after 14 days; dispatch folders, an open group log and the other runtime files stay', async (t) => {
  const root = await runtime(t)
  const old = ['logs/check-1.log', 'logs/run-1.log', 'logs/run-1.json', 'logs/closed.log']
  const stays = ['logs/check-2.log', 'logs/run-2.log', 'logs/run-2.json', 'logs/young.log', 'logs/open.log', 'logs/other.json', 'logs/unit-1/dispatch.log',
    'checks.json', 'timings.json', 'choices/showcase/a.json', 'scouts/a.log', 'ab/a.json']
  for (const name of old) await put(root, name, OLD)
  for (const name of stays) await put(root, name, /-2\.|young/.test(name) ? YOUNG : OLD)
  const result = await pruneRecords({ runtime: root, now: () => NOW, groupActive: async (id) => id === 'open' })
  assert.deepEqual(left(root, old), [])
  assert.deepEqual(left(root, stays), stays)
  assert.deepEqual([result.removed, result.freedBytes], [4, 400])
})

test('a preview log goes when its record is gone, at any age, and stays while its preview starts', async (t) => {
  const root = await runtime(t)
  for (const name of ['previews/open.json', 'previews/open.log', 'previews/closed.log', 'previews/starting.log', 'previews/starting.json.lock']) await put(root, name, NOW)
  const result = await pruneRecords({ runtime: root, now: () => NOW })
  assert.deepEqual(left(root, ['previews/open.json', 'previews/open.log', 'previews/closed.log', 'previews/starting.log']), ['previews/open.json', 'previews/open.log', 'previews/starting.log'])
  assert.equal(result.removed, 1)
})

test('a runtime folder without records removes nothing', async (t) => {
  const root = await runtime(t)
  assert.deepEqual(await pruneRecords({ runtime: path.join(root, 'none'), now: () => NOW }), { removed: 0, freedBytes: 0, keptUnlanded: 0, pruned: [] })
})

test('Git maintenance runs once after a removal and not at all without one, and never prunes objects now', async () => {
  const calls = []
  const run = async (cwd, args) => { calls.push([cwd, ...args].join(' ')) }
  assert.equal(await maintainClone({ root: '/clone', removed: false, git: run }), false)
  assert.deepEqual(calls, [])
  assert.equal(await maintainClone({ root: '/clone', removed: true, git: run }), true)
  assert.deepEqual(calls, ['/clone worktree prune', '/clone gc --auto --quiet'])
})

// One clone whose runtime folder holds old records, read through a linked worktree's shared Git directory.
async function project(t, settings) {
  const { a: root } = await machines(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- land: main\n${settings}`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'settings'); await git(root, 'push', '-q', 'origin', 'main')
  const records = runtimeRoot(await inspectWorkspace({ targetRoot: root }))
  const calls = []
  const prune = (options = {}) => vibePrune({ targetRoot: root, now: () => Date.now() + (options.days ?? 15) * DAY, git: async (cwd, args) => { calls.push(args.join(' ')) }, ...options })
  return { root, records, calls, prune }
}

test('vibe prune removes records with prune-branches: false too, names them in its line and runs maintenance once', async (t) => {
  const { root, records, calls, prune } = await project(t, '- prune-branches: false\n')
  await git(root, 'branch', 'gusta-session-start-kept-1')
  await put(records, 'logs/check-1.log', Date.now())
  await loop(records, 'kept', Date.now(), { sessionWorkspace: { branch: 'gusta-session-start-kept-1' } })
  assert.deepEqual(await prune({ now: Date.now }), { schemaVersion: 1, ok: true, skipped: 'prune-branches: false' })
  assert.deepEqual(calls, [])
  // That run found the branch landed, so the loop folder goes 14 days after it and the log 14 days after it was written.
  const result = await prune()
  assert.equal(result.skipped, 'prune-branches: false')
  assert.equal(result.records, 2)
  assert.match(result.summary, /^정리: 실행 기록 2 · \d+ KB 확보$/)
  assert.deepEqual(left(records, ['logs/check-1.log', 'loops/kept']), [])
  assert.deepEqual(calls, ['worktree prune', 'gc --auto --quiet'])
  assert.match(await git(root, 'branch', '--list', 'gusta-session-*'), /gusta-session-start-kept-1/)
})

test('vibe prune keeps the loop folder of a branch that holds work not landed and runs no maintenance when nothing went', async (t) => {
  const { root, records, calls, prune } = await project(t, '')
  await git(root, 'checkout', '-q', '-b', 'gusta-session-start-ahead-1')
  await writeFile(path.join(root, 'work.txt'), 'work\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'work'); await git(root, 'checkout', '-q', 'main')
  await loop(records, 'ahead', Date.now(), { sessionWorkspace: { branch: 'gusta-session-start-ahead-1' } })
  let result = await prune()
  assert.deepEqual([result.records, result.keptUnlanded, existsSync(path.join(records, 'loops/ahead'))], [0, 1, true])
  assert.match(result.summary, /비교 변형 0 · 0 KB 확보 · 반영 전이라 보존 1$/)
  assert.deepEqual(calls, [])
  await git(root, 'merge', '-q', '--no-edit', 'gusta-session-start-ahead-1')
  // Landed today: the records of that old work stay 14 days from now.
  result = await prune()
  assert.deepEqual([result.records, result.keptUnlanded, existsSync(path.join(records, 'loops/ahead'))], [0, 0, true])
  result = await prune({ days: 30 })
  assert.deepEqual([result.records, result.keptUnlanded, existsSync(path.join(records, 'loops/ahead'))], [1, 0, false])
  assert.match(result.summary, /비교 변형 0 · 실행 기록 1 · \d+ KB 확보 · 반영 전이라 보존 0$/)
  assert.deepEqual(calls, ['worktree prune', 'gc --auto --quiet'])
})
