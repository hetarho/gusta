// What a repair gets of the earlier repairs of the same problem (ARCH-58), for the loop and for the host of a
// work group. Pure: the callers read the task files and the run records.
import { oneSpaced } from './repair-task.mjs'
import { resultLines, sections } from './spec-format.mjs'

const MOST = 3, OUTCOME_CHARS = 300
const ORDER = 'Earlier repairs of this problem did not settle it, so test what they assumed before you change code. First write the one sentence that all of them assumed. Then make an observation that would come out differently if that sentence were false. Only then change code. Name the assumption and the observation in the `outcome:` line of the task result: the next repair reads them there.'

// earlier: [{ id, asked, outcome }], oldest first; outcome null when there is none. The lines for the next repair, or [].
export function repairHistory(earlier) {
  if (!earlier.length) return []
  return [ORDER, ...earlier.slice(-MOST).map(({ id, asked, outcome }) => `Earlier repair ${id} | asked: ${oneSpaced(asked)} | outcome: ${oneSpaced(outcome ?? '').slice(0, OUTCOME_CHARS) || 'no result'}`)]
}

// The `outcome:` of an archived task, null when nobody filled it.
export function taskOutcome(text) {
  const value = resultLines(text).find((line) => line.startsWith('- outcome:'))?.slice('- outcome:'.length).trim()
  return value && value !== '-' ? value : null
}

// The P1 and P2 findings that a fix task of a review was made for.
export const askedFindings = (text) => (sections(text).get('impl notes') ?? []).filter((line) => /^- P[12] /.test(line)).map((line) => line.slice(2)).join('; ')

// Whether two failed checks, { command, id, tests }, are the same failure: one check and, where both name tests, a test in common.
export const sameFailure = (one, other) => (one.command === other.command || Boolean(one.id) && one.id === other.id) &&
  (!one.tests.length || !other.tests.length || one.tests.some((test) => other.tests.includes(test)))

// The owners of a review that no reviewer made: the task check, the integration and a policy approval.
const HOST_REVIEWS = new Set(['task-check', 'integration', 'policy'])
// The reviews that a worker of a work group already corrected, before the one in attempt.correction. [] while that
// one is not a reviewer's.
export function earlierReviews(attempt) {
  const { correction, reviewHistory = [] } = attempt
  if (!correction || HOST_REVIEWS.has(correction.owner)) return []
  const given = reviewHistory.filter((review) => review.verdict && !HOST_REVIEWS.has(review.owner))
  return given.filter((review) => review.verdict === 'changes_requested' && review.invalidationReason === 'correction assigned')
    .map((review, index) => ({ review, id: `review ${index + 1}` })).filter(({ review }) => review.id !== correction.id)
    .map(({ review, id }) => {
      const findings = review.findings.filter(({ priority }) => ['P1', 'P2'].includes(priority))
      return { id, asked: findings.map(({ priority, where, message }) => `${priority} ${where}: ${message}`).join('; ') || review.summary, outcome: given[given.indexOf(review) + 1]?.summary ?? correction.summary }
    })
}
