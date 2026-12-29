// Pure per-kind model ranking from collected Arena ranks and table Terminal-Bench figures (ARCH-45, ARCH-52).

const TERMINAL_BENCH = 'Terminal-Bench 4.1'

export const KIND_WEIGHTS = {
  orchestrate: { agent_steerability: 50, agent: 30, agent_tool_efficiency: 20 },
  plan: { text: 50, agent_task_outcome: 30, agent_steerability: 20 },
  write: { text: 60, document: 40 },
  code: { [TERMINAL_BENCH]: 50, agent_task_outcome: 30, agent_tool_efficiency: 20 },
  screen: { webdev: 50, [TERMINAL_BENCH]: 30, agent_task_outcome: 20 },
  review: { [TERMINAL_BENCH]: 40, agent: 40, agent_steerability: 20 },
  search: { agent_tool_efficiency: 40, agent: 40, search: 20 },
}

export const WORK_KINDS = Object.keys(KIND_WEIGHTS)

const keyOf = ({ family, version }) => `${family}@${version ?? null}`
const rankPoints = rank => Math.max(0, 100 - 2 * (rank - 1))

// Models of one kind ordered by score, highest first, with ties broken by model key.
export const orderedScores = scores =>
  Object.entries(scores ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))

// Kinds whose ranked model order differs between two score maps.
export function changedRankingKinds(before, after) {
  const order = (ranking, kind) => orderedScores(ranking?.[kind]).map(([key]) => key)
  return WORK_KINDS.filter(kind => JSON.stringify(order(before, kind)) !== JSON.stringify(order(after, kind)))
}

// Returns { <kind>: { <modelKey>: score } } with whole numbers 0..100, rounded once at the end.
// Only models in `rows` get a score. The best Terminal-Bench value comes from all figures in `entries`.
// A missing board leaves its weight out; a model with half of the weight or less gets no score.
export function workRanking(rows, entries = []) {
  const arena = new Map()
  for (const row of rows ?? []) {
    if (!Number.isSafeInteger(row?.rank) || row.rank < 1 || typeof row.board !== 'string' || typeof row.family !== 'string') continue
    const key = keyOf(row)
    let boards = arena.get(key)
    if (!boards) arena.set(key, boards = new Map())
    const points = rankPoints(row.rank)
    if (!(boards.get(row.board) >= points)) boards.set(row.board, points)
  }

  const bench = new Map()
  let bestBench = 0
  for (const entry of entries ?? []) {
    if (typeof entry?.family !== 'string') continue
    const key = keyOf(entry)
    for (const figure of entry.figures ?? []) {
      if (figure?.board !== TERMINAL_BENCH || !Number.isFinite(figure.value) || figure.value < 0) continue
      if (figure.value > bestBench) bestBench = figure.value
      if (!(bench.get(key) >= figure.value)) bench.set(key, figure.value)
    }
  }

  const ranking = {}
  for (const kind of WORK_KINDS) {
    const weights = KIND_WEIGHTS[kind]
    const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0)
    const scored = []
    for (const [key, boards] of arena) {
      let weighted = 0, covered = 0
      for (const [board, weight] of Object.entries(weights)) {
        const points = board === TERMINAL_BENCH
          ? (bestBench > 0 && bench.has(key) ? (bench.get(key) / bestBench) * 100 : undefined)
          : boards.get(board)
        if (points === undefined) continue
        weighted += points * weight
        covered += weight
      }
      if (covered * 2 <= total) continue
      scored.push([key, Math.round(weighted / covered)])
    }
    scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))
    ranking[kind] = Object.fromEntries(scored)
  }
  return ranking
}
