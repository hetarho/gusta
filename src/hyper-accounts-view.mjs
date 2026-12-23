import { startSignIn } from './account-sign-in.mjs'
import { addAccount, removeAccount } from './accounts.mjs'
import { accountIdentity, accountSignIn, agentCatalog } from './agent-catalog.mjs'
import { SkillPackageError } from './errors.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { accountUsage } from './hyper-lobby.mjs'
import { accountKey, usageShare } from './provider-limits.mjs'

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })
// The registry and the relay say why they refuse, and the owner reads it.
function refused(error) {
  if (!(error instanceof SkillPackageError)) throw error
  throw refusal(error.details.some(({ code }) => code === 'sign-in-running') ? 409 : 400, error.message)
}

export function create(context) {
  const { root, env, clock = Date.now, deps = {} } = context
  const catalog = deps.agentCatalog ?? agentCatalog
  const identity = deps.accountIdentity ?? accountIdentity
  const signIn = deps.accountSignIn ?? accountSignIn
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
    async switched({ tool, from, to, project, pid } = {}) {
      const room = await checked('account switch', { tool, project }, [from, to])
      context.journal.append('system', 'accounts', { switch: { tool, from, to, project: room } })
      // A room's own engine runs in this process. A loop of the same project does not.
      if (room && pid === process.pid) context.services.rooms?.routed?.(room.id, to)
    },
    async rejected({ tool, account, project } = {}) {
      const room = await checked('sign-in report', { tool, project }, [account])
      context.journal.append('system', 'accounts', { signIn: { tool, account, project: room } })
    },
    async worked({ tool, account, startedAt, project } = {}) {
      await checked('sign-in report', { tool, project }, [account])
      if (!Number.isFinite(startedAt)) throw Object.assign(new Error('Invalid sign-in report.'), { statusCode: 400 })
      context.services.notices?.worked({ tool, account, startedAt })
    },
    // What tells, without a model call, that an account works again: the tool's own status (null = it does
    // not say) and when a session last reported the account's usage (NaN = never).
    async signInState(tool, account) {
      const [loggedIn, { usage }] = await Promise.all([signIn(tool, account, { env, cwd: root }).catch(() => null), accountUsage(context)])
      return { loggedIn, usedAt: Date.parse(usage[accountKey(tool, account)]?.at) }
    },
    async list() {
      const [{ tools }, limits] = await Promise.all([catalog({ targetRoot: root, env }), accountUsage(context)])
      const now = clock()
      return Promise.all(tools.flatMap(({ tool, accounts }) => accounts.map(async ({ label, loggedIn }) => ({
        tool, label, loggedIn, identifier: await identity(tool, label, { env, cwd: root }).catch(() => null), usage: tool === 'claude' ? usageShare(limits, tool, now, label) : null,
      }))))
    },
  }
}

// Takes {tool, from, to, project} for a switch or {signIn: {tool, account, project}} for a rejected sign-in
// or {signedIn: {tool, account, startedAt, project}} for a session that worked.
const announced = (service, body) =>
  body?.signIn ? service.rejected(body.signIn) : body?.signedIn ? service.worked(body.signedIn) : service.switched(body ?? {})

// The same body over the project channel, with the token's project in place of the one it names.
const own = (body, project) => body?.signIn ? { signIn: { ...body.signIn, project } }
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
