import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, access, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { execute as execFile, fixture, git } from './helpers/vibe-fixture.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { limitTimes, recordLimit, recordUsages } from '../src/provider-limits.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot } from '../src/work-runtime.mjs'
import { abStart, abRun, abBench, abStop, abFinish, abKeep, abPublish, abStatus, firstSessionOptions } from '../src/vibe-ab.mjs'
import { portable } from '../src/vibe-ab-remote.mjs'

// The tool, model, effort and account the sessions of one comparison run on.
const exists = (file) => access(file).then(() => true, () => false)
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
const noFlags = async () => []
// A fake session: edits only its own worktree and reports what to look at.
const session = (text) => async ({ job }) => {
  await writeFile(path.join(job.workspace, 'app.js'), `module.exports = ${JSON.stringify(text)}\n`)
  return { outcome: 'completed', summary: `${text} variant`, view: 'home', path: '', usage: { input_tokens: 1, output_tokens: 2 } }
}

// Two tools with a model at each tier; claude may hold a second account.
async function compared(t, slug, { agents = 'claude,codex', accounts = ['default'] } = {}) {
  let root = null
  t.after(async () => { if (root) await abStop({ targetRoot: root, slug }).catch(() => {}) })
  const made = await fixture(t)
  root = made.root
  const settings = async (tools) => { await writeFile(path.join(made.root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: ${tools}\n- agents-models: claude:difficulty,codex:difficulty\n`); await git(made.root, 'add', '-A'); await git(made.root, 'commit', '-q', '-m', `agents ${tools}`) }
  await settings(agents)
  const models = (...names) => names.map((model) => ({ model, efforts: ['medium', 'high'], context: null }))
  const probes = {
    claude: { installed: true, loggedIn: true, models: models('haiku', 'sonnet', 'opus'), accounts: accounts.map((label) => ({ label, loggedIn: true })) },
    codex: { installed: true, loggedIn: true, models: models('gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol') },
  }
  const catalog = async () => buildCatalog(probes, ['claude', 'codex'])
  const inspect = async () => ({ autoProvider: 'claude', providers: [{ provider: 'claude', compatible: true }, { provider: 'codex', compatible: true }] })
  const seen = []
  const execute = async (input) => { seen.push([input.job.role, input.provider, input.model ?? null, input.effort, input.job.account ?? null]); return session(`r${seen.length}`)(input) }
  const limit = async (tool, extra = {}) => recordLimit(runtimeRoot(await inspectWorkspace({ targetRoot: made.root })), { kind: 'usage-limit', tool, resetAt: new Date(Date.now() + 3600000).toISOString(), ...extra })
  const prompt = async (name, text = `Make it ${name}.`) => { const file = path.join(made.temporary, `${name}.md`); await writeFile(file, text); return file }
  const record = async () => JSON.parse(await readFile(path.join(made.root, '.git/gusta/v1/ab', `${slug}.json`), 'utf8'))
  return { ...made, probes, settings, limit, prompt, record, seen, deps: { inspect, catalog, ranking: async () => null, flags: noFlags, execute } }
}

test('the first session fixes one tool, model and effort for every later run, follow-up and bench', async (t) => {
  const { root, probes, settings, limit, prompt, record, seen, deps } = await compared(t, 'one')
  await abStart({ targetRoot: root, slug: 'one', variants: 2, basePort: 5101 })
  const run = (variant, extra) => abRun({ targetRoot: root, slug: 'one', variant, ...extra }, deps)
  const saved = { provider: 'claude', model: 'sonnet', effort: 'high', listed: true }
  await run('a', { promptFile: await prompt('a') })
  assert.deepEqual((await record()).route, saved)
  // Neither the policy nor the usage moves it, and no other model of the same tool does.
  await settings('codex,claude')
  await run('b', { promptFile: await prompt('b') })
  await run('a', { followUpFile: await prompt('more', 'More.') })
  await abBench({ targetRoot: root, slug: 'one', variant: 'a', repeat: 1, promptFile: await prompt('task') }, deps)
  assert.deepEqual(seen.map((entry) => entry.slice(0, 4)), [['variant', 'claude', 'sonnet', 'high'], ['variant', 'claude', 'sonnet', 'high'], ['variant', 'claude', 'sonnet', 'high'], ['bench', 'claude', 'sonnet', 'high']])
  // A pin applies to its own run and leaves the saved combination.
  seen.length = 0
  await run('a', { followUpFile: await prompt('more', 'More.'), provider: 'codex' })
  await run('a', { followUpFile: await prompt('more', 'More.'), model: 'opus' })
  await run('a', { followUpFile: await prompt('more', 'More.') })
  assert.deepEqual(seen.map((entry) => entry.slice(1, 3)), [['codex', 'gpt-5.6-terra'], ['claude', 'opus'], ['claude', 'sonnet']])
  assert.deepEqual((await record()).route, saved)
  // A model another tool alone lists goes to that tool; a model list that cannot be read stops nothing.
  seen.length = 0
  await run('a', { followUpFile: await prompt('more', 'More.'), model: 'gpt-5.6-sol' })
  probes.claude.error = 'models-unreadable'
  await run('a', { followUpFile: await prompt('more', 'More.') })
  delete probes.claude.error
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', 'gpt-5.6-sol', 'high'], ['claude', 'sonnet', 'high']])
  await assert.rejects(run('b', { followUpFile: await prompt('more', 'More.'), difficulty: 'hard' }), /claude\/sonnet@high.*--difficulty를 받지 않습니다/)
  // Cannot run: nothing starts, and the reason names the combination and the way out.
  seen.length = 0
  const followUpFile = await prompt('more', 'More.')
  const stopped = (reason) => assert.rejects(run('a', { followUpFile }), (error) => {
    assert.match(error.message, /비교 one의 조합 claude\/sonnet@high/); assert.match(error.message, reason); assert.match(error.message, /--provider·--model/)
    return true
  })
  await settings('codex'); await stopped(/정책에서 제외/); await settings('codex,claude')
  const { models } = probes.claude
  probes.claude.models = models.filter((entry) => entry.model !== 'sonnet'); await stopped(/모델을 더는 제공하지/); probes.claude.models = models
  probes.claude.loggedIn = false; probes.claude.accounts = [{ label: 'default', loggedIn: false }]; await stopped(/로그인/); probes.claude.loggedIn = true; probes.claude.accounts = [{ label: 'default', loggedIn: true }]
  await limit('claude')
  await stopped(/사용량 한도 — claude .+까지/)
  await assert.rejects(abBench({ targetRoot: root, slug: 'one', repeat: 1, promptFile: await prompt('task') }, deps), /사용량 한도/)
  await assert.rejects(abRun({ targetRoot: root, slug: 'one', all: true, promptDir: path.dirname(followUpFile) }, deps), /사용량 한도/)
  assert.deepEqual(seen, [])
})

test('another account of the saved tool continues a comparison, and a model left unread stays unnamed', async (t) => {
  const { root, probes, limit, prompt, record, seen, deps } = await compared(t, 'two', { accounts: ['default', 'backup'] })
  await abStart({ targetRoot: root, slug: 'two', variants: 2, basePort: 5111 })
  const run = async (variant) => abRun({ targetRoot: root, slug: 'two', variant, promptFile: await prompt(variant) }, deps)
  await run('a')
  await limit('claude', { account: 'default' })
  await run('b')
  assert.deepEqual(seen.map((entry) => entry.slice(1)), [['claude', 'sonnet', 'high', 'default'], ['claude', 'sonnet', 'high', 'backup']])
  // A combination saved while the tool's models could not be read is kept as it is, also once they can.
  const file = path.join(root, '.git/gusta/v1/ab/two.json')
  await writeFile(file, JSON.stringify({ ...(await record()), route: { provider: 'codex', model: null, effort: null } }))
  seen.length = 0
  await run('a')
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', null, null]])
  // A record from before combinations takes the one of its next session.
  const { route, ...old } = await record()
  await writeFile(file, JSON.stringify(old))
  probes.claude.accounts = [{ label: 'default', loggedIn: true }]
  await run('b')
  assert.deepEqual((await record()).route, { provider: 'codex', model: 'gpt-5.6-terra', effort: 'high', listed: true })
})

test('a saved combination on a model of a full group stops with the reset of that group, and the full group of the others leaves it alone', async (t) => {
  const { root, probes, limit, prompt, record, seen, deps } = await compared(t, 'group')
  probes.agy = { installed: true, loggedIn: true, models: ['gemini-neon', 'claude-opus-5-5'].map((model) => ({ model, efforts: ['high'], context: null })) }
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,agy\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'agy')
  const inspect = async () => ({ autoProvider: 'claude', providers: ['claude', 'agy'].map((provider) => ({ provider, compatible: true })) })
  await abStart({ targetRoot: root, slug: 'group', variants: 2, basePort: 5151 })
  const run = async () => abRun({ targetRoot: root, slug: 'group', variant: 'a', promptFile: await prompt('a') }, { ...deps, inspect })
  await writeFile(path.join(root, '.git/gusta/v1/ab/group.json'), JSON.stringify({ ...(await record()), route: { provider: 'agy', model: 'claude-opus-5-5', effort: 'high', listed: true } }))
  const at = (hours) => new Date(Date.now() + hours * 3600000).toISOString()
  await limit('agy', { families: ['hydrogen', 'helium', 'neon', 'carbon'], own: true, resetAt: at(1) })
  await run()
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['agy', 'claude-opus-5-5', 'high']])
  const group = await limit('agy', { family: 'haiku+sonnet+opus+fable', families: ['haiku', 'sonnet', 'opus', 'fable'], resetAt: at(2) })
  await assert.rejects(run(), (error) => error.message.includes(`사용량 한도 — ${limitTimes([group])}까지`))
  assert.equal(seen.length, 1)
})

test('--prefer survives a portable record until the first session and cannot change a fixed combination', () => {
  const record = portable({ slug: 'pending', variants: {}, difficulty: 'hard', prep: { prefer: 'codex,claude' } })
  assert.deepEqual(firstSessionOptions(record, {}), { difficulty: 'hard', prefer: 'codex,claude' })
  assert.deepEqual(firstSessionOptions(record, { prefer: 'claude/opus' }), { difficulty: 'hard', prefer: 'claude/opus' })
  record.route = { provider: 'claude', model: 'opus', effort: 'high' }
  assert.deepEqual(firstSessionOptions(record, {}), {})
  assert.throws(() => firstSessionOptions(record, { difficulty: 'simple' }), /claude\/opus@high.*--difficulty를 받지 않습니다/)
  assert.throws(() => firstSessionOptions(record, { prefer: 'codex' }), /claude\/opus@high.*--prefer를 받지 않습니다/)
})

test('--prefer on the first run reports the skipped choice and fixes the next one for later variants', async (t) => {
  const { root, prompt, record, seen, deps } = await compared(t, 'preferred')
  const options = { targetRoot: root, slug: 'preferred' }
  await abStart(options, deps)
  const run = async (variant, prefer) => abRun({ ...options, variant, promptFile: await prompt(variant), prefer }, deps)
  const first = await run('a', 'claude/retired,codex/gpt-5.6-sol@medium')
  const missing = { tool: 'claude', model: 'retired' }
  assert.deepEqual(first.preference, { asked: [missing, { tool: 'codex', model: 'gpt-5.6-sol', effort: 'medium' }], passed: [{ option: missing, reason: 'model-unavailable' }] })
  assert.deepEqual([first.provider, first.model, first.effort], ['codex', 'gpt-5.6-sol', 'medium'])
  assert.deepEqual((await record()).route, { provider: 'codex', model: 'gpt-5.6-sol', effort: 'medium', listed: true })
  await assert.rejects(run('b', 'claude'), /codex\/gpt-5\.6-sol@medium.*--prefer를 받지 않습니다/)
  assert.equal((await run('b')).preference, undefined)
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', 'gpt-5.6-sol', 'medium'], ['codex', 'gpt-5.6-sol', 'medium']])
})

// Codex leads in screen work and Claude in writing.
const RANKING = { screen: { 'sonnet@5.6': 60, 'terra@5.6': 90 }, write: { 'sonnet@5.6': 90, 'terra@5.6': 60 } }

test('the first session fixes the combination by the score of its kind, screen without --kind, and later ones keep it', async (t) => {
  const { root, prompt, record, seen, deps } = await compared(t, 'scored')
  const options = { targetRoot: root, slug: 'scored' }
  let ranking = RANKING, reads = 0
  const scored = { ...deps, ranking: async () => { reads += 1; return ranking } }
  await abStart({ ...options, variants: 2, basePort: 5161 }, scored)
  const run = async (variant, extra) => abRun({ ...options, variant, promptFile: await prompt(variant), ...extra }, scored)
  const first = await run('a')
  assert.deepEqual([first.provider, first.model, first.kind], ['codex', 'gpt-5.6-terra', 'screen'])
  assert.deepEqual(first.scores.map(({ tool, model, parts }) => [tool, model ?? null, parts?.performance ?? null]).slice(0, 2), [['codex', 'gpt-5.6-terra', 90], ['claude', 'sonnet', 60]])
  assert.equal(reads, 1)
  const saved = { provider: 'codex', model: 'gpt-5.6-terra', effort: 'high', listed: true }
  assert.deepEqual((await record()).route, saved)
  // Another order of the ranking moves no later session.
  ranking = { screen: RANKING.write }
  const second = await run('b')
  assert.deepEqual([second.kind, second.scores], [undefined, undefined])
  await assert.rejects(run('b', { kind: 'write' }), /codex\/gpt-5\.6-terra@high.*--kind를 받지 않습니다/)
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', 'gpt-5.6-terra', 'high'], ['codex', 'gpt-5.6-terra', 'high']])
  assert.deepEqual((await record()).route, saved)
})

test('--kind on start waits for the first session, travels with the record, and a wrong one is refused before any session', async (t) => {
  const { root, prompt, record, seen, deps } = await compared(t, 'kinded')
  const options = { targetRoot: root, slug: 'kinded' }, scored = { ...deps, ranking: async () => RANKING }
  await abStart({ ...options, variants: 2, basePort: 5166, kind: 'write' }, scored)
  assert.equal(portable(await record()).prep.kind, 'write')
  const run = async (extra) => abRun({ ...options, variant: 'a', promptFile: await prompt('a'), ...extra }, scored)
  for (const kind of ['orchestrate', 'coding']) await assert.rejects(run({ kind }), /알 수 없는 작업 종류.*plan, write, code, screen, review, search/)
  await assert.rejects(run({ kind: 'code', provider: 'claude' }), /--kind는 --provider과 함께 쓸 수 없습니다/)
  assert.deepEqual([seen, (await record()).route ?? null], [[], null])
  assert.deepEqual([(await run()).kind, seen[0].slice(1, 3)], ['write', ['claude', 'sonnet']])
})

test('--difficulty and --prefer wait for the first session when start runs none', async (t) => {
  const { root, temporary, prompt, record, seen, deps } = await compared(t, 'hard')
  await assert.rejects(abStart({ targetRoot: root, slug: 'hard', difficulty: 'extreme' }, deps), /알 수 없는 난이도/)
  await abStart({ targetRoot: root, slug: 'hard', variants: 2, basePort: 5121, difficulty: 'hard', prefer: 'codex' }, deps)
  assert.equal((await record()).route, undefined)
  const promptDir = path.join(temporary, 'hard'); await mkdir(promptDir)
  for (const name of ['a', 'b']) await writeFile(path.join(promptDir, `${name}.md`), `Make it ${name}.`)
  const all = await abRun({ targetRoot: root, slug: 'hard', all: true, promptDir }, deps)
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['codex', 'gpt-5.6-sol', 'high'], ['codex', 'gpt-5.6-sol', 'high']])
  for (const variant of all.variants) assert.deepEqual(variant.preference, { asked: [{ tool: 'codex' }], passed: [] })
  await assert.rejects(abRun({ targetRoot: root, slug: 'hard', variant: 'a', followUpFile: await prompt('more'), difficulty: 'simple' }, deps), /--difficulty를 받지 않습니다/)
  assert.equal((await record()).route.model, 'gpt-5.6-sol')
})

test('--effort is part of the combination of a first run, and alone on a later run it changes that run only', async (t) => {
  const { root, temporary, prompt, record, seen, deps } = await compared(t, 'effort')
  await assert.rejects(abStart({ targetRoot: root, slug: 'effort', variants: 2, basePort: 5131, effort: 'medium' }, deps), /--scaffold-prompt와 함께/)
  await abStart({ targetRoot: root, slug: 'effort', variants: 2, basePort: 5131 }, deps)
  const promptDir = path.join(temporary, 'effort'); await mkdir(promptDir)
  for (const name of ['a', 'b']) await writeFile(path.join(promptDir, `${name}.md`), `Make it ${name}.`)
  const all = (extra) => abRun({ targetRoot: root, slug: 'effort', all: true, promptDir, ...extra }, deps)
  // Refused before any session, and nothing runs in its place: an unknown level, one no tool takes, one the pinned model does not take.
  await assert.rejects(all({ effort: 'extreme' }), /--effort는 low\|medium\|high/)
  await assert.rejects(all({ effort: 'low' }), /--effort low로 실행할 수 없습니다/)
  await assert.rejects(all({ provider: 'claude', model: 'opus', effort: 'xhigh' }), /--effort xhigh로 실행할 수 없습니다 — claude\/opus의 effort는 medium\|high/)
  assert.deepEqual([seen, (await record()).route ?? null], [[], null])
  const result = await all({ provider: 'claude', model: 'opus', effort: 'medium' })
  const saved = { provider: 'claude', model: 'opus', effort: 'medium', listed: true }
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['claude', 'opus', 'medium'], ['claude', 'opus', 'medium']])
  assert.deepEqual((await record()).route, saved)
  assert.deepEqual(result.variants.map(({ provider, model, effort, ownSetting }) => [provider, model, effort, ownSetting]), [['claude', 'opus', 'medium', undefined], ['claude', 'opus', 'medium', undefined]])
  // Alone on a later run: the comparison's tool and model at that effort, for that run. The next run is the saved one.
  seen.length = 0
  const run = (extra) => abRun({ targetRoot: root, slug: 'effort', variant: 'a', followUpFile: path.join(promptDir, 'a.md'), ...extra }, deps)
  const pinned = await run({ effort: 'high' })
  await run()
  assert.deepEqual(seen.map((entry) => entry.slice(1, 4)), [['claude', 'opus', 'high'], ['claude', 'opus', 'medium']])
  assert.deepEqual([pinned.provider, pinned.model, pinned.effort], ['claude', 'opus', 'high'])
  await assert.rejects(run({ effort: 'xhigh' }), /--effort xhigh로 실행할 수 없습니다/)
  assert.equal(seen.length, 2)
  assert.deepEqual((await record()).route, saved)
})

test('--prefer and --effort on start go to the scaffold session and the variants follow on the saved combination', async (t) => {
  const { root, prompt, record, seen, deps } = await compared(t, 'scaffolded')
  const started = await abStart({ targetRoot: root, slug: 'scaffolded', variants: 2, basePort: 5136, scaffoldPrompt: await prompt('scaffold', 'Make the scaffold.'), prefer: 'claude/opus', effort: 'medium' }, deps)
  await abRun({ targetRoot: root, slug: 'scaffolded', variant: 'a', promptFile: await prompt('a') }, deps)
  assert.deepEqual(seen.map((entry) => entry.slice(0, 4)), [['scaffold', 'claude', 'opus', 'medium'], ['variant', 'claude', 'opus', 'medium']])
  assert.deepEqual((await record()).route, { provider: 'claude', model: 'opus', effort: 'medium', listed: true })
  assert.deepEqual([started.scaffoldRun.provider, started.scaffoldRun.model, started.scaffoldRun.effort], ['claude', 'opus', 'medium'])
  assert.deepEqual(started.scaffoldRun.preference, { asked: [{ tool: 'claude', model: 'opus' }], passed: [] })
})

test('at the tools own setting a named difficulty stops the first variant before any session', async (t) => {
  const { root, prompt, record, seen, deps } = await compared(t, 'own')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n- agents-models: claude:own,codex:own\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'own setting')
  await abStart({ targetRoot: root, slug: 'own', variants: 2, basePort: 5126, difficulty: 'hard' }, deps)
  await assert.rejects(abRun({ targetRoot: root, slug: 'own', variant: 'a', promptFile: await prompt('a') }, deps), /claude.*난이도 hard.*agents-models에 claude:difficulty/)
  assert.deepEqual([seen, (await record()).route ?? null], [[], null])
})

test('two first runs at once take the same combination', async (t) => {
  const { root, settings, prompt, record, seen, deps } = await compared(t, 'race2')
  await abStart({ targetRoot: root, slug: 'race2', variants: 2, basePort: 5131 })
  // Both route before either saves: the second one inspects only after the policy changed under it.
  let waiting = null, release
  const gate = new Promise((resolve) => { release = resolve })
  const held = { ...deps, inspect: async (options) => { waiting = true; await gate; return deps.inspect(options) } }
  const second = abRun({ targetRoot: root, slug: 'race2', variant: 'b', promptFile: await prompt('b') }, held)
  while (!waiting) await settle()
  await abRun({ targetRoot: root, slug: 'race2', variant: 'a', promptFile: await prompt('a') }, deps)
  await settings('codex,claude')
  release()
  await second
  assert.deepEqual(seen.map((entry) => entry.slice(1, 3)), [['claude', 'sonnet'], ['claude', 'sonnet']])
  assert.equal((await record()).route.provider, 'claude')
})

// Sessions that reach their account's limit while they work, as the adapter reports it. out: the accounts
// that will. An account in it leaves half-done work behind and fails.
// reset false: the tool names no reset time.
async function limited(t, slug, { reset = true, ...options } = {}) {
  const made = await compared(t, slug, { accounts: ['default', 'backup'], ...options })
  const out = new Set(), prompts = []
  const execute = async (input) => {
    const account = input.job.account ?? 'default'
    prompts.push(input.job.prompt)
    if (!out.has(account)) return made.deps.execute(input)
    made.seen.push([input.job.role, input.provider, input.model ?? null, input.effort, account])
    await writeFile(path.join(input.job.workspace, 'half.js'), `half by ${account}\n`)
    throw Object.assign(new Error('claude 실행 실패 (1)'), { details: ['limit reached'], failure: { kind: 'usage-limit', scope: 'tool', tool: 'claude', account, ...(reset ? { resetAt: new Date(Date.now() + 3600000).toISOString() } : {}), message: 'limit reached' } })
  }
  const limits = async () => JSON.parse(await readFile(path.join(made.root, '.git/gusta/v1/limits.json'), 'utf8')).entries.map((entry) => `${entry.tool}/${entry.account}`).sort()
  return { ...made, out, prompts, limits, deps: { ...made.deps, execute } }
}

test('a session that reaches its account limit goes on with the next account, and later runs start there', async (t) => {
  const { root, prompt, record, seen, out, prompts, limits, deps } = await limited(t, 'mid')
  await abStart({ targetRoot: root, slug: 'mid', variants: 2, basePort: 5141 })
  const run = (variant, extra) => abRun({ targetRoot: root, slug: 'mid', variant, ...extra }, deps)
  out.add('default')
  const result = await run('a', { promptFile: await prompt('a') })
  assert.deepEqual(seen, [['variant', 'claude', 'sonnet', 'high', 'default'], ['variant', 'claude', 'sonnet', 'high', 'backup']])
  assert.deepEqual([result.ok, result.changed, await limits()], [true, true, ['claude/default']])
  // The second session goes on from the first one's work, told so, and each keeps its own log.
  assert.equal(await git(root, 'show', 'ab/mid/a:half.js'), 'half by default')
  assert.ok(prompts[1].startsWith(prompts[0])); assert.match(prompts[1].slice(prompts[0].length), /stopped at a usage limit/)
  assert.match(result.log, /a-run-1-2\.log$/); assert.ok(await exists(result.log.replace('-1-2.log', '-1.log')))
  const saved = await record()
  assert.deepEqual([saved.variants.a.runs.length, saved.route.model, saved.route.effort], [1, 'sonnet', 'high'])
  seen.length = 0
  await run('b', { promptFile: await prompt('b') })
  assert.deepEqual(seen, [['variant', 'claude', 'sonnet', 'high', 'backup']])
  // The last account reaches its limit too: one stop with both reset times, then no session at all.
  seen.length = 0
  out.add('backup')
  const followUpFile = await prompt('more', 'More.')
  await assert.rejects(run('a', { followUpFile }), (error) => {
    assert.match(error.message, /비교 mid의 조합 claude\/sonnet@high.*사용량 한도 — .*claude\/backup .*까지.*--provider·--model/)
    assert.match(error.message, /claude \d/)
    assert.ok(error.details.some((detail) => /^partial work committed: /.test(detail))); assert.ok(error.details.some((detail) => /^log: /.test(detail)))
    return true
  })
  assert.deepEqual([seen.length, await limits()], [1, ['claude/backup', 'claude/default']])
  await assert.rejects(run('a', { followUpFile }), /사용량 한도/)
  assert.equal(seen.length, 1)
})

test('--all, bench and the scaffold choose the account again when each session starts', async (t) => {
  const { root, temporary, prompt, seen, out, limits, deps } = await limited(t, 'later')
  out.add('default')
  const scaffolded = await abStart({ targetRoot: root, slug: 'later', variants: 2, basePort: 5151, mode: 'tokens', scaffoldPrompt: await prompt('mock') }, deps)
  assert.deepEqual([scaffolded.ok, seen.map((entry) => [entry[0], entry[4]])], [true, [['scaffold', 'default'], ['scaffold', 'backup']]])
  assert.equal(await git(root, 'show', 'ab/later/base:half.js'), 'half by default')
  // b waits for a's file, so it starts after a reached the limit: on the next account at once.
  await rm(path.join(root, '.git/gusta/v1/limits.json'))
  seen.length = 0
  const promptDir = path.join(temporary, 'later'); await mkdir(promptDir)
  for (const name of ['a', 'b']) await writeFile(path.join(promptDir, `${name}.md`), `Make it ${name}.`)
  const shared = async (input) => { const result = await deps.execute(input); await writeFile(path.join(input.job.workspace, 'shared.js'), 'shared\n'); return result }
  const all = await abRun({ targetRoot: root, slug: 'later', all: true, promptDir, share: ['a:b:shared.js'] }, { ...deps, execute: shared })
  assert.deepEqual(all.variants.map((entry) => entry.transfers ?? null).at(-1).map((entry) => entry.skipped ?? null), [null])
  assert.deepEqual(seen.map((entry) => entry.slice(2)), [['sonnet', 'high', 'default'], ['sonnet', 'high', 'backup'], ['sonnet', 'high', 'backup']])
  // Bench: the run that was cut is repeated and is no sample; the next runs start on the other account.
  await rm(path.join(root, '.git/gusta/v1/limits.json'))
  seen.length = 0
  const task = await prompt('task')
  const measured = await abBench({ targetRoot: root, slug: 'later', variant: 'a', repeat: 2, promptFile: task }, deps)
  assert.deepEqual([measured.ok, measured.variants[0].completed, seen.map((entry) => entry[4])], [true, 2, ['default', 'backup', 'backup']])
  assert.equal(await git(scaffolded.variants[0].path, 'status', '--porcelain'), '')
  // The last account goes during the bench: the samples stay, the rest fail without a session.
  seen.length = 0
  const twice = async (input) => { if (seen.length === 1) out.add('backup'); return deps.execute(input) }
  const cut = await abBench({ targetRoot: root, slug: 'later', variant: 'a', repeat: 3, promptFile: task, command: 'node -e 1' }, { ...deps, execute: twice })
  assert.deepEqual([cut.ok, cut.variants[0].completed, cut.variants[0].passed, seen.length], [false, 1, 1, 2])
  assert.deepEqual(cut.variants[0].samples.map((entry) => /사용량 한도/.test(entry.error ?? '')), [false, true, true])
  assert.deepEqual(await limits(), ['claude/backup', 'claude/default'])
  assert.equal(await git(scaffolded.variants[0].path, 'status', '--porcelain'), '')
})

// The account of every session is chosen again right before it starts, by the rules that chose the combination (ARCH-52).
// Each case leaves the first account the choice of an order that misses the rule.
const HOUR = 3600000, window = (hours, percent, left) => ({ spanMs: hours * HOUR, percent, resetAt: new Date(Date.now() + left * HOUR).toISOString() })
for (const [name, slug, port, setting, first, second] of [
  // Both are past the switch share.
  ['a full five-hour window', 'five', 5241, null, [window(5, 95, 3), window(168, 20, 72)], [window(5, 10, 3), window(168, 91, 12)]],
  ['a pace under the default minimum', 'slow', 5251, null, [window(168, 80, 120)], [window(168, 40, 72)]],
  // 22% and 30% a day: the room of both is the same without the setting.
  ['a pace under agents-min-pace', 'least', 5261, 25, [window(168, 34, 72)], [window(168, 10, 72)]],
]) test(`${name} keeps an account out of the first session and of every later one`, async (t) => {
  const { root, prompt, seen, deps } = await compared(t, slug, { agents: 'claude', accounts: ['default', 'backup'] })
  if (setting) {
    const file = path.join(root, 'spec/SETTINGS.md')
    await writeFile(file, `${await readFile(file, 'utf8')}- agents-min-pace: ${setting}\n`)
    await git(root, 'commit', '-qam', 'minimum pace')
  }
  const at = new Date().toISOString(), figure = (account, windows) => ({ tool: 'claude', account, percent: Math.max(...windows.map((entry) => entry.percent)), resetAt: windows.at(-1).resetAt, windows, at })
  assert.equal((await recordUsages(runtimeRoot(await inspectWorkspace({ targetRoot: root })), [figure('default', first), figure('backup', second)])).length, 2)
  await abStart({ targetRoot: root, slug, variants: 2, basePort: port })
  const run = (variant, extra) => abRun({ targetRoot: root, slug, variant, ...extra }, deps)
  await run('a', { promptFile: await prompt('a') })
  await run('b', { promptFile: await prompt('b') })
  await run('a', { followUpFile: await prompt('more', 'More.') })
  await abBench({ targetRoot: root, slug, variant: 'a', repeat: 1, promptFile: await prompt('task') }, deps)
  assert.deepEqual(seen.map((entry) => [entry[0], entry[4]]), [['variant', 'backup'], ['variant', 'backup'], ['variant', 'backup'], ['bench', 'backup']])
})

test('a tool the person names starts past its limit once and stops when the session reaches it', async (t) => {
  const { root, prompt, seen, out, limit, deps } = await limited(t, 'named', { accounts: ['default'] })
  await abStart({ targetRoot: root, slug: 'named', variants: 2, basePort: 5161 })
  await limit('claude')
  out.add('default')
  await assert.rejects(abRun({ targetRoot: root, slug: 'named', variant: 'a', provider: 'claude', promptFile: await prompt('a') }, deps), /조합 claude\/sonnet@high.*사용량 한도 — claude /)
  assert.equal(seen.length, 1)
})

test('bench and --all with a named tool or model start no session after its accounts reached their limit', async (t) => {
  const { root, temporary, prompt, seen, out, limit, deps } = await limited(t, 'pinned', { reset: false })
  const started = await abStart({ targetRoot: root, slug: 'pinned', variants: 2, basePort: 5171, mode: 'tokens' })
  const limitsFile = path.join(root, '.git/gusta/v1/limits.json')
  const guesses = async () => JSON.parse(await readFile(limitsFile, 'utf8')).entries.map((entry) => entry.guessMs / 60000)
  const task = await prompt('task')
  const bench = (extra, injected = deps) => abBench({ targetRoot: root, slug: 'pinned', variant: 'a', repeat: 3, promptFile: task, ...extra }, injected)
  for (const name of ['default', 'backup']) out.add(name)
  // b waits for a's file. a used both accounts up, so b stops without a session.
  const promptDir = path.join(temporary, 'pinned'); await mkdir(promptDir)
  for (const name of ['a', 'b']) await writeFile(path.join(promptDir, `${name}.md`), `Make it ${name}.`)
  const all = await abRun({ targetRoot: root, slug: 'pinned', all: true, promptDir, share: ['a:b:shared.js'], provider: 'claude' }, deps)
  assert.deepEqual([all.ok, seen.map((entry) => entry[4])], [false, ['default', 'backup']])
  assert.deepEqual(await guesses(), [30, 30])
  for (const pin of [{ provider: 'claude' }, { model: 'sonnet' }]) {
    await rm(limitsFile, { force: true })
    seen.length = 0
    const measured = await bench(pin)
    assert.deepEqual([measured.ok, seen.map((entry) => entry[4])], [false, ['default', 'backup']])
    assert.deepEqual(measured.variants[0].samples.map((entry) => /사용량 한도/.test(entry.error)), [true, true, true])
    // One hit per account: no later round doubled the guessed block.
    assert.deepEqual(await guesses(), [30, 30])
  }
  // A recorded limit no session of the command has met yet stops none of its runs.
  out.clear()
  await rm(limitsFile)
  for (const account of ['default', 'backup']) await limit('claude', { account })
  seen.length = 0
  const past = await bench({ provider: 'claude' })
  assert.deepEqual([past.ok, past.variants[0].completed, seen.length], [true, 3, 3])
  // Met in the second round: the third starts nothing.
  seen.length = 0
  const cut = await bench({ provider: 'claude' }, { ...deps, execute: async (input) => { if (seen.length === 1) for (const name of ['default', 'backup']) out.add(name); return deps.execute(input) } })
  assert.deepEqual([cut.variants[0].completed, seen.length], [1, 2])
  assert.equal(await git(started.variants[0].path, 'status', '--porcelain'), '')
})

test('an account used up earlier in the same command is taken again after its reset', async (t) => {
  const { root, prompt, seen, out, deps } = await limited(t, 'again')
  await abStart({ targetRoot: root, slug: 'again', variants: 2, basePort: 5181 })
  await abRun({ targetRoot: root, slug: 'again', variant: 'a', promptFile: await prompt('first') }, deps)
  seen.length = 0
  const clock = Date.now
  t.after(() => { Date.now = clock })
  out.add('default')
  // The session on the second account outlasts the first one's reset, an hour away.
  const execute = async (input) => {
    if (input.job.account === 'backup') { out.clear(); Date.now = () => clock() + 2 * 3600000 }
    return deps.execute(input)
  }
  const measured = await abBench({ targetRoot: root, slug: 'again', variant: 'a', repeat: 2, provider: 'claude', promptFile: await prompt('task') }, { ...deps, execute })
  assert.deepEqual([measured.ok, seen.map((entry) => entry[4])], [true, ['default', 'backup', 'default']])
})

test('a design comparison dispatches separate roles and only finishes the chosen revision before keep', async t => {
  const { root, temporary, probes, deps, prompt, seen } = await compared(t, 'design')
  probes.codex.models.push({ model: 'gpt-6.3-astra', efforts: ['high'] })
  const options = { targetRoot: root, slug: 'design' }
  await abStart({ ...options, design: 'polish,concept' }, deps)
  await Promise.all(['a', 'b'].map(name => prompt(name)))
  const { variants: [a, b] } = await abRun({ ...options, all: true, promptDir: temporary }, deps)
  assert.deepEqual([a.model, b.model], ['gpt-6.3-astra', 'opus'])
  const pick = { ...options, variant: 'b' }
  await assert.rejects(abFinish({ ...pick, selected: a.commit }, deps), /커밋/)
  const result = await abFinish({ ...pick, selected: b.commit }, deps)
  assert.equal(result.needsApproval, true)
  assert.equal(seen.length, 3)
  assert.equal(seen.at(-1)[2], 'gpt-6.3-astra')
  await assert.rejects(abKeep({ ...pick, approved: b.commit }), /재승인/)
  assert.equal((await abKeep({ ...pick, approved: result.commit })).kept, 'b')
})

test('design finish routes to Astra independently of the pinned draft combination', async t => {
  const { root, probes, deps, prompt, record, seen } = await compared(t, 'pinned-design')
  const options = { targetRoot: root, slug: 'pinned-design' }
  await abStart({ ...options, design: 'polish,concept' }, deps)
  const pick = { ...options, variant: 'a' }
  const draft = await abRun({ ...pick, promptFile: await prompt('a'), provider: 'claude' }, deps)
  const { route } = await record()
  assert.equal(draft.provider, 'claude')
  assert.equal(route.explicit, true)
  probes.codex.models.push({ model: 'gpt-6.3-astra', efforts: ['high'] })
  const result = await abFinish({ ...pick, selected: draft.commit }, deps)
  assert.deepEqual(seen.map(entry => entry.slice(1, 3)), [['claude', draft.model], ['codex', 'gpt-6.3-astra']])
  assert.equal(result.needsApproval, true)
  assert.deepEqual((await record()).route, route)
})

test('design finish preserves the selected commit when Astra stops at its usage limit', async t => {
  const { root, probes, deps, prompt } = await compared(t, 'limited-design')
  probes.codex.models.push({ model: 'gpt-6.3-astra', efforts: ['high'] })
  const options = { targetRoot: root, slug: 'limited-design' }
  const started = await abStart({ ...options, design: 'polish,concept' }, deps)
  const pick = { ...options, variant: 'b' }, cwd = started.variants[1].path
  const draft = await abRun({ ...pick, promptFile: await prompt('b') }, deps)
  const original = await readFile(path.join(cwd, 'app.js'), 'utf8')
  const execute = async input => {
    assert.equal(input.model, 'gpt-6.3-astra')
    await writeFile(path.join(cwd, 'app.js'), 'partial edit')
    await writeFile(path.join(cwd, 'asset.txt'), 'partial asset')
    assert.deepEqual((await abPublish(options)).committed, [])
    throw Object.assign(new Error('Usage limit reached.'), {
      failure: { kind: 'usage-limit', resetAt: new Date(Date.now() + 3600000).toISOString() },
    })
  }
  const finishing = { ...pick, selected: draft.commit }
  const result = await abFinish(finishing, { ...deps, execute })
  assert.equal(result.ok, true)
  assert.match(result.design.fallback, /사용량 한도/)
  assert.equal(result.finish.commit, draft.commit)
  assert.equal(result.needsApproval, false)
  assert.equal(await git(cwd, 'rev-parse', 'HEAD'), draft.commit)
  assert.equal(await git(cwd, 'status', '--porcelain'), '')
  assert.equal(await readFile(path.join(cwd, 'app.js'), 'utf8'), original)
  assert.equal(await git(cwd, 'show', 'stash@{0}:app.js'), 'partial edit')
  assert.equal(await git(cwd, 'show', 'stash@{0}^3:asset.txt'), 'partial asset')
  const retry = await abFinish(finishing, { ...deps, execute: () => assert.fail('Astra is still at its limit') })
  assert.equal(retry.commit, draft.commit)
  assert.ok(retry.design.fallback)
  assert.equal((await abKeep(pick)).commit, draft.commit)
})

test('design finish accepts the latest published edit and rejects the previous draft SHA', async t => {
  const { root, temporary, probes, deps, prompt } = await compared(t, 'published-design')
  probes.codex.models.push({ model: 'gpt-6.3-astra', efforts: ['high'] })
  const remote = path.join(temporary, 'remote.git')
  await execFile('git', ['init', '-q', '--bare', remote])
  await git(root, 'remote', 'add', 'origin', remote)
  const options = { targetRoot: root, slug: 'published-design' }
  const started = await abStart({ ...options, design: 'polish,concept' }, deps)
  const pick = { ...options, variant: 'b' }, cwd = started.variants[1].path
  const draft = await abRun({ ...pick, promptFile: await prompt('b') }, deps)
  await writeFile(path.join(cwd, 'placement.txt'), 'updated placement')
  const published = await abPublish(options)
  assert.equal(published.ok, true)
  assert.deepEqual(published.committed, ['b'])
  const latest = await git(remote, 'rev-parse', 'refs/heads/ab/published-design/b')
  assert.notEqual(latest, draft.commit)
  assert.equal((await abStatus(options)).variants[1].commit, latest)
  await assert.rejects(abFinish({ ...pick, selected: draft.commit }, deps), /커밋/)
  const result = await abFinish({ ...pick, selected: latest }, {
    ...deps,
    execute: async input => {
      assert.equal(await git(input.job.workspace, 'rev-parse', 'HEAD'), latest)
      return deps.execute(input)
    },
  })
  assert.equal(result.finish.selected, latest)
  assert.equal(result.needsApproval, true)
  assert.equal(await git(cwd, 'show', 'HEAD:placement.txt'), 'updated placement')
})
