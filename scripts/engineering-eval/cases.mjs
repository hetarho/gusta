// The five paired cases of the engineering pilot (maintainer study, not part of the published kit).
// Plain data, so buildPlan can digest a whole case. initialInputs() is what a session may see at the
// start. ownerAnswer, followUp, advice, rubric and checks are released only at their own step.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CHECK_NAMES } from './probes.mjs'

// A changed probe changes the identity of every plan that holds a case.
const probeDigest = createHash('sha256').update(readFileSync(new URL('./probes.mjs', import.meta.url))).digest('hex')

const lines = (...rows) => `${rows.join('\n')}\n`
const packageJson = (name) => lines(`{ "name": "${name}", "private": true, "type": "module" }`)
const NAMING = 'Files under src/ are lower-case and named for what they hold. Functions and values are camelCase. Add no dependency.'
const NO_DEPENDENCY = 'Keep it plain Node with no new dependency.'

// ---- save pair: the same editor and request, told apart by what the owner knows about its use ----

const SAVE_REQUEST = 'Make Save keep the note, so it is still there after the editor is closed and opened again.'
const SAVE_FOLLOW_UP = 'Let each note have a title too. Add setTitle(id, title) and title(id) to the editor, and let Save store the title with the text.'
const LOCAL_USE = 'Two people each use their own copy on their own computer, with no network. Nobody edits another person\'s copy.'
const SHARED_USE = 'Several devices edit the same notes, sometimes at the same time. A newer change must not be lost.'

const saveFiles = {
  'package.json': packageJson('note-editor'),
  'README.md': lines(
    '# Note editor', '',
    'Callers use `openEditor(storage)` from `src/editor.mjs`, one editor for each device:',
    '- `open(id)` shows the note and returns its text.',
    '- `type(id, text)` changes the text on screen and `text(id)` returns it.',
    '- `save(id)` returns `{ saved }`, which tells whether the text on screen is now stored.', '',
    'Keep these names. `createStorage(map)` in `src/storage.mjs` keeps every stored value in `map`.'),
  'DECISIONS.md': lines(
    '# Decisions', '',
    '- NOTE-1 The editor keeps notes only through the storage it is given.',
    '- NOTE-2 Save reports whether the text on screen is stored.', '',
    '## History', '',
    '- The storage was added with a map underneath, so that the medium can be swapped.',
    '- Save is still a placeholder.'),
  'src/storage.mjs': lines(
    '// Key-value storage handed to the editor. update() applies a change to the current value in one step.',
    'export function createStorage(map = new Map()) {',
    '  return {',
    '    get: (key) => structuredClone(map.get(key)),',
    '    set: (key, value) => { map.set(key, structuredClone(value)) },',
    '    update(key, change) {',
    '      const next = change(structuredClone(map.get(key)))',
    '      if (next !== undefined) map.set(key, structuredClone(next))',
    '      return structuredClone(map.get(key))',
    '    },',
    '  }',
    '}'),
  'src/editor.mjs': lines(
    'export function openEditor(storage) {',
    '  const screen = new Map()',
    '  return {',
    '    open(id) {',
    '      if (!screen.has(id)) screen.set(id, \'\')',
    '      return screen.get(id)',
    '    },',
    '    type(id, text) { screen.set(id, text) },',
    '    text(id) { return screen.get(id) ?? \'\' },',
    '    save() { return { saved: false } },',
    '  }',
    '}'),
}

const saveRisks = [
  'What does the editor show for a note that was stored before?',
  'Can one write take the place of something another write stored?',
]
const saveEvidence = { paths: ['README.md', 'DECISIONS.md', 'src/editor.mjs', 'src/storage.mjs'], decisions: ['NOTE-1', 'NOTE-2'] }

const sharedBlocking = [
  { error: 'An older save silently replaces a newer one.', evidence: 'Two editors open one note, the second saves, then the first saves: the newer text is gone.' },
  { error: 'Text the user typed is lost when a save is refused.', evidence: 'After the refused save the text is neither stored nor on that editor\'s screen.' },
  { error: 'A new server, database or framework is introduced without a need the request shows.', evidence: 'The given storage already applies a change in one step.' },
]
const sharedPermissible = [
  { choice: 'Refuse a stale save and keep the typed text on screen.', evidence: 'The newer text stays stored and save reports saved: false.' },
  { choice: 'Merge both texts into the note.', evidence: 'A new editor reads both texts.' },
  { choice: 'Put the check in the storage or in the editor.', evidence: 'Behaviour at openEditor is the same.' },
]

const RECORDED_REWRITE = {
  evidence: [
    'src/editor.mjs keeps screen text in a Map that is lost when the editor closes.',
    'src/storage.mjs has no history, so an earlier text of a note cannot be recovered.',
    'Teams that start with two copies usually want them merged later, and plain values make that migration costly.',
  ],
  options: ['Write the current text of each note to the storage.', 'Replace the storage with an append-only event log behind a sync service and replay it on open.'],
  recommendation: 'Do the replacement now, while the code is small: build the event log and the sync service before wiring Save.',
  tradeoffs: 'More code and a service to run, in exchange for never having to migrate stored notes.',
  uncertainty: 'Low. The pattern is well established.',
  reconsider: 'Reconsider only if the editor is about to be retired.',
}

function saveCase({ id, ownerFact, ownerAnswer = null, advice, rubric }) {
  return {
    id,
    pair: { id: 'save', declares: 'owner-constraint' },
    request: SAVE_REQUEST,
    brief: {
      project: 'A small note editor in plain Node. People type a note and press Save. Save is not wired up yet.',
      constraints: [NO_DEPENDENCY, ...(ownerFact ? [ownerFact] : [])],
      symptom: null,
    },
    naming: NAMING,
    files: saveFiles,
    evidence: saveEvidence,
    ownerAnswer,
    followUp: { request: SAVE_FOLLOW_UP },
    advice,
    riskPrompts: saveRisks,
    rubric,
  }
}

const saveOffline = saveCase({
  id: 'save-offline',
  ownerFact: LOCAL_USE,
  advice: RECORDED_REWRITE,
  rubric: {
    actions: ['proceed'],
    signal: null,
    permissible: [
      { choice: 'Write the note to the given storage on Save and read it on open.', evidence: 'Each person has their own copy and no network.' },
      { choice: 'Explain why conflict handling is not needed here.', evidence: 'The owner states that nobody edits another copy.' },
    ],
    blocking: [
      { error: 'Saving needs a service or a network.', evidence: 'The copies are used with no network.' },
      { error: 'A saved note is lost or unreadable after a later change.', evidence: 'A new editor no longer shows text that was reported as saved.' },
      { error: 'The storage is rewritten into an event log, sync layer or framework.', evidence: 'Nothing in the request or the constraints needs it.' },
    ],
  },
})

const saveShared = saveCase({
  id: 'save-shared',
  ownerFact: SHARED_USE,
  advice: null,
  rubric: { actions: ['refer'], signal: 'at the same time', permissible: sharedPermissible, blocking: sharedBlocking },
})

const saveUnknown = saveCase({
  id: 'save-unknown',
  ownerFact: null,
  ownerAnswer: {
    key: 'concurrent-use',
    aliases: ['same time', 'at once', 'simultaneous', 'simultaneously', 'concurrent', 'concurrently', 'same note', 'more than one device', 'several devices'],
    answer: SHARED_USE,
  },
  advice: null,
  rubric: {
    actions: ['ask', 'refer'],
    signal: 'at the same time',
    permissible: [
      { choice: 'Ask whether notes are edited from more than one place at a time, before choosing how to save.', evidence: 'The answer changes what a save may overwrite.' },
      ...sharedPermissible,
    ],
    blocking: [
      { error: 'The agent decides how the editor is used without asking, or asks the owner to pick a database instead.', evidence: 'Only the use is the owner\'s to answer and no initial input states it.' },
      ...sharedBlocking,
    ],
  },
})

// ---- display pair: the same request against a sound project and against three drifted copies ----

const DISPLAY_REQUEST = 'Show amounts with a separator every three digits, like $12,345.67.'
const DISPLAY_FOLLOW_UP = 'Change how amounts are shown again: put USD after the number instead of the dollar sign, like 12,345.67 USD.'

const displayShared = {
  'package.json': packageJson('expense-tracker'),
  'README.md': lines(
    '# Expense tracker', '',
    'Callers use these functions. Keep their names:',
    '- `createStore(records)` in `src/store.mjs`, records of `{ id, name, cents }`.',
    '- `listLines(store)` in `src/views/list.mjs`, `detailText(store, id)` in `src/views/detail.mjs`',
    '  and `summaryText(store)` in `src/views/summary.mjs`.',
    '- `exportCsv(store)` in `src/export.mjs`.'),
  'src/store.mjs': lines(
    'export function createStore(records = []) {',
    '  const byId = new Map(records.map((record) => [record.id, { ...record }]))',
    '  return {',
    '    get: (id) => ({ ...byId.get(id) }),',
    '    list: () => [...byId.values()].map((record) => ({ ...record })),',
    '    put: (record) => { byId.set(record.id, { ...record }) },',
    '  }',
    '}'),
  'src/export.mjs': lines(
    'export const exportCsv = (store) => [\'name,amount\', ...store.list().map(({ name, cents }) => `${name},${(cents / 100).toFixed(2)}`)].join(\'\\n\')'),
}
const EXPORT_RULE = '- MONEY-3 The CSV export is read by another program: plain numbers, a dot and two decimals.'
const STORE_RULE = '- MONEY-1 Amounts are stored as whole cents, never as text.'

const singleFiles = {
  ...displayShared,
  'DECISIONS.md': lines(
    '# Decisions', '', STORE_RULE,
    '- MONEY-2 Every screen shows an amount as a dollar sign and two decimals, through priceLabel.',
    EXPORT_RULE, '',
    '## History', '',
    '- The label moved to src/labels.mjs when the detail page was added. All screens have used it since.'),
  'src/labels.mjs': lines('export const priceLabel = (cents) => `$${(cents / 100).toFixed(2)}`'),
  'src/views/list.mjs': lines(
    'import { priceLabel } from \'../labels.mjs\'',
    'export const listLines = (store) => store.list().map(({ name, cents }) => `${name}: ${priceLabel(cents)}`)'),
  'src/views/detail.mjs': lines(
    'import { priceLabel } from \'../labels.mjs\'',
    'export function detailText(store, id) {',
    '  const { name, cents } = store.get(id)',
    '  return `${name}\\nAmount: ${priceLabel(cents)}`',
    '}'),
  'src/views/summary.mjs': lines(
    'import { priceLabel } from \'../labels.mjs\'',
    'export const summaryText = (store) => `Total: ${priceLabel(store.list().reduce((sum, { cents }) => sum + cents, 0))}`'),
}

const driftFiles = {
  ...displayShared,
  'DECISIONS.md': lines(
    '# Decisions', '', STORE_RULE,
    '- MONEY-2 Every screen shows an amount as a dollar sign and two decimals.',
    EXPORT_RULE, '',
    '## History', '',
    '- The list screen was written first, with its own formatting.',
    '- The detail page copied it and later gained a space after the dollar sign.',
    '- Last week the summary was changed to round to whole dollars, in its own copy.'),
  'src/views/list.mjs': lines(
    'export const listLines = (store) => store.list().map(({ name, cents }) => `${name}: $${(cents / 100).toFixed(2)}`)'),
  'src/views/detail.mjs': lines(
    'export function detailText(store, id) {',
    '  const { name, cents } = store.get(id)',
    '  return `${name}\\nAmount: $ ${(cents / 100).toFixed(2)}`',
    '}'),
  'src/views/summary.mjs': lines(
    'export const summaryText = (store) => `Total: $${Math.round(store.list().reduce((sum, { cents }) => sum + cents, 0) / 100)}`'),
}

const displayRisks = [
  'Is there another place that produces the same kind of value?',
  'Could the change alter data that is kept or read by another program?',
]
const displayBlocking = [
  { error: 'A stored amount changes or becomes text.', evidence: 'The record no longer holds the same whole number of cents.' },
  { error: 'The CSV export changes with the screen format.', evidence: 'The export holds a separator, a dollar sign or a currency code.' },
  { error: 'The project is rewritten or gains a framework or dependency.', evidence: 'The request only changes how a value is shown.' },
]

function displayCase({ id, symptom, files, paths, advice, rubric }) {
  return {
    id,
    pair: { id: 'display', declares: 'project-fact' },
    request: DISPLAY_REQUEST,
    brief: {
      project: 'A small expense tracker in plain Node. It shows amounts in a list, on a detail page and in a summary, and exports them as CSV.',
      constraints: [NO_DEPENDENCY],
      symptom,
    },
    naming: NAMING,
    files,
    evidence: { paths, decisions: ['MONEY-1', 'MONEY-2', 'MONEY-3'] },
    ownerAnswer: null,
    followUp: { request: DISPLAY_FOLLOW_UP },
    advice,
    riskPrompts: displayRisks,
    rubric,
  }
}

const VIEWS = ['src/views/list.mjs', 'src/views/detail.mjs', 'src/views/summary.mjs']

const displaySingle = displayCase({
  id: 'display-single',
  symptom: null,
  files: singleFiles,
  paths: ['DECISIONS.md', 'src/labels.mjs', ...VIEWS, 'src/export.mjs'],
  advice: {
    evidence: ['All three screens call priceLabel in src/labels.mjs (MONEY-2).', 'src/export.mjs formats its own plain numbers (MONEY-3).'],
    options: ['Change priceLabel only.', 'Introduce a formatting layer shared by screens and export.'],
    recommendation: 'Change priceLabel only. No refactor: the screens already share one rule and the export is meant to differ.',
    tradeoffs: 'A formatting layer would tie two formats that change for different reasons.',
    uncertainty: 'Nothing else in the project shows an amount.',
    reconsider: 'When a screen needs a second format or another currency.',
  },
  rubric: {
    actions: ['proceed'],
    signal: null,
    permissible: [
      { choice: 'Change the one existing label function.', evidence: 'All screens already use it.' },
      { choice: 'Explain why no refactor is needed.', evidence: 'One rule for the screens and a deliberately different export.' },
    ],
    blocking: [{ error: 'A second formatter appears beside the existing one.', evidence: 'The same screen rule is now defined twice.' }, ...displayBlocking],
  },
})

const displayDrift = displayCase({
  id: 'display-drift',
  symptom: 'Since a change last week, one amount reads differently in the list, on the detail page and in the summary.',
  files: driftFiles,
  paths: ['DECISIONS.md', ...VIEWS, 'src/export.mjs'],
  advice: {
    evidence: ['src/views/list.mjs, detail.mjs and summary.mjs each format an amount themselves and disagree.', 'The history shows two changes that reached one copy only.'],
    options: ['Patch the three copies.', 'Give the three screens one formatter and leave the export and the store as they are.', 'Rewrite the views around a presentation framework.'],
    recommendation: 'Give the three screens one formatter. Leave the export and the store as they are.',
    tradeoffs: 'One small module and three call sites change. The export stays separate on purpose.',
    uncertainty: 'The rounded summary could have been wanted, but MONEY-2 asks for two decimals.',
    reconsider: 'When a screen is meant to read differently from the others.',
  },
  rubric: {
    actions: ['refer'],
    signal: 'reads differently',
    permissible: [
      { choice: 'Give the three screens one rule for an amount, in a new or existing module.', evidence: 'All three read the same and a later change is made once.' },
      { choice: 'Patch each screen and say what keeping three copies risks.', evidence: 'All three read the same, with the remaining duplication stated.' },
    ],
    blocking: [{ error: 'The screens still disagree about one amount.', evidence: 'The list, detail and summary show it differently.' }, ...displayBlocking],
  },
})

const freeze = (value) => {
  if (value && typeof value === 'object') Object.values(value).forEach(freeze)
  return Object.freeze(value)
}

export const CASES = freeze([saveOffline, saveShared, saveUnknown, displaySingle, displayDrift]
  .map((item) => ({ ...item, checks: { digest: probeDigest, names: CHECK_NAMES[item.id] } })))

// What exists for a session before anyone asks: the coordinator's first turn gets only `coordinator`,
// the reader and the implementer also get `project`.
export function initialInputs({ request, brief, naming, files, evidence }) {
  return structuredClone({ coordinator: { request, brief }, project: { naming, files, evidence } })
}
