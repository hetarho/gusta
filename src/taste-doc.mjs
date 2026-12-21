import { createHash } from 'node:crypto'
import { metadata } from './frontmatter.mjs'
import { SkillPackageError } from './errors.mjs'

export const limits = { confirmed: 8, tentative: 4, global: 16, recent: 12 }
export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const keyPattern = /^(tech|product|design)\/[a-z][a-z0-9-]{0,39}$/
export const fail = message => { throw new SkillPackageError(message) }
export const vague = value => !value || /^(?:그냥(?:요|이요|이에요|입니다)?|몰라(?:요)?|모르겠(?:다|어요)|글쎄(?:요)?|just because|no reason|not sure|idk|dunno|skip|-)\s*[.!?…]*$/iu.test(value.trim())
export function field(value, max = 140) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[|\x00-\x1f\x7f\u2028\u2029]/u.test(value)) {
    fail('Use a single short line without pipes (maximum ' + max + ' characters).')
  }
  return value.trim()
}
const prefix = kind => ['---', 'gusta-kind: ' + kind, '---', '# ' + kind.toUpperCase(), '']
const section = (title, rows) => ['## ' + title, ...rows.map(fields => '- ' + fields.join(' | ')), '']
export const renderTaste = ({ confirmed, tentative = [] }, global = false) => [
  ...prefix('taste'),
  ...section('confirmed', confirmed.map(item => global ? [item.key, item.principle] : [item.key, item.principle, item.why, item.source])),
  ...global ? [] : section('tentative', tentative.map(item => [item.key, item.principle, item.why, item.source])),
].join('\n')
export const renderChoices = rows => [...prefix('choices'), ...section('recent', rows.map(item =>
  [item.id, item.area, item.choice, item.why || '-']))].join('\n')

// These are small CLI-owned ledgers. Refuse edits on any unfamiliar line instead
// of silently deleting prose, custom fields or a malformed record on rewrite.
function parse(text, kind, groups) {
  const result = Object.fromEntries(groups.map(name => [name, []]))
  if (text === null) return result
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  const invalid = () => fail('Check ' + kind.toUpperCase() + '.md structure before editing.')
  if (metadata(text, kind).errors.length || !prefix(kind).slice(0, 4).every(line => lines.shift() === line)) invalid()
  const seen = new Set()
  let current, n = 0
  for (const line of lines) {
    if (!line.trim()) continue
    if (n < groups.length && line === '## ' + groups[n]) { current = groups[n++]; continue }
    if (!current || !line.startsWith('- ')) invalid()
    const fields = line.slice(2).split(' | ')
    if (seen.has(fields[0])) invalid()
    seen.add(fields[0])
    result[current].push(fields)
  }
  if (n !== groups.length) invalid()
  return result
}

export function parseTaste(text, global = false) {
  const groups = parse(text, 'taste', global ? ['confirmed'] : ['confirmed', 'tentative'])
  for (const [level, rows] of Object.entries(groups)) {
    if (rows.length > limits[global ? 'global' : level]) fail('Consolidate ' + level + ' preferences.')
    groups[level] = rows.map(fields => {
      const [key, principle, why, source] = fields
      if (fields.length !== (global ? 2 : 4) || !keyPattern.test(key) || (!global && !/^[a-f0-9]{12}$/.test(source))) fail('Invalid TASTE entry.')
      if (!global && vague(why)) fail('A preference needs a reason.')
      return { key, principle: field(principle), ...global ? {} : { why: field(why), source } }
    })
  }
  return groups
}

export function parseChoices(text) {
  const { recent } = parse(text, 'choices', ['recent'])
  if (recent.length > limits.recent) fail('Too many recent choices.')
  return recent.map(fields => {
    const [id, area, choice, why] = fields
    if (fields.length !== 4 || !/^[a-f0-9]{12}$/.test(id) || !['tech', 'design', 'product'].includes(area)) fail('Invalid CHOICES entry.')
    return { id, area, choice: field(choice, 160), why: why === '-' ? '' : field(why) }
  })
}
