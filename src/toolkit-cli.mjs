// gusta toolkit <add|update|remove|status|harvest|manifest|lint|verify>: argument parsing, the terminal interview
// and what a person reads. No output ever carries a secret value: results hold names and states only.
import { createInterface } from 'node:readline/promises'
import { toolkitAdd, toolkitUpdate, toolkitRemove, toolkitStatus } from './toolkit.mjs'
import { toolkitHarvest, toolkitLint } from './toolkit-author.mjs'
import { MANIFEST_GUIDE } from './toolkit-manifest.mjs'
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
  toolkit harvest [--match <낱말> ...] [--ref <도메인|결정 ID> ...] [--tasks <T###|T###..T###> ...] [--paths <경로 접두어> ...] [--top <n>]
                                    (제작자) 이 프로젝트에서 고쳐 쓴 흔적을 읽기 전용으로 모은다: 범위의 태스크, 나중 태스크가 goal에서 다시 부른 태스크와
                                    기대는 태스크, 범위의 결정과 그 old→new 변경, 기각·삭제된 결정, 맡김이 정하며 버린 대안(세션 보고서·결정함), 건드린
                                    경로와 없어진 경로를 옮긴 태스크, 이 기기가 다시 돌린 단위. 범위 없이 실행하면 도메인별 요약만 낸다. --match는
                                    제목·goal의 낱말로 태스크를, 본문의 낱말로 결정을 찾는다. 종류가 다른 범위는 모두 만족하는 태스크만 남긴다.
                                    출력은 --top으로 묶은 읽을 목록이고 잘리지 않은 전체(결정 전문 포함)는 --json
  toolkit manifest                  (제작자) toolkit.json의 항목과 템플릿·자리표시자 규칙
  toolkit lint <path> [--source <프로젝트 경로>]
                                    (제작자) toolkit.json 규칙·템플릿·자리표시자·touches·secret 리터럴·채우지 않은 골격 자리 검사. --source를 주면 그
                                    프로젝트의 태스크·결정 ID가 남았는지(오류), 경로·이름이 남았는지(경고)도 본다 — verify.sample 폴더 제외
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
  add: ['answers', 'bind', 'secret'], update: ['answers', 'bind', 'secret'], remove: [], status: [], lint: ['source'],
  harvest: ['match', 'ref', 'tasks', 'paths', 'top'], manifest: [],
  verify: ['sample', 'out', 'adapter', 'max-hours', 'secret'],
}
const flags = { add: ['dry-run'], update: ['dry-run'], remove: ['dry-run', 'purge-secrets'], status: [], harvest: [], manifest: [], lint: [], verify: ['keep'] }
// Options a command takes more than once.
const repeated = ['secret', 'match', 'ref', 'tasks', 'paths']
const actions = { add: toolkitAdd, update: toolkitUpdate, remove: toolkitRemove, status: toolkitStatus, harvest: toolkitHarvest, manifest: async () => ({ schemaVersion: 1, ok: true, guide: MANIFEST_GUIDE }), lint: toolkitLint, verify: toolkitVerify }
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
const short = (value, size) => { const line = plain(value); return line.length > size ? `${line.slice(0, size - 1)}…` : line }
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
  if (result.next) out(`다음: ${result.next}`)
}

// What the author reads first, bounded by --top: the result itself (--json) is the whole record.
const LISTED = 40
export function harvestLines(result) {
  const lines = [], out = (line) => lines.push(line)
  if (!result.scope) {
    out(`끝난 태스크 ${result.done}개 — 도메인별 (태스크 · 나중 태스크가 goal에서 다시 부른 태스크 · 결정 · 바뀐 횟수 ✎ · 기각):`)
    for (const row of result.domains) out(`  ${row.domain}: ${row.tasks} · ${row.named} · ${row.decisions} · ✎${row.modified} · ${row.rejected}`)
    out(`다음: ${result.next}`)
    return lines
  }
  const { scope, top } = result, more = (list) => list.length > top ? [`  … 외 ${list.length - top}개 (--top <n> 또는 --json)`] : []
  const given = [...scope.match, ...scope.ref, ...scope.tasks, ...scope.paths]
  out(`범위: 끝난 태스크 ${scope.count}개 (${scope.first}–${scope.last}${scope.from ? `, ${scope.from}–${scope.to}` : ''})${given.length ? ` · ${given.join(' ')}` : ''}`)
  const byId = new Map(result.tasks.map((task) => [task.id, task])), corrected = new Set(result.corrected), reused = new Set(result.reused)
  // The scope itself is the reading list while it is small enough to read.
  if (scope.count <= LISTED) for (const task of result.tasks) out(`  ${task.id} ${task.done ?? '-'} ${short(plain(task.title), 100)}${corrected.has(task.id) ? ' [고침]' : ''}${reused.has(task.id) ? ' [기댐]' : ''}${task.explore ? ' [explore]' : ''}`)
  else out(`  (태스크가 ${LISTED}개를 넘어 목록을 생략합니다 — 범위를 좁히거나 --json)`)
  if (result.matched.length) {
    out('이 낱말이 있는 결정 (첫 줄이 먼저 말하는 순 · 인용한 끝난 태스크 수) — 그 기능의 결정이면 --ref로 범위를 다시 잡는다:')
    for (const decision of result.matched.slice(0, top)) out(`  ${decision.id}${decision.status === 'rejected' ? ' [x]' : ''} · ${decision.tasks} — ${short(decision.head, 150)}`)
    for (const line of more(result.matched)) out(line)
  }
  const tasks = (ids, goal) => {
    for (const task of ids.slice(0, top).map((id) => byId.get(id))) {
      const seen = [task.commits ? `커밋 ${task.commits}` : null, task.units ? `단위 ${task.units}${task.failed ? ` (실패 ${task.failed})` : ''} ${task.minutes}분` : null].filter(Boolean).join(' · ')
      out(`  ${task.id} ${plain(task.title)}${seen ? ` · ${seen}` : ''}`)
      const namings = task.namedBy.filter((naming) => ['title', 'goal'].includes(naming.where) === goal)
      for (const naming of namings.slice(0, 2)) out(`    ${naming.by}${naming.inScope ? '' : ' (범위 밖)'} ${naming.where}: ${short(naming.text, 190)}`)
      if (namings.length > 2) out(`    … 외 ${namings.length - 2}개 태스크`)
    }
    for (const line of more(ids)) out(line)
  }
  out(result.corrected.length ? '다시 고친 태스크 (나중 태스크가 goal에서 부르거나 이 기기가 다시 돌림; 범위 안에서 부른 것 먼저):' : '나중 태스크가 goal에서 다시 부르거나 이 기기가 다시 돌린 태스크가 없습니다.')
  tasks(result.corrected, true)
  if (result.reused.length) { out('나중 태스크들이 기대는 태스크 (앞 태스크로 올릴 후보; 범위 안에서 부른 것 먼저):'); tasks(result.reused, false) }
  out('이 범위의 결정 (이 범위의 것일수록 먼저 · 범위 태스크/전체 인용 · 범위 동안 바뀐 횟수 ✎):')
  for (const decision of result.decisions.slice(0, top)) {
    out(`  ${decision.id}${decision.status === 'rejected' ? ' [x]' : decision.status === 'decided' ? '' : ` (${decision.status})`} · ${decision.tasks}/${decision.of} · ✎${decision.during}${decision.modified > decision.during ? ` (전체 ${decision.modified})` : ''}${decision.head ? ` — ${short(decision.head, 130)}` : ''}`)
    for (const change of decision.changes.filter((entry) => entry.during).slice(0, 2)) out(`    r${change.rev} ${change.date} ${short(change.summary, 170)}`)
  }
  for (const line of more(result.decisions)) out(line)
  if (result.rejected.length + result.removed.length) out('기각·삭제된 결정 (가 본 길):')
  for (const decision of result.rejected.slice(0, top)) out(`  ${decision.id} [x] ${short(decision.head, 200)}`)
  for (const decision of result.removed.slice(0, top)) out(`  ${decision.id} 삭제 r${decision.rev} ${decision.date} ${short(decision.summary, 170)}`)
  for (const line of more(result.rejected)) out(line)
  // First the lines about this scope's own decisions, and among them those naming the options not taken: paths nobody has to try again.
  const about = new Set(result.decisions.filter((decision) => decision.tasks * 2 >= decision.of).map((decision) => decision.id))
  const rank = (line) => (line.refs.some((ref) => about.has(ref)) ? 2 : 0) + (/\(alt:/.test(line.text) ? 1 : 0)
  const left = [...result.reports, ...result.inbox].sort((a, b) => rank(b) - rank(a))
  if (left.length) out('맡김이 정한 것과 버린 대안·남긴 일 (세션 보고서 spec/reports/·결정함):')
  for (const line of left.slice(0, top)) out(`  ${line.date} ${line.kind} ${line.file ? '' : `${line.refs.join(' ')}: `}${short(line.text, 230)}${line.file ? ` [${line.file.replace('spec/reports/', '')}]` : ''}`)
  for (const line of more(left)) out(line)
  const place = (entry) => `${entry.path} (${entry.tasks}${entry.exists === false ? `, 없음${entry.lastLater.length ? ` → ${entry.lastLater.join(' ')}` : ''}` : ''})`
  if (result.paths.length) out(`건드린 경로 (태스크 수): ${result.paths.slice(0, 8).map(place).join(' · ')}${result.paths.length > 8 ? ` … 외 ${result.paths.length - 8}곳` : ''}`)
  if (result.explore.length) out('explore 태스크 (측정·조사 결과가 acceptance·result에 있음):')
  for (const task of result.explore.slice(0, top)) out(`  ${task.id} ${plain(task.title)} — ${short(task.outcome ?? '', 170)}`)
  if (result.notes.length) out('이 기기의 관찰 메모:')
  for (const note of result.notes.slice(0, top)) out(`  ${note.date} ${short(note.text, 200)}`)
  if (!result.device.observed) out('(이 기기에는 이 범위의 단위 실행 기록·관찰 메모가 없습니다 — 다시 돌린 단위는 문서에 남은 흔적으로만 보입니다.)')
  out(`다음: ${result.next}`)
  return lines
}

const printers = { add: printInstall, update: printInstall, remove: printRemove, status: printStatus, harvest: (result) => { for (const line of harvestLines(result)) out(line) }, manifest: (result) => process.stdout.write(result.guide), lint: printLint }

async function dispatch(args) {
  if (!args.length || args.includes('--help') || args.includes('-h')) { process.stdout.write(HELP); return }
  const action = args.shift()
  if (!Object.hasOwn(actions, action)) throw new SkillPackageError(`알 수 없는 toolkit 명령: ${action}`)
  const options = {}
  if (!['status', 'harvest', 'manifest'].includes(action)) {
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
    if (repeated.includes(key)) (options[key] ??= []).push(value)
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
