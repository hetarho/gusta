// Hands the client the owner's theme, screens and additions: prod's commit on prod, the working tree on dev.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { openOwner } from './hyper-owner.mjs'
import { PROMOTE, transactionFile } from './hyper-promote.mjs'
import { printable } from './hyper-screens.mjs'
import { getPackageInfo } from './package-info.mjs'

const execute = promisify(execFile)

// The name of the hold that is set while the server replaces an agent tool (HYPER-51).
export const TOOLS_HOLD = 'tools'

// What the owner reads of one entry of working(), in the language of `t` (English without one).
export function workName(work, t = english => english) {
  const { kind, project, tool, account, side } = work
  if (kind === 'sign-in') return t(`Sign-in to ${tool}, account ${account}${side === 'rooms' ? ', for the rooms' : ''}`, `${tool} 로그인, 계정 ${account}${side === 'rooms' ? ', 방용' : ''}`)
  if (kind !== 'turn' && kind !== 'run') return work.name
  const place = project?.name ?? t('Lobby', '로비'), title = work.title || t('a conversation', '대화')
  return kind === 'run' ? t(`${place}: the run of ${title}`, `${place}: ${title} 실행`) : t(`${place}: a turn of ${title}`, `${place}: ${title}의 턴`)
}
// Whether a frame waits where it arrived until that hold is released: an engine would refuse an answer to a proposal and
// a command while no turn may start, and both can start a run. A message waits in its engine or is kept, like for a move.
export const waitsForTools = (owner, frame) => Boolean(owner?.holding?.(TOOLS_HOLD)) &&
  (frame.type === 'decision' || frame.type === 'send' && typeof frame.text === 'string' && frame.text.trim().startsWith('/'))

export async function create(context) {
  const owner = await (context.deps?.openOwner ?? openOwner)({ env: context.env })
  const git = context.deps?.executeOwnerGit ?? execute
  const reference = context.instance === 'dev' ? 'tree' : 'prod'
  const stateDir = hyperStateDir(context.env)
  // The content hash of each definition already reported, so a restart does not repeat the notice.
  const stateFile = path.join(stateDir, 'owner-skipped.json')
  let reported = {}
  try { reported = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
  // A torn record only repeats a notice. It must not keep the server from starting.
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }

  const contentOf = async file => reference === 'tree'
    ? fs.readFile(path.join(owner.dir, file))
    : (await git('git', ['-C', owner.dir, 'show', `refs/gusta/prod:${file}`], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })).stdout

  async function report({ id, missing }) {
    const hash = createHash('sha256').update(await contentOf(`screens/${id}.json`)).digest('hex')
    if (reported[id] === hash) return
    const lacks = missing.slice(0, 3).map(({ kind, name, where, expected }) => `${kind} "${name}"${where && ` at ${where}`}: expected ${expected}`)
    context.journal.append('lobby', 'notice', { project: null, kind: 'screen-skipped', summary: printable(`${id}: ${lacks.join('; ')}`), links: {} })
    reported[id] = hash
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 })
    await fs.writeFile(stateFile, JSON.stringify(reported), { mode: 0o600 })
  }

  let last = Promise.resolve()
  // One read at a time, so two requests that arrive together do not write the record over each other.
  function read() {
    const next = last.then(async () => {
      const data = await owner.read(reference)
      // A refused theme is null and is listed first. It is not a definition.
      for (const item of data.skipped.slice(data.theme === null ? 1 : 0)) await report(item)
      return data
    })
    last = next.catch(() => {})
    return next
  }

  // The move that asks now (HYPER-20): a MoveState.
  let move = { state: 'idle' }, named = { ids: '', conversations: [] }
  // Set while no turn may start, because a restart would cut it: from the go for a move on (`restarts`), and on the next
  // server until the start check is over. The lobby and the rooms ask `paused`, and what is sent meanwhile waits.
  let hold = context.instance === 'prod' && await fs.access(transactionFile(context.env)).then(() => true, () => false) ? { restarts: false } : null
  // `begins` resolves when no turn may start, for what is under way then.
  let begin, begins
  const listen = () => { begins = new Promise(resolve => { begin = resolve }) }
  listen()
  if (hold) begin()
  // The other sources of the same wait, by name: `tools` while the server replaces an agent tool (HYPER-51). Each holds
  // what the move holds and is released apart from it.
  const holds = new Map()
  const paused = () => Boolean(hold) || holds.size > 0
  // What waited goes on when the last hold is gone.
  async function deliverWaiting() {
    if (paused()) return
    const { rooms, lobby } = context.services ?? {}
    await Promise.all([rooms?.deliverKept?.(), lobby?.deliverKept?.()])
  }
  const notDelivered = error => process.emitWarning(`What waited is not delivered yet: ${error.code ?? error.name}`)
  // Resolves when no move is at work. A new version that fails its start check goes back with another restart, which
  // would cut the turns that begin before it. A move that is stuck holds nothing longer than two start checks.
  async function moveOver() {
    const mine = hold
    const { sleep = ms => new Promise(resolve => setTimeout(resolve, ms).unref()) } = context.deps ?? {}
    for (let left = 2 * PROMOTE.startCheckMs; left > 0; left -= PROMOTE.pollMs) {
      try { await fs.access(transactionFile(context.env)) } catch { break }
      await sleep(PROMOTE.pollMs)
    }
    // The go for a move can have come meanwhile, with a hold of its own.
    if (hold && hold === mine) {
      hold = null
      if (!holds.size) listen()
    }
  }
  // In one step with the last look at the open answers, so that no turn begins between it and the restart.
  function letRestart() {
    if (hold?.restarts) return
    hold = { restarts: true }
    begin()
    // Only a move that stopped without a restart gets here.
    moveOver().then(async () => {
      if (hold) return
      tellMove({ state: 'idle' })
      await deliverWaiting()
    }).catch(error => process.emitWarning(`What waited for a restart is not delivered yet: ${error.code ?? error.name}`))
  }
  function tellMove(next) {
    if (!isDeepStrictEqual(move, next)) context.journal.append('system', 'move', next)
    return move = next
  }
  // The server that an earlier move ended could not say so.
  if (context.instance === 'prod') {
    const told = context.journal.since(0, ['system']).findLast(({ kind }) => kind === 'move')
    if (told && told.data.state !== 'idle') context.journal.append('system', 'move', move)
  }

  // [{ project: { id, name }, conversation: id }] of the conversations that answer a message. `project` is null for the lobby.
  function openAnswers() {
    const { lobby, rooms } = context.services ?? {}
    return [...(lobby?.answering() ?? []).map(conversation => ({ project: null, conversation })), ...rooms?.answering() ?? []]
  }
  // Read again only when others answer: the watcher asks every second.
  async function withTitles(open) {
    const ids = JSON.stringify(open)
    if (ids !== named.ids || named.conversations.some(({ conversation }) => !conversation.title)) {
      named = { ids, conversations: await Promise.all(open.map(async ({ project, conversation: id }) => {
        const list = await context.services.conversations?.list(project ? `room:${project.id}` : 'lobby', { limit: Infinity }).catch(() => null)
        return { project, conversation: { id, title: list?.conversations.find(entry => entry.id === id)?.title ?? '' } }
      })) }
    }
    return named.conversations
  }

  // The title of each conversation of a place, read once for a list.
  async function titlesOf(open) {
    const titles = new Map()
    await Promise.all([...new Set(open.map(({ project }) => project ? `room:${project.id}` : 'lobby'))].map(async place => {
      const list = await context.services.conversations?.list(place, { limit: Infinity }).catch(() => null)
      for (const { id, title } of list?.conversations ?? []) titles.set(`${place}/${id}`, title ?? '')
    }))
    return ({ project, conversation }) => titles.get(`${project ? `room:${project.id}` : 'lobby'}/${conversation}`) || ''
  }

  return {
    // All that works on the server now (HYPER-51): [{ kind: 'turn' | 'run' | 'sign-in', name, project: { id, name } | null,
    // conversation: id | null }], for a turn or a run the `title` of its conversation ('' when it has none), and for a
    // sign-in its `tool`, `account` and `side`. `name` is what is read of it in English: workName gives it in the
    // owner's language. A message on its way to start a turn counts as that turn. Empty when nothing works.
    async working() {
      const { lobby, rooms, accounts } = context.services ?? {}
      const talks = [...(lobby?.answering(false) ?? []).map(conversation => ({ kind: 'turn', project: null, conversation })), ...await rooms?.working?.() ?? []]
      const title = await titlesOf(talks)
      return [
        ...talks.map(work => ({ ...work, title: title(work) })),
        ...(accounts?.working?.() ?? []).map(work => ({ kind: 'sign-in', project: null, conversation: null, ...work })),
      ].map(work => ({ ...work, name: workName(work) }))
    },
    // Sets the hold of this name and returns what releases it, once. The move's own hold stays as it is.
    hold(name) {
      // Set again, it is the same hold, and only the latest release ends it.
      const mine = {}, set = holds.get(name) ?? {}
      set.released ??= new Promise(resolve => { set.release = resolve })
      holds.set(name, Object.assign(set, { mine }))
      begin()
      return () => {
        if (holds.get(name)?.mine !== mine) return
        holds.delete(name)
        if (!paused()) listen()
        set.release()
        deliverWaiting().catch(notDelivered)
      }
    },
    holding: name => holds.has(name),
    // Resolves when the hold of this name is not set.
    async released(name) {
      while (holds.has(name)) await holds.get(name).released
    },
    // What the clients are told of a move, and the owner's word that it cuts what is open.
    move: () => move,
    moveNow() {
      if (move.state === 'idle') throw Object.assign(new Error('No move waits.'), { statusCode: 409, data: move })
      letRestart()
      return tellMove({ ...move, state: 'starting' })
    },
    moveOver,
    paused,
    pausing: () => begins,
    // Whether a move has to wait. `asking`: what its watcher says of it, { from, to, undo }. Without it nobody is told.
    // `rooms` says that the answer counts the rooms too: an earlier version asked the lobby alone.
    async answering(asking) {
      const open = openAnswers()
      if (!asking) return { answering: open.length > 0, rooms: true }
      const conversations = await withTitles(open)
      const { from = null, to = null, undo = false } = asking
      // Looked at again: a turn can have begun and the owner can have pressed meanwhile. A go is not taken back.
      const answering = !hold?.restarts && openAnswers().length > 0
      if (!answering) letRestart()
      tellMove({ state: answering ? 'waiting' : 'starting', from, to, undo, conversations })
      return { answering, rooms: true }
    },
    async theme() {
      // `read` gives only values that passed validateTheme, else null.
      const lines = Object.entries((await read()).theme ?? {}).map(([name, value]) => `  --${name}: ${value};\n`)
      return lines.length ? `:root {\n${lines.join('')}}\n` : ''
    },
    async screens() {
      const { screens, skipped } = await read()
      return { screens, skipped }
    },
    async additions() {
      return { additions: (await read()).additions.map(({ name, purpose, off }) => ({ name, purpose, off: off === true })) }
    },
    async changed() {
      context.journal.append('system', 'owner', {})
      await read()
    },
    async status(includeVersion = false) {
      const data = await read()
      const commit = reference === 'prod' ? (await git('git', ['-C', owner.dir, 'rev-parse', '--verify', 'refs/gusta/prod'], { encoding: 'utf8' })).stdout.trim() : null
      const version = includeVersion ? (await (context.deps?.getPackageInfo ?? getPackageInfo)()).version : undefined
      return { commit, skipped: data.skipped, ...(includeVersion && { version }) }
    },
    returned(reason) {
      context.journal.append('lobby', 'notice', { project: null, kind: 'owner-returned', summary: printable(`Returned to the previous version: ${reason}`), links: {} })
    },
  }
}

export function routes(context, service) {
  return [
    { method: 'GET', path: CONTRACT.assets.ownerTheme, raw: true, handler: async () => ({ type: 'text/css; charset=utf-8', body: await service.theme() }) },
    { ...CONTRACT.routes.ownerScreens, handler: () => service.screens() },
    { ...CONTRACT.routes.additions, handler: () => service.additions() },
    { ...CONTRACT.routes.move, handler: () => service.move() },
    { ...CONTRACT.routes.startMove, handler: () => service.moveNow() },
    {
      method: 'POST', path: CONTRACT.localRoutes.owner, local: true,
      handler: async ({ body }) => {
        if (body?.answering === true) return service.answering(body.move)
        if (body?.changed === true) await service.changed()
        if (body?.check === true) return service.status(body.version === true)
        if (typeof body?.returned === 'string') service.returned(body.returned)
        return { ok: true }
      },
    },
  ]
}
