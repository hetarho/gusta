import { agentCatalog } from './agent-catalog.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { accountUsage } from './hyper-lobby.mjs'
import { usageShare } from './provider-limits.mjs'

export function create(context) {
  const { root, env, clock = Date.now, deps = {} } = context
  const catalog = deps.agentCatalog ?? agentCatalog
  return {
    async switched({ tool, from, to, project } = {}) {
      const label = value => typeof value === 'string' && /^[a-z0-9-]{1,24}$/.test(value)
      const refuse = () => { throw Object.assign(new Error('Invalid account switch.'), { statusCode: 400 }) }
      if (!AGENT_TOOLS.includes(tool) || !label(from) || !label(to)) refuse()
      if (project !== null && (typeof project !== 'string' || !/^[a-f0-9]{12}$/.test(project))) refuse()
      const room = project === null ? null : await context.services?.projects?.find(project)
      if (project !== null && !room) refuse()
      context.journal.append('system', 'accounts', { switch: { tool, from, to, project: room ? { id: room.id, name: room.name } : null } })
    },
    async list() {
      const [{ tools }, limits] = await Promise.all([catalog({ targetRoot: root, env }), accountUsage(context)])
      const now = clock()
      return tools.flatMap(({ tool, accounts }) => accounts.map(({ label, loggedIn }) => ({
        tool, label, loggedIn, usage: tool === 'claude' ? usageShare(limits, tool, now, label) : null,
      })))
    },
  }
}

export const routes = (_context, service) => [
  { ...CONTRACT.routes.accounts, handler: () => service.list() },
  { method: 'POST', path: '/local/accounts', local: true, handler: ({ body }) => service.switched(body ?? {}) },
]
