import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { composer } from './helpers/webview-composer.mjs'

const policy = { text: 'Use claude, then codex.', tools: ['claude', 'codex'], switchAt: 90, source: 'route', warning: null }
const tools = [{ tool: 'claude', available: true, usage: { percent: 34.4, resetAt: null, at: null } },
  { tool: 'codex', available: true, usage: null }, { tool: 'agy', available: false, usage: null }]
const levels = ['performance', 'quality', 'design', 'ux', 'product']
const info = extra => ({ policy, yammyLevel: 'performance', tools, levels, ...extra })
const plain = value => JSON.parse(JSON.stringify(value))
const suggestion = { key: 'yammy-level', value: 'ux', why: 'This changes a flow', current: 'performance', request: '/gusta-yammy flows' }
const agents = { key: 'agents', value: 'codex,claude', why: 'Cost', current: policy.text, request: 'plan it' }
const text = node => typeof node === 'string' ? node : [node.textContent, ...node.children.map(text)].filter(Boolean).join(' ')
const buttons = card => card.children.at(-1).children

// Opens the sheet from a suggestion card and, unless told otherwise, answers with the CLI's setup reply.
function sheet({ shown = suggestion, state = {}, answer = info() } = {}) {
  const view = composer(), { $, post, render } = view
  const base = { setup: true, revision: 1, suggestion: shown, ...state }
  render(base)
  buttons($('#suggestion'))[1].click()
  const reply = extra => post({ type: 'setup', request: view.sent.at(-1).request, ...extra })
  if (answer) reply({ result: answer })
  const open = () => !!$('#setup').open
  const save = () => $('#setup form').onsubmit({ preventDefault() {} })
  const saves = () => plain(view.sent.filter(message => message.type === 'saveSetup'))
  const edit = value => { $('#setupPolicy').value = value; $('#setupPolicy').oninput() }
  const level = value => $('#setupLevels').children.find(item => item.value === value).click()
  const pressed = () => $('#setupLevels').children.filter(item => item.ariaPressed === 'true').map(item => item.value)
  return { ...view, base, reply, open, save, saves, edit, level, pressed }
}

test('the sheet shows the policy, how it is read, the tools and the five Yammy scopes without click-order controls', () => {
  const s = sheet({ shown: { ...suggestion, value: 'quality' } }), { $ } = s
  assert.ok(s.open())
  assert.equal($('#setupPolicy').value, policy.text)
  assert.equal($('#setupPolicy').disabled, false)
  assert.equal($('#setupInterpretation').textContent, 'Tools in order: Claude → Codex\nSwitches at: 90% usage\nSource: saved interpretation')
  assert.equal($('#setupWarning').hidden, true)
  const rows = $('#setupTools').children
  assert.deepEqual(rows.map(row => [row.tag, row.onclick, row.children.slice(1).map(text).join(' | ')]), [
    ['li', undefined, 'Claude | signed in · usage 34%'], ['li', undefined, 'Codex | signed in · usage unknown'],
    ['li', undefined, 'Antigravity (agy) | check sign-in or installation · usage unknown']])
  assert.deepEqual($('#setupLevels').children.map(item => item.value), levels)
  assert.deepEqual(s.pressed(), ['quality'])
  assert.deepEqual([$('#setupProject').ariaPressed, $('#setupGlobal').ariaPressed], ['true', 'false'])
  const stale = sheet({ answer: info({ policy: { ...policy, tools: ['claude'], switchAt: null, source: 'stale', warning: 'not interpreted' } }) })
  assert.match(stale.$('#setupInterpretation').textContent, /Switches at: none\nSource: default, the text is not interpreted yet/)
  assert.deepEqual([stale.$('#setupWarning').hidden, stale.$('#setupWarning').textContent], [false, 'not interpreted'])
  $('#setupPolicy').value = 'first line\n\nsecond ' + 'x'.repeat(700)
  $('#setupPolicy').oninput()
  assert.equal($('#setupPolicy').value.length, 600)
  assert.match($('#setupPolicy').value, /^first line second x/)
})

test('a changed scope is saved once and the original request runs again', () => {
  const s = sheet(), { $ } = s
  assert.equal(s.sent.at(-1).type, 'setup')
  assert.deepEqual(s.pressed(), ['ux'])
  s.save()
  s.save()
  const [{ request, ...saved }, ...more] = s.saves()
  assert.deepEqual(saved, { type: 'saveSetup', generation: 1, yammyLevel: 'ux', global: false })
  assert.equal(more.length, 0)
  assert.deepEqual(s.requests(), [])
  const done = { type: 'setup', request, saved: true, result: info({ yammyLevel: 'ux' }) }
  s.post({ ...done, request: request - 1 })
  s.post(done)
  s.post(done)
  assert.ok(!s.open())
  assert.deepEqual(s.requests(), ['/gusta-yammy flows'])
  s.render({ ...s.base, revision: 2, active: true })
  assert.ok($('#suggestion').hidden)
})

test('a changed policy goes out as exactly one chat message with its scope and the original request', () => {
  const s = sheet({ shown: agents }), { $ } = s
  assert.equal($('#setupPolicy').value, 'codex,claude')
  s.save()
  s.save()
  assert.deepEqual(s.saves(), [])
  assert.ok(!s.open())
  assert.deepEqual(s.requests(), ['Change the agents policy for this project to: "codex,claude". ' +
    'Save it with its interpretation and state the interpretation, then continue: plan it'])
})

test('a scope and a policy change save the scope first, and a project value stops a global save', () => {
  const s = sheet({ shown: agents }), { $ } = s
  s.edit('Only codex.')
  s.level('design')
  $('#setupGlobal').click()
  s.save()
  assert.deepEqual([s.saves().at(-1).yammyLevel, s.saves().at(-1).global], ['design', true])
  s.reply({ error: 'cannot write' })
  assert.equal($('#setupHint').textContent, 'cannot write')
  assert.equal($('#setupAccept').disabled, false)
  s.save()
  s.reply({ saved: true, result: info() })
  assert.ok(s.open())
  assert.match($('#setupHint').textContent, /this project has its own value/)
  assert.deepEqual(s.requests(), [])
  $('#setupProject').click()
  s.save()
  assert.equal(s.saves().at(-1).global, false)
  s.reply({ saved: true, result: info({ yammyLevel: 'design' }) })
  assert.equal(s.requests().length, 1)
  assert.match(s.requests()[0], /for this project to: "Only codex\.".*then continue: plan it$/)
  const all = sheet({ shown: agents })
  all.$('#setupGlobal').click()
  all.save()
  assert.match(all.requests()[0], /for all projects to:/)
})

test('nothing is sent while nothing changed, the policy is empty or no coordinator is selected', () => {
  const s = sheet(), { $ } = s
  s.level('performance')
  assert.ok($('#setupAccept').disabled)
  s.edit('   ')
  assert.ok($('#setupAccept').disabled)
  s.save()
  assert.deepEqual([s.saves().length, s.requests().length, s.open()], [0, 0, true])
  for (const state of [{ provider: null }, { access: null }]) {
    const none = sheet({ state })
    none.save()
    assert.deepEqual([none.saves().length, none.requests().length, none.open()], [0, 0, true])
    assert.match(none.$('#setupHint').textContent, /Choose a coordinator/)
  }
})

test('Cancel, Escape and a lost connection return the request to the composer once', () => {
  for (const leave of [s => s.$('#setupCancel').click(), s => s.$('#setup').oncancel(), s => s.render({ ...s.base, connection: 'offline' }),
    s => s.render({ ...s.base, generation: 2, draftFrom: 1, connection: 'connecting' })]) {
    const s = sheet()
    s.type('next idea')
    leave(s)
    assert.ok(!s.open())
    assert.equal(s.input.value, 'flows\nnext idea')
    assert.equal(s.$('#yammy').ariaPressed, 'true')
    assert.deepEqual([s.saves().length, s.requests().length], [0, 0])
  }
  const changed = sheet()
  changed.render({ ...changed.base, generation: 2 })
  assert.equal(changed.input.value, '')
  const twice = sheet({ shown: agents })
  twice.$('#setupCancel').click()
  buttons(twice.$('#suggestion'))[1].click()
  twice.$('#setupCancel').click()
  assert.equal(twice.input.value, 'plan it')
})

const listed = () => info({ tools: [{ ...tools[0], models: ['opus', 'sonnet'], model: 'opus',
  names: { opus: 'opus 5.6', sonnet: 'sonnet' }, own: { model: 'claude-opus-5-6', name: 'opus 5.6' } },
  { ...tools[1], models: ['gpt'], model: null }, { ...tools[2], models: [], model: 'difficulty' }] })
const controls = s => s.$('#setupTools').children.map(row => row.children.find(item => item.tag === 'select'))
const pick = (select, value) => { select.value = value; select.onchange() }

test('each tool row chooses its own setting, by difficulty or a listed model and Save sends only the changed choices', () => {
  const s = sheet({ shown: { ...suggestion, value: 'performance' }, answer: listed() }), { $ } = s
  const [claude, codex, agy] = controls(s)
  const offered = select => select.children.map(option => [option.value, option.textContent])
  assert.deepEqual(offered(claude), [['', "Tool's setting (opus 5.6)"], ['difficulty', 'By difficulty'], ['opus', 'opus 5.6'], ['sonnet', 'sonnet']])
  // Without names and an own setting in the payload the list stands as it is.
  assert.deepEqual(offered(codex), [['', "Tool's setting"], ['difficulty', 'By difficulty'], ['gpt', 'gpt']])
  assert.deepEqual([claude.value, codex.value, agy.value], ['opus', '', 'difficulty'])
  assert.deepEqual([claude.disabled, codex.disabled, agy.disabled], [false, false, true])
  // By difficulty without a list, GUSTA has no model to pick.
  assert.equal($('#setupTools').children[2].children.find(item => item.tag === 'p').hidden, true)
  assert.ok($('#setupAccept').disabled)
  pick(claude, 'sonnet')
  pick(claude, 'opus')
  assert.ok($('#setupAccept').disabled)
  pick(claude, '')
  pick(codex, 'gpt')
  s.render({ ...s.base, language: 'ko' })
  assert.deepEqual(controls(s).map(select => select.value), ['', 'gpt', 'difficulty'])
  s.save()
  const { request, ...saved } = s.saves()[0]
  assert.deepEqual(saved, { type: 'saveSetup', generation: 1, yammyLevel: 'performance', global: false, models: { claude: null, codex: 'gpt' } })
  assert.deepEqual(controls(s).map(select => select.disabled), [true, true, true])
  // The project keeps its own choice, so a save for all projects did not reach it.
  s.reply({ saved: true, result: listed() })
  assert.ok(s.open())
  assert.match($('#setupHint').textContent, /./)
  assert.deepEqual(s.requests(), [])
})

test('by difficulty says under the list that GUSTA picks the model, and is saved as that choice', () => {
  const s = sheet({ shown: { ...suggestion, value: 'performance' }, answer: listed() })
  const note = () => s.$('#setupTools').children[0].children.find(item => item.tag === 'p')
  assert.equal(note().textContent, 'GUSTA picks the model by the work.')
  assert.equal(note().hidden, true)
  pick(controls(s)[0], 'difficulty')
  assert.equal(note().hidden, false)
  // A redraw, as for another language, keeps the pick and its note.
  s.render({ ...s.base, language: 'ko' })
  assert.deepEqual([controls(s)[0].value, note().hidden], ['difficulty', false])
  s.save()
  assert.deepEqual(s.saves()[0].models, { claude: 'difficulty' })
})

test('a saved model the tool no longer lists is shown as such, and the tool\'s own setting replaces it', () => {
  const answer = listed()
  Object.assign(answer.tools[0], { model: 'old', names: { ...answer.tools[0].names, old: 'old 4.0' } })
  // Without a list nothing says the model is gone, but the choice can still be cleared.
  answer.tools[2].model = 'flash'
  const s = sheet({ shown: { ...suggestion, value: 'performance' }, answer })
  const note = () => s.$('#setupTools').children[0].children.find(item => item.tag === 'p')
  const last = select => [select.value, select.children.at(-1).textContent, select.disabled]
  assert.deepEqual(last(controls(s)[0]), ['old', 'old 4.0 (no longer listed)', false])
  assert.deepEqual([note().textContent, note().hidden], ['The tool no longer lists this model, so GUSTA picks one by the work.', false])
  assert.deepEqual(last(controls(s)[2]), ['flash', 'flash', false])
  assert.ok(s.$('#setupAccept').disabled)
  pick(controls(s)[0], '')
  pick(controls(s)[2], '')
  assert.equal(note().hidden, true)
  assert.equal(s.$('#setupAccept').disabled, false)
  s.save()
  assert.deepEqual(s.saves()[0].models, { claude: null, agy: null })
})

test('the own setting of a tool without a list can be changed, and by difficulty there names no model', () => {
  const answer = listed()
  answer.tools[2].model = null
  const s = sheet({ shown: { ...suggestion, value: 'performance' }, answer })
  const agy = controls(s)[2]
  assert.deepEqual([agy.value, agy.disabled], ['', false])
  pick(agy, 'difficulty')
  assert.equal(s.$('#setupTools').children[2].children.find(item => item.tag === 'p').hidden, true)
  s.save()
  assert.deepEqual(s.saves()[0].models, { agy: 'difficulty' })
})

test('Cancel discards the model choices', () => {
  const s = sheet({ answer: listed() }), { $ } = s
  pick(controls(s)[0], 'sonnet')
  $('#setupCancel').click()
  assert.deepEqual(s.saves(), [])
  buttons($('#suggestion'))[1].click()
  s.reply({ result: listed() })
  assert.equal(controls(s)[0].value, 'opus')
})

test('a coordinator that sends no model list gets no control', () => {
  const s = sheet()
  assert.deepEqual(controls(s), [undefined, undefined, undefined])
  s.save()
  assert.ok(!('models' in s.saves()[0]))
})

test('the card names both values and Keep hides it until the next suggestion', () => {
  const s = sheet({ answer: null }), { $ } = s, card = $('#suggestion')
  $('#setupCancel').click()
  assert.match(text(card), /Performance.*→.*User flows.*This changes a flow/)
  s.render({ ...s.base, suggestion: agents, revision: 2 })
  assert.match(text(card), /Use claude, then codex\..*→.*Codex, Claude.*Cost/)
  buttons(card)[0].click()
  assert.ok(card.hidden)
  s.render({ ...s.base, suggestion: agents, revision: 2 })
  assert.ok(card.hidden)
  s.render({ ...s.base, suggestion: agents, revision: 3 })
  assert.equal(card.hidden, false)
})

test('an older CLI shows no card or sheet, and the page loads the sheet safely', () => {
  const s = composer()
  s.render({ suggestion })
  s.post({ type: 'setup', request: 1, result: info() })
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
