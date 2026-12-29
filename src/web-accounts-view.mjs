import { spawn } from 'node:child_process'
import { unwatchFile, watchFile } from 'node:fs'
import { startSignIn } from './account-sign-in.mjs'
import { addAccount, DEFAULT_ACCOUNT, ownSignIn, removeAccount, signInPlace, signInSide } from './accounts.mjs'
import { accountIdentity, accountSignIn, accountUsageReport, agentCatalog } from './agent-catalog.mjs'
import { strengthsFile } from './agent-strengths.mjs'
import { ENV, underBothNames } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { CONTRACT, SIGN_IN_SIDES } from './web-contract.mjs'
import { projectLauncher } from './host-launch.mjs'
import { accountUsage, lobbyDirectory, shareAccountUsage, shareStrengths } from './web-lobby.mjs'
import { TOOLS_HOLD } from './web-owner-view.mjs'
import { projectAccess } from './host-users.mjs'
import { accountKey, markReadDay, recordUsage, usageStatement } from './provider-limits.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'
import { readRenewal, renewalDue, RETRY_AFTER_MS, startRenewal } from './strengths-renew.mjs'
import { localDay, readAllUsage } from './usage-read.mjs'

// How often the server looks whether the local day has changed, to start the daily usage read (ARCH-16).
export const DAY_CHECK_MS = 10 * 60_000
// How often the server reads the accounts whose tool has a command that calls no model (ARCH-16).
export const USAGE_READ_MS = 30 * 60_000
// How often the server looks whether the file of the strengths table changed. A look is one stat.
const TABLE_WATCH_MS = 5000

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })
// The registry and the relay say why they refuse, and the owner reads it.
function refused(error) {
  if (!(error instanceof SkillPackageError)) throw error
  throw refusal(error.details.some(({ code }) => code === 'sign-in-running') ? 409 : 400, error.message)
}

// Whether the strengths table renews itself (ARCH-45), as saved now: the server's own settings are a snapshot from its start.
async function renewsItself() {
  const { settings } = effectiveSettings(null, null, await readGlobalSettings(), 'global')
  return settings.find(({ key }) => key === 'strengths-renew').value
}

// When each account last signed in, and whether a rejection of it still stands, from the journal. A `signedIn` with
// `after` answers one rejection: the sign-in happened at some time since then. The usage it bounds is read with
// the lobby's sign-in, so what names the rooms' side of an account with two sign-ins is left out.
function signIns(journal) {
  const states = new Map()
  for (const { id, at, kind, data } of journal?.since(0, ['system']) ?? []) {
    if (kind !== 'accounts') continue
    const { added, signIn, signedIn } = data ?? {}
    if (added) states.set(accountKey(added.tool, added.label), { since: Date.parse(at) })
    else if ((signIn ?? signedIn)?.side === 'rooms') continue
    else if (signIn) {
      const key = accountKey(signIn.tool, signIn.account)
      states.set(key, { ...states.get(key), rejected: { id, at } })
    } else if (signedIn) {
      const key = accountKey(signedIn.tool, signedIn.account), rejected = states.get(key)?.rejected
      if (signedIn.after === undefined) states.set(key, { since: Date.parse(at) })
      else if (rejected?.id === signedIn.after) states.set(key, { since: Date.parse(rejected.at) })
    }
  }
  return states
}

export function create(context) {
  const { root, env, clock = Date.now, deps = {} } = context
  const catalog = deps.agentCatalog ?? agentCatalog
  const identity = deps.accountIdentity ?? accountIdentity
  const signIn = deps.accountSignIn ?? accountSignIn
  const usageReport = deps.accountUsageReport ?? accountUsageReport
  const record = deps.recordUsage ?? recordUsage
  // A figure the list does not need to answer: the lobby routes by it.
  const keep = seen => record(lobbyDirectory(env), seen).catch(error => process.emitWarning(`A usage figure was not recorded: ${error.message}`))
  // The figures just read, or with null those the server holds, reach every project's record (ARCH-16). One write at
  // a time: each is a read and a write of the same files. It never rejects.
  let sharing = Promise.resolve()
  const share = (figures = null) => sharing = sharing.then(() => shareAccountUsage(context, figures))
  const relayOf = deps.startSignIn ?? startSignIn
  // Sign-in relays by id. An ended one keeps its state and position, never a line.
  const sessions = new Map()
  const sessionOf = id => sessions.get(id) ?? (() => { throw refusal(404, 'There is no such sign-in.') })()
  // Whether an account of this tool has a sign-in of the project user beside the lobby's (ARCH-16).
  const place = deps.signInPlace ?? signInPlace
  const twoSides = tool => AGENT_TOOLS.includes(tool) && ownSignIn(tool, place())
  // The side an event of a session names.
  const sideOf = (tool, room) => { const side = signInSide(tool, Boolean(room), place()); return side ? { side } : {} }
  // What runs a tool as the project user, as the rooms service builds it. null without the two users.
  const launcherOf = deps.projectLauncher ?? (async () => projectLauncher({ users: await projectAccess({ env }), env: { ...env, ...underBothNames({ [ENV.mark]: '1' }) } }))
  // The prepared sign-in of the project user for the relay.
  async function roomsSignIn(tool, label = DEFAULT_ACCOUNT) {
    if (!AGENT_TOOLS.includes(tool)) throw refusal(400, 'Unknown agent tool.')
    if (!place()) throw refusal(400, 'On this machine the rooms run under the same user as the lobby. One sign-in serves both: sign in without choosing rooms.')
    if (!twoSides(tool)) throw refusal(400, `${tool} shares one sign-in between the lobby and the rooms. Sign in to it once, without choosing rooms.`)
    const launcher = await launcherOf().catch(() => null)
    if (!launcher) throw refusal(400, 'The rooms cannot run as their own user on this machine, so there is no sign-in for rooms. Run gusta vps doctor.')
    await launcher.ensure(tool)
    return { command: { argv: await launcher.signInCommand(tool, label), env: { PATH: process.env.PATH } }, probe: () => launcher.signedIn(tool, label) }
  }
  // The rooms' line of such an account. The identifier is read from the tool's status text and never stored.
  async function roomsSide(launcher, tool, label) {
    const status = await launcher?.status(tool, label).catch(() => null)
    if (!status) return { signedIn: null, identifier: null }
    // The reader of the lobby's identifier, given the text the project user's tool printed. No other command runs.
    const identifier = status.code === 0 ? await identity(tool, label, { env, cwd: root, call: async () => status }).catch(() => null) : null
    return { signedIn: status.code === 0, identifier }
  }
  const running = (tool, label) => [...sessions.values()].filter(session => session.relay && (!tool || (session.tool === tool && session.label === label)))
  // The sign-ins whose relay is being started: { tool, label, side }.
  const starting = new Set()
  const cancel = list => Promise.all(list.map(({ relay }) => relay.cancel()))
  // Checks what a session announced and returns the project as an event names it.
  async function checked(what, { tool, project }, labels) {
    const refuse = () => { throw Object.assign(new Error(`Invalid ${what}.`), { statusCode: 400 }) }
    if (!AGENT_TOOLS.includes(tool) || !labels.every(value => typeof value === 'string' && /^[a-z0-9-]{1,24}$/.test(value))) refuse()
    if (project === null) return null
    if (typeof project !== 'string' || !/^[a-f0-9]{12}$/.test(project)) refuse()
    const room = await context.services?.projects?.find(project)
    return room ? { id: room.id, name: room.name } : refuse()
  }
  // The rows of the accounts view. figure(account) answers { seen?, failed? }: the figure just read for the account.
  async function rowsOf(tools, limits, figure) {
    const now = clock(), states = signIns(context.journal)
    const launcher = tools.some(({ tool }) => twoSides(tool)) ? await launcherOf().catch(() => null) : null
    return Promise.all(tools.flatMap(({ tool, accounts }) => accounts.map(async ({ label, loggedIn }) => {
      const key = accountKey(tool, label), { since, rejected } = states.get(key) ?? {}
      const [identifier, { seen, failed }, rooms] = await Promise.all([identity(tool, label, { env, cwd: root }).catch(() => null),
        figure({ tool, label, loggedIn, rejected }), twoSides(tool) ? roomsSide(launcher, tool, label) : null])
      return { tool, label, loggedIn, identifier, sides: rooms && { lobby: { signedIn: loggedIn, identifier }, rooms },
        ...usageStatement(seen ? { usage: { [key]: seen } } : limits, tool, { account: label, now, since }), ...(failed && { usageReadFailed: true }) }
    })))
  }
  // One read of the accounts at a time (ARCH-16), recorded for the lobby as the list records. `reading` is the read
  // of every account, `ticking` the one every 30 minutes. Only the former reads a tool without a command that calls
  // no model, by a session.
  let reading = null, ticking = null, daily = null, strengths = null
  // Asks the accounts and brings the figures to the records. sessions: absent = those of readAllUsage.
  async function readFigures(sessions) {
    const [found, limits] = await Promise.all([catalog({ targetRoot: root, env }), accountUsage(context)])
    const states = signIns(context.journal), fresh = new Map(), options = { env, cwd: root }
    // A rejected account is not asked, as in the list.
    const tools = found.tools.map(entry => ({ ...entry, accounts: entry.accounts.map(row => states.get(accountKey(entry.tool, row.label))?.rejected ? { ...row, loggedIn: false } : row) }))
    const read = await readAllUsage({ catalog: { tools }, limits, policy: found.policy, deps: {
      report: (tool, label) => usageReport(tool, label, options), now: clock,
      record: seen => { fresh.set(accountKey(seen.tool, seen.account), seen); return keep(seen) },
      ...(deps.usageRead?.asks && { asks: deps.usageRead.asks }), ...(sessions && { sessions }) } })
    // Awaited: the new figure is in each project's record when the read ends.
    if (fresh.size) await share([...fresh.values()])
    return { found, limits, read, fresh }
  }
  // All that ask while it has not ended share it. A read every 30 minutes leaves out the session reads, so its end is
  // waited for and it is never joined.
  const readAll = () => reading ??= (async () => {
    if (ticking) await ticking.catch(() => {})
    const { found, limits, read, fresh } = await readFigures(deps.usageRead?.sessions)
    const failed = new Set(read.filter(({ state }) => state === 'failed').map(({ tool, label }) => accountKey(tool, label)))
    return rowsOf(found.tools, limits, ({ tool, label }) => { const key = accountKey(tool, label); return { seen: fresh.get(key), failed: failed.has(key) } })
  })().finally(() => { reading = null })
  // Dropped while a read runs.
  async function readByCommand() {
    if (reading || ticking) return
    ticking = readFigures({}).finally(() => { ticking = null })
    await ticking.catch(error => process.emitWarning(`The usage read every 30 minutes did not finish: ${error.message}`))
  }
  return {
    async add({ tool, label } = {}) {
      await addAccount(tool, label).catch(refused)
      context.journal.append('system', 'accounts', { added: { tool, label } })
      return { tool, label }
    },
    async remove({ tool, label } = {}) {
      await removeAccount(tool, label).catch(refused)
      await cancel(running(tool, label))
      context.journal.append('system', 'accounts', { removed: { tool, label } })
      // What the project user stored for it goes too: a removed account leaves no sign-in within reach of a project.
      if (twoSides(tool)) {
        await launcherOf().then(launcher => launcher.removeProfile(tool, label)).catch(error => {
          throw refusal(500, `The account is removed, but what the rooms stored for it was not deleted: ${error.message} Run gusta vps doctor.`)
        })
      }
      return { tool, label, profileKept: true }
    },
    async startSignIn({ tool, label, side = 'lobby' }) {
      if (!SIGN_IN_SIDES.includes(side)) throw refusal(400, 'Choose the sign-in of the lobby or of the rooms.')
      // The tool is not replaced under a sign-in (WEB-51): one asked for during the update starts after it, and one
      // that starts counts as work from here on.
      const owner = context.services?.owner, mine = { tool, label, side }
      while (owner?.holding?.(TOOLS_HOLD)) await owner.released(TOOLS_HOLD)
      starting.add(mine)
      let relay
      try { relay = relayOf(side === 'rooms' ? await roomsSignIn(tool, label) : { tool, label }, { probe: (tool, label) => signIn(tool, label, { env, cwd: root }) }) }
      catch (error) { refused(error) }
      finally { starting.delete(mine) }
      // The two sign-ins of one account run and end apart.
      for (const [id, old] of sessions) if (!old.relay && old.tool === tool && old.label === label && old.side === side) sessions.delete(id)
      const session = { tool, label, side, relay }
      sessions.set(relay.id, session)
      relay.done.then(state => {
        session.ended = { next: relay.read().next, state }
        session.relay = null
        if (state === 'signed-in') context.journal.append('system', 'accounts', { signedIn: { tool, account: label, ...(twoSides(tool) && { side }) } })
      }).catch(error => process.emitWarning(`A finished sign-in was not recorded: ${error.message}`))
      return { id: relay.id }
    },
    // The sign-ins that run or are about to: [{ tool, account, side }].
    working: () => [...starting, ...running()].map(({ tool, label, side }) => ({ tool, account: label, side })),
    readSignIn(id, after) {
      const session = sessionOf(id)
      const { lines, next, state } = session.relay?.read(after) ?? session.ended
      return { lines: state === 'running' ? lines : [], next, state }
    },
    writeSignIn(id, { text } = {}) {
      const { relay } = sessionOf(id)
      if (typeof text !== 'string') throw refusal(400, 'Send one line of text.')
      if (!relay) throw refusal(409, 'This sign-in has ended.')
      try { relay.write(text) } catch (error) { refused(error) }
    },
    async cancelSignIn(id) {
      await sessionOf(id).relay?.cancel()
    },
    async dispose() { daily?.stop(); strengths?.stop(); await cancel(running()) },
    async switched({ tool, from, to, project, pid, conversation } = {}) {
      const room = await checked('account switch', { tool, project }, [from, to])
      context.journal.append('system', 'accounts', { switch: { tool, from, to, project: room } })
      // A room's own engine runs in this process. A loop of the same project does not.
      if (room && pid === process.pid) context.services.rooms?.routed?.(room.id, to, conversation)
    },
    async rejected({ tool, account, project, conversation } = {}) {
      const room = await checked('sign-in report', { tool, project }, [account])
      // The event names only a conversation of its room. A project session can report any id.
      const met = room && typeof conversation === 'string'
        ? await context.services.conversations?.resolve(`room:${room.id}`, conversation).catch(() => undefined) : undefined
      context.journal.append('system', 'accounts', { signIn: { tool, account, project: room, ...sideOf(tool, room) } }, ...(met ? [met] : []))
    },
    async worked({ tool, account, startedAt, project } = {}) {
      const room = await checked('sign-in report', { tool, project }, [account])
      if (!Number.isFinite(startedAt)) throw Object.assign(new Error('Invalid sign-in report.'), { statusCode: 400 })
      context.services.notices?.worked({ tool, account, startedAt, ...sideOf(tool, room) })
    },
    // What tells, without a model call, that an account works again: the tool's own status (null = it does
    // not say) and when the account's usage was last reported (NaN = never). `rooms` asks the project user's
    // sign-in. Usage is read with the lobby's, so it shows nothing of the rooms'.
    async signInState(tool, account, side) {
      if (side === 'rooms') {
        const { signedIn } = twoSides(tool) ? await roomsSide(await launcherOf().catch(() => null), tool, account) : { signedIn: null }
        return { loggedIn: signedIn, usedAt: NaN }
      }
      const [loggedIn, { usage }] = await Promise.all([signIn(tool, account, { env, cwd: root }).catch(() => null), accountUsage(context)])
      return { loggedIn, usedAt: Date.parse(usage[accountKey(tool, account)]?.at) }
    },
    // Opening the view: each account is asked by its tool's command that calls no model. No session runs for it.
    async list() {
      const [{ tools }, limits] = await Promise.all([catalog({ targetRoot: root, env }), accountUsage(context)])
      const read = [], at = new Date(clock()).toISOString(), options = { env, cwd: root }
      const rows = await rowsOf(tools, limits, async ({ tool, label, loggedIn, rejected }) => {
        // Reported usage ends a rejection (signInState), and the tool can answer from its cache: ask no rejected account.
        const reported = loggedIn === false || rejected ? null : await usageReport(tool, label, options).catch(() => null)
        const seen = reported && { ...reported, at }
        if (seen) read.push({ tool, account: label, ...seen })
        return { seen }
      })
      // One at a time: each is a read and a write of the same file.
      for (const seen of read) await keep(seen)
      // The answer does not wait for the projects.
      if (read.length) share(read)
      return rows
    },
    // The owner's refresh: one read of every account, which a second request joins while it runs. The rows of the
    // list, where an account whose read failed has `usageReadFailed: true` beside its earlier figure.
    refresh: () => readAll(),
    // What the server holds, for the records of the projects: at its start, whether or not the day is marked.
    shareHeld: () => share(),
    // The server's daily read: at start when the stored day is not today, then when the local day changes. With it
    // starts the read every 30 minutes, whose first one comes that long after the start.
    // Returns what the start decided of the daily read, for a caller that waits for it.
    readDaily() {
      if (daily) return daily.started
      const { timers: given, mark = markReadDay } = deps.usageRead ?? {}
      const timers = { set: setInterval, clear: clearInterval, ...given }
      let day = null
      // The day is marked before the read, so a read that fails is not repeated that day and the next day's still runs.
      const check = async () => {
        const today = localDay(clock())
        if (day === today) return false
        day = today
        try {
          if (!await mark(lobbyDirectory(env), today)) return false
          await readAll()
          return true
        } catch (error) {
          process.emitWarning(`The daily usage read did not finish: ${error.message}`)
          return false
        }
      }
      const started = check(), ticks = [timers.set(check, DAY_CHECK_MS), timers.set(readByCommand, USAGE_READ_MS)]
      for (const timer of ticks) timer?.unref?.()
      daily = { started, stop: () => ticks.forEach(timer => timers.clear(timer)) }
      return started
    },
    // The server's part in the table of model strengths (ARCH-45). A due renewal starts in a process of its own, at the
    // start and with every later check. The project user gets the table at the start, after each change of its file,
    // whichever process made it, and on each new day, which repeats a hand-over that failed.
    // Nothing here throws: a failure is one warning, and the next start of a renewal is tried a day later.
    // Returns what the start did, for a caller that waits for it: [a renewal started, the table was handed over].
    keepStrengths() {
      if (strengths) return strengths.first
      const { timers: given, watchMs = TABLE_WATCH_MS, spawner = spawn } = deps.strengths ?? {}
      const timers = { set: setInterval, clear: clearInterval, ...given }, file = strengthsFile()
      let day = null, notBefore = 0, told = null, handing = Promise.resolve()
      // One at a time, so that the last one hands over the newest table.
      const hand = () => handing = handing.then(() => shareStrengths(context))
      const notStarted = ({ message }) => process.emitWarning(`The renewal of the model strengths did not start: ${message}`)
      // That a process did not start can also show after the call, as an event of its own.
      const start = (...command) => {
        const child = spawner(...command)
        child.on('error', notStarted)
        return child
      }
      const renew = async () => {
        const now = clock()
        if (now < notBefore) return false
        try {
          if (!renewalDue(await readRenewal(), now) || !await renewsItself()) return false
          notBefore = now + RETRY_AFTER_MS
          if (!await startRenewal({ env }, { now: clock, spawner: start })) throw new Error('no process')
          return true
        } catch (error) {
          notBefore = now + RETRY_AFTER_MS
          notStarted(error)
          return false
        }
      }
      const check = () => {
        const today = localDay(clock()), newDay = today !== day
        day = today
        return Promise.all([renew(), newDay && hand()])
      }
      const changed = async (now, before) => {
        if (now.mtimeMs === before.mtimeMs) return
        hand()
        // The renewal has no terminal, so the server says how it failed.
        const { failure } = await readRenewal() ?? {}
        if (!failure || failure.retryAt === told) return
        told = failure.retryAt
        process.emitWarning(`The renewal of the model strengths failed: ${failure.reason}`)
      }
      watchFile(file, { interval: watchMs, persistent: false }, changed)
      const first = check(), timer = timers.set(check, DAY_CHECK_MS)
      timer?.unref?.()
      strengths = { first, stop: () => { timers.clear(timer); unwatchFile(file, changed) } }
      return first
    },
  }
}

// Takes {tool, from, to, project} for a switch or {signIn: {tool, account, project}} for a rejected sign-in
// or {signedIn: {tool, account, startedAt, project}} for a session that worked. Each may name its `conversation` beside it.
const announced = (service, body) =>
  body?.signIn ? service.rejected({ ...body.signIn, conversation: body.conversation }) : body?.signedIn ? service.worked(body.signedIn) : service.switched(body ?? {})

// The same body over the project channel, with the token's project in place of the one it names.
const own = (body, project) => body?.signIn ? { signIn: { ...body.signIn, project }, conversation: body.conversation }
  : body?.signedIn ? { signedIn: { ...body.signedIn, project } } : { ...body, project }

export const routes = (_context, service) => [
  { ...CONTRACT.routes.accounts, handler: () => service.list() },
  { ...CONTRACT.routes.refreshAccounts, handler: () => service.refresh() },
  { ...CONTRACT.routes.addAccount, handler: ({ body }) => service.add(body ?? {}) },
  { ...CONTRACT.routes.removeAccount, handler: ({ params }) => service.remove(params) },
  { ...CONTRACT.routes.signIn, handler: ({ params, body }) => service.startSignIn({ ...params, side: body?.side }) },
  { ...CONTRACT.routes.signInState, handler: ({ params, query }) => service.readSignIn(params.id, Math.max(0, Number(query.get('after')) || 0)) },
  { ...CONTRACT.routes.signInInput, handler: ({ params, body }) => service.writeSignIn(params.id, body ?? {}) },
  { ...CONTRACT.routes.signInCancel, handler: ({ params }) => service.cancelSignIn(params.id) },
  { method: 'POST', path: CONTRACT.localRoutes.accounts, local: true, handler: ({ body }) => announced(service, body) },
  { method: 'POST', path: CONTRACT.projectRoutes.accounts, project: true, handler: ({ project, body }) => announced(service, own(body, project)) },
]
