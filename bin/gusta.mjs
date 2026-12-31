#!/usr/bin/env node

import { SkillPackageError } from '../src/errors.mjs'
import { printJSON } from '../src/cli-json.mjs'
import { AGENT_CONFIG } from '../src/constants.mjs'
import { COORDINATORS, PROVIDERS, SHARED_CLIENTS } from '../src/providers.mjs'

const installations = { all: Object.keys(AGENT_CONFIG), both: ['claude', 'codex'], claude: ['claude'], codex: ['codex'], shared: ['shared'] }
for (const name of [...Object.keys(SHARED_CLIENTS), ...Object.keys(PROVIDERS).filter((tool) => PROVIDERS[tool].layout === 'shared'), 'cursor']) installations[name] = installations.shared

const HELP_KO = `GUSTA — Gustum usque sere, tuum aperi.
A kit for product engineers who curate: AI makes the options, you choose.

기획·구현은 /gusta, 자율 개선은 /gusta-yammy로 부릅니다 (Codex는 $gusta, $gusta-yammy). agy에서도 /gusta로 시작합니다.

사용법:
  gusta                             터미널 화면 열기 (설정 · 작업 보드 · 대화 시작)
  gusta setup                       전역 설정 시작
  gusta taste [show|init]           제품 가치·취향·최근 선택
  gusta new                         현재 폴더 아래에 새 프로젝트 만들기
  gusta projects [list|register|remove|update] [--json]  기기별 프로젝트 관리
  gusta web                         이 기기의 서버와 화면 주소 보기 (gusta web --help)
  gusta vps                         늘 켜 두고 휴대폰으로 쓰는 서버 만들기 (gusta vps --help)
  gusta outline [--json]            문서 목록과 SSOT 계층
  gusta language [en|ko]            화면 언어 선택
  gusta choices [list|serve|stop]   스케치·쇼케이스·Yammy 후보 비교와 선택
  gusta tui [--target <path>] [--chat]  프로젝트 또는 대화 열기
  gusta chat --stdio                편집기 전용 대화 연결
  gusta config [list|get|set|unset|path] [--global | --target <path>] [--json]
                                    예) gusta config set --global orchestrator codex
  gusta run [--target <path>] [--model <id>] [--dry-run] [-- <요청>]
                                    대화 바로 시작 (${COORDINATORS.join(', ')})
  gusta list
  gusta validate [--allow-empty]
  gusta install [--target <path>] [--project-root] [--agent <name>] [--dry-run] [--force]
  gusta check [--target <path>] [--agent <name>]
  gusta agent-block [--target <path>] [--check] [--remove] [--json]
                                 CLAUDE.md/AGENTS.md의 gusta 관리 블록을 마커 사이에만 적용 (SETTINGS agent-block이 true일 때만 씀)
  gusta agents [--target <path>] [--work-mode auto|speed|economy] [--json]
                                 설치된 AI 도구별 로그인·모델·에포트와 조합별 능력 점수·비용 순서, SETTINGS agents 허용 여부,
                                 gusta를 여는 대화에 맞는 모델 특성(속도·균형·성능)과 권한 모드 (모델 호출 없음)
  gusta agents brief [--json]    일을 맡기기 전에 읽는 요약: agents 정책, 계정별 사용량·리셋 시각, 모델별 강점 (모델 호출 없음)
  gusta agents strengths [--json]  모델별 강점·약점·알맞은 작업과 근거 자료 보기
  gusta agents policy [--set <정책> [--tools <목록>] [--switch <n|->] [--exclude-account <tool>/<label>]] [--global | --target <path>] [--json]
                                 agents 정책과 저장된 해석을 표시하거나 함께 저장. 도구 목록이 아닌 문장은 --tools 필요,
                                 --switch를 빼면 사용량 전환 없음
  gusta agents accounts list | add <tool> <label> | sign-in <tool> [label] | remove <tool> <label> | refresh [--json]
                                 도구별 계정 목록·추가·로그인(label 생략 시 default)·등록 해제(프로필 폴더는 남김).
                                 refresh는 로그인된 모든 계정의 사용량과 리셋 시각을 다시 읽는다.
                                 gusta accounts도 같고, 인자가 없으면 목록
  gusta lint [--target <path>] [--hints]
  gusta outdated [--target <path>]   설치 버전(lock)·실행 버전·npm 최신 버전 (JSON)
  gusta upgrade-context [--target <path>] [--offset <n>] [--limit <n> | --all] [--snapshot <sha256>] [--out <file>]
                                 업데이트 전 전체 문서·지침·설정 inventory (읽기 전용 JSON, 의미 판단은 별도)
                                 --all: 한 번에 전체 · --out: 결과를 파일에 쓰고 요약만 출력
  gusta migrate [--headers] [--target <path>] [--dry-run]
                                 spec/ 구조 변경 이관(STATE cfg push/plan → SETTINGS.md, STATE active·inbox·log → 조정 브랜치 SESSIONS.md),
                                 직전 설치 템플릿 그대로인 FORMAT 줄 교체 뒤 남은 FORMAT 차이(줄별 출처)·미정 설정·lint 보고 (JSON)
  gusta context [--target <path>] [--json]
  gusta board [--target <path>] [--json]
  gusta work <start|claim|status|board|update|submit|integrate|release|cleanup|recover|unlock> ...
  gusta work --help
  gusta vibe <status|sync|plan-sync|plan-push|push|beat|claim|inbox|log|checkpoint|design|preflight|awake|check> ...  (gusta-start·gusta-design-mode 세션 도구, vibe --help)
  gusta toolkit <add|update|remove|status|harvest|manifest|lint|verify> ...
                                 묶어 둔 태스크 템플릿(toolkit.json + 템플릿) 설치·갱신·제거·상태, 제작자용 harvest·manifest·lint·verify (toolkit --help)

옵션:
  --target <path>  설치·검사·조회할 프로젝트 (기본값: 현재 폴더)
  --agent <name>   ${Object.keys(installations).join(', ')} (처음은 all, 이후에는 설치된 도구)
  --dry-run        파일을 바꾸지 않고 설치 계획만 출력
  --force          충돌한 로컬 파일을 패키지 버전으로 교체
  --allow-empty    validate에서 빈 skills/ 폴더 허용
  --hints          lint의 검토 후보를 전부 출력 (기본: 앞 10건)
  --check          agent-block: 쓰지 않고 상태만 보고 (true인데 missing·stale·broken이면 종료 코드 1)
  --remove         agent-block: 블록 제거 (설정과 무관, 블록만 있던 파일은 삭제)
  --json           config/context/board/agent-block/agents의 기계 판독용 JSON 출력 (upgrade-context는 항상 JSON)
  -h, --help       도움말
  -v, --version    버전
`

const HELP_EN = `GUSTA — Gustum usque sere, tuum aperi.
Plan with /gusta, compare improvements with /gusta-yammy. In Codex use $gusta and $gusta-yammy.

  gusta                                   Open your project, chat and manage tasks
  gusta setup                             Set up global preferences
  gusta taste [show|init]                 Product purpose, preferences and recent choices
  gusta new                               Start a project in a new child folder
  gusta projects [list|register|remove|update] [--json]  Manage projects on this machine
  gusta web                               Show this machine's server and its address (gusta web --help)
  gusta vps                               Set up an always-on server for your phone (gusta vps --help)
  gusta outline [--json]                  List documents and the SSOT hierarchy
  gusta language [en|ko]                  Choose English or 한국어
  gusta choices [list|serve|stop]          Compare sketches, prototypes and Yammy improvements
  gusta tui [--target <path>] [--chat]    Open the terminal UI or start chatting
  gusta run [--model <id>] [--dry-run] [-- <request>]
                                          Start a session (${COORDINATORS.join(', ')})
  gusta config [list|get|set|unset|path] [--global | --target <path>] [--json]
  gusta agents [--work-mode auto|speed|economy] [--json]
                                          Check installed tools, available models and the worker mode
  gusta agents brief [--json]             Read before assigning work: agents policy, usage, reset times and model strengths
  gusta agents strengths [--json]         Show each model's strengths, weaknesses, suitable work and sources
  gusta agents policy [--set <text> [--tools <list>] [--switch <n|->] [--exclude-account <tool>/<label>]] [--global] [--json]
                                          Show the agents policy or save it with its interpretation
  gusta agents accounts list | add <tool> <label> | sign-in <tool> [label] | remove <tool> <label> | refresh [--json]
                                          List, add, sign in (default label: default) or unregister tool accounts.
                                          refresh reads every signed-in account's usage and reset time.
                                          gusta accounts is the same and lists without arguments
  gusta board [--json]                    Show tasks and dependencies
  gusta work --help                       Delegate tasks, review and integrate changes
  gusta list | validate [--allow-empty]   List or validate bundled skills
  gusta install [--project-root] [--agent <name>] [--dry-run] [--force]
  gusta check [--agent <name>]            Check installed skills
  gusta agent-block [--check|--remove]    Manage the instructions in CLAUDE.md and AGENTS.md
  gusta lint [--hints]                    Check project documentation
  gusta outdated | upgrade-context | migrate [--headers] [--dry-run]
  gusta context [--json]                  Inspect the workspace
  gusta chat --stdio                      Connect an editor
  gusta vibe --help                       Project and session tools
  gusta toolkit --help                    Manage reusable task templates

  --target <path>                         Project folder (defaults to the current directory)
  --agent <name>                          ${Object.keys(installations).join(', ')}
  -h, --help                              Show help
  -v, --version                           Show version

https://gusta.haeram.me/
`
const HINT_PREVIEW = 10

function takeValue(args, index, option) {
  const argument = args[index]
  if (argument.includes('=')) return { value: argument.slice(argument.indexOf('=') + 1), consumed: 0 }
  const value = args[index + 1]
  if (!value || value.startsWith('-')) throw new SkillPackageError(`${option} 값이 필요합니다.`)
  return { value, consumed: 1 }
}

function parseOptions(args, command) {
  const options = {}

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (command === 'run' && !['-h', '--help', '--json', '--dry-run'].includes(argument) && !/^--(target|model)(=|$)/.test(argument)) {
      throw new SkillPackageError('gusta run [--target <경로>] [--model <id>] [--dry-run [--json]] [-- <요청>]')
    }
    if (argument === '-h' || argument === '--help') options.help = true
    else if (argument === '-v' || argument === '--version') options.version = true
    else if (argument === '--dry-run') options.dryRun = true
    else if (argument === '--project-root' && command === 'install') options.projectRoot = true
    else if (command === 'migrate' && argument === '--headers') options.headers = true
    else if (argument === '--force') options.force = true
    else if (argument === '--allow-empty') options.allowEmpty = true
    else if (argument === '--hints') options.hints = true
    else if (argument === '--json') options.json = true
    else if (command === 'agent-block' && ['--check', '--remove'].includes(argument)) options[argument.slice(2)] = true
    else if (command === 'upgrade-context' && argument === '--all') options.all = true
    else if (command === 'upgrade-context' && /^(--offset|--limit|--snapshot|--out)(=|$)/.test(argument)) {
      const option = argument.split('=')[0]
      const { value, consumed } = takeValue(args, index, option)
      options[option.slice(2)] = value
      index += consumed
    }
    else if (command === 'agents' && /^--work-mode(=|$)/.test(argument)) {
      const { value, consumed } = takeValue(args, index, '--work-mode')
      options.workMode = value
      index += consumed
    }
    else if (command === 'run' && /^--model(=|$)/.test(argument)) {
      const { value, consumed } = takeValue(args, index, '--model')
      options.model = value
      index += consumed
    }
    else if (argument === '--target' || argument.startsWith('--target=')) {
      const { value, consumed } = takeValue(args, index, '--target')
      options.targetRoot = value
      index += consumed
    } else if (argument === '--agent' || argument.startsWith('--agent=')) {
      const { value, consumed } = takeValue(args, index, '--agent')
      if (!Object.hasOwn(installations, value)) throw new SkillPackageError(`--agent는 ${Object.keys(installations).join(', ')} 중 하나여야 합니다: ${value}`)
      options.agents = installations[value]
      index += consumed
    } else {
      throw new SkillPackageError(`알 수 없는 옵션입니다: ${argument}`)
    }
  }

  return options
}

// The managed block of CLAUDE.md/AGENTS.md is checked like an installed file: anything but current fails.
function assertBlock(result) {
  if (result.ok) return
  const broken = result.files.filter((file) => file.status === 'broken')
  if (broken.length) {
    throw new SkillPackageError(
      'gusta 블록을 추측해서 고치지 않습니다. 아무 파일도 바꾸지 않았으니 아래를 직접 정리한 뒤 다시 실행하세요.',
      broken.map((file) => `broken: ${file.path} (${file.reason}${file.lines.length ? `, line ${file.lines.join(', ')}` : ''})`),
    )
  }
  throw new SkillPackageError(
    '에이전트 지침 파일의 gusta 블록이 패키지와 일치하지 않습니다. gusta agent-block으로 갱신하세요.',
    result.files.filter((file) => file.status !== 'current').map((file) => `${file.status}: ${file.path}`),
  )
}

function printCounts(result, t) {
  if (t('en', 'ko') === 'en') {
    const { create, update, remove, unchanged } = result.counts
    console.log(`${result.dryRun ? 'Installation plan' : 'Installed'} · ${create} new · ${update} updated · ${remove} removed · ${unchanged} unchanged`)
    console.log(result.targetRoot, '·', result.agents.join(', '))
    console.log(result.skillNames.join(', '))
    if (!result.dryRun && result.skillNames.includes('gusta')) {
      console.log('Start a new session with /gusta or /gusta-yammy (Codex uses $gusta and $gusta-yammy).')
      if (process.env.npm_command === 'exec') console.log('npm install -g @haeram/gusta@latest')
    }
    return
  }
  const label = result.dryRun ? '설치 계획' : '설치 완료'
  process.stdout.write(
    `${label}: 생성 ${result.counts.create}, 갱신 ${result.counts.update}, 제거 ${result.counts.remove}, 동일 ${result.counts.unchanged}\n`,
  )
  process.stdout.write(`대상: ${result.targetRoot}\n`)
  process.stdout.write(`에이전트: ${result.agents.join(', ')}\n`)
  process.stdout.write(`스킬: ${result.skillNames.join(', ')}\n`)
  // One entry for people: the gusta-* skills are what it routes to.
  if (!result.dryRun && result.skillNames.includes('gusta')) {
    process.stdout.write('시작: 새 세션에서 /gusta <요청> 또는 /gusta-yammy (Codex는 $gusta, $gusta-yammy)\n')
    if (process.env.npm_command === 'exec') process.stdout.write('터미널 명령 설치: npm install -g @haeram/gusta@latest\n')
  }
}

// Commands that commit or start sessions in one repository. The always-on server serves many projects, so it is not one.
const IN_REPOSITORY = [undefined, 'run', 'tui', 'chat', 'vibe', 'work', 'toolkit']

// Where Git has no author in that repository, this process and everything it starts get GUSTA's (ARCH-25).
async function applyIdentity(command, args) {
  const own = args.includes('--') ? args.slice(0, args.indexOf('--')) : args
  if (!IN_REPOSITORY.includes(command) || own.some((arg) => ['-h', '--help', '-v', '--version'].includes(arg))) return
  const at = own.findIndex((arg) => arg === '--target' || arg.startsWith('--target='))
  const folder = at < 0 ? process.cwd() : own[at] === '--target' ? own[at + 1] : own[at].slice('--target='.length)
  const { git } = await import('../src/workspace.mjs')
  // Outside a repository nothing is filled in: it would override the author a project configures for itself.
  if (!folder || !await git(folder, ['rev-parse', '--git-dir']).catch(() => null)) return
  const { identityEnvironment, identityNotice } = await import('../src/git-identity.mjs')
  const filled = await identityEnvironment(folder)
  if (!Object.keys(filled).length) return
  Object.assign(process.env, filled)
  const { readUiLanguage, translator } = await import('../src/ui-language.mjs')
  process.stderr.write(`${identityNotice(filled, translator(await readUiLanguage()))}\n`)
}

// Whether this account may run a project's code, for the commands that need the answer before anything reaches a project:
// `vibe showcase` and `vibe workfolder` (ARCH-18, ARCH-43). Git runs what a project's configuration names, so the answer comes before any Git too.
async function projectCodeCheck([command, step]) {
  if (command !== 'vibe' || !['showcase', 'workfolder'].includes(step)) return undefined
  const refusal = await (await import('../src/host-users.mjs')).projectCodeRefusal()
  if (!refusal) return { refused: null }
  const { readUiLanguage, translator } = await import('../src/ui-language.mjs')
  return { refused: translator(await readUiLanguage())(refusal.en, refusal.ko) }
}

async function main(check) {
  const rawArgs = process.argv.slice(2)
  const command = rawArgs[0] && !rawArgs[0].startsWith('-') ? rawArgs.shift() : undefined
  if (!check?.refused) await applyIdentity(command, rawArgs)
  if (['new', 'setup', 'projects', 'outline'].includes(command)) return (await import('../src/project-cli.mjs')).projectCLI(command, rawArgs)
  // The last word is an alias: the units and sessions of an installed host call it (WEB-57, WEB-59).
  if (['web', 'vps', 'hyper'].includes(command)) return (await import('../src/web-cli.mjs')).webCLI(rawArgs, { word: command })
  if (command === 'language') return (await import('../src/choice-cli.mjs')).languageCLI(rawArgs)
  if (command === 'taste') return (await import('../src/taste-cli.mjs')).tasteCLI(rawArgs)
  if (command === 'choices') return (await import('../src/choice-cli.mjs')).choiceCLI(rawArgs)
  if (command === 'chat') {
    if (rawArgs.length !== 1 || rawArgs[0] !== '--stdio') throw new SkillPackageError('편집기 연결은 gusta chat --stdio, 터미널 대화는 gusta tui --chat을 사용하세요.')
    return (await import('../src/chat-stdio.mjs')).serveChat()
  }
  if (command === 'work') return (await import('../src/work-cli.mjs')).runWorkCLI(rawArgs)
  if (['config', 'settings', 'preference'].includes(command) || (command === 'help' && rawArgs[0] === 'config')) {
    return (await import('../src/config-cli.mjs')).runConfigCLI(command === 'help' ? ['--help'] : rawArgs, command !== 'preference')
  }
  if (command === 'vibe') return (await import('../src/vibe-cli.mjs')).runVibeCLI(rawArgs, { check })
  if (command === 'agents' && rawArgs[0] === 'brief') return (await import('../src/agent-briefing.mjs')).briefingCLI(rawArgs.slice(1))
  if (command === 'agents' && rawArgs[0] === 'strengths') return (await import('../src/agent-strengths-cli.mjs')).strengthsCLI(rawArgs.slice(1))
  if (command === 'agents' && rawArgs[0] === 'policy') return (await import('../src/agent-catalog.mjs')).agentsPolicyCLI(rawArgs.slice(1))
  // `gusta accounts` is the short form of `gusta agents accounts`.
  if (command === 'accounts' || (command === 'agents' && rawArgs[0] === 'accounts')) {
    const args = command === 'accounts' ? rawArgs : rawArgs.slice(1)
    return (await import('../src/web-cli.mjs')).runModule(command === 'accounts' ? 'gusta accounts' : 'gusta agents accounts', { module: './accounts-cli.mjs', run: 'accountsCLI' }, [args])
  }
  if (command === 'toolkit') return (await import('../src/toolkit-cli.mjs')).runToolkitCLI(rawArgs)
  const { readUiLanguage, translator } = await import('../src/ui-language.mjs')
  const t = translator(await readUiLanguage())
  const HELP = t(HELP_EN, HELP_KO)
  const bare = process.argv.length === 2
  if (command === 'tui' || (bare && process.stdin.isTTY && process.stdout.isTTY)) {
    if (rawArgs.includes('--help') || rawArgs.includes('-h')) return process.stdout.write(HELP)
    const chat = rawArgs.indexOf('--chat')
    if (chat >= 0) rawArgs.splice(chat, 1)
    if (rawArgs.length && !(rawArgs.length === 2 && rawArgs[0] === '--target') && !(rawArgs.length === 1 && /^--target=.+/.test(rawArgs[0]))) {
      throw new SkillPackageError('gusta tui [--target <경로>] [--chat]')
    }
    return (await import('../src/tui.mjs')).runTUI({ ...parseOptions(rawArgs, 'tui'), onboard: true, screen: chat >= 0 ? 'chat' : 'home' })
  }
  if (bare || command === 'run') {
    if (bare) await (await import('../src/project-registry.mjs')).registerProject({ optional: true })
    const separator = rawArgs.indexOf('--')
    const args = separator < 0 ? rawArgs : rawArgs.slice(0, separator)
    const request = separator < 0 ? '' : rawArgs.slice(separator + 1).join(' ')
    const options = parseOptions(args, 'run')
    if (options.help) return process.stdout.write(HELP)
    if (options.json && !options.dryRun) {
      throw new SkillPackageError('gusta run [--target <경로>] [--model <id>] [--dry-run [--json]] [-- <요청>]')
    }
    const { terminalSession } = await import('../src/orchestrator.mjs')
    const result = await terminalSession({ ...options, request, bare })
    if (!result) process.stdout.write(HELP)
    else if (result.dryRun) printJSON(result)
    else process.exitCode = result.exitCode
    return
  }
  const options = parseOptions(rawArgs, command)

  if (options.version || command === 'version') {
    const { getPackageInfo } = await import('../src/package-info.mjs')
    const info = await getPackageInfo()
    process.stdout.write(`${info.version}\n`)
    return
  }
  if (options.help || !command || command === 'help') {
    process.stdout.write(HELP)
    return
  }
  if (command === 'migrate' && options.headers) return printJSON(await (await import('../src/document-index.mjs')).migrateHeaders(options))
  if (['migrate', 'outdated'].includes(command)) {
    const { migrateSpec, packageVersions } = await import('../src/migrate.mjs')
    const result = command === 'migrate' ? await migrateSpec(options) : await packageVersions(options)
    printJSON(result)
    if (result.ok === false || (result.lint && !result.lint.ok)) process.exitCode = 1
    return
  }
  if (command === 'upgrade-context') {
    const { upgradeContext, saveUpgradeContext } = await import('../src/upgrade-context.mjs')
    const result = options.out ? await saveUpgradeContext(options) : await upgradeContext(options)
    printJSON(result)
    if (!result.ok) process.exitCode = 1
    return
  }
  if (options.json && !['context', 'board', 'agent-block', 'agents'].includes(command)) {
    throw new SkillPackageError('--json은 context/board/agent-block/agents에서만 지원합니다.')
  }

  if (command === 'agents') {
    const { accountLines, agentCatalog, projectSignInLine, SIGNED_OUT_FOR_PROJECTS } = await import('../src/agent-catalog.mjs')
    const { readSettings } = await import('../src/settings.mjs')
    const { catalogPolicyFromSettings, workModeFromSettings } = await import('../src/agent-policy.mjs')
    const { settings } = await readSettings(options)
    const workMode = workModeFromSettings(settings, options.workMode)
    const result = { ...await agentCatalog(options, catalogPolicyFromSettings(settings)), coordinators: COORDINATORS, workMode }
    if (options.json) printJSON(result)
    else {
      process.stdout.write(`터미널 조정자 선택 (orchestrator): ${result.coordinators.join(', ')}\n`)
      process.stdout.write(`work-mode: ${workMode}\n`)
      process.stdout.write(`SETTINGS agents: ${result.policy.text}\n해석 (${result.policy.source}): ${result.agents.join(',')}\n`)
      if (result.policy.warning) process.stdout.write(`경고: ${result.policy.warning}\n`)
      for (const tool of result.tools) {
        if (tool.status === SIGNED_OUT_FOR_PROJECTS) { process.stdout.write(`${projectSignInLine(tool.tool, t)}\n`); continue }
        const login = tool.loggedIn === null ? '확인 불가' : tool.loggedIn ? '됨' : '안 됨'
        process.stdout.write(`${tool.tool}\t${tool.installed ? tool.version ?? '?' : '설치 안 됨'}\t로그인 ${login}\t모델 ${tool.models.filter((model) => !model.superseded).length}개\t${tool.allowed ? '허용' : '-'}\t사용량 ${tool.usage ? `${tool.usage.percent}%` : '모름'}${tool.error ? `\t${tool.error}` : ''}\n`)
        for (const line of accountLines(tool)) process.stdout.write(`${line}\n`)
      }
      process.stdout.write(`조합 ${result.options.length}개 (허용 ${result.options.filter((option) => option.allowed).length}) — 전체는 --json\n`)
      const FIT = { speed: '속도', balance: '균형', capability: '성능' }
      for (const entry of result.conversation) {
        const models = Object.entries(entry.models).map(([tool, names]) => `${tool} ${names.join('·')}`).join(', ')
        process.stdout.write(`대화 모델 추천 — ${entry.entry}: ${FIT[entry.fit]}${models ? ` (${models})` : ''}. ${entry.why}\n`)
      }
      const modes = Object.entries(result.permission.modes).map(([tool, mode]) => `${tool} ${mode.auto} 또는 ${mode.bypass}`).join(', ')
      process.stdout.write(`대화 권한 추천 — auto 또는 bypass${modes ? ` (${modes})` : ''}. ${result.permission.why}\n`)
      if (result.minContext) process.stdout.write(`허용 도구의 가장 작은 context: ${result.minContext.tokens} (${result.minContext.tool}/${result.minContext.model})${result.contextUnknown.length ? `, 모름: ${result.contextUnknown.join(',')}` : ''}\n`)
    }
    return
  }

  if (command === 'context') {
    const { inspectRuntime } = await import('../src/work-runtime.mjs')
    const { inspectWorkspace } = await import('../src/workspace.mjs')
    const result = await inspectWorkspace(options)
    result.work = await inspectRuntime(result)
    if (options.json) printJSON(result)
    else {
      process.stdout.write(`대상: ${result.targetRoot}\n`)
      if (result.git) {
        const git = result.git
        process.stdout.write(`Checkout: ${git.root}\nBranch: ${git.branch ?? '(detached)'}\nHEAD: ${git.head ?? '(첫 커밋 전)'}\n`)
        process.stdout.write(`Git common dir: ${git.commonDir}\nLinked worktree: ${git.isLinkedWorktree}\n`)
        for (const tree of git.worktrees) process.stdout.write(`  ${JSON.stringify(tree.path)} (${tree.branch ?? (tree.bare ? 'bare' : 'detached')})\n`)
      }
      for (const warning of result.warnings) process.stdout.write(`안내: ${warning}\n`)
      process.stdout.write(`작업 모드: ${result.work.mode}\n`)
    }
    return
  }

  if (command === 'board') {
    const { readTaskBoard } = await import('../src/task-board.mjs')
    const result = await readTaskBoard(options)
    if (options.json) printJSON(result)
    else {
      process.stdout.write(`태스크 보드 (현재 checkout): ${result.root}\n`)
      process.stdout.write('파일 기준 조회입니다. dep 충족은 선점 권한·SSOT 신선도·다른 브랜치의 통합 완료를 보장하지 않습니다.\n')
      for (const task of result.tasks) {
        const dep = task.dependencyReady ? 'dep 충족' : task.waitingOn.length ? `dep 대기: ${task.waitingOn.join(', ')}` : '-'
        process.stdout.write(`${task.id}\t${task.st ?? '?'}\t${dep}\t${task.title}\n`)
      }
      process.stdout.write(`남은 task ${result.tasks.length}개, 완료 파일 ID ${result.doneIds.length}개\n`)
      for (const warning of result.warnings) process.stdout.write(`경고: ${warning}\n`)
      for (const error of result.errors) process.stderr.write(`오류: ${error}\n`)
    }
    if (!result.ok) process.exitCode = 1
    return
  }

  if (command === 'list' || command === 'validate') {
    const { nativeListing } = await import('../src/native.mjs')
    const listing = await nativeListing()
    if (listing !== null) {
      const count = listing.split('\n').length - 1
      process.stdout.write(command === 'list' ? listing : t(`Validated ${count} skills\n`, `스킬 검증 완료: ${count}개\n`))
      return
    }
    const { discoverSkills } = await import('../src/skill-set.mjs')
    const skills = await discoverSkills({ allowEmpty: command === 'list' || options.allowEmpty })
    if (command === 'validate') process.stdout.write(t(`Validated ${skills.length} skills\n`, `스킬 검증 완료: ${skills.length}개\n`))
    else if (skills.length === 0) process.stdout.write(t('No skills registered.\n', '등록된 스킬이 없습니다.\n'))
    else for (const skill of skills) process.stdout.write(`${skill.name}\t${skill.metadata.description}\n`)
    return
  }

  if (command === 'install') {
    const { installSkills } = await import('../src/installer.mjs')
    if (options.projectRoot) options.targetRoot = await (await import('../src/settings.mjs')).settingsRoot(options)
    const result = await installSkills(options)
    if (!result.dryRun) await (await import('../src/project-registry.mjs')).registerProject({ targetRoot: result.targetRoot, exact: true })
    printCounts(result, t)
    return
  }

  if (command === 'check') {
    const { agentBlock } = await import('../src/agent-block.mjs')
    const { readSetting } = await import('../src/settings.mjs')
    const { checkSkills } = await import('../src/installer.mjs')
    const result = await checkSkills(options)
    if (!result.ok) {
      throw new SkillPackageError(
        '설치된 스킬이 패키지와 일치하지 않습니다.',
        result.mismatches.map(({ type, relativePath }) => `${type}: ${relativePath}`),
      )
    }
    if (await readSetting(options, 'agent-block') === true) assertBlock(await agentBlock({ ...options, check: true }))
    process.stdout.write(
      t(`Skills in sync · ${result.skillNames.length} (${result.agents.join(', ')})\n`, `스킬 동기화 상태 정상: ${result.skillNames.length}개 (${result.agents.join(', ')})\n`),
    )
    return
  }

  if (command === 'agent-block') {
    const { agentBlock } = await import('../src/agent-block.mjs')
    const result = await agentBlock(options)
    if (options.json) {
      printJSON(result)
      if (!result.ok) process.exitCode = 1
      return
    }
    assertBlock(result)
    if (result.skipped) process.stdout.write(`건너뜀: SETTINGS ${result.skipped} — true일 때만 씁니다 (/gusta init, vibe settings --set agent-block=true)\n`)
    for (const file of result.files) {
      const label = result.mode === 'check' ? file.status : file.deleted ? '파일 삭제' : !file.changed ? '동일' : result.mode === 'remove' ? '제거' : file.created ? '생성' : file.before === 'stale' ? '갱신' : '추가'
      process.stdout.write(`gusta 블록 ${label}: ${file.path}\n`)
    }
    return
  }

  if (command === 'lint') {
    const { lintSpec } = await import('../src/spec-lint.mjs')
    const result = await lintSpec(options)
    for (const warning of result.warnings) process.stdout.write(`경고: ${warning}\n`)
    // 검토 후보는 구조 위반이 아니라 gusta-doc-review가 판단할 의미 품질 신호다 — 종료 코드에 영향을 주지 않는다.
    const shown = options.hints ? result.reviewHints : result.reviewHints.slice(0, HINT_PREVIEW)
    for (const hint of shown) process.stdout.write(`검토 후보: ${hint}\n`)
    if (result.reviewHints.length > shown.length) {
      process.stdout.write(
        `검토 후보: … 외 ${result.reviewHints.length - shown.length}건 — 전체는 lint --hints, 정리는 gusta-doc-review\n`,
      )
    }
    if (!result.ok) throw new SkillPackageError('spec/ 문서가 FORMAT 불변식을 위반합니다.', result.errors)
    const notes = [
      result.warnings.length > 0 ? `경고 ${result.warnings.length}건` : null,
      result.reviewHints.length > 0 ? `검토 후보 ${result.reviewHints.length}건` : null,
    ].filter(Boolean)
    const note = notes.length > 0 ? ` (${notes.join(', ')})` : ''
    process.stdout.write(`spec 정합성 정상: ssot ${result.counts.ssot}개, 남은 task ${result.counts.tasks}개, 완료 ${result.counts.done}개${note}\n`)
    return
  }

  throw new SkillPackageError(`알 수 없는 명령입니다: ${command}`)
}

async function start() {
  // The planning agent of a Yammy run stands in for the owner and only reads (ARCH-51): no command runs for its session,
  // before anything is read or written. The adapter sets the mark (providerEnvironment).
  if (process.env.GUSTA_ROLE === 'planner') throw new SkillPackageError('The planning agent of a Yammy run runs no gusta command. Read files and Git instead, and say what you need in your message.')
  // Before the maintenance, which runs Git in the registered projects.
  const check = await projectCodeCheck(process.argv.slice(2))
  // npm --ignore-scripts and manually replaced global installs catch up here.
  if (!check?.refused && !process.argv.some(arg => ['-h', '--help', '--dry-run'].includes(arg)) && import.meta.url.includes('/node_modules/@haeram/gusta/')) {
    const { isGlobalCLI } = await import('../src/cli-update.mjs')
    if (await isGlobalCLI()) {
      try { await (await import('../src/project-updates.mjs')).maintainProjects() }
      catch (error) { console.error('gusta projects update: ' + error.message) }
    }
  }
  return main(check)
}

start().catch(async (error) => {
  if (error instanceof SkillPackageError) {
    process.stderr.write(`오류: ${error.message}\n`)
    for (const detail of error.details) process.stderr.write(`  - ${detail}\n`)
  } else {
    process.stderr.write(`${error.stack ?? error.message}\n`)
  }
  const { sandboxHint } = await import('../src/agent-catalog.mjs')
  const hint = sandboxHint(error)
  if (hint) process.stderr.write(`${hint}\n`)
  process.exitCode = 1
})
