import { parseArgs } from 'node:util'
import { readStrengths } from './agent-strengths.mjs'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'

const help = `gusta agents strengths [--json]
Show what each model does well, its weaknesses and suitable work, with the dated figures and sources.
Use --json for the same table as data.`

function strengthsText({ date, sources, entries }) {
  const lines = [`Model strengths · ${date}`, '', 'Sources']
  for (const source of sources) {
    lines.push([source.name, source.credit, source.date, source.license].filter(Boolean).join(' · '),
      '  ' + [source.url, source.licenseUrl].filter(Boolean).join(' · '))
  }
  for (const entry of entries) {
    const model = [entry.family, entry.version].filter(Boolean).join(' ')
    lines.push('', `${model} · ${entry.date}`, `  Good  ${entry.good}`, `  Weak  ${entry.weak}`, `  Fits  ${entry.fits}`)
    for (const { source, board, date, rank, value, effort } of entry.figures) {
      const { name } = sources.find(item => item.id === source)
      const label = name === board ? name : `${name} ${board}`
      const score = rank === undefined ? value : `#${rank}`
      lines.push(`  ${label}  ${score}${effort ? '@' + effort : ''} · ${date}`)
    }
  }
  return lines.join('\n')
}

export async function strengthsCLI(args, { read = readStrengths, output = process.stdout } = {}) {
  let values
  try { values = parseArgs({ args, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }).values }
  catch (error) { throw new SkillPackageError(help, [error.message]) }
  if (values.help) return output.write(help + '\n')
  const table = await read()
  if (values.json) return printJSON(table, undefined, output)
  output.write(strengthsText(table) + '\n')
}
