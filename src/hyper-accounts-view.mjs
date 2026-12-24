import { startSignIn } from './account-sign-in.mjs'
import { addAccount, removeAccount } from './accounts.mjs'
import { accountIdentity, accountSignIn, accountUsageReport, agentCatalog } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { accountUsage, lobbyDirectory } from './hyper-lobby.mjs'
import { accountKey, recordUsage, usageStatement } from './provider-limits.mjs'

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })
// The registry and the relay say why they refuse, and the owner reads it.
function refused(error) {
  if (!(error instanceof SkillPackageError)) throw error
  throw refusal(error.details.some(({ code }) => code === 'sign-in-running') ? 409 : 400, error.message)
}

// When each account last signed in, and whether a rejection of it still stands, from the journal. A `signedIn` with
// `after` answers one rejection: the sign-in happened at some time since then.
function signIns(journal) {
  const states = new Map()
  for (const { id, at, kind, data } of journal?.since(0, ['system']) ?? []) {
    if (kind !== 'accounts') continue
    const { added, signIn, signedIn } = data ?? {}
    if (added) states.set(accountKey(added.tool, added.label), { since: Date.parse(at) })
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
  const running = (tool, label) => [...sessions.values()].filter(session => session.relay && (!tool || (session.tool === tool && session.label === label)))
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
      return { tool, label, profileKept: true }
    },
    startSignIn({ tool, label }) {
      let relay
      try { relay = relayOf({ tool, label }, { probe: (tool, label) => signIn(tool, label, { env, cwd: root }) }) }
      catch (error) { refused(error) }
      for (const [id, old] of sessions) if (!old.relay && old.tool === tool && old.label === label) sessions.delete(id)
      const session = { tool, label, relay }
      sessions.set(relay.id, session)
      relay.done.then(state => {
        session.ended = { next: relay.read().next, state }
        session.relay = null
        if (state === 'signed-in') context.journal.append('system', 'accounts', { signedIn: { tool, account: label } })
      }).catch(error => process.emitWarning(`A finished sign-in was not recorded: ${error.message}`))
      return { id: relay.id }
    },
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
      context.journal.append('system', 'accounts', { signIn: { tool, account, project: room } }, ...(met ? [met] : []))
    },
    async worked({ tool, account, startedAt, project } = {}) {
      await checked('sign-in report', { tool, project }, [account])
      if (!Number.isFinite(startedAt)) throw Object.assign(new Error('Invalid sign-in report.'), { statusCode: 400 })
      context.services.notices?.worked({ tool, account, startedAt })
    },
    // What tells, without a model call, that an account works again: the tool's own status (null = it does
    // not say) and when the account's usage was last reported (NaN = never).
    async signInState(tool, account) {
      const [loggedIn, { usage }] = await Promise.all([signIn(tool, account, { env, cwd: root }).catch(() => null), accountUsage(context)])
      return { loggedIn, usedAt: Date.parse(usage[accountKey(tool, account)]?.at) }
    },
    async list() {
      const [{ tools }, limits] = await Promise.all([catalog({ targetRoot: root, env }), accountUsage(context)])
      const now = clock(), at = new Date(now).toISOString(), states = signIns(context.journal)
      const read = []
      const rows = await Promise.all(tools.flatMap(({ tool, accounts }) => accounts.map(async ({ label, loggedIn }) => {
        const key = accountKey(tool, label), { since, rejected } = states.get(key) ?? {}, options = { env, cwd: root }
        // Reported usage ends a rejection (signInState), and the tool can answer from its cache: ask no rejected account.
        const [identifier, reported] = await Promise.all([identity(tool, label, options).catch(() => null),
          loggedIn === false || rejected ? null : usageReport(tool, label, options).catch(() => null)])
        const seen = reported && { ...reported, at }
        if (seen) read.push({ tool, account: label, ...seen })
        return { tool, label, loggedIn, identifier, ...usageStatement(seen ? { usage: { [key]: seen } } : limits, tool, { account: label, now, since }) }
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
  { ...CONTRACT.routes.signIn, handler: ({ params }) => service.startSignIn(params) },
  { ...CONTRACT.routes.signInState, handler: ({ params, query }) => service.readSignIn(params.id, Math.max(0, Number(query.get('after')) || 0)) },
  { ...CONTRACT.routes.signInInput, handler: ({ params, body }) => service.writeSignIn(params.id, body ?? {}) },
  { ...CONTRACT.routes.signInCancel, handler: ({ params }) => service.cancelSignIn(params.id) },
  { method: 'POST', path: CONTRACT.localRoutes.accounts, local: true, handler: ({ body }) => announced(service, body) },
  { method: 'POST', path: CONTRACT.projectRoutes.accounts, project: true, handler: ({ project, body }) => announced(service, own(body, project)) },
]
