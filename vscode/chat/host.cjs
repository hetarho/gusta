const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { choiceBridge } = require('./choices.cjs')
const { displayLanguage } = require('./language.cjs')
const { connectChat } = require('./channel.cjs')

// Room for the labels of eight images, the most a CLI announces.
const IMAGE_LABELS = 100
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
const tools = ['claude', 'codex', 'agy']
// What the coordinator is doing, as src/chat-activity.mjs names it. Anything else shows as waiting.
const activities = ['thinking', 'answering', 'reading', 'searching', 'editing', 'running', 'web', 'agent', 'tool', 'waiting']
const policySources = ['default', 'list', 'route', 'stale']
const modelName = value => typeof value === 'string' && value.length > 0 && value.length <= 200
// The owner's changes in the sheet: { tool: model | 'difficulty' | null = the tool's own setting }.
const modelChoices = value => typeof value === 'object' && value !== null && !Array.isArray(value) &&
  Object.entries(value).every(([tool, model]) => tools.includes(tool) && (model === null || modelName(model)))

// Only the policy sheet's fields pass, never a path or another setting. null = not this shape.
function setupInfo(value, policyLength) {
  const { policy, yammyLevel, tools: found, levels } = value ?? {}
  const short = (text, limit = 40) => typeof text === 'string' && text.length <= limit
  const percent = number => Number.isFinite(number) && number >= 0 && number <= 100
  if (!short(policy?.text, policyLength) || !Array.isArray(policy.tools) || !policy.tools.every(tool => tools.includes(tool)) ||
      !(policy.switchAt === null || Number.isSafeInteger(policy.switchAt) && percent(policy.switchAt)) ||
      !policySources.includes(policy.source) || !(policy.warning === null || short(policy.warning, 300)) || !short(yammyLevel) ||
      !Array.isArray(found) || !Array.isArray(levels) || levels.length > 10 || !levels.every(level => short(level))) return null
  const { text, switchAt, source, warning } = policy
  // What the sheet shows for the listed models, the saved one and the model of the tool's own setting. An older CLI sends neither.
  const display = (models, names) => Object.fromEntries(models.filter(model => Object.hasOwn(names ?? {}, model) && modelName(names[model]))
    .map(model => [model, names[model]]))
  const setting = own => modelName(own?.model) && modelName(own?.name) ? { model: own.model, name: own.name } : null
  return {
    policy: { text, tools: [...policy.tools], switchAt, source, warning },
    yammyLevel,
    tools: found.filter(entry => tools.includes(entry?.tool)).map(({ tool, available, usage, models, model, names, own }) => ({ tool,
      available: available === true,
      usage: percent(usage?.percent) ? { percent: usage.percent, resetAt: short(usage.resetAt) ? usage.resetAt : null,
        at: short(usage.at) ? usage.at : null } : null,
      // An older CLI sends no list: the sheet then shows no model control.
      ...(Array.isArray(models) ? { models: models.filter(modelName), model: modelName(model) ? model : null } : {}),
      ...(Array.isArray(models) && names ? { names: display([...models, model].filter(modelName), names) } : {}),
      ...(own !== undefined ? { own: setting(own) } : {}) })),
    levels: [...levels],
  }
}

// The Yammy run of this chat: the band's status while it works, then the card's result.
function runInfo({ state, status, summary, unreadable, stopFailed }) {
  const short = text => typeof text === 'string' && text.length <= 200
  const count = number => Number.isSafeInteger(number) && number >= 0
  if (state === 'working') {
    const { deadline, saved, held, step } = status ?? {}
    return { state, status: count(saved) && count(held) && short(step) ? { deadline: short(deadline) ? deadline : null, saved, held, step } : null,
      ...(unreadable ? { unreadable: { reason: short(unreadable.reason) ? unreadable.reason : '' } } : {}),
      ...(stopFailed === true ? { stopFailed } : {}) }
  }
  if (state !== 'ended') return null
  const list = value => Array.isArray(value) ? value : []
  return { state, summary: { saved: list(summary?.saved).slice(0, 40).map(item => short(item?.title) ? item.title : ''),
    held: list(summary?.held).length, unavailable: summary?.unavailable === true } }
}

// Who else than the owner wrote a saved message (ARCH-51). What is not known is the planning agent's.
const authored = author => author === undefined || author === 'owner' ? {} : { author: author === 'server' ? author : 'planner' }

function chatPage(webview, vscode) {
  const directory = path.join(__dirname, 'view')
  const nonce = randomBytes(20).toString('hex')
  const resource = file => webview.asWebviewUri(vscode.Uri.file(path.join(directory, file))).toString()
  webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(directory)] }
  const mark = readFileSync(path.join(__dirname, '..', 'gusta.svg'), 'utf8')
  const values = { nonce, mark, source: webview.cspSource, style: resource('style.css'), script: resource('main.js'), board: resource('board.js'), picker: resource('picker.js'), gallery: resource('gallery.js'), localization: resource('localization.js'), menus: resource('menus.js'), markdown: resource('markdown.js'), setup: resource('setup.js') }
  return readFileSync(path.join(directory, 'index.html'), 'utf8').replace(/{{(nonce|mark|source|style|script|board|picker|gallery|localization|menus|markdown|setup)}}/g, (_, key) => values[key])
}

// The extension host owns the conversation. Hiding or rebuilding the webview
// must never reissue a question, revive a stale approval or lose a running turn.
function chatController({ vscode, cli, protocol, refresh, post, onQuestions = () => {}, connect = connectChat, language = displayLanguage() }) {
  const { t } = language
  const { workspace, window, commands } = vscode
  const folders = () => workspace.workspaceFolders ?? []
  let folder, channel, gallery, generation = 0, disposed = false
  const blank = () => ({ conversations: [], messages: [], revision: 0, approval: null, canShare: false, active: false,
    provider: null, connection: 'idle', error: '', partial: '', activity: '', startedAt: 0, snapshot: null, suggestion: null, run: null, cli: null,
    canWait: false, canWaitImages: false, waiting: [] })
  let state = blank()
  let updatedAt = 0
  // The last request a coordinator received: a suggestion belongs to it.
  let asked = ''
  // Passed messages the ending turn gave back unread: they wait ahead of the others, in the order sent.
  let returned = []
  // The images of a message return to the composer when it is withdrawn, and only this side still has them (ARCH-13).
  // `sentImages`: by the key of its `send`, until its `waiting` frame. `waitingImages`: by its id in that frame.
  // Neither is part of the state: every render would post them again.
  let sentKey = 0
  const sentImages = new Map(), waitingImages = new Map()
  // What returns to the composer when the take-over of its turn fails (ARCH-51): the last message sent, the waiting ones
  // that the next turn starts with, and those of the working turn.
  let submitted = null, delivering = [], unsent = null
  function forgetImages() {
    sentImages.clear()
    waitingImages.clear()
  }

  function render() {
    if (disposed) return
    const base = { type: 'state', language: language.value, trusted: workspace.isTrusted, multiple: folders().length > 1,
      folder: folder?.name ?? null, remote: folder?.uri.scheme === 'vscode-remote', generation }
    // Elapsed time, not a clock reading: a remote extension host's clock may differ from the view's.
    post(base.trusted && folder ? { ...base, ...state, elapsed: state.active ? Date.now() - state.startedAt : 0,
      updateAge: state.active ? Date.now() - updatedAt : 0 } : base)
  }
  // A coordinator's answer with the options of its question (ARCH-23). They pass the CLI's own check again.
  // Others, or a GUSTA without that check, leave them in the text as a plain list. `several`: the question takes several.
  function question(text, choices, several) {
    if (!Array.isArray(choices)) return { text }
    const options = choices.filter(option => typeof option === 'string')
    const checked = protocol.splitChoices?.(['```choices', ...options, '```'].join('\n')).choices
    return checked?.length === choices.length && checked.every((option, index) => option === choices[index])
      ? { text, choices: checked, ...(several === true ? { several } : {}) } : { text: [text, options.map(option => '- ' + option).join('\n')].filter(Boolean).join('\n\n') }
  }
  // The marks of passed messages leave with their turn. The unread ones were returned, or left with their engine.
  function unmark() {
    returned = []
    if (!state.messages.some(item => item.passed)) return
    state.messages = state.messages.filter(({ passed }) => !passed || passed.read).map(({ passed, ...item }) => item)
    state.revision++
  }
  function append(who, text, error = false, extra = {}) {
    if (!text && !extra.choices) return
    state.revision++
    state.messages.push({ who, text, error, ...extra })
    let size = 0
    for (let i = state.messages.length - 1; i >= 0; i--) {
      size += state.messages[i].text.length
      if (size > 96000 || state.messages.length - i > 120) {
        state.messages.splice(0, i + 1)
        break
      }
    }
  }
  function accept(event) {
    switch (event.type) {
      case 'questions': {
        const { count, work } = event.questions || {}
        state.questions = Number.isSafeInteger(count) && count > 0 && typeof work === 'string' &&
          work.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work) ? { count, work } : null
        onQuestions(state.questions)
        post({ type: 'questions', generation, count: state.questions?.count || 0 })
        return
      }
      case 'choices':
        if (state.choices) return gallery.receive(event)
        return
      case 'monitor':
        post({ type: 'monitor', generation, request: event.request, result: event.result, error: event.error,
          fingerprint: event.fingerprint, unchanged: event.unchanged })
        return
      case 'ready':
        state.connection = 'ready'
        state.provider = event.provider
        state.model = event.model
        state.access = event.access
        state.defaultAccess = ['bypass', 'acceptEdits'].includes(event.defaultAccess) ? event.defaultAccess : undefined
        state.modelSelection = event.modelSelection === true
        state.projectRootInstall = event.projectRootInstall === true
        state.history = event.history === true && uuid(event.conversation)
        if (state.history) state.conversation = event.conversation
        state.choices = event.choices === true
        state.setup = event.setup === true
        // An older CLI cannot take images: the composer then says to update it.
        state.images = Number.isSafeInteger(event.images?.count) && event.images.count > 0 && event.images.count <= 8 &&
          Number.isSafeInteger(event.images.bytes) && event.images.bytes > 0 && event.images.bytes <= 600 * 1024
          ? { count: event.images.count, bytes: event.images.bytes } : null
        state.project = event.name
        // Waiting messages live in the engine: a new one holds none.
        state.canWait = event.waiting === true
        // An older CLI refuses images while it works.
        state.canWaitImages = event.waitingImages === true
        state.waiting = []
        forgetImages()
        break
      case 'history': {
        if (!state.history || event.conversation !== state.conversation || !Array.isArray(event.conversations)) return
        state.historyUnavailable = event.historyUnavailable === true
        state.conversations = event.conversations.filter(chat => uuid(chat?.id) && typeof chat.title === 'string' && typeof chat.at === 'string')
          .map(({ id, title, at, count, provider }) => ({ id, title, at, count, provider }))
        // Only populate an empty view on connect. Live turns arrive via
        // start/answer and can contain transient reports and approvals.
        if (!event.updated && !state.messages.length && !state.active && Array.isArray(event.messages)) {
          state.messages = event.messages.filter(item => typeof item?.text === 'string' && typeof item.who === 'string')
            .map(({ who, text, author, error, choices, several }) => ({ who, error: !!error, ...(who === 'user' ? { text, ...authored(author) } : question(text, choices, several)) }))
          state.revision++
        }
        break
      }
      case 'setup': {
        if (!state.setup) return
        const result = event.result === undefined ? undefined : setupInfo(event.result, protocol.MAX_POLICY_LENGTH)
        post({ type: 'setup', generation, request: event.request, result: result ?? undefined, saved: event.saved === true,
          error: result === null ? t('Update GUSTA on the project machine to open the settings.',
            '설정을 열려면 프로젝트가 있는 기기의 GUSTA를 업데이트하세요.') : event.error })
        return
      }
      case 'models':
        post({ type: 'models', generation, models: event.models })
        return
      case 'start':
        unsent = delivering.length ? { text: delivering.map(({ text }) => text).join('\n\n'), images: delivering.flatMap(({ images }) => images) } : submitted
        submitted = null
        delivering = []
        state.active = true
        state.error = ''
        state.speaker = event.speaker || 'GUSTA'
        state.partial = ''
        state.activity = ''
        state.snapshot = null
        state.suggestion = null
        // A server that keeps messages waiting also takes them during a run: that band stays.
        if (!state.canWait || state.run?.state !== 'working') state.run = null
        asked = event.speaker ? event.text : ''
        state.startedAt = updatedAt = Date.now()
        if (state.approval && ['/approve', '/cancel'].includes(event.text)) {
          append('GUSTA', state.approval.preview)
          append('user', event.text === '/approve' ? t('Approved', '실행 승인') : t('Cancelled', '제안 취소'))
        } else if (event.text === '/clear') {
          state.messages = []
          state.revision++
        } else append('user', event.text)
        state.approval = null
        break
      // With `text` a message starts to wait. Then it is withdrawn or delivered.
      case 'waiting': {
        const { id, text, withdrawn, delivered, key } = event
        if (!state.canWait || !uuid(id)) return
        const others = state.waiting.filter(entry => entry.id !== id)
        if (withdrawn === true || delivered === true) {
          const taken = waitingImages.get(id)
          waitingImages.delete(id)
          const entry = state.waiting.find(entry => entry.id === id)
          if (delivered === true && entry) delivering.push(taken ?? { text: entry.text, images: [] })
          state.waiting = others
          // A refused message was never kept: it returns also without images (ARCH-51).
          const back = taken ?? (event.refused === true && entry ? { text: entry.text, images: [] } : undefined)
          if (back && withdrawn === true) post({ type: 'restore', generation, ...back })
        // The labels of its images stand behind the text.
        } else if (typeof text === 'string' && text && text.length <= 24000 + (event.images > 0 ? IMAGE_LABELS : 0)) {
          if (sentImages.has(key)) waitingImages.set(id, sentImages.get(key))
          // The CLI takes messages in order, so what became of the earlier ones is known.
          for (const sent of sentImages.keys()) if (sent <= key) sentImages.delete(sent)
          const at = returned.includes(id) ? others.filter(entry => returned.includes(entry.id)).length : others.length
          state.waiting = [...others.slice(0, at), { id, text }, ...others.slice(at)]
        } else return
        break
      }
      // With `text` a message went to the working turn. Then it is read, or returned to wait under its id.
      case 'passed': {
        const { id, text, read } = event
        if (!state.canWait || !uuid(id)) return
        const index = state.messages.findIndex(item => item.passed?.id === id)
        if (index < 0) {
          if (typeof text !== 'string' || text.length > 24000) return
          append('user', text, false, { passed: { id, read: false } })
          break
        }
        if (event.returned === true) {
          state.messages.splice(index, 1)
          returned.push(id)
        } else if (read === true) state.messages[index].passed.read = true
        else return
        state.revision++
        break
      }
      case 'run': {
        // The owner closed the band of a run that could not be read or stopped.
        if (event.state === 'dismissed') {
          state.run = null
          break
        }
        const run = runInfo(event)
        if (!run) return
        state.run = run
        break
      }
      case 'plan':
        if (!state.active) return
        state.snapshot = protocol.turnProgress(event.snapshot)
        updatedAt = Date.now()
        post({ type: 'plan', generation, snapshot: state.snapshot })
        return
      case 'progress':
        if (!state.active) return
        updatedAt = Date.now()
        state.partial = event.text
        state.activity = activities.includes(event.activity) ? event.activity : ''
        post({ type: 'progress', generation, text: event.text, activity: state.activity })
        return
      case 'answer': {
        state.active = false
        state.snapshot = null
        state.partial = ''
        state.activity = ''
        state.approval = event.approval
        state.canShare = event.canShare
        state.suggestion = suggestion(event.setting)
        unmark()
        const { text, ...options } = question(event.text, event.choices, event.several)
        append(state.speaker, text, event.error, options)
        if (event.failure?.kind === 'take-over' && unsent) post({ type: 'restore', generation, ...unsent })
        if (event.completed) {
          refresh()
          post({ type: 'completed', generation, action: event.completed.action, work: event.completed.work })
        }
        break
      }
      case 'notice':
        state.error = event.text
        break
      case 'fatal':
        onQuestions(null)
        state.questions = null
        state.connection = 'offline'
        state.active = false
        state.snapshot = null
        state.partial = ''
        state.activity = ''
        state.approval = null
        state.canShare = false
        state.run = null
        state.waiting = []
        forgetImages()
        unmark()
        state.error = event.text
        state.cli = event.cli ?? null
        break
      default: return
    }
    render()
  }

  function suggestion(setting) {
    const valid = protocol.settingSuggestion(setting)
    const current = setting?.current
    return valid && asked && typeof current === 'string' && current.length <= protocol.MAX_POLICY_LENGTH ? { ...valid, current, request: asked } : null
  }

  function close() {
    generation++
    forgetImages()
    onQuestions(null)
    channel?.dispose()
    channel = undefined
  }
  function start(provider, model, access, conversation, carry = false) {
    // The view can keep its own draft only if it saw the conversation
    // we are carrying. It might have missed a reset while hidden.
    const previous = { messages: state.messages, draftFrom: generation }
    close()
    const current = generation
    state = blank()
    if (!workspace.isTrusted || !folder || !folders().includes(folder) || disposed) return render()
    if (carry) Object.assign(state, previous)
    state.conversation = conversation
    state.connection = 'connecting'
    state.provider = provider
    state.model = model
    state.access = access
    render()
    try {
      gallery = choiceBridge({ vscode, t, local: folder.uri.scheme === 'file', current: () => current === generation && !disposed && state.connection === 'ready',
        send: frame => channel.send(frame), post: event => { if (generation === current) post({ ...event, generation }) } })
      channel = connect({ vscode, cli, protocol, folder, provider, model, access, language, conversation, receive(event) {
        if (current === generation && !disposed && workspace.isTrusted) accept(event)
      } })
    } catch (error) {
      accept({ type: 'fatal', text: error.message, ...(error.cli ? { cli: error.cli } : {}) })
    }
  }
  function resetFolders() {
    folder = folders().length === 1 ? folders()[0] : undefined
    close()
    state = blank()
    render()
  }
  async function chooseFolder() {
    if (!folders().length) return commands.executeCommand('workbench.action.files.openFolder')
    const picked = await window.showWorkspaceFolderPick({ placeHolder: t('Choose a project for GUSTA.', 'GUSTA에서 대화할 프로젝트를 선택하세요.') })
    if (!picked || picked === folder || !folders().includes(picked) || disposed || state.active) return
    folder = picked
    start()
  }
  async function changeLanguage(next) {
    if (disposed || !await language.set(next)) return
    if (state.connection === 'ready') channel.send({ type: 'language', language: language.value })
    refresh()
    onQuestions(state.questions)
    render()
  }
  async function receive(message) {
    if (disposed || !message || typeof message.type !== 'string') return
    if (message.type === 'ready') {
      if (!channel && state.connection === 'idle' && folder && workspace.isTrusted) start()
      else render()
      return
    }
    if (message.generation !== generation) return
    if (message.type === 'language') return changeLanguage(message.language)
    if (message.type === 'trust') return commands.executeCommand('workbench.trust.manage')
    if (!workspace.isTrusted) return
    if (message.type === 'project' && !state.active && !state.approval) {
      if (message.action === 'create') return commands.executeCommand('gusta.newProject')
      if (message.action === 'projects') return commands.executeCommand('gusta.projects')
      if (message.action === 'installGlobal') return commands.executeCommand('gusta.installGlobal')
      if (message.action === 'setup') return commands.executeCommand('gusta.setup')
    }
    if (message.type === 'folder' && !state.active) return chooseFolder()
    if (!folder || !folders().includes(folder)) return
    if (message.type === 'new' && !state.active) return start(state.provider, state.model, state.access, 'new')
    if (message.type === 'reconnect' && state.connection === 'offline') return start(state.provider, state.model, state.access, state.conversation, true)
    if (message.type === 'project') {
      // Only named extension controls. Never execute an arbitrary command
      // supplied by a webview or send it untrusted arguments.
      switch (message.action) {
        case 'settings': return commands.executeCommand('gusta.editConfig')
        case 'globalSettings': return commands.executeCommand('gusta.editGlobalConfig')
        case 'tasks': return commands.executeCommand('gusta.showSidebar')
        case 'install': return commands.executeCommand('gusta.install',
          folder.uri.scheme === 'vscode-remote' ? folder.uri.toString() : folder.uri.fsPath, state.provider, state.projectRootInstall)
        case 'check': return commands.executeCommand('gusta.check')
      }
      return
    }
    if (state.connection !== 'ready') return
    if (message.type === 'conversation' && !state.active && !state.approval && state.history &&
        uuid(message.id) && message.id !== state.conversation && state.conversations.some(chat => chat.id === message.id)) {
      return start(state.provider, state.model, state.access, message.id)
    }
    if (message.type === 'choices' && state.choices) return gallery.request(message)
    if (message.type === 'models' && state.modelSelection) {
      if (message.provider === undefined) return channel.send({ type: 'models' })
      return
    }
    if (message.type === 'provider' && !state.active && !state.approval && tools.includes(message.provider)) {
      if (message.model !== undefined && (!state.modelSelection || !protocol.validChatModel(message.provider, message.model))) return
      if (message.access !== undefined && (!state.defaultAccess || !['plan', 'acceptEdits', 'bypass'].includes(message.access))) return
      return start(message.provider, message.model, message.access, state.conversation, true)
    }
    if (message.type === 'monitor' && Number.isSafeInteger(message.request) &&
        (message.work === null || typeof message.work === 'string' && message.work.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(message.work))) {
      const { fingerprint } = message
      return channel.send({ type: 'monitor', request: message.request, work: message.work,
        ...(typeof fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fingerprint) ? { fingerprint } : {}) })
    }
    if (message.type === 'interrupt' && state.active) channel.send({ type: 'interrupt' })
    const running = state.run?.state === 'working'
    if (message.type === 'stopRun' && running) channel.send({ type: 'stopRun' })
    if (message.type === 'dismissRun' && running && (state.run.unreadable || state.run.stopFailed)) channel.send({ type: 'dismissRun' })
    if (message.type === 'withdraw' && state.waiting.some(entry => entry.id === message.id)) channel.send({ type: 'withdraw', id: message.id })
    if (state.active && !(state.canWait && message.type === 'submit')) return
    if (['setup', 'saveSetup'].includes(message.type)) {
      const { type, request, yammyLevel, global, models } = message
      if (!state.setup || !Number.isSafeInteger(request)) return
      if (type === 'setup') return channel.send({ type, request })
      if (typeof yammyLevel !== 'string' || yammyLevel.length > 40 || typeof global !== 'boolean') return
      if (models !== undefined && !modelChoices(models)) return
      return channel.send({ type, request, yammyLevel, global, ...(models ? { models: { ...models } } : {}) })
    }
    // An older CLI takes nothing while its Yammy run works. The render releases the view.
    if (running && !state.canWait && ['submit', 'decision'].includes(message.type)) return render()
    if (message.type === 'submit' && typeof message.text === 'string' && message.text.length <= 24000) {
      const key = message.expectedDecision
      if (key !== undefined && (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))) return
      const images = attachments(message.images)
      if (!images) {
        state.error = state.images ? t('Could not attach the images. Paste them again.', '이미지를 첨부하지 못했습니다. 다시 붙여 넣으세요.')
          : t('Update GUSTA on the project machine to send images.', '이미지를 보내려면 프로젝트가 있는 기기의 GUSTA를 업데이트하세요.')
        return render()
      }
      if (!message.text.trim() && !images.length) return
      // Each image travels in its own frame, ahead of the message it belongs to.
      for (const [index, image] of images.entries()) if (channel.send({ type: 'attach', index, ...image }) === false) return
      // The engine drops what is around the text and keeps the indent of its first line: it can be code.
      const text = message.text.trimEnd(), keeps = images.length > 0 && state.canWaitImages
      if (keeps) {
        // Most begin a turn at once and never wait. Those before the last few are settled.
        sentImages.set(++sentKey, { text, images })
        sentImages.delete(sentKey - 4)
      }
      submitted = { text, images }
      channel.send({ type: 'send', text, ...(images.length ? { images: images.length } : {}), ...(keeps ? { key: sentKey } : {}), ...(key ? { expectedDecision: key } : {}) })
    }
    if (message.type === 'decision' && state.approval && state.approval.id === message.id && typeof message.approve === 'boolean') {
      channel.send({ type: 'decision', id: message.id, approve: message.approve })
    }
  }
  // Only the image types every coordinator reads, within the limits the CLI announced.
  function attachments(images = []) {
    const limit = state.images
    if (!Array.isArray(images) || images.length && !limit || images.length > (limit?.count ?? 0)) return null
    const valid = images.every(image => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image?.mediaType) &&
      typeof image.data === 'string' && image.data.length <= Math.ceil(limit.bytes / 3) * 4 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data))
    return valid ? images.map(({ mediaType, data }) => ({ mediaType, data })) : null
  }
  resetFolders()
  return {
    receive, render, resetFolders, changeLanguage,
    showQuestions() {
      if (!disposed && workspace.isTrusted && state.questions) post({ type: 'showQuestions', generation, work: state.questions.work })
    },
    newChat() {
      if (state.active) return window.showInformationMessage(t('Stop the current response first.', '진행 중인 응답을 먼저 중단하세요.'))
      start(state.provider, state.model, state.access, 'new')
    },
    dispose() { disposed = true; close() },
  }
}

function registerChat({ context, vscode, cli, protocol, refresh, language }) {
  const { t } = language
  let current, indicator
  const post = message => current?.webview.postMessage(message)
  function onQuestions(questions) {
    if (!questions) return indicator?.hide()
    if (!indicator) {
      indicator = vscode.window.createStatusBarItem('gusta.questions', vscode.StatusBarAlignment.Left, 1)
      indicator.name = 'GUSTA Questions'
      indicator.command = 'gusta.showQuestions'
      context.subscriptions.push(indicator)
    }
    indicator.tooltip = t('Open the oldest unanswered question', '답변을 기다리는 가장 오래된 질문 열기')
    indicator.text = '$(comment-discussion) GUSTA · ' + t('Questions ', '질문 ') + questions.count
    indicator.show()
  }
  const controller = chatController({ vscode, cli, protocol, refresh, post, onQuestions, language })
  const provider = {
    resolveWebviewView(view) {
      current = view
      const listener = view.webview.onDidReceiveMessage(message => controller.receive(message).catch(error => vscode.window.showErrorMessage(error.message)))
      view.onDidDispose(() => {
        listener.dispose()
        if (current === view) current = undefined
      })
      view.webview.html = chatPage(view.webview, vscode)
    },
  }
  context.subscriptions.push(controller, vscode.window.registerWebviewViewProvider('gusta.chat', provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('gusta.showQuestions', async () => {
      if (!vscode.workspace.isTrusted) return
      await vscode.commands.executeCommand('gusta.chat.focus')
      controller.showQuestions()
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(controller.resetFolders),
    vscode.workspace.onDidGrantWorkspaceTrust(() => controller.receive({ type: 'ready' })))
  async function open() {
    await vscode.commands.executeCommand('gusta.chat.focus')
    post({ type: 'focus' })
  }
  return { open, changeLanguage: controller.changeLanguage, async newChat() { await open(); await controller.newChat() } }
}

module.exports = { registerChat, chatController, chatPage, activities }
