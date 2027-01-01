// Learned defaults (ARCH-39): a standing instruction the owner repeats in three conversations becomes a candidate
// to confirm, and a default only by the owner's answer. Both are files on the machine, never inside a checkout:
// the project's in the runtime directory of the Git common directory, those of every project beside the global taste.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { conversationOfEnv } from './env-names.mjs'
import { controlTransaction } from './loop-control.mjs'
import { machineFile } from './project-registry.mjs'
import { globalsHandedOver } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'
import { handOverStyle } from './answer-style.mjs'

export const LEARNED_LIMITS = { candidates: 12, defaults: 12, global: 12, line: 160, conversations: 3, expiryDays: 60 }
export const CONVERSATION_ENV = 'GUSTA_CONVERSATION'
// The ids that variable takes.
export const CONVERSATION_ID = /^[\w.:-]{1,80}$/
// The conversation a command runs in: the always-on server's variable, else the terminal's. undefined: none, as in the
// owner's own terminal.
export const conversationIn = (env = process.env) =>
  conversationOfEnv(env) ?? (CONVERSATION_ID.test(env[CONVERSATION_ENV] ?? '') ? env[CONVERSATION_ENV] : undefined)
export const learnedFile = runtime => path.join(runtime, 'learned.json')
// null in a project session of a server with the two users (ARCH-18): its home is the project user's, where the same
// path is no store of the server. Such a session reads and writes no default for every project.
export const globalLearnedFile = () => globalsHandedOver() ? null : machineFile('LEARNED.json')

const SCHEMA = 1

// A project session of a server with the two users cannot read the server's defaults for every project. The server
// hands their lines over in this variable, to read only: such a session still writes none (ARCH-18).
export const GLOBAL_DEFAULTS = 'GUSTA_GLOBAL_DEFAULTS'
export async function handOverDefaults(now = () => new Date()) {
  const file = globalLearnedFile()
  if (file === null) return {}
  const { defaults } = await read(file, now, { tolerant: true })
  // The writing style of every project goes along, names only (ARCH-70).
  return { [GLOBAL_DEFAULTS]: JSON.stringify(defaults.map(item => item.line)), ...await handOverStyle() }
}
// The handed lines, in such a session alone.
export function handedDefaults(env = process.env) {
  if (!globalsHandedOver()) return []
  let lines
  try { lines = JSON.parse(env[GLOBAL_DEFAULTS] ?? '[]') } catch { return [] }
  return Array.isArray(lines) ? lines.filter(line => typeof line === 'string' && line && line.length <= LEARNED_LIMITS.line).slice(0, LEARNED_LIMITS.global) : []
}
const DAY = 86400000
const DENIED = new Set(['EACCES', 'EPERM', 'EROFS'])
const fail = (message, details) => { throw new SkillPackageError(message, details) }
const last = candidate => candidate.conversations.at(-1)?.at ?? ''
const oldestFirst = (a, b) => last(a).localeCompare(last(b))

// deps: { runtime, machine, now() -> Date, conversation, newId(), guard(text) throws on a credential }.
// `machine` is the file of every project, null where the session has none. Each default has the one the CLI uses.
const context = deps => ({
  file: learnedFile(deps.runtime), machine: deps.machine === undefined ? globalLearnedFile() : deps.machine,
  now: deps.now ?? (() => new Date()), newId: deps.newId ?? (() => randomUUID().slice(0, 8)),
  conversation: deps.conversation, guard: deps.guard ?? (() => {}),
})

async function read(file, now, { tolerant = false } = {}) {
  let doc
  if (file !== null) try { doc = JSON.parse(await readFile(file, 'utf8')) } catch (error) {
    if (error.code !== 'ENOENT' && !(tolerant && DENIED.has(error.code))) throw error
  }
  if (doc && doc.schemaVersion !== SCHEMA) fail('Unknown learned defaults format: ' + file)
  const expired = new Date(now().getTime() - LEARNED_LIMITS.expiryDays * DAY).toISOString()
  return {
    schemaVersion: SCHEMA, defaults: doc?.defaults ?? [],
    // A refused line stays past the expiry: dropping it would let it be asked again.
    candidates: (doc?.candidates ?? []).filter(candidate => candidate.refused || last(candidate) >= expired),
  }
}

async function write(file, doc) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + randomUUID()
  try {
    await writeFile(temporary, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(temporary, file)
  } finally { await rm(temporary, { force: true }) }
}

// One read-change-write of a scope's file. `change` returns [result, changed].
async function update(file, now, change) {
  return controlTransaction(file, async () => {
    const doc = await read(file, now)
    const [result, changed = true] = await change(doc)
    if (changed) await write(file, doc)
    return result
  })
}

// A project session under the two users writes no default for every project (ARCH-18): it has no machine file, and
// one it may not write refuses the same way.
async function updateGlobal(ctx, change) {
  const refuse = () => fail('This session cannot write a default for every project. The owner\'s press on the card or in the menu writes it.')
  if (ctx.machine === null) refuse()
  try { return await update(ctx.machine, ctx.now, change) } catch (error) {
    if (!DENIED.has(error.code)) throw error
    refuse()
  }
}

async function checked(ctx, text) {
  const line = String(text ?? '').replace(/\s+/gu, ' ').trim()
  if (!line) fail('Write the instruction as one line.')
  if ([...line].length > LEARNED_LIMITS.line) fail(`Shorten the line to ${LEARNED_LIMITS.line} characters or fewer.`)
  try { await ctx.guard(line) } catch { fail('The line holds a credential. Nothing was recorded: write the instruction without the value.') }
  return line
}

function conversationOf(ctx) {
  if (!ctx.conversation) fail(`This session has no conversation id (${CONVERSATION_ENV}), so a repeat cannot be counted per conversation. Nothing was recorded.`)
  return ctx.conversation
}

// Keeps the caps: a new candidate replaces the one repeated longest ago, refused ones go oldest first.
function cap(doc, keep) {
  for (const refused of [false, true]) {
    const group = doc.candidates.filter(candidate => Boolean(candidate.refused) === refused && candidate !== keep).sort(oldestFirst)
    const over = group.length + (keep && Boolean(keep.refused) === refused ? 1 : 0) - LEARNED_LIMITS.candidates
    const gone = new Set(group.slice(0, Math.max(0, over)))
    doc.candidates = doc.candidates.filter(candidate => !gone.has(candidate))
  }
}

// Counts the conversation once. The count that reaches the third marks the candidate as asked there.
function count(candidate, conversation, at) {
  if (candidate.refused) return { candidate, counted: false, ask: false }
  if (candidate.conversations.some(item => item.id === conversation)) return { candidate, counted: false, ask: false }
  candidate.conversations.push({ id: conversation, at })
  const ask = !candidate.asked && candidate.conversations.length >= LEARNED_LIMITS.conversations
  if (ask) candidate.asked = conversation
  return { candidate, counted: true, ask }
}

// `{ line }` records a new instruction (the same line again is a repeat), `{ repeat }` a repeat of a candidate.
export async function note(deps, { line, repeat } = {}) {
  const ctx = context(deps)
  if ((line === undefined) === (repeat === undefined)) fail('Give --line <text> for a new instruction or --repeat <id> for a repeat.')
  const conversation = conversationOf(ctx)
  const text = line === undefined ? undefined : await checked(ctx, line)
  return update(ctx.file, ctx.now, doc => {
    const at = ctx.now().toISOString()
    const existing = doc.candidates.find(candidate => repeat === undefined ? candidate.line === text : candidate.id === repeat)
    if (existing) {
      const result = count(existing, conversation, at)
      return [result, result.counted]
    }
    if (repeat !== undefined) fail('No candidate has this id. See gusta taste default list.')
    const candidate = { id: ctx.newId(), line: text, conversations: [], asked: null, refused: false }
    doc.candidates.push(candidate)
    const result = count(candidate, conversation, at)
    cap(doc, candidate)
    return [{ ...result, created: true }]
  })
}

const addDefault = (ctx, doc, scope, entry) => {
  const same = doc.defaults.find(item => item.line === entry.line)
  if (same) return [same, false]
  if (doc.defaults.length >= LEARNED_LIMITS[scope === 'global' ? 'global' : 'defaults']) {
    fail(`${scope === 'global' ? 'Every project' : 'This project'} already holds ${doc.defaults.length} defaults. Remove one first: gusta taste default remove <id>${scope === 'global' ? ' --global' : ''}.`)
  }
  const item = { id: entry.id ?? ctx.newId(), line: entry.line, at: ctx.now().toISOString(), conversations: entry.conversations ?? 0 }
  doc.defaults.push(item)
  return [item]
}

const dropCandidates = (ctx, match) => update(ctx.file, ctx.now, doc => {
  const before = doc.candidates.length
  doc.candidates = doc.candidates.filter(candidate => !match(candidate))
  return [null, doc.candidates.length !== before]
})

// The owner's yes: the candidate becomes a default of the project, or of every project.
export async function defaultConfirm(deps, { id, global = false } = {}) {
  const ctx = context(deps)
  const scope = global ? 'global' : 'project'
  if (global) {
    const candidate = (await read(ctx.file, ctx.now)).candidates.find(item => item.id === id)
    if (!candidate) fail('No candidate has this id. See gusta taste default list.')
    const item = await updateGlobal(ctx, doc => addDefault(ctx, doc, scope, { line: candidate.line, conversations: candidate.conversations.length }))
    await dropCandidates(ctx, item => item.id === id)
    return { scope, default: item }
  }
  return update(ctx.file, ctx.now, doc => {
    const candidate = doc.candidates.find(item => item.id === id)
    if (!candidate) fail('No candidate has this id. See gusta taste default list.')
    const [item] = addDefault(ctx, doc, scope, { line: candidate.line, conversations: candidate.conversations.length })
    doc.candidates = doc.candidates.filter(other => other !== candidate)
    return [{ scope, default: item }]
  })
}

// The owner's no: kept as refused, never counted or asked again.
export async function defaultRefuse(deps, { id } = {}) {
  const ctx = context(deps)
  return update(ctx.file, ctx.now, doc => {
    const candidate = doc.candidates.find(item => item.id === id)
    if (!candidate) fail('No candidate has this id. See gusta taste default list.')
    candidate.refused = true
    cap(doc, candidate)
    return [{ candidate }]
  })
}

// The owner's outright ask: a default without a candidate, also for a refused line.
export async function defaultAdd(deps, { line, global = false } = {}) {
  const ctx = context(deps)
  const text = await checked(ctx, line)
  const scope = global ? 'global' : 'project'
  if (global) {
    const item = await updateGlobal(ctx, doc => addDefault(ctx, doc, scope, { line: text }))
    await dropCandidates(ctx, candidate => candidate.line === text)
    return { scope, default: item }
  }
  return update(ctx.file, ctx.now, doc => {
    const [item, changed] = addDefault(ctx, doc, scope, { line: text })
    const before = doc.candidates.length
    doc.candidates = doc.candidates.filter(candidate => candidate.line !== text)
    return [{ scope, default: item }, changed !== false || doc.candidates.length !== before]
  })
}

// Deletes a default or a candidate by its id. Without `global` the project's file is looked at first.
export async function defaultRemove(deps, { id, global = false } = {}) {
  const ctx = context(deps)
  const take = scope => doc => {
    for (const kind of ['defaults', 'candidates']) {
      const index = doc[kind].findIndex(item => item.id === id)
      if (index >= 0) return [{ scope, kind: kind === 'defaults' ? 'default' : 'candidate', removed: doc[kind].splice(index, 1)[0] }]
    }
    return [null, false]
  }
  const found = (global ? null : await update(ctx.file, ctx.now, take('project'))) ??
    ((await read(ctx.machine, ctx.now, { tolerant: true })).defaults.some(item => item.id === id) ? await updateGlobal(ctx, take('global')) : null)
  return found ?? fail('No default or candidate has this id. See gusta taste default list.')
}

export async function defaultList(deps) {
  const ctx = context(deps)
  const project = await read(ctx.file, ctx.now)
  const global = await read(ctx.machine, ctx.now, { tolerant: true })
  return { defaults: { project: project.defaults, global: global.defaults }, candidates: project.candidates }
}

const day = at => String(at).slice(0, 10)

export function listText({ defaults, candidates }) {
  const lines = []
  for (const [scope, items] of [['project', defaults.project], ['every project', defaults.global]]) {
    for (const item of items) lines.push(`default · ${scope} · ${item.id} · ${item.line} · confirmed ${day(item.at)}`)
  }
  for (const item of candidates) {
    lines.push(`${item.refused ? 'refused' : 'candidate'} · ${item.id} · ${item.line} · ${item.conversations.length}/${LEARNED_LIMITS.conversations} conversations (${item.conversations.map(entry => day(entry.at)).join(', ')})`)
  }
  return lines.length ? lines.join('\n') : 'No learned defaults and no candidates.'
}

// What the answer to the record that counted the third conversation tells the coordinator.
export function askInstruction(candidate, { room = false } = {}) {
  if (room) return `The owner said this in ${LEARNED_LIMITS.conversations} conversations: "${candidate.line}". The room shows a card that asks whether it becomes a default. Ask nothing yourself.`
  return [
    `The owner said this in ${LEARNED_LIMITS.conversations} conversations: "${candidate.line}". Ask the owner once, now, whether it becomes a default, with these three answers:`,
    `- for this project: gusta taste default confirm ${candidate.id}`,
    `- for every project: gusta taste default confirm ${candidate.id} --global`,
    `- no: gusta taste default refuse ${candidate.id}`,
  ].join('\n')
}
