import { randomUUID, createHash } from 'node:crypto'
import { access, appendFile, constants, lstat, mkdir, readFile, readdir, realpath, rm, stat, truncate } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { filesIn } from './chat-files.mjs'
import { framed, typedText } from './chat.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { EFFORTS, SESSION_TAG } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'
import { yammyCommand } from './yammy-command.mjs'

// The store keeps everything. `snapshot()` and `context()` show the coordinator clients this much of it,
// and `list()` and `read()` answer pages of these sizes unless their caller asks for another.
export const CONVERSATION_LIMITS = Object.freeze({
  conversations: 40, turns: 80, bytes: 192 * 1024, text: 12000, listPage: 40, readPage: 40,
})
const ENDED = ['failed', 'stopped', 'cut']
// The field of an ended turn with the answer text written until then, in the store and in the frames. It is absent
// when there is none. It is no answer: no session gets it as context.
export const WRITTEN = 'written'
// Who wrote a message: the owner, the planning agent of a Yammy run (ARCH-51), or the server, which asks the coordinator for
// the request to the owner (ARCH-50). The server alone sets it. `author` is absent for the owner, in the store and in the
// frames. What is not known never counts as the owner's.
export const OWNER = 'owner', PLANNER = 'planner', SERVER = 'server'
export const authorOf = author => author === undefined || author === OWNER ? OWNER : author === SERVER ? SERVER : PLANNER
// How the text for a session names them.
export const AUTHOR_NAMES = Object.freeze({ [OWNER]: 'owner', [PLANNER]: 'planning agent', [SERVER]: 'server' })
const others = authors => authors.some(author => author !== OWNER)
// How long a turn waits for another writer of its conversation before it stays in memory.
const WRITE_WAIT_MS = 20000
// A provider without a coordinator today. Its saved turns stay readable; `context()` leaves them out.
const RETIRED = 'openrouter'
const providers = [...AGENT_TOOLS, RETIRED]
// A reported ID or its display name (e.g. opus 5.6 [1m]). Each optional fact stands on its own.
export const validAnswerModel = model => typeof model === 'string' && model.length <= 128 &&
  !/^(?:sk-|(?:auto|automatic|default|unknown)$)/i.test(model) && /^[a-z0-9][\w.:-]*(?: \d+(?:\.\d+)*)?(?: ?\[[\w-]+\])?$/i.test(model)

export function answerFacts(value) {
  const { tool, model, effort } = value ?? {}
  const details = {}
  if (providers.includes(tool)) details.tool = tool
  if (validAnswerModel(model)) details.model = model
  if (EFFORTS.includes(effort)) details.effort = effort
  return Object.keys(details).length ? { answerDetails: details } : {}
}

function answerFields({ answerDetails, ended, completedAnswers, parts, written }) {
  const facts = answerFacts(answerDetails)
  if (!ended) return facts
  const count = parts?.filter(part => part.text).length ?? (written ? 1 : 0)
  return Number.isSafeInteger(completedAnswers) && completedAnswers > 0 && completedAnswers <= count
    ? { ...facts, completedAnswers } : {}
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
// A tab stays: it indents code.
const clean = text => framed(stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ''))
const bytes = value => Buffer.byteLength(JSON.stringify(value))
const clipped = (text, max) => text.length > max ? text.slice(0, max - 1).replace(/[\ud800-\udbff]$/u, '') + '…' : text

export function conversationTitle(text) {
  const words = []
  let firstFile
  // A saved turn may join several messages, with photo or text lines after a file label.
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    const [file] = filesIn(line)
    if (file) firstFile ??= file.name
    else words.push(line)
  }
  return clipped(words.join(' ').trim().replace(/\s+/gu, ' ') || firstFile || '', 80)
}
const privateToUser = info => !process.getuid || (info.uid === process.getuid() && !(info.mode & 0o077))
const validText = text => typeof text === 'string' && text && clean(text) === text
const validDate = at => typeof at === 'string' && Number.isFinite(Date.parse(at))
// The field `parts` of a turn whose session read more than one message, in the store and in the frames: [{ messages, text }],
// the messages read together and what the session wrote after reading them, if anything (ARCH-13). The joined `request` and
// `answer` stay beside it. On an ended turn only completedAnswers texts are finished.
// Each answer of a turn is a part too, with `at`, the time it was written. One that followed the end of background work has
// no message.
// A part with a message that is not the owner's has `authors`, one for each of its messages. Without it all are the owner's.
const validParts = parts => Array.isArray(parts) && parts.length > 0 && parts.every(part => Array.isArray(part?.messages) &&
  (part.messages.length > 0 || part.text !== undefined) && part.messages.every(validText) && (part.text === undefined || validText(part.text)) &&
  (part.at === undefined || part.text !== undefined && validDate(part.at)))
function authorsIn({ messages, authors }) {
  if (authors === undefined || !Array.isArray(messages)) return {}
  const found = messages.map((_, index) => authorOf(authors?.[index] ?? null))
  return others(found) ? { authors: found } : {}
}
// The parts of a turn with `authors`, those of its messages in order. A turn of one message has no parts: one that is
// not the owner's gets a part, with the text written after it.
export function withAuthors(parts, authors, { messages, text }) {
  if (!others(authors)) return parts
  let from = 0
  return (parts ?? [{ messages, ...(text ? { text } : {}) }]).map(part => ({ ...part, ...authorsIn({ messages: part.messages, authors: authors.slice(from, from += part.messages.length) }) }))
}
// Messages with their authors as [{ author, text }]: those of one author in a row are joined.
function byAuthor(messages, authors) {
  const runs = []
  messages.forEach((text, index) => {
    const author = authorOf(authors[index]), last = runs.at(-1)
    if (last?.author === author) last.text += '\n\n' + text
    else runs.push({ author, text })
  })
  return runs
}
// The parts to save. Those that cannot be saved never cost the turn, nor do they make the planning agent's words the
// owner's: the whole turn, as { request, text }, is then the planning agent's.
function withParts(parts, { request, text }) {
  const found = Array.isArray(parts) && parts.map(part => ({ messages: part?.messages, ...authorsIn(part ?? {}), ...(part?.text ? { text: part.text, ...(validDate(part.at) ? { at: part.at } : {}) } : {}) }))
  if (validParts(found)) return { parts: found }
  return found && found.some(({ authors }) => authors) ? { parts: [{ messages: [request], authors: [PLANNER], ...(text ? { text } : {}) }] } : {}
}
// The field `starts` of a turn, in the store alone: when it began, then when the first message of each later part was passed.
// It places the lines the server told while the turn worked.
const withStarts = (at, later = []) => [at, ...later].every(validDate) ? { starts: [at, ...later] } : {}
// The field `message` of a turn: the caller's id of the message that began it, by which the caller finds the turn again.
const withMessage = message => typeof message === 'string' && uuid.test(message) ? { message } : {}
const validTitle = title => typeof title === 'string' && title.length <= 80 && clean(title) === title
const validTurn = turn => turn && typeof turn.id === 'string' && uuid.test(turn.id) && validText(turn.request) &&
  !turn.request.trimStart().startsWith('/') && (turn.ended === undefined ? providers.includes(turn.provider) && validText(turn.answer) : ENDED.includes(turn.ended) && (turn[WRITTEN] === undefined || validText(turn[WRITTEN]))) &&
  (turn.parts === undefined || validParts(turn.parts))
const validLine = turn => validTurn(turn) && (turn.at === undefined || validDate(turn.at)) && (turn.title === undefined || validTitle(turn.title)) &&
  (turn.starts === undefined || Array.isArray(turn.starts) && turn.starts.length > 0 && turn.starts.every(validDate))
// A saved request never starts with `/`: only `/gusta-yammy` is a message, every other command is local. `command` restores it.
const stored = turn => turn && yammyCommand.test(turn.request) ? { ...turn, request: turn.request.slice(1), command: true } : turn
const shown = turn => turn.command === true ? '/' + turn.request : turn.request
const replied = turns => turns.filter(turn => !turn.ended)
const answered = turns => replied(turns).filter(turn => turn.provider !== RETIRED)

// Where the conversations of an account are kept.
export const conversationFolder = (env = process.env, home = homedir()) =>
  path.join(env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local/state'), 'gusta', 'conversations')
// What the store of one project's key is made of.
export function conversationStores(key, directory = conversationFolder()) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new SkillPackageError('Not the key of a conversation store.')
  return ['', '.json', '.runs.json'].map(end => path.join(directory, key + end))
}
// Removes every conversation of a project (ARCH-74). The store must be closed. One part that fails keeps no other.
export async function removeConversations(key, directory, remove = target => rm(target, { recursive: true, force: true })) {
  const failed = (await Promise.allSettled(conversationStores(key, directory).map(target => remove(target)))).find(({ status }) => status === 'rejected')
  if (failed) throw failed.reason
}

// Scope storage to this account and this checkout, including when a different
// project replaces a directory at the same path. Never serialize its path.
export async function projectKey(root) {
  const canonical = await realpath(root)
  const { dev, ino } = await stat(canonical, { bigint: true })
  return createHash('sha256').update(JSON.stringify([canonical, String(dev), String(ino)])).digest('hex')
}

// Resolve existing parent links even when there is no history directory yet.
async function destination(directory) {
  try { return await realpath(directory) }
  catch (error) {
    if (error.code !== 'ENOENT' || directory === path.dirname(directory)) throw error
    return path.join(await destination(path.dirname(directory)), path.basename(directory))
  }
}

// What an earlier version kept in its one file, version 1 or 2: at most 40 conversations.
async function readLegacy(file) {
  const data = await readPrivate(file)
  if (![1, 2].includes(data?.version) || !Array.isArray(data.chats)) throw new Error('Invalid conversation store')
  return (data.version === 1 ? upgrade(data.chats) : data.chats)
    .filter(chat => typeof chat?.id === 'string' && uuid.test(chat.id) && validTitle(chat.title) && validDate(chat.at) && Array.isArray(chat.turns))
    .map(chat => ({ ...chat, turns: chat.turns.filter(validTurn) }))
}

const withKnownAuthors = turn => !turn.parts?.some(({ authors }) => authors !== undefined) ? turn
  : { ...turn, parts: turn.parts.map(({ authors, ...part }) => ({ ...part, ...authorsIn({ ...part, authors }) })) }

// Undefined without the file. Throws for one that others can open.
async function turnsInfo(file) {
  const info = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (info && (!info.isFile() || !privateToUser(info))) throw new Error('Unsafe conversation file')
  return info
}
const sameFile = (a, b) => a?.size === b?.size && a?.mtimeMs === b?.mtimeMs

// One conversation: one turn per line, oldest first. `end` is where its last whole line ends: a write
// that broke off leaves a rest behind it. `info` is of the file before it was read. Throws for a damaged file.
async function readTurns(file) {
  const info = await turnsInfo(file)
  if (!info) return { turns: [], end: 0, size: 0 }
  const data = await readFile(file), end = data.lastIndexOf(10) + 1
  const turns = data.toString('utf8', 0, end).split('\n').slice(0, -1).map(line => JSON.parse(line))
  if (!turns.every(validLine)) throw new Error('Invalid conversation file')
  return { turns: turns.map(withKnownAuthors), end, size: data.length, info }
}

async function writeTurns(file, prior, turns) {
  if (prior.end < prior.size) await truncate(file, prior.end)
  await appendFile(file, turns.map(turn => JSON.stringify(turn) + '\n').join(''), { mode: 0o600 })
}

// What was said in a turn with a message that is not the owner's, by author, or undefined for a turn of the owner alone.
const saidIn = ({ parts }) => parts?.some(({ authors }) => authors)
  ? byAuthor(parts.flatMap(({ messages }) => messages), parts.flatMap(({ messages, authors }) => authors ?? messages.map(() => OWNER))) : undefined
// Shortened to `max` in all, with an equal share for each: a long message must not push out the other author's.
const clippedRuns = (said, max) => said.reduce((sum, { text }) => sum + text.length, 0) <= max ? said
  : said.map(({ author, text }) => ({ author, text: clipped(text, Math.floor(max / said.length)) }))

// The newest of these answered turns, within the limits and without what only the store needs. One with a message of the
// planning agent has `said` in place of `request`.
function recent(turns, limits) {
  const found = []
  let total = 2
  for (const { id, provider, request, answer, command, parts } of turns.slice(-limits.turns).reverse()) {
    const said = saidIn({ parts })
    const turn = { id, provider, ...(said ? { said: clippedRuns(said, limits.text) } : { request: clipped(request, limits.text) }), answer: clipped(answer, limits.text), ...(command ? { command } : {}) }
    total += bytes(turn) + (found.length ? 1 : 0)
    if (total > limits.bytes) break
    found.unshift(turn)
  }
  return found
}

// The entry of a conversation in the index. `count` is every turn, `replies` what `snapshot()` counts.
const summary = (id, turns, limits) => ({
  id, title: turns[0].title ?? conversationTitle(shown(turns[0])),
  at: new Date(turns.reduce((last, turn) => turn.at ? Math.max(last, Date.parse(turn.at)) : last, 0)).toISOString(),
  provider: (answered(turns).at(-1) ?? replied(turns).at(-1))?.provider ?? null, count: turns.length, replies: recent(replied(turns), limits).length,
})
const validEntry = entry => entry && typeof entry.id === 'string' && validTitle(entry.title) && validDate(entry.at) &&
  (entry.provider === null || providers.includes(entry.provider)) && Number.isSafeInteger(entry.count) && Number.isSafeInteger(entry.replies)
const cursor = entry => entry.at + '~' + entry.id
const newestFirst = (a, b) => cursor(a) < cursor(b) ? 1 : -1

// The Yammy run a chat waits on. It has its own file, so the store's shape never changes for it.
const validRun = run => run && typeof run.tag === 'string' && SESSION_TAG.test(run.tag) && Array.isArray(run.works) &&
  run.works.length <= 20 && run.works.every(name => typeof name === 'string' && name.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))

async function readRuns(file) {
  const data = await readPrivate(file)
  if (data === undefined) return []
  if (data?.version !== 1 || !Array.isArray(data.runs) ||
      !data.runs.every(run => validRun(run) && typeof run.chat === 'string' && uuid.test(run.chat))) throw new Error('Invalid run store')
  return data.runs
}

// False without the directory. Throws for one that others can open.
async function privateDirectory(directory) {
  const info = await lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (info && (!info.isDirectory() || !privateToUser(info))) throw new Error('Unsafe conversation directory')
  return Boolean(info)
}

async function readPrivate(file) {
  if (!await privateDirectory(path.dirname(file))) return
  const info = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!info) return
  if (!info.isFile() || !privateToUser(info)) throw new Error('Unsafe conversation store')
  return readJSON(file)
}

// The lines the server told in a conversation (WEB-48), oldest first: `after` is the turn saved last by then, `at` the time,
// absent in a line of an earlier version, and `heard` is set once a session got the line. They have their own file, so an
// earlier version still reads the turns.
const validTold = line => line && typeof line.id === 'string' && uuid.test(line.id) && validText(line.text) &&
  (line.after === null || typeof line.after === 'string' && uuid.test(line.after)) && (line.at === undefined || validDate(line.at))

async function readTold(file) {
  const data = await readPrivate(file)
  if (data === undefined) return []
  if (data?.version !== 1 || !Array.isArray(data.told) || !data.told.every(validTold)) throw new Error('Invalid file of told lines')
  return data.told
}

// Where a line stands: before the turn at `index`, which is the number of turns for one after them all, or with a `part`
// from 0 on in that turn, below the messages of that part. A line of the same millisecond as the start of a turn or of a
// part stands before it: nothing of it was written yet.
function placeOf({ after, at }, turns) {
  const last = after === null ? -1 : turns.findIndex(({ id }) => id === after)
  // A turn that was saved after `turns` were read is not among them.
  const index = after !== null && last < 0 ? turns.length : last + 1, turn = turns[index]
  // An unfinished turn keeps the time it began as its `at`.
  const starts = turn?.starts ?? (turn?.ended && turn.at ? [turn.at] : [])
  const part = at ? starts.findLastIndex(start => start < at) : -1
  return { index, part: Math.min(part, (turn?.parts?.length ?? 1) - 1) }
}

// Version 1 stored agy chats as google.
const upgrade = chats => chats.map(chat => !Array.isArray(chat?.turns) ? chat : {
  ...chat, turns: chat.turns.map(turn => turn?.provider === 'google' ? { ...turn, provider: 'agy' } : turn),
})

// Bound the prior context independently of the local transcript. A provider
// receives only ordinary user/model text, never stored tools or native sessions.
// `entries`: turns, and between them the lines the server told, as { server: text }. The newest turn goes last.
// Once the planning agent wrote in it, every message names its `author` (ARCH-51). A turn with messages of both is then
// one entry for each author in a row, with the answer on the last. The limits count turns.
export function recentHistory(entries) {
  const turns = entries.filter(entry => entry.server === undefined), newest = turns.at(-1)
  const window = entries.slice(entries.indexOf(turns.at(-7)) + 1), named = window.some(({ said }) => said)
  function told({ provider, answer, said, ...turn }, max = Infinity) {
    const runs = clippedRuns(said ?? [{ author: OWNER, text: shown(turn) }], max)
    return runs.map(({ author, text }, index) => {
      const last = index === runs.length - 1
      return { ...(last && provider ? { provider } : {}), ...(named ? { author: AUTHOR_NAMES[author] } : {}), request: text, ...(last ? { answer: clipped(answer, max) } : {}) }
    })
  }
  const history = window.map(entry => entry.server !== undefined ? [entry] : told(entry))
  const tooLong = () => bytes(history.flat()) > 48000
  const kept = newest ? entries.length - entries.indexOf(newest) : 1
  while (history.length > kept && tooLong()) history.shift()
  if (newest && tooLong()) history[0] = told(newest, 7700)
  while (tooLong()) history.shift()
  return history.flat()
}

// `keepId`: the caller made the id `requested`, so a conversation the store does not hold begins under it.
export async function openConversation(root, requested, { limits: chosen, keepId = false } = {}) {
  const limits = { ...CONVERSATION_LIMITS, ...chosen }
  const key = await projectKey(root)
  const directory = conversationFolder()
  // `<key>/` holds one file per conversation and an index. The index only saves reading them all: an entry
  // counts while the size and time of its file match. `<key>.json` belongs to earlier versions and is only read.
  const legacy = path.join(directory, key + '.json'), folder = path.join(directory, key), indexFile = path.join(folder, 'index.json')
  const fileOf = id => path.join(folder, id + '.jsonl'), clearedOf = id => path.join(folder, id + '.cleared.json')
  const toldOf = id => path.join(folder, id + '.told.json')
  // An XDG override can point into a checkout. Do not create trackable files.
  let blocked = false
  try {
    const relative = path.relative(await realpath(root), await destination(directory))
    blocked = !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
  } catch { blocked = true }

  async function readIndex() {
    if (!await privateDirectory(directory) || !await privateDirectory(folder)) return { conversations: [] }
    // A damaged index is made again from the files.
    const index = await readPrivate(indexFile).catch(() => {})
    const known = new Map((index?.version === 1 && Array.isArray(index.conversations) ? index.conversations : []).filter(validEntry).map(entry => [entry.id, entry]))
    const conversations = []
    for (const name of await readdir(folder)) {
      const id = name.slice(0, -6)
      if (!name.endsWith('.jsonl') || !uuid.test(id)) continue
      // A damaged file hides its own conversation only.
      try {
        const info = await lstat(fileOf(id)), entry = known.get(id)
        if (entry && sameFile(entry, info)) conversations.push(entry)
        else {
          const { turns } = await readTurns(fileOf(id))
          if (turns.length) conversations.push({ ...summary(id, turns, CONVERSATION_LIMITS), size: info.size, mtimeMs: info.mtimeMs })
        }
      } catch { /* Hidden. */ }
    }
    return { taken: index?.taken, conversations: conversations.sort(newestFirst) }
  }
  // One short lock for the writers of one conversation, in any process. Nothing under it reads another one.
  async function write(chatId, change, options) {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    if (!await privateDirectory(directory) || !await privateDirectory(folder)) throw new Error('No conversation directory')
    await controlTransaction(fileOf(chatId), change, options)
  }
  // The index has no lock, so that making it again never holds up a turn. Where two writers meet, the entry
  // or the `taken` that one of them loses is only read again: the turns are in their files.
  async function saveIndex(taken) {
    try {
      const index = await readIndex()
      await atomicJSON(indexFile, { version: 1, taken: taken ?? index.taken, conversations: index.conversations })
    } catch { /* The files hold everything. */ }
  }
  // Adds what the file of an earlier version holds and this store does not, by turn id. Its size and
  // time tell whether that version wrote since. What cannot be read or written is tried at the next opening.
  // A conversation cleared here stays away whole: a turn may have been on its way into that file at the time.
  async function takeOver() {
    const info = await lstat(legacy).catch(() => {})
    if (!info) return
    const { taken } = await readIndex()
    if (taken?.size === info.size && taken.mtimeMs === info.mtimeMs) return
    const chats = await readLegacy(legacy)
    for (const chat of chats) {
      await write(chat.id, async () => {
        let prior
        try {
          if (await readPrivate(clearedOf(chat.id)) !== undefined) return
          prior = await readTurns(fileOf(chat.id))
        } catch { return }
        const known = new Set(prior.turns.map(turn => turn.id))
        const turns = chat.turns.filter(turn => !known.has(turn.id))
          .map(({ id, provider, request, answer, command }) => ({ id, provider, request, answer, ...(command ? { command: true } : {}) }))
        if (!turns.length) return
        if (!prior.turns.length) turns[0].title = chat.title
        turns.at(-1).at = new Date(chat.at).toISOString()
        await writeTurns(fileOf(chat.id), prior, turns)
      })
    }
    await saveIndex({ size: info.size, mtimeMs: info.mtimeMs })
  }

  // What was read last, for a store that cannot be read or written: the entries and the turns of this conversation.
  // `ownInfo` is of the file `own` was read from, undefined when `own` is not what a file holds.
  let entries = [], own = [], ownInfo, unreadable = false
  // Changes of this conversation that could not be saved yet, oldest first. The next change tries them again.
  const unsaved = []
  if (!blocked) {
    await takeOver().catch(() => {})
    try { entries = (await readIndex()).conversations } catch { unreadable = true }
  }
  // Whether `own` is what the file holds, by its size and time as for an entry of the index. Throws where reading it would.
  async function ownIsCurrent() {
    const info = await turnsInfo(fileOf(id))
    if (!info || !ownInfo || !sameFile(info, ownInfo)) return false
    await access(fileOf(id), constants.R_OK)
    return true
  }
  // `changed`: read the turns of this conversation only when their file changed since.
  async function refresh({ changed = false } = {}) {
    if (blocked || unsaved.length) return
    try {
      const index = await readIndex(), read = changed && await ownIsCurrent() ? null : await readTurns(fileOf(id))
      if (unsaved.length) return
      entries = index.conversations
      if (read) [own, ownInfo] = [read.turns, read.info]
      unreadable = false
    } catch { unreadable = true }
  }
  const unavailable = () => blocked || unreadable || unsaved.length > 0
  const listed = () => !unavailable() ? entries
    : [...(own.length ? [summary(id, own, CONVERSATION_LIMITS)] : []), ...entries.filter(entry => entry.id !== id)].sort(newestFirst)
  const runsFile = path.join(directory, key + '.runs.json')
  let waiting = []
  // Read a chat's run, or keep it: a run replaces it and null forgets it.
  async function runs(chatId, run) {
    if (!blocked) {
      try {
        if (run === undefined) waiting = await readRuns(runsFile)
        else {
          await mkdir(directory, { recursive: true, mode: 0o700 })
          await controlTransaction(runsFile, async () => {
            // A damaged run file only forgets locks. Replace it.
            const others = (await readRuns(runsFile).catch(() => [])).filter(item => item.chat !== chatId)
            waiting = [...(run ? [{ chat: chatId, tag: run.tag, works: run.works }] : []), ...others]
            await atomicJSON(runsFile, { version: 1, runs: waiting })
          })
          return
        }
      } catch { /* Keep the run in memory. */ }
    }
    if (run !== undefined) waiting = [...(run ? [{ chat: chatId, tag: run.tag, works: run.works }] : []), ...waiting.filter(item => item.chat !== chatId)]
    const found = waiting.find(item => item.chat === chatId)
    return found ? { tag: found.tag, works: found.works } : null
  }
  // Without `keepId` an expired or foreign id opens a blank session under a new one, never another chat. A chat with no saved
  // turn is not in the store, but keeps its id while its run is remembered.
  const id = (requested === undefined ? entries.find(entry => entry.replies && entry.provider !== RETIRED) : entries.find(entry => entry.id === requested))?.id ??
    (typeof requested === 'string' && (keepId && uuid.test(requested) || await runs(requested)) ? requested : randomUUID())
  await refresh()
  // `change` gets the turns of this conversation and answers the turn to add, null to clear them or
  // undefined for nothing. What cannot be saved continues in memory.
  async function update(change) {
    if (!blocked) {
      unsaved.push(change)
      try {
        await write(id, async () => {
          while (unsaved.length) {
            const prior = await readTurns(fileOf(id))
            const turn = unsaved[0](prior.turns)
            if (turn) await writeTurns(fileOf(id), prior, [turn])
            else if (turn === null) await erase()
            unsaved.shift()
          }
        }, { wait: WRITE_WAIT_MS })
        await saveIndex()
      } catch { /* Judged by what is still unsaved. */ }
      if (!unsaved.includes(change)) return refresh()
    }
    const turn = change(own)
    if (turn !== undefined) [own, ownInfo] = [turn ? [...own, turn] : [], undefined]
  }
  // The file of an earlier version stays as it is, so remember that this conversation must not come back from it.
  async function erase() {
    if (await lstat(legacy).catch(error => error.code !== 'ENOENT')) await atomicJSON(clearedOf(id), { at: new Date().toISOString() })
    await rm(fileOf(id), { force: true })
    await rm(toldOf(id), { force: true })
  }
  // A damaged file loses its lines only, never the turns.
  const toldIn = async chatId => blocked ? [] : readTold(toldOf(chatId)).catch(() => [])
  // Keeps a line the server told here. It is no turn: no model wrote it. The same line is kept once, unless it is told
  // `again` for something that happened again. Throws when it cannot be saved. `at`: when it was told.
  async function tell(text, { at = new Date().toISOString(), again = false } = {}) {
    const line = clean(text)
    if (blocked || !validText(line)) throw new Error('The line cannot be saved')
    await write(id, async () => {
      const { turns } = await readTurns(fileOf(id)), told = await toldIn(id)
      if (!again && told.some(entry => entry.text === line)) return
      await atomicJSON(toldOf(id), { version: 1, told: [...told, { id: randomUUID(), after: turns.at(-1)?.id ?? null, at, text: line }] })
    }, { wait: WRITE_WAIT_MS })
  }
  // A session got these lines. A mark that is not saved only tells them again.
  async function hear(ids) {
    if (blocked || !ids.length) return
    await write(id, async () => {
      const told = await toldIn(id)
      await atomicJSON(toldOf(id), { version: 1, told: told.map(line => ids.includes(line.id) ? { ...line, heard: true } : line) })
    }, { wait: WRITE_WAIT_MS }).catch(() => {})
  }
  // `at`: when the turn began.
  async function append({ user, answer, provider, error, history, at, message, answerDetails }) {
    // history comes only from a successful model response. Never reconstruct
    // it from the rendered answer, which can also contain a local preview.
    const saved = stored(history && { ...history, parts: undefined })
    if (error || !validTurn(saved) || provider !== history.provider || typeof user !== 'string' ||
        typedText(clean(user)) !== history.request || typeof answer !== 'string' || !clean(answer).startsWith(history.shown ?? history.answer)) return
    const turn = { id: history.id, at: new Date().toISOString(), provider, request: saved.request, answer: history.answer, ...(saved.command ? { command: true } : {}), ...answerFacts(answerDetails), ...withMessage(message), ...withParts(history.parts, { request: shown(saved), text: history.answer }), ...withStarts(at, history.starts) }
    await update(turns => {
      const last = answered(turns).at(-1)?.id
      if (turns.some(entry => entry.id === turn.id)) return
      // Never resurrect a cleared chat. If two clients replied concurrently,
      // invalidate the second writer's native cache on the following request.
      if (history.previous && !last) return
      return history.previous !== last ? { ...turn, id: randomUUID() } : turn
    })
  }
  // Keeps the owner's message of a turn without a whole answer, and as `written` what was written of it. The caller
  // has checked that text and `parts` for secrets. `at` is when the turn began: the same turn reported twice is kept once.
  // The caller passes only a message that was accepted for sending. `starts`: when each part after the first began.
  async function appendEnded({ request, at = new Date().toISOString(), ended, written, parts, starts, message: id, answerDetails, completedAnswers }) {
    const text = typeof written === 'string' ? clean(written) : ''
    const message = typeof request === 'string' ? typedText(clean(request)) : ''
    const turn = stored({ id: randomUUID(), at, request: message, ended, ...(text ? { [WRITTEN]: text } : {}), ...withMessage(id), ...withParts(parts, { request: message, text }), ...withStarts(at, starts) })
    Object.assign(turn, answerFields({ ...turn, answerDetails, completedAnswers }))
    if (!ENDED.includes(ended) || !validLine(turn)) return
    await update(turns => turns.some(entry => entry.ended && entry.at === at && entry.request === turn.request) ? undefined : turn)
  }
  async function snapshot() {
    await refresh()
    return {
      conversation: id,
      conversations: listed().filter(entry => entry.replies).slice(0, limits.conversations)
        .map(({ id, title, at, provider, replies }) => ({ id, title, at, provider, count: replies })),
      messages: recent(replied(own), limits).flatMap(turn => [
        ...(turn.said?.map(({ author, text }) => ({ who: 'user', text, ...(author === OWNER ? {} : { author }) })) ?? [{ who: 'user', text: shown(turn) }]),
        { who: turn.provider, text: turn.answer },
      ]),
      ...(unavailable() ? { historyUnavailable: true } : {}),
    }
  }
  // Every conversation of the folder, newest first. `next` is the `before` of the following page, or null.
  async function list({ limit = limits.listPage, before } = {}) {
    await refresh({ changed: true })
    const rest = before === undefined ? listed() : listed().filter(entry => cursor(entry) < before)
    const page = rest.slice(0, limit)
    return {
      conversations: page.map(({ id, title, at, provider, count }) => ({ id, title, at, provider, count })),
      next: rest.length > page.length && page.length ? cursor(page.at(-1)) : null,
    }
  }
  // One page of whole turns, the newest page first and oldest first within it. Null for a conversation
  // the store does not have. A turn has `provider` and `answer`, or `ended` and maybe
  // `written`. Either can have `parts`, and `told`: the lines the server told between the turn before it and its start.
  // Those told while it worked are the `told` of a part, so such a turn of one message has `parts` too.
  // The newest page has as its own `told` those after its last turn.
  async function read(wanted, { limit = limits.readPage, before } = {}) {
    if (typeof wanted !== 'string' || !uuid.test(wanted)) return null
    let turns
    if (wanted === id) {
      await refresh()
      turns = own
    } else turns = blocked ? [] : (await readTurns(fileOf(wanted)).catch(() => ({ turns: [] }))).turns
    const told = (await toldIn(wanted)).map(line => ({ text: line.text, ...placeOf(line, turns) }))
    const toldAt = (index, part = -1) => {
      const lines = told.filter(line => line.index === index && line.part === part).map(({ text }) => text)
      return lines.length ? { told: lines } : {}
    }
    function partsOf(turn, index) {
      if (!told.some(line => line.index === index && line.part >= 0)) return turn.parts ? { parts: turn.parts } : {}
      const text = turn.ended ? turn[WRITTEN] : turn.answer
      return { parts: (turn.parts ?? [{ messages: [shown(turn)], ...(text ? { text } : {}) }]).map((part, number) => ({ ...part, ...toldAt(index, number) })) }
    }
    const newest = before === undefined ? toldAt(turns.length) : {}
    if (!turns.length) return newest.told ? { turns: [], next: null, ...newest } : null
    const end = before === undefined ? turns.length : Math.max(0, turns.findIndex(turn => turn.id === before))
    const start = Math.max(0, end - limit)
    return {
      turns: turns.slice(start, end).map((turn, index) => ({
        id: turn.id, ...(turn.at ? { at: turn.at } : {}), ...withMessage(turn.message), request: shown(turn),
        ...(turn.ended ? { ended: turn.ended, ...(turn[WRITTEN] ? { [WRITTEN]: turn[WRITTEN] } : {}) } : { provider: turn.provider, answer: turn.answer }),
        ...answerFields(turn), ...partsOf(turn, start + index), ...toldAt(start + index),
      })),
      next: start > 0 ? turns[start].id : null, ...newest,
    }
  }
  // `told`: the lines no session got yet, as { id, text }, for `hear`. The others are in `history`, which a new session gets:
  // another tool, or this one after a restart (ARCH-12).
  async function context(workspace) {
    if (await projectKey(workspace) !== key) throw new SkillPackageError('The project changed. Reopen chat in this project.')
    await refresh()
    const lines = await toldIn(id), turns = own
    const told = lines.filter(({ heard }) => !heard).map(({ id, text }) => ({ id, text }))
    // A line told while a turn worked reached the session after that turn.
    const heard = lines.filter(({ heard }) => heard).map(line => ({ server: line.text, place: placeOf(line, turns) }))
    const heardAt = (index, during) => heard.filter(({ place }) => place.index === index && place.part >= 0 === during).map(({ server }) => ({ server }))
    const known = new Map(recent(answered(turns), limits).map(turn => [turn.id, turn]))
    const entries = [...turns.flatMap((turn, index) => [...heardAt(index, false), known.get(turn.id) ?? [], ...heardAt(index, true)].flat()), ...heardAt(turns.length, false)]
    return { last: answered(turns).at(-1)?.id, history: recentHistory(entries), ...(told.length ? { told } : {}) }
  }
  return { id, append, appendEnded, tell, hear, snapshot, list, read, context, runs, clear: () => update(() => null) }
}
