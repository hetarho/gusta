import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { routeAgent, routeNamed, routeRecord, routeLabel, runLabel, DEFAULT_SCORE } from '../src/agent-route.mjs'
import { EFFORT_ROLES, effortsFromSettings, modelsFromSettings, parsePreferences, preferencesOf, resolvePolicy } from '../src/agent-policy.mjs'
import { activeLimits, limitBlocks, limitStore, routingLimits, routingUsage } from '../src/provider-limits.mjs'

// Two signed-in tools: Claude's aliases at low..max, a Codex catalog of four families at low..xhigh.
const CLAUDE = { installed: true, loggedIn: true, models: ['haiku', 'sonnet', 'opus', 'fable'].map((model) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: null })) }
const CODEX = { installed: true, loggedIn: true, models: ['luna-mini', 'terra', 'sol', 'astra'].map((model, priority) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh'], context: 272000, priority })) }
const catalog = (agents, probes = {}) => buildCatalog({ claude: CLAUDE, codex: CODEX, ...probes }, agents)
const BOTH = ['claude', 'codex'], ALL = [...BOTH, 'agy']
const AGY = { installed: true, loggedIn: true, models: [{ model: 'gemini-neon', efforts: ['low', 'high'], context: null }] }
const policy = (tools, switchAt = 90) => ({ tools, switchAt })
const label = (route) => runLabel(route.chosen)
// Equal scores follow the order of the policy: with Codex first a run: on it stays there.
const CODEX_FIRST = ['codex', 'claude']
// The parts of a route with no figures, no ranking and no preference: an account without a pace counts as even use.
const EVEN = { performance: 1, room: 0.85 + (1.15 - 0.85) * (100 / 7 - 7) / (21 - 7), independence: 1, keeping: 1, preference: 1 }
const ACCOUNTS = ['default', 'backup', 'spare'].map((name) => ({ label: name, loggedIn: true }))

test('우선순위: 명시 지정 > 태스크 run: > 기본값, 명시 --provider는 그 도구로 고정한다', () => {
  const agents = CODEX_FIRST
  const task = routeAgent({ agents, catalog: catalog(agents), recommended: 'codex/sol@high' })
  assert.deepEqual([label(task), task.source, task.recommended, task.score], ['codex/sol@high', 'task', 'codex/sol@high', 9])
  assert.deepEqual(routeRecord(task), { tool: 'codex', model: 'sol', effort: 'high', source: 'task', recommended: 'codex/sol@high', kind: 'code', parts: EVEN })
  // A pinned tool keeps the task's capability on that tool; a pinned model/effort overrides the field.
  const pinned = routeAgent({ agents, catalog: catalog(agents), recommended: 'codex/sol@high', explicit: { tool: 'claude' } })
  assert.deepEqual([label(pinned), pinned.source, pinned.skipped[0].reason], ['claude/opus@high', 'explicit', 'pinned-tool'])
  assert.ok(pinned.candidates.every((option) => option.tool === 'claude'))
  assert.equal(label(routeAgent({ agents, catalog: catalog(agents), recommended: 'codex/sol@high', explicit: { effort: 'low' } })), 'codex/sol@low')
  // A tool pinned outside agents still runs (the person named it).
  assert.equal(label(routeAgent({ agents: ['codex'], catalog: catalog(['codex']), explicit: { tool: 'claude', model: 'opus', effort: 'max' } })), 'claude/opus@max')
  // Without a catalog the pin or the task's run: is taken as written.
  const trusted = routeAgent({ recommended: 'claude/sonnet@high', explicit: { tool: 'claude' } })
  assert.deepEqual([label(trusted), trusted.source], ['claude/sonnet@high', 'explicit'])
  assert.deepEqual([label(routeAgent({ recommended: 'claude/sonnet@high' })), routeAgent({ recommended: 'claude/sonnet@high' }).source], ['claude/sonnet@high', 'task'])
  assert.deepEqual([label(routeAgent({ explicit: { tool: 'codex' }, recommended: 'claude/sonnet@high' })), routeAgent({}).source], ['codex', 'none'])
})

test('쓸 수 없는 추천은 score가 가장 가까운 allowed 조합으로 바꾸고, 같으면 싼 쪽·agents 순서다', () => {
  // Outside the list: the nearest score among the allowed tools.
  const outside = routeAgent({ agents: ['claude'], catalog: catalog(['claude']), recommended: 'codex/sol@high' })
  assert.deepEqual([label(outside), outside.source, outside.skipped[0]], ['claude/opus@high', 'not-in-policy', { option: { tool: 'codex', model: 'sol', effort: 'high' }, reason: 'not-in-policy' }])
  // Not signed in: the tool is skipped as a whole.
  const signedOut = routeAgent({ agents: BOTH, catalog: catalog(BOTH, { codex: { ...CODEX, loggedIn: false } }), recommended: 'codex/terra@xhigh' })
  assert.deepEqual([label(signedOut), signedOut.skipped], ['claude/sonnet@xhigh', [{ option: { tool: 'codex', model: 'terra', effort: 'xhigh' }, reason: 'not-logged-in' }, { option: { tool: 'codex' }, reason: 'not-logged-in' }]])
  // An effort the model does not take (Claude has no ultra): the nearest score (sol@max = 11 = astra@medium).
  const effort = routeAgent({ agents: ['codex'], catalog: catalog(['codex']), recommended: 'codex/sol@max' })
  assert.deepEqual([label(effort), effort.skipped[0].reason], ['codex/astra@medium', 'effort-unsupported'])
  assert.equal(routeAgent({ agents: ['claude'], catalog: catalog(['claude']), recommended: 'claude/opus@ultra' }).skipped[0].reason, 'effort-unsupported')
  // A model the catalog does not list (a full model ID): its family's score.
  assert.equal(label(routeAgent({ agents: ['claude'], catalog: catalog(['claude']), recommended: 'claude/claude-opus-9@high' })), 'claude/opus@high')
  // Equal distance: cheaper first, then the agents order.
  assert.equal(label(routeAgent({ agents: ['codex', 'claude'], catalog: catalog(['codex', 'claude']), recommended: 'codex/unknown@low' })), 'codex/luna-mini@low')
  // candidates: every usable option nearest first, the fallback order (chosen first).
  const order = routeAgent({ agents: BOTH, catalog: catalog(BOTH), recommended: 'claude/sonnet@high' })
  assert.deepEqual(order.candidates.slice(0, 3).map(runLabel), ['claude/sonnet@high', 'codex/terra@high', 'claude/sonnet@medium'])
  assert.equal(order.candidates.length, 36)
  // blocked (a usage limit, U4) moves to the next candidate and says why.
  const blocked = routeAgent({ agents: BOTH, catalog: catalog(BOTH), recommended: 'claude/sonnet@high', blocked: [{ tool: 'claude', reason: 'usage-limit' }] })
  assert.deepEqual([label(blocked), blocked.source, blocked.skipped.map((entry) => entry.reason)], ['codex/terra@high', 'nearest', ['blocked', 'usage-limit']])
  const none = routeAgent({ agents: ['claude'], catalog: catalog(['claude']), blocked: [{ tool: 'claude' }] })
  assert.deepEqual([none.chosen, none.source, none.candidates], [null, 'none', []])
})

test('추천이 없으면 agents 첫 도구를 역할의 시작 조합으로; 폴백은 다른 도구의 시작 조합, 그다음 그 score에 가까운 조합', () => {
  const claude = routeAgent({ agents: ['claude'], catalog: catalog(['claude']) })
  assert.deepEqual([claude.chosen, claude.source, claude.score, claude.recommended], [{ tool: 'claude', model: 'opus', effort: 'medium' }, 'default', 8, null])
  assert.deepEqual(routeRecord(claude), { tool: 'claude', model: 'opus', effort: 'medium', source: 'default', recommended: null, kind: 'code', parts: EVEN })
  assert.equal(label(routeAgent({ agents: ['codex', 'claude'], catalog: catalog(['codex', 'claude']) })), 'codex/sol@medium')
  assert.equal(label(routeAgent({ agents: BOTH, catalog: catalog(BOTH), recommended: '-' })), 'claude/opus@medium')
  // The level of a route without a model: the balanced family at high effort.
  assert.equal(DEFAULT_SCORE, 6)
  assert.deepEqual(routeAgent({ agents: BOTH, catalog: catalog(BOTH) }).candidates.slice(0, 4).map(runLabel), ['claude/opus@medium', 'codex/sol@medium', 'claude/sonnet@max', 'claude/opus@low'])
  // Claude's session limit: Codex at the same start. Only an Opus limit: the nearest non-Opus combination.
  const session = routeAgent({ agents: BOTH, catalog: catalog(BOTH), blocked: [{ tool: 'claude', reason: 'usage-limit' }] })
  assert.deepEqual([label(session), session.source, session.skipped.map((entry) => entry.reason)], ['codex/sol@medium', 'default', ['usage-limit']])
  const opus = routeAgent({ agents: ['claude'], catalog: catalog(['claude']), blocked: [{ tool: 'claude', family: 'opus', reason: 'usage-limit' }] })
  assert.deepEqual([label(opus), opus.skipped], ['claude/sonnet@max', [{ option: { tool: 'claude', family: 'opus' }, reason: 'usage-limit' }]])
  assert.ok(opus.candidates.every((option) => option.model && !option.model.includes('opus')))
  // With another tool, its start comes before a substitute on the blocked one (a family limit, an overload).
  for (const block of [{ tool: 'claude', family: 'opus' }, { tool: 'claude', model: 'opus', effort: 'medium' }]) assert.equal(label(routeAgent({ agents: BOTH, catalog: catalog(BOTH), blocked: [block] })), 'codex/sol@medium')
  // A task's opus run: under that block, the nearest score off the family.
  assert.equal(label(routeAgent({ agents: ['claude'], catalog: catalog(['claude']), recommended: 'claude/opus@high', blocked: [{ tool: 'claude', family: 'opus', reason: 'usage-limit' }] })), 'claude/sonnet@max')
  // A pinned tool takes the start's combination; a pinned model runs at the start's effort.
  assert.equal(label(routeAgent({ agents: BOTH, catalog: catalog(BOTH), explicit: { tool: 'codex' } })), 'codex/sol@medium')
  assert.equal(label(routeAgent({ agents: BOTH, catalog: catalog(BOTH), explicit: { tool: 'claude', model: 'sonnet' } })), 'claude/sonnet@medium')
  // A/B variants and scouts take their own start whatever run: they are handed, so variants compare.
  for (const [role, effort] of [['variant', 'high'], ['scout', 'medium']]) assert.equal(label(routeAgent({ role, agents: BOTH, catalog: catalog(BOTH), recommended: 'claude/fable@max' })), `claude/sonnet@${effort}`)
  // Without a catalog: the other allowed tools at their own setting follow, in agents order.
  assert.deepEqual([label(routeAgent({ agents: BOTH, blocked: [{ tool: 'claude', reason: 'usage-limit' }] })), routeAgent({ agents: BOTH }).source], ['codex', 'default'])
  const written = routeAgent({ agents: BOTH, recommended: 'claude/sonnet@high', blocked: [{ tool: 'claude', reason: 'usage-limit' }] })
  assert.deepEqual([label(written), written.source, written.skipped[0].reason], ['codex', 'nearest', 'usage-limit'])
})

test('난이도: 역할의 시작 조합, simple·hard는 그 조합이고 모르는 난이도는 거절한다', () => {
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), ...input })
  const starts = { scout: 'claude/sonnet@medium', variant: 'claude/sonnet@high', worker: 'claude/opus@medium', reviewer: 'claude/opus@high' }
  for (const [role, expected] of Object.entries(starts)) {
    assert.deepEqual([label(route({ role })), label(route({ role, difficulty: 'normal' }))], [expected, expected])
    assert.deepEqual([label(route({ role, difficulty: 'simple' })), label(route({ role, difficulty: 'hard' }))], ['claude/haiku@high', 'claude/opus@high'])
  }
  assert.throws(() => route({ role: 'scout', difficulty: 'huge' }), /huge.*simple, normal, hard/)
  // A run: keeps deciding the class and the effort.
  assert.equal(label(route({ difficulty: 'simple', recommended: 'codex/sol@low' })), 'claude/opus@low')
  // A stalled unit without a run: moves to another tool at its level, or up on its own.
  const avoid = [{ tool: 'claude', model: 'opus', effort: 'high' }]
  assert.deepEqual([label(route({ avoid })), route({ avoid }).source], ['codex/sol@high', 'escalated'])
  assert.equal(label(route({ avoid, policy: policy(['claude']) })), 'claude/opus@xhigh')
  // After its own start at medium a unit goes on at that level on another tool, or stronger on its own.
  const started = [{ tool: 'claude', model: 'opus', effort: 'medium' }]
  assert.deepEqual([label(route({ avoid: started })), route({ avoid: started }).source], ['codex/sol@medium', 'escalated'])
  assert.equal(label(route({ avoid: started, policy: policy(['claude']) })), 'claude/opus@high')
})

test('a gap reading starts at the smallest class with high effort, and at the tool\'s own setting without a model', () => {
  const route = (input) => routeAgent({ role: 'gaps', policy: policy(BOTH), catalog: catalog(BOTH), models: chosen('claude:difficulty,codex:difficulty'), ...input })
  assert.equal(label(route({ recommended: 'claude/fable@max' })), 'claude/haiku@high')
  assert.equal(label(route({ explicit: { tool: 'codex' } })), 'codex/luna-mini@high')
  assert.deepEqual([label(route({ explicit: { model: 'opus' } })), label(route({ explicit: { effort: 'low' } }))], ['claude/opus@high', 'claude/haiku@low'])
  const own = chosen(OWNED)
  assert.deepEqual([label(route({ models: own })), route({ models: own }).source], ['claude', 'own'])
  assert.equal(label(route({ models: own, explicit: { tool: 'claude', model: 'opus', effort: 'low' } })), 'claude/opus@low')
})

test('난이도: 정확한 조합이 없으면 가까운 score, 같으면 같은 계열, 그다음 싼 쪽이다', () => {
  const only = (models) => ({ policy: policy(['claude']), catalog: catalog(['claude'], { claude: { ...CLAUDE, models: models.map(([model, ...efforts]) => ({ model, efforts, context: null })) } }) })
  // From sonnet@medium (5): opus@low (7) is farther than haiku@max (5).
  assert.equal(label(routeAgent({ role: 'scout', ...only([['haiku', 'max'], ['opus', 'low']]) })), 'claude/haiku@max')
  // From opus@high (9): the same class wins the tie (opus@medium 8, fable@low 10, sonnet@max 8).
  assert.equal(label(routeAgent(only([['sonnet', 'max'], ['opus', 'medium'], ['fable', 'low']]))), 'claude/opus@medium')
  // Neither is that class: the cheaper one.
  assert.equal(label(routeAgent(only([['fable', 'low'], ['sonnet', 'max']]))), 'claude/sonnet@max')
})

test('난이도: 명시한 모델·에포트는 그대로 두고 빠진 쪽만 채운다', () => {
  const route = (explicit, input = {}) => label(routeAgent({ role: 'scout', policy: policy(BOTH), catalog: catalog(BOTH), explicit, ...input }))
  assert.deepEqual([route({ tool: 'codex' }), route({ tool: 'codex', model: 'astra' }), route({ model: 'fable' })], ['codex/terra@medium', 'codex/astra@medium', 'claude/fable@medium'])
  // A full model ID takes its family's efforts; a model of no listed family gets no effort.
  assert.deepEqual([route({ tool: 'claude', model: 'claude-opus-9' }), route({ tool: 'claude', model: 'zeta' })], ['claude/claude-opus-9@medium', 'claude/zeta'])
  const low = catalog(BOTH, { claude: { ...CLAUDE, models: [{ model: 'opus', efforts: ['low'], context: null }] } })
  assert.equal(route({ tool: 'claude', model: 'opus' }, { catalog: low }), 'claude/opus@low')
  // A pinned effort keeps the difficulty's class, also one the tool does not list.
  assert.deepEqual([route({ effort: 'xhigh' }), route({ tool: 'codex', effort: 'max' })], ['claude/sonnet@xhigh', 'codex/terra@max'])
})

test('난이도: 모델을 읽을 수 없는 도구와 카탈로그 없는 호출은 모델·에포트 없이, 조정자는 도구의 기본 설정으로 돈다', () => {
  const unread = catalog(BOTH, { claude: { ...CLAUDE, models: [], error: 'help-unparsed' } })
  const own = { tool: 'claude', model: null, effort: null }
  for (const explicit of [{ tool: 'claude' }, {}]) assert.deepEqual(routeAgent({ policy: policy(['claude']), catalog: unread, explicit }).chosen, own)
  // A readable tool goes first, whatever the figures of the two.
  for (const input of [{}, { pace: { claude: 30, codex: 8 } }]) assert.deepEqual(routeAgent({ policy: policy(BOTH), catalog: unread, ...input }).candidates.slice(0, 2).map(runLabel), ['codex/sol@medium', 'claude'])
  assert.equal(label(routeAgent({ policy: policy(BOTH), catalog: unread, pace: { codex: 2 } })), 'claude')
  assert.deepEqual([routeAgent({ policy: policy(BOTH) }).chosen, label(routeAgent({ policy: policy(BOTH), models: { claude: 'opus' } }))], [own, 'claude/opus'])
  const coordinator = routeAgent({ role: 'coordinator', policy: policy(BOTH), catalog: catalog(BOTH), difficulty: 'hard' })
  assert.deepEqual([coordinator.chosen, coordinator.candidates.slice(0, 4).map(runLabel)], [own, ['claude', 'codex', 'claude/sonnet@high', 'codex/terra@high']])
})

test('도구를 고정한 실행: 카탈로그는 비어 있는 모델·에포트만 채우고, 고정한 도구는 카탈로그 상태와 관계없이 돈다', async () => {
  const unread = () => assert.fail('no catalog read')
  const named = (options, read = () => catalog(BOTH)) => routeNamed({ policy: policy(BOTH), ...options }, read)
  assert.equal(label(await named({ explicit: { tool: 'codex' } })), 'codex/sol@medium')
  assert.equal(label(await named({ explicit: { tool: 'claude', model: 'haiku' } })), 'claude/haiku@medium')
  assert.equal(label(await named({ role: 'reviewer', explicit: { tool: 'codex' }, worker: { tool: 'claude', model: 'sonnet', effort: 'high' } })), 'codex/terra@high')
  // Nothing to fill in: a run: is taken as written, and so is a full pin.
  assert.equal(label(await named({ recommended: 'claude/sonnet@low', explicit: { tool: 'claude' } }, unread)), 'claude/sonnet@low')
  assert.equal(label(await named({ explicit: { tool: 'claude', model: 'opus', effort: 'max' } }, unread)), 'claude/opus@max')
  // A reviewer takes no run: as written: its list is read, unless the model and the effort are both named.
  const review = (input, read) => named({ role: 'reviewer', recommended: 'claude/sonnet@low', explicit: { tool: 'codex' }, ...input }, read)
  assert.deepEqual([label(await review()), label(await review({ explicit: { tool: 'claude' } })), label(await review({ worker: { tool: 'claude', model: 'opus', effort: 'medium' } }))], ['codex/terra@high', 'claude/sonnet@high', 'codex/sol@high'])
  assert.equal(label(await review({ explicit: { tool: 'codex', model: 'astra' } })), 'codex/astra@high')
  assert.equal(label(await review({ explicit: { tool: 'codex', model: 'astra', effort: 'low' } }, unread)), 'codex/astra@low')
  assert.equal(label(await review({ models: chosen(OWNED) }, unread)), 'codex')
  // A named model that the named tool's list lacks gets no route. An unread list tells nothing: as named.
  const lacking = await review({ explicit: { tool: 'codex', model: 'haiku' } })
  assert.deepEqual([lacking.chosen, lacking.skipped.at(-1)], [null, { option: { tool: 'codex', model: 'haiku' }, reason: 'model-unavailable' }])
  assert.equal(label(await review({ explicit: { tool: 'codex', model: 'haiku' } }, () => catalog(BOTH, { codex: { ...CODEX, models: [], error: 'help-unparsed' } }))), 'codex/haiku')
  // Signed out, not installed or without a readable model list: the tool as named.
  for (const probe of [{ ...CLAUDE, loggedIn: false }, { installed: false }, { installed: true, loggedIn: true, models: [], error: 'help-unparsed' }]) {
    const route = await named({ explicit: { tool: 'claude' } }, () => catalog(BOTH, { claude: probe }))
    assert.deepEqual([label(route), route.source], ['claude', 'explicit'])
  }
  // A limit on the whole tool still holds it back.
  const held = await named({ explicit: { tool: 'claude' }, blocked: [{ tool: 'claude', reason: 'usage-limit' }] })
  assert.deepEqual([held.chosen, held.skipped.map(({ reason }) => reason)], [null, ['usage-limit']])
})

test('리뷰어는 워커의 모델 계열(적어도 균형)에서 에포트 high로 시작하고 agents에 도구가 둘 이상이면 다른 도구를 먼저 고른다', () => {
  const worker = { tool: 'claude', model: 'sonnet', effort: 'high' }
  const other = routeAgent({ role: 'reviewer', agents: BOTH, catalog: catalog(BOTH), recommended: 'claude/sonnet@high', worker })
  assert.deepEqual([label(other), other.score >= 6], ['codex/terra@high', true])
  // One tool: the same tool, never below the worker.
  const same = routeAgent({ role: 'reviewer', agents: ['claude'], catalog: catalog(['claude']), worker: { tool: 'claude', model: 'opus', effort: 'high' } })
  assert.deepEqual([label(same), same.score], ['claude/opus@high', 9])
  // The class of the worker's model, not its effort.
  const strong = routeAgent({ role: 'reviewer', agents: BOTH, catalog: catalog(BOTH), worker: { tool: 'claude', model: 'fable', effort: 'max' } })
  assert.deepEqual([label(strong), strong.score], ['codex/astra@high', 12])
  // A worker on its tool's own setting (capability unknown): the other tool reviews at the reviewer's start.
  assert.equal(label(routeAgent({ role: 'reviewer', agents: BOTH, catalog: catalog(BOTH), worker: { tool: 'claude', model: null, effort: null } })), 'codex/sol@high')
})

test('회복 단위는 원래 추천보다 낮아지지 않고, probe는 목록 첫 도구의 가장 싼 조합이다', () => {
  // Claude at low/medium only: opus@high (9) is unavailable; the nearest tie (opus@medium 8, fable@low 10)
  // goes to the cheaper, lower one, but a recovery unit never drops below the recommendation.
  const shallow = catalog(['claude'], { claude: { ...CLAUDE, models: CLAUDE.models.map((entry) => ({ ...entry, efforts: ['low', 'medium'] })) } })
  const ordinary = routeAgent({ agents: ['claude'], catalog: shallow, recommended: 'claude/opus@high' })
  const recovery = routeAgent({ agents: ['claude'], catalog: shallow, recommended: 'claude/opus@high', recovery: true })
  assert.deepEqual([label(ordinary), ordinary.score, label(recovery), recovery.score], ['claude/opus@medium', 8, 'claude/fable@low', 10])
  // A recovery with no run: the default start.
  assert.deepEqual([label(routeAgent({ agents: BOTH, catalog: catalog(BOTH), recovery: true })), routeAgent({ agents: BOTH, catalog: catalog(BOTH), recovery: true }).source], ['claude/opus@medium', 'default'])
  // probe: the first tool of agents at its cheapest combination, the next tool when it cannot run.
  assert.equal(label(routeAgent({ role: 'probe', agents: ['codex', 'claude'], catalog: catalog(['codex', 'claude']), recommended: 'claude/fable@max' })), 'codex/luna-mini@low')
  assert.equal(label(routeAgent({ role: 'probe', agents: BOTH, catalog: catalog(BOTH, { claude: { installed: false } }) })), 'codex/luna-mini@low')
})

test('정책의 도구가 범위와 순서다: 제외한 도구는 run:이 적거나 사람이 고정해도 돌지 않는다', () => {
  const listed = routeAgent({ policy: resolvePolicy({ agents: 'codex,claude' }), catalog: catalog(['codex', 'claude']) })
  assert.deepEqual([label(listed), listed.candidates.slice(0, 2).map(runLabel)], ['codex/sol@medium', ['codex/sol@medium', 'claude/opus@medium']])
  const excluded = { option: { tool: 'claude', model: 'opus', effort: 'high' }, reason: 'not-in-policy' }
  // With the catalog and without it.
  for (const read of [{ catalog: catalog(BOTH) }, {}]) {
    const named = routeAgent({ ...read, policy: policy(['codex']), recommended: 'claude/opus@high' })
    assert.deepEqual([named.chosen.tool, named.source, named.skipped[0]], ['codex', 'not-in-policy', excluded])
    assert.ok(named.candidates.every((option) => option.tool === 'codex'))
    const pinned = routeAgent({ ...read, policy: policy(['codex']), explicit: { tool: 'claude' } })
    assert.deepEqual([pinned.chosen, pinned.source, pinned.skipped], [null, 'none', [{ option: { tool: 'claude' }, reason: 'not-in-policy' }]])
    const held = routeAgent({ ...read, policy: policy(['codex']), recommended: 'claude/opus@high', blocked: [{ tool: 'codex', reason: 'usage-limit' }] })
    assert.deepEqual([held.chosen, held.skipped.map((entry) => entry.reason)], [null, ['not-in-policy', 'usage-limit']])
  }
})

test('기본 정책은 로그인한 도구 전부에서 고른다', () => {
  const fallback = resolvePolicy({})
  const all = routeAgent({ policy: fallback, catalog: catalog(fallback.tools, { agy: AGY }) })
  assert.deepEqual(all.candidates.slice(0, 3).map(runLabel), ['claude/opus@medium', 'codex/sol@medium', 'agy/gemini-neon@low'])
  const signedOut = routeAgent({ policy: fallback, catalog: catalog(fallback.tools, { claude: { ...CLAUDE, loggedIn: false }, agy: AGY }) })
  assert.deepEqual([label(signedOut), [...new Set(signedOut.candidates.map((option) => option.tool))].sort()], ['codex/sol@medium', ['agy', 'codex']])
})

test('switchAt 이상인 도구는 그 아래 도구들 뒤에 돌고, 남은 것이 없으면 그대로 쓴다. 사용량을 모르면 정책 순서다', () => {
  const both = policy(BOTH), usage = { claude: 90 }, rec = { tool: 'claude', model: 'sonnet', effort: 'high' }
  const last = (route) => route.candidates.map((option) => option.tool).lastIndexOf('codex') < route.candidates.findIndex((option) => option.tool === 'claude')
  const own = routeAgent({ policy: both, usage, catalog: catalog(BOTH) })
  assert.deepEqual([label(own), own.source, last(own)], ['codex/sol@medium', 'default', true])
  const task = routeAgent({ policy: both, usage, catalog: catalog(BOTH), recommended: rec })
  assert.deepEqual([label(task), task.source, task.skipped, last(task)], ['codex/terra@high', 'nearest', [{ option: rec, reason: 'over-switch' }], true])
  const alone = routeAgent({ policy: both, usage, catalog: catalog(BOTH), recommended: rec, blocked: [{ tool: 'codex', reason: 'usage-limit' }] })
  assert.deepEqual([label(alone), alone.source], ['claude/sonnet@high', 'task'])
  // Below the percentage, unknown usage, or a policy with no switch: the policy order.
  for (const input of [{ policy: both, usage: { claude: 89 } }, { policy: both, usage: { claude: null } }, { policy: both }, { policy: policy(BOTH, null), usage: { claude: 100 } }]) {
    assert.equal(label(routeAgent({ ...input, catalog: catalog(BOTH) })), 'claude/opus@medium')
  }
  // The tools on each side keep their order.
  const three = routeAgent({ policy: policy(['claude', 'codex', 'agy']), usage: { claude: 95, codex: 40 }, catalog: catalog(['claude', 'codex', 'agy'], { agy: AGY }) })
  assert.deepEqual(three.candidates.slice(0, 2).map(runLabel), ['codex/sol@medium', 'agy/gemini-neon@low'])
  assert.equal(three.candidates.at(-1).tool, 'claude')
  // Without a catalog, and for the roles that have no run:.
  const written = routeAgent({ policy: both, usage, recommended: rec })
  assert.deepEqual([written.candidates.map(runLabel), written.source, written.skipped], [['codex', 'claude/sonnet@high'], 'nearest', [{ option: rec, reason: 'over-switch' }]])
  assert.equal(label(routeAgent({ role: 'probe', policy: both, usage, catalog: catalog(BOTH) })), 'codex/luna-mini@low')
  for (const [role, effort] of [['variant', 'high'], ['scout', 'medium']]) assert.equal(label(routeAgent({ role, policy: both, usage, catalog: catalog(BOTH), recommended: rec })), `codex/terra@${effort}`)
  // The recovery floor comes before usage: only the demoted tool reaches it.
  assert.equal(label(routeAgent({ policy: both, usage, catalog: catalog(BOTH), recommended: 'claude/fable@max' })), 'codex/astra@xhigh')
  assert.equal(label(routeAgent({ policy: both, usage, catalog: catalog(BOTH), recommended: 'claude/fable@max', recovery: true })), 'claude/fable@max')
})

test('리뷰어의 계열은 워커의 모델, 없으면 run:의 것이고 적어도 균형이며, 에포트는 둘과 관계없이 high다', () => {
  const review = (input) => label(routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: catalog(BOTH), ...input }))
  const by = (run) => { const [model, effort] = run.split('@'); return review({ recommended: `claude/${run}`, worker: { tool: 'claude', model, effort } }) }
  assert.deepEqual(['haiku@high', 'sonnet@medium', 'sonnet@high', 'opus@medium', 'opus@high', 'fable@high'].map(by),
    ['codex/terra@high', 'codex/terra@high', 'codex/terra@high', 'codex/sol@high', 'codex/sol@high', 'codex/astra@high'])
  // A worker at its tool's own setting: the class of the run:, else one above balanced.
  const own = { tool: 'claude', model: null, effort: null }
  for (const effort of ['medium', 'max']) assert.deepEqual(['haiku', 'sonnet', 'fable'].map((model) => review({ worker: own, recommended: `claude/${model}@${effort}` })), ['codex/terra@high', 'codex/terra@high', 'codex/astra@high'])
  assert.deepEqual([review({ worker: own }), review({})], ['codex/sol@high', 'claude/opus@high'])
  // No worker's tool: the class of the run:, on the first tool of the policy.
  assert.deepEqual([review({ recommended: 'codex/sol@low' }), review({ recommended: 'codex/terra@max' })], ['claude/opus@high', 'claude/sonnet@high'])
  // An effort on the command or for the role applies in place of high.
  const worker = { tool: 'claude', model: 'sonnet', effort: 'high' }
  assert.deepEqual([review({ worker, explicit: { effort: 'low' } }), review({ worker, efforts: { reviewer: 'xhigh' } })], ['codex/terra@low', 'codex/terra@xhigh'])
})

test('리뷰어의 모든 후보는 그 모델이 받는 high 이하이고, 계열이 되는 모델이 있는 도구가 리뷰한다', () => {
  const listing = (...models) => catalog(BOTH, { codex: { ...CODEX, models: models.map(([model, ...efforts]) => ({ model, efforts, context: null })) } })
  const route = (input) => routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: catalog(BOTH), worker: { tool: 'claude', model: 'opus', effort: 'medium' }, recommended: 'claude/opus@max', ...input })
  // Behind a blocked family: the larger class of the other tool, and never above high.
  for (const input of [{}, { blocked: [{ tool: 'codex', family: 'sol' }] }, { worker: null }, { worker: null, recommended: null }]) assert.ok(route(input).candidates.every(({ effort }) => effort === 'high'), JSON.stringify(input))
  assert.equal(label(route({ blocked: [{ tool: 'codex', family: 'sol' }] })), 'codex/astra@high')
  // The other tool without the class: the author's tool. Only a larger class there: that one.
  assert.equal(label(route({ catalog: listing(['luna', 'high'], ['terra', 'low', 'high', 'xhigh']) })), 'claude/opus@high')
  assert.equal(label(route({ catalog: listing(['terra', 'high'], ['astra', 'low', 'high']) })), 'codex/astra@high')
  // The class decides, not the score: a model without high at its highest effort below, else at its lowest.
  assert.equal(label(route({ catalog: listing(['sol', 'low', 'medium']) })), 'codex/sol@medium')
  assert.equal(label(route({ catalog: listing(['terra', 'high'], ['sol', 'xhigh', 'max']) })), 'codex/sol@xhigh')
  // No tool with the class: the nearest one, also on the author's tool.
  const small = catalog(BOTH, { claude: { ...CLAUDE, models: CLAUDE.models.slice(0, 2) }, codex: { ...CODEX, models: CODEX.models.slice(0, 1) } })
  assert.equal(label(route({ catalog: small })), 'claude/sonnet@high')
})

test('에포트 없이 지정한 리뷰어 모델은 워커의 에포트와 관계없이 그 모델이 있는 도구에서 high로 돈다', () => {
  const route = (input) => label(routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: catalog(BOTH), ...input }))
  for (const models of [{}, { claude: 'sonnet', codex: 'sol' }]) for (const effort of ['medium', 'high']) for (const tool of [undefined, 'codex']) for (const worker of [{ tool: 'claude', model: 'opus', effort }, null]) {
    assert.equal(route({ models, worker, recommended: `claude/opus@${effort}`, explicit: { tool, model: 'luna-mini' } }), 'codex/luna-mini@high')
  }
  // Named alone, a model of the author's tool stays on that tool.
  assert.equal(route({ worker: { tool: 'claude', model: 'opus', effort: 'high' }, recommended: 'codex/sol@high', explicit: { model: 'haiku' } }), 'claude/haiku@high')
  // A full model ID runs on the tool that lists its family.
  assert.equal(route({ worker: { tool: 'claude', model: 'opus', effort: 'high' }, explicit: { model: 'claude-opus-9' } }), 'claude/claude-opus-9@high')
})

test('지정한 리뷰어 모델이 목록에 없는 도구에는 배정하지 않고, 남는 도구가 없으면 이유와 함께 배정하지 않는다', () => {
  // Codex lists terra: outside the policy, signed out, or not the named tool.
  const cases = [{ policy: policy(['claude']) }, { policy: policy(['claude']), models: chosen(OWNED) }, { catalog: catalog(BOTH, { codex: { ...CODEX, loggedIn: false } }) }, { explicit: { tool: 'claude', model: 'terra' } }]
  for (const input of cases) for (const worker of [{ tool: 'claude', model: 'opus', effort: 'high' }, null]) for (const recommended of ['claude/opus@high', null]) {
    const got = routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: catalog(BOTH), explicit: { model: 'terra' }, worker, recommended, ...input })
    assert.deepEqual([got.chosen, got.candidates, got.skipped.length > 0], [null, [], true], JSON.stringify({ worker, recommended }))
  }
})

test('같은 계열의 다른 버전만 제공하는 도구에는 지정한 리뷰어 모델을 배정하지 않는다', async () => {
  const tools = ['agy', 'claude'], worker = { tool: 'claude', model: 'opus', effort: 'high' }
  const listing = (model) => catalog(tools, { agy: { ...AGY, models: [{ model, efforts: ['low', 'high'], context: null }] } })
  const input = (model, tool) => ({ role: 'reviewer', policy: policy(tools), worker, explicit: { model: 'claude-opus-5-6', tool }, catalog: listing(model) })
  // Another version on agy: Claude Code takes the full ID by its alias, and agy, named, gets no route.
  assert.equal(label(routeAgent(input('claude-opus-5-5'))), 'claude/claude-opus-5-6@high')
  for (const got of [routeAgent(input('claude-opus-5-5', 'agy')), await routeNamed(input('claude-opus-5-5', 'agy'), async () => listing('claude-opus-5-5'))]) assert.deepEqual([got.chosen, got.skipped.at(-1).reason], [null, 'model-unavailable'])
  // Only a full Claude model ID, or the alias with a suffix, is taken by the alias.
  const named = (model) => label(routeAgent({ ...input('claude-opus-5-5'), explicit: { model } }))
  assert.deepEqual([named('opus[1m]'), named('orchestrator-opus')], ['claude/opus[1m]@high', '-'])
  // That very version on agy: with and without the tool named. An alias is the name of a model there, of no other ID.
  for (const tool of [undefined, 'agy']) assert.equal(label(routeAgent(input('claude-opus-5-6', tool))), 'agy/claude-opus-5-6@high')
  assert.equal(routeAgent(input('opus', 'agy')).chosen, null)
})

test('도구 없이 지정한 리뷰어 모델은 받을 수 있는 도구를 모두 모은 뒤, 지금 돌 수 있는 도구에서 보통 순서로 고른다', () => {
  const tools = ['agy', 'claude'], listing = (probes) => catalog(tools, { agy: { ...AGY, models: [{ model: 'claude-opus-5-5', efforts: ['low', 'high'], context: null }] }, ...probes })
  const route = (input) => routeAgent({ role: 'reviewer', policy: policy(tools), catalog: listing(), worker: { tool: 'claude', model: 'opus', effort: 'high' }, recommended: 'claude/opus@high', explicit: { model: 'claude-opus-5-5' }, ...input })
  const limit = (tool) => ({ tool, account: 'default', reason: 'usage-limit' })
  // Agy lists it and Claude Code takes it by its alias. A model of the author's maker is no more independent on another
  // tool, so the order of the policy decides.
  assert.deepEqual(route().candidates.map(runLabel), ['agy/claude-opus-5-5@high', 'claude/claude-opus-5-5@high'])
  // Agy at its limit, past the switch with the group of that model, signed out or excluded: Claude runs it at high effort.
  for (const input of [{ blocked: [limit('agy')] }, { groups: { 'agy/default': { '3p': 95 } } }, { catalog: listing({ agy: { ...AGY, loggedIn: false, models: [{ model: 'claude-opus-5-5', efforts: ['low', 'high'], context: null }] } }) }, { policy: policy(['claude']) }]) {
    for (const extra of [{}, { recommended: null }, { worker: null }, { worker: null, recommended: null }]) assert.equal(label(route({ ...input, ...extra })), 'claude/claude-opus-5-5@high', JSON.stringify({ ...input, ...extra }).slice(0, 200))
  }
  // Both at their limit: no route.
  const none = route({ blocked: [limit('agy'), limit('claude')] })
  assert.deepEqual([none.chosen, none.candidates, none.skipped.filter(({ reason }) => reason === 'usage-limit').length], [null, [], 2])
})

test('같은 등급·에포트로 합쳐진 모델도 리뷰어 후보다: 대표 모델의 계열이 막히면 다른 모델이 high로 리뷰한다', () => {
  const tools = ['agy', 'claude'], models = [{ model: 'claude-opus-5-5', efforts: ['medium', 'high'], context: null, priority: 1 }, { model: 'gemini-neon', efforts: ['low', 'high'], context: null, priority: 0 }]
  const route = (input) => routeAgent({ role: 'reviewer', policy: policy(tools), catalog: catalog(tools, { agy: { ...AGY, models } }), worker: { tool: 'claude', model: 'opus', effort: 'high' }, ...input })
  const blocked = [{ tool: 'agy', family: 'neon', reason: 'usage-limit' }]
  // The model the catalog keeps for the class goes first, and the other one stays behind the scored accounts.
  assert.deepEqual(route().candidates.slice(0, 3).map(runLabel), ['agy/gemini-neon@high', 'claude/opus@high', 'agy/claude-opus-5-5@high'])
  for (const explicit of [{}, { tool: 'agy' }, { model: 'claude-opus-5-5' }, { tool: 'agy', model: 'claude-opus-5-5' }]) for (const worker of [{ tool: 'claude', model: 'opus', effort: 'high' }, null]) {
    assert.equal(label(route({ blocked, explicit, worker })), 'agy/claude-opus-5-5@high', JSON.stringify({ explicit, worker }))
  }
  // Two models of a larger class: the one that takes high reviews, though the other one's score is nearer the balanced class.
  const larger = catalog(tools, { agy: { ...AGY, models: [{ model: 'claude-opus-5-5', efforts: ['low', 'medium'], context: null, priority: 0 }, { model: 'gemini-neon', efforts: ['high'], context: null, priority: 1 }] } })
  assert.deepEqual(route({ catalog: larger, worker: { tool: 'claude', model: 'sonnet', effort: 'high' } }).candidates.map(runLabel).filter((name) => name.startsWith('agy/')), ['agy/gemini-neon@high', 'agy/claude-opus-5-5@medium'])
  // A block of one combination counts at the effort that runs.
  const exact = [{ tool: 'agy', model: 'gemini-neon', effort: 'high', reason: 'overloaded' }]
  assert.deepEqual([label(route({ blocked: exact })), label(route({ blocked: exact, explicit: { effort: 'low' } }))], ['agy/claude-opus-5-5@high', 'agy/gemini-neon@low'])
})

test('모델 목록을 읽지 못한 도구는 리뷰어에서도 읽을 수 있는 도구 뒤에 돈다', () => {
  const unread = (claude = CLAUDE) => catalog(BOTH, { claude, codex: { ...CODEX, models: [], error: 'help-unparsed' } })
  const route = (input) => label(routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: unread(), worker: { tool: 'claude', model: null, effort: null }, ...input }))
  assert.deepEqual([route({ models: chosen('codex:difficulty,claude:own') }), route({})], ['claude', 'claude/opus@high'])
  // Also behind a tool that lists only a smaller class. Past the switch the readable tool yields.
  assert.equal(route({ catalog: unread({ ...CLAUDE, models: CLAUDE.models.slice(0, 2) }) }), 'claude/sonnet@high')
  assert.equal(route({ usage: { claude: 95 } }), 'codex')
})

test('정책에 도구가 둘 이상이면 리뷰어는 다른 도구를 고르되, 그 도구가 switchAt 이상이면 아래 도구가 리뷰한다', () => {
  const worker = { tool: 'claude', model: 'sonnet', effort: 'high' }, unset = { tool: 'claude', model: null, effort: null }
  const review = (input) => label(routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: catalog(BOTH), worker, ...input }))
  assert.deepEqual([review(), review({ worker: unset })], ['codex/terra@high', 'codex/sol@high'])
  assert.deepEqual([review({ usage: { codex: 92 } }), review({ worker: unset, usage: { codex: 92 } })], ['claude/sonnet@high', 'claude/opus@high'])
  // The worker's own tool past the switch too: the other tool still reviews.
  assert.equal(review({ usage: { codex: 92, claude: 95 } }), 'codex/terra@high')
})

test('보고서 표시는 실제로 돌린 조합이고, 추천과 다르면 추천 → 실제다', () => {
  assert.equal(routeLabel({ tool: 'claude', model: 'opus', effort: 'high', recommended: 'codex/sol@high' }), 'codex/sol@high → claude/opus@high')
  assert.equal(routeLabel({ tool: 'codex', model: 'sol', effort: 'high', recommended: 'codex/sol@high' }), 'codex/sol@high')
  assert.equal(routeLabel({ tool: 'claude', model: null, effort: null, recommended: null }), 'claude')
  assert.throws(() => routeAgent({ role: 'planner' }), /unknown route role/)
})

test('a tool stays eligible while one of its signed-in accounts is under the rule', () => {
  const accounts = [{ label: 'default', loggedIn: true }, { label: 'backup', loggedIn: true }]
  const options = { policy: policy(BOTH), catalog: catalog(BOTH, { claude: { ...CLAUDE, accounts } }) }
  const chosen = extra => routeAgent({ ...options, ...extra }).chosen
  assert.equal(chosen().account, 'default')
  assert.equal(chosen({ usage: { 'claude/default': 90 } }).account, 'backup')
  assert.equal(chosen({ blocked: [{ tool: 'claude', account: 'default' }] }).account, 'backup')
  assert.equal(chosen({ usage: { 'claude/default': 90, 'claude/backup': 91 } }).tool, 'codex')
  assert.equal(chosen({
    policy: { ...options.policy, excludedAccounts: ['claude/backup'] },
    blocked: [{ tool: 'claude', account: 'default' }],
  }).tool, 'codex')
})

test('the pace orders the accounts of all tools at once, and one without a pace counts as even use', () => {
  const base = { policy: policy(BOTH), catalog: catalog(BOTH, { claude: { ...CLAUDE, accounts: ACCOUNTS } }) }
  const chosen = extra => routeAgent({ ...base, ...extra }).chosen
  // Either order of registration: the higher pace.
  assert.equal(chosen({ pace: { claude: 8, 'claude/backup': 20, 'claude/spare': 10 } }).account, 'backup')
  assert.equal(chosen({ pace: { claude: 20, 'claude/backup': 8, 'claude/spare': 10 } }).account, 'default')
  // Without a pace: 14.3 a day, and among themselves the order of registration.
  assert.equal(chosen({ pace: { claude: 14, 'claude/spare': 15 } }).account, 'spare')
  assert.equal(chosen({ pace: { claude: 14, 'claude/spare': 13 } }).account, 'backup')
  assert.equal(chosen({ pace: {} }).account, 'default')
  // At the switch, at a reported limit or excluded: not picked while another account is eligible, whatever its pace.
  const pace = { claude: 8, 'claude/backup': 99, 'claude/spare': 20, codex: 9 }
  assert.equal(chosen({ pace, usage: { 'claude/backup': 90 } }).account, 'spare')
  assert.equal(chosen({ pace, blocked: [{ tool: 'claude', account: 'backup', reason: 'usage-limit' }] }).account, 'spare')
  assert.equal(chosen({ pace, policy: { ...base.policy, excludedAccounts: ['claude/backup'] } }).account, 'spare')
  // Every eligible account at the switch: the score again.
  const full = { 'claude/default': 95, 'claude/backup': 95, 'claude/spare': 95 }
  assert.equal(chosen({ pace, usage: full, policy: policy(['claude']) }).account, 'backup')
  // Another tool with more room, and each account of every tool is a candidate of its own.
  const two = catalog(BOTH, { claude: { ...CLAUDE, accounts: ACCOUNTS }, codex: { ...CODEX, accounts: ACCOUNTS } })
  const tools = routeAgent({ ...base, catalog: two, pace: { claude: 9, 'claude/backup': 12, 'claude/spare': 10, codex: 11, 'codex/backup': 8, 'codex/spare': 16 } })
  assert.deepEqual(tools.candidates.filter(({ parts }) => parts).map(({ tool, account }) => `${tool}/${account}`), ['codex/spare', 'claude/backup', 'codex/default', 'claude/spare', 'claude/default', 'codex/backup'])
  assert.deepEqual([tools.chosen, tools.source], [{ tool: 'codex', model: 'sol', effort: 'medium', account: 'spare' }, 'score'])
  // Without a catalog no model of another tool is known, and nothing is scored.
  for (const recommended of [null, 'codex/sol@high']) assert.deepEqual(routeAgent({ policy: policy(BOTH), recommended, pace: { claude: 1, codex: 900 } }), routeAgent({ policy: policy(BOTH), recommended }))
})

test('a coordinator takes the account of its tool by the score: one that drops out comes last, then the highest pace', () => {
  const labels = ['default', 'backup', 'spare'], accounts = labels.map(label => ({ label, loggedIn: true }))
  const base = { role: 'coordinator', policy: policy(BOTH), catalog: catalog(BOTH, { claude: { ...CLAUDE, accounts } }) }
  const pace = { claude: 8, 'claude/backup': 99, 'claude/spare': 9 }
  const chosen = extra => routeAgent({ ...base, pace, ...extra }).chosen
  assert.equal(chosen({ fiveHour: { 'claude/backup': 90 } }).account, 'spare')
  assert.equal(chosen({ fiveHour: { 'claude/backup': 89.9 } }).account, 'backup')
  // Without a share an account counts as below 90, and the default one is also keyed by its tool.
  assert.equal(chosen({ fiveHour: { 'claude/backup': 100, 'claude/spare': null } }).account, 'spare')
  assert.equal(chosen({ fiveHour: { claude: 95 }, pace: { claude: 99, 'claude/backup': 20 } }).account, 'backup')
  // Under the minimum pace, or with less than 3% of the longest window left.
  assert.equal(chosen({ minPace: 9, fiveHour: { 'claude/backup': 90 }, pace: { ...pace, claude: 8.9 } }).account, 'spare')
  assert.equal(chosen({ unused: { 'claude/backup': 2.9 } }).account, 'spare')
  // Every account at 90 or more: the pace again, and the tool stays.
  const all = { claude: 95, 'claude/backup': 95, 'claude/spare': 95 }
  assert.deepEqual([chosen({ fiveHour: all }).tool, chosen({ fiveHour: all }).account], ['claude', 'backup'])
  // The switch rule, a limit, an exclusion and the sign-in come first.
  const full = { 'claude/backup': 95 }
  assert.equal(chosen({ fiveHour: full, usage: { claude: 90, 'claude/spare': 90 } }).account, 'backup')
  assert.equal(chosen({ fiveHour: full, blocked: [{ tool: 'claude', account: 'default' }, { tool: 'claude', account: 'spare' }] }).account, 'backup')
  assert.equal(chosen({ fiveHour: full, policy: { ...base.policy, excludedAccounts: ['claude/default', 'claude/spare'] } }).account, 'backup')
  const signedOut = accounts.map(account => ({ ...account, loggedIn: account.label === 'backup' }))
  assert.equal(chosen({ fiveHour: full, catalog: catalog(BOTH, { claude: { ...CLAUDE, accounts: signedOut } }) }).account, 'backup')
  // Past the switch on every account, the score orders them too.
  const past = { 'claude/default': 95, 'claude/backup': 95, 'claude/spare': 95 }, only = { policy: policy(['claude']), usage: past }
  assert.equal(chosen({ ...only, fiveHour: full }).account, 'spare')
  assert.equal(chosen(only).account, 'backup')
  assert.equal(chosen({}).account, 'backup')
})

test('the catalog carries each account\'s pace, and the caller\'s fresher pace comes first', () => {
  const now = Date.parse('2026-01-05T00:00:00Z'), day = 86_400_000, iso = ms => new Date(ms).toISOString()
  const seen = (percent, days) => ({ percent, resetAt: iso(now + days * day), at: iso(now - 1000), windows: [{ spanMs: 7 * day, percent, resetAt: iso(now + days * day) }] })
  // default: 40 unused over 4 days = 10 a day. backup: 60 over 2 days = 30 a day. spare reported no window.
  const limits = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { 'claude/default': seen(60, 4), 'claude/backup': seen(40, 2) } }))
  const accounts = ['default', 'backup', 'spare'].map(label => ({ label, loggedIn: true }))
  const built = buildCatalog({ claude: { ...CLAUDE, accounts }, codex: CODEX }, BOTH, { limits, now })
  assert.deepEqual(built.tools.find(({ tool }) => tool === 'claude').accounts.map(account => account.pace), [10, 30, undefined])
  assert.equal(routeAgent({ policy: policy(BOTH), catalog: built }).chosen.account, 'backup')
  assert.equal(routeAgent({ policy: policy(BOTH), catalog: built, pace: { 'claude/backup': 5 } }).chosen.account, 'spare')
  assert.equal(routeAgent({ policy: policy(BOTH), catalog: built, pace: { 'claude/backup': 9, 'claude/spare': 31 } }).chosen.account, 'spare')
})

test('a chosen account does not turn the recommended combination into a fallback', () => {
  const route = { tool: 'claude', model: 'sonnet', effort: 'high', account: 'backup', recommended: 'claude/sonnet@high' }
  assert.equal(routeLabel(route), 'claude[backup]/sonnet@high')
})

test('agents-models: 배정된 도구는 고른 모델로 돌고, 도구 순서와 run:의 에포트는 그대로다', () => {
  const models = { claude: 'sonnet', codex: 'sol' }
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), models, ...input })
  const task = route({ recommended: 'claude/opus@high' })
  assert.deepEqual([label(task), task.source, task.recommended, task.warning], ['claude/sonnet@high', 'setting', 'claude/opus@high', undefined])
  // One combination per tool: a fallback runs the other tool's choice.
  assert.deepEqual(task.candidates.map(runLabel), ['claude/sonnet@high', 'codex/sol@high'])
  // The run: names a model the tool no longer lists: its tool and effort still count.
  assert.deepEqual([label(route({ recommended: 'claude/retired@low' })), route({ recommended: 'claude/retired@low' }).skipped], ['claude/sonnet@low', []])
  // The highest listed effort at or below the wanted one, else the lowest.
  const listing = (efforts) => catalog(BOTH, { codex: { ...CODEX, models: [{ model: 'sol', efforts, context: null }] } })
  const onCodex = (input) => label(route({ policy: policy(CODEX_FIRST), ...input }))
  assert.equal(onCodex({ recommended: 'codex/terra@max' }), 'codex/sol@xhigh')
  assert.equal(onCodex({ catalog: listing(['high', 'low']), recommended: 'codex/terra@medium' }), 'codex/sol@low')
  assert.equal(onCodex({ catalog: listing(['high', 'xhigh']), recommended: 'codex/terra@low' }), 'codex/sol@high')
  // No run: the effort of the role or the difficulty, fitted to the chosen model. Every delegated role takes the choice.
  for (const [role, effort] of [['worker', 'medium'], ['variant', 'high'], ['scout', 'medium']]) assert.deepEqual([label(route({ role })), route({ role }).source], [`claude/sonnet@${effort}`, 'setting'])
  assert.equal(label(route({ role: 'scout', difficulty: 'hard' })), 'claude/sonnet@high')
  assert.equal(label(route({ catalog: listing(['low', 'medium']), explicit: { tool: 'codex' } })), 'codex/sol@medium')
  // A coordinator takes a model it is handed at the tool's own effort.
  assert.equal(label(route({ role: 'coordinator' })), 'claude/sonnet')
  const worker = { tool: 'claude', model: 'fable', effort: 'max' }
  assert.equal(label(routeAgent({ role: 'reviewer', policy: policy(BOTH), catalog: catalog(BOTH), models: { codex: 'luna-mini' }, recommended: 'claude/fable@high', worker: { tool: 'claude', model: 'sonnet', effort: 'high' } })), 'codex/luna-mini@high')
  // One model for the reviewer's tool: that model at high effort, whatever the run: and the worker name.
  for (const effort of ['low', 'max']) assert.equal(label(route({ role: 'reviewer', recommended: `claude/fable@${effort}`, worker })), 'codex/sol@high')
  // A tool without a choice is routed as before.
  const plain = { recommended: 'claude/opus@high' }
  assert.deepEqual(route({ ...plain, models: { codex: 'sol' } }).chosen, route({ ...plain, models: {} }).chosen)
  assert.equal(route({ ...plain, models: { codex: 'sol' } }).source, 'task')
})

test('agents-models: 명시적 --model이 우선하고, 고정한 도구에도 적용되며, probe는 받지 않는다', () => {
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), models: { claude: 'sonnet' }, recommended: 'claude/opus@high', ...input })
  assert.deepEqual([label(route({ explicit: { model: 'fable' } })), route({ explicit: { model: 'fable' } }).source], ['claude/fable@high', 'explicit'])
  assert.deepEqual([label(route({ explicit: { tool: 'claude' } })), route({ explicit: { tool: 'claude' } }).source], ['claude/sonnet@high', 'explicit'])
  assert.equal(label(route({ explicit: { effort: 'low' } })), 'claude/sonnet@low')
  assert.deepEqual(route({ role: 'probe' }), route({ role: 'probe', models: {} }))
  // Without a catalog the choice is taken as written, like the run:.
  const written = route({ catalog: null })
  assert.deepEqual([label(written), written.source, written.candidates.map(runLabel)], ['claude/sonnet@high', 'setting', ['claude/sonnet@high', 'codex']])
})

test('agents-models: 도구가 제공하지 않는 모델은 무시하고 설정 이름으로 경고하며, 한도는 고른 모델에 맞춰 본다', () => {
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), recommended: 'claude/opus@high', ...input })
  const superseded = catalog(BOTH, { claude: { ...CLAUDE, models: [...CLAUDE.models, { model: 'old', efforts: ['high'], context: null, superseded: 'opus' }] } })
  for (const [model, read] of [['gone', catalog(BOTH)], ['old', superseded]]) {
    const { warning, ...rest } = route({ catalog: read, models: { claude: model } })
    assert.deepEqual(rest, route({ catalog: read }))
    assert.match(warning, new RegExp(`agents-models.*claude:${model}`))
    assert.equal(routeRecord({ ...rest, warning }).warning, warning)
  }
  // A tool that cannot run has no list to compare with.
  assert.equal(route({ catalog: catalog(BOTH, { codex: { installed: false } }), models: { codex: 'sol' } }).warning, undefined)
  // An Opus limit leaves a Sonnet choice alone, and moves an Opus choice to the other tool.
  const blocked = [{ tool: 'claude', family: 'opus', reason: 'usage-limit' }]
  const free = route({ models: { claude: 'sonnet' }, blocked })
  assert.deepEqual([label(free), free.skipped], ['claude/sonnet@high', []])
  const held = route({ models: { claude: 'opus' }, recommended: 'claude/sonnet@high', blocked })
  assert.deepEqual([held.chosen.tool, held.candidates.some((option) => option.tool === 'claude'), held.skipped.map((entry) => entry.reason)], ['codex', false, ['blocked', 'usage-limit']])
})

const chosen = (value) => modelsFromSettings([{ key: 'agents-models', value }])
// Every tool at its own setting, by name.
const OWNED = 'claude:own,codex:own,agy:own'
const DELEGATED = ['worker', 'reviewer', 'scout', 'variant']
test('도구 자체 설정(<도구>:own): 맡김 세션은 난이도가 있어도 모델·에포트 없이 돌고, 워커만 run:이 가리키는 도구에서 그 모델·에포트를 받는다', () => {
  const own = (tool) => ({ tool, model: null, effort: null })
  const unread = catalog(BOTH, { claude: { ...CLAUDE, models: [], error: 'help-unparsed' } })
  for (const read of [catalog(BOTH), unread, null]) for (const role of DELEGATED) {
    const route = (input) => routeAgent({ role, policy: policy(input?.recommended?.startsWith('codex') && ['worker', 'reviewer'].includes(role) ? CODEX_FIRST : BOTH), catalog: read, models: chosen(OWNED), ...input })
    for (const difficulty of [null, 'simple', 'hard']) for (const recommended of [null, 'codex/sol@high', 'codex/retired@low']) {
      const got = route({ difficulty, recommended }), tool = recommended && ['worker', 'reviewer'].includes(role) ? 'codex' : 'claude'
      // A model that Codex does not list is passed over, which only a catalog tells.
      const planned = role === 'worker' && (recommended === 'codex/sol@high' || (recommended && !read))
      if (planned) assert.deepEqual([label(got), got.source], [recommended, 'task'])
      else assert.deepEqual([got.chosen, got.source, got.score], [own(tool), 'own', null], `${role} ${difficulty} ${recommended}`)
      assert.deepEqual(got.candidates.map(runLabel).sort(), planned ? ['claude', recommended] : BOTH)
      if (role === 'worker' && read) assert.deepEqual(got.skipped, recommended === 'codex/retired@low' ? [{ option: { tool: 'codex', model: 'retired', effort: 'low' }, reason: 'model-unavailable' }] : [])
    }
    // A pin wins, and nothing fills in what it leaves open.
    assert.deepEqual([label(route({ explicit: { tool: 'codex' } })), label(route({ explicit: { tool: 'claude', model: 'opus' }, difficulty: 'hard' })), label(route({ explicit: { tool: 'claude', effort: 'low' }, recommended: 'codex/sol@high' }))], ['codex', 'claude/opus', 'claude@low'])
    assert.deepEqual(route({ explicit: { tool: 'claude', model: 'opus', effort: 'max' } }).chosen, { tool: 'claude', model: 'opus', effort: 'max' })
    // With a catalog the reviewer goes to the other tool whatever the worker ran on.
    if (read && role === 'reviewer') for (const worker of [own('claude'), { tool: 'claude', model: 'fable', effort: 'max' }]) assert.equal(label(route({ worker, recommended: 'claude/opus@high' })), 'codex')
    // Usage and limits still move the tool.
    assert.equal(label(route({ usage: { claude: 95 } })), 'codex')
    assert.equal(label(route({ blocked: [{ tool: 'claude', reason: 'usage-limit' }], recommended: 'claude/opus@high', recovery: true })), 'codex')
  }
  // A probe and a coordinator are untouched.
  for (const role of ['probe', 'coordinator']) assert.deepEqual(routeAgent({ role, policy: policy(BOTH), catalog: catalog(BOTH), models: chosen(OWNED) }), routeAgent({ role, policy: policy(BOTH), catalog: catalog(BOTH) }))
})

test('<도구>:difficulty는 설정을 넘기지 않은 경로와 같고, 옆에 own으로 적은 도구는 자체 설정이다', () => {
  for (const role of DELEGATED) for (const difficulty of [null, 'simple', 'normal', 'hard']) for (const recommended of [null, 'claude/opus@low', 'codex/terra@max']) for (const explicit of [{}, { tool: 'codex' }, { model: 'fable' }, { effort: 'low' }]) {
    const input = { role, difficulty, recommended, explicit, policy: policy(BOTH), catalog: catalog(BOTH) }
    assert.deepEqual(routeAgent({ ...input, models: chosen('claude:difficulty,codex:difficulty') }), routeAgent(input))
  }
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), models: chosen('claude:difficulty,codex:own'), ...input })
  assert.deepEqual([label(route({ recommended: 'claude/sonnet@low' })), label(route()), label(route({ recommended: 'codex/sol@high', policy: policy(CODEX_FIRST) }))], ['claude/sonnet@low', 'claude/opus@medium', 'codex/sol@high'])
  assert.deepEqual([label(route({ explicit: { tool: 'codex' } })), label(route({ blocked: [{ tool: 'claude' }] }))], ['codex', 'codex'])
  const mixed = route({ models: chosen('claude:sonnet,codex:own') })
  assert.deepEqual([label(mixed), mixed.source, label(route({ models: chosen('claude:sonnet,codex:own'), explicit: { tool: 'codex' } }))], ['claude/sonnet@medium', 'setting', 'codex'])
})

test('자체 설정에서 빈손으로 끝난 세션 다음은 다른 도구, 없으면 같은 도구의 같은 설정이고 모델을 올리지 않는다', () => {
  const avoid = [{ tool: 'claude', model: null, effort: null }]
  for (const read of [catalog(BOTH), null]) for (const role of DELEGATED) {
    const route = (tools) => routeAgent({ role, policy: policy(tools), catalog: read, models: chosen(OWNED), avoid })
    assert.deepEqual([label(route(BOTH)), route(BOTH).source], ['codex', 'escalated'])
    assert.deepEqual([label(route(['claude'])), route(['claude']).source, route(['claude']).candidates.length], ['claude', 'own', 1])
  }
})

test('혼합 설정: 자체 설정 세션이 빈손으로 끝나면 다른 도구가 그 설정대로 이어받고, 다른 도구가 없을 때만 반복한다', () => {
  const claude = { tool: 'claude', model: null, effort: null }
  const terra = (...efforts) => catalog(BOTH, { codex: { ...CODEX, models: [{ model: 'terra', efforts, context: null, priority: 0 }] } })
  const route = (input) => routeAgent({ role: 'scout', policy: policy(BOTH), models: chosen('codex:difficulty,claude:own'), avoid: [claude], ...input })
  // Codex at its start (terra@medium), whatever else it lists and however low that is.
  for (const efforts of [['medium'], ['medium', 'high']]) for (const models of ['codex:difficulty,claude:own', 'codex:terra,claude:own']) {
    const got = route({ catalog: terra(...efforts), models: chosen(models) })
    assert.deepEqual([label(got), got.source], ['codex/terra@medium', 'escalated'], `${models} ${efforts}`)
  }
  for (const role of DELEGATED) for (const recommended of [null, 'claude/opus@high']) for (const recovery of [false, true]) assert.equal(label(route({ role, recommended, recovery, catalog: terra('medium') })), 'codex/terra@medium')
  // Without another tool: the same setting again.
  for (const input of [{ policy: policy(['claude']) }, { blocked: [{ tool: 'codex' }] }]) {
    const got = route({ catalog: terra('medium'), ...input })
    assert.deepEqual([label(got), got.source], ['claude', 'own'])
  }
  // Once Codex came to nothing too, it is raised from its own level, else the first tool repeats.
  const both = [claude, { tool: 'codex', model: 'terra', effort: 'medium' }]
  assert.equal(label(route({ catalog: terra('medium', 'high'), avoid: both })), 'codex/terra@high')
  assert.equal(label(route({ catalog: terra('medium'), avoid: both })), 'claude')
  // The other way round: the tool at its own setting follows.
  assert.equal(label(route({ catalog: terra('medium'), policy: policy(['codex', 'claude']), avoid: [both[1]] })), 'claude')
})

test('agents-models에 적지 않은 도구는 줄이 없거나 -이거나 다른 도구만 적어도 <도구>:difficulty와 같은 경로다', () => {
  const unread = catalog(BOTH, { claude: { ...CLAUDE, models: [], error: 'help-unparsed' } }), avoid = [{ tool: 'claude', model: null, effort: null }]
  const pins = [{}, { tool: 'claude' }, { tool: 'codex', model: 'sol' }, { model: 'opus' }, { effort: 'low' }]
  const inputs = [null, 'claude/opus@low', 'codex/sol@high', 'codex/retired@low'].flatMap((recommended) => [null, 'simple', 'hard'].flatMap((difficulty) =>
    [[], avoid].flatMap((avoid) => pins.map((explicit) => ({ recommended, difficulty, avoid, explicit })))))
  // [what the owner saved, the same with the unnamed tools written out]
  const saved = [[modelsFromSettings([]), 'claude:difficulty,codex:difficulty'], [chosen('-'), 'claude:difficulty,codex:difficulty'], [chosen('codex:own'), 'claude:difficulty,codex:own']]
  for (const read of [catalog(BOTH), unread, null]) for (const role of [...DELEGATED, 'gaps']) for (const input of inputs) for (const [models, written] of saved) {
    const route = (given) => routeAgent({ role, policy: policy(BOTH), catalog: read, models: given, ...input })
    assert.deepEqual(route(models), route(chosen(written)), `${role} ${written} ${JSON.stringify(input)}`)
  }
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), models: chosen('-'), ...input })
  // A reviewer with no worker and no run: to follow: one class above balanced, high effort.
  assert.equal(label(route({ role: 'reviewer' })), 'claude/opus@high')
  // A tool whose models cannot be read runs at its own setting: only a set or a named effort reaches it.
  for (const role of [...DELEGATED, 'gaps']) {
    const blind = (input) => route({ role, catalog: unread, explicit: { tool: 'claude' }, ...input }).chosen
    assert.deepEqual([blind(), blind({ efforts: set(`${role === 'gaps' ? 'worker' : role}:low`) }).model], [{ tool: 'claude', model: null, effort: null }, null], role)
    assert.deepEqual(blind({ explicit: { tool: 'claude', effort: 'max' } }), { tool: 'claude', model: null, effort: 'max' }, role)
  }
  assert.equal(route({ role: 'scout', catalog: unread, explicit: { tool: 'claude' }, efforts: set('scout:low') }).chosen.effort, 'low')
  // A probe and a coordinator take nothing from the setting, and own is never warned about.
  for (const role of ['probe', 'coordinator']) assert.deepEqual(route({ role }), route({ role, models: chosen(OWNED) }))
  for (const role of DELEGATED) assert.doesNotMatch(route({ role, models: chosen(OWNED) }).warning ?? '', /:own/)
})

test('줄이 없는 도구를 고정한 실행: run: 없는 단위는 난이도의 모델·에포트를 받고, 그 도구의 run:은 적힌 대로다', async () => {
  const route = (input) => routeNamed({ role: 'worker', policy: policy(BOTH), models: chosen('-'), explicit: { tool: 'claude' }, ...input }, async () => catalog(BOTH))
  assert.deepEqual([label(await route()), label(await route({ recommended: 'claude/sonnet@low' }))], ['claude/opus@medium', 'claude/sonnet@low'])
})

test('도구를 고정한 자체 설정 실행은 카탈로그를 읽지 않는다', async () => {
  const route = (explicit) => routeNamed({ policy: policy(BOTH), models: chosen(OWNED), explicit }, () => assert.fail('no catalog read'))
  assert.deepEqual([label(await route({ tool: 'claude' })), label(await route({ tool: 'claude', model: 'opus' }))], ['claude', 'claude/opus'])
})

test('도구를 고정한 실행의 agents-efforts: 지원 목록을 읽어 받는 모델이 없으면 경고와 함께 에포트를 빼고, 도구와 모델은 그대로 둔다', async () => {
  const named = (input, read = async () => catalog(BOTH)) => routeNamed({ role: 'worker', policy: policy(BOTH), models: chosen(OWNED), explicit: { tool: 'claude' }, efforts: set('worker:ultra'), ...input }, read)
  // The tool's own setting (no agents-models): no model Claude lists takes ultra.
  const none = await named({})
  assert.deepEqual(none.chosen, { tool: 'claude', model: null, effort: null })
  assert.match(none.warning, /agents-efforts.*worker:ultra.*claude/)
  // The model of its run: is known, so the effort is fitted to it.
  const planned = await named({ recommended: 'claude/opus@high' })
  assert.deepEqual([label(planned), planned.warning], ['claude/opus@max', undefined])
  const taken = await named({ efforts: set('worker:max') })
  assert.deepEqual([taken.chosen, taken.warning], [{ tool: 'claude', model: null, effort: 'max' }, undefined])
  // A run: is fitted to its model, and one the catalog does not list still runs as written.
  assert.equal(label(await named({ recommended: 'codex/sol@high', explicit: { tool: 'codex' }, models: { codex: 'difficulty' } })), 'codex/sol@xhigh')
  assert.equal(label(await named({ recommended: 'claude/unlisted@high', models: { claude: 'difficulty' } })), 'claude/unlisted@ultra')
  // A tool that cannot be read gets the effort as set; a pinned effort and a role that is not set read nothing.
  assert.equal(label(await named({}, async () => catalog(BOTH, { claude: { ...CLAUDE, loggedIn: false } }))), 'claude@ultra')
  const unread = () => assert.fail('no catalog read')
  assert.equal(label(await named({ explicit: { tool: 'claude', effort: 'ultra' } }, unread)), 'claude@ultra')
  assert.equal(label(await named({ role: 'reviewer' }, unread)), 'claude')
})


const set = (value) => effortsFromSettings([{ key: 'agents-efforts', value }])
const pair = ({ tool, model }) => `${tool}/${model ?? '-'}`
test('agents-efforts: 정한 역할의 경로는 모두 그 에포트로 돌고 도구·모델과 그 순서는 설정 없을 때와 같다', () => {
  const inputs = [{}, { recommended: 'codex/sol@high' }, { recommended: 'claude/sonnet@low', recovery: true }, { difficulty: 'simple' }, { models: { claude: 'opus' } },
    { models: chosen('claude:difficulty') }, { usage: { claude: 95 } }]
  for (const read of [catalog(BOTH), null]) for (const role of EFFORT_ROLES) for (const input of inputs) {
    const base = { role, policy: policy(BOTH), catalog: read, ...input }
    const plain = routeAgent(base), routed = routeAgent({ ...base, efforts: set(`${role}:low`) }), note = `${role} ${JSON.stringify(input)} ${read ? 'catalog' : 'none'}`
    // The default, and a setting for another role, change nothing.
    assert.deepEqual(routeAgent({ ...base, efforts: set('-') }), plain, note)
    assert.deepEqual(routeAgent({ ...base, efforts: set(EFFORT_ROLES.filter((other) => other !== role).map((other) => `${other}:max`).join(',')) }), plain, note)
    assert.deepEqual([pair(routed.chosen), routed.warning], [pair(plain.chosen), plain.warning], note)
    assert.ok(routed.candidates.every((option) => option.effort === 'low'), note)
    // The chain is the plain one, with the routes that now run the same combination folded.
    assert.deepEqual(routed.candidates.map(pair), plain.candidates.map(pair).filter((item, index, all) => all.indexOf(item) === index), note)
  }
  // In place of the effort of the run: and of the difficulty.
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), ...input })
  assert.deepEqual([BOTH, CODEX_FIRST].map((tools) => label(route({ policy: policy(tools), recommended: 'codex/sol@high', efforts: set('worker:medium') }))), ['claude/opus@medium', 'codex/sol@medium'])
  assert.deepEqual([label(route({ role: 'scout', models: chosen('claude:difficulty') })), label(route({ role: 'scout', models: chosen('claude:difficulty'), efforts: set('scout:max') }))], ['claude/sonnet@medium', 'claude/sonnet@max'])
  assert.equal(label(route({ policy: policy(CODEX_FIRST), recommended: 'codex/sol@high', models: { codex: 'terra' }, efforts: set('worker:low') })), 'codex/terra@low')
  // A route that follows one with nothing to show is compared at the effort both run.
  assert.deepEqual(['high', 'low'].map((effort) => label(route({ recommended: 'claude/opus@high', efforts: set(`worker:${effort}`), avoid: [{ tool: 'claude', model: 'opus', effort }] }))), ['codex/sol@high', 'codex/sol@low'])
  // A limit is read against the combination that runs.
  assert.equal(route({ recommended: 'claude/opus@high', efforts: set('worker:low'), blocked: [{ tool: 'claude', model: 'opus', effort: 'low', reason: 'usage-limit' }] }).candidates.some((option) => pair(option) === 'claude/opus'), false)
})

test('agents-efforts: 명시한 에포트가 이기고 probe는 받지 않는다', () => {
  const efforts = set(EFFORT_ROLES.map((role) => `${role}:low`).join(','))
  for (const read of [catalog(BOTH), null]) for (const role of EFFORT_ROLES) for (const models of [{}, chosen(OWNED), { claude: 'opus' }]) {
    const base = { role, policy: policy(BOTH), catalog: read, models, explicit: { tool: 'claude', effort: 'max' }, recommended: 'claude/opus@high' }
    assert.deepEqual(routeAgent({ ...base, efforts }), routeAgent(base), role)
    assert.equal(routeAgent({ ...base, efforts }).chosen.effort, 'max')
  }
  for (const read of [catalog(BOTH), null]) for (const input of [{}, { explicit: { tool: 'codex' } }, { models: chosen(OWNED) }]) {
    const base = { role: 'probe', policy: policy(BOTH), catalog: read, ...input }
    assert.deepEqual(routeAgent({ ...base, efforts: { ...efforts, probe: 'low' } }), routeAgent(base))
  }
})

test('agents-efforts: 모델이 받지 않는 에포트는 그 아래 가장 높은 것, 없으면 가장 낮은 것으로 맞추고 카탈로그가 없으면 그대로 준다', () => {
  const tools = ['agy', 'codex'], probes = { agy: { ...AGY, models: [{ model: 'gemini-neon', efforts: ['medium', 'xhigh'], context: null }, { model: 'gemini-plain', efforts: [], context: null }] } }
  const route = (effort, input = {}) => routeAgent({ role: 'scout', policy: policy(tools), catalog: catalog(tools, probes), models: { agy: 'gemini-neon' }, efforts: set(`scout:${effort}`), ...input })
  assert.deepEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((effort) => label(route(effort))), ['agy/gemini-neon@medium', 'agy/gemini-neon@medium', 'agy/gemini-neon@medium', 'agy/gemini-neon@xhigh', 'agy/gemini-neon@xhigh', 'agy/gemini-neon@xhigh'])
  assert.equal(label(routeAgent({ role: 'reviewer', policy: policy(CODEX_FIRST), catalog: catalog(BOTH), recommended: 'codex/sol@high', efforts: set('reviewer:ultra') })), 'codex/sol@xhigh')
  // A model that takes no effort runs without one, and nothing warns.
  const plain = route('high', { models: { agy: 'gemini-plain' } })
  assert.deepEqual([label(plain), plain.warning], ['agy/gemini-plain', undefined])
  // Without a catalog, and on a tool whose models cannot be read, the effort is given as set.
  assert.equal(label(route('ultra', { catalog: null, explicit: { tool: 'agy' } })), 'agy/gemini-neon@ultra')
  assert.equal(label(routeAgent({ recommended: 'claude/sonnet@high', efforts: set('worker:ultra') })), 'claude/sonnet@ultra')
  const unread = catalog(BOTH, { claude: { ...CLAUDE, models: [], error: 'help-unparsed' } })
  for (const models of [chosen(OWNED), chosen('claude:difficulty')]) assert.equal(label(routeAgent({ role: 'scout', policy: policy(['claude']), catalog: unread, models, efforts: set('scout:ultra') })), 'claude@ultra')
})

test('agents-efforts: 도구 자체 설정에서는 모델 없이 에포트만 주고, 받는 모델이 없으면 에포트를 빼고 설정 이름으로 경고한다', () => {
  for (const role of EFFORT_ROLES) for (const read of [catalog(BOTH), null]) {
    const route = (effort, input = {}) => routeAgent({ role, policy: policy(BOTH), catalog: read, models: chosen(OWNED), efforts: set(`${role}:${effort}`), ...input })
    const got = route('max', { recommended: 'claude/opus@high', difficulty: role === 'scout' ? 'hard' : null })
    assert.deepEqual([got.chosen, got.warning], [{ tool: 'claude', model: role === 'worker' ? 'opus' : null, effort: 'max' }, undefined], role)
    // Claude lists no model at ultra: no effort and a warning, and the next tool is read on its own.
    const none = route('ultra')
    if (read) assert.match(none.warning, new RegExp(`agents-efforts.*${role}:ultra.*claude`))
    assert.deepEqual([none.chosen, Boolean(none.warning)], [{ tool: 'claude', model: null, effort: read ? null : 'ultra' }, Boolean(read)], role)
    const codex = route('max', { explicit: { tool: 'codex' } })
    assert.deepEqual([codex.chosen, Boolean(codex.warning)], [{ tool: 'codex', model: null, effort: read ? null : 'max' }, Boolean(read)], role)
    // A pinned model is fitted as any model.
    assert.equal(label(route('max', { explicit: { tool: 'codex', model: 'sol' } })), read ? 'codex/sol@xhigh' : 'codex/sol@max')
  }
  // A coordinator without the mode runs its tool's own setting too, and both warnings are kept.
  assert.equal(label(routeAgent({ role: 'coordinator', policy: policy(BOTH), catalog: catalog(BOTH), efforts: set('coordinator:medium') })), 'claude@medium')
  const both = routeAgent({ role: 'scout', policy: policy(BOTH), catalog: catalog(BOTH), models: { ...chosen('codex:retired,claude:own') }, efforts: set('scout:ultra') })
  assert.match(both.warning, /agents-models.*codex:retired.*agents-efforts.*scout:ultra/)
  assert.equal(routeRecord(both).warning, both.warning)
  // routeNamed hands the setting on.
  return Promise.all([null, 'claude/opus@high'].map(async (recommended) => {
    const named = await routeNamed({ role: 'worker', explicit: { tool: 'claude' }, recommended, models: { claude: 'difficulty' }, efforts: set('worker:low') }, async () => catalog(BOTH))
    assert.equal(named.chosen.effort, 'low')
    assert.equal(pair(named.chosen), 'claude/opus')
  }))
})

// agy with its own models, one of them without a family word, and two of another maker's group.
const NOW = Date.parse('2026-01-05T00:00:00Z'), after = (ms) => new Date(NOW + ms).toISOString(), HOUR = 3_600_000
const GROUPED = { ...AGY, models: ['gemini-neon', 'gemini-hydrogen', 'gemini-pro-orchestrator', 'claude-opus-5-5', 'claude-sonnet-5-5'].map((model) => ({ model, efforts: ['low', 'medium', 'high'], context: null })) }
const others = ({ tool, model }) => tool === 'agy' && Boolean(model?.startsWith('claude-'))
const figure = (own, group, resetAt = after(HOUR)) => ({ percent: own, resetAt, at: after(0), ...(group === undefined ? {} : { groups: [{ id: '3p', percent: group, resetAt }] }) })
// What a dispatch hands in, from a record with these figures.
const dispatch = (usage, now = NOW) => {
  const { held, ...rest } = routingLimits(limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage })), ['agy', 'claude', 'codex'], now)
  return { ...rest, blocked: limitBlocks(held) }
}

test('a full group of models stops the models of that group, and the other group of the tool still runs', () => {
  const tools = ['agy', 'claude'], read = catalog(tools, { agy: GROUPED }), route = (input) => routeAgent({ policy: policy(tools), catalog: read, ...input })
  const own = dispatch({ 'agy/default': figure(100, 0) }), group = dispatch({ 'agy/default': figure(0, 100) })
  for (const role of ['worker', 'reviewer', 'variant', 'scout', 'coordinator', 'probe']) for (const models of [{}, chosen(OWNED), chosen('agy:gemini-neon,claude:difficulty'), chosen('agy:claude-opus-5-5,claude:difficulty')]) {
    // The own group: also agy at its own setting and the model without a family word.
    const spent = route({ role, models, ...own }).candidates.filter(({ tool }) => tool === 'agy')
    assert.deepEqual(spent.filter((option) => !others(option)), [], role)
    const kept = route({ role, models, ...group }).candidates.filter(({ tool }) => tool === 'agy')
    assert.deepEqual(kept.filter(others), [], role)
    if (!models.agy?.startsWith('claude-') || role === 'probe') assert.ok(kept.length, `${role} keeps the own models`)
  }
  assert.ok(route(own).candidates.some(others))
  const only = (input) => label(route({ explicit: { tool: 'agy' }, ...input }))
  assert.deepEqual([only(own), only(group), only({ difficulty: 'simple', ...own }), only({ difficulty: 'simple', ...group })],
    ['agy/claude-opus-5-5@medium', 'agy/gemini-neon@medium', 'agy/claude-sonnet-5-5@low', 'agy/gemini-hydrogen@high'])
  // Whichever model the catalog keeps for a class, the one of the other group takes its place.
  const pair = (models) => ({ catalog: catalog(tools, { agy: { ...AGY, models: models.map((model, priority) => ({ model, efforts: ['high'], context: null, priority })) } }) })
  for (const models of [['gemini-neon', 'claude-opus-5-5'], ['claude-opus-5-5', 'gemini-neon']]) {
    assert.deepEqual([{}, own, group].map((input) => only({ ...pair(models), ...input })), [`agy/${models[0]}@high`, 'agy/claude-opus-5-5@high', 'agy/gemini-neon@high'])
  }
  // A conversation has no models to fall back on: the tool's own setting, or the model the owner chose.
  const talk = (input) => only({ role: 'coordinator', catalog: { ...read, options: [] }, ...input })
  assert.deepEqual([talk(own), talk(group), talk({ models: { agy: 'claude-opus-5-5' }, ...own }), talk({ models: { agy: 'claude-opus-5-5' }, ...group })], ['-', 'agy', 'agy/claude-opus-5-5', '-'])
  // As written, without a catalog.
  const written = (recommended, input) => runLabel(routeAgent({ policy: policy(tools), recommended, ...input }).chosen)
  assert.deepEqual([written('agy/claude-opus-5-5@high', own), written('agy/gemini-neon@high', own), written('agy/claude-opus-5-5@high', group), written('agy/gemini-pro-orchestrator@high', group)],
    ['agy/claude-opus-5-5@high', 'claude', 'claude', 'agy/gemini-pro-orchestrator@high'])
})

test('the switch rule compares a model of a group with the percent of its group, and every other option with the figure of the account', () => {
  const tools = ['agy', 'claude'], read = catalog(tools, { agy: GROUPED }), route = (input) => routeAgent({ policy: policy(tools), catalog: read, ...input })
  const opus = 'agy/claude-opus-5-5@high', neon = 'agy/gemini-neon@high'
  const group = dispatch({ 'agy/default': figure(10, 95) }), own = dispatch({ 'agy/default': figure(95, 10) })
  assert.deepEqual([group.blocked, own.blocked], [[], []])
  // The run: runs as written under the switch of its own group, and yields to another option past it.
  assert.deepEqual([label(route({ recommended: neon, ...group })), label(route({ recommended: opus, ...own }))], [neon, opus])
  const past = route({ recommended: opus, ...group })
  assert.deepEqual([past.source, others(past.chosen), past.skipped], ['nearest', false, [{ option: { tool: 'agy', model: 'claude-opus-5-5', effort: 'high' }, reason: 'over-switch' }]])
  assert.equal(label(route({ explicit: { tool: 'agy' }, recommended: opus, ...group })), neon)
  assert.equal(label(route({ explicit: { tool: 'agy' }, recommended: neon, ...own })), opus)
  // A reviewer keeps its class first and takes the group under the switch within it.
  const review = (input) => label(route({ role: 'reviewer', worker: { tool: 'claude', model: 'opus', effort: 'high' }, ...input }))
  assert.deepEqual([review(group), review(own)], [neon, opus])
  // For the other roles an option past the switch stays behind every option under it.
  for (const input of [group, own]) for (const role of ['worker', 'scout', 'probe']) {
    const behind = route({ role, ...input }).candidates.map((option) => option.tool === 'agy' && others(option) === (input === group))
    assert.ok(behind.includes(true) && behind.indexOf(true) > behind.lastIndexOf(false), role)
  }
  // At its own setting, and with a model without a family word, the tool counts by the figure of the account.
  assert.deepEqual([group, own].map((input) => route({ models: chosen(OWNED), ...input }).chosen.tool), ['agy', 'claude'])
  assert.deepEqual([group, own].map((input) => route({ recommended: 'agy/gemini-pro-orchestrator@high', ...input }).source), ['task', 'nearest'])
  // Each account by its own group. A group without a figure is not known to be past the switch.
  const accounts = ['default', 'team'].map((name) => ({ label: name, loggedIn: true }))
  const account = (recommended, usage) => route({ catalog: catalog(tools, { agy: { ...GROUPED, accounts } }), recommended, ...dispatch(usage) }).chosen.account
  const usage = { 'agy/default': figure(10, 95), 'agy/team': figure(95, 10) }
  assert.deepEqual([account(opus, usage), account(neon, usage), account(opus, { 'agy/default': figure(95) })], ['team', 'default', 'default'])
  // A caller that hands in the usage alone hands in the groups with it.
  const store = limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage: { 'agy/default': figure(10, 95) } }))
  assert.deepEqual(route({ recommended: opus, usage: routingUsage(store, tools, NOW) }), route({ recommended: opus, usage: group.usage, groups: group.groups }))
  assert.equal(route({ recommended: opus, usage: routingUsage(store, tools, NOW) }).source, 'nearest')
})

test('a conversation counts with the tool\'s own models unless its owner chose one of the other group, also with the whole catalog', () => {
  const tools = ['agy', 'claude'], read = catalog(tools, { agy: GROUPED })
  const talk = (figures, models = {}) => routeAgent({ role: 'coordinator', policy: policy(tools), catalog: read, models, ...dispatch({ 'agy/default': figures }) })
  // Full or past the switch: the room of the other group is none for the tool's own setting.
  for (const own of [100, 95]) assert.equal(label(talk(figure(own, 0))), 'claude')
  assert.deepEqual(talk(figure(100, 0)).candidates.filter(({ tool }) => tool === 'agy'), [])
  assert.deepEqual([label(talk(figure(0, 100))), talk(figure(0, 100)).candidates.some(others)], ['agy', false])
  const opus = { agy: 'claude-opus-5-5' }
  assert.deepEqual([label(talk(figure(100, 0), opus)), label(talk(figure(0, 100), opus)), label(talk(figure(0, 95), opus))], ['agy/claude-opus-5-5', 'claude', 'claude'])
})

test('a weekly window past the switch keeps an account and a group behind the next tool after their short window reset', () => {
  const windows = [{ spanMs: 5 * HOUR, percent: 100, resetAt: after(HOUR) }, { spanMs: 168 * HOUR, percent: 96, resetAt: after(72 * HOUR) }], full = { percent: 100, resetAt: after(HOUR), windows }
  const tools = ['agy', 'claude'], open = { percent: 0, resetAt: null }
  const route = (figures, now, input) => routeAgent({ policy: policy(tools), catalog: catalog(tools, { agy: GROUPED }), ...dispatch({ 'agy/default': { at: after(0), ...figures } }, now), ...input })
  const own = { ...full, groups: [{ id: '3p', ...open }] }, group = { ...open, groups: [{ id: '3p', ...full }] }
  for (const now of [NOW, NOW + 2 * HOUR]) {
    assert.equal(route(own, now, { models: chosen(OWNED) }).chosen.tool, 'claude')
    const got = route(group, now, { preferred: prefer('agy/claude-opus-5-5@high,claude/opus@high') })
    assert.deepEqual([label(got), passed(got)], ['claude/opus@high', [['agy/claude-opus-5-5@high', now === NOW ? 'usage-limit' : 'over-switch']]])
  }
  const later = NOW + 72 * HOUR
  assert.deepEqual([route(own, later, { models: chosen(OWNED) }).chosen.tool, label(route(group, later, { preferred: prefer('agy/claude-opus-5-5@high') }))], ['agy', 'agy/claude-opus-5-5@high'])
})

test('an account with a full window is passed over as at its limit until the reset, and then runs again without a new read', () => {
  const accounts = ['default', 'team'].map((name) => ({ label: name, loggedIn: true }))
  for (const [tool, probe] of [['claude', CLAUDE], ['codex', CODEX], ['agy', GROUPED]]) {
    const route = (usage, now, tools = [tool]) => routeAgent({ policy: policy(tools), catalog: catalog(BOTH.concat('agy'), { [tool]: { ...probe, accounts } }), models: chosen(OWNED), ...dispatch(usage, now) })
    const one = { [`${tool}/default`]: figure(100), [`${tool}/team`]: figure(95) }, both = { ...one, [`${tool}/team`]: figure(100, undefined, after(2 * HOUR)) }
    // Past the switch still runs, and full does not.
    assert.equal(route(one, NOW).chosen.account, 'team')
    const none = route(both, NOW)
    assert.deepEqual([none.chosen, none.skipped], [null, accounts.map(({ label: account }) => ({ option: { tool, account }, reason: 'usage-limit' }))])
    assert.notEqual(route(both, NOW, [tool, ...BOTH.filter((name) => name !== tool)]).chosen.tool, tool)
    assert.equal(route(both, NOW + HOUR).chosen.account, 'default')
  }
})

// What the coordinator would like: `--prefer` as routeAgent takes it.
const prefer = (value) => parsePreferences(value)
const passed = (route) => route.preference.passed.map(({ option, reason }) => [runLabel(option), reason])

test('a preference is read as <tool>[/<model>][@<effort>], several with commas, and another form is refused with the right one', () => {
  assert.deepEqual(prefer('codex, claude/opus@high,agy@low,claude/claude-opus-9[1m]'), [{ tool: 'codex' }, { tool: 'claude', model: 'opus', effort: 'high' }, { tool: 'agy', effort: 'low' }, { tool: 'claude', model: 'claude-opus-9[1m]' }])
  for (const wrong of ['', ',', 'codex,', 'gemini', 'claude/', 'claude/@high', 'claude/opus@', 'claude/opus@loud', 'claude@high@low', 'claude/opus high', 'claude:opus', '@high']) {
    assert.throws(() => prefer(wrong), (error) => /<도구>\[\/<모델>\]\[@<에포트>\].*codex,claude\/opus@high/.test(error.message), JSON.stringify(wrong))
  }
})

test('--prefer beside an option that pins the tool or the model is refused by one check, and an effort or a difficulty goes with it', () => {
  for (const pins of [{ provider: 'claude' }, { providers: 'claude,codex' }, { model: 'opus' }, { provider: 'claude', model: 'opus' }]) {
    assert.throws(() => preferencesOf({ prefer: 'codex', ...pins }), (error) => /조정자의 선택/.test(error.message) && /사용자가 고정한/.test(error.message) && Object.keys(pins).every((name) => error.message.includes(`--${name}`)))
    assert.deepEqual(preferencesOf(pins), [])
  }
  assert.throws(() => preferencesOf({ prefer: 'opus' }), /읽을 수 없습니다/)
  assert.deepEqual(preferencesOf({ prefer: 'codex', provider: 'auto', effort: 'low', difficulty: 'hard', reviewerProvider: 'claude', reviewerModel: 'opus' }), [{ tool: 'codex' }])
})

test('the first preference that can run is chosen before the run: and before the start by difficulty', () => {
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), ...input })
  for (const input of [{}, { recommended: 'claude/opus@high' }, { difficulty: 'hard' }, { role: 'scout', difficulty: 'simple' }, { role: 'variant' }, { recommended: 'claude/opus@high', recovery: true }]) {
    const got = route({ ...input, preferred: prefer('codex/terra@low,claude/haiku@low') })
    assert.deepEqual([label(got), got.source, got.preference], ['codex/terra@low', 'preference', { asked: prefer('codex/terra@low,claude/haiku@low'), passed: [] }])
    // After it the next preference, then the order without one.
    const plain = route(input).candidates.map(runLabel), named = ['codex/terra@low', 'claude/haiku@low']
    assert.deepEqual(got.candidates.map(runLabel), [...named, ...plain.filter((item) => !named.includes(item))])
  }
  const got = route({ recommended: 'claude/opus@high', preferred: prefer('codex/terra@low') })
  assert.deepEqual(routeRecord(got), { tool: 'codex', model: 'terra', effort: 'low', source: 'preference', recommended: 'claude/opus@high', kind: 'code', parts: { ...EVEN, preference: 1.1 }, preference: { asked: prefer('codex/terra@low'), passed: [] } })
  assert.equal(got.score, got.candidates[0].score)
  // A tool alone: the route it gets without the preference, at the preferred effort when there is one.
  for (const [asked, input, wanted] of [['codex', {}, 'codex/sol@medium'], ['codex', { difficulty: 'simple' }, 'codex/luna-mini@high'], ['codex@low', {}, 'codex/sol@low'],
    ['codex', { recommended: 'codex/terra@max' }, label(route({ recommended: 'codex/terra@max', explicit: { tool: 'codex' } }))], ['claude', { recommended: 'claude/sonnet@low' }, 'claude/sonnet@low']]) {
    assert.equal(label(route({ ...input, preferred: prefer(asked) })), wanted, asked)
  }
  // A probe and a coordinator have none.
  for (const role of ['probe', 'coordinator']) assert.deepEqual(route({ role, preferred: prefer('codex/terra@low') }), route({ role }))
})

test('a preference that cannot run now is passed over with its reason: the next one, then the route without a preference', () => {
  const signedOut = (tool) => ({ [tool]: { ...(tool === 'codex' ? CODEX : AGY), loggedIn: false } })
  const cases = [
    ['not-installed', {}, 'agy/gemini-neon@high'],
    ['not-logged-in', { catalog: catalog(ALL, signedOut('agy')) }, 'agy/gemini-neon@high'],
    ['model-unavailable', { catalog: catalog(ALL, { agy: AGY }) }, 'agy/gemini-retired@high'],
    ['not-in-policy', { catalog: catalog(ALL, { agy: AGY }), policy: policy(BOTH) }, 'agy/gemini-neon@high'],
    ['usage-limit', { catalog: catalog(ALL, { agy: AGY }), blocked: [{ tool: 'agy', reason: 'usage-limit' }] }, 'agy/gemini-neon@high'],
    ['over-switch', { catalog: catalog(ALL, { agy: AGY }), usage: { agy: 95 } }, 'agy/gemini-neon@high'],
    ['catalog-unread', { catalog: null }, 'agy/gemini-neon@high'],
  ]
  for (const [reason, input, asked] of cases) for (const role of DELEGATED) for (const models of [{}, chosen(OWNED)]) for (const recommended of [null, 'claude/sonnet@low']) {
    const base = { role, recommended, models, policy: policy(ALL), catalog: catalog(ALL), ...input }, note = `${reason} ${role} ${recommended}`
    const plain = routeAgent(base), none = routeAgent({ ...base, preferred: prefer(asked) })
    assert.deepEqual([label(none), none.source, passed(none)], [label(plain), plain.source, [[asked, reason]]], note)
    assert.ok(none.chosen, note)
    if (!base.catalog) continue
    const next = routeAgent({ ...base, preferred: prefer(`${asked},codex/terra@low`) })
    assert.deepEqual([label(next), next.source, passed(next)], ['codex/terra@low', 'preference', [[asked, reason]]], note)
  }
  const route = (input) => routeAgent({ policy: policy(ALL), catalog: catalog(ALL, { agy: AGY }), ...input })
  // Past the switch it still runs while nothing else is under it, and in place of an empty route it runs too.
  assert.equal(route({ usage: { agy: 95, claude: 95, codex: 91 }, preferred: prefer('agy') }).source, 'preference')
  assert.deepEqual([label(route({ usage: { agy: 95 }, blocked: BOTH.map((tool) => ({ tool })), preferred: prefer('agy/gemini-neon@low') }))], ['agy/gemini-neon@low'])
  // Only the model at its limit: the tool runs another one when no model was named.
  const opus = [{ tool: 'claude', family: 'opus', reason: 'usage-limit' }]
  assert.deepEqual(passed(route({ blocked: opus, preferred: prefer('claude/opus@high,claude/sonnet@high') })), [['claude/opus@high', 'usage-limit']])
  assert.equal(label(route({ blocked: opus, preferred: prefer('claude/opus@high,claude/sonnet@high') })), 'claude/sonnet@high')
  // Nothing can run: as without a preference.
  const empty = route({ blocked: ALL.map((tool) => ({ tool, reason: 'usage-limit' })), preferred: prefer('codex,agy') })
  assert.deepEqual([empty.chosen, empty.source, passed(empty)], [null, 'none', [['codex', 'usage-limit'], ['agy', 'usage-limit']]])
  assert.equal(routeRecord(empty), null)
  // The account under the switch takes it.
  const accounts = ['default', 'team'].map((name) => ({ label: name, loggedIn: true })), two = catalog(BOTH, { codex: { ...CODEX, accounts } })
  assert.equal(route({ catalog: two, policy: policy(BOTH), usage: { 'codex/default': 95, 'codex/team': 10 }, preferred: prefer('codex/terra') }).chosen.account, 'team')
  // Its only account under the switch does not take that model: it would run past the switch.
  const past = { catalog: two, policy: policy(BOTH), usage: { 'codex/default': 95, 'codex/team': 10 }, blocked: [{ tool: 'codex', account: 'team', family: 'terra', reason: 'usage-limit' }] }
  assert.deepEqual([passed(route({ ...past, preferred: prefer('codex/terra') })), route({ ...past, preferred: prefer('codex/sol') }).chosen.account], [[['codex/terra', 'over-switch']], 'team'])
  assert.deepEqual(passed(route({ catalog: two, policy: { ...policy(BOTH), excludedAccounts: ['codex/default', 'codex/team'] }, preferred: prefer('codex/terra') })), [['codex/terra', 'not-in-policy']])
})

test('a preferred effort is fitted, the effort of the role replaces it and the chosen model of the tool stands over the preferred one', () => {
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), recommended: 'claude/sonnet@low', ...input })
  const seen = (input) => { const got = route(input); return [label(got), got.source, passed(got)] }
  assert.deepEqual(seen({ preferred: prefer('codex/sol@max') }), ['codex/sol@xhigh', 'preference', [['codex/sol@max', 'effort-unsupported']]])
  assert.deepEqual(seen({ preferred: prefer('codex/sol@max'), efforts: set('worker:medium') }), ['codex/sol@medium', 'preference', [['codex/sol@max', 'agents-efforts']]])
  assert.deepEqual(seen({ preferred: prefer('codex/sol'), efforts: set('worker:medium') }), ['codex/sol@medium', 'preference', []])
  // The preferred model need not be listed when another one runs in its place. The effort stays the preferred one.
  for (const asked of ['codex/sol@low', 'codex/retired@low']) assert.deepEqual(seen({ preferred: prefer(asked), models: chosen('codex:terra') }), ['codex/terra@low', 'preference', [[asked, 'agents-models']]])
  assert.deepEqual(seen({ preferred: prefer('codex/terra@low'), models: chosen('codex:terra') }), ['codex/terra@low', 'preference', []])
  // A model that takes no effort runs without one.
  const plain = catalog(['agy'], { agy: { ...AGY, models: [{ model: 'gemini-plain', efforts: [], context: null }] } })
  assert.deepEqual(seen({ catalog: plain, policy: policy(['agy']), preferred: prefer('agy/gemini-plain@high') }), ['agy/gemini-plain', 'preference', [['agy/gemini-plain@high', 'effort-unsupported']]])
})

test('an explicit pin stands over every preference', () => {
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), ...input }), preferred = prefer('codex/terra@low,claude/haiku@low')
  for (const models of [{}, chosen(OWNED), chosen('codex:sol,claude:difficulty')]) for (const explicit of [{ tool: 'claude' }, { model: 'opus' }, { tool: 'codex', model: 'sol', effort: 'high' }]) for (const role of DELEGATED) {
    const { preference, ...got } = route({ role, models, explicit, preferred })
    assert.deepEqual(got, route({ role, models, explicit }))
    assert.deepEqual(preference.passed.map(({ reason }) => reason), ['pinned', 'pinned'])
  }
  // A pinned effort alone holds on the preferred model, and one that does not take it is passed over.
  const max = route({ explicit: { effort: 'max' }, preferred: prefer('codex/terra@low,claude/sonnet@low') })
  assert.deepEqual([label(max), max.source, passed(max)], ['claude/sonnet@max', 'preference', [['codex/terra@low', 'effort-unsupported'], ['claude/sonnet@low', 'pinned']]])
})

test('at its own setting a tool takes the model and the effort of a preference or of the run: on it, and no other session does', () => {
  const route = (input) => routeAgent({ policy: policy(input.recommended ? CODEX_FIRST : BOTH), catalog: catalog(BOTH), models: chosen(OWNED), ...input })
  const seen = (input) => { const got = route(input); return [label(got), got.source] }
  for (const role of DELEGATED) {
    assert.deepEqual(seen({ role, preferred: prefer('codex/sol@high') }), ['codex/sol@high', 'preference'])
    // Only what it names, and an effort that no model of the tool takes is left out.
    assert.deepEqual(['codex/sol', 'codex@low', 'codex', 'codex@max'].map((asked) => seen({ role, preferred: prefer(asked) })[0]), ['codex/sol', 'codex@low', 'codex', 'codex'])
    // A fallback on another tool, and a session with neither.
    assert.deepEqual(seen({ role, preferred: prefer('codex/sol@high'), blocked: [{ tool: 'codex' }] }), ['claude', 'own'])
    assert.deepEqual(seen({ role }), ['claude', 'own'])
  }
  assert.deepEqual(seen({ recommended: 'codex/sol@high' }), ['codex/sol@high', 'task'])
  assert.deepEqual(seen({ recommended: 'codex/sol@high', blocked: [{ tool: 'codex', reason: 'usage-limit' }] }), ['claude', 'own'])
  assert.deepEqual(seen({ recommended: 'codex/sol@high', usage: { codex: 95 } }), ['claude', 'own'])
  assert.deepEqual(seen({ recommended: 'codex/sol@high', preferred: prefer('claude') }), ['claude', 'preference'])
  assert.deepEqual(seen({ recommended: 'codex/sol@high', preferred: prefer('codex') }), ['codex/sol@high', 'preference'])
  // A limit on another model of the tool does not stop the one that the run: names. The tool without a model may run any.
  const terra = [{ tool: 'codex', family: 'terra', reason: 'usage-limit' }]
  assert.deepEqual(['codex/sol@high', 'codex/terra@high', null].map((recommended) => seen({ recommended, blocked: terra, policy: policy(['codex', 'claude']) })), [['codex/sol@high', 'task'], ['claude', 'own'], ['claude', 'own']])
  // An effort that the model of the run: does not take: the tool still comes first, at its own setting.
  const some = route({ recommended: 'codex/sol@max' })
  assert.deepEqual([label(some), some.source, some.skipped], ['codex', 'own', [{ option: { tool: 'codex', model: 'sol', effort: 'max' }, reason: 'effort-unsupported' }]])
  // Without a catalog the run: is taken as written, and a reviewer has no model of it.
  assert.deepEqual(seen({ recommended: 'codex/sol@high', catalog: null }), ['codex/sol@high', 'task'])
  assert.deepEqual([null, catalog(BOTH)].map((read) => seen({ role: 'reviewer', recommended: 'codex/sol@high', catalog: read })), [['codex', 'own'], ['codex', 'own']])
  // A named difficulty changes nothing on a tool without a model: a preference for one never brings that about.
  const hard = { role: 'scout', difficulty: 'hard', models: chosen('claude:difficulty,codex:own') }
  const got = route({ ...hard, preferred: prefer('codex,codex@low') })
  assert.deepEqual([label(got), passed(got)], ['claude/opus@high', [['codex', 'difficulty-unapplied'], ['codex@low', 'difficulty-unapplied']]])
  assert.equal(label(route({ ...hard, preferred: prefer('codex/sol') })), 'codex/sol')
})

test('after a session with nothing to show its preference is passed over while another combination can run', () => {
  const route = (input) => routeAgent({ role: 'scout', policy: policy(BOTH), catalog: catalog(BOTH), ...input })
  const avoid = [{ tool: 'codex', model: 'terra', effort: 'medium' }]
  const got = route({ avoid, preferred: prefer('codex/terra@medium') })
  assert.deepEqual([label(got), got.source, passed(got)], [label(route({ avoid })), route({ avoid }).source, [['codex/terra@medium', 'avoided']]])
  const next = route({ avoid, preferred: prefer('codex/terra@medium,claude/haiku@low,claude/opus@high') })
  assert.deepEqual([label(next), next.source, passed(next).map(([, reason]) => reason)], ['claude/opus@high', 'preference', ['avoided', 'avoided']])
  // A pinned effort stays and does not bring the avoided combination back.
  const opus = [{ tool: 'claude', model: 'opus', effort: 'high' }]
  for (const role of DELEGATED) {
    const pinned = route({ role, avoid: opus, explicit: { effort: 'high' }, preferred: prefer('claude/opus@high,codex/sol@high') })
    assert.deepEqual([label(pinned), pinned.source, passed(pinned)], ['codex/sol@high', 'preference', [['claude/opus@high', 'avoided']]], role)
  }
  assert.equal(label(route({ avoid: opus, explicit: { effort: 'xhigh' }, preferred: prefer('claude/opus,codex/sol') })), 'claude/opus@xhigh')
  // Also the order behind the preference leaves it then. Without a preference the pinned effort repeats it as before.
  for (const role of DELEGATED) {
    const alone = { role, avoid: opus, explicit: { effort: 'high' } }
    const left = route({ ...alone, preferred: prefer('claude/opus@high') })
    assert.deepEqual([label(left), left.source, passed(left)], ['codex/sol@high', 'escalated', [['claude/opus@high', 'avoided']]], role)
    assert.equal(route({ ...alone, recommended: 'claude/opus@high' }).source, 'explicit', role)
  }
  // Nothing else can run: the same combination again, which is no preference passed over.
  const one = { ...CODEX, models: [{ model: 'terra', efforts: ['medium'], context: null, priority: 0 }] }
  const again = route({ avoid, policy: policy(['codex']), catalog: catalog(['codex'], { codex: one }), preferred: prefer('codex/terra@medium') })
  assert.deepEqual([label(again), passed(again)], ['codex/terra@medium', []])
})

test('beside a named difficulty a tool that would run without a model is no option: a preference past the switch runs', () => {
  const usage = { claude: 95, codex: 10 }, run = 'claude/opus@high'
  for (const role of ['scout', 'variant']) {
    const route = (input) => routeAgent({ role, policy: policy(BOTH), catalog: catalog(BOTH), models: chosen(OWNED), usage, preferred: prefer(run), ...input })
    const got = route({ difficulty: 'hard' })
    assert.deepEqual([label(got), got.source, passed(got)], [run, 'preference', []])
    // Without one codex can run, and by difficulty it takes a named one.
    for (const input of [{}, { difficulty: 'hard', models: chosen('codex:difficulty,claude:own') }]) assert.deepEqual([route(input).chosen.tool, passed(route(input))], ['codex', [[run, 'over-switch']]])
  }
})

test('behind a preference that is passed over stand only the options that take the difficulty, while there is one', () => {
  const route = (setting, asked, input) => routeAgent({ role: 'scout', difficulty: 'hard', policy: policy(ALL), catalog: catalog(ALL, { agy: GROUPED }), models: chosen(setting), usage: { claude: 95, codex: 10, agy: 10 }, preferred: prefer(asked), ...input })
  for (const [asked, reason] of [['claude/opus@high', 'over-switch'], ['codex/retired', 'model-unavailable'], ['codex', 'difficulty-unapplied']]) {
    const got = route('agy:difficulty,claude:own,codex:own', asked)
    assert.deepEqual([got.chosen.tool, Boolean(got.chosen.model), passed(got), got.candidates.some(({ tool, model }) => tool !== 'agy' && !model)], ['agy', true, [[asked, reason]], false])
  }
  // None takes it: the order as it is, which the caller refuses.
  assert.equal(label(route(OWNED, 'codex/retired')), 'codex')
})

test('a preferred tool whose every combination is at a limit is passed over, never run without a model', () => {
  const agy = { ...GROUPED, models: GROUPED.models.filter(({ model }) => model.startsWith('claude-')) }
  const route = (role, asked, input) => routeAgent({ role, policy: policy(ALL), catalog: catalog(ALL, { agy }), ...dispatch({ 'agy/default': figure(10, 100) }), preferred: prefer(asked), ...input })
  for (const role of ['worker', 'reviewer', 'scout', 'variant']) for (const input of [{}, { explicit: { effort: 'high' } }, { recommended: 'codex/terra@high' }, { efforts: set(`${role}:high`) }]) {
    for (const asked of ['agy', 'agy@high']) {
      const got = route(role, `${asked},claude/opus`, input)
      assert.deepEqual([got.chosen.tool, got.chosen.model, got.source, passed(got)[0]], ['claude', 'opus', 'preference', [asked, 'usage-limit']])
    }
  }
  // At its own setting it has a combination without a model, which counts with its own models.
  assert.equal(label(route('scout', 'agy', { models: chosen(OWNED) })), 'agy')
})

test('a named tool at its own setting leaves the model of a run: that is at a limit, past the switch or not listed', async () => {
  const listing = catalog(ALL, { agy: GROUPED })
  const named = (tool, recommended, input) => routeNamed({ policy: policy(ALL), models: chosen(OWNED), explicit: { tool }, recommended, ...input }, async () => listing)
  const group = dispatch({ 'agy/default': figure(10, 100) }), run = 'agy/claude-opus-5-5@high'
  // The owner's effort for the role changes the effort alone.
  for (const [efforts, effort] of [[{}, ''], [set('worker:low'), '@low']]) {
    for (const [share, reason] of [[100, 'usage-limit'], [95, 'over-switch']]) {
      const got = await named('agy', run, { ...dispatch({ 'agy/default': figure(10, share) }), efforts })
      assert.deepEqual([label(got), got.skipped.some((entry) => entry.option.model === 'claude-opus-5-5' && [reason, efforts.worker && share === 100 && 'blocked'].includes(entry.reason))], [`agy${effort}`, true])
    }
    // Past the switch on both sides, as with one group: the run: stays.
    assert.equal(label(await named('agy', run, { ...dispatch({ 'agy/default': figure(95, 95) }), efforts })), `agy/claude-opus-5-5${effort || '@high'}`)
    assert.equal(label(await named('agy', run, { efforts })), `agy/claude-opus-5-5${effort || '@high'}`)
  }
  assert.equal(label(await named('codex', 'codex/retired@high', { efforts: set('worker:low') })), 'codex@low')
  // Its own group is full: the run: goes on, and one that is not listed leaves nothing. A model that the user named stays.
  const own = dispatch({ 'agy/default': figure(100, 10) })
  assert.equal(label(await named('agy', run, own)), run)
  assert.equal((await named('agy', 'agy/retired@high', { ...own, efforts: set('worker:low') })).chosen, null)
  assert.equal((await named('agy', run, { ...group, explicit: { tool: 'agy', model: 'claude-opus-5-5' } })).chosen, null)
  // A run: that can run reads no list, and a tool that the list says nothing of runs as written.
  const codex = (input, read) => routeNamed({ policy: policy(ALL), models: chosen(OWNED), explicit: { tool: 'codex' }, recommended: 'codex/sol@high', ...input }, read)
  assert.equal(label(await codex({}, () => assert.fail('no catalog read'))), 'codex/sol@high')
  assert.equal(label(await codex({ efforts: set('worker:low') }, async () => catalog(ALL, { codex: { ...CODEX, loggedIn: false } }))), 'codex/sol@low')
})

test('at its own setting a run: hands no effort to another model that is pinned, nor its model to a pinned effort that it does not take', async () => {
  const agy = { ...AGY, models: [['gemini-4-neon', ['low']], ['claude-opus-5-5', ['low', 'high']]].map(([model, efforts]) => ({ model, efforts, context: null })) }
  const listing = catalog(ALL, { agy }), opus = 'agy/claude-opus-5-5@high', neon = 'agy/gemini-4-neon@low'
  const input = (recommended, pin, more) => ({ policy: policy(ALL), models: chosen(OWNED), explicit: { tool: 'agy', ...pin }, recommended, ...more })
  const both = async (...args) => [label(routeAgent({ ...input(...args), catalog: listing })), label(await routeNamed(input(...args), async () => listing))]
  for (const [recommended, pin, expected] of [
    [opus, { model: 'gemini-4-neon' }, 'agy/gemini-4-neon'], [opus, { model: 'claude-opus-5-5' }, opus], [opus, { model: 'gemini-4-neon', effort: 'low' }, neon],
    [neon, { effort: 'high' }, 'agy@high'], [opus, { effort: 'low' }, 'agy/claude-opus-5-5@low'], ['codex/sol@high', { model: 'gemini-4-neon' }, 'agy/gemini-4-neon']]) {
    assert.deepEqual(await both(recommended, pin), [expected, expected], `${recommended} ${JSON.stringify(pin)}`)
  }
  assert.equal(label(await routeNamed(input(opus, { effort: 'high' }), () => assert.fail('no catalog read'))), opus)
  // The owner's effort for the role is fitted to the pinned model.
  assert.deepEqual(await both(opus, { model: 'gemini-4-neon' }, { efforts: set('worker:high') }), [neon, neon])
  // The same without a catalog, which cannot tell the efforts of a model.
  assert.equal(label(routeAgent(input(opus, { model: 'gemini-4-neon' }))), 'agy/gemini-4-neon')
  // A limit names the run: with its own reason, with the list read and without it.
  const group = dispatch({ 'agy/default': figure(10, 100) })
  for (const read of [listing, null]) {
    const got = routeAgent({ ...input(opus, {}, group), catalog: read })
    assert.deepEqual([label(got), got.skipped], ['agy', [{ option: { tool: 'agy', model: 'claude-opus-5-5', effort: 'high' }, reason: 'usage-limit' }]])
  }
})

test('a named tool whose every listed model is at a limit gets no route without a model', async () => {
  const agy = { ...GROUPED, models: GROUPED.models.filter(({ model }) => model.startsWith('claude-')) }
  const named = (figures, probe = agy) => routeNamed({ policy: policy(ALL), explicit: { tool: 'agy' }, ...dispatch({ 'agy/default': figures }) }, async () => catalog(ALL, { agy: probe }))
  const held = await named(figure(10, 100))
  assert.deepEqual([held.chosen, held.skipped.map(({ reason }) => reason)], [null, ['usage-limit']])
  assert.equal(label(await named(figure(10, 10))), 'agy/claude-opus-5-5@medium')
  assert.equal(label(await named(figure(10, 100), { ...agy, loggedIn: false })), 'agy')
})

test('a pinned effort runs only on a model that takes it, while a tool lists one, and waits when a limit holds them all', async () => {
  const models = (...list) => ({ installed: true, loggedIn: true, models: list.map(([model, ...efforts], priority) => ({ model, efforts, context: null, priority })) })
  const agy = models(['gemini-4-neon', 'low'], ['claude-opus-5-5', 'high']), listing = catalog(ALL, { agy }), opus = 'agy/claude-opus-5-5@high'
  for (const role of ['worker', 'reviewer', 'scout', 'variant', 'probe']) for (const recommended of [null, 'agy/gemini-4-neon@low', opus]) {
    const input = (figures, more) => ({ role, recommended, policy: policy(ALL), models: chosen('agy:difficulty'), explicit: { tool: 'agy', effort: 'high' }, ...dispatch({ 'agy/default': figures }), ...more })
    const held = routeAgent({ ...input(figure(10, 100)), catalog: listing }), open = routeAgent({ ...input(figure(10, 10)), catalog: listing })
    assert.deepEqual([held.chosen, held.skipped.some(({ option, reason }) => option.family && reason === 'usage-limit')], [null, true], `${role} ${recommended}`)
    assert.deepEqual(open.candidates.map(runLabel), [opus], `${role} ${recommended}`)
    // The other tools that take it stand in when the tool is not named.
    const free = routeAgent({ ...input(figure(10, 100), { explicit: { effort: 'high' } }), catalog: listing })
    assert.ok(free.chosen.tool !== 'agy' && !free.candidates.some(({ tool }) => tool === 'agy'), `${role} ${recommended}`)
    const named = (figures) => routeNamed(input(figures), async () => listing)
    if (['worker', 'reviewer'].includes(role)) assert.deepEqual([(await named(figure(10, 100))).chosen, label(await named(figure(10, 10)))], [null, opus], `${role} ${recommended}`)
  }
  // Codex takes no max: the run: on it yields to the tool that does, unless that one cannot run at all.
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), explicit: { effort: 'max' }, recommended: 'codex/sol@high', ...input })
  for (const setting of ['claude:difficulty,codex:difficulty', 'claude:difficulty,codex:sol', '-']) {
    const got = route({ models: chosen(setting) })
    assert.deepEqual([got.chosen.tool, got.chosen.effort, got.skipped[0]], ['claude', 'max', { option: { tool: 'codex', model: 'sol', effort: 'high' }, reason: 'effort-unsupported' }], setting)
    assert.equal(route({ models: chosen(setting), blocked: [{ tool: 'claude', reason: 'auth' }] }).chosen.tool, 'codex')
    assert.equal(route({ models: chosen(setting), blocked: [{ tool: 'claude', reason: 'usage-limit' }] }).chosen, null)
  }
  // Another pinned model takes the effort of the run: as far as it goes.
  const pinned = { policy: policy(ALL), recommended: opus, explicit: { tool: 'agy', model: 'gemini-4-neon' } }
  assert.deepEqual([routeAgent({ ...pinned, catalog: listing }).candidates.map(runLabel), label(await routeNamed(pinned, async () => listing))], [['agy/gemini-4-neon@low'], 'agy/gemini-4-neon@low'])
})

test('a preferred tool that does not take the pinned effort is passed over, whichever model it would run', () => {
  const route = (setting, asked, input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), models: chosen(setting), recommended: 'claude/opus@high', explicit: { effort: 'max' }, preferred: prefer(asked), ...input })
  for (const setting of ['-', 'claude:difficulty,codex:difficulty', 'claude:difficulty,codex:sol']) {
    const got = route(setting, 'codex,codex@low,claude/opus')
    assert.deepEqual([label(got), got.source, passed(got)], ['claude/opus@max', 'preference', [['codex', 'effort-unsupported'], ['codex@low', 'effort-unsupported']]], setting)
    const none = route(setting, 'codex')
    assert.deepEqual([label(none), passed(none)], ['claude/opus@max', [['codex', 'effort-unsupported']]], setting)
  }
  // Nothing takes it: the pin goes as written, and what runs after all is not named as passed over.
  const alone = route('codex:difficulty', 'codex', { policy: policy(['codex']), recommended: null })
  assert.deepEqual([label(alone), passed(alone)], ['codex/sol@max', []])
})

test('a combination without a model brings in none of the other group', () => {
  const agy = { ...AGY, models: ['gemini-neon', 'claude-haiku-5-5'].map((model) => ({ model, efforts: ['high'], context: null })) }, saved = { tool: 'agy', model: null, effort: 'high' }
  const route = (figures) => routeAgent({ role: 'variant', policy: policy(ALL), catalog: { tools: catalog(ALL, { agy }).tools, options: [saved] }, explicit: saved, ...dispatch({ 'agy/default': figures }) })
  assert.deepEqual([route(figure(100, 0)).chosen, route(figure(0, 100)).chosen, route(figure(0, 100)).candidates.map(runLabel)], [null, saved, [runLabel(saved)]])
})

test('the switch rule compares only what may follow a session with nothing to show', () => {
  // Claude is under the switch, but its run: just ended with nothing to show. agy can run with its other group alone, past the switch.
  const usage = routingUsage({ entries: [], usage: { 'claude/default': figure(10), 'agy/default': figure(100, 95) } }, ALL, NOW)
  const blocked = limitBlocks(activeLimits({ entries: [], usage: { 'agy/default': figure(100, 95) } }, NOW))
  const run = 'claude/opus@high', next = 'agy/claude-opus-5-5@high'
  const route = (input) => routeAgent({ policy: policy(['claude', 'agy']), catalog: catalog(['claude', 'agy'], { agy: GROUPED }), models: chosen(OWNED), recommended: run, usage, blocked, ...input })
  const got = route({ avoid: prefer(run), preferred: prefer(`${run},${next}`) })
  assert.deepEqual([label(got), got.source, passed(got)], [next, 'preference', [[run, 'avoided']]])
  assert.deepEqual([label(route({ avoid: prefer(run) })), passed(route({ preferred: prefer(next) }))], [run, [[next, 'over-switch']]])
})

test('the switch rule reads an option on the account that can run its model', () => {
  const accounts = ['default', 'team'].map((name) => ({ label: name, loggedIn: true }))
  const usage = { 'claude/default': 10, 'claude/team': 95, codex: 20 }, run = 'claude/opus@high'
  const route = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH, { claude: { ...CLAUDE, accounts } }), usage, blocked: [{ tool: 'claude', account: 'default', family: 'opus', reason: 'usage-limit' }], ...input })
  for (const models of ['claude:difficulty,codex:difficulty', '-'].map(chosen)) {
    const got = route({ models, recommended: run, preferred: prefer(run) })
    assert.deepEqual([got.chosen.tool, passed(got)], ['codex', [[run, 'over-switch']]])
    assert.equal(route({ models, recommended: run }).chosen.tool, 'codex')
    // Another model of the tool has the account under the switch.
    assert.deepEqual([route({ models, recommended: 'claude/sonnet@high' }).chosen].map(({ tool, model, account }) => [tool, model, account]), [['claude', 'sonnet', 'default']])
    // Nothing under the switch: it runs there, and is not named as passed over.
    const only = route({ models, recommended: run, preferred: prefer(run), usage: { ...usage, 'claude/default': 95, codex: 95 } })
    assert.deepEqual([runLabel(only.chosen), passed(only)], ['claude[team]/opus@high', []])
  }
  // A recovery keeps the level of its run:, also past the switch: what runs is not named as passed over.
  const kept = route({ recovery: true, recommended: 'claude/fable@max', usage: { claude: 95, 'claude/team': 95, codex: 20 }, blocked: [], preferred: prefer('claude/fable@max') })
  assert.deepEqual([kept.chosen.model, passed(kept)], ['fable', []])
})

test('with nothing left but preferences the one that ended with nothing to show is passed over for the next', () => {
  // Both tools at their own setting, and a limit holds each of them there.
  const blocked = [...limitBlocks(activeLimits({ entries: [], usage: { 'agy/default': figure(100, 0) } }, NOW)), { tool: 'claude', family: 'sonnet', reason: 'usage-limit' }]
  const route = (input) => routeAgent({ policy: policy(['agy', 'claude']), catalog: catalog(['agy', 'claude'], { agy: GROUPED }), models: chosen(OWNED), blocked, ...input })
  const first = 'agy/claude-opus-5-5@high', avoid = prefer(first)
  assert.equal(route({ avoid }).chosen, null)
  for (const [asked, next, usage] of [['claude/opus@high', 'claude/opus@high'], ['claude/opus@high', 'claude/opus@high', { claude: 95 }], ['claude/haiku@low', 'claude/haiku@low']]) {
    const got = route({ avoid, usage, preferred: prefer(`${first},${asked}`) })
    assert.deepEqual([label(got), got.source, passed(got)], [next, 'preference', [[first, 'avoided']]])
  }
  // Nothing else at all: the same again.
  const again = route({ avoid, preferred: avoid })
  assert.deepEqual([label(again), passed(again)], [first, []])
})

// Figures under which Codex wins the score of every kind: a higher rank for its models, and as much room as Claude.
const KINDS = { worker: 'code', scout: 'search', variant: 'screen', reviewer: 'review', gaps: 'review' }
const ranked = (claude, codex) => Object.fromEntries(['orchestrate', 'plan', 'write', 'code', 'screen', 'review', 'search'].map((kind) => [kind,
  { ...Object.fromEntries(['haiku', 'sonnet', 'opus', 'fable'].map((family) => [`${family}@5.6`, claude])), ...Object.fromEntries(['luna', 'terra', 'sol', 'astra'].map((family) => [`${family}@6.2`, codex])) }]))
const scored = (input) => routeAgent({ policy: policy(BOTH), catalog: catalog(BOTH), ranking: ranked(60, 90), ...input })

test('the tool with the higher score runs in every scored role, and an account under the minimum pace is passed over', () => {
  const start = { worker: 'sol@medium', scout: 'terra@medium', variant: 'terra@high', reviewer: 'sol@high', gaps: 'luna-mini@high' }
  for (const role of Object.keys(KINDS)) {
    const got = scored({ role })
    assert.deepEqual([label(got), got.source, got.kind], [`codex/${start[role]}`, 'score', KINDS[role]], role)
    const [best, next] = got.candidates
    assert.deepEqual([best.tool, best.parts.performance, next.tool, next.parts.performance, best.total > next.total], ['codex', 90, 'claude', 60, true], role)
    assert.deepEqual([best.score, routeRecord(got).kind, routeRecord(got).parts], [got.score, KINDS[role], best.parts], role)
    // The other way round, and room for a model that is not far behind.
    assert.equal(scored({ role, ranking: ranked(90, 60) }).chosen.tool, 'claude', role)
    assert.equal(scored({ role, ranking: ranked(80, 90), pace: { claude: 21, codex: 8 } }).chosen.tool, 'claude', role)
    // Under the minimum, 7 a day by default, the best model stays out.
    const low = scored({ role, pace: { codex: 6.9 } })
    assert.deepEqual([low.chosen.tool, low.skipped], ['claude', [{ option: { tool: 'codex' }, reason: 'low-pace' }]], role)
    assert.deepEqual([scored({ role, pace: { codex: 7 } }).chosen.tool, scored({ role, pace: { codex: 7 }, minPace: 8 }).chosen.tool, scored({ role, pace: { codex: 1 }, minPace: 0 }).chosen.tool], ['codex', 'claude', 'codex'], role)
    // Of several accounts only the one that is short stays out, and what is nearly used up does too.
    const accounts = { catalog: catalog(BOTH, { codex: { ...CODEX, accounts: ACCOUNTS } }) }
    assert.deepEqual([scored({ role, ...accounts, pace: { codex: 2, 'codex/backup': 8, 'codex/spare': 9 } }).chosen.account, scored({ role, ...accounts, unused: { codex: 2.9, 'codex/backup': 3 } }).chosen.account], ['spare', 'backup'], role)
    // All of them short: the highest pace of all tools runs, and it is not among those passed over.
    const last = scored({ role, pace: { claude: 5, codex: 4 } })
    assert.deepEqual([last.chosen.tool, last.candidates[0].lastResort, last.skipped], ['claude', true, [{ option: { tool: 'codex' }, reason: 'low-pace' }]], role)
  }
})

test('a run: keeps its class and its effort while the score changes its tool', () => {
  for (const [run, other] of [['claude/opus@low', 'codex/sol@low'], ['claude/sonnet@medium', 'codex/terra@medium'], ['claude/fable@xhigh', 'codex/astra@xhigh'], ['claude/haiku@high', 'codex/luna-mini@high']]) {
    const got = scored({ recommended: run }), stay = scored({ recommended: run, ranking: ranked(90, 60) })
    assert.deepEqual([label(got), got.source, got.recommended, got.skipped], [other, 'score', run, []])
    assert.deepEqual([label(stay), stay.source], [run, 'task'])
    // A reviewer takes the class at high effort, and the tool of the author counts for less.
    const review = (ranking) => label(scored({ role: 'reviewer', recommended: run, worker: { tool: 'claude', model: run.split(/[/@]/)[1], effort: 'high' }, ranking }))
    assert.deepEqual([review(ranked(70, 60)), review(ranked(90, 60))].map((name) => name.split('/')[0]), ['codex', 'claude'])
  }
  // A tool without a model of the class stays behind, whatever its score, and runs when the others drop out.
  const small = { catalog: catalog(BOTH, { codex: { ...CODEX, models: CODEX.models.slice(0, 2) } }), recommended: 'claude/opus@high' }
  assert.deepEqual([label(scored(small)), label(scored({ ...small, pace: { claude: 3 } }))], ['claude/opus@high', 'codex/terra@xhigh'])
  // The class is not raised either.
  const large = { catalog: catalog(BOTH, { codex: { ...CODEX, models: CODEX.models.slice(3) } }), recommended: 'claude/opus@high' }
  assert.equal(label(scored(large)), 'claude/opus@high')
  // A tool at its own setting counts with the lowest score of the class.
  const own = scored({ recommended: 'claude/opus@high', models: chosen('codex:own'), ranking: { code: { 'opus@5.6': 80, 'sol@6.2': 90, 'neon@4': 50 } } })
  assert.deepEqual(own.candidates.filter(({ parts }) => parts).map((option) => [runLabel(option), option.parts.performance]), [['claude/opus@high', 80], ['codex', 50]])
})

test('the score never changes a pinned tool, model or account', () => {
  const pair = { catalog: catalog(BOTH, { claude: { ...CLAUDE, accounts: ACCOUNTS } }), pace: { claude: 1, 'claude/backup': 20, 'claude/spare': 9 } }
  for (const role of Object.keys(KINDS)) {
    const pinned = (explicit, input) => scored({ role, ...pair, explicit, ...input })
    const tool = pinned({ tool: 'claude' })
    assert.deepEqual([tool.chosen.tool, tool.chosen.account, tool.source, tool.candidates.every((option) => option.tool === 'claude')], ['claude', 'backup', 'explicit', true], role)
    assert.deepEqual(['opus', 'haiku'].map((model) => pinned({ model }).chosen).map(({ tool: on, model }) => `${on}/${model}`), ['claude/opus', 'claude/haiku'], role)
    // The account under the minimum pace, since it was named. At its limit nothing takes its place.
    const account = pinned({ tool: 'claude', account: 'default' })
    assert.deepEqual([account.chosen.account, account.candidates.every((option) => option.account === 'default')], ['default', true], role)
    assert.equal(pinned({ tool: 'claude', account: 'default' }, { blocked: [{ tool: 'claude', account: 'default', reason: 'usage-limit' }] }).chosen, null, role)
    assert.equal(label(pinned({ tool: 'claude', model: 'opus', effort: 'max' })), 'claude[backup]/opus@max', role)
  }
})

test('a preference raises a score and does not decide alone', () => {
  for (const role of Object.keys(KINDS)) {
    // 10% is enough between near models and not between unequal ones.
    const near = scored({ role, ranking: ranked(85, 90), preferred: prefer('claude') }), far = scored({ role, preferred: prefer('claude') })
    assert.deepEqual([near.chosen.tool, near.source, near.candidates[0].parts.preference, passed(near)], ['claude', 'preference', 1.1, []], role)
    assert.deepEqual([far.chosen.tool, far.source, passed(far)], ['codex', 'score', [['claude', 'lower-score']]], role)
  }
  // Two alike: the earlier one, whatever the order of the policy. A better score of the later one wins.
  assert.equal(label(scored({ ranking: null, preferred: prefer('codex/sol@low,claude/opus@low') })), 'codex/sol@low')
  const later = scored({ preferred: prefer('claude/opus@low,codex/sol@low') })
  assert.deepEqual([label(later), later.source, passed(later)], ['codex/sol@low', 'preference', [['claude/opus@low', 'lower-score']]])
  // One that drops out says why. The rest of its tool counts without it.
  const short = scored({ ranking: ranked(85, 90), pace: { claude: 5 }, preferred: prefer('claude/opus@low') })
  assert.deepEqual([label(short), passed(short), short.skipped], ['codex/sol@medium', [['claude/opus@low', 'low-pace']], [{ option: { tool: 'claude' }, reason: 'low-pace' }]])
  const model = scored({ ranking: { code: { 'opus@5.6': 60, 'terra@6.2': 70, 'sol@6.2': 90 } }, preferred: prefer('codex/terra@high') })
  assert.deepEqual([label(model), passed(model)], ['codex/sol@medium', [['codex/terra@high', 'lower-score']]])
})

test('limits, the switch rule and the avoided routes stand above the score', () => {
  for (const role of Object.keys(KINDS)) {
    const claude = (input) => assert.equal(scored({ role, ...input }).chosen.tool, 'claude', `${role} ${JSON.stringify(input)}`)
    claude({ blocked: [{ tool: 'codex', reason: 'usage-limit' }] })
    claude({ usage: { codex: 90 }, pace: { claude: 2, codex: 50 } })
    claude({ avoid: [scored({ role }).chosen] })
    // Past the switch on both the score chooses again.
    assert.equal(scored({ role, usage: { claude: 95, codex: 90 } }).chosen.tool, 'codex', role)
    assert.deepEqual(scored({ role, usage: { codex: 90 } }).skipped, [{ option: { tool: 'codex' }, reason: 'over-switch' }], role)
  }
  assert.equal(scored({ avoid: [scored({}).chosen] }).source, 'escalated')
  // Nothing reaches the level of the avoided one: that one again, not a lower one of the other tool.
  const top = { recommended: 'claude/fable@max', avoid: [{ tool: 'claude', model: 'fable', effort: 'max' }] }
  assert.deepEqual([label(scored({ ...top, ranking: null })), scored({ ...top, ranking: null }).source], ['claude/fable@max', 'task'])
  // The recovery floor: only Claude reaches it.
  const floor = { recommended: 'claude/fable@max', recovery: true }
  assert.deepEqual([label(scored(floor)), label(scored({ ...floor, recovery: false }))], ['claude/fable@max', 'codex/astra@xhigh'])
})

test('a five-hour share of 90 drops an account of a worker, and without figures and a ranking the policy decides', () => {
  const accounts = catalog(BOTH, { codex: { ...CODEX, accounts: ACCOUNTS } })
  const got = scored({ catalog: accounts, fiveHour: { codex: 90, 'codex/backup': 89.9, 'codex/spare': 95 } })
  assert.deepEqual([got.chosen.account, got.skipped], ['backup', ['default', 'spare'].map((account) => ({ option: { tool: 'codex', account }, reason: 'five-hour-full' }))])
  assert.equal(scored({ fiveHour: { 'codex/default': 90 } }).chosen.tool, 'claude')
  for (const tools of [BOTH, CODEX_FIRST]) for (const role of Object.keys(KINDS)) for (const recommended of [null, 'claude/opus@high', 'codex/sol@high']) {
    assert.equal(routeAgent({ role, recommended, policy: policy(tools), catalog: catalog(tools) }).chosen.tool, tools[0], `${tools} ${role} ${recommended}`)
  }
  // A probe and the tool of a coordinator are not scored.
  for (const role of ['probe', 'coordinator']) assert.deepEqual(scored({ role, kind: 'code', pace: { claude: 1 } }), routeAgent({ role, policy: policy(BOTH), catalog: catalog(BOTH) }))
})

test('the kind that the caller names is ranked, a review stays one, and an unknown kind or orchestrate is refused', () => {
  const ranking = { ...ranked(60, 90), plan: { 'opus@5.6': 90, 'sol@6.2': 60 } }
  assert.deepEqual(['plan', 'code', null].map((kind) => [scored({ ranking, kind }).chosen.tool, scored({ ranking, kind }).kind]), [['claude', 'plan'], ['codex', 'code'], ['codex', 'code']])
  for (const role of ['reviewer', 'gaps']) for (const kind of ['plan', 'orchestrate']) assert.equal(scored({ role, ranking, kind }).kind, 'review')
  for (const role of ['worker', 'scout', 'variant']) for (const kind of ['orchestrate', 'design', 'toString']) assert.throws(() => scored({ role, kind }), new RegExp(`${kind}.*plan, write, code, screen, review, search`))
})

test('a model of a group is scored by the pace and the unused share of its own window', () => {
  const day = 24 * HOUR, week = (percent) => ({ percent, resetAt: after(4 * day), windows: [{ spanMs: 7 * day, percent, resetAt: after(4 * day) }] })
  const seen = (own, group) => dispatch({ 'agy/default': { ...week(own), at: after(0), groups: [{ id: '3p', ...week(group) }] } })
  const route = (figures) => routeAgent({ policy: policy(['agy', 'claude']), catalog: catalog(['agy', 'claude'], { agy: GROUPED }), recommended: 'agy/claude-opus-5-5@high', ...figures })
  // 80 used leave 5 a day, 40 used leave 15.
  assert.deepEqual([label(route(seen(80, 40))), label(route(seen(40, 80)))], ['agy/claude-opus-5-5@high', 'claude/opus@high'])
  assert.deepEqual(route(seen(40, 80)).skipped, [{ option: { tool: 'agy' }, reason: 'low-pace' }])
  assert.deepEqual([seen(80, 40).unused.agy, seen(80, 40).unused.groups], [20, { 'agy/default': { '3p': 60 } }])
  assert.deepEqual(seen(80, 40).pace.groups, { 'agy/default': { '3p': 15 } })
})

// A ranking that gives each family its own score, the same in every kind.
const byFamily = (scores) => Object.fromEntries(['orchestrate', 'plan', 'write', 'code', 'screen', 'review', 'search'].map((kind) => [kind,
  Object.fromEntries(Object.entries(scores).map(([family, score]) => [`${family}@${['haiku', 'sonnet', 'opus', 'fable'].includes(family) ? '5.6' : '6.2'}`, score]))]))
// The larger the better, and Claude ahead of Codex.
const RISING = byFamily({ haiku: 40, sonnet: 60, opus: 80, fable: 100, luna: 30, terra: 50, sol: 70, astra: 90 })
const TWO_CLASSES = ['plan', 'write'], rising = (input) => scored({ ranking: RISING, ...input })

test('for plan and write a model one class above runs when its score is higher, never one two classes above, at the effort of the work', () => {
  for (const kind of TWO_CLASSES) {
    for (const [run, chosenOne] of [['claude/haiku@high', 'claude/sonnet@high'], ['claude/sonnet@medium', 'claude/opus@medium'], ['codex/terra@low', 'claude/opus@low'], ['claude/opus@max', 'claude/fable@max']]) {
      const got = rising({ kind, recommended: run })
      assert.deepEqual([label(got), got.source, got.recommended, got.chosen.neededTier], [chosenOne, 'score', run, { haiku: 1, sonnet: 2, terra: 2, opus: 3 }[run.split(/[/@]/)[1]]], `${kind} ${run}`)
      assert.equal(routeRecord(got).neededTier, got.chosen.neededTier)
    }
    // Without a run: the class is that of the start, also of a scout and a comparison.
    assert.deepEqual(['worker', 'scout', 'variant'].map((role) => label(rising({ kind, role }))), ['claude/fable@medium', 'claude/opus@medium', 'claude/opus@high'])
    // Nothing is above the largest class.
    assert.deepEqual([label(rising({ kind, recommended: 'claude/fable@high' })), rising({ kind, recommended: 'claude/fable@high' }).source], ['claude/fable@high', 'task'])
    // The smaller class where it scores higher, and of equal scores, whatever the order of the policy.
    for (const scores of [{ sonnet: 90, opus: 80, terra: 10, sol: 10 }, { sonnet: 80, opus: 80, terra: 10, sol: 10 }]) {
      const got = rising({ kind, recommended: 'claude/sonnet@high', ranking: byFamily(scores) })
      assert.deepEqual([label(got), got.source, got.chosen.neededTier], ['claude/sonnet@high', 'task', undefined])
    }
    const alone = catalog(CODEX_FIRST, { codex: { ...CODEX, models: CODEX.models.slice(3) } }), tie = { kind, recommended: 'claude/opus@high', policy: policy(CODEX_FIRST), catalog: alone, ranking: null }
    assert.equal(label(scored(tie)), 'claude/opus@high')
    // A tool with nothing but the class above offers that one, not behind the others.
    assert.equal(label(scored({ ...tie, ranking: byFamily({ opus: 70, fable: 70, astra: 90 }) })), 'codex/astra@high')
    // When every account drops out, the one with the highest pace runs its better class.
    assert.equal(label(rising({ kind, recommended: 'claude/sonnet@high', pace: { claude: 5, codex: 4 } })), 'claude/opus@high')
  }
})

test('every other kind, a review and a gap reading keep their class, and so do a named model, the owner\'s one and a tool at its own setting', () => {
  for (const kind of ['code', 'screen', 'search', null]) assert.deepEqual([label(rising({ kind, recommended: 'claude/sonnet@high' })), label(rising({ kind }))], ['claude/sonnet@high', 'claude/opus@medium'], kind)
  for (const kind of TWO_CLASSES) {
    assert.equal(label(rising({ kind, role: 'reviewer', recommended: 'claude/sonnet@high' })), 'claude/sonnet@high')
    assert.equal(label(rising({ kind, role: 'gaps' })), 'claude/haiku@high')
    const work = { kind, recommended: 'claude/sonnet@high', policy: policy(['claude']), catalog: catalog(['claude']) }
    assert.equal(label(rising(work)), 'claude/opus@high')
    assert.equal(label(rising({ ...work, explicit: { model: 'sonnet' } })), 'claude/sonnet@high')
    assert.equal(label(rising({ ...work, models: chosen('claude:sonnet') })), 'claude/sonnet@high')
    assert.equal(label(rising({ ...work, models: chosen('claude:own') })), 'claude/sonnet@high')
    assert.equal(label(rising({ kind, models: chosen('claude:own'), policy: policy(['claude']) })), 'claude')
    // A preference for a model names it, one for a tool raises both classes.
    assert.equal(label(rising({ ...work, preferred: prefer('claude/sonnet') })), 'claude/sonnet@high')
    const tool = rising({ kind, recommended: 'claude/sonnet@high', preferred: prefer('codex@low'), ranking: byFamily({ sonnet: 70, opus: 80, terra: 60, sol: 76 }) })
    assert.deepEqual([label(tool), tool.source, tool.chosen.neededTier, passed(tool)], ['codex/sol@low', 'preference', 2, []])
  }
})

test('the class above is not offered at another effort than that of the work, and limits, pace and avoided routes hold in both classes', () => {
  const kind = 'plan', recommended = 'claude/sonnet@medium'
  // opus takes no medium.
  const models = CLAUDE.models.map((entry) => entry.model === 'opus' ? { ...entry, efforts: ['low', 'high'] } : entry), only = { policy: policy(['claude']), catalog: catalog(['claude'], { claude: { ...CLAUDE, models } }) }
  const of = (input) => label(rising({ kind, recommended, ...only, ...input }))
  assert.deepEqual([of({}), of({ explicit: { effort: 'high' } }), of({ explicit: { effort: 'xhigh' } })], ['claude/sonnet@medium', 'claude/opus@high', 'claude/sonnet@xhigh'])
  assert.deepEqual([of({ efforts: { worker: 'high' } }), of({ efforts: { worker: 'max' } })], ['claude/opus@high', 'claude/sonnet@max'])
  // A limit on the class above leaves the class of the work.
  assert.equal(label(rising({ kind, recommended, blocked: [{ tool: 'claude', family: 'opus', reason: 'usage-limit' }, { tool: 'codex', reason: 'usage-limit' }] })), 'claude/sonnet@medium')
  // After a session with nothing to show the next one is at its level or above, on another tool.
  assert.equal(label(rising({ kind, recommended, avoid: [rising({ kind, recommended }).chosen] })), 'codex/sol@medium')
  // A model of a group has the pace of its window: without room only that class drops out, and the account does not.
  const agy = { policy: policy(['agy']), catalog: catalog(['agy'], { agy: { ...GROUPED, models: [{ model: 'gemini-neon', efforts: ['high'], context: null }, { model: 'claude-fable-5-5', efforts: ['high'], context: null }] } }) }
  const grouped = (group) => rising({ kind, recommended: 'claude/opus@high', ...agy, pace: { agy: 20, groups: { 'agy/default': { '3p': group } } }, ranking: byFamily({ neon: 60, fable: 90 }) })
  assert.deepEqual([label(grouped(20)), label(grouped(2)), grouped(2).skipped.filter(({ reason }) => reason === 'low-pace')], ['agy/claude-fable-5-5@high', 'agy/gemini-neon@high', []])
})

test('the reviewer of work that ran one class above takes the class the work needs', () => {
  for (const kind of TWO_CLASSES) {
    const worker = routeRecord(rising({ kind, recommended: 'claude/sonnet@high' }))
    assert.deepEqual([worker.model, worker.neededTier], ['opus', 2])
    // As it is read back from a record.
    const review = (route) => rising({ kind, role: 'reviewer', recommended: 'claude/sonnet@high', worker: JSON.parse(JSON.stringify(route)) })
    assert.deepEqual([label(review(worker)), label(review({ ...worker, neededTier: undefined }))], ['codex/terra@high', 'codex/sol@high'])
    assert.equal(label(review(routeRecord(rising({ kind, recommended: 'claude/haiku@high' })))), 'codex/terra@high')
  }
})

test('a named tool keeps the run and also offers its class above for plan and write', async () => {
  const named = async (input) => { let reads = 0; const got = await routeNamed({ explicit: { tool: 'claude' }, ranking: RISING, recommended: 'claude/sonnet@high', ...input }, async () => { reads++; return catalog(BOTH) }); return [label(got), reads] }
  assert.deepEqual([await named({ kind: 'plan' }), await named({ kind: 'code' }), await named({ kind: 'plan', explicit: { tool: 'claude', model: 'sonnet' } })],
    [['claude/opus@high', 1], ['claude/sonnet@high', 0], ['claude/sonnet@high', 0]])
  assert.deepEqual(await named({ kind: 'plan', ranking: null }), ['claude/sonnet@high', 1])
})

test('for plan and write a tool whose class above does not take the effort of the work runs the class of the work, also past the switch', () => {
  // Codex takes no max, and sol@medium is nearer to sonnet@max than terra@xhigh.
  for (const kind of TWO_CLASSES) {
    const got = (input) => rising({ kind, recommended: 'claude/sonnet@max', ...input })
    for (const input of [{ usage: { claude: 95 } }, { blocked: [{ tool: 'claude', reason: 'usage-limit' }] }, { policy: policy(['codex']) }, { explicit: { tool: 'codex' } }]) {
      assert.deepEqual([label(got(input)), got(input).chosen.neededTier], ['codex/terra@xhigh', undefined], `${kind} ${JSON.stringify(input)}`)
    }
    // So does a preference that names the tool alone.
    assert.equal(label(got({ preferred: prefer('codex'), ranking: null })), 'codex/terra@xhigh')
    // An effort that both classes take still offers both past the switch.
    assert.equal(label(got({ recommended: 'claude/sonnet@high', usage: { claude: 95 } })), 'codex/sol@high')
    // Without a model of the class of the work the nearest combination runs.
    assert.equal(label(got({ policy: policy(['codex']), catalog: catalog(['codex'], { codex: { ...CODEX, models: CODEX.models.slice(2) } }) })), 'codex/sol@medium')
  }
})

test('a named tool other than that of the run: compares its two classes for plan and write', async () => {
  const named = (input, read = () => catalog(BOTH)) => routeNamed({ policy: policy(BOTH), ranking: RISING, recommended: 'claude/sonnet@high', explicit: { tool: 'codex' }, ...input }, async () => read())
  const unread = () => assert.fail('no catalog read')
  for (const kind of TWO_CLASSES) {
    const above = await named({ kind }), same = await named({ kind, ranking: byFamily({ terra: 80, sol: 60 }) })
    assert.deepEqual([label(above), above.source, above.chosen.neededTier], ['codex/sol@high', 'explicit', 2])
    assert.deepEqual([label(same), same.chosen.neededTier], ['codex/terra@high', undefined])
    assert.equal(label(await named({ kind, explicit: { tool: 'codex', effort: 'low' } })), 'codex/sol@low')
    // The named tool runs whatever the catalog says of it, and a limit still holds it.
    assert.equal(label(await named({ kind }, () => catalog(BOTH, { codex: { ...CODEX, loggedIn: false } }))), 'codex')
    assert.equal((await named({ kind, blocked: [{ tool: 'codex', reason: 'usage-limit' }] })).chosen, null)
    assert.equal(label(await named({ kind, models: chosen('codex:own') }, unread)), 'codex')
  }
  assert.equal(label(await named({ kind: 'code' }, unread)), 'codex')
})
