import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { readStrengths } from './agent-strengths.mjs'
import { runLabel } from './agent-route.mjs'

// What the callers of routeAgent that name the kind of work share (ARCH-52): the ranking they hand in and how a result
// shows the scores.

// The ranking of the models per kind, for one run. null = it cannot be read, and then every model counts the same.
export const readRanking = (read = readStrengths) => Promise.resolve().then(read).then((table) => table.ranking?.scores ?? null).catch(() => null)

const rounded = (value) => Math.round(value * 100) / 100
const accountOf = ({ account }) => account ?? DEFAULT_ACCOUNT

// One entry for each account the score looked at, in the order they would run, then those that could not run at all:
// { tool, account, model, effort, total, parts, reasons?, lastResort? } or { tool, account?, reasons }. [] for an answer
// without scores (a pinned route taken as written, no catalog).
export function scoreRows({ candidates = [], skipped = [] }) {
  const rows = [], find = (option) => rows.find((row) => row.tool === option.tool && accountOf(row) === accountOf(option))
  for (const candidate of candidates) {
    if (!candidate.parts || find(candidate)) continue
    const { tool, model, effort, total, parts, lastResort } = candidate
    rows.push({ tool, account: accountOf(candidate), model: model ?? null, effort: effort ?? null, total: rounded(total),
      parts: Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, rounded(part)])), ...(lastResort ? { lastResort } : {}) })
  }
  if (!rows.length) return rows
  const scored = new Set(rows)
  for (const { option, reason } of skipped) {
    if (!option.tool) continue
    // A reason with a model speaks of that combination and not of a tool that was scored.
    const row = find(option), ofTool = [...scored].some(({ tool }) => tool === option.tool)
    if (row && scored.has(row) && (option.model || option.effort || option.family)) continue
    if (row) { if (!row.reasons?.includes(reason)) row.reasons = [...(row.reasons ?? []), reason] }
    else if (option.account || !ofTool) rows.push({ tool: option.tool, ...(option.account ? { account: option.account } : {}), reasons: [reason] })
  }
  return rows
}

const PARTS = { room: '여유', independence: '독립', keeping: '유지', preference: '선호' }
// One line per tool: its best account with the total and the parts, or why the tool dropped out.
export function scoreLines(rows, { ranked = true } = {}) {
  return [...new Set(rows.map(({ tool }) => tool))].map((tool) => {
    const own = rows.filter((row) => row.tool === tool), best = own.find((row) => row.parts && (!row.reasons || row.lastResort))
    if (!best) return `${tool}: 제외 — ${own.map(({ account, reasons }) => `${account ? `${account} ` : ''}${reasons.join('·')}`).join(', ')}`
    // A factor of 1 changes nothing. The room is always shown.
    const factors = Object.entries(PARTS).filter(([name]) => name === 'room' || best.parts[name] !== 1).map(([name, label]) => ` × ${label} ${best.parts[name]}`).join('')
    return `${runLabel({ ...best, account: own.length > 1 ? best.account : null })}: ${best.total} = 성능 ${best.parts.performance}${ranked ? '' : '(순위 없음)'}${factors}${best.lastResort ? ' (남은 계정이 없어 여유가 가장 큰 계정)' : ''}`
  })
}
