// Checks the owner's screen definitions and theme values against the catalog the web client draws from.
import { createReadStream, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

/**
 * @typedef {{kind: string, name: string, where: string, expected: string}} Missing
 *   `where` is the whole JSON pointer into the checked file, with the file's own names in it: pass it through
 *   `printable` before it is shown. `expected` says what would pass.
 */

export const CATALOG = JSON.parse(readFileSync(new URL('./hyper-catalog.json', import.meta.url), 'utf8'))
// The client reads the same limits from the catalog. The root is depth 1.
export const SCREEN = Object.freeze({ ...CATALOG.limits })

const THEME_FORMAT = 1
const MIN_CONTRAST = 4.5
const BUILT_IN = ['pair', 'home', 'lobby', 'room', 'accounts', 'settings']
const KEBAB = '[a-z0-9]+(?:-[a-z0-9]+)*'
const BINDINGS = '{"path"}, {"source", "path"} or, inside a list, {"item"}'
/**
 * Where a part is drawn. `items` holds every value {"item"} can stand for, null outside a list. `copies` is how often
 * that whole set is drawn again, by lists further out that do not decide the items.
 * @typedef {{items: any[] | null | typeof UNKNOWN, copies: number}} Scope
 */
// The list around a part could not be read, or the part is in no tree: its item values cannot be checked.
const UNKNOWN = Symbol('unknown items')
const NOWHERE = { items: UNKNOWN, copies: 0 }
const timesDrawn = ({ items, copies }) => Array.isArray(items) ? copies * items.length : copies

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value.trim() !== ''
const segment = key => `/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`
// These texts reach a terminal and the lobby.
export const printable = text => text.replace(/\p{C}/gu, ' ')
const clip = value => {
  let text = value
  if (typeof value !== 'string') {
    try { text = JSON.stringify(value) ?? String(value) }
    catch { text = Array.isArray(value) ? '[…]' : '{…}' } // Nested too deep to write.
  }
  text = printable(text)
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

function collector() {
  const missing = [], told = new Set()
  // A part used in several places is checked in each of them, and its fault is told once.
  const add = (kind, name, where, expected) => {
    const entry = { kind, name: clip(name), where, expected }
    const key = JSON.stringify(entry)
    if (!told.has(key)) missing.push(entry)
    told.add(key)
  }
  const fields = (object, known, where) => {
    for (const key of Object.keys(object)) if (!known.includes(key)) add('property', key, where + segment(key), known.length ? `one of: ${known.join(', ')}` : 'no property')
  }
  return { missing, add, fields }
}

// RFC 6901.
const isPointer = value => typeof value === 'string' && (value === '' || value[0] === '/') && !/~(?![01])/.test(value)

// Takes a valid pointer. undefined = nothing there.
function lookUp(document, pointer) {
  let value = document
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (Array.isArray(value) ? !/^(0|[1-9]\d*)$/.test(key) : !isObject(value)) return undefined
    if (!Object.hasOwn(value, key)) return undefined
    value = value[key]
  }
  return value
}

// Iterative: a small file can nest deeper than the call stack.
function checkStrings(definition, add) {
  const block = /<[\s/]*(script|style)\b/i
  const open = [[definition, '']]
  while (open.length) {
    const [value, where] = open.pop()
    if (typeof value === 'string') {
      if (block.test(value)) add('text', value, where, 'text without a script or style block')
    } else if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (block.test(key)) add('text', key, where + segment(key), 'a name without a script or style block')
        open.push([inner, where + segment(key)])
      }
    }
  }
}

// Whether the value takes more than `max` bytes as JSON without spaces. Iterative for the same reason.
function exceedsBytes(value, max) {
  const open = [value]
  let bytes = 0
  while (open.length && bytes <= max) {
    const next = open.pop()
    if (next === null || typeof next !== 'object') {
      bytes += Buffer.byteLength(JSON.stringify(next) ?? 'null')
      continue
    }
    const isList = Array.isArray(next)
    const keys = isList ? [] : Object.keys(next).filter(key => next[key] !== undefined)
    const count = isList ? next.length : keys.length
    bytes += 2 + Math.max(0, count - 1) // The brackets and the commas.
    if (bytes > max) break
    for (const key of keys) bytes += Buffer.byteLength(JSON.stringify(key)) + 1
    for (let at = 0; at < count; at++) open.push(next[isList ? at : keys[at]])
  }
  return bytes > max
}

/** @returns {{ok: boolean, missing: Missing[]}} */
export function validateDefinition(definition, catalog = CATALOG) {
  const { missing, add, fields } = collector()
  const done = () => ({ ok: missing.length === 0, missing })
  const { limits } = catalog
  if (!isObject(definition)) {
    add('format', definition, '', 'a JSON object')
    return done()
  }
  if (exceedsBytes(definition, limits.maxBytes)) {
    add('limit', 'maxBytes', '', `at most ${limits.maxBytes} bytes`)
    return done()
  }
  fields(definition, ['format', 'catalog', 'id', 'title', 'data', 'parts', 'actions'], '')
  checkStrings(definition, add)
  // An older version stays valid: the catalog only grows, and an upgrade migrates what it cannot keep.
  for (const key of ['format', 'catalog']) {
    const version = definition[key]
    if (!Number.isInteger(version) || version < 1 || version > catalog[key]) add(key, version, `/${key}`, `a version from 1 to ${catalog[key]}`)
  }
  const { id, title, data = {}, actions = {}, parts } = definition
  if (typeof id !== 'string' || !new RegExp(`^${KEBAB}$`).test(id)) add('id', id, '/id', 'a kebab-case id')
  else if (BUILT_IN.includes(id)) add('id', id, '/id', 'an id that is not a built-in screen')
  if (!isText(title)) add('value', title, '/title', 'a text')
  if (!isObject(data)) add('value', data, '/data', 'an object')
  checkActions(actions, { add, fields, limits })
  if (!Array.isArray(parts) || !parts.length) {
    add('part', 'root', '/parts', 'a list of parts, one of them with the id root')
    return done()
  }
  if (parts.length > limits.maxParts) add('limit', 'maxParts', '/parts', `at most ${limits.maxParts} parts`)
  checkTree(parts, { add, checkPart: partChecker({ catalog, data, actions, add, fields }), childrenOf: childPlaces(catalog), limits })
  return done()
}

function checkActions(actions, { add, fields, limits }) {
  if (!isObject(actions)) return add('value', actions, '/actions', 'an object')
  for (const [name, action] of Object.entries(actions)) {
    const where = `/actions${segment(name)}`
    if (!isObject(action)) { add('action', name, where, 'an object with a request text'); continue }
    fields(action, ['request'], where)
    if (!isText(action.request)) add('value', action.request, `${where}/request`, 'a request text')
    else if (action.request.length > limits.requestChars) add('limit', 'requestChars', `${where}/request`, `at most ${limits.requestChars} characters`)
  }
}

function checkTree(parts, { add, checkPart, childrenOf, limits }) {
  const byId = new Map()
  parts.forEach((part, index) => {
    const where = `/parts/${index}`
    if (!isObject(part)) add('part', part, where, 'an object with an id and a part')
    else if (!isText(part.id)) add('id', part.id, `${where}/id`, 'an id')
    else if (byId.has(part.id)) add('id', part.id, `${where}/id`, 'an id no other part has')
    else { byId.set(part.id, { part, where }); return }
    if (isObject(part)) checkPart(part, where, NOWHERE)
  })
  if (!byId.has('root')) add('part', 'root', '/parts', 'one part with the id root')

  // First the ids alone: each part once, however many places use it. `sound` keeps the places that lead on.
  const sound = new Set(), reached = new Set(), above = new Set(), parentsFirst = []
  const link = id => {
    const { part, where } = byId.get(id)
    reached.add(id)
    above.add(id)
    for (const child of childrenOf(part, where)) {
      if (!byId.has(child.id)) add('child', child.id, child.where, 'the id of a part in this definition')
      else if (above.has(child.id)) add('cycle', child.id, child.where, 'a part that does not contain this one')
      else {
        sound.add(child.where)
        if (!reached.has(child.id)) link(child.id)
      }
    }
    above.delete(id)
    parentsFirst.unshift(id)
  }
  if (byId.has('root')) link('root')
  const depths = new Map([['root', 1]])
  for (const id of parentsFirst) {
    const { part, where } = byId.get(id)
    const depth = depths.get(id)
    if (depth === limits.maxDepth + 1) add('limit', 'maxDepth', where, `at most ${limits.maxDepth} levels`)
    for (const child of childrenOf(part, where)) if (sound.has(child.where)) depths.set(child.id, Math.max(depth + 1, depths.get(child.id) ?? 0))
  }

  // Then every place a part is drawn in, with the items around it. It stops at the limit. A place that draws nothing
  // does not count towards it, so there each part is walked once.
  const walked = new Set(), idle = new Set()
  let drawn = 0
  const walk = (id, scope) => {
    const times = timesDrawn(scope)
    drawn += times
    if (drawn > limits.maxDrawn || (!times && idle.has(id))) return
    if (!times) idle.add(id)
    walked.add(id)
    const { part, where } = byId.get(id)
    for (const child of checkPart(part, where, scope)) {
      if (sound.has(child.where)) walk(child.id, child.scope)
      if (drawn > limits.maxDrawn) return
    }
  }
  if (byId.has('root')) walk('root', { items: null, copies: 1 })
  for (const [id, { part, where }] of byId) {
    if (!reached.has(id)) add('unreachable', id, where, 'a part that is reached from root')
    if (!walked.has(id)) checkPart(part, where, NOWHERE)
  }
  if (drawn > limits.maxDrawn) add('limit', 'maxDrawn', '/parts', `at most ${limits.maxDrawn} parts drawn once every list is expanded`)
}

// The places of a part that name other parts.
const childPlaces = catalog => (part, where) => {
  const rules = typeof part.part === 'string' && Object.hasOwn(catalog.parts, part.part) ? catalog.parts[part.part] : {}
  return Object.entries(rules).flatMap(([name, { type }]) => {
    if (!Object.hasOwn(part, name)) return []
    if (type === 'child') return [{ id: part[name], where: where + segment(name) }]
    return type === 'children' && Array.isArray(part[name]) ? part[name].map((id, index) => ({ id, where: `${where}${segment(name)}/${index}` })) : []
  })
}

// Returns checkPart(part, where, scope) → the children it names. A source is stood for by one row with its fields.
function partChecker({ catalog, data, actions, add, fields }) {
  const targets = catalog.linkTargets.map(target => new RegExp(`^${target.replace('<id>', KEBAB)}$`))

  // { values } = every value the binding can take, { fault } = why it cannot be read, {} = cannot be known.
  const resolve = (binding, where, items) => {
    const isItem = Object.hasOwn(binding, 'item'), isSource = Object.hasOwn(binding, 'source')
    const known = isItem ? ['item'] : isSource ? ['source', 'path'] : ['path']
    const extra = Object.keys(binding).find(key => !known.includes(key))
    if (extra !== undefined) return { fault: ['property', extra, where + segment(extra), BINDINGS] }
    const pointer = isItem ? 'item' : 'path'
    // Checked on its own: an empty list has no item that would show a wrong pointer.
    if (!isPointer(binding[pointer])) return { fault: ['path', binding[pointer], `${where}/${pointer}`, 'a JSON pointer: "" or /<name>, with ~ written as ~0 and / as ~1'] }
    if (isItem) {
      if (items === UNKNOWN) return {}
      if (!items) return { fault: ['path', binding.item, `${where}/item`, 'an item value only inside a list'] }
      const values = items.map(item => lookUp(item, binding.item))
      return values.includes(undefined) ? { fault: ['path', binding.item, `${where}/item`, 'a JSON pointer that every item of the list has'] } : { values }
    }
    if (!isSource) {
      const value = lookUp(data, binding.path)
      return value === undefined ? { fault: ['path', binding.path, `${where}/path`, 'a JSON pointer to a value in data'] } : { values: [value] }
    }
    const source = catalog.sources.find(({ name }) => name === binding.source)
    if (!source) return { fault: ['source', binding.source, `${where}/source`, `one of: ${catalog.sources.map(({ name }) => name).join(', ')}`] }
    const sample = [Object.fromEntries(source.fields.map(field => [field, '']))]
    const value = lookUp(sample, binding.path.replace(/^\/(0|[1-9]\d*)(?=\/|$)/, '/0'))
    return value === undefined
      ? { fault: ['path', binding.path, `${where}/path`, `"" for the whole list, or /<number>/<field> with a field of: ${source.fields.join(', ')}`] }
      : { values: [value] }
  }
  // The scope under a list. The items property reports its own faults.
  const listScope = (binding, scope) => {
    const { values } = isObject(binding) ? resolve(binding, '', scope.items) : {}
    if (!values?.every(Array.isArray)) return NOWHERE
    // An {"item"} list draws each outer item's own array. Any other list is drawn whole for every outer item.
    return { items: values.flat(), copies: Object.hasOwn(binding, 'item') ? scope.copies : timesDrawn(scope) }
  }

  const drawable = value => typeof value === 'string' || Number.isFinite(value)
  // Each returns the children the property names, if any.
  const CHECKS = {
    value(value, where, { scope: { items } }) {
      if (drawable(value)) return
      if (!isObject(value)) return add('value', value, where, `a text, a number, ${BINDINGS}`)
      const { values, fault } = resolve(value, where, items)
      if (fault) add(...fault)
      else if (values && !values.every(drawable)) add('value', value, where, 'a binding to a text or a number')
    },
    choice(value, where, { rule }) {
      if (!rule.values.includes(value)) add('value', value, where, `one of: ${rule.values.join(', ')}`)
    },
    children(value, where, { scope }) {
      if (!Array.isArray(value)) return add('value', value, where, 'a list of part ids')
      return value.map((id, index) => ({ id, where: `${where}/${index}`, scope }))
    },
    child: (id, where, { part, scope }) => [{ id, where, scope: listScope(part.items, scope) }],
    items(value, where, { scope: { items } }) {
      if (!isObject(value)) return add('value', value, where, BINDINGS)
      const { values, fault } = resolve(value, where, items)
      if (fault) add(...fault)
      else if (values && !values.every(Array.isArray)) add('value', value, where, 'a binding to a list')
    },
    action(value, where) {
      if (typeof value !== 'string' || !isObject(actions) || !Object.hasOwn(actions, value)) add('action', value, where, 'the name of an action in this definition')
    },
    target(value, where) {
      if (typeof value !== 'string' || !targets.some(target => target.test(value))) add('target', value, where, `one of: ${catalog.linkTargets.join(', ')}`)
    },
  }

  return function checkPart(part, where, scope) {
    if (typeof part.part !== 'string' || !Object.hasOwn(catalog.parts, part.part)) {
      add('part', part.part, `${where}/part`, `one of: ${Object.keys(catalog.parts).join(', ')}`)
      return []
    }
    const rules = catalog.parts[part.part]
    fields(part, ['id', 'part', ...Object.keys(rules)], where)
    return Object.entries(rules).flatMap(([name, rule]) => {
      const at = where + segment(name)
      if (Object.hasOwn(part, name)) {
        return CHECKS[rule.type](part[name], at, { rule, part, scope }) ?? []
      }
      if (rule.required) add('property', name, at, `${part.part} needs ${name}`)
      return []
    })
  }
}

// The grammar of the catalog's colour tokens → [r, g, b, alpha], or null.
function parseColor(value) {
  if (typeof value !== 'string') return null
  const hex = value.match(/^#(?:([\da-f]{3})|([\da-f]{6})([\da-f]{2})?)$/i)
  if (hex) {
    const digits = hex[1] ? hex[1].replace(/./g, '$&$&') : hex[2]
    return [...[0, 2, 4].map(at => parseInt(digits.slice(at, at + 2), 16)), hex[3] ? parseInt(hex[3], 16) / 255 : 1]
  }
  // CSS tokens: a number may have a sign and an exponent, and only two bare numbers need a space between them.
  const tokens = value.match(/^rgb\(([^]*)\)$/i)?.[1].match(/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?%?|[^ \t\n\r\f]/gi) ?? []
  const [slash] = tokens.splice(3, 1)
  if (slash !== '/' || tokens.length !== 4) return null
  const full = [255, 255, 255, 1] // What 100% stands for.
  const color = tokens.map((token, at) => token.endsWith('%') ? Number(token.slice(0, -1) || NaN) * full[at] / 100 : Number(token))
  return color.every((channel, at) => channel >= 0 && channel <= full[at]) ? color : null
}

// CSS compares family names without regard to case, and takes any run of spaces in an unquoted one as a single space.
const isTypeface = (value, families) => typeof value === 'string' && value.split(',').every(name => {
  const [, double, single, plain] = name.match(/^[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^"']*?))[ \t\n\r\f]*$/) ?? []
  const family = (double ?? single ?? plain?.replace(/[ \t\n\r\f]+/g, ' '))?.toLowerCase()
  return families.some(known => known.toLowerCase() === family)
})

const over = ([r, g, b, alpha], under) => [r, g, b].map((channel, at) => channel * alpha + under[at] * (1 - alpha))
// WCAG 2 relative luminance.
const luminance = color => {
  const [r, g, b] = color.map(channel => channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Every ground the client can show, as { top, color }: hyper/src nests its surfaces like this, and each see-through one
// lets the ones below it through. Black lies under the page, because the client is dark. `only` names the one text that
// is drawn on a ground, where not every text is.
function grounds(colors) {
  const lay = (top, under) => ({ top, color: over(colors[top], under.color) })
  const onTop = under => ['color-canvas', 'color-panel', 'color-raised'].map(top => lay(top, under))
  // Up to two more: a message or the input bar, then a chip, a code block or a field.
  const filled = ground => [ground, ...onTop(ground), ...onTop(ground).flatMap(onTop)]
  const page = lay('color-canvas', { color: [0, 0, 0] })
  const shell = lay('color-panel', page)
  const conversation = lay('color-panel', shell)
  const screens = [shell, conversation].flatMap(filled)
  // An attached image can have any colour. The greys reach every brightness.
  const images = Array.from({ length: 256 }, (_, grey) => ({ color: [grey, grey, grey] }))
  // The button that removes it lies on it with 80% of the canvas (hyper/src/theme.css).
  const [r, g, b, alpha] = colors['color-canvas']
  const removers = images.map(({ color }) => ({ top: 'color-canvas', color: over([r, g, b, alpha * 0.8], color), only: 'color-ink' }))
  // A sheet covers a screen, with the images on it, with the scrim and lies on it.
  const sheets = [...screens, ...images].map(screen => lay('color-panel', lay('color-scrim', screen))).flatMap(filled)
  const all = [page, ...screens, ...sheets]
  // The emphasized button and the signed-in mark are filled, wherever they are.
  return [...all, ...['color-accent', 'color-positive'].flatMap(fill => all.map(ground => lay(fill, ground))), ...removers]
}

function contrastWarnings(values, catalog) {
  const colors = Object.fromEntries(catalog.themeTokens.filter(({ type }) => type === 'color')
    .map(token => [token.name, parseColor(Object.hasOwn(values, token.name) ? values[token.name] : token.default)]))
  const all = grounds(colors)
  const contrastOn = (text, ground) => {
    const [low, high] = [luminance(ground), luminance(over(text, ground))].sort((a, b) => a - b)
    return (high + 0.05) / (low + 0.05)
  }
  return catalog.contrast.flatMap(({ text, on }) => text.flatMap(name => on.map(surface => ({
    text: name,
    surface,
    contrast: Math.min(...all.filter(({ top, only = name }) => top === surface && only === name).map(({ color }) => contrastOn(colors[name], color))), // The worst place decides.
  })))).filter(({ contrast }) => contrast < MIN_CONTRAST)
}

// The value goes into the stylesheet as written, so only a bare number with the token's unit passes.
function isSize(value, { unit = '', min, max }) {
  if (typeof value !== 'string' || !new RegExp(`^\\d+(\\.\\d+)?${unit}$`).test(value)) return false
  const number = Number.parseFloat(value)
  return number >= min && number <= max
}

/**
 * `values` maps a token name without `--` to its value. The client's defaults stand for the tokens it leaves out.
 * @returns {{ok: boolean, errors: Missing[], warnings: {text: string, surface: string, contrast: number}[]}}
 */
export function validateTheme(values, catalog = CATALOG) {
  const { missing: errors, add } = collector()
  if (!isObject(values)) add('value', values, '/values', 'an object of token values')
  else for (const [name, value] of Object.entries(values)) {
    const where = `/values${segment(name)}`
    const token = catalog.themeTokens.find(entry => entry.name === name)
    if (!token) add('token', name, where, `one of: ${catalog.themeTokens.map(entry => entry.name).join(', ')}`)
    else if (token.type === 'color' && !parseColor(value)) add('value', value, where, 'a colour: #rgb, #rrggbb, #rrggbbaa or rgb(r g b / a)')
    else if (token.type === 'typeface' && !isTypeface(value, catalog.typefaces)) add('value', value, where, `a comma list of: ${catalog.typefaces.join(', ')}`)
    else if (token.type === 'size' && !isSize(value, token)) add('value', value, where, `text from "${token.min}${token.unit}" to "${token.max}${token.unit}": a decimal number and ${token.unit}, nothing else`)
    else if (token.type === 'ratio' && !isSize(value, token)) add('value', value, where, `text from "${token.min}" to "${token.max}": a decimal number with no unit`)
  }
  return { ok: errors.length === 0, errors, warnings: errors.length ? [] : contrastWarnings(values, catalog) }
}

// The owner's theme.json: { "format": 1, "values": { "<token>": "<value>" } }.
function validateThemeFile(document) {
  const { missing, add, fields } = collector()
  fields(document, ['format', 'values'], '')
  if (document.format !== THEME_FORMAT) add('format', document.format, '/format', `the version ${THEME_FORMAT}`)
  const { errors, warnings } = validateTheme(document.values)
  return { missing: [...missing, ...errors], warnings }
}

/**
 * Parses the bytes of a theme or definition file. The limit is on the bytes as stored, spaces included,
 * so whoever reads such a file goes through here.
 * @param {Buffer} bytes
 * @returns {{document: any, missing?: undefined} | {document?: undefined, missing: Missing[]}}
 */
export function parseScreenFile(bytes) {
  const { missing, add } = collector()
  if (bytes.length > SCREEN.maxBytes) add('limit', 'maxBytes', '', `at most ${SCREEN.maxBytes} bytes`)
  else {
    try { return { document: JSON.parse(bytes.toString('utf8')) } }
    catch { add('file', 'JSON', '', 'valid JSON') }
  }
  return { missing }
}

// A file with `values` may be a definition that has them by mistake, and a theme may have a definition's field by
// mistake. It is read as the one that needs fewer of its top-level fields added or removed.
function isThemeFile(document) {
  if (!isObject(document) || !Object.hasOwn(document, 'values')) return false
  const count = keys => keys.filter(key => Object.hasOwn(document, key)).length
  const required = ['catalog', 'id', 'title', 'parts']
  const asTheme = count([...required, 'data', 'actions'])
  const asDefinition = 1 + required.length - count(required)
  return asTheme < asDefinition
}

async function checkFile(file) {
  const chunks = []
  // `end` is inclusive: one byte over the limit is enough to refuse.
  try { for await (const chunk of createReadStream(file, { end: SCREEN.maxBytes })) chunks.push(chunk) }
  catch (error) {
    if (!error.code) throw error
    return { missing: [{ kind: 'file', name: error.code, where: '', expected: 'a file that can be read' }] }
  }
  const { document, missing } = parseScreenFile(Buffer.concat(chunks))
  if (missing) return { missing }
  return isThemeFile(document) ? validateThemeFile(document) : validateDefinition(document)
}

// The administrator's commands for the list of additions. They work on the working tree, which prod does not read.
const ADDITIONS_STEPS = {
  list: { usage: 'list [--json]', options: { json: { type: 'boolean' } } },
  note: { usage: 'note --name <name> --purpose <text> --file <path>...', options: { name: { type: 'string' }, purpose: { type: 'string' }, file: { type: 'string', multiple: true } } },
  remove: { usage: 'remove <name>', options: {} },
}

async function additionsCLI(step, args, stdout, t) {
  const { usage, options } = ADDITIONS_STEPS[step]
  const use = () => new SkillPackageError(t(`Use: gusta hyper screens ${usage}`, `사용법: gusta hyper screens ${usage}`))
  let values, positionals
  try { ({ values, positionals } = parseArgs({ args, options, allowPositionals: true })) }
  catch (error) { throw new SkillPackageError(printable(error.message)) }
  if (step === 'list' && positionals.length) throw use()
  // Paths after the first one of --file arrive as positionals.
  if (step === 'note' && !(values.name && values.purpose && values.file)) throw use()
  if (step === 'remove' && positionals.length !== 1) throw use()
  // Imported here: the owner module imports this one.
  const { openOwner } = await import('./hyper-owner.mjs')
  try {
    const owner = await openOwner()
    if (step === 'note') {
      await owner.noteAddition({ name: values.name, purpose: values.purpose, files: [...values.file, ...positionals] })
      return
    }
    const { additions } = await owner.read('tree')
    if (step === 'list') {
      stdout.write(values.json ? `${JSON.stringify({ additions })}\n` : additions.map(item => `${printable(item.name)}: ${printable(item.purpose)}${item.off ? ' (off)' : ''}\n`).join(''))
      return
    }
    const [name] = positionals
    if (!additions.some(item => item.name === name)) throw new Error(`Addition not found: ${name}`)
    const { kept } = await owner.removeAddition(name)
    if (kept.length) stdout.write(`Kept shared files: ${kept.map(printable).join(', ')}\n`)
  } catch (error) { throw new SkillPackageError(printable(error.message)) }
}

export async function screensCLI(_command, [step, ...args], { stdout = process.stdout } = {}) {
  const t = translator(await readUiLanguage())
  if (Object.hasOwn(ADDITIONS_STEPS, step ?? '')) return additionsCLI(step, args, stdout, t)
  let files = []
  try { files = parseArgs({ args, options: {}, allowPositionals: true }).positionals }
  catch (error) { throw new SkillPackageError(printable(error.message)) }
  if (step !== 'check' || !files.length) throw new SkillPackageError(t('Use: gusta hyper screens check <file>...', '사용법: gusta hyper screens check <file>...'))
  for (const file of files) {
    const { missing, warnings = [] } = await checkFile(file)
    // An agent reads these lines, so they keep one language.
    stdout.write([
      `${missing.length ? 'refused' : 'ok'}  ${printable(file)}`,
      ...missing.map(({ kind, name, where, expected }) => `  - ${kind} "${name}"${where && ` at ${printable(where)}`}: expected ${expected}`),
      ...warnings.map(({ text, surface, contrast }) => `  - warning: ${text} on ${surface} has a contrast of ${(Math.floor(contrast * 100) / 100).toFixed(2)}:1, below ${MIN_CONTRAST}:1`),
    ].join('\n') + '\n')
    if (missing.length) process.exitCode = 1
  }
}
