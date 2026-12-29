import { text as wholeText } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { modelKey, readStrengths, strengthErrors, strengthsFile, validRanking } from './agent-strengths.mjs'
import { SHIPPED_STRENGTHS } from './agent-strengths-table.mjs'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'
import { savePrivate } from './project-registry.mjs'
import { globalsHandedOver } from './settings.mjs'
import { renewalState, renewStrengths, restoreStrengths } from './strengths-renew.mjs'
import { orderedScores, WORK_KINDS } from './work-ranking.mjs'

const help = `gusta agents strengths [--json]
Show what each model does well, its weaknesses and suitable work, with the dated figures and sources, how the last
renewal ended and what it changed.

gusta agents strengths renew [--json]
Collect the public rankings and let one session of your default agent write the table anew. When the figures are those
of the last renewal, no session runs. A failed renewal leaves the table as it was.

gusta agents strengths restore [--json]
Bring back the table before the last renewal. The same figures do not renew it again.

Use --json for the same answer as data.`

const time = iso => {
  const at = new Date(iso), pad = value => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}
const modelName = ({ family, version }) => [family, version].filter(Boolean).join(' ')
const keyLabel = key => {
  const [family, version] = key.split('@')
  return version && version !== 'null' ? `${family} ${version}` : family
}
const effortOf = ({ effort }) => effort ? '@' + effort : ''

// Ranks that differ, as `agent@max #2 → #3`. `-`: no such figure on that side.
function rankChanges(before, after) {
  const ranks = figures => new Map(figures.filter(({ rank }) => rank !== undefined).map(figure => [figure.board + effortOf(figure), '#' + figure.rank]))
  const [old, now] = [ranks(before), ranks(after)]
  const moved = [...new Set([...old.keys(), ...now.keys()])].filter(key => old.get(key) !== now.get(key))
  return moved.length ? moved.map(key => `${key} ${old.get(key) ?? '-'} → ${now.get(key) ?? '-'}`).join(' · ') : 'the same ranks at a later date'
}
function changeLines(models, entries, ranking = []) {
  const table = new Map(entries.map(entry => [modelKey(entry), entry]))
  const lines = models.flatMap(model => model.before === null ? [`  ${modelName(model)} · new`] : [`  ${modelName(model)}`,
    ...['good', 'weak', 'fits'].filter(field => model.before[field]).map(field => `    ${field[0].toUpperCase() + field.slice(1)} was  ${model.before[field]}`),
    ...(model.before.figures ? [`    Ranks  ${rankChanges(model.before.figures, table.get(modelKey(model))?.figures ?? [])}`] : [])])
  if (ranking.length) lines.push(`  Ranking order changed: ${ranking.join(', ')}`)
  return lines.length ? lines : ['  Nothing']
}

const HANDED_OVER = 'handed-over'
const ENDED = {
  running: 'runs now',
  unfinished: 'ended without a result',
  renewed: 'the table was renewed',
  'same-figures': 'the figures were those of the last renewal',
}
function renewalLines(renewal, entries) {
  if (!renewal) return ['No renewal yet']
  const { triedAt, outcome, failure, changes, restoredAt, canRestore } = renewal
  if (outcome === HANDED_OVER) return ['Handed over by the server of this machine, which renews it']
  return [`Last try · ${time(triedAt)} · ${failure ? `failed: ${failure.reason}` : ENDED[outcome]}`,
    ...(failure ? [`Next try · ${time(failure.retryAt)}`] : []),
    ...(restoredAt ? [`Restored · ${time(restoredAt)} · the table before the last renewal is back in place`] : []),
    ...(changes && !restoredAt ? ['', `Changed by the last renewal · ${time(changes.at)}`, ...changeLines(changes.models, entries, changes.ranking ?? []),
      ...(canRestore ? ['  gusta agents strengths restore brings back the table before it.'] : [])] : [])]
}

function rankingLines(ranking, entries) {
  if (!ranking?.scores) return []
  const all = [...new Set([...entries.map(modelKey), ...WORK_KINDS.flatMap(kind => Object.keys(ranking.scores[kind] ?? {}))])]
  const width = Math.max(...WORK_KINDS.map(kind => kind.length))
  return ['', `Ranking per kind · ${ranking.date}`, ...WORK_KINDS.map(kind => {
    const scored = orderedScores(ranking.scores[kind])
    const ranked = new Set(scored.map(([key]) => key))
    const unranked = all.filter(key => !ranked.has(key)).map(keyLabel)
    const parts = [
      ...scored.map(([key, score]) => `${keyLabel(key)} ${score}`),
      ...(unranked.length ? [`no score: ${unranked.join(', ')}`] : []),
    ]
    return `  ${kind.padEnd(width)}  ${parts.join(' · ')}`
  })]
}

function strengthsText({ date, sources, entries, ranking, renewal }) {
  const lines = [`Model strengths · ${date}`, ...renewalLines(renewal, entries), '', 'Sources']
  for (const source of sources) {
    lines.push([source.name, source.credit, source.date, source.license].filter(Boolean).join(' · '),
      '  ' + [source.url, source.licenseUrl].filter(Boolean).join(' · '))
  }
  lines.push(...rankingLines(ranking, entries))
  for (const entry of entries) {
    lines.push('', `${modelName(entry)} · ${entry.date}`, `  Good  ${entry.good}`, `  Weak  ${entry.weak}`, `  Fits  ${entry.fits}`)
    for (const { source, board, date, rank, value, effort } of entry.figures) {
      const { name } = sources.find(item => item.id === source)
      const label = name === board ? name : `${name} ${board}`
      const score = rank === undefined ? value : `#${rank}`
      lines.push(`  ${label}  ${score}${effortOf({ effort })} · ${date}`)
    }
  }
  return lines.join('\n')
}

// The table with the state of its renewals. A table that `take` stored has no try of its own.
const readTable = async () => {
  const [table, renewal] = await Promise.all([readStrengths(), renewalState()])
  return { ...table, renewal: renewal && !renewal.triedAt ? { ...renewal, outcome: HANDED_OVER } : renewal }
}

// `gusta agents strengths take`: the entry the always-on server runs as the second user (ARCH-45). Standard input is the
// table { schemaVersion, date, entries, ranking? }, which takes the place of this user's whole record.
const TAKE = 'take'
async function takeTable(input) {
  let table = null
  try { table = JSON.parse(await input()) } catch { /* Refused below. */ }
  const { schemaVersion, date, entries, ranking } = table ?? {}
  // The date of the table follows the rule for the date of an entry.
  const rankingOk = ranking === undefined || ranking === null || validRanking(ranking)
  const valid = schemaVersion === SHIPPED_STRENGTHS.schemaVersion && Array.isArray(entries) && entries.length > 0 &&
    [...entries, { ...entries[0], date }].every(entry => !strengthErrors(entry).length) && rankingOk
  if (!valid) throw new SkillPackageError('gusta agents strengths take: standard input is not a valid table { schemaVersion, date, entries }, nothing written.')
  // With checkedAt an entry of the same day as the shipped one counts, as it does where the table was renewed.
  await savePrivate(strengthsFile(), { schemaVersion, date, entries, ...(ranking ? { ranking } : {}), checkedAt: new Date().toISOString() })
  return { status: 'taken', date }
}

const RUNNING = 'Another renewal is running. Try again when it has ended.'
const ACTIONS = {
  renew: ({ status, ranOn, changes, rankingChanges = [] }, entries) => status === 'running' ? RUNNING
    : status === 'same-figures' ? ['The figures are those of the last renewal. No session ran and the table stays.',
        ...(rankingChanges.length ? [`Ranking order changed: ${rankingChanges.join(', ')}.`] : [])].join('\n')
    : [`The table was renewed by a session on ${ranOn}. It changed:`, ...changeLines(changes, entries, rankingChanges), 'gusta agents strengths restore brings back the table before it.'].join('\n'),
  restore: ({ status }) => status === 'running' ? RUNNING
    : status === 'nothing' ? 'There is no earlier table to bring back.' : 'The table before the last renewal is back. The same figures do not renew it again.',
}

export async function strengthsCLI(args, { read = readTable, renew = renewStrengths, restore = restoreStrengths, input = () => wholeText(process.stdin), output = process.stdout } = {}) {
  let values, positionals
  try {
    ({ values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }))
    if (positionals.length > 1 || (positionals.length && positionals[0] !== TAKE && !Object.hasOwn(ACTIONS, positionals[0]))) throw new Error(`Unknown command: ${positionals.join(' ')}`)
  } catch (error) { throw new SkillPackageError(help, [error.message]) }
  if (values.help) return output.write(help + '\n')
  const [action] = positionals
  if (!action) {
    const table = await read()
    return values.json ? printJSON(table, undefined, output) : output.write(strengthsText(table) + '\n')
  }
  if (action === TAKE) return printJSON(await takeTable(input), undefined, output)
  // A session of the always-on server's second user: a change there would give the rooms a table of their own.
  if (globalsHandedOver()) throw new SkillPackageError(`This machine has one table of model strengths, kept by its server for the lobby and every room. Ask in the lobby for: gusta agents strengths ${action}`)
  const result = await { renew, restore }[action]()
  if (values.json) printJSON(result, undefined, output)
  if (result.status === 'failed') throw new SkillPackageError(`The table was not renewed and stays as it was: ${result.reason}`, [`The next try by itself: ${time(result.retryAt)}`])
  if (!values.json) output.write(ACTIONS[action](result, (await read()).entries) + '\n')
}
