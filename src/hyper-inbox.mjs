// The inbox of a room's project: it is read in pages, and an entry is taken out of it (HYPER-45). No model and no session.
import { CONTRACT, INBOX_VIEW } from './hyper-contract.mjs'
import { projectAccess } from './hyper-users.mjs'

// `everyMs`: how often opening a project's inbox may ask the remote. `waitMs`: how long that read waits for the answer.
export const INBOX_SYNC = { everyMs: 60_000, waitMs: 5_000 }

const REASON_CHARS = 300
const CURSOR = /^([0-9a-f]{8})\.(\d{1,9})$/

const refuse = (statusCode, message, reason) => Object.assign(new Error(message), { statusCode, ...(reason && { data: { reason } }) })
const REFUSED = { waiting: 'This entry waits for an answer, so it cannot be confirmed.' }

// Pure. `inbox` is in the order of the record, where a new line is the last one. `before` names the last entry shown and
// how many are older: the count finds the place when that entry was settled meanwhile.
export function inboxPage(inbox, { kind, before } = {}) {
  const counts = Object.fromEntries(CONTRACT.inboxKinds.map(name => [name, inbox.filter(entry => entry.kind === name).length]))
  const rows = inbox.filter(entry => !kind || entry.kind === kind).reverse().sort((a, b) => b.date.localeCompare(a.date))
  let start = 0
  if (before) {
    const [, id, older] = before.match(CURSOR), shown = rows.findIndex(entry => entry.id === id)
    start = shown < 0 ? Math.max(0, rows.length - Number(older)) : shown + 1
  }
  const entries = rows.slice(start, start + INBOX_VIEW.pageSize)
    .map(({ id, kind, refs, date, text }) => ({ id, kind, refs: refs.filter(ref => ref !== '-'), date, text }))
  const older = rows.length - start - entries.length
  return { counts, entries, next: older > 0 ? `${entries.at(-1).id}.${older}` : null }
}

// Everything down to `create` runs as the project user when there is one.
async function readEntries(root) {
  const { vibeInbox } = await import('./vibe-inbox.mjs')
  return (await vibeInbox({ step: 'list', targetRoot: root, fetch: false })).inbox
}

// A command of the CLI gets its author in bin/gusta.mjs. The server works in many projects, so here only the Git of this call does.
async function asAuthor(root, work) {
  const [{ identityEnvironment }, { withGitEnv }] = await Promise.all([import('./git-identity.mjs'), import('./workspace.mjs')])
  return withGitEnv(await identityEnvironment(root), work)
}

export const readInbox = async (root, asked) => inboxPage(await readEntries(root), asked)

// Takes in what other devices added and settled. Joining both sides can need a commit.
export async function syncInbox(root) {
  const { vibeInbox } = await import('./vibe-inbox.mjs')
  await asAuthor(root, () => vibeInbox({ step: 'list', targetRoot: root }))
}

export async function confirmEntry(root, id) {
  const entry = (await readEntries(root)).find(entry => entry.id === id)
  if (!entry) return { already: true }
  if (entry.kind === 'waiting') return { refused: 'waiting' }
  const { vibeInbox } = await import('./vibe-inbox.mjs')
  const { resolved } = await asAuthor(root, () => vibeInbox({ step: 'resolve', targetRoot: root, id, fetch: false, settleLegacy: true,
    log: `web client: confirmed ${entry.kind} ${entry.refs.join(' ')}` }))
  // Another session can settle it between the read and the write.
  return { already: !resolved.length }
}

export function create({ env, services, deps = {} }) {
  const { everyMs, waitMs } = { ...INBOX_SYNC, ...deps.inboxSync }
  const now = deps.now ?? Date.now
  const synced = new Map()
  let last = Promise.resolve()

  async function find(id) {
    const entry = await services.projects.find(id)
    if (!entry) throw refuse(404, 'There is no such room.')
    return entry
  }

  async function run(entry, name, ...args) {
    try {
      const users = await (deps.projectAccess ?? projectAccess)({ env })
      return await (users ? users.invoke('./hyper-inbox.mjs', name, entry.root, ...args) : { readInbox, syncInbox, confirmEntry }[name](entry.root, ...args))
    } catch (error) {
      throw refuse(424, `The inbox could not be read or changed: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, 'failed')
    }
  }

  // A slow remote does not hold the read: what it brings is there at the next one. A failed one is asked again after `everyMs`.
  async function sync(entry) {
    let known = synced.get(entry.root)
    if (!known || now() - known.at >= everyMs) {
      known = { at: now(), done: run(entry, 'syncInbox').catch(() => {}) }
      synced.set(entry.root, known)
    }
    let timer
    await Promise.race([known.done, new Promise(resolve => { timer = setTimeout(resolve, waitMs) })])
    clearTimeout(timer)
  }

  return {
    /** @returns {Promise<import('./hyper-contract.mjs').InboxPage>} */
    async read(id, { kind, before } = {}) {
      if (kind !== undefined && !CONTRACT.inboxKinds.includes(kind)) throw refuse(400, `kind must be one of ${CONTRACT.inboxKinds.join(', ')}.`)
      if (before !== undefined && !CURSOR.test(before)) throw refuse(400, 'before must be the cursor of an earlier page.')
      const entry = await find(id)
      if (before === undefined) await sync(entry)
      return run(entry, 'readInbox', { kind, before })
    },
    /** @returns {Promise<{already: boolean}>} */
    async confirm(id, entry) {
      if (!/^[0-9a-f]{8}$/.test(entry)) throw refuse(400, 'There is no such entry id.')
      // A closing sheet confirms several entries, and each one writes the same record.
      const turn = last.then(async () => run(await find(id), 'confirmEntry', entry))
      last = turn.catch(() => {})
      const { refused, already } = await turn
      if (refused) throw refuse(409, REFUSED[refused], refused)
      return { already }
    },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomInbox, handler: ({ params, query }) => service.read(params.id, { kind: query?.get('kind') ?? undefined, before: query?.get('before') ?? undefined }) },
    { ...CONTRACT.routes.confirmInboxEntry, handler: ({ params }) => service.confirm(params.id, params.entry) },
  ]
}
