import assert from 'node:assert/strict'
import test from 'node:test'
import { composer } from './helpers/webview-composer.mjs'

test('Up and Down recall sent messages like a terminal and bring the draft back', () => {
  const { input, type, press, enter, render, requests, saved } = composer()
  assert.equal(press('ArrowUp'), false, 'no history yet: the caret moves as usual')
  for (const text of ['first', 'second', 'first']) {
    type(text)
    enter()
    render()
  }
  assert.deepEqual(requests(), ['first', 'second', 'first'])
  // A repeat moves to the newest place, as an erase-duplicates shell history does.
  assert.deepEqual([...saved().sent], ['second', 'first'])
  type('draft')
  assert.ok(press('ArrowUp'))
  assert.equal(input.value, 'first')
  assert.ok(press('ArrowUp'))
  assert.equal(input.value, 'second')
  assert.ok(press('ArrowUp'), 'the oldest entry holds')
  assert.equal(input.value, 'second')
  assert.ok(press('ArrowDown'))
  assert.equal(input.value, 'first')
  assert.ok(press('ArrowDown'))
  assert.equal(input.value, 'draft')
  assert.equal(press('ArrowDown'), false)
  assert.ok(press('ArrowUp'))
  enter()
  assert.deepEqual(requests().at(-1), 'first')
  assert.equal(input.value, '')
})

test('arrows move inside a multi-line message and recall only from its first or last line', () => {
  const { input, type, press, enter, render } = composer({ saved: { sent: ['one\ntwo', 'three'] } })
  type('line a\nline b')
  assert.equal(press('ArrowUp'), false, 'the caret is on the last line')
  input.selectionStart = input.selectionEnd = 2
  assert.ok(press('ArrowUp'))
  assert.equal(input.value, 'three')
  assert.ok(press('ArrowUp'))
  assert.equal(input.value, 'one\ntwo')
  assert.equal(input.selectionStart, 0, 'a long entry opens at its top so Up continues')
  assert.equal(press('ArrowDown'), false, 'Down first walks to the last line')
  input.selectionStart = input.selectionEnd = input.value.length
  assert.ok(press('ArrowDown'))
  assert.equal(input.value, 'three')
  input.selectionStart = 0
  assert.equal(press('ArrowUp'), false, 'a selection is never replaced')
  type('edited')
  enter()
  render()
  type('')
  assert.ok(press('ArrowUp'))
  assert.equal(input.value, 'edited')
})

test('only typed messages enter the history, and a Yammy request is kept as its command', () => {
  const { $, input, type, press, enter, render, saved } = composer()
  $('#share').click()
  render()
  type('check startup')
  $('#yammy').click()
  enter()
  render()
  assert.deepEqual([...saved().sent], ['/gusta-yammy check startup'])
  assert.ok(press('ArrowUp'))
  assert.equal(input.value, '/gusta-yammy check startup')
})

test('the waiting line names the activity and counts the turn time without announcing it', () => {
  const { $, render, post, tick, ticking } = composer()
  render({ active: true, speaker: 'agy', elapsed: 65000 })
  assert.equal($('#waiting .activity').textContent, 'Waiting for a response…')
  assert.equal($('#waiting .elapsed').textContent, ' · 1m 5s')
  assert.ok(ticking())
  post({ type: 'progress', text: 'Reading the plan', activity: 'reading' })
  assert.equal($('#waiting .activity').textContent, 'Reading files…')
  assert.equal($('#waiting .partial').textContent, 'Reading the plan')
  post({ type: 'progress', text: '', activity: 'constructor' })
  assert.equal($('#waiting .activity').textContent, 'Waiting for a response…')
  tick()
  assert.match($('#waiting .elapsed').textContent, /^ · 1m [56]s$/)
  render({ active: false })
  assert.equal(ticking(), false)
  render({ active: true, speaker: 'GUSTA', elapsed: 0 })
  assert.equal($('#waiting .activity').textContent, 'Working…')
  assert.equal($('#waiting .elapsed').textContent, ' · 0s')
})

test('the planning agent stands on the owner\'s side with its name and answers no question (ARCH-51)', () => {
  const { $, render } = composer()
  const rows = () => $('#thread').children.map(row => [row.className, row.children.filter(child => child.tag === 'strong').map(child => child.textContent)])
  const question = { who: 'claude', text: 'Which?', choices: ['A', 'B'] }
  const buttons = () => $('#thread').children[0].children.find(child => child.className === 'options').children
  render({ revision: 1, messages: [question, { who: 'user', text: 'A', author: 'planner' }, { who: 'user', text: 'Ask the owner', author: 'server' }] })
  assert.deepEqual(rows().slice(1), [['mine', ['planning agent']], [undefined, ['GUSTA']]])
  assert.deepEqual(buttons().map(button => [button.textContent, button.disabled]), [['A', false], ['B', false]])
  render({ revision: 2, messages: [question, { who: 'user', text: 'B' }] })
  assert.deepEqual(rows()[1], ['mine', []])
  assert.deepEqual(buttons().map(button => button.textContent), ['A', '✓ B'])
})
