import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { constants } from 'node:os'
import path from 'node:path'
import { AGENT_CONFIG } from './constants.mjs'
import { SkillPackageError } from './errors.mjs'
import { PROVIDERS } from './providers.mjs'
import { readSetting } from './settings.mjs'
import { inspectWorkspace } from './workspace.mjs'

// Skill entry never calls this launcher. The terminal opens exactly one interactive
// conversation, independent of task routing, with the user's own CLI permissions.
export async function terminalSession({ targetRoot, request = '', dryRun = false, bare = false }, { env = process.env, launch = spawn } = {}) {
  const workspace = await inspectWorkspace({ targetRoot })
  const root = workspace.git?.root ?? workspace.targetRoot
  const provider = await readSetting({ root }, 'orchestrator')
  if (provider === 'off') {
    if (bare) return null
    throw new SkillPackageError('터미널 조정자를 먼저 설정하세요. gusta vibe settings --set orchestrator=claude 또는 orchestrator=codex')
  }
  const entry = PROVIDERS[provider].entry
  const skill = path.join(AGENT_CONFIG[provider].root, 'gusta', 'SKILL.md')
  const installed = await stat(path.join(root, skill)).then((file) => file.isFile(), (error) => {
    if (error.code === 'ENOENT') return false
    throw error
  })
  if (!installed) throw new SkillPackageError(`${skill}이 없습니다. 프로젝트 루트에서 gusta install --agent ${provider}를 실행하세요.`)
  if (dryRun) return { schemaVersion: 1, dryRun: true, root, orchestrator: provider, entry, skill, modelRequests: 0 }
  if (env.GUSTA_ORCHESTRATOR || env.GUSTA_VIBE_UNIT || env.GUSTA_ROLE) {
    throw new SkillPackageError('이미 실행 중인 세션에서는 조정자를 다시 열 수 없습니다. 현재 대화의 GUSTA 스킬을 사용하세요.')
  }

  const prompt = request ? `${entry} ${request}` : entry
  const exitCode = await new Promise((resolve, reject) => {
    const child = launch(provider, [prompt], {
      cwd: root, stdio: 'inherit', shell: false, env: { ...env, GUSTA_ORCHESTRATOR: provider },
    })
    child.once('error', (error) => reject(error.code === 'ENOENT'
      ? new SkillPackageError(`${provider} CLI를 찾을 수 없습니다. 설치와 PATH를 확인하세요.`) : error))
    child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal]))
  })
  return { exitCode }
}
