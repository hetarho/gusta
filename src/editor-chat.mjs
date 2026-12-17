import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { embeddedChat } from './embedded-chat.mjs'
import { editorMonitor, workMonitor, watchQuestions, monitorTaskReader } from './work-monitor.mjs'
import { checkCoordinatorEnvironment, coordinatorSkill } from './orchestrator.mjs'
import { EDITOR_CLI_TOOLS, CHAT_TOOLS, validChatModel } from './providers.mjs'
import { piModels } from './pi.mjs'
import { ollamaModels } from './ollama.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { googleModels } from './google.mjs'
import { readSettings } from './settings.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { SkillPackageError } from './errors.mjs'

export const editorProviders = [...EDITOR_CLI_TOOLS, ...CHAT_TOOLS]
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

export async function editorChat({ targetRoot, env = process.env, emit, provider: choice, model, access }) {
  checkCoordinatorEnvironment(env)
  const workspace = await inspectWorkspace({ targetRoot })
  const root = workspace.git?.root ?? workspace.targetRoot
  const { values } = await readSettings({ root })
  const configured = values.orchestrator
  const provider = choice || (editorProviders.includes(configured) ? configured : null)
  if (provider && !editorProviders.includes(provider)) fail('지원하는 대화 도구를 선택하세요.')
  if (model !== undefined && !validChatModel(provider, model)) fail('조정자의 모델 ID를 확인하세요.')
  // SETTINGS suggests a selection. Only an explicit choice in the opening
  // frame enables writing. Earlier clients and legacy conversations stay read-only.
  if (access !== undefined && (!EDITOR_CLI_TOOLS.includes(choice) || !['plan', 'acceptEdits', 'bypass'].includes(access))) fail('조정자의 실행 권한을 확인하세요.')
  const { skill } = EDITOR_CLI_TOOLS.includes(provider) ? await coordinatorSkill(root, provider) : {}
  let active, approval, disposed = false
  let painted = 0
  const send = event => { if (!disposed) emit(event) }
  function progress(text) {
    if (!active || active.signal.aborted || Date.now() - painted < 75) return
    painted = Date.now()
    send({ type: 'progress', text: plain(text).slice(0, 12000) })
  }
  const onScout = slot => send({ type: 'scout', ...slot })
  const chat = embeddedChat({ root, orchestrator: provider, model, access, env, skill, progress, onScout, inlinePreview: false })
  const lookup = { google: () => googleModels(env), pi: () => piModels(env), ollama: () => ollamaModels({ env }) }
  send({ type: 'ready', provider, model, modelSelection: true, googleModels: true, modelTools: Object.keys(lookup), access, defaultAccess: values['permission-mode'], configured, name: path.basename(root) })
  let catalog
  const catalogs = new Map()
  async function models(tool) {
    if (typeof tool === 'string' && Object.hasOwn(lookup, tool)) {
      if (!catalogs.has(tool)) catalogs.set(tool, lookup[tool]().catch(() => []))
      const ids = await catalogs.get(tool)
      if (!ids.length) catalogs.delete(tool)
      return send({ type: 'models', models: { [tool]: ids.slice(0, 256) } })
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
      send({ type: 'notice', text: '실행안을 읽고 승인 버튼을 눌러 주세요.' })
      return
    }
    if (line.length > 24000) {
      send({ type: 'notice', text: '메시지는 24,000자까지 보낼 수 있습니다.' })
      return
    }
    const speaker = !line.startsWith('/') || /^\/share(?:\s|$)/.test(line) ? provider : null
    active = new AbortController()
    painted = 0
    const { signal } = active
    const approved = line === '/approve' ? approval : null
    send({ type: 'start', text: line, speaker })
    let text, error = false
    try {
      text = await chat.turn(line, signal, message.expectedDecision)
    } catch (reason) {
      error = true
      text = signal.aborted ? '요청을 중단했습니다.' : plain(reason.message).slice(0, 2400)
    } finally {
      active = null
    }
    // A button is bound to one particular preview in one live process.
    approval = chat.pending ? approval ?? { id: randomUUID(), ...chat.proposal } : null
    send({ type: 'answer', text, error, approval, canShare: chat.canShare, nextRound: chat.nextRound,
      ...(!error && approved ? { completed: { action: approved.action, work: approved.work } } : {}) })
  }
  return {
    async receive(message) {
      if (disposed) return
      if (message.type === 'interrupt') return active?.abort()
      if (message.type === 'models') return models(message.provider)
      if (message.type === 'monitor') return monitor(message)
      return submit(message)
    },
    dispose() { disposed = true; unwatch(); active?.abort() },
  }
}
