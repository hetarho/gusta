const row = (label, hint, choose, command) => ({ label, hint, choose, command })
const load = async options => (await import('./choices.mjs')).choices(options)

// A browser belongs to one open project. Refresh in the background without
// replacing an active comparison, a draft message or a newer project's list.
export function choiceBrowser(ui, { root, project, request = load }) {
  const t = ui.t
  const kind = group => ({ yammy: 'Yammy', sketch: t('Sketch', '스케치'), showcase: t('Showcase', '쇼케이스') })[group.kind]
  const controller = new AbortController()
  let snapshot = { groups: [] }, loading, back, lastRead = 0
  const active = () => !controller.signal.aborted && !ui.done && ui.choices === browser
  function pending() {
    return snapshot.groups.filter(group => !group.selected.length)
  }
  function summary() {
    const open = pending()
    if (!open.length) return ''
    const counts = new Map()
    for (const group of open) counts.set(kind(group), (counts.get(kind(group)) ?? 0) + 1)
    return t('Pending', '선택 대기') + '  ' + [...counts].map(([name, count]) => t(count + ' ' + name, name + ' ' + count)).join(' · ')
  }
  function shortcut(open) {
    return {
      command: '/choices', choose: open,
      get label() {
        const count = pending().length
        const saved = snapshot.groups.length
        return t('Choices', '선택') + (count ? t(' · ' + count + ' pending', ' · ' + count + '건 대기')
          : saved ? t(' · ' + saved + ' saved', ' · ' + saved + '건 저장') : '')
      },
      get hint() {
        return summary() || snapshot.warnings?.[0] || t('Compare Sketch, Showcase and Yammy options before using a provider.', '대화 도구를 선택하기 전에도 스케치, 쇼케이스와 Yammy 후보를 비교할 수 있습니다.')
      },
    }
  }
  function update() {
    if (!active()) return
    if (ui.page.kind === 'choices') overview(ui.page.index ? ui.page.items[ui.page.index]?.id : undefined)
    if (['home', 'choices'].includes(ui.page.kind)) ui.redraw?.()
  }
  function refresh(force = false) {
    if (!active() || !project || loading || (!force && lastRead && Date.now() - lastRead < 15000)) return loading
    loading = read().finally(() => { loading = null; update() })
    update()
    return loading
  }
  async function read() {
    const options = { targetRoot: root, action: 'list', language: ui.language, signal: controller.signal }
    try {
      if (!lastRead) {
        snapshot = await request({ ...options, localOnly: true })
        if (!active()) return
        update()
      }
      snapshot = await request(options)
    } catch (error) {
      snapshot = { ...snapshot, warnings: [error.message] }
    } finally { lastRead = Date.now() }
  }
  function show(title, content, previous, subtitle) {
    ui.page = { kind: 'detail', title, content, back: previous, subtitle, items: [], index: 0, offset: 0 }
  }
  function overview(focus) {
    const warnings = snapshot.warnings ?? []
    const items = snapshot.groups.map(group => {
      const status = group.prepared ? t('Prepared', '검증 준비됨') : group.selected.length
        ? t('Saved ', '선택 ') + group.selected.length : t('Pending', '선택 대기')
      return {
        ...row(kind(group) + '  ·  ' + group.title,
          group.options.length + t(' options  ·  Enter to compare', '개 후보  ·  Enter로 비교') +
            (group.shared ? t('  ·  Shared', '  ·  공유') : t('  ·  Local only', '  ·  이 기기')), () => compare(group), status),
        id: group.id,
      }
    })
    if (warnings.length) items.push({ id: '#warnings', ...row(t('Check sync', '동기화 확인'), warnings[0],
      () => show(t('Sync details', '동기화 상세'), warnings.join('\n\n'), () => overview('#warnings'))) })
    if (project) {
      items.push({ id: '#refresh', ...row(t('Refresh', '새로 고침'), t('Check for choices from other devices.', '다른 기기의 선택 내역도 불러옵니다.'), () => { refresh(true) }) })
      items.push({ id: '#preview', ...row(t('Preview in browser', '브라우저 미리보기'),
        t('Start a local gallery. Forward the port to view a remote project.', '로컬 갤러리를 엽니다. 원격 서버에서는 포트를 전달하세요.'), preview) })
    }
    items.push({ id: '#back', ...row(t('Back', '뒤로'), '', back) })
    ui.page = {
      kind: 'choices', title: t('Choices', '선택'), index: Math.max(0, items.findIndex(entry => entry.id === focus)), items, back,
      subtitle: !project ? t('Open a Git project with a commit first.', '커밋이 있는 Git 프로젝트를 먼저 여세요.')
        : loading ? t('Checking for updates…', '변경 사항 확인 중…')
          : summary() || (snapshot.groups.length ? t('Your saved choices', '저장한 선택') : t('No choices to review.', '선택할 후보가 없습니다.')),
    }
  }
  async function preview() {
    const previous = () => overview('#preview')
    const title = t('Browser preview', '브라우저 미리보기')
    const { url } = await request({ targetRoot: root, action: 'preview', language: ui.language })
    if (!active()) return
    show(title, [url, '', t('Open this link in your browser. For a remote project, forward the port first.', '이 주소를 브라우저에서 여세요. 원격 서버에서는 먼저 포트를 전달하세요.')].join('\n'), previous)
  }
  function compare(group) {
    const chosen = new Set(group.selected)
    const previous = () => overview(group.id)
    const single = group.kind === 'showcase'
    const selected = () => group.options.filter(option => chosen.has(option.id))
    function build(index = 0) {
      const items = group.options.map((option, i) => {
        const files = option.files?.length ? [t('Files', '변경 파일'), ...option.files].join('\n') : ''
        const detail = [option.title, option.summary, option.detail, files].filter(Boolean).join('\n\n')
        const mark = chosen.has(option.id) ? '[✓]  ' : '[ ]  '
        const toggle = () => {
          if (!chosen.delete(option.id)) {
            if (single) chosen.clear()
            chosen.add(option.id)
          }
          build(i)
        }
        return { ...row(mark + option.title, option.summary, () => show(kind(group), detail, () => build(i), group.title)), toggle, detail }
      })
      function action(name, title, hint, options) {
        const entry = row(title, hint, () => {
          if (loading) { ui.page.message = t('Wait for the list to finish syncing, then try again.', '동기화가 끝나면 다시 시도하세요.'); return }
          const index = ui.page.index
          const restore = () => build(index)
          const ids = options.map(option => option.id)
          const destination = name === 'prepare' ? '' : group.shared
            ? t('Shared with the project remote.', '프로젝트 원격과 공유됩니다.') : t('Saved on this machine.', '이 기기에 저장합니다.')
          let why = ''
          const review = [hint, destination, ...options.map(option => '• ' + option.title)].filter(Boolean).join('\n')
          ui.page = { title, subtitle: group.title, items: [
            row(t('Cancel', '취소'), review, restore),
            row(t('Review details', '상세 확인'), review, () => {
              const confirm = ui.page
              show(title, review, () => { ui.page = confirm }, group.title)
            }),
            ...name === 'select' ? [row(t('Why this choice? (optional)', '왜 이 안을 골랐나요? (선택 사항)'), t('Save a brief reason locally.', '이 기기에 이유를 짧게 남깁니다.'), () => {
              const confirm = ui.page
              ui.page = { title: t('Why this choice?', '왜 이 안을 골랐나요?'), text: why, items: [], index: 0,
                hint: t('Optional · up to 140 characters', '선택 사항 · 140자 이내'), back: () => { ui.page = confirm },
                submit(value) {
                  if (value.length > 140 || value.includes('|')) { this.message = t('Up to 140 characters without pipes.', '세로줄 없이 140자 이내로 입력하세요.'); return }
                  why = value
                  ui.page = confirm
                  confirm.index = confirm.items.length - 1
                  confirm.message = why
                } }
            })] : [],
            row(t('Confirm', '확인'), review, async () => {
              const result = await request({ targetRoot: root, action: name, id: group.id, revision: group.revision,
                language: ui.language, ...(name === 'select' ? { selected: ids, ...(why && { why }) } : {}) })
              if (!active()) return
              snapshot = result
              lastRead = Date.now()
              const message = [result.notice, ...(result.warnings ?? [])].filter(Boolean).join('\n\n')
              if (message) show(title, message, previous)
              else previous()
            }),
          ], back: restore, index: 0 }
        })
        entry.action = name
        items.push(entry)
      }
      if (single) {
        const idle = t('Prototypes are not running on this device. Ask your coordinator to start them.', '이 기기에서 프로토타입이 실행 중이 아닙니다. 조정자에게 띄워 달라고 하세요.')
        const link = [group.hub, '', t('Open this link in your browser. For a remote project, forward the ports first.', '이 주소를 브라우저에서 여세요. 원격 서버에서는 먼저 포트를 전달하세요.')].join('\n')
        items.push(row(t('View prototypes', '프로토타입 보기'), group.hub ?? idle, () => show(group.title, group.hub ? link : idle, () => build(index))))
      }
      const changed = chosen.size !== group.selected.length || group.selected.some(id => !chosen.has(id))
      const saved = group.options.filter(option => group.selected.includes(option.id))
      if (changed && chosen.size) action('select', t('Save selection', '선택 저장'), t('Save for the coordinator. The code stays unchanged.', '조정자가 이어받도록 선택을 저장합니다. 코드는 그대로 둡니다.'), selected())
      if (!changed && saved.length && group.kind === 'yammy' && !group.prepared) {
        action('prepare', t('Prepare for review', '검증 준비'), t('Create a separate workspace for the saved improvements. Review before merging.', '선택한 개선안으로 별도 작업 공간을 만듭니다. 병합 전에 검토하세요.'), saved)
      }
      if (group.prepared) items.push(row(t('Verification workspace', '검증 작업 공간'), group.prepared,
        () => show(group.title, group.prepared, () => build(index))))
      if (saved.length) action('clear', t('Clear selection', '선택 초기화'), t('Remove the saved marks. Keep the candidates.', '후보는 보존하고 저장된 선택만 지웁니다.'), saved)
      action('dismiss', t('Archive', '보관'), t('Close this decision and preserve the work.', '작업은 보존하고 이 선택을 닫습니다.'), group.options)
      ui.page = {
        kind: 'compare', title: kind(group) + '  /  ' + group.title, items, index: Math.min(index, items.length - 1), back: previous,
        save: items.find(item => item.action === 'select')?.choose,
        subtitle: t('Selected ', '선택 ') + chosen.size + '/' + group.options.length + (single ? t('  ·  Pick one', '  ·  하나만 선택') : '') +
          (changed ? t('  ·  Unsaved', '  ·  저장 전') : ''),
      }
    }
    build()
  }
  const browser = {
    shortcut, refresh, summary,
    dispose() { controller.abort() },
    open(previous) {
      back = previous
      overview()
      refresh()
    },
  }
  return browser
}
