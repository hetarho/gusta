import { modelFamily } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'

const ASTRA = 'gpt-6.3-astra'
const ROLES = {
  polish: [ASTRA, 'Deliver a polished, cohesive primary design.'],
  concept: ['opus', 'Explore a distinctive creative concept.'],
  layout: ['sonnet', 'Explore a distinct layout and composition.'],
  experiment: ['fable', 'Test the difficult design experiment in the brief.'],
  finish: [ASTRA, 'Preserve the selected concept, composition, character and behavior. Refine only visual execution. Report each change and where to inspect it.'],
}

export function designRoles(value, names, kind) {
  const roles = value.split(',')
  if ((kind && kind !== 'screen') || roles.length !== names.length || roles.some(role => role === 'finish' || !Object.hasOwn(ROLES, role))) {
    throw new SkillPackageError('--design은 화면 시안에만 씁니다. 변형마다 polish,concept,layout,experiment 중 한 역할을 순서대로 주세요.')
  }
  return Object.fromEntries([...names].map((name, i) => [name, roles[i]]))
}

// Match concrete IDs advertised by the provider, including versioned Claude models.
export function designPreferences(role, catalog) {
  const [target] = ROLES[role]
  if (target === ASTRA) return [{ tool: 'codex', model: ASTRA }]
  return catalog.tools.flatMap(({ tool, models }) => (models ?? [])
    .filter(({ model, superseded }) => !superseded && modelFamily(tool, model) === target)
    .map(({ model }) => ({ tool, model })))
}

export function designReport(role, session, reason) {
  const [target] = ROLES[role]
  const matched = target === ASTRA ? session?.provider === 'codex' && session.model === target
    : modelFamily(session?.provider, session?.model) === target
  return { role, target, ...(!matched ? { fallback: reason || 'model-unavailable' } : {}) }
}

export function designPrompt(role) {
  return [
    ROLES[role][1],
    'Prefer established icon libraries. Replace poor SVGs with consistent recognizable icons. Check every image placement. Claude: when imagery is needed, request Codex through the coordinator in your summary with the asset brief and placement. Never launch another agent or bypass permissions or usage limits.',
    'Check information hierarchy, prominent primary buttons, spacing and consistent quality through the last section and footer.',
  ].join(' ')
}

export function requireFinish(finish, tip, approved) {
  if (!finish?.selected || finish.commit !== tip) throw new SkillPackageError('선택한 최신 시안을 vibe ab finish로 먼저 마감하세요.')
  if (finish.selected !== tip && approved !== tip) throw new SkillPackageError(`마감 변경을 다시 보여 주고 재승인받은 뒤 --approved ${tip}을 주세요.`)
}
