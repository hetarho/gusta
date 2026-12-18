import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inspectWorkspace, git } from './workspace.mjs'
import { readTaskBoard } from './task-board.mjs'
import { sections, TASK_ID, DECISION_HEAD, DECISION_STATUS } from './spec-format.mjs'
import { assembleBrief, specSource } from './spec-context.mjs'
import { briefSnapshot, namedDecision, decisionGroup, BRIEF_BYTES } from './brief-delivery.mjs'
import { vibeSession } from './vibe-session.mjs'
import { coordView } from './vibe-coord.mjs'
import { SkillPackageError } from './errors.mjs'
import { taskBudget } from './work-policy.mjs'
import { readVerificationPlan } from './verification-plan.mjs'
import { productStage, readScriptContext, classifyE2e, declaredChecks, e2eIssues } from './e2e-policy.mjs'

// The owner's inbox for a brief: the coordination branch as the clone at `targetRoot` has it now
// (nothing is fetched, nothing is written), with the commit it was read at. null where there is no
// coordination branch to read (no Git checkout): the brief then has only its source's STATE.
// Only SESSIONS' own lines: a `## inbox` still in STATE is read by the brief from its one source.
export async function briefInbox(targetRoot, injected = {}, inspection) {
  const session = await vibeSession({ targetRoot, inspection }, { unborn: true }).catch((error) => { if (error instanceof SkillPackageError) return null; throw error })
  if (!session) return null
  const view = await coordView(session, { fetch: false, injected })
  return { branch: view.branch, commit: view.commit, inbox: view.sessions.inbox, ...(view.error ? { error: view.error } : {}) }
}

const VERIFY_HEAD = /\b(verification|verify|checks|testing|tests|CI\/CD)\b|검증/i
// A line that sets the final gate: what runs before a push·merge·release, or the full suite.
const GATE = /\b(?:before|prior to)\s+(?:(?:a|an|the|each|every|any)\s+)?(?:(?:code|target[- ]branch|remote|final)\s+)?(?:push|pushing|merge|merging|release|deploy(?:ing|ment)?)\b|\bpre-?(?:push|merge|release)\b|\b(?:full|whole|entire|complete)\s+(?:test\s+)?(?:suites?|test runs?|verification|checks?)\b|\bfinal\s+(?:gate|verification|checks?)\b|push\s*전|(?:전체|최종)\s*(?:테스트|스위트|검증|관문)/i
const CHECKS = /\b(?:tests?|testing|suites?|builds?|lint(?:ing|er)?|typecheck(?:ing|s)?|type[- ]checks?|checks?|verify|verification|e2e)\b|검증|테스트|빌드|검사|린트/i
const gateLine = (line) => GATE.test(line) && CHECKS.test(line)

// Extract only explicitly labelled tiers. Conditional prose remains guidance, never
// a shell command. Conditional browser invocations may still need specific paths.
// Without declared tiers the guidance is the only place that says where a check belongs, so a
// task condition ("build and type checks must pass") never travels without the decisions that
// set the final gate (before push, the full suite): those blocks join the guidance whole, even
// when their head names no verification keyword. Declared tiers keep the keyword scan alone.
// excluded: verification blocks left out of the guidance and why (open or rejected).
// decision: the [o] decision that labels the tiers, else the first [o] verification one, else null
// (what a tier change revises: the lint hint, the loop's slow-check suggestion).
// Planning can split the task and its own citations, regardless of shared reference chains.
function taskChars(brief) {
  return [...brief.tasks.map((task) => task.content), ...brief.decisions.filter(namedDecision).map((entry) => entry.text)]
    .reduce((sum, text) => sum + text.length, 0)
}

export function verificationTiers(markdown) {
  const lines = sections(markdown).get('decisions') ?? []
  const keyword = scanTiers(lines, false)
  return keyword.declared ? keyword : scanTiers(lines, true)
}

function scanTiers(lines, withGate) {
  // prepare: what a fresh worktree runs once before any check (an offline install); not a tier.
  // runner: the command that executes agent acceptance on the integration candidate (agent-runner); not a tier.
  const result = { task: [], batch: [], ci: [], prepare: [], runner: [], guidance: [], declared: false }
  const excluded = []
  const blocks = []
  for (const line of lines) {
    if (/^- /.test(line)) blocks.push([line])
    else blocks.at(-1)?.push(line)
  }
  const labels = new Set(), decisions = [], labelled = []
  for (const block of blocks) {
    const verification = VERIFY_HEAD.test(block[0])
    if (!verification && !(withGate && block.some(gateLine))) continue
    const head = block[0].match(DECISION_HEAD), id = head && `${head[1]}-${head[2]}`
    if (!/\[o\]/.test(block[0])) {
      if (head && head[3] !== 'o') excluded.push({ id, reason: DECISION_STATUS[head[3]] })
      continue
    }
    if (id) decisions.push(id)
    let tier = null
    for (const line of block) {
      if (/\[x\]/.test(line)) continue
      if (verification && /^\s*-\s*plan:/.test(line)) {
        const plan = line.match(/^\s*-\s*plan:\s*`([^`]+)`[.]?\s*$/)?.[1]
        if (!plan || (result.planFile && result.planFile !== plan)) throw new SkillPackageError('ARCH verification plan은 하나의 명시적 JSON 경로여야 합니다: plan: `<path>`')
        result.planFile = plan
        if (id) labelled.push(id)
        tier = null
        continue
      }
      // A gate-only block is prose for the reader: its lines never become tier commands.
      const label = verification && line.match(/^\s*-\s*(task|batch|CI|prepare|agent-runner|태스크|묶음|준비|push 전)(?=[,:\s])/i)
      if (label) {
        tier = /^(task|태스크)$/i.test(label[1]) ? 'task' : /^(ci)$/i.test(label[1]) ? 'ci' : /^(prepare|준비)$/i.test(label[1]) ? 'prepare' : /^agent-runner$/i.test(label[1]) ? 'runner' : 'batch'
        if (!['prepare', 'runner'].includes(tier)) labels.add(tier)
        if (id) labelled.push(id)
        const colon = line.indexOf(':', label[0].length)
        if (colon >= 0 && tier !== 'ci') {
          for (const match of line.slice(colon + 1).matchAll(/`([^`]+)`/g)) result[tier].push(match[1])
        }
        if (tier === 'ci') result.guidance.push(line)
      } else if (tier && /^\s+-\s+`[^`]+`[.,]?\s*$/.test(line)) {
        result[tier].push(line.match(/`([^`]+)`/)[1])
      } else if (line.trim()) {
        result.guidance.push(line)
      }
    }
  }
  result.declared = Boolean(result.planFile) || ['task', 'batch', 'ci'].every((tier) => labels.has(tier))
  result.partial = labels.size > 0 && !result.declared
  result.excluded = excluded
  result.decision = labelled[0] ?? decisions[0] ?? null
  for (const name of ['task', 'batch', 'ci', 'prepare', 'runner']) result[name] = [...new Set(result[name])]
  return result
}

// archText lets a brief read ARCH from the same source (commit or working tree) as its policy.
// stage: the product stage of the approved ARCH product-support decision, else `undeclared`.
// e2e (only when there is one): declared or inferred checks that are E2E and what the policy does with
// each ({ level, action: refuse|skip|run|ci, tier, command, runner, pure, effect, message, id? }) — see e2eIssues.
export async function readVerification(root, archText, deps = {}) {
  const arch = archText ?? await readFile(path.join(root, 'spec/ssot/ARCH.md'), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const verify = verificationTiers(arch)
  verify.stage = productStage(arch)
  const { scripts, manager } = await readScriptContext(root, deps)
  const judged = () => {
    const issues = e2eIssues({ stage: verify.stage, scripts, checks: declaredChecks(verify), includeCompliant: true })
    if (issues.length) verify.e2e = issues
    return verify
  }
  if (verify.planFile) {
    verify.plan = await readVerificationPlan(root, verify.planFile, deps)
    for (const tier of ['task', 'batch', 'ci']) {
      const commands = verify.plan.checks.filter((check) => check.tier === tier).map((check) => check.command)
      const missing = verify[tier].filter((command) => !commands.includes(command))
      if (missing.length) throw new SkillPackageError(`ARCH ${tier} 명령이 검사 계획에 연결되지 않았습니다.`, missing)
      verify[tier] = commands
    }
    verify.partial = false
    return judged()
  }
  // Legacy ARCH: infer only familiar fast checks; never default a task to verify.
  if (!verify.declared) {
    // inferred: the tiers whose commands came from package.json rather than ARCH (the brief says so).
    verify.inferred = []
    if (!verify.task.length) {
      verify.task = ['typecheck', 'lint', 'format:check'].filter((name) => scripts[name]).map((name) => `${manager} ${name}`)
      if (verify.task.length) verify.inferred.push('task')
    }
    if (!verify.batch.length) {
      // The guess never prefers a gate that runs E2E: `test` when `verify` starts a browser runner.
      // With no other candidate the old pick stands and the policy speaks (verify.e2e, vibe check).
      const candidates = ['verify', 'test'].filter((name) => scripts[name]).map((name) => `${manager} ${name}`)
      const chosen = candidates.find((candidate) => !classifyE2e(candidate, { scripts })) ?? candidates[0]
      verify.batch = chosen ? [chosen] : []
      if (verify.batch.length) verify.inferred.push('batch')
      if (chosen && chosen !== candidates[0]) verify.guidance.push(`\`${candidates[0]}\` was not inferred as the batch gate: it runs E2E, and the local final gate has none.`)
    }
    // Legacy commands belong to the batch gate and are selected explicitly by
    // the caller, rather than treating prose/code examples as executable config.
    verify.guidance.push('No explicit tiers: task = changed/affected unit tests plus fast checks; batch = the full deterministic suite and the build once on the fixed candidate before a target-branch code push or final completion, with no E2E; CI = once per code push, and the only place automated E2E runs (product stage production only). Classify tests by their isolation and dependencies, not their script names. Select legacy ARCH batch commands explicitly with --verify.')
  }
  return judged()
}

// The standalone brief: the shared assembler over the working tree (or --ref <commit>), plus the
// session fields a single task needs — the task-start diff base, freshness, verification tiers.
export async function vibeBrief(options = {}) {
  const roots = options.roots ?? (options.task ? [options.task] : [])
  const workspace = await inspectWorkspace({ targetRoot: options.targetRoot })
  const source = await specSource({ inspection: workspace, ref: options.ref })
  // Rules and tasks come from the one source (the working tree, or --ref's commit). The inbox is
  // the coordination branch's as it is now, with either source — it has no past to read at --ref —
  // and the brief says so (source.inbox, the `## inbox` header).
  // options.coordination: a caller that just read the branch (the loop host) hands its read over.
  const coordination = options.coordination ?? await briefInbox(source.root, {}, workspace)
  const brief = await assembleBrief({ source, roots, deep: Boolean(options.deep), coordination })
  const view = options.summary || options.section !== undefined || options.only !== undefined
  if (view && options.full) throw new SkillPackageError('--full과 페이지 조회 옵션은 함께 쓸 수 없습니다.')
  if (!view && (options.offset !== undefined || options.limit !== undefined || options.snapshot !== undefined)) throw new SkillPackageError('--offset·--limit·--snapshot은 --summary 또는 --section과 함께 사용하세요.')
  const single = roots.length === 1 && TASK_ID.test(roots[0]) ? roots[0] : null
  if (!single) return view ? briefView(brief, options) : brief
  const board = await readTaskBoard({ inspection: workspace, ref: source.commit })
  const task = board.tasks.find((entry) => entry.id === single) ?? null
  if (!task && !brief.tasks.length) throw new SkillPackageError(`태스크를 찾을 수 없습니다: ${single}`)
  const current = workspace.git?.head ?? null
  let diffBase = null
  if (source.kind === 'worktree') {
    const startFile = path.join(workspace.git.gitDir, 'gusta-task-start.json')
    const saved = await readFile(startFile, 'utf8').then(JSON.parse).catch(() => null)
    diffBase = options.diffBase ?? process.env.GUSTA_DIFF_BASE ?? (saved?.task === single ? saved.diffBase : current)
    if (diffBase) await git(source.root, ['rev-parse', '--verify', `${diffBase}^{commit}`])
    await writeFile(startFile, JSON.stringify({ task: single, diffBase }))
  }
  const revs = new Map(brief.domains.map((domain) => [domain.id, domain.rev]))
  const base = task?.base ?? []
  const result = { schemaVersion: 1, taskId: single, commit: source.head, diffBase, task,
    decisions: brief.decisions,
    freshness: base.map((entry) => { const [domain, rev] = entry.split('@'); return { domain, base: Number(rev), current: revs.get(domain) ?? null, stale: Number(rev) !== revs.get(domain) } }),
    verify: await readVerification(source.root, (await source.read('spec/ssot/ARCH.md')) ?? '', source.kind === 'worktree' ? {} : { readSource: source.read }), touches: task?.touches ?? [],
    reading: 'This brief is the reading scope: whole decision blocks the task cites or needs, global rules, flow·constraints and changes since a stale base. Do not re-read STATE, FORMAT or ARCH in full. Open an original only for what issues, unfollowed or related name and the task needs.',
    ...brief,
    // Planning's one-session size check (gusta-create-task 3): over[] names what to split along.
    size: { ...brief.size, budget: taskBudget({ briefChars: brief.size.chars, taskChars: taskChars(brief), touches: task?.touches ?? [] }) } }
  return view ? briefView(result, options) : result
}

// Selection happens after assembly so a targeted lookup cannot hide a broken
// reference, expand the original scope or change the snapshot.
function selectBlocks(brief, section, entries, only) {
  if (only === undefined) return entries
  if (!['decisions', 'sections'].includes(section)) throw new SkillPackageError('--only는 decisions 또는 sections에서 사용하세요.')
  if (section === 'decisions' && ['required', 'dependencies', 'owners'].includes(only)) return decisionGroup(brief, only)
  if (section === 'decisions' && ['always', 'referrer', 'cited', 'domain', 'changed', 'root'].includes(only)) {
    return entries.filter(entry => entry.via.some(v => v.kind === only))
  }
  const names = new Set(only.split(','))
  if (![...names].every(name => /^[A-Z]{2,6}(?:-\d+)?$/.test(name))) throw new SkillPackageError('--only에는 결정 ID나 도메인을 쉼표로 구분해 넣으세요.')
  const found = new Set()
  const selected = entries.filter(entry => {
    for (const key of [entry.domain, entry.id]) if (names.has(key)) found.add(key)
    return names.has(entry.domain) || names.has(entry.id)
  })
  const missing = [...names].filter(name => !found.has(name))
  if (missing.length) throw new SkillPackageError(`이 brief의 ${section}에 없습니다: ${missing.join(', ')}`)
  return selected
}

function pageText(section, entry) {
  if (typeof entry === 'string') return entry
  if (section === 'decisions' || section === 'sections') return `## ${entry.id ?? entry.domain + ' ' + entry.name} · ${entry.path}:${entry.lines.join('–')} · sha256:${entry.sha256.slice(0, 12)}\n${entry.text}`
  if (section === 'tasks') return `## ${entry.file}\n${entry.content}`
  if (section === 'history') return `## ${entry.domain} r${entry.from}→r${entry.to}\n${entry.lines.join('\n')}${entry.missing.length ? '\nmissing: ' + entry.missing.join(',') : ''}`
  return JSON.stringify(entry)
}

// JSON pages preserve the full records. A reading page renders each block once.
function briefView(brief, options) {
  const collections = { tasks: brief.tasks, decisions: brief.decisions, sections: brief.sections, history: brief.history,
    refs: Object.entries(brief.refs).flatMap(([kind, entries]) => entries.map((entry) => ({ kind, ...entry }))),
    referrers: brief.referrers, inbox: brief.inbox, issues: brief.issues, guidance: brief.verify?.guidance ?? [] }
  const section = options.section ?? 'decisions'
  if (!Object.hasOwn(collections, section)) throw new SkillPackageError(`brief --section: ${Object.keys(collections).join('|')}`)
  const offset = Number(options.offset ?? 0), limit = Number(options.limit ?? 20)
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new SkillPackageError('--offset은 0 이상 정수, --limit은 1-100 정수입니다.')
  const snapshot = briefSnapshot(brief)
  if (options.snapshot && options.snapshot !== snapshot) throw new SkillPackageError('brief 원본이 변경됐습니다. --summary로 새 snapshot과 읽기 범위를 확인하세요.')
  const list = selectBlocks(brief, section, collections[section], options.only)
  const entries = []
  let bytes = 0
  for (const entry of list.slice(offset, offset + limit)) {
    if (!options.summary && options.json === false) {
      bytes += Buffer.byteLength(pageText(section, entry)) + 2
      if (entries.length && bytes > BRIEF_BYTES) break
    }
    entries.push(entry)
  }
  const describe = (entry) => typeof entry === 'string' ? { chars: entry.length } : {
    ...Object.fromEntries(['id', 'domain', 'name', 'file', 'path', 'sha256', 'kind', 'level', 'code'].filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]])),
    ...(entry.via ? { reason: entry.via[0].kind, from: entry.via[0].from } : {}),
    chars: (entry.text ?? entry.content ?? entry.message ?? entry.lines?.join('\n') ?? '').length }
  const more = offset + entries.length < list.length
  const command = `vibe brief ${brief.roots.join(' ')}${brief.source.commit ? ` --ref ${brief.source.commit}` : ''}${brief.deep ? ' --deep' : ''} --snapshot ${snapshot} --section ${section}${options.only ? ` --only ${options.only}` : ''}`
  return { schemaVersion: 1, view: options.summary ? 'summary' : 'page', roots: brief.roots, source: brief.source, snapshot,
    ...(brief.taskId ? { taskId: brief.taskId, commit: brief.commit, diffBase: brief.diffBase, freshness: brief.freshness, touches: brief.touches,
      verify: { task: brief.verify.task, batch: brief.verify.batch, ci: brief.verify.ci, declared: brief.verify.declared, partial: brief.verify.partial,
        stage: brief.verify.stage, ...(brief.verify.e2e ? { e2e: brief.verify.e2e } : {}),
        ...(brief.verify.plan ? { plan: brief.verify.plan } : {}),
        ...(brief.verify.inferred ? { inferred: brief.verify.inferred } : {}), ...(brief.verify.excluded?.length ? { excluded: brief.verify.excluded } : {}),
        guidanceCount: brief.verify.guidance.length, guidanceSection: 'guidance' } } : {}),
    complete: false, readingComplete: false, sourceComplete: brief.complete, scope: brief.scope, size: brief.size,
    counts: Object.fromEntries(Object.entries(collections).map(([name, values]) => [name, values.length])),
    page: { section, offset, limit, total: list.length, returned: entries.length,
      remaining: Math.max(0, list.length - offset - entries.length), nextOffset: more ? offset + entries.length : null },
    entries: options.summary ? entries.map(describe) : entries,
    reading: 'Partial view. Read required blocks, applicable rules, issues, changes and verification guidance from this snapshot before acting.',
    next: options.summary || more ? `${command} --offset ${options.summary ? offset : offset + entries.length} --limit ${limit}` : null }
}

export function renderBriefView(view) {
  const { section, offset, returned, total } = view.page
  const label = view.roots.join(' ')
  const lines = [`# BRIEF ${label}`, `> view:${view.view} | readingComplete:no | sourceComplete:${view.sourceComplete ? 'yes' : 'no'} | ${section}: ${returned} of ${total} at ${offset}`]
  if (view.view === 'summary') {
    lines.push(`counts: ${JSON.stringify(view.counts)}`, `size: ${view.size.chars} chars`)
    if (view.size.budget) lines.push(`size.budget.over: ${view.size.budget.over.join(', ') || '-'} | taskChars:${view.size.budget.taskChars} contextChars:${view.size.budget.contextChars} touches:${view.size.budget.touches}`)
    lines.push(...view.entries.map(({ id, domain, name, reason, from, kind, code, chars }, i) =>
      [offset + i, id ?? domain, name, reason ?? kind ?? code, from, chars + ' chars'].filter(value => value !== undefined).join(' ')))
    lines.push(view.reading, 'Select decisions with --only ID-n,ID-n or --only always. Use --section sections --only ID for flow and constraints.')
  } else lines.push(...view.entries.map(entry => pageText(section, entry)))
  if (view.next) lines.push(`next: ${view.next}`)
  return `${lines.join('\n')}\n\nend ${label} view:${view.view} readingComplete:no snapshot:${view.snapshot}\n`
}

export async function vibeFormat(options = {}) {
  const markdown = await readFile(new URL('../skills/gusta-create-architecture/assets/FORMAT.md', import.meta.url), 'utf8')
  const names = { task: ['Notation', 'Skeletons (section order fixed; only (opt) may be omitted; no sections beyond the skeleton)', 'State rules'], state: ['State rules', 'Sessions'], ssot: ['Principles', 'Notation'], report: ['Sessions'], ideation: ['Notation', 'Skeletons (section order fixed; only (opt) may be omitted; no sections beyond the skeleton)', 'Reading', 'State rules'], reading: ['Reading'], settings: ['Settings'],
    kit: ['ID', 'Skeletons (section order fixed; only (opt) may be omitted; no sections beyond the skeleton)', 'State rules'] }
  // Toolkit records are written by `gusta toolkit` alone: their lines ride only in the kit excerpt.
  const TOOLKIT_LINE = /^(?:- kit\b|- Toolkit\b|\| toolkit \|)/
  const requested = names[options.section] ?? [options.section]
  const map = sections(markdown)
  if (!requested.every((name) => map.has(name))) throw new SkillPackageError(`알 수 없는 FORMAT section: ${options.section}`)
  const entries = requested.map((name) => {
    let lines = map.get(name)
    if (['task', 'state', 'report', 'ssot', 'ideation', 'kit'].includes(options.section)) {
      const topic = { task: /task|acceptance|result|touches|base:|st:|dep:|\[v\]/i, state: /STATE|active|inbox|log|push|report/i, report: /report|autopilot|loop/i, ssot: /decision|SSOT|\[o\]|\[x\]|\[\?\]|rev|chg/i, ideation: /ideation|IDEATION|flow/i, kit: TOOLKIT_LINE }[options.section]
      const selected = []
      let keep = false
      for (const line of lines) {
        if (/^\S/.test(line)) keep = topic.test(line) && (options.section === 'kit' || !TOOLKIT_LINE.test(line))
        if (keep) selected.push(line)
      }
      lines = selected
    }
    return { name, text: lines.join('\n').trim() }
  })
  return { schemaVersion: 1, section: options.section, sections: entries }
}
