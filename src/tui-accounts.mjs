import { signInTerminal } from './account-sign-in.mjs'
import { accountEnvironment, accounts, addAccount, DEFAULT_ACCOUNT, removeAccount } from './accounts.mjs'
import { accountFailure, accountStates } from './accounts-cli.mjs'
import { accountIdentity, accountSignIn } from './agent-catalog.mjs'
import { AGENT_TOOLS, toolLabel } from './providers.mjs'

const row = (label, hint, choose, shortcut) => ({ label, hint, choose, shortcut })

// accountEnvironment refuses a second profile for the same tools as addAccount.
function keepsProfiles(tool) {
  try { accountEnvironment(tool, 'second', {}, [{ tool, label: 'second', dir: '' }]) } catch { return false }
  return true
}

const REGISTRY = Object.freeze({ list: () => accounts(), add: addAccount, remove: removeAccount, keepsProfiles })

export async function accountsPage(ui, { back, registry = REGISTRY, probe = accountSignIn, identity = accountIdentity, signIn = signInTerminal }) {
  const { t } = ui
  const menu = (title, items, previous, extra) => { ui.page = { title, items, index: 0, back: previous, ...extra } }
  const stateText = value => value === true ? t('signed in', '로그인됨') : value === false ? t('signed out', '로그인 안 됨') : t('unknown', '확인 불가')
  const name = (tool, label) => toolLabel(tool) + '  ·  ' + label

  // Reads every state again, then selects `selected` and shows `message`.
  async function list(selected, message) {
    const title = t('Accounts', '계정')
    menu(title, [], back, { kind: 'detail', content: t('Checking sign-in…', '로그인 상태를 확인하는 중…'), offset: 0 })
    ui.redraw?.()
    let states
    try { states = await accountStates({ entries: registry.list(), probe, identity }) }
    catch (error) {
      ui.page.content = ''
      ui.page.message = accountFailure(error)
      return
    }
    const items = AGENT_TOOLS.flatMap(tool => {
      const rows = states.filter(state => state.tool === tool).map(state => {
        const summary = [stateText(state.signedIn), state.identifier].filter(Boolean).join('  ·  ')
        const item = row(name(tool, state.label), summary, () => account(item, state), summary)
        item.key = tool + '/' + state.label
        return item
      })
      rows.push(registry.keepsProfiles(tool)
        ? row(t('Add account  ·  ', '계정 추가  ·  ') + toolLabel(tool), t('Register another account, then sign it in.', '다른 계정을 등록한 뒤 로그인합니다.'), () => add(tool))
        : row(toolLabel(tool) + t('  ·  one account only', '  ·  계정 하나만 사용'),
          t('This tool cannot keep a second signed-in profile, so no account can be added.', '이 도구는 두 번째 로그인 프로필을 둘 수 없어 계정을 추가할 수 없습니다.'), () => {}))
      return rows
    })
    items.push(row(t('Back', '뒤로'), '', back))
    menu(title, items, back, { index: Math.max(0, items.findIndex(item => selected && item.key === selected)), message })
  }

  function account(item, { tool, label }) {
    const page = ui.page
    const previous = () => { ui.page = page }
    const show = () => {
      const items = [row(t('Sign in', '로그인'), t('Run the tool’s own sign-in in this terminal.', '이 터미널에서 도구의 로그인을 실행합니다.'), () => enter(tool, label))]
      if (label !== DEFAULT_ACCOUNT) {
        items.push(row(t('Remove', '삭제'), t('Unregister this account. Its profile folder is kept.', '계정 등록을 해제합니다. 프로필 폴더는 남습니다.'), () => remove(tool, label, show)))
      }
      items.push(row(t('Back', '뒤로'), '', previous))
      menu(name(tool, label), items, previous, { subtitle: item.hint })
    }
    show()
  }

  async function enter(tool, label) {
    let message
    try {
      message = await ui.suspend(() => signIn({ tool, label }, { probe }))
        ? t(`Signed in: ${tool}/${label}`, `로그인했습니다: ${tool}/${label}`)
        : t(`Not signed in: ${tool}/${label}`, `로그인되지 않았습니다: ${tool}/${label}`)
    } catch (error) { message = accountFailure(error) }
    await list(tool + '/' + label, message)
  }

  function add(tool) {
    const page = ui.page
    const previous = () => { ui.page = page }
    menu(t('Add account  ·  ', '계정 추가  ·  ') + toolLabel(tool), [], previous, {
      text: '',
      hint: t('Label: 1–24 lower-case letters, digits or hyphens.', '이름: 영문 소문자, 숫자, 하이픈 1~24자'),
      async submit(label) {
        if (!label) return previous()
        try { await registry.add(tool, label) }
        catch (error) {
          ui.page.message = accountFailure(error)
          return
        }
        await list(tool + '/' + label)
        await ui.page.items[ui.page.index]?.choose()
        ui.page.message = t('Account added. Sign it in now, or later from this page.', '계정을 추가했습니다. 지금 로그인하거나 나중에 이 화면에서 로그인하세요.')
      },
    })
  }

  function remove(tool, label, previous) {
    const hint = t('The account leaves GUSTA. Its profile folder is kept.', 'GUSTA에서 계정을 지웁니다. 프로필 폴더는 남습니다.')
    menu(t('Remove  ·  ', '삭제  ·  ') + name(tool, label), [row(t('Cancel', '취소'), hint, previous), row(t('Confirm', '확인'), hint, async () => {
      try { await registry.remove(tool, label) }
      catch (error) {
        ui.page.message = accountFailure(error)
        return
      }
      await list(undefined, t(`Removed ${tool}/${label}. Its profile folder is kept.`, `${tool}/${label} 계정을 지웠습니다. 프로필 폴더는 남아 있습니다.`))
    })], previous)
  }

  await list()
}
