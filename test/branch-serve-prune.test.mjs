import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { BRANCH_SERVE, SHOWCASE_STEPS } from '../src/branch-serve.mjs'
import { atomicJSON, controlTransaction, processAlive } from '../src/loop-control.mjs'
import { vibePrune } from '../src/prune.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot, worktreeHome } from '../src/work-runtime.mjs'
import { git, machines } from './helpers/vibe-fixture.mjs'

// What vibe prune does with the branches that `vibe showcase` serves (ARCH-33, ARCH-43).
const NONE = { session: 0, candidate: 0, yammy: 0, variant: 0 }
const KINDS = '정리: 세션 0 · 통합 후보 0 · Yammy 후보 0 · 비교 변형 0'
const FILES = '바뀐 파일이나 추적하지 않는 파일이 있습니다', SETTING = 'SETTINGS prune-branches: false', RUNS = '시간 한도 안에서 돌고 있습니다'
const reasons = result => (result.kept ?? []).map(({ showcase, reason, unlanded }) => [showcase, reason, Boolean(unlanded)])
const refs = root => git(root, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/')

// A clone with a remote and a land branch, where people have branches of their own.
async function project(t, setting = '') {
  const { a: root, remote, temporary } = await machines(t)
  const set = text => writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- land: main\n${text}`)
  await set(setting)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'settings'); await git(root, 'push', '-q', 'origin', 'main')
  const workspace = await inspectWorkspace({ targetRoot: root }), store = path.join(runtimeRoot(workspace), 'showcases')
  // What is served ends with this test process at the latest.
  const script = path.join(temporary, 'serve.cjs')
  await writeFile(script, `setInterval(() => { try { process.kill(${process.pid}, 0) } catch { process.exit() } }, 200)`)
  // Serves a person's own branch, which the remote has too, and leaves its record as `vibe showcase serve` writes it. No
  // watcher sees to its end. Without `at` the branch holds a commit that no other one has.
  const serve = async (branch, at) => {
    at ??= await git(root, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', branch)
    await git(root, 'branch', branch, at); await git(root, 'push', '-q', 'origin', branch)
    const { path: tree, pid, startedAt } = await SHOWCASE_STEPS.serve({ targetRoot: root, branch, command: `"${process.execPath}" "${script}"` }, { check: { refused: null }, limitMs: null, probe: async () => ({ ok: true }) })
    const end = () => { try { process.kill(-pid, 'SIGKILL') } catch { /* It ended. */ } }
    t.after(end)
    const file = path.join(store, `${path.basename(tree).slice('showcase-'.length)}.json`), record = async () => JSON.parse(await readFile(file, 'utf8').catch(() => 'null'))
    const limit = Date.parse(startedAt) + BRANCH_SERVE.limitMs
    await atomicJSON(file, { ...await record(), endsAt: new Date(limit).toISOString() })
    return {
      branch, tree, pid, file, record, limit,
      // Its process, its worktree and its record.
      stands: () => [processAlive(pid), existsSync(tree), existsSync(file)],
      exit: async () => { end(); while (processAlive(pid)) await sleep(10) },
    }
  }
  const prune = (options = {}) => vibePrune({ targetRoot: root, measure: async () => 4096, ...options })
  return { root, remote, temporary, home: worktreeHome(workspace), store, set, serve, prune, branches: async () => [await refs(root), await refs(remote)] }
}

test('a served branch goes at its limit without a watcher or once it no longer runs, and the branch is neither deleted nor moved', async t => {
  const { root, temporary, home, store, serve, prune, branches } = await project(t)
  // By its name this one is a session's, and landed: a removal that went by the name would take it.
  const run = await serve('gusta-session-mine', 'main')
  const early = await prune({ now: () => run.limit - 1 })
  assert.deepEqual([early.removed, early.summary, early.stopped, reasons(early), run.stands()],
    [NONE, `${KINDS} · 0 KB 확보 · 반영 전이라 보존 0`, undefined, [[run.branch, RUNS, false]], [true, true, true]])

  // One of each other kind goes with its branch as ever, or stays as an undecided variant does.
  const landed = ['gusta-session-done', 'integration/done', 'yammy/done/1']
  for (const branch of [...landed, 'ab/cart/a']) await git(root, 'worktree', 'add', '-q', '-b', branch, path.join(home, branch.replaceAll('/', '-')), 'main')
  await git(root, 'push', '-q', 'origin', landed[0])
  const ended = await serve('feature/ended'), log = path.join(temporary, 'git.log'), before = await branches()
  await ended.exit()
  t.after(() => { delete process.env.GIT_TRACE })
  process.env.GIT_TRACE = log
  const result = await prune({ now: () => run.limit })
  delete process.env.GIT_TRACE
  assert.deepEqual([run.stands(), ended.stands(), await readdir(store)], [[false, false, false], [false, false, false], []])
  assert.deepEqual([result.removed, result.stopped, result.kept.map(({ branch }) => branch)], [{ session: 1, candidate: 1, yammy: 1, variant: 0, showcase: 2 }, [run.branch], ['ab/cart/a']])
  assert.equal(result.summary, '정리: 세션 1 · 통합 후보 1 · Yammy 후보 1 · 비교 변형 0 · 쇼케이스 2 · 멈춘 쇼케이스 1 · 20 KB 확보 · 반영 전이라 보존 1')
  assert.deepEqual(result.pruned.slice(0, 2), [ended.tree, run.tree])

  // Every call that takes a branch away, here or on the remote, was for one of the others.
  const taking = (await readFile(log, 'utf8')).split('\n').flatMap(line => line.match(/built-in: git ((?:branch|push|update-ref) .*)/)?.[1] ?? [])
  assert.deepEqual(landed.map(branch => taking.filter(call => call.includes(branch)).length), [2, 1, 1], taking.join('\n'))
  assert.equal(taking.length, 4, taking.join('\n'))
  assert.deepEqual(await branches(), before.map(list => list.split('\n').filter(line => !landed.some(branch => line.includes(branch))).join('\n')))
})

test('with prune-branches false a run past its limit stops all the same, and no worktree and no record goes', async t => {
  const { serve, prune, branches, store } = await project(t, '- prune-branches: false\n')
  const late = await serve('feature/late'), ended = await serve('feature/ended'), before = [await branches(), await readdir(store)]
  await ended.exit()
  const kept = (run, reason) => ({ showcase: run.branch, path: run.tree, reason })
  const skipped = { schemaVersion: 1, ok: true, skipped: 'prune-branches: false' }
  assert.deepEqual(await prune(), { ...skipped, keptUnlanded: 0, kept: [kept(ended, SETTING), kept(late, RUNS)], keptCount: 2 })
  assert.deepEqual([late.stands(), ended.stands()], [[true, true, true], [false, true, true]])
  const stopped = { ...skipped, keptUnlanded: 0, kept: [kept(ended, SETTING), kept(late, SETTING)], keptCount: 2 }
  assert.deepEqual(await prune({ now: () => late.limit }), { ...stopped, summary: '정리: 멈춘 쇼케이스 1 · 0 KB 확보', records: 0, freedBytes: 0, stopped: [late.branch] })
  assert.deepEqual([late.stands(), (await late.record()).pid, ended.stands()], [[false, true, true], null, [false, true, true]])
  // The next one has nothing to stop, and says so without a line.
  assert.deepEqual(await prune({ now: () => late.limit }), stopped)
  assert.deepEqual([await branches(), await readdir(store)], before)
})

test('a worktree with a changed or an untracked file stays with its record and is counted, and its process stops', async t => {
  const { serve, prune } = await project(t)
  const added = await serve('feature/added'), changed = await serve('feature/changed'), clean = await serve('feature/clean')
  const note = path.join(added.tree, 'note.txt'), state = path.join(changed.tree, 'spec/STATE.md'), text = await readFile(state, 'utf8')
  await writeFile(note, 'added'); await writeFile(state, 'changed')
  const now = () => clean.limit, result = await prune({ now })
  assert.deepEqual([added, changed, clean].map(run => run.stands()), [[false, true, true], [false, true, true], [false, false, false]])
  assert.deepEqual([await readFile(note, 'utf8'), await readFile(state, 'utf8'), (await added.record()).pid], ['added', 'changed', null])
  assert.deepEqual([result.removed, result.stopped, reasons(result), result.keptUnlanded, result.keptCount],
    [{ ...NONE, showcase: 1 }, [added.branch, changed.branch, clean.branch], [[added.branch, FILES, true], [changed.branch, FILES, true]], 2, 2])
  assert.equal(result.summary, `${KINDS} · 쇼케이스 1 · 멈춘 쇼케이스 3 · 4 KB 확보 · 반영 전이라 보존 2`)
  // Once the files are gone, nothing holds them.
  await rm(note); await writeFile(state, text)
  assert.deepEqual([(await prune({ now })).removed, added.stands(), changed.stands()], [{ ...NONE, showcase: 2 }, [false, false, false], [false, false, false]])
})

test('a worktree without the mark, or that no record names, is not touched', async t => {
  const { serve, prune, store } = await project(t)
  const unmarked = await serve('feature/unmarked'), unrecorded = await serve('feature/unrecorded'), now = () => unrecorded.limit
  await rm(path.join(await git(unmarked.tree, 'rev-parse', '--absolute-git-dir'), 'gusta-showcase'))
  await rm(unrecorded.file)
  // One that was removed by hand, and a record that cannot be read.
  const gone = await serve('feature/gone'), record = await readFile(unmarked.file, 'utf8')
  await gone.exit(); await rm(gone.tree, { recursive: true })
  await writeFile(path.join(store, 'damaged.json'), '{')
  const result = await prune({ now })
  assert.deepEqual([unmarked.stands(), unrecorded.stands(), await readFile(unmarked.file, 'utf8')], [[true, true, true], [true, true, false], record])
  // Only its record was left of the one without a worktree, so it counts with the records.
  assert.deepEqual([gone.stands(), result.removed, result.records, result.kept], [[false, false, false], NONE, 1, []])
  assert.equal(result.summary, `${KINDS} · 실행 기록 1 · 0 KB 확보 · 반영 전이라 보존 0`)
  // Nor is it once its process is over.
  await unmarked.exit()
  assert.deepEqual([(await prune({ now })).removed, unmarked.stands()], [NONE, [false, true, true]])
})

test('a process the caller may not signal is kept with the reason, and no process that a record of another account names is ended', async t => {
  const { set, serve, prune } = await project(t), run = await serve('feature/cart'), now = () => run.limit
  const record = await readFile(run.file, 'utf8'), { kill } = process
  const refused = t.mock.method(process, 'kill', (pid, signal) => {
    if (Math.abs(pid) === run.pid) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    return kill.call(process, pid, signal)
  })
  const foreign = { showcase: run.branch, path: run.tree, reason: `feature/cart의 서버가 계속 돌고 있습니다: 프로세스 ${run.pid}는 다른 계정의 것입니다.`, unlanded: true }
  const counted = `${KINDS} · 0 KB 확보 · 반영 전이라 보존 1`
  let result = await prune({ now })
  assert.deepEqual([result.kept, result.keptUnlanded, result.keptCount, result.stopped, result.summary], [[foreign], 1, 1, undefined, counted])
  await set('- prune-branches: false\n')
  result = await prune({ now })
  assert.deepEqual([result.kept, result.keptUnlanded, result.keptCount, result.stopped, result.summary], [[foreign], 1, 1, undefined, '정리: 0 KB 확보 · 반영 전이라 보존 1'])
  refused.mock.restore()
  await set('')
  // Whoever wrote the record chose the process, so an account that may signal any process does not go by it.
  result = await prune({ now, uid: (process.getuid?.() ?? 0) + 1 })
  assert.deepEqual([result.kept, result.summary], [[{ path: run.file, reason: '다른 계정이 띄운 브랜치의 기록입니다', unlanded: true }], counted])
  assert.deepEqual([run.stands(), await readFile(run.file, 'utf8')], [[true, true, true], record])
  assert.deepEqual([(await prune({ now })).stopped, run.stands()], [[run.branch], [false, false, false]])
})

test('what a serve is at work on is read once it is through', async t => {
  const { serve, prune } = await project(t), run = await serve('feature/cart'), record = await run.record()
  let over = false
  const { pruning } = await controlTransaction(run.file.replace(/json$/, 'lock'), async () => {
    // A serve writes the record before its command starts: read now, this run is over.
    await atomicJSON(run.file, { ...record, pid: undefined })
    const pruning = prune().finally(() => { over = true })
    await sleep(500)
    assert.deepEqual([over, existsSync(run.tree)], [false, true])
    await atomicJSON(run.file, record)
    return { pruning }
  })
  assert.deepEqual([reasons(await pruning), run.stands()], [[[run.branch, RUNS, false]], [true, true, true]])
})

test('a removal that runs in the worktree of a served branch stops its process and leaves that checkout', async t => {
  const { serve, prune } = await project(t), run = await serve('feature/cart')
  const result = await prune({ targetRoot: run.tree, now: () => run.limit })
  assert.deepEqual([result.stopped, reasons(result), run.stands()], [[run.branch], [[run.branch, '지금 이 worktree에서 실행 중입니다', true]], [false, true, true]])
})

test('--comparisons does nothing to a served branch', async t => {
  const { serve, prune } = await project(t), late = await serve('feature/late'), ended = await serve('feature/ended')
  await ended.exit()
  const records = () => Promise.all([late, ended].map(run => readFile(run.file, 'utf8'))), before = await records()
  assert.deepEqual(await prune({ comparisons: true, now: () => late.limit }),
    { schemaVersion: 1, ok: true, summary: `${KINDS} · 0 KB 확보 · 반영 전이라 보존 0`, removed: { variant: 0 }, freedBytes: 0, keptUnlanded: 0, pruned: [], kept: [], keptCount: 0 })
  assert.deepEqual([late.stands(), ended.stands(), await records()], [[true, true, true], [false, true, true], before])
})
