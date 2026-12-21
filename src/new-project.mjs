import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { installSkills } from './installer.mjs'
import { registerProject } from './project-registry.mjs'
import { readUiLanguage } from './ui-language.mjs'
import { yymmdd } from './spec-format.mjs'
import { draftLimit, initialVision, visionRow } from './taste.mjs'
import { renderChoices } from './taste-doc.mjs'
import { gitAt, managedInstructions } from './project-git.mjs'
import { branchPlan, vibeSettings } from './settings.mjs'
import { withMetadata } from './frontmatter.mjs'

export function projectQuestions(t) {
  return [
    ['name', t('New project folder', '새 프로젝트 폴더 이름')],
    ['stack', t('Preferred technology stack or “undecided”', '원하는 기술 스택 또는 “미정”')],
    ['plan', t('Who is this for and what should the first version do?', '누구를 위해 첫 버전에서 무엇을 만들까요?')],
    ['problem', t('What problem should it solve? (or “undecided”)', '어떤 문제를 해결해야 하나요? 또는 “미정”')],
    ['value', t('What must the product never sacrifice? (or “undecided”)', '제품이 절대 포기하면 안 되는 가치는 무엇인가요? 또는 “미정”')],
  ]
}

export function validateAnswer(key, value) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f\u2028\u2029]/u.test(value)) throw new SkillPackageError('Expected one line: ' + key)
  if (key === 'name' && (/^[.-]|[\\/<>:"|?*]|[. ]$/.test(value) || value !== value.trim() || Buffer.byteLength(value) > 200)) {
    throw new SkillPackageError('Choose a single new folder name.')
  }
  return value.trim()
}

export async function newProject({ targetRoot = process.cwd(), name, stack, plan, problem, value, level = 'mid' }) {
  name = validateAnswer('name', name)
  stack = validateAnswer('stack', stack)
  plan = validateAnswer('plan', plan)
  if (problem !== undefined) problem = validateAnswer('problem', problem)
  if (value !== undefined) value = validateAnswer('value', value)
  if (!['novice', 'mid', 'expert'].includes(level)) throw new SkillPackageError('Expected novice, mid or expert.')
  const root = path.join(await realpath(targetRoot), name)
  const language = await readUiLanguage()
  const global = await vibeSettings({ global: true })
  if (!global.ok) throw new SkillPackageError(global.errors.join('\n'))
  const settings = Object.fromEntries(global.settings.map(entry => [entry.key, entry.value]))
  const { land } = branchPlan(settings)
  const assets = new URL('../skills/gusta-create-architecture/assets/', import.meta.url)
  const template = file => readFile(new URL(file, assets), 'utf8')
  const status = 'open@' + yymmdd()
  const state = (await template('STATE.md')).replace('level: ?', 'level: ' + level).replace('lang: ?', 'lang: ' + language)
    .replace('always: ARCH', 'always: -')
    .replace('## ssot', '## ideation\n| id | st |\n|---|---|\n| initial | ' + status + ' |\n\n## ssot')
    .replace('\n\n## tasks', '\n' + visionRow + '\n\n## tasks')
    .replace('finish gusta-create-architecture interview', 'gusta-sketch initial → finish the architecture interview and set cfg always')
  const idea = ['---', 'gusta-kind: ideation', '---', '# IDEATION initial', '> st:' + status + ' | stage:0 | Initial project idea',
    '', '## vision', '- Initial request: ' + plan,
    ...problem && Array.from(problem).length > draftLimit ? ['- Original problem: ' + problem] : [],
    ...value && Array.from(value).length > draftLimit ? ['- Original value: ' + value] : [],
    '', '## explored', '- [?] Preferred stack: ' + stack, '', '## shape', '- -',
    '', '## domains', '- -', '', '## open', '- Confirm the first milestone and architecture.', ''].join('\n')
  // mkdir is exclusive even for an existing empty directory or a dangling symlink.
  await mkdir(root)
  const spec = path.join(root, 'spec')
  const git = gitAt(root)
  await git(['init', '--quiet', '--template=', ...(land ? ['--initial-branch=' + land] : [])])
  await git(['config', '--local', 'gusta.initialBranch', await git(['symbolic-ref', '--short', 'HEAD'])])
  for (const dir of ['ssot', 'tasks', 'ideation']) await mkdir(path.join(spec, dir), { recursive: true })
  const documents = [['STATE.md', withMetadata(state, 'state', true)], ['FORMAT.md', await template('FORMAT.md')], ['ideation/initial.md', idea],
    ['ssot/VISION.md', await initialVision({ plan, problem, value })], ['TASTE.md', await template('TASTE.md')], ['tasks/.gitkeep', '']]
  for (const [file, body] of documents) await writeFile(path.join(spec, file), body, { flag: 'wx' })
  const installation = await installSkills({ targetRoot: root })
  const files = [...documents.map(([file]) => 'spec/' + file), '.gusta-lock.json', ...installation.actions.map(action => action.relativePath)]
  files.push(...await managedInstructions(root, settings))
  await git(['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], files.join('\0') + '\0')
  await git(['commit', '--quiet', '-m', 'Set up GUSTA and record the initial idea'])
  const runtime = path.join(root, '.git/gusta/v1')
  await mkdir(runtime, { recursive: true })
  await writeFile(path.join(runtime, 'CHOICES.md'), renderChoices([]), { flag: 'wx', mode: 0o600 })
  await registerProject({ targetRoot: root, exact: true })
  return { root, next: '/gusta sketch initial' }
}
