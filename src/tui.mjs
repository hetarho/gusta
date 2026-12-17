import { emitKeypressEvents } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { createMenu } from './tui-model.mjs'
import { getPackageInfo } from './package-info.mjs'

const clean = text => stripVTControlCharacters(String(text)).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ' ')

// Reserve two cells for wide characters and keep untrusted text out of ANSI.
function fit(text, width, tail = false) {
  const chars = [...clean(text)]
  let cells = 0, result = ''
  for (const char of tail ? chars.reverse() : chars) {
    cells += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\u{1f000}-\u{3ffff}]/u.test(char) ? 2 : 1
    if (cells > width) break
    result = tail ? char + result : result + char
  }
  return result
}

export function renderMenu(ui, { columns = 80, rows = 24, color = true } = {}) {
  const { page } = ui
  const width = Math.max(1, Math.min(columns - 5, 96))
  const paint = (style, value) => color ? `\x1b[${style}m${value}\x1b[0m` : value
  const lines = []
  const line = (text, style = '0') => lines.push('  ' + paint(style, fit(text, width)))
  const editing = page.submit !== undefined
  const height = Math.max(1, rows - 11)
  const start = Math.max(0, Math.min(page.index - Math.floor(height / 2), page.items.length - height))
  const counter = page.items.length > height ? `  ${page.index + 1}/${page.items.length}` : ''
  line(`GUSTA  ${ui.version}     /     ${page.title}${counter}`, '1;36')
  line(ui.location, '2')
  if (page.subtitle) line(page.subtitle, '33')
  line('─'.repeat(width), '2')
  if (editing) line('› ' + fit(page.text, width - 4, true) + '▏', '1')
  else page.items.slice(start, start + height).forEach((item, i) => {
    const selected = i + start === page.index
    line((selected ? '› ' : '  ') + item.label, selected ? '1;30;46' : '0')
  })
  line('')
  const hint = page.message || page.hint || page.items[page.index]?.hint || ''
  const parts = []
  for (const part of hint.split('\n')) {
    let rest = clean(part)
    while (rest && parts.length < 3) {
      const head = fit(rest, width)
      if (!head) break
      parts.push(head)
      rest = rest.slice(head.length).trimStart()
    }
  }
  for (const part of parts) line(part, page.message ? '33' : '0')
  line('─'.repeat(width), '2')
  line(editing ? 'Enter 확인   Esc 취소   Ctrl+U 지우기' : `↑↓ 이동   Enter 선택   ${page.toggle ? 'Tab 범위   ' : ''}Esc 뒤로   q 종료`, '36')
  return '\x1b[H\x1b[J' + lines.slice(0, rows).join('\r\n')
}

export function handleKey(ui, text, key) {
  const page = ui.page
  if (key.ctrl && key.name === 'c') { ui.done = true; return }
  if (key.name === 'escape') return page.back()
  page.message = null
  if (page.submit) {
    if (key.name === 'return' || key.name === 'enter') return page.submit(page.text.trim())
    if (key.name === 'backspace') page.text = [...page.text].slice(0, -1).join('')
    else if (key.ctrl && key.name === 'u') page.text = ''
    else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/u.test(text)) page.text += text
    return
  }
  if (key.name === 'q') ui.done = true
  if (key.name === 'tab') return page.toggle?.()
  if (key.name === 'return' || key.name === 'enter') return page.items[page.index]?.choose?.()
  const count = page.items.length
  if (['up', 'k'].includes(key.name)) page.index = (page.index + count - 1) % count
  if (['down', 'j'].includes(key.name)) page.index = (page.index + 1) % count
  if (key.name === 'home') page.index = 0
  if (key.name === 'end') page.index = count - 1
}

export async function runTUI(options = {}, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || !output.isTTY) throw new SkillPackageError('대화형 터미널에서 gusta를 실행하세요. 명령 목록은 gusta --help로 확인하세요.')
  const ui = await createMenu(options)
  ui.version = (await getPackageInfo()).version
  const redraw = () => output.write(renderMenu(ui, { columns: output.columns || 80, rows: output.rows || 24, color: !Object.hasOwn(process.env, 'NO_COLOR') }))
  const raw = Boolean(input.isRaw)
  emitKeypressEvents(input)
  let finish, busy = false, pasting = false
  const closed = new Promise(resolve => { finish = resolve })
  const interrupt = () => { ui.done = true; finish() }
  async function press(text, key) {
    if (key.ctrl && key.name === 'c') return interrupt()
    if (busy || ui.done) return
    if (key.name === 'paste-start' || key.name === 'paste-end') {
      pasting = key.name === 'paste-start'
      if (!pasting) redraw()
      return
    }
    if (pasting) {
      if (ui.page.submit && text) ui.page.text += clean(text)
      return
    }
    busy = true
    try {
      // readline may emit several keystrokes synchronously from a single chunk.
      const pending = handleKey(ui, text, key)
      if (pending) await pending
    } catch (error) {
      ui.page.message = [error.message, ...(error.details ?? [])].join('\n')
    } finally {
      busy = false
      if (ui.done) finish()
      else redraw()
    }
  }
  try {
    output.write('\x1b[?1049h\x1b[?25l\x1b[?2004h')
    input.setRawMode(true)
    input.on('keypress', press).once('end', interrupt).resume()
    output.on('resize', redraw)
    process.once('SIGTERM', interrupt).once('SIGINT', interrupt)
    redraw()
    await closed
  } finally {
    process.off('SIGTERM', interrupt).off('SIGINT', interrupt)
    output.off('resize', redraw)
    input.off('keypress', press).off('end', interrupt).pause()
    input.setRawMode(raw)
    output.write('\x1b[?2004l\x1b[0m\x1b[?25h\x1b[?1049l')
  }
  if (ui.launch) {
    const { terminalSession } = await import('./orchestrator.mjs')
    process.exitCode = (await terminalSession(ui.launch)).exitCode
  }
}
