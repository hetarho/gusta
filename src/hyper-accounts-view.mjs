import { agentCatalog } from './agent-catalog.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { projectUsage } from './hyper-lobby.mjs'
import { usageShare } from './provider-limits.mjs'

export function create(context) {
  const { root, env, clock = Date.now, deps = {} } = context
  const catalog = deps.agentCatalog ?? agentCatalog
  return {
    async list() {
      const [{ tools }, limits] = await Promise.all([catalog({ targetRoot: root, env }), projectUsage(context)])
      const now = clock()
      return tools.flatMap(({ tool, accounts }) => accounts.map(({ label, loggedIn }) => ({
        tool, label, loggedIn, usage: usageShare(limits, tool, now, label),
      })))
    },
  }
}

export const routes = (_context, service) => [
  { ...CONTRACT.routes.accounts, handler: () => service.list() },
]
