import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = name => readFileSync(new URL('../vscode/chat/view/' + name, import.meta.url), 'utf8')
const scripts = ['localization.js', 'board.js', 'main.js'].map(source).join('\n')
const reply = { who: 'codex', text: '```js\nexample()\n```' }

// Drive the view, including tab switches, with controlled scroll ranges and DOM focus.
function chat(height = 1600) {
  const nodes = new Map(), sent = [], events = {}
  const make = tag => ({
    tag, children: [], dataset: {}, value: '', setAttribute() {}, close() {},
    focus() { document.activeElement = this },
    append(...items) { this.children.push(...items) },
    get firstChild() { return { remove: () => this.children.shift() } },
    contains(node) { return node === this || this.children.some(item => item.contains?.(node)) },
    replaceChildren(...items) {
      if (this.contains(document.activeElement)) document.activeElement = document.body
      this.children = items
    },
  })
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, make(selector))
    return nodes.get(selector)
  }
  const document = {
    body: {}, documentElement: {}, querySelector: $, querySelectorAll: () => [], createElement: make,
    addEventListener(type, fn) { (events[type] ??= []).push(fn) },
  }
  const box = $('#messages'), jump = $('#jumpLatest')
  $('#chat').hidden = jump.hidden = true
  box.clientHeight = 600
  box.scrollHeight = height
  let top = 0
  Object.defineProperty(box, 'scrollTop', {
    get: () => top, set: y => { top = Math.max(0, Math.min(y, box.scrollHeight - box.clientHeight)) },
  })
  runInNewContext(scripts, {
    document, window: { addEventListener: document.addEventListener }, Option: class {}, clearTimeout, setTimeout,
    ResizeObserver: class { constructor(fn) { this.fn = fn } observe(node) { node.resize = this.fn } },
    acquireVsCodeApi: () => ({ postMessage: message => sent.push(message) }),
    agentPicker: () => ({ reset() {} }), choiceGallery: () => ({ sync() {}, refresh() {} }), chatMenus: () => ({ sync() {} }),
    localTool: () => false, showAgent() {},
  })
  const emit = (type, data) => events[type]?.forEach(fn => fn({ data }))
  const state = { type: 'state', generation: 1, connection: 'ready', trusted: true, folder: 'project',
    language: 'en', provider: 'codex', messages: [reply], revision: 1, active: true }
  const render = extra => emit('message', { ...Object.assign(state, extra) })
  const progress = (text, generation = state.generation) => emit('message', { type: 'progress', text, generation })
  const scroll = y => { box.scrollTop = y; box.onscroll?.() }
  const resize = size => { box.clientHeight = size; box.resize?.() }
  const hide = hidden => { document.hidden = hidden; emit('visibilitychange') }
  render()
  return { $, box, jump, sent, document, render, progress, scroll, resize, hide }
}

test('reading earlier code keeps its position and focus across progress, completion and the next turn', () => {
  const { $, box, document, render, progress, scroll } = chat()
  scroll(250)
  const copy = $('#thread').children[0].children.find(node => node.className === 'copy')
  copy.focus()
  progress('partial')
  assert.equal(box.scrollTop, 250)
  assert.equal(document.activeElement, copy)
  const messages = [reply, { who: 'codex', text: 'complete' }]
  render({ active: false, messages, revision: 2 })
  assert.equal(box.scrollTop, 250)
  assert.equal(document.activeElement, copy)
  assert.equal($('#thread').children[1].children.at(-1), 'complete')
  render({ active: true, messages: [...messages, { who: 'user', text: 'next' }], revision: 3 })
  assert.equal(box.scrollTop, 250)
  assert.equal(document.activeElement, copy)
})

test('jumping once or scrolling back resumes following without sending', () => {
  const { $, box, jump, sent, document, scroll, progress, render } = chat()
  assert.equal(box.scrollTop, 1000)
  assert.ok(jump.hidden)
  scroll(250)
  assert.equal(jump.hidden, false)
  box.scrollHeight += 100
  progress('partial')
  assert.equal(box.scrollTop, 250)
  $('#input').value = 'draft'
  jump.focus()
  jump.onclick()
  assert.equal(box.scrollTop, 1100)
  assert.equal(document.activeElement, box)
  assert.ok(jump.hidden)
  assert.equal($('#input').value, 'draft')
  assert.deepEqual(sent.map(message => message.type), ['ready'])
  box.scrollHeight += 100
  progress('more')
  assert.equal(box.scrollTop, 1200)
  scroll(1180)
  assert.equal(jump.hidden, false)
  scroll(1199.5)
  assert.ok(jump.hidden)
  box.scrollHeight += 100
  render({ active: false })
  assert.equal(box.scrollTop, 1300)
  assert.equal(document.activeElement, box)
})

test('trimming the oldest row retains the focused code, while a clear removes it', () => {
  const { $, jump, document, scroll, render } = chat()
  const thread = $('#thread')
  render({ messages: [{ who: 'user', text: 'earlier' }, reply], revision: 2 })
  scroll(250)
  const copy = thread.children[1].children.find(node => node.className === 'copy')
  copy.focus()
  render({ messages: [reply, { who: 'codex', text: 'new' }], revision: 3, active: false })
  assert.equal(document.activeElement, copy)
  assert.ok(thread.children[0].contains(copy))
  assert.equal(thread.children.length, 2)
  render({ messages: [], revision: 4 })
  assert.equal(thread.children.length, 0)
  assert.ok(jump.hidden)
})

test('hidden tabs and a hidden webview preserve both reading and following', () => {
  const { $, box, jump, progress, scroll, hide, resize } = chat()
  box.scrollTop = 250
  $('#galleryTab').onclick()
  assert.ok(jump.hidden)
  resize(0)
  scroll(0)
  progress('hidden')
  resize(600)
  $('#chatTab').onclick()
  assert.equal(box.scrollTop, 250)
  assert.equal(jump.hidden, false)
  scroll(1000)
  hide(true)
  box.scrollHeight += 400
  progress('hidden webview')
  scroll(0)
  hide(false)
  assert.equal(box.scrollTop, 1400)
  assert.ok(jump.hidden)
})

test('reading plain text retains the position without moving focus to the composer', () => {
  const { box, jump, document, render, scroll, progress } = chat()
  document.activeElement = document.body
  scroll(980)
  box.scrollHeight = 0
  scroll(0)
  assert.ok(jump.hidden)
  box.scrollHeight = 1700
  progress('continued')
  render({ active: false })
  assert.equal(box.scrollTop, 980)
  assert.equal(jump.hidden, false)
  assert.equal(document.activeElement, document.body)
})

test('short chats and viewport changes follow only while at the end', () => {
  const { box, jump, resize, scroll, progress } = chat(600)
  assert.ok(jump.hidden)
  resize(400)
  assert.equal(box.scrollTop, 200)
  scroll(90)
  resize(350)
  assert.equal(box.scrollTop, 90)
  assert.equal(jump.hidden, false)
  resize(0)
  scroll(0)
  assert.ok(jump.hidden)
  resize(400)
  assert.equal(box.scrollTop, 90)
  resize(650)
  assert.ok(jump.hidden)
  box.scrollHeight = 1000
  progress('longer')
  assert.equal(box.scrollTop, 350)
})

// Browsers change scrollTop immediately but may dispatch scroll after host messages.
for (const update of ['progress', 'completion']) {
  test('scrolling up before ' + update + ' takes effect before the queued scroll event', () => {
    const { box, jump, progress, render } = chat()
    box.scrollTop = 250
    if (update === 'progress') progress('partial')
    else render({ active: false })
    box.onscroll()
    assert.equal(box.scrollTop, 250)
    assert.equal(jump.hidden, false)
  })
}

test('manual return before scroll dispatch follows the next chunk as it grows', () => {
  const { $, box, jump, scroll, progress } = chat()
  scroll(250)
  box.scrollTop = 1000
  Object.defineProperty($('#waiting .partial'), 'textContent', { set() { box.scrollHeight = 1800 } })
  progress('longer')
  box.onscroll()
  assert.equal(box.scrollTop, 1200)
  assert.ok(jump.hidden)
})

test('a queued follow event before resize keeps following, but a moved reader stays put', () => {
  const { box, jump, resize } = chat()
  box.clientHeight = 400
  box.onscroll()
  box.resize()
  assert.equal(box.scrollTop, 1200)
  assert.ok(jump.hidden)
  box.scrollTop = 250
  resize(350)
  box.onscroll()
  assert.equal(box.scrollTop, 250)
  assert.equal(jump.hidden, false)
  box.scrollTop = 1250
  resize(300)
  box.onscroll()
  assert.equal(box.scrollTop, 1300)
  assert.ok(jump.hidden)
})

test('a new generation starts at the end and an approval retains focus', () => {
  const { $, box, jump, document, render, progress, scroll } = chat()
  scroll(250)
  render({ generation: 2, connection: 'connecting' })
  assert.ok(jump.hidden)
  render({ connection: 'ready', partial: 'current' })
  progress('stale', 1)
  assert.equal($('#waiting .partial').textContent, 'current')
  assert.equal(box.scrollTop, 1000)
  assert.ok(jump.hidden)
  render({ active: false, approval: { id: 'held', preview: 'Review' } })
  assert.equal(document.activeElement, $('#reject'))
  scroll(200)
  jump.focus()
  jump.onclick()
  assert.equal(document.activeElement, $('#reject'))
})

test('the bilingual jump button sits outside the live log and composer', () => {
  const page = source('index.html')
  const button = page.match(/<button id="jumpLatest"[^>]*>.*?<\/button>/s)?.[0]
  assert.ok(button && page.indexOf(button) < page.indexOf('<section id="messages"'))
  assert.match(button, /aria-controls="messages"/)
  assert.match(button, /aria-label="Jump to latest"/)
  assert.match(button, /data-ko-label="최신 메시지로 이동"/)
  assert.match(button, / hidden/)
})
