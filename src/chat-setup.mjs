import { readSettings, vibeSettings, YAMMY_LEVELS } from './settings.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { inspectProviders } from './work-providers.mjs'
import { SkillPackageError } from './errors.mjs'

// What the Chat policy sheet shows. Never forward version output, paths or other settings to the editor.
export async function readSetup({ root, env }, { settings = readSettings, inspect = inspectProviders, catalog = agentCatalog } = {}) {
  const [read, { providers }, { tools }] = await Promise.all([settings({ root }), inspect({ targetRoot: root, env }),
    catalog({ targetRoot: root, env })])
  const { text, tools: routed, switchAt, source, warning = null } = policyFromSettings(read.settings)
  const known = new Map(tools.map(entry => [entry.tool, entry]))
  return {
    policy: { text, tools: routed, switchAt, source, warning },
    yammyLevel: read.values['yammy-level'],
    // Signed out only when the tool says so: an unreadable login is never guessed.
    tools: providers.map(({ provider, compatible }) => ({ tool: provider,
      available: compatible === true && known.get(provider)?.loggedIn !== false, usage: known.get(provider)?.usage ?? null })),
    levels: [...YAMMY_LEVELS],
  }
}

// Only the Yammy scope is saved here: a policy change goes to the coordinator, which interprets it.
// The registry validates the value before anything is written. The owner commits the file.
export async function saveSetup({ root, yammyLevel, global = false, ...other }, { write = vibeSettings } = {}) {
  if (Object.keys(other).length || typeof global !== 'boolean' || typeof yammyLevel !== 'string') {
    throw new SkillPackageError('yammy-level만 저장할 수 있습니다.')
  }
  const set = [`yammy-level=${yammyLevel}`]
  await write(global ? { global: true, set } : { targetRoot: root, set })
}
