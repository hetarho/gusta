import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../vscode/chat/view/picker.js', import.meta.url), 'utf8')

test('the picker opens at the coordinator button, offers every agent CLI, waits for one model lookup and applies the chosen model', () => {
  const nodes = new Map(), requests = []
  const element = () => ({
    dataset: {}, children: [], style: {}, classList: { toggle() {} }, removeAttribute() {}, getBoundingClientRect: () => ({ width: 0 }),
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
    $, element, document: { createElementNS: element }, t: en => en, innerWidth: 400, innerHeight: 700, addEventListener() {},
    state: { messages: [], modelSelection: true },
    names: { claude: 'Claude', codex: 'Codex', agy: 'Antigravity (agy)' }, send: (type, data) => requests.push({ type, ...data }),
  })
  let choice
  // The coordinator button sits at the bottom left: the popover opens just above it.
  $('#provider').getBoundingClientRect = () => ({ left: 12, top: 640, bottom: 668, width: 90 })
  $('#picker').offsetWidth = 360
  picker.open({ provider: 'claude' }, value => { choice = value })
  const { left, top, bottom, maxHeight } = $('#picker').style
  assert.deepEqual({ left, top, bottom, maxHeight }, { left: '12px', top: 'auto', bottom: '66px', maxHeight: '626px' })
  const [claude, codex, agy] = $('#tools').children
  assert.equal($('#tools').children.length, 3)
  assert.ok(!claude.disabled && !codex.disabled && !agy.disabled)
  assert.deepEqual(requests, [{ type: 'models' }])
  agy.onclick()
  assert.equal($('#models')['aria-busy'], 'true')
  assert.match($('#modelStatus').textContent, /Checking models/)
  const field = $('#customModel')
  field.value = 'manual-id'
  field.oninput()
  picker.receive({ claude: ['other'], agy: ['example-a', 'example-b'] })
  assert.equal(field.value, 'manual-id')
  assert.equal($('#models')['aria-busy'], 'false')
  assert.equal($('#modelStatus').textContent, '')
  assert.equal(requests.length, 1)
  $('#models').children[2].onclick()
  assert.equal(choice, undefined)
  $('#picker form').onsubmit({ preventDefault() {} })
  assert.deepEqual({ ...choice }, { provider: 'agy', model: 'example-b' })
})
