// A toolkit's intake is one conversation, held once at install: every answer and secret is
// settled before anything is written, so unattended sessions never ask. Sources per question:
// an answer kept from a previous install (update), --answers, the person at a terminal, the
// default. Per secret: --secret, the variable already in the environment, the stored file, the
// person. Nothing here writes: the caller records answers in INTAKE.md and values outside the repo.
import { applies, checkAnswer } from './toolkit-manifest.mjs'
import { SkillPackageError } from './errors.mjs'

const ASK_TRIES = 3

// given: { id: value } (--answers) · kept: { id: text } (INTAKE.md of the installed version)
// secretsGiven: { ENV: value } (--secret) · stored: { ENV: value } (this device's file)
// ask: async ({ kind: 'intake'|'secret', ... }) => string, or null when nobody is at a terminal.
// Returns { answers: [{ id, value }] (`-` = not asked or left open), values, secrets, missing }.
export async function resolveIntake({ manifest, given = {}, kept = {}, secretsGiven = {}, stored = {}, env = {}, ask = null }) {
  const questions = manifest.intake ?? [], declared = manifest.secrets ?? []
  const strangers = [...Object.keys(given).filter((id) => !questions.some((question) => question.id === id)).map((id) => `intake ${id}`),
    ...Object.keys(secretsGiven).filter((name) => !declared.some((secret) => secret.env === name)).map((name) => `secret ${name}`)]
  if (strangers.length) throw new SkillPackageError('이 툴킷이 정의하지 않은 답입니다.', strangers)
  const values = {}, answers = [], invalid = [], missing = { intake: [], secrets: [] }
  for (const question of questions) {
    if (!applies(question.when, values)) { answers.push({ id: question.id, value: '-' }); continue }
    let value
    const previous = kept[question.id] !== undefined && kept[question.id] !== '-' ? checkAnswer(question, kept[question.id]) : null
    if (previous && !previous.error) value = previous.value
    else if (given[question.id] !== undefined) {
      const checked = checkAnswer(question, given[question.id])
      if (checked.error) invalid.push(`${question.id}: ${checked.error}`)
      else value = checked.value
    } else if (ask) {
      for (let attempt = 0; attempt < ASK_TRIES && value === undefined; attempt += 1) {
        const reply = (await ask({ kind: 'intake', id: question.id, question: question.question, type: question.type, options: question.options ?? null, default: question.default, required: question.required === true })).trim()
        if (!reply) { if (question.default !== undefined || !question.required) break; continue }
        const checked = checkAnswer(question, reply)
        if (!checked.error) value = checked.value
      }
    }
    if (value === undefined && question.default !== undefined) value = checkAnswer(question, question.default).value
    if (value === undefined && question.required) missing.intake.push(question.id)
    if (value !== undefined) values[question.id] = value
    answers.push({ id: question.id, value: value === undefined ? '-' : String(value) })
  }
  if (invalid.length) throw new SkillPackageError('intake 답이 질문 형식에 맞지 않습니다.', invalid)
  const secrets = []
  for (const secret of declared.filter((entry) => applies(entry.when, values))) {
    let value = [secretsGiven[secret.env], env[secret.env], stored[secret.env]].find((candidate) => typeof candidate === 'string' && candidate !== '')
    if (value === undefined && ask) value = (await ask({ kind: 'secret', id: secret.id, env: secret.env, description: secret.description, required: secret.required === true })) || undefined
    if (value === undefined && secret.required) missing.secrets.push(secret.id)
    secrets.push({ id: secret.id, env: secret.env, required: secret.required === true, state: value === undefined ? 'missing' : 'provided', value: value ?? null, spendCap: secret.spendCap ?? null })
  }
  return { answers, values, secrets, missing }
}

// Refuse naming exactly what is missing; nothing has been written yet.
export function assertComplete({ missing, secrets }) {
  if (!missing.intake.length && !missing.secrets.length) return
  const error = new SkillPackageError('필수 intake 답이나 secret이 없습니다. --answers <json 파일>과 --secret <ENV>=<값>(또는 그 환경변수)으로 주세요.',
    [...missing.intake.map((id) => `intake ${id}`), ...missing.secrets.map((id) => `secret ${id} (env ${secrets.find((secret) => secret.id === id).env})`)])
  error.missing = missing
  throw error
}
