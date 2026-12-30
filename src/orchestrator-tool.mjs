import nodeFs from 'node:fs'
import path from 'node:path'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { familyTier, TIERS } from './agent-catalog.mjs'
import { MIN_PACE } from './agent-route.mjs'
import { scoreRoutes } from './agent-score.mjs'
import { accountKey, accountPace, activeLimits, fiveHourShare, limitHolds, modelGroup, modelShare } from './provider-limits.mjs'
import { AGENT_TOOLS } from './providers.mjs'
import { scoreRows } from './route-score.mjs'

// Which tool and account a conversation runs on next (ARCH-52): the lobby, the rooms and the Chat of one tool.

// The model of a tool that stands for its own setting: its largest one, of the models that setting counts with.
export const largestOf = tool => Object.keys(TIERS[tool]).filter(family => !modelGroup(tool, family))
  .reduce((best, family) => TIERS[tool][family] > TIERS[tool][best] ? family : best)

// The accounts of a tool in a catalog that can run, whatever their limits. `signedOut`: the sign-ins that a turn refused.
export const runnableLabels = (catalog, tool, { excludedAccounts, signedOut = [] } = {}) =>
  (catalog.tools.find(entry => entry.tool === tool)?.accounts ?? [{ label: DEFAULT_ACCOUNT }])
    .filter(({ label, loggedIn }) => loggedIn !== false && !excludedAccounts?.includes(accountKey(tool, label)) &&
      !signedOut.some(block => block.tool === tool && (block.account ?? DEFAULT_ACCOUNT) === label)).map(({ label }) => label)

/**
 * The accounts of a conversation in the order they would run, as the route record of a turn has them:
 * { kind, scores } with a row of `scoreRows` for each account, the best first. Pure: it reads the stored figures it is given.
 * An account at a limit stands last, and one past the switch rule behind all that are under it.
 * @param {{tool: string, labels: string[]}[]} tools in the order of the policy, with the accounts that can run
 * @param {object | null} limits the record of limits and usage
 * @param {Record<string, string>} models the model the owner chose for the conversation, by tool
 * @param {string | null} current the tool the conversation runs on. It wins a tie.
 * @param {string | null} preferred the tool of the `orchestrator` setting
 */
export function scoreConversation({ tools, limits, models, switchAt = null, minPace = null, ranking = null, current = null, preferred = null, now }) {
  const store = limits ?? { entries: [] }, active = activeLimits(store, now)
  const seats = tools.flatMap(({ tool, labels }, place) => labels.map(account => {
    const model = models?.[tool] ?? null, scored = model ?? largestOf(tool), { pace = null, unused = null } = accountPace(store, tool, account, now, model) ?? {}
    return { tool, account, model: scored, runs: model, tier: familyTier(tool, scored).tier, order: tool === current ? -1 : place,
      pace, unused, fiveHour: modelGroup(tool, model) ? null : fiveHourShare(store, tool, account, now),
      limit: active.find(limit => (limit.account ?? DEFAULT_ACCOUNT) === account && limitHolds(limit, { tool, model }))?.reason ?? null,
      past: switchAt !== null && modelShare(store, tool, model, now, account) >= switchAt }
  }))
  const open = seats.filter(({ limit }) => !limit), under = open.filter(({ past }) => !past), over = open.filter(({ past }) => past)
  const rated = [under, over].flatMap(entries => {
    const { ordered, dropped } = scoreRoutes(entries, { kind: 'orchestrate', ranking, minPace: minPace ?? MIN_PACE, current, preferred: ({ tool }) => tool === preferred })
    const why = entry => dropped.find(({ tool, account }) => tool === entry.tool && account === entry.account)?.reasons ?? []
    return (ordered[0]?.lastResort ? ordered : [...ordered, ...dropped])
      .map(entry => ({ ...entry, reasons: [...(entry.past && under.length ? ['over-switch'] : []), ...why(entry)] }))
  })
  const home = ({ tool }) => tool === current ? 0 : tool === preferred ? 1 : 2
  const held = seats.filter(({ limit }) => limit).sort((a, b) => home(a) - home(b))
  const rows = scoreRows({
    candidates: rated.map(({ tool, account, runs, score, parts, past, lastResort }) => ({ tool, account, model: runs, total: score, parts, ...(lastResort && !(past && under.length) ? { lastResort } : {}) })),
    skipped: rated.flatMap(({ tool, account, reasons }) => reasons.map(reason => ({ option: { tool, account }, reason }))),
  })
  return { kind: 'orchestrate', scores: [...rows, ...held.map(({ tool, account, limit }) => ({ tool, account, reasons: [limit] }))] }
}

// The tools of such a record, the best first.
export const toolOrder = ({ scores }) => [...new Set(scores.map(({ tool }) => tool))]

/**
 * The tool that each automatic conversation runs on, by the key of the conversation, `<place>/<conversation>`. It outlasts
 * the server. A missing or damaged file, or one without the key, says that there is none yet.
 */
export function conversationTools({ file, fs = nodeFs }) {
  let kept
  try { kept = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}).filter(([, tool]) => AGENT_TOOLS.includes(tool))) } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    kept = new Map()
  }
  // The tool counts for this server also when it cannot be stored. No turn fails for it.
  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(kept)) + '\n', { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    } catch (error) { process.emitWarning(`The tool of a conversation could not be stored: ${error.code ?? error.name}`) }
  }
  return {
    get: key => kept.get(key) ?? null,
    // null: none, so the score starts afresh.
    set(key, tool) {
      if ((kept.get(key) ?? null) === tool) return
      if (tool) kept.set(key, tool)
      else kept.delete(key)
      save()
    },
    // The place is gone, with all its conversations.
    forget(place) {
      const gone = [...kept.keys()].filter(key => key.startsWith(`${place}/`))
      for (const key of gone) kept.delete(key)
      if (gone.length) save()
    },
  }
}
