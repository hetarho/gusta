import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { limitTimes, recordLimit, recordUsage } from '../src/provider-limits.mjs'
import { commandHelp, runVibeCLI } from '../src/vibe-cli.mjs'
import { runWorkCLI } from '../src/work-cli.mjs'
import { sessionRoute } from '../src/work-providers.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { fixture } from './helpers/work-fixture.mjs'

const tool = (models, efforts) => ({ installed: true, loggedIn: true, models: models.map((model, priority) => ({ model, efforts, context: null, priority })) })
const CLAUDE = tool(['haiku', 'sonnet', 'opus'], ['low', 'medium', 'high', 'max']), CODEX = tool(['terra', 'sol'], ['low', 'medium', 'high'])
const OWNED = 'claude:own,codex:own,agy:own'
const label = ({ tool, model, effort }) => `${tool}${model ? `/${model}` : ''}${effort ? `@${effort}` : ''}`

// models: SETTINGS agents-models (OWNED = every tool at its own setting).
async function setup(t) {
  const { root } = await fixture(t)
  const settings = (models) => writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: claude,codex\n- agents-models: ${models}\n`)
  const inspect = async () => ({ providers: ['claude', 'codex'].map((provider) => ({ provider, compatible: true })) })
  const route = (options, role = 'scout', { probes = {}, ...deps } = {}) =>
    sessionRoute(options, role, { root, inspect, catalog: async () => buildCatalog({ claude: CLAUDE, codex: CODEX, ...probes }, ['claude', 'codex']), ...deps })
  return { root, settings, route }
}

test('a scout and a variant run on the preferred route, by difficulty and at the own setting of the tool', async (t) => {
  const { settings, route } = await setup(t)
  for (const models of ['claude:difficulty,codex:difficulty', OWNED]) {
    await settings(models)
    for (const role of ['scout', 'variant']) {
      const got = await route({ prefer: 'codex/sol@low,claude/haiku@low' }, role)
      assert.deepEqual([label(got), got.source, got.preference], ['codex/sol@low', 'preference', { asked: [{ tool: 'codex', model: 'sol', effort: 'low' }, { tool: 'claude', model: 'haiku', effort: 'low' }], passed: [] }])
      const next = await route({ prefer: 'codex/sol@low,claude/haiku@low' }, role, { probes: { codex: { ...CODEX, loggedIn: false } } })
      assert.deepEqual([label(next), next.preference.passed], ['claude/haiku@low', [{ option: { tool: 'codex', model: 'sol', effort: 'low' }, reason: 'not-logged-in' }]])
      // None can run: the route without a preference, which carries no field of one.
      const plain = await route({}, role), none = await route({ prefer: 'codex/retired' }, role)
      assert.equal(Object.hasOwn(plain, 'preference'), false)
      assert.deepEqual(none, { ...plain, preference: { asked: [{ tool: 'codex', model: 'retired' }], passed: [{ option: { tool: 'codex', model: 'retired' }, reason: 'model-unavailable' }] } })
    }
  }
})

test('a named difficulty is taken on a tool the setting does not name and refused at its own setting', async (t) => {
  const { root, settings, route } = await setup(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n')
  for (const role of ['scout', 'variant']) assert.equal(label(await route({ difficulty: 'hard' }, role)), 'claude/opus@high')
  await settings('claude:own')
  for (const role of ['scout', 'variant']) await assert.rejects(route({ difficulty: 'hard' }, role), /claude:difficulty/)
})

test('a recorded limit passes a preference over', async (t) => {
  const { root, settings, route } = await setup(t)
  await settings('claude:difficulty,codex:difficulty')
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } })
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'codex', message: 'limit reached' })
  const got = await route({ prefer: 'codex/sol,claude/opus@low' }, 'scout', { runtime })
  assert.deepEqual([label(got), got.preference.passed.map(({ reason }) => reason)], ['claude/opus@low', ['usage-limit']])
})

test('with every account at its limit a scout and a variant say when the first one can run again', async (t) => {
  const { root, settings, route } = await setup(t)
  await settings('claude:difficulty,codex:difficulty')
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } }), now = Date.now(), hours = (count) => new Date(now + count * 3600000).toISOString()
  const limit = (tool, count, extra) => recordLimit(runtime, { kind: 'usage-limit', tool, resetAt: hours(count), ...extra })
  const stopped = (options, role, entry) => assert.rejects(route(options, role, { runtime, now: () => now }), (error) => {
    assert.ok(error.message.includes(`사용량 한도라 지금 실행할 수 없습니다 — ${limitTimes([entry], now)}에`), error.message)
    return error.details.some((line) => /usage-limit$/.test(line))
  })
  // Claude is held by two limits: one of a single model ends first, and nothing runs until the one of the tool does.
  await limit('claude', 4)
  await limit('claude', 1, { family: 'sonnet' })
  await limit('codex', 3)
  for (const role of ['scout', 'variant']) {
    await stopped({}, role, { tool: 'codex', account: 'default', resetAt: hours(3) })
    // A pinned effort that another tool lacks does not hide the reset.
    await stopped({ effort: 'max' }, role, { tool: 'claude', account: 'default', resetAt: hours(4) })
  }
  // What no reset helps is refused with its own reason.
  await assert.rejects(route({ effort: 'ultra' }, 'scout', { runtime, now: () => now }), /--effort ultra로 탐색할 수 없습니다/)
})

test('with one sign-in a full window holds a tool that the caller names until its reset, and a recorded limit does not', async (t) => {
  const { root, route } = await setup(t)
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } }), now = Date.now(), hours = (count) => new Date(now + count * 3600000).toISOString()
  const inspect = async () => ({ providers: ['claude', 'agy'].map((provider) => ({ provider, compatible: true })) })
  const agy = tool(['gemini-neon', 'claude-opus-5-5'], ['low', 'medium', 'high'])
  const run = (options, role = 'scout') => route({ provider: 'agy', ...options }, role, { runtime, inspect, probes: { agy }, now: () => now })
  const full = (own, group) => recordUsage(runtime, { tool: 'agy', percent: own, resetAt: hours(2), groups: [{ id: '3p', percent: group, resetAt: hours(1) }] })
  const held = (options, role, family, count) => assert.rejects(run(options, role), (error) => error.message.startsWith(`agy가 사용량 한도라 지금 실행할 수 없습니다 — ${limitTimes([{ tool: 'agy', account: 'default', family, resetAt: hours(count) }], now)}에`))
  const group = 'haiku+sonnet+opus+fable+gpt', other = 'claude-opus-5-5'
  for (const models of ['agy:difficulty', OWNED]) {
    await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: claude,agy\n- agents-models: ${models}\n`)
    for (const [role, more] of [['scout', {}], ['scout', { effort: 'high' }], ['variant', {}], ['reviewer', { effort: 'high' }]]) {
      await full(0, 100)
      await held({ model: other, ...more }, role, group, 1)
      for (const model of ['gemini-neon', undefined]) assert.equal((await run({ model, ...more }, role)).tool, 'agy')
      await full(100, 0)
      await held({ model: 'gemini-neon', ...more }, role, undefined, 2)
      assert.equal((await run({ model: other, ...more }, role)).model, other)
    }
    // Without a model: another one that the tool can choose by difficulty, else the tool's own setting is held.
    if (models === OWNED) await held({}, 'scout', undefined, 2)
    else assert.equal((await run({})).model, other)
    await full(0, 0)
  }
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'agy', family: group, families: group.split('+'), resetAt: hours(3) })
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'claude', resetAt: hours(3) })
  assert.deepEqual([(await run({ model: other })).model, (await run({ provider: 'claude' })).tool], [other, 'claude'])
  await recordUsage(runtime, { tool: 'claude', percent: 100, resetAt: hours(4) })
  await assert.rejects(run({ provider: 'claude' }), /^SkillPackageError: claude가 사용량 한도라/)
})

test('a named tool routed by difficulty never runs without a model in place of the one that a limit holds', async (t) => {
  const { root, route } = await setup(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: agy:difficulty\n')
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } }), now = Date.now(), resetAt = new Date(now + 3600000).toISOString()
  const model = (name, efforts, priority) => ({ model: name, efforts, context: null, priority }), opus = model('claude-opus-5-5', ['high'], 1), family = 'haiku+sonnet+opus+fable+gpt'
  const run = (options, role, models, more) => route({ provider: 'agy', ...options }, role, { runtime, now: () => now, inspect: async () => ({ providers: [{ provider: 'agy', compatible: true }] }),
    catalog: async () => buildCatalog({ agy: { installed: true, loggedIn: true, models, ...more } }, ['agy']) })
  const figures = (percent) => recordUsage(runtime, { tool: 'agy', percent: 10, resetAt, groups: [{ id: '3p', percent, resetAt }] })
  // The only model that takes the effort, and the only model at all.
  const cases = [[{ effort: 'high' }, [model('gemini-4-neon', ['low'], 0), opus]], [{}, [opus]]]
  await figures(100)
  for (const role of ['scout', 'variant']) {
    for (const [options, models] of cases) await assert.rejects(run(options, role, models), (error) => error.message.startsWith(`agy가 사용량 한도라 지금 실행할 수 없습니다 — ${limitTimes([{ tool: 'agy', account: 'default', family, resetAt }], now)}에`), role)
    // What the list says of the tool still does not stop it.
    assert.equal(label(await run({}, role, [opus], { loggedIn: false })), 'agy')
  }
  // A recorded limit does not stop a named tool: the model that it holds runs, and not the tool without one.
  await figures(10)
  await recordLimit(runtime, { kind: 'usage-limit', tool: 'agy', family, families: family.split('+'), resetAt })
  for (const role of ['scout', 'variant']) for (const [options, models] of cases) assert.equal(label(await run(options, role, models)), 'agy/claude-opus-5-5@high')
  // While another model could run, the recorded limit stands, and the full window of that model names the reset.
  await recordUsage(runtime, { tool: 'agy', percent: 100, resetAt, groups: [{ id: '3p', percent: 10, resetAt }] })
  await assert.rejects(run({}, 'scout', cases[0][1]), /agy가 사용량 한도라/)
  // The first of the two to reset frees a model: the recorded limit, or the window when that one is earlier.
  const at = (hours) => new Date(now + hours * 3600000).toISOString()
  for (const [own, group] of [[4, 1], [1, 4]]) {
    await recordUsage(runtime, { tool: 'agy', percent: 100, resetAt: at(own), groups: [{ id: '3p', percent: 10, resetAt: at(4) }] })
    await recordLimit(runtime, { kind: 'usage-limit', tool: 'agy', family, families: family.split('+'), resetAt: at(group) })
    const first = own < group ? { resetAt: at(own) } : { family, resetAt: at(group) }
    for (const role of ['scout', 'variant']) await assert.rejects(run({}, role, cases[0][1]), (error) => error.message.includes(`— ${limitTimes([{ tool: 'agy', account: 'default', ...first }], now)}에`), `${role} ${own}`)
  }
})

test('a pinned effort is read on the models that can run now, and so is the reset after which one can', async (t) => {
  const { root, route } = await setup(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: agy:difficulty,claude:difficulty\n')
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } }), now = Date.now(), at = (hours) => new Date(now + hours * 3600000).toISOString()
  const agy = (own, other) => ({ installed: true, loggedIn: true, models: [['gemini-4-hydrogen', own], ['claude-opus-5-5', other]].map(([model, efforts], priority) => ({ model, efforts, context: null, priority })) })
  const run = (options, role, models) => route({ effort: models === split ? 'max' : 'high', ...options }, role, { runtime, now: () => now, inspect: async () => ({ providers: ['claude', 'agy'].map((provider) => ({ provider, compatible: true })) }),
    catalog: async () => buildCatalog({ claude: CLAUDE, agy: models }, ['claude', 'agy']) })
  const figures = (own, group, resets = [4, 4]) => recordUsage(runtime, { tool: 'agy', percent: own, resetAt: at(resets[0]), groups: [{ id: '3p', percent: group, resetAt: at(resets[1]) }] })
  const both = agy(['high'], ['high']), split = agy(['high'], ['max']), named = { provider: 'agy' }, opus = (models) => `agy/claude-opus-5-5@${models === split ? 'max' : 'high'}`
  for (const role of ['scout', 'variant']) {
    // Free: the model that runs without the effort. Full or past the switch: the one of the other group, as without it.
    await figures(10, 10)
    assert.equal(label(await run(named, role, both)), 'agy/gemini-4-hydrogen@high', role)
    await assert.rejects(run(named, role, split), /agy\/gemini-4-hydrogen의 effort는 high\./, role)
    for (const own of [100, 95]) {
      await figures(own, 10)
      for (const models of [both, split]) {
        assert.equal(label(await run(named, role, models)), opus(models), `${role} ${own}`)
        const got = await run({ prefer: 'agy,claude' }, role, models)
        assert.deepEqual([label(got), got.preference.passed], [opus(models), []], `${role} ${own}`)
      }
    }
    // One model of the nearest class is held, and the one left in it is farther from the start than another class.
    if (role === 'variant') {
      await figures(10, 100)
      const near = { ...both, models: [['gemini-4-hydrogen', ['low']], ['gemini-4-neon', ['high']], ['claude-haiku-5-5', ['max']]].map(([model, efforts], priority) => ({ model, efforts, context: null, priority })) }
      for (const effort of [undefined, 'high']) assert.equal(label(await run({ ...named, effort }, role, near)), 'agy/gemini-4-neon@high', `${effort}`)
    }
    // Both full: the first reset after which a model that takes the effort can run.
    for (const [models, resets, hours] of [[both, [4, 1], 1], [both, [1, 4], 1], [split, [4, 1], 1]]) {
      await figures(100, 100, resets)
      const first = hours === resets[0] ? {} : { family: 'haiku+sonnet+opus+fable+gpt' }
      await assert.rejects(run(named, role, models), (error) => error.message.includes(`— ${limitTimes([{ tool: 'agy', account: 'default', ...first, resetAt: at(hours) }], now)}에`), `${role} ${resets}`)
    }
  }
})

test('a pinned effort and a difficulty go with a preference, and neither is refused because of it', async (t) => {
  const { settings, route } = await setup(t)
  await settings('claude:difficulty,codex:difficulty')
  assert.equal(label(await route({ prefer: 'codex/sol', effort: 'high' })), 'codex/sol@high')
  assert.equal(label(await route({ prefer: 'codex', difficulty: 'hard' })), 'codex/sol@high')
  // Codex takes no max: the preference is passed over, and the pinned effort holds.
  const max = await route({ prefer: 'codex/sol', effort: 'max' })
  assert.deepEqual([max.tool, max.effort, max.preference.passed.map(({ reason }) => reason)], ['claude', 'max', ['effort-unsupported']])
  // The model that a tool runs without a preference lacks the effort, and the preferred one takes it.
  const mixed = { claude: { ...CLAUDE, models: CLAUDE.models.map((entry) => entry.model === 'opus' ? entry : { ...entry, efforts: ['low'] }) } }
  assert.equal(label(await route({ prefer: 'claude/opus', effort: 'max' }, 'scout', { probes: mixed })), 'claude/opus@max')
  // At its own setting a difficulty is refused, unless the session that runs got the model of a preference.
  await settings(OWNED)
  assert.equal(label(await route({ prefer: 'codex/sol@low', difficulty: 'hard' })), 'codex/sol@low')
  for (const prefer of [undefined, 'codex', 'codex/retired']) await assert.rejects(route({ prefer, difficulty: 'hard' }), /난이도 hard를 적용할 수 없습니다/)
  await settings('claude:difficulty,codex:own')
  assert.equal(label(await route({ prefer: 'codex', difficulty: 'hard' })), 'claude/opus@high')
})

test('a preferred tool alone is passed over when a limit holds every model that takes the pinned effort', async (t) => {
  const { root, route } = await setup(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: agy:difficulty\n')
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } }), resetAt = new Date(Date.now() + 3600000).toISOString()
  const agy = { installed: true, loggedIn: true, models: [{ model: 'gemini-neon', efforts: ['low'], context: null, priority: 0 }, { model: 'claude-opus-5-5', efforts: ['high'], context: null, priority: 1 }] }
  const deps = { runtime, inspect: async () => ({ providers: ['claude', 'codex', 'agy'].map((provider) => ({ provider, compatible: true })) }), catalog: async () => buildCatalog({ claude: CLAUDE, codex: CODEX, agy }, ['claude', 'codex', 'agy']) }
  for (const [percent, expected] of [[100, ['claude/opus@high', ['usage-limit']]], [10, ['agy/claude-opus-5-5@high', []]]]) {
    await recordUsage(runtime, { tool: 'agy', percent: 10, resetAt, groups: [{ id: '3p', percent, resetAt }] })
    for (const role of ['scout', 'variant']) {
      const got = await route({ prefer: 'agy,claude/opus', effort: 'high' }, role, deps)
      assert.deepEqual([label(got), got.preference.passed.map(({ reason }) => reason)], expected)
    }
  }
})

test('by the default policy a preference past the switch runs beside a difficulty that the other tool cannot apply', async (t) => {
  const { root, route } = await setup(t)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: codex:own\n')
  const runtime = runtimeRoot({ git: { commonDir: path.join(root, '.git') } }), resetAt = new Date(Date.now() + 3600000).toISOString()
  for (const [tool, percent] of [['claude', 95], ['codex', 10]]) await recordUsage(runtime, { tool, percent, resetAt })
  for (const role of ['scout', 'variant']) {
    const got = await route({ prefer: 'claude/opus@high', difficulty: 'hard' }, role, { runtime })
    assert.deepEqual([label(got), got.source, got.preference.passed], ['claude/opus@high', 'preference', []])
    // Without a difficulty codex can run, and the switch rule holds.
    const other = await route({ prefer: 'claude/opus@high' }, role, { runtime })
    assert.deepEqual([label(other), other.preference.passed.map(({ reason }) => reason)], ['codex', ['over-switch']])
  }
  // A third tool takes the difficulty: it runs, not codex before it in the order.
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: agy:difficulty,claude:own,codex:own\n')
  const agy = tool(['gemini-neon', 'claude-opus-5-5'], ['low', 'medium', 'high'])
  const all = { runtime, inspect: async () => ({ providers: ['claude', 'codex', 'agy'].map((provider) => ({ provider, compatible: true })) }), catalog: async () => buildCatalog({ claude: CLAUDE, codex: CODEX, agy }, ['claude', 'codex', 'agy']) }
  for (const role of ['scout', 'variant']) {
    const got = await route({ prefer: 'claude/opus@high', difficulty: 'hard' }, role, all)
    assert.deepEqual([got.tool, Boolean(got.model), got.preference.passed.map(({ reason }) => reason)], ['agy', true, ['over-switch']])
  }
})

test('another form is refused before the tools are looked at, and a tool that the caller names stands over the preference', async (t) => {
  const { settings, route } = await setup(t)
  await settings('claude:difficulty,codex:difficulty')
  await assert.rejects(route({ prefer: 'sol@low' }, 'scout', { inspect: () => assert.fail('no inspection') }), /--prefer의 "sol@low"/)
  assert.deepEqual([label(await route({ prefer: 'codex/sol', provider: 'claude' })), label(await route({ prefer: 'codex/sol', model: 'haiku', effort: 'low' }))], ['claude/sonnet@medium', 'claude/haiku@low'])
})

const COMMANDS = [['work scout', runWorkCLI, ['scout', '--prompt-file', 'missing']], ['work run', runWorkCLI, ['run', '--work', 'missing', '--verify', 'true']], ['vibe loop', runVibeCLI, ['loop', '--tag', 'missing', '--dry-run']],
  ['vibe ab start', runVibeCLI, ['ab', 'start', 'missing']], ['vibe ab run', runVibeCLI, ['ab', 'run', 'missing', '--variant', 'a', '--prompt-file', 'missing']]]
// The refusal of a command: thrown, or printed as JSON (vibe).
async function refusal(t, run, args) {
  const written = [], code = process.exitCode
  const out = t.mock.method(process.stdout, 'write', (text) => { written.push(text); return true })
  try { await run(args) } catch (error) { return error.message } finally { out.mock.restore(); process.exitCode = code }
  const { ok, error } = JSON.parse(written.join(''))
  assert.equal(ok, false)
  return error
}
test('--prefer is an option of the five commands, and each refuses it beside a pin or in another form before anything starts', async (t) => {
  const { root } = await setup(t)
  for (const [name, run, args] of COMMANDS) {
    const call = (...more) => refusal(t, run, [...args, '--target', root, ...more])
    for (const pin of [['--provider', 'claude'], ['--model', 'opus'], ...(name.startsWith('work') ? [['--providers', 'claude,codex']] : [])]) {
      const message = await call('--prefer', 'codex', ...pin)
      for (const part of [/조정자의 선택/, /사용자가 고정한/, new RegExp(pin[0])]) assert.match(message, part, `${name} ${pin}`)
    }
    assert.match(await call('--prefer', 'codex:sol'), /--prefer의 "codex:sol"/, name)
  }
  assert.match(await refusal(t, runVibeCLI, ['ab', 'bench', 'missing', '--target', root, '--prefer', 'codex']), /--prefer는 vibe ab start·run/)
})

test('the help of the five commands names --prefer', async (t) => {
  const written = []
  t.mock.method(process.stdout, 'write', (text) => { written.push(text); return true })
  await runWorkCLI(['--help'])
  t.mock.restoreAll()
  const entry = (help, name) => help.split('\n').reduce((block, line) => /^ {2}\S/.test(line) ? (line.startsWith(`  ${name} `) ? [...block, line] : [...block, null]) : block.at(-1) ? [...block, line] : block, []).filter(Boolean).join('\n')
  for (const [name] of COMMANDS) {
    const text = entry(name.startsWith('work') ? written.join('') : commandHelp(name.split(' ')[1]), name)
    assert.ok(text.includes('--prefer <tool>[/<model>][@<effort>],..'), name)
    assert.match(text, /--prefer.*조정자의 선호/, name)
  }
})
