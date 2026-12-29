import assert from 'node:assert/strict'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readdir, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { fixture } from './helpers/vibe-fixture.mjs'
import { fixture as workFixture, commit } from './helpers/work-fixture.mjs'
import { claimWork, startWork, updateWork, workBoard } from '../src/work-groups.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { fakeAgy } from './helpers/agy-fixture.mjs'
import { createMenu as terminalMenu } from '../src/tui-model.mjs'
import { handleKey, renderMenu } from '../src/tui.mjs'
import { watchForUpdate } from '../src/tui-update.mjs'
import { readSetting, vibeSettings } from '../src/settings.mjs'
import { openConversation } from '../src/conversations.mjs'
import { terminalSession } from '../src/orchestrator.mjs'

// Keep background Git discovery out of unrelated interaction and cleanup tests.
const choiceRequest = async () => ({ groups: [] })
const createMenu = options => terminalMenu({ choiceRequest, ...options })

async function project(t, coordinator = 'codex') {
  const { root, temporary } = await fixture(t, 1)
  for (const key of ['XDG_CONFIG_HOME', 'XDG_STATE_HOME']) {
    const old = process.env[key]
    process.env[key] = path.join(temporary, key)
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  await vibeSettings({ root, set: ['orchestrator=' + coordinator] })
  return { root, temporary }
}

const press = (ui, name, ctrl = false) => handleKey(ui, undefined, { name, ctrl })
const view = ui => renderMenu(ui, { color: false })
async function choose(ui, pattern) {
  const index = ui.page.items.findIndex(item => pattern.test(item.label))
  assert.ok(index >= 0, 'No ' + pattern + ' in ' + view(ui))
  ui.page.index = index
  await press(ui, 'return')
}

test('Chat history follows the project across coordinators, new chats and a restart', async t => {
  const { root, temporary } = await project(t)
  const { env, calls } = await fakeCoordinator(temporary, 'codex')
  await fakeCoordinator(temporary, 'claude')
  const options = { targetRoot: root, env }
  const ui = await createMenu(options)
  assert.match(view(ui), /Chat history.*Ctrl\+R/)
  await press(ui, 'return')
  await ui.page.submit('First message')
  await press(ui, 'tab')
  await choose(ui, /^Usage$/)
  assert.match(ui.page.content, /Coordinator replies 1/)
  handleKey(ui, 'Continue here', {})
  await press(ui, 'p', true)
  assert.match(view(ui), /provider cache/)
  await choose(ui, /^Claude/)
  assert.equal(ui.done, false)
  assert.equal(ui.launch, undefined)
  assert.equal(ui.page.text, 'Continue here')
  assert.match(view(ui), /First message/)
  assert.doesNotMatch(view(ui), /Coordinator replies/)
  assert.match(view(ui), /provider cache/)
  assert.equal((await calls()).length, 1)
  assert.equal(await readSetting({ root }, 'orchestrator'), 'codex')
  await press(ui, 'return')
  const second = (await calls())[1]
  assert.ok(second.args.includes('--print'))
  assert.ok(!second.args.includes('--resume'))
  assert.match(second.prompt, /Prior conversation.*First message.*답변입니다/)
  assert.doesNotMatch(second.prompt, /Coordinator replies/)
  assert.ok(second.prompt.endsWith('Continue here'))
  await press(ui, 'n', true)
  assert.doesNotMatch(view(ui), /First message/)
  await ui.page.submit('Different discussion')
  const third = (await calls())[2]
  assert.ok(!third.args.includes('--resume'))
  assert.doesNotMatch(third.prompt, /First message|Continue here/)
  await press(ui, 'r', true)
  assert.match(view(ui), /First message.*Claude/)
  await choose(ui, /First message/)
  assert.match(view(ui), /Continue here/)
  assert.doesNotMatch(view(ui), /Different discussion/)
  const reopened = await createMenu(options)
  await press(reopened, 'r', true)
  await choose(reopened, /Different discussion/)
  assert.equal(reopened.page.provider, 'codex')
  assert.match(view(reopened), /provider cache/)
  await press(reopened, 'tab')
  await choose(reopened, /Clear this chat/)
  await press(reopened, 'return')
  assert.match(reopened.page.content, /Different discussion/)
  await press(reopened, 'tab')
  await choose(reopened, /Clear this chat/)
  await choose(reopened, /Clear this chat/)
  await press(reopened, 'r', true)
  assert.match(view(reopened), /First message/)
  assert.doesNotMatch(view(reopened), /Different discussion/)
  assert.equal((await calls()).length, 3)
})

test('Chat history opens a chat with a provider that is gone, without running anything', async t => {
  const { root, temporary } = await project(t)
  const { env, calls } = await fakeCoordinator(temporary, 'codex')
  const store = await openConversation(root)
  await store.appendEnded({ request: 'seed', ended: 'failed' })
  await store.clear()
  const directory = path.join(process.env.XDG_STATE_HOME, 'gusta', 'conversations')
  const [folder] = await readdir(directory)
  await writeFile(path.join(directory, folder + '.json'), JSON.stringify({ version: 1, chats: [{ id: randomUUID(), title: 'Old plan', at: '2026-11-01T00:00:00.000Z',
    turns: [{ id: randomUUID(), provider: 'openrouter', request: 'Old plan', answer: 'Kept answer' }] }] }), { mode: 0o600 })
  const ui = await createMenu({ targetRoot: root, env })
  await press(ui, 'r', true)
  assert.match(view(ui), /Old plan.*openrouter/)
  await choose(ui, /Old plan/)
  assert.match(view(ui), /Kept answer/)
  await assert.rejects(calls(), { code: 'ENOENT' })
})

test('Changing a coordinator discards approvals and keeps the ordinary conversation', async t => {
  const setup = await workFixture(t)
  const { root, temporary } = setup
  for (const key of ['XDG_CONFIG_HOME', 'XDG_STATE_HOME']) {
    const old = process.env[key]
    process.env[key] = path.join(temporary, key)
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  await vibeSettings({ root, set: ['orchestrator=claude', 'session-push=false', 'coord-push=false'] })
  await commit(root)
  await startWork({ targetRoot: root, name: 'team', tasks: 'T001' })
  const group = { ...setup, work: 'team' }
  const attempt = await claimWork({ ...group, task: 'T001' })
  const decisionFile = path.join(temporary, 'question.json')
  await writeFile(decisionFile, JSON.stringify({ question: 'Format?', options: ['text', 'json'], recommendation: 'text' }))
  await updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'format', decisionFile })
  const { env, calls } = await fakeCoordinator(temporary, 'claude')
  await fakeCoordinator(temporary, 'codex')
  const ui = await createMenu({ targetRoot: root, env, screen: 'chat' })
  await ui.page.submit('다른 도구에 질문')
  await ui.page.submit('/reply team T001 json')
  await press(ui, 'tab')
  assert.match(view(ui), /Approve this step/)
  await press(ui, 'escape')
  await press(ui, 'p', true)
  await choose(ui, /^Codex/)
  assert.match(ui.page.content, /확인해 볼게요/)
  assert.doesNotMatch(ui.page.content, /Respond to a worker/)
  await ui.page.submit('/approve')
  assert.match(ui.page.content, /No proposal to approve/)
  assert.equal((await workBoard(group)).attempts[0].status, 'blocked')
  assert.equal((await calls()).length, 1)
})

test('agy settings chat with the agy CLI inside GUSTA and pass context to the next coordinator', async t => {
  const { root, temporary } = await project(t, 'agy')
  const agy = await fakeAgy(temporary, "reply('Here is an example.')")
  const { env, calls } = await fakeCoordinator(temporary, 'codex', agy.env)
  const ui = await createMenu({ targetRoot: root, env })
  assert.match(view(ui), /Antigravity \(agy\)/)
  await press(ui, 'return')
  assert.equal(ui.page.provider, 'agy')
  assert.equal(ui.launch, undefined)
  await ui.page.submit('An example please')
  assert.match(ui.page.content, /Here is an example/)
  const [request] = await agy.calls()
  assert.ok(!request.args.includes('--prompt-interactive'))
  assert.ok(request.prompt.endsWith('User: An example please'))
  await press(ui, 'p', true)
  await choose(ui, /^Codex/)
  await ui.page.submit('Can you explain?')
  assert.match((await calls())[0].prompt, /An example please.*Here is an example/)
  assert.equal(ui.done, false)
  assert.equal(await readSetting({ root }, 'orchestrator'), 'agy')
  const reopened = await createMenu({ targetRoot: root, env })
  await press(reopened, 'r', true)
  await choose(reopened, /An example please/)
  assert.match(view(reopened), /Can you explain/)
  assert.equal(reopened.launch, undefined)
  assert.equal((await agy.calls()).length, 1)
  for (const params of [{ embedded: true, coordinator: 'opencode' }, { coordinator: 'claude' }]) {
    await assert.rejects(terminalSession({ targetRoot: root, ...params }, { env }), /built-in coordinator/)
  }
})

test('Choose a model from a chat menu, validate manual IDs and keep the session default out of project settings', async t => {
  const { root, temporary } = await project(t, 'off')
  const { env, calls } = await fakeCoordinator(temporary, 'codex')
  await fakeCoordinator(temporary, 'claude')
  const ui = await createMenu({ targetRoot: root, env })
  handleKey(ui, 'A draft', {})
  await press(ui, 'return')
  await choose(ui, /^Codex/)
  assert.equal(ui.page.text, 'A draft')
  await press(ui, 'tab')
  const discovery = new Promise(resolve => { ui.redraw = resolve })
  await choose(ui, /^Choose model/)
  await discovery
  assert.match(view(ui), /test-coder/)
  ui.redraw = undefined
  await choose(ui, /Enter model ID/)
  await assert.rejects(async () => ui.page.submit('--unsafe'), /model ID/)
  await ui.page.submit('test-coder')
  assert.equal(ui.page.text, 'A draft')
  await press(ui, 'return')
  assert.ok((await calls())[0].args.includes('test-coder'))
  assert.equal(await readSetting({ root }, 'orchestrator'), 'off')
})

test('Update notification preserves the draft, defaults to Later, and installs only on explicit confirmation', async t => {
  const { root } = await project(t)
  const ui = await createMenu({ targetRoot: root })
  const controller = new AbortController()
  let count = 0
  const info = { current: '1.0.0', latest: '1.0.1', command: 'npm install --global example', automatic: true }
  const api = {
    checkUpdate: async () => info,
    installUpdate: async input => { count++; assert.equal(input, info); return { version: input.latest } },
  }
  const pending = watchForUpdate(ui, api, controller.signal)
  handleKey(ui, 'Continue typing', {})
  await pending
  assert.match(view(ui), /F2 .*1\.0\.1/)
  await press(ui, 'f2')
  assert.match(view(ui), /npm install/)
  await press(ui, 'return')
  assert.equal(ui.page.text, 'Continue typing')
  assert.equal(count, 0)
  info.automatic = false
  await watchForUpdate(ui, api, controller.signal)
  await press(ui, 'f2')
  assert.doesNotMatch(view(ui), /Update now/)
  await choose(ui, /View full command/)
  assert.equal(ui.page.content, info.command)
  await press(ui, 'return')
  await choose(ui, /Later/)
  assert.equal(count, 0)
  info.automatic = true
  await watchForUpdate(ui, api, controller.signal)
  await press(ui, 'f2')
  await choose(ui, /Update now/)
  assert.equal(count, 1)
  assert.match(view(ui), /Restart gusta/)
  controller.abort()
  await watchForUpdate(ui, api, controller.signal)
  assert.equal(ui.update, undefined)
})

test('Tab opens interactive tasks and work tracking without sending calls or losing a draft', async t => {
  const { root, temporary } = await project(t)
  const { env, calls } = await fakeCoordinator(temporary, 'codex')
  await fakeCoordinator(temporary, 'claude')
  const ui = await createMenu({ targetRoot: root, env, screen: 'chat' })
  handleKey(ui, 'Message to finish', {})
  await press(ui, 'tab')
  await choose(ui, /^Task board/)
  await press(ui, 'return')
  assert.equal(ui.page.kind, 'detail')
  assert.match(ui.page.content, /## acceptance/)
  await press(ui, 'escape')
  await press(ui, 'escape')
  assert.equal(ui.page.kind, 'chat')
  await press(ui, 'tab')
  await choose(ui, /^Agent team/)
  await choose(ui, /^Track work/)
  assert.equal(ui.page.title, 'Implementation plans')
  assert.match(view(ui), /Ask your coordinator in chat/)
  await press(ui, 'escape')
  await press(ui, 'escape')
  assert.equal(ui.page.kind, 'chat')
  assert.equal(ui.page.text, 'Message to finish')
  await assert.rejects(calls(), { code: 'ENOENT' })
})

test('A different default provider previews the old chat and keeps a home request unsent until confirmed', async t => {
  const { root, temporary } = await project(t)
  const { env, calls } = await fakeCoordinator(temporary, 'codex')
  await fakeCoordinator(temporary, 'claude')
  const first = await createMenu({ targetRoot: root, env, screen: 'chat' })
  await first.page.submit('Prior discussion')
  await vibeSettings({ root, set: ['orchestrator=claude'] })
  const next = await createMenu({ targetRoot: root, env })
  handleKey(next, 'Continue discussion', {})
  await press(next, 'return')
  assert.match(view(next), /provider cache/)
  assert.equal(next.page.text, 'Continue discussion')
  assert.equal((await calls()).length, 1)
  await press(next, 'return')
  assert.match((await calls())[1].prompt, /Prior discussion/)
  await press(first, 'r', true)
  await choose(first, /Prior discussion/)
  // Project settings also changed externally. Reopen from the new home screen.
  assert.equal(first.page.kind, 'home')
  await press(first, 'r', true)
  await choose(first, /Prior discussion/)
  assert.match(first.page.content, /Continue discussion/)
})

test('Chat names the planning agent of a Yammy run on its messages (ARCH-51)', async t => {
  const { root, temporary } = await project(t)
  const { env } = await fakeCoordinator(temporary, 'codex')
  const store = await openConversation(root)
  for (const [request, authors] of [['The owner asks'], ['The agent asks', ['planner']]]) {
    const history = { id: randomUUID(), previous: (await store.context(root)).last, provider: 'codex', request, answer: 'Answered', ...(authors ? { parts: [{ messages: [request], authors, text: 'Answered' }] } : {}) }
    await store.append({ user: request, answer: 'Answered', provider: 'codex', history })
  }
  const ui = await createMenu({ targetRoot: root, env })
  await press(ui, 'return')
  assert.match(ui.page.content, /› (You|나) +The owner asks/)
  assert.match(ui.page.content, /› (planning agent|기획 에이전트) +The agent asks/)
})
