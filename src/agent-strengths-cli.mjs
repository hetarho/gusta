import { parseArgs } from 'node:util'
import { modelKey, readStrengths } from './agent-strengths.mjs'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'
import { renewalState, renewStrengths, restoreStrengths } from './strengths-renew.mjs'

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
const effortOf = ({ effort }) => effort ? '@' + effort : ''

// Ranks that differ, as `agent@max #2 → #3`. `-`: no such figure on that side.
function rankChanges(before, after) {
  const ranks = figures => new Map(figures.filter(({ rank }) => rank !== undefined).map(figure => [figure.board + effortOf(figure), '#' + figure.rank]))
  const [old, now] = [ranks(before), ranks(after)]
  const moved = [...new Set([...old.keys(), ...now.keys()])].filter(key => old.get(key) !== now.get(key))
  return moved.length ? moved.map(key => `${key} ${old.get(key) ?? '-'} → ${now.get(key) ?? '-'}`).join(' · ') : 'the same ranks at a later date'
}
function changeLines(models, entries) {
  if (!models.length) return ['  Nothing']
  const table = new Map(entries.map(entry => [modelKey(entry), entry]))
  return models.flatMap(model => model.before === null ? [`  ${modelName(model)} · new`] : [`  ${modelName(model)}`,
    ...['good', 'weak', 'fits'].filter(field => model.before[field]).map(field => `    ${field[0].toUpperCase() + field.slice(1)} was  ${model.before[field]}`),
    ...(model.before.figures ? [`    Ranks  ${rankChanges(model.before.figures, table.get(modelKey(model))?.figures ?? [])}`] : [])])
}

const ENDED = {
  running: 'runs now',
  unfinished: 'ended without a result',
  renewed: 'the table was renewed',
  'same-figures': 'the figures were those of the last renewal',
}
function renewalLines(renewal, entries) {
  if (!renewal) return ['No renewal yet']
  const { triedAt, outcome, failure, changes, restoredAt, canRestore } = renewal
  return [`Last try · ${time(triedAt)} · ${failure ? `failed: ${failure.reason}` : ENDED[outcome]}`,
    ...(failure ? [`Next try · ${time(failure.retryAt)}`] : []),
    ...(restoredAt ? [`Restored · ${time(restoredAt)} · the table before the last renewal is back in place`] : []),
    ...(changes && !restoredAt ? ['', `Changed by the last renewal · ${time(changes.at)}`, ...changeLines(changes.models, entries),
      ...(canRestore ? ['  gusta agents strengths restore brings back the table before it.'] : [])] : [])]
}

function strengthsText({ date, sources, entries, renewal }) {
  const lines = [`Model strengths · ${date}`, ...renewalLines(renewal, entries), '', 'Sources']
  for (const source of sources) {
    lines.push([source.name, source.credit, source.date, source.license].filter(Boolean).join(' · '),
      '  ' + [source.url, source.licenseUrl].filter(Boolean).join(' · '))
  }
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

// The table with the state of its renewals.
const readTable = async () => {
  const [table, renewal] = await Promise.all([readStrengths(), renewalState()])
  return { ...table, renewal }
}

const RUNNING = 'Another renewal is running. Try again when it has ended.'
const ACTIONS = {
  renew: ({ status, ranOn, changes }, entries) => status === 'running' ? RUNNING
    : status === 'same-figures' ? 'The figures are those of the last renewal. No session ran and the table stays.'
    : [`The table was renewed by a session on ${ranOn}. It changed:`, ...changeLines(changes, entries), 'gusta agents strengths restore brings back the table before it.'].join('\n'),
  restore: ({ status }) => status === 'running' ? RUNNING
    : status === 'nothing' ? 'There is no earlier table to bring back.' : 'The table before the last renewal is back. The same figures do not renew it again.',
}

export async function strengthsCLI(args, { read = readTable, renew = renewStrengths, restore = restoreStrengths, output = process.stdout } = {}) {
  let values, positionals
  try {
    ({ values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }))
    if (positionals.length > 1 || (positionals.length && !Object.hasOwn(ACTIONS, positionals[0]))) throw new Error(`Unknown command: ${positionals.join(' ')}`)
  } catch (error) { throw new SkillPackageError(help, [error.message]) }
  if (values.help) return output.write(help + '\n')
  const [action] = positionals
  if (!action) {
    const table = await read()
    return values.json ? printJSON(table, undefined, output) : output.write(strengthsText(table) + '\n')
  }
  const result = await { renew, restore }[action]()
  if (values.json) printJSON(result, undefined, output)
  if (result.status === 'failed') throw new SkillPackageError(`The table was not renewed and stays as it was: ${result.reason}`, [`The next try by itself: ${time(result.retryAt)}`])
  if (!values.json) output.write(ACTIONS[action](result, (await read()).entries) + '\n')
}
