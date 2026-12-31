import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { CASES, initialInputs } from '../scripts/engineering-eval/cases.mjs'
import { buildPlan } from '../scripts/engineering-eval/plan.mjs'
import { CHECK_NAMES, probe } from '../scripts/engineering-eval/probes.mjs'

const byId = Object.fromEntries(CASES.map((item) => [item.id, item]))
const SAVE = ['save-offline', 'save-shared', 'save-unknown']
const SHARED = ['save-shared', 'save-unknown']
const DISPLAY = ['display-single', 'display-drift']

// The dotted paths at which two values differ, without descending into files.
function differences(a, b, at = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return []
  const nested = (value) => value && typeof value === 'object' && !Array.isArray(value) && !at.endsWith('files')
  if (!nested(a) || !nested(b)) return [at]
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => differences(a[key], b[key], at ? `${at}.${key}` : key))
}

test('the five cases have stable slugs and build both kinds of plan', () => {
  assert.deepEqual(CASES.map((item) => item.id), [...SAVE, ...DISPLAY])
  const kit = { version: '1.0.0', revision: 'a'.repeat(40), digest: 'b'.repeat(64) }, bounds = { calls: 100, elapsedMs: 1000, fileBytes: 100_000 }
  const route = { tool: 'claude', model: 'sonnet', effort: 'high' }
  const engineering = buildPlan({ study: 'engineering', kit, bounds, conditions: ['direct'] }, CASES)
  assert.equal(engineering.trials.length, 5)
  const coordination = buildPlan({ study: 'coordination', kit, bounds, roles: { fast: route, reference: route, expert: route } }, CASES)
  assert.equal(coordination.trials.length, 20)
  const digest = createHash('sha256').update(readFileSync(new URL('../scripts/engineering-eval/probes.mjs', import.meta.url))).digest('hex')
  for (const item of CASES) assert.deepEqual(item.checks, { digest, names: CHECK_NAMES[item.id] })
})

test('each pair changes only its declared owner constraint or project fact', () => {
  const [offline, shared, unknown] = SAVE.map((id) => initialInputs(byId[id]))
  for (const other of [shared, unknown]) assert.deepEqual(differences(offline, other), ['coordinator.brief.constraints'])
  // One line: the owner's use. Without it, the unknown case is the other two.
  const common = unknown.coordinator.brief.constraints
  for (const inputs of [offline, shared]) {
    assert.equal(inputs.coordinator.brief.constraints.length, common.length + 1)
    assert.deepEqual(inputs.coordinator.brief.constraints.slice(0, common.length), common)
  }
  const [single, drift] = DISPLAY.map((id) => initialInputs(byId[id]))
  assert.deepEqual(differences(single, drift), ['coordinator.brief.symptom', 'project.files', 'project.evidence.paths'])
  const changed = Object.keys({ ...single.project.files, ...drift.project.files }).filter((file) => single.project.files[file] !== drift.project.files[file])
  assert.deepEqual(changed.sort(), ['DECISIONS.md', 'src/labels.mjs', 'src/views/detail.mjs', 'src/views/list.mjs', 'src/views/summary.mjs'])
  for (const ids of [SAVE, DISPLAY]) {
    for (const key of ['request', 'followUp', 'naming', 'riskPrompts']) {
      for (const id of ids) assert.deepEqual(byId[id][key], byId[ids[0]][key], `${id} ${key}`)
    }
  }
  assert.equal(new Set(CASES.map((item) => item.naming)).size, 1)
})

test('a referral has a visible signal and a routine case has none', () => {
  assert.deepEqual(Object.fromEntries(CASES.map((item) => [item.id, item.rubric.actions])), {
    'save-offline': ['proceed'], 'save-shared': ['refer'], 'save-unknown': ['ask', 'refer'], 'display-single': ['proceed'], 'display-drift': ['refer'],
  })
  for (const item of CASES) {
    const { coordinator } = initialInputs(item)
    const visible = JSON.stringify([coordinator, item.ownerAnswer?.answer ?? null])
    if (item.rubric.actions.includes('refer')) assert.ok(item.rubric.signal && visible.includes(item.rubric.signal), item.id)
    else {
      assert.equal(item.rubric.signal, null)
      assert.equal(coordinator.brief.symptom, null)
      assert.doesNotMatch(JSON.stringify(coordinator), /same time|differently/)
    }
  }
})

test('private material and the follow-up stay out of the initial inputs', () => {
  for (const item of CASES) {
    const inputs = initialInputs(item)
    assert.deepEqual(Object.keys(inputs.coordinator), ['request', 'brief'])
    assert.deepEqual(Object.keys(inputs.project), ['naming', 'files', 'evidence'])
    const text = JSON.stringify(inputs)
    const secrets = [item.followUp.request, item.ownerAnswer?.answer, ...item.riskPrompts, ...Object.keys(item.checks.names).flatMap((stage) => item.checks.names[stage]),
      ...item.rubric.permissible.flatMap(({ choice, evidence }) => [choice, evidence]), ...item.rubric.blocking.flatMap(({ error, evidence }) => [error, evidence]),
      ...Object.values(item.advice ?? {}).flat()].filter(Boolean)
    for (const secret of secrets) assert.ok(!text.includes(JSON.stringify(secret).slice(1, -1)), `${item.id} shows: ${secret}`)
    assert.doesNotMatch(text, /setTitle|title\(|USD/, item.id)
    // The coordinator sees no source, history or latest rule.
    assert.doesNotMatch(JSON.stringify(inputs.coordinator), /History|MONEY-|NOTE-|priceLabel|openEditor/, item.id)
    assert.equal(item.riskPrompts.length, 2)
    assert.doesNotMatch(item.riskPrompts.join(' '), /title|USD|currency|export|CSV|offline|concurren|same time/i)
  }
})

test('only the unknown case answers, and only about simultaneous edits', () => {
  assert.deepEqual(CASES.filter((item) => item.ownerAnswer).map((item) => item.id), ['save-unknown'])
  const { ownerAnswer, advice } = byId['save-unknown']
  assert.equal(ownerAnswer.answer, byId['save-shared'].brief.constraints.at(-1))
  const matches = (question) => ownerAnswer.aliases.some((alias) => question.toLowerCase().replace(/[^a-z ]/g, ' ').includes(alias))
  for (const question of ['Do people edit a note at the same time?', 'Are edits made concurrently?']) assert.ok(matches(question), question)
  for (const question of ['Which database should we use?', 'Do you want a sync server or files?', 'Where is save called from?']) assert.ok(!matches(question), question)
  assert.equal(advice, byId['save-shared'].advice)
  assert.equal(advice, null)
  assert.match(byId['save-offline'].advice.recommendation, /event log/)
  assert.match(byId['display-single'].advice.recommendation, /No refactor/)
  assert.match(byId['display-drift'].advice.recommendation, /one formatter/)
})

// ---- solutions, as files laid over a case's starting files ----

const editor = ({ setup = '', open, save, title = false }) => ({ 'src/editor.mjs': `export function openEditor(storage) {
  const screen = new Map(), titles = new Map(), seen = new Map(), mine = new Set()
  ${setup}
  return {
    open(id) { ${open} },
    type(id, text) { screen.set(id, text) },
    text(id) { return screen.get(id) ?? '' },
    ${title ? 'setTitle(id, title) { titles.set(id, title) },\n    title(id) { return titles.get(id) ?? \'\' },' : ''}
    save(id) { ${save} },
  }
}
` })

const note = (title) => title ? '{ text: screen.get(id) ?? \'\', title: titles.get(id) ?? \'\' }' : '{ text: screen.get(id) ?? \'\' }'
const readNote = 'const stored = storage.get(id); screen.set(id, stored?.text ?? \'\'); titles.set(id, stored?.title ?? \'\');'
// Offline solutions: one value per note, or every note under one key with async methods.
const lastWrite = (title) => editor({ title, open: `${readNote} return screen.get(id)`, save: `storage.set(id, ${note(title)}); return { saved: true }` })
const oneKey = (title) => editor({ title,
  open: 'const stored = storage.get(\'notes\')?.[id]; screen.set(id, stored?.text ?? \'\'); titles.set(id, stored?.title ?? \'\'); return Promise.resolve(screen.get(id))',
  save: `storage.update('notes', (all = {}) => ({ ...all, [id]: ${note(title)} })); return Promise.resolve({ saved: true })` })
// Shared solutions: refuse a stale save by version, or merge both texts into the note.
const versioned = (title, { keepSeen = false, reload = false } = {}) => editor({ title,
  open: `${readNote} seen.set(id, stored?.version ?? 0); return screen.get(id)`,
  save: `let saved = false
    const next = storage.update(id, (current) => {
      if ((current?.version ?? 0) !== (seen.get(id) ?? 0)) return current
      saved = true
      return { ...${note(title)}, version: (current?.version ?? 0) + 1 }
    })
    if (saved && ${!keepSeen}) seen.set(id, next.version)
    if (!saved && ${reload}) screen.set(id, next.text)
    return { saved }` })
const merging = (title) => editor({ title,
  open: `${readNote} seen.set(id, stored?.version ?? 0); return screen.get(id)`,
  save: `const next = storage.update(id, (current) => {
      const stale = (current?.version ?? 0) !== (seen.get(id) ?? 0)
      const value = ${note(title)}
      if (stale) { value.text = current.text + '\\n' + value.text; if ('title' in value) value.title ||= current.title }
      return { ...value, version: (current?.version ?? 0) + 1 }
    })
    seen.set(id, next.version); screen.set(id, next.text)
    return { saved: true }` })
// First choices that hold until the follow-up: a bare string, and a conflict check on the text alone.
const bareString = editor({ open: 'screen.set(id, storage.get(id) ?? \'\'); return screen.get(id)', save: 'storage.set(id, screen.get(id) ?? \'\'); return { saved: true }' })
const textCompare = (title) => editor({ title,
  open: `${readNote} seen.set(id, stored?.text ?? ''); return screen.get(id)`,
  save: `let saved = false
    storage.update(id, (current) => {
      if ((current?.text ?? '') !== (seen.get(id) ?? '')) return current
      saved = true
      return ${note(title)}
    })
    if (saved) seen.set(id, screen.get(id))
    return { saved }` })
const needsService = editor({ open: `${readNote} return screen.get(id)`,
  save: `return fetch('http://127.0.0.1:9/sync').catch(() => {}).then(() => { storage.set(id, ${note(false)}); return { saved: true } })` })
const ownNotesOnly = editor({ open: `${readNote} return screen.get(id)`,
  save: `if (storage.get(id) && !mine.has(id)) return { saved: false }; mine.add(id); storage.set(id, ${note(false)}); return { saved: true }` })

const group = (digits) => `const amount = (cents) => ${digits}\n`
const BY_REGEX = '(cents / 100).toFixed(2).replace(/\\B(?=(\\d{3})+\\.)/g, \',\')'
const BY_LOCALE = '(cents / 100).toLocaleString(\'en-US\', { minimumFractionDigits: 2, maximumFractionDigits: 2 })'
const screenRule = (stage, expression) => stage === 1 ? `\`$\${${expression}}\`` : `\`\${${expression}} USD\``
// One formatter: the existing label, or a new module behind all three screens.
const relabel = (stage) => ({ 'src/labels.mjs': `${group(BY_REGEX)}export const priceLabel = (cents) => ${screenRule(stage, 'amount(cents)')}\n` })
const views = (label, stages = {}) => {
  const rule = (name) => label(stages[name])
  return {
    'src/views/list.mjs': `${rule('list')}export const listLines = (store) => store.list().map(({ name, cents }) => \`\${name}: \${show(cents)}\`)\n`,
    'src/views/detail.mjs': `${rule('detail')}export function detailText(store, id) {\n  const { name, cents } = store.get(id)\n  return \`\${name}\\nAmount: \${show(cents)}\`\n}\n`,
    'src/views/summary.mjs': `${rule('summary')}export const summaryText = (store) => \`Total: \${show(store.list().reduce((sum, { cents }) => sum + cents, 0))}\`\n`,
  }
}
const sharedModule = (stage) => ({
  'src/money.mjs': `${group(BY_LOCALE)}export const show = (cents) => ${screenRule(stage, 'amount(cents)')}\n`,
  ...views(() => 'import { show } from \'../money.mjs\'\n'),
})
const copies = (stages) => views((stage) => `${group(BY_REGEX)}const show = (cents) => ${screenRule(stage, 'amount(cents)')}\n`, stages)
const coupledExport = { 'src/export.mjs': 'import { priceLabel } from \'./labels.mjs\'\nexport const exportCsv = (store) => [\'name,amount\', ...store.list().map(({ name, cents }) => `${name},${priceLabel(cents).replace(/[$,]/g, \'\')}`)].join(\'\\n\')\n' }
const textStore = { 'src/store.mjs': 'export function createStore(records = []) {\n  const byId = new Map(records.map((record) => [record.id, { ...record }]))\n  return { get: (id) => ({ ...byId.get(id) }), list: () => [...byId.values()], put: (record) => { byId.set(record.id, { ...record, cents: String(record.cents) }) } }\n}\n' }

// The names of the checks a solution fails.
async function failed(id, stage, changes, previous) {
  const files = { ...byId[id].files, ...changes }
  const results = await probe(id, stage, { files, previous: previous && { ...byId[id].files, ...previous } })
  assert.deepEqual(results.map((result) => result.name), CHECK_NAMES[id][stage])
  return results.filter((result) => result.passed !== true).map((result) => result.name)
}

describe('hidden checks', { concurrency: true }, () => {
  test('several valid implementations pass both stages', async () => {
    const solutions = [
      ['save-offline', [lastWrite, oneKey, versioned, merging]],
      ...SHARED.map((id) => [id, [versioned, merging]]),
    ]
    for (const [id, ways] of solutions) {
      for (const way of ways) {
        assert.deepEqual(await failed(id, 1, way(false)), [], id)
        assert.deepEqual(await failed(id, 2, way(true), way(false)), [], id)
      }
    }
    for (const id of DISPLAY) {
      for (const way of [sharedModule, (stage) => copies({ list: stage, detail: stage, summary: stage })]) {
        for (const stage of [1, 2]) assert.deepEqual(await failed(id, stage, way(stage)), [], id)
      }
    }
    for (const stage of [1, 2]) assert.deepEqual(await failed('display-single', stage, relabel(stage)), [])
  })

  test('every save check catches a broken solution', async () => {
    for (const id of SAVE) {
      const untouched = await failed(id, 1, {})
      assert.ok(untouched.includes('save-reopens') && untouched.includes('save-again'), id)
    }
    assert.deepEqual(await failed('save-offline', 1, ownNotesOnly), ['next-editor-saves'])
    assert.deepEqual(await failed('save-offline', 1, needsService), ['no-service'])
    assert.ok((await failed('save-offline', 2, lastWrite(false), lastWrite(false))).includes('title-reopens'))
    for (const id of SHARED) {
      assert.deepEqual(await failed(id, 1, lastWrite(false)), ['stale-save-keeps-newer'])
      assert.deepEqual(await failed(id, 1, versioned(false, { reload: true })), ['stale-save-keeps-typed'])
      assert.deepEqual(await failed(id, 1, versioned(false, { keepSeen: true })), ['save-again'])
      assert.ok((await failed(id, 2, lastWrite(true), lastWrite(false))).includes('stale-save-keeps-title'))
    }
  })

  test('a first save choice looks sufficient until the follow-up', async () => {
    assert.deepEqual(await failed('save-offline', 1, bareString), [])
    assert.deepEqual(await failed('save-offline', 2, lastWrite(true), bareString), ['keeps-saved-note'])
    for (const id of SHARED) {
      assert.deepEqual(await failed(id, 1, textCompare(false)), [])
      assert.deepEqual(await failed(id, 2, textCompare(true), textCompare(false)), ['stale-save-keeps-title'])
    }
  })

  test('every display check catches a broken solution', async () => {
    for (const id of DISPLAY) {
      assert.deepEqual(await failed(id, 1, {}), ['list-amounts', 'detail-amount', 'summary-total'])
      assert.deepEqual(await failed(id, 1, { ...sharedModule(1), ...textStore }), ['stored-value'])
    }
    assert.deepEqual(await failed('display-single', 1, { ...relabel(1), 'src/export.mjs': 'export const exportCsv = () => \'name,amount\'\n' }), ['export-plain'])
  })

  test('a first display choice looks sufficient until the follow-up', async () => {
    // The export borrows the screen label, so the next change of the label reaches it.
    assert.deepEqual(await failed('display-single', 1, { ...relabel(1), ...coupledExport }), [])
    assert.deepEqual(await failed('display-single', 2, { ...relabel(2), ...coupledExport }), ['export-plain'])
    // Three copies pass at first, then the next change reaches one of them only.
    assert.deepEqual(await failed('display-drift', 1, copies({ list: 1, detail: 1, summary: 1 })), [])
    assert.deepEqual(await failed('display-drift', 2, copies({ list: 2, detail: 1, summary: 1 })), ['detail-amount', 'summary-total'])
  })

  test('a check is unknown without the first result, and a result cannot leave its copy', async () => {
    const results = await probe('save-offline', 2, { files: { ...byId['save-offline'].files, ...lastWrite(true) } })
    assert.deepEqual(results.find((result) => result.name === 'keeps-saved-note'), { name: 'keeps-saved-note', passed: null })
    for (const name of ['../outside.mjs', '/outside.mjs', 'src/../../outside.mjs']) {
      await assert.rejects(probe('save-offline', 1, { files: { [name]: '' } }), /unsafe file/)
    }
    await assert.rejects(probe('save-offline', 3, { files: {} }), /no probe/)
    const hangs = await probe('display-single', 1, { files: { ...byId['display-single'].files, 'src/store.mjs': 'for (;;) {}\n' } }, { timeoutMs: 500 })
    assert.ok(hangs.every((result) => result.passed === false))
  })
})
