import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import test from 'node:test'
import { createMenu as terminalMenu } from '../src/tui-model.mjs'
import { handleKey, renderMenu, runTUI, refreshPage } from '../src/tui.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { fakeGoogle } from './helpers/google-fixture.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'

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

test('the home mark fits the header or wordmark without moving the shortcut bar', () => {
  const ui = { tool: 'codex', location: 'workspace', page: { kind: 'home', items: [] }, summary: { installed: [], recent: [] } }
  for (const [columns, rows, full] of [[110, 32, true], [80, 24, true], [42, 20, false], [80, 12, false]]) {
    const output = renderMenu(ui, { columns, rows, color: false })
    const lines = output.split('\n')
    assert.equal(lines.length, rows)
    assert.match(lines[0], /GUSTA.*● codex/)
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
  assert.match(output, /› agents/)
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
  assert.match(screen, /Chat.*claude/)
  assert.ok(screen.endsWith('\x1b[?1049l'))
  assert.equal(input.isRaw, false)
  assert.equal(input.listenerCount('keypress'), 0)
  assert.equal(output.listenerCount('resize'), 0)
})

test('Claude streams in place, previews two scouts, waits for approval and resumes with only explicitly shared results', async t => {
  const root = await project(t)
  await setUiLanguage('ko')
  const google = await fakeGoogle(path.dirname(root), "reply({summary:'local evidence', proposals:[]})")
  const { env, calls } = await fakeCoordinator(root, 'claude', google.env)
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
  assert.match(ui.page.content, /병렬 탐색  최대 2개/)
  assert.match(ui.page.content, /질문만 전송/)
  await assert.rejects(readFile(google.log), { code: 'ENOENT' })
  await ui.page.submit('/approve')
  assert.equal((await google.calls()).length, 2)
  assert.match(ui.page.content, /local evidence/)
  assert.equal((await calls()).length, 1)
  await ui.page.submit('/share 종합')
  const [first, next] = await calls()
  assert.ok(first.args.includes('--print') && first.args.includes('plan'))
  assert.equal(first.routerKey, undefined)
  assert.ok(next.args.includes('example-session'))
  assert.match(next.prompt, /local evidence.*local evidence/)
  assert.ok(next.prompt.endsWith('종합'))
  await ui.page.submit('/approve')
  assert.match(ui.page.content, /승인할 제안이 없습니다/)
  assert.equal((await google.calls()).length, 2)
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
  assert.match(renderMenu(ui), /Enter details/)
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

test('the collaboration menu sends a question to both CLIs after approval and can share both replies', async t => {
  const root = await project(t)
  const { env, calls } = await fakeCoordinator(root, 'claude')
  await fakeCoordinator(root, 'codex')
  await vibeSettings({ root, set: ['orchestrator=claude'] })
  const ui = await createMenu({ targetRoot: root, env })
  const team = () => handleKey(ui, undefined, { name: 'g', ctrl: true })
  await team()
  assert.equal(ui.page.title, 'Agent team')
  await keys(ui, 'down', 'return')
  handleKey(ui, '두 의견을 비교해 줘', {})
  await keys(ui, 'return')
  assert.match(ui.page.content, /Read-only research.*2/)
  assert.match(ui.page.content, /read this workspace directly/)
  await assert.rejects(calls(), { code: 'ENOENT' })
  await team()
  await keys(ui, 'return')
  await ui.page.submit('/approve')
  assert.match(ui.page.content, /claude report/)
  assert.match(ui.page.content, /codex report/)
  assert.equal((await calls()).length, 2)
  await team()
  await keys(ui, 'down', 'down', 'return')
  handleKey(ui, '정리해 줘', {})
  await keys(ui, 'return')
  assert.match((await calls())[2].prompt, /claude report.*codex report/)
  assert.equal(ui.page.kind, 'chat')
  assert.equal(ui.done, false)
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

test('team manager works with coordination off, previews the selected prerequisites and answers a live question', async t => {
  const { fixture, commit } = await import('./helpers/work-fixture.mjs')
  const { claimWork, updateWork, workBoard, configureWork } = await import('../src/work-groups.mjs')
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
  const team = () => handleKey(ui, undefined, { ctrl: true, name: 'g' })
  const choose = async pattern => {
    const index = ui.page.items.findIndex(row => pattern.test(row.label))
    assert.ok(index >= 0, 'missing menu row ' + pattern + ' on ' + ui.page.title)
    ui.page.index = index
    await keys(ui, 'return')
  }
  const approve = async () => {
    await team()
    await choose(/확인한 실행안 승인/)
  }
  await team()
  await choose(/구현 맡기기와 진행 확인/)
  await choose(/맡길 작업 선택/)
  await choose(/T003/)
  assert.match(ui.page.items[0].label, /\[\+\].*T001/)
  await keys(ui, 'end', 'return')
  await choose(/실행 계획 직접 설정/)
  await ui.page.submit('team')
  assert.equal(ui.page.title, '동시 구현 담당 수')
  await choose(/최대 2명/)
  assert.match(ui.page.content, /동시 작업자 최대 2명/)
  assert.match(ui.page.content, /실행 전 확인[\s\S]*T001[\s\S]*T003/)
  await approve()
  assert.match(ui.page.content, /team 생성 완료/)
  const group = { ...setup, work: 'team' }
  assert.deepEqual((await workBoard(group)).tasks.map(task => task.id), ['T001', 'T003'])
  const attempt = await claimWork({ ...group, task: 'T001' })
  await team()
  await choose(/구현 맡기기와 진행 확인/)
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
  await approve()
  const board = await workBoard(group)
  assert.equal(board.attempts[0].directive.note, 'json')
  assert.equal(board.attempts[0].status, 'doing')
  assert.equal(board.limits.workers, 2)
  await configureWork({ ...group, verify: ['node --version'] })
  await team()
  await choose(/구현 맡기기와 진행 확인/)
  await choose(/^team /)
  await choose(/구현과 검토 담당 배정/)
  await choose(/^Claude$/)
  await choose(/^Claude$/)
  assert.equal(ui.page.title, '총 배정 한도')
  await choose(/^5회/)
  assert.match(ui.page.content, /최대 5회 배정/)
  await assert.rejects(calls(), { code: 'ENOENT' })
})

test('D previews delegation from the board and switching language keeps setup and dispatch approvals separate', async t => {
  const root = await project(t)
  const { commit } = await import('./helpers/work-fixture.mjs')
  const { workStatus } = await import('../src/work-groups.mjs')
  const { env, calls } = await fakeCoordinator(path.dirname(root), 'codex')
  await vibeSettings({ root, set: ['orchestrator=off', 'agents=codex', 'session-push=false', 'coord-push=false'] })
  await commit(root)
  const ui = await createMenu({ targetRoot: root, env })
  await keys(ui, 'down', 'return')
  assert.match(renderMenu(ui), /D delegate/)
  await keys(ui, 'd')
  assert.equal(ui.page.kind, 'chat')
  assert.match(ui.page.content, /Create implementation plan/)
  assert.deepEqual((await workStatus({ targetRoot: root })).groups, [])
  await ui.page.submit('/language')
  await keys(ui, 'down', 'return')
  assert.equal(ui.language, 'ko')
  assert.match(ui.page.hint, /승인/)
  await ui.page.submit('/approve')
  assert.match(ui.page.content, /Created plan-.*\n\n실행 전 확인\n백그라운드 실행/)
  await handleKey(ui, undefined, { ctrl: true, name: 'g' })
  assert.match(ui.page.items[1].label, /승인/)
  await keys(ui, 'end', 'return')
  assert.match(ui.page.content, /제안을 취소/)
  await assert.rejects(calls(), { code: 'ENOENT' })
})
