import { SkillPackageError } from './errors.mjs'

// Parse only our flat YAML keys. Keep other authors' fields, comments and body byte-for-byte.
const fields = /^gusta-(kind|registered|parent|first):[ \t]*(.*?)[ \t]*(?:[ \t]+#.*)?\r?$/gm
const header = /^(\uFEFF?)---\r?\n([\s\S]*?)^---[ \t]*\r?(?:\n|$)/m
export function metadata(text, kind) {
  const match = /^\uFEFF?---\r?\n/.test(text) ? text.match(header) : null
  const present = match?.index === 0
  const body = present ? match[2] : ''
  const errors = []
  if (!present && /^\uFEFF?---\r?\n/.test(text)) errors.push('Unclosed frontmatter')
  const values = {}
  for (const [, key, raw] of body.matchAll(fields)) {
    if (Object.hasOwn(values, key)) errors.push('Duplicate gusta-' + key)
    values[key] = raw.trim()
  }
  if (values.kind !== undefined && values.kind !== kind) errors.push('Expected gusta-kind: ' + kind)
  if (values.registered !== undefined && (kind !== 'state' || !/^(true|false)$/.test(values.registered))) errors.push('Invalid gusta-registered')
  const parent = values.parent === 'none' ? null : values.parent ?? null
  if (values.parent !== undefined && (kind !== 'ssot' || (parent !== null && !/^[A-Z]{2,6}$/.test(parent)))) errors.push('Invalid gusta-parent')
  let first = []
  if (values.first !== undefined) {
    if (kind !== 'ssot' || !/^\[\s*(?:[1-9]\d*(?:\s*,\s*[1-9]\d*)*)?\s*\]$/.test(values.first)) errors.push('Invalid gusta-first')
    else {
      first = values.first.match(/\d+/g) ?? []
      if (new Set(first).size !== first.length) errors.push('Duplicate decision in gusta-first')
    }
  }
  return { values, parent, first, errors, body, present }
}

export function withMetadata(text, kind, registered) {
  const { values, errors, body, present } = metadata(text, kind)
  if (errors.length) throw new SkillPackageError(errors.join(', '))
  const defaults = { kind }
  if (kind === 'state') defaults.registered = String(registered ?? values.registered ?? false)
  if (kind === 'ssot') Object.assign(defaults, { parent: 'none', first: '[]' })
  const eol = /^[^\n]*\r\n/.test(text) ? '\r\n' : '\n'
  let next = body
  if (registered !== undefined) next = next.replace(/^(gusta-registered:[ \t]*)(?:true|false)/m, '$1' + registered)
  for (const [key, value] of Object.entries(defaults)) {
    if (!Object.hasOwn(values, key)) next += 'gusta-' + key + ': ' + value + eol
  }
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  if (!present) return bom + '---' + eol + next + '---' + eol + text.slice(bom.length)
  return text.slice(0, bom.length + 3 + eol.length) + next + text.slice(bom.length + 3 + eol.length + body.length)
}

// The chain is bounded even when reading a broken document before lint has run.
export function ancestors(id, parents) {
  const chain = []
  for (let current = id; current; current = parents.get(current)) {
    if (chain.includes(current)) throw new SkillPackageError('gusta-parent cycle: ' + [...chain, current].join(' → '))
    if (!parents.has(current)) throw new SkillPackageError('Missing gusta-parent: ' + current)
    chain.unshift(current)
  }
  return chain
}
