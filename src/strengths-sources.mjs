import { createHash } from 'node:crypto'
import { TIERS } from './agent-catalog.mjs'
import { SHIPPED_STRENGTHS } from './agent-strengths-table.mjs'
import { modelKey, strengthOf } from './agent-strengths.mjs'
import { requestOptions } from './cli-update.mjs'
import { EFFORTS } from './spec-format.mjs'

const arena = SHIPPED_STRENGTHS.sources.find(source => source.id === 'arena')
export const SOURCES = [{
  id: arena.id, name: arena.name, url: arena.url, credit: arena.credit, license: arena.license, licenseUrl: arena.licenseUrl,
  host: 'datasets-server.huggingface.co', dataset: 'lmarena-ai/leaderboard-dataset',
  boards: ['agent', 'agent_task_outcome', 'agent_tool_efficiency', 'agent_steerability', 'webdev', 'text', 'document', 'vision', 'search'],
}]
export const SOURCE_LIMITS = { requestMs: 60_000, tries: 3, maxBytes: 2 * 1024 * 1024, totalMs: 10 * 60_000, maxFieldChars: 256 }
const PAGE_SIZE = 100

// Match the entire label. A tool may also offer another maker's models under their original names.
const names = [
  ['claude', /^Claude (?<family>[a-z]+) (?<version>\d+(?:\.\d+)*)$/i],
  ['codex', /^GPT-(?<version>\d+(?:\.\d+)*) (?<family>[a-z]+)$/i],
  ['agy', /^Gemini (?:(?<version>\d+(?:\.\d+)*) )?(?<family>[a-z]+)$/i],
]
function parseName(name) {
  const suffix = / \(([a-z]+)\)$/i.exec(name)
  const effort = suffix?.[1].toLowerCase() ?? null
  if (effort && !EFFORTS.includes(effort)) return null
  const label = suffix ? name.slice(0, suffix.index) : name
  for (const [tool, pattern] of names) {
    const match = pattern.exec(label)
    if (!match) continue
    const family = match.groups.family.toLowerCase()
    if (!Object.hasOwn(TIERS[tool], family) || (tool === 'agy' && Object.hasOwn(TIERS.claude, family))) return null
    return { family, version: match.groups.version ?? null, effort }
  }
  return null
}

const shortText = value => typeof value === 'string' && value.length <= SOURCE_LIMITS.maxFieldChars && value.trim() !== ''
function boardRows(text, source, board) {
  let answer
  try { answer = JSON.parse(text) } catch { throw new Error('invalid JSON') }
  const { rows, num_rows_total: total } = answer ?? {}
  if (!Array.isArray(rows) || !Number.isSafeInteger(total) || total < 0 || rows.length !== Math.min(total, PAGE_SIZE)) {
    throw new Error('invalid page')
  }
  const figures = new Map()
  // A board names its figure `score`, `rating` or `index_score`. Only the rank is kept.
  for (const item of rows) {
    const { model_name: name, organization, license, rank, category, leaderboard_publish_date: date, score, rating, index_score: index } = item?.row ?? {}
    if (![name, organization, license].every(shortText) || category !== 'overall' ||
        !Number.isSafeInteger(rank) || rank < 1 || !Number.isFinite(score ?? rating ?? index) ||
        typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toJSON()?.slice(0, 10) !== date) {
      throw new Error('invalid row')
    }
    const model = parseName(name)
    if (!model || rank > PAGE_SIZE) continue
    const id = [source, board, model.family, model.version ?? '-', model.effort ?? '-'].join(':')
    const previous = figures.get(id)
    if (!previous || date > previous.date || (date === previous.date && rank < previous.rank)) {
      figures.set(id, { id, source, board, ...model, rank, date })
    }
  }
  return [...figures.values()]
}

// Bound the decoded stream even when the server compresses it or omits Content-Length.
async function readAnswer(response) {
  if (Number(response.headers.get('content-length')) > SOURCE_LIMITS.maxBytes) {
    await response.body?.cancel()
    return null
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > SOURCE_LIMITS.maxBytes) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes).toString('utf8')
}

async function collectBoard(source, board, deadline, fetch, now) {
  const params = new URLSearchParams({
    dataset: source.dataset, config: board, split: 'latest', where: `"category"='overall'`,
    orderby: '"rank"', offset: '0', length: String(PAGE_SIZE),
  })
  const url = 'https://' + source.host + '/filter?' + params
  let reason
  for (let attempt = 0; attempt < SOURCE_LIMITS.tries; attempt++) {
    const start = now()
    const timeout = Math.min(deadline - start, SOURCE_LIMITS.requestMs)
    if (timeout <= 0) throw new Error('collection timed out')
    const options = requestOptions(undefined, timeout)
    let text
    try {
      const response = await fetch(url, { ...options, headers: { 'user-agent': 'gusta' }, credentials: 'omit' })
      if (!response.ok) {
        await response.body?.cancel()
        reason = 'HTTP ' + response.status
        continue
      }
      text = await readAnswer(response)
    } catch {
      reason = options.signal.aborted ? 'request timed out' : 'request failed'
      continue
    }
    if (options.signal.aborted || now() - start >= timeout) {
      reason = 'request timed out'
      continue
    }
    if (text === null) throw new Error('answer too large')
    return boardRows(text, source.id, board)
  }
  throw new Error(reason)
}

export async function collectRankings(catalog, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const deadline = now() + SOURCE_LIMITS.totalMs
  const entries = []
  for (const source of SOURCES) {
    for (const board of source.boards) {
      try { entries.push(...await collectBoard(source, board, deadline, fetch, now)) }
      catch (error) { throw new Error(source.name + ' ' + board + ': ' + error.message) }
    }
  }

  // Resolve each alias once across all boards, including boards published on different days.
  entries.sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const listed = new Set()
  for (const { tool, models } of catalog.tools) {
    for (const { model } of models) {
      const match = strengthOf({ entries }, tool, model)
      if (match) listed.add(modelKey(match))
    }
  }
  const rows = entries.filter(row => listed.has(modelKey(row)))
  const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  return { rows, digest }
}
