import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'
import { taste } from './taste.mjs'

const help = `gusta taste [show [--defaults|--global]|init [--init-git]|guide] [--target <path>] [--json]
gusta taste record tech|product|design --choice <summary> [--why <reason>]
gusta taste learn <area/key> --from <choice-id> --principle <general rule> (--reason <summary> | --guess <hypothesis>)
gusta taste ask <area/key> --from <later-choice-id>
gusta taste confirm <area/key> --from <later-choice-id> --yes
gusta taste forget <area/key> [--global]`

export async function tasteCLI(args) {
  if (args.includes('--help') || args.includes('-h')) return console.log(help)
  if (args.length === 1 && args[0] === 'guide') return process.stdout.write(await readFile(new URL('../skills/gusta/references/taste.md', import.meta.url), 'utf8'))
  const string = { type: 'string' }, flag = { type: 'boolean' }
  let parsed
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      target: string, json: flag, global: flag, 'init-git': flag, choice: string, why: string, principle: string, guess: string, reason: string, defaults: flag, from: string, yes: flag,
    } })
  } catch { throw new SkillPackageError(help) }
  const { values, positionals } = parsed
  const [action = 'show', key] = positionals
  const allowed = { show: ['defaults', 'global'], init: ['init-git'], record: ['choice', 'why'], learn: ['from', 'principle', 'guess', 'reason'],
    ask: ['from'], confirm: ['from', 'yes'], forget: ['global'] }
  if (!Object.hasOwn(allowed, action) || positionals.length > 2 || Boolean(key) !== !['show', 'init'].includes(action) ||
      Object.keys(values).some(option => !['target', 'json', ...allowed[action]].includes(option)) ||
      (values.global && (values.target || values.defaults))) throw new SkillPackageError(help)
  const { 'init-git': initGit, ...options } = values
  const result = await taste({ action, key, area: key, targetRoot: values.target, initGit, ...options })
  if (values.json) return printJSON(result)
  if (result.question) return console.log(result.choice + '\n' + result.question)
  if (action !== 'show') return console.log(JSON.stringify(result))
  for (const value of result.vision ?? []) console.log(value)
  for (const level of ['project', 'global', 'tentative']) for (const item of result[level] ?? []) {
    console.log([level, item.key, item.principle, item.why].filter(Boolean).join(' · '))
  }
  for (const item of result.recent ?? []) console.log([item.id, item.area, item.choice, item.why].filter(Boolean).join(' · '))
  if (result.choicesFile) console.log(result.choicesFile)
}
