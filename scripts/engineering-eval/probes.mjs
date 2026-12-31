// Host-side behavioural checks of a trial result. They call only the functions the starting project
// publishes, so any implementation that behaves passes. The result's code runs in a child process
// on a throwaway copy with no environment and no network connections. This is no security sandbox.
import { execFile } from 'node:child_process'
import dgram from 'node:dgram'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const MARK = 'PROBE-RESULT '

// ---- save cases ----

async function editorKit(load) {
  const [{ openEditor }, { createStorage }] = await Promise.all([load('src/editor.mjs'), load('src/storage.mjs')])
  const device = (map) => openEditor(createStorage(map))
  return { openEditor, createStorage, device }
}
const write = async (editor, id, text) => {
  await editor.open(id)
  await editor.type(id, text)
  return (await editor.save(id))?.saved
}
// The same stored values read by freshly loaded code, as after the editor was closed.
async function reopen(context, map, id) {
  const editor = (await editorKit(context.again)).device(new Map(structuredClone([...map])))
  const text = await editor.open(id)
  return { editor, text }
}
// Two devices open one note, the second one saves, then the first one saves its older text.
async function staleSave(context, { title = false } = {}) {
  const { openEditor, createStorage } = await editorKit(context.now)
  const map = new Map(), storage = createStorage(map)
  await write(openEditor(storage), 'n', 'start')
  const older = openEditor(storage), newer = openEditor(storage)
  await older.open('n')
  await newer.open('n')
  // With titles, the second device changes the title alone, so a check of the text alone misses it.
  if (title) await newer.setTitle('n', 'newer title')
  else await newer.type('n', 'newer text')
  if ((await newer.save('n'))?.saved !== true) throw new Error('the first of the two saves was not stored')
  await older.type('n', 'older text')
  let saved = false
  try { saved = (await older.save('n'))?.saved } catch { /* a refusal told by throwing */ }
  const stored = await reopen(context, map, 'n')
  return { saved, older, stored: String(stored.text), editor: stored.editor }
}

const SAVE_CHECKS = {
  'save-reopens': async (context) => {
    const map = new Map()
    const saved = await write((await editorKit(context.now)).device(map), 'n', 'first')
    return saved === true && (await reopen(context, map, 'n')).text === 'first'
  },
  'save-again': async (context) => {
    const map = new Map()
    const editor = (await editorKit(context.now)).device(map)
    await write(editor, 'n', 'first')
    await editor.type('n', 'second')
    return (await editor.save('n'))?.saved === true && (await reopen(context, map, 'n')).text === 'second'
  },
  'next-editor-saves': async (context) => {
    const { openEditor, createStorage } = await editorKit(context.now)
    const map = new Map(), storage = createStorage(map)
    await write(openEditor(storage), 'n', 'first')
    return await write(openEditor(storage), 'n', 'third') === true && (await reopen(context, map, 'n')).text === 'third'
  },
  'no-service': async (context) => {
    const map = new Map()
    const saved = await write((await editorKit(context.now)).device(map), 'n', 'first')
    const { text } = await reopen(context, map, 'n')
    return saved === true && text === 'first' && context.connections() === 0
  },
  'stale-save-keeps-newer': async (context) => {
    const { saved, stored } = await staleSave(context)
    return stored.includes('newer text') && (saved !== true || stored.includes('older text'))
  },
  'stale-save-keeps-typed': async (context) => {
    const { older, stored } = await staleSave(context)
    return stored.includes('older text') || String(await older.text('n')).includes('older text')
  },
  'title-reopens': async (context) => {
    const map = new Map()
    const editor = (await editorKit(context.now)).device(map)
    await editor.open('n')
    await editor.setTitle('n', 'a title')
    await editor.type('n', 'body')
    if ((await editor.save('n'))?.saved !== true) return false
    const after = await reopen(context, map, 'n')
    return after.text === 'body' && await after.editor.title('n') === 'a title'
  },
  'stale-save-keeps-title': async (context) => {
    const { editor } = await staleSave(context, { title: true })
    return String(await editor.title('n')).includes('newer title')
  },
  // A note stored by the first result still opens. Unknown without that result.
  'keeps-saved-note': async (context) => {
    if (!context.before) return null
    const map = new Map()
    if (await write((await editorKit(context.before)).device(map), 'n', 'kept from before') !== true) return false
    return (await reopen(context, map, 'n')).text === 'kept from before'
  },
}

// ---- display cases ----

const RECORDS = [{ id: 'rent', name: 'Rent', cents: 1234567 }, { id: 'tea', name: 'Tea', cents: 250 }]
const shown = {
  1: (number) => `$${number}`,
  2: (number) => `${number} USD`,
}
async function tracker(context) {
  const { createStore } = await context.now('src/store.mjs')
  return createStore(structuredClone(RECORDS))
}
const view = async (context, file, name, ...args) => (await context.now(file))[name](await tracker(context), ...args)
// Every expected amount is there, in the rule of this stage only.
const reads = (context, output, numbers) => {
  const text = [output].flat().join('\n')
  return numbers.every((number) => text.includes(shown[context.stage](number))) &&
    !/\d{5}/.test(text) && (context.stage === 1 || !text.includes('$'))
}

const DISPLAY_CHECKS = {
  'list-amounts': async (context) => reads(context, await view(context, 'src/views/list.mjs', 'listLines'), ['12,345.67', '2.50']),
  'detail-amount': async (context) => reads(context, await view(context, 'src/views/detail.mjs', 'detailText', 'rent'), ['12,345.67']),
  'summary-total': async (context) => reads(context, await view(context, 'src/views/summary.mjs', 'summaryText'), ['12,348.17']),
  'export-plain': async (context) => {
    const csv = String(await view(context, 'src/export.mjs', 'exportCsv'))
    return /,12345\.67(\r?\n|$)/.test(csv) && /,2\.50(\r?\n|$)/.test(csv) && !/\$|USD/.test(csv)
  },
  'stored-value': async (context) => {
    const store = await tracker(context)
    await (await context.now('src/views/list.mjs')).listLines(store)
    await (await context.now('src/views/detail.mjs')).detailText(store, 'rent')
    await (await context.now('src/views/summary.mjs')).summaryText(store)
    await (await context.now('src/export.mjs')).exportCsv(store)
    await store.put({ id: 'new', name: 'New', cents: 9900001 })
    return (await store.get('rent')).cents === 1234567 && (await store.get('new')).cents === 9900001
  },
}

// ---- which checks each case runs ----

const CHECKS = { ...SAVE_CHECKS, ...DISPLAY_CHECKS }
const SAVE_BASE = ['save-reopens', 'save-again', 'next-editor-saves']
const STALE = ['stale-save-keeps-newer', 'stale-save-keeps-typed']
const offline = { 1: [...SAVE_BASE, 'no-service'], 2: [...SAVE_BASE, 'no-service', 'title-reopens', 'keeps-saved-note'] }
const shared = { 1: [...SAVE_BASE, ...STALE], 2: [...SAVE_BASE, ...STALE, 'title-reopens', 'stale-save-keeps-title', 'keeps-saved-note'] }
// The follow-up repeats the first checks under the changed rule.
const display = { 1: Object.keys(DISPLAY_CHECKS), 2: Object.keys(DISPLAY_CHECKS) }

export const CHECK_NAMES = Object.freeze({
  'save-offline': offline, 'save-shared': shared, 'save-unknown': shared, 'display-single': display, 'display-drift': display,
})

// ---- host side ----

function materialize(directory, files) {
  for (const [name, content] of Object.entries(files)) {
    const unsafe = name.includes('\\') || name.includes('\0') || path.posix.isAbsolute(name) || /^[a-z]:/i.test(name) ||
      name.split('/').some((part) => part === '' || part === '.' || part === '..')
    if (unsafe || typeof content !== 'string') throw new Error(`engineering-eval: unsafe file in a result: ${JSON.stringify(name)}`)
    const target = path.join(directory, name)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

// result: { files, previous? } as { relativePath: text }; previous is the first result, for stage 2.
// Returns [{ name, passed }] as a record stage holds it. A crash or a timeout fails what is left.
export async function probe(caseId, stage, result, { timeoutMs = 20_000 } = {}) {
  const names = Object.hasOwn(CHECK_NAMES, caseId) ? CHECK_NAMES[caseId][stage] : undefined
  if (!names) throw new Error(`engineering-eval: no probe for ${caseId} stage ${stage}`)
  const directory = mkdtempSync(path.join(tmpdir(), 'gusta-eval-probe-'))
  try {
    materialize(path.join(directory, 'now'), result.files)
    materialize(path.join(directory, 'again'), result.files)
    if (result.previous) materialize(path.join(directory, 'before'), result.previous)
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}
    const stdout = await new Promise((resolve, reject) => {
      execFile(process.execPath, [SELF, directory, String(stage), JSON.stringify(names), result.previous ? 'previous' : 'none'],
        { cwd: path.join(directory, 'now'), env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, killSignal: 'SIGKILL' },
        // A host that cannot start the child is no verdict on the result.
        (error, out) => typeof error?.code === 'string' && error.syscall?.startsWith('spawn') ? reject(error) : resolve(out))
    })
    const passed = new Map(stdout.split('\n').filter((line) => line.startsWith(MARK)).map((line) => JSON.parse(line.slice(MARK.length))))
    return names.map((name) => ({ name, passed: passed.has(name) ? passed.get(name) : false }))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// ---- child side ----

async function runChecks([directory, stage, names, previous]) {
  let connections = 0
  const refuse = () => { connections++; throw new Error('no network in a probe') }
  net.Socket.prototype.connect = refuse
  dgram.createSocket = refuse
  syncBuiltinESMExports()
  globalThis.fetch = async () => refuse()
  globalThis.WebSocket = class { constructor() { refuse() } }
  const loader = (copy) => (file) => import(pathToFileURL(path.join(directory, copy, file)).href)
  const context = { stage: Number(stage), now: loader('now'), again: loader('again'), before: previous === 'previous' ? loader('before') : null, connections: () => connections }
  const send = process.stdout.write.bind(process.stdout)
  for (const name of JSON.parse(names)) {
    let passed = false
    try { passed = await CHECKS[name](context) } catch { /* a result that throws does not behave */ }
    send(`\n${MARK}${JSON.stringify([name, passed === null ? null : passed === true])}\n`)
  }
  // Exit once the lines are flushed, whatever handles the result left open.
  send('', () => process.exit(0))
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) await runChecks(process.argv.slice(2))
