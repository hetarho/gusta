// What waited in the conversations when the server stopped, with its photos, until the next server has delivered it
// (HYPER-20, ARCH-13). Outside an engine this file is the only copy, and no saved conversation holds the photos
// (HYPER-25). A message leaves it as soon as it is delivered or withdrawn, and the file goes with the last one.
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { typedText } from './chat.mjs'
import { MESSAGE_LIMIT, waitingFrame } from './editor-chat.mjs'
import { hyperStateDir } from './hyper-contract.mjs'
import { createJournal } from './hyper-journal.mjs'
import { openTurns } from './hyper-turns.mjs'

export const waitingFile = (env, name) => path.join(hyperStateDir(env), `waiting-${name}.json`)

/** `name`: the service that keeps them. An entry is one of the engine's (src/editor-chat.mjs), by the key of its conversation. */
export function keptMessages({ env, name, fs = nodeFs }) {
  const file = waitingFile(env, name)
  const kept = new Map(Object.entries(load()).map(([key, entries]) =>
    [key, entries.map(({ images, ...entry }) => ({ ...entry, images: images.map(({ mediaType, data }) => ({ mediaType, bytes: Buffer.from(data, 'base64') })) }))]))

  function load() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {} } catch (error) {
      if (error.code === 'ENOENT') return {}
      if (!(error instanceof SyntaxError)) throw error
      process.emitWarning('The messages that waited at the last stop could not be read.')
      return {}
    }
  }

  // It must hold up neither a stop nor a turn.
  function save() {
    const draft = `${file}.tmp`
    try {
      if (!kept.size) return fs.rmSync(file, { force: true })
      const plain = Object.fromEntries([...kept].map(([key, entries]) =>
        [key, entries.map(({ images, ...entry }) => ({ ...entry, images: images.map(({ mediaType, bytes }) => ({ mediaType, data: bytes.toString('base64') })) }))]))
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.rmSync(draft, { force: true })
      fs.writeFileSync(draft, JSON.stringify(plain), { mode: 0o600 })
      fs.renameSync(draft, file)
    } catch (error) { process.emitWarning(`The waiting messages could not be kept: ${error.code ?? error.name}`) }
  }

  const set = (key, entries) => entries.length ? kept.set(key, entries) : kept.delete(key)
  return {
    keys: () => [...kept.keys()],
    of: key => kept.get(key) ?? [],
    find: (key, id) => kept.get(key)?.find(entry => entry.id === id),
    // Keeps a `send` frame that arrives while no turn may start and its conversation has no engine: opening one could
    // outlast the server. Returns the entry, or null for what only an engine can take or refuse.
    take(key, { text, images, key: sent }) {
      const typed = typeof text === 'string' && !(images > 0) ? typedText(text) : ''
      const entries = kept.get(key) ?? []
      if (!typed || typed.startsWith('/') || [...entries.map(entry => entry.text), typed].join('\n\n').length > MESSAGE_LIMIT) return null
      const entry = { id: randomUUID(), text: typed, images: [], ...(Number.isSafeInteger(sent) ? { key: sent } : {}) }
      set(key, [...entries, entry])
      save()
      return entry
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
      if (keys.length) save()
    },
  }
}

// For a version from before these files, while no server runs. It delivers nothing of them, but it shows and saves every
// turn that a stop cut (HYPER-9). So it gets what waits as that: in the turn that was cut, or as one of its own. A photo
// is then its label, as in every saved conversation (HYPER-25).
export function leaveAsCut({ env, fs = nodeFs }) {
  const found = ['rooms', 'lobby'].map(name => ({ name, kept: keptMessages({ env, name, fs }) })).filter(({ kept }) => kept.keys().length)
  if (!found.length) return
  const journal = createJournal({ dir: path.join(hyperStateDir(env), 'events'), fs })
  const cut = openTurns(journal, () => true)
  for (const { name, kept } of found) {
    for (const key of kept.keys()) {
      const [stream, conversation] = name === 'lobby' ? ['lobby', key] : [`room:${key.split('/')[0]}`, key.split('/')[1]]
      const tell = frame => journal.append(stream, 'frame', frame, conversation)
      const text = kept.of(key).map(entry => waitingFrame(entry).text).join('\n\n')
      // The turn of a local command is not saved.
      if (cut.some(turn => turn.stream === stream && turn.conversation === conversation && turn.request !== null)) {
        const id = randomUUID()
        tell({ type: 'passed', id, text })
        tell({ type: 'passed', id, read: true })
      } else tell({ type: 'start', text, speaker: 'gusta' })
    }
    kept.forget('')
  }
}
