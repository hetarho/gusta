import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { readLimits, recordLimit } from '../src/provider-limits.mjs'
import { runWorkCLI } from '../src/work-cli.mjs'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { SkillPackageError } from '../src/errors.mjs'
import { sessionRoute } from '../src/work-providers.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { runningScouts, workScout } from '../src/work-scout.mjs'
import { fixture, git } from './helpers/work-fixture.mjs'

const TOOL = { installed: true, loggedIn: true, models: ['sonnet', 'opus'].map(model => ({ model, efforts: ['low', 'high'], context: null })) }
const catalog = async () => buildCatalog({ claude: TOOL, codex: { ...TOOL, models: [] } }, ['claude', 'codex'])

const OWNED = 'claude:own,codex:own'
// models: SETTINGS agents-models, both tools by difficulty unless a test says otherwise.
async function setup(t, models = 'claude:difficulty,codex:difficulty') {
  const { root, temporary } = await fixture(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents-models: ${models}\n`)
  await git(root, 'add', 'spec/SETTINGS.md')
  await git(root, 'commit', '-qm', 'agents-models')
  const promptFile = path.join(temporary, 'request')
  await writeFile(promptFile, 'Inspect only the requested area')
  const options = { targetRoot: root, promptFile, providers: 'codex,claude,codex', parallel: 2 }
  let probes = 0, calls = 0, active = 0, peak = 0, second
  const overlap = new Promise(resolve => { second = resolve })
  const deps = {
    flags: async () => [], catalog, ranking: async () => null,
    inspect: async () => {
      probes++
      return { providers: ['codex', 'claude'].map(provider => ({ provider, compatible: true })) }
    },
    execute: async ({ provider, job }) => {
      calls++
      assert.equal(job.role, 'scout')
      // The slot comes from its own question: slots reach here in no fixed order.
      const slot = job.prompt.match(/slot (\d)/)?.[1] ?? '0'
      peak = Math.max(peak, ++active)
      if (active > 1) second()
      // Slot 1 stays open until another slot runs beside it, so the peak does not depend on how
      // fast the host starts the next one. A pool that ran one at a time leaves it at the time limit.
      if (slot === '1') await Promise.race([overlap, new Promise(resolve => setTimeout(resolve, 2000))])
      await new Promise(resolve => setTimeout(resolve, 1))
      active--
      if (provider === 'claude') throw new Error('one stopped')
      return { summary: slot, proposals: [] }
    },
  }
  return { options, deps, stats: () => ({ probes, calls, peak }) }
}

test('parallel scouts preserve order, limit concurrency and retain siblings on failure', async t => {
  const { options, deps, stats } = await setup(t)
  const result = await workScout({ ...options, prompts: [1, 2, 3].map(slot => `Inspect slot ${slot}`) }, deps)
  assert.equal(result.ok, false)
  assert.deepEqual(result.slots.map(s => [s.slot, s.provider, s.summary ?? s.error]), [
    [1, 'codex', '1'], [2, 'claude', 'one stopped'], [3, 'codex', '3'],
  ])
  assert.deepEqual(stats(), { probes: 1, calls: 3, peak: 2 })
})

test('a preview or a bad last slot never starts the first model', async t => {
  const { options, deps, stats } = await setup(t)
  const result = await workScout({ ...options, dryRun: true }, deps)
  assert.equal(result.modelRequests, 0)
  assert.deepEqual(result.slots.map(s => s.provider), ['codex', 'claude', 'codex'])
  for (const extra of [{ parallel: 9 }, { providers: 'codex,' }, { providers: 'codex,unknown' }, { provider: 'claude' }, { model: 'ambiguous' }]) {
    await assert.rejects(workScout({ ...options, ...extra }, deps))
  }
  assert.equal(stats().calls, 0)
})

test('SETTINGS agents-models reaches scouts and variants, a pinned tool included, but no Yammy session', async t => {
  const { options, deps } = await setup(t)
  const root = options.targetRoot
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:sonnet\n')
  const route = async (input, role) => {
    const { tool, model, effort } = await sessionRoute(input, role, { root, inspect: deps.inspect, catalog })
    return [tool, model, effort]
  }
  // The effort of the difficulty, fitted to the model (these take low and high).
  for (const [role, effort] of [['scout', 'low'], ['variant', 'high']]) {
    assert.deepEqual(await route({}, role), ['claude', 'sonnet', effort])
    assert.deepEqual(await route({ difficulty: 'hard' }, role), ['claude', 'sonnet', 'high'])
    assert.deepEqual(await route({ provider: 'claude' }, role), ['claude', 'sonnet', effort])
    assert.deepEqual(await route({ provider: 'claude', model: 'opus' }, role), ['claude', 'opus', effort])
    await assert.rejects(route({ provider: 'claude', model: 'opus', effort: 'max' }, role), /--effort max.*claude\/opus의 effort는 low\|high/)
  }
  await git(root, 'checkout', '-q', '-b', 'yammy/run01/1')
  assert.deepEqual(await route({}, 'variant'), ['claude', 'sonnet', 'high'])
  assert.deepEqual(await route({ difficulty: 'hard' }, 'scout'), ['claude', 'opus', 'high'])
})

test('SETTINGS agents-efforts gives a scout and the first session of a comparison their role effort, but no Yammy session', async t => {
  const { options, deps } = await setup(t)
  const root = options.targetRoot
  const settings = (efforts) => writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents-models: claude:sonnet\n- agents-efforts: ${efforts}\n`)
  const route = async (input, role) => {
    const { tool, model, effort } = await sessionRoute(input, role, { root, inspect: deps.inspect, catalog })
    return [tool, model, effort]
  }
  // Without the setting a scout starts low and a variant high on these models (the case above).
  await settings('scout:high,variant:low')
  assert.deepEqual(await route({}, 'scout'), ['claude', 'sonnet', 'high'])
  assert.deepEqual(await route({ provider: 'claude' }, 'scout'), ['claude', 'sonnet', 'high'])
  assert.deepEqual(await route({ difficulty: 'hard' }, 'variant'), ['claude', 'sonnet', 'low'])
  // The effort on the command wins over the setting.
  assert.deepEqual(await route({ effort: 'low' }, 'scout'), ['claude', 'sonnet', 'low'])
  // A comparison saves what its first session was given and routes later sessions with it as a pin, so a
  // later change of the setting leaves them on it.
  const [provider, model, effort] = await route({}, 'variant')
  assert.equal(effort, 'low')
  await settings('variant:high')
  assert.deepEqual(await route({ provider, model, effort }, 'variant'), ['claude', 'sonnet', 'low'])
  assert.deepEqual(await route({}, 'variant'), ['claude', 'sonnet', 'high'])
  // A role that is not set runs as without the setting.
  assert.deepEqual(await route({}, 'scout'), ['claude', 'sonnet', 'low'])
  await settings('scout:high,variant:low')
  await git(root, 'checkout', '-q', '-b', 'yammy/run01/1')
  assert.deepEqual(await route({}, 'scout'), ['claude', 'sonnet', 'low'])
  assert.deepEqual(await route({}, 'variant'), ['claude', 'sonnet', 'high'])
})

test('a one-off session takes the difficulty and the routes to avoid, and refuses an unknown difficulty', async t => {
  const { options, deps } = await setup(t)
  const both = async () => buildCatalog({ claude: TOOL, codex: { ...TOOL, models: ['terra', 'sol'].map(model => ({ ...TOOL.models[0], model })) } }, ['claude', 'codex'])
  const route = (input, extra) => sessionRoute(input, 'scout', { root: options.targetRoot, inspect: deps.inspect, catalog: both, ...extra })
  const first = await route({ difficulty: 'hard' })
  assert.deepEqual([first.tool, first.model, first.effort], ['claude', 'opus', 'high'])
  const next = await route({ difficulty: 'hard' }, { avoid: [first] })
  assert.deepEqual([next.tool, next.model, next.effort, next.source], ['codex', 'sol', 'high', 'escalated'])
  const pinned = { provider: 'claude', model: 'opus', effort: 'high' }
  assert.equal((await route(pinned)).source, 'explicit')
  // A tool the person names runs also when the catalog calls it signed out.
  const signedOut = async () => buildCatalog({ claude: { ...TOOL, loggedIn: false } }, ['claude'])
  assert.deepEqual(await route({ provider: 'claude' }, { catalog: signedOut }), { tool: 'claude', model: null, effort: null, source: 'explicit' })
  await assert.rejects(route({ ...pinned, difficulty: 'huge' }), /simple, normal, hard/)
})

const two = async () => buildCatalog({ claude: TOOL, codex: { ...TOOL, models: ['terra', 'sol'].map(model => ({ ...TOOL.models[0], model })) } }, ['claude', 'codex'])
const routeOf = ({ provider, model, effort }) => [provider, model, effort]
// execute answers from the list in call order: an Error is thrown, a string is the summary.
async function repeats(t, answers, models) {
  const { options, deps } = await setup(t, models)
  const calls = []
  const execute = async ({ provider, model, effort, job }) => {
    calls.push({ route: [provider, model ?? null, effort], timeoutMs: job.timeoutMs })
    const answer = answers[calls.length - 1]
    if (typeof answer === 'function') return answer()
    if (answer instanceof Error) throw answer
    return { summary: answer, proposals: [] }
  }
  const { providers, ...single } = options
  return { options: single, deps: { ...deps, catalog: two, execute }, calls }
}

test('--difficulty routes one scout and every --providers slot, and another value is refused with the three names', async t => {
  const { options, deps } = await repeats(t, [])
  const slots = async extra => (await workScout({ ...options, ...extra, dryRun: true }, deps)).slots.map(routeOf)
  assert.deepEqual(await slots({}), [['claude', 'sonnet', 'low']])
  assert.deepEqual(await slots({ difficulty: 'normal' }), [['claude', 'sonnet', 'low']])
  assert.deepEqual(await slots({ difficulty: 'hard' }), [['claude', 'opus', 'high']])
  assert.deepEqual(await slots({ difficulty: 'hard', providers: 'codex,claude,auto' }), [['codex', 'sol', 'high'], ['claude', 'opus', 'high'], ['claude', 'opus', 'high']])
  await assert.rejects(slots({ difficulty: 'huge' }), /simple, normal, hard/)
  await assert.rejects(runWorkCLI(['scout', '--prompt-file', options.promptFile, '--target', options.targetRoot, '--difficulty', 'huge', '--dry-run']), /simple, normal, hard/)
})

test('a scout that fails or returns an empty summary runs once more on a stronger route within its time', async t => {
  for (const nothing of [new Error('boom'), '  ']) {
    let now = 0
    const { options, deps, calls } = await repeats(t, [() => { now = 400; if (nothing instanceof Error) throw nothing; return { summary: nothing, proposals: [] } }, 'found'])
    const result = await workScout({ ...options, timeoutMs: 1000 }, { ...deps, now: () => now })
    assert.deepEqual(calls, [{ route: ['claude', 'sonnet', 'low'], timeoutMs: 1000 }, { route: ['codex', 'terra', 'low'], timeoutMs: 600 }])
    assert.deepEqual([...routeOf(result), result.summary], ['codex', 'terra', 'low', 'found'])
    const { error, ...earlier } = result.earlier
    assert.deepEqual(earlier, { provider: 'claude', model: 'sonnet', effort: 'low' })
    assert.match(error, nothing instanceof Error ? /boom/ : /summary/)
  }
})

test('a second failure is reported with both routes, for one scout and in its slot', async t => {
  const one = await repeats(t, [new Error('first reason'), new Error('second reason')])
  await assert.rejects(workScout(one.options, one.deps), /claude\/sonnet@low: first reason \/ codex\/terra@low: second reason/)
  assert.equal(one.calls.length, 2)
  const many = await repeats(t, [new Error('first reason'), new Error('second reason')])
  const result = await workScout({ ...many.options, providers: 'auto' }, many.deps)
  const [slot] = result.slots
  assert.equal(result.ok, false)
  assert.deepEqual([...routeOf(slot), slot.earlier.provider, slot.earlier.error], ['codex', 'terra', 'low', 'claude', 'first reason'])
  assert.match(slot.error, /first reason.*second reason/)
})

test('a scout with no route above the failed one ends with the reason and never runs it or a lower one again', async t => {
  const high = ({ models, ...tool }) => ({ ...tool, models: models.filter(({ model }) => model === 'opus') })
  const low = { ...TOOL, models: [{ ...TOOL.models[0], model: 'terra' }] }
  const cases = [
    // Its only tool at the top.
    [{ difficulty: 'hard' }, buildCatalog({ claude: TOOL }, ['claude']), 'claude/opus@high'],
    // Another tool, but a weaker one.
    [{ difficulty: 'hard' }, buildCatalog({ claude: high(TOOL), codex: low }, ['claude', 'codex']), 'claude/opus@high'],
    // Its only tool at its own setting.
    [{}, buildCatalog({ claude: { ...TOOL, models: [] } }, ['claude']), 'claude'],
  ]
  for (const [extra, tools, failed] of cases) {
    const reason = details => details.some(line => line.includes(`다시 돌릴 조합이 없습니다: ${failed}보다`))
    const one = await repeats(t, [new Error('boom'), 'never'])
    await assert.rejects(workScout({ ...one.options, ...extra }, { ...one.deps, catalog: async () => tools }), error => error.message === 'boom' && reason(error.details))
    const many = await repeats(t, [new Error('boom'), 'never'])
    const { slots: [slot] } = await workScout({ ...many.options, ...extra, providers: 'auto' }, { ...many.deps, catalog: async () => tools })
    assert.deepEqual([slot.ok, slot.error, reason(slot.details), slot.earlier], [false, 'boom', true, undefined])
    assert.deepEqual([one.calls.length, many.calls.length], [1, 1])
  }
  // The same tool still moves up when it can.
  const up = await repeats(t, [new Error('boom'), 'found'])
  await workScout(up.options, { ...up.deps, catalog: async () => buildCatalog({ claude: TOOL }, ['claude']) })
  assert.deepEqual(up.calls.map(call => call.route), [['claude', 'sonnet', 'low'], ['claude', 'sonnet', 'high']])
})

test('at the tools own setting a failed scout runs on another tool, or once more on the same one, and a named difficulty is refused', async t => {
  const moved = await repeats(t, [new Error('boom'), 'found'], OWNED)
  await workScout(moved.options, moved.deps)
  assert.deepEqual(moved.calls.map(call => call.route), [['claude', null, null], ['codex', null, null]])
  const alone = await repeats(t, [new Error('boom'), 'found'], OWNED)
  const result = await workScout(alone.options, { ...alone.deps, catalog: async () => buildCatalog({ claude: TOOL }, ['claude']) })
  assert.deepEqual([alone.calls.map(call => call.route), result.summary], [[['claude', null, null], ['claude', null, null]], 'found'])

  // A named difficulty would be dropped: the command stops before any session and names the setting.
  const root = alone.options.targetRoot, written = []
  const route = (input, role = 'scout', catalog = two) => sessionRoute(input, role, { root, inspect: alone.deps.inspect, catalog })
  const refusal = error => error instanceof SkillPackageError && /^claude.*난이도 hard.*agents-models에 claude:difficulty/.test(error.message) && !error.message.includes('\n')
  const write = t.mock.method(process.stderr, 'write', text => { written.push(text); return true })
  const plain = await route({}), pinned = await route({ provider: 'claude', model: 'opus' }), effort = await route({ effort: 'high' })
  for (const role of ['scout', 'variant']) for (const extra of [{}, { provider: 'claude' }, { model: 'opus' }]) await assert.rejects(route({ ...extra, difficulty: 'hard' }, role), refusal)
  await assert.rejects(route({ difficulty: 'simple' }), /난이도 simple/)
  // With the model and the effort both pinned no setting would apply it, and unread models are outside the rule.
  const full = await route({ provider: 'claude', model: 'opus', effort: 'high', difficulty: 'hard' })
  const unread = await route({ difficulty: 'hard' }, 'scout', async () => buildCatalog({ claude: { ...TOOL, models: [], error: 'help-unparsed' } }, ['claude']))
  write.mock.restore()
  const { scores, ...own } = plain
  assert.deepEqual(own, { tool: 'claude', model: null, effort: null, source: 'own', kind: 'search' })
  assert.equal(scores[0].tool, 'claude')
  assert.deepEqual([pinned.model, pinned.effort, effort.model, effort.effort, full.model, full.effort, unread.model, unread.effort], ['opus', null, null, 'high', 'opus', 'high', null, null])
  assert.deepEqual(written, [])
  for (const extra of [{}, { providers: 'codex,claude' }, { dryRun: true }]) {
    const refused = await repeats(t, ['never'], OWNED)
    await assert.rejects(workScout({ ...refused.options, ...extra, difficulty: 'hard' }, refused.deps), /난이도 hard.*:difficulty/)
    assert.equal(refused.calls.length, 0)
  }
  // Yammy's sessions keep the difficulty.
  await git(root, 'checkout', '-q', '-b', 'yammy/run01/1')
  const yammy = await route({ difficulty: 'hard' })
  assert.deepEqual([yammy.model, yammy.effort], ['opus', 'high'])
})

test('a stopped scout, one out of time and one with a pinned tool or model are not repeated', async t => {
  const stopped = new AbortController()
  let now = 0
  const cases = [
    [{ signal: stopped.signal }, () => { stopped.abort(); throw new Error('stopped') }],
    [{ timeoutMs: 1000 }, () => { now = 1000; throw new Error('timeout') }],
    [{ provider: 'claude' }, () => { throw new Error('pinned tool') }],
    [{ model: 'opus' }, () => { throw new Error('pinned model') }],
    [{ providers: 'claude' }, () => { throw new Error('pinned slot') }],
  ]
  for (const [extra, fail] of cases) {
    const { options, deps, calls } = await repeats(t, [fail, 'never'])
    const run = workScout({ ...options, ...extra }, { ...deps, now: () => now })
    if (extra.providers) assert.equal((await run).slots[0].earlier, undefined)
    else await assert.rejects(run, /stopped|timeout|pinned/)
    assert.equal(calls.length, 1)
  }
})

test('a usage limit the first run hit is recorded and the second route keeps off it', async t => {
  const limited = Object.assign(new Error('limit reached'), { failure: { kind: 'usage-limit', scope: 'tool', tool: 'claude', message: 'limit reached' } })
  const { options, deps, calls } = await repeats(t, [limited, 'found'])
  const root = options.targetRoot
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n')
  // With claude alone nothing else may run: the recorded limit refuses the repeat.
  await assert.rejects(workScout(options, deps), error => /limit reached/.test(error.message) && /다시 돌릴 조합이 없습니다/.test(error.details.join('\n')))
  assert.equal(calls.length, 1)
  assert.deepEqual((await readLimits(path.join(root, '.git/gusta/v1'))).entries.map(entry => [entry.tool, entry.reason]), [['claude', 'usage-limit']])
})

test('after a usage limit the next account of the tool takes the same model', async t => {
  const limited = Object.assign(new Error('limit reached'), { failure: { kind: 'usage-limit', scope: 'tool', tool: 'claude', message: 'limit reached' } })
  const { options, deps, calls } = await repeats(t, [limited, 'found'])
  const signed = { ...TOOL, accounts: ['default', 'second'].map(label => ({ label, loggedIn: true })) }
  const result = await workScout(options, { ...deps, catalog: async () => buildCatalog({ claude: signed }, ['claude']) })
  assert.deepEqual(calls.map(call => call.route), [['claude', 'sonnet', 'low'], ['claude', 'sonnet', 'low']])
  assert.equal(result.earlier.error, 'limit reached')
  assert.deepEqual((await readLimits(path.join(options.targetRoot, '.git/gusta/v1'))).entries.map(entry => entry.account), ['default'])
})

test('a scout names what changed in the checkout while it ran and reverts nothing', async t => {
  const { options, deps } = await repeats(t, [])
  const root = options.targetRoot, file = name => path.join(root, name)
  const read = async (...args) => (await git(root, ...args)).stdout.trim()
  const during = (change, extra = {}) => workScout({ ...options, ...extra }, { ...deps, execute: async () => { await change(); return { summary: 'found', proposals: [] } } })
  await writeFile(file('shared.txt'), 'changed before\n')
  assert.equal((await during(async () => {})).checkoutChanged, undefined)

  // Already changed before the run: the same status, other contents.
  const head = await read('rev-parse', 'HEAD')
  const edited = (await during(() => writeFile(file('shared.txt'), 'changed again\n'))).checkoutChanged
  assert.deepEqual([edited.head, edited.paths, edited.branch], [{ before: head, after: head }, ['shared.txt'], undefined])
  assert.match(edited.note, /checkout이 바뀌었습니다/)
  assert.equal(await readFile(file('shared.txt'), 'utf8'), 'changed again\n')

  // Only the index moves.
  assert.deepEqual((await during(() => git(root, 'add', 'shared.txt'))).checkoutChanged.paths, ['shared.txt'])

  const committed = (await during(() => git(root, 'commit', '-qm', 'during'))).checkoutChanged
  const after = await read('rev-parse', 'HEAD')
  assert.deepEqual([committed.head, committed.paths], [{ before: head, after }, ['shared.txt']])

  const switched = (await during(() => git(root, 'checkout', '-q', '-b', 'other'))).checkoutChanged
  assert.deepEqual([switched.branch, switched.paths], [{ before: 'trunk', after: 'other' }, []])
  assert.equal(await read('symbolic-ref', '--short', 'HEAD'), 'other')

  const many = (await during(async () => { for (let i = 0; i < 25; i++) await writeFile(file(`new-${i}`), 'x') })).checkoutChanged
  assert.deepEqual([many.paths.length, many.pathCount], [20, 25])

  // A slot carries it, a failed one too; a single failed scout says it in its details.
  const fail = name => async () => { await writeFile(file(name), 'x'); throw new Error('boom') }
  const { slots: [ok] } = await during(() => writeFile(file('in-slot'), 'x'), { providers: 'claude' })
  assert.deepEqual([ok.ok, ok.checkoutChanged.paths], [true, ['in-slot']])
  const { slots: [failed] } = await workScout({ ...options, providers: 'claude' }, { ...deps, execute: fail('failed-slot') })
  assert.deepEqual([failed.ok, failed.checkoutChanged.paths], [false, ['failed-slot']])
  await assert.rejects(workScout({ ...options, provider: 'claude' }, { ...deps, execute: fail('failed-one') }), error => error.details.some(line => line.includes('failed-one')))
})

test('a scout is on record while it runs, whether it answers or fails', async t => {
  const { options, deps } = await repeats(t, [])
  const runtime = runtimeRoot({ git: { commonDir: path.join(options.targetRoot, '.git') } })
  for (const answers of [true, false]) {
    let seen
    const run = workScout({ ...options, prompt: '\n# Where is it?\nLook around.', provider: 'claude', model: 'sonnet' }, { ...deps, execute: async () => {
      seen = await runningScouts(runtime)
      if (!answers) throw new Error('boom')
      return { summary: 'found', proposals: [] }
    } })
    await (answers ? run : assert.rejects(run))
    assert.deepEqual(seen.map(({ question, tool, model, pid }) => [question, tool, model, pid]), [['Where is it?', 'claude', 'sonnet', process.pid]])
    assert.ok(Date.parse(seen[0].startedAt) < Date.parse(seen[0].until))
    assert.deepEqual(await runningScouts(runtime), [])
  }
})

test('the record of a running scout has its conversation, and none without one', async t => {
  const { options, deps } = await repeats(t, [])
  const runtime = runtimeRoot({ git: { commonDir: path.join(options.targetRoot, '.git') } })
  const conversation = '11111111-1111-4111-8111-111111111111'
  const onRecord = async value => {
    let seen
    await workScout({ ...options, provider: 'claude', model: 'sonnet', env: { GUSTA_WEB_CONVERSATION: value } }, { ...deps, execute: async () => {
      [seen] = await runningScouts(runtime)
      return { summary: 'found', proposals: [] }
    } })
    return seen
  }
  assert.equal((await onRecord(conversation)).conversation, conversation)
  assert.equal('conversation' in await onRecord(''), false)
})

test('a scout in a folder without Git answers as before', async t => {
  const { options, deps } = await repeats(t, [])
  await rm(path.join(options.targetRoot, '.git'), { recursive: true, force: true })
  const result = await workScout(options, { ...deps, execute: async () => { await writeFile(path.join(options.targetRoot, 'new'), 'x'); return { summary: 'found', proposals: [] } } })
  assert.deepEqual([result.ok, result.checkoutChanged], [true, undefined])
})

// Tools whose models take different efforts, one model per class.
const model = (name, efforts) => ({ model: name, efforts: efforts.split(' '), context: null })
const LEVELS = {
  claude: { ...TOOL, models: [model('haiku', 'low medium high'), model('sonnet', 'low medium high'), model('opus', 'low medium high xhigh max')] },
  codex: { ...TOOL, models: [model('luna', 'low medium high'), model('terra', 'low medium high xhigh'), model('sol', 'low medium high xhigh max ultra')] },
}
const levels = (tools = LEVELS) => async () => buildCatalog(tools, Object.keys(tools))
// One dry or real scout as [provider, model, effort] per slot, claude first in the policy.
async function pins(t, models, tools) {
  const context = await repeats(t, [], models)
  const deps = { ...context.deps, catalog: levels(tools) }
  const slots = async extra => (await workScout({ ...context.options, ...extra, dryRun: true }, deps)).slots.map(routeOf)
  return { ...context, deps, slots }
}

test('--effort takes the six levels and another value is refused as work run refuses it', async t => {
  const { options, slots } = await pins(t, undefined, { codex: LEVELS.codex })
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    assert.equal((await slots({ effort, difficulty: 'hard' }))[0][2], effort)
    assert.deepEqual((await slots({ effort, difficulty: 'hard', providers: 'codex,auto' })).map(route => route[2]), [effort, effort])
  }
  const names = /--effort는 low\|medium\|high\|xhigh\|max\|ultra 중 하나입니다\./
  await assert.rejects(slots({ effort: 'huge' }), names)
  await assert.rejects(runWorkCLI(['scout', '--prompt-file', options.promptFile, '--target', options.targetRoot, '--effort', 'huge', '--dry-run']), names)
})

test('a pinned effort keeps the model the tool would run without it, by difficulty, pin or choice', async t => {
  const { options, slots } = await pins(t)
  assert.deepEqual(await slots({ effort: 'high' }), [['claude', 'sonnet', 'high']])
  assert.deepEqual(await slots({ effort: 'low', difficulty: 'hard' }), [['claude', 'opus', 'low']])
  assert.deepEqual(await slots({ effort: 'medium', difficulty: 'simple' }), [['claude', 'haiku', 'medium']])
  assert.deepEqual(await slots({ effort: 'xhigh', model: 'opus' }), [['claude', 'opus', 'xhigh']])
  assert.deepEqual(await slots({ effort: 'max', provider: 'claude', model: 'claude-opus-4-1' }), [['claude', 'claude-opus-4-1', 'max']])
  assert.deepEqual(await slots({ effort: 'ultra', providers: 'codex', difficulty: 'hard' }), [['codex', 'sol', 'ultra']])
  await writeFile(path.join(options.targetRoot, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:opus\n')
  assert.deepEqual(await slots({ effort: 'max' }), [['claude', 'opus', 'max']])

  // A tool without the start class keeps the class it takes today.
  const bare = await pins(t, undefined, { claude: { ...TOOL, models: [LEVELS.claude.models[2]] } })
  assert.deepEqual(await bare.slots({ effort: 'max' }), [['claude', 'opus', 'max']])
})

test('at the tools own setting a pinned effort goes with no model, refused only when no listed model takes it', async t => {
  const { slots } = await pins(t, OWNED)
  assert.deepEqual(await slots({ effort: 'max' }), [['claude', null, 'max']])
  assert.deepEqual(await slots({ effort: 'ultra' }), [['codex', null, 'ultra']])
  await assert.rejects(slots({ effort: 'ultra', provider: 'claude' }), /--effort ultra.*claude의 effort는 low\|medium\|high\|xhigh\|max\./)
})

test('an effort the pinned model or class does not take is refused before any session starts', async t => {
  const { options, deps, calls } = await pins(t)
  for (const [extra, reason] of [
    [{ provider: 'claude', effort: 'max' }, /--effort max.*claude\/sonnet의 effort는 low\|medium\|high\./],
    [{ provider: 'codex', effort: 'ultra', difficulty: 'simple' }, /codex\/luna의 effort는 low\|medium\|high\./],
    [{ provider: 'claude', model: 'sonnet', effort: 'xhigh' }, /claude\/sonnet의 effort는 low\|medium\|high\./],
    [{ model: 'opus', effort: 'ultra' }, /claude\/opus의 effort는 low\|medium\|high\|xhigh\|max\./],
    [{ providers: 'codex,claude', effort: 'xhigh' }, /claude\/sonnet의 effort/],
  ]) await assert.rejects(workScout({ ...options, ...extra }, deps), reason)
  assert.equal(calls.length, 0)
})

test('without a pinned tool the next tool that takes the effort runs, and none refuses', async t => {
  const { options, deps, slots, calls } = await pins(t)
  assert.deepEqual(await slots({ effort: 'xhigh' }), [['codex', 'terra', 'xhigh']])
  await assert.rejects(workScout({ ...options, effort: 'ultra' }, deps), /claude\/sonnet의 effort는 low\|medium\|high, codex\/terra의 effort는 low\|medium\|high\|xhigh\./)
  assert.equal(calls.length, 0)
})

test('a pinned effort holds when a limit moves the scout to another model', async t => {
  const { options, deps } = await pins(t)
  const root = options.targetRoot, runtime = path.join(root, '.git/gusta/v1')
  await recordLimit(runtime, { kind: 'usage-limit', scope: 'family', tool: 'claude', family: 'sonnet', message: 'limit reached' })
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:difficulty\n- agents: claude\n')
  const route = await workScout({ ...options, effort: 'high', dryRun: true }, deps)
  assert.deepEqual(routeOf(route.slots[0]), ['claude', 'haiku', 'high'])
})

test('a tool whose models cannot be read gets the effort as named, and claude shows the max it runs', async t => {
  const unread = { claude: { ...TOOL, models: [], error: 'help-unparsed' } }
  const { options, deps, slots, calls } = await pins(t, undefined, unread)
  assert.deepEqual(await slots({ effort: 'xhigh' }), [['claude', null, 'xhigh']])
  assert.deepEqual(await slots({ effort: 'ultra' }), [['claude', null, 'max']])
  assert.deepEqual(await slots({ effort: 'ultra', provider: 'claude', model: 'opus' }), [['claude', 'opus', 'max']])
  const result = await workScout({ ...options, effort: 'ultra' }, { ...deps, execute: async ({ effort }) => ({ summary: effort, proposals: [] }) })
  assert.deepEqual([result.effort, result.summary], ['max', 'max'])
  assert.equal(calls.length, 0)
})

test('the result shows the pinned effort and such a scout is not repeated', async t => {
  const { options, deps } = await pins(t)
  const done = async () => ({ summary: 'found', proposals: [] })
  assert.equal((await workScout({ ...options, effort: 'high' }, { ...deps, execute: done })).effort, 'high')
  const { slots } = await workScout({ ...options, effort: 'low', providers: 'codex,claude' }, { ...deps, execute: done })
  assert.deepEqual(slots.map(slot => slot.effort), ['low', 'low'])
  for (const nothing of [async () => { throw new Error('boom') }, async () => ({ summary: ' ', proposals: [] })]) {
    let ran = 0
    const execute = () => { ran++; return nothing() }
    await assert.rejects(workScout({ ...options, effort: 'high' }, { ...deps, execute }), /boom|summary/)
    assert.equal(ran, 1)
  }
})
