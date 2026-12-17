// Startup checks never replace the current page, consume input or change
// the selection. F2 opens a separate confirmation with Later as the default.
export async function watchForUpdate(ui, { checkUpdate, installUpdate }, signal) {
  const { t } = ui
  const info = await checkUpdate({ signal }).catch(() => null)
  if (signal.aborted || ui.done || !info) return
  const banner = () => t('F2  Update available  ·  ', 'F2  업데이트 가능  ·  ') + info.latest
  function review() {
    const home = ui.page
    const back = () => { ui.page = home }
    const later = () => { ui.update = undefined; back() }
    const items = [{
      label: t('Later', '나중에'), choose: later,
      hint: info.automatic ? info.command : t('Run this command in your shell.\n', '터미널에서 다음 명령을 실행하세요.\n') + info.command,
    }]
    if (info.automatic) items.push({
      label: t('Update now', '지금 업데이트'), hint: info.command, choose: async () => {
        ui.page.message = t('Installing…', '설치 중…')
        ui.redraw?.()
        try {
          const { version } = await installUpdate(info)
          later()
          home.message = t('Installed ' + version + '. Restart gusta to use it.', version + ' 설치 완료. gusta를 다시 시작하세요.')
        } catch {
          ui.page.message = t('Update failed. Try this command in your shell.\n', '업데이트 실패. 터미널에서 다음 명령을 실행하세요.\n') + info.command
        }
      },
    })
    items.push({ label: t('View full command', '전체 명령 보기'), hint: info.command, choose: () => {
      const confirm = ui.page
      ui.page = { title: t('Update command', '업데이트 명령'), kind: 'detail', content: info.command,
        index: 0, offset: 0, items: [], back: () => { ui.page = confirm } }
    } })
    ui.page = { title: t('Update GUSTA', 'GUSTA 업데이트'), items, index: 0, back, subtitle: info.current + '  →  ' + info.latest }
  }
  ui.update = { banner, review }
  if (ui.page.kind === 'home') ui.redraw?.()
}
