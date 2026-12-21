'use strict'
const $ = id => document.getElementById(id)
const t = (en, ko) => document.documentElement.lang === 'ko' ? ko : en
const node = (tag, content, className) => {
  const el = document.createElement(tag)
  if (content) el.textContent = content
  if (className) el.className = className
  return el
}
const button = (label, click, style) => {
  const el = node('button', label, style)
  el.onclick = click
  return el
}
let state, busy = false
const marked = new Map()
function draw({ kind, title, options, selected, id, revision, shared, prepared, hub }) {
  const section = node('section'), grid = node('div', '', 'grid')
  const single = kind === 'showcase'
  const kindName = { showcase: t('Showcase', '쇼케이스'), sketch: t('Sketch', '스케치'), yammy: 'Yammy' }[kind]
  const bar = node('div', '', 'bar')
  bar.append(node('h2', title), node('aside', single ? t('Choose one', '하나만 선택') : t('Choose one or more', '여러 개 선택 가능')))
  section.append(node('small', kindName + '  /  ' + (shared ? t('Shared', '공유') : t('On this machine', '이 기기'))), bar)
  if (single) {
    // Prototypes are running apps. Their hub shows them side by side; this page only lists them.
    const live = node('p', '', 'prototypes')
    if (hub) {
      const link = node('a', t('View prototypes ↗', '프로토타입 보기 ↗'))
      link.href = hub
      link.target = '_blank'
      link.rel = 'noopener'
      live.append(link, node('span', t('Opens every option running side by side.', '모든 안을 실행 화면으로 나란히 엽니다.')))
    } else live.textContent = t('Prototypes are not running on this device. Ask your coordinator to start them.', '이 기기에서 프로토타입이 실행 중이 아닙니다. 조정자에게 띄워 달라고 하세요.')
    section.append(live)
  }
  section.append(grid)
  const keys = marked.get(revision) ?? new Set(selected)
  marked.set(revision, keys)
  const why = node('input')
  why.type = 'text'
  why.maxLength = 140
  why.placeholder = t('Why this choice? Optional · stored locally', '선택한 이유가 있나요? 선택 사항 · 이 기기에 저장')
  why.setAttribute('aria-label', why.placeholder)
  const update = action => load('choices', { id, revision, action, selected: [...keys], ...(action === 'select' && why.value.trim() ? { why: why.value.trim() } : {}) })
  const counter = node('span', '', 'count')
  const save = button(t('Save selection', '선택 저장'), () => update('select'), 'save')
  function count() {
    const changed = keys.size !== selected.length || selected.some(key => !keys.has(key))
    save.disabled = !keys.size || !changed
    counter.textContent = (prepared ? t('Prepared', '검증 준비됨') + ' · ' : '') + keys.size +
      t(' selected', '개 선택') + (changed ? t(' · Unsaved', ' · 저장 전') : keys.size ? t(' · Saved', ' · 저장됨') : '')
  }
  for (const option of options) {
    const article = node('article'), label = node('label', '', 'option'), check = node('input')
    check.type = single ? 'radio' : 'checkbox'
    check.name = revision
    check.checked = keys.has(option.id)
    check.onchange = () => {
      if (single) keys.clear()
      if (check.checked) keys.add(option.id)
      else keys.delete(option.id)
      count()
    }
    label.append(check, node('span', option.title))
    article.append(label)
    if (option.preview && kind === 'sketch') {
      const frame = node('iframe')
      frame.sandbox = ''
      frame.loading = 'lazy'
      frame.title = option.title
      frame.src = 'view/' + id.slice(7) + '/' + revision + '/' + option.id
      article.append(frame)
    }
    if (option.summary && option.title !== option.summary) article.append(node('p', option.summary))
    if (option.detail) article.append(node('p', option.detail))
    if (option.files?.length) {
      const more = node('details')
      more.append(node('summary', t('Changed files', '변경 파일') + ' · ' + option.files.length))
      for (const file of option.files) more.append(node('code', file))
      article.append(more)
    }
    grid.append(article)
  }
  const actions = node('div', '', 'actions')
  actions.append(counter, button(t('Archive', '보관'), () => {
    if (confirm(t('Hide this set and keep the original work?', '작업 결과를 유지하고 목록에서 숨길까요?'))) update('dismiss')
  }))
  if (selected.length) actions.append(button(t('Clear selection', '선택 해제'), () => update('clear')))
  actions.append(why, save)
  count()
  section.append(actions)
  return section
}
function render() {
  $('language').textContent = t('한국어', 'English')
  $('refresh').textContent = t('Refresh', '새로 고침')
  $('close').textContent = t('Close preview', '미리보기 종료')
  document.querySelector('h1').textContent = t('Choices', '선택')
  $('intro').textContent = t('Compare the options and save your picks. Ask your coordinator to continue when you’re ready. Saving leaves your code unchanged.',
    '후보를 비교하고 마음에 드는 안을 저장하세요. 코드는 그대로 유지되며, 원할 때 조정자에게 이어서 맡길 수 있습니다.')
  const list = $('groups')
  list.replaceChildren()
  if (!state.groups.length) list.append(node('p', t('No choices pending.', '남은 선택이 없습니다.'), 'notice'))
  for (const group of state.groups) {
    const el = draw(group)
    if (group.id === state.focus) list.prepend(el)
    else list.append(el)
  }
}
async function load(route = 'choices', body) {
  if (busy) return
  busy = true
  $('groups').inert = true
  $('status').textContent = t('Syncing…', '동기화 중…')
  try {
    const response = await fetch(route, body ? { method:'POST', headers:{'content-type':'application/json', 'x-gusta':'choices'}, body:JSON.stringify(body) } : {})
    const next = await response.json()
    if (!response.ok) { $('status').textContent = next.error; return }
    if (next.closed || (body && !next.groups.length)) {
      document.querySelector('main').replaceChildren(node('h2', t('Preview closed', '미리보기를 종료했습니다.')))
      document.querySelector('nav').remove()
      return
    }
    if (!state && next.language === 'ko') document.documentElement.lang = 'ko'
    state = { ...next, focus: next.focus ?? state?.focus }
    $('status').textContent = [next.notice, ...next.warnings].filter(Boolean).join(' · ')
    render()
  } catch { $('status').textContent = t('Reconnect with gusta choices serve.', 'gusta choices serve로 다시 여세요.') }
  finally { busy = false; $('groups')?.removeAttribute('inert') }
}
$('refresh').onclick = () => load()
$('language').onclick = () => {
  if (!state || busy) return
  document.documentElement.lang = t('ko', 'en')
  render()
}
$('close').onclick = () => load('stop', {})
load()
