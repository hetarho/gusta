import { agentList, readSettings, vibeSettings, YAMMY_LEVELS } from './settings.mjs'
import { inspectProviders } from './work-providers.mjs'
import { SkillPackageError } from './errors.mjs'

// The two settings a Chat sheet can read and change. Never forward version
// output, paths or other settings to the editor.
export async function readSetup({ root, env }, { settings = readSettings, inspect = inspectProviders } = {}) {
  const [{ values }, { providers }] = await Promise.all([settings({ root }), inspect({ targetRoot: root, env })])
  return {
    agents: values.agents,
    yammyLevel: values['yammy-level'],
    tools: providers.map(({ provider, compatible }) => ({ tool: provider, available: compatible === true })),
    levels: [...YAMMY_LEVELS],
  }
}

// The registry validates both values before anything is written. The owner commits the file.
export async function saveSetup({ root, agents, yammyLevel, global = false, ...other }, { write = vibeSettings } = {}) {
  const given = [['agents', agentList(agents)?.join(',') ?? agents], ['yammy-level', yammyLevel]].filter(([, value]) => value !== undefined)
  if (Object.keys(other).length || typeof global !== 'boolean' || !given.length || given.some(([, value]) => typeof value !== 'string')) {
    throw new SkillPackageError('agents와 yammy-level만 저장할 수 있습니다.')
  }
  const set = given.map(([key, value]) => `${key}=${value}`)
  await write(global ? { global: true, set } : { targetRoot: root, set })
}
