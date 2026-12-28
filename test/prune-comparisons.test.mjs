import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { vibePrune, CLOSED_COMPARISON_KEEP_MS } from '../src/prune.mjs'
import { abBench, abClose, abExec, abHold, abKeep, abPublish, abResume, abRun, abServe, abStart, abStop } from '../src/vibe-ab.mjs'
import { choices, recordedChoice, settleByRecord } from '../src/choices.mjs'
import { atomicJSON, processAlive } from '../src/loop-control.mjs'
import { yymmdd } from '../src/spec-format.mjs'
import { gitInput, inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot, worktreeHome } from '../src/work-runtime.mjs'
import { archiveTask, execute, git, machines, signedIn } from './helpers/vibe-fixture.mjs'

// vibe prune --comparisons, the removal at the end of a planning conversation (ARCH-33).
const MINUTE = 60 * 1000
const past = { now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS + MINUTE }
const line = (variants, space, kept) => `정리: 세션 0 · 통합 후보 0 · Yammy 후보 0 · 비교 변형 ${variants} · ${space} 확보 · 반영 전이라 보존 ${kept}`
// What follows the counts while comparisons are still open.
const still = (...slugs) => ` · 열린 비교 ${slugs.join(', ')} — 골랐으면 vibe ab keep <slug> --variant <v>, 고르지 않고 끝냈으면 vibe ab stop <slug> --remove, 나중에 볼 것이면 그대로 두세요`
const reasons = (result) => result.kept.map(({ comparison, reason }) => [comparison, reason])
const refs = async (root, ...under) => Object.fromEntries((await git(root, 'for-each-ref', '--format=%(refname) %(objectname)', ...under)).split('\n').filter(Boolean).map((entry) => entry.split(' ')))
const names = async (root) => Object.keys(await refs(root, 'refs/heads/ab/')).map((name) => name.slice('refs/heads/ab/'.length))
const save = async (root, message) => { await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', message); await git(root, 'push', '-q', 'origin', 'main') }
const choiceRef = (slug) => `refs/gusta/choices/showcase/${slug}`
// A commit in the worktree of a variant that no command made.
const edit = async (at, name = 'mine') => { await writeFile(path.join(at, `${name}.txt`), `${name}\n`); await git(at, 'add', '-A'); await git(at, 'commit', '-q', '-m', name) }
// A commit that holds one file, as the CLI keeps a choice or the record of a loop.
async function holding(root, file, text) {
  const blob = String(await gitInput(root, ['hash-object', '-w', '--stdin'], text)).trim()
  return git(root, 'commit-tree', String(await gitInput(root, ['mktree'], `100644 blob ${blob}\t${file}\n`)).trim(), '-m', 'x')
}
// A command that says it began and waits to be let go. It changes no file of the worktree, and it ends by itself in time
// or once the folders of the test are gone.
function waiting(home, name) {
  const [begun, go] = ['begun', 'go'].map((step) => path.join(home, `${name}.${step}`))
  return { command: `node -e "const fs=require('fs');fs.writeFileSync('${begun}','');const end=Date.now()+20000;while(fs.existsSync('${begun}')&&!fs.existsSync('${go}')&&Date.now()<end)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20)"`,
    begun: async () => { for (const end = Date.now() + 20000; !existsSync(begun) && Date.now() < end;) await sleep(20) }, go: () => writeFile(go, '') }
}
// What a run asks of its provider. One that should not begin never reaches a real one.
const session = { inspect: async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }] }), catalog: signedIn, flags: async () => [], execute: async () => { throw new Error('the session ran') } }

// A clone with a remote and a land branch. A comparison `vibe ab start` made there is published, so its choice is shared.
async function project(t, settings = '- land: main\n') {
  const { a: root, b: other, remote } = await machines(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n${settings}`)
  await save(root, 'settings')
  const workspace = await inspectWorkspace({ targetRoot: root }), runtime = runtimeRoot(workspace), home = worktreeHome(workspace)
  const file = (slug) => path.join(runtime, 'ab', `${slug}.json`)
  const record = async (slug) => JSON.parse(await readFile(file(slug), 'utf8'))
  const start = async (...slugs) => { for (const slug of slugs) assert.ok((await abStart({ targetRoot: root, slug, basePort: 5301 })).published.pushed) }
  // Planning ended today with `prototype` in each record: what it keeps is chosen, and '- -' drops the comparison.
  const plan = async (records) => {
    await mkdir(path.join(root, 'spec/ideation'), { recursive: true })
    for (const [slug, prototype] of Object.entries(records)) await writeFile(path.join(root, 'spec/ideation', `${slug}.md`), `# IDEATION ${slug}\n> st:ready@${yymmdd()} | stage:3 | ${slug}\n## prototype\n${prototype}\n`)
    await save(root, 'plan')
  }
  // The owner's own act in the list of choices, on this device or another one.
  const act = async (slug, action, selected, targetRoot = root) => {
    const group = (await choices({ targetRoot, archived: true })).groups.find((entry) => entry.id === `showcase:${slug}`)
    await choices({ targetRoot, action, id: group.id, revision: group.revision, selected })
  }
  // The remote does not answer a device while `run` works.
  const offline = async (run, targetRoot = root) => {
    await git(targetRoot, 'remote', 'set-url', 'origin', path.join(home, 'gone.git'))
    try { return await run() } finally { await git(targetRoot, 'remote', 'set-url', 'origin', remote) }
  }
  // A screen the comparison serves. It ends by itself once this test process is gone and its input closes.
  const serve = async (slug, name) => {
    const screen = spawn(process.execPath, ['-e', 'process.stdin.on("end", () => process.exit()).resume()'], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] })
    const ended = once(screen, 'exit')
    t.after(async () => { try { process.kill(-screen.pid, 'SIGKILL') } catch {} await ended })
    const live = await record(slug)
    live.variants[name].server = { pid: screen.pid }
    await atomicJSON(file(slug), live)
    return { alive: () => processAlive(screen.pid), ended }
  }
  const sweep = (options = {}) => vibePrune({ targetRoot: root, comparisons: true, measure: async () => 4096, ...options })
  return { root, other, remote, runtime, home, file, record, start, plan, act, offline, serve, sweep }
}
// What stands of a comparison: its refs with their commits, its record and its worktrees.
async function standing({ root, remote, file }, slug) {
  const under = [`refs/heads/ab/${slug}/`, choiceRef(slug)]
  return { here: await refs(root, ...under), remote: await refs(remote, ...under), record: await readFile(file(slug), 'utf8'),
    trees: (await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter((entry) => entry.startsWith('worktree ') && entry.includes(`/ab-${slug}-`)) }
}
// The shared choices of comparisons with their commits: as the remote holds them, or as this clone last copied them.
const shared = async (from, under = 'refs/gusta/choices/') => Object.entries(await refs(from, under)).filter(([name]) => name.includes('/choices/showcase/')).map(([name, commit]) => [name.split('/').at(-1), commit])
const selection = async (root, slug) => JSON.parse(await git(root, 'show', `${choiceRef(slug)}:selection.json`))
// The shared choice of a comparison as it was made: a removal writes it again in a commit of its own, with this text and time.
const made = (remote, slug, at = choiceRef(slug)) => git(remote, 'show', '-s', '--format=%T %ct', at)

test('--comparisons stores what the planning record settled, closes the variants not chosen and removes a closed comparison 14 days after its choice, here and on the remote', async (t) => {
  const setup = await project(t), { root, remote, file } = setup
  await setup.start('kept', 'dropped', 'picked', 'ended', 'open')
  await setup.plan({ kept: '- [o] b: the second one', dropped: '- -' })
  await setup.act('picked', 'select', ['b'])
  await abStop({ targetRoot: root, slug: 'ended', remove: true })
  const screen = await setup.serve('open', 'a'), open = await standing(setup, 'open')

  const first = await setup.sweep()
  assert.equal(first.summary, line(4, '16 KB', 1) + still('open'), JSON.stringify(first))
  assert.deepEqual(reasons(first), [['open', '소유자가 아직 고르지 않은 비교입니다.']])
  for (const [slug, selected, by] of [['kept', ['b'], 'record'], ['dropped', [], 'record'], ['picked', ['b'], undefined]]) {
    const stored = await selection(remote, slug)
    assert.deepEqual([stored.selected, stored.by, stored.discarded], [selected, by, selected.length ? undefined : true])
  }
  assert.deepEqual(open.remote[choiceRef('open')], undefined)
  // The chosen variant stays. So does every branch of the showcase its record dropped, without a worktree.
  const branches = ['dropped/a', 'dropped/b', 'kept/b', 'open/a', 'open/b', 'picked/b']
  const published = (slugs) => [...branches.filter((name) => slugs.includes(name.split('/')[0])), ...slugs.map((slug) => `${slug}/record`)].sort()
  const all = ['dropped', 'ended', 'kept', 'open', 'picked']
  assert.deepEqual([await names(root), await names(remote)], [branches, published(all)])
  const trees = async (slug) => Object.values((await setup.record(slug)).variants).map((variant) => Boolean(variant.path && existsSync(variant.path)))
  assert.deepEqual([await trees('kept'), await trees('dropped'), await trees('picked'), await trees('open')], [[false, true], [false, false], [false, true], [true, true]])

  // Within the time nothing more goes, and the stored choices are the same commits.
  const stored = await refs(remote, 'refs/gusta/choices/')
  const soon = await setup.sweep({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS - MINUTE })
  assert.equal(soon.summary, line(0, '0 KB', 1) + still('open'))
  assert.deepEqual([await names(root), await names(remote), soon.pruned, await refs(remote, 'refs/gusta/choices/')], [branches, published(all), [], stored])
  assert.deepEqual(all.map((slug) => existsSync(file(slug))), [true, true, true, true, true])

  // Past it, the two that ended go with what was left of them, also where somebody deleted a branch here. One whose chosen
  // variant stands has not ended.
  await git(root, 'branch', '-q', '-D', 'ab/dropped/a')
  const later = await setup.sweep({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS + MINUTE })
  const rest = ['kept', 'open', 'picked']
  assert.deepEqual([await names(root), await names(remote)], [branches.filter((name) => !name.startsWith('dropped/')), published(rest)], JSON.stringify(later))
  assert.deepEqual(all.map((slug) => existsSync(file(slug))), [false, false, true, true, true])
  assert.deepEqual(later.pruned.sort(), ['ab/dropped/a', 'ab/dropped/b', 'ab/dropped/record', 'ab/ended/record'])
  // The one that waits for its owner is as it was, its screen too.
  assert.deepEqual([await standing(setup, 'open'), screen.alive()], [open, true])
})

test('a variant the owner did not choose goes with its branch, also when only the branch was left of it', async (t) => {
  const setup = await project(t), { root, other, remote } = setup
  await setup.start('again')
  await setup.plan({ again: '- -' })
  // A device that does not hold the comparison stores the choice and has nothing to close.
  await git(other, 'pull', '-q')
  assert.equal((await setup.sweep({ targetRoot: other })).summary, line(0, '0 KB', 0))
  assert.deepEqual([(await selection(remote, 'again')).by, await names(remote)], ['record', ['again/a', 'again/b', 'again/record']])
  assert.equal((await setup.sweep()).summary, line(2, '8 KB', 0))
  assert.deepEqual([(await recordedChoice(root, 'showcase', 'again')).by, await names(root)], ['record', ['again/a', 'again/b']])
  // The owner takes one of the dropped variants after all.
  await setup.act('again', 'clear'); await setup.act('again', 'select', ['b'])
  const tip = await git(root, 'rev-parse', 'ab/again/b')
  await git(root, 'branch', '-q', '-D', 'ab/again/b')
  assert.deepEqual(reasons(await setup.sweep()), [['again', '이 기기의 비교가 원격의 것과 다릅니다. vibe ab resume again로 맞춘 뒤 다시 실행하세요.']])
  await git(root, 'branch', 'ab/again/b', tip)
  const result = await setup.sweep()
  assert.deepEqual([await names(root), await names(remote), result.pruned], [['again/b'], ['again/b', 'again/record'], ['ab/again/a']], JSON.stringify(result))
  assert.equal(result.summary, line(0, '0 KB', 0))
})

test('--comparisons changes nothing of another kind, and fetches no land branch', async (t) => {
  const setup = await project(t), { root, other, remote, runtime, home } = setup
  // Everything here has landed or ended: the whole removal takes all of it, but for what is the always-on server's.
  await git(root, 'branch', 'sketch/old')
  for (const id of ['T001', 'T002']) await archiveTask(root, id)
  const done = path.join(root, 'spec/tasks/done/T001.first.md')
  await writeFile(done, (await readFile(done, 'utf8')).replace('| dep:-', '| dep:- | ref:sketch/old'))
  await save(root, 'done')
  const add = async (name, branch, landed = false) => {
    await git(root, 'worktree', 'add', '-q', ...(branch ? ['-b', branch] : ['--detach']), path.join(home, name), 'main')
    if (!landed) return
    await writeFile(path.join(home, name, `${name}.txt`), name)
    await git(path.join(home, name), 'add', '-A'); await git(path.join(home, name), 'commit', '-q', '-m', name)
    await git(root, 'merge', '-q', '--no-edit', branch)
  }
  await add('start-done-1', 'gusta-session-start-done-1', true)
  await add('integration-tok1', 'integration/tok1', true)
  await add('self-improve-ab12-1', 'yammy/ab12/1', true)
  await add('grp-plan', 'work/grp', true)
  await add('chat-abcd', 'gusta-chat-abcd')
  await add('preview-cart', null)
  await mkdir(runtime, { recursive: true })
  await writeFile(path.join(runtime, 'state.json'), JSON.stringify({ schemaVersion: 1, attempts: {}, history: [],
    groups: { grp: { id: 'grp', branch: 'work/grp', baseRef: 'main', path: path.join(home, 'grp-plan'), managed: true, status: 'active', createdAt: '2026-01-01T00:00:00.000Z' } } }))
  // What a loop left whose branch is gone, the number of a task that is planned by now, and an old run record.
  await git(root, 'update-ref', 'refs/gusta/units/loop0001/T001-1', 'main')
  await git(root, 'update-ref', 'refs/gusta/loops/loop0001', await holding(root, 'record.json', JSON.stringify({ schemaVersion: 1, tag: 'loop0001', branch: 'gone' })))
  await git(root, 'update-ref', 'refs/gusta/task-ids/T001', 'main')
  const log = path.join(runtime, 'loops', 'old00001', 'loop.json')
  await mkdir(path.dirname(log), { recursive: true }); await writeFile(log, '{"tag":"old00001"}')
  for (const old of [log, path.dirname(log)]) await utimes(old, new Date('2026-01-01'), new Date('2026-01-01'))
  await git(root, 'push', '-q', 'origin', 'main', 'sketch/old', 'gusta-session-start-done-1', 'yammy/ab12/1', 'refs/gusta/units/loop0001/T001-1', 'refs/gusta/loops/loop0001', 'refs/gusta/task-ids/T001')
  await setup.start('cart')
  await setup.plan({ cart: '- [o] b: the second one' })
  // Another clone pushed since: this one does not know it, and need not.
  await git(other, 'pull', '-q'); await writeFile(path.join(other, 'other.txt'), 'x'); await save(other, 'other')

  const comparisons = /^refs\/(?:heads|remotes\/origin)\/ab\/|^refs\/gusta\/choice/
  const others = async (from) => Object.entries(await refs(from)).filter(([name]) => !comparisons.test(name))
  const folders = async () => (await readdir(home)).filter((name) => !name.startsWith('ab-')).sort()
  const rest = async () => ({ here: await others(root), remote: await others(remote), folders: await folders(), state: await readFile(path.join(runtime, 'state.json'), 'utf8'), log: existsSync(log) })
  const before = await rest()
  const result = await setup.sweep()
  assert.deepEqual([result.summary, await names(root)], [line(1, '4 KB', 0), ['cart/b']], JSON.stringify(result))
  assert.deepEqual(await rest(), before)
  assert.deepEqual(result.pruned.map((entry) => path.basename(entry)), ['ab-cart-a', 'a'])

  // The same fixture under the whole removal: each of them could have gone.
  const whole = await vibePrune({ targetRoot: root })
  const after = await rest(), left = after.here.map(([name]) => name).concat(after.remote.map(([name]) => name))
  assert.deepEqual([after.folders, after.log, JSON.parse(after.state).groups.grp.status], [['chat-abcd', 'preview-cart'], false, 'pruned'], JSON.stringify(whole))
  assert.deepEqual(left.filter((name) => /session|integration\/|yammy|work\/|sketch|units|loops|task-ids/.test(name)), [])
})

// Each comparison here is settled by its planning record, which keeps b, and serves a screen. Without its cause it would
// be closed as `free` is.
const CAUSES = {
  runs: { reason: /변형 b의 실행이 진행 중/, make: async ({ file, record }, slug) => { const live = await record(slug); live.variants.b.active = process.pid; await writeFile(file(slug), JSON.stringify(live)) } },
  held: { reason: /작업 묶음 grp의 단위 u1/, make: async ({ runtime, record }, slug) => writeFile(path.join(runtime, 'state.json'), JSON.stringify({ schemaVersion: 1, history: [],
    groups: { grp: { id: 'grp', status: 'active' } }, attempts: { u1: { id: 'u1', group: 'grp', workspace: (await record(slug)).variants.a.path } } })) },
  changed: { reason: /변형 b에 미커밋 변경/, make: async ({ record }, slug) => writeFile(path.join((await record(slug)).variants.b.path, 'spec/STATE.md'), 'changed\n') },
  untracked: { reason: /변형 a에 미커밋 변경/, make: async ({ record }, slug) => writeFile(path.join((await record(slug)).variants.a.path, 'new.txt'), 'new\n') },
  moved: { reason: /변형 a의 작업 공간이 비교 기록과 다릅니다/, make: async ({ record }, slug) => git((await record(slug)).variants.a.path, 'switch', '-q', '-c', 'mine') },
  locked: { reason: /변형 a의 작업 공간이 잠겨 있습니다/, make: async ({ root, record }, slug) => git(root, 'worktree', 'lock', (await record(slug)).variants.a.path) },
  damaged: { reason: /비교 기록을 읽지 못했습니다/, make: async ({ file }, slug) => writeFile(file(slug), (await readFile(file(slug), 'utf8')).slice(0, 60)) },
  broken: { reason: /^원격의 비교 기록을 읽지 못했습니다\.$/, make: async ({ root }, slug) => git(root, 'push', '-q', '--force', 'origin', `${await holding(root, 'record.json', '{')}:refs/heads/ab/${slug}/record`) },
  // The owner's choice was stored before, and the chosen variant works on.
  chosen: { reason: /변형 b의 실행이 진행 중/, make: async (setup, slug) => { await setup.act(slug, 'clear'); await setup.act(slug, 'select', ['b']); await CAUSES.runs.make(setup, slug) } },
  // Another device shared it. This clone learns of it from the sync of the command itself.
  shared: { reason: /선택이 있지만 읽지 못했습니다: refs\/gusta\/choice-cache\/\w+\/choices\/showcase\/shared$/, make: async ({ other }, slug) =>
    git(other, 'push', '-q', 'origin', `${await holding(other, 'selection.json', '{"schemaVersion":1,')}:${choiceRef(slug)}`) },
  own: { reason: /선택이 있지만 읽지 못했습니다: refs\/gusta\/choices\/showcase\/own$/, make: async ({ root }, slug) =>
    git(root, 'update-ref', choiceRef(slug), await holding(root, 'selection.json', '{"schemaVersion":1,')) },
  // The owner's shared choice reads well. The one this machine holds may stand before it, and does not read.
  both: { reason: /선택이 있지만 읽지 못했습니다: refs\/gusta\/choices\/showcase\/both$/, make: async ({ root, act }, slug) => {
    await act(slug, 'clear'); await act(slug, 'select', ['b'])
    await git(root, 'update-ref', choiceRef(slug), await holding(root, 'selection.json', '{"schemaVersion":1,'))
  } },
}

test('a comparison that is in use, or whose record or choice cannot be read, is left whole: no choice, no variant, no screen, no branch and no record changes', async (t) => {
  const setup = await project(t), slugs = Object.keys(CAUSES), screens = {}
  await setup.start(...slugs, 'free')
  await setup.plan(Object.fromEntries([...slugs, 'free'].map((slug) => [slug, '- [o] b: the second one'])))
  for (const slug of [...slugs, 'free']) screens[slug] = await setup.serve(slug, 'a')
  for (const slug of slugs) await CAUSES[slug].make(setup, slug)
  const before = Object.fromEntries(await Promise.all(slugs.map(async (slug) => [slug, await standing(setup, slug)])))
  const result = await setup.sweep()
  assert.equal(result.summary, line(1, '4 KB', slugs.length), JSON.stringify(result))
  assert.deepEqual(result.kept.map((entry) => entry.comparison).sort(), [...slugs].sort())
  for (const slug of slugs) {
    assert.match(result.kept.find((entry) => entry.comparison === slug).reason, CAUSES[slug].reason)
    assert.deepEqual(await standing(setup, slug), before[slug], slug)
    assert.equal(before[slug].trees.length, 2, slug)
    assert.equal(screens[slug].alive(), true, slug)
  }
  // Only what a cause left there is a choice of theirs, at the same commit.
  const stored = Object.keys(await refs(setup.remote, 'refs/gusta/choices/')).concat(Object.keys(await refs(setup.root, 'refs/gusta/choices/')))
  assert.deepEqual(stored.sort(), ['both', 'both', 'chosen', 'free', 'own', 'shared'].map(choiceRef))
  assert.deepEqual(await shared(setup.root, 'refs/gusta/choice-cache/'), await shared(setup.remote))
  assert.equal((await screens.free.ended)[1], 'SIGTERM')
  assert.deepEqual((await selection(setup.remote, 'free')).selected, ['b'])
})

test('with the shared selections out of reach a comparison whose selection is shared is left whole, and one of this machine alone is closed', async (t) => {
  const setup = await project(t), { root, remote, home, file } = setup
  // The owner chose in one of the two shared ones, and this clone has a copy of that choice.
  await setup.start('picked', 'shared')
  await setup.act('picked', 'select', ['b'])
  // Never published: nothing on the remote says anything of its choice.
  const variants = {}
  for (const name of ['a', 'b']) {
    variants[name] = { branch: `ab/alone/${name}`, path: path.join(home, `ab-alone-${name}`), runs: [] }
    await git(root, 'worktree', 'add', '-q', '-b', variants[name].branch, variants[name].path, 'main')
  }
  await writeFile(file('alone'), JSON.stringify({ slug: 'alone', createdAt: new Date().toISOString(), variants }))
  await setup.plan({ shared: '- [o] b: the second one', alone: '- [o] b: the second one' })
  const screen = await setup.serve('shared', 'a')
  const state = async () => [await standing(setup, 'picked'), await standing(setup, 'shared'), await shared(root, 'refs/gusta/choice-cache/')], before = await state()
  assert.deepEqual(before[2].map(([slug]) => slug), ['picked'])
  await git(root, 'remote', 'set-url', 'origin', path.join(home, 'gone.git'))
  const result = await setup.sweep(), reason = '원격의 선택을 읽지 못했습니다.'
  assert.deepEqual([result.summary, result.kept.map((entry) => [entry.comparison, entry.reason])], [line(1, '4 KB', 2), [['picked', reason], ['shared', reason]]], JSON.stringify(result))
  assert.deepEqual([await state(), screen.alive()], [before, true])
  assert.deepEqual([(await selection(root, 'alone')).selected, existsSync(variants.a.path), existsSync(variants.b.path)], [['b'], false, true])
  // Once the remote answers, the next end closes both.
  await git(root, 'remote', 'set-url', 'origin', remote)
  assert.equal((await setup.sweep()).summary, line(2, '8 KB', 0))
  assert.deepEqual([(await selection(remote, 'shared')).selected, await names(remote)], [['b'], ['picked/b', 'picked/record', 'shared/b', 'shared/record']])
})

test('a comparison another device started apart under the same name decides nothing over the one here', async (t) => {
  const setup = await project(t), { root, other, remote, home, file } = setup, slugs = ['chosen', 'planned']
  await git(other, 'pull', '-q')
  for (const slug of slugs) assert.ok((await abStart({ targetRoot: other, slug, basePort: 5301 })).published.pushed)
  const [group] = (await choices({ targetRoot: other })).groups.filter((entry) => entry.id === 'showcase:chosen')
  await choices({ targetRoot: other, action: 'select', id: group.id, revision: group.revision, selected: ['a'] })
  // This device was offline when it started its own two, so nothing told it that the names were taken.
  await git(root, 'remote', 'set-url', 'origin', path.join(home, 'gone.git'))
  for (const slug of slugs) assert.equal((await abStart({ targetRoot: root, slug, basePort: 5311 })).published.pushed, false)
  await git(root, 'remote', 'set-url', 'origin', remote)
  await setup.plan({ planned: '- [o] a: the first one' })
  const screen = await setup.serve('chosen', 'b')
  const state = async () => [await standing(setup, 'chosen'), await standing(setup, 'planned')], before = await state()
  assert.deepEqual(before.map(({ here, trees }) => [Object.keys(here).length, trees.length]), [[2, 2], [2, 2]])
  const result = await setup.sweep({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS + MINUTE })
  assert.deepEqual([result.summary, result.kept.map((entry) => entry.comparison)], [line(0, '0 KB', 2) + still('chosen', 'planned'), slugs], JSON.stringify(result))
  for (const { reason } of result.kept) assert.match(reason, /따로 시작한 다른 비교/)
  assert.deepEqual([await state(), screen.alive(), before[1].remote[choiceRef('planned')]], [before, true, undefined])
  // Once the other device ended and removed its own, the plan decides over the one here.
  for (let turn = 0; turn < 2; turn++) await abStop({ targetRoot: other, slug: 'planned', remove: true })
  assert.deepEqual((await setup.sweep()).kept.map((entry) => entry.comparison), ['chosen'])
  assert.deepEqual([(await selection(root, 'planned')).selected, existsSync((await setup.record('planned')).variants.a.path), (await setup.record('planned')).variants.b.path], [['a'], true, null])
  assert.ok(existsSync(file('chosen')))
})

test('the plain removal takes nothing of a comparison this device started apart from one that ended elsewhere', async (t) => {
  const setup = await project(t), { root, other, remote } = setup, slugs = ['landed', 'picked']
  await git(other, 'pull', '-q')
  for (const slug of slugs) assert.ok((await abStart({ targetRoot: other, slug, basePort: 5301 })).published.pushed)
  // The other device's variants landed and prune there stored that. Of its second one the owner chose a variant.
  const { variants } = JSON.parse(await readFile(path.join(runtimeRoot(await inspectWorkspace({ targetRoot: other })), 'ab/landed.json'), 'utf8'))
  await edit(variants.a.path, 'theirs')
  await git(other, 'merge', '-q', '--no-ff', '-m', 'land', 'ab/landed/a'); await git(other, 'push', '-q', 'origin', 'main')
  assert.ok((await abPublish({ targetRoot: other, slug: 'landed' })).ok)
  await setup.act('picked', 'select', ['a'], other)
  await vibePrune({ targetRoot: other, measure: async () => 4096 })
  assert.deepEqual([(await selection(remote, 'landed')).by, (await selection(remote, 'picked')).selected], ['landed', ['a']])
  // This device did not hear of either when it started its own, and has work of its own in them.
  await setup.offline(async () => { for (const slug of slugs) assert.equal((await abStart({ targetRoot: root, slug, basePort: 5311 })).published.pushed, false) })
  for (const slug of slugs) for (const name of ['a', 'b']) await edit((await setup.record(slug)).variants[name].path, `${slug}-${name}`)
  const state = async () => [await standing(setup, 'landed'), await standing(setup, 'picked')], before = await state()
  assert.deepEqual(before.map(({ here, trees }) => [Object.keys(here).length, trees.length]), [[2, 2], [2, 2]])
  for (const options of [{}, past]) {
    await vibePrune({ targetRoot: root, measure: async () => 4096, ...options })
    assert.deepEqual(await state(), before)
  }
})

test('a branch of a dropped comparison that a person has in a worktree again keeps the comparison whole, past its time too', async (t) => {
  const setup = await project(t), { root, home } = setup, look = path.join(home, 'look')
  await setup.start('cart')
  await setup.plan({ cart: '- -' })
  assert.equal((await setup.sweep()).summary, line(2, '8 KB', 0))
  await git(root, 'worktree', 'add', '-q', look, 'ab/cart/a')
  await writeFile(path.join(look, 'mine.txt'), 'mine\n')
  const before = await standing(setup, 'cart')
  assert.deepEqual([Object.keys(before.here).length, Object.keys(before.remote).length], [2, 4])
  const whole = async () => {
    const result = await setup.sweep(past)
    assert.deepEqual([result.summary, result.kept], [line(0, '0 KB', 1), [{ comparison: 'cart', reason: `변형 a의 브랜치를 다른 작업 공간이 쓰고 있습니다: ${look}`, unlanded: true }]])
    assert.deepEqual(await standing(setup, 'cart'), before)
  }
  await whole()
  assert.equal(await readFile(path.join(look, 'mine.txt'), 'utf8'), 'mine\n')
  // It is that person's without a change as well: the comparison made no such worktree.
  await rm(path.join(look, 'mine.txt'))
  await whole()
  await git(root, 'worktree', 'remove', look)
  assert.deepEqual((await setup.sweep(past)).pruned, ['ab/cart/a', 'ab/cart/b', 'ab/cart/record'])
  assert.deepEqual([await names(root), await names(setup.remote)], [[], []])
})

test('a comparison is left whole while vibe ab start, resume, serve or exec works in it, until the last of them ended', async (t) => {
  const setup = await project(t), { root, other, home } = setup
  await setup.plan({ cart: '- [o] b: the second one' })
  const marks = async () => Object.values((await setup.record('cart')).variants).map((variant) => variant.working)
  const whole = async () => {
    const before = await standing(setup, 'cart'), result = await setup.sweep()
    assert.deepEqual([result.summary, reasons(result)], [line(0, '0 KB', 1), [['cart', '변형 a의 실행이 진행 중입니다.']]], JSON.stringify(result))
    assert.deepEqual([await standing(setup, 'cart'), before.trees.length, before.remote[choiceRef('cart')]], [before, 2, undefined])
  }
  await mkdir(home, { recursive: true })
  // The record names a while Git still checks b out, and both while their setup runs.
  const hooks = path.resolve(root, await git(root, 'rev-parse', '--git-path', 'hooks')), adding = waiting(home, 'checkout'), installing = waiting(home, 'setup')
  await mkdir(hooks, { recursive: true })
  await writeFile(path.join(hooks, 'post-checkout'), `#!/bin/sh\ncase "$PWD" in *-cart-b) ${adding.command};; esac\n`, { mode: 0o755 })
  const started = abStart({ targetRoot: root, slug: 'cart', basePort: 5301, setup: installing.command })
  await adding.begun()
  await whole()
  await rm(path.join(hooks, 'post-checkout')); await adding.go()
  await installing.begun()
  await whole()
  await installing.go()
  assert.deepEqual([(await started).ok, await marks()], [true, [undefined, undefined]])
  // The same on another device that takes it over.
  await git(other, 'pull', '-q')
  const taking = waiting(home, 'resume'), resumed = abResume({ targetRoot: other, slug: 'cart', basePort: 5311, setup: taking.command })
  await taking.begun()
  const there = await setup.sweep({ targetRoot: other })
  assert.deepEqual([reasons(there), await names(other)], [[['cart', '변형 a의 실행이 진행 중입니다.']], ['cart/a', 'cart/b']], JSON.stringify(there))
  await taking.go()
  assert.equal((await resumed).ok, true)
  // The record does not name a server yet while it starts.
  await assert.rejects(abServe({ targetRoot: root, slug: 'cart', command: 'none' }, { spawnServer: async () => { await whole(); throw new Error('no server') } }), /no server/)

  // Resume writes the record back as it read it. The mark of a command that began since stays.
  const fetching = waiting(home, 'fetch'), upload = path.join(home, 'upload-pack')
  await writeFile(upload, `#!/bin/sh\n${fetching.command}\nexec git-upload-pack "$@"\n`, { mode: 0o755 })
  await git(root, 'config', 'remote.origin.uploadpack', `'${upload}'`)
  const again = abResume({ targetRoot: root, slug: 'cart', basePort: 5301 })
  await fetching.begun()
  const measuring = waiting(home, 'exec'), measure = (command) => abExec({ targetRoot: root, slug: 'cart', command }), long = measure(measuring.command)
  await measuring.begun(); await fetching.go()
  assert.deepEqual([(await again).ok, await marks()], [true, [[process.pid], [process.pid]]])
  // Another one beside it is let in, and takes only its own mark away.
  assert.equal((await measure('node -e 1')).ok, true)
  assert.deepEqual(await marks(), [[process.pid], [process.pid]])
  const screen = await setup.serve('cart', 'a')
  await whole()
  assert.equal(screen.alive(), true)
  await measuring.go()
  assert.deepEqual([(await long).ok, await marks()], [true, [undefined, undefined]])
  assert.equal((await setup.sweep()).summary, line(1, '4 KB', 0))
  assert.deepEqual([await names(root), (await selection(setup.remote, 'cart')).selected], [['cart/b'], ['b']])
})

test('a command that starts in a variant after its folder was judged keeps the comparison whole, and none starts while the removal holds it', async (t) => {
  const setup = await project(t), { root, remote, home } = setup, reading = { targetRoot: root, slug: 'cart', variant: 'a' }
  await setup.start('cart')
  await setup.plan({ cart: '- [o] b: the second one' })
  const screen = await setup.serve('cart', 'a'), { record: read, ...before } = await standing(setup, 'cart')
  const late = waiting(home, 'late')
  let long
  const judged = await setup.sweep({ measure: async () => { long ??= abExec({ ...reading, command: late.command }); await late.begun(); return 4096 } })
  assert.deepEqual([judged.summary, reasons(judged)], [line(0, '0 KB', 1), [['cart', '변형 a의 실행이 진행 중입니다.']]], JSON.stringify(judged))
  const { record: live, ...after } = await standing(setup, 'cart'), { closing, variants: { a } } = JSON.parse(live)
  assert.deepEqual([after, screen.alive(), closing, { ...a, working: undefined }], [before, true, undefined, { ...JSON.parse(read).variants.a, working: undefined }])
  await late.go()
  assert.equal((await long).ok, true)

  // The remote answers the choice only once it is let go: the removal holds the comparison meanwhile. A run read the
  // record before all of that and comes to the folder after it went.
  const push = waiting(home, 'push'), promptFile = path.join(home, 'prompt.md')
  await writeFile(promptFile, 'Make it.')
  await writeFile(path.join(remote, 'hooks', 'update'), `#!/bin/sh\n[ "$1" = ${choiceRef('cart')} ] || exit 0\n${push.command}\n`, { mode: 0o755 })
  let swept
  const sweeping = { ...session, inspect: async () => { swept ??= await setup.sweep(); return session.inspect() } }
  const behind = assert.rejects(abRun({ ...reading, promptFile }, sweeping), /변형 a의 작업 공간이 그사이 바뀌었습니다/)
  await push.begun()
  const starts = [() => abExec({ ...reading, command: 'node -e 1' }), () => abServe({ ...reading, command: 'none' }), () => abResume(reading), () => abRun({ ...reading, promptFile }, session), () => abHold(reading, async () => {}), () => abPublish(reading)]
  for (const start of starts) await assert.rejects(start(), /비교 cart를 정리하는 중입니다/)
  assert.equal((await abPublish({ ...reading, pending: false })).published.reason, 'being-closed')
  await push.go(); await behind
  assert.deepEqual([swept.summary, await names(root), (await selection(remote, 'cart')).selected], [line(1, '4 KB', 0), ['cart/b'], ['b']], JSON.stringify(swept))
  assert.equal((await setup.record('cart')).closing, undefined)
  assert.equal((await screen.ended)[1], 'SIGTERM')
})

test('a comparison is left whole where this device and the remote tell different things of a branch that would go', async (t) => {
  const setup = await project(t), { root, other, remote } = setup
  await setup.start('closed', 'dropped', 'ended', 'local')
  // This device ended one while the remote did not answer. The owner then chose a variant of it on another device.
  await setup.offline(() => abStop({ targetRoot: root, slug: 'ended', remove: true }))
  await git(other, 'pull', '-q')
  await setup.act('ended', 'select', ['a'], other)
  // Another device took one over, the owner chose b there, and the end of a conversation there closed its a.
  assert.ok((await abResume({ targetRoot: other, slug: 'closed', basePort: 5311 })).ok)
  await setup.act('closed', 'select', ['b'], other)
  assert.equal((await setup.sweep({ targetRoot: other })).summary, line(1, '4 KB', 0))
  // Here each a has a commit that no other device knows.
  const tree = async (slug) => (await setup.record(slug)).variants.a.path
  for (const at of [await tree('closed'), await tree('dropped'), await tree('local')]) await edit(at)
  await setup.plan({ dropped: '- -', local: '- [o] b: the second one' })
  const state = async (...slugs) => { const all = []; for (const slug of slugs) all.push(await standing(setup, slug)); return all }
  const apart = ['closed', '변형 a의 커밋이 원격에서 닫힌 커밋과 다릅니다.'], ended = ['ended', '원격에서 고른 변형 a의 브랜치를 이 기기는 이미 닫았습니다.'], unpublished = (slug) => [slug, `변형 a에 게시하지 않은 커밋이 있습니다. vibe ab publish ${slug}로 올리세요.`]

  // Dropped by its planning record, one keeps its branches for the time: nothing of it is lost with the worktrees.
  const before = await state('closed', 'ended', 'local'), first = await setup.sweep()
  assert.deepEqual([first.summary, reasons(first)], [line(2, '8 KB', 3), [apart, ended, unpublished('local')]], JSON.stringify(first))
  assert.deepEqual([await state('closed', 'ended', 'local'), before[2].remote[choiceRef('local')]], [before, undefined])
  // Resume leaves the variant with the commit as work of this device, and so does the command past every time.
  assert.deepEqual((await abResume({ targetRoot: root, slug: 'closed', basePort: 5301 })).localWork, ['a'])
  const resumed = await state('closed', 'dropped', 'ended', 'local'), later = await setup.sweep(past)
  assert.deepEqual([later.summary, reasons(later)], [line(0, '0 KB', 4), [apart, unpublished('dropped'), ended, unpublished('local')]], JSON.stringify(later))
  assert.deepEqual(await state('closed', 'dropped', 'ended', 'local'), resumed)

  // The commits go up, and where a was closed it stands at that commit again: nothing is only here any more.
  await git(await tree('closed'), 'reset', '-q', '--hard', 'HEAD~1')
  for (const slug of ['dropped', 'local']) assert.ok((await abPublish({ targetRoot: root, slug })).ok)
  assert.deepEqual(reasons(await setup.sweep(past)).map(([slug]) => slug), ['ended'])
  assert.deepEqual([await names(root), await names(remote)], [['closed/b', 'local/b'], ['closed/b', 'closed/record', 'ended/a', 'ended/b', 'ended/record', 'local/b', 'local/record']])
})

test('a comparison goes by the choice the remote holds at that moment, and is left whole when the remote does not take the one from here', async (t) => {
  const setup = await project(t), { root, other, remote } = setup
  await setup.start('due', 'held', 'late', 'seen')
  // Another device chooses a in the moment between the last sync of the command and the choice it stores: the remote says
  // so to the push alone.
  await setup.act('due', 'select', ['a'], other)
  const chosen = await git(remote, 'rev-parse', choiceRef('due')), hook = path.join(remote, 'hooks', 'update')
  await git(remote, 'update-ref', '-d', choiceRef('due'))
  // Of a third one the remote takes the choice, and meanwhile a file appears in a worktree that would go.
  const draft = path.join((await setup.record('late')).variants.a.path, 'draft.txt'), late = await refs(remote, 'refs/heads/ab/late/')
  await writeFile(hook, `#!/bin/sh\ncase "$1" in\n${choiceRef('due')}) git update-ref "$1" ${chosen};;\n${choiceRef('held')}) ;;\n${choiceRef('late')}) echo mine > '${draft}'; exit 0;;\n*) exit 0;;\nesac\nexit 1\n`, { mode: 0o755 })
  await setup.plan(Object.fromEntries(['due', 'held', 'late', 'seen'].map((slug) => [slug, '- [o] b: the second one'])))
  // The whole removal stores a choice here alone where the remote does not answer.
  await setup.offline(() => settleByRecord({ targetRoot: root, slug: 'held' }))
  const own = await git(root, 'rev-parse', choiceRef('held')), screens = [await setup.serve('due', 'a'), await setup.serve('held', 'a')]
  const state = async () => [await standing(setup, 'due'), await standing(setup, 'held')], before = await state()
  // Of the last one the owner takes a there after all, while this device measures what the planning record lets go.
  const instead = async () => { await setup.act('seen', 'clear', undefined, other); await setup.act('seen', 'select', ['a'], other) }
  const refused = await setup.sweep({ measure: async (where) => { if (where.endsWith('-seen-a')) await instead(); return 4096 } })
  assert.equal(refused.summary, line(1, '4 KB', 3), JSON.stringify(refused))
  for (const [turn, slug] of ['due', 'held'].entries()) assert.match(reasons(refused)[turn].join(' '), new RegExp(`^${slug} 원격이 비교 ${slug}의 정리를 받지 않아 모두 그대로 두었습니다\\. .* \\[remote rejected\\] \\w+ -> ${choiceRef(slug)} \\(hook declined\\)$`))
  assert.match(reasons(refused)[2].join(' '), /^late 커밋되지 않은 변경이 있는 변형: a\./)
  // The remote let go of a. Its branch stands here with that file.
  const only = (name) => Object.fromEntries(Object.entries(late).filter(([ref]) => ref.endsWith(`/${name}`)))
  assert.deepEqual([(await names(remote)).filter((name) => name.startsWith('late/')), await refs(root, 'refs/heads/ab/late/')], [['late/b', 'late/record'], { ...only('a'), ...only('b') }])
  before[0].remote[choiceRef('due')] = chosen
  assert.deepEqual([await state(), screens.map((screen) => screen.alive())], [before, [true, true]])
  // The next end goes by the choice of the other device, and shares the held one as it is before anything goes by it.
  await rm(hook); await rm(draft)
  assert.equal((await setup.sweep()).summary, line(3, '12 KB', 0))
  assert.deepEqual([await names(root), await names(remote)], [['due/a', 'held/b', 'late/b', 'seen/a'], ['due/a', 'due/record', 'held/b', 'held/record', 'late/b', 'late/record', 'seen/a', 'seen/record']])
  assert.deepEqual([await made(remote, 'due'), await git(remote, 'rev-parse', choiceRef('held'))], [await made(remote, 'due', chosen), own])
})

test('the variant the owner chose stays at every end, also against the planning record, whatever changed in it since', async (t) => {
  const setup = await project(t), { root, remote } = setup, slugs = ['ahead', 'measured'], every = ['ahead', 'alone', 'measured']
  await setup.start(...slugs)
  await setup.offline(() => abStart({ targetRoot: root, slug: 'alone', basePort: 5301 }))
  for (const slug of every) await setup.act(slug, 'select', ['b'])
  await setup.plan(Object.fromEntries(every.map((slug) => [slug, '- [o] a: the first one'])))
  const chosen = async (slug) => (await setup.record(slug)).variants.b.path
  // Two have a commit here alone, and one of them never went up. The third was measured while the remote did not answer:
  // its record here says more.
  for (const slug of ['ahead', 'alone']) await edit(await chosen(slug))
  const measure = () => abExec({ targetRoot: root, slug: 'measured', variant: 'b', command: 'node -e 1' })
  await setup.offline(measure)
  const asks = (slug) => [slug, '소유자가 변형 b를 고른 뒤 비교가 바뀌었고, 기획 기록은 b를 남기지 않습니다. 소유자에게 다시 물어 기획 기록이나 선택을 고치세요.']
  const screen = await setup.serve('ahead', 'a'), state = async () => [await standing(setup, 'ahead'), await standing(setup, 'alone')], before = await state(), choice = await made(remote, 'measured')
  for (const [options, variants, space] of [[{}, 1, '4 KB'], [{}, 0, '0 KB'], [past, 0, '0 KB']]) {
    const result = await setup.sweep(options)
    assert.deepEqual([result.summary, reasons(result)], [line(variants, space, 2), [['ahead', '변형 b에 게시하지 않은 커밋이 있습니다. vibe ab publish ahead로 올리세요.'], asks('alone')]], JSON.stringify(result))
    assert.deepEqual([await state(), screen.alive()], [before, true])
    assert.deepEqual([(await names(root)).filter((name) => name.startsWith('measured/')), await made(remote, 'measured')], [['measured/b'], choice])
    // Measured again, it publishes a record that still names the choice.
    assert.ok((await measure()).published.pushed)
  }
  // Published, a commit leaves the choice behind, and so does the first publish. The planning record does not settle what
  // the owner chose otherwise.
  await edit(await chosen('measured'))
  for (const slug of every) assert.ok((await abPublish({ targetRoot: root, slug })).ok)
  const asked = await setup.sweep(), kept = await names(remote)
  assert.deepEqual([asked.summary, reasons(asked)], [line(0, '0 KB', 3), every.map(asks)], JSON.stringify(asked))
  assert.deepEqual([await names(root), kept], [['ahead/a', 'ahead/b', 'alone/a', 'alone/b', 'measured/b'], ['ahead/a', 'ahead/b', 'ahead/record', 'alone/a', 'alone/b', 'alone/record', 'measured/b', 'measured/record']])
  // Asked again, the owner stands by b: in the list of choices or in the planning record.
  for (const slug of ['ahead', 'alone']) { await setup.act(slug, 'clear'); await setup.act(slug, 'select', ['b']) }
  await setup.plan({ measured: '- [o] b: the second one' })
  assert.deepEqual([(await setup.sweep()).summary, (await setup.sweep(past)).summary], [line(2, '8 KB', 0), line(0, '0 KB', 0)])
  assert.deepEqual([await names(root), await names(remote)], [['ahead/b', 'alone/b', 'measured/b'], kept.filter((name) => !name.endsWith('/a'))])
})

test('a comparison whose variants all landed loses its worktrees at once and its branches with the time, and waits again for work that has not landed', async (t) => {
  const setup = await project(t), { root, remote, home } = setup, waits = '소유자가 아직 고르지 않은 비교입니다.'
  const land = async (...slugs) => {
    for (const slug of slugs) { await edit((await setup.record(slug)).variants.a.path, slug); await git(root, 'merge', '-q', '--no-ff', '-m', 'land', `ab/${slug}/a`) }
    await git(root, 'push', '-q', 'origin', 'main')
  }
  const mark = async (slug) => {
    await mkdir(path.dirname(setup.file(slug)) + `/${slug}`, { recursive: true })
    await atomicJSON(path.join(path.dirname(setup.file(slug)), slug, 'feedback.json'), { notes: {}, chosen: { variant: 'b', at: new Date().toISOString() } })
    assert.ok((await abPublish({ targetRoot: root, slug })).ok)
  }
  const trees = async (slug) => Object.values((await setup.record(slug)).variants).map((variant) => Boolean(variant.path && existsSync(variant.path)))
  await setup.start('again', 'asked', 'gone', 'late', 'marked', 'sent')
  await mark('marked'); await mark('late')
  await setup.act('asked', 'select', ['b'])
  await land('again', 'asked', 'gone', 'marked', 'sent')
  // Published, the commit leaves the choice of the owner behind.
  for (const slug of ['again', 'asked', 'gone', 'marked', 'sent']) assert.ok((await abPublish({ targetRoot: root, slug })).ok)
  const branches = await names(root)

  const first = await setup.sweep(), asks = ['asked', '소유자가 변형 b를 고른 뒤 비교가 바뀌었고, 모든 변형이 반영되었습니다. 소유자에게 다시 물어 선택을 고치세요.']
  assert.deepEqual([first.summary, reasons(first)], [line(7, '28 KB', 2) + still('asked', 'late'), [asks, ['late', waits]]], JSON.stringify(first))
  assert.deepEqual([await names(root), await trees('gone'), await trees('marked'), await trees('asked')], [branches, [false, false], [false, true], [true, true]])
  const kept = await selection(remote, 'marked')
  assert.deepEqual([kept.selected, kept.by, (await selection(remote, 'gone')).discarded], [['b'], 'landed', true])

  // The plain removal does the same with one that landed since, and stores nothing over the choice of the owner either.
  await land('late')
  assert.ok((await abPublish({ targetRoot: root, slug: 'late' })).ok)
  await vibePrune({ targetRoot: root, measure: async () => 4096 })
  assert.deepEqual([await names(root), await trees('late'), await trees('asked')], [branches, [false, true], [true, true]])

  // A variant gets a commit after the record: one of them is published, the other stands here alone.
  for (const slug of ['again', 'sent']) {
    const where = path.join(home, `more-${slug}`)
    await git(root, 'worktree', 'add', '-q', where, `ab/${slug}/a`); await edit(where, `more-${slug}`); await git(root, 'worktree', 'remove', where)
  }
  assert.ok((await abPublish({ targetRoot: root, slug: 'sent' })).published.pushed)
  const work = await refs(root, 'refs/heads/ab/again', 'refs/heads/ab/sent')
  const second = await setup.sweep(past)
  assert.deepEqual(reasons(second), [['again', waits], asks, ['sent', waits]], JSON.stringify(second))
  const left = ['again/a', 'again/b', 'asked/a', 'asked/b', 'late/b', 'marked/b', 'sent/a', 'sent/b']
  assert.deepEqual([await names(root), existsSync(setup.file('gone'))], [left, false])
  await vibePrune({ targetRoot: root, measure: async () => 4096, ...past })
  assert.deepEqual([await names(root), await refs(root, 'refs/heads/ab/again', 'refs/heads/ab/sent')], [left, work])
})

test('the plain removal takes the branches of a landed comparison once their time is over, and never the chosen one', async (t) => {
  const setup = await project(t), { root, remote } = setup
  await setup.start('gone', 'marked')
  await mkdir(path.join(setup.runtime, 'ab/marked'), { recursive: true })
  await atomicJSON(path.join(setup.runtime, 'ab/marked/feedback.json'), { notes: {}, chosen: { variant: 'b', at: new Date().toISOString() } })
  for (const slug of ['gone', 'marked']) {
    await edit((await setup.record(slug)).variants.a.path, slug); await git(root, 'merge', '-q', '--no-ff', '-m', 'land', `ab/${slug}/a`)
    assert.ok((await abPublish({ targetRoot: root, slug })).ok)
  }
  const prune = (options) => vibePrune({ targetRoot: root, measure: async () => 4096, ...options }), all = ['gone/a', 'gone/b', 'marked/a', 'marked/b']
  await prune()
  assert.deepEqual(await names(root), all)
  // The chosen one has no worktree any more. Its branch is still what the tasks build on.
  await git(root, 'worktree', 'remove', (await setup.record('marked')).variants.b.path)
  await prune(past)
  assert.deepEqual([await names(root), await names(remote), existsSync(setup.file('gone')), existsSync(setup.file('marked'))], [['marked/b'], ['marked/b', 'marked/record'], false, true])
})

test('a choice that fits no variant left, or more than one, removes nothing, and one the owner did not make of it holds nothing', async (t) => {
  const setup = await project(t), { root, remote } = setup
  await setup.start('again', 'gone', 'planned', 'two')
  await setup.act('gone', 'select', ['b'])
  await setup.plan({ again: '- [o] a: the first one', planned: '- [o] a: the first one', two: '- [o] a: the first one\n- [o] b: the second one' })
  // The owner chose b of an earlier comparison under one name. Of the other an earlier planning record kept b.
  for (const [slug, by, date] of [['again', {}, '2026-01-01T00:00:00Z'], ['planned', { by: 'record' }, new Date().toISOString()]]) {
    const stored = await holding(root, 'selection.json', JSON.stringify({ schemaVersion: 1, id: `showcase:${slug}`, source: 'x', selected: ['b'], dismissed: true, ...by }))
    const { stdout } = await execute('git', ['-C', root, 'commit-tree', `${stored}^{tree}`, '-m', 'x'], { env: { ...process.env, GIT_COMMITTER_DATE: date } })
    await git(root, 'push', '-q', 'origin', `${stdout.trim()}:${choiceRef(slug)}`)
  }
  const two = ['two', '기획 기록이 변형을 여럿 남겼습니다: a, b. 하나만 남기세요.'], first = await setup.sweep()
  assert.deepEqual([first.summary, reasons(first), await names(root)], [line(3, '12 KB', 1), [two], ['again/a', 'gone/b', 'planned/a', 'two/a', 'two/b']], JSON.stringify(first))
  // The owner takes the closed one after all.
  await setup.act('gone', 'clear'); await setup.act('gone', 'select', ['a'])
  const before = await standing(setup, 'gone'), second = await setup.sweep(past)
  assert.deepEqual([second.summary, reasons(second)], [line(0, '0 KB', 2), [['gone', '고른 변형 a의 브랜치는 이미 닫혔습니다. 남은 변형에서 다시 고르세요.'], two]], JSON.stringify(second))
  assert.deepEqual([await standing(setup, 'gone'), (await shared(remote)).map(([slug]) => slug)], [before, ['again', 'gone', 'planned']])
})

test('what the remote does not let go stays here too, is reported, and goes with an end the remote takes', async (t) => {
  const setup = await project(t), { root, remote, file } = setup, hook = path.join(remote, 'hooks', 'update'), slugs = ['away', 'cart', 'ended', 'rest', 'shut']
  await setup.start(...slugs)
  await setup.act('rest', 'select', ['b'])
  await setup.plan({ cart: '- [o] b: the second one', shut: '- [o] b: the second one' })
  await abStop({ targetRoot: root, slug: 'ended', remove: true })
  // This one ended while the remote did not answer, so the remote has all of it.
  await setup.offline(() => abStop({ targetRoot: root, slug: 'away', remove: true }))
  // The remote refuses the record of one closing, and of the rest a single deletion each.
  await writeFile(hook, `#!/bin/sh\ncase "$1 $3" in "refs/heads/ab/shut/record "*|"refs/heads/ab/cart/a 0000"*|"refs/heads/ab/ended/record 0000"*|"refs/heads/ab/away/a 0000"*|"refs/heads/ab/rest/a 0000"*) exit 1;; esac\n`, { mode: 0o755 })
  // The whole removal closed a of one here all the same, with a commit that never went up. Only its branch on the remote
  // is left of it.
  await edit((await setup.record('rest')).variants.a.path)
  assert.deepEqual(await abClose({ targetRoot: root, slug: 'rest', only: ['a'] }), ['a'])
  const screens = [await setup.serve('cart', 'a'), await setup.serve('shut', 'a')], standings = async () => { const all = []; for (const slug of slugs) all.push(await standing(setup, slug)); return [all, screens.map((screen) => screen.alive())] }
  const before = await standings()
  for (const options of [past, past]) {
    const result = await setup.sweep(options)
    assert.deepEqual([result.summary, result.kept.map(({ comparison }) => comparison), result.pruned], [line(0, '0 KB', 5), slugs, []], JSON.stringify(result))
    // Each reason names what the remote refused, and nothing that only went with it.
    for (const { comparison, reason } of result.kept) assert.match(reason, new RegExp(`^원격이 비교 ${comparison}의 정리를 받지 않아 모두 그대로 두었습니다\\. .* 다음 정리에서 다시 합니다\\. \\[remote rejected\\] [^,]*\\(hook declined\\)$`))
    // Nothing changed, there or here: no branch, no record, no choice and no screen.
    assert.deepEqual(await standings(), before)
  }
  await rm(hook)
  const last = await setup.sweep()
  assert.deepEqual([last.summary, last.kept], [line(2, '8 KB', 0), []], JSON.stringify(last))
  assert.deepEqual(last.pruned.filter((entry) => !path.isAbsolute(entry)), ['origin/ab/away/a', 'origin/ab/away/b', 'ab/cart/a', 'origin/ab/rest/a', 'ab/shut/a'])
  const left = ['cart/b', 'rest/b', 'shut/b'], records = (list) => list.map((slug) => `${slug}/record`)
  assert.deepEqual([await names(root), await names(remote)], [left, [...left, ...records(slugs)].sort()])
  // The record there says what stands: nothing of the one that ended without the remote.
  assert.deepEqual(JSON.parse(await git(remote, 'show', 'refs/heads/ab/away/record:tips.json')), {})
  // Past their time the ones that ended go in full.
  assert.deepEqual([(await setup.sweep(past)).pruned, await names(remote), slugs.map((slug) => existsSync(file(slug)))], [['ab/away/record', 'ab/ended/record'], [...left, ...records(['cart', 'rest', 'shut'])].sort(), [false, true, false, true, true]])
})

test('a comparison another device went on with waits for vibe ab resume, and what that device closed goes here alone', async (t) => {
  const setup = await project(t), { root, other, remote, file } = setup, waiting = ['elsewhere', 'left', 'newer', 'pushed']
  await setup.start('closed', 'elsewhere', 'left', 'newer', 'over', 'pushed')
  await git(other, 'pull', '-q')
  // Another device closed a of one on the choice of the owner, and all of another. It had gone on with b of the first
  // before the choice, and measured it while the remote did not answer.
  const there = (slug) => ({ targetRoot: other, slug, basePort: 5311 }), taken = {}
  for (const slug of ['closed', 'over', 'left', 'newer']) taken[slug] = (await abResume(there(slug))).variants
  await edit(taken.closed[1].path); assert.ok((await abPublish(there('closed'))).ok)
  await setup.act('closed', 'select', ['b'], other)
  await setup.act('over', 'discard', undefined, other)
  await setup.offline(() => abExec({ ...there('closed'), command: 'node -e 1' }), other)
  assert.deepEqual((await setup.sweep({ targetRoot: other })).removed, { variant: 3 })
  // It went on with a of two more. One of them ended here meanwhile, without the remote.
  await setup.offline(() => abStop({ targetRoot: root, slug: 'left', remove: true }))
  for (const slug of ['left', 'newer']) { await edit(taken[slug][0].path); assert.ok((await abPublish(there(slug))).ok) }
  await setup.act('left', 'discard', undefined, other)
  await setup.act('newer', 'select', ['b'], other)
  // Somebody pushed to a of another by hand. The last one ended, and its record went to a second remote after that.
  await setup.act('pushed', 'select', ['b'])
  const tip = await git(root, 'rev-parse', 'ab/pushed/a'), more = await git(root, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'more'), backup = path.join(remote, '..', 'backup.git')
  await git(root, 'push', '-q', 'origin', `${more}:refs/heads/ab/pushed/a`)
  await abStop({ targetRoot: root, slug: 'elsewhere', remove: true })
  await git(remote, 'init', '-q', '--bare', backup); await git(root, 'remote', 'add', 'backup', backup)
  assert.ok((await abPublish({ targetRoot: root, slug: 'elsewhere', remote: 'backup' })).ok)
  await assert.rejects(setup.sweep({ remote: 'backup' }), /--remote와 함께 쓰지 않습니다/)

  const state = async () => { const all = []; for (const slug of waiting) all.push(await standing(setup, slug)); return [all, await refs(backup)] }, before = await state()
  const result = await setup.sweep(past)
  assert.deepEqual([result.summary, reasons(result)], [line(3, '12 KB', 4), waiting.map((slug) => [slug, slug === 'left' ? '원격의 변형 a 브랜치에 이 기기에서 닫은 뒤의 커밋이 있습니다. vibe ab resume left로 받으세요.' : `이 기기의 비교가 원격의 것과 다릅니다. vibe ab resume ${slug}로 맞춘 뒤 다시 실행하세요.`])], JSON.stringify(result))
  assert.deepEqual([await state(), await names(root)], [before, ['closed/b', 'newer/a', 'newer/b', 'pushed/a', 'pushed/b']])
  // Of the one that the other device closed in full nothing is left, here or on the remote.
  assert.deepEqual([existsSync(file('over')), (await names(remote)).filter((name) => /^(closed|over)\//.test(name))], [false, ['closed/b', 'closed/record']])
  // Taken over, they go by the choice. The commit somebody pushed is one the owner has not seen.
  for (const slug of ['closed', 'elsewhere', 'newer', 'pushed']) assert.ok((await abResume({ targetRoot: root, slug, basePort: 5301 })).ok, slug)
  const later = await setup.sweep(past)
  assert.deepEqual([reasons(later).at(-1), later.keptCount, await names(root), existsSync(file('elsewhere'))], [['pushed', '소유자가 아직 고르지 않은 비교입니다.'], 2, ['closed/b', 'newer/b', 'pushed/a', 'pushed/b'], false], JSON.stringify(later))
  assert.equal(await git(root, 'rev-parse', 'ab/pushed/a'), more)
})

test('what somebody pushed to a variant that this device closed stays with the record, past every time too', async (t) => {
  const setup = await project(t), { root, remote } = setup, slugs = ['asked', 'planned'], pushed = {}
  await setup.start(...slugs)
  await setup.plan({ planned: '- [o] b: the second one' })
  for (const slug of slugs) {
    const { variants: { a, b } } = await setup.record(slug), tip = await git(root, 'rev-parse', a.branch)
    await edit(b.path); assert.ok((await abPublish({ targetRoot: root, slug })).ok)
    pushed[slug] = await git(root, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'more')
    await git(root, 'push', '-q', 'origin', `${pushed[slug]}:refs/heads/${a.branch}`)
    // The record that goes up with the choice says that a stands there, at the new commit.
    assert.deepEqual((await abKeep({ targetRoot: root, slug, variant: 'b' })).remoteCopy, { removed: [`ab/${slug}/b`], kept: [`ab/${slug}/a`] })
  }
  const state = async () => { const all = []; for (const slug of slugs) all.push(await standing(setup, slug)); return all }, before = await state()
  assert.deepEqual(before.map(({ here, remote }, turn) => [Object.keys(here), remote[`refs/heads/ab/${slugs[turn]}/a`]]), slugs.map((slug) => [[], pushed[slug]]))
  for (const options of [{}, past, past]) {
    const result = await setup.sweep(options)
    assert.deepEqual([result.summary, reasons(result)], [line(0, '0 KB', 2) + still('asked'), [['asked', '소유자가 아직 고르지 않은 비교입니다.'], ['planned', '원격의 변형 a 브랜치에 이 기기에서 닫은 뒤의 커밋이 있습니다. vibe ab resume planned로 받으세요.']]], JSON.stringify(result))
    assert.deepEqual(await state(), before)
  }
  // Taken over, the commit is here as well, and the owner decides over it.
  for (const slug of slugs) {
    assert.deepEqual((await abResume({ targetRoot: root, slug, basePort: 5301 })).resumed, ['a'])
    assert.equal(await git(root, 'rev-parse', `ab/${slug}/a`), pushed[slug])
    await setup.act(slug, 'clear'); await setup.act(slug, 'discard')
  }
  assert.deepEqual([(await setup.sweep()).summary, await names(root), await names(remote)], [line(2, '8 KB', 0), [], ['asked/record', 'planned/record']])
})

test('the remote takes a removal or another choice, never both, and a list from before a removal chooses nothing', async (t) => {
  const setup = await project(t), { root, other, remote } = setup, hook = path.join(remote, 'hooks', 'update')
  await setup.start('cart', 'held')
  await setup.offline(() => abStart({ targetRoot: root, slug: 'alone', basePort: 5301 }))
  await git(other, 'pull', '-q')
  await setup.act('cart', 'select', ['a'], other)
  const first = await git(remote, 'rev-parse', choiceRef('cart'))
  await setup.act('cart', 'clear', undefined, other); await setup.act('cart', 'select', ['b'], other)
  const second = await git(remote, 'rev-parse', choiceRef('cart'))
  // Another device goes back to a after this one read b for the last time, while the remote is about to take the closed
  // record, or a deletion.
  for (const ref of ['refs/heads/ab/cart/record', 'refs/heads/ab/cart/a']) {
    await writeFile(hook, `#!/bin/sh\n[ "$1" != ${ref} ] || git update-ref ${choiceRef('cart')} ${first}\n`, { mode: 0o755 })
    const { remote: { [choiceRef('cart')]: read, ...there }, ...here } = await standing(setup, 'cart'), result = await setup.sweep()
    assert.equal(read, second)
    assert.match(reasons(result).join('\n'), /^cart,원격이 비교 cart의 정리를 받지 않아 모두 그대로 두었습니다\./m)
    assert.deepEqual(await standing(setup, 'cart'), { ...here, remote: { ...there, [choiceRef('cart')]: first } })
    await rm(hook)
    await git(remote, 'update-ref', choiceRef('cart'), second)
  }
  await git(remote, 'update-ref', choiceRef('cart'), first)

  // Lists the owner looks at: one on the other device, and one here of a comparison that never went up.
  const list = async (targetRoot, slug) => ({ targetRoot, group: (await choices({ targetRoot, archived: true })).groups.find(({ id }) => id === `showcase:${slug}`) })
  await setup.act('alone', 'select', ['a'])
  const lists = [await list(other, 'cart'), await list(root, 'alone')], own = await made(root, 'alone')
  assert.deepEqual([(await setup.sweep()).summary, await names(root)], [line(2, '8 KB', 1) + still('held'), ['alone/a', 'cart/a', 'held/a', 'held/b']])
  assert.deepEqual([await made(remote, 'cart'), await made(root, 'alone')], [await made(remote, 'cart', first), own])
  for (const { targetRoot, group: { id, revision, selected } } of lists) {
    assert.deepEqual(selected, ['a'])
    await assert.rejects(choices({ targetRoot, action: 'select', id, revision, selected: ['b'] }), /out of date/)
  }

  // A choice made here while the remote did not answer stands before the one it was made over, also once another device
  // wrote that one again.
  await setup.act('held', 'select', ['b'])
  assert.ok((await abResume({ targetRoot: other, slug: 'held', basePort: 5311 })).ok)
  await setup.offline(() => abStop({ targetRoot: root, slug: 'held', remove: true }))
  const over = await git(remote, 'rev-parse', choiceRef('held'))
  assert.equal((await setup.sweep({ targetRoot: other })).removed.variant, 1)
  assert.notEqual(await git(remote, 'rev-parse', choiceRef('held')), over)
  await choices({ targetRoot: root })
  assert.deepEqual((await recordedChoice(root, 'showcase', 'held')).selected, [])
})

test('what changes on the remote between two steps of the command stays, and so does the comparison', async (t) => {
  const setup = await project(t), { root, remote } = setup, slugs = ['first', 'second', 'third'], [calls, reading] = ['calls', 'reading'].map((name) => path.join(remote, '..', name))
  await setup.start(...slugs)
  await setup.plan(Object.fromEntries(slugs.map((slug) => [slug, '- [o] b: the second one'])))
  const over = (name) => git(root, 'commit-tree', `ab/${name}^{tree}`, '-p', `ab/${name}`, '-m', 'more'), more = await over('second/a')
  const again = await git(root, 'commit-tree', `${(await setup.record('first')).published.state}^{tree}`, '-m', 'again')
  await git(root, 'push', '-q', 'origin', `${more}:refs/keep/more`, `${again}:refs/keep/again`)
  // The command reads the remote twice for all of them, and twice for each one right before that goes: the shared records
  // and choices, then the branches. Another device publishes the first between the two. Somebody pushes to a of the second
  // after the last one, and the remote does not answer the last one of the third.
  await writeFile(reading, `#!/bin/sh\necho >> '${calls}'; turn=$(($(wc -l < '${calls}')))\n[ $turn != 8 ] || exit 1\ngit upload-pack "$@"\ncase $turn in\n3) git -C '${remote}' update-ref refs/heads/ab/first/record ${again};;\n6) git -C '${remote}' update-ref refs/heads/ab/second/a ${more};;\nesac\n`, { mode: 0o755 })
  await git(root, 'config', 'remote.origin.uploadpack', reading)
  const state = async () => { const all = []; for (const slug of slugs) all.push(await standing(setup, slug)); return all }, before = await state(), result = await setup.sweep()
  assert.deepEqual([result.summary, reasons(result)[0], reasons(result)[2]], [line(0, '0 KB', 3), ['first', '이 기기의 비교가 원격의 것과 다릅니다. vibe ab resume first로 맞춘 뒤 다시 실행하세요.'], ['third', '원격의 비교를 읽지 못했습니다.']], JSON.stringify(result))
  assert.match(reasons(result)[1][1], /^원격이 비교 second의 정리를 받지 않아 모두 그대로 두었습니다\. .* \[rejected\] .*ab\/second\/a \(stale info\)$/)
  before[0].remote['refs/heads/ab/first/record'] = again; before[1].remote['refs/heads/ab/second/a'] = more
  assert.deepEqual(await state(), before)
})

test('no choice changes while a comparison that never went up is removed by it', async (t) => {
  const setup = await project(t), { root, home } = setup, deletion = waiting(home, 'deletion')
  await setup.offline(() => abStart({ targetRoot: root, slug: 'alone', basePort: 5301 }))
  await setup.act('alone', 'select', ['b'])
  const hook = path.join(await git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'), 'reference-transaction')
  await mkdir(path.dirname(hook), { recursive: true })
  await writeFile(hook, `#!/bin/sh\n[ "$1" = prepared ] && grep -q ' refs/heads/ab/alone/a$' || exit 0\n${deletion.command}\n`, { mode: 0o755 })
  const sweeping = setup.sweep()
  await deletion.begun()
  await assert.rejects(setup.act('alone', 'clear'), /busy/)
  await deletion.go()
  assert.deepEqual([(await sweeping).summary, await names(root)], [line(1, '4 KB', 0), ['alone/b']])
})

test('a comparison goes by its choice where another device took the record off the remote, and is reported where that choice is in doubt or kept a variant', async (t) => {
  const setup = await project(t), { root, other, remote, file } = setup, slugs = ['ahead', 'closed', 'kept', 'lost', 'open', 'planned', 'swept']
  await setup.start(...slugs)
  await edit((await setup.record('planned')).variants.a.path); assert.ok((await abPublish({ targetRoot: root, slug: 'planned' })).ok)
  await setup.plan({ planned: '- -' })
  await git(other, 'pull', '-q')
  for (const slug of ['ahead', 'closed', 'open', 'planned', 'swept']) assert.ok((await abResume({ targetRoot: other, slug, basePort: 5311 })).ok)
  for (const slug of ['closed', 'lost', 'swept']) await setup.act(slug, 'discard')
  await setup.act('kept', 'select', ['b'])
  // The whole removal closed one here: its record does not name the choice (closed.source).
  assert.deepEqual(await abClose({ targetRoot: root, slug: 'swept' }), ['a', 'b'])
  assert.equal((await setup.sweep()).summary, line(7, '28 KB', 2) + still('ahead', 'open'))
  // Of two more the owner drops one that stands here as it was published, and one with a commit of this device alone.
  for (const slug of ['ahead', 'open']) await setup.act(slug, 'discard', undefined, other)
  await edit((await setup.record('ahead')).variants.a.path)
  // The other device keeps none past its time. Two went in another way, and with one of them the choice.
  assert.equal((await setup.sweep({ targetRoot: other, ...past })).keptCount, 0)
  for (const name of (await names(remote)).filter((name) => /^(kept|lost)\//.test(name))) await git(remote, 'update-ref', '-d', `refs/heads/ab/${name}`)
  await git(remote, 'update-ref', '-d', choiceRef('lost'))
  assert.deepEqual(await names(remote), [])

  const doubts = [['ahead', '변형 a에 게시하지 않은 커밋이 있습니다. vibe ab publish ahead로 올리세요.'],
    ['kept', '이 비교의 기록이 원격에 없습니다. 다른 기기에서 끝났을 수 있습니다. 남길 것이 없으면 vibe ab stop kept --remove로 정리하세요.'],
    ['lost', '이 비교의 기록이 원격에서 지워졌고, 이 기기에서 닫을 때의 선택을 확인하지 못했습니다. 남길 것이 없으면 vibe ab stop lost --remove로 정리하세요.']]
  const early = await setup.sweep(), times = await made(remote, 'closed')
  assert.deepEqual([early.summary, reasons(early), await names(root)], [line(2, '8 KB', 3) + still('lost'), doubts, ['ahead/a', 'ahead/b', 'kept/b', 'planned/a', 'planned/b']], JSON.stringify(early))
  const late = await setup.sweep(past)
  assert.deepEqual([late.summary, reasons(late), late.pruned, slugs.filter((slug) => existsSync(file(slug)))], [line(0, '0 KB', 3) + still('lost'), doubts,
    ['ab/closed/record', 'ab/open/record', 'ab/planned/a', 'ab/planned/b', 'ab/planned/record', 'ab/swept/record'], ['ahead', 'kept', 'lost']], JSON.stringify(late))
  assert.deepEqual([await made(remote, 'closed'), await names(root), await names(remote)], [times, ['ahead/a', 'ahead/b', 'kept/b'], []])
  // A name that went is free again, and so is one ended by what its reason names.
  for (const slug of ['kept', 'lost']) assert.equal((await abStop({ targetRoot: root, slug, remove: true })).removed, true)
  await setup.start('closed', 'lost')
  assert.deepEqual(reasons(await setup.sweep()), [doubts[0], ...['closed', 'lost'].map((slug) => [slug, '소유자가 아직 고르지 않은 비교입니다.'])])
})

test('a command runs only in the variants that have a worktree left, and vibe ab resume brings one back', async (t) => {
  const setup = await project(t), { root, home } = setup
  await setup.start('cart', 'tossed')
  await setup.plan({ cart: '- [o] b: the second one', tossed: '- -' })
  assert.equal((await setup.sweep()).summary, line(3, '12 KB', 0))
  const cart = { targetRoot: root, slug: 'cart' }, where = { command: 'node -e "console.log(process.cwd())"' }, promptFile = path.join(home, 'a.md'), ran = []
  for (const name of ['a', 'b']) await writeFile(path.join(home, `${name}.md`), 'Make it.')
  const working = { ...session, execute: async ({ job }) => { ran.push(job.workspace); return { outcome: 'completed', summary: 'made', view: '', path: '' } } }
  const serving = { spawnServer: async (_, { cwd }) => { ran.push(cwd); throw new Error('no server') } }
  const { path: b } = (await setup.record('cart')).variants.b
  assert.deepEqual((await abExec({ ...cart, ...where })).variants.map(({ variant, tail }) => [variant, tail]), [['b', [b]]])
  await assert.rejects(abServe({ ...cart, command: 'none' }, serving), /no server/)
  const all = await abRun({ ...cart, all: true, promptDir: home }, working)
  assert.deepEqual([all.variants.map(({ variant }) => variant), all.skipped, ran], [['b'], ['a'], [b, b]])
  const named = { ...cart, variant: 'a' }, starts = [() => abExec({ ...named, ...where }), () => abServe({ ...named, command: 'none' }, serving), () => abRun({ ...named, promptFile }, working), () => abBench({ ...named, promptFile }, working)]
  for (const start of starts) await assert.rejects(start(), /실행할 작업 공간이 없습니다: 변형 a\./)
  // Of the other one both are branches alone.
  const tossed = { targetRoot: root, slug: 'tossed' }
  await assert.rejects(abExec({ ...tossed, ...where }), /실행할 작업 공간이 없습니다: 변형 a, b\. .* vibe ab resume tossed/)
  assert.deepEqual((await abResume({ ...tossed, basePort: 5301 })).resumed, ['a', 'b'])
  assert.deepEqual([(await abExec({ ...tossed, ...where })).variants.length, ran.length], [2, 2])
})

test('a dropped comparison goes with the scaffold a session made for it, and a scaffold the caller gave stays', async (t) => {
  const setup = await project(t), { root, remote, home } = setup
  const scaffoldPrompt = path.join(remote, '..', 'scaffold.md')
  await writeFile(scaffoldPrompt, 'Screen: /cart.')
  const scaffolding = { ...session, execute: async ({ job }) => { await writeFile(path.join(job.workspace, 'mock.json'), '{}\n'); return { outcome: 'completed', summary: 'mock data', view: 'cart', path: '' } } }
  for (const slug of ['kept', 'made', 'tossed']) assert.ok((await abStart({ targetRoot: root, slug, basePort: 5301, scaffoldPrompt }, scaffolding)).published.pushed)
  // The caller's own branch, one commit on top of the base.
  await git(root, 'branch', 'mock', await git(root, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'mock'))
  assert.ok((await abStart({ targetRoot: root, slug: 'given', basePort: 5301, scaffold: 'mock' })).published.pushed)
  await setup.plan({ kept: '- [o] b: the second one', made: '- -', given: '- -' })
  // The variants of one the owner threw out go at once, and its scaffold with its record.
  await setup.act('tossed', 'discard')
  await setup.sweep()
  const dropped = ['given/a', 'given/b', 'made/a', 'made/b', 'made/base', 'tossed/base'], rest = ['kept/b', 'kept/base']
  assert.deepEqual([await names(root), await names(remote)], [[...dropped, ...rest].sort(), [...dropped, ...rest, 'given/record', 'kept/record', 'made/record', 'tossed/record'].sort()])
  // Somebody has the scaffold of the dropped one open.
  const look = path.join(home, 'look'), before = await standing(setup, 'made')
  await git(root, 'worktree', 'add', '-q', look, 'ab/made/base')
  const held = await setup.sweep(past)
  assert.deepEqual(reasons(held), [['made', `scaffold의 브랜치를 다른 작업 공간이 쓰고 있습니다: ${look}`]], JSON.stringify(held))
  assert.deepEqual(held.pruned, ['ab/given/a', 'ab/given/b', 'ab/given/record', 'ab/tossed/base', 'ab/tossed/record'])
  assert.deepEqual(await standing(setup, 'made'), before)
  await git(root, 'worktree', 'remove', look)
  // The remote refuses the scaffold at first.
  const hook = path.join(remote, 'hooks', 'update')
  await writeFile(hook, '#!/bin/sh\ncase "$1 $3" in "refs/heads/ab/made/base 0000"*) exit 1;; esac\n', { mode: 0o755 })
  assert.deepEqual([reasons(await setup.sweep(past)).map(([slug]) => slug), (await names(root)).filter((name) => name.startsWith('made/'))], [['made'], ['made/a', 'made/b', 'made/base']])
  await rm(hook)
  assert.deepEqual((await setup.sweep(past)).pruned, ['ab/made/a', 'ab/made/b', 'ab/made/base', 'ab/made/record'])
  // The scaffold of a comparison whose chosen variant stands is still what `vibe ab keep` takes out of it.
  assert.deepEqual([await names(root), await names(remote), existsSync(setup.file('made'))], [rest, [...rest, 'kept/record'], false])
  assert.equal(await git(root, 'log', '-1', '--format=%s', 'mock'), 'mock')
})

test('a comparison that was published is left whole while the project does not share its choices, and one that never was is closed', async (t) => {
  const setup = await project(t), { root, remote } = setup, settings = path.join(root, 'spec/SETTINGS.md'), sharing = await readFile(settings, 'utf8')
  await setup.start('chosen', 'odd')
  await setup.act('chosen', 'select', ['b'])
  await CAUSES.shared.make(setup, 'odd')
  const listed = async () => (await choices({ targetRoot: root, archived: true })).groups.map(({ id, shared }) => [id, shared])
  assert.deepEqual(await listed(), [['showcase:chosen', true], ['showcase:odd', true]])
  // The planning record keeps none of the comparison whose shared choice is b.
  await writeFile(settings, '# SETTINGS\n\n- land: main\n- push: false\n- session-push: false\n')
  await setup.plan({ chosen: '- -', odd: '- [o] b: the second one', own: '- [o] b: the second one' })
  assert.equal((await abStart({ targetRoot: root, slug: 'own', basePort: 5301 })).published.reason, 'push-disabled')
  assert.deepEqual(await listed(), [['showcase:chosen', false], ['showcase:odd', false], ['showcase:own', false]])
  const state = async () => [await standing(setup, 'chosen'), await standing(setup, 'odd'), await shared(root, 'refs/gusta/choice-cache/')], before = await state()
  assert.deepEqual(before[2].map(([slug]) => slug), ['chosen', 'odd'])
  for (const [options, variants, space] of [[{}, 1, '4 KB'], [past, 0, '0 KB']]) {
    const result = await setup.sweep(options), [chosen, odd] = reasons(result)
    assert.deepEqual([result.summary, chosen], [line(variants, space, 2), ['chosen', '원격에 게시한 비교인데 지금은 선택을 공유하지 않아 원격의 선택을 확인하지 못했습니다.']], JSON.stringify(result))
    assert.match(odd.join(' '), /^odd 선택이 있지만 읽지 못했습니다: refs\/gusta\/choice-cache\/\w+\/choices\/showcase\/odd$/)
    assert.deepEqual([await state(), before[0].here[choiceRef('chosen')], before[1].here[choiceRef('odd')]], [before, undefined, undefined])
  }
  assert.deepEqual([await names(root), (await selection(root, 'own')).selected], [['chosen/a', 'chosen/b', 'odd/a', 'odd/b', 'own/b'], ['b']])
  // Once it shares again the owner's choice decides.
  await writeFile(settings, sharing); await save(root, 'share again')
  assert.deepEqual(reasons(await setup.sweep()).map(([slug]) => slug), ['odd'])
  assert.deepEqual([await names(root), await names(remote)], [['chosen/b', 'odd/a', 'odd/b', 'own/b'], ['chosen/b', 'chosen/record', 'odd/a', 'odd/b', 'odd/record']])
})

test('a list of choices that cannot be read leaves every comparison whole', async (t) => {
  const setup = await project(t)
  await setup.start('cart')
  await setup.plan({ cart: '- [o] b: the second one' })
  const before = await standing(setup, 'cart')
  await mkdir(setup.file('odd'))
  const result = await setup.sweep()
  assert.deepEqual([result.summary, result.kept.map((entry) => entry.comparison)], [line(0, '0 KB', 2) + ' · 열린 비교를 읽지 못했습니다', ['cart', 'odd']], JSON.stringify(result))
  assert.match(result.kept[0].reason, /선택을 읽지 못했습니다: EISDIR/)
  assert.deepEqual(await standing(setup, 'cart'), before)
})

test('a closed comparison past its time keeps its record while a choice of it cannot be read', async (t) => {
  const setup = await project(t), { root } = setup, now = () => Date.now() + CLOSED_COMPARISON_KEEP_MS + MINUTE
  await setup.start('ended')
  await abStop({ targetRoot: root, slug: 'ended', remove: true })
  await git(root, 'update-ref', choiceRef('ended'), await holding(root, 'selection.json', '{"schemaVersion":1,'))
  const before = await standing(setup, 'ended')
  assert.equal((await setup.sweep({ now })).summary, line(0, '0 KB', 1))
  assert.deepEqual(await standing(setup, 'ended'), before)
  await git(root, 'update-ref', '-d', choiceRef('ended'))
  assert.deepEqual((await setup.sweep({ now })).pruned, ['ab/ended/record'])
})

test('prune-branches: false stores no choice and removes nothing, whatever the time', async (t) => {
  const setup = await project(t, '- land: main\n- prune-branches: false\n')
  await setup.start('cart', 'ended')
  await setup.plan({ cart: '- [o] b: the second one' })
  await abStop({ targetRoot: setup.root, slug: 'ended', remove: true })
  const before = [await standing(setup, 'cart'), await standing(setup, 'ended')]
  const result = await setup.sweep({ now: () => Date.now() + CLOSED_COMPARISON_KEEP_MS + MINUTE })
  assert.deepEqual(result, { schemaVersion: 1, ok: true, skipped: 'prune-branches: false', summary: '정리: 비교를 그대로 두었습니다 · SETTINGS prune-branches: false' })
  assert.deepEqual([await standing(setup, 'cart'), await standing(setup, 'ended')], before)
})

test('the line names every comparison still open, oldest first: also one an open plan waits on, one whose choice was cleared and one archived without a pick, and with prune-branches: false too', async (t) => {
  const setup = await project(t, '- land: main\n- prune-branches: false\n')
  await setup.start('waits', 'cleared', 'archived', 'picked', 'ended', 'planned')
  await setup.plan({ planned: '- [o] b: the second one' })
  await writeFile(path.join(setup.root, 'spec/ideation/waits.md'), `# IDEATION waits\n> st:open@${yymmdd()} | stage:3 | waits\n## prototype\n-\n`)
  await setup.act('cleared', 'select', ['b'])
  await setup.act('cleared', 'clear')
  await setup.act('archived', 'dismiss')
  await setup.act('picked', 'select', ['b'])
  await abStop({ targetRoot: setup.root, slug: 'ended', remove: true })
  // They are named in the order they were made, whatever their names.
  const skipped = '정리: 비교를 그대로 두었습니다 · SETTINGS prune-branches: false'
  const named = await setup.sweep()
  assert.equal(named.summary, skipped + still('waits', 'cleared', 'archived'), JSON.stringify(named))
  assert.deepEqual(Object.keys(named).sort(), ['ok', 'schemaVersion', 'skipped', 'summary'])
  // An archived one is opened again before it can be chosen from.
  await setup.act('archived', 'clear')
  for (const slug of ['waits', 'cleared', 'archived']) await setup.act(slug, 'select', ['a'])
  assert.equal((await setup.sweep()).summary, skipped)
})

test('the command prints the one line of the removal, and refuses the flag beside --tag, --work or --remote', async (t) => {
  const setup = await project(t), { root } = setup
  await setup.start('cart')
  await setup.plan({ cart: '- [o] b: the second one' })
  const prune = (cwd, ...args) => execute(process.execPath, [new URL('../bin/gusta.mjs', import.meta.url).pathname, 'vibe', 'prune', '--comparisons', ...args], { cwd, encoding: 'utf8' })
  for (const other of [['--tag', 'demo'], ['--work', 'grp'], ['--remote', 'origin']]) {
    const refused = await prune(root, ...other).then(() => null, (error) => error)
    assert.deepEqual([refused?.code, JSON.parse(refused.stdout).ok, await names(root)], [1, false, ['cart/a', 'cart/b']])
  }
  // From the worktree of a variant, the comparison is in use.
  const inside = JSON.parse((await prune((await setup.record('cart')).variants.a.path)).stdout)
  assert.match(inside.kept[0].reason, /변형 a의 작업 공간에서 실행 중/)
  assert.deepEqual(await names(root), ['cart/a', 'cart/b'])
  const printed = await prune(root)
  assert.match(printed.stderr, /^정리: 세션 0 · 통합 후보 0 · Yammy 후보 0 · 비교 변형 1 · \d+(\.\d)? (KB|MB|GB) 확보 · 반영 전이라 보존 0\n$/)
  assert.equal(`${JSON.parse(printed.stdout).summary}\n`, printed.stderr)
  assert.deepEqual(await names(root), ['cart/b'])
})

test('a planning conversation runs the command at every end, after its stops, and deals with the comparisons its line names', async () => {
  const skill = await readFile(new URL('../skills/gusta-sketch/SKILL.md', import.meta.url), 'utf8')
  const end = skill.slice(skill.indexOf('## 8. 마감'))
  const order = ['vibe sketch stop <slug>', 'vibe prune --comparisons'].map((command) => end.indexOf(command))
  assert.ok(order[0] > 0 && order[0] < order[1], String(order))
  assert.match(end, /대화를 마칠 때마다 이어서 `vibe prune --comparisons`를 실행하고 그 한 줄을 요약에 싣는다/)
  assert.match(end, /이름을 댄 비교는 같은 턴에 처리한다: 이 대화가 끝낸 것은 마무리하고, 이 대화가 만들지 않은 것은 사용자에게 묻는다/)
  // The line gives the commands that end one, so the skill does not repeat them.
  assert.equal(end.includes('vibe ab '), false)
  const prototype = await readFile(new URL('../skills/gusta-sketch/references/prototype.md', import.meta.url), 'utf8')
  assert.match(prototype, /`gusta web preview start --branch`/)
  assert.match(prototype, /`vibe showcase serve --branch`/)
})
