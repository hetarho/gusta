import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { isIP } from 'node:net'
import { randomUUID } from 'node:crypto'
import { inspectWorkspace, git } from './workspace.mjs'
import { sections, isBranch, EFFORTS } from './spec-format.mjs'
import { AGENT_TOOLS, COORDINATORS, YAMMY_LEVELS } from './providers.mjs'
import { DEFAULT_AGENTS_POLICY, WORK_MODES, EFFORT_ROLES, MAX_POLICY_LENGTH, acceptsPolicy, agentList, parseEfforts, parseModels, parseRoute, policyValue } from './agent-policy.mjs'
import { SkillPackageError } from './errors.mjs'

// spec/SETTINGS.md holds package behavior the owner chose: one `- key: value  # note` line per key.
// Missing project keys inherit the user setting before the package default.
// `?` marks a choice nobody made yet: gusta-init asks for it before work starts.
const oneOf = (...values) => ({ values: values.join('|'), accepts: (value) => values.includes(value) })
const branchOr = (...special) => ({ values: `${special.join('|')}|<branch>`, accepts: (value) => special.includes(value) || (isBranch(value) && !['true', 'false'].includes(value)) })
export { AGENT_TOOLS, YAMMY_LEVELS, agentList }

// Bare host names and IP literals only: no scheme, port, path, wildcard or all-interfaces address.
const isHostName = value => typeof value === 'string' && value.length <= 253 && !/(^|\.)\d+$/.test(value) &&
  value.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))
const isHost = value => isIP(value) ? !value.includes('%') && !/^[0:.]+$/.test(value) : isHostName(value)
const integer = (min, max) => ({ values: `integer ${min}-${max}`, accepts: value => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max })

// The interval of Yammy (ARCH-50). `why` names the case of a refused value in English and Korean.
const UNIT_MS = { h: 3600000, d: 86400000 }
function intervalRefusal(value) {
  if (value === 'off') return null
  const [, number, unit] = String(value).match(/^(\d+(?:[.,]\d+)?)([a-z]*)$/i) ?? []
  if (!number) return ['Write off, or a whole number followed by h or d.', 'off 또는 h나 d를 붙인 정수를 적으세요.']
  if (!Object.hasOwn(UNIT_MS, unit)) return ['The unit is h (hours) or d (days) only.', '단위는 h(시간)나 d(일)만 씁니다.']
  if (!/^\d+$/.test(number)) return ['Only whole numbers are taken.', '정수만 받습니다.']
  if (number.startsWith('0')) return ['The number is one or more and does not start with 0.', '1 이상이며 0으로 시작하지 않아야 합니다.']
  if (!Number.isSafeInteger(Number(number) * UNIT_MS[unit])) return ['The interval is too long.', '간격이 너무 깁니다.']
  return null
}
// The interval in milliseconds, null for off alone: a refused value throws.
export function yammyIntervalMs(value) {
  const why = intervalRefusal(value)
  if (why) throw new SkillPackageError(`yammy-interval: ${value} — ${why[0]}`)
  return value === 'off' ? null : Number(value.slice(0, -1)) * UNIT_MS[value.at(-1)]
}

// `about`, in English and Korean, says to the owner what a value is and what changing it does: at most three lines each,
// shown by `vibe settings` and the screens (WEB-44). `note` is the line of the settings file.
// `group` is the purpose a settings screen lists a key under, one of CONTRACT.settingGroups. `server` keys hold for the whole
// machine, never for one project. `confirm`, in English and Korean, says what a change allows or publishes: a screen saves
// such a key only after the owner's yes (WEB-44). `quiet` is the one value in effect after a change that needs no yes.
// `refusal` says why `accepts` refuses a value, in English and Korean.
// `stored` is the former key of a renamed setting and the one key a settings file holds for it: a version before the
// rename reads, removes and keeps from a project session no other (ARCH-42).
export const SETTINGS = {
  'prune-branches': { group: 'branches', default: true, ...oneOf(true, false),
    note: 'true = when work ends, delete the branches, worktrees and wip refs the CLI created once their work is merged, and sketch/* reference branches once only done tasks cite them; false = keep them',
    about: ['On: once work is merged, the branches and worktrees GUSTA made for it are deleted.\nOff: they are kept.',
      '켜면 작업이 합쳐진 뒤 GUSTA가 만든 브랜치와 작업 폴더를 지웁니다.\n끄면 그대로 남습니다.'] },
  land: { group: 'landing', default: '?', required: true, ...branchOr('?', 'current'),
    confirm: ['Finished work is merged into this branch, and is published there while push is on.',
      '끝난 작업이 이 브랜치에 합쳐지고, push가 켜져 있으면 원격의 이 브랜치에 공개됩니다.'],
    note: 'branch finished work lands on (gusta-start session end, gusta-self-improve-remote, work groups); current = stay on the branch the work was done on',
    about: ['The branch finished work goes into. current leaves it on the branch it was done on.\n? is undecided: GUSTA asks before work starts.',
      '끝난 작업을 넣는 브랜치입니다. current면 작업한 브랜치에 그대로 둡니다.\n?는 미정이며, 작업을 시작하기 전에 묻습니다.'] },
  integration: { group: 'landing', default: 'auto', ...branchOr('auto'),
    note: 'branch every session starts from and merges finished work into; auto = <land>-next; none while land names no branch',
    about: ['The branch every session starts from and collects finished work on before landing.\nauto uses <land>-next. A branch name uses that branch. None while land names no branch.',
      '모든 세션이 시작하고, 반영 전에 끝난 작업을 모으는 브랜치입니다.\nauto는 <land>-next, 이름을 쓰면 그 브랜치입니다. land에 브랜치가 없으면 쓰지 않습니다.'] },
  'land-via': { group: 'landing', default: 'merge', ...oneOf('merge', 'pr'),
    confirm: ['merge puts finished work into the land branch without a pull request. pr publishes the work branch and opens a pull request.',
      'merge는 끝난 작업을 PR 없이 land 브랜치에 넣습니다. pr은 작업 브랜치를 원격에 공개하고 PR을 엽니다.'],
    note: 'merge = merge into land (on the remote when push is true); pr = push the work branch and open a PR into land',
    about: ['merge: finished work goes into the land branch without a pull request.\npr: the work branch is published and a pull request is opened.',
      'merge는 끝난 작업을 PR 없이 land 브랜치에 넣습니다.\npr은 작업 브랜치를 원격에 공개하고 PR을 엽니다.'] },
  push: { group: 'landing', default: false, ...oneOf(true, false),
    confirm: ['When this is on, finished work is published to the land branch of the remote without asking, and its CI runs.',
      '켜면 끝난 작업이 묻지 않고 원격의 land 브랜치에 공개되고 CI가 돕니다.'],
    note: 'true = push land to the remote once at session end or loop stop (every push runs remote CI)',
    about: ['On: finished work is published to the remote land branch without asking, and CI runs.\nOff: finished work is not published to the remote land branch.',
      '켜면 끝난 작업이 묻지 않고 원격의 land 브랜치에 공개되고 CI가 돕니다.\n끄면 끝난 작업을 원격의 land 브랜치에 올리지 않습니다.'] },
  'session-push': { group: 'landing', default: true, ...oneOf(true, false),
    confirm: ['When this is on, work that has not landed is published to a work branch of the remote.',
      '켜면 아직 반영하지 않은 작업도 원격의 작업 브랜치에 공개됩니다.'],
    note: 'keep finished work on a remote work branch even when push is false. Disable for local-only code. Remote landing and PRs still publish their inputs',
    about: ['On: work that has not landed is also kept on a remote work branch (needs coord-push).\nOff: it stays on this machine, unless push or a pull request publishes it.',
      '켜면 아직 반영하지 않은 작업도 원격 작업 브랜치에 올립니다(coord-push 필요).\n끄면 이 기기에만 남습니다. push나 PR로 공개할 때는 올라갑니다.'] },
  deploy: { group: 'landing', default: '-', ...branchOr('-'),
    confirm: ['The deploy command publishes landed work to this branch, which can release it.',
      '배포 명령이 반영된 작업을 이 브랜치에 공개하며, 그대로 출시될 수 있습니다.'],
    note: "branch the deploy command (vibe deploy, '배포해줘') fast-forwards to land; - = land is the release branch",
    about: ['The branch the deploy command publishes landed work to, which can release it.\n- means there is no separate one: the land branch is the release branch.',
      '배포 명령이 반영된 작업을 공개하는 브랜치입니다. 그대로 출시될 수 있습니다.\n-면 따로 두지 않고 land 브랜치가 출시 브랜치입니다.'] },
  plan: { group: 'branches', default: '?', ...branchOr('?', '-'),
    note: 'planning branch where task IDs and SSOT revs are numbered (vibe plan-sync/plan-push); ? = land when it names a branch, else the repository default branch; - = this checkout only',
    about: ['The branch where plans are kept and task and decision numbers are given out.\n? follows land, or the default branch if land names none. - keeps them in this folder.',
      '기획을 두고 태스크·결정 번호를 매기는 브랜치입니다.\n?면 land(브랜치가 없으면 기본 브랜치)를 따르고, -면 이 작업 폴더에서만 씁니다.'] },
  version: { group: 'landing', default: '?', required: true, ...oneOf('?', 'off', 'auto'),
    note: 'auto = when vibe push or vibe deploy moves the release branch (deploy, else land) it adds a commit raising the root package.json version: minor when a SSOT decision is new, else patch; a version a person changed stands (the only way to a major); never with land-via pr; off = the CLI never touches the version',
    about: ['auto: a push or deploy of the release branch raises package.json version (not with pr).\nA new decision raises minor, otherwise patch. off: GUSTA never changes the version.\n? is undecided: GUSTA asks before work starts.',
      'auto는 출시 브랜치를 올릴 때 package.json 버전을 올립니다(pr 방식은 제외).\n새 결정이 있으면 minor, 아니면 patch입니다. off면 버전을 건드리지 않습니다.\n?는 미정이며, 작업을 시작하기 전에 묻습니다.'] },
  'permission-mode': { group: 'sessions', default: 'bypass', ...oneOf('bypass', 'acceptEdits'),
    confirm: ['bypass lets sessions run any command and use the network without asking. acceptEdits lets them edit files and use the allowed tools without asking.',
      'bypass는 세션이 묻지 않고 모든 명령과 네트워크를 쓰게 합니다. acceptEdits는 파일 수정과 허용된 도구를 묻지 않고 쓰게 합니다.'],
    note: 'headless sessions the CLI starts to write code (vibe loop units, work run workers, gusta-sketch prototype variants, preflight probe): bypass = no permission prompts or sandbox, network allowed; acceptEdits = edits plus the allow-tool list only, Codex in its workspace-write sandbox (no network)',
    about: ['bypass: coding sessions run any command and use the network without asking.\nacceptEdits: they edit files and use only the allowed tools without asking.',
      'bypass는 코드를 쓰는 세션이 묻지 않고 모든 명령과 네트워크를 씁니다.\nacceptEdits는 파일 수정과 허용된 도구만 묻지 않고 씁니다.'] },
  'headless-mcp': { group: 'sessions', default: 'isolate', ...oneOf('isolate', 'inherit'),
    note: "MCP servers of the headless Claude sessions the CLI starts: isolate = none (no user, account or project .mcp.json servers); inherit = whatever the user's Claude setup loads, for projects whose headless sessions need MCP",
    about: ['isolate: background Claude sessions start without any MCP server.\ninherit: they load the MCP servers of your Claude setup.',
      'isolate면 뒤에서 도는 Claude 세션이 MCP 서버 없이 시작합니다.\ninherit면 사용 중인 Claude 설정의 MCP 서버를 그대로 불러옵니다.'] },
  'ab-mode': { group: 'sessions', default: 'balanced', ...oneOf('speed', 'balanced', 'tokens'),
    note: 'prototype comparisons. speed starts independent variants together, balanced also shares selected code excerpts, tokens can wait for a shared file from another variant',
    about: ['How prototype options are built. speed: all start at once, each on its own.\nbalanced: they start together and share code excerpts.\ntokens: an option that reuses a new file of another waits for it.',
      '비교할 시안을 만드는 방식입니다. speed는 각 안을 따로 동시에 시작합니다.\nbalanced는 공통 코드 일부를 나눠 갖고 함께 시작합니다.\ntokens는 다른 안의 새 파일을 다시 쓰는 안만 기다렸다가 시작합니다.'] },
  'usage-measurement': { group: 'sessions', default: false, ...oneOf(true, false),
    note: 'true = collect provider-reported CLI adapter usage and enable scoped native Claude start/report hooks; false = no measurement collection (preflight probes and unsupported hosts remain outside scope)',
    about: ['On: the usage that agent tools report for GUSTA sessions is collected.\nOff: no usage is collected.',
      '켜면 GUSTA 세션에서 도구가 알려 주는 사용량을 모읍니다.\n끄면 사용량을 모으지 않습니다.'] },
  observe: { group: 'sessions', default: false, ...oneOf(true, false),
    note: 'true = sessions note what looks slow, costly or confusing (vibe observe add) and the CLI records time and tokens of each loop unit and work session it runs, locally; gusta-self-improve and gusta-improve start from vibe observe show; false = nothing is noted',
    about: ['On: slow or confusing spots, time and tokens are noted on this machine for later fixes.\nOff: nothing is noted.',
      '켜면 느리거나 헷갈린 곳, 걸린 시간과 토큰을 이 기기에 적어 개선에 씁니다.\n끄면 아무것도 적지 않습니다.'] },
  'agent-block': { group: 'sessions', default: '?', required: true, ...oneOf('?', true, false),
    note: "true = gusta keeps its managed block (between the gusta:begin/gusta:end comments) in this project's CLAUDE.md/AGENTS.md — run gusta agent-block after setting it; false = it never writes those files (gusta agent-block --remove deletes an existing block)",
    about: ['On: gusta agent-block keeps a GUSTA section in CLAUDE.md and AGENTS.md.\nOff: GUSTA never writes those files. ? is undecided: GUSTA asks before work starts.',
      '켜면 gusta agent-block이 CLAUDE.md·AGENTS.md에 GUSTA 안내를 넣고 관리합니다.\n끄면 그 파일을 쓰지 않습니다. ?는 미정이며, 작업을 시작하기 전에 묻습니다.'] },
  'auto-call': { group: 'sessions', default: true, ...oneOf(true, false),
    note: 'with agent-block true: true = the managed block tells a conversation to invoke the gusta skill first for a request that changes the project, never for a question; false = GUSTA skills are opt-in, used only when the message names gusta (/gusta) — run gusta agent-block after changing it',
    about: ['On: a request to change the project starts GUSTA by itself. Questions do not.\nOff: GUSTA runs only when you name it. Needs agent-block; then run gusta agent-block.',
      '켜면 프로젝트를 바꾸는 요청에 GUSTA가 알아서 시작하고, 질문에는 나서지 않습니다.\n끄면 gusta를 부를 때만 씁니다. agent-block이 켜져야 하며, 바꾼 뒤 gusta agent-block을 실행하세요.'] },
  coord: { group: 'branches', default: 'gusta', values: '<branch>', accepts: (value) => isBranch(value),
    note: 'coordination branch: an orphan branch holding SESSIONS.md alone (running sessions and their claims, inbox, log, finished tasks not landed yet); the CLI reads and writes it with Git plumbing — never check it out, merge it or use it for code',
    about: ['The separate branch that records running sessions, the inbox and the log. No code.',
      '실행 중인 세션, 결정함, 기록을 담는 전용 브랜치입니다. 코드는 담지 않습니다.'] },
  'coord-push': { group: 'branches', default: true, ...oneOf(true, false),
    confirm: ['When this is on, the coordination record (running sessions, claims, inbox, log) is published to the remote. While session-push is on too, so is work that has not landed.',
      '켜면 조정 기록(실행 중인 세션·선점·결정함·기록)이 원격에 공개됩니다. session-push도 켜져 있으면 아직 반영하지 않은 작업도 공개됩니다.'],
    note: 'true = with a remote, push the coordination branch at every event (claim, release, inbox, task done, landed, checkpoint, session start and end) so other machines see work that is not pushed yet; false = this clone only, the remote is neither fetched nor pushed',
    about: ['On: the session record is published to the remote, so other machines see it.\nWith session-push on, work that has not landed is published too.\nOff: the record stays in this copy and is not fetched or pushed.',
      '켜면 조정 기록이 원격에 공개되어 다른 기기에서도 보입니다.\nsession-push도 켜져 있으면 아직 반영하지 않은 작업도 공개됩니다.\n끄면 기록이 이 복제본에만 남고 원격에서 가져오지도 않습니다.'] },
  'yammy-hours': { group: 'yammy', default: '2', values: 'positive hours', accepts: (value) => /^\d+(?:\.\d+)?$/.test(value) && Number(value) * 3600000 >= 1 && Number(value) * 3600000 < 8e15,
    note: 'time limit of one Yammy run in hours, from its start. An explicit duration overrides this run only',
    about: ['Hours one Yammy run may take. A duration you give for a run wins.',
      'Yammy 한 번에 쓸 시간입니다. 실행할 때 시간을 말하면 그 값을 씁니다.'] },
  'yammy-level': { group: 'yammy', default: 'product', ...oneOf(...YAMMY_LEVELS),
    note: 'what a Yammy run may look for, cumulative: performance only, code quality, visual design, user flows, or product planning. An explicit scope overrides this run only. The owner adopts every result',
    about: ['How far Yammy looks for improvements. Each step adds to the one before.\nFrom performance (speed only) to product (also product planning).\nNothing is adopted without you.',
      'Yammy가 개선점을 찾는 범위입니다. 뒤 단계는 앞 단계를 포함합니다.\nperformance는 성능만, 가장 넓은 product는 제품 기획까지 봅니다.\n채택은 언제나 직접 합니다.'] },
  'yammy-interval': { group: 'yammy', default: 'off', values: 'off|<whole number>h|<whole number>d', refusal: intervalRefusal, accepts: (value) => !intervalRefusal(value), quiet: 'off',
    confirm: ['Runs start by themselves at this interval. Each uses provider quota for up to the time in yammy-hours. off ends them.',
      '이 간격마다 실행이 저절로 시작합니다. 실행마다 yammy-hours의 시간까지 도구 사용량을 씁니다. off면 더 시작하지 않습니다.'],
    note: 'how often a Yammy run starts by itself: off, or a whole number of hours (6h) or days (3d). Each run uses provider quota for up to yammy-hours; off ends them',
    about: ['Runs start by themselves at this interval, such as 6h or 3d.\nEach uses provider quota for up to the time in yammy-hours.\noff: no run starts by itself.',
      '이 간격(6h, 3d 등)마다 실행이 저절로 시작합니다.\n실행마다 yammy-hours의 시간까지 도구 사용량을 씁니다.\noff면 저절로 시작하지 않습니다.'] },
  agents: { group: 'agents', default: DEFAULT_AGENTS_POLICY, values: `<one-line policy, 1-${MAX_POLICY_LENGTH} characters without "  #", or ${AGENT_TOOLS.join(',')} in order>`, accepts: acceptsPolicy,
    note: 'natural-language policy for the tools and models of every session gusta starts, saved with its interpretation by gusta agents policy; a comma list means only those tools, in that order',
    about: ['Which tools and models GUSTA uses for its sessions, in your own words.\nA comma list such as claude,codex uses only those tools, in that order.',
      'GUSTA가 세션에 어떤 도구와 모델을 쓸지 말로 적은 방침입니다.\nclaude,codex처럼 쉼표로 적으면 그 도구만 그 순서로 씁니다.'] },
  'agents-route': { group: 'agents', default: '-', values: '-|<tools> switch:<1-100 or -> text:<digest>', accepts: (value) => value === '-' || parseRoute(value) !== null,
    note: 'interpretation of agents, written by the CLI (gusta agents policy --set); it routes only while its digest matches agents',
    about: ['How GUSTA read your agents policy. It writes this itself; change agents instead.\nIt is used only while it matches the current policy.',
      'agents 방침을 GUSTA가 해석한 결과입니다. 직접 고치지 말고 agents를 바꾸세요.\n지금 방침과 맞을 때만 쓰입니다.'] },
  'agents-models': { group: 'agents', default: '-', values: '-|<tool>:<model, difficulty or own>[,...]', accepts: (value) => parseModels(value) !== null,
    note: 'what each tool runs in delegated sessions (loop units, work workers and reviewers, scouts, variants): <tool>:difficulty = the task run: or the difficulty of the work (the default, also for - and a tool not named), <tool>:own = the own setting of the tool (a session takes the model and the effort of a preference or of its task run: on the tool these name, and none otherwise), <tool>:<model> = that model in place of the one of a task run:; an explicit --model or --effort wins',
    about: ["The model per tool for delegated work. - or <tool>:difficulty follows the difficulty.\n<tool>:own keeps the tool's own setting. <tool>:<model> always uses that model.",
      '맡긴 작업에 도구별로 쓸 모델입니다. -나 <도구>:difficulty는 난이도를 따릅니다.\n<도구>:own은 도구의 자체 설정을, <도구>:<모델>은 항상 그 모델을 씁니다.'] },
  'agents-efforts': { group: 'agents', default: '-', values: `-|<role>:<effort>[,<role>:<effort>] (roles ${EFFORT_ROLES.join(', ')}; efforts ${EFFORTS.join(', ')})`, accepts: (value) => parseEfforts(value) !== null,
    note: 'effort of the sessions gusta starts, per role: worker = a loop unit or a work worker, variant = a comparison scaffold and its variants, coordinator = the session of every conversation; - or a role not named = as without the setting; a set role replaces the effort of a task run: or of the difficulty and changes neither the tool nor the model; an effort the model does not take runs as its highest one below; an explicit --effort wins',
    about: ['How hard each role thinks, such as reviewer:high. A role set here overrides what a task asks.\n- leaves every role to the task and its difficulty.',
      'reviewer:high처럼 역할별 추론 강도를 정합니다. 정한 역할은 태스크보다 우선합니다.\n-면 모든 역할이 태스크와 난이도를 따릅니다.'] },
  'work-mode': { group: 'agents', default: 'auto', ...oneOf(...WORK_MODES),
    note: 'worker starting model and effort without a task run: auto follows difficulty, speed starts in the largest class, economy in a smaller class',
    about: ['How workers start. auto follows difficulty, speed uses the largest model class and economy saves it.',
      '워커의 시작 모델과 추론 강도입니다. auto는 난이도를 따르고 speed는 가장 큰 모델 계열을 쓰며 economy는 큰 계열을 아낍니다.'] },
  'agents-min-pace': { group: 'agents', default: '7', values: 'percent a day, 0 or more', accepts: (value) => /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)),
    note: 'an account whose unused share of its longest usage window comes to less than this percent for each day until the reset gets no session while another one can run; 0 = no account is left out for it',
    about: ['Accounts with less usage left per day than this percent are passed over.\nWhen every account is below it, the one with the most left runs.\n0 passes over none for this reason.',
      '하루에 쓸 수 있는 남은 사용량이 이 %보다 적은 계정은 건너뜁니다.\n모든 계정이 이보다 적으면 가장 많이 남은 계정을 씁니다.\n0이면 이 이유로 건너뛰지 않습니다.'] },
  orchestrator: { group: 'agents', default: 'off', ...oneOf('off', ...COORDINATORS), renamed: { google: 'agy', openrouter: 'off' },
    note: 'terminal coordinator. off = no coordinator selected. Calling a skill keeps the current session as coordinator. Worker routing follows agents',
    about: ['The tool that leads conversations in the terminal.\noff: none is chosen, and the session that calls a skill leads.\nA tool name, such as claude or opencode: that tool leads.',
      '터미널 대화를 이끄는 도구를 고릅니다.\noff면 따로 정하지 않고, 스킬을 부른 세션이 이끕니다.\nclaude, opencode처럼 도구를 고르면 그 도구가 이끕니다.'] },
  'strengths-renew': { group: 'agents', globalOnly: true, default: true, ...oneOf(true, false),
    note: 'true = renew the table of model strengths automatically each week on this machine (gusta config --global)',
    about: ["On: this machine renews the table of each model's strengths every week.\nOff: it is not renewed by itself.",
      '켜면 이 기기가 모델별 강점 표를 매주 새로 만듭니다.\n끄면 자동으로 갱신하지 않습니다.'] },
  // The always-on host serves every project on a machine, so its server reads these from the global file.
  'web-bind': { stored: 'hyper-bind', group: 'server', default: '127.0.0.1', values: '<IP literal or host name>', accepts: isHost,
    note: "address the server's control listener binds (gusta config --global); an all-interfaces address is refused",
    about: ['The address the web server listens on. An address for all interfaces is refused.',
      '웹 서버가 접속을 받는 주소입니다. 모든 인터페이스를 뜻하는 주소는 쓸 수 없습니다.'] },
  'web-port': { stored: 'hyper-port', group: 'server', default: '4600', ...integer(1024, 65535), note: "port of the server's control listener (gusta config --global)",
    about: ['The port the server serves the web screen on.',
      '서버가 웹 화면을 제공하는 포트입니다.'] },
  'web-hostnames': { stored: 'hyper-hosts', group: 'server', default: '-', values: '-|<host>[,<host>]',
    accepts: value => value === '-' || (typeof value === 'string' && value.split(',').every(host => isHost(host.trim()))),
    note: "extra host names the server's control plane accepts, for example the private network name; - = none (gusta config --global)",
    about: ['Extra names the web screen answers to, such as a private network name. - is none.',
      '웹 화면 접속을 추가로 허용할 호스트 이름(예: 사설망 이름)입니다. -면 없습니다.'] },
  'publish-preview-port': { stored: 'hyper-preview-port', group: 'server', default: '4601', ...integer(1024, 65535), note: "port of the server's preview listener (gusta config --global)",
    about: ['The port the server serves previews on.',
      '서버가 미리보기를 보여 주는 포트입니다.'] },
  'publish-external-hostname': { stored: 'hyper-external-host', group: 'server', default: '-', values: '-|<host name>', accepts: value => value === '-' || isHostName(value),
    note: 'public host name of external access, such as remote.example.com; - = external access is off (gusta config --global)',
    about: ['The public name for reaching the server from outside. - turns outside access off.',
      '서버에 밖에서 접속할 공개 이름입니다. -면 외부 접속이 꺼집니다.'] },
  'publish-external-port': { stored: 'hyper-external-port', group: 'server', default: '4603', ...integer(1024, 65535), note: "port of the server's external listener, on loopback only (gusta config --global)",
    about: ['The port for outside access, open on this machine only.',
      '외부 접속이 거치는 포트이며, 이 기기 안에서만 열립니다.'] },
  'host-dev-port': { stored: 'hyper-dev-port', group: 'server', default: '4602', ...integer(1024, 65535), note: "port of the server's dev control listener, which serves a change being checked (gusta config --global)",
    about: ['The port that serves a change to the server while it is being checked.',
      '서버의 변경 사항을 확인하는 동안 그 화면을 여는 포트입니다.'] },
  'publish-preview-base': { stored: 'hyper-preview-base', group: 'server', default: '-', values: '-|<host name>', accepts: value => value === '-' || isHostName(value),
    note: 'public base host of preview addresses, such as preview.example.com; - = previews on the private network only (gusta config --global)',
    about: ['The public base name of preview addresses. - keeps previews on the private network.',
      '미리보기 주소의 바탕이 되는 공개 이름입니다. -면 사설망에서만 볼 수 있습니다.'] },
  'host-tools-update': { stored: 'hyper-tools-update', group: 'server', default: 'on', ...oneOf('on', 'off'),
    note: 'on = the server updates an agent tool (Claude Code, Codex, agy) that stayed behind its newest version; off = it updates none and posts no notice about one, and still shows the versions. The own automatic update of a tool is not affected (gusta config --global)',
    about: ["on: the server updates agent tools that fell behind their newest version.\noff: it updates none and sends no notice, and still shows the versions.\nA tool's own automatic update is not affected.",
      'on이면 서버가 최신 버전에 뒤처진 에이전트 도구를 업데이트합니다.\noff면 업데이트하지 않고 알리지도 않으며, 버전은 계속 보여 줍니다.\n도구가 스스로 하는 자동 업데이트에는 영향이 없습니다.'] },
}
// The settings screens enumerate this registry. Machine-only CLI keys are available by name.
const ALL_KEYS = Object.keys(SETTINGS)
const GLOBAL_ONLY = ALL_KEYS.filter(key => SETTINGS[key].globalOnly)
for (const key of GLOBAL_ONLY) Object.defineProperty(SETTINGS, key, { enumerable: false })
const SCREEN_KEYS = Object.keys(SETTINGS)
const globalOnlyMessage = key => `${key} 설정은 이 기기 전체에 적용됩니다. gusta config --global로 변경하세요.`

// The case of a refused value, for the keys that name one: 0 = English, 1 = Korean.
const refusalOf = (key, value, language) => SETTINGS[key].refusal ? ` ${SETTINGS[key].refusal(value)[language]}` : ''

export const SETTINGS_FILE = 'spec/SETTINGS.md'
const TITLE = '# SETTINGS'
const PREAMBLE = '> Show or change settings with /gusta config (`vibe settings`). Decide unset (?) keys with /gusta init. Missing keys inherit global settings, then package defaults.'
const LINE = /^-\s+([\w-]+):\s*([^#]*?)\s*(?:#.*)?$/
// A renamed setting is known by both keys wherever one is typed or read. The result is its name in the registry.
const FORMER = new Map(Object.entries(SETTINGS).flatMap(([key, { stored }]) => stored ? [[stored, key]] : []))
export const settingName = key => FORMER.get(key) ?? key
const storedKey = key => SETTINGS[key]?.stored ?? key

// Every line of the text. One that says a setting has its name in the registry (`key`), the key it is written with (`at`)
// and what it says (`value`), valid or not. `byHand`: it is written with the new name, which only a person does. Beside a
// line under the stored key such a line is not `read`.
function readLines(text) {
  const lines = (text ?? '').split(/\r?\n/).map(line => {
    const [, at, value] = line.match(LINE) ?? []
    if (!at) return { line }
    const key = settingName(at)
    return { line, key, at, value: key === 'agents' ? policyValue(line.slice(line.indexOf(':') + 1)) : value, byHand: at !== storedKey(key) }
  })
  const stored = new Set(lines.filter(({ byHand }) => byHand === false).map(({ key }) => key))
  return lines.map(entry => ({ ...entry, read: Boolean(entry.key) && !(entry.byHand && stored.has(entry.key)) }))
}
const keysIn = text => new Set(readLines(text).flatMap(({ key }) => key ?? []))
const coerce = (raw) => raw === 'true' ? true : raw === 'false' ? false : raw
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }

export function parseSettings(text, ignored = new Set(), scope = 'project') {
  const values = {}, errors = [], unknown = [], seen = new Set(), duplicates = new Set(), renamed = [], handWritten = new Map()
  const lines = readLines(text)
  for (const { key, at, value: raw, byHand, read } of lines) {
    if (byHand) handWritten.set(key, { key, stored: storedKey(key), read })
    if (!read || ignored.has(key)) continue
    if (!Object.hasOwn(SETTINGS, key)) { unknown.push(key); continue }
    if (seen.has(key)) {
      errors.push(`Duplicate setting ${key}${at === key ? '' : ` (${at} in the file)`}. Keep one line per key.`)
      duplicates.add(key)
      continue
    }
    seen.add(key)
    if (scope === 'project' && SETTINGS[key].globalOnly) { errors.push(globalOnlyMessage(key)); continue }
    const value = coerce(raw)
    // A value an earlier version wrote reads as its current name until migrate rewrites the line.
    const to = Object.hasOwn(SETTINGS[key].renamed ?? {}, value) ? SETTINGS[key].renamed[value] : undefined
    if (to !== undefined) { values[key] = to; renamed.push({ key, from: value, to }) }
    else if (!SETTINGS[key].accepts(value)) errors.push(`${key}: ${raw || '(empty)'} (${SETTINGS[key].values})${refusalOf(key, value, 0)}`)
    else values[key] = value
  }
  if (text.trim() && !lines.some(({ line }) => line === TITLE)) errors.push(`title is not '${TITLE}'`)
  return { values, errors, unknown, ...(duplicates.size ? { duplicates: [...duplicates] } : {}), ...(renamed.length ? { renamed } : {}), ...(handWritten.size ? { handWritten: [...handWritten.values()] } : {}) }
}

// The lines in the text of `file` that a person wrote under the new name of a setting (ARCH-42), for a warning.
export const handWrittenLines = (text, file) => (parseSettings(text ?? '').handWritten ?? [])
  .map(line => ({ file, ...line, message: lineWarning({ file, ...line }) }))
// What a reading says of such a line. It never fails the reading.
export const lineWarning = ({ file, key, stored, read }, t = english => english) => read
  ? t(`${file}: the line ${key} is read, but an older version does not read such a line. The file keeps this setting under ${stored}. Save the setting with gusta config and the line moves there.`,
    `${file}: ${key} 줄을 읽었지만 이전 버전은 이런 줄을 읽지 않습니다. 이 설정은 파일에 ${stored}로 저장됩니다. gusta config로 설정을 저장하면 줄이 옮겨집니다.`)
  : t(`${file}: the line ${key} is not read. The line ${stored} beside it is the one every version reads. Save the setting with gusta config and only that line stays.`,
    `${file}: ${key} 줄은 읽지 않습니다. 모든 버전이 읽는 ${stored} 줄을 씁니다. gusta config로 설정을 저장하면 ${stored} 줄만 남습니다.`)

export function stateCfg(stateText) {
  const cfg = new Map()
  for (const line of stateText ? sections(stateText).get('cfg') ?? [] : []) {
    const match = line.match(/^-\s+([\w-]+):\s*([^#]*)/)
    if (match) cfg.set(match[1], match[2].trim())
  }
  return cfg
}

// STATE cfg push/plan before they moved here (read only while SETTINGS lacks the key; migrate moves them).
export function legacyCfg(stateText) {
  const cfg = stateCfg(stateText)
  return { push: cfg.get('push') ?? null, plan: cfg.get('plan') ?? null }
}

// Remove `- key: ...` lines from the STATE cfg section only.
export function dropCfgKeys(state, keys) {
  const lines = state.split('\n')
  let inCfg = false
  return lines.filter((line) => {
    if (/^## /.test(line)) inCfg = line.trim() === '## cfg'
    return !(inCfg && keys.some((key) => new RegExp(`^-\\s+${key}:`).test(line)))
  }).join('\n')
}

// The legacy STATE cfg push/plan moved to the settings: both texts, which come back as they are when nothing is to move.
export function moveLegacyCfg(settings, state) {
  const parsed = parseSettings(settings ?? ''), legacy = legacyCfg(state)
  if (parsed.errors.length || (legacy.push === null && legacy.plan === null)) return { settings, state }
  const present = parsed.values, changes = {}
  if (legacy.push && !['-', '?'].includes(legacy.push)) {
    if (present.land === undefined || present.land === '?') changes.land = legacy.push
    if (present.push === undefined) changes.push = true
  }
  if (legacy.plan && legacy.plan !== '?' && (present.plan === undefined || present.plan === '?')) changes.plan = legacy.plan
  return { state: dropCfgKeys(state, ['push', 'plan']), settings: Object.keys(changes).length ? applySettings(settings, changes) : settings }
}

// Pure: both texts after `set` and `unset`. A key that the legacy cfg gives a value could not be unset in the settings
// alone, so the cfg moves there first and the other keys keep what it gave them.
export function projectFilesEdit({ text, state = null }, change) {
  const legacy = effectiveSettings(null, state).settings.filter(({ source }) => source === 'legacy-cfg').map(({ key }) => key)
  const moved = change.unset?.some(key => legacy.includes(key)) ? moveLegacyCfg(text, state) : { settings: text, state }
  return { text: projectSettingsEdit(moved.settings, change).text, state: moved.state }
}

// Effective values and sources. Branch keys fall back to the legacy STATE cfg:
// cfg push <branch> meant "land on <branch> and push it"; cfg plan named the planning branch.
// An invalid value fails closed: callers that act on a setting must not guess what the owner meant.
// The shared view serves screens that use the same rows for either file. CLI reads identify the file's scope.
export function effectiveSettings(text, stateText = null, globalText = null, scope = 'shared') {
  const parsed = text === null ? { values: {}, errors: [], unknown: [] } : parseSettings(text, undefined, scope)
  const legacy = legacyCfg(stateText)
  const legacyPush = isBranch(legacy.push) && !['-', '?'].includes(legacy.push) ? legacy.push : null
  const fallback = { land: legacyPush, push: legacyPush ? true : undefined, plan: legacy.plan && legacy.plan !== '?' && SETTINGS.plan.accepts(legacy.plan) ? legacy.plan : null }
  // Only absent keys inherit. An explicit "?", false, or invalid project value
  // must never enable a global action. Legacy branch choices are local too.
  let inherited = {}
  if (globalText) {
    const shadowed = keysIn(text)
    for (const key of GLOBAL_ONLY) shadowed.delete(key)
    for (const [key, value] of Object.entries(fallback)) if (value != null) shadowed.add(key)
    const global = parseSettings(globalText, shadowed, 'global')
    inherited = global.values
    parsed.errors.push(...global.errors.map(error => `global: ${error}`))
  }
  const keys = scope === 'shared' ? SCREEN_KEYS : ALL_KEYS
  const fileSource = scope === 'global' ? 'global' : 'file'
  const settings = keys.map(key => {
    const spec = SETTINGS[key]
    const fromFile = Object.hasOwn(parsed.values, key) && !(parsed.values[key] === '?' && fallback[key] != null)
    const fromLegacy = !fromFile && fallback[key] != null
    const source = fromFile ? fileSource : fromLegacy ? 'legacy-cfg' : Object.hasOwn(inherited, key) ? 'global' : 'default'
    const value = fromFile ? parsed.values[key] : fromLegacy ? fallback[key] : inherited[key] ?? spec.default
    return { key, value, default: spec.default, source, values: spec.values, note: spec.note, about: spec.about }
  })
  // An explicit name that is already another branch's. `auto` is judged where the branch is opened.
  const values = Object.fromEntries(settings.map((entry) => [entry.key, entry.value])), clash = values.integration === 'auto' ? null : integrationClash(branchPlan(values))
  if (clash) parsed.errors.push(`integration: ${values.integration} (same branch as ${clash})`)
  const unset = settings.filter((entry) => SETTINGS[entry.key].required && entry.value === '?').map((entry) => entry.key)
  const legacyKeys = ['push', 'plan'].filter((key) => legacy[key] !== null)
  return { exists: text !== null, settings, errors: parsed.errors, unknown: parsed.unknown, unset, legacy: legacyKeys }
}

// What the session tools act on. land/plan are branch names or null; pushTarget is the branch
// `vibe push` publishes (land, or the current branch when land is current); coord is the
// coordination branch, never one of the code branches; integration is the branch sessions start from.
export function branchPlan(values, { branch = null, defaultBranch = null } = {}) {
  const land = isBranch(values.land) && values.land !== 'current' ? values.land : null
  const plan = values.plan === '-' ? null : isBranch(values.plan) ? values.plan : land ?? defaultBranch
  const via = values['land-via']
  return {
    land, integration: !land ? null : isBranch(values.integration) && values.integration !== 'auto' ? values.integration : `${land}-next`,
    via, push: values.push === true, deploy: isBranch(values.deploy) ? values.deploy : null, plan,
    sessionPush: values.push === true || via === 'pr' || (values['session-push'] !== false && values['coord-push'] !== false),
    pushTarget: values.push === true && via !== 'pr' ? land ?? branch : null,
    landTarget: land && land !== branch ? land : null,
    unset: values.land === '?',
    // Session coordination (src/coord-branch.mjs): its own branch, pushed at every event unless coord-push is false.
    coord: isBranch(values.coord) ? values.coord : SETTINGS.coord.default, coordPush: values['coord-push'] !== false,
  }
}

// The branch of the plan the integration branch would share its name with (a settings key, or the
// record of the coordination branch), or null.
export function integrationClash(plan) {
  if (!plan.integration) return null
  const taken = { land: plan.land, deploy: plan.deploy, plan: plan.plan, coord: plan.coord, 'the coord record': `${plan.coord}-integration` }
  return Object.keys(taken).find((key) => taken[key] === plan.integration) ?? null
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function globalSettingsFile() {
  const base = process.env.XDG_CONFIG_HOME
  return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), '.config'), 'gusta', 'SETTINGS.md')
}

// A session of the project user of a host cannot read the server's settings for every project. The server hands
// them over in this variable, as {file, text}: they stand for the user's own `file` there, and for no other place, such as
// the isolated one of a test.
export const GLOBAL_SETTINGS = 'GUSTA_GLOBAL_SETTINGS'
function handedSettings() {
  const handed = process.env[GLOBAL_SETTINGS] ? JSON.parse(process.env[GLOBAL_SETTINGS]) : null
  return handed?.file === globalSettingsFile() ? handed : null
}
// Whether this is such a session: what holds for every project is then the server's, not a file of this user.
export const globalsHandedOver = () => Boolean(handedSettings())
// The variable for a session of the user with this home. The server's own keys stay out.
export async function handOverSettings(home) {
  const text = await readGlobalSettings(), server = Object.keys(SETTINGS).filter(key => SETTINGS[key].group === 'server')
  return { [GLOBAL_SETTINGS]: JSON.stringify({ file: path.join(home, '.config', 'gusta', 'SETTINGS.md'), text: text === null ? null : applySettings(text, {}, server) }) }
}

export async function readGlobalSettings() {
  const handed = handedSettings()
  return handed ? handed.text : readOptional(globalSettingsFile())
}

// Set in the turns of a conversation that works in a worktree of its project (WEB-41): the project's folder.
export const SETTINGS_PROJECT = 'GUSTA_SETTINGS_PROJECT'
// How agents run is the project's choice of now. A worktree has it as old as its branch, so in every worktree of the
// repository these keys are read and saved in the project's folder. The other keys stay with the branch.
const AGENT_KEYS = ['permission-mode', 'headless-mcp', 'yammy-hours', 'yammy-level', 'yammy-interval', 'agents', 'agents-route', 'agents-models', 'agents-efforts', 'agents-min-pace', 'work-mode']

async function agentSettingsFolder(root) {
  const project = process.env[SETTINGS_PROJECT]
  if (!project || !path.isAbsolute(project) || path.resolve(root) === path.resolve(project)) return null
  // A command can name another repository, which keeps its own settings.
  const [own, theirs] = await Promise.all([root, project].map(async folder =>
    (await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'], [128]))?.trim()))
  return own && own === theirs ? project : null
}

// What a new worktree takes over from the project's folder: the settings saved there that its own start commit does not
// have. Kept in the worktree's private Git folder as {values: {key: {from, to, own}}}, so the checkout stays clean. An
// entry counts while the worktree's own file still has `from`. null = no line. `own`: chosen in the worktree of a
// conversation, not in the project's folder.
const CARRIED = 'gusta-settings.json'

async function carriedFile(root) {
  // Only a linked worktree has a `.git` file.
  const link = await readFile(path.join(root, '.git'), 'utf8').catch(error => {
    if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) return ''
    throw error
  })
  const folder = link.match(/^gitdir: (.+)$/m)?.[1].trim()
  return folder ? path.join(path.resolve(root, folder), CARRIED) : null
}

// The legacy cfg keys of STATE stand beside the settings under this prefix.
const CFG = 'cfg.'

// `state`: the worktree's own STATE. A file of the earlier format, {values: {key: {from, to}}, legacy}, comes back in the
// current one. `legacy` false: the legacy cfg of STATE, whatever it says, does not count.
async function readCarried(root, state) {
  const file = await carriedFile(root), text = file && await readOptional(file)
  if (!text) return null
  const { values, legacy } = JSON.parse(text)
  const dropped = legacy === false ? Object.entries(legacyCfg(state)).filter(([, value]) => value !== null) : []
  return { values: { ...Object.fromEntries(dropped.map(([key, value]) => [CFG + key, { from: value, to: null }])), ...values } }
}

// Stored key → what its line says, valid or not. The file of the carried settings has these keys: an older version reads it too.
function lineValues({ text, state }) {
  const values = new Map()
  for (const { key, value, read } of readLines(text)) {
    if (read && Object.hasOwn(SETTINGS, key) && !values.has(storedKey(key))) values.set(storedKey(key), value)
  }
  for (const [key, value] of Object.entries(legacyCfg(state))) if (value !== null) values.set(CFG + key, value)
  return values
}

const rawFiles = async root => {
  const [text, state] = await Promise.all([SETTINGS_FILE, 'spec/STATE.md'].map(name => readOptional(path.join(root, name))))
  return { text, state }
}

// The settings and STATE of a checkout, with what it took over. `state` is good for the legacy cfg only.
async function ownFiles(root, stateText, counts = () => true) {
  const files = await rawFiles(root)
  if (stateText !== undefined) files.state = stateText
  const carried = await readCarried(root, files.state)
  if (!carried) return files
  const now = lineValues(files), set = {}, unset = [], cfg = legacyCfg(files.state)
  let moved = false
  for (const [key, entry] of Object.entries(carried.values)) {
    if ((now.get(key) ?? null) !== entry.from || !counts(entry)) continue
    if (key.startsWith(CFG)) { cfg[key.slice(CFG.length)] = entry.to; moved = true }
    else if (entry.to === null) unset.push(key)
    else set[key] = entry.to
  }
  return {
    text: Object.keys(set).length || unset.length ? applySettings(files.text, set, unset) : files.text,
    state: moved ? ['## cfg', ...Object.entries(cfg).filter(([, value]) => value !== null).map(([key, value]) => `- ${key}: ${value}`)].join('\n') + '\n' : files.state,
  }
}

// Hands the saved settings of `folder` to the new worktree `target`, committed there or not. With `base`, the values both
// started from, only what `folder` chose itself and `target` still has as it was. A line of `folder` that is hidden by a
// value it took over is not such a choice.
// Without `base`, a legacy cfg key that `target` already hides stays hidden, whatever `folder` says.
export async function carrySettings(target, folder, { base } = {}) {
  const [raw, there, theirs, chosen] = await Promise.all([rawFiles(target), ownFiles(target), ownFiles(folder), ownFiles(folder, undefined, entry => entry.own)])
  const before = await readCarried(target, raw.state), values = { ...before?.values }
  const [mine, now, saved, own] = [raw, there, theirs, chosen].map(lineValues)
  for (const key of new Set([...saved.keys(), ...now.keys()])) {
    if (saved.get(key) === now.get(key) || (base && (own.get(key) !== saved.get(key) || saved.get(key) === base.get(key) || now.get(key) !== base.get(key)))) continue
    if (!base && key.startsWith(CFG) && mine.has(key) && !now.has(key)) continue
    const from = mine.get(key) ?? null, to = saved.get(key) ?? null
    if (from === to) delete values[key]
    else values[key] = { from, to, ...(base && { own: true }) }
  }
  if (before || Object.keys(values).length) await writeFile(await carriedFile(target), JSON.stringify({ values }) + '\n')
}

// For a session's worktree opened from the checkout `source`. When that is the worktree of a conversation, the project's
// folder comes first, then what only the conversation changed since the two parted.
export async function carrySessionSettings(target, source) {
  const project = await agentSettingsFolder(source)
  await carrySettings(target, project ?? source)
  if (!project) return
  const head = (await git(project, ['rev-parse', 'HEAD'])).trim(), parted = (await git(source, ['merge-base', 'HEAD', head], [1]))?.trim() ?? 'HEAD'
  const [text, state] = await Promise.all([SETTINGS_FILE, 'spec/STATE.md'].map(name => git(source, ['show', `${parted}:${name}`], [128])))
  await carrySettings(target, source, { base: lineValues({ text, state }) })
}

// A value chosen in the worktree itself takes the place of the one taken over.
async function forgetCarried(root, keys) {
  const carried = await readCarried(root, (await rawFiles(root)).state), known = keys.filter(key => Object.hasOwn(carried?.values ?? {}, storedKey(key)))
  if (!known.length) return []
  for (const key of known) delete carried.values[storedKey(key)]
  await writeFile(await carriedFile(root), JSON.stringify(carried) + '\n')
  return known
}

async function resolveSettings(root, stateText) {
  const [{ text: local, state }, global] = await Promise.all([ownFiles(root, stateText), readGlobalSettings()])
  const result = { ...effectiveSettings(local, state, global, 'project'), warnings: [...handWrittenLines(local, SETTINGS_FILE), ...handWrittenLines(global, globalSettingsFile())] }
  const project = await agentSettingsFolder(root)
  if (!project) return result
  const theirs = effectiveSettings(await readOptional(path.join(project, SETTINGS_FILE)), null, global, 'project')
  return { ...result, errors: [...new Set([...result.errors, ...theirs.errors])],
    settings: result.settings.map((entry, index) => AGENT_KEYS.includes(entry.key) ? theirs.settings[index] : entry) }
}

export async function settingsRoot(options) {
  if (options.root) return options.root
  const workspace = await inspectWorkspace(options)
  return workspace.git?.root ?? workspace.targetRoot
}

// Both interactive clients offer the same choices. Branch names, durations and
// the agents policy use free input and still go through the registry's validators.
export function configEntries(result, global, t = english => english) {
  return result.settings.filter(entry => !GLOBAL_ONLY.includes(entry.key)).map(entry => ({
    ...entry,
    // The screen shows the description where a row shows its note, in the language of the screen.
    note: t(...SETTINGS[entry.key].about),
    ...(entry.key === 'ab-mode' && {
      choiceHints: {
        speed: t('Speed · Start all options independently.', '속도 우선 · 각 안을 독립적으로 동시에 시작합니다.'),
        balanced: t('Balanced · Share code excerpts and start together.', '균형 · 공통 코드 일부를 공유하고 동시에 시작합니다.'),
        tokens: t('Tokens · Only options reusing a new file wait for it.', '토큰 우선 · 새 파일을 재사용하는 안만 기다립니다.'),
      },
    }),
    choices: entry.values.includes('<') || !entry.values.includes('|') ? [] : entry.values.split('|'),
    canReset: entry.source === (global ? 'global' : 'file'),
  })).sort((a, b) => Number(b.key === 'orchestrator') - Number(a.key === 'orchestrator'))
}

// The entries a run started with. Set by a command of that run, they count in place of the current ones (WEB-44).
export const RUN_KEYS = ['agents', 'agents-route', 'agents-models', 'agents-efforts', 'agents-min-pace', 'work-mode']
let runEntries = null
export const runSettings = () => runEntries && [...runEntries.values()]
export function keepRunSettings(entries) { runEntries = new Map(entries.filter(({ key }) => RUN_KEYS.includes(key)).map(entry => [entry.key, entry])) }

export async function readSettings(options, stateText) {
  const root = await settingsRoot(options)
  const result = await resolveSettings(root, stateText)
  if (runEntries) result.settings = result.settings.map(entry => ({ ...entry, ...runEntries.get(entry.key) }))
  if (result.errors.length) {
    const global = result.errors.some(message => message.startsWith('global:'))
    fail(`${global ? globalSettingsFile() : SETTINGS_FILE} 값이 잘못됐습니다. /gusta config로 고치세요.`, result.errors)
  }
  return { ...result, values: Object.fromEntries(result.settings.map((entry) => [entry.key, entry.value])) }
}

// The effective value of one key in a checkout. Throws when the file holds an invalid value.
export async function readSetting(options, key) {
  return (await readSettings(options)).values[key]
}

// The mode a headless writing session runs with: an explicit --permission-mode wins for that run,
// else SETTINGS (default bypass — nobody is there to answer a prompt).
export async function permissionMode(options, root) {
  const explicit = options.permissionMode
  if (explicit === undefined) return readSetting({ root }, 'permission-mode')
  if (!SETTINGS['permission-mode'].accepts(explicit)) fail(`--permission-mode는 ${SETTINGS['permission-mode'].values} 중 하나입니다.`)
  return explicit
}

// The branch the repository calls its default (origin/HEAD), else the main checkout's branch.
export async function defaultBranch(root, worktrees) {
  const remote = (await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], [1, 128]))?.trim()
  if (remote) return remote.replace(/^[^/]+\//, '')
  // The first branch line skips detached and bare entries.
  if (worktrees) return worktrees.find(tree => tree.branch)?.branch ?? null
  const first = (await git(root, ['worktree', 'list', '--porcelain'], [128]))?.match(/^branch refs\/heads\/(.+)$/m)
  return first?.[1] ?? null
}

function renderLine(key, value) {
  return `- ${storedKey(key)}: ${value}  # ${SETTINGS[key].note}`
}

// Replace each key's line in place (keeping everything else), or append it; a new file gets
// the title and preamble. The caller commits. Either key of a renamed setting names it: a change
// leaves one line, under the stored key, and an unset leaves none.
export function applySettings(text, changes, unset = []) {
  const eol = text?.includes('\r\n') ? '\r\n' : '\n', dropped = new Set(unset.map(settingName))
  const values = new Map(Object.entries(changes).map(([key, value]) => [settingName(key), value]))
  const lines = text === null ? ['---', 'gusta-kind: settings', '---', TITLE, PREAMBLE, ''].map(line => ({ line }))
    : readLines(text.replace(/\r?\n$/, '')).filter(({ key, read }) => !dropped.has(key) && (read || !values.has(key)))
  for (const [key, value] of values) {
    const line = renderLine(key, value), index = lines.findIndex(entry => entry.key === key)
    if (index === -1) lines.push({ line })
    else lines[index] = { line }
  }
  return lines.map(({ line }) => line).join(eol) + eol
}

// The same settings with no line under a new name: it moves to the stored key, or goes where a line under that key counts.
function underStoredKeys(text) {
  return readLines(text).filter(({ byHand, read }) => !byHand || read)
    .map(({ line, at, key, byHand }) => byHand ? line.replace(at, storedKey(key)) : line).join(text.includes('\r\n') ? '\r\n' : '\n')
}

function checkProjectKey(key) {
  if (GLOBAL_ONLY.includes(key)) fail(globalOnlyMessage(key))
}

function parseChanges({ set = [], unset = [], global = false }) {
  if (!global) unset.forEach(checkProjectKey)
  const changes = {}
  for (const pair of set) {
    const [given, ...rest] = pair.split('='), key = settingName(given)
    if (!Object.hasOwn(SETTINGS, key)) fail(`알 수 없는 설정: ${key}`, global ? ALL_KEYS : SCREEN_KEYS)
    if (!global) checkProjectKey(key)
    const value = coerce(rest.join('=').trim())
    if (!SETTINGS[key].accepts(value)) fail(`${key} 값은 ${SETTINGS[key].values} 중 하나입니다.${refusalOf(key, value, 1)}`)
    changes[key] = value
  }
  return changes
}

export function projectSettingsEdit(before, { set, unset = [] }) {
  return planSettingsEdit(before, parseChanges({ set, unset }), unset.map(settingName))
}

function planSettingsEdit(before, changes, unset) {
  for (const key of unset) {
    if (!Object.hasOwn(SETTINGS, key)) fail(`알 수 없는 설정: ${key}`)
    if (Object.hasOwn(changes, key)) fail(`같은 설정을 지정하고 해제할 수 없습니다: ${key}`)
  }
  const parsed = parseSettings(before ?? '', undefined, 'shared')
  if (parsed.duplicates) return { text: before, changed: [] }
  // A line under the new name is written anew at the same value too: the file keeps the stored key.
  const byHand = new Set(parsed.handWritten?.map(({ key }) => key))
  const changed = Object.keys(changes).filter(key => parsed.values[key] !== changes[key] || byHand.has(key))
  const present = keysIn(before)
  const removed = [...new Set(unset)].filter(key => present.has(key))
  if (!changed.length && !removed.length) return { text: before, changed: [] }
  const text = applySettings(before, Object.fromEntries(changed.map(key => [key, changes[key]])), removed)
  return { text, changed: [...changed, ...removed] }
}

async function editSettings(file, changes, unset = [], global = false) {
  if (!Object.keys(changes).length && !unset.length) return []
  const { text, changed } = planSettingsEdit(await readOptional(file), changes, unset)
  if (!changed.length) return []
  await mkdir(path.dirname(file), { recursive: true, ...(global ? { mode: 0o700 } : {}) })
  if (global) {
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      // Whatever the write is about, it leaves no line that an older version would not read (ARCH-42).
      await writeFile(temp, underStoredKeys(text), { flag: 'wx', mode: 0o600 })
      await rename(temp, file)
    } finally { await rm(temp, { force: true }) }
  } else await writeFile(file, text)
  return changed
}

export async function writeSettings(root, changes) {
  Object.keys(changes).forEach(checkProjectKey)
  return editSettings(path.join(root, SETTINGS_FILE), changes)
}

// Moves the legacy cfg out of STATE when a key to unset would take its value from there again. No value changes here: the
// file gets a line for the keys the cfg gives their value now, and a key the checkout took over stays taken over.
async function releaseLegacy(root, unset) {
  if (!unset.length) return
  const raw = await rawFiles(root), own = await ownFiles(root)
  const fromCfg = text => effectiveSettings(text, own.state).settings.filter(({ source }) => source === 'legacy-cfg')
  if (!fromCfg(null).some(({ key }) => unset.includes(key)) || parseSettings(own.text ?? '').errors.length) return
  const moved = Object.fromEntries(fromCfg(own.text).map(({ key, value }) => [key, value]))
  if (Object.keys(moved).length) await writeFile(path.join(root, SETTINGS_FILE), applySettings(raw.text, moved))
  if (raw.state !== null) await writeFile(path.join(root, 'spec/STATE.md'), dropCfgKeys(raw.state, ['push', 'plan']))
  await forgetCarried(root, [CFG + 'push', CFG + 'plan', ...Object.keys(moved)])
}

// `vibe settings` prints one language of each description, the project's cfg.lang. A screen takes both from effectiveSettings.
const inLanguage = (result, lang) => ({ ...result, settings: result.settings.map(entry => ({ ...entry, about: entry.about[lang === 'ko' ? 1 : 0] })) })

// `vibe settings` without --json: each value with its description under it. What is wrong goes to standard error.
export function renderSettings({ file, settings, errors, unknown, warnings, changed }) {
  const rows = settings.map(({ key, value, source, about }) => `${key}: ${value}  (${source})\n${about.replace(/^/gm, '    ')}`)
  const out = [file, ...rows, ...(changed.length ? [`changed: ${changed.join(', ')}`] : []), ''].join('\n')
  const note = [...errors, ...unknown.map(key => `unknown setting: ${key}`), ...warnings.map(warning => warning.message)]
  return { out, note: note.map(line => line + '\n').join('') }
}

export async function vibeSettings(options = {}) {
  const changes = parseChanges(options), unset = (options.unset ?? []).map(settingName)
  if (options.global) {
    if (options.targetRoot !== undefined) fail('--global과 --target은 함께 사용할 수 없습니다.')
    if (handedSettings() && (options.set?.length || options.unset?.length)) fail('이 서버의 프로젝트 세션은 모든 프로젝트의 설정을 바꿀 수 없습니다. 아무것도 바꾸지 않았습니다. 로비의 대화나 로비 설정에서 바꾸라고 사용자에게 알리세요.')
    const file = globalSettingsFile()
    const changed = await editSettings(file, changes, unset, true)
    const text = await readGlobalSettings(), result = effectiveSettings(text, null, null, 'global')
    return { schemaVersion: 1, ok: !result.errors.length, file, ...inLanguage(result), warnings: handWrittenLines(text, file), changed }
  }
  const root = await settingsRoot(options)
  const project = await agentSettingsFolder(root)
  const edit = (folder, mine) => editSettings(path.join(folder, SETTINGS_FILE),
    Object.fromEntries(Object.entries(changes).filter(([key]) => mine(key))), unset.filter(mine))
  await releaseLegacy(root, unset)
  const own = [...Object.keys(changes), ...unset].filter(key => !project || !AGENT_KEYS.includes(key))
  const changed = project
    ? [...await edit(root, key => !AGENT_KEYS.includes(key)), ...await edit(project, key => AGENT_KEYS.includes(key))]
    : await edit(root, () => true)
  for (const key of await forgetCarried(root, own)) if (!changed.includes(key)) changed.push(key)
  const result = await resolveSettings(root)
  const lang = stateCfg(await readOptional(path.join(root, 'spec/STATE.md'))).get('lang')
  return { schemaVersion: 1, ok: !result.errors.length, file: SETTINGS_FILE, ...inLanguage(result, lang), changed }
}
