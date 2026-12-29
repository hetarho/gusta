import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gateHolds, vibePrune, CLOSED_COMPARISON_KEEP_MS } from '../src/prune.mjs'
import { abStop } from '../src/vibe-ab.mjs'
import { choices, recordedChoice } from '../src/choices.mjs'
import { yymmdd } from '../src/spec-format.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot, worktreeHome } from '../src/work-runtime.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { sketchServe, sketchStop } from '../src/vibe-sketch.mjs'
import { vibeBeat } from '../src/vibe.mjs'
import { sweepWorkspaces } from '../src/web-workspaces.mjs'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { execute, fixture, git, machines } from './helpers/vibe-fixture.mjs'

// One clone with a remote and a land branch, and the GUSTA worktree home beside it.
async function project(t) {
  const { a: root, remote, temporary } = await machines(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'settings'); await git(root, 'push', '-q', 'origin', 'main')
  const workspace = await inspectWorkspace({ targetRoot: root })
  const home = worktreeHome(workspace)
  await mkdir(home, { recursive: true })
  // A worktree on `branch`: `work` commits a file there, `land` brings it into the land branch here and on the remote.
  const add = async (name, branch, { work = true, land = false, at = home } = {}) => {
    const tree = path.join(at, name)
    await git(root, 'worktree', 'add', '-q', '-b', branch, tree, 'main')
    if (work) {
      await writeFile(path.join(tree, `${name}.txt`), `${name}\n`)
      await git(tree, 'add', '-A'); await git(tree, 'commit', '-q', '-m', name)
    }
    if (land) { await git(root, 'merge', '-q', '--no-edit', branch); await git(root, 'push', '-q', 'origin', 'main') }
    return tree
  }
  const heads = async () => (await git(root, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/')).split('\n').filter((name) => name !== 'main').sort()
  const remoteHeads = async () => (await execute('git', ['--git-dir', remote, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'], { encoding: 'utf8' })).stdout.trim().split('\n').filter((name) => name !== 'main').sort()
  const prune = (options = {}) => vibePrune({ targetRoot: root, measure: async () => 4096, ...options })
  return { root, remote, temporary, home, workspace, add, heads, remoteHeads, prune }
}
const reasonOf = (result, branch) => result.kept.find((entry) => entry.branch === branch || entry.ref === branch)?.reason

test('an integration candidate goes once the land branch or the integration branch holds its commits, a failed one included', async (t) => {
  const { root, add, heads, prune } = await project(t)
  const landed = await add('integration-tok1', 'integration/tok1', { land: true })
  // A failed closing: its repairs are in the integration branch and never reached land.
  const failed = await add('integration-tok2', 'integration/tok2')
  await git(root, 'branch', (await vibeSession({ targetRoot: root })).branches.integration, 'integration/tok2')
  const ahead = await add('integration-tok3', 'integration/tok3')
  const result = await prune()
  assert.deepEqual([existsSync(landed), existsSync(failed), existsSync(ahead)], [false, false, true], JSON.stringify(result))
  assert.deepEqual(await heads(), ['integration/tok3', 'main-next'])
  assert.match(reasonOf(result, 'integration/tok3'), /없는 커밋/)
  assert.deepEqual([result.removed.candidate, result.freedBytes, result.keptUnlanded], [2, 8192, 1])
})

test('a Yammy candidate goes with its remote branch once it has landed, and one the owner has not chosen stays', async (t) => {
  const { root, workspace, add, heads, remoteHeads, prune } = await project(t)
  const landed = await add('self-improve-ab12-1', 'yammy/ab12/1', { land: true })
  const open = await add('self-improve-ab12-2', 'yammy/ab12/2')
  // The candidate its open run works on, nothing committed yet: there is nothing to decide on.
  const empty = await add('self-improve-ab12-3', 'yammy/ab12/3', { work: false })
  await mkdir(path.join(runtimeRoot(workspace), 'yammy'), { recursive: true })
  await writeFile(path.join(runtimeRoot(workspace), 'yammy', 'ab12.json'), JSON.stringify({ tag: 'ab12', item: 3 }))
  await git(root, 'push', '-q', 'origin', 'yammy/ab12/1', 'yammy/ab12/2')
  const result = await prune()
  assert.deepEqual([existsSync(landed), existsSync(open), existsSync(empty)], [false, true, true], JSON.stringify(result))
  assert.deepEqual([await heads(), await remoteHeads()], [['yammy/ab12/2', 'yammy/ab12/3'], ['yammy/ab12/2']])
  assert.ok(result.pruned.includes('origin/yammy/ab12/1'))
  assert.match(reasonOf(result, 'yammy/ab12/3'), /고르지 않은/)
  assert.deepEqual([result.removed.yammy, result.keptUnlanded], [1, 2])
})

// A comparison as `vibe ab` records it: one worktree and branch per variant.
async function comparison({ root, workspace, add }, slug, names, extra = {}) {
  const variants = {}
  for (const name of names) variants[name] = { branch: `ab/${slug}/${name}`, path: await add(`ab-${slug}-${name}`, `ab/${slug}/${name}`), runs: [], ...extra[name] }
  await mkdir(path.join(runtimeRoot(workspace), 'ab'), { recursive: true })
  await writeFile(path.join(runtimeRoot(workspace), 'ab', `${slug}.json`), JSON.stringify({ slug, variants }))
  return variants
}
async function choose(root, slug, selected) {
  const id = `showcase:${slug}`
  const group = (await choices({ targetRoot: root, localOnly: true })).groups.find((entry) => entry.id === id)
  await choices({ targetRoot: root, action: 'select', id, revision: group.revision, selected })
}

test('a comparison with a recorded choice loses the variants not chosen, and one without a choice keeps all', async (t) => {
  const setup = await project(t)
  const cart = await comparison(setup, 'cart', ['a', 'b', 'c'])
  const menu = await comparison(setup, 'menu', ['a', 'b'])
  await choose(setup.root, 'cart', ['b'])
  const result = await setup.prune()
  assert.deepEqual(Object.values(cart).map((tree) => existsSync(tree.path)), [false, true, false], JSON.stringify(result))
  assert.deepEqual(Object.values(menu).map((tree) => existsSync(tree.path)), [true, true])
  assert.deepEqual(await setup.heads(), ['ab/cart/b', 'ab/menu/a', 'ab/menu/b'])
  assert.match(reasonOf(result, 'ab/menu/a'), /고르지 않은 비교/)
  assert.deepEqual([result.removed.variant, result.freedBytes, result.keptUnlanded], [2, 8192, 2])
})

const act = async (root, slug, action) => {
  const id = `showcase:${slug}`
  const group = (await choices({ targetRoot: root, localOnly: true })).groups.find((entry) => entry.id === id)
  await choices({ targetRoot: root, action, id, revision: group.revision })
}

test('a cleared selection and an archive without a selection keep every variant, a discarded comparison loses all', async (t) => {
  const setup = await project(t)
  const cart = await comparison(setup, 'cart', ['a', 'b'])
  const menu = await comparison(setup, 'menu', ['a', 'b'])
  const side = await comparison(setup, 'side', ['a', 'b'])
  await choose(setup.root, 'cart', ['b']); await act(setup.root, 'cart', 'clear')
  await act(setup.root, 'menu', 'dismiss')
  await act(setup.root, 'side', 'discard')
  const result = await setup.prune()
  assert.deepEqual([cart, menu, side].map((set) => Object.values(set).map((tree) => existsSync(tree.path))), [[true, true], [true, true], [false, false]], JSON.stringify(result))
  for (const branch of ['ab/cart/a', 'ab/cart/b', 'ab/menu/a', 'ab/menu/b']) assert.match(reasonOf(result, branch), /고르지 않은 비교/)
  assert.deepEqual([result.removed.variant, result.keptUnlanded], [2, 4])
})

test('a closed comparison record goes 14 days after its choice was recorded, and never without a choice', async (t) => {
  const setup = await project(t)
  const file = (slug) => path.join(runtimeRoot(setup.workspace), 'ab', `${slug}.json`)
  for (const slug of ['cart', 'menu', 'side']) await comparison(setup, slug, ['a', 'b'])
  // cart and menu ended without a pick (recorded as dropped); menu's record then lost its choice. side still waits.
  for (const slug of ['cart', 'menu']) await abStop({ targetRoot: setup.root, slug, remove: true })
  const dropped = (await choices({ targetRoot: setup.root, localOnly: true, archived: true })).groups.find((entry) => entry.id === 'showcase:menu')
  await choices({ targetRoot: setup.root, action: 'clear', id: dropped.id, revision: dropped.revision })
  assert.equal(CLOSED_COMPARISON_KEEP_MS, 14 * 24 * 60 * 60 * 1000)
  await setup.prune()
  assert.deepEqual(['cart', 'menu', 'side'].map((slug) => existsSync(file(slug))), [true, true, true])
  const later = await setup.prune({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS + 60000 })
  assert.deepEqual(['cart', 'menu', 'side'].map((slug) => existsSync(file(slug))), [false, true, true], JSON.stringify(later))
  assert.ok(later.pruned.includes('ab/cart/record'))
})

test('a showcase its planning record dropped loses its worktrees at once and its branches after 14 days; one made after the record waits', async (t) => {
  const setup = await project(t)
  const { root } = setup
  const file = (slug) => path.join(runtimeRoot(setup.workspace), 'ab', `${slug}.json`)
  const cart = await comparison(setup, 'cart', ['a', 'b'])
  const menu = await comparison(setup, 'menu', ['a', 'b'])
  // menu was made after the day its record names: a new comparison under an old slug, which the record does not settle.
  await writeFile(file('menu'), JSON.stringify({ slug: 'menu', createdAt: new Date().toISOString(), variants: menu }))
  await mkdir(path.join(root, 'spec/ideation/done'), { recursive: true })
  const record = (slug, day) => writeFile(path.join(root, 'spec/ideation/done', `${slug}.md`), `# IDEATION ${slug}\n> st:converted@${day} | stage:3 | ${slug}\n## vision\nCompare\n## prototype\n- -\n`)
  await record('cart', yymmdd()); await record('menu', '200101')
  // side: one variant's run is still going. It is in use, before and after the time has passed.
  const side = await comparison(setup, 'side', ['a', 'b'])
  await writeFile(file('side'), JSON.stringify({ slug: 'side', variants: { ...side, a: { ...side.a, active: process.pid } } }))
  await record('side', yymmdd())
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'plan'); await git(root, 'push', '-q', 'origin', 'main')
  const first = await setup.prune()
  assert.deepEqual([cart, menu].map((set) => Object.values(set).map((tree) => existsSync(tree.path))), [[false, false], [true, true]], JSON.stringify(first))
  assert.deepEqual(await setup.heads(), ['ab/cart/a', 'ab/cart/b', 'ab/menu/a', 'ab/menu/b', 'ab/side/a', 'ab/side/b'])
  assert.deepEqual(Object.values(side).map((tree) => existsSync(tree.path)), [true, false])
  assert.ok(!first.pruned.includes('ab/cart/a'))
  const stored = await recordedChoice(root, 'showcase', 'cart')
  assert.deepEqual([stored.selected, stored.discarded, stored.by, await recordedChoice(root, 'showcase', 'menu')], [[], true, 'record', null])
  // The branches stay until the time has passed, and the stored choice is not written again.
  await setup.prune({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS - 60000 })
  assert.deepEqual([await setup.heads(), await recordedChoice(root, 'showcase', 'cart')], [['ab/cart/a', 'ab/cart/b', 'ab/menu/a', 'ab/menu/b', 'ab/side/a', 'ab/side/b'], stored])
  const later = await setup.prune({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS + 60000 })
  // The variant in use keeps its folder and branch, and its comparison keeps the record that names it.
  assert.deepEqual(await setup.heads(), ['ab/menu/a', 'ab/menu/b', 'ab/side/a'], JSON.stringify(later))
  assert.ok(later.pruned.includes('ab/cart/a') && later.pruned.includes('ab/cart/record'))
  assert.deepEqual([existsSync(side.a.path), existsSync(file('side')), later.pruned.includes('ab/side/record')], [true, true, false])
  assert.match(reasonOf(later, 'ab/side/a'), /실행이 진행 중/)
})

test('a removal run from a variant not chosen takes the other one and leaves that checkout', async (t) => {
  const setup = await project(t)
  const cart = await comparison(setup, 'cart', ['a', 'b', 'c'])
  await choose(setup.root, 'cart', ['b'])
  const result = await setup.prune({ targetRoot: cart.a.path })
  assert.deepEqual(Object.values(cart).map((tree) => existsSync(tree.path)), [true, true, false], JSON.stringify(result))
  assert.deepEqual(await setup.heads(), ['ab/cart/a', 'ab/cart/b'])
  assert.equal(result.removed.variant, 1)
})

test('without a land branch the variants not chosen still go, and the other kinds stay', async (t) => {
  const setup = await project(t)
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: current\n')
  await git(setup.root, 'add', '-A'); await git(setup.root, 'commit', '-q', '-m', 'land current')
  const session = await setup.add('start-done-1', 'gusta-session-start-done-1', { land: true })
  const cart = await comparison(setup, 'cart', ['a', 'b'])
  await choose(setup.root, 'cart', ['b'])
  const result = await setup.prune()
  assert.deepEqual([existsSync(session), ...Object.values(cart).map((tree) => existsSync(tree.path))], [true, false, true], JSON.stringify(result))
  assert.deepEqual(result.removed, { session: 0, candidate: 0, yammy: 0, variant: 1 })
})

test('a closing that still prepares holds its candidate by token, until it expires or falls quiet', () => {
  const now = Date.parse('2026-01-01T00:10:00Z'), tree = { branch: 'integration/tok1', path: '/w/integration-tok1' }
  const gate = { token: 'tok1', phase: 'preparing', closing: { branch: 'main-next' }, at: '2026-01-01T00:09:00Z', signal: '2026-01-01T00:09:00Z' }
  assert.equal(gateHolds(gate, tree, now), true)
  assert.equal(gateHolds({ ...gate, token: 'tok2' }, tree, now), false)
  assert.equal(gateHolds({ ...gate, token: 'tok2', path: tree.path }, tree, now), true)
  assert.equal(gateHolds(null, tree, now), false)
  assert.equal(gateHolds(gate, tree, now + 24 * 3600000), false)
})

test('kept in every kind: changed files, live work, an undecided choice, a branch GUSTA did not create and a remote branch that moved', async (t) => {
  const setup = await project(t)
  const { root, temporary, workspace, add, prune } = setup
  // Changed or untracked files.
  const dirty = { session: await add('start-dirty-1', 'gusta-session-start-dirty-1', { land: true }), candidate: await add('integration-dirty', 'integration/dirty', { land: true }), yammy: await add('self-improve-dd11-1', 'yammy/dd11/1', { land: true }) }
  for (const tree of Object.values(dirty)) await writeFile(path.join(tree, 'untracked.txt'), 'work\n')
  // A live loop in a session, and a live run in a variant of a decided comparison.
  const live = await add('start-live-1', 'gusta-session-start-live-1', { land: true })
  const gitDir = await git(live, 'rev-parse', '--absolute-git-dir')
  await writeFile(path.join(gitDir, 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag: 'live', branch: 'gusta-session-start-live-1', root: live, sourceRoot: root }))
  await mkdir(path.join(workspace.git.commonDir, 'gusta', 'v1', 'loops', 'live'), { recursive: true })
  await writeFile(path.join(workspace.git.commonDir, 'gusta', 'v1', 'loops', 'live', 'loop.json'), JSON.stringify({ running: true }))
  const cart = await comparison(setup, 'cart', ['a', 'b', 'c'], { a: { active: process.pid } })
  await writeFile(path.join(cart.c.path, 'untracked.txt'), 'work\n')
  await choose(root, 'cart', ['b'])
  // Not GUSTA's: a manual worktree in the home on a branch of another name, and one elsewhere on a branch named like a session's.
  const manual = await add('fix-login', 'fix/login', { land: true })
  const elsewhere = await add('by-hand', 'gusta-session-by-hand', { land: true, at: temporary })
  // A landed session whose remote branch moved since: the local one goes, the remote one stays.
  const moved = await add('start-moved-1', 'gusta-session-start-moved-1', { land: true })
  await git(root, 'push', '-q', 'origin', `${await git(root, 'rev-parse', 'main~1')}:refs/heads/gusta-session-start-moved-1`)

  const result = await prune()
  assert.deepEqual([...Object.values(dirty), live, ...Object.values(cart).map((tree) => tree.path), manual, elsewhere, moved].map((tree) => existsSync(tree)),
    [true, true, true, true, true, true, true, true, true, false], JSON.stringify(result))
  for (const branch of ['gusta-session-start-dirty-1', 'integration/dirty', 'yammy/dd11/1', 'ab/cart/c']) assert.match(reasonOf(result, branch), /미커밋 변경/)
  assert.match(reasonOf(result, 'gusta-session-start-live-1'), /loop가 실행 중/)
  assert.match(reasonOf(result, 'ab/cart/a'), /실행이 진행 중/)
  assert.match(reasonOf(result, 'origin/gusta-session-start-moved-1'), /원격 브랜치/)
  assert.deepEqual(await setup.remoteHeads(), ['gusta-session-start-moved-1'])
  assert.deepEqual(await setup.heads(), ['ab/cart/a', 'ab/cart/b', 'ab/cart/c', 'fix/login', 'gusta-session-by-hand', 'gusta-session-start-dirty-1', 'gusta-session-start-live-1', 'integration/dirty', 'yammy/dd11/1'])
  assert.deepEqual(result.removed, { session: 1, candidate: 0, yammy: 0, variant: 0 })
})

test('a landed session whose loop was killed goes, and one whose loop runs here or on another machine stays', async (t) => {
  const { root, workspace, add, prune } = await project(t)
  const { pid: dead } = spawnSync(process.execPath, ['-e', '']), host = os.hostname()
  const trees = []
  for (const [tag, loop] of Object.entries({ killed: { host, pid: dead }, runs: { host, pid: process.pid }, away: { host: 'another-machine', pid: dead } })) {
    const branch = `gusta-session-start-${tag}-1`, tree = await add(`start-${tag}-1`, branch, { land: true })
    await writeFile(path.join(await git(tree, 'rev-parse', '--absolute-git-dir'), 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag, branch, root: tree, sourceRoot: root }))
    const folder = path.join(workspace.git.commonDir, 'gusta', 'v1', 'loops', tag)
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'loop.json'), JSON.stringify({ running: true, ...loop }))
    trees.push(tree)
  }
  const result = await prune()
  assert.deepEqual(trees.map((tree) => existsSync(tree)), [false, true, true], JSON.stringify(result))
  for (const tag of ['runs', 'away']) assert.match(reasonOf(result, `gusta-session-start-${tag}-1`), /loop가 실행 중/)
})

test('vibe prune prints counts by kind, the space freed and the count kept for work not landed in one line', async (t) => {
  const { root, add, prune } = await project(t)
  await add('start-done-1', 'gusta-session-start-done-1', { land: true })
  await add('start-open-1', 'gusta-session-start-open-1')
  const result = await prune({ measure: async () => 3 * 2 ** 20 })
  assert.equal(result.summary, '정리: 세션 1 · 통합 후보 0 · Yammy 후보 0 · 비교 변형 0 · 3.0 MB 확보 · 반영 전이라 보존 1')
  await add('integration-cli', 'integration/cli', { land: true })
  const printed = await execute(process.execPath, [new URL('../bin/gusta.mjs', import.meta.url).pathname, 'vibe', 'prune'], { cwd: root, encoding: 'utf8' })
  const lines = printed.stderr.trim().split('\n')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^정리: 세션 0 · 통합 후보 1 · Yammy 후보 0 · 비교 변형 0 · \d+(\.\d)? (KB|MB|GB) 확보 · 반영 전이라 보존 1$/)
  assert.equal(JSON.parse(printed.stdout).summary, lines[0])
})

test('prune-branches: false removes no branch and no worktree', async (t) => {
  const setup = await project(t)
  const { root, add, prune } = setup
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n- prune-branches: false\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'keep everything')
  const trees = [await add('start-done-1', 'gusta-session-start-done-1', { land: true }), await add('integration-tok1', 'integration/tok1', { land: true }), await add('self-improve-ab12-1', 'yammy/ab12/1', { land: true })]
  const cart = await comparison(setup, 'cart', ['a', 'b'])
  await choose(root, 'cart', ['b'])
  const result = await prune()
  assert.equal(result.skipped, 'prune-branches: false')
  assert.deepEqual([...trees, cart.a.path, cart.b.path].map((tree) => existsSync(tree)), [true, true, true, true, true])
  assert.deepEqual(await setup.heads(), ['ab/cart/a', 'ab/cart/b', 'gusta-session-start-done-1', 'integration/tok1', 'yammy/ab12/1'])
})

test('a loop that ended with an error still calls the removal, and keeps its own snapshot', async (t) => {
  const { root } = await fixture(t, 1)
  const passed = async () => ({ ok: true, checks: [] })
  const calls = []
  const result = await vibeLoop({ targetRoot: root, tag: 'bbbb', provider: 'codex', maxUnits: 1 }, {
    preflight: passed, monitor: passed, check: passed, push: passed,
    prune: async (options) => { calls.push(options); return { ok: true, pruned: [], kept: [] } },
    execute: async () => { throw new Error('the unit broke') },
  })
  assert.equal(result.ok, false)
  assert.ok(result.error)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tag, undefined)
})

// A landed branch in a worktree, with one commit made after its landing: the closing report of a run.
async function reportAfterLanding({ root, add }, name, branch, { files = ['spec/reports/run.md', 'spec/STATE.md'], push = true, at } = {}) {
  const tree = await add(name, branch, { land: true, ...(at ? { at } : {}) })
  for (const file of files) {
    await mkdir(path.join(tree, path.dirname(file)), { recursive: true })
    await appendFile(path.join(tree, file), `${name}\n`)
  }
  await git(tree, 'add', '-A'); await git(tree, 'commit', '-q', '-m', `${name} report`)
  if (push) await git(root, 'push', '-q', 'origin', branch)
  return tree
}

test('a session worktree that differs from land in its report and STATE alone goes with its branch here and on the remote', async (t) => {
  const setup = await project(t)
  const { heads, remoteHeads, prune } = setup
  const both = await reportAfterLanding(setup, 'start-both-1', 'gusta-session-start-both-1')
  const report = await reportAfterLanding(setup, 'start-report-1', 'gusta-session-start-report-1', { files: ['spec/reports/later.md'] })
  const result = await prune({ measure: async () => 3 * 2 ** 20 })
  assert.deepEqual([existsSync(both), existsSync(report)], [false, false], JSON.stringify(result))
  assert.deepEqual([await heads(), await remoteHeads()], [[], []])
  assert.ok(result.pruned.includes('origin/gusta-session-start-both-1'))
  assert.deepEqual([result.removed.session, result.freedBytes, result.keptUnlanded], [2, 6 * 2 ** 20, 0])
  assert.equal(result.summary, '정리: 세션 2 · 통합 후보 0 · Yammy 후보 0 · 비교 변형 0 · 6.0 MB 확보 · 반영 전이라 보존 0')
})

test('a session with a report commit stays while it is changed or worked in, and its remote branch stays once it moved', async (t) => {
  const setup = await project(t)
  const { root, workspace, heads, remoteHeads, prune } = setup
  const session = (name, options) => reportAfterLanding(setup, name, `gusta-session-${name}`, options)
  const changed = await session('start-changed-1')
  await appendFile(path.join(changed, 'spec/STATE.md'), 'more\n')
  const untracked = await session('start-untracked-1')
  await writeFile(path.join(untracked, 'untracked.txt'), 'work\n')
  const live = await session('start-live-1')
  await writeFile(path.join(await git(live, 'rev-parse', '--absolute-git-dir'), 'gusta-session.json'), JSON.stringify({ schemaVersion: 1, kind: 'start', tag: 'live', branch: 'gusta-session-start-live-1', root: live, sourceRoot: root }))
  await mkdir(path.join(workspace.git.commonDir, 'gusta', 'v1', 'loops', 'live'), { recursive: true })
  await writeFile(path.join(workspace.git.commonDir, 'gusta', 'v1', 'loops', 'live', 'loop.json'), JSON.stringify({ running: true }))
  const working = await session('start-working-1')
  await vibeBeat({ targetRoot: working, tag: 'busy', mode: 'pair' })
  // Somebody pushed to the remote branch after GUSTA did: the local one goes, the remote one stays.
  const moved = await session('start-moved-1')
  await git(root, 'push', '-qf', 'origin', `${await git(root, 'rev-parse', 'main~1')}:refs/heads/gusta-session-start-moved-1`)

  const result = await prune()
  assert.deepEqual([changed, untracked, live, working, moved].map((tree) => existsSync(tree)), [true, true, true, true, false], JSON.stringify(result))
  for (const name of ['changed', 'untracked']) assert.match(reasonOf(result, `gusta-session-start-${name}-1`), /미커밋 변경/)
  assert.match(reasonOf(result, 'gusta-session-start-live-1'), /loop가 실행 중/)
  assert.match(reasonOf(result, 'gusta-session-start-working-1'), /공동 통합 참여자\(working\)/)
  assert.match(reasonOf(result, 'origin/gusta-session-start-moved-1'), /원격 브랜치/)
  const stayed = ['changed', 'live', 'untracked', 'working'].map((name) => `gusta-session-start-${name}-1`)
  // The live session row made the coordination and integration branches beside the sessions' own.
  const sessions = async () => [await heads(), await remoteHeads()].map((names) => names.filter((name) => name.startsWith('gusta-session-')))
  assert.deepEqual(await sessions(), [stayed, [...stayed, 'gusta-session-start-moved-1'].sort()])

  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n- prune-branches: false\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'keep everything')
  const kept = await session('start-kept-1')
  assert.equal((await prune()).skipped, 'prune-branches: false')
  assert.equal(existsSync(kept), true)
  assert.ok((await heads()).includes('gusta-session-start-kept-1'))
})

test('a session that differs from land in a product file or in another spec file stays and is counted as kept', async (t) => {
  const setup = await project(t)
  const { heads, remoteHeads, prune } = setup
  const session = (name, files) => reportAfterLanding(setup, name, `gusta-session-${name}`, { files })
  const trees = [await session('start-product-1', ['spec/reports/run.md', 'src.txt']), await session('start-spec-1', ['spec/STATE.md', 'spec/ssot/ARCH.md'])]
  const result = await prune()
  assert.deepEqual(trees.map((tree) => existsSync(tree)), [true, true], JSON.stringify(result))
  const branches = ['gusta-session-start-product-1', 'gusta-session-start-spec-1']
  assert.deepEqual([await heads(), await remoteHeads()], [branches, branches])
  for (const branch of branches) assert.match(reasonOf(result, branch), /없는 커밋/)
  assert.deepEqual([result.removed.session, result.keptUnlanded], [0, 2])
})

test('every other kind reads a branch that differs from land in records alone as ahead', async (t) => {
  const setup = await project(t)
  const { root, workspace, home, heads, remoteHeads, prune } = setup
  // A conversation's work folder is the server's to remove (sweepWorkspaces): this removal leaves it.
  const chat = await reportAfterLanding(setup, 'chat-ab12', 'gusta-chat-ab12')
  const candidate = await reportAfterLanding(setup, 'integration-tok1', 'integration/tok1')
  const yammy = await reportAfterLanding(setup, 'self-improve-ab12-1', 'yammy/ab12/1')
  const variant = await reportAfterLanding(setup, 'ab-cart-a', 'ab/cart/a')
  await mkdir(path.join(runtimeRoot(workspace), 'ab'), { recursive: true })
  await writeFile(path.join(runtimeRoot(workspace), 'ab', 'cart.json'), JSON.stringify({ slug: 'cart', variants: { a: { branch: 'ab/cart/a', path: variant, runs: [] } } }))

  const result = await prune()
  assert.deepEqual([chat, candidate, yammy, variant].map((tree) => existsSync(tree)), [true, true, true, true], JSON.stringify(result))
  const branches = ['ab/cart/a', 'gusta-chat-ab12', 'integration/tok1', 'yammy/ab12/1']
  assert.deepEqual([await heads(), await remoteHeads()], [branches, branches])
  for (const branch of ['integration/tok1', 'yammy/ab12/1']) assert.match(reasonOf(result, branch), /없는 커밋/)
  assert.match(reasonOf(result, 'ab/cart/a'), /고르지 않은 비교/)
  assert.equal(await recordedChoice(root, 'showcase', 'cart'), null)
  // The server's own removal of that folder, with a conversation that is not busy.
  const swept = await sweepWorkspaces({ root, conversations: [{ id: 'ab12', busy: false }], sizes: false })
  assert.equal(path.dirname(chat), home)
  assert.deepEqual([swept.removed, swept.kept.map((entry) => entry.why), existsSync(chat)], [0, ['ahead'], true], JSON.stringify(swept))
})

test('a landed session worktree stays while a sketch is served from it, and the reason names the sketch', async (t) => {
  const { root, add, prune } = await project(t)
  const branch = 'gusta-session-start-sketch-1', tree = await add('start-sketch-1', branch, { land: true })
  const other = await add('start-plain-1', 'gusta-session-start-plain-1', { land: true })
  const server = await sketchServe({ targetRoot: tree, slug: 'brief' })
  t.after(() => { try { process.kill(server.pid, 'SIGKILL') } catch {} })
  const kept = await prune()
  assert.deepEqual([existsSync(tree), existsSync(other)], [true, false], JSON.stringify(kept))
  assert.match(reasonOf(kept, branch), /스케치.*brief/)
  assert.deepEqual([kept.removed.session, kept.keptUnlanded], [1, 0])
  const records = path.join(root, '.git/gusta/v1/sketch')
  await sketchStop({ targetRoot: root, slug: 'brief' })
  await writeFile(path.join(records, 'torn.json'), '{')
  assert.match(reasonOf(await prune(), branch), /torn.*읽을 수 없/)
  await sketchStop({ targetRoot: root, slug: 'torn' })
  assert.equal((await prune()).removed.session, 1)
  assert.equal(existsSync(tree), false)
})
