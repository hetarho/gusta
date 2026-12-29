import assert from 'node:assert/strict'
import test from 'node:test'
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './helpers/work-fixture.mjs'
import { fixture as vibeFixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { randomUUID } from 'node:crypto'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { mergeIntegration } from '../src/integration-run.mjs'
import { fakeAgy } from './helpers/agy-fixture.mjs'
import { settingInstruction, watchTurn, turnReporter, delegatedReporter, checkProgress, reportYammy, reportWorkRun, reportIntegrated } from '../src/chat-progress.mjs'
import { projectLauncher } from '../src/host-launch.mjs'
import { turnProgress } from '../src/chat-frames.mjs'
import { vibeTurnPlan } from '../src/turn-plan.mjs'
import { editorChat } from '../src/editor-chat.mjs'
import { runVibeCheck } from '../src/vibe-check.mjs'
import { runCheckCommand } from '../src/workspace-prepare.mjs'
import { startWork } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'

async function watch(t, root) {
  const events = [], controller = new AbortController()
  const tracker = await watchTurn({ root, env: { OPENAI_API_KEY: 'test-private-credential-123' },
    signal: controller.signal, notify: event => events.push(event), interval: 60000 })
  t.after(() => tracker.close())
  const file = path.join(tracker.directory, 'turn-plan.json')
  return { ...tracker, file, events, controller, env: { GUSTA_CHAT_PROGRESS: tracker.directory } }
}

test('file plans are bounded, validated, deduplicated and isolated even in the same project', async t => {
  const { root } = await fixture(t)
  const a = await watch(t, root), b = await watch(t, root)
  const plan = { steps: ['범위 확인', '테스트'], tasks: [[], []], finished: [1], integrated: [] }
  const shown = { steps: plan.steps, completed: 1, tasks: [0, 0], done: 0 }
  const update = async value => { await writeFile(a.file, value); await a.refresh() }
  await update(JSON.stringify({ ...plan, log: 'private' }))
  await update(JSON.stringify(plan))
  await b.refresh()
  assert.deepEqual(b.events, [])
  await update('{"steps":')
  await update(' '.repeat(8193) + JSON.stringify({ ...plan, finished: [1, 2] }))
  for (const invalid of [{ finished: [0] }, { finished: [3] }, { tasks: [[]] }, { tasks: [['private'], []] }, { integrated: ['x'] }, { steps: [] },
    { steps: ['a'.repeat(101)] }, { steps: ['test-private-credential-123'] }, { steps: ['bad\u202e'] }]) {
    await update(JSON.stringify({ ...plan, ...invalid }))
  }
  await unlink(a.file)
  await writeFile(b.file, JSON.stringify({ ...plan, finished: [] }))
  await symlink(b.file, a.file)
  await a.refresh()
  assert.deepEqual(a.events, [{ plan: shown, work: null, check: null, setting: null, delegated: [] }])
  a.controller.abort()
  await unlink(a.file)
  await update(JSON.stringify({ ...plan, finished: [1, 2] }))
  assert.equal(a.events.length, 1)
  await a.close()
  await assert.rejects(access(a.directory), { code: 'ENOENT' })
  assert.equal(turnReporter('work', a.env), undefined)
})

test('a turn of the project user gets the folder for itself, and it is gone when the turn ends', { skip: process.platform === 'win32' }, async t => {
  const { root } = await fixture(t), commands = []
  // Both users are this account here, so only the mode of the hand-over takes effect.
  const users = {
    admin: async argv => { commands.push(argv); await chmod(argv.at(-1), 0o2770); return { code: 0 } },
    as: async argv => { commands.push(argv); await rm(argv.at(-1), { recursive: true }); return { code: 0 } },
  }
  const events = [], options = { root, env: {}, signal: new AbortController().signal, notify: event => events.push(event), interval: 60000 }
  const tracker = await watchTurn({ ...options, launcher: projectLauncher({ users, env: {} }) })
  const env = { GUSTA_CHAT_PROGRESS: tracker.directory }
  const reporter = turnReporter('work', env)
  await reportYammy('run01', env)
  for (const name of await readdir(tracker.directory)) assert.equal((await stat(path.join(tracker.directory, name))).mode & 0o777, 0o640, name)
  await tracker.refresh()
  assert.equal(events[0].yammy.tag, 'run01')
  reporter.close()
  await tracker.close()
  assert.deepEqual(commands, [['install', '-d', '-m', '2770', '-o', 'gusta-work', '-g', 'gusta', tracker.directory], ['rm', '-rf', '--', tracker.directory]])
  await assert.rejects(access(tracker.directory), { code: 'ENOENT' })

  commands.length = 0
  users.admin = async argv => { commands.push(argv); return { code: 1, stderr: 'refused' } }
  users.as = async () => ({ code: 1 })
  await assert.rejects(watchTurn({ ...options, launcher: projectLauncher({ users, env: {} }) }), /install failed: refused/)
  await assert.rejects(access(commands[0].at(-1)), { code: 'ENOENT' })
})

// Turns of server conversations in a temporary folder of their own.
async function turns(t) {
  const { root, temporary } = await fixture(t), previous = process.env.TMPDIR
  const folder = process.env.TMPDIR = await mkdtemp(path.join(temporary, 'tmp-'))
  t.after(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous })
  return { root, folder, names: async () => (await readdir(folder)).sort(), async open(conversation, options) {
    const events = []
    const tracker = await watchTurn({ root, env: { OPENAI_API_KEY: 'test-private-credential-123' }, signal: new AbortController().signal, notify: event => events.push(event), interval: 60000, conversation, ...options })
    t.after(() => tracker.close())
    return { ...tracker, events, env: { GUSTA_CHAT_PROGRESS: tracker.directory } }
  } }
}
const posix = { skip: process.platform === 'win32' }

test('the turn that goes on takes the folder of the cut one over, with all it holds (WEB-9)', posix, async t => {
  const { root, names, open } = await turns(t)
  const cut = await open('c-1')
  assert.match(path.basename(cut.directory), /^gusta-turn-c-1-[A-Za-z0-9]{6}$/)
  await vibeTurnPlan({ step: ['Look', 'Build=T001,T002', 'Report'], targetRoot: root }, cut.env)
  await vibeTurnPlan({ finish: '1' }, cut.env)
  const loop = delegatedReporter('loop', cut.env)
  loop.tell('T001', 'integration', ['T001', 'T002'])
  await reportIntegrated('T001', cut.env)
  await reportYammy('run01', cut.env)
  await cut.close({ keep: true })

  const next = await open('c-1', { takeOver: true })
  assert.equal(next.directory, cut.directory)
  await next.refresh()
  const plan = { steps: ['Look', 'Build', 'Report'], completed: 1, tasks: [0, 2, 0], done: 1 }
  assert.deepEqual(next.events, [{ plan, work: null, check: null, setting: null, delegated: [{ task: 'T001', phase: 'integration', completed: 0, total: 2 }], yammy: { tag: 'run01', works: [] } }])
  // The command that was running before the cut goes on writing.
  loop.finish('T001')
  loop.tell('T002', 'review')
  await reportIntegrated('T002', cut.env)
  await next.refresh()
  assert.deepEqual(next.events.at(-1).delegated, [{ task: 'T002', phase: 'review', completed: 1, total: 2 }])
  assert.deepEqual(next.events.at(-1).plan, { ...plan, completed: 2, done: 0 })
  // It ends by itself.
  await next.close()
  assert.deepEqual(await names(), [])
  // The place that is gone is not made again.
  loop.tell('T002', 'integration')
  await reportIntegrated('T003', cut.env)
  const last = await open('c-1', { takeOver: true })
  assert.notEqual(last.directory, cut.directory)
  await last.refresh()
  assert.deepEqual(last.events, [])
  assert.deepEqual(await names(), [path.basename(last.directory)])
})

test('only a turn that goes on takes a folder over, the newest, and each turn removes the others of its conversation alone', posix, async t => {
  const { folder, names, open } = await turns(t)
  const left = async (name, mode = 0o700) => { await mkdir(path.join(folder, name)); await chmod(path.join(folder, name), mode); return name }
  const old = await left('gusta-turn-c1-aaaaaa')
  await utimes(path.join(folder, old), 1, 1)
  const newest = await left('gusta-turn-c1-bbbbbb')
  // Another conversation, one whose ID begins alike, a turn without a conversation, an open folder, a file and a link.
  const others = [await left('gusta-turn-c2-aaaaaa'), await left('gusta-turn-c1-x-aaaaaa'), await left('gusta-turn-aaaaaa'), await left('gusta-turn-c1-opened', 0o707)]
  await writeFile(path.join(folder, 'gusta-turn-c1-afile1'), '')
  await symlink(path.join(folder, others[0]), path.join(folder, 'gusta-turn-c1-alink1'))
  others.push('gusta-turn-c1-afile1', 'gusta-turn-c1-alink1')
  const taken = await open('c1', { takeOver: true })
  assert.equal(path.basename(taken.directory), newest)
  assert.deepEqual(await names(), [...others, newest].sort())
  await taken.close({ keep: true })
  // An ordinary turn: an empty folder, and the one that was left is gone.
  const plain = await open('c1')
  assert.deepEqual(await names(), [...others, path.basename(plain.directory)].sort())
  assert.deepEqual(await readdir(plain.directory), [])
  await plain.close({ keep: true })
  // A folder of another user is neither taken over nor removed.
  const foreign = t.mock.method(process, 'getuid', () => 4242)
  const fresh = await open('c1', { takeOver: true })
  assert.notEqual(fresh.directory, plain.directory)
  assert.ok((await names()).includes(path.basename(plain.directory)))
  foreign.mock.restore()
  await fresh.close()
  // Inside a turn the ID is that turn's, whose folder is in use. An ID that is no name part counts as none.
  for (const [id, options] of [['c1', { env: { GUSTA_CHAT_PROGRESS: plain.directory } }], ['../c1', {}], ['a'.repeat(81), {}], [undefined, {}]]) {
    const none = await open(id, { takeOver: true, ...options })
    assert.match(path.basename(none.directory), /^gusta-turn-[A-Za-z0-9]{6}$/)
    await none.close({ keep: true })
    await assert.rejects(access(none.directory), { code: 'ENOENT' }, 'no later turn could find it')
  }
  assert.ok((await names()).includes(path.basename(plain.directory)))
})

test('under a launcher the folder taken over keeps what it was given, and plan titles still pass the guard', posix, async t => {
  const { open } = await turns(t), commands = []
  const users = {
    project: { uid: process.getuid() },
    admin: async argv => { commands.push(argv[0]); await chmod(argv.at(-1), 0o2770); return { code: 0 } },
    as: async argv => { commands.push(argv[0]); await rm(argv.at(-1), { recursive: true, force: true }); return { code: 0 } },
  }
  const launcher = projectLauncher({ users, env: {} })
  const cut = await open('c1', { launcher }), before = await stat(cut.directory)
  const plan = { steps: ['Look', 'test-private-credential-123'], tasks: [[], []], finished: [], integrated: [] }
  await writeFile(path.join(cut.directory, 'turn-plan.json'), JSON.stringify(plan))
  await cut.close({ keep: true })
  const next = await open('c1', { launcher, takeOver: true }), after = await stat(next.directory)
  assert.equal(next.directory, cut.directory)
  assert.deepEqual([after.uid, after.gid, after.mode], [before.uid, before.gid, before.mode])
  assert.deepEqual(commands, ['install'], 'handed over once')
  await next.refresh()
  assert.deepEqual(next.events, [])
  await writeFile(path.join(cut.directory, 'turn-plan.json'), JSON.stringify({ ...plan, steps: ['Look', 'Build'] }))
  await next.refresh()
  assert.deepEqual(next.events.at(-1).plan.steps, ['Look', 'Build'])
  await next.close({ keep: true })
  // One that the server had not handed over yet is closed to the project user: it is removed.
  const other = await open('c1', { launcher: { give: launcher.give, take: launcher.take, projectUid: 4242 }, takeOver: true })
  assert.notEqual(other.directory, cut.directory)
  await assert.rejects(access(cut.directory), { code: 'ENOENT' })
})

test('an entry whose process has ended is not shown, and no process ID reaches the snapshot', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const module = JSON.stringify(new URL('../src/chat-progress.mjs', import.meta.url).href)
  // Killed work: it leaves its entries.
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `import { turnReporter } from ${module}
turnReporter('loop').update({ task: 'T001', phase: 'review', completed: 0, total: 1 })
turnReporter('work').update({ total: 1, completed: 0, running: 1, review: 0, blocked: 0, delegated: [{ task: 'T002', phase: 'review', completed: 0, total: 1 }] })
turnReporter('check').update({ tier: 'task', index: 1, total: 1, bytes: 0, elapsed: 5, quiet: 0 })
process.exit(0)`], { env: { ...process.env, ...tracker.env } })
  assert.equal((await readdir(tracker.directory)).length, 3)
  await tracker.refresh()
  assert.deepEqual(tracker.events, [])
  // One that runs and one of an earlier version.
  const running = turnReporter('loop', tracker.env)
  running.update({ task: 'T003', phase: 'review', completed: 0, total: 1 })
  const file = async (data) => writeFile(path.join(tracker.directory, `loop-${randomUUID()}.json`), JSON.stringify({ phase: 'review', completed: 0, total: 1, ...data }))
  await file({ task: 'T004' })
  await tracker.refresh()
  assert.deepEqual(tracker.events.at(-1).delegated, ['T003', 'T004'].map(task => ({ task, phase: 'review', completed: 0, total: 1 })))
  assert.doesNotMatch(JSON.stringify(tracker.events), /pid|space|born/)
  running.close()
})

const sandbox = ['--user', '--pid', '--fork', '--kill-child']
const sandboxes = process.platform === 'linux' && spawnSync('unshare', [...sandbox, 'true']).status === 0

test('work in a sandbox that counts its processes by itself is shown while it runs and not after', { skip: !sandboxes && 'no PID namespace can be made here' }, async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const module = JSON.stringify(new URL('../src/chat-progress.mjs', import.meta.url).href)
  const start = async task => {
    const child = spawn('unshare', [...sandbox, process.execPath, '--input-type=module', '--eval', `import { turnReporter } from ${module}
turnReporter('loop').update({ task: '${task}', phase: 'review', completed: 0, total: 1 })
console.log('written')
setInterval(() => {}, 1000)`], { env: { ...process.env, ...tracker.env }, stdio: ['ignore', 'pipe', 'inherit'] })
    t.after(() => child.kill('SIGKILL'))
    await once(child.stdout, 'data')
    return child
  }
  const first = await start('T001')
  await start('T002')
  const written = await Promise.all((await readdir(tracker.directory)).map(async name => JSON.parse(await readFile(path.join(tracker.directory, name), 'utf8'))))
  assert.deepEqual(written.map(entry => entry.pid), [1, 1], 'both have the same number inside')
  const shown = () => tracker.events.at(-1).delegated.map(entry => entry.task)
  await tracker.refresh()
  assert.deepEqual(shown(), ['T001', 'T002'])
  first.kill('SIGKILL')
  // The system ends the process inside a moment later.
  for (const until = Date.now() + 10_000; shown().length > 1 && Date.now() < until;) {
    await wait(20)
    await tracker.refresh()
  }
  assert.deepEqual(shown(), ['T002'])
  assert.equal((await readdir(tracker.directory)).length, 2, 'it left its entry')
})

test('the setting instruction suggests a different policy or a wider scope and leaves changes to the user', () => {
  assert.match(settingInstruction, /a different `agents` policy or a wider `yammy-level`/)
  assert.match(settingInstruction, /"value":"<policy text or level>"/)
  assert.match(settingInstruction, /Change a setting only when the user asks\./)
  assert.doesNotMatch(settingInstruction, /Never change settings/)
})

test('a setting suggestion reaches the snapshot only when its key, value and reason are valid', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const file = path.join(tracker.directory, 'setting.json')
  const show = async text => {
    await writeFile(file, text)
    await tracker.refresh()
    return tracker.events.at(-1).setting
  }
  const level = { key: 'yammy-level', value: 'ux', why: '사용자 흐름을 바꾸는 요청입니다' }
  const plan = { steps: ['Inspect'], completed: 0, tasks: [0], done: 0 }
  await writeFile(tracker.file, JSON.stringify({ steps: ['Inspect'], tasks: [[]], finished: [], integrated: [] }))
  assert.deepEqual(await show(JSON.stringify({ key: 'agents', value: 'claude, codex', why: ' No tools are set ', log: 'private' })),
    { key: 'agents', value: 'claude,codex', why: 'No tools are set' })
  const invalid = [{ key: 'land' }, { key: 'constructor' }, { value: 'everything' }, { value: ['ux'] }, { key: 'agents', value: '?' },
    { key: 'agents', value: '' }, { key: 'agents', value: 'one\ntwo' }, { key: 'agents', value: 'x'.repeat(601) },
    { key: 'agents', value: 'Use test-private-credential-123' }, { why: ' ' },
    { why: 'a'.repeat(161) }, { why: 'two\nlines' }, { why: 'bad\u202e' }, { why: undefined }, { why: 'test-private-credential-123' }]
    .map(change => JSON.stringify({ ...level, ...change }))
  for (const text of [...invalid, '{"key":', 'null', ' '.repeat(8193) + JSON.stringify(level)]) {
    // A valid suggestion first, so each rejection has to clear it.
    assert.deepEqual(await show(JSON.stringify(level)), level)
    assert.equal(await show(text), null, text.slice(0, 80))
  }
  assert.deepEqual(await show(JSON.stringify(level)), level)
  const target = path.join(tracker.directory, 'other.json')
  await writeFile(target, JSON.stringify(level))
  await unlink(file)
  await symlink(target, file)
  await tracker.refresh()
  assert.deepEqual(tracker.events.at(-1), { plan, work: null, check: null, setting: null, delegated: [] })
})

test('a snapshot names the Yammy run and work runs of its turn only from valid files', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const write = async (name, text) => {
    await writeFile(path.join(tracker.directory, name), text)
    await tracker.refresh()
    return tracker.events.at(-1)?.yammy
  }
  const json = value => JSON.stringify(value)
  // Work runs alone do not make a Yammy run.
  assert.equal(await write('runs.json', json({ works: ['alone'] })), undefined)
  for (const text of [json({ tag: 'a' }), json({ tag: 'toolongtag' }), json({ tag: '../x' }), json({ tag: 7 }), '{"tag":', 'null', ' '.repeat(8193) + json({ tag: 'ab12cd34' })]) {
    assert.equal(await write('yammy.json', text), undefined, text.slice(0, 80))
  }
  await unlink(path.join(tracker.directory, 'runs.json'))
  assert.deepEqual(await write('yammy.json', json({ tag: 'ab12cd34', root: '/private', log: 'private' })), { tag: 'ab12cd34', works: [] })
  assert.deepEqual(await write('runs.json', json({ works: ['one', 'two', 'one'], args: 'private' })), { tag: 'ab12cd34', works: ['one', 'two'] })
  // Invalid data leaves the last report in place.
  for (const works of [['One'], ['/tmp/x'], ['a'.repeat(61)], [7], 'one', Array.from({ length: 21 }, (_, i) => 'w' + i), ['test-private-credential-123']]) {
    assert.deepEqual(await write('runs.json', json({ works })), { tag: 'ab12cd34', works: ['one', 'two'] }, json(works))
  }
  assert.doesNotMatch(json(tracker.events), /private/)
})

test('the CLI keeps at most the newest 20 work names of a turn without repeats', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  await reportYammy('ab12', tracker.env)
  for (let i = 0; i < 22; i++) await reportWorkRun('w' + i, tracker.env)
  await reportWorkRun('w5', tracker.env)
  await reportWorkRun('Not a name', tracker.env)
  await tracker.refresh()
  const { tag, works } = tracker.events.at(-1).yammy
  assert.equal(tag, 'ab12')
  assert.equal(works.length, 20)
  assert.deepEqual([works[0], works.at(-1), works.filter(work => work === 'w5').length], ['w2', 'w5', 1])
  // A name already taken by a link is replaced, never written through.
  const target = path.join(root, 'kept.txt'), file = path.join(tracker.directory, 'yammy.json')
  await writeFile(target, 'kept')
  await unlink(file)
  await symlink(target, file)
  await reportYammy('cd34', tracker.env)
  assert.equal(await readFile(target, 'utf8'), 'kept')
  await tracker.refresh()
  assert.equal(tracker.events.at(-1).yammy.tag, 'cd34')
  await tracker.close()
  await reportYammy('ab12', tracker.env)
  await assert.rejects(access(tracker.directory), { code: 'ENOENT' })
})

test('the wire projection drops invalid counts and unrelated data', () => {
  const work = { total: 3, completed: 1, running: 1, review: 1, blocked: 0 }
  const check = { tier: 'batch', index: 2, total: 4, bytes: 12, elapsed: 1000, quiet: 20 }
  assert.deepEqual(turnProgress({ work: { ...work, command: 'private' }, check: { ...check, log: 'private' } }), { work, check, plan: null, setting: null, delegated: [] })
  assert.deepEqual(turnProgress({ work: { ...work, total: 1 }, check: { ...check, tier: 'private' } }), turnProgress())
})

test('a coordinator can update the view from a file before its first answer, with no extra model request', async t => {
  const { root, temporary } = await fixture(t)
  const output = path.join(temporary, 'folders')
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const { env, calls } = await fakeAgy(temporary, `
const dir = process.env.GUSTA_CHAT_PROGRESS
if (!dir) reply('read-only')
else {
  fs.appendFileSync(${JSON.stringify(output)}, dir + '\\n')
  const file = require('path').join(dir, 'turn-plan.json')
  const plan = (...args) => require('child_process').execFileSync(process.execPath, [${JSON.stringify(cli)}, 'vibe', 'turn-plan', ...args], { env: { ...process.env, GUSTA_CHAT_TASK: '' } })
  plan('--step', 'Inspect', '--step', 'Verify')
  const timer = setInterval(() => {
    if (fs.existsSync(file + '.seen')) {
      clearInterval(timer)
      plan('--finish', '1')
      reply('done')
    }
  }, 50)
  setTimeout(() => process.exit(1), 15000).unref()
}`)
  const events = []
  const setup = { targetRoot: root, env, provider: 'agy', conversation: 'new', emit: event => events.push(event) }
  const session = await editorChat({ ...setup, access: 'acceptEdits' })
  t.after(() => session.dispose())
  const turn = session.receive({ type: 'send', text: 'test' })
  for (let i = 0; !events.some(e => e.type === 'plan') && i < 200; i++) await wait(50)
  assert.equal(events.at(-1).snapshot.plan.completed, 0)
  const folder = (await readFile(output, 'utf8')).trim()
  await writeFile(path.join(folder, 'turn-plan.json.seen'), '')
  await turn
  assert.equal(events.at(-1).text, 'done')
  assert.equal(events.findLast(e => e.type === 'plan').snapshot.plan.completed, 1)
  assert.equal(JSON.stringify(events).includes(folder), false)
  await assert.rejects(access(folder), { code: 'ENOENT' })
  const requests = await calls()
  assert.equal(requests.length, 1)
  assert.match(requests[0].prompt, /node ".*gusta\.mjs" vibe turn-plan --step/)
  assert.doesNotMatch(requests[0].prompt, /plan\.json/)
  assert.match(requests[0].prompt, /GUSTA_CHAT_PROGRESS\/setting.json/)
  const readOnly = await editorChat({ ...setup, access: 'plan' })
  t.after(() => readOnly.dispose())
  await readOnly.receive({ type: 'send', text: 'test' })
  assert.equal(events.at(-1).text, 'read-only')
  assert.doesNotMatch((await calls()).at(-1).prompt, /GUSTA_CHAT_PROGRESS|turn-plan/)
})

async function until(tracker, predicate) {
  for (let i = 0; i < 250; i++) {
    await tracker.refresh()
    const snapshot = tracker.events.at(-1)
    if (snapshot && predicate(snapshot)) return snapshot
    await wait(30)
  }
  assert.fail('Missing progress. Last snapshot ' + JSON.stringify(tracker.events.at(-1)))
}

test('both verification paths report live output size without forwarding command text or changing the result', async t => {
  const { root, temporary } = await fixture(t)
  const tracker = await watch(t, root)
  const release = path.join(temporary, 'finish')
  const env = { ...process.env, ...tracker.env, GUSTA_TIER: 'unit', RELEASE: release }
  const command = `node -e "if(process.env.GUSTA_CHAT_PROGRESS)process.exit(3);process.stdout.write('private');const timer=setInterval(()=>{if(require('fs').existsSync(process.env.RELEASE))clearInterval(timer)},30);setTimeout(()=>process.exit(1),12000).unref()"`
  for (const batch of [true, false]) {
    const running = batch ? runVibeCheck({ targetRoot: root, tier: 'task', diffBase: 'HEAD', env, noCache: true }, command)
      : runCheckCommand(command, { cwd: root, env, index: 2, total: 3 })
    const { check } = await until(tracker, s => s.check?.bytes === 7)
    assert.equal(check.tier, batch ? 'task' : 'unit')
    assert.equal(check.index, batch ? 1 : 2)
    assert.equal(check.total, batch ? 1 : 3)
    assert.doesNotMatch(JSON.stringify(tracker.events), /private|RELEASE|node -e/)
    await writeFile(release, '')
    const result = await running
    assert.ok(batch ? result.ok : result.stdout === 'private')
    await tracker.refresh()
    assert.equal(tracker.events.at(-1).check, null)
    await unlink(release)
  }
  await tracker.close()
  assert.equal((await runCheckCommand('node -e "process.stdout.write(\'ok\')"', { cwd: root, env })).stdout, 'ok')
})

test('a running work group reports only its selected task counts and clears them on stop', async t => {
  const setup = await fixture(t)
  const tracker = await watch(t, setup.root)
  const adapter = path.join(setup.temporary, 'adapter.json')
  await writeFile(adapter, JSON.stringify({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], timeoutMs: 12000, maxDispatches: 1 }))
  const group = await startWork({ ...setup, name: 'sample', tasks: 'T001', workers: 1 })
  const stop = new AbortController()
  const running = runWork({ ...setup, work: group.id, adapter, verify: ['node --version'], env: { ...process.env, ...tracker.env }, stopSignal: stop.signal })
  try {
    const { work, delegated } = await until(tracker, s => s.work?.running === 1)
    assert.deepEqual(work, { total: 1, completed: 0, running: 1, review: 0, blocked: 0 })
    // Beside the totals, the task and phase of each running attempt.
    assert.deepEqual(delegated, [{ task: 'T001', phase: 'implementation', completed: 0, total: 1 }])
  } finally { stop.abort(); await running }
  await tracker.refresh()
  assert.equal(tracker.events.at(-1).work, null)
  assert.deepEqual(tracker.events.at(-1).delegated, [])
})

test('a snapshot lists the running tasks of delegated work and drops entries that do not fit', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const first = delegatedReporter('loop', tracker.env), second = delegatedReporter('loop', tracker.env)
  first.finish('T009')
  first.tell('T010', 'review', ['T010', 'T011'])
  second.tell('T002', 'implementation', ['T002'])
  await tracker.refresh()
  assert.deepEqual(tracker.events.at(-1).delegated, [
    { task: 'T002', phase: 'implementation', completed: 0, total: 1 },
    { task: 'T010', phase: 'review', completed: 1, total: 3 }])
  // No running task writes nothing, and a closed reporter takes its entry with it.
  second.tell(null, 'verification')
  second.close()
  first.tell('T011', 'verification')
  await tracker.refresh()
  assert.deepEqual(tracker.events.at(-1).delegated, [{ task: 'T011', phase: 'verification', completed: 1, total: 3 }])
  first.close()
  assert.deepEqual((await readdir(tracker.directory)).filter(name => name.startsWith('loop-')), [])

  const entry = { task: 'T001', phase: 'integration', completed: 1, total: 2 }
  const kept = list => turnProgress({ delegated: list }).delegated
  assert.deepEqual(kept([{ ...entry, log: 'private' }]), [entry])
  for (const bad of [{ task: 'private' }, { task: 'T1' }, { task: 7 }, { phase: 'unit' }, { phase: 'private' }, { completed: 3 }, { completed: -1 }, { total: 0 }, { total: 1.5 }, { completed: '1' }]) {
    assert.deepEqual(kept([{ ...entry, ...bad }]), [], JSON.stringify(bad))
  }
  assert.deepEqual(kept([entry, { ...entry, phase: 'review' }, null, 'T001']), [entry])
  assert.deepEqual(kept('T001'), [])
  // A held secret never reaches the snapshot through a reporter's file.
  const leak = turnReporter('loop', tracker.env)
  leak.update({ ...entry, phase: 'test-private-credential-123' })
  await tracker.refresh()
  assert.doesNotMatch(JSON.stringify(tracker.events), /private-credential/)
  leak.close()
})

test('a check of a delegated session names its task, and a check of the coordinator has none', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const own = checkProgress({ ...tracker.env, GUSTA_TIER: 'task' })
  await tracker.refresh()
  assert.deepEqual(Object.keys(tracker.events.at(-1).check), ['tier', 'index', 'total', 'bytes', 'elapsed', 'quiet'])
  own.close()
  const delegated = checkProgress({ ...tracker.env, GUSTA_TIER: 'task', GUSTA_CHAT_TASK: 'T004' })
  await tracker.refresh()
  assert.equal(tracker.events.at(-1).check.task, 'T004')
  delegated.close()
  const invalid = checkProgress({ ...tracker.env, GUSTA_TIER: 'task', GUSTA_CHAT_TASK: 'private text' })
  await tracker.refresh()
  assert.equal('task' in tracker.events.at(-1).check, false)
  invalid.close()
  assert.deepEqual(turnProgress({ check: { tier: 'task', index: 1, total: 1, bytes: 0, elapsed: 5, quiet: 0, task: 'T004', log: 'x' } }).check,
    { tier: 'task', index: 1, total: 1, bytes: 0, elapsed: 5, quiet: 0, task: 'T004' })
})

test('a loop or work run below a delegated session tells the turn nothing', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const env = { ...tracker.env, GUSTA_CHAT_TASK: 'T004' }
  const loop = delegatedReporter('loop', env)
  loop.tell('T001', 'implementation', ['T001', 'T002'])
  assert.equal(turnReporter('work', env), undefined)
  await reportIntegrated('T001', env)
  await reportWorkRun('sample', env)
  await reportYammy('run01', env)
  assert.deepEqual(await readdir(tracker.directory), [])
  loop.close()
  // Its checks still do.
  const check = checkProgress({ ...env, GUSTA_TIER: 'task' })
  await tracker.refresh()
  assert.equal(tracker.events.at(-1).check.task, 'T004')
  check.close()
})

// Every ID the turn's kept files hold: a reader takes their union.
async function integrated(directory) {
  const names = (await readdir(directory)).filter(name => /^integrated-[a-f0-9-]{36}\.json$/.test(name))
  const files = await Promise.all(names.map(async name => JSON.parse(await readFile(path.join(directory, name), 'utf8'))))
  return [...new Set(files.flatMap(file => file.tasks))].sort()
}

test('integrated task IDs stay in the turn folder after their command, and two commands lose none', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  const reporter = delegatedReporter('loop', tracker.env)
  reporter.tell('T001', 'integration')
  await Promise.all([reportIntegrated('T001', tracker.env), reportIntegrated('T002', tracker.env), reportIntegrated('T001', tracker.env)])
  for (const invalid of ['private text', 'T1', 7, null]) await reportIntegrated(invalid, tracker.env)
  reporter.close()
  assert.deepEqual(await integrated(tracker.directory), ['T001', 'T002'])
  // Other commands of the same turn, writing at the same time.
  const module = JSON.stringify(new URL('../src/chat-progress.mjs', import.meta.url).href)
  const command = ids => promisify(execFile)(process.execPath, ['--input-type=module', '--eval',
    `import { reportIntegrated } from ${module}; for (const id of ${JSON.stringify(ids)}) await reportIntegrated(id)`], { env: { ...process.env, ...tracker.env } })
  await Promise.all([command(['T003', 'T004']), command(['T005', 'T006'])])
  assert.deepEqual(await integrated(tracker.directory), ['T001', 'T002', 'T003', 'T004', 'T005', 'T006'])
  // Outside a turn and in a turn that ended, nothing is written and nothing fails.
  await reportIntegrated('T007', {})
  await reportIntegrated('T007', { GUSTA_CHAT_PROGRESS: path.join(root, 'gusta-turn-gone') })
  assert.equal((await readdir(root)).includes('gusta-turn-gone'), false)
  assert.equal((await integrated(tracker.directory)).includes('T007'), false)
})

test('a loop tells the turn of a task once its integration branch took it, not while the merge waits', async t => {
  const { root } = await vibeFixture(t, 2)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n- coord: session-ledger\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'land branch')
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  const tracker = await watch(t, root), held = [], merges = []
  const result = await vibeLoop({ targetRoot: root, tag: 'plan0001', provider: 'codex', maxUnits: 2, integrationPollMs: 1, env: tracker.env }, {
    preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, check: async () => ({ ok: true }),
    execute: async (options, job) => {
      held.push(await integrated(tracker.directory))
      const id = job.brief.taskId
      await archiveTask(options.targetRoot, id)
      await git(options.targetRoot, 'add', '-A'); await git(options.targetRoot, 'commit', '-qm', `${id} done`)
      return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
    },
    // The first merge is refused. The next one takes both tasks.
    merge: async options => {
      merges.push(options.tag)
      return merges.length === 1 ? { ok: false, reason: 'conflict', took: [] } : mergeIntegration(options)
    } })
  assert.equal(result.error, null, JSON.stringify(result.integration))
  assert.deepEqual(held, [[], []])
  assert.deepEqual(await integrated(tracker.directory), ['T001', 'T002'])
})

test('the finished steps of a given plan follow the tasks the turn integrated, with no command between', async t => {
  const { root } = await fixture(t)
  const tracker = await watch(t, root)
  await mkdir(path.join(root, 'spec/tasks/done'), { recursive: true })
  await writeFile(path.join(root, 'spec/tasks/done/T001.before.md'), '# T001 Before\n> st:done@261220 | dep:-\n')
  // An archive that does not say done counts as not finished.
  await writeFile(path.join(root, 'spec/tasks/done/T002.open.md'), '# T002 Open\n> st:todo | dep:-\n')
  const given = await vibeTurnPlan({ step: ['Earlier=T001', 'Build=T002,T003', 'Report', 'Last=T004'], targetRoot: root }, tracker.env)
  const snapshot = async () => { await tracker.refresh(); return tracker.events.at(-1).plan }
  const steps = ['Earlier', 'Build', 'Report', 'Last']
  const at = (completed, done) => ({ steps, completed, tasks: [1, 2, 0, 1], done })
  assert.deepEqual(given.plan, at(1, 0))
  assert.deepEqual(await snapshot(), at(1, 0))
  await reportIntegrated('T003', tracker.env)
  assert.deepEqual(await snapshot(), at(1, 1))
  await reportIntegrated('T004', tracker.env)
  await reportIntegrated('T002', tracker.env)
  // The step without tasks waits for the coordinator, and the one after it is not counted before it.
  assert.deepEqual(await snapshot(), at(2, 0))
  await vibeTurnPlan({ finish: '3' }, tracker.env)
  assert.deepEqual(await snapshot(), at(4, 0))
})

