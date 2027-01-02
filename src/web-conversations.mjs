// The conversations of the lobby and of each room (WEB-39, WEB-40): which are tabs, what the lists and pages
// show, and which conversation an event belongs to. It opens no engine. A place is named by its journal stream:
// `lobby` or `room:<projectId>`.
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs'
import path from 'node:path'
import { conversationTitle as titleOf, openConversation } from './conversations.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'

const LOBBY = 'lobby', ROOM = 'room:'
export const PAGE = { default: 40, max: 100 }
// The mark of the conversation of a Yammy run until the owner writes there (WEB-64).
const YAMMY = 'yammy'
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
// Frames that hold until the next of their kind, whatever turn they came in.
const STANDING = ['ready', 'plan', 'questions', 'run']

const refuse = (statusCode, message) => Object.assign(new Error(message), { statusCode })
const isId = id => typeof id === 'string' && UUID.test(id)
const isPlace = stream => stream === LOBBY || stream.startsWith(ROOM)
const cursor = record => record.at + '~' + record.id
const newestFirst = (a, b) => cursor(a) < cursor(b) ? 1 : -1

/**
 * @param {object} options
 * @param {string} options.dir the state folder of the server
 * @param {import('./web-contract.mjs').Journal} options.journal
 * @param {(place: string) => Promise<{list: Function, read: Function} | null>} options.store the saved conversations of
 *   a place, as `openConversation` answers them. null = there is no such place.
 * @returns {import('./web-contract.mjs').Conversations}
 */
export function createConversations({ dir, journal, store, fs = nodeFs, clock = Date.now }) {
  const file = path.join(dir, 'conversations.json')
  // Place → { tabs: [{ id, at }], last, folder, marks, derived }. `marks`: conversation id → { mark, at: when it was
  // opened }, closed ones too. `derived`: read from the files of an earlier version and not changed since. Only a changed place is written, so the
  // earlier files count until then.
  const places = new Map()
  // Place → conversation id → what the journal and the callers say about it. None of it is stored.
  const known = new Map()
  const waitingSources = new Map()
  // Place → [{ from, id }]: from which event on the events without a conversation belong to which one.
  // `id` is undefined while a new conversation has not named itself, and null when nothing tells it any more.
  const ranges = new Map()
  let head = 0
  let queue = Promise.resolve()

  // A missing or damaged file counts as empty.
  function load(name) {
    try { return { data: JSON.parse(fs.readFileSync(name, 'utf8')), at: fs.statSync(name).mtimeMs } } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return {}
      throw error
    }
  }

  function restore() {
    const earlier = (place, id, at) => {
      if (isId(id)) places.set(place, { tabs: [{ id, at: new Date(at).toISOString() }], last: id, folder: id, marks: {}, derived: true })
    }
    const lobby = load(path.join(dir, 'lobby', 'conversation.json')), rooms = load(path.join(dir, 'rooms.json'))
    earlier(LOBBY, lobby.data?.conversation, lobby.at)
    for (const [id, conversation] of Object.entries(rooms.data ?? {})) earlier(ROOM + id, conversation, rooms.at)
    for (const [place, saved] of Object.entries(load(file).data?.places ?? {})) {
      if (!isPlace(place) || !Array.isArray(saved?.tabs)) continue
      places.set(place, {
        tabs: saved.tabs.filter(tab => isId(tab?.id) && Number.isFinite(Date.parse(tab.at))).map(({ id, at }) => ({ id, at })),
        last: isId(saved.last) ? saved.last : null, folder: isId(saved.folder) ? saved.folder : null,
        marks: Object.fromEntries(Object.entries(saved.marks ?? {}).filter(([id, marked]) => isId(id) && marked?.mark === YAMMY && Number.isFinite(Date.parse(marked.at)))),
      })
    }
  }

  function save(place) {
    delete placeOf(place).derived
    write()
  }

  function write() {
    const saved = [...places].filter(([, { derived }]) => !derived)
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ format: 1, places: Object.fromEntries(saved) }) + '\n', { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    } catch (error) { process.emitWarning(`The server cannot write ${file}: ${error.code}`) }
  }

  function placeOf(place) {
    if (!places.has(place)) places.set(place, { tabs: [], last: null, folder: null, marks: {} })
    return places.get(place)
  }
  const tabOf = (place, id) => places.get(place)?.tabs.find(tab => tab.id === id)
  const markOf = (place, id) => places.get(place)?.marks[id]?.mark ?? null

  function entryOf(place, id) {
    if (!known.has(place)) known.set(place, new Map())
    const entries = known.get(place)
    // `asks`: the last answer has option buttons and no turn followed.
    // `turns`: { start, startAt, end } per turn, as event ids. `floor`: nothing up to this event is shown any more.
    if (!entries.has(id)) entries.set(id, { id, state: 'idle', status: '', result: null, asks: false, turns: [], floor: 0, standing: new Map(), waiting: new Map() })
    return entries.get(id)
  }

  function record(place, entry) {
    const tab = tabOf(place, entry.id)
    const times = [entry.stored?.at, entry.at].filter(Boolean).sort()
    return {
      id: entry.id, title: entry.stored?.title ?? entry.first ?? '', state: entry.state, status: entry.status,
      open: Boolean(tab), at: times.at(-1) ?? tab?.at ?? places.get(place)?.marks[entry.id]?.at ?? new Date(clock()).toISOString(), result: entry.result,
      mark: markOf(place, entry.id),
    }
  }

  // Splits the events without a conversation at each `ready` frame. An engine names its conversation there. The
  // server of an earlier version sent one without a name when it began a new conversation, and the next names it.
  function follow({ id, stream, kind, data }) {
    if (!ranges.has(stream)) ranges.set(stream, [{ from: 0, id: undefined }])
    if (kind !== 'frame' || data?.type !== 'ready') return
    const list = ranges.get(stream), now = list.at(-1)
    if (isId(data.conversation)) {
      if (now.id === undefined) now.id = data.conversation
      else if (now.id !== data.conversation) list.push({ from: id, id: data.conversation })
    } else {
      if (now.id === undefined) now.id = null
      list.push({ from: id, id: undefined })
    }
  }

  const conversationOf = event => event.conversation ?? ranges.get(event.stream)?.findLast(({ from }) => from <= event.id)?.id ?? null

  // What one frame changes. Returns whether the record may have changed.
  function take(entry, { id, at, data: frame }) {
    switch (frame?.type) {
      case 'ready':
        // Another engine: what waited in the earlier one is gone.
        entry.standing.clear()
        entry.waiting.clear()
        break
      case 'history':
        // An empty history is a cleared conversation, or one of which nothing was saved.
        if (frame.messages?.length !== 0) return false
        Object.assign(entry, { stored: null, loaded: true, first: undefined, asks: false, turns: [], floor: id })
        return true
      case 'waiting':
        if (frame.text === undefined) entry.waiting.delete(frame.id)
        else entry.waiting.set(frame.id, { id, at, data: frame })
        return false
      case 'start':
        entry.turns.push({ start: id, startAt: at, end: null })
        entry.asks = false
        // A local command has no speaker and is not saved.
        if (!frame.speaker) return false
        entry.first ??= titleOf(frame.text)
        entry.at = at
        return true
      case 'answer':
      case 'fatal': {
        const turn = entry.turns.at(-1)
        entry.sending = false
        if (frame.type === 'answer') entry.asks = !frame.error && Boolean(frame.choices?.length)
        if (turn && turn.end === null) turn.end = id
        else if (frame.type === 'fatal') return false
        // The journal no longer holds how this turn began.
        else entry.turns.push({ start: id, startAt: '', end: id })
        entry.result = id
        entry.at = at
        return true
      }
    }
    if (STANDING.includes(frame?.type)) entry.standing.set(frame.type, { id, at, data: frame })
    if (frame?.type !== 'run' || frame.state !== 'ended') return false
    entry.result = id
    return true
  }

  function onEvent(event) {
    head = event.id
    if (!isPlace(event.stream) || event.kind !== 'frame') return
    if (!event.conversation) follow(event)
    const id = conversationOf(event)
    if (isId(id) && take(entryOf(event.stream, id), event)) announce(event.stream, id)
  }

  function replay() {
    const events = journal.since(0)
    head = events.at(-1)?.id ?? 0
    const own = events.filter(({ stream }) => isPlace(stream))
    for (const event of own) if (event.kind === 'frame' && !event.conversation) follow(event)
    // The files of the earlier version name the conversation that has not named itself in the journal.
    for (const [place, list] of ranges) if (list.at(-1).id === undefined) list.at(-1).id = places.get(place)?.folder ?? null
    for (const event of own) {
      const id = conversationOf(event)
      if (!isId(id)) continue
      if (event.kind === 'frame') take(entryOf(event.stream, id), event)
      else if (event.kind === 'conversations' && event.data?.id === id) {
        const entry = entryOf(event.stream, id)
        entry.announced = JSON.stringify(event.data)
        // The project was removed: a later one in the same folder has only the history.
        if (event.data.removed) entry.asks = false
      }
    }
    // No engine of the earlier server is left to answer a question, deliver a message or report a run.
    for (const entries of known.values()) for (const entry of entries.values()) {
      entry.waiting.clear()
      entry.standing.delete('questions')
      entry.standing.delete('run')
    }
  }

  // The title of a conversation that has not been seen since the start comes from the store, once.
  async function loadEntry(saved, entry) {
    if (entry.loaded) return
    const { conversations } = await saved.list({ limit: Infinity })
    if (entry.loaded) return
    entry.stored = conversations.find(({ id }) => id === entry.id) ?? null
    entry.loaded = true
  }

  // Appends the record when it differs from the one appended last. In order, and after what it waits for.
  function announce(place, id) {
    queue = queue.then(async () => {
      const entry = known.get(place)?.get(id)
      if (!entry) return
      const saved = await store(place)
      if (saved) await loadEntry(saved, entry)
      if (known.get(place)?.get(id) !== entry) return
      const now = record(place, entry), text = JSON.stringify(now)
      if (text === entry.announced) return
      entry.announced = text
      journal.append(place, 'conversations', now, id)
    }).catch(error => process.emitWarning(`The server cannot announce a conversation: ${error?.message}`))
  }

  async function storeOf(place) {
    const saved = await store(place)
    if (!saved) throw refuse(404, 'There is no such room.')
    return saved
  }

  // The entry of a conversation of this place. Any other id is refused before a file is named after it.
  async function find(place, id) {
    const missing = () => refuse(404, 'There is no such conversation.')
    if (!isId(id)) throw missing()
    const saved = await storeOf(place)
    const { conversations } = await saved.list({ limit: Infinity })
    const stored = conversations.find(entry => entry.id === id)
    const live = known.get(place)?.get(id)
    // The first message of a run can still come after its tab was closed.
    if (!stored && !tabOf(place, id) && !markOf(place, id) && (!live || live.state === 'idle')) throw missing()
    const entry = entryOf(place, id)
    if (stored) Object.assign(entry, { stored, loaded: true })
    else entry.loaded = true
    return { saved, entry }
  }

  // Whether it can be given to who asks for a new conversation. One of a Yammy run never can, also before its first message.
  const empty = (place, id) => {
    const entry = entryOf(place, id)
    return !markOf(place, id) && entry.loaded && !entry.stored && !entry.first && !entry.sending && entry.state === 'idle'
  }

  // An empty one that a new conversation can take the place of. A message kept over a restart waits in a
  // conversation that is empty otherwise. That one stays.
  const replaceable = (place, id) => empty(place, id) && !entryOf(place, id).waiting.size

  // What names the conversation used last counts in the order it was asked for: a message that is accepted late does not
  // take the place of a conversation that was opened, or got a message, after it was sent.
  let asked = 0
  const askedAt = new Map()

  function addTab(place, { id = randomUUID(), mark, replace } = {}) {
    const now = placeOf(place), tab = { id, at: new Date(clock()).toISOString() }
    if (mark) now.marks[id] = { mark, at: tab.at }
    if (replace) closeTab(place, replace, tab)
    else now.tabs.push(tab)
    entryOf(place, id).loaded = true
    return id
  }

  function closeTab(place, tab, replacement) {
    const now = placeOf(place), { id } = tab
    const index = now.tabs.indexOf(tab)
    if (replacement) now.tabs[index] = replacement
    else now.tabs.splice(index, 1)
    // Nothing was written there, so the next conversation can have the project folder.
    if (now.folder === id && empty(place, id)) now.folder = null
    if (!now.tabs.length) announce(place, addEmpty(place))
    // What names no conversation goes to the last one, and that is never the one of a run.
    else if (now.last === id) now.last = now.tabs.findLast(tab => !markOf(place, tab.id))?.id ?? null
  }

  function addEmpty(place) {
    const now = placeOf(place), id = addTab(place)
    now.last = id
    now.folder ??= id
    return id
  }

  restore()
  replay()
  const unsubscribe = journal.subscribe(onEvent)

  return {
    waitingSource: (name, keys) => waitingSources.set(name, keys),
    async busy(place) {
      const room = place.startsWith(ROOM), source = waitingSources.get(room ? 'rooms' : 'lobby')
      if (!source) throw new Error('Waiting messages are unavailable')
      const prefix = room ? `${place.slice(ROOM.length)}/` : ''
      const waiting = source().filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
      const runs = []
      if (room) {
        const saved = await storeOf(place)
        const { conversations } = await this.list(place, { limit: Infinity })
        for (const { id } of conversations) if (await saved.runs(id)) runs.push(id)
      }
      const active = [...known.get(place)?.values() ?? []].filter(entry => !['idle', 'stopped'].includes(entry.state) || entry.waiting.size).map(entry => entry.id)
      return [...new Set([...waiting, ...active, ...runs])]
    },
    async list(place, { limit = PAGE.default, before, open = false, closed = false } = {}) {
      const saved = await storeOf(place)
      const { conversations } = await saved.list({ limit: Infinity })
      const stored = new Map(conversations.map(entry => [entry.id, entry]))
      const { tabs, last, marks } = places.get(place) ?? { tabs: [], last: null, marks: {} }
      // One that works, stands open or belongs to a run can have nothing saved yet.
      const live = [...known.get(place)?.values() ?? []].filter(({ state }) => state !== 'idle')
      const ids = open ? tabs.map(({ id }) => id) : [...new Set([...stored.keys(), ...tabs.map(({ id }) => id), ...live.map(({ id }) => id), ...Object.keys(marks)])]
      const all = ids.map(id => {
        const entry = entryOf(place, id)
        if (stored.has(id)) entry.stored = stored.get(id)
        entry.loaded = true
        return record(place, entry)
      })
      // No wait since the records were made: they hold every event up to `head`.
      if (open) return { conversations: all, next: null, last, at: head }
      // Whole, however many were used later: which results were read is known to the client alone.
      if (closed) return { conversations: all.filter(entry => !entry.open && (entry.state !== 'idle' || entry.result !== null)), next: null, last, at: head }
      const rest = all.sort(newestFirst).filter(entry => before === undefined || cursor(entry) < before)
      const page = rest.slice(0, limit)
      return { conversations: page, next: rest.length > page.length ? cursor(page.at(-1)) : null, last, at: head }
    },

    // The newest message of the place (WEB-10): of its saved conversations, and of the events of one with a saved turn
    // or a first message. The `at` of a record is not it: an empty conversation has the time of its opening there.
    async lastChat(place) {
      const saved = await storeOf(place)
      const { conversations } = await saved.list({ limit: Infinity })
      const stored = new Set(conversations.map(({ id }) => id)), times = conversations.map(({ at }) => at)
      for (const { id, at, first } of known.get(place)?.values() ?? []) if (at && (first || stored.has(id))) times.push(at)
      return times.sort().at(-1) ?? null
    },

    // `leftOut`: the conversations, by ID, whose results do not count.
    lastResult(place, leftOut = () => false) {
      return Math.max(0, ...[...known.get(place)?.values() ?? []].map(({ id, result }) => leftOut(id) ? 0 : result ?? 0)) || null
    },

    async read(place, id, { before } = {}) {
      const { saved, entry } = await find(place, id)
      let page, ended
      // A turn is saved before its end is in the journal. One that ends during the read is read again.
      do {
        ended = [entry.result, entry.floor]
        page = await saved.read(id, before === undefined ? {} : { before }) ?? { turns: [], next: null }
      } while (entry.result !== ended[0] || entry.floor !== ended[1])
      const answer = { conversation: record(place, entry), turns: page.turns, next: page.next, at: head, standing: [], frames: [] }
      if (before !== undefined) return answer
      const turns = [...page.turns], told = [...page.told ?? []]
      let last, turn
      for (;;) {
        last = turns.at(-1)
        // An unfinished turn keeps the time it began, just before its `start`. An answered one keeps the time it was saved.
        turn = !last?.at ? undefined
          : last.ended ? entry.turns.find(({ startAt }) => startAt >= last.at) : entry.turns.findLast(({ startAt }) => startAt <= last.at)
        // Saved, but its end is still to come as an event: the frames show it.
        if (!turn || turn.end !== null) break
        turns.pop()
        told.unshift(...last.told ?? [], ...(last.parts ?? []).flatMap(part => part.told ?? []))
      }
      const cut = Math.max(entry.floor, turn?.end ?? 0)
      const events = journal.since(turn ? turn.end - 1 : cut, [place]).filter(event => event.kind === 'frame' && conversationOf(event) === id)
      const standing = [...entry.standing.values(), ...entry.waiting.values()].filter(event => event.id <= cut)
        .map(event => ({ id: event.id, at: event.at, stream: place, kind: 'frame', data: event.data, conversation: id }))
      const frames = events.filter(event => event.id > cut && event.data?.type !== 'history')
      // A line told while the last turn ended stands before the end of that turn in the journal.
      const untold = told.filter(text => !frames.some(({ data }) => data?.type === 'notice' && data.text === text))
      return {
        ...answer, turns, ...(untold.length ? { told: untold } : {}),
        standing: [...standing, ...events.filter(event => event.id === turn?.end)].sort((a, b) => a.id - b.id),
        frames,
      }
    },

    async setOpen(place, id, open) {
      if (typeof open !== 'boolean') throw refuse(400, 'open must be true or false.')
      const { entry } = await find(place, id)
      const now = placeOf(place), at = now.tabs.findIndex(tab => tab.id === id)
      if (open === at >= 0) return record(place, entry)
      if (open) {
        now.tabs.push({ id, at: new Date(clock()).toISOString() })
        if (!markOf(place, id)) now.last ??= id
      } else {
        const unused = empty(place, id)
        // The last tab is already the empty conversation that closing it would open.
        if (unused && now.tabs.length === 1) return record(place, entry)
        closeTab(place, now.tabs[at])
      }
      save(place)
      announce(place, id)
      return record(place, entry)
    },

    // Whether `create` closes the tab of this one when it is passed over. Read it after `list`, which loads it.
    replaceable,

    // `passOver`: which conversations are not answered. An open one of them that is empty is no tab any more.
    async create(place, { passOver = () => false } = {}) {
      const saved = await storeOf(place)
      for (const { id } of [...places.get(place)?.tabs ?? []]) await loadEntry(saved, entryOf(place, id))
      // No wait from here on: two requests at once get the same empty conversation.
      const now = placeOf(place)
      askedAt.set(place, ++asked)
      const taken = now.tabs.map(({ id }) => id).filter(id => replaceable(place, id) && passOver(id))
      if (taken.length) now.tabs = now.tabs.filter(({ id }) => !taken.includes(id))
      const blank = now.tabs.find(({ id }) => empty(place, id) && !passOver(id))
      if (!taken.length && blank && now.last === blank.id) return record(place, entryOf(place, blank.id))
      // Nothing was written there, so the answered conversation gets the project folder.
      const freed = taken.includes(now.folder)
      if (freed) now.folder = null
      const id = blank?.id ?? addEmpty(place)
      now.last = id
      if (freed) now.folder = id
      save(place)
      for (const changed of [...taken, id]) announce(place, changed)
      return record(place, entryOf(place, id))
    },

    async startRun(place, { replaceEmpty, accept } = {}) {
      const saved = await storeOf(place), id = randomUUID()
      const source = isId(replaceEmpty) && tabOf(place, replaceEmpty)
      if (source) await loadEntry(saved, entryOf(place, source.id))
      if (accept && !await accept(id)) return null

      // No wait from here to publication. Even a reopened tab is not the tab we started from.
      const swap = source && tabOf(place, source.id) === source && empty(place, source.id) && !entryOf(place, source.id).waiting.size
      addTab(place, { id, mark: YAMMY, replace: swap && source })
      save(place)
      if (swap) announce(place, source.id)
      announce(place, id)
      return { ...record(place, entryOf(place, id)), ...(swap && { replaced: source.id }) }
    },

    marked: (place, id) => markOf(place, id) !== null,

    unmark(place, id) {
      if (!markOf(place, id)) return
      delete placeOf(place).marks[id]
      save(place)
      announce(place, id)
    },

    async resolve(place, id) {
      if (id === undefined || id === null) return places.get(place)?.last ?? null
      await find(place, id)
      return id
    },

    // A message or an image for it is on its way: it is not empty, and a closed one is a tab again. Only `used` makes it the
    // one used last. `fromServer`: the server's own message opens no tab. Returns its place in the order, for `used`.
    coming(place, id, { fromServer = false } = {}) {
      entryOf(place, id).sending = true
      const at = ++asked
      if (fromServer || tabOf(place, id)) return at
      placeOf(place).tabs.push({ id, at: new Date(clock()).toISOString() })
      save(place)
      announce(place, id)
      return at
    },

    // It took a message of the owner. `at`: what `coming` returned for it.
    used(place, id, at = ++asked) {
      const now = placeOf(place), open = tabOf(place, id)
      entryOf(place, id).sending = true
      const latest = at >= (askedAt.get(place) ?? 0)
      if (latest) askedAt.set(place, at)
      if (open && (now.last === id || !latest) && now.folder) return
      if (!open) now.tabs.push({ id, at: new Date(clock()).toISOString() })
      if (latest) now.last = id
      now.folder ??= id
      save(place)
      if (!open) announce(place, id)
    },

    setState(place, id, { state, status = '' }) {
      const entry = entryOf(place, id), changed = entry.state !== state
      Object.assign(entry, { state, status })
      if (changed) announce(place, id)
    },

    asking: () => [...known].flatMap(([place, entries]) => [...entries.values()].filter(({ asks }) => asks).map(({ id }) => ({ place, id }))),

    last: place => places.get(place)?.last ?? null,
    folder: place => places.get(place)?.folder ?? null,

    forget(place) {
      const entries = known.get(place)
      for (const id of new Set([...places.get(place)?.tabs.map(tab => tab.id) ?? [], ...[...entries?.values() ?? []].filter(({ state }) => state !== 'idle').map(entry => entry.id)])) {
        journal.append(place, 'conversations', { ...record(place, entryOf(place, id)), state: 'idle', status: '', open: false, removed: true }, id)
      }
      known.delete(place)
      if (!places.has(place)) return
      // The history and the workspaces stay, so the project folder keeps its conversation.
      Object.assign(places.get(place), { tabs: [], last: null })
      save(place)
    },

    // The history of a removed project is deleted (ARCH-74): nothing of the place is kept.
    erase(place) {
      known.delete(place)
      if (places.delete(place)) write()
    },

    async dispose() {
      unsubscribe()
      await queue
    },
  }
}

export function create({ env, root, journal, services, clock, deps }) {
  // Opening the store takes over what an earlier version saved. One handle per folder reads the files anew each time.
  const opened = new Map()
  return createConversations({
    dir: webStateDir(env), journal, clock, fs: deps.fs,
    async store(place) {
      const id = place.slice(ROOM.length), project = place === LOBBY ? null : await services.projects?.find(id)
      // The lookup takes a name too, which is not a place.
      const folder = place === LOBBY ? root : project?.id === id && project.root
      if (!folder) return null
      if (!opened.has(folder)) {
        const opening = openConversation(folder)
        opened.set(folder, opening)
        opening.catch(() => opened.delete(folder))
      }
      return opened.get(folder)
    },
  })
}

function pageSize(query) {
  const limit = query.get('limit')
  if (limit === null) return PAGE.default
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > PAGE.max) throw refuse(400, `limit must be 1 to ${PAGE.max}.`)
  return Number(limit)
}

export function routes(context, service) {
  const mount = (place, [list, read, open]) => [
    { ...CONTRACT.routes[list], handler: ({ params, query }) =>
      service.list(place(params), { limit: pageSize(query), before: query.get('before') ?? undefined, open: query.get('open') === '1', closed: query.get('closed') === '1' }) },
    { ...CONTRACT.routes[read], handler: ({ params, query }) => service.read(place(params), params.conversation, { before: query.get('before') ?? undefined }) },
    { ...CONTRACT.routes[open], handler: ({ params, body }) => service.setOpen(place(params), params.conversation, body?.open) },
  ]
  return [
    ...mount(() => LOBBY, ['lobbyConversations', 'lobbyConversation', 'openLobbyConversation']),
    ...mount(({ id }) => ROOM + id, ['roomConversations', 'roomConversation', 'openRoomConversation']),
  ]
}
