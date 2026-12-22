'use strict'

// Model output is never HTML. Every node here is built from text, without links
// that open, remote images or a control that runs a command.
const FENCE = /^([ \t]*)(`{3,})[^`]*$/
const HEADING = /^(#{1,3})[ \t]+(\S.*)$/
const LIST_ITEM = /^([ \t]*)(?:(\d{1,9})\.|[-*])[ \t]+(\S.*)$/
const INLINE = /(`{1,3})([^`\n]+)\1|\*\*([^*\n]+)\*\*|!?\[([^[\]\n]+)\]\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)/g
const SHELL_COMMAND = /^(gusta|npx @haeram\/gusta|node \S*gusta\.mjs)\s/
const SLASH_COMMAND = /^\/[a-z][\w-]*(\s|$)/

async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); label.textContent = t('Copied', '복사했습니다') }
  catch { label.textContent = t('Select and copy manually', '직접 선택해 복사하세요') }
}

// The owner sends it: a click only drafts the command.
function draftCommand(text) {
  input.value = input.value.trim() ? input.value.replace(/\n$/, '') + '\n' + text : text
  input.focus()
  input.oninput()
}

function chip(text) {
  const shell = SHELL_COMMAND.test(text)
  if (!shell && !SLASH_COMMAND.test(text)) return element('code', text, 'chip')
  const button = element('button', null, shell ? 'chip command' : 'chip slash')
  const mark = element('span', shell ? '›' : '✦', 'chipMark')
  mark.setAttribute('aria-hidden', 'true')
  const label = element('small', shell ? t('Copy', '복사') : t('Insert', '입력창에'))
  button.append(mark, element('span', text), label)
  button.onclick = shell ? () => copyText(text, label) : () => draftCommand(text)
  return button
}

function inline(parent, text) {
  let start = 0
  for (const match of text.matchAll(INLINE)) {
    if (match.index > start) parent.append(text.slice(start, match.index))
    const [, , code, bold, link] = match
    if (code !== undefined) parent.append(chip(code.trim() || code))
    else {
      const node = bold !== undefined ? element('b') : element('span', null, 'link')
      inline(node, bold ?? link)
      parent.append(node)
    }
    start = match.index + match[0].length
  }
  if (start < text.length) parent.append(text.slice(start))
}

function codeBlock(code) {
  const copy = element('button', t('Copy code', '코드 복사'), 'copy')
  copy.onclick = () => copyText(code, copy)
  return [element('pre', code), copy]
}

const indentation = space => space.replace(/\t/g, '    ').length

function markdown(parent, text) {
  const lines = text.split(/\r?\n/)
  // `lists` holds the open lists from the outermost to the one taking items.
  let plain = [], lists = []
  // The article keeps line breaks, so blank lines beside a block would add to its margin.
  const flush = () => {
    while (plain.length && !plain[0].trim()) plain.shift()
    while (plain.length && !plain.at(-1).trim()) plain.pop()
    if (plain.length) inline(parent, plain.join('\n'))
    plain = []
  }
  const block = (...nodes) => {
    flush()
    lists = []
    parent.append(...nodes)
  }
  const listItem = ([, space, number, content]) => {
    flush()
    const indent = indentation(space), tag = number === undefined ? 'ul' : 'ol'
    while (lists.length > 1 && indent < lists.at(-1).indent) lists.pop()
    let list = lists.at(-1)
    const nested = list && indent > list.indent + 1
    if (!list || nested || list.tag !== tag) {
      const owner = nested ? list.item : list ? list.owner : parent
      if (list && !nested) lists.pop()
      list = { indent, tag, owner, node: element(tag, null, 'md') }
      // A code block can split a numbered list: the next part keeps counting.
      if (number !== undefined) list.node.start = Number(number)
      owner.append(list.node)
      lists.push(list)
    }
    list.item = element('li')
    inline(list.item, content)
    list.node.append(list.item)
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const fence = FENCE.exec(line)
    if (fence) {
      const code = [], indent = new RegExp('^[ \\t]{0,' + fence[1].length + '}')
      const closes = end => end.startsWith(fence[2]) && !end.replace(/^`+/, '')
      while (++index < lines.length && !closes(lines[index].trim())) code.push(lines[index].replace(indent, ''))
      block(...codeBlock(code.join('\n')))
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      const node = element('h' + heading[1].length, null, 'md')
      inline(node, heading[2])
      block(node)
      continue
    }
    const item = LIST_ITEM.exec(line)
    if (item) listItem(item)
    else if (lists.length && /^(?: {2}|\t)\s*\S/.test(line)) {
      plain = []
      const { item: current } = lists.at(-1)
      current.append('\n')
      inline(current, line.trim())
    } else {
      if (line.trim()) lists = []
      plain.push(line)
    }
  }
  flush()
}
