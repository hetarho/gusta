import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import host from '../vscode/chat/host.cjs'
import { composer } from './helpers/webview-composer.mjs'

const plainText = node => typeof node === 'string' ? node : (node.textContent ?? '') + (node.children ?? []).map(plainText).join('')
const walk = node => typeof node === 'string' ? [] : [node, ...(node.children ?? []).flatMap(walk)]

function answer(text, options, item = { who: 'codex' }) {
  const view = composer(options)
  view.render({ revision: 1, messages: [{ ...item, text }] })
  const [row] = view.$('#thread').children
  const nodes = walk(row).slice(1), body = row.children.filter(child => child.tag !== 'strong')
  return { ...view, row, body, nodes, find: name => nodes.filter(node => node.tag === name || node.className?.split(' ').includes(name)) }
}
const outline = body => body.map(child => typeof child === 'string' ? child : child.tag)

test('headings, lists, bold, link text and fenced code become elements', () => {
  const { body, find, nodes } = answer('Intro\n\n# One\n## Two\n### Three\n\n1. first **bold**\n2. second\n\n- a\n* b\n\nSee [the docs](https://example.com/a_(b)).\n```js\nlet a\n\nlet b\n```\nEnd')
  assert.deepEqual(outline(body), ['Intro', 'h1', 'h2', 'h3', 'ol', 'ul', 'See ', 'span', '.', 'pre', 'button', 'End'])
  assert.deepEqual(['h1', 'h2', 'h3'].map(tag => plainText(find(tag)[0])), ['One', 'Two', 'Three'])
  assert.deepEqual(find('li').map(plainText), ['first bold', 'second', 'a', 'b'])
  assert.equal(plainText(find('b')[0]), 'bold')
  assert.equal(plainText(find('link')[0]), 'the docs')
  assert.equal(find('pre')[0].textContent, 'let a\n\nlet b')
  assert.ok(nodes.every(node => !plainText(node).includes('example.com')))
})

test('nested items stay inside their item and a split numbered list keeps counting', () => {
  const { find, body } = answer('1. one\n   - inner\n   - more\n     wrapped\n2. two\n```\ncode\n```\n3. three')
  assert.deepEqual(outline(body), ['ol', 'pre', 'button', 'ol'])
  assert.deepEqual(find('ol').map(list => [list.start, list.children.length]), [[1, 2], [3, 1]])
  const [inner] = find('ul')
  assert.ok(find('ol')[0].children[0].children.includes(inner))
  assert.deepEqual(inner.children.map(plainText), ['inner', 'more\nwrapped'])
})

test('a paragraph keeps its line breaks and unsupported markup stays text', () => {
  const text = 'one\ntwo\n\n#hash #### deep\n-dash 2*3*4 **open `tick'
  assert.deepEqual(answer(text).body, [text])
})

test('model text never becomes HTML, a target or an event attribute', () => {
  const html = '<img src=x onerror=alert(1)><a href="command:x">go</a>'
  const { nodes, body } = answer(html + '\n# ' + html + '\n- ' + html + '\n**' + html + '** ![pic](https://example.com/p.png) [run](command:gusta.x)\n`' + html + '`\n```\n' + html + '\n```')
  assert.equal(plainText({ children: body }).split(html).length, 7)
  const allowed = ['strong', 'h1', 'ul', 'li', 'b', 'span', 'code', 'pre', 'button']
  for (const node of nodes) {
    assert.ok(allowed.includes(node.tag), node.tag)
    assert.ok(!('href' in node) && !('src' in node))
    // Handlers are functions set by the view, only on its own buttons.
    for (const key of Object.keys(node).filter(key => key.startsWith('on'))) {
      assert.equal(node.tag, 'button')
      assert.equal(typeof node[key], 'function')
    }
  }
  const source = readFileSync(new URL('../vscode/chat/view/markdown.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|eval\(|document\.write/)
})

test('a gusta command chip and the code button copy without posting', async () => {
  const copied = []
  const { find, requests, input } = answer('Run `gusta status`, `npx @haeram/gusta check` or `node ./bin/gusta.mjs lint`.\n```\nraw\n```',
    { clipboard: { writeText: async text => { copied.push(text) } } })
  const chips = find('command')
  assert.equal(chips.length, 3)
  const [mark, , label] = chips[0].children
  assert.deepEqual([mark.textContent, label.textContent], ['›', 'Copy'])
  for (const chip of chips) await chip.click()
  await find('copy')[0].click()
  assert.deepEqual(copied, ['gusta status', 'npx @haeram/gusta check', 'node ./bin/gusta.mjs lint', 'raw'])
  assert.equal(label.textContent, 'Copied')
  assert.equal(input.value, '')
  assert.deepEqual(requests(), [])
})

test('a refused clipboard asks for a manual copy', async () => {
  const { find } = answer('`gusta status`', { clipboard: { writeText: async () => { throw new Error('denied') } } })
  const [chip] = find('command')
  await chip.click()
  assert.equal(chip.children[2].textContent, 'Select and copy manually')
})

test('a slash chip fills the composer, or goes below a draft, and never submits', () => {
  const { $, find, requests, input, type } = answer('Try `/gusta sketch`')
  const [chip] = find('slash')
  assert.deepEqual([chip.children[0].textContent, chip.children[2].textContent], ['✦', 'Insert'])
  assert.equal($('#submit').disabled, true)
  chip.click()
  assert.equal(input.value, '/gusta sketch')
  assert.equal($('#submit').disabled, false)
  type('my draft')
  chip.click()
  assert.equal(input.value, 'my draft\n/gusta sketch')
  assert.deepEqual(requests(), [])
})

test('other inline code is a plain chip', () => {
  const { find } = answer('`npm test` `gusta` `/usr/bin/env` `gustatory x`')
  assert.deepEqual(find('chip').map(node => [node.tag, node.className, node.textContent]),
    ['npm test', 'gusta', '/usr/bin/env', 'gustatory x'].map(text => ['code', 'chip', text]))
})

test('user messages and error rows stay plain text', () => {
  const text = '# title\n- `gusta status`'
  for (const item of [{ who: 'user' }, { who: 'codex', error: true }]) assert.deepEqual(answer(text, {}, item).body, [text])
})

test('the page loads the formatter before the main script', () => {
  const page = host.chatPage({ cspSource: 'test://assets', asWebviewUri: file => file }, { Uri: { file: value => value } })
  assert.ok(page.indexOf('markdown.js') > 0 && page.indexOf('markdown.js') < page.indexOf('main.js'))
  assert.doesNotMatch(page, /\{\{/)
})
