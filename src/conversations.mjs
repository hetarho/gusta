import { randomUUID, createHash } from 'node:crypto'
import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { yammyCommand } from './chat.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { SESSION_TAG } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'

const STORE = 2
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const clean = text => stripVTControlCharacters(text).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
const bytes = value => Buffer.byteLength(JSON.stringify(value))
const clipped = (text, max) => text.length > max ? text.slice(0, max - 1).replace(/[\ud800-\udbff]$/u, '') + '…' : text
const privateToUser = info => !process.getuid || (info.uid === process.getuid() && !(info.mode & 0o077))
const validTurn = turn => turn && typeof turn.id === 'string' && uuid.test(turn.id) && AGENT_TOOLS.includes(turn.provider) &&
  [turn.request, turn.answer].every(text => typeof text === 'string' && text && clean(text) === text) &&
  !turn.request.startsWith('/')
// A saved request never starts with `/`, so older clients keep reading the store. `command` restores it.
const stored = turn => turn && yammyCommand.test(turn.request) ? { ...turn, request: turn.request.slice(1), command: true } : turn
const shown = turn => turn.command === true ? '/' + turn.request : turn.request
const validChat = chat => chat && typeof chat.id === 'string' && uuid.test(chat.id) && typeof chat.title === 'string' &&
  chat.title.length <= 80 && clean(chat.title) === chat.title && typeof chat.at === 'string' && Number.isFinite(Date.parse(chat.at)) &&
  Array.isArray(chat.turns) && chat.turns.length && chat.turns.length <= 80 && bytes(chat.turns) <= 192 * 1024 &&
  chat.turns.every(validTurn)

// Scope storage to this account and this checkout, including when a different
// project replaces a directory at the same path. Never serialize its path.
async function projectKey(root) {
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

async function read(file) {
  const data = await readPrivate(file, 9 * 1024 * 1024)
  if (data === undefined) return []
  if (![1, STORE].includes(data?.version) || !Array.isArray(data.chats) || data.chats.length > 40) throw new Error('Invalid conversation store')
  const chats = data.version === 1 ? upgrade(data.chats) : data.chats
  if (!chats.every(validChat)) throw new Error('Invalid conversation store')
  return chats
}

// The Yammy run a chat waits on. It has its own file, so the store's shape never changes for it.
const validRun = run => run && typeof run.tag === 'string' && SESSION_TAG.test(run.tag) && Array.isArray(run.works) &&
  run.works.length <= 20 && run.works.every(name => typeof name === 'string' && name.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))

async function readRuns(file) {
  const data = await readPrivate(file, 64 * 1024)
  if (data === undefined) return []
  if (data?.version !== 1 || !Array.isArray(data.runs) || data.runs.length > 40 ||
      !data.runs.every(run => validRun(run) && typeof run.chat === 'string' && uuid.test(run.chat))) throw new Error('Invalid run store')
  return data.runs
}

async function readPrivate(file, limit) {
  const directory = await lstat(path.dirname(file)).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!directory) return
  if (!directory.isDirectory() || !privateToUser(directory)) throw new Error('Unsafe conversation directory')
  const info = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!info) return
  if (!info.isFile() || info.size > limit || !privateToUser(info)) throw new Error('Unsafe conversation store')
  return readJSON(file)
}

// Version 1 stored agy chats as google and kept OpenRouter chats, which no longer have a coordinator.
const upgrade = chats => chats.map(chat => !Array.isArray(chat?.turns) ? chat : {
  ...chat, turns: chat.turns.filter(turn => turn?.provider !== 'openrouter').map(turn => turn?.provider === 'google' ? { ...turn, provider: 'agy' } : turn),
}).filter(chat => !Array.isArray(chat?.turns) || chat.turns.length)

// Bound the prior context independently of the local transcript. A provider
// receives only ordinary user/model text, never stored tools or native sessions.
export function recentHistory(turns) {
  const history = turns.slice(-6).map(turn => ({ ...(turn.provider ? { provider: turn.provider } : {}), request: shown(turn), answer: turn.answer }))
  while (history.length > 1 && bytes(history) > 48000) history.shift()
  if (bytes(history) > 48000) {
    history[0] = { ...history[0], request: clipped(history[0].request, 7700), answer: clipped(history[0].answer, 7700) }
    if (bytes(history) > 48000) return []
  }
  return history
}

export async function openConversation(root, requested) {
  const key = await projectKey(root)
  const base = process.env.XDG_STATE_HOME
  const directory = path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), '.local/state'), 'gusta', 'conversations')
  const file = path.join(directory, key + '.json')
  // An XDG override can point into a checkout. Do not create trackable files.
  let chats = [], unavailable = false
  try {
    const relative = path.relative(await realpath(root), await destination(directory))
    unavailable = !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
  } catch { unavailable = true }
  async function refresh() {
    if (!unavailable) {
      try { chats = await read(file) } catch { unavailable = true }
    }
    return chats
  }
  await refresh()
  const runsFile = path.join(directory, key + '.runs.json')
  let waiting = []
  // Read a chat's run, or keep it: a run replaces it and null forgets it.
  async function runs(chatId, run) {
    if (!unavailable) {
      try {
        if (run === undefined) waiting = await readRuns(runsFile)
        else {
          await mkdir(directory, { recursive: true, mode: 0o700 })
          await controlTransaction(runsFile, async () => {
            // A damaged run file only forgets locks. Replace it.
            const others = (await readRuns(runsFile).catch(() => [])).filter(item => item.chat !== chatId)
            waiting = [...(run ? [{ chat: chatId, tag: run.tag, works: run.works }] : []), ...others].slice(0, 40)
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
  // An expired or foreign id always opens a blank session, never another chat. A chat whose first
  // answer never arrived is not saved, but keeps its id while its run is remembered.
  const id = (requested === undefined ? chats[0] : chats.find(item => item.id === requested))?.id ??
    (typeof requested === 'string' && await runs(requested) ? requested : randomUUID())
  const current = () => chats.find(item => item.id === id)
  async function update(change) {
    // Read and replace under one short lock so the TUI and editor cannot
    // overwrite one another. Preserve unreadable files and continue in memory.
    if (!unavailable) {
      let changed
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await controlTransaction(file, async () => {
          changed = change(await read(file))
          await atomicJSON(file, { version: STORE, chats: changed })
        })
        chats = changed
        return
      } catch { unavailable = true }
    }
    chats = change(chats)
  }
  async function append({ user, answer, provider, error, history }) {
    // history comes only from a successful model response. Never reconstruct
    // it from the rendered answer, which can also contain a local preview.
    const saved = stored(history)
    if (error || !validTurn(saved) || provider !== history.provider || typeof user !== 'string' ||
        clean(user) !== history.request || typeof answer !== 'string' || !clean(answer).startsWith(history.answer)) return
    const turn = { id: history.id, provider, request: clipped(saved.request, 12000), answer: clipped(history.answer, 12000), ...(saved.command ? { command: true } : {}) }
    await update(items => {
      const prior = items.find(item => item.id === id)
      if (prior?.turns.some(entry => entry.id === turn.id)) return items
      // Never resurrect a cleared chat. If two clients replied concurrently,
      // invalidate the second writer's native cache on the following request.
      if (history.previous && !prior) return items
      if (history.previous !== prior?.turns.at(-1).id) turn.id = randomUUID()
      const turns = [...(prior?.turns ?? []), turn].slice(-80)
      while (bytes(turns) > 192 * 1024) turns.shift()
      const title = prior?.title ?? clipped(shown(turn).replace(/\s+/gu, ' '), 80)
      const chat = { id, title, at: new Date().toISOString(), turns }
      return [chat, ...items.filter(item => item.id !== id)].slice(0, 40)
    })
  }
  async function snapshot() {
    await refresh()
    return {
      conversation: id,
      conversations: chats.map(({ id, title, at, turns }) => ({ id, title, at, provider: turns.at(-1).provider, count: turns.length })),
      messages: (current()?.turns ?? []).flatMap(turn => [
        { who: 'user', text: shown(turn) }, { who: turn.provider, text: turn.answer },
      ]),
      ...(unavailable ? { historyUnavailable: true } : {}),
    }
  }
  async function context(workspace) {
    if (await projectKey(workspace) !== key) throw new SkillPackageError('The project changed. Reopen chat in this project.')
    await refresh()
    const turns = current()?.turns ?? []
    return { last: turns.at(-1)?.id, history: recentHistory(turns) }
  }
  return { id, append, snapshot, context, runs, clear: () => update(items => items.filter(item => item.id !== id)) }
}
