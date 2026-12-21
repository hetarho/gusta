import { parseArgs } from 'node:util'
import { printJSON } from './cli-json.mjs'
import { SkillPackageError } from './errors.mjs'
import { registerProject, registeredProjects, removeProject } from './project-registry.mjs'

export async function projectCLI(command, args) {
  const help = {
    setup: 'gusta setup',
    new: 'gusta new [name] [--problem <audience and problem>] [--plan <outcome>] [--value <core value>] [--confirm-vision] [--stack <stack>] [--level novice|mid|expert] [--target <parent>] [--json]',
    projects: 'gusta projects [list|register|remove|update] [--target <path>] [--json]',
    outline: 'gusta outline [--kind <kind>] [--target <path>] [--json]',
  }[command]
  if (args.includes('--help') || args.includes('-h')) return console.log(help)
  const string = { type: 'string' }
  const options = command === 'setup' ? {} : { target: string, json: { type: 'boolean' } }
  if (command === 'new') Object.assign(options, { stack: string, plan: string, problem: string, value: string, 'confirm-vision': { type: 'boolean' }, level: string })
  if (command === 'outline') options.kind = string
  let parsed
  try { parsed = parseArgs({ args, allowPositionals: true, options }) } catch { throw new SkillPackageError(help) }
  const { values, positionals } = parsed
  const [arg] = positionals
  const targetRoot = values.target
  if (positionals.length > 1 || (arg && !['new', 'projects'].includes(command)) || targetRoot === '') throw new SkillPackageError(help)
  const wizard = command === 'new' && Object.keys(values).every(key => key === 'target') &&
    (!arg || process.stdin.isTTY && process.stdout.isTTY)
  if (command === 'setup' || wizard) {
    return (await import('./tui.mjs')).runTUI({ targetRoot, screen: command, projectName: arg, onboard: command === 'new' })
  }
  if (command === 'new') {
    const { newProject } = await import('./new-project.mjs')
    const { 'confirm-vision': confirmVision, ...answers } = values
    const result = await newProject({ targetRoot, name: arg, confirmVision, ...answers })
    return values.json ? printJSON(result) : console.log(result.root + '\n' + result.vision + '\n' + result.next)
  }
  if (command === 'outline') {
    const result = await (await import('./document-index.mjs')).outline({ targetRoot, kind: values.kind })
    if (values.json) return printJSON(result)
    for (const node of result.nodes) console.log(node.kind === 'ssot'
      ? '  '.repeat(node.depth) + [node.title, node.first.join(' '), node.purpose].filter(Boolean).join(' · ')
      : node.kind + '  ' + node.file)
    return
  }
  if (arg === 'register' || arg === 'remove') {
    const result = arg === 'remove' ? await removeProject(targetRoot) : await registerProject({ targetRoot })
    if (values.json) printJSON(result)
    else if (result.added || result.marked || result.removed) console.log(arg + '  ' + result.root)
    return
  }
  if (targetRoot || (arg && !['update', 'list'].includes(arg))) throw new SkillPackageError(help)
  const result = arg === 'update' ? await (await import('./project-updates.mjs')).updateProjects()
    : { schemaVersion: 1, projects: await registeredProjects() }
  if (result.ok === false) process.exitCode = 1
  if (values.json) return printJSON(result)
  for (const project of result.projects) {
    const info = project.update ?? project
    console.log([project.root ?? project.record, project.available === false ? 'unavailable' : info.status, info.branch, info.error].filter(Boolean).join(' · '))
  }
}
