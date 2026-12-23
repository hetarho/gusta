import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openOwner } from '../src/hyper-owner.mjs'
import { CATALOG, SCREEN, validateDefinition, validateTheme } from '../src/hyper-screens.mjs'

const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

// Uses every catalog part and every kind of value.
const screen = () => ({
  format: 1,
  catalog: 1,
  id: 'my-day',
  title: 'My day',
  data: { title: 'Today', groups: [{ name: 'Home', tasks: ['water', 'cook'] }, { name: 'Work', tasks: [] }], 'a/b': 3 },
  parts: [
    { id: 'root', part: 'column', children: ['head', 'line', 'rooms', 'groups', 'bar'] },
    { id: 'head', part: 'heading', text: { path: '/title' } },
    { id: 'line', part: 'divider' },
    { id: 'rooms', part: 'list', items: { source: 'rooms', path: '' }, child: 'room' },
    { id: 'room', part: 'card', children: ['room-name', 'room-state'] },
    { id: 'room-name', part: 'text', text: { item: '/name' }, tone: 'muted' },
    { id: 'room-state', part: 'badge', text: { item: '/state' }, tone: 'accent' },
    { id: 'groups', part: 'list', items: { path: '/groups' }, child: 'tasks' },
    { id: 'tasks', part: 'list', items: { item: '/tasks' }, child: 'task' },
    { id: 'task', part: 'text', text: { item: '' } },
    { id: 'bar', part: 'row', children: ['first', 'count', 'ask', 'open'] },
    { id: 'first', part: 'text', text: { source: 'rooms', path: '/3/status' } },
    { id: 'count', part: 'text', text: { path: '/a~1b' } },
    { id: 'ask', part: 'button', label: 'Plan', action: 'plan' },
    { id: 'open', part: 'link', label: 'Room', target: 'room:0a1b2c3d4e5f' },
  ],
  actions: { plan: { request: 'Plan my day' } },
})
const changed = change => { const definition = screen(); change(definition, id => definition.parts.find(part => part.id === id)); return definition }
const found = change => validateDefinition(changed(change)).missing.map(({ kind, name, where }) => [kind, name, where])
const refuses = (cases) => { for (const [change, ...expected] of cases) assert.deepEqual(found(change), expected, String(change)) }

test('a definition made of catalog parts, sources and actions passes', () => {
  assert.deepEqual(validateDefinition(screen()), { ok: true, missing: [] })
  assert.deepEqual(new Set(screen().parts.map(({ part }) => part)), new Set(Object.keys(CATALOG.parts)))
  for (const target of ['lobby', 'accounts', 'settings', 'screen:my-week']) assert.deepEqual(found((_, part) => { part('open').target = target }), [])
})

test('what the catalog lacks is named with its place', () => {
  refuses([
    [(_, part) => { part('line').part = 'chart' }, ['part', 'chart', '/parts/2/part']],
    [(_, part) => { part('line').part = 'constructor' }, ['part', 'constructor', '/parts/2/part']],
    [(_, part) => { part('line').color = 'red' }, ['property', 'color', '/parts/2/color']],
    [(_, part) => { delete part('ask').label }, ['property', 'label', '/parts/13/label']],
    [(_, part) => { part('room-name').tone = 'loud' }, ['value', 'loud', '/parts/5/tone']],
    [(_, part) => { part('rooms').items.source = 'mail' }, ['source', 'mail', '/parts/3/items/source']],
    [(_, part) => { part('room-name').text.item = '/secret' }, ['path', '/secret', '/parts/5/text/item']],
    [(_, part) => { part('first').text.path = '/3/secret' }, ['path', '/3/secret', '/parts/11/text/path']],
    [(_, part) => { part('head').text = { path: '/groups/length' } }, ['path', '/groups/length', '/parts/1/text/path']],
    [(_, part) => { part('head').text = { path: '/groups' } }, ['value', '{"path":"/groups"}', '/parts/1/text']],
    [(_, part) => { part('head').text = { item: '/name' } }, ['path', '/name', '/parts/1/text/item']],
    [(_, part) => { part('groups').items = { path: '/title' } }, ['value', '{"path":"/title"}', '/parts/7/items']],
    [(_, part) => { part('ask').action = 'toString' }, ['action', 'toString', '/parts/13/action']],
    [definition => { definition.format = 2 }, ['format', '2', '/format']],
    [definition => { definition.catalog = 2 }, ['catalog', '2', '/catalog']],
    [definition => { delete definition.format }, ['format', 'undefined', '/format']],
    [definition => { definition.title = '' }, ['value', '', '/title']],
    [definition => { definition.id = 'My Day' }, ['id', 'My Day', '/id']],
  ])
  for (const id of ['pair', 'home', 'lobby', 'room', 'accounts', 'settings']) assert.deepEqual(found(definition => { definition.id = id }), [['id', id, '/id']])
  for (const value of [null, [], 'text', 1]) assert.equal(validateDefinition(value).ok, false)
})

test('the parts drawn are counted with every list expanded', () => {
  // `lists` are nested, each around the next, and the innermost draws one text.
  const nested = (data, ...lists) => definition => {
    definition.data = data
    definition.parts = [
      ...lists.map((items, at) => ({ id: at ? `l${at}` : 'root', part: 'list', items, child: `l${at + 1}` })),
      { id: `l${lists.length}`, part: 'text', text: 'x' },
    ]
  }
  const over = ['limit', 'maxDrawn', '/parts']
  const all = { path: '/all' }, rows = { path: '/rows' }, own = { item: '' }
  const many = length => ({ all: Array(length).fill(0) })
  refuses([
    // The list itself is one part.
    [nested(many(SCREEN.maxDrawn - 1), all)],
    [nested(many(SCREEN.maxDrawn), all), over],
    // 1 + 44 + 44 * 44 = 1981 and 1 + 45 + 45 * 45 = 2071.
    [nested(many(44), all, all)],
    [nested(many(45), all, all), over],
    [nested(many(200), ...Array(8).fill(all)), over],
    // Each row draws its own array: 1 + 2 + 1996 = 1999, not 2 * 1996.
    [nested({ rows: [Array(1995).fill(0), [0]] }, rows, own)],
    [nested({ rows: [Array(1997).fill(0), [0]] }, rows, own), over],
    // Three times the same rows: 1 + 3 + 3 * 2 + 3 * 700 = 2110.
    [nested({ all: [0, 0, 0], rows: [Array(699).fill(0), [0]] }, all, rows, own), over],
    // Nothing is drawn inside an empty list, and a source counts as one row.
    [nested({ all: [], rows: Array(5000).fill(0) }, all, rows)],
    [nested(many(1997), { source: 'rooms', path: '' }, all)],
  ])
})

test('a part may be used in several places and counts in each', () => {
  // Each level draws the next one `width` times.
  const fan = (width, levels, first = {}) => definition => {
    definition.data = { none: [] }
    definition.parts = Array.from({ length: levels + 1 }, (_, at) => ({ id: at ? `p${at}` : 'root', part: 'column', children: at < levels ? Array(width).fill(`p${at + 1}`) : [] }))
    Object.assign(definition.parts[0], first)
  }
  refuses([
    // 1 + 44 + 44 * 44 = 1981 and 1 + 45 + 45 * 45 = 2071.
    [fan(44, 2)],
    [fan(45, 2), ['limit', 'maxDrawn', '/parts']],
    [fan(100, 11), ['limit', 'maxDrawn', '/parts']],
    // Nothing is drawn here, and the check still ends.
    [definition => { fan(100, 10)(definition); definition.parts[0] = { id: 'root', part: 'list', items: { path: '/none' }, child: 'p1' } }],
    // A fault is told once, also when only one of the places has it.
    [(_, part) => { part('line').color = 'red'; part('bar').children.push('line') }, ['property', 'color', '/parts/2/color']],
    [(_, part) => { part('bar').children.push('room-name') }, ['path', '/name', '/parts/5/text/item']],
  ])
})

test('a pointer is checked even when the list it reads is empty', () => {
  const empty = pointer => (definition, part) => { definition.data.groups = []; part('task').text = { item: pointer } }
  refuses([
    [empty('/name')],
    [empty(42), ['path', '42', '/parts/9/text/item']],
    [empty('bad'), ['path', 'bad', '/parts/9/text/item']],
    [empty('/a~2b'), ['path', '/a~2b', '/parts/9/text/item']],
    [empty('/a~'), ['path', '/a~', '/parts/9/text/item']],
    [(definition, part) => { definition.data['a~b'] = 'x'; part('head').text = { path: '/a~b' } }, ['path', '/a~b', '/parts/1/text/path']],
    [(definition, part) => { definition.data['a~b'] = 'x'; part('head').text = { path: '/a~0b' } }],
    [(_, part) => { part('first').text.path = 3 }, ['path', '3', '/parts/11/text/path']],
  ])
})

test('a definition carries no code and no address', () => {
  refuses([
    [(_, part) => { part('ask').onClick = 'run()' }, ['property', 'onClick', '/parts/13/onClick']],
    [(_, part) => { part('head').text.url = 'https://example.com' }, ['property', 'url', '/parts/1/text/url']],
    [definition => { definition.script = 'run()' }, ['property', 'script', '/script']],
    [definition => { definition.actions.plan.route = '/api/rooms' }, ['property', 'route', '/actions/plan/route']],
    [definition => { definition.actions.plan.request = { path: '/title' } }, ['value', '{"path":"/title"}', '/actions/plan/request']],
    [(_, part) => { part('open').target = 'https://example.com' }, ['target', 'https://example.com', '/parts/14/target']],
    [(_, part) => { part('open').target = 'room:../settings' }, ['target', 'room:../settings', '/parts/14/target']],
    [(_, part) => { part('open').target = { path: '/title' } }, ['target', '{"path":"/title"}', '/parts/14/target']],
    [(_, part) => { part('open').label = '<script>run()</script>' }, ['text', '<script>run()</script>', '/parts/14/label']],
    [definition => { definition.data.groups[0].tasks[0] = 'a < STYLE >b' }, ['text', 'a < STYLE >b', '/data/groups/0/tasks/0']],
  ])
})

test('each fault keeps its whole place', () => {
  const names = ['a', 'b'].map(end => 'x'.repeat(200) + end)
  assert.deepEqual(found(definition => { for (const name of names) definition.actions[name] = { request: 'Go', route: '/api' } }), names.map(name => ['property', 'route', `/actions/${name}/route`]))
})

test('two long names with a script block are told apart by their place', () => {
  const names = ['a', 'b'].map(end => `<script>${'x'.repeat(130)}${end}`)
  const places = found(definition => { for (const name of names) definition.data[name] = 1 }).map(([kind, , where]) => [kind, where])
  assert.deepEqual(places.sort(), names.map(name => ['text', `/data/${name}`]))
})

test('the size of deeply nested data is measured, not guessed', () => {
  const nested = depth => JSON.parse('{"a":'.repeat(depth) + '1' + '}'.repeat(depth))
  const deep = extra => ({ format: 1, catalog: 1, id: 'deep', title: 'é"', data: { deep: nested(5000), pad: 'x'.repeat(extra) }, parts: [{ id: 'root', part: 'divider' }] })
  assert.deepEqual(validateDefinition(deep(0)), { ok: true, missing: [] })
  // 6 bytes a level and the 1, in place of the 0 that stands for them.
  const room = SCREEN.maxBytes - Buffer.byteLength(JSON.stringify({ ...deep(0), data: { deep: 0, pad: '' } })) - 5000 * 6
  assert.equal(validateDefinition(deep(room)).ok, true)
  assert.deepEqual(validateDefinition(deep(room + 1)).missing.map(({ name }) => name), ['maxBytes'])
})

test('the parts form one tree within the limits', () => {
  const chain = length => Array.from({ length }, (_, at) => ({ id: at ? `p${at}` : 'root', part: 'column', children: at < length - 1 ? [`p${at + 1}`] : [] }))
  const wide = length => [{ id: 'root', part: 'column', children: Array.from({ length: length - 1 }, (_, at) => `p${at}`) }, ...Array.from({ length: length - 1 }, (_, at) => ({ id: `p${at}`, part: 'divider' }))]
  refuses([
    [(_, part) => { part('root').id = 'top' }, ['part', 'root', '/parts'], ...screen().parts.map(({ id }, at) => ['unreachable', id === 'root' ? 'top' : id, `/parts/${at}`])],
    [definition => { definition.parts.push({ id: 'line', part: 'divider' }) }, ['id', 'line', '/parts/15/id']],
    [(_, part) => { part('bar').children.push('gone') }, ['child', 'gone', '/parts/10/children/4']],
    [(_, part) => { part('bar').children.push('root') }, ['cycle', 'root', '/parts/10/children/4']],
    [(_, part) => { part('bar').children.push('line') }],
    // The deepest place counts, whichever comes first.
    [definition => { definition.parts = [...chain(SCREEN.maxDepth), { id: 'end', part: 'divider' }]; definition.parts[0].children.unshift('end'); definition.parts[SCREEN.maxDepth - 1].children = ['end'] }, ['limit', 'maxDepth', `/parts/${SCREEN.maxDepth}`]],
    [definition => { definition.parts.push({ id: 'alone', part: 'divider' }) }, ['unreachable', 'alone', '/parts/15']],
    [definition => { definition.parts = [] }, ['part', 'root', '/parts']],
    [definition => { definition.parts = chain(SCREEN.maxDepth) }],
    [definition => { definition.parts = chain(SCREEN.maxDepth + 1) }, ['limit', 'maxDepth', `/parts/${SCREEN.maxDepth}`]],
    [definition => { definition.parts = wide(SCREEN.maxParts) }],
    [definition => { definition.parts = wide(SCREEN.maxParts + 1) }, ['limit', 'maxParts', '/parts']],
    [definition => { definition.actions.plan.request = 'x'.repeat(SCREEN.requestChars) }],
    [definition => { definition.actions.plan.request = 'x'.repeat(SCREEN.requestChars + 1) }, ['limit', 'requestChars', '/actions/plan/request']],
    [definition => { definition.data.groups = Array(201).fill({ tasks: [] }) }],
    [definition => { definition.data.long = 'x'.repeat(SCREEN.maxBytes) }, ['limit', 'maxBytes', '']],
  ])
  assert.deepEqual(SCREEN, { maxParts: 200, maxBytes: 65536, maxDepth: 12, requestChars: 1000, maxDrawn: 2000 })
  // Deeper than the call stack.
  assert.equal(validateDefinition({ ...screen(), data: JSON.parse('['.repeat(30000) + ']'.repeat(30000)) }).ok, false)
})

test('the catalog holds the tokens, defaults and typefaces of the client\'s theme file', async () => {
  const theme = await readFile(new URL('../hyper/src/theme.css', import.meta.url), 'utf8')
  const block = theme.match(/@theme \{([^}]*)\}/)[1]
  const tokens = [...block.matchAll(/--((?:color|font|text|leading|size|space)-[\w-]+|spacing):\s*([^;]+);/g)].map(([, name, value]) => [name, value])
  assert.ok(tokens.length)
  // The contrast check knows this one see-through surface besides the tokens.
  assert.deepEqual(theme.match(/\bbg-[\w-]+\/\d+/g), ['bg-canvas/80'])
  assert.deepEqual(CATALOG.themeTokens.map(token => [token.name, token.default]), tokens)
  assert.deepEqual(validateTheme(Object.fromEntries(tokens)), { ok: true, errors: [], warnings: [] })
  // A rem token runs from 0.75 to 1.5 times its default and `spacing` to 1.25 times. Text stays at 0.75rem or more
  // and a touch target at 1.5rem or more.
  for (const { name, type, unit, default: fallback, min, max } of CATALOG.themeTokens) {
    if (name.startsWith('color-') || name.startsWith('font-')) continue
    if (name.startsWith('leading-')) { assert.deepEqual([type, unit, min, max], ['ratio', undefined, 1.2, 2], name); continue }
    const size = Number.parseFloat(fallback)
    const floor = name.startsWith('text-') ? 0.75 : name === 'size-target' ? 1.5 : 0
    assert.deepEqual([type, unit, min, max], ['size', 'rem', Math.max(size * 0.75, floor), size * (name === 'spacing' ? 1.25 : 1.5)], name)
  }
})

test('a size value is a number in the token\'s unit within its range', () => {
  for (const { name, type, unit = '', min, max } of CATALOG.themeTokens.filter(token => token.type === 'size' || token.type === 'ratio')) {
    for (const value of [`${min}${unit}`, `${max}${unit}`]) assert.equal(validateTheme({ [name]: value }).ok, true, `${name}: ${value}`)
    const other = type === 'ratio' ? `${min}rem` : `${min}px`
    const bare = type === 'ratio' ? `${min}%` : `${min}`
    for (const value of [other, bare, `${min - 0.001}${unit}`, `${max + 0.001}${unit}`, `-${min}${unit}`, `+${min}${unit}`, `${min}e0${unit}`, ` ${min}${unit}`, `${min}${unit}\n`, `${min}${unit};`, `calc(${min}${unit})`, 'var(--spacing)', `large${unit}`, '', min, null]) {
      const { ok, errors } = validateTheme({ [name]: value })
      assert.equal(ok, false, `${name}: ${value}`)
      assert.deepEqual(errors.map(error => [error.kind, error.where]), [['value', `/values/${name}`]])
      assert.ok(errors[0].expected.startsWith(`text from "${min}${unit}" to "${max}${unit}"`), errors[0].expected)
    }
  }
  assert.equal(validateTheme({ 'text-body': '1rem', 'leading-body': '1.4' }).ok, true)
  // Colours are judged as before beside a size value.
  assert.deepEqual(validateTheme({ 'color-ink': '#444', 'text-body': '1rem' }).warnings, validateTheme({ 'color-ink': '#444' }).warnings)
})

test('theme values are the client\'s tokens with a colour or a known typeface stack', () => {
  assert.deepEqual(validateTheme({}), { ok: true, errors: [], warnings: [] })
  for (const color of ['#000', '#0a0B0c', '#0a0b0cff', 'rgb(1 2 3 / 1)', 'rgb(1 2 3 / .5)', 'rgb(12.5 50 100 / 0.5)', 'rgb(255.0 .5 0 / 1.0)', 'rgb(100% 0% 0% / 50%)', 'RGB(255 0 0 / 0.5)', 'rgb(+255 +0 -0 / +1)', 'rgb(\t255\t0\n0\t/\t1 )', 'rgb(2.55e2 1E1% 0/1e-1)', 'rgb(+1+2+3/1)', '#ABCDEF']) assert.equal(validateTheme({ 'color-canvas': color }).ok, true, color)
  for (const color of ['#0000', '#00000', 'red', 'rgb(1 2 300 / 1)', 'rgb(1 2 255.5 / 1)', 'rgb(1. 2 3 / 1)', 'rgb(1 2 3 / 1.1)', 'rgb(1 2 3 / 2)', 'rgb(101% 0% 0% / 1)', 'rgb(1 2 3 / 101%)', 'rgb(1 2 3 / %)', 'rgb(-1 2 3 / 1)', 'rgb(1 2 3 / -0.1)', 'rgb(123 / 1)', 'rgb(1 2 3 4 / 1)', 'rgb(1 2 3 1)', 'rgb(1 2 3 / 1 /)', 'rgb(1 2 3e / 1)', 'rgb(1 2 5 % / 1)', 'rgb(1 2 3e9 / 1)', 'rgb()', 'rgb (1 2 3 / 1)', 'rgb(1, 2, 3)', 'var(--x)', 'url(x)', '#000;', '#000}', '#000\n', '\\23 000', 0, null]) assert.equal(validateTheme({ 'color-canvas': color }).ok, false, String(color))
  for (const stack of ['serif', '"SF Mono", Menlo,monospace', 'Noto Sans KR, sans-serif', "'Pretendard Variable', cursive", 'SANS-SERIF', '"sf mono",\tNoto  Sans\nkr', 'fantasy']) assert.equal(validateTheme({ 'font-sans': stack }).ok, true, stack)
  for (const stack of ['', 'Papyrus', '"SF Mono', "'SF Mono", `'SF Mono"`, "'Papyrus'", 'serif,', 'url(x)', 'serif; color: red', '"serif\\"', '#000']) assert.equal(validateTheme({ 'font-sans': stack }).ok, false, stack)
  for (const token of ['measure', 'shell-max', 'input-lines-max', '--color-ink', 'color-new', '__proto__']) {
    assert.deepEqual(validateTheme(JSON.parse(`{"${token}":"#000"}`)).errors.map(({ kind, name, where }) => [kind, name, where]), [['token', token, `/values/${token}`]])
  }
  assert.equal(validateTheme(undefined).ok, false)
})

test('text that is hard to read passes with a warning', () => {
  const pairs = values => { const { ok, warnings } = validateTheme(values); assert.equal(ok, true); return warnings.map(({ text, surface }) => `${text} on ${surface}`) }
  assert.deepEqual(pairs({ 'color-ink': '#444' }), ['color-canvas', 'color-panel', 'color-raised'].map(surface => `color-ink on ${surface}`))
  assert.deepEqual(pairs({ 'color-on-accent': '#fff' }), ['color-on-accent on color-accent', 'color-on-accent on color-positive'])
  // The signed-in mark is judged both as text on the surfaces and as the fill under the dark text.
  assert.deepEqual(pairs({ 'color-positive': '#444' }), [...['canvas', 'panel', 'raised'].map(name => `color-positive on color-${name}`), 'color-on-accent on color-positive'])
  // #767676 on white is 4.54:1 and #777 is 4.48:1.
  assert.deepEqual(pairs({ 'color-accent': '#767676', 'color-on-accent': '#fff' }).filter(pair => pair === 'color-on-accent on color-accent'), [])
  assert.deepEqual(pairs({ 'color-accent': '#777', 'color-on-accent': '#fff' }).filter(pair => pair === 'color-on-accent on color-accent'), ['color-on-accent on color-accent'])
  // A see-through canvas is laid over black once: #444 on it is about 2.47:1.
  const canvas = validateTheme({ 'color-canvas': '#ffffff80', 'color-muted': '#444' }).warnings.find(({ text, surface }) => text === 'color-muted' && surface === 'color-canvas')
  assert.equal(canvas.contrast.toFixed(2), '2.47')
  // A see-through surface is judged on what lies under it: raised on the panel, and a message on the panel.
  const raised = validateTheme({ 'color-canvas': '#000', 'color-panel': '#fff', 'color-raised': '#00000080', 'color-ink': '#757575' }).warnings
  assert.equal(raised.find(({ text, surface }) => text === 'color-ink' && surface === 'color-raised').contrast.toFixed(2), '1.15')
  assert.ok(pairs({ 'color-canvas': '#00000080', 'color-panel': '#fff', 'color-ink': '#808080' }).includes('color-ink on color-canvas'))
  // Shell, conversation, message and chip add up: white on the chip is about 4.14:1, though each layer alone is dark.
  const glass = Object.fromEntries(['canvas', 'panel', 'raised'].map(name => [`color-${name}`, '#ffffff20']))
  const white = Object.fromEntries(['ink', 'muted', 'accent', 'warning', 'positive'].map(name => [`color-${name}`, '#fff']))
  const chip = validateTheme({ ...glass, ...white, 'color-on-accent': '#000' }).warnings.find(({ text, surface }) => text === 'color-ink' && surface === 'color-raised')
  assert.ok(chip.contrast <= 4.15, String(chip.contrast))
  // Percentages and capitals weigh the same as the plain numbers.
  assert.deepEqual(validateTheme({ 'color-ink': 'RGB(20% 20% 20% / 50%)' }).warnings, validateTheme({ 'color-ink': 'rgb(51 51 51 / 0.5)' }).warnings)
  assert.deepEqual(validateTheme({ 'color-ink': 'rgb(+51\t+5.1e1 +20% / +5e-1)' }).warnings, validateTheme({ 'color-ink': 'rgb(51 51 51 / 0.5)' }).warnings)
  // The button on an attached image: 80% of a white canvas over a black image is #ccc. Only ink is drawn there.
  const grey = Object.fromEntries(['ink', 'muted', 'accent', 'warning', 'positive'].map(name => [`color-${name}`, '#757575']))
  const onImage = validateTheme({ 'color-canvas': '#fff', 'color-panel': '#000', 'color-raised': '#000', ...grey, 'color-on-accent': '#000' }).warnings
  assert.deepEqual(onImage.map(({ text, surface, contrast }) => [text, surface, contrast.toFixed(2)]), [['color-ink', 'color-canvas', '2.87']])
  // A see-through sheet and scrim over a white image leave white text on white, in every fill of the sheet that lets it through.
  const clear = validateTheme({ 'color-canvas': '#000', 'color-raised': '#000', 'color-panel': 'rgb(0 0 0 / 0)', 'color-scrim': 'rgb(0 0 0 / 0)', ...white, 'color-on-accent': '#000' }).warnings
  assert.deepEqual(clear.map(({ text, surface, contrast }) => [text, surface, contrast.toFixed(2)]), ['ink', 'muted', 'accent', 'warning', 'positive'].map(name => [`color-${name}`, 'color-panel', '1.00']))
  // No image at either end is the worst here: a grey one matches the text.
  assert.equal(validateTheme({ 'color-canvas': 'rgb(0 0 0 / 0)', 'color-panel': '#000', 'color-raised': '#000', 'color-ink': '#808080' }).warnings[0].contrast.toFixed(2), '1.00')
  // Nearly see-through text is as dark as its surface.
  assert.equal(pairs({ 'color-ink': 'rgb(255 255 255 / 0.1)' }).length, 3)
})

test('gusta hyper screens check prints ok or the missing list per file and exits 1 on a refusal', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-screens-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = async (name, content) => { await writeFile(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content)); return name }
  const run = (...args) => new Promise(resolve => execFile(process.execPath, [CLI, 'hyper', 'screens', ...args], { cwd: dir }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })))

  const good = await file('good.json', screen())
  const theme = await file('theme.json', { format: 1, values: { 'color-on-accent': '#fff' } })
  const passed = await run('check', good, theme)
  assert.deepEqual([passed.code, passed.stderr], [0, ''])
  assert.match(passed.stdout, /^ok {2}good\.json\nok {2}theme\.json\n {2}- warning: color-on-accent on color-accent has a contrast of 1\.\d\d:1, below 4\.5:1\n {2}- warning: color-on-accent on color-positive has a contrast of 1\.\d\d:1, below 4\.5:1\n$/)

  const odd = await run('check', await file('odd.json', changed(definition => { definition['a\u001b[2Jb'] = 1 })))
  assert.match(odd.stdout, /property "a \[2Jb" at \/a \[2Jb: /)

  const bad = await file('bad.json', changed((_, part) => { part('line').part = 'chart' }))
  const badTheme = await file('bad-theme.json', { format: 2, values: { 'color-new': '#000' } })
  const mixed = await run('check', await file('mixed.json', { ...screen(), values: {} }), await file('titled.json', { format: 1, title: 'Night', values: {} }))
  assert.match(mixed.stdout, /^refused {2}mixed\.json\n {2}- property "values" at \/values: .*\nrefused {2}titled\.json\n {2}- property "title" at \/title: .*\n$/)
  const stray = await run('check', await file('stray.json', { format: 1, values: {}, parts: [] }))
  assert.match(stray.stdout, /^refused {2}stray\.json\n {2}- property "parts" at \/parts: .*\n$/)
  // A file name and an option are cleaned like the names in a file.
  const named = await run('check', 'bad\u001b[2J.json')
  assert.match(named.stdout, /^refused {2}bad \[2J\.json\n {2}- file "ENOENT": /)
  assert.doesNotMatch((await run('check', '--a\u001b[2J')).stderr, /\u001b\[2J/)
  const refused = await run('check', bad, good, badTheme, await file('broken.json', '{'), 'absent.json')
  assert.equal(refused.code, 1)
  assert.match(refused.stdout, /^refused {2}bad\.json\n {2}- part "chart" at \/parts\/2\/part: expected one of: column, .*\nok {2}good\.json\nrefused {2}bad-theme\.json\n {2}- format "2" at \/format: .*\n {2}- token "color-new" at \/values\/color-new: .*\nrefused {2}broken\.json\n {2}- file "JSON": .*\nrefused {2}absent\.json\n {2}- file "ENOENT": .*\n$/)
  assert.equal((await run('check')).code, 1)

  // The size counts as stored, and a file that cannot be summed up does not stop the ones after it.
  const spaced = await file('spaced.json', ' '.repeat(SCREEN.maxBytes) + JSON.stringify(screen()))
  const deep = await file('deep.json', '['.repeat(30000) + ']'.repeat(30000))
  const rest = await run('check', spaced, deep, good)
  assert.deepEqual([rest.code, rest.stderr], [1, ''])
  assert.match(rest.stdout, /^refused {2}spaced\.json\n {2}- limit "maxBytes": .*\nrefused {2}deep\.json\n {2}- format ".*": expected a JSON object\nok {2}good\.json\n$/)
})

test('gusta hyper screens note, list and remove work on the working tree and leave prod as it is', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-additions-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = { ...process.env, XDG_DATA_HOME: path.join(dir, 'data'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_STATE_HOME: path.join(dir, 'state') }
  const owner = await openOwner({ env })
  const run = (...args) => new Promise(resolve => execFile(process.execPath, [CLI, 'hyper', 'screens', ...args], { cwd: dir, env }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })))
  await mkdir(path.join(owner.dir, 'screens'), { recursive: true })
  for (const name of ['a', 'b']) await writeFile(path.join(owner.dir, 'screens', `${name}.json`), JSON.stringify({ ...screen(), id: name }))

  assert.deepEqual(await run('note', '--name', 'views', '--purpose', 'Two views', '--file', 'screens/a.json', 'screens/b.json'), { code: 0, stdout: '', stderr: '' })
  assert.equal((await run('note', '--name', 'one', '--purpose', 'One view', '--file', path.join(owner.dir, 'screens/a.json'))).code, 0)
  assert.equal((await run('list')).stdout, 'views: Two views\none: One view\n')
  const listed = JSON.parse((await run('list', '--json')).stdout).additions
  assert.deepEqual(listed.map(({ name, files }) => [name, files]), [['views', ['screens/a.json', 'screens/b.json']], ['one', ['screens/a.json']]])

  assert.equal((await run('remove', 'views')).stdout, 'Kept shared files: screens/a.json\n')
  assert.equal((await run('list')).stdout, 'one: One view\n')
  assert.deepEqual((await owner.read('tree')).screens.map(({ id }) => id), ['a'])
  assert.deepEqual(await owner.read('prod'), { theme: {}, screens: [], additions: [], skipped: [] })

  // A refusal is one line without a stack.
  for (const args of [['remove', 'views'], ['remove'], ['note', '--name', 'x'], ['note', '--name', 'x', '--purpose', 'y', '--file', '../out.json'], ['list', 'extra']]) {
    const refused = await run(...args)
    assert.equal(refused.code, 1, args.join(' '))
    assert.doesNotMatch(refused.stderr, /\n\s+at /)
  }
  assert.equal((await run('list')).stdout, 'one: One view\n')
})
