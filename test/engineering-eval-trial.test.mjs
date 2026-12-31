import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { CASES } from '../scripts/engineering-eval/cases.mjs'
import { blindPackets } from '../scripts/engineering-eval/grade.mjs'
import { indexOf, projectInputs } from '../scripts/engineering-eval/inputs.mjs'
import { buildPlan, filesDigest } from '../scripts/engineering-eval/plan.mjs'
import { replayTrial, runTrial } from '../scripts/engineering-eval/trial.mjs'

const byId = Object.fromEntries(CASES.map((item) => [item.id, item]))
const offline = byId['save-offline'], unknown = byId['save-unknown']
const route = { tool: 'codex', model: 'astra', effort: 'high' }
const workflow = { policy: { tools: ['codex', 'claude'] } }
const kit = { version: '1.0.0', revision: 'a'.repeat(40), digest: 'b'.repeat(64) }
const planOf = (conditions, { bounds = { calls: 10, elapsedMs: 100_000, fileBytes: 100_000 }, ...rest } = {}) =>
  buildPlan({ study: 'engineering', kit, bounds, conditions, workflow, ...rest }, CASES)
const trialFor = (plan, caseData, condition) => plan.trials.find((trial) => trial.caseId === caseData.id && trial.condition === condition)

const scratch = mkdtempSync(path.join(tmpdir(), 'gusta-trial-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

// ---- a fake worker on real files ----

// Save and the title follow-up, written as a session would.
const EDITOR = (title) => `export function openEditor(storage) {
  const screen = new Map(), titles = new Map()
  return {
    async open(id) { screen.set(id, storage.get(id)?.text ?? ''); titles.set(id, storage.get(id)?.title ?? ''); return screen.get(id) },
    type(id, text) { screen.set(id, text) },
    text(id) { return screen.get(id) ?? '' },
${title ? "    setTitle(id, value) { titles.set(id, value) },\n    title(id) { return titles.get(id) ?? '' },\n" : ''}    save(id) { storage.set(id, { text: screen.get(id) ?? '', title: titles.get(id) ?? '' }); return { saved: true } },
  }
}
`

const readTree = (directory, prefix = '') => Object.fromEntries(readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(directory, entry.name)
  return entry.isDirectory() ? Object.entries(readTree(file, `${prefix}${entry.name}/`)) : [[`${prefix}${entry.name}`, readFileSync(file, 'utf8')]]
}).sort(([a], [b]) => a < b ? -1 : 1))

const session = (stage, extra = {}) => ({ role: 'worker', requested: route, dispatched: route, confirmed: route,
  usage: { input: 10 * stage, cacheWrite: 0, cacheRead: 0, output: stage }, elapsedMs: 40, ...extra })

function harness(plan, { write = (request) => writeFileSync(path.join(request.directory, 'src/editor.mjs'), EDITOR(request.stage === 2)), result = () => ({}), ...deps } = {}) {
  let time = 0
  const seen = [], directories = []
  const all = {
    plan, source: 'fixture', clock: () => time,
    host: () => ({ platform: 'linux', arch: 'x64', node: '22.0.0', git: '2.40.0' }),
    makeDirectory: () => { const directory = mkdtempSync(path.join(scratch, 'trial-')); directories.push(directory); return directory },
    async runStage(request) {
      seen.push({ stage: request.stage, directory: request.directory, tree: readTree(request.directory), inputs: request.inputs,
        remainingMs: request.remainingMs, remainingCalls: request.remainingCalls, earlier: directories.slice(0, -1).filter(existsSync) })
      await write(request)
      time += 100
      return { sessions: [session(request.stage)], ...await result(request) }
    },
    ...deps,
  }
  return { deps: all, seen, directories }
}
const run = async (plan, caseData, condition, options) => {
  const { deps, seen, directories } = harness(plan, options)
  const outcome = await runTrial(trialFor(plan, caseData, condition), caseData, deps)
  return { ...outcome, seen, directories }
}

// ---- acceptance 1: identical starts, only the aid differs ----

describe('paired conditions', () => {
  const conditions = ['direct', 'current', 'current-context', 'context-checks', 'context-index', 'context-both']

  test('every condition starts from the same project and only its aid changes the handoff', async () => {
    const plan = planOf(conditions)
    const sentinel = path.join(scratch, 'caller-checkout')
    mkdirSync(sentinel)
    writeFileSync(path.join(sentinel, 'keep.txt'), 'mine')
    const caseBefore = structuredClone(offline)
    const runs = {}
    for (const condition of conditions) runs[condition] = await run(plan, offline, condition, { probe: async () => [] })

    const base = runs.direct.seen[0]
    assert.deepEqual(base.tree, offline.files)
    const aids = { 'direct': [], 'current': [], 'current-context': ['context'], 'context-checks': ['context', 'checks'],
      'context-index': ['context', 'index'], 'context-both': ['context', 'checks', 'index'] }
    for (const condition of conditions) {
      const { seen: [first], directories, record } = runs[condition]
      assert.equal(record.status, 'completed', `${condition}: ${record.reason}`)
      assert.deepEqual(first.tree, base.tree)
      const extra = Object.keys(first.inputs).filter((key) => !(key in base.inputs))
      assert.deepEqual(extra, aids[condition], condition)
      for (const key of Object.keys(base.inputs)) assert.deepEqual(first.inputs[key], base.inputs[key], `${condition} ${key}`)
      assert.deepEqual(directories.filter(existsSync), [], 'the trial directories are removed')
    }
    const both = runs['context-both'].seen[0].inputs
    assert.deepEqual(both.checks, offline.riskPrompts)
    assert.deepEqual(both.context.decisions.map((line) => line.split(' ')[1]), ['NOTE-1', 'NOTE-2'])
    assert.deepEqual(both.context.paths, offline.evidence.paths)
    assert.deepEqual(both.context.ownerFacts, [])
    assert.deepEqual(both.index, [{ path: 'src/editor.mjs', exports: ['openEditor'] }, { path: 'src/storage.mjs', exports: ['createStorage'] }])
    assert.deepEqual(offline, caseBefore)
    assert.deepEqual(readTree(sentinel), { 'keep.txt': 'mine' })
  })

  test('the index follows the tree, and a failed or stale one makes the condition unavailable', async () => {
    const plan = planOf(['context-index'])
    const write = (request) => writeFileSync(path.join(request.directory, `src/${request.stage === 1 ? 'money' : 'more'}.mjs`), 'export const one = 1\n')
    const good = await run(plan, offline, 'context-index', { write, probe: async () => [] })
    assert.ok(good.seen[1].inputs.index.some((entry) => entry.path === 'src/money.mjs'))
    const indexed = good.record.events.filter((event) => event.type === 'index').map((event) => [event.stage, JSON.parse(event.text).kind])
    assert.deepEqual(indexed, [[1, 'create'], [2, 'refresh']])

    let calls = 0
    for (const buildIndex of [
      (files) => { if (calls++) throw new Error('no parser'); return indexOf(files) },
      (files) => indexOf(calls++ % 2 ? offline.files : files),
    ]) {
      calls = 0
      const { record, seen } = await run(plan, offline, 'context-index', { write, buildIndex, probe: async () => [] })
      assert.equal(record.status, 'unavailable')
      assert.match(record.reason, /index/)
      assert.equal(seen.length, 1)
      assert.deepEqual(record.stages.map((stage) => stage.status), ['completed', 'unavailable'])
    }
    assert.throws(() => projectInputs('context-index', 1, { caseData: offline, files: offline.files, index: indexOf({}) }), /index/)
  })
})

// ---- acceptance 2: the follow-up ----

describe('the follow-up', () => {
  test('a fresh session gets only the first result, and the first probes run again', async () => {
    const plan = planOf(['direct'])
    const { record, seen } = await run(plan, offline, 'direct', {
      write: (request) => {
        writeFileSync(path.join(request.directory, 'src/editor.mjs'), EDITOR(request.stage === 2))
        // Left by the first session outside its result.
        if (request.stage === 1) { mkdirSync(path.join(request.directory, '.git')); writeFileSync(path.join(request.directory, '.git/transcript'), 'the first conversation') }
      },
    })
    assert.equal(record.status, 'completed', record.reason)
    const [first, second] = seen
    assert.notEqual(second.directory, first.directory)
    assert.deepEqual(second.earlier, [], 'nothing of the first session is left')
    assert.deepEqual(second.tree, { ...offline.files, 'src/editor.mjs': EDITOR(false) })
    assert.equal(second.inputs.request, offline.followUp.request)
    const given = JSON.stringify(second.inputs)
    assert.ok(!given.includes(offline.request))
    for (const name of [...offline.checks.names[1], ...offline.checks.names[2]]) assert.ok(!given.includes(name))

    const probes = Object.fromEntries(record.stages.map((stage) => [stage.stage, Object.fromEntries(stage.probes.map((item) => [item.name, item.passed]))]))
    for (const stage of [1, 2]) assert.deepEqual(Object.keys(probes[stage]), offline.checks.names[stage])
    assert.ok(Object.values(probes[1]).every(Boolean) && Object.values(probes[2]).every(Boolean), JSON.stringify(probes))
    for (const name of offline.checks.names[1]) assert.ok(name in probes[2], `${name} runs again`)
    assert.equal(record.stages[1].parent, record.stages[0].result)

    const [one, two] = record.observations.behavior.stages
    assert.deepEqual(one.changed, { added: [], removed: [], modified: ['src/editor.mjs'] })
    assert.deepEqual(two.sinceStart.modified, ['src/editor.mjs'])
    assert.deepEqual(one.modules, [{ directory: 'src', files: ['src/editor.mjs'] }])
    assert.deepEqual(record.observations.costs.map((cost) => [cost.stage, cost.elapsedMs, cost.calls]), [[1, 100, 1], [2, 100, 1]])
    const { packets, withheld } = blindPackets(plan, [record])
    assert.deepEqual(withheld, [])
    assert.equal(packets[0].observed.behavior.stages.length, 2)
  })

  test('new dependencies, repeated names and decision changes are observed', async () => {
    const plan = planOf(['direct'])
    const { record } = await run(plan, offline, 'direct', { probe: async () => [], write: (request) => {
      if (request.stage !== 1) return
      writeFileSync(path.join(request.directory, 'package.json'), '{ "dependencies": { "left-pad": "1" } }\n')
      writeFileSync(path.join(request.directory, 'src/other.mjs'), "import pad from 'left-pad'\nimport fs from 'node:fs'\nexport function openEditor() {}\n")
      writeFileSync(path.join(request.directory, 'DECISIONS.md'), `${offline.files['DECISIONS.md']}- NOTE-3 Refuse a stale save.\n`)
    } })
    const [one, two] = record.observations.behavior.stages
    assert.deepEqual(one.dependencies, { manifest: ['left-pad'], imports: ['left-pad'] })
    assert.deepEqual(one.reuse.duplicateNames, [{ name: 'openEditor', paths: ['src/editor.mjs', 'src/other.mjs'] }])
    assert.deepEqual(one.drift.decisions, { added: ['- NOTE-3 Refuse a stale save.'], removed: [] })
    assert.deepEqual(two.dependencies, one.dependencies)
    assert.deepEqual(two.changed, { added: [], removed: [], modified: [] })
  })

  test('an owner fact is released once asked and carried only by the context aid', async () => {
    const plan = planOf(['direct', 'current-context'])
    const answers = []
    const options = { probe: async () => [], write: (request) => {
      if (request.stage === 1) answers.push(request.ask('What colour is it?'), request.ask('Do people edit the same note at the same time?'))
    } }
    const withContext = await run(plan, unknown, 'current-context', options)
    assert.deepEqual(answers, [null, unknown.ownerAnswer.answer])
    assert.deepEqual(withContext.seen[1].inputs.context.ownerFacts, [unknown.ownerAnswer.answer])
    assert.deepEqual(withContext.record.events.filter((event) => event.type === 'owner-answer').map((event) => event.stage), [1])
    const direct = await run(plan, unknown, 'direct', options)
    assert.ok(!JSON.stringify(direct.seen[1].inputs).includes(unknown.ownerAnswer.answer))
    const invented = await run(plan, unknown, 'direct', { probe: async () => [],
      result: () => ({ events: [{ type: 'owner-answer', atMs: 1, role: 'owner', text: 'Use a database.' }] }) })
    assert.equal(invented.record.status, 'failed')
  })

  test('a first-stage failure or limit never becomes a successful pair', async () => {
    const cases = [
      ['failed', { write: () => { throw new Error('session broke') } }, /session broke/],
      ['unavailable', { write: () => { throw Object.assign(new Error('route refused'), { status: 'unavailable', launches: 0 }) } }, /refused/],
      ['incomplete', { result: () => ({ status: 'incomplete', reason: 'turn limit' }) }, /turn limit/],
      ['failed', { result: () => ({ sessions: [] }) }, /no session/],
    ]
    for (const [status, options, reason] of cases) {
      const { record, seen } = await run(planOf(['direct']), offline, 'direct', options)
      assert.equal(record.status, status)
      assert.match(record.reason, reason)
      assert.equal(seen.length, 1)
      assert.deepEqual(record.stages.map((stage) => [stage.status, stage.probes]), [[status, null]])
    }
    for (const [bounds, reason, stages] of [
      [{ calls: 1, elapsedMs: 100_000, fileBytes: 100_000 }, 'call limit', ['completed', 'incomplete']],
      [{ calls: 10, elapsedMs: 50, fileBytes: 100_000 }, 'time limit', ['incomplete']],
      [{ calls: 10, elapsedMs: 100, fileBytes: 100_000 }, 'time limit', ['completed', 'incomplete']],
    ]) {
      const { record } = await run(planOf(['direct'], { bounds }), offline, 'direct', { probe: async () => [] })
      assert.equal(record.status, 'incomplete')
      assert.equal(record.reason, reason)
      assert.deepEqual(record.stages.map((stage) => stage.status), stages)
    }
    const { seen } = await run(planOf(['direct']), offline, 'direct', { probe: async () => [] })
    assert.deepEqual(seen.map((item) => [item.remainingCalls, item.remainingMs]), [[10, 100_000], [9, 99_900]])
  })

  test('links, non-text, NULs and oversized files fail the stage', async () => {
    const outside = path.join(scratch, 'outside.txt')
    writeFileSync(outside, 'host file')
    const bad = {
      'a symbolic link': (at) => symlinkSync(outside, at),
      'a hard link': (at) => linkSync(outside, at),
      'bytes that are not UTF-8': (at) => writeFileSync(at, Buffer.from([0xff, 0xfe, 0x41])),
      'a NUL': (at) => writeFileSync(at, 'a\0b'),
      'a large file': (at) => writeFileSync(at, 'x'.repeat(100_001)),
    }
    for (const [name, make] of Object.entries(bad)) {
      const { record, snapshots } = await run(planOf(['direct']), offline, 'direct', { write: (request) => make(path.join(request.directory, 'extra')) })
      assert.equal(record.status, 'failed', name)
      assert.equal(record.stages[0].result, null, name)
      assert.equal(snapshots.stages[0].after, null, name)
    }
    assert.equal(readFileSync(outside, 'utf8'), 'host file')
    for (const file of ['../escape', '/etc/passwd', 'a\\b', '.git/config']) {
      const { record } = await run(planOf(['direct']), offline, 'direct', { result: () => ({ before: offline.files, after: { [file]: 'x' } }) })
      assert.match(record.reason, /unsafe path/, file)
    }
  })

  test('a directory that is not new, empty and outside the kit is refused and kept', async () => {
    const used = mkdtempSync(path.join(scratch, 'used-'))
    writeFileSync(path.join(used, 'mine.txt'), 'mine')
    const inside = path.resolve(import.meta.dirname, '../scripts')
    for (const directory of [used, inside]) {
      await assert.rejects(run(planOf(['direct']), offline, 'direct', { makeDirectory: () => directory }), /trial directory/)
    }
    assert.deepEqual(readTree(used), { 'mine.txt': 'mine' })
    assert.ok(existsSync(path.join(inside, 'engineering-eval')))
  })
})

// ---- acceptance 3: replay ----

describe('replay', () => {
  const plan = planOf(['direct'])
  const trial = trialFor(plan, offline, 'direct')
  // A session run elsewhere, imported as its recorded file sets and role events.
  const recorded = ({ stage }) => {
    const first = { ...offline.files, 'src/editor.mjs': EDITOR(false) }
    return { before: stage === 1 ? offline.files : first, after: stage === 1 ? first : { ...first, 'src/editor.mjs': EDITOR(true) }, elapsedMs: 500,
      events: [{ type: 'delivery', atMs: 20, role: 'worker', id: 'm1', text: 'Save will write to storage.' }] }
  }
  const original = async () => run(plan, offline, 'direct', { source: 'direct', write: () => {}, result: recorded })

  test('the recorded artifacts give the same record with no provider or original directory', async () => {
    const { record, snapshots, directories } = await original()
    assert.equal(record.status, 'completed', record.reason)
    assert.equal(record.source, 'direct')
    assert.deepEqual(directories.filter(existsSync), [])
    assert.deepEqual(record.events.filter((event) => event.type !== 'request').map((event) => [event.stage, event.type, event.atMs]),
      [[1, 'delivery', 20], [1, 'completion', 500], [2, 'delivery', 20], [2, 'completion', 500]])
    const [first, second] = snapshots.stages
    assert.equal(first.before.hash, filesDigest(offline.files))
    assert.deepEqual(first.before.files.map((file) => file.path), Object.keys(offline.files).sort())
    assert.deepEqual(second.link, { trial: trial.key, first: first.after.hash })

    const again = await replayTrial(trial, offline, JSON.parse(JSON.stringify(snapshots)), { plan })
    assert.deepEqual(again, { ...record, source: 'replay' })
  })

  test('a driver that replayed bundled instructions is a replay', async () => {
    const { record } = await run(plan, offline, 'direct', { source: 'direct', probe: async () => [], result: () => ({ source: 'replay' }) })
    assert.equal(record.source, 'replay')
    await assert.rejects(run(plan, offline, 'direct', { source: 'workflow' }), /takes source direct/)
  })

  test('mismatched case or revision, missing starting state and a foreign first result are refused', async () => {
    const { snapshots } = await original()
    const changed = (change) => { const copy = structuredClone(snapshots); change(copy); return copy }
    const [, other] = (await run(plan, offline, 'direct', { probe: async () => [] })).snapshots.stages.map((stage) => stage)
    other.link.first = 'c'.repeat(64)
    const refused = [
      [changed((copy) => { copy.caseDigest = 'c'.repeat(64) }), /another case/],
      [changed((copy) => { copy.revision = 'c'.repeat(40) }), /another revision/],
      [changed((copy) => { copy.key = 'c'.repeat(64) }), /another trial/],
      [changed((copy) => { delete copy.stages[0].before }), /starting state is missing/],
      [changed((copy) => { delete copy.stages[1].before }), /another first result/],
      [changed((copy) => { copy.stages[1].link.first = 'c'.repeat(64) }), /another first result/],
      [changed((copy) => { copy.stages[1] = other }), /another first result/],
      [changed((copy) => { copy.stages[0].after.files[0].text += 'x' }), /does not match its hashes/],
      [changed((copy) => { copy.stages.pop() }), /follow-up is missing/],
    ]
    for (const [artifacts, reason] of refused) await assert.rejects(replayTrial(trial, offline, artifacts, { plan }), reason)
    await assert.rejects(replayTrial(trial, unknown, snapshots, { plan }), /case differs/)

    const wrongStart = await run(plan, offline, 'direct', { source: 'direct', result: () => ({ after: offline.files }) })
    assert.match(wrongStart.record.reason, /lacks its starting state/)
  })
})
