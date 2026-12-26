// The owner's tool and model choices of the lobby or of the rooms (HYPER-38): one file, and the models each tool lists.
import nodeFs from 'node:fs'
import path from 'node:path'
import { accounts, DEFAULT_ACCOUNT } from './accounts.mjs'
import { modelName, modelNames, reportedModels } from './agent-catalog.mjs'
import { accountKey } from './provider-limits.mjs'
import { AGENT_TOOLS, validChatModel } from './providers.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// `keepMs`: how long one read of the tools' models serves every caller. `count`: the most models shown of one tool.
export const MODELS = { keepMs: 10 * 60_000, count: 64 }

// The field of the chosen tool beside the models of a key. No tool can have this name, and an earlier version skips it.
const CHOSEN = ':tool'

// One text for each of CONTRACT.toolReasons.
const REASONS = {
  'not-installed': ['This tool is not installed on the server.', '이 도구는 서버에 설치되어 있지 않습니다.'],
  'signed-out': ['This tool is not signed in.', '이 도구는 로그인되어 있지 않습니다.'],
  'not-allowed': ['The agents policy does not allow this tool.', 'agents 정책이 이 도구를 허용하지 않습니다.'],
  'signed-out-in-rooms': ['This tool is not signed in for rooms. Sign in from the accounts view.', '이 도구는 작업방용으로 로그인되어 있지 않습니다. 계정 화면에서 로그인하세요.'],
}
const CANNOT_RUN = ['This tool cannot run here now.', '이 도구는 지금 여기에서 쓸 수 없습니다.']

// Why a turn on the chosen tool is refused. `until`: when the limits of its accounts end.
export function chosenRefusal(t, tool, reason, until) {
  return {
    limit: t(`Every account of the chosen tool ${tool} is at its usage limit until ${until}.`, `고른 도구 ${tool}: 모든 계정이 사용량 한도입니다. ${until}까지 쓸 수 없습니다.`),
    'not-installed': t(`The chosen tool ${tool} is not installed on the server.`, `고른 도구 ${tool}: 서버에 설치되어 있지 않습니다.`),
    'signed-out': t(`The chosen tool ${tool} is not signed in. Sign in again or choose another tool.`, `고른 도구 ${tool}: 로그인되어 있지 않습니다. 다시 로그인하거나 다른 도구를 고르세요.`),
    'not-allowed': t(`The agents policy does not allow the chosen tool ${tool}.`, `고른 도구 ${tool}: agents 정책이 허용하지 않습니다.`),
    'signed-out-in-rooms': t(`The chosen tool ${tool} is not signed in for rooms. Sign in from the accounts view or choose another tool.`, `고른 도구 ${tool}: 작업방용으로 로그인되어 있지 않습니다. 계정 화면에서 로그인하거나 다른 도구를 고르세요.`),
  }[reason] ?? t(`The chosen tool ${tool} cannot run here now.`, `고른 도구 ${tool}: 지금 여기에서 쓸 수 없습니다.`)
}

// The accounts of a tool that the policy leaves, by label.
export const allowedLabels = (policy, tool, entries) => [DEFAULT_ACCOUNT, ...entries.filter(entry => entry.tool === tool).map(({ label }) => label)]
  .filter(label => !policy.excludedAccounts?.includes(accountKey(tool, label)))

/**
 * What the tools last said of themselves, for the owner's choice. No model is called.
 * @param {() => Promise<{tools: object[]}>} read what `agentCatalog` answers
 * @param {(tool: string, label: string) => Promise<boolean | null>} signIn asks one tool
 */
export function toolCatalog({ read, signIn, clock = Date.now }) {
  let kept = null, reading = null
  // Callers at the same time share one read.
  const list = () => reading ??= Promise.resolve().then(read).then(catalog => {
    kept = { catalog, at: clock() }
    return catalog
  }).finally(() => { reading = null })
  return {
    list,
    // The next look reads the tools again.
    outdate() { kept = null },
    // Every tool and whether it can run under this policy, a ToolState of the contract each (HYPER-38).
    // `closed(tool, labels)`: for a tool with a sign-in of its own in the place, the reason why none of the accounts is
    // signed in there, or null when one is. undefined: the sign-in the server itself has counts.
    async states(policy, closed = () => undefined) {
      const fresh = kept && clock() - kept.at < MODELS.keepMs ? kept.catalog : null
      const { tools } = fresh ?? await list().catch(() => ({ tools: [] }))
      const entries = accounts()
      async function reasonOf(tool) {
        const known = tools.find(entry => entry.tool === tool)
        const labels = allowedLabels(policy, tool, entries)
        const allowed = policy.tools.includes(tool) && labels.length > 0
        const barred = await closed(tool, labels)
        if (barred !== undefined) return barred ?? (allowed ? null : 'not-allowed')
        if (known?.installed) {
          if (!allowed) return 'not-allowed'
          const profiles = known.accounts ?? [{ label: DEFAULT_ACCOUNT, loggedIn: known.loggedIn }]
          if (profiles.some(({ label, loggedIn }) => labels.includes(label) && loggedIn !== false)) return null
        }
        // The owner can have installed it or signed in since. Only this tool is asked.
        if (allowed) {
          const signedIn = await Promise.all(labels.map(label => signIn(tool, label).catch(() => null)))
          if (signedIn.includes(true)) return null
        }
        return known?.installed ? 'signed-out' : 'not-installed'
      }
      return Promise.all(AGENT_TOOLS.map(async tool => {
        const reason = await reasonOf(tool)
        return { tool, available: !reason, reason }
      }))
    },
  }
}

const nullOrText = value => value === null || typeof value === 'string'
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
 * A key is a place, the lobby or a room's project id, or `<place>/<conversation>`. A place has the choice made last in
 * it, which counts for a conversation without a choice of its own. Each keeps the chosen tool, or none for automatic, and
 * one model per tool, so a return to a tool finds its choice.
 * @param {(key: string, now: {choice: {tool: string | null}, tool: string | null, model: string | null}) => void} announce
 *   tells every device
 * @param {(key: string, running: string | null) => ToolState[] | Promise<ToolState[]>} [tools] which tools can run in the
 *   place of the key, a ToolState of the contract each. Without it the running tool is the only one.
 * @param {(key: string, tool: string) => Promise<string | null>} [own] reads the model of the tool's own setting in the
 *   place of the key, without a model call. `reported`: see modelMemory.
 */
export function modelChoices({ file, catalog, announce, clock = Date.now, fs = nodeFs, own = async () => null, reported = reportedModels,
  tools = (_, running) => running ? [{ tool: running, available: true, reason: null }] : [] }) {
  const list = modelLists(catalog, clock)
  let stored = load()
  const shown = new Map() // key → the tool the devices know of
  const turns = new Map() // key → { tool, model } of the last turn that named its model
  const settings = new Map() // place and tool → one reading of the tool's own setting

  // A missing or damaged file only loses the choices.
  function load() {
    let saved
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    return new Map(Object.entries(saved ?? {}).map(([key, models]) =>
      [key, Object.fromEntries(Object.entries(models ?? {})
        .filter(([tool, value]) => tool === CHOSEN ? AGENT_TOOLS.includes(value) : validChatModel(tool, value)))]))
  }

  const placeOf = key => key.split('/', 1)[0]
  const entryOf = key => stored.get(key) ?? stored.get(placeOf(key)) ?? {}
  const chosen = key => entryOf(key)[CHOSEN] ?? null
  const modelsOf = key => {
    const { [CHOSEN]: _, ...models } = entryOf(key)
    return models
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
    const model = modelsOf(key)[tool]
    return model && (!models || models.includes(model)) ? model : null
  }

  // The own setting is read once for the time of the model lists, also when it could not be read.
  async function readOwn(key, tool) {
    const at = `${placeOf(key)}\0${tool}`
    let reading = settings.get(at)
    if (!reading || clock() - reading.at >= MODELS.keepMs) {
      reading = { at: clock(), model: Promise.resolve().then(() => own(key, tool)).catch(() => null) }
      settings.set(at, reading)
    }
    const model = await reading.model
    if (model) reported.add(model)
  }

  // The names the screens show, beside the values that choose: of the listed models and of the last turn's.
  function named(key, tool, models) {
    const ids = reported.all(), last = turns.get(key)
    return { names: modelNames(tool, models, ids),
      ...(last && last.tool === tool && { ran: { model: last.model, name: modelName(tool, last.model, ids) } }) }
  }

  // `known()` is the tool the conversation runs, or undefined before it ran one. `find()` then works it out. A chosen
  // tool comes before both: the conversation is never left on another one. `choice` stands for one not stored yet.
  // The tool can change while its models are read.
  async function read(key, { known, find }, choice) {
    const settled = () => (choice ? choice.tool : chosen(key)) ?? known()
    let before, tool, models, usable
    do {
      before = settled()
      tool = before ?? await find()
      ;[models, usable] = await Promise.all([tool && list(tool), tools(key, tool), tool && readOwn(key, tool)])
    } while (![before, tool].includes(settled()))
    const model = choiceOf(key, tool, models)
    // A choice stays while the list cannot be read, so it has a name too.
    const listed = models ?? []
    return { choice: { tool: choice ? choice.tool : chosen(key) }, tool, model, models: listed, tools: usable,
      ...named(key, tool, model && !listed.includes(model) ? [model, ...listed] : listed) }
  }

  async function state(key, running) {
    const now = await read(key, running)
    ran(key, now.tool)
    return now
  }

  function ran(key, running) {
    const tool = chosen(key) ?? running, before = shown.get(key)
    shown.set(key, tool)
    if (before !== undefined && before !== tool) void moved(key, tool)
  }

  async function moved(key, tool) {
    const models = modelsOf(key)[tool] ? await list(tool) : null
    // Meanwhile the tool can have changed again, or the project can be gone.
    if (shown.get(key) === tool) announce(key, { choice: { tool: chosen(key) }, tool, model: choiceOf(key, tool, models) })
  }

  return {
    state,
    // The tool the owner chose for the next turn, or null for automatic.
    chosen,
    // Says which tool the conversation runs now. The devices hear of a change.
    ran,
    // A turn of this tool ended and named its model. The devices read the state again for its name.
    finished(key, tool, model) {
      const last = turns.get(key)
      if (!tool || !model || (last?.tool === tool && last.model === model)) return
      turns.set(key, { tool, model })
      if (shown.get(key) === tool) void moved(key, tool)
    },
    // The models of a turn that starts now, { [tool]: model }. A later change is for the next turn.
    async turn(key) {
      const models = modelsOf(key)
      await Promise.all(Object.keys(models).map(async tool => {
        if (await list(tool).then(listed => listed && !listed.includes(models[tool]))) delete models[tool]
      }))
      return models
    },
    // `body` is a ModelRequest of the contract.
    // `others`: the other conversations of the place. Those without a choice of their own keep the one that counts now.
    async choose(key, running, body, others = []) {
      const { choice, tool, model } = body ?? {}
      const picksModel = choice === undefined || model !== undefined
      if (choice !== undefined && !nullOrText(choice?.tool)) throw refuse(400, 'Name a tool in the choice, or null for automatic.')
      if (picksModel && (typeof tool !== 'string' || !nullOrText(model))) throw refuse(400, 'Name a tool and a model, or null for automatic.')
      const [now, t] = [await state(key, running), translator(await readUiLanguage())]
      if (choice?.tool) {
        const { available, reason = null } = now.tools.find(entry => entry.tool === choice.tool) ?? {}
        if (!available) throw refuse(409, t(...REASONS[reason] ?? CANNOT_RUN), { ...now, reason })
      }
      const then = choice ? await read(key, running, choice) : now
      if (picksModel) {
        if (tool !== then.tool) throw refuse(409, t('The conversation runs another tool now. Choose again.', '지금은 다른 도구로 대화합니다. 다시 고르세요.'), now)
        if (model !== null && !then.models.includes(model)) throw refuse(409, t('The tool does not offer this model now. Choose again.', '도구가 지금 이 모델을 제공하지 않습니다. 다시 고르세요.'), now)
        then.model = model
      }
      const next = new Map(stored)
      for (const other of others) next.set(other, entryOf(other))
      for (const changed of new Set([key, placeOf(key)])) {
        const entry = { ...entryOf(changed) }
        const put = (field, value) => { if (value === null) delete entry[field]; else entry[field] = value }
        if (choice) put(CHOSEN, choice.tool)
        if (picksModel) put(tool, model)
        next.set(changed, entry)
      }
      save(next)
      shown.set(key, then.tool)
      announce(key, { choice: then.choice, tool: then.tool, model: then.model })
      return then
    },
    // The place is gone, with the choices of all its conversations.
    forget(place) {
      for (const map of [shown, turns]) for (const key of map.keys()) if (placeOf(key) === place) map.delete(key)
      for (const at of settings.keys()) if (at.split('\0')[0] === place) settings.delete(at)
      const kept = [...stored].filter(([key]) => placeOf(key) !== place)
      if (kept.length < stored.size) save(new Map(kept))
    },
  }
}
