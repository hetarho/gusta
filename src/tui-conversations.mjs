import { EDITOR_CLI_TOOLS, CHAT_TOOLS, validChatModel } from './providers.mjs'
import { SkillPackageError } from './errors.mjs'

const providers = [...EDITOR_CLI_TOOLS, ...CHAT_TOOLS]
const normalize = value => value === 'agy' ? 'google' : value
const label = value => ({ claude: 'Claude', codex: 'Codex', google: 'Antigravity (agy)', openrouter: 'OpenRouter', ollama: 'Ollama', pi: 'Pi' })[normalize(value)] ?? value

async function availableModels(root, env, provider) {
  if (provider === 'ollama') return (await import('./ollama.mjs')).ollamaModels({ env })
  if (provider === 'pi') return (await import('./pi.mjs')).piModels(env)
  if (provider === 'google') return (await import('./google.mjs')).googleModels(env)
  if (provider === 'openrouter') return []
  const { agentCatalog } = await import('./agent-catalog.mjs')
  const { tools } = await agentCatalog({ targetRoot: root, env })
  return tools.find(entry => entry.tool === provider).models.filter(item => !item.superseded).map(item => item.model)
}

// The project owns a single conversation list. Provider sessions, unsent drafts
// and approval prompts belong only to this terminal and this checkout.
export function chatSession(ui, { root, env, home, open, external, clearDraft, board, settings }) {
  const { t } = ui
  const drafts = new Map()
  let configured, tool, model, thread, chat
  function configure(value, reset = false) {
    const next = normalize(value)
    if (reset || configured !== next) {
      configured = tool = next
      model = undefined
    }
    ui.tool = tool
  }
  const warning = () => t('Chat kept. The provider cache cannot transfer. Your next message shares recent conversation context.',
    '대화는 유지되지만 제공자 간 캐시는 이전되지 않습니다. 다음 전송 시 최근 대화도 공유합니다.')
  const unavailable = () => t('History is unavailable. This chat stays in memory.', '기록을 저장할 수 없습니다. 이번 대화는 메모리에만 유지됩니다.')
  const newChat = () => start('', false, { id: 'new' })
  const controls = {
    newChat, history, providers: chooseProvider, models: chooseModel, board, settings,
    rows: () => [
      { label: t('New chat', '새 대화'), hint: t('Start with an empty conversation.', '기존 대화를 남기고 새로 시작합니다.'), choose: newChat, command: '/new', shortcut: 'Ctrl+N' },
      { label: t('Chat history', '대화 목록'), hint: t('Reopen a chat with any built-in coordinator.', '다른 조정자와 나눈 대화도 이어갑니다.'), choose: history, command: '/chats', shortcut: 'Ctrl+R' },
      { label: t('Change coordinator', '조정자 변경'), hint: warning(), choose: chooseProvider, command: '/provider', shortcut: 'Ctrl+P' },
      { label: t('Choose model', '모델 선택'), hint: t('Select a model for this session.', '이번 세션에서 쓸 모델을 선택합니다.'), choose: chooseModel, command: '/model' },
    ],
  }
  const current = () => {
    const page = ui.page
    return () => { ui.page = page }
  }
  async function openThread(id) {
    return (await import('./conversations.mjs')).openConversation(root, id)
  }
  async function history() {
    const back = current()
    const snapshot = await (thread ?? await openThread()).snapshot()
    const items = snapshot.conversations.map(item => ({
      label: (item.id === thread?.id ? '✓  ' : '') + item.title,
      command: label(item.provider),
      hint: item.at.slice(0, 16).replace('T', ' ') + ' UTC  ·  ' + t(item.count + ' replies', '답변 ' + item.count + '개'),
      choose: () => start('', false, { id: item.id, at: item.at }),
    }))
    items.push(controls.rows()[0])
    ui.page = {
      title: t('Chat history', '대화 목록'), items, index: 0, back,
      subtitle: snapshot.historyUnavailable ? unavailable() : !snapshot.conversations.length
        ? t('Chats appear here after a saved reply.', '첫 답변을 저장하면 여기에 표시됩니다.')
        : t('This project  ·  All providers', '현재 프로젝트  ·  모든 제공자'),
    }
  }
  function chooseProvider() {
    const items = providers.map(provider => ({
      label: label(provider) + (provider === tool ? '  ✓' : ''),
      hint: warning(),
      choose: () => {
        if (provider === 'openrouter' && !env.OPENROUTER_MODEL && !(tool === provider && model)) return custom(provider)
        return start('', false, { provider })
      },
    }))
    ui.page = { title: t('Choose coordinator', '조정자 선택'), items, index: Math.max(0, providers.indexOf(tool)), back: current(),
      subtitle: t('This session only  ·  Change defaults in Settings', '이번 세션에 적용  ·  기본값은 설정에서 변경') }
  }
  function custom(provider, request = '', team = false, options = {}) {
    const back = current()
    ui.page = {
      title: label(provider) + t('  /  Model ID', '  /  모델 ID'), text: '', index: 0, items: [], back,
      hint: provider === 'openrouter' || provider === 'pi' ? t('Enter provider/model', '제공자/모델 형식으로 입력하세요.') : t('Enter the exact model ID.', '모델 ID를 입력하세요.'),
      submit: id => {
        if (!id) return back()
        if (!validChatModel(provider, id)) throw new SkillPackageError(t('Check the model ID.', '모델 ID를 확인하세요.'))
        return start(request, team, { ...options, provider, model: id })
      },
    }
  }
  const needsModel = provider => provider === 'pi' || (provider === 'ollama' && !env.GUSTA_OLLAMA_MODEL)
  function chooseModel() {
    if (!providers.includes(tool)) return chooseProvider()
    return selectModel(tool)
  }
  function selectModel(provider, request = '', team = false, options = {}) {
    const items = [{ label: t('Enter model ID', '모델 ID 직접 입력'), choose: () => custom(provider, request, team, options) }]
    if (!needsModel(provider) && (provider !== 'openrouter' || env.OPENROUTER_MODEL)) {
      items.unshift({ label: t('Provider default', '제공자 기본값') + (!model ? '  ✓' : ''), choose: () => start(request, team, { ...options, provider, model: undefined }) })
    }
    const page = ui.page = { title: label(provider) + t('  /  Model', '  /  모델'), items, index: 0, back: current(),
      subtitle: t('Loading available models…', '사용 가능한 모델 불러오는 중…') }
    availableModels(root, env, provider).catch(() => []).then(models => {
      if (ui.done || ui.page !== page) return
      page.subtitle = t('This session only', '이번 세션에 적용')
      for (const id of new Set(models.filter(id => validChatModel(provider, id)))) {
        items.push({ label: id + (provider === tool && id === model ? '  ✓' : ''), choose: () => start(request, team, { ...options, provider, model: id }) })
      }
      ui.redraw?.()
    })
  }
  async function start(request = '', team = false, options = {}) {
    const nextTool = options.provider ?? tool
    const nextModel = 'model' in options ? options.model : nextTool === tool ? model : undefined
    const local = team || request.startsWith('/') || Boolean(options.id)
    if (!local && nextTool === 'off') return chooseProvider()
    if (!nextModel && needsModel(nextTool)) {
      return selectModel(nextTool, request, team, options)
    }
    let plan, offline
    if (providers.includes(nextTool) || !local) {
      const { terminalSession } = await import('./orchestrator.mjs')
      try {
        plan = await terminalSession({ targetRoot: root, embedded: true, coordinator: nextTool !== configured ? nextTool : undefined, model: nextModel }, { env })
      } catch (error) {
        // Signing out of a provider must not lock the user out of saved chats.
        if (!options.id) throw error
        offline = t('Coordinator unavailable. Press Ctrl+P to choose one.', '조정자를 사용할 수 없습니다. Ctrl+P로 선택하세요.')
      }
      if (plan && (plan.orchestrator !== nextTool || plan.root !== root)) {
        await home()
        ui.page.message = t('Project or coordinator changed. Check and try again.', '프로젝트 또는 조정자가 바뀌었습니다. 확인 후 다시 시도하세요.')
        return
      }
      if (plan?.external) return external(nextTool, request)
    }
    plan ??= { root, orchestrator: null }
    const changingChat = options.id && options.id !== thread?.id
    const changingProvider = chat?.provider && chat.provider !== plan.orchestrator
    const next = changingChat || !thread ? await openThread(options.id) : thread
    const updated = options.at && options.at !== chat?.savedAt
    if (!chat || changingChat || updated || chat.provider !== plan.orchestrator || model !== nextModel) {
      const { conversation } = await import('./tui-chat.mjs')
      const snapshot = await next.snapshot()
      const last = snapshot.conversations.find(item => item.id === next.id)
      if (thread && chat?.text) drafts.set(thread.id, chat.text)
      chat = conversation(ui, { ...plan, env, back: home, open, thread: next, snapshot, controls })
      chat.text = drafts.get(next.id) ?? ''
      drafts.delete(next.id)
      if (plan.orchestrator && (changingProvider || (last && last.provider !== plan.orchestrator))) chat.notice = chat.message = warning()
      if (snapshot.historyUnavailable) chat.message = [chat.message, unavailable()].filter(Boolean).join('\n')
    }
    thread = next
    tool = nextTool
    ui.tool = plan.orchestrator ?? 'off'
    model = nextModel
    if (offline) chat.message = offline
    chat.restore()
    if (team) return chat.team()
    const typed = options.id ? '' : clearDraft()
    if (request && (!chat.notice || request.startsWith('/'))) return chat.submit(request)
    if (request || typed) {
      chat.text = request || typed
      chat.cursor = [...chat.text].length
    }
  }
  return { configure, controls, start }
}
