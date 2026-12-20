import { googleModel } from './google.mjs'
import { agentList, branchPlan } from './settings.mjs'
import { agentGuard } from './structured-agent.mjs'
import { cliCoordinator, yammyPlan } from './tui-coordinator.mjs'
import { translator } from './ui-language.mjs'
import { inspectWorkspace } from './workspace.mjs'

// A Google chat normally has no workspace tools. Only a user's explicit
// Yammy command can request a separate project session with this model.
export async function prepareAgyYammy(request, { root, env, language, signal }, selected, progress) {
  const t = translator(language)
  const guard = await agentGuard(root, env)
  guard(request)
  const model = googleModel({ env }, selected)
  if (model) guard(model)
  const plan = await yammyPlan(root, 'agy', t)
  const { values } = plan
  const { git } = await inspectWorkspace({ targetRoot: root })
  const access = values['permission-mode']
  const agents = agentList(values.agents)?.map(name => name[0].toUpperCase() + name.slice(1))
  const preview = [
    t('Yammy coordinator', 'Yammy 조정자') + ' · Google · agy',
    t('Model', '모델') + ' · ' + (model || t('CLI default', 'CLI 기본값')),
    t('Subagents', '하위 에이전트') + ' · ' + (agents?.join(' → ') || t('Set agents in Config before delegation', '작업 배정 전 설정에서 agents를 지정하세요')),
    '',
    t('A new agy session can read this project. Chat history stays separate.', '새 agy 세션이 이 프로젝트를 읽을 수 있습니다. 이전 대화는 전달하지 않습니다.'),
    access === 'bypass'
      ? t('Bypass · Can change files and Git, access the network and work outside this project without further approval.',
          '바이패스 · 추가 승인 없이 파일과 Git을 변경하고 프로젝트 밖과 네트워크에 접근할 수 있습니다.')
      : t('Edit · agy requests a terminal sandbox. Git and worktree operations may be restricted.', '편집 · agy에 터미널 샌드박스를 요청합니다. Git과 작업 폴더 생성이 제한될 수 있습니다.'),
    t('Defaults', '기본 설정') + ' · ' + values['yammy-hours'] + 'h · ' + values['yammy-level'],
    branchPlan(values).sessionPush ? t('Candidate branches may be pushed to the remote.', '후보 브랜치를 원격에 올릴 수 있습니다.') : t('Remote backup off', '원격 작업 사본 꺼짐'),
    '', request,
  ].join('\n')
  return {
    preview, binding: JSON.stringify([git?.head, git?.branch, model, plan]),
    async execute() {
      const coordinator = cliCoordinator({ root, provider: 'agy', model, access, env, language, progress(text) {
        try { guard(text) } catch { return }
        progress(text)
      } })
      const text = await coordinator.askYammy(request, signal, plan)
      guard(text)
      return { text }
    },
  }
}
