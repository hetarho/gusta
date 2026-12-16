export const PACKAGE_NAME = '@haeram/gusta'
export const LOCK_FILE = '.gusta-lock.json'

export const AGENT_CONFIG = Object.freeze({
  claude: {
    root: '.claude/skills',
    include(relativePath) {
      return relativePath !== 'agents' && !relativePath.startsWith('agents/')
    },
  },
  codex: {
    root: '.codex/skills',
    internalRoot: '.codex/gusta',
    include() {
      return true
    },
  },
  shared: {
    root: '.agents/skills',
    internalRoot: '.agents/gusta',
    include: () => true,
  },
})

// Both roots belong to the same install, including older copies under the public root.
export function skillRoots(agents = Object.keys(AGENT_CONFIG)) {
  return agents.flatMap((agent) => {
    const { root, internalRoot } = AGENT_CONFIG[agent]
    return internalRoot ? [root, internalRoot] : [root]
  })
}

