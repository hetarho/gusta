import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'
import { adapterInput, ADAPTER_INPUT_LIMIT } from '../src/adapter-input.mjs'
import { BRIEF_BYTES, BRIEF_VIEW_BYTES, deliveryBrief } from '../src/brief-delivery.mjs'
import { renderBrief } from '../src/spec-context.mjs'
import { vibeBrief, renderBriefView } from '../src/vibe-brief.mjs'
import { vibeStatus } from '../src/vibe.mjs'
import { interruptibleSleep } from '../src/vibe-ci.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
// The last header line of a page that names no pending group. Pages are chosen under it.
const EVERY_GROUP = 'Read applicable →! and →= targets (--only ID-n,ID-n), rules (--only always, --only ID, --only referrer) and flow/constraints (--section sections --only ID). Locate with --summary. Use --section <name> for other pages.'
const ruleLine = page => renderBrief(page).split('\n').find(line => line.startsWith('Read applicable'))
const size = text => Buffer.byteLength(text)

async function chain(t, n = 100) {
  const { root, arch } = await fixture(t, 1)
  const put = (name, text) => writeFile(path.join(root, 'spec/ssot', name + '.md'), text)
  await put('ARCH', arch.replace('runtime: node', 'runtime: node →!BASE-1 →=CORE-1 →=MORE'))
  await put('BASE', '# BASE\n> r1\n\n## decisions\n- BASE-1 [o] →!BASE-2\n- BASE-2 [o] →!ARCH-1\n  - Keep this exception.\n\n## chg\n- r1 261019 initial\n')
  await put('CORE', '# CORE\n> r1\n\n## decisions\n- CORE-1 [o] Owner →=MORE-1\n\n## chg\n- r1 261019 initial\n')
  const blocks = Array.from({ length: n }, (_, i) => `- MORE-${i + 1} [o] Rule →=MORE-${(i + 1) % n + 1}\n  - ${'가'.repeat(n > 900 ? 1100 : 240)}\n  - exception ${i + 1}`)
  await put('MORE', `# MORE\n> r1\n\n## decisions\n${blocks.join('\n')}\n\n## constraints\n- Only on request →=CORE-1\n\n## chg\n- r1 261019 initial\n`)
  await git(root, 'add', 'spec')
  await git(root, 'commit', '-qm', 'synthetic chain')
  return { root, put, task: 'T001', targetRoot: root }
}

test('large graphs keep whole direct owners, transitive requirements, holds, stage and checks in each local role', async t => {
  const options = await chain(t)
  const hold = '- 261019 waiting MORE-45: wait'
  const full = await vibeBrief({ ...options, coordination: { branch: 'shared', inbox: [hold] } })
  assert.ok(JSON.stringify(full).length < ADAPTER_INPUT_LIMIT)
  assert.equal(full.size.decisions, 105)
  assert.deepEqual(full.size.budget.over, [])
  for (const role of ['unit', 'reviewer', 'worker']) {
    const job = { role, taskId: options.task, attempt: 'test', workspace: options.root, tag: 'test', brief: full }
    const sent = adapterInput(job)
    const page = sent.job.brief
    assert.equal(page.sourceComplete, true)
    assert.equal(page.complete, false)
    assert.equal(sent.paged.bytes, Buffer.byteLength(renderBrief(page)))
    assert.ok(sent.paged.bytes < BRIEF_BYTES)
    assert.deepEqual(page.decisions.map(e => e.id), ['ARCH-1', 'BASE-1', 'BASE-2', 'CORE-1', 'ARCH-2'])
    assert.equal(page.paged.held.decisions, 100)
    const text = await agentPrompt(sent.job)
    assert.match(text, /Keep this exception\./)
    assert.ok(text.includes(hold))
    assert.match(text, /- stage: undeclared/)
    assert.match(text, /node --version/)
    assert.doesNotMatch(text, /exception 45/)
    assert.equal(text, await agentPrompt(job))
    assert.equal(adapterInput(job, { canPage: false }).job.brief, full)
  }
  const implicit = deliveryBrief({ ...full, always: { source: 'default', ids: ['ARCH'] } })
  assert.ok(!implicit.decisions.some(entry => entry.id === 'ARCH-2'))
  // ARCH-1 is on the page: the header names the one global rule that is not, and the selector returns it.
  assert.match(ruleLine(implicit), /--only ARCH-2\b/)
  assert.doesNotMatch(ruleLine(implicit), /--only always/)
  assert.deepEqual((await vibeBrief({ ...options, only: implicit.paged.always, json: false })).entries.map(entry => entry.text), [full.decisions.find(entry => entry.id === 'ARCH-2').text])
  // Every global rule is on the configured page, and MORE's constraints are not.
  assert.match(ruleLine(deliveryBrief(full)), /--section sections --only ID/)
  assert.doesNotMatch(ruleLine(deliveryBrief(full)), /always|referrer/)
  assert.equal(full.decisions.length, 105)
  assert.ok(full.decisions.find(entry => entry.id === 'MORE-1').via.length > 1)
})

test('an oversized cyclic assignment reaches the adapter and every deferred block remains addressable from its pinned source', async t => {
  const options = await chain(t, 950)
  const full = await vibeBrief(options)
  const sent = adapterInput({ role: 'unit', brief: full })
  assert.ok(sent.paged.chars > ADAPTER_INPUT_LIMIT)
  assert.ok(sent.input.length < ADAPTER_INPUT_LIMIT)
  const { read } = sent.job.brief.paged
  assert.equal(read, `vibe brief T001 --ref ${full.source.head}`)
  await options.put('MORE', '# overwritten')
  const run = async (...args) => (await execute(process.execPath, [cli, ...read.split(' '), ...args, '--target', options.root], { maxBuffer: 12 * 1024 * 1024 })).stdout
  const selected = await run('--only', 'MORE-45,MORE-2')
  for (const id of ['MORE-45', 'MORE-2']) assert.ok(selected.includes(full.decisions.find(entry => entry.id === id).text))
  assert.doesNotMatch(selected, /exception 46|"via"|## verify/)
  assert.match(await run('--section', 'sections', '--only', 'MORE'), /Only on request/)
  assert.match(await run('--only', 'always'), /Verification runs in three tiers/)
  assert.match(await run('--full'), /exception 950/)
  assert.equal(JSON.parse(await run('--json')).decisions.length, full.decisions.length)
  const page = await run()
  assert.match(page, /readingComplete:no/)
  assert.doesNotMatch(page, /exception 950/)
  assert.match(await run('--summary', '--limit', '1'), /size.budget.over: -/)
  await assert.rejects(run('--only', 'MORE-9999'), /MORE-9999/)
})

test('dirty tree lookups reject drift, pages keep UTF-8 blocks whole and next preserves the selector', async t => {
  const options = await chain(t)
  const task = path.join(options.root, 'spec/tasks/T001.example.md')
  const change = async () => writeFile(task, await readFile(task, 'utf8') + '\n')
  await change()
  const full = await vibeBrief(options)
  const { read } = deliveryBrief(full).paged
  const snapshot = read.split('--snapshot ')[1]
  assert.ok(snapshot)
  const page = await vibeBrief({ ...options, snapshot, only: 'MORE', limit: 100, json: false })
  assert.ok(page.page.remaining > 0)
  assert.ok(page.next.includes(`--only MORE --offset ${page.entries.length}`))
  const output = renderBriefView(page)
  for (const entry of page.entries) assert.ok(output.includes(entry.text))
  await change()
  await assert.rejects(vibeBrief({ ...options, snapshot, only: 'MORE-1' }), /원본이 변경/)
})

test('selection cannot hide a broken indirect dependency', async t => {
  const options = await chain(t)
  await options.put('CORE', '# CORE\n> r1\n\n## decisions\n- CORE-1 [o] →!BASE-999\n\n## chg\n- r1 261019 initial\n')
  const page = deliveryBrief(await vibeBrief(options))
  assert.equal(page.sourceComplete, false)
  assert.match(renderBrief(page), /missing-decision.*BASE-999/)
  assert.equal((await vibeBrief({ ...options, only: 'BASE-1' })).sourceComplete, false)
})

test('skill entry gets routing and settings without serializing the task board', async t => {
  const { root } = await fixture(t, 20)
  const options = { targetRoot: root, fetch: false }
  const full = await vibeStatus(options)
  const summary = await vibeStatus({ ...options, section: 'summary' })
  for (const key of ['cfg', 'design', 'route', 'attention', 'settings']) assert.deepEqual(summary[key], full[key])
  assert.equal(summary.counts.remaining, 20)
  assert.ok(!summary.remaining && !summary.implementation && !summary.runnable)
})

test('repeated waits release the shared stop signal on timeout, cancellation and prior abort', async () => {
  const controller = new AbortController(), { signal } = controller
  for (let i = 0; i < 30; i++) await interruptibleSleep(1, signal)
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  const pending = interruptibleSleep(60000, signal)
  controller.abort()
  await pending
  await interruptibleSleep(60000, signal)
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('when requirements span pages the next read skips already delivered citations and follows owner obligations', async t => {
  const options = await chain(t)
  // Ten blocks fit the byte budget on their own, but adding the next command and footer crosses it.
  const rules = Array.from({ length: 24 }, (_, i) => `- BASE-${i + 1} [o] →!BASE-${(i + 1) % 24 + 1}\n  - ${'가'.repeat(892)}\n  - end ${i + 1}`)
  await options.put('BASE', `# BASE\n> r1\n\n## decisions\n${rules.join('\n')}\n\n## chg\n- r1 261019 initial\n`)
  await options.put('CORE', '# CORE\n> r1\n\n## decisions\n- CORE-1 [o] →!CORE-2\n- CORE-2 [o] Owner condition\n\n## chg\n- r1 261019 initial\n')
  const full = await vibeBrief(options)
  const page = deliveryBrief(full)
  assert.deepEqual(page.decisions.map(entry => entry.id), ['ARCH-1'])
  assert.equal(page.paged.must, 'dependencies')
  const read = (only, offset = 0) => vibeBrief({ ...options, json: false, only, offset })
  assert.equal(BRIEF_BYTES, 40_000)
  assert.equal(BRIEF_VIEW_BYTES, 28_000)
  const received = []
  for (let offset = 0; offset !== null;) {
    const view = await read(page.paged.must, offset)
    const output = renderBriefView(view)
    assert.ok(Buffer.byteLength(output) <= BRIEF_VIEW_BYTES)
    assert.ok(view.entries.length)
    received.push(...view.entries.map(entry => entry.text))
    offset = view.page.nextOffset
    if (offset !== null) {
      assert.equal(offset, received.length)
      assert.ok(output.includes(`--only dependencies --offset ${offset} --limit 20`))
    } else assert.equal(view.next, null)
  }
  assert.deepEqual(received, rules)
  for (const flags of [{ json: true }, { summary: true, json: false }]) {
    const view = await vibeBrief({ ...options, ...flags, only: page.paged.must })
    assert.equal(view.entries.length, 20)
  }
  assert.deepEqual((await read(page.paged.owners)).entries.map(entry => entry.id), ['CORE-1', 'CORE-2'])
})

test('a single large citation is retrieved verbatim including conditions after the byte target', async t => {
  const options = await chain(t)
  const block = `- ARCH-1 [o] test\n  - ${'가'.repeat(BRIEF_BYTES)}\n  - last condition`
  await options.put('ARCH', `# ARCH\n> r1\n\n## decisions\n${block}\n- ARCH-2 [o] Next rule\n\n## chg\n- r1 261019 initial\n`)
  const page = deliveryBrief(await vibeBrief(options))
  assert.equal(page.paged.must, 'ARCH-1')
  assert.equal(page.tasks.length, 1)
  const output = renderBriefView(await vibeBrief({ ...options, only: page.paged.must, json: false }))
  assert.ok(output.includes(block))
  const first = await vibeBrief({ ...options, only: 'ARCH', json: false })
  assert.deepEqual(first.entries.map(entry => entry.text), [block])
  assert.equal(first.page.nextOffset, 1)
  const last = await vibeBrief({ ...options, only: 'ARCH', offset: first.page.nextOffset, json: false })
  assert.deepEqual(last.entries.map(entry => entry.id), ['ARCH-2'])
  assert.equal(last.next, null)
})

// A brief as the assembler shapes it, without a project: blocks grouped by the reason they were included.
const block = (id, kind, size = 40) => ({ id, domain: id.split('-')[0], via: [{ kind, from: 'T001' }], text: `- ${id} [o] ${'x'.repeat(size)}` })
const many = (domain, kind, count) => Array.from({ length: count }, (_, i) => block(`${domain}-${i + 1}`, kind, 400))
const graph = (decisions, extra = {}) => ({ roots: ['T001'], source: { kind: 'commit', commit: 'a'.repeat(40), dirty: [] }, complete: true,
  tasks: [{ id: 'T001', file: 'spec/tasks/T001.example.md', content: 'task', sha256: 'b'.repeat(64) }], decisions, sections: [], domains: [], history: [],
  referrers: [], inbox: [], issues: [], refs: { related: [], unfollowed: [], rejected: [], changed: [] }, ...extra })
const ids = list => list.map(entry => entry.id)

test('a paged header names a rule group only while one of its blocks is off the page, by ID up to twenty', () => {
  const cited = block('ARCH-1', 'cited')
  // Twenty-one pending global rules keep the keyword, twenty pending referrers are named, no section is deferred.
  const referrers = many('REF', 'referrer', 20)
  const page = deliveryBrief(graph([cited, ...many('RULE', 'always', 21), ...referrers]))
  assert.deepEqual(ids(page.decisions), ['ARCH-1'])
  assert.deepEqual([page.paged.always, page.paged.referrer, page.paged.sections], ['always', ids(referrers).join(','), false])
  assert.match(ruleLine(page), /--only always\b/)
  assert.ok(ruleLine(page).includes(`referrer: --only ${ids(referrers).join(',')})`))
  assert.doesNotMatch(ruleLine(page), /--only referrer|--section sections/)
  // Configured global rules ride on the page: nothing of that group is left to name.
  const held = { domain: 'REF', name: 'constraints', text: '- only on request' }
  const whole = deliveryBrief(graph([cited, ...many('RULE', 'always', 3), block('REF-1', 'referrer', 2000)], { always: { source: 'cfg', ids: ['RULE'] }, sections: [{ domain: 'ARCH', name: 'flow', text: '- start' }, held] }))
  assert.deepEqual(ids(whole.decisions), ['ARCH-1', 'RULE-1', 'RULE-2', 'RULE-3'])
  assert.deepEqual([whole.paged.always, whole.paged.referrer, whole.paged.sections, whole.sections.length], ['', 'REF-1', true, 1])
  assert.match(ruleLine(whole), /referrer: --only REF-1\b/)
  assert.match(ruleLine(whole), /--section sections --only ID/)
  assert.doesNotMatch(ruleLine(whole), /always|--only referrer/)
  for (const built of [page, whole]) {
    // What every page keeps: a target by ID, a domain, locating blocks and the other pages.
    for (const kept of [/--only ID-n,ID-n/, /--only ID[,)]/, /--summary/, /--section <name>/]) assert.match(ruleLine(built), kept)
    // A page built by a host that names no pending group still renders, advertising every group.
    const { always, referrer, sections, ...paged } = built.paged
    assert.equal(ruleLine({ ...built, paged }), EVERY_GROUP)
  }
})

test('what the header names does not move a block to another page', () => {
  // The page as it is chosen: under the header that advertises every group.
  const measured = page => size(renderBrief(page)) - size(ruleLine(page)) + size(EVERY_GROUP)
  const deferred = { named: Array.from({ length: 20 }, (_, i) => block(`GLOBAL-${i + 101}`, 'always', 600)), none: Array.from({ length: 20 }, (_, i) => block(`ARCH-${i + 2}`, 'domain', 600)) }
  for (const [header, rest] of Object.entries(deferred)) {
    const deliver = bytes => deliveryBrief(graph([block('ARCH-1', 'cited', bytes), ...rest]))
    // The cited block exactly fills the page under that header.
    const fill = 30_000 + BRIEF_BYTES - measured(deliver(30_000))
    const page = deliver(fill)
    assert.deepEqual([ids(page.decisions), measured(page)], [['ARCH-1'], BRIEF_BYTES], header)
    // Twenty named IDs make the page longer than it was measured; with no pending group and no deferred section it is shorter.
    const drift = size(renderBrief(page)) - BRIEF_BYTES
    assert.ok(header === 'named' ? drift > 0 : drift < -1, `${header} ${drift}`)
    assert.deepEqual([page.paged.always, page.paged.referrer, page.paged.sections], [header === 'named' ? ids(rest).join(',') : '', '', false], header)
    // One byte more and the block leaves the page, as it does under that header.
    const next = deliver(fill + 1)
    assert.deepEqual([ids(next.decisions), next.paged.must], [[], 'ARCH-1'], header)
  }
})
