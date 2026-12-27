import { accountArguments, accountEnvironment } from './accounts.mjs'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { constants } from 'node:os'
import path from 'node:path'
import { AGENT_CONFIG } from './constants.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS, COORDINATORS, SHARED_CLIENTS, PROVIDERS, validChatModel } from './providers.mjs'
import { effectiveSettings, readGlobalSettings, readSetting, readSettings } from './settings.mjs'
import { effortsFromSettings } from './agent-policy.mjs'
import { agyEffort } from './agy.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { identityNotice, sessionIdentity } from './git-identity.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const identityNotify = async filled => process.stderr.write(`${identityNotice(filled, translator(await readUiLanguage()))}\n`)

export function checkCoordinatorEnvironment(env) {
  if (env.GUSTA_ORCHESTRATOR || env.GUSTA_VIBE_UNIT || env.GUSTA_ROLE) {
    throw new SkillPackageError('이미 실행 중인 세션에서는 조정자를 다시 열 수 없습니다. 현재 대화의 GUSTA 스킬을 사용하세요.')
  }
}

export async function coordinatorSkill(root, provider, entry = 'gusta') {
  const layouts = SHARED_CLIENTS[provider] || PROVIDERS[provider]?.layout === 'shared' ? ['shared'] : provider === 'codex' ? ['codex', 'shared'] : [provider]
  const candidates = layouts.map(layout => path.join(AGENT_CONFIG[layout].root, entry, 'SKILL.md'))
  for (const candidate of candidates) {
    try {
      if ((await stat(path.join(root, candidate))).isFile()) return { skill: candidate, candidates }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return { candidates }
}

// The effort the owner set for coordinator sessions (SETTINGS agents-efforts `coordinator:`), null for none.
// `global`: the lobby has no project and reads the global settings. A settings file that cannot be read sets none:
// a turn never fails for this setting.
export async function coordinatorEffort({ root, global = false }, deps = {}) {
  const { project = readSettings, shared = readGlobalSettings } = deps
  try {
    const settings = global ? effectiveSettings(null, null, await shared()).settings : (await project({ root })).settings
    return effortsFromSettings(settings).coordinator ?? null
  } catch { return null }
}

// That effort on one tool and model (undefined: the tool's own setting), by the rule of routeAgent: fitted to the
// model's list, or left out with a `warning` when no model of the tool takes it. `catalog()` is the tools' model
// lists (agentCatalog). Without them the effort is taken as set.
export async function fitCoordinatorEffort({ tool, model, effort }, catalog) {
  if (!effort) return { effort: null }
  const [{ routeAgent }, lists] = await Promise.all([import('./agent-route.mjs'), Promise.resolve().then(catalog).catch(() => null)])
  const entry = lists?.tools?.find(item => item.tool === tool)
  const { chosen, warning } = routeAgent({ role: 'coordinator', policy: { tools: [tool] }, efforts: { coordinator: effort }, explicit: { tool, model },
    catalog: entry ? { tools: [{ tool, installed: true, status: 'ok', models: entry.models ?? [] }] } : null })
  return { effort: chosen?.effort ?? null, ...(warning ? { warning } : {}) }
}

// How an interactive client takes an effort. A client that takes none gets no argument.
const EFFORT_ARGUMENTS = {
  claude: async effort => ['--effort', (await import('./agent-adapter.mjs')).claudeEffort(effort)],
  codex: effort => ['-c', `model_reasoning_effort=${effort}`],
  agy: effort => ['--effort', agyEffort(effort)],
}

// Skill entry never calls this launcher. The terminal opens exactly one interactive
// conversation, independent of task routing, with the user's own CLI permissions.
export async function terminalSession({ targetRoot, request = '', dryRun = false, bare = false, embedded = false, model, coordinator, account }, deps = {}) {
  const { env = process.env, launch = spawn, notify = identityNotify, warn = text => process.stderr.write(`${text}\n`) } = deps
  const workspace = await inspectWorkspace({ targetRoot })
  const root = workspace.git?.root ?? workspace.targetRoot
  const configured = await readSetting({ root }, 'orchestrator')
  if (coordinator !== undefined && (!embedded || !AGENT_TOOLS.includes(coordinator))) {
    throw new SkillPackageError('Choose a built-in coordinator for this chat.')
  }
  const provider = coordinator ?? configured
  if (provider === 'off') {
    if (bare) return null
    throw new SkillPackageError(`터미널 조정자를 먼저 설정하세요. 예) gusta config set orchestrator=claude (선택: ${COORDINATORS.join(', ')})`)
  }
  if (!dryRun) {
    checkCoordinatorEnvironment(env)
    await (await import('./project-registry.mjs')).registerProject({ targetRoot: root, optional: true, mark: false })
  }

  if (model !== undefined && !validChatModel(provider, model)) throw new SkillPackageError('선택한 조정자의 --model 지원 여부와 모델 ID를 확인하세요.')
  const client = SHARED_CLIENTS[provider]
  const entry = (client ?? PROVIDERS[provider]).entry
  const { skill, candidates } = await coordinatorSkill(root, provider)
  if (embedded && !client) return { root, orchestrator: provider, skill, model, ...(account === undefined ? {} : { account }) }
  if (!skill) throw new SkillPackageError(`${candidates.join(' 또는 ')}이 없습니다. 프로젝트 루트에서 gusta install --agent ${provider}를 실행하세요.`)
  if (embedded) return { root, orchestrator: provider, external: true }
  if (dryRun) return { schemaVersion: 1, dryRun: true, root, orchestrator: provider, entry, skill, model, modelRequests: 0 }
  const prompt = request ? `${entry} ${request}` : entry
  // The command may have started outside this project, where nothing was filled in (ARCH-25).
  const identity = await sessionIdentity(root, { env, notify })
  const takesEffort = !client && EFFORT_ARGUMENTS[provider]
  const fitted = takesEffort ? await fitCoordinatorEffort({ tool: provider, model, effort: await coordinatorEffort({ root }) },
    deps.catalog ?? (async () => (await import('./agent-catalog.mjs')).agentCatalog({ targetRoot: root, env }))) : {}
  if (fitted.warning) warn(fitted.warning)
  const effort = fitted.effort ? await takesEffort(fitted.effort) : []
  // A CLAUDE_CODE_EFFORT_LEVEL of the terminal outranks --effort: the set effort replaces it.
  const level = provider === 'claude' && fitted.effort ? { CLAUDE_CODE_EFFORT_LEVEL: effort[1] } : {}
  const exitCode = await new Promise((resolve, reject) => {
    const interactive = PROVIDERS[provider]?.interactive
    const args = [...accountArguments(provider, account), ...(client ? [client.flag, prompt] : [...(model ? ['--model', model] : []), ...effort, ...(interactive ? [interactive] : []), prompt])]
    const child = launch(provider, args, {
      cwd: root, stdio: 'inherit', shell: false, env: { ...accountEnvironment(provider, account, env), ...identity, ...level, GUSTA_ORCHESTRATOR: provider },
    })
    child.once('error', (error) => reject(error.code === 'ENOENT'
      ? new SkillPackageError(`${provider} CLI를 찾을 수 없습니다. 설치와 PATH를 확인하세요.`) : error))
    child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal]))
  })
  return { exitCode }
}
