import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { globalSettingsFile } from './settings.mjs'
import { SkillPackageError } from './errors.mjs'

// Presentation belongs to this user. It never changes the project's documentation language.
export const languageFile = () => path.join(path.dirname(globalSettingsFile()), 'language')
export const translator = language => (english, korean) =>
  (typeof language === 'function' ? language() : language) === 'ko' ? korean : english

export async function readUiLanguage() {
  try {
    return (await readFile(languageFile(), 'utf8')).trim() === 'ko' ? 'ko' : 'en'
  } catch (error) {
    if (error.code === 'ENOENT') return 'en'
    throw error
  }
}

export async function setUiLanguage(language) {
  if (!['en', 'ko'].includes(language)) throw new SkillPackageError('Choose English (en) or 한국어 (ko).')
  const file = languageFile()
  const temp = file + '.' + randomUUID()
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  try {
    await writeFile(temp, language + '\n', { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally { await rm(temp, { force: true }) }
  return language
}
