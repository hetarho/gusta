import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, runEnd } from './helpers/vibe-fixture.mjs'
import { passed, opts, completeTask, review } from './helpers/review-loop.mjs'
import { loopReviewRisk } from '../src/vibe-loop.mjs'
import { project } from './helpers/task-check-loop.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { coordView } from '../src/vibe-coord.mjs'
import { vibeSession } from '../src/vibe.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'

test('--review all: each completed task goes to a read-only reviewer before the next unit; P1/P2 findings become the next task', async (t) => {
  const { root } = await fixture(t, 2)
  const seen = []
  const result = await vibeLoop(opts(root, { review: 'all' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role === 'reviewer') {
        seen.push(`review ${job.taskId} ${job.baseCommit.slice(0, 7)}..${job.commit.slice(0, 7)}`)
        assert.equal(job.workspace, root); assert.deepEqual(job.tasks, [job.taskId])
        assert.equal(await git(root, 'rev-parse', 'HEAD'), job.commit)
        return job.taskId === 'T001' ? review('changes_requested', [{ priority: 'P1', where: 'app.js:1', message: 'Retry drops the key.' }, { priority: 'P3', where: 'app.js:2', message: 'Optional rename.' }]) : review('approved')
      }
      seen.push(`unit ${job.brief.taskId}`)
      return completeTask(root, job.brief.taskId)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen.map((line) => line.replace(/ \w{7}\.\.\w{7}$/, '')), ['unit T001', 'review T001', 'unit T003', 'review T003', 'unit T002', 'review T002'])
  const fix = (await readdir(path.join(root, 'spec/tasks/done'))).find((name) => name.startsWith('T003.'))
  assert.equal(fix, 'T003.review-t001.md')
  const text = await readFile(path.join(root, 'spec/tasks/done', fix), 'utf8')
  assert.match(text, /P1 app\.js:1: Retry drops the key\./)
  assert.doesNotMatch(text, /Optional rename/)
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(manifest.reviews.map(({ task, verdict, fix }) => [task, verdict, fix ?? null]), [['T001', 'changes_requested', 'T003'], ['T003', 'approved', null], ['T002', 'approved', null]])
  // The fix is the next task, not a gate repair the closing window would wait for.
  assert.deepEqual(manifest.continuation.pendingRepairTasks, [])
  assert.deepEqual([manifest.reviews[0].unit, manifest.reviews[0].findings.length], [1, 2]); assert.match(manifest.reviews[0].route, /^claude/)
})

test('--review risky: only a unit with a reason is reviewed; a review that cannot run is reported as not run', async (t) => {
  const { root } = await fixture(t, 2)
  const reviewed = []
  const result = await vibeLoop(opts(root, { review: 'risky' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => {
      if (job.role === 'reviewer') { reviewed.push([job.taskId, job.risk?.reasons]); return { exitCode: 1, result: null, error: 'reviewer crashed' } }
      // T001 changes only its declared touches with a test; T002 changes code with no test.
      return job.brief.taskId === 'T001' ? completeTask(root, 'T001', 'src/app.test.js') : completeTask(root, 'T002', 'app.js')
    } })
  assert.equal(result.ok, true, result.error)
  // The review, its second try and the one before the closing.
  assert.deepEqual(reviewed.map(([task]) => task), ['T002', 'T002', 'T002'], JSON.stringify(reviewed))
  assert.ok(reviewed[0][1].includes('no test file changed'), JSON.stringify(reviewed))
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(manifest.reviews.map(({ task, verdict }) => [task, verdict]), [['T001', 'skipped'], ['T002', 'not-run'], ['T002', 'not-run'], ['T002', 'not-run']])
  assert.deepEqual((await runEnd(result)).checks.filter((line) => line.startsWith('review ')), ['review T002: not-run (reviewer crashed)'])
})

test('loop review risk names each reason a reviewer should look first', () => {
  assert.deepEqual(loopReviewRisk({ files: [{ file: 'src/a.js', lines: 10 }, { file: 'src/a.test.js', lines: 5 }], touches: ['src/'] }), [])
  assert.deepEqual(loopReviewRisk({ files: [{ file: 'lib/b.js', lines: 400 }], touches: ['src/'], decided: true }), ['400 changed lines (limit 300)', 'outside touches: lib/b.js', 'no test file changed', 'autopilot decisions awaiting the owner'])
  assert.deepEqual(loopReviewRisk({ files: [{ file: 'src/a.js', lines: 1 }] }), ['touches not declared', 'no test file changed'])
})

test('--review: findings that survive two fix rounds are parked for the owner instead of a third fix', async (t) => {
  const { root } = await fixture(t, 1)
  const result = await vibeLoop(opts(root, { review: 'all' }), { preflight: passed, check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }),
    execute: async (options, job) => job.role === 'reviewer' ? review('changes_requested', [{ priority: 'P2', where: 'app.js:1', message: 'Still wrong.' }]) : completeTask(root, job.brief.taskId) })
  assert.equal(result.ok, true, result.error)
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.deepEqual(manifest.reviews.map(({ task, fix, parked }) => [task, fix ?? null, parked ?? false]), [['T001', 'T002', false], ['T002', 'T003', false], ['T003', null, true]])
  // The second fix task gets the first one with its result, and the first has nothing to get (ARCH-58).
  const [first, second] = await Promise.all(['T002', 'T003'].map((id) => readFile(path.join(result.cwd, `spec/tasks/done/${id}.review-t001.md`), 'utf8')))
  assert.doesNotMatch(first, /Earlier repair/)
  assert.match(second, /^- Earlier repair T002 \| asked: P2 app\.js:1: Still wrong\. \| outcome: \S/m)
  assert.ok(second.indexOf('Only then change code') < second.indexOf('Earlier repair T002'))
  assert.deepEqual(manifest.reviewFixes, { T001: ['T002', 'T003'] })
  const { readSessions } = await import('../src/coord-doc.mjs')
  const inbox = readSessions(await git(root, 'show', 'gusta:SESSIONS.md')).inbox
  assert.ok(inbox.some((line) => / parked T001: L3 quality ¦ .* ¦ T001: .*\[review-findings@T001\]/.test(line)), JSON.stringify(inbox))
})

const crashed = () => ({ exitCode: 1, result: null, error: 'reviewer crashed' })
const FINDING = [{ priority: 'P1', where: 'T001.txt:1', message: 'Wrong.' }]
// A project that merges into delivery-next. answers: what each review does in turn, crashed once they are used up.
// log: the units and the reviews in the order they ran.
async function holding(t, count, answers = [], { injected = {}, unit = async () => {} } = {}) {
  const log = [], jobs = []
  const made = await project(t, count, {}, undefined, { injected: { execute: async (_options, job) => {
    if (job.role === 'reviewer') { log.push(`review ${job.taskId}`); jobs.push(job); return (answers.shift() ?? crashed)(job) }
    log.push(`unit ${job.brief.taskId}`)
    await unit(job)
    return completeTask(job.workspace, job.brief.taskId, `${job.brief.taskId}.txt`)
  }, ...injected } })
  const loop = async (options = {}) => {
    const result = await made.loop({ review: 'all', ...options })
    return { result, manifest: JSON.parse(await readFile(result.manifest, 'utf8')) }
  }
  const lines = async (cwd) => (await vibeInbox({ targetRoot: cwd, step: 'list' })).inbox.filter(({ kind }) => kind === 'parked')
  const merged = async (id) => await made.shows('delivery-next', `${id}.txt`) !== null
  return { ...made, loop, log, jobs, lines, merged, answers }
}
const control = (root, asked) => vibeLoop({ targetRoot: root, tag: 'gate0001', ...asked })
const tries = (manifest) => manifest.reviews.map(({ task, verdict }) => `${task} ${verdict}`)

test('a review that failed runs once more on another tool, and that verdict alone counts', async (t) => {
  const tool = (...models) => ({ installed: true, loggedIn: true, models: models.map((model, priority) => ({ model, efforts: ['low', 'medium', 'high'], context: 272000, priority })) })
  const catalog = () => buildCatalog({ claude: tool('haiku', 'sonnet', 'opus'), codex: tool('luna-mini', 'terra', 'sol') }, ['claude', 'codex'])
  const { loop, log, jobs, lines, merged } = await holding(t, 1, [crashed, () => review('approved')], { injected: { catalog } })
  const { result, manifest } = await loop({ provider: undefined })
  assert.deepEqual([result.error, log], [null, ['unit T001', 'review T001', 'review T001']])
  assert.notEqual(jobs[0].route.tool, jobs[1].route.tool)
  assert.deepEqual([tries(manifest), await merged('T001'), await lines(result.cwd), manifest.openReviews], [['T001 not-run', 'T001 approved'], true, [], undefined])
  assert.equal(result.objectiveComplete, true, JSON.stringify(result.continuation))
})

test('a review that changed the commit runs once more on the pinned tool', async (t) => {
  const { loop, jobs, merged } = await holding(t, 1, [async (job) => { await writeFile(path.join(job.workspace, 'own.txt'), 'x'); await git(job.workspace, 'add', 'own.txt'); await git(job.workspace, 'commit', '-qm', 'own'); return review('approved') }, () => review('approved')])
  const { manifest } = await loop()
  assert.deepEqual([tries(manifest), jobs.map(({ route }) => route.tool), await merged('T001')], [['T001 not-run', 'T001 approved'], ['codex', 'codex'], true])
})

for (const [name, reason, setup] of [
  ['two reviews without a verdict', /codex.*: reviewer crashed; codex.*: reviewer crashed/, () => ({ reviews: 2 })],
  ['no reviewer route', /no reviewer route/, () => ({ reviews: 0, options: { provider: undefined, reviewerProvider: 'claude' },
    injected: { catalog: () => buildCatalog({ codex: { installed: true, loggedIn: true, models: [] }, claude: { installed: true, loggedIn: false, models: [] } }, ['claude', 'codex']) } })],
  // The owner gives the run more time while T001 runs: the next boundary has room for T002 again.
  ['the closing window', /closing window/, () => {
    let skew = 0
    const now = () => Date.now() + skew
    return { reviews: 0, injected: { now }, unit: async (job, loop) => {
      if (job.brief.taskId !== 'T001') return
      skew = 6.4 * 3600000
      await loop({ configure: true, deadline: new Date(now() + 8 * 3600000).toISOString() })
    } }
  }],
]) test(`${name}: the task stays done, one parked line names it, nothing merges and the next task runs`, async (t) => {
  const { reviews, options = {}, injected, unit } = setup()
  let made
  made = await holding(t, 2, Array(reviews).fill(crashed), { injected, unit: (job) => unit?.(job, (asked) => control(made.root, asked)) })
  // T002 has its verdict, so what holds the merge is T001 alone.
  if (reviews) made.answers.push(() => review('approved'))
  const { result, manifest } = await made.loop(options)
  assert.equal(result.error, null)
  assert.deepEqual(made.log.filter((line) => line.startsWith('unit')), ['unit T001', 'unit T002'])
  assert.deepEqual([manifest.finished, result.integration?.held, await made.merged('T001'), await made.merged('T002')], [['T001', 'T002'], { reason: 'review-missing', task: 'T001' }, false, false])
  const line = (await made.lines(result.cwd)).filter(({ refs }) => refs.includes('T001'))
  assert.equal(line.length, 1, JSON.stringify(line))
  assert.match(line[0].text, reason); assert.match(line[0].text, /\[review-missing@T001\]/)
  assert.ok(result.continuation.blocking.some((entry) => entry.startsWith('reviews: ') && entry.includes('T001 not-run')), JSON.stringify(result.continuation))
  assert.match((await runEnd(result)).checks.join('\n'), /review T001: not-run/)
})

test('an open review is tried again before the closing, and its verdict removes the line and lets the merge go on', async (t) => {
  const { loop, log, lines, merged } = await holding(t, 1, [crashed, crashed, () => review('approved')])
  const { result, manifest } = await loop()
  assert.deepEqual([result.error, log.length, tries(manifest).at(-1), await lines(result.cwd), await merged('T001')], [null, 4, 'T001 approved', [], true])
})

test('findings of the try before the closing make a fix task that this run still does', async (t) => {
  const { loop, log, lines, merged } = await holding(t, 1, [crashed, crashed, () => review('changes_requested', FINDING), () => review('approved')])
  const { result } = await loop()
  assert.deepEqual([result.error, log], [null, ['unit T001', 'review T001', 'review T001', 'review T001', 'unit T002', 'review T002']])
  assert.deepEqual([await lines(result.cwd), await merged('T001'), await merged('T002')], [[], true, true])
})

test('the next run of the tag reviews before its first unit; a run without reviews leaves the line and the hold', async (t) => {
  const { loop, log, lines, merged, answers } = await holding(t, 3)
  const first = await loop({ maxUnits: 1 })
  assert.deepEqual([first.result.error, log.splice(0), first.result.continuation.kind], [null, ['unit T001', 'review T001', 'review T001', 'review T001'], 'user'])
  const without = await loop({ maxUnits: 1, review: undefined })
  assert.deepEqual([log.splice(0), (await lines(without.result.cwd)).length, without.result.integration.held], [['unit T002'], 1, { reason: 'review-missing', task: 'T001' }])
  answers.push(() => review('changes_requested', FINDING), () => review('approved'), () => review('approved'))
  const last = await loop()
  // The fix task of the findings goes before the next task.
  assert.deepEqual([last.result.error, log], [null, ['review T001', 'unit T004', 'review T004', 'unit T003', 'review T003']])
  assert.deepEqual([await lines(last.result.cwd), await merged('T001'), await merged('T003')], [[], true, true])
})

test('the review of a fix task names the original task, and a later run goes on with its fix rounds', async (t) => {
  const { loop, lines, answers, log } = await holding(t, 1, [() => review('changes_requested', FINDING)])
  const { result } = await loop()
  const [line, ...more] = await lines(result.cwd)
  assert.deepEqual([more, line.refs], [[], ['T001', 'T002']]); assert.match(line.text, /\[review-missing@T001\]/)
  // Reviewed first by the later run: round 2, then the third is the owner's.
  answers.push(() => review('changes_requested', FINDING), () => review('changes_requested', FINDING))
  log.length = 0
  const second = await loop()
  assert.deepEqual([second.result.error, log], [null, ['review T002', 'unit T003', 'review T003']])
  assert.deepEqual((await lines(second.result.cwd)).map(({ text }) => text.match(/\[(review-[a-z]+@T\d+)\]/)[1]), ['review-findings@T001'])
})

test('a stop leaves the review open without a second try, and the closing writes the line', async (t) => {
  const { loop, log, lines } = await holding(t, 2, [() => ({ exitCode: 1, result: null, stopped: 'stop-file' })])
  const { result, manifest } = await loop({ maxUnits: 1 })
  assert.deepEqual([log.slice(0, 2), manifest.reviews[0].reason], [['unit T001', 'review T001'], 'stop-file'])
  assert.equal((await lines(result.cwd)).length, 1)
})

// What a host that vanished in the review leaves: the record names the review, and no line was written.
async function vanished(made) {
  const { result, manifest } = await made.loop({ maxUnits: 1 })
  const line = (await made.lines(result.cwd)).find(({ refs }) => refs.includes('T001'))
  await vibeInbox({ targetRoot: result.cwd, step: 'resolve', tag: 'gate0001', id: [line.id] })
  manifest.openReviews.T001 = { ...manifest.openReviews.T001, tries: [], lined: false }
  await writeFile(result.manifest, JSON.stringify(manifest))
  return result.cwd
}

test('the record names an open review before it starts, and the next start and --recover-metadata write its line', async (t) => {
  let recorded
  const made = await holding(t, 2, [async (job) => { recorded = JSON.parse(await readFile(path.join(made.root, '.git/gusta/v1/loops/gate0001/loop.json'), 'utf8')).openReviews; return crashed(job) }])
  const cwd = await vanished(made)
  assert.deepEqual(Object.entries(recorded).map(([id, { origin, lined }]) => [id, origin, lined]), [['T001', 'T001', false]])
  assert.equal((await control(made.root, { recoverMetadata: true })).recovered, true)
  const [line, ...more] = await made.lines(cwd)
  assert.deepEqual(more, []); assert.match(line.text, /review-missing@T001/)
  // The same from the next start, in a run that has no reviews.
  await vanished(made)
  const next = await made.loop({ maxUnits: 1, review: undefined })
  assert.deepEqual([(await made.lines(cwd)).filter(({ refs }) => refs.includes('T001')).length, await made.merged('T001'), next.result.error], [1, false, null])
})

test('a line the owner resolved releases the merge without a review, and an approve keeps the hold until a verdict', async (t) => {
  const { loop, log, lines, merged, answers } = await holding(t, 2)
  const { result: { cwd } } = await loop({ maxUnits: 1 })
  const [line] = await lines(cwd)
  await vibeInbox({ targetRoot: cwd, step: 'approve', tag: 'gate0001', id: [line.id] })
  const requests = async () => (await coordView(await vibeSession({ targetRoot: cwd }), { fetch: false })).doc.requests
  assert.deepEqual([(await requests()).length, await lines(cwd)], [1, []])
  const second = await loop({ maxUnits: 1 })
  assert.deepEqual([second.result.integration.held?.reason, (await requests()).length], ['review-missing', 1])
  answers.push(() => review('approved'))
  log.length = 0
  await loop()
  assert.deepEqual([log[0], await requests()], ['review T001', []])
  // T002 is what still holds: the owner releases it.
  const [open] = await lines(cwd)
  assert.ok(open.refs.includes('T002'), JSON.stringify(open))
  await vibeInbox({ targetRoot: cwd, step: 'resolve', tag: 'gate0001', id: [open.id] })
  log.length = 0
  const last = await loop()
  assert.deepEqual([log, await lines(cwd), await merged('T001'), await merged('T002'), last.result.error], [[], [], true, true, null])
})

test('without the record of the open review the line names it, and without the commits of the task the line stays', async (t) => {
  const { loop, log, lines, merged, answers } = await holding(t, 1)
  const { result, manifest } = await loop()
  const { openReviews, taskParts, ...bare } = manifest
  assert.deepEqual([Object.keys(openReviews), taskParts.T001.parts.length], [['T001'], 1])
  // Neither is there: no range is guessed, and no reviewer starts.
  await writeFile(result.manifest, JSON.stringify(bare)); log.length = 0
  const blind = await loop()
  assert.deepEqual([blind.result.error, log, (await lines(result.cwd)).length, await merged('T001')], [null, [], 1, false])
  // What another device gets: the commits, not the open review.
  await writeFile(result.manifest, JSON.stringify({ ...bare, taskParts })); answers.push(() => review('approved'))
  await loop()
  assert.deepEqual([log, await lines(result.cwd), await merged('T001')], [['review T001'], [], true])
})
