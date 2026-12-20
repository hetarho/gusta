import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../vscode/chat/view/picker.js', import.meta.url), 'utf8')

test('the picker shows a pending agy lookup, allows retry and applies the chosen model', () => {
  const nodes = new Map(), requests = []
  const element = () => ({
    dataset: {}, children: [], classList: { toggle() {} },
    setAttribute(key, value) { this[key] = value },
    append(...items) { this.children.push(...items) },
    replaceChildren() { this.children = [] },
    showModal() { this.open = true }, close() { this.open = false },
    querySelector() { return this.children.find(item => item.ariaPressed === 'true') }, focus() {},
  })
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element())
    return nodes.get(selector)
  }
  const picker = runInNewContext(source + '\nagentPicker()', {
    $, element, document: { createElementNS: element }, t: en => en,
    state: { messages: [], modelSelection: true, googleModels: true },
    names: { claude: 'Claude', google: 'Google', codex: 'Codex', openrouter: 'OpenRouter' }, send: (type, data) => requests.push({ type, ...data }),
  })
  let choice
  picker.open('coordinator', { provider: 'claude' }, value => { choice = value })
  const [claude, google, codex, unavailable] = $('#tools').children
  assert.ok(!claude.disabled && !google.disabled && !codex.disabled)
  assert.equal(unavailable.disabled, true)
  assert.equal(unavailable.onclick, undefined)
  google.onclick()
  picker.receive({ claude: ['other'] })
  assert.equal($('#models')['aria-busy'], 'true')
  assert.match($('#modelStatus').textContent, /Loading agy/)
  assert.equal($('#apply').disabled, false)
  claude.onclick()
  assert.equal($('#modelStatus').textContent, '')
  google.onclick()
  assert.deepEqual(requests, [{ type: 'models' }, { type: 'models', provider: 'google' }])
  picker.receive({ google: [] })
  assert.equal($('#retryModels').hidden, false)
  $('#retryModels').onclick()
  assert.equal($('#retryModels').hidden, true)
  assert.equal(requests.length, 3)
  const field = $('#customModel')
  field.value = 'manual-id'
  field.oninput()
  picker.receive({ google: ['example-a', 'example-b'] })
  assert.equal(field.value, 'manual-id')
  assert.equal($('#models')['aria-busy'], 'false')
  assert.match($('#modelStatus').textContent, /2/)
  $('#models').children[2].onclick()
  assert.equal(choice, undefined)
  $('#picker form').onsubmit({ preventDefault() {} })
  assert.deepEqual({ ...choice }, { provider: 'google', model: 'example-b' })
})
