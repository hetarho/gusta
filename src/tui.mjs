import { emitKeypressEvents } from 'node:readline'
import { clean, renderMenu } from './tui-view.mjs'
export { renderMenu } from './tui-view.mjs'
import { SkillPackageError } from './errors.mjs'
import { createMenu } from './tui-model.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { watchForUpdate } from './tui-update.mjs'
import { getPackageInfo } from './package-info.mjs'

function edit(page, value, cursor) {
  page.cursor = cursor
  if (page.filter) page.filter(value)
  else page.text = value
}

function insert(page, text) {
  const chars = [...page.text]
  const cursor = page.cursor ?? chars.length
  edit(page, chars.slice(0, cursor).join('') + text + chars.slice(cursor).join(''), cursor + [...text].length)
}

export function handleKey(ui, text, key) {
  const page = ui.page
  const { name, ctrl } = key
  if (ui.abort && (name === 'escape' || (ctrl && name === 'c'))) return ui.abort.abort()
  if (ctrl && name === 'c') { ui.done = true; return }
  if (name === 'escape') {
    if (page.filter && page.text) return edit(page, '', 0)
    return page.back()
  }
  page.message = null
  if (page.kind === 'home' && name === 'f2') return ui.update?.review()
  if (ctrl && name === 'n') return page.newChat?.()
  if (ctrl && name === 'p') return page.providers?.()
  if (ctrl && name === 'r') return page.history?.()
  if (ctrl && name === 'g') return page.team?.()
  if (ctrl && name === 'o') return page.open?.()
  if (name === 'tab') return page.toggle?.()
  if (page.text === undefined && !ctrl && !key.meta) {
    if (name === 'space' || text === ' ') return page.items[page.index]?.toggle?.()
    if (name === 's') return page.save?.()
  }
  if (name === 'return' || name === 'enter') {
    if (page.kind === 'detail') return page.back()
    if (page.submit) return page.submit(page.text.trim())
    return page.items[page.index]?.choose?.()
  }
  const folders = page.kind === 'folders'
  if (folders) {
    if (ctrl && name === 'l') return page.direct()
    if (name === 'left' || (name === 'backspace' && !page.text)) return page.parent()
    if (name === 'right') return page.enter()
    if (name === 'delete' && page.recent) return page.remove()
    if (text === '~' && !page.text) return page.home()
    if (text === '.' && !page.text && !page.recent) return page.toggleHidden()
  }
  if (page.text !== undefined) {
    const chars = [...page.text]
    const cursor = Math.min(page.cursor ?? chars.length, chars.length)
    if (ctrl && name === 'u') return edit(page, '', 0)
    if (name === 'backspace' && cursor) {
      chars.splice(cursor - 1, 1)
      return edit(page, chars.join(''), cursor - 1)
    }
    if (name === 'delete') {
      chars.splice(cursor, 1)
      return edit(page, chars.join(''), cursor)
    }
    if (name === 'left') { page.cursor = Math.max(0, cursor - 1); return }
    if (name === 'right') { page.cursor = Math.min(chars.length, cursor + 1); return }
    if (page.text && !folders && ['home', 'end'].includes(name)) {
      page.cursor = name === 'home' ? 0 : chars.length
      return
    }
    if (text && !ctrl && !key.meta && !/[\x00-\x1f\x7f]/u.test(text)) return insert(page, text)
  } else if (name === 'q') { ui.done = true; return }
  if (page.content !== undefined) {
    const end = page.maxOffset ?? 0
    const stride = Math.max(1, (page.height ?? 2) - 1)
    const step = { up: -1, down: 1, pageup: -stride, pagedown: stride }[name]
    if (step) page.offset = Math.max(0, Math.min(page.offset, end) + step)
    if (name === 'home') page.offset = 0
    if (name === 'end' || page.offset >= end) page.offset = page.kind === 'chat' ? Infinity : end
    return
  }
  const count = page.items.length
  if (!count) return
  if (['up', 'k'].includes(name)) page.index = (page.index + count - 1) % count
  if (['down', 'j'].includes(name)) page.index = (page.index + 1) % count
  if (name === 'home') page.index = 0
  if (name === 'end') page.index = count - 1
  if (name === 'pageup') page.index = Math.max(0, page.index - 8)
  if (name === 'pagedown') page.index = Math.min(count - 1, page.index + 8)
}

// Poll only the visible progress page. A slow refresh cannot replace a menu,
// draft reply, or approval that the user has since opened.
export async function refreshPage(ui) {
  const page = ui.page
  if (ui.done || !page.refresh || page.refreshing) return
  page.refreshing = true
  try {
    const content = await page.refresh()
    if (ui.done || page !== ui.page || (page.content === content && !page.message)) return
    page.content = content
    page.message = null
  } catch (error) {
    if (ui.done || page !== ui.page) return
    page.message = error.message
  } finally { page.refreshing = false }
  ui.redraw?.()
}

export async function runTUI(options = {}, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || !output.isTTY) {
    const t = translator(await readUiLanguage())
    throw new SkillPackageError(t('Run gusta in an interactive terminal. See gusta --help for commands.',
      '대화형 터미널에서 gusta를 실행하세요. 명령 목록은 gusta --help로 확인하세요.'))
  }
  const ui = await createMenu(options)
  ui.version = (await getPackageInfo()).version
  let suspended = false
  // Background refreshes must not draw over a program that holds the terminal.
  const redraw = () => { if (!suspended) output.write(renderMenu(ui, { columns: output.columns || 80, rows: output.rows || 24, color: !Object.hasOwn(process.env, 'NO_COLOR') })) }
  ui.redraw = redraw
  const updates = new AbortController()
  const raw = Boolean(input.isRaw)
  emitKeypressEvents(input)
  let finish, busy = false, paste = null
  const closed = new Promise(resolve => { finish = resolve })
  const interrupt = () => { ui.done = true; ui.abort?.abort(); finish() }
  async function press(text, key) {
    if (ui.abort && (key.name === 'escape' || (key.ctrl && key.name === 'c'))) return ui.abort.abort()
    if (key.ctrl && key.name === 'c') return interrupt()
    if (busy || ui.done) return
    if (key.name === 'paste-start') { paste = ''; return }
    if (paste !== null) {
      if (key.name !== 'paste-end') { paste += text ?? ''; return }
      if (ui.page.text !== undefined) insert(ui.page, clean(paste))
      paste = null
      redraw()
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
  function enter() {
    output.write('\x1b[?1049h\x1b[?25l\x1b[?2004h')
    input.setRawMode(true)
    input.on('keypress', press).once('end', interrupt).resume()
    output.on('resize', redraw)
    process.once('SIGTERM', interrupt).once('SIGINT', interrupt)
    redraw()
  }
  function leave() {
    process.off('SIGTERM', interrupt).off('SIGINT', interrupt)
    output.off('resize', redraw)
    input.off('keypress', press).off('end', interrupt).pause()
    input.setRawMode(raw)
    output.write('\x1b[?2004l\x1b[0m\x1b[?25h\x1b[?1049l')
  }
  // Hands the terminal to a program that reads and writes it itself.
  ui.suspend = async run => {
    suspended = true
    leave()
    try { return await run() }
    finally {
      suspended = false
      enter()
    }
  }
  const timer = setInterval(() => { if (!busy && ui.page.refresh) refreshPage(ui) }, 5000)
  try {
    enter()
    if (input === process.stdin && output === process.stdout) {
      import('./cli-update.mjs').then(api => watchForUpdate(ui, api, updates.signal)).catch(() => {})
    }
    await closed
  } finally {
    updates.abort()
    clearInterval(timer)
    ui.choices.dispose()
    leave()
  }
  if (ui.hyperRoot) {
    const { serviceCLI } = await import('./hyper-service.mjs')
    await serviceCLI('start', [], { root: ui.hyperRoot })
  }
  if (ui.launch) {
    const { terminalSession } = await import('./orchestrator.mjs')
    process.exitCode = (await terminalSession(ui.launch)).exitCode
  }
}
