// Secret values of installed toolkits never enter the repository. They live per device in
// <config home>/gusta/secrets/<project key>/<kit>.env (0600); spec/kits/<name>/INTAKE.md records
// only each variable's name, state and spend cap. These helpers are for a host that hands the
// values to its sessions and guards what leaves them: read, leak scan, redaction, spend against cap.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { readKits } from './toolkit-doc.mjs'
import { KIT_NAME } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'

const execute = promisify(execFile)
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/
// A shorter value cannot be told from ordinary text: it is neither reported nor redacted.
export const SECRET_MIN_LENGTH = 8

const gitLine = (root, args) => execute('git', ['-C', root, ...args], { encoding: 'utf8' }).then(({ stdout }) => stdout.trim() || null, () => null)

// $GUSTA_SECRETS_HOME, else $XDG_CONFIG_HOME, else ~/.config — then gusta/secrets.
export const secretsHome = (env = process.env) => path.join(env.GUSTA_SECRETS_HOME || env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'gusta', 'secrets')

// One key per repository on this device: its remote URL (every clone and worktree of that project
// shares the values), else its common Git directory (every worktree of the clone), else the folder.
export async function projectKey(root) {
  const remotes = (await gitLine(root, ['remote']))?.split('\n').map((name) => name.trim()).filter(Boolean) ?? []
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  const url = remote ? await gitLine(root, ['remote', 'get-url', remote]) : null
  const common = url ? null : await gitLine(root, ['rev-parse', '--git-common-dir'])
  const directory = path.resolve(root, common ?? '.')
  const identity = url ? `remote:${url.replace(/\.git$/, '').replace(/\/+$/, '')}` : `dir:${await realpath(directory).catch(() => directory)}`
  return createHash('sha256').update(identity).digest('hex').slice(0, 16)
}

export async function secretsFile(root, kit, { env = process.env } = {}) {
  if (!KIT_NAME.test(kit ?? '')) throw new SkillPackageError('툴킷 이름이 올바르지 않습니다.', [String(kit)])
  return path.join(secretsHome(env), await projectKey(root), `${kit}.env`)
}

// KEY=value lines; a value with anything but plain characters is a JSON string in double quotes.
export function parseEnv(text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const found = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)
    if (!found) continue
    let value = found[2]
    if (value.startsWith('"')) { try { value = JSON.parse(value) } catch { continue } }
    if (typeof value === 'string') values[found[1]] = value
  }
  return values
}
const renderEnv = (values) => Object.entries(values).map(([key, value]) => `${key}=${/^[\w@%+=:,./-]+$/.test(value) ? value : JSON.stringify(value)}\n`).join('')

async function readEnvFile(file) {
  try { return parseEnv(await readFile(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
}

// { ENV: value } this device holds for one kit ({} when there is no file).
export const storedSecrets = async (root, kit, { env = process.env } = {}) => readEnvFile(await secretsFile(root, kit, { env }))

// Merge { ENV: value } into the kit's file (null removes a key). Directory 0700, file 0600.
export async function writeKitSecrets(root, kit, values, { env = process.env } = {}) {
  const file = await secretsFile(root, kit, { env }), merged = await readEnvFile(file)
  for (const [name, value] of Object.entries(values)) {
    if (!ENV_NAME.test(name)) throw new SkillPackageError('환경변수 이름은 UPPER_SNAKE입니다.', [name])
    if (value === null) { delete merged[name]; continue }
    if (typeof value !== 'string' || !value || value.includes('\0')) throw new SkillPackageError('secret 값은 비어 있지 않은 문자열입니다.', [name])
    merged[name] = value
  }
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, renderEnv(merged), { mode: 0o600 })
  await chmod(file, 0o600)
  return file
}

export async function removeKitSecrets(root, kit, { env = process.env } = {}) {
  const file = await secretsFile(root, kit, { env })
  const existed = Object.keys(await readEnvFile(file)).length > 0
  await rm(file, { force: true })
  return { file, removed: existed }
}

// Every secret the installed kits declare (INTAKE.md) with its value on this device, or null.
export async function readKitSecrets(root, { env = process.env } = {}) {
  const secrets = []
  for (const { name, kit, intake } of await readKits(root)) {
    if ((kit?.st?.startsWith('installed@') && !intake) || intake?.malformed.some((line) => /^- secret\b/.test(line))) {
      throw new SkillPackageError(`spec/kits/${name}/INTAKE.md에서 툴킷 보호 설정을 확인할 수 없습니다.`)
    }
    if (!intake?.secrets.length || !KIT_NAME.test(name)) continue
    const values = await readEnvFile(await secretsFile(root, name, { env }))
    for (const entry of intake.secrets) secrets.push({ kit: name, id: entry.id, env: entry.env, value: values[entry.env] ?? null, spendCap: entry.spendCap })
  }
  return secrets
}

// How a value shows up in what a session writes: as it is, inside a JSON string, base64 and
// percent-encoded. [] for a value too short to tell from ordinary text.
export function secretForms(value) {
  if (typeof value !== 'string' || value.length < SECRET_MIN_LENGTH) return []
  const base64 = Buffer.from(value).toString('base64')
  return [...new Set([value, JSON.stringify(value).slice(1, -1), base64, base64.replace(/=+$/, ''), encodeURIComponent(value)])]
}
const guarded = (secrets) => secrets.flatMap((secret) => secretForms(secret.value).map((form) => ({ id: secret.id, form })))

// The ids whose value appears in text (a commit message, a report, a log).
export function findSecretLeaks(text, secrets) {
  return [...new Set(guarded(secrets).filter(({ form }) => String(text).includes(form)).map(({ id }) => id))]
}

// The forms to look for in a text that went through `view`, and how much of each tells it from ordinary text.
export const viewedForms = (secrets, view) => guarded(secrets).map(({ form }) => ({ form: view(form), least: view(form.slice(0, SECRET_MIN_LENGTH)).length }))
  .filter(({ form }) => form.length >= SECRET_MIN_LENGTH)

// Where whole values are in a text: [from, to) of each.
export const secretSpans = (text, secrets, view = (value) => value) => formSpans(text, viewedForms(secrets, view))
// `known`: how many characters at the start were looked through before. Only what ends behind them is given.
export function formSpans(text, forms, known = 0) {
  const spans = []
  for (const { form } of forms) {
    for (let at = text.indexOf(form, Math.max(0, known - form.length + 1)); at >= 0; at = text.indexOf(form, at + 1)) spans.push([at, at + form.length])
  }
  return spans
}

// Text that is still being written, without the beginning of a value at its end: the next piece can complete that value.
export const settledText = (text, secrets, view = (value) => value) => settledForms(text, viewedForms(secrets, view))
export function settledForms(text, forms) {
  const begun = forms.map(({ form, least }) => {
    let length = Math.min(form.length - 1, text.length)
    while (length >= least && !text.endsWith(form.slice(0, length))) length--
    return length >= least ? length : 0
  })
  return text.slice(0, text.length - Math.max(0, ...begun))
}

// Longest first, so a value containing another is replaced whole.
export function redactSecrets(text, secrets) {
  return guarded(secrets).sort((a, b) => b.form.length - a.form.length).reduce((result, { id, form }) => result.replaceAll(form, `[secret:${id}]`), String(text))
}

// Per capped secret: what its kit's meter file ({ "spent": <number> }, written by the kit's own
// scripts) says against the cap. No meter yet = nothing spent; a meter that cannot be read counts
// as exceeded — a cap nobody can check must not keep spending.
export async function spendStatus(root, { env = process.env } = {}) {
  const status = []
  for (const secret of (await readKitSecrets(root, { env })).filter((entry) => entry.spendCap)) {
    const cap = { amount: secret.spendCap.amount, currency: secret.spendCap.currency }, entry = { kit: secret.kit, id: secret.id, cap, meter: secret.spendCap.meter }
    let text = null
    try { text = await readFile(path.join(root, secret.spendCap.meter), 'utf8') } catch (error) {
      if (error.code !== 'ENOENT') { status.push({ ...entry, spent: null, exceeded: true, error: error.message }); continue }
    }
    if (text === null) { status.push({ ...entry, spent: 0, exceeded: false }); continue }
    let spent = null
    try { spent = JSON.parse(text)?.spent } catch { /* reported below */ }
    if (typeof spent !== 'number' || !Number.isFinite(spent) || spent < 0) status.push({ ...entry, spent: null, exceeded: true, error: 'meter에 { "spent": <number> }가 없습니다.' })
    else status.push({ ...entry, spent, exceeded: spent >= cap.amount })
  }
  return status
}
