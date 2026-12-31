import { stripVTControlCharacters } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { printJSON } from './cli-json.mjs'

const HELP = `작업 묶음 (Orca 등 외부 도구 없이도 사용 가능)
  work start <name> [--workspace auto|current|new] [--base <ref>] [--branch <branch>] [--path <path>]
    [--task-verify <command>] [--verify <command>] [--group-verify <command>]
    [--tasks <approved task IDs>] [--push <branch>|-] [--remote <name>] [--review risky|all] [--review-path <path> ...] [--review-lines <n>] [--allow-tool <rule> ...]
  work configure --work <name> [start의 검증·push·review·allow-tool 옵션] [--workers <n>] [--reviewers <n>] [--max-pending <n>]
  work claim <T###> --work <name> [--workspace auto|current|new] [--path <path>] [--owner <label>]
  work claim-next --work <name> --owner <label> [--workspace auto|current|new]
  work next --owner <label> [--work <name> | --start] [--wait <seconds>] [--workspace auto|current|new] [--coordinator] [--autopilot]
  work resume --work <name> --owner <label> [--attempt <id>]
  work review-claim --work <name> --owner <label> [--attempt <id>] [--wait <seconds>]
  work review-finish --review <id> --result-file <json-file>
  work review-update --review <id>
  work review-release --review <id> [--reason <text>]
  work doctor
  work run --work <name> [--provider auto|codex|claude|agy | --providers codex,claude | --adapter <json-file>] --verify <command>
    [--task-verify <command>] [--group-verify <command>]
    [--work-mode auto|speed|economy] [--reviewer-provider codex|claude|agy] [--model <id>] [--reviewer-model <id>] [--effort <level>] [--reviewer-effort <level>] [--prefer <tool>[/<model>][@<effort>],..] [--dry-run]
                                    auto(기본): dispatch마다 태스크 run:이 모델 등급과 에포트를, SETTINGS agents 정책 안에서 일의 종류별 점수(scores)가 도구와 계정을 정한다.
                                    종류는 태스크의 kind:(없으면 code)이고 리뷰어는 늘 review. 리뷰어는 워커와 같은 모델 계열(균형 이상)@high로 돈다. --dry-run의 routing이 준비된 태스크별 배정.
                                    --provider/--providers/--reviewer-provider는 그 도구로 고정
                                    --prefer는 조정자의 선호: 지금 돌 수 있는 조합의 점수를 워커 배정에서 올린다. 선호만으로 정해지지는 않고, 멈추거나 거절하지 않는다
                                      사용자가 도구·모델을 지정했으면 --prefer 대신 --provider/--model(함께 쓸 수 없음)
                                    --effort는 워커와 리뷰어 모두에 적용되고 리뷰어만 --reviewer-effort가 이긴다. 둘 다 없으면 SETTINGS agents-efforts의 worker·reviewer
    [--timeout-ms <ms>] [--max-dispatches <n>] [--max-task-runs <n>]
    [--handoff] [--autopilot | --wait-for-decisions] [--decision-wait-ms <ms>] [--limit-wait-ms <ms>] [--checkpoint-ms <ms>] [--permission-mode bypass|acceptEdits] [--detach]
                                    --wait-for-decisions 함께 모드에서 사용자 답변 대기(기본 2시간)
                                    사용량·속도 한도·과부하·로그인 실패는 max-task-runs에 세지 않고 정책의 다음 조합으로 다시 띄운다(차단은
                                    clone 공용 limits.json). 모두 막히면 첫 리셋이 limit-wait-ms(기본 5시간) 안이면 모델 호출 없이 기다리고, 아니면 usage-limit
  work run --work <name> (--status | --stop)   --detach는 분리된 호스트로 시작해 {runId,pid,log}만 반환. --status는 파일만 읽어
                                    호스트 생존·dispatch 로그 경로·종료 결과 요약을, --stop은 호스트에 정상 종료 신호(SIGTERM)를 보낸다
  work runner-recover --work <name>
  work scout --prompt-file <file> [--provider auto|codex|claude|agy | --providers claude,codex] [--model <id>] [--effort <level>] [--difficulty simple|normal|hard] [--prefer <tool>[/<model>][@<effort>],..] [--kind plan|write|code|screen|review|search] [--parallel 3] [--timeout-ms 900000] [--dry-run]
                                    읽기 전용 탐색. --providers는 여러 세션의 제안을 입력 순서로 모은다(동시 실행 최대 8개).
                                    --prefer codex,claude/opus@high는 조정자의 선호: 지금 돌 수 있는 조합의 점수를 올린다. 선호만으로 정해지지는 않는다.
                                    --kind <종류>는 점수를 매길 일의 종류(기본 search). 둘 다 --provider·--providers·--model과 함께 쓸 수 없다
                                    --effort는 그 에포트로만 돈다(받는 모델이 없으면 시작 전 거절). --difficulty와 함께면 계열은 난이도, 에포트는 --effort
                                    실패하거나 빈손인 탐색은 그 조합을 피해 한 번 더 돈다(도구·모델·에포트를 지정했거나 더 나은 조합이 없으면 그대로 실패)
  work status [--work <name>] [--details]     기본은 소유권·현재 태스크 요약; 전체 기록은 --details
  work monitor [--work <name> [--task <T###>]]               태스크·담당·질문·최근 활동 조회
  work board --work <name>
  work brief --attempt <id>
  work history --work <name> [--task <T###>]
  work sync --work <name> [--merge-remote]     --merge-remote는 다른 기기가 발행한 묶음 브랜치를 먼저 합친다(완료된 태스크는 보관본 그대로)
  work publish --work <name> | pull --work <name>
                                    원격 사본(SETTINGS session-push): run이 어떻게 멈추든, 그리고 submit·update --status blocked·release·review-finish·integrate·sync·
                                    finish·runner-recover와 더 할 일이 없는 next가 끝날 때 묶음 브랜치·단위 브랜치·단위 작업 공간의 미커밋 스냅샷(wip/<attempt8>)·
                                    묶음 기록(work-record/<name>)을 올리고 결과의 published로 알린다. publish는 손으로 다시 올린다(push 실패 뒤).
                                    pull은 다른 기기에서 받아 이어 간다: 기획 공간과 진행 중 단위의 worktree·미커밋 변경을 다시 만들고, 양쪽이 진행했으면
                                    단위별로 합친다(브랜치는 fast-forward만, 갈라진 것은 이름을 알리고 바꾸지 않는다)
  work update --attempt <id> [--status doing|blocked] [--reason <text>] [--decision-file <json>] [--note <text>]
  work submit --attempt <id> [--verify <command> ...]
  work integrate --attempt <id> [--verify <command> ...] [--auto-correct]
  work finish --work <name> [--verify <command> ...]
  work release --attempt <id> [--reason <text>]
  work cleanup --attempt <id>                  prune-branches(기본 true)면 합쳐진 단위 브랜치·ignored 산출물·후보 공간까지 삭제
  work recover (--attempt <id> | --work <name>)
  work unlock --lock-id <id>

start 배정 한도: --workers <n> (4), --reviewers <n> (1), --max-pending <n> (8).\n공통: --target <path>, --json. 생성·통합 명령은 로컬 Git을 변경합니다. 통합 단위마다의 발행(--push)은 명시할 때만 하고, 작업 사본은 세션이 멈출 때 올립니다(publish).
auto: 배정 가능한 기존 linked worktree는 연결하고, 기획 공간에서는 새 worktree를 생성합니다.
current: 현재 checkout을 사용합니다. new: 항상 별도 worktree를 만듭니다.
lane: 같은 lane의 태스크는 한 작업 공간에서 순서대로 구현하고 함께 리뷰·통합합니다.
push: 통합 단위는 소유 묶음 브랜치에만 발행합니다. land 반영과 전체 검수는 공동 고정 후보 한 번에 모읍니다.
review: risky(기본)는 위험한 단위만 리뷰하고 나머지는 정책 승인합니다. all은 모든 단위를 리뷰합니다.
explore 태스크와 그 후속은 배정하지 않습니다 — 메인 세션에서 단독으로 진행합니다.
검증 단계: submit=태스크(선택, 변경 영향) · integrate=단위 통합 · finish=묶음 완료. start/configure가 저장한
  --task-verify/--verify/--group-verify를 기본값으로 쓰며, 명령에는 GUSTA_TIER·GUSTA_DIFF_BASE·GUSTA_TASK(S)가 전달됩니다.
next: 세션 루프. 자기 단위 → 수정 요청 → 리뷰 → 다음 단위 순으로 action(implement|review|blocked|wait|complete|stalled)을
  반환하고, 승인된 단위의 통합과 묶음 완료 검증은 백그라운드 CLI로 시작합니다. --start는 활성 묶음이 없으면 새로 만듭니다.
submit/integrate/finish: 지정한 검증 명령을 셸로 실행합니다(--verify-timeout-ms, 기본 submit 15분·integrate/finish 1시간). 이 CLI가 멈추면 검사도 함께 멈춥니다. 워커 변경은 먼저 커밋하세요.
next/review-claim --wait: 배정이 생길 때까지 모델 호출 없이 기다립니다. complete·stalled·timeout이면 반환합니다.
맡김(--autopilot): 기획 결정이 필요한 워커는 결정 요청을 남기고(update --decision-file) 다음 일로 갑니다. 조정자(next --coordinator)가
  decide를 받아 잠정 결정한 뒤 update --status doing --note로 재개하면, 실행기는 기획 브랜치를 합치고 같은 세션을 이어 실행합니다.
  --status 없는 --note는 그 attempt의 다음 워커 배정(수정·재개) 때 같은 방식으로 전달됩니다.
release/recover: 기존 작업자·명령이 종료됐음을 확인한 뒤 실행하세요. TTL 자동 회수는 없습니다.
`

// No output carries log content: a dispatch names its log file. Records written before the runner
// stopped keeping an adapter stderr tail still hold one, so it is dropped here for every action.
const withoutLogs = (key, value) => key === 'dispatch' && value && typeof value === 'object' && Object.hasOwn(value, 'stderr') ? (({ stderr, ...rest }) => rest)(value) : value

const POLICY = ['push', 'remote', 'review', 'review-path', 'review-lines', 'allow-tool']
const LISTS = ['verify', 'task-verify', 'group-verify', 'review-path', 'allow-tool']
const allowed = {
  start: ['workspace', 'base', 'branch', 'path', 'workers', 'reviewers', 'max-pending', 'tasks', 'task-verify', 'verify', 'group-verify', ...POLICY],
  configure: ['work', 'workers', 'reviewers', 'max-pending', 'tasks', 'task-verify', 'verify', 'group-verify', ...POLICY], claim: ['work', 'workspace', 'path', 'owner'],
  'claim-next': ['work', 'owner', 'workspace', 'path'], next: ['work', 'owner', 'workspace', 'path', 'wait', 'workers', 'reviewers', 'max-pending', 'task-verify', 'verify', 'group-verify', ...POLICY], resume: ['work', 'owner', 'attempt'],
  'review-claim': ['work', 'owner', 'attempt', 'wait'], 'review-finish': ['review', 'result-file'],
  'review-update': ['review'], 'review-release': ['review', 'reason'],
  doctor: [], run: ['work', 'adapter', 'verify', 'task-verify', 'group-verify', 'verify-timeout-ms', 'provider', 'providers', 'reviewer-provider', 'model', 'reviewer-model', 'effort', 'reviewer-effort', 'work-mode', 'prefer', 'timeout-ms', 'max-dispatches', 'max-task-runs', 'decision-wait-ms', 'limit-wait-ms', 'checkpoint-ms', 'permission-mode'], 'runner-recover': ['work'],
  scout: ['prompt-file', 'provider', 'providers', 'parallel', 'model', 'effort', 'difficulty', 'prefer', 'kind', 'timeout-ms'],
  history: ['work', 'task'], sync: ['work'], publish: ['work'], pull: ['work'],
  monitor: ['work', 'task'], status: ['work'], board: ['work'], brief: ['attempt'], update: ['attempt', 'status', 'reason', 'decision-file', 'note'],
  submit: ['attempt', 'verify', 'verify-timeout-ms'], integrate: ['attempt', 'verify', 'verify-timeout-ms'], finish: ['work', 'verify', 'verify-timeout-ms'], release: ['attempt', 'reason'],
  cleanup: ['attempt'], recover: ['attempt', 'work'], unlock: ['lock-id'],
}
// The commands that end a session's turn with something new in the group: their result carries the
// remote copy (published). next counts when nothing is left for this session to do without a person
// or another session; a lane step that goes straight on to its next task does not.
const WAITS = ['complete', 'stalled', 'main-session', 'usage-limit', 'needs-login']
const STOPS = {
  submit: (result) => result.status !== 'doing', update: (result) => result.status === 'blocked', release: () => true, 'review-finish': () => true,
  integrate: () => true, sync: () => true, finish: () => true, 'runner-recover': () => true,
  next: (result, options) => WAITS.includes(result.action) || result.reason === 'needs-reviewer' || (!options.autopilot && ['blocked', 'decide'].includes(result.action)),
}
const remote = () => import('./work-remote.mjs')
const copyOf = async (options, result) => (await remote()).publishWork({ targetRoot: options.targetRoot, work: options.work ?? result?.work ?? result?.group, attempt: options.attempt })
// A group this clone lacks may be on the remote, left there by another device.
async function elsewhere(options, id, error) {
  if (!id) return
  const { remoteTwin } = await remote()
  const twin = await remoteTwin(options, id)
  if (twin) error.message += ` 원격 ${twin.remote}에 있습니다: work pull --work ${id}로 받아 이어 가세요.`
}

const groups = () => import('./work-groups.mjs')
const review = () => import('./work-review.mjs')
const actions = {
  status: async options => (await import('./work-status.mjs')).workStatus(options),
  monitor: async options => (await import('./work-monitor.mjs')).workMonitor(options),
  doctor: async options => (await import('./work-providers.mjs')).workDoctor(options),
  scout: async options => (await import('./work-scout.mjs')).workScout(options),
  run: async options => (await import('./work-runner.mjs')).workRun(options),
  'runner-recover': async options => (await import('./work-runner.mjs')).recoverRunner(options),
  next: async options => (await import('./work-wait.mjs')).nextWork(options),
  'review-claim': async options => (await import('./work-wait.mjs')).claimReviewWaiting(options),
  'review-finish': async options => (await review()).finishReview(options),
  'review-update': async options => (await review()).updateReview(options),
  'review-release': async options => (await review()).releaseReview(options),
  resume: async options => (await review()).resumeWork(options),
  publish: async options => (await remote()).workPublish(options),
  pull: async options => (await import('./work-pull.mjs')).pullWork(options),
  start: async options => (await groups()).startWork(options),
  configure: async options => (await groups()).configureWork(options),
  claim: async options => (await groups()).claimWork(options),
  'claim-next': async options => (await groups()).claimNextWork(options),
  board: async options => (await groups()).workBoard(options),
  brief: async options => (await groups()).workBrief(options),
  history: async options => (await groups()).workHistory(options),
  sync: async options => (await groups()).syncWork(options),
  update: async options => (await groups()).updateWork(options),
  submit: async options => (await groups()).submitWork(options),
  integrate: async options => (await groups()).integrateWork(options),
  finish: async options => (await groups()).finishWork(options),
  release: async options => (await groups()).releaseWork(options),
  cleanup: async options => (await groups()).cleanupWork(options),
  recover: async options => (await groups()).recoverWork(options),
  unlock: async options => (await groups()).unlockWork(options),
}

async function dispatch(args) {
  if (!args.length || args.includes('--help') || args.includes('-h')) { process.stdout.write(HELP); return }
  const action = args.shift()
  if (!Object.hasOwn(actions, action)) throw new SkillPackageError(`알 수 없는 work 명령: ${action}`)
  const options = {}
  if (['start', 'claim'].includes(action)) {
    if (!args[0] || args[0].startsWith('-')) throw new SkillPackageError(`${action} 대상이 필요합니다.`)
    options[action === 'start' ? 'name' : 'task'] = args.shift()
  }
  while (args.length) {
    const argument = args.shift()
    if (argument === '--dry-run' && ['run', 'scout'].includes(action)) { options.dryRun = true; continue }
    if (argument === '--details' && action === 'status') { options.details = true; continue }
    if (['--detach', '--status', '--stop'].includes(argument) && action === 'run') { options[argument.slice(2)] = true; continue }
    if (argument === '--start' && action === 'next') { options.start = true; continue }
    if (argument === '--coordinator' && action === 'next') { options.coordinator = true; continue }
    if (argument === '--handoff' && action === 'run') { options.handoff = true; continue }
    if (argument === '--wait-for-decisions' && action === 'run') { options.waitForDecisions = true; continue }
    if (argument === '--autopilot' && ['next', 'run'].includes(action)) { options.autopilot = true; continue }
    if (argument === '--auto-correct' && action === 'integrate') { options.autoCorrect = true; continue }
    if (argument === '--merge-remote' && action === 'sync') { options.mergeRemote = true; continue }
    if (argument === '--json') { options.json = true; continue }
    const equals = argument.indexOf('=')
    const key = argument.slice(2, equals === -1 ? undefined : equals)
    if (!argument.startsWith('--') || !['target', ...allowed[action]].includes(key)) throw new SkillPackageError(`지원하지 않는 옵션: ${argument}`)
    const value = equals === -1 ? args.shift() : argument.slice(equals + 1)
    if (!value || value.startsWith('--')) throw new SkillPackageError(`${argument} 값이 필요합니다.`)
    const field = key === 'target' ? 'targetRoot' : key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
    if (LISTS.includes(key)) (options[field] ??= []).push(value)
    else options[field] = value
  }
  if (options.workMode !== undefined) {
    const { workModeFromSettings } = await import('./agent-policy.mjs')
    workModeFromSettings([], options.workMode)
  }
  if (options.prefer !== undefined || options.kind !== undefined) {
    const { preferencesOf, workKindOf } = await import('./agent-policy.mjs')
    preferencesOf(options)
    workKindOf(options)
  }
  // All Yammy coordinators leave agent and model selection to the same
  // project router. A changed or undecided list must not trigger CLI auto-probing.
  const yammyAccess = process.env.GUSTA_YAMMY_ACCESS
  if (['acceptEdits', 'bypass'].includes(yammyAccess) && ['scout', 'run'].includes(action) && !options.status && !options.stop) {
    const { keepRunSettings, readSettings } = await import('./settings.mjs')
    const { policyFromSettings, policyStamp } = await import('./agent-policy.mjs')
    const { values, settings } = await readSettings(options)
    // The run keeps the agents settings it started with; a change holds from the next one (WEB-44).
    const kept = JSON.parse(process.env.GUSTA_YAMMY_SETTINGS || 'null')
    if (kept) keepRunSettings(kept)
    if (policyStamp(policyFromSettings(kept ?? settings)) !== process.env.GUSTA_YAMMY_AGENTS) {
      throw new SkillPackageError('agents 정책이 실행 중에 바뀌었습니다. 프로젝트 설정의 agents 정책을 확인하고 Yammy를 다시 시작하세요.')
    }
    if (options.adapter || options.providers || options.model || options.reviewerModel || options.effort || options.reviewerEffort ||
        [options.provider, options.reviewerProvider].some(name => name && name !== 'auto')) {
      throw new SkillPackageError('Yammy는 프로젝트 agents 정책과 태스크 run:으로 배정합니다. 도구·모델·어댑터 지정 없이 다시 실행하세요.')
    }
    if (action === 'run' && (yammyAccess === 'acceptEdits' || values['permission-mode'] === 'acceptEdits')) {
      options.permissionMode = 'acceptEdits'
    }
  }
  // A check command runs as its own process group: a stop or hang-up of this CLI ends it too, so a
  // submission or gate never leaves orphaned checks holding the attempt.
  const stop = new AbortController(), signals = ['SIGTERM', 'SIGHUP', 'SIGINT'], abort = () => stop.abort()
  if (['submit', 'integrate', 'finish', 'scout'].includes(action)) { options.signal = stop.signal; for (const name of signals) process.once(name, abort) }
  let result
  try {
    result = await actions[action](options)
    if (STOPS[action]?.(result, options)) result = { ...result, published: await copyOf(options, result) }
  } catch (error) {
    // A step that threw still stopped: what it left is published and the error says where it is.
    if (error.missingWork !== undefined && action !== 'pull') await elsewhere(options, error.missingWork, error)
    else if (['submit', 'integrate', 'sync', 'finish'].includes(action)) {
      const { publishedLine } = await remote()
      const line = publishedLine(await copyOf(options))
      if (Array.isArray(error.details)) error.details.push(line)
    }
    throw error
  } finally { for (const name of signals) process.off(name, abort) }
  if (action === 'monitor' && !options.json) {
    const { monitorText } = await import('./work-monitor.mjs')
    const { readUiLanguage } = await import('./ui-language.mjs')
    const text = stripVTControlCharacters(monitorText(result, await readUiLanguage())).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
    process.stdout.write(text + '\n')
  } else printJSON(result, withoutLogs)
  if (result.ok === false) process.exitCode = 1
}

export async function runWorkCLI(args) {
  const json = args.includes('--json')
  try { await dispatch(args) } catch (error) {
    if (!json) throw error
    printJSON({ schemaVersion: 1, ok: false, error: error.message, details: error.details ?? [] })
    process.exitCode = 1
  }
}
