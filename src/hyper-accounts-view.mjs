import { accountIdentity, accountSignIn, agentCatalog } from './agent-catalog.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { accountUsage } from './hyper-lobby.mjs'
import { accountKey, usageShare } from './provider-limits.mjs'

export function create(context) {
  const { root, env, clock = Date.now, deps = {} } = context
  const catalog = deps.agentCatalog ?? agentCatalog
  const identity = deps.accountIdentity ?? accountIdentity
  const signIn = deps.accountSignIn ?? accountSignIn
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

export const routes = (_context, service) => [
  { ...CONTRACT.routes.accounts, handler: () => service.list() },
  // Takes {tool, from, to, project} for a switch or {signIn: {tool, account, project}} for a rejected sign-in
  // or {signedIn: {tool, account, startedAt, project}} for a session that worked.
  { method: 'POST', path: CONTRACT.localRoutes.accounts, local: true, handler: ({ body }) =>
    body?.signIn ? service.rejected(body.signIn) : body?.signedIn ? service.worked(body.signedIn) : service.switched(body ?? {}) },
]
