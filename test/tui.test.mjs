import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import test from 'node:test'
import { createMenu } from '../src/tui-model.mjs'
import { handleKey, renderMenu, runTUI } from '../src/tui.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { fakeGoogle } from './helpers/google-fixture.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'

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
  await keys(ui, 'escape', 'down', 'down', 'return', 'tab')
  assert.match(ui.page.title, /전역/)
  await keys(ui, 'return', 'down', 'down', 'return')
  assert.match(ui.page.message, /codex \(global\)/)
  await assert.rejects(readFile(path.join(root, 'spec/SETTINGS.md')), { code: 'ENOENT' })
  await keys(ui, 'tab', 'return', 'home', 'return')
  assert.match(ui.page.message, /off \(file\)/)
  await keys(ui, 'return', 'end', 'return')
  assert.match(ui.page.message, /codex \(global\)/)
  await keys(ui, 'escape', 'down', 'down', 'down', 'return')
  assert.match(ui.page.title, /스킬 설치/)
  await keys(ui, 'return')
  const lock = path.join(root, '.gusta-lock.json')
  await assert.rejects(readFile(lock), { code: 'ENOENT' })
  await keys(ui, 'down', 'down', 'down', 'return', 'down', 'return')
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
  const session = runTUI({ targetRoot: root }, { input, output })
  await started
  assert.equal(input.isRaw, true)
  input.write('\x03')
  await session
  assert.match(screen, /대화 시작.*claude/)
  assert.ok(screen.endsWith('\x1b[?1049l'))
  assert.equal(input.isRaw, false)
  assert.equal(input.listenerCount('keypress'), 0)
  assert.equal(output.listenerCount('resize'), 0)
})

async function fakeCoordinator(root, name, base = process.env) {
  const bin = path.join(root, 'bin')
  await mkdir(bin, { recursive: true })
  const log = path.join(bin, 'requests')
  const env = { ...base, PATH: bin + path.delimiter + base.PATH }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_VIBE_UNIT', 'GUSTA_ROLE']) delete env[key]
  await writeFile(path.join(bin, name), `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('--sandbox --output-schema --output-last-message --json --print --output-format --json-schema --permission-mode --allowedTools --tools --permission-prompts')
  process.exit(0)
}
if (args.includes('--version')) { console.log('test'); process.exit(0) }
const prompt = fs.readFileSync(0, 'utf8')
const send = object => console.log(JSON.stringify(object))
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, prompt, routerKey: process.env.OPENROUTER_API_KEY }) + '\\n')
console.error('private log')
send({type:'system', text:'private event'})
if (args.includes('--output-last-message')) {
  fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify({summary:'codex report', proposals:[]}))
} else if (args.includes('--json-schema')) {
  send({type:'result', subtype:'success', is_error:false, structured_output:{summary:'claude report', proposals:[]}})
} else if (prompt.endsWith('wait')) setInterval(()=>{}, 1000)
else if (args.includes('--print')) {
  send({type:'stream_event',event:{delta:{type:'text_delta', text:'partial'}}})
  send({type:'result', subtype:'success', session_id:'example-session',
    result: prompt.endsWith('다른 도구에 질문') ? '확인해 볼게요.\\nGUSTA_ACTION /scout google,google check' : '답변입니다.'})
} else {
  send({type:'thread.started',thread_id:'example-thread'})
  send({type:'item.completed',item:{type:'agent_message', text:'답변입니다.'}})
  send({type:'turn.completed'})
}
`, { mode: 0o755 })
  return { env, calls: async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse) }
}

test('Claude streams in place, previews two scouts, waits for approval and resumes with only explicitly shared results', async t => {
  const root = await project(t)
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
  assert.match(renderMenu(ui), /Enter 상세/)
  await keys(ui, 'return')
  assert.equal(ui.page.kind, 'detail')
  const screen = () => renderMenu(ui, { columns: 52, rows: 12, color: false })
  assert.match(screen(), /선행 작업 충족/)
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
  assert.equal(ui.page.title, '에이전트 협업')
  await keys(ui, 'down', 'return')
  handleKey(ui, '두 의견을 비교해 줘', {})
  await keys(ui, 'return')
  assert.match(ui.page.content, /병렬 탐색.*2개/)
  assert.match(ui.page.content, /작업 공간을 직접 읽을 수 있습니다/)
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
