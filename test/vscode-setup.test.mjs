import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { composer } from './helpers/webview-composer.mjs'

const tools = ['claude', 'codex', 'agy'].map(tool => ({ tool, available: tool !== 'agy' }))
const levels = ['performance', 'quality', 'design', 'ux', 'product']
const info = extra => ({ agents: '?', yammyLevel: 'performance', tools, levels, ...extra })
const plain = value => JSON.parse(JSON.stringify(value))

function sheet() {
  const view = composer(), { $, post, render } = view
  render({ setup: true })
  const open = () => !!$('#setup').open
  const button = tool => $('#setupTools').children.find(item => item.dataset.tool === tool)
  const badges = () => Object.fromEntries($('#setupTools').children.map(item => [item.dataset.tool, item.children.at(-1).textContent]))
  const save = () => $('#setup form').onsubmit({ preventDefault() {} })
  const saves = () => plain(view.sent.filter(message => message.type === 'saveSetup'))
  const reply = extra => post({ type: 'setup', request: view.sent.at(-1).request, ...extra })
  const hold = () => {
    $('#yammy').click()
    view.type('10분')
    view.enter()
    post({ type: 'setup', held: '/gusta-yammy 10분', reason: 'agents', result: info() })
  }
  const pressed = () => $('#setupLevels').children.filter(item => item.ariaPressed === 'true').map(item => item.value)
  return { ...view, open, button, badges, save, saves, reply, hold, pressed }
}

test('a held Yammy request takes an ordered tool list, saves it and goes out exactly once', () => {
  const s = sheet(), { $ } = s
  s.hold()
  assert.ok(s.open())
  assert.equal($('#setupRequest').textContent, '/gusta-yammy 10분')
  assert.equal($('#setupScope').hidden, false)
  assert.deepEqual(s.pressed(), ['performance'])
  assert.ok($('#setupAccept').disabled)
  assert.ok(s.button('agy').disabled)
  s.save()
  assert.deepEqual(s.saves(), [])
  s.button('claude').click()
  s.button('codex').click()
  assert.deepEqual(s.badges(), { claude: '1', codex: '2', agy: '' })
  s.button('claude').click()
  assert.deepEqual(s.badges(), { claude: '', codex: '1', agy: '' })
  s.button('codex').click()
  s.button('claude').click()
  s.button('codex').click()
  s.save()
  s.save()
  const [{ request, ...saved }, ...more] = s.saves()
  assert.deepEqual(saved, { type: 'saveSetup', generation: 1, agents: 'claude,codex', yammyLevel: 'performance', global: false })
  assert.equal(more.length, 0)
  assert.equal(s.requests().length, 1)
  const done = { type: 'setup', request, saved: true, result: info({ agents: 'claude,codex' }) }
  s.post({ ...done, request: request - 1 })
  assert.equal(s.requests().length, 1)
  s.post(done)
  s.post(done)
  assert.ok(!s.open())
  assert.deepEqual(s.requests(), ['/gusta-yammy 10분', '/gusta-yammy 10분'])
  assert.equal(s.input.value, '')
})

test('Cancel, Escape and a lost connection return the held request without posting', () => {
  for (const leave of [s => s.$('#setupCancel').click(), s => s.$('#setup').oncancel(), s => s.render({ setup: true, connection: 'offline' }),
    s => s.render({ setup: true, generation: 2, draftFrom: 1, connection: 'connecting' })]) {
    const s = sheet()
    s.hold()
    s.button('claude').click()
    const before = s.sent.length
    leave(s)
    assert.ok(!s.open())
    assert.equal(s.input.value, '10분')
    assert.equal(s.$('#yammy').ariaPressed, 'true')
    assert.equal(s.sent.length, before)
  }
  const s = sheet()
  s.hold()
  s.render({ setup: true, generation: 2 })
  assert.ok(!s.open())
  assert.equal(s.input.value, '')
})

test('errors stay in the sheet, and a global save the project overrides is not sent', () => {
  const s = sheet(), { $ } = s
  s.hold()
  s.button('codex').click()
  $('#setupGlobal').click()
  s.save()
  assert.equal(s.saves().at(-1).global, true)
  s.reply({ error: 'cannot write' })
  assert.equal($('#setupHint').textContent, 'cannot write')
  assert.equal($('#setupAccept').disabled, false)
  s.save()
  s.reply({ saved: true, result: info() })
  assert.ok(s.open())
  assert.match($('#setupHint').textContent, /this project has its own value/)
  assert.equal(s.requests().length, 1)
  $('#setupProject').click()
  s.save()
  assert.equal(s.saves().at(-1).global, false)
  s.reply({ saved: true, result: info({ agents: 'codex' }) })
  assert.equal(s.requests().length, 2)
})

const suggestion = { key: 'yammy-level', value: 'ux', why: 'This changes a flow', current: 'performance', request: '/gusta-yammy flows' }
const text = node => typeof node === 'string' ? node : [node.textContent, ...node.children.map(text)].filter(Boolean).join(' ')
const buttons = card => card.children.at(-1).children

test('a suggestion card changes the value and runs the original request again', () => {
  const s = sheet(), { $ } = s, card = $('#suggestion')
  assert.ok(card.hidden)
  s.render({ setup: true, revision: 1, suggestion })
  assert.equal(card.hidden, false)
  assert.match(text(card), /Performance.*→.*User flows.*This changes a flow/)
  buttons(card)[1].click()
  assert.deepEqual([s.sent.at(-1).type, s.open(), $('#setupAccept').disabled], ['setup', true, true])
  s.reply({ result: info({ agents: 'claude' }) })
  assert.deepEqual(s.pressed(), ['ux'])
  assert.equal($('#setupAccept').textContent, 'Change to User flows and run again')
  s.save()
  const { request, ...saved } = s.saves().at(-1)
  assert.deepEqual(saved, { type: 'saveSetup', generation: 1, yammyLevel: 'ux', global: false })
  s.reply({ saved: true, result: info({ agents: 'claude', yammyLevel: 'ux' }) })
  assert.deepEqual(s.requests(), ['/gusta-yammy flows'])
  s.render({ setup: true, revision: 2, active: true })
  assert.ok(card.hidden)
})

test('an agents suggestion preselects its order; Cancel leaves the composer alone and Keep hides the card', () => {
  const s = sheet(), { $ } = s, card = $('#suggestion')
  const shown = { setup: true, revision: 1, suggestion: { ...suggestion, key: 'agents', value: 'codex,claude', current: '?', request: 'plan it' } }
  s.render(shown)
  s.type('next idea')
  buttons(card)[1].click()
  s.reply({ result: info() })
  assert.deepEqual(s.badges(), { claude: '2', codex: '1', agy: '' })
  assert.ok($('#setupScope').hidden)
  $('#setupCancel').click()
  assert.equal(s.input.value, 'next idea')
  assert.deepEqual([s.saves().length, s.requests().length, card.hidden], [0, 0, false])
  buttons(card)[0].click()
  assert.ok(card.hidden)
  s.render(shown)
  assert.ok(card.hidden)
  s.render({ ...shown, revision: 3 })
  assert.equal(card.hidden, false)
})

test('an older CLI shows no card or sheet, and the page loads the sheet safely', () => {
  const s = composer()
  s.render({ suggestion })
  s.post({ type: 'setup', held: '/gusta-yammy', result: info() })
  assert.ok(s.$('#suggestion').hidden)
  assert.ok(!s.$('#setup').open)
  s.type('hello')
  s.enter()
  assert.deepEqual(s.requests(), ['hello'])
  const read = file => readFileSync(new URL('../vscode/chat/view/' + file, import.meta.url), 'utf8')
  const page = read('index.html'), code = read('setup.js')
  assert.ok(page.indexOf('{{setup}}') > 0 && page.indexOf('{{setup}}') < page.indexOf('{{script}}'))
  assert.doesNotMatch(code, /innerHTML|outerHTML|eval\(|document\.write/)
  for (const [, id] of code.matchAll(/\$\('#(\w+)/g)) assert.equal(page.split('id="' + id + '"').length, 2, id)
})
