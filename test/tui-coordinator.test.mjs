import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { addAccount } from '../src/accounts.mjs'
import { createChat } from '../src/chat.mjs'
import { ENV, envNames, underBothNames } from '../src/env-names.mjs'
import { hostWaits } from '../src/external-wait.mjs'
import { assignment, cliCoordinator } from '../src/tui-coordinator.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { execute, fixture, git, withoutAuthor } from './helpers/vibe-fixture.mjs'

// The session that runs the tests can be one that a server started.
const withoutMark = env => { for (const name of [ENV.mark, ENV.project, ENV.conversation].flatMap(envNames)) delete env[name] }

async function conversation(t, options = {}, extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { env, calls } = await fakeCoordinator(root, 'claude')
  withoutMark(env)
  const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env: { ...env, ...extra }, ...options })
  for (const text of ['one', 'two']) await coordinator.ask(text, undefined, new AbortController().signal)
  return calls()
}

// ARCH-23
const marking = /^When you ask the user a yes\/no question or one that takes one answer out of 2 to 6, .*language is `choices`.*When the question takes several of 2 to 6 options, open the block with `choices several` instead\. Write no block when free text is wanted\.\n/m

// The parts without the time each answer was written: tests of the texts leave it to those of the times.
const untimed = parts => parts.map(({ at, ...part }) => part)

test('a coordinator under the always-on server learns the preview command once, on its first turn', async t => {
  const line = /^This conversation runs under the always-on server\..*To show a branch's working screen as a showcase, run `gusta web preview start --branch <branch> --command '<serve command using \$PORT>'`.*address it prints\.\n/m
  const [first, second] = await conversation(t, {}, { GUSTA_WEB: '1' })
  assert.match(first.prompt, line)
  const [told] = first.prompt.match(line)
  assert.match(told, /new worktree with tracked files only, so it supplies the environment values and API the screen needs\./)
  assert.match(told, /public HTTPS: the screen calls an API on its own origin or over HTTPS, never localhost\./)
  assert.match(told, /`\/api\/` and `\/local\/` paths are not answered\./)
  assert.match(told, /The serve command binds to 127\.0\.0\.1 on `\$PORT` only\./)
  assert.match(told, /`gusta web preview start` is for a branch's working screen only, never for wireframes; serve wireframes with `vibe sketch serve <slug>`\./)
  assert.match(told, /closes this conversation's earlier showcases whose branch has landed; add `--keep-previous` when the owner asks to compare showcases side by side\./)
  assert.doesNotMatch(told, /branch preview/)
  assert.equal(second.prompt, 'User: two')
  assert.match(first.prompt, marking)
  const [plain] = await conversation(t)
  const rights = /^This server gives the project no administrator rights\..*`gusta web request --kind <containers\|system-package\|network-port\|other> --reason "<why>"`.*exit 75 end the turn\.\n/m
  assert.match(first.prompt, rights)
  // WEB-48: one line reads the hosted product, one asks for a publishing and says who publishes.
  const status = /^`gusta web live status` prints .*\n/m
  const publish = /^To ask for a publishing .*`gusta web live publish`.* it publishes nothing, the owner's press on the card in the room publishes\. On exit 75 end the turn\.\n/m
  // One line names the values: the command, the fields, that the list replaces, which values the session sets itself and
  // that only the owner enters a secret one.
  const values = /^Name the environment values the product needs with `gusta web live values --set '<JSON list>'`, or with `--values '<JSON list>'` on `publish`: each entry has `name`, `needed` \(default true\), `open` \(default false\), `about`, `form` and `without`, and the list replaces the earlier one\. Mark a value `open` only when it is no secret\. Set an open value yourself with `gusta web live values --name <NAME> --value <text>`; a change applies from the next publishing\. The owner enters a secret value in Live: never enter, suggest or read a secret one, and never ask the owner for it in the conversation\.\n/m
  // WEB-57: an older CLI does not know `web`, and says so of the word after it. That answer alone sends the session to
  // the alias, once.
  const clause = /^When the CLI answers that the command `web` itself is unknown \(an older one calls the word after `web` an unknown option\), run the same arguments once under `gusta hyper`\.\n/m
  // WEB-74: four sentences name the letters.
  const letters = /^Change nothing in another project of this server: .*\n/m
  const [letter] = first.prompt.match(letters)
  assert.equal(letter.trim().split(/(?<=\.) (?=[A-Z])/).length, 4)
  assert.match(letter, /`vibe inbox add --kind waiting --ref <T###> --about upkeep --why <text> --result <text> --detail <text> --until 'gusta web letter status --id <id>'`/)
  for (const told of [status, publish, values, clause]) assert.match(first.prompt, told)
  assert.deepEqual(first.prompt.match(/gusta (?:vps|hyper)/g), ['gusta hyper'])
  assert.equal([line, rights, letters, status, publish, values, clause].reduce((prompt, told) => prompt.replace(told, ''), first.prompt), plain.prompt)
  assert.doesNotMatch(plain.prompt, /administrator|gusta (?:web|vps|hyper)/)
})

test('the wait for a letter that the coordinator is told to record is accepted and names its task', async t => {
  const [first] = await conversation(t, {}, { GUSTA_WEB: '1' })
  const [, told] = first.prompt.match(/parks its task with `vibe (inbox add [^`]+)`/)
  const { root } = await fixture(t)
  const command = told.replace('<T###>', 'T001').replaceAll('<text>', "'the answer is needed'").replace('<id>', 'abc')
  await execute('sh', ['-c', `"$0" "$1" vibe ${command}`, process.execPath, fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))], { cwd: root })
  const { inbox } = await vibeInbox({ targetRoot: root, step: 'list' })
  const [wait] = hostWaits(inbox)
  assert.deepEqual([wait.refs, wait.command], [['T001'], 'gusta web letter status --id abc'])
})

test('a coordinator that may start sessions delegates through the CLI and names what it started', async t => {
  const named = /name each in your answer: loop, scout, worker or reviewer, its task or question, and its tool and model once known\./
  const [bypass] = await conversation(t)
  assert.match(bypass.prompt, /Delegate scouting .* via work scout\. Delegate implementation and independent review via the loop or work run .*Never launch subagents directly\./)
  assert.match(bypass.prompt, /work scout --difficulty hard only when the question needs a design judgement across modules or an earlier scout's answer was not good enough\./)
  assert.match(bypass.prompt, named)
  assert.match(bypass.prompt, /One work scout at a time needs no go-ahead\. Before starting more scouts, implementation or review agents, .*wait for the user's go-ahead/)
  const [edits] = await conversation(t, { access: 'acceptEdits' })
  assert.doesNotMatch(edits.prompt, named)
  // ARCH-14: both kinds of writing coordinator may change the model choices on the owner's ask.
  for (const { prompt } of [bypass, edits]) assert.match(prompt, marking)
  assert.match((await conversation(t, { access: 'plan' }))[0].prompt, marking)
  for (const { prompt } of [bypass, edits]) assert.match(prompt, /only when the user asks in this chat: .*`agents-models` \(`<tool>:difficulty` = .*also for `-`.*`<tool>:own` = the own setting of the tool; `<tool>:<model>` = one model.*Report the old and new values\./)
})

// ARCH-45, ARCH-15
test('a coordinator that may start agents assigns by the briefing and names a preference, in the same words on every platform', async t => {
  for (const part of ['Run `gusta agents brief` before the first delegated work of this conversation and again after a session met a limit.',
    '`--prefer <tool>[/<model>][@<effort>]`, several in order separated by commas.',
    'Use `--provider`, `--model` and `--effort` only for what the user named, in this chat or as a learned default.',
    'The CLI chooses the reviewer.', 'When something else ran than you preferred, tell the user what and why.']) assert.ok(assignment.includes(part), part)
  assert.ok(assignment.length < 600, String(assignment.length))
  const project = await mkdtemp(path.join(os.tmpdir(), 'gusta-project-'))
  t.after(() => rm(project, { recursive: true, force: true }))
  const places = { terminal: [{}], editor: [{ skill: '/kit/gusta/SKILL.md' }], room: [{ project }, { GUSTA_WEB: '1' }] }
  for (const [place, [options, env]] of Object.entries(places)) {
    const [first, second] = await conversation(t, options, env)
    assert.equal(first.prompt.split(assignment).length, 2, place)
    assert.ok(!second.prompt.includes(assignment), place)
    // Neither the constant nor the rules around it bind a kind of work to a tool or name a model.
    const rules = first.prompt.split('\n').find(line => line.includes(assignment)).replace(/\(node "[^"]*"\)/, '')
    assert.doesNotMatch(rules, /claude|codex|agy|antigravity|opus|sonnet|haiku|fable|gpt|gemini/i, place)
    // Edit access starts no agents either: it names Bypass access for them.
    for (const access of ['plan', 'acceptEdits']) {
      const [{ prompt }] = await conversation(t, { ...options, access }, env)
      assert.doesNotMatch(prompt, /agents brief|--prefer/, `${place} ${access}`)
    }
  }
})

// ARCH-36: a coordinator that can change files sketches a screen change first. A read-only one changes no screen.
test('a coordinator that can change files sketches a screen change first, and a read-only one is not told', async t => {
  const rule = /A request that changes what a screen shows is sketched first through the GUSTA entry skill, even when it says to build: direct edits do not cover it\./
  for (const access of ['bypass', 'acceptEdits']) assert.match((await conversation(t, { access }))[0].prompt, rule, access)
  assert.doesNotMatch((await conversation(t, { access: 'plan' }))[0].prompt, rule)
})

// ARCH-18: the server may not open the files of a project's runtime folder.
const unreadable = { skip: process.platform === 'win32' || process.getuid?.() === 0 }

// WEB-41. The values by which a conversation of a room is known.
const ROOM = underBothNames({ [ENV.project]: 'app-1', [ENV.conversation]: 'abcdef12-1234-4234-8234-123456789abc' })
const OWN_CLI = `node ${JSON.stringify(fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)))}`
const inProject = /^You run in the project's folder (\S+)\. Other conversations of this project run there at the same time\.(.*)$/m
const inWorkFolder = /^You run in the work folder of this conversation: the Git worktree (\S+), on a branch of its own\. .* Change files in no folder but this one\. Finished work reaches the project through its land branch, as from any GUSTA session\.$/m

function saysFolder({ prompt }, folder, access, cli = OWN_CLI) {
  const [, named, rule] = prompt.match(inProject) ?? assert.fail(access)
  assert.equal(named, folder)
  if (access === 'plan') return assert.equal(rule, '')
  assert.match(rule, /^ Change no tracked file there\. Before you change a file, run `gusta vibe workfolder` exactly as /)
  assert.ok(rule.includes(`\`${cli} vibe workfolder\``))
  assert.match(rule, /Only when it answers that there is no work folder, change files in the project's folder\./)
  assert.match(rule, /Finished work reaches the project through its land branch, as from any GUSTA session\./)
  assert.equal(/name Bypass access\.$/.test(rule), access === 'acceptEdits')
}

test('a coordinator of a room is told once that it runs in the project folder and which command gives its work folder', async t => {
  for (const access of ['bypass', 'acceptEdits', 'plan']) {
    const [first, second] = await conversation(t, { access }, ROOM)
    saysFolder(first, first.cwd, access)
    assert.equal(second.prompt, 'User: two')
    assert.equal(first.project, first.cwd, 'the settings are those of the project, wherever it works')
  }
  // The terminal chat has no such values, and the lobby has a role of its own.
  for (const [options, env] of [[{}, {}], [{ instructions: 'Only assign.' }, ROOM]]) {
    for (const { prompt } of await conversation(t, options, env)) assert.doesNotMatch(prompt, /You run in|workfolder/)
  }
})

test('a Yammy turn of a room is told of its folder, and one of the terminal chat is not', unreadable, async t => {
  for (const [extra, access] of [[ROOM, 'bypass'], [ROOM, 'acceptEdits'], [{}, 'bypass']]) {
    const run = await launched(t, async () => '', { access }, extra)
    await run.coordinator.askYammy('/gusta-yammy', run.signal)
    const [turn] = await run.calls()
    if (extra === ROOM) saysFolder(turn, run.root, access, 'node "/copy/gusta.mjs"')
    else assert.doesNotMatch(turn.prompt, /You run in|workfolder/)
  }
})

test('a resumed session of a room gets the folder text with its first turn there alone, and a new session starts in the project folder', async t => {
  const project = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-project-')))
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-workspace-')))
  t.after(() => Promise.all([project, root].map(folder => rm(folder, { recursive: true, force: true }))))
  const { env, calls } = await fakeCoordinator(project, 'claude')
  withoutMark(env)
  const open = folder => cliCoordinator({ root: folder, project, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env: { ...env, ...ROOM } })
  const ask = (coordinator, text) => coordinator.ask(text, undefined, new AbortController().signal)
  for (const folder of [project, root]) {
    const coordinator = open(folder), from = folder === project ? 0 : (await calls()).length
    assert.equal(coordinator.resume('earlier'), true)
    for (const text of ['one', 'two']) await ask(coordinator, text)
    const [first, second] = (await calls()).slice(from)
    assert.deepEqual([first.cwd, second.cwd, second.prompt], [folder, folder, 'User: two'])
    assert.match(first.prompt, /^You run in .*\nUser: one$/)
    if (folder === project) saysFolder(first, project, 'bypass')
    else assert.equal(first.prompt.match(inWorkFolder)[1], root)
    // The next session of the same coordinator.
    coordinator.clear()
    await ask(coordinator, 'three')
    const third = (await calls()).at(-1)
    assert.equal(third.cwd, project)
    saysFolder(third, project, 'bypass')
  }
})

test('with edit access a tool of a room may run the folder command and write in the home of the worktrees, and with no other access or place', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-room-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-q')
  const home = worktreeHome(await inspectWorkspace({ targetRoot: root }))
  for (const provider of ['claude', 'codex', 'agy']) {
    const { env, calls } = await fakeCoordinator(root, provider)
    withoutMark(env)
    const turn = async (access, extra) => {
      await cliCoordinator({ root, provider, access, language: 'en', progress() {}, env: { ...env, ...extra } }).ask('one', undefined, new AbortController().signal)
      return (await calls()).at(-1).args
    }
    const args = await turn('acceptEdits', ROOM), at = args.indexOf('--add-dir')
    assert.equal(args[at + 1], home, provider)
    // Codex takes it before `exec`, where a resumed session has its sandbox too. The option of Claude takes several values.
    if (provider === 'codex') assert.ok(at < args.indexOf('exec'))
    if (provider === 'claude') {
      assert.match(args[at + 2], /^--/)
      assert.equal(args[args.indexOf('--allowedTools') + 1], `Read,Glob,Grep,Bash(gusta vibe workfolder),Bash(${OWN_CLI} vibe workfolder)`)
    }
    for (const [access, extra] of [['bypass', ROOM], ['plan', ROOM], ['acceptEdits', {}]]) {
      const other = await turn(access, extra)
      assert.doesNotMatch(other.join(' '), /--add-dir|workfolder/, `${provider} ${access}`)
    }
  }
})

test('role text replaces the project rules, and edit access runs the three command words and nothing else without a prompt', async t => {
  const allowed = ({ args }) => args[args.indexOf('--allowedTools') + 1]
  const [first] = await conversation(t, { access: 'acceptEdits', instructions: 'Only assign.' })
  assert.match(first.prompt, /^Only assign\.\n\nRun gusta as node ".*gusta\.mjs"\. .*permission-mode=bypass\.\n.*`choices`.*\nUser: one$/)
  assert.match(first.prompt, marking)
  const cli = JSON.stringify(fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)))
  const patterns = ['gusta', `node ${cli}`].flatMap(start => ['web', 'vps', 'hyper'].map(word => `Bash(${start} ${word}:*)`))
  assert.equal(allowed(first), ['Read,Glob,Grep', ...patterns].join(','))
  const [plain] = await conversation(t, { access: 'acceptEdits' })
  assert.equal(allowed(plain), 'Read,Glob,Grep')
})

test('under a launcher every CLI path is the copy the project user reads, not the server\'s own package', async t => {
  const cli = '/opt/gusta-hyper-running/gusta/bin/gusta.mjs'
  // Starts the tool as the caller would, so only the path differs.
  const launcher = env => ({ cli, prepare: async ({ tool, args }) => ({ command: tool, args, env, release() {} }) })
  const turn = async options => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const { env, calls } = await fakeCoordinator(root, 'claude')
    withoutMark(env)
    await cliCoordinator({ root, provider: 'claude', language: 'en', progress() {}, env, launcher: launcher(env), ...options }).ask('one', undefined, new AbortController().signal)
    return (await calls())[0]
  }
  const paths = text => text.match(/node "[^"]*"/g)
  const bypass = await turn({ access: 'bypass' })
  assert.deepEqual(paths(bypass.prompt), [`node "${cli}"`])
  assert.match(bypass.prompt, /Use the bundled GUSTA CLI \(node "/)
  assert.deepEqual(paths((await turn({ access: 'acceptEdits' })).prompt), [`node "${cli}"`])
  const role = await turn({ access: 'acceptEdits', instructions: 'Only assign.' })
  assert.deepEqual(paths(role.prompt), [`node "${cli}"`])
  assert.deepEqual(paths(role.args[role.args.indexOf('--allowedTools') + 1]), Array(3).fill(`node "${cli}"`))
})

async function launched(t, preferences, options = {}, extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-q')
  await mkdir(path.join(root, '.git/gusta/v1'), { recursive: true })
  await writeFile(path.join(root, '.git/gusta/v1/CHOICES.md'), 'private\n', { mode: 0o000 })
  await mkdir(path.join(root, '.claude/skills/gusta-yammy'), { recursive: true })
  await writeFile(path.join(root, '.claude/skills/gusta-yammy/SKILL.md'), '---\nname: gusta-yammy\ndescription: test\n---\n')
  const { env, calls } = await fakeCoordinator(root, 'claude')
  withoutMark(env)
  const asked = []
  const launcher = { cli: '/copy/gusta.mjs',
    prepare: async ({ tool, args }) => ({ command: tool, args, env, release() {} }),
    preferences: async (...given) => { asked.push(given); return preferences() } }
  const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env: { ...env, ...extra }, launcher, ...options })
  return { root, asked, coordinator, calls, signal: new AbortController().signal }
}

test('under a launcher the project user reads the preferences of a conversation and of a Yammy turn', unreadable, async t => {
  for (const [send, options] of [[c => c.coordinator.ask('one', undefined, c.signal), { interactive: true }],
    [c => c.coordinator.askYammy('/gusta-yammy', c.signal), { planning: true, style: true }]]) {
    const run = await launched(t, () => 'GUSTA context from the project user\n')
    await send(run)
    assert.ok((await run.calls())[0].prompt.startsWith('GUSTA context from the project user\n'))
    assert.deepEqual(run.asked, [[run.root, options]])
  }
})

test('a turn runs without preferences that cannot be read, and the owner gets one line without a path', unreadable, async t => {
  const warned = t.mock.method(process, 'emitWarning', () => {})
  for (const [language, line] of [['en', 'Your preferences could not be read. This answer goes on without them.'], ['ko', '취향 정보를 읽지 못했습니다. 이번 답변은 취향 정보 없이 진행합니다.']]) {
    const lines = []
    const run = await launched(t, async () => { throw new Error("EACCES: permission denied, open '/secret/CHOICES.md'") }, { language, notify: text => lines.push(text) })
    await run.coordinator.ask('one', undefined, run.signal)
    assert.doesNotMatch((await run.calls())[0].prompt, /GUSTA context|EACCES/)
    assert.deepEqual(lines, [line])
  }
  assert.ok(warned.mock.calls.some(call => /EACCES/.test(call.arguments[0])))
})

test('a labeled agy account takes every chat turn under its own profile', async t => {
  const config = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-config-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(config, { recursive: true, force: true })
  })
  const { dir } = await addAccount('agy', 'team')
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { env, calls } = await fakeCoordinator(root, 'agy')
  const coordinator = cliCoordinator({ root, provider: 'agy', account: 'team', language: 'en', progress() {}, env })
  for (const text of ['one', 'two']) await coordinator.ask(text, undefined, new AbortController().signal)
  const turns = await calls()
  assert.equal(turns.length, 2)
  for (const { args } of turns) assert.equal(args[0], `--gemini_dir=${dir}`)
  assert.ok(turns[1].args.includes('--conversation'))
})

test('a turn in a project without a Git author runs with the GUSTA author, and with the configured one once it is set (ARCH-25)', async t => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'project')
  await git(temporary, 'init', '-q', root)
  const env = await withoutAuthor(root, path.join(temporary, 'home'), (await fakeCoordinator(root, 'claude')).env)
  const sent = []
  const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env,
    spawn: (command, args, options) => { sent.push(Object.fromEntries(Object.entries(options.env).filter(([name]) => /^GIT_(AUTHOR|COMMITTER)_/.test(name)))); return spawn(command, args, options) } })
  await coordinator.ask('one', undefined, new AbortController().signal)
  await git(root, 'config', 'user.name', 'Owner')
  await git(root, 'config', 'user.email', 'owner@example.invalid')
  await coordinator.ask('two', undefined, new AbortController().signal)
  assert.deepEqual(sent, [{ GIT_AUTHOR_NAME: 'GUSTA', GIT_AUTHOR_EMAIL: 'noreply@gusta.haeram.me', GIT_COMMITTER_NAME: 'GUSTA', GIT_COMMITTER_EMAIL: 'noreply@gusta.haeram.me' }, {}])
})

// A chat whose tool process the test plays. `written` holds the text of each line the process got.
async function played(t, { provider = 'claude', env = {}, ...options } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const turns = [], progress = [], store = { history: [] }
  let started = () => {}
  const spawn = (command, args) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
    let input = ''
    child.stdin.setEncoding('utf8').on('data', chunk => { input += chunk })
    const end = code => { child.stdout.end(); child.stderr.end(); child.emit('close', code) }
    child.kill = () => end(null)
    let repeated = false
    const turn = {
      args, end, closed: () => child.stdin.writableEnded,
      get written() { return input.trim().split('\n').map(line => JSON.parse(line).message.content[0].text) },
      send: async event => { child.stdout.write(JSON.stringify(event) + '\n'); await tick(); await tick() },
      read: (...texts) => (repeated = true) && turn.send({ type: 'user', isReplay: true, message: { role: 'user', content: texts.map(text => ({ type: 'text', text })) } }),
      // Claude repeats the prompt before it answers it, also when the request fails.
      result: async (result, extra) => {
        if (!repeated) await turn.read(turn.written[0])
        await turn.answer(result, extra)
      },
      answer: (result, extra) => turn.send({ type: 'result', subtype: 'success', session_id: 's1', result, ...extra }),
    }
    turns.push(turn)
    started(turn)
    return child
  }
  const saved = { ...env, PATH: process.env.PATH }
  const coordinator = cliCoordinator({ root, provider, instructions: 'Role.', language: 'en', env: saved, spawn, progress: text => progress.push(text), ...options })
  const chat = createChat({ root, provider, env: saved, coordinator, conversation: { context: async () => store } })
  const next = () => new Promise(resolve => { started = resolve })
  return { root, chat, coordinator, store, turns, progress, next, async start(text, signal = new AbortController().signal) {
    const running = next(), answer = chat.turn(text, signal)
    answer.catch(() => {})
    // A turn that fails before its process starts must not hang the test.
    const turn = await Promise.race([running, answer.then(() => { throw new Error('No process started.') })])
    await tick()
    return { turn, answer }
  } }
}

test('a message passed into a working Claude turn is read there and answered by its one result', async t => {
  const { chat, start } = await played(t)
  assert.equal(await chat.pass('early'), false, 'no turn')
  const { turn, answer } = await start('one')
  assert.ok(turn.args.includes('--replay-user-messages') && turn.args[turn.args.indexOf('--input-format') + 1] === 'stream-json')
  await turn.read(turn.written[0])
  let reads = 0
  assert.equal(await chat.pass(' and this\n', () => reads++), true)
  await tick()
  assert.equal(turn.written[1], 'User: and this')
  await turn.send({ type: 'user', message: { content: [{ type: 'tool_result', content: 'User: and this' }] } })
  assert.equal(reads, 0, 'a tool result is no reading')
  await turn.read('User: and this')
  assert.equal(reads, 1)
  assert.equal(turn.closed(), false)
  await turn.result('both')
  assert.equal(turn.closed(), true)
  assert.equal(await chat.pass('late'), false, 'after the last result')
  turn.end(0)
  assert.equal(await answer, 'both')
  assert.equal(chat.history.request, 'one\n\nand this')
  assert.equal(chat.history.answer, 'both')
  assert.equal(await chat.pass('later'), false)
  // The next turn holds nothing of this one.
  const second = await start('two')
  await second.turn.result('alone')
  assert.equal(second.turn.closed(), true, 'a turn without passed messages ends with its result')
  second.turn.end(0)
  await second.answer
  assert.equal(chat.history.request, 'two')
})

test('a turn that goes on resumes the native session an earlier engine named, without the rules and the saved history (WEB-9)', async t => {
  const named = []
  const { chat, store, start } = await played(t, { onSession: id => named.push(id) })
  Object.assign(store, { history: [{ request: 'before', answer: 'done' }], last: 'saved' })
  chat.resume({ tool: 'claude', id: 'earlier', plain: 'one' })
  const { turn, answer } = await start('Go on with "one".')
  assert.equal(turn.args[turn.args.indexOf('--resume') + 1], 'earlier')
  assert.deepEqual(turn.written, ['User: Go on with "one".'], 'the session has its rules and the conversation')
  await turn.send({ type: 'system', subtype: 'init', session_id: 'earlier', model: 'm' })
  await turn.result('went on', { session_id: 'earlier' })
  turn.end(0)
  assert.equal(await answer, 'went on')
  assert.deepEqual(named, [], 'the journal has this session already')
  store.last = chat.history.id
  // The next turn stays there.
  const second = await start('two')
  assert.equal(second.turn.args[second.turn.args.indexOf('--resume') + 1], 'earlier')
  await second.turn.result('more', { session_id: 'earlier' })
  second.turn.end(0)
  await second.answer
})

test('a new session is named as soon as its tool names it, and cleared with a failed turn', async t => {
  const named = []
  const { start } = await played(t, { onSession: id => named.push(id) })
  const { turn, answer } = await start('one')
  assert.equal(turn.args.includes('--resume'), false)
  await turn.send({ type: 'system', subtype: 'init', session_id: 'fresh', model: 'm' })
  assert.deepEqual(named, ['fresh'], 'before the turn has a result: a killed server leaves it')
  await turn.result('done', { session_id: 'fresh' })
  turn.end(0)
  await answer
  assert.deepEqual(named, ['fresh'])
  const second = await start('two')
  second.turn.end(1)
  await assert.rejects(second.answer)
  assert.deepEqual(named, ['fresh', undefined])
})

test('a tool that refuses the session starts a new one with the owner\'s message as it was sent, and later turns go on there', async t => {
  const named = []
  const { chat, store, next, start } = await played(t, { onSession: id => named.push(id) })
  Object.assign(store, { history: [{ request: 'before', answer: 'done' }], last: 'saved' })
  chat.resume({ tool: 'claude', id: 'gone', plain: 'one' })
  const { turn, answer } = await start('Go on with "one".')
  assert.equal(turn.args[turn.args.indexOf('--resume') + 1], 'gone')
  const again = next()
  turn.end(1)
  const fresh = await again
  await tick()
  assert.equal(fresh.args.includes('--resume'), false)
  assert.match(fresh.written[0], /^Role\.[^]*Prior conversation[^]*"before"[^]*User: one$/)
  await fresh.send({ type: 'system', subtype: 'init', session_id: 'fresh', model: 'm' })
  await fresh.result('anew', { session_id: 'fresh' })
  fresh.end(0)
  assert.equal(await answer, 'anew')
  assert.deepEqual(named, [undefined, 'fresh'])
  store.last = chat.history.id
  const third = await start('two')
  assert.equal(third.turn.args[third.turn.args.indexOf('--resume') + 1], 'fresh')
  await third.turn.result('more', { session_id: 'fresh' })
  third.turn.end(0)
  await third.answer
})

test('a resumed session that worked before it failed is not asked again in a new one (WEB-9)', async t => {
  const { chat, turns, start } = await played(t)
  chat.resume({ tool: 'claude', id: 'earlier', plain: 'one' })
  const { turn, answer } = await start('Go on with "one".')
  await turn.send({ type: 'system', subtype: 'init', session_id: 'earlier', model: 'm' })
  // It ran a tool and wrote no text.
  await turn.send({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Bash' } } })
  turn.end(1)
  await assert.rejects(answer, /could not finish/)
  await tick()
  assert.equal(turns.length, 1, 'the request ran once')
})

test('the session to resume belongs to one turn: after a turn that stops before its tool starts, the next message is sent as it is', async t => {
  const { chat, turns, start } = await played(t)
  chat.resume({ tool: 'claude', id: 'earlier', plain: 'one' })
  const stopped = new AbortController()
  stopped.abort()
  await assert.rejects(chat.turn('Go on with "one".', stopped.signal))
  assert.equal(turns.length, 0)
  const { turn, answer } = await start('two')
  assert.equal(turn.args.includes('--resume'), false)
  assert.match(turn.written[0], /User: two$/)
  await turn.result('done')
  turn.end(0)
  assert.equal(await answer, 'done')
})

test('the turn after `resume` alone takes over the progress of the cut turn, and only an aborted turn leaves it (WEB-9)', { skip: process.platform === 'win32' }, async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-tmp-')), previous = process.env.TMPDIR
  process.env.TMPDIR = folder
  t.after(async () => {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    await rm(folder, { recursive: true, force: true })
  })
  const left = async () => (await readdir(folder)).filter(name => name.startsWith('gusta-turn-'))
  const options = { access: 'bypass', onPlan() {}, env: { GUSTA_WEB_CONVERSATION: 'c1' } }
  // Each engine is that of a server that starts anew.
  const cut = async () => {
    const { start } = await played(t, options), stop = new AbortController()
    const { answer } = await start('one', stop.signal)
    stop.abort()
    await assert.rejects(answer)
    return left()
  }
  const first = await cut()
  assert.equal(first.length, 1)
  assert.match(first[0], /^gusta-turn-c1-/)
  const { chat, store, start } = await played(t, options)
  chat.resume({ tool: 'claude', id: 'earlier', plain: 'one' })
  const { turn, answer } = await start('Go on.')
  assert.deepEqual(await left(), first)
  await turn.result('went on', { session_id: 'earlier' })
  turn.end(0)
  await answer
  assert.deepEqual(await left(), [], 'it ended by itself')
  store.last = chat.history.id
  // The next turn of that engine is an ordinary one, and so is one whose session its tool refuses.
  const stop = new AbortController(), second = await start('two', stop.signal)
  stop.abort()
  await assert.rejects(second.answer)
  const [kept] = await left()
  const third = await start('three')
  assert.equal((await left()).length, 1)
  assert.notEqual((await left())[0], kept)
  await third.turn.result('more', { session_id: 'earlier' })
  third.turn.end(0)
  await third.answer
  const [refused] = await cut(), other = await played(t, options)
  other.chat.resume({ tool: 'claude', id: 'gone', plain: 'one' })
  const going = await other.start('Go on.')
  assert.deepEqual(await left(), [refused])
  const again = other.next()
  going.turn.end(1)
  const fresh = await again
  await tick()
  assert.equal((await left()).length, 1)
  assert.notEqual((await left())[0], refused)
  await fresh.result('anew', { session_id: 'fresh' })
  fresh.end(0)
  await going.answer
  assert.deepEqual(await left(), [])
})

test('a tool that refuses the session takes back the progress of the cut turn that was already shown (WEB-9)', { skip: process.platform === 'win32' }, async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-tmp-')), previous = process.env.TMPDIR
  process.env.TMPDIR = folder
  t.after(async () => {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    await rm(folder, { recursive: true, force: true })
  })
  const left = path.join(folder, 'gusta-turn-c1-aaaaaa')
  await mkdir(left, { mode: 0o700 })
  await writeFile(path.join(left, 'turn-plan.json'), JSON.stringify({ steps: ['Look', 'Build'], tasks: [[], []], finished: [1], integrated: [] }))
  await writeFile(path.join(left, 'setting.json'), JSON.stringify({ key: 'yammy-level', value: 'design', why: 'Wider' }))
  const shown = []
  let polled
  const first = new Promise(resolve => { polled = resolve })
  const { chat, start, next } = await played(t, { access: 'bypass', env: { GUSTA_WEB_CONVERSATION: 'c1' }, onPlan: snapshot => { shown.push(snapshot); polled() } })
  chat.resume({ tool: 'claude', id: 'gone', plain: 'one' })
  const { turn, answer } = await start('Go on.')
  await first
  assert.deepEqual(shown[0].plan.steps, ['Look', 'Build'])
  assert.equal(shown[0].setting.key, 'yammy-level')
  const again = next()
  turn.end(1)
  const fresh = await again
  await tick()
  assert.deepEqual(shown.slice(1), [{ plan: null, work: null, check: null, setting: null, delegated: [] }], 'before the new attempt works')
  await fresh.result('anew', { session_id: 'fresh' })
  fresh.end(0)
  await answer
  assert.equal(shown.length, 2)
})

test('a session of another tool is not resumed: the owner\'s message starts the turn as it was sent', async t => {
  const { chat, start } = await played(t)
  chat.resume({ tool: 'codex', id: 'other', plain: 'one' })
  const { turn, answer } = await start('Go on with "one".')
  assert.equal(turn.args.includes('--resume'), false)
  assert.match(turn.written[0], /User: one$/)
  await turn.result('anew')
  turn.end(0)
  await answer
})

test('messages read after the first result keep the turn open until each has its own', async t => {
  const { chat, start, progress } = await played(t)
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  const reads = []
  // The same text twice is two messages.
  for (const id of [1, 2, 3]) assert.equal(await chat.pass(id === 3 ? 'last' : 'ok', () => reads.push(id)), true)
  await turn.send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'first' } } })
  await turn.result('first')
  assert.equal(turn.closed(), false)
  await turn.read('User: ok')
  assert.deepEqual(reads, [1])
  await turn.result('second')
  assert.equal(turn.closed(), false)
  // One event that repeats two lines counts for both.
  await turn.read('User: ok', 'User: last')
  assert.deepEqual(reads, [1, 2, 3])
  await turn.send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'third' } } })
  await turn.result('third')
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'first\n\nsecond\n\nthird')
  assert.equal(chat.history.request, 'one\n\nok\n\nok\n\nlast')
  assert.match(progress.at(-1), /^first\n\n\s*third$/)
})

const running = (...ids) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map(task_id => ({ task_id })) })
const begins = { type: 'system', subtype: 'init', model: 'test' }

test('a session that answered and waits for background work takes a message and reads it (ARCH-13)', async t => {
  const { chat, start } = await played(t)
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await turn.send(running('a', 'b'))
  await turn.result('started')
  assert.equal(turn.closed(), false)
  let reads = 0
  assert.equal(await chat.pass('meanwhile', () => reads++), true)
  await tick()
  assert.equal(turn.written[1], 'User: meanwhile')
  assert.equal(reads, 0)
  await turn.send(begins)
  await turn.read('User: meanwhile')
  assert.equal(reads, 1)
  await turn.result('noted')
  await turn.send(running('b'))
  await turn.send(begins)
  await turn.result('a is done')
  assert.equal(turn.closed(), false, 'b still works')
  // The session works on the end of the last task, so a message still reaches it.
  await turn.send(running())
  await turn.send(begins)
  assert.equal(await chat.pass('and now', () => reads++), true)
  await turn.read('User: and now')
  await turn.result('b is done')
  assert.equal(turn.closed(), true)
  assert.equal(await chat.pass('late'), false)
  turn.end(0)
  assert.equal(await answer, 'started\n\nnoted\n\na is done\n\nb is done')
  assert.equal(chat.history.request, 'one\n\nmeanwhile\n\nand now')
  assert.equal(reads, 2)
})

test('a session that answered and waits for background work is waiting until it writes or reads again (ARCH-13)', async t => {
  const seen = []
  const { chat, start } = await played(t, { progress: (text, activity) => seen.push(activity) })
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await turn.send(running('a', 'b'))
  await turn.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'started' } } })
  assert.equal(seen.at(-1), 'answering')
  await turn.result('started')
  assert.equal(seen.at(-1), 'waiting')
  // One task ends and the other still runs.
  await turn.send(running('b'))
  assert.equal(seen.at(-1), 'waiting')
  await turn.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a is done' } } })
  assert.equal(seen.at(-1), 'answering')
  await turn.result('a is done')
  assert.equal(seen.at(-1), 'waiting')
  await turn.send({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } })
  assert.equal(seen.at(-1), 'reading')
  await turn.result('looked')
  assert.equal(seen.at(-1), 'waiting')
  // A message the session has not read is not background work.
  assert.equal(await chat.pass('meanwhile'), true)
  await turn.send(begins)
  await turn.read('User: meanwhile')
  assert.equal(seen.at(-1), 'thinking')
  await turn.send(running())
  await turn.result('b is done')
  assert.equal(turn.closed(), true)
  turn.end(0)
  await answer
  assert.notEqual(seen.at(-1), 'waiting', 'the result that ends the turn')
  assert.equal(seen.filter(activity => activity === 'waiting').length, 3)
})

test('a result that ends the turn sends no waiting frame', async t => {
  const seen = []
  const { start } = await played(t, { progress: (text, activity) => seen.push(activity) })
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await turn.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } } })
  await turn.result('done')
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'done')
  assert.ok(seen.includes('answering') && !seen.includes('waiting'))
})

// The order of Claude Code 2.1.358 (docs/design-notes.md, Chat): the end of a command of the earlier process has a result
// of its own before the prompt is repeated.
async function leftover(turn, text = '') {
  await turn.send({ type: 'system', subtype: 'task_notification', task_id: 'old', status: 'stopped' })
  await turn.send(begins)
  if (text) await turn.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
  await turn.answer(text, { num_turns: 0, origin: { kind: 'task-notification' } })
  await turn.send(begins)
}

test('the answer to a command that an earlier process left is not the answer to the prompt (ARCH-13)', async t => {
  const seen = []
  const { chat, start } = await played(t, { progress: (text, activity) => seen.push(activity) })
  chat.resume({ tool: 'claude', id: 's1', plain: 'one' })
  const { turn, answer } = await start('one')
  await leftover(turn)
  assert.equal(turn.closed(), false)
  assert.ok(!seen.includes('waiting'))
  await turn.read(turn.written[0])
  await turn.send(running('a'))
  await turn.answer('started')
  assert.equal(turn.closed(), false)
  assert.equal(seen.at(-1), 'waiting')
  let reads = 0
  assert.equal(await chat.pass('meanwhile', () => reads++), true)
  await turn.send(begins)
  await turn.read('User: meanwhile')
  await turn.answer('noted')
  assert.deepEqual([reads, turn.closed(), seen.at(-1)], [1, false, 'waiting'])
  // One background task follows another.
  await turn.send(running())
  await turn.send(begins)
  await turn.send(running('b'))
  await turn.answer('a is done')
  assert.deepEqual([turn.closed(), seen.at(-1)], [false, 'waiting'])
  await turn.send(running())
  await turn.send(begins)
  await turn.answer('b is done')
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'started\n\nnoted\n\na is done\n\nb is done')
})

test('a turn behind such a command closes at the result of the prompt, or 5 s after its last background task', async t => {
  const { chat, start } = await played(t)
  chat.resume({ tool: 'claude', id: 's1', plain: 'one' })
  const { turn, answer } = await start('one')
  await leftover(turn)
  await turn.read(turn.written[0])
  await turn.answer('done')
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'done')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const silent = await start('two')
  await leftover(silent.turn)
  // The settling time never ends a turn whose prompt is unread.
  await silent.turn.send(running())
  t.mock.timers.tick(60_000)
  assert.equal(silent.turn.closed(), false)
  await silent.turn.read(silent.turn.written[0])
  await silent.turn.send(running('a'))
  await silent.turn.answer('started')
  await silent.turn.send(running())
  t.mock.timers.tick(4999)
  assert.equal(silent.turn.closed(), false)
  t.mock.timers.tick(1)
  assert.equal(silent.turn.closed(), true)
  silent.turn.end(0)
  assert.equal(await silent.answer, 'started')
})

test('text written about such a command is an answer of its own (ARCH-13)', async t => {
  const seen = []
  const { chat, coordinator, start } = await played(t, { progress: (...frame) => seen.push(frame) })
  chat.resume({ tool: 'claude', id: 's1', plain: 'one' })
  const { turn, answer } = await start('one')
  await leftover(turn, 'It was stopped.')
  assert.equal(seen.filter(frame => frame[3]).length, 1, 'the answer has ended')
  await turn.read(turn.written[0])
  await turn.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } } })
  assert.equal(seen.at(-1)[2], 'done')
  await turn.answer('done')
  turn.end(0)
  assert.equal(await answer, 'It was stopped.\n\ndone')
  assert.deepEqual(coordinator.answers.map(({ text }) => text), ['It was stopped.', 'done'])
  assert.ok(coordinator.answers.every(({ at }) => at))
})

test('a turn ends at its result when its background work ended before, and without a word about that work', async t => {
  const { start } = await played(t)
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await turn.send(running('a'))
  await turn.send(running())
  await turn.result('done')
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'done')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const silent = await start('two')
  await silent.turn.read(silent.turn.written[0])
  await silent.turn.send(running('a'))
  await silent.turn.result('started')
  t.mock.timers.tick(60_000)
  assert.equal(silent.turn.closed(), false, 'the task still works')
  await silent.turn.send(running())
  assert.equal(silent.turn.closed(), false)
  t.mock.timers.tick(5000)
  assert.equal(silent.turn.closed(), true, 'the session says nothing more')
  silent.turn.end(0)
  assert.equal(await silent.answer, 'started')
})

test('background work whose end is never reported ends with a stop or with the process', async t => {
  const { chat, start } = await played(t)
  const controller = new AbortController()
  const { turn, answer } = await start('one', controller.signal)
  await turn.read(turn.written[0])
  await turn.send(running('a'))
  await turn.result('started')
  controller.abort()
  assert.equal(await chat.pass('late'), false)
  await assert.rejects(answer, { name: 'AbortError' })
  assert.equal(turn.closed(), true)
  const second = await start('two')
  await second.turn.read(second.turn.written[0])
  await second.turn.send(running('a'))
  await second.turn.result('started again')
  second.turn.end(0)
  assert.equal(await second.answer, 'started again')
  assert.equal(await chat.pass('later'), false)
  assert.equal(chat.history.request, 'two')
})

test('a Yammy turn closes its input at its result, background work or not', async t => {
  const { start, root } = await played(t, { instructions: undefined, access: 'bypass' })
  const skill = path.join(root, '.claude/skills/gusta-yammy')
  await mkdir(skill, { recursive: true })
  await writeFile(path.join(skill, 'SKILL.md'), '---\nname: gusta-yammy\n---\n')
  const { turn, answer } = await start('/gusta-yammy')
  await turn.send(running('a'))
  await turn.result('started')
  assert.equal(turn.closed(), true)
  turn.end(0)
  await answer
})

test('a real process that waits for background work gets the message and ends by itself', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { env } = await fakeCoordinator(root, 'claude')
  let answered
  const first = new Promise(resolve => { answered = resolve })
  let reads = 0
  const coordinator = cliCoordinator({ root, provider: 'claude', instructions: 'Role.', language: 'en', env, progress() {}, onModel() {}, spawn: (...args) => {
    const child = spawn(...args)
    child.stdout.on('data', chunk => { if (String(chunk).includes('Started.')) setImmediate(answered) })
    return child
  } })
  const answer = coordinator.ask('work in background', undefined, new AbortController().signal)
  await Promise.race([first, answer])
  assert.equal(coordinator.pass('more', () => reads++), true)
  assert.equal(await answer, 'Started.\n\nRead: User: more\n\nFinished.')
  assert.equal(reads, 1)
})

test('a message passed before the process takes input follows the prompt, and a held one is refused', async t => {
  const { chat, turns, next } = await played(t, { env: { OPENAI_API_KEY: 'sample-held-value-123456' } })
  let ready
  const opened = new Promise(resolve => { ready = resolve })
  const running = next(), answer = chat.turn('one', new AbortController().signal, undefined, [], undefined, () => {
    assert.equal(turns.length, 0)
    assert.throws(() => chat.pass('my key is sample-held-value-123456'), { name: 'SkillPackageError' })
    ready(['first', 'second', '/status'].map(text => chat.pass(text)))
  })
  assert.equal(chat.pass('early'), false, 'the session takes nothing yet')
  assert.deepEqual(await opened, [true, true, false])
  const turn = await running
  await tick()
  assert.match(turn.written[0], /User: one$/)
  assert.deepEqual(turn.written.slice(1), ['User: first', 'User: second'])
  assert.throws(() => chat.pass('sample-held-value-123456'), { name: 'SkillPackageError' })
  await turn.read(turn.written[0])
  await turn.read('User: first')
  await turn.read('User: second')
  await turn.result('done')
  assert.equal(turn.written.length, 3)
  turn.end(0)
  await answer
  assert.equal(chat.history.request, 'one\n\nfirst\n\nsecond')
})

test('Codex, agy, a Yammy turn and commands take no message', async t => {
  for (const provider of ['codex', 'agy']) {
    const { chat, start } = await played(t, { provider })
    const { turn, answer } = await start('one')
    assert.equal(turn.closed(), true)
    assert.equal(await chat.pass('more'), false)
    turn.end(1)
    await assert.rejects(answer)
  }
  const { chat, start } = await played(t)
  const { turn, answer } = await start('/gusta-yammy')
  assert.equal(await chat.pass('more'), false)
  await turn.result('done')
  assert.equal(turn.closed(), true)
  turn.end(0)
  await answer
  assert.equal(chat.history.request, '/gusta-yammy')
  const command = chat.turn('/config')
  assert.equal(await chat.pass('more'), false)
  await command
  const share = await start('/share what is this')
  assert.equal(await chat.pass('more'), false)
  await share.turn.result('settings')
  share.turn.end(0)
  assert.equal(await share.answer, 'settings')
  assert.equal(chat.history, undefined)
})

test('a stop while the turn asks for the Git author starts no tool (ARCH-25)', async t => {
  const controller = new AbortController()
  const { chat, turns, next } = await played(t, { identity: async () => { controller.abort(); return {} } })
  const started = next().then(() => 'started')
  const outcome = await Promise.race([chat.turn('one', controller.signal).catch(error => error.name), started])
  turns[0]?.end(0)
  assert.equal(outcome, 'AbortError')
})

test('a stopped or failed turn takes no more messages and reports no reading', async t => {
  const { chat, start } = await played(t)
  const controller = new AbortController()
  const { turn, answer } = await start('one', controller.signal)
  let reads = 0
  assert.equal(await chat.pass('more', () => reads++), true)
  controller.abort()
  assert.equal(await chat.pass('late'), false)
  await assert.rejects(answer, { name: 'AbortError' })
  assert.deepEqual([reads, chat.history, turn.closed()], [0, undefined, true])
  // One failed result fails the turn, whatever follows it.
  const failed = await start('two')
  await failed.turn.read(failed.turn.written[0])
  await chat.pass('more')
  await failed.turn.result('limit', { is_error: true })
  await failed.turn.read('User: more')
  await failed.turn.result('fine')
  failed.turn.end(0)
  await assert.rejects(failed.answer, /could not finish/)
  assert.equal(chat.history, undefined)
})

const writes = text => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
const opens = type => ({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type } } })

test('a stopped turn keeps the answers it finished and the text it was writing (WEB-25)', async t => {
  const { chat, start } = await played(t)
  const controller = new AbortController()
  const { turn, answer } = await start('one', controller.signal)
  await turn.read(turn.written[0])
  await chat.pass('more')
  await turn.send(writes('Looking.'))
  await turn.result('First answer.')
  await turn.read('User: more')
  for (const event of [opens('text'), writes('\tif (x)'), writes('\n'), opens('tool_use'), opens('text'), writes('Then ha')]) await turn.send(event)
  controller.abort()
  await assert.rejects(answer, { name: 'AbortError' })
  assert.equal(chat.written, 'First answer.\n\n\tif (x)\n\nThen ha')
  assert.equal(chat.unanswered, 'one\n\nmore')
  // The next turn holds nothing of this one, whatever ends it.
  const stopped = new AbortController()
  const second = await start('two', stopped.signal)
  stopped.abort()
  await assert.rejects(second.answer, { name: 'AbortError' })
  assert.equal(chat.written, undefined)
  const third = await start('three')
  await third.turn.send(writes('part'))
  await third.turn.result('whole')
  third.turn.end(0)
  assert.equal(await third.answer, 'whole')
  assert.equal(chat.written, undefined)
})

test('a failed turn keeps what its session wrote, with no text of the tool, for every tool', async t => {
  const failing = {
    claude: [writes('Half'), { type: 'result', subtype: 'success', is_error: true, session_id: 's1', result: 'API Error' }],
    codex: [{ type: 'thread.started', thread_id: 's1' }, ...['Half', 'more'].map(text => ({ type: 'item.completed', item: { type: 'agent_message', text } })), { type: 'turn.failed', error: { message: 'API Error' } }],
    agy: [{ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Half' } }, { event: 'result', result: { status: 'ERROR', response: 'API Error' } }],
  }
  for (const [provider, events] of Object.entries(failing)) {
    const { chat, start } = await played(t, { provider })
    const { turn, answer } = await start('one')
    for (const event of events) await turn.send(event)
    turn.end(1)
    await assert.rejects(answer, /could not finish/)
    assert.equal(chat.written, provider === 'codex' ? 'Half\n\nmore' : 'Half', provider)
  }
})

test('text with a secret is kept of no ended turn, written or finished', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef'
  const { chat, start } = await played(t, { env: { GEMINI_API_KEY: secret } })
  const controller = new AbortController()
  const { turn, answer } = await start('one', controller.signal)
  await turn.send(writes('The key is ' + secret.slice(0, 9)))
  await turn.send(writes(secret.slice(9)))
  controller.abort()
  await assert.rejects(answer, { name: 'AbortError' })
  assert.deepEqual([chat.unanswered, chat.written], ['one', undefined])
  const refused = await start('two')
  await refused.turn.send(writes('Reading.'))
  await refused.turn.result('It is ' + secret)
  refused.turn.end(0)
  await assert.rejects(refused.answer)
  assert.deepEqual([chat.unanswered, chat.written], ['two', undefined])
})

const joinedParts = (parts, field) => parts.flatMap(part => part[field] ?? []).join('\n\n')

test('a turn keeps each answer with the messages its session read before it (ARCH-13)', async t => {
  const open = []
  const { chat, start } = await played(t, { progress: (text, activity, after) => open.push(after) })
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  const before = []
  for (const text of ['two', 'three', 'four', 'five', 'six']) await chat.pass(text, written => before.push([text, written]))
  await turn.send(writes('Fir'))
  await turn.send(writes('st.'))
  await turn.result('First.')
  await turn.read('User: two')
  // Read before any text, and two in one event: they share the next answer.
  await turn.read('User: three')
  await turn.send(writes('Both.'))
  assert.equal(open.at(-1), 'Both.')
  await turn.result('Both.')
  await turn.read('User: four', 'User: five')
  // Text before a tool call is no answer. It is told as written before the read, and a finished answer replaces it.
  for (const event of [opens('text'), writes('Looking.'), opens('tool_use')]) await turn.send(event)
  await turn.read('User: six')
  for (const event of [opens('text'), writes('\tcode')]) await turn.send(event)
  assert.equal(open.at(-1), '\tcode')
  await turn.result('\tcode\n', { permission_denials: [{}] })
  assert.equal(turn.closed(), true)
  turn.end(0)
  const whole = await answer
  assert.match(whole, /^First\.\n\nBoth\.\n\n\tcode\n\nSome permissions were denied\./)
  assert.deepEqual(before, [['two', 'First.'], ['three', undefined], ['four', 'Both.'], ['five', undefined], ['six', 'Looking.']])
  const { request, answer: saved, parts } = chat.history
  assert.deepEqual(parts.map(part => part.messages), [['one'], ['two', 'three'], ['four', 'five', 'six']])
  assert.deepEqual([joinedParts(parts, 'messages'), joinedParts(parts, 'text')], [request, saved])
  assert.equal(saved, whole)
  assert.deepEqual(chat.parts, parts)
  // The next turn has one message, and nothing of this one.
  const next = await start('alone')
  await next.turn.result('yes')
  next.turn.end(0)
  await next.answer
  assert.deepEqual([chat.parts, 'parts' in chat.history], [undefined, false])
})

test('an ended turn keeps its parts, the last one with the text it was writing', async t => {
  const { chat, start } = await played(t)
  const controller = new AbortController()
  const { turn, answer } = await start('one', controller.signal)
  await turn.read(turn.written[0])
  for (const text of ['two', 'three', 'unread']) await chat.pass(text)
  await turn.result('First.')
  await turn.read('User: two')
  for (const event of [opens('text'), writes('Looking.'), opens('tool_use')]) await turn.send(event)
  await turn.read('User: three')
  await turn.send(opens('text'))
  await turn.send(writes('Then ha'))
  controller.abort()
  await assert.rejects(answer, { name: 'AbortError' })
  assert.deepEqual(untimed(chat.parts), [{ messages: ['one'], text: 'First.' }, { messages: ['two'], text: 'Looking.' }, { messages: ['three'], text: 'Then ha' }])
  assert.equal(chat.written, joinedParts(chat.parts, 'text'))
  // A failed result keeps what was written, where it was written. The last message can be without text.
  const failed = await start('one')
  await failed.turn.read(failed.turn.written[0])
  await chat.pass('two')
  await failed.turn.send(writes('Half'))
  await failed.turn.result('API Error', { is_error: true })
  await failed.turn.read('User: two')
  failed.turn.end(1)
  await assert.rejects(failed.answer)
  assert.deepEqual(chat.parts, [{ messages: ['one'], text: 'Half' }, { messages: ['two'] }])
  // The answer of a later part leaves the text that was told with a read, and its messages, where they were.
  const later = await start('one')
  await later.turn.read(later.turn.written[0])
  const told = []
  for (const text of ['two', 'three']) await chat.pass(text, before => told.push(before))
  for (const event of [opens('text'), writes('Looking.'), opens('tool_use')]) await later.turn.send(event)
  await later.turn.read('User: two')
  await later.turn.result('Second.')
  await later.turn.read('User: three')
  later.turn.end(1)
  await assert.rejects(later.answer)
  assert.deepEqual(told, ['Looking.', 'Second.'])
  assert.deepEqual(untimed(chat.parts), [{ messages: ['one'], text: 'Looking.' }, { messages: ['two'], text: 'Second.' }, { messages: ['three'] }])
  assert.equal(chat.written, 'Looking.\n\nSecond.')
  // Nothing written: the messages are still told apart.
  const silent = await start('one')
  await silent.turn.read(silent.turn.written[0])
  await chat.pass('two')
  await silent.turn.read('User: two')
  silent.turn.end(1)
  await assert.rejects(silent.answer)
  assert.deepEqual([chat.unanswered, chat.written, chat.parts], ['one\n\ntwo', undefined, [{ messages: ['one', 'two'] }]])
})

test('a part that holds a secret is neither told nor kept', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef'
  const { chat, start } = await played(t, { env: { GEMINI_API_KEY: secret } })
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  const before = []
  for (const text of ['two', 'three']) await chat.pass(text, written => before.push(written))
  await turn.result('First.')
  await turn.read('User: two')
  await turn.send(writes('The key is ' + secret.slice(0, 9)))
  await turn.send(writes(secret.slice(9)))
  await turn.read('User: three')
  await turn.send(writes('Then ha'))
  turn.end(1)
  await assert.rejects(answer)
  assert.deepEqual(before, ['First.', undefined])
  assert.deepEqual(untimed(chat.parts), [{ messages: ['one'], text: 'First.' }, { messages: ['two'] }, { messages: ['three'], text: 'Then ha' }])
})

test('a secret that is still being written is neither told with a read nor kept, also between terminal codes', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef', begun = secret.slice(0, -1)
  const coloured = [...begun].map(letter => `\x1b[3${letter.charCodeAt(0) % 8}m${letter}\x1b[0m`).join('')
  const { chat, start } = await played(t, { env: { GEMINI_API_KEY: secret } })
  for (const piece of [begun, coloured, coloured + '\x1b[3', [...begun].join('\t'), begun + '\n']) {
    const { turn, answer } = await start('one')
    await turn.read(turn.written[0])
    const before = []
    await chat.pass('two', written => before.push(written))
    await turn.send(writes('The key is ' + piece))
    assert.equal(chat.openText('The key is ' + piece), 'The key is ', JSON.stringify(piece))
    await turn.read('User: two')
    await turn.send(writes('Then ' + piece))
    turn.end(1)
    await assert.rejects(answer)
    assert.deepEqual(before, ['The key is'])
    assert.deepEqual(untimed(chat.parts), [{ messages: ['one'], text: 'The key is' }, { messages: ['two'], text: 'Then' }])
    assert.equal(chat.written, 'The key is\n\nThen')
  }
  // Every frame of a coloured secret that arrives letter by letter, then what follows an ordinary coloured text.
  const text = 'The key is ' + coloured + secret.at(-1)
  for (let end = 0; end <= text.length; end++) assert.doesNotMatch(chat.openText(text.slice(0, end)), /gemini-t/)
  assert.equal(chat.openText('\tOne \x1b[1mbold\x1b[0m word\n'), '\tOne bold word\n')
  assert.equal(chat.openText('A gemini-test-\x1b[1mmodel'), 'A gemini-test-model')
  // A finished answer is whole: it can name the beginning of a key.
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await chat.pass('two')
  await turn.result('It begins with gemini-test')
  await turn.read('User: two')
  await turn.result('Done.')
  turn.end(0)
  await answer
  assert.deepEqual(untimed(chat.parts), [{ messages: ['one'], text: 'It begins with gemini-test' }, { messages: ['two'], text: 'Done.' }])
})

// The progress of a played turn as the two kinds of client are sent it: the text after the last read, and all of it.
async function watched(t, options) {
  const frames = []
  const { chat, start } = await played(t, { ...options, progress: (text, activity, open) => frames.push([chat.openText(open, open), chat.openText(text, open)]) })
  return { chat, start, frames }
}

test('a secret that a read splits is sent and kept nowhere, however it is written (ARCH-13, WEB-25)', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef', lead = 'The key is '
  const { chat, start, frames } = await watched(t, { env: { GEMINI_API_KEY: secret } })
  const plain = text => [...text], coloured = text => [...text].map(letter => `\x1b[1m${letter}\x1b[0m`)
  // Each case: what is written before, between and after the reads.
  const cases = [
    ...[3, 7, 8, 20, 33].map(at => [plain(secret.slice(0, at)), plain(secret.slice(at))]),
    [coloured(secret.slice(0, 8)), coloured(secret.slice(8))],
    [plain([...secret.slice(0, 8)].join('\t') + '\t'), plain([...secret.slice(8)].join('\t'))],
    // The read comes in the middle of a terminal code, and in the middle of one that takes the next letter as its end.
    [[...plain(secret.slice(0, 8)), '\x1b[3'], ['1m', ...plain(secret.slice(8))]],
    [[...plain(secret.slice(0, 11)), '\x1b[3'], plain(secret.slice(11))],
    // A code that takes the first letter of the secret as its end.
    [['\x1b[3' + secret.slice(0, 9)], plain(secret.slice(9))],
    [plain(secret.slice(0, 5)), plain(secret.slice(5, 9)), plain(secret.slice(9, 20)), plain(secret.slice(20))],
  ]
  for (const pieces of cases) {
    const name = JSON.stringify(pieces.map(piece => piece.join('')))
    frames.length = 0
    const { turn, answer } = await start('one'), told = []
    await turn.read(turn.written[0])
    await turn.send(writes(lead))
    for (const [index, piece] of pieces.entries()) {
      if (index) {
        await chat.pass('more ' + index, before => told.push(before))
        await turn.read('User: more ' + index)
      }
      for (const text of piece) await turn.send(writes(text))
    }
    turn.end(1)
    await assert.rejects(answer)
    // As in a turn without a read, no text ever has more than the seven letters that cannot be told from a word. Next to them
    // stand only the words before the secret and the rest of a split terminal code.
    const letters = text => text.replace(lead.trim(), '').replace('1m', '').replace(/\s/g, '')
    for (const text of [...frames.flat(), ...told.filter(Boolean)]) assert.ok(secret.slice(0, 7).includes(letters(text)), name + ': ' + JSON.stringify(text))
    assert.ok(told.map(text => letters(text ?? '')).join('').length <= 7, name)
    assert.equal(frames.at(-1).join(''), '', name)
    assert.ok(chat.parts.every(part => !part.text), name)
    assert.equal(chat.written, undefined, name)
  }
})

test('a secret that is still being written across reads is held from its first letter, and what a read told stays', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef'
  const { chat, start, frames } = await watched(t, { env: { GEMINI_API_KEY: secret } })
  const run = async (...pieces) => {
    const { turn, answer } = await start('one'), told = []
    await turn.read(turn.written[0])
    for (const [index, piece] of pieces.entries()) {
      if (index) {
        await chat.pass('more ' + index, before => told.push(before))
        await turn.read('User: more ' + index)
      }
      await turn.send(writes(piece))
    }
    turn.end(1)
    await assert.rejects(answer)
    return { told, texts: chat.parts.map(({ text }) => text), last: frames.at(-1) }
  }
  assert.deepEqual(await run('It is ' + secret.slice(0, 5), secret.slice(5, 9), secret.slice(9, 30)), { told: ['It is gemin', undefined], texts: ['It is', undefined, undefined], last: ['', 'It is '] })
  assert.equal(chat.written, 'It is')
  // What goes on as other text is shown again. The letters that were held when the message was read are not.
  assert.deepEqual(await run('It is ' + secret.slice(0, 12), 'and more'), { told: ['It is'], texts: ['It is', 'and more'], last: ['and more', 'It is gemini-test-and more'] })
  // A value that a tool call splits is one value too, in the kept text as on the screen.
  const { turn, answer } = await start('one')
  for (const event of [opens('text'), writes('It is ' + secret.slice(0, 15)), opens('tool_use'), opens('text'), writes(secret.slice(15))]) await turn.send(event)
  turn.end(1)
  await assert.rejects(answer)
  assert.deepEqual([chat.written, frames.at(-1)], [undefined, ['', '']])
})

test('a finished turn fails on a whole secret that a read split, and on nothing less', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef'
  const { chat, start } = await watched(t, { env: { GEMINI_API_KEY: secret } })
  const run = async (before, after) => {
    const { turn, answer } = await start('one')
    await turn.read(turn.written[0])
    await chat.pass('two')
    for (const event of before) await turn.send(event)
    await turn.read('User: two')
    await turn.result(after)
    turn.end(0)
    return answer
  }
  const result = text => ({ type: 'result', subtype: 'success', session_id: 's1', result: text })
  // Both halves are answers, or the first one is text before a tool call that the answer leaves out.
  for (const before of [[result('It is ' + secret.slice(0, 9))], [opens('text'), writes('It is ' + secret.slice(0, 9)), opens('tool_use')]]) {
    await assert.rejects(run(before, secret.slice(9)))
    assert.deepEqual([chat.written, chat.parts], [undefined, [{ messages: ['one'] }, { messages: ['two'] }]])
  }
  assert.equal(await run([result('It begins with ' + secret.slice(0, 12))], 'Done.'), `It begins with ${secret.slice(0, 12)}\n\nDone.`)
  assert.deepEqual(untimed(chat.parts), [{ messages: ['one'], text: 'It begins with ' + secret.slice(0, 12) }, { messages: ['two'], text: 'Done.' }])
})

test('a private key block goes on after a read until its end line', async t => {
  const { chat, start, frames } = await watched(t)
  const { turn, answer } = await start('one'), told = []
  await turn.read(turn.written[0])
  for (const text of ['two', 'three']) await chat.pass(text, before => told.push(before))
  await turn.send(writes('-----BEGIN PRIVATE KEY-----\nMIIEsample'))
  await turn.read('User: two')
  await turn.send(writes('0123456789'))
  assert.deepEqual(frames.at(-1), ['', ''])
  await turn.send(writes('\n-----END PRIVATE KEY-----'))
  await turn.read('User: three')
  await turn.send(writes('Done'))
  assert.deepEqual(frames.at(-1), ['Done', ''])
  turn.end(1)
  await assert.rejects(answer)
  assert.deepEqual([told, chat.parts], [[undefined, undefined], [{ messages: ['one'] }, { messages: ['two'] }, { messages: ['three'], text: 'Done' }]])
})

test('a finished answer that replaces the beginning of a secret does not hide it from the check after a read', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef', body = 'MIIEsample0123456789'
  const { chat, start, frames } = await watched(t, { env: { GEMINI_API_KEY: secret } })
  // Streams `before` around a tool call, finishes `answered`, and writes `after` once the passed message is read.
  const begin = async (before, answered, after) => {
    frames.length = 0
    const { turn, answer } = await start('one'), told = []
    await turn.read(turn.written[0])
    for (const text of ['two', 'three']) await chat.pass(text, text => told.push(text))
    for (const text of before) for (const event of [opens('text'), writes(text), opens('tool_use')]) await turn.send(event)
    await turn.result(answered)
    await turn.read('User: two')
    const read = frames.length
    for (const text of after) await turn.send(writes(text))
    return { turn, answer, told, later: () => frames.slice(read).flat() }
  }
  const key = '-----BEGIN PRIVATE KEY-----\n' + body.slice(0, 10)
  // The answer was streamed after the tool call, or came with the result alone.
  for (const before of [[key, 'Done.'], [key]]) {
    const { turn, answer, told, later } = await begin(before, 'Done.', [body.slice(10, 15), body.slice(15)])
    assert.ok(later().length && later().every(text => !text), JSON.stringify(later()))
    await turn.send(writes('\n-----END PRIVATE KEY-----'))
    assert.deepEqual(frames.at(-1), ['', ''])
    await turn.read('User: three')
    await turn.send(writes('Fine'))
    assert.deepEqual(frames.at(-1), ['Fine', ''])
    turn.end(1)
    await assert.rejects(answer)
    assert.deepEqual([told, chat.written], [[undefined, undefined], undefined])
    assert.deepEqual(chat.parts, [{ messages: ['one'] }, { messages: ['two'] }, { messages: ['three'], text: 'Fine' }])
  }
  // Stopped before the end line comes.
  const cut = await begin([key, 'Done.'], 'Done.', [body.slice(10)])
  cut.turn.end(1)
  await assert.rejects(cut.answer)
  assert.deepEqual([chat.written, chat.parts], [undefined, [{ messages: ['one'] }, { messages: ['two'] }]])
  // The answer is the middle of a value that a tool call and a read split.
  const middle = await begin(['It is ' + secret.slice(0, 6), secret.slice(6, 12)], secret.slice(6, 12), [secret.slice(12, 20), secret.slice(20)])
  assert.ok(middle.later().every(text => ['', 'It is '].includes(text)), JSON.stringify(middle.later()))
  middle.turn.end(1)
  await assert.rejects(middle.answer)
  assert.deepEqual([middle.told, chat.written, chat.parts], [[undefined], undefined, [{ messages: ['one'] }, { messages: ['two'] }]])
  // A finished turn fails when an answer has a part of the split value.
  const finished = await begin([key, 'Done.'], 'Done.', [])
  await finished.turn.result(body.slice(10) + '\n-----END PRIVATE KEY-----')
  finished.turn.end(0)
  await assert.rejects(finished.answer)
  // What an answer replaced is neither told nor kept, and a whole secret in it hides no answer.
  const clean = await begin(['Looking for ' + secret, 'Done.'], 'Done.', ['More'])
  assert.equal(frames.at(-1)[0], 'More')
  clean.turn.end(1)
  await assert.rejects(clean.answer)
  assert.deepEqual([clean.told, chat.written, untimed(chat.parts)], [['Done.'], 'Done.\n\nMore', [{ messages: ['one'], text: 'Done.' }, { messages: ['two'], text: 'More' }]])
})

test('the end of a secret stays out of the progress of agy and Codex, which have only the end of the text', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef', env = { GEMINI_API_KEY: secret }
  const agy = await watched(t, { provider: 'agy', env }), first = await agy.start('one')
  const add = text => first.turn.send({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } })
  await add('It is ' + secret)
  await add('a'.repeat(12000 - 10))
  assert.deepEqual(agy.frames.at(-1), ['', ''])
  await add('a'.repeat(10))
  assert.deepEqual(agy.frames.at(-1), Array(2).fill('a'.repeat(12000)))
  first.turn.end(1)
  await assert.rejects(first.answer)
  const codex = await watched(t, { provider: 'codex', env }), second = await codex.start('one')
  for (const text of ['It is ' + secret.slice(0, 9), secret.slice(9), 'Done']) await second.turn.send({ type: 'item.completed', item: { type: 'agent_message', text } })
  assert.deepEqual(codex.frames.map(([open]) => open), ['It is ', '', 'Done'])
  second.turn.end(1)
  await assert.rejects(second.answer)
})

// A chat that plays every process: `reply(args)` gives the events of each start. A read of the own model is a start too.
async function switching(t, provider, reply) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const starts = [], notices = [], models = []
  const spawn = (command, args) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
    const start = { args, prompt: '' }
    starts.push(start)
    child.stdin.setEncoding('utf8').on('data', chunk => { start.prompt += chunk })
    setImmediate(() => {
      for (const event of reply(args)) child.stdout.write(JSON.stringify(event) + '\n')
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  const env = { PATH: process.env.PATH }
  const coordinator = cliCoordinator({ root, provider, access: 'bypass', language: 'en', env, spawn, progress() {}, onModel: model => models.push(model), notify: text => notices.push(text) })
  // The store knows the earlier turns, as in a saved conversation.
  const history = []
  let last
  const chat = createChat({ root, provider, env, coordinator, conversation: { context: async () => ({ history, last }) } })
  return { coordinator, starts, notices, models, async turn(text, choice) {
    coordinator.use(choice)
    const from = starts.length
    models.length = 0
    const answer = await chat.turn(text, new AbortController().signal)
    history.push({ request: text, answer })
    last = chat.history.id
    return starts.slice(from)
  } }
}
const OWN_READ = { claude: '/usage', codex: 'app-server' }
const RESUME = { claude: ['--resume', 's1'], codex: ['resume', 's1'], agy: ['--conversation', 's1'] }
const DONE = {
  claude: [{ type: 'system', subtype: 'init', model: 'reported' }, { type: 'result', subtype: 'success', session_id: 's1', result: 'ok' }],
  codex: [{ type: 'thread.started', thread_id: 's1' }, { type: 'item.completed', item: { type: 'error', message: 'model changed', severity: 'warning' } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }, { type: 'turn.completed' }],
  agy: [{ event: 'init', init: {} }, { event: 'result', result: { conversation_id: 's1', status: 'SUCCESS', response: 'ok' } }],
}
const OWN = {
  claude: [{ type: 'system', subtype: 'init', model: 'own-model' }],
  codex: [{ id: 1, result: {} }, { id: 2, result: { config: { model: 'own-model' } } }],
}
const modelOf = ({ args }) => args.includes('--model') ? args[args.indexOf('--model') + 1] : undefined
const sessionOf = (provider, { args }) => args.includes(RESUME[provider][0]) ? args[args.indexOf(RESUME[provider][0]) + 1] : undefined

for (const provider of ['claude', 'codex', 'agy']) {
  test(`${provider}: a changed choice goes on in the same native session, and automatic returns to the tool's own setting`, async t => {
    const chat = await switching(t, provider, args => args.includes(OWN_READ[provider]) ? OWN[provider] : DONE[provider])
    const [first] = await chat.turn('one')
    assert.deepEqual([modelOf(first), sessionOf(provider, first)], [undefined, undefined])
    assert.deepEqual(chat.models, provider === 'claude' ? ['reported'] : [])
    for (const model of ['model-a', 'model-b']) {
      const [next, ...more] = await chat.turn('go on', model)
      assert.deepEqual([modelOf(next), sessionOf(provider, next), more], [model, 's1', []])
      assert.doesNotMatch(next.prompt, /Prior conversation|You coordinate GUSTA/)
      assert.deepEqual(chat.models, [model])
    }
    const back = await chat.turn('automatic', null)
    if (provider === 'agy') {
      assert.deepEqual(back.map(modelOf), [undefined])
      assert.deepEqual(chat.models, [])
    } else {
      assert.equal(back.length, 2)
      assert.ok(back[0].args.includes(OWN_READ[provider]) && !sessionOf(provider, back[0]))
      assert.equal(modelOf(back[1]), 'own-model')
      assert.equal(chat.models[0], 'own-model')
    }
    assert.equal(sessionOf(provider, back.at(-1)), 's1')
    assert.doesNotMatch(back.at(-1).prompt, /Prior conversation|You coordinate GUSTA/)
    // It runs the own model now, so nothing is read or named again.
    assert.deepEqual((await chat.turn('still automatic', null)).map(modelOf), [undefined])
    assert.deepEqual(chat.notices, [])
  })
}

test('a coordinator without a choice names no model and reads none', async t => {
  for (const provider of ['claude', 'codex', 'agy']) {
    const chat = await switching(t, provider, () => DONE[provider])
    for (const text of ['one', 'two']) assert.deepEqual((await chat.turn(text)).map(modelOf), [undefined])
  }
})

test('an own model that cannot be read leaves the session on its last model with one notice', async t => {
  let readable = false
  const chat = await switching(t, 'claude', args => args.includes('/usage') ? readable ? OWN.claude : [] : DONE.claude)
  await chat.turn('one', 'model-a')
  for (const text of ['two', 'three']) {
    const [, turn] = await chat.turn(text, null)
    assert.deepEqual([modelOf(turn), sessionOf('claude', turn)], [undefined, 's1'])
  }
  assert.equal(chat.notices.length, 1)
  assert.match(chat.notices[0], /stays on model-a/)
  readable = true
  assert.equal(modelOf((await chat.turn('four', null))[1]), 'own-model')
  assert.equal(chat.notices.length, 1)
})

test('a new native session after a choice starts on the own setting without reading it', async t => {
  const chat = await switching(t, 'claude', () => DONE.claude)
  await chat.turn('one', 'model-a')
  chat.coordinator.clear()
  const starts = await chat.turn('two', null)
  assert.deepEqual(starts.map(start => [modelOf(start), sessionOf('claude', start)]), [[undefined, undefined]])
  assert.match(starts[0].prompt, /Prior conversation/)
})

test('a change during a turn waits for the next one, and a Yammy turn uses the choice', async t => {
  const { chat, coordinator, store, start } = await played(t, { model: 'model-a' })
  const { turn, answer } = await start('one')
  coordinator.use('model-b')
  assert.equal(await chat.pass('more'), true)
  await turn.read(turn.written[0], 'User: more')
  await turn.result('done')
  turn.end(0)
  await answer
  assert.equal(modelOf(turn), 'model-a')
  store.last = chat.history.id
  const yammy = await start('/gusta-yammy')
  assert.deepEqual([modelOf(yammy.turn), sessionOf('claude', yammy.turn)], ['model-b', 's1'])
  await yammy.turn.result('done')
  yammy.turn.end(0)
  await yammy.answer
})

// T483
const clockOf = (...times) => () => times.length > 1 ? times.shift() : times[0]

test('an answer after the end of background work is a part of its own with its time (ARCH-13)', async t => {
  const seen = []
  const { chat, coordinator, start } = await played(t, { now: clockOf('2026-01-01T10:00:00.000Z', '2026-01-01T10:05:00.000Z'),
    progress: (text, activity, open, answered) => seen.push([open, answered]) })
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await turn.send(running('a'))
  await turn.send(writes('Started.'))
  await turn.result('Started.\n\n```choices\nwait\nstop\n```')
  assert.equal(turn.closed(), false)
  // The answer has ended and nothing follows it yet.
  assert.deepEqual(seen.at(-1), ['', true])
  assert.equal(chat.endedAnswer().at, '2026-01-01T10:00:00.000Z')
  await turn.send(running())
  await turn.send(begins)
  await turn.send(writes('It is done.'))
  assert.deepEqual(seen.at(-1), ['It is done.', false])
  // The running turn has two answers.
  assert.deepEqual(coordinator.parts.map(({ messages, text }) => [messages, text]), [[1, 'Started.\n\n```choices\nwait\nstop\n```'], [0, 'It is done.']])
  await turn.result('It is done.')
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'Started.\n\n```choices\nwait\nstop\n```\n\nIt is done.')
  const { parts, starts } = chat.history
  assert.deepEqual(parts, [{ messages: ['one'], text: 'Started.\n\n```choices\nwait\nstop\n```', at: '2026-01-01T10:00:00.000Z' },
    { messages: [], text: 'It is done.', at: '2026-01-01T10:05:00.000Z' }])
  assert.ok(!parts[0].text.includes(parts[1].text) && !parts[1].text.includes(parts[0].text))
  assert.deepEqual(starts, ['2026-01-01T10:00:00.000Z'])
})

test('a turn that ends behind its answer without another word has that one answer, as before', async t => {
  const { chat, start } = await played(t)
  const { turn, answer } = await start('one')
  await turn.read(turn.written[0])
  await turn.send(running('a'))
  await turn.result('Started.')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await turn.send(running())
  t.mock.timers.tick(5000)
  assert.equal(turn.closed(), true)
  turn.end(0)
  assert.equal(await answer, 'Started.')
  assert.deepEqual([chat.parts, 'parts' in chat.history], [undefined, false])
})

test('an answer that no message brought is checked for secrets as any part is', async t => {
  const secret = 'gemini-test-secret-0123456789abcdef'
  const play = async (written, now) => {
    const { chat, start } = await played(t, { env: { GEMINI_API_KEY: secret }, now: clockOf(now) })
    const { turn, answer } = await start('one')
    await turn.read(turn.written[0])
    await turn.send(running('a'))
    await turn.result('Started.')
    await turn.send(running())
    await turn.send(begins)
    for (const text of written) await turn.send(writes(text))
    turn.end(1)
    await assert.rejects(answer)
    return chat
  }
  const first = { messages: ['one'], text: 'Started.', at: '2026-01-01T10:00:00.000Z' }
  // The beginning of a secret is held back, and a whole one costs its part.
  assert.deepEqual((await play(['Half ' + secret.slice(0, 12)], first.at)).parts, [first, { messages: [], text: 'Half' }])
  const whole = await play(['The key is ' + secret.slice(0, 9), secret.slice(9)], first.at)
  assert.deepEqual([whole.parts, whole.written], [undefined, undefined])
})

// ARCH-39
test('a conversation with the owner learns how to record a standing instruction, the lobby does not', async t => {
  const { learnedNote } = await import('../src/tui-coordinator.mjs')
  const { LEARNED_LIMITS } = await import('../src/learned-defaults.mjs')
  for (const part of ["the owner's own message", 'compare it by meaning with the `candidates` given above first', 'gusta taste note --repeat <id>', "gusta taste note --line '<instruction>'",
    "in the owner's language, without a credential or personal data", 'Do what the command prints.']) assert.ok(learnedNote.includes(part), part)
  for (const number of Object.values(LEARNED_LIMITS)) assert.doesNotMatch(learnedNote, new RegExp(`\\b${number}\\b`))
  assert.doesNotMatch(learnedNote, /\d|three|third/i)
  const [first, second] = await conversation(t)
  assert.ok(first.prompt.includes(learnedNote))
  assert.ok(!second.prompt.includes(learnedNote))
  // The terminal's Chat passes no access and runs at plan: every access gets the rule, and without Bypass which access records.
  const denied = /^.*Do what the command prints\. (Run gusta as node ".*gusta\.mjs"\. )?If this access denies the command, record nothing, tell the owner once that Bypass access records a standing instruction, and go on with the request\.$/m
  assert.doesNotMatch(first.prompt, denied)
  for (const access of [undefined, 'plan', 'acceptEdits']) {
    const [opening, next] = await conversation(t, { access })
    assert.ok(opening.prompt.includes(learnedNote), access)
    assert.match(opening.prompt, denied, access)
    assert.ok(!next.prompt.includes(learnedNote), access)
    // Each prompt names the CLI once: with acceptEdits the settings rule has it already.
    assert.equal(opening.prompt.split('Run gusta as node ').length, 2, access)
  }
  const [lobby] = await conversation(t, { instructions: 'You are the lobby.' })
  assert.ok(!lobby.prompt.includes(learnedNote))
  assert.doesNotMatch(lobby.prompt, /GUSTA context/)
})

test('a conversation outside the server gets one conversation id for all its turns, one under the server keeps its own', async t => {
  const environments = []
  const launch = (command, args, options) => { environments.push(options.env); return spawn(command, args, options) }
  const turns = async (extra = {}) => {
    environments.length = 0
    await conversation(t, { spawn: launch }, { ...underBothNames({ [ENV.conversation]: undefined }), GUSTA_CONVERSATION: undefined, ...extra })
    return environments.map(env => env.GUSTA_CONVERSATION)
  }
  const [one, two] = await turns()
  assert.match(one, /^[\w.:-]{1,80}$/)
  assert.equal(two, one)
  assert.notEqual((await turns())[0], one)
  const own = '11111111-2222-3333-4444-555555555555'
  for (const name of envNames(ENV.conversation)) {
    assert.deepEqual(await turns({ [name]: own }), [undefined, undefined], name)
    // Its session has that id under both names, also where an older version gave this one the former name alone.
    assert.deepEqual(environments.map(env => [env.GUSTA_WEB_CONVERSATION, env.GUSTA_HYPER_CONVERSATION]), [[own, own], [own, own]], name)
  }
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-coordinator-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { env } = await fakeCoordinator(root, 'claude')
  withoutMark(env)
  for (const name of envNames(ENV.conversation)) delete env[name]
  environments.length = 0
  const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env, spawn: launch })
  await coordinator.ask('one', undefined, new AbortController().signal)
  coordinator.clear()
  await coordinator.ask('two', undefined, new AbortController().signal)
  assert.notEqual(environments[0].GUSTA_CONVERSATION, environments[1].GUSTA_CONVERSATION)
  // A saved conversation is counted by its own id: opened again, by the coordinator of another account (src/embedded-chat.mjs opens one with the same options), after a failed turn and after /clear.
  const saved = { id: '22222222-3333-4444-5555-666666666666' }
  const failing = (command, args, options) => { environments.push(options.env); return spawn(process.execPath, ['-e', 'process.exit(3)'], options) }
  environments.length = 0
  for (const options of [{}, {}, { spawn: failing }]) {
    const again = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env, spawn: launch, conversation: saved, ...options })
    await again.ask('one', undefined, new AbortController().signal).catch(() => {})
    again.clear()
    await again.ask('two', undefined, new AbortController().signal).catch(() => {})
  }
  assert.deepEqual(environments.map(env => env.GUSTA_CONVERSATION), Array(6).fill(saved.id))
  assert.deepEqual(await turns({ [ENV.conversation]: own }), [undefined, undefined])
})
