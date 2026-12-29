import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { printJSON } from './cli-json.mjs'
import { readUiLanguage, setUiLanguage, translator } from './ui-language.mjs'

export async function languageCLI(args) {
  if (args.length > 1 || args.some(a => !['en', 'ko', '-h', '--help'].includes(a))) throw new SkillPackageError('gusta language [en|ko]')
  if (args[0]?.startsWith('-')) return console.log('gusta language [en|ko]   English · 한국어')
  console.log(args.length ? await setUiLanguage(args[0]) : await readUiLanguage())
}

// The list with what each waiting sketch and showcase says, beside every field `choices` gives (ARCH-43): `day` on the
// group, `description` on an option that its session described: {title, approach, strengths, weaknesses, recommended}, and
// `pick` on a group with a provisional pick of a planning agent: that option's name (ARCH-51).
async function described(groups, targetRoot) {
  const { waitingExhibits } = await import('./exhibits.mjs')
  const topics = await waitingExhibits(targetRoot, groups)
  return groups.map(group => {
    const topic = topics.get(group.id)
    if (!topic) return group
    const said = new Map(topic.options.map(({ id, name, ...description }) => [id, description]))
    const options = group.options.map(option => Object.keys(said.get(option.id)).length ? { ...option, description: said.get(option.id) } : option)
    return { ...group, options, day: topic.day, ...(topic.pick && { pick: topic.pick }) }
  })
}

// The lines of a description under its option, without what the option's own lines say.
function descriptionLines({ title, summary, description }, t) {
  if (!description) return []
  const { strengths = [], weaknesses = [], recommended } = description
  const points = (label, lines) => lines.length ? [label, ...lines.map(line => '- ' + line)] : []
  return [...(recommended ? [t('Recommended', '추천')] : []),
    ...[description.title, description.approach].filter(line => line && ![title, summary].includes(line)),
    ...points(t('Strengths', '장점'), strengths), ...points(t('Weaknesses', '단점'), weaknesses)]
}

export async function choiceCLI(args) {
  const language = await readUiLanguage(), t = translator(language)
  const help = `gusta choices [list] [--archived] [--json] [--target <path>]
gusta choices serve | stop
gusta choices select <group> --revision <revision> --option <id> [--option <id> ...] [--why <reason>]
gusta choices clear | prepare | dismiss | discard | finish <group> --revision <revision>

${t('Save your choices, then prepare selected Yammy changes for verification. Finish retires landed copies.',
    '후보를 고른 다음 선택한 Yammy 개선만 검증용 폴더에 준비하세요. finish는 반영이 끝난 사본을 정리합니다.')}`
  if (args.some(arg => ['-h', '--help'].includes(arg))) return console.log(help)
  let parsed
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      json: { type: 'boolean' }, archived: { type: 'boolean' }, target: { type: 'string' },
      revision: { type: 'string' }, why: { type: 'string' }, option: { type: 'string', multiple: true },
    } })
  } catch { throw new SkillPackageError(help) }
  const { values: flags, positionals } = parsed
  const [action = 'list', id] = positionals
  if (positionals.length > 2 || !['list', 'select', 'clear', 'prepare', 'serve', 'stop', 'dismiss', 'discard', 'finish'].includes(action) ||
      (['list', 'serve', 'stop'].includes(action) ? id || flags.revision : !id || !flags.revision) ||
      (action === 'select') !== Boolean(flags.option) || (flags.archived && action !== 'list')) throw new SkillPackageError(help)
  if (flags.why !== undefined && action !== 'select') throw new SkillPackageError(help)
  if (action === 'select' && flags.why === undefined && !flags.json && process.stdin.isTTY && process.stdout.isTTY) {
    const { createInterface } = await import('node:readline/promises')
    const input = createInterface({ input: process.stdin, output: process.stdout })
    try { flags.why = await input.question(t('Why this choice? (optional, local) ', '왜 이 안을 골랐나요? (선택 사항, 로컬 저장) ')) }
    finally { input.close() }
  }
  const { choices } = await import('./choices.mjs')
  try {
    const result = await choices({ action: action === 'serve' ? 'preview' : action, targetRoot: flags.target,
      language, id, revision: flags.revision, selected: flags.option, why: flags.why, archived: flags.archived })
    if (action === 'list') {
      // The list stands without the descriptions.
      try { result.groups = await described(result.groups, flags.target) }
      catch (error) { result.warnings.push(t('Could not read what the options say. ', '안의 설명을 읽지 못했습니다. ') + error.message) }
    }
    if (flags.json) return printJSON({ schemaVersion: 1, ok: true, ...result })
    if (result.url) return console.log(result.url)
    if (action === 'stop') return console.log(t('Gallery closed.', '갤러리를 닫았습니다.'))
    for (const message of result.warnings) console.error(message)
    if (result.notice) console.log(result.notice)
    if (!result.groups.length) return console.log(t('No choices pending.', '선택할 후보가 없습니다.'))
    // A description comes from a file of the project, so it is cleaned for the terminal.
    const [{ clean }, { optionName }] = await Promise.all([import('./tui-view.mjs'), import('./exhibits.mjs')])
    for (const group of result.groups) {
      const landed = (group.settledBy ?? group.by) === 'landed'
      console.log(`\n${group.id}  ·  ${group.title}  ·  ${group.shared ? t('Shared', '공유') : t('Local', '이 기기')}${landed ? t(' · Ended: its variants landed', ' · 끝남: 변형이 모두 반영됨') : group.discarded ? t(' · Discarded', ' · 버림') : group.archived ? t(' · Archived', ' · 보관') : ''}`)
      console.log('--revision ' + group.revision)
      if (group.day) console.log('  ' + t('Made ', '만든 날 ') + group.day)
      for (const item of group.options) {
        console.log(`  [${group.selected.includes(item.id) ? 'x' : ' '}] ${item.title}  ·  ${item.id}`)
        for (const line of [item.summary, item.detail, item.files?.join(' · ')]) if (line) console.log('      ' + line)
        if (group.pick && optionName(group.kind, item.id) === group.pick) console.log('      ' + t('Provisional pick of the planning agent', '기획 에이전트의 임시 선택'))
        for (const line of descriptionLines(item, t)) console.log('      ' + clean(line))
      }
      if (group.prepared) console.log('  ' + group.prepared)
      if (group.kind === 'showcase') console.log('  ' + (group.hub ? t('View prototypes', '프로토타입 보기') + '  ' + group.hub
        : t('Prototypes are not running on this device. Ask your coordinator to start them.', '이 기기에서 프로토타입이 실행 중이 아닙니다. 조정자에게 띄워 달라고 하세요.')))
    }
    console.log('\n' + t('Compare in your browser with', '브라우저에서 비교하기') + '  gusta choices serve')
  } catch (error) {
    if (!flags.json || !(error instanceof SkillPackageError)) throw error
    console.log(JSON.stringify({ schemaVersion: 1, ok: false, error: error.message }))
    process.exitCode = 1
  }
}
