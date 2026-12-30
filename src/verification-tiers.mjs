// The checks an ARCH document declares, read from its text alone. `gusta lint` starts often and needs only this of the brief.
import { SkillPackageError } from './errors.mjs'
import { sections, DECISION_HEAD, DECISION_STATUS } from './spec-format.mjs'

const VERIFY_HEAD = /\b(verification|verify|checks|testing|tests|CI\/CD)\b|검증/i
// A line that sets the final gate: what runs before a push·merge·release, or the full suite.
const GATE = /\b(?:before|prior to)\s+(?:(?:a|an|the|each|every|any)\s+)?(?:(?:code|target[- ]branch|remote|final)\s+)?(?:push|pushing|merge|merging|release|deploy(?:ing|ment)?)\b|\bpre-?(?:push|merge|release)\b|\b(?:full|whole|entire|complete)\s+(?:test\s+)?(?:suites?|test runs?|verification|checks?)\b|\bfinal\s+(?:gate|verification|checks?)\b|push\s*전|(?:전체|최종)\s*(?:테스트|스위트|검증|관문)/i
const CHECKS = /\b(?:tests?|testing|suites?|builds?|lint(?:ing|er)?|typecheck(?:ing|s)?|type[- ]checks?|checks?|verify|verification|e2e)\b|검증|테스트|빌드|검사|린트/i
const gateLine = (line) => GATE.test(line) && CHECKS.test(line)

// Extract only explicitly labelled tiers. Conditional prose remains guidance, never
// a shell command. Conditional browser invocations may still need specific paths.
// Without declared tiers the guidance is the only place that says where a check belongs, so a
// task condition ("build and type checks must pass") never travels without the decisions that
// set the final gate (before push, the full suite): those blocks join the guidance whole, even
// when their head names no verification keyword. Declared tiers keep the keyword scan alone.
// excluded: verification blocks left out of the guidance and why (open or rejected).
// decision: the [o] decision that labels the tiers, else the first [o] verification one, else null
// (what a tier change revises: the lint hint, the loop's slow-check suggestion).
export function verificationTiers(markdown) {
  const lines = sections(markdown).get('decisions') ?? []
  const keyword = scanTiers(lines, false)
  return keyword.declared ? keyword : scanTiers(lines, true)
}

function scanTiers(lines, withGate) {
  // prepare: what a fresh worktree runs once before any check (an offline install); not a tier.
  // runner: the command that executes agent acceptance on the integration candidate (agent-runner); not a tier.
  const result = { task: [], batch: [], ci: [], prepare: [], runner: [], guidance: [], declared: false }
  const excluded = []
  const blocks = []
  for (const line of lines) {
    if (/^- /.test(line)) blocks.push([line])
    else blocks.at(-1)?.push(line)
  }
  const labels = new Set(), decisions = [], labelled = []
  for (const block of blocks) {
    const verification = VERIFY_HEAD.test(block[0])
    if (!verification && !(withGate && block.some(gateLine))) continue
    const head = block[0].match(DECISION_HEAD), id = head && `${head[1]}-${head[2]}`
    if (!/\[o\]/.test(block[0])) {
      if (head && head[3] !== 'o') excluded.push({ id, reason: DECISION_STATUS[head[3]] })
      continue
    }
    if (id) decisions.push(id)
    let tier = null
    for (const line of block) {
      if (/\[x\]/.test(line)) continue
      if (verification && /^\s*-\s*plan:/.test(line)) {
        const plan = line.match(/^\s*-\s*plan:\s*`([^`]+)`[.]?\s*$/)?.[1]
        if (!plan || (result.planFile && result.planFile !== plan)) throw new SkillPackageError('ARCH verification plan은 하나의 명시적 JSON 경로여야 합니다: plan: `<path>`')
        result.planFile = plan
        if (id) labelled.push(id)
        tier = null
        continue
      }
      // A gate-only block is prose for the reader: its lines never become tier commands.
      const label = verification && line.match(/^\s*-\s*(task|batch|CI|prepare|agent-runner|태스크|묶음|준비|push 전)(?=[,:\s])/i)
      if (label) {
        tier = /^(task|태스크)$/i.test(label[1]) ? 'task' : /^(ci)$/i.test(label[1]) ? 'ci' : /^(prepare|준비)$/i.test(label[1]) ? 'prepare' : /^agent-runner$/i.test(label[1]) ? 'runner' : 'batch'
        if (!['prepare', 'runner'].includes(tier)) labels.add(tier)
        if (id) labelled.push(id)
        const colon = line.indexOf(':', label[0].length)
        if (colon >= 0 && tier !== 'ci') {
          for (const match of line.slice(colon + 1).matchAll(/`([^`]+)`/g)) result[tier].push(match[1])
        }
        if (tier === 'ci') result.guidance.push(line)
      } else if (tier && /^\s+-\s+`[^`]+`[.,]?\s*$/.test(line)) {
        result[tier].push(line.match(/`([^`]+)`/)[1])
      } else if (line.trim()) {
        result.guidance.push(line)
      }
    }
  }
  result.declared = Boolean(result.planFile) || ['task', 'batch', 'ci'].every((tier) => labels.has(tier))
  result.partial = labels.size > 0 && !result.declared
  result.excluded = excluded
  result.decision = labelled[0] ?? decisions[0] ?? null
  for (const name of ['task', 'batch', 'ci', 'prepare', 'runner']) result[name] = [...new Set(result[name])]
  return result
}
