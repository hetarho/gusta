import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { fakeGoogle } from './helpers/google-fixture.mjs'
import { cli, fixture, commit, execute } from './helpers/work-fixture.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { installSkills } from '../src/installer.mjs'
import { startWork, workStatus } from '../src/work-groups.mjs'
import { editorChat, checkChatFolder } from '../src/editor-chat.mjs'
import { chatDecoder, chatFrame } from '../src/chat-frames.mjs'

async function project(t) {
  const { root, temporary } = await fixture(t)
  const old = process.env.XDG_CONFIG_HOME
  const oldState = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(temporary, 'state')
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    if (oldState === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = oldState
    if (old === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = old
  })
  await vibeSettings({ root, set: ['session-push=false', 'coord-push=false', 'orchestrator=off'] })
  await commit(root)
  const env = { ...process.env }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT']) delete env[key]
  const events = []
  return { targetRoot: root, env, events, emit: event => events.push(event) }
}

test('the framed editor protocol handles split lines, Unicode, terminal control codes and hostile text as data', () => {
  const messages = []
  const decode = chatDecoder(message => messages.push(message))
  const payload = { type: 'send', text: "한글\r\n$(exit 1); ' <svg onload=alert()>\x1b]633;D\x07" }
  const frame = chatFrame(payload)
  assert.match(frame, /^GUSTA1_[\w-]+$/)
  for (const character of 'shell\r\n\x1b]633;C\x07' + frame + '\r\n') decode(character)
  decode(frame + '\r' + frame + '\n')
  assert.deepEqual(messages, [payload, payload, payload])
  assert.throws(() => decode('GUSTA1_invalid!\n'))
  assert.throws(() => decode('a'.repeat(1100000)))
  assert.throws(() => chatFrame({ type: 'send', text: 'a'.repeat(900000) }))
})

test('chat is scoped to its working directory, is not recursive and selects only supported providers', async t => {
  const setup = await project(t)
  await checkChatFolder(setup.targetRoot, setup.targetRoot)
  await assert.rejects(checkChatFolder(path.dirname(setup.targetRoot), setup.targetRoot), /다릅니다/)
  await assert.rejects(checkChatFolder('.', setup.targetRoot))
  await assert.rejects(editorChat({ ...setup, env: { GUSTA_ROLE: 'worker' } }), /다시 열/)
  await assert.rejects(editorChat({ ...setup, provider: 'arbitrary' }), /도구/)
  const session = await editorChat(setup)
  assert.equal(setup.events[0].provider, null)
  await session.receive({ type: 'send', text: 'hello' })
  assert.equal(setup.events.at(-1).error, true)
  await session.receive({ type: 'send', text: '/board' })
  assert.match(setup.events.at(-1).text, /T001/)
  await session.receive({ type: 'send', text: '/start sample T001' })
  const { approval } = setup.events.at(-1)
  assert.equal(approval.action, 'start')
  await session.receive({ type: 'send', text: '/approve' })
  await session.receive({ type: 'decision', id: 'stale', approve: true })
  assert.deepEqual((await workStatus(setup)).groups, [])
  await session.receive({ type: 'decision', id: approval.id, approve: false })
  assert.equal(setup.events.at(-1).approval, null)
  await session.receive({ type: 'send', text: '/start sample T001' })
  assert.notEqual(setup.events.at(-1).approval.id, approval.id)
  await session.receive({ type: 'decision', id: approval.id, approve: true })
  assert.deepEqual((await workStatus(setup)).groups, [])
  const { id } = setup.events.at(-1).approval
  await Promise.all([true, true].map(approve => session.receive({ type: 'decision', id, approve })))
  assert.equal(setup.events.at(-1).completed?.work, 'sample', setup.events.at(-1).text)
  assert.deepEqual((await workStatus(setup)).groups.map(g => g.id), ['sample'])
  const count = setup.events.length
  session.dispose()
  await session.receive({ type: 'send', text: '/board' })
  assert.equal(setup.events.length, count)
})

test('streaming coordinator resumes, isolates local data and reports each approved scout independently', async t => {
  const setup = await project(t)
  const { targetRoot: root, events } = setup
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  const session = await editorChat({ ...setup, env, provider: 'claude' })
  const send = text => session.receive({ type: 'send', text })
  await send('question')
  assert.ok(events.some(e => e.type === 'progress' && e.text === 'partial'))
  await send('/board')
  await send('more')
  assert.doesNotMatch((await calls())[1].prompt, /T001/)
  assert.ok((await calls())[1].args.includes('--resume'))
  await send('/scout claude,codex inspect')
  const { approval } = events.at(-1)
  assert.ok(approval, events.at(-1).text)
  assert.equal((await calls()).length, 2)
  await session.receive({ type: 'decision', id: approval.id, approve: true })
  assert.equal(events.at(-1).canShare, true)
  for (const slot of [1, 2]) assert.deepEqual(events.filter(e => e.type === 'scout' && e.slot === slot).map(e => e.status), ['running', 'completed'])
  assert.equal((await calls()).length, 4)
  await send('/share')
  assert.match((await calls()).at(-1).prompt, /claude report.*codex report/)
  assert.doesNotMatch(JSON.stringify(events), /private log|private event/)
  const request = send('wait')
  for (let attempt = 0; (await calls()).length < 6; attempt++) {
    assert.ok(attempt < 200, 'CLI never received request')
    await delay(25)
  }
  await session.receive({ type: 'interrupt' })
  await request
  assert.match(events.at(-1).text, /Request stopped/)
  assert.equal(events.at(-1).error, true)
  session.dispose()
})

test('the project host offers model IDs only and preserves explicit models across chat, investigation and cross-check', async t => {
  const setup = await project(t)
  const { targetRoot, events } = setup
  const { env, calls } = await fakeCoordinator(targetRoot, 'claude')
  await fakeCoordinator(targetRoot, 'codex')
  for (const model of ['--help', 'a,b', '../file', 'a b', 'foo\nbar', 'sk-test', 1]) {
    await assert.rejects(editorChat({ ...setup, provider: 'claude', model }), /모델/)
  }
  for (const [provider, model] of [['codex', 'test-coder'], ['claude', 'sonnet']]) {
    const session = await editorChat({ ...setup, env, provider, model })
    t.after(() => session.dispose())
    assert.equal(events.at(-2).model, model)
    assert.ok(events.at(-2).modelSelection)
    await session.receive({ type: 'models' })
    const catalog = events.at(-1)
    assert.deepEqual(catalog.models.codex, ['test-coder'])
    assert.ok(catalog.models.claude.includes('sonnet'))
    assert.doesNotMatch(JSON.stringify(catalog), /private login/)
    const send = text => session.receive({ type: 'send', text })
    await send('one')
    await send('two')
    const selected = () => calls().then(rows => rows.slice(-2).map(({ args }) => args[args.indexOf('--model') + 1]))
    assert.deepEqual(await selected(), [model, model])
    if (provider === 'claude') {
      for (const command of ['/scout claude:sonnet,codex:test-coder inspect', '/crosscheck']) {
        await send(command)
        const { approval } = events.at(-1)
        assert.match(approval.preview, /claude · sonnet/)
        assert.match(approval.preview, /codex · test-coder/)
        await session.receive({ type: 'decision', id: approval.id, approve: true })
        assert.deepEqual((await selected()).sort(), ['sonnet', 'test-coder'])
      }
    }
    session.dispose()
  }
})

test('only explicit editor access enables direct work and the mode survives resume without changing scouts', async t => {
  const setup = await project(t)
  const { targetRoot: root, events } = setup
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  for (const provider of [undefined, 'openrouter', 'google']) {
    await assert.rejects(editorChat({ ...setup, provider, access: 'bypass' }), /권한/)
  }
  await assert.rejects(editorChat({ ...setup, provider: 'claude', access: 'unknown' }), /권한/)
  for (const provider of ['claude', 'codex']) {
    for (const access of [undefined, 'plan', 'acceptEdits', 'bypass']) {
      const session = await editorChat({ ...setup, env, provider, model: 'example', access })
      t.after(() => session.dispose())
      assert.equal(events.at(-2).defaultAccess, 'bypass')
      assert.equal(events.at(-2).access, access)
      for (const text of ['switch to the requested branch', 'verify the change']) await session.receive({ type: 'send', text })
      const pair = (await calls()).slice(-2)
      const writes = access === 'acceptEdits' || access === 'bypass'
      assert.equal(pair[0].prompt.includes('Carry out'), writes)
      assert.equal(pair[0].prompt.includes('Do not execute work'), !writes)
      assert.ok(pair[1].args.includes(provider === 'claude' ? '--resume' : 'resume'))
      for (const { args } of pair) {
        assert.equal(args[args.indexOf('--model') + 1], 'example')
        if (provider === 'claude') {
          assert.equal(args[args.indexOf('--permission-mode') + 1], access === 'bypass' ? 'bypassPermissions' : access || 'plan')
          const tools = args[args.indexOf('--tools') + 1].split(',')
          for (const tool of ['Bash', 'Edit', 'Write']) assert.equal(tools.includes(tool), writes)
        } else {
          assert.equal(args.includes('--dangerously-bypass-approvals-and-sandbox'), access === 'bypass')
          if (access === 'bypass') assert.ok(!args.includes('--sandbox') && !args.includes('-a'))
          else assert.equal(args[args.indexOf('--sandbox') + 1], writes ? 'workspace-write' : 'read-only')
        }
      }
      if (access === 'bypass') {
        await session.receive({ type: 'send', text: '/scout ' + provider + ' inspect' })
        const { approval } = events.at(-1)
        assert.ok(approval, events.at(-1).text)
        await session.receive({ type: 'decision', id: approval.id, approve: true })
        const { args } = (await calls()).at(-1)
        assert.ok(args.includes(provider === 'claude' ? 'plan' : 'read-only'))
      }
      session.dispose()
    }
  }
  await vibeSettings({ root, set: ['permission-mode=acceptEdits'] })
  const chat = await editorChat(setup)
  assert.equal(events.at(-2).defaultAccess, 'acceptEdits')
  chat.dispose()
})

test('Yammy uses the installed entry once without sharing or replacing the ordinary chat session', async t => {
  const setup = await project(t)
  const { targetRoot, events } = setup
  const { env, calls } = await fakeCoordinator(targetRoot, 'claude')
  await fakeCoordinator(targetRoot, 'codex')
  await installSkills({ targetRoot })
  for (const [provider, layout, command] of [['claude', '.claude', '/gusta-yammy'], ['codex', '.agents', '$gusta-yammy']]) {
    const session = await editorChat({ ...setup, env, provider, access: 'acceptEdits', model: 'example', conversation: 'new' })
    t.after(() => session.dispose())
    const send = text => session.receive({ type: 'send', text })
    await send('ordinary chat')
    await send('/gusta-yammy')
    assert.equal(events.findLast(e => e.type === 'start').speaker, provider)
    assert.equal(events.at(-1).error, false, events.at(-1).text)
    const focus = '30분 동안 로딩 지연만\n기존 동작 유지'
    await send('/gusta-yammy ' + focus)
    await send('follow up')
    const [normal, empty, scoped, followup] = (await calls()).slice(-4)
    const resume = provider === 'claude' ? '--resume' : 'resume'
    assert.ok(normal.prompt.includes(path.join(layout, 'skills/gusta/SKILL.md')))
    for (const { prompt, args } of [empty, scoped]) {
      assert.ok(prompt.includes(path.join(layout, 'skills/gusta-yammy/SKILL.md')))
      assert.doesNotMatch(prompt, /ordinary chat|GUSTA_ACTION|gusta\/SKILL\.md/)
      assert.ok(!args.includes(resume))
      assert.equal(args[args.indexOf('--model') + 1], 'example')
      assert.ok(args.includes(provider === 'claude' ? 'acceptEdits' : 'workspace-write'))
    }
    assert.ok(empty.prompt.endsWith('User: ' + command))
    assert.ok(scoped.prompt.endsWith('User: ' + command + ' ' + focus))
    assert.ok(followup.args.includes(resume))
    assert.equal(followup.prompt, 'User: follow up')
    session.dispose()
  }
})

test('Google stays in chat while a separately approved Yammy request uses Codex CLI only', async t => {
  const setup = await project(t)
  const { targetRoot: root, events } = setup
  const google = await fakeGoogle(root, `reply({message:'reply',action:'answer',work:'',tasks:[],providers:[],reviewer:'',question:'',context:[]})`)
  const { env, calls } = await fakeCoordinator(root, 'codex', google.env)
  await vibeSettings({ root, set: ['orchestrator=agy', 'permission-mode=acceptEdits'] })
  const session = await editorChat({ ...setup, env, model: 'google-example' })
  t.after(() => session.dispose())
  assert.ok(events.at(-2).codexYammy)
  const send = text => session.receive({ type: 'send', text })
  const decide = (id, approve) => session.receive({ type: 'decision', id, approve })
  await send('ordinary question')
  await send('/gusta-yammy')
  assert.match(events.at(-1).text, /Install skills/)
  await installSkills({ targetRoot: root })
  await send('/gusta-yammy')
  const first = events.at(-1).approval
  assert.equal(first.action, 'yammy')
  assert.match(first.preview, /Codex CLI.*research/)
  assert.match(first.preview, /workspace-write/)
  await decide(first.id, false)
  await send('/gusta-yammy check startup')
  const second = events.at(-1).approval
  await decide(first.id, true)
  await send('/approve')
  await assert.rejects(readFile(path.join(root, 'bin/requests')), { code: 'ENOENT' })
  await decide(second.id, true)
  assert.equal(events.at(-1).error, false, events.at(-1).text)
  assert.equal(events.findLast(e => e.type === 'start').speaker, 'codex')
  assert.equal(events.at(-1).canShare, false)
  await decide(second.id, true)
  const records = await calls()
  assert.equal(records.length, 1)
  const [{ args, prompt, yammyCodex, googleKey, routerKey }] = records
  assert.ok(args.includes('exec') && args.includes('workspace-write'))
  assert.ok(!args.includes('--model') && !args.includes('resume'))
  assert.equal(yammyCodex, 'acceptEdits')
  assert.ok(!googleKey && !routerKey)
  assert.match(prompt, /work scout --provider codex/)
  assert.match(prompt, /work run --provider codex --reviewer-provider codex/)
  assert.ok(prompt.endsWith('User: $gusta-yammy check startup'))
  assert.doesNotMatch(prompt, /ordinary question|google-example/)
  await send('follow up')
  const replies = await google.calls()
  assert.equal(replies.length, 2)
  assert.ok(replies.every(row => row.args.includes('google-example')))
  assert.equal(replies[1].data.history.length, 1)
  assert.doesNotMatch(JSON.stringify(replies[1].data), /yammy|startup/)
  await send('/gusta-yammy')
  const third = events.at(-1).approval
  await vibeSettings({ root, set: ['permission-mode=bypass'] })
  await decide(third.id, true)
  assert.match(events.at(-1).text, /changed/)
  assert.equal((await calls()).length, 1)
  await send('/gusta-yammy')
  assert.match(events.at(-1).approval.preview, /Bypass/)
  await decide(events.at(-1).approval.id, true)
  assert.ok((await calls()).at(-1).args.includes('--dangerously-bypass-approvals-and-sandbox'))
})

test('the delegated Yammy CLI pins automatic research and rejects other workers and reviewers', async t => {
  const { targetRoot: cwd } = await project(t)
  const { env } = await fakeCoordinator(cwd, 'codex')
  await fakeCoordinator(cwd, 'claude')
  await vibeSettings({ root: cwd, set: ['agents=claude'] })
  await writeFile(path.join(cwd, 'question'), 'check startup')
  await commit(cwd)
  const run = (...args) => execute(process.execPath, [cli, 'work', ...args, '--dry-run', '--json'],
    { cwd, env: { ...env, GUSTA_YAMMY_CODEX: 'acceptEdits' } })
  assert.equal(JSON.parse((await run('scout', '--prompt-file', 'question')).stdout).slots[0].provider, 'codex')
  const group = await startWork({ targetRoot: cwd, name: 'sample', tasks: 'T001', review: 'all' })
  const plan = JSON.parse((await run('run', '--work', group.id, '--verify', 'node --version', '--permission-mode', 'bypass')).stdout)
  assert.equal(plan.adapter.roles.worker.provider, 'codex')
  assert.equal(plan.adapter.roles.reviewer.provider, 'codex')
  assert.equal(plan.permissionMode, 'acceptEdits')
  for (const args of [['scout', '--providers', 'codex,google'], ['run', '--provider', 'claude'],
    ['run', '--reviewer-provider', 'google'], ['run', '--adapter', 'adapter.json']]) {
    await assert.rejects(run(...args), error => /Codex CLI/.test(error.stdout))
  }
})

test('Yammy requires explicit write access, an installed skill and no pending approval', async t => {
  const setup = await project(t)
  const { targetRoot, events } = setup
  const { env } = await fakeCoordinator(targetRoot, 'claude')
  for (const options of [{}, { provider: 'openrouter' }, { provider: 'claude' }, { provider: 'claude', access: 'plan' }]) {
    const session = await editorChat({ ...setup, env, ...options })
    await session.receive({ type: 'send', text: '/gusta-yammy' })
    assert.match(events.at(-1).text, /Edit or Bypass/)
    session.dispose()
  }
  const session = await editorChat({ ...setup, env, provider: 'claude', access: 'bypass' })
  t.after(() => session.dispose())
  const send = text => session.receive({ type: 'send', text })
  await send('/gusta-yammy')
  assert.match(events.at(-1).text, /Install skills/)
  await send('/gusta-yammy-other')
  assert.match(events.at(-1).text, /help/)
  await installSkills({ targetRoot })
  await send('/scout claude check')
  const { approval } = events.at(-1)
  assert.ok(approval)
  await send('/gusta-yammy')
  assert.equal(events.at(-1).approval.id, approval.id)
  assert.equal(events.at(-1).error, true)
  await assert.rejects(readFile(path.join(targetRoot, 'bin/requests')), { code: 'ENOENT' })
  await session.receive({ type: 'decision', id: approval.id, approve: false })
  await send('/gusta-yammy')
  assert.equal(events.at(-1).error, false, events.at(-1).text)
})

test('Google model lookup is opt-in, retries after failure and caches only model IDs', async t => {
  const { targetRoot, env, events, emit } = await project(t)
  const folder = path.join(targetRoot, 'tools')
  const log = path.join(folder, 'calls')
  await mkdir(folder)
  await writeFile(path.join(folder, 'agy'), `#!${process.execPath}
const fs = require('node:fs'), log = ${JSON.stringify(log)}
const first = !fs.existsSync(log)
fs.appendFileSync(log, process.argv.slice(2).join(' ') + '\\n')
if (first) process.exit(1)
console.log('Fetching models...\\nexample-low\\tExample (Low)\\nexample-low\\tduplicate\\r\\nexample-high\\tExample (High)')
console.log('private@example.test\\taccount\\nprivate-key\\tkey\\n--option\\toption')
console.error('private diagnostic')`, { mode: 0o755 })
  const session = await editorChat({ targetRoot, env: { ...env, PATH: folder + path.delimiter + env.PATH, GOOGLE_API_KEY: 'private-key' }, emit })
  t.after(() => session.dispose())
  assert.ok(events.at(-2).googleModels)
  await session.receive({ type: 'models', provider: 'other' })
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  await session.receive({ type: 'models', provider: 'google' })
  assert.deepEqual(events.at(-1), { type: 'models', models: { google: [] } })
  for (let i = 0; i < 2; i++) {
    await session.receive({ type: 'models', provider: 'google' })
    assert.deepEqual(events.at(-1), { type: 'models', models: { google: ['example-low', 'example-high'] } })
  }
  assert.equal(await readFile(log, 'utf8'), 'models\nmodels\n')
})

test('packaged command supplies one interactive chat over pipes and shuts down on close', { timeout: 15000 }, async t => {
  const { targetRoot: cwd, env } = await project(t)
  const child = spawn(process.execPath, [cli, 'chat', '--stdio'], { cwd, env })
  t.after(() => { if (child.exitCode === null) child.kill() })
  let stderr = ''
  child.stderr.on('data', data => { stderr += data })
  const exited = once(child, 'exit')
  const events = []
  const send = event => child.stdin.write(chatFrame(event) + '\n')
  child.stdout.on('data', chatDecoder(event => {
    events.push(event)
    if (event.type === 'hello') send({ type: 'open', cwd })
    if (event.type === 'ready') send({ type: 'send', text: '/help' })
    if (event.type === 'answer' || event.type === 'fatal') send({ type: 'close' })
  }))
  assert.deepEqual(await exited, [0, null], stderr)
  assert.deepEqual(events.map(e => e.type), ['hello', 'ready', 'history', 'start', 'answer'])
  assert.match(events.at(-1).text, /scout/)
})

test('editor monitoring keeps its own request id and does not consume a pending action or become shared evidence', async t => {
  const setup = await project(t)
  const { events } = setup
  const session = await editorChat(setup)
  t.after(() => session.dispose())
  await session.receive({ type: 'send', text: '/start example T001' })
  const { approval } = events.at(-1)
  assert.ok(approval.id)
  await session.receive({ type: 'monitor', request: 1, work: null, targetRoot: '/' })
  assert.equal(events.at(-1).request, 1)
  assert.equal(events.at(-1).result.tasks.length, 3)
  const { fingerprint } = events.at(-1)
  assert.match(fingerprint, /^[a-f0-9]{64}$/)
  await session.receive({ type: 'monitor', request: 10, work: null, fingerprint })
  assert.deepEqual(events.at(-1), { type: 'monitor', request: 10, fingerprint, unchanged: true })
  await session.receive({ type: 'monitor', request: 2, work: 'missing' })
  assert.match(events.at(-1).error, /묶음/)
  await session.receive({ type: 'decision', approve: true, id: approval.id })
  assert.deepEqual(events.at(-1).completed, { action: 'start', work: 'example' })
  await session.receive({ type: 'monitor', request: 11, work: null, fingerprint })
  assert.notEqual(events.at(-1).fingerprint, fingerprint)
  assert.equal(events.at(-1).result.groups[0].id, 'example')
  await Promise.all([3, 4, 5].map(request => session.receive({ type: 'monitor', request, work: 'example' })))
  assert.equal(events.at(-1).request, 5)
  assert.deepEqual(events.at(-1).result.tasks.map(t => t.id), ['T001'])
  assert.equal(events.filter(e => e.request === 4).length, 0)
})
test('editor shares a selected chat across providers and starts an independent new chat', async t => {
  const setup = await project(t)
  const { targetRoot: root, events } = setup
  const { env, calls } = await fakeCoordinator(root, 'codex')
  await fakeCoordinator(root, 'claude')
  const first = await editorChat({ ...setup, env, provider: 'codex' })
  const { conversation } = events[0]
  await first.receive({ type: 'send', text: 'remember the layout question' })
  assert.equal(events.findLast(e => e.type === 'history').conversations[0].id, conversation)
  first.dispose()
  const next = await editorChat({ ...setup, env, provider: 'claude', conversation })
  assert.equal(events.at(-1).messages[0].text, 'remember the layout question')
  await next.receive({ type: 'send', text: 'continue that answer' })
  assert.match((await calls()).at(-1).prompt, /remember the layout question/)
  next.dispose()
  await vibeSettings({ root, set: ['orchestrator=agy'] })
  const third = await editorChat({ ...setup, env, conversation: 'new' })
  assert.equal(events.at(-2).provider, 'google')
  assert.notEqual(events.at(-1).conversation, conversation)
  assert.deepEqual(events.at(-1).messages, [])
  assert.equal(events.at(-1).conversations[0].count, 2)
  await third.receive({ type: 'choices', action: 'list', request: 1 })
  assert.deepEqual(events.at(-1).result.groups, [])
  await third.receive({ type: 'choices', action: 'finish', request: 2 })
  assert.equal(events.at(-1).request, 1)
  await third.receive({ type: 'language', language: 'ko' })
  await third.receive({ type: 'choices', action: 'select', request: 3, id: '../other', revision: '', selected: [] })
  assert.match(events.at(-1).error, /새로 고침/)
  assert.equal((await calls()).length, 2)
  third.dispose()
})
