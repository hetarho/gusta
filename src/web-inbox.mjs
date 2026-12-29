// The inbox of a room's project (WEB-45): it is read by level in pages, and the owner's answers go to the core, which
// alone says what they do (ARCH-49). No model and no session.
import { CONTRACT, INBOX_VIEW } from './web-contract.mjs'
import { projectAccess } from './host-users.mjs'
import { ANSWERS, ANSWER_LEVELS } from './inbox-answer.mjs'
import { INBOX_LEVELS } from './inbox-level.mjs'

// `everyMs`: how often opening a project's inbox may ask the remote. `waitMs`: how long that read waits for the answer.
export const INBOX_SYNC = { everyMs: 60_000, waitMs: 5_000 }

const REASON_CHARS = 300
const CURSOR = /^([0-9a-f]{8})\.(\d{1,9})$/

const refuse = (statusCode, message, reason) => Object.assign(new Error(message), { statusCode, ...(reason && { data: { reason } }) })
const REFUSED = {
  'until-command': 'This entry takes no answer: it leaves the inbox when its command ends.',
  remote: 'The latest record could not be read from the remote, so nothing was changed. Try again once the remote answers.',
  level: `Only level ${ANSWER_LEVELS.join(', ')} can be approved as a whole. Answer the other entries one at a time.`,
  gone: 'There is no such answer.',
  taken: 'A planning has taken a request of this answer, so it cannot be taken back.',
  undone: 'This answer was already taken back.',
}
const LEVELS = [...INBOX_LEVELS.map(String), 'none']
const ID = /^[0-9a-f]{8}$/

// Pure. `inbox`, `counts` and `requests` are the core's list, in the order of the record, where a new line is the last one.
// `before` names the last entry shown and how many are older: the count finds the place when that entry was settled meanwhile.
export function inboxPage({ inbox, counts, requests }, { level, before } = {}) {
  const rows = inbox.filter(entry => level === undefined || `${entry.level ?? 'none'}` === level).reverse().sort((a, b) => b.date.localeCompare(a.date))
  let start = 0
  if (before) {
    const [, id, older] = before.match(CURSOR), shown = rows.findIndex(entry => entry.id === id)
    start = shown < 0 ? Math.max(0, rows.length - Number(older)) : shown + 1
  }
  const entries = rows.slice(start, start + INBOX_VIEW.pageSize).map(({ id, level, subject, why, result, detail, kind, refs, date, text, answers }) =>
    ({ id, level, subject, why, result, detail, kind, refs: refs.filter(ref => ref !== '-'), date, text, answers }))
  const older = rows.length - start - entries.length
  return { counts: { ...counts, requests, waiting: inbox.filter(({ kind }) => kind === 'waiting').length }, entries, next: older > 0 ? `${entries.at(-1).id}.${older}` : null }
}

// Everything down to `create` runs as the project user when there is one. A read asks no remote. For what changes
// the record the core itself takes in the remote's first, or refuses (ARCH-49).
async function core(root, options) {
  const { vibeInbox } = await import('./vibe-inbox.mjs')
  return vibeInbox({ targetRoot: root, fetch: false, ...options })
}

// A command of the CLI gets its author in bin/gusta.mjs. The server works in many projects, so here only the Git of this call does.
async function asAuthor(root, work) {
  const [{ identityEnvironment }, { withGitEnv }] = await Promise.all([import('./git-identity.mjs'), import('./workspace.mjs')])
  return withGitEnv(await identityEnvironment(root), work)
}

export const readInbox = async (root, asked) => inboxPage(await core(root, { step: 'list', answers: true }), asked)

// Takes in what other devices added and settled. Joining both sides can need a commit.
export async function syncInbox(root) {
  await asAuthor(root, () => core(root, { step: 'list', fetch: true }))
}

// A write of the core as the author, or { refused } with the reason it refused for.
async function change(root, options) {
  try {
    return await asAuthor(root, () => core(root, options))
  } catch (error) {
    if (!Object.hasOwn(REFUSED, error.reason ?? '')) throw error
    return { refused: error.reason }
  }
}

export async function answerEntry(root, id, answer) {
  const { refused, answerId, entries: [{ outcome, reason }] = [{}] } = await change(root, { step: answer, id })
  if (refused) return { refused }
  // `missing`: settled before, or changed since it was read.
  if (outcome === 'refused' || outcome === 'skipped' && reason !== 'missing') return { refused: reason }
  return { answerId, already: outcome === 'skipped' }
}

// With `ids` those entries are approved. Without it nothing changes: the counts and the ids they cover come back.
export async function approveLevel(root, level, ids) {
  const { refused, stay, leave, requests, skipped, answerId = null, entries } = await change(root, { step: 'approve', level, ...(ids ? { ids: ids.join(',') } : { dryRun: true }) })
  if (refused) return { refused }
  return { stay, leave, requests, skipped, answerId, ...(!ids && { ids: entries.map(({ id }) => id) }) }
}

export async function undoAnswer(root, answerId) {
  const { refused, restored } = await change(root, { step: 'undo', answer: answerId })
  return refused ? { refused } : { answerId, restored: restored.length }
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
      return await (users ? users.invoke('./web-inbox.mjs', name, entry.root, ...args) : { readInbox, syncInbox, answerEntry, approveLevel, undoAnswer }[name](entry.root, ...args))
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

  // Every write changes the same record, so one waits for the other.
  async function write(id, name, ...args) {
    const turn = last.then(async () => run(await find(id), name, ...args))
    last = turn.catch(() => {})
    const { refused, ...answer } = await turn
    if (refused) throw refuse(409, REFUSED[refused], refused)
    return answer
  }

  return {
    /** @returns {Promise<import('./web-contract.mjs').InboxPage>} */
    async read(id, { level, before } = {}) {
      if (level !== undefined && !LEVELS.includes(level)) throw refuse(400, `level must be one of ${LEVELS.join(', ')}.`)
      if (before !== undefined && !CURSOR.test(before)) throw refuse(400, 'before must be the cursor of an earlier page.')
      const entry = await find(id)
      if (before === undefined) await sync(entry)
      return run(entry, 'readInbox', { level, before })
    },
    /** @returns {Promise<{answerId: string | null, already: boolean}>} */
    async answer(id, entry, body) {
      if (!ID.test(entry)) throw refuse(400, 'There is no such entry id.')
      if (!ANSWERS.includes(body?.answer)) throw refuse(400, `answer must be one of ${ANSWERS.join(', ')}.`)
      return write(id, 'answerEntry', entry, body.answer)
    },
    /** @returns {Promise<import('./web-contract.mjs').InboxLevelAnswer>} */
    async approveLevel(id, level, body) {
      if (!LEVELS.includes(level)) throw refuse(400, `level must be one of ${LEVELS.join(', ')}.`)
      if (!ANSWER_LEVELS.map(String).includes(level)) throw refuse(409, REFUSED.level, 'level')
      const { dryRun, ids } = body ?? {}
      const named = Array.isArray(ids) && ids.length > 0 && ids.every(entry => typeof entry === 'string' && ID.test(entry))
      if (dryRun === true ? ids !== undefined : !named) throw refuse(400, 'Send dryRun: true for the counts, or the ids to approve.')
      return write(id, 'approveLevel', level, ...(named ? [ids] : []))
    },
    /** @returns {Promise<{answerId: string, restored: number}>} */
    async undo(id, body) {
      if (typeof body?.answerId !== 'string' || !ID.test(body.answerId)) throw refuse(400, 'There is no such answer id.')
      return write(id, 'undoAnswer', body.answerId)
    },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomInbox, handler: ({ params, query }) => service.read(params.id, { level: query?.get('level') ?? undefined, before: query?.get('before') ?? undefined }) },
    // Before the route of one entry, whose path matches this one too.
    { ...CONTRACT.routes.undoInboxAnswer, handler: ({ params, body }) => service.undo(params.id, body) },
    { ...CONTRACT.routes.approveInboxLevel, handler: ({ params, body }) => service.approveLevel(params.id, params.level, body) },
    { ...CONTRACT.routes.confirmInboxEntry, handler: ({ params, body }) => service.answer(params.id, params.entry, body) },
  ]
}
