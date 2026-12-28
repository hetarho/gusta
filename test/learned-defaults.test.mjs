import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import os from 'node:os'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { execute, git } from './helpers/vibe-fixture.mjs'
import { GLOBAL_DEFAULTS, LEARNED_LIMITS, handOverDefaults, handedDefaults, askInstruction, defaultAdd, defaultConfirm, defaultList, defaultRefuse, defaultRemove, learnedFile, listText, note } from '../src/learned-defaults.mjs'
import { learnedCLI } from '../src/taste-cli.mjs'
import { handOverSettings } from '../src/settings.mjs'

const DAY = 86400000
async function store(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-learned-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let time = Date.parse('2026-01-01T00:00:00Z'), ids = 0
  const deps = {
    runtime: path.join(dir, 'runtime'), machine: path.join(dir, 'machine', 'LEARNED.json'), conversation: 'c1',
    now: () => new Date(time), newId: () => 'id' + ++ids,
    guard: text => { if (text.includes('sk-secret')) throw new Error('credential') },
  }
  return { dir, deps, in: conversation => ({ ...deps, conversation }), pass: days => { time += days * DAY } }
}

test('a line is counted once for each conversation', async t => {
  const s = await store(t)
  const first = await note(s.deps, { line: '  Use  the fast model for reviews ' })
  assert.equal(first.created, true)
  assert.equal(first.candidate.line, 'Use the fast model for reviews')
  assert.deepEqual(first.candidate.conversations, [{ id: 'c1', at: '2026-01-01T00:00:00.000Z' }])
  const again = await note(s.deps, { repeat: first.candidate.id })
  assert.equal(again.counted, false)
  assert.equal(again.candidate.conversations.length, 1)
  assert.equal((await note(s.deps, { line: 'Use the fast model for reviews' })).candidate.conversations.length, 1)
  const other = await note(s.in('c2'), { repeat: first.candidate.id })
  assert.equal(other.counted, true)
  assert.equal(other.candidate.conversations.length, 2)
  assert.equal(other.ask, false)
  await assert.rejects(note(s.deps, { repeat: 'none' }), /No candidate/)
  await assert.rejects(note(s.in(undefined), { line: 'x' }), /no conversation id/)
  await assert.rejects(note(s.deps, {}), /--line/)
})

test('the third conversation asks once', async t => {
  const s = await store(t)
  const { candidate: { id } } = await note(s.deps, { line: 'Report in three lines' })
  await note(s.in('c2'), { repeat: id })
  const third = await note(s.in('c3'), { repeat: id })
  assert.equal(third.ask, true)
  assert.equal(third.candidate.asked, 'c3')
  const text = askInstruction(third.candidate)
  for (const part of ['Ask the owner once', `default confirm ${id}\n`, `default confirm ${id} --global`, `default refuse ${id}`]) assert.ok(text.includes(part), part)
  const card = askInstruction(third.candidate, { room: true })
  assert.match(card, /room shows a card/)
  assert.match(card, /Ask nothing yourself/)
  assert.doesNotMatch(card, /default confirm/)
  assert.equal((await note(s.in('c3'), { repeat: id })).ask, false)
  assert.equal((await note(s.in('c4'), { repeat: id })).ask, false)
})

test('confirm, refuse and an outright add', async t => {
  const s = await store(t)
  const a = (await note(s.deps, { line: 'A' })).candidate.id
  const b = (await note(s.deps, { line: 'B' })).candidate.id
  const c = (await note(s.deps, { line: 'C' })).candidate.id
  assert.equal((await defaultConfirm(s.deps, { id: a })).scope, 'project')
  assert.equal((await defaultConfirm(s.deps, { id: b, global: true })).scope, 'global')
  await defaultRefuse(s.deps, { id: c })
  const refused = await note(s.in('c2'), { repeat: c })
  assert.deepEqual([refused.counted, refused.ask, refused.candidate.conversations.length], [false, false, 1])
  assert.equal((await note(s.in('c3'), { line: 'C' })).counted, false)
  let list = await defaultList(s.deps)
  assert.deepEqual(list.defaults.project.map(item => [item.line, item.conversations]), [['A', 1]])
  assert.deepEqual(list.defaults.global.map(item => item.line), ['B'])
  assert.deepEqual(list.candidates.map(item => [item.line, item.refused]), [['C', true]])
  assert.deepEqual(JSON.parse(await readFile(s.deps.machine, 'utf8')).defaults.map(item => item.line), ['B'])
  await defaultAdd(s.deps, { line: 'C' })
  await defaultAdd(s.deps, { line: 'D', global: true })
  list = await defaultList(s.deps)
  assert.deepEqual(list.defaults.project.map(item => item.line), ['A', 'C'])
  assert.deepEqual(list.defaults.global.map(item => item.line), ['B', 'D'])
  assert.deepEqual(list.candidates, [])
  await assert.rejects(defaultConfirm(s.deps, { id: 'none' }), /No candidate/)
})

test('limits of candidates, expiry and defaults', async t => {
  const s = await store(t)
  for (let i = 1; i <= LEARNED_LIMITS.candidates; i++) { await note(s.deps, { line: 'line ' + i }); s.pass(1) }
  // The first is repeated now, so the second is the one repeated longest ago.
  await note(s.in('c2'), { repeat: 'id1' })
  await note(s.deps, { line: 'line 13' })
  let { candidates } = await defaultList(s.deps)
  assert.equal(candidates.length, LEARNED_LIMITS.candidates)
  assert.ok(!candidates.some(item => item.line === 'line 2'))
  assert.ok(candidates.some(item => item.line === 'line 1') && candidates.some(item => item.line === 'line 13'))
  await defaultRefuse(s.deps, { id: 'id3' })
  s.pass(LEARNED_LIMITS.expiryDays - 1)
  await note(s.in('c3'), { repeat: 'id13' })
  s.pass(2)
  candidates = (await defaultList(s.deps)).candidates
  assert.deepEqual(candidates.map(item => item.line).sort(), ['line 13', 'line 3'])

  for (let i = 1; i <= LEARNED_LIMITS.defaults; i++) await defaultAdd(s.deps, { line: 'default ' + i })
  await assert.rejects(defaultAdd(s.deps, { line: 'one more' }), /Remove one first/)
  await assert.rejects(defaultConfirm(s.deps, { id: 'id13' }), /Remove one first/)
  for (let i = 1; i <= LEARNED_LIMITS.global; i++) await defaultAdd(s.deps, { line: 'global ' + i, global: true })
  await assert.rejects(defaultAdd(s.deps, { line: 'one more', global: true }), /Remove one first.*--global/)
  await assert.rejects(defaultConfirm(s.deps, { id: 'id13', global: true }), /Remove one first/)
  assert.ok((await defaultList(s.deps)).candidates.some(item => item.id === 'id13'))
})

test('a bad line is refused before anything is written', async t => {
  const s = await store(t)
  for (const line of ['', '   ', 'x'.repeat(LEARNED_LIMITS.line + 1), 'use sk-secret for it']) {
    await assert.rejects(note(s.deps, { line }))
    await assert.rejects(defaultAdd(s.deps, { line }))
    await assert.rejects(defaultAdd(s.deps, { line, global: true }))
  }
  await assert.rejects(stat(learnedFile(s.deps.runtime)), { code: 'ENOENT' })
  await assert.rejects(stat(s.deps.machine), { code: 'ENOENT' })
  await note(s.deps, { line: '가'.repeat(LEARNED_LIMITS.line) })
})

test('list and remove', async t => {
  const s = await store(t)
  const id = (await note(s.deps, { line: 'Candidate line' })).candidate.id
  s.pass(1)
  await note(s.in('c2'), { repeat: id })
  const project = (await defaultAdd(s.deps, { line: 'Project line' })).default.id
  const global = (await defaultAdd(s.deps, { line: 'Global line', global: true })).default.id
  assert.equal(listText(await defaultList(s.deps)), [
    `default · project · ${project} · Project line · confirmed 2026-01-02`,
    `default · every project · ${global} · Global line · confirmed 2026-01-02`,
    `candidate · ${id} · Candidate line · 2/3 conversations (2026-01-01, 2026-01-02)`,
  ].join('\n'))
  assert.equal((await defaultRemove(s.deps, { id })).kind, 'candidate')
  assert.equal((await defaultRemove(s.deps, { id: project })).scope, 'project')
  assert.equal((await defaultRemove(s.deps, { id: global, global: true })).scope, 'global')
  await assert.rejects(defaultRemove(s.deps, { id: 'none' }), /No default or candidate/)
  assert.deepEqual(await defaultList(s.deps), { defaults: { project: [], global: [] }, candidates: [] })
  assert.match(listText(await defaultList(s.deps)), /^No learned defaults/)
})

test('a machine file that cannot be written says who writes it', { skip: process.getuid?.() === 0 }, async t => {
  const s = await store(t)
  await mkdir(path.dirname(s.deps.machine), { mode: 0o500 })
  const id = (await note(s.deps, { line: 'Line' })).candidate.id
  await assert.rejects(defaultAdd(s.deps, { line: 'Line', global: true }), /owner's press on the card or in the menu/)
  await assert.rejects(defaultConfirm(s.deps, { id, global: true }), /owner's press/)
  assert.equal((await defaultList(s.deps)).candidates.length, 1)
})

// The environment is the one src/hyper-launch.mjs gives a room's tool: the project user's home and the handed settings.
test('a project session of a server with the two users writes no default for every project', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-learned-room-'))
  const names = ['HOME', 'XDG_CONFIG_HOME', 'GUSTA_GLOBAL_SETTINGS', GLOBAL_DEFAULTS], before = names.map(name => process.env[name])
  t.after(async () => {
    names.forEach((name, index) => before[index] === undefined ? delete process.env[name] : process.env[name] = before[index])
    await rm(dir, { recursive: true, force: true })
  })
  const root = path.join(dir, 'project'), home = path.join(dir, 'project-user'), own = path.join(home, '.config', 'gusta', 'LEARNED.json')
  await mkdir(root)
  await mkdir(path.dirname(own), { recursive: true })
  await execute('git', ['init', '-q', root])
  process.env.XDG_CONFIG_HOME = path.join(dir, 'service-user')
  // The server's defaults for every project, which the project user cannot read.
  const servers = path.join(dir, 'service-user', 'gusta', 'LEARNED.json')
  await mkdir(path.dirname(servers), { recursive: true })
  await writeFile(servers, JSON.stringify({ schemaVersion: 1, defaults: [{ id: 'g1', line: 'Every project line', at: '2026-01-01T00:00:00.000Z', conversations: 3 }], candidates: [] }))
  assert.deepEqual(handedDefaults({ [GLOBAL_DEFAULTS]: '["x"]' }), [])
  const session = { ...await handOverSettings(home), ...await handOverDefaults(), HOME: home, GUSTA_HYPER_PROJECT: 'p' }
  assert.equal(session[GLOBAL_DEFAULTS], '["Every project line"]')
  delete process.env.XDG_CONFIG_HOME
  Object.assign(process.env, session)
  const run = async (conversation, ...args) => {
    const out = []
    await learnedCLI([...args, '--target', root], { env: { ...session, GUSTA_HYPER_CONVERSATION: `00000000-0000-4000-8000-00000000000${conversation}` }, print: line => out.push(line) })
    return out.join('\n')
  }
  const id = /candidate · (\S+)/.exec(await run(1, 'note', '--line', 'Line'))[1]
  await assert.rejects(run(1, 'default', 'confirm', id, '--global'), /owner's press on the card or in the menu/)
  await assert.rejects(run(1, 'default', 'add', '--line', 'Line', '--global'), /owner's press/)
  await assert.rejects(run(1, 'default', 'add', '--line', 'Other', '--global'), /owner's press/)
  await assert.rejects(stat(own), { code: 'ENOENT' })
  assert.match(await run(1, 'default', 'list'), new RegExp(`^candidate · ${id} · Line · 1/3 conversations`))
  // A file in the project user's home is no store of the server: it is neither shown nor removed.
  await writeFile(own, JSON.stringify({ schemaVersion: 1, defaults: [{ id: 'own', line: 'Planted', at: '2026-01-01T00:00:00.000Z', conversations: 0 }], candidates: [] }))
  assert.doesNotMatch(await run(1, 'default', 'list'), /Planted/)
  await assert.rejects(run(1, 'default', 'remove', 'own', '--global'), /No default or candidate/)
  assert.match(await run(1, 'default', 'confirm', id), /^default · project · /)
  // The session carries the server's lines after the project's, to read only: it hands none on and writes none.
  const { preferencePrompt } = await import('../src/taste.mjs')
  for (const options of [{}, { interactive: true }, { defaultsOnly: true }]) {
    const text = await preferencePrompt(root, options)
    assert.deepEqual(JSON.parse(text.slice(text.indexOf('{"'))).defaults, ['Line', 'Every project line'])
    assert.doesNotMatch(text, /Planted/)
  }
  assert.deepEqual(await handOverDefaults(), {})
  await assert.rejects(run(1, 'default', 'remove', 'g1', '--global'), /No default or candidate/)
  await assert.rejects(run(1, 'default', 'add', '--line', 'Every project line', '--global'), /owner's press/)
  assert.equal(JSON.parse(await readFile(servers, 'utf8')).defaults.length, 1)
  process.env[GLOBAL_DEFAULTS] = JSON.stringify(['ok', 7, '', 'x'.repeat(LEARNED_LIMITS.line + 1), ...Array(20).fill('more')])
  assert.deepEqual(handedDefaults(), ['ok', ...Array(LEARNED_LIMITS.global - 1).fill('more')])
  process.env[GLOBAL_DEFAULTS] = '{'
  assert.deepEqual(handedDefaults(), [])
})

test('the CLI keeps the project file in the common Git directory and refuses a delegated run', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-learned-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'project'), second = path.join(dir, 'second')
  await mkdir(root)
  await execute('git', ['init', '-q', root])
  await git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(root, 'worktree', 'add', '-q', second)
  const run = async (target, env, ...args) => {
    const out = []
    await learnedCLI([...args, '--target', target], { env, print: line => out.push(line) })
    return out.join('\n')
  }
  const first = await run(root, { GUSTA_CONVERSATION: 'a' }, 'note', '--line', 'Line')
  const id = /candidate · (\S+) · 1\/3/.exec(first)[1]
  assert.match(await run(second, { GUSTA_CONVERSATION: 'b' }, 'note', '--repeat', id), /2\/3 conversations$/)
  const third = await run(second, { GUSTA_CONVERSATION: 'c' }, 'note', '--repeat', id)
  assert.match(third, /Ask the owner once/)
  assert.match(await run(root, {}, 'default', 'list'), /3\/3 conversations/)
  const common = path.join(root, '.git', 'gusta', 'v1', 'learned.json')
  assert.equal(JSON.parse(await readFile(common, 'utf8')).candidates[0].asked, 'c')
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.equal(await git(second, 'status', '--porcelain'), '')
  assert.deepEqual((await readdir(root)).sort(), ['.git'])
  await assert.rejects(run(root, {}, 'note', '--line', 'Other'), /no conversation id/)

  const room = { GUSTA_HYPER_PROJECT: 'p', GUSTA_HYPER_CONVERSATION: '00000000-0000-4000-8000-00000000000' }
  const other = /candidate · (\S+)/.exec(await run(root, { GUSTA_CONVERSATION: 'a' }, 'note', '--line', 'Room line'))[1]
  await run(root, { GUSTA_CONVERSATION: 'b' }, 'note', '--repeat', other)
  assert.match(await run(root, { ...room, GUSTA_HYPER_CONVERSATION: room.GUSTA_HYPER_CONVERSATION + '1' }, 'note', '--repeat', other), /room shows a card/)

  for (const args of [['note', '--line', 'x'], ['note', '--repeat', id], ['default', 'confirm', id], ['default', 'refuse', id], ['default', 'add', '--line', 'x'], ['default', 'remove', id], ['default', 'list']]) {
    await assert.rejects(run(root, { GUSTA_VIBE_UNIT: '1', GUSTA_CONVERSATION: 'a' }, ...args), /delegated run neither records nor asks/)
  }
  await assert.rejects(run(root, { GUSTA_ROLE: 'worker' }, 'default', 'list'), /delegated run/)
  await assert.rejects(run(root, {}, 'default', 'bogus'), /gusta taste note/)
})
