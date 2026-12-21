// The two documents `gusta toolkit` keeps per installed kit under spec/kits/<name>/ (FORMAT
// "kit" and "kit intake" skeletons): KIT.md, the import record, and INTAKE.md, the answers fixed
// at install. Pure render/parse plus the lint of that skeleton; no document here holds a secret value.
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { sections, tableRows, quoteLine, quoteFields, TASK_ID, KIT_NAME, SEMVER } from './spec-format.mjs'

export const KITS_DIR = 'spec/kits'
export const KIT_SECTIONS = ['tasks', 'outputs', 'verify']
const KIT_ST = /^(installed|removed)@\d{6}$/
const TASK_HEADER = ['| key | task | version | st-at-install |', '|---|---|---|---|']
const SECRET_LINE = /^- secret ([\w-]+): env ([A-Z][A-Z0-9_]*) \| (provided|missing) \| cap (?:-|(\d+(?:\.\d+)?) ([A-Z]{3}) \| meter (\S+))$/
const ANSWER_LINE = /^- ([a-z][\w-]*): (.*)$/
const OUTPUT_LINE = /^- ([\w-]+): (\S+) \((.+)\)$/
const VERIFY_LINE = /^- `([^`]+)`$/

// One quote-line or table cell: no separator, no line break, no control character.
export const cell = (value) => String(value ?? '-').replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').replaceAll('|', '/').trim() || '-'
export const kitDir = (name) => `${KITS_DIR}/${name}`
export const kitFilesDir = (name) => `${KITS_DIR}/${name}/files`

export function renderKit({ name, version, st, source, ssot, vendor, sku, tasks, outputs, verify }) {
  const quote = [`v:${version}`, `st:${st}`, `source:${cell(source)}`, `ssot:${ssot ?? '-'}`, ...(vendor ? [`vendor:${cell(vendor)}`] : []), ...(sku ? [`sku:${cell(sku)}`] : [])]
  const list = (lines) => lines.length ? lines : ['- -']
  return ['---', 'gusta-kind: kit', '---', `# KIT ${name}`, `> ${quote.join(' | ')}`, '', '## tasks', ...TASK_HEADER, ...tasks.map((row) => `| ${row.key} | ${row.task} | ${row.version} | ${row.st} |`), '',
    '## outputs', ...list(outputs.map((entry) => `- ${entry.id}: ${entry.path} (${cell(entry.kind)})`)), '',
    '## verify', ...list(verify.map((command) => `- \`${command}\``)), ''].join('\n')
}

export function parseKit(text) {
  const fields = quoteFields(quoteLine(text) ?? ''), parts = sections(text)
  const items = (name) => (parts.get(name) ?? []).map((line) => line.trim()).filter((line) => line && line !== '- -')
  return { name: text.match(/^# KIT (\S+)\s*$/m)?.[1] ?? null, version: fields.get('v') ?? null, st: fields.get('st') ?? null, source: fields.get('source') ?? null,
    ssot: fields.get('ssot') && fields.get('ssot') !== '-' ? fields.get('ssot') : null, vendor: fields.get('vendor') ?? null, sku: fields.get('sku') ?? null,
    tasks: tableRows(parts.get('tasks')).map(([key, task, version, st]) => ({ key, task, version, st })),
    outputs: items('outputs').map((line) => line.match(OUTPUT_LINE)).filter(Boolean).map(([, id, file, kind]) => ({ id, path: file, kind })),
    verify: items('verify').map((line) => line.match(VERIFY_LINE)?.[1]).filter(Boolean), sections: [...parts.keys()] }
}

// answers: [{ id, value }] — value already one line (`-` = not asked). secrets: [{ id, env, state, spendCap }].
export function renderIntake({ name, version, answers, secrets }) {
  const cap = (spendCap) => spendCap ? `cap ${spendCap.amount} ${spendCap.currency} | meter ${spendCap.meter}` : 'cap -'
  return ['---', 'gusta-kind: intake', '---', `# INTAKE ${name}`, `> kit:${name}@${version} | answers fixed at install; unattended sessions read this instead of asking. Secret lines name a variable and its state, never a value.`, '',
    ...answers.map((entry) => `- ${entry.id}: ${cell(entry.value)}`), ...secrets.map((entry) => `- secret ${entry.id}: env ${entry.env} | ${entry.state} | ${cap(entry.spendCap)}`), ''].join('\n')
}

export function parseIntake(text) {
  const answers = [], secrets = [], malformed = []
  for (const line of text.split(/\r?\n/).map((entry) => entry.trimEnd()).filter((entry) => entry.startsWith('- '))) {
    const secret = line.match(SECRET_LINE), answer = secret ? null : line.match(ANSWER_LINE)
    if (secret) secrets.push({ id: secret[1], env: secret[2], state: secret[3], spendCap: secret[4] ? { amount: Number(secret[4]), currency: secret[5], meter: secret[6] } : null })
    else if (answer && !line.startsWith('- secret ')) answers.push({ id: answer[1], value: answer[2].trim() })
    else malformed.push(line)
  }
  return { name: text.match(/^# INTAKE (\S+)\s*$/m)?.[1] ?? null, kit: quoteFields(quoteLine(text) ?? '').get('kit') ?? null, answers, secrets, malformed }
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

// Every kit record of a checkout: [{ name, kit, intake }] (kit/intake null when the file is missing).
export async function readKits(root) {
  const entries = await readdir(path.join(root, KITS_DIR), { withFileTypes: true }).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
  const kits = []
  for (const entry of entries.filter((item) => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const [kit, intake] = await Promise.all(['KIT.md', 'INTAKE.md'].map((file) => readOptional(path.join(root, KITS_DIR, entry.name, file))))
    kits.push({ name: entry.name, kit: kit === null ? null : parseKit(kit), intake: intake === null ? null : parseIntake(intake) })
  }
  return kits
}

// spec/kits/<name>/: KIT.md skeleton, its tasks pointing at real tasks, INTAKE.md line shapes.
export async function lintKits({ specRoot, taskIds, doneIds, decisionExists }) {
  const errors = [], warnings = []
  for (const { name, kit, intake } of await readKits(path.dirname(specRoot))) {
    const file = `kits/${name}/KIT.md`
    if (!KIT_NAME.test(name)) errors.push(`kits/${name}/: 폴더 이름은 kebab-case 툴킷 이름입니다.`)
    if (!kit) { errors.push(`${file}이 없습니다 — gusta toolkit add가 쓰는 설치 기록입니다.`); continue }
    if (kit.name !== name) errors.push(`${file}: 제목이 '# KIT ${name}'가 아닙니다.`)
    if (!SEMVER.test(kit.version ?? '')) errors.push(`${file}: v 형식 오류: ${kit.version ?? '(없음)'} (semver)`)
    if (!KIT_ST.test(kit.st ?? '')) errors.push(`${file}: st 형식 오류: ${kit.st ?? '(없음)'} (installed@날짜|removed@날짜)`)
    if (!kit.source) errors.push(`${file}: 인용줄에 source: 필드가 없습니다.`)
    if (kit.ssot && !/^[A-Z]{2,6}-\d+$/.test(kit.ssot)) errors.push(`${file}: ssot 형식 오류: ${kit.ssot} (<ID>-<n>|-)`)
    else if (kit.ssot && !decisionExists(kit.ssot)) errors.push(`${file}: 존재하지 않는 결정 참조: ${kit.ssot}`)
    for (const section of kit.sections) if (!KIT_SECTIONS.includes(section)) errors.push(`${file}: FORMAT 골격 밖 섹션이 있습니다: ## ${section}`)
    for (const section of KIT_SECTIONS) if (!kit.sections.includes(section)) errors.push(`${file}에 ## ${section} 섹션이 없습니다.`)
    if (kit.sections.filter((section) => KIT_SECTIONS.includes(section)).join(' ') !== KIT_SECTIONS.filter((section) => kit.sections.includes(section)).join(' ')) warnings.push(`${file} 섹션 순서가 골격과 다릅니다.`)
    const keys = new Set()
    for (const row of kit.tasks) {
      if (!KIT_NAME.test(row.key ?? '') || keys.has(row.key)) errors.push(`${file}: tasks 행의 key가 잘못됐거나 중복입니다: ${row.key}`)
      keys.add(row.key)
      if (!TASK_ID.test(row.task ?? '')) errors.push(`${file}: tasks 행 ${row.key}의 task 형식 오류: ${row.task}`)
      else if (!taskIds.has(row.task) && !doneIds.has(row.task)) errors.push(`${file}: ${row.key} → ${row.task}가 tasks 표에도 tasks/done/에도 없습니다.`)
      if (!SEMVER.test(row.version ?? '')) errors.push(`${file}: tasks 행 ${row.key}의 version 형식 오류: ${row.version}`)
      if (!row.st) errors.push(`${file}: tasks 행 ${row.key}에 st-at-install이 없습니다.`)
    }
    if (!intake) continue
    if (intake.name !== name) errors.push(`kits/${name}/INTAKE.md: 제목이 '# INTAKE ${name}'가 아닙니다.`)
    // A broken secret line is named by its id only: whatever else was typed on it is not repeated.
    const shown = (line) => line.startsWith('- secret ') ? `${line.split(/[:\s]+/).slice(0, 3).join(' ')} …` : line.slice(0, 60)
    for (const line of intake.malformed) errors.push(`kits/${name}/INTAKE.md: 줄 형식 오류: "${shown(line)}" (- <id>: <value> | - secret <id>: env <ENV> | provided|missing | cap …)`)
  }
  return { errors, warnings }
}
