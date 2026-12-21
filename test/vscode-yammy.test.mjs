import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const script = readFileSync(new URL('../vscode/chat/view/main.js', import.meta.url), 'utf8')

// Drive the real composer against the same state messages the host posts.
function composer() {
  const nodes = new Map(), sent = []
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      dataset: {}, value: '', focus() {}, close() {}, setAttribute() {}, replaceChildren() {},
      click() { if (!this.disabled) this.onclick() },
    })
    return nodes.get(selector)
  }
  let receive, choose, opened = 0
  const panel = () => ({ sync() {}, openTasks() { opened++ } })
  runInNewContext(script, {
    document: { querySelector: $, querySelectorAll: () => [] },
    window: { addEventListener: (_, listener) => { receive = listener } },
    acquireVsCodeApi: () => ({ postMessage: message => sent.push(message) }),
    agentPicker: () => ({ reset() {}, open(role, current, save) { choose = save } }),
    choiceGallery: panel, chatMenus: panel, workPanel: panel, agentListView() {}, showAgent() {}, modeName() {},
    localTool: provider => ['claude', 'codex', 'agy'].includes(provider), t: en => en, localize() {},
  })
  const render = extra => receive({ data: { type: 'state', generation: 1, connection: 'ready', trusted: true, folder: 'project',
    language: 'en', provider: 'codex', access: 'acceptEdits', defaultAccess: 'bypass', messages: [], scouts: [], ...extra } })
  render()
  const input = $('#input')
  const enter = () => input.onkeydown({ key: 'Enter', preventDefault() {} })
  return { $, input, render, enter, select: choice => choose(choice), opened: () => opened, requests: () => sent.filter(m => m.type === 'submit').map(m => m.text) }
}

test('Yammy toggles without sending, keeps the draft and applies only to one submission', () => {
  const { $, input, enter, render, requests } = composer()
  const toggle = $('#yammy')
  assert.equal(toggle.ariaPressed, 'false')
  assert.ok($('#submit').disabled)
  toggle.click()
  assert.equal(toggle.ariaPressed, 'true')
  assert.equal($('#yammyInfo').hidden, false)
  assert.equal($('#submit').disabled, false)
  input.value = '30분 동안 개선안 찾기'
  toggle.click()
  assert.equal(input.value, '30분 동안 개선안 찾기')
  toggle.click()
  assert.deepEqual(requests(), [])
  enter()
  enter()
  assert.equal(input.value, '')
  assert.equal(toggle.ariaPressed, 'false')
  render({ active: true })
  assert.ok(toggle.disabled)
  render()
  input.value = 'hello'
  enter()
  render()
  toggle.click()
  $('#submit').click()
  assert.deepEqual(requests(), ['/gusta-yammy 30분 동안 개선안 찾기', 'hello', '/gusta-yammy'])
})

test('agy runs Yammy like Claude and Codex, only with Edit or Bypass access', () => {
  const { $, input, enter, render, requests } = composer()
  const agy = { provider: 'agy', model: 'example', access: 'acceptEdits' }
  render({ ...agy, access: 'plan' })
  $('#yammy').click()
  assert.match($('#yammyHint').textContent, /Antigravity \(agy\) with Edit or Bypass/)
  render(agy)
  assert.match($('#yammyHint').textContent, /Your selected model coordinates Yammy/)
  assert.match($('#submit').title, /Send to Yammy/)
  enter()
  assert.deepEqual(requests(), ['/gusta-yammy'])
  assert.equal($('#yammy').ariaPressed, 'false')
  render({ ...agy, approval: { id: 'proposal', action: 'run', preview: 'plan' } })
  assert.equal($('#approve').textContent, 'Approve and run')
  render(agy)
  input.value = '$gusta-yammy check startup'
  enter()
  render(agy)
  input.value = 'follow up'
  enter()
  assert.deepEqual(requests(), ['/gusta-yammy', '/gusta-yammy check startup', 'follow up'])
})

test('Yammy keeps a pending draft through provider selection and resets on a new chat', () => {
  const { $, input, enter, select, render, requests } = composer()
  render({ provider: 'agy', access: undefined })
  input.value = 'check startup'
  $('#yammy').click()
  enter()
  assert.match($('#yammyHint').textContent, /Claude, Codex or Antigravity/)
  select({ provider: 'codex', access: 'acceptEdits' })
  render({ generation: 2, connection: 'connecting' })
  render({ generation: 2 })
  assert.deepEqual(requests(), [])
  assert.equal(input.value, 'check startup')
  assert.equal($('#yammy').ariaPressed, 'true')
  render({ generation: 3 })
  assert.equal($('#yammy').ariaPressed, 'false')
  assert.equal(input.value, '')
})

test('Yammy stays separate from research, the Tasks tab, other commands and approvals', () => {
  const { $, input, enter, render, opened, requests } = composer()
  $('#team').click()
  $('#yammy').click()
  assert.equal($('#team').ariaPressed, 'false')
  $('#team').click()
  assert.equal($('#yammy').ariaPressed, 'false')
  $('#yammy').click()
  input.value = 'kept draft'
  $('#openBoard').click()
  assert.equal(opened(), 1)
  assert.equal($('#yammy').ariaPressed, 'true')
  assert.equal(input.value, 'kept draft')
  input.value = '/clear'
  enter()
  assert.equal(input.value, '/clear')
  input.value = '$gusta-yammy 20 minutes'
  render({ approval: { id: 'held' } })
  enter()
  assert.deepEqual(requests(), [])
  render()
  enter()
  assert.deepEqual(requests(), ['/gusta-yammy 20 minutes'])
})
