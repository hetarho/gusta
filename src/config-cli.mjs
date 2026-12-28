import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { printJSON } from './cli-json.mjs'
import { SETTINGS, SETTINGS_FILE, globalSettingsFile, lineWarning, settingName, settingsRoot, vibeSettings } from './settings.mjs'

const HELP_EN = `gusta config [--global | --target <path>] [--json]
  gusta config                      Open settings or print them when piped
  gusta config list                 Show current values and sources
  gusta config get <key>            Show one value or use --json for details
  gusta config set <key> <value>    Save a setting (also accepts key=value)
  gusta config unset <key>          Restore the inherited value
  gusta config path                 Show the absolute path of the settings file
  gusta config [--set key=value ...] [--unset key ...]

Project settings override personal defaults set with --global.
  gusta config set --global orchestrator codex
  gusta config get orchestrator --json
  gusta config unset orchestrator
`

const HELP = `gusta config [--global | --target <경로>] [--json]
  gusta config                      터미널 설정 화면 (파이프에서는 목록)
  gusta config list                 현재 값과 출처
  gusta config get <키>             값 하나 (--json으로 설명·허용 값·출처 확인)
  gusta config set <키> <값>        설정 저장 (키=값도 가능)
  gusta config unset <키>           설정 해제 후 상속 복원
  gusta config path                 설정 파일의 절대 경로
  gusta config [--set 키=값 ...] [--unset 키 ...]

프로젝트 → 전역 → 기본값 순으로 적용합니다. --global은 모든 프로젝트의 개인 기본값입니다.
  gusta config set --global orchestrator codex
  gusta config get orchestrator --json
  gusta config unset orchestrator
`

const fail = message => { throw new SkillPackageError(message) }

function parseConfig(args) {
  const options = {}, words = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--global' || arg === '-g') options.global = true
    else if (arg === '--json') options.json = true
    else if (/^--(target|set|unset)(=|$)/.test(arg)) {
      const [flag] = arg.split('=')
      const value = arg === flag ? args[++i] : arg.slice(flag.length + 1)
      if (!value || value.startsWith('--')) fail(`${flag} 값이 필요합니다.`)
      if (flag === '--target') options.targetRoot = value
      else (options[flag.slice(2)] ??= []).push(value)
    } else if (arg.startsWith('-') && arg !== '-') fail(`지원하지 않는 옵션: ${arg}`)
    else words.push(arg)
  }
  if (options.global && options.targetRoot) fail('--global과 --target은 함께 사용할 수 없습니다.')
  if (!words.length) return { options, action: options.set || options.unset ? 'edit' : 'show' }
  if (options.set || options.unset) fail('하위 명령과 --set 또는 --unset을 함께 사용할 수 없습니다.')
  const [action, given, value] = words
  if (['path', 'list'].includes(action) && words.length === 1) return { action, options }
  if (action === 'set' && words.length === 2 && given.includes('=')) options.set = [given]
  else if (action === 'set' && words.length === 3 && !given.includes('=')) options.set = [`${given}=${value}`]
  else if (action === 'unset' && words.length === 2) options.unset = [given]
  else if (action === 'get' && words.length === 2) {
    if (!Object.hasOwn(SETTINGS, settingName(given))) fail(`알 수 없는 설정: ${given}`)
  } else fail('사용법을 확인하세요. gusta config --help')
  // The former key of a renamed setting is typed too. The new one is shown.
  return { action, key: settingName(given.split('=')[0]), options }
}


export async function runConfigCLI(args, interactive = true) {
  if (args.includes('-h') || args.includes('--help')) {
    const { readUiLanguage } = await import('./ui-language.mjs')
    return process.stdout.write(await readUiLanguage() === 'ko' ? HELP : HELP_EN)
  }
  try {
    const { action, key, options } = parseConfig(args)
    if (action === 'show' && interactive && !options.json && process.stdin.isTTY && process.stdout.isTTY) {
      return (await import('./tui.mjs')).runTUI({ ...options, screen: 'config' })
    }
    if (action === 'path') {
      const file = options.global ? globalSettingsFile() : path.join(await settingsRoot(options), SETTINGS_FILE)
      return options.json ? printJSON({ schemaVersion: 1, ok: true, file }) : process.stdout.write(file + '\n')
    }
    const result = await vibeSettings(options)
    if (!result.ok) process.exitCode = 1
    if (!options.json && result.warnings.length) {
      const { readUiLanguage, translator } = await import('./ui-language.mjs'), t = translator(await readUiLanguage())
      for (const warning of result.warnings) process.stderr.write(`${lineWarning(warning, t)}\n`)
    }
    if (action === 'get' && result.ok) {
      const entry = result.settings.find(item => item.key === key)
      return options.json ? printJSON({ schemaVersion: 1, ok: true, file: result.file, warnings: result.warnings, ...entry }) : process.stdout.write(`${entry.value}\n`)
    }
    if (options.json) return printJSON(result)
    for (const error of result.errors) process.stderr.write(`${error}\n`)
    if (!result.ok) return
    const changedKey = ['set', 'unset'].includes(action) ? key : null
    const rows = result.settings.filter(entry => !changedKey || entry.key === changedKey)
      .map(entry => `${entry.key.padEnd(25)} ${String(entry.value).padEnd(18)} ${entry.source}`)
    process.stdout.write([result.file, ...rows, ''].join('\n'))
  } catch (error) {
    if (!(error instanceof SkillPackageError) || !args.includes('--json')) throw error
    process.exitCode = 1
    printJSON({ schemaVersion: 1, ok: false, error: error.message, details: error.details })
  }
}
