// The deletion of an omakase project that was put away (ARCH-74): small repositories in temporary folders, with an injected
// home, profile roots, conversation folder and process list.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, stat, lstat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git } from './helpers/vibe-fixture.mjs'
import { eraseOmakase, eraseTargets } from '../src/omakase-erase.mjs'
import { projectKey } from '../src/conversations.mjs'
import { worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { vibeOmakase } from '../src/vibe.mjs'
import { runVibeCLI } from '../src/vibe-cli.mjs'
import { plannedOmakase } from './helpers/omakase-record.mjs'

const exists = (file) => lstat(file).then(() => true, () => false)
const there = async (files) => Promise.all(files.map(exists))
const put = async (file, text = 'x') => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); return file }
const encoded = (folder) => folder.replace(/[^A-Za-z0-9]/g, '-')
const claudeLog = (cwd) => `${JSON.stringify({ type: 'queue-operation' })}\n${JSON.stringify({ type: 'user', cwd })}\n`
const codexLog = (cwd) => `${JSON.stringify({ type: 'session_meta', payload: { cwd } })}\n${JSON.stringify({ type: 'turn_context' })}\n`
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// A record as the core writes it, brought to the state.
async function record(root, state) {
  const runtime = path.join(root, '.git/gusta/v1'), file = path.join(runtime, 'omakase.json')
  if (!await exists(file)) await plannedOmakase(runtime, Date.now)
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), state }))
}

// A project put away, its worktree home with one worktree, and what is kept of it under two Claude profiles and one Codex
// profile, beside what is kept of a sibling with the same beginning.
async function setup(t, state = 'away') {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-erase-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const home = path.join(base, 'home'), parent = path.join(base, 'projects'), root = path.join(parent, 'app')
  await mkdir(root, { recursive: true })
  await git(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) await git(root, 'config', key, value)
  await put(path.join(root, 'web/page.txt'))
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'first')
  const trees = worktreeHome(await inspectWorkspace({ targetRoot: root })), tree = path.join(trees, 'start-one')
  await git(root, 'worktree', 'add', '-q', '-b', 'one', tree)
  await put(path.join(tree, 'not-landed.txt'))
  await record(root, state)
  await put(path.join(root, '.git/gusta/v1/live-data/store.db'))
  const outsideFile = await put(path.join(base, 'kept/outside.txt'))
  await symlink(path.dirname(outsideFile), path.join(root, 'web/link'))

  const conversations = path.join(home, 'state/gusta/conversations'), keys = [await projectKey(root), await projectKey(tree)]
  const stores = [await put(path.join(conversations, keys[0], 'index.json')), await put(path.join(conversations, keys[0] + '.runs.json')),
    await put(path.join(conversations, keys[1] + '.json'))]
  const otherStore = await put(path.join(conversations, 'f'.repeat(64) + '.json'))

  const profiles = { claude: [path.join(home, '.claude'), path.join(home, 'accounts/claude-two')], codex: [path.join(home, '.codex')] }
  const claude = (profile, folder, ...file) => path.join(profiles.claude[profile], 'projects', encoded(folder), ...file)
  const own = [
    await put(claude(0, root, id(1) + '.jsonl'), claudeLog(root)),
    await put(claude(0, root, 'memory/MEMORY.md')),
    await put(claude(1, path.join(root, 'web'), id(2) + '.jsonl'), claudeLog(path.join(root, 'web'))),
    await put(claude(1, tree, id(3), 'subagents/agent.jsonl'), claudeLog(tree)),
    await put(path.join(profiles.codex[0], 'sessions/2030/01/01/one.jsonl'), codexLog(root)),
    await put(path.join(profiles.codex[0], 'archived_sessions/two.jsonl'), codexLog(tree)),
  ]
  const others = [
    await put(claude(0, root + '-2', id(4) + '.jsonl'), claudeLog(root + '-2')),
    await put(claude(0, path.join(parent, 'other'), id(5) + '.jsonl'), claudeLog(path.join(parent, 'other'))),
    await put(path.join(profiles.codex[0], 'sessions/2030/01/01/sibling.jsonl'), codexLog(root + '-2')),
    await put(path.join(profiles.codex[0], 'sessions/2030/01/01/broken.jsonl'), 'not json\n'),
    await put(path.join(profiles.codex[0], 'session_index.jsonl'), codexLog(root)),
    await put(path.join(profiles.claude[0], 'history.jsonl'), claudeLog(root)),
    outsideFile, otherStore,
  ]
  const info = await stat(root, { bigint: true })
  const expected = { parent, dev: String(info.dev), ino: String(info.ino) }
  // No process of this machine is read or signalled.
  const deps = { home, env: {}, profiles: (tool) => profiles[tool], conversations, processes: async () => [] }
  return { base, home, parent, root, trees, tree, conversations, stores, profiles, claude, own, others, expected, deps }
}

test('the folder, the worktrees, the conversations and the session records of the project go, and nothing else', async (t) => {
  const p = await setup(t)
  const listed = await eraseTargets(p.root, { expected: p.expected }, p.deps)
  assert.equal(listed.ok, true)
  assert.deepEqual([...new Set(listed.targets.map(({ kind }) => kind))], ['folder', 'data', 'worktrees', 'conversation', 'claude', 'codex'])
  assert.deepEqual(await there([p.root, p.trees, ...p.stores, ...p.own, ...p.others]), Array(2 + p.stores.length + p.own.length + p.others.length).fill(true))

  const answer = await eraseOmakase(p.root, { expected: p.expected }, p.deps)
  assert.deepEqual([answer.ok, answer.left, answer.emptied], [true, [], false])
  assert.equal(answer.removed.length, listed.targets.length)
  assert.deepEqual(await there([p.root, p.trees, ...p.stores, ...p.own]), Array(2 + p.stores.length + p.own.length).fill(false))
  assert.deepEqual(await there(p.others), p.others.map(() => true))
  assert.deepEqual(await there([p.claude(0, p.root), p.claude(1, p.tree)]), [false, false])
  assert.deepEqual(answer.skipped.map(({ code, count }) => [code, count]), [['agy', undefined], ['unreadable', 1]])
  assert.deepEqual(await readdir(path.join(p.home, 'state/gusta/omakase-erase')), [])
})

test('a folder that the owner chose stays also in a worktree, and one that is not there keeps nothing', async (t) => {
  await t.test('in a worktree', async (t) => {
    const p = await setup(t), keep = path.dirname(await put(path.join(p.tree, 'stored/data/mine')))
    const answer = await eraseOmakase(p.root, { expected: p.expected, keep }, p.deps)
    assert.deepEqual([answer.ok, answer.left], [true, []])
    assert.deepEqual(await there([path.join(keep, 'mine'), path.join(p.tree, 'not-landed.txt'), path.join(p.root, '.git')]), [true, false, false])
  })
  await t.test('not there', async (t) => {
    const p = await setup(t)
    await eraseOmakase(p.root, { expected: p.expected, keep: path.join(p.root, 'web/none') }, p.deps)
    assert.deepEqual(await there([p.root, p.trees]), [false, false])
  })
})

test('in a folder shared with another project only the files of this one go, and a folder without a recorded folder stays', async (t) => {
  const p = await setup(t)
  // `app/web` and `app-web` have one name in Claude.
  const mine = await put(p.claude(1, p.root + '-web', id(6) + '.jsonl'), claudeLog(p.root + '-web'))
  const results = await put(p.claude(1, path.join(p.root, 'web'), id(2), 'tool-results/a.txt'))
  const silent = await put(p.claude(0, path.join(p.root, 'quiet'), id(7) + '.jsonl'), '{"type":"summary"}\n')
  const answer = await eraseOmakase(p.root, { expected: p.expected }, p.deps)
  assert.deepEqual(await there([mine, results, p.own[2], silent]), [true, false, false, true])
  assert.deepEqual(answer.skipped.filter(({ code }) => code === 'unknown-folder').map((entry) => entry.path), [path.dirname(silent)])
})

test('a session with no recorded folder keeps the Claude folder, and is named', async (t) => {
  const p = await setup(t), dir = p.claude(0, p.root)
  const silent = await put(path.join(dir, id(7) + '.jsonl'), '{"type":"summary"}\n')
  const results = await put(path.join(dir, id(8), 'tool-results/a.txt'))
  const listed = await eraseTargets(p.root, { expected: p.expected }, p.deps)
  assert.equal(listed.targets.some((target) => target.path === dir), false)
  const answer = await eraseOmakase(p.root, { expected: p.expected }, p.deps)
  assert.deepEqual([answer.left, await there([p.own[0], silent, results])], [[], [false, true, true]])
  assert.deepEqual(answer.skipped.filter(({ code }) => code === 'unknown-session').map((entry) => entry.path).sort(),
    [silent, path.join(dir, id(8))].sort())
})

test('a second call keeps a folder that now holds only a session with no recorded folder', async (t) => {
  const p = await setup(t), dir = p.claude(0, p.root), memory = p.own[1]
  const remove = async (target) => {
    if (memory.startsWith(target)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    await rm(target, { recursive: true, force: true })
  }
  assert.equal((await eraseOmakase(p.root, { expected: p.expected }, { ...p.deps, remove })).left.length, 1)
  const silent = await put(path.join(dir, id(7) + '.jsonl'), '{"type":"summary"}\n')
  const answer = await eraseOmakase(p.root, {}, p.deps)
  assert.deepEqual([answer.left, await exists(silent)], [[], true])
})

test('nothing is deleted without an away record or for a folder other than the one the caller saw', async (t) => {
  const p = await setup(t)
  const refused = async (code, root = p.root, expected = p.expected) => {
    const answer = await eraseOmakase(root, { expected }, p.deps)
    assert.deepEqual([answer.ok, answer.code, typeof answer.reason, answer.removed], [false, code, 'string', []], code)
    assert.deepEqual(await there([path.join(p.root, 'web/page.txt'), p.tree, ...p.own]), Array(2 + p.own.length).fill(true), code)
  }
  for (const state of ['discussing', 'planning', 'proposing', 'building', 'checking', 'publishing', 'asking', 'resting', 'taken']) {
    await record(p.root, state)
    await refused('state')
  }
  const file = path.join(p.root, '.git/gusta/v1/omakase.json')
  await writeFile(file, '{')
  await refused('damaged')
  await rm(file)
  await refused('no-record')
  await mkdir(path.dirname(file), { recursive: true })
  await record(p.root, 'away')
  await refused('parent', p.root, { ...p.expected, parent: p.base })
  await refused('changed', p.root, { ...p.expected, ino: '1' })
  await refused('changed', p.root, { ...p.expected, dev: '1' })
  const link = path.join(p.parent, 'link')
  await symlink(p.root, link)
  await refused('link', link)
  // A folder inside another repository has no record of its own.
  const inner = path.join(p.root, 'web'), info = await stat(inner, { bigint: true })
  await refused('no-record', inner, { parent: p.root, dev: String(info.dev), ino: String(info.ino) })
})

test('a failing step keeps no other, and a second call finishes without the repository', async (t) => {
  const p = await setup(t)
  const stuck = await put(path.join(p.root, 'stuck/file.txt')), log = p.own[4]
  const failing = (target) => [stuck, log].some((file) => file === target || file.startsWith(target + path.sep))
  const remove = async (target) => {
    if (failing(target)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    await rm(target, { recursive: true, force: true })
  }
  const first = await eraseOmakase(p.root, { expected: p.expected }, { ...p.deps, remove })
  assert.equal(first.ok, true)
  assert.deepEqual(first.left.map((entry) => [entry.path, entry.code, typeof entry.reason]), [[stuck, 'EACCES', 'string'], [log, 'EACCES', 'string']])
  assert.deepEqual(await there([path.join(p.root, '.git'), path.join(p.root, 'web'), p.trees, ...p.stores, p.own[0], p.own[5]]), Array(8).fill(false))
  const [plan] = await readdir(path.join(p.home, 'state/gusta/omakase-erase'))
  assert.equal((await stat(path.join(p.home, 'state/gusta/omakase-erase', plan))).mode & 0o777, 0o600)

  // The repository, with the record, is gone.
  const second = await eraseOmakase(p.root, {}, p.deps)
  assert.deepEqual([second.ok, second.left], [true, []])
  assert.deepEqual(await there([p.root, log]), [false, false])
  assert.deepEqual(await readdir(path.join(p.home, 'state/gusta/omakase-erase')), [])
  assert.equal((await eraseOmakase(p.root, { expected: p.expected }, p.deps)).code, 'gone')
})

test('a new project at the path keeps its folder and worktrees while the rest of the old one goes', async (t) => {
  const p = await setup(t)
  const log = p.own[4]
  const remove = async (target) => {
    if (log.startsWith(target)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    await rm(target, { recursive: true, force: true })
  }
  await eraseOmakase(p.root, { expected: p.expected }, { ...p.deps, remove })
  // Made while another folder holds the inode that may be free.
  await mkdir(path.join(p.parent, 'holder'))
  await mkdir(p.root)
  const theirs = [await put(path.join(p.root, 'new.txt')), await put(path.join(p.trees, 'start-new/new.txt')),
    await put(p.claude(0, p.root, id(9) + '.jsonl'), claudeLog(p.root))]
  const answer = await eraseOmakase(p.root, { expected: p.expected }, p.deps)
  assert.deepEqual([answer.ok, answer.left], [true, []])
  assert.deepEqual(await there([log, ...theirs]), [false, true, true, true])
})

test('a folder whose parent keeps it is emptied, and the plan goes with it', async (t) => {
  const p = await setup(t)
  const keeps = async (folder) => {
    if (folder === p.root) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    await rmdir(folder)
  }
  const remove = async (target) => {
    if (target === p.root) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    await rm(target, { recursive: true, force: true })
  }
  const answer = await eraseOmakase(p.root, { expected: p.expected }, { ...p.deps, rmdir: keeps, remove })
  assert.deepEqual([answer.ok, answer.emptied, answer.left, await readdir(p.root)], [true, true, [], []])
  assert.deepEqual(await readdir(path.join(p.home, 'state/gusta/omakase-erase')), [])
})

test('processes in the folder and the worktree home are ended, killed after two seconds, and no other is touched', async (t) => {
  const p = await setup(t)
  const entry = (pid, cwd, more) => ({ pid, ppid: 1, born: String(pid), uid: 500, cwd, ...more })
  let running = [entry(10, p.root), entry(11, path.join(p.tree, 'web') + ' (deleted)'), entry(12, p.root + '-2'), entry(13, p.root, { uid: 501 }),
    entry(20, p.root, { ppid: 21 }), entry(21, p.root, { ppid: 1 }), entry(14, p.parent)]
  const signals = []
  let now = 0
  const deps = { ...p.deps, uid: 500, pid: 20, processes: async () => running, clock: { now: () => now, sleep: async (ms) => { now += ms } },
    // The first ends when it is asked to, the second only when it is killed.
    kill: (pid, signal) => { signals.push([pid, signal, now]); if (pid === 10 || signal === 'SIGKILL') running = running.filter((item) => item.pid !== pid) } }
  await eraseOmakase(p.root, { expected: p.expected }, deps)
  assert.deepEqual(signals, [[10, 'SIGTERM', 0], [11, 'SIGTERM', 0], [11, 'SIGKILL', 2000]])
})

test('where no process list can be read the step is skipped and named', async (t) => {
  const p = await setup(t)
  const answer = await eraseOmakase(p.root, { expected: p.expected }, { ...p.deps, processes: async () => null })
  assert.deepEqual([answer.left, answer.skipped.some(({ code }) => code === 'processes')], [[], true])
})

test('vibe omakase away lists without --yes, and with it puts the project away, deletes it and unregisters it', async (t) => {
  const p = await setup(t, 'asking'), removed = []
  const run = (options, env = {}) => vibeOmakase({ step: 'away', targetRoot: p.root, ...options },
    { env, erase: p.deps, unregister: async (root) => removed.push(root) })
  for (const env of [{ GUSTA_VIBE_UNIT: '1' }, { GUSTA_CHAT_TASK: 'T001' }, { GUSTA_CHAT_PROGRESS: '/tmp/turn' }, { GUSTA_ORCHESTRATOR: 'claude' }, { GUSTA_WEB: '1' }]) {
    for (const options of [{}, { yes: true }]) assert.equal((await run(options, env)).reason, 'owner')
  }
  const file = path.join(p.root, '.git/gusta/v1/omakase.json'), before = await readFile(file, 'utf8')
  const listed = await run({})
  assert.deepEqual([listed.ok, listed.targets[0]], [true, { kind: 'folder', path: p.root }])
  assert.deepEqual([await readFile(file, 'utf8'), await there(p.own), removed], [before, p.own.map(() => true), []])

  await record(p.root, 'building')
  for (const options of [{}, { yes: true }]) assert.equal((await run(options)).reason, 'state')
  assert.deepEqual([removed, await exists(p.root)], [[], true])

  await record(p.root, 'asking')
  const done = await run({ yes: true })
  assert.deepEqual([done.ok, done.left, removed], [true, [], [p.root]])
  assert.deepEqual(await there([p.root, p.trees, ...p.own]), Array(2 + p.own.length).fill(false))
  assert.equal((await run({ yes: true })).reason, 'no-record')
})

test('vibe omakase away --yes goes on after the repository is gone', async (t) => {
  const p = await setup(t), log = p.own[4]
  const remove = async (target) => {
    if (log.startsWith(target)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    await rm(target, { recursive: true, force: true })
  }
  const run = (erase) => vibeOmakase({ step: 'away', targetRoot: p.root, yes: true }, { env: {}, erase, unregister: async () => {} })
  assert.equal((await run({ ...p.deps, remove })).left.length, 1)
  assert.deepEqual([(await run(p.deps)).left, await exists(log)], [[], false])
})

test('the command line takes --yes for away', async (t) => {
  const p = await setup(t, 'building'), printed = [], { exitCode } = process
  // A refusal of the command line is no failure of this file.
  t.after(() => { process.exitCode = exitCode })
  const write = t.mock.method(process.stdout, 'write', (text) => { printed.push(String(text)); return true })
  // A state that refuses: the command reads nothing outside the project.
  try { await runVibeCLI(['omakase', 'away', '--yes', '--target', p.root]) } finally { write.mock.restore() }
  assert.deepEqual([JSON.parse(printed.pop()).reason, await exists(p.root)], ['state', true])
})
