// What waited in the conversations when the server stopped, with its photos, until the next server has delivered it
// (WEB-20, ARCH-13). Outside an engine this file is the only copy, and no saved conversation holds the photos
// (WEB-25). A message leaves it as soon as it is delivered or withdrawn, and the file goes with the last one.
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { typedText } from './chat.mjs'
import { authorOf, OWNER } from './conversations.mjs'
import { IMAGE_LIMIT, MESSAGE_LIMIT, readImage, waitingFrame } from './editor-chat.mjs'
import { webStateDir } from './web-contract.mjs'
import { createJournal } from './web-journal.mjs'
import { openTurns, translatorNow } from './web-turns.mjs'

export const waitingFile = (env, name) => path.join(webStateDir(env), `waiting-${name}.json`)

// What a file of waiting things holds, null without one.
function readKept(fs, file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return null
    if (!(error instanceof SyntaxError)) throw error
    process.emitWarning('The messages that waited at the last stop could not be read.')
    return null
  }
}
// Writes it for the owner of the server alone, or removes the file with `null`. A failure only warns.
function writeKept(fs, file, plain) {
  const draft = `${file}.tmp`
  try {
    if (plain === null) return fs.rmSync(file, { force: true })
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.rmSync(draft, { force: true })
    fs.writeFileSync(draft, JSON.stringify(plain), { mode: 0o600 })
    fs.renameSync(draft, file)
  } catch (error) { process.emitWarning(`The waiting messages could not be kept: ${error.code ?? error.name}`) }
}

const marked = author => authorOf(author) === OWNER ? {} : { author: authorOf(author) }

/**
 * `name`: the service that keeps them. An entry is one of the engine's (src/editor-chat.mjs), by the key of its conversation.
 * `left`: an earlier version already showed it as cut (`leaveAsCut`), so the owner can have sent it again. No turn takes
 * it by itself, nor one of the planning agent that such a version would deliver as the owner's. It stays with its photos
 * until the owner takes it back.
 * `author`: of a message that is not the owner's (ARCH-51), in the file and in its `waiting` frame.
 */
export function keptMessages({ env, name, fs = nodeFs }) {
  const file = waitingFile(env, name)
  const kept = new Map(Object.entries(load()).map(([key, entries]) =>
    [key, entries.map(({ images, author, ...entry }) => ({ ...entry, ...marked(author), images: images.map(({ mediaType, data }) => ({ mediaType, bytes: Buffer.from(data, 'base64') })) }))]))

  function load() { return readKept(fs, file) ?? {} }

  // It must hold up neither a stop nor a turn.
  function save() {
    writeKept(fs, file, kept.size ? Object.fromEntries([...kept].map(([key, entries]) =>
      [key, entries.map(({ images, ...entry }) => ({ ...entry, images: images.map(({ mediaType, bytes }) => ({ mediaType, data: bytes.toString('base64') })) }))])) : null)
  }

  // Images whose message is still to come, for a conversation without an engine. Only in memory, as in an engine.
  const staged = new Map()
  const set = (key, entries) => entries.length ? kept.set(key, entries) : kept.delete(key)
  const due = key => (kept.get(key) ?? []).filter(({ left }) => !left)
  // Whether `take` would keep the frame. `images`: those that came for it.
  function takes(key, { text, images: count = 0 }, images = staged.get(key) ?? []) {
    if (typeof text !== 'string') return false
    const typed = typedText(text)
    return count === images.length && Boolean(typed || images.length) && !typed.startsWith('/') &&
      [...due(key).map(entry => entry.text), typed].join('\n\n').length <= MESSAGE_LIMIT
  }
  // Gives the staged images away.
  function release(key) {
    const images = staged.get(key) ?? []
    staged.delete(key)
    return images
  }
  return {
    // As `secure` of an engine: null for a frame that `take` would not keep, otherwise its images, which are staged no more.
    secure: (key, message) => takes(key, message) ? release(key) : null,
    keys: () => [...kept.keys()],
    // Those that the next turn of the conversation takes.
    due,
    // What shows them all to a client.
    frames(key) {
      const entries = kept.get(key) ?? [], frames = entries.map(entry => ({ ...waitingFrame(entry), ...marked(entry.author) }))
      if (entries.some(({ left }) => left)) frames.push({ type: 'notice', text: leftNotice() })
      return frames
    },
    find: (key, id) => kept.get(key)?.find(entry => entry.id === id),
    // Keeps a `send` frame that arrives while no turn may start and its conversation has no engine: opening one could
    // outlast the server. Returns the entry, or null for what only an engine can take or refuse. `author`: from the caller
    // in the server. One that the frame names counts for nothing. `photos`: what `secure` gave for this message.
    take(key, message, { author, photos } = {}) {
      if (!takes(key, message, photos)) return null
      const { text, key: sent } = message, typed = typedText(text), images = photos ?? release(key)
      const entry = { id: randomUUID(), text: typed, images, ...marked(author), ...(Number.isSafeInteger(sent) ? { key: sent } : {}) }
      set(key, [...kept.get(key) ?? [], entry])
      save()
      return entry
    },
    // The same for an `attach` frame. One that is not the next image drops those before it, and their message is then
    // refused by its engine.
    attach(key, frame) {
      const images = staged.get(key) ?? [], image = images.length < IMAGE_LIMIT.count && frame.index === images.length && readImage(frame)
      if (image) staged.set(key, [...images, image])
      else staged.delete(key)
    },
    // Gives these images to the engine that has opened.
    release,
    // An earlier version has shown them as cut, or must not deliver them. `only`: of the entries it accepts.
    leave(only = () => true) {
      if (![...kept.values()].flat().some(entry => !entry.left && only(entry))) return
      for (const [key, entries] of kept) kept.set(key, entries.map(entry => only(entry) ? { ...entry, left: true } : entry))
      save()
    },
    // Delivered or withdrawn.
    gone(key, id) {
      const entries = kept.get(key), left = entries?.filter(entry => entry.id !== id)
      if (!entries || left.length === entries.length) return
      set(key, left)
      save()
    },
    // `stopped`: [key, entries] of every engine that stops now. What no engine had taken yet is older and stays in front.
    stop(stopped) {
      for (const [key, entries] of stopped) {
        const ids = new Set(entries.map(({ id }) => id))
        set(key, [...(kept.get(key) ?? []).filter(({ id }) => !ids.has(id)), ...entries])
      }
      save()
    },
    // The conversations whose key begins with `prefix` are gone.
    forget(prefix) {
      const keys = [...kept.keys()].filter(key => key.startsWith(prefix))
      for (const key of keys) kept.delete(key)
      for (const key of staged.keys()) if (key.startsWith(prefix)) staged.delete(key)
      if (keys.length) save()
    },
  }
}

export const heldFile = (env, name) => path.join(webStateDir(env), `held-${name}.json`)

/**
 * The commands and approvals that wait outside every engine for the end of an update of the agent tools (WEB-51), in
 * the order sent. In a file, so that a restart of the server during the update loses none. `name`: the service that
 * holds them. An entry is what that service needs to take the frame again, under the `key` of its conversation.
 */
export function heldFrames({ env, name, fs = nodeFs }) {
  const file = heldFile(env, name), read = readKept(fs, file)
  let held = Array.isArray(read) ? read : []
  const save = () => writeKept(fs, file, held.length ? held : null)
  return {
    // `only`: of the entries it accepts.
    keys: (only = () => true) => [...new Set(held.filter(entry => only(entry)).map(({ key }) => key))],
    // The one its conversation takes next.
    first: key => held.find(entry => entry.key === key),
    add(key, entry) {
      held.push({ key, ...entry })
      save()
    },
    // Taken or refused.
    remove(entry) {
      const left = held.filter(other => other !== entry)
      if (left.length === held.length) return
      held = left
      save()
    },
    // The conversations whose key begins with `prefix` are gone.
    forget(prefix) {
      const left = held.filter(({ key }) => !key.startsWith(prefix))
      if (left.length === held.length) return
      held = left
      save()
    },
  }
}

// For a version that cannot deliver all of these files, while no server runs. One from before them delivers nothing, but
// it shows and saves every turn that a stop cut (WEB-9). So it gets what waits as that: in the turn that was cut, or as one of its own. A photo
// is then its label, as in every saved conversation (WEB-25). The messages stay in their files with the photos, and the
// next version that knows the files gives them back to the owner. A message of the planning agent only stays there: such a
// version knows no authors and would keep it as the owner's (ARCH-51).
// `delivers`: what the version delivers itself, as `deliversWaiting` tells it (src/host-promote.mjs).
export function leaveAsCut({ env, fs = nodeFs, delivers = false }) {
  const waiting = ['rooms', 'lobby'].map(name => ({ name, kept: keptMessages({ env, name, fs }) }))
  if (delivers) for (const { kept } of waiting) kept.leave(({ author }) => author)
  const found = delivers ? [] : waiting.filter(({ kept }) => kept.keys().some(key => kept.due(key).length))
  const held = delivers === 'owner' ? [] : ['rooms', 'lobby'].map(name => ({ name, frames: heldFrames({ env, name, fs }) })).filter(({ frames }) => frames.keys().length)
  if (!found.length && !held.length) return
  const journal = createJournal({ dir: path.join(webStateDir(env), 'events'), fs })
  const cut = openTurns(journal, () => true)
  for (const { name, kept } of found) {
    for (const key of kept.keys().filter(key => kept.due(key).length)) {
      const [stream, conversation] = name === 'lobby' ? ['lobby', key] : [`room:${key.split('/')[0]}`, key.split('/')[1]]
      const tell = frame => journal.append(stream, 'frame', frame, conversation)
      const text = kept.due(key).filter(({ author }) => !author).map(entry => waitingFrame(entry).text).join('\n\n')
      if (!text) continue
      // The turn of a local command is not saved.
      if (cut.some(turn => turn.stream === stream && turn.conversation === conversation && turn.request !== null)) {
        const id = randomUUID()
        tell({ type: 'passed', id, text })
        tell({ type: 'passed', id, read: true })
      } else tell({ type: 'start', text, speaker: 'gusta' })
    }
    kept.leave()
  }
  // A command or an approval that runs versions later would surprise. Its conversation says that it did not run.
  for (const { name, frames } of held) {
    for (const key of frames.keys()) {
      const [stream, conversation] = name === 'lobby' ? ['lobby', key] : [`room:${key.split('/')[0]}`, key.split('/')[1]]
      journal.append(stream, 'frame', { type: 'notice', text: notRun() }, conversation)
    }
    frames.forget('')
  }
}

const leftNotice = () => translatorNow()(
  'Some messages here waited when the server went back to an earlier version, which could not deliver them. They are not sent by themselves, because you may have sent them again. Take one back to get its text and photos into the input box.',
  '이 대화에는 서버가 이전 버전으로 돌아갈 때 대기하던 메시지가 있습니다. 이전 버전은 전달하지 못했습니다. 이미 다시 보냈을 수 있어 저절로 전달하지 않습니다. 철회하면 글과 사진이 입력란으로 돌아옵니다.')
// An answer to a proposal lives in the engine that made it, and no later engine has it (src/editor-chat.mjs).
export const proposalGone = () => translatorNow()(
  'The answer to a proposal sent here during an update of the agent tools did not run: the proposal is no longer open. Ask for it again.',
  '에이전트 도구를 업데이트하는 동안 여기에 보낸 제안의 승인 또는 취소가 실행되지 않았습니다. 그 제안은 더 이상 열려 있지 않습니다. 다시 요청해 주세요.')
// Whether a held entry answers a proposal. Its conversation counts as answering until it is given: a restart would end the proposal.
export const heldDecision = ({ body }) => body?.type === 'decision'
const notRun = () => translatorNow()(
  'A command or an approval sent here during an update of the agent tools did not run: the server went back to an earlier version. Send it again.',
  '에이전트 도구를 업데이트하는 동안 여기에 보낸 명령이나 승인이 실행되지 않았습니다. 서버가 이전 버전으로 돌아갔습니다. 다시 보내 주세요.')
