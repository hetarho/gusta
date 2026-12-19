import { fileURLToPath } from 'node:url'
import { branchPlan, readSettings } from './settings.mjs'
import { agentGuard } from './structured-agent.mjs'
import { cliCoordinator, yammyEntry } from './tui-coordinator.mjs'
import { translator } from './ui-language.mjs'
import { inspectWorkspace } from './workspace.mjs'

// The bundled CLI also works on the remote machine without a global install.
const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const routing = `Use the bundled GUSTA CLI (node ${JSON.stringify(cli)}) for all GUSTA commands. Use separate Codex CLI sessions for scouting, implementation and independent review. Use work scout --provider codex and work run --provider codex --reviewer-provider codex. Never switch providers or change project settings. If blocked, report the reason.\n`

// Only the editor's explicit Yammy command can prepare this one-shot handoff.
// Recompute the preview and binding on approval before starting any process.
export async function prepareCodexYammy(request, { root, env, language, signal }, progress) {
  const t = translator(language)
  const guard = await agentGuard(root, env)
  guard(request)
  const entry = await yammyEntry(root, 'codex', t)
  const { values } = await readSettings({ root })
  const { git } = await inspectWorkspace({ targetRoot: root })
  const access = values['permission-mode']
  const preview = [
    t('Yammy · Codex CLI for research, implementation and independent review', 'Yammy · Codex CLI로 탐색·구현·독립 검토'),
    t('One separate session. Google keeps your chat and model.', '이번 요청만 별도 세션에서 실행합니다. Google 대화와 모델은 유지됩니다.'),
    access === 'bypass'
      ? t('Bypass · Can change files and Git, access the network and work outside this project without further approval.',
          '바이패스 · 추가 승인 없이 파일과 Git을 변경하고 프로젝트 밖과 네트워크에 접근할 수 있습니다.')
      : t('Edit · Codex workspace-write. Git and worktree operations may be restricted.', '편집 · Codex workspace-write에서 Git과 작업 폴더 생성이 제한될 수 있습니다.'),
    t('Defaults', '기본 설정') + ' · ' + values['yammy-hours'] + 'h · ' + values['yammy-level'],
    branchPlan(values).sessionPush ? t('Candidate branches may be pushed to the remote.', '후보 브랜치를 원격에 올릴 수 있습니다.') : t('Remote backup off', '원격 작업 사본 꺼짐'),
    '', request,
  ].join('\n')
  return {
    preview, binding: JSON.stringify([git?.head, git?.branch, entry, values]),
    async execute() {
      const child = { ...env, GUSTA_ORCHESTRATOR: 'codex', GUSTA_YAMMY_CODEX: access }
      for (const key of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GUSTA_GOOGLE_MODEL']) delete child[key]
      const codex = cliCoordinator({ root, provider: 'codex', access, env: child, language, progress(text) {
        try { guard(text) } catch { return }
        progress(text)
      } })
      const text = await codex.askYammy(request, signal, routing)
      guard(text)
      return { text }
    },
  }
}
