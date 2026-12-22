import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const script = ['markdown.js', 'setup.js', 'main.js']
  .map(file => readFileSync(new URL('../../vscode/chat/view/' + file, import.meta.url), 'utf8')).join('\n')

function node(tag) {
  return { tag, children: [], dataset: {}, append(...items) { this.children.push(...items) },
    setAttribute(key, value) { this[key] = value }, click() { return this.onclick() } }
}

// Drive the real composer against the same state messages the host posts.
// Timers are held, not run: `tick()` fires the waiting clock once.
export function composer({ saved, clipboard } = {}) {
  const nodes = new Map(), sent = []
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      dataset: {}, value: '', textContent: '', focus() {}, showModal() { this.open = true }, close() { this.open = false }, setAttribute() {}, children: [],
      append(...items) { this.children.push(...items) }, replaceChildren(...items) { this.children = items },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
      click() { if (!this.disabled) this.onclick() },
    })
    return nodes.get(selector)
  }
  let receive, choose, opened = 0, stored = saved, timer = null
  const panel = () => ({ sync() {}, openTasks() { opened++ } })
  runInNewContext(script, {
    document: { querySelector: $, querySelectorAll: () => [], createElement: node },
    navigator: { clipboard },
    window: { addEventListener: (_, listener) => { receive = listener } },
    acquireVsCodeApi: () => ({ postMessage: message => sent.push(message), getState: () => stored, setState: value => { stored = value } }),
    setInterval: callback => { timer = callback; return 1 }, clearInterval: () => { timer = null },
    agentPicker: () => ({ reset() {}, open(current, save) { choose = save } }),
    choiceGallery: panel, chatMenus: panel, workPanel: panel, showAgent() {}, modeName() {},
    localTool: provider => ['claude', 'codex', 'agy'].includes(provider), t: en => en, localize() {}, icon: () => node('svg'),
  })
  const base = { type: 'state', generation: 1, connection: 'ready', trusted: true, folder: 'project',
    language: 'en', provider: 'codex', access: 'acceptEdits', defaultAccess: 'bypass', messages: [] }
  const render = extra => receive({ data: { ...base, ...extra } })
  const post = message => receive({ data: { generation: 1, ...message } })
  render()
  const input = $('#input')
  const enter = () => input.onkeydown({ key: 'Enter', preventDefault() {} })
  // A typed value leaves the caret at its end, as a textarea does.
  const type = value => {
    input.value = value
    input.selectionStart = input.selectionEnd = value.length
    input.oninput()
  }
  const press = key => {
    let prevented = false
    input.onkeydown({ key, preventDefault() { prevented = true } })
    return prevented
  }
  return {
    $, input, render, post, enter, type, press, select: choice => choose(choice), opened: () => opened,
    sent, requests: () => sent.filter(m => m.type === 'submit').map(m => m.text), saved: () => stored,
    tick: () => timer?.(), ticking: () => !!timer,
  }
}
