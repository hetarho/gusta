import test from 'node:test'
import { vibeLoop } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, execute, configure, archiveTask, runEnd } from './helpers/vibe-fixture.mjs'
import { executeVibeUnit } from '../src/vibe-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { limitStore } from '../src/provider-limits.mjs'
import { runLabel } from '../src/agent-route.mjs'
import { said } from './helpers/inbox.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const passed = async () => ({ ok: true, checks: [] })
const CLAUDE = { installed: true, loggedIn: true, models: ['haiku', 'sonnet', 'opus', 'fable'].map((model) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: null })) }
const CODEX = { installed: true, loggedIn: true, models: ['luna-mini', 'terra', 'sol', 'astra'].map((model, priority) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh'], context: 272000, priority })) }
const catalog = (agents) => () => buildCatalog({ claude: CLAUDE, codex: CODEX }, agents)

const BY_DIFFICULTY = '- agents-models: claude:difficulty,codex:difficulty\n'
// The planned run: of each task and SETTINGS agents (by difficulty), committed like a planning slice.
async function plan(root, runs, agents) {
  for (const [id, run] of Object.entries(runs)) {
    const file = path.join(root, `spec/tasks/${id}.example.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace('touches:src/', `touches:src/ | run:${run}`))
  }
  if (agents) await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: ${agents}\n${BY_DIFFICULTY}`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'plan runs')
}
const complete = (root, seen) => async (_options, job) => {
  seen.push({ task: job.brief.taskId, route: job.route })
  await archiveTask(root, job.brief.taskId)
  await writeFile(path.join(root, `${job.brief.taskId}.js`), `// ${job.brief.taskId}\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `${job.brief.taskId} done`)
  return { exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'completed', pushed: false, next: 'implementation' } }
}

test('agents가 미정(?)이거나 줄이 없으면 loop는 기본 정책으로 배정하고 dry-run routing이 출처를 보인다', async (t) => {
  for (const settings of [null, '# SETTINGS\n- agents: ?\n']) {
    const { root } = await fixture(t)
    await plan(root, { T001: 'claude/sonnet@high', T002: 'codex/sol@high' })
    if (settings) { await writeFile(path.join(root, 'spec/SETTINGS.md'), settings); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'unset') }
    const deps = { catalog: catalog(['claude', 'codex']), execute: () => assert.fail('no unit'), preflight: () => assert.fail('no preflight') }
    const dry = await vibeLoop({ targetRoot: root, tag: 'route1', dryRun: true }, deps)
    assert.deepEqual([dry.reason, dry.agents], [undefined, ['claude', 'codex', 'agy']])
    assert.deepEqual(dry.routing.map(({ task, run, source, policy, warning }) => [task, run, source, policy, warning]), [
      ['T001', 'claude/sonnet@high', 'task', 'default', undefined], ['T002', 'claude/opus@high', 'score', 'default', undefined], ['T003', 'claude/opus@medium', 'default', 'default', undefined],
    ])
    // A named tool takes a run: on it as written, and a unit without one gets the model and the effort of its difficulty.
    const pinned = async (options, injected) => (await vibeLoop({ targetRoot: root, tag: 'route1', provider: 'claude', dryRun: true, ...options }, { ...deps, ...injected })).routing.map(({ task, run, source }) => [task, run, source])
    const unread = { catalog: () => assert.fail('no catalog') }
    assert.deepEqual(await pinned({}), [['T001', 'claude/sonnet@high', 'explicit'], ['T002', 'claude', 'explicit'], ['T003', 'claude/opus@medium', 'explicit']])
    assert.deepEqual(await pinned({ tasks: 'T003', model: 'haiku', effort: 'low' }, unread), [['T003', 'claude/haiku@low', 'explicit']])
    // The named tool runs even when the catalog says it cannot.
    assert.deepEqual(await pinned({ tasks: 'T003' }, { catalog: () => buildCatalog({ claude: { ...CLAUDE, loggedIn: false }, codex: CODEX }, ['claude', 'codex']) }), [['T003', 'claude', 'explicit']])
    // At claude:own only a run: on the tool gives it a model, with no catalog read.
    await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:own\n')
    assert.deepEqual(await pinned({}, unread), [['T001', 'claude/sonnet@high', 'explicit'], ['T002', 'claude', 'explicit'], ['T003', 'claude', 'explicit']])
    // By difficulty: the run: of the task, else a loop unit's start.
    await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n${BY_DIFFICULTY}`)
    assert.deepEqual((await vibeLoop({ targetRoot: root, tag: 'route1', dryRun: true }, deps)).routing.map(({ run, source }) => [run, source]), [['claude/sonnet@high', 'task'], ['claude/opus@high', 'score'], ['claude/opus@medium', 'default']])
    assert.deepEqual(await pinned({ tasks: 'T001 T003' }), [['T001', 'claude/sonnet@high', 'explicit'], ['T003', 'claude/opus@medium', 'explicit']])
    // The named tool still runs when the catalog calls it signed out.
    assert.deepEqual(await pinned({ tasks: 'T001 T003' }, { catalog: () => buildCatalog({ claude: { ...CLAUDE, loggedIn: false }, codex: CODEX }, ['claude', 'codex']) }), [['T001', 'claude/sonnet@high', 'explicit'], ['T003', 'claude', 'explicit']])
    await assert.rejects(vibeLoop({ targetRoot: root, tag: 'route1', model: 'opus', dryRun: true }, deps), /--model은 --provider와 함께/)
    await assert.rejects(vibeLoop({ targetRoot: root, tag: 'route1', provider: 'claude', effort: 'huge', dryRun: true }, deps), /--effort/)
  }
})

test('loop의 --effort는 단위와 리뷰어에, --reviewer-effort는 리뷰어에만, 둘 다 없으면 agents-efforts의 역할 값이 간다', async (t) => {
  const run = async (tag, options, settings = '') => {
    const { root } = await fixture(t, 1)
    await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: claude,codex\n${BY_DIFFICULTY}${settings}`)
    await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'settings')
    const seen = [], unit = complete(root, [])
    const execute = async (given, job) => {
      seen.push([job.role, job.route.effort, job.route.source])
      return job.role === 'reviewer' ? { exitCode: 0, result: { verdict: 'approved', summary: 'fine', findings: [] } } : unit(given, job)
    }
    const result = await vibeLoop({ targetRoot: root, tag, maxUnits: 1, review: 'all', ...options }, { catalog: catalog(['claude', 'codex']), preflight: passed, execute })
    assert.equal(result.ok, true, result.error)
    return seen
  }
  assert.deepEqual(await run('eff1', { effort: 'low' }), [['unit', 'low', 'explicit'], ['reviewer', 'low', 'explicit']])
  assert.deepEqual(await run('eff2', { effort: 'low', reviewerEffort: 'xhigh' }, '- agents-efforts: worker:medium,reviewer:medium\n'), [['unit', 'low', 'explicit'], ['reviewer', 'xhigh', 'explicit']])
  assert.deepEqual((await run('eff3', { reviewerEffort: 'low' })).map(([role, effort]) => [role, effort]), [['unit', 'medium'], ['reviewer', 'low']])
  assert.deepEqual((await run('eff4', {}, '- agents-efforts: worker:medium,reviewer:low\n')).map(([role, effort]) => [role, effort]), [['unit', 'medium'], ['reviewer', 'low']])
  const { root } = await fixture(t, 1), started = []
  const deps = { catalog: catalog(['claude']), preflight: passed, execute: async () => { started.push(1); return { exitCode: 1 } } }
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'eff5', review: 'all', reviewerEffort: 'huge' }, deps), /--reviewer-effort/)
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'eff5', reviewerEffort: 'low' }, deps), /--review와 함께/)
  assert.equal(started.length, 0)
})

test('--provider만 준 loop는 run: 없는 태스크의 단위와 그 리뷰어에 모델과 에포트를 넘기고, 리뷰어는 run:이 있어도 그 에포트를 따르지 않는다', async (t) => {
  const ran = async (agents, runs) => {
    const { root } = await fixture(t, 1)
    await plan(root, runs, agents)
    const seen = [], unit = complete(root, [])
    const execute = async (options, job) => {
      const { parts, ...route } = job.route
      seen.push([job.role, route, Boolean(parts)])
      return job.role === 'reviewer' ? { exitCode: 0, result: { verdict: 'approved', summary: 'fine', findings: [] } } : unit(options, job)
    }
    const result = await vibeLoop({ targetRoot: root, tag: 'route8', maxUnits: 1, provider: 'claude', review: 'all', reviewerProvider: 'codex' }, { catalog: catalog(['claude', 'codex']), preflight: passed, execute })
    assert.equal(result.ok, true, result.error)
    return seen
  }
  const [open, planned] = await Promise.all([ran('claude,codex', {}), ran('?', { T001: 'claude/sonnet@low' })])
  assert.deepEqual(open, [
    ['unit', { tool: 'claude', model: 'opus', effort: 'medium', source: 'explicit', recommended: null, kind: 'code' }, true],
    ['reviewer', { tool: 'codex', model: 'sol', effort: 'high', source: 'explicit', recommended: null, kind: 'review' }, true],
  ])
  assert.deepEqual(planned, [
    ['unit', { tool: 'claude', model: 'sonnet', effort: 'low', source: 'explicit', recommended: 'claude/sonnet@low', kind: 'code' }, false],
    ['reviewer', { tool: 'codex', model: 'terra', effort: 'high', source: 'explicit', recommended: 'claude/sonnet@low', kind: 'review' }, true],
  ])
})

test('해석이 없는 정책 문장은 loop를 멈추지 않고 기본 정책으로 배정하며 경고를 보인다', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, {}, 'Use codex for everything.')
  const dry = await vibeLoop({ targetRoot: root, tag: 'route7', dryRun: true }, { catalog: catalog(['claude', 'codex']) })
  assert.deepEqual([dry.routing[0].policy, dry.routing[0].run], ['stale', 'claude/opus@medium'])
  assert.match(dry.routing[0].warning, /agents policy --set/)
})

test('loop는 단위마다 그 태스크의 run:을 agents 안에서 배정해 실행기에 넘기고 dispatch·이벤트·보고서에 남긴다', async (t) => {
  const { root } = await fixture(t)
  // T002 asks for an effort Codex lacks (terra@max = 8): the nearest allowed score runs instead.
  await plan(root, { T001: 'codex/sol@high', T002: 'codex/terra@max' }, 'claude,codex')
  const seen = []
  const deps = { catalog: catalog(['claude', 'codex']), preflight: passed, execute: complete(root, seen) }
  const dry = await vibeLoop({ targetRoot: root, tag: 'route2', dryRun: true }, { ...deps, execute: () => assert.fail('no unit') })
  assert.deepEqual([dry.provider, dry.agents, dry.modelRequests], ['route', ['claude', 'codex'], 0])
  assert.deepEqual(dry.routing.map(({ task, recommended, run, source }) => [task, recommended, run, source]), [
    ['T001', 'codex/sol@high', 'claude/opus@high', 'score'],
    ['T002', 'codex/terra@max', 'claude/sonnet@max', 'nearest'],
    // No run: the first allowed tool at a loop unit's start.
    ['T003', null, 'claude/opus@medium', 'default'],
  ])
  assert.equal(dry.routing[1].skipped[0].reason, 'effort-unsupported')
  const result = await vibeLoop({ targetRoot: root, tag: 'route2', maxUnits: 3 }, deps)
  assert.equal(result.ok, true, result.error)
  const routes = Object.fromEntries(seen.map(({ task, route }) => [task, route]))
  // Each record carries the parts of its own score.
  assert.ok(Object.values(routes).every(({ parts }) => parts.performance === 1 && parts.preference === 1))
  assert.deepEqual(Object.fromEntries(Object.entries(routes).map(([task, { parts, ...route }]) => [task, route])), {
    T001: { tool: 'claude', model: 'opus', effort: 'high', source: 'score', recommended: 'codex/sol@high', kind: 'code' },
    T002: { tool: 'claude', model: 'sonnet', effort: 'max', source: 'nearest', recommended: 'codex/terra@max', kind: 'code' },
    T003: { tool: 'claude', model: 'opus', effort: 'medium', source: 'default', recommended: null, kind: 'code' },
  })
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(Object.fromEntries(manifest.dispatches.map((entry) => [entry.task, entry.route])), routes)
  const events = (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((event) => event.type === 'unit-route')
  assert.deepEqual(Object.fromEntries(events.map((event) => [event.task, event.route])), routes)
  assert.deepEqual(manifest.dispatches.map(({ outcome }) => outcome), ['completed', 'completed', 'completed'])
})

test('agents의 도구를 하나도 쓸 수 없으면 loop는 preflight 전에 이유와 함께 멈춘다', async (t) => {
  const { root } = await fixture(t)
  await plan(root, {}, 'codex')
  const offline = () => buildCatalog({ claude: CLAUDE, codex: { ...CODEX, loggedIn: false } }, ['codex'])
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'route3' }, { catalog: offline, preflight: () => assert.fail('no preflight') }), (error) => /실행할 수 있는 것이 없습니다/.test(error.message) && error.details.includes('codex: not-logged-in'))
})

test('내장 어댑터 단위는 route의 도구·모델·에포트로 실행된다 (Claude: --effort와 env, ultra→max)', async (t) => {
  const { root, temporary, initial } = await fixture(t)
  const bin = path.join(temporary, 'bin'); await mkdir(bin)
  const record = path.join(temporary, 'claude-call.json')
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}\nconst a=process.argv.slice(2);if(a.includes('--help'))console.log('--print');else{process.stdin.resume();process.stdin.on('end',()=>{require('node:fs').writeFileSync(${JSON.stringify(record)},JSON.stringify({args:a,effort:process.env.CLAUDE_CODE_EFFORT_LEVEL??null}));console.log(JSON.stringify({type:'result',is_error:false,structured_output:{kind:'none',id:'',outcome:'no_work',pushed:false,next:'stop'}}))})}`, { mode: 0o755 })
  const directory = path.join(temporary, 'logs'); await mkdir(directory)
  // The user's shell exported a different level: the routed one still wins.
  const r = await executeVibeUnit({ tag: 'route4', env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_CODE_EFFORT_LEVEL: 'low' } },
    { workspace: root, role: 'unit', diffBase: initial, route: { tool: 'claude', model: 'opus', effort: 'ultra', source: 'task', recommended: 'claude/opus@ultra' } }, directory, { stopFile: path.join(directory, 'STOP'), deadline: Date.now() + 60000, timeoutMs: 60000 })
  assert.equal(r.result?.outcome, 'no_work', r.error)
  const call = JSON.parse(await readFile(record, 'utf8'))
  const flag = (key) => call.args[call.args.indexOf(key) + 1]
  assert.deepEqual([flag('--model'), flag('--effort'), call.effort], ['opus', 'max', 'max'])
})

// A unit that did the work and handed the rest on (continue, its changes kept as the snapshot) is not stuck.
test('a continue that leaves its work uncommitted keeps the task route for the next unit', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, { T001: 'codex/terra@high' }, 'codex,claude')
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'route6', maxUnits: 3 }, { catalog: catalog(['claude', 'codex']), preflight: passed,
    execute: async (options, job) => {
      seen.push(job.route)
      if (seen.length === 2) return complete(root, [])(options, job)
      await writeFile(path.join(root, 'feature.txt'), 'implemented and checked\n')
      return { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'continue', pushed: false, next: 'check acceptance, fill result, vibe task done, commit', blocker: { dependency: '', resume: '' } } }
    },
  })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map((route) => `${route.tool}/${route.model}@${route.effort}`), ['codex/terra@high', 'codex/terra@high'])
})

// The same route kept failing one task with nothing to show while another tool could have run it.
test('a task left unfinished with no commit or newly checked acceptance runs its next unit on another tool or a higher tier, recorded as decided', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, { T001: 'codex/terra@high' }, 'codex,claude')
  const seen = []
  // Each stalled unit leaves only an uncommitted note (kept as its snapshot), as in the field.
  const blocked = { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'blocked', pushed: false, next: 'wait', blocker: { dependency: 'an independent reviewer', resume: 'a review exists' } } }
  const result = await vibeLoop({ targetRoot: root, tag: 'route5', maxUnits: 4 }, { catalog: catalog(['claude', 'codex']), preflight: passed,
    execute: async (options, job) => {
      seen.push(job.route)
      if (seen.length === 3) return complete(root, [])(options, job)
      await writeFile(path.join(root, 'notes.txt'), `attempt ${seen.length}\n`)
      return blocked
    },
  })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map((route) => `${route.tool}/${route.model}@${route.effort} ${route.source}`), ['codex/terra@high task', 'claude/sonnet@high escalated', 'codex/terra@xhigh escalated'])
  const events = (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((event) => event.type === 'route-escalated')
  assert.deepEqual(events.map(({ from, to }) => [from, to]), [['codex/terra@high', 'claude/sonnet@high'], ['codex/terra@high, claude/sonnet@high', 'codex/terra@xhigh']])
  const { summary } = await runEnd(result)
  assert.equal(summary.inbox.decided, 2)
  assert.match(summary.judgment.items[0].text, /^T001 배정을 codex\/terra@high에서 claude\/sonnet@high\(으\)로 바꿨다: /)
  // A person's --provider pin is never moved.
  const pinned = (await import('../src/agent-route.mjs')).routeAgent({ recommended: 'codex/terra@high', recovery: true, agents: ['claude', 'codex'], catalog: catalog(['claude', 'codex'])(), explicit: { tool: 'codex' }, avoid: [{ tool: 'codex', model: 'terra', effort: 'high' }] })
  assert.deepEqual([pinned.chosen.tool, pinned.source], ['codex', 'explicit'])
})

test('named account routes reach the unit receipt and the run record', async t => {
  const { root } = await fixture(t, 1)
  await plan(root, {}, 'claude')
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'route8', maxUnits: 1 }, {
    catalog: () => buildCatalog({ claude: { ...CLAUDE, loggedIn: false,
      accounts: [{ label: 'default', loggedIn: false }, { label: 'backup', loggedIn: true }] } }, ['claude']),
    preflight: passed, execute: complete(root, seen),
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(seen[0].route.account, 'backup')
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.equal(manifest.dispatches[0].route.account, 'backup')
})

test('each unit takes the account with the highest pace of the limits it reads now, not of the catalog the loop reuses', async t => {
  const { root } = await fixture(t, 2)
  await plan(root, {}, 'claude')
  const day = 86400000, now = Date.now(), at = new Date(now).toISOString()
  const week = (percent) => ({ percent, resetAt: new Date(now + 2 * day).toISOString(), at, windows: [{ spanMs: 7 * day, percent, resetAt: new Date(now + 2 * day).toISOString() }] })
  // Both accounts stay under the switch: only their order changes after the first unit.
  let usage = { 'claude/first': week(20), 'claude/second': week(40) }, catalogs = 0
  const seen = [], run = complete(root, seen)
  const result = await vibeLoop({ targetRoot: root, tag: 'route9', maxUnits: 2 }, {
    catalog: () => { catalogs += 1; return buildCatalog({ claude: { ...CLAUDE, accounts: [{ label: 'first', loggedIn: true, pace: 40 }, { label: 'second', loggedIn: true, pace: 30 }] } }, ['claude']) },
    readLimits: async () => limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage })),
    preflight: passed,
    execute: async (options, job) => { usage = { 'claude/first': week(70), 'claude/second': week(40) }; return run(options, job) },
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(catalogs, 1, 'the catalog is read once')
  assert.deepEqual(seen.map(({ route }) => route.account), ['first', 'second'])
})

// --prefer: what the coordinator would like the units to run on, for the whole run.
const reviewed = (root, seen) => {
  const unit = complete(root, seen)
  return async (options, job) => {
    if (job.role !== 'reviewer') return unit(options, job)
    seen.push({ task: 'review', route: job.route })
    return { exitCode: 0, result: { verdict: 'approved', summary: 'fine', findings: [] } }
  }
}
const shown = ({ route }) => `${route.tool}/${route.model}@${route.effort} ${route.source}`
const both = catalog(['claude', 'codex'])
const HOUR = 3600000
const atLimit = (tools, now = Date.now()) => async () => limitStore(JSON.stringify({ schemaVersion: 1, usage: {},
  entries: tools.map((tool) => ({ tool, reason: 'usage-limit', since: new Date(now).toISOString(), resetAt: new Date(now + HOUR).toISOString(), source: 'reported' })) }))

test('--prefer routes every unit before its run:, never its reviewer, and dry-run, launch line, receipt and report name it', async (t) => {
  const { root } = await fixture(t, 2)
  await plan(root, { T001: 'claude/opus@low' }, 'claude,codex')
  const seen = [], options = { targetRoot: root, tag: 'pref1', prefer: 'codex/retired@high, codex/terra@low', review: 'all' }
  const deps = { catalog: both, preflight: passed, execute: reviewed(root, seen) }
  const asked = [{ tool: 'codex', model: 'retired', effort: 'high' }, { tool: 'codex', model: 'terra', effort: 'low' }]
  const preference = { asked, passed: [{ option: asked[0], reason: 'model-unavailable' }] }
  const dry = await vibeLoop({ ...options, dryRun: true }, { ...deps, execute: () => assert.fail('no unit') })
  assert.equal(dry.prefer, options.prefer)
  assert.deepEqual(dry.routing.map(({ task, recommended, run, source, preference: named }) => [task, recommended, run, source, named]), [
    ['T001', 'claude/opus@low', 'codex/terra@low', 'preference', preference], ['T002', null, 'codex/terra@low', 'preference', preference]])
  assert.ok(dry.launch.command.endsWith(" --prefer 'codex/retired@high,codex/terra@low'"), dry.launch.command)
  const result = await vibeLoop({ ...options, maxUnits: 2 }, deps)
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.filter(({ task }) => task !== 'review').map((entry) => [entry.task, shown(entry)]), [['T001', 'codex/terra@low preference'], ['T002', 'codex/terra@low preference']])
  // A reviewer: the class of its worker at its own effort, on the other tool.
  const reviews = seen.filter(({ task }) => task === 'review').map(({ route }) => [route.tool, route.model, route.effort, route.preference])
  assert.deepEqual(reviews, [['claude', 'sonnet', 'high', undefined], ['claude', 'sonnet', 'high', undefined]])
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual([manifest.prefer, ...manifest.dispatches.map(({ route }) => route.preference)], [options.prefer, preference, preference])
  assert.equal(manifest.dispatches[0].route.recommended, 'claude/opus@low')
})

test('--prefer: at the limit of the preferred tool a unit starts on the next one at once, and with every tool at its limit the run waits as without it', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, {}, 'claude,codex')
  let now = Date.now()
  const started = now, slept = [], seen = []
  const base = { catalog: both, preflight: passed, checkpoint: async () => ({}), now: () => now }
  const dry = await vibeLoop({ targetRoot: root, tag: 'pref2', prefer: 'codex/sol@high', dryRun: true }, { ...base, readLimits: atLimit(['codex'], started) })
  assert.deepEqual([dry.routing[0].run, dry.routing[0].preference.passed.map(({ reason }) => reason)], ['claude/opus@medium', ['usage-limit']])
  const next = await fixture(t, 1)
  await plan(next.root, {}, 'claude,codex')
  const moved = await vibeLoop({ targetRoot: next.root, tag: 'pref3', prefer: 'codex/sol@high', maxUnits: 1 }, { ...base, readLimits: atLimit(['codex'], started), sleep: () => assert.fail('no wait'), execute: complete(next.root, seen) })
  assert.equal(moved.ok, true, moved.error)
  assert.deepEqual([shown(seen[0]), seen[0].route.preference.passed[0].reason], ['claude/opus@medium default', 'usage-limit'])
  // Both tools at a limit: no unit before the reset, then the preferred one.
  const waited = await vibeLoop({ targetRoot: root, tag: 'pref2', prefer: 'codex/sol@high', maxUnits: 1 }, { ...base, readLimits: atLimit(['claude', 'codex'], started), execute: complete(root, seen),
    sleep: async (ms) => { assert.equal(seen.length, 1); slept.push(ms); now += ms } })
  assert.equal(waited.ok, true, waited.error)
  assert.ok(slept.length && now >= started + HOUR)
  assert.equal(shown(seen[1]), 'codex/sol@high preference')
})

test('--prefer: the preview of a request that is not planned yet shows the planning unit, as the run then starts it', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await plan(root, {}, 'claude,codex')
  const requestFile = path.join(temporary, 'request.md'), now = Date.now(), seen = []
  await writeFile(requestFile, 'Plan a greeting.\n')
  const options = { targetRoot: root, tag: 'pref7', requestFile, prefer: 'codex/terra@low' }
  const base = { catalog: both, preflight: passed }
  const rows = async (deps) => (await vibeLoop({ ...options, dryRun: true }, { ...base, ...deps })).routing.map(({ task, run, source, preference }) => [task, run, source, preference.passed.map(({ reason }) => reason)])
  // The task that waits in STATE is outside the request.
  assert.deepEqual(await rows({}), [['request', 'codex/terra@low', 'preference', []]])
  const limited = { readLimits: atLimit(['codex'], now) }
  assert.deepEqual(await rows(limited), [['request', 'claude/opus@medium', 'default', ['usage-limit']]])
  await vibeLoop({ ...options, maxUnits: 1 }, { ...base, ...limited, execute: async (given, job) => {
    seen.push([job.recovery.reason, shown(job), job.route.preference.passed[0].reason])
    return { exitCode: 0, result: { kind: 'planning', id: '-', outcome: 'parked', pushed: false, next: '' } }
  } })
  assert.deepEqual(seen, [['request', 'claude/opus@medium default', 'usage-limit']])
})

test('--prefer: the preview routes the next unit of a blocked task, and of one a run left unfinished, as the recovery that then starts', async (t) => {
  const { root } = await fixture(t, 2)
  await plan(root, { T001: 'claude/fable@max', T002: 'claude/fable@max' }, '?')
  // Past the switch of the default policy the preferred tool yields to another one, unless that one is below what a recovery may run on.
  const at = new Date().toISOString(), usage = { claude: { percent: 95, at }, codex: { percent: 20, at } }
  const options = { targetRoot: root, tag: 'pref8', prefer: 'claude/fable@max' }, seen = []
  const deps = { catalog: both, preflight: passed, readLimits: async () => limitStore(JSON.stringify({ schemaVersion: 1, entries: [], usage })) }
  const rows = async () => (await vibeLoop({ ...options, dryRun: true }, deps)).routing.map(({ task, run }) => [task, run])
  const execute = async (given, job) => {
    seen.push([job.recovery?.reason, job.brief.taskId, runLabel(job.route)])
    await writeFile(path.join(root, `part-${seen.length}.js`), '// a part\n')
    await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `a part of ${job.brief.taskId}`)
    return { exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'continue', pushed: false, next: 'the rest' } }
  }
  const over = 'codex/astra@xhigh', kept = 'claude/fable@max'
  assert.deepEqual(await rows(), [['T001', over], ['T002', over]])
  await vibeLoop({ ...options, maxUnits: 1 }, { ...deps, execute })
  assert.deepEqual(await rows(), [['T001', kept], ['T002', over]])
  await vibeLoop({ ...options, maxUnits: 1 }, { ...deps, execute })
  assert.deepEqual(seen, [[undefined, 'T001', over], ['interrupted', 'T001', kept]])
  const state = path.join(root, 'spec/STATE.md'), task = path.join(root, 'spec/tasks/T002.example.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace(/^(\| T002 .*\| )todo( \|)/m, '$1blocked@261020$2'))
  await writeFile(task, (await readFile(task, 'utf8')).replace('st:todo', 'st:blocked@261020'))
  assert.deepEqual((await rows())[1], ['T002', kept])
})

test('--prefer: a stalled task goes to the next preference, recorded as decided', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, {}, 'claude,codex')
  const seen = [], unit = complete(root, seen)
  const result = await vibeLoop({ targetRoot: root, tag: 'pref4', prefer: 'codex/terra@high,claude/opus@high', maxUnits: 2 }, { catalog: both, preflight: passed, execute: async (options, job) => {
    if (seen.length) return unit(options, job)
    seen.push({ route: job.route })
    return { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'blocked', pushed: false, next: 'wait', blocker: { dependency: 'a reviewer', resume: 'a review exists' } } }
  } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map(shown), ['codex/terra@high preference', 'claude/opus@high preference'])
  assert.match((await runEnd(result)).summary.judgment.items[0].text, /^T001 배정을 codex\/terra@high에서 claude\/opus@high\(으\)로 바꿨다/)
})

test('--prefer with --provider or --model is refused before a unit, and a command adapter gets the preferred route', async (t) => {
  const { root } = await fixture(t, 1)
  const closed = { catalog: () => assert.fail('no catalog'), preflight: () => assert.fail('no preflight'), execute: () => assert.fail('no unit') }
  for (const pin of [{ provider: 'claude' }, { model: 'opus' }, { provider: 'claude', model: 'opus' }]) await assert.rejects(vibeLoop({ targetRoot: root, tag: 'pref5', prefer: 'codex', ...pin }, closed), /--prefer는 --(provider|model)/)
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'pref5', prefer: 'opus' }, closed), /읽을 수 없습니다/)
  // Under the default policy an adapter reads no catalog. A preference needs it.
  const adapted = async (options) => (await vibeLoop({ targetRoot: root, tag: 'pref5', adapter: 'adapter.json', dryRun: true, ...options }, { ...closed, ...(options.prefer ? { catalog: both } : {}) })).routing[0].run
  assert.deepEqual([await adapted({}), await adapted({ prefer: 'codex/terra@low' })], ['claude', 'codex/terra@low'])
  // A tool by its own word needs none either. One by difficulty does, so that the adapter gets its model.
  const setting = (models) => writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents-models: ${models}\n`)
  await setting('claude:own,codex:own')
  assert.equal(await adapted({}), 'claude')
  await setting('claude:difficulty,codex:own')
  assert.equal((await vibeLoop({ targetRoot: root, tag: 'pref5', adapter: 'adapter.json', dryRun: true }, { ...closed, catalog: both })).routing[0].run, 'claude/opus@medium')
})

test('--prefer stays with a detached run and with the line that starts a stopped run again', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await plan(root, {}, 'claude,codex')
  // Stands in for the detached host: it keeps the config it was handed and ends.
  const kept = path.join(temporary, 'config.json'), capture = path.join(temporary, 'capture.cjs')
  await writeFile(capture, `require('node:fs').copyFileSync(process.argv[2], ${JSON.stringify(kept)}); process.exit(0)\n`)
  const deps = { catalog: both, preflight: passed }, prefer = 'codex/terra@low'
  await assert.rejects(vibeLoop({ targetRoot: root, tag: 'pref6', prefer, maxUnits: 4, detach: true, env: { ...process.env, NODE_OPTIONS: `--require ${capture}` } }, deps), /before ownership acknowledgement/)
  const { env, ...handed } = JSON.parse(await readFile(kept, 'utf8')), seen = []
  // CI fails at the close: the run ends on a queued repair, and its receipt names the line that takes it.
  const result = await vibeLoop(handed, { ...deps, execute: complete(root, seen), ci: async () => ({ ok: false, outcome: 'failure', jobs: [] }),
    integration: async () => { const head = await git(root, 'rev-parse', 'HEAD'); return { ok: true, verified: true, landed: head, pushed: head, target: 'main', gate: { candidate: head, base: head } } } })
  assert.deepEqual(seen.map(shown), ['codex/terra@low preference'])
  assert.equal(JSON.parse(await readFile(result.manifest, 'utf8')).prefer, prefer)
  assert.equal(result.continuation.kind, 'run', JSON.stringify(result.continuation))
  assert.ok(result.continuation.command.endsWith(" --prefer 'codex/terra@low'"), result.continuation.command)
  // The queued repair is left of that run: a line without the preference keeps it too.
  const dry = await vibeLoop({ targetRoot: root, tag: 'pref6', dryRun: true }, deps)
  assert.deepEqual([dry.prefer, dry.routing.map(({ run }) => run)], [prefer, [prefer]])
})

// Another task beside T001, planned like it.
async function addTask(root, id, run) {
  const state = path.join(root, 'spec/STATE.md'), text = await readFile(path.join(root, 'spec/STATE.md'), 'utf8')
  await writeFile(path.join(root, `spec/tasks/${id}.example.md`), `# ${id} Example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/ | run:${run}\n\n## goal\nFix example.\n\n## acceptance\n- [ ] Works.\n\n## impl notes\n- -\n\n## result\n`)
  await writeFile(state, text.replace('\n\n## next', `\n| ${id} | example | ARCH | - | todo |\n\n## next`))
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `plan ${id}`)
}
// A unit that leaves its task unfinished, with a commit.
const unfinished = async ({ targetRoot }, job) => {
  await writeFile(path.join(targetRoot, 'part.js'), '// a part\n')
  await git(targetRoot, 'add', '-A'); await git(targetRoot, 'commit', '-q', '-m', `a part of ${job.brief.taskId}`)
  return { exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'continue', pushed: false, next: 'the rest' } }
}

test('--prefer stays with a run of the same tag that goes on with the tasks left open, and not with new work or beside a choice of its own', async (t) => {
  const { root, temporary } = await fixture(t, 2)
  await plan(root, { T001: 'claude/sonnet@high', T002: 'claude/sonnet@high' }, 'claude,codex')
  const deps = { catalog: both, preflight: passed }, prefer = 'codex/terra@low', own = 'claude/sonnet@high', seen = []
  const request = path.join(temporary, 'request.md')
  await writeFile(request, 'Plan a greeting.\n')
  const preview = async (options = {}) => { const dry = await vibeLoop({ targetRoot: root, tag: 'pref9', dryRun: true, ...options }, deps); return [dry.prefer, dry.routing.map(({ task, run }) => `${task} ${run}`)] }
  await vibeLoop({ targetRoot: root, tag: 'pref9', prefer, maxUnits: 1 }, { ...deps, execute: unfinished })
  assert.deepEqual(await preview(), [prefer, [`T001 ${prefer}`, `T002 ${prefer}`]])
  assert.deepEqual(await preview({ tasks: 'T002' }), [prefer, [`T002 ${prefer}`]])
  assert.deepEqual(await preview({ prefer: 'claude/opus@high' }), ['claude/opus@high', ['T001 claude/opus@high', 'T002 claude/opus@high']])
  assert.deepEqual(await preview({ provider: 'claude' }), [undefined, [`T001 ${own}`, `T002 ${own}`]])
  assert.deepEqual(await preview({ requestFile: request }), [undefined, []])
  assert.deepEqual(await preview({ tag: 'pref10' }), [undefined, [`T001 ${own}`, `T002 ${own}`]])
  const result = await vibeLoop({ targetRoot: root, tag: 'pref9', maxUnits: 2 }, { ...deps, execute: complete(root, seen) })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual([result.prefer, seen.map((entry) => [entry.task, shown(entry)])], [prefer, [['T001', `${prefer} preference`], ['T002', `${prefer} preference`]]])
  // Nothing of it is open any more: a task planned later is new work.
  await addTask(root, 'T003', own)
  assert.deepEqual(await preview(), [undefined, [`T003 ${own}`]])
})

test('--prefer stays with a planned request: the run that ends on its planning unit leaves the tasks of it to the next one', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await plan(root, { T001: 'claude/sonnet@high' }, 'claude,codex')
  const deps = { catalog: both, preflight: passed }, prefer = 'codex/terra@low', seen = [], requestFile = path.join(temporary, 'request.md')
  await writeFile(requestFile, 'Plan a greeting.\n')
  const options = { targetRoot: root, tag: 'pref12', requestFile, maxUnits: 1 }
  const planned = await vibeLoop({ ...options, prefer }, { ...deps, execute: async (given, job) => {
    seen.push({ task: job.recovery.reason, route: job.route })
    await addTask(root, 'T002', 'claude/sonnet@high')
    return { exitCode: 0, result: { kind: 'planning', id: 'T002', outcome: 'completed', pushed: false, next: 'implementation' } }
  } })
  assert.equal(planned.ok, true, planned.error)
  assert.deepEqual(JSON.parse(await readFile(planned.manifest, 'utf8')).openTasks, ['T002'])
  // By its tasks, as the line of the receipt names them, and by the same request.
  assert.equal((await vibeLoop({ targetRoot: root, tag: 'pref12', tasks: 'T002', dryRun: true }, deps)).prefer, prefer)
  const result = await vibeLoop(options, { ...deps, execute: complete(root, seen) })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map((entry) => [entry.task, shown(entry)]), [['request', `${prefer} preference`], ['T002', `${prefer} preference`]])
})

test('--prefer stays with a task that waited on outside work or for the owner, once the next run can come to it', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await plan(root, { T001: 'claude/sonnet@high' }, 'claude,codex')
  const deps = { catalog: both, preflight: passed }, prefer = 'codex/terra@low', seen = [], artifact = path.join(temporary, 'job.done')
  const options = { targetRoot: root, tag: 'pref13', externalWait: false, maxUnits: 1 }, kept = async () => (await vibeLoop({ ...options, dryRun: true }, deps)).prefer
  const inbox = (step, own) => vibeInbox({ targetRoot: root, tag: 'pref13', step, ...own })
  const waits = await vibeLoop({ ...options, prefer, maxUnits: 2 }, { ...deps, execute: async () =>
    ({ exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'blocked', pushed: false, next: '', blocker: { dependency: 'a long job', resume: 'take its output', until: `test -f ${artifact}` } } }) })
  assert.equal(waits.reason, 'external-wait', waits.error)
  // A line that only the owner frees holds the task: what is planned beside it is new work.
  await inbox('add', { kind: 'parked', ref: ['T001'], ...said('which output counts') })
  await addTask(root, 'T002', 'claude/sonnet@high')
  assert.equal(await kept(), undefined)
  const parked = (await inbox('list')).inbox.find(({ kind }) => kind === 'parked')
  await inbox('resolve', { id: [parked.id], log: 'the first one' })
  assert.equal(await kept(), prefer)
  await writeFile(artifact, 'done\n')
  const result = await vibeLoop(options, { ...deps, execute: async (given, job) => { assert.equal(job.recovery?.reason, 'interrupted'); return complete(root, seen)(given, job) } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map((entry) => [entry.task, shown(entry)]), [['T001', `${prefer} preference`]])
})

test('--prefer: a command adapter still runs and ends its units when every tool is at its limit and no route is left', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, {}, '?')
  const seen = [], unit = complete(root, seen)
  const result = await vibeLoop({ targetRoot: root, tag: 'pref14', adapter: 'adapter.json', prefer: 'codex/terra@low', maxUnits: 2 }, { catalog: both, preflight: passed, readLimits: atLimit(['claude', 'codex']), sleep: () => assert.fail('no wait'),
    execute: async (options, job) => {
      if (seen.length) return unit(options, job)
      seen.push({ task: job.brief.taskId, route: job.route })
      return { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'blocked', pushed: false, next: 'wait', blocker: { dependency: 'a reviewer', resume: 'a review exists' } } }
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen, [{ task: 'T001', route: null }, { task: 'T001', route: null }])
  assert.deepEqual(JSON.parse(await readFile(result.manifest, 'utf8')).stalled, {})
})

test('--prefer goes with a session to another device: the run that goes on there keeps it, unless it names a tool of its own', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await plan(root, {}, 'claude,codex')
  const prefer = 'codex/terra@low', records = [], devices = ['b', 'c'].map((name) => path.join(temporary, name))
  for (const device of devices) { await execute('git', ['clone', '-q', root, device]); await configure(device, temporary) }
  // The task the session leaves open was planned after the other devices last saw the project.
  await addTask(root, 'T002', 'claude/sonnet@high')
  const deps = { catalog: both, preflight: passed, integration: async () => ({ ok: false, reason: 'remote-unreachable' }), publishSession: async () => ({ pushed: true, branch: 'main' }) }
  await vibeLoop({ targetRoot: root, tag: 'pref11', prefer, tasks: 'T002', maxUnits: 1 }, { ...deps, execute: unfinished, publishCopy: async (context, { record }) => { records.push(JSON.parse(JSON.stringify(record))); return { pushed: true, refs: {} } } })
  const record = records.at(-1), tip = await git(root, 'rev-parse', 'HEAD')
  assert.deepEqual([record.recovery.taskId, record.prefer], ['T002', prefer])
  const goOn = async (device, options) => {
    const seen = []
    await git(device, 'fetch', '-q', 'origin'); await git(device, 'remote', 'remove', 'origin')
    const result = await vibeLoop({ targetRoot: device, tag: 'pref11', maxUnits: 1, ...options }, { ...deps, publishCopy: async () => ({ pushed: true, refs: {} }),
      fetchCopy: async () => ({ remote: 'origin', state: tip, record, tip, snapshots: 0 }), execute: complete(device, seen) })
    return [seen.map((entry) => [entry.task, shown(entry)]), result.prefer, JSON.parse(await readFile(result.manifest, 'utf8')).prefer]
  }
  assert.deepEqual(await goOn(devices[0], {}), [[['T002', `${prefer} preference`]], prefer, prefer])
  assert.deepEqual(await goOn(devices[1], { provider: 'claude' }), [[['T002', 'claude/sonnet@high explicit']], undefined, undefined])
})

// The kind of work a unit is routed by. Codex leads in code and Claude in every other kind.
const scoresFor = (first, second) => ({ [first]: 90, [second]: 60 })
const RANKING = { ...Object.fromEntries(['plan', 'write', 'screen', 'review', 'search'].map((kind) => [kind, scoresFor('opus@5.6', 'sol@5.6')])), code: scoresFor('sol@5.6', 'opus@5.6') }
const ranking = async () => RANKING
async function kinds(root, given) {
  for (const [id, kind] of Object.entries(given)) {
    const file = path.join(root, `spec/tasks/${id}.example.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace('touches:src/', `touches:src/ | kind:${kind}`))
  }
  await plan(root, {}, 'claude,codex')
}
const work = ({ task, route }) => [task, route.tool, route.kind]

test('a unit takes the kind of its task, else --kind, else code, its reviewer stays review, and the result names kind and scores', async (t) => {
  const { root } = await fixture(t, 2)
  await kinds(root, { T001: 'write' })
  const deps = { catalog: both, ranking, preflight: passed }, options = { targetRoot: root, tag: 'kind1' }
  const rows = async (extra) => (await vibeLoop({ ...options, dryRun: true, ...extra }, deps))
  const plain = await rows({})
  assert.deepEqual(plain.routing.map(({ task, kind, run }) => [task, kind, run]), [['T001', 'write', 'claude/opus@medium'], ['T002', 'code', 'codex/sol@medium']])
  assert.deepEqual(plain.routing[1].scores.slice(0, 2).map(({ tool, parts }) => [tool, parts.performance]), [['codex', 90], ['claude', 60]])
  assert.equal(plain.kind, undefined)
  // The option wins over the default and never over a task.
  const named = await rows({ kind: 'search' })
  assert.deepEqual(named.routing.map(({ kind, run }) => [kind, run]), [['write', 'claude/opus@medium'], ['search', 'claude/opus@medium']])
  assert.equal(named.kind, 'search')
  assert.ok(named.launch.command.endsWith(' --kind search'), named.launch.command)
  const seen = []
  const result = await vibeLoop({ ...options, maxUnits: 2, review: 'all' }, { ...deps, execute: reviewed(root, seen) })
  assert.equal(result.ok, true, result.error)
  // A reviewer on another tool than its worker, scored as a review whatever the kind of the work.
  assert.deepEqual(seen.map(work), [['T001', 'claude', 'write'], ['review', seen[1].route.tool, 'review'], ['T002', 'codex', 'code'], ['review', 'claude', 'review']])
  const events = (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(events.filter(({ type }) => type === 'unit-finished').map(({ task, workKind }) => [task, workKind]), [['T001', 'write'], ['T002', 'code']])
  assert.equal(events.find(({ type }) => type === 'unit-route').scores[0].tool, 'claude')
})

test('a planning unit is plan whatever --kind says', async (t) => {
  const { root, temporary } = await fixture(t, 1)
  await kinds(root, { T001: 'code' })
  const requestFile = path.join(temporary, 'request.md'), seen = []
  await writeFile(requestFile, 'Plan a greeting.\n')
  const options = { targetRoot: root, tag: 'kind2', requestFile, kind: 'code' }, deps = { catalog: both, ranking, preflight: passed }
  assert.deepEqual((await vibeLoop({ ...options, dryRun: true }, deps)).routing.map(({ task, kind, run }) => [task, kind, run]), [['request', 'plan', 'claude/opus@medium']])
  await vibeLoop({ ...options, maxUnits: 1 }, { ...deps, execute: async (given, job) => {
    seen.push([job.recovery.reason, job.route.tool, job.route.kind])
    return { exitCode: 0, result: { kind: 'planning', id: '-', outcome: 'parked', pushed: false, next: '' } }
  } })
  assert.deepEqual(seen, [['request', 'claude', 'plan']])
})

test('an unknown kind, orchestrate, --kind beside a pin and a task with a wrong kind are refused before a session, with the kinds', async (t) => {
  const { root } = await fixture(t, 2)
  const closed = { catalog: both, ranking, preflight: () => assert.fail('no preflight'), execute: () => assert.fail('no unit') }
  const options = { targetRoot: root, tag: 'kind3' }, listed = /plan, write, code, screen, review, search/
  for (const kind of ['orchestrate', 'coding', '']) await assert.rejects(vibeLoop({ ...options, kind }, closed), listed)
  await assert.rejects(vibeLoop({ ...options, kind: 'code', provider: 'claude' }, closed), /--kind는 --provider과 함께 쓸 수 없습니다/)
  await kinds(root, { T001: 'orchestrate' })
  await assert.rejects(vibeLoop(options, closed), (error) => /^T001: .*kind:orchestrate/.test(error.message) && listed.test(error.message))
  // A run that does not reach the task is not held by it.
  assert.deepEqual((await vibeLoop({ ...options, tasks: 'T002', dryRun: true }, closed)).routing.map(({ task, kind }) => [task, kind]), [['T002', 'code']])
})

test('the fix of a review keeps the kind of the task it fixes, and a resumed loop keeps its --kind', async (t) => {
  const { root } = await fixture(t, 2)
  await kinds(root, { T001: 'write' })
  const seen = [], unit = complete(root, seen)
  const deps = { catalog: both, ranking, preflight: passed }, options = { targetRoot: root, tag: 'kind4' }
  let reviews = 0
  const execute = async (given, job) => {
    if (job.role !== 'reviewer') {
      if (!/^T00[12]$/.test(job.brief.taskId)) { seen.push({ task: 'fix', route: job.route }); return { exitCode: 0, result: { kind: 'fix', id: job.brief.taskId, outcome: 'parked', pushed: false, next: '' } } }
      return unit(given, job)
    }
    reviews += 1
    return { exitCode: 0, result: reviews === 1 ? { verdict: 'changes-requested', summary: 'one defect', findings: [{ priority: 'P1', where: 'T001.js:1', message: 'wrong' }] } : { verdict: 'approved', summary: 'fine', findings: [] } }
  }
  await vibeLoop({ ...options, kind: 'search', maxUnits: 2, review: 'all' }, { ...deps, execute })
  assert.deepEqual(seen.map(work), [['T001', 'claude', 'write'], ['fix', 'claude', 'write']])
  const later = await vibeLoop({ ...options, dryRun: true }, deps)
  assert.deepEqual([later.kind, later.routing.find(({ task }) => task === 'T002').kind], ['search', 'search'])
  assert.equal((await vibeLoop({ ...options, dryRun: true, kind: 'code' }, deps)).kind, 'code')
})
