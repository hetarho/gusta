import { parseSettings, readGlobalSettings, readSettings, vibeSettings, YAMMY_LEVELS, AGENT_TOOLS } from './settings.mjs'
import { BY_DIFFICULTY, OWN, modelChoice, modelsFromSettings, parseModels, policyFromSettings } from './agent-policy.mjs'
import { agentCatalog, modelName, modelNames, reportedModels } from './agent-catalog.mjs'
import { inspectProviders } from './work-providers.mjs'
import { SkillPackageError } from './errors.mjs'

// The models a tool lists that agents-models can name.
const selectable = (entry) => (entry?.models ?? []).filter((item) => !item.superseded &&
  parseModels(`${entry.tool}:${item.model}`) !== null).map((item) => item.model)

// What the Chat policy sheet shows. Never forward version output, paths or other settings to the editor.
// `own(tool)` reads the model of the tool's own setting without a model call. `reported`: see modelMemory.
export async function readSetup({ root, env }, { settings = readSettings, inspect = inspectProviders, catalog = agentCatalog,
  own = async () => null, reported = reportedModels } = {}) {
  const [read, { providers }, { tools }] = await Promise.all([settings({ root }), inspect({ targetRoot: root, env }),
    catalog({ targetRoot: root, env })])
  const { text, tools: routed, switchAt, source, warning = null } = policyFromSettings(read.settings)
  const known = new Map(tools.map(entry => [entry.tool, entry]))
  const chosen = modelsFromSettings(read.settings)
  return {
    policy: { text, tools: routed, switchAt, source, warning },
    yammyLevel: read.values['yammy-level'],
    yammyHours: read.values['yammy-hours'],
    // Signed out only when the tool says so: an unreadable login is never guessed.
    // model null = the tool's own setting, saved or by default. A saved model the tool no longer lists stays: routing
    // ignores it and picks by difficulty, so the sheet must show it and let the owner clear it.
    // `names`: each model, and the saved one, as the sheet shows it. `own`: the model of the tool's own setting, null when not read.
    tools: await Promise.all(providers.map(async ({ provider, compatible }) => {
      const models = selectable(known.get(provider))
      const usageReason = known.get(provider)?.usageReason
      // One reading for a tool, never one for a model. It is not tried again.
      const setting = known.get(provider)?.installed ? await Promise.resolve().then(() => own(provider)).catch(() => null) : null
      if (setting) reported.add(setting)
      const choice = modelChoice(chosen, provider), model = choice === OWN ? null : choice
      const shown = model === null || model === BY_DIFFICULTY || models.includes(model) ? models : [...models, model]
      return { tool: provider, available: compatible === true && known.get(provider)?.loggedIn !== false,
        usage: known.get(provider)?.usage ?? null, ...(usageReason && { usageReason }), models, model,
        names: modelNames(provider, shown, reported.all()),
        own: setting ? { model: setting, name: modelName(provider, setting, reported.all()) } : null }
    })),
    levels: [...YAMMY_LEVELS],
  }
}

// The choices stored in the place a save writes to, with the default for a tool they do not name. A project
// without its own line starts from the inherited global one, so choosing for one tool keeps the others.
async function storedModels(root, global) {
  if (!global) return modelsFromSettings((await readSettings({ root })).settings)
  const value = parseSettings(await readGlobalSettings() ?? '').values['agents-models']
  return modelsFromSettings([{ key: 'agents-models', value }])
}

// The Yammy scope and the model choices are saved here: a policy change goes to the coordinator, which
// interprets it. `models` holds only the tools the owner changed, { tool: model | BY_DIFFICULTY | null = own setting };
// without it the choices stay. Everything is validated before the one write. The owner commits the file.
export async function saveSetup({ root, yammyLevel, models, global = false, ...other }, { write = vibeSettings, catalog } = {}) {
  if (Object.keys(other).length || typeof global !== 'boolean' || typeof yammyLevel !== 'string' ||
    (models !== undefined && (typeof models !== 'object' || models === null || Array.isArray(models)))) {
    throw new SkillPackageError('yammy-level과 도구별 모델만 저장할 수 있습니다.')
  }
  const set = [`yammy-level=${yammyLevel}`]
  const changes = Object.entries(models ?? {})
  if (changes.length) {
    const before = await storedModels(root, global), after = new Map(Object.entries(before))
    const named = changes.some(([, model]) => model !== null && model !== BY_DIFFICULTY)
    const listed = named ? new Map((await (catalog ?? (() => agentCatalog({ targetRoot: root })))()).tools
      .map((entry) => [entry.tool, selectable(entry)])) : new Map()
    for (const [tool, model] of changes) {
      if (!AGENT_TOOLS.includes(tool)) throw new SkillPackageError(`알 수 없는 도구입니다: ${tool}`)
      if (model !== null && model !== BY_DIFFICULTY && !listed.get(tool)?.includes(model)) {
        throw new SkillPackageError(`${tool}에 없는 모델입니다: ${model}. gusta agents로 모델을 확인하세요.`)
      }
      // A choice that already holds, by the tool's entry or by the default, gets no entry.
      const choice = model ?? OWN
      if (modelChoice(before, tool) !== choice) after.set(tool, choice)
    }
    const line = (choices) => [...choices].map(([tool, model]) => `${tool}:${model}`).join(',') || '-'
    // An unchanged choice is not written: it would pin the inherited value in the project.
    if (line(after) !== line(Object.entries(before))) set.push(`agents-models=${line(after)}`)
  }
  await write(global ? { global: true, set } : { targetRoot: root, set })
}
