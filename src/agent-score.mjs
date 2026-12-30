import { modelFamily, TIERS } from './agent-catalog.mjs'
import { modelKey, strengthOf } from './agent-strengths.mjs'
import { WORK_KINDS } from './work-ranking.mjs'

// Which tool and account a session runs on (ARCH-52). Pure: the caller hands in the stored figures.

// Paces are in percent a day, shares in percent. The minimum pace is the setting agents-min-pace.
export const SCORE_RULE = Object.freeze({
  evenPace: 100 / 7, fiveHourFull: 90, nearlyEmpty: 3,
  room: Object.freeze({ low: 0.85, high: 1.15, fullPace: 21 }),
  independence: 0.8, keeping: 1.1, preference: 1.1,
})

// The kinds whose accounts also offer the models one class above the one the work needs.
export const TWO_CLASS_KINDS = Object.freeze(['plan', 'write'])

const paceOf = ({ pace }) => pace ?? SCORE_RULE.evenPace

function dropReasons(candidate, minPace) {
  const { fiveHour = null, unused = null } = candidate
  return [
    ...(paceOf(candidate) < minPace ? ['low-pace'] : []),
    ...(fiveHour !== null && fiveHour >= SCORE_RULE.fiveHourFull ? ['five-hour-full'] : []),
    ...(unused !== null && unused < SCORE_RULE.nearlyEmpty ? ['nearly-empty'] : []),
  ]
}

function roomOf(pace, minPace) {
  const { low, high, fullPace } = SCORE_RULE.room
  if (pace >= fullPace) return high
  // A last resort can stand under the minimum pace.
  return pace <= minPace ? low : low + (high - low) * (pace - minPace) / (fullPace - minPace)
}

const tierOf = (family) => Object.values(TIERS).find((families) => Object.hasOwn(families, family))?.[family] ?? null

// The performance of a candidate in one kind of work.
function performanceIn(ranking, kind) {
  const scores = ranking?.[kind] ?? {}
  const entry = (key) => { const [family, version] = key.split('@'); return { family, version: version === 'null' ? null : version } }
  // An alias stands for the newest version ranked in any kind.
  const entries = [...new Set(Object.values(ranking ?? {}).flatMap((map) => Object.keys(map ?? {})))].map(entry)
  const ranked = Object.entries(scores).map(([key, score]) => ({ tier: tierOf(entry(key).family), score }))
  const lowest = (list) => list.length ? Math.min(...list.map(({ score }) => score)) : null
  return ({ tool, model, tier }) => {
    const known = strengthOf({ entries }, tool, model)
    return (known && scores[modelKey(known)]) ?? lowest(ranked.filter((item) => item.tier === tier)) ?? lowest(ranked) ?? 1
  }
}

// The maker of a model, named by the tool of its own, whichever tool lists it. null for an unknown family.
function makerOf({ tool, model }) {
  const family = modelFamily(tool, model)
  return family && ['claude', 'codex', 'agy'].find((maker) => Object.hasOwn(TIERS[maker], family))
}

// `candidates`: [{ tool, account, model, tier, pace, fiveHour, unused, order }] in the order of registration, without
// those that cannot run. `order` is the place of the tool in the policy. A model of a group with its own window has the
// pace and the unused share of that window and no five-hour share. `ranking` is the whole map of workRanking, `author`
// the { tool, model } of the work under review, `current` the tool a conversation runs on, `preferred` a predicate.
// Returns { ordered, dropped }: the candidates with their score and its parts, best first, and those that dropped out
// with their reasons. In the kinds of two classes the smaller class goes first of equal scores. When all drop out, `ordered` holds them by pace, the first one marked `lastResort`.
export function scoreRoutes(candidates, { kind, ranking = null, minPace, author = null, current = null, preferred = () => false }) {
  if (!WORK_KINDS.includes(kind)) throw new Error(`unknown kind of work: ${kind}`)
  if (!Number.isFinite(minPace)) throw new Error(`the minimum pace is not a number: ${minPace}`)
  const performance = performanceIn(ranking, kind), maker = author && makerOf(author)
  const scored = candidates.map((candidate) => {
    const dependent = author && (candidate.tool === author.tool || (maker && makerOf(candidate) === maker))
    const parts = {
      performance: performance(candidate),
      room: roomOf(paceOf(candidate), minPace),
      independence: dependent ? SCORE_RULE.independence : 1,
      keeping: candidate.tool === current ? SCORE_RULE.keeping : 1,
      preference: preferred(candidate) ? SCORE_RULE.preference : 1,
    }
    return { ...candidate, score: Object.values(parts).reduce((product, part) => product * part, 1), parts }
  })
  const reasons = new Map(scored.map((entry) => [entry, dropReasons(entry, minPace)]))
  const smaller = (a, b) => TWO_CLASS_KINDS.includes(kind) ? (a.tier ?? 0) - (b.tier ?? 0) : 0
  const byScore = (a, b) => b.score - a.score || smaller(a, b) || a.order - b.order
  const dropped = scored.filter((entry) => reasons.get(entry).length).map((entry) => ({ ...entry, reasons: reasons.get(entry) }))
  const left = scored.filter((entry) => !reasons.get(entry).length)
  if (left.length) return { ordered: left.sort(byScore), dropped }
  const [first, ...others] = scored.sort((a, b) => paceOf(b) - paceOf(a) || byScore(a, b))
  return { ordered: first ? [{ ...first, lastResort: true }, ...others] : [], dropped }
}
