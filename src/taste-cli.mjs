import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { printJSON } from './cli-json.mjs'
import { readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { taste } from './taste.mjs'
import { inspectWorkspace } from './workspace.mjs'
import { runtimeRoot } from './work-runtime.mjs'
import { agentGuard } from './secret-guard.mjs'
import * as learned from './learned-defaults.mjs'
import { PROJECT_ENV } from './web-contract.mjs'

// In a conversation the planning agent of a Yammy run holds, nothing is learned (ARCH-51). `workspace` is asked for there alone.
async function refuseWhileHeld(env, workspace) {
  if (!learned.conversationIn(env)) return
  const found = await workspace()
  if (found.git) await (await import('./yammy-run.mjs')).refuseHeld(runtimeRoot(found), env)
}

const help = `gusta taste [show [--defaults|--global]|init [--init-git]|guide] [--target <path>] [--json]
gusta taste record tech|product|design --choice <summary> [--why <reason>]
gusta taste learn <area/key> --from <choice-id> --principle <general rule> (--reason <summary> | --guess <hypothesis>)
gusta taste ask <area/key> --from <later-choice-id>
gusta taste confirm <area/key> --from <later-choice-id> --yes
gusta taste forget <area/key> [--global]
gusta taste note (--line <standing instruction> | --repeat <candidate-id>)
gusta taste default confirm <id> [--global] | refuse <id> | add --line <text> [--global] | remove <id> [--global] | list [--json]`

// Learned defaults (ARCH-39). `env` and `print` are injected for tests.
export async function learnedCLI(args, { env = process.env, print = console.log } = {}) {
  // A unit, worker or reviewer session is no conversation with the owner.
  if (env.GUSTA_VIBE_UNIT === '1' || env.GUSTA_ROLE) throw new SkillPackageError('A delegated run neither records nor asks: learned defaults are written only in a conversation with the owner.')
  const string = { type: 'string' }, flag = { type: 'boolean' }
  let parsed
  try { parsed = parseArgs({ args, allowPositionals: true, options: { target: string, json: flag, global: flag, line: string, repeat: string } }) }
  catch { throw new SkillPackageError(help) }
  const { values, positionals } = parsed
  const [group, action, id] = positionals
  const name = group === 'note' ? 'note' : action
  const shape = { note: [0, ['line', 'repeat']], confirm: [1, ['global']], refuse: [1, []], add: [0, ['line', 'global']], remove: [1, ['global']], list: [0, []] }[name]
  if (!shape || positionals.length !== (group === 'note' ? 1 : 2 + shape[0]) ||
      Object.keys(values).some(option => !['target', 'json', ...shape[1]].includes(option))) throw new SkillPackageError(help)
  const workspace = await inspectWorkspace({ targetRoot: values.target })
  if (!workspace.git) throw new SkillPackageError('Open a Git project first.')
  if (name !== 'list') await refuseWhileHeld(env, () => workspace)
  const room = Boolean(readEnv(env, PROJECT_ENV.project))
  const deps = {
    runtime: runtimeRoot(workspace), conversation: learned.conversationIn(env),
    guard: async text => (await agentGuard(workspace.git.root, env))(text),
  }
  const call = { note: learned.note, confirm: learned.defaultConfirm, refuse: learned.defaultRefuse, add: learned.defaultAdd, remove: learned.defaultRemove, list: learned.defaultList }[name]
  const result = await call(deps, { id, line: values.line, repeat: values.repeat, global: values.global })
  const instruction = result.ask ? learned.askInstruction(result.candidate, { room }) : undefined
  if (values.json) return printJSON(instruction ? { ...result, instruction } : result)
  if (name === 'list') return print(learned.listText(result))
  if (name === 'note') {
    const { candidate, counted } = result
    print(candidate.refused ? `refused · ${candidate.id} · not counted` : `candidate · ${candidate.id} · ${candidate.conversations.length}/${learned.LEARNED_LIMITS.conversations} conversations${counted ? '' : ' · already counted in this conversation'}`)
    if (instruction) print(instruction)
    return
  }
  if (name === 'remove') return print(`removed · ${result.kind} · ${result.removed.id}`)
  if (name === 'refuse') return print(`refused · ${result.candidate.id}`)
  print(`default · ${result.scope === 'global' ? 'every project' : 'project'} · ${result.default.id} · ${result.default.line}`)
}

export async function tasteCLI(args, { env = process.env } = {}) {
  if (args.includes('--help') || args.includes('-h')) return console.log(help)
  if (args.length === 1 && args[0] === 'guide') return process.stdout.write(await readFile(new URL('../skills/gusta/references/taste.md', import.meta.url), 'utf8'))
  if (args[0] === 'note' || args[0] === 'default') return learnedCLI(args, { env })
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
  if (!['show', 'init'].includes(action)) await refuseWhileHeld(env, () => inspectWorkspace({ targetRoot: values.target }))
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
