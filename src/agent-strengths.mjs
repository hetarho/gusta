import { SHIPPED_STRENGTHS } from './agent-strengths-table.mjs'
import { machineFile, optional } from './project-registry.mjs'
import { EFFORTS } from './spec-format.mjs'
import { WORK_KINDS } from './work-ranking.mjs'

export const strengthsFile = () => machineFile('strengths.json')

export const TEXT_LIMIT = 160
const advice = ['good', 'weak', 'fits']
const link = /\/\/|\bwww\.|\bmailto:|\b[\w-]+\.[a-z]{2,}\b|\]\s*[(\[]|<a\s/i
const validText = text => typeof text === 'string' && text.trim() !== '' && [...text].length <= TEXT_LIMIT &&
  !/[\p{Nd}\p{Cc}\p{Cf}\u2028\u2029`]|^\s*[/$]/u.test(text) && !link.test(text)
const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  new Date(date).toJSON()?.slice(0, 10) === date
const onlyFields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key))

function validFigure(figure) {
  if (!onlyFields(figure, ['source', 'board', 'rank', 'value', 'effort', 'date'])) return false
  const { source, board, rank, value, effort, date } = figure
  if (!SHIPPED_STRENGTHS.sources.some(item => item.id === source) || !validDate(date)) return false
  if (typeof board !== 'string' || !/^[a-z][\w .-]*$/i.test(board) || (effort != null && !EFFORTS.includes(effort))) return false
  if (rank === undefined) return Number.isFinite(value)
  return source === 'arena' && Number.isSafeInteger(rank) && rank > 0 && value === undefined
}

export function strengthErrors(entry) {
  if (!onlyFields(entry, ['family', 'version', 'date', ...advice, 'figures'])) return ['entry']
  const errors = []
  if (typeof entry.family !== 'string' || !/^[a-z]+$/.test(entry.family)) errors.push('family')
  if (entry.version !== null && (typeof entry.version !== 'string' || !/^\d+(?:\.\d+)*$/.test(entry.version))) errors.push('version')
  if (!validDate(entry.date)) errors.push('date')
  for (const field of advice) if (!validText(entry[field])) errors.push(field)
  if (!Array.isArray(entry.figures) || !entry.figures.length || !entry.figures.every(validFigure)) errors.push('figures')
  return errors
}

export const modelKey = ({ family, version }) => `${family}@${version}`

const keyPattern = /^[a-z]+@(?:null|\d+(?:\.\d+)*)$/
export function validRanking(ranking) {
  if (!onlyFields(ranking, ['date', 'scores']) || !validDate(ranking.date)) return false
  const { scores } = ranking
  if (!onlyFields(scores, WORK_KINDS) || WORK_KINDS.some(kind => !Object.hasOwn(scores, kind))) return false
  return WORK_KINDS.every(kind => {
    const map = scores[kind]
    return Boolean(map) && typeof map === 'object' && !Array.isArray(map) &&
      Object.entries(map).every(([key, score]) => keyPattern.test(key) && Number.isSafeInteger(score) && score >= 0 && score <= 100)
  })
}

export async function readStrengths({ file = strengthsFile(), read = optional } = {}) {
  const table = structuredClone(SHIPPED_STRENGTHS)
  let local
  try { local = JSON.parse(await read(file)) }
  catch { return table }
  if (local?.schemaVersion !== table.schemaVersion) return table
  const hasEntries = validDate(local.date) && Array.isArray(local.entries) && local.entries.length > 0 &&
    !local.entries.some(entry => strengthErrors(entry).length)
  const emptyEntries = local.date === null && Array.isArray(local.entries) && local.entries.length === 0
  if (!hasEntries && !emptyEntries) return table

  if (hasEntries) {
    // A renewal can leave some models unchanged. Compare the entry dates even when the file is newer.
    const entries = new Map()
    // A renewal starts from the shipped table, so on the same day its entry is the later one.
    const later = (a, b) => a.date > b.date || (Boolean(local.checkedAt) && a.date === b.date)
    for (const entry of [...table.entries, ...local.entries]) {
      const key = modelKey(entry)
      const previous = entries.get(key)
      if (!previous || later(entry, previous)) entries.set(key, entry)
      if (entry.date > table.date) table.date = entry.date
    }
    table.entries = [...entries.values()]
    if (local.date > table.date) table.date = local.date
    for (const source of table.sources) {
      source.date = table.entries.flatMap(entry => entry.figures).filter(figure => figure.source === source.id)
        .reduce((latest, { date }) => date > latest ? date : latest, source.date)
    }
  }
  if (validRanking(local.ranking) && local.ranking.date >= table.ranking.date) table.ranking = local.ranking
  return table
}

export function strengthOf(table, tool, model) {
  // A tool can list another maker's families. A paired planner and executor have no single entry.
  const id = String(model ?? '').toLowerCase().replaceAll('_', '-').replace(/\[[\w-]+\]$/, '').replace(/-\d{8}$/, '')
  const words = id.split(/[^a-z0-9]+/)
  if (tool === 'agy' && words.includes('orchestrator')) return null
  const matches = table.entries.filter(entry => words.includes(entry.family))
  const version = id.match(/\b\d+(?:[.-]\d+)*\b/)?.[0].replaceAll('-', '.')
  if (version) return matches.find(entry => entry.version === version) ?? null
  return matches.sort((a, b) => (b.version ?? '').localeCompare(a.version ?? '', 'en', { numeric: true }))[0] ?? null
}
