import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { installSkills } from './installer.mjs'
import { registerProject } from './project-registry.mjs'
import { readUiLanguage } from './ui-language.mjs'
import { yymmdd } from './spec-format.mjs'
import { draftLimit, initialVision, visionFirstState, visionReady, visionRow } from './taste.mjs'
import { renderChoices } from './taste-doc.mjs'
import { gitAt, initializeProjectGit, managedInstructions } from './project-git.mjs'
import { applySettings, branchPlan, vibeSettings } from './settings.mjs'
import { withMetadata } from './frontmatter.mjs'

export function projectQuestions(t) {
  return [
    ['name', t('New project folder', '새 프로젝트 폴더 이름')],
    ['problem', t('VISION 1/3 · Whose problem are you solving, and what is it?', 'VISION 1/3 · 누구의 어떤 문제를 해결하나요?')],
    ['plan', t('VISION 2/3 · What will the product do for them?', 'VISION 2/3 · 제품이 어떤 결과를 제공하나요?')],
    ['value', t('VISION 3/3 · What must the product never sacrifice?', 'VISION 3/3 · 절대 포기할 수 없는 가치는 무엇인가요?')],
    ['stack', t('Preferred technology stack', '원하는 기술 스택')],
  ]
}

export function visionReview(answers, t) {
  const ready = visionReady(answers)
  const summary = [[t('Audience and problem', '대상과 문제'), answers.problem],
    [t('Product outcome', '제품의 역할과 결과'), answers.plan], [t('Essential value', '핵심 가치'), answers.value]]
    .map(([label, value]) => label + ' · ' + (value === 'undecided' ? t('Undecided', '미정') : value)).join('\n')
  return {
    title: ready ? t('Review VISION', 'VISION 확인') : t('VISION · Open questions', 'VISION · 미정 항목이 있습니다'),
    summary, confirm: ready ? t('Confirm VISION', 'VISION 확정') : null,
    draft: t('Keep as draft', '초안으로 보관'), edit: t('Edit answers', '답변 수정'),
  }
}

export function validateAnswer(key, value) {
  if (key !== 'name' && typeof value === 'string' && !value.trim()) return 'undecided'
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f\u2028\u2029]/u.test(value)) throw new SkillPackageError('Expected one line: ' + key)
  if (key === 'name' && (/^[.-]|[\\/<>:"|?*]|[. ]$/.test(value) || value !== value.trim() || Buffer.byteLength(value) > 200)) {
    throw new SkillPackageError('Choose a single new folder name.')
  }
  return value.trim()
}

async function globalSettings() {
  const global = await vibeSettings({ global: true })
  if (!global.ok) throw new SkillPackageError(global.errors.join('\n'))
  return Object.fromEntries(global.settings.map(entry => [entry.key, entry.value]))
}
const template = file => readFile(new URL('../skills/gusta-create-architecture/assets/' + file, import.meta.url), 'utf8')
const calibrated = (state, level, language) => state.replace('level: ?', 'level: ' + level).replace('lang: ?', 'lang: ' + language)
async function writeDocuments(root, documents) {
  const spec = path.join(root, 'spec')
  for (const [file, body] of documents) {
    await mkdir(path.dirname(path.join(spec, file)), { recursive: true })
    await writeFile(path.join(spec, file), body, { flag: 'wx' })
  }
  return documents.map(([file]) => 'spec/' + file)
}
async function commitFiles(git, files, message) {
  await git(['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], files.join('\0') + '\0')
  await git(['commit', '--quiet', '-m', message])
}
async function beginChoices(root) {
  const runtime = path.join(root, '.git/gusta/v1')
  await mkdir(runtime, { recursive: true })
  await writeFile(path.join(runtime, 'CHOICES.md'), renderChoices([]), { flag: 'wx', mode: 0o600 })
}

// A project without questions and without VISION, which the plan of an omakase project gives later (ARCH-59): the
// repository in the empty folder `root` first, and the documents once GUSTA is installed there. The always-on server calls
// both as the project user, whose own display language can be another one: `language` is the owner's (`ko` or `en`).
export async function beginRepository(root) {
  await initializeProjectGit(root, branchPlan(await globalSettings()).land)
}
export async function beginDocuments(root, language) {
  const git = gitAt(root), global = await globalSettings()
  // Nobody is there to decide what the owner left open.
  const own = { land: await git(['symbolic-ref', '--short', 'HEAD']), ...global.version === '?' && { version: 'off' }, ...global['agent-block'] === '?' && { 'agent-block': false } }
  const state = calibrated(await template('STATE.md'), 'mid', language).replace('always: ARCH', 'always: -')
    .replace('finish gusta-create-architecture interview', 'Yammy Omakase settles the product purpose, then its first proposal writes VISION and the architecture.')
  const files = await writeDocuments(root, [['STATE.md', withMetadata(state, 'state', true)], ['FORMAT.md', await template('FORMAT.md')],
    ['SETTINGS.md', applySettings(null, own)], ['TASTE.md', await template('TASTE.md')], ['tasks/.gitkeep', '']])
  files.push(...await managedInstructions(root, { ...global, ...own }))
  await commitFiles(git, files, 'Begin the project')
  await beginChoices(root)
}

export async function newProject({ targetRoot = process.cwd(), name, stack = 'undecided', plan = 'undecided', problem, value, confirmVision = false, level = 'mid' }) {
  name = validateAnswer('name', name)
  stack = validateAnswer('stack', stack)
  plan = validateAnswer('plan', plan)
  if (problem !== undefined) problem = validateAnswer('problem', problem)
  if (value !== undefined) value = validateAnswer('value', value)
  if (!['novice', 'mid', 'expert'].includes(level)) throw new SkillPackageError('Expected novice, mid or expert.')
  if (typeof confirmVision !== 'boolean') throw new SkillPackageError('Expected a boolean for confirmVision.')
  const vision = await initialVision({ plan, problem, value, confirmVision })
  const next = confirmVision ? '/gusta sketch initial' : '/gusta vision'
  const root = path.join(await realpath(targetRoot), name)
  const language = await readUiLanguage()
  const settings = await globalSettings()
  const { land } = branchPlan(settings)
  const status = 'open@' + yymmdd()
  const state = calibrated(visionFirstState(await template('STATE.md'), confirmVision), level, language)
    .replace('## ssot', '## ideation\n| id | st |\n|---|---|\n| initial | ' + status + ' |\n\n## ssot')
    .replace('\n\n## tasks', '\n' + visionRow(confirmVision) + '\n\n## tasks')
  const idea = ['---', 'gusta-kind: ideation', '---', '# IDEATION initial', '> st:' + status + ' | stage:0 | Initial project idea',
    '', '## vision', '- Initial request: ' + plan,
    ...!confirmVision && problem && Array.from(problem).length > draftLimit ? ['- Original problem: ' + problem] : [],
    ...!confirmVision && value && Array.from(value).length > draftLimit ? ['- Original value: ' + value] : [],
    '', '## explored', '- [?] Preferred stack: ' + stack, '', '## shape', '- -',
    '', '## domains', '- -', '', '## open', confirmVision
      ? '- Confirm the first milestone and architecture.' : '- Complete and confirm VISION first.', ''].join('\n')
  // mkdir is exclusive even for an existing empty directory or a dangling symlink.
  await mkdir(root)
  const git = await initializeProjectGit(root, land)
  const documents = await writeDocuments(root, [['STATE.md', withMetadata(state, 'state', true)], ['FORMAT.md', await template('FORMAT.md')], ['ideation/initial.md', idea],
    ['ssot/VISION.md', vision], ['TASTE.md', await template('TASTE.md')], ['tasks/.gitkeep', '']])
  const installation = await installSkills({ targetRoot: root })
  const files = [...documents, '.gusta-lock.json', ...installation.actions.map(action => action.relativePath)]
  files.push(...await managedInstructions(root, settings))
  await commitFiles(git, files, 'Initialize GUSTA with the product vision')
  await beginChoices(root)
  await registerProject({ targetRoot: root, exact: true })
  return { root, vision: 'spec/ssot/VISION.md', confirmed: confirmVision, next }
}
