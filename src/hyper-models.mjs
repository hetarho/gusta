// The owner's model choices of the lobby or of the rooms (HYPER-38): one file, and the models each tool lists.
import nodeFs from 'node:fs'
import path from 'node:path'
import { validChatModel } from './providers.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// `keepMs`: how long one read of the tools' models serves every caller. `count`: the most models shown of one tool.
export const MODELS = { keepMs: 10 * 60_000, count: 64 }

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// `catalog` reads what `agentCatalog` answers. The result resolves to a tool's model ids, or null when they cannot be read.
export function modelLists(catalog, clock = Date.now) {
  let reading, readAt
  function read() {
    readAt = clock()
    return reading = Promise.resolve().then(catalog).then(({ tools }) => new Map(tools
      .filter(({ status, models }) => status === 'ok' && models?.length)
      .map(({ tool, models }) => [tool, models.filter(entry => !entry.superseded && validChatModel(tool, entry.model)).slice(0, MODELS.count).map(({ model }) => model)])),
    () => new Map())
  }
  return async function list(tool) {
    const kept = reading && clock() - readAt < MODELS.keepMs ? reading : null
    const found = (await (kept ?? read())).get(tool)
    if (found || !kept) return found ?? null
    // The tool can have been installed or signed in since. Callers that find this together share the next read.
    return (await (reading === kept ? read() : reading)).get(tool) ?? null
  }
}

/**
 * A key is one conversation place: the lobby or a room's project id. Each keeps one model per tool, so a return to a
 * tool finds its choice.
 * @param {(key: string, now: {tool: string | null, model: string | null}) => void} announce tells every device
 */
export function modelChoices({ file, catalog, announce, clock, fs = nodeFs }) {
  const list = modelLists(catalog, clock)
  let stored = load()
  const shown = new Map() // key → the tool the devices know of

  // A missing or damaged file only loses the choices.
  function load() {
    let saved
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    return new Map(Object.entries(saved ?? {}).map(([key, models]) =>
      [key, Object.fromEntries(Object.entries(models ?? {}).filter(([tool, model]) => validChatModel(tool, model)))]))
  }

  // A change counts only once it is stored.
  function save(next) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(next)) + '\n', { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
    stored = next
  }

  // A list that could not be read takes the choice as it is.
  function choiceOf(key, tool, models) {
    const model = stored.get(key)?.[tool]
    return model && (!models || models.includes(model)) ? model : null
  }

  // `known()` is the tool the conversation runs, or undefined before it ran one. `find()` then works it out.
  // The tool can change while its models are read.
  async function state(key, { known, find }) {
    let tool, models
    do {
      tool = known() ?? await find()
      models = tool && await list(tool)
    } while ((known() ?? tool) !== tool)
    ran(key, tool)
    return { tool, model: choiceOf(key, tool, models), models: models ?? [] }
  }

  function ran(key, tool) {
    const before = shown.get(key)
    shown.set(key, tool)
    if (before !== undefined && before !== tool) void moved(key, tool)
  }

  async function moved(key, tool) {
    const models = stored.get(key)?.[tool] ? await list(tool) : null
    // Meanwhile the tool can have changed again, or the project can be gone.
    if (shown.get(key) === tool) announce(key, { tool, model: choiceOf(key, tool, models) })
  }

  return {
    state,
    // Says which tool the conversation runs now. The devices hear of a change.
    ran,
    // The models of a turn that starts now, { [tool]: model }. A later change is for the next turn.
    async turn(key) {
      const models = { ...stored.get(key) }
      await Promise.all(Object.keys(models).map(async tool => {
        if (await list(tool).then(listed => listed && !listed.includes(models[tool]))) delete models[tool]
      }))
      return models
    },
    async choose(key, tools, body) {
      const { tool, model } = body ?? {}
      if (typeof tool !== 'string' || (model !== null && typeof model !== 'string')) throw refuse(400, 'Name a tool and a model, or null for automatic.')
      const [now, t] = [await state(key, tools), translator(await readUiLanguage())]
      if (tool !== now.tool) throw refuse(409, t('The conversation runs another tool now. Choose again.', '지금은 다른 도구로 대화합니다. 다시 고르세요.'), now)
      if (model !== null && !now.models.includes(model)) throw refuse(409, t('The tool does not offer this model now. Choose again.', '도구가 지금 이 모델을 제공하지 않습니다. 다시 고르세요.'), now)
      const { [tool]: _, ...others } = stored.get(key) ?? {}
      save(new Map(stored).set(key, model === null ? others : { ...others, [tool]: model }))
      announce(key, { tool, model })
      return { ...now, model }
    },
    forget(key) {
      shown.delete(key)
      if (stored.has(key)) save(new Map([...stored].filter(([other]) => other !== key)))
    },
  }
}
