// gusta toolkit <add|update|remove|status|lint|verify>: argument parsing, the terminal interview
// and what a person reads. No output ever carries a secret value: results hold names and states only.
import { createInterface } from 'node:readline/promises'
import { toolkitAdd, toolkitUpdate, toolkitRemove, toolkitStatus } from './toolkit.mjs'
import { lintToolkit } from './toolkit-manifest.mjs'
import { toolkitVerify } from './toolkit-verify.mjs'
import { SkillPackageError } from './errors.mjs'

const HELP = `툴킷 (묶어 둔 태스크 템플릿을 프로젝트에 설치해 /gusta-start가 맡아 실행하게 한다)
  toolkit add <path> [--answers <json 파일>] [--bind <ID>-<n>] [--secret <ENV>=<값> ...] [--dry-run]
                                    패키지 검사 → 기획 브랜치 합치기 → intake(터미널이면 질문, 아니면 --answers·--secret) → 태스크 번호 예약 →
                                    태스크·spec/kits/<name>/{KIT,INTAKE}.md 작성 → lint(실패하면 전부 되돌림) → 기획 커밋 1개와 plan-push
  toolkit update <path> [add와 같은 옵션]   같은 이름의 새 버전. 시작하지 않은(todo) 태스크만 다시 쓰고 doing·done·blocked는 그대로 둔다
  toolkit remove <name> [--purge-secrets] [--dry-run]
                                    todo 태스크와 STATE 행 제거, 시작·완료한 태스크는 보존. secret 값은 --purge-secrets일 때만 삭제
  toolkit status                    설치된 툴킷·버전, 태스크별 현재 st, 산출물 유무, secret 유무, 사용액/상한
  toolkit lint <path>               (제작자) toolkit.json 규칙·템플릿·자리표시자·touches·secret 리터럴 검사
  toolkit verify <path> [--sample <project dir>] [--out <dir>] [--adapter <json>] [--max-hours <n>] [--keep] [--secret <ENV>=<값> ...]
                                    (제작자) 표본 프로젝트 사본에 설치하고 맡김 loop로 끝까지 돌려 판정(JSON): 태스크 전부 done·outputs 존재·
                                    verify.commands 종료 코드 0. 원격 없는 임시 저장소에서만 돌고 push하지 않으며 --keep이 없으면 지운다

공통: --target <path>(기본 현재 폴더), --json.
secret 값은 저장소 밖 <config home>/gusta/secrets/<project key>/<name>.env(0600)에만 둔다(config home = $GUSTA_SECRETS_HOME, 없으면
$XDG_CONFIG_HOME 또는 ~/.config). 저장소와 출력에는 환경변수 이름과 provided|missing만 남는다. 셸 기록에 값이 남지 않게 하려면
--secret 대신 그 환경변수를 설정한 채 실행한다. 맡김 loop는 그 값을 단위 세션의 환경변수로만 넘긴다. 단위가 값을 저장소에 쓰면
그 작업을 로컬 ref로 떼어 내고 태스크를 주차하며(아무것도 push·반영하지 않음), spendCap에 닿은 툴킷의 태스크는 시작하지 않는다.
toolkit.json의 files·템플릿은 패키지 안의 파일이어야 한다(패키지 밖을 가리키는 링크는 거절).
판매·결제·라이선스 발급은 gusta가 하지 않는다: toolkit.json의 commerce는 보여 주기만 하고, hooks.license-check 명령이 0이 아닌
종료 코드를 내면 설치를 거절한다.
`

const allowed = {
  add: ['answers', 'bind', 'secret'], update: ['answers', 'bind', 'secret'], remove: [], status: [], lint: [],
  verify: ['sample', 'out', 'adapter', 'max-hours', 'secret'],
}
const flags = { add: ['dry-run'], update: ['dry-run'], remove: ['dry-run', 'purge-secrets'], status: [], lint: [], verify: ['keep'] }
const actions = { add: toolkitAdd, update: toolkitUpdate, remove: toolkitRemove, status: toolkitStatus, lint: lintToolkit, verify: toolkitVerify }
const camel = (key) => key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())

// A value typed at the terminal without echo (a secret): raw mode, nothing written back.
function readHidden(prompt, { stdin = process.stdin, output = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    let value = ''
    const finish = (error) => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); output.write('\n'); error ? reject(error) : resolve(value) }
    const onData = (chunk) => {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n' || char === '\u0004') return finish()
        if (char === '\u0003') return finish(new SkillPackageError('입력을 중단했습니다.'))
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else value += char
      }
    }
    output.write(prompt)
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8'); stdin.on('data', onData)
  })
}

// The interview at a terminal. Questions go to stderr so stdout stays the result.
function terminalAsk() {
  return async (item) => {
    if (item.kind === 'secret') return readHidden(`secret ${item.env} — ${item.description}${item.required ? '' : ' (선택, Enter로 건너뜀)'}: `)
    const hint = [item.type === 'choice' ? item.options.join('|') : item.type === 'boolean' ? 'true|false' : null, item.default !== undefined ? `기본 ${item.default}` : item.required ? '필수' : '선택'].filter(Boolean).join(', ')
    const reader = createInterface({ input: process.stdin, output: process.stderr })
    try { return await reader.question(`${item.question} (${hint}): `) } finally { reader.close() }
  }
}

const out = (line = '') => process.stdout.write(`${line}\n`)
// Text a package supplied, as one terminal line: its control characters are not ours to replay.
const plain = (value) => String(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
const secretLine = (secret) => `  ${secret.env}: ${secret.state ?? (secret.present ? 'provided' : 'missing')}${secret.required ? ' (필수)' : ''}`

function printInstall(result) {
  const { kit } = result
  out(`${result.dryRun ? '계획' : result.action === 'add' ? '설치' : '갱신'}: ${kit.name}@${kit.version}${kit.from ? ` (이전 ${kit.from})` : ''} — ${plain(kit.title)}`)
  if (result.license) out(`라이선스: ${plain([result.license.spdx, result.license.terms].filter(Boolean).join(' · '))}`)
  // commerce is the seller's text: shown as given, never interpreted.
  for (const [key, value] of Object.entries(result.commerce ?? {})) if (['string', 'number', 'boolean'].includes(typeof value)) out(`commerce ${plain(key)}: ${plain(value)}`)
  if (result.licenseCheck) out(`license-check ${result.licenseCheck.result}: ${plain(result.licenseCheck.command)}`)
  out('태스크 (나열 순서):')
  for (const task of result.tasks) out(`  ${task.id ?? '(예약 전)'} ${task.key} [${task.action}]${task.dep?.length ? ` dep:${task.dep.join(' ')}` : ''}${task.run && task.run !== '-' ? ` run:${task.run}` : ''}${task.action === 'keep' ? ` st:${task.st} (v${task.version} 그대로)` : ''}`)
  for (const task of result.dropped ?? []) out(`  ${task.id} ${task.key} [removed]`)
  if (result.secrets.length) { out('secret (값은 저장소 밖에만 저장):'); for (const secret of result.secrets) out(secretLine(secret)) }
  if (result.dryRun) return
  out(`기록: ${result.record} · 답: ${result.intake}${result.payload.files ? ` · 파일 ${result.payload.files}개: ${result.payload.dir}` : ''}`)
  if (result.secretsFile) out(`secret 파일: ${result.secretsFile}`)
  out(result.commit ? `기획 커밋: ${result.commit.slice(0, 12)}${result.nextAction ? ' (기획 브랜치 미반영)' : ''}` : '바뀐 것이 없습니다.')
  if (result.nextAction) out(result.nextAction)
  out(`다음: ${result.next}`)
}

function printRemove(result) {
  out(`${result.dryRun ? '계획' : '제거'}: ${result.kit.name}@${result.kit.version}`)
  for (const task of result.removed) out(`  ${task.id} ${task.key} [removed]`)
  for (const task of result.kept) out(`  ${task.id} ${task.key} [kept] st:${task.st}`)
  out(result.record === 'deleted' ? '설치 기록을 지웠습니다.' : '시작했거나 끝난 태스크가 있어 기록은 removed로 남깁니다.')
  if (result.dryRun) return
  if (result.commit) out(`기획 커밋: ${result.commit.slice(0, 12)}`)
  if (result.nextAction) out(result.nextAction)
  out(result.secrets.purged ? '이 기기의 secret 값을 지웠습니다.' : result.secrets.hint ?? '지울 secret 값이 없습니다.')
}

function printStatus(result) {
  if (!result.kits.length) { out('설치된 툴킷이 없습니다.'); return }
  for (const kit of result.kits) {
    out(`${kit.name}@${kit.version} (${kit.st}) ssot:${kit.ssot}${kit.vendor ? ` vendor:${kit.vendor}` : ''}`)
    for (const task of kit.tasks) out(`  ${task.id} ${task.key} st:${task.st}${task.version !== kit.version ? ` (v${task.version})` : ''}`)
    for (const output of kit.outputs) out(`  output ${output.id}: ${output.path} — ${output.present ? '있음' : '없음'}`)
    for (const secret of kit.secrets) out(`${secretLine(secret)}${secret.cap ? ` · ${secret.spent ?? '?'}/${secret.cap.amount} ${secret.cap.currency}${secret.exceeded ? ' (상한 도달)' : ''}` : ''}`)
  }
}

function printLint(result) {
  for (const warning of result.warnings) out(`경고: ${warning}`)
  if (!result.ok) throw new SkillPackageError('툴킷 패키지가 규칙을 위반합니다.', result.errors)
  out(`통과: ${result.name}@${result.version} — 태스크 ${result.tasks}개`)
}

const printers = { add: printInstall, update: printInstall, remove: printRemove, status: printStatus, lint: printLint }

async function dispatch(args) {
  if (!args.length || args.includes('--help') || args.includes('-h')) { process.stdout.write(HELP); return }
  const action = args.shift()
  if (!Object.hasOwn(actions, action)) throw new SkillPackageError(`알 수 없는 toolkit 명령: ${action}`)
  const options = {}
  if (action !== 'status') {
    if (!args[0] || args[0].startsWith('-')) throw new SkillPackageError(`toolkit ${action} ${action === 'remove' ? '<name>' : '<path>'}이 필요합니다.`)
    options[action === 'remove' ? 'name' : 'path'] = args.shift()
  }
  while (args.length) {
    const argument = args.shift()
    if (argument === '--json') { options.json = true; continue }
    if (argument.startsWith('--') && flags[action].includes(argument.slice(2))) { options[camel(argument.slice(2))] = true; continue }
    const equals = argument.indexOf('=')
    const key = argument.slice(2, equals === -1 ? undefined : equals)
    if (!argument.startsWith('--') || !['target', ...allowed[action]].includes(key)) throw new SkillPackageError(`지원하지 않는 옵션: ${argument.split('=')[0]}`)
    const value = equals === -1 ? args.shift() : argument.slice(equals + 1)
    if (!value || (equals === -1 && value.startsWith('--'))) throw new SkillPackageError(`--${key} 값이 필요합니다.`)
    if (key === 'secret') (options.secret ??= []).push(value)
    else options[key === 'target' ? 'targetRoot' : camel(key)] = value
  }
  const interactive = ['add', 'update'].includes(action) && !options.json && !options.dryRun && process.stdin.isTTY
  const result = await actions[action](options, interactive ? { ask: terminalAsk() } : {})
  if (options.json || action === 'verify') process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  else printers[action](result)
  if (result.ok === false) process.exitCode = 1
}

export async function runToolkitCLI(args) {
  const json = args.includes('--json') || args[0] === 'verify'
  try { await dispatch([...args]) } catch (error) {
    if (!json || !(error instanceof SkillPackageError)) throw error
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ok: false, error: error.message, details: error.details ?? [] }, null, 2)}\n`)
    process.exitCode = 1
  }
}
