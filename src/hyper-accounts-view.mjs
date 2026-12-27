import { startSignIn } from './account-sign-in.mjs'
import { addAccount, DEFAULT_ACCOUNT, ownSignIn, removeAccount, signInPlace, signInSide } from './accounts.mjs'
import { accountIdentity, accountSignIn, accountUsageReport, agentCatalog } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { CONTRACT, SIGN_IN_SIDES } from './hyper-contract.mjs'
import { projectLauncher } from './hyper-launch.mjs'
import { accountUsage, lobbyDirectory } from './hyper-lobby.mjs'
import { TOOLS_HOLD } from './hyper-owner-view.mjs'
import { projectAccess } from './hyper-users.mjs'
import { accountKey, recordUsage, usageStatement } from './provider-limits.mjs'

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })
// The registry and the relay say why they refuse, and the owner reads it.
function refused(error) {
  if (!(error instanceof SkillPackageError)) throw error
  throw refusal(error.details.some(({ code }) => code === 'sign-in-running') ? 409 : 400, error.message)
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
  const launcherOf = deps.projectLauncher ?? (async () => projectLauncher({ users: await projectAccess({ env }), env: { ...env, GUSTA_HYPER: '1' } }))
  // The prepared sign-in of the project user for the relay.
  async function roomsSignIn(tool, label = DEFAULT_ACCOUNT) {
    if (!AGENT_TOOLS.includes(tool)) throw refusal(400, 'Unknown agent tool.')
    if (!place()) throw refusal(400, 'On this machine the rooms run under the same user as the lobby. One sign-in serves both: sign in without choosing rooms.')
    if (!twoSides(tool)) throw refusal(400, `${tool} shares one sign-in between the lobby and the rooms. Sign in to it once, without choosing rooms.`)
    const launcher = await launcherOf().catch(() => null)
    if (!launcher) throw refusal(400, 'The rooms cannot run as their own user on this machine, so there is no sign-in for rooms. Run gusta hyper doctor.')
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
          throw refusal(500, `The account is removed, but what the rooms stored for it was not deleted: ${error.message} Run gusta hyper doctor.`)
        })
      }
      return { tool, label, profileKept: true }
    },
    async startSignIn({ tool, label, side = 'lobby' }) {
      if (!SIGN_IN_SIDES.includes(side)) throw refusal(400, 'Choose the sign-in of the lobby or of the rooms.')
      // The tool is not replaced under a sign-in (HYPER-51): one asked for during the update starts after it, and one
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
    async dispose() { await cancel(running()) },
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
    async list() {
      const [{ tools }, limits] = await Promise.all([catalog({ targetRoot: root, env }), accountUsage(context)])
      const now = clock(), at = new Date(now).toISOString(), states = signIns(context.journal)
      const read = []
      const launcher = tools.some(({ tool }) => twoSides(tool)) ? await launcherOf().catch(() => null) : null
      const rows = await Promise.all(tools.flatMap(({ tool, accounts }) => accounts.map(async ({ label, loggedIn }) => {
        const key = accountKey(tool, label), { since, rejected } = states.get(key) ?? {}, options = { env, cwd: root }
        // Reported usage ends a rejection (signInState), and the tool can answer from its cache: ask no rejected account.
        const [identifier, reported, rooms] = await Promise.all([identity(tool, label, options).catch(() => null),
          loggedIn === false || rejected ? null : usageReport(tool, label, options).catch(() => null),
          twoSides(tool) ? roomsSide(launcher, tool, label) : null])
        const seen = reported && { ...reported, at }
        if (seen) read.push({ tool, account: label, ...seen })
        return { tool, label, loggedIn, identifier, sides: rooms && { lobby: { signedIn: loggedIn, identifier }, rooms }, ...usageStatement(seen ? { usage: { [key]: seen } } : limits, tool, { account: label, now, since }) }
      })))
      // One at a time: each is a read and a write of the same file. The lobby routes by it. The list does not need it.
      for (const seen of read) await record(lobbyDirectory(env), seen).catch(error => process.emitWarning(`A usage figure was not recorded: ${error.message}`))
      return rows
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
  { ...CONTRACT.routes.addAccount, handler: ({ body }) => service.add(body ?? {}) },
  { ...CONTRACT.routes.removeAccount, handler: ({ params }) => service.remove(params) },
  { ...CONTRACT.routes.signIn, handler: ({ params, body }) => service.startSignIn({ ...params, side: body?.side }) },
  { ...CONTRACT.routes.signInState, handler: ({ params, query }) => service.readSignIn(params.id, Math.max(0, Number(query.get('after')) || 0)) },
  { ...CONTRACT.routes.signInInput, handler: ({ params, body }) => service.writeSignIn(params.id, body ?? {}) },
  { ...CONTRACT.routes.signInCancel, handler: ({ params }) => service.cancelSignIn(params.id) },
  { method: 'POST', path: CONTRACT.localRoutes.accounts, local: true, handler: ({ body }) => announced(service, body) },
  { method: 'POST', path: CONTRACT.projectRoutes.accounts, project: true, handler: ({ project, body }) => announced(service, own(body, project)) },
]
