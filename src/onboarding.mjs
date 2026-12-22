import { DEFAULT_AGENTS_POLICY } from './agent-policy.mjs'
import { machineFile, optional, savePrivate } from './project-registry.mjs'
import { SETTINGS, vibeSettings } from './settings.mjs'
import { readUiLanguage, setUiLanguage } from './ui-language.mjs'
import { SkillPackageError } from './errors.mjs'

export async function needsSetup() {
  return await optional(machineFile('setup.json')) === null
}

export async function setupQuestions(t) {
  const values = Object.fromEntries((await vibeSettings({ global: true })).settings.map(entry => [entry.key, String(entry.value)]))
  values.language = await readUiLanguage()
  const labels = { [DEFAULT_AGENTS_POLICY]: t('Default policy', '기본 정책') }
  return [
    ['language', 'Language / 언어', ['en', 'ko']],
    ['orchestrator', t('Which tool leads conversations?', '어떤 도구로 대화할까요?')],
    ['agents', t('Which tools can implement tasks, in order?', '어떤 도구 순서로 구현을 맡길까요?'), [DEFAULT_AGENTS_POLICY, 'claude', 'codex', 'agy', 'claude,codex', 'codex,claude', 'claude,codex,agy']],
    ['permission-mode', t('Worker permissions · bypass allows unsandboxed execution', '작업 권한 · bypass는 샌드박스 없이 실행합니다'), ['acceptEdits', 'bypass']],
  ].map(([key, title, choices]) => ({ key, title, choices: choices ?? SETTINGS[key].values.split('|'), current: values[key], labels }))
}

export async function saveSetup(answers) {
  const set = []
  for (const { key, choices } of await setupQuestions(en => en)) {
    if (!choices.includes(answers[key])) throw new SkillPackageError('Invalid choice: ' + key)
    if (key !== 'language') set.push(key + '=' + answers[key])
  }
  const result = await vibeSettings({ global: true, set })
  if (!result.ok) throw new SkillPackageError(result.errors.join('\n'))
  await setUiLanguage(answers.language)
  await savePrivate(machineFile('setup.json'), { schemaVersion: 1 })
}
