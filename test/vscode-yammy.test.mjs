import assert from 'node:assert/strict'
import test from 'node:test'
import { composer } from './helpers/webview-composer.mjs'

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
  render({ ...agy, approval: { id: 'proposal', action: 'stop', preview: 'plan' } })
  assert.equal($('#approve').textContent, 'Approve and stop')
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
  render({ generation: 2, draftFrom: 1, connection: 'connecting' })
  render({ generation: 2, draftFrom: 1 })
  assert.deepEqual(requests(), [])
  assert.equal(input.value, 'check startup')
  assert.equal($('#yammy').ariaPressed, 'true')
  render({ generation: 3 })
  assert.equal($('#yammy').ariaPressed, 'false')
  assert.equal(input.value, '')
})

test('Yammy stays separate from the Tasks tab, other commands and approvals', () => {
  const { $, input, enter, render, opened, requests } = composer()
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
