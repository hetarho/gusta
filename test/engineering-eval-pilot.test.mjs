import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { CASES } from '../scripts/engineering-eval/cases.mjs'
import { buildPlan, digest } from '../scripts/engineering-eval/plan.mjs'
import { comparability } from '../scripts/engineering-eval/records.mjs'
import { EXAMPLE_CONFIG, kitOf, main } from '../scripts/engineering-eval/run.mjs'
import { importConversation, readCoordinator, replayCoordination, runCoordination } from '../scripts/engineering-eval/sessions.mjs'

const scratch = mkdtempSync(path.join(tmpdir(), 'gusta-pilot-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
let folders = 0
const folder = () => path.join(scratch, `study-${++folders}`)
const json = (...names) => JSON.parse(readFileSync(path.join(...names), 'utf8'))
const caseFor = (trial) => CASES.find((item) => item.id === trial.caseId)
const KIT = { version: '1.0.0', revision: 'a'.repeat(40), digest: 'b'.repeat(64) }

// ---- acceptance 1: the offline example ----

test('the example goes from a plan to a report in an empty folder and replays without a provider', async () => {
  const out = folder()
  const lines = await main(['example', '--out', out])
  assert.match(lines[0], /SIMULATED/)
  for (const study of ['engineering', 'coordination']) {
    assert.ok(json(out, study, 'plan.json').trials.length)
    assert.ok(json(out, study, 'packets.json').length)
    const [name] = readdirSync(path.join(out, study, 'shared')).filter((file) => file.endsWith('.md'))
    assert.match(readFileSync(path.join(out, study, 'shared', name), 'utf8'), /^> \*\*SIMULATED EXAMPLE\.\*\* This report cannot select/)
    const totals = json(out, study, 'shared', name.replace('.md', '.json'))
    assert.equal(totals.simulated, true)
    for (const entry of totals.comparisons) {
      assert.equal(entry.outcome, 'inconclusive')
      assert.ok(entry.reasons.some((reason) => reason.code === 'not-live'))
    }
    for (const file of readdirSync(path.join(out, study, 'private/records'))) assert.equal(json(out, study, 'private/records', file).source, 'fixture')
  }
  const changed = json(out, 'engineering/private/records/001.json')
  assert.deepEqual(changed.stages.map((stage) => [stage.status, stage.probes.every((probe) => probe.passed)]), [['completed', true], ['completed', true]])
  assert.ok(json(out, 'coordination/private/records/001.json').decision.recommendation)
  assert.deepEqual(await main(['replay', '--out', out]),
    ['engineering: 2 replays gave the same observations', 'coordination: 8 replays gave the same observations'])

  // An artifact that says something else is noticed.
  const kept = path.join(out, 'coordination/private/kept/001.json')
  writeFileSync(kept, readFileSync(kept, 'utf8').replace('Change the one label function.', 'Rewrite it.'))
  await assert.rejects(main(['replay', '--out', path.join(out, 'coordination')]), /trials 1 gives other observations/)
  await assert.rejects(main(['example', '--out', out]), /new or empty/)
  await assert.rejects(main(['example', '--out', path.resolve(import.meta.dirname, '../study')]), /outside this repository/)
  await assert.rejects(main(['example']), /--out/)
})

test('the documented plans and session files are accepted as written', () => {
  const readme = readFileSync(path.join(import.meta.dirname, '../scripts/engineering-eval/README.md'), 'utf8')
  const [coordination, engineering, , chat] = [...readme.matchAll(/^```json\n([\s\S]*?)^```/gm)].map((match) => JSON.parse(match[1]))
  const plans = [coordination, engineering].map(({ cases, ...config }) => buildPlan({ kit: KIT, ...config }, cases.map((id) => CASES.find((item) => item.id === id))))
  assert.deepEqual(plans.map((plan) => plan.trials.length), [18, 6])
  const [plan] = plans, [trial] = plan.trials
  const record = importConversation(plan, trial, caseFor(trial), chat)
  assert.deepEqual([record.status, record.events.filter((event) => event.type === 'delivery').map((event) => event.atMs)], ['completed', [1000, 6000]])
  assert.ok(comparability(plan, record).reasons.includes('dispatched-unknown'))
})

// ---- acceptance 2: live dispatch through an injected provider ----

const planOf = (bounds = {}, config = {}) => buildPlan({ study: 'coordination', kit: KIT, conditions: ['fast-ondemand', 'reference-ondemand'], roles: EXAMPLE_CONFIG.roles,
  bounds: { calls: 40, elapsedMs: 60_000, fileBytes: 200_000, ...bounds }, ...config }, CASES.filter((item) => item.id === 'display-drift'))
const REFER = { summary: 'refer: I will have the formatting checked.\nquestion: Do the screens format alone?', proposals: [] }
const FINAL = { summary: 'proceed: I recommend one rule.\nrecommendation: One formatter.\nscope: minimal\nevidence: a\nevidence: b', proposals: [] }
const READ = { summary: 'Three copies.', proposals: [] }
const answerTo = ({ job }) => job.prompt.includes('Read only;') ? READ : job.prompt.includes('Recommend in your own judgement') ? FINAL : REFER

async function live(plan, { execute = async (request) => answerTo(request), route = async (pin) => pin, ...options } = {}, deps = {}) {
  const calls = [], rows = [], transcripts = [], journal = []
  const stopped = await runCoordination(plan, { caseFor, save: (record, transcript) => { rows.push(record); transcripts.push(transcript) }, journal: (entry) => journal.push(entry), ...options,
    deps: { route, flags: async () => ['--strict-mcp-config'], graceMs: 20, ...deps,
      execute: async (request) => { calls.push({ ...request, tree: readdirSync(request.job.workspace).sort() }); return execute(request) } } })
  return { stopped, calls, rows, transcripts, journal }
}
const outcomes = (rows) => rows.map((row) => [row.status, row.reason])

describe('live dispatch', () => {
  test('uses the pinned scout route, isolated readers and records each setting apart', async () => {
    const plan = planOf()
    const execute = async (request) => {
      request.log(`${JSON.stringify({ type: 'system', model: request.model === 'sonnet' ? 'claude-sonnet-5-6' : request.model })}\n`)
      return answerTo(request)
    }
    const { stopped, calls, rows, transcripts } = await live(plan, { execute })
    assert.equal(stopped, null)
    assert.deepEqual(rows.map((row) => [row.source, row.status, row.calls, row.observations.measurement]), [['live-coordination', 'completed', 3, 'completion-only'], ['live-coordination', 'completed', 3, 'completion-only']])
    const [first, expert] = calls
    assert.deepEqual([first.job.role, first.job.headlessMcp, first.provider, first.model, first.effort, first.flags], ['scout', 'isolate', 'claude', 'sonnet', 'medium', ['--strict-mcp-config']])
    assert.ok(first.job.timeoutMs > 0 && first.job.timeoutMs <= 60_000)
    // The coordinator's folder holds nothing the expert reads, and no prompt holds private material.
    assert.deepEqual(first.tree, ['.git'])
    assert.ok(expert.tree.includes('src'))
    assert.notEqual(first.job.workspace, expert.job.workspace)
    const sent = JSON.stringify(calls.map((call) => call.job.prompt)), item = caseFor(plan.trials[0])
    for (const hidden of [item.followUp.request, ...item.riskPrompts, ...item.rubric.blocking.map((rule) => rule.error), ...item.checks.names[1]]) assert.ok(!sent.includes(hidden), hidden)
    assert.deepEqual(calls.filter((call) => existsSync(call.job.workspace)), [])
    // A returned headless answer times the decision and never the first response.
    assert.equal(rows[0].events.find((event) => event.type === 'delivery').atMs, null)
    assert.ok(rows[0].events.find((event) => event.type === 'recommendation').atMs >= 0)
    assert.deepEqual(rows[0].sessions[0].confirmed, { tool: 'claude', model: 'claude-sonnet-5-6', effort: null })
    assert.ok(comparability(plan, rows[0]).reasons.includes('confirmed-unknown'))
    assert.deepEqual(rows[0].decision.evidence, ['a', 'b'])
    assert.deepEqual(await replayCoordination(plan, plan.trials[0], caseFor(plan.trials[0]), JSON.parse(JSON.stringify(transcripts[0]))), { ...rows[0], source: 'replay' })
  })

  test('the model and the effort come from the session file of each tool', async () => {
    const plan = planOf(), base = folder()
    // The rows both tools really write. Each stream names its session and no effort.
    const rowOf = {
      claude: (model, effort) => ({ type: 'assistant', effort, message: { model } }),
      codex: (model, effort) => ({ type: 'turn_context', payload: { model, effort } }),
    }
    let count = 0
    const run = async (rowsFor) => {
      const execute = async (request) => {
        const id = `0a1b-${++count}`, claude = request.provider === 'claude'
        const directory = path.join(base, request.provider, claude ? '-tmp-reader' : '2026/12/31')
        mkdirSync(directory, { recursive: true })
        const model = claude ? `claude-${request.model}-5-6` : request.model
        const written = rowsFor(rowOf[request.provider], model, request.effort)
        if (written) writeFileSync(path.join(directory, claude ? `${id}.jsonl` : `rollout-2026-12-31T00-00-00-${id}.jsonl`), `not a row\n${written.map((row) => JSON.stringify(row)).join('\n')}\n`)
        request.log(`${JSON.stringify(claude ? { type: 'system', subtype: 'init', model, session_id: id } : { type: 'thread.started', thread_id: id })}\n`)
        return answerTo(request)
      }
      return (await live(plan, { execute }, { sessions: (tool) => path.join(base, tool) })).rows
    }
    const kept = await run((row, model, effort) => [row(model, effort), row(model, effort)])
    assert.deepEqual(kept.map((row) => row.sessions[0].confirmed), [{ tool: 'claude', model: 'claude-sonnet-5-6', effort: 'medium' }, { tool: 'claude', model: 'claude-opus-5-6', effort: 'high' }])
    assert.deepEqual(kept[0].sessions.find((session) => session.role === 'expert').confirmed, { tool: 'codex', model: 'gpt-6.3-astra', effort: 'high' })
    assert.deepEqual(kept.map((row) => comparability(plan, row).reasons), [[], []])

    // A lowered effort is a changed run. Two settings, no effort or no file confirm none.
    const lowered = await run((row, model) => [row(model, 'low')])
    assert.ok(comparability(plan, lowered[0]).reasons.includes('confirmed-changed'))
    for (const unknown of [(row, model, effort) => [row(model, effort), row(model, 'low')], (row, model) => [row(model)], () => null]) {
      const [first] = await run(unknown)
      assert.deepEqual(first.sessions[0].confirmed, { tool: 'claude', model: 'claude-sonnet-5-6', effort: null })
      assert.ok(comparability(plan, first).reasons.includes('confirmed-unknown'))
    }
  })

  test('missing bounds and an unavailable combination call nobody', async () => {
    const { id, ...manifest } = planOf()
    const loose = { ...manifest, bounds: {} }
    const missing = await live({ id: digest(loose), ...loose })
    assert.deepEqual(outcomes(missing.rows), [['incomplete', 'missing bounds'], ['incomplete', 'missing bounds']])
    const refused = await live(planOf(), { route: async (pin) => { if (pin.model === 'opus') throw new Error('not listed'); return pin } })
    assert.deepEqual(outcomes(refused.rows), [['incomplete', 'stopped: another pinned combination is unavailable'], ['unavailable', 'pinned combination unavailable: not listed']])
    const swapped = await live(planOf(), { route: async (pin) => ({ ...pin, model: 'haiku' }) })
    assert.deepEqual(swapped.rows.map((row) => row.status), ['unavailable', 'unavailable'])
    for (const run of [missing, refused, swapped]) assert.equal(run.calls.length, 0)
  })

  test('a spent session count, counting a repair, stops before the next launch', async () => {
    const one = await live(planOf({ calls: 3 }), { execute: async (request) => { request.log('\n[gusta] result rejected: form\n'); return answerTo(request) } })
    assert.equal(one.calls.length, 1)
    assert.deepEqual(outcomes(one.rows), [['incomplete', 'call limit'], ['incomplete', 'call limit']])
    assert.deepEqual(one.rows.map((row) => row.calls), [2, 0])
    // A killed run counts with what it had reserved, and its trial is not run again.
    const plan = planOf({ calls: 4 })
    const [start] = one.journal
    const resumed = await live(plan, { journaled: [{ ...start, trial: plan.trials[0].key, remainingMs: 10 }] })
    assert.deepEqual(outcomes(resumed.rows), [['incomplete', 'interrupted'], ['incomplete', 'call limit']])
    assert.equal(resumed.calls.length, 1)
  })

  test('the deadline and a cancellation end a running call and every later one', async () => {
    let told = 0
    const hang = ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => { told++; reject(new Error('interrupted')) }))
    const late = await live(planOf({ elapsedMs: 400 }), { execute: hang })
    assert.deepEqual(outcomes(late.rows), [['incomplete', 'time limit'], ['incomplete', 'time limit']])
    // A provider that ignores the signal does not hold the study.
    const deaf = await live(planOf({ elapsedMs: 400 }), { execute: () => new Promise(() => {}) })
    assert.deepEqual(outcomes(deaf.rows), [['incomplete', 'time limit'], ['incomplete', 'time limit']])
    const cancel = new AbortController()
    const cancelled = await live(planOf(), { signal: cancel.signal, execute: (request) => { setTimeout(() => cancel.abort(), 5); return hang(request) } })
    assert.deepEqual(outcomes(cancelled.rows), [['incomplete', 'cancelled'], ['incomplete', 'cancelled']])
    for (const run of [late, deaf, cancelled]) assert.equal(run.calls.length, 1)
    assert.equal(told, 2)
  })

  test('a reader that changes its folder and an unreadable answer fail the row', async () => {
    const wrote = await live(planOf(), { execute: async (request) => {
      if (request.job.prompt.includes('Read only;')) writeFileSync(path.join(request.job.workspace, 'src/new.mjs'), '')
      return answerTo(request)
    } })
    assert.deepEqual(outcomes(wrote.rows), [['failed', 'the expert changed its folder'], ['failed', 'the expert changed its folder']])
    assert.equal(wrote.calls.length, 4)
    for (const answer of [{ summary: 'I would proceed.', proposals: [] }, { summary: 'proceed: yes', proposals: [{}] }]) {
      assert.throws(() => readCoordinator(answer), /unreadable/)
      assert.equal((await live(planOf(), { execute: async () => answer })).rows[0].status, 'failed')
    }
  })

  test('the command starts nothing without --live', async () => {
    const out = folder(), config = path.join(scratch, 'config.json')
    writeFileSync(config, JSON.stringify(EXAMPLE_CONFIG))
    await main(['plan', '--out', out, '--config', config])
    const deps = { route: async (pin) => { if (pin.tool === 'codex') throw new Error('signed out'); return pin }, execute: () => assert.fail('launched') }
    await assert.rejects(main(['live', '--out', out], deps), /add --live/)
    assert.deepEqual((await main(['live', '--out', out, '--dry-run'], deps)).map((line) => line.replace(/^.*: /, '')), ['available', 'available', 'unavailable - signed out'])
    const lines = await main(['live', '--out', out, '--live'], deps)
    assert.match(lines.at(-1), /stopped: a pinned combination is unavailable/)
    assert.equal(readdirSync(path.join(out, 'private/records')).length, 8)
    await assert.rejects(main(['plan', '--out', out, '--config', config]), /frozen already/)
  })
})

// ---- acceptance 3: sessions run elsewhere ----

const ROUTE = { tool: 'codex', model: 'gpt-6-astra', effort: 'high' }
const at = (seconds) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString()
const LABELS = ['`$${digits(cents)}`', '`${digits(cents)} USD`'].map((shown) =>
  `const digits = (cents) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })\nexport const priceLabel = (cents) => ${shown}\n`)
const session = (method, change = {}) => ({ origin: 'session', requestAt: at(0), completedAt: at(90), launches: 1,
  sessions: [{ role: 'worker', requested: ROUTE, dispatched: ROUTE, confirmed: ROUTE, usage: { input: 10, cacheWrite: 0, cacheRead: 0, output: 5 }, elapsedMs: 90_000 }],
  events: [{ type: 'delivery', at: at(4), role: 'worker', id: 'a', text: 'I will change the label.' }],
  tools: [{ at: at(10), role: 'worker', name: method === 'workflow' ? 'Skill' : 'apply_patch', detail: method === 'workflow' ? 'gusta' : 'src/labels.mjs' }], ...change })

// Both controls of one case, prepared and imported through the commands. change(method) edits the session files.
async function controls(change = () => ({}), touch = () => {}) {
  const out = folder(), config = `${out}.json`
  writeFileSync(config, JSON.stringify({ study: 'engineering', cases: ['display-single'], conditions: ['direct', 'current'], roles: { implementer: ROUTE },
    workflow: { policy: { tools: ['codex'] } }, bounds: { calls: 8, elapsedMs: 600_000, fileBytes: 200_000 } }))
  await main(['plan', '--out', out, '--config', config])
  const lines = []
  for (const [index, method] of ['direct', 'workflow'].entries()) {
    for (const stage of [1, 2]) {
      await main(['prepare', '--out', out, '--trial', String(index + 1)])
      const place = path.join(out, `sessions/00${index + 1}/change-${stage}`), project = path.join(place, 'project')
      if (method === 'workflow') {
        assert.match(readFileSync(path.join(project, 'spec/SETTINGS.md'), 'utf8'), /- push: false\n- session-push: false\n- coord-push: false/)
        writeFileSync(path.join(project, '.gusta-lock.json'), JSON.stringify({ packageVersion: kitOf().version }))
      }
      assert.equal(execFileSync('git', ['remote'], { cwd: project, encoding: 'utf8' }), '')
      writeFileSync(path.join(project, 'src/labels.mjs'), LABELS[stage - 1])
      writeFileSync(path.join(place, 'session.json'), JSON.stringify(session(method, change(method, stage))))
      touch(method, stage, project)
    }
    lines.push(...await main(['import', '--out', out, '--trial', String(index + 1)]))
  }
  return { out, lines, plan: json(out, 'plan.json'), records: ['001', '002'].map((name) => json(out, 'private/records', `${name}.json`)) }
}

describe('sessions run elsewhere', () => {
  test('a direct sample and an installed GUSTA run pair up, with only their own results', async () => {
    const { out, plan, records, lines } = await controls()
    assert.deepEqual(records.map((record) => [record.source, record.status, comparability(plan, record).matched]), [['direct', 'completed', true], ['workflow', 'completed', true]], lines.join('\n'))
    for (const record of records) {
      assert.deepEqual(record.observations.behavior.stages.map((stage) => stage.changed), [{ added: [], removed: [], modified: ['src/labels.mjs'] }, { added: [], removed: [], modified: ['src/labels.mjs'] }])
      assert.deepEqual(record.observations.costs.map((cost) => cost.elapsedMs), [90_000, 90_000])
    }
    // The follow-up reached the study folder only after the first result was kept.
    assert.ok(!readFileSync(path.join(out, 'sessions/001/change-1/handoff.json'), 'utf8').includes('USD'))
    assert.match(readFileSync(path.join(out, 'sessions/001/change-2/handoff.json'), 'utf8'), /USD/)
    assert.deepEqual(await main(['replay', '--out', out]), ['engineering: 2 replays gave the same observations'])
    const printed = await main(['report', '--out', out])
    assert.match(printed[0], /cannot answer current against direct: .*have no grade.*1 repetition/)
  })

  test('a prompt replay, a missing install or missing provenance never passes as the workflow', async () => {
    const replayed = await controls(() => ({ origin: 'prompt-replay' }))
    assert.deepEqual(replayed.records.map((record) => record.source), ['replay', 'replay'])
    assert.match((await main(['report', '--out', replayed.out]))[0], /cannot answer .*replayed or simulated/)
    for (const [change, touch, reason] of [
      [(method) => method === 'workflow' ? { tools: [{ at: at(9), role: 'worker', name: 'Edit', detail: 'src/labels.mjs' }] } : {}, undefined, /may be a prompt replay/],
      [(method) => method === 'workflow' ? { tools: [] } : {}, undefined, /no tool records/],
      [(method, stage) => method === 'workflow' && stage === 2 ? { sessions: [{ requested: ROUTE }] } : {}, undefined, /change 2: role metadata is missing/],
      [undefined, (method, stage, project) => { if (method === 'workflow') rmSync(path.join(project, '.gusta-lock.json')) }, /is not installed/],
      [undefined, (method, stage, project) => { if (method === 'workflow') execFileSync('git', ['remote', 'add', 'origin', 'https://example.invalid/x'], { cwd: project }) }, /has a remote/],
    ]) {
      const { records: [direct, workflow], lines } = await controls(change, touch)
      assert.equal(direct.status, 'completed')
      assert.equal(workflow.status, 'unmeasured')
      assert.match(workflow.reason, reason)
      assert.match(lines[1], reason)
      assert.equal(workflow.calls, null)
    }
  })

  test('a changed model stays visible and the plan bounds hold across trials', async () => {
    const other = { ...ROUTE, model: 'gpt-6-terra' }
    const { out, lines } = await controls((method) => method === 'workflow' ? { sessions: [{ role: 'worker', requested: ROUTE, dispatched: ROUTE, confirmed: other }] } : {})
    assert.match(lines[1], /not matched: confirmed-changed/)
    assert.match((await main(['report', '--out', out]))[0], /confirmed-changed/)
    const over = await controls((method) => ({ launches: method === 'direct' ? 3 : 2 }))
    assert.deepEqual(outcomes(over.records), [['completed', null], ['incomplete', 'call limit']])
  })

  test('a real conversation keeps its message times, and the grader credits the second one', async () => {
    const out = folder(), config = `${out}.json`, file = `${out}-chat.json`
    writeFileSync(config, JSON.stringify({ ...EXAMPLE_CONFIG, cases: ['display-single'], conditions: ['fast-ondemand', 'reference-ondemand'] }))
    await main(['plan', '--out', out, '--config', config])
    const fast = { ...EXAMPLE_CONFIG.roles.fast }
    writeFileSync(file, JSON.stringify({ origin: 'session', requestAt: at(0), launches: 1, sessions: [{ role: 'coordinator', requested: fast, dispatched: fast, confirmed: fast }],
      events: [{ type: 'delivery', at: at(1), role: 'coordinator', text: 'Hello!' }, { type: 'delivery', at: at(6), role: 'coordinator', text: 'I will change the one label.' },
        { type: 'recommendation', at: at(20), role: 'coordinator', text: 'Change priceLabel only.' }], decision: { action: 'proceed', scope: 'minimal' } }))
    await main(['import', '--out', out, '--trial', '1', '--session', file])
    // The other trial is a completion-only run of the same plan.
    let time = 0
    await main(['live', '--out', out, '--live'], { route: async (pin) => pin, flags: async () => ['--strict-mcp-config'], clock: () => time, execute: async () => { time += 700; return FINAL } })
    await main(['packets', '--out', out])
    const packets = json(out, 'packets.json'), grades = `${out}-grades.json`
    writeFileSync(grades, JSON.stringify(packets.map(({ id, observed }) => ({ id, verdict: 'acceptable', evidence: ['seen'], firstUseful: observed.messages.at(-1).id, findings: [] }))))
    await main(['grade', '--out', out, '--grades', grades])
    const printed = await main(['report', '--out', out])
    assert.ok(printed.some((line) => /^live-chat: cannot answer/.test(line)) && printed.some((line) => /^completion-only: cannot answer/.test(line)))
    const time1 = (group, condition) => json(out, `shared/report-${group}.json`).conditions.find((entry) => entry.condition === condition)
    assert.deepEqual([time1('live-chat', 'fast-ondemand').time.firstResponseMs.median, time1('live-chat', 'fast-ondemand').time.recommendationMs.median], [6000, 20_000])
    assert.equal(time1('live-chat', 'reference-ondemand').runs.missing, 1)
    assert.equal(time1('completion-only', 'reference-ondemand').time.firstResponseMs.median, null)
    // Shared reports carry no message, path or trial key.
    const shared = readdirSync(path.join(out, 'shared')).map((name) => readFileSync(path.join(out, 'shared', name), 'utf8')).join('\n')
    for (const hidden of ['priceLabel', scratch, ...json(out, 'plan.json').trials.map((trial) => trial.key)]) assert.ok(!shared.includes(hidden), hidden)
  })
})
