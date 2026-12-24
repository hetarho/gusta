import { execFile } from 'node:child_process'
import { commitIdentity, IDENTITY } from './git-identity.mjs'

// Keep project creation and maintenance independent of a calling Git hook,
// its index and any user-defined hooks, templates or filters.
export function gitAt(cwd, objects) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' })
  if (objects) env.GIT_OBJECT_DIRECTORY = objects
  // A commit carries the owner's configured identity, and GUSTA's where Git has none (ARCH-25). A commit made in a
  // scratch repository belongs to the project whose object store it writes.
  const owner = () => commitIdentity(objects ?? cwd, { env: Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.startsWith('GIT_') || /^GIT_(CONFIG_\w+|(AUTHOR|COMMITTER)_(NAME|EMAIL))$/.test(key))) })
  return async (args, input) => {
    const identity = /^commit(-tree)?$/.test(args[0]) ? await owner() : {}
    return new Promise((resolve, reject) => {
      const child = execFile('git', ['-c', 'core.hooksPath=' + env.GIT_CONFIG_GLOBAL, '-c', 'core.fsmonitor=false',
        '-c', 'user.name=' + IDENTITY.name, '-c', 'user.email=' + IDENTITY.email, ...args],
      { cwd, env: { ...env, ...identity }, timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, (error, out) => error ? reject(error) : resolve(out.replace(/\r?\n$/, '')))
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    })
  }
}

// A new child owns its history even when the selected parent is another checkout.
export async function initializeProjectGit(root, land) {
  const git = gitAt(root)
  await git(['init', '--quiet', '--template=', ...(land ? ['--initial-branch=' + land] : [])])
  await git(['config', '--local', 'gusta.initialBranch', await git(['symbolic-ref', '--short', 'HEAD'])])
  return git
}

// Only apply instruction blocks explicitly enabled by the effective settings.
export async function managedInstructions(targetRoot, settings) {
  if (settings['agent-block'] !== true) return []
  const { agentBlock } = await import('./agent-block.mjs')
  const block = await agentBlock({ targetRoot }, { readSetting: (_, key) => settings[key] })
  if (!block.ok) throw new Error('Review broken GUSTA instruction markers.')
  return block.files.filter(file => file.changed).map(file => file.path)
}
