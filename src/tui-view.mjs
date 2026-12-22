import { stripVTControlCharacters } from 'node:util'
import { translator } from './ui-language.mjs'
import { shortPath } from './tui-projects.mjs'
import { toolLabel } from './providers.mjs'
import { DEFAULT_AGENTS_POLICY, agentList } from './agent-policy.mjs'

const TUI_POLICY_CHARS = 60

export const clean = text => stripVTControlCharacters(String(text)).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ' ')
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\u{1f000}-\u{3ffff}]/u
const cells = c => /[\p{Mark}\u200d]/u.test(c) ? 0 : wide.test(c) ? 2 : 1
const size = text => [...text].reduce((n, c) => n + cells(c), 0)
const spaces = n => ' '.repeat(Math.max(0, n))
function fit(text, width, tail = false) {
  let result = '', used = 0
  for (const c of tail ? [...text].reverse() : text) {
    used += cells(c)
    if (used > width) break
    result = tail ? c + result : result + c
  }
  return result
}
function wrap(text, width, limit = Infinity) {
  const lines = []
  for (const part of text.split('\n')) {
    let rest = clean(part)
    if (!rest && text && lines.length < limit) lines.push('')
    while (rest && lines.length < limit) {
      let head = fit(rest, width)
      if (!head) break
      if (head.length < rest.length && head.lastIndexOf(' ') > head.length / 2) head = head.slice(0, head.lastIndexOf(' '))
      lines.push(head)
      rest = rest.slice(head.length).trimStart()
    }
    if (lines.length >= limit) break
  }
  return lines
}

// The stale marker leads so a narrow sidebar cannot clip it off.
function policyLabel(agents, stale, t) {
  if (!agents || agents === '?' || agents === DEFAULT_AGENTS_POLICY) return t('Default policy', '기본 정책')
  if (agentList(agents)) return agents
  const chars = [...agents]
  const text = chars.length > TUI_POLICY_CHARS ? chars.slice(0, TUI_POLICY_CHARS - 1).join('') + '…' : agents
  return (stale ? t('(stale) ', '(해석 필요) ') : '') + text
}

function status({ installed, recent, tasks, project, agents, staleAgents }, t, pending) {
  const lines = []
  if (pending) lines.push(pending)
  if (tasks) {
    const ready = tasks.tasks.filter(task => task.dependencyReady).length
    const done = tasks.doneIds.length
    lines.push(t(tasks.tasks.length + ' open   ' + ready + ' ready   ' + done + ' done',
      '남은 작업 ' + tasks.tasks.length + '   시작 가능 ' + ready + '   완료 ' + done), '')
    for (const task of tasks.tasks.slice(0, 4)) lines.push(task.id + '  ' + task.title)
  } else if (project) lines.push(t('No task board yet.', '작업 보드가 아직 없습니다.'))
  else lines.push(t('Ctrl+O  Open a project', 'Ctrl+O 로 프로젝트를 여세요.'))
  lines.push('', t('Ctrl+G  Assign and track tasks', 'Ctrl+G  작업 배정과 진행 확인'),
    t('Agents  ', '에이전트  ') + policyLabel(agents, staleAgents, t),
    t('Skills  ', '스킬  ') + (installed.join(' · ') || t('Not installed', '미설치')))
  if (recent.length) lines.push('', t('Recent projects', '최근 프로젝트'), ...recent.slice(0, 4).map(shortPath))
  return lines
}

function itemText(item, width, selected) {
  const value = item.source ? `${item.value}  ·  ${item.source}` : item.shortcut || item.command || (item.folder ? '→' : '')
  const label = (selected ? '› ' : '  ') + clean(item.label)
  const right = clean(value)
  const left = fit(label, Math.max(8, width - size(right) - 2))
  return fit(left + spaces(width - size(left) - size(right)) + right, width)
}

function shortcuts(page, width, t) {
  if (page.kind === 'folders') {
    if (width < 55) return t('Enter open  ←↑↓→ move  Tab switch  Esc', 'Enter 열기  ←↑↓→ 이동  Tab 전환  Esc')
    return t('↑↓ select  Enter open  ←→ browse  Tab ' + (page.recent ? 'folders  Del forget' : 'recent  Ctrl+L path') + '  Esc back',
      '↑↓ 선택  Enter 열기  ←→ 탐색  Tab ' + (page.recent ? '폴더  Del 기록 삭제' : '최근  Ctrl+L 경로') + '  Esc 뒤로')
  }
  if (page.kind === 'home') return width < 60
    ? t('Ctrl+O open   / commands   ↑↓   Enter', 'Ctrl+O 열기   / 명령   ↑↓ 선택   Enter')
    : t('Ctrl+O open   / commands   ↑↓ move   Enter select   Ctrl+C quit', 'Ctrl+O 프로젝트   / 명령   ↑↓ 이동   Enter 선택   Ctrl+C 종료')
  if (page.kind === 'detail') return t('↑↓ scroll   PgUp·PgDn move   Enter·Esc back', '↑↓ 스크롤   PgUp·PgDn 이동   Enter·Esc 목록')
  if (page.kind === 'compare') {
    const action = page.save ? t('S save', 'S 저장') : t('↓ actions', '↓ 작업')
    return t('Space mark  ' + action + '  Enter view  Esc', 'Space 선택  ' + action + '  Enter 보기  Esc')
  }
  if (page.kind === 'chat') return width < 55
    ? t('Tab menu  Enter send  Esc home', 'Tab 메뉴  Enter 전송  Esc 홈')
    : t('Tab menu  Ctrl+N new  Ctrl+R chats  Ctrl+P provider  Ctrl+G team  Esc home', 'Tab 메뉴  Ctrl+N 새 대화  Ctrl+R 목록  Ctrl+P 조정자  Ctrl+G 협업  Esc 홈')
  if (page.submit) return t('Enter confirm   Esc cancel   Ctrl+U clear', 'Enter 확인   Esc 취소   Ctrl+U 지우기')
  return t('↑↓ move   Enter select   ' + (page.toggle ? 'Tab scope   ' : '') + 'Esc back   q quit',
    '↑↓ 이동   Enter 선택   ' + (page.toggle ? 'Tab 범위   ' : '') + 'Esc 뒤로   q 종료')
}

// Keep the prompt and shortcut bar anchored while the list scrolls independently.
// All user-controlled strings are cleaned and clipped before adding terminal styles.
export function renderMenu(ui, { columns = 80, rows = 24, color = true } = {}) {
  const { page } = ui
  const t = translator(ui.language)
  const margin = columns >= 96 ? 3 : columns >= 48 ? 2 : 0
  const width = Math.max(1, columns - margin * 2 - 1)
  const lines = Array(Math.max(1, rows)).fill('')
  if (width < 12 || rows < 7) {
    lines[0] = fit(t('Enlarge your terminal.', '터미널을 넓혀 주세요.'), width)
    return '\x1b[H' + lines.map(line => line + '\x1b[K').join('\r\n')
  }
  const paint = (style, text) => color && style ? `\x1b[${style}m${text}\x1b[0m` : text
  const put = (y, content) => { if (y >= 0 && y < lines.length) lines[y] = spaces(margin) + content }
  const line = (y, text, style) => put(y, paint(style, fit(clean(text), width)))
  const accent = '1;36', dim = '2', strong = '1', muted = '36', gold = '1;33'
  const rule = '─'.repeat(width)
  const folders = page.kind === 'folders'
  const home = page.kind === 'home'
  const compact = rows < 18
  const compare = page.kind === 'compare'
  const sidebar = (home || compare) && width >= 74 && rows >= 19
  const pending = home && ui.choices?.summary()
  const banner = sidebar && home && rows >= 31
  // Share the existing three rows with the wordmark or the header.
  const dots = paint(gold, '● ● ●   ')
  const mark = [paint(gold, '● ●  ') + paint(strong, '✦  '), dots, dots]
  const header = banner ? ['', '', ''] : home && !compact && width >= 48 ? mark : [paint(gold, '✦ '), '', '']
  const headerWidth = width - size(clean(header[1]))
  const listWidth = sidebar ? Math.max(32, Math.floor(width * 0.43)) : width
  const title = home ? t('Home', '홈') : page.title
  const right = ui.tool && ui.tool !== 'off' ? '● ' + clean(toolLabel(ui.tool)) : t('○ No coordinator', '○ 도구 미선택')
  const titleWidth = width - size(clean(header[0]))
  const heading = fit(clean(`GUSTA  ${ui.version ?? ''}   /   ${title}`), titleWidth)
  const gap = titleWidth - size(heading) - size(right)
  put(0, header[0] + paint(accent, heading) + (gap >= 2 ? spaces(gap) + paint(ui.tool === 'off' ? dim : gold, right) : ''))
  const where = folders ? shortPath(page.directory) : [ui.location, ui.branch].filter(Boolean).join('    ⎇  ')
  put(1, header[1] + paint(dim, fit(clean(where), headerWidth, true)))
  let y = 2
  if (banner) {
    y++
    const letters = [
      ' ▄▄▄   ▄   ▄   ▄▄▄   ▄▄▄▄▄   ▄▄ ',
      '█  ▄▄  █   █  ▀▄▄     █    ▄▀  ▀▄',
      '▀▄▄▄▀  ▀▄▄▄▀  ▄▄▄▀    █    █▀▀▀▀█',
    ]
    for (const [i, part] of letters.entries()) put(y++, mark[i] + paint(accent, part))
    y++
  }
  if (!compact) put(y++, header[2] + paint(dim, rule.slice(0, headerWidth)))
  if (home && ui.update && rows >= 10) line(y++, ui.update.banner(), gold)
  if (pending && !sidebar && rows >= 12) line(y++, pending, gold)
  if (page.subtitle) line(y++, page.subtitle, muted)
  if (folders) line(y++, page.recent ? t('Recent projects', '최근 프로젝트') : t('Folders    ·    Search by name    ·    ~ home    ·    . hidden', '폴더    ·    이름으로 검색    ·    ~ 홈    ·    . 숨김 폴더'), strong)
  if (sidebar) {
    const heading = compare ? t('Options', '후보') : t('Shortcuts', '바로 가기')
    const right = compare ? t('Details', '상세') : t('Project', '작업 현황')
    put(y++, paint(strong, heading) + spaces(listWidth - size(heading) + 5) + paint(strong, right))
    if (rows >= 26) y++
  }

  let end = lines.length - 1
  line(end--, ui.abort ? t('Esc · Ctrl+C interrupt', 'Esc · Ctrl+C 요청 중단') : shortcuts(page, width, t), muted)
  if (page.text !== undefined) {
    const chars = [...clean(page.text)]
    const cursor = page.cursor ?? chars.length
    const left = fit(chars.slice(0, cursor).join(''), width - 6, true)
    const right = fit(chars.slice(cursor).join(''), width - 6 - size(left))
    const placeholder = folders ? t('Search folders', '폴더 이름 검색') : home ? t('What would you like to build?   / commands', '무엇을 만들까요?  / 로 명령 찾기') : page.kind === 'chat' ? t('Type your message   Tab for actions', '메시지 입력   Tab으로 메뉴 열기') : t('Type here', '입력하세요')
    if (!compact) line(end--, '╰' + '─'.repeat(width - 2) + '╯', muted)
    const visible = fit(left + '▏' + right, width - 5)
    const prompt = chars.length ? paint(strong, visible) : paint(dim, fit('▏' + placeholder, width - 5))
    put(end--, paint(accent, '│ › ') + prompt + spaces(width - 5 - size(clean(prompt))) + paint(muted, '│'))
    if (!compact) line(end--, '╭' + '─'.repeat(width - 2) + '╮', muted)
  } else if (!compact) line(end--, rule, dim)
  const hint = page.message || page.hint || page.items[page.index]?.hint || (home && !page.items.length ? t('No matching command. Try /help.', '명령을 찾을 수 없습니다. /help로 사용법을 확인하세요.') : '')
  const help = wrap(hint, width, Math.max(0, Math.min(compact ? 2 : 3, end - y)))
  for (const part of help.reverse()) line(end--, part, page.message ? gold : dim)
  if (end - y > 7) end--
  const height = Math.max(1, end - y + 1)
  if (page.content !== undefined) {
    const body = wrap(page.content, width)
    page.maxOffset = Math.max(0, body.length - height)
    page.height = height
    const top = Math.min(page.offset, page.maxOffset)
    if (page.offset !== Infinity) page.offset = top
    for (const [i, part] of body.slice(top, top + height).entries()) {
      const style = part.startsWith('● ') ? accent : part.startsWith('› ') ? gold
        : part.startsWith('#') || part === t('Review before running', '실행 전 확인') ? strong : ''
      line(y + i, part, style)
    }
    if (page.maxOffset && !ui.abort) line(rows - 1, `${top + 1}–${top + height}/${body.length}   ` + shortcuts(page, width, t), muted)
    return '\x1b[H' + lines.map(line => line + '\x1b[K').join('\r\n')
  }
  const count = page.items.length
  const start = Math.max(0, Math.min(page.index - Math.floor(height / 2), count - height))
  const current = page.items[page.index]
  const details = !sidebar ? [] : home ? status(ui.summary, t, pending)
    : wrap(current?.detail ?? current?.hint ?? '', width - listWidth - 5, height)
  const interval = sidebar && home && height >= count * 2 - 1 ? 2 : 1
  for (let i = 0; i < height; i++) {
    const entry = i % interval === 0 && page.items[start + i / interval]
    const selected = start + i / interval === page.index
    const empty = folders && page.recent && !page.text ? t('No recent projects. Press Tab for folders.', '최근 프로젝트가 없습니다. Tab으로 폴더를 찾으세요.') : t('No matching items.', '일치하는 항목이 없습니다.')
    const text = entry ? itemText(entry, listWidth, selected) : !count && !i && !page.submit ? fit(empty, listWidth) : ''
    let content = paint(entry && selected ? '1;30;46' : '', text)
    if (sidebar) {
      content += spaces(listWidth - size(text)) + paint(dim, '  │  ')
      content += paint(pending && !i ? gold : details[i] === t('Recent projects', '최근 프로젝트') ? strong : '', fit(clean(details[i] ?? ''), width - listWidth - 5))
    }
    if (y + i < rows - 1) put(y + i, content)
  }
  return '\x1b[H' + lines.map(line => line + '\x1b[K').join('\r\n')
}
