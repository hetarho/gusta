import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createChat } from '../src/chat.mjs'
import { embeddedChat } from '../src/embedded-chat.mjs'
import { coordinatorEffort, fitCoordinatorEffort } from '../src/orchestrator.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'
import { conversation as terminalChat } from '../src/tui-chat.mjs'
import { openConversation } from '../src/conversations.mjs'

const DONE = {
  claude: [{ type: 'result', subtype: 'success', session_id: 's1', result: 'ok' }],
  codex: [{ type: 'thread.started', thread_id: 's1' }, { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }, { type: 'turn.completed' }],
  agy: [{ event: 'init', init: {} }, { event: 'result', result: { conversation_id: 's1', status: 'SUCCESS', response: 'ok' } }],
}
const RESUME = { claude: ['--resume', 's1'], codex: ['resume', 's1'], agy: ['--conversation', 's1'] }
const EFFORT = {
  claude: effort => ['--effort', effort === 'ultra' ? 'max' : effort],
  codex: effort => ['-c', `model_reasoning_effort=${effort}`],
  agy: effort => ['--effort', effort === 'ultra' ? 'max' : effort],
}
const temporary = async t => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-effort-')))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}
// A coordinator whose tool process the test plays. Each start is { args, env }.
async function played(t, provider) {
  const root = await temporary(t), starts = []
  const spawn = (command, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
    starts.push({ args, env: options.env })
    child.stdin.resume()
    setImmediate(() => {
      for (const event of DONE[provider]) child.stdout.write(JSON.stringify(event) + '\n')
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  const env = { PATH: process.env.PATH, CLAUDE_CODE_EFFORT_LEVEL: 'low' }
  const coordinator = cliCoordinator({ root, provider, access: 'bypass', language: 'en', env, spawn, progress() {} })
  const history = []
  let last
  const chat = createChat({ root, provider, env, coordinator, conversation: { context: async () => ({ history, last }) } })
  return { coordinator, async turn(text) {
    const answer = await chat.turn(text, new AbortController().signal)
    history.push({ request: text, answer })
    last = chat.history.id
    return starts.at(-1)
  } }
}
// The arguments one effort adds: those of a turn with it that the same turn without it has not.
const added = (withEffort, plain) => withEffort.filter(arg => !plain.includes(arg))
const follows = (args, pair) => args.some((arg, index) => arg === pair[0] && args[index + 1] === pair[1])

for (const provider of ['claude', 'codex', 'agy']) {
  test(`${provider}: a coordinator turn starts at the effort it was given, also when it resumes, and without one as before`, async t => {
    const plain = await played(t, provider), first = await plain.turn('one'), resumed = await plain.turn('two')
    assert.ok(follows(resumed.args, RESUME[provider]))
    const chat = await played(t, provider)
    chat.coordinator.useEffort('ultra')
    const start = await chat.turn('one')
    assert.deepEqual(added(start.args, first.args), EFFORT[provider]('ultra'))
    assert.equal(start.env.CLAUDE_CODE_EFFORT_LEVEL, provider === 'claude' ? 'max' : 'low')
    // A value changed between two turns: the same native session goes on with it.
    chat.coordinator.useEffort('medium')
    const next = await chat.turn('two')
    assert.ok(follows(next.args, RESUME[provider]) && follows(next.args, EFFORT[provider]('medium')))
    assert.equal(next.args.length, resumed.args.length + 2)
    assert.equal(next.env.CLAUDE_CODE_EFFORT_LEVEL, provider === 'claude' ? 'medium' : 'low')
    // No value: the arguments and the environment of a turn that never had one.
    chat.coordinator.useEffort(null)
    const last = await chat.turn('three')
    assert.deepEqual([last.args.length, last.env.CLAUDE_CODE_EFFORT_LEVEL], [resumed.args.length, 'low'])
    assert.equal(first.env.CLAUDE_CODE_EFFORT_LEVEL, 'low')
  })
}

const lists = { tools: [{ tool: 'claude', models: [{ model: 'opus', efforts: ['low', 'medium', 'high'] }, { model: 'haiku', efforts: [] }] }] }
test('a coordinator effort is fitted to the model, left out with a warning when no model takes it and taken as set without a list', async () => {
  const fit = (model, effort, catalog = async () => lists) => fitCoordinatorEffort({ tool: 'claude', model, effort }, catalog)
  assert.deepEqual(await fit('opus', 'medium'), { effort: 'medium' })
  assert.deepEqual(await fit('opus', 'ultra'), { effort: 'high' })
  assert.deepEqual(await fit('haiku', 'high'), { effort: null })
  assert.deepEqual(await fit(undefined, 'high'), { effort: 'high' })
  const none = await fit(undefined, 'ultra')
  assert.equal(none.effort, null)
  assert.match(none.warning, /agents-efforts.*coordinator:ultra.*claude/)
  assert.deepEqual(await fit('opus', 'ultra', async () => { throw new Error('no tools') }), { effort: 'ultra' })
  assert.deepEqual(await fit('opus', 'ultra', async () => ({ tools: [] })), { effort: 'ultra' })
  let read = 0
  assert.deepEqual(await fit('opus', null, async () => { read++ }), { effort: null })
  assert.equal(read, 0, 'no effort reads no list')
})

test('the lobby reads the coordinator effort from the global settings and a project chat from its project', async () => {
  const text = effort => `# SETTINGS\n- agents-efforts: ${effort}\n`
  const seen = []
  const deps = {
    shared: async () => text('coordinator:low,worker:high'),
    project: async ({ root }) => { seen.push(root); return { settings: [{ key: 'agents-efforts', value: 'reviewer:max,coordinator:xhigh' }] } },
  }
  assert.equal(await coordinatorEffort({ root: '/p', global: true }, deps), 'low')
  assert.deepEqual(seen, [])
  assert.equal(await coordinatorEffort({ root: '/p' }, deps), 'xhigh')
  assert.deepEqual(seen, ['/p'])
  assert.equal(await coordinatorEffort({ root: '/p' }, { project: async () => ({ settings: [{ key: 'agents-efforts', value: 'worker:high' }] }) }), null)
  assert.equal(await coordinatorEffort({ root: '/p', global: true }, { shared: async () => null }), null)
  assert.equal(await coordinatorEffort({ root: '/p' }, { project: async () => { throw new Error('invalid settings') } }), null)
})

// A chat on a fake claude that records the arguments and the effort variable of each start.
async function chatOn(t, options = {}) {
  const base = await temporary(t), root = path.join(base, 'project'), bin = path.join(base, 'bin'), log = path.join(base, 'starts')
  await mkdir(root)
  await mkdir(bin)
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(log + '-cwd')}, process.cwd() + '\\n')
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, level: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? null }) + '\\n')
console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's1', result: 'ok' }))
`, { mode: 0o755 })
  const { CLAUDE_CODE_EFFORT_LEVEL, ...outer } = process.env
  const env = { ...outer, PATH: bin + path.delimiter + process.env.PATH }
  const notices = []
  const chat = embeddedChat({ root, env, orchestrator: 'claude', limitsDirectory: path.join(base, 'limits'), notify: text => notices.push(text), modelCatalog: async () => lists, ...options })
  return { base, root, env, notices, chat, places: async () => [...new Set((await readFile(log + '-cwd', 'utf8')).trim().split('\n'))], async turn() {
    await chat.turn('Go', new AbortController().signal)
    const { args, level } = JSON.parse((await readFile(log, 'utf8')).trim().split('\n').at(-1))
    return [args.includes('--effort') ? args[args.indexOf('--effort') + 1] : null, level, args.includes('--resume')]
  } }
}

test('a chat asks for the coordinator effort as each turn starts and the next turn of the same conversation runs at it', async t => {
  let effort = null, asked = 0, read = 0
  const chat = await chatOn(t, { model: 'opus', effortChoice: async () => { asked++; return effort }, modelCatalog: async () => { read++; return lists } })
  assert.deepEqual(await chat.turn(), [null, null, false])
  assert.equal(read, 0, 'no effort reads no model list')
  effort = 'medium'
  assert.deepEqual(await chat.turn(), ['medium', 'medium', true])
  // Opus lists no ultra here: its highest one below.
  effort = 'ultra'
  assert.deepEqual(await chat.turn(), ['high', 'high', true])
  effort = null
  assert.deepEqual(await chat.turn(), [null, null, true])
  assert.deepEqual([asked, read, chat.notices], [4, 1, []])
})

test('an effort no model of the tool takes is left out with one warning to the owner, and a failing reader never fails the turn', async t => {
  const own = await chatOn(t, { effortChoice: async () => 'ultra' })
  assert.deepEqual(await own.turn(), [null, null, false])
  assert.deepEqual(await own.turn(), [null, null, true])
  assert.equal(own.notices.length, 1)
  assert.match(own.notices[0], /coordinator:ultra/)
  const failing = await chatOn(t, { effortChoice: async () => { throw new Error('unreadable') } })
  assert.deepEqual(await failing.turn(), [null, null, false])
  const unread = await chatOn(t, { model: 'opus', effortChoice: async () => 'ultra', modelCatalog: async () => { throw new Error('no tools') } })
  assert.deepEqual(await unread.turn(), ['max', 'max', false])
})

test('without a reader handed in, the lobby chat takes the global value and a room, editor or terminal chat its project\'s', async t => {
  const config = await temporary(t), previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  t.after(() => previous === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = previous)
  await vibeSettings({ global: true, set: ['agents-efforts=coordinator:low'] })
  const lobby = await chatOn(t, { lobby: true })
  const project = await chatOn(t)
  await vibeSettings({ targetRoot: lobby.root, set: ['agents-efforts=coordinator:high'] })
  await vibeSettings({ targetRoot: project.root, set: ['agents-efforts=coordinator:medium'] })
  assert.deepEqual(await lobby.turn(), ['low', 'low', false])
  assert.deepEqual(await project.turn(), ['medium', 'medium', false])
  await vibeSettings({ targetRoot: project.root, set: ['agents-efforts=reviewer:high'] })
  assert.deepEqual(await project.turn(), [null, null, true])
})

test('a room under a launcher reads the model lists outside the project, never in its folder (ARCH-18)', async t => {
  const config = await temporary(t), previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  t.after(() => previous === undefined ? delete process.env.XDG_CONFIG_HOME : process.env.XDG_CONFIG_HOME = previous)
  const outside = await temporary(t)
  const launcher = { outside, signedIn: async () => true, preferences: async () => null, prepare: async () => { throw new Error('no process in this test') } }
  const room = await chatOn(t, { launcher, modelCatalog: undefined, effortChoice: async () => 'high' })
  await assert.rejects(room.chat.turn('Go', new AbortController().signal), /no process/)
  assert.deepEqual(await room.places(), [outside])
  // Without a launcher the chat is the owner's own, in the project.
  const own = await chatOn(t, { modelCatalog: undefined, effortChoice: async () => 'high' })
  await own.turn()
  assert.deepEqual(await own.places(), [own.root])
})

test('the terminal chat shows the owner the warning of an effort that is left out', async t => {
  const { root, env } = await chatOn(t)
  await vibeSettings({ targetRoot: root, set: ['agents-efforts=coordinator:ultra'] })
  const thread = await openConversation(root, 'new')
  const page = terminalChat({ t: english => english, language: 'en', redraw() {} },
    { root, orchestrator: 'claude', env, thread, snapshot: await thread.snapshot(), controls: { rows: () => [] }, modelCatalog: async () => lists })
  await page.submit('Go')
  assert.match(page.content, /ok/)
  assert.match(page.message, /coordinator:ultra/)
  await page.submit('Again')
  assert.ok(!page.message, 'told once')
})
