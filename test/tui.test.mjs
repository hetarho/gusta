import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import test from 'node:test'
import { createMenu as terminalMenu } from '../src/tui-model.mjs'
import { handleKey, renderMenu, runTUI, refreshPage } from '../src/tui.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { setupQuestions } from '../src/onboarding.mjs'
import { DEFAULT_AGENTS_POLICY } from '../src/agent-policy.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'
import { SkillPackageError } from '../src/errors.mjs'

// Keep background Git discovery out of unrelated interaction and cleanup tests.
const choiceRequest = async () => ({ groups: [] })
const createMenu = options => terminalMenu({ choiceRequest, ...options })

async function project(t) {
  const { root, temporary } = await fixture(t, 1)
  const state = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(temporary, 'state')
  const before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    if (state === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = state
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
  })
  return root
}

async function keys(ui, ...names) {
  for (const name of names) await handleKey(ui, undefined, { name })
}

test('menu edits the intended scope, follows inheritance and keeps Codex inside GUSTA', async t => {
  const root = await project(t)
  const { env, calls } = await fakeCoordinator(root, 'codex')
  const ui = await createMenu({ targetRoot: root, env })
  await keys(ui, 'down', 'return')
  assert.match(ui.page.items[0].label, /Example/)
  await keys(ui, 'escape')
  ui.page.filter('/config')
  await keys(ui, 'return', 'tab')
  assert.match(ui.page.title, /Global/)
  await keys(ui, 'return', 'down', 'down', 'return')
  assert.match(ui.page.message, /codex \(global\)/)
  await assert.rejects(readFile(path.join(root, 'spec/SETTINGS.md')), { code: 'ENOENT' })
  await keys(ui, 'tab', 'return', 'home', 'return')
  assert.match(ui.page.message, /off \(file\)/)
  await keys(ui, 'return', 'end', 'return')
  assert.match(ui.page.message, /codex \(global\)/)
  await keys(ui, 'escape')
  ui.page.filter('/install')
  await keys(ui, 'return')
  assert.match(ui.page.title, /Install skills/)
  await keys(ui, 'return')
  const lock = path.join(root, '.gusta-lock.json')
  await assert.rejects(readFile(lock), { code: 'ENOENT' })
  ui.page.filter('/install')
  await keys(ui, 'return', 'down', 'return')
  assert.ok(JSON.parse(await readFile(lock, 'utf8')).agents.includes('shared'))
  await keys(ui, 'return')
  const request = '한글 q $(echo ok)'
  for (const text of request) handleKey(ui, text, { name: text })
  await keys(ui, 'return')
  assert.equal(ui.launch, undefined)
  assert.equal(ui.done, false)
  assert.equal(ui.page.kind, 'chat')
  assert.match(ui.page.content, /답변입니다/)
  await keys(ui, 'escape', 'return')
  await ui.page.submit('다음')
  const [first, next] = await calls()
  assert.ok(first.prompt.endsWith(request))
  assert.ok(first.args.includes('read-only'))
  assert.deepEqual(next.args.slice(next.args.indexOf('resume'), next.args.indexOf('resume') + 2), ['resume', 'example-thread'])
  assert.equal(next.prompt, 'User: 다음')
  await ui.page.submit('/clear')
  assert.doesNotMatch(ui.page.content, /답변입니다/)
  await ui.page.submit('새 질문')
  assert.equal((await calls())[2].args.includes('resume'), false)
})

test('onboarding offers the default policy and tool lists, never `?`', async t => {
  await project(t)
  const agents = (await setupQuestions(en => en)).find(question => question.key === 'agents')
  assert.deepEqual(agents.choices, [DEFAULT_AGENTS_POLICY, 'claude', 'codex', 'agy', 'claude,codex', 'codex,claude', 'claude,codex,agy'])
  assert.equal(agents.labels[DEFAULT_AGENTS_POLICY], 'Default policy')
  assert.equal((await setupQuestions((en, ko) => ko)).find(question => question.key === 'agents').labels[DEFAULT_AGENTS_POLICY], '기본 정책')
})

test('the terminal home names the default policy, keeps a tool list and cuts other text', () => {
  const home = (agents, staleAgents) => renderMenu({ tool: 'codex', location: 'w', page: { kind: 'home', items: [] },
    summary: { installed: [], recent: [], agents, staleAgents } }, { columns: 200, rows: 32, color: false })
  for (const agents of ['?', DEFAULT_AGENTS_POLICY]) assert.match(home(agents), /Agents  Default policy/)
  assert.match(home('claude,codex'), /Agents  claude,codex/)
  const text = 'Use codex for code and claude for review. ' + 'x'.repeat(60)
  assert.ok(home(text).includes('Agents  ' + text.slice(0, 59) + '…'))
  assert.ok(!home(text).includes(text.slice(0, 60)))
  assert.doesNotMatch(home(text), /stale/)
  assert.ok(home(text, true).includes('Agents  (stale) ' + text.slice(0, 59) + '…'))
})

test('the home mark fits the header or wordmark without moving the shortcut bar', () => {
  const ui = { tool: 'codex', location: 'workspace', page: { kind: 'home', items: [] }, summary: { installed: [], recent: [] } }
  for (const [columns, rows, full] of [[110, 32, true], [80, 24, true], [42, 20, false], [80, 12, false]]) {
    const output = renderMenu(ui, { columns, rows, color: false })
    const lines = output.split('\n')
    assert.equal(lines.length, rows)
    assert.match(lines[0], /GUSTA.*● Codex/)
    assert.match(lines[1], /workspace/)
    assert.match(lines.at(-1), /Ctrl\+O/)
    assert.equal(output.match(/✦/g)?.length, 1)
    assert.equal(output.includes('● ●  ✦'), full)
    assert.equal(output.match(/● ● ●/g)?.length ?? 0, full ? 2 : 0)
    assert.doesNotMatch(output, /\x1b\[[0-9;]+m/)
  }
})

test('Korean terminal explains all three prototype priorities and saves the underlying setting', async t => {
  const root = await project(t)
  await setUiLanguage('ko')
  const ui = await createMenu({ targetRoot: root, screen: 'config' })
  const entry = () => ui.page.items.find(item => item.label === 'ab-mode')
  assert.equal(entry().value, 'balanced')
  await entry().choose()
  assert.deepEqual(ui.page.items.map(item => item.hint.split(' · ')[0]), ['속도 우선', '균형', '토큰 우선'])
  await keys(ui, 'down', 'return')
  assert.equal(entry().value, 'tokens')
  assert.equal(entry().source, 'file')
})

test('selection and errors remain readable on resize, and control sequences are never rendered from task text', async t => {
  const ui = await createMenu({ targetRoot: await project(t), screen: 'config' })
  await keys(ui, 'end')
  ui.page.message = 'error \x1b[2J from file'
  const output = renderMenu(ui, { columns: 54, rows: 15, color: false })
  assert.ok(output.split('\n').length <= 15)
  assert.ok(output.includes(`› ${ui.page.items.at(-1).label}`))
  assert.match(output, /error .*from file/)
  assert.doesNotMatch(output, /\x1b\[2J/)
  await keys(ui, 'escape')
  assert.equal(ui.done, true)
})

test('TUI restores input and the original screen on interrupt without running a configured tool', async t => {
  const root = await project(t)
  await vibeSettings({ root, set: ['orchestrator=claude'] })
  const input = new PassThrough(), output = new PassThrough()
  input.isTTY = output.isTTY = true
  input.setRawMode = value => { input.isRaw = value }
  let screen = ''
  output.on('data', chunk => { screen += chunk })
  const started = new Promise(resolve => output.once('data', resolve))
  const session = runTUI({ targetRoot: root, choiceRequest }, { input, output })
  await started
  assert.equal(input.isRaw, true)
  input.write('\x03')
  await session
  assert.match(screen, /Chat.*Claude/)
  assert.ok(screen.endsWith('\x1b[?1049l'))
  assert.equal(input.isRaw, false)
  assert.equal(input.listenerCount('keypress'), 0)
  assert.equal(output.listenerCount('resize'), 0)
})

test('Claude streams in place, keeps a reply as an answer and resumes with only explicitly shared results', async t => {
  const root = await project(t)
  await setUiLanguage('ko')
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await vibeSettings({ root, set: ['orchestrator=claude'] })
  const ui = await createMenu({ targetRoot: root, env })
  const frames = []
  ui.redraw = () => frames.push(renderMenu(ui))
  handleKey(ui, '다른 도구에 질문', {})
  await keys(ui, 'return')
  assert.equal(ui.done, false)
  assert.equal(ui.launch, undefined)
  assert.equal(ui.page.kind, 'chat')
  assert.ok(frames.some(frame => frame.includes('partial')))
  assert.doesNotMatch(frames.join(''), /private/)
  assert.match(ui.page.content, /확인해 볼게요/)
  await ui.page.submit('/approve')
  assert.match(ui.page.content, /승인할 제안이 없습니다/)
  await ui.page.submit('/board')
  assert.match(ui.page.content, /T001/)
  assert.equal((await calls()).length, 1)
  await ui.page.submit('/share 종합')
  const [first, next] = await calls()
  assert.ok(first.args.includes('--print') && first.args.includes('plan'))
  assert.ok(next.args.includes('example-session'))
  assert.match(next.prompt, /T001/)
  assert.ok(next.prompt.endsWith('종합'))
  const waiting = ui.page.submit('wait')
  handleKey(ui, undefined, { name: 'escape' })
  await waiting
  assert.match(ui.page.content, /중단했습니다/)
  assert.equal(ui.done, false)
  assert.equal(ui.abort, null)
})

test('open task details, scroll through the full text and return to the same row', async t => {
  const root = await project(t)
  const ui = await createMenu({ targetRoot: root })
  await keys(ui, 'down', 'return')
  const list = ui.page
  assert.match(renderMenu(ui), /Enter select/)
  await keys(ui, 'return')
  assert.equal(ui.page.kind, 'detail')
  const screen = () => renderMenu(ui, { columns: 52, rows: 12, color: false })
  assert.match(screen(), /Prerequisites met/)
  await keys(ui, 'pagedown')
  assert.match(screen(), /acceptance/)
  await keys(ui, 'end')
  assert.match(screen(), /## result/)
  await keys(ui, 'escape')
  assert.equal(ui.page, list)
  await keys(ui, 'return', 'return')
  assert.equal(ui.page, list)
})

test('full-screen picker browses siblings, filters names, reopens and removes recent paths without changing projects on cancel', async t => {
  const root = await project(t)
  const file = path.join(path.dirname(root), 'history.json')
  const other = path.join(path.dirname(root), '다른 폴더')
  await mkdir(path.join(other, 'nested'), { recursive: true })
  const ui = await createMenu({ targetRoot: root, file })
  const picker = () => handleKey(ui, undefined, { name: 'o', ctrl: true })
  assert.equal(renderMenu(ui, { columns: 154, rows: 42 }).split('\n').length, 42)
  assert.doesNotThrow(() => renderMenu(ui, { columns: 2, rows: 2 }))
  await picker()
  handleKey(ui, '다른', {})
  assert.equal(ui.page.items.length, 1)
  await keys(ui, 'right')
  assert.equal(ui.page.items[0].label, 'nested')
  await keys(ui, 'left', 'escape')
  assert.equal(ui.root, root)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  handleKey(ui, '/op', {})
  await keys(ui, 'return')
  handleKey(ui, '다른', {})
  await keys(ui, 'return')
  assert.equal(ui.root, other)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [other])
  await picker()
  await keys(ui, 'tab', 'return')
  assert.equal(ui.root, other)
  await picker()
  await keys(ui, 'tab', 'delete')
  assert.deepEqual(ui.page.items, [])
  await keys(ui, 'escape')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [])
  assert.equal(ui.root, other)
})

test('a refresh never redraws an old page over a new prompt and only one read runs at a time', async () => {
  let finish, draws = 0, reads = 0
  const ui = { redraw() { draws++ }, page: { refresh: () => new Promise(resolve => { finish = resolve; reads++ }) } }
  const loading = refreshPage(ui)
  await refreshPage(ui)
  assert.equal(reads, 1)
  ui.page = { text: 'draft' }
  finish('old snapshot')
  await loading
  assert.equal(draws, 0)
  assert.deepEqual(ui.page, { text: 'draft' })
})

test('Track work works with coordination off and answers a live question only after approval', async t => {
  const { fixture, commit } = await import('./helpers/work-fixture.mjs')
  const { claimWork, updateWork, workBoard, startWork } = await import('../src/work-groups.mjs')
  const { writeFile } = await import('node:fs/promises')
  const setup = await fixture(t)
  const { root } = setup
  const before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(setup.temporary, 'config')
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
  })
  await setUiLanguage('ko')
  await vibeSettings({ root, set: ['session-push=false', 'coord-push=false', 'orchestrator=off'] })
  await commit(root)
  const { env, calls } = await fakeCoordinator(setup.temporary, 'claude')
  const ui = await createMenu({ targetRoot: root, env })
  ui.page.filter('/monitor')
  await ui.page.submit()
  assert.match(ui.page.content, /T003.*선행 T001/)
  await startWork({ targetRoot: root, name: 'team', tasks: ['T001', 'T003'] })
  const group = { ...setup, work: 'team' }
  const attempt = await claimWork({ ...group, task: 'T001' })
  const team = () => handleKey(ui, undefined, { ctrl: true, name: 'g' })
  const choose = async pattern => {
    const index = ui.page.items.findIndex(row => pattern.test(row.label))
    assert.ok(index >= 0, 'missing menu row ' + pattern + ' on ' + ui.page.title)
    ui.page.index = index
    await keys(ui, 'return')
  }
  await team()
  await choose(/^진행 확인$/)
  assert.match(ui.page.subtitle, /조정자에게 요청/)
  await choose(/^team /)
  await choose(/작업 진행과 검토 기록/)
  assert.match(ui.page.content, /통합 0\/2/)
  assert.doesNotMatch(ui.page.content, /Format\?/)
  const decisionFile = path.join(setup.temporary, 'question.json')
  await writeFile(decisionFile, JSON.stringify({ question: 'Format?', options: ['text', 'json'], recommendation: 'text' }))
  await updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'format', decisionFile })
  await refreshPage(ui)
  assert.match(ui.page.content, /Format\?/)
  await keys(ui, 'return')
  await choose(/답변 .*T001/)
  await choose(/^json$/)
  assert.match(ui.page.content, /내 답변  "json"/)
  assert.equal((await workBoard(group)).attempts[0].status, 'blocked')
  await team()
  await choose(/확인한 실행안 승인/)
  const board = await workBoard(group)
  assert.equal(board.attempts[0].directive.note, 'json')
  assert.equal(board.attempts[0].status, 'doing')
  await assert.rejects(calls(), { code: 'ENOENT' })
})

test('the entry of the always-on server leaves the menu with the selected root, in both languages', async t => {
  const root = await project(t)
  for (const [language, label] of [['en', 'Always-on server'], ['ko', '상시 서버']]) {
    await setUiLanguage(language)
    const ui = await createMenu({ targetRoot: root })
    ui.page.filter('/vps')
    assert.deepEqual(ui.page.items.map(item => [item.label, item.command]), [[label, '/vps']])
    await keys(ui, 'return')
    assert.equal(ui.serverRoot, root)
    assert.equal(ui.done, true)
    assert.equal(ui.launch, undefined)
  }
})

test('the entry of the always-on server gives the terminal back and runs the first run', async t => {
  const root = await project(t)
  const input = new PassThrough(), output = new PassThrough()
  input.isTTY = output.isTTY = true
  input.setRawMode = value => { input.isRaw = value }
  let screen = ''
  output.on('data', chunk => { screen += chunk })
  const shown = async pattern => { while (!pattern.test(screen)) await once(output, 'data') }
  const runs = []
  const session = runTUI({ targetRoot: root, choiceRequest, firstRun: async command => { runs.push([command, input.isRaw, screen.endsWith('\x1b[?1049l')]) } }, { input, output })
  await shown(/\x1b\[\?1049h/)
  screen = ''
  input.write('/vps')
  await shown(/Always-on server/)
  input.write('\r')
  await session
  assert.deepEqual(runs, [['setup', false, true]])
})

// An in-memory registry and probes: no profile folder is created and no tool runs.
function fakeAccounts(single = 'agy') {
  const entries = [{ tool: 'codex', label: 'team', dir: '/secret/profiles/codex-team' }]
  const signedIn = new Set(['claude/default'])
  return {
    entries, signedIn,
    registry: {
      list: () => [...entries],
      async add(tool, label) {
        if (!/^[a-z0-9-]+$/.test(label)) throw new SkillPackageError('Use lower-case letters in the account label.')
        if (label === 'broken') throw Object.assign(new Error("EACCES: mkdir '/secret/profiles/x'"), { code: 'EACCES' })
        entries.push({ tool, label, dir: `/secret/profiles/${tool}-${label}` })
      },
      async remove(tool, label) { entries.splice(entries.findIndex(entry => entry.tool === tool && entry.label === label), 1) },
      keepsProfiles: tool => tool !== single,
    },
    probe: async (tool, label) => signedIn.has(`${tool}/${label}`),
    identity: async (tool, label) => signedIn.has(`${tool}/${label}`) ? `${label}@${tool}.test` : null,
  }
}

test('the accounts page lists every account and adds, signs in and removes without showing a folder', async t => {
  const root = await project(t)
  const accountDeps = fakeAccounts(), requests = []
  accountDeps.signIn = async request => {
    requests.push(request)
    accountDeps.signedIn.add(`${request.tool}/${request.label}`)
    return true
  }
  const ui = await createMenu({ targetRoot: root, accountDeps })
  ui.suspend = run => run()
  assert.equal(ui.page.items[0].command, '/run')
  const frames = []
  const screen = () => {
    const frame = renderMenu(ui, { columns: 120, rows: 40, color: false })
    frames.push(frame)
    return frame
  }
  const choose = async pattern => {
    const index = ui.page.items.findIndex(item => pattern.test(item.label))
    assert.ok(index >= 0, `missing menu row ${pattern} on ${ui.page.title}`)
    ui.page.index = index
    screen()
    await keys(ui, 'return')
  }
  const type = async text => {
    for (const char of text) await handleKey(ui, char, { name: char })
    await keys(ui, 'return')
  }
  ui.page.filter('/accounts')
  await keys(ui, 'return')
  assert.equal(ui.page.index, 0)
  assert.match(screen(), /Claude.*default\s+signed in\s+·\s+default@claude\.test/)
  assert.match(screen(), /Codex.*team\s+signed out/)
  assert.equal(ui.page.items.filter(item => /^Add account/.test(item.label)).length, 2)
  const single = ui.page.items.find(item => /one account only/.test(item.label))
  assert.match(single.hint, /cannot keep a second signed-in profile/)

  await choose(/Claude.*default/)
  assert.deepEqual(ui.page.items.map(item => item.label), ['Sign in', 'Back'])
  await keys(ui, 'escape')

  await choose(/^Add account.*Codex/)
  await type('Bad')
  assert.match(screen(), /Use lower-case letters/)
  await keys(ui, 'escape')
  await choose(/^Add account.*Codex/)
  await type('broken')
  assert.match(screen(), /could not be read or changed \(EACCES\)/)
  await keys(ui, 'escape')
  await choose(/^Add account.*Codex/)
  await type('work')
  assert.match(ui.page.title, /Codex.*work/)
  assert.match(screen(), /Account added/)

  await choose(/^Sign in$/)
  assert.deepEqual(requests, [{ tool: 'codex', label: 'work' }])
  assert.match(ui.page.items[ui.page.index].label, /Codex.*work/)
  assert.match(screen(), /signed in\s+·\s+work@codex\.test/)
  assert.match(screen(), /Signed in: codex\/work/)

  await choose(/Codex.*work/)
  await choose(/^Remove$/)
  await choose(/^Cancel$/)
  await choose(/^Remove$/)
  await choose(/^Confirm$/)
  assert.deepEqual(accountDeps.entries.map(entry => entry.label), ['team'])
  assert.match(screen(), /profile folder is kept/)
  assert.doesNotMatch(frames.join(''), /secret|profiles\//)
  await keys(ui, 'escape')
  assert.equal(ui.page.kind, 'home')
})

test('sign-in from the accounts page hands the terminal over and returns with the new state', async t => {
  const root = await project(t)
  const accountDeps = fakeAccounts()
  accountDeps.signedIn.clear()
  const input = new PassThrough(), output = new PassThrough()
  input.isTTY = output.isTTY = true
  input.setRawMode = value => { input.isRaw = value }
  let screen = '', held
  output.on('data', chunk => { screen += chunk })
  const shown = async pattern => { while (!pattern.test(screen)) await once(output, 'data') }
  const press = async (text, pattern) => {
    screen = ''
    input.write(text)
    await shown(pattern)
  }
  accountDeps.signIn = async () => {
    held = { raw: input.isRaw, paused: input.isPaused(), keys: input.listenerCount('keypress'), resize: output.listenerCount('resize'), left: screen.endsWith('\x1b[?1049l') }
    screen = ''
    accountDeps.signedIn.add('claude/default')
    return true
  }
  const session = runTUI({ targetRoot: root, choiceRequest, accountDeps }, { input, output })
  await shown(/\x1b\[\?1049h/)
  await press('/accounts', /accounts/)
  await press('\r', /Add account/)
  await press('\r', /Sign in/)
  await press('\r', /Signed in: claude\/default/)
  assert.deepEqual(held, { raw: false, paused: true, keys: 0, resize: 0, left: true })
  assert.ok(screen.startsWith('\x1b[?1049h'))
  assert.equal(input.isRaw, true)
  assert.equal(input.listenerCount('keypress'), 1)
  input.write('\x03')
  await session
  assert.equal(input.isRaw, false)
  assert.equal(input.listenerCount('keypress'), 0)
  assert.equal(output.listenerCount('resize'), 0)
})
