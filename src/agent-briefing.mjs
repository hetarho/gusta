import { parseArgs } from 'node:util'
import { usageColumns } from './accounts-cli.mjs'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { agentCatalog, familyTier, projectSignInLine, SIGNED_OUT_FOR_PROJECTS } from './agent-catalog.mjs'
import { minPaceFromSettings } from './agent-policy.mjs'
import { MIN_PACE } from './agent-route.mjs'
import { SCORE_RULE, scoreRoutes, TWO_CLASS_KINDS } from './agent-score.mjs'
import { modelKey, readStrengths, strengthOf } from './agent-strengths.mjs'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'
import { largestOf } from './orchestrator-tool.mjs'
import { accountKey, accountPace, activeLimits, fiveHourShare, limitHolds, limitsRuntime, modelGroup, modelShare, readLimits, resetLabel } from './provider-limits.mjs'
import { readSetting, readSettings } from './settings.mjs'
import { readRenewal, renewalDue, startRenewal } from './strengths-renew.mjs'
import { accountStatement, localDay, refreshUsage, webServes } from './usage-read.mjs'
import { WORK_KINDS } from './work-ranking.mjs'

// What every coordinator reads before it assigns work (ARCH-45): the `agents` policy, the usage of each allowed
// account, the tool the score would choose for each kind of work and the strengths of each listed model. The briefing
// itself calls no model.

// A figure older than this is read again.
export const BRIEFING_AGE_MS = 10 * 60_000
// The most characters of the text. A renewed table can hold longer advice than the shipped one, so its texts are cut to fit.
export const BRIEFING_LENGTH = 6000

const NOTES = [
  'Name your choice as a preference: --prefer <tool>[/<model>][@<effort>], several in order with commas between them. The CLI passes over one that cannot run now.',
  'The strengths are advice. A wish of the owner in the policy stands over them. A model without an entry can be preferred too.',
]

// The models a recorded limit names. null: it holds for the whole account.
const familiesOf = (entry) => entry.families ?? (entry.family ? [entry.family] : null)

// Why nothing can start on a window now: { reason, backAt, estimated? }, with the reasons of the router. null: it can.
// limits: the recorded limits that hold for it.
function blockOf(limits, { usage = null, usageResetAt = null }) {
  const holds = limits.map(({ reason, resetAt, source }) => ({ reason, backAt: resetAt, ...(source === 'estimated' ? { estimated: true } : {}) }))
  if (usage >= 100) holds.push({ reason: 'usage-limit', backAt: usageResetAt })
  return holds.length ? holds.reduce((a, b) => (b.backAt ?? '') > (a.backAt ?? '') ? b : a) : null
}

function accountOf(tool, { label, loggedIn }, row, limits, switchAt) {
  const { state = null, usage = null, usageAt = null, usageResetAt = null, usageReason = null, groups = [] } = row ?? {}
  const closed = tool.status === SIGNED_OUT_FOR_PROJECTS ? tool.status : !tool.installed ? 'not-installed' : loggedIn === false ? 'not-logged-in' : null
  const mine = limits.filter((entry) => entry.tool === tool.tool && entry.account === label)
  const naming = mine.filter(familiesOf), shares = (families) => (entry) => familiesOf(entry).some((family) => families.includes(family))
  // The switch rule stops nothing: it puts a window behind those under it (`behind`).
  const standing = (entries, figure) => {
    const blocked = closed ? { reason: closed, backAt: null } : blockOf(entries, figure)
    return { blocked, behind: !blocked && figure.usage !== null && switchAt !== null && figure.usage >= switchAt ? { reason: 'over-switch', backAt: figure.usageResetAt ?? null } : null }
  }
  // The groups with a figure, then the limits on models that no such group covers.
  const windows = [...groups.map(({ id, ...group }) => group), ...naming.filter((entry) => !groups.some(({ families }) => shares(families)(entry)))
    .map((entry) => ({ families: familiesOf(entry), usage: null }))]
  const whole = mine.filter((entry) => !familiesOf(entry))
  return { tool: tool.tool, account: label, ...standing(whole, { usage, usageResetAt }), usage, usageAt, usageResetAt, usageReason, state,
    groups: windows.map((group) => ({ ...group, ...standing([...whole, ...naming.filter(shares(group.families))], group) })) }
}

// An account that no session can sign in to. The score never reads it.
const closed = ({ blocked }) => ['not-installed', 'not-logged-in', SIGNED_OUT_FOR_PROJECTS].includes(blocked?.reason)

// What the score reads of an account, from the stored usage. model: one of a group has the figures of its window.
function figuresOf(store, tool, account, at, model = null) {
  const { pace = null, unused = null } = accountPace(store, tool, account, at, model) ?? {}
  return { pace, unused, fiveHour: modelGroup(tool, model) ? null : fiveHourShare(store, tool, account, at) }
}

// An account with the usage left a day (pace) and why the score drops it (drops), its windows of model groups too. A
// limit on models without a window of their own has neither: those count with the account.
function paced(store, state, at, minPace) {
  if (closed(state)) return state
  const read = (window, model) => {
    const figures = figuresOf(store, state.tool, state.account, at, model)
    const drops = window.blocked ? [] : scoreRoutes([{ tool: state.tool, ...figures }], { kind: 'code', minPace }).dropped[0]?.reasons ?? []
    return { ...window, pace: figures.pace, drops }
  }
  return { ...read(state, null), groups: state.groups.map((group) => {
    const model = group.families.find((family) => modelGroup(state.tool, family))
    return model ? read(group, model) : group
  }) }
}

const BALANCED = 2
// The listed model of a tool that is of a class, else the nearest one.
function modelOf(tool, models, wanted) {
  const place = ({ model, priority }) => {
    const { tier, known } = familyTier(tool, model)
    return [Number(!known), Math.abs(tier - wanted), tier, priority ?? Number.MAX_SAFE_INTEGER]
  }
  const before = (a, b) => place(a).map((value, index) => value - place(b)[index]).find(Boolean) ?? 0
  return models.filter(({ superseded }) => !superseded).sort(before)[0]?.model
}

// { <kind>: [{ tool, account, model, figure, total, parts, lastResort? }] }: the model of each tool that the score
// would choose among, in the kinds of two classes also its model one class above, the best first and those without a
// ranking figure last. No author, no tool of a conversation and
// no preference counts. null without a ranking.
function rankingsOf({ ranking, tools, states, store, switchAt, minPace, at }) {
  if (!ranking) return null
  const active = activeLimits(store, at)
  const entries = [...new Set(Object.values(ranking).flatMap((scores) => Object.keys(scores ?? {})))].map((key) => {
    const [family, version] = key.split('@')
    return { family, version: version === 'null' ? null : version }
  })
  // The models of a tool in a kind. An orchestrator runs at its own setting, so its account is held and paced without one.
  const offered = (kind, { tool, models }) => {
    if (kind === 'orchestrate') return [{ model: largestOf(tool), runs: null }]
    const above = TWO_CLASS_KINDS.includes(kind) ? modelOf(tool, models, BALANCED + 1) : null
    const both = [modelOf(tool, models, BALANCED), above && familyTier(tool, above).tier === BALANCED + 1 ? above : null]
    return [...new Set(both)].map((model) => ({ model, runs: model }))
  }
  return Object.fromEntries(WORK_KINDS.map((kind) => {
    const seats = tools.flatMap(({ tool, models }, order) => offered(kind, { tool, models }).filter(({ model }) => model).flatMap(({ model, runs }) =>
      states.filter((state) => state.tool === tool && !closed(state)).map(({ account }) => ({ tool, account, model, tier: familyTier(tool, model).tier, order,
        ...figuresOf(store, tool, account, at, runs),
        limited: active.some((limit) => (limit.account ?? DEFAULT_ACCOUNT) === account && limitHolds(limit, { tool, model: runs })),
        past: switchAt !== null && modelShare(store, tool, runs, at, account) >= switchAt }))))
    const open = seats.filter(({ limited }) => !limited), under = open.filter(({ past }) => !past)
    const { ordered } = scoreRoutes(under.length ? under : open, { kind, ranking, minPace })
    const left = ordered[0]?.lastResort ? ordered.slice(0, 1) : ordered
    const rows = left.filter((seat, index) => left.findIndex(({ tool, model }) => tool === seat.tool && model === seat.model) === index).map(({ tool, account, model, score, parts, lastResort }) => {
      const known = strengthOf({ entries }, tool, model)
      return { tool, account, model, figure: (known && ranking[kind]?.[modelKey(known)]) ?? null, total: score, parts, ...(lastResort ? { lastResort } : {}) }
    })
    return [kind, rows.sort((a, b) => Number(a.figure === null) - Number(b.figure === null))]
  }))
}

// Skip the write lock on ordinary briefings. The starter checks again under lock and returns as soon as it detaches.
async function startDueRenewal({ cwd, env, now }, { served = webServes, start = startRenewal }) {
  try {
    if (await served({ env }) || !renewalDue(await readRenewal(), now())) return
    if (await readSetting({ root: cwd }, 'strengths-renew')) await start({ env }, { now })
  } catch { /* A failed start leaves the briefing unchanged. */ }
}

// { at, policy, minPace, accounts, rankings, models, unread, strengths, notes }. Only what the policy allows is read and
// listed. accounts: { tool, account, blocked, behind, usage, usageAt, usageResetAt, usageReason, state, pace, drops,
// groups } in the policy's order; state is that of readAllUsage. blocked: it cannot run now. behind: it can, but it is
// past the switch. behind.othersFirst: another one that can run is under the switch and goes first. rankings: rankingsOf.
// models: { tool, model, strength: the table's entry or null }. unread: the tools whose models could not be read.
// deps: catalog, usage (refreshUsage), limits(), table (readStrengths), minPace() (the setting), now(), served (webServes)
// and start (startRenewal).
export async function agentBriefing({ cwd = process.cwd(), env = process.env } = {}, deps = {}) {
  const { now = Date.now, catalog: readCatalog = agentCatalog, usage = refreshUsage, table: readTable = readStrengths,
    limits = async () => { const runtime = await limitsRuntime(cwd); return runtime ? readLimits(runtime) : null },
    minPace: readMinPace = async () => minPaceFromSettings((await readSettings({ root: cwd })).settings) } = deps
  const catalog = await readCatalog({ targetRoot: cwd, env })
  const { text, tools: order, switchAt, source, excludedAccounts = [] } = catalog.policy
  const tools = order.map((name) => catalog.tools.find(({ tool }) => tool === name)).filter(Boolean).map((tool) => ({ ...tool,
    accounts: (tool.accounts ?? [{ label: DEFAULT_ACCOUNT, loggedIn: tool.loggedIn }]).filter(({ label }) => !excludedAccounts.includes(accountKey(tool.tool, label))) }))
  // Without a session read: a tool that has no command for its usage is not asked.
  const [rows, table, setPace] = await Promise.all([
    usage({ cwd, env, maxAgeMs: BRIEFING_AGE_MS }, { catalog: async () => ({ ...catalog, tools }), read: { now, sessions: {} } }),
    readTable(),
    readMinPace(),
    startDueRenewal({ cwd, env, now }, deps),
  ])
  // Read after the usage, so a limit that a session met meanwhile counts.
  const held = await limits(), at = now(), active = held ? activeLimits(held, at) : []
  // A tool that is not installed here has no row: the record can hold what the server read for it.
  const states = tools.flatMap((tool) => tool.accounts.map((account) => accountOf(tool, account,
    rows.find((row) => row.tool === tool.tool && row.label === account.label) ?? accountStatement(held, tool.tool, account.label, at), active, switchAt)))
  const store = held ?? { entries: [] }, minPace = setPace ?? MIN_PACE
  const windows = states.flatMap((account) => [account, ...account.groups])
  const othersFirst = windows.some(({ blocked, behind }) => !blocked && !behind)
  for (const { behind } of windows) if (behind) behind.othersFirst = othersFirst
  return { schemaVersion: 1, modelRequests: 0, at: new Date(at).toISOString(),
    policy: { text, tools: order, switchAt, source, excludedAccounts },
    minPace,
    accounts: states.map((state) => paced(store, state, at, minPace)),
    rankings: rankingsOf({ ranking: table.ranking?.scores ?? null, tools, states, store, switchAt, minPace, at }),
    models: tools.flatMap(({ tool, models }) => models.filter(({ superseded }) => !superseded).map(({ model }) => ({ tool, model, strength: strengthOf(table, tool, model) }))),
    unread: tools.filter(({ installed, status, models }) => installed && status !== SIGNED_OUT_FOR_PROJECTS && !models.length).map(({ tool }) => tool),
    strengths: { date: table.date, sources: table.sources }, notes: NOTES }
}

const HOUR_MS = 3600_000
const ageOf = (ms) => ms < 2 * HOUR_MS ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / HOUR_MS)} h`
const cut = (text, length) => text.length <= length ? text : `${text.slice(0, length - 1).replace(/[\s,]+\S*$/, '')}…`

// One line per model. Models with the same entry give it once. length: the most characters of each advice text.
function modelLines({ models, unread, strengths }, length) {
  const given = new Map()
  const advice = (name, strength) => {
    if (!strength) return 'no entry in the table'
    const key = `${strength.family}@${strength.version}`
    if (given.has(key)) return `as ${given.get(key)}`
    given.set(key, name)
    return `${['good', 'weak', 'fits'].map((field) => `${field}: ${cut(strength[field], length)}`).join('; ')}${strength.date === strengths.date ? '' : ` (entry of ${strength.date})`}`
  }
  return [...(length < Infinity ? ['Texts that end in … are cut. The whole ones: gusta agents strengths'] : []),
    ...models.map(({ tool, model, strength }) => `- ${tool}/${model} — ${advice(`${tool}/${model}`, strength)}`), ...unread.map((tool) => `- ${tool} — its models could not be read`)]
}

const oneDecimal = (value) => value.toFixed(1)

// The tool the score would choose for each kind, one line per kind, and one entry per tool and class. No text limit cuts them.
function rankingLines(rankings) {
  if (!rankings) return ['', 'The ranking of the models cannot be read, so every model counts the same in the score.']
  const entry = ({ tool, model, figure, total, lastResort }) =>
    `${tool}/${model} ${oneDecimal(total)}${figure === null ? ' (no figure)' : ''}${lastResort ? ' (every account dropped out, so this one runs)' : ''}`
  return ['', '## Score per kind (balanced class; plan and write: also one class above; orchestrate: largest)',
    'The highest runs. Left out: author, conversation tool, preferences. A task can ask for another class.',
    ...Object.entries(rankings).map(([kind, rows]) => `- ${kind}: ${rows.length ? rows.map(entry).join(', ') : 'none can run now'}`)]
}

// The briefing a session reads, from agentBriefing's data alone.
export function briefingText({ at: stamp, policy, minPace, accounts, rankings, models, unread, strengths, notes }) {
  const at = Date.parse(stamp), when = (iso) => resetLabel(iso, at)
  const reasons = { 'not-installed': 'not installed', 'not-logged-in': 'not signed in', 'usage-limit': 'at its usage limit', 'rate-limit': 'at its rate limit' }
  const why = (tool, reason) => reasons[reason] ?? projectSignInLine(tool, (english) => english).split('\t')[1]
  const drops = { 'low-pace': `under ${minPace}% a day`, 'five-hour-full': `five-hour window ${SCORE_RULE.fiveHourFull}% used`,
    'nearly-empty': `under ${SCORE_RULE.nearlyEmpty}% of its longest window left` }
  const line = (name, tool, window) => {
    const { blocked, behind, usage, usageAt, state } = window, known = usage !== null
    const [percent, words] = usageColumns(window, at), age = known ? at - Date.parse(usageAt) : 0
    // A limit on single models carries no figure, and an account that is signed out needs none.
    const figure = known ? `${percent} used, ${words}, read ${when(usageAt)}${age > BRIEFING_AGE_MS ? ` (${ageOf(age)} ago)` : ''}`
      : state && state !== 'signed-out' ? `usage unknown, ${words}` : null
    const block = blocked && `not now: ${why(tool, blocked.reason)}${blocked.backAt ? `, back ${blocked.estimated ? 'about ' : ''}${when(blocked.backAt)}` : ''}`
    const past = behind && `past the switch at ${policy.switchAt}%${behind.backAt ? ` until ${when(behind.backAt)}` : ''}`
    const turn = past && (behind.othersFirst ? `after the others: ${past}` : `can run: ${past}, but no other is under it`)
    const pace = window.pace === null ? `no pace, counts as ${oneDecimal(SCORE_RULE.evenPace)}% a day` : window.pace !== undefined && `${oneDecimal(window.pace)}% left a day`
    const out = window.drops?.length && `drops out: ${window.drops.map((reason) => drops[reason]).join(', ')}`
    return `- ${name}: ${[block, turn, figure, pace, out].filter(Boolean).join('. ')}`
  }
  const sources = strengths.sources.map(({ name, credit, license, licenseUrl, url }) =>
    `${name}, ${credit}, ${[license && `${license} (${licenseUrl})`, url].filter(Boolean).join(', ')}`)
  const head = ['# Briefing before you assign work', `Local time of this machine: ${localDay(at)} ${when(stamp)}`,
    '', '## Policy of the owner (setting `agents`, quoted)', ...policy.text.split('\n').map((row) => `> ${row}`),
    ...(policy.source === 'stale' ? ['No interpretation of this text is saved, so the CLI routes by the default policy.'] : []),
    `The score chooses among the allowed tools ${policy.tools.join(', ')}. ${policy.switchAt === null ? 'No switch rule' : `Others go first once ${policy.switchAt}% is used`}; the order of the policy breaks a tie.${
      policy.excludedAccounts.length ? ` Excluded: ${policy.excludedAccounts.join(', ')}.` : ''}`,
    '', '## Usage of each allowed account', ...accounts.flatMap(({ tool, account, groups, ...own }) => [line(`${tool}/${account}`, tool, own),
      ...groups.map((group) => line(`${tool}/${account}, only its ${group.families.join(', ')} models`, tool, group))]),
    ...rankingLines(rankings),
    '', `## Strengths of each listed model (table of ${strengths.date})`]
  const end = ['', '## How to choose', ...notes.map((note) => `- ${note}`), `- Sources of the strengths: ${sources.join('; ')}.`]
  const compose = (length) => [...head, ...modelLines({ models, unread, strengths }, length), ...end].join('\n')
  let text = compose(Infinity)
  for (let length = 150; text.length > BRIEFING_LENGTH && length >= 10; length -= 10) text = compose(length)
  return text
}

const help = `gusta agents brief [--json]
Read this before you assign work: the agents policy, the usage and reset time of each allowed account, the tool the
score would choose for each kind of work, and what each listed model does well, does badly and fits. Usage older than
ten minutes is read again. No model is called.
Use --json for the same facts as data.`

export async function briefingCLI(args, { briefing = agentBriefing, output = process.stdout } = {}) {
  let values
  try { values = parseArgs({ args, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }).values }
  catch (error) { throw new SkillPackageError(help, [error.message]) }
  if (values.help) return output.write(help + '\n')
  const data = await briefing()
  if (values.json) return printJSON(data, undefined, output)
  output.write(briefingText(data) + '\n')
}
