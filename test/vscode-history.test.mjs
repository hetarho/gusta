import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../vscode/chat/view/menus.js', import.meta.url), 'utf8')
const chats = [
  { id: 'current', title: '설계 검토', at: 0 },
  { id: 'saved', title: 'API 초안 검토', at: 1 },
]

function openHistory(conversations = chats) {
  const nodes = new Map(), sent = []
  let focused
  const element = (tag, textContent) => ({
    tag, textContent, value: '', children: [],
    append(...items) { this.children.push(...items) },
    replaceChildren() { this.children = [] },
    querySelectorAll(tag) { return this.children.filter(child => child.tag === tag) },
    setAttribute(key, value) { this[key] = value },
    showModal() { this.open = true }, close() { this.open = false },
    focus() { focused = this }, click() { this.onclick() },
  })
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element('div'))
    return nodes.get(selector)
  }
  runInNewContext(source + '\nchatMenus()', {
    $, element, t: (en, ko) => ko, place() {}, icon() {}, names: { codex: 'Codex' }, retired: { openrouter: 'OpenRouter' },
    state: { history: true, conversation: 'current', conversations },
    send: (type, data) => sent.push({ type, ...data }),
  })
  $('#history').click()
  const [, search, results] = $('#menuItems').children
  const filter = value => { search.value = value; search.oninput() }
  const press = (key, options) => {
    const event = { key, currentTarget: focused, ...options, preventDefault() { this.defaultPrevented = true } }
    focused.onkeydown?.(event)
    return !!event.defaultPrevented
  }
  return { search, results, dialog: $('#menu'), sent, filter, press, focus: () => focused }
}

test('history Enter opens one filtered chat once after composition and leaves shortcuts alone', () => {
  const { search, dialog, sent, filter, press, focus } = openHistory()
  filter('  초안  ')
  for (const flag of ['isComposing', 'keyCode', 'repeat', 'shiftKey', 'altKey', 'metaKey', 'ctrlKey']) {
    const options = { [flag]: flag === 'keyCode' ? 229 : true }
    assert.equal(press('Enter', options), false, flag)
    assert.equal(press('ArrowDown', options), false, flag)
  }
  assert.equal(focus(), search)
  assert.equal(dialog.open, true)
  assert.deepEqual(sent, [])
  assert.equal(press('Enter'), true)
  assert.equal(dialog.open, false)
  assert.deepEqual(sent, [{ type: 'conversation', id: 'saved' }])
})

test('history leaves empty, ambiguous and unmatched searches alone, even with only one saved chat', () => {
  for (const [list, query] of [[chats.slice(1), ''], [chats.slice(1), '  '], [chats, '검토'], [chats, '없는 제목']]) {
    const { search, dialog, sent, filter, press, focus } = openHistory(list)
    filter(query)
    assert.equal(press('Enter'), false)
    if (query === '없는 제목') assert.equal(press('ArrowDown'), false)
    assert.equal(focus(), search)
    assert.equal(dialog.open, true)
    assert.deepEqual(sent, [])
  }
})

test('history arrows move focus through filtered buttons and back to search without changing chats', () => {
  const { search, results, sent, filter, press, focus } = openHistory()
  filter('검토')
  const [first, second] = results.children
  for (const [key, target] of [['ArrowDown', first], ['ArrowDown', second], ['ArrowUp', first], ['ArrowUp', search]]) {
    assert.equal(press(key), true)
    assert.equal(focus(), target)
    for (const native of ['Tab', 'Escape', 'Enter', ' ']) assert.equal(press(native), false)
  }
  filter('api')
  press('ArrowDown')
  assert.equal(focus(), results.children[0])
  assert.deepEqual(sent, [])
  focus().click()
  assert.deepEqual(sent, [{ type: 'conversation', id: 'saved' }])
})

test('opening the current chat by title closes history without reconnecting', () => {
  const { filter, press, dialog, sent } = openHistory()
  filter('설계')
  press('Enter')
  assert.equal(dialog.open, false)
  assert.deepEqual(sent, [])
})
