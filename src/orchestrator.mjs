import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { constants } from 'node:os'
import path from 'node:path'
import { AGENT_CONFIG } from './constants.mjs'
import { SkillPackageError } from './errors.mjs'
import { EDITOR_CLI_TOOLS, CHAT_TOOLS, COORDINATORS, SHARED_CLIENTS, PROVIDERS, ollamaModel, openRouterModel, openRouterStatus, validChatModel } from './providers.mjs'
import { ollamaStatus } from './ollama.mjs'
import { checkedPiSelection } from './pi.mjs'
import { googleStatus, requireGoogle, googleModel } from './google.mjs'
import { readSetting } from './settings.mjs'
import { inspectWorkspace } from './workspace.mjs'

export function checkCoordinatorEnvironment(env) {
  if (env.GUSTA_ORCHESTRATOR || env.GUSTA_VIBE_UNIT || env.GUSTA_ROLE) {
    throw new SkillPackageError('이미 실행 중인 세션에서는 조정자를 다시 열 수 없습니다. 현재 대화의 GUSTA 스킬을 사용하세요.')
  }
}

export async function coordinatorSkill(root, provider) {
  const layouts = SHARED_CLIENTS[provider] ? ['shared'] : provider === 'codex' ? ['codex', 'shared'] : [provider]
  const candidates = layouts.map(layout => path.join(AGENT_CONFIG[layout].root, 'gusta', 'SKILL.md'))
  for (const candidate of candidates) {
    try {
      if ((await stat(path.join(root, candidate))).isFile()) return { skill: candidate, candidates }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return { candidates }
}

// Skill entry never calls this launcher. The terminal opens exactly one interactive
// conversation, independent of task routing, with the user's own CLI permissions.
export async function terminalSession({ targetRoot, request = '', dryRun = false, bare = false, embedded = false, model, coordinator }, deps = {}) {
  const { env = process.env, launch = spawn } = deps
  const workspace = await inspectWorkspace({ targetRoot })
  const root = workspace.git?.root ?? workspace.targetRoot
  const configured = await readSetting({ root }, 'orchestrator')
  if (coordinator !== undefined && (!embedded || ![...EDITOR_CLI_TOOLS, ...CHAT_TOOLS, 'agy'].includes(coordinator))) {
    throw new SkillPackageError('Choose a built-in coordinator for this chat.')
  }
  const selected = coordinator ?? configured
  // The terminal owns stdin. Only an explicit external run opens agy's own UI.
  const provider = embedded && selected === 'agy' ? 'google' : selected
  if (provider === 'off') {
    if (bare) return null
    throw new SkillPackageError(`터미널 조정자를 먼저 설정하세요. 예) gusta config set orchestrator=claude (선택: ${COORDINATORS.join(', ')})`)
  }
  if (!dryRun) checkCoordinatorEnvironment(env)

  if (PROVIDERS[provider]?.builtin) {
    const google = provider === 'google'
    const status = google ? await googleStatus(env) : provider === 'ollama' ? await ollamaStatus() : openRouterStatus(env)
    if (provider === 'ollama') {
      model = dryRun && model === undefined && !env.GUSTA_OLLAMA_MODEL ? null : ollamaModel({ env }, model)
    } else if (google) {
      model = googleModel({ env }, model)
      if (!dryRun) requireGoogle(status)
    } else {
      model = dryRun && model === undefined && !env.OPENROUTER_MODEL ? null : openRouterModel({ env, dryRun }, model)
    }
    if (embedded) return { root, orchestrator: provider, model }
    if (dryRun) return { schemaVersion: 1, dryRun, root, orchestrator: provider, entry: 'builtin', model, [provider]: status, modelRequests: 0 }
    const { runChat } = await import('./chat.mjs')
    return runChat({ root, provider, model, request, env: { ...env, GUSTA_ORCHESTRATOR: provider } }, deps)
  }
  if (model !== undefined && !validChatModel(provider, model)) throw new SkillPackageError('선택한 조정자의 --model 지원 여부와 모델 ID를 확인하세요.')
  const client = SHARED_CLIENTS[provider]
  const entry = (client ?? PROVIDERS[provider]).entry
  const { skill, candidates } = await coordinatorSkill(root, provider)
  if (embedded && EDITOR_CLI_TOOLS.includes(provider)) return { root, orchestrator: provider, skill, model }
  if (!skill) throw new SkillPackageError(`${candidates.join(' 또는 ')}이 없습니다. 프로젝트 루트에서 gusta install --agent ${provider}를 실행하세요.`)
  if (embedded) return { root, orchestrator: provider, external: true }
  if (dryRun) return { schemaVersion: 1, dryRun: true, root, orchestrator: provider, entry, skill, model, modelRequests: 0 }
  const prompt = request ? `${entry} ${request}` : entry
  const flags = client?.flag ? [client.flag] : !model ? [] : provider === 'pi' ? await checkedPiSelection(model, env) : ['--model', model]
  const exitCode = await new Promise((resolve, reject) => {
    const child = launch(provider, [...flags, prompt], {
      cwd: root, stdio: 'inherit', shell: false, env: { ...env, GUSTA_ORCHESTRATOR: provider },
    })
    child.once('error', (error) => reject(error.code === 'ENOENT'
      ? new SkillPackageError(`${provider} CLI를 찾을 수 없습니다. 설치와 PATH를 확인하세요.`) : error))
    child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal]))
  })
  return { exitCode }
}
