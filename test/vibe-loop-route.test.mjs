import test from 'node:test'
import { vibeLoop } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { executeVibeUnit } from '../src/vibe-loop.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { limitStore } from '../src/provider-limits.mjs'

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
      ['T001', 'claude/sonnet@high', 'task', 'default', undefined], ['T002', 'codex/sol@high', 'task', 'default', undefined], ['T003', 'claude', 'own', 'default', undefined],
    ])
    // A named tool runs at its own setting too, with no catalog read: only a run: on that tool gives it a model.
    const pinned = async (options, injected) => (await vibeLoop({ targetRoot: root, tag: 'route1', provider: 'claude', dryRun: true, ...options }, { ...deps, ...injected })).routing.map(({ task, run, source }) => [task, run, source])
    const unread = { catalog: () => assert.fail('no catalog') }
    assert.deepEqual(await pinned({}, unread), [['T001', 'claude/sonnet@high', 'explicit'], ['T002', 'claude', 'explicit'], ['T003', 'claude', 'explicit']])
    assert.deepEqual(await pinned({ tasks: 'T003', model: 'haiku', effort: 'low' }, unread), [['T003', 'claude/haiku@low', 'explicit']])
    // The named tool runs even when the catalog says it cannot.
    assert.deepEqual(await pinned({ tasks: 'T003' }, { catalog: () => buildCatalog({ claude: { ...CLAUDE, loggedIn: false }, codex: CODEX }, ['claude', 'codex']) }), [['T003', 'claude', 'explicit']])
    // By difficulty: the run: of the task, else a loop unit's start.
    await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n${BY_DIFFICULTY}`)
    assert.deepEqual((await vibeLoop({ targetRoot: root, tag: 'route1', dryRun: true }, deps)).routing.map(({ run, source }) => [run, source]), [['claude/sonnet@high', 'task'], ['codex/sol@high', 'task'], ['claude/opus@high', 'default']])
    assert.deepEqual(await pinned({ tasks: 'T001 T003' }), [['T001', 'claude/sonnet@high', 'explicit'], ['T003', 'claude/opus@high', 'explicit']])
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
  assert.deepEqual((await run('eff3', { reviewerEffort: 'low' })).map(([role, effort]) => [role, effort]), [['unit', 'high'], ['reviewer', 'low']])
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
      seen.push([job.role, job.route])
      return job.role === 'reviewer' ? { exitCode: 0, result: { verdict: 'approved', summary: 'fine', findings: [] } } : unit(options, job)
    }
    const result = await vibeLoop({ targetRoot: root, tag: 'route8', maxUnits: 1, provider: 'claude', review: 'all', reviewerProvider: 'codex' }, { catalog: catalog(['claude', 'codex']), preflight: passed, execute })
    assert.equal(result.ok, true, result.error)
    return seen
  }
  const [open, planned] = await Promise.all([ran('claude,codex', {}), ran('?', { T001: 'claude/sonnet@low' })])
  assert.deepEqual(open, [
    ['unit', { tool: 'claude', model: 'opus', effort: 'high', source: 'explicit', recommended: null }],
    ['reviewer', { tool: 'codex', model: 'sol', effort: 'high', source: 'explicit', recommended: null }],
  ])
  assert.deepEqual(planned, [
    ['unit', { tool: 'claude', model: 'sonnet', effort: 'low', source: 'explicit', recommended: 'claude/sonnet@low' }],
    ['reviewer', { tool: 'codex', model: 'terra', effort: 'high', source: 'explicit', recommended: 'claude/sonnet@low' }],
  ])
})

test('해석이 없는 정책 문장은 loop를 멈추지 않고 기본 정책으로 배정하며 경고를 보인다', async (t) => {
  const { root } = await fixture(t, 1)
  await plan(root, {}, 'Use codex for everything.')
  const dry = await vibeLoop({ targetRoot: root, tag: 'route7', dryRun: true }, { catalog: catalog(['claude', 'codex']) })
  assert.deepEqual([dry.routing[0].policy, dry.routing[0].run], ['stale', 'claude/opus@high'])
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
    ['T001', 'codex/sol@high', 'codex/sol@high', 'task'],
    ['T002', 'codex/terra@max', 'claude/sonnet@max', 'nearest'],
    // No run: the first allowed tool at a loop unit's start.
    ['T003', null, 'claude/opus@high', 'default'],
  ])
  assert.equal(dry.routing[1].skipped[0].reason, 'effort-unsupported')
  const result = await vibeLoop({ targetRoot: root, tag: 'route2', maxUnits: 3 }, deps)
  assert.equal(result.ok, true, result.error)
  const routes = Object.fromEntries(seen.map(({ task, route }) => [task, route]))
  assert.deepEqual(routes, {
    T001: { tool: 'codex', model: 'sol', effort: 'high', source: 'task', recommended: 'codex/sol@high' },
    T002: { tool: 'claude', model: 'sonnet', effort: 'max', source: 'nearest', recommended: 'codex/terra@max' },
    T003: { tool: 'claude', model: 'opus', effort: 'high', source: 'default', recommended: null },
  })
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(Object.fromEntries(manifest.dispatches.map((entry) => [entry.task, entry.route])), routes)
  const events = (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((event) => event.type === 'unit-route')
  assert.deepEqual(Object.fromEntries(events.map((event) => [event.task, event.route])), routes)
  // The report's done line names what ran; where routing moved it, recommended → actual.
  const report = await readFile(path.join(root, result.report), 'utf8')
  assert.match(report, /- task T001: completed · codex\/sol@high \(/)
  assert.match(report, /- task T002: completed · codex\/terra@max → claude\/sonnet@max \(/)
  assert.match(report, /- task T003: completed · claude\/opus@high \(/)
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
  await plan(root, { T001: 'codex/terra@high' }, 'claude,codex')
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
  await plan(root, { T001: 'codex/terra@high' }, 'claude,codex')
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
  assert.deepEqual(seen.map((route) => `${route.tool}/${route.model}@${route.effort} ${route.source}`), ['codex/terra@high task', 'claude/sonnet@high escalated', 'claude/sonnet@xhigh escalated'])
  const events = (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((event) => event.type === 'route-escalated')
  assert.deepEqual(events.map(({ from, to }) => [from, to]), [['codex/terra@high', 'claude/sonnet@high'], ['codex/terra@high, claude/sonnet@high', 'claude/sonnet@xhigh']])
  assert.match(await readFile(path.join(root, result.report), 'utf8'), /^- \d{6} decided T001: T001 runs on claude\/sonnet@high instead of codex\/terra@high: the last unit there ended it unfinished/m)
  // A person's --provider pin is never moved.
  const pinned = (await import('../src/agent-route.mjs')).routeAgent({ recommended: 'codex/terra@high', recovery: true, agents: ['claude', 'codex'], catalog: catalog(['claude', 'codex'])(), explicit: { tool: 'codex' }, avoid: [{ tool: 'codex', model: 'terra', effort: 'high' }] })
  assert.deepEqual([pinned.chosen.tool, pinned.source], ['codex', 'explicit'])
})

test('named account routes reach the unit receipt and report', async t => {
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
  assert.match(await readFile(path.join(root, result.report), 'utf8'), /claude\[backup\]/)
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
