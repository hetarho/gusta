// A toolkit package: a directory with toolkit.json (schemaVersion 1) and id-less task templates.
// This module reads and judges the package alone (`gusta toolkit lint`) — the manifest's shape,
// every path it names, each template as a task document, placeholders. No target project is read.
// commerce is the seller's: gusta validates only that it is an object and never interprets it.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { sections, resultLines, EXPLORE, EXIT_LINE, KIT_NAME, SEMVER, TASK_ID } from './spec-format.mjs'
import { touchesErrors } from './work-policy.mjs'
import { SkillPackageError } from './errors.mjs'

export const MANIFEST = 'toolkit.json'
export const TEMPLATE_SECTIONS = ['goal', 'acceptance', 'impl notes', 'result']
export const ENV_NAME = /^[A-Z][A-Z0-9_]*$/
const ITEM_ID = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/
const TOP_KEYS = ['schemaVersion', 'name', 'version', 'title', 'description', 'license', 'commerce', 'hooks', 'requires', 'intake', 'secrets', 'touches', 'serial', 'tasks', 'files', 'outputs', 'verify']
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g
// Literals that look like a credential. A template names a secret by `{{secret.<id>.env}}` only.
// Key-shaped values must carry a digit, so hyphenated prose after "token:" is not one.
const SECRET_LITERALS = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\b(?:sk|pk|rk)[-_](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bxox[baprs]-[A-Za-z0-9-]{10,}/, /\bAIza[0-9A-Za-z_-]{30,}/,
  /\b(?:api[_-]?key|secret|token|passwd|password)\b["']?\s*[:=]\s*["']?(?=[A-Za-z0-9+/_=-]*\d)[A-Za-z0-9+/_=-]{20,}/i]

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value) => typeof value === 'string' && value.trim() !== ''
// A relative path with forward slashes and no `.`/`..` part: inside its base by construction.
export const relativePath = (value) => isText(value) && !value.startsWith('/') && !value.includes('\\') && !/^[A-Za-z]:/.test(value) && value.split('/').every((part, index, all) => part !== '..' && part !== '.' && (part !== '' || index === all.length - 1))
const projectPath = (value) => relativePath(value) && !touchesErrors(value).length && !/\s/.test(value)
const within = (roots, file) => roots.some((root) => { const base = root.replace(/\/$/, ''); return file.replace(/\/$/, '') === base || file.startsWith(`${base}/`) })

export function compareVersions(left, right) {
  const parse = (value) => { const [core, pre = ''] = value.split('+')[0].split(/-(.*)/s); return { numbers: core.split('.').map(Number), pre } }
  const [a, b] = [parse(left), parse(right)]
  for (let index = 0; index < 3; index += 1) if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1
  if (a.pre === b.pre) return 0
  if (!a.pre || !b.pre) return a.pre ? -1 : 1
  return a.pre.localeCompare(b.pre, 'en', { numeric: true }) < 0 ? -1 : 1
}
// requires.gusta: `>=x.y.z` only.
export const satisfies = (range, version) => { const floor = String(range).match(/^>=\s*(\S+)$/)?.[1]; return Boolean(floor && SEMVER.test(floor) && compareVersions(version, floor) >= 0) }

// One intake answer in its question's type: { value } or { error }. Text is kept as one line.
export function checkAnswer(question, raw) {
  if (question.type === 'boolean') {
    const value = typeof raw === 'boolean' ? raw : { true: true, yes: true, y: true, false: false, no: false, n: false }[String(raw).trim().toLowerCase()]
    return value === undefined ? { error: 'true|false' } : { value }
  }
  if (!['string', 'number'].includes(typeof raw) || !String(raw).trim()) return { error: question.type === 'choice' ? question.options.join('|') : 'text' }
  const value = String(raw).replace(/\s+/g, ' ').trim()
  if (question.type === 'choice' && !question.options.includes(value)) return { error: question.options.join('|') }
  return { value }
}
// `when: { <intake id>: <value> }` — every pair must equal the answer given so far.
export const applies = (when, answers) => !when || Object.entries(when).every(([id, value]) => answers[id] !== undefined && String(answers[id]) === String(value))

function unknown(value, allowed, where, errors) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push(`${where}: 알 수 없는 키 ${key}`)
}

// Every rule of the manifest alone; file existence and templates are checked by inspectToolkit.
export function validateManifest(manifest) {
  const errors = []
  if (!isObject(manifest)) return ['toolkit.json: JSON 객체가 필요합니다.']
  unknown(manifest, TOP_KEYS, 'toolkit.json', errors)
  if (manifest.schemaVersion !== 1) errors.push('schemaVersion: 1이어야 합니다.')
  if (!KIT_NAME.test(manifest.name ?? '')) errors.push('name: kebab-case 이름이 필요합니다.')
  if (!SEMVER.test(manifest.version ?? '')) errors.push('version: semver(x.y.z)가 필요합니다.')
  for (const key of ['title', 'description']) if (!isText(manifest[key]) || /[\r\n]/.test(manifest[key])) errors.push(`${key}: 한 줄 문자열이 필요합니다.`)
  if (manifest.license !== undefined) {
    if (!isObject(manifest.license)) errors.push('license: 객체가 필요합니다.')
    else {
      unknown(manifest.license, ['spdx', 'terms'], 'license', errors)
      if (manifest.license.spdx !== undefined && !isText(manifest.license.spdx)) errors.push('license.spdx: 문자열이 필요합니다.')
      if (manifest.license.terms !== undefined && !relativePath(manifest.license.terms)) errors.push('license.terms: 패키지 기준 상대 파일 경로가 필요합니다.')
    }
  }
  if (manifest.commerce !== undefined && !isObject(manifest.commerce)) errors.push('commerce: 객체가 필요합니다(내용은 해석하지 않습니다).')
  if (manifest.hooks !== undefined) {
    if (!isObject(manifest.hooks)) errors.push('hooks: 객체가 필요합니다.')
    else {
      unknown(manifest.hooks, ['license-check'], 'hooks', errors)
      if (manifest.hooks['license-check'] !== undefined && !isText(manifest.hooks['license-check'])) errors.push('hooks.license-check: 실행할 명령 문자열이 필요합니다.')
    }
  }
  if (manifest.requires !== undefined) {
    if (!isObject(manifest.requires)) errors.push('requires: 객체가 필요합니다.')
    else {
      unknown(manifest.requires, ['gusta'], 'requires', errors)
      if (manifest.requires.gusta !== undefined && !SEMVER.test(String(manifest.requires.gusta).match(/^>=\s*(\S+)$/)?.[1] ?? '')) errors.push('requires.gusta: >=x.y.z 형식만 지원합니다.')
    }
  }
  const list = (key) => {
    if (manifest[key] === undefined) return []
    if (!Array.isArray(manifest[key])) { errors.push(`${key}: 배열이 필요합니다.`); return [] }
    return manifest[key].map((entry, index) => ({ entry, where: `${key}[${index}]` })).filter(({ entry, where }) => isObject(entry) || (errors.push(`${where}: 객체가 필요합니다.`), false))
  }
  const ids = (items, field, pattern, label) => {
    const seen = new Set()
    for (const { entry, where } of items) {
      if (!pattern.test(entry[field] ?? '')) errors.push(`${where}.${field}: ${label}`)
      else if (seen.has(entry[field])) errors.push(`${where}.${field}: 중복된 ${field} ${entry[field]}`)
      seen.add(entry[field])
    }
    return seen
  }
  const whenErrors = (when, where, questions) => {
    if (when === undefined) return
    if (!isObject(when) || !Object.keys(when).length) { errors.push(`${where}.when: { <intake id>: <value> } 객체가 필요합니다.`); return }
    for (const [id, value] of Object.entries(when)) {
      const question = questions.get(id)
      if (!question) errors.push(`${where}.when: 앞에서 정의하지 않은 intake id ${id}`)
      else if (checkAnswer(question, value).error) errors.push(`${where}.when.${id}: ${question.type} 값이 아닙니다 (${checkAnswer(question, value).error})`)
    }
  }

  const intake = list('intake'), questions = new Map()
  ids(intake, 'id', ITEM_ID, '소문자로 시작하는 id가 필요합니다.')
  for (const { entry, where } of intake) {
    unknown(entry, ['id', 'question', 'type', 'options', 'default', 'required', 'when'], where, errors)
    if (!isText(entry.question)) errors.push(`${where}.question: 질문 문장이 필요합니다.`)
    const typed = ['text', 'choice', 'boolean'].includes(entry.type)
    if (!typed) errors.push(`${where}.type: text|choice|boolean 중 하나입니다.`)
    const options = Array.isArray(entry.options) && entry.options.length && entry.options.every(isText) && new Set(entry.options).size === entry.options.length
    if (entry.type === 'choice' ? !options : entry.options !== undefined) errors.push(`${where}.options: ${entry.type === 'choice' ? '중복 없는 문자열 선택지 배열이 필요합니다.' : 'choice 질문에만 씁니다.'}`)
    if (entry.required !== undefined && typeof entry.required !== 'boolean') errors.push(`${where}.required: true|false`)
    const usable = typed && (entry.type !== 'choice' || options)
    if (usable && entry.default !== undefined && checkAnswer(entry, entry.default).error) errors.push(`${where}.default: ${entry.type} 값이 아닙니다 (${checkAnswer(entry, entry.default).error})`)
    // `when` reads only earlier questions: the interview is one ordered pass.
    whenErrors(entry.when, where, questions)
    if (usable && ITEM_ID.test(entry.id ?? '')) questions.set(entry.id, entry)
  }

  const secrets = list('secrets')
  const secretIds = ids(secrets, 'id', ITEM_ID, '소문자로 시작하는 id가 필요합니다.')
  ids(secrets, 'env', ENV_NAME, '환경변수 이름은 UPPER_SNAKE입니다.')
  for (const { entry, where } of secrets) {
    unknown(entry, ['id', 'env', 'description', 'required', 'when', 'spendCap'], where, errors)
    if (!isText(entry.description)) errors.push(`${where}.description: 무엇에 쓰는 값인지 한 줄이 필요합니다.`)
    if (entry.required !== undefined && typeof entry.required !== 'boolean') errors.push(`${where}.required: true|false`)
    whenErrors(entry.when, where, questions)
    if (entry.spendCap === undefined) continue
    if (!isObject(entry.spendCap)) { errors.push(`${where}.spendCap: { amount, currency, meter } 객체가 필요합니다.`); continue }
    unknown(entry.spendCap, ['amount', 'currency', 'meter'], `${where}.spendCap`, errors)
    if (typeof entry.spendCap.amount !== 'number' || !Number.isFinite(entry.spendCap.amount) || entry.spendCap.amount <= 0) errors.push(`${where}.spendCap.amount: 0보다 큰 수가 필요합니다.`)
    if (!/^[A-Z]{3}$/.test(entry.spendCap.currency ?? '')) errors.push(`${where}.spendCap.currency: 대문자 3자 통화 코드가 필요합니다.`)
    if (!projectPath(entry.spendCap.meter) || !entry.spendCap.meter.endsWith('.json')) errors.push(`${where}.spendCap.meter: 프로젝트 기준 상대 JSON 경로가 필요합니다.`)
  }

  const roots = manifest.touches ?? []
  if (!Array.isArray(roots) || !roots.every(projectPath)) errors.push('touches: 프로젝트 기준 상대 경로 배열이 필요합니다(glob·절대 경로·.. 금지).')
  if (manifest.serial !== undefined && typeof manifest.serial !== 'boolean') errors.push('serial: true|false')

  const tasks = list('tasks')
  if (manifest.tasks === undefined || (Array.isArray(manifest.tasks) && !manifest.tasks.length)) errors.push('tasks: 태스크가 하나 이상 필요합니다.')
  const keys = ids(tasks, 'key', KIT_NAME, 'kebab-case key가 필요합니다.')
  const order = tasks.map(({ entry }) => entry.key)
  for (const [index, { entry, where }] of tasks.entries()) {
    unknown(entry, ['key', 'template', 'dep', 'judgment', 'explore', 'touches'], where, errors)
    if (!relativePath(entry.template) || !entry.template.endsWith('.md')) errors.push(`${where}.template: 패키지 기준 상대 .md 경로가 필요합니다.`)
    if (entry.judgment !== undefined && !['high', 'low'].includes(entry.judgment)) errors.push(`${where}.judgment: high|low`)
    if (entry.explore !== undefined && !EXPLORE.test(entry.explore)) errors.push(`${where}.explore: <N>m|<N>h`)
    if (entry.touches !== undefined) {
      if (!Array.isArray(entry.touches) || !entry.touches.every(projectPath)) errors.push(`${where}.touches: 프로젝트 기준 상대 경로 배열이 필요합니다.`)
      else if (Array.isArray(roots)) for (const file of entry.touches.filter((item) => !within(roots.filter(isText), item))) errors.push(`${where}.touches: ${file}이 kit touches 밖입니다.`)
    }
    if (entry.dep === undefined) continue
    if (!Array.isArray(entry.dep) || !entry.dep.every((key) => typeof key === 'string')) { errors.push(`${where}.dep: key 배열이 필요합니다.`); continue }
    for (const dep of entry.dep) {
      if (dep === entry.key) errors.push(`${where}.dep: 자기 자신에 의존합니다.`)
      else if (!keys.has(dep)) errors.push(`${where}.dep: 알 수 없는 key ${dep}`)
      // serial chains tasks in listed order, so a dep on a later task would wait on itself.
      else if (manifest.serial === true && order.indexOf(dep) > index) errors.push(`${where}.dep: serial이면 앞에 나열한 태스크에만 의존할 수 있습니다 (${dep})`)
    }
  }
  const graph = new Map(tasks.map(({ entry }) => [entry.key, Array.isArray(entry.dep) ? entry.dep.filter((dep) => keys.has(dep)) : []]))
  const state = new Map()
  const visit = (key, trail) => {
    if (state.get(key) === 'done') return
    if (state.get(key) === 'open') { errors.push(`tasks: dep 순환 ${[...trail.slice(trail.indexOf(key)), key].join(' → ')}`); return }
    state.set(key, 'open')
    for (const dep of graph.get(key) ?? []) visit(dep, [...trail, key])
    state.set(key, 'done')
  }
  for (const key of graph.keys()) visit(key, [])

  const files = list('files')
  for (const { entry, where } of files) {
    unknown(entry, ['from', 'to'], where, errors)
    for (const key of ['from', 'to']) if (!relativePath(entry[key])) errors.push(`${where}.${key}: 상대 경로가 필요합니다(절대 경로·.. 금지).`)
  }
  const outputs = list('outputs')
  ids(outputs, 'id', ITEM_ID, '소문자로 시작하는 id가 필요합니다.')
  for (const { entry, where } of outputs) {
    unknown(entry, ['id', 'path', 'kind'], where, errors)
    if (!projectPath(entry.path)) errors.push(`${where}.path: 프로젝트 기준 상대 경로가 필요합니다.`)
    if (!isText(entry.kind) || /[\r\n()]/.test(entry.kind)) errors.push(`${where}.kind: 한 줄 문자열이 필요합니다(괄호 제외).`)
  }
  if (manifest.verify !== undefined) {
    const verify = manifest.verify
    if (!isObject(verify)) errors.push('verify: 객체가 필요합니다.')
    else {
      unknown(verify, ['commands', 'answers', 'sample'], 'verify', errors)
      if (verify.commands !== undefined && (!Array.isArray(verify.commands) || !verify.commands.every((command) => isText(command) && !/[`\r\n]/.test(command)))) errors.push('verify.commands: 백틱·줄바꿈 없는 명령 문자열 배열이 필요합니다.')
      if (verify.sample !== undefined && !relativePath(verify.sample)) errors.push('verify.sample: 패키지 기준 상대 디렉터리 경로가 필요합니다.')
      if (verify.answers !== undefined && !isObject(verify.answers)) errors.push('verify.answers: { <intake id>: <value> } 객체가 필요합니다.')
      else for (const [id, value] of Object.entries(verify.answers ?? {})) {
        if (!questions.has(id)) errors.push(`verify.answers: 알 수 없는 intake id ${id}`)
        else if (checkAnswer(questions.get(id), value).error) errors.push(`verify.answers.${id}: ${questions.get(id).type} 값이 아닙니다 (${checkAnswer(questions.get(id), value).error})`)
      }
    }
  }
  return errors
}

// A template: `# <title>` (no task ID), an optional quote line the installer replaces, then the
// sections of the FORMAT task skeleton. body = from the first section on.
export function parseTemplate(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((line) => line.trim() !== ''), first = lines.findIndex((line) => /^##\s+\S/.test(line))
  const title = start === -1 ? null : lines[start].match(/^# (\S.*?)\s*$/)?.[1] ?? null
  const head = start === -1 ? [] : lines.slice(start + 1, first === -1 ? lines.length : first).filter((line) => line.trim() !== '')
  return { title, head, body: first === -1 ? '' : `${lines.slice(first).join('\n').trimEnd()}\n` }
}

// What a placeholder names, or null when it is not one a kit may use.
function placeholder(name, known) {
  const [scope, ...rest] = name.split('.')
  if (scope === 'kit' && rest.length === 1 && ['name', 'version', 'files'].includes(rest[0])) return { scope, key: rest[0] }
  if (scope === 'intake' && rest.length === 1 && known.intake.has(rest[0])) return { scope, key: rest[0] }
  if (scope === 'task' && rest.length === 1 && known.tasks.has(rest[0])) return { scope, key: rest[0] }
  if (scope === 'secret' && rest.length === 2 && rest[1] === 'env' && known.secrets.has(rest[0])) return { scope, key: rest[0] }
  return null
}
const knownOf = (manifest) => ({ intake: new Set((manifest.intake ?? []).map((entry) => entry.id)), tasks: new Set(manifest.tasks.map((entry) => entry.key)), secrets: new Set((manifest.secrets ?? []).map((entry) => entry.id)) })

export function templateErrors(text, task, manifest) {
  const errors = [], { title, head } = parseTemplate(text), parts = sections(text)
  const names = text.split(/\r?\n/).map((line) => line.match(/^##\s+(.+?)\s*$/)?.[1]).filter(Boolean)
  if (!title) errors.push('첫 줄은 `# <title>`입니다.')
  else if (TASK_ID.test(title.split(/\s+/)[0])) errors.push('템플릿 제목에는 태스크 ID를 쓰지 않습니다(설치할 때 예약한 번호가 붙습니다).')
  if (head.some((line) => !line.startsWith('> '))) errors.push('제목과 첫 섹션 사이에는 인용줄만 둘 수 있습니다(인용줄은 설치기가 다시 씁니다).')
  if (names.join('|') !== TEMPLATE_SECTIONS.join('|')) errors.push(`섹션은 ${TEMPLATE_SECTIONS.map((name) => `## ${name}`).join(' / ')} 순서 그대로입니다 (현재: ${names.map((name) => `## ${name}`).join(' / ') || '없음'}).`)
  const filled = (name) => (parts.get(name) ?? []).map((line) => line.trim()).filter(Boolean)
  if (!filled('goal').length) errors.push('## goal이 비어 있습니다.')
  const acceptance = filled('acceptance')
  if (!acceptance.some((line) => line.startsWith('- [ ] '))) errors.push('## acceptance에 `- [ ]` 항목이 필요합니다.')
  if (acceptance.some((line) => /^- \[[vx]\]/.test(line))) errors.push('## acceptance의 항목은 모두 `- [ ]`로 시작합니다(체크된 항목 금지).')
  if (resultLines(text).length) errors.push('## result는 비워 둡니다(완료한 세션이 채웁니다).')
  if (task.explore && !acceptance.some((line) => EXIT_LINE.test(line))) errors.push('explore 태스크에는 acceptance의 `- [ ] exit: …` 줄이 필요합니다.')
  const known = knownOf(manifest)
  for (const [raw, name] of text.matchAll(PLACEHOLDER)) if (!placeholder(name, known)) errors.push(`풀 수 없는 자리표시자 ${raw}`)
  if (/\{\{|\}\}/.test(text.replace(PLACEHOLDER, ''))) errors.push('닫히지 않은 자리표시자({{ 또는 }})가 있습니다.')
  for (const pattern of SECRET_LITERALS) {
    const found = text.match(pattern)
    if (found) errors.push(`비밀값처럼 보이는 리터럴이 있습니다: ${found[0].slice(0, 6)}… — 값은 템플릿에 쓰지 않고 {{secret.<id>.env}}로 변수 이름만 가리킵니다.`)
  }
  return errors
}

// values: { kit: { name, version, files }, intake: { id: text }, task: { key: T### }, secret: { id: ENV } }.
export function renderText(text, values, manifest) {
  const known = knownOf(manifest)
  return text.replace(PLACEHOLDER, (raw, name) => {
    const found = placeholder(name, known), value = found ? values[found.scope]?.[found.key] : undefined
    if (value === undefined) throw new SkillPackageError('풀 수 없는 자리표시자가 있습니다.', [raw])
    return String(value)
  })
}

const kindOf = (file) => stat(file).then((info) => info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'other', (error) => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error })

// The package as read: { root, manifest, templates: Map key → { title, body }, errors, warnings }.
export async function inspectToolkit(packagePath) {
  if (!isText(packagePath)) throw new SkillPackageError('툴킷 패키지 경로가 필요합니다.')
  const root = path.resolve(packagePath), errors = [], warnings = [], templates = new Map()
  let manifest = null
  try { manifest = JSON.parse(await readFile(path.join(root, MANIFEST), 'utf8')) } catch (error) {
    return { root, manifest: null, templates, warnings, errors: [error.code === 'ENOENT' || error.code === 'ENOTDIR' ? `${MANIFEST}이 없습니다: ${root}` : `${MANIFEST}을 읽을 수 없습니다: ${error.message}`] }
  }
  errors.push(...validateManifest(manifest))
  if (errors.length) return { root, manifest, templates, errors, warnings }
  // Whatever the installer reads is the package's own: a link that leads out of the package would
  // carry a file of this device into the project.
  const home = await realpath(root)
  const outside = async (file) => { const real = await realpath(path.join(root, file)).catch(() => null); return real !== null && real !== home && !real.startsWith(`${home}${path.sep}`) }
  for (const [label, file] of [...manifest.tasks.map((task) => [`tasks ${task.key}`, task.template]), ['license.terms', manifest.license?.terms], ['verify.sample', manifest.verify?.sample], ...(manifest.files ?? []).map((entry, index) => [`files[${index}].from`, entry.from])]) {
    if (file && await outside(file)) errors.push(`${label}: 패키지 밖을 가리키는 링크입니다: ${file}`)
  }
  if (errors.length) return { root, manifest, templates, errors, warnings }
  for (const task of manifest.tasks) {
    const text = await readFile(path.join(root, task.template), 'utf8').catch(() => null)
    if (text === null) { errors.push(`tasks ${task.key}: 템플릿 파일이 없습니다: ${task.template}`); continue }
    const found = templateErrors(text, task, manifest)
    errors.push(...found.map((message) => `${task.template}: ${message}`))
    if (!found.length) templates.set(task.key, parseTemplate(text))
  }
  for (const [label, file, wanted] of [['license.terms', manifest.license?.terms, 'file'], ['verify.sample', manifest.verify?.sample, 'dir'], ...(manifest.files ?? []).map((entry, index) => [`files[${index}].from`, entry.from, null])]) {
    if (!file) continue
    const kind = await kindOf(path.join(root, file))
    if (!kind || kind === 'other' || (wanted && kind !== wanted)) errors.push(`${label}: 패키지에 ${wanted === 'dir' ? '디렉터리가' : '파일이'} 없습니다: ${file}`)
  }
  if (!(manifest.outputs ?? []).length) warnings.push('outputs가 없습니다 — toolkit verify가 산출물 존재를 판정하지 못합니다.')
  if (!manifest.verify?.sample) warnings.push('verify.sample이 없습니다 — toolkit verify에 --sample이 필요합니다.')
  return { root, manifest, templates, errors, warnings }
}

// gusta toolkit lint <path>
export async function lintToolkit(options = {}) {
  const kit = await inspectToolkit(options.path)
  return { schemaVersion: 1, ok: !kit.errors.length, name: kit.manifest?.name ?? null, version: kit.manifest?.version ?? null, tasks: kit.manifest?.tasks?.length ?? 0, errors: kit.errors, warnings: kit.warnings }
}

export async function loadToolkit(packagePath) {
  const kit = await inspectToolkit(packagePath)
  if (kit.errors.length) throw new SkillPackageError('툴킷 패키지가 규칙을 위반합니다 (gusta toolkit lint).', kit.errors)
  return kit
}
