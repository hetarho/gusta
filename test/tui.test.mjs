import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import test from 'node:test'
import { createMenu } from '../src/tui-model.mjs'
import { handleKey, renderMenu, runTUI } from '../src/tui.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { fixture } from './helpers/vibe-fixture.mjs'

async function project(t) {
  const { root, temporary } = await fixture(t, 1)
  const before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
  })
  return root
}

async function keys(ui, ...names) {
  for (const name of names) await handleKey(ui, undefined, { name })
}

test('menu edits the intended scope, follows inheritance and passes only the typed request for launch', async t => {
  const root = await project(t)
  const ui = await createMenu({ targetRoot: root })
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
  assert.deepEqual(ui.launch, { targetRoot: root, request })
  assert.equal(ui.done, true)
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
