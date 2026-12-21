import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { embeddedChat } from './embedded-chat.mjs'
import { prepareAgyYammy } from './editor-yammy.mjs'
import { yammyCommand } from './chat.mjs'
import { editorMonitor, workMonitor, watchQuestions, monitorTaskReader } from './work-monitor.mjs'
import { checkCoordinatorEnvironment, coordinatorSkill } from './orchestrator.mjs'
import { AGENT_TOOLS, validChatModel } from './providers.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { googleModels } from './google.mjs'
import { readSettings } from './settings.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { SkillPackageError } from './errors.mjs'
import { translator } from './ui-language.mjs'
import { openConversation } from './conversations.mjs'

export const editorProviders = [...AGENT_TOOLS, 'google']
const plain = value => stripVTControlCharacters(String(value)).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
const fail = message => { throw new SkillPackageError(message) }

// Only the user-selected terminal cwd identifies the workspace. VS Code can
// report a symlink or a Windows drive as /C:/... in a remote window.
export async function checkChatFolder(requested, cwd) {
  if (typeof requested !== 'string' || !requested) fail('대화할 폴더를 열어 주세요.')
  const expected = process.platform === 'win32' ? requested.replace(/^\/(?=[a-z]:\/)/i, '') : requested
  if (!path.isAbsolute(expected) || await realpath(expected) !== await realpath(cwd)) {
    fail('VS Code에서 선택한 폴더와 터미널 폴더가 다릅니다. 프로젝트를 다시 열어 주세요.')
  }
}

export async function editorChat({ targetRoot, env = process.env, emit, provider: choice, model, access, language = 'en', conversation: requested }) {
  checkCoordinatorEnvironment(env)
  const t = translator(() => language)
  const workspace = await inspectWorkspace({ targetRoot })
  const root = workspace.git?.root ?? workspace.targetRoot
  const { values } = await readSettings({ root })
  const configured = values.orchestrator === 'agy' ? 'google' : values.orchestrator
  const provider = choice === 'agy' ? 'google' : choice || (editorProviders.includes(configured) ? configured : null)
  if (provider && !editorProviders.includes(provider)) fail('지원하는 대화 도구를 선택하세요.')
  if (model !== undefined && !validChatModel(provider, model)) fail('조정자의 모델 ID를 확인하세요.')
  // SETTINGS suggests a selection. Only an explicit choice in the opening
  // frame enables writing. Earlier clients and legacy conversations stay read-only.
  if (access !== undefined && (!AGENT_TOOLS.includes(choice) || !['plan', 'acceptEdits', 'bypass'].includes(access))) fail('조정자의 실행 권한을 확인하세요.')
  const { skill } = AGENT_TOOLS.includes(provider) ? await coordinatorSkill(root, provider) : {}
  let active, approval, disposed = false
  let painted = 0
  const send = event => { if (!disposed) emit(event) }
  function progress(text) {
    if (!active || active.signal.aborted || Date.now() - painted < 75) return
    painted = Date.now()
    send({ type: 'progress', text: plain(text).slice(0, 12000) })
  }
  const onScout = slot => send({ type: 'scout', ...slot })
  const conversation = await openConversation(root, requested)
  const prepareYammy = provider === 'google' ? (request, options) => prepareAgyYammy(request, options, model, progress) : undefined
  const chat = embeddedChat({ root, orchestrator: provider, model, access, env, skill, progress, onScout, inlinePreview: false, language: () => language, conversation, prepareYammy })
  const initial = await conversation.snapshot()
  send({ type: 'ready', provider, model, modelSelection: true, googleModels: true, agyYammy: !!prepareYammy, choices: true, delegate: true, history: true,
    conversation: conversation.id, access, defaultAccess: values['permission-mode'], configured, name: path.basename(root) })
  send({ type: 'history', ...initial })
  // Choices are structured UI events, never fed to a provider or interpreted as commands.
  let browsing = false
  const discovery = new AbortController()
  async function browse({ action, request, id, revision, selected, why }) {
    if (!Number.isSafeInteger(request) || request < 0 || !['list', 'select', 'prepare', 'clear', 'dismiss', 'discard', 'preview'].includes(action)) return
    const reply = fields => send({ type: 'choices', request, ...fields })
    if (browsing) return reply({ error: t('Already refreshing. Try again shortly.', '목록을 새로 고치는 중입니다. 잠시 후 다시 시도하세요.') })
    browsing = true
    try {
      const { choices } = await import('./choices.mjs')
      if (disposed) return
      const { prepared, ...result } = await choices({ targetRoot: root, action, id, revision, selected, why, language, signal: discovery.signal })
      // Keep verification commands local. Bound large catalogs before framing over a remote PTY.
      if (Buffer.byteLength(JSON.stringify(result)) > 740000) {
        return reply({ error: t('Use gusta choices serve to review this large collection.', '목록이 큽니다. gusta choices serve로 확인하세요.') })
      }
      reply({ result })
    } catch (error) {
      reply({ error: plain(error instanceof SkillPackageError ? error.message : t('Could not read Choices.', '선택 목록을 열지 못했습니다.')).slice(0, 800) })
    } finally { browsing = false }
  }
  let catalog, googleCatalog
  async function models(tool) {
    if (tool === 'google') {
      googleCatalog ??= googleModels(env).catch(() => [])
      const google = await googleCatalog
      if (!google.length) googleCatalog = undefined
      return send({ type: 'models', models: { google } })
    }
    if (tool !== undefined) return
    // Discover on demand on the project machine. Never forward auth or CLI output.
    catalog ??= agentCatalog({ targetRoot: root, env }).then(({ tools }) => Object.fromEntries(tools.map(({ tool, models }) =>
      [tool, models.filter(m => !m.superseded && validChatModel(tool, m.model)).slice(0, 64).map(m => m.model)]))).catch(() => ({}))
    send({ type: 'models', models: await catalog })
  }
  const unwatch = watchQuestions(workspace, questions => send({ type: 'questions', questions }))
  const readTasks = monitorTaskReader()
  let reading = false, queued
  // Keep status reads separate from the turn queue, model history and /share.
  // A fast group switch supersedes a queued refresh, never a user turn.
  async function monitor(message) {
    if (!Number.isSafeInteger(message.request)) return
    queued = message
    if (reading) return
    reading = true
    try {
      while (queued && !disposed) {
        const { work, request, fingerprint: previous } = queued
        queued = null
        try {
          const result = editorMonitor(await workMonitor({ targetRoot: root, work }, { readTasks }))
          const fingerprint = createHash('sha256').update(JSON.stringify(result)).digest('hex')
          send({ type: 'monitor', request, fingerprint, ...(fingerprint === previous ? { unchanged: true } : { result }) })
        } catch (error) {
          send({ type: 'monitor', request, error: plain(error.message).slice(0, 800) })
        }
      }
    } finally { reading = false }
  }
  async function submit(message) {
    if (disposed || active) return
    let line = message.text
    if (message.type === 'decision') {
      if (!approval || message.id !== approval.id || typeof message.approve !== 'boolean') return
      line = message.approve ? '/approve' : '/cancel'
    } else if (message.type !== 'send' || typeof line !== 'string' || !line.trim()) return
    line = line.trim()
    if (message.type === 'send' && line === '/approve') {
      send({ type: 'notice', text: t('Review the plan and use the Approve button.', '실행안을 읽고 승인 버튼을 눌러 주세요.') })
      return
    }
    if (line.length > 24000) {
      send({ type: 'notice', text: t('Messages can contain up to 24,000 characters.', '메시지는 24,000자까지 보낼 수 있습니다.') })
      return
    }
    const approved = line === '/approve' ? approval : null
    const fromCoordinator = approved?.action === 'yammy' || !line.startsWith('/') || /^\/share(?:\s|$)/.test(line) || !prepareYammy && yammyCommand.test(line)
    const speaker = fromCoordinator ? provider : null
    active = new AbortController()
    painted = 0
    const { signal } = active
    send({ type: 'start', text: line, speaker })
    let text, error = false
    try {
      text = await chat.turn(line, signal, message.expectedDecision)
      if (line === '/clear' || chat.history) {
        if (line === '/clear') await conversation.clear()
        else await conversation.append({ user: line, answer: text, provider, history: chat.history })
        send({ type: 'history', updated: true, ...await conversation.snapshot() })
      }
    } catch (reason) {
      error = true
      text = signal.aborted ? t('Request stopped.', '요청을 중단했습니다.') : plain(reason.message).slice(0, 2400)
    } finally {
      active = null
    }
    // A button is bound to one particular preview in one live process.
    approval = chat.pending ? (!approved && approval) || { id: randomUUID(), ...chat.proposal } : null
    send({ type: 'answer', text, error, approval, canShare: chat.canShare, nextRound: chat.nextRound,
      ...(!error && approved ? { completed: { action: approved.action, work: approved.work } } : {}) })
  }
  return {
    async receive(message) {
      if (disposed) return
      if (message.type === 'language') {
        if (['en', 'ko'].includes(message.language)) language = message.language
        return
      }
      if (message.type === 'choices') return browse(message)
      if (message.type === 'interrupt') return active?.abort()
      if (message.type === 'models') return models(message.provider)
      if (message.type === 'monitor') return monitor(message)
      return submit(message)
    },
    dispose() { disposed = true; unwatch(); active?.abort(); discovery.abort() },
  }
}
