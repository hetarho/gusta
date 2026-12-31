import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { accountKey, BLOCKING, limitHolds, modelGroup } from './provider-limits.mjs'
import { EFFORTS, parseRun } from './spec-format.mjs'
import { capability, costOrder, familyTier, modelFamily, modelName, SIGNED_OUT_FOR_PROJECTS } from './agent-catalog.mjs'
import { BY_DIFFICULTY, OWN, modelChoice, workModeFromSettings } from './agent-policy.mjs'
import { AGENT_TOOLS, SETTINGS } from './settings.mjs'
import { SCORE_RULE, scoreRoutes, TWO_CLASS_KINDS } from './agent-score.mjs'
import { WORK_KINDS } from './work-ranking.mjs'
import { SkillPackageError } from './errors.mjs'

// Which tool·model·effort a headless session runs on. The CLI decides it from the task's `run:`
// (planned with `gusta agents`) and the SETTINGS `agents` policy, never the model of the session that
// starts it.
// The tool: explicit --provider, else the one of the best score (agent-score, ARCH-52) among those that can run now. A
// coordinator's preference (--prefer) raises the score of what it names, and a task's run: names the class and the
// effort, not the tool.
// Order of the model: explicit --model > the owner's one model for the tool (SETTINGS agents-models) > the
// preference > the task's run: > that of the difficulty, or none at the tool's own setting. Order of the effort: explicit
// --effort > the owner's effort for the role (SETTINGS agents-efforts) > the preference > the task's run: > that of the
// difficulty. It never changes the tool or the model. A reviewer takes the class of its worker's model, else of the
// task's run:, and its own effort in place of the run: (reviewStart). No model call, no I/O: the caller hands in the
// catalog (agentCatalog) or null when it did not read one (then the pin, the choice or the task's run: is taken as written).
// A preference never stops a run: what cannot run now is passed over with its reason. A pinned effort passes over what does
// not take it, while something in scope does.
export const ROUTE_ROLES = ['worker', 'reviewer', 'probe', 'variant', 'scout', 'gaps', 'coordinator']
export const runLabel = (route) => route?.tool ? `${route.tool}${route.account ? `[${route.account}]` : ''}${route.model ? `/${route.model}` : ''}${route.effort ? `@${route.effort}` : ''}` : '-'
// What a report shows: the combination that ran, after the recommendation when they differ.
export const routeLabel = (route) => route?.recommended && route.recommended !== runLabel({ ...route, account: undefined }) ? `${route.recommended} → ${runLabel(route)}` : runLabel(route)
// Where a delegated session without a run: starts on a tool routed by difficulty: a model tier (2 = balanced) and an effort, by its role
// or by the difficulty its coordinator names (normal = the role's own start). leastReviewTier: the least tier of a
// reviewer that takes the tier of what it reviews.
const STARTS = Object.freeze({
  role: Object.freeze({ scout: { tier: 2, effort: 'medium' }, gaps: { tier: 1, effort: 'high' }, variant: { tier: 2, effort: 'high' }, worker: { tier: 3, effort: 'high' }, reviewer: { tier: 3, effort: 'high' } }),
  difficulty: Object.freeze({ simple: { tier: 1, effort: 'high' }, normal: null, hard: { tier: 3, effort: 'high' } }),
  leastReviewTier: 2,
})
const MODE_STARTS = {
  speed: { simple: { tier: 4, effort: 'low' }, normal: { tier: 4, effort: 'medium' }, hard: { tier: 4, effort: 'high' } },
  economy: { simple: { tier: 1, effort: 'medium' }, normal: { tier: 2, effort: 'medium' }, hard: { tier: 3, effort: 'medium' } },
}
export const DIFFICULTIES = Object.keys(STARTS.difficulty)
// null: the role takes no model by difficulty (a coordinator, a probe).
export function startOf(role, difficulty = null, mode = 'auto', retry = false) {
  if (difficulty !== null && !DIFFICULTIES.includes(difficulty)) throw new SkillPackageError(`알 수 없는 난이도: ${difficulty}. ${DIFFICULTIES.join(', ')} 중 선택하세요.`)
  if (role === 'worker' && mode !== 'auto') {
    workModeFromSettings([], mode)
    return retry ? STARTS.difficulty.hard : MODE_STARTS[mode][difficulty ?? 'normal']
  }
  const own = STARTS.role[role] ?? null
  return own && (STARTS.difficulty[difficulty] ?? own)
}
// Where a reviewer starts: the tier of the route it reviews (its worker's, else its task's run:), with the reviewer's
// own effort whatever theirs is. neededTier: the tier the work needs, on a route that ran one above it.
const reviewStart = ({ tool, model, neededTier }) => ({ tier: Math.max(STARTS.leastReviewTier, neededTier ?? familyTier(tool, model).tier), effort: STARTS.role.reviewer.effort })
// A coordinator runs the first allowed tool at its own setting. Its fallbacks after the other tools' own
// settings sit nearest this score, the middle of both scales. It is also the level a tool without one is raised from.
export const DEFAULT_SCORE = capability(2, 'high')

// The kind of work of each scored role while its caller names none. A reviewer and a gap reading are always review.
const KINDS = Object.freeze({ worker: 'code', scout: 'search', variant: 'screen', reviewer: 'review', gaps: 'review' })
// A tool or account alone leaves the starting class open.
function startMode(role, mode = 'auto', pin, rec, preferred = []) {
  const fixed = pin.model || pin.effort || rec || preferred.some(option => option.model || option.effort)
  return role === 'worker' && !fixed ? mode : null
}
// A failed unit retries from the hard auto start, even in economy.
const scoresAbove = (kind, mode, retry) => TWO_CLASS_KINDS.includes(kind) && !(mode === 'economy' && !retry)
const DELEGATED_KINDS = WORK_KINDS.filter((kind) => kind !== 'orchestrate')
// null: the score does not choose the tool for the role (a probe, a coordinator).
function kindOf(role, kind = null) {
  if (kind === null || !Object.hasOwn(KINDS, role) || KINDS[role] === 'review') return KINDS[role] ?? null
  if (!DELEGATED_KINDS.includes(kind)) throw new SkillPackageError(`알 수 없는 작업 종류: ${kind}. ${DELEGATED_KINDS.join(', ')} 중 선택하세요.`)
  return kind
}
// The minimum pace while a caller hands in none.
export const MIN_PACE = Number(SETTINGS['agents-min-pace'].default)

const scoreOf = ({ tool, model, effort }) => tool && model && effort ? capability(familyTier(tool, model).tier, effort) : null
const costOf = ({ tool, model, effort }) => costOrder(familyTier(tool, model).tier, effort)
const same = (a, b) => a.tool === b.tool && (a.model ?? null) === (b.model ?? null) && (a.effort ?? null) === (b.effort ?? null)
// Whether an option may follow the avoided routes: on another tool at their level or above, or on one of
// their tools above it. A tool at its own setting (no score) counts when it is another tool. An avoided route
// without a score sets no level for another tool, and counts as the default one on its own tool.
export function above(avoid) {
  const level = Math.max(...avoid.map((route) => scoreOf(route) ?? -Infinity)), tools = new Set(avoid.map((route) => route.tool))
  const unknown = new Set(avoid.filter((route) => scoreOf(route) === null).map((route) => route.tool))
  return (option) => {
    const score = scoreOf(option)
    if (avoid.some((route) => same(route, option))) return false
    if (!tools.has(option.tool)) return score === null || score >= level
    return score !== null && score > (unknown.has(option.tool) ? Math.max(level, DEFAULT_SCORE) : level)
  }
}
// The order of two lists of numbers, by the first one that differs.
const byKeys = (x, y) => { const index = x.findIndex((value, at) => value !== y[at]); return index < 0 ? 0 : x[index] - y[index] }
// The lower median: the default sits mid-catalog and leans to the cheaper side of a tie.
const median = (scores) => scores.length ? [...scores].sort((a, b) => a - b)[Math.floor((scores.length - 1) / 2)] : null
const toolState = (entry) => entry?.status === SIGNED_OUT_FOR_PROJECTS ? SIGNED_OUT_FOR_PROJECTS : !entry?.installed ? 'not-installed' : entry.loggedIn === false && !entry.accounts?.some(account => account.loggedIn !== false) ? 'not-logged-in' : entry.status !== 'ok' ? 'unknown' : null
// The wanted effort when the model takes it, else its highest one below, else its lowest. No wanted effort
// leaves the tool's own; an unknown list takes it as written.
const fitEffort = (efforts, wanted) => {
  if (!wanted || !efforts) return wanted ?? null
  const known = EFFORTS.filter((effort) => efforts.includes(effort))
  return known.filter((effort) => EFFORTS.indexOf(effort) <= EFFORTS.indexOf(wanted)).at(-1) ?? known[0] ?? null
}
// The model of a tool's list that a named one takes its efforts from: itself, else one of its family. The family tells
// how the model runs, not that the tool has it.
const modelEntry = (entry, model) => {
  const models = entry?.models ?? [], family = modelFamily(entry?.tool, model)
  return models.find((item) => item.model === model) ?? (family ? models.find((item) => modelFamily(entry.tool, item.model) === family) : null) ?? null
}
// Whether an alias of Claude Code stands for a named model: the alias itself with a suffix such as [1m], or a full model
// ID of its family (modelName knows the version of such an ID and leaves any other name as it is).
const aliasTakes = (alias, model) => model.replace(/\[[\w-]+\]$/, '') === alias || (modelName('claude', model) !== model && modelFamily('claude', model) === alias)
// Whether a tool takes a named model by its list: it lists that model, or an alias that stands for it.
const takes = (entry, model) => Boolean(entry?.models?.some((item) => item.model === model || (entry.tool === 'claude' && aliasTakes(item.model, model))))
// The same as far as the list tells: an unread one tells nothing.
const mayTake = (entry, model) => !entry?.models?.length || takes(entry, model)
// Whether delegated sessions on a tool run at its own setting.
const atOwnSetting = (models, tool) => modelChoice(models, tool) === OWN
const named = (pattern) => Object.fromEntries(['tool', 'account', 'family', 'model', 'effort'].filter((key) => pattern[key]).map((key) => [key, pattern[key]]))

// role: worker (a loop unit or a work-group worker), reviewer, probe, variant, scout, gaps (a gap reading), coordinator (a Chat
// conversation, the lobby or the planning agent of a Yammy run: never a model or an effort by difficulty).
// difficulty: simple, normal or hard, in place of the role's start when there is no run:.
// recommended: the task's run: (string or parsed), recovery: a unit recovering that task (blocked,
// split, continuation, gate or CI repair) never drops below what it would get otherwise.
// policy: the resolved SETTINGS agents (agent-policy): its tools, in order, bound pins and run: alike,
// and an option at switchAt or above goes behind the others. usage: { tool or tool/account: percent }, missing = unknown.
// groups: { tool/account: { group id: percent } } (routingGroups), what a model of such a group (modelGroup) is compared by
// in place of the figure of its account. Missing = what usage carries (routingUsage).
// kind: the kind of work (kindOf). ranking: the whole map of workRanking, null = every model counts the same. minPace: the
// setting agents-min-pace, null = its default. They count for the scored roles, with the catalog alone: without it no
// model of another tool is known, and nothing is scored.
// pace, unused: { tool or tool/account: number or null } (routingLimits), read with usage, with those of the groups of
// models as `groups`. The score reads them. Missing = the pace on the catalog's account row, and no unused share.
// fiveHour: { tool or tool/account: percent or null } (routingFiveHour). The score drops an account by it.
// A coordinator runs the first tool of its policy that can run. The score of an orchestrator orders the accounts of that
// tool (ARCH-52), those under the switch before the others. Its caller scores the tools (scoreConversation).
// models: { tool: model, BY_DIFFICULTY or OWN } the owner chose for delegated sessions (modelsFromSettings). A tool
// not named runs by difficulty. At OWN a session gets no model and no effort but those of a pin, of a preference or
// of a worker's run: on the tool it names. It decides the model a tool runs, never which tool runs. Only callers that
// start such a session pass it.
// efforts: { role: effort } the owner set (effortsFromSettings). The role's effort replaces that of the run: and
// of the difficulty on every route, fitted to the model, and never stops a run. A probe takes none.
// agents: a caller's plain tool list instead of a policy; a pin may leave it.
// catalog: { tools, options } from agentCatalog or null.
// explicit: { tool, model, effort, account } the user pinned, the account with its tool; blocked: [{ tool, family?, families?, own?, model?, effort?, reason? }]
// options this run must not take (a usage limit, a sign-in failure); worker: the route under review or the previous work worker's route on recovery.
// avoid: routes whose units on this task ended it unfinished with nothing to show; unless pinned, an
// option on another tool at their level or above, or on their tool above it, runs first (source escalated). A pinned
// effort alone does not keep a preference on them.
// preferred: [{ tool, model?, effort? }] (parsePreferences), what the coordinator would like, in order. A probe and a
// coordinator ignore it. Each one that can run now has its score raised, and of equal ones the earlier runs (source
// preference when one of them won).
// preference, in the answer when there was one: { asked, passed: [{ option, reason }] }, passed being each one up to the
// chosen that does not run as named. The chosen one is there too when the owner's settings or its model change it.
// source: score = the score chose another tool than that of the run:, or than the first one without a run:, or a model one
// class above (the kinds of TWO_CLASS_KINDS). Such a route carries neededTier, the class that the work needs.
// candidates: every usable option (chosen first), the fallback order: one per account (and class) by the score, with `total` and
// `parts` beside its capability `score`, then the other options nearest first. `lastResort` = every account dropped out.
// skipped: also the accounts that dropped out, with low-pace, five-hour-full, nearly-empty or over-switch.
export function routeAgent({ role = 'worker', mode = 'auto', difficulty = null, recommended = null, preferred = [], recovery = false, policy = null, usage = {}, groups = usage.groups ?? {}, pace = {}, unused = {}, fiveHour = null, kind = null, ranking = null, minPace = null, agents = null, catalog = null, models = {}, efforts = {}, explicit = {}, blocked = [], worker = null, avoid = [] } = {}) {
  if (!ROUTE_ROLES.includes(role)) throw new Error(`unknown route role: ${role}`)
  const reviewing = role === 'reviewer', work = kindOf(role, kind)
  const pin = { tool: explicit.tool ?? null, model: explicit.model ?? null, effort: explicit.effort ?? null, account: explicit.account ?? null }
  const pinned = Boolean(pin.tool || pin.model || pin.effort)
  const parsed = typeof recommended === 'string' ? parseRun(recommended) : recommended ?? null
  // A probe, a variant, a scout and a gap reading take no run:: one default, so A/B variants stay comparable.
  const rec = ['worker', 'reviewer'].includes(role) ? parsed : null
  const label = rec ? runLabel(rec) : null
  const reviewed = !reviewing ? null : worker?.tool && worker.model ? worker : rec
  const listedTools = policy?.tools ?? agents ?? []
  const tools = new Map((catalog?.tools ?? []).map((entry) => [entry.tool, entry]))
  const listed = (tool, model) => (tools.get(tool)?.models ?? []).find((entry) => entry.model === model && !entry.superseded)
  const effectiveMode = startMode(role, mode, pin, rec, preferred)
  const modeStart = effectiveMode !== null && effectiveMode !== 'auto'
  // A worker routed by difficulty can move up within a pinned tool, including in auto.
  const canEscalate = !pinned || effectiveMode !== null
  if (effectiveMode !== null && recovery && worker) avoid = [...avoid, worker]
  const retry = recovery || avoid.length > 0
  const roleStart = startOf(role, difficulty, effectiveMode ?? 'auto', retry)
  const start = reviewed ? reviewStart(reviewed) : roleStart
  // The effort of a session whose run: names none, and of every reviewer. Without a catalog it cannot be fitted to a model.
  const startEffort = catalog ? start?.effort : null
  const own = (tool) => !['probe', 'coordinator'].includes(role) && atOwnSetting(models, tool)
  const stateOf = (tool) => {
    const state = toolState(tools.get(tool))
    // Its own setting needs no model list.
    return state === 'unknown' && own(tool) ? null : state
  }
  // Whether a tool leaves the whole run: at its own setting: a reviewer's does, and one with another model pinned, which
  // the effort of the run: was not written for.
  const leavesRun = (tool) => own(tool) && (reviewing || Boolean(pin.model && pin.model !== rec?.model))
  // The effort of a model that was named without one.
  const openEffort = (reviewing ? startEffort : null) ?? rec?.effort ?? startEffort
  const chosenEffort = modeStart && catalog ? startOf(role, difficulty).effort : openEffort
  const chosenModels = new Map(), stale = []
  if (role !== 'probe' && !pin.model) for (const [tool, model] of Object.entries(models)) {
    if (model === BY_DIFFICULTY || model === OWN) continue
    const entry = listed(tool, model)
    if (!catalog || entry) chosenModels.set(tool, { model, effort: pin.effort ?? fitEffort(entry?.efforts, chosenEffort) })
    // A tool that cannot run anyway has no model list to compare with.
    else if ((pin.tool ? pin.tool === tool : listedTools.includes(tool)) && !toolState(tools.get(tool))) stale.push(`${tool}:${model}`)
  }
  // The owner's effort for the role, where no effort is pinned.
  const roleEffort = role === 'probe' || pin.effort ? null : efforts[role] ?? null
  const effortless = new Set()
  // A set effort on a route: fitted to its model. Without a model (the tool's own setting) it is given as set, and left
  // out only when the tool's models are read and none takes it. An unread list takes it as set.
  const withEffort = (route, effort) => {
    const list = catalog ? tools.get(route.tool)?.models ?? [] : []
    if (route.model) return { ...route, effort: fitEffort(list.find((entry) => entry.model === route.model)?.efforts, effort) }
    return { ...route, effort: !list.length || list.some((entry) => entry.efforts?.includes(effort)) ? effort : null }
  }
  const withRoleEffort = (route) => {
    const given = withEffort(route, roleEffort)
    if (!given.model && !given.effort) effortless.add(given.tool)
    return given
  }
  // What an option runs as: its tool's chosen model, else itself, at the role's effort when one is set. At its own setting
  // a tool has an option without a model, and those that a run: or a preference names: a pin stands over both.
  const settle = (option) => {
    const route = { ...option, ...(own(option.tool) ? { model: pin.model ?? option.model ?? null, effort: pin.effort ?? option.effort ?? null } : chosenModels.get(option.tool)) }
    return roleEffort ? withRoleEffort(route) : route
  }
  const exclusions = new Set(policy?.excludedAccounts ?? [])
  const choices = (tool) => (tools.get(tool)?.accounts ?? [{ label: DEFAULT_ACCOUNT }]).filter(account =>
    account.loggedIn !== false && !exclusions.has(accountKey(tool, account.label)) && (!pin.account || tool !== pin.tool || account.label === pin.account))
  const atSwitch = ({ tool, model }, { label, usage: observed }) => {
    const key = accountKey(tool, label), group = modelGroup(tool, model)
    const share = group ? groups[key]?.[group] : usage[key] ?? observed?.percent ?? (label === DEFAULT_ACCOUNT ? usage[tool] : null)
    return typeof share === 'number' && share >= (policy?.switchAt ?? Infinity)
  }
  // The caller's pace, read with its usage, comes before the one the catalog saw when it was built.
  const paceOf = (tool, { label, pace: observed }) => {
    const mine = pace[accountKey(tool, label)], given = mine !== undefined ? mine : label === DEFAULT_ACCOUNT ? pace[tool] : undefined
    const value = given !== undefined ? given : observed
    return Number.isFinite(value) ? value : null
  }
  const fiveHourFull = (tool, { label }) => {
    const key = accountKey(tool, label), share = fiveHour[key] !== undefined ? fiveHour[key] : label === DEFAULT_ACCOUNT ? fiveHour[tool] : null
    return (share ?? 0) >= SCORE_RULE.fiveHourFull
  }
  // What the score counts of an account for a route. A model of a group with its own window has the figures of that window
  // and no five-hour share.
  const figuresOf = (route, account) => {
    const key = accountKey(route.tool, account.label), group = modelGroup(route.tool, route.model)
    if (group) return { pace: pace.groups?.[key]?.[group] ?? null, unused: unused.groups?.[key]?.[group] ?? null, fiveHour: null }
    const own = (figures) => figures?.[key] ?? (account.label === DEFAULT_ACCOUNT ? figures?.[route.tool] : null) ?? null
    return { pace: paceOf(route.tool, account), unused: own(unused), fiveHour: own(fiveHour) }
  }
  const blockOn = (route, account, blocks = blocked) => blocks.find(pattern => (!pattern.account || pattern.account === account.label) && limitHolds(pattern, route))
  // The account a settled route runs on. undefined: none can take it.
  const accountFor = (route, blocks) => {
    const eligible = choices(route.tool).filter(account => !blockOn(route, account, blocks))
    if (role === 'coordinator') {
      const under = eligible.filter(account => !atSwitch(route, account))
      // They all run the same model, so its class makes no difference between them.
      const seats = (under.length ? under : eligible).map(account => ({ tool: route.tool, model: route.model ?? null, tier: null, order: 0, account, ...figuresOf(route, account) }))
      return scoreRoutes(seats, { kind: 'orchestrate', ranking, minPace: minPace ?? MIN_PACE }).ordered[0]?.account
    }
    // The highest pace first; an account without one keeps its place after them (a stable sort). With the five-hour
    // shares a full one goes behind, and accounts past the switch are ordered the same way.
    const rank = account => paceOf(route.tool, account) ?? -Infinity
    const full = account => Number(Boolean(fiveHour) && fiveHourFull(route.tool, account))
    const ordered = list => [...list].sort((a, b) => full(a) - full(b) || rank(b) - rank(a) || 0)[0]
    return ordered(eligible.filter(account => !atSwitch(route, account))) ?? (fiveHour ? ordered(eligible) : eligible[0])
  }
  const pick = option => accountFor(settle(option))
  // Whether a settled route takes the pinned effort as far as the list tells: its model does, or without one any model of
  // its tool.
  const takesPin = ({ tool, model }) => {
    const entry = tools.get(tool), read = model ? [modelEntry(entry, model)].filter(Boolean) : entry?.models ?? []
    return !pin.effort || !read.length || read.some(({ efforts: known }) => known.includes(pin.effort))
  }
  // Whether an option is past the switch, read on the account that would run it. Where none can: on every account its share
  // is, or a limit holds all that counts with it.
  const over = (option) => {
    const route = settle(option), runs = accountFor(route)
    if (runs) return atSwitch(route, runs)
    return choices(route.tool).every(account => atSwitch(route, account) ||
      blocked.some(pattern => (pattern.families || !pattern.family) && !pattern.model && !pattern.effort && (!pattern.account || pattern.account === account.label) && limitHolds(pattern, route)))
  }
  const behind = (a, b) => Number(over(a)) - Number(over(b))
  const demote = (entries) => [...entries].sort(behind)
  const excluded = (tool) => Boolean(policy) && !policy.tools.includes(tool)
  const refused = pin.tool && excluded(pin.tool) ? [{ option: { tool: pin.tool }, reason: 'not-in-policy' }] : []
  const escalate = (candidates, source) => canEscalate ? raise(candidates, source) : [candidates, source]
  const follows = avoid.length ? above(avoid) : () => true
  // A different tool at the failed level is a fallback only when no stronger route can run.
  const failedLevel = Math.max(...avoid.map(route => scoreOf(route) ?? -Infinity))
  let higher = follows
  // A tool at its own setting is not raised by the model of its run:.
  const up = (option) => higher(option) && !(own(option.tool) && avoid.some(({ tool }) => tool === option.tool))
  const raise = (candidates, source) => {
    if (!avoid.length || !candidates.length) return [candidates, source]
    if (modeStart && candidates.some(option => up(option) && scoreOf(option) > failedLevel)) {
      higher = option => follows(option) && scoreOf(option) > failedLevel
    }
    // Nothing above them: the same route again rather than a lower one. A caller that must not repeat it checks above().
    const ordered = [...candidates.filter(up), ...candidates.filter((option) => !up(option))]
    return [ordered, same(ordered[0], candidates[0]) ? source : 'escalated']
  }
  const onAccount = (option, account) => account && (account !== DEFAULT_ACCOUNT || (tools.get(option.tool)?.accounts?.length ?? 0) > 1)
    ? { ...option, account } : option
  // A preference has its account already.
  const withAccount = option => option.account ? option : onAccount(option, pick(option)?.label)
  // The models of a tool one class above the one the work needs, at the effort of the work and at no other. None where the
  // model is fixed: pinned, the owner's one for the tool, or the tool's own setting.
  const twoClasses = scoresAbove(work, effectiveMode, retry) && !pin.model
  const oneAbove = (tool, effort) => twoClasses && !stateOf(tool) && !own(tool) && !chosenModels.has(tool)
    ? offered(tool).filter((entry) => familyTier(tool, entry.model).tier === askedTier + 1 && entry.efforts.includes(effort)).map(({ model }) => ({ tool, model, effort })) : []
  const offClass = ({ tool, model }) => Number(twoClasses && Boolean(model) && familyTier(tool, model).tier !== askedTier)
  // One entry for each account that can run a tool: the first of the tool's options in `chain` that it takes, by `rank`:
  // those that follow the avoided routes (and beside a preference take the difficulty), those that reach the class of a
  // reviewer or the recovery floor, those under the switch. What stands behind by one of these is not scored against the
  // rest. `soft` puts behind, once accounts dropped out: a tool whose models are unread, a class away from the asked one
  // or a stand-in for a blocked combination, a tool that ended with nothing.
  // In the kinds of two classes an account has a second entry one class above, which is neither away nor a stand-in. A tool
  // that a preference names with a model has none, and one named without a model has the preference on both. The first entry
  // is of the class the work needs while the tool lists one that runs, also where the nearest combination is of another
  // class: the class above comes in by the second entry alone, at the effort of the work.
  const seatsOf = (chain, wishes, raised) => {
    const lead = Math.min(...chain.map((option) => lacks.get(option)))
    const seat = (route, account, more) => ({ tool: route.tool, model: route.model ?? null, account: account.label, route, order: order(route.tool),
      tier: route.model ? familyTier(route.tool, route.model).tier : askedTier, ...figuresOf(route, account), ...more })
    const past = (route, account) => Number(atSwitch(route, account))
    const liked = wishes.flatMap(({ route, blocks, index }) => choices(route.tool).filter((account) => !blockOn(route, account, blocks))
      .map((account) => seat(route, account, { wish: index, order: index - preferred.length, rank: [0, chain.length ? lead : 0, past(route, account)], soft: [0, 0, 0] })))
    const workEffort = pin.effort ?? roleEffort ?? wanted?.effort ?? rec?.effort
    const single = new Set(wishes.filter(({ option }) => option.model).map(({ option }) => option.tool))
    // The first model of the class above that each account of a tool takes.
    const higherSeats = (tool, effort, blocks, more) => single.has(tool) ? [] : choices(tool).flatMap((account) => oneAbove(tool, effort)
      .filter((route) => !blockOn(route, account, blocks))
      .map((route) => seat(route, account, { ...more(route, account), neededTier: askedTier }))
      .sort((x, y) => byKeys(x.rank, y.rank)).slice(0, 1))
    const likedAbove = wishes.flatMap(({ option, blocks, index }) => higherSeats(option.tool, pin.effort ?? roleEffort ?? option.effort ?? workEffort, blocks,
      (route, account) => ({ wish: index, order: index - preferred.length, rank: [0, chain.length ? lead : 0, past(route, account)], soft: [0, 0, 0] })))
    // The class of a pinned model or of the owner's one is not asked for, and that of a reviewer is in `rank`. While an
    // account takes the model of the run:, another one of that tool stands behind it.
    const own = available && !over(available) ? settle(available) : null
    const astray = ({ tool, model }) => reviewing || pin.model || !model || chosenModels.has(tool) ? 0
      : own?.tool === tool && own.model !== model ? 1 : Math.abs(familyTier(tool, model).tier - askedTier)
    // An option in place of a nearer combination that is blocked alone (an overload). An effort that is pinned or set for
    // the role leaves no nearer one.
    const away = (route) => Math.abs(scoreOf(route) - target)
    const standsIn = (option, account) => !pin.effort && !roleEffort && scoreOf(option) !== null && blocked.some((block) => block.tool === option.tool && scoreOf(block) !== null &&
      (!block.account || block.account === account.label) && away(block) < away(option))
    const inChain = [...new Set(chain.map(({ tool }) => tool))]
    const plainAbove = inChain.flatMap((tool) => higherSeats(tool, workEffort, blocked, (route, account) => (
      { rank: [raised && !up(route) ? 1 : 0, 0, past(route, account)], soft: [0, 0, raised && avoid.some((tried) => tried.tool === tool) ? 1 : 0] })))
    const plain = inChain.flatMap((tool) => choices(tool).flatMap((account) => chain
      .filter((option) => option.tool === tool && !blockOn(option, account))
      .map((option) => seat(option, account, { rank: [(raised && !up(option)) || (wishes.length && unapplied(option)) ? 1 : 0, lacks.get(option), past(option, account)],
        soft: [stateOf(tool) === 'unknown' ? 1 : 0, astray(option) || Number(standsIn(option, account)), raised && avoid.some((route) => route.tool === tool) ? 1 : 0] }))
      .sort((x, y) => byKeys(x.rank, y.rank) || offClass(x.route) - offClass(y.route)).slice(0, 1)))
    const seats = [...likedAbove, ...liked, ...plainAbove, ...plain]
    return seats.filter((entry, index) => seats.findIndex((other) => other.account === entry.account && same(other.route, entry.route)) === index)
  }
  // The seats of the first rank in the order they run, best first, those of the ranks behind it, and which of the first
  // rank dropped out.
  const rate = (seats) => {
    const ranks = [...new Set(seats.map(({ rank }) => rank.join()))].map((key) => seats.filter(({ rank }) => rank.join() === key)).sort(([x], [y]) => byKeys(x.rank, y.rank))
    const rated = ranks.map((entries) => {
      const { ordered, dropped } = scoreRoutes(entries, { kind: work, ranking, minPace: minPace ?? MIN_PACE, author: reviewing && worker?.tool ? worker : null, preferred: ({ wish }) => wish !== undefined })
      return { dropped, order: ordered[0].lastResort ? ordered : [...ordered.sort((x, y) => byKeys(x.soft, y.soft)), ...dropped] }
    })
    return { first: rated[0].order, later: rated.slice(1).flatMap((entry) => entry.order), dropped: rated[0].dropped }
  }
  const scoredOption = ({ route, account, score: total, parts, lastResort, neededTier }) => ({ ...onAccount({ tool: route.tool, model: route.model ?? null, effort: route.effort ?? null }, account),
    score: scoreOf(route), total, parts, ...(lastResort ? { lastResort } : {}), ...(neededTier ? { neededTier } : {}) })
  // base: the order that holds without the score and without a preference. why: its source.
  const result = (base, why, skipped) => {
    const { judged, chain, source, raised } = prefer(base, why), wishes = judged.filter(({ reason }) => !reason)
    if (!work || !catalog || !(chain.length || wishes.length)) {
      const { score, ...chosen } = chain[0] ?? {}
      return answer(chain.length ? chosen : null, source, chain, skipped, told(judged, chain[0]))
    }
    const { first, later, dropped } = rate(seatsOf(chain, wishes, raised)), best = first[0]
    // Whether the score would have chosen another route without the avoided ones.
    const left = raised && !same(rate(seatsOf(base, wishes, false)).first[0].route, best.route)
    // Behind the first rank the options keep the order they have without the score.
    const at = (route) => { const index = chain.findIndex((option) => same(option, route)); return index < 0 ? chain.length : index }
    const open = chain.filter((option) => ![...first, ...later].some(({ route }) => same(route, option)))
    const behindFirst = [...later.map((entry) => [at(entry.route), scoredOption(entry)]), ...open.map((option) => [at(option), option])].sort(([x], [y]) => x - y)
    const candidates = [...first.map(scoredOption), ...behindFirst.map(([, option]) => option)]
    const { score, total, parts, lastResort, ...chosen } = candidates[0]
    // Why a preference that could run did not: it dropped out, or another one scored higher.
    const lost = (index) => dropped.find(({ wish }) => wish === index)?.reasons[0] ?? 'lower-score'
    // An account that dropped out in one class only still stands with the other.
    const stands = ({ tool, account }) => twoClasses && !best.lastResort && first.some((entry) => entry.tool === tool && entry.account === account && !dropped.includes(entry))
    const out = [...dropped.filter((entry) => (entry.tool !== best.tool || entry.account !== best.account) && !stands(entry)).flatMap(({ tool, account, reasons }) => reasons.map((reason) => ({ option: onAccount({ tool }, account), reason }))),
      ...later.filter((entry) => entry.rank[2] > best.rank[2] && !first.some(({ tool, account }) => tool === entry.tool && account === entry.account) && !skipped.some(({ option, reason }) => option.tool === entry.tool && reason === 'over-switch'))
        .map(({ tool, account }) => ({ option: onAccount({ tool }, account), reason: 'over-switch' }))]
    const once = out.filter((entry, index) => out.findIndex(({ option, reason }) => reason === entry.reason && option.tool === entry.option.tool && option.account === entry.option.account) === index)
    return answer(chosen, best.wish !== undefined ? 'preference' : left ? 'escalated' : scoredSource(chosen, chain[0], source),
      candidates, [...skipped, ...once],
      told(judged.map((wish, index) => ({ ...wish, reason: wish.reason ?? (index === best.wish ? null : lost(index)) })), chosen))
  }
  // The label of a route that no preference named: base is the first option without the score, source its label.
  const scoredSource = (chosen, base, source) => {
    if (!['task', 'default', 'nearest'].includes(source)) return source
    if (available && same(chosen, settle(available))) return 'task'
    if (chosen.neededTier) return 'score'
    if (chosen.tool === base.tool) return source === 'task' ? 'nearest' : source
    return source === 'nearest' && !reviewing ? source : 'score'
  }
  // What the answer says of the preferences: each one before the one that runs, and those that do not run as named. One
  // that the order without a preference runs after all is not passed over.
  const told = (judged, chosen) => {
    if (!judged.length) return null
    const ran = judged.findIndex(({ reason, route }) => !reason || (chosen && route && same(route, chosen)))
    const passed = judged.slice(0, ran < 0 ? judged.length : ran + 1).map((wish, index) => index === ran ? { ...wish, reason: null } : wish).filter(({ reason, changed }) => reason ?? changed)
    return { asked: preferred, passed: passed.map(({ option, reason, changed }) => ({ option, reason: reason ?? changed })) }
  }
  const answer = (chosen, source, candidates, skipped, preference) => ({ role, ...(mode !== 'auto' ? { mode } : {}), chosen: chosen ? withAccount(chosen) : null,
    source: chosen && own(chosen.tool) && !chosen.model && ['task', 'default', 'nearest'].includes(source) ? 'own' : chosenModels.has(chosen?.tool) && ['task', 'default'].includes(source) ? 'setting' : source,
    ...(work ? { kind: work } : {}), recommended: label, score: chosen ? scoreOf(chosen) : null, candidates: candidates.map(withAccount), skipped,
    ...(preference ? { preference } : {}), ...warningOf(chosen) })
  const warningOf = (chosen) => {
    const warnings = [
      ...(stale.length ? [`agents-models의 ${stale.join(', ')}은 도구가 지금 제공하는 모델이 아니어서 무시합니다. gusta agents로 모델을 확인하고 설정을 고치세요.`] : []),
      ...(chosen && !chosen.model && effortless.has(chosen.tool) ? [`agents-efforts의 ${role}:${roleEffort}는 ${chosen.tool}의 어느 모델도 받지 않아 에포트 없이 돌립니다. gusta agents로 에포트를 확인하고 설정을 고치세요.`] : [])]
    return warnings.length ? { warning: warnings.join(' ') } : {}
  }
  const blockOf = (route, blocks) => choices(route.tool).map(account => blockOn(route, account, blocks)).find(Boolean)
  const isBlocked = (option) => !pick(option)
  const withPin = (tool) => ({ tool, model: pin.model, effort: pin.effort })
  // A named difficulty would change nothing on a tool that runs at its own setting without a model, so its caller refuses
  // that route: it is no option beside a preference, and a preference must not bring it about.
  const unapplied = ({ tool, model }) => Boolean(difficulty) && own(tool) && !model && !toolState(tools.get(tool))
  // What a preference runs as, { route, account, blocks, changed? }, or the reason why it cannot run now. blocks: what
  // holds its accounts. changed: why it does not run as named.
  const wishRoute = ({ tool, model, effort }, chain) => {
    if (pin.tool || pin.model) return { reason: 'pinned' }
    if (!listedTools.includes(tool)) return { reason: 'not-in-policy' }
    if (!catalog) return { reason: 'catalog-unread' }
    const state = toolState(tools.get(tool)), set = chosenModels.has(tool)
    if (state && state !== 'unknown') return { reason: state }
    const entry = model && !set ? listed(tool, model) : null
    if (model && !set && !entry) return { reason: 'model-unavailable' }
    // Without a model: the route its tool gets without the preference. When it gets none, all its options are blocked, and
    // one of them says why. A tool without options, as one whose models are unread, has its own setting.
    // In the kinds of two classes that route is of the class the work needs, where one stands no lower than the first.
    const ofTool = (option) => option.tool === tool, shut = usable.find(ofTool), first = chain.find(ofTool)
    const inClass = first && offClass(first) ? chain.find((option) => ofTool(option) && !offClass(option) && up(option) === up(first) && lacks.get(option) === lacks.get(first) && over(option) === over(first)) : null
    let route = entry ? { tool, model, effort: pin.effort ?? (own(tool) ? null : fitEffort(entry.efforts, openEffort)) }
      : inClass ?? first ?? settle(shut ? { ...shut, effort: pin.effort ?? shut.effort } : withPin(tool))
    route = { tool, model: route.model ?? null, effort: route.effort ?? null }
    if (roleEffort) route = withRoleEffort(route)
    else if (effort && !pin.effort) route = withEffort(route, effort)
    // With the route: where nothing takes the pinned effort, the order behind may run it after all.
    if (!takesPin(route)) return { reason: 'effort-unsupported', route }
    if (unapplied(route)) return { reason: 'difficulty-unapplied' }
    // A tool-wide effort-unsupported speaks of the model that the tool runs without the preference.
    const blocks = entry ? blocked.filter(({ reason }) => reason !== 'effort-unsupported') : blocked, account = accountFor(route, blocks)
    if (!account) return { reason: choices(tool).length ? blockOf(route, blocks)?.reason ?? 'blocked' : 'not-in-policy' }
    const changed = model && model !== route.model ? 'agents-models' : !effort || effort === route.effort ? null
      : roleEffort ? 'agents-efforts' : pin.effort ? 'pinned' : 'effort-unsupported'
    return { route, account, blocks, changed }
  }
  // The preferences as read now, in order, each with its reason when it cannot run, and the order behind them: { judged,
  // chain, source, raised }. base, why: the order without one and its source. raised: whether one of these follows the
  // avoided routes, and then such ones go first. One that does not follow them is passed over, and then the order behind it follows them as well, whatever
  // effort is pinned. One past the switch is passed over while another that follows is not. The order behind them has only
  // the options that take the difficulty, while there is one.
  const prefer = (all, why) => {
    const plain = { judged: [], chain: all, source: why, raised: avoid.length > 0 && canEscalate && all.some(up) }
    if (!preferred.length || !work) return plain
    const others = all.filter((option) => !unapplied(option)), base = others.length ? others : all
    const read = preferred.map((option, index) => ({ option, index, ...wishRoute(option, base) }))
    const able = read.filter(({ reason }) => !reason)
    // With no order behind them the next preference is the only other option: one that differs, else the same again.
    const rules = others.length ? [higher] : [higher, (route) => !avoid.some((tried) => same(tried, route))]
    const follows = rules.find((rule) => others.length || able.some(({ route }) => rule(route))) ?? (() => true)
    // Read on the account that would run it: an account under the switch comes first, so one past it says that none is left.
    const past = ({ route, account }) => atSwitch(route, account)
    const under = [...others.filter(up).map((route) => ({ route, account: accountFor(route) })), ...able.filter(({ route }) => follows(route))].some((next) => next.account && !past(next))
    const judged = read.map((wish) => ({ ...wish, reason: wish.reason ?? (!follows(wish.route) ? 'avoided' : under && past(wish) ? 'over-switch' : null) }))
    const following = base.some(up) || judged.some(({ reason }) => !reason)
    if (!judged.some(({ reason }) => reason === 'avoided')) return { judged, chain: base, source: why, raised: avoid.length > 0 && canEscalate && following }
    const [chain, source] = raise(base, why)
    return { judged, chain, source, raised: following }
  }
  if (!catalog) {
    // Taken as written: the pin or the task's run:, then (unless a tool is pinned) the other allowed
    // tools at their own setting.
    const first = pin.tool ?? rec?.tool ?? null
    const planned = rec?.tool === first ? rec : null
    const written = leavesRun(first) ? null : planned
    const asked = { tool: first, model: pin.model ?? written?.model ?? null, effort: pin.effort ?? written?.effort ?? null }, bare = withPin(first)
    // At its own setting a tool goes on without the model of its run: when only that one is at a limit or past the switch.
    const alone = !pin.model && written && own(first) && !isBlocked(bare)
    const left = alone && isBlocked(asked) ? blockOf(settle(asked))?.reason ?? 'blocked' : alone && over(asked) && !over(bare) ? 'over-switch' : null
    const head = first && !excluded(first) ? [settle(left ? bare : asked)] : []
    const all = demote([...head, ...(pin.tool ? [] : listedTools.filter((tool) => tool !== first).map(withPin).map(settle))])
    const outside = planned && excluded(planned.tool)
    const closed = outside && !pin.tool ? [{ option: planned, reason: 'not-in-policy' }] : refused
    if (!all.length) return result([], 'none', closed.length ? closed : [{ option: {}, reason: 'no-tool' }])
    const skipped = [...closed, ...(head.length && left ? [{ option: planned, reason: left }] : []), ...all.filter(isBlocked).map((option) => ({ option, reason: blockOf(settle(option))?.reason ?? 'blocked' }))]
    const open = all.filter((option) => !isBlocked(option)).map((option) => ({ ...option, score: scoreOf(option) }))
    if (!open.length) return result([], 'none', skipped)
    const [candidates, source] = escalate(open, pinned ? 'explicit' : !rec ? 'default' : outside ? 'not-in-policy' : same(open[0], head[0]) ? 'task' : 'nearest')
    if (head.length && planned && over(head[0]) && !isBlocked(head[0]) && candidates[0].tool !== planned.tool) skipped.unshift({ option: planned, reason: 'over-switch' })
    return result(candidates, source, skipped)
  }
  const order = (tool) => listedTools.includes(tool) ? listedTools.indexOf(tool) : AGENT_TOOLS.length
  let scope = pin.tool ? (excluded(pin.tool) ? [] : [pin.tool]) : listedTools
  // A model pinned without its tool narrows the scope to the tools that list it, for a reviewer to every tool that takes
  // it. Which of them can run now is asked after that.
  const takers = pin.model && !pin.tool ? scope.filter((tool) => reviewing ? takes(tools.get(tool), pin.model) : listed(tool, pin.model)) : []
  if (takers.length) scope = takers
  // A reviewer's named model never goes to a tool whose list lacks it, also when that leaves no tool.
  const lacking = reviewing && pin.model ? scope.filter((tool) => !mayTake(tools.get(tool), pin.model)) : []
  scope = scope.filter((tool) => !lacking.includes(tool))
  const skipped = [...refused, ...lacking.map((tool) => ({ option: { tool, model: pin.model }, reason: 'model-unavailable' })), ...scope.filter(stateOf).map((tool) => ({ option: { tool }, reason: stateOf(tool) }))]
  const ready = scope.filter((tool) => !stateOf(tool))
  // The effort of the start as the pinned model takes it on a tool. null = the tool lists no model of its family.
  const pinnedEffort = (tool) => {
    const entry = modelEntry(tools.get(tool), pin.model)
    return entry ? fitEffort(entry.efforts, start.effort) : null
  }
  // The models a tool offers now, as the catalog prefers them within a class: a known one, then by the tool's priority.
  const offered = (tool) => (tools.get(tool)?.models ?? []).filter((entry) => !entry.superseded)
    .sort((a, b) => Number(b.known) - Number(a.known) || (a.priority ?? Infinity) - (b.priority ?? Infinity) || 0)
  const asPinned = ({ tool, model }) => settle({ tool, model: pin.model ?? model ?? null, effort: pin.effort })
  // A pinned effort goes only to what takes it, while a tool in scope has that and no more than a limit holds it: then the
  // run waits for the reset. Where nothing takes it, it goes as written.
  const lasting = blocked.filter(({ reason }) => !BLOCKING.includes(reason))
  const strict = Boolean(pin.effort) && ready.some((tool) => (own(tool) ? [{ tool }] : offered(tool).map(({ model }) => ({ tool, model })))
    .some((option) => takesPin(asPinned(option)) && accountFor(asPinned(option), lasting)))
  const fits = (option) => !strict || takesPin(asPinned(option))
  // The catalog keeps one model of a tool per class and effort. Where the models count in groups, one of the other group
  // stands right behind it (rank), so that a full group hides no model that can run. An option without a model is a saved
  // combination, which runs as it is.
  const withPeer = (option) => {
    if (!option.model) return [option]
    const { tool, model, effort } = option, group = modelGroup(tool, model), { tier } = familyTier(tool, model)
    const peer = offered(tool).find((entry) => modelGroup(tool, entry.model) !== group && familyTier(tool, entry.model).tier === tier && entry.efforts.includes(effort))
    return peer ? [option, { tool, model: peer.model, effort, score: option.score, cost: option.cost, rank: 1 }] : [option]
  }
  // A reviewer has one option per model: at the start's effort, or the nearest that model takes. A pinned effort and the
  // owner's one for the role replace it later. The options come from the models themselves: of two with the same class
  // and effort the catalog keeps one, and that one may be blocked. rank: the one it keeps goes first. near: the score of
  // the option of its class whose effort is nearest the start's. A class stands where that one does, and it goes first.
  const reviewOptions = (tool) => {
    const routes = pin.model ? [{ tool, model: pin.model, effort: pinnedEffort(tool) }]
      : offered(tool).map(({ model, efforts }) => ({ tool, model, effort: fitEffort(efforts, start.effort) })).filter((route) => route.effort && fits(route))
    const tierOf = ({ model }) => familyTier(tool, model).tier
    const free = routes.filter((route) => !isBlocked({ ...route, effort: pin.effort ?? route.effort }))
    return routes.map((route, rank) => ({ ...route, score: scoreOf(route), cost: costOf(route), rank,
      near: capability(tierOf(route), fitEffort(free.filter((peer) => tierOf(peer) === tierOf(route)).map(({ effort }) => effort), start.effort)) }))
  }
  // A conversation runs the model its owner chose, else the tool's own setting, which counts with the tool's own models:
  // room for the models of another group is none for it.
  const counts = ({ tool, model }) => role !== 'coordinator' || !modelGroup(tool, model)
  // A tool at its own setting has that one option, of unknown capability.
  const usable = [...(reviewing ? ready.filter((tool) => !own(tool)).flatMap(reviewOptions)
    : (catalog.options ?? []).filter((option) => ready.includes(option.tool) && !own(option.tool)).flatMap(withPeer).filter(counts)),
    ...ready.filter(own).map((tool) => ({ ...withPin(tool), score: null, cost: 0 }))].filter(fits)
  skipped.push(...ready.filter((tool) => !usable.some((option) => option.tool === tool) && !fits({ tool })).map((tool) => ({ option: { tool, effort: pin.effort }, reason: 'effort-unsupported' })))
  for (const pattern of blocked) if (usable.some((option) => limitHolds(pattern, settle(option))) || ready.some((tool) => limitHolds(pattern, settle(withPin(tool))))) skipped.push({ option: named(pattern), reason: pattern.reason ?? 'blocked' })
  const open = usable.filter((option) => !isBlocked(option))
  // The recommendation runs as written when its tool may run, is signed in and lists that model and effort. At its own
  // setting the tool still comes first when only that model or effort cannot run.
  let available = null, why = null
  if (rec) {
    const atOwn = own(rec.tool), bare = withPin(rec.tool), runs = leavesRun(rec.tool) ? bare : rec
    // With a choice for its tool the run:'s own model does not run and need not be listed.
    const model = listed(rec.tool, rec.model), replaced = runs === bare || chosenModels.has(rec.tool)
    const closed = pin.tool && rec.tool !== pin.tool ? 'pinned-tool' : excluded(rec.tool) || (!pin.tool && !listedTools.includes(rec.tool)) ? 'not-in-policy' : stateOf(rec.tool)
    why = closed ?? (!replaced && !model ? 'model-unavailable' : !replaced && !model.efforts.includes((atOwn && pin.effort) || rec.effort) || !fits(runs) ? 'effort-unsupported'
      : isBlocked(runs) ? (atOwn && blockOf(settle(runs))?.reason) || 'blocked' : null)
    if (why) skipped.unshift({ option: rec, reason: why })
    if (!why) available = atOwn ? settle(runs) : { ...rec, score: scoreOf(rec) }
    else if (atOwn && !closed && !isBlocked(bare) && fits(bare)) available = settle(bare)
    if (atOwn && available?.model) available.score = scoreOf(available)
  }
  const other = reviewing && worker?.tool && scope.length > 1 ? (option) => option.tool !== worker.tool : () => false
  // No run: (and no complete route of a worker): each ready tool at its combination nearest the start (a
  // coordinator: at its own setting), in agents order (a reviewer's other tool first), then the other
  // combinations nearest that score. The probe keeps its own rule below: the cheapest combination.
  const defaulted = !rec && role !== 'probe' && !(reviewing && scoreOf(worker ?? {}) !== null)
  // A pinned effort moves the start and leaves its model tier. It does not move a reviewer's, whose options stand at
  // the effort of the start.
  const wanted = (defaulted || reviewing) && start ? { tier: start.tier, effort: (reviewing ? null : pin.effort) ?? start.effort } : null
  // The class the work asks for: that of the start, else that of the run:. A tie of the distance goes to it.
  const askedTier = wanted?.tier ?? (rec ? familyTier(rec.tool, rec.model).tier : null)
  const target = wanted ? capability(wanted.tier, wanted.effort) : defaulted ? DEFAULT_SCORE : rec ? scoreOf(rec) : median(usable.map((option) => option.score))
  const floor = recovery && target !== null && !defaulted && !reviewing ? target : -Infinity
  // An unknown capability is the tool's own level: never below the floor and at no distance from the target.
  const known = (option) => typeof option.score === 'number'
  // How far an option stays under what it has to reach. A reviewer: the tiers its model misses, whatever the score.
  const lack = (option) => reviewing ? option.model ? Math.max(0, wanted.tier - familyTier(option.tool, option.model).tier) : 0
    : known(option) && option.score < floor ? 1 : 0
  // The run: goes first as written. A reviewer takes only its tool, and only where no worker's tool is known.
  const planned = (option) => reviewing ? !worker?.tool && option.tool === rec?.tool : Boolean(available) && same(option, available)
  // The floor first, then usage: an option past switchAt yields even the other-tool review and the run:.
  const key = (option) => role === 'probe'
    ? [over(option) ? 1 : 0, order(option.tool), option.cost, -option.score, option.rank ?? 0]
    : [lack(option), over(option) ? 1 : 0, other(option) ? 0 : 1, planned(option) ? 0 : 1,
        known(option) ? Math.abs((option.near ?? option.score) - (target ?? option.score)) : 0,
        askedTier !== null && option.model && familyTier(option.tool, option.model).tier !== askedTier ? 1 : 0,
        known(option) ? Math.abs(option.score - (option.near ?? option.score)) : 0, option.cost, order(option.tool), option.rank ?? 0]
  const compare = (a, b) => {
    return byKeys(key(a), key(b)) || a.tool.localeCompare(b.tool) || (a.model ?? '').localeCompare(b.model ?? '')
  }
  // The recommended model may be one the catalog folded into another of its tier: it still runs as written. It is no
  // option of a reviewer, whose blocked ones are left out below, at the effort they would run at.
  // At its own setting a tool has the run:'s combination in place of the one without a model, unless only that one is
  // under the switch.
  const instead = available?.model && own(rec.tool) && (!over(available) || over(withPin(rec.tool)))
  const others = instead ? open.filter((option) => option.tool !== rec.tool) : open
  const pool = reviewing ? usable : available && !others.some((option) => same(option, available)) ? [...others, { ...available, cost: costOf(available) }] : others
  const ordered = [...pool].sort(compare)
  const candidates = []
  // One tool's first route: a pinned model at the effort its list (or its family's) takes, else the
  // combination nearest the start, else (nothing listed) the tool's own setting. A blocked one is left
  // out, so the next tool's start comes before another combination of this tool.
  const first = (tool) => {
    if (!wanted || own(tool)) return withPin(tool)
    if (pin.model) return { ...withPin(tool), effort: pin.effort ?? pinnedEffort(tool) }
    const options = usable.filter((option) => option.tool === tool).sort(compare)
    if (!options.length) return withPin(tool)
    const nearest = (pin.effort && !reviewing && (options.find((option) => option.effort === pin.effort) ??
      options.find((option) => familyTier(tool, option.model).tier === wanted.tier))) || options[0]
    return { tool, model: nearest.model, effort: pin.effort ?? nearest.effort }
  }
  // What each candidate's option lacks: a chosen model stands for the option that brought its tool in.
  const lacks = new Map()
  const add = (option, asked = option, missing = lack(option)) => {
    const next = settle(asked)
    if (isBlocked(next) || (strict && !takesPin(next)) || candidates.some((entry) => same(entry, next))) return
    const candidate = { ...next, score: scoreOf(next) }
    lacks.set(candidate, missing)
    candidates.push(candidate)
  }
  if (defaulted) [...ready].sort((a, b) => (other({ tool: a }) ? 0 : 1) - (other({ tool: b }) ? 0 : 1)).forEach((tool) => add(first(tool)))
  // A pinned model takes the effort of an option as far as its list goes.
  const effortOf = ({ tool, effort }) => pin.effort ?? (pin.model ? fitEffort(modelEntry(tools.get(tool), pin.model)?.efforts, effort) : effort)
  for (const option of ordered) add(option, { tool: option.tool, model: pin.model ?? option.model, effort: effortOf(option) })
  // First routes precede the explicit combinations, so the floor, usage and the other tool order the two groups
  // together (stable sorts, the last rule first).
  if (defaulted) candidates.sort((a, b) => Number(other(b)) - Number(other(a)))
  // A tool whose models could not be read still runs, behind the readable ones: also the author's, and also one
  // without the class of a reviewer. A coordinator's runs at its own setting like every tool of its.
  const least = lacks.size ? Math.min(...lacks.values()) : 0
  if (defaulted) scope.filter((tool) => stateOf(tool) === 'unknown').forEach((tool) => add(first(tool), undefined, least))
  if (!candidates.length) return result([], 'none', skipped)
  if (defaulted) candidates.sort((a, b) => lacks.get(a) - lacks.get(b) || behind(a, b))
  const [chain, source] = escalate(candidates, pinned ? 'explicit' : !rec ? 'default' : why === 'not-in-policy' ? why : available && same(candidates[0], settle(available)) ? 'task' : 'nearest')
  if (available && over(available) && (chain[0].tool !== rec.tool || !over(chain[0]))) skipped.unshift({ option: rec, reason: 'over-switch' })
  return result(chain, source, skipped)
}

// The route of a run that names its tool (--provider) under the default policy. That tool runs whatever the
// catalog says of it (not installed, signed out, no model list): the catalog only fills in the model and the
// effort. A list whose every model that could run is at a limit holds the tool too. read() is called when the tool
// is not at its own setting, there is no run: to take as written (a reviewer takes none) and the pin leaves one of the
// two open, when the owner's effort for the role (agents-efforts) applies, and when the pin takes the model of a run: on
// the tool without its effort or its effort without its model. A run: of a kind of two classes is read too: the model one
// class above runs when its score is higher, and on another tool than that of the run: the catalog fills in both classes.
// The effort is checked against the tool's list and never
// changes the tool or the model of the route as written, but for the model of a run:, which nobody pinned: the tool goes on
// without one that does not take the pinned effort, and at its own setting without one that the list lacks. A reviewer's
// named model that the tool's list lacks gets no route.
export async function routeNamed(options, read) {
  const { role = 'worker', kind = null, recommended = null, explicit = {}, models = {}, efforts = {}, blocked = [] } = options
  const planned = typeof recommended === 'string' ? parseRun(recommended) : recommended
  const roleEffort = role !== 'probe' && !explicit.effort && Boolean(efforts[role])
  const atOwn = atOwnSetting(models, explicit.tool)
  // The pin leaves the run: on this tool its model at another effort, or hands its effort to another model.
  const onRun = role !== 'reviewer' && planned?.tool === explicit.tool
  const refitted = onRun && (explicit.model ? !atOwn && !explicit.effort && explicit.model !== planned.model : explicit.effort && explicit.effort !== planned.effort)
  const effectiveMode = startMode(role, options.mode, explicit, planned, options.preferred)
  const twoClasses = !explicit.model && modelChoice(models, explicit.tool) === BY_DIFFICULTY && scoresAbove(kindOf(role, kind), effectiveMode, options.recovery || options.avoid?.length)
  const written = (planned && role !== 'reviewer' && (onRun || !twoClasses)) || atOwn || (explicit.model && explicit.effort)
  const catalog = written && !roleEffort && !refitted && !twoClasses ? null : await read()
  const filled = catalog ? routeAgent({ ...options, catalog }) : null, listed = catalog?.tools.find((entry) => entry.tool === explicit.tool)
  const refused = role === 'reviewer' && explicit.model && catalog && !mayTake(listed, explicit.model)
  if (!written) {
    const limited = () => catalog && routeAgent({ ...options, catalog, blocked: blocked.filter(({ reason }) => !BLOCKING.includes(reason)) }).chosen
    return filled?.chosen || refused || limited() ? filled : routeAgent({ ...options, catalog: null })
  }
  if (onRun && !explicit.model && !toolState(listed)) {
    const entry = listed.models.find(({ model, superseded }) => model === planned.model && !superseded)
    if (entry ? explicit.effort && !entry.efforts.includes(explicit.effort) : atOwn) return filled
  }
  if (filled?.chosen?.neededTier) return filled
  const asWritten = routeAgent({ ...options, catalog: null })
  const kept = filled?.chosen && asWritten.chosen && filled.chosen.tool === asWritten.chosen.tool && (filled.chosen.model ?? null) === (asWritten.chosen.model ?? null)
  return kept ? filled : asWritten
}

// What a unit that was no attempt leaves of its route for the unit that goes on with its work (ARCH-56).
export const heldRoute = (route, prefer = null) => route ? { tool: route.tool, account: route.account ?? null, model: route.model ?? null, effort: route.effort ?? null,
  source: route.source ?? null, recommended: route.recommended ?? null, kind: route.kind ?? null, prefer: prefer ?? null } : null
// A new answer with that route in front, while the choices behind it are the same and the policy and the limits still
// let it run. The scores alone move no work that was cut. Else the answer as it is.
export function keepRoute(routed, held, prefer = null) {
  if (!held || !routed.chosen || ['recommended', 'kind'].some((key) => (routed[key] ?? null) !== held[key]) || (prefer ?? null) !== held.prefer) return routed
  const on = (option) => option.tool === held.tool && (option.account ?? null) === held.account
  const index = routed.candidates.findIndex((option) => on(option) && same(option, held))
  // An account that is past the switch or dropped out of the score is named among the skipped ones.
  const out = routed.skipped.some(({ option }) => on(option) && (!option.model || option.model === held.model) && (!option.effort || option.effort === held.effort))
  if (index < 1 || out) return routed
  const { score, total, parts, lastResort, ...chosen } = routed.candidates[index]
  return { ...routed, chosen, source: held.source, score, candidates: [routed.candidates[index], ...routed.candidates.toSpliced(index, 1)] }
}

// The route a dispatch record, manifest and job carry: what ran and why, with the parts of its own score.
export const routeRecord = (route) => route.chosen ? { ...route.chosen, ...(route.mode ? { mode: route.mode } : {}), source: route.source, recommended: route.recommended,
  ...(route.kind ? { kind: route.kind } : {}), ...(route.candidates?.[0]?.parts ? { parts: route.candidates[0].parts } : {}),
  ...(route.preference ? { preference: route.preference } : {}), ...(route.warning ? { warning: route.warning } : {}) } : null
