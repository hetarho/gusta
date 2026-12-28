import { parseArgs } from 'node:util'
import { usageColumns } from './accounts-cli.mjs'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { agentCatalog, projectSignInLine, SIGNED_OUT_FOR_PROJECTS } from './agent-catalog.mjs'
import { readStrengths, strengthOf } from './agent-strengths.mjs'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'
import { accountKey, activeLimits, limitsRuntime, readLimits, resetLabel } from './provider-limits.mjs'
import { readSetting } from './settings.mjs'
import { readRenewal, renewalDue, startRenewal } from './strengths-renew.mjs'
import { accountStatement, hyperServes, localDay, refreshUsage } from './usage-read.mjs'

// What every coordinator reads before it assigns work (ARCH-45): the `agents` policy, the usage of each allowed
// account and the strengths of each listed model. The briefing itself calls no model.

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

// Skip the write lock on ordinary briefings. The starter checks again under lock and returns as soon as it detaches.
async function startDueRenewal({ cwd, env, now }, { served = hyperServes, start = startRenewal }) {
  try {
    if (await served({ env }) || !renewalDue(await readRenewal(), now())) return
    if (await readSetting({ root: cwd }, 'strengths-renew')) await start({ env }, { now })
  } catch { /* A failed start leaves the briefing unchanged. */ }
}

// { at, policy, accounts, models, unread, strengths, notes }. Only what the policy allows is read and listed.
// accounts: { tool, account, blocked, behind, usage, usageAt, usageResetAt, usageReason, state, groups } in the policy's
// order; state is that of readAllUsage. blocked: it cannot run now. behind: it can, but it is past the switch.
// behind.othersFirst: another one that can run is under the switch and goes first.
// models: { tool, model, strength: the table's entry or null }. unread: the tools whose models could not be read.
// deps: catalog, usage (refreshUsage), limits(), table (readStrengths), now(), served (hyperServes) and start (startRenewal).
export async function agentBriefing({ cwd = process.cwd(), env = process.env } = {}, deps = {}) {
  const { now = Date.now, catalog: readCatalog = agentCatalog, usage = refreshUsage, table: readTable = readStrengths,
    limits = async () => { const runtime = await limitsRuntime(cwd); return runtime ? readLimits(runtime) : null } } = deps
  const catalog = await readCatalog({ targetRoot: cwd, env })
  const { text, tools: order, switchAt, source, excludedAccounts = [] } = catalog.policy
  const tools = order.map((name) => catalog.tools.find(({ tool }) => tool === name)).filter(Boolean).map((tool) => ({ ...tool,
    accounts: (tool.accounts ?? [{ label: DEFAULT_ACCOUNT, loggedIn: tool.loggedIn }]).filter(({ label }) => !excludedAccounts.includes(accountKey(tool.tool, label))) }))
  // Without a session read: a tool that has no command for its usage is not asked.
  const [rows, table] = await Promise.all([
    usage({ cwd, env, maxAgeMs: BRIEFING_AGE_MS }, { catalog: async () => ({ ...catalog, tools }), read: { now, sessions: {} } }),
    readTable(),
    startDueRenewal({ cwd, env, now }, deps),
  ])
  // Read after the usage, so a limit that a session met meanwhile counts.
  const held = await limits(), at = now(), active = held ? activeLimits(held, at) : []
  // A tool that is not installed here has no row: the record can hold what the server read for it.
  const states = tools.flatMap((tool) => tool.accounts.map((account) => accountOf(tool, account,
    rows.find((row) => row.tool === tool.tool && row.label === account.label) ?? accountStatement(held, tool.tool, account.label, at), active, switchAt)))
  const windows = states.flatMap((account) => [account, ...account.groups])
  const othersFirst = windows.some(({ blocked, behind }) => !blocked && !behind)
  for (const { behind } of windows) if (behind) behind.othersFirst = othersFirst
  return { schemaVersion: 1, modelRequests: 0, at: new Date(at).toISOString(),
    policy: { text, tools: order, switchAt, source, excludedAccounts },
    accounts: states,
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

// The briefing a session reads, from agentBriefing's data alone.
export function briefingText({ at: stamp, policy, accounts, models, unread, strengths, notes }) {
  const at = Date.parse(stamp), when = (iso) => resetLabel(iso, at)
  const reasons = { 'not-installed': 'not installed', 'not-logged-in': 'not signed in', 'usage-limit': 'at its usage limit', 'rate-limit': 'at its rate limit' }
  const why = (tool, reason) => reasons[reason] ?? projectSignInLine(tool, (english) => english).split('\t')[1]
  const line = (name, tool, window) => {
    const { blocked, behind, usage, usageAt, state } = window, known = usage !== null
    const [percent, words] = usageColumns(window, at), age = known ? at - Date.parse(usageAt) : 0
    // A limit on single models carries no figure, and an account that is signed out needs none.
    const figure = known ? `${percent} used, ${words}, read ${when(usageAt)}${age > BRIEFING_AGE_MS ? ` (${ageOf(age)} ago)` : ''}`
      : state && state !== 'signed-out' ? `usage unknown, ${words}` : null
    const block = blocked && `not now: ${why(tool, blocked.reason)}${blocked.backAt ? `, back ${blocked.estimated ? 'about ' : ''}${when(blocked.backAt)}` : ''}`
    const past = behind && `past the switch at ${policy.switchAt}%${behind.backAt ? ` until ${when(behind.backAt)}` : ''}`
    const turn = past && (behind.othersFirst ? `after the others: ${past}` : `can run: ${past}, but no other is under it`)
    return `- ${name}: ${[block, turn, figure].filter(Boolean).join('. ')}`
  }
  const sources = strengths.sources.map(({ name, credit, license, licenseUrl, url }) =>
    `${name}, ${credit}, ${[license && `${license} (${licenseUrl})`, url].filter(Boolean).join(', ')}`)
  const head = ['# Briefing before you assign work', `Local time of this machine: ${localDay(at)} ${when(stamp)}`,
    '', '## Policy of the owner (setting `agents`, quoted)', ...policy.text.split('\n').map((row) => `> ${row}`),
    ...(policy.source === 'stale' ? ['No interpretation of this text is saved, so the CLI routes by the default policy.'] : []),
    `The CLI uses ${policy.tools.join(', ')} in this order, ${policy.switchAt === null ? 'with no switch at a used share' : `and others first once ${policy.switchAt}% is used`}.${
      policy.excludedAccounts.length ? ` Excluded: ${policy.excludedAccounts.join(', ')}.` : ''}`,
    '', '## Usage of each allowed account', ...accounts.flatMap(({ tool, account, groups, ...own }) => [line(`${tool}/${account}`, tool, own),
      ...groups.map((group) => line(`${tool}/${account}, only its ${group.families.join(', ')} models`, tool, group))]),
    '', `## Strengths of each listed model (table of ${strengths.date})`]
  const end = ['', '## How to choose', ...notes.map((note) => `- ${note}`), `- Sources of the strengths: ${sources.join('; ')}.`]
  const compose = (length) => [...head, ...modelLines({ models, unread, strengths }, length), ...end].join('\n')
  let text = compose(Infinity)
  for (let length = 150; text.length > BRIEFING_LENGTH && length >= 20; length -= 10) text = compose(length)
  return text
}

const help = `gusta agents brief [--json]
Read this before you assign work: the agents policy, the usage and reset time of each allowed account, and what each
listed model does well, does badly and fits. Usage older than ten minutes is read again. No model is called.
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
