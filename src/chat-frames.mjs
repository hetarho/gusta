import { YAMMY_LEVELS } from './providers.mjs'
import { acceptsPolicy, agentList } from './agent-policy.mjs'
export { validChatModel } from './providers.mjs'
export { MAX_POLICY_LENGTH } from './agent-policy.mjs'

// A remote VS Code terminal carries terminal escapes, partial lines and CRs.
// Each complete line contains one data frame. The alphabet excludes shell
// syntax, raw control characters, terminal directives and prompt newlines.
const prefix = 'GUSTA1_'
const limit = 1024 * 1024

export function chatFrame(message) {
  const body = Buffer.from(JSON.stringify(message)).toString('base64url')
  if (body.length > limit) throw new Error('한 번에 보낼 내용이 너무 큽니다. 범위를 줄이세요.')
  return prefix + body
}

export function chatDecoder(receive) {
  let tail = ''
  return chunk => {
    const lines = (tail + chunk).split(/[\r\n]/)
    tail = lines.pop()
    if (tail.length > limit + 256) throw new Error('GUSTA 대화 메시지의 크기 제한을 넘었습니다.')
    for (const line of lines) {
      const index = line.indexOf(prefix)
      if (index < 0) continue
      const body = line.slice(index + prefix.length)
      if (body.length > limit || !/^[a-zA-Z0-9_-]+$/.test(body)) throw new Error('GUSTA 대화 프레임을 읽을 수 없습니다.')
      let value
      try { value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) }
      catch { throw new Error('GUSTA 대화 데이터가 손상되었습니다.') }
      if (!value || typeof value.type !== 'string') throw new Error('GUSTA 대화 메시지 종류가 없습니다.')
      receive(value)
    }
  }
}

const unprintable = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u

// A suggestion only fills a card. Nothing changes until the owner saves it.
export function settingSuggestion(value) {
  const { key, value: suggested, why } = value ?? {}
  if (typeof suggested !== 'string' || typeof why !== 'string' || unprintable.test(why)) return null
  const reason = why.trim()
  if (!reason || reason.length > 160) return null
  if (key === 'yammy-level') return YAMMY_LEVELS.includes(suggested) ? { key, value: suggested, why: reason } : null
  if (key !== 'agents') return null
  // Policy text under the settings registry's rule, printable. A tool list is written one way.
  if (suggested === '?' || unprintable.test(suggested) || !acceptsPolicy(suggested)) return null
  return { key, value: agentList(suggested)?.join(',') ?? suggested, why: reason }
}

// Re-project at both boundaries. The plan is display-only text. Commands, logs,
// private paths and unrelated fields from a producer never enter the view.
export function turnProgress(value) {
  const { plan, work, check, setting } = value ?? {}
  const result = { plan: null, work: null, check: null, setting: settingSuggestion(setting) }
  const count = n => Number.isSafeInteger(n) && n >= 0
  if (Array.isArray(plan?.steps) && plan.steps.length > 0 && plan.steps.length <= 12 &&
      plan.steps.every(s => typeof s === 'string' && s.trim() && s.length <= 100 && !unprintable.test(s)) &&
      count(plan.completed) && plan.completed <= plan.steps.length) {
    result.plan = { steps: plan.steps.map(s => s.trim()), completed: plan.completed }
  }
  if (work && [work.completed, work.total, work.running, work.review, work.blocked].every(count) &&
      work.total > 0 && work.completed + work.running + work.review + work.blocked <= work.total) {
    const { completed, total, running, review, blocked } = work
    result.work = { completed, total, running, review, blocked }
  }
  if (check && ['prepare', 'task', 'unit', 'group', 'batch', 'ci'].includes(check.tier) &&
      [check.index, check.total, check.bytes, check.elapsed, check.quiet].every(count) &&
      check.index > 0 && check.index <= check.total && check.quiet <= check.elapsed) {
    const { tier, index, total, bytes, elapsed, quiet } = check
    result.check = { tier, index, total, bytes, elapsed, quiet }
  }
  return result
}
